import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, link, lstat, mkdtemp, readFile, readdir, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import { start } from '../miniapp/node/server.mjs';

const pluginRoot = resolve(import.meta.dirname, '..');
const MiB = 1024 * 1024;
const text = 'text/plain;charset=utf-8';
const image = 'image/png';

async function fixture(t) {
  const dir = await mkdtemp(join(pluginRoot, 'miniapp/node/.history-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function serve(t, dataDir) {
  const host = '127.0.0.1';
  const probe = createServer().listen(0, host);
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(done => probe.close(done));
  const control = new AbortController();
  const app = await start({ pluginRoot, dataDir, listen: { host, port }, signal: control.signal });
  t.after(() => app.dispose());
  const origin = `http://${host}:${port}`;

  // Use the raw path and headers so the client cannot normalise bad requests.
  async function call(method, path = '/history', headers = {}, body) {
    const defaults = { 'X-CleanShare': '1' };
    if (method !== 'GET') defaults.Origin = origin;
    const fields = Object.fromEntries(Object.entries({ ...defaults, ...headers }).filter(([, value]) => value !== null));
    const req = request({ host, port, method, path, headers: fields });
    const response = once(req, 'response');
    if (Array.isArray(body)) {
      for (const chunk of body) req.write(chunk);
      req.end();
    } else {
      req.end(body);
    }
    const [res] = await response;
    const chunks = [];
    for await (const chunk of res) chunks.push(chunk);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.equal(res.headers['access-control-allow-origin'], undefined);
    return { status: res.statusCode, type: res.headers['content-type'], body: Buffer.concat(chunks) };
  }
  return {
    call, origin, dispose: app.dispose,
    list: async () => json(await call('GET')).entries,
    save: async (body, type = text) => json(await call('POST', '/history', { 'Content-Type': type }, body)).entry,
    remove: async (id = '') => assert.deepEqual(json(await call('DELETE', '/history' + (id ? `/${id}` : ''))), { ok: true }),
  };
}

function json(res, status = 200) {
  assert.equal(res.status, status);
  assert.match(res.type, /^application\/json/);
  const value = JSON.parse(res.body);
  if (status >= 400) {
    assert.deepEqual(Object.keys(value), ['error']);
    assert.match(value.error, /[一-鿿]/);
    assert.doesNotMatch(value.error, /[\\/]|\.tmp|synthetic|sensitive|ENOENT|EACCES/);
  }
  return value;
}

function chunk(type, data = Buffer.alloc(0)) {
  const result = Buffer.alloc(data.length + 12);
  result.writeUInt32BE(data.length);
  result.write(type, 4);
  data.copy(result, 8);
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4);
  return result;
}

function png({ width = 1, height = 1, color = 6, depth = 8, interlace = 0,
  before = [], after = [], rows = [0, 10, 20, 30, 255], compressed = deflateSync(Buffer.from(rows)) } = {}) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([depth, color, 0, 0, interlace], 8);
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), ...before,
    chunk('IDAT', compressed.subarray(0, 2)), chunk('IDAT', compressed.subarray(2)), ...after, chunk('IEND'),
  ]);
}

test('anonymous metadata, byte-exact copies, restart, single delete and clear', async t => {
  const dir = await fixture(t);
  const first = await serve(t, dir);
  assert.deepEqual(await first.list(), []);
  const txt = Buffer.from(String.fromCodePoint(0xfeff) + '合成 [已遮挡]\r\nsecond line\n');
  const picture = png({ before: [chunk('sRGB', Buffer.from([0]))] });
  const a = await first.save(txt);
  const b = await first.save(picture, image);
  for (const [entry, kind, body] of [[a, 'text', txt], [b, 'image', picture]]) {
    assert.match(entry.id, /^[0-9a-f]{32}$/);
    assert.deepEqual(entry, { id: entry.id, kind, bytes: body.length, at: new Date(entry.at).toISOString() });
  }
  assert.ok(a.at < b.at);
  assert.deepEqual(await first.list(), [b, a]);
  await first.dispose();
  const second = await serve(t, dir);
  assert.deepEqual(await second.list(), [b, a]);
  for (const [entry, type, body] of [[a, text, txt], [b, image, picture]]) {
    const res = await second.call('GET', '/history/' + entry.id, { Origin: second.origin, 'Sec-Fetch-Site': 'same-origin' });
    assert.equal(res.status, 200);
    assert.equal(res.type, type);
    assert.deepEqual(res.body, body);
  }
  await second.remove(b.id);
  assert.deepEqual(await second.list(), [a]);
  json(await second.call('GET', '/history/' + b.id), 404);
  json(await second.call('DELETE', '/history/' + b.id), 404);
  await second.remove();
  await second.remove();
  assert.deepEqual(await second.list(), []);
  assert.deepEqual(await readdir(join(dir, 'cleanshare-history-v1')), []);
});

