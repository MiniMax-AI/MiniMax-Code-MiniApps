import { MarketApiError } from './api.js';
import type { CatalogResources } from './catalog.js';
import { renderDrawer } from './drawer.js';
import { byId, type createIcons } from './dom.js';
import type { LocalResources } from './local.js';
import { canUninstall, marketplaceItems, previewInput, type Listing } from './model.js';
import type { createActions } from './actions.js';
import type { PluginDetail } from './types.js';

type Dependencies = {
  local: LocalResources;
  catalog: CatalogResources;
  iconBox: ReturnType<typeof createIcons>['iconBox'];
  actions: ReturnType<typeof createActions>;
  showBackups(): void;
};

export function createSelection({ local, catalog, iconBox, actions, showBackups }: Dependencies) {
  const root = byId('drawer');
  const overlay = byId('drawer-overlay');
  type Selection = {
    kind: Listing['kind'];
    id: string;
    detail: PluginDetail | null;
    detailAbort: AbortController | null;
    detailLoading: boolean;
    detailError: boolean;
    refreshedOnConflict: boolean;
    readmeLanguage: 'en' | 'zh' | null;
  };
  let selection: Selection | null = null;
  let previous: HTMLElement | null = null;

  function close() {
    if (!selection) return;
    const { detailAbort, id } = selection;
    selection = null;
    detailAbort?.abort();
    actions.cancelPreview();
    root.classList.remove('is-open');
    overlay.classList.remove('is-open');
    root.setAttribute('aria-hidden', 'true');
    root.replaceChildren();
    const fallback = Array.from(document.querySelectorAll<HTMLElement>('.card[data-plugin-id]'))
      .find(card => card.dataset.pluginId === id);
    (previous?.isConnected ? previous : fallback)?.focus({ preventScroll: true });
    previous = null;
  }

  function listingFor(selected: Selection): Listing | undefined {
    const items = local.installed.state.data?.items ?? [];
    const candidates = catalog.state.data?.items ?? [];
    if (selected.kind === 'installed') {
      const item = items.find(item => item.pluginId === selected.id);
      return item && { kind: 'installed', item };
    }
    const candidate = candidates.find(item => item.pluginId === selected.id);
    const installed = items.find(item => item.pluginId === selected.id);
    if (!candidate) return undefined;
    if (selected.kind === 'update' && installed) {
      return marketplaceItems('updates', [installed], [candidate])[0];
    }
    return { kind: 'catalog', item: candidate, installed };
  }

  function render() {
    if (!selection) return;
    const selected = selection;
    const listing = listingFor(selected);
    if (!listing) return close();
    const installed = local.installed.state;
    const item = listing.kind === 'installed' ? listing.item : listing.installed;
    const backupCount = local.backups.state.data?.backups.filter(backup => backup.pluginId === selected.id).length ?? null;
    const source = catalog.state.data?.sourceRevision;
    const detail = selected.detail?.sourceRevision === source
      && selected.detail?.snapshotRevision === catalog.state.data?.snapshotRevision ? selected.detail : null;
    const focusClose = document.activeElement?.classList.contains('drawer-close');
    renderDrawer({
      listing, backupCount, detail, detailLoading: selected.detailLoading, detailError: selected.detailError,
      context: installed.data?.context, busy: actions.busy, readmeLanguage: selected.readmeLanguage,
      preview: listing.kind === 'installed' ? null : previewInput(listing.item, installed, source),
      uninstall: item && canUninstall(item, installed) ? item : null,
      hasCommunityItem: catalog.state.data?.items.some(candidate => candidate.pluginId === selected.id) ?? false,
    }, {
      close,
      preview: actions.preview,
      uninstall: actions.uninstall,
      backups: () => { close(); showBackups(); },
      community: () => {
        const candidate = catalog.state.data?.items.find(candidate => candidate.pluginId === selected.id);
        if (candidate) open({ kind: 'catalog', item: candidate, installed: item });
      },
      readmeLanguage: language => { selected.readmeLanguage = language; render(); },
      retryDetail: () => { selected.refreshedOnConflict = false; void loadDetail(selected); },
    }, iconBox);
    if (focusClose) root.querySelector<HTMLElement>('.drawer-close')?.focus({ preventScroll: true });
  }

  async function loadDetail(selected: Selection) {
    const snapshot = catalog.state.data;
    if (!snapshot || selected.kind === 'installed' || selection !== selected) return;
    selected.detailAbort?.abort();
    const controller = new AbortController();
    const isCurrent = () => selection === selected && selected.detailAbort === controller
      && catalog.state.data?.sourceRevision === snapshot.sourceRevision
      && catalog.state.data?.snapshotRevision === snapshot.snapshotRevision;
    selected.detailAbort = controller;
    selected.detailError = false;
    selected.detailLoading = true;
    render();
    try {
      const cached = await catalog.detail(selected.id, snapshot.sourceRevision, controller.signal, true);
      if (!isCurrent()) return;
      selected.detail = cached;
      render();
      if (cached.readmeLoaded) return;
      const detail = await catalog.detail(selected.id, snapshot.sourceRevision, controller.signal);
      if (isCurrent()) {
        selected.detail = detail;
        selected.detailError = !detail.readmeLoaded;
      }
    } catch (error) {
      if (!isCurrent()) return;
      if (!selected.refreshedOnConflict && error instanceof MarketApiError
        && (error.code === 'STALE_CATALOG' || error.code === 'SOURCE_CHANGED')) {
        selected.refreshedOnConflict = true;
        await catalog.load(true);
      }
      // Cached metadata still paints from the list snapshot if the README request fails.
      if (isCurrent()) selected.detailError = true;
    } finally {
      if (isCurrent()) {
        selected.detailLoading = false;
        render();
      }
    }
  }

  function open(listing: Listing) {
    const { pluginId } = listing.item;
    if (selection?.id === pluginId && selection.kind === listing.kind) return;
    const trigger = selection ? previous : document.activeElement;
    close();
    previous = trigger instanceof HTMLElement ? trigger : null;
    const selected: Selection = { kind: listing.kind, id: pluginId, detail: null, detailAbort: null,
      detailLoading: false, detailError: false, refreshedOnConflict: false, readmeLanguage: null };
    selection = selected;
    root.classList.add('is-open');
    overlay.classList.add('is-open');
    root.setAttribute('aria-hidden', 'false');
    render();
    void loadDetail(selected);
    root.querySelector<HTMLElement>('.drawer-close')?.focus({ preventScroll: true });
  }

  overlay.addEventListener('click', close);
  return {
    open, close, render,
    get hasRemoteSelection() { return Boolean(selection && selection.kind !== 'installed'); },
    refreshRemote() {
      if (selection && selection.kind !== 'installed') void loadDetail(selection);
    },
  };
}
