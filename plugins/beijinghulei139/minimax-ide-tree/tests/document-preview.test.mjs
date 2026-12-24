import assert from 'node:assert/strict';
import test from 'node:test';
import { crc32, deflateRawSync } from 'node:zlib';

import { parseDocx } from '../miniapp/node/document-preview.mjs';

/**
 * 修改备注：2026-12-24，Mavis，
 * 构造最小可用的 ZIP（stored 或 deflate 条目），用于测试 DOCX 解析的 EOCD 扫描。
 * @param {{ name: string, data: Buffer, method?: number }[]} entries 条目列表
 * @returns {Buffer} ZIP 字节
 */
function buildZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, 'utf8');
    const method = entry.method === undefined ? 8 : entry.method;
    const payload = method === 8 ? deflateRawSync(entry.data) : entry.data;
    const checksum = crc32(entry.data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    chunks.push(local, nameBytes, payload);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(checksum, 16);
    cd.writeUInt32LE(payload.length, 20);
    cd.writeUInt32LE(entry.data.length, 24);
    cd.writeUInt16LE(nameBytes.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBytes);

    offset += 30 + nameBytes.length + payload.length;
  }
  const centralBuffer = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuffer, eocd]);
}

function documentXml(paragraphText) {
  return Buffer.from(
    `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${paragraphText}</w:t></w:r></w:p></w:body></w:document>`,
    'utf8',
  );
}

test('parses a small DOCX document', () => {
  const buffer = buildZip([{ name: 'word/document.xml', data: documentXml('你好，世界') }]);
  assert.equal(parseDocx(buffer), '<p>你好，世界</p>');
});

/* 修改备注：2026-12-24，Mavis，回归测试：大于 64KB 的合法 DOCX 必须能解析（EOCD 需从文件尾部向前扫描） */
test('parses a valid DOCX larger than 64 KB', () => {
  const padding = Buffer.alloc(80 * 1024, 0x41);
  const buffer = buildZip([
    { name: 'word/media/padding.bin', data: padding, method: 0 },
    { name: 'word/document.xml', data: documentXml('大文件正文') },
  ]);
  assert.ok(buffer.length > 64 * 1024 + 22);
  assert.equal(parseDocx(buffer), '<p>大文件正文</p>');
});

test('rejects a DOCX whose document.xml exceeds the inflate output limit', () => {
  const huge = `<w:document><w:body><w:p><w:t>${'A'.repeat(33 * 1024 * 1024)}</w:t></w:p></w:body></w:document>`;
  const buffer = buildZip([{ name: 'word/document.xml', data: Buffer.from(huge, 'utf8') }]);
  assert.throws(
    () => parseDocx(buffer),
    (error) => error && error.code === 'invalid_docx',
  );
});

test('rejects non-DOCX and truncated buffers as invalid_docx', () => {
  assert.throws(
    () => parseDocx(Buffer.from('not a zip file')),
    (error) => error && error.code === 'invalid_docx',
  );
  const valid = buildZip([{ name: 'word/document.xml', data: documentXml('ok') }]);
  assert.throws(
    () => parseDocx(valid.subarray(0, 10)),
    (error) => error && error.code === 'invalid_docx',
  );
});
