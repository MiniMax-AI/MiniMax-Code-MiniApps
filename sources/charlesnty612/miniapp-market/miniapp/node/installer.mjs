/**
 * Install, update, uninstall and rollback for community MiniApps.
 *
 * Download into private storage, verify the confirmed package, then stage it on the target
 * filesystem for activation. A local write lock covers the directory swap and backup settlement.
 */

import { ChildProcess, execFile } from 'node:child_process';
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { promisify } from 'node:util';

import {
  AppError,
  DEFAULT_API_BASE,
  DEFAULT_GIT_CLONE_URL,
  DEFAULT_RAW_BASE,
  fetchBuffer,
  fetchJson,
} from './http-utils.mjs';
import { SELF_PLUGIN_ID, isValidPluginId } from './config.mjs';
import { createCoordination } from './coordination.mjs';
import {
  BACKUP_ID_RE,
  FINDER_METADATA,
  OWNERSHIP_MARKER,
  createBackup,
  deleteBackup,
  inspectBackup,
  isMarketOwned,
  pruneOldBackups,
  settleMutationBackup,
  stampMarketOwnership,
} from './local-plugins.mjs';
import { computeMinHostVersion, inspectPermissions } from './plugin-metadata.mjs';
import { compareSemver, isValidVersion } from './version.mjs';

export const PORTABLE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/u;

export const MIN_SUPPORTED_HOST_VERSION = '3.1.26';
const SUPPORTED_HOST_PLATFORMS = Object.freeze(['win32', 'darwin']);

// The active profile determines the directory on both desktop platforms.
// Keep bootstrap, mutations and crash recovery on the same support policy.
export function platformSupportsChanges(platform) {
  return SUPPORTED_HOST_PLATFORMS.includes(platform);
}

export const WINDOWS_RESERVED_SET = new Set([
  'con',
  'prn',
  'aux',
  'nul',
  'com1',
  'com2',
  'com3',
  'com4',
  'com5',
  'com6',
  'com7',
  'com8',
  'com9',
  'lpt1',
  'lpt2',
  'lpt3',
  'lpt4',
  'lpt5',
  'lpt6',
  'lpt7',
  'lpt8',
  'lpt9',
]);

const REPOSITORY_OWNER = 'MiniMax-AI';
const REPOSITORY_NAME = 'MiniMax-Code-MiniApps';
const REPOSITORY_SLUG = `${REPOSITORY_OWNER}/${REPOSITORY_NAME}`;
const REPOSITORY_BRANCH = 'main';
const USER_AGENT = 'miniapp-market/1.0';
const DOWNLOAD_CONCURRENCY = 6;

const GIT_CLONE_TIMEOUT_MS = 180000;
const GIT_FETCH_TIMEOUT_MS = 120000;
const EXEC_TIMEOUT_MS = 60000;
const GIT_CHECK_TIMEOUT_MS = 5000;
const REMOVE_ATTEMPTS = 3;
const REMOVE_RETRY_DELAY_MS = 150;

const MAX_RELATIVE_PATH_BYTES = 512;
const MAX_PATH_SEGMENTS = 16;
const MAX_SEGMENT_BYTES = 128;
const MAX_FILE_COUNT = 1024;
const MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;

const DEFAULT_MAX_BACKUPS_PER_PLUGIN = 5;
const PLUGIN_MANIFEST_SEGMENTS = ['.minimax-plugin', 'plugin.json'];
const MINIAPP_MANIFEST_SEGMENTS = ['miniapp', 'miniapp.json'];
const PACKAGE_MANIFEST_NAME = 'package.json';
const COPY_SKIPPED_NAMES = new Set(['node_modules', '.git', FINDER_METADATA]);
const SWAP_RECORD_RE = /^install-swap-(.+)$/u;
const STAGE_NAME_RE = /^\.miniapp-market-stage-(?:[A-Za-z0-9]{6}|[a-z0-9._-]+-[a-f0-9]{8})$/u;
const IN_USE_MESSAGE = 'Plugin files are currently in use; close the MiniApp in MiniMax Code first';
const BUSY_ERROR_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);
const PREVIEW_LIFETIME_MS = 5 * 60_000;
const INSTALL_INTENTS = new Set(['install', 'update', 'reinstall']);
// The runtime may recreate its service in the same process after a swap completes.
const completedSwapRecords = new Map();

const NODE_EXEC_FILE_ASYNC = promisify(execFile);

/* ------------------------------------------------------------------------------------------- */
/* Small shared helpers                                                                         */
/* ------------------------------------------------------------------------------------------- */

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readTextValue(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function pickText(...values) {
  for (const value of values) {
    const text = readTextValue(value);
    if (text !== null) return text;
  }
  return null;
}

function errorMessage(error) {
  if (error instanceof Error) return error.message;
  return String(error);
}

function errorCode(error) {
  return typeof error?.code === 'string' ? error.code : '';
}

function isAbortError(error) {
  return error instanceof Error && error.name === 'AbortError';
}

function validationError(reason) {
  return new AppError('VALIDATION_FAILED', reason, { status: 422 });
}

function toOutputText(value) {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  if (Buffer.isBuffer(value)) return value.toString('utf8');
  return String(value);
}

function delay(milliseconds) {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

async function statOrNull(targetPath) {
  try {
    return await stat(targetPath);
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
    throw error;
  }
}

async function lstatOrNull(filename) {
  return lstat(filename, { bigint: true }).catch((error) => {
    if (error?.code === 'ENOENT') return null;
    throw error;
  });
}

// Use the filesystem identity so a copied ownership marker cannot stand in for the original.
async function directoryIdentity(directory) {
  const stats = await lstatOrNull(directory);
  return stats?.isDirectory() && stats.ino !== 0n
    ? `${stats.dev}:${stats.ino}`
    : null;
}

function processExited(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || pid > 0x7fffffff || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return error?.code === 'ESRCH';
  }
}

async function readJsonIfPresent(filePath, { throwReadErrors = false } = {}) {
  let text;
  try {
    text = await readFile(filePath, 'utf8');
  } catch (error) {
    if (throwReadErrors && error?.code !== 'ENOENT') throw error;
    return null;
  }
  try {
    const parsed = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function randomSuffix() {
  return randomBytes(4).toString('hex');
}

/* ------------------------------------------------------------------------------------------- */
/* Child process plumbing                                                                       */
/* ------------------------------------------------------------------------------------------- */

/**
 * Invokes an execFile-shaped implementation and always resolves to `{ stdout, stderr }`.
 * Supports Node's callback style, an already promisified variant, and async test doubles that
 * simply resolve to `{ stdout, stderr }`.
 */
function invokeExec(impl, command, args, options) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let childClosed;

    const complete = (error, stdout, stderr) => {
      if (settled) return;
      settled = true;
      // execFile may report cancellation before its subprocess has closed. In particular, a
      // cancelled Git command must release the shared repository before preparation can finish.
      void Promise.resolve().then(() => childClosed).then(() => {
        if (error) reject(error instanceof Error ? error : new Error(String(error)));
        else resolve({ stdout: toOutputText(stdout), stderr: toOutputText(stderr) });
      });
    };

    let result;
    try {
      result = impl(command, args, options, (error, stdout, stderr) => {
        complete(error, stdout, stderr);
      });
    } catch (error) {
      complete(error);
      return;
    }

    const child = result instanceof ChildProcess ? result : result?.child;
    if (child instanceof ChildProcess) childClosed = new Promise((done) => child.once('close', done));

    if (result && typeof result.then === 'function') {
      result.then(
        (value) => {
          if (isPlainObject(value) && ('stdout' in value || 'stderr' in value)) {
            complete(null, value.stdout, value.stderr);
            return;
          }
          complete(null, value, '');
        },
        (error) => complete(error),
      );
      return;
    }

    if (isPlainObject(result) && typeof result.on !== 'function' && ('stdout' in result || 'stderr' in result)) {
      complete(null, result.stdout, result.stderr);
    }
  });
}

function toExecImplementation(execFileImpl) {
  if (typeof execFileImpl !== 'function') return NODE_EXEC_FILE_ASYNC;
  return execFileImpl === execFile ? NODE_EXEC_FILE_ASYNC : execFileImpl;
}

