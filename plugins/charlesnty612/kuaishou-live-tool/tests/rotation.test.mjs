// 轮换的判定层与执行层：队列、轮次、出单升级、退避、流消失。
//
// 这里刻意不碰账号、不碰 HTTP：把「这一拍该讲哪个、该不该升级、该等多久」
// 单独测清楚。只有判定正确了，外面那层定时器与锁才有意义。
import { ok, fail, AppError } from '../miniapp/node/lib/result.mjs';
import {
  buildExplainQueue, explainBackoffMs, createRotation, normalizeIdList,
  ROTATION_STATUS, STOP_REASON, EXPLAIN_HOLD_MS, EXPLAIN_BACKOFF_MAX_MS,
} from '../miniapp/node/lib/rotation.mjs';
import { rotationStep, STEP } from '../miniapp/node/lib/rotation-service.mjs';
import { planSettlement } from '../miniapp/node/lib/cart.mjs';
import { test, testAsync, assert, equal, summary } from './_harness.mjs';

// ---------------------------------------------------------------------------
// 平台替身：只实现轮换用到的三个接口，并把每次调用记下来
// ---------------------------------------------------------------------------
const cards = (ids, sold = {}) => ids.map((id) => ({
  commodityId: id,
  dataIndexAreaList: [{ key: '成交/库存', value: (sold[id] === undefined ? 0 : sold[id]) + '/5000' }],
}));

const cardsWithoutSales = (ids) => ids.map((id) => ({ commodityId: id }));

const makeClient = (script = {}) => {
  const calls = { onsale: 0, wait: 0, start: [] };
  return {
    calls,
    async onsale() {
      calls.onsale += 1;
      return script.onsale ? script.onsale(calls.onsale) : ok({ result: 1, data: { commodityCardList: [] } });
    },
    async waitOnSale() {
      calls.wait += 1;
      return script.waitOnSale ? script.waitOnSale(calls.wait) : ok({ result: 1, data: { liveStreamId: 9001 } });
    },
    async recordStart(args) {
      calls.start.push(Number(args.itemId));
      return script.start ? script.start(args, calls.start.length) : ok({ result: 1 });
    },
  };
};

const newRotation = (opts = {}) => {
  const r = createRotation({ holdMs: 1000, capMs: 4000, tooFastLimit: 3, ...opts });
  r.attachLive(9001);
  return r;
};

const makeUpgrader = () => {
  const seen = [];
  const fn = async ({ ids }) => { seen.push(ids.slice()); return { upgraded: ids.length, capped: false }; };
  fn.seen = seen;
  return fn;
};

// ---------------------------------------------------------------------------
// E1 队列构建
// ---------------------------------------------------------------------------
test('E1 首次开轮：按平台集合成队，从第 1 个开始', () => {
  const built = buildExplainQueue({ prevQueue: [], curIds: [11, 12, 13] });
  equal(built.queue, [11, 12, 13]);
  equal(built.idx, 0);
  equal(built.reason, 'start');
});

test('E1 顺序由本地维护：平台把正在讲的顶到第 1 位也不改队列', () => {
  // 上一轮队列 3,1,2；平台这次按 1,2,3 返回（讲解中的商品被顶到最前）
  const built = buildExplainQueue({ prevQueue: [3, 1, 2], curIds: [1, 2, 3], lastCid: null, prevIdx: 2 });
  equal(built.queue, [3, 1, 2], '队列顺序被平台车序带跑了');
  equal(built.idx, 2, '集合没变时应沿用旧游标');
});

test('E1 新上车的商品追加到队尾，不打乱已有顺序', () => {
  const built = buildExplainQueue({ prevQueue: [2, 1], curIds: [5, 1, 2, 6] });
  equal(built.queue, [2, 1, 5, 6]);
});

test('E1 锚点续讲：上轮讲到谁，本轮从它的下一个接上', () => {
  const built = buildExplainQueue({ prevQueue: [1, 2, 3], curIds: [3, 1, 2], lastCid: 1, prevIdx: 1 });
  equal(built.queue, [1, 2, 3]);
  equal(built.idx, 1);
  assert(/续讲/.test(built.note || ''), '续讲应给出可读说明，实际：' + built.note);
});

