import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { createStore } from './domain.mjs';

const BODY_LIMIT = 64 * 1024;
const BASE_HEADERS = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'";

function send(response, method, status, headers, body) {
  response.writeHead(status, { ...BASE_HEADERS, ...headers });
  response.end(method === 'HEAD' ? undefined : body);
}

function sendJson(response, method, status, payload) {
  send(response, method, status, { 'content-type': 'application/json; charset=utf-8' }, JSON.stringify(payload));
}

function sendError(response, method, status, code, message) {
  sendJson(response, method, status, { error: { code, message } });
}

async function readJsonBody(request) {
  const type = String(request.headers['content-type'] || '').split(';')[0].trim();
  if (type !== 'application/json') throw Object.assign(new Error('unsupported media type'), { code: 'BAD_CONTENT_TYPE', status: 415 });
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > BODY_LIMIT) throw Object.assign(new Error('body too large'), { code: 'BODY_TOO_LARGE', status: 413 });
    chunks.push(chunk);
  }
  let value;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw Object.assign(new Error('bad json'), { code: 'BAD_JSON', status: 400 });
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw Object.assign(new Error('bad json'), { code: 'BAD_JSON', status: 400 });
  }
  return value;
}

export async function start(context) {
  const clientRoot = join(context.pluginRoot, 'miniapp/client');
  const [indexHtml, planModule] = await Promise.all([
    readFile(join(clientRoot, 'index.html')),
    readFile(join(clientRoot, 'plan.mjs')),
  ]);
  const store = createStore(context.dataDir, context.logger);
  const ready = store.load().catch((error) => {
    context.logger?.error('miniapp.state.load_failed', { code: error.code || 'unknown' });
    return error;
  });

  async function handle(request, response) {
    const method = request.method === 'HEAD' ? 'GET' : request.method || 'GET';
    const url = new URL(request.url || '/', 'http://miniapp.local');
    const path = url.pathname;

    if (method === 'GET') {
      if (path === '/' || path === '/dashboard') {
        send(response, request.method, 200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': CSP }, indexHtml);
        return;
      }
      if (path === '/plan.mjs') {
        send(response, request.method, 200, { 'content-type': 'text/javascript; charset=utf-8' }, planModule);
        return;
      }
      if (path === '/favicon.ico') {
        response.writeHead(204, BASE_HEADERS);
        response.end();
        return;
      }
      if (path === '/api/state' || path === '/api/export.csv') {
        const failure = await ready;
        if (failure) {
          sendError(response, request.method, 500, failure.code || 'STATE_UNREADABLE', '本机打卡记录暂时无法读取，原文件没有被改动。');
          return;
        }
        if (path === '/api/state') {
          sendJson(response, request.method, 200, store.snapshot());
          return;
        }
        const name = '办公室训练打卡记录.csv';
        send(
          response,
          request.method,
          200,
          {
            'content-type': 'text/csv; charset=utf-8',
            'content-disposition': "attachment; filename=\"office-training-checkin.csv\"; filename*=UTF-8''" + encodeURIComponent(name),
          },
          store.csv(),
        );
        return;
      }
      if (path === '/api/mutate') {
        response.writeHead(405, { ...BASE_HEADERS, allow: 'POST', 'content-type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify({ error: { code: 'METHOD_NOT_ALLOWED', message: '只接受 POST' } }));
        return;
      }
      sendError(response, request.method, 404, 'NOT_FOUND', '未找到');
      return;
    }

    if (method === 'POST' && path === '/api/mutate') {
      const failure = await ready;
      if (failure) {
        sendError(response, method, 500, failure.code || 'STATE_UNREADABLE', '本机打卡记录暂时无法读取，原文件没有被改动。');
        return;
      }
      const body = await readJsonBody(request);
      const result = await store.mutate(body.op, body);
      sendJson(response, method, 200, result);
      return;
    }

    sendError(response, method, 404, 'NOT_FOUND', '未找到');
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error) => {
      context.logger?.error('miniapp.request.failed', { code: error.code || 'unknown' });
      if (response.writableEnded || response.destroyed) return;
      if (error.status) {
        sendError(response, request.method, error.status, error.code || 'BAD_REQUEST', error.message);
        return;
      }
      if (!response.headersSent) sendError(response, request.method, 500, 'INTERNAL', '服务内部错误');
      else response.end();
    });
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolve();
    });
  });
  context.logger?.info('miniapp.runtime.listening');

  let disposal;
  const dispose = () => {
    if (disposal) return disposal;
    context.signal.removeEventListener('abort', onAbort);
    disposal = new Promise((resolve, reject) => {
      const timer = setTimeout(() => server.closeAllConnections?.(), 1000);
      timer.unref?.();
      server.close((error) => {
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      });
      server.closeIdleConnections?.();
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
