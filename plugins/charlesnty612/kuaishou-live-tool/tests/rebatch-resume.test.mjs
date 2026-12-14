// 恢复前对账与双游标衔接：暂停/进程退出后「恢复从哪继续」必须接得上，
// 且绝不按旧计划硬写（那会把暂停期间用户手动上的货重复挂一次）。
//
// 对账是纯函数：不发请求、不碰磁盘、不产出写指令。这里逐条验证它的结论与衔接。
import {
  planRebatchResume, planStockResume, RESUME_ACTION, RESUME_VERDICT,
} from '../miniapp/node/lib/job-reconcile.mjs';
import { cursorSummary } from '../miniapp/node/lib/jobs.mjs';
import { rebatchProgress, emptyRebatchCursor, withRebatchPlan } from '../miniapp/node/lib/rebatch.mjs';
import { test, assert, equal, summary } from './_harness.mjs';

const rbCursor = (over = {}) => ({
  liveStreamId: 9001,
  plan: { evict: [100, 101, 102], add: [200, 201, 202] },
  evictCursor: 1, addCursor: 1, // 已完成第 1 对：100 下车、200 上车
  evicted: [100], added: [200], // 真实暂停游标里这两个数组是填充的
  cur: [101, 102, 200, 300],
  fixedIds: [],
  ...over,
});
const rbPlatform = (over = {}) => ({ ok: true, ids: [101, 102, 200, 300], liveStreamId: 9001, reason: null, ...over });

// ---------------------------------------------------------------------------
// 整批换车的恢复对账
// ---------------------------------------------------------------------------
test('换车对账：车上集合一致 -> 双游标从断点继续（不是回到第 1 对）', () => {
  const r = planRebatchResume({ cursor: rbCursor(), platform: rbPlatform() });
  equal(r.verdict, RESUME_VERDICT.OK);
  equal(r.action, RESUME_ACTION.CONTINUE);
  equal(r.plan.evict, [101, 102], '剩余下车项从 evictCursor 接上');
  equal(r.plan.add, [201, 202], '剩余上车项从 addCursor 接上');
  assert(/一致/.test(r.note), '要说清可直接继续：' + r.note);
});

test('换车对账：暂停期间用户手动上了剩余上车项 -> 剔除，不重复挂车', () => {
  // addCursor=1 之后还剩 201/202；平台车况里 201 已经在了（可能是上次未确认的写真的生效了）
  const r = planRebatchResume({ cursor: rbCursor(), platform: rbPlatform({ ids: [101, 102, 200, 201, 300] }) });
  equal(r.verdict, RESUME_VERDICT.CART_CHANGED);
  equal(r.action, RESUME_ACTION.REBUILD);
  assert(!r.plan.add.includes(201), '已在车上的 201 必须剔除：再发一次就是重复挂车');
  assert(r.note.includes('1 件已在车上不再重复上车'), r.note);
  equal(r.plan.evict.length, r.plan.add.length, '重建后两侧仍要配平');
});

test('换车对账：读不到车 / 换场 / 无游标 -> 一律 block 且不采用旧计划', () => {
  const unreadable = planRebatchResume({ cursor: rbCursor(), platform: rbPlatform({ ok: false, reason: '连接被重置' }) });
  equal(unreadable.action, RESUME_ACTION.BLOCK);
  equal(unreadable.plan, null, 'block 时不能给出「可采用的新计划」');
  assert(unreadable.message.includes('未做任何写入'), unreadable.message);

  const changed = planRebatchResume({ cursor: rbCursor(), platform: rbPlatform({ liveStreamId: 9100 }) });
  equal(changed.verdict, RESUME_VERDICT.LIVE_CHANGED);
  equal(changed.action, RESUME_ACTION.BLOCK);

  const noCursor = planRebatchResume({ cursor: { liveStreamId: 9001, plan: {} }, platform: rbPlatform() });
  equal(noCursor.verdict, RESUME_VERDICT.NO_CURSOR);
  equal(noCursor.action, RESUME_ACTION.BLOCK);
});

test('换车对账：两边都执行完 -> STOP 收口成终态，不引导继续', () => {
  const r = planRebatchResume({ cursor: rbCursor({ evictCursor: 3, addCursor: 3 }), platform: rbPlatform() });
  equal(r.action, RESUME_ACTION.STOP);
  equal(r.plan.evict, []);
  equal(r.plan.add, []);
});

test('换车对账是纯函数：不改输入、不产出写指令', () => {
  const c = rbCursor();
  const p = rbPlatform();
  const sc = JSON.stringify(c); const sp = JSON.stringify(p);
  const r = planRebatchResume({ cursor: c, platform: p });
  equal(JSON.stringify(c), sc);
  equal(JSON.stringify(p), sp);
  const keys = Object.keys(r).sort();
  assert(!keys.some((k) => /write|execute|send/i.test(k)), '对账不能产出写指令字段：' + keys.join(','));
});

