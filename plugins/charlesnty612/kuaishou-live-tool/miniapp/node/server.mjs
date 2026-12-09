// Node 入口：持有宿主分配的 loopback 端口，托管页面 + REST + SSE。
//
// 本地 HTTP 的信任边界（防本机任意网页/跨站简单请求调用写接口）：
//   1) Host 必须是回环地址（阻断 DNS rebinding）；
//   2) 带 Origin 时必须与 Host 同源；
//   3) POST 必须是 application/json（text/plain 简单请求会被 415 拒绝）；
//   4) POST 必须带固定自定义头——浏览器跨源带该头会先触发预检；
//   5) 请求体硬上限 1 MB，超限立即 413 并断开。
// 这些约束只保护"本机别的程序不能顺手调我们的写接口"，不替代任何登录态校验。
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { LiveAssistantDomain } from './lib/domain.mjs';
import { isOk, httpStatusForCode, AppError } from './lib/result.mjs';
import { createPlaywrightLauncher } from './lib/browser-launcher.mjs';
import { resolveDataDir } from './lib/paths.mjs';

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

export const isLoopbackHost = (host) => LOOPBACK_HOST_RE.test(String(host || '').trim());

export function isSameOrigin(origin, host) {
  if (!origin) return true;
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
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'payload_too_large', '请求体超过 1 MB 上限', { close: true });
    chunks.push(c);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  let parsed;
  try { parsed = JSON.parse(raw); } catch { throw new HttpError(400, 'bad_json', '请求体不是合法 JSON'); }
  // 顶层必须是对象：null / 数组 / 数字 / 字符串 都能通过 JSON.parse，但路由里 body.xxx
  // 取值会抛 TypeError 变成 500（"服务内部异常"），把客户端的格式错误报成服务端故障。
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'bad_json', '请求体必须是 JSON 对象');
  }
  return parsed;
}

export function guardRequest(req) {
  const host = String(req.headers.host || '');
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

function sendJson(res, status, data, extra = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra });
  res.end(body);
}

// I2 查看模式：直接把文本交给浏览器渲染，不经 JSON 包装。BOM 已在文本里。
function sendText(res, status, text, extra = {}) {
  res.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
    ...extra,
  });
  res.end(text);
}

// 拒绝请求：先把响应真正写完，再按需半关闭连接。
// 直接 destroy() 会发 RST，把内核缓冲里的 413 丢掉，客户端只看到 ECONNRESET。
function rejectRequest(req, res, e) {
  try { sendJson(res, e.status, { ok: false, code: e.code, error: e.message }, e.close ? { connection: 'close' } : {}); }
  catch { /* 响应已失败时无补救手段 */ }
  if (e.close) res.on('finish', () => { try { req.socket?.end?.(); } catch {} });
}

// 状态码映射只有一处（result.mjs），路由层不再各写一份，避免两处口径漂移。
const failStatus = (code, fallback = 400) => httpStatusForCode(code) || fallback;

const sendFail = (res, r, fallback = 400) => sendJson(res, failStatus(r.error?.code, fallback), {
  ok: false,
  code: r.error?.code || null,
  error: r.error?.message || '操作失败',
  detail: r.error?.extra || undefined,
});

