// @ts-check
// MiniMax Pet — Codex Pet Mini App Node entry. Serves the pet page, static client assets, and the pet API.

import { open, readFile, realpath } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';

import { PET_ID_PATTERN, PetError, createPetStore } from './pet-store.mjs';
import { PreferenceError, createPreferenceStore } from './preferences-store.mjs';
import { createDesktopDrag } from './desktop-drag.mjs';
import { createMiniMaxQuota } from './minimax-quota.mjs';
import { createCompletionStore } from './completion-store.mjs';
import { readDesktopCatalog, readDesktopAsset } from './desktop-catalog.mjs';
import { deliveryFormat } from '../client/delivery-formats.mjs';
import { createPreviewLauncher, previewWindowBounds } from './preview-window.mjs';

/**
 * @typedef {{ debug(m: string, f?: object): void, info(m: string, f?: object): void, warn(m: string, f?: object): void, error(m: string, f?: object): void }} Logger
 * @typedef {{ pluginId: string, pluginRoot: string, dataDir: string, listen: { host: string, port: number }, signal: AbortSignal, logger: Logger }} MiniAppContext
 * @typedef {import('node:http').IncomingMessage} Req
 * @typedef {import('node:http').ServerResponse} Res
 */

const BODY_LIMIT = 12 * 1024 * 1024;
const DRAIN_LIMIT = 4 * BODY_LIMIT;
const IMAGE_LIMIT = 20 * 1024 * 1024;
const TEXT_PREVIEW_LIMIT = 512 * 1024;
const PREVIEW_LIFETIME = 8 * 60 * 60 * 1000;
const MAX_PREVIEWS = 32;

const ASSET_MIME = /** @type {Record<string, string>} */ ({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
});

