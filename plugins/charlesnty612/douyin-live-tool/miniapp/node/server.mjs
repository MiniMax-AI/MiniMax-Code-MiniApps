// Node 入口：持有 Host 分配的 loopback 端口，托管 Client + REST + SSE
// 所有业务变更经 DouyinDomain 单一路径；dispose 先停收新连接、收尾在途请求，再释放浏览器/任务。
//
// 本地 HTTP 的信任边界（防任意本地网页/跨站简单请求调用写接口）：
//   1) Host 必须是本机回环地址（阻断 DNS rebinding）；
//   2) 若带 Origin 必须与 Host 同源；
//   3) POST 必须是 application/json（text/plain 简单请求会被 415 拒绝）；
//   4) POST 必须带固定自定义头，浏览器跨源发送该头会先触发预检；
//   5) 请求体硬上限 1 MB，超限立即 413 并断连接。
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { loadClientSource } from './lib/client-source.mjs';
import { DouyinDomain } from './lib/domain.mjs';
import { isOk } from './lib/result.mjs';

const SURFACE = '/dashboard';
export const MAX_BODY_BYTES = 1024 * 1024;
export const REQUEST_HEADER = 'x-miniapp-request';
export const REQUEST_HEADER_VALUE = '1';
const LOOPBACK_HOST_RE = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i;

class HttpError extends Error {
  constructor(status, code, message, { close = false } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.close = close;
  }
}

const hostOf = (req) => String(req.headers.host || '');
export const isLoopbackHost = (host) => LOOPBACK_HOST_RE.test(String(host || '').trim());
export function isSameOrigin(origin, host) {
  if (!origin) return true; // 同源 GET/EventSource 可能不带 Origin；写请求还有自定义头兜底
  let u;
  try { u = new URL(origin); } catch { return false; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  return u.host.toLowerCase() === String(host || '').trim().toLowerCase();
}
const isJsonContentType = (v) => /^application\/json\s*(?:;|$)/i.test(String(v || '').trim());

async function readBody(req) {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    throw new HttpError(413, 'payload_too_large', '请求体超过 1 MB 上限', { close: true });
  }
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY_BYTES) {
      throw new HttpError(413, 'payload_too_large', '请求体超过 1 MB 上限', { close: true });
    }
    chunks.push(c);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  let parsed;
  try { parsed = JSON.parse(raw); } catch { throw new HttpError(400, 'bad_json', '请求体不是合法 JSON'); }
  // 顶层必须是普通对象：null/数组/标量会让后续 readIdentity(body) 抛 TypeError。
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'bad_json', '请求体顶层必须是 JSON 对象');
  }
  return parsed;
}

// 请求边界校验：不通过就抛 HttpError（由外层统一回状态码）
export function guardRequest(req) {
  const host = hostOf(req);
  if (!isLoopbackHost(host)) throw new HttpError(403, 'host_not_allowed', '只接受本机回环地址的请求');
  if (!isSameOrigin(req.headers.origin, host)) {
    throw new HttpError(403, 'origin_not_allowed', '跨源请求被拒绝：只接受本项目页面发起的请求');
  }
  if (req.method === 'POST') {
    if (!isJsonContentType(req.headers['content-type'])) {
      throw new HttpError(415, 'unsupported_media_type', 'POST 请求必须使用 application/json');
    }
    if (String(req.headers[REQUEST_HEADER] || '') !== REQUEST_HEADER_VALUE) {
      throw new HttpError(403, 'missing_request_header', '缺少本地请求标识，已拒绝');
    }
  }
  return true;
}

// 拒绝请求：先让响应真正写完（否则客户端只看到 ECONNRESET），再按需断开连接。
// 超限的请求体可能还在上传，所以 413 之后必须断开，不能把连接留给下一条请求。
function rejectRequest(req, res, e) {
  try { sendJson(res, e.status, { ok: false, code: e.code, error: e.message }, e.close ? { connection: 'close' } : {}); }
  catch {}
  if (e.close) {
    // 响应真正写出后再半关闭连接：直接 destroy() 会发出 RST，
    // 把还在内核缓冲里的 413 一起丢掉，客户端只能看到 ECONNRESET。
    res.on('finish', () => { try { req.socket?.end?.(); } catch {} });
  }
}

