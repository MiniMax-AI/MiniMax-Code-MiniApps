import { byId, h, icon, readStore, writeStore, type createIcons } from './dom.js';
import { CATEGORY_FILTERS, categorySlug, isTab, marketplaceItems, matchesPermissions, matchesQuery,
  previewInput, statusOf, updateCountKnown, versionText, type Listing, type PermissionFilter, type Tab } from './model.js';
import { categoryLabel, creditOf, descOf, permissionPillNode, restriction, statusBadgeNode, titleOf,
  unknownPermissionsLabel } from './presentation.js';
import type { BackupsSnapshot, CatalogSnapshot, InstalledSnapshot, ResourceState } from './types.js';
import { bilingual, errorText, formatDateTime, t } from './ui.js';

const VIEW_KEY = 'miniappMarket.view.v1';

export type MarketplaceData = {
  installed: ResourceState<InstalledSnapshot>;
  catalog: ResourceState<CatalogSnapshot>;
  backups: ResourceState<BackupsSnapshot>;
};

type MarketplaceEvents = {
  open(listing: Listing): void;
  select(tab: Tab): void;
  retryInstalled(): void;
  retryCatalog(): void;
};

function buildCard(listing: Listing, data: MarketplaceData, events: MarketplaceEvents, iconBox: ReturnType<typeof createIcons>['iconBox']) {
  const { item } = listing;
  const { installed, catalog } = data;
  const title = titleOf(item);
  const credit = creditOf(item);
  const selfId = installed.data?.context.selfPluginId;
  const status = statusOf(listing, selfId);
  const primary = item.kind === 'installed' ? null : previewInput(item, installed, catalog.data?.sourceRevision);
  const primaryLabel = primary?.intent === 'update' ? t('card.update')
    : primary?.intent === 'install' ? t('card.viewInstall') : t('card.details');
  const card = h('article', {
    class: `card${status === 'self' ? ' is-self' : ''}`, tabindex: 0, role: 'button', 'aria-label': title,
    dataset: { pluginId: item.pluginId },
  },
  h('div', { class: 'card-head' },
    iconBox(item.pluginId, title, 'card-icon', listing.kind === 'catalog'),
    h('div', { class: 'card-titles' },
      h('div', { class: 'card-title', text: title }),
      h('div', { class: 'card-id', text: item.pluginId }),
    ),
    h('div', { class: 'badges' }, statusBadgeNode(listing, selfId)),
  ),
  h('p', { class: 'card-desc', text: descOf(item) || t('card.noDescription') }),
  h('div', { class: 'card-meta' },
    listing.kind === 'update'
      ? h('span', { class: 'tag is-version-update' },
        h('span', { text: versionText(listing.installed.version) }),
        h('span', { class: 'arrow', text: '→' }),
        h('span', { text: versionText(item.version) }),
      )
      : h('span', { class: 'tag is-version', text: versionText(item.version) }),
    item.category ? h('span', { class: 'tag', text: categoryLabel(item.category) }) : null,
    permissionPillNode(item),
    item.kind === 'catalog' && (item.stale || catalog.data?.fromCache || catalog.phase === 'stale')
      ? h('span', { class: 'tag', text: bilingual('From cache', '基于缓存') }) : null,
  ),
  h('div', { class: 'card-foot' },
    h('span', { class: 'card-author' },
      h('span', { class: 'avatar-dot' }),
      h('span', { text: credit ? t('card.by', { author: credit }) : '' }),
    ),
    h('button', { class: 'btn btn-secondary btn-sm card-action', type: 'button', onclick: event => {
      event.stopPropagation();
      events.open(listing);
    } }, primaryLabel),
  ));
  card.addEventListener('click', () => events.open(listing));
  card.addEventListener('keydown', event => {
    if (event.target === card && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      events.open(listing);
    }
  });
  return card;
}

