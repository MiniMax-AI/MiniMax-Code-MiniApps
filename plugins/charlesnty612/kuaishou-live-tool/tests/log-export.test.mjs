// I2 导出日志：可下载/可打开的文件，头部标注裁剪，任何敏感值都不许出现。
import { request as httpRequest } from 'node:http';
import path from 'node:path';
import { start } from '../miniapp/node/server.mjs';
import { redactForLog } from '../miniapp/node/lib/privacy.mjs';
import { ok } from '../miniapp/node/lib/result.mjs';
import { testAsync, test, assert, equal, tempDir, summary } from './_harness.mjs';
import { clientSource } from './_client-source.mjs'; // 取法：前端已拆片，改从拼接源读取，断言不变

const t = tempDir('ks-log-export-');

const postJson = (port, p, data = {}) => call({
  port, method: 'POST', path: p,
  headers: { 'content-type': 'application/json; charset=utf-8', 'x-miniapp-request': '1' },
  body: JSON.stringify(data),
});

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

const { dispose, port, domain } = await start({
  listen: { port: 0, host: '127.0.0.1' },
  dataDir: t.dir,
  pluginRoot: path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..'),
  logger: { info() {}, warn() {}, error() {} },
  launcherFactory: () => ({ launch: async () => { throw new Error('本测试不应启动浏览器'); } }),
  clientFactory: () => ({ async sysInfo() { return ok({ result: 1 }); } }),
  checkTimeoutMs: 3000,
});

const SENSITIVE = {
  appId: 'FAKE_APP_ID_123456',
  appSecret: 'FAKE_APP_SECRET_654321',
  token: 'FAKE_TOKEN_VALUE_ABC',
  cookie: 'FAKE_COOKIE_VALUE_XYZ'
};
await domain.logs.append('__system__', {
  kind: 'test',
  message: 'appId=' + SENSITIVE.appId + ' appSecret=' + SENSITIVE.appSecret
    + ' token=' + SENSITIVE.token + ' sid=' + SENSITIVE.cookie,
  fields: { note: '账号_40040001' },
});
const imported = await postJson(port, '/api/account/import-cookie', { text: JSON.stringify([
  { name: 'userId', value: '40040001', domain: '.kwaixiaodian.com' },
  { name: 'passToken', value: 'pt', domain: '.kwaixiaodian.com' },
  { name: 'sid', value: 's', domain: '.kwaixiaodian.com' },
]) });
equal(imported.status, 200, imported.raw);
await domain.logs.append('账号_40040001', { kind: 'test', message: 'A 账号自己的日志' });

await testAsync('导出：返回可下载文本 + 哈希文件名，头部四项齐全', async () => {
  const r = await call({ port, path: '/api/logs/export?account=__system__' });
  equal(r.status, 200, r.raw);
  assert(r.json.ok, r.raw);
  const data = r.json.data;
  assert(typeof data.text === 'string' && data.text.length > 0, '没有导出内容');
  assert(data.text.startsWith('\uFEFF'), '缺少 BOM（Windows 打开会乱码）');
  assert(/^运行日志_[0-9a-f]{8}_\d{8}_\d{6}\.txt$/.test(data.filename), '文件名不是哈希前缀：' + data.filename);
  for (const key of ['账号:', '导出时间:', '日志时间范围:', '日志条数:', '是否被裁剪:']) {
    assert(data.text.includes(key), '导出头缺少 ' + key);
  }
  assert(data.text.includes('[test]'), '缺少正文行');
});

await testAsync('脱敏：导出文本里没有 AppID/Secret/token/cookie 值，也没有账号名', async () => {
  const r = await call({ port, path: '/api/logs/export?account=__system__' });
  const text = r.json.data.text;
  for (const [k, v] of Object.entries(SENSITIVE)) {
    assert(!text.includes(v), '导出泄露了 ' + k + ' 的值');
  }
  assert(!text.includes('40040001'), '导出泄露了账号名');
  assert(text.includes('<redacted>'), '没有脱敏标记');
});

await testAsync('打开查看：view 模式返回 text/plain 且同样脱敏', async () => {
  const r = await call({ port, path: '/api/logs/export?account=__system__&view=1' });
  equal(r.status, 200, r.raw);
  assert(String(r.headers['content-type']).includes('text/plain'), r.headers['content-type']);
  assert(r.raw.startsWith('\uFEFF'), 'view 模式缺少 BOM');
  assert(!r.raw.includes(SENSITIVE.appSecret), 'view 模式泄露 Secret');
  assert(!r.raw.includes(SENSITIVE.token), 'view 模式泄露 token');
});

await testAsync('按账号隔离：导出 A 不含系统日志，导出系统不含 A 的日志', async () => {
  const a = await call({ port, path: '/api/logs/export?account=' + encodeURIComponent('账号_40040001') });
  equal(a.status, 200, a.raw);
  assert(a.json.data.text.includes('A 账号自己的日志'), 'A 的导出缺自己的日志');
  assert(!a.json.data.text.includes('appId='), 'A 的导出混入了系统日志');
  const sys = await call({ port, path: '/api/logs/export?account=__system__' });
  assert(!sys.json.data.text.includes('A 账号自己的日志'), '系统导出混入了 A 的日志');
});

await testAsync('未知账号：404，不生成空文件误导用户', async () => {
  const r = await call({ port, path: '/api/logs/export?account=' + encodeURIComponent('账号_99999999') });
  equal(r.status, 404);
  equal(r.json.code, 'ACCOUNT_NOT_FOUND');
});

test('privacy：AppID/Secret 这类键名也进入脱敏清单', () => {
  const out = redactForLog('appId=' + SENSITIVE.appId + ' appSecret=' + SENSITIVE.appSecret);
  assert(!out.includes(SENSITIVE.appId), out);
  assert(!out.includes(SENSITIVE.appSecret), out);
  assert(out.includes('appId=<redacted>'), out);
});

await testAsync('界面：日志卡有导出与查看两个入口，服务端有对应路由', async () => {
  const { readFileSync } = await import('node:fs');
  const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
  const html = readFileSync(path.join(ROOT, 'miniapp/client/index.html'), 'utf8');
  const js = clientSource(); // 取法变更：原为 readFileSync(app.js)，现按 server 顺序拼接分片
  const server = readFileSync(path.join(ROOT, 'miniapp/node/server.mjs'), 'utf8');
  assert(html.includes('btn-log-export'), '缺少导出按钮');
  assert(html.includes('btn-log-view'), '缺少查看按钮');
  assert(js.includes('/api/logs/export'), '前端没调用导出接口');
  assert(server.includes("'/api/logs/export'"), '服务端缺导出路由');
});

await dispose();
t.cleanup();
summary();
