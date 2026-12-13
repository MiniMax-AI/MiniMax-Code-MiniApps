// @ts-check
/**
 * Host inventory (the quick-connect list).
 *
 * One JSON file, written atomically (temp file + rename). Host entries never
 * carry secrets: they only reference a credential id that lives in the vault.
 */

import { readFile, writeFile, rename, mkdir, copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

const SCHEMA_VERSION = 1;
/** Field names that must never reach the inventory file. */
const SECRET_FIELD = /^(password|passwd|pwd|secret|token|api_?key|private_?key|passphrase|credential)$/i;

// Per-type default port. VNC's well-known port is 5900 (RFB); a host may still
// override it, because 5901/5910 and reverse-proxied ports are common in practice.
const DEFAULT_PORTS = { ssh: 22, rdp: 3389, vnc: 5900 };
const HOST_TYPES = new Set(['ssh', 'rdp', 'vnc']);
const HOSTNAME = /^(?:(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*)$/;
const IPV6 = /^[0-9a-fA-F:]+$/;
const CRED_REF = /^[a-z0-9:_-]{1,64}$/;

function newId() {
  return 'h_' + randomBytes(8).toString('hex');
}

/** @param {any} value */
function asTrimmedString(value) {
  if (value === undefined || value === null) return '';
  return String(value).trim();
}

/**
 * Validate one host record.
 * @param {any} input
 * @param {{ partial?: boolean, existing?: any }} [options]
 */
export function validateEntry(input, options = {}) {
  const partial = Boolean(options.partial);
  const errors = [];
  const value = {};

  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, value: {}, errors: [{ field: '*', reason: 'host entry must be an object' }] };
  }

  for (const key of Object.keys(input)) {
    if (SECRET_FIELD.test(key)) {
      errors.push({ field: key, reason: 'secret fields are not accepted in the host inventory' });
    }
  }

  // type
  if (!partial || input.type !== undefined) {
    const type = asTrimmedString(input.type).toLowerCase();
    if (!HOST_TYPES.has(type)) {
      errors.push({ field: 'type', reason: 'type must be "ssh", "rdp" or "vnc"' });
    } else {
      value.type = type;
    }
  }

  // name
  if (!partial || input.name !== undefined) {
    const name = asTrimmedString(input.name);
    if (name.length < 1 || name.length > 64) {
      errors.push({ field: 'name', reason: 'name must be 1-64 characters' });
    } else {
      value.name = name;
    }
  }

  // host
  if (!partial || input.host !== undefined) {
    const host = asTrimmedString(input.host);
    const isV6 = host.includes(':') && IPV6.test(host);
    if (!host || host.length > 253) {
      errors.push({ field: 'host', reason: 'host is required (max 253 characters)' });
    } else if (!isV6 && !HOSTNAME.test(host)) {
      errors.push({ field: 'host', reason: 'host must be an IPv4/IPv6 literal or a hostname' });
    } else {
      value.host = host;
    }
  }

  // port
  const effectiveType = value.type ?? options.existing?.type;
  const portProvided = input.port !== undefined && input.port !== null && input.port !== '';
  if (portProvided) {
    const port = Number(input.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      errors.push({ field: 'port', reason: 'port must be an integer between 1 and 65535' });
    } else {
      value.port = port;
    }
  } else if (!partial) {
    value.port = DEFAULT_PORTS[/** @type {'ssh'|'rdp'|'vnc'} */ (effectiveType)] ?? DEFAULT_PORTS.ssh;
  }

  if (input.username !== undefined) {
    const username = asTrimmedString(input.username);
    if (username.length > 64) errors.push({ field: 'username', reason: 'username must be at most 64 characters' });
    else value.username = username;
  }

  if (input.group !== undefined) {
    const group = asTrimmedString(input.group);
    if (group.length > 32) errors.push({ field: 'group', reason: 'group must be at most 32 characters' });
    else value.group = group;
  }

  if (input.tags !== undefined) {
    const raw = Array.isArray(input.tags) ? input.tags : String(input.tags).split(',');
    const seen = new Set();
    const tags = [];
    for (const item of raw) {
      const tag = asTrimmedString(item).toLowerCase();
      if (!tag) continue;
      if (tag.length > 24) {
        errors.push({ field: 'tags', reason: 'each tag must be at most 24 characters' });
        break;
      }
      if (!seen.has(tag)) {
        seen.add(tag);
        tags.push(tag);
      }
    }
    if (tags.length > 16) errors.push({ field: 'tags', reason: 'at most 16 tags are allowed' });
    else if (!errors.some((e) => e.field === 'tags')) value.tags = tags;
  }

  if (input.favorite !== undefined) {
    value.favorite = Boolean(input.favorite);
  } else if (!partial) {
    value.favorite = false;
  }

  if (input.notes !== undefined) {
    const notes = asTrimmedString(input.notes);
    if (notes.length > 500) errors.push({ field: 'notes', reason: 'notes must be at most 500 characters' });
    else value.notes = notes;
  }

  // RDP only, and optional: 'auto' (follow the app setting), 'wasm' or 'guacd'.
  // Stored per host so one machine can keep the fallback engine without
  // changing the default for every other host.
  if (input.rdpEngine !== undefined && input.rdpEngine !== null && input.rdpEngine !== '') {
    const engine = asTrimmedString(input.rdpEngine).toLowerCase();
    if (!['auto', 'wasm', 'guacd'].includes(engine)) {
      errors.push({ field: 'rdpEngine', reason: 'rdpEngine must be "auto", "wasm" or "guacd"' });
    } else if (/** @type {any} */ (input).type && /** @type {any} */ (input).type !== 'rdp') {
      errors.push({ field: 'rdpEngine', reason: 'rdpEngine only applies to rdp hosts' });
    } else {
      value.rdpEngine = engine;
    }
  }

  // RDP only: let the guacd engine accept an untrusted server certificate.
  //
  // Off unless the user turned it on for this host, and meaningless for the
  // built-in engine (that one pins the certificate fingerprint instead). It is a
  // stored host property rather than an app-wide default on purpose: accepting an
  // untrusted certificate is a decision about one machine.
  if (input.allowUntrustedCert !== undefined) {
    value.allowUntrustedCert = input.allowUntrustedCert === true || input.allowUntrustedCert === 'true';
  }

  if (input.credentialRef !== undefined && input.credentialRef !== null && input.credentialRef !== '') {
    const ref = asTrimmedString(input.credentialRef);
    if (!CRED_REF.test(ref)) errors.push({ field: 'credentialRef', reason: 'credentialRef has an invalid format' });
    else value.credentialRef = ref;
  } else if (input.credentialRef === '' || input.credentialRef === null) {
    value.credentialRef = '';
  }

  return { ok: errors.length === 0, value, errors };
}

