// @ts-check
/**
 * 番茄钟 Mini App 的 Node 领域服务。
 *
 * 职责:
 *  1. 提供 Client 静态页面（/dashboard、/app.css、/app.js）。
 *  2. 作为唯一的写入通道：所有浏览器端变更都先校验、再落盘、最后返回最新快照。
 *  3. 把持久状态写入 Host 注入的 dataDir，使用「临时文件 + rename」原子替换。
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';

const MODES = ['focus', 'short', 'long'];
const MODE_LABEL = { focus: '专注', short: '短休息', long: '长休息' };
const DEFAULT_SETTINGS = {
  focus: 25,
  short: 5,
  long: 15,
  interval: 4,
  autoStart: false,
  sound: true,
  notify: true,
};
const LIMITS = {
  focus: [1, 120],
  short: [1, 60],
  long: [1, 90],
  interval: [2, 12],
};
const MAX_BODY_BYTES = 64 * 1024;
const MAX_TASK_TEXT = 80;

/* ---------------------------------------------------------------- 状态模型 */

function defaultState() {
  return {
    settings: { ...DEFAULT_SETTINGS },
    mode: 'focus',
    running: false,
    endAt: 0,
    remaining: DEFAULT_SETTINGS.focus * 60000,
    focusCount: 0,
    totalFocus: 0,
    tasks: [],
    currentTaskId: null,
    stats: {},
  };
}

function clampInt(value, fallback, min, max) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function sanitizeSettings(input, current) {
  const next = { ...current };
  if (!input || typeof input !== 'object') return next;
  for (const key of ['focus', 'short', 'long', 'interval']) {
    if (input[key] !== undefined && input[key] !== null && input[key] !== '') {
      const [min, max] = LIMITS[key];
      next[key] = clampInt(input[key], current[key], min, max);
    }
  }
  for (const key of ['autoStart', 'sound', 'notify']) {
    if (typeof input[key] === 'boolean') next[key] = input[key];
  }
  return next;
}

function sanitizeTask(value) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, MAX_TASK_TEXT);
}

