/**
 * 夜蹬之王 · Mini App 运行时入口（纯 Node，无第三方依赖）。
 *
 * 三件事：
 *   1. 在宿主分配的 context.listen 端口上提供面板与 /api/*；
 *   2. 在 /mcp/credit-cycler 上实现托管的 Streamable HTTP MCP；
 *   3. 返回 dispose()，2 秒内收尾。
 *
 * 夜间守护不在这里：Mini App 的服务随客户端启停，客户端重启后要重新打开一次。
 * 持续监控由系统计划任务跑 `node tools/cycler.mjs once`，面板只读同一份状态文件。
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dataFiles } from './lib/paths.mjs';
import { createQuotaReader } from './lib/quota.mjs';
import { createLeaseClient } from './lib/authlease.mjs';
import { createResetCardClient } from './lib/resetcard.mjs';
import { createDispatcher } from './lib/dispatch.mjs';
import { ServiceError, createService } from './lib/service.mjs';
import { WRITABLE_KEYS } from './lib/config.mjs';
import { createMcpHandler } from './mcp.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLIENT_DIR = join(HERE, '..', 'client');
const SURFACE_PATH = '/credit-cycler';
const MCP_PATH = '/mcp/credit-cycler';
const MAX_BODY = 1_000_000;

const STATIC_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/logo.png': ['logo.png', 'image/png'],
};

function stripSurfacePrefix(pathname) {
  for (const prefix of [SURFACE_PATH, '/miniapp']) {
    if (pathname === prefix) return '/';
    if (pathname.startsWith(`${prefix}/`)) return pathname.slice(prefix.length);
  }
  return pathname || '/';
}

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
  });
  res.end(body);
}

/** 只接受白名单里的配置键，executor 命令永远不来自页面。 */
function pickConfigChanges(body) {
  const source = body && typeof body.config === 'object' && body.config !== null ? body.config : body;
  const changes = {};
  for (const [key, value] of Object.entries(source ?? {})) {
    if (WRITABLE_KEYS.includes(key)) changes[key] = value;
    else throw new ServiceError('CONFIG_KEY_REJECTED', `未知或不可写入的配置项：${key}`, 400);
  }
  if (Object.keys(changes).length === 0) throw new ServiceError('BAD_REQUEST', '没有提供任何可写入的配置项', 400);
  return changes;
}

function matchTaskRoute(pathname) {
  const prefix = '/api/tasks/';
  if (!pathname.startsWith(prefix)) return null;
  const parts = pathname.slice(prefix.length).split('/');
  if (parts.length > 2 || !parts[0]) return null;
  return { id: parts[0], action: parts[1] ?? null };
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new ServiceError('BAD_REQUEST', '路径参数无法解码', 400);
  }
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new ServiceError('BAD_REQUEST', '请求体超过 1MB 上限', 400);
    chunks.push(chunk);
  }
  if (chunks.length === 0) return undefined;
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (raw === '') return undefined;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new ServiceError('BAD_REQUEST', `请求体不是合法 JSON：${error.message}`, 400);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ServiceError('BAD_REQUEST', '请求体必须是 JSON 对象', 400);
  }
  return parsed;
}

/**
 * @param {any} context 宿主注入的运行时上下文
 * @param {object} [deps] 仅供测试注入：files / quotaReader / runner / dispatcher / sessions / probe
 *   （宿主只调用 start(context)；不传 deps 时行为与线上完全一致）
 */
