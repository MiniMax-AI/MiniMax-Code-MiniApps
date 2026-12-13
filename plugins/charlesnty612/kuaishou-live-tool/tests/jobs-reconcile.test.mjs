// 恢复前只读对账：本地记录与平台真实状态不一致时，结论必须是明确的，
// 而且读不到平台状态时**什么都不做**——按旧记录继续写才是真正把账写乱的做法。
import { planRotationResume, RESUME_ACTION, RESUME_VERDICT } from '../miniapp/node/lib/job-reconcile.mjs';
import { test, assert, equal, summary } from './_harness.mjs';

const cursor = (over = {}) => ({
  queue: [11, 12, 13], idx: 1, lastItemId: 11, round: 1, explained: 1, failed: 0, liveStreamId: 9001, ...over,
});

const platform = (over = {}) => ({
  ok: true, ids: [11, 12, 13], liveStreamId: 9001, reason: null, ...over,
});

test('S5 对账：本地与平台一致 -> 从原位置继续（不从头再来）', () => {
  const plan = planRotationResume({ cursor: cursor(), platform: platform() });
  equal(plan.verdict, RESUME_VERDICT.OK);
  equal(plan.action, RESUME_ACTION.CONTINUE);
  equal(plan.queue, [11, 12, 13]);
  equal(plan.idx, 1, '必须从断点继续，而不是回到第 1 个');
  assert(/一致/.test(plan.note), '要说明为什么可以直接继续：' + plan.note);
});

test('S5 对账：车上少了商品 -> 按本地顺序重建，锚点续讲', () => {
  // 12 已经不在车上；上拍讲完的是 11 -> 应从 11 的下一个可讲项接上
  const plan = planRotationResume({ cursor: cursor(), platform: platform({ ids: [11, 13] }) });
  equal(plan.verdict, RESUME_VERDICT.CART_CHANGED);
  equal(plan.action, RESUME_ACTION.REBUILD);
  equal(plan.queue, [11, 13], '仍用车上的商品按本地原顺序保留');
  equal(plan.idx, 1, '锚点续讲：11 之后是 13');
});

test('S5 对账：车上多了商品 -> 追加到队尾，不打乱已有顺序', () => {
  const plan = planRotationResume({ cursor: cursor(), platform: platform({ ids: [13, 12, 11, 14] }) });
  equal(plan.action, RESUME_ACTION.REBUILD);
  equal(plan.queue, [11, 12, 13, 14], '平台车序不可信，新商品只能追加');
});

test('S5 对账：读不到平台车况 -> 保持暂停、明确不做写入', () => {
  const plan = planRotationResume({ cursor: cursor(), platform: platform({ ok: false, ids: [], reason: '连接被重置' }) });
  equal(plan.verdict, RESUME_VERDICT.UNREADABLE);
  equal(plan.action, RESUME_ACTION.BLOCK);
  equal(plan.queue, null, 'block 时不能给出「可采用的新队列」');
  equal(plan.idx, null);
  assert(/未做任何写入/.test(plan.message), '必须说清没有写：' + plan.message);
  assert(/连接被重置/.test(plan.message), '要带上读失败的真实原因');
});

test('S5 对账：直播间换场 -> 拒绝接着上一场继续', () => {
  const plan = planRotationResume({ cursor: cursor(), platform: platform({ liveStreamId: 9100 }) });
  equal(plan.verdict, RESUME_VERDICT.LIVE_CHANGED);
  equal(plan.action, RESUME_ACTION.BLOCK);
  assert(/直播间已变/.test(plan.message), '要说清是换场：' + plan.message);
  assert(/重新/.test(plan.message), '要给出下一步动作');
  assert(!plan.message.includes('9100'), '直播间标识不应明文出现在给用户的提示里');
});

test('S5 对账：没有直播间 / 车上没商品 / 没有游标，分别给出不同结论', () => {
  const noLive = planRotationResume({ cursor: cursor(), platform: platform({ liveStreamId: null }) });
  equal(noLive.verdict, RESUME_VERDICT.NO_LIVE);
  equal(noLive.action, RESUME_ACTION.BLOCK);

  const empty = planRotationResume({ cursor: cursor(), platform: platform({ ids: [] }) });
  equal(empty.verdict, RESUME_VERDICT.EMPTY);
  equal(empty.action, RESUME_ACTION.STOP, '车上没货就不能继续，也不能假装在跑');

  const noCursor = planRotationResume({ cursor: { queue: [] }, platform: platform() });
  equal(noCursor.verdict, RESUME_VERDICT.NO_CURSOR);
  equal(noCursor.action, RESUME_ACTION.BLOCK);
  assert(/开始轮换/.test(noCursor.message), '没有游标时应让用户重新开始');
});

test('S5 对账：游标位置越界不会被「续讲」硬撑，按重建处理', () => {
  const plan = planRotationResume({ cursor: cursor({ idx: 9, lastItemId: null }), platform: platform() });
  equal(plan.action, RESUME_ACTION.REBUILD);
  equal(plan.idx, 0, '位置无效时必须回到可确定的位置');
});

test('S5 对账是纯函数：不改输入、不产出任何写指令', () => {
  const c = cursor();
  const p = platform({ ids: [11, 12, 13, 14] });
  const snapshotC = JSON.stringify(c);
  const snapshotP = JSON.stringify(p);
  const plan = planRotationResume({ cursor: c, platform: p });
  equal(JSON.stringify(c), snapshotC, '对账不能改动本地游标');
  equal(JSON.stringify(p), snapshotP, '对账不能改动平台快照');
  const keys = Object.keys(plan).sort();
  equal(keys, ['action', 'idx', 'liveStreamId', 'message', 'note', 'queue', 'verdict'],
    '结论字段就是这些；出现「写」「执行」类字段说明职责越界了');
  const actions = Object.values(RESUME_ACTION);
  assert(actions.every((a) => typeof a === 'string'), '动作枚举必须是字符串');
  assert(actions.includes(plan.action));
});

summary();
