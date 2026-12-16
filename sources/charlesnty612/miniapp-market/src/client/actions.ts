import { MarketApiError, type MarketApi } from './api.js';
import { confirmAction, openModal, type Modal } from './dialogs.js';
import { asRecord, h, icon } from './dom.js';
import type { LocalResources } from './local.js';
import { canDeleteBackup, canRestoreBackup, canUninstall, targetPath, versionText } from './model.js';
import { permissionList } from './permissions.js';
import { titleOf, unknownPermissionsLabel } from './presentation.js';
import type {
  Backup, CatalogItem, InstalledPlugin, InstallPreview, MutationResult, PreviewInput, SourceRevision,
} from './types.js';
import { bilingual, errorText, formatDateTime, t, toast, toastError } from './ui.js';

type Dependencies = {
  api: MarketApi;
  local: LocalResources;
  requestPreview(input: PreviewInput, signal: AbortSignal): Promise<InstallPreview>;
  sourceRevision(): SourceRevision | undefined;
  render(): void;
  onMutation(result: MutationResult): void;
  clearSelection(): void;
  openRecovery(backupId: string): void;
  onSourceConflict(): void;
};
type ActivePreview = { abort: AbortController; modal: Modal | null };
type BackupEffect = Pick<Backup, 'pluginId' | 'backupId'>;

