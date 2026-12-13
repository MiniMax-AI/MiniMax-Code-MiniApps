/**
 * Settings, paths and atomic file writes for the MiniApp Market runtime.
 *
 * The store keeps two small JSON files inside `dataDir`: `settings.json` (user preferences, mode
 * 0o600) and `pending-restart.json` (actions that need a restart before they take effect).
 * Everything is written through `atomicWriteFile`, so a crash mid-write cannot truncate either one.
 */

import { chmod, mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomBytes } from 'node:crypto';

import {
  AppError,
  DEFAULT_API_BASE,
  DEFAULT_GIT_CLONE_URL,
  DEFAULT_RAW_BASE,
  validateHttpsUrl,
} from './http-utils.mjs';

export const SELF_PLUGIN_ID = 'miniapp-market';
export const PLUGIN_ID_RE = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u;
export const AUTHOR_RE = /^[a-z0-9](?:[a-z0-9-]{0,38})$/u;

const MAX_PLUGIN_ID_LENGTH = 80;
const MAX_PENDING_ACTIONS = 50;
const SETTINGS_MODE = 0o600;
const DOWNLOAD_METHODS = new Set(['auto', 'git', 'api']);
const MIN_BACKUPS = 1;
const MAX_BACKUPS = 20;

const DEFAULT_SETTINGS = Object.freeze({
  customPluginsDir: '',
  rawBaseUrl: DEFAULT_RAW_BASE,
  gitCloneUrl: DEFAULT_GIT_CLONE_URL,
  apiBaseUrl: DEFAULT_API_BASE,
  downloadMethod: 'auto',
  maxBackupsPerPlugin: 5,
  githubToken: '',
});

export function isValidPluginId(id) {
  return (
    typeof id === 'string' && id.length <= MAX_PLUGIN_ID_LENGTH && PLUGIN_ID_RE.test(id)
  );
}

export function isValidAuthor(author) {
  return typeof author === 'string' && AUTHOR_RE.test(author);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Absolute, traversal-free directory path check shared by the settings writer and reader.
 */
function isSafeAbsoluteDir(value) {
  if (typeof value !== 'string' || value === '') return false;
  if (value.includes('\0')) return false;
  if (!path.isAbsolute(value)) return false;
  const segments = value.split(/[\\/]+/u);
  return !segments.includes('..');
}

/**
 * Normalize a directory path and drop trailing separators, keeping a drive or share root intact.
 *
 * `path.normalize` keeps a trailing separator, which would otherwise leak into stored settings and
 * make the same directory compare unequal to itself.
 */
function normalizeDirPath(value) {
  const normalized = path.normalize(value);
  if (normalized === path.parse(normalized).root) return normalized;
  return normalized.replace(/[\\/]+$/u, '');
}

/**
 * Write `content` to `filePath` through a temporary sibling file plus `rename`.
 *
 * The temporary file keeps `mode` when given, otherwise the target's current mode, otherwise the
 * process default. A failed write removes the temporary file before rethrowing.
 */
export async function atomicWriteFile(filePath, content, { mode } = {}) {
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true });

  let effectiveMode = mode;
  if (effectiveMode === undefined) {
    try {
      const existing = await stat(filePath);
      effectiveMode = existing.mode & 0o777;
    } catch {
      effectiveMode = undefined;
    }
  }

  const tmpPath = path.join(
    dir,
    `.tmp-${path.basename(filePath)}-${randomBytes(6).toString('hex')}`,
  );

  try {
    await writeFile(tmpPath, content, { encoding: 'utf8', mode: effectiveMode ?? 0o600 });
    // `mode` only applies when the file is created, so enforce it after the fact.
    if (effectiveMode !== undefined) await chmod(tmpPath, effectiveMode);
    await rename(tmpPath, filePath);
  } catch (error) {
    await unlink(tmpPath).catch(() => undefined);
    throw error;
  }
}

/**
 * Work out where installed plugins live, in priority order:
 * an explicit custom directory, the Host's own `plugins` folder, a `plugins` folder beside an
 * ancestor of `dataDir`, then `~/.minimax/plugins`.
 */
