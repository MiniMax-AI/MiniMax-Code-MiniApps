import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { annotations, changes, run, tool } from '../miniapp/node/adapters/review.mjs';

const root = process.env.FABLECUT_TEST_ROOT || fileURLToPath(new URL('../../../../.fablecut-acceptance/test-runs/', import.meta.url));
mkdirSync(root, { recursive: true });
const clip = (id, start, duration, kind = 'image', track = 'V1') => ({ id, start, duration, kind, track, props: {} });
function fixture() {
  const doc = { revision: 2, media: [{ id: 'm', src: '/media/a.jpg' }], markers: [{ t: 1 }],
    tracks: [{ id: 'A1', kind: 'audio' }], clips: [{ ...clip('shot', 1, 2), mediaId: 'm' },
      clip('cue', 0, 1, 'text', 'V2'), clip('music', 0, 8, 'audio', 'A1')] };
  const old = structuredClone(doc);
  const env = { doc, projectId: 'p_abcd', dataDir: mkdtempSync(path.join(root, 'review-')),
    assertCurrent() {}, loadVersion(v) { assert.equal(v, 1); return old; } };
  const call = async args => (await run(args, env)).structured;
  const write = (args, baseReviewRevision = 0) => call({ action: 'annotate', projectId: env.projectId,
    baseRevision: doc.revision, baseReviewRevision, ...args });
  return { env, old, doc, call, write };
}

test('review history follows project revisions and keeps same-revision edits addressable', async () => {
  const { env, doc, call, write } = fixture();
  assert.equal(tool.name, 'cutline_review');
  assert.equal((await call({})).reviewRevision, 0);
  const note = { scope: 'caption', target: 'cue', role: 'dialogue', tags: ['actor', 'scene-2'], text: 'line', status: 'open' };
  const { entry } = await write(note);
  const update = { action: 'update', id: entry.id, status: 'resolved' };
  await write(update, 1);
  doc.revision++;
  await write({ ...update, status: 'reopened', text: 'retake' }, 2);
  assert.equal(annotations(env)[0].status, 'reopened');
  assert.deepEqual((await call({ version: 1, reviewRevision: 1 })).entries, [entry]);
  assert.equal((await call({ version: 1 })).entries[0].status, 'resolved');
  assert.deepEqual((await call({ action: 'history', id: entry.id })).entries.map(e => e.status), ['open', 'resolved', 'reopened']);
  assert.deepEqual(annotations({ ...env, projectId: 'p_wxyz' }), []);
  assert.deepEqual(annotations({ ...env, doc: { ...doc, sequence: 'other' } }), []);
});

test('review targets validate against the pinned document and persist across calls', async () => {
  const { call, write } = fixture();
  const targets = [{ scope: 'project' }, { scope: 'media', target: 'm' }, { scope: 'clip', target: 'shot' },
    { scope: 'track', target: 'A1' }, { scope: 'marker', target: '1' }, { scope: 'range', from: 1, to: 2 }];
  for (const [i, target] of targets.entries()) await write({ ...target, text: 'intent', role: 'constraint' }, i);
  assert.equal((await call({ role: 'constraint' })).entries.length, targets.length);
  await assert.rejects(write({ text: 'x', scope: 'caption', target: 'shot' }, 6), /target/);
  await assert.rejects(write({ text: 'x', scope: 'range', from: 5, to: 4 }, 6), /from/);
});

test('stale tokens, path injection and a project switch at publication fail closed', async () => {
  const { env, call, write } = fixture();
  const note = { scope: 'project', text: 'script' };
  await assert.rejects(write({ ...note, projectId: '../other' }), /PROJECT_CHANGED/);
  await assert.rejects(write({ ...note, baseRevision: 0 }), /PROJECT_CHANGED/);
  await assert.rejects(call({ version: '../1' }), /version/);
  await assert.rejects(write({ ...note, path: '../1' }), /Unknown/);
  assert.throws(() => annotations({ ...env, projectId: '../other' }), /projectId/);
  let calls = 0;
  env.assertCurrent = () => { if (++calls === 2) throw new Error('PROJECT_CHANGED'); };
  await assert.rejects(write(note), /PROJECT_CHANGED/);
  assert.deepEqual(annotations(env), []);
  const results = await Promise.allSettled([write(note), write(note)]);
  assert.equal(results[0].status, 'fulfilled');
  assert.match(results[1].reason.message, /REVIEW_CONFLICT/);
  assert.equal(annotations(env).length, 1);
  assert.deepEqual(readdirSync(path.join(env.dataDir, 'review-p_abcd')), ['1.json']);
});

