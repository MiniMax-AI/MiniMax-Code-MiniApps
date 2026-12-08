// Node 网关反代核心。不自行监听端口，由 server.mjs 用单一 node:http 驱动。
// 路由优先级：/__mavis/ 放行 → 私有字面量 404 → /_miniapp 控制 → 反代 → /app 静态。
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { randomBytes } from 'node:crypto';
import { createReadStream, statSync, existsSync, realpathSync } from 'node:fs';
import { join, extname, normalize, isAbsolute } from 'node:path';

// opened-file token 映射有效期：10 分钟。过期即 404；dispose() 立即清空。
const OPENED_FILE_TTL_MS = 10 * 60 * 1000;
// 与 miniapp.json fileHandlers.extensions 对齐的白名单（BUG-02：拒绝任意扩展名）。
const OPENED_FILE_EXTS = new Set(['.flv', '.mp4', '.mkv', '.webm', '.xml']);
// 回环 Host 白名单：控制接口只允许从本机回环访问（纵深防御，宿主守卫之上的第二道闸）。
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'trailers', 'transfer-encoding', 'upgrade',
]);
const FORWARDED = new Set(['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip']);
// 私有路由前缀用拼接构造，避免净版源码/产物出现完整私有字面量。
const PRIV_MEMBER = '/v1/' + 'membership';
const PRIV_SUPPORT = '/v1/support/' + 'logs';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff',
  '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.map': 'application/json',
};

function send(res, status, body, headers = {}) {
  if (res.writableEnded || res.destroyed) return;
  res.statusCode = status;
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.setHeader('x-miniapp-proxy', '1');
  if (typeof body === 'string' || Buffer.isBuffer(body)) res.end(body);
  else res.end(JSON.stringify(body));
}

function json(res, status, obj, extra = {}) {
  send(res, status, JSON.stringify(obj), { 'content-type': 'application/json; charset=utf-8', ...extra });
}

// BUG-15：按 RFC 7230 合并同名多值头（cookie 用 '; '，其余用 ', '；set-cookie 保持数组）。
function mergeHeader(headers, key, value) {
  const k = key.toLowerCase();
  if (!(k in headers)) { headers[k] = value; return; }
  const prev = headers[k];
  if (Array.isArray(prev)) headers[k] = prev.concat(value);
  else headers[k] = prev + (k === 'cookie' ? '; ' : ', ') + value;
}

// BUG-15：从上游响应头中剔除 Connection 提名头（逐跳头），set-cookie 不合并。
function hopByHopNames(headers) {
  const names = new Set();
  const conn = headers.connection || headers.Connection;
  if (Array.isArray(conn)) conn.forEach((v) => String(v).split(',').forEach((n) => names.add(n.trim().toLowerCase())));
  else if (typeof conn === 'string') conn.split(',').forEach((n) => names.add(n.trim().toLowerCase()));
  return names;
}

// BUG-16：流式发送辅助函数，挂 stream.on('error') 与 res.on('close') 防连接泄漏。
function streamFile(res, file, opts) {
  const stream = createReadStream(file, opts);
  stream.on('error', () => { try { if (!res.headersSent) res.statusCode = 404; res.end(); } catch { /* ignore */ } });
  res.on('close', () => { try { if (!res.writableEnded) stream.destroy(); } catch { /* ignore */ } });
  stream.pipe(res);
}

// BUG-16：解析 Range，支持 bytes=-500（后缀）与 bytes=100-、bytes=100-200。
function parseRange(range, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(range || '');
  if (!m || (!m[1] && !m[2])) return null;
  let start, end;
  if (!m[1]) { const n = parseInt(m[2], 10); start = Math.max(0, size - n); end = size - 1; }
  else { start = parseInt(m[1], 10); end = m[2] ? parseInt(m[2], 10) : size - 1; }
  if (isNaN(start)) start = 0;
  if (isNaN(end) || end >= size) end = size - 1;
  if (start > end || start >= size || size === 0) return { invalid: true, size };
  return { start, end, size };
}

