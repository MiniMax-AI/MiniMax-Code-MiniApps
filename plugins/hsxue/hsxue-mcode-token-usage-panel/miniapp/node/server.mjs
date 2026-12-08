// @ts-check

/**
 * Mini App Node entry: serves the dashboard page and a small read-only JSON API over the local
 * MiniMax Code token-usage ledger.
 *
 * The Host injects everything through `start(context)`. This module owns no credentials and adds
 * no authorization scheme: the Host guards the assigned port before any handler here runs.
 */

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { UsageStore, UsageSourceError } from './usage-store.mjs';

/** @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext */
/** @typedef {import('./miniapp-api.js').MiniAppLifecycle} MiniAppLifecycle */

const CLIENT_FILES = new Map([
  ['/dashboard', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/assets/styles.css', { file: 'styles.css', type: 'text/css; charset=utf-8' }],
  ['/assets/app.js', { file: 'app.js', type: 'text/javascript; charset=utf-8' }],
]);

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

const MAX_RANGE_DAYS = 1500;
const HOUR_BUCKET_MAX_SPAN_MS = 48 * 3600000;
const SESSION_SORT_KEYS = new Set([
  'total',
  'input',
  'output',
  'cacheRead',
  'cacheWrite',
  'reasoning',
  'calls',
  'turns',
  'lastTs',
  'firstTs',
  'title',
]);

class RequestError extends Error {
  /**
   * @param {number} status
   * @param {string} code
   * @param {string} message
   */
  constructor(status, code, message) {
    super(message);
    this.name = 'RequestError';
    this.status = status;
    this.code = code;
  }
}

/** @param {string} value */
function hasControlChars(value) {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * @param {URLSearchParams} params
 * @param {string} name
 * @param {number} maxLength
 * @returns {string | null}
 */
function readText(params, name, maxLength) {
  const raw = params.get(name);
  if (raw === null) return null;
  const value = raw.trim();
  if (value === '') return null;
  if (value.length > maxLength) {
    throw new RequestError(400, 'INVALID_ARGUMENT', `参数 ${name} 过长。`);
  }
  if (hasControlChars(value)) {
    throw new RequestError(400, 'INVALID_ARGUMENT', `参数 ${name} 含有非法字符。`);
  }
  return value;
}

/**
 * @param {URLSearchParams} params
 * @param {string} name
 * @param {boolean} fallback
 */
function readFlag(params, name, fallback) {
  const raw = params.get(name);
  if (raw === null || raw === '') return fallback;
  if (raw === '1' || raw === 'true') return true;
  if (raw === '0' || raw === 'false') return false;
  throw new RequestError(400, 'INVALID_ARGUMENT', `参数 ${name} 只能是 1 或 0。`);
}

/**
 * @param {URLSearchParams} params
 * @param {string} name
 * @param {number} fallback
 * @param {number} min
 * @param {number} max
 */
function readInt(params, name, fallback, min, max) {
  const raw = params.get(name);
  if (raw === null || raw === '') return fallback;
  if (!/^\d{1,9}$/.test(raw)) {
    throw new RequestError(400, 'INVALID_ARGUMENT', `参数 ${name} 必须是非负整数。`);
  }
  const value = Number(raw);
  if (value < min || value > max) {
    throw new RequestError(400, 'INVALID_ARGUMENT', `参数 ${name} 超出允许范围。`);
  }
  return value;
}

/**
 * @param {URLSearchParams} params
 * @param {string} name
 * @returns {number | null} local midnight of a `YYYY-MM-DD` date, or null when absent
 */
function readDate(params, name) {
  const value = readText(params, name, 10);
  if (value === null) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) {
    throw new RequestError(400, 'INVALID_ARGUMENT', `参数 ${name} 需要 YYYY-MM-DD 格式。`);
  }
  const [, y, m, d] = match;
  const date = new Date(Number(y), Number(m) - 1, Number(d));
  if (
    date.getFullYear() !== Number(y) ||
    date.getMonth() !== Number(m) - 1 ||
    date.getDate() !== Number(d)
  ) {
    throw new RequestError(400, 'INVALID_ARGUMENT', `参数 ${name} 不是有效日期。`);
  }
  return date.getTime();
}

/**
 * @param {URLSearchParams} params
 * @returns {{ query: import('./usage-store.mjs').UsageQuery, range: { fromMs: number | null, toMs: number | null } }}
 */
function readScope(params) {
  const fromMs = readDate(params, 'from');
  const toDay = readDate(params, 'to');
  // `to` names a whole local day, so the exclusive bound is the next local midnight.
  const toMs = toDay === null ? null : new Date(toDay).getTime() + 86400000;

  if (fromMs !== null && toMs !== null && fromMs >= toMs) {
    throw new RequestError(400, 'INVALID_ARGUMENT', '开始日期不能晚于结束日期。');
  }
  if (fromMs !== null && toMs !== null && (toMs - fromMs) / 86400000 > MAX_RANGE_DAYS) {
    throw new RequestError(400, 'RANGE_TOO_LARGE', `时间范围不能超过 ${MAX_RANGE_DAYS} 天。`);
  }

  return {
    query: {
      fromMs,
      toMs,
      model: readText(params, 'model', 200),
      agent: readText(params, 'agent', 200),
      includeTasks: readFlag(params, 'includeTasks', true),
      includeArchived: readFlag(params, 'includeArchived', true),
      includeHidden: readFlag(params, 'includeHidden', false),
      rollupTasks: readFlag(params, 'rollupTasks', false),
    },
    range: { fromMs, toMs },
  };
}

/**
 * @param {URLSearchParams} params
 * @returns {'auto' | 'hour' | 'day'}
 */
function readBucketOption(params) {
  const raw = params.get('bucket');
  if (raw === null || raw === '' || raw === 'auto') return 'auto';
  if (raw === 'hour' || raw === 'day') return raw;
  throw new RequestError(400, 'INVALID_ARGUMENT', '参数 bucket 只能是 auto、hour 或 day。');
}

/**
 * @param {URLSearchParams} params
 * @param {{ fromMs: number | null, toMs: number | null }} range
 * @returns {'hour' | 'day'}
 */
function readBucket(params, range) {
  const requested = readBucketOption(params);
  if (requested !== 'auto') return requested;
  if (range.fromMs === null || range.toMs === null) return 'day';
  return range.toMs - range.fromMs <= HOUR_BUCKET_MAX_SPAN_MS ? 'hour' : 'day';
}

/** @param {unknown} error */
function toResponseError(error) {
  if (error instanceof RequestError) {
    return { status: error.status, code: error.code, message: error.message };
  }
  if (error instanceof UsageSourceError) {
    const status =
      error.code === 'SOURCE_NOT_FOUND'
        ? 503
        : error.code === 'SOURCE_UNSUPPORTED'
          ? 501
          : error.code === 'SCHEMA_UNSUPPORTED'
            ? 502
            : 503;
    return { status, code: error.code, message: error.message };
  }
  return { status: 500, code: 'INTERNAL', message: '读取用量数据时发生未预期的错误。' };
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
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  });
  response.end(body);
}