class HttpError extends Error {
  /** @param {number} status @param {string} code @param {string} message @param {Record<string, string>} [headers] */
  constructor(status, code, message, headers) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

/**
 * @param {MiniAppContext} context
 * @returns {Promise<{ dispose(): Promise<void> }>}
 */
export async function start(context, { launchPreview = createPreviewLauncher(context.dataDir) } = {}) {
  const clientRoot = resolve(context.pluginRoot, 'miniapp', 'client');
  const logger = context.logger;
  const store = createPetStore({ clientRoot, dataDir: context.dataDir, logger });
  const preferences = createPreferenceStore({ dataDir: context.dataDir });
  const completions = createCompletionStore(context.dataDir);
  const previews = new Map();
  const desktopDrag = process.platform === 'win32' ? createDesktopDrag(context.pluginRoot) : null;
  let quota;
  /** @type {string | null} */
  let clientRootReal = null;

  async function getClientRootReal() {
    if (!clientRootReal) clientRootReal = await realpath(clientRoot);
    return clientRootReal;
  }

  async function requireDataAccess(key) {
    if (!(await preferences.get()).preferences[key]) {
      throw new HttpError(403, 'access_disabled', 'enable this access in MiniMax Pet settings');
    }
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error) => {
      if (error instanceof HttpError || error instanceof PetError || error instanceof PreferenceError) {
        const headers = error instanceof HttpError ? error.headers : undefined;
        sendError(response, error.status, error.code, error.message, headers);
        return;
      }
      logger.error('pet.http.internal_error', { errno: errnoCode(error) });
      sendError(response, 500, 'internal_error', 'internal error');
    });
  });

  /** @param {Req} request @param {Res} response */
  async function handle(request, response) {
    const rawUrl = request.url ?? '';
    if (!rawUrl.startsWith('/')) throw new HttpError(400, 'bad_request', 'invalid request target');
    const queryAt = rawUrl.indexOf('?');
    const path = queryAt === -1 ? rawUrl : rawUrl.slice(0, queryAt);
    const method = request.method ?? 'GET';

    if (path === '/pet') {
      requireMethod(method, ['GET']);
      return servePage(response);
    }
    if (path.startsWith('/assets/')) {
      requireMethod(method, ['GET']);
      return serveAsset(response, path.slice('/assets/'.length));
    }
    if (path === '/api/session-asset') {
      requireMethod(method, ['GET']);
      requireLocalOrigin(request);
      await requireDataAccess('desktopDataEnabled');
      return serveSessionAsset(response, new URLSearchParams(queryAt === -1 ? '' : rawUrl.slice(queryAt + 1)));
    }
    if (path === '/api/delivery-preview') {
      requireMethod(method, ['POST']);
      const origin = requireLocalOrigin(request);
      await requireDataAccess('desktopDataEnabled');
      const body = await readJsonBody(request, 16 * 1024);
      const params = new URLSearchParams();
      for (const field of ['session', 'node', 'file']) {
        if (typeof body?.asset?.[field] === 'string') params.set(field, body.asset[field]);
      }
      const { format, name } = await resolveSessionAsset(params);
      const token = randomBytes(24).toString('base64url');
      const title = typeof body?.title === 'string' ? body.title.trim().slice(0, 300) : '';
      const theme = body?.theme === 'dark' || body?.theme === 'light' ? body.theme : '';
      const language = typeof body?.language === 'string' && /^zh\b/iu.test(body.language) ? 'zh-Hans' : 'en';
      if (previews.size >= MAX_PREVIEWS) previews.delete(previews.keys().next().value);
      previews.set(token, { params, title: title || name, kind: format.kind, theme, language, expires: Date.now() + PREVIEW_LIFETIME });
      try {
        await launchPreview({ url: `${origin}/preview/${token}`, bounds: previewWindowBounds(body?.area) });
      } catch {
        previews.delete(token);
        throw new HttpError(503, 'preview_window_unavailable', 'preview window unavailable');
      }
      return sendJson(response, 200, { opened: true });
    }
    if (path.startsWith('/preview/')) {
      requireMethod(method, ['GET']);
      const route = /^\/preview\/([\w-]{32})(?:\/(info|content))?$/u.exec(path);
      const preview = route && previews.get(route[1]);
      if (!preview || preview.expires <= Date.now()) throw notFound();
      await requireDataAccess('desktopDataEnabled');
      if (!route[2]) {
        const html = await readFile(join(clientRoot, 'delivery-preview.html'));
        response.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer',
          'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
        });
        response.end(html);
        return;
      }
      requireLocalOrigin(request);
      if (route[2] === 'content') return serveSessionAsset(response, preview.params);
      return sendJson(response, 200, { title: preview.title, kind: preview.kind, theme: preview.theme, language: preview.language });
    }
    if (path === '/api/completions' || path === '/api/desktop-catalog') {
      if ((request.headers['sec-fetch-site'] && request.headers['sec-fetch-site'] !== 'same-origin') ||
          (request.headers.origin && request.headers.origin !== `http://${request.headers.host}`)) {
        throw new HttpError(403, 'origin_not_allowed', 'cross-origin access not allowed');
      }
      if (path === '/api/desktop-catalog') {
        requireMethod(method, ['GET']);
        await requireDataAccess('desktopDataEnabled');
        const catalog = await readDesktopCatalog();
        if (!catalog) throw new HttpError(503, 'desktop_catalog_unavailable', 'desktop catalog unavailable');
        return sendJson(response, 200, catalog);
      }
      requireMethod(method, ['GET', 'POST']);
      if (method === 'GET') return sendJson(response, 200, { records: await completions.get() });
      await completions.apply(await readJsonBody(request, 64 * 1024));
      return sendJson(response, 200, { saved: true });
    }
    if (path === '/api/minimax-quota') {
      requireMethod(method, ['GET']);
      const origin = request.headers.origin;
      const fetchSite = request.headers['sec-fetch-site'];
      if ((fetchSite && fetchSite !== 'same-origin') || (origin && origin !== `http://${request.headers.host}`)) {
        throw new HttpError(403, 'origin_not_allowed', 'cross-origin access not allowed');
      }
      await requireDataAccess('quotaEnabled');
      quota ??= createMiniMaxQuota();
      return sendJson(response, 200, await quota.get());
    }
    if (path === '/api/preferences') {
      requireMethod(method, ['GET', 'PATCH']);
      if (method === 'GET') return sendJson(response, 200, await preferences.get());
      // This local API stores preferences only. Reject explicit cross-origin browser writes.
      const origin = request.headers.origin;
      if (origin && origin !== `http://${request.headers.host}`) throw new HttpError(403, 'origin_not_allowed', 'cross-origin write not allowed');
      const condition = request.headers['if-none-match'];
      if (condition !== undefined && condition !== '*') throw new HttpError(400, 'invalid_preferences_condition', 'only If-None-Match: * is supported');
      const patch = await readJsonBody(request, 16 * 1024);
      if (patch && (Object.hasOwn(patch, 'desktopDataEnabled') || Object.hasOwn(patch, 'quotaEnabled'))) requireLocalOrigin(request);
      const result = await preferences.patch(patch, { onlyIfUnpersisted: condition === '*' });
      if (patch.quotaEnabled === false) {
        quota?.dispose();
        quota = undefined;
      }
      if (patch.desktopDataEnabled === false) previews.clear();
      return sendJson(response, 200, result);
    }
    if (path === '/api/desktop-drag') {
      requireMethod(method, ['POST']);
      const origin = request.headers.origin;
      if (request.headers['sec-fetch-site'] === 'cross-site' || (origin && origin !== `http://${request.headers.host}`)) {
        throw new HttpError(403, 'origin_not_allowed', 'cross-origin write not allowed');
      }
      const body = await readJsonBody(request, 512);
      const action = body?.action;
      if (action !== 'warm' && action !== 'stop' && action !== 'drag') {
        throw new HttpError(400, 'invalid_drag_action', 'invalid desktop drag action');
      }
      let command = action;
      if (action === 'drag') {
        const { dx, dy } = body;
        if (![dx, dy].every((offset) => Number.isInteger(offset) && Math.abs(offset) <= 512)) {
          throw new HttpError(400, 'invalid_drag_offset', 'invalid desktop drag offset');
        }
        command = `drag ${dx} ${dy}`;
      }
      try {
        return sendJson(response, 200, { ok: await desktopDrag?.send(command) === true });
      } catch {
        return sendJson(response, 200, { ok: false });
      }
    }
    if (path === '/api/pets') {
      requireMethod(method, ['GET', 'POST']);
      if (method === 'GET') {
        return sendJson(response, 200, { pets: await store.listPets() });
      }
      const body = await readJsonBody(request);
      const pet = await store.importPet(body);
      return sendJson(response, 201, { pet });
    }
    if (path.startsWith('/api/pets/')) {
      const segments = splitSegments(path.slice('/api/pets/'.length));
      if (!segments || segments.length !== 1) throw notFound();
      requireMethod(method, ['DELETE']);
      await store.deletePet(segments[0]);
      response.writeHead(204, { 'cache-control': 'no-store' });
      response.end();
      return;
    }
    if (path.startsWith('/imported/')) {
      const segments = splitSegments(path.slice('/imported/'.length));
      if (!segments || segments.length !== 2) throw notFound();
      requireMethod(method, ['GET']);
      const [id, file] = segments;
      if (!PET_ID_PATTERN.test(id)) throw notFound();
      const resolved = await store.resolveImportedFile(id, file);
      if (!resolved) throw notFound();
      return sendFile(response, resolved.path, resolved.contentType);
    }
    throw notFound();
  }

  /** @param {Res} response */
  async function servePage(response) {
    let html;
    try {
      html = await readFile(join(clientRoot, 'index.html'));
    } catch (error) {
      if (errnoCode(error) === 'ENOENT') {
        throw new HttpError(503, 'client_missing', 'client index.html is not available');
      }
      throw error;
    }
    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-length': String(html.length),
      'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff',
    });
    response.end(html);
  }

  /** @param {Res} response @param {string} rawRest */
  async function serveAsset(response, rawRest) {
    const segments = splitSegments(rawRest);
    if (!segments) throw notFound();
    const contentType = ASSET_MIME[extname(segments[segments.length - 1]).toLowerCase()];
    if (!contentType) throw notFound();
    const candidate = resolve(clientRoot, ...segments);
    if (!isInside(candidate, clientRoot)) throw notFound();
    let real;
    let rootReal;
    try {
      [real, rootReal] = await Promise.all([realpath(candidate), getClientRootReal()]);
    } catch {
      throw notFound();
    }
    if (!isInside(real, rootReal)) throw notFound();
    return sendFile(response, real, contentType);
  }

  await listen(server, context.listen.host, context.listen.port);
  logger.info('pet.runtime.listening');

  /** @type {Promise<void> | null} */
  let disposing = null;
  const dispose = () => {
    disposing ??= (async () => {
      context.signal.removeEventListener('abort', onAbort);
      server.closeAllConnections();
      quota?.dispose();
      await Promise.all([close(server), desktopDrag?.dispose(), completions.flush()]);
      logger.info('pet.runtime.disposed');
    })();
    return disposing;
  };
  const onAbort = () => {
    void dispose();
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}