test('no injected dataDir means no history or fallback, static routes still work', async t => {
  const { call } = await serve(t);
  json(await call('GET'), 503);
  json(await call('POST', '/history', { 'Content-Type': text }, 'synthetic'), 503);
  json(await call('DELETE'), 503);
  assert.equal((await call('GET', '/clean')).status, 200);
  assert.equal((await call('GET', '/api/history')).status, 404);
});

test('exact same-origin headers, method, path and id are required on all history routes', async t => {
  const { call, origin, save, list } = await serve(t, await fixture(t));
  const entry = await save('synthetic');
  const path = '/history/' + entry.id;
  for (const [method, url] of [['GET', '/history'], ['POST', '/history'], ['DELETE', '/history'], ['GET', path], ['DELETE', path]]) {
    for (const headers of [{ 'X-CleanShare': null }, { 'X-CleanShare': '0' }, { Origin: 'null' },
      { Origin: 'http://localhost:1234' }, { Origin: origin + '.invalid' }, { Host: 'localhost' },
      { 'Sec-Fetch-Site': 'cross-site' }, { 'Sec-Fetch-Site': 'same-site' }]) {
      json(await call(method, url, headers), 403);
    }
    if (method !== 'GET') json(await call(method, url, { Origin: null }), 403);
  }
  for (const suffix of ['/', '?q=sensitive', '/..', '/../clean', '/%2e%2e', '/%2ftmp', '/.tmp', '/abc',
    `/${entry.id}?raw`, `/${entry.id}/`, `/${entry.id}/extra`, `/${entry.id}.txt`, `/${entry.id.toUpperCase()}`]) {
    json(await call('DELETE', '/history' + suffix), 404);
  }
  for (const method of ['OPTIONS', 'PUT', 'PATCH']) json(await call(method), 405);
  json(await call('POST', path, { 'Content-Type': text }, 'synthetic'), 405);
  json(await call('DELETE', path, { 'Content-Length': 1 }, '1'), 400);
  json(await call('GET', '/history/' + '0'.repeat(32)), 404);
  assert.deepEqual(await list(), [entry]);
});

test('UTF-8 only, bounded fixed and chunked bodies, failed POST preserves previous copy', async t => {
  const { call, save, list, origin } = await serve(t, await fixture(t));
  const entry = await save(Buffer.alloc(4 * MiB, 97));
  assert.equal(entry.bytes, 4 * MiB);
  const post = (body, type = text, headers) => call('POST', '/history', { 'Content-Type': type, ...headers }, body);
  for (const type of ['application/json', 'text/html', 'text/plain', 'text/plain;charset=latin1', 'image/jpeg', 'image/png;name=sensitive']) {
    json(await post('synthetic', type), 415);
  }
  for (const body of ['', Buffer.from([0xed, 0xa0, 0x80]), 'a\0b', Buffer.from([0xe2, 0x80])]) json(await post(body), 400);
  json(await post('synthetic', text, { 'Content-Encoding': 'gzip' }), 400);
  json(await post('synthetic', text, { 'Content-Disposition': 'attachment; filename=sensitive' }), 400);
  json(await post('synthetic', [text, image]), 400);
  json(await post('synthetic', text, { 'Content-Range': 'bytes 0-8/100' }), 400);
  // An oversized declaration is rejected before upload. Chunked bodies have
  // no such hint, so send the entire limit and then one additional byte.
  json(await post('', text, { 'Content-Length': 4 * MiB + 1 }), 413);
  json(await post([Buffer.alloc(4 * MiB, 97), 'x']), 413);
  json(await post('', image, { 'Content-Length': 50 * MiB + 1 }), 413);
  const response = await fetch(origin + '/history', {
    method: 'POST', headers: { 'X-CleanShare': '1', Origin: origin },
    body: new Blob([Buffer.alloc(4 * MiB + 1, 97)], { type: text }),
  });
  assert.equal(response.status, 413);
  assert.match((await response.json()).error, /超出/);
  assert.deepEqual(await list(), [entry]);
});

