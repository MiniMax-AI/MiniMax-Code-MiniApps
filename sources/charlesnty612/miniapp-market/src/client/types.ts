import type { MarketApiError } from './api.ts';

declare const targetRevisionBrand: unique symbol;
declare const sourceRevisionBrand: unique symbol;
declare const snapshotRevisionBrand: unique symbol;

export type TargetRevision = string & { readonly [targetRevisionBrand]: true };
export type SourceRevision = string & { readonly [sourceRevisionBrand]: true };
export type SnapshotRevision = string & { readonly [snapshotRevisionBrand]: true };
export const ABSENT_TARGET_REVISION = 'absent' as TargetRevision;

export type ResourceState<T> = { requestId: number } & (
  | { phase: 'idle'; data: null; error: null }
  | { phase: 'loading'; data: T | null; error: null }
  | { phase: 'ready'; data: T; error: null }
  | { phase: 'stale'; data: T; error: MarketApiError | null }
  | { phase: 'error'; data: null; error: MarketApiError }
);

export type Permission = {
  id: string;
  domain: string;
  item: string;
  risk: 'low' | 'medium' | 'high';
};

export type CapabilityCounts = {
  skillsCount: number | null;
  mcpServersCount: number | null;
  agentsCount: number | null;
  appsCount: number | null;
  hooksCount: number | null;
  bindingsCount: number | null;
};

export type CapabilityLists = {
  skills: string[];
  mcpServers: string[];
  agents: string[];
  apps: string[];
  hooks: string[];
  hostBindings: string[];
};

export type LocalContext = {
  selfPluginId: string;
  platformSupportsChanges: boolean;
  pluginsDir: string;
  pluginsDirSource: string;
  pluginsDirExists: boolean;
};

type PluginMetadata = {
  pluginId: string;
  displayName: string;
  description: string;
  author: string;
  category: string;
  version: string | null;
  minHostVersion: string | null;
  minHostVersionKnown: boolean;
  permissions: Permission[];
  permissionsKnown: boolean;
  permissionsValid: boolean;
  permissionsDeclaration: Readonly<Record<string, unknown>>;
  unknownPermissions: string[];
  capabilities: CapabilityCounts | null;
  capabilitiesKnown: boolean;
  keywords: string[];
};

export type InstalledPlugin = PluginMetadata & {
  kind: 'installed';
  path: string;
  hasMiniApp: boolean;
  validManifest: boolean;
  isSelf: boolean;
  marketManaged: boolean;
  targetRevision: TargetRevision | null;
};

export type CatalogItem = PluginMetadata & {
  kind: 'catalog';
  repoPath: string;
  zhTitle: string;
  enTitle: string;
  zhDescription: string;
  enDescription: string;
  zhCredit: string;
  enCredit: string;
  zhReadme: string | null;
  enReadme: string | null;
  authorDisplay: string;
  exampleQueries: string[];
  iconPath: string | null;
  darkIconPath: string | null;
  versionKnown: boolean;
  stale: boolean;
  fetchedAt: string | null;
  permissionsProof: 'commit' | 'branch' | 'unknown';
};

export type Backup = {
  kind: 'backup';
  pluginId: string;
  backupId: string;
  version: string | null;
  reason: string;
  createdAt: string;
  fileCount: number;
  path: string;
  displayName: string | null;
  managed: boolean;
  protected: boolean;
  targetRevision: TargetRevision | null;
};

export type InstalledSnapshot = { context: LocalContext; items: InstalledPlugin[] };
export type BackupsSnapshot = { context: LocalContext; backups: Backup[] };

export type CatalogSnapshot = {
  items: CatalogItem[];
  sourceRevision: SourceRevision;
  snapshotRevision: SnapshotRevision | null;
  lastSyncAt: string | null;
  fromCache: boolean;
  staleWarning: string | null;
  cacheMiss: boolean;
};

type ReadmeSections = { dataAndAccess: string | null; testedEnv: string | null };

export type PluginDetail = {
  item: CatalogItem;
  sourceRevision: SourceRevision;
  snapshotRevision: SnapshotRevision;
  capabilities: CapabilityLists | null;
  permissions: Permission[];
  minHostVersion: string | null;
  readmeLoaded: boolean;
  readme: {
    zh: string | null;
    en: string | null;
    dataAndAccessSection: string | null;
    testedEnvSection: string | null;
    sections?: { zh: ReadmeSections; en: ReadmeSections };
  };
};

export type Settings = {
  rawBaseUrl: string;
  gitCloneUrl: string;
  apiBaseUrl: string;
  downloadMethod: 'auto' | 'git' | 'api';
  maxBackupsPerPlugin: number;
  hasGithubToken: boolean;
};

export type SettingsPatch = Partial<Omit<Settings, 'hasGithubToken'>> & {
  githubToken?: string;
  clearGithubToken?: boolean;
};

export type PendingAction = { type: string; pluginId: string; at: string; version?: string };

export type Bootstrap = LocalContext & {
  settings: Settings;
  sourceRevision: SourceRevision;
  pendingActions: PendingAction[];
};

export type SettingsResult = Pick<Bootstrap, 'settings' | 'sourceRevision'>;
export type GitInfo = { gitAvailable: boolean; gitVersion: string | null };

export type InstallIntent = 'install' | 'update' | 'reinstall';

export type PreviewInput = {
  pluginId: string;
  targetRevision: TargetRevision;
  sourceRevision: SourceRevision;
  intent: InstallIntent;
};

export type InstallPreview = {
  pluginId: string;
  previewToken: string;
  intent: InstallIntent;
  installedVersion: string | null;
  version: string;
  permissions: Permission[];
  permissionsKnown: boolean;
  permissionsValid: boolean;
  unknownPermissions: string[];
  permissionsDeclaration: Readonly<Record<string, unknown>>;
  sourceCommit: string;
  minHostVersion: string | null;
};

export type InstallInput = { pluginId: string; previewToken: string; confirmPermissions?: true };
export type UninstallInput = { pluginId: string; targetRevision: TargetRevision; confirm?: true };
export type RollbackInput = UninstallInput & { backupId: string };

export type MutationResult = {
  ok: true;
  pluginId: string;
  pendingActions: PendingAction[];
  version?: string;
  restoredVersion?: string;
  backupId?: string | null;
  safetyBackupId?: string | null;
};
