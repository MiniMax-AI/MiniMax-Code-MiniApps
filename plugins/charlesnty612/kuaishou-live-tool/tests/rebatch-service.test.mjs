// 整批换车的执行层：上下车顺序、容量回退、非幂等不重放、中途失败的中间态。
//
// 全部用进程内替身：不连平台、不碰真实账号、不等真实节流。
// 关键断言不是「返回了什么」，而是**发了几次写请求、每次写的是什么**——
// 换车最贵的错是重放（多挂一次）与单边（只下不上），两者都只在请求序列里看得出来。
import { runRebatchStep, readCartForRebatch } from '../miniapp/node/lib/rebatch-service.mjs';
import { CART_WRITE } from '../miniapp/node/lib/cart-service.mjs';
import { ok, fail, AppError } from '../miniapp/node/lib/result.mjs';
import { emptyRebatchCursor, withRebatchPlan, rebatchProgress } from '../miniapp/node/lib/rebatch.mjs';
import { testAsync, assert, equal, summary } from './_harness.mjs';

const CAPACITY_TEXT = '超过最大可挂车商品数, 当前 200 个';

const cards = (ids) => ids.map((id) => ({ commodityId: id, dataIndexAreaList: [{ key: '成交/库存', value: '0/5000' }] }));
const liveIds = (ids) => ok({ result: 1, data: { commodityCardList: cards(ids) } });

/**
 * 平台替身：onsale 按脚本返回车况；cartModify 按脚本返回结果，并记录每一次写。
 * 车况在两处被读：入口、以及每批写之后（执行层刻意每批读一次，以平台为准）。
 */
const makeClient = (script = {}) => {
  const calls = { writes: [], reads: 0 };
  let cart = Array.isArray(script.initialCart) ? script.initialCart.slice() : [];
  const writeScript = Array.isArray(script.writes) ? script.writes : [];
  return {
    calls,
    get cart() { return cart.slice(); },
    async onsale() {
      calls.reads += 1;
      if (typeof script.onsale === 'function') return script.onsale(calls.reads, cart.slice());
      return liveIds(cart);
    },
    async cartModify(payload) {
      const i = calls.writes.length;
      // 客户端收到的载荷字段是 beforeIds / afterIds（opItemIds 是平台侧的字段名，由 client 映射）。
      calls.writes.push({ opType: payload.opType, before: payload.beforeIds.slice(), after: payload.afterIds.slice() });
      const step = writeScript[i];
      const out = typeof step === 'function' ? step(payload, cart.slice()) : step;
      // 成功时按语义更新车况：REMOVE 的 after 是待删列表，ADD 的 after 是操作后全量。
      if (out === undefined) {
        cart = payload.opType === 'REMOVE'
          ? cart.filter((id) => !payload.afterIds.includes(id))
          : payload.afterIds.slice();
        calls.writes[calls.writes.length - 1].result = 'ok';
        return ok({ result: 1 });
      }
      calls.writes[calls.writes.length - 1].result = 'scripted';
      return out;
    },
  };
};

const plan = (evict, add) => ({
  plan: { evict, add },
});

const cursorFor = (evict, add, cart) => {
  const base = emptyRebatchCursor({ liveStreamId: 9001, batchSize: 50, batchIntervalMs: 0 });
  base.cur = cart;
  const c = withRebatchPlan(base, { evict, add }, { at: 1 });
  c.batchIntervalMs = 0;
  return c;
};

const ids = (from, n) => Array.from({ length: n }, (_, i) => from + i);

// ---------------------------------------------------------------------------
// 顺序：先下车、再上等量的一批
// ---------------------------------------------------------------------------
await testAsync('一步 = 先 REMOVE 一批、再 ADD 等量一批（顺序不能反）', async () => {
  const evict = ids(100, 3);
  const add = ids(200, 3);
  const client = makeClient({ initialCart: [100, 101, 102, 300] });
  const out = await runRebatchStep({
    client, liveStreamId: 9001, cursor: cursorFor(evict, add, [100, 101, 102, 300]), sleep: async () => {},
  });
  equal(client.calls.writes.map((w) => w.opType), ['REMOVE', 'ADD']);
  equal(out.cursor.evicted, [100, 101, 102]);
  equal(out.cursor.added, [200, 201, 202]);
  equal(out.stop, true, '一个 step 正好做完整个计划时就该 done');
  equal(out.cursor.phase, 'done');
});

