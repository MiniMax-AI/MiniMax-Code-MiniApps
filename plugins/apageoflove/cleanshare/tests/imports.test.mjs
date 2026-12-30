import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, textError } from '../miniapp/client/imports.js';
import { pendingBoxes } from '../miniapp/client/picture.js';

const signal = new AbortController().signal;

test('UTF-8 imports accept all advertised text types without newline normalization', async () => {
  for (const suffix of ['TXT','log','csv','json','md']) {
    const value = '行 1\r\nLine 2\n';
    const f = new File([value], `source.${suffix}`);
    assert.deepEqual(await readFile(f, 0, signal), { kind: 'text', source: value, error: '' });
  }
});

test('invalid UTF-8, binary data, missing extensions and very long multibyte text are refused', async () => {
  for (const file of [new File([new Uint8Array([255, 254])], 'file.txt'), new File(['abc\0'], 'a.log'),
    new File(['sample'], 'name'), new File(['plain text'], 'a.png'), new File(['<svg></svg>'], 'a.png', { type: 'image/svg+xml' })]) {
    assert.ok((await readFile(file, 0, signal)).error);
  }
  assert.equal(textError('a'.repeat(1048576)), '');
  assert.ok(textError('中'.repeat(349526)));
  assert.ok(textError('🌟'.repeat(262145)));
});

test('file size and image dimensions checked before decoding', async () => {
  assert.match((await readFile({ name: 'too.jpg', size: 13000000 }, 0, signal)).error,/12 MiB/);
  const png = new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,32,1,0,0,0,1]);
  assert.match((await readFile(new File([png], 'demo.png'), 0, signal)).error, /8192/);
  png[18] = 8;
  assert.match((await readFile(new File([png], 'demo.png'), 24000000, signal)).error, /2400/);
});

test('mask coordinates clamp outwards and only fully accepted suggestions disappear', () => {
  const item = { source: {width:100,height:80}, boxes: [], candidates:[
    {x:-2.2,y:9.3,width:33.5,height:7.2}, {x:95,y:70,width:10,height:13}, {x:111,y:0,width:3,height:4}] };
  assert.deepEqual(pendingBoxes(item), [{x:0,y:9,width:32,height:8},{x:95,y:70,width:5,height:10}]);
  item.boxes = [{x:0,y:0,width:31,height:18},{x:94,y:69,width:6,height:11}];
  assert.deepEqual(pendingBoxes(item),[{x:0,y:9,width:32,height:8}]);
});
