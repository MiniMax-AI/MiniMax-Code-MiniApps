import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { start } from '../miniapp/node/server.mjs';
import { disposeTemp, fakeContext, freePort, tempDir } from './helpers.mjs';

const TOKEN = 'test-token-that-must-never-be-served';

async function boot(root) {
  const controller = new AbortController();
  const port = await freePort();
  const context = fakeContext(root, { port, signal: controller.signal });
  await mkdir(context.dataDir, { recursive: true });
  const lifecycle = await start(context);
  return { context, controller, port, lifecycle };
}

async function withRuntimeHome(dir, fn) {
  const home = join(dir, 'home');
  const runtime = join(home, '.minimax');
  await mkdir(join(runtime, 'auth', 'prod', 'cn'), { recursive: true });
  // 一条已经过期的记录：开启开关后应当读到它、并且因为过期而不发出去。
  await writeFile(
    join(runtime, 'auth', 'prod', 'cn', 'auth.json'),
    JSON.stringify({ records: { one: { accessToken: TOKEN, expiresAtMs: 1 } } }),
  );
  const previousHome = process.env.HOME;
  const previousDataDir = process.env.MINIMAX_DATA_DIR;
  process.env.HOME = home;
  process.env.MINIMAX_DATA_DIR = runtime;
  try {
    return await fn();
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousDataDir === undefined) delete process.env.MINIMAX_DATA_DIR;
    else process.env.MINIMAX_DATA_DIR = previousDataDir;
  }
}

test('the account feed stays off until the user turns it on', async () => {
  const dir = await tempDir('token-usage-switch-');
  const { controller, port, lifecycle } = await boot(dir);
  const base = `http://127.0.0.1:${port}`;
  try {
    await withRuntimeHome(dir, async () => {
      const state = await (await fetch(`${base}/api/state`)).json();
      assert.equal(state.settings.readAccountData, false, 'the switch defaults to off');
      assert.equal(state.account.ok, false);
      assert.equal(state.account.code, 'account_disabled');
      assert.ok(!JSON.stringify(state).includes(TOKEN), 'the token never reaches the response');

      const saved = await fetch(`${base}/api/settings`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ readAccountData: true }),
      });
      assert.equal(saved.status, 200);

      const after = await (await fetch(`${base}/api/state`)).json();
      assert.equal(after.settings.readAccountData, true);
      assert.notEqual(after.account.code, 'account_disabled', 'turning the switch on reaches the credential file');
      assert.equal(after.account.code, 'auth_expired', 'an expired credential is not sent');
      assert.ok(!JSON.stringify(after).includes(TOKEN), 'the token never reaches the response');
    });
  } finally {
    await lifecycle.dispose();
    controller.abort();
    await disposeTemp(dir);
  }
});

test('the account feed can be turned off again', async () => {
  const dir = await tempDir('token-usage-switch-off-');
  const { controller, port, lifecycle } = await boot(dir);
  const base = `http://127.0.0.1:${port}`;
  try {
    await withRuntimeHome(dir, async () => {
      await fetch(`${base}/api/settings`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ readAccountData: true }),
      });
      const on = await (await fetch(`${base}/api/state`)).json();
      assert.notEqual(on.account.code, 'account_disabled');

      await fetch(`${base}/api/settings`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ readAccountData: false }),
      });
      const off = await (await fetch(`${base}/api/state`)).json();
      assert.equal(off.settings.readAccountData, false);
      assert.equal(off.account.code, 'account_disabled');
    });
  } finally {
    await lifecycle.dispose();
    controller.abort();
    await disposeTemp(dir);
  }
});