// ---------------------------------------------------------------------------
// 双游标暂停/恢复接得上（端到端游标推进）
// ---------------------------------------------------------------------------
test('双游标暂停后喂给对账：剩余项正确接上，进度如实（停在第几件/剩余多少）', () => {
  // 一步做完第一批（100/200）后暂停：两个游标各走 1
  const paused = rbCursor();
  const hint = cursorSummary(paused);
  assert(hint.includes('已下车 1') && hint.includes('已上车 1'), '摘要要说清两个游标各自到哪：' + hint);
  assert(hint.includes('剩余'), hint);

  const r = planRebatchResume({ cursor: paused, platform: rbPlatform() });
  const rebuilt = withRebatchPlan(emptyRebatchCursor({ liveStreamId: 9001 }), r.plan);
  // 恢复后的游标从剩余计划开头取起，不跳项、不漏项
  equal(rebuilt.plan.evict, [101, 102]);
  equal(rebuilt.plan.add, [201, 202]);
  equal(rebuilt.evictCursor, 0);
  equal(rebuilt.addCursor, 0);
  const p = rebatchProgress({ ...rebuilt, phase: 'evict' });
  assert(p.text.includes('剩余 4 件'), p.text);
});

test('双游标按实际消费长度推进，末批不满也不漏项', () => {
  // 已处理 2 对、还剩 1 对时，切片只取剩余那 1 对
  const evict = [100, 101, 102, 103];
  const add = [200, 201, 202, 203];
  const rebuilt = withRebatchPlan(emptyRebatchCursor({ liveStreamId: 9001 }), { evict: evict.slice(2), add: add.slice(2) });
  equal(rebuilt.plan.evict, [102, 103]);
  equal(rebuilt.plan.add, [202, 203]);
  equal(rebuilt.planned, 2);
});

// ---------------------------------------------------------------------------
// 备货的恢复对账
// ---------------------------------------------------------------------------
const stCursor = (over = {}) => ({ need: 5, shelved: 2, keyword: '口红', ...over });
const stPlatform = (over = {}) => ({ ok: true, pending: 8, keyword: '口红', reason: null, ...over });

test('备货对账：关键词与登录态未变 -> 从断点继续', () => {
  const r = planStockResume({ cursor: stCursor(), platform: stPlatform() });
  equal(r.action, RESUME_ACTION.CONTINUE);
  assert(r.note.includes('已上货架 2/5'), r.note);
});

test('备货对账：关键词变了 -> 按新词重建，不拿旧词继续搜', () => {
  const r = planStockResume({ cursor: stCursor(), platform: stPlatform({ keyword: '粉底' }) });
  equal(r.verdict, RESUME_VERDICT.CART_CHANGED);
  equal(r.action, RESUME_ACTION.REBUILD);
  equal(r.keyword, '粉底');
  assert(r.note.includes('关键词已变'), r.note);
});

test('备货对账：读失败 / 无关键词 / 已备够，分别明确结论', () => {
  const bad = planStockResume({ cursor: stCursor(), platform: stPlatform({ ok: false, reason: '连接被重置' }) });
  equal(bad.action, RESUME_ACTION.BLOCK);
  assert(bad.message.includes('未做任何写入'), bad.message);

  const noKw = planStockResume({ cursor: stCursor({ keyword: '' }), platform: stPlatform({ keyword: '' }) });
  equal(noKw.verdict, RESUME_VERDICT.NO_CURSOR);

  const done = planStockResume({ cursor: stCursor({ shelved: 5 }), platform: stPlatform() });
  equal(done.action, RESUME_ACTION.STOP);
});

test('备货对账是纯函数：不改输入', () => {
  const c = stCursor(); const p = stPlatform();
  const sc = JSON.stringify(c); const sp = JSON.stringify(p);
  planStockResume({ cursor: c, platform: p });
  equal(JSON.stringify(c), sc);
  equal(JSON.stringify(p), sp);
});

test('P2-7 对账 changed：逐项比对 evict，而非只看首元素/恒假的 length 比较', () => {
  // remainingEvictSaved = [101,102]；平台的 evictable 顺序变成 [101,200,102,300]。
  // 旧实现只比首元素（101===101）且 length===pairs 恒真 -> changed=false，错。
  const cursor = rbCursor({
    plan: { evict: [100, 101, 102], add: [400, 500] }, evictCursor: 1, addCursor: 0,
    cur: [101, 299, 102, 300],
  });
  const r = planRebatchResume({ cursor, platform: rbPlatform({ ids: [101, 299, 102, 300] }) });
  equal(r.verdict, RESUME_VERDICT.CART_CHANGED, '第二项变了却没判重建');
  equal(r.action, RESUME_ACTION.REBUILD);
});

test('P2-7 对账 changed：evict 长度变化（只剩一项）也要判重建', () => {
  const cursor = rbCursor({
    plan: { evict: [100, 101, 102], add: [400, 500] }, evictCursor: 1, addCursor: 0,
    cur: [101, 200, 300],
  });
  const r = planRebatchResume({ cursor, platform: rbPlatform({ ids: [101, 200, 300] }) });
  equal(r.verdict, RESUME_VERDICT.CART_CHANGED, '剩余 2 项变成 1 项却没判重建');
});
summary();
