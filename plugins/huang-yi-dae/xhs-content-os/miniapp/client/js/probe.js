import { APP_VERSION } from './version.js';

function applyHostTheme(theme) {
  if (theme === 'light' || theme === 'dark') {
    document.documentElement.dataset.theme = theme;
  }
}

function initHostThemeSync(probeState) {
  const hostUi = window.miniapp?.host?.ui;
  if (!hostUi) return;

  if (typeof hostUi.subscribe === 'function') {
    const subscription = hostUi.subscribe(
      (uiState) => {
        if (uiState && typeof uiState === 'object') {
          applyHostTheme(uiState.theme);
          probeState.theme = uiState.theme || '';
          probeState.language = uiState.language || '';
          probeState.hostUiSubscribed = true;
        }
      },
      {
        onError(error) {
          probeState.hostUiError = error?.code || 'unknown';
        },
      },
    );
    window.addEventListener('pagehide', () => subscription?.dispose?.(), { once: true });
    return;
  }

  if (typeof hostUi.getState === 'function') {
    hostUi.getState().then(
      (uiState) => {
        if (uiState && typeof uiState === 'object') {
          applyHostTheme(uiState.theme);
          probeState.theme = uiState.theme || '';
          probeState.language = uiState.language || '';
        }
      },
      (error) => {
        probeState.hostUiError = error?.code || 'unknown';
      },
    );
  }
}

function isProbeEnabled() {
  if (window.__XHS_ENABLE_PROBE__ === true) return true;
  try {
    return new URLSearchParams(window.location.search).get('probe') === '1';
  } catch {
    return false;
  }
}

export function initModuleProbe() {
  if (window.__xhsModuleProbe) return window.__xhsModuleProbe;
  const cssProbeValue = getComputedStyle(document.documentElement)
    .getPropertyValue('--probe-css-loaded')
    .trim();

  const probeState = {
    ok: true,
    version: APP_VERSION,
    esmLoaded: true,
    relativeImportLoaded: Boolean(APP_VERSION),
    cssLoaded: cssProbeValue === '1',
    hostUiSubscribed: false,
    hostUiError: '',
    theme: document.documentElement.dataset.theme || '',
    language: '',
    checkedAt: new Date().toISOString(),
  };

  initHostThemeSync(probeState);

  // 正式环境不向 window 暴露调试探针；仅测试脚本或显式 ?probe=1 时挂载。
  if (isProbeEnabled()) {
    window.__xhsModuleProbe = probeState;
    document.documentElement.dataset.moduleProbe = probeState.cssLoaded ? 'ok' : 'esm-only';
  }
  return probeState;
}