export async function start(context) {
  const { listen, logger, signal } = context;
  const log = {
    info: (code, fields) => logger?.info?.(code, fields || {}),
    warn: (code, fields) => logger?.warn?.(code, fields || {}),
    error: (code, fields) => logger?.error?.(code, fields || {}),
  };

  const pluginRoot = context.pluginRoot || process.cwd();
  const dataDir = resolveDataDir({ dataDir: context.dataDir, pluginRoot });

  const clients = new Set();
  const pending = new Set();
  let domain;

  const emit = (type, payload) => {
    const msg = JSON.stringify({ type, payload, at: Date.now() });
    for (const res of clients) { try { res.write('data: ' + msg + '\n\n'); } catch {} }
  };

  const clientHtml = await readFile(join(pluginRoot, 'miniapp/client/index.html'));
  // 前端已按能力拆成 api.mjs + views/*.mjs + 瘦入口 app.js；拼装顺序由 miniapp/client/parts.json 统一登记，
  // server 与 tests/_client-source.mjs 共读同一份清单，消除两处顺序表漂移。
  // 对浏览器 URL（/app.js）与行为零变更；登记守卫见 tests/client-parts.test.mjs。
  const CLIENT_PARTS = JSON.parse(await readFile(join(pluginRoot, 'miniapp/client/parts.json'), 'utf8'));
  const clientJs = (await Promise.all(CLIENT_PARTS.map(f => readFile(join(pluginRoot, 'miniapp/client', f))))).join('');
  const clientCss = await readFile(join(pluginRoot, 'miniapp/client/app.css'));

  const readAccountId = (body) => String((body && body.accountId) || '');

  async function handle(req, res) {
    let url;
    try { url = new URL(req.url || '/', 'http://miniapp.local'); }
    catch { return sendJson(res, 400, { error: 'bad_request' }); }
    const p = url.pathname;

    try { guardRequest(req); } catch (e) {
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
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
      });
      res.write(': connected\n\n');
      clients.add(res);
      try { res.write('data: ' + JSON.stringify({ type: 'state', payload: services.accounts.snapshot(), at: Date.now() }) + '\n\n'); } catch {}
      req.on('close', () => clients.delete(res));
      return;
    }

    try {
      if (req.method === 'GET' && p === '/api/state') {
        return sendJson(res, 200, { ok: true, data: services.accounts.snapshot() });
      }
      if (req.method === 'GET' && p === '/api/logs') {
        const accountId = url.searchParams.get('account') || '';
        const limit = Number(url.searchParams.get('limit')) || 200;
        const r = await services.logs.recentLogs(accountId, limit);
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'GET' && p === '/api/log-accounts') {
        const r = await services.logs.logAccounts();
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'GET' && p === '/api/logs/export') {
        const accountId = url.searchParams.get('account') || '';
        const r = await services.logs.exportLogs(accountId);
        if (!isOk(r)) return sendFail(res, r);
        if (url.searchParams.get('view') === '1') {
          return sendText(res, 200, r.value.text);
        }
        return sendJson(res, 200, { ok: true, data: r.value });
      }
      if (req.method === 'POST' && p === '/api/account/import-cookie') {
        const body = await readBody(req);
        const r = await services.accounts.importCookies({ text: String(body.text || ''), label: String(body.label || '') });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/backend/open') {
        const body = await readBody(req);
        const r = await services.accounts.openBackend({
          accountId: readAccountId(body), which: String(body.which || ''),
        });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/authorize') {
        const body = await readBody(req);
        const r = await services.accounts.authorize({ label: String(body.label || '') });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/authorize/cancel') {
        const r = await services.accounts.cancelAuthorize();
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/check') {
        const body = await readBody(req);
        const r = await services.accounts.checkAccount(readAccountId(body));
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/check-all') {
        const r = await services.accounts.checkAll();
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/account/remove') {
        const body = await readBody(req);
        const r = await services.accounts.removeAccount(readAccountId(body), { confirm: body.confirm === true });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/stats/start-round') {
        const body = await readBody(req);
        const r = await domain.startRound(readAccountId(body));
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'GET' && p === '/api/stats') {
        const accountId = url.searchParams.get('account') || '';
        const r = await services.logs.accountStats(accountId);
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      // ---------- 选品：C1–C7 ----------
      if (req.method === 'GET' && p === '/api/catalog') {
        const accountId = url.searchParams.get('account') || '';
        const r = await services.catalog.listCatalog({ accountId });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/catalog/search') {
        const body = await readBody(req);
        const r = await services.catalog.searchCatalog({
          accountId: readAccountId(body),
          keyword: body.keyword,
          category: body.category,
          sort: body.sort,
          tags: body.tags,
          pcursor: body.pcursor,
          maxPages: body.maxPages,
          priceMin: body.priceMin, priceMax: body.priceMax,
          commissionMin: body.commissionMin, commissionMax: body.commissionMax,
          soldMin: body.soldMin, soldMax: body.soldMax,
        });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/catalog/refine') {
        const body = await readBody(req);
        const r = await services.catalog.refineCatalog({
          accountId: readAccountId(body), filters: body.filters || {}, sortBy: body.sortBy,
        });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/catalog/add-local') {
        const body = await readBody(req);
        const r = await services.catalog.addToLocal({ accountId: readAccountId(body), ids: body.ids });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/catalog/import') {
        const body = await readBody(req);
        const r = await services.catalog.importIds({
          accountId: readAccountId(body),
          text: body.text,
          target: body.target === 'fixed' ? 'fixed' : 'local',
          mode: body.mode === 'plain' ? 'plain' : 'link',
          throttleMs: body.throttleMs === undefined ? null : body.throttleMs,
        });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/catalog/fixed/add') {
        const body = await readBody(req);
        const r = await services.catalog.addFixedOne({ accountId: readAccountId(body), relItemId: body.relItemId });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/catalog/fixed/delete') {
        const body = await readBody(req);
        const r = await services.catalog.deleteFixed({ accountId: readAccountId(body), ids: body.ids });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/catalog/local/delete') {
        const body = await readBody(req);
        const r = await services.catalog.deleteLocal({ accountId: readAccountId(body), ids: body.ids });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/catalog/local/clear') {
        const body = await readBody(req);
        const r = await services.catalog.clearLocal({ accountId: readAccountId(body), confirm: body.confirm === true });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/catalog/retry-auth') {
        const body = await readBody(req);
        const r = await services.catalog.retryAuth({ accountId: readAccountId(body), ids: body.ids });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/catalog/mark-auth') {
        const body = await readBody(req);
        const r = await services.catalog.markAuthBlocked({ accountId: readAccountId(body), ids: body.ids });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }

      // ---------- S2：货架与小黄车（C8–C12） ----------
      if (req.method === 'POST' && p === '/api/live/probe') {
        const body = await readBody(req);
        const r = await services.cart.probeLive({ accountId: readAccountId(body) });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/live/clear') {
        const body = await readBody(req);
        const r = await services.cart.clearLive({ accountId: readAccountId(body) });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/cart/shelve') {
        const body = await readBody(req);
        const r = await services.cart.shelveItems({ accountId: readAccountId(body), ids: body.ids });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'GET' && p === '/api/cart') {
        const accountId = url.searchParams.get('account') || '';
        const r = await services.cart.readCart({ accountId });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/cart/add') {
        const body = await readBody(req);
        const r = await services.cart.addToCart({ accountId: readAccountId(body), ids: body.ids });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/cart/remove') {
        const body = await readBody(req);
        const r = await services.cart.removeFromCart({ accountId: readAccountId(body), ids: body.ids });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/cart/explain') {
        const body = await readBody(req);
        const r = await services.cart.explainItem({ accountId: readAccountId(body), relItemId: body.relItemId });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/cart/explaining') {
        const body = await readBody(req);
        const r = await services.cart.readExplaining({ accountId: readAccountId(body) });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/cart/settle') {
        const body = await readBody(req);
        const r = await services.cart.settleCart({
          accountId: readAccountId(body),
          exemptIds: body.exemptIds,
          dryRun: body.dryRun === true,
        });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      // ---------- S5：长驻任务（暂停语义 / 游标 / 恢复前对账） ----------
      if (req.method === 'GET' && p === '/api/jobs') {
        return sendJson(res, 200, { ok: true, data: { jobs: domain.jobViews() } });
      }
      if (req.method === 'POST' && p === '/api/jobs/suspend') {
        // 窗口关闭/页面卸载时的尽力而为暂停：发不出去也不会留下错误状态，
        // 真正的兜底是下次启动的异常退出对账。
        const body = await readBody(req);
        const r = await domain.suspendJobs({
          reason: 'window_closed',
          message: String(body.message || '窗口已关闭，任务已暂停；重新打开后可从断点继续'),
        });
        return sendJson(res, 200, { ok: true, data: r });
      }
      // ---------- E1/E3/E4/E6：讲解轮换 ----------
      if (req.method === 'GET' && p === '/api/rotation') {
        const accountId = url.searchParams.get('account') || '';
        return sendJson(res, 200, { ok: true, data: { view: services.rotation.rotationView(accountId) } });
      }
      if (req.method === 'POST' && p === '/api/rotation/start') {
        const body = await readBody(req);
        const r = await services.rotation.startRotation({ accountId: readAccountId(body) });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/rotation/pause') {
        const body = await readBody(req);
        const r = await services.rotation.pauseRotation({ accountId: readAccountId(body) });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/rotation/resume') {
        const body = await readBody(req);
        const r = await services.rotation.resumeRotation({ accountId: readAccountId(body) });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/rotation/stop') {
        const body = await readBody(req);
        const r = await services.rotation.stopRotation({ accountId: readAccountId(body), reason: String(body.reason || '用户停止') });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      // ---------- D 组：自动采集与自动补上架 ----------
      // 采集参数与关键词库都由服务端下发/收口：界面不自己算组数、不自己定间隔。
      if (req.method === 'GET' && p === '/api/collection') {
        const accountId = url.searchParams.get('account') || '';
        return sendJson(res, 200, {
          ok: true,
          data: {
            view: services.collection.collectionView(accountId),
            meta: services.collection.collectionMeta(),
            backlog: services.backlog.backlogView(accountId),
            backlogMeta: services.backlog.backlogMeta(),
          },
        });
      }
      if (req.method === 'POST' && p === '/api/collection/keywords/add') {
        const body = await readBody(req);
        const r = await services.collection.addKeywords({
          accountId: readAccountId(body),
          text: body.text,
          keywords: Array.isArray(body.keywords) ? body.keywords : null,
        });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/collection/keywords/remove') {
        const body = await readBody(req);
        const r = await services.collection.removeKeyword({ accountId: readAccountId(body), keyword: body.keyword });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/collection/start') {
        const body = await readBody(req);
        const r = await services.collection.startCollection({
          accountId: readAccountId(body),
          hours: body.hours === undefined ? undefined : body.hours,
          preset: body.preset === undefined ? 'off' : body.preset,
        });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/collection/pause') {
        const body = await readBody(req);
        const r = await services.collection.pauseCollection({ accountId: readAccountId(body) });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/collection/resume') {
        const body = await readBody(req);
        const r = await services.collection.resumeCollection({ accountId: readAccountId(body) });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/collection/stop') {
        const body = await readBody(req);
        const r = await services.collection.stopCollection({ accountId: readAccountId(body), reason: String(body.reason || '用户停止采集') });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/backlog/start') {
        const body = await readBody(req);
        const r = await services.backlog.startBacklog({
          accountId: readAccountId(body),
          intervalMs: body.intervalMs === undefined ? undefined : body.intervalMs,
        });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/backlog/pause') {
        const body = await readBody(req);
        const r = await services.backlog.pauseBacklog({ accountId: readAccountId(body) });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/backlog/resume') {
        const body = await readBody(req);
        const r = await services.backlog.resumeBacklog({ accountId: readAccountId(body) });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/backlog/stop') {
        const body = await readBody(req);
        const r = await services.backlog.stopBacklog({ accountId: readAccountId(body), reason: String(body.reason || '用户停止补上架') });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      // ---------- E2：整批换车（长驻任务，非幂等写最密集的一条） ----------
      if (req.method === 'GET' && p === '/api/rebatch') {
        const accountId = url.searchParams.get('account') || '';
        return sendJson(res, 200, {
          ok: true,
          data: { view: services.rebatch.rebatchView(accountId), meta: services.rebatch.rebatchMeta() },
        });
      }
      if (req.method === 'POST' && p === '/api/rebatch/start') {
        const body = await readBody(req);
        const r = await services.rebatch.startRebatch({
          accountId: readAccountId(body),
          batchSize: body.batchSize === undefined ? undefined : body.batchSize,
          batchIntervalMs: body.batchIntervalMs === undefined ? undefined : body.batchIntervalMs,
          maxCount: body.maxCount === undefined ? undefined : body.maxCount,
        });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/rebatch/pause') {
        const body = await readBody(req);
        const r = await services.rebatch.pauseRebatch({ accountId: readAccountId(body) });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/rebatch/resume') {
        const body = await readBody(req);
        const r = await services.rebatch.resumeRebatch({ accountId: readAccountId(body) });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/rebatch/stop') {
        const body = await readBody(req);
        const r = await services.rebatch.stopRebatch({ accountId: readAccountId(body), reason: String(body.reason || '用户停止换车') });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      // ---------- E5：备货（常驻；与自动补上架互斥地负责上架） ----------
      if (req.method === 'GET' && p === '/api/stock') {
        const accountId = url.searchParams.get('account') || '';
        return sendJson(res, 200, {
          ok: true,
          data: {
            view: services.stock.stockView(accountId),
            meta: services.stock.stockMeta(),
            owner: domain.shelfOwnerView(accountId),
          },
        });
      }
      if (req.method === 'POST' && p === '/api/stock/start') {
        const body = await readBody(req);
        const r = await services.stock.startStock({
          accountId: readAccountId(body),
          keyword: body.keyword,
          need: body.need === undefined ? undefined : body.need,
          intervalMs: body.intervalMs === undefined ? undefined : body.intervalMs,
        });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/stock/pause') {
        const body = await readBody(req);
        const r = await services.stock.pauseStock({ accountId: readAccountId(body) });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/stock/resume') {
        const body = await readBody(req);
        const r = await services.stock.resumeStock({
          accountId: readAccountId(body),
          keyword: body.keyword,
        });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/stock/stop') {
        const body = await readBody(req);
        const r = await services.stock.stopStock({ accountId: readAccountId(body), reason: String(body.reason || '用户停止备货') });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      // ---------- F 组：跟播互动（弹幕/回复/场控/关键词库/手填ID） ----------
      if (req.method === 'GET' && p === '/api/follow/replies') {
        const accountId = url.searchParams.get('account') || '';
        const r = services.follow.listKeywordReplies({ accountId });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/follow/replies/add') {
        const body = await readBody(req);
        const r = await services.follow.addKeywordReply({ accountId: readAccountId(body), keyword: body.keyword, replyContent: body.replyContent });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/follow/replies/import') {
        const body = await readBody(req);
        const r = await services.follow.importKeywordReplies({ accountId: readAccountId(body), text: String(body.text || '') });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/follow/replies/update') {
        const body = await readBody(req);
        const patch = {};
        if (body.keyword !== undefined) patch.keyword = body.keyword;
        if (body.replyContent !== undefined) patch.replyContent = body.replyContent;
        if (body.enabled !== undefined) patch.enabled = body.enabled;
        const r = await services.follow.updateKeywordReply({ accountId: readAccountId(body), id: body.id, ...patch });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/follow/replies/delete') {
        const body = await readBody(req);
        const r = await services.follow.deleteKeywordReply({ accountId: readAccountId(body), id: body.id });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/follow/replies/toggle') {
        const body = await readBody(req);
        const r = await services.follow.toggleKeywordReply({ accountId: readAccountId(body), id: body.id, enabled: Boolean(body.enabled) });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'GET' && p === '/api/follow/field-msgs') {
        const accountId = url.searchParams.get('account') || '';
        const r = services.follow.listFieldMsgs({ accountId });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/follow/field-msgs/save') {
        const body = await readBody(req);
        const r = await services.follow.saveFieldMsgs({ accountId: readAccountId(body), text: String(body.text || '') });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/follow/live/ensure') {
        const body = await readBody(req);
        const r = await services.accounts.ensureLiveId({ accountId: readAccountId(body), liveId: String(body.liveId || '') });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/follow/reply/manual') {
        const body = await readBody(req);
        const r = await services.follow.sendManualReply({ accountId: readAccountId(body), commentId: String(body.commentId || ''), content: String(body.content || '') });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'GET' && p === '/api/follow/danmaku') {
        const accountId = url.searchParams.get('account') || '';
        return sendJson(res, 200, { ok: true, data: services.danmaku.danmakuView(accountId) });
      }
      if (req.method === 'POST' && p === '/api/follow/danmaku/start') {
        const body = await readBody(req);
        const r = await services.danmaku.startDanmaku({ accountId: readAccountId(body) });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/follow/danmaku/pause') {
        const body = await readBody(req);
        const r = await services.danmaku.pauseDanmaku({ accountId: readAccountId(body), reason: String(body.reason || '用户暂停') });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/follow/danmaku/resume') {
        const body = await readBody(req);
        const r = await services.danmaku.resumeDanmaku({ accountId: readAccountId(body) });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/follow/danmaku/stop') {
        const body = await readBody(req);
        const r = await services.danmaku.stopDanmaku({ accountId: readAccountId(body), reason: String(body.reason || '用户停止') });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'GET' && p === '/api/follow/field-control') {
        const accountId = url.searchParams.get('account') || '';
        return sendJson(res, 200, { ok: true, data: services.follow.fieldControlView(accountId) });
      }
      if (req.method === 'POST' && p === '/api/follow/field-control/start') {
        const body = await readBody(req);
        const r = await services.follow.startFieldControl({
          accountId: readAccountId(body),
          // 只在用户真的填了值时透传；没填交给领域层用默认 15s。
          ...(body.intervalMs === undefined || body.intervalMs === '' ? {} : { intervalMs: body.intervalMs }),
        });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/follow/field-control/pause') {
        const body = await readBody(req);
        const r = await services.follow.pauseFieldControl({ accountId: readAccountId(body), reason: String(body.reason || '用户暂停') });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/follow/field-control/resume') {
        const body = await readBody(req);
        const r = await services.follow.resumeFieldControl({ accountId: readAccountId(body) });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/follow/field-control/stop') {
        const body = await readBody(req);
        const r = await services.follow.stopFieldControl({ accountId: readAccountId(body), reason: String(body.reason || '用户停止') });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      // ---------- AI 自动回复（Host 内置 MiniMax Code 订阅模型） ----------
      if (req.method === 'GET' && p === '/api/ai') {
        return sendJson(res, 200, { ok: true, data: services.ai.aiSnapshot() });
      }
      if (req.method === 'POST' && p === '/api/ai/config') {
        const body = await readBody(req);
        const r = await services.ai.aiSetConfig(body.config && typeof body.config === 'object' ? body.config : body);
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/ai/start') {
        const body = await readBody(req);
        const r = await services.ai.aiStart({ accountId: readAccountId(body) });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/ai/stop') {
        const body = await readBody(req);
        const r = await services.ai.aiStop({ reason: String(body.reason || '用户停止') });
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/ai/confirm') {
        const body = await readBody(req);
        const r = await services.ai.aiConfirm(String(body.id || ''));
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'POST' && p === '/api/ai/reject') {
        const body = await readBody(req);
        const r = await services.ai.aiReject(String(body.id || ''));
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'GET' && p === '/api/ai/models') {
        const r = await services.ai.aiModels();
        return isOk(r) ? sendJson(res, 200, { ok: true, data: r.value }) : sendFail(res, r);
      }
      if (req.method === 'GET' && p === '/api/health') {
        return sendJson(res, 200, { ok: true, data: { service: 'kuaishou-live-tool', at: Date.now() } });
      }
    } catch (e) {
      // P2-13：已知异常按契约返回；未预期异常统一 500+INTERNAL，内部日志留原文、前端不泄露。
      if (e instanceof HttpError) return rejectRequest(req, res, e);
      if (e instanceof AppError) return sendFail(res, { ok: false, error: e });
      log.error('route_unexpected_error', { path: p, error: e?.message || String(e), stack: e?.stack || '' });
      return sendJson(res, 500, { ok: false, code: 'INTERNAL', error: '服务内部异常，请查看日志后重试' });
    }
    return sendJson(res, 404, { error: 'not_found' });
  }

  const server = createServer((req, res) => {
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

  domain = new LiveAssistantDomain({
    dataDir, logger: log, emit,
    // 三个入口允许被注入：路由层回归用进程内替身跑通整链，不依赖真实账号与浏览器。
    // authorizer 注入的意义同上——不注入就会去真的启动浏览器扫码，回归里既慢又不可靠。
    authorizer: context.authorizer || null,
    launcherFactory: context.launcherFactory || (() => createLauncherSafe(log)),
    clientFactory: context.clientFactory,
    checkTimeoutMs: context.checkTimeoutMs,
    areaOverrides: context.areaOverrides || areaOverridesFromEnv(),
    explainHoldMs: context.explainHoldMs,
    explainBackoffMaxMs: context.explainBackoffMaxMs,
    explainTooFastLimit: context.explainTooFastLimit,
    rotationTimers: context.rotationTimers,
    agent: context.agent || null,
  });
  const services = domain.services;
  await services.accounts.init();

  const requestedHost = listen.host || '127.0.0.1';
  const host = requestedHost === '0.0.0.0' || requestedHost === '::' ? '127.0.0.1' : requestedHost;
  if (host !== requestedHost) log.warn('miniapp.kuaishou.host_forced_loopback', { requested: requestedHost });

  try {
    await new Promise((resolve, reject) => {
      const onError = (e) => reject(e);
      server.once('error', onError);
      server.listen(listen.port, host, () => { server.off('error', onError); resolve(); });
    });
  } catch (e) {
    try { await services.lifecycle.dispose(); } catch {}
    throw e;
  }
  log.info('miniapp.kuaishou.listening', { port: server.address()?.port });

  const delay = (ms) => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); });

  let disposePromise = null;
  const dispose = () => (disposePromise ||= (async () => {
    try { services.accounts.cancelAuthorize(); } catch {}
    signal?.removeEventListener?.('abort', onAbort);
    const closed = new Promise((resolve) => server.close(() => resolve()));
    for (const res of clients) { try { res.end(); } catch {} }
    clients.clear();
    try { server.closeIdleConnections?.(); } catch {}
    await Promise.race([Promise.all([...pending]), delay(1500)]);
    try { server.closeAllConnections?.(); } catch {}
    await Promise.race([closed, delay(500)]);
    await services.lifecycle.dispose();
    log.info('miniapp.kuaishou.disposed');
  })());
  const onAbort = () => { void dispose(); };
  signal?.addEventListener?.('abort', onAbort, { once: true });
  if (signal?.aborted) await dispose();

  return { dispose, port: server.address()?.port, domain };
}

// 本地联调：只允许把"直播助手"域指向本机替身（例如 127.0.0.1 的桩服务）。
// 默认返回空对象，生产运行时永远走官方域名；写死其他主机名是不允许的。
export function areaOverridesFromEnv(env = process.env) {
  const raw = String(env.KUAISHOU_LIVE_TOOL_API_BASE_ZS || '').trim();
  if (!raw) return {};
  let u;
  try { u = new URL(raw); } catch { return {}; }
  const local = u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]' || u.hostname === '::1';
  if (u.protocol !== 'http:' || !local) return {};
  return { zs: raw.replace(/\/+$/, '') };
}

// 启动器工厂：每次扫码授权新建一个（一次授权一个全新 profile 目录）。
// 浏览器缺失不在这里抛，交给授权流程给出"请先安装 Chrome/Edge"的可读提示。
function createLauncherSafe(log) {
  try {
    return createPlaywrightLauncher();
  } catch (e) {
    log.warn('browser_launcher_unavailable', { error: e?.message || String(e) });
    return null;
  }
}
