// HTTP 边界与 C1–C7 的端到端流程：搜索 → 入库 → 导入 → 固定区 → 本地库 → 重试授权。
import { request as httpRequest } from 'node:http';
import path from 'node:path';
import { start } from '../miniapp/node/server.mjs';
import { ok } from '../miniapp/node/lib/result.mjs';
import { FIXED_MAX } from '../miniapp/node/lib/catalog-store.mjs';
import { testAsync, assert, equal, tempDir, summary } from './_harness.mjs';

const t = tempDir('ks-catalog-routes-');

const loginCookies = () => ([
  { name: 'userId', value: '10010001', domain: '.kwaixiaodian.com' },
  { name: 'passToken', value: 'pt', domain: '.kwaixiaodian.com' },
  { name: 'sid', value: 's', domain: '.kwaixiaodian.com' },
]);

const fakeLauncherFactory = () => ({
  async launch() { return { async cookies() { return loginCookies(); }, async close() {} }; },
});

const rawItem = (id, over = {}) => ({
  relItemId: id, itemTitle: '商品' + id, zkFinalPrice: '10', commissionRate: '20',
  soldCountThirtyDays: '9', ...over,
});

const fakeClientFactory = () => ({
  async sysInfo() { return ok({ result: 1, data: { sellerName: '测试小店' } }); },
  async searchItems(payload) {
    const kw = String(payload.keyWord || '');
    if (/^\d+$/.test(kw)) {
      if (kw === '1000002') return ok({ result: 1, data: { itemList: [rawItem(kw, { soldCountThirtyDays: '0' })] } });
      if (kw === '1000001' || kw === '10000') return ok({ result: 1, data: { itemList: [rawItem(kw)] } });
      return ok({ result: 1, data: { itemList: [] } });
    }
    if (Number(payload.pcursor) === 0) {
      return ok({ result: 1, data: { itemList: Array.from({ length: 20 }, (_, i) => rawItem('a' + i)) } });
    }
    return ok({ result: 1, data: { itemList: [rawItem('b0')] } });
  },
});

const logger = { info() {}, warn() {}, error() {} };

const call = ({ port, method = 'GET', path: p = '/', headers = {}, body = null }) => new Promise((resolve, reject) => {
  const req = httpRequest({ host: '127.0.0.1', port, method, path: p, headers }, (res) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try { json = JSON.parse(raw); } catch { json = null; }
      resolve({ status: res.statusCode, headers: res.headers, raw, json });
    });
  });
  req.on('error', reject);
  if (body) req.write(body);
  req.end();
});

const postJson = (port, p, data = {}) => call({
  port, method: 'POST', path: p,
  headers: { 'content-type': 'application/json; charset=utf-8', 'x-miniapp-request': '1' },
  body: JSON.stringify(data),
});

const { dispose, port, domain } = await start({
  listen: { port: 0, host: '127.0.0.1' },
  dataDir: t.dir,
  pluginRoot: path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..'),
  logger,
  launcherFactory: fakeLauncherFactory,
  clientFactory: fakeClientFactory,
  checkTimeoutMs: 3000,
});

const auth = await postJson(port, '/api/authorize', {});
equal(auth.status, 200, auth.raw);
const ACC = auth.json.data.accountId;

await testAsync('GET /api/catalog：返回空库与上限口径', async () => {
  const r = await call({ port, path: '/api/catalog?account=' + encodeURIComponent(ACC) });
  equal(r.status, 200);
  equal(r.json.data.counts.local, 0);
  equal(r.json.data.limits.fixedMax, FIXED_MAX);
  equal(r.json.data.minSold, 1);
});

await testAsync('GET /api/catalog：账号不存在 404', async () => {
  const r = await call({ port, path: '/api/catalog?account=' + encodeURIComponent('账号_99999999') });
  equal(r.status, 404);
  equal(r.json.code, 'ACCOUNT_NOT_FOUND');
});

await testAsync('POST /api/catalog/search：两页结果 + 分页状态', async () => {
  const r = await postJson(port, '/api/catalog/search', { accountId: ACC, keyword: '杯', category: '零食饮料', sort: '销量' });
  equal(r.status, 200, r.raw);
  equal(r.json.data.items.length, 21);
  equal(r.json.data.fetchedPages, 2);
  assert('hasMore' in r.json.data, '缺少分页状态');
});

await testAsync('POST /api/catalog/search：关键词为空 400', async () => {
  const r = await postJson(port, '/api/catalog/search', { accountId: ACC, keyword: '' });
  equal(r.status, 400);
  equal(r.json.code, 'BAD_REQUEST');
});

await testAsync('POST /api/catalog/refine：本地筛选与排序', async () => {
  const r = await postJson(port, '/api/catalog/refine', {
    accountId: ACC, filters: { soldMin: 1, priceMax: 10 }, sortBy: 'price-desc',
  });
  equal(r.status, 200, r.raw);
  equal(r.json.data.sortBy, 'price-desc');
  assert(r.json.data.shown > 0, '筛选后应为非空');
});

