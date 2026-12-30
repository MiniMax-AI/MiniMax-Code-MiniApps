import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { startApp, mcpSession, mcpTool, makeClip, FFMPEG_SKIP } from './helpers.mjs';

const app = await startApp();
const require = createRequire(import.meta.url);
const { findBrowser } = require('../miniapp/node/vendor/fablecut/export-jobs.js');
const { history, projects } = require('../miniapp/node/vendor/fablecut/server.js');
const { sessionId } = await mcpSession(app.base);
const file = path.join(app.dataDir, 'project.json');
const projectId = projects.activeId();
const snapshot = () => readFileSync(file, 'utf8');
const read = () => JSON.parse(snapshot());
const call = async (tool, args = {}, error = false) => {
  const { reply, text } = await mcpTool(app.base, sessionId, tool, args);
  assert.equal(reply.status, 200);
  const result = reply.json.result;
  assert.equal(!!result.isError, error, text.slice(0, 500));
  return error ? text : result.structuredContent || text;
};
const captions = Array.from({ length: 5 }, (_, i) => ({ id: `line${i}`, kind: 'text', start: i * 2, duration: 1.8, track: 'V2', props: { text: `Line ${i}`, fontSize: 36, y: 280 } }));
writeFileSync(file, JSON.stringify({ name: 'Checks', fps: 24, width: 1280, height: 720, revision: 7, media: [], clips: captions }));
test.after(() => app.dispose());

test('legacy subtitle detection and explicit export leave ordinary text unchanged', async () => {
  const before = snapshot();
  const overview = await call('cutline_inspect');
  assert.equal(overview.projectId, projectId);
  assert.equal(overview.items.find(x => x.track === 'V2').caption, 'candidate');
  assert.equal((await call('cutline_inspect', { mode: 'range', from: 2, to: 4 })).total, 1);
  assert.match(await call('fablecut_captions', { export: 'srt' }, true), /legacyTracks/);
  assert.match(await call('fablecut_captions', { legacyTracks: ['V2'], remove: true }, true), /only supported for export/);
  await call('fablecut_captions', { legacyTracks: ['V2'], export: 'vtt' });
  const dir = path.join(app.dataDir, 'exports');
  const text = readFileSync(path.join(dir, readdirSync(dir).find(f => f.endsWith('.vtt'))), 'utf8');
  assert.equal(text.match(/-->/g).length, 5);
  assert.equal(snapshot(), before);
});

test('review notes are queryable across MCP sessions and never replace project data', async () => {
  const before = snapshot();
  const { revision, reviewRevision } = await call('cutline_review');
  const patch = { action: 'annotate', projectId, baseRevision: revision, baseReviewRevision: reviewRevision,
    scope: 'caption', target: 'line1', role: 'reveal', text: 'Hold until the answer', status: 'open' };
  await call('cutline_review', patch);
  assert.match(await call('cutline_review', patch, true), /REVIEW_CONFLICT/);
  const other = await mcpSession(app.base);
  const { text } = await mcpTool(app.base, other.sessionId, 'cutline_inspect', { mode: 'semantic', query: 'answer' });
  assert.match(text, /Hold until the answer/);
  assert.equal(snapshot(), before);
  const { version } = history.save(projectId, { name: 'Original' });
  const next = read();
  next.clips[1].props.text = 'Edited';
  projects.writeDoc(projectId, next);
  const result = await call('cutline_review', { action: 'compare', fromVersion: version.v });
  assert.ok(result.impact.ranges.some(r => r.from <= 2 && r.to >= 3.8));
  assert.equal(result.previews[0].before.version, version.v);
  assert.match(await call('cutline_review', patch, true), /PROJECT_CHANGED/);
});

