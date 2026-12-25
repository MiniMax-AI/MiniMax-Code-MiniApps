// Mini App 入口：HTTP 路由 + 审计编排。状态随时落盘到 dataDir，进程被回收后可恢复。
import { isUtf8 } from 'node:buffer';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { Auditor } from './auditor.mjs';
import { markdownReport } from './report.mjs';
import { isExplicitModel, MODEL_STAGES } from './model-selection.mjs';

const isAuditId = (value) => typeof value === 'string' && /^[a-f0-9]{12}(?:-[a-z0-9]{4,8})?$/.test(value);

function validLaunchModels({ model, models }) {
  const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  const validModel = (value) => value === null || isExplicitModel(value);
  return (model === undefined || validModel(model)) &&
    (models == null || (object(models) && Object.entries(models).every(([stage, value]) =>
      MODEL_STAGES.includes(stage) && validModel(value))));
}

export async function start(context) {
  const checkStartup = () => {
    if (context.signal.aborted) throw new DOMException('Mini App startup was cancelled', 'AbortError');
  };
  checkStartup();
  const clientEntry = await readFile(join(context.pluginRoot, 'miniapp/client/index.html'));
  checkStartup();
  const auditor = new Auditor({ dataDir: context.dataDir, agent: context.agent, logger: context.logger });

  const streams = new Set();
  const server = createServer(async (req, res) => {
    res.setHeader('cache-control', 'no-store');
    const disconnected = () => res.destroyed || res.writableEnded || res.socket?.destroyed;
    const json = (code, body) => {
      if (disconnected()) return;
      const payload = JSON.stringify(body);
      res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
      res.end(payload);
    };
    try {
      let url;
      try { url = new URL(req.url ?? '/', 'http://miniapp.local'); }
      catch { return json(400, { error: 'invalid_url' }); }
      const route = req.method + ' ' + url.pathname;
      if (req.method === 'GET' && url.pathname === '/dashboard') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(clientEntry);
        return;
      }
      if (route === 'DELETE /api/audits') return json(200, { deleted: await auditor.deleteAudit(String(url.searchParams.get('id') ?? '')) });
      if (route === 'GET /api/audits/export') {
        const id = String(url.searchParams.get('id') ?? '');
        const format = url.searchParams.get('format');
        if (!['markdown', 'json'].includes(format)) return json(400, { error: 'invalid_format' });
        const s = await auditor.snapshot(id);
        if (!s.id) return json(404, { error: 'audit_not_found' });
        const payload = format === 'json' ? JSON.stringify(s, null, 2) : markdownReport(s, { snapshotInspection: s.inspection });
        const ext = format === 'json' ? 'json' : 'md';
        res.writeHead(200, { 'content-type': format === 'json' ? 'application/json; charset=utf-8' : 'text/markdown; charset=utf-8', 'content-disposition': 'attachment; filename="fiora-' + id + '.' + ext + '"' });
        res.end(payload);
        return;
      }
      if (route === 'GET /api/audits') {
        const q = url.searchParams.get('q');
        const page = url.searchParams.get('page');
        const pageSize = url.searchParams.get('pageSize');
        if (q !== null || page !== null || pageSize !== null) {
          return json(200, await auditor.listAuditPage({ q, page, pageSize }));
        }
        return json(200, await auditor.listAudits());
      }
      if (route === 'POST /api/estimate') {
        const body = await readBody(req);
        return json(200, await auditor.estimate(body.root));
      }
      if (route === 'POST /api/audits') {
        const body = await readBody(req);
        if (Object.hasOwn(body, 'resumeId') && !isAuditId(body.resumeId)) {
          return json(400, { error: 'invalid_audit_id', message: '续跑需要有效的审计记录编号。' });
        }
        if ((Object.hasOwn(body, 'restart') && typeof body.restart !== 'boolean') || (body.restart && body.resumeId)) {
          return json(400, { error: 'invalid_audit_action', message: '重新审计与续跑不能同时指定，restart 必须是布尔值。' });
        }
        if (!validLaunchModels(body)) {
          return json(400, { error: 'invalid_model_configuration', message: '模型配置格式无效，审计未启动。请重新选择模型或使用默认配置。' });
        }
        return json(200, await auditor.start(body.root, body.model ?? null, { restart: body.restart ?? false, resumeId: body.resumeId ?? null, models: body.models ?? null }));
      }
      if (route === 'GET /api/audits/state') {
        const state = await auditor.snapshot(String(url.searchParams.get('id') ?? ''), { includeLiveProgress: true });
        return state.id ? json(200, state) : json(404, { error: 'audit_not_found' });
      }
      if (route === 'POST /api/audits/stop') {
        const body = await readBody(req);
        return json(200, { stopped: await auditor.stop(String(body.id ?? '')) });
      }
      if (route === 'POST /api/audits/permission') {
        const body = await readBody(req);
        const decision = String(body.decision ?? '');
        if (!['allowOnce', 'deny'].includes(decision)) return json(400, { error: 'invalid_permission_decision' });
        if (!isAuditId(body.id)) return json(400, { error: 'invalid_audit_id' });
        const resolved = auditor.resolvePermission(String(body.id), String(body.sessionId ?? ''), String(body.requestId ?? ''), decision);
        return resolved ? json(200, { resolved: true }) : json(404, { error: 'permission_not_found' });
      }
      if (route === 'GET /api/audits/events') {
        const id = url.searchParams.get('id');
        if (!isAuditId(id)) return json(400, { error: 'invalid_audit_id' });
        return await auditor.admit(async () => {
          if (disconnected()) return;
          const ledger = await auditor.openLedger(id);
          if (disconnected()) return;
          if (auditor.closing) throw new Error('audit_service_closing');
          if (!ledger.state) return json(404, { error: 'audit_not_found' });
          sse(res, auditor, id, streams);
        });
      }
      json(404, { error: 'not_found' });
    } catch (e) {
      if (disconnected() || (!req.complete && req.destroyed)) return;
      if (res.headersSent) { res.destroy(); return; }
      const code = e?.message;
      const statuses = { audit_running: 409, audit_not_found: 404, invalid_audit_id: 400, invalid_json: 400, body_too_large: 413, invalid_repository_root: 400, no_supported_source_files: 422, repository_unreadable: 403, audit_service_closing: 503, audit_corrupt: 409, audit_already_exists: 409, audit_unreadable: 500, audit_cancellation_not_saved: 500, audit_resume_pause_not_restored: 500 };
      const messages = { invalid_repository_root: '请输入一个存在的绝对目录路径。', repository_unreadable: '无法读取该目录，请检查访问权限。', no_supported_source_files: '在当前扫描范围内未找到受支持的源文件，未启动审计。', audit_corrupt: '审计账本损坏或版本不兼容，已保留原文件。', audit_unreadable: '无法读取审计账本，请检查访问权限。', audit_cancellation_not_saved: '取消状态未能保存；即使当前任务已中断，重启后仍可能自动续跑。', audit_resume_pause_not_restored: '服务关闭时未能恢复原暂停或阻塞状态；重启后该审计可能自动续跑。' };
      if (Object.hasOwn(statuses, code)) return json(statuses[code], { error: code, ...(messages[code] ? { message: messages[code] } : {}) });
      return json(500, { error: 'internal' });
    }
  });

  const sockets = new Set();
  server.on('connection', (s) => { sockets.add(s); s.once('close', () => sockets.delete(s)); });

  await new Promise((resolve, reject) => {
    const onError = (e) => reject(e);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => { server.off('error', onError); resolve(); });
  });

  let disposal;
  const dispose = () => {
    if (disposal) return disposal;
    context.signal.removeEventListener('abort', onAbort);
    const auditShutdown = auditor.shutdown();
    const httpShutdown = new Promise((resolve) => {
      server.close(() => resolve());
      for (const close of streams) close();
      for (const s of sockets) s.destroy();
    });
    disposal = Promise.all([httpShutdown, auditShutdown]).then(() => {});
    return disposal;
  };
  const onAbort = () => { void dispose(); };
  context.signal.addEventListener('abort', onAbort, { once: true });
  try {
    checkStartup();
    context.logger.info('fiora.listening');
    checkStartup();
  } catch (error) {
    await dispose();
    throw error;
  }
  // 进程启动后恢复已受理且未被用户暂停的任务。
  auditor.resumeAll().then((ids) => {
    if (!auditor.closing && ids.length) context.logger.info('fiora.resumed', { count: ids.length });
  })
    .catch(() => { if (!auditor.closing) context.logger.warn?.('fiora.resume-failed'); });
  return { dispose, address: server.address() };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      if (size > 1_000_000) return;
      size += chunk.length;
      if (size > 1_000_000) { chunks.length = 0; reject(new Error('body_too_large')); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (size > 1_000_000) return;
      try {
        const bytes = Buffer.concat(chunks, size);
        if (!isUtf8(bytes)) throw new Error('invalid_utf8');
        const value = JSON.parse(bytes.toString('utf8'));
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
        resolve(value);
      } catch { reject(new Error('invalid_json')); }
    });
    req.on('error', (error) => { chunks.length = 0; reject(error); });
    req.once('close', () => {
      if (!req.complete) { chunks.length = 0; reject(new Error('request_disconnected')); }
    });
  });
}

function sse(res, auditor, id, streams) {
  res.writeHead(200, { 'content-type': 'text/event-stream', connection: 'keep-alive' });
  const off = auditor.onEvent(id, (ev) => {
    if (res.destroyed || res.writableEnded) return;
    if (ev.type === 'deleted') {
      release();
      res.end('data: ' + JSON.stringify(ev) + '\n\n');
      return;
    }
    // The client polls snapshots and can reconnect; do not buffer events for a stalled client.
    if (!res.write('data: ' + JSON.stringify(ev) + '\n\n')) res.destroy();
  });
  const release = () => { if (streams.delete(close)) off(); };
  const close = () => { release(); res.destroy(); };
  streams.add(close);
  res.once('close', release);
  res.write('event: ready\ndata: {}\n\n');
}
