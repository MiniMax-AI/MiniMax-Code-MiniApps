// 备货（E5）判定层与执行层：积压优先、一步一写、结果未知不重发、上架职责互斥。
//
// 全部用进程内替身：不连平台、不碰真实账号。关键断言是「写了几次、写的是哪条」——
// 备货最贵的错是同一条商品被两条线各写一次（两次真实写入），以及超时后重发。
import {
  STOCK_DEFAULTS, STOCK_STEP, SHELF_OWNER, shelfOwnerText, normalizeStockConfig,
  idleBackoffMs, pickStockBacklogRow, countStockBacklog, nextSearchItem,
  stockProgress, emptyStockCursor, stockShouldStop,
} from '../miniapp/node/lib/stock.mjs';
import { runStockStep } from '../miniapp/node/lib/stock-service.mjs';
import { createStockService } from '../miniapp/node/lib/services/stock.mjs';
import { COLLECTION_STATUS } from '../miniapp/node/lib/collection.mjs';
import { fail, AppError } from '../miniapp/node/lib/result.mjs';
import { test, testAsync, assert, equal, summary } from './_harness.mjs';

// ---------------------------------------------------------------------------
// 判定层
// ---------------------------------------------------------------------------
test('参数归一：间隔低于 10 秒夹到 10 秒，need 不超上限', () => {
  const cfg = normalizeStockConfig({ need: 999, intervalMs: 1, pageIntervalMs: -1, maxPages: 999 });
  equal(cfg.need, STOCK_DEFAULTS.maxNeed);
  equal(cfg.intervalMs, STOCK_DEFAULTS.minIntervalMs);
  equal(cfg.maxPages, 100);
  assert(cfg.pageIntervalMs >= 0);
});

test('空转退避：1x / 3x / 6x / 10x 四档，只升不降', () => {
  const b = STOCK_DEFAULTS.intervalMs;
  equal(idleBackoffMs({ idleRounds: 0, baseMs: b }), b);
  equal(idleBackoffMs({ idleRounds: 2, baseMs: b }), b);
  equal(idleBackoffMs({ idleRounds: 3, baseMs: b }), b * 3);
  equal(idleBackoffMs({ idleRounds: 10, baseMs: b }), b * 6);
  equal(idleBackoffMs({ idleRounds: 20, baseMs: b }), b * 10);
});

test('积压优先挑最新入库，且排除终态与已试过的', () => {
  const rows = [
    { relItemId: '1', shelvedAt: 0, shelfFails: 0 },
    { relItemId: '2', shelvedAt: 0, shelfFails: 0 },
    { relItemId: '3', shelvedAt: 1, shelfFails: 0 },
    { relItemId: '4', shelvedAt: 0, shelfFails: 3 },
    { relItemId: '5', shelvedAt: 0, shelfFails: 0, authBlocked: 1 },
    { relItemId: '6', shelvedAt: 0, shelfFails: 0, shelfState: 'unknown' },
  ];
  equal(pickStockBacklogRow(rows), rows[1], '最新入库未上架的优先');
  equal(pickStockBacklogRow(rows, { exclude: ['2'] }), rows[0], '排除集里的不再挑');
  equal(pickStockBacklogRow(rows, { exclude: ['2', '1'] }), null);
  equal(countStockBacklog(rows), 2, '终态不算剩余');
});

test('搜索取件：跳过已见、已在库、平台已加、缺分销 ID', () => {
  const page = [
    { relItemId: '1', distributeItemId: 'd1', isAdded: false },
    { relItemId: '2', distributeItemId: 'd2', isAdded: true },
    { relItemId: '3', distributeItemId: '', isAdded: false },
    { relItemId: '4', distributeItemId: 'd4', isAdded: false },
  ];
  const r = nextSearchItem(page, { seen: [], localIds: ['1'] });
  equal(r.item.relItemId, '4', '1 已在库、2 已加、3 缺分销，只剩 4');
  equal(r.seenIds, ['1', '2', '3', '4'], '被跳过的也要记 seen，避免下页重复评估');
  const again = nextSearchItem(page, { seen: r.seenIds, localIds: [] });
  equal(again.item, null, '同一页已全见过，不再给出可写项');
});

