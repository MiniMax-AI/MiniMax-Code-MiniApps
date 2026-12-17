/**
 * Community catalog service for the MiniApp Market.
 *
 * The community repository publishes one Markdown table per language inside its README:
 * the Chinese table lives in README.zh-CN.md and the English table in README.md, both wrapped in
 * HTML comment markers. This module reads those tables, merges them by plugin id, hydrates each
 * entry from its Plugin manifest (`.minimax-plugin/plugin.json`) and Mini App manifest
 * (`miniapp/miniapp.json`), and keeps a JSON cache plus a small icon cache under `<dataDir>/cache`.
 *
 * Raw files are read under the configured repository root. The official source can pin reads to
 * a commit obtained from GitHub. Catalog content cannot choose a host or an unrelated icon path.
 *
 * The pure helpers (parseCatalogTable, mergeBilingualCatalog, normalizePermissions,
 * computeMinHostVersion, extractMarkdownSection) carry no I/O so they can be unit tested alone.
 */

import { createHash, randomUUID } from 'node:crypto';
import { renameSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { AppError, DEFAULT_API_BASE, DEFAULT_RAW_BASE, fetchBuffer, fetchJson, fetchText } from './http-utils.mjs';
import { isValidAuthor, isValidPluginId } from './config.mjs';
import { createCoordination } from './coordination.mjs';
import { extractPluginMetadata } from './plugin-metadata.mjs';

export { computeMinHostVersion, normalizePermissions } from './plugin-metadata.mjs';

/** A cached catalog younger than this is served without contacting the community repository. */
export const CACHE_TTL_MS = 15 * 60 * 1000;

const CATALOG_START_MARKER = '<!-- miniapps-catalog:start -->';
const CATALOG_END_MARKER = '<!-- miniapps-catalog:end -->';
const CATALOG_CACHE_SCHEMA_VERSION = 2;

const CATALOG_REPOSITORY_PATH = 'MiniMax-AI/MiniMax-Code-MiniApps';
const CATALOG_BRANCH = 'main';

const PLUGIN_MANIFEST_PATH = '.minimax-plugin/plugin.json';
const MINIAPP_MANIFEST_PATH = 'miniapp/miniapp.json';

const DEFAULT_ZH_README = 'README.zh-CN.md';
const DEFAULT_EN_README = 'README.md';

const ZH_DATA_SECTIONS = [
  '数据与访问',
  '数据与权限',
  '数据与访问范围',
  '数据访问范围',
  '隐私与数据安全',
  '数据与统计口径',
  '数据、权限和许可证',
  '数据源与缓存',
  'Data & access',
];
const EN_DATA_SECTIONS = [
  'Data & access',
  'Data and access',
  'Data & permissions',
  'Data access and counting',
  'Data sources & caching',
];
const ZH_TESTED_SECTIONS = [
  '测试环境',
  '已验证环境',
  '实测环境',
  '已测试环境',
  '验证环境',
  'Test 环境',
  'Tested environment',
];
const EN_TESTED_SECTIONS = ['Tested environment', 'Tested environments', 'Verified environment'];

const MAX_MARKDOWN_BYTES = 4 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 1024 * 1024;
const MAX_CATALOG_ITEMS = 500;
const MAX_CACHE_BYTES = 32 * 1024 * 1024;
const MAX_ICON_BYTES = 2 * 1024 * 1024;

const HYDRATE_CONCURRENCY = 8;
const SYNC_TIMEOUT_MS = 40_000;
const REMOTE_TIMEOUT_MS = 15_000;
const REF_TIMEOUT_MS = 1_000;
const MAX_ICON_CACHE_ENTRIES = 48;
const MAX_DETAIL_CACHE_ENTRIES = 8;
const COMMIT_PATTERN = /^[0-9a-f]{40}$/i;

function isCommit(value) {
  return typeof value === 'string' && COMMIT_PATTERN.test(value);
}

/** Lowercase extension to content type. Only these extensions may be served as an icon. */
const ICON_CONTENT_TYPES = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
});

const SAFE_PATH_SEGMENT = /^[A-Za-z0-9._-]+$/;

// ---------------------------------------------------------------------------
// Small shared helpers
// ---------------------------------------------------------------------------

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringList(value) {
  if (!Array.isArray(value)) return [];
  const result = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (trimmed) result.push(trimmed);
  }
  return result;
}

function firstString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function errorCode(error) {
  return typeof error?.code === 'string' ? error.code : 'UNKNOWN';
}

function isNotFoundError(error) {
  if (!error) return false;
  if (error.status === 404 || error.statusCode === 404) return true;
  const code = errorCode(error);
  return code === 'NOT_FOUND' || code === 'HTTP_404';
}

function logWarn(logger, message, fields) {
  try {
    logger?.warn?.(message, fields);
  } catch {
    // A logger must never break a catalog read.
  }
}

// ---------------------------------------------------------------------------
// Markdown table parsing
// ---------------------------------------------------------------------------

/** Restores the escapes that are meaningful inside a table cell. */
function unescapeCell(value) {
  return String(value).replace(/\\([\\|\[\]])/g, '$1');
}

/**
 * Splits one Markdown table row into trimmed cells, keeping `\|` inside a cell.
 * Keeps escapes intact until the consumer parses the cell.
 * Border pipes are dropped so cell 0 is always the first real column.
 */
