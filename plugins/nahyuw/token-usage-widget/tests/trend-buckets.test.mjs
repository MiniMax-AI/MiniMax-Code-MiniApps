import assert from 'node:assert/strict';
import test from 'node:test';

import { attributeBuckets } from '../miniapp/node/trend-buckets.mjs';

const CAP = 2 * 60 * 1000;
const MINUTE = 60 * 1000;

test('a long sampling gap keeps the idle minutes at zero', () => {
  const now = 1_700_000_000_000;
  const { buckets, moved } = attributeBuckets([
    { t: now - 40 * MINUTE, date: 'd', value: 100 },
    { t: now, date: 'd', value: 200 },
  ], now, 30, CAP);
  assert.equal(moved, true);
  assert.ok(buckets.slice(0, 28).every((value) => value === 0), 'idle minutes must stay at zero');
  assert.ok(buckets.slice(28).every((value) => value > 0), 'the catch-up lands at the end of the gap');
  const total = buckets.reduce((sum, value) => sum + value, 0);
  assert.ok(Math.abs(total - 100) < 1e-6, 'the delta is kept');
});

test('a normal sampling interval still fills the minute it happened in', () => {
  const now = 1_700_000_000_000;
  const { buckets, moved } = attributeBuckets([
    { t: now - 40 * 1000, date: 'd', value: 100 },
    { t: now, date: 'd', value: 200 },
  ], now, 30, CAP);
  assert.equal(moved, true);
  assert.equal(buckets[29], 100);
  assert.ok(buckets.slice(0, 29).every((value) => value === 0));
});

test('samples from another day are never mixed in', () => {
  const now = 1_700_000_000_000;
  const { buckets, moved } = attributeBuckets([
    { t: now - MINUTE, date: 'a', value: 100 },
    { t: now, date: 'b', value: 200 },
  ], now, 30, CAP);
  assert.equal(moved, false);
  assert.ok(buckets.every((value) => value === 0));
});
