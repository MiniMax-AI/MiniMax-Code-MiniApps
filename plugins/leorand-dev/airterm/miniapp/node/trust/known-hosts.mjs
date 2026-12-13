// @ts-check
/**
 * Pinned server identities (trust on first use).
 *
 * One entry per endpoint and protocol:
 *   { kind: 'ssh' | 'rdp', endpoint: 'host:port', algorithm, fingerprint, ... }
 *
 * Keyed by `host:port`, not by host-record id: the trust decision belongs to the
 * machine that answered, so re-adding the same host, renaming it, or exporting
 * and importing the inventory cannot silently reset a pin. A pin survives the
 * inventory entry being deleted, and `forget()` is the only thing that removes
 * it - which is exactly the "I really did reinstall that box" path.
 *
 * The file holds no secrets: a public key fingerprint is public by definition.
 */

import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

const SCHEMA_VERSION = 1;

/**
 * Normalise what identifies a machine: the address as typed (lower-cased, so
 * `Server.LAN` and `server.lan` are one host) plus the port.
 *
 * @param {string} host
 * @param {number} port
 */
export function endpointOf(host, port) {
  return String(host ?? '').trim().toLowerCase() + ':' + Number(port);
}

/** @param {string} kind @param {string} host @param {number} port */
function keyOf(kind, host, port) {
  return kind + '|' + endpointOf(host, port);
}

/**
 * @param {{ dataDir: string }} options
 */
export function createKnownHosts({ dataDir }) {
  const file = join(dataDir, 'known-hosts.json');
  /** @type {Record<string, any>} */
  let entries = {};
  let loaded = false;
  let chain = Promise.resolve();

  async function load() {
    if (loaded) return;
    try {
      const raw = await readFile(file, 'utf8');
      const parsed = JSON.parse(raw);
      const list = parsed?.entries;
      entries = list && typeof list === 'object' && !Array.isArray(list) ? list : {};
    } catch (error) {
      if (error && /** @type {any} */ (error).code === 'ENOENT') entries = {};
      // Anything else is fatal on purpose: starting with an empty trust store
      // would turn every pinned host into a "first connection" and offer the
      // user the chance to accept a changed key.
      else throw new Error('known-hosts.json 无法读取：' + (error instanceof Error ? error.message : String(error)));
    }
    loaded = true;
  }

  async function flush() {
    await mkdir(dataDir, { recursive: true });
    const payload = JSON.stringify({ schemaVersion: SCHEMA_VERSION, entries }, null, 2);
    const temp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
    await writeFile(temp, payload, 'utf8');
    await rename(temp, file);
  }

  /** Serialise writes so two connections cannot interleave a read-modify-write. */
  function enqueue(operation) {
    const next = chain.then(operation, operation);
    chain = next.then(() => undefined, () => undefined);
    return next;
  }

  return {
    /**
     * The pin for one endpoint, or null when this endpoint was never seen.
     * @param {string} kind
     * @param {string} host
     * @param {number} port
     */
    async get(kind, host, port) {
      await load();
      const entry = entries[keyOf(kind, host, port)];
      return entry ? { ...entry } : null;
    },

    /**
     * Record (or replace) a pin. Only ever called after the user accepted the
     * identity or after a CA-validated chain was seen.
     * @param {{ kind: string, host: string, port: number, algorithm: string, fingerprint: string, hostId?: string, subject?: string, issuer?: string, validTo?: string, authorized?: boolean }} input
     */
    async pin(input) {
      await load();
      const key = keyOf(input.kind, input.host, input.port);
      /** @type {Record<string, any>} */
      const entry = {
        kind: input.kind,
        endpoint: endpointOf(input.host, input.port),
        algorithm: input.algorithm,
        fingerprint: input.fingerprint,
        pinnedAt: Date.now(),
      };
      if (input.hostId) entry.hostId = input.hostId;
      if (input.subject) entry.subject = input.subject;
      if (input.issuer) entry.issuer = input.issuer;
      if (input.validTo) entry.validTo = input.validTo;
      if (input.authorized !== undefined) entry.authorized = Boolean(input.authorized);
      await enqueue(async () => {
        entries[key] = entry;
        await flush();
      });
      return { ...entry };
    },

    /**
     * Drop the pin for one endpoint. The next connection starts over at "first
     * use" and asks again.
     * @param {string} kind
     * @param {string} host
     * @param {number} port
     */
    async forget(kind, host, port) {
      await load();
      const key = keyOf(kind, host, port);
      if (!entries[key]) return false;
      await enqueue(async () => {
        delete entries[key];
        await flush();
      });
      return true;
    },

    /** Every pin, for the host editor and for support. */
    async list() {
      await load();
      return Object.values(entries).map((entry) => ({ ...entry }));
    },
  };
}