/**
 * Splits a raw path remainder into decoded segments. Returns null when any segment is empty, `.`, `..`,
 * contains a backslash, NUL, or `/` after decoding, or fails percent-decoding.
 * @param {string} raw
 * @returns {string[] | null}
 */
function splitSegments(raw) {
  if (raw.length === 0 || raw.includes('\\')) return null;
  /** @type {string[]} */
  const out = [];
  for (const part of raw.split('/')) {
    let decoded;
    try {
      decoded = decodeURIComponent(part);
    } catch {
      return null;
    }
    if (
      decoded.length === 0 ||
      decoded === '.' ||
      decoded === '..' ||
      decoded.includes('/') ||
      decoded.includes('\\') ||
      decoded.includes('\0')
    ) {
      return null;
    }
    out.push(decoded);
  }
  return out;
}

/** @param {string} child @param {string} parent */
function isInside(child, parent) {
  return child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
}

/** @param {string} method @param {string[]} allowed */
function requireMethod(method, allowed) {
  if (!allowed.includes(method)) {
    throw new HttpError(405, 'method_not_allowed', `method ${method} not allowed`, { allow: allowed.join(', ') });
  }
}

function notFound() {
  return new HttpError(404, 'not_found', 'not found');
}

/** @param {Req} request */
function requireLocalOrigin(request) {
  const host = request.headers.host || '';
  const origin = `http://${host}`;
  if (!/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/iu.test(host) ||
      request.headers['sec-fetch-site'] !== 'same-origin' ||
      (request.headers.origin && request.headers.origin !== origin)) {
    throw new HttpError(403, 'origin_not_allowed', 'cross-origin access not allowed');
  }
  return origin;
}

