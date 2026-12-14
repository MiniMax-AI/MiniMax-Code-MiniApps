// 领域层 C1–C7：搜索 → 本地筛选 → 入库（幂等） → 链接导入 → 固定区 → 本地库管理 → 重试授权。
import path from 'node:path';
import { LiveAssistantDomain } from '../miniapp/node/lib/domain.mjs';
import { Authorizer } from '../miniapp/node/lib/auth.mjs';
import { dirs } from '../miniapp/node/lib/paths.mjs';
import { ok, fail, AppError } from '../miniapp/node/lib/result.mjs';
import { FIXED_MAX } from '../miniapp/node/lib/catalog-store.mjs';
import { filterItems, sortItems } from '../miniapp/node/lib/catalog.mjs';
import { testAsync, assert, equal, tempDir, summary } from './_harness.mjs';

const t = tempDir('ks-catalog-domain-');
const ACC = '账号_10010001';

const loginCookies = () => ([
  { name: 'userId', value: '10010001', domain: '.kwaixiaodian.com' },
  { name: 'passToken', value: 'pt', domain: '.kwaixiaodian.com' },
  { name: 'sid', value: 's', domain: '.kwaixiaodian.com' },
]);

const fakeLauncher = (cookies = loginCookies()) => () => ({
  async launch() { return { async cookies() { return cookies; }, async close() {} }; },
});

const rawItem = (id, over = {}) => ({
  relItemId: id, itemTitle: '商品' + id, zkFinalPrice: '10', commissionRate: '20',
  soldCountThirtyDays: '9', ...over,
});

// 替身客户端：关键词按页返回；纯数字关键词按"按 ID 验证"返回单条或空。
const makeSearchClient = ({ byId = {}, pageSize = 20, page2 = 2 } = {}) => {
  const calls = [];
  const client = {
    calls,
    async sysInfo() { return ok({ result: 1, data: { sellerName: '测试小店' } }); },
    async searchItems(payload) {
      calls.push(payload);
      const kw = String(payload.keyWord || '');
      if (/^\d+$/.test(kw)) {
        const it = byId[kw];
        return ok(it ? { result: 1, data: { itemList: [it] } } : { result: 1, data: { itemList: [] } });
      }
      if (Number(payload.pcursor) === 0) {
        const items = Array.from({ length: pageSize }, (_, i) => rawItem('a' + i));
        return ok({ result: 1, data: { itemList: items } });
      }
      const items = Array.from({ length: page2 }, (_, i) => rawItem('b' + i));
      return ok({ result: 1, data: { itemList: items } });
    },
  };
  return { client, calls };
};

const makeDomain = async (dir, { search = {}, throttle = 0 } = {}) => {
  const { client } = makeSearchClient(search);
  const authorizer = new Authorizer({
    dataDir: dirs(dir).authProfiles,
    launcherFactory: fakeLauncher(),
    timeoutMs: 5000,
    pollMs: 10,
  });
  const d = new LiveAssistantDomain({
    dataDir: dir,
    authorizer,
    clientFactory: () => client,
    checkTimeoutMs: 3000,
    importThrottleMs: throttle,
    importSleep: async () => {},
  });
  await d.init();
  return d;
};

const boot = async (name, opts) => {
  const dir = path.join(t.dir, name);
  const d = await makeDomain(dir, opts);
  const r = await d.authorize({});
  assert(r.ok, '授权失败：' + JSON.stringify(r));
  return { d, dir };
};

await testAsync('C1：关键词搜索取两页，返回总数与"还有更多"判定', async () => {
  const { d } = await boot('search');
  const r = await d.searchCatalog({ accountId: ACC, keyword: '杯', category: '零食饮料', sort: '销量' });
  assert(r.ok, JSON.stringify(r));
  equal(r.value.items.length, 22);
  equal(r.value.fetchedPages, 2);
  equal(r.value.hasMore, false);
  equal(r.value.total, 22);
  // 每个结果都带"是否已在库"，界面不用自己拼
  equal(r.value.items[0].inLibrary, false);
  await d.dispose();
});

