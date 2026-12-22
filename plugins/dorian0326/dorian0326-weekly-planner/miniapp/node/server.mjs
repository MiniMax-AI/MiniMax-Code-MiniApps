// @ts-check
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { createStore, isIsoDate, MAX_NOTE, MAX_TITLE, PRIORITIES } from './store.mjs';

const MAX_BODY_BYTES = 64 * 1024;

const CLIENT_ASSETS = {
  '/dashboard': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/assets/styles.css': { file: 'styles.css', type: 'text/css; charset=utf-8' },
  '/assets/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' }
};

export async function start(context) {
  const store = createStore(context.dataDir, context.logger);
  await store.init();

  const clientDir = join(context.pluginRoot, 'miniapp', 'client');
  const server = createServer((request, response) => {
    handle(request, response, store, clientDir).catch(() => {
      context.logger.error('planner.request.failed');
      if (response.headersSent) {
        response.end();
        return;
      }
      sendJson(response, 500, { error: { code: 'internal_error', message: '本地服务处理请求时出错' } });
    });
  });

  await listen(server, context.listen.host, context.listen.port);
  context.logger.info('planner.runtime.listening', { taskCount: store.list().length });

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    await new Promise((resolve) => {
      server.close(() => resolve());
      if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    });
  };
  const onAbort = () => {
    void dispose();
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}

async function handle(request, response, store, clientDir) {
  const url = new URL(request.url || '/', 'http://miniapp.local');
  const path = url.pathname;
  const method = request.method || 'GET';

  const asset = CLIENT_ASSETS[path];
  if (asset && method === 'GET') {
    const body = await readFile(join(clientDir, asset.file));
    response.writeHead(200, { 'content-type': asset.type, 'cache-control': 'no-store' });
    response.end(body);
    return;
  }

  if (path === '/api/state' && method === 'GET') {
    sendJson(response, 200, { version: 1, tasks: store.list(), serverTime: new Date().toISOString() });
    return;
  }

  if (path === '/api/tasks' && method === 'POST') {
    const parsed = await readJsonBody(request);
    if (!parsed.ok) {
      sendJson(response, parsed.status, { error: { code: parsed.code, message: parsed.message } });
      return;
    }
    const validated = validateTask(parsed.value, false);
    if (!validated.ok) {
      sendJson(response, 400, { error: { code: validated.code, message: validated.message } });
      return;
    }
    const task = await store.create(validated.value);
    sendJson(response, 201, { task: task });
    return;
  }

  const match = /^\/api\/tasks\/([^\/]+)$/.exec(path);
  if (match) {
    const id = decodeURIComponent(match[1]);
    if (method === 'PATCH') {
      const parsed = await readJsonBody(request);
      if (!parsed.ok) {
        sendJson(response, parsed.status, { error: { code: parsed.code, message: parsed.message } });
        return;
      }
      const validated = validateTask(parsed.value, true);
      if (!validated.ok) {
        sendJson(response, 400, { error: { code: validated.code, message: validated.message } });
        return;
      }
      const task = await store.update(id, validated.value);
      if (!task) {
        sendJson(response, 404, { error: { code: 'task_not_found', message: '任务不存在或已被删除' } });
        return;
      }
      sendJson(response, 200, { task: task });
      return;
    }
    if (method === 'DELETE') {
      const removed = await store.remove(id);
      if (!removed) {
        sendJson(response, 404, { error: { code: 'task_not_found', message: '任务不存在或已被删除' } });
        return;
      }
      sendJson(response, 200, { ok: true, id: id });
      return;
    }
  }

  sendJson(response, 404, { error: { code: 'not_found', message: '未找到该资源' } });
}

function validateTask(body, partial) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, code: 'invalid_body', message: '请求内容格式不正确' };
  }
  const has = (key) => Object.prototype.hasOwnProperty.call(body, key);
  const value = {};
  if (!partial || has('title')) {
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (!title) return { ok: false, code: 'invalid_title', message: '请填写任务名称' };
    if (title.length > MAX_TITLE) {
      return { ok: false, code: 'invalid_title', message: '任务名称不能超过 ' + MAX_TITLE + ' 个字' };
    }
    value.title = title;
  }
  if (!partial || has('date')) {
    if (!isIsoDate(body.date)) return { ok: false, code: 'invalid_date', message: '请选择有效的日期' };
    value.date = body.date;
  }
  if (!partial || has('priority')) {
    if (!PRIORITIES.includes(body.priority)) {
      return { ok: false, code: 'invalid_priority', message: '请选择优先级' };
    }
    value.priority = body.priority;
  }
  if (has('note')) {
    const note = body.note === null || body.note === undefined ? '' : String(body.note).trim();
    if (note.length > MAX_NOTE) {
      return { ok: false, code: 'invalid_note', message: '备注不能超过 ' + MAX_NOTE + ' 个字' };
    }
    value.note = note;
  }
  if (has('done')) {
    if (typeof body.done !== 'boolean') {
      return { ok: false, code: 'invalid_done', message: '完成状态无效' };
    }
    value.done = body.done;
  }
  return { ok: true, value: value };
}

async function readJsonBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      return { ok: false, status: 413, code: 'payload_too_large', message: '请求内容过大' };
    }
    chunks.push(chunk);
  }
  if (!chunks.length) {
    return { ok: false, status: 400, code: 'invalid_json', message: '请求内容不能为空' };
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch (error) {
    return { ok: false, status: 400, code: 'invalid_json', message: '请求内容不是合法的 JSON' };
  }
}

function sendJson(response, status, payload) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store'
  });
  response.end(JSON.stringify(payload));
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