test('上架职责归属文本讲清互斥：同一账号同一时刻只有一个', () => {
  assert(shelfOwnerText(SHELF_OWNER.STOCK).includes('自动补上架要等备货结束'));
  assert(shelfOwnerText(SHELF_OWNER.BACKLOG).includes('备货要等它结束'));
  assert(shelfOwnerText(SHELF_OWNER.NONE).includes('没有任务在负责上架'));
});

test('备货进度与停止判定：备够 / 连续失败都停，且文案如实', () => {
  const done = stockProgress({ need: 3, shelved: 3, skipped: 1, phase: 'done' });
  assert(done.text.includes('备货完成'), done.text);
  equal(done.remaining, 0);
  const stopped = stockProgress({ need: 5, shelved: 2, failed: 1, phase: 'stopped', stopText: '登录态失效' });
  assert(stopped.text.includes('中途停止'), stopped.text);
  assert(stopped.text.includes('原因：登录态失效'), stopped.text);
  equal(stockShouldStop({ need: 3, shelved: 3 }).reason, 'need_met');
  equal(stockShouldStop({ need: 10, shelved: 1, consecutiveFailures: 5 }).reason, 'failures');
  equal(stockShouldStop({ need: 10, shelved: 1, consecutiveFailures: 2 }).stop, false);
});

// ---------------------------------------------------------------------------
// 执行层：一步一写
// ---------------------------------------------------------------------------
const shelfClient = () => ({
  async searchItems() { return { ok: true, value: { result: 1, data: { itemList: [] } } }; },
});

await testAsync('一步只写一件：消化积压优先，且不碰搜索', async () => {
  const writes = [];
  const applyShelf = async (p) => { writes.push(p.relItemId); return { writeCalls: 1, state: 'success' }; };
  const cursor = emptyStockCursor({ need: 2, keyword: '口红' });
  const out = await runStockStep({
    client: shelfClient(), cursor,
    rows: [{ relItemId: '10', distributeItemId: 'd10', soldCount: 100, shelvedAt: 0, shelfFails: 0 }],
    deps: { applyShelf }, sleep: async () => {},
  });
  equal(out.action, 'backlog');
  equal(writes, ['10'], '一步只发一次加货架写');
  equal(out.cursor.shelved, 1);
  equal(out.writeCalls, 1);
});

await testAsync('缺分销 ID 不写请求：直接移出队列', async () => {
  let wrote = 0;
  const marked = [];
  const out = await runStockStep({
    client: shelfClient(), cursor: emptyStockCursor({ need: 2 }),
    rows: [{ relItemId: '10', distributeItemId: '', shelvedAt: 0, shelfFails: 0 }],
    deps: { applyShelf: async () => { wrote += 1; }, markResult: async (id, v) => marked.push([id, v]) },
    sleep: async () => {},
  });
  equal(wrote, 0, '空分销 ID 绝不能发写请求');
  equal(out.action, 'failed');
  assert(marked[0][1].fatal === true, '必须移出自动队列');
});

await testAsync('结果未知标待确认、退出自动队列，绝不重发', async () => {
  let writes = 0;
  const marked = [];
  const out = await runStockStep({
    client: shelfClient(), cursor: emptyStockCursor({ need: 2 }),
    rows: [{ relItemId: '10', distributeItemId: 'd10', soldCount: 100, shelvedAt: 0, shelfFails: 0 }],
    deps: {
      applyShelf: async () => { writes += 1; return { writeCalls: 1, state: 'unknown', detail: 'timeout' }; },
      markResult: async (id, v) => marked.push([id, v]),
    },
    sleep: async () => {},
  });
  equal(writes, 1, 'unknown 时只允许一次写，不重发');
  equal(out.action, 'backlog', 'action 表示这一步走的是积压线');
  equal(out.cursor.lastStep, STOCK_STEP.UNKNOWN, '具体结果在 lastStep 里如实标待确认');
  assert(out.message.includes('未重发写请求'), out.message);
  assert(marked[0][1].state === 'unknown' && marked[0][1].fatal === true);
});

