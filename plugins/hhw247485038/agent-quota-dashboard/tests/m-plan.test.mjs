import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { readPlanQuota } from '../miniapp/node/quota-core.mjs';
import { PROVIDERS } from '../miniapp/node/providers/index.mjs';
import { readMiniMaxCode } from '../miniapp/node/providers/minimax-code.mjs';
import { start } from '../miniapp/node/server.mjs';

const account = {
  base_resp: { status_code: 0 },
  model_remains: [
    { model_name: 'image', current_weekly_remaining_percent: 95 },
    {
      model_name: 'general',
      current_interval_status: 3,
      current_interval_remaining_percent: 100,
      current_weekly_total_count: 200,
      current_weekly_usage_count: 50,
      weekly_remains_time: 12_000,
    },
    { model_name: 'MiniMax-M4', current_weekly_remaining_percent: 0 },
  ],
};

test('the official quota request uses the selected region and shows only applicable windows', async (t) => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url: String(url), options });
    return Response.json(account);
  });
  const authorization = { key: 'fixture-m-plan', region: 'global' };
  const [plan, provider] = await Promise.all([readPlanQuota(authorization), readMiniMaxCode(authorization)]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://www.minimax.io/v1/token_plan/remains');
  assert.equal(calls[0].options.method, 'GET');
  assert.equal(calls[0].options.redirect, 'error');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer fixture-m-plan');
  assert.equal(plan.status, 'available');
  assert.equal(plan.models.find(({ name }) => name === 'MiniMax-M4').weekly.remainingPercent, 0);
  assert.ok(!plan.models.find(({ name }) => name === 'general').interval);
  assert.deepEqual(provider.windows.map(({ id, remainingPercent, resetsInSeconds }) =>
    [id, remainingPercent, resetsInSeconds]), [['weekly', 25, 12]]);
  assert.doesNotMatch(JSON.stringify({ plan, provider }), /fixture-m-plan/);
});

test('rejected credentials, business errors and empty plans do not expose upstream messages', async (t) => {
  const responses = [
    new Response('fixture-m-plan', { status: 403 }),
    Response.json({ base_resp: { status_code: 1004, status_msg: 'fixture-m-plan' }, model_remains: account.model_remains }),
    Response.json({ base_resp: { status_code: 0 }, model_remains: [] }),
  ];
  const request = t.mock.method(globalThis, 'fetch', async () => responses.shift());
  const authorization = { key: 'fixture-m-plan', region: 'cn' };
  assert.equal((await readPlanQuota({ ...authorization, region: 'other' })).reason, 'authorization-invalid');
  assert.equal((await readMiniMaxCode(authorization)).status, 'signed-out');
  const rejected = await readPlanQuota(authorization);
  assert.equal(rejected.status, 'unavailable');
  assert.doesNotMatch(JSON.stringify(rejected), /fixture-m-plan/);
  assert.equal((await readMiniMaxCode(authorization)).status, 'auth-only');
  assert.equal(request.mock.callCount(), 3);
});

test('the MiniMax card prefers a language model that has a five-hour window', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    base_resp: { status_code: 0 },
    model_remains: [
      { model_name: 'MiniMax-M4', current_weekly_remaining_percent: 81 },
      { model_name: 'MiniMax-M3.1-Flash', current_interval_remaining_percent: 62, current_weekly_remaining_percent: 81 },
    ],
  }));
  const provider = await readMiniMaxCode({ key: 'fixture-m-plan', region: 'cn' });
  assert.deepEqual(provider.windows.map(({ id, remainingPercent }) =>
    [id, remainingPercent]), [['interval', 62], ['weekly', 81]]);
});

test('an unlimited weekly bucket differs from a model with no quota buckets', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    model_remains: [
      {
        model_name: 'video', current_interval_status: 3, current_weekly_status: 3,
        current_interval_total_count: 0, current_weekly_total_count: 0,
      },
      {
        model_name: 'general', current_interval_status: 2, current_weekly_status: 3,
      },
    ],
  }));
  const authorization = { key: 'fixture-m-plan', region: 'cn' };
  const [plan, provider] = await Promise.all([readPlanQuota(authorization), readMiniMaxCode(authorization)]);
  assert.deepEqual(plan.models.map((model) => model.name), ['general']);
  assert.equal(plan.models[0].weekly.remainingPercent, 'unlimited');
  assert.deepEqual(provider.windows.map(({ id, remainingPercent, unlimited }) =>
    [id, remainingPercent, unlimited]), [['interval', 0, false], ['weekly', 100, true]]);
});

