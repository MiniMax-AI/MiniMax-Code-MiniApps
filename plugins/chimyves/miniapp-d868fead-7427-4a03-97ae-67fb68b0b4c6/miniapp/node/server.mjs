import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { CATALOG, CATALOG_BY_ID, DEFAULT_ZONES, MAX_ZONES } from './catalog.mjs';

const HTML_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy':
    "default-src 'none'; connect-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"
};

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff'
};

const MAX_BODY_BYTES = 16 * 1024;

function createDefaultPreferences() {
  return { zones: [...DEFAULT_ZONES], format: '24', floatSize: 'm' };
}

function normalizePreferences(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  if (!Array.isArray(input.zones) || input.zones.length < 1 || input.zones.length > MAX_ZONES) return null;
  const seen = new Set();
  const zones = [];
  for (const id of input.zones) {
    if (typeof id !== 'string' || !CATALOG_BY_ID.has(id) || seen.has(id)) return null;
    seen.add(id);
    zones.push(id);
  }
  if (input.format !== '24' && input.format !== '12') return null;
  const floatSize = input.floatSize === undefined ? 'm' : input.floatSize;
  if (floatSize !== 's' && floatSize !== 'm' && floatSize !== 'l') return null;
  return { zones, format: input.format, floatSize };
}

function sendJson(response, status, payload) {
  response.writeHead(status, JSON_HEADERS);
  response.end(JSON.stringify(payload));
}

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    request.on('data', (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        reject(Object.assign(new Error('payload_too_large'), { code: 'PAYLOAD_TOO_LARGE' }));
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (tooLarge) return;
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('invalid_json'), { code: 'INVALID_JSON' }));
      }
    });
    request.on('error', reject);
  });
}

export async function start(context) {
  const clientEntry = await readFile(join(context.pluginRoot, 'miniapp/client/index.html'));
  const dataDir = context.dataDir;
  const preferencesFile = join(dataDir, 'preferences.json');

  let preferences = await loadPreferences();
  let writeChain = Promise.resolve();
  let tempCounter = 0;

  async function loadPreferences() {
    try {
      const raw = await readFile(preferencesFile, 'utf8');
      const normalized = normalizePreferences(JSON.parse(raw));
      if (normalized) return normalized;
      context.logger?.warn?.('miniapp.preferences.fallback', { reason: 'invalid_schema' });
    } catch (error) {
      if (!error || error.code !== 'ENOENT') {
        context.logger?.warn?.('miniapp.preferences.fallback', { reason: 'unreadable' });
      }
    }
    return createDefaultPreferences();
  }

  async function persistPreferences(next) {
    tempCounter += 1;
    const tempFile = join(dataDir, 'preferences.' + process.pid + '.' + tempCounter + '.tmp');
    const serialized = JSON.stringify(next, null, 2) + '\n';
    try {
      await mkdir(dataDir, { recursive: true });
      await writeFile(tempFile, serialized, { encoding: 'utf8', mode: 0o600 });
      await rename(tempFile, preferencesFile);
    } catch (error) {
      try {
        await unlink(tempFile);
      } catch {}
      throw error;
    }
  }

  function commitPreferences(next) {
    const run = writeChain.then(async () => {
      await persistPreferences(next);
      preferences = { zones: [...next.zones], format: next.format, floatSize: next.floatSize };
      return preferences;
    });
    writeChain = run.catch(() => undefined);
    return run;
  }

  async function handleRequest(request, response) {
    let url;
    try {
      url = new URL(request.url ?? '/', 'http://miniapp.local');
    } catch {
      sendJson(response, 400, { error: 'bad_request' });
      return;
    }

    const method = request.method ?? 'GET';
    const pathname = url.pathname;

    if (pathname === '/dashboard') {
      if (method !== 'GET' && method !== 'HEAD') {
        response.writeHead(405, { ...JSON_HEADERS, allow: 'GET, HEAD' });
        response.end(JSON.stringify({ error: 'method_not_allowed' }));
        return;
      }
      response.writeHead(200, HTML_HEADERS);
      response.end(method === 'HEAD' ? undefined : clientEntry);
      return;
    }

    if (pathname === '/dashboard/api/bootstrap') {
      if (method !== 'GET') {
        response.writeHead(405, { ...JSON_HEADERS, allow: 'GET' });
        response.end(JSON.stringify({ error: 'method_not_allowed' }));
        return;
      }
      sendJson(response, 200, {
        catalog: CATALOG,
        preferences,
        maxZones: MAX_ZONES,
        defaults: { zones: [...DEFAULT_ZONES] }
      });
      return;
    }

    if (pathname === '/dashboard/api/preferences') {
      if (method === 'GET') {
        sendJson(response, 200, preferences);
        return;
      }
      if (method === 'PUT') {
        try {
          const body = await readJsonBody(request);
          const normalized = normalizePreferences(body);
          if (!normalized) {
            sendJson(response, 400, { error: 'invalid_preferences' });
            return;
          }
          const saved = await commitPreferences(normalized);
          sendJson(response, 200, saved);
        } catch (error) {
          if (error && error.code === 'PAYLOAD_TOO_LARGE') {
            sendJson(response, 413, { error: 'payload_too_large' });
          } else if (error && error.code === 'INVALID_JSON') {
            sendJson(response, 400, { error: 'invalid_json' });
          } else {
            context.logger?.error?.('miniapp.preferences.save_failed');
            sendJson(response, 500, { error: 'save_failed' });
          }
        }
        return;
      }
      response.writeHead(405, { ...JSON_HEADERS, allow: 'GET, PUT' });
      response.end(JSON.stringify({ error: 'method_not_allowed' }));
      return;
    }

    sendJson(response, 404, { error: 'not_found' });
  }

  const server = createServer((request, response) => {
    handleRequest(request, response).catch(() => {
      context.logger?.error?.('miniapp.request_failed');
      if (!response.headersSent) sendJson(response, 500, { error: 'internal_error' });
      else response.destroy();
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

  context.logger?.info?.('miniapp.runtime.listening');

  let disposal;
  const dispose = () => {
    if (disposal) return disposal;
    context.signal.removeEventListener('abort', onAbort);
    disposal = (async () => {
      if (server.listening) {
        await new Promise((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections?.();
        });
      }
      await Promise.race([
        writeChain.catch(() => undefined),
        new Promise((resolve) => {
          const timer = setTimeout(resolve, 700);
          if (typeof timer.unref === 'function') timer.unref();
        })
      ]);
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
