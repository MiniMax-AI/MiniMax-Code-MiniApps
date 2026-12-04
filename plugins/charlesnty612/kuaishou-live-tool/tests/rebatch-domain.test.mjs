// 整批换车的判定层：容量上限与回退、上下车配对、双游标、中途中间态的口径。
//
// 这一批最贵的三件事都在判定里，所以先单独测它们（不需要客户端、不需要磁盘）：
//   1) 数量口径 —— 下车量与上车量必须配平，否则「下了车补不回来」；
//   2) 容量回退 —— 每次严格变小，三次放弃路径各自可解释；
//   3) 中间态 —— 「只下车未上车」必须能被算出来并说清楚。
import {
  REBATCH_BATCH_SIZE, REBATCH_REASON, buildRebatchPlan, nextCapacityBatch,
  normalizeRebatchConfig, pickAddableRows, planRebatchStep, rebatchHardStepCap,
  rebatchProgress, stopVerdict, toIdList, unpairedIds, emptyRebatchCursor, withRebatchPlan,
} from '../miniapp/node/lib/rebatch.mjs';
import { REBATCH_OUTCOME } from '../miniapp/node/lib/rebatch.mjs';
import { test, assert, equal, summary } from './_harness.mjs';

const row = (id, over = {}) => ({
  relItemId: String(id), distributeItemId: 'd' + id, title: '商品' + id,
  shelvedAt: 1, cartAddedAt: 0, shelfState: '', authBlocked: 0, shelfFails: 0, ...over,
});

// ---------------------------------------------------------------------------
// 数量口径：可下车 × 可上车 × 用户上限，三者取小
// ---------------------------------------------------------------------------
test('计划取小：可下车 5、可上车 3 -> 只换 3 件（不下的多过能补的，车会缩水）', () => {
  const rows = [1, 2, 3].map((id) => row(id));
  const plan = buildRebatchPlan({ curIds: [11, 12, 13, 14, 15], fixedIds: [], rows });
  equal(plan.reason, REBATCH_REASON.OK);
  equal(plan.evict.length, 3);
  equal(plan.add.length, 3);
  equal(plan.planned, 3);
  assert(plan.note.includes('本批计划换 3 件'), plan.note);
});

test('计划按车序取下车对象（保序、可复现），并按库顺序取上车对象', () => {
  const rows = [101, 102, 103, 104].map((id) => row(id));
  const plan = buildRebatchPlan({ curIds: [21, 22, 23, 24], fixedIds: [], rows });
  equal(plan.evict, [21, 22, 23, 24].slice(0, 4));
  equal(plan.add, [101, 102, 103, 104]);
});

test('固定商品永不下车：可下车集合只排除固定区', () => {
  const rows = [101, 102, 103].map((id) => row(id));
  const plan = buildRebatchPlan({ curIds: [21, 22, 23], fixedIds: [21, 22], rows });
  equal(plan.evict.length, 1);
  equal(plan.evict[0], 23);
});

test('车上全是固定商品 -> 没有可下车的（不是「换 0 件成功」）', () => {
  const rows = [101].map((id) => row(id));
  const plan = buildRebatchPlan({ curIds: [21, 22], fixedIds: [21, 22], rows });
  equal(plan.reason, REBATCH_REASON.NO_EVICTABLE);
  equal(plan.evict, []);
  assert(plan.note.includes('固定商品永不下车'), plan.note);
});

test('本地没有「从未上过车且已上架」的候选 -> 不开始（只下不上是净减）', () => {
  const rows = [
    row(101, { shelvedAt: 0 }),
    row(102, { cartAddedAt: 99 }),
    row(103, { shelfState: 'unknown' }),
    row(104, { authBlocked: 1 }),
  ];
  const plan = buildRebatchPlan({ curIds: [21, 22], fixedIds: [], rows });
  equal(plan.reason, REBATCH_REASON.NO_ADDABLE);
  equal(plan.add, []);
  assert(plan.note.includes('从未上过车'), plan.note);
});

test('用户上限 maxCount 参与取小', () => {
  const rows = [1, 2, 3, 4, 5].map((id) => row(id));
  const plan = buildRebatchPlan({ curIds: [11, 12, 13, 14, 15], fixedIds: [], rows, maxCount: 2 });
  equal(plan.planned, 2);
});

test('候选筛选：未上架 / 已上过车 / 已在车上 / 固定 / 结果未知 / 需授权 一律不进候选', () => {
  const rows = [
    row(1), row(2, { shelvedAt: 0 }), row(3, { cartAddedAt: 5 }),
    row(4), row(5, { shelfState: 'unknown' }), row(6, { authBlocked: 1 }),
  ];
  // 只在车 / 固定在两处排除：1 是固定、4 已在车上，所以第一轮一个都不剩。
  equal(pickAddableRows(rows, { onCarIds: [4], fixedIds: [1] }), []);
  // 不排除时，合格的只有 1 与 4（其余分别未上架 / 已上过车 / 结果未知 / 需授权）。
  equal(pickAddableRows(rows, { onCarIds: [], fixedIds: [] }), [1, 4]);
});