test('E1 锚点已在队尾 = 整批讲完，重新开轮从头开始', () => {
  const built = buildExplainQueue({ prevQueue: [1, 2, 3], curIds: [1, 2, 3], lastCid: 3 });
  equal(built.idx, 0);
  equal(built.reason, 'new_round');
  assert(/换轮/.test(built.note || ''), '换轮应给出可读说明');
});

test('E1 车上商品已换且定位不到锚点：归零（不自欺地"接着讲"）', () => {
  const built = buildExplainQueue({ prevQueue: [1, 2], curIds: [7, 8], lastCid: 2 });
  equal(built.queue, [7, 8]);
  equal(built.idx, 0);
  equal(built.reason, 'cart_changed');
});

test('E1 已下车/非法 ID 不进队列，重复卡片只算一个', () => {
  const built = buildExplainQueue({ prevQueue: [9, 1], curIds: [1, 1, '2', 0, -3, 'x', 3] });
  equal(built.queue, [1, 2, 3]);
  equal(normalizeIdList([1, 1, '2', 0, -1, null, undefined, {}, 3]), [1, 2, 3]);
});

test('E1 车上没有商品：不编造队列', () => {
  const built = buildExplainQueue({ prevQueue: [1], curIds: [] });
  equal(built.queue, []);
  equal(built.reason, 'empty');
});

// ---------------------------------------------------------------------------
// E3 轮次推进：一轮每品只讲一次
// ---------------------------------------------------------------------------
await testAsync('E3 一轮里每个商品只讲一次，按顺序推进', async () => {
  const client = makeClient();
  const rotation = newRotation();
  rotation.beginRound({ curIds: [21, 22, 23] });
  rotation.start(9001);
  const seen = [];
  for (let i = 0; i < 3; i += 1) {
    const out = await rotationStep({ rotation, client });
    equal(out.action, STEP.EXPLAINED, '第 ' + (i + 1) + ' 拍应讲一件');
    seen.push(out.itemId);
  }
  equal(seen, [21, 22, 23]);
  equal(rotation.current(), null, '讲完 3 件后队列应见底');
  equal(rotation.remaining(), 0);
  equal(rotation.view().roundExplained, 3);
});

await testAsync('E3 讲完一轮后重新开轮：不会停在最后一个', async () => {
  const client = makeClient({ onsale: () => ok({ result: 1, data: { commodityCardList: cards([21, 22, 23]) } }) });
  const rotation = newRotation();
  rotation.beginRound({ curIds: [21, 22, 23] });
  rotation.start(9001);
  for (let i = 0; i < 3; i += 1) await rotationStep({ rotation, client });
  const roundEnd = await rotationStep({ rotation, client });
  equal(roundEnd.action, STEP.ROUND_END, '队列见底后应走轮末');
  equal(rotation.view().roundNo, 2);
  equal(rotation.current(), 21, '新轮应从头开始而不是停在最后一个');
  const next = await rotationStep({ rotation, client });
  equal(next.itemId, 21);
  equal(client.calls.start, [21, 22, 23, 21], '新轮第一件应重新讲第一个');
});

await testAsync('E3 讲解失败也照常推进（失败项不重讲）', async () => {
  const client = makeClient({ start: () => fail(new AppError('PLATFORM_ERROR', '商品已下架')) });
  const rotation = newRotation();
  rotation.beginRound({ curIds: [31, 32] });
  rotation.start(9001);
  const first = await rotationStep({ rotation, client });
  equal(first.ok, false);
  equal(rotation.current(), 32, '失败项不能让游标卡住，否则一轮里同一件会被讲两次');
  equal(client.calls.start, [31]);
});

// ---------------------------------------------------------------------------
// E4 出单升级：只认确凿成交
// ---------------------------------------------------------------------------
await testAsync('E4 轮末只有「读到确凿成交 > 0」才升级为固定', async () => {
  const client = makeClient({
    onsale: () => ok({ result: 1, data: { commodityCardList: cards([41, 42], { 41: 3 }) } }),
  });
  const upgrade = makeUpgrader();
  const rotation = newRotation();
  rotation.beginRound({ curIds: [41, 42] });
  rotation.start(9001);
  for (let i = 0; i < 2; i += 1) await rotationStep({ rotation, client });
  const out = await rotationStep({ rotation, client, upgrade });
  equal(out.action, STEP.ROUND_END);
  equal(upgrade.seen, [[41]], '只应升级成交 > 0 的那件');
  equal(rotation.view().pinned, [41]);
});