function sendJson(res, status, data, extra = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra });
  res.end(body);
}

export async function start(context) {
  const { listen, dataDir, logger, signal } = context;
  const log = {
    info: (code, fields) => logger.info(code, fields || {}),
    warn: (code, fields) => logger.warn(code, fields || {}),
    error: (code, fields) => logger.error(code, fields || {}),
  };

  const clients = new Set();
  const pending = new Set(); // 在途请求：dispose 时等待它们收尾（短超时兜底）
  let domain;
  const emit = (type, payload) => {
    const msg = JSON.stringify({ type, payload, at: Date.now() });
    for (const res of clients) { try { res.write(`data: ${msg}\n\n`); } catch {} }
  };
  // 身份只由用户选择传入；缺失或未知一律交给 domain 拒绝，不在这里猜默认。
  // 每个涉及身份的调用都必须把同一份体里的 identity 原样传下去——
  // 这正是上一轮回归的根因：路由改了签名却漏传参数。
  const readIdentity = (body) => (body && typeof body.identity === 'string' ? body.identity : undefined);
  const readAccountId = (body) => String((body && body.accountId) || 'default');
  // 全清必须由用户显式选择 scope=all；默认只清「本身份+本账号」
  const readPurgeScope = (body) => (body && body.scope === 'all' ? 'all' : 'one');
  const failStatus = (code, fallback = 400) => {
    if (code === 'TASK_NOT_FOUND' || code === 'LIVE_WATCH_NOT_FOUND') return 404;
    if (code === 'TASK_ALREADY_STOPPED' || code === 'STOP_FAILED' || code === 'ACCOUNT_MISMATCH' || code === 'PURGE_FAILED'
      || code === 'NEED_STOP' || code === 'BUSY' || code === 'TASK_RUNNING') return 409;
    return fallback;
  };
  const sendFail = (res, r, fallback = 400) => {
    const code = r.error?.code || null;
    return sendJson(res, failStatus(code, fallback), {
      ok: false, code, error: r.error.message, status: r.error?.status || null, failed: r.error?.failed || undefined,
      blockers: r.error?.blockers || undefined,
    });
  };

  const clientHtml = await readFile(join(context.pluginRoot, 'miniapp/client/index.html'));
  // 前端已按能力拆成 api.mjs + views/*.mjs + 瘦入口 app.js；拼装顺序由 miniapp/client/parts.json 统一登记。
  // 拼接实现收口到 lib/client-source.mjs，server 与 tests/_client-source.mjs 共用，消除两处实现漂移。
  // 对浏览器 URL（/app.js）与行为零变更；登记守卫见 tests/client-parts.test.mjs。
  const clientJs = loadClientSource(join(context.pluginRoot, 'miniapp/client'));
  const clientCss = await readFile(join(context.pluginRoot, 'miniapp/client/app.css'));

  async function handle(req, res) {
    let url;
    try { url = new URL(req.url || '/', 'http://miniapp.local'); }
    catch { return sendJson(res, 400, { error: 'bad_request' }); }
    const p = url.pathname;

    try {
      guardRequest(req);
    } catch (e) {
      if (e instanceof HttpError) return rejectRequest(req, res, e);
      return sendJson(res, 400, { ok: false, error: e?.message || '请求被拒绝' });
    }

    if (req.method === 'GET' && (p === SURFACE || p === '/')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(clientHtml);
    }
    if (req.method === 'GET' && p === '/app.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(clientJs);
    }
    if (req.method === 'GET' && p === '/app.css') {
      res.writeHead(200, { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(clientCss);
    }
    if (req.method === 'GET' && p === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive' });
      res.write(`: connected\n\n`);
      clients.add(res);
      try { res.write(`data: ${JSON.stringify({ type: 'state', payload: domain.snapshot(), at: Date.now() })}\n\n`); } catch {}
      req.on('close', () => clients.delete(res));
      return;
    }

    try {
      if (req.method === 'GET' && p === '/api/state') return sendJson(res, 200, { ok: true, data: domain.snapshot() });

      // ===== 配置备份（只含白名单内的配置，不含凭据与运行态）=====
      // 两个接口都必须显式带身份：本应用所有业务请求的身份都由用户选择传入，不由服务端猜。
      // 备份本身是全量配置（不按身份裁剪），因此「当前没有活动身份」时也能导入——
      // 清除本机数据后正是要导入的时刻。
      if (req.method === 'POST' && p === '/api/config/export') {
        const body = await readBody(req);
        const r = domain.configBackupExport(readIdentity(body));
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/config/import') {
        const body = await readBody(req);
        // dryRun：只校验并返回「将覆盖哪些配置」，不写任何状态；界面确认后再发一次真正应用。
        const r = await domain.configBackupImport(readIdentity(body), body.backup, { dryRun: body.dryRun === true });
        if (isOk(r)) return sendJson(res, 200, { ok: true, data: r.value });
        // 版本不匹配与字段级错误要能被界面区分：code + 全部字段级错误一起回，提示不丢细节
        return sendJson(res, failStatus(r.error?.code, 400), {
          ok: false, code: r.error?.code || null, error: r.error.message,
          errors: Array.isArray(r.error?.errors) ? r.error.errors : undefined,
        });
      }

      if (req.method === 'POST' && p === '/api/connect') {
        const body = await readBody(req);
        const r = await domain.connect(readIdentity(body), String(body.accountId || 'default'), {
          headless: body.headless !== false, force: body.force === true,
        });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      // 显式切换活动身份：有任务/授权时返回 409 + 阻断清单，force 才停旧身份
      if (req.method === 'POST' && p === '/api/identity/switch') {
        const body = await readBody(req);
        const r = await domain.switchIdentity(readIdentity(body), readAccountId(body), { force: body.force === true });
        if (isOk(r)) return sendJson(res, 200, { ok: true, data: r.value });
        const code = r.error?.code === 'NEED_STOP' ? 409 : 400;
        return sendJson(res, code, { ok: false, code: r.error?.code || null, blockers: r.error?.blockers || [], error: r.error.message });
      }
      if (req.method === 'POST' && p === '/api/authorize') {
        const body = await readBody(req);
        // 扫码授权一律使用可见浏览器窗口；headless 只对已授权的连接/任务生效
        const r = await domain.authorize(readIdentity(body), String(body.accountId || 'default'), {
          timeoutMs: Number(body.timeoutMs) || undefined, force: body.force === true,
        });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/authorize/cancel') {
        const body = await readBody(req);
        const r = readIdentity(body)
          ? await domain.cancelAuthorize(readIdentity(body), String(body.accountId || 'default'))
          : await domain.cancelAnyAuthorize(String(body.accountId || 'default'));
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/disconnect') {
        const r = await domain.disconnect();
        return isOk(r) ? sendJson(res, 200, { ok: true }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/purge') {
        const body = await readBody(req);
        // 单身份清除绝不牵连另一身份；全部清除必须显式 scope=all
        const r = readPurgeScope(body) === 'all'
          ? await domain.purgeAll()
          : await domain.purgeAccount(readIdentity(body), readAccountId(body));
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/goods') {
        const body = await readBody(req);
        const r = await domain.fetchGoods(readIdentity(body), String(body.accountId || 'default'));
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/popup/start') {
        const body = await readBody(req);
        // 先校验后保存：坏配置不落盘，运行中的任务不被静默改写
        const r = await domain.startPopupWithConfig(readIdentity(body), readAccountId(body), body.config || {});
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/popup/jump') {
        const body = await readBody(req);
        const r = await domain.jumpTo(readIdentity(body), readAccountId(body), Number(body.position));
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/comment/start') {
        const body = await readBody(req);
        const r = await domain.startCommentWithConfig(readIdentity(body), readAccountId(body), body.config || {});
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/comment/send') {
        const body = await readBody(req);
        const r = await domain.sendBatch(readIdentity(body), readAccountId(body), body.messages, body.count);
        // code 是附加字段：老客户端忽略，新客户端据此把「未确认」显示成待人工核查
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/listener/start') {
        const body = await readBody(req);
        const r = await domain.startListener(readIdentity(body), String(body.accountId || 'default'), body.config || { source: 'control' });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/listener/reply') {
        const body = await readBody(req);
        const r = await domain.reply(readIdentity(body), readAccountId(body), String(body.content || ''));
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/shelf/available') {
        const body = await readBody(req);
        const r = await domain.shelfListAvailable(readIdentity(body), String(body.accountId || 'default'));
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/shelf/live') {
        const body = await readBody(req);
        const r = await domain.shelfListLive(readIdentity(body), String(body.accountId || 'default'));
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/shelf/add') {
        const body = await readBody(req);
        const r = await domain.shelfAdd(readIdentity(body), String(body.accountId || 'default'), body.ids);
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/shelf/remove') {
        const body = await readBody(req);
        const r = await domain.shelfRemove(readIdentity(body), String(body.accountId || 'default'), body.ids);
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/ai/config') {
        const body = await readBody(req);
        const r = await domain.aiSetConfig(body.config || {});
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/ai/confirm') {
        const body = await readBody(req);
        const r = await domain.aiConfirm(String(body.id || ''));
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/ai/reject') {
        const body = await readBody(req);
        const r = await domain.aiReject(String(body.id || ''));
        return isOk(r) ? sendJson(res, 200, { ok: true }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/ai/start') {
        const body = await readBody(req);
        // AI 必须绑定到明确的中控台；不传身份一律拒绝，由 domain 明确报错
        const r = await domain.aiStart(readIdentity(body), readAccountId(body));
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/ai/stop') {
        const r = await domain.aiStop();
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'GET' && p === '/api/ai/models') {
        const r = await domain.aiModels();
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      // ===== 开播探测 + 自动启停 =====
      if (req.method === 'POST' && p === '/api/live/config') {
        const body = await readBody(req);
        const r = await domain.setAutoStartConfig(readIdentity(body), readAccountId(body), body.config || {});
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/live/watch') {
        const body = await readBody(req);
        const id = readIdentity(body), acc = readAccountId(body);
        const r = body.enabled === false
          ? await domain.stopLiveWatch(id, acc)
          : await domain.startLiveWatch(id, acc, body.config || undefined);
        if (isOk(r)) return sendJson(res, 200, { ok: true, data: r.value });
        // 停止未命中用 404：用户点的是安全刹车，不能报「已停止」
        if (body.enabled === false) {
          const code = r.error?.code || 'LIVE_WATCH_NOT_FOUND';
          return sendJson(res, 404, { ok: false, code, error: r.error.message });
        }
        return sendFail(res, r);
      }
      // ===== 红包 / 福袋 =====
      if (req.method === 'POST' && p === '/api/redpacket/preview') {
        const body = await readBody(req);
        const r = await domain.previewRedPacket(readIdentity(body), readAccountId(body));
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/redpacket/send') {
        const body = await readBody(req);
        // confirm 必须为字面量 true：不可逆操作不接受"缺省即同意"
        const r = await domain.sendRedPacket(readIdentity(body), readAccountId(body), {
          token: body.token, duration: body.duration, confirm: body.confirm === true,
        });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/redpacket/clear-irreversible') {
        const body = await readBody(req);
        // 必须带身份与账号：标记属于「哪个身份/账号的红包被作废或投放」，不允许别的身份或账号清除
        const r = await domain.clearIrreversible(readIdentity(body), readAccountId(body));
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/task/stop') {
        const body = await readBody(req);
        // 停止必须显式身份：两个身份可能共用同一 accountId，按账号反推会停错任务
        const r = await domain.stopTask(readIdentity(body), readAccountId(body), String(body.type || ''));
        // 未命中运行中任务必须是 404/409：用户点的是安全刹车，不能报「已停止」
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
    } catch (e) {
      if (e instanceof HttpError) return rejectRequest(req, res, e);
      return sendJson(res, 400, { ok: false, error: e?.message || '请求处理失败' });
    }
    return sendJson(res, 404, { error: 'not_found' });
  }

  const server = createServer((req, res) => {
    // 客户端提前断开（例如超限请求被 413 断开、页面关掉）是正常情况：
    // 必须吞掉流上的 error，否则 IncomingMessage 的 'error' 会成为未捕获异常打崩进程。
    req.on('error', () => {});
    res.on('error', () => {});
    const done = new Promise((resolve) => {
      res.on('finish', resolve);
      res.on('close', resolve);
    });
    pending.add(done);
    done.then(() => pending.delete(done), () => pending.delete(done));
    void handle(req, res).catch((e) => {
      try { sendJson(res, 500, { ok: false, error: '请求处理失败：' + (e?.message || String(e)) }); } catch {}
    });
  });

  // 先初始化领域状态再监听：初始化窗口内的请求不再打到半初始化的 domain；
  // 初始化失败直接抛出，避免留下已绑定却不可用的端口。
  domain = new DouyinDomain({ dataDir, logger: log, emit, agent: context.agent || null });
  await domain.init();

  const requestedHost = listen.host || '127.0.0.1';
  const host = requestedHost === '0.0.0.0' || requestedHost === '::' ? '127.0.0.1' : requestedHost;
  if (host !== requestedHost) log.warn('miniapp.douyin.host_forced_loopback', { requested: requestedHost });

  try {
    await new Promise((resolve, reject) => {
      const onError = (e) => reject(e);
      server.once('error', onError);
      server.listen(listen.port, host, () => { server.off('error', onError); resolve(); });
    });
  } catch (e) {
    try { await domain.dispose(); } catch {}
    throw e;
  }
  // Keep-Alive 下同一 socket 服务多个请求：error 监听必须每连接注册一次，
  // 而不是每请求都往 req.socket 挂（那会随请求数累积监听器导致内存泄漏）。
  server.on('connection', (socket) => socket.on('error', () => {}));
  log.info('miniapp.douyin.listening');

  const delay = (ms) => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); });

  let disposed = false;
  let disposePromise = null;
  const dispose = () => {
    if (disposed) return disposePromise || Promise.resolve();
    disposed = true;
    disposePromise = (async () => {
    // 先中止进行中的扫码授权等待，否则 dispose 会被未完成的 login 拖住
    try { domain.cancelAllAuth(); } catch {}
    signal.removeEventListener('abort', onAbort);
    // 1) 停止接受新连接
    const closed = new Promise((resolve) => server.close(() => resolve()));
    // 2) SSE 显式结束：否则 keep-alive 长连接会让 close 永远等不到
    for (const res of clients) { try { res.end(); } catch {} }
    clients.clear();
    try { server.closeIdleConnections?.(); } catch {}
    // 3) 等在途请求收尾（有界），再强制断开剩余 keep-alive 连接
    await Promise.race([Promise.all([...pending]), delay(1500)]);
    try { server.closeAllConnections?.(); } catch {}
    await Promise.race([closed, delay(500)]);
    // 4) 最后释放 domain（浏览器进程/任务/落盘）
    await domain.dispose();
    log.info('miniapp.douyin.disposed');
    })();
    return disposePromise;
  };
  const onAbort = () => { void dispose(); };
  signal.addEventListener('abort', onAbort, { once: true });
  if (signal.aborted) await dispose();

  // port/domain 供「HTTP 路由 → domain → 会话」整链回归使用（Host 只取 dispose）
  return { dispose, port: server.address()?.port, domain };
}
