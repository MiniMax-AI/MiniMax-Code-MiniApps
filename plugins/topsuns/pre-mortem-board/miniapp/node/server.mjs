// @ts-check

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { evaluate, computeCalibration, GATES } from './engine.mjs';
import { createStore } from './store.mjs';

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
  const store = createStore(context.dataDir);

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

  const snapshotOf = (decision, inputs) => {
    const result = evaluate(inputs);
    return {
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
      computedAt: new Date().toISOString(),
    };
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
        const { decisions, trash } = await store.list();
        sendJson(response, 200, { decisions, trash });
        return;
      }

      if (method === 'POST' && pathname === '/api/decisions') {
        const body = await readBody(request);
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
            counts: { red: 0, amber: 0, green: 0, answered: 0, total: GATES.length },
            gates: [],
            computedAt: now,
          },
          outcome: { result: '', notes: '', filledAt: '' },
        };
        await store.create(decision);
        sendJson(response, 201, { decision });
        return;
      }

      const restoreMatch = pathname.match(/^\/api\/decisions\/([^/]+)\/restore$/);
      if (method === 'POST' && restoreMatch) {
        const id = decodeURIComponent(restoreMatch[1]);
        const decision = await store.restore(id);
        if (!decision) {
          sendJson(response, 404, { error: 'not_found' });
          return;
        }
        sendJson(response, 200, { decision });
        return;
      }

      if (method === 'POST' && pathname === '/api/trash/purge') {
        const removed = await store.purgeTrash();
        sendJson(response, 200, { removed });
        return;
      }

      const itemMatch = pathname.match(/^\/api\/decisions\/([^/]+)$/);
      if (itemMatch) {
        const id = decodeURIComponent(itemMatch[1]);
        if (method === 'GET') {
          const { decisions } = await store.list();
          const decision = decisions.find((d) => d.id === id);
          if (!decision) {
            sendJson(response, 404, { error: 'not_found' });
            return;
          }
          sendJson(response, 200, { decision });
          return;
        }
        if (method === 'PUT') {
          const body = await readBody(request);
          const { decisions } = await store.list();
          const current = decisions.find((d) => d.id === id);
          if (!current) {
            sendJson(response, 404, { error: 'not_found' });
            return;
          }
          const now = new Date().toISOString();
          const inputs = body.inputs && typeof body.inputs === 'object' ? body.inputs : current.inputs || {};
          const patch = {
            title: body.title !== undefined ? String(body.title).slice(0, 120) : current.title,
            category: body.category !== undefined ? String(body.category).slice(0, 40) : current.category,
            inputs,
            snapshot: snapshotOf(current, inputs),
            updatedAt: now,
          };
          if (body.outcome && typeof body.outcome === 'object') {
            patch.outcome = {
              result: String(body.outcome.result || ''),
              notes: String(body.outcome.notes || '').slice(0, 2000),
              filledAt: body.outcome.result ? now : '',
            };
          }
          const decision = await store.update(id, patch);
          if (!decision) {
            sendJson(response, 404, { error: 'not_found' });
            return;
          }
          sendJson(response, 200, { decision });
          return;
        }
        if (method === 'DELETE') {
          const removed = await store.remove(id);
          if (!removed) {
            sendJson(response, 404, { error: 'not_found' });
            return;
          }
          sendJson(response, 200, { decision: removed });
          return;
        }
        sendJson(response, 405, { error: 'method_not_allowed' });
        return;
      }

      if (method === 'GET' && pathname === '/api/calibration') {
        const { decisions } = await store.list();
        sendJson(response, 200, computeCalibration(decisions));
        return;
      }

      sendJson(response, 404, { error: 'not_found' });
    } catch (error) {
      const message = error && error.message ? error.message : 'internal_error';
      const code = error && error.code ? error.code : '';
      if (code === 'STORE_UNREADABLE') {
        // 数据文件损坏且没有可用备份：明确报错，绝不用空台账覆盖它
        sendJson(response, 500, { error: 'store_unreadable' });
        return;
      }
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