function todayKey(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function todayStats(state) {
  const key = todayKey();
  if (!state.stats[key]) state.stats[key] = { sessions: 0, minutes: 0, tasks: 0 };
  return state.stats[key];
}

function totalFor(state, mode) {
  return state.settings[mode] * 60000;
}

/** 完成当前番茄段：记分并推进到下一段。返回被完成的模式。 */
function completeSession(state) {
  const finished = state.mode;
  if (finished === 'focus') {
    state.focusCount += 1;
    state.totalFocus += 1;
    const stats = todayStats(state);
    stats.sessions += 1;
    stats.minutes += state.settings.focus;
  }
  let next;
  if (finished === 'focus') {
    next = state.focusCount % state.settings.interval === 0 ? 'long' : 'short';
  } else if (finished === 'long') {
    state.focusCount = 0;
    next = 'focus';
  } else {
    next = 'focus';
  }
  state.mode = next;
  state.remaining = totalFor(state, next);
  state.endAt = 0;
  state.running = false;
  return finished;
}

/** 运行期间服务被回收或页面关闭导致计时自然结束，这里补记一次完成。 */
function settleExpired(state) {
  if (state.running && state.endAt > 0 && state.endAt <= Date.now()) {
    completeSession(state);
    return true;
  }
  return false;
}

function applyAutoStart(state) {
  if (!state.settings.autoStart) return;
  state.running = true;
  state.endAt = Date.now() + state.remaining;
}

/* ------------------------------------------------------------ 持久化读写 */

async function loadState(statePath) {
  const base = defaultState();
  let raw;
  try {
    raw = await readFile(statePath, 'utf8');
  } catch {
    return base;
  }
  try {
    const saved = JSON.parse(raw);
    if (!saved || typeof saved !== 'object') return base;
    base.settings = sanitizeSettings(saved.settings, base.settings);
    if (MODES.includes(saved.mode)) base.mode = saved.mode;
    // 进程重启后恢复仍在进行的计时：endAt 是绝对时间，重启不会打断它。
    const wasRunning = Boolean(saved.running) && Number.isFinite(saved.endAt) && saved.endAt > 0;
    base.running = wasRunning;
    base.endAt = wasRunning ? saved.endAt : 0;
    base.remaining = wasRunning ? Math.max(0, saved.endAt - Date.now()) : totalFor(base, base.mode);
    base.focusCount = Number.isFinite(saved.focusCount) ? Math.max(0, saved.focusCount) : 0;
    base.totalFocus = Number.isFinite(saved.totalFocus) ? Math.max(0, saved.totalFocus) : 0;
    base.tasks = Array.isArray(saved.tasks)
      ? saved.tasks
          .filter((task) => task && typeof task.text === 'string' && task.text.trim())
          .map((task) => ({
            id: typeof task.id === 'string' ? task.id : createId(),
            text: sanitizeTask(task.text),
            done: Boolean(task.done),
            createdAt: Number.isFinite(task.createdAt) ? task.createdAt : Date.now(),
          }))
      : [];
    base.currentTaskId = typeof saved.currentTaskId === 'string' ? saved.currentTaskId : null;
    base.stats = saved.stats && typeof saved.stats === 'object' ? saved.stats : {};
  } catch {
    return defaultState();
  }
  return base;
}

async function saveState(statePath, state) {
  const tempPath = statePath + '.tmp';
  await writeFile(tempPath, JSON.stringify(state, null, 2), 'utf8');
  await rename(tempPath, statePath);
}

function createId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

/* ------------------------------------------------------------------ 快照 */

function snapshot(state) {
  const total = totalFor(state, state.mode);
  const remaining = state.running ? Math.max(0, state.endAt - Date.now()) : state.remaining;
  return {
    settings: state.settings,
    timer: {
      mode: state.mode,
      label: MODE_LABEL[state.mode],
      running: state.running,
      endAt: state.endAt,
      remaining,
      total,
    },
    focusCount: state.focusCount,
    totalFocus: state.totalFocus,
    tasks: state.tasks,
    currentTaskId: state.currentTaskId,
    today: todayStats(state),
    serverTime: Date.now(),
  };
}

/* ------------------------------------------------------------- HTTP 工具 */

function sendJson(response, status, body) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(JSON.stringify(body));
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('payload_too_large'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch {
        reject(new Error('invalid_json'));
      }
    });
    request.on('error', reject);
  });
}

/* ------------------------------------------------------------ 业务变更 */

function findTask(state, id) {
  return state.tasks.find((task) => task.id === id) ?? null;
}

function applyTimerAction(state, action, payload) {
  const now = Date.now();
  switch (action) {
    case 'start': {
      if (state.running) break;
      if (state.remaining <= 0) state.remaining = totalFor(state, state.mode);
      state.running = true;
      state.endAt = now + state.remaining;
      break;
    }
    case 'pause': {
      if (!state.running) break;
      state.remaining = Math.max(0, state.endAt - now);
      state.running = false;
      state.endAt = 0;
      break;
    }
    case 'reset': {
      state.running = false;
      state.endAt = 0;
      state.remaining = totalFor(state, state.mode);
      break;
    }
    case 'mode': {
      const mode = payload.mode;
      if (!MODES.includes(mode)) break;
      state.mode = mode;
      state.running = false;
      state.endAt = 0;
      state.remaining = totalFor(state, mode);
      break;
    }
    case 'skip': {
      state.running = false;
      state.endAt = 0;
      state.mode = state.mode === 'focus' ? 'short' : 'focus';
      state.remaining = totalFor(state, state.mode);
      break;
    }
    case 'complete': {
      if (state.running && state.endAt > 0 && state.endAt <= now) {
        completeSession(state);
        applyAutoStart(state);
      }
      break;
    }
    default:
      break;
  }
}

