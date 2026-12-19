// Boldy Lighting Laboratory — Mini App Node service (WSH-46 isolated prototype, research only).
// Serves the Mini App page and static lab assets from ./miniapp/client, and owns the small
// "saved lighting recipes" store under context.dataDir (atomic writes, no external dependencies).
import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

const PRESET_IDS = [
  'overcast-daylight', 'midday-sunshine', 'dawn', 'sunset', 'moonlit-night', 'starry-night',
  'incandescent-interior', 'cool-overhead-office', 'candlelight', 'fireplace', 'christmas-tree',
  'studio-portrait', 'dramatic-directional',
];
const VIEW_MODES = ['bust', 'face', 'full', 'custom'];
const HEX = /^#[0-9a-f]{6}$/i;
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};
const MAX_BODY = 64 * 1024;

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const isNum = (v, min, max) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const r4 = (v) => Math.round(v * 10000) / 10000;
const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const onlyKeys = (obj, allowed, label) => {
  for (const k of Object.keys(obj)) if (!allowed.includes(k)) throw new HttpError(400, 'INVALID_RECIPE', 'Unexpected field in ' + label + '.');
};

function validateVec3(v, label) {
  if (!Array.isArray(v) || v.length !== 3 || !v.every((n) => isNum(n, -100, 100))) {
    throw new HttpError(400, 'INVALID_RECIPE', label + ' must be three finite numbers.');
  }
  return v.map(r4);
}

function validateConfig(raw) {
  if (!isPlainObject(raw)) throw new HttpError(400, 'INVALID_RECIPE', 'Recipe config must be an object.');
  onlyKeys(raw, ['presetId', 'exposure', 'ambient', 'fillIntensity', 'key', 'head', 'morphs', 'camera', 'flickerEnabled', 'flickerTime', 'paused', 'shadowsEnabled', 'shadowBias', 'shadowNormalBias', 'markers'], 'config');
  if (typeof raw.presetId !== 'string' || !PRESET_IDS.includes(raw.presetId)) throw new HttpError(400, 'INVALID_RECIPE', 'Unknown lighting preset.');
  if (!isNum(raw.exposure, 0.05, 8)) throw new HttpError(400, 'INVALID_RECIPE', 'exposure must be between 0.05 and 8.');

  if (!isPlainObject(raw.ambient)) throw new HttpError(400, 'INVALID_RECIPE', 'ambient must be an object.');
  onlyKeys(raw.ambient, ['intensity', 'color'], 'ambient');
  if (!isNum(raw.ambient.intensity, 0, 10) || typeof raw.ambient.color !== 'string' || !HEX.test(raw.ambient.color)) throw new HttpError(400, 'INVALID_RECIPE', 'ambient is out of range.');

  if (!isNum(raw.fillIntensity, 0, 100)) throw new HttpError(400, 'INVALID_RECIPE', 'fillIntensity is out of range.');

  if (!isPlainObject(raw.key)) throw new HttpError(400, 'INVALID_RECIPE', 'key must be an object.');
  onlyKeys(raw.key, ['azimuth', 'elevation', 'intensity', 'color'], 'key');
  if (!isNum(raw.key.azimuth, -180, 180) || !isNum(raw.key.elevation, -30, 90) || !isNum(raw.key.intensity, 0, 500) || typeof raw.key.color !== 'string' || !HEX.test(raw.key.color)) throw new HttpError(400, 'INVALID_RECIPE', 'key light is out of range.');

  if (!isPlainObject(raw.head)) throw new HttpError(400, 'INVALID_RECIPE', 'head must be an object.');
  onlyKeys(raw.head, ['yaw', 'pitch'], 'head');
  if (!isNum(raw.head.yaw, -90, 90) || !isNum(raw.head.pitch, -60, 60)) throw new HttpError(400, 'INVALID_RECIPE', 'head rotation is out of range.');

  if (!isPlainObject(raw.morphs)) throw new HttpError(400, 'INVALID_RECIPE', 'morphs must be an object.');
  const morphKeys = Object.keys(raw.morphs);
  if (morphKeys.length > 72) throw new HttpError(400, 'INVALID_RECIPE', 'Too many morph targets.');
  const morphs = {};
  for (const k of morphKeys) {
    const idx = Number(k);
    if (!Number.isInteger(idx) || idx < 0 || idx > 71 || String(idx) !== k) throw new HttpError(400, 'INVALID_RECIPE', 'morph target index is invalid.');
    if (!isNum(raw.morphs[k], 0, 1)) throw new HttpError(400, 'INVALID_RECIPE', 'morph weight is out of range.');
    if (raw.morphs[k] > 0) morphs[k] = r4(raw.morphs[k]);
  }

  if (!isPlainObject(raw.camera)) throw new HttpError(400, 'INVALID_RECIPE', 'camera must be an object.');
  if (!VIEW_MODES.includes(raw.camera.mode)) throw new HttpError(400, 'INVALID_RECIPE', 'camera.mode is invalid.');
  let camera;
  if (raw.camera.mode === 'custom') {
    onlyKeys(raw.camera, ['mode', 'position', 'target'], 'camera');
    camera = { mode: 'custom', position: validateVec3(raw.camera.position, 'camera.position'), target: validateVec3(raw.camera.target, 'camera.target') };
  } else {
    onlyKeys(raw.camera, ['mode'], 'camera');
    camera = { mode: raw.camera.mode };
  }

  for (const flag of ['flickerEnabled', 'paused', 'shadowsEnabled', 'markers']) {
    if (typeof raw[flag] !== 'boolean') throw new HttpError(400, 'INVALID_RECIPE', flag + ' must be a boolean.');
  }
  if (!isNum(raw.flickerTime, 0, 3600)) throw new HttpError(400, 'INVALID_RECIPE', 'flickerTime is out of range.');
  if (!isNum(raw.shadowBias, -0.01, 0.01) || !isNum(raw.shadowNormalBias, 0, 0.1)) throw new HttpError(400, 'INVALID_RECIPE', 'shadow parameters are out of range.');

  return {
    presetId: raw.presetId,
    exposure: r4(raw.exposure),
    ambient: { intensity: r4(raw.ambient.intensity), color: raw.ambient.color.toLowerCase() },
    fillIntensity: r4(raw.fillIntensity),
    key: { azimuth: r4(raw.key.azimuth), elevation: r4(raw.key.elevation), intensity: r4(raw.key.intensity), color: raw.key.color.toLowerCase() },
    head: { yaw: r4(raw.head.yaw), pitch: r4(raw.head.pitch) },
    morphs,
    camera,
    flickerEnabled: raw.flickerEnabled,
    flickerTime: r4(raw.flickerTime),
    paused: raw.paused,
    shadowsEnabled: raw.shadowsEnabled,
    shadowBias: r4(raw.shadowBias),
    shadowNormalBias: r4(raw.shadowNormalBias),
    markers: raw.markers,
  };
}

