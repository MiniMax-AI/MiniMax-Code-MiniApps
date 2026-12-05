// 选品编排：翻页边界与结束判定、逐条验证导入的四类分支、停止语义、节流可注入。
import { paginateSearch, importByVerification, verifyOneById } from '../miniapp/node/lib/catalog-service.mjs';
import { ok, fail, AppError } from '../miniapp/node/lib/result.mjs';
import { PAGE_SIZE } from '../miniapp/node/lib/catalog.mjs';
import { testAsync, assert, equal, summary } from './_harness.mjs';

const rawItem = (id, over = {}) => ({
  relItemId: id,
  itemTitle: '商品' + id,
  zkFinalPrice: '10',
  commissionRate: '20',
  soldCountThirtyDays: '9',
  ...over,
});

const page = (ids, over = {}) => ({ result: 1, data: { itemList: ids.map((id) => rawItem(id, over)) } });

/** 记录每次请求的替身客户端；handler 决定返回什么。 */
const fakeClient = (handler) => {
  const calls = [];
  return {
    calls,
    async searchItems(payload) {
      calls.push(payload);
      return handler(payload, calls.length);
    },
  };
};

await testAsync('翻页：满页继续，不满页即到底', async () => {
  const client = fakeClient((p) => (p.pcursor === 0
    ? ok(page(Array.from({ length: PAGE_SIZE }, (_, i) => 'a' + i)))
    : ok(page(['b1', 'b2', 'b3']))));
  const r = await paginateSearch({ client, keyword: '杯' });
  assert(r.ok, JSON.stringify(r));
  equal(r.value.items.length, PAGE_SIZE + 3);
  equal(r.value.fetchedPages, 2);
  equal(r.value.hasMore, false);
  equal(client.calls[0].keyWord, '杯');
  equal(client.calls[1].pcursor, PAGE_SIZE);
});

await testAsync('翻页：撞上翻页上限且末页满页 → 仍有更多（截断可续抓）', async () => {
  const client = fakeClient(() => ok(page(Array.from({ length: PAGE_SIZE }, (_, i) => 'x' + i))));
  const r = await paginateSearch({ client, keyword: '杯', maxPages: 2 });
  equal(r.value.fetchedPages, 2);
  equal(r.value.hasMore, true);
  equal(client.calls.length, 2);
});

await testAsync('翻页：maxPages=1 且满页 → 仍有更多（截断可续抓）', async () => {
  const client = fakeClient(() => ok(page(Array.from({ length: PAGE_SIZE }, (_, i) => 'y' + i))));
  const r = await paginateSearch({ client, keyword: '杯', maxPages: 1 });
  equal(r.value.hasMore, true);
});

await testAsync('翻页：空页按平台"真无结果"分类，不伪装成成功搜到货', async () => {
  const client = fakeClient(() => ok({ result: 1, data: { itemList: [] } }));
  const r = await paginateSearch({ client, keyword: '杯' });
  equal(r.value.items, []);
  equal(r.value.emptyKind, 'empty');
  equal(r.value.hasMore, false);
});

await testAsync('翻页：业务错误页不产生商品，并留下错误分类', async () => {
  const client = fakeClient(() => ok({ result: 109, errorMsg: '当前登录失效', data: { list: [rawItem('z')] } }));
  const r = await paginateSearch({ client, keyword: '杯' });
  equal(r.value.items, []);
  equal(r.value.emptyKind, 'biz_error');
  assert(r.value.emptyNote.includes('biz_error'), r.value.emptyNote);
});

await testAsync('翻页：单页请求失败时把失败原样上报，不吞成空结果', async () => {
  const client = fakeClient(() => fail(new AppError('HTTP_ERROR', '平台服务异常（HTTP 502）')));
  const r = await paginateSearch({ client, keyword: '杯' });
  assert(!r.ok, '应失败');
  equal(r.error.code, 'HTTP_ERROR');
});

await testAsync('翻页：开始前被停止 → 返回 null（不发任何结果）', async () => {
  const client = fakeClient(() => ok(page(['1'])));
  const r = await paginateSearch({ client, keyword: '杯', isStopped: () => true });
  equal(r, null);
  equal(client.calls.length, 0);
});

await testAsync('翻页：区间透传给平台（未设置的字段不写）', async () => {
  const client = fakeClient(() => ok(page(['1'])));
  await paginateSearch({ client, keyword: '杯', priceMin: 10, soldMin: 3 });
  equal(client.calls[0].priceStart, '10');
  equal(client.calls[0].soldCountStart, '3');
  assert(!('priceEnd' in client.calls[0]), '未设置的上限被写了出去');
});