/** @param {unknown} path @returns {path is string} */
function isLocalAbsolutePath(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) return false;
  return process.platform === 'win32' ? /^[a-z]:[/\\][^:\0]*$/iu.test(path) : !path.startsWith('//') && !path.includes('\0');
}

/** @param {URLSearchParams} params */
async function resolveSessionAsset(params) {
  const id = params.get('session') || '';
  const node = params.get('node') || '';
  const path = params.get('file') || '';
  if (!/^[\w.:-]{1,128}$/u.test(id) || (node ? path || !/^[\w-]{1,128}$/u.test(node) : path.length > 2048 || !isLocalAbsolutePath(path))) throw notFound();
  // Only the indexed delivery supplies the file path and its permitted workspace.
  const asset = await readDesktopAsset(id, { nodeId: node, path });
  if (!asset || !isLocalAbsolutePath(asset.path) || !isLocalAbsolutePath(asset.workspace)) throw notFound();
  const format = deliveryFormat(asset.path);
  if (!format || (node && format.kind !== 'image')) throw notFound();
  const [file, workspace] = await Promise.all([realpath(asset.path), realpath(asset.workspace)]).catch(() => []);
  if (!file || !workspace || !isLocalAbsolutePath(file) || !isLocalAbsolutePath(workspace)) throw notFound();
  const child = relative(workspace, file);
  if (!child || child === '..' || child.startsWith('..' + sep) || isAbsolute(child)) throw notFound();
  return { file, format, name: asset.path.split(/[/\\]/u).at(-1) };
}

/** @param {Res} response @param {URLSearchParams} params */
async function serveSessionAsset(response, params) {
  const { file, format } = await resolveSessionAsset(params);
  return sendFile(response, file, format.mime, format.kind);
}

/** @param {import('node:fs/promises').FileHandle} file @param {string} type */
async function hasRasterSignature(file, type) {
  const head = Buffer.alloc(12);
  const { bytesRead } = await file.read(head, 0, head.length, 0);
  if (bytesRead < head.length) return false;
  if (type === 'image/jpeg') return head.subarray(0, 3).toString('hex') === 'ffd8ff';
  if (type === 'image/png') return head.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
  if (type === 'image/gif') return /^GIF8[79]a$/u.test(head.toString('ascii', 0, 6));
  return head.toString('ascii', 0, 4) === 'RIFF' && head.toString('ascii', 8, 12) === 'WEBP';
}

/** @param {unknown} error */
function errnoCode(error) {
  return error && typeof error === 'object' && 'code' in error ? String(error.code) : 'unknown';
}

