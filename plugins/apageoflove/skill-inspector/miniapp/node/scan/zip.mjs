// A small ZIP reader: the central directory, stored entries and deflate entries. Everything else
// is skipped and recorded instead of guessed at.

import zlib from 'node:zlib';

const END_OF_CENTRAL_DIR = 0x06054b50;
const CENTRAL_DIR_ENTRY = 0x02014b50;
const LOCAL_FILE_HEADER = 0x04034b50;
const ZIP64_LOCATOR = 0x07064b50;
const ENCRYPTED_FLAG = 0x0001;
const UNIX_FILE_TYPE_MASK = 0xf000;
const UNIX_SYMLINK_FILE_TYPE = 0xa000;
const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;
const MAX_COMMENT_BYTES = 0xffff;

export class ZipFormatError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = 'ZipFormatError';
    this.code = code;
  }
}

function findEndOfCentralDir(buffer) {
  const minimum = 22;
  if (buffer.length < minimum) return -1;
  const last = buffer.length - minimum;
  const first = Math.max(0, buffer.length - minimum - MAX_COMMENT_BYTES);
  for (let offset = last; offset >= first; offset -= 1) {
    if (buffer.readUInt32LE(offset) !== END_OF_CENTRAL_DIR) continue;
    const commentLength = buffer.readUInt16LE(offset + 20);
    if (offset + minimum + commentLength === buffer.length) return offset;
  }
  return -1;
}

function safeName(raw) {
  if (raw.length === 0) return undefined;
  if (raw.includes('\u0000')) return undefined;
  // Backslashes are separators in archives written on Windows; normalise before judging the path.
  const name = raw.split('\\').join('/');
  if (name.startsWith('/')) return undefined;
  if (/^[A-Za-z]:/.test(name)) return undefined;
  const segments = name.split('/');
  for (const segment of segments) {
    if (segment === '..') return undefined;
  }
  return name;
}

function isSymlinkEntry(versionMadeBy, externalAttributes) {
  const host = (versionMadeBy >>> 8) & 0xff;
  if (host !== 3) return false;
  const mode = (externalAttributes >>> 16) & 0xffff;
  return (mode & UNIX_FILE_TYPE_MASK) === UNIX_SYMLINK_FILE_TYPE;
}

/**
 * Reads every entry of a ZIP archive into memory.
 *
 * @param {object} options
 * @param {Buffer} options.buffer
 * @param {object} options.limits
 * @returns {{ entries: { name: string, data: Buffer }[], skipped: { file: string, reason: string, detail: string }[] }}
 */
