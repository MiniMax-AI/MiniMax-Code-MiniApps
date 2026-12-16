import { createTranslator } from './i18n.js';
import { asRecord, byId, h, icon } from './dom.js';

export const i18n = createTranslator('en');
export const t = (key: string, params?: Record<string, string | number>) => i18n.t(key, params);
export const bilingual = (en: string, zh: string) => document.documentElement.lang === 'zh-Hans' ? zh : en;

export function formatDateTime(value: string | null | undefined) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(bilingual('en-US', 'zh-CN'), {
    year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(date);
}

export function errorText(error: unknown) {
  const { code } = asRecord(error);
  const raw = typeof code === 'string' ? code.toUpperCase() : '';
  if (raw && i18n.has(`error.${raw}`)) return t(`error.${raw}`);
  if (raw.startsWith('HTTP_')) return t('error.http', { status: raw.slice(5) });
  if (raw) return `${t('error.UNKNOWN')} (${raw})`;
  return t('error.UNKNOWN');
}

export function errorDetail(error: unknown) {
  const { message } = asRecord(error);
  return typeof message === 'string' && message !== errorText(error) ? message.trim() : '';
}

const TOAST_ICONS = { success: 'check', error: 'alert', warn: 'alert', info: 'info' };

export function toast(message: string, tone: keyof typeof TOAST_ICONS = 'info', detail = '',
  action?: { label: string; run(): void }) {
  const node = h('div', { class: `toast is-${tone}`, role: 'status' },
    icon(TOAST_ICONS[tone], 15),
    h('div', { class: 'toast-msg' },
      h('span', { text: message }),
      detail ? h('span', { class: 'toast-detail', text: detail }) : null,
      action ? h('button', { class: 'link-btn', type: 'button', onclick: action.run }, action.label) : null,
    ),
  );
  byId('toast-root').appendChild(node);
  const remove = () => {
    node.classList.add('is-leaving');
    window.setTimeout(() => node.remove(), 200);
  };
  if (!action) window.setTimeout(remove, tone === 'error' ? 6200 : 3600);
  node.addEventListener('click', remove, { once: true });
}

export function toastError(error: unknown) {
  toast(errorText(error), 'error', errorDetail(error));
}
