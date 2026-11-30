// @ts-check

/**
 * 周计划 Mini App — Node 运行时。
 *
 * Node 是唯一的数据所有者：所有写操作都经过这里的一个领域服务，
 * 先原子落盘到 dataDir，再把最新快照返回给页面。页面不保存任何业务数据。
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { randomUUID } from 'node:crypto';

/** @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext */

const PRIORITIES = ['high', 'medium', 'low'];
const PRIORITY_RANK = { high: 0, medium: 1, low: 2 };
const MAX_TITLE = 200;
const MAX_NOTE = 500;
const MAX_BODY_BYTES = 64 * 1024;

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

class HttpError extends Error {
  /**
   * @param {number} status
   * @param {string} message
   */
  constructor(status, message) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

/**
 * @param {MiniAppContext} context
 * @returns {Promise<{ dispose: () => Promise<void> }>}
 */
export async function start(context) {
  const clientDir = join(context.pluginRoot, 'miniapp/client');
  const dataDir = context.dataDir;
  const dataFile = join(dataDir, 'tasks.json');

  await mkdir(dataDir, { recursive: true });

  /** @type {{ tasks: any[], warning: string | null }} */
  const state = { tasks: [], warning: null };
  await loadState(dataFile, state, context);

  const server = createServer((request, response) => {
    handleRequest(request, response, { context, clientDir, dataFile, state }).catch((error) => {
      const status = typeof error?.status === 'number' ? error.status : 500;
      if (status >= 500) {
        context.logger.error('miniapp.request.failed', {
          message: String(error?.message ?? error),
        });
      }
      sendJson(response, status, {
        error: status >= 500 ? 'internal_error' : 'invalid_request',
        message:
          status >= 500
            ? '服务暂时不可用，请稍后重试。'
            : String(error?.message ?? '请求无法处理。'),
      });
    });
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolve(undefined);
    });
  });
  context.logger.info('miniapp.runtime.listening', { taskCount: state.tasks.length });

  let disposal;
  const dispose = () => {
    if (disposal) return disposal;
    context.signal.removeEventListener('abort', onAbort);
    disposal = new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve(undefined)));
    });
    return disposal;
  };
  const onAbort = () => {
    void dispose().catch(() => undefined);
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}

/**
 * @param {import('node:http').IncomingMessage} request
 * @param {import('node:http').ServerResponse} response
 * @param {{ context: MiniAppContext, clientDir: string, dataFile: string, state: { tasks: any[], warning: string | null } }} deps
 */
async function handleRequest(request, response, deps) {
  const { context, clientDir, dataFile, state } = deps;
  const url = new URL(request.url ?? '/', 'http://miniapp.local');
  const pathname = url.pathname;
  const method = request.method ?? 'GET';

  if (pathname.startsWith('/api/')) {
    if (method === 'GET' && pathname === '/api/state') {
      sendJson(response, 200, snapshot(state));
      return;
    }

    if (method === 'POST' && pathname === '/api/tasks') {
      const body = await readJsonBody(request);
      const task = createTask(body);
      state.tasks.push(task);
      await persist(dataFile, state);
      sendJson(response, 201, snapshot(state));
      return;
    }

    const taskMatch = /^\/api\/tasks\/([A-Za-z0-9_-]{1,64})$/.exec(pathname);
    if (taskMatch) {
      const id = taskMatch[1];
      if (method === 'PATCH' || method === 'PUT') {
        const body = await readJsonBody(request);
        const task = updateTask(state, id, body);
        await persist(dataFile, state);
        sendJson(response, 200, snapshot(state));
        return;
      }
      if (method === 'DELETE') {
        const index = state.tasks.findIndex((item) => item.id === id);
        if (index === -1) {
          throw new HttpError(404, '任务不存在或已被删除。');
        }
        state.tasks.splice(index, 1);
        await persist(dataFile, state);
        sendJson(response, 200, snapshot(state));
        return;
      }
      throw new HttpError(405, '不支持的请求方法。');
    }

    throw new HttpError(404, '接口不存在。');
  }

  if (method !== 'GET' && method !== 'HEAD') {
    throw new HttpError(405, '不支持的请求方法。');
  }

  const asset = resolveAsset(pathname);
  if (!asset) {
    sendJson(response, 404, { error: 'not_found', message: '页面不存在。' });
    return;
  }
  try {
    const body = await readFile(join(clientDir, asset));
    response.writeHead(200, {
      'content-type': CONTENT_TYPES[extname(asset).toLowerCase()] ?? 'application/octet-stream',
      'cache-control': 'no-store',
    });
    response.end(method === 'HEAD' ? undefined : body);
  } catch {
    sendJson(response, 404, { error: 'not_found', message: '页面不存在。' });
  }
}