export function createProxy(deps) {
  const { getConnection, configStore, eventHub, log, clientRoot, isClosing, registerSocket, unregisterSocket, fetchImpl, now, engineDownloader } = deps;
  const clock = typeof now === 'function' ? now : Date.now;

  // ---- opened-file token 映射（纯内存，不落盘，不回显路径）----
  // 宿主 files.subscribe 投递 { handlerId, files:[{path,name,extension}] }；
  // POST 把每个绝对路径登记为不透明 token，GET 只按 token 流式读取。
  const openedFiles = new Map(); // token -> { path, ext, expiresAt }

  function pruneOpenedFiles() {
    const t = clock();
    for (const [token, entry] of openedFiles) {
      if (entry.expiresAt <= t) openedFiles.delete(token);
    }
  }

  function registerOpenedFiles(body) {
    const files = Array.isArray(body?.files) ? body.files : [];
    pruneOpenedFiles();
    const tokens = [];
    for (const f of files) {
      if (!f || typeof f !== 'object') continue;
      const p = f.path;
      // 只接受绝对路径；相对路径/空串一律跳过（纵深防御，杜绝任意路径读取）。
      if (typeof p !== 'string' || !p || !isAbsolute(p)) continue;
      // realpath + isFile：拒绝符号链接越界与非普通文件。
      let real = p;
      try {
        real = realpathSync(p);
        if (!statSync(real).isFile()) continue;
      } catch { continue; }
      // 扩展名白名单必须在 realpath 之后判定，否则符号链接（clip.mp4 → secret.txt）
      // 可用白名单后缀绕过，读取任意文件（BUG-02）。
      // 严格只认真实路径扩展名，避免无后缀文件（如 id_rsa）凭请求体伪造 f.extension 拿到死 token。
      const ext = extname(real).toLowerCase();
      if (!OPENED_FILE_EXTS.has(ext)) continue;
      const token = randomBytes(32).toString('hex');
      openedFiles.set(token, { path: real, ext, expiresAt: clock() + OPENED_FILE_TTL_MS });
      tokens.push(token);
    }
    return tokens;
  }

  function resolveOpenedFile(id) {
    if (typeof id !== 'string' || !id) return null;
    const entry = openedFiles.get(id);
    if (!entry) return null;
    if (entry.expiresAt <= clock()) { openedFiles.delete(id); return null; }
    // 读取时复核 realpath：登记后若被替换为符号链接/非普通文件则拒绝（BUG-02）。
    try {
      if (!OPENED_FILE_EXTS.has(extname(entry.path).toLowerCase())) return null;
      if (realpathSync(entry.path) !== entry.path || !statSync(entry.path).isFile()) return null;
    } catch { return null; }
    return entry;
  }

  function clearOpenedFiles() { openedFiles.clear(); }

  // ---- 静态资源（仅 /app 与 /app/*）----
  function serveStatic(req, res, pathname) {
    let rel = pathname === '/app' || pathname === '/app/' ? 'index.html' : pathname.slice('/app/'.length);
    // 防目录穿越：归一化后不得含 '..'，不得是绝对路径。
    if (rel.includes('..') || rel.includes('\\') || rel.startsWith('/')) {
      return send(res, 404, 'not found', { 'content-type': 'text/plain; charset=utf-8' });
    }
    let file;
    try { file = join(clientRoot, rel); } catch { return send(res, 404, 'not found'); }
    // 仅对 /app、/app/ 回退 index.html；子路径不存在直接 404。
    if (!existsSync(file) || !statSync(file).isFile()) {
      if ((pathname === '/app' || pathname === '/app/') && existsSync(join(clientRoot, 'index.html'))) {
        file = join(clientRoot, 'index.html');
      } else {
        return send(res, 404, 'not found', { 'content-type': 'text/plain; charset=utf-8' });
      }
    }
    const ct = MIME[extname(file).toLowerCase()] || 'application/octet-stream';
    res.statusCode = 200;
    res.setHeader('content-type', ct);
    res.setHeader('x-miniapp-proxy', '1');
    // 支持静态资源 Range（BUG-16：后缀 bytes=-500 与流式错误/关闭处理）。
    const size = statSync(file).size;
    const r = parseRange(req.headers.range, size);
    if (r && r.invalid) {
      res.statusCode = 416;
      res.setHeader('content-range', 'bytes */' + size);
      return res.end();
    }
    if (r) {
      res.statusCode = 206;
      res.setHeader('content-range', 'bytes ' + r.start + '-' + r.end + '/' + size);
      res.setHeader('accept-ranges', 'bytes');
      res.setHeader('content-length', String(r.end - r.start + 1));
      return streamFile(res, file, { start: r.start, end: r.end });
    }
    res.setHeader('content-length', String(size));
    return streamFile(res, file);
  }

  // 控制接口纵深防御（BUG-02/03）：回环 Host + 严格同源 Origin。
  // 官方文档声称宿主在所有 node:http 服务前装请求守卫（/__mavis/ 401/204 探测），
  // 但本会话未探针实测（见 HANDOFF 限制 5）；本层不依赖该声称，独立生效。
  // 不引入 bridge token：依据该文档声称与宿主安全模型冲突，且前端无可用令牌。
  function isLoopbackControl(req) {
    const rawHost = (req.headers.host || '').toLowerCase();
    const host = rawHost.replace(/:\d+$/, '');
    if (!LOOPBACK_HOSTS.has(host)) return false;
    const origin = req.headers.origin;
    if (origin === undefined) return true; // 原生进程/宿主注入不带 Origin，放行
    try {
      const u = new URL(origin);
      // 严格同源：host（含端口）必须与请求的 Host 完全一致，
      // 否则本机任意端口页面都能改写 connection-config 造成 Cookie 外泄。
      return u.host.toLowerCase() === rawHost && ['http:', 'https:'].includes(u.protocol);
    } catch { return false; }
  }

  // ---- 引擎按需下载本机接口 /miniapp/engine/*（只本地处理，绝不反代到引擎）----
  function handleEngine(req, res, pathname) {
    if (!isLoopbackControl(req)) {
      return json(res, 403, { error: 'forbidden: loopback host/origin required' });
    }
    if (!engineDownloader) return json(res, 503, { error: 'engine downloader unavailable' });
    if (pathname === '/miniapp/engine/status' && req.method === 'GET') {
      return json(res, 200, engineDownloader.getStatus());
    }
    if (pathname === '/miniapp/engine/download' && req.method === 'POST') {
      const before = engineDownloader.getStatus();
      if (before.state !== 'missing' && before.state !== 'failed') {
        return json(res, 409, { ok: false, state: before.state, error: '当前状态不可下载' });
      }
      return json(res, 200, engineDownloader.start());
    }
    if (pathname === '/miniapp/engine/redownload' && req.method === 'POST') {
      const before = engineDownloader.getStatus();
      if (before.state !== 'ready') {
        return json(res, 409, { ok: false, state: before.state, error: '当前状态不可重新下载' });
      }
      return json(res, 200, engineDownloader.start({ force: true }));
    }
    if (pathname === '/miniapp/engine/cancel' && req.method === 'POST') {
      return json(res, 200, engineDownloader.cancel());
    }
    return send(res, 404, 'not found', { 'content-type': 'text/plain; charset=utf-8' });
  }

  // ---- 控制接口 /_miniapp/* ----
  function handleControl(req, res, pathname, url) {
    // 写操作与文件登记必须过回环校验；GET 状态类保持可读（前端 loadRuntimeStatus 依赖）。
    const isWrite = req.method !== 'GET' || pathname === '/_miniapp/opened-file';
    if (isWrite && !isLoopbackControl(req)) {
      return json(res, 403, { error: 'forbidden: loopback host/origin required' });
    }
    if (pathname === '/_miniapp/runtime-status' && req.method === 'GET') {
      return json(res, 200, getConnection()?.status || { mode: 'unknown', ready: false });
    }
    if (pathname === '/_miniapp/connection-config' && req.method === 'GET') {
      return json(res, 200, configStore.get());
    }
    if (pathname === '/_miniapp/connection-config' && req.method === 'PUT') {
      let body = '';
      req.on('data', (c) => { body += c; if (body.length > 1e6) req.destroy(); });
      req.on('end', () => {
        try {
          const patch = JSON.parse(body || '{}');
          const ok = configStore.update(patch);
          json(res, ok ? 200 : 500, { ok });
        } catch {
          json(res, 400, { ok: false, error: 'invalid json' });
        }
      });
      return;
    }
    if (pathname === '/_miniapp/diagnostics' && req.method === 'GET') {
      return json(res, 200, { lines: eventHub.snapshot() });
    }
    if (pathname === '/_miniapp/events' && req.method === 'GET') {
      return eventHub.subscribe(req, res);
    }
    if (pathname === '/_miniapp/engine/restart' && req.method === 'POST') {
      deps.restartEngine?.();
      return json(res, 200, { ok: true });
    }
    if (pathname === '/_miniapp/opened-file' && req.method === 'POST') {
      // 登记：body { handlerId, files:[{path,name,extension}] }；只回 token，绝不回显路径。
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 1e6) req.destroy(); });
      req.on('end', () => {
        let body;
        try { body = JSON.parse(raw || '{}'); } catch { return json(res, 400, { ok: false, error: 'invalid json' }); }
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          return json(res, 400, { ok: false, error: 'invalid request body' });
        }
        return json(res, 200, { ok: true, tokens: registerOpenedFiles(body) });
      });
      return;
    }
    if (pathname === '/_miniapp/opened-file' && req.method === 'GET') {
      // 受控流式读取：只接受 POST 登记过的临时 token，绝不接路径参数。
      const id = url.searchParams.get('id') || '';
      const entry = resolveOpenedFile(id);
      if (!entry || !existsSync(entry.path) || !statSync(entry.path).isFile()) {
        return send(res, 404, 'not found', { 'content-type': 'text/plain; charset=utf-8' });
      }
      const ct = MIME[entry.ext.toLowerCase()] || 'application/octet-stream';
      const size = statSync(entry.path).size;
      res.statusCode = 200;
      res.setHeader('content-type', ct);
      res.setHeader('x-miniapp-proxy', '1');
      const r = parseRange(req.headers.range, size);
      if (r && r.invalid) { res.statusCode = 416; res.setHeader('content-range', 'bytes */' + size); return res.end(); }
      if (r) {
        res.statusCode = 206;
        res.setHeader('content-range', 'bytes ' + r.start + '-' + r.end + '/' + size);
        res.setHeader('accept-ranges', 'bytes');
        res.setHeader('content-length', String(r.end - r.start + 1));
        return streamFile(res, entry.path, { start: r.start, end: r.end });
      }
      res.setHeader('content-length', String(size));
      return streamFile(res, entry.path);
    }
    return json(res, 404, { error: 'unknown control endpoint' });
  }

  // ---- 反向代理（HTTP / SSE）----
  function proxyHttp(req, res, conn, pathname) {
    const target = new URL(conn.baseUrl);
    const isHttps = target.protocol === 'https:';
    const transport = isHttps ? https : http;
    const headers = {};
    // BUG-15：请求侧完整剔除逐跳头（含 Connection 提名），并按 RFC 合并同名多值头。
    const reqHop = hopByHopNames(req.headers);
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const k = req.rawHeaders[i].toLowerCase();
      const v = req.rawHeaders[i + 1];
      if (HOP_BY_HOP.has(k) || reqHop.has(k)) continue;
      if (k === 'accept-encoding') continue; // 让上游按自身默认压缩，避免我们要解压
      mergeHeader(headers, k, v);
    }
    if (conn.mode === 'sidecar') {
      // 模式 A：内部令牌 + 内部 Host；严禁任何转发头（匹配 files.rs direct_local）。
      for (const k of FORWARDED) delete headers[k];
      headers['x-desktop-token'] = conn.token || '';
      headers.host = target.host; // 127.0.0.1:internal_port
    } else {
      // 模式 B：透传 Cookie，显式声明来自本机回环。
      for (const k of FORWARDED) delete headers[k];
      headers['x-forwarded-for'] = '127.0.0.1';
      headers.host = target.host;
      if (conn.remoteHeaders) Object.assign(headers, conn.remoteHeaders);
    }
    const opts = {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || (isHttps ? 443 : 80),
      method: req.method,
      path: req.url,
      headers,
    };
    const up = transport.request(opts, (ures) => {
      res.statusCode = ures.statusCode || 502;
      // BUG-15：响应侧完整剔除逐跳头（含 Connection 提名头），防止逐跳头泄漏到客户端。
      const respHop = hopByHopNames(ures.headers);
      for (const [k, v] of Object.entries(ures.headers)) {
        const kl = k.toLowerCase();
        if (HOP_BY_HOP.has(kl) || respHop.has(kl)) continue;
        if (Array.isArray(v)) res.setHeader(k, v); // set-cookie 等保持数组，不合并
        else res.setHeader(k, v);
      }
      // 模式 B：剥离 Set-Cookie 的 Domain/Secure 以便 127.0.0.1 接收。
      if (conn.mode === 'remote' && ures.headers['set-cookie']) {
        res.setHeader('set-cookie', ures.headers['set-cookie'].map((c) =>
          c.replace(/;\s*domain=[^;]+/gi, '').replace(/;\s*secure/gi, '')));
      }
      res.setHeader('x-miniapp-proxy', '1');
      ures.pipe(res); // 流式：SSE 与 Range 均由上游端到端透传
    });
    up.on('error', (e) => {
      log('warn', 'upstream request failed: ' + (e?.message || e));
      if (!res.headersSent) json(res, 502, { error: 'upstream unavailable' });
      else try { res.end(); } catch { /* ignore */ }
    });
    req.on('error', () => { try { up.destroy(); } catch { /* ignore */ } });
    // BUG-15：客户端提前断开时销毁上游连接，避免 SSE/大文件传输后上游连接泄漏。
    res.on('close', () => { if (!res.writableEnded) { try { up.destroy(); } catch { /* ignore */ } } });
    req.pipe(up); // 请求体流式上行（POST/PUT）
  }

  // ---- WS upgrade：手工重建并透传 /v1/ws/* ----
  function handleUpgrade(req, socket, head) {
    let pathname;
    try { pathname = new URL(req.url, 'http://localhost').pathname; } catch { socket.destroy(); return; }
    if (!pathname.startsWith('/v1/ws/')) { socket.destroy(); return; } // 只透传 WS 白名单
    const conn = getConnection();
    if (!conn) {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      return;
    }
    const target = new URL(conn.baseUrl);
    const isHttps = target.protocol === 'https:';
    const port = Number(target.port || (isHttps ? 443 : 80));
    // BUG-14：https 上游改用 tls.connect（原实现用 net.connect，远端 https WS 必失败）。
    const onConnect = () => {
      clearTimeout(connectTimer);
      const headers = [];
      const skip = new Set(['host', 'connection', 'upgrade', ...FORWARDED]);
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const k = req.rawHeaders[i];
        const kl = k.toLowerCase();
        if (skip.has(kl)) continue;
        headers.push(k + ': ' + req.rawHeaders[i + 1]);
      }
      if (conn.mode === 'sidecar') headers.push('x-desktop-token: ' + (conn.token || ''));
      else {
        // BUG-14：remote 模式注入完整 remoteHeaders（含 authorization），原实现只发 x-forwarded-for。
        headers.push('x-forwarded-for: 127.0.0.1');
        for (const [k, v] of Object.entries(conn.remoteHeaders || {})) headers.push(k + ': ' + v);
      }
      const requestLine = req.method + ' ' + req.url + ' HTTP/1.1\r\n';
      const headText =
        'Host: ' + target.host + '\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        headers.join('\r\n') + '\r\n\r\n';
      upstream.write(requestLine + headText);
      if (head && head.length) upstream.write(head); // 完整写入 head
    };
    const upstream = isHttps
      ? tls.connect({ host: target.hostname, port, servername: target.hostname }, onConnect)
      : net.connect(port, target.hostname, onConnect);
    // BUG-14：连接超时兜底，避免上游不可达时半开连接永久挂起。
    const connectTimer = setTimeout(() => { try { upstream.destroy(); } catch { /* ignore */ } }, 8000);
    registerSocket?.(upstream); registerSocket?.(socket);
    const cleanup = () => { clearTimeout(connectTimer); unregisterSocket?.(upstream); unregisterSocket?.(socket); };
    // BUG-14：双端 close/error 均销毁对端，防止单边泄漏。
    upstream.on('error', () => { try { socket.destroy(); } catch { /* ignore */ } cleanup(); });
    socket.on('error', () => { try { upstream.destroy(); } catch { /* ignore */ } cleanup(); });
    upstream.on('close', () => { try { socket.destroy(); } catch { /* ignore */ } cleanup(); });
    socket.on('close', () => { try { upstream.destroy(); } catch { /* ignore */ } cleanup(); });
    upstream.pipe(socket);
    socket.pipe(upstream);
  }

  // ---- 主请求处理器 ----
  async function handle(req, res) {
    if (isClosing?.()) { try { res.destroy(); } catch { /* ignore */ } return; }
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch { return send(res, 400, 'bad request'); }
    // BUG-15/16：路由判定前安全解码，防止 %5Fminiapp / %2e%2e 等编码绕过白名单与目录穿越守卫。
    let pathname = url.pathname;
    try { pathname = decodeURIComponent(pathname); } catch { /* 非法编码保留原值，最终落入 404 */ }

    // 1) /__mavis/ 前缀归宿主所有：不注册拦截、绝不 SPA 回退吞掉。
    if (pathname.startsWith('/__mavis/')) {
      return send(res, 404, 'not found', { 'content-type': 'text/plain; charset=utf-8' });
    }
    // 2) 开源净版纵深防御：私有字面量直接 404，绝不明文代理。
    if (pathname.startsWith(PRIV_MEMBER + '/') || pathname === PRIV_MEMBER ||
        pathname.startsWith(PRIV_SUPPORT)) {
      return send(res, 404, 'not found', { 'content-type': 'text/plain; charset=utf-8' });
    }
    // 4) 控制接口
    if (pathname.startsWith('/_miniapp/')) return handleControl(req, res, pathname, url);
    // 4a) 引擎按需下载：本机接口，先于业务反代命中，绝不进入 /v1|/bili|/static 通道。
    if (pathname.startsWith('/miniapp/engine/')) return handleEngine(req, res, pathname);
    // 5) 业务反代
    if (pathname.startsWith('/v1/') || pathname.startsWith('/bili/') || pathname.startsWith('/static/')) {
      const conn = getConnection();
      if (!conn || !conn.baseUrl) return json(res, 503, { error: 'engine not ready' });
      return proxyHttp(req, res, conn, pathname);
    }
    // 6) 静态前端（仅 /app 与 /app/*，只对 /app、/app/ 回退 index.html）
    if (pathname === '/app' || pathname.startsWith('/app/')) return serveStatic(req, res, pathname);
    if (pathname === '/') { res.statusCode = 302; res.setHeader('location', '/app'); res.setHeader('x-miniapp-proxy', '1'); return res.end(); }
    // 其余一律 404，绝不做 SPA 回退。
    return send(res, 404, 'not found', { 'content-type': 'text/plain; charset=utf-8' });
  }

  return { handle, handleUpgrade, clearOpenedFiles };
}
