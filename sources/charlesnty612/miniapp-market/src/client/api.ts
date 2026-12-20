import type {
  Backup, BackupsSnapshot, Bootstrap, CapabilityCounts, CapabilityLists, CatalogItem,
  CatalogSnapshot, GitInfo, InstalledPlugin, InstalledSnapshot, InstallInput, InstallPreview,
  LocalContext, MutationResult, PendingAction, Permission, PluginDetail, PreviewInput,
  RollbackInput, Settings, SettingsPatch, SettingsResult, SnapshotRevision, SourceRevision,
  TargetRevision, UninstallInput,
} from './types.ts';

export class MarketApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly detail: unknown;

  constructor(code: string, message: string, status = 0, detail?: unknown) {
    super(message);
    this.name = 'MarketApiError';
    this.code = code;
    this.status = status;
    this.detail = detail;
  }
}

export function toMarketApiError(error: unknown): MarketApiError {
  if (error instanceof MarketApiError) return error;
  if (error instanceof Error && error.name === 'AbortError') {
    return new MarketApiError('REQUEST_CANCELLED', 'The request was cancelled');
  }
  if (error instanceof Error && error.name === 'TimeoutError') {
    return new MarketApiError('REQUEST_TIMEOUT', 'The request timed out');
  }
  return new MarketApiError('NETWORK_ERROR', 'Could not reach MiniApp Market');
}

type JsonObject = Record<string, unknown>;
type Decoder<T> = (value: unknown) => T;

function invalidResponse(): never {
  throw new MarketApiError('INVALID_RESPONSE', 'MiniApp Market returned an invalid response');
}

function object(value: unknown): JsonObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return invalidResponse();
  return value as JsonObject;
}

function text(value: unknown): string {
  if (typeof value !== 'string') return invalidResponse();
  return value;
}

function requiredText(value: unknown): string {
  const result = text(value);
  if (result.trim().length === 0) return invalidResponse();
  return result;
}

function directoryId(value: unknown): string {
  const result = text(value);
  if (!result) return invalidResponse();
  return result;
}

function flag(value: unknown): boolean {
  if (typeof value !== 'boolean') return invalidResponse();
  return value;
}

function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return invalidResponse();
  return value;
}

function nullable<T>(decoder: Decoder<T>, value: unknown): T | null {
  return value === null ? null : decoder(value);
}

function optional<T>(decoder: Decoder<T>, value: unknown): T | undefined {
  return value === undefined ? undefined : decoder(value);
}

function array<T>(decoder: Decoder<T>, value: unknown): T[] {
  if (!Array.isArray(value)) return invalidResponse();
  return value.map(decoder);
}

function option<T extends string>(value: unknown, options: readonly T[]): T {
  const match = options.find((candidate) => candidate === value);
  if (match === undefined) return invalidResponse();
  return match;
}

function sourceRevision(value: unknown): SourceRevision {
  return requiredText(value) as SourceRevision;
}

function snapshotRevision(value: unknown): SnapshotRevision {
  return requiredText(value) as SnapshotRevision;
}

function targetRevision(value: unknown): TargetRevision {
  return requiredText(value) as TargetRevision;
}

function installedTargetRevision(value: unknown): TargetRevision {
  // An inventory row establishes that the plugin exists. Absence only follows
  // from a successful scan with a resolved directory and no matching row.
  if (value === 'absent') return invalidResponse();
  return targetRevision(value);
}

function permission(value: unknown): Permission {
  const entry = object(value);
  const domain = requiredText(entry.domain);
  const item = requiredText(entry.item);
  const id = requiredText(entry.id);
  if (id !== `${domain}:${item}`) return invalidResponse();
  return { id, domain, item, risk: option(entry.risk, ['low', 'medium', 'high']) };
}

function capabilityCounts(value: unknown): CapabilityCounts {
  const caps = object(value);
  return {
    skillsCount: nullable(count, caps.skillsCount),
    mcpServersCount: nullable(count, caps.mcpServersCount),
    agentsCount: nullable(count, caps.agentsCount),
    appsCount: nullable(count, caps.appsCount),
    hooksCount: nullable(count, caps.hooksCount),
    bindingsCount: nullable(count, caps.bindingsCount),
  };
}

function capabilityLists(value: unknown): CapabilityLists {
  const caps = object(value);
  return {
    skills: array(text, caps.skills),
    mcpServers: array(text, caps.mcpServers),
    agents: array(text, caps.agents),
    apps: array(text, caps.apps),
    hooks: array(text, caps.hooks),
    hostBindings: array(text, caps.hostBindings),
  };
}

