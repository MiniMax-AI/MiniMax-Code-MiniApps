import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { start } from '../miniapp/node/server.mjs';
import { toLines } from '../miniapp/client/ocr.js';

const root = resolve(import.meta.dirname, '..');
const row = (block, line, x, y, w, h, term) => [5, 1, block, 1, line, 1, x, y, w, h, 94, term].join('\t');

test('TSV words are grouped by page/block/line and rounded outwards to source pixels', () => {
  const input = [row(1,1,3,5,10,10,'联系'),row(1,1,15,5,12,10,'邮箱'),row(2,1,5,25,20,10,'demo'),row(2,2,11,35,32,9,'test'),
    row(1,1,2,4,0,12,'empty'),row(1,2,-1,0,22,9,'negative'),'4\t1\t1',''].join('\n');
  const lines = toLines(input,2,2);
  assert.deepEqual(lines.map(l=>l.map(w=>w.text)),[['联系','邮箱'],['demo'],['test']]);
  assert.deepEqual(lines[0][0],{text:'联系', x:1,y:2,width:6,height:6});
});

test('empty and malformed rows are skipped and extreme OCR results are refused', () => {
  assert.deepEqual(toLines('level\tpage_num\tblock_num\n'),[]);
  assert.throws(()=>toLines('x'.repeat(2000001)));
  assert.throws(()=>toLines((row(1,1,0,0,2,2,'x')+'\n').repeat(10001)));
});

async function serve(t) {
  const host = '127.0.0.1', probe = createServer();
  probe.listen(0,host); await once(probe,'listening');
  const {port}=probe.address();
  await new Promise(done=>probe.close(done));
  const ctrl = new AbortController();
  const app = await start({ pluginRoot:root, listen:{host, port}, signal: ctrl.signal });
  t.after(async()=>{ctrl.abort(); await app.dispose()});
  return {get:(path,options)=>fetch(`http://${host}:${port}`+path, options), app};
}

test('static origin exposes only designated assets; POST and query routes do not exist', async t => {
  const {get,app}=await serve(t);
  for(const path of ['/clean','/clean/','/assets/app.js','/assets/styles.css','/assets/ocr-worker.js']) {
    const r=await get(path);
    assert.equal(r.status,200,path);
    assert.match(r.headers.get('content-security-policy'),/connect-src 'self'/);
    assert.equal(r.headers.get('cache-control'),'no-store');
    assert.ok((await r.text()).length>100);
  }
  const mark = await get('/assets/mark.svg');
  assert.equal(mark.status, 200);
  assert.equal(mark.headers.get('content-type'), 'image/svg+xml');
  assert.equal(await mark.text(), await readFile(join(root, 'miniapp/client/mark.svg'), 'utf8'));
  for(const path of ['/assets/unknown.svg','/assets/../LICENSE','/assets/%2fetc%2fpasswd','/clean?x=1','/api/history','/assets/server.mjs','/assets/vendor/LICENSE']) {
    assert.equal((await get(path)).status,404);
  }
  assert.equal((await get('/clean',{method:'POST',body:'synthetic test'})).status,404);
  const began=Date.now(); await Promise.all([app.dispose(),app.dispose()]);
  assert.ok(Date.now()-began<2000);
  await assert.rejects(get('/clean'));
});

test('the four offline OCR files match the distributed hashes and MIME types', async t => {
  const {get}=await serve(t);
  const notices=await readFile(join(root,'THIRD-PARTY.md'),'utf8');
  const hashes=Array.from(notices.matchAll(/^([a-f0-9]{64})  ([\w.-]+)$/gm));
  assert.equal(hashes.length,4);
  for(const [,hash,name] of hashes){
    const res=await get('/assets/vendor/'+name);
    assert.equal(res.status,200);
    const data=Buffer.from(await res.arrayBuffer());
    assert.equal(createHash('sha256').update(data).digest('hex'),hash);
    if(name.endsWith('.wasm')) {
      assert.equal(res.headers.get('content-type'),'application/wasm');
      assert.ok(WebAssembly.validate(data));
    }
  }
});
