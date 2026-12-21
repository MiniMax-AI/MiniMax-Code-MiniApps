import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { readJsonFile, writeTextAtomic } from '../lib/atomic-write.mjs';
import { ITEM_ID_RE } from '../lib/ids.mjs';
import { itemLockKey, withScopedLock } from '../lib/locks.mjs';
import { xhsOsPaths } from '../lib/xhs-os-store.mjs';
import { findItem } from './items.mjs';

function compositionPath(workspaceRoot) {
  return join(xhsOsPaths(workspaceRoot).root, 'composition.json');
}

export async function readComposition(workspaceRoot) {
  const data = await readJsonFile(compositionPath(workspaceRoot), null);
  if (!data || typeof data !== 'object') return { ideaIds: [], intent: '', format: 'article', revision: 0 };
  return {
    ideaIds: Array.isArray(data.ideaIds) ? data.ideaIds.filter((id) => ITEM_ID_RE.test(id)) : [],
    intent: typeof data.intent === 'string' ? data.intent : '',
    format: data.format === 'video' ? 'video' : 'article',
    revision: Number.isInteger(data.revision) && data.revision >= 0 ? data.revision : 0,
  };
}

export async function saveComposition(workspaceRoot, itemRoot, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid_composition');
  if (!Array.isArray(input.ideaIds)) throw new Error('invalid_composition');
  const ideaIds = [];
  for (const id of input.ideaIds) {
    if (typeof id !== 'string' || !ITEM_ID_RE.test(id)) throw new Error('invalid_composition');
    if (ideaIds.includes(id)) throw new Error('invalid_composition');
    let item;
    try { item = await findItem(itemRoot, id); } catch { throw new Error('invalid_composition'); }
    if (item.kind !== 'idea') throw new Error('invalid_composition');
    ideaIds.push(id);
  }
  const intent = typeof input.intent === 'string' ? input.intent.trim() : '';
  if (intent.length > 2000) throw new Error('invalid_composition');
  const format = input.format === undefined ? 'article' : input.format;
  if (!['article', 'video'].includes(format)) throw new Error('invalid_composition');
  const expectedRevision = input.expectedRevision;
  if (expectedRevision !== undefined && (!Number.isInteger(expectedRevision) || expectedRevision < 0)) throw new Error('invalid_composition');

  return withScopedLock(itemLockKey(workspaceRoot, '__composition__'), async () => {
    const current = await readComposition(workspaceRoot);
    if (expectedRevision !== undefined && expectedRevision !== current.revision) throw new Error('composition_conflict');
    const next = { ideaIds, intent, format, revision: current.revision + 1 };
    await mkdir(dirname(compositionPath(workspaceRoot)), { recursive: true });
    await writeTextAtomic(compositionPath(workspaceRoot), JSON.stringify(next, null, 2) + '\n');
    return next;
  });
}
