import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PENDING_KEY, UNDO_MS, decodePending, encodePending, pendingLeft } from '../miniapp/client/pending.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');

test('the pending removal queue round-trips through storage', () => {
  const queue = new Map([
    ['r-1', { until: 1000 }],
    ['r-2', { until: 2000 }],
  ]);
  assert.deepEqual(decodePending(encodePending(queue)), [
    { id: 'r-1', until: 1000 },
    { id: 'r-2', until: 2000 },
  ]);
});

test('a queue that cannot be read is dropped rather than guessed at', () => {
  assert.deepEqual(decodePending(''), []);
  assert.deepEqual(decodePending('not json'), []);
  assert.deepEqual(decodePending('{"id":"r-1"}'), []);
  assert.deepEqual(decodePending('[{"until":1000}]'), []);
  assert.deepEqual(decodePending('[{"id":"r-1","until":"soon"}]'), [{ id: 'r-1', until: 0 }]);
});

test('the undo window keeps its length and never runs backwards', () => {
  assert.equal(UNDO_MS, 8000);
  assert.equal(pendingLeft(1000, 500), 500);
  assert.equal(pendingLeft(1000, 1000), 0);
  assert.equal(pendingLeft(500, 1000), 0);
});

test('every client file is served by the server', () => {
  const server = read('miniapp/node/server.mjs');
  const served = new Set([...server.matchAll(/'\/assets\/([^']+)':/g)].map((m) => m[1]));
  const files = readdirSync(join(root, 'miniapp/client')).filter((f) => f !== 'index.html');
  const missing = files.filter((f) => !served.has(f));
  const stale = [...served].filter((f) => !files.includes(f));
  assert.deepEqual(missing, [], `client files the server does not serve: ${missing.join(', ')}`);
  assert.deepEqual(stale, [], `served client files that are gone: ${stale.join(', ')}`);
});

test('the page keeps the queue where a reload can find it', () => {
  const app = read('miniapp/client/app.js');
  assert.match(app, /sessionStorage\.setItem\(PENDING_KEY, encodePending\(state\.pendingRemoval\)\)/);
  assert.match(app, /decodePending\(sessionStorage\.getItem\(PENDING_KEY\)\)/);
  assert.match(read('miniapp/client/pending.js'), /export const PENDING_KEY = 'rr-pending-removals';/);
  // The boot path restores the queue after the state is loaded and before the
  // route is applied, so the repository stays hidden and the DELETE still runs.
  const boot = app.slice(app.lastIndexOf('(async () => {'));
  assert.ok(boot.indexOf('await loadState();') < boot.indexOf('resumePendingRemovals();'));
  assert.ok(boot.indexOf('resumePendingRemovals();') < boot.indexOf('await applyRoute();'));
});