function localContext(value: unknown): LocalContext {
  const ctx = object(value);
  return {
    selfPluginId: requiredText(ctx.selfPluginId),
    platformSupportsChanges: flag(ctx.platformSupportsChanges),
    pluginsDir: text(ctx.pluginsDir),
    pluginsDirSource: requiredText(ctx.pluginsDirSource),
    pluginsDirExists: flag(ctx.pluginsDirExists),
  };
}

function metadata(item: JsonObject) {
  return {
    pluginId: directoryId(item.pluginId),
    displayName: text(item.displayName),
    description: text(item.description),
    author: text(item.author),
    category: text(item.category),
    version: nullable(requiredText, item.version),
    minHostVersion: nullable(text, item.minHostVersion),
    minHostVersionKnown: flag(item.minHostVersionKnown),
    permissions: array(permission, item.permissions),
    permissionsKnown: flag(item.permissionsKnown),
    permissionsValid: flag(item.permissionsValid),
    permissionsDeclaration: object(item.permissionsDeclaration),
    unknownPermissions: array(text, item.unknownPermissions),
    capabilities: nullable(capabilityCounts, item.capabilities),
    capabilitiesKnown: flag(item.capabilitiesKnown),
    keywords: array(text, item.keywords),
  };
}

function installedPlugin(value: unknown): InstalledPlugin {
  const item = object(value);
  return {
    ...metadata(item),
    kind: 'installed',
    path: requiredText(item.path),
    hasMiniApp: flag(item.hasMiniApp),
    validManifest: flag(item.validManifest),
    isSelf: flag(item.isSelf),
    marketManaged: flag(item.marketManaged),
    targetRevision: nullable(installedTargetRevision, item.targetRevision),
  };
}

function catalogItem(value: unknown): CatalogItem {
  const item = object(value);
  return {
    ...metadata(item),
    kind: 'catalog',
    repoPath: requiredText(item.repoPath),
    zhTitle: text(item.zhTitle),
    enTitle: text(item.enTitle),
    zhDescription: text(item.zhDescription),
    enDescription: text(item.enDescription),
    zhCredit: text(item.zhCredit),
    enCredit: text(item.enCredit),
    zhReadme: nullable(text, item.zhReadme),
    enReadme: nullable(text, item.enReadme),
    authorDisplay: text(item.authorDisplay),
    exampleQueries: array(text, item.exampleQueries),
    iconPath: nullable(text, item.iconPath),
    darkIconPath: nullable(text, item.darkIconPath),
    versionKnown: flag(item.versionKnown),
    stale: flag(item.stale),
    fetchedAt: nullable(text, item.fetchedAt),
    permissionsProof: option(item.permissionsProof, ['commit', 'branch', 'unknown']),
  };
}

function backup(value: unknown): Backup {
  const item = object(value);
  return {
    kind: 'backup',
    pluginId: directoryId(item.pluginId),
    backupId: directoryId(item.backupId),
    version: nullable(text, item.version),
    reason: text(item.reason),
    createdAt: text(item.createdAt),
    fileCount: count(item.fileCount),
    path: requiredText(item.path),
    displayName: optional((entry) => nullable(text, entry), item.displayName) ?? null,
    targetRevision: nullable(targetRevision, item.targetRevision),
    managed: flag(item.managed),
    protected: flag(item.protected),
  };
}

function installed(value: unknown): InstalledSnapshot {
  const result = object(value);
  return { context: localContext(result.context), items: array(installedPlugin, result.items) };
}

function backups(value: unknown): BackupsSnapshot {
  const result = object(value);
  return { context: localContext(result.context), backups: array(backup, result.backups) };
}

function catalog(value: unknown): CatalogSnapshot {
  const result = object(value);
  const snapshot: CatalogSnapshot = {
    items: array(catalogItem, result.items),
    sourceRevision: sourceRevision(result.sourceRevision),
    snapshotRevision: nullable(snapshotRevision, result.snapshotRevision),
    lastSyncAt: nullable(text, result.lastSyncAt),
    fromCache: flag(result.fromCache),
    staleWarning: nullable(text, result.staleWarning),
    cacheMiss: optional(flag, result.cacheMiss) ?? false,
  };
  if (snapshot.cacheMiss) {
    if (snapshot.snapshotRevision !== null || snapshot.items.length !== 0) return invalidResponse();
  } else if (snapshot.snapshotRevision === null) {
    return invalidResponse();
  }
  return snapshot;
}

