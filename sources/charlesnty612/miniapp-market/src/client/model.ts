import { compareSemver, isValidVersion } from '../../miniapp/node/version.mjs';
import { hasPermissions } from './permissions.js';
import {
  ABSENT_TARGET_REVISION, type Backup, type CatalogItem, type CatalogSnapshot, type InstallIntent,
  type InstalledPlugin, type InstalledSnapshot, type LocalContext, type PreviewInput,
  type ResourceState, type SourceRevision,
} from './types.js';

export const TABS = ['discover', 'installed', 'updates', 'backups'] as const;
export type Tab = (typeof TABS)[number];
export const CATEGORY_FILTERS = [
  'all', 'office', 'studio', 'design-sites', 'code', 'business', 'sales', 'productivity',
  'science-healthcare', 'education', 'other',
].map(id => ({ id, labelKey: id === 'all' ? 'filter.category.all' : `category.${id}` }));
export type PermissionFilter = 'all' | 'zero' | 'has' | 'unknown';

export type Listing =
  | { kind: 'installed'; item: InstalledPlugin }
  | { kind: 'catalog'; item: CatalogItem; installed?: InstalledPlugin }
  | { kind: 'update'; item: CatalogItem; installed: InstalledPlugin };

export function isTab(value: unknown): value is Tab {
  return TABS.some(tab => tab === value);
}

export function categorySlug(category: string) {
  const slug = category.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-')
    .replace(/-and-/g, '-').replace(/^-+|-+$/g, '');
  return CATEGORY_FILTERS.some(entry => entry.id === slug) ? slug : 'other';
}

export function matchesPermissions(item: { permissionsKnown?: boolean; permissions?: unknown }, filter: PermissionFilter) {
  if (filter === 'all') return true;
  if (filter === 'unknown') return !item.permissionsKnown;
  if (!item.permissionsKnown) return false;
  return filter === 'has' ? hasPermissions(item) : !hasPermissions(item);
}

export function matchesQuery(item: InstalledPlugin | CatalogItem, query: string) {
  const shared = [item.pluginId, item.displayName, item.description, item.author, item.category, ...item.keywords];
  if (item.kind === 'catalog') shared.push(item.zhTitle, item.enTitle, item.zhDescription, item.enDescription, ...item.exampleQueries);
  return shared.join('\n').toLowerCase().includes(query.trim().toLowerCase());
}

export function usableContext(context: LocalContext | undefined) {
  return Boolean(context?.platformSupportsChanges && context.pluginsDir);
}

export function canUninstall(item: InstalledPlugin, installed: ResourceState<InstalledSnapshot>) {
  return installed.phase === 'ready' && usableContext(installed.data.context)
    && item.validManifest && item.marketManaged && !item.isSelf && Boolean(item.targetRevision);
}

export function canRestoreBackup(backup: Backup, context: LocalContext | undefined) {
  return usableContext(context) && backup.managed && Boolean(backup.targetRevision);
}

export function canDeleteBackup(backup: Backup, context: LocalContext | undefined) {
  return Boolean(context?.pluginsDir) && backup.managed && !backup.protected;
}

function related(installed: InstalledPlugin[], catalog: CatalogItem[]) {
  const byId = new Map(catalog.map(item => [item.pluginId, item]));
  return installed.filter(item => item.validManifest && item.marketManaged && !item.isSelf)
    .map(item => ({ installed: item, candidate: byId.get(item.pluginId) }));
}

export function marketplaceItems(tab: Tab, installed: InstalledPlugin[], catalog: CatalogItem[]): Listing[] {
  if (tab === 'installed') return installed.map(item => ({ kind: 'installed', item }));
  if (tab === 'backups') return [];
  if (tab === 'discover') {
    const byId = new Map(installed.map(item => [item.pluginId, item]));
    return catalog.map(item => ({ kind: 'catalog', item, installed: byId.get(item.pluginId) }));
  }

  const updates: Listing[] = [];
  for (const pair of related(installed, catalog)) {
    const { installed: local, candidate } = pair;
    if (candidate?.versionKnown && isValidVersion(candidate.version) && isValidVersion(local.version)
      && compareSemver(candidate.version, local.version) > 0) {
      updates.push({ kind: 'update', item: candidate, installed: local });
    }
  }
  return updates;
}

export function updateCountKnown(installed: ResourceState<InstalledSnapshot>, catalog: ResourceState<CatalogSnapshot>) {
  if (installed.phase !== 'ready' || !installed.data.context.pluginsDir || catalog.phase !== 'ready' || catalog.data.fromCache
    || catalog.data.cacheMiss || catalog.data.staleWarning || catalog.data.items.some(item => item.stale)) return false;
  return related(installed.data.items, catalog.data.items).every(({ installed: local, candidate }) =>
    isValidVersion(local.version) && Boolean(candidate?.versionKnown && isValidVersion(candidate.version)));
}

export function previewInput(
  item: CatalogItem,
  installed: ResourceState<InstalledSnapshot>,
  sourceRevision: SourceRevision | undefined,
): PreviewInput | null {
  if (!sourceRevision || installed.phase !== 'ready' || !usableContext(installed.data.context)
    || item.pluginId === installed.data.context.selfPluginId) return null;
  const current = installed.data.items.find(local => local.pluginId === item.pluginId);
  if (!current) return { pluginId: item.pluginId, targetRevision: ABSENT_TARGET_REVISION, sourceRevision, intent: 'install' };
  if (!canUninstall(current, installed) || !current.targetRevision
    || !item.versionKnown || !isValidVersion(item.version) || !isValidVersion(current.version)) return null;
  const comparison = compareSemver(item.version, current.version);
  if (comparison < 0) return null;
  const intent: InstallIntent = comparison > 0 ? 'update' : 'reinstall';
  return { pluginId: item.pluginId, targetRevision: current.targetRevision, sourceRevision, intent };
}

export function statusOf(listing: Listing, selfPluginId?: string) {
  const local = listing.kind === 'installed' ? listing.item : listing.installed;
  if (local?.isSelf || selfPluginId === listing.item.pluginId) return 'self';
  if (listing.kind === 'update') return 'update_available';
  if (listing.kind === 'installed') return 'installed';
  return local ? 'installed' : 'not_installed';
}

export function versionText(version: string | null | undefined) {
  return version ? (/^[vV]/.test(version) ? version : `v${version}`) : '—';
}

export function targetPath(context: LocalContext, pluginId: string) {
  const base = context.pluginsDir.replace(/[\\/]+$/, '');
  if (!base) return pluginId;
  return `${base}${base.includes('\\') ? '\\' : '/'}${pluginId}`;
}