await testAsync('REMOVE 的 after 是「本次要下车的列表」，ADD 的 before 是操作后车上快照', async () => {
  const client = makeClient({ initialCart: [100, 101, 900] });
  await runRebatchStep({
    client, liveStreamId: 9001, cursor: cursorFor([100], [200], [100, 101, 900]), sleep: async () => {},
  });
  const [rm, ad] = client.calls.writes;
  equal(rm.opType, 'REMOVE');
  equal(rm.before, [100, 101, 900], '下车请求要带操作前完整快照（平台用它做前置校验）');
  equal(rm.after, [100], 'REMOVE 的 opItemIds 是待删列表');
  equal(ad.opType, 'ADD');
  equal(ad.before, [101, 900], '下车后必须用新快照作为 ADD 的前置');
  equal(ad.after, [101, 900, 200], 'ADD 的 opItemIds 是操作后全量');
});

await testAsync('下车之后即使收到停止信号，也要先发配对的上车（不允许单边净减）', async () => {
  let stopped = false;
  const client = makeClient({ initialCart: [100, 101] });
  const out = await runRebatchStep({
    client, liveStreamId: 9001, cursor: cursorFor([100], [200], [100, 101]),
    sleep: async () => { stopped = true; }, isStopped: () => stopped,
  });
  equal(client.calls.writes.map((w) => w.opType), ['REMOVE', 'ADD'], '配对必须完成');
  equal(out.cursor.added, [200]);
});

// ---------------------------------------------------------------------------
// 中途失败：停在真实中间态
// ---------------------------------------------------------------------------
await testAsync('REMOVE 失败 -> 立即停，且不发 ADD（下不了车就不上车）', async () => {
  const client = makeClient({
    initialCart: [100, 101],
    writes: [{ ok: false, error: new AppError('HTTP_ERROR', '快照已产生变更', { status: 400 }) }],
  });
  const out = await runRebatchStep({
    client, liveStreamId: 9001, cursor: cursorFor([100], [200], [100, 101]), sleep: async () => {},
  });
  equal(client.calls.writes.length, 1, 'REMOVE 失败后不许再发 ADD');
  equal(out.stop, true);
  equal(out.cursor.evicted, []);
  equal(out.cursor.added, []);
  assert(out.message.includes('REMOVE 批失败'), out.message);
  equal(out.stopReason, 'failed');
});

await testAsync('REMOVE 成功但 ADD 失败 -> 中间态如实：已下车、未上车、可算出少了几件', async () => {
  const client = makeClient({
    initialCart: [100, 101, 300],
    writes: [
      undefined, // REMOVE 成功
      { ok: false, error: new AppError('HTTP_ERROR', '平台拒绝', { status: 400 }) },
    ],
  });
  const out = await runRebatchStep({
    client, liveStreamId: 9001, cursor: cursorFor([100], [200], [100, 101, 300]), sleep: async () => {},
  });
  equal(out.cursor.evicted, [100]);
  equal(out.cursor.added, []);
  equal(out.cursor.unpaired, [100]);
  assert(out.cursor.progress.intermediate, '必须标记为中间态');
  assert(out.cursor.progress.text.includes('只下车未上车'), out.cursor.progress.text);
  assert(out.cursor.progress.text.includes('车比开始时少 1 件'), out.cursor.progress.text);
});

