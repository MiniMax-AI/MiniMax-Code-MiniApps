/**
 * store.mjs — durable state for the Artex Mini App.
 *
 * Settings and cases live under the Host-provided dataDir. Writes are atomic
 * (temporary file + rename) and the files are mode 0600 because the settings
 * file may hold a Builder API key.
 */

import { mkdir, readFile, writeFile, rename, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const DEFAULT_SETTINGS = {
  mode: 'auto',
  baseUrl: '',
  operatorEnvPath: '',
  builderKey: '',
  mindName: 'Artex',
  defaultMindId: '',
};

export function createStore(dataDir) {
  const settingsFile = join(dataDir, 'settings.json');
  const casesFile = join(dataDir, 'cases.json');

  let settingsCache = null;
  let casesCache = null;
  let writeChain = Promise.resolve();

  async function readJson(file, fallback) {
    try {
      return JSON.parse(await readFile(file, 'utf8'));
    } catch {
      return fallback;
    }
  }

  async function writeJson(file, value, mode = 0o600) {
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(value, null, 2), { mode });
    await rename(tmp, file);
    await chmod(file, mode).catch(() => {});
  }

  function enqueue(job) {
    const next = writeChain.then(job, job);
    writeChain = next.catch(() => {});
    return next;
  }

  async function settings() {
    if (!settingsCache) {
      const stored = await readJson(settingsFile, {});
      settingsCache = { ...DEFAULT_SETTINGS, ...(stored && typeof stored === 'object' ? stored : {}) };
    }
    return settingsCache;
  }

  async function saveSettings(patch) {
    const current = await settings();
    for (const [key, value] of Object.entries(patch || {})) {
      if (!(key in DEFAULT_SETTINGS)) continue;
      current[key] = value;
    }
    await enqueue(() => writeJson(settingsFile, current));
    return current;
  }

  async function cases() {
    if (!casesCache) {
      const stored = await readJson(casesFile, []);
      casesCache = Array.isArray(stored) ? stored : [];
    }
    return casesCache;
  }

  async function saveCases() {
    const snapshot = casesCache;
    await enqueue(() => writeJson(casesFile, snapshot));
  }

  async function listCases() {
    const all = await cases();
    return all.map((c) => ({
      id: c.id,
      title: c.title,
      kind: c.kind,
      notes: c.notes,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
      sampleLength: (c.sample || '').length,
      exchangeCount: Array.isArray(c.exchanges) ? c.exchanges.length : 0,
    }));
  }

  async function getCase(id) {
    const all = await cases();
    return all.find((c) => c.id === id) || null;
  }

  async function createCase({ title, kind, sample, notes }) {
    const all = await cases();
    const allowed = ['hex', 'strings', 'base64', 'protocol', 'ctf', 'binary', 'other'];
    const record = {
      id: randomUUID(),
      title: String(title || 'Untitled sample').slice(0, 200),
      kind: allowed.includes(kind) ? kind : 'other',
      sample: typeof sample === 'string' ? sample.slice(0, 2000000) : '',
      notes: String(notes || '').slice(0, 10000),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      exchanges: [],
    };
    all.unshift(record);
    await saveCases();
    return record;
  }

  async function updateCase(id, patch) {
    const all = await cases();
    const record = all.find((c) => c.id === id);
    if (!record) return null;
    for (const field of ['title', 'kind', 'sample', 'notes']) {
      if (patch && patch[field] !== undefined) record[field] = patch[field];
    }
    record.updatedAt = new Date().toISOString();
    await saveCases();
    return record;
  }

  async function deleteCase(id) {
    const all = await cases();
    const before = all.length;
    casesCache = all.filter((c) => c.id !== id);
    if (casesCache.length === before) return false;
    await saveCases();
    return true;
  }

  async function addExchange(caseId, exchange) {
    const all = await cases();
    const record = all.find((c) => c.id === caseId);
    if (!record) return null;
    if (!Array.isArray(record.exchanges)) record.exchanges = [];
    record.exchanges.push({ id: randomUUID(), at: new Date().toISOString(), ...exchange });
    record.updatedAt = new Date().toISOString();
    await saveCases();
    return record;
  }

  async function dispose() {
    await writeChain.catch(() => {});
  }

  return { settings, saveSettings, listCases, getCase, createCase, updateCase, deleteCase, addExchange, dispose };
}
