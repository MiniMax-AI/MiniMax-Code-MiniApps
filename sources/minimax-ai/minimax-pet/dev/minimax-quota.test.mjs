import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createMiniMaxQuota, quotaWindows } from '../miniapp/node/minimax-quota.mjs';

const model = {
  model_name: 'general',
  current_interval_remaining_percent: 0,
  current_weekly_total_count: 500,
  current_weekly_usage_count: 230,
  remains_time: 60_000,
};

test('shows the MiniMax main pool with a real zero and an independent weekly balance', () => {
  const windows = quotaWindows({ model_remains: [{ ...model, model_name: 'other', current_interval_remaining_percent: 80 }, model] });
  assert.deepEqual(windows.map(({ id, remaining }) => [id, remaining]), [['interval', 0], ['weekly', 46]]);
  assert.ok(windows[0].resetAt > Date.now());
  assert.equal(windows[1].resetAt, null);
  assert.deepEqual(quotaWindows({ model_remains: [{ model_name: 'general', current_interval_remaining_percent: null }] }), []);
});

test('reads the remains_count and used_percent quota fields of the newer Open-Platform schema', () => {
  const read = (fields) => quotaWindows({ model_remains: [{ model_name: 'general', ...fields }] }).map(({ id, remaining }) => [id, remaining]);
  assert.deepEqual(read({ current_interval_total_count: 200, current_interval_remains_count: 50,
    current_weekly_total_count: 1000, current_weekly_remains_count: 0, current_weekly_usage_count: 900 }), [['interval', 25], ['weekly', 0]]);
  assert.deepEqual(read({ current_interval_used_percent: '25%', current_weekly_used_percent: 40 }), [['interval', 75], ['weekly', 60]]);
  assert.deepEqual(read({ current_interval_used_percent: '30 %', current_interval_total_percent: '50%' }), [['interval', 20]]);
  assert.deepEqual(read({ current_interval_used_percent: 130 }), [['interval', 0]]);
  assert.deepEqual(read({ current_interval_remaining_percent: '60%', current_interval_used_percent: 10 }), [['interval', 60]],
    'an explicit remaining percentage wins');
  assert.deepEqual(read({ current_interval_used_percent: 'n/a' }), []);
});

test('coalesces account reads and returns only tier and quota windows', async () => {
  const calls = [];
  const quota = createMiniMaxQuota({
    readToken: async () => 'fixture-token',
    fetch: async (url, options) => {
      calls.push(url.origin);
      assert.equal(options.headers.Authorization, 'Bearer fixture-token');
      return { ok: true, json: async () => calls.length === 1
        ? { op_group_id: 'private-group', token_plan_tier: 'Max' }
        : { model_remains: [model] } };
    },
  });
  try {
    const [first, cached] = await Promise.all([quota.get(), quota.get()]);
    assert.equal(first, cached);
    assert.equal(first.tier, 'Max');
    assert.deepEqual(calls, ['https://agent.minimax.cn', 'https://www.minimaxi.com']);
    assert.doesNotMatch(JSON.stringify(first), /fixture-token|private-group/);
  } finally { quota.dispose(); }
});

