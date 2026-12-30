import test from 'node:test';
import assert from 'node:assert/strict';
import { captionTracks, legacyCaptionTracks, run, tool } from '../miniapp/node/adapters/inspect.mjs';

function fixture() {
  const clip = (id, kind, track, start, props = {}) => ({ id, kind, track, start, duration: 2, props });
  const doc = {
    revision: 4, sequence: 'main', fps: 30, disabledTracks: ['A2'],
    media: [{ id: 'v', kind: 'video', src: '/media/v.mp4', audioChannels: 0 }, { id: 'a', kind: 'audio', src: '/media/a.wav' }],
    markers: [{ t: 2, label: 'cut' }],
    clips: [
      ...[0, 2, 4].map((start, i) => ({ ...clip(`v${i}`, 'video', 'V1', start), mediaId: 'v', in: start,
        keyframes: { x: [{ t: 0, v: 0 }, { t: 1, v: 40 }] }, transitionOut: { type: 'fade', duration: 0.5 } })),
      ...[0, 2, 4].map((start, i) => clip(`c${i}`, 'text', 'V2', start, { text: `Line ${i}` })),
      clip('title', 'text', 'V3', 0, { text: 'Title' }),
      clip('sub', 'text', 'V4', 2, { text: '你好', caption: true, wordTimes: [[0, 0.5], [0.5, 1]] }),
      { ...clip('voice1', 'audio', 'A1', 0), mediaId: 'a' },
      { ...clip('voice2', 'audio', 'A1', 2.2, { speed: 2 }), mediaId: 'a', in: 4 },
      { ...clip('silent', 'audio', 'A2', 2), mediaId: 'a' },
    ],
    comps: [{ id: 'nested', clips: [{ ...clip('inside', 'video', 'V1', 0), mediaId: 'v' }] }],
    sequences: [{ id: 'main' }, { id: 'alt', clips: [{ ...clip('other', 'video', 'V1', 0), mediaId: 'v' }] }],
  };
  return { doc, projectId: 'p', view: { time: 2, sequence: 'main', selected: ['sub'], compPath: [], revision: 4, ageMs: 12 },
    annotations: [{ scope: 'media', target: 'v', role: 'guest', tags: ['side'], text: 'pan right', status: 'open' }],
    transcript(src) { assert.equal(src, '/media/a.wav'); return { words: [['one', 0, 0.5], ['two', 5, 6]] }; } };
}
const inspect = async (mode, args = {}, env = fixture()) => (await run({ mode, ...args }, env)).structured;

test('overview and caption discovery preserve plain titles and the original document', async () => {
  const env = fixture(), before = structuredClone(env.doc);
  assert.equal(tool.name, 'cutline_inspect');
  assert.ok(Buffer.byteLength(JSON.stringify(tool)) <= 1700);
  env.doc.media.push({ id: 'unused' });
  const counts = await inspect('overview', {}, env);
  assert.deepEqual([counts.shots, counts.cuts, counts.transitions, counts.unusedMedia], [3, 2, 3, 1]);
  assert.deepEqual([counts.transitionCuts, counts.hardCuts], [2, 0]);
  env.doc.media.pop();
  assert.deepEqual(captionTracks(env.doc), ['V2', 'V4']);
  const overview = await inspect('overview', {}, env);
  assert.equal(overview.duration, 6);
  assert.equal(overview.items.find(t => t.track === 'V2').caption, 'candidate');
  const { items } = await inspect('captions', { from: 2, to: 4 }, env);
  assert.deepEqual(items.map(c => c.caption), ['candidate', 'caption']);
  assert.deepEqual(items[1].words, [['你', 2, 2.5], ['好', 2.5, 3]]);
  assert.equal(items[0].words, undefined);
  assert.deepEqual(env.doc, before);
  env.doc.clips[4].start = 1;
  assert.deepEqual(captionTracks(env.doc), ['V4']);
});

test('legacy inference separates consistent lower subtitles from headlines, cards and sparse labels at different resolutions', () => {
  for (const scale of [0.5, 1, 2]) {
    const lane = (track, count, size, y, font = () => 'Sans') => Array.from({ length: count }, (_, i) => ({
      id: `${track}-${i}`, kind: 'text', track, start: i * 2.15, duration: 2,
      props: { text: `Line ${i}`, font: font(i), fontSize: size(i) * scale, y: y(i) * scale },
    }));
    const doc = { height: 1080 * scale, clips: [
      { kind: 'video', track: 'V1', start: 0, duration: 81 },
      ...lane('V2', 30, i => 121 + i * 7, i => (i % 4) * 100),
      ...lane('V3', 4, i => 29 + i, i => -412 - i * 8),
      ...lane('V4', 4, () => 50, () => 447),
      ...lane('V5', 37, () => 50, () => 447),
      ...lane('V6', 37, () => 50, () => 447, i => i % 2 ? 'Sans' : 'Serif'),
      ...lane('V7', 37, () => 50, i => i % 2 ? 240 : 420),
    ] };
    assert.deepEqual(captionTracks(doc), ['V5']);
  }
});