/**
 * 解析页面路径到 client 目录中的扁平文件名，拒绝任何越界路径。
 * @param {string} pathname
 * @returns {string | null}
 */
function resolveAsset(pathname) {
  let relative = pathname;
  if (relative.startsWith('/plan')) relative = relative.slice('/plan'.length);
  relative = relative.replace(/^\/+/, '');
  if (relative === '' || relative === '/') return 'index.html';
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(relative)) return null;
  if (relative.includes('..')) return null;
  return relative;
}

/**
 * @param {import('node:http').IncomingMessage} request
 * @returns {Promise<Record<string, any>>}
 */
async function readJsonBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, '提交的内容过大。');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  const text = Buffer.concat(chunks).toString('utf8');
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError(400, '提交的内容格式不正确。');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, '提交的内容格式不正确。');
  }
  return parsed;
}

/**
 * @param {Record<string, any>} body
 * @returns {any}
 */
function createTask(body) {
  const title = readTitle(body.title, true);
  const date = readDate(body.date, true);
  const priority = readPriority(body.priority);
  const note = readNote(body.note);
  const now = Date.now();
  return {
    id: `t_${randomUUID().replace(/-/g, '').slice(0, 16)}`,
    title,
    date,
    priority,
    note,
    done: false,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
  };
}

/**
 * @param {{ tasks: any[] }} state
 * @param {string} id
 * @param {Record<string, any>} body
 * @returns {any}
 */
function updateTask(state, id, body) {
  const task = state.tasks.find((item) => item.id === id);
  if (!task) throw new HttpError(404, '任务不存在或已被删除。');

  if (typeof body.title === 'string') task.title = readTitle(body.title, false);
  if (typeof body.date === 'string') task.date = readDate(body.date, false);
  if (body.priority !== undefined) task.priority = readPriority(body.priority);
  if (typeof body.note === 'string') task.note = readNote(body.note);
  if (typeof body.done === 'boolean') {
    task.done = body.done;
    task.completedAt = body.done ? Date.now() : null;
  }
  task.updatedAt = Date.now();
  return task;
}

/**
 * @param {unknown} value
 * @param {boolean} required
 * @returns {string}
 */
function readTitle(value, required) {
  if (typeof value !== 'string') {
    if (required) throw new HttpError(400, '请填写任务标题。');
    throw new HttpError(400, '任务标题格式不正确。');
  }
  const title = value.trim();
  if (!title) throw new HttpError(400, '任务标题不能为空。');
  if (title.length > MAX_TITLE) throw new HttpError(400, `任务标题不能超过 ${MAX_TITLE} 个字符。`);
  return title;
}

/**
 * @param {unknown} value
 * @param {boolean} required
 * @returns {string}
 */
function readDate(value, required) {
  if (typeof value !== 'string' || !isDateKey(value)) {
    if (required) throw new HttpError(400, '请选择有效日期。');
    throw new HttpError(400, '日期格式不正确。');
  }
  return value;
}

/**
 * @param {unknown} value
 * @returns {'high' | 'medium' | 'low'}
 */
