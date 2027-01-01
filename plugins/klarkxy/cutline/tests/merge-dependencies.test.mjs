import test from 'node:test';
import assert from 'node:assert/strict';
import client from '../miniapp/client/doc-merge.js';
import node from '../miniapp/node/vendor/fablecut/doc-merge.js';

for (const [side, { merge }] of Object.entries({ client, node })) {
  test(`${side} keeps a newly placed composition despite concurrent deletion`, () => {
    const base = { clips: [], comps: [{ id: 'p', clips: [] }] };
    const placed = { ...base, clips: [{ id: 'c', compId: 'p' }] };
    const removed = { clips: [] };
    for (const { doc, clashes } of [merge(base, placed, removed), merge(base, removed, placed)]) {
      assert.deepEqual(doc.clips, placed.clips);
      assert.deepEqual(doc.comps, base.comps);
      assert.equal(clashes, 1);
    }
    assert.deepEqual(removed, { clips: [] });
  });

  test(`${side} follows nested references from parked sequences once and leaves unused deletions intact`, () => {
    const base = {
      sequence: 'main', sequences: [{ id: 'main' }, { id: 'other', clips: [] }], clips: [],
      comps: [
        { id: 'p', clips: [{ id: 'inner', compId: 'q' }] },
        { id: 'q', clips: [{ id: 'back', compId: 'p' }, { id: 'source', mediaId: 'm' }] },
        { id: 'unused', clips: [{ id: 'extra', mediaId: 'unused' }] },
      ],
      media: [{ id: 'm' }, { id: 'unused' }],
    };
    const mine = structuredClone(base);
    mine.sequences[1].clips.push({ id: 'a', compId: 'p' }, { id: 'b', compId: 'p' });
    const theirs = { ...base, comps: [], media: [] };
    const { doc } = merge(base, mine, theirs);
    assert.deepEqual(doc.comps, base.comps.slice(0, 2));
    assert.deepEqual(doc.media, [base.media[0]]);
    assert.deepEqual(theirs.comps, []);
    assert.deepEqual(theirs.media, []);
  });

  test(`${side} uses merged compositions and recovers current edits before base data`, () => {
    const base = { clips: [], comps: [{ id: 'parent', clips: [] }, { id: 'child', clips: [] }], media: [{ id: 'm' }] };
    const mine = { ...base, comps: [{ ...base.comps[0], name: 'mine' }], media: [] };
    const theirs = { ...base, comps: [
      { id: 'parent', clips: [{ id: 'nested', compId: 'child' }] },
      { id: 'child', clips: [{ id: 'source', mediaId: 'm' }] },
    ], media: [{ id: 'm', name: 'updated' }] };
    const { doc } = merge(base, mine, theirs);
    assert.deepEqual(doc.comps, [{ ...theirs.comps[0], name: 'mine' }, theirs.comps[1]]);
    assert.deepEqual(doc.media, theirs.media);
  });
}
