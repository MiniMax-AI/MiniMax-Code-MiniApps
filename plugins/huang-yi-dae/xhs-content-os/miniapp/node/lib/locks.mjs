import { resolve } from 'node:path';

const scopedQueues = new Map();

export async function withScopedLock(scopeKey, operation) {
  const previous = scopedQueues.get(scopeKey) || Promise.resolve();
  const current = previous.catch(() => {}).then(operation);
  scopedQueues.set(scopeKey, current);
  try {
    return await current;
  } finally {
    if (scopedQueues.get(scopeKey) === current) scopedQueues.delete(scopeKey);
  }
}

export function itemLockKey(projectRoot, itemId) {
  return resolve(projectRoot, itemId);
}
