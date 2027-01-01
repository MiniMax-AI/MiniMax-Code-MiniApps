import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { FFMPEG_SKIP, makeClip, startApp } from './helpers.mjs';

const app = await startApp();
test.after(() => app.dispose());
const require = createRequire(import.meta.url);
const { callTool } = require('../miniapp/node/vendor/fablecut/mcp-server.js');
const C = require('../miniapp/node/vendor/fablecut/captions.js');
const Bt = require('../miniapp/node/vendor/fablecut/beats.js');
const projectFile = path.join(app.dataDir, 'project.json');
const mediaFile = path.join(app.dataDir, 'media', 'limits.mp4');
const read = () => readFileSync(projectFile, 'utf8');
async function seed(duration, speed = 1) {
  const project = { name: 'Limits', fps: 15, width: 320, height: 240,
    media: [{ id: 'm', name: 'limits.mp4', src: '/media/limits.mp4', kind: 'video', duration: duration * speed, width: 320, height: 240 }],
    clips: [{ id: 'c', mediaId: 'm', kind: 'video', track: 'V1', start: 0, in: 0, duration, props: { speed } }] };
  await callTool('fablecut_set_project', { project, baseRevision: JSON.parse(read()).revision || 0 });
}

for (const api of ['rest', 'mcp']) {
  for (const [kind, original] of [['broken', '{'], ['other', JSON.stringify({ id: 'legacy', name: 'Old', steps: ['Keep'] })]]) {
    test(`${api} preserves ${kind} workflow at the destination`, async () => {
      const id = `${api}-${kind}`;
      const file = path.join(app.dataDir, 'library', 'workflows', `${id}.json`);
      writeFileSync(file, original);
      const workflow = { name: id, steps: ['New'] };
      if (api === 'rest') {
        const response = await fetch(`${app.base}/api/workflows`, { method: 'POST', body: JSON.stringify({ workflow }) });
        assert.equal(response.status, 400);
        assert.match((await response.json()).error, /workflow/i);
      } else {
        await assert.rejects(callTool('fablecut_workflows', { action: 'save', workflow }), /workflow/i);
      }
      assert.equal(readFileSync(file, 'utf8'), original);
    });
  }
}

test('subtitle limit runs before fit and accepts exactly 10000 cues', async t => {
  const cue = '00:00:00,000 --> 00:00:01,000\nHello\n\n';
  t.mock.method(C, 'fit', () => { throw new Error('reached fit'); });
  await assert.rejects(callTool('fablecut_captions', { import: cue.repeat(10000) }), /reached fit/);
  await assert.rejects(callTool('fablecut_captions', { import: cue.repeat(10001) }), /10000/);
});

test('oversized generated captions stop before timeline edits', async t => {
  writeFileSync(mediaFile, 'placeholder');
  await seed(3);
  await callTool('fablecut_transcribe', { mediaIds: ['m'], import: { words: [['hello', 1, 1.5]] } });
  const before = read();
  t.mock.method(C, 'cues', () => new Array(10001));
  await assert.rejects(callTool('fablecut_captions', {}), /10000/);
  assert.equal(read(), before);
});

test('reframe rejects an overlong source window at double speed', async () => {
  writeFileSync(mediaFile, 'placeholder');
  await seed(451, 2);
  const before = read();
  await assert.rejects(callTool('fablecut_reframe', { aspect: '9:16' }), /900/);
  assert.equal(read(), before);
});

for (const tool of ['reframe', 'highlights']) {
  test(`${tool} keeps the sampling error when the project also changes`, async () => {
    const { projects } = require('../miniapp/node/vendor/fablecut/server.js');
    writeFileSync(mediaFile, 'placeholder');
    await seed(8);
    const pending = callTool(`fablecut_${tool}`, { aspect: '9:16' });
    projects.duplicate(projects.activeId(), { open: true });
    const before = read();
    await assert.rejects(pending, { code: 'PROJECT_CHANGED', message: /ffmpeg/i });
    assert.equal(read(), before);
  });
}

test('beats downsamples across chunks with the same samples as batch analysis', { skip: FFMPEG_SKIP }, async t => {
  await makeClip(mediaFile, 3);
  await seed(3);
  const chunks = [], mono = Bt.mono, resample = Bt.resample;
  t.mock.method(Bt, 'mono', channels => {
    const chunk = mono(channels);
    chunks.push(chunk);
    return chunk;
  });
  const batch = t.mock.method(Bt, 'resample');
  let actual;
  t.mock.method(Bt, 'analyze', samples => { actual = samples; throw new Error('captured PCM'); });
  await assert.rejects(callTool('fablecut_beats', { clipId: 'c' }), /captured PCM/);
  assert.ok(chunks.length > 1);
  assert.deepEqual(actual, resample(chunks.flatMap(chunk => Array.from(chunk)), 48000));
  assert.equal(batch.mock.callCount(), 0);
});
