/**
 * Local plugin inventory and backup storage for the MiniApp Market.
 *
 * The market installs community plugins into a plugins directory on the user's machine. This
 * module owns the read-only inventory scan and the on-disk backup
 * format that install, update, uninstall and rollback operations rely on.
 */

import { cp, lstat, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createHash, createHmac, randomBytes } from 'node:crypto';

import { AppError } from './http-utils.mjs';
import { SELF_PLUGIN_ID, atomicWriteFile, isValidPluginId } from './config.mjs';
import { extractPluginMetadata } from './plugin-metadata.mjs';
import { isValidVersion } from './version.mjs';

export { compareSemver, isValidVersion } from './version.mjs';

export const BACKUP_ID_RE = /^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{6}$/u;

export const OWNERSHIP_MARKER = '.miniapp-market-owner';
export const FINDER_METADATA = '.DS_Store';
const KEY_NAME = 'miniapp-market-ownership.key';

function ownershipStamp(key, sourceDir, targetDir, pluginId) {
  const hash = createHmac('sha256', key).update(JSON.stringify([path.resolve(targetDir), pluginId]));
  let entriesSeen = 0;
  let bytesSeen = 0;
  function visit(dir, prefix = '') {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => compareText(a.name, b.name));
    for (const entry of entries) {
      if ((!prefix && entry.name === OWNERSHIP_MARKER) || entry.name === 'node_modules') continue;
      // Finder writes directory view preferences after installation. Only a
      // regular metadata file is incidental; never ignore a directory or link.
      if (entry.name === FINDER_METADATA && entry.isFile()) continue;
      const relative = prefix + entry.name;
      const absolute = path.join(dir, entry.name);
      if (++entriesSeen > 15_000) throw new Error('Ownership inventory exceeds file limit');
      if (entry.isDirectory()) {
        hash.update(JSON.stringify(['directory', relative]));
        visit(absolute, relative + '/');
      } else if (entry.isFile()) {
        const size = lstatSync(absolute).size;
        bytesSeen += size;
        if (bytesSeen > 256 * 1024 * 1024) throw new Error('Ownership inventory exceeds size limit');
        hash.update(JSON.stringify(['file', relative, createHash('sha256').update(readFileSync(absolute)).digest('hex')]));
      } else {
        throw new Error('Unexpected entry in MiniApp');
      }
    }
  }
  visit(sourceDir);
  return hash.digest('hex');
}

function signOwnershipDigest(key, targetDir, pluginId, digest) {
  return createHmac('sha256', key)
    .update(JSON.stringify(['miniapp-market-ownership-v1', path.resolve(targetDir), pluginId, digest]))
    .digest('hex');
}

function readOwnership(dataDir, sourceDir, targetDir, pluginId, verifyFiles) {
  if (!dataDir || !isValidPluginId(pluginId)) return false;
  try {
    const marker = path.join(sourceDir, OWNERSHIP_MARKER);
    if (!lstatSync(sourceDir).isDirectory()) return false;
    const markerStats = lstatSync(marker);
    if (!markerStats.isFile() || markerStats.size !== 129) return false;
    const key = readFileSync(path.join(dataDir, KEY_NAME));
    if (key.length !== 32) return false;
    const serialized = readFileSync(marker, 'utf8');
    if (!/^[a-f0-9]{64}\.[a-f0-9]{64}$/u.test(serialized)) return false;
    const [digest, signature] = serialized.split('.');
    if (signature !== signOwnershipDigest(key, targetDir, pluginId, digest)) return false;
    return !verifyFiles || digest === ownershipStamp(key, sourceDir, targetDir, pluginId);
  } catch {
    return false;
  }
}

// For inventory only. A valid marker attests origin, not that files are unchanged.
export function hasMarketAttestation(dataDir, sourceDir, targetDir, pluginId) {
  return readOwnership(dataDir, sourceDir, targetDir, pluginId, false);
}

// Mutations must verify the complete package in addition to authenticating the marker.
export function isMarketOwned(dataDir, sourceDir, targetDir, pluginId) {
  return readOwnership(dataDir, sourceDir, targetDir, pluginId, true);
}