await testAsync('写回报断连但只读回查确认没生效 -> 判明确失败，绝不重发 ADD', async () => {
  const client = makeClient({
    initialCart: [100, 101],
    writes: [
      undefined, // REMOVE 成功
      () => fail(new AppError('NETWORK_ERROR', 'socket hang up')), // ADD 断连
    ],
  });
  // 回查能读到车、200 不在车上 -> 平台明确没生效，不是「结果未知」。
  const out = await runRebatchStep({
    client, liveStreamId: 9001, cursor: cursorFor([100], [200], [100, 101]), sleep: async () => {},
  });
  const adds = client.calls.writes.filter((w) => w.opType === 'ADD');
  equal(adds.length, 1, '回查过就绝不再写一次：' + JSON.stringify(client.calls.writes));
  equal(out.stop, true);
  equal(out.stopReason, 'failed');
  assert(out.message.includes('ADD 批失败'), out.message);
});

await testAsync('写回报断连且回查也读不到 -> 判「结果未知」，只回查不重发', async () => {
  const client = makeClient({
    initialCart: [100, 101],
    // 第 1 次读车（REMOVE 后刷新）成功；第 2 次（ADD 断连后的只读回查）也读不到。
    onsale: (n, cart) => (n === 2 ? fail(new AppError('NETWORK_ERROR', '回查也断连')) : liveIds(cart)),
    writes: [
      undefined, // REMOVE 成功
      () => fail(new AppError('NETWORK_ERROR', 'socket hang up')), // ADD 断连
    ],
  });
  const out = await runRebatchStep({
    client, liveStreamId: 9001, cursor: cursorFor([100], [200], [100, 101]), sleep: async () => {},
  });
  const adds = client.calls.writes.filter((w) => w.opType === 'ADD');
  equal(adds.length, 1, '结果未知时绝不允许重发 ADD：' + JSON.stringify(client.calls.writes));
  equal(out.stop, true);
  equal(out.stopReason, 'unknown');
  assert(out.message.includes('未重发写请求'), out.message);
});

// ---------------------------------------------------------------------------
// 容量回退
// ---------------------------------------------------------------------------
await testAsync('ADD 撞容量满 -> 降额重试成功：只把成功的部分计入已上车，剩余留到下个 step', async () => {
  const evict = ids(100, 50);
  const add = ids(200, 50);
  const cart = evict.slice();
  const client = makeClient({
    initialCart: cart,
    writes: [
      undefined,
      { ok: true, value: { error_msg: CAPACITY_TEXT } },
      undefined, // 25 个成功
    ],
  });
  const out = await runRebatchStep({
    client, liveStreamId: 9001, cursor: cursorFor(evict, add, cart), sleep: async () => {},
  });
  equal(client.calls.writes.map((w) => w.opType), ['REMOVE', 'ADD', 'ADD']);
  const sizes = client.calls.writes.filter((w) => w.opType === 'ADD').map((w) => w.after.length - w.before.length);
  equal(sizes, [50, 25], '降额重试必须是更小的批，不能重发同一批');
  equal(out.cursor.added.length, 25);
  equal(out.action, 'capacity_partial');
  equal(out.stop, false, '部分成功不是失败：剩余交给下个 step');
  equal(out.cursor.plan.add.length, 25, '未尝试的 25 个要放回上车队列');
  assert(out.message.includes('剩余 25 个'), out.message);

  // 下个 step 正好从剩余开头取起（不跳项、不漏项）
  const next = await runRebatchStep({
    client, liveStreamId: 9001, cursor: out.cursor, sleep: async () => {},
  });
  const nextAdd = client.calls.writes.filter((w) => w.opType === 'ADD').at(-1);
  equal(nextAdd.after.slice(-1)[0], add[49], '第二批必须从剩余的第一件开始补到第 50 件');
  assert(!next.stop || next.cursor.added.length === 50, '第二轮要把剩余补完');
});

