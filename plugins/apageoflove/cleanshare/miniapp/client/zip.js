const encoder = new TextEncoder();
// Re-encoded PNGs can exceed the compressed input limit. Allow 24 MP of
// RGBA plus text and encoding overhead, well within the ZIP32 offsets.
const MAX_BYTES = 160 * 1024 * 1024;
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) {
    value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  }
  return value;
});

export function outputName(id, kind) {
  if (!Number.isSafeInteger(id) || id < 1 || (kind !== 'text' && kind !== 'image')) {
    throw new Error('导出编号或类型无效');
  }
  return `clean-${String(id).padStart(2, '0')}.${kind === 'text' ? 'txt' : 'png'}`;
}

async function crc32(blob) {
  let crc = 0xffffffff;
  const chunkSize = 256 * 1024;
  for (let offset = 0; offset < blob.size; offset += chunkSize) {
    const bytes = new Uint8Array(await blob.slice(offset, offset + chunkSize).arrayBuffer());
    for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function header(name, size, checksum, localOffset) {
  const central = localOffset !== undefined;
  const base = central ? 46 : 30;
  const bytes = new Uint8Array(base + name.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, central ? 0x02014b50 : 0x04034b50, true);
  if (central) {
    view.setUint16(4, 20, true); // version made by
    view.setUint32(42, localOffset, true);
  }
  const shift = central ? 2 : 0;
  view.setUint16(4 + shift, 20, true);
  view.setUint16(6 + shift, 0x0800, true); // UTF-8, Store, no data descriptor
  view.setUint16(12 + shift, 0x0021, true); // DOS epoch, no source timestamps
  view.setUint32(14 + shift, checksum, true);
  view.setUint32(18 + shift, size, true);
  view.setUint32(22 + shift, size, true);
  view.setUint16(26 + shift, name.length, true);
  bytes.set(name, base);
  return bytes;
}

export async function makeZip(files) {
  if (!Array.isArray(files) || files.length < 1 || files.length > 20) {
    throw new Error('请选择 1 至 20 项已确认的结果');
  }
  // Capture every output before the first await. Later UI edits cannot change
  // which Blobs or anonymous names are included in this archive.
  const names = new Set();
  const entries = [];
  let total = 0;
  for (const file of files) {
    const name = outputName(file?.id, file?.kind);
    const blob = file.blob;
    if (names.has(name)) throw new Error('导出文件名重复');
    if (!(blob instanceof Blob)) throw new Error('导出内容无效');
    total += blob.size;
    if (total > MAX_BYTES) throw new Error('导出内容过大，请分批下载');
    names.add(name);
    entries.push({ name: encoder.encode(name), blob });
  }

  const parts = [];
  const directory = [];
  let offset = 0;
  let directorySize = 0;
  for (const { name, blob } of entries) {
    let checksum;
    try {
      checksum = await crc32(blob);
    } catch {
      throw new Error('读取导出内容失败');
    }
    const local = header(name, blob.size, checksum);
    const central = header(name, blob.size, checksum, offset);
    parts.push(local, blob);
    directory.push(central);
    offset += local.length + blob.size;
    directorySize += central.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, directorySize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...directory, end], { type: 'application/zip' });
}
