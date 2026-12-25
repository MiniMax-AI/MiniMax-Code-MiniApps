import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

export const MAX_SOURCE_BYTES = 1024 * 1024;

export function isSourceRelativePath(rel) {
  return typeof rel === 'string' && !isAbsolute(rel) && !rel.includes('\\') &&
    rel.split('/').every((part) => part && part !== '.' && part !== '..');
}

export function explicitSourceEndpoint(value) {
  const file = value?.file;
  const line = value?.line;
  if (!isSourceRelativePath(file) || /[\x00-\x1f\x7f]|^[a-z]:/i.test(file) ||
      !Number.isSafeInteger(line) || line < 1) return null;
  return { file, line };
}

export async function readBoundedSource(root, rel) {
  if (!isSourceRelativePath(rel)) throw new Error('invalid_source_path');
  const target = join(await realpath(root), rel);
  if (await realpath(target) !== target) throw new Error('invalid_source_path');
  const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.size > BigInt(MAX_SOURCE_BYTES)) throw new Error('invalid_source_file');
    const bytes = Buffer.alloc(Number(before.size) + 1);
    let size = 0;
    while (size < bytes.length) {
      const { bytesRead } = await handle.read(bytes, size, bytes.length - size, size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    if (BigInt(size) !== before.size || after.size !== before.size || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs) {
      throw new Error('source_modified_during_read');
    }
    return bytes.subarray(0, size);
  } finally {
    await handle.close();
  }
}
