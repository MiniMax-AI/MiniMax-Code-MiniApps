// Mini App 入口：HTTP 业务服务 + 定时抓取 + 托管 MCP。
// 契约：先在 context.listen 上装好路由，再让 start 返回（就绪信号）。

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';

import { Store } from './lib/store.mjs';
import { Scheduler } from './lib/scheduler.mjs';
import { Notifier } from './lib/notifier.mjs';
import { createMcpHandler } from './lib/mcp.mjs';
import { summarizeChanges } from './lib/agent.mjs';
import { defaultTargets } from './lib/seeds.mjs';
import { CATEGORIES, CATEGORY_KEYS, EXTRACT_MODES, categoryLabel, isCategory, isExtractMode } from './lib/categories.mjs';
import { bumpFixture, FIXTURE_KINDS } from './lib/fixtures.mjs';
import { nowIso, clamp, nextSeq, isSafePathSegment } from './lib/util.mjs';

const SURFACE_PATH = '/watch';
const MCP_PATH = '/mcp/web-watch';
const MAX_BODY = 512 * 1024;
// 只允许这些协议作为监控目标与 webhook，避免 file: 之类把本机文件带进来。
const TARGET_URL_SCHEMES = new Set(['http:', 'https:', 'fixture:']);
const WEBHOOK_URL_SCHEMES = new Set(['http:', 'https:']);

function urlProtocol(value) {
  try {
    return new URL(String(value)).protocol;
  } catch {
    return null;
  }
}

