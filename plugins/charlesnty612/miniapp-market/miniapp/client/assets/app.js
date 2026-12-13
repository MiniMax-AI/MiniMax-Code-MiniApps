/**
 * MiniApp Market — client application.
 *
 * Plain ES module: no framework, no CDN, no build step.
 * Host integration is limited to the permission-free surface of `window.miniapp`
 * (UI preferences, navigation to the Plugins page, optional pop-out window).
 * Everything else comes from this MiniApp's own HTTP API.
 */

import { createTranslator, normalizeLanguage } from './i18n.js';
import {
  hasPermissions,
  highestRisk,
  permissionEntries,
  permissionInfo,
  permissionList,
} from './permissions.js';

const hostApi = window.miniapp;

const SVG_NS = 'http://www.w3.org/2000/svg';
const VIEW_KEY = 'miniappMarket.view.v1';
const PREFS_KEY = 'miniappMarket.prefs.v1';

const TABS = ['discover', 'installed', 'updates', 'backups'];

const CATEGORY_FILTERS = [
  { id: 'all', labelKey: 'filter.category.all' },
  { id: 'office', labelKey: 'category.office' },
  { id: 'studio', labelKey: 'category.studio' },
  { id: 'design-sites', labelKey: 'category.design-sites' },
  { id: 'code', labelKey: 'category.code' },
  { id: 'business', labelKey: 'category.business' },
  { id: 'sales', labelKey: 'category.sales' },
  { id: 'productivity', labelKey: 'category.productivity' },
  { id: 'science-healthcare', labelKey: 'category.science-healthcare' },
  { id: 'education', labelKey: 'category.education' },
  { id: 'other', labelKey: 'category.other' },
];

const PERM_FILTERS = [
  { id: 'all', labelKey: 'filter.perm.all' },
  { id: 'zero', labelKey: 'filter.perm.zero' },
  { id: 'has', labelKey: 'filter.perm.has' },
];

const CAPABILITY_KEYS = ['skills', 'mcpServers', 'agents', 'hooks', 'hostBindings', 'apps'];

const SOURCE_KEYS = {
  custom: 'settings.sourceCustom',
  pluginRoot: 'settings.sourcePluginRoot',
  dataDirAncestor: 'settings.sourceDataDirAncestor',
  default: 'settings.sourceDefault',
};

const REASON_KEYS = {
  update: 'backups.reason.update',
  uninstall: 'backups.reason.uninstall',
  rollback: 'backups.reason.rollback',
  reinstall: 'backups.reason.reinstall',
  install: 'backups.reason.install',
  manual: 'backups.reason.manual',
};

/* ------------------------------------------------------------------ *
 * Translator
 * ------------------------------------------------------------------ */

const i18n = createTranslator('en');

function t(key, params) {
  return i18n.t(key, params);
}

/* ------------------------------------------------------------------ *
 * Tiny DOM helpers (text only — never innerHTML with remote data)
 * ------------------------------------------------------------------ */

function h(tag, props, ...children) {
  const node = document.createElement(tag);
  const settings = props || {};
  for (const key of Object.keys(settings)) {
    const value = settings[key];
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = String(value);
    else if (key === 'dataset') {
      for (const dataKey of Object.keys(value)) node.dataset[dataKey] = String(value[dataKey]);
    } else if (key === 'style' && typeof value === 'object') {
      for (const styleKey of Object.keys(value)) node.style[styleKey] = value[styleKey];
    } else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else {
      node.setAttribute(key, value === true ? '' : String(value));
    }
  }
  append(node, children);
  return node;
}

function append(node, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) {
      append(node, child);
      continue;
    }
    if (typeof child === 'string' || typeof child === 'number') {
      node.appendChild(document.createTextNode(String(child)));
      continue;
    }
    node.appendChild(child);
  }
}

function icon(name, size) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('width', String(size || 16));
  svg.setAttribute('height', String(size || 16));
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.appendChild(use);
  return svg;
}

function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

/* ------------------------------------------------------------------ *
 * State
 * ------------------------------------------------------------------ */

const state = {
  lang: 'en',
  theme: 'dark',
  tab: 'discover',
  query: '',
  category: 'all',
  perm: 'all',
  bootstrap: null,
  catalog: null,
  items: [],
  localOnly: [],
  loading: false,
  loadError: null,
  selected: null,
  detail: null,
  detailLoading: false,
  detailError: null,
  readmeLang: null,
  backups: null,
  backupsLoading: false,
  backupsError: null,
  pendingRestart: false,
  pendingActions: [],
  bannerDismissed: false,
  busy: false,
};

const prefs = {
  themeManual: false,
  langManual: false,
};

const dom = {};

/* ------------------------------------------------------------------ *
 * Formatting helpers
 * ------------------------------------------------------------------ */

function localeTag() {
  return state.lang === 'zh-Hans' ? 'zh-CN' : 'en-US';
}

function formatTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value || '—');
  try {
    return new Intl.DateTimeFormat(localeTag(), {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
  } catch {
    return date.toISOString().slice(11, 16);
  }
}

function formatDateTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value || '—');
  try {
    return new Intl.DateTimeFormat(localeTag(), {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

function categorySlug(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-and-/g, '-')
    .replace(/^-+|-+$/g, '');
}

function knownCategorySlug(value) {
  const slug = categorySlug(value);
  const known = CATEGORY_FILTERS.some((entry) => entry.id === slug);
  return known ? slug : 'other';
}

function categoryLabel(value) {
  if (!value) return '';
  const slug = knownCategorySlug(value);
  const entry = CATEGORY_FILTERS.find((item) => item.id === slug);
  return entry ? t(entry.labelKey) : String(value);
}

function plainCredit(text) {
  const raw = String(text || '').trim();
  if (!raw) return '';
  const link = /\[([^\]]+)\]\(([^)]+)\)/.exec(raw);
  return (link ? link[1] : raw).replace(/[*_`]/g, '').trim();
}

function initialsFor(title, id) {
  const source = String(title || id || '?').trim();
  if (!source) return '?';
  if (/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(source)) return source.slice(0, 2);
  const words = source
    .replace(/[^A-Za-z0-9 ]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  return (words[0] || '?').slice(0, 2).toUpperCase();
}

function hueFor(seed) {
  const text = String(seed || '');
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) {
    hash = (hash * 31 + text.charCodeAt(i)) % 360;
  }
  return hash;
}

function monogramNode(title, id) {
  const hue = hueFor(id || title);
  const node = h('span', { class: 'monogram', text: initialsFor(title, id), 'aria-hidden': 'true' });
  node.style.background = `linear-gradient(135deg, hsl(${hue} 58% 52%), hsl(${(hue + 38) % 360} 62% 38%))`;
  return node;
}

function iconBox(id, title, className) {
  const box = h('div', { class: className || 'card-icon' });
  const src = `/api/plugin/${encodeURIComponent(id)}/icon`;
  const img = h('img', { src, alt: '', loading: 'lazy', decoding: 'async' });
  img.addEventListener('error', () => {
    img.remove();
    box.appendChild(monogramNode(title, id));
  });
  img.addEventListener('load', () => {
    if (img.naturalWidth === 0 && img.parentNode) {
      img.remove();
      box.appendChild(monogramNode(title, id));
    }
  });
  box.appendChild(img);
  return box;
}

/* ------------------------------------------------------------------ *
 * Item helpers
 * ------------------------------------------------------------------ */

function titleOf(item) {
  if (!item) return '';
  if (state.lang === 'zh-Hans') {
    return item.zhTitle || item.displayName || item.enTitle || item.pluginId || '';
  }
  return item.enTitle || item.displayName || item.zhTitle || item.pluginId || '';
}

function descOf(item) {
  if (!item) return '';
  if (state.lang === 'zh-Hans') return item.zhDescription || item.enDescription || '';
  return item.enDescription || item.zhDescription || '';
}

function creditOf(item) {
  if (!item) return '';
  const raw =
    state.lang === 'zh-Hans'
      ? item.zhCredit || item.enCredit || ''
      : item.enCredit || item.zhCredit || '';
  return plainCredit(raw) || item.author || '';
}

function findItem(pluginId) {
  if (!pluginId) return null;
  const direct = state.items.find((item) => item.pluginId === pluginId);
  if (direct) return direct;
  const local = localOnlyItems().find((item) => item.pluginId === pluginId);
  return local || null;
}

function capabilityCounts(caps) {
  const out = [];
  if (!caps || typeof caps !== 'object') return out;
  for (const key of CAPABILITY_KEYS) {
    const value = caps[key];
    let count = 0;
    if (Array.isArray(value)) count = value.length;
    else if (typeof value === 'number') count = value;
    else if (typeof value === 'string') count = value.trim() ? 1 : 0;
    else if (value && typeof value === 'object') count = Object.keys(value).length;
    if (count > 0) out.push({ key, count });
  }
  return out;
}

function statusOf(item) {
  return item?.status || 'not_installed';
}

function versionLabel(item) {
  if (!item) return '';
  if (statusOf(item) === 'update_available' && item.installedVersion) {
    return { text: `v${item.installedVersion} → v${item.version}`, update: true };
  }
  const version = item.installedVersion || item.version;
  return { text: version ? `v${version}` : '', update: false };
}

function matchesQuery(item, query) {
  if (!query) return true;
  const haystack = [
    item.pluginId,
    item.displayName,
    item.zhTitle,
    item.enTitle,
    item.zhDescription,
    item.enDescription,
    item.author,
    item.category,
  ]
    .filter(Boolean)
    .join('\n')
    .toLowerCase();
  return haystack.includes(query);
}

/* ------------------------------------------------------------------ *
 * Persistence
 * ------------------------------------------------------------------ */

function readStore(key) {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeStore(key, value) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage may be unavailable; the view still works without it */
  }
}

function loadView() {
  const saved = readStore(VIEW_KEY);
  if (!saved || typeof saved !== 'object') return;
  if (TABS.includes(saved.tab)) state.tab = saved.tab;
  if (typeof saved.query === 'string') state.query = saved.query;
  if (CATEGORY_FILTERS.some((entry) => entry.id === saved.category)) state.category = saved.category;
  if (PERM_FILTERS.some((entry) => entry.id === saved.perm)) state.perm = saved.perm;
}

function loadPrefs() {
  const saved = readStore(PREFS_KEY);
  if (saved && typeof saved === 'object') {
    if (saved.theme === 'light' || saved.theme === 'dark') {
      state.theme = saved.theme;
      prefs.themeManual = Boolean(saved.themeManual);
    }
    if (saved.lang === 'en' || saved.lang === 'zh-Hans') {
      state.lang = saved.lang;
      prefs.langManual = Boolean(saved.langManual);
    }
  } else if (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) {
    state.theme = 'light';
  }
}

function saveView() {
  writeStore(VIEW_KEY, {
    tab: state.tab,
    query: state.query,
    category: state.category,
    perm: state.perm,
  });
}

function savePrefs() {
  writeStore(PREFS_KEY, {
    theme: state.theme,
    lang: state.lang,
    themeManual: prefs.themeManual,
    langManual: prefs.langManual,
  });
}

/* ------------------------------------------------------------------ *
 * HTTP
 * ------------------------------------------------------------------ */

function apiError(code, message, status) {
  const error = new Error(message || code || 'request failed');
  error.code = code || 'UNKNOWN';
  error.status = status || 0;
  return error;
}

function extractCode(payload) {
  if (!payload || typeof payload !== 'object') return '';
  if (typeof payload.code === 'string') return payload.code;
  if (payload.error && typeof payload.error === 'object' && typeof payload.error.code === 'string') {
    return payload.error.code;
  }
  if (typeof payload.errorCode === 'string') return payload.errorCode;
  if (typeof payload.error === 'string' && /^[A-Z0-9_]{3,}$/.test(payload.error)) return payload.error;
  return '';
}

function extractMessage(payload) {
  if (!payload || typeof payload !== 'object') return '';
  if (typeof payload.message === 'string') return payload.message;
  if (payload.error && typeof payload.error === 'object' && typeof payload.error.message === 'string') {
    return payload.error.message;
  }
  if (typeof payload.error === 'string') return payload.error;
  return '';
}

async function requestJson(path, options) {
  const init = Object.assign({ method: 'GET', cache: 'no-store' }, options || {});
  if (init.body !== undefined && init.body !== null && !init.headers) {
    init.headers = { 'content-type': 'application/json' };
  }
  let response;
  try {
    response = await fetch(path, init);
  } catch (error) {
    throw apiError('NETWORK', error?.message || '');
  }
  const raw = await response.text().catch(() => '');
  let payload = null;
  if (raw) {
    try {
      payload = JSON.parse(raw);
    } catch {
      payload = null;
    }
  }
  if (!response.ok) {
    const code = extractCode(payload) || `HTTP_${response.status}`;
    throw apiError(code, extractMessage(payload) || response.statusText, response.status);
  }
  return payload === null ? {} : payload;
}

function errorText(error) {
  const raw = String(error?.code || '').toUpperCase();
  if (raw && i18n.has(`error.${raw}`)) return t(`error.${raw}`);
  if (raw.startsWith('HTTP_')) return t('error.http', { status: raw.slice(5) });
  if (raw) return `${t('error.UNKNOWN')} (${raw})`;
  return t('error.UNKNOWN');
}

function errorDetail(error) {
  const message = String(error?.message || '').trim();
  const fallback = errorText(error);
  if (!message || message === fallback) return '';
  return message;
}

/* ------------------------------------------------------------------ *
 * Toasts
 * ------------------------------------------------------------------ */

const TOAST_ICONS = { success: 'check', error: 'alert', warn: 'alert', info: 'info' };

function toast(message, tone, detail) {
  const kind = tone || 'info';
  const node = h(
    'div',
    { class: `toast is-${kind}`, role: 'status' },
    icon(TOAST_ICONS[kind] || 'info', 15),
    h(
      'div',
      { class: 'toast-msg' },
      h('span', { text: message }),
      detail ? h('span', { class: 'toast-detail', text: detail }) : null,
    ),
  );
  dom.toastRoot.appendChild(node);
  const remove = () => {
    node.classList.add('is-leaving');
    window.setTimeout(() => node.remove(), 200);
  };
  window.setTimeout(remove, kind === 'error' ? 6200 : 3600);
  node.addEventListener('click', remove);
}

function toastError(error) {
  toast(errorText(error), 'error', errorDetail(error));
}

/* ------------------------------------------------------------------ *
 * Theme & language
 * ------------------------------------------------------------------ */

function renderThemeButton() {
  if (!dom.themeBtn) return;
  const goingTo = state.theme === 'dark' ? 'light' : 'dark';
  clear(dom.themeBtn);
  dom.themeBtn.appendChild(icon(state.theme === 'dark' ? 'sun' : 'moon', 14));
  dom.themeBtn.setAttribute('title', t('btn.themeTitle'));
  dom.themeBtn.setAttribute('aria-label', t('btn.theme'));
  dom.themeBtn.dataset.nextTheme = goingTo;
}

function setTheme(theme, manual) {
  const next = theme === 'light' ? 'light' : 'dark';
  state.theme = next;
  document.documentElement.dataset.theme = next;
  if (manual) {
    prefs.themeManual = true;
    savePrefs();
  }
  renderThemeButton();
}

function renderLangButton() {
  if (!dom.langBtn) return;
  dom.langBtn.textContent = state.lang === 'zh-Hans' ? 'EN' : '中';
  dom.langBtn.setAttribute('title', t('btn.languageTitle'));
  dom.langBtn.setAttribute('aria-label', t('btn.language'));
}

function setLanguage(language, manual) {
  const next = normalizeLanguage(language);
  const changed = next !== state.lang;
  state.lang = next;
  i18n.setLanguage(next);
  document.documentElement.lang = next;
  if (manual) {
    prefs.langManual = true;
    savePrefs();
  }
  if (changed || manual) renderAll();
}

function applyStaticTranslations() {
  document.title = t('app.title');
  document.querySelectorAll('[data-i18n]').forEach((node) => {
    node.textContent = t(node.getAttribute('data-i18n'));
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((node) => {
    node.setAttribute('placeholder', t(node.getAttribute('data-i18n-placeholder')));
  });
  document.querySelectorAll('[data-i18n-title]').forEach((node) => {
    node.setAttribute('title', t(node.getAttribute('data-i18n-title')));
  });
  document.querySelectorAll('[data-i18n-aria-label]').forEach((node) => {
    node.setAttribute('aria-label', t(node.getAttribute('data-i18n-aria-label')));
  });
}

/* ------------------------------------------------------------------ *
 * Host bridge (permission-free surface only)
 * ------------------------------------------------------------------ */

function applyHostUI(hostState) {
  if (!hostState || typeof hostState !== 'object') return;
  if (!prefs.themeManual && (hostState.theme === 'light' || hostState.theme === 'dark')) {
    setTheme(hostState.theme, false);
  }
  if (!prefs.langManual && hostState.language) {
    setLanguage(normalizeLanguage(hostState.language), false);
  }
}

function applyWindowState(windowState) {
  if (!dom.popout || !windowState) return;
  const popped = windowState.mode === 'window';
  dom.popout.dataset.mode = popped ? 'window' : 'inline';
  dom.popout.setAttribute('title', popped ? t('btn.popoutBack') : t('btn.popoutTitle'));
  dom.popout.setAttribute('aria-pressed', popped ? 'true' : 'false');
}

function initHostBridge() {
  const ui = hostApi?.host?.ui;
  if (ui?.getState) {
    ui.getState()
      .then(applyHostUI)
      .catch(() => {});
  }
  if (ui?.subscribe) {
    try {
      ui.subscribe(applyHostUI, { onError: () => {} });
    } catch {
      /* older hosts may lack the options argument */
    }
  }

  const windowHandle = hostApi?.window;
  if (windowHandle?.update && dom.popout) {
    dom.popout.hidden = false;
    try {
      windowHandle.onDidChangeState?.(applyWindowState);
    } catch {
      /* state pushes are optional */
    }
    if (windowHandle.getState) {
      windowHandle.getState()
        .then(applyWindowState)
        .catch(() => {});
    }
  }
}

async function togglePopout() {
  const windowHandle = hostApi?.window;
  if (!windowHandle?.update) return;
  try {
    let mode = 'window';
    if (windowHandle.getState) {
      const current = await windowHandle.getState();
      mode = current?.mode === 'window' ? 'inline' : 'window';
    }
    const next = await windowHandle.update({ mode });
    applyWindowState(next);
  } catch (error) {
    toastError(error);
  }
}

async function openPluginsPage() {
  const navigation = hostApi?.host?.navigation;
  if (!navigation?.open) {
    toast(t('banner.noHostNav'), 'info');
    return;
  }
  try {
    await navigation.open({ id: 'miniapps' });
  } catch (error) {
    const code = typeof error?.code === 'string' ? error.code : '';
    if (code === 'UNSUPPORTED_TARGET' || code === 'TARGET_UNAVAILABLE' || code === 'INVALID_ARGUMENTS') {
      toast(t('banner.noHostNav'), 'info');
      return;
    }
    toast(t('banner.openFailed'), 'error', errorDetail(error));
  }
}

/* ------------------------------------------------------------------ *
 * Bootstrap & catalog
 * ------------------------------------------------------------------ */

function applyBootstrap(data) {
  if (!data || typeof data !== 'object') return;
  state.bootstrap = data;
  if (typeof data.restartRequired === 'boolean') state.pendingRestart = data.restartRequired;
  if (data.pendingActions !== undefined) state.pendingActions = data.pendingActions;
}

function applyMutation(result) {
  if (!result || typeof result !== 'object') return;
  if (typeof result.restartRequired === 'boolean') state.pendingRestart = result.restartRequired;
  if (result.pendingActions !== undefined) state.pendingActions = result.pendingActions;
  state.bannerDismissed = false;
  renderBanner();
}

async function loadBootstrap() {
  try {
    applyBootstrap(await requestJson('/api/bootstrap'));
  } catch {
    /* the market stays usable; the banner simply stays hidden */
  }
  renderBanner();
  renderStatusBar();
}

function setSyncButtonBusy(busy) {
  if (!dom.sync) return;
  dom.sync.disabled = busy;
  const iconNode = dom.sync.querySelector('.icon');
  if (iconNode) iconNode.classList.toggle('spinning', busy);
}

async function loadCatalog(refresh, { silent = false } = {}) {
  state.loading = true;
  state.loadError = null;
  setSyncButtonBusy(true);
  if (!state.items.length) renderSkeleton(true);
  renderStatusBar();
  try {
    const data = await requestJson(`/api/catalog?refresh=${refresh ? 1 : 0}`);
    state.catalog = data || null;
    state.items = Array.isArray(data?.items) ? data.items : [];
    state.localOnly = Array.isArray(data?.localOnlyPlugins) ? data.localOnlyPlugins : [];
    if (refresh && !silent && !data?.fromCache) toast(t('toast.synced'), 'success');
    if (data?.fromCache && data?.staleWarning) toast(t('toast.loadedFromCache'), 'warn');
    if (refresh && state.selected) {
      const selectedItem = findItem(state.selected);
      if (selectedItem && statusOf(selectedItem) !== 'local_only') {
        loadDetail(state.selected);
      }
    }
  } catch (error) {
    state.loadError = error;
    if (refresh && !silent) toastError(error);
  } finally {
    state.loading = false;
    setSyncButtonBusy(false);
    renderSkeleton(false);
    renderAll();
  }
}

function renderSkeleton(show) {
  if (!dom.skeleton) return;
  if (!show) {
    dom.skeleton.hidden = true;
    clear(dom.skeleton);
    return;
  }
  if (!dom.skeleton.childElementCount) {
    const cards = [];
    for (let i = 0; i < 6; i += 1) {
      cards.push(
        h(
          'div',
          { class: 'skeleton-card' },
          h(
            'div',
            { class: 'sk-row' },
            h('div', { class: 'sk-icon' }),
            h('div', { class: 'sk-row', style: { flexDirection: 'column', gap: '6px', flex: '1' } },
              h('div', { class: 'sk-line w-60' }),
              h('div', { class: 'sk-line w-40' }),
            ),
          ),
          h('div', { class: 'sk-line w-100' }),
          h('div', { class: 'sk-line w-85' }),
          h('div', { class: 'sk-line w-40' }),
        ),
      );
    }
    dom.skeleton.replaceChildren(...cards);
  }
  dom.skeleton.hidden = false;
}

/* ------------------------------------------------------------------ *
 * Chrome: tabs, filters, banner, status bar
 * ------------------------------------------------------------------ */

function itemsForTab(tab) {
  if (tab === 'updates') return state.items.filter((item) => statusOf(item) === 'update_available');
  if (tab === 'installed') {
    return state.items.filter((item) => {
      const status = statusOf(item);
      return status === 'installed' || status === 'self' || status === 'update_available';
    });
  }
  return state.items.slice();
}

function localOnlyItems() {
  const seen = new Set(state.items.map((item) => item.pluginId));
  const out = [];
  for (const raw of state.localOnly) {
    const entry = typeof raw === 'string' ? { pluginId: raw } : Object.assign({}, raw);
    const id = entry.pluginId || entry.id || '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(
      Object.assign({}, entry, {
        pluginId: id,
        status: 'local_only',
        local: true,
        displayName: entry.displayName || id.split(/[\\/]/).pop() || id,
      }),
    );
  }
  return out;
}

function visibleItems() {
  const query = state.query.trim().toLowerCase();
  let list = itemsForTab(state.tab);
  if (state.tab === 'installed') list = list.concat(localOnlyItems());
  if (query) list = list.filter((item) => matchesQuery(item, query));
  if (state.category !== 'all') {
    list = list.filter((item) => knownCategorySlug(item.category) === state.category);
  }
  if (state.perm === 'zero') list = list.filter((item) => !hasPermissions(item));
  if (state.perm === 'has') list = list.filter((item) => hasPermissions(item));
  return list;
}

function countTab(tab) {
  if (tab === 'backups') return Array.isArray(state.backups) ? state.backups.length : 0;
  if (tab === 'installed') return itemsForTab('installed').length + localOnlyItems().length;
  return itemsForTab(tab).length;
}

function renderCounts() {
  document.querySelectorAll('[data-count]').forEach((node) => {
    const tab = node.getAttribute('data-count');
    const count = countTab(tab);
    node.textContent = String(count);
    node.dataset.zero = count === 0 ? 'true' : 'false';
  });

  const stats = state.catalog?.stats;
  if (dom.tabsHint) {
    if (stats && Number.isFinite(Number(stats.total))) {
      dom.tabsHint.textContent = t('footer.stats', {
        total: stats.total ?? 0,
        installed: stats.installed ?? 0,
        updates: stats.updatesAvailable ?? 0,
      });
    } else {
      dom.tabsHint.textContent = '';
    }
  }
}

function renderTabs() {
  document.querySelectorAll('.tab').forEach((node) => {
    const isActive = node.getAttribute('data-tab') === state.tab;
    node.classList.toggle('is-active', isActive);
    node.setAttribute('aria-selected', isActive ? 'true' : 'false');
  });
  dom.catalogView.hidden = state.tab === 'backups';
  dom.backupsView.hidden = state.tab !== 'backups';
}

function pillNode(def, activeId, onSelect, count) {
  const isActive = def.id === activeId;
  const node = h(
    'button',
    {
      class: `pill${isActive ? ' is-active' : ''}`,
      type: 'button',
      'aria-pressed': isActive ? 'true' : 'false',
      onclick: () => onSelect(def.id),
    },
    h('span', { text: t(def.labelKey) }),
    typeof count === 'number' ? h('span', { class: 'pill-num', text: String(count) }) : null,
  );
  return node;
}

function renderFilterPills() {
  const base =
    state.tab === 'installed' ? [...itemsForTab(state.tab), ...localOnlyItems()] : itemsForTab(state.tab);
  const zeroCount = base.filter((item) => !hasPermissions(item)).length;
  const hasCount = base.length - zeroCount;

  dom.categoryPills.replaceChildren(
    ...CATEGORY_FILTERS.map((def) =>
      pillNode(def, state.category, (id) => {
        state.category = id;
        saveView();
        renderFilterPills();
        renderGrid();
      }),
    ),
  );

  dom.permPills.replaceChildren(
    ...PERM_FILTERS.map((def) =>
      pillNode(
        def,
        state.perm,
        (id) => {
          state.perm = id;
          saveView();
          renderFilterPills();
          renderGrid();
        },
        def.id === 'zero' ? zeroCount : def.id === 'has' ? hasCount : undefined,
      ),
    ),
  );
}

function renderBanner() {
  if (!dom.banner) return;
  const visible = state.pendingRestart && !state.bannerDismissed;
  dom.banner.hidden = !visible;
  if (!visible) return;
  const count = pendingCount();
  if (count > 0) {
    dom.bannerPending.hidden = false;
    dom.bannerPending.textContent = t(count === 1 ? 'banner.pending' : 'banner.pendingPlural', {
      count,
    });
  } else {
    dom.bannerPending.hidden = true;
    dom.bannerPending.textContent = '';
  }
}

function pendingCount() {
  const pending = state.pendingActions;
  if (Array.isArray(pending)) return pending.length;
  if (typeof pending === 'number' && Number.isFinite(pending)) return pending;
  if (pending && typeof pending === 'object') return Object.keys(pending).length;
  return 0;
}

function renderStatusBar() {
  if (!dom.statusDot) return;
  const hasError = Boolean(state.loadError);
  const stale = Boolean(state.catalog?.staleWarning);
  dom.statusDot.className = 'status-dot';
  if (state.loading) dom.statusDot.classList.add('is-busy');
  else if (hasError) dom.statusDot.classList.add('is-error');
  else if (stale) dom.statusDot.classList.add('is-warn');
  else if (state.catalog) dom.statusDot.classList.add('is-ok');

  if (state.loading) {
    dom.statusSync.textContent = t('footer.syncing');
  } else if (hasError) {
    dom.statusSync.textContent = t('footer.loadFailed');
  } else if (state.catalog?.lastSyncAt) {
    dom.statusSync.textContent = t('footer.lastSync', { time: formatDateTime(state.catalog.lastSyncAt) });
  } else {
    dom.statusSync.textContent = t('footer.never');
  }

  const fromCache = Boolean(state.catalog?.fromCache);
  dom.statusCache.hidden = !state.catalog;
  dom.statusCache.textContent = fromCache ? t('footer.cacheHit') : t('footer.live');

  const warning = state.catalog?.staleWarning;
  dom.statusStale.hidden = !warning;
  dom.statusStale.textContent = warning ? String(warning) : '';

  const stats = state.catalog?.stats;
  if (hasError) {
    dom.statusStats.textContent = errorText(state.loadError);
    return;
  }
  if (stats) {
    dom.statusStats.textContent = t('footer.stats', {
      total: stats.total ?? state.items.length,
      installed: stats.installed ?? countTab('installed'),
      updates: stats.updatesAvailable ?? countTab('updates'),
    });
  } else {
    dom.statusStats.textContent = '';
  }
}

/* ------------------------------------------------------------------ *
 * Cards
 * ------------------------------------------------------------------ */

function statusBadgeNode(item) {
  const status = statusOf(item);
  const classes = {
    installed: 'is-installed',
    update_available: 'is-update',
    self: 'is-self',
    local_only: 'is-local',
  };
  const cls = classes[status];
  if (!cls) return null;
  return h('span', { class: `status-badge ${cls}` }, t(`status.${status}`));
}

function permissionPillNode(item) {
  const entries = permissionEntries(item?.permissions);
  if (!entries.length) {
    return h('span', { class: 'perm-pill is-zero' }, icon('check', 11), t('card.zeroPermissions'));
  }
  const risk = highestRisk(entries);
  const label =
    entries.length === 1
      ? t('card.permissionCount', { count: entries.length })
      : t('card.permissionCountPlural', { count: entries.length });
  return h('span', { class: `perm-pill is-${risk}` }, icon('shield', 11), label);
}

function primaryActionLabel(item) {
  const status = statusOf(item);
  if (item?.isSelf || status === 'self') return t('card.details');
  if (status === 'update_available') return t('card.update');
  if (status === 'installed' || status === 'local_only') return t('card.details');
  return t('card.viewInstall');
}

function buildCard(item) {
  const title = titleOf(item);
  const version = versionLabel(item);
  const credit = creditOf(item);
  const card = h('article', {
    class: `card${item.isSelf || statusOf(item) === 'self' ? ' is-self' : ''}`,
    tabindex: '0',
    role: 'button',
    'aria-label': title,
    dataset: { pluginId: item.pluginId },
  });

  const badges = h('div', { class: 'badges' }, statusBadgeNode(item));

  card.appendChild(
    h(
      'div',
      { class: 'card-head' },
      iconBox(item.pluginId, title, 'card-icon'),
      h(
        'div',
        { class: 'card-titles' },
        h('div', { class: 'card-title', text: title }),
        h('div', { class: 'card-id', text: item.pluginId }),
      ),
      badges,
    ),
  );

  card.appendChild(h('p', { class: 'card-desc', text: descOf(item) || t('card.noDescription') }));

  const meta = h('div', { class: 'card-meta' });
  if (version.text) {
    meta.appendChild(
      h(
        'span',
        { class: `tag${version.update ? ' is-version-update' : ' is-version'}` },
        version.update
          ? [
              h('span', { text: `v${item.installedVersion}` }),
              h('span', { class: 'arrow', text: '→' }),
              h('span', { text: `v${item.version}` }),
            ]
          : version.text,
      ),
    );
  }
  if (item.category) meta.appendChild(h('span', { class: 'tag', text: categoryLabel(item.category) }));
  meta.appendChild(permissionPillNode(item));
  card.appendChild(meta);

  const footer = h(
    'div',
    { class: 'card-foot' },
    h(
      'span',
      { class: 'card-author' },
      h('span', { class: 'avatar-dot' }),
      credit ? h('span', { text: t('card.by', { author: credit }) }) : h('span', { text: item.author || '' }),
    ),
    h(
      'button',
      {
        class: 'btn btn-secondary btn-sm card-action',
        type: 'button',
        onclick: (event) => {
          event.stopPropagation();
          openDrawer(item.pluginId);
        },
      },
      primaryActionLabel(item),
    ),
  );
  card.appendChild(footer);

  card.addEventListener('click', () => openDrawer(item.pluginId));
  card.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      openDrawer(item.pluginId);
    }
  });

  return card;
}

function buildEmptyState() {
  if (state.loadError) {
    return h(
      'div',
      { class: 'empty' },
      h('div', { class: 'empty-icon' }, icon('alert', 22)),
      h('div', { class: 'empty-title', text: t('empty.error.title') }),
      h('p', { class: 'empty-body', text: t('empty.error.body') }),
      h(
        'div',
        { class: 'empty-actions' },
        h(
          'button',
          { class: 'btn btn-secondary btn-sm', type: 'button', onclick: () => loadCatalog(false) },
          t('btn.retry'),
        ),
      ),
    );
  }

  const hasFilters = Boolean(state.query.trim()) || state.category !== 'all' || state.perm !== 'all';
  let titleKey = 'empty.filtered.title';
  let bodyKey = 'empty.filtered.body';
  let ctaLabel = t('filter.reset');
  let ctaAction = () => resetFilters();

  if (state.tab === 'installed' && !hasFilters) {
    titleKey = 'empty.installed.title';
    bodyKey = 'empty.installed.body';
    ctaLabel = t('empty.installed.cta');
    ctaAction = () => selectTab('discover');
  } else if (state.tab === 'updates' && !hasFilters) {
    titleKey = 'empty.updates.title';
    bodyKey = 'empty.updates.body';
    ctaLabel = '';
  } else if (state.tab === 'discover' && hasFilters) {
    titleKey = 'empty.discover.title';
    bodyKey = 'empty.discover.body';
    ctaLabel = t('empty.discover.cta');
    ctaAction = () => resetFilters();
  } else if (state.tab === 'discover') {
    titleKey = 'empty.discover.title';
    bodyKey = 'empty.discover.body';
    ctaLabel = '';
  }

  return h(
    'div',
    { class: 'empty' },
    h('div', { class: 'empty-icon' }, icon('box', 22)),
    h('div', { class: 'empty-title', text: t(titleKey) }),
    h('p', { class: 'empty-body', text: t(bodyKey) }),
    ctaLabel
      ? h(
          'div',
          { class: 'empty-actions' },
          h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: ctaAction }, ctaLabel),
        )
      : null,
  );
}

function renderGrid() {
  const list = visibleItems();
  dom.grid.replaceChildren(...list.map((item) => buildCard(item)));
  const empty = list.length === 0 && !state.loading;
  dom.empty.hidden = !empty;
  if (empty) dom.empty.replaceChildren(buildEmptyState());
  else clear(dom.empty);
}

function renderCurrentView() {
  if (state.tab === 'backups') {
    renderBackups();
    return;
  }
  renderGrid();
}

function resetFilters() {
  state.query = '';
  state.category = 'all';
  state.perm = 'all';
  if (dom.search) dom.search.value = '';
  if (dom.searchClear) dom.searchClear.hidden = true;
  saveView();
  renderFilterPills();
  renderGrid();
}

function selectTab(tab) {
  if (!TABS.includes(tab)) return;
  state.tab = tab;
  saveView();
  renderTabs();
  renderFilterPills();
  renderCurrentView();
  if (tab === 'backups') loadBackups(false);
}

/* ------------------------------------------------------------------ *
 * Markdown (XSS-safe: DOM building + escaped text nodes only)
 * ------------------------------------------------------------------ */

const SAFE_PROTOCOL = /^https?:\/\//i;

function sanitizeUrl(raw) {
  const value = String(raw || '').trim().replace(/^<|>$/g, '');
  if (!value) return '';
  if (!SAFE_PROTOCOL.test(value)) return '';
  if (/[\s"'<>]/.test(value)) return '';
  return value;
}

function appendInline(parent, text) {
  const source = String(text || '');
  let index = 0;
  let buffer = '';

  const flush = () => {
    if (!buffer) return;
    parent.appendChild(document.createTextNode(buffer));
    buffer = '';
  };

  while (index < source.length) {
    const ch = source[index];

    if (ch === '`') {
      const end = source.indexOf('`', index + 1);
      if (end > index + 1) {
        flush();
        const code = document.createElement('code');
        code.className = 'md-inline-code';
        code.textContent = source.slice(index + 1, end);
        parent.appendChild(code);
        index = end + 1;
        continue;
      }
    }

    if (ch === '*' && source[index + 1] === '*') {
      const end = source.indexOf('**', index + 2);
      if (end > index + 2) {
        flush();
        const strong = document.createElement('strong');
        appendInline(strong, source.slice(index + 2, end));
        parent.appendChild(strong);
        index = end + 2;
        continue;
      }
    }

    if (ch === '_' && source[index + 1] === '_') {
      const end = source.indexOf('__', index + 2);
      if (end > index + 2) {
        flush();
        const strong = document.createElement('strong');
        appendInline(strong, source.slice(index + 2, end));
        parent.appendChild(strong);
        index = end + 2;
        continue;
      }
    }

    if (ch === '~' && source[index + 1] === '~') {
      const end = source.indexOf('~~', index + 2);
      if (end > index + 2) {
        flush();
        const strike = document.createElement('s');
        appendInline(strike, source.slice(index + 2, end));
        parent.appendChild(strike);
        index = end + 2;
        continue;
      }
    }

    if (ch === '*' || ch === '_') {
      const end = source.indexOf(ch, index + 1);
      const inner = end > index + 1 ? source.slice(index + 1, end) : '';
      const looksLikeEmphasis =
        end > index + 1 &&
        end - index < 160 &&
        inner.trim() === inner &&
        inner.length > 0 &&
        !inner.includes('\n');
      if (looksLikeEmphasis) {
        flush();
        const em = document.createElement('em');
        appendInline(em, inner);
        parent.appendChild(em);
        index = end + 1;
        continue;
      }
    }

    if (ch === '!' && source[index + 1] === '[') {
      const image = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/.exec(source.slice(index));
      if (image) {
        index += image[0].length;
        continue;
      }
    }

    if (ch === '[') {
      const link = /^\[([^\]\n]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/.exec(source.slice(index));
      if (link) {
        flush();
        const label = link[1] || link[2];
        const href = sanitizeUrl(link[2]);
        if (href) {
          const anchor = document.createElement('a');
          anchor.href = href;
          anchor.textContent = label;
          anchor.target = '_blank';
          anchor.rel = 'noreferrer noopener';
          parent.appendChild(anchor);
        } else {
          parent.appendChild(document.createTextNode(label));
        }
        index += link[0].length;
        continue;
      }
    }

    if (ch === '<') {
      const autolink = /^<((?:https?:\/\/)[^>\s]+)>/.exec(source.slice(index));
      if (autolink) {
        flush();
        const href = sanitizeUrl(autolink[1]);
        if (href) {
          const anchor = document.createElement('a');
          anchor.href = href;
          anchor.textContent = autolink[1];
          anchor.target = '_blank';
          anchor.rel = 'noreferrer noopener';
          parent.appendChild(anchor);
        } else {
          buffer += autolink[1];
        }
        index += autolink[0].length;
        continue;
      }
      const tag = /^<\/?[A-Za-z][^>]{0,300}>/.exec(source.slice(index));
      if (tag) {
        index += tag[0].length;
        continue;
      }
    }

    if (ch === '&') {
      const entity = /^&(#\d{1,7}|#x[0-9a-fA-F]{1,6}|[A-Za-z]{2,8});/.exec(source.slice(index));
      if (entity) {
        buffer += `&${entity[1]};`;
        index += entity[0].length;
        continue;
      }
    }

    if (ch === '\n') {
      flush();
      parent.appendChild(document.createElement('br'));
      index += 1;
      continue;
    }

    buffer += ch;
    index += 1;
  }

  flush();
}

function isTableDivider(line) {
  const value = String(line || '').trim();
  if (!value || !value.includes('-')) return false;
  const cells = value.replace(/^\|/, '').replace(/\|$/, '').split('|');
  if (!cells.length) return false;
  return cells.every((cell) => /^\s*:?-{1,}:?\s*$/.test(cell));
}

function splitTableRow(line) {
  const value = String(line || '')
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '');
  const cells = [];
  let current = '';
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === '\\' && value[i + 1] === '|') {
      current += '|';
      i += 1;
      continue;
    }
    if (ch === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function buildTable(lines, start) {
  const header = splitTableRow(lines[start]);
  const dividers = splitTableRow(lines[start + 1]);
  const align = dividers.map((cell) => {
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    if (left) return 'left';
    return '';
  });

  const rows = [];
  let index = start + 2;
  while (index < lines.length) {
    const line = lines[index];
    const trimmed = line.trim();
    if (!trimmed || !trimmed.includes('|')) break;
    if (/^(#{1,6})\s/.test(trimmed)) break;
    rows.push(splitTableRow(trimmed));
    index += 1;
  }

  const tableNode = document.createElement('table');
  tableNode.className = 'md-table';

  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  header.forEach((cell, cellIndex) => {
    const th = document.createElement('th');
    if (align[cellIndex]) th.style.textAlign = align[cellIndex];
    appendInline(th, cell);
    headRow.appendChild(th);
  });
  thead.appendChild(headRow);
  tableNode.appendChild(thead);

  if (rows.length) {
    const tbody = document.createElement('tbody');
    for (const row of rows) {
      const tr = document.createElement('tr');
      for (let cellIndex = 0; cellIndex < header.length; cellIndex += 1) {
        const td = document.createElement('td');
        if (align[cellIndex]) td.style.textAlign = align[cellIndex];
        appendInline(td, row[cellIndex] || '');
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    tableNode.appendChild(tbody);
  }

  const wrapper = document.createElement('div');
  wrapper.className = 'md-table-wrap';
  wrapper.appendChild(tableNode);
  return { node: wrapper, next: index };
}

function buildList(lines, start) {
  const items = [];
  let index = start;

  while (index < lines.length) {
    const line = lines[index];
    const match = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/.exec(line);
    if (match) {
      items.push({
        indent: match[1].replace(/\t/g, '    ').length,
        ordered: /\d/.test(match[2]),
        text: match[3],
      });
      index += 1;
      continue;
    }
    if (!line.trim()) {
      let next = index + 1;
      while (next < lines.length && !lines[next].trim()) next += 1;
      if (next < lines.length && /^(\s*)([-*+]|\d{1,9}[.)])\s+/.test(lines[next])) {
        index = next;
        continue;
      }
      break;
    }
    if (items.length && /^\s{2,}\S/.test(line)) {
      items[items.length - 1].text += ` ${line.trim()}`;
      index += 1;
      continue;
    }
    break;
  }

  const rootList = document.createElement(items[0]?.ordered ? 'ol' : 'ul');
  rootList.className = 'md-list';
  const stack = [{ indent: items.length ? items[0].indent : 0, list: rootList }];
  let lastItem = null;

  for (const item of items) {
    while (stack.length > 1 && item.indent < stack[stack.length - 1].indent) stack.pop();
    const top = stack[stack.length - 1];
    if (item.indent > top.indent && lastItem) {
      const sublist = document.createElement(item.ordered ? 'ol' : 'ul');
      sublist.className = 'md-list';
      lastItem.appendChild(sublist);
      stack.push({ indent: item.indent, list: sublist });
    }
    const li = document.createElement('li');
    appendInline(li, item.text);
    stack[stack.length - 1].list.appendChild(li);
    lastItem = li;
  }

  return { node: rootList, next: index };
}

function renderMarkdown(source) {
  const fragment = document.createDocumentFragment();
  const text = String(source || '').replace(/\r\n?/g, '\n');
  if (!text.trim()) return fragment;

  const lines = text.split('\n');
  let index = 0;
  let paragraph = [];

  const flushParagraph = () => {
    if (!paragraph.length) return;
    const p = document.createElement('p');
    p.className = 'md-p';
    appendInline(p, paragraph.join('\n'));
    fragment.appendChild(p);
    paragraph = [];
  };

  while (index < lines.length) {
    const line = lines[index];
    const trimmed = line.trim();

    if (!trimmed) {
      flushParagraph();
      index += 1;
      continue;
    }

    const fence = /^\s{0,3}(`{3,}|~{3,})\s*([A-Za-z0-9+#._-]*)\s*$/.exec(line);
    if (fence) {
      flushParagraph();
      const marker = fence[1][0];
      const length = fence[1].length;
      const closePattern = new RegExp(`^\\s{0,3}${marker}{${length},}\\s*$`);
      const buffer = [];
      index += 1;
      while (index < lines.length) {
        if (closePattern.test(lines[index])) {
          index += 1;
          break;
        }
        buffer.push(lines[index]);
        index += 1;
      }
      const pre = document.createElement('pre');
      pre.className = 'md-pre';
      const code = document.createElement('code');
      code.textContent = buffer.join('\n');
      pre.appendChild(code);
      fragment.appendChild(pre);
      continue;
    }

    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(trimmed);
    if (heading) {
      flushParagraph();
      const level = Math.min(heading[1].length, 6);
      const node = document.createElement(`h${level}`);
      node.className = 'md-h';
      appendInline(node, heading[2]);
      fragment.appendChild(node);
      index += 1;
      continue;
    }

    if (/^([-*_])\s*(?:\1\s*){2,}$/.test(trimmed)) {
      flushParagraph();
      const hr = document.createElement('hr');
      hr.className = 'md-hr';
      fragment.appendChild(hr);
      index += 1;
      continue;
    }

    if (trimmed.includes('|') && index + 1 < lines.length && isTableDivider(lines[index + 1])) {
      flushParagraph();
      const table = buildTable(lines, index);
      fragment.appendChild(table.node);
      index = table.next;
      continue;
    }

    if (/^>\s?/.test(trimmed)) {
      flushParagraph();
      const buffer = [];
      while (index < lines.length && /^\s*>\s?/.test(lines[index])) {
        buffer.push(lines[index].replace(/^\s*>\s?/, ''));
        index += 1;
      }
      const quote = document.createElement('div');
      quote.className = 'md-quote';
      quote.appendChild(renderMarkdown(buffer.join('\n')));
      fragment.appendChild(quote);
      continue;
    }

    if (/^(\s*)([-*+]|\d{1,9}[.)])\s+/.test(line)) {
      flushParagraph();
      const list = buildList(lines, index);
      fragment.appendChild(list.node);
      index = list.next;
      continue;
    }

    paragraph.push(trimmed);
    index += 1;
  }

  flushParagraph();
  return fragment;
}

function markdownNode(source, emptyText) {
  if (!String(source || '').trim()) {
    return h('p', { class: 'md-empty', text: emptyText || '' });
  }
  const container = h('div', { class: 'markdown' });
  container.appendChild(renderMarkdown(source));
  return container;
}

/* ------------------------------------------------------------------ *
 * Modal plumbing
 * ------------------------------------------------------------------ */

const modalStack = [];

function openModal(options) {
  const layer = h('div', { class: 'modal-layer' });
  const modal = h('div', { class: `modal${options.wide ? ' is-wide' : ''}` });
  const body = h('div', { class: 'modal-body' });
  for (const node of options.bodyNodes || []) if (node) body.appendChild(node);

  const footerNodes = (options.footerNodes || []).filter(Boolean);
  const footer = footerNodes.length ? h('div', { class: 'modal-foot' }, ...footerNodes) : null;

  const closeButton = h(
    'button',
    {
      class: 'modal-close',
      type: 'button',
      'aria-label': t('btn.close'),
      onclick: () => entry.close(),
    },
    icon('close', 14),
  );

  const head = h(
    'div',
    { class: 'modal-head' },
    h(
      'div',
      { class: 'modal-head-text' },
      h('h2', { class: 'modal-title', text: options.title || '' }),
      options.sub ? h('p', { class: 'modal-sub', text: options.sub }) : null,
    ),
    closeButton,
  );

  modal.appendChild(head);
  modal.appendChild(body);
  if (footer) modal.appendChild(footer);
  layer.appendChild(modal);
  layer.addEventListener('mousedown', (event) => {
    if (event.target === layer) entry.close();
  });

  dom.modalRoot.appendChild(layer);
  dom.modalRoot.hidden = false;

  const entry = {
    layer,
    modal,
    body,
    footer,
    onClose: options.onClose,
    close() {
      if (!layer.parentNode) return;
      layer.remove();
      const stackIndex = modalStack.indexOf(entry);
      if (stackIndex >= 0) modalStack.splice(stackIndex, 1);
      if (!dom.modalRoot.childElementCount) dom.modalRoot.hidden = true;
      if (options.onClose) options.onClose();
    },
  };
  modalStack.push(entry);

  const focusTarget = modal.querySelector('.modal-foot .btn, .modal-close');
  if (focusTarget) focusTarget.focus();

  return entry;
}

function kvList(rows) {
  const list = h('div', { class: 'kv-list' });
  for (const row of rows) {
    if (!row) continue;
    list.appendChild(
      h(
        'div',
        { class: 'kv' },
        h('span', { class: 'kv-key', text: row.label }),
        h('span', {
          class: `kv-val${row.mono ? ' is-mono' : ''}`,
          text: row.value === undefined || row.value === null || row.value === '' ? '—' : String(row.value),
        }),
      ),
    );
  }
  return list;
}

function noticeNode(text, tone) {
  const kind = tone === 'danger' ? ' is-danger' : tone === 'warn' ? ' is-warn' : '';
  return h('div', { class: `notice${kind}` }, icon('info', 14), h('span', { text }));
}

function confirmAction(config) {
  const confirmButton = h(
    'button',
    { class: `btn ${config.danger ? 'btn-danger' : 'btn-primary'}`, type: 'button' },
    config.confirmLabel,
  );
  const cancelButton = h(
    'button',
    { class: 'btn btn-secondary', type: 'button', onclick: () => entry.close() },
    t('btn.cancel'),
  );

  const bodyNodes = [];
  if (config.rows && config.rows.length) bodyNodes.push(kvList(config.rows));
  if (config.notice) bodyNodes.push(noticeNode(config.notice, config.noticeTone));

  const entry = openModal({
    title: config.title,
    sub: config.sub,
    bodyNodes,
    footerNodes: [h('span', { class: 'spacer' }), cancelButton, confirmButton],
  });

  confirmButton.addEventListener('click', async () => {
    if (state.busy) {
      toast(t('toast.busy'), 'warn');
      return;
    }
    confirmButton.disabled = true;
    cancelButton.disabled = true;
    const originalLabel = confirmButton.textContent;
    confirmButton.textContent = t('btn.working');
    try {
      await config.onConfirm();
      entry.close();
    } catch (error) {
      toastError(error);
      confirmButton.disabled = false;
      cancelButton.disabled = false;
      confirmButton.textContent = originalLabel;
    }
  });

  return entry;
}

/* ------------------------------------------------------------------ *
 * Drawer
 * ------------------------------------------------------------------ */

function drawerPermissions() {
  const detail = state.detail;
  if (detail?.permissions !== undefined && detail?.permissions !== null) {
    return permissionEntries(detail.permissions);
  }
  const item = findItem(state.selected);
  return permissionEntries(item?.permissions);
}

function drawerCapabilities() {
  return state.detail?.capabilities || null;
}

function buildAuditPanel() {
  const perms = drawerPermissions();
  const caps = drawerCapabilities();
  const panel = h('section', { class: 'panel' });
  panel.appendChild(
    h(
      'div',
      { class: 'panel-head' },
      icon('shield', 14),
      h('span', { class: 'panel-title', text: t('drawer.auditTitle') }),
      h('span', { class: 'panel-count', text: String(perms.length) }),
    ),
  );

  const body = h('div', { class: 'panel-body' });
  body.appendChild(h('p', { class: 'panel-hint', text: t('drawer.auditHint') }));

  if (state.detailLoading && !state.detail && !perms.length) {
    body.appendChild(h('p', { class: 'panel-hint', text: t('drawer.auditLoading') }));
    panel.appendChild(body);
    return panel;
  }

  if (!perms.length) {
    body.appendChild(
      h('div', { class: 'zero-perms' }, icon('check', 15), h('span', { text: t('drawer.permNone') })),
    );
    body.appendChild(h('p', { class: 'panel-hint', text: t('drawer.permNoneHint') }));
  } else {
    const list = h('ul', { class: 'perm-list' });
    for (const entry of perms) {
      const info = permissionInfo(entry.id, entry.risk);
      const label = t(info.labelKey, info.params);
      const description = t(info.descKey, info.params);
      list.appendChild(
        h(
          'li',
          { class: 'perm-item' },
          h(
            'div',
            { class: 'perm-main' },
            h(
              'div',
              { class: 'perm-name' },
              h('span', { class: 'perm-key', text: entry.id }),
              h('span', { class: 'perm-label', text: label }),
            ),
            h('div', { class: 'perm-desc', text: description }),
          ),
          h('span', { class: `risk is-${info.risk}` }, t(`perm.risk.${info.risk}`)),
        ),
      );
    }
    body.appendChild(list);
  }

  const counts = capabilityCounts(caps);
  const capBlock = h('div', { class: 'cap-block' }, h('div', { class: 'cap-title', text: t('drawer.capTitle') }));
  if (counts.length) {
    const list = h('div', { class: 'cap-list' });
    for (const entry of counts) {
      list.appendChild(
        h(
          'span',
          { class: 'cap-item' },
          icon('layers', 12),
          h('span', { text: t(`drawer.cap.${entry.key}`) }),
          h('strong', { text: String(entry.count) }),
        ),
      );
    }
    capBlock.appendChild(list);
  } else {
    capBlock.appendChild(h('p', { class: 'cap-none', text: t('drawer.capNone') }));
  }
  body.appendChild(capBlock);

  panel.appendChild(body);
  return panel;
}

function buildMetaGrid(item) {
  const detail = state.detail;
  const minHost = item?.minHostVersion || detail?.minHostVersion || '';
  const rows = [];

  rows.push({ label: t('drawer.meta.repoPath'), value: item?.repoPath || detail?.item?.repoPath || '', mono: true });
  rows.push({ label: t('drawer.meta.minHost'), value: minHost ? `>=${minHost}` : '', mono: true });
  rows.push({ label: t('drawer.meta.category'), value: categoryLabel(item?.category) });
  rows.push({ label: t('drawer.meta.author'), value: creditOf(item) || item?.author || '' });
  if (item?.installedVersion || detail?.item?.installedVersion) {
    rows.push({
      label: t('drawer.meta.installedVersion'),
      value: `v${item?.installedVersion || detail?.item?.installedVersion}`,
      mono: true,
    });
  }
  if (detail?.item?.installedPath) {
    rows.push({ label: t('drawer.meta.installedPath'), value: detail.item.installedPath, mono: true });
  }
  rows.push({
    label: t('drawer.meta.source'),
    value: statusOf(item) === 'local_only' ? t('drawer.meta.sourceLocal') : t('drawer.meta.sourceRegistry'),
  });

  return h(
    'div',
    { class: 'meta-grid' },
    ...rows
      .filter((row) => row.value)
      .map((row) =>
        h(
          'div',
          { class: 'meta-row' },
          h('span', { class: 'meta-label', text: row.label }),
          h('span', { class: `meta-value${row.mono ? ' is-mono' : ''}`, text: row.value }),
        ),
      ),
  );
}

function readmePayload() {
  const readme = state.detail?.readme || {};
  const sections = readme.sections || {};
  const zhSec = sections.zh || {};
  const enSec = sections.en || {};
  return {
    zh: typeof readme.zh === 'string' ? readme.zh : '',
    en: typeof readme.en === 'string' ? readme.en : '',
    dataAccess: typeof readme.dataAndAccessSection === 'string' ? readme.dataAndAccessSection : '',
    testedEnv: typeof readme.testedEnvSection === 'string' ? readme.testedEnvSection : '',
    sections: {
      zh: {
        dataAccess: typeof zhSec.dataAndAccess === 'string' ? zhSec.dataAndAccess : '',
        testedEnv: typeof zhSec.testedEnv === 'string' ? zhSec.testedEnv : '',
      },
      en: {
        dataAccess: typeof enSec.dataAndAccess === 'string' ? enSec.dataAndAccess : '',
        testedEnv: typeof enSec.testedEnv === 'string' ? enSec.testedEnv : '',
      },
    },
  };
}

function buildReadmeSection() {
  const payload = readmePayload();
  const preferred = state.readmeLang || (state.lang === 'zh-Hans' ? 'zh' : 'en');
  let active = preferred;
  let body = active === 'zh' ? payload.zh : payload.en;
  let missingNote = '';

  if (!body.trim()) {
    const other = active === 'zh' ? 'en' : 'zh';
    const alternate = other === 'zh' ? payload.zh : payload.en;
    if (alternate.trim()) {
      active = other;
      body = alternate;
      missingNote = preferred === 'zh' ? t('drawer.readmeMissingZh') : t('drawer.readmeMissingEn');
    }
  }

  const section = h('section', { class: 'section' });
  const tabs = h('div', { class: 'seg readme-tabs' });
  for (const entry of [
    { id: 'zh', label: t('drawer.readmeZh') },
    { id: 'en', label: t('drawer.readmeEn') },
  ]) {
    tabs.appendChild(
      h(
        'button',
        {
          class: 'seg-btn',
          type: 'button',
          'aria-pressed': active === entry.id ? 'true' : 'false',
          onclick: () => {
            state.readmeLang = entry.id;
            renderDrawer();
          },
        },
        entry.label,
      ),
    );
  }

  section.appendChild(
    h('div', { class: 'readme-head' }, h('h3', { text: t('drawer.readmeTitle') }), tabs),
  );

  const activeSections = active === 'zh' ? payload.sections.zh : payload.sections.en;
  const dataAccess = (activeSections.dataAccess || payload.dataAccess).trim();
  const testedEnv = (activeSections.testedEnv || payload.testedEnv).trim();

  if (dataAccess) {
    section.appendChild(
      h(
        'div',
        { class: 'callout' },
        icon('shield', 14),
        h(
          'div',
          { class: 'callout-body' },
          h('div', { class: 'callout-title', text: t('drawer.dataAccess') }),
          h('div', { class: 'callout-text' }, markdownNode(dataAccess)),
        ),
      ),
    );
  }

  if (testedEnv) {
    section.appendChild(
      h(
        'div',
        { class: 'callout is-neutral' },
        icon('info', 14),
        h(
          'div',
          { class: 'callout-body' },
          h('div', { class: 'callout-title', text: t('drawer.testedEnv') }),
          h('div', { class: 'callout-text' }, markdownNode(testedEnv)),
        ),
      ),
    );
  }

  if (missingNote) section.appendChild(h('p', { class: 'panel-hint', text: missingNote }));
  section.appendChild(markdownNode(body, t('drawer.readmeEmpty')));
  return section;
}

function buildDrawerActions(item) {
  const foot = h('div', { class: 'drawer-foot' });
  const status = statusOf(item);
  const busy = state.busy;
  const pluginId = item?.pluginId || state.selected;
  const title = titleOf(item) || pluginId;

  const makeButton = (label, className, onClick) => {
    const button = h('button', { class: `btn ${className}`, type: 'button', onclick: onClick }, label);
    if (busy) button.disabled = true;
    return button;
  };

  if (item?.isSelf || status === 'self') {
    foot.appendChild(
      h('span', { class: 'status-badge is-self' }, t('action.protected')),
      h('span', { class: 'spacer' }),
      h('p', { class: 'foot-note', text: t('drawer.selfNote') }),
    );
    return foot;
  }

  if (status === 'not_installed') {
    append(foot, [
      makeButton(t('action.install'), 'btn-primary', () => openInstallConfirm(item)),
      h('span', { class: 'spacer' }),
      h('p', { class: 'foot-note', text: t('confirm.backupNote') }),
    ]);
    return foot;
  }

  if (status === 'update_available') {
    append(foot, [
      makeButton(t('action.update', { version: item.version }), 'btn-primary', () => openUpdateConfirm(item)),
      makeButton(t('action.uninstall'), 'btn-ghost', () => openUninstallConfirm(item)),
      h('span', { class: 'spacer' }),
      backupLink(item),
    ]);
    return foot;
  }

  if (status === 'installed') {
    append(foot, [
      makeButton(t('action.reinstall'), 'btn-secondary', () => openReinstallConfirm(item)),
      makeButton(t('action.uninstall'), 'btn-danger', () => openUninstallConfirm(item)),
      h('span', { class: 'spacer' }),
      backupLink(item),
    ]);
    return foot;
  }

  append(foot, [
    status === 'local_only' ? makeButton(t('action.uninstall'), 'btn-danger', () => openUninstallConfirm(item)) : null,
    h('span', { class: 'spacer' }),
    backupLink(item),
    h('p', { class: 'foot-note', text: t('drawer.localBadge') }),
  ]);
  return foot;
}

function backupLink(item) {
  const count = Number(item?.backupCount) || 0;
  if (!count) return null;
  const key = count === 1 ? 'drawer.backupsLink' : 'drawer.backupsLinkPlural';
  return h(
    'button',
    {
      class: 'link-btn',
      type: 'button',
      onclick: () => {
        closeDrawer();
        selectTab('backups');
      },
    },
    t(key, { count }),
  );
}

function renderDrawer() {
  if (!dom.drawer) return;
  const pluginId = state.selected;
  if (!pluginId) {
    clear(dom.drawer);
    return;
  }

  const item = findItem(pluginId) || state.detail?.item || { pluginId };
  const title = titleOf(item) || pluginId;
  const version = versionLabel(item);
  const minHost = item?.minHostVersion || state.detail?.minHostVersion || '';
  const credit = creditOf(item);
  const status = statusOf(item);
  const repoPath = item?.repoPath || state.detail?.item?.repoPath || '';

  const head = h(
    'div',
    { class: 'drawer-head' },
    h(
      'div',
      { class: 'drawer-top' },
      iconBox(pluginId, title, 'drawer-icon'),
      h(
        'div',
        { class: 'drawer-title-wrap' },
        h('h2', { class: 'drawer-title', text: title }),
        h(
          'div',
          { class: 'drawer-sub' },
          h('code', { text: pluginId }),
          credit ? h('span', { text: '·' }) : null,
          credit
            ? h('span', { text: t('drawer.by', { author: credit }) })
            : h('span', { text: t('drawer.unknownAuthor') }),
        ),
        h(
          'div',
          { class: 'drawer-badges' },
          statusBadgeNode(item),
          version.text
            ? h(
                'span',
                { class: `tag${version.update ? ' is-version-update' : ' is-version'}` },
                version.text,
              )
            : null,
          minHost ? h('span', { class: 'tag', text: `>=${minHost}` }) : null,
          item?.category ? h('span', { class: 'tag', text: categoryLabel(item.category) }) : null,
        ),
        repoPath
          ? h('div', { class: 'drawer-repo' }, icon('folder', 12), h('span', { text: repoPath }))
          : null,
      ),
      h(
        'button',
        { class: 'drawer-close', type: 'button', 'aria-label': t('btn.close'), onclick: closeDrawer },
        icon('close', 15),
      ),
    ),
  );

  const body = h('div', { class: 'drawer-body' });

  if (descOf(item)) body.appendChild(h('p', { class: 'panel-hint', text: descOf(item) }));

  body.appendChild(buildAuditPanel());
  body.appendChild(buildMetaGrid(item));

  if (state.detailError) {
    body.appendChild(
      h(
        'div',
        { class: 'notice is-warn' },
        icon('alert', 14),
        h(
          'span',
          {},
          h('strong', { text: `${t('drawer.detailError')} ` }),
          h('span', { text: t('drawer.detailErrorBody') }),
        ),
      ),
    );
    body.appendChild(
      h(
        'div',
        { class: 'inline-row' },
        h(
          'button',
          {
            class: 'btn btn-secondary btn-sm',
            type: 'button',
            onclick: () => loadDetail(pluginId),
          },
          t('btn.retry'),
        ),
      ),
    );
  }

  body.appendChild(buildReadmeSection());

  const foot = buildDrawerActions(item);

  dom.drawer.replaceChildren(head, body, foot);
  dom.drawer.setAttribute('aria-label', t('drawer.ariaLabel'));
  dom.drawer.setAttribute('aria-hidden', 'false');
}

async function loadDetail(pluginId) {
  state.detailLoading = true;
  state.detailError = null;
  renderDrawer();
  try {
    const detail = await requestJson(`/api/plugin/${encodeURIComponent(pluginId)}`);
    if (state.selected !== pluginId) return;
    state.detail = detail || null;
    state.detailError = null;
    if (state.readmeLang === null) {
      const payload = readmePayload();
      if (!payload.zh.trim() && payload.en.trim()) state.readmeLang = 'en';
    }
  } catch (error) {
    if (state.selected !== pluginId) return;
    state.detailError = error;
  } finally {
    state.detailLoading = false;
    if (state.selected === pluginId) renderDrawer();
  }
}

function openDrawer(pluginId) {
  if (!pluginId) return;
  const item = findItem(pluginId);
  const isLocalOnly = statusOf(item) === 'local_only';
  state.selected = pluginId;
  state.detail = null;
  state.detailError = null;
  state.detailLoading = !isLocalOnly;
  state.readmeLang = null;
  renderDrawer();
  dom.overlay.classList.add('is-open');
  dom.drawer.classList.add('is-open');
  dom.drawer.setAttribute('aria-hidden', 'false');
  if (!isLocalOnly) loadDetail(pluginId);
  const closeButton = dom.drawer.querySelector('.drawer-close');
  if (closeButton) closeButton.focus({ preventScroll: true });
}

function closeDrawer() {
  state.selected = null;
  state.detail = null;
  state.detailError = null;
  state.detailLoading = false;
  dom.drawer.classList.remove('is-open');
  dom.overlay.classList.remove('is-open');
  dom.drawer.setAttribute('aria-hidden', 'true');
}

/* ------------------------------------------------------------------ *
 * Mutations
 * ------------------------------------------------------------------ */

function pluginsDir() {
  return String(state.bootstrap?.pluginsDir || '').replace(/[\\/]+$/, '');
}

function targetPathFor(pluginId) {
  const base = pluginsDir();
  if (!base) return pluginId;
  const separator = base.includes('\\') ? '\\' : '/';
  return `${base}${separator}${pluginId}`;
}

function permissionSummary(item) {
  const perms = permissionList(item?.permissions);
  if (!perms.length) return t('card.zeroPermissions');
  return perms.join(', ');
}

async function refreshAfterMutation() {
  await loadCatalog(false);
  loadBackups(true);
  if (state.selected) {
    const selectedItem = findItem(state.selected);
    if (!selectedItem) closeDrawer();
    else if (statusOf(selectedItem) !== 'local_only') await loadDetail(state.selected);
  }
  if (state.tab === 'backups') renderBackups();
}

function openInstallConfirm(item, mode) {
  const isUpdate = mode === 'update';
  const isReinstall = mode === 'reinstall';
  const title = titleOf(item) || item.pluginId;
  const rows = [
    { label: t('confirm.pluginId'), value: item.pluginId, mono: true },
    { label: t('confirm.version'), value: `v${item.version || item.installedVersion || '?'}`, mono: true },
    { label: t('confirm.targetPath'), value: targetPathFor(item.pluginId), mono: true },
    { label: t('confirm.permissions'), value: permissionSummary(item) },
    item.minHostVersion ? { label: t('confirm.minHost'), value: `>=${item.minHostVersion}`, mono: true } : null,
  ];

  const titleKey = isUpdate
    ? 'confirm.update.title'
    : isReinstall
      ? 'confirm.reinstall.title'
      : 'confirm.install.title';
  const subKey = isUpdate ? 'confirm.update.sub' : isReinstall ? 'confirm.reinstall.sub' : 'confirm.install.sub';
  const okKey = isUpdate ? 'confirm.updateOk' : isReinstall ? 'confirm.reinstallOk' : 'confirm.installOk';

  confirmAction({
    title: t(titleKey, { name: title, version: item.version || '' }),
    sub: t(subKey, {
      name: title,
      version: item.version || '',
      from: item.installedVersion || '',
    }),
    rows,
    notice: t('confirm.backupNote'),
    confirmLabel: t(okKey),
    onConfirm: async () => {
      await performInstall(item);
    },
  });
}

function openUpdateConfirm(item) {
  openInstallConfirm(item, 'update');
}

function openReinstallConfirm(item) {
  openInstallConfirm(item, 'reinstall');
}

function openUninstallConfirm(item) {
  const title = titleOf(item) || item.pluginId;
  if (item.isSelf || statusOf(item) === 'self') {
    toast(t('confirm.selfBlocked'), 'warn');
    return;
  }
  confirmAction({
    title: t('confirm.uninstall.title', { name: title }),
    sub: t('confirm.uninstall.sub', { name: title }),
    rows: [
      { label: t('confirm.pluginId'), value: item.pluginId, mono: true },
      { label: t('confirm.version'), value: `v${item.installedVersion || item.version || '?'}`, mono: true },
      { label: t('confirm.targetPath'), value: targetPathFor(item.pluginId), mono: true },
    ],
    notice: t('confirm.backupNote'),
    danger: true,
    confirmLabel: t('confirm.uninstallOk'),
    onConfirm: async () => {
      await performUninstall(item);
    },
  });
}

function openRollbackConfirm(backup) {
  const item = findItem(backup.pluginId) || { pluginId: backup.pluginId, version: backup.version };
  const title = titleOf(item) || backup.pluginId;
  confirmAction({
    title: t('confirm.rollback.title', { name: title, version: backup.version || '?' }),
    sub: t('confirm.rollback.sub', {
      name: title,
      version: backup.version || '?',
      backupId: backup.backupId,
    }),
    rows: [
      { label: t('confirm.pluginId'), value: backup.pluginId, mono: true },
      { label: t('confirm.version'), value: `v${backup.version || '?'}`, mono: true },
      { label: t('confirm.backupId'), value: backup.backupId, mono: true },
      { label: t('confirm.targetPath'), value: targetPathFor(backup.pluginId), mono: true },
    ],
    notice: t('confirm.backupNote'),
    confirmLabel: t('confirm.rollbackOk'),
    onConfirm: async () => {
      await performRollback(backup);
    },
  });
}

function openDeleteBackupConfirm(backup) {
  const item = findItem(backup.pluginId) || { pluginId: backup.pluginId };
  const title = titleOf(item) || backup.pluginId;
  confirmAction({
    title: t('confirm.deleteBackup.title'),
    sub: t('confirm.deleteBackup.sub', { name: title, version: backup.version || '?' }),
    rows: [
      { label: t('confirm.pluginId'), value: backup.pluginId, mono: true },
      { label: t('confirm.backupId'), value: backup.backupId, mono: true },
      { label: t('backups.col.created'), value: formatDateTime(backup.createdAt) },
    ],
    danger: true,
    confirmLabel: t('confirm.deleteOk'),
    onConfirm: async () => {
      await performDeleteBackup(backup);
    },
  });
}

async function withBusy(task) {
  if (state.busy) {
    toast(t('toast.busy'), 'warn');
    return null;
  }
  state.busy = true;
  renderDrawer();
  try {
    return await task();
  } finally {
    state.busy = false;
    renderDrawer();
  }
}

async function performInstall(item) {
  return withBusy(async () => {
    const result = await requestJson('/api/install', {
      method: 'POST',
      body: JSON.stringify({ pluginId: item.pluginId, confirmPermissions: true }),
    });
    applyMutation(result);
    const version = result?.version || item.version || '';
    const name = titleOf(item) || item.pluginId;
    toast(t('toast.installed', { name, version }), 'success');
    if (result?.restartRequired) toast(t('toast.restartNeeded'), 'info');
    await refreshAfterMutation();
  });
}

async function performUninstall(item) {
  return withBusy(async () => {
    const result = await requestJson('/api/uninstall', {
      method: 'POST',
      body: JSON.stringify({ pluginId: item.pluginId, confirm: true }),
    });
    applyMutation(result);
    const name = titleOf(item) || item.pluginId;
    toast(t('toast.uninstalled', { name }), 'success');
    if (result?.backupId) toast(t('toast.backupSafety', { id: result.backupId }), 'info');
    await refreshAfterMutation();
  });
}

async function performRollback(backup) {
  return withBusy(async () => {
    const result = await requestJson('/api/rollback', {
      method: 'POST',
      body: JSON.stringify({ pluginId: backup.pluginId, backupId: backup.backupId }),
    });
    applyMutation(result);
    const item = findItem(backup.pluginId) || {};
    const name = titleOf(item) || backup.pluginId;
    toast(t('toast.rolledBack', { name, version: result?.restoredVersion || backup.version || '' }), 'success');
    await refreshAfterMutation();
  });
}

async function performDeleteBackup(backup) {
  return withBusy(async () => {
    await requestJson(
      `/api/backups/${encodeURIComponent(backup.pluginId)}/${encodeURIComponent(backup.backupId)}`,
      { method: 'DELETE' },
    );
    if (Array.isArray(state.backups)) {
      state.backups = state.backups.filter(
        (entry) => !(entry.pluginId === backup.pluginId && entry.backupId === backup.backupId),
      );
    }
    toast(t('toast.backupDeleted'), 'success');
    renderBackups();
    renderCounts();
  });
}

/* ------------------------------------------------------------------ *
 * Backups view
 * ------------------------------------------------------------------ */

async function loadBackups(force) {
  if (state.backupsLoading) return;
  if (state.backups && !force) {
    renderBackups();
    return;
  }
  state.backupsLoading = true;
  state.backupsError = null;
  renderBackups();
  try {
    const data = await requestJson('/api/backups');
    state.backups = Array.isArray(data?.backups) ? data.backups : [];
  } catch (error) {
    state.backupsError = error;
    state.backups = [];
  } finally {
    state.backupsLoading = false;
    renderBackups();
    renderCounts();
  }
}

function backupReasonLabel(reason) {
  const key = REASON_KEYS[String(reason || '').toLowerCase()];
  return key ? t(key) : reason ? String(reason) : t('backups.reason.unknown');
}

function renderBackups() {
  if (!dom.backupsView) return;
  const list = Array.isArray(state.backups) ? state.backups : [];

  const header = h(
    'div',
    { class: 'backup-summary' },
    h('h2', { text: t('backups.title') }),
    h(
      'span',
      { class: 'chip' },
      t(list.length === 1 ? 'backups.count' : 'backups.countPlural', { count: list.length }),
    ),
    h(
      'button',
      { class: 'btn btn-secondary btn-sm', type: 'button', onclick: () => loadBackups(true) },
      icon('refresh', 14),
      t('btn.refresh'),
    ),
    h('span', { class: 'spacer', style: { flex: '1' } }),
    h('span', { class: 'faint', text: t('backups.sub'), style: { fontSize: '11px' } }),
  );

  const container = h('div', { class: 'section' }, header);

  if (state.backupsLoading && !list.length) {
    container.appendChild(
      h(
        'div',
        { class: 'backups-skeleton' },
        ...Array.from({ length: 4 }, () => h('div', { class: 'sk-line w-100', style: { height: '34px' } })),
      ),
    );
  } else if (!list.length) {
    container.appendChild(
      h(
        'div',
        { class: 'empty' },
        h('div', { class: 'empty-icon' }, icon('database', 22)),
        h('div', { class: 'empty-title', text: t('backups.empty') }),
        h('p', { class: 'empty-body', text: t('backups.emptyBody') }),
      ),
    );
  } else {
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
      const item = findItem(backup.pluginId);
      const title = item ? titleOf(item) : backup.pluginId;
      table.appendChild(
        h(
          'div',
          { class: 'backup-row' },
          h(
            'div',
            { class: 'backup-main' },
            iconBox(backup.pluginId, title, 'backup-icon'),
            h(
              'div',
              { class: 'backup-titles' },
              h('span', { class: 'backup-title', text: title || backup.pluginId }),
              h('span', { class: 'backup-id', text: backup.pluginId }),
            ),
          ),
          h('span', { class: 'backup-cell mono', text: backup.version ? `v${backup.version}` : '—' }),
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
                onclick: () => openRollbackConfirm(backup),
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
                onclick: () => openDeleteBackupConfirm(backup),
              },
              icon('trash', 13),
            ),
          ),
        ),
      );
    }
    container.appendChild(table);
  }

  dom.backupsView.replaceChildren(container);
}

/* ------------------------------------------------------------------ *
 * Settings
 * ------------------------------------------------------------------ */

function fieldBlock(options) {
  const input =
    options.type === 'select'
      ? h(
          'select',
          { class: 'field-select', id: options.id },
          ...(options.choices || []).map((choice) =>
            h('option', { value: choice.value, selected: choice.value === options.value }, choice.label),
          ),
        )
      : h('input', {
          class: `field-input${options.mono ? ' is-mono' : ''}`,
          id: options.id,
          type: options.type || 'text',
          value: options.value ?? '',
          placeholder: options.placeholder || '',
          autocomplete: 'off',
          spellcheck: 'false',
          min: options.min,
          max: options.max,
        });

  return h(
    'div',
    { class: `field${options.full ? ' is-full' : ''}` },
    h('label', { class: 'field-label', for: options.id }, options.label),
    input,
    options.hint ? h('span', { class: 'field-hint', text: options.hint }) : null,
  );
}

function openSettings() {
  if (!state.bootstrap) {
    loadBootstrap().then(() => {
      if (state.bootstrap) openSettings();
      else toast(t('error.NETWORK'), 'error');
    });
    return;
  }

  const bootstrap = state.bootstrap;
  const settings = bootstrap.settings || {};
  const sourceKey = SOURCE_KEYS[bootstrap.pluginsDirSource] || 'settings.sourceDefault';
  const gitOk = Boolean(bootstrap.gitAvailable);
  let clearToken = false;

  const gitBadge = h(
    'span',
    { class: `badge-line ${gitOk ? 'is-ok' : 'is-warn'}` },
    icon(gitOk ? 'check' : 'alert', 11),
    gitOk ? t('settings.gitAvailable', { version: bootstrap.gitVersion || '' }) : t('settings.gitMissing'),
  );

  const envSection = h(
    'section',
    { class: 'section' },
    h('div', { class: 'section-label' }, icon('folder', 12), t('settings.envTitle')),
    kvList([
      { label: t('settings.pluginsDir'), value: bootstrap.pluginsDir || '—', mono: true },
      { label: t('settings.pluginsDirSource'), value: t(sourceKey) },
    ]),
    h(
      'div',
      { class: 'inline-row', style: { marginTop: '8px' } },
      gitBadge,
      h('span', { class: 'field-hint', text: gitOk ? t('settings.gitHintOn') : t('settings.gitHintOff') }),
    ),
  );

  const customDirField = fieldBlock({
    id: 'settings-custom-dir',
    label: t('settings.customDir'),
    value: settings.customPluginsDir || '',
    placeholder: bootstrap.pluginsDir || '',
    hint: t('settings.customDirHint'),
    mono: true,
    full: true,
  });

  const methodField = fieldBlock({
    id: 'settings-method',
    label: t('settings.downloadMethod'),
    type: 'select',
    value: settings.downloadMethod || 'auto',
    choices: [
      { value: 'auto', label: t('settings.method.auto') },
      { value: 'git', label: t('settings.method.git') },
      { value: 'api', label: t('settings.method.api') },
    ],
  });

  const maxBackupsField = fieldBlock({
    id: 'settings-max-backups',
    label: t('settings.maxBackups'),
    type: 'number',
    value: settings.maxBackupsPerPlugin ?? 5,
    min: 1,
    max: 20,
    hint: t('settings.maxBackupsHint'),
  });

  const rawBaseField = fieldBlock({
    id: 'settings-raw-base',
    label: t('settings.rawBaseUrl'),
    value: settings.rawBaseUrl || '',
    placeholder: 'https://raw.githubusercontent.com/…',
    hint: t('settings.rawBaseUrlHint'),
    mono: true,
    full: true,
  });

  const gitCloneField = fieldBlock({
    id: 'settings-git-clone',
    label: t('settings.gitCloneUrl'),
    value: settings.gitCloneUrl || '',
    placeholder: 'https://github.com/owner/repo.git',
    hint: t('settings.gitCloneUrlHint'),
    mono: true,
    full: true,
  });

  const apiBaseField = fieldBlock({
    id: 'settings-api-base',
    label: t('settings.apiBaseUrl'),
    value: settings.apiBaseUrl || '',
    placeholder: 'https://api.github.com/repos/owner/repo',
    hint: t('settings.apiBaseUrlHint'),
    mono: true,
    full: true,
  });

  const tokenInput = h('input', {
    class: 'field-input is-mono',
    id: 'settings-token',
    type: 'password',
    value: '',
    placeholder: t('settings.tokenPlaceholder'),
    autocomplete: 'new-password',
    spellcheck: 'false',
  });

  const tokenState = h('span', {
    class: 'field-hint',
    text: settings.hasGithubToken ? t('settings.tokenSaved') : t('settings.tokenNone'),
  });

  const clearTokenButton = settings.hasGithubToken
    ? h(
        'button',
        {
          class: 'btn btn-secondary btn-sm',
          type: 'button',
          onclick: () => {
            clearToken = true;
            tokenInput.value = '';
            tokenInput.disabled = true;
            tokenState.textContent = t('settings.tokenClearQueued');
            clearTokenButton.disabled = true;
          },
        },
        icon('trash', 13),
        t('settings.tokenClear'),
      )
    : null;

  const tokenSection = h(
    'section',
    { class: 'section' },
    h('div', { class: 'section-label' }, icon('key', 12), t('settings.tokenTitle')),
    h(
      'div',
      { class: 'field is-full' },
      h('label', { class: 'field-label', for: 'settings-token' }, t('settings.token')),
      tokenInput,
      tokenState,
    ),
    clearTokenButton
      ? h('div', { class: 'inline-row', style: { marginTop: '7px' } }, clearTokenButton)
      : h('span', { class: 'field-hint', text: t('settings.tokenKeep') }),
  );

  const cacheSection = h(
    'section',
    { class: 'section' },
    h('div', { class: 'section-label' }, icon('database', 12), t('settings.cacheTitle')),
    h(
      'div',
      { class: 'inline-row' },
      h(
        'button',
        {
          class: 'btn btn-secondary btn-sm',
          type: 'button',
          onclick: async (event) => {
            const button = event.currentTarget;
            button.disabled = true;
            try {
              await requestJson('/api/cache/clear', { method: 'POST' });
              toast(t('toast.cacheCleared'), 'success');
            } catch (error) {
              toastError(error);
            } finally {
              button.disabled = false;
            }
          },
        },
        icon('refresh', 13),
        t('settings.clearCache'),
      ),
      h('span', { class: 'field-hint', text: t('settings.cacheHint') }),
    ),
  );

  const saveButton = h('button', { class: 'btn btn-primary', type: 'button' }, t('btn.save'));
  const cancelButton = h(
    'button',
    { class: 'btn btn-secondary', type: 'button', onclick: () => entry.close() },
    t('btn.cancel'),
  );

  const bodyNodes = [
    h('p', { class: 'modal-sub', text: t('settings.sub') }),
    envSection,
    h(
      'section',
      { class: 'section' },
      h('div', { class: 'section-label' }, icon('download', 12), t('settings.downloadTitle')),
      h(
        'div',
        { class: 'form-grid' },
        customDirField,
        methodField,
        maxBackupsField,
        rawBaseField,
        gitCloneField,
        apiBaseField,
      ),
    ),
    tokenSection,
    cacheSection,
  ];

  const entry = openModal({
    title: t('settings.title'),
    bodyNodes,
    footerNodes: [cancelButton, h('span', { class: 'spacer' }), saveButton],
    wide: true,
  });

  saveButton.addEventListener('click', async () => {
    const maxBackups = Number(document.getElementById('settings-max-backups')?.value ?? 0);
    if (!Number.isFinite(maxBackups) || maxBackups < 1 || maxBackups > 20) {
      toast(t('settings.invalidNumber'), 'error');
      return;
    }
    const urls = {
      rawBaseUrl: document.getElementById('settings-raw-base')?.value.trim() || '',
      gitCloneUrl: document.getElementById('settings-git-clone')?.value.trim() || '',
      apiBaseUrl: document.getElementById('settings-api-base')?.value.trim() || '',
    };
    for (const key of Object.keys(urls)) {
      if (urls[key] && !/^https?:\/\//i.test(urls[key])) {
        toast(t('settings.invalidUrl'), 'error');
        return;
      }
    }

    const payload = {
      customPluginsDir: document.getElementById('settings-custom-dir')?.value.trim() || '',
      downloadMethod: document.getElementById('settings-method')?.value || 'auto',
      rawBaseUrl: urls.rawBaseUrl,
      gitCloneUrl: urls.gitCloneUrl,
      apiBaseUrl: urls.apiBaseUrl,
      maxBackupsPerPlugin: Math.round(maxBackups),
    };
    const token = tokenInput.value.trim();
    if (token) payload.githubToken = token;
    if (clearToken) payload.clearGithubToken = true;

    saveButton.disabled = true;
    cancelButton.disabled = true;
    const originalLabel = saveButton.textContent;
    saveButton.textContent = t('btn.saving');
    const prevCustomDir = settings.customPluginsDir || '';
    const prevRawBase = settings.rawBaseUrl || '';
    try {
      const response = await requestJson('/api/settings', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      const next = response && response.settings ? response : response?.bootstrap || response;
      if (next && typeof next === 'object' && (next.settings || next.pluginsDir)) applyBootstrap(next);
      toast(t('toast.settingsSaved'), 'success');
      if (clearToken) toast(t('toast.tokenCleared'), 'info');
      entry.close();
      renderBanner();
      renderStatusBar();
      const nextSettings = state.bootstrap?.settings || {};
      const dirChanged = (nextSettings.customPluginsDir || '') !== prevCustomDir;
      const rawChanged = (nextSettings.rawBaseUrl || '') !== prevRawBase;
      if (rawChanged) {
        loadCatalog(true);
      } else if (dirChanged) {
        loadCatalog(false, { silent: true });
      }
      if (dirChanged) {
        loadBackups(true);
      }
    } catch (error) {
      toastError(error);
      saveButton.disabled = false;
      cancelButton.disabled = false;
      saveButton.textContent = originalLabel;
    }
  });
}

/* ------------------------------------------------------------------ *
 * Global render
 * ------------------------------------------------------------------ */

function renderAll() {
  applyStaticTranslations();
  renderLangButton();
  renderThemeButton();
  renderTabs();
  renderCounts();
  renderFilterPills();
  // Both views are refreshed so a language switch never leaves a hidden view stale.
  renderGrid();
  renderBackups();
  renderBanner();
  renderStatusBar();
  if (state.selected) renderDrawer();
}

/* ------------------------------------------------------------------ *
 * Events & boot
 * ------------------------------------------------------------------ */

function cacheDom() {
  dom.banner = document.getElementById('restart-banner');
  dom.bannerPending = document.getElementById('banner-pending');
  dom.search = document.getElementById('search');
  dom.searchClear = document.getElementById('search-clear');
  dom.sync = document.getElementById('btn-sync');
  dom.popout = document.getElementById('btn-popout');
  dom.langBtn = document.getElementById('btn-lang');
  dom.themeBtn = document.getElementById('btn-theme');
  dom.settings = document.getElementById('btn-settings');
  dom.openPlugins = document.getElementById('btn-open-plugins');
  dom.dismissBanner = document.getElementById('btn-dismiss-banner');
  dom.tabs = document.getElementById('tabs');
  dom.tabsHint = document.getElementById('tabs-hint');
  dom.categoryPills = document.getElementById('category-pills');
  dom.permPills = document.getElementById('perm-pills');
  dom.catalogView = document.getElementById('catalog-view');
  dom.backupsView = document.getElementById('backups-view');
  dom.grid = document.getElementById('grid');
  dom.skeleton = document.getElementById('skeleton');
  dom.empty = document.getElementById('empty');
  dom.statusDot = document.getElementById('status-dot');
  dom.statusSync = document.getElementById('status-sync');
  dom.statusCache = document.getElementById('status-cache');
  dom.statusStale = document.getElementById('status-stale');
  dom.statusStats = document.getElementById('status-stats');
  dom.drawer = document.getElementById('drawer');
  dom.overlay = document.getElementById('drawer-overlay');
  dom.modalRoot = document.getElementById('modal-root');
  dom.toastRoot = document.getElementById('toast-root');
}

function wireEvents() {
  let searchTimer = 0;
  dom.search.addEventListener('input', () => {
    state.query = dom.search.value;
    dom.searchClear.hidden = !state.query;
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      saveView();
      renderGrid();
    }, 170);
  });

  dom.search.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state.query) {
      event.stopPropagation();
      state.query = '';
      dom.search.value = '';
      dom.searchClear.hidden = true;
      saveView();
      renderGrid();
    }
  });

  dom.searchClear.addEventListener('click', () => {
    state.query = '';
    dom.search.value = '';
    dom.searchClear.hidden = true;
    dom.search.focus();
    saveView();
    renderGrid();
  });

  dom.sync.addEventListener('click', async () => {
    if (state.loading) return;
    await loadCatalog(true);
  });

  dom.popout.addEventListener('click', () => {
    togglePopout();
  });

  dom.langBtn.addEventListener('click', () => {
    setLanguage(state.lang === 'zh-Hans' ? 'en' : 'zh-Hans', true);
  });

  dom.themeBtn.addEventListener('click', () => {
    setTheme(state.theme === 'dark' ? 'light' : 'dark', true);
  });

  dom.settings.addEventListener('click', () => openSettings());

  dom.openPlugins.addEventListener('click', () => {
    openPluginsPage();
  });

  dom.dismissBanner.addEventListener('click', async () => {
    state.bannerDismissed = true;
    renderBanner();
    try {
      await requestJson('/api/restart-banner/dismiss', { method: 'POST' });
      toast(t('banner.dismissed'), 'info');
    } catch {
      /* the banner stays hidden for this session either way */
    }
  });

  dom.tabs.addEventListener('click', (event) => {
    const button = event.target.closest('[data-tab]');
    if (!button) return;
    selectTab(button.getAttribute('data-tab'));
  });

  dom.overlay.addEventListener('click', () => closeDrawer());

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (modalStack.length) {
      modalStack[modalStack.length - 1].close();
      return;
    }
    if (state.selected) closeDrawer();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      saveView();
      savePrefs();
    }
  });

  window.addEventListener('pagehide', () => {
    saveView();
    savePrefs();
  });
}

function boot() {
  cacheDom();
  loadView();
  loadPrefs();
  i18n.setLanguage(state.lang);
  document.documentElement.lang = state.lang;
  document.documentElement.dataset.theme = state.theme;
  if (dom.search) {
    dom.search.value = state.query;
    dom.searchClear.hidden = !state.query;
  }

  applyStaticTranslations();
  renderLangButton();
  renderThemeButton();
  renderTabs();
  renderFilterPills();
  renderSkeleton(true);
  renderBanner();
  renderStatusBar();
  wireEvents();
  initHostBridge();

  loadBootstrap();
  loadCatalog(true, { silent: true });
  loadBackups(false);
}

boot();
