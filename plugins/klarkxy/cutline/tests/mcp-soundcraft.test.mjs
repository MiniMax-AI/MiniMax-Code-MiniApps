import test from 'node:test';
import assert from 'node:assert/strict';
import { mcpSession, mcpTool, startApp } from './helpers.mjs';

const app = await startApp();
test.after(() => app.dispose());
const { sessionId } = await mcpSession(app.base);
async function call(tool, args, error = false) {
  const { reply, text } = await mcpTool(app.base, sessionId, tool, args);
  assert.equal(reply.status, 200);
  const result = reply.json.result;
  assert.equal(!!result.isError, error, text.slice(0, 500));
  return result.structuredContent || text;
}
const inspect = (args = {}) => call('cutline_inspect', { mode: 'mix', ...args });
const patch = (baseRevision, ops, error) => call('fablecut_patch_project', { baseRevision, ops }, error);
const clip = { id: 'vo', kind: 'audio', mediaId: 'm', track: 'A1', start: 3, in: 0, duration: 5, props: { gain: -2 } };
async function seed(clips = [clip], lockedTracks = []) {
  const project = { name: 'Mix', fps: 24, width: 640, height: 360, clips, lockedTracks,
    tracks: [{ id: 'A1', kind: 'audio' }], media: [{ id: 'm', kind: 'audio', src: '/media/vo.wav', duration: 5 }] };
  await call('fablecut_set_project', { project, baseRevision: (await inspect()).revision });
  return (await inspect()).revision;
}

