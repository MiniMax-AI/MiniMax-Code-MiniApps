// 采集/补上架的恢复对账（纯函数）：读不到平台 -> 什么都不做；本地变了 -> 重建；
// 积压数变了 -> 按当前积压继续，绝不按旧计数硬凑写请求。
import {
  planCollectionResume, planBacklogResume, RESUME_ACTION, RESUME_VERDICT,
} from '../miniapp/node/lib/job-reconcile.mjs';
import { test, assert, equal, summary } from './_harness.mjs';

const group = (key) => ({ key, label: key, spec: { channelId: 99 } });
const planOf = (keyword, keys = ['g1', 'g2']) => ({ keyword, groups: keys.map(group) });
const cursorOf = (over = {}) => ({
  plan: [planOf('保温杯')], planIdx: 0, groupIdx: 1, round: 0, targetStartedAt: 1, stats: { accepted: 3 }, ...over,
});

test('D2 对账：登录态可读 + 关键词库未变 -> 从断点继续', () => {
  const plan = planCollectionResume({
    cursor: cursorOf(), platform: { ok: true }, plan: [planOf('保温杯')],
  });
  equal(plan.verdict, RESUME_VERDICT.OK);
  equal(plan.action, RESUME_ACTION.CONTINUE);
  equal(plan.planIdx, 0);
  equal(plan.groupIdx, 1, '组位置必须保留，不回到第一组');
  assert(/断点继续/.test(plan.note), plan.note);
});

test('D2 对账：读不到平台状态 -> block，且不带任何「可采用的计划」', () => {
  const plan = planCollectionResume({
    cursor: cursorOf(), platform: { ok: false, reason: '连接被重置' }, plan: [planOf('保温杯')],
  });
  equal(plan.verdict, RESUME_VERDICT.UNREADABLE);
  equal(plan.action, RESUME_ACTION.BLOCK);
  equal(plan.plan, null, 'block 时不能给出可执行的计划');
  equal(plan.planIdx, null);
  assert(/未做任何写入/.test(plan.message), plan.message);
  assert(/连接被重置/.test(plan.message), '要带上读失败的真实原因：' + plan.message);
});

test('D2 对账：关键词库变了（增删）-> 按新库重建，并尽量停在同一个词上', () => {
  const next = [planOf('保温杯'), planOf('水杯')];
  const plan = planCollectionResume({ cursor: cursorOf(), platform: { ok: true }, plan: next });
  equal(plan.action, RESUME_ACTION.REBUILD);
  equal(plan.plan.length, 2);
  equal(plan.planIdx, 0, '原来的词还在，就停在它上面');
  equal(plan.groupIdx, 1, '组位置尽量保留');
  assert(/关键词库已变/.test(plan.note), plan.note);
});

test('D2 对账：原来的关键词被删了 -> 从第一个词开始（不拿已删的词硬跑）', () => {
  const plan = planCollectionResume({
    cursor: cursorOf(), platform: { ok: true }, plan: [planOf('玻璃杯')],
  });
  equal(plan.action, RESUME_ACTION.REBUILD);
  equal(plan.planIdx, 0);
  equal(plan.groupIdx, 0);
  equal(plan.plan[0].keyword, '玻璃杯');
  assert(/原关键词已不在库中/.test(plan.note), plan.note);
});

test('P1-19 对账结论不再落 undefined：无游标=NO_CURSOR、库变=PLAN_CHANGED', () => {
  const noSaved = planCollectionResume({ cursor: {}, platform: { ok: true }, plan: [planOf('保温杯')] });
  equal(noSaved.verdict, RESUME_VERDICT.NO_CURSOR);
  equal(noSaved.action, RESUME_ACTION.REBUILD);
  const changed = planCollectionResume({ cursor: cursorOf(), platform: { ok: true }, plan: [planOf('水杯')] });
  equal(changed.verdict, RESUME_VERDICT.PLAN_CHANGED);
  equal(RESUME_VERDICT.PLAN_CHANGED, 'plan_changed');
});