test('live editor request returns the actual playhead and selection, then expires with the page', async t => {
  const executablePath = findBrowser();
  if (!executablePath) return t.skip('Chromium unavailable');
  assert.equal((await call('cutline_inspect', { mode: 'state' })).available, false);
  const puppeteer = require('../miniapp/node/vendor/puppeteer/puppeteer-core.cjs');
  const browser = await puppeteer.launch({ executablePath, pipe: true, headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.goto(app.base + '/editor');
  await page.waitForFunction(() => typeof runtime !== 'undefined' && runtime.projectId && project.clips.length === 5);
  await page.evaluate(async () => { setTime(2.5); selectClip('line1'); await flushSave(); });
  const state = await call('cutline_inspect', { mode: 'state' });
  assert.equal(state.available, true, JSON.stringify(errors));
  assert.equal(state.items[0].time, 2.5);
  assert.deepEqual(state.items[0].selected, ['line1']);
  const selection = await call('cutline_inspect', { mode: 'selection' });
  assert.equal(selection.items[0].id, 'line1');
  await page.close();
  assert.equal((await call('cutline_inspect', { mode: 'state' })).available, false);
  assert.deepEqual(errors, []);
});

test('caption changes keep a recoverable snapshot and refuse a revision that moved during the save', async t => {
  const input = { import: '1\n00:00:00,000 --> 00:00:01,000\nFirst\n' };
  const replacement = { import: input.import.replace('First', 'Second') };
  const before = read();
  await call('fablecut_captions', input);
  const latest = () => history.get(projectId, history.list(projectId).versions[0].v);
  assert.deepEqual(latest(), before);
  const first = read();
  await call('fablecut_captions', replacement);
  assert.deepEqual(latest(), first);
  const second = read();
  await call('fablecut_captions', { remove: true });
  assert.deepEqual(latest(), second);
  await call('fablecut_captions', input);
  const save = history.beforeAgent;
  t.after(() => { history.beforeAgent = save; });
  history.beforeAgent = name => {
    const version = save(name);
    projects.writeDoc(projectId, { ...read(), name: `External ${read().revision}` });
    return version;
  };
  for (const args of [replacement, { remove: true }]) {
    const previous = read();
    assert.match(await call('fablecut_captions', args, true), /PROJECT_CHANGED/);
    assert.deepEqual(read().clips, previous.clips);
    assert.equal(read().name, `External ${previous.revision}`);
  }
});

test('preview to audit uses the exact rendered range and refuses stale revisions', { skip: FFMPEG_SKIP }, async t => {
  if (!findBrowser()) return t.skip('Chromium unavailable');
  await makeClip(path.join(app.dataDir, 'media', 'source.mp4'), 3);
  projects.writeDoc(projectId, { name: 'Preview', width: 320, height: 240, fps: 15,
    media: [{ id: 'm', src: '/media/source.mp4', name: 'source.mp4', kind: 'video', duration: 3 }],
    clips: [{ id: 'v', kind: 'video', mediaId: 'm', track: 'V1', start: 0, duration: 3, in: 0, props: { volume: 1 } }] });
  const before = snapshot();
  const sheet = await mcpTool(app.base, sessionId, 'cutline_preview', { mode: 'sheet', strategy: 'custom', times: [.2, .4], width: 200, vision: true });
  assert.ok(sheet.content.some(block => block.type === 'image' && block.mimeType === 'image/jpeg'), sheet.text);
  const analysis = sheet.reply.json.result.structuredContent.analysis;
  assert.equal(analysis.length, 2);
  assert.ok(analysis.every(row => Number.isFinite(row.brightness) && row.color), JSON.stringify(analysis));
  const preview = await call('cutline_preview', { mode: 'video', from: 1, to: 2, width: 320 });
  assert.equal(preview.status, 'succeeded');
  const report = await call('cutline_audit', { previewJob: preview.jobId });
  assert.equal(report.from, 1);
  assert.equal(report.to, 2);
  assert.equal(report.basis, 'preview');
  assert.ok(report.video.length && report.audio.mix, JSON.stringify(report.notes));
  assert.equal(snapshot(), before);
  projects.writeDoc(projectId, { ...read(), name: 'Changed' });
  assert.match(await call('cutline_audit', { previewJob: preview.jobId }, true), /revision/);
});