test('another publisher winning the same revision cannot be overwritten', async () => {
  const { env, write } = fixture();
  let calls = 0;
  env.assertCurrent = () => {
    if (++calls === 2) writeFileSync(path.join(env.dataDir, 'review-p_abcd', '1.json'), JSON.stringify({
      id: 'winner', projectId: env.projectId, revision: 2, reviewRevision: 1, scope: 'project', text: 'first',
    }));
  };
  await assert.rejects(write({ scope: 'project', text: 'second' }), /REVIEW_CONFLICT/);
  assert.equal(annotations(env)[0].text, 'first');
});

test('compare projects moved clips onto old and new spans and separates track mix from picture', async () => {
  const { doc, old, call } = fixture();
  doc.revision++;
  assert.deepEqual(changes(old, doc), []);
  doc.clips[0].start = 5;
  doc.clips[0].props.x = 18;
  doc.tracks[0].gain = -6;
  const result = await call({ action: 'compare', fromVersion: 1 });
  assert.deepEqual(result.impact.video, [{ from: 1, to: 3 }, { from: 5, to: 7 }]);
  assert.deepEqual(result.impact.audio, [{ from: 0, to: 8 }]);
  assert.deepEqual(result.acceptance.reusable.video, [{ from: 0, to: 1 }, { from: 3, to: 5 }, { from: 7, to: 8 }]);
  assert.ok(result.edits.find(e => e.id === 'shot').fields.some(f => f.field === 'props.x' && f.after === 18));
  assert.deepEqual(result.mediaIds, ['m']);
  assert.equal(result.previews[0].before.version, 1);
  assert.equal(result.previews[0].after.version, 'current');
  assert.deepEqual(changes(old, doc), result.impact.ranges);
});

test('preview bounds follow each snapshot and a deleted tail has no new preview', async () => {
  const { doc, call } = fixture();
  doc.clips.pop();
  const result = await call({ action: 'compare', fromVersion: 1 });
  assert.equal(result.previews[0].before.to, 8);
  assert.equal(result.previews[0].after.to, 3);
  doc.clips = [];
  assert.equal((await call({ action: 'compare', fromVersion: 1 })).previews[0].after, null);
});

test('video-only transforms and audio-only controls preserve independent acceptance', async () => {
  const { old, doc, call } = fixture();
  old.clips[0].kind = doc.clips[0].kind = 'video';
  doc.clips[0].props.opacity = 0.5;
  assert.deepEqual((await call({ action: 'compare', fromVersion: 1 })).impact.audio, []);
  doc.clips[0].props = { volume: 0.5 };
  assert.deepEqual((await call({ action: 'compare', fromVersion: 1 })).impact.video, []);
});

test('nested reuse follows both trimmed windows, ignores offscreen and unused source edits', async () => {
  const { doc, call, old } = fixture();
  const place = (id, compId, start, duration, offset) => ({ ...clip(id, start, duration, 'comp'), compId, in: offset });
  doc.comps = [{ id: 'inner', duration: 10, clips: [{ ...clip('pic', 2, 4), mediaId: 'm' }, clip('hidden', 9, 1)] },
    { id: 'outer', duration: 10, clips: [place('mid', 'inner', 2, 8, 1)] }];
  doc.clips = [place('a', 'outer', 10, 8, 1), place('b', 'outer', 24, 2, 5)];
  Object.assign(old, structuredClone(doc));
  doc.comps[0].clips[1].props.scale = 2;
  assert.deepEqual(changes(old, doc), []);
  doc.media[0].src = '/media/new.jpg';
  const result = await call({ action: 'compare', fromVersion: 1 });
  assert.deepEqual(result.impact.video, [{ from: 12, to: 16 }, { from: 24, to: 26 }]);
  assert.deepEqual(result.impact.audio, []);
  assert.ok(result.edits.some(e => e.id === 'b>mid>pic' && e.reasons.includes('media')));
});

test('main A-track disable and gain affect a nested voice in timeline time', async () => {
  const { doc, old, call } = fixture();
  doc.comps = [{ id: 'scene', duration: 2, clips: [clip('voice', 0, 1, 'audio', 'A1')] }];
  doc.clips = [{ ...clip('place', 3, 2, 'comp'), compId: 'scene' }];
  doc.tracks[0].gain = 0;
  Object.assign(old, structuredClone(doc));
  for (const change of [() => { doc.disabledTracks = ['A1']; }, () => {
    delete doc.disabledTracks;
    doc.tracks[0].gain = -6;
  }]) {
    change();
    const result = await call({ action: 'compare', fromVersion: 1 });
    assert.deepEqual(result.impact.audio, [{ from: 3, to: 4 }]);
    assert.deepEqual(result.impact.video, []);
    assert.deepEqual(changes(doc, old), result.impact.audio);
  }
});