function hasAllowedScheme(value, schemes) {
  const protocol = urlProtocol(value);
  return protocol !== null && schemes.has(protocol);
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/**
 * 原始路径里出现点段（'.'、'..' 或它们的百分号编码形式）就拒绝。
 * URL 解析会把 %2e%2e 规范化成别的路由（'/api/snapshots/%2e%2e/settings'
 * 会变成 '/api/settings'），所以必须在规范化之前拦。
 */
function hasDotSegment(rawPath) {
  const pathOnly = String(rawPath ?? '').split('?')[0];
  for (const segment of pathOnly.split('/')) {
    let decoded = segment;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return true;
    }
    if (decoded === '.' || decoded === '..' || decoded.includes('..')) return true;
  }
  return false;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

export async function start(context) {
  const logger = context.logger;
  // 页面载荷用宿主给出的运行副本目录定位，路径保持可移植。
  const CLIENT_DIR = join(context.pluginRoot, 'miniapp', 'client');
  const store = await new Store(context.dataDir).init();
  const notifier = new Notifier({ logger });

  if (!store.settings.seeded) {
    const now = nowIso();
    for (const seed of defaultTargets()) {
      store.addTarget({
        ...seed,
        enabled: seed.enabled !== false,
        createdAt: now,
        lastCheckedAt: null,
        lastStatus: 'pending',
        lastError: null,
        lastHash: null,
        lastSnapshotId: null,
        changeCount: 0,
      });
    }
    store.settings.seeded = true;
    await store.persistTargets();
    logger.info('web-watch.seeded', { count: defaultTargets().length });
  }

  const pluginVersion = await readPluginVersion(context.pluginRoot);
  const mcpHandler = createMcpHandler({ store, context, logger, version: pluginVersion });
  const scheduler = new Scheduler({
    store,
    logger,
    concurrency: 3,
    onChange: (change) => handleChange(change),
  });

  let summarizing = false;

  async function handleChange(change) {
    notifier.broadcast('change', { change, at: nowIso() });
    const title = `[网页变更监控台] ${categoryLabel(change.category)} · ${change.targetName}`;
    const content = [
      change.diffSummary,
      `关注点：${change.headline}`,
      `时间：${change.detectedAt}`,
      `地址：${change.url}`,
    ].join('\n');

    if (store.settings.webhookUrl) {
      const result = await notifier.pushWebhook(store.settings.webhookUrl, title, content);
      logger.info('web-watch.webhook.sent', { sent: Boolean(result.sent) });
    }

    if (store.settings.autoSummarize && !summarizing) {
      summarizing = true;
      setTimeout(async () => {
        try {
          const summary = await summarizeChanges(context, {
            changes: store.listChanges({ limit: 100 }),
            hours: 24,
            logger,
          });
          store.settings.lastAutoSummary = { at: nowIso(), text: summary.text };
          await store.persistSettings();
          notifier.broadcast('summary', { summary: store.settings.lastAutoSummary, source: summary.source });
        } catch (error) {
          logger.warn('web-watch.auto_summary.failed', { error: String(error?.message ?? error) });
        } finally {
          summarizing = false;
        }
      }, 1000).unref?.();
    }
  }

  const heartbeats = new Set();
  const server = createServer((req, res) => {
    handleRequest(req, res).catch((error) => {
      logger.error('web-watch.request.failed', { error: String(error?.message ?? error) });
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
      }
      res.end(JSON.stringify({ error: 'internal_error' }));
    });
  });

  async function handleRequest(req, res) {
    const rawUrl = req.url ?? '/';
    let url;
    try {
      url = new URL(rawUrl, `http://${context.listen.host}:${context.listen.port}`);
    } catch {
      sendJson(res, 400, { error: 'invalid_url' });
      return;
    }

    // 点段一律拒绝，避免被规范化到别的路由上。
    // 判断放在解码之前：非法百分号编码在解码时会抛错，这里一并挡掉。
    if (hasDotSegment(rawUrl)) {
      sendJson(res, 404, { error: 'not_found' });
      return;
    }

    let path;
    try {
      path = decodeURIComponent(url.pathname);
    } catch {
      sendJson(res, 400, { error: 'invalid_path' });
      return;
    }

    // 托管 MCP
    if (path === MCP_PATH) {
      await mcpHandler(req, res, url);
      return;
    }

    // 页面与静态资源（按结尾匹配，兼容宿主给页面加前缀的情况）
    if (path === SURFACE_PATH || path.endsWith(SURFACE_PATH) || path === '/' || path.endsWith('/index.html')) {
      await sendFile(res, join(CLIENT_DIR, 'index.html'));
      return;
    }
    if (path.endsWith('/app.js') || path.endsWith('/styles.css')) {
      await sendFile(res, join(CLIENT_DIR, path.endsWith('.js') ? 'app.js' : 'styles.css'));
      return;
    }

    // SSE
    if (path.endsWith('/api/events')) {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      });
      res.write(`event: hello\ndata: ${JSON.stringify({ at: nowIso(), serverTime: Date.now() })}\n\n`);
      const remove = notifier.addClient(res, nextSeq());
      const heartbeat = setInterval(() => {
        try {
          res.write(': ping\n\n');
        } catch {
          /* ignore */
        }
      }, 25_000);
      heartbeat.unref?.();
      heartbeats.add(heartbeat);
      req.on('close', () => {
        clearInterval(heartbeat);
        heartbeats.delete(heartbeat);
        remove();
      });
      return;
    }

    if (path.endsWith('/api/state')) {
      const category = url.searchParams.get('category');
      const hours = Number(url.searchParams.get('hours')) > 0 ? Number(url.searchParams.get('hours')) : 24;
      const since = new Date(Date.now() - hours * 3600_000).toISOString();
      const targets = store.listTargets().map(publicTarget);
      const changes = store.listChanges({ category, since, limit: 300 }).map(publicChange);
      sendJson(res, 200, {
        serverTime: Date.now(),
        now: nowIso(),
        categories: CATEGORIES,
        extractModes: EXTRACT_MODES,
        targets,
        changes,
        settings: {
          autoSummarize: Boolean(store.settings.autoSummarize),
          desktopNotify: store.settings.desktopNotify !== false,
          webhookUrl: store.settings.webhookUrl ?? '',
          lastAutoSummary: store.settings.lastAutoSummary ?? null,
        },
        stats: scheduler.stats,
        mcpPath: MCP_PATH,
      });
      return;
    }

    if (path.endsWith('/api/categories')) {
      sendJson(res, 200, { categories: CATEGORIES, extractModes: EXTRACT_MODES });
      return;
    }

    if (path.endsWith('/api/targets') && req.method === 'POST') {
      const body = await readJson(req);
      const target = createTarget(body);
      if (!target) {
        sendJson(res, 400, { error: 'invalid_target', message: '需要 name、category 与 url' });
        return;
      }
      sendJson(res, 201, { target: publicTarget(target) });
      return;
    }

    const targetMatch = path.match(/\/api\/targets\/([^/]+)$/);
    if (targetMatch) {
      const id = targetMatch[1];
      if (req.method === 'DELETE') {
        const removed = store.removeTarget(id);
        sendJson(res, removed ? 200 : 404, { removed });
        return;
      }
      if (req.method === 'PATCH') {
        const body = await readJson(req);
        const patch = {};
        if (typeof body.name === 'string' && body.name.trim()) patch.name = body.name.trim().slice(0, 80);
        if (body.category !== undefined) {
          if (!isCategory(body.category)) {
            sendJson(res, 400, { error: 'invalid_category', message: `未知分类：${body.category}` });
            return;
          }
          patch.category = body.category;
        }
        if (body.extract !== undefined) {
          if (!isExtractMode(body.extract)) {
            sendJson(res, 400, { error: 'invalid_extract', message: `未知提取方式：${body.extract}` });
            return;
          }
          patch.extract = body.extract;
        }
        if (body.intervalSec !== undefined) {
          patch.intervalSec = clamp(Number(body.intervalSec) || 60, 15, 86400);
        }
        if (body.enabled !== undefined) patch.enabled = Boolean(body.enabled);
        if (body.url !== undefined) {
          const url = String(body.url).trim();
          if (!url) {
            sendJson(res, 400, { error: 'invalid_url', message: 'URL 不能为空' });
            return;
          }
          if (!hasAllowedScheme(url, TARGET_URL_SCHEMES)) {
            sendJson(res, 400, { error: 'invalid_url', message: '只支持 http、https 或 fixture:// 开头' });
            return;
          }
          patch.url = url;
          patch.fixture = url.startsWith('fixture://');
        }
        const target = store.updateTarget(id, patch);
        if (!target) {
          sendJson(res, 404, { error: 'not_found' });
          return;
        }
        sendJson(res, 200, { target: publicTarget(target) });
        return;
      }
      if (req.method === 'GET') {
        const target = store.getTarget(id);
        if (!target) {
          sendJson(res, 404, { error: 'not_found' });
          return;
        }
        sendJson(res, 200, { target: publicTarget(target) });
        return;
      }
    }

    const checkMatch = path.match(/\/api\/targets\/([^/]+)\/check$/);
    if (checkMatch && req.method === 'POST') {
      const target = store.getTarget(checkMatch[1]);
      if (!target) {
        sendJson(res, 404, { error: 'not_found' });
        return;
      }
      const result = await scheduler.run(target);
      sendJson(res, 200, { result: { targetId: result.targetId, changed: Boolean(result.changed) }, target: publicTarget(store.getTarget(target.id)) });
      return;
    }

    if (path.endsWith('/api/scan') && req.method === 'POST') {
      const results = await scheduler.scanAll();
      sendJson(res, 200, {
        checked: results.length,
        changed: results.filter((r) => r.changed).length,
        targets: store.listTargets().map(publicTarget),
      });
      return;
    }

    const fixtureMatch = path.match(/\/api\/fixtures\/([^/]+)\/advance$/);
    if (fixtureMatch && req.method === 'POST') {
      const kind = fixtureMatch[1];
      if (!FIXTURE_KINDS.includes(kind)) {
        sendJson(res, 404, { error: 'unknown_fixture' });
        return;
      }
      const offset = bumpFixture(kind);
      sendJson(res, 200, { kind, offset });
      return;
    }

    const changeMatch = path.match(/\/api\/changes\/([^/]+)$/);
    if (changeMatch) {
      const change = store.getChange(changeMatch[1]);
      if (!change) {
        sendJson(res, 404, { error: 'not_found' });
        return;
      }
      const prev = await store.readSnapshot(change.targetId, change.prevSnapshotId);
      const next = await store.readSnapshot(change.targetId, change.newSnapshotId);
      sendJson(res, 200, {
        change: publicChange(change),
        diff: change.diff ?? [],
        before: { snapshotId: change.prevSnapshotId, fetchedAt: prev?.fetchedAt ?? null, text: prev?.text ?? '' },
        after: { snapshotId: change.newSnapshotId, fetchedAt: next?.fetchedAt ?? null, text: next?.text ?? '' },
      });
      return;
    }

    // 按原始路径分段匹配：解码后的斜杠不能改变路由，路径段再单独校验。
    const snapshotMatch = url.pathname.match(/\/api\/snapshots\/([^/]+)\/([^/]+)$/);
    if (snapshotMatch) {
      const targetId = safeDecode(snapshotMatch[1]);
      const snapshotId = safeDecode(snapshotMatch[2]);
      if (!targetId || !snapshotId || !isSafePathSegment(targetId) || !isSafePathSegment(snapshotId)) {
        sendJson(res, 404, { error: 'not_found' });
        return;
      }
      if (url.searchParams.get('raw') === 'html') {
        const html = await store.readSnapshotHtml(targetId, snapshotId);
        sendJson(res, 200, { targetId, snapshotId, html });
        return;
      }
      const snapshot = await store.readSnapshot(targetId, snapshotId);
      if (!snapshot) {
        sendJson(res, 404, { error: 'not_found' });
        return;
      }
      sendJson(res, 200, { snapshot });
      return;
    }

    if (path.endsWith('/api/summary') && req.method === 'POST') {
      const body = await readJson(req);
      const hours = Number(body.hours) > 0 ? Number(body.hours) : 24;
      const category = body.category && body.category !== 'all' ? body.category : undefined;
      const result = await summarizeChanges(context, {
        changes: store.listChanges({ category, limit: 200 }),
        category,
        hours,
        logger,
      });
      sendJson(res, 200, {
        text: result.text,
        source: result.source,
        ok: result.ok,
        error: result.error ?? null,
        count: result.digest.count,
        at: nowIso(),
      });
      return;
    }

    if (path.endsWith('/api/settings')) {
      if (req.method === 'POST') {
        const body = await readJson(req);
        if (body.autoSummarize !== undefined) store.settings.autoSummarize = Boolean(body.autoSummarize);
        if (body.desktopNotify !== undefined) store.settings.desktopNotify = Boolean(body.desktopNotify);
        if (body.webhookUrl !== undefined) {
          const webhookUrl = String(body.webhookUrl).trim().slice(0, 500);
          if (webhookUrl && !hasAllowedScheme(webhookUrl, WEBHOOK_URL_SCHEMES)) {
            sendJson(res, 400, { error: 'invalid_webhook_url', message: 'webhook 只支持 http 或 https' });
            return;
          }
          store.settings.webhookUrl = webhookUrl;
        }
        await store.persistSettings();
      }
      sendJson(res, 200, {
        autoSummarize: Boolean(store.settings.autoSummarize),
        desktopNotify: store.settings.desktopNotify !== false,
        webhookUrl: store.settings.webhookUrl ?? '',
        lastAutoSummary: store.settings.lastAutoSummary ?? null,
      });
      return;
    }

    sendJson(res, 404, { error: 'not_found', path });
  }

  function publicTarget(target) {
    return {
      id: target.id,
      name: target.name,
      category: target.category,
      categoryLabel: categoryLabel(target.category),
      url: target.url,
      extract: target.extract ?? 'auto',
      intervalSec: target.intervalSec ?? 60,
      enabled: target.enabled !== false,
      fixture: Boolean(target.fixture ?? String(target.url ?? '').startsWith('fixture://')),
      createdAt: target.createdAt ?? null,
      lastCheckedAt: target.lastCheckedAt ?? null,
      lastStatus: target.lastStatus ?? 'pending',
      lastError: target.lastError ?? null,
      lastChangeAt: target.lastChangeAt ?? null,
      changeCount: target.changeCount ?? 0,
      lastDurationMs: target.lastDurationMs ?? null,
    };
  }

  function publicChange(change) {
    return {
      id: change.id,
      targetId: change.targetId,
      targetName: change.targetName,
      category: change.category,
      categoryLabel: categoryLabel(change.category),
      detectedAt: change.detectedAt,
      added: change.added,
      removed: change.removed,
      diffSummary: change.diffSummary,
      headline: change.headline,
      prevSnapshotId: change.prevSnapshotId,
      newSnapshotId: change.newSnapshotId,
      url: change.url,
    };
  }

  function createTarget(body) {
    const name = String(body?.name ?? '').trim().slice(0, 80);
    const url = String(body?.url ?? '').trim().slice(0, 1000);
    const category = body?.category;
    if (!name || !url || !isCategory(category)) return null;
    if (!hasAllowedScheme(url, TARGET_URL_SCHEMES)) return null;
    const extract = isExtractMode(body?.extract) ? body.extract : 'auto';
    const intervalSec = clamp(Number(body?.intervalSec) || 60, 15, 86400);
    const now = nowIso();
    return store.addTarget({
      id: `t-${Date.now().toString(36)}-${nextSeq()}`,
      name,
      category,
      url,
      extract,
      intervalSec,
      enabled: body?.enabled !== false,
      fixture: url.startsWith('fixture://'),
      createdAt: now,
      lastCheckedAt: null,
      lastStatus: 'pending',
      lastError: null,
      lastHash: null,
      lastSnapshotId: null,
      changeCount: 0,
    });
  }

  await listen(server, context.listen.host, context.listen.port);
  scheduler.start();
  logger.info('web-watch.runtime.listening', { path: SURFACE_PATH, mcp: MCP_PATH });

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    scheduler.stop();
    for (const heartbeat of heartbeats) clearInterval(heartbeat);
    heartbeats.clear();
    notifier.closeAll();
    context.signal.removeEventListener('abort', onAbort);
    // SSE 是长连接，不主动断开会挂住 close()。
    server.closeAllConnections?.();
    await close(server);
  };
  const onAbort = () => { void dispose(); };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}

/** 读取插件版本，供 MCP serverInfo 使用；读不到就退回 0.0.0。 */
async function readPluginVersion(pluginRoot) {
  for (const relative of ['.minimax-plugin/plugin.json', 'package.json']) {
    try {
      const raw = await readFile(join(pluginRoot, relative), 'utf8');
      const meta = JSON.parse(raw);
      if (typeof meta?.version === 'string' && meta.version) return meta.version;
    } catch {
      /* 换下一个来源 */
    }
  }
  return '0.0.0';
}

async function sendFile(res, file) {
  try {
    const data = await readFile(file);
    res.writeHead(200, {
      'content-type': MIME[extname(file)] ?? 'application/octet-stream',
      'cache-control': 'no-store',
    });
    res.end(data);
  } catch {
    res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'not_found' }));
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

async function readJson(req) {
  const raw = await readBody(req, MAX_BODY);
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('payload_too_large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function listen(server, host, port) {
  return new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      resolve();
    });
  });
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

export { CATEGORY_KEYS };