await testAsync('登录态失效 -> 立即停线，且不再写', async () => {
  let writes = 0;
  const out = await runStockStep({
    client: shelfClient(), cursor: emptyStockCursor({ need: 5 }),
    rows: [{ relItemId: '10', distributeItemId: 'd10', soldCount: 100, shelvedAt: 0, shelfFails: 0 }],
    deps: { applyShelf: async () => { writes += 1; return { writeCalls: 1, sessionInvalid: true, state: 'failure' }; } },
    sleep: async () => {},
  });
  equal(writes, 1);
  equal(out.stop, true);
  equal(out.stopReason, 'session');
});

await testAsync('搜索补货一步一写：写成功后记入本地库', async () => {
  let ensured = 0;
  const writes = [];
  const client = {
    async searchItems() {
      return { ok: true, value: { result: 1, data: { itemList: [
        { relItemId: '77', distributeItemId: 'd77', itemTitle: '新品', zkFinalPrice: '9', soldCountThirtyDays: '88' },
      ] } } };
    },
  };
  const out = await runStockStep({
    client, cursor: emptyStockCursor({ need: 2, keyword: '新品' }), rows: [],
    deps: {
      applyShelf: async (p) => { writes.push(p.relItemId); return { writeCalls: 1, state: 'success' }; },
      ensureLocal: async () => { ensured += 1; },
      localIds: [],
    },
    sleep: async () => {},
  });
  equal(out.action, 'search');
  equal(writes, ['77']);
  equal(ensured, 1, '搜到的新品要记入本地库，下一轮走积压线');
  equal(out.writeCalls, 1);
});

await testAsync('积压行月销量空串是数据缺口：照常上架，不移出队列', async () => {
  const writes = [];
  const marked = [];
  const out = await runStockStep({
    client: shelfClient(), cursor: emptyStockCursor({ need: 2 }), minSold: 1,
    rows: [{ relItemId: '10', distributeItemId: 'd10', soldCount: '', shelvedAt: 0, shelfFails: 0 }],
    deps: {
      applyShelf: async (p) => { writes.push(p.relItemId); return { writeCalls: 1, state: 'success' }; },
      markResult: async (id, v) => marked.push([id, v]),
    },
    sleep: async () => {},
  });
  equal(out.action, 'backlog');
  equal(writes, ['10']);
  assert(marked.length === 0 || marked[0][1].fatal === false, '缺数据的行不能被移出队列（fatal 必须为 false）');
});

await testAsync('积压行显式 0 月销量仍移出队列（门槛 1）', async () => {
  const marked = [];
  let wrote = 0;
  const out = await runStockStep({
    client: shelfClient(), cursor: emptyStockCursor({ need: 2 }), minSold: 1,
    rows: [{ relItemId: '10', distributeItemId: 'd10', soldCount: '0', shelvedAt: 0, shelfFails: 0 }],
    deps: {
      applyShelf: async () => { wrote += 1; },
      markResult: async (id, v) => marked.push([id, v]),
    },
    sleep: async () => {},
  });
  equal(out.action, 'skipped');
  equal(wrote, 0);
  assert(marked[0][1].fatal === true);
});

await testAsync('搜索项月销量空串是数据缺口：照常上架', async () => {
  const writes = [];
  const client = {
    async searchItems() {
      return { ok: true, value: { result: 1, data: { itemList: [
        { relItemId: '77', distributeItemId: 'd77', itemTitle: '新品', zkFinalPrice: '9', soldCountThirtyDays: '' },
      ] } } };
    },
  };
  const out = await runStockStep({
    client, cursor: emptyStockCursor({ need: 2, keyword: '新品' }), rows: [], minSold: 1,
    deps: {
      applyShelf: async (p) => { writes.push(p.relItemId); return { writeCalls: 1, state: 'success' }; },
      ensureLocal: async () => {},
      localIds: [],
    },
    sleep: async () => {},
  });
  equal(out.action, 'search');
  equal(writes, ['77']);
});

