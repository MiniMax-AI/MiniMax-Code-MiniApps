import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { analyzePreview } from '../miniapp/node/export/preview-vision.mjs';

// Recreate the page.evaluate boundary: the function has no module scope in this realm.
async function run(times, overrides = {}) {
  let t;
  const bgSeg = { masks: new Map([['existing', {}]]), currentClip: 'existing' };
  const preview = { width: 32, height: 16 };
  const draws = [];
  const ctx = {
    drawImage(source, ...args) { draws.push([source === preview, ...args]); },
    getImageData(x, y, w, h) {
      const data = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < w * h; i++) {
        data.set(t === 0 ? [255, 0, 0, 255] : t === 0.1 && i % w < w / 2 ? [255, 0, 0, 255] : [255, 255, 255, 255], i * 4);
      }
      return { data };
    },
  };
  const page = {
    bgSeg, els: { preview }, document: { createElement: () => ({ getContext: () => ctx }) },
    renderStillAt(time) { t = time; if (time === -1) throw new Error('private'); },
    getExportFrame: () => ({ x: 8, y: 4, w: 16, h: 8 }),
    requestMask(key, el, force) {
      if (!el.naturalWidth || !force) return;
      bgSeg.currentClip = key;
      const data = new Uint8ClampedArray(8 * 4 * 4);
      for (let i = 0; i < 32; i++) if (i % 8 < (t ? 8 : 4)) data[4 * i + 3] = 255;
      bgSeg.masks.set(key, { width: 8, height: 4, getContext: () => ({ getImageData: () => ({ data }) }) });
    },
    visibleClipsAt: () => ['title', 'hidden', 'outside'].map(id => ({ kind: 'text', id, track: id })),
    matteTracksAt: () => new Set(['hidden']), evalProps: () => ({ text: 'Caption' }),
    clipBounds: c => ({ cx: c.id === 'outside' ? 2 : 12, cy: 8, hw: 4, hh: 2, rot: Math.PI / 2 }),
    ...overrides,
  };
  const fn = vm.runInNewContext(`(${analyzePreview.toString()})`, page);
  const result = await fn(times.map(time => ({ time, clipIds: ['title'] })));
  assert.equal(bgSeg.currentClip, 'existing');
  assert.deepEqual([...bgSeg.masks.keys()], ['existing']);
  return { rows: JSON.parse(JSON.stringify(result)), draws };
}

test('cropped luma, color, alpha centroid and rotated text bounds share export coordinates', async () => {
  const { rows, draws } = await run([0]);
  assert.deepEqual(draws, [[true, 8, 4, 16, 8, 0, 0, 16, 8]]);
  assert.deepEqual(rows, [{ time: 0, brightness: 0.213, color: '#ff0000', person: { area: 0.5, center: [0.25, 0.5] },
    textOverlapCandidates: [{ clipId: 'title', personFraction: 0.5 }] }]);
});

test('separates localized motion, global change, sparse sampling and static frames', async () => {
  const { rows } = await run([0, 0.1, 0, 0.2, 3, 3.1]);
  assert.equal(rows[1].change.candidate, 'motion');
  assert.ok(rows[1].change.layoutDelta > 0);
  assert.deepEqual(rows[1].change.personShift, [0.25, 0]);
  assert.equal(rows[1].change.personAreaDelta, 0.5);
  assert.equal(rows[2].change.candidate, 'insufficient-temporal-sampling');
  assert.equal(rows[3].change.candidate, 'scene-change');
  assert.equal(rows[4].change.candidate, 'insufficient-temporal-sampling');
  assert.equal(rows[5].change.rgbDelta, 0);
  assert.equal(rows[5].change.candidate, undefined);
});

test('missing masks retain image metrics and failed frames break comparisons', async () => {
  const { rows, draws } = await run([0, -1, 0.2], { getExportFrame: () => null, requestMask() { throw new Error('private'); } });
  assert.deepEqual(draws[0], [true, 0, 0, 32, 16, 0, 0, 32, 16]);
  assert.deepEqual(rows[0], { time: 0, brightness: 0.213, color: '#ff0000', limitations: ['person-segmentation-unavailable'] });
  assert.deepEqual(rows[1], { time: -1, limitations: ['frame-render-or-readback-failed'] });
  assert.equal(rows[2].change, undefined);
  assert.equal(rows[2].brightness, 1);
});

test('missing geometry never fabricates text overlap', async () => {
  const { rows } = await run([0], { clipBounds: undefined });
  assert.equal(rows[0].person.area, 0.5);
  assert.equal(rows[0].textOverlapCandidates, undefined);
  assert.deepEqual(rows[0].limitations, ['text-geometry-unavailable']);
});
