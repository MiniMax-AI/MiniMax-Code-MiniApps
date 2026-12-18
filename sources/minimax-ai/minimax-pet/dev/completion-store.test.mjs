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

test('a completion keeps whether its text was cut and the Host time before its turn', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'pet-inbox-test-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const long = { ...row('a', 'turn-b', 5), text: 'x'.repeat(6001), afterHostUpdatedAtMs: 100 };
  const store = createCompletionStore(directory);
  await store.apply({ action: 'complete', row: long });
  await store.apply({ action: 'complete', row: { ...row('b', 'turn-b', 6), afterHostUpdatedAtMs: -1 } });
  const restored = createCompletionInbox();
  restored.restore(await createCompletionStore(directory).get());
  const a = restored.rows.find((item) => item.sessionId === 'a');
  assert.deepEqual([a.text.length, a.truncated, a.afterHostUpdatedAtMs], [6000, true, 100]);
  assert.deepEqual([restored.rows.find((item) => item.sessionId === 'b').truncated, restored.rows.find((item) => item.sessionId === 'b').afterHostUpdatedAtMs], [false, null]);
  assert.equal(restored.view('a', 'turn-b').truncated, true);
  await store.apply({ action: 'view', sessionId: 'a', turnId: 'turn-b' });
  const viewed = (await createCompletionStore(directory).get()).find((item) => item.sessionId === 'a');
  assert.deepEqual([viewed.text, viewed.truncated, viewed.viewed], ['', false, true]);
});

test('a slow initial get never overwrites a completion committed concurrently', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'pet-inbox-test-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  await createCompletionStore(directory).apply({ action: 'complete', row: row('old', 'turn-0', 1) });
  let reads = 0, releaseFirstRead;
  const firstReadGate = new Promise((resolve) => { releaseFirstRead = resolve; });
  const { readFile } = await import('node:fs/promises');
  const store = createCompletionStore(directory, {
    readFile: async (...args) => {
      const text = await readFile(...args);
      if (++reads === 1) await firstReadGate;
      return text;
    },
  });
  const pendingGet = store.get();
  const firstApply = store.apply({ action: 'complete', row: row('fresh', 'turn-1', 2) });
  setTimeout(releaseFirstRead, 15);
  await Promise.all([pendingGet, firstApply]);
  await store.apply({ action: 'complete', row: row('after', 'turn-2', 3) });
  const persisted = await createCompletionStore(directory).get();
  assert.deepEqual(persisted.map((item) => item.sessionId).sort(), ['after', 'fresh', 'old']);
});

test('a same-turn completion upgrade persists across store restart without resurrecting viewed records', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'pet-inbox-test-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const store = createCompletionStore(directory);
  await store.apply({ action: 'complete', row: { ...row('a', 'turn-1', 10), text: 'Half ', truncated: true } });
  await store.apply({ action: 'complete', row: { ...row('a', 'turn-1', 11), text: 'Half full', truncated: false } });
  await store.apply({ action: 'complete', row: { ...row('a', 'turn-1', 12), text: 'Ha', truncated: true } });
  const reloaded = (await createCompletionStore(directory).get()).find((item) => item.sessionId === 'a');
  assert.deepEqual([reloaded.text, reloaded.truncated, reloaded.viewed], ['Half full', false, false]);
  await store.apply({ action: 'view', sessionId: 'a', turnId: 'turn-1' });
  await store.apply({ action: 'complete', row: { ...row('a', 'turn-1', 20), text: 'Half full longer', truncated: false } });
  const afterView = (await createCompletionStore(directory).get()).find((item) => item.sessionId === 'a');
  assert.deepEqual([afterView.text, afterView.viewed], ['', true]);
});

test('authoritative final replies upgrade provisional multi-message and tail-clipped stream records across restart', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'pet-inbox-test-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const store = createCompletionStore(directory);
  // Multi-message provisional stream ("Checking\n\nDone") upgraded by shorter authoritative final reply ("Done").
  await store.apply({ action: 'complete', row: { ...row('multi', 'turn-1', 10), text: 'Checking the directory\n\nDone', truncated: true, exactPrefix: false } });
  await store.apply({ action: 'complete', row: { ...row('multi', 'turn-1', 11), text: 'Done', truncated: false, exactPrefix: true } });
  await store.apply({ action: 'complete', row: { ...row('multi', 'turn-1', 12), text: 'Checking the directory\n\nDone', truncated: true, exactPrefix: false } });
  // 25,000-char tail-clipped provisional stream (6,000-char interior) upgraded by authoritative start-anchored 6,000-char prefix.
  const full = `${'b'.repeat(11)}${'a'.repeat(25_000)}`;
  const interior = full.slice(-24_000).slice(0, 6000);
  await store.apply({ action: 'complete', row: { ...row('clipped', 'turn-2', 20), text: interior, truncated: true, exactPrefix: false } });
  await store.apply({ action: 'complete', row: { ...row('clipped', 'turn-2', 21), text: full, truncated: true, exactPrefix: true } });
  const persisted = await createCompletionStore(directory).get();
  const multi = persisted.find((item) => item.sessionId === 'multi');
  const clipped = persisted.find((item) => item.sessionId === 'clipped');
  assert.deepEqual([multi.text, multi.exactPrefix, multi.truncated], ['Done', true, false]);
  assert.equal(clipped.text.startsWith('bbbbbbbbbbb'), true);
  assert.deepEqual([clipped.exactPrefix, clipped.truncated], [true, true]);
});

test('F-5ffc0e: viewed completion tombstones are bounded across store, disk load, and inbox without dropping unread records', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'pet-inbox-test-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const store = createCompletionStore(directory);
  for (let i = 1; i <= 5; i++) {
    await store.apply({ action: 'complete', row: row(`unread-${i}`, `t-u-${i}`, i) });
  }
  for (let i = 1; i <= 80; i++) {
    const id = `viewed-${i}`;
    await store.apply({ action: 'complete', row: row(id, `t-v-${i}`, 100 + i) });
    await store.apply({ action: 'view', sessionId: id, turnId: `t-v-${i}` });
  }
  const persisted = await createCompletionStore(directory).get();
  const unreadIds = persisted.filter((item) => !item.viewed).map((item) => item.sessionId);
  const viewedRows = persisted.filter((item) => item.viewed);
  assert.equal(unreadIds.length, 5, 'all active unread completions must be preserved even if older than viewed tombstones');
  assert.equal(viewedRows.length, 64, 'viewed tombstones on disk and GET responses are capped to 64 newest entries');
  assert.equal(viewedRows.some((item) => item.sessionId === 'viewed-16'), false, 'oldest viewed tombstones are pruned');
  assert.equal(viewedRows.some((item) => item.sessionId === 'viewed-80'), true, 'newest viewed tombstones are retained');

  const inbox = createCompletionInbox();
  for (let i = 1; i <= 80; i++) {
    inbox.complete(row(`mem-${i}`, `tm-${i}`, i), { viewed: true });
  }
  inbox.complete(row('mem-unread', 'tm-u', 0));
  assert.equal(inbox.count, 1);
  assert.equal(inbox.retainedCount <= 65, true, 'in-memory inbox also bounds viewed tombstones');
});