test('discover SoundCraft via MCP and inspect all four targets after one atomic patch', async () => {
  const manual = await call('fablecut_docs', { section: 'SoundCraft' });
  assert.match(manual, /^## SoundCraft/);
  assert.match(manual, /setFxKeys[\s\S]*cutline_audit/);
  const defs = await inspect({ mode: 'fx', query: 'SoundCraft' });
  assert.equal(defs.total, 3);
  assert.ok(defs.eases.includes('linear'));
  const ranges = Object.fromEntries(defs.items.map(({ type, params }) => [type,
    Object.fromEntries(Object.entries(params).map(([k, d]) => [k, [d.min, d.max, d.def]]))]));
  assert.deepEqual(ranges, {
    scCompressor: { threshold: [-60, 0, -18], ratio: [1, 20, 4], attack: [1, 100, 10], release: [10, 1000, 150] },
    scReverb: { mix: [0, 1, 0.2], room: [0, 1, 0.5], damping: [0, 1, 0.5] },
    scLimiter: { ceiling: [-12, 0, -1], release: [10, 1000, 100] },
  });
  const rev = await seed();
  await patch(rev, [
    { op: 'setBus', id: 'B1', set: { name: 'Voice', gain: -3 } },
    { op: 'setTrack', id: 'A1', set: { out: 'B1' } },
    { op: 'setFx', target: 'track', id: 'A1', fx: [{ type: 'scCompressor' }] },
    { op: 'setFx', target: 'bus', id: 'B1', fx: [{ type: 'scReverb', room: 0.8 }] },
    { op: 'setFx', target: 'master', fx: [{ type: 'scLimiter' }] },
    { op: 'setFx', target: 'clip', id: 'vo', fx: [{ type: 'scReverb', on: false }] },
  ]);
  const mix = await inspect();
  assert.equal(mix.revision, rev + 1);
  const { master, bus, track, clip } = Object.fromEntries(mix.items.map(row => [row.target, row]));
  assert.deepEqual(master.fx[0].params, { ceiling: -1, release: 100 });
  assert.equal(bus.fx[0].params.room, 0.8);
  assert.equal(track.out, bus.id);
  assert.equal(track.fx[0].params.threshold, -18);
  assert.equal(clip.fx[0].on, false);
  assert.equal(clip.gain, -2);
  assert.equal((await inspect({ track: 'A1', limit: 1 })).nextOffset, 1);
  assert.equal((await inspect({ clipId: 'vo', to: 3 })).total, 0);
});

test('indexed updates preserve neighbors, duplicate types and automation, stale and invalid batches leave no edits', async () => {
  const rev = await seed();
  const target = { target: 'clip', id: 'vo' };
  const edit = { ...target, op: 'setFx', index: 1, type: 'scReverb', set: { room: 0.9, on: false } };
  const points = [{ t: 0, v: 0 }, { t: 2, v: 0.4, ease: 'linear' }];
  const automate = { ...target, op: 'setFxKeys', index: 1, type: 'scReverb', param: 'mix', keys: points };
  await patch(rev, [{ ...target, op: 'setFx', fx: [{ type: 'eq' }, { type: 'scReverb' }] },
    { ...target, op: 'setFx', append: true, fx: [{ type: 'scReverb', mix: 0.7 }] }, automate]);
  const read = () => inspect({ clipId: 'vo', fields: ['fx', 'keys'] });
  const [before] = (await read()).items;
  await patch(rev + 1, [edit]);
  const saved = await read();
  const [{ fx, keys }] = saved.items;
  assert.deepEqual(fx[0], before.fx[0]);
  assert.deepEqual(fx[2], before.fx[2]);
  assert.deepEqual(fx[1], { index: 1, type: 'scReverb', on: false, params: { mix: 0.2, room: 0.9, damping: 0.5 }, automation: { mix: 2 } });
  assert.deepEqual(keys, [{ index: 1, curves: { mix: points } }]);
  assert.match(await patch(rev, [edit], true), /CONFLICT/);
  assert.match(await patch(undefined, [edit], true), /baseRevision/);
  assert.match(await patch(undefined, [automate], true), /baseRevision/);
  assert.match(await patch(rev, [automate], true), /CONFLICT/);
  assert.deepEqual(await read(), saved);
  for (const bad of [{ ...edit, index: -1 }, { ...edit, type: 'scLimiter' }, { ...edit, set: { mix: 2 } },
    { ...edit, set: { on: 'false' } }, { ...edit, set: { typo: 1 } }, { ...automate, keys: undefined },
    { ...automate, keys: [{ t: 1, v: -1 }] }, { ...automate, param: 'constructor' }, { ...automate, index: undefined },
    { ...target, op: 'setFx', fx: [{ type: 'scCompressor', attack: 0 }] }, { ...target, op: 'setFx' }]) {
    await patch(saved.revision, [{ ...edit, set: { on: true } }, bad], true);
    assert.deepEqual(await read(), saved);
  }
  await patch(saved.revision, [{ ...automate, keys: null }, { ...edit, set: { on: true } }]);
  assert.deepEqual((await read()).items[0].keys, []);
  await patch(saved.revision + 1, [{ ...edit, set: null }]);
  assert.deepEqual((await read()).items[0].fx.map(e => e.params.mix), [undefined, 0.7]);
});

test('linked partial edits accept implicit defaults and reordered objects but protect future effects', async () => {
  const future = { type: 'futureFx', settings: { a: 1, b: 2 } };
  const keys = { release: [{ t: 0, v: 90 }, { t: 1, v: 150 }] };
  const left = { ...clip, linkGroup: 'pair', fx: [{ type: 'scLimiter', keys }, future] };
  const right = { ...left, id: 'right', fx: [{ release: 100, on: true, type: 'scLimiter', ceiling: -1,
    keys: { release: keys.release.map(point => ({ ...point, ease: 'ease-in-out' })).reverse() } },
    { settings: { b: 2, a: 1 }, type: 'futureFx' }] };
  const edit = { op: 'setFx', target: 'clip', id: 'vo', index: 0, set: { ceiling: -3 } };
  const rev = await seed([left, right]);
  await patch(rev, [edit]);
  const doc = JSON.parse(await call('fablecut_get_project', {}));
  for (const stem of doc.clips) {
    assert.equal(stem.fx[0].ceiling, -3);
    assert.deepEqual(stem.fx[1], future);
  }
  const linear = { ...right, fx: [{ ...right.fx[0], keys: { release: [keys.release[0], { ...keys.release[1], ease: 'linear' }] } }, future] };
  assert.match(await patch(await seed([left, linear]), [edit], true), /different effects/);
  const other = { ...right, fx: [right.fx[0], { ...future, settings: { a: 3, b: 2 } }] };
  assert.match(await patch(await seed([left, other]), [edit], true), /different effects/);
  const extended = { ...right, fx: [{ ...right.fx[0], extra: 1 }, future] };
  assert.match(await patch(await seed([left, extended]), [edit], true), /different effects/);
});

test('mix lock agrees with edits even when the locked sibling is filtered out or on a video track', async () => {
  const stem = { ...clip, linkGroup: 'pair', fx: [{ type: 'scLimiter' }] };
  const picture = { ...clip, linkGroup: 'pair', kind: 'video', id: 'picture', track: 'V1' };
  const op = { op: 'setFx', target: 'clip', id: 'vo', index: 0, set: { on: false } };
  for (const [sibling, tracks] of [[{ ...picture, locked: true }, []], [picture, ['V1']],
    [{ ...stem, id: 'other', track: 'A2', locked: true }, []]]) {
    const rev = await seed([stem, sibling, { ...clip, id: 'free' }], tracks);
    assert.equal((await inspect({ clipId: 'vo' })).items[0].locked, true);
    assert.equal((await inspect({ clipId: 'free' })).items[0].locked, false);
    assert.match(await patch(rev, [op], true), /locked/);
  }
});

test('linked stems with distinct chains and locked clips are protected', async () => {
  const left = { ...clip, linkGroup: 'pair', fx: [{ type: 'scLimiter' }] };
  const right = { ...left, id: 'right', fx: [{ type: 'eq' }] };
  const op = { op: 'setFx', target: 'clip', id: 'vo', index: 0, set: { on: false } };
  const rev = await seed([left, right]);
  assert.match(await patch(rev, [op], true), /different effects/);
  assert.match(await patch(await seed([{ ...left, locked: true }]), [op], true), /locked/);
});