function buildExecOptions(options = {}) {
  const {
    signal,
    timeout = EXEC_TIMEOUT_MS,
    maxBuffer = 16 * 1024 * 1024,
  } = options;
  const execOptions = {
    windowsHide: true,
    maxBuffer,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  };
  if (Number.isInteger(timeout) && timeout > 0) execOptions.timeout = timeout;
  if (signal) execOptions.signal = signal;
  return execOptions;
}

/**
 * Reports whether a usable `git` executable is on PATH.
 */
export async function checkGitAvailable(execFileImpl = execFile, { signal } = {}) {
  const impl = typeof execFileImpl === 'function' ? execFileImpl : execFile;
  try {
    signal?.throwIfAborted();
    const { stdout } = await invokeExec(impl, 'git', ['--version'], buildExecOptions({ timeout: GIT_CHECK_TIMEOUT_MS, signal }));
    signal?.throwIfAborted();
    const version = readTextValue(stdout);
    if (version === null) return { available: false, version: null };
    return { available: true, version };
  } catch {
    signal?.throwIfAborted();
    return { available: false, version: null };
  }
}

/* ------------------------------------------------------------------------------------------- */
/* Staged package validation                                                                    */
/* ------------------------------------------------------------------------------------------- */

function decodeUtf8(buffer, label) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw validationError(`${label} is not valid UTF-8`);
  }
}

async function readStagedJson(absolutePath, label) {
  let buffer;
  try {
    buffer = await readFile(absolutePath);
  } catch (error) {
    if (error && error.code === 'ENOENT') throw validationError(`${label} is missing`);
    if (error && error.code === 'EISDIR') throw validationError(`${label} must be a regular file`);
    throw validationError(`${label} could not be read`);
  }

  const text = decodeUtf8(buffer, label);
  let parsed;
  try {
    parsed = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    throw validationError(`${label} is not valid JSON`);
  }
  if (!isPlainObject(parsed)) throw validationError(`${label} must contain a JSON object`);
  return parsed;
}

function checkPortableSegment(segment, relativePath) {
  if (segment.length === 0 || segment === '.' || segment === '..') {
    throw validationError(`Invalid path segment in ${relativePath}`);
  }
  if (!PORTABLE_SEGMENT_RE.test(segment)) {
    throw validationError(`Non-portable characters in path: ${relativePath}`);
  }
  if (segment.endsWith('.')) {
    throw validationError(`Path segment ends with a dot: ${relativePath}`);
  }
  if (Buffer.byteLength(segment, 'utf8') > MAX_SEGMENT_BYTES) {
    throw validationError(`Path segment exceeds ${MAX_SEGMENT_BYTES} bytes: ${relativePath}`);
  }
  const baseName = segment.split('.')[0].toLowerCase();
  if (WINDOWS_RESERVED_SET.has(baseName)) {
    throw validationError(`Reserved Windows device name in path: ${relativePath}`);
  }
}

function checkPortablePath(relativePath, state) {
  if (Buffer.byteLength(relativePath, 'utf8') > MAX_RELATIVE_PATH_BYTES) {
    throw validationError(`Path exceeds ${MAX_RELATIVE_PATH_BYTES} bytes: ${relativePath}`);
  }

  const segments = relativePath.split('/');
  if (segments.length > MAX_PATH_SEGMENTS) {
    throw validationError(`Path has more than ${MAX_PATH_SEGMENTS} segments: ${relativePath}`);
  }
  let prefix = '';
  for (const segment of segments) {
    checkPortableSegment(segment, relativePath);
    prefix = prefix ? `${prefix}/${segment}` : segment;
    const key = prefix.toLowerCase();
    const existing = state.seen.get(key);
    if (existing && existing !== prefix) {
      throw validationError(`Paths differ only by case: ${existing} and ${prefix}`);
    }
    state.seen.set(key, prefix);
  }
}

async function walkStagedDirectory(rootDir, relativeDir, state) {
  const absoluteDir = relativeDir.length === 0 ? rootDir : path.join(rootDir, ...relativeDir.split('/'));

  let entries;
  try {
    entries = await readdir(absoluteDir);
  } catch {
    throw validationError(`Directory could not be read: ${relativeDir.length === 0 ? '.' : relativeDir}`);
  }

  for (const entryName of entries) {
    const relativePath = relativeDir.length === 0 ? entryName : `${relativeDir}/${entryName}`;
    const absolutePath = path.join(rootDir, ...relativePath.split('/'));

    let entryStats;
    try {
      entryStats = await lstat(absolutePath);
    } catch {
      throw validationError(`Entry could not be inspected: ${relativePath}`);
    }

    if (entryStats.isSymbolicLink()) {
      throw validationError(`Symbolic links are not allowed: ${relativePath}`);
    }

    checkPortablePath(relativePath, state);

    if (entryStats.isDirectory()) {
      await walkStagedDirectory(rootDir, relativePath, state);
      continue;
    }
    if (!entryStats.isFile()) {
      throw validationError(`Unsupported file type: ${relativePath}`);
    }

    state.fileCount += 1;
    if (state.fileCount > MAX_FILE_COUNT) {
      throw validationError(`Package contains more than ${MAX_FILE_COUNT} files`);
    }
    if (entryStats.size > MAX_FILE_BYTES) {
      throw validationError(`File exceeds ${MAX_FILE_BYTES} bytes: ${relativePath}`);
    }
    state.totalBytes += entryStats.size;
    if (state.totalBytes > MAX_TOTAL_BYTES) {
      throw validationError(`Package exceeds ${MAX_TOTAL_BYTES} bytes in total`);
    }
  }
}

/**
 * Verifies that a staged plugin is well formed and safe to move into the plugins directory.
 */
export async function validateStagedPackage(stageDir, expectedPluginId) {
  if (typeof stageDir !== 'string' || stageDir.length === 0) {
    throw validationError('Staging directory is required');
  }

  const stageStats = await statOrNull(stageDir);
  if (stageStats === null || !stageStats.isDirectory()) {
    throw validationError('Staging directory does not exist');
  }

  const pluginJson = await readStagedJson(
    path.join(stageDir, ...PLUGIN_MANIFEST_SEGMENTS),
    '.minimax-plugin/plugin.json',
  );
  if (pluginJson.name !== expectedPluginId) {
    throw validationError(`Plugin manifest name does not match ${expectedPluginId}`);
  }
  if (pluginJson.schemaVersion !== 1) {
    throw validationError('Plugin manifest schemaVersion must be 1');
  }
  if (readTextValue(pluginJson.version) === null) {
    throw validationError('Plugin manifest version must be a non-empty string');
  }

  const packageJson = await readStagedJson(path.join(stageDir, PACKAGE_MANIFEST_NAME), PACKAGE_MANIFEST_NAME);
  if (!isPlainObject(packageJson.mcode) || packageJson.mcode.schemaVersion !== 2) {
    throw validationError('package.json mcode.schemaVersion must be 2');
  }
  if (packageJson.mcode.miniApp !== './miniapp/miniapp.json') {
    throw validationError('package.json mcode.miniApp must reference ./miniapp/miniapp.json');
  }

  const miniappJson = await readStagedJson(
    path.join(stageDir, ...MINIAPP_MANIFEST_SEGMENTS),
    'miniapp/miniapp.json',
  );
  if (miniappJson.schemaVersion !== 1) {
    throw validationError('miniapp/miniapp.json schemaVersion must be 1');
  }

  const state = { fileCount: 0, totalBytes: 0, seen: new Map() };
  await walkStagedDirectory(stageDir, '', state);

  return {
    pluginJson,
    miniappJson,
    fileCount: state.fileCount,
    totalBytes: state.totalBytes,
  };
}

/* ------------------------------------------------------------------------------------------- */
/* Installer                                                                                    */
/* ------------------------------------------------------------------------------------------- */

// A preview fixes each file path, bytes and executable bits until confirmation.
async function stagedDigest(root) {
  const hash = createHash('sha256');
  async function visit(directory, prefix = '') {
    for (const name of (await readdir(directory)).sort()) {
      const filename = path.join(directory, name);
      const relative = `${prefix}${name}`;
      const entry = await lstat(filename);
      if (entry.isDirectory()) {
        hash.update(JSON.stringify(['directory', relative]));
        await visit(filename, relative + '/');
      } else if (entry.isFile()) {
        hash.update(JSON.stringify(['file', relative, entry.mode & 0o111]));
        hash.update(createHash('sha256').update(await readFile(filename)).digest());
      } else {
        throw validationError('Staged package contains a non-regular file');
      }
    }
  }
  await visit(root);
  return hash.digest('hex');
}

