// Operations Hub Node runtime: serves the Client page, the page API, an SSE change feed
// and the opsdesk managed MCP endpoint from the single Host-assigned listener.

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { createStore } from './store.mjs';
import { createDomain } from './domain.mjs';
import { createTools } from './tools.mjs';
import { createMcpHandler } from './mcp.mjs';

const MAX_API_BODY = 262144;
const MCP_PATH = '/mcp/opsdesk';
const ID_PATTERN = /^[A-Z]{3}-\d{1,9}$/;

function sendJson(res, status, payload, extraHeaders = {}) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extraHeaders });
  res.end(JSON.stringify(payload));
}

function readJson(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        settled = true;
        const error = new Error('The request is too large.');
        error.status = 413;
        reject(error);
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          const error = new Error('The request body must be a JSON object.');
          error.status = 400;
          reject(error);
          return;
        }
        resolve(parsed);
      } catch {
        const error = new Error('The request body must be valid JSON.');
        error.status = 400;
        reject(error);
      }
    });
    req.on('error', (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
  });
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

export async function start(context) {
  const clientDir = join(context.pluginRoot, 'miniapp', 'client');
  const indexHtml = await readFile(join(clientDir, 'index.html'));
  const assetDefs = {
    '/assets/app.css': { file: 'app.css', type: 'text/css; charset=utf-8' },
    '/assets/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
    '/assets/audio-capture.js': { file: 'audio-capture.js', type: 'text/javascript; charset=utf-8' },
  };
  const assets = {};
  for (const [route, def] of Object.entries(assetDefs)) {
    assets[route] = { type: def.type, body: await readFile(join(clientDir, def.file)) };
  }

  const sseClients = new Set();
  const store = createStore(context.dataDir);
  if (store.loadError) context.logger?.warn?.('miniapp.opsdesk.store_unreadable');
  const domain = createDomain({
    store,
    onChange: (change) => {
      broadcast(change);
    },
  });
  const tools = createTools(domain);
  const mcp = createMcpHandler(tools);

  function broadcast(change) {
    const frame = 'event: change\ndata: ' + JSON.stringify(change) + '\n\n';
    for (const client of sseClients) {
      try {
        client.write(frame);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  function openSse(req, res) {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write('retry: 2500\n\n');
    res.write('event: hello\ndata: ' + JSON.stringify({ revision: store.state.revision }) + '\n\n');
    sseClients.add(res);
    const cleanup = () => {
      sseClients.delete(res);
    };
    req.on('close', cleanup);
    res.on('error', cleanup);
  }

  function sendError(res, error) {
    if (error && error.name === 'DomainError') {
      sendJson(res, typeof error.status === 'number' ? error.status : 400, { error: error.message });
      return;
    }
    context.logger?.warn?.('miniapp.opsdesk.request_failed');
    sendJson(res, 500, { error: 'Something went wrong on the server. Nothing may have been saved — check the dashboard and try again.' });
  }

  function serveBuffer(res, method, body, type) {
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
    if (method === 'HEAD') res.end();
    else res.end(body);
  }

  async function dispatchApi(parts, body) {
    const who = 'you';
    const [, resource, id, action, extra] = parts;
    if (extra !== undefined && extra !== '') return null;
    if (parts.length === 2) {
      if (resource === 'customers') return domain.saveCustomer(who, body);
      if (resource === 'bookings') return domain.saveBooking(who, body);
      if (resource === 'followups') return domain.saveFollowup(who, body);
      if (resource === 'ledger') return domain.recordLedgerEntry(who, body);
      if (resource === 'inventory') return domain.saveInventoryItem(who, body);
      return null;
    }
    if (parts.length !== 4) return null;
    if (!ID_PATTERN.test(id)) {
      const error = new Error('That record ID is not valid.');
      error.name = 'DomainError';
      error.status = 400;
      throw error;
    }
    if (resource === 'messages' && action === 'action') {
      return domain.updateMessage(who, { id, action: body.action, replyText: body.replyText });
    }
    if (resource === 'bookings' && action === 'status') return domain.setBookingStatus(who, { id, status: body.status });
    if (resource === 'quotes' && action === 'status') return domain.setQuoteStatus(who, { id, status: body.status });
    if (resource === 'invoices' && action === 'status') return domain.setInvoiceStatus(who, { id, status: body.status });
    if (resource === 'followups' && action === 'status') {
      if (body.status !== 'done' && body.status !== 'open') {
        const error = new Error("status must be 'done' or 'open'.");
        error.name = 'DomainError';
        error.status = 400;
        throw error;
      }
      return domain.completeFollowup(who, { id, done: body.status === 'done' });
    }
    if (resource === 'inventory' && action === 'adjust') {
      return domain.adjustStock(who, { id, change: body.change, reason: body.reason });
    }
    if (action === 'delete') {
      const typeByResource = { customers: 'customer', messages: 'message', bookings: 'booking', quotes: 'quote', invoices: 'invoice', ledger: 'ledger', inventory: 'inventory', followups: 'followup' };
      const type = typeByResource[resource];
      if (!type) return null;
      return domain.deleteRecord(who, { type, id });
    }
    return null;
  }

  async function handle(req, res) {
    const url = new URL(req.url ?? '/', 'http://miniapp.local');
    const pathname = url.pathname;
    const method = req.method ?? 'GET';

    if (pathname === MCP_PATH) {
      await mcp(req, res);
      return;
    }

    if (method === 'GET' || method === 'HEAD') {
      if (pathname === '/dashboard' || pathname === '/' || pathname === '/index.html') {
        serveBuffer(res, method, indexHtml, 'text/html; charset=utf-8');
        return;
      }
      if (Object.prototype.hasOwnProperty.call(assets, pathname)) {
        const asset = assets[pathname];
        serveBuffer(res, method, asset.body, asset.type);
        return;
      }
      if (pathname === '/api/snapshot') {
        try {
          sendJson(res, 200, domain.snapshot());
        } catch (error) {
          sendError(res, error);
        }
        return;
      }
      if (pathname === '/api/events') {
        openSse(req, res);
        return;
      }
      sendJson(res, 404, { error: 'Not found.' });
      return;
    }

    if (method === 'POST' && pathname.startsWith('/api/')) {
      let body;
      try {
        body = await readJson(req, MAX_API_BODY);
      } catch (error) {
        sendJson(res, error.status || 400, { error: error.message || 'Invalid request body.' });
        return;
      }
      try {
        const parts = pathname.split('/').filter(Boolean).map((part) => decodeURIComponent(part));
        const result = await dispatchApi(parts, body);
        if (!result) {
          sendJson(res, 404, { error: 'Not found.' });
          return;
        }
        sendJson(res, 200, { ok: true, result, snapshot: domain.snapshot() });
      } catch (error) {
        sendError(res, error);
      }
      return;
    }

    sendJson(res, 404, { error: 'Not found.' });
  }

  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      context.logger?.warn?.('miniapp.opsdesk.request_failed');
      if (!res.headersSent) sendJson(res, 500, { error: 'Something went wrong on the server.' });
      else {
        try {
          res.end();
        } catch {
          /* already closed */
        }
      }
    });
  });

  await listen(server, context.listen.host, context.listen.port);
  context.logger?.info?.('miniapp.opsdesk.listening');

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal?.removeEventListener?.('abort', onAbort);
    for (const client of sseClients) {
      try {
        client.end();
      } catch {
        /* already closed */
      }
    }
    sseClients.clear();
    await new Promise((resolve) => {
      if (!server.listening) {
        resolve();
        return;
      }
      server.close(() => resolve());
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    });
  };
  const onAbort = () => {
    void dispose().catch(() => undefined);
  };
  context.signal?.addEventListener?.('abort', onAbort, { once: true });
  if (context.signal?.aborted) await dispose();

  return { dispose };
}
