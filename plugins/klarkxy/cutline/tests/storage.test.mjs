// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { renameSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startApp } from './helpers.mjs';

const app = await startApp();
test.after(() => app.dispose());

/** @param {string} route @param {unknown} [body] */
async function api(route, body, status = 200) {
  const response = await fetch(app.base + route, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const result = await response.json();
  assert.equal(response.status, status, JSON.stringify(result));
  return result;
}

/** @param {string} name */
const save = (name, text = '检查') => api('/api/workflows', { workflow: { name, steps: [text] } });

test('Chinese workflow names survive disk round trips and updates stay separate', async () => {
  const names = ['日常剪辑', '视频1', '音频1', '片'.repeat(78) + '甲', '片'.repeat(78) + '乙'];
  const ids = new Set();
  for (const name of names) {
    const { id } = await save(name);
    assert.match(id, /^[a-z0-9-]{1,60}$/);
    ids.add(id);
    assert.equal((await api(`/api/workflows?id=${id}`)).name, name);
  }
  assert.equal(ids.size, names.length);
  const updated = await save('视频1', '更新');
  assert.ok(ids.has(updated.id));
  assert.equal((await api(`/api/workflows?id=${encodeURIComponent('音频1')}`)).steps[0].text, '检查');
  assert.equal((await api('/api/workflows')).length, names.length);
});

test('saving by name reuses legacy IDs and avoids unrelated occupied IDs', async () => {
  writeFileSync(path.join(app.dataDir, 'library', 'workflows', '2.json'),
    JSON.stringify({ id: '2', name: '视频2', created: '2026-01-01', steps: ['原版'] }));
  assert.equal((await api('/api/workflows?id=2')).name, '视频2');
  assert.notEqual((await save('音频2')).id, '2');
  const updated = await save('视频2', '修订');
  assert.equal(updated.id, '2');
  assert.equal(updated.created, '2026-01-01');
  assert.equal((await api('/api/workflows?id=2')).steps[0].text, '修订');
  assert.equal((await save('Podcast clean-up')).id, 'podcast-clean-up');
  assert.notEqual((await save('Podcast clean up')).id, 'podcast-clean-up');
});

test('transcript cache and guarded writes track ctime even with identical size and mtime', async () => {
  const file = path.join(app.dataDir, 'media', 'take.wav');
  const route = '/api/transcript?src=/media/take.wav';
  const stamp = new Date(1700000000000);
  const version = () => {
    const st = statSync(file);
    return `${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
  };
  writeFileSync(file, 'old');
  utimesSync(file, stamp, stamp);
  const first = version();
  const old = { words: [['old', 0, 1]], sourceVersion: first };
  await api(route, old);
  assert.equal((await api(route)).transcript.words[0][0], 'old');
  await delay(30);
  writeFileSync(file + '.new', 'new');
  utimesSync(file + '.new', stamp, stamp);
  renameSync(file + '.new', file);
  const current = version();
  assert.deepEqual(current.split(':').slice(0, 2), first.split(':').slice(0, 2));
  assert.notEqual(current, first);
  assert.equal((await api(route)).transcript, null);
  await api(route, old, 409);
  assert.equal((await api(route)).transcript, null);
  await api(route, { words: [['new', 0, 1]], sourceVersion: current });
  for (const sourceVersion of [first, '', null, [current]]) await api(route, { ...old, sourceVersion }, 409);
  assert.equal((await api(route)).transcript.words[0][0], 'new');
  await api(route, { words: [['import', 0, 1]] });
  assert.equal((await api(route)).transcript.words[0][0], 'import');
});
