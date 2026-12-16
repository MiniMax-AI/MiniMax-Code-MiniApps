/**
 * MiniApp Market server.
 *
 * Serves the static market page plus the JSON API it calls: bootstrap state, the hydrated community
 * catalog, plugin detail and icons, install/uninstall/rollback mutations, backup management, settings
 * and cache maintenance.
 *
 * Everything is built on Node.js >= 22 globals and `node:` built-ins only. The listener binds the
 * loopback host handed over in `context.listen`; `start(context)` resolves once that listener accepts
 * connections, and the returned `dispose()` shuts the whole thing down cleanly.
 */

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';

import {
  AppError,
  DEFAULT_API_BASE,
  DEFAULT_GIT_CLONE_URL,
  DEFAULT_RAW_BASE,
  readJsonBody,
  sendError,
  sendJson,
} from './http-utils.mjs';
import { SELF_PLUGIN_ID, createConfigStore, isValidPluginId } from './config.mjs';
import { createCatalogService } from './catalog-service.mjs';
import { createCoordination } from './coordination.mjs';
import {
  BACKUP_ID_RE,
  listBackups,
  scanInstalledPlugins,
} from './local-plugins.mjs';
import { checkGitAvailable, createInstaller, platformSupportsChanges } from './installer.mjs';
import { compareSemver, isValidVersion } from './version.mjs';

const HOST_FALLBACK = '127.0.0.1';
const URL_BASE = 'http://miniapp.local';
const MAX_BODY_BYTES = 256 * 1024;
const DISPOSE_TIMEOUT_MS = 1500;
const READ_METHODS = ['GET', 'HEAD'];
const INSTALL_INTENTS = new Set(['install', 'update', 'reinstall']);
const SOURCE_SETTINGS = ['rawBaseUrl', 'apiBaseUrl', 'gitCloneUrl', 'downloadMethod', 'githubToken'];

/** The only client assets that may be served, with their exact content types. */
const ASSET_CONTENT_TYPES = new Map([
  ['styles.css', 'text/css; charset=utf-8'],
  ['app.js', 'text/javascript; charset=utf-8'],
]);

const CLIENT_HTML_NAME = 'index.html';
const CLIENT_ASSETS_DIR_NAME = 'assets';
const CLIENT_DIR_SEGMENTS = ['miniapp', 'client'];
const CATALOG_CACHE_SEGMENTS = ['cache', 'catalog.json'];

const EMPTY_LOGGER = Object.freeze({
  debug() {},
  info() {},
  warn() {},
  error() {},
});

const LOG_LEVELS = ['debug', 'info', 'warn', 'error'];

const PLUGIN_ICON_RE = /^plugin\/([^/]+)\/icon$/u;
const PLUGIN_DETAIL_RE = /^plugin\/([^/]+)$/u;
const BACKUP_DELETE_RE = /^backups\/([^/]+)\/([^/]+)$/u;
const BEARER_RE = /Bearer\s+[A-Za-z0-9._~+/-]+=*/gu;
const URL_CREDENTIAL_RE = /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^\s/@]+:[^\s/@]+@/gu;
const KNOWN_TOKEN_RE = /\b(?:gh[pousr]_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,})/gu;

/* ------------------------------------------------------------------------------------------- */
/* Small shared helpers                                                                         */
/* ------------------------------------------------------------------------------------------- */

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asText(value) {
  return typeof value === 'string' ? value : '';
}

function nullableText(value) {
  return typeof value === 'string' && value !== '' ? value : null;
}