/** @param {Res} response @param {number} status @param {unknown} payload @param {Record<string, string>} [headers] */
function sendJson(response, status, payload, headers) {
  const body = Buffer.from(JSON.stringify(payload));
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(body.length),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...headers,
  });
  response.end(body);
}

/** @param {Res} response @param {number} status @param {string} code @param {string} message @param {Record<string, string>} [headers] */
function sendError(response, status, code, message, headers) {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  sendJson(response, status, { error: code, message }, headers);
}

/** @param {Res} response @param {string} path @param {string} contentType @param {string} [preview] */
async function sendFile(response, path, contentType, preview) {
  let handle;
  try {
    handle = await open(path, 'r');
  } catch {
    throw notFound();
  }
  try {
    const st = await handle.stat();
    if (!st.isFile()) throw notFound();
    if (preview === 'image' && (st.size > IMAGE_LIMIT || !await hasRasterSignature(handle, contentType))) throw notFound();
    if (preview && preview !== 'image' && st.size > TEXT_PREVIEW_LIMIT) throw notFound();
    response.writeHead(200, {
      'content-type': contentType,
      'content-length': String(st.size),
      'cache-control': preview ? 'private, no-store' : 'no-cache',
      'x-content-type-options': 'nosniff',
      ...(preview ? { 'cross-origin-resource-policy': 'same-origin' } : {}),
    });
    const stream = handle.createReadStream({ autoClose: false });
    try {
      await pipeline(stream, response);
    } catch {
      response.destroy();
    }
  } finally {
    await handle.close().catch(() => {});
  }
}

/**
 * @param {Req} request
 * @param {number} [limit]
 * @returns {Promise<unknown>}
 */
function readJsonBody(request, limit = BODY_LIMIT) {
  const mediaType = String(request.headers['content-type'] ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (mediaType !== 'application/json') {
    return Promise.reject(new HttpError(415, 'unsupported_media_type', 'content-type must be application/json'));
  }
  const declared = Number(request.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) {
    drainOrDestroy(request, 0);
    return Promise.reject(tooLarge(limit));
  }
  return new Promise((resolvePromise, rejectPromise) => {
    /** @type {Buffer[]} */
    const chunks = [];
    let size = 0;
    const onData = (/** @type {Buffer} */ chunk) => {
      size += chunk.length;
      if (size > limit) {
        cleanup();
        drainOrDestroy(request, size);
        rejectPromise(tooLarge(limit));
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => {
      cleanup();
      try {
        resolvePromise(JSON.parse(Buffer.concat(chunks, size).toString('utf8')));
      } catch {
        rejectPromise(new HttpError(400, 'invalid_json', 'request body is not valid JSON'));
      }
    };
    const onError = () => {
      cleanup();
      rejectPromise(new HttpError(400, 'bad_request', 'request body could not be read'));
    };
    const cleanup = () => {
      request.off('data', onData);
      request.off('end', onEnd);
      request.off('error', onError);
    };
    request.on('data', onData);
    request.on('end', onEnd);
    request.on('error', onError);
  });
}

function tooLarge(limit = BODY_LIMIT) {
  return new HttpError(413, 'payload_too_large', `request body exceeds ${limit} bytes`);
}

/**
 * Stops buffering an oversized body. Remaining bytes are discarded so the 413 response reaches the
 * client; the connection is destroyed if the client keeps sending far past the limit.
 * @param {Req} request
 * @param {number} alreadyRead
 */
function drainOrDestroy(request, alreadyRead) {
  let drained = alreadyRead;
  request.on('data', (/** @type {Buffer} */ chunk) => {
    drained += chunk.length;
    if (drained > DRAIN_LIMIT) request.destroy();
  });
  request.on('error', () => {});
  request.resume();
}

/** @param {import('node:http').Server} server @param {string} host @param {number} port */
function listen(server, host, port) {
  return new Promise((resolvePromise, rejectPromise) => {
    /** @param {Error} error */
    const onError = (error) => rejectPromise(error);
    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      resolvePromise(undefined);
    });
  });
}

/** @param {import('node:http').Server} server */
function close(server) {
  return new Promise((resolvePromise, rejectPromise) => {
    server.close((error) => (error ? rejectPromise(error) : resolvePromise(undefined)));
  });
}