await testAsync('E4 成交读不到时不得升级（null 不是 0，也不是出单）', async () => {
  const client = makeClient({
    onsale: () => ok({ result: 1, data: { commodityCardList: cardsWithoutSales([51, 52]) } }),
  });
  const upgrade = makeUpgrader();
  const rotation = newRotation();
  rotation.beginRound({ curIds: [51, 52] });
  rotation.start(9001);
  for (let i = 0; i < 2; i += 1) await rotationStep({ rotation, client });
  const out = await rotationStep({ rotation, client, upgrade });
  equal(out.action, STEP.ROUND_END);
  equal(upgrade.seen, [], '读不到成交时不能有任何升级动作');
  equal(rotation.view().pinned, []);
});

test('E4 已升级为固定的商品不会再被结算换下', () => {
  // 升级之后即使这轮读到「确凿 0 成交」，固定区商品也留在车上：
  // 判据只有一处（planSettlement），轮换不另写一套。
  const plan = planSettlement({ onCarIds: [61, 62], sales: { 61: 0, 62: 0 }, fixedIds: [61] });
  equal(plan.remove, [62], '固定商品被换下了');
  assert(plan.keep.includes(61), '升级为固定的商品必须保留');
});

test('E4 读不到成交时结算也不换下（保留，而不是当 0 清车）', () => {
  const plan = planSettlement({ onCarIds: [71], sales: { 71: null }, fixedIds: [] });
  equal(plan.remove, []);
  equal(plan.upgrade, []);
  equal(plan.unknown, [71]);
});

// ---------------------------------------------------------------------------
// E6 过快退避：有上限，且不硬撞
// ---------------------------------------------------------------------------
test('E6 退避按指数增长但封顶，不会无限涨到卡死', () => {
  equal(explainBackoffMs({ streak: 0, holdMs: 1000, capMs: 4000 }), 1000);
  equal(explainBackoffMs({ streak: 1, holdMs: 1000, capMs: 4000 }), 2000);
  equal(explainBackoffMs({ streak: 2, holdMs: 1000, capMs: 4000 }), 4000);
  equal(explainBackoffMs({ streak: 9, holdMs: 1000, capMs: 4000 }), 4000, '退避必须有上限');
  equal(explainBackoffMs({ streak: 6, holdMs: EXPLAIN_HOLD_MS, capMs: EXPLAIN_BACKOFF_MAX_MS }), EXPLAIN_BACKOFF_MAX_MS);
});

await testAsync('E6 平台判「过快」时游标不动，退避后重试同一件', async () => {
  const client = makeClient({ start: () => ok({ result: 120103005, error_msg: '操作过于频繁' }) });
  const rotation = newRotation();
  rotation.beginRound({ curIds: [81, 82] });
  rotation.start(9001);
  const first = await rotationStep({ rotation, client });
  equal(first.action, STEP.TOO_FAST);
  equal(first.waitMs, 2000, '第一次过快应退避到 2 倍曝光窗口');
  equal(rotation.current(), 81, '被拒的那件没有被讲，游标不能前进');
  const second = await rotationStep({ rotation, client });
  equal(second.action, STEP.TOO_FAST);
  equal(second.waitMs, 4000);
  equal(client.calls.start, [81, 81], '应重试同一件，而不是跳到下一件');
});