function countValue(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function isAbortError(error) {
  return error instanceof Error && error.name === 'AbortError';
}

function notFoundError(message) {
  return new AppError('not_found', message, { status: 404 });
}

function isValidStatusCode(value) {
  return Number.isInteger(value) && value >= 100 && value <= 599;
}

function stripByteOrderMark(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * Keeps the four log levels the runtime contract defines and silently drops anything else.
 *
 * A logger handed in by a Host or a test may be partial; a missing level must never break a request,
 * and nothing here may write to the process streams.
 */
function resolveLogger(candidate) {
  if (!isPlainObject(candidate) && typeof candidate !== 'object') return EMPTY_LOGGER;
  const complete = LOG_LEVELS.every((level) => typeof candidate?.[level] === 'function');
  if (!complete) return EMPTY_LOGGER;

  const logger = {};
  for (const level of LOG_LEVELS) logger[level] = candidate[level].bind(candidate);
  return logger;
}

function describeErrorCode(error) {
  return typeof error?.code === 'string' && error.code !== '' ? error.code : 'UNKNOWN';
}

/**
 * Reads the three paths every route depends on and fails loudly when the context is malformed.
 */
function readContextPaths(context) {
  if (!isPlainObject(context) && typeof context !== 'object') {
    throw new AppError('CONFIG_INVALID', 'A Mini App context is required', { status: 500 });
  }

  const pluginRoot = asText(context?.pluginRoot);
  const dataDir = asText(context?.dataDir);
  if (pluginRoot === '') {
    throw new AppError('CONFIG_INVALID', 'pluginRoot is required', { status: 500 });
  }
  if (dataDir === '') {
    throw new AppError('CONFIG_INVALID', 'dataDir is required', { status: 500 });
  }

  const declaredId = asText(context?.pluginId).trim();
  return {
    pluginRoot,
    dataDir,
    selfPluginId: declaredId === '' ? SELF_PLUGIN_ID : declaredId,
  };
}

function capabilitiesOf(value) {
  const source = isPlainObject(value) ? value : {};
  return {
    skillsCount: countValue(source.skillsCount),
    mcpServersCount: countValue(source.mcpServersCount),
    agentsCount: countValue(source.agentsCount),
    appsCount: countValue(source.appsCount),
    hooksCount: countValue(source.hooksCount),
    bindingsCount: countValue(source.bindingsCount),
  };
}

/* ------------------------------------------------------------------------------------------- */
/* Request handler                                                                              */
/* ------------------------------------------------------------------------------------------- */

/**
 * Builds the `(request, response)` handler shared by the listener and by tests.
 *
 * @param {object} context Mini App runtime context (`pluginRoot`, `dataDir`, `pluginId`, `logger`).
 * @param {{
 *   configStore?: object,
 *   catalogService?: object,
 *   installer?: object,
 *   logger?: object,
 *   coordination?: object,
 *   fetchImpl?: typeof globalThis.fetch,
 *   execFileImpl?: Function,
 * }} [deps] Optional collaborators, used to inject fetch/exec doubles in tests.
 * @returns {Function} A handler that never rejects; every failure becomes a JSON error response.
 */
export function createServerHandler(context, deps = {}) {
  const overrides = isPlainObject(deps) ? deps : {};
  const { pluginRoot, dataDir, selfPluginId } = readContextPaths(context);
  const logger = resolveLogger(overrides.logger ?? context?.logger);
  const coordination = overrides.coordination ?? createCoordination({ dataDir });

  const configStore =
    overrides.configStore ??
    createConfigStore({ dataDir, pluginId: context?.pluginId, logger });

  const catalogService =
    overrides.catalogService ??
    createCatalogService({
      dataDir,
      configStore,
      coordination,
      logger,
      fetchImpl: typeof overrides.fetchImpl === 'function' ? overrides.fetchImpl : globalThis.fetch,
    });

  const platform = asText(overrides.platform) || process.platform;
  const installer =
    overrides.installer ??
    createInstaller({
      dataDir,
      selfPluginId,
      configStore,
      coordination,
      catalogService,
      logger,
      platform,
      ...(typeof overrides.execFileImpl === 'function' ? { execFileImpl: overrides.execFileImpl } : {}),
      ...(typeof overrides.fetchImpl === 'function' ? { fetchImpl: overrides.fetchImpl } : {}),
    });

  const gitProbe = typeof overrides.execFileImpl === 'function' ? overrides.execFileImpl : undefined;
  const clientRoot = path.join(pluginRoot, ...CLIENT_DIR_SEGMENTS);
  const catalogCachePath = path.join(dataDir, ...CATALOG_CACHE_SEGMENTS);

  /** Abort controllers of the requests currently being served. */
  const inflight = new Set();

  /* ----------------------------------------------------------------------------------------- */
  /* Abort bookkeeping                                                                         */
  /* ----------------------------------------------------------------------------------------- */

  /** Aborts every request still running; called by `dispose()` through `start()`. */
  function abortInflight() {
    for (const controller of inflight) {
      try {
        controller.abort();
      } catch {
        // An already-aborted controller is not an error.
      }
    }
    inflight.clear();
  }

  /* ----------------------------------------------------------------------------------------- */
  /* Secret redaction                                                                          */
  /* ----------------------------------------------------------------------------------------- */

  /**
   * Reads the stored token so it can be scrubbed from any text leaving the process.
   * The value itself is never returned, logged or compared with anything but the message text.
   */
  async function collectSecrets() {
    const secrets = new Set();
    try {
      const settings = await configStore.loadSettings();
      const token = isPlainObject(settings) ? settings.githubToken : '';
      if (typeof token === 'string' && token.length >= 4) secrets.add(token);
    } catch {
      // Unreadable settings only weaken redaction; the pattern rules below still apply.
    }
    return secrets;
  }

  function redactString(value, secrets) {
    let text = typeof value === 'string' ? value : String(value ?? '');
    for (const secret of secrets) text = text.split(secret).join('[redacted]');
    text = text.replace(BEARER_RE, 'Bearer [redacted]');
    text = text.replace(URL_CREDENTIAL_RE, '$1[redacted]@');
    text = text.replace(KNOWN_TOKEN_RE, '[redacted]');
    return text;
  }

  async function redact(value) {
    try {
      return redactString(value, await collectSecrets());
    } catch {
      return 'Request failed';
    }
  }

  function redactDetailValue(value, secrets, depth = 0) {
    if (value === null || value === undefined) return value;
    if (typeof value === 'string') return redactString(value, secrets);
    if (typeof value === 'number' || typeof value === 'boolean') return value;
    if (depth >= 4) return '[redacted]';
    if (Array.isArray(value)) return value.map((item) => redactDetailValue(item, secrets, depth + 1));
    if (isPlainObject(value)) {
      const result = {};
      for (const [key, entry] of Object.entries(value)) {
        result[key] = redactDetailValue(entry, secrets, depth + 1);
      }
      return result;
    }
    return redactString(value, secrets);
  }

  async function redactDetail(value) {
    if (value === undefined) return undefined;
    try {
      return redactDetailValue(value, await collectSecrets());
    } catch {
      return undefined;
    }
  }

  /* ----------------------------------------------------------------------------------------- */
  /* Static client                                                                             */
  /* ----------------------------------------------------------------------------------------- */

  async function serveClientHtml(request, response) {
    let body;
    try {
      body = await readFile(path.join(clientRoot, CLIENT_HTML_NAME));
    } catch {
      throw new AppError('CLIENT_UNAVAILABLE', 'The market page is not available', { status: 500 });
    }

    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': String(body.byteLength),
      'x-content-type-options': 'nosniff',
    });
    response.end(request.method === 'HEAD' ? undefined : body);
  }

  /**
   * Serves one allowlisted asset. `name` is already percent-decoded; anything outside the allowlist
   * is a 404, so no request can reach a file outside the assets directory.
   */
  async function serveAsset(request, response, name) {
    const contentType = ASSET_CONTENT_TYPES.get(name);
    if (contentType === undefined) throw notFoundError('Unknown asset');

    let body;
    try {
      body = await readFile(path.join(clientRoot, CLIENT_ASSETS_DIR_NAME, name));
    } catch {
      throw notFoundError('Unknown asset');
    }

    response.writeHead(200, {
      'content-type': contentType,
      'cache-control': 'no-store',
      'content-length': String(body.byteLength),
      'x-content-type-options': 'nosniff',
    });
    response.end(request.method === 'HEAD' ? undefined : body);
  }

  /* ----------------------------------------------------------------------------------------- */
  /* Boot state                                                                                */
  /* ----------------------------------------------------------------------------------------- */

  /**
   * Reads `lastSyncAt` straight from the catalog cache file. No remote request is involved, so a
   * offline start still reports the last successful sync.
   */
  async function readCachedLastSyncAt() {
    let text;
    try {
      text = await readFile(catalogCachePath, 'utf8');
    } catch {
      return null;
    }

    try {
      const parsed = JSON.parse(stripByteOrderMark(text));
      return isPlainObject(parsed) ? nullableText(parsed.lastSyncAt) : null;
    } catch {
      return null;
    }
  }

  async function probeGit(signal) {
    const result = await checkGitAvailable(gitProbe, { signal });
    return {
      gitAvailable: result?.available === true,
      gitVersion: nullableText(result?.version),
    };
  }

  async function readLocalContext() {
    const dirInfo = await configStore.getEffectivePluginsDir();
    const pluginsDir = asText(dirInfo?.path);
    return {
      selfPluginId,
      platformSupportsChanges: platformSupportsChanges(platform),
      pluginsDir,
      pluginsDirSource: asText(dirInfo?.source) || 'unresolved',
      pluginsDirExists: pluginsDir !== '' && dirInfo?.exists === true,
    };
  }

  function buildBootstrap() {
    return coordination.read(async () => {
      const [settings, context, pending] = await Promise.all([
        configStore.getSanitizedSettings(),
        readLocalContext(),
        configStore.loadPendingRestart(),
      ]);
      return {
        ...context,
        settings,
        sourceRevision: coordination.sourceRevision(),
        restartRequired: false,
        pendingActions: Array.isArray(pending?.actions) ? pending.actions : [],
      };
    });
  }

  function readInstalled(context) {
    const { pluginsDir, pluginsDirExists } = context;
    if (!pluginsDirExists) return [];
    try {
      return scanInstalledPlugins(pluginsDir, selfPluginId, dataDir, { requireExisting: true })
        .map(({ miniappManifest, ...entry }) => ({
          ...entry,
          targetRevision: entry.marketManaged ? coordination.targetRevision(pluginsDir, entry.pluginId) : null,
        }));
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('INSTALLED_UNAVAILABLE', 'Could not read the installed plugins directory', {
        status: 503,
        detail: { context, code: describeErrorCode(error) },
      });
    }
  }

  async function readBackups(context) {
    const { pluginsDir } = context;
    try {
      const backups = await listBackups(dataDir, { pluginsDir, selfPluginId });
      return backups.map((backup) => ({
        ...backup,
        targetRevision: backup.managed ? coordination.targetRevision(pluginsDir, backup.pluginId) : null,
      }));
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('BACKUPS_UNAVAILABLE', 'Could not read plugin backups', {
        status: 503,
        detail: { context, code: describeErrorCode(error) },
      });
    }
  }

  async function readLegacyBackups(context) {
    return (await readBackups(context))
      .filter((backup) => backup.managed)
      .map(({ managed, protected: isProtected, targetRevision, ...backup }) => ({
        ...backup,
        version: backup.version ?? '0.0.0',
      }));
  }

  function readLegacyInventory() {
    return coordination.read(async () => {
      const context = await readLocalContext();
      const installed = readInstalled(context);
      const backups = await readLegacyBackups(context);
      return { installed, backups };
    });
  }

  function legacyInstalledEntry({ targetRevision, ...entry }) {
    // Older pages display and search the bilingual fields for every entry.
    return {
      ...entry,
      version: entry.version ?? '0.0.0',
      zhDescription: entry.description,
      enDescription: entry.description,
    };
  }

  function indexInstalled(installed) {
    const map = new Map();
    for (const entry of installed) {
      if (isPlainObject(entry) && typeof entry.pluginId === 'string') map.set(entry.pluginId, entry);
    }
    return map;
  }

  function countBackups(backups) {
    const map = new Map();
    for (const backup of backups) {
      const pluginId = isPlainObject(backup) ? backup.pluginId : null;
      if (typeof pluginId !== 'string' || pluginId === '') continue;
      map.set(pluginId, (map.get(pluginId) ?? 0) + 1);
    }
    return map;
  }

  function statusFor(item, installed) {
    if (item.pluginId === selfPluginId) return 'self';
    if (!installed) return 'not_installed';
    if (installed.marketManaged && installed.versionKnown && item.versionKnown
        && isValidVersion(installed.version) && isValidVersion(item.version)
        && compareSemver(item.version, installed.version) > 0) {
      return 'update_available';
    }
    return 'installed';
  }

  function summarizeItem(item, installed, backupCount) {
    const status = statusFor(item, installed);
    // The preview can install a newer commit than the cached catalog. Use the
    // on-disk declaration when showing that installation, never for an offered update.
    const declaration = status === 'installed' && installed?.marketManaged ? installed : item;
    const permissions = Array.isArray(declaration.permissions) ? declaration.permissions : [];
    return {
      pluginId: asText(item.pluginId),
      author: asText(item.author),
      repoPath: asText(item.repoPath),
      zhTitle: asText(item.zhTitle),
      enTitle: asText(item.enTitle),
      zhDescription: asText(item.zhDescription),
      enDescription: asText(item.enDescription),
      zhCredit: asText(item.zhCredit),
      enCredit: asText(item.enCredit),
      zhReadme: nullableText(item.zhReadme),
      enReadme: nullableText(item.enReadme),
      displayName: asText(item.displayName),
      version: asText(item.version),
      category: asText(item.category),
      authorDisplay: asText(item.authorDisplay),
      description: asText(item.description),
      exampleQueries: Array.isArray(item.exampleQueries)
        ? item.exampleQueries.filter((entry) => typeof entry === 'string')
        : [],
      iconPath: nullableText(item.iconPath),
      minHostVersion: nullableText(declaration.minHostVersion),
      permissions,
      hasPermissions: permissions.length > 0,
      permissionsKnown: declaration.permissionsKnown === true || isPlainObject(declaration.miniappManifest),
      capabilities: capabilitiesOf(item.capabilities),
      status,
      marketManaged: installed?.marketManaged === true,
      installedVersion: installed ? (installed.version ?? '0.0.0') : null,
      installedDisplayName: installed?.displayName ?? null,
      installedPath: installed?.path ?? null,
      isSelf: item.pluginId === selfPluginId,
      backupCount,
    };
  }

  function buildStats(items, localOnlyPlugins) {
    return {
      total: items.length,
      installed: items.filter(
        (item) => item.status === 'installed' || item.status === 'update_available' || item.status === 'self',
      ).length,
      updatesAvailable: items.filter((item) => item.status === 'update_available').length,
      localOnly: localOnlyPlugins.length,
    };
  }

  /* ----------------------------------------------------------------------------------------- */
  /* Route handlers                                                                            */
  /* ----------------------------------------------------------------------------------------- */

  async function handleBootstrap(response, signal, headOnly, legacy) {
    if (!legacy) {
      sendJson(response, 200, await buildBootstrap(), { headOnly });
      return;
    }
    const [bootstrap, git, lastSyncAt] = await Promise.all([
      buildBootstrap(),
      probeGit(signal),
      readCachedLastSyncAt(),
    ]);
    sendJson(response, 200, { ...bootstrap, ...git, lastSyncAt }, { headOnly });
  }

  async function handleCatalog(response, url, signal, headOnly, legacy) {
    const refresh = url.searchParams.get('refresh') === '1';
    if (!legacy) {
      const cacheOnly = url.searchParams.get('cacheOnly') === '1';
      if (cacheOnly && refresh) throw invalidArgument('cacheOnly');
      const catalog = await catalogService.getCatalog({ refresh, cacheOnly, signal });
      sendJson(response, 200, catalog, { headOnly });
      return;
    }

    let catalog;
    let remoteError;
    try {
      catalog = await catalogService.getCatalog({ refresh, signal });
    } catch (error) {
      signal.throwIfAborted();
      remoteError = error;
    }

    const { installed, backups } = await readLegacyInventory();
    if (remoteError && installed.length === 0) throw remoteError;
    const installedMap = indexInstalled(installed);
    const backupCount = countBackups(backups);
    const catalogItems = Array.isArray(catalog?.items) ? catalog.items : [];
    const items = catalogItems.map((item) => summarizeItem(
      item,
      installedMap.get(item.pluginId) ?? null,
      backupCount.get(item.pluginId) ?? 0,
    ));
    const catalogIds = new Set(catalogItems.map((item) => item.pluginId));
    const localOnlyPlugins = installed
      .filter((entry) => !catalogIds.has(entry.pluginId))
      .map((entry) => ({ ...legacyInstalledEntry(entry), backupCount: backupCount.get(entry.pluginId) ?? 0 }));
    sendJson(response, 200, {
      lastSyncAt: nullableText(catalog?.lastSyncAt),
      fromCache: catalog?.fromCache === true,
      staleWarning: remoteError ? 'Community catalog unavailable' : nullableText(catalog?.staleWarning),
      stats: buildStats(items, localOnlyPlugins),
      items,
      localOnlyPlugins,
    }, { headOnly });
  }

  function catalogReference(url, signal) {
    const sourceRevision = requireRevision(url.searchParams.get('sourceRevision'), 'sourceRevision');
    coordination.assertSource(sourceRevision);
    return { signal, sourceRevision, snapshotRevision: url.searchParams.get('snapshotRevision') ?? undefined };
  }

  async function handlePluginDetail(response, rawId, url, signal, headOnly, legacy) {
    const pluginId = decodePluginId(rawId);
    if (!legacy) {
      const options = catalogReference(url, signal);
      const cacheOnly = url.searchParams.get('cacheOnly') === '1';
      const detail = await catalogService.getPluginDetail(pluginId, { ...options, cacheOnly });
      sendJson(response, 200, detail, { headOnly });
      return;
    }

    let detail;
    let remoteError;
    try {
      detail = await catalogService.getPluginDetail(pluginId, { signal });
    } catch (error) {
      signal.throwIfAborted();
      remoteError = error;
    }

    const { installed, backups } = await readLegacyInventory();
    const installedEntry = indexInstalled(installed).get(pluginId) ?? null;
    if (remoteError && !installedEntry) throw remoteError;

    const pluginBackups = backups.filter((backup) => backup.pluginId === pluginId);
    const local = installedEntry ? legacyInstalledEntry(installedEntry) : null;
    const item = summarizeItem({
      ...(detail?.item ?? local ?? { pluginId }),
      miniappManifest: detail?.miniappManifest,
      permissions: detail?.permissions ?? installedEntry?.permissions,
      permissionsKnown: detail?.item?.permissionsKnown ?? installedEntry?.permissionsKnown,
    }, installedEntry, pluginBackups.length);

    sendJson(response, 200, {
      item,
      manifest: detail?.manifest ?? null,
      miniappManifest: detail?.miniappManifest ?? null,
      capabilities: detail?.capabilities ?? null,
      permissions: item.permissions,
      minHostVersion: item.minHostVersion,
      readme: detail?.readme ?? { zh: null, en: null, dataAndAccessSection: null, testedEnvSection: null },
      local,
      backups: pluginBackups,
    }, { headOnly });
  }

  async function handlePluginIcon(response, rawId, url, signal, headOnly, legacy) {
    const pluginId = decodePluginId(rawId);
    const icon = await catalogService.getPluginIcon(pluginId, legacy ? { signal } : catalogReference(url, signal));
    if (!icon || !Buffer.isBuffer(icon.buffer) || icon.buffer.byteLength === 0) {
      sendError(response, 404, 'ICON_NOT_FOUND', 'Icon not found', undefined, { headOnly });
      return;
    }
    response.writeHead(200, {
      'content-type': asText(icon.contentType) || 'application/octet-stream',
      'x-content-type-options': 'nosniff',
      'cache-control': legacy ? 'private, max-age=3600' : 'private, no-cache',
      'content-length': String(icon.buffer.byteLength),
    });
    response.end(headOnly ? undefined : icon.buffer);
  }

  async function readWriteBody(request, signal) {
    const body = await readJsonBody(request, MAX_BODY_BYTES);
    signal.throwIfAborted();
    return body;
  }

  async function handleInstallPreview(request, response, signal) {
    const body = await readWriteBody(request, signal);
    const pluginId = requirePluginId(body.pluginId);
    const targetRevision = requireRevision(body.targetRevision, 'targetRevision');
    const sourceRevision = requireRevision(body.sourceRevision, 'sourceRevision');
    if (!INSTALL_INTENTS.has(body.intent)) throw invalidArgument('intent');
    coordination.assertSource(sourceRevision);
    const result = await installer.previewInstall({ pluginId, targetRevision, sourceRevision, intent: body.intent, signal });
    sendJson(response, 200, result);
  }

  async function handleInstall(request, response, signal) {
    const body = await readWriteBody(request, signal);
    const pluginId = requirePluginId(body.pluginId);
    if (body.confirmPermissions !== true || typeof body.previewToken !== 'string' || !body.previewToken.trim()) {
      throw new AppError(
        'CONFIRMATION_REQUIRED',
        'Explicit permission confirmation is required before installing',
        { status: 400 },
      );
    }
    const result = await installer.installPlugin({ pluginId, previewToken: body.previewToken });
    sendJson(response, 200, result);
  }

  async function handleUninstall(request, response, signal) {
    const body = await readWriteBody(request, signal);
    const pluginId = requirePluginId(body.pluginId);
    requireConfirmation(body, 'uninstalling');
    const targetRevision = requireRevision(body.targetRevision, 'targetRevision');
    const result = await installer.uninstallPlugin({ pluginId, targetRevision });
    sendJson(response, 200, result);
  }

  async function handleRollback(request, response, signal) {
    const body = await readWriteBody(request, signal);
    const pluginId = requirePluginId(body.pluginId);
    const backupId = requireBackupId(body.backupId);
    requireConfirmation(body, 'restoring a backup');
    const targetRevision = requireRevision(body.targetRevision, 'targetRevision');
    const result = await installer.rollbackPlugin({ pluginId, backupId, targetRevision });
    sendJson(response, 200, result);
  }

  async function handleInstalled(response, headOnly) {
    const payload = await coordination.read(async () => {
      const context = await readLocalContext();
      return { context, items: readInstalled(context) };
    });
    sendJson(response, 200, payload, { headOnly });
  }

  async function handleBackups(response, headOnly, legacy) {
    if (legacy) {
      const backups = await coordination.read(async () => readLegacyBackups(await readLocalContext()));
      sendJson(response, 200, { backups }, { headOnly });
      return;
    }
    const payload = await coordination.read(async () => {
      const context = await readLocalContext();
      return { context, backups: await readBackups(context) };
    });
    sendJson(response, 200, payload, { headOnly });
  }

  async function handleDeleteBackup(response, rawPluginId, rawBackupId, signal) {
    const pluginId = decodePluginId(rawPluginId);
    const backupId = requireBackupId(decodeSegment(rawBackupId));
    signal.throwIfAborted();
    await installer.deletePluginBackup({ pluginId, backupId });
    sendJson(response, 200, { ok: true });
  }

  async function handleSettings(request, response, signal) {
    const patch = await readWriteBody(request, signal);
    if (Object.hasOwn(patch, 'githubToken') && typeof patch.githubToken !== 'string') {
      throw invalidArgument('githubToken');
    }
    if (Object.hasOwn(patch, 'clearGithubToken') && typeof patch.clearGithubToken !== 'boolean') {
      throw invalidArgument('clearGithubToken');
    }
    if (patch.rawBaseUrl === '') patch.rawBaseUrl = DEFAULT_RAW_BASE;
    if (patch.gitCloneUrl === '') patch.gitCloneUrl = DEFAULT_GIT_CLONE_URL;
    if (patch.apiBaseUrl === '') patch.apiBaseUrl = DEFAULT_API_BASE;

    const result = await coordination.write(async () => {
      const previous = await configStore.loadSettings();
      const settings = await configStore.saveSettings(patch);
      const nextToken = patch.clearGithubToken === true
        ? ''
        : (typeof patch.githubToken === 'string' && patch.githubToken.trim()) || previous.githubToken;
      const next = { ...settings, githubToken: nextToken };
      if (SOURCE_SETTINGS.some((key) => previous[key] !== next[key])) coordination.invalidateSource();
      return { settings, sourceRevision: coordination.sourceRevision() };
    });
    sendJson(response, 200, result);
  }

  async function handleClearCache(response, signal) {
    signal.throwIfAborted();
    await installer.clearRepoCache(() => catalogService.clearCache());
    sendJson(response, 200, { ok: true });
  }

  async function handleDismissRestartBanner(response, signal) {
    signal.throwIfAborted();
    await coordination.write(() => configStore.clearPendingRestart());
    sendJson(response, 200, { ok: true });
  }

  /* ----------------------------------------------------------------------------------------- */
  /* Argument helpers                                                                          */
  /* ----------------------------------------------------------------------------------------- */

  function decodeSegment(raw) {
    try {
      return decodeURIComponent(raw);
    } catch {
      return null;
    }
  }

  function invalidArgument(field) {
    return new AppError('INVALID_ARGUMENTS', 'Invalid or missing request field', {
      status: 400,
      detail: { field },
    });
  }

  function decodePluginId(raw) {
    return requirePluginId(decodeSegment(raw));
  }

  function requirePluginId(value) {
    if (!isValidPluginId(value)) throw invalidArgument('pluginId');
    return value;
  }

  function requireBackupId(value) {
    if (typeof value !== 'string' || !BACKUP_ID_RE.test(value)) throw invalidArgument('backupId');
    return value;
  }

  function requireRevision(value, field) {
    if (typeof value !== 'string' || !value.trim() || value.length > 512) throw invalidArgument(field);
    return value;
  }

  function requireConfirmation(body, action) {
    if (body.confirm !== true) {
      throw new AppError('CONFIRMATION_REQUIRED', 'Explicit confirmation is required before ' + action, { status: 400 });
    }
  }

  function requireMethod(method, allowed) {
    if (allowed.includes(method)) return;
    throw new AppError('METHOD_NOT_ALLOWED', 'Method ' + method + ' is not allowed here', {
      status: 405,
      detail: { allow: allowed.join(', ') },
    });
  }

  function requireVersionedWrite(method, allowed, legacy) {
    requireMethod(method, [allowed]);
    if (legacy) {
      throw new AppError('CLIENT_UPGRADE_REQUIRED', 'Reopen MiniApp Market in MiniMax Code and try again', {
        status: 409,
      });
    }
  }

  /* ----------------------------------------------------------------------------------------- */
  /* Dispatch                                                                                  */
  /* ----------------------------------------------------------------------------------------- */

  async function dispatch(request, response, signal) {
    const method = typeof request.method === 'string' ? request.method.toUpperCase() : 'GET';
    const rawUrl = typeof request.url === 'string' && request.url !== '' ? request.url : '/';

    let url;
    try {
      url = new URL(rawUrl, URL_BASE);
    } catch {
      throw new AppError('INVALID_ARGUMENTS', 'Invalid request URL', { status: 400 });
    }
    const pathname = url.pathname;

    if (pathname === '/market' || pathname === '/market/') {
      requireMethod(method, READ_METHODS);
      await serveClientHtml(request, response);
      return;
    }

    if (pathname.startsWith('/assets/')) {
      requireMethod(method, READ_METHODS);
      const name = decodeSegment(pathname.slice('/assets/'.length));
      await serveAsset(request, response, name ?? '');
      return;
    }

    if (!pathname.startsWith('/api/')) throw notFoundError('Unknown route');

    const legacy = !pathname.startsWith('/api/v2/');
    const rest = pathname.slice(legacy ? '/api/'.length : '/api/v2/'.length);
    const headOnly = method === 'HEAD';

    const iconMatch = PLUGIN_ICON_RE.exec(rest);
    if (iconMatch) {
      requireMethod(method, READ_METHODS);
      await handlePluginIcon(response, iconMatch[1], url, signal, headOnly, legacy);
      return;
    }

    const detailMatch = PLUGIN_DETAIL_RE.exec(rest);
    if (detailMatch) {
      requireMethod(method, READ_METHODS);
      await handlePluginDetail(response, detailMatch[1], url, signal, headOnly, legacy);
      return;
    }

    const backupMatch = BACKUP_DELETE_RE.exec(rest);
    if (backupMatch) {
      requireVersionedWrite(method, 'DELETE', legacy);
      await handleDeleteBackup(response, backupMatch[1], backupMatch[2], signal);
      return;
    }

    switch (rest) {
      case 'bootstrap':
        requireMethod(method, READ_METHODS);
        await handleBootstrap(response, signal, headOnly, legacy);
        return;
      case 'catalog':
        requireMethod(method, READ_METHODS);
        await handleCatalog(response, url, signal, headOnly, legacy);
        return;
      case 'git':
        if (legacy) throw notFoundError('Unknown route');
        requireMethod(method, READ_METHODS);
        sendJson(response, 200, await probeGit(signal), { headOnly });
        return;
      case 'installed':
        if (legacy) throw notFoundError('Unknown route');
        requireMethod(method, READ_METHODS);
        await handleInstalled(response, headOnly);
        return;
      case 'install-preview':
        requireVersionedWrite(method, 'POST', legacy);
        await handleInstallPreview(request, response, signal);
        return;
      case 'install':
        requireVersionedWrite(method, 'POST', legacy);
        await handleInstall(request, response, signal);
        return;
      case 'uninstall':
        requireVersionedWrite(method, 'POST', legacy);
        await handleUninstall(request, response, signal);
        return;
      case 'rollback':
        requireVersionedWrite(method, 'POST', legacy);
        await handleRollback(request, response, signal);
        return;
      case 'backups':
        requireMethod(method, READ_METHODS);
        await handleBackups(response, headOnly, legacy);
        return;
      case 'settings':
        requireVersionedWrite(method, 'POST', legacy);
        await handleSettings(request, response, signal);
        return;
      case 'cache/clear':
        requireVersionedWrite(method, 'POST', legacy);
        await handleClearCache(response, signal);
        return;
      case 'restart-banner/dismiss':
        requireVersionedWrite(method, 'POST', legacy);
        await handleDismissRestartBanner(response, signal);
        return;
      default:
        throw notFoundError('Unknown route');
    }
  }

  /**
   * Turns any thrown value into the shared JSON error envelope.
   *
   * An `AppError` keeps its status, code, message and detail. Anything else is logged through the
   * Mini App logger and answered as a bare 500: stack traces and secrets never reach the client.
   */
  async function respondWithError(request, response, error) {
    if (response.destroyed) return;
    if (response.headersSent || response.writableEnded) {
      if (!response.writableEnded) response.destroy();
      return;
    }

    const headOnly = typeof request?.method === 'string' && request.method.toUpperCase() === 'HEAD';

    if (error instanceof AppError) {
      const status = isValidStatusCode(error.status) ? error.status : 500;
      const code = typeof error.code === 'string' && error.code !== '' ? error.code : 'INTERNAL_ERROR';
      const message = await redact(error.message);
      const detail = await redactDetail(error.detail);
      if (status === 405 && typeof error.detail?.allow === 'string') response.setHeader('Allow', error.detail.allow);

      if (status >= 500) {
        logger.error('market.request_failed', {
          route: asText(request?.url),
          code,
          reason: message,
        });
      }

      sendError(response, status, code, message, detail, { headOnly });
      return;
    }

    if (isAbortError(error)) {
      sendError(response, 503, 'REQUEST_CANCELLED', 'The request was cancelled', undefined, { headOnly });
      return;
    }

    logger.error('market.request_failed', {
      route: asText(request?.url),
      code: describeErrorCode(error),
      reason: await redact(error instanceof Error ? error.message : error),
    });
    sendError(response, 500, 'INTERNAL_ERROR', 'Internal error', undefined, { headOnly });
  }

  async function requestListener(request, response) {
    const controller = new AbortController();
    const cancel = () => {
      if (!response.writableFinished) controller.abort();
    };
    inflight.add(controller);
    request.once('aborted', cancel);
    response.once('close', cancel);
    try {
      await dispatch(request, response, controller.signal);
    } catch (error) {
      await respondWithError(request, response, error);
    } finally {
      request.off('aborted', cancel);
      response.off('close', cancel);
      inflight.delete(controller);
    }
  }

  requestListener.abortInflight = abortInflight;
  requestListener.cleanAbandonedPreviews = () => installer.cleanAbandonedPreviews?.();
  requestListener.recoverInterruptedSwaps = () => installer.recoverInterruptedSwaps?.();
  requestListener.disposeInstaller = () => installer.dispose?.();
  return requestListener;
}

