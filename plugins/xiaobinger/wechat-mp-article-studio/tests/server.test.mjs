// @ts-check
//
// End-to-end tests for the routes, against a real server on a throwaway data
// directory — never the user's own.
//
// The review of 1.2.0 reproduced this: save a manual cover prompt on v1, edit
// the body to create v2, then edit or reset the cover prompt on v2 — and v1's
// prompt changed with it. These tests run that sequence through the routes and
// check both the live state and what was persisted.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { start } from '../miniapp/node/server.mjs';

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * @returns {Promise<number>}
 */
function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = address && typeof address === 'object' ? address.port : 0;
      probe.close(() => (port ? resolve(port) : reject(new Error('no port'))));
    });
  });
}

/**
 * @param {(base: string, dataDir: string) => Promise<void>} run
 */
async function withServer(run) {
  const dataDir = await mkdtemp(join(tmpdir(), 'studio-server-'));
  const port = await freePort();
  const controller = new AbortController();
  const runtime = await start({
    dataDir,
    pluginRoot: packageRoot,
    listen: { port, host: '127.0.0.1' },
    logger: { info() {}, warn() {}, error() {} },
    signal: controller.signal,
  });
  try {
    await run(`http://127.0.0.1:${port}`, dataDir);
  } finally {
    controller.abort();
    await runtime.dispose();
    await rm(dataDir, { recursive: true, force: true });
  }
}

/**
 * @param {string} base
 * @param {string} path
 * @param {string} method
 * @param {any} [body]
 */
async function call(base, path, method, body) {
  const response = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

/**
 * @param {string} base
 * @param {string} id
 */
async function readDraft(base, id) {
  const state = await call(base, '/api/state', 'GET');
  return (state.body.drafts || []).find((/** @type {any} */ draft) => draft.id === id);
}

test('editing a prompt on v2 leaves the prompt of v1 alone', async () => {
  await withServer(async (base, dataDir) => {
    const created = await call(base, '/api/drafts', 'POST', { topic: '主题', body: '## 小节\n\n正文' });
    assert.equal(created.status, 201);
    const v1 = created.body.draft.id;

    const saved = await call(base, `/api/drafts/${v1}/prompt`, 'POST', { slot: 'cover', prompt: 'v1 的手写提示词' });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.promptSource, 'manual');

    const patched = await call(base, `/api/drafts/${v1}`, 'PATCH', { body: '## 小节\n\n改过的正文' });
    assert.equal(patched.status, 200);
    const v2 = patched.body.draft.id;
    assert.notEqual(v2, v1);
    assert.equal(patched.body.draft.version, 2);

    // The new version starts from the prompt of the old one…
    const beforeEdit = await readDraft(base, v2);
    assert.equal(beforeEdit.plan.cover.prompt, 'v1 的手写提示词');

    // …and editing it must not reach back into v1.
    const edited = await call(base, `/api/drafts/${v2}/prompt`, 'POST', { slot: 'cover', prompt: 'v2 的手写提示词' });
    assert.equal(edited.status, 200);

    const first = await readDraft(base, v1);
    const second = await readDraft(base, v2);
    assert.equal(first.plan.cover.prompt, 'v1 的手写提示词', "v1's prompt was changed by an edit on v2");
    assert.equal(first.plan.cover.promptSource, 'manual');
    assert.equal(second.plan.cover.prompt, 'v2 的手写提示词');

    // What was persisted says the same.
    const state = JSON.parse(await readFile(join(dataDir, 'state.json'), 'utf8'));
    const storedFirst = state.drafts.find((/** @type {any} */ draft) => draft.id === v1);
    const storedSecond = state.drafts.find((/** @type {any} */ draft) => draft.id === v2);
    assert.equal(storedFirst.promptOverrides.cover.prompt, 'v1 的手写提示词');
    assert.equal(storedSecond.promptOverrides.cover.prompt, 'v2 的手写提示词');
  });
});

test('resetting a prompt on v2 does not clear the prompt of v1', async () => {
  await withServer(async (base) => {
    const created = await call(base, '/api/drafts', 'POST', { topic: '主题', body: '## 小节\n\n正文' });
    const v1 = created.body.draft.id;
    await call(base, `/api/drafts/${v1}/prompt`, 'POST', { slot: 'cover', prompt: 'v1 的手写提示词' });

    const patched = await call(base, `/api/drafts/${v1}`, 'PATCH', { body: '## 小节\n\n改过的正文' });
    const v2 = patched.body.draft.id;

    const reset = await call(base, `/api/drafts/${v2}/prompt`, 'POST', { slot: 'cover', prompt: '' });
    assert.equal(reset.status, 200);
    assert.equal(reset.body.promptSource, 'auto');

    const first = await readDraft(base, v1);
    const second = await readDraft(base, v2);
    assert.equal(first.plan.cover.promptSource, 'manual', "v1's prompt was cleared by a reset on v2");
    assert.equal(first.plan.cover.prompt, 'v1 的手写提示词');
    assert.equal(second.plan.cover.promptSource, 'auto');
  });
});

test('a prompt for a slot that does not exist is refused, and nothing is written', async () => {
  await withServer(async (base) => {
    const created = await call(base, '/api/drafts', 'POST', { topic: '主题', body: '## 小节\n\n正文' });
    const id = created.body.draft.id;

    const refused = await call(base, `/api/drafts/${id}/prompt`, 'POST', { slot: 'illustration-9', prompt: 'x' });
    assert.equal(refused.status, 400);
    assert.equal(refused.body.error, 'slot_not_found');

    const draft = await readDraft(base, id);
    assert.deepEqual(draft.promptOverrides || {}, {});
  });
});

test('an unknown draft is a 404 on every route that names one', async () => {
  await withServer(async (base) => {
    for (const [path, method, body] of [
      ['/api/drafts/nope/prompt', 'POST', { slot: 'cover', prompt: 'x' }],
      ['/api/drafts/nope/prompt-suggest', 'POST', { slot: 'cover' }],
      ['/api/drafts/nope/render', 'POST', { target: 'all' }],
    ]) {
      const answer = await call(base, path, method, body);
      assert.equal(answer.status, 404, path);
      assert.equal(answer.body.error, 'draft_not_found', path);
    }
  });
});
