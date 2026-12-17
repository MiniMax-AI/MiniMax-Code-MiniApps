// @ts-check

import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { evaluate, computeCalibration } from './engine.mjs';

/** @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext */
/** @typedef {import('./miniapp-api.js').MiniAppLifecycle} MiniAppLifecycle */

const CLIENT_FILES = {
  '/workbench': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'application/javascript; charset=utf-8' },
  '/styles.css': { file: 'styles.css', type: 'text/css; charset=utf-8' },
};

const MAX_BODY_BYTES = 1024 * 512;

export async function start(context) {
  const clientDir = join(context.pluginRoot, 'miniapp/client');
  const enginePath = join(context.pluginRoot, 'miniapp/node/engine.mjs');
  const storePath = join(context.dataDir, 'decisions.json');

  await mkdir(context.dataDir, { recursive: true });

  const readStore = async () => {
    try {
      const raw = await readFile(storePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.decisions)) return parsed;
    } catch {
      /* 首次运行或文件损坏：落到空台账 */
    }
    return { version: 1, decisions: [] };
  };

  const writeStore = async (store) => {
    const tmp = `${storePath}.tmp`;
    await writeFile(tmp, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
    await rename(tmp, storePath);
  };

  const readBody = (request) =>
    new Promise((resolve, reject) => {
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
      request.on('end', () => {
        if (chunks.length === 0) {
          resolve({});
          return;
        }
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          reject(new Error('invalid_json'));
        }
      });
      request.on('error', reject);
    });

  const sendJson = (response, status, payload) => {
    const body = JSON.stringify(payload);
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    });
    response.end(body);
  };

  const sendText = (response, status, body, type) => {
    response.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
    response.end(body);
  };

  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? '/', 'http://miniapp.local');
      const pathname = url.pathname;
      const method = (request.method || 'GET').toUpperCase();

      if (method === 'GET' && CLIENT_FILES[pathname]) {
        const entry = CLIENT_FILES[pathname];
        const content = await readFile(join(clientDir, entry.file));
        sendText(response, 200, content, entry.type);
        return;
      }
      if (method === 'GET' && pathname === '/engine.js') {
        const content = await readFile(enginePath);
        sendText(response, 200, content, 'application/javascript; charset=utf-8');
        return;
      }

      if (method === 'GET' && pathname === '/api/decisions') {
        const store = await readStore();
        sendJson(response, 200, { decisions: store.decisions });
        return;
      }

      if (method === 'POST' && pathname === '/api/decisions') {
        const body = await readBody(request);
        const store = await readStore();
        const now = new Date().toISOString();
        const decision = {
          id: `d_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
          title: String(body.title || '未命名决策').slice(0, 120),
          category: String(body.category || '其他').slice(0, 40),
          createdAt: now,
          updatedAt: now,
          inputs: {},
          snapshot: {
            verdict: 'incomplete',
            counts: { red: 0, amber: 0, green: 0, answered: 0, total: 13 },
            gates: [],
            computedAt: now,
          },
          outcome: { result: '', notes: '', filledAt: '' },
        };
        store.decisions.push(decision);
        await writeStore(store);
        sendJson(response, 201, { decision });
        return;
      }

      const itemMatch = pathname.match(/^\/api\/decisions\/([^/]+)$/);
      if (itemMatch) {
        const id = decodeURIComponent(itemMatch[1]);
        const store = await readStore();
        const index = store.decisions.findIndex((d) => d.id === id);
        if (index === -1) {
          sendJson(response, 404, { error: 'not_found' });
          return;
        }
        if (method === 'GET') {
          sendJson(response, 200, { decision: store.decisions[index] });
          return;
        }
        if (method === 'PUT') {
          const body = await readBody(request);
          const current = store.decisions[index];
          const now = new Date().toISOString();
          const inputs = body.inputs && typeof body.inputs === 'object' ? body.inputs : current.inputs || {};
          const result = evaluate(inputs);
          const next = {
            ...current,
            title: body.title !== undefined ? String(body.title).slice(0, 120) : current.title,
            category: body.category !== undefined ? String(body.category).slice(0, 40) : current.category,
            inputs,
            snapshot: {
              verdict: result.verdict,
              counts: result.counts,
              gates: result.gates.map((g) => ({
                id: g.id,
                title: g.title,
                source: g.source,
                level: g.level,
                why: g.why,
                action: g.action,
              })),
              computedAt: now,
            },
            updatedAt: now,
          };
          if (body.outcome && typeof body.outcome === 'object') {
            next.outcome = {
              result: String(body.outcome.result || ''),
              notes: String(body.outcome.notes || '').slice(0, 2000),
              filledAt: body.outcome.result ? now : '',
            };
          }
          store.decisions[index] = next;
          await writeStore(store);
          sendJson(response, 200, { decision: next });
          return;
        }
        if (method === 'DELETE') {
          const removed = store.decisions.splice(index, 1)[0];
          await writeStore(store);
          sendJson(response, 200, { decision: removed });
          return;
        }
        sendJson(response, 405, { error: 'method_not_allowed' });
        return;
      }

      if (method === 'GET' && pathname === '/api/calibration') {
        const store = await readStore();
        sendJson(response, 200, computeCalibration(store.decisions));
        return;
      }

      sendJson(response, 404, { error: 'not_found' });
    } catch (error) {
      const message = error && error.message ? error.message : 'internal_error';
      const status = message === 'invalid_json' ? 400 : message === 'payload_too_large' ? 413 : 500;
      sendJson(response, status, { error: message });
    }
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

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}