await testAsync('本地兜底过滤：平台返回零销量商品时按门槛筛掉', async () => {
  const client = fakeClient(() => ok(page(['1', '2'], { soldCountThirtyDays: '0' })));
  const r = await paginateSearch({ client, keyword: '杯', soldMin: 1 });
  equal(r.value.items.length, 0);
  equal(r.value.rawCount, 2, '原始条数要保留，便于判断"是过滤掉的"还是"平台没给"');
});

// ---------------------------------------------------------------------------
// 逐条验证导入
// ---------------------------------------------------------------------------

const importFake = ({ byId = {}, failIds = [] } = {}) => fakeClient((p) => {
  if (failIds.includes(p.keyWord)) return fail(new AppError('TIMEOUT', '请求超时（20 秒未响应）'));
  const it = byId[p.keyWord];
  return ok(it ? page([p.keyWord], it) : page([]));
});

const importBase = {
  throttleMs: 0, sleep: async () => {}, onProgress: () => {},
  addLocal: async () => ({ added: true, reason: 'ok' }),
  addFixed: async () => ({ added: true, reason: 'ok' }),
};

await testAsync('导入：已验证商品落库成功', async () => {
  const client = importFake({ byId: { 111111: {} } });
  const r = await importByVerification({ client, ids: ['111111'], ...importBase });
  assert(r.ok, JSON.stringify(r));
  equal(r.value.success, ['111111']);
  equal(r.value.total, 1);
});

await testAsync('导入：已在库的直接跳过，不重复请求平台', async () => {
  const client = importFake({ byId: { 111111: {} } });
  const r = await importByVerification({
    client, ids: ['111111'], existingIds: new Set(['111111']), ...importBase,
  });
  equal(r.value.skipped, ['111111']);
  equal(client.calls.length, 0, '已存在的商品不该再打平台');
});

await testAsync('导入：月销量为 0 的跳过，并给出可读原因', async () => {
  const client = importFake({ byId: { 222222: { soldCountThirtyDays: '0' } } });
  const r = await importByVerification({ client, ids: ['222222'], ...importBase });
  equal(r.value.zeroSales, ['222222']);
  equal(r.value.success, []);
  assert(r.value.failures[0].reason.includes('月销量'), r.value.failures[0].reason);
});

await testAsync('导入：平台没给月销字段（normalizeItem 落成空串）时放行', async () => {
  const client = importFake({ byId: { 444444: { soldCountThirtyDays: undefined } } });
  const r = await importByVerification({ client, ids: ['444444'], ...importBase });
  equal(r.value.success, ['444444']);
  assert(!r.value.zeroSales || r.value.zeroSales.length === 0, '不该进 zeroSales');
});

await testAsync('导入：显式 0 与 "-" 仍被拦下', async () => {
  const c0 = importFake({ byId: { 555555: { soldCountThirtyDays: '0' } } });
  const r0 = await importByVerification({ client: c0, ids: ['555555'], ...importBase });
  equal(r0.value.zeroSales, ['555555']);
  const cd = importFake({ byId: { 666666: { soldCountThirtyDays: '-' } } });
  const rd = await importByVerification({ client: cd, ids: ['666666'], ...importBase });
  equal(rd.value.zeroSales, ['666666']);
});

await testAsync('导入：平台没匹配到该 ID → 无效 + 可读原因', async () => {
  const client = importFake({ byId: {} });
  const r = await importByVerification({ client, ids: ['333333'], ...importBase });
  equal(r.value.invalid, ['333333']);
  assert(r.value.failures[0].reason.includes('未找到'), r.value.failures[0].reason);
});

await testAsync('导入：匹配到的不是同一个 ID（平台返回别的货）也算无效', async () => {
  const client = fakeClient(() => ok(page(['999999'])));
  const r = await importByVerification({ client, ids: ['333333'], ...importBase });
  equal(r.value.invalid, ['333333']);
});

await testAsync('导入：单条请求失败不击穿整批，后续继续验证', async () => {
  const client = fakeClient((p) => {
    if (p.keyWord === '1') return fail(new AppError('TIMEOUT', '请求超时'));
    return ok(page(['2']));
  });
  const r = await importByVerification({ client, ids: ['1', '2'], ...importBase });
  equal(r.value.invalid, ['1']);
  equal(r.value.success, ['2']);
  assert(r.value.failures[0].reason.includes('验证请求失败'), r.value.failures[0].reason);
});

