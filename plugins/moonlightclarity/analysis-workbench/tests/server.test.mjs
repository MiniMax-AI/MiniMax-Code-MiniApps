import assert from 'node:assert/strict';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { launch, makePdf, pluginRoot } from './helpers.mjs';

test('the page and everything it needs are served, with a strict policy', async (t) => {
  const { base } = await launch(t);
  const html = await fetch(`${base}/dashboard`);
  assert.match(html.headers.get('content-security-policy'), /default-src 'self'/);
  const text = await html.text();
  for (const [, path] of text.matchAll(/(?:href|src)="([^"]+)"/g)) if (path.startsWith('/')) assert.equal((await fetch(base + path)).status, 200, path);
  assert.equal((await fetch(`${base}/fonts/Oxanium-Variable.ttf`)).status, 200);
  const script = await readFile(join(pluginRoot, 'miniapp/client/analysis.js'), 'utf8');
  assert.doesNotMatch(script, /innerHTML|insertAdjacentHTML|\beval\(/);
});

test('page and Agent share one analysis, and it survives a restart', async (t) => {
  const first = await launch(t);
  const { id } = await first.page('analysis', { title: 'Shared' });
  await first.agent('add', { items: [{ title: 'From the Agent', role: 'hypothesis' }] });
  await first.page(`analysis/${id}/ops`, { op: 'add', title: 'From the page' });
  await first.app.dispose();
  const second = await launch(t, first.dataDir);
  assert.deepEqual((await second.agent('open')).outline.map((item) => item.title), ['From the Agent', 'From the page']);
});

test('the page names items by a fixed ID, so an edit reaches the right one after a move', async (t) => {
  const { page, agent } = await launch(t);
  const { id } = await page('analysis', { title: 'Moves' });
  await page(`analysis/${id}/ops`, { op: 'add', items: [{ title: 'A' }, { title: 'B' }] });
  const [a] = (await page(`analysis/${id}`)).outline;
  await agent('move', { address: 'O 1', position: 2 });
  await page(`analysis/${id}/ops`, { op: 'edit', address: a.id, title: 'A, edited' });
  assert.deepEqual((await page(`analysis/${id}`)).outline.map((item) => item.title), ['B', 'A, edited']);
});

test('undo steps back through changes by either side, then says there is nothing left', async (t) => {
  const { page, agent } = await launch(t);
  const { id } = await page('analysis', { title: 'Undo' });
  await agent('add', { title: 'One' });
  await page(`analysis/${id}/ops`, { op: 'add', title: 'Two' });
  await page(`analysis/${id}/undo`, {});
  assert.deepEqual((await page(`analysis/${id}`)).outline.map((item) => item.title), ['One']);
  await page(`analysis/${id}/undo`, {});
  await assert.rejects(page(`analysis/${id}/undo`, {}), /ANALYSIS_UNDO/);
});

test('a PDF from the page keeps its page numbers, and one without text is refused', async (t) => {
  const { page } = await launch(t);
  const { id } = await page('analysis', { title: 'PDF' });
  const send = (pdf) => page(`analysis/${id}/sources`, { name: 'report.pdf', pdfBase64: pdf.toString('base64') });
  assert.equal((await send(makePdf(['Alpha', 'Beta', 'Gamma']))).pages, 3);
  assert.match((await page(`analysis/${id}/sources/1/3`)).text, /Gamma/);
  await assert.rejects(send(makePdf([''])), /no selectable text/);
  await assert.rejects(send(Buffer.from('not a pdf')), /4\d\d /);
});

test('export as JSON comes back whole, and Markdown is readable', async (t) => {
  const { page, agent, base } = await launch(t);
  const { workspace } = await agent('create', { title: 'Portable', kiq: 'Which?', bluf: 'This one.', items: [{ title: 'Claim', role: 'claim' }] });
  await agent('add_source', { title: 'S', text: 'Source text' });
  const json = await (await fetch(`${base}/api/analysis/${workspace}/export?format=json`)).text();
  const again = await page('analysis/import', { json });
  assert.notEqual(again.id, workspace);
  assert.equal(again.outline[0].title, 'Claim');
  assert.equal(again.sources.length, 1);
  assert.match(await (await fetch(`${base}/api/analysis/${workspace}/export?format=markdown`)).text(), /# Portable[\s\S]*\*\*Bottom line:\*\* This one\.[\s\S]*Claim/);
  await assert.rejects(page('analysis/import', { json: '{"title":"x"}' }), /not an analysis export/);
});

test('folders hold analyses, and a damaged folder file hides none of them', async (t) => {
  const { page, dataDir } = await launch(t);
  const { id } = await page('analysis', { title: 'Filed' });
  await page('analysis/folders', { expectedRevision: 0, operations: [{ type: 'create_folder', name: 'Work' }] });
  const { folderOrganization } = await page('analysis');
  const [folder] = folderOrganization.folders;
  await page('analysis/folders', { expectedRevision: 1, operations: [{ type: 'assign', rootId: id, folderId: folder.id }] });
  assert.equal((await page('analysis')).workspaces[0].folderId, folder.id);
  await assert.rejects(page('analysis/folders', { expectedRevision: 1, operations: [{ type: 'delete_folder', folderId: folder.id }] }), /409/);
  await assert.rejects(page('analysis/folders', { expectedRevision: 2, operations: [{ type: 'delete_folder', folderId: folder.id }] }), /FOLDER_NOT_EMPTY/);
  await writeFile(join(dataDir, 'analysis-folders.json'), '{');
  assert.equal((await page('analysis')).workspaces.length, 1);
});

test('the whole catalogue is searchable, and a method can be kept and used again', async (t) => {
  const { page, agent } = await launch(t);
  const { id } = await page('analysis', { title: 'Methods' });
  assert.equal((await page(`analysis/${id}/methods`)).methods.length, 581);
  await agent('method_add', { title: 'House check', steps: [{ title: 'Look twice' }] });
  await agent('method_save', { method: 'M 1' });
  const [kept] = (await page('analysis-methods')).methods;
  assert.equal(kept.name, 'House check');
  await page(`analysis-methods/${kept.id}/use`, { workspace: id });
  assert.equal((await page(`analysis/${id}`)).methods.length, 2);
  await page(`analysis-methods/${kept.id}`, undefined, 'DELETE');
  assert.deepEqual((await page('analysis-methods')).methods, []);
});

test('the picture is a standalone SVG', async (t) => {
  const { agent, base } = await launch(t);
  const { workspace } = await agent('create', { title: '<b>&"', items: [{ title: '<script>' }] });
  const response = await fetch(`${base}/api/analysis/${workspace}/picture`);
  assert.match(response.headers.get('content-type'), /svg/);
  assert.doesNotMatch(await response.text(), /<script>|<b>/);
});

test('deleting removes the analysis and its checkpoints; a damaged file is left alone', async (t) => {
  const { page, agent, dataDir } = await launch(t);
  const damaged = '00000000-0000-4000-8000-000000000000.json';
  const { id } = await page('analysis', { title: 'Gone' });
  await agent('checkpoint', { label: 'x' });
  const folder = (await readdir(dataDir, { withFileTypes: true })).find((entry) => entry.isDirectory()).name;
  await writeFile(join(dataDir, folder, damaged), '{"title":');
  await page(`analysis/${id}`, undefined, 'DELETE');
  assert.deepEqual(await readdir(join(dataDir, folder)), [damaged]);
  assert.deepEqual((await page('analysis')).workspaces, []);
});

test('unknown routes, bad bodies, other sites, and oversized bodies get clean errors', async (t) => {
  const { page, base, log } = await launch(t);
  const { id } = await page('analysis', { title: 'Routes' });
  const status = async (path, options) => (await fetch(base + path, options)).status;
  assert.equal(await status('/api/analysis/../../package.json'), 404);
  assert.equal(await status('/api/analysis/ffffffff-ffff-4fff-8fff-ffffffffffff'), 404);
  assert.equal(await status(`/api/analysis/${id}/ops`, { method: 'POST', body: '{"op":"constructor"}' }), 400);
  assert.equal(await status(`/api/analysis/${id}/ops`, { method: 'POST', body: Buffer.from([0x22, 0xff, 0x22]) }), 400);
  assert.equal(await status(`/api/analysis/${id}/ops`, { method: 'POST', body: 'x'.repeat(2 * 1024 * 1024 + 1) }), 413);
  assert.equal(await status(`/api/analysis/${id}`, { method: 'DELETE', headers: { 'sec-fetch-site': 'cross-site' } }), 403);
  assert.deepEqual(log.filter(([level]) => level === 'error'), []);
});

test('open pages hear about changes, and dispose finishes with a page still connected', async (t) => {
  const { page, base, app } = await launch(t);
  const stream = (await fetch(`${base}/api/events`)).body.pipeThrough(new TextDecoderStream()).getReader();
  assert.match((await stream.read()).value, /connected/);
  const { id } = await page('analysis', { title: 'Live' });
  assert.equal(JSON.parse((await stream.read()).value.slice(6)).id, id);
  const began = Date.now();
  await app.dispose();
  assert.ok(Date.now() - began < 2000);
});