function splitTableRow(line) {
  const cells = [];
  let current = '';
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === '\\' && index + 1 < line.length) {
      current += character + line[index + 1];
      index += 1;
      continue;
    }
    if (character === '|') {
      cells.push(current);
      current = '';
      continue;
    }
    current += character;
  }
  cells.push(current);
  if (cells.length > 0 && cells[0].trim() === '') cells.shift();
  if (cells.length > 0 && cells[cells.length - 1].trim() === '') cells.pop();
  return cells.map((cell) => cell.trim());
}

/** Extracts `[text](target)` from a cell, or null when the cell carries no link. */
function parseCellLink(cell) {
  const match = /^\s*\[((?:\\.|[^\]\\])*)\]\(\s*<?([^)>\s]*)>?\s*\)/.exec(cell ?? '');
  if (!match) return null;
  return { text: unescapeCell(match[1]).trim(), target: unescapeCell(match[2]) };
}

function decodeTarget(target) {
  const value = typeof target === 'string' ? target.trim() : '';
  if (!value) return '';
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Turns a catalog link target into `{ author, pluginId, readmeFile }`.
 * The target must address `plugins/<author>/<pluginId>/`, optionally followed by a README file.
 * The author directory keeps its exact published casing so the raw file location matches.
 */
function parseRepoLocation(target) {
  let value = decodeTarget(target);
  if (!value) return null;
  const suffixIndex = value.search(/[?#]/);
  if (suffixIndex >= 0) value = value.slice(0, suffixIndex);
  value = value.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '');
  if (!value.startsWith('plugins/')) return null;

  const segments = value.split('/');
  if (segments[0] !== 'plugins') return null;
  const author = segments[1] ?? '';
  const pluginId = segments[2] ?? '';
  if (!author || !pluginId) return null;
  if (segments.some((segment) => segment === '..' || segment === '.')) return null;
  if (!SAFE_PATH_SEGMENT.test(author) || author.endsWith('.')) return null;
  if (!SAFE_PATH_SEGMENT.test(pluginId) || pluginId.endsWith('.')) return null;
  if (!isValidAuthor(author.toLowerCase())) return null;
  if (!isValidPluginId(pluginId)) return null;

  const tail = segments.slice(3).filter((segment) => segment !== '');
  let readmeFile = null;
  if (tail.length === 1 && SAFE_PATH_SEGMENT.test(tail[0]) && !tail[0].endsWith('.')) {
    readmeFile = tail[0];
  }

  return {
    author,
    pluginId,
    readmeFile,
    repoPath: `plugins/${author}/${pluginId}`,
  };
}

/**
 * Parses the catalog table found between the start and end markers.
 * The header row and the `| --- |` separator row are skipped; rows without a valid
 * `plugins/<author>/<pluginId>/` link are ignored.
 *
 * @param {string} markdown
 * @returns {Array<{ title: string, description: string, credit: string, author: string,
 *   pluginId: string, repoPath: string, readmeFile: string | null }>}
 */
export function parseCatalogTable(markdown) {
  return readCatalogTable(markdown) ?? [];
}

function readCatalogTable(markdown) {
  if (typeof markdown !== 'string' || /^\s*<(?:!doctype\s+html\b|html[\s>])/i.test(markdown)) {
    return null;
  }

  const lines = markdown.split('\n').map((line) => line.trim());
  const startIndex = lines.indexOf(CATALOG_START_MARKER);
  const endIndex = lines.indexOf(CATALOG_END_MARKER);
  if (startIndex < 0 || endIndex <= startIndex) return null;

  const [header, separator, ...rows] = lines.slice(startIndex + 1, endIndex).join('\n').trim().split('\n');
  if (!header.startsWith('|') || !separator?.startsWith('|')) return null;

  const headerCells = splitTableRow(header);
  const separatorCells = splitTableRow(separator);
  if (
    headerCells.length < 2 ||
    headerCells.length !== separatorCells.length ||
    !separatorCells.every((cell) => /^:?-+:?$/.test(cell)) ||
    rows.some((row) => !row.startsWith('|'))
  ) {
    return null;
  }

  const entries = [];
  for (const row of rows) {
    const cells = splitTableRow(row);
    const link = parseCellLink(cells[0]);
    if (!link) continue;
    const location = parseRepoLocation(link.target);
    if (!location) continue;

    entries.push({
      title: link.text,
      description: unescapeCell(cells[1] ?? ''),
      credit: unescapeCell(cells[2] ?? ''),
      author: location.author,
      pluginId: location.pluginId,
      repoPath: location.repoPath,
      readmeFile: location.readmeFile,
    });
  }

  return rows.length > 0 && entries.length === 0 ? null : entries;
}

/**
 * Merges the Chinese and English tables into one entry per plugin id, keeping the Chinese order
 * first and appending entries that only the English table lists.
 *
 * @param {string} zhMarkdown
 * @param {string} enMarkdown
 */
export function mergeBilingualCatalog(zhMarkdown, enMarkdown) {
  return mergeCatalogEntries(parseCatalogTable(zhMarkdown), parseCatalogTable(enMarkdown));
}

function mergeCatalogEntries(zhEntries, enEntries) {
  const enById = new Map();
  for (const entry of enEntries) {
    if (!enById.has(entry.pluginId)) enById.set(entry.pluginId, entry);
  }

  const merged = [];
  const seen = new Set();

  const build = (zhEntry, enEntry) => {
    const primary = zhEntry ?? enEntry;
    return {
      pluginId: primary.pluginId,
      author: primary.author,
      repoPath: primary.repoPath,
      zhTitle: zhEntry?.title ?? '',
      enTitle: enEntry?.title ?? '',
      zhDescription: zhEntry?.description ?? '',
      enDescription: enEntry?.description ?? '',
      zhCredit: zhEntry?.credit ?? '',
      enCredit: enEntry?.credit ?? '',
      zhReadme: zhEntry ? zhEntry.readmeFile ?? DEFAULT_ZH_README : null,
      enReadme: enEntry ? enEntry.readmeFile ?? DEFAULT_EN_README : null,
    };
  };

  for (const zhEntry of zhEntries) {
    if (seen.has(zhEntry.pluginId)) continue;
    seen.add(zhEntry.pluginId);
    merged.push(build(zhEntry, enById.get(zhEntry.pluginId) ?? null));
  }

  for (const enEntry of enEntries) {
    if (seen.has(enEntry.pluginId)) continue;
    seen.add(enEntry.pluginId);
    merged.push(build(null, enEntry));
  }

  return merged;
}

// ---------------------------------------------------------------------------
// README sections
// ---------------------------------------------------------------------------

/**
 * Returns the body of the level-2 heading `## <headingText>` up to the next `## ` heading.
 * The match ignores case and surrounding whitespace.
 *
 * @param {string} markdown
 * @param {string} headingText
 * @returns {string | null}
 */
export function extractMarkdownSection(markdown, headingText) {
  if (typeof markdown !== 'string' || !markdown) return null;
  const wanted = typeof headingText === 'string' ? headingText.trim().toLowerCase() : '';
  if (!wanted) return null;

  const lines = markdown.split(/\r?\n/);
  let fence = null;
  const updateFence = (line) => {
    const trimmed = line.trim();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (!fenceMatch) return;
    const marker = fenceMatch[1][0];
    const length = fenceMatch[1].length;
    if (!fence) {
      if (marker === '`' && trimmed.slice(length).includes('`')) return;
      fence = { marker, length };
    } else if (fence.marker === marker && length >= fence.length && trimmed.slice(length).trim() === '') {
      fence = null;
    }
  };

  let bodyStart = -1;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const wasInFence = fence !== null;
    updateFence(line);
    if (wasInFence || fence !== null) continue;
    const match = /^##\s+(.*)$/.exec(line);
    if (match && match[1].trim().replace(/\s+#+\s*$/, '').toLowerCase() === wanted) {
      bodyStart = index + 1;
      break;
    }
  }
  if (bodyStart < 0) return null;

  fence = null;
  let bodyEnd = lines.length;
  for (let index = bodyStart; index < lines.length; index += 1) {
    const line = lines[index];
    const wasInFence = fence !== null;
    updateFence(line);
    if (wasInFence || fence !== null) continue;
    if (/^##\s/.test(line)) {
      bodyEnd = index;
      break;
    }
  }

  return lines.slice(bodyStart, bodyEnd).join('\n').trim();
}

function firstSection(markdown, headings) {
  if (typeof markdown !== 'string') return null;
  for (const heading of headings) {
    const section = extractMarkdownSection(markdown, heading);
    if (typeof section === 'string' && section.trim()) return section;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Remote payload normalisation
// ---------------------------------------------------------------------------

function normalizeTextResult(result) {
  if (typeof result === 'string') return result;
  if (result && typeof result === 'object') {
    if (typeof result.text === 'string') return result.text;
    if (typeof result.body === 'string') return result.body;
  }
  return null;
}

const JSON_WRAPPER_KEYS = new Set([
  'json',
  'data',
  'text',
  'status',
  'ok',
  'etag',
  'headers',
  'url',
  'contentType',
  'bytes',
]);

/**
 * The shared HTTP helpers report an HTTP failure through `ok`/`status` rather than throwing, so a
 * 404 or a 502 has to be turned into an error here before any body is parsed.
 */
function assertRemoteOk(result, label) {
  if (result && typeof result === 'object' && result.ok === false) {
    const status = typeof result.status === 'number' && result.status > 0 ? result.status : 502;
    throw new AppError('DOWNLOAD_FAILED', `Failed to fetch ${label}`, { status });
  }
  return result;
}

function unwrapJsonResult(result) {
  if (result === null || typeof result !== 'object' || Array.isArray(result)) return null;
  const keys = Object.keys(result);
  const looksWrapped = keys.every((key) => JSON_WRAPPER_KEYS.has(key));
  if (looksWrapped && 'data' in result) return result.data;
  if (looksWrapped && 'json' in result) return result.json;
  return result;
}

function resolveContentType(result, preferred) {
  if (typeof preferred === 'string' && preferred) return preferred;
  if (result && typeof result === 'object' && typeof result.contentType === 'string' && result.contentType) {
    return result.contentType;
  }
  return 'application/octet-stream';
}

function normalizeBufferResult(result, preferredContentType) {
  if (!result) return null;
  if (Buffer.isBuffer(result)) {
    return { buffer: result, contentType: resolveContentType(null, preferredContentType) };
  }
  if (result instanceof Uint8Array) {
    return { buffer: Buffer.from(result), contentType: resolveContentType(null, preferredContentType) };
  }
  if (typeof result === 'object') {
    const raw = result.buffer ?? result.data ?? result.body ?? null;
    if (Buffer.isBuffer(raw) || raw instanceof Uint8Array) {
      return { buffer: Buffer.from(raw), contentType: resolveContentType(result, preferredContentType) };
    }
  }
  return null;
}

/** Accepts only a relative image path inside the plugin with a lowercase image extension. */
function safeAssetPath(value) {
  if (typeof value !== 'string') return null;
  const candidate = value.trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '');
  if (!candidate || candidate.startsWith('/') || candidate.includes('..') || candidate.includes(':')) {
    return null;
  }
  const extension = path.extname(candidate).toLowerCase();
  if (!ICON_CONTENT_TYPES[extension]) return null;
  const segments = candidate.split('/');
  const allSafe = segments.every(
    (segment) => segment.length > 0 && SAFE_PATH_SEGMENT.test(segment) && !segment.endsWith('.'),
  );
  return allSafe ? candidate : null;
}

async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const size = Math.max(1, Math.min(limit, items.length));
  const runners = [];
  for (let lane = 0; lane < size; lane += 1) {
    runners.push(
      (async () => {
        for (;;) {
          const index = cursor;
          cursor += 1;
          if (index >= items.length) return;
          results[index] = await worker(items[index], index);
        }
      })(),
    );
  }
  await Promise.all(runners);
  return results;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

/**
 * Creates the catalog service shared by the HTTP routes.
 *
 * @param {{
 *   dataDir: string,
 *   configStore: { loadSettings: () => Promise<unknown> },
 *   logger?: { warn?: (message: string, fields?: object) => void },
 *   fetchImpl?: typeof globalThis.fetch,
 * }} options
 */
export function createCatalogService({
  dataDir, configStore, logger, fetchImpl = globalThis.fetch, coordination = createCoordination(),
} = {}) {
  if (typeof dataDir !== 'string' || !dataDir) {
    throw new AppError('CONFIG_INVALID', 'A data directory is required', { status: 500 });
  }

  const cacheDir = path.join(dataDir, 'cache');
  const catalogPath = path.join(cacheDir, 'catalog.json');
  const iconsDir = path.join(cacheDir, 'icons');
  let activeSource = null;
  let requestId = 0;
  let activeCaptureId = 0;
  let cacheQueue = Promise.resolve();

  function enqueueCache(action) {
    const result = cacheQueue.then(action);
    cacheQueue = result.catch(() => {});
    return result;
  }

  function staleCatalog() {
    return new AppError('STALE_CATALOG', 'The catalog refreshed. Read the current snapshot.', { status: 409 });
  }

  function cancelled() {
    return new AppError('REQUEST_CANCELLED', 'The catalog request was cancelled.', { status: 499 });
  }

  function sourceChanged() {
    return new AppError('SOURCE_CHANGED', 'The download source changed. Refresh the catalog.', { status: 409 });
  }

  /** Release callers on cancellation even when a custom fetch does not observe AbortSignal. */
  async function abortable(promise, signal) {
    if (!signal) return promise;
    const abort = () => signal.reason ?? cancelled();
    let onAbort;
    try {
      const interruption = new Promise((_, reject) => {
        onAbort = () => reject(abort());
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      });
      return await Promise.race([promise, interruption]);
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  async function captureSource(expectedRevision) {
    const captureId = ++requestId;
    return coordination.read(async () => {
      const revision = coordination.sourceRevision();
      if (expectedRevision !== undefined) coordination.assertSource(expectedRevision);
      let settings;
      try {
        settings = await configStore?.loadSettings?.();
      } catch {
        throw new AppError('CONFIG_INVALID', 'Failed to read settings', { status: 500 });
      }
      coordination.assertSource(revision);
      const raw = typeof settings?.rawBaseUrl === 'string' ? settings.rawBaseUrl.trim().replace(/\/+$/, '') : '';
      if (!raw) throw new AppError('CONFIG_INVALID', 'rawBaseUrl is not configured', { status: 500 });
      const api = settings.apiBaseUrl ?? DEFAULT_API_BASE;
      const pinCommit = raw === DEFAULT_RAW_BASE && api === DEFAULT_API_BASE;
      const repo = `${raw}/${CATALOG_REPOSITORY_PATH}`;
      const base = `${repo}/${CATALOG_BRANCH}`;
      const key = JSON.stringify([base, pinCommit]);
      if (captureId < activeCaptureId && (activeSource?.key !== key || activeSource.revision !== revision)) {
        throw sourceChanged();
      }
      activeCaptureId = Math.max(activeCaptureId, captureId);
      if (activeSource?.key !== key || activeSource.revision !== revision) {
        let currentRevision = revision;
        // Direct service callers can change settings outside the HTTP settings route.
        if (activeSource?.revision === revision) {
          currentRevision = coordination.invalidateSource();
          if (expectedRevision !== undefined) coordination.assertSource(expectedRevision);
        }
        activeSource?.controller.abort(sourceChanged());
        activeSource = {
          revision: currentRevision, key, base, repo, pinCommit,
          controller: new AbortController(), coordinationSignal: coordination.sourceSignal?.(),
          snapshot: undefined, snapshotController: new AbortController(), loading: null, flight: null,
          newestRefresh: 0, failedSnapshot: null, details: new Map(),
        };
      }
      return activeSource;
    });
  }

  function assertCurrent(source) {
    coordination.assertSource(source.revision);
    if (activeSource !== source) throw sourceChanged();
  }

  async function confirmCurrent(source, signal) {
    signal?.throwIfAborted();
    assertCurrent(source);
    if (await captureSource(source.revision) !== source) throw sourceChanged();
    signal?.throwIfAborted();
  }

  function useRemote(fetcher, url, label, signal, { maxBytes, timeoutMs = REMOTE_TIMEOUT_MS } = {}) {
    const budget = AbortSignal.timeout(timeoutMs);
    const requestSignal = signal ? AbortSignal.any([signal, budget]) : budget;
    requestSignal.throwIfAborted();
    return abortable(fetcher(url, { maxBytes, timeoutMs, signal: requestSignal, fetchImpl }), requestSignal)
      .then((result) => assertRemoteOk(result, label));
  }

  // null means the file is absent (404). An inconclusive read must remain retryable.
  async function readMarkdown(url, signal) {
    try {
      const result = await useRemote(fetchText, url, 'remote text', signal, { maxBytes: MAX_MARKDOWN_BYTES });
      return normalizeTextResult(result) ?? undefined;
    } catch (error) {
      signal.throwIfAborted();
      if (isNotFoundError(error)) return null;
      logWarn(logger, 'catalog.read_failed', { url, code: errorCode(error) });
      return undefined;
    }
  }

  async function readJsonOrNull(url, signal, timeoutMs) {
    try {
      const value = unwrapJsonResult(await useRemote(fetchJson, url, 'remote JSON', signal, {
        maxBytes: MAX_MANIFEST_BYTES, timeoutMs,
      }));
      return isPlainObject(value) ? value : null;
    } catch (error) {
      signal.throwIfAborted();
      if (!isNotFoundError(error)) logWarn(logger, 'catalog.read_failed', { url, code: errorCode(error) });
      return null;
    }
  }

  function hasValidSchema(manifest) {
    return isPlainObject(manifest) && manifest.schemaVersion === 1;
  }

  function buildCatalogItem(entry, manifest, miniappManifest, { proof, contentRef, stale, fetchedAt }) {
    const metadata = extractPluginMetadata(manifest, miniappManifest, { coherent: proof === 'commit' });
    return {
      pluginId: entry.pluginId,
      author: firstString(entry.author),
      repoPath: entry.repoPath,
      zhTitle: firstString(entry.zhTitle),
      enTitle: firstString(entry.enTitle),
      zhDescription: firstString(entry.zhDescription),
      enDescription: firstString(entry.enDescription),
      zhCredit: firstString(entry.zhCredit),
      enCredit: firstString(entry.enCredit),
      zhReadme: readmeName(entry.zhReadme, null),
      enReadme: readmeName(entry.enReadme, null),
      ...metadata,
      displayName: firstString(metadata.displayName, entry.zhTitle, entry.enTitle, entry.pluginId),
      description: firstString(metadata.description, entry.zhDescription, entry.enDescription),
      authorDisplay: firstString(metadata.authorDisplay, entry.author),
      exampleQueries: stringList(manifest?.exampleQueries),
      iconPath: safeAssetPath(manifest?.icon),
      darkIconPath: safeAssetPath(manifest?.darkIcon),
      manifest,
      miniappManifest,
      permissionsProof: proof,
      hasPermissions: metadata.permissions.length > 0 ||
        (metadata.permissionsValid && metadata.unknownPermissions.length > 0),
      contentRef,
      stale,
      fetchedAt,
    };
  }

  async function readCachedCatalog(source) {
    let text;
    try {
      if ((await stat(catalogPath)).size > MAX_CACHE_BYTES) return null;
      text = await readFile(catalogPath, 'utf8');
    } catch {
      return null;
    }

    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      logWarn(logger, 'catalog.cache_unreadable', { code: errorCode(error) });
      return null;
    }
    if (!isPlainObject(parsed) || parsed.source !== source.base || !Array.isArray(parsed.items)) return null;
    if (typeof parsed.sourceKey === 'string' && parsed.sourceKey !== source.key) return null;
    const rows = parsed.items.filter((item) => {
      if (!isPlainObject(item)) return false;
      const location = parseRepoLocation(item.repoPath);
      return location !== null && location.repoPath === item.repoPath && location.pluginId === item.pluginId;
    });
    if (rows.length === 0 && parsed.items.length > 0) return null;
    const legacy = parsed.schemaVersion !== CATALOG_CACHE_SCHEMA_VERSION || rows.length !== parsed.items.length;
    const items = rows.map((item) => {
      const contentRef = !legacy && isCommit(item.contentRef) ? item.contentRef : CATALOG_BRANCH;
      const manifest = isPlainObject(item.manifest) ? item.manifest : null;
      const miniapp = !legacy && hasValidSchema(item.miniappManifest) ? item.miniappManifest : null;
      const proof = miniapp
        ? (item.permissionsProof === 'commit' && isCommit(contentRef) && manifest ? 'commit' : 'branch')
        : 'unknown';
      const metadata = buildCatalogItem(item, manifest, miniapp, {
        proof, contentRef,
        stale: legacy || item.stale !== false,
        fetchedAt: !legacy && typeof item.fetchedAt === 'string' ? item.fetchedAt : null,
      });
      return legacy ? { ...metadata, iconPath: safeAssetPath(item.iconPath) } : metadata;
    });
    return {
      items, legacy,
      lastSyncAt: typeof parsed.lastSyncAt === 'string' ? parsed.lastSyncAt : null,
      snapshotRevision: !legacy && typeof parsed.snapshotRevision === 'string'
        ? parsed.snapshotRevision
        : createHash('sha256').update(text).digest('hex'),
    };
  }

  async function loadSnapshot(source) {
    if (source.snapshot !== undefined) return source.snapshot;
    source.loading ??= readCachedCatalog(source);
    const snapshot = await source.loading;
    assertCurrent(source);
    source.snapshot ??= snapshot;
    return source.snapshot;
  }

  function warningFor(snapshot) {
    if (snapshot.legacy) return 'legacy_cache';
    const stamp = Date.parse(snapshot.lastSyncAt);
    if (!Number.isFinite(stamp) || Date.now() - stamp >= CACHE_TTL_MS) return 'cache_expired';
    if (snapshot.items.some((item) => item.stale)) return 'partial_manifest_fetch';
    return null;
  }

  function catalogResponse(source, snapshot, fromCache, staleWarning) {
    const snapshotWarning = snapshot
      ? (source.failedSnapshot === snapshot ? 'remote_fetch_failed' : warningFor(snapshot))
      : null;
    return {
      items: snapshot?.items ?? [],
      lastSyncAt: snapshot?.lastSyncAt ?? null,
      sourceRevision: source.revision,
      snapshotRevision: snapshot?.snapshotRevision ?? null,
      fromCache,
      staleWarning: staleWarning ?? snapshotWarning,
      ...(snapshot ? {} : { cacheMiss: true }),
    };
  }

  async function readCatalogRef(source, signal) {
    if (!source.pinCommit) return CATALOG_BRANCH;
    const commit = await readJsonOrNull(
      `${DEFAULT_API_BASE}/repos/${CATALOG_REPOSITORY_PATH}/commits/${CATALOG_BRANCH}`, signal, REF_TIMEOUT_MS,
    );
    return isCommit(commit?.sha) ? commit.sha.toLowerCase() : CATALOG_BRANCH;
  }

  async function readCatalogTables(source, ref, signal) {
    const base = `${source.repo}/${ref}`;
    const [zh, en] = await Promise.all([
      readMarkdown(`${base}/${DEFAULT_ZH_README}`, signal),
      readMarkdown(`${base}/${DEFAULT_EN_README}`, signal),
    ]);
    // A partial table cannot distinguish a removed plugin from missing data.
    const zhEntries = readCatalogTable(zh);
    const enEntries = readCatalogTable(en);
    return zhEntries === null || enEntries === null ? null : mergeCatalogEntries(zhEntries, enEntries);
  }

  async function fetchManifestPair(entry, source, ref, signal) {
    const repoUrl = `${source.repo}/${ref}/${entry.repoPath}`;
    const [pluginJson, miniappJson] = await Promise.all([
      readJsonOrNull(`${repoUrl}/${PLUGIN_MANIFEST_PATH}`, signal),
      readJsonOrNull(`${repoUrl}/${MINIAPP_MANIFEST_PATH}`, signal),
    ]);
    return {
      manifest: hasValidSchema(pluginJson) || firstString(pluginJson?.version) ? pluginJson : null,
      miniapp: hasValidSchema(miniappJson) ? miniappJson : null,
    };
  }

  async function hydrateItems(entries, source, ref, cache, signal) {
    const previousByRepo = new Map(cache?.items.map((item) => [item.repoPath, item]));
    let bytes = 0;
    return mapWithConcurrency(entries, HYDRATE_CONCURRENCY, async (entry) => {
      signal.throwIfAborted();
      const { manifest, miniapp } = await fetchManifestPair(entry, source, ref, signal);
      const previous = previousByRepo.get(entry.repoPath);
      const stale = !manifest || !miniapp;
      const item = !manifest && !miniapp && previous
        ? buildCatalogItem(entry, previous.manifest, previous.miniappManifest, {
          proof: previous.permissionsProof, contentRef: previous.contentRef, stale, fetchedAt: previous.fetchedAt,
        })
        : buildCatalogItem(entry, manifest ?? previous?.manifest ?? null, miniapp, {
          proof: miniapp ? (manifest && isCommit(ref) ? 'commit' : 'branch') : 'unknown',
          contentRef: manifest ? ref : previous?.contentRef ?? ref,
          stale,
          fetchedAt: stale ? previous?.fetchedAt ?? null : new Date().toISOString(),
        });
      bytes += Buffer.byteLength(JSON.stringify(item)) + 1;
      if (bytes > MAX_CACHE_BYTES) {
        throw new AppError('DOWNLOAD_FAILED', 'The community catalog exceeds the byte limit', { status: 502 });
      }
      return item;
    });
  }

  /** Stage the data before the final generation check and publish with an atomic rename. */
  async function writeCache(file, bytes, guard) {
    const dir = path.dirname(file);
    const temporary = path.join(dir, `.tmp-${randomUUID()}`);
    try {
      await mkdir(dir, { recursive: true });
      await writeFile(temporary, bytes, { mode: 0o600 });
      guard();
      renameSync(temporary, file);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
  }

  function assertFlight(source, flight) {
    flight.controller.signal.throwIfAborted();
    assertCurrent(source);
    if (source.flight !== flight) throw staleCatalog();
  }

  async function syncCatalog(source, flight, cache) {
    const cancellation = AbortSignal.any([sourceSignal(source), flight.controller.signal]);
    const signal = AbortSignal.any([cancellation, AbortSignal.timeout(SYNC_TIMEOUT_MS)]);
    try {
      let ref = await readCatalogRef(source, signal);
      let entries = await readCatalogTables(source, ref, signal);
      if (entries === null && ref !== CATALOG_BRANCH) {
        ref = CATALOG_BRANCH;
        entries = await readCatalogTables(source, ref, signal);
      }
      if (entries === null) {
        throw new AppError('DOWNLOAD_FAILED', 'Failed to read the complete community catalog', { status: 502 });
      }
      if (entries.length > MAX_CATALOG_ITEMS) {
        throw new AppError('DOWNLOAD_FAILED', 'The community catalog contains too many entries', { status: 502 });
      }
      const items = await hydrateItems(entries, source, ref, cache, signal);
      const snapshot = { items, lastSyncAt: new Date().toISOString(), snapshotRevision: randomUUID(), legacy: false };
      await confirmCurrent(source, signal);
      await enqueueCache(async () => {
        const guard = () => {
          signal.throwIfAborted();
          assertFlight(source, flight);
        };
        guard();
        try {
          const diskCache = {
            ...snapshot, schemaVersion: CATALOG_CACHE_SCHEMA_VERSION, source: source.base, sourceKey: source.key,
          };
          const bytes = JSON.stringify(diskCache);
          if (Buffer.byteLength(bytes) > MAX_CACHE_BYTES) {
            throw new Error('Catalog cache exceeds the byte limit');
          }
          await writeCache(catalogPath, bytes, guard);
        } catch (error) {
          guard();
          logWarn(logger, 'catalog.cache_write_failed', { code: errorCode(error) });
        }
        guard();
        source.snapshotController.abort(staleCatalog());
        source.snapshotController = new AbortController();
        source.snapshot = snapshot;
        source.failedSnapshot = null;
        source.details.clear();
      });
      return catalogResponse(source, snapshot, false);
    } catch (error) {
      cancellation.throwIfAborted();
      assertFlight(source, flight);
      if (error instanceof AppError && error.status === 409) throw error;
      if (cache) {
        source.failedSnapshot = cache;
        logWarn(logger, 'catalog.remote_failed', { code: errorCode(error) });
        return catalogResponse(source, cache, true, 'remote_fetch_failed');
      }
      if (error instanceof AppError) throw error;
      throw new AppError('DOWNLOAD_FAILED', 'Failed to fetch community catalog', { status: 502 });
    }
  }

  async function subscribe(source, flight, signal) {
    flight.subscribers += 1;
    try {
      return await abortable(flight.promise, signal);
    } finally {
      flight.subscribers -= 1;
      if (source.flight === flight && flight.subscribers === 0) {
        source.flight = null;
        flight.controller.abort(cancelled());
      }
    }
  }

  async function getCatalog({ refresh = false, cacheOnly = false, signal, sourceRevision } = {}) {
    const id = ++requestId;
    signal?.throwIfAborted();
    const source = await captureSource(sourceRevision);
    signal?.throwIfAborted();
    if (refresh && !cacheOnly) {
      if (id < source.newestRefresh) throw staleCatalog();
      source.newestRefresh = id;
      source.flight?.controller.abort(staleCatalog());
      source.flight = null;
    }
    const cache = await loadSnapshot(source);
    assertCurrent(source);
    signal?.throwIfAborted();
    if (cacheOnly) return catalogResponse(source, cache, true);
    if (refresh && id < source.newestRefresh) throw staleCatalog();
    const warning = cache && warningFor(cache);
    if (!refresh && cache && source.failedSnapshot !== cache && warning !== 'legacy_cache' && warning !== 'cache_expired') {
      return catalogResponse(source, cache, true);
    }
    if (!source.flight) {
      const flight = { controller: new AbortController(), subscribers: 0, promise: null };
      source.flight = flight;
      flight.promise = syncCatalog(source, flight, cache).finally(() => {
        if (source.flight === flight) source.flight = null;
      });
    }
    return subscribe(source, source.flight, signal);
  }

  async function locateItem(pluginId, { sourceRevision, snapshotRevision, signal } = {}) {
    if (typeof pluginId !== 'string' || !isValidPluginId(pluginId)) {
      throw new AppError('INVALID_PLUGIN_ID', 'Invalid plugin id', { status: 400 });
    }
    signal?.throwIfAborted();
    const source = await captureSource(sourceRevision);
    let snapshot = await loadSnapshot(source);
    // Older direct callers may ask for an asset before requesting the catalog.
    if (!snapshot && sourceRevision === undefined && snapshotRevision === undefined) {
      await getCatalog({ signal, sourceRevision: source.revision });
      snapshot = source.snapshot;
    }
    assertCurrent(source);
    signal?.throwIfAborted();
    if (snapshotRevision !== undefined && snapshotRevision !== snapshot?.snapshotRevision) throw staleCatalog();
    const item = snapshot?.items.find((entry) => entry.pluginId === pluginId);
    if (!item) throw new AppError('PLUGIN_NOT_FOUND', 'Plugin not found in catalog', { status: 404 });
    return { source, snapshot, item };
  }

  function assertSnapshot(source, snapshot, signal) {
    signal?.throwIfAborted();
    assertCurrent(source);
    if (snapshot !== source.snapshot) throw staleCatalog();
  }

  function itemBase(source, item) {
    const ref = isCommit(item.contentRef) ? item.contentRef : CATALOG_BRANCH;
    return `${source.repo}/${ref}/${item.repoPath}`;
  }

  function detailPayload(source, snapshot, item, zh, en, readmeLoaded) {
    const manifest = item.manifest;
    const zhDataAndAccess = firstSection(zh, ZH_DATA_SECTIONS);
    const enDataAndAccess = firstSection(en, EN_DATA_SECTIONS);
    const zhTestedEnv = firstSection(zh, ZH_TESTED_SECTIONS);
    const enTestedEnv = firstSection(en, EN_TESTED_SECTIONS);
    return {
      sourceRevision: source.revision,
      snapshotRevision: snapshot.snapshotRevision,
      item,
      manifest,
      miniappManifest: item.miniappManifest,
      capabilities: {
        skills: stringList(manifest?.skills),
        mcpServers: stringList(manifest?.mcpServers),
        agents: stringList(manifest?.agents),
        hooks: stringList(manifest?.hooks),
        hostBindings: stringList(manifest?.hostBindings),
        apps: stringList(manifest?.apps),
      },
      permissions: item.permissions,
      minHostVersion: item.minHostVersion,
      readmeLoaded,
      readme: {
        zh,
        en,
        dataAndAccessSection: zhDataAndAccess ?? enDataAndAccess,
        testedEnvSection: zhTestedEnv ?? enTestedEnv,
        sections: {
          zh: { dataAndAccess: zhDataAndAccess, testedEnv: zhTestedEnv },
          en: { dataAndAccess: enDataAndAccess, testedEnv: enTestedEnv },
        },
      },
    };
  }

  function readmeName(name, fallback) {
    return typeof name === 'string' && SAFE_PATH_SEGMENT.test(name) && !name.endsWith('.') ? name : fallback;
  }

  function sourceSignal(source, signal) {
    const signals = [source.controller.signal];
    if (source.coordinationSignal) signals.push(source.coordinationSignal);
    if (signal) signals.push(signal);
    return AbortSignal.any(signals);
  }

  async function getPluginDetail(pluginId, options = {}) {
    const { source, snapshot, item } = await locateItem(pluginId, options);
    const signal = AbortSignal.any([sourceSignal(source, options.signal), source.snapshotController.signal]);
    assertSnapshot(source, snapshot, signal);
    const cached = source.details.get(pluginId);
    if (cached?.readmeLoaded) return cached;
    if (options.cacheOnly) return cached ?? detailPayload(source, snapshot, item, null, null, false);

    const base = itemBase(source, item);
    const [zh, en] = await Promise.all([
      cached?.readme.zh ?? readMarkdown(`${base}/${readmeName(item.zhReadme, DEFAULT_ZH_README)}`, signal),
      cached?.readme.en ?? readMarkdown(`${base}/${readmeName(item.enReadme, DEFAULT_EN_README)}`, signal),
    ]);
    await confirmCurrent(source, signal);
    assertSnapshot(source, snapshot, signal);
    // Another drawer may have completed one or both downloads while this request was pending.
    const latest = source.details.get(pluginId);
    if (latest?.readmeLoaded) return latest;
    const zhText = latest?.readme.zh ?? zh;
    const enText = latest?.readme.en ?? en;
    const complete = zhText !== undefined && enText !== undefined;
    const detail = detailPayload(source, snapshot, item, zhText ?? null, enText ?? null, complete);
    if (!latest && source.details.size >= MAX_DETAIL_CACHE_ENTRIES) {
      source.details.delete(source.details.keys().next().value);
    }
    source.details.set(pluginId, detail);
    return detail;
  }

  async function pruneIconCache() {
    const files = (await readdir(iconsDir)).filter((name) => /^[a-f0-9]{64}\.(?:png|jpe?g|webp)$/.test(name));
    if (files.length <= MAX_ICON_CACHE_ENTRIES) return;
    const ages = await Promise.all(files.map(async (name) => {
      const file = path.join(iconsDir, name);
      return { file, stamp: (await stat(file)).mtimeMs };
    }));
    ages.sort((left, right) => right.stamp - left.stamp);
    await Promise.all(ages.slice(MAX_ICON_CACHE_ENTRIES).map(({ file }) => rm(file, { force: true })));
  }

  async function getPluginIcon(pluginId, options = {}) {
    const { source, snapshot, item } = await locateItem(pluginId, options);
    const signal = AbortSignal.any([sourceSignal(source, options.signal), source.snapshotController.signal]);
    assertSnapshot(source, snapshot, signal);
    const iconPath = safeAssetPath(item.iconPath);
    if (!iconPath) return null;

    const extension = path.extname(iconPath).toLowerCase();
    const contentType = ICON_CONTENT_TYPES[extension];
    const key = createHash('sha256')
      .update(JSON.stringify([source.key, snapshot.snapshotRevision, item.repoPath, iconPath, item.version]))
      .digest('hex');
    const cachedIconPath = path.join(iconsDir, `${key}${extension}`);
    const existing = await readFile(cachedIconPath).catch(() => null);
    assertSnapshot(source, snapshot, signal);
    if (existing?.length > 0 && existing.length <= MAX_ICON_BYTES) return { buffer: existing, contentType };

    let result;
    try {
      result = await useRemote(fetchBuffer, `${itemBase(source, item)}/${iconPath}`, 'plugin icon', signal, {
        maxBytes: MAX_ICON_BYTES,
      });
    } catch (error) {
      signal.throwIfAborted();
      if (isNotFoundError(error)) {
        await confirmCurrent(source, signal);
        assertSnapshot(source, snapshot, signal);
        return null;
      }
      throw new AppError('DOWNLOAD_FAILED', 'Failed to fetch plugin icon', { status: 502 });
    }

    const normalized = normalizeBufferResult(result, contentType);
    if (!normalized) throw new AppError('DOWNLOAD_FAILED', 'Failed to fetch plugin icon', { status: 502 });
    await confirmCurrent(source, signal);
    const guard = () => assertSnapshot(source, snapshot, signal);
    await enqueueCache(async () => {
      guard();
      try {
        await writeCache(cachedIconPath, normalized.buffer, guard);
        await pruneIconCache();
      } catch (error) {
        guard();
        logWarn(logger, 'catalog.icon_cache_write_failed', { pluginId, code: errorCode(error) });
      }
    });
    guard();
    return normalized;
  }

  async function clearCache() {
    await enqueueCache(() => coordination.write(async () => {
      await rm(cacheDir, { recursive: true, force: true });
      coordination.invalidateSource();
      activeSource?.controller.abort(sourceChanged());
      activeSource = null;
    }));
  }

  return { getCatalog, getPluginDetail, getPluginIcon, clearCache };
}
