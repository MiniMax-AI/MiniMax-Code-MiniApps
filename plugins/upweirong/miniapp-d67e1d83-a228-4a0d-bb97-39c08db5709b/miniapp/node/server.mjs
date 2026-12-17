// @ts-check

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';

import { httpError } from './errors.mjs';
import { createLibraryService } from './library.mjs';
import { fetchRemoteImage, MAX_IMAGE_BYTES, sniffImageMime } from './media.mjs';
import { ensureDemoLibrary } from './seed.mjs';
import {
  describeSession,
  isWriteMethod,
  OWNER_KEY_HEADER,
  READ_ONLY_CODE,
  READ_ONLY_MESSAGE,
  readOwnerKey,
  readShareBase,
} from './session.mjs';

/** @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext */
/** @typedef {import('./miniapp-api.js').MiniAppLifecycle} MiniAppLifecycle */

const MAX_JSON_BYTES = 512 * 1024;
const MAX_THUMB_BYTES = 8 * 1024 * 1024;

const MIME_BY_EXTENSION = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

/**
 * @param {MiniAppContext} context
 * @returns {Promise<MiniAppLifecycle>}
 */
export async function start(context) {
  const library = await createLibraryService(context);
  const clientRoot = join(context.pluginRoot, 'miniapp/client');
  const clientEntry = await readFile(join(clientRoot, 'index.html'));
  let seedPromise = null;

  const server = createServer((request, response) => {
    handle(request, response).catch((error) => {
      const status = Number(error?.statusCode) || 500;
      if (status >= 500) {
        context.logger.error('miniapp.request.failed', {
          message: String(error?.message ?? error),
          path: request.url ?? '',
        });
      }
      if (response.headersSent) {
        response.end();
        return;
      }
      sendJson(response, status, {
        error: error?.code ?? 'internal_error',
        message: status >= 500 ? '服务器内部错误，请稍后重试' : String(error?.message ?? error),
      });
    });
  });

  await listen(server, context.listen.host, context.listen.port);
  context.logger.info('miniapp.runtime.listening', { port: context.listen.port });

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    library.close();
    await close(server);
  };
  const onAbort = () => {
    void dispose().catch(() => undefined);
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };

  /**
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   */
  async function handle(request, response) {
    const rawUrl = request.url ?? '/';
    const url = new URL(rawUrl, 'http://miniapp.local');
    const pathname = safeDecode(url.pathname);
    const method = (request.method ?? 'GET').toUpperCase();

    const ownerKey = readOwnerKey();
    const providedKey = request.headers[OWNER_KEY_HEADER] ?? '';

    if (pathname === '/api/session' && method === 'GET') {
      sendJson(
        response,
        200,
        describeSession({ ownerKey, provided: providedKey, shareBase: readShareBase() }),
      );
      return;
    }

    // Every write needs the owner key, so a shared link stays read-only even
    // when the reader drops the `mode=view` parameter or calls the API by hand.
    if (isWriteMethod(method) && ownerKey && !describeSession({ ownerKey, provided: providedKey }).canWrite) {
      throw httpError(403, READ_ONLY_CODE, READ_ONLY_MESSAGE);
    }

    if (pathname === '/api/events' && method === 'GET') {
      library.openEvents(request, response);
      return;
    }

    if (pathname === '/api/library' && method === 'GET') {
      if (!seedPromise) {
        seedPromise = ensureDemoLibrary(library).catch((error) => {
          context.logger.warn('miniapp.seed.failed', { message: String(error?.message ?? error) });
          return null;
        });
      }
      await seedPromise;
      sendJson(response, 200, library.snapshot());
      return;
    }

    if (pathname === '/api/albums' && method === 'POST') {
      const body = await readJson(request);
      const album = await library.createAlbum(body);
      sendJson(response, 201, { album });
      return;
    }

    const albumMatch = /^\/api\/albums\/([a-z0-9][a-z0-9-]{0,63})$/.exec(pathname);
    if (albumMatch) {
      const albumId = albumMatch[1];
      if (method === 'PATCH') {
        const body = await readJson(request);
        sendJson(response, 200, { album: await library.updateAlbum(albumId, body) });
        return;
      }
      if (method === 'DELETE') {
        await library.deleteAlbum(albumId);
        sendJson(response, 200, { ok: true });
        return;
      }
    }

    const albumSceneMatch = /^\/api\/albums\/([a-z0-9][a-z0-9-]{0,63})\/scenes$/.exec(pathname);
    if (albumSceneMatch && method === 'POST') {
      const bytes = await readBody(request, MAX_IMAGE_BYTES);
      const mime = sniffImageMime(bytes);
      if (!mime) throw httpError(415, 'unsupported_image', '请上传 JPG、PNG 或 WebP 图片');
      const scene = await library.createScene(albumSceneMatch[1], {
        title: url.searchParams.get('title') ?? '',
        description: url.searchParams.get('description') ?? '',
        bytes,
        mime,
        width: toDimension(url.searchParams.get('w')),
        height: toDimension(url.searchParams.get('h')),
        source: { kind: 'upload' },
      });
      sendJson(response, 201, { scene });
      return;
    }

    const albumSceneOrderMatch = /^\/api\/albums\/([a-z0-9][a-z0-9-]{0,63})\/scenes\/order$/.exec(pathname);
    if (albumSceneOrderMatch && method === 'PUT') {
      const body = await readJson(request);
      const albumId = albumSceneOrderMatch[1];
      // The order of an album is changed in two ways: the client sends the
      // whole new order after a drag, or it sends one scene with the position
      // it should take. Both end in the same stored order.
      const album = body.sceneIds
        ? await library.reorderScenes(albumId, body.sceneIds)
        : await library.moveSceneToPosition(albumId, body.sceneId, body.position);
      sendJson(response, 200, { album });
      return;
    }

    if (pathname === '/api/scenes/import' && method === 'POST') {
      const body = await readJson(request);
      const target = String(body.url ?? '').trim();
      if (!target) throw httpError(400, 'invalid_url', '请填写图片链接');
      const remote = await fetchRemoteImage(target);
      const scene = await library.createScene(String(body.albumId ?? ''), {
        title: body.title || '链接导入场景',
        description: body.description || '',
        bytes: remote.bytes,
        mime: remote.mime,
        source: { kind: 'url', origin: remote.finalUrl },
      });
      sendJson(response, 201, { scene });
      return;
    }

    const sceneMatch = /^\/api\/scenes\/([a-z0-9][a-z0-9-]{0,63})$/.exec(pathname);
    if (sceneMatch) {
      const sceneId = sceneMatch[1];
      if (method === 'PATCH') {
        const body = await readJson(request);
        sendJson(response, 200, { scene: await library.updateScene(sceneId, body) });
        return;
      }
      if (method === 'DELETE') {
        await library.deleteScene(sceneId);
        sendJson(response, 200, { ok: true });
        return;
      }
    }

    const sceneImageMatch = /^\/api\/scenes\/([a-z0-9][a-z0-9-]{0,63})\/image$/.exec(pathname);
    if (sceneImageMatch && method === 'PUT') {
      const bytes = await readBody(request, MAX_IMAGE_BYTES);
      const mime = sniffImageMime(bytes);
      if (!mime) throw httpError(415, 'unsupported_image', '请上传 JPG、PNG 或 WebP 图片');
      const scene = await library.replaceSceneImage(sceneImageMatch[1], {
        bytes,
        mime,
        width: toDimension(url.searchParams.get('w')),
        height: toDimension(url.searchParams.get('h')),
      });
      sendJson(response, 200, { scene });
      return;
    }

    const sceneThumbMatch = /^\/api\/scenes\/([a-z0-9][a-z0-9-]{0,63})\/thumb$/.exec(pathname);
    if (sceneThumbMatch && method === 'PUT') {
      const bytes = await readBody(request, MAX_THUMB_BYTES);
      const mime = sniffImageMime(bytes);
      if (!mime) throw httpError(415, 'unsupported_image', '请上传 JPG、PNG 或 WebP 图片');
      const scene = await library.setSceneThumb(sceneThumbMatch[1], {
        bytes,
        mime,
        width: toDimension(url.searchParams.get('w')),
        height: toDimension(url.searchParams.get('h')),
      });
      sendJson(response, 200, { scene });
      return;
    }

    const mediaMatch = /^\/api\/media\/([a-z0-9][a-z0-9-]{0,63})(\/thumb)?$/.exec(pathname);
    if (mediaMatch && method === 'GET') {
      const media = await library.readMedia(mediaMatch[1], mediaMatch[2] ? 'thumb' : 'image');
      response.writeHead(200, {
        'content-type': media.mime,
        'content-length': media.bytes.length,
        'cache-control': 'public, max-age=31536000, immutable',
      });
      response.end(media.bytes);
      return;
    }

    if (pathname.startsWith('/assets/')) {
      const fileName = pathname.slice('/assets/'.length);
      await serveClientFile(clientRoot, fileName, response);
      return;
    }

    if (method === 'GET' && (pathname === '/' || pathname === '/dashboard' || pathname.startsWith('/dashboard/'))) {
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      });
      response.end(clientEntry);
      return;
    }

    sendJson(response, 404, { error: 'not_found', message: '请求的资源不存在' });
  }
}

