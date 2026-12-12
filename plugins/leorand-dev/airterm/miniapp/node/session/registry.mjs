// @ts-check
/**
 * Session registry: one entry per open tab.
 *
 * A session owns its transport (today: a guacd connection; later: an ssh2
 * channel) plus its status, so tabs stay independent and can be closed one by
 * one. Connection status is runtime only and never persisted.
 */

import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

const SCHEMA_VERSION = 1;
const MAX_CONCURRENT = 8;

/** @typedef {'idle'|'connecting'|'connected'|'failed'|'closed'} SessionStatus */

/**
 * @param {{ dataDir: string, maxConcurrent?: number }} options
 */
export function createRegistry({ dataDir, maxConcurrent = MAX_CONCURRENT }) {
  const file = join(dataDir, 'sessions.json');
  /** @type {Map<string, any>} */
  const sessions = new Map();
  /** @type {Set<(event: any) => void>} */
  const listeners = new Set();
  let chain = Promise.resolve();

  function emit(event) {
    for (const listener of listeners) {
      try {
        listener(event);
      } catch {
        // A broken subscriber must not break the others.
      }
    }
  }

  /** Persist only the tab structure, never runtime state. */
  async function persist() {
    const rows = [...sessions.values()]
      .filter((session) => session.status !== 'closed')
      .map((session) => ({
        id: session.id,
        hostId: session.hostId,
        type: session.type,
        label: session.label,
        openedAt: session.openedAt,
      }));
    const run = chain.then(async () => {
      await mkdir(dataDir, { recursive: true });
      const temp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
      await writeFile(temp, JSON.stringify({ schemaVersion: SCHEMA_VERSION, sessions: rows }, null, 2), 'utf8');
      await rename(temp, file);
    }, async () => undefined);
    chain = run.then(() => undefined, () => undefined);
    return run;
  }

  return {
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    async create({ hostId, type, label, hostSnapshot }) {
      const active = [...sessions.values()].filter((session) => session.status !== 'closed');
      if (active.length >= maxConcurrent) {
        const error = new Error('已达到并发会话上限（' + maxConcurrent + '）');
        /** @type {any} */ (error).code = 'SESSION_LIMIT';
        throw error;
      }
      const session = {
        id: 's_' + randomBytes(8).toString('hex'),
        hostId,
        type,
        label: label || hostSnapshot?.name || 'session',
        hostSnapshot,
        status: /** @type {SessionStatus} */ ('connecting'),
        error: null,
        openedAt: Date.now(),
        connectedAt: null,
        transport: null,
        stats: {},
        buffers: [],
      };
      sessions.set(session.id, session);
      await persist();
      emit({ kind: 'created', session: publicView(session) });
      return session;
    },

    get(id) {
      return sessions.get(id) ?? null;
    },

    list() {
      return [...sessions.values()]
        .filter((session) => session.status !== 'closed')
        .map(publicView)
        .sort((a, b) => a.openedAt - b.openedAt);
    },

    setStatus(id, status, extra = {}) {
      const session = sessions.get(id);
      if (!session) return null;
      session.status = status;
      if (status === 'connected') session.connectedAt = Date.now();
      if (status === 'failed') session.error = extra.error ?? null;
      if (extra.stats) session.stats = { ...session.stats, ...extra.stats };
      emit({ kind: 'status', session: publicView(session) });
      return session;
    },

    attachTransport(id, transport) {
      const session = sessions.get(id);
      if (!session) return null;
      session.transport = transport;
      return session;
    },

    async rename(id, label) {
      const session = sessions.get(id);
      if (!session) return null;
      session.label = String(label).slice(0, 64) || session.label;
      await persist();
      emit({ kind: 'renamed', session: publicView(session) });
      return publicView(session);
    },

    /** Close one session: tear down only that transport. */
    async close(id) {
      const session = sessions.get(id);
      if (!session) return false;
      const transport = session.transport;
      session.transport = null;
      session.status = 'closed';
      try {
        transport?.close?.();
      } catch {
        // Closing a dead transport is not an error.
      }
      sessions.delete(id);
      await persist();
      emit({ kind: 'closed', session: publicView(session) });
      return true;
    },

    async closeAll() {
      const ids = [...sessions.keys()];
      await Promise.all(ids.map((id) => this.close(id)));
      return ids.length;
    },

    /** Wipe the persisted tab structure (the user chose to discard it). */
    async clearPersisted() {
      const run = chain.then(async () => {
        await mkdir(dataDir, { recursive: true });
        const temp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
        await writeFile(temp, JSON.stringify({ schemaVersion: SCHEMA_VERSION, sessions: [] }, null, 2), 'utf8');
        await rename(temp, file);
      }, async () => undefined);
      chain = run.then(() => undefined, () => undefined);
      await run;
      return true;
    },

    /** Tab structure restored after a reload; connections are re-established by the page. */
    async restore() {
      try {
        const raw = await readFile(file, 'utf8');
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed?.sessions) ? parsed.sessions : [];
      } catch {
        return [];
      }
    },
  };

  /** @param {any} session */
  function publicView(session) {
    return {
      id: session.id,
      hostId: session.hostId,
      type: session.type,
      label: session.label,
      status: session.status,
      error: session.error,
      openedAt: session.openedAt,
      connectedAt: session.connectedAt,
      stats: session.stats,
    };
  }
}

export { MAX_CONCURRENT };