test('D2 对账：既没有游标也没有关键词 -> 明确拒绝（不能假装能继续）', () => {
  const plan = planCollectionResume({ cursor: {}, platform: { ok: true }, plan: [] });
  equal(plan.verdict, RESUME_VERDICT.NO_CURSOR);
  equal(plan.action, RESUME_ACTION.BLOCK);
  assert(/先添加关键词/.test(plan.message), plan.message);
});

test('D2 对账：有游标但关键词库已清空 -> 停止（不再沿用旧游标搜索已删关键词）', () => {
  const plan = planCollectionResume({ cursor: cursorOf(), platform: { ok: true }, plan: [] });
  equal(plan.verdict, RESUME_VERDICT.EMPTY);
  equal(plan.action, RESUME_ACTION.STOP);
  equal(plan.plan.length, 0);
  assert(/关键词库已清空/.test(plan.message), plan.message);
});

test('D2 对账：未传入新计划（plan=null）-> 沿用游标里的计划继续', () => {
  const plan = planCollectionResume({ cursor: cursorOf(), platform: { ok: true }, plan: null });
  equal(plan.action, RESUME_ACTION.CONTINUE);
  equal(plan.plan.length, 1);
  equal(plan.plan[0].keyword, '保温杯');
});

test('D6 对账：登录态可读 + 积压数未变 -> 从断点继续', () => {
  const plan = planBacklogResume({ cursor: { pendingCount: 5, done: 2 }, platform: { ok: true, pending: 5 } });
  equal(plan.verdict, RESUME_VERDICT.OK);
  equal(plan.action, RESUME_ACTION.CONTINUE);
  equal(plan.pendingCount, 5);
});

test('D6 对账：积压数变了 -> 按当前积压继续（不按旧计数硬凑请求）', () => {
  const plan = planBacklogResume({ cursor: { pendingCount: 9 }, platform: { ok: true, pending: 4 } });
  equal(plan.action, RESUME_ACTION.REBUILD);
  equal(plan.pendingCount, 4);
  assert(/积压数已变/.test(plan.note), plan.note);
  assert(/9 → 4/.test(plan.note), '要给出真实的变化：' + plan.note);
});

test('D6 对账：没有积压了 -> 停止（而不是空转到天亮）', () => {
  const plan = planBacklogResume({ cursor: { pendingCount: 2 }, platform: { ok: true, pending: 0 } });
  equal(plan.verdict, RESUME_VERDICT.EMPTY);
  equal(plan.action, RESUME_ACTION.STOP);
  equal(plan.pendingCount, 0);
});

test('D6 对账：读不到平台状态 -> block、零写入', () => {
  const plan = planBacklogResume({ cursor: { pendingCount: 2 }, platform: { ok: false, reason: '登录态读取失败' } });
  equal(plan.verdict, RESUME_VERDICT.UNREADABLE);
  equal(plan.action, RESUME_ACTION.BLOCK);
  equal(plan.pendingCount, null);
  assert(/未做任何写入/.test(plan.message), plan.message);
});

test('D6 对账：没有上次计数 -> 按当前积压继续（不是拒绝，也不是硬凑）', () => {
  const plan = planBacklogResume({ cursor: {}, platform: { ok: true, pending: 7 } });
  equal(plan.verdict, RESUME_VERDICT.NO_CURSOR);
  equal(plan.action, RESUME_ACTION.REBUILD);
  equal(plan.pendingCount, 7);
});

test('对账是纯函数：不改输入，也不产生「写」类字段', () => {
  const cursor = cursorOf();
  const platform = { ok: true, pending: 3 };
  const snapC = JSON.stringify(cursor);
  const snapP = JSON.stringify(platform);
  const c = planCollectionResume({ cursor, platform, plan: [planOf('保温杯')] });
  const b = planBacklogResume({ cursor, platform });
  equal(JSON.stringify(cursor), snapC);
  equal(JSON.stringify(platform), snapP);
  for (const key of Object.keys(c)) assert(!/write|exec|do/i.test(key), '出现写指令字段说明职责越界：' + key);
  for (const key of Object.keys(b)) assert(!/write|exec|do/i.test(key), '出现写指令字段说明职责越界：' + key);
});

summary();
