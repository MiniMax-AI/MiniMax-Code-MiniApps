/**
 * HTTP, URL and request helpers shared by the MiniApp Market runtime.
 *
 * Everything here is built on Node.js >= 22 globals and `node:` built-ins only: `fetch`,
 * `AbortSignal`, `Buffer`, plus `Response`/`Headers` shapes returned by `fetch`. No third-party
 * dependencies and no custom socket handling are involved.
 */

export const REPOSITORY_SLUG = 'MiniMax-AI/MiniMax-Code-MiniApps';
export const REPOSITORY_BRANCH = 'main';
export const DEFAULT_RAW_BASE = 'https://raw.githubusercontent.com';
export const DEFAULT_API_BASE = 'https://api.github.com';
export const DEFAULT_GIT_CLONE_URL = `https://github.com/${REPOSITORY_SLUG}.git`;

const USER_AGENT = 'miniapp-market/1.0';
const LOCAL_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * Error carrying a stable machine code plus the HTTP status a handler should answer with.
 */
export class AppError extends Error {
  constructor(code, message, { status = 400, detail = undefined } = {}) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = status;
    this.detail = detail;
  }
}

function invalidUrl(detail) {
  return new AppError('INVALID_ARGUMENTS', 'Invalid URL', {
    status: 400,
    detail: detail === undefined ? undefined : { field: 'url', reason: detail },
  });
}

function isLocalHostname(hostname) {
  if (typeof hostname !== 'string') return false;
  const normalized = hostname.toLowerCase();
  return LOCAL_HOSTNAMES.has(normalized) || normalized === '::1';
}

function stripTrailingSlashes(value) {
  return value.replace(/\/+$/u, '');
}

function hasHeader(headers, name) {
  const wanted = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === wanted) return true;
  }
  return false;
}

function buildHeaders(headers) {
  const merged = { ...(headers || {}) };
  if (!hasHeader(merged, 'user-agent')) merged['User-Agent'] = USER_AGENT;
  return merged;
}

function buildSignal(timeoutMs, signal) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!signal) return timeoutSignal;
  return AbortSignal.any([signal, timeoutSignal]);
}

function assertContentLength(response, maxBytes) {
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) return;
  const declaredLength = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new AppError('DOWNLOAD_FAILED', 'Response exceeds max byte limit', {
      status: 502,
      detail: { maxBytes, contentLength: declaredLength },
    });
  }
}

/**
 * Validate and normalize an absolute base URL.
 *
 * Plain `https` is the normal case. Plain `http` is accepted only for loopback hosts and only when
 * the caller opts in with `allowLocalHttp`, which keeps local mock servers usable in tests.
 * Credentials, query strings and fragments are rejected because every caller concatenates paths
 * onto the result. The returned value is `origin + pathname` with trailing slashes removed.
 */
export function validateHttpsUrl(input, { allowEmpty = false, allowLocalHttp = false } = {}) {
  const trimmed = typeof input === 'string' ? input.trim() : '';
  if (trimmed === '') {
    if (allowEmpty) return '';
    throw invalidUrl('empty');
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw invalidUrl('unparsable');
  }

  const allowLoopback = allowLocalHttp === true && isLocalHostname(parsed.hostname);
  const protocolOk = parsed.protocol === 'https:' || (parsed.protocol === 'http:' && allowLoopback);
  if (!protocolOk) throw invalidUrl('unsupported-protocol');
  if (parsed.username !== '' || parsed.password !== '') throw invalidUrl('credentials-not-allowed');
  if (parsed.search !== '') throw invalidUrl('query-not-allowed');
  if (parsed.hash !== '') throw invalidUrl('fragment-not-allowed');

  const pathname = stripTrailingSlashes(parsed.pathname);
  return `${parsed.origin}${pathname}`;
}

/**
 * Fetch a URL as text with a User-Agent, a hard timeout, and an optional byte cap.
 */