test('the HTTP service requires consent and a dedicated M Plan key without borrowing Host auth', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'm-plan-consent-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const state = join(dir, 'state');
  const host = join(dir, 'host');
  const credentials = join(dir, 'credentials.json');
  await mkdir(state);
  await mkdir(join(host, 'v2', 'sqlite'), { recursive: true });
  await mkdir(join(host, 'auth'), { recursive: true });
  await writeFile(join(host, 'auth', 'auth.json'), JSON.stringify({
    records: { test: { accessToken: 'fixture-host-login' } },
  }));
  const vars = { MINIMAX_QUOTA_CREDENTIALS: credentials, MINIS_MAX_DATA_DIR: host };
  for (const [name, value] of Object.entries(vars)) {
    const prior = process.env[name];
    process.env[name] = value;
    t.after(() => { if (prior === undefined) delete process.env[name]; else process.env[name] = prior; });
  }
  const originalFetch = globalThis.fetch;
  const calls = [];
  const otherProviders = PROVIDERS.splice(1);
  t.after(() => PROVIDERS.push(...otherProviders));
  let pendingVendor;
  let vendorStarted;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([String(url), options.headers.Authorization]);
    if (pendingVendor) {
      vendorStarted();
      await pendingVendor;
    }
    return Response.json(account);
  });
  const ephemeral = createServer();
  await new Promise((resolve) => ephemeral.listen(0, '127.0.0.1', resolve));
  const port = ephemeral.address().port;
  await new Promise((resolve) => ephemeral.close(resolve));
  const service = await start({
    pluginRoot: fileURLToPath(new URL('..', import.meta.url)),
    dataDir: state,
    listen: { host: '127.0.0.1', port },
    signal: new AbortController().signal,
    logger: { info() {} },
  });
  t.after(() => service.dispose());
  const read = () => originalFetch('http://127.0.0.1:' + port + '/api/quota');
  const readProviders = () => originalFetch('http://127.0.0.1:' + port + '/api/providers');
  const setAccess = async (quotaEnabled) => {
    const response = await originalFetch('http://127.0.0.1:' + port + '/api/widget-settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ quotaEnabled }),
    });
    assert.equal(response.status, 200);
  };
  const writeKey = (key) => writeFile(credentials, JSON.stringify({ minimaxMPlan: key }));

  await writeKey('fixture-first-key');
  assert.equal((await read()).status, 403);
  assert.equal((await readProviders()).status, 403);
  assert.deepEqual(calls, []);
  await writeKey(undefined);
  await setAccess(true);
  assert.equal((await (await read()).json()).plan.reason, 'authorization-required');
  assert.equal((await (await readProviders()).json()).providers[0].status, 'signed-out');
  assert.deepEqual(calls, []);

  await writeFile(credentials, JSON.stringify({ minimaxMPlan: 'fixture-invalid-region', minimaxMPlanRegion: null }));
  assert.equal((await (await read()).json()).plan.reason, 'authorization-invalid');
  assert.deepEqual(calls, []);

  for (const key of ['fixture-first-key', 'fixture-rotated-key']) {
    await writeKey(key);
    const response = await read();
    assert.equal(response.status, 200);
    const snapshot = await response.json();
    assert.equal(snapshot.plan.status, 'available');
    assert.doesNotMatch(JSON.stringify(snapshot), /fixture-(?:first|rotated|host)/);
    assert.deepEqual(calls.at(-1), ['https://www.minimax.cn/v1/token_plan/remains', 'Bearer ' + key]);
    const providerResponse = await readProviders();
    assert.equal(providerResponse.status, 200);
    assert.equal((await providerResponse.json()).providers[0].status, 'ok');
    assert.deepEqual(calls.at(-1), ['https://www.minimax.cn/v1/token_plan/remains', 'Bearer ' + key]);
  }
  assert.equal(calls.length, 4);
  await writeKey(undefined);
  assert.equal((await (await read()).json()).plan.reason, 'authorization-required');
  assert.equal((await (await readProviders()).json()).providers[0].status, 'signed-out');

  let finishVendor;
  const started = new Promise((resolve) => { vendorStarted = resolve; });
  pendingVendor = new Promise((resolve) => { finishVendor = resolve; });
  await writeKey('fixture-pending');
  const pendingSnapshot = read();
  await started;
  await writeKey(undefined);
  finishVendor();
  assert.deepEqual(await (await pendingSnapshot).json(), { error: 'quota_authorization_changed' });

  await setAccess(false);
  await writeKey('fixture-revoked');
  assert.equal((await read()).status, 403);
  assert.equal(calls.length, 5);
});