/**
 * @param {string | null} value
 * @returns {number | null}
 */
function toDimension(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : null;
}

/**
 * @param {string} value
 * @returns {string}
 */
function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * @param {string} clientRoot
 * @param {string} fileName
 * @param {import('node:http').ServerResponse} response
 */
async function serveClientFile(clientRoot, fileName, response) {
  const relative = normalize(fileName).replace(/^[\\/]+/, '');
  if (!relative || relative.includes(`..${sep}`) || relative === '..') {
    sendJson(response, 404, { error: 'not_found', message: '请求的资源不存在' });
    return;
  }
  const extension = extname(relative).toLowerCase();
  const contentType = MIME_BY_EXTENSION[extension];
  if (!contentType) {
    sendJson(response, 404, { error: 'not_found', message: '请求的资源不存在' });
    return;
  }
  try {
    const bytes = await readFile(join(clientRoot, relative));
    response.writeHead(200, {
      'content-type': contentType,
      'content-length': bytes.length,
      'cache-control': 'no-cache',
    });
    response.end(bytes);
  } catch {
    sendJson(response, 404, { error: 'not_found', message: '请求的资源不存在' });
  }
}

/**
 * @param {import('node:http').ServerResponse} response
 * @param {number} status
 * @param {unknown} payload
 */
