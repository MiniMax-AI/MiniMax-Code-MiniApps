import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CLAIM_TTL_MS,
  PENDING_TTL_MS,
  PROBE_BUFFER_MS,
  backoffMs,
  decideReset,
  evaluate,
  inNightWindow,
  isClaimFresh,
  nextProbe,
  nextWindowStartMs,
  normalizeWindow,
  parseQuota,
  resetBackoffMs,
} from '../miniapp/node/lib/decision.mjs';
import { normalizeLedger } from '../miniapp/node/lib/ledger.mjs';
import { defaultState } from '../miniapp/node/lib/store.mjs';
import { DAY, HOUR, NOW, makeConfig, makeLedger, quotaPayload, usableCard } from './helpers.mjs';

const quotaOf = (patch) => parseQuota(quotaPayload(patch), NOW);
const pendingTask = (patch = {}) => ({
  taskId: 'task_1',
  kind: 'session',
  title: 'T',
  status: 'pending',
  nextAttemptMs: null,
  claimPid: 0,
  claimAtMs: 0,
  ...patch,
});
/** 本地时间的某个时刻：夜间窗口按本地时钟判断，测试不能依赖时区。 */
const localAt = (hour, minute = 0) => new Date(2026, 0, 15, hour, minute, 0).getTime();

test('parseQuota 读出 general 模型的两个窗口', () => {
  const quota = quotaOf({ five: 42.5, weekly: 7 });
  assert.equal(quota.ok, true);
  assert.equal(quota.primary.modelName, 'general');
  assert.equal(quota.primary.fiveHour.remainingPercent, 42.5);
  assert.equal(quota.primary.weekly.remainingPercent, 7);
  assert.equal(quota.primary.fiveHour.exhausted, false);
  assert.equal(quota.fetchedAtMs, NOW);
});

test('parseQuota 读不到就 ok:false，绝不当作「额度充足」', () => {
  assert.equal(parseQuota(null, NOW).ok, false);
  assert.equal(parseQuota({ model_remains: [] }, NOW).ok, false);
  assert.equal(parseQuota({ base_resp: { status_code: 1004 }, model_remains: [{}] }, NOW).ok, false);
  const unreadable = parseQuota({ model_remains: [{ model_name: 'general' }] }, NOW);
  assert.equal(unreadable.ok, false);
  assert.equal(unreadable.primary, null);
});

test('parseQuota 跳过读不出窗口的模型，优先 general', () => {
  const quota = parseQuota(
    {
      model_remains: [
        { model_name: 'other' },
        { model_name: 'general', current_interval_remaining_percent: 10, current_weekly_remaining_percent: 20 },
      ],
    },
    NOW,
  );
  assert.equal(quota.ok, true);
  assert.equal(quota.models.length, 1);
  assert.equal(quota.primary.modelName, 'general');
});

test('normalizeWindow：不限量、已用尽、读不出', () => {
  assert.equal(normalizeWindow(null), null);
  assert.equal(normalizeWindow({}), null);
  assert.deepEqual(normalizeWindow({ status: 3 }).unlimited, true);
  assert.equal(normalizeWindow({ status: 3 }).exhausted, false);
  assert.equal(normalizeWindow({ status: 2 }).exhausted, true);
  assert.equal(normalizeWindow({ remainingPercent: 0 }).exhausted, true);
  assert.equal(normalizeWindow({ status: 1, remainingPercent: 12 }).exhausted, false);
});

test('inNightWindow：关闭即全天，同日与跨零点都判对', () => {
  assert.equal(inNightWindow({ enabled: false, start: '23:00', end: '07:00' }, localAt(12)), true);
  const sameDay = { enabled: true, start: '09:00', end: '18:00' };
  assert.equal(inNightWindow(sameDay, localAt(10)), true);
  assert.equal(inNightWindow(sameDay, localAt(18)), false);
  const overnight = { enabled: true, start: '23:00', end: '07:00' };
  assert.equal(inNightWindow(overnight, localAt(23, 30)), true);
  assert.equal(inNightWindow(overnight, localAt(3)), true);
  assert.equal(inNightWindow(overnight, localAt(12)), false);
});

