import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { normalizeTabs, openTab, closeTab, pushRecent, activeAfterClose } = require('../miniapp/client/tabs.js');

test('normalizes tab lists by dropping invalid and duplicate entries', () => {
  assert.deepEqual(normalizeTabs(['a.js', 'a.js', '', '../x', 'b.js'], 12), ['a.js', 'b.js']);
  assert.deepEqual(normalizeTabs('nope', 12), []);
});

test('opening a tab moves it to the end and caps the list', () => {
  assert.deepEqual(openTab(['a.js', 'b.js'], 'a.js', 12), ['b.js', 'a.js']);
  const capped = openTab(['a.js', 'b.js', 'c.js'], 'd.js', 3);
  assert.deepEqual(capped, ['b.js', 'c.js', 'd.js']);
});

test('closing a tab picks the neighbour as next active', () => {
  assert.deepEqual(closeTab(['a.js', 'b.js', 'c.js'], 'b.js'), ['a.js', 'c.js']);
  assert.equal(activeAfterClose(['a.js', 'b.js', 'c.js'], 'b.js'), 'c.js');
  assert.equal(activeAfterClose(['a.js', 'b.js'], 'b.js'), 'a.js');
  assert.equal(activeAfterClose(['a.js'], 'a.js'), null);
});

test('recent files keep the newest first and drop duplicates', () => {
  assert.deepEqual(pushRecent(['b.js', 'a.js'], 'a.js', 50), ['a.js', 'b.js']);
  const capped = pushRecent(['a.js', 'b.js'], 'c.js', 2);
  assert.deepEqual(capped, ['c.js', 'a.js']);
});