function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  response.end(body);
}

/**
 * @param {import('node:http').IncomingMessage} request
 * @param {number} limit
 * @returns {Promise<Buffer>}
 */
function readBody(request, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(request.headers['content-length'] || 0);
    if (declared && declared > limit) {
      request.resume();
      reject(httpError(413, 'payload_too_large', '上传内容超过大小上限'));
      return;
    }
    const chunks = [];
    let total = 0;
    let settled = false;
    request.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > limit) {
        settled = true;
        request.resume();
        reject(httpError(413, 'payload_too_large', '上传内容超过大小上限'));
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    request.on('error', (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
  });
}

/**
 * @param {import('node:http').IncomingMessage} request
 * @returns {Promise<Record<string, unknown>>}
 */
async function readJson(request) {
  const bytes = await readBody(request, MAX_JSON_BYTES);
  if (!bytes.length) return {};
  try {
    const parsed = JSON.parse(bytes.toString('utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    throw httpError(400, 'invalid_json', '请求内容不是合法的 JSON');
  }
  throw httpError(400, 'invalid_json', '请求内容不是合法的 JSON');
}

/**
 * @param {import('node:http').Server} server
 * @param {string} host
 * @param {number} port
 */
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

/**
 * @param {import('node:http').Server} server
 */
function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
    server.closeAllConnections?.();
  });
}
