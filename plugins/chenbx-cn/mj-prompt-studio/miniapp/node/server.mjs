// @ts-check

import { readFile, writeFile, rename, mkdir, unlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

/** @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext */
/** @typedef {import('./miniapp-api.js').MiniAppLifecycle} MiniAppLifecycle */

/**
 * @typedef {object} StoredSnippet
 * @property {string} id
 * @property {string} name
 * @property {string} text
 * @property {string} createdAt
 */

const STORE_FILE = 'snippets.json';
const MAX_SNIPPETS = 200;
const MAX_BODY_BYTES = 64 * 1024;

/**
 * @param {import('node:http').IncomingMessage} request
 * @returns {Promise<string>}
 */
function readBody(request) {
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('payload_too_large'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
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
 * @param {string} dataDir
 * @returns {Promise<StoredSnippet[]>}
 */
async function loadSnippets(dataDir) {
  try {
    const raw = await readFile(join(dataDir, STORE_FILE), 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.snippets)) return [];
    return parsed.snippets.filter(
      (item) => item && typeof item.id === 'string' && typeof item.text === 'string',
    );
  } catch {
    return [];
  }
}

/**
 * @param {string} dataDir
 * @param {StoredSnippet[]} snippets
 */
async function saveSnippets(dataDir, snippets) {
  await mkdir(dataDir, { recursive: true });
  const target = join(dataDir, STORE_FILE);
  // A unique temp name per write, so two concurrent saves never share a file
  // and overwrite each other's result.
  const temp = join(dataDir, `${STORE_FILE}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  await writeFile(temp, JSON.stringify({ snippets }, null, 2), 'utf8');
  try {
    await rename(temp, target);
  } catch {
    await unlink(target).catch(() => undefined);
    await rename(temp, target);
  }
}

/**
 * @returns {string}
 */
function makeId() {
  return `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Serve the page declared in miniapp.json plus the snippet routes used by the page.
 * @param {MiniAppContext} context
 * @returns {Promise<MiniAppLifecycle>}
 */
export async function start(context) {
  const dataDir = context.dataDir;
  await mkdir(dataDir, { recursive: true });
  const clientEntry = await readFile(join(context.pluginRoot, 'miniapp/client/index.html'));

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    const method = request.method ?? 'GET';

    if (method === 'GET' && (url.pathname === '/dashboard' || url.pathname === '/')) {
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-length': clientEntry.byteLength,
        'cache-control': 'no-store',
      });
      response.end(clientEntry);
      return;
    }

    if (method === 'GET' && url.pathname === '/api/snippets') {
      loadSnippets(dataDir)
        .then((snippets) => sendJson(response, 200, { snippets }))
        .catch(() => sendJson(response, 500, { error: 'read_failed' }));
      return;
    }

    if (method === 'POST' && url.pathname === '/api/snippets') {
      readBody(request)
        .then(async (raw) => {
          /** @type {{ name?: unknown, text?: unknown }} */
          let payload;
          try {
            payload = JSON.parse(raw || '{}');
          } catch {
            sendJson(response, 400, { error: 'invalid_json' });
            return;
          }
          const name = typeof payload.name === 'string' ? payload.name.trim().slice(0, 80) : '';
          const text = typeof payload.text === 'string' ? payload.text.slice(0, 8000) : '';
          if (!text) {
            sendJson(response, 400, { error: 'text_required' });
            return;
          }
          const snippets = await loadSnippets(dataDir);
          /** @type {StoredSnippet} */
          const snippet = {
            id: makeId(),
            name: name || text.slice(0, 20),
            text,
            createdAt: new Date().toISOString(),
          };
          const next = [snippet, ...snippets].slice(0, MAX_SNIPPETS);
          await saveSnippets(dataDir, next);
          context.logger.info('miniapp.snippet.saved', { count: next.length });
          sendJson(response, 201, { snippet });
        })
        .catch(() => sendJson(response, 400, { error: 'invalid_request' }));
      return;
    }

    if (method === 'DELETE' && url.pathname.startsWith('/api/snippets/')) {
      const rawId = url.pathname.slice('/api/snippets/'.length);
      let id;
      try {
        id = decodeURIComponent(rawId);
      } catch {
        // A malformed percent-encoding must not take the Node process down.
        sendJson(response, 400, { error: 'encoded_invalid' });
        return;
      }
      loadSnippets(dataDir)
        .then(async (snippets) => {
          const next = snippets.filter((item) => item.id !== id);
          if (next.length === snippets.length) {
            sendJson(response, 404, { error: 'not_found' });
            return;
          }
          await saveSnippets(dataDir, next);
          context.logger.info('miniapp.snippet.deleted', { count: next.length });
          sendJson(response, 200, { ok: true });
        })
        .catch(() => sendJson(response, 500, { error: 'delete_failed' }));
      return;
    }

    sendJson(response, 404, { error: 'not_found' });
  });

  await listen(server, context.listen.host, context.listen.port);
  context.logger.info('miniapp.runtime.listening');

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
  });
}
