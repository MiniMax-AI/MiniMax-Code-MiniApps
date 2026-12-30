import test from 'node:test';
import assert from 'node:assert/strict';
import edit from '../miniapp/node/vendor/fablecut/edit-ops.js';

const source = { id: 'new', kind: 'video' };
function timeline() {
  const base = { mediaId: 'old', start: 0, in: 1, duration: 10, linkGroup: 'pair' };
  return { media: [{ id: 'old', name: 'original.mp4' }, source], clips: [
    { ...base, id: 'v', track: 'V1', kind: 'video', props: {} },
    { ...base, id: 'a', track: 'A1', kind: 'audio', props: { audioChannel: 0 } },
  ] };
}

for (const duration of [0.02, edit.MIN_DUR]) {
  test(`overwrite of ${duration}s leaves the original and its untargeted partner intact`, () => {
    const doc = timeline();
    const ops = edit.forDoc(doc, { tracks: ['V1'] });
    const result = ops.overwriteAt(source, 0, duration, 3);
    assert.deepEqual(doc, timeline());
    assert.equal(typeof result, 'string');
  });
}

test('overwrite above the split threshold preserves both tails', () => {
  const doc = timeline();
  const result = edit.forDoc(doc, { tracks: ['V1'] }).overwriteAt(source, 0, 0.06, 3);
  assert.equal(result.clip.duration, 0.06);
  for (const track of ['V1', 'A1']) {
    const tail = doc.clips.find(c => c.track === track && c.start === 3.06);
    assert.equal(tail.in, 4.06);
    assert.equal(edit.clipEnd(tail), 10);
  }
});