function validateName(raw) {
  if (typeof raw !== 'string') throw new HttpError(400, 'INVALID_RECIPE', 'Recipe name is required.');
  const name = raw.replace(/\s+/g, ' ').trim();
  if (name.length < 1 || name.length > 60) throw new HttpError(400, 'INVALID_RECIPE', 'Recipe name must be 1–60 characters.');
  if (/[\u0000-\u001f\u007f]/.test(name)) throw new HttpError(400, 'INVALID_RECIPE', 'Recipe name contains control characters.');
  return name;
}

// ---- durable recipe store (atomic write: temp file in the same directory, then rename) ----
function createStore(dataDir, logger) {
  const file = join(dataDir, 'recipes.json');
  const tmp = file + '.tmp';
  let state = { version: 1, recipes: [] };
  let corrupt = null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (!isPlainObject(parsed) || parsed.version !== 1 || !Array.isArray(parsed.recipes)) throw new Error('unexpected shape');
    state = {
      version: 1,
      recipes: parsed.recipes.filter((r) => isPlainObject(r) && typeof r.id === 'string' && typeof r.name === 'string' && isPlainObject(r.config)),
    };
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      // first run: empty store, file is created on the first save
    } else {
      corrupt = error;
      logger?.warn?.('recipes.store.unreadable', { code: error?.code || 'parse' });
    }
  }
  const ensureReadable = () => {
    if (corrupt) throw new HttpError(500, 'STORE_UNREADABLE', 'The saved recipes file exists but could not be read; it was left untouched so nothing is lost. Inspect or remove the recipes file, then try again.');
  };
  const persist = () => {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8');
    renameSync(tmp, file);
  };
  return {
    list() { ensureReadable(); return state.recipes.map((r) => JSON.parse(JSON.stringify(r))); },
    add(name, config) {
      ensureReadable();
      const now = new Date().toISOString();
      const recipe = { id: randomUUID(), name, createdAt: now, updatedAt: now, config };
      state.recipes.push(recipe);
      persist();
      return JSON.parse(JSON.stringify(recipe));
    },
    remove(id) {
      ensureReadable();
      const i = state.recipes.findIndex((r) => r.id === id);
      if (i < 0) throw new HttpError(404, 'NOT_FOUND', 'Recipe not found.');
      const [removed] = state.recipes.splice(i, 1);
      persist();
      return removed.id;
    },
  };
}

