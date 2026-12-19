// @ts-check

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';

import { project } from './data/project.mjs';
import { shots } from './data/shots.mjs';
import { method } from './data/method.mjs';
import { createStore } from './store.mjs';
import { createPolisher, describeShot, describeScene } from './polish.mjs';

/** @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext */
/** @typedef {import('./miniapp-api.js').MiniAppLifecycle} MiniAppLifecycle */

const MAX_BODY = 512 * 1024;

function sendJson(response, status, body) {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload)
  });
  response.end(payload);
}

function sendText(response, status, contentType, body) {
  response.writeHead(status, {
    'content-type': contentType,
    'content-length': Buffer.byteLength(body)
  });
  response.end(body);
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error('payload_too_large');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function scopeFor(payload) {
  if (payload.scope === 'shot') {
    const shot = shots.find((item) => item.id === payload.shotId);
    if (!shot) throw new Error('shot_not_found');
    return { key: 'shot', label: '镜头 ' + shot.no + '（' + shot.tc + '｜' + shot.title + '）', material: describeShot(shot) };
  }
  if (payload.scope === 'scene') {
    const sceneShots = shots.filter((item) => item.scene === payload.scene);
    if (!sceneShots.length) throw new Error('scene_not_found');
    return { key: 'scene', label: sceneShots[0].scene + '（' + sceneShots.length + ' 镜）', material: describeScene(sceneShots) };
  }
  return { key: 'film', label: '全片（' + shots.length + ' 镜 / 6 场）', material: describeScene(shots) };
}

/**
 * @param {MiniAppContext} context
 * @returns {Promise<MiniAppLifecycle>}
 */
export async function start(context) {
  const clientDir = join(context.pluginRoot, 'miniapp/client');
  const clientEntry = await readFile(join(clientDir, 'index.html'));
  const clientCss = await readFile(join(clientDir, 'styles.css'));
  const clientJs = await readFile(join(clientDir, 'app.js'));

  const store = createStore(context.dataDir);
  await store.load();
  const polisher = createPolisher(context, store);

  const server = createServer((request, response) => {
    void handle(request, response).catch((error) => {
      context.logger.warn('miniapp.request.failed', { message: String(error && error.message) });
      if (!response.headersSent) sendJson(response, 500, { error: 'internal_error' });
      else response.end();
    });
  });

  async function handle(request, response) {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    const path = url.pathname;
    const httpMethod = request.method ?? 'GET';

    if (httpMethod === 'GET' && (path === '/' || path === '/index.html')) {
      sendText(response, 200, 'text/html; charset=utf-8', clientEntry);
      return;
    }
    if (httpMethod === 'GET' && path === '/styles.css') {
      sendText(response, 200, 'text/css; charset=utf-8', clientCss);
      return;
    }
    if (httpMethod === 'GET' && path === '/app.js') {
      sendText(response, 200, 'text/javascript; charset=utf-8', clientJs);
      return;
    }
    if (httpMethod === 'GET' && path === '/api/project') {
      sendJson(response, 200, { project, shots, method });
      return;
    }
    if (httpMethod === 'GET' && path === '/api/state') {
      sendJson(response, 200, store.get());
      return;
    }
    if (httpMethod === 'POST' && path === '/api/notes') {
      const body = await readJson(request);
      const value = await store.setNote(body.shotId, body.text);
      sendJson(response, 200, { shotId: body.shotId, text: value });
      return;
    }
    if (httpMethod === 'POST' && path === '/api/checklist') {
      const body = await readJson(request);
      const value = await store.setChecklist(body.itemId, body.done);
      sendJson(response, 200, { itemId: body.itemId, ...value });
      return;
    }
    if (httpMethod === 'POST' && path === '/api/polish') {
      const body = await readJson(request);
      const scope = scopeFor(body);
      const record = await polisher.start(scope, body, shots);
      sendJson(response, 202, record);
      return;
    }
    if (httpMethod === 'GET' && path === '/api/polish') {
      const record = polisher.get(url.searchParams.get('id') ?? '');
      if (!record) { sendJson(response, 404, { error: 'not_found' }); return; }
      sendJson(response, 200, record);
      return;
    }
    if (httpMethod === 'POST' && path === '/api/polish/followup') {
      const body = await readJson(request);
      const record = store.findPolish(body.id);
      if (!record) { sendJson(response, 404, { error: 'not_found' }); return; }
      const next = await polisher.followup(record, String(body.text ?? '').trim());
      sendJson(response, 202, next);
      return;
    }
    if (httpMethod === 'POST' && path === '/api/polish/approve') {
      const body = await readJson(request);
      const record = store.findPolish(body.id);
      if (!record) { sendJson(response, 404, { error: 'not_found' }); return; }
      const decision = body.decision === 'allowOnce' ? 'allowOnce' : 'deny';
      const next = await polisher.approve(record, body.requestId, decision);
      sendJson(response, 200, next);
      return;
    }
    if (httpMethod === 'POST' && path === '/api/polish/answer') {
      const body = await readJson(request);
      const record = store.findPolish(body.id);
      if (!record) { sendJson(response, 404, { error: 'not_found' }); return; }
      const next = await polisher.answer(record, body.requestId, Array.isArray(body.answers) ? body.answers : []);
      sendJson(response, 202, next);
      return;
    }
    if (httpMethod === 'DELETE' && path === '/api/polish') {
      const id = url.searchParams.get('id') ?? '';
      polisher.cancel(id);
      await store.removePolish(id);
      sendJson(response, 200, { removed: id });
      return;
    }

    sendJson(response, 404, { error: 'not_found' });
  }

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