/* ------------------------------------------------------------------------------------------- */
/* Lifecycle                                                                                   */
/* ------------------------------------------------------------------------------------------- */

/**
 * Closes a listening server within the shutdown budget.
 *
 * Idle and active connections are dropped first so `close()` does not wait for keep-alive sockets,
 * and the promise resolves even if the close callback never arrives.
 */
function closeHttpServer(server) {
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;

    const finish = () => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      resolve();
    };

    timer = setTimeout(finish, DISPOSE_TIMEOUT_MS);
    if (typeof timer.unref === 'function') timer.unref();

    try {
      server.closeIdleConnections?.();
    } catch {
      // Closing connections is best effort.
    }
    try {
      server.closeAllConnections?.();
    } catch {
      // Closing connections is best effort.
    }

    try {
      server.close(() => finish());
    } catch {
      finish();
    }
  });
}

/**
 * Starts listening and resolves only once the listener accepts connections.
 */
function listenOnce(server, port, host) {
  return new Promise((resolve, reject) => {
    const onError = (error) => {
      server.removeListener('listening', onListening);
      reject(
        new AppError('LISTEN_FAILED', 'Could not start the market server', {
          status: 500,
          detail: { code: describeErrorCode(error) },
        }),
      );
    };

    const onListening = () => {
      server.removeListener('error', onError);
      resolve();
    };

    server.once('error', onError);
    server.once('listening', onListening);

    try {
      server.listen(port, host);
    } catch (error) {
      server.removeListener('error', onError);
      server.removeListener('listening', onListening);
      reject(
        new AppError('LISTEN_FAILED', 'Could not start the market server', {
          status: 500,
          detail: { code: describeErrorCode(error) },
        }),
      );
    }
  });
}

