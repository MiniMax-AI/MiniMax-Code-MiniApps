import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { AppError, createStore } from './store.mjs';

const MAX_BODY_BYTES = 1_000_000;

function log(context, level, code, fields) {
  try {
    const fn = context.logger && context.logger[level];
    if (typeof fn === 'function') fn.call(context.logger, code, fields);
  } catch {
    // Logging must not affect request handling.
  }
}

function sendJson(response, status, payload, extraHeaders = {}) {
  if (response.headersSent) return;
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extraHeaders,
  });
  response.end(body);
}

function sendHtml(response, html) {
  if (response.headersSent) return;
  response.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': Buffer.byteLength(html),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  });
  response.end(html);
}

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    const contentType = String(request.headers['content-type'] || '').toLowerCase();
    if (!contentType.startsWith('application/json')) {
      reject(new AppError('UNSUPPORTED_MEDIA_TYPE', '请使用 JSON 格式提交请求', 415));
      return;
    }
    const chunks = [];
    let total = 0;
    let settled = false;
    request.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        settled = true;
        reject(new AppError('PAYLOAD_TOO_LARGE', '请求内容过大', 413));
        request.resume();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        const data = text ? JSON.parse(text) : {};
        if (!data || typeof data !== 'object' || Array.isArray(data)) {
          reject(new AppError('INVALID_JSON', '请求内容格式不正确', 400));
          return;
        }
        resolve(data);
      } catch {
        reject(new AppError('INVALID_JSON', '请求内容不是有效的 JSON', 400));
      }
    });
    request.on('error', () => {
      if (settled) return;
      settled = true;
      reject(new AppError('REQUEST_ERROR', '读取请求失败', 400));
    });
  });
}

function decodeId(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new AppError('INVALID_ID', '请求标识不正确', 400);
  }
}

function methodNotAllowed(response, allowed) {
  sendJson(response, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: '请求方法不受支持' } }, { allow: allowed.join(', ') });
}

async function handleRequest(request, response, context, store, clientEntry) {
  const url = new URL(request.url ?? '/', 'http://miniapp.local');
  const pathname = url.pathname;
  const method = (request.method || 'GET').toUpperCase();

  if (pathname === '/dashboard' || pathname === '/dashboard/') {
    if (method !== 'GET') {
      methodNotAllowed(response, ['GET']);
      return;
    }
    sendHtml(response, clientEntry);
    return;
  }

  if (pathname === '/api/state') {
    if (method !== 'GET') {
      methodNotAllowed(response, ['GET']);
      return;
    }
    sendJson(response, 200, { state: await store.getState() });
    return;
  }

  if (pathname === '/api/import/scan') {
    if (method !== 'GET') {
      methodNotAllowed(response, ['GET']);
      return;
    }
    sendJson(response, 200, await store.scanImports());
    return;
  }

  if (pathname === '/api/import') {
    if (method !== 'POST') {
      methodNotAllowed(response, ['POST']);
      return;
    }
    const body = await readJsonBody(request);
    sendJson(response, 200, await store.importUpdates(body));
    return;
  }

  if (pathname === '/api/updates') {
    if (method !== 'POST') {
      methodNotAllowed(response, ['POST']);
      return;
    }
    const body = await readJsonBody(request);
    sendJson(response, 201, await store.addUpdate(body));
    return;
  }

  const updateMatch = pathname.match(/^\/api\/updates\/([^/]+)$/);
  if (updateMatch) {
    const id = decodeId(updateMatch[1]);
    if (method === 'PUT' || method === 'PATCH') {
      const body = await readJsonBody(request);
      sendJson(response, 200, await store.updateUpdate(id, body));
      return;
    }
    if (method === 'DELETE') {
      sendJson(response, 200, await store.deleteUpdate(id));
      return;
    }
    methodNotAllowed(response, ['PUT', 'PATCH', 'DELETE']);
    return;
  }

  if (pathname === '/api/projects') {
    if (method !== 'POST') {
      methodNotAllowed(response, ['POST']);
      return;
    }
    const body = await readJsonBody(request);
    sendJson(response, 201, await store.addProject(body));
    return;
  }

  const projectMatch = pathname.match(/^\/api\/projects\/([^/]+)$/);
  if (projectMatch) {
    const id = decodeId(projectMatch[1]);
    if (method === 'PUT' || method === 'PATCH') {
      const body = await readJsonBody(request);
      sendJson(response, 200, await store.updateProject(id, body));
      return;
    }
    if (method === 'DELETE') {
      sendJson(response, 200, await store.deleteProject(id));
      return;
    }
    methodNotAllowed(response, ['PUT', 'PATCH', 'DELETE']);
    return;
  }

  sendJson(response, 404, { error: { code: 'NOT_FOUND', message: '接口不存在' } });
}

export async function start(context) {
  const clientEntry = await readFile(join(context.pluginRoot, 'miniapp/client/index.html'), 'utf8');
  const store = createStore({ dataDir: context.dataDir, logger: context.logger });

  const server = createServer((request, response) => {
    handleRequest(request, response, context, store, clientEntry).catch((error) => {
      if (response.headersSent) {
        try {
          response.destroy();
        } catch {
          // Ignore.
        }
        return;
      }
      if (error instanceof AppError) {
        sendJson(response, error.status || 400, { error: { code: error.code, message: error.message } });
        return;
      }
      log(context, 'error', 'updates.request.failed', { code: (error && error.code) || 'INTERNAL' });
      sendJson(response, 500, { error: { code: 'INTERNAL', message: '服务器暂时无法处理请求，请稍后重试' } });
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
  log(context, 'info', 'updates.runtime.listening', {});

  let disposal = null;
  const dispose = () => {
    if (disposal) return disposal;
    context.signal.removeEventListener('abort', onAbort);
    disposal = new Promise((resolve) => {
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        try {
          server.closeAllConnections?.();
        } catch {
          // Ignore.
        }
        finish();
      }, 1500);
      server.close(() => finish());
      try {
        server.closeIdleConnections?.();
      } catch {
        // Ignore.
      }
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
