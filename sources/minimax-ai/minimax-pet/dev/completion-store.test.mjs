import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createCompletionInbox } from '../miniapp/client/completion-inbox.mjs';
import { createCompletionStore } from '../miniapp/node/completion-store.mjs';

const row = (sessionId, turnId, updatedAtMs) => ({ sessionId, turnId, updatedAtMs, title: sessionId, text: 'preview' });

test('unread survives restart and reading one turn never clears a later turn', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'pet-inbox-test-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  let store = createCompletionStore(directory);
  await Promise.all([
    store.apply({ action: 'complete', row: row('a', 'turn-a', 1) }),
    store.apply({ action: 'complete', row: row('b', 'turn-b', 2) }),
  ]);
  store = createCompletionStore(directory);
  const inbox = createCompletionInbox();
  inbox.restore(await store.get());
  assert.deepEqual(inbox.rows.map((item) => item.sessionId), ['b', 'a']);
  assert.equal(inbox.view('a', 'stale-turn'), undefined);
  assert.equal(inbox.count, 2);
  await store.apply({ action: 'complete', row: row('a', 'later', 3) });
  await store.apply({ action: 'view', sessionId: 'a', turnId: 'turn-a' });
  assert.equal((await store.get()).find((item) => item.sessionId === 'a').viewed, false);
  await store.apply({ action: 'view', sessionId: 'a', turnId: 'later' });
  store = createCompletionStore(directory);
  const after = createCompletionInbox();
  after.restore(await store.get());
  assert.deepEqual(after.rows.map((item) => item.sessionId), ['b']);
  assert.equal((await store.get()).find((item) => item.sessionId === 'a').text, '');
});
