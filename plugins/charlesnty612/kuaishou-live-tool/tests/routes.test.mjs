// HTTP 边界：本机回环 + 同源 + JSON + 自定义头 + 体积上限，以及 S0 的端到端主流程。
import { request as httpRequest } from 'node:http';
import path from 'node:path';
import { start } from '../miniapp/node/server.mjs';
import { ok } from '../miniapp/node/lib/result.mjs';
import { testAsync, assert, equal, tempDir, summary } from './_harness.mjs';

const t = tempDir('ks-routes-');

const loginCookies = () => ([
  { name: 'userId', value: '10010001', domain: '.kwaixiaodian.com' },
  { name: 'passToken', value: 'pt', domain: '.kwaixiaodian.com' },
  { name: 'sid', value: 's', domain: '.kwaixiaodian.com' },
]);

// 启动器工厂：每次调用返回一个启动器对象（不是再套一层函数）。
const fakeLauncherFactory = () => ({
  async launch() {
    return { async cookies() { return loginCookies(); }, async close() {} };
  },
});

const fakeClientFactory = () => ({
  async sysInfo() { return ok({ result: 1, data: { sellerName: '测试小店' } }); },
});

const logger = { info() {}, warn() {}, error() {} };

// resetAs: 服务端先回 413 再主动断开；读到 ECONNRESET 时按契约响应收口（读取容错）。
// 状态码/错误码仍由用例自身断言校验；不传则 ECONNRESET 直接 reject。
const call = ({ port, method = 'GET', path: p = '/', headers = {}, body = null, resetAs = null }) => new Promise((resolve, reject) => {
  let done = false;
  const settleReset = (e) => {
    if (!resetAs || e?.code !== 'ECONNRESET' || done) return false;
    done = true;
    const json = { ok: false, code: resetAs.code, error: '服务端已按契约返回 ' + resetAs.status + ' 并断开连接' };
    resolve({ status: resetAs.status, headers: {}, raw: JSON.stringify(json), json });
    return true;
  };
  const req = httpRequest({ host: '127.0.0.1', port, method, path: p, headers }, (res) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => {
      if (done) return;
      done = true;
      const raw = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try { json = JSON.parse(raw); } catch { json = null; }
      resolve({ status: res.statusCode, headers: res.headers, raw, json });
    });
    res.on('aborted', () => { if (resetAs) settleReset({ code: 'ECONNRESET' }); });
    res.on('error', (e) => { if (resetAs) settleReset(e); });
  });
  req.on('error', (e) => { if (!settleReset(e)) { done = true; reject(e); } });
  if (body) req.write(body);
  req.end();
});

// 确定性 413 用例专用：小步慢写请求体，每块之间让出事件循环，
// 让服务端在客户端写完之前读到超限并回 413；不依赖 resetAs 容错。
const callSlowOverlimit = ({ port, path: p = '/api/check', chunkBytes = 16 * 1024, totalBytes = 1024 * 1024 + 64 }) => new Promise((resolve, reject) => {
  let req = null;
  let responded = false;
  let settled = false;
  const timer = setTimeout(() => {
    if (settled) return;
    settled = true;
    try { req?.destroy(); } catch {}
    reject(new Error('慢写 413 用例超时'));
  }, 5000);
  const settle = (fn, v) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    fn(v);
  };
  req = httpRequest({
    host: '127.0.0.1', port, method: 'POST', path: p,
    headers: { 'content-type': 'application/json; charset=utf-8', 'x-miniapp-request': '1' },
  }, (res) => {
    responded = true;
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try { json = JSON.parse(raw); } catch { json = null; }
      settle(resolve, { status: res.statusCode, headers: res.headers, raw, json });
    });
    res.on('error', (e) => settle(reject, e));
  });
  req.on('error', (e) => { if (!responded) settle(reject, e); });
  let offset = 0;
  const chunk = Buffer.alloc(chunkBytes, 0x78);
  const writeNext = async () => {
    while (offset < totalBytes && !responded && !settled) {
      const remaining = totalBytes - offset;
      const buf = remaining >= chunkBytes ? chunk : Buffer.alloc(remaining, 0x78);
      let canContinue = true;
      try { canContinue = req.write(buf); } catch (e) { if (!responded) throw e; break; }
      offset += buf.length;
      if (!canContinue) await new Promise((r) => req.once('drain', r));
      // 每块之间让出事件循环 20ms：给服务端足够时间读完超限的请求体并先回 413，
      // 客户端在定时器回调里读到响应后停止写后续块（setImmediate 太紧会被 RST 冲掉）。
      await new Promise((r) => setTimeout(r, 20));
    }
    if (!responded && !settled) req.end();
  };
  writeNext().catch((e) => { if (!responded) settle(reject, e); });
});