await testAsync('导入：固定区已满时进 full 桶，不算成功', async () => {
  const client = importFake({ byId: { 444444: {} } });
  const r = await importByVerification({
    client, ids: ['444444'], target: 'fixed', ...importBase,
    addFixed: async () => ({ added: false, reason: 'full' }),
  });
  equal(r.value.full, ['444444']);
  equal(r.value.success, []);
  assert(r.value.failures[0].reason.includes('固定商品区已满'), r.value.failures[0].reason);
});

await testAsync('导入：固定区已存在时归 skipped（幂等，不产生第二行）', async () => {
  const client = importFake({ byId: { 555555: {} } });
  // 已在库的 id 正常会在 existingIds 里被提前跳过；这里模拟"并发期间被另一条路径写入"
  // 的竞态：写入方返回 exists，语义上是"该商品已在固定区、未新增"，归 skipped。
  const r = await importByVerification({
    client, ids: ['555555'], target: 'fixed', ...importBase,
    addFixed: async () => ({ added: false, reason: 'exists' }),
  });
  equal(r.value.skipped, ['555555']);
  equal(r.value.success, []);
  equal(r.value.invalid, []);
});

await testAsync('导入：固定区写入 added:false 归 invalid 并给出原因', async () => {
  const client = importFake({ byId: { 777001: {} } });
  const r = await importByVerification({
    client, ids: ['777001'], target: 'fixed', ...importBase,
    addFixed: async () => ({ added: false, reason: 'invalid' }),
  });
  equal(r.value.invalid, ['777001']);
  equal(r.value.success, []);
  assert(r.value.failures[0].reason.includes('写入固定区失败'), r.value.failures[0].reason);
});

await testAsync('导入：固定区写入 ok:false 也算失败（addFixed 无 ok 字段的漏判守卫）', async () => {
  const client = importFake({ byId: { 777002: {} } });
  const r = await importByVerification({
    client, ids: ['777002'], target: 'fixed', ...importBase,
    addFixed: async () => ({ added: true, ok: false, reason: 'dropped' }),
  });
  equal(r.value.invalid, ['777002']);
  equal(r.value.success, []);
});

await testAsync('导入：本地库写入报零销量时进 zero_sales 桶', async () => {
  const client = importFake({ byId: { 666666: {} } });
  const r = await importByVerification({
    client, ids: ['666666'], ...importBase,
    addLocal: async () => ({ added: false, reason: 'zero_sales' }),
  });
  equal(r.value.zeroSales, ['666666']);
});

await testAsync('导入：停止后返回 null，且不再继续打平台', async () => {
  const client = importFake({ byId: { 1: {}, 2: {}, 3: {} } });
  let n = 0;
  const r = await importByVerification({
    client, ids: ['1', '2', '3'], ...importBase,
    isStopped: () => { n += 1; return n > 2; },
  });
  equal(r, null);
});

await testAsync('导入：节流按秒切片并可被注入的 sleep 看见', async () => {
  const client = importFake({ byId: { 1: {}, 2: {} } });
  const slept = [];
  const r = await importByVerification({
    client, ids: ['1', '2'], ...importBase,
    throttleMs: 1500, sleep: async (ms) => { slept.push(ms); },
  });
  assert(r.ok, JSON.stringify(r));
  equal(slept, [1000, 500], '按 1 秒切片等待');
});

await testAsync('导入：进度回调按条给出', async () => {
  const client = importFake({ byId: { 1: {}, 2: {} } });
  const progress = [];
  await importByVerification({
    client, ids: ['1', '2'], ...importBase, onProgress: (m) => progress.push(m),
  });
  equal(progress.length, 2);
  assert(progress[0].includes('1/2'), progress[0]);
});

await testAsync('单条验证：命中且满足月销 → 返回归一化商品', async () => {
  const client = importFake({ byId: { 777777: { itemTitle: '单条商品' } } });
  const r = await verifyOneById({ client, id: '777777' });
  assert(r.ok, JSON.stringify(r));
  equal(r.value.title, '单条商品');
});

await testAsync('单条验证：找不到给 ITEM_NOT_FOUND，月销 0 给 SOLD_BELOW_MIN', async () => {
  const missing = await verifyOneById({ client: importFake({ byId: {} }), id: '1' });
  equal(missing.error.code, 'ITEM_NOT_FOUND');
  const zero = await verifyOneById({ client: importFake({ byId: { 2: { soldCountThirtyDays: '0' } } }), id: '2' });
  equal(zero.error.code, 'SOLD_BELOW_MIN');
});

summary();