// ---------------------------------------------------------------------------
// P1-3 备货短页状态机：短页到底后 idle 重置页号，不许永久卡在页数上限。
// ---------------------------------------------------------------------------
const shortPageClient = (calls) => ({
  async searchItems(payload) {
    calls.push(payload);
    return { ok: true, value: { result: 1, data: { itemList: [
      { relItemId: '1', distributeItemId: 'd1', itemTitle: 'A', zkFinalPrice: '9', soldCountThirtyDays: '9' },
      { relItemId: '2', distributeItemId: 'd2', itemTitle: 'B', zkFinalPrice: '9', soldCountThirtyDays: '9' },
    ] } } };
  },
});

test('空游标带 pageExhausted:false（短页到底标记）', () => {
  equal(emptyStockCursor().pageExhausted, false);
});

await testAsync('备货短页：本页挑完后 idle 并重置页号，不空打到页数上限', async () => {
  const calls = [];
  const client = shortPageClient(calls);
  const deps = {
    applyShelf: async () => ({ writeCalls: 1, state: 'success' }),
    ensureLocal: async () => {}, localIds: [],
  };
  let cursor = emptyStockCursor({ need: 5, keyword: '短页', maxPages: 3 });
  const o1 = await runStockStep({ client, cursor, rows: [], deps, sleep: async () => {} });
  equal(o1.action, 'search');
  cursor = o1.cursor;
  const o2 = await runStockStep({ client, cursor, rows: [], deps, sleep: async () => {} });
  equal(o2.action, 'search');
  cursor = o2.cursor;
  const searchesBefore = calls.length;
  const o3 = await runStockStep({ client, cursor, rows: [], deps, sleep: async () => {} });
  equal(o3.action, 'idle', '本页耗尽后应进 idle，不是继续翻页');
  equal(calls.length, searchesBefore, 'idle 那一拍不该额外空打搜索');
  equal(o3.cursor.pageNo, 0, 'idle 后页号归零');
  equal(o3.cursor.pcursor, 0);
  equal(o3.cursor.idleRounds, 1);
});

await testAsync('备货到页数上限进 idle 后重置页号，下一拍重新从第 1 页搜', async () => {
  const calls = [];
  const client = shortPageClient(calls);
  const deps = {
    applyShelf: async () => ({ writeCalls: 1, state: 'success' }),
    ensureLocal: async () => {}, localIds: [],
  };
  const cursor = emptyStockCursor({ need: 5, keyword: '上限', maxPages: 2 });
  cursor.pageNo = 2;      // 已到上限
  cursor.pcursor = 40;
  cursor.seen = ['1', '2']; // 返回结果都见过，会走到页数上限分支
  const o = await runStockStep({ client, cursor, rows: [], deps, sleep: async () => {} });
  equal(o.action, 'idle');
  equal(o.cursor.pageNo, 0, '到上限后必须重置页号，否则永久 idle');
  equal(o.cursor.pcursor, 0);
  const before = calls.length;
  await runStockStep({ client, cursor: o.cursor, rows: [], deps, sleep: async () => {} });
  assert(calls.length > before, '重置后下一拍必须重新发搜索请求');
});

// ---------------------------------------------------------------------------
// P0-9 备货落库契约：先确保本地行存在再回写结论（markShelfResult 对缺行是空操作），
// 且只有明确成功才写 shelvedAt。
// ---------------------------------------------------------------------------
const oneItemClient = () => ({
  async searchItems() {
    return { ok: true, value: { result: 1, data: { itemList: [
      { relItemId: '88', distributeItemId: 'd88', itemTitle: '货', zkFinalPrice: '9', soldCountThirtyDays: '9' },
    ] } } };
  },
});

