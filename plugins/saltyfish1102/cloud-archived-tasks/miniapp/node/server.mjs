// @ts-check

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { homedir } from 'node:os';

/** @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext */
/** @typedef {import('./miniapp-api.js').MiniAppLifecycle} MiniAppLifecycle */

const API_BASE = 'https://agent.minimax.cn/minimax-cloud/api/v1';
const AUTH_FILE = join(homedir(), '.minimax', 'auth', 'prod', 'cn', 'mcode-public', 'auth.json');
const SESSION_ID = /^[0-9]{6,32}$/;

/**
 * 读取本机桌面端已登录的 access token。凭据只留在 Node 进程内，
 * 永远不会进入页面、日志或接口响应。
 */
async function readAccessToken() {
  let raw;
  try {
    raw = JSON.parse(await readFile(AUTH_FILE, 'utf8'));
  } catch (cause) {
    const code = cause && cause.code === 'ENOENT' ? 'AUTH_FILE_MISSING' : 'AUTH_FILE_UNREADABLE';
    throw new Error(code + ': 找不到桌面端登录凭据，请在桌面端登录后重试');
  }
  const records = raw && typeof raw.records === 'object' && raw.records !== null ? raw.records : {};
  for (const record of Object.values(records)) {
    if (record && typeof record.accessToken === 'string' && record.accessToken.trim()) {
      return record.accessToken.trim();
    }
  }
  throw new Error('AUTH_TOKEN_MISSING: 本机登录凭据中没有可用的 accessToken');
}

async function cloudFetch(token, path, init) {
  const options = init || {};
  const headers = { Accept: 'application/json', Authorization: 'Bearer ' + token };
  if (options.body) headers['Content-Type'] = 'application/json';
  const response = await fetch(API_BASE + path, {
    method: options.method || 'GET',
    headers,
    body: options.body,
  });
  const text = await response.text();
  let body = {};
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = {};
    }
  }
  return { status: response.status, body };
}

function normalizeSession(item) {
  return {
    id: String(item.session_id ?? ''),
    title: String(item.title ?? '').trim() || '(无标题)',
    archived: item.archived === true,
    createdAt: Number(item.created_at ?? 0) || 0,
    updatedAt: Number(item.updated_at ?? 0) || 0,
  };
}

async function listSessions(token, archivedOnly) {
  const query = archivedOnly ? '?only_archived=true&limit=100' : '?limit=100';
  const { status, body } = await cloudFetch(token, '/sidebar/session' + query);
  if (status === 401 || status === 403) {
    throw new Error('AUTH_EXPIRED: 登录状态已失效，请在桌面端重新登录后重试');
  }
  if (status !== 200) {
    throw new Error('CLOUD_HTTP_' + status + ': 云端会话接口返回 ' + status);
  }
  const base = body && body.base_resp;
  if (base && typeof base.status_code === 'number' && base.status_code !== 0) {
    throw new Error('CLOUD_BUSINESS_' + base.status_code + ': ' + (base.status_msg || '云端接口返回失败'));
  }
  const sessions = Array.isArray(body && body.sessions) ? body.sessions : [];
  return sessions.map(normalizeSession);
}

async function readSnapshot(token) {
  const [archived, live] = await Promise.all([
    listSessions(token, true),
    listSessions(token, false),
  ]);
  return {
    archived,
    live: live.filter((item) => item.archived !== true),
    fetchedAt: Date.now(),
  };
}

async function setArchived(token, sessionId, archived) {
  const { status, body } = await cloudFetch(token, '/session/' + encodeURIComponent(sessionId) + '/archive', {
    method: 'POST',
    body: JSON.stringify({ archived }),
  });
  if (status === 401 || status === 403) {
    throw new Error('AUTH_EXPIRED: 登录状态已失效，请在桌面端重新登录后重试');
  }
  if (status !== 200) {
    throw new Error('CLOUD_HTTP_' + status + ': 云端归档接口返回 ' + status);
  }
  if (!body || body.success !== true) {
    throw new Error('CLOUD_REJECTED: 云端没有确认这次归档状态变更');
  }
  // 回读当前状态后再返回，避免把一次未知结果当成成功。
  return readSnapshot(token);
}

function sendJson(response, status, payload) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(JSON.stringify(payload));
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > 64 * 1024) {
        reject(new Error('PAYLOAD_TOO_LARGE: 请求体过大'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new Error('INVALID_JSON: 请求体不是合法 JSON'));
      }
    });
    request.on('error', reject);
  });
}

/**
 * @param {MiniAppContext} context
 * @returns {Promise<MiniAppLifecycle>}
 */
export async function start(context) {
  const clientEntry = await readFile(join(context.pluginRoot, 'miniapp/client/index.html'));

  /** 日志只记事件码和原因分类，不写凭据与业务内容。 */
  const log = (level, code, fields) => {
    try {
      const emit = typeof context.logger[level] === 'function' ? context.logger[level] : context.logger.info;
      emit.call(context.logger, code, fields);
    } catch {
      /* 日志失败不影响主流程 */
    }
  };

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');

    if (request.method === 'GET' && url.pathname === '/dashboard') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      response.end(clientEntry);
      return;
    }

    if (request.method === 'GET' && url.pathname === '/api/sessions') {
      void (async () => {
        try {
          const token = await readAccessToken();
          sendJson(response, 200, await readSnapshot(token));
        } catch (error) {
          const message = error instanceof Error ? error.message : 'UNKNOWN_ERROR';
          log('warn', 'miniapp.sessions.read_failed', { reason: message.split(':')[0] });
          sendJson(response, 502, { error: message.split(':')[0], message });
        }
      })();
      return;
    }

    if (request.method === 'POST' && url.pathname === '/api/sessions/archive') {
      void (async () => {
        try {
          const payload = await readBody(request);
          const sessionId = String(payload.sessionId ?? '');
          const archived = payload.archived;
          if (!SESSION_ID.test(sessionId)) {
            sendJson(response, 400, { error: 'INVALID_SESSION_ID', message: '会话 ID 格式不正确' });
            return;
          }
          if (typeof archived !== 'boolean') {
            sendJson(response, 400, { error: 'INVALID_ARCHIVED_FLAG', message: 'archived 必须是布尔值' });
            return;
          }
          const token = await readAccessToken();
          const snapshot = await setArchived(token, sessionId, archived);
          log('info', 'miniapp.sessions.archive_set', { archived });
          sendJson(response, 200, snapshot);
        } catch (error) {
          const message = error instanceof Error ? error.message : 'UNKNOWN_ERROR';
          log('warn', 'miniapp.sessions.archive_failed', { reason: message.split(':')[0] });
          sendJson(response, 502, { error: message.split(':')[0], message });
        }
      })();
      return;
    }

    sendJson(response, 404, { error: 'NOT_FOUND', message: '未知路由' });
  });

  await listen(server, context.listen.host, context.listen.port);
  log('info', 'miniapp.runtime.listening');

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    await close(server);
  };
  const onAbort = () => {
    void dispose();
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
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