export async function fetchText(
  url,
  { timeoutMs = 15000, signal, headers = {}, maxBytes = undefined, fetchImpl = globalThis.fetch } = {},
) {
  const response = await fetchImpl(url, {
    method: 'GET',
    headers: buildHeaders(headers),
    redirect: new Headers(headers).has('authorization') ? 'error' : 'follow',
    signal: buildSignal(timeoutMs, signal),
  });

  assertContentLength(response, maxBytes);

  let text;
  if (Number.isFinite(maxBytes) && maxBytes > 0 && typeof response.arrayBuffer === 'function') {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.byteLength > maxBytes) {
      throw new AppError('DOWNLOAD_FAILED', 'Response exceeds max byte limit', {
        status: 502,
        detail: { maxBytes, contentLength: buffer.byteLength },
      });
    }
    text = new TextDecoder('utf-8').decode(buffer);
  } else {
    text = await response.text();
    if (Number.isFinite(maxBytes) && maxBytes > 0) {
      const byteLength = Buffer.byteLength(text, 'utf8');
      if (byteLength > maxBytes) {
        throw new AppError('DOWNLOAD_FAILED', 'Response exceeds max byte limit', {
          status: 502,
          detail: { maxBytes, contentLength: byteLength },
        });
      }
    }
  }

  return {
    ok: response.ok,
    status: response.status,
    text,
    etag: response.headers.get('etag') || null,
    headers: response.headers,
  };
}

/**
 * Fetch a URL as a Buffer, refusing responses larger than `maxBytes`.
 *
 * The declared `content-length` is checked first so an oversized body can be rejected before it is
 * buffered; the real byte length is checked again afterwards because the header may lie.
 */
export async function fetchBuffer(
  url,
  {
    timeoutMs = 20000,
    signal,
    headers = {},
    maxBytes = 16 * 1024 * 1024,
    fetchImpl = globalThis.fetch,
  } = {},
) {
  const response = await fetchImpl(url, {
    method: 'GET',
    headers: buildHeaders(headers),
    redirect: 'follow',
    signal: buildSignal(timeoutMs, signal),
  });

  assertContentLength(response, maxBytes);

  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.byteLength > maxBytes) {
    throw new AppError('DOWNLOAD_FAILED', 'Response exceeds max byte limit', {
      status: 502,
      detail: { maxBytes, contentLength: buffer.byteLength },
    });
  }

  return {
    ok: response.ok,
    status: response.status,
    buffer,
    contentType: response.headers.get('content-type') || 'application/octet-stream',
    headers: response.headers,
  };
}

/**
 * Fetch a URL as JSON. `data` is `null` for an empty body, and a failed parse of a successful
 * response is a download failure rather than a silent `null`.
 */
export async function fetchJson(url, options = {}) {
  const { ok, status, text, etag, headers } = await fetchText(url, options);

  let data = null;
  if (typeof text === 'string' && text.trim() !== '') {
    try {
      data = JSON.parse(text);
    } catch {
      if (ok) {
        throw new AppError('DOWNLOAD_FAILED', 'Invalid JSON response', {
          status: 502,
          detail: { status },
        });
      }
      data = null;
    }
  }

  return { ok, status, data, etag, headers };
}

/**
 * Read a request body as a JSON object.
 *
 * An empty body is `{}` so callers can treat "no payload" uniformly. Arrays, primitives and `null`
 * are rejected: every route in this Mini App expects a named-field object.
 */
export async function readJsonBody(request, maxBytes = 262144) {
  const chunks = [];
  let total = 0;

  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.byteLength;
    if (total > maxBytes) {
      throw new AppError('INVALID_ARGUMENTS', 'Request body too large', {
        status: 413,
        detail: { maxBytes },
      });
    }
    chunks.push(buffer);
  }

  const raw = Buffer.concat(chunks).toString('utf8');
  if (raw.trim() === '') return {};

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new AppError('INVALID_ARGUMENTS', 'Invalid JSON body', { status: 400 });
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new AppError('INVALID_ARGUMENTS', 'Invalid JSON body', { status: 400 });
  }

  return parsed;
}

/**
 * Write a JSON response with cache headers that keep responses out of any layer of caching.
 */
export function sendJson(response, status, payload, { headOnly = false } = {}) {
  const body = `${JSON.stringify(payload === undefined ? null : payload)}\n`;
  const bytes = Buffer.byteLength(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': String(bytes),
  });
  response.end(headOnly ? undefined : body);
  return body;
}

/**
 * Error envelope used by every route: `{ error, code, detail? }`.
 */
export function sendError(response, status, code, message, detail, { headOnly = false } = {}) {
  sendJson(
    response,
    status,
    detail !== undefined ? { error: message, code, detail } : { error: message, code },
    { headOnly },
  );
}