/** Whitelisted shape used for export and for on-disk normalisation. */
function project(entry) {
  /** @type {Record<string, any>} */
  const out = {
    id: entry.id,
    type: entry.type,
    name: entry.name,
    host: entry.host,
    port: entry.port,
    favorite: Boolean(entry.favorite),
  };
  if (entry.username) out.username = entry.username;
  if (entry.group) out.group = entry.group;
  if (Array.isArray(entry.tags) && entry.tags.length) out.tags = entry.tags.slice();
  if (typeof entry.lastConnectedAt === 'number') out.lastConnectedAt = entry.lastConnectedAt;
  if (entry.rdpEngine && entry.rdpEngine !== 'auto') out.rdpEngine = entry.rdpEngine;
  if (entry.allowUntrustedCert) out.allowUntrustedCert = true;
  if (entry.credentialRef) out.credentialRef = entry.credentialRef;
  if (entry.notes) out.notes = entry.notes;
  return out;
}

function dedupeKey(entry) {
  return [entry.type, String(entry.host).toLowerCase(), entry.port, String(entry.username ?? '').toLowerCase()].join('|');
}

/** Product default ordering: favourite, then most recent connection, then name. */
function compareDefault(a, b) {
  const fav = Number(Boolean(b.favorite)) - Number(Boolean(a.favorite));
  if (fav !== 0) return fav;
  const at = a.lastConnectedAt;
  const bt = b.lastConnectedAt;
  const hasA = typeof at === 'number';
  const hasB = typeof bt === 'number';
  if (hasA !== hasB) return hasA ? -1 : 1;
  if (hasA && hasB && at !== bt) return bt - at;
  return String(a.name).localeCompare(String(b.name), 'zh-Hans-CN', { sensitivity: 'base' });
}