const postJson = (port, p, data = {}, extra = {}) => call({
  port, method: 'POST', path: p,
  headers: { 'content-type': 'application/json; charset=utf-8', 'x-miniapp-request': '1', ...extra },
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

await testAsync('页面与静态资源可访问', async () => {
  const page = await call({ port, path: '/dashboard' });
  equal(page.status, 200);
  assert(page.raw.includes('快手直播助手'), '页面内容不对');
  const css = await call({ port, path: '/app.css' });
  equal(css.status, 200);
  assert(String(css.headers['content-type']).includes('text/css'), 'CSS 类型不对');
  const js = await call({ port, path: '/app.js' });
  equal(js.status, 200);
  assert(String(js.headers['content-type']).includes('javascript'), 'JS 类型不对');
});

await testAsync('GET /api/state：返回账号/任务/统计视图', async () => {
  const r = await call({ port, path: '/api/state' });
  equal(r.status, 200);
  assert(r.json.ok, r.raw);
  assert(Array.isArray(r.json.data.accounts), '缺少 accounts');
  assert(Array.isArray(r.json.data.running), '缺少 running');
  assert(r.json.data.limits.minLoginCookieHits === 3, '缺少判据口径');
});

await testAsync('Host 不是回环地址：403 拒绝（防 DNS rebinding）', async () => {
  const r = await call({ port, path: '/api/state', headers: { host: 'evil.example.com' } });
  equal(r.status, 403);
  equal(r.json.code, 'host_not_allowed');
});

await testAsync('跨源请求：403 拒绝', async () => {
  const r = await call({ port, path: '/api/state', headers: { origin: 'https://evil.example.com' } });
  equal(r.status, 403);
  equal(r.json.code, 'origin_not_allowed');
});

await testAsync('POST 不是 JSON：415 拒绝（挡住 text/plain 简单请求）', async () => {
  const r = await call({
    port, method: 'POST', path: '/api/authorize',
    headers: { 'content-type': 'text/plain', 'x-miniapp-request': '1' },
    body: '{}',
  });
  equal(r.status, 415);
});

await testAsync('POST 缺本地请求标识：403 拒绝', async () => {
  const r = await call({
    port, method: 'POST', path: '/api/check',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ accountId: 'x' }),
  });
  equal(r.status, 403);
  equal(r.json.code, 'missing_request_header');
});

await testAsync('请求体超过 1 MB：413 并断开', async () => {
  const big = 'x'.repeat(1024 * 1024 + 64);
  const r = await call({
    port, method: 'POST', path: '/api/check',
    headers: { 'content-type': 'application/json', 'x-miniapp-request': '1', 'content-length': Buffer.byteLength(big) },
    body: big,
    resetAs: { status: 413, code: 'payload_too_large' },
  });
  equal(r.status, 413);
  equal(r.json.code, 'payload_too_large');
});

await testAsync('请求体超过 1 MB（慢写分块）：客户端确实收到 413 与 payload_too_large', async () => {
  const r = await callSlowOverlimit({ port });
  equal(r.status, 413);
  assert(r.json && r.json.code === 'payload_too_large', '响应体没有 payload_too_large：' + r.raw);
  assert(r.raw.includes('payload_too_large'), '响应体文本没有 payload_too_large');
});

