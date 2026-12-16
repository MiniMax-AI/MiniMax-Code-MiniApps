/**
 * Install, update, uninstall and rollback for community MiniApps.
 *
 * Every operation downloads into a staging directory inside the plugins directory, validates the
 * staged package for portable layout and integrity, then swaps it into place. Replacing an
 * existing plugin is always reversible: the previous content is backed up first and the swap is
 * performed with directory renames so a failure can be rolled back in place.
 */

import { execFile } from 'node:child_process';
import { cp, lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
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
import { BACKUP_ID_RE, createBackup } from './local-plugins.mjs';

export const PORTABLE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/u;

export const MIN_SUPPORTED_HOST_VERSION = '3.1.26';
export const SUPPORTED_HOST_PLATFORM = 'win32';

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
const COPY_SKIPPED_NAMES = new Set(['node_modules', '.git']);
const IN_USE_MESSAGE = 'Plugin files are currently in use; close the MiniApp in MiniMax Code first';
const BUSY_ERROR_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);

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

async function readJsonIfPresent(filePath) {
  let text;
  try {
    text = await readFile(filePath, 'utf8');
  } catch {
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

    const complete = (error, stdout, stderr) => {
      if (settled) return;
      settled = true;
      if (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      resolve({ stdout: toOutputText(stdout), stderr: toOutputText(stderr) });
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
export async function checkGitAvailable(execFileImpl = execFile) {
  const impl = typeof execFileImpl === 'function' ? execFileImpl : execFile;
  try {
    const { stdout } = await invokeExec(impl, 'git', ['--version'], buildExecOptions({ timeout: GIT_CHECK_TIMEOUT_MS }));
    const version = readTextValue(stdout);
    if (version === null) return { available: false, version: null };
    return { available: true, version };
  } catch {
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
  for (const segment of segments) checkPortableSegment(segment, relativePath);

  const collidingKey = relativePath.toLowerCase();
  const existing = state.seen.get(collidingKey);
  if (typeof existing === 'string' && existing !== relativePath) {
    throw validationError(`Paths differ only by case: ${existing} and ${relativePath}`);
  }
  state.seen.set(collidingKey, relativePath);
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
  if (typeof packageJson.mcode.miniApp !== 'string' || packageJson.mcode.miniApp.length === 0) {
    throw validationError('package.json mcode.miniApp must be a non-empty string');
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
} = {}) {
  if (typeof dataDir !== 'string' || dataDir.length === 0) {
    throw new AppError('INVALID_ARGUMENTS', 'dataDir is required', { status: 400 });
  }

  const runExecImpl = toExecImplementation(execFileImpl);
  const effectiveFetch = typeof fetchImpl === 'function' ? fetchImpl : null;
  let activeMutation = null;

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
    } catch (error) {
      logWarn('Could not remove a temporary directory', { dirPath, reason: errorMessage(error) });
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

  async function resolvePluginsDir(settings) {
    if (configStore && typeof configStore.getEffectivePluginsDir === 'function') {
      try {
        const resolved = await configStore.getEffectivePluginsDir();
        const resolvedPath = readTextValue(
          typeof resolved === 'string' ? resolved : resolved?.path,
        );
        if (resolvedPath !== null) return path.resolve(resolvedPath);
      } catch (error) {
        logWarn('Could not resolve the plugins directory from settings', { reason: errorMessage(error) });
      }
    }

    const custom = readTextValue(settings.customPluginsDir);
    if (custom !== null) return path.resolve(custom);
    return path.join(dataDir, 'plugins');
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

  async function findCatalogEntry(pluginId, signal) {
    if (!catalogService || typeof catalogService.getCatalog !== 'function') {
      throw new AppError('CATALOG_UNAVAILABLE', 'Catalog service is not available', { status: 503 });
    }
    const catalog = await catalogService.getCatalog({ refresh: false, signal });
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
    const remaining = readRateLimitHeader(envelope, 'x-ratelimit-remaining');
    const retryAfter = readRateLimitHeader(envelope, 'retry-after');
    const apiMessage = typeof envelope?.data?.message === 'string' ? envelope.data.message : '';
    if (
      status === 429 ||
      remaining === '0' ||
      (status === 403 && (Boolean(retryAfter) || /rate limit/i.test(apiMessage)))
    ) {
      throw new AppError('GITHUB_RATE_LIMITED', 'GitHub API rate limit exceeded', { status: 429 });
    }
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
    if (typeof githubToken === 'string' && githubToken.length > 0) {
      headers.Authorization = `Bearer ${githubToken}`;
    }

    const treeUrl = `${trimTrailingSlashes(apiBaseUrl)}/repos/${REPOSITORY_SLUG}/git/trees/${REPOSITORY_BRANCH}?recursive=1`;
    const tree = await requestTree(treeUrl, headers, signal);

    if (tree?.truncated === true) {
      throw new AppError('DOWNLOAD_FAILED', 'GitHub returned a truncated repository tree', { status: 502 });
    }

    const prefix = `${trimTrailingSlashes(repoPath)}/`;
    const blobs = [];
    const treeEntries = Array.isArray(tree?.tree) ? tree.tree : [];
    for (const item of treeEntries) {
      if (!isPlainObject(item)) continue;
      if (item.type !== 'blob') continue;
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
      blobs.push({ repositoryPath: item.path, relativePath });
    }

    if (blobs.length === 0) {
      throw new AppError('DOWNLOAD_FAILED', `No files were found for ${repoPath}`, { status: 502 });
    }

    await mkdir(stageDir, { recursive: true });
    const rawPrefix = `${trimTrailingSlashes(rawBaseUrl)}/${REPOSITORY_SLUG}/${REPOSITORY_BRANCH}`;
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
      const remaining = readRateLimitHeader(result, 'x-ratelimit-remaining');
      const retryAfter = readRateLimitHeader(result, 'retry-after');
      if (status === 429 || remaining === '0' || (status === 403 && Boolean(retryAfter))) {
        throw new AppError('GITHUB_RATE_LIMITED', 'GitHub API rate limit exceeded', { status: 429 });
      }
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
      await writeFile(destination, result.buffer);
    };

    const workerCount = Math.max(1, Math.min(DOWNLOAD_CONCURRENCY, blobs.length));
    const workers = Array.from({ length: workerCount }, async () => {
      for (;;) {
        const index = cursor;
        cursor += 1;
        if (index >= blobs.length) return;
        await downloadOne(blobs[index]);
      }
    });
    await Promise.all(workers);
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

    try {
      await runExec('git', ['-C', repoCacheDir, 'sparse-checkout', 'set', '--cone', repoPath], { signal });
      await runExec(
        'git',
        ['-C', repoCacheDir, 'checkout', '-f', fetchHeadAvailable ? 'FETCH_HEAD' : 'HEAD'],
        { signal },
      );
    } catch (error) {
      return retryFreshClone(toDownloadError(error, 'git checkout failed'));
    }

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
  }

  function assertSupportedMutationHost() {
    if (platform === SUPPORTED_HOST_PLATFORM) return;
    throw new AppError(
      'HOST_UNSUPPORTED',
      `Plugin changes are only verified on Windows with MiniMax Code ${MIN_SUPPORTED_HOST_VERSION} or newer`,
      {
        status: 403,
        detail: {
          platform,
          supportedPlatform: SUPPORTED_HOST_PLATFORM,
          minHostVersion: MIN_SUPPORTED_HOST_VERSION,
        },
      },
    );
  }

  async function runMutation(name, task) {
    if (activeMutation !== null) {
      throw new AppError('MUTATION_BUSY', 'Another install/uninstall/rollback operation is in progress', { status: 409 });
    }
    activeMutation = name;
    try {
      return await task();
    } finally {
      activeMutation = null;
    }
  }

  async function installPlugin({ pluginId, signal } = {}) {
    if (!isValidPluginId(pluginId)) {
      throw new AppError('INVALID_ARGUMENTS', `Invalid plugin id: ${String(pluginId)}`, { status: 400 });
    }
    if (pluginId === selfPluginId) {
      throw new AppError('SELF_PROTECTED', 'Cannot overwrite miniapp-market itself', { status: 403 });
    }

    assertSupportedMutationHost();

    return runMutation('install', async () => {
      const settings = await loadSettings();
      const pluginsDir = await resolvePluginsDir(settings);
      const entry = await findCatalogEntry(pluginId, signal);
      const repoPath = resolveRepoPath(entry, pluginId);

      await mkdir(pluginsDir, { recursive: true });
      const stageDir = path.join(pluginsDir, `.miniapp-market-stage-${pluginId}-${randomSuffix()}`);

      try {
        const gitCloneUrl = pickText(settings.gitCloneUrl, DEFAULT_GIT_CLONE_URL);
        const apiBaseUrl = pickText(settings.apiBaseUrl, DEFAULT_API_BASE);
        const rawBaseUrl = pickText(settings.rawBaseUrl, DEFAULT_RAW_BASE);
        const githubToken = pickText(settings.githubToken);
        const downloadMethod = normalizeDownloadMethod(settings.downloadMethod);

        let usedMethod = null;

        if (downloadMethod === 'git' || downloadMethod === 'auto') {
          const git = await checkGitAvailable(runExecImpl);
          if (git.available) {
            try {
              await downloadViaGit({ repoPath, gitCloneUrl, stageDir, signal });
              usedMethod = 'git';
            } catch (error) {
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
          await downloadViaApi({ repoPath, apiBaseUrl, rawBaseUrl, githubToken, stageDir, signal });
          usedMethod = 'api';
        }

        const validated = await validateStagedPackage(stageDir, pluginId);
        const targetDir = path.join(pluginsDir, pluginId);
        const targetStats = await statOrNull(targetDir);
        const isUpdate = targetStats !== null && targetStats.isDirectory();
        const previousVersion = isUpdate ? await readExistingVersion(targetDir) : null;
        let backupId = null;

        if (isUpdate) {
          const backup = await createBackup(dataDir, pluginsDir, pluginId, {
            reason: 'update',
            version: previousVersion ?? '0.0.0',
            maxBackupsPerPlugin: normalizeMaxBackups(settings.maxBackupsPerPlugin),
          });
          backupId = backup.backupId;

          const oldDir = path.join(pluginsDir, `.miniapp-market-old-${pluginId}-${randomSuffix()}`);
          try {
            await rename(targetDir, oldDir);
          } catch (error) {
            throw toSwapError(error, 'Could not move the installed plugin aside');
          }

          try {
            await rename(stageDir, targetDir);
          } catch (error) {
            try {
              await rename(oldDir, targetDir);
            } catch (restoreError) {
              logWarn('Could not restore the previous plugin directory', {
                pluginId,
                reason: errorMessage(restoreError),
              });
            }
            throw toSwapError(error, 'Could not activate the staged plugin');
          }

          await safeRemove(oldDir);
        } else {
          try {
            await rename(stageDir, targetDir);
          } catch (error) {
            throw toSwapError(error, 'Could not activate the staged plugin');
          }
        }

        const version = readTextValue(validated.pluginJson.version) ?? '0.0.0';
        const action = isUpdate ? 'updated' : 'installed';
        const pendingActions = await recordPendingAction({ type: action, pluginId, version });

        logInfo('Plugin installed', { pluginId, version, method: usedMethod, action });

        return {
          ok: true,
          action,
          pluginId,
          version,
          previousVersion: previousVersion ?? null,
          backupId,
          method: usedMethod,
          restartRequired: false,
          pendingActions,
        };
      } finally {
        if ((await statOrNull(stageDir)) !== null) await safeRemove(stageDir);
      }
    });
  }

  async function uninstallPlugin({ pluginId } = {}) {
    if (!isValidPluginId(pluginId)) {
      throw new AppError('INVALID_ARGUMENTS', `Invalid plugin id: ${String(pluginId)}`, { status: 400 });
    }
    if (pluginId === selfPluginId) {
      throw new AppError('SELF_PROTECTED', 'Cannot uninstall miniapp-market itself', { status: 403 });
    }

    assertSupportedMutationHost();

    return runMutation('uninstall', async () => {
      const settings = await loadSettings();
      const pluginsDir = await resolvePluginsDir(settings);
      const targetDir = path.join(pluginsDir, pluginId);
      const targetStats = await statOrNull(targetDir);

      if (targetStats === null || !targetStats.isDirectory()) {
        throw new AppError('PLUGIN_NOT_FOUND', `Plugin is not installed: ${pluginId}`, { status: 404 });
      }

      const version = await readExistingVersion(targetDir);
      const backup = await createBackup(dataDir, pluginsDir, pluginId, {
        reason: 'uninstall',
        version: version ?? '0.0.0',
        maxBackupsPerPlugin: normalizeMaxBackups(settings.maxBackupsPerPlugin),
      });

      const oldDir = path.join(pluginsDir, `.miniapp-market-old-${pluginId}-${randomSuffix()}`);
      try {
        await rename(targetDir, oldDir);
      } catch (error) {
        throw toSwapError(error, 'Could not remove the installed plugin');
      }
      await safeRemove(oldDir);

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

  async function rollbackPlugin({ pluginId, backupId } = {}) {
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

    return runMutation('rollback', async () => {
      const settings = await loadSettings();
      const pluginsDir = await resolvePluginsDir(settings);
      const backupPayloadDir = path.join(dataDir, 'backups', pluginId, backupId, 'payload');

      const payloadStats = await statOrNull(backupPayloadDir);
      if (payloadStats === null || !payloadStats.isDirectory()) {
        throw new AppError('BACKUP_NOT_FOUND', `Backup was not found: ${backupId}`, { status: 404 });
      }

      await mkdir(pluginsDir, { recursive: true });
      const stageDir = path.join(pluginsDir, `.miniapp-market-stage-${pluginId}-${randomSuffix()}`);
      const targetDir = path.join(pluginsDir, pluginId);

      try {
        await cp(backupPayloadDir, stageDir, {
          recursive: true,
          dereference: false,
          filter: (source) => !COPY_SKIPPED_NAMES.has(path.basename(source)),
        });

        const validated = await validateStagedPackage(stageDir, pluginId);
        const targetStats = await statOrNull(targetDir);
        let safetyBackupId = null;

        if (targetStats !== null && targetStats.isDirectory()) {
          const currentVersion = await readExistingVersion(targetDir);
          const safety = await createBackup(dataDir, pluginsDir, pluginId, {
            reason: 'rollback',
            version: currentVersion ?? '0.0.0',
            maxBackupsPerPlugin: normalizeMaxBackups(settings.maxBackupsPerPlugin),
          });
          safetyBackupId = safety.backupId;

          const oldDir = path.join(pluginsDir, `.miniapp-market-old-${pluginId}-${randomSuffix()}`);
          try {
            await rename(targetDir, oldDir);
          } catch (error) {
            throw toSwapError(error, 'Could not move the installed plugin aside');
          }

          try {
            await rename(stageDir, targetDir);
          } catch (error) {
            try {
              await rename(oldDir, targetDir);
            } catch (restoreError) {
              logWarn('Could not restore the previous plugin directory', {
                pluginId,
                reason: errorMessage(restoreError),
              });
            }
            throw toSwapError(error, 'Could not restore the backup');
          }

          await safeRemove(oldDir);
        } else {
          try {
            await rename(stageDir, targetDir);
          } catch (error) {
            throw toSwapError(error, 'Could not restore the backup');
          }
        }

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
        if ((await statOrNull(stageDir)) !== null) await safeRemove(stageDir);
      }
    });
  }

  async function clearRepoCache() {
    return runMutation('clear-cache', async () => {
      await safeRemove(path.join(dataDir, 'repo-cache'));
      return { ok: true };
    });
  }

  return { installPlugin, uninstallPlugin, rollbackPlugin, clearRepoCache };
}