/**
 * @param {import('node:http').ServerResponse} response
 * @param {number} status
 * @param {Buffer} body
 * @param {string} contentType
 */
function sendAsset(response, status, body, contentType) {
  response.writeHead(status, {
    'content-type': contentType,
    'content-length': body.byteLength,
    'cache-control': 'no-cache',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'content-security-policy': CONTENT_SECURITY_POLICY,
  });
  response.end(body);
}

/**
 * @param {import('node:http').Server} server
 * @param {string} host
 * @param {number} port
 */
function listen(server, host, port) {
  return new Promise((resolve, reject) => {
    const onError = (/** @type {unknown} */ error) => reject(error);
    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      resolve(undefined);
    });
  });
}

/** @param {import('node:http').Server} server */
function closeServer(server) {
  return new Promise((resolve) => {
    server.close(() => resolve(undefined));
    server.closeAllConnections?.();
  });
}

/**
 * @param {MiniAppContext} context
 * @returns {Promise<MiniAppLifecycle>}
 */
export async function start(context) {
  const clientRoot = join(context.pluginRoot, 'miniapp', 'client');
  /** @type {Map<string, { body: Buffer, type: string }>} */
  const assets = new Map();
  for (const [route, asset] of CLIENT_FILES) {
    assets.set(route, {
      body: await readFile(join(clientRoot, asset.file)),
      type: asset.type,
    });
  }

  const store = new UsageStore();

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    const pathname = url.pathname;

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      sendJson(response, 405, {
        error: { code: 'METHOD_NOT_ALLOWED', message: '该面板只支持只读查询。' },
      });
      return;
    }

    const asset = assets.get(pathname);
    if (asset) {
      sendAsset(response, 200, asset.body, asset.type);
      return;
    }

    if (!pathname.startsWith('/api/')) {
      sendJson(response, 404, { error: { code: 'NOT_FOUND', message: '页面不存在。' } });
      return;
    }

    void handleApi(store, context, pathname, url.searchParams, response).catch((error) => {
      const mapped = toResponseError(error);
      if (mapped.status >= 500) {
        context.logger.error('miniapp.usage.request_failed', {
          route: pathname,
          code: mapped.code,
        });
      }
      if (!response.headersSent) {
        sendJson(response, mapped.status, {
          error: { code: mapped.code, message: mapped.message },
        });
      } else {
        response.end();
      }
    });
  });

  await listen(server, context.listen.host, context.listen.port);
  context.logger.info('miniapp.runtime.listening', { surface: '/dashboard' });

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    await closeServer(server);
    store.close();
  };
  /** @type {() => void} */
  const onAbort = () => {
    void dispose();
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}

