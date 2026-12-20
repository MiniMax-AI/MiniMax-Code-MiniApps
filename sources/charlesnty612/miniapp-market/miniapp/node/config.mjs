/**
 * Settings, paths and atomic file writes for the MiniApp Market runtime.
 *
 * The store keeps two small JSON files inside `dataDir`: `settings.json` (user preferences, mode
 * 0o600) and `pending-restart.json` (recent actions shown in the change-notice banner; filename kept for compatibility).
 * Everything is written through `atomicWriteFile`, so a crash mid-write cannot truncate either one.
 */

import { chmod, mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { lstatSync } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

import {
  AppError,
  DEFAULT_API_BASE,
  DEFAULT_GIT_CLONE_URL,
  DEFAULT_RAW_BASE,
  REPOSITORY_SLUG,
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
 * The active MiniMax Code profile stores this package’s persistent data at
 * <active profile>/v2/plugin-data/liveboards/<encoded plugin id>.
 * The running package may itself be in the official cache or runtime staging, so its source
 * path says nothing about where the active profile installs local plugins.
 */
export function resolvePluginsDir({ dataDir, pluginId } = {}) {
  const unresolved = { path: '', source: 'unresolved', exists: false };
  if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir)) return unresolved;

  const data = path.normalize(dataDir);
  const liveboards = path.dirname(data);
  const pluginData = path.dirname(liveboards);
  const v2 = path.dirname(pluginData);
  const profile = path.dirname(v2);
  if (
    path.basename(liveboards) !== 'liveboards' ||
    path.basename(pluginData) !== 'plugin-data' ||
    path.basename(v2) !== 'v2' ||
    profile === path.parse(profile).root ||
    (pluginId && path.basename(data) !== encodeURIComponent(pluginId))
  ) return unresolved;

  const plugins = path.join(profile, 'plugins');
  try {
    // Reject symlinks (including dangling ones), files and inaccessible locations. A missing
    // plugins directory alone is valid on a fresh profile and may be created by an install.
    for (const dir of [profile, v2, pluginData, liveboards, data]) {
      if (!lstatSync(dir).isDirectory()) return unresolved;
    }
    try {
      if (!lstatSync(plugins).isDirectory()) return unresolved;
    } catch (error) {
      if (error?.code !== 'ENOENT') return unresolved;
      return { path: plugins, source: 'hostProfile', exists: false };
    }
    return { path: plugins, source: 'hostProfile', exists: true };
  } catch {
    return unresolved;
  }
}

function validateSourceUrl(field, value) {
  const url = validateHttpsUrl(value, { allowLocalHttp: true });
  // Older settings suggested a repository endpoint. Repair only the two
  // known public GitHub forms, leaving mirror paths and other origins intact.
  if (field === 'apiBaseUrl' && (
    url.toLowerCase() === `${DEFAULT_API_BASE}/repos/${REPOSITORY_SLUG}`.toLowerCase() ||
    url.toLowerCase() === `${DEFAULT_API_BASE}/repos/owner/repo`
  )) return DEFAULT_API_BASE;
  return url;
}

function sourceUrlOrDefault(source, field) {
  try {
    return validateSourceUrl(field, source[field]);
  } catch {
    return DEFAULT_SETTINGS[field];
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
    rawBaseUrl: sourceUrlOrDefault(source, 'rawBaseUrl'),
    gitCloneUrl: sourceUrlOrDefault(source, 'gitCloneUrl'),
    apiBaseUrl: sourceUrlOrDefault(source, 'apiBaseUrl'),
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

export function createConfigStore({ dataDir, pluginId, logger } = {}) {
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

    if (Object.hasOwn(patch, 'customPluginsDir')) {
      throw new AppError('INVALID_ARGUMENTS', 'The host plugins directory cannot be overridden', {
        status: 400,
        detail: { field: 'customPluginsDir' },
      });
    }
    const next = await loadSettings();

    for (const field of ['rawBaseUrl', 'apiBaseUrl', 'gitCloneUrl']) {
      if (!Object.hasOwn(patch, field) || patch[field] === undefined) continue;
      try {
        next[field] = validateSourceUrl(field, patch[field]);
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
    return resolvePluginsDir({ dataDir, pluginId });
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
      restartRequired: false,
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
      restartRequired: false,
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
