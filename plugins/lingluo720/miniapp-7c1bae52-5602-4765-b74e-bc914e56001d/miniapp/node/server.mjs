// @ts-check

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { createUsageService } from './usage-service.mjs';

/** @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext */
/** @typedef {import('./miniapp-api.js').MiniAppLifecycle} MiniAppLifecycle */

const SURFACE_PATH = '/dashboard';
const API_USAGE_PATH = '/api/usage';
const API_QUOTA_CONFIG_PATH = '/api/quota/config';
const MAX_JSON_BODY_BYTES = 4096;

const CLIENT_ASSETS = {
  '/assets/styles.css': { file: 'styles.css', type: 'text/css; charset=utf-8' },
  '/assets/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
};

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
};

/**
 * @param {MiniAppContext} context
 * @returns {Promise<MiniAppLifecycle>}
 */
export async function start(context) {
  const clientDir = join(context.pluginRoot, 'miniapp', 'client');
  const indexHtml = await readFile(join(clientDir, 'index.html'));
  const assets = new Map();
  for (const [route, spec] of Object.entries(CLIENT_ASSETS)) {
    assets.set(route, { type: spec.type, body: await readFile(join(clientDir, spec.file)) });
  }
  const service = createUsageService({ dataDir: context.dataDir, logger: context.logger });

  const server = createServer((request, response) => {
    handleRequest(request, response, { indexHtml, assets, service, signal: context.signal }).catch((err) => {
      if (err && err.name === 'AbortError') {
        if (!response.writableEnded) response.end();
        return;
      }
      if (typeof context.logger.warn === 'function') {
        context.logger.warn('miniapp.request.failed', { code: (err && err.code) || 'internal' });
      }
      if (!response.headersSent) {
        sendJson(response, 500, { ok: false, error: { code: 'INTERNAL_ERROR', message: '服务暂时不可用，请稍后重试。' } });
      } else if (!response.writableEnded) {
        response.end();
      }
    });
  });

  await listen(server, context.listen.host, context.listen.port);
  context.logger.info('miniapp.runtime.listening');

  let disposal = null;
  const dispose = () => {
    if (disposal) return disposal;
    context.signal.removeEventListener('abort', onAbort);
    disposal = new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      try {
        server.close(() => finish());
      } catch {
        finish();
      }
      if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      const timer = setTimeout(finish, 1500);
      if (typeof timer.unref === 'function') timer.unref();
    });
    return disposal;
  };
  const onAbort = () => {
    void dispose();
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}

async function handleRequest(request, response, deps) {
  const method = request.method || 'GET';
  let url;
  try {
    url = new URL(request.url || '/', 'http://miniapp.local');
  } catch {
    sendJson(response, 400, { ok: false, error: { code: 'BAD_REQUEST', message: '请求无效。' } });
    return;
  }

  if (url.pathname === API_QUOTA_CONFIG_PATH) {
    if (method !== 'POST') {
      sendText(response, 405, 'text/plain; charset=utf-8', 'Method Not Allowed', { allow: 'POST' });
      return;
    }
    let body;
    try {
      body = await readJsonBody(request, MAX_JSON_BODY_BYTES);
    } catch {
      sendJson(response, 400, { ok: false, error: { code: 'INVALID_ARGUMENTS', message: '请求格式无效。' } });
      return;
    }
    try {
      const quotaConfig = await deps.service.updateQuotaConfig(body);
      sendJson(response, 200, { ok: true, quotaConfig });
    } catch (err) {
      if (err && err.code === 'INVALID_ARGUMENTS') {
        sendJson(response, 400, { ok: false, error: { code: 'INVALID_ARGUMENTS', message: err.message || '参数无效。' } });
        return;
      }
      throw err;
    }
    return;
  }

  if (method !== 'GET') {
    const known = url.pathname === SURFACE_PATH || url.pathname === API_USAGE_PATH || deps.assets.has(url.pathname);
    if (known) {
      sendText(response, 405, 'text/plain; charset=utf-8', 'Method Not Allowed', { allow: 'GET' });
    } else {
      sendJson(response, 404, { ok: false, error: { code: 'NOT_FOUND', message: '未找到请求的资源。' } });
    }
    return;
  }

  if (url.pathname === SURFACE_PATH) {
    sendText(response, 200, 'text/html; charset=utf-8', deps.indexHtml);
    return;
  }

  const asset = deps.assets.get(url.pathname);
  if (asset) {
    sendText(response, 200, asset.type, asset.body);
    return;
  }

  if (url.pathname === API_USAGE_PATH) {
    const range = url.searchParams.get('range') || 'all';
    const fresh = url.searchParams.get('refresh') === '1';
    try {
      const snapshot = await deps.service.getSnapshot({ range, fresh, signal: deps.signal });
      sendJson(response, 200, snapshot);
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
      sendJson(response, 500, { ok: false, error: { code: 'SCAN_FAILED', message: '读取本地使用记录失败，请稍后重试。' } });
    }
    return;
  }

  sendJson(response, 404, { ok: false, error: { code: 'NOT_FOUND', message: '未找到请求的资源。' } });
}

function readJsonBody(request, limitBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    request.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limitBytes) {
        fail(new Error('body_too_large'));
        try {
          request.destroy();
        } catch {
          // 忽略
        }
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim();
        resolve(text ? JSON.parse(text) : {});
      } catch (err) {
        reject(err);
      }
    });
    request.on('error', (err) => fail(err));
    request.on('aborted', () => fail(new Error('aborted')));
  });
}

function sendText(response, status, contentType, body, extraHeaders) {
  response.writeHead(status, {
    ...SECURITY_HEADERS,
    'content-type': contentType,
    'content-length': Buffer.byteLength(body),
    ...(extraHeaders || {}),
  });
  response.end(body);
}

function sendJson(response, status, payload) {
  sendText(response, status, 'application/json; charset=utf-8', JSON.stringify(payload));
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