function applyTaskAction(state, action, payload) {
  const task = findTask(state, payload.id);
  if (!task) return;
  if (action === 'toggle') {
    task.done = !task.done;
    if (task.done) {
      todayStats(state).tasks += 1;
      if (state.currentTaskId === task.id) state.currentTaskId = null;
    }
  } else if (action === 'current') {
    state.currentTaskId = state.currentTaskId === task.id ? null : task.id;
  }
}

function removeTask(state, id) {
  state.tasks = state.tasks.filter((task) => task.id !== id);
  if (state.currentTaskId === id) state.currentTaskId = null;
}

/* --------------------------------------------------------------- 启动 */

export async function start(context) {
  const dataDir = context.dataDir;
  await mkdir(dataDir, { recursive: true });
  const statePath = join(dataDir, 'state.json');
  const clientDir = join(context.pluginRoot, 'miniapp', 'client');

  let state = await loadState(statePath);
  if (settleExpired(state)) await saveState(statePath, state);

  const server = createServer((request, response) => {
    handle(request, response).catch((error) => {
      if (!response.headersSent) {
        sendJson(response, 500, { error: 'internal_error', message: String(error?.message ?? error) });
      } else {
        response.end();
      }
    });
  });

  async function handle(request, response) {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    const path = url.pathname;
    const method = request.method ?? 'GET';

    if (method === 'GET' && path === '/api/state') {
      if (settleExpired(state)) await saveState(statePath, state);
      sendJson(response, 200, snapshot(state));
      return;
    }

    if (method === 'POST' && path === '/api/timer') {
      const body = await readBody(request);
      applyTimerAction(state, String(body.action ?? ''), body);
      await saveState(statePath, state);
      sendJson(response, 200, snapshot(state));
      return;
    }

    if (method === 'POST' && path === '/api/stats/reset') {
      state.stats[todayKey()] = { sessions: 0, minutes: 0, tasks: 0 };
      state.focusCount = 0;
      await saveState(statePath, state);
      sendJson(response, 200, snapshot(state));
      return;
    }

    if (method === 'POST' && path === '/api/tasks') {
      const body = await readBody(request);
      const text = sanitizeTask(body.text);
      if (text) {
        state.tasks.unshift({ id: createId(), text, done: false, createdAt: Date.now() });
        await saveState(statePath, state);
      }
      sendJson(response, 200, snapshot(state));
      return;
    }

    if (method === 'POST' && path === '/api/tasks/clear-done') {
      state.tasks = state.tasks.filter((task) => !task.done);
      await saveState(statePath, state);
      sendJson(response, 200, snapshot(state));
      return;
    }

    if (path.startsWith('/api/tasks/')) {
      const id = decodeURIComponent(path.slice('/api/tasks/'.length));
      if (method === 'POST') {
        const body = await readBody(request);
        applyTaskAction(state, String(body.action ?? ''), { id });
        await saveState(statePath, state);
        sendJson(response, 200, snapshot(state));
        return;
      }
      if (method === 'DELETE') {
        removeTask(state, id);
        await saveState(statePath, state);
        sendJson(response, 200, snapshot(state));
        return;
      }
    }

    if (method === 'PUT' && path === '/api/settings') {
      const body = await readBody(request);
      state.settings = sanitizeSettings(body, state.settings);
      if (!state.running) state.remaining = totalFor(state, state.mode);
      await saveState(statePath, state);
      sendJson(response, 200, snapshot(state));
      return;
    }

    const staticFile = STATIC_FILES[path];
    if (method === 'GET' && staticFile) {
      const content = await readFile(join(clientDir, staticFile.file));
      response.writeHead(200, { 'content-type': staticFile.type, 'cache-control': 'no-store' });
      response.end(content);
      return;
    }

    sendJson(response, 404, { error: 'not_found' });
  }

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolve();
    });
  });
  context.logger.info('miniapp.runtime.listening');

  let disposal;
  const dispose = () => {
    if (disposal) return disposal;
    context.signal.removeEventListener('abort', onAbort);
    disposal = new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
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

const STATIC_FILES = {
  '/dashboard': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/app.css': { file: 'app.css', type: 'text/css; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
};
