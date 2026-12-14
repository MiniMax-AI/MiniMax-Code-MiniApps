import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';

const IMAGE_FILES = [
  'look-work-a.jpg',
  'look-work-b.jpg',
  'look-date-a.jpg',
  'look-date-b.jpg',
  'look-weekend-a.jpg',
  'look-weekend-b.jpg',
  'look-sport-a.jpg',
  'look-sport-b.jpg',
  'look-travel-a.jpg',
  'look-travel-b.jpg',
  'look-formal-a.jpg',
  'look-formal-b.jpg',
];

const CLIENT_FILES = new Map([
  ['/dashboard', 'index.html'],
  ['/styles.css', 'styles.css'],
  ['/app.js', 'app.js'],
  ['/data.js', 'data.js'],
  ...IMAGE_FILES.map((name) => ['/images/' + name, 'images/' + name]),
]);

function contentType(name) {
  if (name.endsWith('.html')) return 'text/html; charset=utf-8';
  if (name.endsWith('.css')) return 'text/css; charset=utf-8';
  if (name.endsWith('.js')) return 'text/javascript; charset=utf-8';
  if (name.endsWith('.jpg') || name.endsWith('.jpeg')) return 'image/jpeg';
  if (name.endsWith('.png')) return 'image/png';
  if (name.endsWith('.webp')) return 'image/webp';
  return 'application/octet-stream';
}

const DEFAULT_PROFILE = { height: 180, weight: 83, budget: 2000, bodyType: 'none' };
const BODY_TYPES = ['none', 'belly', 'broad', 'slim', 'legs'];

function toBodyType(value) {
  return BODY_TYPES.includes(value) ? value : null;
}
const MAX_SAVED = 100;
const MAX_PLANS = 50;
const MAX_BODY = 256 * 1024;

function toNumber(value, min, max, fallback) {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n < min || n > max) return fallback;
  return Math.round(n * 10) / 10;
}

function toText(value, max) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

function httpError(status, code) {
  const error = new Error(code);
  error.status = status;
  error.code = code;
  return error;
}

function normalizeState(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const profile = source.profile && typeof source.profile === 'object' ? source.profile : {};

  const saved = [];
  const seen = new Set();
  for (const entry of Array.isArray(source.saved) ? source.saved : []) {
    const lookId = toText(entry && entry.lookId, 80);
    if (!lookId || seen.has(lookId)) continue;
    seen.add(lookId);
    saved.push({ lookId, savedAt: toNumber(entry.savedAt, 0, Number.MAX_SAFE_INTEGER, Date.now()) });
    if (saved.length >= MAX_SAVED) break;
  }

  const plans = [];
  for (const entry of Array.isArray(source.plans) ? source.plans : []) {
    if (!entry || typeof entry !== 'object') continue;
    const text = toText(entry.text, 20000);
    if (!text) continue;
    plans.push({
      id: toText(entry.id, 64) || randomUUID(),
      occasion: toText(entry.occasion, 40),
      request: toText(entry.request, 500),
      text,
      createdAt: toNumber(entry.createdAt, 0, Number.MAX_SAFE_INTEGER, Date.now()),
    });
    if (plans.length >= MAX_PLANS) break;
  }

  return {
    version: 1,
    profile: {
      height: toNumber(profile.height, 120, 230, DEFAULT_PROFILE.height),
      weight: toNumber(profile.weight, 30, 200, DEFAULT_PROFILE.weight),
      budget: toNumber(profile.budget, 100, 20000, DEFAULT_PROFILE.budget),
      bodyType: toBodyType(profile.bodyType) || DEFAULT_PROFILE.bodyType,
    },
    saved,
    plans,
  };
}

function createStore(dataDir, logger) {
  const file = join(dataDir, 'state.json');
  let state = normalizeState({});
  let queue = Promise.resolve();

  async function load() {
    try {
      state = normalizeState(JSON.parse(await readFile(file, 'utf8')));
    } catch (error) {
      const reason = error && error.code ? error.code : 'unreadable';
      if (reason !== 'ENOENT') logger.warn('miniapp.state.reset', { reason });
      state = normalizeState({});
    }
    return state;
  }

  function commit(mutator) {
    const run = queue.then(async () => {
      const next = normalizeState(mutator(structuredClone(state)));
      await mkdir(dataDir, { recursive: true });
      const temp = file + '.tmp';
      await writeFile(temp, JSON.stringify(next, null, 2), 'utf8');
      await rename(temp, file);
      state = next;
      return structuredClone(next);
    });
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  return {
    load,
    commit,
    snapshot: () => structuredClone(state),
    flush: () => queue,
  };
}

function sendJson(response, status, body) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(JSON.stringify(body));
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw httpError(413, 'payload_too_large');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw httpError(400, 'invalid_json');
    return parsed;
  } catch (error) {
    if (error && error.status) throw error;
    throw httpError(400, 'invalid_json');
  }
}

