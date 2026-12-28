// Reports and their index live in the plugin's own data directory, written atomically so a stop in
// the middle of a write leaves the previous file intact.

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

import { compareStrings } from './scan/text.mjs';

const HISTORY_VERSION = 1;
const DEFAULT_RETENTION = 30;
const RETENTION_OPTIONS = Object.freeze([10, 30, 100]);
const REPORT_ID = /^[A-Za-z0-9-]{1,80}$/u;
let tempCounter = 0;

/** @param {unknown} value */
export function normalizeRetention(value) {
  const limit = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return RETENTION_OPTIONS.includes(limit) ? limit : DEFAULT_RETENTION;
}

function newestFirst(entries) {
  return [...entries].sort((a, b) => compareStrings(b.scannedAt, a.scannedAt) || compareStrings(b.id, a.id));
}

// An index entry written before favourites existed has no flag; it counts as not favourited.
function withFavorite(entry) {
  return {
    ...entry,
    favorite: entry.favorite === true,
    favoritedAt: typeof entry.favoritedAt === 'string' ? entry.favoritedAt : null,
  };
}

export class RestoreConflict extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function historyEntry(id, report, { favorite = false, favoritedAt = null }) {
  return withFavorite({
    id,
    root: report.input.root,
    compareRoot: report.input.compareRoot,
    inputPath: report.input.path,
    canonicalUrl: report.input.github?.canonicalUrl,
    kind: report.input.kind,
    scannedAt: report.scannedAt,
    levels: report.summary.levels,
    findings: report.summary.findings,
    favorite,
    favoritedAt,
  });
}

// The retention limit counts unfavourited reports only: every favourite is kept, plus the newest
// unfavourited reports up to the limit.
function keepUnderRetention(sortedEntries, limit) {
  const kept = [];
  let plain = 0;
  for (const entry of sortedEntries) {
    if (entry.favorite === true) kept.push(entry);
    else if (plain < limit) {
      kept.push(entry);
      plain += 1;
    }
  }
  return kept;
}

/**
 * @param {string} dataDir
 */
