import { byId, h, icon } from './dom.js';
import { t } from './ui.js';

type ModalOptions = {
  title: string;
  sub?: string;
  wide?: boolean;
  bodyNodes?: Node[];
  footerNodes?: Node[];
  onClose?: () => void;
};

export type Modal = { layer: HTMLElement; modal: HTMLElement; close(): void };
export type Row = { label: string; value?: string | number | null; mono?: boolean };
const modalStack: Modal[] = [];

export function closeTopModal() {
  const top = modalStack.at(-1);
  top?.close();
  return Boolean(top);
}

export function openModal(options: ModalOptions): Modal {
  const root = byId('modal-root');
  const previous = document.activeElement;
  const layer = h('div', { class: 'modal-layer' });
  const close = () => {
    if (!layer.parentNode) return;
    layer.remove();
    const stackIndex = modalStack.indexOf(entry);
    if (stackIndex >= 0) modalStack.splice(stackIndex, 1);
    root.hidden = modalStack.length === 0;
    if (stackIndex === modalStack.length && previous instanceof HTMLElement && previous.isConnected) previous.focus();
    options.onClose?.();
  };
  const modal = h('div', {
    class: `modal${options.wide ? ' is-wide' : ''}`, role: 'dialog', 'aria-modal': 'true',
    'aria-label': options.title,
  },
  h('div', { class: 'modal-head' },
    h('div', { class: 'modal-head-text' },
      h('h2', { class: 'modal-title', text: options.title }),
      options.sub ? h('p', { class: 'modal-sub', text: options.sub }) : null,
    ),
    h('button', { class: 'modal-close', type: 'button', 'aria-label': t('btn.close'), onclick: close }, icon('close', 14)),
  ),
  h('div', { class: 'modal-body' }, ...(options.bodyNodes ?? [])),
  options.footerNodes?.length ? h('div', { class: 'modal-foot' }, ...options.footerNodes) : null,
  );
  const entry = { layer, modal, close };
  layer.addEventListener('mousedown', (event) => { if (event.target === layer) close(); });
  layer.appendChild(modal);
  root.appendChild(layer);
  root.hidden = false;
  modalStack.push(entry);
  (modal.querySelector<HTMLElement>('.modal-foot .btn') ?? modal.querySelector<HTMLElement>('.modal-close'))?.focus();
  return entry;
}

export function kvList(rows: readonly (Row | null)[]) {
  return h('div', { class: 'kv-list' }, rows.map((row) => row && h('div', { class: 'kv' },
    h('span', { class: 'kv-key', text: row.label }),
    h('span', { class: `kv-val${row.mono ? ' is-mono' : ''}`, text: row.value == null || row.value === '' ? '—' : row.value }),
  )));
}

export function noticeNode(text: string, tone?: 'warn' | 'danger') {
  return h('div', { class: `notice${tone ? ` is-${tone}` : ''}` }, icon('info', 14), h('span', { text }));
}

export function confirmAction(config: Omit<ModalOptions, 'bodyNodes' | 'footerNodes'> & {
  rows?: readonly (Row | null)[];
  notice?: string;
  danger?: boolean;
  confirmLabel: string;
  onConfirm(): void;
}) {
  const cancel = h('button', { class: 'btn btn-secondary', type: 'button', onclick: () => modal.close() }, t('btn.cancel'));
  const confirm = h('button', {
    class: `btn ${config.danger ? 'btn-danger' : 'btn-primary'}`, type: 'button',
    onclick: () => {
      config.onConfirm();
      modal.close();
    },
  }, config.confirmLabel);
  const bodyNodes: Node[] = [];
  if (config.rows?.length) bodyNodes.push(kvList(config.rows));
  if (config.notice) bodyNodes.push(noticeNode(config.notice));
  const modal = openModal({ ...config, bodyNodes, footerNodes: [h('span', { class: 'spacer' }), cancel, confirm] });
  return modal;
}