function readBody(request) {
  return new Promise((resolveBody, rejectBody) => {
    let size = 0;
    const chunks = [];
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        rejectBody(new HttpError(413, 'BODY_TOO_LARGE', 'Request body is too large.'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
    request.on('error', () => rejectBody(new HttpError(400, 'BAD_REQUEST', 'Could not read the request body.')));
  });
}

function sendJson(response, status, value) {
  const body = Buffer.from(JSON.stringify(value), 'utf8');
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': body.length, 'cache-control': 'no-store' });
  response.end(body);
}

function sendError(response, error) {
  if (error instanceof HttpError) {
    sendJson(response, error.status, { ok: false, error: { code: error.code, message: error.message } });
    return;
  }
  sendJson(response, 500, { ok: false, error: { code: 'INTERNAL', message: 'Unexpected server error.' } });
}

export async function start(context) {
  const clientRoot = resolve(context.pluginRoot, 'miniapp', 'client');
  const store = createStore(context.dataDir, context.logger);
  const served = new Map();
  // Asset-free package: the mannequin GLB is NOT redistributed with this Mini App. The user supplies
  // their own authorized copy: either the BOLDY_LOD1_GLB environment variable names a .glb file
  // (absolute path, or relative to the Mini App data directory), or boldy-lod1.glb is placed in the
  // Mini App data directory. The file is read, hashed and served from memory; it is never modified.
  const PINNED_BYTES = 17492284;
  const PINNED_SHA256 = '0595c7f900d60fac12d3172cf06e76a3354b44d85a620fe498d55a1d164490b8';
  let assetState = null;
  function resolveAsset() {
    if (assetState && assetState.configured) return assetState;
    const envPath = typeof process.env.BOLDY_LOD1_GLB === 'string' ? process.env.BOLDY_LOD1_GLB.trim() : '';
    const candidates = [];
    if (envPath) candidates.push({ source: 'env:BOLDY_LOD1_GLB', file: resolve(context.dataDir, envPath) });
    candidates.push({ source: 'dataDir', file: join(context.dataDir, 'boldy-lod1.glb') });
    for (const candidate of candidates) {
      try {
        if (!statSync(candidate.file).isFile()) continue;
        const buffer = readFileSync(candidate.file);
        const sha256 = createHash('sha256').update(buffer).digest('hex');
        assetState = {
          configured: true, source: candidate.source, bytes: buffer.length, sha256,
          matchesPinned: buffer.length === PINNED_BYTES && sha256 === PINNED_SHA256, buffer,
        };
        return assetState;
      } catch {
        // try the next candidate
      }
    }
    assetState = { configured: false, source: null, bytes: null, sha256: null, matchesPinned: false, buffer: null };
    return assetState;
  }
  function assetInfo() {
    const a = resolveAsset();
    return {
      configured: a.configured,
      source: a.source,
      bytes: a.bytes,
      sha256: a.sha256,
      matchesPinned: a.matchesPinned,
      expected: { bytes: PINNED_BYTES, sha256: PINNED_SHA256 },
      hint: 'Bring your own authorized copy of the mannequin GLB. Set the BOLDY_LOD1_GLB environment variable to its path (absolute, or relative to the Mini App data directory) before starting MiniMax Code, or place boldy-lod1.glb in the Mini App data directory, then reopen the Mini App.',
    };
  }
  function serveBoldyGlb(response) {
    const a = resolveAsset();
    if (!a.configured || !a.buffer) throw new HttpError(404, 'ASSET_NOT_CONFIGURED', assetInfo().hint);
    response.writeHead(200, { 'content-type': 'model/gltf-binary', 'content-length': a.buffer.length, 'cache-control': 'no-store' });
    response.end(a.buffer);
  }

  function serveStatic(response, pathname) {
    let rel;
    if (pathname === '/lab' || pathname === '/lab/') rel = 'index.html';
    else if (pathname.startsWith('/assets/')) rel = decodeURIComponent(pathname.slice('/assets/'.length));
    else throw new HttpError(404, 'NOT_FOUND', 'Not found.');
    if (!rel || rel.includes('\0') || rel.includes('\\')) throw new HttpError(404, 'NOT_FOUND', 'Not found.');
    const file = resolve(clientRoot, rel);
    if (file !== clientRoot && !file.startsWith(clientRoot + sep)) throw new HttpError(404, 'NOT_FOUND', 'Not found.');
    const ext = file.slice(file.lastIndexOf('.')).toLowerCase();
    if (!MIME[ext]) throw new HttpError(404, 'NOT_FOUND', 'Not found.');
    let buf = served.get(file);
    if (!buf) {
      try { buf = readFileSync(file); } catch { throw new HttpError(404, 'NOT_FOUND', 'Not found.'); }
      served.set(file, buf);
    }
    response.writeHead(200, { 'content-type': MIME[ext], 'content-length': buf.length, 'cache-control': 'no-store' });
    response.end(buf);
  }

  async function handle(request, response) {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    const pathname = url.pathname;
    const method = request.method ?? 'GET';

    if (method === 'GET' || method === 'HEAD') {
      if (pathname === '/') { response.writeHead(302, { location: '/lab' }); response.end(); return; }
      if (pathname === '/api/asset-info') {
        sendJson(response, 200, { ok: true, asset: assetInfo() });
        return;
      }
      if (pathname === '/assets/boldy/boldy-lod1.glb') {
        serveBoldyGlb(response);
        return;
      }
      if (pathname === '/lab' || pathname === '/lab/' || pathname.startsWith('/assets/')) {
        serveStatic(response, pathname);
        return;
      }
      if (pathname === '/api/recipes') {
        sendJson(response, 200, { ok: true, recipes: store.list() });
        return;
      }
    }

    if (pathname === '/api/recipes' && method === 'POST') {
      const text = await readBody(request);
      let payload;
      try { payload = JSON.parse(text); } catch { throw new HttpError(400, 'INVALID_JSON', 'Request body must be valid JSON.'); }
      if (!isPlainObject(payload)) throw new HttpError(400, 'INVALID_RECIPE', 'Request body must be a JSON object.');
      onlyKeys(payload, ['name', 'config'], 'body');
      const name = validateName(payload.name);
      const config = validateConfig(payload.config);
      const recipe = store.add(name, config);
      context.logger?.info?.('recipes.saved');
      sendJson(response, 201, { ok: true, recipe });
      return;
    }

    const del = /^\/api\/recipes\/([0-9a-f-]{36})$/.exec(pathname);
    if (del && method === 'DELETE') {
      const removed = store.remove(del[1]);
      context.logger?.info?.('recipes.deleted');
      sendJson(response, 200, { ok: true, removed });
      return;
    }

    throw new HttpError(404, 'NOT_FOUND', 'Not found.');
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error) => {
      if (!response.headersSent) sendError(response, error);
      else response.destroy();
    });
  });
  const sockets = new Set();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  await new Promise((resolveListen, rejectListen) => {
    const onError = (error) => rejectListen(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolveListen();
    });
  });
  context.logger?.info?.('miniapp.runtime.listening');

  let disposal;
  const dispose = () => {
    if (disposal) return disposal;
    context.signal.removeEventListener('abort', onAbort);
    disposal = new Promise((resolveClose) => {
      for (const socket of sockets) socket.destroy();
      server.close(() => resolveClose());
    });
    return disposal;
  };
  const onAbort = () => { void dispose().catch(() => undefined); };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}