await testAsync('ADD 一直容量满 -> 砍到最小批仍装不下就放弃，且写请求次数有界', async () => {
  const evict = ids(100, 50);
  const add = ids(200, 50);
  const cart = evict.slice();
  const capacity = { ok: true, value: { error_msg: CAPACITY_TEXT } };
  const client = makeClient({ initialCart: cart, writes: [undefined, capacity, capacity, capacity, capacity, capacity, capacity, capacity] });
  const out = await runRebatchStep({
    client, liveStreamId: 9001, cursor: cursorFor(evict, add, cart), sleep: async () => {},
  });
  equal(out.stop, true);
  equal(out.stopReason, 'capacity', out.stopReason);
  assert(out.message.includes('已降到最小批'), out.message);
  const adds = client.calls.writes.filter((w) => w.opType === 'ADD');
  // 50 -> 25 -> 12 -> 6 -> 3 -> 1 -> 放弃：最多 6 次 ADD，绝不允许无限撞。
  assert(adds.length <= 6, '降额重试次数失控：' + adds.length);
  const sizes = adds.map((w) => w.after.length - w.before.length);
  equal(sizes, [50, 25, 12, 6, 3, 1].slice(0, sizes.length));
  equal(out.cursor.added.length, 0, '一件都没上成，不能记成已上车');
});

await testAsync('降额重试每次都换更小的批：不会重发同一个目标（非幂等不重放）', async () => {
  const evict = ids(100, 8);
  const add = ids(200, 8);
  const capacity = { ok: true, value: { error_msg: CAPACITY_TEXT } };
  const client = makeClient({ initialCart: evict.slice(), writes: [undefined, capacity, capacity, capacity, undefined] });
  await runRebatchStep({
    client, liveStreamId: 9001, cursor: cursorFor(evict, add, add.length ? evict.slice() : []), sleep: async () => {},
  });
  const adds = client.calls.writes.filter((w) => w.opType === 'ADD');
  const targets = adds.map((w) => JSON.stringify(w.after));
  equal(new Set(targets).size, targets.length, '出现了完全相同的写目标（等于重放）：' + targets.join(' | '));
  for (let i = 1; i < adds.length; i += 1) {
    assert(adds[i].after.length - adds[i].before.length < adds[i - 1].after.length - adds[i - 1].before.length,
      '降额必须严格变小');
  }
});

// ---------------------------------------------------------------------------
// 入口读车与停止
// ---------------------------------------------------------------------------
await testAsync('入口读车失败 -> 明确「读不到」，不发任何写', async () => {
  const client = makeClient({ onsale: () => fail(new AppError('NETWORK_ERROR', '连接被重置')) });
  const out = await readCartForRebatch(client);
  equal(out.ok, false);
  assert(out.reason.includes('连接被重置'), out.reason);
  equal(client.calls.writes.length, 0);
});

await testAsync('收到停止信号且本步还没开始写 -> 一个写都不发', async () => {
  const client = makeClient({ initialCart: [100] });
  const out = await runRebatchStep({
    client, liveStreamId: 9001, cursor: cursorFor([100], [200], [100]),
    isStopped: () => true, sleep: async () => {},
  });
  equal(client.calls.writes.length, 0);
  equal(client.calls.reads, 0);
  equal(out.stop, true);
  equal(out.stopReason, 'user');
});

await testAsync('平台报「不在架」-> 被拒商品交回本地库淘汰，且立即停', async () => {
  const client = makeClient({
    initialCart: [100, 101],
    writes: [undefined, { ok: true, value: { error_msg: '商品不在架:203,204' } }],
  });
  const out = await runRebatchStep({
    client, liveStreamId: 9001, cursor: cursorFor([100], [200, 201], [100, 101]), sleep: async () => {},
  });
  equal(out.notOnShelfIds, [203, 204]);
  equal(out.stop, true);
  assert(out.message.includes('不在架'), out.message);
});

await testAsync('游标每步整体返回一份新对象：调用方不必猜哪些字段变了', async () => {
  const client = makeClient({ initialCart: [100, 101] });
  const before = cursorFor([100], [200], [100, 101]);
  const out = await runRebatchStep({ client, liveStreamId: 9001, cursor: before, sleep: async () => {} });
  assert(out.cursor !== before, '必须返回新游标');
  equal(before.evicted, [], '不得就地修改入参游标');
  assert(Array.isArray(out.cursor.cur) && out.cursor.cur.length === 2, '车上快照要按平台回读结果更新');
});