test('nextWindowStartMs：窗口内返回 null，窗口外给出下一次开始', () => {
  assert.equal(nextWindowStartMs({ enabled: false, start: '23:00', end: '07:00' }, localAt(12)), null);
  const sameDay = { enabled: true, start: '09:00', end: '18:00' };
  assert.equal(nextWindowStartMs(sameDay, localAt(10)), null);
  assert.equal(nextWindowStartMs(sameDay, localAt(8)), localAt(9));
  assert.equal(nextWindowStartMs(sameDay, localAt(20)), localAt(9) + DAY);
  const overnight = { enabled: true, start: '23:00', end: '07:00' };
  assert.equal(nextWindowStartMs(overnight, localAt(12)), localAt(23));
});

test('evaluate：读不到额度就阻塞，没有任务就空闲', () => {
  const config = makeConfig();
  const blocked = evaluate({ quota: { ok: false, error: 'x', primary: null }, config, tasks: [pendingTask()], nowMs: NOW });
  assert.equal(blocked.resume.state, 'blocked');
  assert.deepEqual(blocked.resume.runnable, []);

  const idle = evaluate({ quota: quotaOf(), config, tasks: [], nowMs: NOW });
  assert.equal(idle.resume.state, 'idle');
});

test('evaluate：额度够就 due，低于阈值就 waiting 并给出窗口刷新时间', () => {
  const config = makeConfig({ resumeQuotaThresholdPercent: 5 });
  const due = evaluate({ quota: quotaOf({ five: 80 }), config, tasks: [pendingTask()], nowMs: NOW });
  assert.equal(due.resume.state, 'due');
  assert.equal(due.resume.runnable.length, 1);

  const waiting = evaluate({ quota: quotaOf({ five: 2 }), config, tasks: [pendingTask()], nowMs: NOW });
  assert.equal(waiting.resume.state, 'waiting');
  assert.equal(waiting.resume.dueAtMs, NOW + 3 * HOUR);
  assert.match(waiting.resume.reason, /低于续跑阈值/u);
});

test('evaluate：5 小时窗口已过刷新时间也算 due（额度用尽但窗口该刷新了）', () => {
  const config = makeConfig({ resumeQuotaThresholdPercent: 5 });
  const quota = quotaOf({ five: 0, fiveStatus: 2, fiveEndMs: NOW - 1000 });
  const result = evaluate({ quota, config, tasks: [pendingTask()], nowMs: NOW });
  assert.equal(result.resume.state, 'due');
  assert.equal(result.resume.runnable.length, 1);
});

test('evaluate：被别的进程领走的任务和还在退避的任务不进入 runnable', () => {
  const config = makeConfig({ resumeQuotaThresholdPercent: 5 });
  const tasks = [
    pendingTask({ taskId: 'claimed', claimPid: 4242, claimAtMs: NOW - 1000 }),
    pendingTask({ taskId: 'backoff', nextAttemptMs: NOW + 60_000 }),
    pendingTask({ taskId: 'free' }),
  ];
  const result = evaluate({ quota: quotaOf({ five: 80 }), config, tasks, nowMs: NOW });
  assert.deepEqual(result.resume.runnable.map((task) => task.taskId), ['free']);
});

test('evaluate：不在夜间窗口内就不自动续跑', () => {
  const config = makeConfig({ nightWindow: { enabled: true, start: '23:00', end: '07:00' } });
  const result = evaluate({ quota: quotaOf({ five: 80 }), config, tasks: [pendingTask()], nowMs: localAt(12) });
  assert.equal(result.resume.state, 'blocked');
  assert.equal(result.inWindow, false);
});

test('backoffMs 翻倍并封顶；isClaimFresh 认领 10 分钟内有效', () => {
  assert.equal(backoffMs(1), 60_000);
  assert.equal(backoffMs(2), 120_000);
  assert.equal(backoffMs(20), 30 * 60_000);
  assert.equal(isClaimFresh({ claimPid: 1, claimAtMs: NOW - 1000 }, NOW), true);
  assert.equal(isClaimFresh({ claimPid: 1, claimAtMs: NOW - CLAIM_TTL_MS - 1 }, NOW), false);
  assert.equal(isClaimFresh({ claimPid: 0, claimAtMs: NOW }, NOW), false);
});

