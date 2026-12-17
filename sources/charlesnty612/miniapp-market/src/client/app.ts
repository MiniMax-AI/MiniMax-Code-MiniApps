import { createActions } from './actions.js';
import { createApi } from './api.js';
import { renderBackups } from './backups.js';
import { createCatalogResources } from './catalog.js';
import { closeTopModal, type Modal } from './dialogs.js';
import { byId, createIcons } from './dom.js';
import { connectHost } from './host.js';
import { createLocalResources } from './local.js';
import { createMarketplace } from './marketplace.js';
import type { Tab } from './model.js';
import { createPreferences } from './preferences.js';
import { createSelection } from './selection.js';
import { openSettings } from './settings.js';
import type { Bootstrap, PendingAction, SettingsPatch, SnapshotRevision, SourceRevision } from './types.js';
import { t, toast, toastError } from './ui.js';

function boot() {
  const api = createApi();
  const icons = createIcons();
  let active = true;
  let renderQueued = false;
  let settings: Bootstrap | null = null;
  let bootstrapRequest = 0;
  let bootstrapController: AbortController | null = null;
  let settingsRequest = 0;
  let bannerRevision = 0;
  let pendingActions: PendingAction[] = [];
  let settingsModal: Modal | null = null;
  let popoutMode: 'window' | 'inline' = 'inline';
  let displayedSource: SourceRevision | undefined;
  let displayedSnapshot: SnapshotRevision | null | undefined;
  let iconsTab: Tab | undefined;
  let recoveryBackupId: string | undefined;

  const local = createLocalResources(api, queueRender);
  const catalog = createCatalogResources(api, queueRender);
  const preferences = createPreferences(render);
  const marketplace = createMarketplace({
    open: listing => selection.open(listing),
    select: activate,
    retryInstalled: () => { void local.installed.load(true); },
    retryCatalog: () => { void catalog.load(true); },
  }, icons.iconBox);
  const actions = createActions({
    api, local, requestPreview: catalog.preview,
    sourceRevision: () => catalog.state.data?.sourceRevision,
    render: queueRender,
    onMutation(result) {
      bannerRevision++;
      pendingActions = result.pendingActions;
      queueRender();
    },
    clearSelection: () => selection.close(),
    openRecovery(backupId) {
      recoveryBackupId = backupId;
      marketplace.select('backups');
    },
    onSourceConflict() {
      catalog.invalidate();
      if (shouldLoadCatalog()) void catalog.load(true);
    },
  });
  const selection = createSelection({
    local, catalog, iconBox: icons.iconBox, actions, showBackups: () => marketplace.select('backups'),
  });
  const host = connectHost({
    onUI: preferences.host,
    onMode(mode) {
      popoutMode = mode;
      renderPopout();
    },
  });
  byId('btn-popout').hidden = !host.canPopout;

  function shouldLoadCatalog() {
    return document.visibilityState !== 'hidden' && (marketplace.tab === 'discover' || marketplace.tab === 'updates');
  }

  function queueRender() {
    if (!active || renderQueued) return;
    renderQueued = true;
    queueMicrotask(() => {
      renderQueued = false;
      if (active) render();
    });
  }

  function renderPopout() {
    const button = byId('btn-popout');
    button.dataset.mode = popoutMode;
    button.setAttribute('aria-pressed', String(popoutMode === 'window'));
    button.setAttribute('title', t(popoutMode === 'window' ? 'btn.popoutBack' : 'btn.popoutTitle'));
  }

  function renderBanner() {
    const count = pendingActions.length;
    byId('restart-banner').hidden = count === 0;
    const element = byId('banner-pending');
    element.hidden = count === 0;
    element.textContent = count ? t(count === 1 ? 'banner.pending' : 'banner.pendingPlural', { count }) : '';
  }

  function render() {
    if (!active) return;
    const data = catalog.state.data;
    const source = data?.sourceRevision;
    const snapshotChanged = displayedSnapshot !== data?.snapshotRevision;
    const sourceChanged = displayedSource !== source;
    const visibleTab = document.visibilityState !== 'hidden' ? marketplace.tab : undefined;
    const tabChanged = iconsTab !== visibleTab;
    if (snapshotChanged || sourceChanged || tabChanged) {
      icons.reset(source && visibleTab && (visibleTab === 'discover' || selection.hasRemoteSelection)
        ? (id, signal) => catalog.icon(id, source, signal) : undefined);
      if (displayedSource && sourceChanged) actions.cancelPreview();
      displayedSource = source;
      displayedSnapshot = data?.snapshotRevision;
      iconsTab = visibleTab;
      if (sourceChanged || snapshotChanged) selection.refreshRemote();
    }
    const platform = local.installed.state.data?.context.platformSupportsChanges
      ?? local.backups.state.data?.context.platformSupportsChanges;
    preferences.translate(platform === false);
    renderPopout();
    marketplace.render({ installed: local.installed.state, backups: local.backups.state, catalog: catalog.state });
    if (marketplace.tab === 'backups') {
      renderBackups(byId('backups-view'), local.backups.state, local.installed.state.data?.items ?? [], actions.busy, {
        retry: () => { void local.backups.load(true); },
        restore: backup => actions.backupAction(backup, 'rollback'),
        delete: backup => actions.backupAction(backup, 'delete'),
      });
      if (recoveryBackupId && local.backups.state.phase === 'ready') {
        const row = Array.from(document.querySelectorAll<HTMLElement>('[data-backup-id]'))
          .find(element => element.dataset.backupId === recoveryBackupId);
        row?.focus({ preventScroll: true });
        row?.scrollIntoView?.({ block: 'nearest' });
        recoveryBackupId = undefined;
      }
    }
    renderBanner();
    selection.render();
  }

  function refreshLocal() {
    void local.installed.load(true);
    void local.backups.load(true);
  }

  function activate(tab: Tab) {
    selection.close();
    actions.cancelPreview();
    if (tab === 'backups') {
      catalog.suspend();
      void local.backups.load(true);
    } else if (tab === 'installed') {
      catalog.suspend();
      void local.installed.load(true);
    } else if (shouldLoadCatalog()) {
      void catalog.load();
    }
    render();
  }

  async function loadBootstrap() {
    bootstrapController?.abort();
    const controller = new AbortController();
    bootstrapController = controller;
    const request = ++bootstrapRequest;
    const pending = bannerRevision;
    const configuration = settingsRequest;
    const result = await api.bootstrap(controller.signal);
    if (!active || request !== bootstrapRequest) return;
    if (configuration === settingsRequest) settings = result;
    if (pending === bannerRevision) pendingActions = result.pendingActions;
    queueRender();
  }

  function changeSource(source?: SourceRevision) {
    const previous = catalog.state.data?.sourceRevision;
    catalog.invalidate(source);
    if (previous !== source || !source) {
      if (selection.hasRemoteSelection) selection.close();
      actions.cancelPreview();
      if (shouldLoadCatalog()) void catalog.load();
    }
  }

  async function saveSettings(patch: SettingsPatch) {
    const revision = ++settingsRequest;
    // Escape can dismiss a saving dialog. Do not allow a second edit to
    // invalidate the result of the first before the server has settled it.
    const button = byId('btn-settings');
    button.setAttribute('disabled', '');
    const result = await api.saveSettings(patch).finally(() => button.removeAttribute('disabled'));
    if (!active || revision !== settingsRequest) return;
    settingsRequest++;
    const previous = settings?.sourceRevision;
    if (settings) settings = { ...settings, ...result };
    if (previous !== result.sourceRevision) changeSource(result.sourceRevision);
  }

  async function showSettings() {
    const button = byId('btn-settings');
    if (button.hasAttribute('disabled') || settingsModal?.layer.isConnected) return;
    button.setAttribute('disabled', '');
    try {
      if (!settings) await loadBootstrap();
      if (settings && active) settingsModal = openSettings(settings, {
        git: catalog.git,
        save: saveSettings,
        async clear() {
          await api.clearCache();
          changeSource();
          void loadBootstrap().catch(() => {});
        },
      });
    } catch (error) {
      if (active) toastError(error);
    } finally {
      button.removeAttribute('disabled');
    }
  }

  byId('btn-settings').addEventListener('click', () => { void showSettings(); });
  byId('btn-sync').addEventListener('click', async () => {
    refreshLocal();
    const sync = catalog.load(true);
    const request = catalog.state.requestId;
    await sync;
    if (!active || catalog.state.requestId !== request) return;
    const { phase, data, error } = catalog.state;
    if (error) toastError(error);
    else if (phase === 'ready' && data && !data.fromCache) toast(t('toast.synced'), 'success');
  });
  byId('btn-popout').addEventListener('click', () => {
    marketplace.save();
    preferences.save();
    host.togglePopout();
  });
  byId('btn-open-plugins').addEventListener('click', () => toast(t('banner.noHostNav')));
  byId('btn-dismiss-banner').addEventListener('click', async () => {
    const revision = ++bannerRevision;
    pendingActions = [];
    renderBanner();
    try {
      await api.dismissRestart();
      if (active && revision === bannerRevision) toast(t('banner.dismissed'));
    } catch { /* The banner remains dismissed in this page. */ }
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !closeTopModal()) selection.close();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      marketplace.save();
      preferences.save();
      icons.reset();
      iconsTab = undefined;
      catalog.suspend();
      if (selection.hasRemoteSelection) selection.close();
      settingsModal?.close();
      actions.cancelPreview();
    } else {
      refreshLocal();
      if (shouldLoadCatalog()) void catalog.load();
      queueRender();
    }
  });
  window.addEventListener('pagehide', event => {
    marketplace.save();
    preferences.save();
    if (event.persisted) return;
    active = false;
    bootstrapController?.abort();
    marketplace.dispose();
    selection.close();
    settingsModal?.close();
    actions.cancelPreview();
    icons.reset();
    local.dispose();
    catalog.dispose();
    host.dispose();
  }, { once: false });

  refreshLocal();
  if (shouldLoadCatalog()) void catalog.load();
  render();
  void loadBootstrap().catch(() => {});
}

boot();
