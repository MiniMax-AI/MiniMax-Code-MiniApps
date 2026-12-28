import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { packageRoot } from './helpers.mjs';
import { createUndoBuffer } from '../miniapp/node/undo.mjs';

test('the buffer holds at most the configured number of reports and drops the oldest first', () => {
  const buffer = createUndoBuffer({ maxEntries: 200 });
  for (let index = 0; index < 201; index += 1) buffer.put(`id-${index}`, { text: '{}' });
  assert.equal(buffer.size(), 200);
  assert.equal(buffer.has('id-0'), false, 'the first report put in is gone');
  assert.equal(buffer.has('id-1'), true);
  assert.equal(buffer.has('id-200'), true, 'the newest report is still there');
  buffer.dispose();
});

test('the buffer keeps to its text budget and the newest report stays restorable', () => {
  const buffer = createUndoBuffer({ maxEntries: 200, maxChars: 10 });
  buffer.put('a', { text: 'aaaaaa' });
  buffer.put('b', { text: 'bbbbbb' });
  assert.equal(buffer.has('a'), false, 'the older report was dropped to stay within the budget');
  assert.deepEqual(buffer.take('b'), { id: 'b', text: 'bbbbbb', favorite: false, favoritedAt: null });
  assert.equal(buffer.has('b'), false, 'taking a record removes it');
  buffer.put('c', { text: 'c'.repeat(11) });
  assert.equal(buffer.has('c'), false, 'a report larger than the whole budget is not held');
  buffer.dispose();
});

test('a record stops being restorable when the window has passed', () => {
  let now = 1_000;
  const buffer = createUndoBuffer({ windowMs: 50, now: () => now });
  buffer.put('a', { text: '{}', favorite: true, favoritedAt: '2026-01-01T00:00:00.000Z' });
  assert.deepEqual(buffer.peek('a'), { id: 'a', text: '{}', favorite: true, favoritedAt: '2026-01-01T00:00:00.000Z' });
  assert.equal(buffer.peek('a').hasOwnProperty('expiresAt'), false);
  now += 50;
  assert.equal(buffer.has('a'), false);
  assert.equal(buffer.peek('a'), undefined);
  assert.equal(buffer.take('a'), undefined);
  assert.equal(buffer.size(), 0);
  buffer.dispose();
});

test('a batch is taken at one instant, or every record stays put', (t) => {
  let clock = 0;
  let reads = 0;
  const buffer = createUndoBuffer({ now: () => { reads += 1; return clock++; } });
  t.after(() => buffer.dispose());
  buffer.put('a', { text: 'alpha' });
  buffer.put('b', { text: 'beta' });
  clock = 59_999;
  reads = 0;
  // At the first read both records are valid. A second read would expire a.
  const records = buffer.takeMany(['b', 'a']);
  assert.equal(reads, 1);
  assert.deepEqual(records.map(({ id, text }) => [id, text]), [['b', 'beta'], ['a', 'alpha']]);
  assert.equal(buffer.size(), 0);

  clock = 0;
  buffer.put('older', { text: 'first' });
  clock = 5_000;
  buffer.put('newer', { text: 'second' });
  clock = 60_000;
  reads = 0;
  assert.equal(buffer.takeMany(['newer', 'older']), null);
  assert.equal(reads, 1);
  assert.equal(buffer.takeMany(['newer', 'missing']), null);
  assert.equal(buffer.take('newer').text, 'second');
});

test('putting the same id again replaces the earlier record', () => {
  const buffer = createUndoBuffer({ maxEntries: 200 });
  buffer.put('a', { text: 'first' });
  buffer.put('a', { text: 'second' });
  assert.equal(buffer.size(), 1);
  assert.equal(buffer.take('a').text, 'second');
  buffer.dispose();
});

test('the sweep timer never keeps the process alive and dispose stops it', () => {
  const source = readFileSync(path.join(packageRoot, 'miniapp', 'node', 'undo.mjs'), 'utf8');
  assert.match(source, /\.unref\(\)/u);
  assert.match(source, /clearInterval\(timer\)/u);
  const buffer = createUndoBuffer({ windowMs: 1_000 });
  buffer.put('a', { text: '{}' });
  buffer.clear();
  assert.equal(buffer.size(), 0, 'clear forgets every report');
  buffer.put('b', { text: '{}' });
  buffer.dispose();
  assert.equal(buffer.size(), 0, 'dispose forgets every report');
  assert.equal(buffer.has('b'), false);
  buffer.dispose();
});