export async function stampMarketOwnership(dataDir, stageDir, targetDir, pluginId) {
  await mkdir(dataDir, { recursive: true });
  const keyPath = path.join(dataDir, KEY_NAME);
  try {
    await writeFile(keyPath, randomBytes(32), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
  }
  const key = await readFile(keyPath);
  if (key.length !== 32) throw new Error('Invalid MiniApp Market ownership key');
  const digest = ownershipStamp(key, stageDir, targetDir, pluginId);
  const signature = signOwnershipDigest(key, targetDir, pluginId, digest);
  await writeFile(path.join(stageDir, OWNERSHIP_MARKER), `${digest}.${signature}`, { flag: 'wx' });
}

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

async function readJsonIfPresent(filePath, { throwReadErrors = false } = {}) {
  let text;
  try {
    text = await readFile(filePath, 'utf8');
  } catch (error) {
    if (throwReadErrors && !['ENOENT', 'ENOTDIR', 'EISDIR'].includes(error?.code)) throw error;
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
/* Installed plugin inventory                                                                   */
/* ------------------------------------------------------------------------------------------- */

/**
 * Lists the plugins currently present in `pluginsDir`.
 *
 * Staging and swap directories created by the installer (`.miniapp-market-stage-*`,
 * `.miniapp-market-old-*`) start with a dot and are therefore skipped. Missing or unreadable
 * manifests never throw; they only degrade the reported metadata.
 */
export function scanInstalledPlugins(pluginsDir, selfPluginId = SELF_PLUGIN_ID, dataDir = null, { requireExisting = false } = {}) {
  let entries;
  try {
    if (!lstatSync(pluginsDir).isDirectory()) {
      throw new AppError('PLUGIN_DIRECTORY_UNAVAILABLE', 'Plugin directory is unavailable', { status: 409 });
    }
    entries = readdirSync(pluginsDir, { withFileTypes: true });
  } catch (error) {
    if (!requireExisting && error?.code === 'ENOENT') return [];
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

    const validManifest = pluginJson?.schemaVersion === 1;
    const validMiniAppManifest = miniappJson?.schemaVersion === 1;
    const metadata = extractPluginMetadata(
      validManifest ? pluginJson : null,
      validMiniAppManifest ? miniappJson : null,
      { fallbackName: dirName },
    );
    const isSelf = dirName === selfPluginId;
    installed.push({
      ...metadata,
      pluginId: dirName,
      path: pluginPath,
      displayName: readTextValue(pluginJson?.displayName) ?? metadata.displayName,
      description: readTextValue(pluginJson?.description) ?? metadata.description,
      author: metadata.authorDisplay || readTextValue(pluginJson?.author) || '',
      category: readTextValue(pluginJson?.category) ?? metadata.category,
      hasMiniApp: miniappJson !== null,
      validManifest,
      isSelf,
      miniappManifest: miniappJson,
      marketManaged: !isSelf && validManifest && validMiniAppManifest && pluginJson.name === dirName
        && hasMarketAttestation(dataDir, pluginPath, pluginPath, dirName),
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
  const name = path.basename(source);
  return name !== FINDER_METADATA && !SKIPPED_DIRECTORY_NAMES.has(name);
}

export async function pruneOldBackups(dataDir, pluginId, maxBackupsPerPlugin, preservedBackupId, targetDir = null) {
  const limit = Number.isInteger(maxBackupsPerPlugin) && maxBackupsPerPlugin >= 0
    ? maxBackupsPerPlugin
    : DEFAULT_MAX_BACKUPS_PER_PLUGIN;
  const pluginBackupRoot = path.join(dataDir, BACKUP_ROOT_NAME, pluginId);
  const entries = await readdirOrNull(pluginBackupRoot);
  if (entries === null) return;

  const backupIds = entries.filter((name) => BACKUP_ID_RE.test(name) && (
    targetDir === null || hasMarketAttestation(dataDir, path.join(pluginBackupRoot, name, PAYLOAD_DIR_NAME), targetDir, pluginId)
  ));
  const dated = (await Promise.all(backupIds.map(async (backupId) => {
    const meta = await readJsonIfPresent(path.join(pluginBackupRoot, backupId, META_FILE_NAME));
    // An unfinished mutation may still need this copy for manual recovery.
    if (meta === null || isBackupProtected(meta)) return null;
    const recorded = typeof meta.createdAt === 'string' ? Date.parse(meta.createdAt) : NaN;
    const byId = backupId.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-.+$/u, '$1-$2-$3T$4:$5:$6Z');
    return { backupId, at: Number.isFinite(recorded) ? recorded : Date.parse(byId) };
  }))).filter(Boolean);
  dated.sort((left, right) => left.at - right.at || compareText(left.backupId, right.backupId));
  const overflow = dated.length - limit;
  if (overflow <= 0) return;

  let removed = 0;
  for (const { backupId } of dated) {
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
    deferPruning = false,
    beforeCopy,
    mutationId,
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

  // Reserve this attempt's directory so cleanup can never remove a preexisting backup.
  await mkdir(path.dirname(backupDir), { recursive: true });
  await mkdir(backupDir);
  let meta;
  try {
    await beforeCopy?.(backupId);
    await mkdir(payloadDir);
    await cp(sourceDir, payloadDir, {
      recursive: true,
      dereference: false,
      filter: copyFilter,
    });

    meta = {
      pluginId,
      backupId,
      version: normalizeVersion(version),
      reason: readTextValue(reason) ?? 'update',
      createdAt: new Date().toISOString(),
      fileCount: countDirectoryFiles(payloadDir),
      ...(mutationId && { mutationId }),
    };

    await atomicWriteFile(path.join(backupDir, META_FILE_NAME), `${JSON.stringify(meta, null, 2)}\n`);
  } catch (error) {
    await rm(backupDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  if (!deferPruning) await pruneOldBackups(dataDir, pluginId, maxBackupsPerPlugin, backupId);

  return { ...meta, path: backupDir };
}

/**
 * Commits a mutation backup to history, or discards it once the original is known to be live.
 * The attempt ID prevents a stale recovery record from settling a different backup.
 */
export async function settleMutationBackup(dataDir, { pluginId, backupId, mutationId, discard }) {
  if (!isValidPluginId(pluginId) || typeof backupId !== 'string'
    || !BACKUP_ID_RE.test(backupId) || typeof mutationId !== 'string') return false;
  const backupDir = path.join(dataDir, BACKUP_ROOT_NAME, pluginId, backupId);
  const metaPath = path.join(backupDir, META_FILE_NAME);
  const meta = await readJsonIfPresent(metaPath);
  if (meta?.mutationId !== mutationId) return false;
  if (meta.mutationCommitted === true) return !discard;
  if (discard) {
    await deleteBackup(dataDir, pluginId, backupId);
  } else {
    meta.mutationCommitted = true;
    await atomicWriteFile(metaPath, `${JSON.stringify(meta, null, 2)}\n`);
  }
  return true;
}

function isBackupProtected(meta) {
  return (Object.hasOwn(meta, 'mutationId') || Object.hasOwn(meta, 'mutationCommitted'))
    && (readTextValue(meta.mutationId) === null || meta.mutationCommitted !== true);
}

async function lstatIfPresent(filePath) {
  try {
    return await lstat(filePath);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

function isDirectoryName(value) {
  return typeof value === 'string' && value.length > 0 && value !== '.' && value !== '..'
    && !/[\\/\u0000]/u.test(value);
}

async function readActiveSwapBackupId(dataDir, pluginId) {
  if (!isValidPluginId(pluginId)) return null;
  const record = await readJsonIfPresent(path.join(dataDir, `install-swap-${pluginId}`, 'record.json'));
  return typeof record?.backupId === 'string' && BACKUP_ID_RE.test(record.backupId) ? record.backupId : null;
}

async function readBackupRecord(dataDir, backupDir, {
  activeSwapBackupId,
  pluginsDir,
  pluginId,
  backupId,
  selfPluginId,
  verifyFiles = false,
}) {
  const metaPath = path.join(backupDir, META_FILE_NAME);
  if (!(await lstatIfPresent(metaPath))?.isFile()) return null;
  const meta = await readJsonIfPresent(metaPath, { throwReadErrors: true });
  if (meta === null) return null;

  const payload = path.join(backupDir, PAYLOAD_DIR_NAME);
  const hasPayload = (await lstatIfPresent(payload))?.isDirectory() ?? false;
  const manifest = hasPayload ? readJsonSyncIfPresent(path.join(payload, ...PLUGIN_MANIFEST_SEGMENTS)) : null;
  // Previous versions wrote 0.0.0 as a fallback. A payload manifest can confirm the real version.
  const storedVersion = readTextValue(meta.version);
  const legacyVersion = storedVersion === DEFAULT_VERSION ? null : storedVersion;
  const declaredVersion = manifest?.schemaVersion === 1 ? readTextValue(manifest.version) : legacyVersion;
  const version = isValidVersion(declaredVersion) ? declaredVersion : null;
  const matchesRecord = (!Object.hasOwn(meta, 'pluginId') || meta.pluginId === pluginId)
    && (!Object.hasOwn(meta, 'backupId') || meta.backupId === backupId);
  const verifyOwnership = verifyFiles ? isMarketOwned : hasMarketAttestation;
  const managed = Boolean(pluginsDir && hasPayload && matchesRecord && isValidPluginId(pluginId)
    && pluginId !== selfPluginId && BACKUP_ID_RE.test(backupId)
    && verifyOwnership(dataDir, payload, path.join(pluginsDir, pluginId), pluginId));

  return {
    pluginId,
    backupId,
    displayName: readTextValue(manifest?.displayName) ?? pluginId,
    version,
    versionKnown: version !== null,
    reason: readTextValue(meta.reason) ?? 'unknown',
    createdAt: readTextValue(meta.createdAt) ?? '',
    fileCount: Number.isInteger(meta.fileCount) && meta.fileCount >= 0 ? meta.fileCount : 0,
    path: backupDir,
    managed,
    protected: activeSwapBackupId === backupId || isBackupProtected(meta),
  };
}

/** Reads one backup by directory identity. Mutations must also verify its payload files. */
export async function inspectBackup(dataDir, pluginsDir, pluginId, backupId, {
  selfPluginId = SELF_PLUGIN_ID,
  verifyFiles = false,
} = {}) {
  if (!isDirectoryName(pluginId) || !isDirectoryName(backupId)) return null;
  const backupRoot = path.join(dataDir, BACKUP_ROOT_NAME);
  const pluginBackupRoot = path.join(backupRoot, pluginId);
  const backupDir = path.join(pluginBackupRoot, backupId);
  for (const dir of [backupRoot, pluginBackupRoot, backupDir]) {
    if (!(await lstatIfPresent(dir))?.isDirectory()) return null;
  }
  const activeSwapBackupId = await readActiveSwapBackupId(dataDir, pluginId);
  return readBackupRecord(dataDir, backupDir, { activeSwapBackupId, pluginsDir, pluginId, backupId, selfPluginId, verifyFiles });
}

/** Lists stored backups, newest first, including readable history without market ownership. */
export async function listBackups(dataDir, { pluginsDir = null, selfPluginId = SELF_PLUGIN_ID } = {}) {
  const backupRoot = path.join(dataDir, BACKUP_ROOT_NAME);
  const rootStats = await lstatIfPresent(backupRoot);
  if (rootStats === null) return [];
  if (!rootStats.isDirectory()) {
    throw new AppError('BACKUP_DIRECTORY_UNAVAILABLE', 'Backup directory is unavailable', { status: 409 });
  }
  const pluginEntries = await readdir(backupRoot, { withFileTypes: true });
  const records = [];
  for (const pluginEntry of pluginEntries) {
    if (!pluginEntry.isDirectory()) continue;
    const pluginId = pluginEntry.name;
    const pluginBackupRoot = path.join(backupRoot, pluginId);
    const backupEntries = await readdir(pluginBackupRoot, { withFileTypes: true });
    const activeSwapBackupId = await readActiveSwapBackupId(dataDir, pluginId);
    for (const backupEntry of backupEntries) {
      if (!backupEntry.isDirectory()) continue;
      const backupId = backupEntry.name;
      const backupDir = path.join(pluginBackupRoot, backupId);
      const record = await readBackupRecord(dataDir, backupDir, { activeSwapBackupId, pluginsDir, pluginId, backupId, selfPluginId });
      if (record !== null) records.push(record);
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
