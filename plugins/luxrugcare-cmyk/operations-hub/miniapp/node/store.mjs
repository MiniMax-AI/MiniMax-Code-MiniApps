// Durable JSON store for the Operations Hub. Writes are serialized and atomic
// (temporary file in the same directory, then rename over the target).

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const COLLECTIONS = [
  'customers',
  'messages',
  'bookings',
  'quotes',
  'invoices',
  'ledger',
  'inventory',
  'followups',
  'activity',
];

export function emptyState() {
  const state = { version: 1, revision: 0, counters: {}, activity: [] };
  for (const name of COLLECTIONS) state[name] = [];
  return state;
}

function normalize(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('data file root is not an object');
  }
  const next = emptyState();
  next.version = typeof parsed.version === 'number' ? parsed.version : 1;
  next.revision = Number.isFinite(parsed.revision) ? parsed.revision : 0;
  next.counters = parsed.counters && typeof parsed.counters === 'object' && !Array.isArray(parsed.counters)
    ? { ...parsed.counters }
    : {};
  for (const name of COLLECTIONS) {
    if (parsed[name] === undefined) continue;
    if (!Array.isArray(parsed[name])) throw new Error('data collection is not a list');
    next[name] = parsed[name];
  }
  return next;
}

/**
 * @param {string} dataDir Host-owned runtime data directory.
 */
export function createStore(dataDir) {
  const file = join(dataDir, 'ops-data.json');
  let state = emptyState();
  let loadError = null;
  let chain = Promise.resolve();

  try {
    mkdirSync(dataDir, { recursive: true });
    if (existsSync(file)) {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      state = normalize(parsed);
    }
  } catch (error) {
    // Keep the file untouched and surface the failure instead of resetting it.
    loadError = error instanceof Error ? error : new Error('data file could not be read');
  }

  async function atomicWrite(text) {
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    try {
      await writeFile(tmp, text, 'utf8');
      await rename(tmp, file);
    } catch (error) {
      await rm(tmp, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  return {
    file,
    get state() {
      return state;
    },
    get loadError() {
      return loadError;
    },
    /** Persist the current in-memory state. Resolves once this snapshot is on disk. */
    save() {
      const text = JSON.stringify(state);
      const run = chain.then(() => atomicWrite(text), () => atomicWrite(text));
      chain = run.catch(() => undefined);
      return run;
    },
  };
}