export function resolvePluginsDir({ pluginRoot, dataDir, customPluginsDir } = {}) {
  if (typeof customPluginsDir === 'string' && customPluginsDir.trim() !== '') {
    if (!path.isAbsolute(customPluginsDir)) {
      throw new AppError('INVALID_ARGUMENTS', 'customPluginsDir must be an absolute path', {
        status: 400,
        detail: { field: 'customPluginsDir' },
      });
    }
    const normalized = normalizeDirPath(customPluginsDir);
    return { path: normalized, source: 'custom', exists: existsSync(normalized) };
  }

  if (typeof pluginRoot === 'string' && pluginRoot.trim() !== '') {
    const parent = path.dirname(pluginRoot);
    if (path.basename(parent) === 'plugins') {
      const hostRoot = path.dirname(parent);
      const hostMarker =
        existsSync(path.join(hostRoot, 'config.yaml')) || existsSync(path.join(hostRoot, 'v2'));
      if (hostMarker) return { path: parent, source: 'pluginRoot', exists: true };
    }
  }

  if (typeof dataDir === 'string' && dataDir.trim() !== '') {
    const seen = new Set();
    let current = path.resolve(dataDir);
    for (;;) {
      if (seen.has(current)) break;
      seen.add(current);

      if (
        existsSync(path.join(current, 'plugins')) &&
        (existsSync(path.join(current, 'config.yaml')) || existsSync(path.join(current, 'v2')))
      ) {
        return {
          path: path.join(current, 'plugins'),
          source: 'dataDirAncestor',
          exists: true,
        };
      }

      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }

  const fallback = path.join(os.homedir(), '.minimax', 'plugins');
  return { path: fallback, source: 'default', exists: existsSync(fallback) };
}

function normalizeCustomPluginsDir(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (trimmed === '') return '';
  return isSafeAbsoluteDir(trimmed) ? normalizeDirPath(trimmed) : '';
}

function normalizeBaseUrl(value, fallback) {
  try {
    return validateHttpsUrl(value, { allowEmpty: false, allowLocalHttp: true });
  } catch {
    return fallback;
  }
}

function normalizeBackupCount(value) {
  if (!Number.isInteger(value)) return DEFAULT_SETTINGS.maxBackupsPerPlugin;
  if (value < MIN_BACKUPS || value > MAX_BACKUPS) return DEFAULT_SETTINGS.maxBackupsPerPlugin;
  return value;
}

/**
 * Merge a raw settings object with the defaults, discarding anything invalid or unknown.
 */
function normalizeSettings(raw) {
  const source = isPlainObject(raw) ? raw : {};
  return {
    customPluginsDir: normalizeCustomPluginsDir(source.customPluginsDir),
    rawBaseUrl: normalizeBaseUrl(source.rawBaseUrl, DEFAULT_SETTINGS.rawBaseUrl),
    gitCloneUrl: normalizeBaseUrl(source.gitCloneUrl, DEFAULT_SETTINGS.gitCloneUrl),
    apiBaseUrl: normalizeBaseUrl(source.apiBaseUrl, DEFAULT_SETTINGS.apiBaseUrl),
    downloadMethod: DOWNLOAD_METHODS.has(source.downloadMethod)
      ? source.downloadMethod
      : DEFAULT_SETTINGS.downloadMethod,
    maxBackupsPerPlugin: normalizeBackupCount(source.maxBackupsPerPlugin),
    githubToken: typeof source.githubToken === 'string' ? source.githubToken.trim() : '',
  };
}

/**
 * Shape returned to callers: the token is reduced to a boolean flag.
 */
function sanitizeSettings(settings) {
  return {
    customPluginsDir: settings.customPluginsDir,
    rawBaseUrl: settings.rawBaseUrl,
    gitCloneUrl: settings.gitCloneUrl,
    apiBaseUrl: settings.apiBaseUrl,
    downloadMethod: settings.downloadMethod,
    maxBackupsPerPlugin: settings.maxBackupsPerPlugin,
    hasGithubToken: Boolean(settings.githubToken),
  };
}

function normalizePendingAction(entry) {
  if (!isPlainObject(entry)) return null;
  const type = typeof entry.type === 'string' ? entry.type.trim() : '';
  if (type === '') return null;
  const action = {
    type,
    pluginId: typeof entry.pluginId === 'string' ? entry.pluginId : '',
    at: typeof entry.at === 'string' ? entry.at : '',
  };
  if (typeof entry.version === 'string' && entry.version !== '') action.version = entry.version;
  return action;
}

export function createConfigStore({ dataDir, pluginRoot, logger } = {}) {
  if (typeof dataDir !== 'string' || dataDir.trim() === '') {
    throw new AppError('INVALID_ARGUMENTS', 'dataDir is required', { status: 500 });
  }

  const settingsPath = path.join(dataDir, 'settings.json');
  const pendingRestartPath = path.join(dataDir, 'pending-restart.json');

  async function readJsonFile(filePath) {
    let raw;
    try {
      raw = await readFile(filePath, 'utf8');
    } catch (error) {
      if (error && error.code === 'ENOENT') return null;
      throw error;
    }

    try {
      return JSON.parse(raw);
    } catch {
      logger?.warn?.('Ignoring unreadable JSON file', { file: path.basename(filePath) });
      return null;
    }
  }

  async function persist(filePath, value) {
    await atomicWriteFile(filePath, `${JSON.stringify(value, null, 2)}\n`, {
      mode: SETTINGS_MODE,
    });
  }

  async function loadSettings() {
    return normalizeSettings(await readJsonFile(settingsPath));
  }

  async function saveSettings(patch) {
    if (!isPlainObject(patch)) {
      throw new AppError('INVALID_ARGUMENTS', 'Invalid settings payload', { status: 400 });
    }

    const next = await loadSettings();

    if (Object.hasOwn(patch, 'customPluginsDir') && patch.customPluginsDir !== undefined) {
      const value = patch.customPluginsDir;
      if (typeof value !== 'string') {
        throw new AppError('INVALID_ARGUMENTS', 'customPluginsDir must be an absolute path', {
          status: 400,
          detail: { field: 'customPluginsDir' },
        });
      }
      const trimmed = value.trim();
      if (trimmed !== '' && !isSafeAbsoluteDir(trimmed)) {
        throw new AppError('INVALID_ARGUMENTS', 'customPluginsDir must be an absolute path', {
          status: 400,
          detail: { field: 'customPluginsDir' },
        });
      }
      next.customPluginsDir = trimmed === '' ? '' : normalizeDirPath(trimmed);
    }

    for (const field of ['rawBaseUrl', 'apiBaseUrl', 'gitCloneUrl']) {
      if (!Object.hasOwn(patch, field) || patch[field] === undefined) continue;
      try {
        next[field] = validateHttpsUrl(patch[field], {
          allowEmpty: false,
          allowLocalHttp: true,
        });
      } catch {
        throw new AppError('INVALID_ARGUMENTS', `Invalid ${field}`, {
          status: 400,
          detail: { field },
        });
      }
    }

    if (Object.hasOwn(patch, 'downloadMethod') && patch.downloadMethod !== undefined) {
      const value = patch.downloadMethod;
      if (typeof value !== 'string' || !DOWNLOAD_METHODS.has(value)) {
        throw new AppError('INVALID_ARGUMENTS', 'Invalid downloadMethod', {
          status: 400,
          detail: { field: 'downloadMethod', allowed: [...DOWNLOAD_METHODS] },
        });
      }
      next.downloadMethod = value;
    }

    if (Object.hasOwn(patch, 'maxBackupsPerPlugin') && patch.maxBackupsPerPlugin !== undefined) {
      const raw = patch.maxBackupsPerPlugin;
      const value =
        typeof raw === 'string' && /^\d+$/u.test(raw.trim()) ? Number(raw.trim()) : raw;
      if (!Number.isInteger(value) || value < MIN_BACKUPS || value > MAX_BACKUPS) {
        throw new AppError('INVALID_ARGUMENTS', 'Invalid maxBackupsPerPlugin', {
          status: 400,
          detail: { field: 'maxBackupsPerPlugin', min: MIN_BACKUPS, max: MAX_BACKUPS },
        });
      }
      next.maxBackupsPerPlugin = value;
    }

    if (patch.clearGithubToken === true) {
      next.githubToken = '';
    } else if (typeof patch.githubToken === 'string' && patch.githubToken.trim() !== '') {
      next.githubToken = patch.githubToken.trim();
    }

    await persist(settingsPath, next);
    return sanitizeSettings(next);
  }

  async function getSanitizedSettings() {
    return sanitizeSettings(await loadSettings());
  }

  async function getEffectivePluginsDir() {
    const settings = await loadSettings();
    return resolvePluginsDir({
      pluginRoot,
      dataDir,
      customPluginsDir: settings.customPluginsDir,
    });
  }

  async function loadPendingRestart() {
    const raw = await readJsonFile(pendingRestartPath);
    const source = isPlainObject(raw) ? raw : {};
    const actions = Array.isArray(source.actions)
      ? source.actions
          .map(normalizePendingAction)
          .filter((action) => action !== null)
          .slice(-MAX_PENDING_ACTIONS)
      : [];

    return {
      restartRequired: Boolean(source.restartRequired) && actions.length > 0,
      actions,
    };
  }

  async function recordPendingAction(action) {
    if (!isPlainObject(action) || typeof action.type !== 'string' || action.type.trim() === '') {
      throw new AppError('INVALID_ARGUMENTS', 'Pending action requires a type', {
        status: 400,
      });
    }

    const current = await loadPendingRestart();
    const entry = { ...action, type: action.type.trim(), at: new Date().toISOString() };
    const state = {
      restartRequired: true,
      actions: [...current.actions, entry].slice(-MAX_PENDING_ACTIONS),
    };

    await persist(pendingRestartPath, state);
    return state;
  }

  async function clearPendingRestart() {
    const state = { restartRequired: false, actions: [] };
    await persist(pendingRestartPath, state);
    return state;
  }

  return {
    settingsPath,
    pendingRestartPath,
    loadSettings,
    saveSettings,
    getSanitizedSettings,
    getEffectivePluginsDir,
    loadPendingRestart,
    recordPendingAction,
    clearPendingRestart,
  };
}
