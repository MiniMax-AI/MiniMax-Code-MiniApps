/**
 * Community catalog service for the MiniApp Market.
 *
 * The community repository publishes one Markdown table per language inside its README:
 * the Chinese table lives in README.zh-CN.md and the English table in README.md, both wrapped in
 * HTML comment markers. This module reads those tables, merges them by plugin id, hydrates each
 * entry from its Plugin manifest (`.minimax-plugin/plugin.json`) and Mini App manifest
 * (`miniapp/miniapp.json`), and keeps a JSON cache plus a small icon cache under `<dataDir>/cache`.
 *
 * Remote locations are always derived from `settings.rawBaseUrl`; a request never targets a host
 * taken from catalog content, and an icon is only ever read from the entry's own repository path.
 *
 * The pure helpers (parseCatalogTable, mergeBilingualCatalog, normalizePermissions,
 * computeMinHostVersion, extractMarkdownSection) carry no I/O so they can be unit tested alone.
 */

import { mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';

import { AppError, fetchBuffer, fetchJson, fetchText } from './http-utils.mjs';
import { atomicWriteFile, isValidAuthor, isValidPluginId } from './config.mjs';

/** A cached catalog younger than this is served without contacting the community repository. */
export const CACHE_TTL_MS = 15 * 60 * 1000;

const CATALOG_START_MARKER = '<!-- miniapps-catalog:start -->';
const CATALOG_END_MARKER = '<!-- miniapps-catalog:end -->';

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
const MAX_ICON_BYTES = 2 * 1024 * 1024;

const HYDRATE_CONCURRENCY = 8;

/** Lowercase extension to content type. Only these extensions may be served as an icon. */
const ICON_CONTENT_TYPES = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
});

const SAFE_PATH_SEGMENT = /^[A-Za-z0-9._-]+$/;

const FIXED_RISK = Object.freeze({
  'agent:run': 'high',
  'session:read': 'high',
  'tool:call': 'high',
  'device:microphone': 'high',
  'device:camera': 'high',
  'device:notifications': 'medium',
  'host:navigation.read': 'low',
});

const DOMAIN_RISK = Object.freeze({
  agent: 'high',
  session: 'high',
  tool: 'high',
  device: 'medium',
  host: 'low',
  connector: 'medium',
});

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
  return cells.map((cell) => unescapeCell(cell.trim()));
}

/** True for a table separator row such as `| --- | :--: |`. */
function isSeparatorRow(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|')) return false;
  if (!trimmed.includes('-')) return false;
  return /^\|?[\s:|-]+\|?$/.test(trimmed);
}

/** Extracts `[text](target)` from a cell, or null when the cell carries no link. */
function parseCellLink(cell) {
  const match = /^\s*\[((?:\\.|[^\]\\])*)\]\(\s*<?([^)>\s]*)>?\s*\)/.exec(cell ?? '');
  if (!match) return null;
  return { text: unescapeCell(match[1]).trim(), target: match[2] };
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
  if (typeof markdown !== 'string' || !markdown) return [];

  const startIndex = markdown.indexOf(CATALOG_START_MARKER);
  if (startIndex < 0) return [];
  const bodyStart = startIndex + CATALOG_START_MARKER.length;
  const endIndex = markdown.indexOf(CATALOG_END_MARKER, bodyStart);
  if (endIndex < 0) return [];

  const lines = markdown
    .slice(bodyStart, endIndex)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('|'));

  const entries = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (isSeparatorRow(line)) continue;
    const nextLine = lines[index + 1];
    if (nextLine !== undefined && isSeparatorRow(nextLine)) continue; // header row

    const cells = splitTableRow(line);
    if (cells.length === 0) continue;

    const link = parseCellLink(cells[0]);
    if (!link) continue;
    const location = parseRepoLocation(link.target);
    if (!location) continue;

    entries.push({
      title: link.text,
      description: cells[1] ?? '',
      credit: cells[2] ?? '',
      author: location.author,
      pluginId: location.pluginId,
      repoPath: location.repoPath,
      readmeFile: location.readmeFile,
    });
  }

  return entries;
}

