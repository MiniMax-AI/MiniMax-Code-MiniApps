// 定时任务指挥台 — Mini App Node runtime.
// Serves the Client page and a small JSON API. Reads come from the read-only
// store; every write is delegated to the writer (Agent + Host cron tools).

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { isValidTimeZone, nextRuns, parseCron, describeCron } from './cron.mjs';
import { createStore } from './store.mjs';
import { createWriter, WriteError } from './writer.mjs';

const BODY_LIMIT = 256 * 1024;
const ASSET_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(body);
}

function fail(response, status, code, message, extra = {}) {
  sendJson(response, status, { ok: false, error: { code, message, ...extra } });
}

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > BODY_LIMIT) throw new WriteError('BODY_TOO_LARGE', '请求内容过大');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not an object');
    }
    return parsed;
  } catch {
    throw new WriteError('INVALID_JSON', '请求内容不是有效的 JSON 对象');
  }
}

const CRON_ID_RE = /^[A-Za-z0-9_-]{8,80}$/;

function isValidTimeZoneField(value) {
  return typeof value === 'string' && isValidTimeZone(value.trim());
}

function cleanText(value) {
  return typeof value === 'string' ? value.replace(/\r\n/g, '\n').trim() : '';
}

/** Validate a create payload. Returns normalized value or throws WriteError. */
function validateCreate(body) {
  const errors = [];
  const name = cleanText(body.name);
  if (!name) errors.push({ field: 'name', message: '请填写任务名称' });
  else if (name.length > 120) errors.push({ field: 'name', message: '任务名称不能超过 120 个字符' });

  const prompt = cleanText(body.prompt);
  if (!prompt) errors.push({ field: 'prompt', message: '请填写任务指令' });
  else if (prompt.length > 8000) errors.push({ field: 'prompt', message: '任务指令不能超过 8000 个字符' });

  const mode = body.mode === 'once' ? 'once' : body.mode === 'cron' ? 'cron' : null;
  if (!mode) errors.push({ field: 'mode', message: '请选择运行方式' });

  let expression = null;
  let timezone = null;
  let atMs = null;
  if (mode === 'cron') {
    expression = cleanText(body.expression);
    const parsed = parseCron(expression);
    if (!parsed.ok) errors.push({ field: 'expression', message: parsed.error });
    timezone = cleanText(body.timezone);
    if (!isValidTimeZone(timezone)) errors.push({ field: 'timezone', message: '请选择有效的时区' });
  } else if (mode === 'once') {
    atMs = Number(body.atMs);
    if (!Number.isFinite(atMs) || atMs <= Date.now() + 20 * 1000) {
      errors.push({ field: 'atMs', message: '请选择一个未来的时间' });
    } else {
      atMs = Math.round(atMs);
    }
  }

  const sessionMode = body.sessionMode === 'dedicated' ? 'dedicated' : body.sessionMode === 'new' ? 'new' : null;
  if (!sessionMode) errors.push({ field: 'sessionMode', message: '请选择会话模式' });

  const agentName = cleanText(body.agentName);
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(agentName)) errors.push({ field: 'agentName', message: '请选择智能体' });

  let project = cleanText(body.project);
  if (project && project.length > 600) errors.push({ field: 'project', message: '项目目录过长' });
  else if (project && !(project.startsWith('/') || /^[A-Za-z]:[\\/]/.test(project))) {
    errors.push({ field: 'project', message: '项目目录必须是绝对路径' });
  }
  if (!project) project = '';

  const model = cleanText(body.model);
  if (model.length > 200) errors.push({ field: 'model', message: '模型名称过长' });

  if (errors.length > 0) {
    throw Object.assign(new WriteError('VALIDATION', errors[0].message), { field: errors[0].field, fields: errors });
  }
  return {
    name, prompt, mode, expression, timezone, atMs, sessionMode, agentName,
    project, model, enabled: body.enabled !== false,
  };
}