function readPriority(value) {
  if (value === undefined || value === null || value === '') return 'medium';
  if (typeof value !== 'string' || !PRIORITIES.includes(value)) {
    throw new HttpError(400, '优先级取值无效。');
  }
  return /** @type {'high' | 'medium' | 'low'} */ (value);
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function readNote(value) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, MAX_NOTE);
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isDateKey(value) {
  if (typeof value !== 'string') return false;
  const matched = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!matched) return false;
  const year = Number(matched[1]);
  const month = Number(matched[2]);
  const day = Number(matched[3]);
  const date = new Date(year, month - 1, day);
  return (
    date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
  );
}

/**
 * @param {{ tasks: any[], warning: string | null }} state
 */
function snapshot(state) {
  const tasks = [...state.tasks].sort(
    (a, b) =>
      String(a.date).localeCompare(String(b.date)) ||
      PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
      Number(a.createdAt) - Number(b.createdAt),
  );
  return {
    tasks,
    warning: state.warning,
    updatedAt: Date.now(),
  };
}

/**
 * @param {string} dataFile
 * @param {{ tasks: any[], warning: string | null }} state
 * @param {MiniAppContext} context
 */
async function loadState(dataFile, state, context) {
  let raw;
  try {
    raw = await readFile(dataFile, 'utf8');
  } catch (error) {
    const code = /** @type {any} */ (error)?.code;
    if (code === 'ENOENT') return;
    context.logger.warn('miniapp.state.read_failed', { code: String(code ?? 'unknown') });
    state.warning = '本机数据文件暂时无法读取，已按空计划开始。';
    return;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    const backup = dataFile.replace(/\.json$/, `.corrupt-${Date.now()}.json`);
    try {
      await rename(dataFile, backup);
    } catch {
      /* 备份失败时仍继续，不覆盖原文件 */
    }
    context.logger.warn('miniapp.state.corrupt', {});
    state.warning = '本机数据文件格式异常，已保留备份文件，计划从空列表开始。';
    return;
  }

  const rawTasks = Array.isArray(parsed?.tasks) ? parsed.tasks : [];
  const kept = [];
  let skipped = 0;
  for (const item of rawTasks) {
    const normalized = normalizeTask(item);
    if (normalized) kept.push(normalized);
    else skipped += 1;
  }
  state.tasks = kept;
  if (skipped > 0) {
    context.logger.warn('miniapp.state.partial', { skipped });
    state.warning = `有 ${skipped} 条任务数据格式异常，已跳过其余任务。`;
  }
}

/**
 * @param {unknown} item
 * @returns {any | null}
 */
function normalizeTask(item) {
  if (!item || typeof item !== 'object') return null;
  const raw = /** @type {Record<string, any>} */ (item);
  if (typeof raw.title !== 'string' || !raw.title.trim()) return null;
  if (typeof raw.date !== 'string' || !isDateKey(raw.date)) return null;
  const now = Date.now();
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : `t_${randomUUID().replace(/-/g, '').slice(0, 16)}`,
    title: raw.title.trim().slice(0, MAX_TITLE),
    date: raw.date,
    priority: PRIORITIES.includes(raw.priority) ? raw.priority : 'medium',
    note: typeof raw.note === 'string' ? raw.note.slice(0, MAX_NOTE) : '',
    done: raw.done === true,
    createdAt: Number.isFinite(raw.createdAt) ? Number(raw.createdAt) : now,
    updatedAt: Number.isFinite(raw.updatedAt) ? Number(raw.updatedAt) : now,
    completedAt: Number.isFinite(raw.completedAt) ? Number(raw.completedAt) : null,
  };
}

/**
 * 原子写：先写同目录临时文件，再重命名覆盖目标文件。
 * @param {string} dataFile
 * @param {{ tasks: any[], warning: string | null }} state
 */
async function persist(dataFile, state) {
  const tempFile = `${dataFile}.${process.pid}.tmp`;
  const payload = JSON.stringify(
    { version: 1, updatedAt: Date.now(), tasks: state.tasks },
    null,
    2,
  );
  await writeFile(tempFile, `${payload}\n`, 'utf8');
  await rename(tempFile, dataFile);
}

/**
 * @param {import('node:http').ServerResponse} response
 * @param {number} status
 * @param {unknown} payload
 */
function sendJson(response, status, payload) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(JSON.stringify(payload));
}
