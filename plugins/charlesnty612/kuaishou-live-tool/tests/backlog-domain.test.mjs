// 自动补上架（D6）的判定层与执行层：挑哪条、判成哪一类、什么时候不再重试。
//
// 这一层的核心不是「能不能上架」，而是「失败以后会不会无限重试同一条」与
// 「结果未知时会不会再发一次写请求」。两条都用替身钉住：不连平台、不写真实货架。
import {
  BACKLOG_DEFAULTS, BACKLOG_KIND, BACKLOG_KIND_TEXT,
  normalizeInterval, normalizeMaxRetries, isBacklogPending, pickBacklogRow, backlogBuckets,
  classifyBacklogOutcome,
} from '../miniapp/node/lib/backlog.mjs';
import { fillOneBacklog, BACKLOG_STEP } from '../miniapp/node/lib/backlog-service.mjs';
import { test, testAsync, assert, equal, summary } from './_harness.mjs';

const row = (over = {}) => ({
  relItemId: '1001', distributeItemId: 'd1001', title: '商品 1001',
  shelvedAt: 0, shelfFails: 0, shelfState: '', authBlocked: 0, ...over,
});

// ---------------------------------------------------------------------------
// 挑行与分桶
// ---------------------------------------------------------------------------
test('D6 间隔归一：低于 10 秒夹到 10 秒（这是风控值，不是审美偏好）', () => {
  equal(normalizeInterval(0), BACKLOG_DEFAULTS.intervalMs);
  equal(normalizeInterval(3000), BACKLOG_DEFAULTS.minIntervalMs);
  equal(normalizeInterval(12000), 12000);
  equal(normalizeInterval('abc'), BACKLOG_DEFAULTS.intervalMs);
  equal(normalizeMaxRetries(0), BACKLOG_DEFAULTS.maxRetries);
  equal(normalizeMaxRetries(99), 10, '上限 10，防止有人把它当「无限重试」用');
});

test('D6 待上架判定：已上架 / 待手动授权 / 结果未知 / 已到上限都不该被自动消费', () => {
  equal(isBacklogPending(row()), true);
  equal(isBacklogPending(row({ shelvedAt: 123 })), false, '已上架不能再写一次');
  equal(isBacklogPending(row({ authBlocked: 1 })), false, '需人工授权是终态');
  equal(isBacklogPending(row({ shelfState: 'unknown' })), false, '结果未知不能自动重发（可能是重复上架）');
  equal(isBacklogPending(row({ shelfFails: 3 })), false, '到上限要移出自动队列');
  equal(isBacklogPending(row({ relItemId: '' })), false, '没有商品 ID 的行无从下手');
});

test('D6 挑行：最新入库的优先（老货往往是反复失败的，先让新货上架）', () => {
  const rows = [row({ relItemId: '1' }), row({ relItemId: '2' }), row({ relItemId: '3' })];
  equal(pickBacklogRow(rows).relItemId, '3');
});

test('D6 挑行：跳过不可消费的行，继续往前找', () => {
  const rows = [
    row({ relItemId: '1' }),
    row({ relItemId: '2', shelvedAt: 1 }),
    row({ relItemId: '3', shelfState: 'unknown' }),
    row({ relItemId: '4', authBlocked: 1 }),
  ];
  equal(pickBacklogRow(rows).relItemId, '1');
  equal(pickBacklogRow([row({ shelvedAt: 5 })]), null);
  equal(pickBacklogRow([]), null);
});

test('D6 分桶：待上架 / 待确认 / 需人工 / 已到上限分别计数（界面据此分别给引导）', () => {
  const rows = [
    row({ relItemId: '1' }),
    row({ relItemId: '2', shelvedAt: 9 }),
    row({ relItemId: '3', shelfState: 'unknown', shelfState: 'unknown' }),
    row({ relItemId: '4', authBlocked: 1 }),
    row({ relItemId: '5', shelfFails: 3 }),
  ];
  const b = backlogBuckets(rows, { maxRetries: 3 });
  equal(b.total, 5);
  equal(b.pending, 1);
  equal(b.shelved, 1);
  equal(b.awaitingConfirm, 1);
  equal(b.manual, 1);
  equal(b.exhausted, 1);
});

test('D6 分桶：缺分销商品 ID 的待上架行单独计数（这类注定失败，界面上不该算「正常积压」）', () => {
  const b = backlogBuckets([row({ relItemId: '1', distributeItemId: '' })], { maxRetries: 3 });
  equal(b.pending, 1);
  equal(b.missingDist, 1);
});