const baseInput = (patch = {}) => {
  const config = makeConfig({
    resetThresholdPercent: 10,
    resetCooldownMinutes: 180,
    resetWindow: 'weekly',
    skipBeforeResetMinutes: 60,
    resetMode: 'manual',
    ...(patch.config ?? {}),
  });
  const quota = patch.quota ?? quotaOf({ weekly: 5 });
  const snapshot =
    patch.snapshot === undefined
      ? normalizeLedger(patch.rawLedger ?? makeLedger(NOW, patch.ledger ?? {}), { nowMs: NOW })
      : patch.snapshot;
  const state = { ...defaultState(), ...(patch.state ?? {}) };
  return {
    config,
    quota,
    snapshot,
    nowMs: NOW,
    state,
    configErrors: patch.configErrors ?? [],
    autoAuthorized: patch.autoAuthorized === true,
  };
};

test('decideReset：条件齐备时建议刷卡，manual 需要人工确认', () => {
  const manual = decideReset(baseInput());
  assert.equal(manual.shouldReset, true);
  assert.equal(manual.requiresApproval, true);
  assert.equal(manual.card.cardId, 'card_a');
  assert.equal(manual.remainingPercent, 5);
  assert.equal(manual.usableCardCount, 1);
  assert.deepEqual(manual.blockers, []);

  const auto = decideReset(baseInput({ config: { resetMode: 'auto' }, autoAuthorized: true }));
  assert.equal(auto.shouldReset, true);
  assert.equal(auto.requiresApproval, false);
  assert.match(auto.reason, /自动核销一张重置卡/u);
});

test('decideReset：选了 auto 但没人授权，照样要人工确认', () => {
  const auto = decideReset(baseInput({ config: { resetMode: 'auto' } }));
  assert.equal(auto.shouldReset, true);
  assert.equal(auto.requiresApproval, true);
  assert.match(auto.reason, /生成待确认刷卡/u);
});

test('decideReset：任何一条不满足都不刷卡，并写明原因', () => {
  const cases = [
    ['配置非法', { configErrors: ['pollSeconds 非法'] }],
    ['总开关关闭', { config: { resetCardEnabled: false } }],
    ['读不到额度', { quota: { ok: false, error: 'mmx 不在', primary: null, models: [] } }],
    ['窗口不限量', { quota: quotaOf({ weeklyStatus: 3 }) }],
    ['高于阈值', { quota: quotaOf({ weekly: 50 }) }],
    ['账本不可用', { snapshot: null }],
    ['账本不完整', { rawLedger: { schemaVersion: 1, updatedAtMs: NOW, cards: [] } }],
    ['等额度刷新', { state: { resetPendingLedgerRefresh: true } }],
    ['马上自然重置', { quota: quotaOf({ weekly: 5, weeklyEndMs: NOW + 30 * 60_000 }) }],
    ['冷却中', { state: { lastResetMs: NOW - 60_000 } }],
    ['失败退避中', { state: { lastResetAttemptMs: NOW - 1000, resetFailures: 1 } }],
    ['连续失败达上限', { state: { resetFailures: 5 } }],
    ['没有可用卡', { ledger: { cards: [] } }],
    ['账本超龄', { config: { maxLedgerAgeMinutes: 60 }, ledger: { extra: { updatedAtMs: NOW - 200 * 60_000 } } }],
  ];
  for (const [label, patch] of cases) {
    const decision = decideReset(baseInput(patch));
    assert.equal(decision.shouldReset, false, label);
    assert.ok(decision.blockers.length > 0, label + ' 应当给出 blockers');
  }
});

test('decideReset：auto 模式下有未结算的待确认单就跳过', () => {
  const decision = decideReset(
    baseInput({
      config: { resetMode: 'auto' },
      autoAuthorized: true,
      state: { pendingReset: { cardId: 'card_a', createdAtMs: NOW - 1000 } },
    }),
  );
  assert.equal(decision.shouldReset, false);
  assert.match(decision.reason, /待确认/u);
});

test('decideReset：过期的待确认单不算数', () => {
  const decision = decideReset(
    baseInput({
      config: { resetMode: 'auto' },
      autoAuthorized: true,
      state: { pendingReset: { cardId: 'card_a', createdAtMs: NOW - PENDING_TTL_MS - 1 } },
    }),
  );
  assert.equal(decision.shouldReset, true);
});