/**
 * @param {UsageStore} store
 * @param {MiniAppContext} context
 * @param {string} pathname
 * @param {URLSearchParams} params
 * @param {import('node:http').ServerResponse} response
 */
async function handleApi(store, context, pathname, params, response) {
  const { query, range } = readScope(params);

  if (pathname === '/api/meta') {
    // The inventory shares the scope so it never counts sessions the rest of the API hides.
    sendJson(response, 200, await store.meta(query));
    return;
  }

  if (pathname === '/api/summary') {
    sendJson(response, 200, await store.summary(query));
    return;
  }

  if (pathname === '/api/timeseries') {
    const bucket = readBucket(params, range);
    sendJson(response, 200, await store.timeseries(query, { bucket, ...range }));
    return;
  }

  if (pathname === '/api/sessions') {
    const sortRaw = params.get('sort');
    const sort = sortRaw === null || sortRaw === '' ? 'total' : sortRaw;
    if (!SESSION_SORT_KEYS.has(sort)) {
      throw new RequestError(400, 'INVALID_ARGUMENT', '参数 sort 不受支持。');
    }
    const dirRaw = params.get('dir');
    if (dirRaw !== null && dirRaw !== '' && dirRaw !== 'asc' && dirRaw !== 'desc') {
      throw new RequestError(400, 'INVALID_ARGUMENT', '参数 dir 只能是 asc 或 desc。');
    }
    const limit = readInt(params, 'limit', 20, 1, 200);
    const offset = readInt(params, 'offset', 0, 0, 100000);
    sendJson(
      response,
      200,
      await store.sessions(query, {
        sort,
        dir: dirRaw === 'asc' ? 'asc' : 'desc',
        limit,
        offset,
        search: readText(params, 'q', 200),
      }),
    );
    return;
  }

  const detailMatch = /^\/api\/sessions\/([A-Za-z0-9._-]{1,120})$/.exec(pathname);
  if (detailMatch) {
    const sessionId = detailMatch[1];
    const detail = await store.sessionDetail(query, sessionId, {
      bucket: readBucketOption(params),
    });
    if (!detail.found) {
      throw new RequestError(404, 'SESSION_NOT_FOUND', '没有找到这个会话的用量记录。');
    }
    sendJson(response, 200, detail);
    return;
  }

  context.logger.warn('miniapp.usage.unknown_route', { route: pathname });
  throw new RequestError(404, 'NOT_FOUND', '接口不存在。');
}