// ---------------------------------------------------------------------------
// 结局分类
// ---------------------------------------------------------------------------
test('D6 分类：成功就是成功，既不计失败也不进人工队列', () => {
  const out = classifyBacklogOutcome({ state: 'success' });
  equal(out.kind, BACKLOG_KIND.SHELVED);
  equal(out.fatal, false);
});

test('D6 分类：结果未知不进自动队列，且不去计「被拒」次数（未知 ≠ 平台拒绝）', () => {
  const out = classifyBacklogOutcome({ state: 'unknown' });
  equal(out.kind, BACKLOG_KIND.AWAITING_CONFIRM);
  equal(out.counted, false, '未知不能计入拒绝次数');
  assert(out.fatal, '这一条不能再被自动消费');
  assert(/未再发写请求/.test(out.reason), out.reason);
});

test('D6 分类：需手动授权 = 人工，永久搁置且不计失败', () => {
  const out = classifyBacklogOutcome({ state: 'failure', authRequired: true });
  equal(out.kind, BACKLOG_KIND.MANUAL);
  equal(out.counted, false);
  assert(out.fatal);
});

test('D6 分类：明确拒绝按次累计，到上限转「不可重试」', () => {
  equal(classifyBacklogOutcome({ state: 'failure', shelfFails: 0 }).kind, BACKLOG_KIND.RETRYABLE);
  equal(classifyBacklogOutcome({ state: 'failure', shelfFails: 1 }).kind, BACKLOG_KIND.RETRYABLE);
  const last = classifyBacklogOutcome({ state: 'failure', shelfFails: 2, maxRetries: 3 });
  equal(last.kind, BACKLOG_KIND.NON_RETRYABLE);
  equal(last.counted, true, '最后一次仍要计数，否则库里看不出它失败过');
  assert(last.fatal);
});

test('D6 分类：缺分销商品 ID 直接判不可重试，且不发请求', () => {
  const out = classifyBacklogOutcome({ state: 'failure', hasDistributeId: false });
  equal(out.kind, BACKLOG_KIND.NON_RETRYABLE);
  equal(out.fatal, true);
  assert(/缺少分销商品 ID/.test(out.reason));
});

test('D6 分类文案齐备（界面不允许显示英文枚举）', () => {
  for (const k of Object.values(BACKLOG_KIND)) {
    const text = BACKLOG_KIND_TEXT[k];
    assert(typeof text === 'string' && /[\u4e00-\u9fa5]/.test(text), '缺少中文文案：' + k);
  }
});

// ---------------------------------------------------------------------------
// 执行层
// ---------------------------------------------------------------------------
const makeMark = () => {
  const calls = [];
  const fn = async (rel, patch) => { calls.push({ rel, patch }); };
  fn.calls = calls;
  return fn;
};

await testAsync('D6 执行：没有可消费的积压时返回 empty，不发任何写请求', async () => {
  const marks = makeMark();
  let wrote = 0;
  const out = await fillOneBacklog({
    rows: [row({ shelvedAt: 3 })],
    applyShelf: async () => { wrote += 1; return { state: 'success' }; },
    markResult: marks,
  });
  equal(out.status, BACKLOG_STEP.EMPTY);
  equal(wrote, 0);
  equal(marks.calls.length, 0);
});

await testAsync('D6 执行：成功上架后回写 success（积压因此递减）', async () => {
  const marks = makeMark();
  const out = await fillOneBacklog({
    rows: [row()],
    applyShelf: async () => ({ state: 'success', writeCalls: 1 }),
    markResult: marks,
  });
  equal(out.status, BACKLOG_STEP.SHELVED);
  equal(out.relItemId, '1001');
  equal(marks.calls[0].patch.state, 'success');
  equal(marks.calls[0].patch.fatal, false);
});

await testAsync('D6 执行：结果未知只回写 unknown，并标成不再自动重试', async () => {
  const marks = makeMark();
  const out = await fillOneBacklog({
    rows: [row()],
    applyShelf: async () => ({ state: 'unknown', detail: '平台没给明确结果', writeCalls: 1 }),
    markResult: marks,
  });
  equal(out.status, BACKLOG_STEP.AWAITING_CONFIRM);
  equal(marks.calls[0].patch.state, 'unknown');
  equal(marks.calls[0].patch.fatal, true, '未知要退出自动队列，避免再发一次写');
});