function readmeSections(value: unknown) {
  const sections = object(value);
  return { dataAndAccess: nullable(text, sections.dataAndAccess), testedEnv: nullable(text, sections.testedEnv) };
}

function bilingualSections(value: unknown) {
  const sections = object(value);
  return { zh: readmeSections(sections.zh), en: readmeSections(sections.en) };
}

function detail(value: unknown): PluginDetail {
  const result = object(value);
  const readme = object(result.readme);
  return {
    item: catalogItem(result.item),
    sourceRevision: sourceRevision(result.sourceRevision),
    snapshotRevision: snapshotRevision(result.snapshotRevision),
    capabilities: nullable(capabilityLists, result.capabilities),
    permissions: array(permission, result.permissions),
    minHostVersion: nullable(text, result.minHostVersion),
    readmeLoaded: flag(result.readmeLoaded),
    readme: {
      zh: nullable(text, readme.zh),
      en: nullable(text, readme.en),
      dataAndAccessSection: nullable(text, readme.dataAndAccessSection),
      testedEnvSection: nullable(text, readme.testedEnvSection),
      sections: optional(bilingualSections, readme.sections),
    },
  };
}

function settings(value: unknown): Settings {
  const result = object(value);
  return {
    rawBaseUrl: text(result.rawBaseUrl),
    gitCloneUrl: text(result.gitCloneUrl),
    apiBaseUrl: text(result.apiBaseUrl),
    downloadMethod: option(result.downloadMethod, ['auto', 'git', 'api']),
    maxBackupsPerPlugin: count(result.maxBackupsPerPlugin),
    hasGithubToken: flag(result.hasGithubToken),
  };
}

function pendingAction(value: unknown): PendingAction {
  const result = object(value);
  return {
    type: requiredText(result.type),
    pluginId: text(result.pluginId),
    at: optional(text, result.at) ?? '',
    version: optional(text, result.version),
  };
}

function settingsResult(value: unknown): SettingsResult {
  const result = object(value);
  return { settings: settings(result.settings), sourceRevision: sourceRevision(result.sourceRevision) };
}

function bootstrap(value: unknown): Bootstrap {
  const result = object(value);
  return { ...localContext(result), ...settingsResult(result), pendingActions: array(pendingAction, result.pendingActions) };
}

function git(value: unknown): GitInfo {
  const result = object(value);
  return { gitAvailable: flag(result.gitAvailable), gitVersion: nullable(text, result.gitVersion) };
}

function preview(value: unknown): InstallPreview {
  const result = object(value);
  return {
    pluginId: requiredText(result.pluginId),
    previewToken: requiredText(result.previewToken),
    intent: option(result.intent, ['install', 'update', 'reinstall']),
    installedVersion: nullable(requiredText, result.installedVersion),
    version: requiredText(result.version),
    permissions: array(permission, result.permissions),
    permissionsKnown: flag(result.permissionsKnown),
    permissionsValid: flag(result.permissionsValid),
    unknownPermissions: array(text, result.unknownPermissions),
    permissionsDeclaration: object(result.permissionsDeclaration),
    sourceCommit: requiredText(result.sourceCommit),
    minHostVersion: nullable(text, result.minHostVersion),
  };
}

function ok(value: unknown): { ok: true } {
  if (object(value).ok !== true) return invalidResponse();
  return { ok: true };
}

function mutation(value: unknown): MutationResult {
  const result = object(value);
  return {
    ...ok(result),
    pluginId: requiredText(result.pluginId),
    pendingActions: array(pendingAction, result.pendingActions),
    version: optional(text, result.version),
    restoredVersion: optional(text, result.restoredVersion),
    backupId: optional((entry) => nullable(text, entry), result.backupId),
    safetyBackupId: optional((entry) => nullable(text, entry), result.safetyBackupId),
  };
}

function requestError(value: unknown, status: number): MarketApiError {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const body = object(value);
    if (typeof body.code === 'string' && /^[A-Z][A-Z0-9_]*$/u.test(body.code)
      && typeof body.error === 'string' && body.error.trim() !== '') {
      return new MarketApiError(body.code, body.error, status, body.detail);
    }
  }
  return new MarketApiError('HTTP_ERROR', `Request failed (${status})`, status);
}

function pluginRoute(
  pluginId: string,
  source: SourceRevision,
  snapshot: SnapshotRevision,
  { icon = false, cacheOnly = false } = {},
): string {
  const query = new URLSearchParams({ sourceRevision: source, snapshotRevision: snapshot });
  if (cacheOnly) query.set('cacheOnly', '1');
  return `plugin/${encodeURIComponent(pluginId)}${icon ? '/icon' : ''}?${query}`;
}

