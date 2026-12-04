// A2 导入 cookie：从粘贴/文件读到的 JSON 必须校验、落登录态、可立即用于后续操作。
// 这里走真实 HTTP 路由，避免只测一个孤立函数却漏掉路由/领域层接线。
import { request as httpRequest } from 'node:http';
import path from 'node:path';
import { start } from '../miniapp/node/server.mjs';
import { ok } from '../miniapp/node/lib/result.mjs';
import { parseCookieJson } from '../miniapp/node/lib/cookie-import.mjs';
import { testAsync, assert, equal, tempDir, summary } from './_harness.mjs';

const t = tempDir('ks-cookie-import-');
const loginCookies = (suffix = '01') => ([
  { name: 'userId', value: '200200' + suffix, domain: '.kwaixiaodian.com' },
  { name: 'passToken', value: 'pt' + suffix, domain: '.kwaixiaodian.com' },
  { name: 'sid', value: 'sid' + suffix, domain: '.kwaixiaodian.com' },
]);

const call = ({ port, method = 'GET', path: p = '/', headers = {}, body = null }) => new Promise((resolve, reject) => {
  const req = httpRequest({ host: '127.0.0.1', port, method, path: p, headers }, (res) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try { json = JSON.parse(raw); } catch { json = null; }
      resolve({ status: res.statusCode, raw, json });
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

const { dispose, port } = await start({
  listen: { port: 0, host: '127.0.0.1' },
  dataDir: t.dir,
  pluginRoot: path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..'),
  logger: { info() {}, warn() {}, error() {} },
  launcherFactory: () => ({ launch: async () => { throw new Error('本测试不应启动浏览器'); } }),
  clientFactory: () => ({ async sysInfo() { return ok({ result: 1, data: { sellerName: '测试小店' } }); } }),
  checkTimeoutMs: 3000,
});

await testAsync('合法 cookie JSON：导入后账号可用于校验，且不要求手填 domain/path', async () => {
  const r = await postJson(port, '/api/account/import-cookie', { text: JSON.stringify(loginCookies()) });
  equal(r.status, 200, r.raw);
  assert(r.json.ok, r.raw);
  equal(r.json.data.accountId, '账号_20020001');
  const state = await call({ port, path: '/api/state' });
  const acct = state.json.data.accounts.find((a) => a.id === '账号_20020001');
  assert(acct, '导入后账号没有出现在列表');
  equal(acct.status, 'online');
  assert(acct.hasCookies, '登录态未落盘');
  const checked = await postJson(port, '/api/check', { accountId: '账号_20020001' });
  equal(checked.status, 200);
  equal(checked.json.data.status, 'online');
});

await testAsync('重复导入同一账号：不产生第二条账号记录', async () => {
  await postJson(port, '/api/account/import-cookie', { text: JSON.stringify(loginCookies()) });
  const state = await call({ port, path: '/api/state' });
  equal(state.json.data.accounts.filter((a) => a.id === '账号_20020001').length, 1);
});

await testAsync('空内容：给出可执行的粘贴/扫码提示', async () => {
  const r = await postJson(port, '/api/account/import-cookie', { text: '   ' });
  equal(r.status, 400);
  equal(r.json.code, 'COOKIE_EMPTY');
  assert(r.json.error.includes('粘贴'), r.json.error);
  assert(r.json.error.includes('扫码'), r.json.error);
});

await testAsync('非法 JSON：说明要数组格式，不是只报解析错误', async () => {
  const r = await postJson(port, '/api/account/import-cookie', { text: '{not json' });
  equal(r.status, 400);
  equal(r.json.code, 'COOKIE_BAD_JSON');
  assert(r.json.error.includes('JSON'), r.json.error);
  assert(r.json.error.includes('数组'), r.json.error);
});

await testAsync('不是数组：明确告诉用户需要 [{name,value,domain}]', async () => {
  const r = await postJson(port, '/api/account/import-cookie', { text: '{"name":"sid","value":"x"}' });
  equal(r.status, 400);
  equal(r.json.code, 'COOKIE_NOT_ARRAY');
  assert(r.json.error.includes('name'), r.json.error);
});

await testAsync('字段缺失：没有 name/value 的条目不能算有效 cookie', async () => {
  const r = await postJson(port, '/api/account/import-cookie', { text: JSON.stringify([{ domain: '.kwaixiaodian.com' }]) });
  equal(r.status, 400);
  equal(r.json.code, 'COOKIE_NO_VALID');
  assert(r.json.error.includes('name'), r.json.error);
});

await testAsync('身份字段缺失：提示补齐身份字段或改用扫码', async () => {
  const r = await postJson(port, '/api/account/import-cookie', {
    text: JSON.stringify([
      { name: 'passToken', value: 'pt', domain: '.kwaixiaodian.com' },
      { name: 'sid', value: 's', domain: '.kwaixiaodian.com' },
      { name: 'other', value: 'o', domain: '.kwaixiaodian.com' },
    ]),
  });
  equal(r.status, 400);
  equal(r.json.code, 'COOKIE_NO_IDENTITY');
  assert(r.json.error.includes('userId'), r.json.error);
  assert(r.json.error.includes('扫码'), r.json.error);
});

await testAsync('关键 cookie 不足：列出缺了哪几个，别让用户猜', async () => {
  const r = await postJson(port, '/api/account/import-cookie', {
    text: JSON.stringify([
      { name: 'userId', value: '20029999', domain: '.kwaixiaodian.com' },
      { name: 'passToken', value: 'pt', domain: '.kwaixiaodian.com' },
    ]),
  });
  equal(r.status, 400);
  equal(r.json.code, 'COOKIE_INCOMPLETE');
  assert(r.json.error.includes('sid'), r.json.error);
  assert(/2\/3|2 个/.test(r.json.error), r.json.error);
});

await testAsync('已过期：静态过期字段给出重新导出的提示', async () => {
  const expired = loginCookies('09').map((c) => ({ ...c, expirationDate: 1 }));
  const r = await postJson(port, '/api/account/import-cookie', { text: JSON.stringify(expired) });
  equal(r.status, 400);
  equal(r.json.code, 'COOKIE_EXPIRED');
  assert(r.json.error.includes('过期'), r.json.error);
  assert(r.json.error.includes('重新'), r.json.error);
});

await testAsync('界面不手填技术参数：导入区只有文件/粘贴，没有 domain/path 输入框', async () => {
  const { readFileSync } = await import('node:fs');
  const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
  const html = readFileSync(path.join(ROOT, 'miniapp/client/index.html'), 'utf8');
  assert(html.includes('cookie-file'), '缺少文件选择入口');
  assert(html.includes('cookie-text'), '缺少粘贴入口');
  assert(!/id="cookie-(domain|path)"/.test(html), '不该让用户填 domain/path');
});

await testAsync('P0-1 不传 options 直接调用：默认时钟必须是函数，不能抛 TypeError', async () => {
  const r = parseCookieJson(JSON.stringify(loginCookies('11')));
  assert(r.ok, '不传 options 时不应抛错：' + JSON.stringify(r));
  equal(r.value.accountId, '账号_20020011');
  equal(r.value.expiredCount, 0);
});

await testAsync('P0-2 会话 cookie（expires 为 -1 / 0）不得被当成过期丢弃', async () => {
  const now = () => 1_760_000_000_000;
  const cookies = [
    { name: 'userId', value: '20020021', domain: '.kwaixiaodian.com', expires: -1 },
    { name: 'passToken', value: 'pt', domain: '.kwaixiaodian.com', expires: 0 },
    { name: 'sid', value: 's', domain: '.kwaixiaodian.com' },
  ];
  const r = parseCookieJson(JSON.stringify(cookies), { now });
  assert(r.ok, '会话 cookie 被判过期：' + JSON.stringify(r));
  equal(r.value.expiredCount, 0);
  equal(r.value.cookies.length, 3);
});

await testAsync('P0-2 浮点秒串（"1893456000.5"）按秒级 epoch 保留，不落到 Date.parse 的 NaN', async () => {
  const now = () => 1_760_000_000_000;
  const cookies = [
    { name: 'userId', value: '20020031', domain: '.kwaixiaodian.com' },
    { name: 'passToken', value: 'pt', domain: '.kwaixiaodian.com' },
    { name: 'sid', value: 's', domain: '.kwaixiaodian.com', expires: '1893456000.5' },
  ];
  const r = parseCookieJson(JSON.stringify(cookies), { now });
  assert(r.ok, '浮点秒串被判过期：' + JSON.stringify(r));
  equal(r.value.expiredCount, 0);
  equal(r.value.cookies.length, 3);
});

await testAsync('P0-2 过去的浮点秒串（"1600000000.5"）必须判过期，不能落到 Date.parse 的 NaN 被保留', async () => {
  const now = () => 1_760_000_000_000;
  const cookies = [
    ...loginCookies('51'),
    { name: 'staleFloat', value: 'x', domain: '.kwaixiaodian.com', expires: '1600000000.5' },
  ];
  const r = parseCookieJson(JSON.stringify(cookies), { now });
  assert(r.ok, '过期条目应只被计数，不应整体失败：' + JSON.stringify(r));
  equal(r.value.expiredCount, 1, '过去的浮点秒串没有被判过期');
  assert(!r.value.cookies.some((c) => c.name === 'staleFloat'), '过期条目仍被保留');
});

await testAsync('P0-2 明确的过去时间戳仍被过滤（放过 -1/0 不能整体失效）', async () => {
  const now = () => 1_760_000_000_000;
  const cookies = [
    ...loginCookies('41'),
    { name: 'stale', value: 'x', domain: '.kwaixiaodian.com', expires: 1_600_000_000_000 },
  ];
  const r = parseCookieJson(JSON.stringify(cookies), { now });
  assert(r.ok, '过期条目应只被计数，不应整体失败：' + JSON.stringify(r));
  equal(r.value.expiredCount, 1);
  equal(r.value.cookies.length, 3);
  assert(!r.value.cookies.some((c) => c.name === 'stale'), '过期条目仍被保留');
});

await dispose();
t.cleanup();
summary();