await testAsync('C1：关键词为空 / 账号不存在 / 没有登录态时给出可读拒绝', async () => {
  const { d, dir } = await boot('search-guard');
  const empty = await d.searchCatalog({ accountId: ACC, keyword: '  ' });
  equal(empty.error.code, 'BAD_REQUEST');
  const missing = await d.searchCatalog({ accountId: '账号_99999999', keyword: '杯' });
  equal(missing.error.code, 'ACCOUNT_NOT_FOUND');

  const d2 = await makeDomain(path.join(t.dir, 'search-nocookie'));
  await d2.init();
  const noCookie = await d2.searchCatalog({ accountId: ACC, keyword: '杯' });
  equal(noCookie.error.code, 'ACCOUNT_NOT_FOUND');
  await d2.dispose();
  await d.dispose();
  assert(dir, 'dir');
});

await testAsync('C2：本地筛选只做本地计算，不请求平台', async () => {
  const { d, dir } = await boot('refine');
  await d.searchCatalog({ accountId: ACC, keyword: '杯' });
  const before = d.searchStates.get(ACC).items.length;
  const r = await d.refineCatalog({ accountId: ACC, filters: { soldMin: 1, priceMax: 10 }, sortBy: 'price-asc' });
  assert(r.ok, JSON.stringify(r));
  equal(r.value.shown, before);
  equal(r.value.total, before);
  equal(r.value.sortBy, 'price-asc');
  await d.dispose();
  assert(dir, 'dir');
});

await testAsync('C2：还没有搜索结果时本地筛选给出明确提示', async () => {
  const { d } = await boot('refine-empty');
  const r = await d.refineCatalog({ accountId: ACC, filters: {} });
  equal(r.error.code, 'EMPTY_SEARCH');
  await d.dispose();
});

await testAsync('C3：选中入库成功，重复入库不产生重复行', async () => {
  const { d } = await boot('add-local');
  await d.searchCatalog({ accountId: ACC, keyword: '杯' });
  const ids = ['a0', 'a1'];
  const first = await d.addToLocal({ accountId: ACC, ids });
  assert(first.ok, JSON.stringify(first));
  equal(first.value.added, 2);
  equal(first.value.catalog.counts.local, 2);

  const again = await d.addToLocal({ accountId: ACC, ids });
  equal(again.value.added, 0);
  equal(again.value.skipped.length, 2);
  equal(again.value.catalog.counts.local, 2, '重复入库产生了重复行');
  await d.dispose();
});

await testAsync('C3：不在本次搜索结果里的 id 有可读原因', async () => {
  const { d } = await boot('add-missing');
  await d.searchCatalog({ accountId: ACC, keyword: '杯' });
  const r = await d.addToLocal({ accountId: ACC, ids: ['a0', '不存在'] });
  equal(r.value.added, 1);
  equal(r.value.missing, ['不存在']);
  assert(r.value.failures[0].reason.includes('不在本次搜索结果'), r.value.failures[0].reason);
  await d.dispose();
});

await testAsync('C3：没勾选任何商品时拒绝', async () => {
  const { d } = await boot('add-none');
  const r = await d.addToLocal({ accountId: ACC, ids: [] });
  equal(r.error.code, 'BAD_REQUEST');
  await d.dispose();
});

await testAsync('C4：链接/ID 导入逐条验证，月销 0 与无效各自有原因', async () => {
  const { d } = await boot('import', {
    search: { byId: { 1000001: rawItem(1000001), 1000002: rawItem(1000002, { soldCountThirtyDays: '0' }) } },
  });
  const text = 'https://example.invalid/goods/1000001 1000002,1000009';
  const r = await d.importIds({ accountId: ACC, text, target: 'local' });
  assert(r.ok, JSON.stringify(r));
  equal(r.value.success, ['1000001']);
  equal(r.value.zeroSales, ['1000002']);
  equal(r.value.invalid, ['1000009']);
  equal(r.value.catalog.counts.local, 1);
  const reasons = r.value.failures.map((f) => f.id + ':' + f.reason);
  assert(reasons.some((x) => x.startsWith('1000002:') && x.includes('月销量')), reasons.join('|'));
  assert(reasons.some((x) => x.startsWith('1000009:') && x.includes('未找到')), reasons.join('|'));
  await d.dispose();
});