test('id 归一：只认正整数并保序去重（0/负数/小数/布尔一律丢弃）', () => {
  equal(toIdList([3, '3', 0, -1, 2.5, true, '7', null, 9]), [3, 7, 9]);
});

// ---------------------------------------------------------------------------
// 容量回退：严格变小，砍无可砍就放弃
// ---------------------------------------------------------------------------
test('容量降额：50 -> 25 -> 12 -> 6 -> 3 -> 1 -> 停（每次严格变小）', () => {
  let len = 50;
  const seq = [len];
  while (true) {
    const next = nextCapacityBatch(len);
    if (next === null) break;
    seq.push(next);
    len = next;
  }
  equal(seq, [50, 25, 12, 6, 3, 1]);
  equal(nextCapacityBatch(1), null, '最小批必须停，否则同一个目标会被反复撞');
});

test('容量降额：2 只能降到 1，不会降到 1 以下，也不会原地不动', () => {
  equal(nextCapacityBatch(2), 1);
  equal(nextCapacityBatch(1), null);
});

test('容量回退的三种放弃路径都有可解释的文本', () => {
  const exhausted = stopVerdict({ outcome: REBATCH_OUTCOME.FAILED, capacityFull: true, exhaustedCapacity: true,
    detail: '超过最大可挂车商品数, 当前 200 个' });
  assert(exhausted.reason === 'capacity', exhausted.reason);
  assert(exhausted.text.includes('已降到最小批仍装不下'), exhausted.text);

  const retrying = stopVerdict({ outcome: REBATCH_OUTCOME.FAILED, capacityFull: true });
  assert(retrying.reason === 'capacity_retry', retrying.reason);

  const other = stopVerdict({ outcome: REBATCH_OUTCOME.FAILED, detail: '商品不在架' });
  assert(other.reason === 'failed', other.reason);
  assert(other.text.includes('商品不在架'), other.text);
});

test('结果未知：不是失败、也不是成功，且明确写了「未重发」', () => {
  const v = stopVerdict({ outcome: REBATCH_OUTCOME.UNKNOWN, detail: 'timeout' });
  assert(v.reason === 'unknown', v.reason);
  assert(v.text.includes('未重发写请求'), v.text);
  assert(!v.text.includes('失败'), '不能把「不知道」说成失败：' + v.text);
});

test('参数归一：批大小不超过上限，批间隔不低于风控下限', () => {
  equal(normalizeRebatchConfig({ batchSize: 999 }).batchSize, REBATCH_BATCH_SIZE);
  equal(normalizeRebatchConfig({ batchIntervalMs: 1 }).batchIntervalMs, 2000);
  equal(normalizeRebatchConfig({}).batchSize, REBATCH_BATCH_SIZE);
});

// ---------------------------------------------------------------------------
// 双游标：按本步实际消费长度推进（末批不满时不漏项）
// ---------------------------------------------------------------------------
test('双游标按实际消费长度推进：60 件、批 50 -> 第一批 50、第二批 10', () => {
  const plan = { evict: Array.from({ length: 60 }, (_, i) => 100 + i), add: Array.from({ length: 60 }, (_, i) => 200 + i) };
  const s1 = planRebatchStep({ plan, evictCursor: 0, addCursor: 0 }, { batchSize: 50 });
  equal(s1.evBatch.length, 50);
  equal(s1.adBatch.length, 50);
  const s2 = planRebatchStep({ plan, evictCursor: 50, addCursor: 50 }, { batchSize: 50 });
  equal(s2.evBatch.length, 10);
  equal(s2.adBatch.length, 10);
  const s3 = planRebatchStep({ plan, evictCursor: 60, addCursor: 60 }, { batchSize: 50 });
  assert(s3.done, '游标耗尽必须判完成');
});

test('下车还有、上车已耗尽 -> 判「只下不上」边界（必须停，不能静默单边下车）', () => {
  const step = planRebatchStep({ plan: { evict: [1, 2], add: [9] }, evictCursor: 0, addCursor: 1 });
  equal(step.evBatch, [1, 2]);
  equal(step.adBatch, []);
  assert(step.unpaired, '必须有 unpaired 标记');
});

test('硬步数上限覆盖「每步至少推进一项」的上界', () => {
  const cap = rebatchHardStepCap({ plan: { evict: [1, 2, 3], add: [4, 5, 6] } });
  equal(cap, 2 * 3 + 3 + 2);
});

