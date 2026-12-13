import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import {
  accountErrorText,
  hasAuthEvidence,
  runtimeRootCandidates,
  selectAuthRecord,
} from '../miniapp/node/host-access.mjs';
import { disposeTemp, tempDir } from './helpers.mjs';

const NOW = 1_700_000_000_000;

test('the latest unexpired record wins', () => {
  const chosen = selectAuthRecord([
    { accessToken: 'older', expiresAtMs: NOW + 120_000 },
    { accessToken: 'newer', expiresAtMs: NOW + 300_000 },
  ], NOW);
  assert.equal(chosen.status, 'ok');
  assert.equal(chosen.accessToken, 'newer');
});

test('a record without a usable expiry is never sent', () => {
  assert.equal(selectAuthRecord([{ accessToken: 'a', expiresAtMs: 0 }], NOW).status, 'expired');
  assert.equal(selectAuthRecord([{ accessToken: 'a' }], NOW).status, 'expired');
  assert.equal(selectAuthRecord([{ accessToken: 'a', expiresAtMs: NOW - 1 }], NOW).status, 'expired');
  // 快到期的不算：留一分钟余量，免得请求发出去时正好过期。
  assert.equal(selectAuthRecord([{ accessToken: 'a', expiresAtMs: NOW + 30_000 }], NOW).status, 'expired');
  assert.equal(selectAuthRecord([{ accessToken: 'a', expiresAtMs: NOW + 120_000 }], NOW).status, 'ok');
});

test('no token at all is reported as missing, not expired', () => {
  assert.equal(selectAuthRecord([], NOW).status, 'missing');
  assert.equal(selectAuthRecord([{ refreshToken: 'r' }], NOW).status, 'missing');
});

test('the candidates put the environment variables before the home directory', () => {
  const candidates = runtimeRootCandidates(
    { MINIMAX_DATA_DIR: '/custom', MCODE_DATA_DIR: '/other' },
    '/home/user',
  );
  assert.deepEqual(candidates, ['/custom', '/other', '/home/user/.minimax']);
});

test('a directory that holds the credentials is recognised as the runtime root', async () => {
  const dir = await tempDir('token-usage-root-');
  try {
    const custom = join(dir, 'custom');
    await mkdir(join(custom, 'auth', 'prod', 'cn'), { recursive: true });
    await writeFile(join(custom, 'auth', 'prod', 'cn', 'auth.json'), '{"records":{}}');
    assert.equal(await hasAuthEvidence(custom), true);
    assert.equal(await hasAuthEvidence(join(dir, 'empty')), false);
  } finally {
    await disposeTemp(dir);
  }
});

test('the runtime database is only stat-ed, never opened', async (t) => {
  if (process.platform === 'win32') {
    t.skip('Windows has no FIFO');
    return;
  }
  const dir = await tempDir('token-usage-fifo-');
  try {
    const custom = join(dir, 'custom');
    await mkdir(join(custom, 'v2', 'sqlite'), { recursive: true });
    // 命名管道一打开就会一直阻塞：真去读这个文件，解析就会卡住。
    await promisify(execFile)('mkfifo', [join(custom, 'v2', 'sqlite', 'runtime-state.sqlite')]);
    const home = join(dir, 'home');
    await mkdir(home, { recursive: true });
    const outcome = await Promise.race([
      import('../miniapp/node/host-access.mjs').then((module) =>
        module.resolveRuntimeRoot({ MINIMAX_DATA_DIR: custom }, home).then((value) => ({ value })),
      ),
      new Promise((resolve) => setTimeout(() => resolve({ timedOut: true }), 2000)),
    ]);
    assert.equal(outcome.timedOut, undefined, 'resolveRuntimeRoot must not open the runtime database');
    assert.equal(outcome.value, join(home, '.minimax'));
  } finally {
    await disposeTemp(dir);
  }
});

test('the error text comes from us and never repeats the server wording', () => {
  const text = accountErrorText(1004);
  assert.match(text.en, /expired/i);
  assert.match(accountErrorText(5001).zh, /5001/);
  assert.equal(Object.prototype.hasOwnProperty.call(accountErrorText(5001), 'statusMsg'), false);
});