test('full-length audio beds stay visible but do not interrupt shorter handoffs', async () => {
  const env = fixture();
  env.doc.clips.unshift({ id: 'bed', kind: 'audio', track: 'A3', start: 0, duration: 81, props: {} });
  const sounds = (await inspect('dialogue', {}, env)).items.filter(c => c.event === 'sound');
  assert.equal(sounds[0].layer, 'possibleBackground');
  assert.equal(sounds[1].gap, undefined);
  assert.equal(sounds[2].previous, 'voice1');
  assert.equal(sounds[2].gap, 0.2);
});

test('time window, half-open ranges, exact playhead, selection and nested editor state', async () => {
  const env = fixture();
  assert.deepEqual((await inspect('time', { before: 1, after: 3, track: 'V1' })).items.map(c => c.position), ['before', 'active', 'after']);
  assert.deepEqual((await inspect('range', { from: 2, to: 4, track: 'V1' })).items.map(c => c.id), ['v1']);
  assert.deepEqual((await inspect('time', { before: 0, after: 0, track: 'V1' })).items.map(c => c.id), ['v1']);
  assert.equal((await inspect('selection')).items[0].id, 'sub');
  env.view.compPath = ['nested'];
  env.view.selected = ['inside'];
  assert.equal((await inspect('selection', {}, env)).items[0].id, 'inside');
  assert.equal((await inspect('state', {}, env)).items[0].ageMs, 12);
  env.view = null;
  assert.equal((await inspect('state', {}, env)).available, false);
  await assert.rejects(inspect('selection', {}, env), /unavailable/);
});

test('dialogue interleaves picture, caption, sound handoff and cached speech in timeline seconds', async () => {
  const env = fixture();
  let calls = 0;
  const original = env.transcript;
  env.transcript = src => { calls++; return original(src); };
  const { items } = await inspect('dialogue', {}, env);
  assert.equal(calls, 1);
  assert.deepEqual(new Set(items.map(r => r.event)), new Set(['caption', 'title', 'picture', 'sound', 'asr']));
  assert.ok(!items.some(c => c.id === 'silent'));
  assert.deepEqual(items.filter(c => c.event === 'asr').map(c => [c.text, c.start, c.end]), [['one', 0, 0.5], ['two', 2.7, 3.2]]);
  assert.equal(items.find(c => c.id === 'voice2' && c.event === 'sound').gap, 0.2);
  env.doc.clips.find(c => c.id === 'voice2').keyframes = { speed: [{ t: 0, v: 1 }] };
  env.transcript = () => null;
  const result = await inspect('asr', {}, env);
  assert.equal(result.skippedRamps, 1);
  assert.equal(result.uncached, 1);
  assert.equal(result.total, 0);
});

test('same-track neighbors retain transform keys and annotation semantics, media references include other timelines', async () => {
  const [shot] = (await inspect('shots', { clipId: 'v1' })).items;
  assert.equal(shot.previous.id, 'v0');
  assert.equal(shot.next.id, 'v2');
  assert.deepEqual(shot.motion.x, [0, 40]);
  assert.equal(shot.next.notes[0].text, 'pan right');
  assert.equal((await inspect('semantic', { role: 'guest', query: 'SIDE' })).total, 3);
  assert.equal((await inspect('semantic', { role: 'host' })).total, 0);
  const { items } = await inspect('media', { mediaId: 'v' });
  assert.equal(items.length, 5);
  assert.equal(items.at(-1).ref.compId, 'nested');
  assert.equal(items.at(-2).ref.sequence, 'alt');
});

test('semantic scopes respect source trims, review ranges and marker times', async () => {
  const env = fixture();
  env.annotations = [
    { scope: 'media', target: 'v', role: 'guest', from: 2.5, to: 3 },
    { scope: 'caption', target: 'sub', text: 'subtitle' },
    { scope: 'range', from: 3, to: 4, text: 'pause' },
    { scope: 'marker', target: '2', text: 'beat' },
    { scope: 'project', text: 'script' },
  ];
  assert.deepEqual((await inspect('semantic', { role: 'guest' }, env)).items.map(x => x.id), ['v1']);
  assert.equal((await inspect('semantic', { role: 'guest', time: 3 }, env)).total, 0);
  assert.deepEqual((await inspect('semantic', { time: 2 }, env)).items.map(x => x.scope), ['project', 'marker', 'caption']);
  assert.equal((await inspect('semantic', { query: 'pause' }, env)).items[0].start, 3);
});

test('markers, transitions and keys use timeline times, including the terminal key', async () => {
  assert.equal((await inspect('markers', { time: 2 })).items[0].label, 'cut');
  assert.equal((await inspect('transitions', { time: 3.6 })).items[0].start, 3.5);
  assert.equal((await inspect('keyframes', { time: 3 })).items[0].value, 40);
});