async function account(t, files) {
  const root = await mkdtemp(join(tmpdir(), 'pet-quota-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  await mkdir(join(root, 'v2', 'sqlite'), { recursive: true });
  for (const [path, value, mtime] of files) {
    await mkdir(join(root, path, '..'), { recursive: true });
    await writeFile(join(root, path), JSON.stringify(value));
    if (mtime) await utimes(join(root, path), mtime, mtime);
  }
  return root;
}
const profile = (accessToken) => ({ records: { user: { accessToken, expiresAtMs: Date.now() + 60_000 } } });

async function requestsFor(t, root) {
  const previous = process.env.MINIS_MAX_DATA_DIR;
  process.env.MINIS_MAX_DATA_DIR = root;
  t.after(() => { if (previous === undefined) delete process.env.MINIS_MAX_DATA_DIR; else process.env.MINIS_MAX_DATA_DIR = previous; });
  const calls = [];
  const quota = createMiniMaxQuota({ fetch: async (url, options) => {
    calls.push({ url, token: options.headers.Authorization });
    return { ok: true, json: async () => calls.length === 1 ? { op_group_id: 'g' } : { model_remains: [model] } };
  } });
  try { assert.equal((await quota.get()).status, 'ok'); } finally { quota.dispose(); }
  const [membership, remains] = calls;
  return { token: membership.token, membership: membership.url.origin, quota: remains.url.origin,
    region: membership.url.searchParams.get('region'), lang: membership.url.searchParams.get('lang'), sys: membership.url.searchParams.get('sys_language') };
}

test('the overseas account queries agent.minimax.io and platform.minimax.io; refresh files are ignored', async (t) => {
  const root = await account(t, [['auth/prod/en/mcode-public/auth.json', profile('en-token')], ['auth/prod/en/mcode-public/refresh/auth.json', profile('refresh-token')]]);
  assert.deepEqual(await requestsFor(t, root), { token: 'Bearer en-token', membership: 'https://agent.minimax.io',
    quota: 'https://platform.minimax.io', region: 'en', lang: 'en', sys: 'en' });
});

test('the domestic account queries agent.minimax.cn and www.minimaxi.com', async (t) => {
  const root = await account(t, [['auth/prod/cn/mcode-public/auth.json', profile('cn-token')]]);
  assert.deepEqual(await requestsFor(t, root), { token: 'Bearer cn-token', membership: 'https://agent.minimax.cn',
    quota: 'https://www.minimaxi.com', region: 'cn', lang: 'zh', sys: 'zh' });
});

test('with both regions signed in, the active Desktop session decides, then the newest profile', async (t) => {
  const old = new Date(Date.now() - 60_000), recent = new Date();
  const both = [['auth/prod/en/mcode-public/auth.json', profile('en-token'), old], ['auth/prod/cn/mcode-public/auth.json', profile('cn-token'), recent]];
  const active = await account(t, [...both, ['local-runtime.auth.json', { version: 1, auth: { accessToken: 'en-token' } }]]);
  assert.equal((await requestsFor(t, active)).region, 'en');
  const newest = await account(t, both);
  assert.equal((await requestsFor(t, newest)).region, 'cn');
  const marked = await account(t, [['auth/a/auth.json', { ...profile('state-token') }], ['auth/a/auth-state.json', { region: 'en' }]]);
  assert.equal((await requestsFor(t, marked)).region, 'en');
});

test('switching account never serves the previous account cached quota', async (t) => {
  let token = 'first', calls = 0;
  const quota = createMiniMaxQuota({ readToken: async () => token === 'first' ? 'first' : { token, region: 'en' },
    fetch: async (url) => { calls++; return { ok: true, json: async () => url.pathname.includes('membership') ? { op_group_id: 'g', token_plan_tier: token } : { model_remains: [model] } }; } });
  try {
    assert.equal((await quota.get()).tier, 'first');
    assert.equal((await quota.get()).tier, 'first');
    assert.equal(calls, 2);
    token = 'second';
    assert.equal((await quota.get()).tier, 'second');
    assert.equal(calls, 4);
  } finally { quota.dispose(); }
});

test('every signed-in record of a profile competes, so the active Desktop record wins', async (t) => {
  const root = await account(t, [['auth/prod/mcode-public/auth.json', { records: {
    first: { accessToken: 'cn-token', region: 'cn', expiresAtMs: Date.now() + 60_000 },
    second: { accessToken: 'en-token', region: 'en', expiresAtMs: Date.now() + 60_000 },
  } }], ['local-runtime.auth.json', { version: 1, auth: { accessToken: 'en-token' } }]]);
  const request = await requestsFor(t, root);
  assert.deepEqual([request.token, request.region, request.membership], ['Bearer en-token', 'en', 'https://agent.minimax.io']);
});

test('a get for another account never joins the request still in flight for the previous one', async (t) => {
  const accounts = [{ token: 'cn-token', region: 'cn' }, { token: 'en-token', region: 'en' }];
  let reads = 0;
  const gate = (() => { let open; const promise = new Promise((resolve) => { open = resolve; }); return { promise, open }; })();
  const quota = createMiniMaxQuota({ readToken: async () => accounts[Math.min(reads++, 1)],
    fetch: async (url, options) => {
      await gate.promise;
      const token = options.headers.Authorization.slice(7);
      return { ok: true, json: async () => url.pathname.includes('membership') ? { op_group_id: 'g', token_plan_tier: token } : { model_remains: [model] } };
    } });
  try {
    const cn = quota.get(), en = quota.get();
    gate.open();
    assert.deepEqual([(await cn).tier, (await en).tier], ['cn-token', 'en-token']);
  } finally { quota.dispose(); }
});

test('prefers a non-video model entry when general is absent', () => {
  const windows = quotaWindows({ model_remains: [
    { model_name: 'MiniMax-Hailuo-Video', current_interval_remaining_percent: 80 },
    { model_name: 'MiniMax-M2.7', current_interval_remaining_percent: 75, current_weekly_remaining_percent: 45 },
  ] });
  assert.deepEqual(windows.map(({ id, remaining }) => [id, remaining]), [['interval', 75], ['weekly', 45]]);
});

test('binds to the owning Host dataDir before env fallbacks and skips logged-out auth-state profiles', async (t) => {
  const other = await account(t, [['auth/prod/cn/mcode-public/auth.json', profile('other-host-token')]]);
  const previous = process.env.MINIS_MAX_DATA_DIR;
  process.env.MINIS_MAX_DATA_DIR = other;
  t.after(() => { if (previous === undefined) delete process.env.MINIS_MAX_DATA_DIR; else process.env.MINIS_MAX_DATA_DIR = previous; });

  const unauthHost = await account(t, [
    ['auth/prod/cn/mcode-public/auth.json', profile('logged-out-token')],
    ['auth/prod/cn/mcode-public/auth-state.json', { status: 'logout_pending', region: 'cn' }],
  ]);
  const pluginDataDir = join(unauthHost, 'v2', 'plugin-data', 'liveboards', 'minimax-pet');
  await mkdir(pluginDataDir, { recursive: true });
  const signedOutQuota = createMiniMaxQuota({ dataDir: pluginDataDir, fetch: async () => assert.fail('must not query logged-out or other-host token') });
  try {
    assert.equal((await signedOutQuota.get()).status, 'signedOut');
  } finally { signedOutQuota.dispose(); }

  const activeHost = await account(t, [
    ['auth/prod/cn/mcode-public/auth.json', profile('stale-logout-token'), new Date()],
    ['auth/prod/cn/mcode-public/auth-state.json', { status: 'expired', region: 'cn' }],
    ['auth/prod/en/mcode-public/auth.json', profile('own-en-token'), new Date(Date.now() - 30_000)],
    ['auth/prod/en/mcode-public/auth-state.json', { status: 'authenticated', region: 'en' }],
  ]);
  const ownPluginDir = join(activeHost, 'v2', 'plugin-data', 'liveboards', 'minimax-pet');
  const calls = [];
  const ownQuota = createMiniMaxQuota({ dataDir: ownPluginDir, fetch: async (url, options) => {
    calls.push([url.origin, options.headers.Authorization]);
    return { ok: true, json: async () => calls.length === 1 ? { op_group_id: 'g' } : { model_remains: [model] } };
  } });
  try {
    assert.equal((await ownQuota.get()).status, 'ok');
    assert.deepEqual(calls[0], ['https://agent.minimax.io', 'Bearer own-en-token']);
  } finally { ownQuota.dispose(); }
});