const traceDeps = (result) => {
  const order = [];
  return {
    order,
    deps: {
      applyShelf: async () => { order.push('shelf'); return { ...result }; },
      ensureLocal: async () => { order.push('ensure'); },
      markResult: async (rel, patch) => { order.push('mark:' + patch.state); },
      localIds: [],
    },
  };
};

const runSearchStep = (deps) => runStockStep({
  client: oneItemClient(),
  cursor: emptyStockCursor({ need: 2, keyword: '关键词' }),
  rows: [], deps, sleep: async () => {},
});

await testAsync('P0-9 搜索成功：先落库再回写 success', async () => {
  const t = traceDeps({ writeCalls: 1, state: 'success' });
  const out = await runSearchStep(t.deps);
  equal(out.action, 'search');
  equal(t.order, ['shelf', 'ensure', 'mark:success']);
});

await testAsync('P0-9 搜索明确失败：先落库再回写 failure', async () => {
  const t = traceDeps({ writeCalls: 1, state: 'failure', detail: '平台拒绝' });
  const out = await runSearchStep(t.deps);
  equal(out.action, 'failed');
  equal(t.order, ['shelf', 'ensure', 'mark:failure']);
});

await testAsync('P0-9 搜索结果未知：必须先落库再标待确认，不许丢行', async () => {
  const t = traceDeps({ writeCalls: 1, state: 'unknown', detail: '超时' });
  const out = await runSearchStep(t.deps);
  equal(out.action, 'unknown');
  equal(t.order, ['shelf', 'ensure', 'mark:unknown'], 'markShelfResult 对缺行是空操作，必须先 ensureLocal');
});

await testAsync('P0-9 搜索需手动授权：先落库再回写 failure(auth)', async () => {
  const t = traceDeps({ writeCalls: 1, state: 'failure', authRequired: true, detail: '需授权' });
  const out = await runSearchStep(t.deps);
  equal(out.action, 'auth');
  equal(t.order, ['shelf', 'ensure', 'mark:failure']);
});

// ---------------------------------------------------------------------------
// P1-21 连续失败达上限自动停线（stockShouldStop 的 failures 分支）。
// ---------------------------------------------------------------------------
const failStep = async (consecutiveFailures, shelfResult = { writeCalls: 1, state: 'failure', detail: '平台拒绝' }) => {
  let writes = 0;
  const cursor = emptyStockCursor({ need: 50, keyword: '关键词' });
  cursor.consecutiveFailures = consecutiveFailures;
  const out = await runStockStep({
    client: shelfClient(), cursor,
    rows: [{ relItemId: '10', distributeItemId: 'd10', soldCount: 100, shelvedAt: 0, shelfFails: 0 }],
    deps: { applyShelf: async () => { writes += 1; return shelfResult; } },
    sleep: async () => {},
  });
  return { out, writes };
};

await testAsync('P1-21 连续失败达上限：本拍收尾即自动停线', async () => {
  const { out, writes } = await failStep(4);
  equal(writes, 1, '第 5 次失败这一拍仍如实写一次');
  equal(out.cursor.consecutiveFailures, 5);
  equal(out.stop, true);
  equal(out.stopReason, 'failures');
  assert(out.message.includes('自动停线'), out.message);
});

await testAsync('P1-21 未达上限不停线（差一次也不行）', async () => {
  const { out } = await failStep(3);
  equal(out.cursor.consecutiveFailures, 4);
  equal(out.stop, false);
  equal(out.stopReason, '');
});

await testAsync('P1-21 登录态失效优先于连续失败原因，不被覆盖', async () => {
  const { out } = await failStep(5, { writeCalls: 1, state: 'failure', sessionInvalid: true, detail: '登录态已失效' });
  equal(out.stop, true);
  equal(out.stopReason, 'session');
});