await testAsync('C4：再次导入同一批 → 全部按已存在跳过（幂等）', async () => {
  const { d } = await boot('import-again', { search: { byId: { 1000001: rawItem(1000001) } } });
  await d.importIds({ accountId: ACC, text: '1000001', target: 'local' });
  const again = await d.importIds({ accountId: ACC, text: '1000001', target: 'local' });
  equal(again.value.success.length, 0);
  equal(again.value.skipped, ['1000001']);
  equal(again.value.catalog.counts.local, 1);
  await d.dispose();
});

await testAsync('C4：识别不出 ID / 超过 300 条时拒绝并说明', async () => {
  const { d } = await boot('import-guard');
  const none = await d.importIds({ accountId: ACC, text: '没有数字', target: 'local' });
  equal(none.error.code, 'BAD_REQUEST');
  assert(none.error.message.includes('6 位以上数字'), none.error.message);

  const many = Array.from({ length: 301 }, (_, i) => String(1000000 + i)).join('\n');
  const tooMany = await d.importIds({ accountId: ACC, text: many, target: 'local' });
  equal(tooMany.error.code, 'BAD_REQUEST');
  assert(tooMany.error.message.includes('300'), tooMany.error.message);
  await d.dispose();
});

await testAsync('C5：批量导入固定区', async () => {
  const { d } = await boot('fixed-import', { search: { byId: { 2000001: rawItem(2000001) } } });
  const r = await d.importIds({ accountId: ACC, text: '2000001', target: 'fixed' });
  assert(r.ok, JSON.stringify(r));
  equal(r.value.success, ['2000001']);
  equal(r.value.catalog.counts.fixed, 1);
  await d.dispose();
});

await testAsync('C5：固定区上限 150 生效，超出时明确提示', async () => {
  // 满额判定发生在"按 ID 验证通过之后"（与生产一致：先确认真有这件货，再判容量），
  // 所以这里的 ID 必须是平台能验证到的商品。
  const { d } = await boot('fixed-full', { search: { byId: { 999999: rawItem(999999) } } });
  // 直接填满存储层（通过领域层的存储引用，避免造 150 个替身响应）
  for (let i = 0; i < FIXED_MAX; i += 1) {
    await d.catalog.addFixed(ACC, { relItemId: String(3000000 + i), title: 't' });
  }
  const r = await d.addFixedOne({ accountId: ACC, relItemId: '999999' });
  assert(!r.ok, '已满时应拒绝');
  equal(r.error.code, 'FIXED_FULL');
  assert(r.error.message.includes(String(FIXED_MAX)), r.error.message);
  await d.dispose();
});

await testAsync('C5：单条添加固定商品 → 重复添加幂等', async () => {
  const { d } = await boot('fixed-one', { search: { byId: { 2000002: rawItem(2000002, { itemTitle: '固定品' }) } } });
  const first = await d.addFixedOne({ accountId: ACC, relItemId: '2000002' });
  assert(first.ok, JSON.stringify(first));
  equal(first.value.added, true);
  const again = await d.addFixedOne({ accountId: ACC, relItemId: '2000002' });
  assert(again.ok, JSON.stringify(again));
  equal(again.value.added, false);
  equal(again.value.exists, true);
  equal(again.value.catalog.counts.fixed, 1);
  await d.dispose();
});

await testAsync('C5：单条添加的三种拒绝都可读（非数字 / 找不到 / 月销 0）', async () => {
  const { d } = await boot('fixed-reject', {
    search: { byId: { 2000003: rawItem(2000003, { soldCountThirtyDays: '0' }) } },
  });
  equal((await d.addFixedOne({ accountId: ACC, relItemId: 'abc' })).error.code, 'BAD_REQUEST');
  equal((await d.addFixedOne({ accountId: ACC, relItemId: '2000009' })).error.code, 'ITEM_NOT_FOUND');
  const zero = await d.addFixedOne({ accountId: ACC, relItemId: '2000003' });
  equal(zero.error.code, 'SOLD_BELOW_MIN');
  assert(zero.error.message.includes('月销量'), zero.error.message);
  await d.dispose();
});

