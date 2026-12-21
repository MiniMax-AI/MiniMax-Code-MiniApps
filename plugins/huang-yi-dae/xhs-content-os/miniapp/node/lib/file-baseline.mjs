import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';

const HASH_PREFIX = 'sha256:';

export class DraftConflictError extends Error {
  constructor(conflict) {
    super('draft_conflict');
    this.name = 'DraftConflictError';
    this.code = 'draft_conflict';
    this.conflict = conflict;
  }
}

export function hashContent(content) {
  const buffer = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
  return HASH_PREFIX + createHash('sha256').update(buffer).digest('hex');
}

export function validateBaseHash(value) {
  if (value === null) return null;
  if (typeof value !== 'string' || !new RegExp('^sha256:[0-9a-f]{64}$').test(value)) {
    throw new Error('invalid_base_hash');
  }
  return value;
}

export async function readFileBaseline(filePath) {
  let info;
  try {
    info = await stat(filePath);
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      return { exists: false, hash: null, size: 0, mtimeMs: 0 };
    }
    throw error;
  }
  const bytes = await readFile(filePath);
  return {
    exists: true,
    hash: hashContent(bytes),
    size: info.size,
    mtimeMs: Math.round(info.mtimeMs),
  };
}

export async function readTextWithBaseline(filePath) {
  let bytes;
  let info;
  try {
    info = await stat(filePath);
    bytes = await readFile(filePath);
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      return {
        content: null,
        baseline: { exists: false, hash: null, size: 0, mtimeMs: 0 },
      };
    }
    throw error;
  }
  return {
    content: bytes.toString('utf8'),
    baseline: {
      exists: true,
      hash: hashContent(bytes),
      size: info.size,
      mtimeMs: Math.round(info.mtimeMs),
    },
  };
}

// 调用方必须已经在对应的条目/文件作用域锁内调用本函数。
// 只做“读取当前磁盘状态并与客户端基线比较”，不承担写入。
export async function assertFileBaseline(filePath, expectedHash, context = {}) {
  const baseHash = validateBaseHash(expectedHash);
  const current = await readTextWithBaseline(filePath);
  if (current.baseline.hash === baseHash) return current;

  throw new DraftConflictError({
    target: context.target || filePath,
    baselineHash: baseHash,
    externalHash: current.baseline.hash,
    baselineContent: typeof context.baselineContent === 'string' ? context.baselineContent : null,
    localContent: typeof context.localContent === 'string' ? context.localContent : '',
    externalContent: current.content,
  });
}
