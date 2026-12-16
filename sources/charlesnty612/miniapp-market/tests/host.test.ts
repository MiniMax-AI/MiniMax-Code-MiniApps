import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { connectHost } from '../src/client/host.js';

type Display = { theme: string; language: string };
type Mode = { mode: 'inline' | 'window' };

// The 3.1.20+ public page API injects window.miniapp. Exercise the
// contract without the deprecated window.mcode shell or a real UI.
test('host preferences and docking use the public bridge and discard late initial reads', async t => {
  const modes: string[] = [];
  const preferences: Display[] = [];
  let onDisplay!: (value: Display) => void;
  let onMode!: (value: Mode) => void;
  let disposed = 0;
  const updates: string[] = [];
  const disposable = () => ({ dispose() { disposed++; } });
  const miniapp = {
    host: {
      ui: {
        getState: async () => ({ theme: 'light', language: 'zh-Hans' }),
        subscribe(next: typeof onDisplay) { onDisplay = next; return disposable(); },
      },
    },
    window: {
      getState: async () => ({ mode: 'inline' }),
      onDidChangeState(next: typeof onMode) { onMode = next; return disposable(); },
      async update(state: Mode) { updates.push(state.mode); return state; },
    },
  };
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { miniapp } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'window', original);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  const bridge = connectHost({
    onUI: value => preferences.push(value),
    onMode: mode => modes.push(mode),
  });
  assert.equal(bridge.canPopout, true);
  onDisplay({ theme: 'dark', language: 'en' });
  onMode({ mode: 'window' });
  await setImmediate();
  assert.deepEqual(preferences, [{ theme: 'dark', language: 'en' }]);
  assert.deepEqual(modes, ['window']);
  bridge.togglePopout();
  assert.deepEqual(updates, ['inline']);
  await setImmediate();
  assert.deepEqual(modes, ['window', 'inline']);
  bridge.dispose();
  assert.equal(disposed, 2);
  onDisplay({ theme: 'light', language: 'zh-Hans' });
  onMode({ mode: 'window' });
  assert.equal(preferences.length, 1);
  assert.equal(modes.length, 2);
});