test('RGB and opaque RGBA PNGs survive all five scanline filters, including left and top edges', async t => {
  const { save, call } = await serve(t, await fixture(t));
  const rgb = png({ color: 2, rows: [0, 10, 20, 30] });
  assert.equal((await save(rgb, image)).kind, 'image');
  for (const [filter, alpha] of [[0, [255, 255, 255, 255]], [1, [255, 0, 255, 0]], [2, [255, 255, 0, 0]],
    [3, [255, 128, 128, 0]], [4, [255, 0, 0, 0]]]) {
    const rows = [filter, 0, 0, 0, alpha[0], 0, 0, 0, alpha[1], filter, 0, 0, 0, alpha[2], 0, 0, 0, alpha[3]];
    const body = png({ width: 2, height: 2, rows });
    const { id } = await save(body, image);
    assert.deepEqual((await call('GET', '/history/' + id)).body, body);
    rows[17] ^= 1;
    json(await call('POST', '/history', { 'Content-Type': image }, png({ width: 2, height: 2, rows })), 400);
  }
});

test('rejects metadata, animation, transparency, bad PNG structure and compressed data', async t => {
  const { call, list } = await serve(t, await fixture(t));
  const corrupt = png();
  corrupt[29] ^= 1;
  const stream = deflateSync(Buffer.from([0, 10, 20, 30, 255]));
  const srgb = chunk('sRGB', Buffer.of(0));
  const invalid = [Buffer.from('synthetic'), png().subarray(0, -1), corrupt, Buffer.concat([png(), png()]),
    png({ width: 0 }), png({ height: 8193 }), png({ width: 4000, height: 3001 }), png({ color: 3 }),
    png({ depth: 16 }), png({ interlace: 1 }), png({ rows: [0, 0, 0, 0, 254] }), png({ rows: [5, 0, 0, 0, 255] }),
    png({ rows: [0] }), png({ rows: Buffer.alloc(10000) }), png({ compressed: Buffer.from('bad') }),
    png({ compressed: Buffer.concat([stream, stream]) }), png({ before: [srgb, srgb] }), png({ after: [srgb] })];
  for (const extra of ['IHDR', 'tEXt', 'iTXt', 'eXIf', 'iCCP', 'acTL', 'fcTL', 'fdAT', 'tRNS', 'IEND']) {
    invalid.push(png({ before: [chunk(extra, Buffer.from('sensitive'))] }));
  }
  for (const body of invalid) json(await call('POST', '/history', { 'Content-Type': image }, body), 400);
  assert.deepEqual(await list(), []);
});

test('serialized saves retain the newest 30 and a failed 31st save cannot displace them', async t => {
  const dir = await fixture(t);
  const { save, list, call, dispose } = await serve(t, dir);
  const oldest = await save('first');
  const concurrent = await Promise.all(Array.from({ length: 29 }, (_, i) => save(`copy ${i}`)));
  const thirty = [...concurrent, oldest].sort((a, b) => b.at.localeCompare(a.at));
  assert.deepEqual(await list(), thirty);
  const root = join(dir, 'cleanshare-history-v1');
  const path = join(root, (await readdir(root)).find(name => name.includes(oldest.id)));
  await writeFile(path, 'wrong');
  json(await call('POST', '/history', { 'Content-Type': text }, 'failed'), 503);
  assert.equal((await readdir(root)).length, 30);
  assert.equal(await readFile(path, 'utf8'), 'wrong');
  await writeFile(path, 'first');
  assert.deepEqual(await list(), thirty);
  const previous = join(dir, 'previous');
  await copyFile(path, previous);
  const newest = await save('last');
  const retained = [newest, ...thirty.slice(0, 29)];
  assert.deepEqual(await list(), retained);
  json(await call('GET', '/history/' + oldest.id), 404);
  assert.equal((await readdir(root)).length, 30);
  await dispose();
  // Simulate a stop between committing the new file and unlinking the old one.
  await rename(previous, path);
  const restarted = await serve(t, dir);
  assert.deepEqual(await restarted.list(), retained);
  assert.equal((await readdir(root)).length, 30);
});

