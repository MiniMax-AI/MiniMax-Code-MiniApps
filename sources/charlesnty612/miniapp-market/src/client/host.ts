import type { MiniAppHostUIState, MiniAppWindowDisposable, MiniAppWindowState } from '../../miniapp/client/client-api.ts';
import { toastError } from './ui.js';

export function connectHost({
  onUI, onMode,
}: {
  onUI: (state: MiniAppHostUIState) => void;
  onMode: (mode: MiniAppWindowState['mode']) => void;
}) {
  const host = window.miniapp;
  const ui = host?.host?.ui;
  const windowHandle = host?.window;
  const disposables: MiniAppWindowDisposable[] = [];
  let active = true;
  let mode: MiniAppWindowState['mode'] = 'inline';
  let uiRevision = 0;
  let windowRevision = 0;

  const display = (state: MiniAppHostUIState) => { if (active) onUI(state); };
  const updateMode = (state: MiniAppWindowState) => {
    if (!active || (state.mode !== 'window' && state.mode !== 'inline')) return;
    mode = state.mode;
    onMode(mode);
  };
  try {
    const subscription = ui?.subscribe?.(state => {
      uiRevision++;
      display(state);
    }, { onError: () => {} });
    if (subscription) disposables.push(subscription);
  } catch { /* Older Host. */ }
  const initialUI = uiRevision;
  void ui?.getState?.().then(state => {
    if (uiRevision === initialUI) display(state);
  }).catch(() => {});

  try {
    const subscription = windowHandle?.onDidChangeState?.(state => {
      windowRevision++;
      updateMode(state);
    });
    if (subscription) disposables.push(subscription);
  } catch { /* Older Host. */ }
  const initialWindow = windowRevision;
  void windowHandle?.getState?.().then(state => {
    if (windowRevision === initialWindow) updateMode(state);
  }).catch(() => {});

  return {
    canPopout: typeof windowHandle?.update === 'function',
    togglePopout() {
      if (!windowHandle?.update) return;
      const revision = ++windowRevision;
      // Invoke directly within the click. Fetching state first can lose activation.
      void windowHandle.update({ mode: mode === 'window' ? 'inline' : 'window' })
        .then(state => { if (revision === windowRevision) updateMode(state); })
        .catch(toastError);
    },
    dispose() {
      active = false;
      for (const subscription of disposables) {
        try { subscription.dispose(); } catch { /* The Host may have closed. */ }
      }
    },
  };
}
