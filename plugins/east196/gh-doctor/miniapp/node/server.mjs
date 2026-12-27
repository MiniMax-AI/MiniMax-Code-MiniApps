// @ts-check

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createDoctorService } from './gh-service.mjs';

/** @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext */
/** @typedef {import('./miniapp-api.js').MiniAppLifecycle} MiniAppLifecycle */

const MAX_BODY_BYTES = 64 * 1024;

/**
 * @param {MiniAppContext} context
 * @returns {Promise<MiniAppLifecycle>}
 */
export async function start(context) {
  const clientEntry = await readFile(join(context.pluginRoot, 'miniapp/client/index.html'), 'utf8');
  const service = createDoctorService({
    dataDir: context.dataDir,
    signal: context.signal,
    logger: context.logger,
  });
  await service.load();

  const server = createServer((request, response) => {
    handle(request, response).catch(() => {
      sendJson(response, 500, { error: 'internal_error', message: '请求处理失败。' });
    });
  });

  /**
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   */
  async function handle(request, response) {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    const method = request.method ?? 'GET';

    if (method === 'GET' && url.pathname === '/api/state') {
      sendJson(response, 200, service.publicState());
      return;
    }
    if (method === 'GET' && url.pathname === '/api/login/status') {
      sendJson(response, 200, await service.loginStatus());
      return;
    }
    if (method === 'POST' && url.pathname === '/api/consent') {
      const body = await readJsonBody(request);
      const scope = typeof body.scope === 'string' ? body.scope : '';
      const granted = body.granted === true;
      const path = typeof body.path === 'string' ? body.path : null;
      try {
        sendJson(response, 200, await service.setConsent(scope, granted, path));
      } catch (error) {
        sendError(response, error);
      }
      return;
    }
    if (method === 'POST' && url.pathname === '/api/check') {
      const body = await readJsonBody(request);
      const directory = typeof body.directory === 'string' ? body.directory : null;
      try {
        sendJson(response, 200, await service.runCheck(directory));
      } catch (error) {
        sendError(response, error);
      }
      return;
    }
    if (method === 'POST' && url.pathname === '/api/login/start') {
      try {
        sendJson(response, 200, await service.startLogin());
      } catch (error) {
        sendError(response, error);
      }
      return;
    }
    if (method === 'POST' && url.pathname === '/api/login/browser') {
      try {
        sendJson(response, 200, service.openLoginBrowser());
      } catch (error) {
        sendError(response, error);
      }
      return;
    }
    if (method === 'POST' && url.pathname === '/api/login/cancel') {
      sendJson(response, 200, service.cancelLogin());
      return;
    }

    if (method === 'GET' || method === 'HEAD') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      response.end(method === 'HEAD' ? undefined : clientEntry);
      return;
    }

    sendJson(response, 404, { error: 'not_found', message: '未找到该地址。' });
  }

  await listen(server, context.listen.host, context.listen.port);
  context.logger.info('miniapp.runtime.listening');

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    service.dispose();
    await close(server);
  };
  const onAbort = () => {
    void dispose();
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}

/**
 * @param {import('node:http').ServerResponse} response
 * @param {number} status
 * @param {any} payload
 */
function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(body);
}

/**
 * @param {import('node:http').ServerResponse} response
 * @param {unknown} error
 */
function sendError(response, error) {
  const status =
    error && typeof error === 'object' && 'status' in error ? Number(/** @type {any} */ (error).status) : 500;
  const code =
    error && typeof error === 'object' && 'code' in error ? String(/** @type {any} */ (error).code) : 'internal_error';
  const message = error instanceof Error ? error.message : '请求处理失败。';
  sendJson(response, Number.isFinite(status) && status >= 400 && status < 600 ? status : 500, {
    error: code,
    message,
  });
}

/**
 * @param {import('node:http').IncomingMessage} request
 */
async function readJsonBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = /** @type {Buffer} */ (chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) {
      const error = new Error('请求内容过大。');
      /** @type {any} */ (error).status = 413;
      /** @type {any} */ (error).code = 'payload_too_large';
      throw error;
    }
    chunks.push(buffer);
  }
  if (!chunks.length) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    const error = new Error('请求格式不正确。');
    /** @type {any} */ (error).status = 400;
    /** @type {any} */ (error).code = 'invalid_json';
    throw error;
  }
}

/**
 * @param {import('node:http').Server} server
 * @param {string} host
 * @param {number} port
 */
function listen(server, host, port) {
  return new Promise((resolvePromise, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      resolvePromise(undefined);
    });
  });
}

/**
 * @param {import('node:http').Server} server
 */
function close(server) {
  return new Promise((resolvePromise) => {
    server.close(() => resolvePromise(undefined));
    server.closeAllConnections?.();
  });
}