await testAsync('D6 执行：需手动授权回写 authRequired（永久搁置，不计失败）', async () => {
  const marks = makeMark();
  const out = await fillOneBacklog({
    rows: [row()],
    applyShelf: async () => ({ state: 'failure', authRequired: true, detail: '需要授权', writeCalls: 2 }),
    markResult: marks,
  });
  equal(out.status, BACKLOG_STEP.MANUAL);
  equal(marks.calls[0].patch.authRequired, true);
  equal(marks.calls[0].patch.fatal, true);
});

await testAsync('D6 执行：明确拒绝累计一次，未到上限时仍是可重试', async () => {
  const marks = makeMark();
  const out = await fillOneBacklog({
    rows: [row({ shelfFails: 0 })],
    maxRetries: 3,
    applyShelf: async () => ({ state: 'failure', detail: '商品不可推广', writeCalls: 1 }),
    markResult: marks,
  });
  equal(out.status, BACKLOG_STEP.RETRYABLE);
  equal(marks.calls[0].patch.fatal, false, '还没到上限，不应被踢出队列');
});

await testAsync('D6 执行：最后一次拒绝判不可重试（不会无限重试同一条）', async () => {
  const marks = makeMark();
  const out = await fillOneBacklog({
    rows: [row({ shelfFails: 2 })],
    maxRetries: 3,
    applyShelf: async () => ({ state: 'failure', detail: '商品不可推广', writeCalls: 1 }),
    markResult: marks,
  });
  equal(out.status, BACKLOG_STEP.NON_RETRYABLE);
  equal(marks.calls[0].patch.fatal, true);
});

await testAsync('D6 执行：缺分销商品 ID 时**不发**写请求（空串会被平台当真实条件）', async () => {
  const marks = makeMark();
  let wrote = 0;
  const out = await fillOneBacklog({
    rows: [row({ distributeItemId: '' })],
    applyShelf: async () => { wrote += 1; return { state: 'success' }; },
    markResult: marks,
  });
  equal(wrote, 0);
  equal(out.status, BACKLOG_STEP.NON_RETRYABLE);
  equal(out.writeCalls, 0);
  equal(marks.calls[0].patch.fatal, true);
});

await testAsync('D6 执行：加货架抛异常时不计失败次数（临时态，下一轮再试）', async () => {
  const marks = makeMark();
  const out = await fillOneBacklog({
    rows: [row()],
    applyShelf: async () => { throw new Error('连接被重置'); },
    markResult: marks,
  });
  equal(out.status, BACKLOG_STEP.ERROR);
  equal(marks.calls.length, 0, '异常不能写成「一次失败」，否则会把正常商品误判成被拒满次数');
  assert(/连接被重置/.test(out.detail), out.detail);
});

await testAsync('D6 执行：登录态失效时立刻上报（调用方据此停线）', async () => {
  const marks = makeMark();
  const out = await fillOneBacklog({
    rows: [row()],
    applyShelf: async () => ({ state: 'failure', sessionInvalid: true, detail: '登录态已失效' }),
    markResult: marks,
  });
  equal(out.status, BACKLOG_STEP.SESSION_INVALID);
  equal(marks.calls.length, 0, '登录失效不是商品的问题，不该往商品上记失败');
});

await testAsync('D6 执行：三次拒绝之后 pickBacklogRow 不再返回它（积压队列能真正推进）', async () => {
  const rows = [row({ relItemId: '1', shelfFails: 0 }), row({ relItemId: '2', shelfFails: 0 })];
  // 模拟本地库写入层：失败一次就 +1，到上限置 3（与 markShelfResult 同口径）
  const mark = async (rel, patch) => {
    const target = rows.find((r) => r.relItemId === rel);
    if (patch.state === 'success') { target.shelvedAt = 1; target.shelfFails = 0; return; }
    target.shelfState = patch.state;
    target.shelfFails = patch.fatal ? 3 : target.shelfFails + 1;
  };
  const applyShelf = async () => ({ state: 'failure', detail: '不可推广', writeCalls: 1 });
  let attempts = 0;
  for (let i = 0; i < 8; i += 1) {
    const out = await fillOneBacklog({ rows, maxRetries: 3, applyShelf, markResult: mark });
    if (out.status === BACKLOG_STEP.EMPTY) break;
    attempts += 1;
  }
  equal(attempts, 6, '两条商品各 3 次，共 6 次；再到第 7 次就该是 empty');
  equal(backlogBuckets(rows, { maxRetries: 3 }).pending, 0);
  equal(backlogBuckets(rows, { maxRetries: 3 }).exhausted, 2);
});

summary();
