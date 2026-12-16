// Regression tests for Docx Studio's file routes: Save As must not replace an existing file without
// confirmation, and a document saved to a custom folder must open with the system app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { start } from '../miniapp/node/server.mjs';

async function boot(ctx = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'docx-studio-test-'));
  const probe = createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  const app = await start({ dataDir, pluginRoot: new URL('..', import.meta.url).pathname, listen: { host: '127.0.0.1', port }, signal: new AbortController().signal, logger: { error() {} }, ...ctx });
  const post = async (path, body) => {
    const res = await fetch('http://127.0.0.1:' + port + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return { app, post, dataDir, cleanup: async () => { await app.dispose(); await rm(dataDir, { recursive: true, force: true }); } };
}

test('Save As refuses to replace an existing file without confirmation', async () => {
  const { app, post, dataDir, cleanup } = await boot();
  try {
    const first = await post('/api/doc/save', { name: 'report.docx', bytes: [1, 2, 3] });
    assert.equal(first.status, 200);
    const second = await post('/api/doc/save', { name: 'report.docx', bytes: [9, 9] });
    assert.equal(second.status, 409);
    assert.equal(second.body.code, 'exists');
    assert.deepEqual([...await readFile(join(dataDir, 'docs', 'report.docx'))], [1, 2, 3], 'the original file is untouched');
    const confirmed = await post('/api/doc/save', { name: 'report.docx', bytes: [9, 9], overwrite: true });
    assert.equal(confirmed.status, 200);
    assert.deepEqual([...await readFile(join(dataDir, 'docs', 'report.docx'))], [9, 9]);
  } finally { await cleanup(); }
});

test('Save As dialog flow: a new name saves once; an existing name needs confirmation', async () => {
  const { app, post, cleanup } = await boot();
  try {
    // New filename: the first request succeeds and is the one whose response the editor keeps.
    const fresh = await post('/api/doc/save', { name: 'fresh.docx', bytes: [1] });
    assert.equal(fresh.status, 200);
    assert.equal(fresh.body.path.endsWith('fresh.docx'), true);
    // Existing filename: the first request conflicts, the second (after confirmation) succeeds.
    const conflict = await post('/api/doc/save', { name: 'fresh.docx', bytes: [2] });
    assert.equal(conflict.status, 409);
    const confirmed = await post('/api/doc/save', { name: 'fresh.docx', bytes: [2], overwrite: true });
    assert.equal(confirmed.status, 200);
    assert.deepEqual([...await readFile(confirmed.body.path)], [2]);
  } finally { await cleanup(); }
});

test('a document saved to a custom folder opens with the system app', async () => {
  const saveDir = await mkdtemp(join(tmpdir(), 'docx-studio-folder-'));
  const outsidePath = join(tmpdir(), 'docx-studio-elsewhere-' + Date.now() + '.docx');
  const { app, post, cleanup } = await boot();
  try {
    assert.equal((await post('/api/save-dir/set', { dir: saveDir })).status, 200);
    const saved = await post('/api/doc/save', { name: 'notes.docx', bytes: [1, 2, 3] });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.path, join(saveDir, 'notes.docx'));
    const opened = await post('/api/doc/open-with', { path: saved.body.path });
    assert.equal(opened.status, 200, 'a file in the chosen folder may be opened');
    const outsidePath = join(tmpdir(), 'docx-studio-elsewhere-' + Date.now() + '.docx');
    await writeFile(outsidePath, Buffer.from([1]));
    const outside = await post('/api/doc/open-with', { path: outsidePath });
    assert.equal(outside.status, 403, 'files outside both folders are still refused');
  } finally { await cleanup(); await rm(saveDir, { recursive: true, force: true }); await rm(outsidePath, { force: true }).catch(() => {}); }
});
