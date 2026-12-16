import { createIcons, h, icon } from './dom.js';
import { noticeNode } from './dialogs.js';
import { canDeleteBackup, canRestoreBackup, versionText } from './model.js';
import { restriction, titleOf } from './presentation.js';
import type { Backup, BackupsSnapshot, InstalledPlugin, ResourceState } from './types.js';
import { bilingual, errorText, formatDateTime, t } from './ui.js';

const { iconBox } = createIcons();
const REASON_KEYS: Record<string, string> = Object.fromEntries(
  ['update', 'uninstall', 'rollback', 'reinstall', 'install', 'manual'].map(reason => [reason, `backups.reason.${reason}`]),
);

function backupReasonLabel(reason: string) {
  const key = REASON_KEYS[reason.toLowerCase()];
  return key ? t(key) : reason ? String(reason) : t('backups.reason.unknown');
}

export function renderBackups(root: HTMLElement, state: ResourceState<BackupsSnapshot>,
  installed: readonly InstalledPlugin[], busy: boolean, events: {
    retry: () => void; restore: (backup: Backup) => void; delete: (backup: Backup) => void;
  }) {
  const context = state.data?.context;
  const blocked = state.phase === 'ready' ? restriction(context) : bilingual('Refresh backup records to make changes', '刷新备份记录后可操作');
  const list = state.data?.backups ?? [];

  const header = h(
    'div',
    { class: 'backup-summary' },
    h('h2', { text: t('backups.title') }),
    h(
      'span',
      { class: 'chip' },
      context?.pluginsDir ? t(list.length === 1 ? 'backups.count' : 'backups.countPlural', { count: list.length }) : '—',
    ),
    h(
      'button',
      { class: 'btn btn-secondary btn-sm', type: 'button', onclick: events.retry },
      icon('refresh', 14),
      t('btn.refresh'),
    ),
    h('span', { class: 'spacer', style: { flex: '1' } }),
    h('span', { class: 'faint', text: blocked || t('backups.sub'), style: { fontSize: '11px' } }),
  );

  const container = h('div', { class: 'section' }, header);

  if (state.phase === 'ready' && !context?.pluginsDir) {
    container.appendChild(noticeNode(t('drawer.profileUnavailable'), 'warn'));
  }
  if (state.error) {
    container.appendChild(noticeNode(errorText(state.error), 'warn'));
  }
  if (state.phase === 'stale' && list.length) {
    container.appendChild(noticeNode(bilingual('Showing previous backup records', '正在显示上次读取的备份记录'), 'warn'));
  }
  if (state.phase === 'loading' && !list.length) {
    container.appendChild(
      h(
        'div',
        { class: 'backups-skeleton' },
        ...Array.from({ length: 4 }, () => h('div', { class: 'sk-line w-100', style: { height: '34px' } })),
      ),
    );
  } else if (!list.length && state.phase === 'ready' && context?.pluginsDir) {
    container.appendChild(
      h(
        'div',
        { class: 'empty' },
        h('div', { class: 'empty-icon' }, icon('database', 22)),
        h('div', { class: 'empty-title', text: t('backups.empty') }),
        h('p', { class: 'empty-body', text: t('backups.emptyBody') }),
      ),
    );
  } else if (list.length) {
    const table = h('div', { class: 'backup-list' });
    table.appendChild(
      h(
        'div',
        { class: 'backup-row is-head' },
        h('span', { text: t('backups.col.plugin') }),
        h('span', { text: t('backups.col.version') }),
        h('span', { class: 'backup-col-reason', text: t('backups.col.reason') }),
        h('span', { class: 'backup-col-created', text: t('backups.col.created') }),
        h('span', { class: 'backup-col-files', text: t('backups.col.files') }),
        h('span', { text: t('backups.col.actions'), style: { textAlign: 'right' } }),
      ),
    );

    for (const backup of list) {
      const item = installed.find(local => local.pluginId === backup.pluginId);
      const title = backup.displayName || (item ? titleOf(item) : backup.pluginId);
      const ready = !busy && state.phase === 'ready';
      const owner = backup.managed ? '' : bilingual('Backup ownership unverified', '备份归属未核实');
      const restoreReason = owner || blocked;
      const deleteReason = owner || (backup.protected
        ? bilingual('Recovery backup. Restore it to recover this MiniApp.', '恢复用备份，可用于恢复此轻应用。')
        : '');

      table.appendChild(
        h(
          'div',
          { class: 'backup-row', dataset: { backupId: backup.backupId }, tabindex: -1 },
          h(
            'div',
            { class: 'backup-main' },
            iconBox(backup.pluginId, title, 'backup-icon'),
            h(
              'div',
              { class: 'backup-titles' },
              h('span', { class: 'backup-title', text: title || backup.pluginId }),
              h('span', { class: 'backup-id', text: backup.pluginId }),
              owner || backup.protected ? h('span', { class: 'field-hint', text: deleteReason }) : null,
            ),
          ),
          h('span', { class: 'backup-cell mono', text: versionText(backup.version) }),
          h('span', { class: 'backup-cell backup-col-reason', text: backupReasonLabel(backup.reason) }),
          h('span', { class: 'backup-cell backup-col-created', text: formatDateTime(backup.createdAt) }),
          h('span', {
            class: 'backup-cell backup-col-files',
            text: Number.isFinite(Number(backup.fileCount)) ? String(backup.fileCount) : '—',
          }),
          h(
            'div',
            { class: 'backup-actions' },
            h(
              'button',
              {
                class: 'btn btn-secondary btn-sm',
                type: 'button',
                disabled: !ready || !canRestoreBackup(backup, context),
                title: restoreReason,
                onclick: () => events.restore(backup),
              },
              icon('rotate', 13),
              t('action.restore'),
            ),
            h(
              'button',
              {
                class: 'btn btn-ghost btn-sm',
                type: 'button',
                'aria-label': t('action.delete'),
                disabled: !ready || !canDeleteBackup(backup, context),
                title: deleteReason,
                onclick: () => events.delete(backup),
              },
              icon('trash', 13),
            ),
          ),
        ),
      );
    }
    container.appendChild(table);
  }

  root.replaceChildren(container);
}
