import assert from 'node:assert/strict';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { launch, makePdf } from './helpers.mjs';

const question = {
  title: 'Outage', kiq: 'What caused the outage?', depth: 'structured',
  items: [
    { title: 'Causes', role: 'question', children: [{ title: 'Bad deploy', role: 'hypothesis' }, { title: 'Disk full', role: 'alternative' }] },
    { title: 'Deploy came first', role: 'evidence', note: 'Deploy 10:00, errors 10:05' },
  ],
};

test('the tool server offers one tool and answers the protocol', async (t) => {
  const { rpc, base, agent } = await launch(t);
  const started = await rpc('initialize', { protocolVersion: '2025-03-26' });
  assert.equal(started.result.protocolVersion, '2025-03-26');
  assert.deepEqual((await rpc('tools/list')).result.tools.map((tool) => tool.name), ['analysis']);
  assert.equal((await rpc('nothing')).error.code, -32601);
  assert.equal((await rpc('tools/call', { name: 'analysis_delete', arguments: {} })).error.code, -32602);
  const post = (body) => fetch(`${base}/mcp/analysis-workbench`, { method: 'POST', body });
  assert.equal((await post(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }))).status, 202);
  assert.equal((await post('{')).status, 400);
  assert.equal((await fetch(`${base}/mcp/analysis-workbench`)).status, 405);
  await assert.rejects(agent('delete'), /ANALYSIS_INVALID: action is one of/);
});

test('an analysis is built in one call and read back with its gaps', async (t) => {
  const { agent } = await launch(t);
  const { workspace, placed } = await agent('create', { ...question, links: [{ address: 'O 2', to: 'O 1.1', relation: 'supports', weight: 'strong', diagnostic: true }] });
  assert.deepEqual(placed, ['O 1 Causes', 'O 1.1 Bad deploy', 'O 1.2 Disk full', 'O 2 Deploy came first'], 'the Agent is told where its items are');
  const view = await agent('open', { workspace });
  assert.deepEqual(view.outline.map((item) => item.address), ['O 1', 'O 1.1', 'O 1.2', 'O 2']);
  assert.equal(view.brief.kiq, question.kiq);
  assert.equal(view.links[0].diagnostic, true);
  assert.equal(view.calibration.met, false);
  assert.ok(view.calibration.gaps.length);
  assert.equal(view.calibration.criteria.met + view.calibration.gaps.length, view.calibration.criteria.total, 'progress counts the criteria of the chosen depth');
  assert.equal(view.calibration.criteria.total, 12);
});

test('a refused create leaves nothing behind', async (t) => {
  const { agent } = await launch(t);
  await assert.rejects(agent('create', { ...question, links: [{ address: 'O 9', to: 'O 1', relation: 'supports' }] }), /ANALYSIS/);
  assert.deepEqual((await agent('list')).workspaces, []);
});

test('the Agent must say which analysis when there are several, and misspelt fields are named', async (t) => {
  const { agent } = await launch(t);
  await agent('create', { title: 'One' });
  await agent('add', { items: [{ title: 'Only analysis, so no name is needed' }] });
  await agent('create', { title: 'Two' });
  await assert.rejects(agent('add', { title: 'x' }), /ANALYSIS_CHOOSE: Say which analysis.*One.*Two|ANALYSIS_CHOOSE: Say which analysis.*Two.*One/);
  await agent('add', { workspace: 'two', title: 'Found by title' });
  assert.equal((await agent('open', { workspace: 'Two' })).outline.length, 1);
  await assert.rejects(agent('add', { workspace: 'Two', titel: 'x' }), /There is no field titel/);
});

test('lists sent as JSON text are accepted', async (t) => {
  const { agent } = await launch(t);
  await agent('create', { title: 'Slips', items: JSON.stringify(question.items) });
  await agent('link', { links: JSON.stringify([{ address: 'O 2', to: 'O 1.1', relation: 'supports' }]) });
  assert.equal((await agent('open')).links.length, 1);
});

test('quotes are only anchored when the page really says so', async (t) => {
  const { agent } = await launch(t);
  await agent('create', question);
  await agent('add_source', { title: 'Log', text: 'Deploy finished at 10:00.\nErrors began at 10:05.' });
  await agent('source_rate', { source: 'D 1', reliability: 'B', credibility: '2' });
  await agent('ground', { address: 'O 2', source: 'D 1', page: 1, quote: 'Errors began at 10:05' });
  await assert.rejects(agent('ground', { address: 'O 2', source: 'D 1', page: 1, quote: 'Errors began at 11:00' }), /ANALYSIS/);
  const view = await agent('open');
  assert.equal(view.outline.find((item) => item.address === 'O 2').grounds.length, 1);
  assert.match((await agent('search_sources', { query: 'errors began' })).matches[0].address, /D 1 P 1/);
});