function normalizeDownloadMethod(value) {
  const text = readTextValue(value);
  if (text === null) return 'auto';
  const normalized = text.toLowerCase();
  if (normalized === 'git' || normalized === 'api') return normalized;
  return 'auto';
}

function normalizeMaxBackups(value) {
  return Number.isInteger(value) && value >= 0 ? value : DEFAULT_MAX_BACKUPS_PER_PLUGIN;
}

function trimTrailingSlashes(value) {
  return value.replace(/\/+$/u, '');
}

function encodeRepositoryPath(repositoryPath) {
  return repositoryPath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function isSafeRepositoryRelativePath(relativePath) {
  if (relativePath.length === 0) return false;
  if (relativePath.includes('\u0000') || relativePath.includes('\\')) return false;
  const segments = relativePath.split('/');
  for (const segment of segments) {
    if (segment.length === 0 || segment === '.' || segment === '..') return false;
    if (COPY_SKIPPED_NAMES.has(segment)) return false;
  }
  return true;
}

function isInsideDirectory(parentDir, candidatePath) {
  const parent = path.resolve(parentDir);
  const candidate = path.resolve(candidatePath);
  return candidate === parent || candidate.startsWith(parent + path.sep);
}

function toSwapError(error, fallbackMessage) {
  if (error instanceof AppError) return error;
  if (BUSY_ERROR_CODES.has(errorCode(error))) {
    return new AppError('PLUGIN_IN_USE', IN_USE_MESSAGE, { status: 409 });
  }
  return new AppError('INSTALL_FAILED', `${fallbackMessage}: ${errorMessage(error)}`, { status: 500 });
}

function toDownloadError(error, context) {
  if (isAbortError(error)) {
    return new AppError('REQUEST_CANCELLED', 'Download was cancelled');
  }
  return new AppError('DOWNLOAD_FAILED', `${context}: ${errorMessage(error)}`, { status: 502 });
}

function readRateLimitHeader(response, headerName) {
  const headers = response?.headers;
  if (!headers) return null;
  if (typeof headers.get === 'function') {
    const value = headers.get(headerName);
    return typeof value === 'string' ? value : null;
  }
  const target = headerName.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === target) return String(headers[key]);
  }
  return null;
}

function checkRateLimit(response) {
  // A successful response can legitimately consume the last available request.
  if (response.ok) return;
  const limited = response.status === 429 || (response.status === 403 && (
    readRateLimitHeader(response, 'x-ratelimit-remaining') === '0' ||
    readRateLimitHeader(response, 'retry-after') ||
    /rate limit/i.test(response.data?.message ?? '')
  ));
  if (limited) {
    throw new AppError('GITHUB_RATE_LIMITED', 'GitHub API rate limit exceeded', { status: 429 });
  }
}

function resolveRepoPath(entry, pluginId) {
  const candidates = [entry?.repoPath, entry?.repositoryPath, entry?.path, entry?.directory];
  for (const candidate of candidates) {
    const text = readTextValue(candidate);
    if (text === null) continue;
    const normalized = text.replace(/^\/+/u, '').replace(/\/+$/u, '');
    if (normalized.length === 0) continue;
    if (normalized.split('/').includes('..')) continue;
    return normalized;
  }
  const author = readTextValue(entry?.author) ?? readTextValue(entry?.owner);
  if (author !== null) return `plugins/${author}/${pluginId}`;
  return `plugins/${pluginId}`;
}

function toCatalogEntries(catalog) {
  if (Array.isArray(catalog)) return catalog;
  const nested = catalog?.plugins ?? catalog?.items ?? catalog?.entries ?? null;
  if (Array.isArray(nested)) return nested;
  if (isPlainObject(nested)) return Object.values(nested);
  if (isPlainObject(catalog)) return Object.values(catalog);
  return [];
}

/**
 * Builds the installer facade used by the MiniApp host.
 */