test('a restart discards interrupted writes and preserves unrelated temporary files', async t => {
  const dir = await fixture(t);
  const original = await serve(t, dir);
  const entry = await original.save('committed');
  await original.dispose();
  const root = join(dir, 'cleanshare-history-v1');
  const id = '1'.repeat(32);
  const stamp = createHash('sha256').update(`CleanShare staging v1 ${id}`).digest('hex');
  const temporary = join(root, `.cs-${id}-${stamp}.tmp`);
  const unrelated = join(root, `.cs-${id}-${'0'.repeat(64)}.tmp`);
  await writeFile(temporary, 'partial', { mode: 0o600 });
  await writeFile(unrelated, 'unrelated', { mode: 0o600 });
  const restarted = await serve(t, dir);
  assert.deepEqual(await restarted.list(), [entry]);
  await assert.rejects(lstat(temporary), { code: 'ENOENT' });
  await restarted.remove();
  assert.equal(await readFile(unrelated, 'utf8'), 'unrelated');
});

test('the 256 MiB limit can evict several old copies even below 30 entries', async t => {
  const dir = await fixture(t);
  const { save, list } = await serve(t, dir);
  await save('old one');
  await save('old two');
  // 36 MB of valid, uncompressed synthetic RGB rows per copy.
  const compressed = deflateSync(Buffer.alloc((1 + 4000 * 3) * 3000), { level: 0 });
  const body = png({ width: 4000, height: 3000, color: 2, compressed });
  const copies = [];
  for (let i = 0; i < 7; i++) copies.unshift(await save(body, image));
  assert.equal((await list()).length, 9);
  copies.unshift(await save(body, image));
  assert.deepEqual(await list(), copies.slice(0, 7));
  assert.equal((await readdir(join(dir, 'cleanshare-history-v1'))).length, 7);
});

test('private modes, unknown files and links cannot redirect access or be swept by clear', async t => {
  const dir = await fixture(t);
  const { call, save, remove } = await serve(t, dir);
  const entry = await save('synthetic');
  const root = join(dir, 'cleanshare-history-v1');
  const [name] = await readdir(root);
  const path = join(root, name);
  if (process.platform !== 'win32') {
    assert.equal((await lstat(root)).mode & 0o777, 0o700);
    assert.equal((await lstat(path)).mode & 0o777, 0o600);
  }
  const outside = join(dir, 'outside.txt');
  const unrelated = join(root, 'unrelated.txt');
  await writeFile(outside, 'sensitive', { mode: 0o600 });
  await writeFile(unrelated, 'private');
  const backup = join(dir, 'saved');
  await rename(path, backup);
  for (const createLink of [symlink, link]) {
    await createLink(outside, path);
    json(await call('GET', '/history/' + entry.id), 503);
    json(await call('DELETE'), 503);
    assert.equal(await readFile(outside, 'utf8'), 'sensitive');
    await unlink(path);
  }
  await rename(backup, path);
  await remove();
  assert.equal(await readFile(unrelated, 'utf8'), 'private');
  await rename(root, backup);
  await symlink(backup, root, 'dir');
  json(await call('POST', '/history', { 'Content-Type': text }, 'synthetic'), 503);
  assert.deepEqual(await readdir(backup), ['unrelated.txt']);
  const linked = await serve(t, root);
  json(await linked.call('GET'), 503);
  assert.deepEqual(await readdir(backup), ['unrelated.txt']);
});
