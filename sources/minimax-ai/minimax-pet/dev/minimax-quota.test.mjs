import assert from 'node:assert/strict';
import test from 'node:test';
import { createMiniMaxQuota, quotaWindows } from '../miniapp/node/minimax-quota.mjs';

const model = {
  model_name: 'general',
  current_interval_remaining_percent: 0,
  current_weekly_total_count: 500,
  current_weekly_usage_count: 230,
  remains_time: 60_000,
};

test('shows the MiniMax main pool with a real zero and an independent weekly balance', () => {
  const windows = quotaWindows({ model_remains: [{ ...model, model_name: 'other', current_interval_remaining_percent: 80 }, model] });
  assert.deepEqual(windows.map(({ id, remaining }) => [id, remaining]), [['interval', 0], ['weekly', 46]]);
  assert.ok(windows[0].resetAt > Date.now());
  assert.equal(windows[1].resetAt, null);
  assert.deepEqual(quotaWindows({ model_remains: [{ model_name: 'general', current_interval_remaining_percent: null }] }), []);
});

test('coalesces account reads and returns only tier and quota windows', async () => {
  const calls = [];
  const quota = createMiniMaxQuota({
    readToken: async () => 'fixture-token',
    fetch: async (url, options) => {
      calls.push(url.origin);
      assert.equal(options.headers.Authorization, 'Bearer fixture-token');
      return { ok: true, json: async () => calls.length === 1
        ? { op_group_id: 'private-group', token_plan_tier: 'Max' }
        : { model_remains: [model] } };
    },
  });
  try {
    const [first, cached] = await Promise.all([quota.get(), quota.get()]);
    assert.equal(first, cached);
    assert.equal(first.tier, 'Max');
    assert.deepEqual(calls, ['https://agent.minimax.cn', 'https://www.minimaxi.com']);
    assert.doesNotMatch(JSON.stringify(first), /fixture-token|private-group/);
  } finally { quota.dispose(); }
});