function validateUpdate(body, existing) {
  const out = {};
  const errors = [];
  if (body.name !== undefined) {
    const name = cleanText(body.name);
    if (!name) errors.push({ field: 'name', message: '任务名称不能为空' });
    else if (name.length > 120) errors.push({ field: 'name', message: '任务名称不能超过 120 个字符' });
    out.name = name;
  }
  if (body.prompt !== undefined) {
    const prompt = cleanText(body.prompt);
    if (!prompt) errors.push({ field: 'prompt', message: '任务指令不能为空' });
    else if (prompt.length > 8000) errors.push({ field: 'prompt', message: '任务指令不能超过 8000 个字符' });
    out.prompt = prompt;
  }
  if (body.expression !== undefined || body.timezone !== undefined) {
    if (existing.schedule.kind !== 'cron') {
      errors.push({ field: 'expression', message: '这个任务不是周期任务，排期不可修改' });
    } else {
      const expression = cleanText(body.expression ?? existing.schedule.expression ?? '');
      const timezone = cleanText(body.timezone ?? existing.schedule.timezone ?? '');
      const parsed = parseCron(expression);
      if (!parsed.ok) errors.push({ field: 'expression', message: parsed.error });
      if (!isValidTimeZone(timezone)) errors.push({ field: 'timezone', message: '请选择有效的时区' });
      out.expression = expression;
      out.timezone = timezone;
    }
  }
  if (body.project !== undefined) {
    let project = cleanText(body.project);
    if (project.length > 600) errors.push({ field: 'project', message: '项目目录过长' });
    else if (project && !(project.startsWith('/') || /^[A-Za-z]:[\\/]/.test(project))) {
      errors.push({ field: 'project', message: '项目目录必须是绝对路径' });
    }
    if (!project) project = '';
    out.project = project;
  }
  if (body.model !== undefined) {
    const model = cleanText(body.model);
    if (model.length > 200) errors.push({ field: 'model', message: '模型名称过长' });
    out.model = model;
  }
  if (errors.length > 0) {
    throw Object.assign(new WriteError('VALIDATION', errors[0].message), { field: errors[0].field, fields: errors });
  }
  return out;
}

/**
 * @param {any} context
 */