// ---------------------------------------------------------------------------
// P0-9 接线：services/stock.mjs 的 ensureLocal 必须以「未上架」身份落库。
// ---------------------------------------------------------------------------
await testAsync('P0-9 备货接线：ensureLocal 传 shelved:false，未知结果先落库后回写', async () => {
  const order = [];
  const added = [];
  const marked = [];
  const entry = {
    status: COLLECTION_STATUS.RUNNING, busy: false, released: false,
    taskId: 't1', record: {}, pageSize: 20, message: '',
    cursor: emptyStockCursor({ need: 2, keyword: '接线' }),
    client: {
      async searchItems() {
        return { ok: true, value: { result: 1, data: { itemList: [
          { relItemId: '66', distributeItemId: 'd66', itemTitle: '接线货', zkFinalPrice: '9', soldCountThirtyDays: '9' },
        ] } } };
      },
      async saveShelfItem() { return fail(new AppError('TIMEOUT', '请求超时（20 秒未响应）')); },
    },
  };
  const svc = createStockService({
    requireAccount: () => ({ id: 'acc' }),
    cookiesFor: async () => [],
    log: async () => {},
    emit: () => {},
    clientFactory: async () => entry.client,
    jobView: () => null,
    now: () => 1_700_000_000_000,
    stockEntry: () => entry,
    collectionEntry: () => null,
    shelfOwner: () => 'none',
    catalog: {
      listLocal: () => [],
      localIds: () => new Set(),
      addLocal: async (id, item, opts) => { added.push({ id, item, opts }); order.push('ensure'); return { added: true, reason: 'ok' }; },
      markShelfResult: async (id, rel, patch) => { marked.push({ id, rel, patch }); order.push('mark:' + patch.state); return { updated: true }; },
    },
    collectionStore: { listKeywords: () => [] },
    jobs: { stop: async () => {} },
    jobsRuntime: {
      sync: async () => {}, syncCursor: async () => {}, schedule: () => {},
      clear: () => {}, release: () => {}, pause: async () => {},
    },
    stocks: {},
    stockDefaults: { need: 5, intervalMs: 10000, pageIntervalMs: 0 },
    stockPageSize: 20,
    backlogMaxRetries: 3,
    collectionSleep: async () => {},
  });
  const out = await svc.stockTick({ accountId: 'acc' });
  equal(added.length, 1, 'unknown 结果也必须先落库（否则缺行导致状态丢失）');
  equal(added[0].opts.shelved, false, '落库时不能预标已上架');
  equal(added[0].opts.addedFrom, 'stock');
  equal(marked[0].patch.state, 'unknown');
  equal(order, ['ensure', 'mark:unknown'], '先落库再回写');
  equal(out.action, 'unknown');
});

// ---------------------------------------------------------------------------
// 看守用例（只加断言，不改行为）：备货翻页节流等待中被停止。
// 这条分支在正常跑满整批时一次都走不到，单独钉住它的返回体与「不再发搜索」。
// ---------------------------------------------------------------------------
await testAsync('备货翻页节流等待中被停止：返回 user 停线，且不再发搜索', async () => {
  let searches = 0;
  let stopped = false;
  const client = {
    async searchItems() { searches += 1; return { ok: true, value: { result: 1, data: { itemList: [] } } }; },
  };
  const cursor = emptyStockCursor({ need: 5, keyword: '关键词', pageIntervalMs: 2000, maxPages: 5 });
  cursor.pageNo = 1;        // 第 N 页（不是第一步）
  cursor.pcursor = 20;
  cursor.pageItems = [];
  cursor.pageExhausted = false;
  const out = await runStockStep({
    client, cursor, rows: [],
    deps: { applyShelf: async () => ({ writeCalls: 1, state: 'success' }) },
    sleep: async () => { stopped = true; },
    isStopped: () => stopped,
  });
  equal(out.action, 'done');
  equal(out.stop, true);
  equal(out.stopReason, 'user');
  equal(out.cursor.stopText, '收到停止信号');
  equal(searches, 0, '节流等待中被停止，不该再发搜索请求');
  equal(out.writeCalls, 0);
});

summary();