await testAsync('P2-5 真实写车一步后 step 推进；触到 hardStepCap 即停且不再发写', async () => {
  const evict = ids(100, 20);
  const add = ids(200, 20);
  const client = makeClient({ initialCart: evict.slice(), writes: [] });
  const c = cursorFor(evict, add, evict.slice());
  c.batchSize = 5;
  c.hardStepCap = 2;
  const out1 = await runRebatchStep({ client, liveStreamId: 9001, cursor: c, sleep: async () => {} });
  equal(out1.action, 'removed_batch', '第一步应有真实写车');
  equal(out1.cursor.step, 1, '真实写车一步后 step 必须 +1');
  const out2 = await runRebatchStep({ client, liveStreamId: 9001, cursor: out1.cursor, sleep: async () => {} });
  equal(out2.cursor.step, 2, '第二步 step 继续 +1');
  const writesBefore = client.calls.writes.length;
  const out3 = await runRebatchStep({ client, liveStreamId: 9001, cursor: out2.cursor, sleep: async () => {} });
  equal(out3.stop, true);
  equal(out3.stopReason, 'hard_cap', '触顶应硬停：' + out3.stopReason);
  equal(client.calls.writes.length, writesBefore, 'hard_cap 后不再发写车请求');
});

// ---------------------------------------------------------------------------
// P1-12：降额重试被拒且报「不在架」时，也要把不在架商品交回本地库淘汰
// ---------------------------------------------------------------------------
await testAsync('P1-12 降额重试报不在架：notOnShelf 仍被收集（不被 break 吞掉）', async () => {
  const evict = ids(100, 10);
  const add = ids(200, 10);
  const cart = evict.slice();
  const client = makeClient({
    initialCart: cart,
    writes: [
      undefined, // REMOVE 成功
      { ok: true, value: { error_msg: CAPACITY_TEXT } }, // 首发 ADD 撞容量满
      { ok: true, value: { error_msg: '商品不在架:203,204' } }, // 降额重试：不在架（非容量）
    ],
  });
  const out = await runRebatchStep({
    client, liveStreamId: 9001, cursor: cursorFor(evict, add, cart), sleep: async () => {},
  });
  equal(out.notOnShelfIds, [203, 204], '降额重试的不在架被吞掉，本地库不会淘汰这两件');
  equal(out.stopReason, 'failed');
});

// ---------------------------------------------------------------------------
// P0-7：降额等待中收到停止信号 —— 本批 ADD 尚未发出，不能推进游标/记失败
// ---------------------------------------------------------------------------
await testAsync('P0-7 降额等待中暂停：addCursor 不推进、failed 不增、不再发写', async () => {
  const evict = ids(100, 10);
  const add = ids(200, 10);
  const cart = evict.slice();
  const capacity = { ok: true, value: { error_msg: CAPACITY_TEXT } };
  let stopped = false;
  const client = makeClient({
    initialCart: cart,
    // REMOVE 成功；首发 ADD 撞容量满（明确拒绝，未落地）；停止后不得再发降额重试。
    writes: [undefined, capacity],
  });
  const cursor = cursorFor(evict, add, cart);
  cursor.batchIntervalMs = 100; // 让重试进入 waitSlice，才能观察到停止信号
  const out = await runRebatchStep({
    client, liveStreamId: 9001, cursor,
    sleep: async () => { stopped = true; },
    isStopped: () => stopped,
  });
  equal(out.action, 'stopped');
  equal(out.stopReason, 'user');
  equal(out.cursor.addCursor, 0, 'ADD 未发出就推进游标，恢复时会漏掉这一批');
  equal(out.cursor.failed.length, 0, '用户暂停不是写入失败，不该记入 failed');
  const adds = client.calls.writes.filter((w) => w.opType === 'ADD');
  equal(adds.length, 1, '停止后不得再发降额重试写');
});

summary();