test('decideReset：账本超过一小时只给警告，不阻塞', () => {
  const decision = decideReset(baseInput({ ledger: { extra: { updatedAtMs: NOW - 90 * 60_000 } } }));
  assert.equal(decision.shouldReset, true);
  assert.equal(decision.warnings.length, 1);
  assert.equal(decision.ledgerAgeMinutes, 90);
});

test('decideReset：挑最快过期的可用卡', () => {
  const ledger = {
    cards: [
      usableCard(NOW, { cardId: 'card_late', expireTimeMs: NOW + 10 * DAY }),
      usableCard(NOW, { cardId: 'card_soon', expireTimeMs: NOW + 2 * DAY }),
      usableCard(NOW, { cardId: 'card_used', usedAtMs: NOW - DAY }),
    ],
  };
  const decision = decideReset(baseInput({ ledger }));
  assert.equal(decision.card.cardId, 'card_soon');
  assert.equal(decision.usableCardCount, 2);
});

test('resetBackoffMs 随失败次数翻倍并封顶到冷却总长', () => {
  const config = makeConfig({ resetCooldownMinutes: 10 });
  assert.equal(resetBackoffMs(config, { resetFailures: 0 }), 60_000);
  assert.equal(resetBackoffMs(config, { resetFailures: 1 }), 120_000);
  assert.equal(resetBackoffMs(config, { resetFailures: 8 }), 10 * 60_000);
});

test('nextProbe：优先事件时间，pollSeconds 只是上限', () => {
  const config = makeConfig({ pollSeconds: 20_000, resumeQuotaThresholdPercent: 5 });
  const waiting = evaluate({ quota: quotaOf({ five: 1 }), config, tasks: [pendingTask()], nowMs: NOW });
  const probe = nextProbe({ evaluation: waiting, config, tasks: [pendingTask()], quota: quotaOf({ five: 1 }), nowMs: NOW });
  assert.equal(probe.atMs, NOW + 3 * HOUR + PROBE_BUFFER_MS);
  assert.equal(probe.reason, '5 小时窗口刷新');

  const tight = makeConfig({ pollSeconds: 60, resumeQuotaThresholdPercent: 5 });
  const idle = evaluate({ quota: quotaOf({ five: 80 }), config: tight, tasks: [], nowMs: NOW });
  const ceiling = nextProbe({ evaluation: idle, config: tight, tasks: [], quota: quotaOf({ five: 80 }), nowMs: NOW });
  assert.equal(ceiling.atMs, NOW + 60_000);
  assert.equal(ceiling.reason, '例行轮询');

  // 事件时间比轮询上限还晚时，探针按上限走（pollSeconds 是兜底上限，不是下限）
  const capped = nextProbe({ evaluation: waiting, config: tight, tasks: [pendingTask()], quota: quotaOf({ five: 1 }), nowMs: NOW });
  assert.equal(capped.atMs, NOW + 60_000);
});

test('nextProbe：待确认刷卡过期、冷却结束、退避结束都会进候选', () => {
  const config = makeConfig({ pollSeconds: 20_000, resetCooldownMinutes: 180, resumeQuotaThresholdPercent: 5 });
  const quota = quotaOf({ five: 80, weekly: 90 });
  const evaluation = evaluate({ quota, config, tasks: [], nowMs: NOW });

  const pending = nextProbe({
    evaluation,
    config,
    tasks: [],
    quota,
    state: { ...defaultState(), pendingReset: { cardId: 'card_a', createdAtMs: NOW } },
    nowMs: NOW,
  });
  assert.equal(pending.atMs, NOW + PENDING_TTL_MS + PROBE_BUFFER_MS);

  const cooldown = nextProbe({
    evaluation,
    config,
    tasks: [],
    quota,
    state: { ...defaultState(), lastResetMs: NOW },
    nowMs: NOW,
  });
  assert.equal(cooldown.atMs, NOW + 180 * 60_000 + PROBE_BUFFER_MS);
  assert.equal(cooldown.reason, '重置冷却结束');

  const backoff = nextProbe({
    evaluation,
    config,
    tasks: [],
    quota,
    state: { ...defaultState(), lastResetAttemptMs: NOW, resetFailures: 1 },
    nowMs: NOW,
  });
  assert.equal(backoff.reason, '失败退避结束');
  assert.equal(backoff.atMs, NOW + 120_000 + PROBE_BUFFER_MS);
});