test('files the Agent names are read when they are PDF, text or tables, and refused otherwise', async (t) => {
  const { agent, dataDir } = await launch(t);
  await agent('create', { title: 'Files' });
  const pdf = join(dataDir, 'report.pdf'), notes = join(dataDir, 'notes.csv'), secret = join(dataDir, 'key.pem');
  await writeFile(pdf, makePdf(['First page text', 'Second page text']));
  await writeFile(notes, 'Plain notes');
  await writeFile(secret, 'no');
  assert.equal((await agent('add_source', { path: pdf })).pages, 2);
  assert.match((await agent('read_source', { source: 'D 1', page: 2 })).text, /Second page text/);
  assert.equal((await agent('add_source', { path: notes, title: 'Notes' })).source, 'D 2');
  await assert.rejects(agent('add_source', { path: secret }), /ANALYSIS_SOURCE_PATH/);
  await assert.rejects(agent('add_source', { path: 'notes.csv' }), /ANALYSIS_SOURCE_PATH/);
  await assert.rejects(agent('add_source', { path: join(dataDir, 'missing.txt') }), /was not found/);
});

test('methods come from the catalogue or are written for the task, and must be answered', async (t) => {
  const { agent } = await launch(t);
  await agent('create', question);
  const found = await agent('methods', { query: 'key assumptions check' });
  const first = found.methods[0];
  assert.match(first.name, /Key Assumptions Check/);
  await agent('method_add', { methodId: first.id, under: 'O 1.1' });
  await agent('method_add', { title: 'My own', steps: [{ title: 'Ask', response: 'Answered at once' }, { title: 'Then' }] });
  const last = await agent('method_respond', { method: 'M 2', step: 2, note: 'Done' });
  assert.match(last.next, /run is complete/);
  const { methods } = await agent('open');
  assert.equal(methods[0].about, 'O 1.1');
  assert.ok(methods[1].steps.every((step) => step.response));
});

test('the state before the Agent touches your analysis is kept', async (t) => {
  const { agent, page } = await launch(t);
  const made = await page('analysis', { title: 'Mine' });
  await page(`analysis/${made.id}/ops`, { op: 'add', title: 'My item' });
  await agent('open');
  assert.equal((await agent('checkpoints')).checkpoints.length, 0, 'reading saves nothing');
  await agent('remove', { address: 'O 1' });
  const [kept] = (await agent('checkpoints')).checkpoints;
  assert.equal(kept.label, 'Before the Agent edited it');
  await page(`analysis/${made.id}/restore`, { checkpoint: kept.checkpoint });
  assert.equal((await page(`analysis/${made.id}`)).outline[0].title, 'My item');
});

test('the Agent can look at the picture until the user switches it off', async (t) => {
  const { agent, page } = await launch(t);
  const { workspace } = await agent('create', question);
  const size = ({ data, mimeType }) => {
    assert.equal(mimeType, 'image/png');
    const png = Buffer.from(data, 'base64');
    assert.equal(png.toString('latin1', 1, 4), 'PNG');
    return [png.readUInt32BE(16), png.readUInt32BE(20)];
  };
  const whole = await agent('picture');
  assert.equal(whole.images.length, 1);
  assert.equal(whole.note, undefined);
  const branch = await agent('picture', { branch: '1' });
  assert.notDeepEqual(size(branch.images[0]), size(whole.images[0]));
  await assert.rejects(agent('picture', { branch: 'O 9' }), /ANALYSIS_ADDRESS/);

  await agent('add', { items: Array.from({ length: 90 }, (_, i) => ({ title: 'Item ' + i, note: '证据' })) });
  const long = await agent('picture');
  assert.equal(long.images.length, 3);
  assert.match(long.note, /one branch at a time.*Latin/);

  await agent('checkpoint', { label: 'on' });
  await page(`analysis/${workspace}/ops`, { op: 'settings', picture: false });
  await agent('restore', { checkpoint: 1 });
  await assert.rejects(agent('picture'), /ANALYSIS_PICTURE_OFF/, 'returning to a checkpoint does not switch it on');
  await assert.rejects(agent('settings', {}), /ANALYSIS_INVALID/, 'only the user has the switch');
});

test('checkpoints are counted for depth L4, and your saved ones outlast automatic ones', async (t) => {
  const { agent, page } = await launch(t);
  const { workspace } = await agent('create', { title: 'Many' });
  await agent('checkpoint', { label: 'Mine' });
  for (let i = 0; i < 12; i++) await page(`analysis/${workspace}/restore`, { checkpoint: 1 });
  const { checkpoints } = await agent('checkpoints');
  assert.equal(checkpoints.length, 10);
  assert.equal(checkpoints[0].label, 'Mine');
  assert.equal((await agent('open')).calibration.metrics.checkpoints, 10);
});

test('simultaneous changes are all kept, with no temporary files left', async (t) => {
  const { agent, dataDir } = await launch(t);
  await agent('create', { title: 'Busy' });
  await Promise.all(Array.from({ length: 25 }, (_, index) => agent('add', { title: `n${index}` })));
  assert.equal((await agent('open')).outline.length, 25);
  const files = await readdir(dataDir, { recursive: true });
  assert.ok(files.every((name) => !/tmp/.test(name)), files.join(', '));
});