async function handle(request, response, deps) {
  const url = new URL(request.url || '/', 'http://miniapp.local');
  const path = url.pathname;
  const method = request.method || 'GET';

  if (method === 'GET' && deps.assets.has(path)) {
    const name = deps.assets.get(path);
    response.writeHead(200, {
      'content-type': contentType(name),
      'cache-control': 'no-store',
    });
    response.end(deps.files.get(name));
    return;
  }

  if (path === '/api/state' && method === 'GET') {
    sendJson(response, 200, deps.store.snapshot());
    return;
  }

  if (path === '/api/profile' && method === 'PUT') {
    const body = await readJson(request);
    const height = toNumber(body.height, 120, 230, null);
    const weight = toNumber(body.weight, 30, 200, null);
    const budget = toNumber(body.budget, 100, 20000, null);
    const bodyType = toBodyType(body.bodyType);
    if (height === null || weight === null || budget === null || bodyType === null) {
      throw httpError(400, 'invalid_profile');
    }
    const next = await deps.store.commit((current) => {
      current.profile = { height, weight, budget, bodyType };
      return current;
    });
    sendJson(response, 200, next);
    return;
  }

  if (path === '/api/saved' && method === 'POST') {
    const body = await readJson(request);
    const lookId = toText(body.lookId, 80);
    if (!lookId) throw httpError(400, 'invalid_look_id');
    const next = await deps.store.commit((current) => {
      if (!current.saved.some((entry) => entry.lookId === lookId)) {
        current.saved.unshift({ lookId, savedAt: Date.now() });
        current.saved = current.saved.slice(0, MAX_SAVED);
      }
      return current;
    });
    sendJson(response, 200, next);
    return;
  }

  if (path === '/api/saved' && method === 'DELETE') {
    const lookId = toText(url.searchParams.get('lookId'), 80);
    if (!lookId) throw httpError(400, 'invalid_look_id');
    const next = await deps.store.commit((current) => {
      current.saved = current.saved.filter((entry) => entry.lookId !== lookId);
      return current;
    });
    sendJson(response, 200, next);
    return;
  }

  if (path === '/api/plans' && method === 'POST') {
    const body = await readJson(request);
    const text = toText(body.text, 20000).trim();
    if (!text) throw httpError(400, 'invalid_plan');
    const occasion = toText(body.occasion, 40);
    const planRequest = toText(body.request, 500);
    const next = await deps.store.commit((current) => {
      current.plans.unshift({
        id: randomUUID(),
        occasion,
        request: planRequest,
        text,
        createdAt: Date.now(),
      });
      current.plans = current.plans.slice(0, MAX_PLANS);
      return current;
    });
    sendJson(response, 200, next);
    return;
  }

  if (path === '/api/plans' && method === 'DELETE') {
    const id = toText(url.searchParams.get('id'), 64);
    if (!id) throw httpError(400, 'invalid_plan_id');
    const next = await deps.store.commit((current) => {
      current.plans = current.plans.filter((entry) => entry.id !== id);
      return current;
    });
    sendJson(response, 200, next);
    return;
  }

  sendJson(response, 404, { error: 'not_found' });
}

export async function start(context) {
  const clientRoot = join(context.pluginRoot, 'miniapp', 'client');
  const files = new Map();
  for (const name of new Set(CLIENT_FILES.values())) {
    files.set(name, await readFile(join(clientRoot, name)));
  }

  const store = createStore(context.dataDir, context.logger);
  await store.load();

  const server = createServer((request, response) => {
    handle(request, response, { assets: CLIENT_FILES, files, store }).catch((error) => {
      const status = error && error.status ? error.status : 500;
      const code = error && error.status ? error.code : 'internal_error';
      if (status >= 500) context.logger.warn('miniapp.request.failed', { code });
      if (!response.headersSent) sendJson(response, status, { error: code });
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
  context.logger.info('miniapp.runtime.listening');

  let disposal;
  const dispose = () => {
    if (disposal) return disposal;
    context.signal.removeEventListener('abort', onAbort);
    disposal = (async () => {
      let timer;
      const timeout = new Promise((resolve) => {
        timer = setTimeout(resolve, 1000);
      });
      await Promise.race([store.flush(), timeout]);
      clearTimeout(timer);
      await new Promise((resolve) => {
        server.close(() => resolve());
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      });
    })();
    return disposal;
  };
  const onAbort = () => {
    void dispose().catch(() => undefined);
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}
