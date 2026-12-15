import { createServer } from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';

import { createState } from './state.mjs';
import { handleRpc } from './mcp.mjs';
import { isInside, listDirectory, listWorkspaceMarkdown } from './fs-browser.mjs';
import { assetMime, trustedRequest } from './guard.mjs';
import { json, serveStatic } from './static.mjs';

const MAX_BODY = 8 * 1024 * 1024;
export async function start(context) {
  const app = createEditorServer(context);
  await listen(app.server, context.listen.host, context.listen.port);
  context.logger.info('editor.runtime.listening');
  const onAbort = () => {
    void app.dispose();
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await app.dispose();
  return { dispose: app.dispose };
}

export function createEditorServer(context) {
  const clientRoot = path.join(context.pluginRoot, 'miniapp', 'client');
  let current = null;
  let keepAlive = null;
  let disposed = false;

  const page = {
    isConnected: () => current !== null,
    send: (event) => {
      if (!current) return false;
      try {
        current.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n');
        return true;
      } catch {
        return false;
      }
    },
  };

  const state = createState({ dataDir: context.dataDir, logger: context.logger, page });
  const server = createServer((request, response) => {
    void route(request, response).catch((error) => {
      json(response, 500, { error: 'INTERNAL', message: error instanceof Error ? error.message : String(error) });
    });
  });

  async function route(request, response) {
    const url = new URL(request.url ?? '/', 'http://editor.local');
    const guarded = url.pathname.startsWith('/api/') || url.pathname === '/mcp/editor';
    if (guarded && !trustedRequest(request)) return json(response, 403, { error: 'ORIGIN_NOT_ALLOWED' });
    if (request.method === 'GET' && url.pathname === '/api/events') return events(request, response);
    if (request.method === 'GET' && url.pathname === '/api/doc/current') return json(response, 200, state.current());
    if (request.method === 'GET' && url.pathname === '/api/doc/asset') return asset(url, response);
    if (request.method === 'GET' && url.pathname === '/api/fs/workspace') {
      try {
        return json(response, 200, await listWorkspaceMarkdown(url.searchParams.get('dir') ?? ''));
      } catch (error) {
        return json(response, 400, { error: error instanceof Error ? error.message : 'LIST_FAILED' });
      }
    }
    if (request.method === 'GET' && url.pathname === '/api/fs/list') {
      try {
        return json(response, 200, await listDirectory(url.searchParams.get('dir') ?? ''));
      } catch (error) {
        return json(response, 400, { error: error instanceof Error ? error.message : 'LIST_FAILED' });
      }
    }
    if (request.method === 'POST' && url.pathname === '/mcp/editor') return mcp(request, response);
    if (request.method === 'POST' && url.pathname.startsWith('/api/')) {
      return api(request, response, url.pathname);
    }
    if (request.method === 'GET') return serveStatic(clientRoot, url.pathname, response);
    return json(response, 404, { error: 'NOT_FOUND' });
  }

  async function api(request, response, pathname) {
    let body;
    try {
      body = await readJson(request);
    } catch (error) {
      return json(response, 400, { error: error instanceof Error ? error.message : 'BAD_BODY' });
    }
    if (pathname === '/api/doc/open') {
      const opened = await state.openDoc(body);
      if (opened.status === 'OPENED') state.writeLive();
      return json(response, 200, opened);
    }
    if (pathname === '/api/doc/mirror') return json(response, 200, state.mirror(body));
    if (pathname === '/api/doc/patch-ack') {
      const ok = state.ack(String(body.patchId ?? ''), body);
      return json(response, ok ? 200 : 404, { ok });
    }
    if (pathname === '/api/doc/open-ack') {
      const ok = state.ackOpen(String(body.requestId ?? ''), body);
      return json(response, ok ? 200 : 404, { ok });
    }
    if (pathname === '/api/doc/undo-patch') {
      const result = await state.undo(body);
      return json(response, 200, result);
    }
    return json(response, 404, { error: 'NOT_FOUND' });
  }

  async function mcp(request, response) {
    let body;
    try {
      body = await readJson(request);
    } catch (error) {
      return json(response, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    }
    const result = await handleRpc(body, state);
    if (result === null) {
      response.writeHead(202);
      response.end();
      return;
    }
    json(response, 200, result);
  }

  async function asset(url, response) {
    const doc = state.doc;
    if (!doc || url.searchParams.get('docId') !== doc.docId) return json(response, 404, { error: 'DOC_NOT_FOUND' });
    const rel = url.searchParams.get('rel');
    if (!rel) return json(response, 400, { error: 'REL_MISSING' });
    const root = await fs.realpath(doc.workspaceDir).catch(() => doc.workspaceDir);
    const resolved = await fs.realpath(path.resolve(root, rel)).catch(() => null);
    if (!resolved || !isInside(root, resolved)) return json(response, 403, { error: 'OUT_OF_WORKSPACE' });
    const mime = assetMime(path.extname(resolved));
    if (!mime) return json(response, 415, { error: 'UNSUPPORTED_ASSET' });
    const data = await fs.readFile(resolved).catch(() => null);
    if (!data) return json(response, 404, { error: 'FILE_NOT_FOUND' });
    response.writeHead(200, {
      'content-type': mime,
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; sandbox",
      'x-content-type-options': 'nosniff',
    });
    response.end(data);
  }

  function events(request, response) {
    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    if (current && current !== response) {
      try {
        current.end();
      } catch {
        // the old page is already gone
      }
    }
    current = response;
    response.write('retry: 1000\n\n');
    response.write('event: hello\ndata: ' + JSON.stringify({ ok: true }) + '\n\n');
    clearInterval(keepAlive);
    keepAlive = setInterval(() => {
      try {
        response.write(': ping\n\n');
      } catch {
        // the client vanished; close handles it
      }
    }, 20000);
    request.on('close', () => {
      clearInterval(keepAlive);
      if (current === response) current = null;
      state.writeLive();
    });
  }

  async function dispose() {
    if (disposed) return;
    disposed = true;
    clearInterval(keepAlive);
    if (current) {
      try {
        current.end();
      } catch {
        // already closed
      }
      current = null;
    }
    state.dispose();
    await state.flush();
    await new Promise((resolve) => server.close(() => resolve()));
  }

  return { server, state, dispose };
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

async function readJson(request) {
  const type = String(request.headers['content-type'] ?? '');
  if (type && !type.includes('application/json')) throw new Error('BAD_CONTENT_TYPE');
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error('BODY_TOO_LARGE');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