await testAsync('E6 连续过快达到上限就停下，并把原因写进状态', async () => {
  const client = makeClient({ start: () => ok({ result: 120103005, error_msg: '操作过于频繁' }) });
  const rotation = newRotation();
  rotation.beginRound({ curIds: [91] });
  rotation.start(9001);
  let out = null;
  for (let i = 0; i < 3; i += 1) out = await rotationStep({ rotation, client });
  equal(out.action, STEP.STOPPED);
  equal(out.stopKind, STOP_REASON.TOO_FAST);
  equal(rotation.status, ROTATION_STATUS.PAUSED, '连续过快应暂停（把决定权交回用户），而不是一直硬撞');
  assert(/操作过于频繁/.test(rotation.view().reason), '原因要可读：' + rotation.view().reason);
  equal(client.calls.start.length, 3, '撞满上限后不应再发讲解请求');
});

// ---------------------------------------------------------------------------
// 直播流消失：停下，不重连
// ---------------------------------------------------------------------------
await testAsync('E5 直播流消失：停止并给出可读原因，不无限重试', async () => {
  const client = makeClient({ waitOnSale: () => ok({ result: 1, data: {} }) });
  const rotation = newRotation();
  rotation.beginRound({ curIds: [101] });
  rotation.start(9001);
  const out = await rotationStep({ rotation, client });
  equal(out.action, STEP.STOPPED);
  equal(out.stopKind, STOP_REASON.NO_LIVE);
  equal(rotation.status, ROTATION_STATUS.STOPPED);
  assert(/没有读到当前直播间/.test(out.message || ''), '原因要可读：' + out.message);
  const again = await rotationStep({ rotation, client });
  equal(again.action, STEP.IDLE, '停下之后不应再发任何请求');
  equal(client.calls.start.length, 0);
  equal(client.calls.wait, 1, '只探测了一次，没有轮询重连');
});

await testAsync('E5 直播间换了场：停下，避免把货讲到另一场', async () => {
  const client = makeClient({ waitOnSale: () => ok({ result: 1, data: { liveStreamId: 9100 } }) });
  const rotation = newRotation();
  rotation.beginRound({ curIds: [102] });
  rotation.start(9001);
  const out = await rotationStep({ rotation, client });
  equal(out.stopKind, STOP_REASON.NO_LIVE);
  assert(/直播间已变/.test(out.message || ''), '换场要说清是换场：' + out.message);
  equal(client.calls.start.length, 0);
});

// ---------------------------------------------------------------------------
// 停止后的状态一致性
// ---------------------------------------------------------------------------
test('停止后状态自洽：running=false、没有"正在讲"、原因保留', () => {
  const rotation = newRotation();
  rotation.beginRound({ curIds: [111, 112] });
  rotation.start(9001);
  rotation.markCurrent(111);
  rotation.stop(STOP_REASON.MANUAL, '用户停止');
  const view = rotation.view({ 111: '保温杯' });
  equal(view.status, ROTATION_STATUS.STOPPED);
  equal(view.running, false);
  equal(view.currentId, null, '停下之后不能再显示"正在讲"');
  equal(view.reason, '用户停止');
  equal(view.queueLength, 2, '队列保留下来供查看，只是不再推进');
});

await testAsync('暂停后不能继续推进（resume 之前 current 不前进）', async () => {
  const client = makeClient();
  const rotation = newRotation();
  rotation.beginRound({ curIds: [121, 122] });
  rotation.start(9001);
  rotation.pause('用户暂停');
  const out = await rotationStep({ rotation, client });
  equal(out.action, STEP.IDLE);
  equal(rotation.current(), 121, '暂停期间游标不应变化');
  equal(client.calls.start.length, 0);
  rotation.resume();
  const after = await rotationStep({ rotation, client });
  equal(after.action, STEP.EXPLAINED);
  equal(client.calls.start, [121]);
});

await testAsync('轮末读车失败：停下而不是按空车开新轮', async () => {
  const client = makeClient({ onsale: () => fail(new AppError('NETWORK_ERROR', '连接被重置')) });
  const rotation = newRotation();
  rotation.beginRound({ curIds: [131] });
  rotation.start(9001);
  await rotationStep({ rotation, client }); // 讲掉唯一一件
  const out = await rotationStep({ rotation, client }); // 轮末读车失败
  equal(out.stopKind, STOP_REASON.CART_UNREADABLE);
  equal(rotation.status, ROTATION_STATUS.STOPPED);
  assert(/读不到车就不动账/.test(out.message || ''), '要说清为什么停：' + out.message);
});

summary();