export async function start(context) {
  const clientRoot = join(context.pluginRoot, 'miniapp', 'client');
  const indexHtml = await readFile(join(clientRoot, 'index.html'), 'utf8');

  let store = null;
  let storeError = null;
  try {
    store = await createStore({ logger: context.logger });
    context.logger.info('miniapp.store.ready', { driver: store.driverName });
  } catch (error) {
    storeError = error;
    context.logger.warn('miniapp.store.unavailable', { message: String(error?.message ?? error).slice(0, 200) });
  }

  const writer = store ? createWriter(context, store, { logger: context.logger }) : null;

  let agentsCache = null;
  async function agents() {
    if (!writer) return { ok: false, agents: [], error: 'NO_STORE' };
    const now = Date.now();
    if (agentsCache && now - agentsCache.at < 60_000) return agentsCache.value;
    const value = await writer.listAgents();
    agentsCache = { at: now, value };
    return value;
  }

  function requireStore(response) {
    if (store) return true;
    fail(response, 503, 'STORE_UNAVAILABLE', '暂时无法读取 MiniMax Code 的本地任务数据，请确认应用运行正常后重试', {
      detail: String(storeError?.code ?? ''),
    });
    return false;
  }

  async function overview() {
    const snap = await store.snapshot();
    const agentList = await agents();
    return {
      ...snap,
      agents: agentList,
      write: { busy: writer.status().busy },
    };
  }

  async function handleApi(request, response, url) {
    const method = request.method ?? 'GET';
    const path = url.pathname;

    if (!requireStore(response)) return;

    if (method === 'GET' && path === '/api/overview') {
      sendJson(response, 200, await overview());
      return;
    }

    if (method === 'POST' && path === '/api/schedule/preview') {
      const body = await readBody(request);
      const kind = body.kind === 'once' ? 'once' : 'cron';
      if (kind === 'once') {
        const atMs = Number(body.atMs);
        if (!Number.isFinite(atMs)) {
          sendJson(response, 200, { ok: true, valid: false, error: '请选择日期和时间', runs: [] });
          return;
        }
        const valid = atMs > Date.now() + 20 * 1000;
        sendJson(response, 200, {
          ok: true, valid, error: valid ? null : '请选择一个未来的时间', runs: valid ? [Math.round(atMs)] : [], description: null,
        });
        return;
      }
      const expression = cleanText(body.expression);
      const timezone = cleanText(body.timezone);
      const parsed = parseCron(expression);
      if (!parsed.ok) {
        sendJson(response, 200, { ok: true, valid: false, error: parsed.error, runs: [], description: null });
        return;
      }
      if (!isValidTimeZone(timezone)) {
        sendJson(response, 200, { ok: true, valid: false, error: '请选择有效的时区', runs: [], description: null });
        return;
      }
      sendJson(response, 200, {
        ok: true,
        valid: true,
        error: null,
        description: describeCron(expression),
        runs: nextRuns(expression, timezone, Date.now(), 5),
      });
      return;
    }

    const taskMatch = path.match(/^\/api\/tasks\/([^/]+)$/);
    const actionMatch = path.match(/^\/api\/tasks\/([^/]+)\/(pause|resume)$/);

    if (method === 'GET' && taskMatch) {
      const cronId = decodeURIComponent(taskMatch[1]);
      if (!CRON_ID_RE.test(cronId)) { fail(response, 400, 'INVALID_ARGUMENTS', '任务标识无效'); return; }
      const task = await store.detail(cronId);
      if (!task) { fail(response, 404, 'NOT_FOUND', '找不到这个任务，它可能已被删除'); return; }
      sendJson(response, 200, { ok: true, now: Date.now(), task, write: { busy: writer.status().busy } });
      return;
    }

    if (method === 'POST' && path === '/api/tasks') {
      const body = await readBody(request);
      const payload = validateCreate(body);
      const result = await writer.createTask(payload);
      sendJson(response, 200, { ok: true, cronId: result.cronId });
      return;
    }

    if (method === 'PATCH' && taskMatch) {
      const cronId = decodeURIComponent(taskMatch[1]);
      if (!CRON_ID_RE.test(cronId)) { fail(response, 400, 'INVALID_ARGUMENTS', '任务标识无效'); return; }
      const existing = await store.detail(cronId);
      if (!existing) { fail(response, 404, 'NOT_FOUND', '找不到这个任务，它可能已被删除'); return; }
      const body = await readBody(request);
      const changes = validateUpdate(body, existing);
      const scheduleChanged = changes.expression !== undefined &&
        (changes.expression !== existing.schedule.expression || changes.timezone !== existing.schedule.timezone);
      const result = await writer.updateTask(cronId, {
        name: changes.name,
        prompt: changes.prompt,
        project: changes.project,
        model: changes.model,
        schedule: scheduleChanged ? { expression: changes.expression, timezone: changes.timezone } : undefined,
      });
      sendJson(response, 200, { ok: true, unchanged: !!result.unchanged });
      return;
    }

    if (method === 'POST' && actionMatch) {
      const cronId = decodeURIComponent(actionMatch[1]);
      if (!CRON_ID_RE.test(cronId)) { fail(response, 400, 'INVALID_ARGUMENTS', '任务标识无效'); return; }
      const enabled = actionMatch[2] === 'resume';
      await writer.setEnabled(cronId, enabled);
      sendJson(response, 200, { ok: true });
      return;
    }

    if (method === 'DELETE' && taskMatch) {
      const cronId = decodeURIComponent(taskMatch[1]);
      if (!CRON_ID_RE.test(cronId)) { fail(response, 400, 'INVALID_ARGUMENTS', '任务标识无效'); return; }
      await writer.deleteTask(cronId);
      sendJson(response, 200, { ok: true });
      return;
    }

    fail(response, 404, 'NOT_FOUND', '接口不存在');
  }

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    const method = request.method ?? 'GET';
    try {
      if (url.pathname === '/') {
        response.writeHead(302, { location: '/dashboard' });
        response.end();
        return;
      }
      if (method === 'GET' && url.pathname === '/dashboard') {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        response.end(indexHtml);
        return;
      }
      if (method === 'GET' && url.pathname.startsWith('/assets/')) {
        const name = url.pathname.slice('/assets/'.length);
        if (!/^[a-z0-9][a-z0-9._-]{0,60}$/i.test(name)) { sendJson(response, 404, { error: 'not_found' }); return; }
        const type = ASSET_TYPES[extname(name).toLowerCase()];
        if (!type) { sendJson(response, 404, { error: 'not_found' }); return; }
        try {
          const data = await readFile(join(clientRoot, name));
          response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
          response.end(data);
        } catch {
          sendJson(response, 404, { error: 'not_found' });
        }
        return;
      }
      if (url.pathname.startsWith('/api/')) {
        await handleApi(request, response, url);
        return;
      }
      sendJson(response, 404, { error: 'not_found' });
    } catch (error) {
      if (error && typeof error === 'object' && error.name === 'WriteError') {
        const status = error.code === 'NOT_FOUND' ? 404
          : error.code === 'WRITE_REJECTED' || error.code === 'VALIDATION' || error.code === 'INVALID_ARGUMENTS' ? 400
            : error.code === 'WRITE_UNVERIFIED' || error.code === 'WRITE_MISMATCH' ? 409
              : error.code === 'PERMISSION_DENIED' || error.code === 'NOT_PERMITTED' || error.code === 'APPROVAL_REQUIRED' ? 403
                : 400;
        sendJson(response, status, {
          ok: false,
          error: { code: error.code, message: error.message, field: error.field ?? null, detail: error.detail ?? null },
        });
        return;
      }
      context.logger.warn('miniapp.request.failed', {
        path: url.pathname,
        message: String(error?.message ?? error).slice(0, 200),
      });
      if (!response.headersSent) {
        fail(response, 500, 'INTERNAL_ERROR', '服务器处理请求时出了点问题，请稍后重试');
      } else {
        response.end();
      }
    }
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolve();
    });
  });

  let disposal;
  const dispose = () => {
    if (disposal) return disposal;
    context.signal.removeEventListener('abort', onAbort);
    disposal = new Promise((resolve) => {
      try { store?.close(); } catch { /* ignore */ }
      server.close(() => resolve());
      setTimeout(resolve, 800).unref?.();
    });
    return disposal;
  };
  const onAbort = () => { void dispose().catch(() => undefined); };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}
