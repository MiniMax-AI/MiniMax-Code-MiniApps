import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fixtureDir, PACKAGE_ROOT, FFMPEG_SKIP } from './helpers.mjs';
import { findBrowser } from '../miniapp/node/vendor/fablecut/export-jobs.js';
import { run, disposePreviews, snapshot } from '../miniapp/node/adapters/preview.mjs';

test('sampling strategies, captions and version comparison use immutable timeline seconds', () => {
  const doc = { fps: 25, markers: [{ t: 0.1, label: 'cue' }], clips: [
    { id: 'a', track: 'V1', kind: 'video', start: 0, duration: 1 },
    { id: 'b', track: 'V1', kind: 'image', start: 1, duration: 3 },
    { id: 'title', track: 'V2', kind: 'text', start: 0, duration: 2 },
  ] };
  const saved = { ...doc, revision: 1 };
  const env = { doc, captionTracks: () => ['V2'], loadVersion: v => v === 1 ? saved : doc,
    changes(a, b) { assert.equal(a, saved); assert.equal(b, doc); return [{ from: 1, to: 2 }]; } };
  const frames = (strategy, args = {}) => snapshot({ mode: 'sheet', strategy, ...args }, env).preview.frames;
  assert.deepEqual(frames('shots').map(f => f.time), [0.5, 2.5]);
  assert.deepEqual(frames('uniform', { count: 2 }).map(f => f.time), [1, 3]);
  assert.deepEqual(frames('captions').map(f => f.time), [1]);
  assert.equal(frames('markers')[0].marker, 'cue');
  assert.equal(frames('changes', { fromVersion: 1 })[0].time, 1.5);
  assert.deepEqual(frames('custom', { times: [0.2, 1], captions: false }).map(f => f.clipIds), [['a'], ['b']]);
  assert.throws(() => frames('custom', { times: [4] }), /outside/);
  assert.throws(() => frames('cuts', { tracks: ['missing'] }), /tracks/);
  assert.equal(doc.disabledTracks, undefined);
  assert.equal(doc.inPoint, undefined);
});

test('mixed captions retain ordinary titles, overlaps count once and gaps retain both edges', () => {
  const doc = { fps: 25, clips: [
    { id: 'a', track: 'V1', kind: 'video', start: 0, duration: 2 },
    { id: 'b', track: 'V1', kind: 'video', start: 1.5, duration: 1, transitionIn: { type: 'fade', duration: 0.5 } },
    { id: 'c', track: 'V1', kind: 'video', start: 3, duration: 1 },
    { id: 'title', track: 'V1', kind: 'text', start: 0, duration: 1 },
    { id: 'cue', track: 'V1', kind: 'text', start: 0, duration: 0.5, props: { caption: true } },
    { id: 'old', track: 'V2', kind: 'text', start: 2, duration: 1 },
  ] };
  const env = { doc, captionTracks: () => ['V1', 'V2'], legacyCaptionTracks: () => ['V2'] };
  const cuts = snapshot({ strategy: 'cuts' }, env).preview.frames;
  assert.deepEqual(cuts.map(f => f.cut), [1.5, 1.5, 2.5, 2.5, 3, 3]);
  assert.equal(cuts[1].transitions[0].type, 'fade');
  assert.deepEqual(snapshot({ strategy: 'captions' }, env).preview.frames.map(f => f.time), [0.25, 2.5]);
  const hidden = snapshot({ times: [0.2, 2.4], captions: false }, env);
  assert.deepEqual(hidden.doc.clips.map(c => c.id), ['a', 'b', 'title']);
  assert.deepEqual(hidden.preview.frames[0].clipIds, ['a', 'title']);
});

test('preview keeps only selected nested source windows, transform parents and active fonts', () => {
  const doc = { fps: 25, clips: [
    { id: 'place', kind: 'comp', compId: 'outer', start: 1, in: 1, duration: 3, track: 'V1' },
    { id: 'muted', kind: 'video', mediaId: 'absent', start: 0, duration: 4, track: 'V2' },
  ], comps: [
    { id: 'outer', duration: 4, clips: [{ id: 'nest', kind: 'comp', compId: 'inner', start: 1, in: 0, duration: 3, track: 'V1' }] },
    { id: 'inner', duration: 3, clips: [
      { id: 'unused', kind: 'video', mediaId: 'absent', track: 'V1', start: 0, duration: 1 },
      { id: 'used', kind: 'video', mediaId: 'visible', track: 'V1', start: 1, duration: 1, parent: 'parent' },
      { id: 'parent', kind: 'null', track: 'V3', start: 0, duration: 0.5 },
      { id: 'font', kind: 'text', props: { font: 'Inter' }, track: 'V2', start: 1, duration: 1 },
    ] },
    { id: 'other', duration: 1, clips: [] },
  ], media: [{ id: 'absent' }, { id: 'visible' }], sequences: [{ id: 'other' }] };
  const result = snapshot({ time: 2.5, tracks: ['V1'] }, { doc, captionTracks: () => [] }).doc;
  assert.deepEqual(result.media.map(m => m.id), ['visible']);
  assert.deepEqual(result.comps.map(c => c.id), ['outer', 'inner']);
  assert.deepEqual(result.comps[1].clips.map(c => c.id), ['used', 'parent', 'font']);
  assert.equal(result.sequences, undefined);
});