export function createInstaller({
  dataDir,
  selfPluginId = SELF_PLUGIN_ID,
  configStore,
  catalogService,
  logger,
  execFileImpl = execFile,
  fetchImpl = globalThis.fetch,
  platform = process.platform,
  coordination = createCoordination({ dataDir }),
} = {}) {
  if (typeof dataDir !== 'string' || dataDir.length === 0) {
    throw new AppError('INVALID_ARGUMENTS', 'dataDir is required', { status: 400 });
  }

  const runExecImpl = toExecImplementation(execFileImpl);
  const effectiveFetch = typeof fetchImpl === 'function' ? fetchImpl : null;
  const lifetime = new AbortController();
  let pendingPreview = null;

  const logWarn = (message, detail) => {
    if (logger && typeof logger.warn === 'function') logger.warn(message, detail);
  };

  const logInfo = (message, detail) => {
    if (logger && typeof logger.info === 'function') logger.info(message, detail);
  };

  async function runExec(command, args, options = {}) {
    return invokeExec(runExecImpl, command, args, buildExecOptions(options));
  }

  async function removeDirWithRetry(dirPath) {
    let lastError = null;
    for (let attempt = 0; attempt < REMOVE_ATTEMPTS; attempt += 1) {
      try {
        await rm(dirPath, { recursive: true, force: true });
        return;
      } catch (error) {
        lastError = error;
        if (attempt < REMOVE_ATTEMPTS - 1) await delay(REMOVE_RETRY_DELAY_MS);
      }
    }
    throw lastError ?? new Error(`Could not remove ${dirPath}`);
  }

  async function safeRemove(dirPath) {
    try {
      await removeDirWithRetry(dirPath);
      return true;
    } catch (error) {
      logWarn('Could not remove a temporary directory', { dirPath, reason: errorMessage(error) });
      return false;
    }
  }

  async function loadSettings() {
    if (!configStore) return {};
    try {
      if (typeof configStore.loadSettings === 'function') {
        const settings = await configStore.loadSettings();
        if (isPlainObject(settings)) return settings;
      }
      if (typeof configStore.getSettings === 'function') {
        const settings = await configStore.getSettings();
        if (isPlainObject(settings)) return settings;
      }
      if (isPlainObject(configStore.settings)) return configStore.settings;
    } catch (error) {
      logWarn('Could not read market settings; falling back to defaults', { reason: errorMessage(error) });
    }
    return {};
  }

  async function resolvePluginsDir() {
    const resolved = await configStore?.getEffectivePluginsDir?.();
    const resolvedPath = readTextValue(resolved?.path);
    if (resolvedPath === null || !path.isAbsolute(resolvedPath)) {
      throw new AppError('HOST_PLUGIN_DIR_UNAVAILABLE', 'The host plugins directory is unavailable', {
        status: 409,
      });
    }
    return path.resolve(resolvedPath);
  }

  async function recordPendingAction(action) {
    if (configStore && typeof configStore.recordPendingAction === 'function') {
      try {
        const recorded = await configStore.recordPendingAction(action);
        if (Array.isArray(recorded)) return recorded;
        if (isPlainObject(recorded) && Array.isArray(recorded.actions)) return recorded.actions;
        if (isPlainObject(recorded) && Array.isArray(recorded.pendingActions)) return recorded.pendingActions;
      } catch (error) {
        logWarn('Could not record the pending restart action', { reason: errorMessage(error) });
      }
    }
    if (configStore && typeof configStore.getPendingActions === 'function') {
      try {
        const listed = await configStore.getPendingActions();
        if (Array.isArray(listed)) return listed;
      } catch (error) {
        logWarn('Could not read pending restart actions', { reason: errorMessage(error) });
      }
    }
    return [action];
  }

  async function findCatalogEntry(pluginId, sourceRevision, signal) {
    if (!catalogService || typeof catalogService.getCatalog !== 'function') {
      throw new AppError('CATALOG_UNAVAILABLE', 'Catalog service is not available', { status: 503 });
    }
    const catalog = await catalogService.getCatalog({ refresh: false, sourceRevision, signal });
    const entries = toCatalogEntries(catalog);
    const entry = entries.find(
      (item) => isPlainObject(item)
        && (item.pluginId === pluginId || item.id === pluginId || item.name === pluginId),
    );
    if (!entry) {
      throw new AppError('PLUGIN_NOT_FOUND', 'Plugin not found in catalog', { status: 404 });
    }
    return entry;
  }

  async function readExistingVersion(dirPath) {
    const pluginJson = await readJsonIfPresent(path.join(dirPath, ...PLUGIN_MANIFEST_SEGMENTS));
    const pluginVersion = readTextValue(pluginJson?.version);
    if (pluginVersion !== null) return pluginVersion;

    const packageJson = await readJsonIfPresent(path.join(dirPath, PACKAGE_MANIFEST_NAME));
    const packageVersion = readTextValue(packageJson?.version);
    if (packageVersion !== null) return packageVersion;

    return null;
  }

  function withFetch(options) {
    if (effectiveFetch === null) return options;
    return { ...options, fetchImpl: effectiveFetch };
  }

  async function requestTree(treeUrl, headers, signal) {
    let envelope;
    try {
      envelope = await fetchJson(treeUrl, withFetch({ headers, signal }));
    } catch (error) {
      throw toDownloadError(error, 'GitHub API request failed');
    }

    const status = typeof envelope?.status === 'number' ? envelope.status : 0;
    checkRateLimit(envelope);
    if (envelope?.ok !== true) {
      throw new AppError('DOWNLOAD_FAILED', `GitHub API responded with status ${status}`, { status: 502 });
    }
    if (!isPlainObject(envelope.data)) {
      throw new AppError('DOWNLOAD_FAILED', 'GitHub API returned an unexpected payload', { status: 502 });
    }

    return envelope.data;
  }

  async function downloadViaApi({ repoPath, apiBaseUrl, rawBaseUrl, githubToken, stageDir, signal }) {
    const headers = {
      'User-Agent': USER_AGENT,
      Accept: 'application/vnd.github+json',
    };
    if (new URL(apiBaseUrl).origin === 'https://api.github.com' && githubToken) {
      headers.Authorization = `Bearer ${githubToken}`;
    }

    const apiRepo = `${trimTrailingSlashes(apiBaseUrl)}/repos/${REPOSITORY_SLUG}`;
    const commit = await requestTree(`${apiRepo}/commits/${REPOSITORY_BRANCH}`, headers, signal);
    const sourceCommit = commit?.sha;
    if (!/^[0-9a-f]{40}$/u.test(sourceCommit ?? '')) throw new AppError('DOWNLOAD_FAILED', 'Missing immutable commit SHA', { status: 502 });
    const treeUrl = `${apiRepo}/git/trees/${sourceCommit}?recursive=1`;
    const tree = await requestTree(treeUrl, headers, signal);

    if (tree?.truncated === true) {
      throw new AppError('DOWNLOAD_FAILED', 'GitHub returned a truncated repository tree', { status: 502 });
    }

    const prefix = `${trimTrailingSlashes(repoPath)}/`;
    const blobs = [];
    const sourcePaths = { seen: new Map() };
    const treeEntries = Array.isArray(tree?.tree) ? tree.tree : [];
    for (const item of treeEntries) {
      if (!isPlainObject(item)) continue;
      if (item.type === 'tree') continue;
      if (typeof item.path !== 'string' || !item.path.startsWith(prefix)) continue;

      const relativePath = item.path.slice(prefix.length);
      if (!isSafeRepositoryRelativePath(relativePath)) {
        logWarn('Skipping an unsafe path from the repository tree', { repositoryPath: item.path });
        continue;
      }
      if (!isInsideDirectory(stageDir, path.join(stageDir, ...relativePath.split('/')))) {
        logWarn('Skipping a path outside the staging directory', { repositoryPath: item.path });
        continue;
      }
      // On case-insensitive volumes two remote names may already have collapsed
      // by the time the staged directory is walked. Check the original names.
      checkPortablePath(relativePath, sourcePaths);
      // Some compatible mirrors omit mode. Only an explicit Git executable
      // entry grants execute permission. Never flatten a symlink into a file.
      const mode = item.mode === undefined ? '100644' : item.mode;
      if (item.type !== 'blob' || (mode !== '100644' && mode !== '100755')) {
        throw validationError(`Unsupported repository entry: ${relativePath}`);
      }
      blobs.push({ repositoryPath: item.path, relativePath, executable: mode === '100755' });
    }

    if (blobs.length === 0) {
      throw new AppError('DOWNLOAD_FAILED', `No files were found for ${repoPath}`, { status: 502 });
    }

    await mkdir(stageDir, { recursive: true });
    const rawPrefix = `${trimTrailingSlashes(rawBaseUrl)}/${REPOSITORY_SLUG}/${sourceCommit}`;
    const blobOptions = withFetch({
      headers: { 'User-Agent': USER_AGENT },
      signal,
      maxBytes: MAX_FILE_BYTES,
    });
    let cursor = 0;

    const downloadOne = async (blob) => {
      const url = `${rawPrefix}/${encodeRepositoryPath(blob.repositoryPath)}`;
      let result;
      try {
        result = await fetchBuffer(url, blobOptions);
      } catch (error) {
        throw toDownloadError(error, `Could not download ${blob.repositoryPath}`);
      }

      const status = typeof result?.status === 'number' ? result.status : 0;
      checkRateLimit(result);
      if (result?.ok !== true || !Buffer.isBuffer(result.buffer)) {
        throw new AppError(
          'DOWNLOAD_FAILED',
          `Could not download ${blob.repositoryPath} (status ${status})`,
          { status: 502 },
        );
      }

      const destination = path.join(stageDir, ...blob.relativePath.split('/'));
      if (!isInsideDirectory(stageDir, destination)) {
        throw new AppError(
          'DOWNLOAD_FAILED',
          `Refused to write outside the staging directory: ${blob.relativePath}`,
          { status: 502 },
        );
      }
      await mkdir(path.dirname(destination), { recursive: true });
      // Like a Git checkout, let the user's umask narrow permissions.
      await writeFile(destination, result.buffer, { mode: blob.executable ? 0o755 : 0o644 });
    };

    const workerCount = Math.max(1, Math.min(DOWNLOAD_CONCURRENCY, blobs.length));
    const workers = Array.from({ length: workerCount }, async () => {
      for (;;) {
        signal?.throwIfAborted();
        const index = cursor;
        cursor += 1;
        if (index >= blobs.length) return;
        await downloadOne(blobs[index]);
      }
    });
    const results = await Promise.allSettled(workers);
    const failed = results.find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
    return sourceCommit;
  }

  async function downloadViaGit({ repoPath, gitCloneUrl, stageDir, signal }, allowRetry = true) {
    const repoCacheDir = path.join(dataDir, 'repo-cache');
    await mkdir(dataDir, { recursive: true });

    const gitDirStats = await statOrNull(path.join(repoCacheDir, '.git'));
    const freshClone = gitDirStats === null || !gitDirStats.isDirectory();

    const retryFreshClone = async (error) => {
      if (freshClone || !allowRetry || signal?.aborted || isAbortError(error)) throw error;
      logWarn('Cached git repository failed; retrying with a fresh clone', { reason: errorMessage(error) });
      await safeRemove(repoCacheDir);
      return downloadViaGit({ repoPath, gitCloneUrl, stageDir, signal }, false);
    };

    if (freshClone) {
      if ((await statOrNull(repoCacheDir)) !== null) await safeRemove(repoCacheDir);
      try {
        await runExec(
          'git',
          ['clone', '--filter=blob:none', '--no-checkout', '--depth=1', '--sparse', gitCloneUrl, repoCacheDir],
          { signal, timeout: GIT_CLONE_TIMEOUT_MS },
        );
      } catch (error) {
        await safeRemove(repoCacheDir);
        throw toDownloadError(error, 'git clone failed');
      }
    } else {
      try {
        await runExec('git', ['-C', repoCacheDir, 'remote', 'set-url', 'origin', gitCloneUrl], { signal });
      } catch (error) {
        return retryFreshClone(toDownloadError(error, 'git remote update failed'));
      }
    }

    let fetchHeadAvailable = false;
    try {
      await runExec('git', ['-C', repoCacheDir, 'fetch', '--depth=1', 'origin', REPOSITORY_BRANCH], {
        signal,
        timeout: GIT_FETCH_TIMEOUT_MS,
      });
      fetchHeadAvailable = true;
    } catch (error) {
      if (!freshClone) return retryFreshClone(toDownloadError(error, 'git fetch failed'));
      logWarn('Initial git fetch failed; using the cloned branch head', { reason: errorMessage(error) });
    }

    const ref = fetchHeadAvailable ? 'FETCH_HEAD' : 'HEAD';
    let listing;
    try {
      listing = await runExec(
        'git',
        ['-C', repoCacheDir, 'ls-tree', '-rz', '--name-only', ref, '--', `${repoPath}/`],
        { signal },
      );
    } catch (error) {
      return retryFreshClone(toDownloadError(error, 'git ls-tree failed'));
    }
    const sourcePaths = { seen: new Map() };
    for (const file of listing.stdout.split('\0')) {
      if (!file.startsWith(`${repoPath}/`)) continue;
      const relative = file.slice(repoPath.length + 1);
      if (isSafeRepositoryRelativePath(relative)) checkPortablePath(relative, sourcePaths);
    }

    try {
      await runExec('git', ['-C', repoCacheDir, 'sparse-checkout', 'set', '--cone', repoPath], { signal });
      await runExec(
        'git',
        ['-C', repoCacheDir, 'checkout', '-f', '--detach', ref],
        { signal },
      );
    } catch (error) {
      return retryFreshClone(toDownloadError(error, 'git checkout failed'));
    }

    const resolved = await runExec('git', ['-C', repoCacheDir, 'rev-parse', 'HEAD'], { signal });
    const sourceCommit = String(resolved?.stdout ?? '').trim();
    if (!/^[0-9a-f]{40}$/u.test(sourceCommit)) throw new AppError('DOWNLOAD_FAILED', 'Missing immutable commit SHA', { status: 502 });
    const sourceDir = path.join(repoCacheDir, ...repoPath.split('/'));
    const sourceStats = await statOrNull(sourceDir);
    if (sourceStats === null || !sourceStats.isDirectory()) {
      throw new AppError('DOWNLOAD_FAILED', `Repository path was not found: ${repoPath}`, { status: 502 });
    }

    await cp(sourceDir, stageDir, {
      recursive: true,
      dereference: false,
      filter: (source) => !COPY_SKIPPED_NAMES.has(path.basename(source)),
    });
    return sourceCommit;
  }

  function assertSupportedMutationHost() {
    if (platformSupportsChanges(platform)) return;
    throw new AppError(
      'HOST_UNSUPPORTED',
      `Plugin changes require MiniMax Code ${MIN_SUPPORTED_HOST_VERSION} or newer on Windows or macOS`,
      {
        status: 403,
        detail: {
          platform,
          supportedPlatforms: SUPPORTED_HOST_PLATFORMS,
          minHostVersion: MIN_SUPPORTED_HOST_VERSION,
        },
      },
    );
  }

  function assertTargetRevision(pluginsDir, pluginId, expected, epoch) {
    const actual = coordination.targetRevision(pluginsDir, pluginId);
    if ((expected !== undefined && actual !== expected)
      || (epoch !== undefined && coordination.targetEpoch(pluginsDir, pluginId) !== epoch)) {
      throw new AppError('TARGET_CHANGED', 'The installed MiniApp changed; refresh and confirm again', { status: 409 });
    }
    return actual;
  }

  async function inspectInstallTarget(pluginsDir, pluginId, expected, epoch) {
    const revision = assertTargetRevision(pluginsDir, pluginId, expected, epoch);
    if (revision === 'absent') return { revision, installedVersion: null };
    const targetDir = path.join(pluginsDir, pluginId);
    requireOwnership(targetDir, pluginId);
    const installed = await readJsonIfPresent(path.join(targetDir, ...PLUGIN_MANIFEST_SEGMENTS));
    if (!isValidVersion(installed?.version)) {
      throw new AppError('TARGET_CHANGED', 'The installed version could not be verified', { status: 409 });
    }
    assertTargetRevision(pluginsDir, pluginId, revision);
    return { revision, installedVersion: installed.version };
  }

  function checkInstallIntent(requested, installed, staged) {
    const order = installed === null || staged === undefined ? 0 : compareSemver(staged, installed);
    const actual = installed === null ? 'install' : order > 0 ? 'update' : 'reinstall';
    const wrongTarget = requested !== undefined && (requested === 'install') !== (installed === null);
    const wrongVersion = requested !== undefined && staged !== undefined && requested !== actual;
    if (wrongTarget || wrongVersion || order < 0) {
      throw new AppError('INTENT_CHANGED', 'The package or installed version changed; refresh available actions', { status: 409 });
    }
    return actual;
  }

  function assertPreparationActive(signal) {
    if (signal.aborted) {
      throw new AppError('REQUEST_CANCELLED', 'The install preview was cancelled', { status: 503 });
    }
  }

  function takePreview() {
    const preview = pendingPreview;
    pendingPreview = null;
    if (preview) clearTimeout(preview.timer);
    return preview;
  }

  function requireOwnership(targetDir, pluginId, sourceDir = targetDir) {
    if (!isMarketOwned(dataDir, sourceDir, targetDir, pluginId)) {
      throw new AppError('PLUGIN_NOT_MARKET_MANAGED', 'This MiniApp is not managed by this market', { status: 403 });
    }
  }

  async function pruneAfterMutation(pluginId, settings, backupId, targetDir) {
    try {
      await pruneOldBackups(dataDir, pluginId, normalizeMaxBackups(settings.maxBackupsPerPlugin), backupId, targetDir);
    } catch (error) {
      logWarn('Could not prune backups after mutation', { pluginId, reason: errorMessage(error) });
    }
  }

  function swapRecordPath(pluginId) {
    return path.resolve(dataDir, `install-swap-${pluginId}`);
  }

  async function retireSwapRecord(pluginId) {
    const recordPath = swapRecordPath(pluginId);
    if (await safeRemove(recordPath)) completedSwapRecords.delete(recordPath);
  }

  async function resolveInterruptedSwap(pluginsDir, pluginId) {
    if (await lstatOrNull(swapRecordPath(pluginId))) await recoverSwap(pluginsDir, pluginId);
    if (await lstatOrNull(swapRecordPath(pluginId))) {
      throw new AppError('MUTATION_BUSY', 'An earlier change to this MiniApp still needs recovery', { status: 409 });
    }
  }

  async function finishMutationBackup(pluginsDir, pluginId, backupId, mutationId, discard) {
    try {
      if (!discard) {
        const backup = await inspectBackup(dataDir, pluginsDir, pluginId, backupId, { selfPluginId, verifyFiles: true });
        if (!backup?.managed) {
          logWarn('Could not verify the backup after changing the plugin', { pluginId, backupId });
          return false;
        }
      }
      return await settleMutationBackup(dataDir, { pluginId, backupId, mutationId, discard });
    } catch (error) {
      logWarn('Could not finalize the mutation backup', { pluginId, backupId, discard, reason: errorMessage(error) });
      return false;
    }
  }

  async function matchesOwnedDirectory(directory, identity, targetDir, pluginId) {
    return typeof identity === 'string' && await directoryIdentity(directory) === identity
      && isMarketOwned(dataDir, directory, targetDir, pluginId);
  }

  async function restorePreviousDirectory(oldDir, targetDir, previous, pluginId) {
    if (!await matchesOwnedDirectory(oldDir, previous, targetDir, pluginId) || await lstatOrNull(targetDir)) {
      return false;
    }
    await rename(oldDir, targetDir);
    return true;
  }

  async function replaceInstalledPlugin({ pluginsDir, pluginId, stageDir, reason, version, targetRevision, activationMessage }) {
    const targetDir = path.join(pluginsDir, pluginId);
    assertTargetRevision(pluginsDir, pluginId, targetRevision);
    const previous = await directoryIdentity(targetDir);
    const stage = stageDir ? { name: path.basename(stageDir), identity: await directoryIdentity(stageDir) } : null;
    const suffix = randomSuffix();
    const oldDir = path.join(pluginsDir, `.miniapp-market-old-${pluginId}-${suffix}`);
    const recordPath = swapRecordPath(pluginId);
    let createdRecord = false;
    try {
      const backup = await createBackup(dataDir, pluginsDir, pluginId, {
        reason,
        version: version ?? '0.0.0',
        deferPruning: true,
        mutationId: suffix,
        async beforeCopy(backupId) {
          // Publish a complete record under a fixed, exclusive name before the first rename.
          const temporaryRecordDir = await mkdtemp(path.join(dataDir, '.install-swap-'));
          try {
            const record = { pid: process.pid, pluginsDir, previous, stage, suffix, backupId };
            await writeFile(path.join(temporaryRecordDir, 'record.json'), JSON.stringify(record), {
              mode: 0o600,
              flush: true,
            });
            try {
              await rename(temporaryRecordDir, recordPath);
              createdRecord = true;
            } catch (error) {
              if (!await lstatOrNull(recordPath)) throw error;
              throw new AppError('MUTATION_BUSY', 'Restart the market before changing this MiniApp again', { status: 409 });
            }
          } finally {
            if (!createdRecord) await safeRemove(temporaryRecordDir);
          }
        },
      });

      try {
        if ((previous !== null && await directoryIdentity(targetDir) !== previous) || await lstatOrNull(oldDir)) {
          throw new Error('Plugin directory changed while the backup was being prepared');
        }
        requireOwnership(targetDir, pluginId);
        requireOwnership(targetDir, pluginId, path.join(backup.path, 'payload'));
        assertTargetRevision(pluginsDir, pluginId, targetRevision);
        await rename(targetDir, oldDir);
        coordination.changed(pluginsDir, pluginId);
      } catch (error) {
        if (await matchesOwnedDirectory(targetDir, previous, targetDir, pluginId).catch(() => false)) {
          if (await finishMutationBackup(pluginsDir, pluginId, backup.backupId, suffix, true)) await retireSwapRecord(pluginId);
        }
        throw toSwapError(error, stageDir ? 'Could not move the installed plugin aside' : 'Could not remove the installed plugin');
      }

      if (stageDir) {
        try {
          if (stage.identity !== null && await directoryIdentity(stageDir) !== stage.identity) {
            throw new Error('The staged plugin directory changed during replacement');
          }
          requireOwnership(targetDir, pluginId, stageDir);
          if (await lstatOrNull(targetDir)) throw new Error('A new plugin directory occupies the install location');
          await rename(stageDir, targetDir);
        } catch (error) {
          try {
            if (!await restorePreviousDirectory(oldDir, targetDir, previous, pluginId)) {
              throw new Error('Previous directory changed or the install location is occupied');
            }
            if (await finishMutationBackup(pluginsDir, pluginId, backup.backupId, suffix, true)) await retireSwapRecord(pluginId);
          } catch (restoreError) {
            logWarn('Could not restore the previous plugin directory', {
              pluginId,
              backupId: backup.backupId,
              reason: errorMessage(restoreError),
            });
            const failure = toSwapError(error, activationMessage);
            throw new AppError(failure.code, failure.message, {
              status: failure.status,
              detail: { pluginId, backupId: backup.backupId },
            });
          }
          throw toSwapError(error, activationMessage);
        }
      }

      if (await finishMutationBackup(pluginsDir, pluginId, backup.backupId, suffix, false)
        && await matchesOwnedDirectory(oldDir, previous, targetDir, pluginId)
        && await safeRemove(oldDir)) await retireSwapRecord(pluginId);
      return backup;
    } finally {
      // A same-process retry may touch a record only after its creator has finished the swap.
      if (createdRecord && await lstatOrNull(recordPath)) completedSwapRecords.set(recordPath, suffix);
    }
  }

  async function recoverSwap(pluginsDir, pluginId, { allowRestore = false } = {}) {
    const recordPath = swapRecordPath(pluginId);
    const record = await readJsonIfPresent(path.join(recordPath, 'record.json'));
    if (record === null) {
      // An empty directory can be left by record cleanup. Never remove unrecognized contents.
      if (await rmdir(recordPath).then(() => true, () => false)) completedSwapRecords.delete(recordPath);
      return;
    }
    if (completedSwapRecords.get(recordPath) !== record.suffix && !processExited(record.pid)) return;
    if (record.pluginsDir !== pluginsDir
      || typeof record.suffix !== 'string' || !/^[a-f0-9]{8}$/u.test(record.suffix)
      || typeof record.backupId !== 'string' || !BACKUP_ID_RE.test(record.backupId)) return;

    const targetDir = path.join(pluginsDir, pluginId);
    const stageDir = typeof record.stage?.name === 'string' && STAGE_NAME_RE.test(record.stage.name)
      ? path.join(pluginsDir, record.stage.name)
      : null;
    const stageIsIntact = stageDir !== null
      && await matchesOwnedDirectory(stageDir, record.stage.identity, targetDir, pluginId);
    const oldDir = path.join(pluginsDir, `.miniapp-market-old-${pluginId}-${record.suffix}`);
    const backupDir = path.join(dataDir, 'backups', pluginId, record.backupId);
    let previousIsLive = await matchesOwnedDirectory(targetDir, record.previous, targetDir, pluginId);
    if (!previousIsLive && stageIsIntact && !await lstatOrNull(targetDir)) {
      if (!allowRestore) return;
      previousIsLive = await restorePreviousDirectory(oldDir, targetDir, record.previous, pluginId);
      if (previousIsLive) {
        coordination.changed(pluginsDir, pluginId);
        logInfo('Recovered the previous plugin after an interrupted replacement', { pluginId });
      }
    }

    if (previousIsLive) {
      // A crash before backup metadata is published may leave a reserved directory or partial
      // copy. The original is live, so retire the swap without deleting unattributed data.
      const metaPath = path.join(backupDir, 'meta.json');
      if ((await lstatOrNull(backupDir))?.isDirectory() && (await lstatOrNull(metaPath))?.isFile()) {
        const meta = await readJsonIfPresent(metaPath, { throwReadErrors: true });
        if (meta?.mutationId === record.suffix && meta.mutationCommitted !== true) {
          const backup = await inspectBackup(dataDir, pluginsDir, pluginId, record.backupId, { selfPluginId, verifyFiles: true });
          if (backup?.managed && !await finishMutationBackup(pluginsDir, pluginId, record.backupId, record.suffix, true)) return;
        }
      }
      if (stageIsIntact && !await safeRemove(stageDir)) return;
    } else {
      const oldIsIntact = await matchesOwnedDirectory(oldDir, record.previous, targetDir, pluginId);
      const activationFinished = await matchesOwnedDirectory(targetDir, record.stage?.identity, targetDir, pluginId);
      const uninstallFinished = record.stage === null && !await lstatOrNull(targetDir) && oldIsIntact;
      if (activationFinished || uninstallFinished) {
        if (!await finishMutationBackup(pluginsDir, pluginId, record.backupId, record.suffix, false)) return;
        if (oldIsIntact && !await safeRemove(oldDir)) return;
      } else {
        // A directory conflict or edited payload cannot prove the outcome. The backup stays protected.
        logWarn('Interrupted plugin replacement requires manual recovery', { pluginId, backupId: record.backupId });
      }
    }
    await retireSwapRecord(pluginId);
  }

  async function recoverInterruptedSwaps() {
    if (!platformSupportsChanges(platform)) return;
    await coordination.write(async () => {
      try {
        const entries = await readdir(dataDir, { withFileTypes: true });
        const pending = entries.filter((entry) => entry.isDirectory() && SWAP_RECORD_RE.test(entry.name));
        if (pending.length === 0) return;
        const pluginsDir = await resolvePluginsDir();
        for (const { name } of pending) {
          const pluginId = SWAP_RECORD_RE.exec(name)[1];
          if (!isValidPluginId(pluginId) || pluginId === selfPluginId) continue;
          try {
            await recoverSwap(pluginsDir, pluginId, { allowRestore: true });
          } catch (error) {
            logWarn('Could not recover an interrupted plugin replacement', { pluginId, reason: errorMessage(error) });
          }
        }
      } catch (error) {
        if (error?.code !== 'ENOENT') {
          logWarn('Could not inspect interrupted plugin replacements', { reason: errorMessage(error) });
        }
      }
    });
  }

  async function previewInstall({ pluginId, targetRevision, sourceRevision, intent, signal } = {}) {
    if (!isValidPluginId(pluginId)) {
      throw new AppError('INVALID_ARGUMENTS', `Invalid plugin id: ${String(pluginId)}`, { status: 400 });
    }
    if (pluginId === selfPluginId) {
      throw new AppError('SELF_PROTECTED', 'Cannot overwrite miniapp-market itself', { status: 403 });
    }

    assertSupportedMutationHost();

    const hasConfirmationContext = targetRevision !== undefined || sourceRevision !== undefined || intent !== undefined;
    if (hasConfirmationContext && (
      typeof targetRevision !== 'string' || typeof sourceRevision !== 'string' || !INSTALL_INTENTS.has(intent)
    )) {
      throw new AppError('INVALID_ARGUMENTS', 'Target revision, source revision and install intent are required', { status: 400 });
    }

    const preparationSignal = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
    return coordination.prepare(async () => {
      assertPreparationActive(preparationSignal);
      const baseline = await coordination.read(async () => {
        const revision = sourceRevision ?? coordination.sourceRevision();
        coordination.assertSource(revision);
        const pluginsDir = await resolvePluginsDir();
        const target = await inspectInstallTarget(pluginsDir, pluginId, targetRevision);
        checkInstallIntent(intent, target.installedVersion);
        const settings = await loadSettings();
        return {
          pluginsDir, settings, sourceRevision: revision, ...target,
          epoch: coordination.targetEpoch(pluginsDir, pluginId),
        };
      });
      const previous = takePreview();
      if (previous) await safeRemove(previous.stageDir);
      assertPreparationActive(preparationSignal);
      const entry = await findCatalogEntry(pluginId, baseline.sourceRevision, preparationSignal);
      assertPreparationActive(preparationSignal);
      const repoPath = resolveRepoPath(entry, pluginId);
      const { settings } = baseline;

      await mkdir(dataDir, { recursive: true });
      const stageDir = await mkdtemp(path.join(dataDir, `install-preview-${process.pid}-`));
      let keepStage = false;
      try {
        const gitCloneUrl = pickText(settings.gitCloneUrl, DEFAULT_GIT_CLONE_URL);
        const apiBaseUrl = pickText(settings.apiBaseUrl, DEFAULT_API_BASE);
        const rawBaseUrl = pickText(settings.rawBaseUrl, DEFAULT_RAW_BASE);
        const githubToken = pickText(settings.githubToken);
        const downloadMethod = normalizeDownloadMethod(settings.downloadMethod);

        let usedMethod = null;
        let sourceCommit;

        if (downloadMethod === 'git' || downloadMethod === 'auto') {
          const git = await checkGitAvailable(runExecImpl, { signal: preparationSignal });
          if (git.available) {
            try {
              sourceCommit = await downloadViaGit({ repoPath, gitCloneUrl, stageDir, signal: preparationSignal });
              usedMethod = 'git';
            } catch (error) {
              assertPreparationActive(preparationSignal);
              if (downloadMethod === 'git') throw error;
              logWarn('Git download failed; falling back to the GitHub API', {
                pluginId,
                reason: errorMessage(error),
              });
              await safeRemove(stageDir);
            }
          } else if (downloadMethod === 'git') {
            throw new AppError(
              'GIT_UNAVAILABLE',
              'git is required by the current download method but was not found on PATH',
              { status: 409 },
            );
          }
        }

        if (usedMethod === null) {
          sourceCommit = await downloadViaApi({ repoPath, apiBaseUrl, rawBaseUrl, githubToken, stageDir, signal: preparationSignal });
          usedMethod = 'api';
        }

        assertPreparationActive(preparationSignal);
        const validated = await validateStagedPackage(stageDir, pluginId);
        const { version } = validated.pluginJson;
        if (!isValidVersion(version)) throw validationError('The staged package version is not valid SemVer');
        const permissions = inspectPermissions(validated.miniappJson);
        if (!permissions.permissionsValid) throw validationError('The staged package permissions declaration is malformed');
        const digest = await stagedDigest(stageDir);
        return await coordination.read(async () => {
          coordination.assertSource(baseline.sourceRevision);
          if (await resolvePluginsDir() !== baseline.pluginsDir) {
            throw new AppError('TARGET_CHANGED', 'The install location changed; preview this package again', { status: 409 });
          }
          const target = await inspectInstallTarget(baseline.pluginsDir, pluginId, baseline.revision, baseline.epoch);
          const actualIntent = checkInstallIntent(intent, target.installedVersion, version);
          assertPreparationActive(preparationSignal);
          const previewToken = randomBytes(32).toString('hex');
          const expires = Date.now() + PREVIEW_LIFETIME_MS;
          const timer = setTimeout(() => {
            if (pendingPreview?.previewToken !== previewToken) return;
            void safeRemove(takePreview().stageDir);
          }, PREVIEW_LIFETIME_MS);
          timer.unref?.();
          pendingPreview = {
            previewToken, pluginId, stageDir, usedMethod, digest, expires, timer,
            pluginsDir: baseline.pluginsDir,
            sourceRevision: baseline.sourceRevision,
            targetRevision: baseline.revision,
            targetEpoch: baseline.epoch,
            intent: actualIntent,
          };
          keepStage = true;
          return {
            previewToken, pluginId, version, ...permissions, sourceCommit,
            minHostVersion: computeMinHostVersion(validated.miniappJson, validated.pluginJson),
            installedVersion: target.installedVersion, intent: actualIntent,
          };
        });
      } catch (error) {
        assertPreparationActive(preparationSignal);
        throw error;
      } finally {
        if (!keepStage) await safeRemove(stageDir);
      }
    });
  }

  async function dispose() {
    lifetime.abort();
    const preview = takePreview();
    if (preview) await safeRemove(preview.stageDir);
  }

  async function cleanAbandonedPreviews() {
    try {
      const entries = await readdir(dataDir, { withFileTypes: true });
      await Promise.all(entries.map(async (entry) => {
        const match = /^install-preview-([1-9][0-9]{0,9})-[A-Za-z0-9]{6}$/u.exec(entry.name);
        if (!entry.isDirectory() || !match) return;
        const pid = Number(match[1]);
        if (pid > 0x7fffffff || pid === process.pid) return;
        try {
          process.kill(pid, 0);
          return;
        } catch (error) {
          // Permission errors or an unknown process state are not proof of exit.
          if (error?.code !== 'ESRCH') return;
        }
        await safeRemove(path.join(dataDir, entry.name));
      }));
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        logWarn('Could not clean abandoned install previews', { reason: errorMessage(error) });
      }
    }
  }

  async function installPlugin({ pluginId, previewToken } = {}) {
    if (pluginId === selfPluginId) {
      throw new AppError('SELF_PROTECTED', 'Cannot overwrite miniapp-market itself', { status: 403 });
    }
    assertSupportedMutationHost();
    return coordination.write(async () => {
      const pending = pendingPreview;
      if (!pending || pending.pluginId !== pluginId || pending.previewToken !== previewToken || Date.now() >= pending.expires) {
        throw new AppError('CONFIRMATION_REQUIRED', 'Preview expired or does not match this package', { status: 409 });
      }
      const preview = takePreview();
      const { stageDir: previewDir, pluginsDir, usedMethod, digest } = preview;
      let stageDir = null;
      try {
        coordination.assertSource(preview.sourceRevision);
        if (await resolvePluginsDir() !== pluginsDir) {
          throw new AppError('TARGET_CHANGED', 'The install location changed; preview this package again', { status: 409 });
        }
        assertTargetRevision(pluginsDir, pluginId, preview.targetRevision, preview.targetEpoch);
        await resolveInterruptedSwap(pluginsDir, pluginId);
        const settings = await loadSettings();
        await validateStagedPackage(previewDir, pluginId);
        if (await stagedDigest(previewDir) !== digest) {
          throw new AppError('CONFIRMATION_REQUIRED', 'Staged package changed; preview it again', { status: 409 });
        }

        const targetDir = path.join(pluginsDir, pluginId);
        await mkdir(pluginsDir, { recursive: true });
        stageDir = await mkdtemp(path.join(pluginsDir, '.miniapp-market-stage-'));
        await cp(previewDir, stageDir, { recursive: true, dereference: false });
        const validated = await validateStagedPackage(stageDir, pluginId);
        if (await stagedDigest(stageDir) !== digest) {
          throw new AppError('CONFIRMATION_REQUIRED', 'Staged package changed; preview it again', { status: 409 });
        }
        if ((await readdir(stageDir)).some((name) => name.toLowerCase() === OWNERSHIP_MARKER)) {
          throw validationError('Package contains the reserved market metadata filename');
        }

        await stampMarketOwnership(dataDir, stageDir, targetDir, pluginId);
        const target = await inspectInstallTarget(pluginsDir, pluginId, preview.targetRevision, preview.targetEpoch);
        const { version } = validated.pluginJson;
        const intent = checkInstallIntent(preview.intent, target.installedVersion, version);
        let backupId = null;
        if (intent !== 'install') {
          const backup = await replaceInstalledPlugin({
            pluginsDir,
            pluginId,
            stageDir,
            reason: intent,
            version: target.installedVersion,
            targetRevision: target.revision,
            activationMessage: 'Could not activate the staged plugin',
          });
          backupId = backup.backupId;
        } else {
          assertTargetRevision(pluginsDir, pluginId, target.revision);
          try {
            await rename(stageDir, targetDir);
            coordination.changed(pluginsDir, pluginId);
          } catch (error) {
            throw toSwapError(error, 'Could not activate the staged plugin');
          }
        }

        if (backupId) await pruneAfterMutation(pluginId, settings, backupId, targetDir);
        const action = intent === 'install' ? 'installed' : 'updated';
        const pendingActions = await recordPendingAction({ type: action, pluginId, version });

        logInfo('Plugin installed', { pluginId, version, method: usedMethod, action });

        return {
          ok: true,
          action,
          pluginId,
          version,
          previousVersion: target.installedVersion,
          backupId,
          method: usedMethod,
          restartRequired: false,
          pendingActions,
        };
      } finally {
        await safeRemove(previewDir);
        if (stageDir) await safeRemove(stageDir);
      }
    });
  }

  async function uninstallPlugin({ pluginId, targetRevision } = {}) {
    if (!isValidPluginId(pluginId)) {
      throw new AppError('INVALID_ARGUMENTS', `Invalid plugin id: ${String(pluginId)}`, { status: 400 });
    }
    if (pluginId === selfPluginId) {
      throw new AppError('SELF_PROTECTED', 'Cannot uninstall miniapp-market itself', { status: 403 });
    }

    assertSupportedMutationHost();

    return coordination.write(async () => {
      const settings = await loadSettings();
      const pluginsDir = await resolvePluginsDir();
      assertTargetRevision(pluginsDir, pluginId, targetRevision);
      await resolveInterruptedSwap(pluginsDir, pluginId);
      const revision = assertTargetRevision(pluginsDir, pluginId, targetRevision);
      const targetDir = path.join(pluginsDir, pluginId);
      const targetStats = await statOrNull(targetDir);

      if (targetStats === null || !targetStats.isDirectory()) {
        throw new AppError('PLUGIN_NOT_FOUND', `Plugin is not installed: ${pluginId}`, { status: 404 });
      }

      requireOwnership(targetDir, pluginId);
      const version = await readExistingVersion(targetDir);
      const backup = await replaceInstalledPlugin({
        pluginsDir, pluginId, reason: 'uninstall', version, targetRevision: revision,
      });

      await pruneAfterMutation(pluginId, settings, backup.backupId, targetDir);
      const pendingActions = await recordPendingAction({
        type: 'uninstalled',
        pluginId,
        version: version ?? backup.version,
      });

      logInfo('Plugin uninstalled', { pluginId, version });

      return {
        ok: true,
        pluginId,
        backupId: backup.backupId,
        restartRequired: false,
        pendingActions,
      };
    });
  }

  async function rollbackPlugin({ pluginId, backupId, targetRevision } = {}) {
    if (!isValidPluginId(pluginId)) {
      throw new AppError('INVALID_ARGUMENTS', `Invalid plugin id: ${String(pluginId)}`, { status: 400 });
    }
    if (pluginId === selfPluginId) {
      throw new AppError('SELF_PROTECTED', 'Cannot roll back miniapp-market itself', { status: 403 });
    }
    if (typeof backupId !== 'string' || !BACKUP_ID_RE.test(backupId)) {
      throw new AppError('INVALID_ARGUMENTS', `Invalid backup id: ${String(backupId)}`, { status: 400 });
    }

    assertSupportedMutationHost();

    return coordination.write(async () => {
      const settings = await loadSettings();
      const pluginsDir = await resolvePluginsDir();
      assertTargetRevision(pluginsDir, pluginId, targetRevision);
      await resolveInterruptedSwap(pluginsDir, pluginId);
      const revision = assertTargetRevision(pluginsDir, pluginId, targetRevision);
      const backup = await inspectBackup(dataDir, pluginsDir, pluginId, backupId, { selfPluginId, verifyFiles: true });
      if (backup === null) {
        throw new AppError('BACKUP_NOT_FOUND', `Backup was not found: ${backupId}`, { status: 404 });
      }

      if (!backup.managed) {
        throw new AppError('PLUGIN_NOT_MARKET_MANAGED', 'This backup is not managed by this market', { status: 403 });
      }
      const targetDir = path.join(pluginsDir, pluginId);
      if (revision !== 'absent') requireOwnership(targetDir, pluginId);
      const backupPayloadDir = path.join(backup.path, 'payload');
      await mkdir(pluginsDir, { recursive: true });
      const stageDir = path.join(pluginsDir, `.miniapp-market-stage-${pluginId}-${randomSuffix()}`);
      try {
        await cp(backupPayloadDir, stageDir, {
          recursive: true,
          dereference: false,
          filter: (source) => !COPY_SKIPPED_NAMES.has(path.basename(source)),
        });

        // Only the market's authenticated metadata is excluded from the upstream package budget.
        requireOwnership(targetDir, pluginId, stageDir);
        await rm(path.join(stageDir, OWNERSHIP_MARKER));
        const validated = await validateStagedPackage(stageDir, pluginId);
        await stampMarketOwnership(dataDir, stageDir, targetDir, pluginId);
        const targetStats = await lstatOrNull(targetDir);
        assertTargetRevision(pluginsDir, pluginId, revision);
        if (targetStats) requireOwnership(targetDir, pluginId);
        let safetyBackupId = null;

        if (targetStats !== null && targetStats.isDirectory()) {
          const currentVersion = await readExistingVersion(targetDir);
          const safety = await replaceInstalledPlugin({
            pluginsDir,
            pluginId,
            stageDir,
            reason: 'rollback',
            version: currentVersion,
            targetRevision: revision,
            activationMessage: 'Could not restore the backup',
          });
          safetyBackupId = safety.backupId;
        } else {
          try {
            await rename(stageDir, targetDir);
            coordination.changed(pluginsDir, pluginId);
          } catch (error) {
            throw toSwapError(error, 'Could not restore the backup');
          }
        }

        if (safetyBackupId) await pruneAfterMutation(pluginId, settings, safetyBackupId, targetDir);
        const restoredVersion = readTextValue(validated.pluginJson.version) ?? '0.0.0';
        const pendingActions = await recordPendingAction({
          type: 'rollback',
          pluginId,
          version: restoredVersion,
        });

        logInfo('Plugin rolled back', { pluginId, restoredVersion, backupId });

        return {
          ok: true,
          pluginId,
          restoredVersion,
          safetyBackupId,
          restartRequired: false,
          pendingActions,
        };
      } finally {
        await safeRemove(stageDir);
      }
    });
  }

  async function deletePluginBackup({ pluginId, backupId } = {}) {
    if (!isValidPluginId(pluginId) || typeof backupId !== 'string' || !BACKUP_ID_RE.test(backupId)) {
      throw new AppError('INVALID_ARGUMENTS', 'Invalid plugin id or backup id', { status: 400 });
    }
    return coordination.write(async () => {
      const pluginsDir = await resolvePluginsDir();
      if (platformSupportsChanges(platform)) await recoverSwap(pluginsDir, pluginId);
      const backup = await inspectBackup(dataDir, pluginsDir, pluginId, backupId, { selfPluginId, verifyFiles: true });
      if (!backup?.managed) {
        throw new AppError('BACKUP_NOT_FOUND', 'Managed backup not found', { status: 404 });
      }
      if (backup.protected) {
        throw new AppError('BACKUP_PROTECTED', 'This backup may be needed to recover an interrupted change', {
          status: 409,
          detail: { pluginId, backupId },
        });
      }
      await deleteBackup(dataDir, pluginId, backupId);
      return { ok: true };
    });
  }

  async function clearRepoCache(afterClear = () => coordination.write(() => coordination.invalidateSource())) {
    return coordination.prepare(async () => {
      await removeDirWithRetry(path.join(dataDir, 'repo-cache'));
      await afterClear();
      return { ok: true };
    });
  }

  return {
    previewInstall, installPlugin, uninstallPlugin, rollbackPlugin, deletePluginBackup, clearRepoCache,
    dispose, cleanAbandonedPreviews, recoverInterruptedSwaps,
  };
}
