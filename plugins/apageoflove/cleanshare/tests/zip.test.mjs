import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crc32 } from 'node:zlib';
import { makeZip, outputName } from '../miniapp/client/zip.js';

// Walk from the end record through the central directory, then extract each
// Store payload using its local header. CRC is checked independently by Node.
async function unpack(zip) {
  assert.equal(zip.type, 'application/zip');
  const bytes = Buffer.from(await zip.arrayBuffer());
  const u16 = offset => bytes.readUInt16LE(offset);
  const u32 = offset => bytes.readUInt32LE(offset);
  const end = bytes.length - 22;
  assert.equal(u32(end), 0x06054b50);
  assert.equal(u32(end + 4), 0);
  assert.equal(u16(end + 20), 0);
  const count = u16(end + 10);
  assert.equal(u16(end + 8), count);
  const start = u32(end + 16);
  assert.equal(start + u32(end + 12), end);
  const entries = new Map();
  let central = start;
  let next = 0;
  for (let i = 0; i < count; i++) {
    assert.equal(u32(central), 0x02014b50);
    const local = u32(central + 42);
    assert.equal(local, next);
    assert.equal(u32(local), 0x04034b50);
    assert.equal(u16(local + 6), 0x800);
    assert.equal(u16(local + 8), 0);
    assert.equal(u16(local + 10), 0);
    assert.equal(u16(local + 12), 0x21);
    assert.deepEqual(bytes.subarray(central + 6, central + 32), bytes.subarray(local + 4, local + 30));
    const size = u32(local + 18);
    assert.equal(u32(local + 22), size);
    const length = u16(local + 26);
    assert.equal(u16(local + 28), 0);
    assert.equal(u16(central + 32), 0);
    const name = bytes.toString('utf8', central + 46, central + 46 + length);
    assert.equal(bytes.toString('utf8', local + 30, local + 30 + length), name);
    const payload = local + 30 + length;
    next = payload + size;
    const data = bytes.subarray(payload, next);
    assert.equal(u32(local + 14), crc32(data));
    entries.set(name, data);
    central += 46 + length;
  }
  assert.equal(next, start);
  assert.equal(central, end);
  assert.equal(entries.size, count);
  return entries;
}

test('anonymous names validate the entire id and kind before formatting', () => {
  assert.equal(outputName(1, 'text'), 'clean-01.txt');
  assert.equal(outputName(2, 'image'), 'clean-02.png');
  assert.equal(outputName(104, 'text'), 'clean-104.txt');
  for (const id of [0, -1, 1.5, NaN, Infinity, 2 ** 53, '1', '../1']) {
    assert.throws(() => outputName(id, 'text'), /编号/);
  }
  assert.throws(() => outputName(1, '../log'), /类型/);
});

test('mixed archive unpacks UTF-8, binary and empty files without source names or metadata', async () => {
  const text = '合成数据 🧪\r\n'.repeat(20000);
  const binary = Uint8Array.of(137, 80, 78, 71, 0, 128, 255);
  const file = new File([text], 'private-source.log', { type: 'text/plain', lastModified: 12345 });
  const zip = await makeZip([
    { id: 1, kind: 'text', blob: file, name: 'ignored.log' },
    { id: 12, kind: 'image', blob: new Blob([binary]) },
    { id: 103, kind: 'text', blob: new Blob() },
  ]);
  const entries = await unpack(zip);
  assert.deepEqual([...entries.keys()], ['clean-01.txt', 'clean-12.png', 'clean-103.txt']);
  assert.equal(new TextDecoder('utf-8', { fatal: true }).decode(entries.get('clean-01.txt')), text);
  assert.deepEqual(entries.get('clean-12.png'), Buffer.from(binary));
  assert.equal(entries.get('clean-103.txt').length, 0);
  assert.equal(await file.text(), text);
  assert.doesNotMatch(await zip.text(), /private-source|ignored\.log|text\/plain/);
});

test('snapshot excludes changes to the input list during asynchronous CRC calculation', async () => {
  const files = [1, 2].map(id => ({ id, kind: 'text', blob: new Blob([String(id)]) }));
  const pending = makeZip(files);
  files[1].id = 5;
  files[1].blob = new Blob(['edited']);
  files.push({ id: 3, kind: 'image', blob: new Blob(['new']) });
  const entries = await unpack(await pending);
  assert.deepEqual([...entries.keys()], ['clean-01.txt', 'clean-02.txt']);
  assert.equal(entries.get('clean-02.txt').toString(), '2');
});

test('rejects name conflicts, invalid blobs and oversized batches before reading entries', async () => {
  const file = { id: 4, kind: 'text', blob: new Blob(['x']) };
  const files = Array.from({ length: 20 }, (_, i) => ({ ...file, id: i + 1 }));
  assert.equal((await unpack(await makeZip(files))).size, 20);
  await assert.rejects(makeZip([]), /20/);
  await assert.rejects(makeZip([...files, file]), /20/);
  await assert.rejects(makeZip([file, { ...file }]), /重复/);
  await assert.rejects(makeZip([{ ...file, blob: 'synthetic' }]), /无效/);
  await assert.rejects(makeZip([null]), /无效/);
  const tooLarge = new Blob();
  Object.defineProperty(tooLarge, 'size', { value: 161 * 1024 * 1024 });
  await assert.rejects(makeZip([{ ...file, blob: tooLarge }]), /过大/);
});