// ---------------------------------------------------------------------------
// 中间态与进度文案
// ---------------------------------------------------------------------------
test('只下车未上车：unpairedIds 算得出「车比开始时少了几件」', () => {
  const cursor = {
    plan: { evict: [11, 12, 13], add: [21, 22, 23] },
    evictCursor: 3, addCursor: 1, evicted: [11, 12, 13], added: [21], phase: 'stopped',
    stopText: 'ADD 批失败，立即停止',
  };
  equal(unpairedIds(cursor), [12, 13]);
  const p = rebatchProgress(cursor);
  equal(p.unpaired, [12, 13]);
  assert(p.intermediate, '必须被标成中间态');
  assert(p.text.includes('只下车未上车'), p.text);
});

test('中途停止的文案必须给出「停在第几件 / 剩余多少」，不能只说失败', () => {
  // 停止时游标已经推进到「已尝试」的位置：下车 1 件 + 上车 1 件 + 失败 1 件 = 已处理 3 件，
  // 所以下一个要处理的是第 4 件，剩余 = 3 件待下车 + 2 件待上车 = 5 件。
  const cursor = {
    plan: { evict: [11, 12, 13, 14], add: [21, 22, 23, 24] },
    evictCursor: 1, addCursor: 2, evicted: [11], added: [21],
    failed: [{ phase: 'add', ids: [22], count: 1, detail: '平台拒绝' }],
    phase: 'stopped', stopText: 'ADD 批失败，立即停止',
  };
  const p = rebatchProgress(cursor);
  assert(p.text.includes('停在计划第 4 件'), p.text);
  assert(p.text.includes('剩余 5 件'), p.text);
  assert(p.text.includes('原因'), p.text);
  equal(p.stoppedAt, 4);
  equal(p.total, 8);
});

test('完成的文案是「下车 X / 上车 Y」，与桌面版日志同一口径', () => {
  const cursor = {
    plan: { evict: [11], add: [21] }, evictCursor: 1, addCursor: 1,
    evicted: [11], added: [21], phase: 'done',
  };
  const p = rebatchProgress(cursor);
  assert(p.text.includes('整批换车完成'), p.text);
  assert(p.text.includes('下车 1 件 / 上车 1 件'), p.text);
  equal(p.remaining, 0);
});

test('「剩余」看未处理队列，不看旧总数（重建后剔除的项不该算进剩余）', () => {
  const cursor = {
    plan: { evict: [11, 12], add: [21] }, evictCursor: 2, addCursor: 1,
    evicted: [11, 12], added: [21], phase: 'done',
  };
  const p = rebatchProgress(cursor);
  equal(p.remaining, 0);
  equal(p.total, 3);
});

test('withRebatchPlan 把游标归零但保留历史计数（进度是累计的）', () => {
  const base = emptyRebatchCursor({ liveStreamId: 9001, batchSize: 50 });
  base.evicted = [1];
  base.added = [2];
  const next = withRebatchPlan(base, { evict: [3, 4], add: [5, 6] }, { at: 123 });
  equal(next.evictCursor, 0);
  equal(next.addCursor, 0);
  equal(next.evicted, [1]);
  equal(next.added, [2]);
  equal(next.plan.evict, [3, 4]);
  equal(next.updatedAt, 123);
});

// ---------------------------------------------------------------------------
// P1-10（升 P0）：固定区以 Set 传入时仍必须被排除
// 修复前 toIdList(Set) 得空集 -> 固定商品被当可上车候选写进小黄车。
// ---------------------------------------------------------------------------
test('P1-10 toIdList：入参为 Set 时与等价数组一致（正整数、保序、去重）', () => {
  equal(toIdList(new Set([3, '3', 7, 0, -1, 'abc', 9])), [3, 7, 9]);
  equal(toIdList(new Set()), []);
  equal(toIdList(['1', 1, 2]), [1, 2]);
});

test('P1-10 pickAddableRows：fixedIds 为 Set 时固定商品仍被排除', () => {
  const rows = [101, 102, 103].map((id) => row(id));
  equal(pickAddableRows(rows, { fixedIds: [101] }), [102, 103]);
  equal(pickAddableRows(rows, { fixedIds: new Set([101]) }), [102, 103]);
});

test('P1-10 buildRebatchPlan：内部以 Set 传固定区，固定商品不得进上车计划', () => {
  const rows = [101, 102, 103].map((id) => row(id));
  const plan = buildRebatchPlan({ curIds: [21], fixedIds: [101], rows });
  equal(plan.reason, REBATCH_REASON.OK);
  equal(plan.evict, [21]);
  equal(plan.add, [102]);
});

summary();
