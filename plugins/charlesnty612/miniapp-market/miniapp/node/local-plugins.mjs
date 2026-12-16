/**
 * Local plugin inventory and backup storage for the MiniApp Market.
 *
 * The market installs community plugins into a plugins directory on the user's machine. This
 * module owns the read-only inventory scan, semantic version comparison, and the on-disk backup
 * format that install, update, uninstall and rollback operations rely on.
 */

import { cp, mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

import { AppError } from './http-utils.mjs';
import { SELF_PLUGIN_ID, atomicWriteFile, isValidPluginId } from './config.mjs';

export const BACKUP_ID_RE = /^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{6}$/u;

const BACKUP_ROOT_NAME = 'backups';
const PAYLOAD_DIR_NAME = 'payload';
const META_FILE_NAME = 'meta.json';
const SKIPPED_DIRECTORY_NAMES = new Set(['node_modules']);
const PLUGIN_MANIFEST_SEGMENTS = ['.minimax-plugin', 'plugin.json'];
const MINIAPP_MANIFEST_SEGMENTS = ['miniapp', 'miniapp.json'];
const DEFAULT_MAX_BACKUPS_PER_PLUGIN = 5;
const DEFAULT_VERSION = '0.0.0';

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

function normalizeVersion(value) {
  return readTextValue(value) ?? DEFAULT_VERSION;
}

function stripByteOrderMark(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

async function statOrNull(targetPath) {
  try {
    return await stat(targetPath);
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
    throw error;
  }
}

async function readdirOrNull(targetPath) {
  try {
    return await readdir(targetPath);
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
    throw error;
  }
}

async function readJsonIfPresent(filePath) {
  let text;
  try {
    text = await readFile(filePath, 'utf8');
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR' || error.code === 'EISDIR')) {
      return null;
    }
    return null;
  }
  try {
    const parsed = JSON.parse(stripByteOrderMark(text));
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function readJsonSyncIfPresent(filePath) {
  let text;
  try {
    text = readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(stripByteOrderMark(text));
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function compareText(left, right) {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/* ------------------------------------------------------------------------------------------- */
/* Semantic version comparison                                                                  */
/* ------------------------------------------------------------------------------------------- */

function parseVersionParts(value) {
  const text = typeof value === 'string' ? value.trim() : String(value ?? '').trim();
  const withoutPrefix = /^[vV]/u.test(text) ? text.slice(1) : text;
  const buildIndex = withoutPrefix.indexOf('+');
  const withoutBuild = buildIndex === -1 ? withoutPrefix : withoutPrefix.slice(0, buildIndex);
  const preIndex = withoutBuild.indexOf('-');
  const coreText = preIndex === -1 ? withoutBuild : withoutBuild.slice(0, preIndex);
  const preText = preIndex === -1 ? '' : withoutBuild.slice(preIndex + 1);
  const coreParts = coreText.split('.');
  const core = [0, 1, 2].map((index) => {
    const part = coreParts[index];
    if (typeof part !== 'string' || !/^[0-9]+$/u.test(part)) return 0;
    const parsed = Number.parseInt(part, 10);
    return Number.isFinite(parsed) ? parsed : 0;
  });
  const pre = preText.length === 0 ? [] : preText.split('.');
  return { core, pre };
}

function comparePreReleaseIdentifier(left, right) {
  const leftNumeric = /^[0-9]+$/u.test(left);
  const rightNumeric = /^[0-9]+$/u.test(right);
  if (leftNumeric && rightNumeric) {
    const leftValue = Number.parseInt(left, 10);
    const rightValue = Number.parseInt(right, 10);
    if (leftValue === rightValue) return 0;
    return leftValue < rightValue ? -1 : 1;
  }
  if (leftNumeric) return -1;
  if (rightNumeric) return 1;
  return compareText(left, right);
}

/**
 * Compares two SemVer 2.0 strings, with an optional leading `v` allowed on either side.
 * Pre-release versions rank below the matching release (`1.0.0-alpha` < `1.0.0`).
 */
export function compareSemver(a, b) {
  const left = parseVersionParts(a);
  const right = parseVersionParts(b);

  for (let index = 0; index < 3; index += 1) {
    const leftPart = left.core[index];
    const rightPart = right.core[index];
    if (leftPart !== rightPart) return leftPart < rightPart ? -1 : 1;
  }

  if (left.pre.length === 0 && right.pre.length === 0) return 0;
  if (left.pre.length === 0) return 1;
  if (right.pre.length === 0) return -1;

  const shared = Math.min(left.pre.length, right.pre.length);
  for (let index = 0; index < shared; index += 1) {
    const verdict = comparePreReleaseIdentifier(left.pre[index], right.pre[index]);
    if (verdict !== 0) return verdict;
  }

  if (left.pre.length === right.pre.length) return 0;
  return left.pre.length < right.pre.length ? -1 : 1;
}

/* ------------------------------------------------------------------------------------------- */
/* Installed plugin inventory                                                                   */
/* ------------------------------------------------------------------------------------------- */

/**
 * Lists the plugins currently present in `pluginsDir`.
 *
 * Staging and swap directories created by the installer (`.miniapp-market-stage-*`,
 * `.miniapp-market-old-*`) start with a dot and are therefore skipped. Missing or unreadable
 * manifests never throw; they only degrade the reported metadata.
 */
export function scanInstalledPlugins(pluginsDir, selfPluginId = SELF_PLUGIN_ID) {
  let entries;
  try {
    entries = readdirSync(pluginsDir, { withFileTypes: true });
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return [];
    throw error;
  }

  const installed = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dirName = entry.name;
    if (dirName.startsWith('.')) continue;

    const pluginPath = path.join(pluginsDir, dirName);
    const pluginJson = readJsonSyncIfPresent(path.join(pluginPath, ...PLUGIN_MANIFEST_SEGMENTS));
    const miniappJson = readJsonSyncIfPresent(path.join(pluginPath, ...MINIAPP_MANIFEST_SEGMENTS));

    installed.push({
      pluginId: dirName,
      path: pluginPath,
      version: normalizeVersion(pluginJson?.version),
      displayName: readTextValue(pluginJson?.displayName) ?? dirName,
      description: readTextValue(pluginJson?.description) ?? '',
      author: readTextValue(pluginJson?.author) ?? '',
      category: readTextValue(pluginJson?.category) ?? '',
      hasMiniApp: miniappJson !== null,
      validManifest: pluginJson !== null && pluginJson.schemaVersion === 1,
      isSelf: dirName === selfPluginId,
    });
  }

  installed.sort((left, right) => compareText(left.pluginId, right.pluginId));
  return installed;
}

/**
 * Counts regular files below `dir`, ignoring `node_modules` subtrees.
 */
export function countDirectoryFiles(dir) {
  let total = 0;

  const walk = (currentDir) => {
    let entries;
    try {
      entries = readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SKIPPED_DIRECTORY_NAMES.has(entry.name)) continue;
        walk(path.join(currentDir, entry.name));
        continue;
      }
      if (entry.isFile()) total += 1;
    }
  };

  walk(dir);
  return total;
}

/* ------------------------------------------------------------------------------------------- */
/* Backups                                                                                      */
/* ------------------------------------------------------------------------------------------- */

function padTwo(value) {
  return String(value).padStart(2, '0');
}

function createBackupId(date = new Date()) {
  const stamp = [
    date.getUTCFullYear(),
    padTwo(date.getUTCMonth() + 1),
    padTwo(date.getUTCDate()),
    'T',
    padTwo(date.getUTCHours()),
    padTwo(date.getUTCMinutes()),
    padTwo(date.getUTCSeconds()),
    'Z',
  ].join('');
  const suffix = randomBytes(3).toString('hex');
  return `${stamp}-${suffix}`;
}

function copyFilter(source) {
  return !SKIPPED_DIRECTORY_NAMES.has(path.basename(source));
}

async function pruneOldBackups(dataDir, pluginId, maxBackupsPerPlugin, preservedBackupId) {
  const limit = Number.isInteger(maxBackupsPerPlugin) && maxBackupsPerPlugin >= 0
    ? maxBackupsPerPlugin
    : DEFAULT_MAX_BACKUPS_PER_PLUGIN;
  const pluginBackupRoot = path.join(dataDir, BACKUP_ROOT_NAME, pluginId);
  const entries = await readdirOrNull(pluginBackupRoot);
  if (entries === null) return;

  const backupIds = entries.filter((name) => BACKUP_ID_RE.test(name)).sort();
  const overflow = backupIds.length - limit;
  if (overflow <= 0) return;

  let removed = 0;
  for (const backupId of backupIds) {
    if (removed >= overflow) break;
    if (backupId === preservedBackupId) continue;
    try {
      await rm(path.join(pluginBackupRoot, backupId), { recursive: true, force: true });
      removed += 1;
    } catch {
      // Pruning is best effort: a locked backup must not fail the install that produced it.
    }
  }
}

/**
 * Copies an installed plugin into `dataDir/backups/<pluginId>/<backupId>/payload` and records
 * the backup metadata, then keeps at most `maxBackupsPerPlugin` backups for that plugin.
 */
export async function createBackup(dataDir, pluginsDir, pluginId, options = {}) {
  const {
    reason = 'update',
    version = DEFAULT_VERSION,
    maxBackupsPerPlugin = DEFAULT_MAX_BACKUPS_PER_PLUGIN,
  } = options;

  if (!isValidPluginId(pluginId)) {
    throw new AppError('INVALID_ARGUMENTS', `Invalid plugin id: ${String(pluginId)}`, { status: 400 });
  }

  const sourceDir = path.join(pluginsDir, pluginId);
  const sourceStats = await statOrNull(sourceDir);
  if (sourceStats === null || !sourceStats.isDirectory()) {
    throw new AppError('PLUGIN_NOT_FOUND', `Plugin is not installed: ${pluginId}`, { status: 404 });
  }

  const backupId = createBackupId();
  const backupDir = path.join(dataDir, BACKUP_ROOT_NAME, pluginId, backupId);
  const payloadDir = path.join(backupDir, PAYLOAD_DIR_NAME);

  await mkdir(payloadDir, { recursive: true });
  await cp(sourceDir, payloadDir, {
    recursive: true,
    dereference: false,
    filter: copyFilter,
  });

  const fileCount = countDirectoryFiles(payloadDir);
  const meta = {
    pluginId,
    backupId,
    version: normalizeVersion(version),
    reason: readTextValue(reason) ?? 'update',
    createdAt: new Date().toISOString(),
    fileCount,
  };

  await atomicWriteFile(path.join(backupDir, META_FILE_NAME), `${JSON.stringify(meta, null, 2)}\n`);
  await pruneOldBackups(dataDir, pluginId, maxBackupsPerPlugin, backupId);

  return { ...meta, path: backupDir };
}

/**
 * Lists every stored backup, newest first.
 */
export async function listBackups(dataDir) {
  const backupRoot = path.join(dataDir, BACKUP_ROOT_NAME);
  const pluginIds = await readdirOrNull(backupRoot);
  if (pluginIds === null) return [];

  const records = [];
  for (const pluginId of pluginIds) {
    const pluginBackupRoot = path.join(backupRoot, pluginId);
    const backupIds = await readdirOrNull(pluginBackupRoot);
    if (backupIds === null) continue;

    for (const backupId of backupIds) {
      const backupDir = path.join(pluginBackupRoot, backupId);
      const meta = await readJsonIfPresent(path.join(backupDir, META_FILE_NAME));
      if (meta === null) continue;

      records.push({
        pluginId: readTextValue(meta.pluginId) ?? pluginId,
        backupId: readTextValue(meta.backupId) ?? backupId,
        version: normalizeVersion(meta.version),
        reason: readTextValue(meta.reason) ?? 'unknown',
        createdAt: readTextValue(meta.createdAt) ?? '',
        fileCount: Number.isInteger(meta.fileCount) ? meta.fileCount : 0,
        path: backupDir,
      });
    }
  }

  records.sort((left, right) => {
    const byDate = compareText(left.createdAt, right.createdAt);
    if (byDate !== 0) return -byDate;
    return -compareText(left.backupId, right.backupId);
  });

  return records;
}

/**
 * Removes a single stored backup.
 */
export async function deleteBackup(dataDir, pluginId, backupId) {
  if (!isValidPluginId(pluginId)) {
    throw new AppError('INVALID_ARGUMENTS', `Invalid plugin id: ${String(pluginId)}`, { status: 400 });
  }
  if (typeof backupId !== 'string' || !BACKUP_ID_RE.test(backupId)) {
    throw new AppError('INVALID_ARGUMENTS', `Invalid backup id: ${String(backupId)}`, { status: 400 });
  }

  await rm(path.join(dataDir, BACKUP_ROOT_NAME, pluginId, backupId), { recursive: true, force: true });
}