export function createApi(fetcher: typeof fetch = globalThis.fetch) {
  async function send(path: string, options: RequestInit): Promise<Response> {
    try {
      return await fetcher(`/api/v2/${path}`, options);
    } catch (error) {
      throw toMarketApiError(error);
    }
  }

  async function json(response: Response): Promise<unknown> {
    try {
      return await response.json();
    } catch (error) {
      if (error instanceof SyntaxError) {
        if (!response.ok) throw requestError(null, response.status);
        return invalidResponse();
      }
      throw toMarketApiError(error);
    }
  }

  async function request<T>(path: string, decode: Decoder<T>, options: RequestInit): Promise<T> {
    const response = await send(path, options);
    const value = await json(response);
    if (!response.ok) throw requestError(value, response.status);
    return decode(value);
  }

  function get<T>(path: string, decode: Decoder<T>, signal?: AbortSignal) {
    return request(path, decode, { method: 'GET', signal });
  }

  function write<T>(
    path: string, decode: Decoder<T>, method: 'POST' | 'DELETE', body?: unknown, signal?: AbortSignal,
  ) {
    return request(path, decode, {
      method, signal,
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
  }

  async function mutate<T extends { pluginId: string }>(path: string, input: T, signal?: AbortSignal) {
    const result = await write(path, mutation, 'POST', input, signal);
    if (result.pluginId !== input.pluginId) return invalidResponse();
    return result;
  }

  return {
    bootstrap: (signal?: AbortSignal) => get('bootstrap', bootstrap, signal),
    git: (signal?: AbortSignal) => get('git', git, signal),
    installed: (signal?: AbortSignal) => get('installed', installed, signal),
    backups: (signal?: AbortSignal) => get('backups', backups, signal),
    catalog: (mode: 'cacheOnly' | 'sync' | 'refresh', signal?: AbortSignal) =>
      get(mode === 'sync' ? 'catalog' : `catalog?${mode}=1`, catalog, signal),
    async detail(
      pluginId: string, source: SourceRevision, snapshot: SnapshotRevision, signal?: AbortSignal, cacheOnly = false,
    ): Promise<PluginDetail> {
      const result = await get(pluginRoute(pluginId, source, snapshot, { cacheOnly }), detail, signal);
      if (result.item.pluginId !== pluginId || result.sourceRevision !== source || result.snapshotRevision !== snapshot) {
        return invalidResponse();
      }
      return result;
    },
    async icon(pluginId: string, source: SourceRevision, snapshot: SnapshotRevision, signal?: AbortSignal): Promise<Blob> {
      const response = await send(pluginRoute(pluginId, source, snapshot, { icon: true }), { signal });
      if (!response.ok) throw requestError(await json(response), response.status);
      const mime = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
      if (!mime || !['image/png', 'image/jpeg', 'image/webp'].includes(mime)) {
        return invalidResponse();
      }
      try {
        return await response.blob();
      } catch (error) {
        throw toMarketApiError(error);
      }
    },
    saveSettings: (input: SettingsPatch, signal?: AbortSignal) => write('settings', settingsResult, 'POST', input, signal),
    clearCache: (signal?: AbortSignal) => write('cache/clear', ok, 'POST', undefined, signal),
    dismissRestart: (signal?: AbortSignal) => write('restart-banner/dismiss', ok, 'POST', undefined, signal),
    async preview(input: PreviewInput, signal?: AbortSignal): Promise<InstallPreview> {
      const result = await write('install-preview', preview, 'POST', input, signal);
      if (result.pluginId !== input.pluginId || result.intent !== input.intent
        || !result.permissionsValid || (result.installedVersion === null) !== (input.intent === 'install')) {
        return invalidResponse();
      }
      return result;
    },
    install: (input: InstallInput, signal?: AbortSignal) =>
      mutate('install', { ...input, confirmPermissions: true }, signal),
    uninstall: (input: UninstallInput, signal?: AbortSignal) =>
      mutate('uninstall', { ...input, confirm: true }, signal),
    rollback: (input: RollbackInput, signal?: AbortSignal) =>
      mutate('rollback', { ...input, confirm: true }, signal),
    deleteBackup: (pluginId: string, backupId: string, signal?: AbortSignal) =>
      write(`backups/${encodeURIComponent(pluginId)}/${encodeURIComponent(backupId)}`, ok, 'DELETE', undefined, signal),
  };
}

export type MarketApi = ReturnType<typeof createApi>;
