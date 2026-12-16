import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { AppError } from './http-utils.mjs';

function busy() {
  return new AppError('MUTATION_BUSY', 'A conflicting operation is already in progress', { status: 409 });
}

// One instance per running market. Only disk operations enter read/write.
// Remote transfers have a separate lane so they cannot block local management.
export function createCoordination() {
  const instance = randomUUID();
  let source = randomUUID();
  let controller = new AbortController();
  let preparing = false;
  let writer = null;
  const readers = new Set();
  const changes = new Map();

  async function prepare(task) {
    if (preparing) throw busy();
    preparing = true;
    try {
      return await task();
    } finally {
      preparing = false;
    }
  }

  async function read(task) {
    while (writer) await writer.promise;
    const done = Promise.withResolvers();
    readers.add(done.promise);
    try {
      return await task();
    } finally {
      readers.delete(done.promise);
      done.resolve();
    }
  }

  async function write(task) {
    if (writer) throw busy();
    writer = Promise.withResolvers();
    try {
      // Reserve this turn before waiting for active scans to finish. New
      // readers can never observe the gaps between the two directory renames.
      if (readers.size) await Promise.all(readers);
      return await task();
    } finally {
      writer.resolve();
      writer = null;
    }
  }

  function targetEpoch(pluginsDir, pluginId) {
    return changes.get(path.resolve(pluginsDir, pluginId)) ?? 0;
  }

  function changed(pluginsDir, pluginId) {
    const key = path.resolve(pluginsDir, pluginId);
    changes.set(key, (changes.get(key) ?? 0) + 1);
  }

  function targetRevision(pluginsDir, pluginId) {
    const target = path.resolve(pluginsDir, pluginId);
    if (!pluginsDir || path.dirname(target) !== path.resolve(pluginsDir) || path.basename(target) !== pluginId) {
      throw new AppError('INVALID_ARGUMENTS', 'Invalid install target', { status: 400 });
    }
    const stat = lstatSync(target, { bigint: true, throwIfNoEntry: false });
    if (!stat) return 'absent';
    const hash = createHash('sha256').update(JSON.stringify([
      instance, target, changes.get(target) ?? 0, String(stat.dev), String(stat.ino), String(stat.birthtimeNs),
    ]));
    // Fingerprinting is not authorization. Mutations separately verify the
    // entire package and its signed marker before modifying a directory.
    if (stat.isDirectory()) {
      const file = path.join(target, '.miniapp-market-owner');
      try {
        const marker = lstatSync(file, { throwIfNoEntry: false });
        if (marker?.isFile() && marker.size === 129) hash.update(readFileSync(file));
      } catch {
        // An unreadable marker cannot pass the installer's ownership check.
        hash.update('unreadable');
      }
    }
    return hash.digest('hex');
  }

  function sourceChanged() {
    return new AppError('SOURCE_CHANGED', 'The download source changed. Refresh the catalog.', { status: 409 });
  }

  function assertSource(expected) {
    if (expected !== source) throw sourceChanged();
  }

  return {
    read, write, prepare, changed, targetEpoch, targetRevision, assertSource,
    sourceRevision: () => source,
    sourceSignal: () => controller.signal,
    invalidateSource() {
      const previous = controller;
      source = randomUUID();
      controller = new AbortController();
      previous.abort(sourceChanged());
      return source;
    },
  };
}