export function readZipArchive({ buffer, limits }) {
  const entries = [];
  const skipped = [];
  const end = findEndOfCentralDir(buffer);
  if (end === -1) {
    throw new ZipFormatError('zip-invalid', '这个文件不是 zip：找不到中央目录结束记录。');
  }
  const totalEntries = buffer.readUInt16LE(end + 10);
  const centralDirSize = buffer.readUInt32LE(end + 12);
  const centralDirOffset = buffer.readUInt32LE(end + 16);
  const needsZip64 = totalEntries === 0xffff || centralDirSize === 0xffffffff || centralDirOffset === 0xffffffff;
  const zip64Locator = buffer.length >= 20 ? buffer.readUInt32LE(Math.max(0, end - 20)) : 0;
  if (needsZip64 || zip64Locator === ZIP64_LOCATOR) {
    throw new ZipFormatError('zip-unsupported', '这个 zip 使用 ZIP64 格式，检查器只读取普通 zip。');
  }
  if (centralDirOffset + centralDirSize > end) {
    throw new ZipFormatError('zip-invalid', '这个 zip 的中央目录越界，文件可能不完整。');
  }

  const seen = new Set();
  let inflatedBytes = 0;
  let offset = centralDirOffset;
  for (let index = 0; index < totalEntries; index += 1) {
    if (index >= limits.maxZipEntries) {
      skipped.push({ file: '(zip)', reason: 'zip-limit-entries', detail: `条目数超过上限 ${limits.maxZipEntries}，其余条目没有读取。` });
      break;
    }
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== CENTRAL_DIR_ENTRY) {
      throw new ZipFormatError('zip-invalid', '这个 zip 的中央目录条目读不出来，文件可能不完整。');
    }
    const versionMadeBy = buffer.readUInt16LE(offset + 4);
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const crc = buffer.readUInt32LE(offset + 16);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const externalAttributes = buffer.readUInt32LE(offset + 38);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const nameStart = offset + 46;
    if (nameStart + nameLength > buffer.length) {
      throw new ZipFormatError('zip-invalid', '这个 zip 的条目名越界，文件可能不完整。');
    }
    const rawName = buffer.toString('utf8', nameStart, nameStart + nameLength);
    offset = nameStart + nameLength + extraLength + commentLength;

    const name = safeName(rawName);
    if (name === undefined) {
      skipped.push({ file: rawName, reason: 'zip-entry-path', detail: '条目名含 ..、绝对路径或驱动器号，已跳过。' });
      continue;
    }
    if (name.endsWith('/')) continue;
    if ((flags & ENCRYPTED_FLAG) !== 0) {
      skipped.push({ file: name, reason: 'zip-entry-encrypted', detail: '条目已加密，没有读取。' });
      continue;
    }
    if (isSymlinkEntry(versionMadeBy, externalAttributes)) {
      skipped.push({ file: name, reason: 'zip-entry-symlink', detail: '条目是符号链接，没有跟随。' });
      continue;
    }
    if (method !== METHOD_STORE && method !== METHOD_DEFLATE) {
      skipped.push({ file: name, reason: 'zip-entry-method', detail: `压缩算法 ${method} 不在支持范围内（只支持 store 与 deflate），已跳过。` });
      continue;
    }
    if (seen.has(name)) {
      skipped.push({ file: name, reason: 'zip-entry-duplicate', detail: '同名条目出现多次，只保留第一个。' });
      continue;
    }
    seen.add(name);
    if (uncompressedSize > limits.maxZipEntryBytes) {
      skipped.push({ file: name, reason: 'zip-entry-too-large', detail: `解压后 ${uncompressedSize} 字节，超过单条目上限 ${limits.maxZipEntryBytes}。` });
      continue;
    }
    if (inflatedBytes + uncompressedSize > limits.maxZipTotalBytes) {
      skipped.push({ file: name, reason: 'zip-limit-total', detail: `累计解压量会超过上限 ${limits.maxZipTotalBytes}，其余条目没有读取。` });
      continue;
    }

    const data = readEntryData({ buffer, localOffset, compressedSize, uncompressedSize, method, name, skipped });
    if (data === undefined) continue;
    if (typeof zlib.crc32 === 'function' && crc !== 0 && zlib.crc32(data) !== crc) {
      skipped.push({ file: name, reason: 'zip-entry-crc', detail: '解压后的校验值与中央目录记录不一致，已跳过。' });
      continue;
    }
    inflatedBytes += data.length;
    entries.push({ name, data });
  }

  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { entries, skipped };
}

function readEntryData({ buffer, localOffset, compressedSize, uncompressedSize, method, name, skipped }) {
  if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== LOCAL_FILE_HEADER) {
    skipped.push({ file: name, reason: 'zip-entry-corrupt', detail: '本地文件头读不出来，已跳过。' });
    return undefined;
  }
  const dataStart = localOffset + 30 + buffer.readUInt16LE(localOffset + 26) + buffer.readUInt16LE(localOffset + 28);
  if (dataStart + compressedSize > buffer.length) {
    skipped.push({ file: name, reason: 'zip-entry-corrupt', detail: '条目数据越界，已跳过。' });
    return undefined;
  }
  const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
  if (method === METHOD_STORE) {
    if (compressed.length !== uncompressedSize) {
      skipped.push({ file: name, reason: 'zip-entry-corrupt', detail: 'store 条目的大小与记录不一致，已跳过。' });
      return undefined;
    }
    return compressed;
  }
  try {
    const inflated = zlib.inflateRawSync(compressed, { maxOutputLength: Math.max(1, uncompressedSize + 1) });
    if (inflated.length !== uncompressedSize) {
      skipped.push({ file: name, reason: 'zip-entry-corrupt', detail: 'deflate 条目解压后的大小与记录不一致，已跳过。' });
      return undefined;
    }
    return inflated;
  } catch {
    skipped.push({ file: name, reason: 'zip-entry-inflate-failed', detail: 'deflate 条目解压失败或超出声明的大小，已跳过。' });
    return undefined;
  }
}
