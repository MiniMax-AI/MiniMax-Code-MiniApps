import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { ITEM_ID_RE } from '../lib/ids.mjs';
import { readJsonFile, writeTextAtomic } from '../lib/atomic-write.mjs';

export const DRAFT_KINDS = new Set(['detail', 'workspace', 'video']);
export const DRAFT_MAX_BYTES = 8_000_000;
const draftLocks = new Map();

async function withDraftLock(path, operation) {
  const previous = draftLocks.get(path) || Promise.resolve();
  const run = previous.catch(() => undefined).then(operation);
  draftLocks.set(path, run);
  try {
    return await run;
  } finally {
    if (draftLocks.get(path) === run) draftLocks.delete(path);
  }
}

function normalizeDraftKey(kind, itemId, file = '') {
  if (!DRAFT_KINDS.has(kind)) throw new Error('invalid_draft_kind');
  if (!ITEM_ID_RE.test(itemId)) throw new Error('invalid_draft_item');
  if (file && !/^[a-z0-9-]+\.(?:md|js|json)$/.test(file)) throw new Error('invalid_draft_file');
  return { kind, itemId, file };
}

function draftPath(dataDir, kind, itemId, file = '') {
  const key = normalizeDraftKey(kind, itemId, file);
  return join(dataDir, 'drafts', key.kind, key.itemId, (key.file || 'root') + '.json');
}

export async function readDraft(dataDir, kind, itemId, file = '') {
  const path = draftPath(dataDir, kind, itemId, file);
  const record = await readJsonFile(path, null);
  if (!record || typeof record.value !== 'string') return null;
  return record.value;
}

export async function writeDraft(dataDir, kind, itemId, file, value) {
  const path = draftPath(dataDir, kind, itemId, file);
  if (typeof value !== 'string') throw new Error('invalid_draft_value');
  if (Buffer.byteLength(value, 'utf8') > DRAFT_MAX_BYTES) throw new Error('draft_too_large');
  return withDraftLock(path, async () => {
    await writeTextAtomic(path, JSON.stringify({ value, updatedAt: new Date().toISOString() }) + '\n', { sync: true });
    return { saved: true, bytes: Buffer.byteLength(value, 'utf8') };
  });
}

export async function deleteDraft(dataDir, kind, itemId, file = '') {
  const path = draftPath(dataDir, kind, itemId, file);
  return withDraftLock(path, async () => {
    await unlink(path).catch((error) => {
      if (error?.code !== 'ENOENT') throw error;
    });
    return { saved: true, deleted: true };
  });
}