test('delays and reverb invalidate through the old or new mix tail only on the signal path', async () => {
  for (const node of ['track', 'bus', 'master', 'bypassed', 'unrouted']) {
    const { old, doc, call } = fixture();
    doc.clips = [clip('picture', 0, 15), clip('voice', 3, 1, 'audio', 'A1')];
    doc.buses = [{ id: 'B1' }];
    doc.master = {};
    if (node !== 'unrouted') doc.tracks[0].out = 'B1';
    const target = node === 'track' ? doc.tracks[0] : node === 'master' ? doc.master : doc.buses[0];
    target.fx = [{ type: node === 'track' ? 'delay' : 'reverb', on: node !== 'bypassed' }];
    Object.assign(old, structuredClone(doc));
    doc.clips.pop();
    const result = await call({ action: 'compare', fromVersion: 1 });
    const to = ['unrouted', 'bypassed'].includes(node) ? 4 : 15;
    assert.deepEqual(result.impact.audio, [{ from: 3, to }], node);
    assert.deepEqual(result.impact.video, []);
    assert.deepEqual(changes(doc, old), result.impact.audio);
  }
});

test('removed targets can be resolved, presence follows the requested snapshot', async () => {
  const { env, doc, old, call, write } = fixture();
  const note = { scope: 'clip', target: 'shot', status: 'open', text: 'remove this' };
  const { entry } = await write(note);
  doc.clips.shift();
  doc.revision++;
  await assert.rejects(write(note, 1), /target/);
  assert.equal((await call({})).entries[0].missingTarget, true);
  const result = await write({ action: 'update', id: entry.id, status: 'resolved' }, 1);
  assert.equal(result.entry.missingTarget, true);
  assert.equal(annotations(env)[0].status, 'resolved');
  assert.equal(annotations(env)[0].missingTarget, true);
  assert.deepEqual((await call({ version: 1 })).entries, [entry]);
  assert.equal((await call({ action: 'history' })).entries.length, 2);
  doc.clips.push(old.clips[0]);
  assert.equal(annotations(env)[0].missingTarget, undefined);
});

test('list, history, differences and preview pairs page without losing rows', async () => {
  const { doc, old, call, write } = fixture();
  for (let i = 0; i < 4; i++) await write({ scope: 'project', text: `note ${i}` }, i);
  for (const action of ['list', 'history']) {
    const first = await call({ action, limit: 2 });
    assert.equal(first.total, 4);
    assert.equal(first.nextOffset, 2);
    const second = await call({ action, offset: first.nextOffset, limit: 2 });
    assert.equal(second.nextOffset, undefined);
    assert.deepEqual([...first.entries, ...second.entries].map(e => e.reviewRevision), [1, 2, 3, 4]);
  }
  await assert.rejects(call({ limit: 0 }), /limit/);
  await assert.rejects(call({ offset: -1 }), /offset/);
  doc.clips = Array.from({ length: 160 }, (_, i) => ({ ...clip(`c${i}`, i * 2, 1), mediaId: `m${i}` }));
  old.clips = structuredClone(doc.clips);
  for (const c of doc.clips) c.props.x = 10;
  const ids = [], previews = [], media = [];
  let offset = 0;
  do {
    const data = await call({ action: 'compare', fromVersion: 1, offset, limit: 100 });
    assert.ok(Buffer.byteLength(JSON.stringify(data)) <= 24000);
    ids.push(...data.edits.map(e => e.id));
    previews.push(...data.previews.map(p => p.before.from));
    media.push(...data.mediaIds);
    assert.equal(data.previews.length, data.impact.ranges.length);
    assert.ok(data.nextOffset === undefined || data.nextOffset > offset);
    offset = data.nextOffset;
  } while (offset !== undefined);
  assert.deepEqual(ids, doc.clips.map(c => c.id));
  assert.deepEqual(previews, doc.clips.map(c => c.start));
  assert.deepEqual(media, doc.clips.map(c => c.mediaId));
  assert.equal(changes(old, doc).length, 160);
});

test('a single large script or field diff remains readable within the page budget', async () => {
  const { call, write, doc } = fixture();
  const text = '台词 🎬'.repeat(4000);
  const { entry } = await write({ scope: 'project', text });
  assert.equal(entry.truncated, true);
  doc.clips[1].props.text = text;
  for (const args of [{ action: 'list' }, { action: 'history' }, { action: 'compare', fromVersion: 1 }]) {
    let detailOffset = 0, json = '', first;
    do {
      const data = await call({ ...args, detailOffset });
      first ??= data;
      assert.ok(Buffer.byteLength(JSON.stringify(data)) <= 24000);
      json += data.detail;
      detailOffset = data.nextDetailOffset;
    } while (detailOffset !== undefined);
    const row = JSON.parse(json);
    if (args.action === 'compare') {
      assert.ok(row.impact.ranges.length);
      for (const key of ['impact', 'acceptance', 'tracks', 'mediaIds', 'previews']) assert.deepEqual(first[key], row[key]);
    }
    assert.equal(row.entries?.[0].text ?? row.edits[0].fields[0].after, text);
  }
});