await testAsync('C6：本地库视图含三档计数与上限', async () => {
  const { d } = await boot('list');
  await d.searchCatalog({ accountId: ACC, keyword: '杯' });
  await d.addToLocal({ accountId: ACC, ids: ['a0', 'a1', 'a2'] });
  await d.markAuthBlocked({ accountId: ACC, ids: ['a1'] });
  const r = await d.listCatalog({ accountId: ACC });
  assert(r.ok, JSON.stringify(r));
  equal(r.value.counts.local, 3);
  equal(r.value.counts.authBlocked, 1);
  equal(r.value.limits.fixedMax, FIXED_MAX);
  equal(r.value.minSold, 1);
  assert(r.value.search.items.length > 0, '视图里应带最近一次搜索结果');
  await d.dispose();
});

await testAsync('C6：单条/批量删除', async () => {
  const { d } = await boot('delete');
  await d.searchCatalog({ accountId: ACC, keyword: '杯' });
  await d.addToLocal({ accountId: ACC, ids: ['a0', 'a1', 'a2'] });
  equal((await d.deleteLocal({ accountId: ACC, ids: ['a0'] })).value.removed, 1);
  equal((await d.deleteLocal({ accountId: ACC, ids: ['a1', 'a2'] })).value.removed, 2);
  equal((await d.listCatalog({ accountId: ACC })).value.counts.local, 0);
  equal((await d.deleteLocal({ accountId: ACC, ids: [] })).error.code, 'BAD_REQUEST');
  await d.dispose();
});

await testAsync('C6：清空必须二次确认，确认后才执行', async () => {
  const { d } = await boot('clear');
  await d.searchCatalog({ accountId: ACC, keyword: '杯' });
  await d.addToLocal({ accountId: ACC, ids: ['a0', 'a1'] });
  const refused = await d.clearLocal({ accountId: ACC });
  equal(refused.error.code, 'CONFIRM_REQUIRED');
  assert(refused.error.message.includes('不可撤销'), refused.error.message);
  equal((await d.listCatalog({ accountId: ACC })).value.counts.local, 2, '未确认就清空了');

  const done = await d.clearLocal({ accountId: ACC, confirm: true });
  assert(done.ok, JSON.stringify(done));
  equal(done.value.removed, 2);
  equal((await d.listCatalog({ accountId: ACC })).value.counts.local, 0);
  await d.dispose();
});

await testAsync('C6：清空后重置本次搜索游标（重新搜不会被旧进度带着走）', async () => {
  const { d } = await boot('clear-cursor');
  await d.searchCatalog({ accountId: ACC, keyword: '杯' });
  await d.addToLocal({ accountId: ACC, ids: ['a0'] });
  equal(d.searchStates.get(ACC).hasMore, false);
  await d.clearLocal({ accountId: ACC, confirm: true });
  equal(d.searchStates.get(ACC).nextCursor, 0);
  await d.dispose();
});

await testAsync('C7：重试授权只放回队列，文案明说没有上架', async () => {
  const { d } = await boot('retry-auth');
  await d.searchCatalog({ accountId: ACC, keyword: '杯' });
  await d.addToLocal({ accountId: ACC, ids: ['a0'] });
  await d.markAuthBlocked({ accountId: ACC, ids: ['a0'] });
  const r = await d.retryAuth({ accountId: ACC, ids: ['a0'] });
  assert(r.ok, JSON.stringify(r));
  equal(r.value.updated, 1);
  assert(r.value.message.includes('放回待上架队列'), r.value.message);
  assert(r.value.message.includes('并没有上架'), r.value.message);
  assert(!r.value.message.includes('已上架'), '文案美化了：' + r.value.message);
  equal(r.value.catalog.counts.authBlocked, 0);
  await d.dispose();
});

