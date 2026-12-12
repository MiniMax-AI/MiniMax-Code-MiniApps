/**
 * Theme controller.
 *
 * Primary signal: the host UI state exposed by the Mini App bridge
 * (window.miniapp.host.ui). That is the host application's own appearance
 * setting, so a change there switches this app immediately. The package needs
 * MiniMax Code 3.1.20 or later, so the legacy alias is not used.
 * Fallback: prefers-color-scheme, for when the page is opened outside the
 * host (for example directly at the runtime URL) and no bridge exists.
 * Manual override: stored in localStorage only; nothing is sent to the server.
 *
 * Only colour/layout is driven from here. Terminal and remote-desktop canvases
 * stay on a fixed dark ground in both themes for legibility.
 */

const STORAGE_KEY = 'airterm.theme';
const MODES = ['auto', 'dark', 'light'];
const listeners = new Set();

let mode = 'auto';
let hostTheme = null;
let resolved = 'dark';
let source = 'fallback';
let mediaBound = false;
let hostBound = false;

// Whether the host bridge answered: 'modern' | null.
// Exposed for verification so the answer is observable, not assumed.
let bridgeKind = null;

function bridgeUi() {
  // Current namespace first: window.miniapp.* is the supported API.
  try {
    const modern = window.miniapp;
    if (modern && modern.host && modern.host.ui) {
      bridgeKind = 'modern';
      return modern.host.ui;
    }
  } catch (error) { /* no bridge at all */ }
  bridgeKind = null;
  return null;
}

function readStoredMode() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return MODES.includes(raw) ? raw : 'auto';
  } catch (error) {
    return 'auto';
  }
}

function storeMode(value) {
  try { localStorage.setItem(STORAGE_KEY, value); } catch (error) { /* storage disabled */ }
}

function systemTheme() {
  try {
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  } catch (error) {
    return 'dark';
  }
}

function resolve() {
  if (mode === 'dark' || mode === 'light') {
    return { value: mode, from: 'manual' };
  }
  if (hostTheme === 'dark' || hostTheme === 'light') {
    return { value: hostTheme, from: 'host' };
  }
  return { value: systemTheme(), from: 'system' };
}

function apply() {
  const next = resolve();
  const changed = next.value !== resolved || next.from !== source;
  resolved = next.value;
  source = next.from;
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.style.colorScheme = resolved;
  if (changed) {
    for (const listener of listeners) {
      try { listener({ theme: resolved, source, mode }); } catch (error) { /* ignore */ }
    }
  }
  return resolved;
}

function bindSystem() {
  if (mediaBound) return;
  try {
    const query = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = () => apply();
    if (typeof query.addEventListener === 'function') query.addEventListener('change', onChange);
    else if (typeof query.addListener === 'function') query.addListener(onChange);
    mediaBound = true;
  } catch (error) { /* no media query support */ }
}

async function bindHost() {
  const ui = bridgeUi();
  if (!ui) return false;
  try {
    const state = await ui.getState();
    if (state && (state.theme === 'dark' || state.theme === 'light')) {
      hostTheme = state.theme;
      apply();
    }
  } catch (error) { /* fall through to system */ }
  if (hostBound) return true;
  try {
    if (typeof ui.subscribe === 'function') {
      ui.subscribe((state) => {
        if (state && (state.theme === 'dark' || state.theme === 'light')) {
          hostTheme = state.theme;
          apply();
        }
      });
      hostBound = true;
    }
  } catch (error) { /* keep the current signal */ }
  return hostTheme !== null;
}

export const theme = {
  mode: () => mode,
  current: () => resolved,
  source: () => source,
  hostTheme: () => hostTheme,
  systemTheme,
  hasHostSignal: () => Boolean(bridgeUi()),
  bridge: () => bridgeKind,
  setMode(value) {
    const next = MODES.includes(value) ? value : 'auto';
    mode = next;
    storeMode(next);
    apply();
    return resolved;
  },
  subscribe(listener) {
    listeners.add(listener);
    try { listener({ theme: resolved, source, mode }); } catch (error) { /* ignore */ }
    return () => listeners.delete(listener);
  },
};

export function initTheme() {
  mode = readStoredMode();
  apply();
  bindSystem();
  void bindHost();
  return resolved;
}