await testAsync('POST /api/catalog/add-local：入库与幂等', async () => {
  const first = await postJson(port, '/api/catalog/add-local', { accountId: ACC, ids: ['a0', 'a1'] });
  equal(first.status, 200, first.raw);
  equal(first.json.data.added, 2);
  equal(first.json.data.catalog.counts.local, 2);

  const again = await postJson(port, '/api/catalog/add-local', { accountId: ACC, ids: ['a0', 'a1'] });
  equal(again.json.data.added, 0);
  equal(again.json.data.skipped.length, 2);
  equal(again.json.data.catalog.counts.local, 2, '重复入库产生了重复行');
});

await testAsync('POST /api/catalog/import：逐条验证 + 可读失败原因', async () => {
  const r = await postJson(port, '/api/catalog/import', {
    accountId: ACC, target: 'local', text: '1000001 1000002 1000009',
  });
  equal(r.status, 200, r.raw);
  equal(r.json.data.success, ['1000001']);
  equal(r.json.data.zeroSales, ['1000002']);
  equal(r.json.data.invalid, ['1000009']);
  assert(r.json.data.failures.length === 2, '失败项应有可读原因');
});

await testAsync('POST /api/catalog/import：文本里没有 ID 时 400', async () => {
  const r = await postJson(port, '/api/catalog/import', { accountId: ACC, text: '没有数字', target: 'local' });
  equal(r.status, 400);
  assert(r.json.error.includes('6 位以上数字'), r.json.error);
});

await testAsync('POST /api/catalog/fixed/add + delete：固定区单条增删', async () => {
  const add = await postJson(port, '/api/catalog/fixed/add', { accountId: ACC, relItemId: '10000' });
  equal(add.status, 200, add.raw);
  equal(add.json.data.added, true);
  equal(add.json.data.catalog.counts.fixed, 1);

  const dup = await postJson(port, '/api/catalog/fixed/add', { accountId: ACC, relItemId: '10000' });
  equal(dup.json.data.exists, true);
  equal(dup.json.data.catalog.counts.fixed, 1);

  const del = await postJson(port, '/api/catalog/fixed/delete', { accountId: ACC, ids: ['10000'] });
  equal(del.json.data.removed, 1);
});

await testAsync('POST /api/catalog/local/delete：未勾选 400，勾选后删除', async () => {
  const none = await postJson(port, '/api/catalog/local/delete', { accountId: ACC, ids: [] });
  equal(none.status, 400);
  const r = await postJson(port, '/api/catalog/local/delete', { accountId: ACC, ids: ['a0'] });
  equal(r.json.data.removed, 1);
});

await testAsync('POST /api/catalog/local/clear：未确认 409，确认后清空', async () => {
  const refused = await postJson(port, '/api/catalog/local/clear', { accountId: ACC });
  equal(refused.status, 409);
  equal(refused.json.code, 'CONFIRM_REQUIRED');
  const before = await call({ port, path: '/api/catalog?account=' + encodeURIComponent(ACC) });
  assert(before.json.data.counts.local > 0, '未确认就清空了');

  const done = await postJson(port, '/api/catalog/local/clear', { accountId: ACC, confirm: true });
  equal(done.status, 200, done.raw);
  equal(done.json.data.catalog.counts.local, 0);
});

await testAsync('POST /api/catalog/mark-auth → retry-auth：文案如实（未上架）', async () => {
  await postJson(port, '/api/catalog/add-local', { accountId: ACC, ids: ['a2'] });
  const marked = await postJson(port, '/api/catalog/mark-auth', { accountId: ACC, ids: ['a2'] });
  equal(marked.json.data.catalog.counts.authBlocked, 1);

  const retried = await postJson(port, '/api/catalog/retry-auth', { accountId: ACC, ids: ['a2'] });
  equal(retried.status, 200, retried.raw);
  equal(retried.json.data.updated, 1);
  assert(retried.json.data.message.includes('并没有上架'), retried.json.data.message);
  assert(!retried.json.data.message.includes('已上架'), retried.json.data.message);
  equal(retried.json.data.catalog.counts.authBlocked, 0);
});

await testAsync('选品写接口仍受本机请求头保护', async () => {
  const r = await call({
    port, method: 'POST', path: '/api/catalog/local/clear',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ accountId: ACC, confirm: true }),
  });
  equal(r.status, 403);
  equal(r.json.code, 'missing_request_header');
});

await testAsync('页面仍可访问（选品区不破坏静态资源）', async () => {
  const page = await call({ port, path: '/dashboard' });
  equal(page.status, 200);
  assert(page.raw.includes('快手直播助手'), '页面内容不对');
});

await testAsync('dispose 后端口关闭', async () => {
  await dispose();
  let failed = false;
  try { await call({ port, path: '/api/health' }); } catch { failed = true; }
  equal(failed, true, '端口仍在监听');
});

summary();
t.cleanup();