await testAsync('C7：没有可重试商品时如实说"没有"，不报成功数', async () => {
  const { d } = await boot('retry-empty');
  const r = await d.retryAuth({ accountId: ACC, ids: ['不存在'] });
  equal(r.value.updated, 0);
  assert(r.value.message.includes('没有可放回队列'), r.value.message);
  equal((await d.retryAuth({ accountId: ACC, ids: [] })).error.code, 'BAD_REQUEST');
  await d.dispose();
});

await testAsync('C7：标记待手动授权的文案指向"先去快手手动上架"', async () => {
  const { d } = await boot('mark-auth');
  await d.searchCatalog({ accountId: ACC, keyword: '杯' });
  await d.addToLocal({ accountId: ACC, ids: ['a0'] });
  const r = await d.markAuthBlocked({ accountId: ACC, ids: ['a0'] });
  assert(r.ok, JSON.stringify(r));
  assert(r.value.message.includes('手动上架'), r.value.message);
  equal(r.value.catalog.counts.authBlocked, 1);
  await d.dispose();
});

await testAsync('本地库重启后仍在（落盘而非内存）', async () => {
  const { d, dir } = await boot('persist');
  await d.searchCatalog({ accountId: ACC, keyword: '杯' });
  await d.addToLocal({ accountId: ACC, ids: ['a0', 'a1'] });
  await d.dispose();

  const d2 = await makeDomain(dir);
  await d2.init();
  const view = await d2.listCatalog({ accountId: ACC });
  equal(view.value.counts.local, 2);
  await d2.dispose();
});

await testAsync('P3-4 换关键词带旧 pcursor：游标归零、不拼接上次关键词结果', async () => {
  const dir = path.join(t.dir, 'search-pcursor-query');
  // 按关键词返回不同 ID 前缀：旧词「杯」=a*，新词「碗」=c*，拼接与否一眼可辨。
  const calls = [];
  const client = {
    async sysInfo() { return ok({ result: 1, data: { sellerName: '测试小店' } }); },
    async searchItems(payload) {
      calls.push(payload);
      const prefix = String(payload.keyWord || '').includes('杯') ? 'a' : 'c';
      const items = Array.from({ length: 5 }, (_, i) => rawItem(prefix + i));
      return ok({ result: 1, data: { itemList: items } });
    },
  };
  const authorizer = new Authorizer({
    dataDir: dirs(dir).authProfiles, launcherFactory: fakeLauncher(), timeoutMs: 5000, pollMs: 10,
  });
  const d = new LiveAssistantDomain({
    dataDir: dir, authorizer, clientFactory: () => client, checkTimeoutMs: 3000, importSleep: async () => {},
  });
  await d.init();
  await d.authorize({});
  const r1 = await d.searchCatalog({ accountId: ACC, keyword: '杯' });
  assert(r1.ok, JSON.stringify(r1));
  assert(r1.value.items.every((it) => it.relItemId.startsWith('a')), '第一搜全是 a*');
  const callsBefore = calls.length;
  const r2 = await d.searchCatalog({ accountId: ACC, keyword: '碗', pcursor: 5 });
  assert(r2.ok, JSON.stringify(r2));
  equal(Number(calls[callsBefore].pcursor), 0, '换关键词后发给平台的 pcursor 必须归零');
  assert(r2.value.items.every((it) => it.relItemId.startsWith('c')), '换词后不能混入上次关键词的 a* 结果：' + JSON.stringify(r2.value.items.map((it) => it.relItemId)));
  await d.dispose();
});

await testAsync('P2-8 月销「1.2万」参与本地筛选与排序，未知仍按未知', async () => {
  const items = [
    { relItemId: '1', soldCount: '1.2万' },
    { relItemId: '2', soldCount: '9000' },
    { relItemId: '3', soldCount: '-' },
  ];
  equal(filterItems(items, { soldMin: 10000 }).map((x) => x.relItemId), ['1'], '万级销量必须能过区间');
  equal(sortItems(items, 'sold-desc').map((x) => x.relItemId), ['1', '2', '3'], '未知排最后');
});

summary();
t.cleanup();