export function createActions(deps: Dependencies) {
  const { api, local } = deps;
  let activePreview: ActivePreview | null = null;
  let busy = false;

  function cancelPreview() {
    const previous = activePreview;
    activePreview = null;
    previous?.abort.abort();
    previous?.modal?.close();
  }

  function conflict() {
    toast(bilingual('This selection changed. Refresh and confirm the action again.', '选中的记录已变化，请刷新后重新确认。'), 'warn');
  }

  async function commit(write: () => Promise<unknown>, deleted?: BackupEffect) {
    if (busy) {
      toast(t('toast.busy'), 'warn');
      return;
    }
    busy = true;
    deps.render();
    let succeeded = false;
    try {
      await write();
      succeeded = true;
    } catch (error) {
      const { backupId } = error instanceof MarketApiError ? asRecord(error.detail) : {};
      if (typeof backupId === 'string' && backupId) {
        toast(errorText(error), 'error', t('toast.backupSafety', { id: backupId }), {
          label: t('tab.backups'),
          run: () => deps.openRecovery(backupId),
        });
      } else toastError(error);
    } finally {
      deps.clearSelection();
      if (succeeded && deleted) local.forgetBackup(deleted.pluginId, deleted.backupId);
      else local.backups.invalidate();
      if (!deleted) local.installed.invalidate();
      const reads = [local.backups.load(true)];
      if (!deleted) reads.push(local.installed.load(true));
      busy = false;
      deps.render();
      await Promise.all(reads);
      if (succeeded && (local.backups.state.error || (!deleted && local.installed.state.error))) {
        toast(bilingual('Operation completed, but the list could not be refreshed.', '操作已完成，列表刷新失败。'), 'warn');
      }
    }
  }

  function matchesPreview(input: PreviewInput) {
    const snapshot = local.installed.state;
    if (snapshot.phase !== 'ready' || input.sourceRevision !== deps.sourceRevision()) return false;
    const item = snapshot.data.items.find(entry => entry.pluginId === input.pluginId);
    if (input.intent === 'install') return !item;
    return Boolean(item && canUninstall(item, snapshot) && item.targetRevision === input.targetRevision);
  }

  function confirmPreview(input: PreviewInput, item: CatalogItem, preview: InstallPreview, current: ActivePreview) {
    const snapshot = local.installed.state.data;
    if (!snapshot) return;
    const title = titleOf(item);
    const raw = preview.permissionsDeclaration;
    const permissionText = Object.keys(raw).length ? JSON.stringify(raw)
      : preview.permissionsKnown ? permissionList(preview.permissions).join(', ') || t('card.zeroPermissions')
      : unknownPermissionsLabel();
    const different = item.version !== preview.version || item.minHostVersion !== preview.minHostVersion
      || !item.permissionsKnown || permissionList(item.permissions).sort().join() !== permissionList(preview.permissions).sort().join();
    const notice = different
      ? `${bilingual('The staged package differs from the catalog or contains previously unverified fields. Review the values above.', '暂存包与社区目录不同，或包含此前未核实的字段，请核对以上内容。')} ${t('confirm.backupNote')}`
      : t('confirm.backupNote');
    current.modal = confirmAction({
      title: t(`confirm.${preview.intent}.title`, { name: title, version: preview.version }),
      sub: t(`confirm.${preview.intent}.sub`, { name: title, version: preview.version, from: preview.installedVersion ?? '' }),
      rows: [
        { label: t('confirm.pluginId'), value: preview.pluginId, mono: true },
        preview.installedVersion ? { label: t('drawer.meta.installedVersion'), value: versionText(preview.installedVersion), mono: true } : null,
        { label: t('confirm.version'), value: versionText(preview.version), mono: true },
        { label: t('confirm.targetPath'), value: targetPath(snapshot.context, preview.pluginId), mono: true },
        { label: t('confirm.permissions'), value: permissionText },
        preview.unknownPermissions.length ? { label: unknownPermissionsLabel(), value: preview.unknownPermissions.join(', ') } : null,
        { label: t('confirm.commit'), value: preview.sourceCommit, mono: true },
        { label: t('confirm.minHost'), value: preview.minHostVersion ? `>=${preview.minHostVersion}` : null, mono: true },
      ],
      notice,
      confirmLabel: t(`confirm.${preview.intent}Ok`),
      onClose: () => { if (activePreview === current) activePreview = null; },
      onConfirm: () => {
        if (activePreview !== current || !matchesPreview(input)) return conflict();
        void commit(async () => {
          const result = await api.install({ pluginId: preview.pluginId, previewToken: preview.previewToken });
          deps.onMutation(result);
          toast(t('toast.installed', { name: title, version: result.version ?? preview.version }), 'success');
        });
      },
    });
  }

  async function preview(input: PreviewInput, item: CatalogItem) {
    cancelPreview();
    if (!matchesPreview(input)) return conflict();
    const abort = new AbortController();
    const current: ActivePreview = { abort, modal: null };
    activePreview = current;
    let completed = false;
    const progress = openModal({
      title: t('btn.working'),
      bodyNodes: [h('p', { class: 'inline-row' }, icon('refresh', 14),
        bilingual('Preparing the package for review…', '正在准备待核对的安装包…'))],
      onClose: () => { if (!completed && activePreview === current) cancelPreview(); },
    });
    current.modal = progress;
    try {
      const snapshot = await deps.requestPreview(input, abort.signal);
      if (activePreview !== current) return;
      completed = true;
      progress.close();
      if (!matchesPreview(input) || !snapshot.permissionsValid) {
        cancelPreview();
        conflict();
        return;
      }
      confirmPreview(input, item, snapshot, current);
    } catch (error) {
      if (activePreview !== current) return;
      cancelPreview();
      toastError(error);
      if (error instanceof Error && 'status' in error && error.status === 409) {
        void local.installed.load(true);
        if ('code' in error && (error.code === 'SOURCE_CHANGED' || error.code === 'STALE_CATALOG')) deps.onSourceConflict();
      }
    }
  }

  function uninstall(item: InstalledPlugin) {
    const snapshot = local.installed.state;
    const revision = item.targetRevision;
    if (!revision || !canUninstall(item, snapshot) || !snapshot.data) return conflict();
    const { context } = snapshot.data;
    const name = titleOf(item);
    confirmAction({
      title: t('confirm.uninstall.title', { name }),
      sub: t('confirm.uninstall.sub', { name }),
      rows: [
        { label: t('confirm.pluginId'), value: item.pluginId, mono: true },
        { label: t('confirm.version'), value: versionText(item.version), mono: true },
        { label: t('confirm.targetPath'), value: targetPath(context, item.pluginId), mono: true },
      ],
      notice: t('confirm.backupNote'),
      danger: true,
      confirmLabel: t('confirm.uninstallOk'),
      onConfirm: () => {
        const fresh = local.installed.state;
        // The server checks the same revision again while holding the write lock.
        const target = fresh.data?.items.find(entry => entry.pluginId === item.pluginId);
        if (!target || target.targetRevision !== revision || !canUninstall(target, fresh)) return conflict();
        void commit(async () => {
          const result = await api.uninstall({ pluginId: item.pluginId, targetRevision: revision });
          deps.onMutation(result);
          toast(t('toast.uninstalled', { name }), 'success');
          if (result.backupId) toast(t('toast.backupSafety', { id: result.backupId }));
        });
      },
    });
  }

  function backupAction(backup: Backup, mode: 'rollback' | 'delete') {
    const snapshot = local.backups.state;
    const deleting = mode === 'delete';
    const canChange = deleting ? canDeleteBackup : canRestoreBackup;
    if (snapshot.phase !== 'ready' || !canChange(backup, snapshot.data.context)) return conflict();
    const name = backup.displayName || backup.pluginId;
    const version = backup.version ?? '?';
    const key = deleting ? 'deleteBackup' : 'rollback';
    confirmAction({
      title: t(`confirm.${key}.title`, { name, version }),
      sub: t(`confirm.${key}.sub`, { name, version, backupId: backup.backupId }),
      rows: [
        { label: t('confirm.pluginId'), value: backup.pluginId, mono: true },
        deleting ? null : { label: t('confirm.version'), value: versionText(backup.version), mono: true },
        { label: t('confirm.backupId'), value: backup.backupId, mono: true },
        deleting ? { label: t('backups.col.created'), value: formatDateTime(backup.createdAt) }
          : { label: t('confirm.targetPath'), value: targetPath(snapshot.data.context, backup.pluginId), mono: true },
      ],
      notice: deleting ? undefined : t('confirm.backupNote'),
      danger: deleting,
      confirmLabel: t(deleting ? 'confirm.deleteOk' : 'confirm.rollbackOk'),
      onConfirm: () => {
        const fresh = local.backups.state;
        const target = fresh.data?.backups.find(entry => entry.pluginId === backup.pluginId && entry.backupId === backup.backupId);
        if (fresh.phase !== 'ready' || !target || !canChange(target, fresh.data.context)
          || (deleting ? target.path !== backup.path
            : !backup.targetRevision || target.targetRevision !== backup.targetRevision)) return conflict();
        const revision = backup.targetRevision;
        void commit(async () => {
          if (deleting) {
            await api.deleteBackup(backup.pluginId, backup.backupId);
            toast(t('toast.backupDeleted'), 'success');
          } else if (revision) {
            const result = await api.rollback({ pluginId: backup.pluginId, backupId: backup.backupId, targetRevision: revision });
            deps.onMutation(result);
            toast(t('toast.rolledBack', { name, version: result.restoredVersion ?? version }), 'success');
          }
        }, deleting ? backup : undefined);
      },
    });
  }

  return { get busy() { return busy; }, preview, uninstall, backupAction, cancelPreview };
}