/**
 * @param {{ dataDir: string }} options
 */
export function createStore({ dataDir }) {
  const file = join(dataDir, 'hosts.json');
  const backupFile = join(dataDir, 'hosts.json.bak');
  /** @type {any[]} */
  let hosts = [];
  let loaded = false;
  let writeChain = Promise.resolve();

  async function load() {
    if (loaded) return;
    try {
      const raw = await readFile(file, 'utf8');
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed : parsed?.hosts;
      if (!Array.isArray(list)) throw new Error('hosts.json has no hosts array');
      hosts = list.map((entry) => project(entry)).filter((entry) => entry.id && entry.type && entry.host);
    } catch (error) {
      if (error && /** @type {any} */ (error).code === 'ENOENT') {
        hosts = [];
      } else {
        // Never silently discard an unreadable inventory.
        throw new Error('hosts.json is unreadable: ' + (error instanceof Error ? error.message : String(error)));
      }
    }
    loaded = true;
  }

  async function flush() {
    await mkdir(dataDir, { recursive: true });
    const payload = JSON.stringify({ schemaVersion: SCHEMA_VERSION, hosts: hosts.map(project) }, null, 2);
    const temp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
    await writeFile(temp, payload, 'utf8');
    await rename(temp, file);
  }

  /** Serialise all writes so concurrent requests cannot interleave. */
  function enqueue(operation) {
    const next = writeChain.then(operation, operation);
    writeChain = next.then(() => undefined, () => undefined);
    return next;
  }

  return {
    async list(filter = {}) {
      await load();
      let rows = hosts.slice();
      const q = asTrimmedString(filter.q).toLowerCase();
      if (q) {
        rows = rows.filter((entry) =>
          [entry.name, entry.host, entry.username, entry.notes, ...(entry.tags ?? [])]
            .filter(Boolean)
            .some((field) => String(field).toLowerCase().includes(q)),
        );
      }
      if (filter.type) rows = rows.filter((entry) => entry.type === filter.type);
      if (filter.group !== undefined && filter.group !== null && filter.group !== '') {
        rows = rows.filter((entry) => (entry.group ?? '') === filter.group);
      }
      if (filter.tag) rows = rows.filter((entry) => (entry.tags ?? []).includes(String(filter.tag).toLowerCase()));
      if (filter.favorite === true || filter.favorite === 'true') rows = rows.filter((entry) => entry.favorite);

      const sort = filter.sort ?? 'favorite';
      if (sort === 'name') {
        rows.sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh-Hans-CN', { sensitivity: 'base' }));
      } else if (sort === 'lastConnectedAt') {
        rows.sort((a, b) => {
          const at = a.lastConnectedAt;
          const bt = b.lastConnectedAt;
          const hasA = typeof at === 'number';
          const hasB = typeof bt === 'number';
          if (hasA !== hasB) return hasA ? -1 : 1;
          if (hasA && hasB && at !== bt) return bt - at;
          return compareDefault(a, b);
        });
      } else {
        rows.sort(compareDefault);
      }

      const total = rows.length;
      const offset = Number.isInteger(filter.offset) ? Math.max(0, filter.offset) : 0;
      const limit = Number.isInteger(filter.limit) ? Math.max(0, filter.limit) : rows.length;
      return { hosts: rows.slice(offset, offset + limit), total };
    },

    async get(id) {
      await load();
      return hosts.find((entry) => entry.id === id) ?? null;
    },

    async create(input) {
      await load();
      const result = validateEntry(input, { partial: false });
      if (!result.ok) {
        const error = new Error('invalid host');
        /** @type {any} */ (error).errors = result.errors;
        throw error;
      }
      const entry = project({ ...result.value, id: newId() });
      await enqueue(async () => {
        hosts.push(entry);
        await flush();
      });
      return entry;
    },

    async update(id, patch) {
      await load();
      const index = hosts.findIndex((entry) => entry.id === id);
      if (index < 0) throw new Error('host not found');
      const result = validateEntry(patch, { partial: true, existing: hosts[index] });
      if (!result.ok) {
        const error = new Error('invalid host');
        /** @type {any} */ (error).errors = result.errors;
        throw error;
      }
      const merged = project({ ...hosts[index], ...result.value, id });
      await enqueue(async () => {
        hosts[index] = merged;
        await flush();
      });
      return merged;
    },

    async remove(id) {
      await load();
      const index = hosts.findIndex((entry) => entry.id === id);
      if (index < 0) return false;
      await enqueue(async () => {
        hosts.splice(index, 1);
        await flush();
      });
      return true;
    },

    async removeMany(ids) {
      await load();
      const set = new Set(ids);
      let removed = 0;
      await enqueue(async () => {
        const next = hosts.filter((entry) => {
          if (set.has(entry.id)) {
            removed += 1;
            return false;
          }
          return true;
        });
        if (removed) {
          hosts = next;
          await flush();
        }
      });
      return removed;
    },

    async groups() {
      await load();
      const counts = new Map();
      for (const entry of hosts) {
        const name = entry.group ?? '';
        counts.set(name, (counts.get(name) ?? 0) + 1);
      }
      return [...counts.entries()]
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
    },

    async tags() {
      await load();
      const counts = new Map();
      for (const entry of hosts) {
        for (const tag of entry.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
      return [...counts.entries()]
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    },

    async markConnected(id) {
      await load();
      const entry = hosts.find((row) => row.id === id);
      if (!entry) return null;
      entry.lastConnectedAt = Date.now();
      const snapshot = project(entry);
      await enqueue(flush);
      return snapshot;
    },

    async exportData(ids) {
      await load();
      const selected = ids && ids.length ? hosts.filter((entry) => ids.includes(entry.id)) : hosts.slice();
      return {
        schemaVersion: SCHEMA_VERSION,
        exportedAt: new Date().toISOString(),
        hosts: selected.map(project),
      };
    },

    async importData(payload) {
      await load();
      const incoming = Array.isArray(payload) ? payload : payload?.hosts;
      if (!Array.isArray(incoming)) {
        const error = new Error('import payload must be { hosts: [...] } or an array');
        /** @type {any} */ (error).errors = [{ field: 'hosts', reason: 'missing hosts array' }];
        throw error;
      }

      const existingKeys = new Set(hosts.map(dedupeKey));
      const existingIds = new Set(hosts.map((entry) => entry.id));
      const added = [];
      const failed = [];
      let skipped = 0;

      for (let index = 0; index < incoming.length; index += 1) {
        const raw = incoming[index];
        // Import refuses credential fields instead of silently dropping them: a
        // record carrying a password is reported as failed so the user knows it
        // did not round-trip. validateEntry produces that error.
        const cleaned = { ...(raw ?? {}) };
        const result = validateEntry(cleaned, { partial: false });
        if (!result.ok) {
          failed.push({ index, reason: result.errors.map((e) => e.field + ': ' + e.reason).join('; ') });
          continue;
        }
        const candidate = project({ ...result.value, id: asTrimmedString(cleaned.id) || newId() });
        const key = dedupeKey(candidate);
        if (existingKeys.has(key)) {
          skipped += 1;
          continue;
        }
        if (existingIds.has(candidate.id)) candidate.id = newId();
        existingKeys.add(key);
        existingIds.add(candidate.id);
        added.push(candidate);
      }

      if (added.length) {
        await enqueue(async () => {
          try {
            await copyFile(file, backupFile);
          } catch {
            // No previous file: nothing to back up.
          }
          hosts = hosts.concat(added);
          await flush();
        });
      }

      return { added: added.length, skipped, failed };
    },

    async count() {
      await load();
      return hosts.length;
    },
  };
}