/**
 * Merges the Chinese and English tables into one entry per plugin id, keeping the Chinese order
 * first and appending entries that only the English table lists.
 *
 * @param {string} zhMarkdown
 * @param {string} enMarkdown
 */
export function mergeBilingualCatalog(zhMarkdown, enMarkdown) {
  const zhEntries = parseCatalogTable(zhMarkdown);
  const enEntries = parseCatalogTable(enMarkdown);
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
// Permissions and minimum client version
// ---------------------------------------------------------------------------

function riskFor(domain, item) {
  return FIXED_RISK[`${domain}:${item}`] ?? DOMAIN_RISK[domain] ?? 'medium';
}

function connectorProviders(hostConnectorAccess) {
  if (Array.isArray(hostConnectorAccess)) return stringList(hostConnectorAccess);
  if (isPlainObject(hostConnectorAccess)) return stringList(hostConnectorAccess.providers);
  return [];
}

/**
 * Normalises both the 3.1.20 `permissions` object and the legacy `<3.1.20` `*Access` fields into
 * one list of `{ domain, item, id, risk }` entries, in a stable domain order.
 *
 * @param {unknown} miniappJson
 * @returns {Array<{ domain: string, item: string, id: string, risk: 'high' | 'medium' | 'low' }>}
 */
export function normalizePermissions(miniappJson) {
  const manifest = isPlainObject(miniappJson) ? miniappJson : {};
  const declared = isPlainObject(manifest.permissions) ? manifest.permissions : {};

  const legacyAgent = stringList(manifest.agentAccess);
  const legacyTool = stringList(manifest.toolAccess);
  const legacyDevice = stringList(manifest.deviceAccess);
  const legacyHost = stringList(manifest.hostAccess);
  const legacyConnector = connectorProviders(manifest.hostConnectorAccess);

  const agentItems = stringList(declared.agent);
  const sessionItems = stringList(declared.session);
  const toolItems = stringList(declared.tool);
  const deviceItems = stringList(declared.device);
  const hostItems = stringList(declared.host);
  const connectorItems = stringList(declared.connector);

  const entries = [];
  const push = (domain, item) => {
    const id = `${domain}:${item}`;
    if (entries.some((entry) => entry.id === id)) return;
    entries.push({ domain, item, id, risk: riskFor(domain, item) });
  };

  if (agentItems.includes('run') || legacyAgent.includes('session.run')) push('agent', 'run');
  if (sessionItems.includes('read') || legacyAgent.includes('session.read')) push('session', 'read');
  if (toolItems.includes('call') || legacyTool.includes('call')) push('tool', 'call');
  for (const item of deviceItems.length > 0 ? deviceItems : legacyDevice) push('device', item);
  for (const item of hostItems.length > 0 ? hostItems : legacyHost) push('host', item);
  for (const provider of connectorItems.length > 0 ? connectorItems : legacyConnector) {
    push('connector', provider);
  }

  return entries;
}

function parseVersion(value) {
  if (typeof value !== 'string') return null;
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(value.trim());
  if (!match) return null;
  return {
    numbers: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

function compareVersions(left, right) {
  const a = typeof left === 'string' ? parseVersion(left) : left;
  const b = typeof right === 'string' ? parseVersion(right) : right;
  if (!a || !b) return 0;
  for (let index = 0; index < 3; index += 1) {
    if (a.numbers[index] !== b.numbers[index]) return a.numbers[index] < b.numbers[index] ? -1 : 1;
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;
  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const leftPart = a.prerelease[index];
    const rightPart = b.prerelease[index];
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;
    const leftNumeric = /^\d+$/.test(leftPart);
    const rightNumeric = /^\d+$/.test(rightPart);
    if (leftNumeric && rightNumeric) {
      if (Number(leftPart) !== Number(rightPart)) return Number(leftPart) < Number(rightPart) ? -1 : 1;
      continue;
    }
    if (leftNumeric) return -1;
    if (rightNumeric) return 1;
    if (leftPart !== rightPart) return leftPart < rightPart ? -1 : 1;
  }
  return 0;
}

function normalizeVersionBound(value) {
  if (typeof value !== 'string') return null;
  const cleaned = value.trim().replace(/^[<>=~^v\s]+/, '');
  if (!cleaned) return null;
  return parseVersion(cleaned) ? cleaned : null;
}

/**
 * Computes the effective minimum MiniMax Code version for a package, per
 * `docs/package-contract.md`: the highest bound implied by what the manifests declare, or null
 * when nothing raises it.
 *
 * @param {unknown} miniappJson
 * @param {unknown} pluginJson
 * @returns {string | null}
 */
export function computeMinHostVersion(miniappJson, pluginJson) {
  const manifest = isPlainObject(miniappJson) ? miniappJson : {};
  const plugin = isPlainObject(pluginJson) ? pluginJson : {};

  const candidates = [];
  const add = (version) => {
    if (typeof version === 'string' && parseVersion(version)) candidates.push(version);
  };

  add(normalizeVersionBound(manifest.engines?.mcode));

  if (isPlainObject(manifest.permissions)) add('3.1.20');
  if (Array.isArray(manifest.fileHandlers) && manifest.fileHandlers.length > 0) add('3.1.18');
  if (isPlainObject(manifest.surface?.widget)) add('3.1.15');

  const hostAccess = stringList(manifest.hostAccess);
  if (hostAccess.length > 0) add('3.1.11');

  const deviceAccess = stringList(manifest.deviceAccess);
  if (deviceAccess.includes('camera') || deviceAccess.includes('notifications')) add('3.1.9');

  const agentAccess = stringList(manifest.agentAccess);
  const toolAccess = stringList(manifest.toolAccess);
  if (
    isPlainObject(manifest.engines) ||
    toolAccess.length > 0 ||
    deviceAccess.length > 0 ||
    agentAccess.includes('session.read')
  ) {
    add('3.1.6');
  }

  const agents = stringList(plugin.agents);
  const hostConnectorAccess = manifest.hostConnectorAccess;
  const hasAgentConcurrency =
    typeof manifest.agentConcurrency === 'number' && Number.isFinite(manifest.agentConcurrency);
  if (
    agents.length > 0 ||
    isPlainObject(manifest.surface?.window) ||
    hasAgentConcurrency ||
    agentAccess.length > 0 ||
    (hostConnectorAccess !== undefined && hostConnectorAccess !== null)
  ) {
    add('3.1.2');
  }

  let highest = null;
  for (const candidate of candidates) {
    if (highest === null || compareVersions(candidate, highest) > 0) highest = candidate;
  }
  return highest;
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
export function createCatalogService({ dataDir, configStore, logger, fetchImpl = globalThis.fetch } = {}) {
  if (typeof dataDir !== 'string' || !dataDir) {
    throw new AppError('CONFIG_INVALID', 'A data directory is required', { status: 500 });
  }

  const cacheDir = path.join(dataDir, 'cache');
  const catalogPath = path.join(cacheDir, 'catalog.json');
  const iconsDir = path.join(cacheDir, 'icons');

  let inflightCatalog = null;

  function remoteOptions(signal, extra = {}) {
    const options = { ...extra };
    if (signal) options.signal = signal;
    if (typeof fetchImpl === 'function' && fetchImpl !== globalThis.fetch) options.fetchImpl = fetchImpl;
    return options;
  }

  /** `${rawBaseUrl}/MiniMax-AI/MiniMax-Code-MiniApps/main` without a duplicated slash. */
  async function resolveRawBase() {
    let settings;
    try {
      settings = await configStore?.loadSettings?.();
    } catch (error) {
      throw new AppError('CONFIG_INVALID', 'Failed to read settings', { status: 500 });
    }
    const rawBaseUrl = typeof settings?.rawBaseUrl === 'string' ? settings.rawBaseUrl.trim() : '';
    if (!rawBaseUrl) {
      throw new AppError('CONFIG_INVALID', 'rawBaseUrl is not configured', { status: 500 });
    }
    const base = rawBaseUrl.replace(/\/+$/, '');
    return `${base}/${CATALOG_REPOSITORY_PATH}/${CATALOG_BRANCH}`;
  }

  async function readTextOrNull(url, signal) {
    try {
      const result = assertRemoteOk(
        await fetchText(url, remoteOptions(signal, { maxBytes: MAX_MARKDOWN_BYTES })),
        'remote text',
      );
      return normalizeTextResult(result);
    } catch (error) {
      if (!isNotFoundError(error)) logWarn(logger, 'catalog.read_failed', { url, code: errorCode(error) });
      return null;
    }
  }

  async function readJsonOrNull(url, signal) {
    try {
      const result = assertRemoteOk(
        await fetchJson(url, remoteOptions(signal, { maxBytes: MAX_MANIFEST_BYTES })),
        'remote JSON',
      );
      const value = unwrapJsonResult(result);
      return isPlainObject(value) ? value : null;
    } catch (error) {
      if (!isNotFoundError(error)) logWarn(logger, 'catalog.read_failed', { url, code: errorCode(error) });
      return null;
    }
  }

  async function readCachedCatalog() {
    let text;
    try {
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

    if (!isPlainObject(parsed) || !Array.isArray(parsed.items)) return null;
    const items = parsed.items.filter(
      (item) => isPlainObject(item) && typeof item.pluginId === 'string' && typeof item.repoPath === 'string',
    );
    const lastSyncAt = typeof parsed.lastSyncAt === 'string' ? parsed.lastSyncAt : null;
    return { lastSyncAt, items };
  }

  function isFresh(cache) {
    if (!cache || typeof cache.lastSyncAt !== 'string') return false;
    const stamp = Date.parse(cache.lastSyncAt);
    if (!Number.isFinite(stamp)) return false;
    return Date.now() - stamp < CACHE_TTL_MS;
  }

  function buildCatalogItem(entry, manifest, miniappManifest, previous) {
    const permissions = normalizePermissions(miniappManifest);
    const computedMinVersion = computeMinHostVersion(miniappManifest, manifest);
    const minHostVersion =
      computedMinVersion ??
      (typeof previous?.minHostVersion === 'string' ? previous.minHostVersion : null);

    const iconPath =
      safeAssetPath(manifest?.icon) ?? (manifest ? null : safeAssetPath(previous?.iconPath));
    const darkIconPath =
      safeAssetPath(manifest?.darkIcon) ?? (manifest ? null : safeAssetPath(previous?.darkIconPath));

    const exampleQueries = stringList(manifest?.exampleQueries);
    const fallbackQueries = stringList(previous?.exampleQueries);

    return {
      pluginId: entry.pluginId,
      author: entry.author,
      repoPath: entry.repoPath,
      zhTitle: entry.zhTitle,
      enTitle: entry.enTitle,
      zhDescription: entry.zhDescription,
      enDescription: entry.enDescription,
      zhCredit: entry.zhCredit,
      enCredit: entry.enCredit,
      zhReadme: entry.zhReadme,
      enReadme: entry.enReadme,
      displayName: firstString(manifest?.displayName, entry.zhTitle, entry.enTitle, entry.pluginId),
      version: firstString(manifest?.version, previous?.version),
      category: firstString(manifest?.category, previous?.category),
      authorDisplay: firstString(manifest?.author, previous?.authorDisplay, entry.author),
      description: firstString(
        manifest?.description,
        entry.zhDescription,
        entry.enDescription,
        previous?.description,
      ),
      exampleQueries: exampleQueries.length > 0 ? exampleQueries : fallbackQueries,
      iconPath,
      darkIconPath,
      minHostVersion,
      permissions,
      hasPermissions: permissions.length > 0,
      capabilities: {
        skillsCount: stringList(manifest?.skills).length,
        mcpServersCount: stringList(manifest?.mcpServers).length,
        agentsCount: stringList(manifest?.agents).length,
        appsCount: stringList(manifest?.apps).length,
        hooksCount: stringList(manifest?.hooks).length,
        bindingsCount: stringList(manifest?.hostBindings).length,
      },
      manifest: manifest ?? null,
      miniappManifest: miniappManifest ?? null,
    };
  }

  async function hydrateItems(merged, base, cache, signal) {
    const previousById = new Map();
    for (const item of cache?.items ?? []) {
      if (isPlainObject(item) && typeof item.pluginId === 'string') previousById.set(item.pluginId, item);
    }

    return mapWithConcurrency(merged, HYDRATE_CONCURRENCY, async (entry) => {
      const previous = previousById.get(entry.pluginId) ?? null;
      const repoUrl = `${base}/${entry.repoPath}`;
      const [pluginJson, miniappJson] = await Promise.all([
        readJsonOrNull(`${repoUrl}/${PLUGIN_MANIFEST_PATH}`, signal),
        readJsonOrNull(`${repoUrl}/${MINIAPP_MANIFEST_PATH}`, signal),
      ]);

      const manifest = pluginJson ?? (isPlainObject(previous?.manifest) ? previous.manifest : null);
      const miniappManifest =
        miniappJson ?? (isPlainObject(previous?.miniappManifest) ? previous.miniappManifest : null);

      return buildCatalogItem(entry, manifest, miniappManifest, previous);
    });
  }

  async function syncCatalog(cache, signal) {
    try {
      const base = await resolveRawBase();
      const [zhText, enText] = await Promise.all([
        readTextOrNull(`${base}/${DEFAULT_ZH_README}`, signal),
        readTextOrNull(`${base}/${DEFAULT_EN_README}`, signal),
      ]);

      if (zhText === null && enText === null) {
        throw new AppError('DOWNLOAD_FAILED', 'Failed to fetch community catalog', { status: 502 });
      }

      const merged = mergeBilingualCatalog(zhText ?? '', enText ?? '');
      const items = await hydrateItems(merged, base, cache, signal);
      const lastSyncAt = new Date().toISOString();

      try {
        await mkdir(cacheDir, { recursive: true });
        await atomicWriteFile(catalogPath, `${JSON.stringify({ lastSyncAt, items }, null, 2)}\n`);
      } catch (error) {
        logWarn(logger, 'catalog.cache_write_failed', { code: errorCode(error) });
      }

      return { lastSyncAt, fromCache: false, items };
    } catch (error) {
      if (cache && cache.items.length > 0) {
        logWarn(logger, 'catalog.remote_failed', { code: errorCode(error) });
        return {
          lastSyncAt: cache.lastSyncAt,
          fromCache: true,
          staleWarning: 'remote_fetch_failed',
          items: cache.items,
        };
      }
      if (error instanceof AppError) throw error;
      throw new AppError('DOWNLOAD_FAILED', 'Failed to fetch community catalog', { status: 502 });
    }
  }

  /**
   * Returns the catalog, from cache when it is young enough and `refresh` is not set.
   *
   * @param {{ refresh?: boolean, signal?: AbortSignal }} [options]
   */
  async function getCatalog({ refresh = false, signal } = {}) {
    const cache = await readCachedCatalog();
    if (!refresh && cache && cache.items.length > 0 && isFresh(cache)) {
      return { lastSyncAt: cache.lastSyncAt, fromCache: true, items: cache.items };
    }

    if (inflightCatalog) return inflightCatalog;

    inflightCatalog = (async () => {
      try {
        return await syncCatalog(cache, signal);
      } finally {
        inflightCatalog = null;
      }
    })();

    return inflightCatalog;
  }

  function assertPluginId(pluginId) {
    if (typeof pluginId !== 'string' || !isValidPluginId(pluginId)) {
      throw new AppError('INVALID_PLUGIN_ID', 'Invalid plugin id', { status: 400 });
    }
    return pluginId;
  }

  async function findCatalogItem(pluginId, signal) {
    const catalog = await getCatalog({ refresh: false, signal });
    return catalog.items.find((item) => item.pluginId === pluginId) ?? null;
  }

  async function getPluginDetail(pluginId, { signal } = {}) {
    const id = assertPluginId(pluginId);
    const item = await findCatalogItem(id, signal);
    if (!item) throw new AppError('PLUGIN_NOT_FOUND', 'Plugin not found in catalog', { status: 404 });

    const base = await resolveRawBase();
    const repoUrl = `${base}/${item.repoPath}`;

    let manifest = isPlainObject(item.manifest) ? item.manifest : null;
    let miniappManifest = isPlainObject(item.miniappManifest) ? item.miniappManifest : null;
    if (!manifest || !miniappManifest) {
      const [fetchedManifest, fetchedMiniapp] = await Promise.all([
        manifest ? Promise.resolve(null) : readJsonOrNull(`${repoUrl}/${PLUGIN_MANIFEST_PATH}`, signal),
        miniappManifest ? Promise.resolve(null) : readJsonOrNull(`${repoUrl}/${MINIAPP_MANIFEST_PATH}`, signal),
      ]);
      manifest = manifest ?? fetchedManifest;
      miniappManifest = miniappManifest ?? fetchedMiniapp;
    }

    const zhName = typeof item.zhReadme === 'string' && item.zhReadme ? item.zhReadme : DEFAULT_ZH_README;
    const enName = typeof item.enReadme === 'string' && item.enReadme ? item.enReadme : DEFAULT_EN_README;
    const [zh, en] = await Promise.all([
      readTextOrNull(`${repoUrl}/${zhName}`, signal),
      readTextOrNull(`${repoUrl}/${enName}`, signal),
    ]);

    const zhDataAndAccess = firstSection(zh, ZH_DATA_SECTIONS);
    const enDataAndAccess = firstSection(en, EN_DATA_SECTIONS);
    const zhTestedEnv = firstSection(zh, ZH_TESTED_SECTIONS);
    const enTestedEnv = firstSection(en, EN_TESTED_SECTIONS);

    const dataAndAccessSection = zhDataAndAccess ?? enDataAndAccess;
    const testedEnvSection = zhTestedEnv ?? enTestedEnv;

    return {
      item,
      manifest,
      miniappManifest,
      capabilities: {
        skills: stringList(manifest?.skills),
        mcpServers: stringList(manifest?.mcpServers),
        agents: stringList(manifest?.agents),
        hooks: stringList(manifest?.hooks),
        hostBindings: stringList(manifest?.hostBindings),
        apps: stringList(manifest?.apps),
      },
      permissions: Array.isArray(item.permissions) ? item.permissions : normalizePermissions(miniappManifest),
      minHostVersion: item.minHostVersion ?? computeMinHostVersion(miniappManifest, manifest),
      readme: {
        zh,
        en,
        dataAndAccessSection,
        testedEnvSection,
        sections: {
          zh: { dataAndAccess: zhDataAndAccess, testedEnv: zhTestedEnv },
          en: { dataAndAccess: enDataAndAccess, testedEnv: enTestedEnv },
        },
      },
    };
  }

  async function getPluginIcon(pluginId, { signal } = {}) {
    const id = assertPluginId(pluginId);
    const item = await findCatalogItem(id, signal);
    if (!item) throw new AppError('PLUGIN_NOT_FOUND', 'Plugin not found in catalog', { status: 404 });

    const iconPath = safeAssetPath(item.iconPath);
    if (!iconPath) return null;

    const extension = path.extname(iconPath).toLowerCase();
    const contentType = ICON_CONTENT_TYPES[extension];
    const cachedIconPath = path.join(iconsDir, `${id}${extension}`);

    let cachedBuffer = null;
    try {
      cachedBuffer = await readFile(cachedIconPath);
    } catch {
      cachedBuffer = null;
    }
    if (cachedBuffer && cachedBuffer.length > 0) return { buffer: cachedBuffer, contentType };

    const base = await resolveRawBase();
    let result;
    try {
      result = assertRemoteOk(
        await fetchBuffer(
          `${base}/${item.repoPath}/${iconPath}`,
          remoteOptions(signal, { maxBytes: MAX_ICON_BYTES }),
        ),
        'plugin icon',
      );
    } catch (error) {
      if (isNotFoundError(error)) return null;
      throw new AppError('DOWNLOAD_FAILED', 'Failed to fetch plugin icon', { status: 502 });
    }

    const normalized = normalizeBufferResult(result, contentType);
    if (!normalized) throw new AppError('DOWNLOAD_FAILED', 'Failed to fetch plugin icon', { status: 502 });

    try {
      await mkdir(iconsDir, { recursive: true });
      await atomicWriteFile(cachedIconPath, normalized.buffer);
    } catch (error) {
      logWarn(logger, 'catalog.icon_cache_write_failed', { pluginId: id, code: errorCode(error) });
    }

    return normalized;
  }

  async function clearCache() {
    inflightCatalog = null;
    await rm(cacheDir, { recursive: true, force: true });
  }

  return { getCatalog, getPluginDetail, getPluginIcon, clearCache };
}
