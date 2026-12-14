// @ts-check
// 手势吉他 Mini App 运行时：把 miniapp/client 作为静态站点伺服在 Host 分配的回环端口上。
// 摄像头画面、手部模型与音频合成全部在本机完成，Node 侧只负责发文件。

import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';

/** @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext */
/** @typedef {import('./miniapp-api.js').MiniAppLifecycle} MiniAppLifecycle */

const SURFACE_PATH = '/dashboard';

/** 扩展名 -> Content-Type。.wasm 必须是 application/wasm，否则 MediaPipe 无法实例化。 */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.task': 'application/octet-stream',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8'
};

/**
 * @param {MiniAppContext} context
 * @returns {Promise<MiniAppLifecycle>}
 */
export async function start(context) {
  const clientRoot = join(context.pluginRoot, 'miniapp', 'client');

  const server = createServer((request, response) => {
    void handle(request, response, clientRoot).catch((error) => {
      context.logger.error('miniapp.request.failed', { message: String(error && error.message) });
      if (!response.headersSent) {
        response.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      }
      response.end('internal error');
    });
  });

  await listen(server, context.listen.host, context.listen.port);
  context.logger.info('gesture-guitar.listening', { surface: SURFACE_PATH });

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

/**
 * @param {import('node:http').IncomingMessage} request
 * @param {import('node:http').ServerResponse} response
 * @param {string} clientRoot
 */
async function handle(request, response, clientRoot) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return send(response, 405, { 'content-type': 'text/plain; charset=utf-8', allow: 'GET, HEAD' }, 'method not allowed');
  }

  const url = new URL(request.url ?? '/', 'http://miniapp.local');
  const pathname = decodeURIComponent(url.pathname);

  // Host 保留前缀，不能被这个服务占用。
  if (pathname.startsWith('/__mavis/')) {
    return send(response, 404, { 'content-type': 'text/plain; charset=utf-8' }, 'not found');
  }

  if (pathname === '/api/health') {
    const body = JSON.stringify({ ok: true, app: 'gesture-guitar', surface: SURFACE_PATH });
    return send(response, 200, { 'content-type': MIME['.json'], 'cache-control': 'no-store' }, body);
  }

  const relative = pathname === '/' || pathname === SURFACE_PATH ? 'index.html' : pathname.replace(/^\/+/, '');
  const target = normalize(join(clientRoot, relative));
  if (target !== clientRoot && !target.startsWith(clientRoot + sep)) {
    return send(response, 403, { 'content-type': 'text/plain; charset=utf-8' }, 'forbidden');
  }

  let info;
  try {
    info = await stat(target);
  } catch {
    return send(response, 404, { 'content-type': 'text/plain; charset=utf-8' }, 'not found');
  }
  if (!info.isFile()) {
    return send(response, 404, { 'content-type': 'text/plain; charset=utf-8' }, 'not found');
  }

  const ext = extname(target).toLowerCase();
  // vendor/ 下是 27MB 的模型与 WASM，按内容寻址不会变，给长缓存；
  // 其余文件每次改动都要立刻可见。
  const immutable = relative.startsWith('vendor/');
  const headers = {
    'content-type': MIME[ext] ?? 'application/octet-stream',
    'content-length': String(info.size),
    'cache-control': immutable ? 'public, max-age=86400' : 'no-store'
  };

  if (request.method === 'HEAD') {
    response.writeHead(200, headers);
    response.end();
    return;
  }

  response.writeHead(200, headers);
  const stream = createReadStream(target);
  stream.on('error', () => response.destroy());
  response.on('close', () => stream.destroy());
  stream.pipe(response);
}

/**
 * @param {import('node:http').ServerResponse} response
 * @param {number} status
 * @param {Record<string, string>} headers
 * @param {string} body
 */
function send(response, status, headers, body) {
  response.writeHead(status, { ...headers, 'content-length': String(Buffer.byteLength(body)) });
  response.end(body);
}

function listen(server, host, port) {
  return new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      resolve(undefined);
    });
  });
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve(undefined)));
  });
}