/**
 * Installs the market routes on a loopback listener.
 *
 * Resolves after `listen` succeeded, so the Host can navigate to `/market` immediately. No settings
 * read, catalog sync or other work is performed here: every route does its own work per request.
 *
 * @param {object} context Mini App runtime context.
 * @param {{ fetchImpl?: typeof globalThis.fetch, execFileImpl?: Function }} [overrides] Test doubles.
 * @returns {Promise<{ dispose: () => Promise<void> }>} Idempotent shutdown handle.
 */
export async function start(context, overrides = {}) {
  const handler = createServerHandler(context, overrides);
  const abortInflight = typeof handler.abortInflight === 'function' ? handler.abortInflight : () => {};

  const listen = isPlainObject(context?.listen) ? context.listen : {};
  const host = asText(listen.host) || HOST_FALLBACK;
  const port = listen.port;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new AppError('CONFIG_INVALID', 'A valid listen port is required', { status: 500 });
  }

  const server = createServer((request, response) => {
    handler(request, response).catch(() => {
      try {
        if (!response.writableEnded) response.destroy();
      } catch {
        // The socket is already gone.
      }
    });
  });

  await handler.cleanAbandonedPreviews();
  await handler.recoverInterruptedSwaps();
  await listenOnce(server, port, host);
  // A late listener error must not take the Host process down with an unhandled event.
  server.on('error', () => {});

  const signal = context?.signal;
  let disposePromise = null;
  let handleAbort = null;

  const dispose = () => {
    if (disposePromise !== null) return disposePromise;

    disposePromise = (async () => {
      if (signal && typeof signal.removeEventListener === 'function' && handleAbort !== null) {
        signal.removeEventListener('abort', handleAbort);
      }
      abortInflight();
      try {
        await closeHttpServer(server);
      } finally {
        await handler.disposeInstaller();
      }
    })();

    return disposePromise;
  };

  handleAbort = () => {
    dispose().catch(() => {});
  };

  if (signal && typeof signal.addEventListener === 'function') {
    if (signal.aborted) {
      await dispose();
    } else {
      signal.addEventListener('abort', handleAbort, { once: true });
    }
  }

  return { dispose };
}
