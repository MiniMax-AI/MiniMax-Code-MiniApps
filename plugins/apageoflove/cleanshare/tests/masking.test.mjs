import assert from 'node:assert/strict';
import { test } from 'node:test';
import { paintMask, pendingBoxes } from '../miniapp/client/picture.js';
import { segment, regions } from '../miniapp/client/regions.js';

function paint(fill, style) {
  const rows = Array.from({length:23}, () => Array(85).fill(fill));
  // This mock deliberately has no pixel-reading method.
  paintMask({
    fillRect(x, y, w, h) {
      for (let i = y; i < y + h; i++) rows[i].fill(this.fillStyle, x, x + w);
    },
  }, { x:3, y:4, width:79, height:17, style });
  assert.equal(rows[3][9],fill);
  assert.equal(rows[7][82],fill);
  assert.equal(rows[21][30],fill);
  return rows.slice(4,21).flatMap(row=>row.slice(3,82));
}

test('mosaic is opaque, independent of original pixels and covers partial tiles', () => {
  const first=paint('sample a','mosaic');
  assert.deepEqual(first,paint('sample b','mosaic'));
  assert.ok(new Set(first).size>=4);
  assert.ok(first.every(pixel=>/^#([a-f\d]{2})\1\1$/.test(pixel)));
});

test('black and white are solid; unknown styles never reveal the image', () => {
  for(const style of ['black','white','unknown']) {
    assert.deepEqual([...new Set(paint('test',style))],[style==='white'?'#fff':'#000']);
  }
});

test('ink bounds recover a wrapped block and a short tail even when no characters were decoded', () => {
  for(const [bg,fg] of [[235,20],[19,228]]) {
    const w=350,h=132;
    const data=new Uint8ClampedArray(w*h*4).fill(bg);
    // Independent synthetic strokes approximate three full rows, a three-character
    // suffix and separate normal lines above and below. No credential is involved.
    for(const [index,n] of [8,41,42,40,3,14].entries()) {
      for(let y=index*21+4;y<index*21+17;y++) for(let x=6;x<6+n*8;x+=4) {
        data.fill(fg,(w*y+x)*4,(w*y+x+2)*4);
      }
    }
    const bands=segment(data,w,h);
    assert.equal(bands.length,6);
    const found=regions([],bands,[],w);
    assert.equal(found.selectable.length,6);
    assert.deepEqual(found.candidates.map(b=>b.y),[23,44,65,86]);
  }
});

test('a single long row without a secret label is selectable but not a suggested secret', () => {
  const band = {x:5, y:25, width:320, height:14, longest:315};
  assert.deepEqual(regions([], [band], [],350).candidates, []);
  const label = {x:5,y:4,width:100,height:13,longest:45};
  assert.equal(regions([[{...label,text:'Token:'}]], [label,band], [],350).candidates.length,1);
});

test('separate adjacent chat mentions and keep both pieces of a wrapped one linked after clipping', () => {
  const source = { width: 300, height: 56 };
  const data = new Uint8ClampedArray(source.width * source.height * 4).fill(245);
  // Only the locations of ink runs and the @ symbols need to be known.
  const parts = [[95, 6, 42], [147, 6, 40], [201, 6, 44], [263, 6, 25], [0, 26, 28]];
  for (const [x, y, width] of parts) {
    for (let j = y; j < y + 14; j++) for (let i = x; i < x + width; i++) {
      data.set([26, 91, 230, 255], (j * source.width + i) * 4);
    }
  }
  const bands = segment(data, source.width, source.height);
  const line = parts.slice(0,4).map(([x, y], i) => ({ x:x+2, y, width:11, height:14, text:i===1?'＠':'@' }));
  const {candidates} = regions([line], bands, [], source.width);
  const boxes = pendingBoxes({source, candidates, boxes:[]});
  assert.equal(boxes.length, 5);
  assert.equal(new Set(boxes.map(b => b.group || b)).size, 4);
  assert.ok(boxes[3].group && boxes[3].group === boxes[4].group);
  for (const [i, [x,y,width]] of parts.entries()) {
    const box=boxes[i];
    assert.ok(box.x<=x && box.x+box.width>=x+width && box.y<=y && box.y+box.height>=y+14);
  }
  assert.equal(boxes[4].x, 0);
  assert.deepEqual(regions([], bands, [], source.width).candidates, []);
});

test('plain Chinese mentions work without treating email, links or broadcasts as personal mentions', () => {
  const word = text => ({x:24, y:8, width:64, height:16, text});
  assert.equal(regions([[word('@测试甲')]], [], [], 210).candidates.length, 1);
  for (const text of ['user@example.org','https://example.org/@demo','@所有人','@全体成员']) {
    assert.deepEqual(regions([[word(text)]], [], [], 210).candidates, []);
  }
});