const skip = FFMPEG_SKIP || !findBrowser() || spawnSync('ffprobe', ['-version']).status !== 0;
const ffmpeg = (...args) => execFileSync('ffmpeg', ['-v', 'error', ...args], { windowsHide: true });
function tone(file, hz) {
  const pcm = ffmpeg('-i', file, '-map', '0:a:0', '-ac', '1', '-ar', '48000', '-f', 's16le', '-');
  let x = 0, y = 0;
  for (let i = 0; i < pcm.length / 2; i++) {
    const phase = 2 * Math.PI * hz * i / 48000;
    x += pcm.readInt16LE(i * 2) * Math.cos(phase);
    y += pcm.readInt16LE(i * 2) * Math.sin(phase);
  }
  return Math.hypot(x, y) / pcm.length;
}

test('preview status ignores persisted paths and rejects linked roots, jobs and files', async t => {
  const base = fs.mkdtempSync(path.join(fixtureDir('preview'), 'paths-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const env = { dataDir: base, projectId: 'fixture' };
  const root = path.join(base, 'previews');
  const outside = path.join(base, 'elsewhere');
  fs.mkdirSync(outside);
  const jobId = 'job_0123456789abcdef';
  const dir = path.join(root, jobId);
  const status = () => run({ action: 'status', jobId }, env);
  fs.symlinkSync(outside, root, 'junction');
  await assert.rejects(status, /Unsafe preview/);
  fs.unlinkSync(root);
  fs.mkdirSync(root);
  fs.symlinkSync(outside, dir, 'junction');
  await assert.rejects(status, /Unsafe preview/);
  fs.unlinkSync(dir);
  fs.mkdirSync(dir);
  const other = path.join(outside, 'private.jpg');
  fs.writeFileSync(other, 'forbidden');
  const file = path.join(dir, 'preview.jpg');
  const job = path.join(dir, 'job.json');
  fs.linkSync(other, job);
  await assert.rejects(status, /Unsafe preview/);
  fs.unlinkSync(job);
  fs.writeFileSync(job, JSON.stringify({ projectId: env.projectId, jobId, mode: 'frame', status: 'succeeded', path: other }));
  fs.linkSync(other, file);
  await assert.rejects(status, /Unsafe preview/);
  fs.unlinkSync(file);
  fs.writeFileSync(file, 'expected');
  assert.equal(Buffer.from((await status()).content[0].data, 'base64').toString(), 'expected');
  await assert.rejects(run({ action: 'status', jobId: '../outside' }, env), /Invalid preview/);
});

test('dispose reports cleanup failure and cancel retries transient filesystem locks', async t => {
  const dataDir = fs.mkdtempSync(path.join(fixtureDir('preview'), 'retry-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 4 }));
  const doc = { clips: [{ id: 'clip', kind: 'video', track: 'V1', start: 0, duration: 1, mediaId: 'missing' }],
    media: [{ id: 'missing', src: '/media/missing.mp4' }] };
  const env = { doc, dataDir, pluginRoot: PACKAGE_ROOT, projectId: 'fixture', assertCurrent() {}, captionTracks: () => [] };
  const { structured: { jobId } } = await run({ action: 'prepare', mode: 'frame' }, env);
  const work = path.join(dataDir, 'previews', jobId, 'work');
  fs.mkdirSync(work, { recursive: true });
  const rm = fs.promises.rm;
  let calls = 0;
  t.mock.method(fs.promises, 'rm', async (target, options) => {
    if (target === work && ++calls <= 2) throw Object.assign(new Error('locked'), { code: calls === 1 ? 'EIO' : 'EBUSY', path: target });
    return rm(target, options);
  });
  await assert.rejects(disposePreviews(dataDir), /cleanup failed.*EIO/);
  assert.match((await run({ action: 'status', jobId }, env)).structured.cleanupError, /EIO/);
  assert.equal((await run({ action: 'cancel', jobId }, env)).structured.cleanupError, undefined);
  assert.equal(calls, 3);
  assert.equal(fs.existsSync(work), false);
});

test('a browser stuck before the DevTools handshake cannot recreate work after disposal', {
  skip: process.platform === 'win32' ? 'requires a POSIX executable script' : false, timeout: 30000,
}, async t => {
  const dataDir = fs.mkdtempSync(path.join(fixtureDir('preview'), 'handshake-'));
  const executable = path.join(dataDir, 'browser.cjs');
  const previous = process.env.FABLECUT_CHROME;
  t.after(async () => {
    if (previous === undefined) delete process.env.FABLECUT_CHROME;
    else process.env.FABLECUT_CHROME = previous;
    await disposePreviews(dataDir);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  // Keep writing a profile like a slow browser, but never answer the pipe.
  fs.writeFileSync(executable, `#!${process.execPath}
    const fs = require('node:fs');
    const profile = process.argv.find(a => a.startsWith('--user-data-dir=')).slice(16);
    setInterval(() => {
      if (!fs.existsSync(__filename)) process.exit(0);
      fs.mkdirSync(profile, {recursive:true});
      if (!fs.existsSync(profile + '/started')) {
        fs.writeFileSync(profile + '/pid', String(process.pid));
        fs.renameSync(profile + '/pid', profile + '/started');
      }
    }, 20);
    setTimeout(() => process.exit(0), 8000);
  `, { mode: 0o700 });
  process.env.FABLECUT_CHROME = executable;
  const doc = { name: 'slow launch', fps: 24, width: 320, height: 180, media: [],
    clips: [{ id: 'title', kind: 'text', track: 'V1', start: 0, duration: 1, props: { text: 'test' } }] };
  const env = { doc, dataDir, pluginRoot: PACKAGE_ROOT, projectId: 'fixture', assertCurrent() {}, captionTracks: () => [] };
  const { structured: { jobId } } = await run({ action: 'prepare', mode: 'frame' }, env);
  const work = path.join(dataDir, 'previews', jobId, 'work');
  const started = path.join(work, 'browser-profile', 'started');
  const startupDeadline = Date.now() + 20000;
  while (!fs.existsSync(started) && Date.now() < startupDeadline) {
    const { structured } = await run({ action: 'status', jobId }, env);
    assert.equal(structured.status, 'running', structured.error);
    await sleep(50);
  }
  assert.ok(fs.existsSync(started), 'browser reached the handshake');
  const pid = Number(fs.readFileSync(started, 'utf8'));
  assert.ok(Number.isSafeInteger(pid) && pid > 0);
  const start = Date.now();
  await disposePreviews(dataDir);
  assert.ok(Date.now() - start < 2000);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, 'browser exited before disposal returned');
  assert.equal(fs.existsSync(work), false);
  await sleep(120);
  assert.equal(fs.existsSync(work), false, 'browser recreated the profile after disposal');
});

function fixture(dataDir) {
  const doc = { name: 'Preview fixture', revision: 7, fps: 20, width: 320, height: 180, panSchema: 1,
    markers: [{ t: 0.25, label: 'cue' }], tracks: [], media: [], clips: [] };
  const media = path.join(dataDir, 'media');
  fs.mkdirSync(media);
  for (const [id, track, start, kind] of [['red', 'V1', 0, 'video'], ['blue', 'V1', 1, 'video'], ['440', 'A1', 0, 'audio'], ['880', 'A2', 0, 'audio']]) {
    const video = kind === 'video';
    const name = id + (video ? '.mp4' : '.wav');
    const duration = video ? 1 : 2;
    ffmpeg('-f', 'lavfi', '-i', video ? `color=c=${id}:size=320x180:rate=20:d=1` : `sine=f=${id}:r=48000:d=2`, path.join(media, name));
    if (!doc.tracks.some(t => t.id === track)) doc.tracks.push({ id: track, kind });
    doc.media.push({ id, kind, name, src: `/media/${name}`, duration, ...(video ? { width: 320, height: 180, fps: 20 } : {}) });
    doc.clips.push({ id: 'c_' + id, track, kind, mediaId: id, start, duration, in: 0, props: { volume: 1 } });
  }
  return doc;
}

test('headless composited cuts, version still, mixed MP4, isolated WAV and cancellation', { skip, timeout: 120000 }, async t => {
  const dataDir = fs.mkdtempSync(path.join(fixtureDir('preview'), 'data-'));
  t.after(async () => { await disposePreviews(dataDir); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const doc = fixture(dataDir);
  doc.media.push({ id: 'absent', src: '/media/absent.mp4', kind: 'video' }, { id: 'unused', src: '/library/unused.mp4', kind: 'video' });
  doc.clips.push({ id: 'later', kind: 'video', mediaId: 'absent', track: 'V1', start: 5, duration: 1 });
  doc.tracks.unshift({ id: 'V2', kind: 'video' });
  doc.clips.push({ ...doc.clips[1], id: 'overlay', track: 'V2', start: 0.5, duration: 0.25 });
  const project = path.join(dataDir, 'project.json');
  const saved = JSON.stringify(doc);
  fs.writeFileSync(project, saved);
  const env = { doc, dataDir, projectId: 'fixture', pluginRoot: PACKAGE_ROOT, assertCurrent() {}, captionTracks: () => [],
    loadVersion(v) { assert.equal(v, 1); const old = structuredClone(doc); old.clips[1].transitionIn = { type: 'fade', duration: 0.5 }; return old; } };
  const preview = args => run(args, env);
  const cuts = await preview({ mode: 'sheet', strategy: 'cuts', width: 160, to: 2, tracks: ['V1'], vision: true });
  assert.equal(cuts.structured.analysis.length, 2);
  assert.equal(cuts.content[0].mimeType, 'image/jpeg');
  assert.deepEqual(cuts.structured.frames.map(f => [f.time, f.clipIds]), [[0.95, ['c_red']], [1, ['c_blue']]]);
  const pixels = ffmpeg('-i', cuts.structured.path, '-vf', 'crop=320:80:0:0,format=rgb24,scale=2:1:flags=neighbor', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-');
  assert.ok(pixels[0] > 170 && pixels[5] > 170, `expected red then blue, got ${[...pixels]}`);
  const frame = await preview({ mode: 'frame', time: 1.25, version: 1, width: 160 });
  assert.equal(frame.structured.frames[0].transitions[0].type, 'fade');
  assert.ok(frame.content[0].data.length > 100);
  const { structured: { jobId } } = await preview({ action: 'prepare', mode: 'video', from: 0.5, to: 1.5, width: 320 });
  let status;
  do {
    await sleep(150);
    status = (await preview({ action: 'status', jobId })).structured;
  } while (status.status === 'running');
  assert.equal(status.status, 'succeeded', status.error);
  const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', status.path]));
  assert.ok(Math.abs(probe.format.duration - 1) < 0.08);
  assert.equal(probe.streams.find(s => s.codec_type === 'video').width, 320);
  assert.ok(tone(status.path, 440) > 100 && tone(status.path, 880) > 100);
  const rgb = ffmpeg('-i', status.path, '-vf', 'scale=1:1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-');
  assert.equal(rgb.length, 20 * 3);
  assert.ok(rgb[2 * 3 + 2] > 170 && rgb[7 * 3] > 170 && rgb[12 * 3 + 2] > 170, 'blue overlay, underlying red, then second blue clip');
  const audio = await preview({ mode: 'audio', from: 0.5, to: 1, tracks: ['A2'], mix: { A2: -6 } });
  assert.ok(tone(audio.structured.path, 880) > 100 && tone(audio.structured.path, 440) < 1);
  const processed = structuredClone(doc);
  processed.master = { fx: [{ type: 'scCompressor', threshold: -50, ratio: 10, attack: 1 }] };
  const compressed = await run({ mode: 'audio', from: 0.5, to: 1, tracks: ['A2'], mix: { A2: -6 } }, { ...env, doc: processed });
  const wet = tone(compressed.structured.path, 880);
  assert.ok(wet > 1 && wet < tone(audio.structured.path, 880) / 2, `expected audible SoundCraft compression, got ${wet}`);
  assert.equal(JSON.stringify(doc), saved);
  assert.equal(fs.readFileSync(project, 'utf8'), saved);
});

test('preview cancellation during startup and disposal while Chromium launches', { skip, timeout: 30000 }, async t => {
  const dataDir = fs.mkdtempSync(path.join(fixtureDir('preview'), 'cancel-'));
  t.after(async () => { await disposePreviews(dataDir); fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 4 }); });
  const doc = fixture(dataDir);
  const env = { doc, dataDir, projectId: 'fixture', pluginRoot: PACKAGE_ROOT, assertCurrent() {}, captionTracks: () => [] };
  const preview = args => run(args, env);
  const pending = await preview({ action: 'prepare', mode: 'video' });
  const cancelled = await preview({ action: 'cancel', jobId: pending.structured.jobId });
  assert.equal(cancelled.structured.status, 'cancelled');
  const running = await preview({ action: 'prepare', mode: 'video', width: 1280 });
  const work = path.join(dataDir, 'previews', running.structured.jobId, 'work');
  for (let i = 0; i < 100 && !fs.existsSync(path.join(work, 'browser-profile', 'Default')); i++) await sleep(100);
  assert.ok(fs.existsSync(path.join(work, 'browser-profile')), 'browser started');
  const start = Date.now();
  await disposePreviews(dataDir);
  assert.ok(Date.now() - start < 2000, 'shutdown finished within the Host deadline');
  assert.equal((await preview({ action: 'status', jobId: running.structured.jobId })).structured.status, 'cancelled');
  for (const id of fs.readdirSync(path.join(dataDir, 'previews'))) assert.ok(!fs.existsSync(path.join(dataDir, 'previews', id, 'work')));
});
