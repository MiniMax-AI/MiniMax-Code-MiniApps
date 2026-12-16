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

import { readFile, rm } from 'node:fs/promises';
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
import {
  BACKUP_ID_RE,
  compareSemver,
  deleteBackup,
  listBackups,
  scanInstalledPlugins,
} from './local-plugins.mjs';
import { checkGitAvailable, createInstaller } from './installer.mjs';

const HOST_FALLBACK = '127.0.0.1';
const URL_BASE = 'http://miniapp.local';
const MAX_BODY_BYTES = 256 * 1024;
const DISPOSE_TIMEOUT_MS = 1500;
const READ_METHODS = new Set(['GET', 'HEAD']);

/** The only client assets that may be served, with their exact content types. */
const ASSET_CONTENT_TYPES = new Map([
  ['styles.css', 'text/css; charset=utf-8'],
  ['i18n.js', 'text/javascript; charset=utf-8'],
  ['permissions.js', 'text/javascript; charset=utf-8'],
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
 *   fetchImpl?: typeof globalThis.fetch,
 *   execFileImpl?: Function,
 * }} [deps] Optional collaborators, used to inject fetch/exec doubles in tests.
 * @returns {Function} A handler that never rejects; every failure becomes a JSON error response.
 */
export function createServerHandler(context, deps = {}) {
  const overrides = isPlainObject(deps) ? deps : {};
  const { pluginRoot, dataDir, selfPluginId } = readContextPaths(context);
  const logger = resolveLogger(overrides.logger ?? context?.logger);

  const configStore =
    overrides.configStore ??
    createConfigStore({ dataDir, pluginRoot, logger });

  const catalogService =
    overrides.catalogService ??
    createCatalogService({
      dataDir,
      configStore,
      logger,
      fetchImpl: typeof overrides.fetchImpl === 'function' ? overrides.fetchImpl : globalThis.fetch,
    });

  const installer =
    overrides.installer ??
    createInstaller({
      dataDir,
      selfPluginId,
      configStore,
      catalogService,
      logger,
      ...(typeof overrides.platform === 'string' && overrides.platform !== '' ? { platform: overrides.platform } : {}),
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

  function beginRequest() {
    const controller = new AbortController();
    inflight.add(controller);
    return controller;
  }

  function endRequest(controller) {
    inflight.delete(controller);
  }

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

  async function probeGit() {
    try {
      const result = await checkGitAvailable(gitProbe);
      return {
        available: result?.available === true,
        version: nullableText(result?.version),
      };
    } catch {
      return { available: false, version: null };
    }
  }

  async function buildBootstrap() {
    const [settings, dirInfo, pending, git, lastSyncAt] = await Promise.all([
      configStore.getSanitizedSettings(),
      configStore.getEffectivePluginsDir(),
      configStore.loadPendingRestart(),
      probeGit(),
      readCachedLastSyncAt(),
    ]);

    return {
      selfPluginId,
      pluginsDir: asText(dirInfo?.path),
      pluginsDirSource: asText(dirInfo?.source) || 'default',
      pluginsDirExists: dirInfo?.exists === true,
      gitAvailable: git.available,
      gitVersion: git.version,
      settings,
      restartRequired: false,
      pendingActions: Array.isArray(pending?.actions) ? pending.actions : [],
      lastSyncAt,
    };
  }

  /* ----------------------------------------------------------------------------------------- */
  /* Catalog merge                                                                             */
  /* ----------------------------------------------------------------------------------------- */

  async function loadPluginsDir() {
    const dirInfo = await configStore.getEffectivePluginsDir();
    return asText(dirInfo?.path);
  }

  function scanLocalPlugins(pluginsDir) {
    if (pluginsDir === '') return [];
    return scanInstalledPlugins(pluginsDir, selfPluginId);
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
    if (item.version && compareSemver(item.version, installed.version) > 0) return 'update_available';
    return 'installed';
  }

  function summarizeItem(item, installed, backupCount) {
    const permissions = Array.isArray(item.permissions) ? item.permissions : [];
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
      minHostVersion: nullableText(item.minHostVersion),
      permissions,
      hasPermissions: permissions.length > 0,
      capabilities: capabilitiesOf(item.capabilities),
      status: statusFor(item, installed),
      installedVersion: installed?.version ?? null,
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

  async function handleBootstrap(response, headOnly) {
    sendJson(response, 200, await buildBootstrap(), { headOnly });
  }

  async function handleCatalog(response, url, signal, headOnly) {
    const refreshValue = url.searchParams.get('refresh');
    const refresh = refreshValue === '1' || refreshValue === 'true';

    const catalog = await catalogService.getCatalog({ refresh, signal });
    const pluginsDir = await loadPluginsDir();
    const installed = scanLocalPlugins(pluginsDir);
    const backups = await listBackups(dataDir);

    const installedMap = indexInstalled(installed);
    const backupCountMap = countBackups(backups);
    const catalogItems = (Array.isArray(catalog?.items) ? catalog.items : []).filter(isPlainObject);

    const items = catalogItems.map((item) =>
      summarizeItem(
        item,
        installedMap.get(item.pluginId) ?? null,
        backupCountMap.get(item.pluginId) ?? 0,
      ),
    );

    const catalogIds = new Set(catalogItems.map((item) => item.pluginId));
    const localOnlyPlugins = installed
      .filter((entry) => !catalogIds.has(entry.pluginId))
      .filter((entry) => !entry.pluginId.startsWith('.miniapp-market-'))
      .map((entry) => ({ ...entry, backupCount: backupCountMap.get(entry.pluginId) ?? 0 }));

    sendJson(
      response,
      200,
      {
        lastSyncAt: nullableText(catalog?.lastSyncAt),
        fromCache: catalog?.fromCache === true,
        staleWarning: nullableText(catalog?.staleWarning),
        stats: buildStats(items, localOnlyPlugins),
        items,
        localOnlyPlugins,
      },
      { headOnly },
    );
  }

  async function handlePluginDetail(response, rawId, signal, headOnly) {
    const pluginId = decodePluginId(rawId);
    const detail = await catalogService.getPluginDetail(pluginId, { signal });

    const pluginsDir = await loadPluginsDir();
    const installed = scanLocalPlugins(pluginsDir);
    const installedEntry = indexInstalled(installed).get(pluginId) ?? null;
    const backups = (await listBackups(dataDir)).filter((backup) => backup.pluginId === pluginId);

    const item = summarizeItem(detail?.item ?? { pluginId }, installedEntry, backups.length);

    sendJson(
      response,
      200,
      {
        item,
        manifest: detail?.manifest ?? null,
        miniappManifest: detail?.miniappManifest ?? null,
        capabilities: detail?.capabilities ?? null,
        permissions: Array.isArray(detail?.permissions) ? detail.permissions : [],
        minHostVersion: detail?.minHostVersion ?? null,
        readme: detail?.readme ?? { zh: null, en: null, dataAndAccessSection: null, testedEnvSection: null },
        local: installedEntry,
        backups,
      },
      { headOnly },
    );
  }

  async function handlePluginIcon(response, rawId, signal, headOnly) {
    const pluginId = decodePluginId(rawId);
    const icon = await catalogService.getPluginIcon(pluginId, { signal });

    if (!icon || !Buffer.isBuffer(icon.buffer) || icon.buffer.byteLength === 0) {
      sendError(response, 404, 'ICON_NOT_FOUND', 'Icon not found', undefined, { headOnly });
      return;
    }

    response.writeHead(200, {
      'content-type': asText(icon.contentType) || 'application/octet-stream',
      'x-content-type-options': 'nosniff',
      'cache-control': 'public, max-age=3600',
      'content-length': String(icon.buffer.byteLength),
    });
    response.end(headOnly ? undefined : icon.buffer);
  }

  async function handleInstall(request, response, signal) {
    const body = await readJsonBody(request, MAX_BODY_BYTES);
    const pluginId = requirePluginId(body.pluginId);
    if (body.confirmPermissions !== true) {
      throw new AppError(
        'CONFIRMATION_REQUIRED',
        'Explicit permission confirmation is required before installing',
        { status: 400 },
      );
    }

    const result = await installer.installPlugin({ pluginId, signal });
    sendJson(response, 200, result);
  }

  async function handleUninstall(request, response) {
    const body = await readJsonBody(request, MAX_BODY_BYTES);
    const pluginId = requirePluginId(body.pluginId);
    if (body.confirm !== true) {
      throw new AppError(
        'CONFIRMATION_REQUIRED',
        'Explicit confirmation is required before uninstalling',
        { status: 400 },
      );
    }

    const result = await installer.uninstallPlugin({ pluginId });
    sendJson(response, 200, result);
  }

  async function handleRollback(request, response) {
    const body = await readJsonBody(request, MAX_BODY_BYTES);
    const pluginId = requirePluginId(body.pluginId);
    if (typeof body.backupId !== 'string' || !BACKUP_ID_RE.test(body.backupId)) {
      throw new AppError('INVALID_ARGUMENTS', 'Invalid backup id', {
        status: 400,
        detail: { field: 'backupId' },
      });
    }

    const result = await installer.rollbackPlugin({ pluginId, backupId: body.backupId });
    sendJson(response, 200, result);
  }

  async function handleBackups(response, headOnly) {
    sendJson(response, 200, { backups: await listBackups(dataDir) }, { headOnly });
  }

  async function handleDeleteBackup(response, rawPluginId, rawBackupId) {
    const pluginId = decodePluginId(rawPluginId);
    const backupId = decodeSegment(rawBackupId);
    if (backupId === null || !BACKUP_ID_RE.test(backupId)) {
      throw new AppError('INVALID_ARGUMENTS', 'Invalid backup id', {
        status: 400,
        detail: { field: 'backupId' },
      });
    }

    await deleteBackup(dataDir, pluginId, backupId);
    sendJson(response, 200, { ok: true });
  }

  /**
   * Saves settings and answers with the same payload `/api/bootstrap` returns, so the page can
   * refresh its banner and status bar without a second round trip. Empty URL fields reset to the
   * published defaults instead of failing validation.
   */
  async function handleSettings(request, response) {
    const body = await readJsonBody(request, MAX_BODY_BYTES);
    const patch = { ...body };

    if (patch.rawBaseUrl === '') patch.rawBaseUrl = DEFAULT_RAW_BASE;
    if (patch.gitCloneUrl === '') patch.gitCloneUrl = DEFAULT_GIT_CLONE_URL;
    if (patch.apiBaseUrl === '') patch.apiBaseUrl = DEFAULT_API_BASE;

    await configStore.saveSettings(patch);
    sendJson(response, 200, await buildBootstrap());
  }

  async function handleClearCache(response) {
    if (typeof installer.clearRepoCache === 'function') {
      await installer.clearRepoCache();
    } else {
      await rm(path.join(dataDir, 'repo-cache'), { recursive: true, force: true }).catch(() => undefined);
    }
    await catalogService.clearCache();
    sendJson(response, 200, { ok: true });
  }

  async function handleDismissRestartBanner(response) {
    await configStore.clearPendingRestart();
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

  function decodePluginId(raw) {
    const value = decodeSegment(raw);
    if (value === null || !isValidPluginId(value)) {
      throw new AppError('INVALID_ARGUMENTS', 'Invalid plugin id', {
        status: 400,
        detail: { field: 'pluginId' },
      });
    }
    return value;
  }

  function requirePluginId(value) {
    if (!isValidPluginId(value)) {
      throw new AppError('INVALID_ARGUMENTS', 'Invalid plugin id', {
        status: 400,
        detail: { field: 'pluginId' },
      });
    }
    return value;
  }

  function requireMethod(method, allowed) {
    if (allowed.includes(method)) return;
    throw new AppError('METHOD_NOT_ALLOWED', `Method ${method} is not allowed here`, {
      status: 405,
      detail: { allow: allowed.join(', ') },
    });
  }

  function requireReadMethod(method) {
    if (READ_METHODS.has(method)) return;
    throw new AppError('METHOD_NOT_ALLOWED', `Method ${method} is not allowed here`, {
      status: 405,
      detail: { allow: 'GET, HEAD' },
    });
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
      requireReadMethod(method);
      await serveClientHtml(request, response);
      return;
    }

    if (pathname.startsWith('/assets/')) {
      requireReadMethod(method);
      const name = decodeSegment(pathname.slice('/assets/'.length));
      await serveAsset(request, response, name ?? '');
      return;
    }

    if (!pathname.startsWith('/api/')) throw notFoundError('Unknown route');

    const rest = pathname.slice('/api/'.length);
    const headOnly = method === 'HEAD';

    const iconMatch = PLUGIN_ICON_RE.exec(rest);
    if (iconMatch) {
      requireReadMethod(method);
      await handlePluginIcon(response, iconMatch[1], signal, headOnly);
      return;
    }

    const detailMatch = PLUGIN_DETAIL_RE.exec(rest);
    if (detailMatch) {
      requireReadMethod(method);
      await handlePluginDetail(response, detailMatch[1], signal, headOnly);
      return;
    }

    const backupMatch = BACKUP_DELETE_RE.exec(rest);
    if (backupMatch) {
      requireMethod(method, ['DELETE']);
      await handleDeleteBackup(response, backupMatch[1], backupMatch[2]);
      return;
    }

    switch (rest) {
      case 'bootstrap':
        requireReadMethod(method);
        await handleBootstrap(response, headOnly);
        return;
      case 'catalog':
        requireReadMethod(method);
        await handleCatalog(response, url, signal, headOnly);
        return;
      case 'install':
        requireMethod(method, ['POST']);
        await handleInstall(request, response, signal);
        return;
      case 'uninstall':
        requireMethod(method, ['POST']);
        await handleUninstall(request, response);
        return;
      case 'rollback':
        requireMethod(method, ['POST']);
        await handleRollback(request, response);
        return;
      case 'backups':
        requireReadMethod(method);
        await handleBackups(response, headOnly);
        return;
      case 'settings':
        requireMethod(method, ['POST']);
        await handleSettings(request, response);
        return;
      case 'cache/clear':
        requireMethod(method, ['POST']);
        await handleClearCache(response);
        return;
      case 'restart-banner/dismiss':
        requireMethod(method, ['POST']);
        await handleDismissRestartBanner(response);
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
    const controller = beginRequest();
    try {
      await dispatch(request, response, controller.signal);
    } catch (error) {
      await respondWithError(request, response, error);
    } finally {
      endRequest(controller);
    }
  }

  requestListener.abortInflight = abortInflight;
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
      await closeHttpServer(server);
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