export function createMarketplace(events: MarketplaceEvents, iconBox: ReturnType<typeof createIcons>['iconBox']) {
  const saved = readStore(VIEW_KEY);
  let tab: Tab = isTab(saved.tab) ? saved.tab : 'discover';
  let query = typeof saved.query === 'string' ? saved.query : '';
  let category = typeof saved.category === 'string' && CATEGORY_FILTERS.some(entry => entry.id === saved.category)
    ? saved.category : 'all';
  let perm: PermissionFilter = saved.perm === 'zero' || saved.perm === 'has' || saved.perm === 'unknown' ? saved.perm : 'all';
  let current: MarketplaceData | undefined;
  let searchTimer = 0;
  let gridInputs: readonly unknown[] = [];

  const input = byId('search');
  if (!(input instanceof HTMLInputElement)) throw new Error('Missing search input');
  const search: HTMLInputElement = input;
  const searchClear = byId('search-clear');
  const grid = byId('grid');
  const skeleton = byId('skeleton');
  const empty = byId('empty');

  const save = () => writeStore(VIEW_KEY, { tab, query, category, perm });

  function pillNode(id: string, label: string, active: boolean, select: () => void, count?: number) {
    return h('button', { class: `pill${active ? ' is-active' : ''}`, type: 'button', 'aria-pressed': String(active), onclick: select },
      h('span', { text: label }),
      count === undefined ? null : h('span', { class: 'pill-num', text: count }),
    );
  }

  function drawFilters(base: Listing[]) {
    byId('category-pills').replaceChildren(...CATEGORY_FILTERS.map(({ id, labelKey }) =>
      pillNode(id, t(labelKey), id === category, () => { category = id; save(); render(current); })));
    const filters: { id: PermissionFilter; label: string }[] = [
      { id: 'all', label: t('filter.perm.all') },
      { id: 'zero', label: t('filter.perm.zero') },
      { id: 'has', label: t('filter.perm.has') },
      { id: 'unknown', label: unknownPermissionsLabel() },
    ];
    byId('perm-pills').replaceChildren(...filters.map(({ id, label }) =>
      pillNode(id, label, id === perm, () => { perm = id; save(); render(current); },
        id === 'all' ? undefined : base.filter(({ item }) => matchesPermissions(item, id)).length)));
  }

  function drawStatus(data: MarketplaceData, updateCount: number, known: boolean) {
    const { catalog, installed, backups } = data;
    const countLabels: Record<Tab, string | number> = {
      discover: catalog.data && !catalog.data.cacheMiss ? catalog.data.items.length : '—',
      installed: installed.data?.context.pluginsDir ? installed.data.items.length : '—',
      updates: known ? updateCount : updateCount ? `${updateCount}+` : '—',
      backups: backups.data?.context.pluginsDir ? backups.data.backups.length : '—',
    };
    for (const node of document.querySelectorAll<HTMLElement>('[data-count]')) {
      if (!isTab(node.dataset.count)) continue;
      const count = countLabels[node.dataset.count];
      node.textContent = String(count);
      node.dataset.zero = String(count === 0);
    }
    const catalogPage = tab === 'discover' || tab === 'updates';
    const resource = catalogPage ? catalog : tab === 'installed' ? installed : backups;
    const last = catalog.data?.lastSyncAt;
    const stale = resource.phase === 'stale' || (catalogPage && Boolean(catalog.data?.staleWarning));
    const dot = byId('status-dot');
    dot.className = 'status-dot';
    if (resource.phase === 'loading') dot.classList.add('is-busy');
    else if (resource.phase === 'error') dot.classList.add('is-error');
    else if (stale) dot.classList.add('is-warn');
    else if (resource.phase === 'ready') dot.classList.add('is-ok');
    byId('status-sync').textContent = resource.phase === 'loading' ? t('footer.syncing')
      : resource.phase === 'error' ? t('footer.loadFailed')
      : catalogPage && last ? t('footer.lastSync', { time: formatDateTime(last) }) : '';
    const cache = byId('status-cache');
    cache.hidden = !catalogPage || !last;
    cache.textContent = catalog.data?.fromCache ? t('footer.cacheHit') : t('footer.live');
    const warning = byId('status-stale');
    warning.hidden = !stale;
    warning.textContent = stale ? bilingual('Showing data from the last successful read', '正在显示上次成功读取的数据') : '';
    const updateHint = !known && (!updateCount
      ? bilingual('Update check unavailable', '暂无法检查更新')
      : bilingual(`${updateCount} known update candidates`, `已确认 ${updateCount} 个更新候选`));
    byId('tabs-hint').textContent = tab === 'updates' && updateHint ? updateHint : '';
    byId('status-stats').textContent = resource.error ? errorText(resource.error) : '';
    byId('btn-sync').querySelector('.icon')?.classList.toggle('spinning', catalog.phase === 'loading');
  }

  function select(next: Tab) {
    tab = next;
    save();
    events.select(next);
  }

  function clearSearch() {
    search.value = '';
    query = '';
    searchClear.hidden = true;
    search.focus();
    save();
    render(current);
  }

  function reset() {
    perm = category = 'all';
    clearSearch();
  }

  function drawEmpty(data: MarketplaceData) {
    const hasFilters = Boolean(query.trim()) || category !== 'all' || perm !== 'all';
    const resource = tab === 'installed' ? data.installed : data.catalog;
    const unverified = tab === 'updates' && !updateCountKnown(data.installed, data.catalog);
    const unresolved = (tab === 'installed' || tab === 'updates') && data.installed.phase === 'ready'
      && !data.installed.data.context.pluginsDir;
    const failed = unresolved || resource.phase === 'error' || (tab === 'updates' && data.installed.phase === 'error');
    const retryInstalled = unresolved || tab === 'installed' || (tab === 'updates'
      && (data.installed.phase === 'error' || data.installed.phase === 'stale'));
    const retry = retryInstalled ? events.retryInstalled : events.retryCatalog;
    let title = t('empty.filtered.title');
    let message = t('empty.filtered.body');
    let label = t('filter.reset');
    let action = reset;

    if (failed || unverified) {
      title = failed ? t('empty.error.title') : bilingual('Update check unavailable', '暂无法检查更新');
      message = unresolved ? t('drawer.profileUnavailable') : resource.error ? errorText(resource.error) : '';
      label = t('btn.retry');
      action = retry;
    } else if (tab === 'installed' && !hasFilters) {
      title = t('empty.installed.title');
      message = restriction(data.installed.data?.context) || t('empty.installed.body');
      label = t('empty.installed.cta');
      action = () => select('discover');
    } else if (tab === 'updates' && !hasFilters) {
      title = t('empty.updates.title');
      message = t('empty.updates.body');
      label = '';
    } else if (tab === 'discover') {
      title = t('empty.discover.title');
      message = t('empty.discover.body');
      label = hasFilters ? t('empty.discover.cta') : '';
    }

    empty.replaceChildren(
      h('div', { class: 'empty-icon' }, icon(failed ? 'alert' : 'box', 22)),
      h('div', { class: 'empty-title', text: title }),
      message ? h('p', { class: 'empty-body', text: message }) : '',
      label ? h('div', { class: 'empty-actions' },
        h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: action }, label),
      ) : '',
    );
  }

  function render(data = current) {
    if (!data) return;
    current = data;
    document.querySelectorAll<HTMLElement>('.tab').forEach(node => {
      const active = node.dataset.tab === tab;
      node.classList.toggle('is-active', active);
      node.setAttribute('aria-selected', String(active));
    });
    byId('catalog-view').hidden = tab === 'backups';
    byId('backups-view').hidden = tab !== 'backups';
    byId('filters').hidden = tab === 'backups';
    byId('search-box').hidden = tab === 'backups';
    const installed = data.installed.data?.items ?? [];
    const catalog = data.catalog.data?.items ?? [];
    const updateCount = marketplaceItems('updates', installed, catalog).length;
    drawStatus(data, updateCount, updateCountKnown(data.installed, data.catalog));
    if (tab === 'backups') {
      if (gridInputs.length) grid.replaceChildren();
      gridInputs = [];
      return;
    }
    const inputs = [tab, query, category, perm, document.documentElement.lang, data.installed,
      tab === 'installed' ? null : data.catalog];
    if (inputs.every((input, index) => input === gridInputs[index])) return;
    gridInputs = inputs;
    const base = marketplaceItems(tab, installed, catalog);
    drawFilters(base);
    const list = base.filter(({ item }) => matchesQuery(item, query)
      && (category === 'all' || categorySlug(item.category) === category) && matchesPermissions(item, perm));
    const loading = tab === 'installed' ? data.installed.phase === 'loading'
      : data.catalog.phase === 'loading' || (tab === 'updates' && data.installed.phase === 'loading');
    skeleton.hidden = !loading || base.length > 0;
    if (!skeleton.hidden && !skeleton.childElementCount) {
      skeleton.replaceChildren(...Array.from({ length: 6 }, () => h('div', { class: 'skeleton-card' },
        h('div', { class: 'sk-row' }, h('div', { class: 'sk-icon' }), h('div', { class: 'sk-line w-60' })),
        h('div', { class: 'sk-line w-100' }), h('div', { class: 'sk-line w-85' }), h('div', { class: 'sk-line w-40' }),
      )));
    }
    grid.replaceChildren(...list.map(listing => buildCard(listing, data, events, iconBox)));
    empty.hidden = list.length > 0 || (loading && !base.length);
    if (!empty.hidden) drawEmpty(data);
  }

  search.value = query;
  searchClear.hidden = !query;
  search.addEventListener('input', () => {
    query = search.value;
    searchClear.hidden = !query;
    clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => { save(); render(current); }, 170);
  });
  search.addEventListener('keydown', event => {
    if (event.key === 'Escape' && query) {
      event.stopPropagation();
      clearSearch();
    }
  });
  searchClear.addEventListener('click', clearSearch);
  byId('tabs').addEventListener('click', event => {
    const selected = event.target instanceof Element && event.target.closest<HTMLElement>('[data-tab]')?.dataset.tab;
    if (isTab(selected)) select(selected);
  });
  return { get tab() { return tab; }, render, select, save, dispose: () => clearTimeout(searchTimer) };
}