test('selection intersects requested IDs and reports editor truncation independently of paging', async () => {
  const env = fixture();
  env.view.selectedTotal = 300;
  env.view.selected = ['sub', ...Array.from({ length: 255 }, (_, i) => `extra${i}`)];
  const result = await inspect('selection', { clipId: 'title' }, env);
  assert.equal(result.total, 0);
  assert.equal(result.selectionTruncated, true);
  assert.equal(result.selectedTotal, 300);
  assert.equal((await inspect('state', {}, env)).selectionTruncated, true);
  assert.deepEqual((await inspect('selection', { clipIds: ['title', 'sub'] }, env)).items.map(c => c.id), ['sub']);
});

test('nested sound and notes use instance IDs, trims and independent track switches', async () => {
  const env = fixture();
  const parent = { id: 'i', kind: 'comp', compId: 'nested', track: 'V5', start: 8, in: 1, duration: 3 };
  const child = { id: 'a', kind: 'audio', track: 'A2', mediaId: 'a', start: 0, duration: 4, in: 0, props: {} };
  env.doc.clips.push(parent);
  env.doc.comps = [{ id: 'nested', clips: [child], duration: 4 }];
  env.annotations = [{ scope: 'clip', target: 'i>a', role: 'voice', text: 'line' }];
  const query = { clipId: 'i>a' };
  const [sound] = (await inspect('audio', query, env)).items;
  assert.deepEqual([sound.id, sound.start, sound.end, sound.in], ['i>a', 8, 11, 1]);
  assert.equal((await inspect('semantic', query, env)).items[0].text, 'line');
  for (const target of [parent, child]) {
    target.disabled = true;
    assert.equal((await inspect('audio', query, env)).total, 0);
    assert.equal((await inspect('semantic', query, env)).total, 0);
    target.disabled = false;
  }
  env.doc.comps[0].disabledTracks = ['A2'];
  assert.equal((await inspect('audio', query, env)).total, 0);
  env.doc.comps[0].disabledTracks = [];
  env.doc.disabledTracks.push('V5');
  assert.equal((await inspect('semantic', query, env)).total, 0);
});

test('volume automation overrides a zero static volume for audio and cached ASR', async () => {
  const env = fixture(), clip = env.doc.clips.find(c => c.id === 'voice1');
  clip.props.volume = 0;
  clip.keyframes = { volume: [{ t: 0, v: 0 }, { t: 1, v: 1 }] };
  for (const mode of ['audio', 'asr']) assert.equal((await inspect(mode, { clipId: clip.id }, env)).total, 1);
  clip.keyframes.volume[1].v = 0;
  assert.equal((await inspect('audio', { clipId: clip.id }, env)).total, 0);
});

test('source time applies speed, trims and ramps with a bounded integration cost', async () => {
  const env = fixture();
  assert.equal((await inspect('time', { time: 2.7, clipId: 'voice2' }, env)).items[0].sourceTime, 5);
  const clip = env.doc.clips[1];
  clip.keyframes.speed = [{ t: 0, v: 1 }, { t: 1, v: 3, ease: 'linear' }];
  assert.equal((await inspect('time', { time: 3, clipId: clip.id }, env)).items[0].sourceTime, 4);
  clip.duration = 1e10;
  assert.match((await inspect('time', { time: 1e9, clipId: clip.id }, env)).items[0].sourceTimeSkipped, /speed ramp/);
});

test('titles sharing a marked lane remain titles and only inferred lanes count as legacy', async () => {
  const env = fixture();
  const title = env.doc.clips.find(c => c.id === 'title');
  title.track = 'V4';
  title.props.text = '42';
  assert.deepEqual(captionTracks(env.doc), ['V2', 'V4']);
  assert.deepEqual(legacyCaptionTracks(env.doc), ['V2']);
  assert.equal((await inspect('overview', {}, env)).items.find(t => t.track === 'V4').caption, 'mixed');
  assert.deepEqual((await inspect('captions', { track: 'V4' }, env)).items.map(c => c.id), ['sub']);
  assert.deepEqual((await inspect('dialogue', { track: 'V4' }, env)).items.map(c => [c.event, c.text]), [['title', '42'], ['caption', '你好']]);
});

test('bounded pagination, field projection, JSON, input errors and cancellation', async () => {
  const result = await run({ mode: 'clips', format: 'json', fields: ['id'], limit: 1 }, fixture());
  assert.deepEqual(JSON.parse(result.text), result.structured);
  assert.deepEqual(result.structured.items, [{ id: 'v0' }]);
  assert.equal(result.structured.nextOffset, 1);
  assert.equal((await inspect('clips', { offset: 1, limit: 1 })).items[0].id, 'c0');
  for (const args of [{ limit: 101 }, { offset: -1 }, { from: 5, to: 1 }, { time: NaN }, { fields: [1] }, { mode: 'bad' }]) {
    await assert.rejects(run(args, fixture()));
  }
  await assert.rejects(run({}, { ...fixture(), signal: AbortSignal.abort() }), /aborted/);
});