export async function start(context, deps = {}) {
  const logger = context?.logger;
  const quotaReader = deps.quotaReader ?? createQuotaReader({ logger });
  // 重置卡通道：借宿主的短期令牌去官方列卡 / 核销。构造时不碰磁盘与网络，
  // 真正用到时才去读宿主的能力文件。
  const cardClient = deps.cardClient ?? createResetCardClient({ leaseClient: createLeaseClient() });
  const service = createService({
    files: deps.files ?? dataFiles(),
    quotaReader,
    cardClient,
    runner: deps.runner,
    dispatcher: 'dispatcher' in deps ? deps.dispatcher : createDispatcher({ context }),
    sessions: 'sessions' in deps ? deps.sessions : () => context.session.list(),
    source: 'panel',
  });
  const handleMcp = createMcpHandler({ service });

  function sendError(res, error) {
    const code = error?.code;
    if (error instanceof ServiceError) {
      return sendJson(res, error.status, { ok: false, code: error.code, error: service.mask(error.message) });
    }
    if (code === 'LOCK_BUSY') return sendJson(res, 409, { ok: false, code, error: service.mask(error.message) });
    if (code === 'NOT_FOUND') return sendJson(res, 404, { ok: false, code, error: service.mask(error.message) });
    if (code === 'BAD_STATE' || code === 'CONFIG_BROKEN' || code === 'TASKS_BROKEN' || code === 'QUOTA_UNAVAILABLE') {
      return sendJson(res, 409, { ok: false, code, error: service.mask(error.message) });
    }
    if (code === 'CONFIG_INVALID' || code === 'CONFIG_KEY_REJECTED' || code === 'BAD_REQUEST') {
      return sendJson(res, 400, { ok: false, code, error: service.mask(error.message) });
    }
    if (error?.name === 'LedgerError') return sendJson(res, 400, { ok: false, code: 'LEDGER_INVALID', error: service.mask(error.message) });
    // 5xx 不把内部细节透给页面，只在宿主日志里留一个错误码。
    try {
      logger?.error?.('request.failed', { code: code ? String(code) : 'unknown' });
    } catch {
      /* 日志失败不影响响应 */
    }
    return sendJson(res, 500, { ok: false, code: 'INTERNAL', error: '服务内部错误' });
  }

  async function listSessions() {
    if (context.capabilities && !context.capabilities.has('session.list')) {
      throw new ServiceError('SESSION_LIST_UNAVAILABLE', '当前宿主不支持读取会话列表', 501);
    }
    try {
      return await service.listSessions();
    } catch (error) {
      const code = error?.code;
      if (code === 'PERMISSION_DENIED') {
        throw new ServiceError(
          'PERMISSION_DENIED',
          '读取会话的权限已关闭。到 插件设置 → 夜蹬之王 → 权限 里打开「读取会话」后重试。',
          403,
        );
      }
      if (code === 'NOT_PERMITTED') {
        throw new ServiceError('NOT_PERMITTED', '宿主拒绝了会话列表请求（未声明该权限或当前不可用）。', 403);
      }
      throw error;
    }
  }

  function notFound(pathname) {
    return new ServiceError('NOT_FOUND', `未知接口：${pathname}`, 404);
  }

  async function handleApi(req, res, pathname, url) {
    const method = req.method ?? 'GET';
    if (method === 'GET') {
      if (pathname === '/api/state') return sendJson(res, 200, { ok: true, data: service.status() });
      if (pathname === '/api/journal') {
        return sendJson(res, 200, { ok: true, data: service.journalTail(url.searchParams.get('limit') ?? 80) });
      }
      if (pathname === '/api/ledger') return sendJson(res, 200, { ok: true, data: service.getLedger() });
      if (pathname === '/api/cards') {
        const result = await service.listUpstreamCards();
        return sendJson(res, result.ok ? 200 : 502, { ok: result.ok, data: result, error: result.error });
      }
      if (pathname === '/api/sessions') return sendJson(res, 200, { ok: true, data: { sessions: await listSessions() } });
      throw notFound(pathname);
    }
    if (method !== 'POST' && method !== 'DELETE') {
      throw new ServiceError('BAD_REQUEST', `不支持的方法：${method}`, 400);
    }

    const taskRoute = matchTaskRoute(pathname);
    if (taskRoute) {
      const id = safeDecode(taskRoute.id);
      if (method === 'DELETE' && !taskRoute.action) {
        await service.removeTask(id);
        return sendJson(res, 200, { ok: true, data: service.status() });
      }
      if (method === 'POST' && taskRoute.action === 'run') {
        const result = await service.runTask(id);
        return sendJson(res, 200, { ok: true, data: { result, state: service.status() } });
      }
      if (method === 'POST' && taskRoute.action === 'cancel') {
        await service.cancelTask(id);
        return sendJson(res, 200, { ok: true, data: service.status() });
      }
      if (method === 'POST' && taskRoute.action === 'edit') {
        const body = (await readJsonBody(req)) ?? {};
        await service.updateTask(id, body);
        return sendJson(res, 200, { ok: true, data: service.status() });
      }
      throw notFound(pathname);
    }

    if (method !== 'POST') throw notFound(pathname);
    const rawBody = await readJsonBody(req);
    const body = rawBody ?? {};
    switch (pathname) {
      case '/api/sweep': {
        const report = await service.sweep({ source: 'panel' });
        return sendJson(res, 200, { ok: true, data: { report, state: service.status() } });
      }
      case '/api/config':
        await service.setConfig(pickConfigChanges(body));
        return sendJson(res, 200, { ok: true, data: service.status() });
      case '/api/ledger':
        await service.setLedger(body.ledger ?? body);
        return sendJson(res, 200, { ok: true, data: service.status() });
      case '/api/tasks':
        await service.addTask(body);
        return sendJson(res, 200, { ok: true, data: service.status() });
      case '/api/auto/arm': {
        // 必须带一个 JSON 对象体：空体的 POST（比如某个网页顺手打过来的）
        // 不该能把不可撤销的自动核销打开。
        if (rawBody == null) {
          throw new ServiceError('BAD_REQUEST', '打开自动核销需要带一个 JSON 对象体', 400);
        }
        await service.armAutoSpend({ hours: rawBody.hours });
        return sendJson(res, 200, { ok: true, data: service.status() });
      }
      case '/api/auto/disarm':
        await service.disarmAutoSpend();
        return sendJson(res, 200, { ok: true, data: service.status() });
      case '/api/reset/approve': {
        const result = await service.approveReset();
        return sendJson(res, 200, { ok: true, data: { result, state: service.status() } });
      }
      case '/api/reset/dismiss':
        await service.dismissReset();
        return sendJson(res, 200, { ok: true, data: service.status() });
      case '/api/cards/sync': {
        const result = await service.syncCards({ force: true });
        return sendJson(res, result.ok ? 200 : 502, {
          ok: result.ok,
          data: { result, state: service.status() },
          error: result.error,
        });
      }
      default:
        throw notFound(pathname);
    }
  }

  const server = createServer((req, res) => {
    (async () => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host || '127.0.0.1'}`);
      const pathname = stripSurfacePrefix(url.pathname);

      if (pathname === MCP_PATH) {
        const body = req.method === 'POST' ? await readJsonBody(req) : undefined;
        await handleMcp(req, res, body);
        return;
      }

      const staticHit = STATIC_FILES[pathname];
      if (staticHit && (req.method === 'GET' || req.method === 'HEAD')) {
        const body = await readFile(join(CLIENT_DIR, staticHit[0]));
        res.writeHead(200, {
          'content-type': staticHit[1],
          'content-length': body.length,
          'cache-control': 'no-store',
        });
        res.end(req.method === 'HEAD' ? undefined : body);
        return;
      }

      if (pathname.startsWith('/api/')) {
        await handleApi(req, res, pathname, url);
        return;
      }

      if (pathname === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }

      throw new ServiceError('NOT_FOUND', `未知路由：${pathname}`, 404);
    })().catch((error) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      sendError(res, error);
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', reject);
      resolve(undefined);
    });
  });

  logger?.info?.('credit_cycler.listening', { host: context.listen.host, port: context.listen.port });

  let timer = null;
  let firstTick = null;
  let disposed = false;
  const probeEnabled = deps.probe !== false;

  /**
   * 探针定时器：时间由程序自己算（5 小时窗口刷新、任务重试、夜间窗口开始、周窗口刷新、
   * 重置冷却结束），pollSeconds 只是兜底上限。额度封顶时不会有任何 Agent 参与。
   */
  function schedule() {
    if (disposed || !probeEnabled) return;
    if (timer) clearTimeout(timer);
    timer = null;
    let probe;
    try {
      probe = service.nextProbe();
    } catch {
      probe = { atMs: Date.now() + 60_000, reason: '例行轮询' };
    }
    const delay = Math.min(Math.max(1000, probe.atMs - Date.now()), 2_147_483_647);
    timer = setTimeout(() => {
      timer = null;
      void service
        .sweep({ source: 'probe' })
        .catch((error) => {
          try {
            logger?.warn?.('probe.failed', { code: String(error?.code ?? 'unknown') });
          } catch {
            /* 日志失败不影响调度 */
          }
        })
        .finally(() => {
          schedule();
        });
    }, delay);
  }

  if (probeEnabled) firstTick = setTimeout(() => {
    void service
      .sweep({ source: 'probe' })
      .catch((error) => {
        try {
          logger?.warn?.('probe.failed', { code: String(error?.code ?? 'unknown') });
        } catch {
          /* 日志失败不影响调度 */
        }
      })
      .finally(() => {
        schedule();
      });
  }, 500);

  let disposal;
  const dispose = () => {
    if (disposal) return disposal;
    disposed = true;
    if (timer) clearTimeout(timer);
    if (firstTick) clearTimeout(firstTick);
    quotaReader.dispose?.();
    context.signal?.removeEventListener?.('abort', onAbort);
    // 宿主只给 2 秒：close() 会等 keep-alive 连接自己断，所以同时把在用连接一起关掉
    disposal = new Promise((resolve) => {
      server.close(() => resolve(undefined));
      server.closeAllConnections?.();
    });
    return disposal;
  };
  const onAbort = () => {
    void dispose();
  };
  context.signal?.addEventListener?.('abort', onAbort, { once: true });
  if (context.signal?.aborted) await dispose();

  return { dispose };
}
