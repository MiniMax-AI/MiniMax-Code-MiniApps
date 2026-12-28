// The undo buffer: reports the user has just deleted, held in memory for a short window so a
// mistaken delete can be taken back. It never writes to disk; restoring is the store's job.

/**
 * @param {object} [options]
 * @param {number} [options.windowMs] how long a deleted report stays restorable
 * @param {number} [options.maxEntries] most reports held at once
 * @param {number} [options.maxChars] most text (in UTF-16 code units) held at once
 * @param {() => number} [options.now]
 * @returns {{ put: Function, has: Function, peek: Function, take: Function, takeMany: Function, size: Function, clear: Function, dispose: Function }}
 */
export function createUndoBuffer({ windowMs = 60_000, maxEntries = 200, maxChars = 67_108_864, now = Date.now } = {}) {
  /** @type {Map<string, { id: string, text: string, favorite: boolean, favoritedAt: string | null, entry?: object, expiresAt: number }>} */
  const records = new Map();
  let chars = 0;
  let timer = null;

  function drop(id) {
    const record = records.get(id);
    if (record === undefined) return;
    chars -= record.text.length;
    records.delete(id);
  }

  function sweep() {
    const moment = now();
    for (const [id, record] of records) {
      if (record.expiresAt <= moment) drop(id);
    }
  }

  function ensureTimer() {
    if (timer !== null) return;
    timer = setInterval(sweep, Math.max(1, Math.min(windowMs, 5_000)));
    if (typeof timer.unref === 'function') timer.unref();
  }

  function evict() {
    while (records.size > maxEntries || chars > maxChars) {
      const oldest = records.keys().next();
      if (oldest.done) break;
      drop(oldest.value);
    }
  }

  function has(id) {
    const record = records.get(id);
    if (record === undefined) return false;
    if (record.expiresAt <= now()) {
      drop(id);
      return false;
    }
    return true;
  }

  // Validate the whole batch against one clock reading. The optional synchronous commit can
  // reject a conflict before anything leaves the buffer, without changing the original deadline.
  function takeMany(ids, commit) {
    const moment = now();
    const batch = [];
    for (const id of new Set(ids)) {
      const record = records.get(id);
      if (!record || record.expiresAt <= moment) return null;
      const { expiresAt, ...held } = record;
      batch.push(held);
    }
    commit?.(batch);
    for (const { id } of batch) drop(id);
    return batch;
  }

  function take(id) {
    return takeMany([id])?.[0];
  }

  return {
    /**
     * Holds a deleted report. Putting the same id again replaces the earlier record.
     *
     * @param {string} id
     * @param {{ text: string, favorite?: boolean, favoritedAt?: string | null, entry?: object }} value
     */
    put(id, { text, favorite = false, favoritedAt = null, entry }) {
      drop(id);
      const value = typeof text === 'string' ? text : '';
      const record = {
        id,
        text: value,
        favorite: favorite === true,
        favoritedAt: typeof favoritedAt === 'string' ? favoritedAt : null,
        expiresAt: now() + windowMs,
      };
      if (entry) record.entry = { ...entry, id };
      records.set(id, record);
      chars += value.length;
      evict();
      ensureTimer();
    },

    has,

    /**
     * Looks at a held report without removing it.
     *
     * @param {string} id
     * @returns {{ id: string, text: string, favorite: boolean, favoritedAt: string | null } | undefined}
     */
    peek(id) {
      if (!has(id)) return undefined;
      const record = records.get(id);
      return { id: record.id, text: record.text, favorite: record.favorite, favoritedAt: record.favoritedAt };
    },

    take,
    takeMany,

    /** How many reports are restorable right now. */
    size() {
      sweep();
      return records.size;
    },

    /** Forgets every held report without stopping the timer. */
    clear() {
      records.clear();
      chars = 0;
    },

    /** Forgets every held report and stops the timer. */
    dispose() {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
      records.clear();
      chars = 0;
    },
  };
}