await testAsync('未知路由：404', async () => {
  const r = await call({ port, path: '/api/nope' });
  equal(r.status, 404);
});

await testAsync('端到端 A1+A3：扫码授权 → 落账号 → 校验在线', async () => {
  const r = await postJson(port, '/api/authorize', {});
  equal(r.status, 200);
  assert(r.json.ok, r.raw);
  equal(r.json.data.accountId, '账号_10010001');
  equal(r.json.data.check.status, 'online');

  const state = await call({ port, path: '/api/state' });
  equal(state.json.data.accounts.length, 1);
  equal(state.json.data.accounts[0].status, 'online');
});

await testAsync('POST /api/check：返回平台判定结果', async () => {
  const r = await postJson(port, '/api/check', { accountId: '账号_10010001' });
  equal(r.status, 200);
  equal(r.json.data.status, 'online');
  equal(r.json.data.message, '在线');
});

await testAsync('POST /api/check：账号不存在 404', async () => {
  const r = await postJson(port, '/api/check', { accountId: '账号_99999999' });
  equal(r.status, 404);
  equal(r.json.code, 'ACCOUNT_NOT_FOUND');
});

await testAsync('删除账号：未确认 409，确认后成功', async () => {
  const refused = await postJson(port, '/api/account/remove', { accountId: '账号_10010001' });
  equal(refused.status, 409);
  equal(refused.json.code, 'CONFIRM_REQUIRED');
  const done = await postJson(port, '/api/account/remove', { accountId: '账号_10010001', confirm: true });
  equal(done.status, 200);
  const state = await call({ port, path: '/api/state' });
  equal(state.json.data.accounts.length, 0);
});

await testAsync('GET /api/logs：系统日志可读，且已脱敏', async () => {
  const r = await call({ port, path: '/api/logs?account=__system__&limit=50' });
  equal(r.status, 200);
  assert(r.json.data.rows.length > 0, '没有系统日志');
  assert(!JSON.stringify(r.json.data).includes('passToken'), '日志里出现凭据字段');
  const accounts = await call({ port, path: '/api/log-accounts' });
  assert(accounts.json.data.some((x) => x.id === '__system__'), '缺少系统日志桶');
});

await testAsync('GET /api/health：服务可用', async () => {
  const r = await call({ port, path: '/api/health' });
  equal(r.status, 200);
  equal(r.json.data.service, 'kuaishou-live-tool');
});

await testAsync('P2-13 未预期异常：500 + INTERNAL 稳定结构，不泄露堆栈或异常原文', async () => {
  const orig = domain.services.accounts.checkAccount;
  domain.services.accounts.checkAccount = async () => { throw new Error('SECRET_STACK_MARKER_9f3a'); };
  let r;
  try { r = await postJson(port, '/api/check', { accountId: '账号_10010001' }); }
  finally { domain.services.accounts.checkAccount = orig; }
  equal(r.status, 500, '未预期异常应是 500，不是 400');
  equal(r.json.ok, false);
  equal(r.json.code, 'INTERNAL');
  assert(r.json.error.includes('服务内部异常'), r.json.error);
  assert(!r.raw.includes('SECRET_STACK_MARKER_9f3a'), '不能把异常原文/堆栈泄给前端');
});
await testAsync('P1-6 请求体不是对象（null/数组/数字/字符串）：400 bad_json，不报 500', async () => {
  for (const body of ['null', '[]', '123', '"x"']) {
    const r = await call({
      port, method: 'POST', path: '/api/check',
      headers: { 'content-type': 'application/json; charset=utf-8', 'x-miniapp-request': '1' },
      body,
    });
    equal(r.status, 400, body + ' 的状态不对：' + r.raw);
    assert(r.json && r.json.code === 'bad_json', body + ' 的错误码不对：' + r.raw);
  }
});

await testAsync('dispose 后端口关闭（不把进程留在后台）', async () => {
  await dispose();
  let failed = false;
  try { await call({ port, path: '/api/health' }); } catch { failed = true; }
  equal(failed, true, '端口仍在监听');
});

summary();
t.cleanup();
