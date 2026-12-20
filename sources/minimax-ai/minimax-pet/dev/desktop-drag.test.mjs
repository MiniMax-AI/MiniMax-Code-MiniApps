import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('F-22af33 / F-7712d9: Windows native drag helper binds window lookup to its owning ancestor process tree', async () => {
  const script = await readFile(new URL('../miniapp/node/desktop-drag.ps1', import.meta.url), 'utf8');
  assert.equal(/\bFindWindow\s*\(/u.test(script), false,
    'must not use global FindWindow which stops at the first Z-order window of another client');
  assert.equal(/\bFindWindowEx\s*\(/u.test(script), true,
    'must enumerate candidate Chrome_WidgetWin_1 windows with FindWindowEx');
  assert.equal(/\bCreateToolhelp32Snapshot\b/u.test(script), true,
    'must inspect OS process parent links to bind to the owning client process tree');
  assert.equal(/StartTime/u.test(script), true,
    'must verify ancestor StartTime ordering against PID reuse');
  assert.equal(/matched != IntPtr\.Zero/u.test(script), true,
    'ambiguous multiple pet windows in the same ancestor tree must abort native drag and fall back to Host win.update');
});