export function createStore(dataDir) {
  const reportsDir = path.join(dataDir, 'reports');
  const historyFile = path.join(dataDir, 'history.json');
  const settingsFile = path.join(dataDir, 'settings.json');

  function ensureDirs() {
    fs.mkdirSync(reportsDir, { recursive: true });
  }

  function writeAtomic(file, text) {
    const temp = `${file}.tmp-${process.pid}-${(tempCounter += 1)}`;
    try {
      fs.writeFileSync(temp, text);
      fs.renameSync(temp, file);
    } finally {
      try {
        fs.unlinkSync(temp);
      } catch {
        // The rename already moved it, or the failed write never created it.
      }
    }
  }

  function readSettings() {
    try {
      const parsed = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
      if (parsed !== null && typeof parsed === 'object' && normalizeRetention(parsed.retention) === parsed.retention) {
        return { retention: parsed.retention };
      }
    } catch {
      // Missing or damaged settings use the default; they never block a report.
    }
    return { retention: DEFAULT_RETENTION };
  }

  function readHistory() {
    try {
      const parsed = JSON.parse(fs.readFileSync(historyFile, 'utf8'));
      if (parsed !== null && typeof parsed === 'object' && parsed.version === HISTORY_VERSION && Array.isArray(parsed.entries)) {
        return { version: HISTORY_VERSION, entries: parsed.entries };
      }
    } catch {
      // A missing or damaged history starts empty; the reports on disk are still readable by id.
    }
    return { version: HISTORY_VERSION, entries: [] };
  }

  function writeHistory(entries) {
    ensureDirs();
    writeAtomic(historyFile, `${JSON.stringify({ version: HISTORY_VERSION, entries }, null, 2)}\n`);
  }

  function ensureSettings() {
    try {
      const parsed = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
      if (parsed !== null && typeof parsed === 'object' && RETENTION_OPTIONS.includes(parsed.retention)) return;
    } catch {
      // A missing or damaged settings file is replaced with the default below.
    }
    writeAtomic(settingsFile, `${JSON.stringify({ retention: DEFAULT_RETENTION }, null, 2)}\n`);
  }

  function reportFile(id) {
    return path.join(reportsDir, `${id}.json`);
  }

  function prune(keepIds) {
    let names;
    try {
      names = fs.readdirSync(reportsDir);
    } catch {
      return;
    }
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      if (keepIds.includes(name.slice(0, -'.json'.length))) continue;
      try {
        fs.unlinkSync(path.join(reportsDir, name));
      } catch {
        // Another cleanup already removed it, or the file is in use; nothing to do.
      }
    }
  }

  /** @param {string} id @returns {string | undefined} */
  function readReportText(id) {
    if (!REPORT_ID.test(id)) return undefined;
    try {
      return fs.readFileSync(reportFile(id), 'utf8');
    } catch {
      return undefined;
    }
  }

  function listHistory(options = {}) {
    const settings = readSettings();
    const allEntries = newestFirst(readHistory().entries).map(withFavorite);
    const q = typeof options.q === 'string' ? options.q.trim().toLocaleLowerCase() : '';
    const source = options.source === undefined || options.source === '' ? 'all' : options.source;
    const favoriteOnly = options.favorite === true;
    // Day boundaries are validated by the server; the store only compares instants.
    const fromMs = typeof options.fromMs === 'number' && Number.isFinite(options.fromMs) ? options.fromMs : undefined;
    const toMs = typeof options.toMs === 'number' && Number.isFinite(options.toMs) ? options.toMs : undefined;
    const filtered = allEntries.filter((entry) => {
      if (source !== 'all' && entry.kind !== source) return false;
      if (favoriteOnly && !entry.favorite) return false;
      if (fromMs !== undefined || toMs !== undefined) {
        const at = Date.parse(entry.scannedAt);
        if (Number.isNaN(at)) return false;
        if (fromMs !== undefined && at < fromMs) return false;
        if (toMs !== undefined && at > toMs) return false;
      }
      if (q === '') return true;
      return [entry.inputPath, entry.canonicalUrl, entry.root]
        .filter((value) => typeof value === 'string')
        .some((value) => value.toLocaleLowerCase().includes(q));
    });
    const requestedPage = Number(options.page ?? 1);
    const pageSize = 10;
    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Number.isInteger(requestedPage) && requestedPage > 0 ? Math.min(requestedPage, totalPages) : 1;
    const start = (page - 1) * pageSize;
    return {
      entries: filtered.slice(start, start + pageSize),
      matchedIds: filtered.map((entry) => entry.id),
      total,
      page,
      pageSize,
      totalPages,
      retention: settings.retention,
      allEntries,
    };
  }

  return {
    /**
     * @param {object} report
     * @param {string} text
     * @param {{ favorite?: boolean, favoritedAt?: string | null }} [options]
     * @returns {string} the id the report was stored under
     */
    saveReport(report, text, options = {}) {
      ensureDirs();
      const settings = readSettings();
      const stamp = String(report.scannedAt).replace(/[-:.]/gu, '');
      const digest = createHash('sha256').update(`${report.input.root}\n${report.scannedAt}`).digest('hex').slice(0, 8);
      let id = `${stamp}-${digest}`;
      let suffix = 1;
      while (fs.existsSync(reportFile(id))) {
        suffix += 1;
        id = `${stamp}-${digest}-${suffix}`;
      }
      writeAtomic(reportFile(id), text);
      ensureSettings();
      const history = readHistory();
      history.entries.push(historyEntry(id, report, options));
      const entries = keepUnderRetention(newestFirst(history.entries), settings.retention);
      writeHistory(entries);
      if (entries.length < history.entries.length) prune(entries.map((entry) => entry.id));
      return id;
    },

    // Undo must restore the original ids, including collision suffixes. Validate the whole
    // batch before writing and publish a single index only when all the files are ready.
    restoreReports(records) {
      const { entries } = readHistory();
      const ids = new Set(entries.map((entry) => entry.id));
      for (const { id } of records) {
        if (!REPORT_ID.test(id) || ids.has(id) || fs.lstatSync(reportFile(id), { throwIfNoEntry: false })) {
          throw new RestoreConflict('id_conflict', '报告 ID 已被占用，无法恢复');
        }
        ids.add(id);
      }
      const plain = entries.filter((entry) => !entry.favorite).length;
      const incoming = records.filter((record) => !record.favorite).length;
      if (plain + incoming > readSettings().retention) {
        throw new RestoreConflict('retention_limit', '保留上限不够，这些报告没有恢复');
      }
      const restored = [];
      const additions = records.map((record) => record.entry ?? historyEntry(record.id, record.report, record));
      ensureDirs();
      try {
        for (const { id, text } of records) {
          writeAtomic(reportFile(id), text);
          restored.push(id);
        }
        writeHistory(newestFirst([...entries, ...additions]));
        return { restored };
      } catch (error) {
        for (const id of restored) fs.rmSync(reportFile(id), { force: true });
        throw error;
      }
    },

    listHistory,

    /**
     * @param {string} id
     * @returns {object | undefined} the index entry, with the favourite fields filled in
     */
    getEntry(id) {
      if (!REPORT_ID.test(id)) return undefined;
      const entry = readHistory().entries.find((item) => item.id === id);
      return entry === undefined ? undefined : withFavorite(entry);
    },

    /**
     * Marks reports as favourites or clears the mark. The retention limit is not applied here.
     *
     * @param {string[]} ids
     * @param {boolean} favorite
     * @returns {{ updated: string[], missing: string[] }} both in request order
     */
    setFavorites(ids, favorite) {
      const history = readHistory();
      const present = new Set(history.entries.map((entry) => entry.id));
      const updated = [];
      const missing = [];
      for (const id of ids) {
        if (present.has(id)) updated.push(id);
        else missing.push(id);
      }
      if (updated.length > 0) {
        const wanted = new Set(updated);
        const stamp = favorite ? new Date().toISOString() : null;
        writeHistory(history.entries.map((entry) => (wanted.has(entry.id) ? { ...entry, favorite, favoritedAt: stamp } : entry)));
      }
      return { updated, missing };
    },

    /** @param {string} id */
    deleteReport(id) {
      if (!REPORT_ID.test(id)) return false;
      const history = readHistory();
      const entry = history.entries.find((item) => item.id === id);
      if (entry === undefined) return false;
      writeHistory(newestFirst(history.entries.filter((item) => item.id !== id)));
      try {
        fs.unlinkSync(reportFile(id));
      } catch {
        // An already-missing report is still removed from the index.
      }
      return true;
    },

    clearHistory() {
      ensureDirs();
      writeHistory([]);
      prune([]);
    },

    /**
     * @param {unknown} limit
     * @returns {{ retention: number, removed: string[] }} the persisted setting and the pruned ids
     */
    setRetention(limit) {
      if (!RETENTION_OPTIONS.includes(limit)) {
        throw new RangeError('保留上限只能是 10、30 或 100 份。');
      }
      ensureDirs();
      writeAtomic(settingsFile, `${JSON.stringify({ retention: limit }, null, 2)}\n`);
      const all = newestFirst(readHistory().entries);
      const entries = keepUnderRetention(all, limit);
      const kept = new Set(entries.map((entry) => entry.id));
      const removed = all.filter((entry) => !kept.has(entry.id)).map((entry) => entry.id);
      writeHistory(entries);
      prune(entries.map((entry) => entry.id));
      return { retention: limit, removed };
    },

    readReportText,

    /**
     * @param {string} id
     * @returns {object | undefined}
     */
    readReport(id) {
      const text = readReportText(id);
      if (text === undefined) return undefined;
      try {
        return JSON.parse(text);
      } catch {
        return undefined;
      }
    },
  };
}
