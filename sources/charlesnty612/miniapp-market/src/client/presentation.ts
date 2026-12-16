import { h, icon } from './dom.js';
import { categorySlug, CATEGORY_FILTERS, statusOf, type Listing } from './model.js';
import { highestRisk, permissionEntries } from './permissions.js';
import type { CatalogItem, InstalledPlugin, LocalContext } from './types.js';
import { bilingual, t } from './ui.js';

export function categoryLabel(value: string) {
  if (!value) return '';
  const entry = CATEGORY_FILTERS.find(item => item.id === categorySlug(value));
  return entry ? t(entry.labelKey) : value;
}

function plainCredit(raw: string) {
  const link = /\[([^\]]+)\]\(([^)]+)\)/.exec(raw);
  return (link ? link[1] : raw).replace(/[*_`]/g, '').trim();
}

export function titleOf(item: CatalogItem | InstalledPlugin) {
  if (item.kind === 'catalog') return bilingual(item.enTitle || item.zhTitle, item.zhTitle || item.enTitle)
    || item.displayName || item.pluginId;
  return item.displayName || item.pluginId;
}

export function descOf(item: CatalogItem | InstalledPlugin) {
  return item.kind === 'catalog' ? bilingual(item.enDescription || item.zhDescription, item.zhDescription || item.enDescription)
    || item.description : item.description;
}

export function creditOf(item: CatalogItem | InstalledPlugin) {
  if (item.kind === 'installed') return item.author;
  return plainCredit(bilingual(item.enCredit || item.zhCredit, item.zhCredit || item.enCredit)) || item.authorDisplay || item.author;
}

export function restriction(context: LocalContext | undefined) {
  if (context?.platformSupportsChanges === false) return t('drawer.browseOnly');
  if (!context?.pluginsDir) return t('drawer.profileUnavailable');
  return '';
}

export function unknownPermissionsLabel() {
  return bilingual('Permissions unverified', '权限未核实');
}

export function branchPermissionsLabel() {
  return bilingual('Source branch declaration, unverified against this version', '来源分支声明，未与版本核对');
}

const STATUS_CLASSES = { installed: 'is-installed', update_available: 'is-update', self: 'is-self', not_installed: '' };

export function statusBadgeNode(listing: Listing, selfId?: string) {
  const status = statusOf(listing, selfId);
  const cls = STATUS_CLASSES[status];
  return cls ? h('span', { class: `status-badge ${cls}` }, t(`status.${status}`)) : null;
}

export function permissionPillNode(item: InstalledPlugin | CatalogItem) {
  if (!item.permissionsKnown) return h('span', { class: 'perm-pill', text: unknownPermissionsLabel() });
  const label = item.kind === 'catalog' && item.permissionsProof === 'branch' ? branchPermissionsLabel() : undefined;
  const entries = permissionEntries(item.permissions);
  if (!entries.length) return h('span', { class: 'perm-pill is-zero', title: label }, icon('check', 11), t('card.zeroPermissions'));
  const key = entries.length === 1 ? 'card.permissionCount' : 'card.permissionCountPlural';
  return h('span', { class: `perm-pill is-${highestRisk(entries)}`, title: label }, icon('shield', 11), t(key, { count: entries.length }));
}
