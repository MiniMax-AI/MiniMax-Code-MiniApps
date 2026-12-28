import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEFAULT_RETENTION, UNDO_VISIBLE_MS, filterHistory, formatScanTime, normalizeRetention, paginate, retentionOptions } from '../miniapp/client/history-view.js';

const entries = [
  { id: 'd1', kind: 'directory', inputPath: '/packages/alpha', root: '/packages/alpha', scannedAt: '2026-01-01' },
  { id: 'z1', kind: 'zip', inputPath: '/downloads/beta.zip', root: '/downloads/beta.zip', scannedAt: '2026-01-02' },
  { id: 'g1', kind: 'github', inputPath: 'https://github.com/acme/widgets', canonicalUrl: 'https://github.com/acme/widgets', root: '/tmp/g1', scannedAt: '2026-01-03' },
  { id: 'g2', kind: 'github', inputPath: 'https://github.com/acme/widgets/tree/main', canonicalUrl: 'https://github.com/acme/widgets/tree/main', root: '/tmp/g2', scannedAt: '2026-01-04' },
];

test('history search matches the input path, canonical URL or root and filters by source', () => {
  assert.deepEqual(filterHistory(entries).map((entry) => entry.id), ['d1', 'z1', 'g1', 'g2']);
  assert.deepEqual(filterHistory(entries, { q: '  ALPHA  ' }).map((entry) => entry.id), ['d1']);
  assert.deepEqual(filterHistory(entries, { q: 'acme/widgets' }).map((entry) => entry.id), ['g1', 'g2']);
  assert.deepEqual(filterHistory(entries, { q: '/tmp/g1' }).map((entry) => entry.id), ['g1']);
  assert.deepEqual(filterHistory(entries, { source: 'github' }).map((entry) => entry.id), ['g1', 'g2']);
  assert.deepEqual(filterHistory(entries, { q: 'beta', source: 'directory' }), []);
  assert.deepEqual(filterHistory(entries, { q: 'missing' }), []);
});

test('pagination defaults to 10, clamps out-of-range pages and keeps at least one page', () => {
  const items = Array.from({ length: 25 }, (_, index) => index);
  const first = paginate(items);
  assert.deepEqual(first, { entries: items.slice(0, 10), total: 25, page: 1, pageSize: 10, totalPages: 3 });
  const second = paginate(items, 2);
  assert.deepEqual(second.entries, items.slice(10, 20));
  const last = paginate(items, 99);
  assert.equal(last.page, 3);
  assert.deepEqual(last.entries, items.slice(20));
  for (const invalid of [0, -1, 1.5, Number.NaN]) assert.equal(paginate(items, invalid).page, 1);
  assert.equal(paginate(items, 2, 0).pageSize, 10);
  assert.deepEqual(paginate([], 99), { entries: [], total: 0, page: 1, pageSize: 10, totalPages: 1 });
});

test('retention options are exactly 10, 30 and 100 and invalid values fall back to 30', () => {
  assert.deepEqual(retentionOptions, [10, 30, 100]);
  assert.equal(DEFAULT_RETENTION, 30);
  for (const value of [10, 30, 100, '10', '100']) assert.equal(normalizeRetention(value), Number(value));
  for (const value of [undefined, null, '', '50', 50, 0, -1, true, {}]) assert.equal(normalizeRetention(value), 30);
});

/* ---------------- 1.0.3 ---------------- */

const dated = [
  { id: 'late', kind: 'directory', inputPath: '/pkg/late', root: '/pkg/late', scannedAt: '2026-12-26T15:59:59.000Z' },
  { id: 'next', kind: 'directory', inputPath: '/pkg/next', root: '/pkg/next', scannedAt: '2026-12-26T16:00:00.000Z', favorite: true },
  { id: 'star', kind: 'zip', inputPath: '/downloads/star.zip', root: '/downloads/star.zip', scannedAt: '2026-12-20T00:00:00.000Z', favorite: true },
  { id: 'old', kind: 'github', inputPath: 'https://github.com/acme/old', canonicalUrl: 'https://github.com/acme/old', root: '/tmp/old', scannedAt: '2000-01-01T00:00:00.000Z' },
];

test('history narrows by day in the machine time zone, both days included', () => {
  const previousTz = process.env.TZ;
  process.env.TZ = 'Asia/Shanghai';
  try {
    const ids = (options) => filterHistory(dated, options).map((entry) => entry.id);
    assert.deepEqual(ids({ from: '2026-12-27', to: '2026-12-27' }), ['next']);
    assert.deepEqual(ids({ from: '2026-12-26', to: '2026-12-26' }), ['late']);
    assert.deepEqual(ids({ from: '2026-12-21' }), ['late', 'next']);
    assert.deepEqual(ids({ to: '2026-12-25' }), ['star', 'old']);
    assert.deepEqual(ids({ from: '2000-01-01', to: '2999-01-01' }), ['late', 'next', 'star', 'old']);
    // The server refuses these; nothing matches on the page either.
    assert.deepEqual(ids({ from: '2026-03-02', to: '2026-03-01' }), []);
    for (const bad of ['2026-13-45', '20260101', 'abc', '2026-02-30']) {
      assert.deepEqual(ids({ from: bad }), [], bad);
      assert.deepEqual(ids({ to: bad }), [], bad);
    }
    assert.deepEqual(ids({ from: '', to: '' }), ['late', 'next', 'star', 'old']);
  } finally {
    if (previousTz === undefined) delete process.env.TZ;
    else process.env.TZ = previousTz;
  }
});

test('history narrows by favourite and combines it with the other filters', () => {
  const ids = (options) => filterHistory(dated, options).map((entry) => entry.id);
  assert.deepEqual(ids({ favorite: true }), ['next', 'star']);
  assert.deepEqual(ids({ favorite: true, source: 'zip' }), ['star']);
  assert.deepEqual(ids({ favorite: true, q: 'PKG' }), ['next']);
  assert.deepEqual(ids({ favorite: false }), ['late', 'next', 'star', 'old']);
  // An entry written before favourites existed is not one.
  assert.deepEqual(filterHistory([{ id: 'legacy', kind: 'directory', scannedAt: '2026-01-01' }], { favorite: true }), []);
});

test('the undo button stays for ten seconds and the scan time is shown in the local zone', () => {
  assert.equal(UNDO_VISIBLE_MS, 10_000);
  const previousTz = process.env.TZ;
  process.env.TZ = 'UTC';
  try {
    const now = new Date(2026, 11, 31, 23, 59, 59);
    assert.equal(formatScanTime('2026-12-27T20:11:05.000Z', now), '12-27 20:11');
    assert.equal(formatScanTime('2026-01-01T00:00:00.000Z', now), '01-01 00:00');
    assert.equal(formatScanTime('2026-12-27T20:11:05.000Z', new Date(2027, 0, 1)), '2026-12-27 20:11');
    assert.equal(formatScanTime('not a date', now), '');
  } finally {
    if (previousTz === undefined) delete process.env.TZ;
    else process.env.TZ = previousTz;
  }
});
