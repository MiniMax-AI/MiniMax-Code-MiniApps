// @ts-check
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { analysisPicture } from './analysis-picture.mjs';
import { AnalysisStore, searchMethods } from './analysis-store.mjs';
import { createAnalysisToolHandler } from './analysis-tool.mjs';
import { Folders } from './folders.mjs';
import { handleMessage } from './mcp.mjs';
import { readPdfPages } from './pdf-documents.mjs';

const MB = 1024 * 1024;
const HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'self'; base-uri 'none'; form-action 'none'",
};
const refused = (message, code, status) => Object.assign(new Error(message), { code, status });

export async function start(context) {
  const client = join(context.pluginRoot, 'miniapp/client');
  const assets = new Map(await Promise.all([
    ['/dashboard', 'index.html', 'text/html; charset=utf-8'],
    ...['app.js', 'analysis.js'].map(file => ['/' + file, file, 'text/javascript; charset=utf-8']),
    ...['theme.css', 'analysis.css', 'narrow.css'].map(file => ['/' + file, file, 'text/css; charset=utf-8']),
    ['/fonts/Oxanium-Variable.ttf', 'fonts/Oxanium-Variable.ttf', 'font/ttf'],
  ].map(async ([route, file, type]) => /** @type {const} */ ([route, { body: await readFile(join(client, file)), type }]))));

  const listeners = new Set();
  const stopping = new AbortController();
  const store = new AnalysisStore({
    dataDir: context.dataDir,
    readPdf: (bytes, options) => readPdfPages(bytes, { ...options, signal: stopping.signal }),
    onChange: change => { for (const response of listeners) response.write(`data: ${JSON.stringify(change)}\n\n`); },
  });
  const folders = new Folders({ dataDir: context.dataDir });
  const agent = createAnalysisToolHandler({ store, signal: stopping.signal });

  async function mcp(request, response) {
    if (request.method !== 'POST') return send(response, 405, { error: { code: 'METHOD', message: 'Use POST.' } }, { allow: 'POST' });
    let body;
    try {
      body = await readJson(request, 8 * MB);
    } catch (error) {
      return send(response, error.status ?? 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: error.message } });
    }
    const batch = Array.isArray(body);
    if (batch && !body.length) return send(response, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } });
    const replies = [];
    for (const message of batch ? body : [body]) {
      const reply = await handleMessage(agent, message, context.logger);
      if (reply) replies.push(reply);
    }
    if (!replies.length) return response.writeHead(202).end();
    return send(response, 200, batch ? replies : replies[0]);
  }

  // The same routes as BLACKICE's own server, so its page works here with few changes.
  async function route(request, response) {
    const { pathname, searchParams } = new URL(request.url ?? '/', 'http://miniapp.local');
    const { method } = request;
    const read = method === 'GET', write = method === 'POST';
    const body = async (limit = 2 * MB) => { const value = await readJson(request, limit); return value && typeof value === 'object' ? value : {}; };
    const json = value => send(response, 200, value);
    // Another website open in the same browser may not change anything here or name files to read.
    if (!read && request.headers['sec-fetch-site'] === 'cross-site') throw refused('Requests from other sites are refused.', 'CROSS_SITE', 403);
    const asset = assets.get(pathname);
    if (asset && read) return response.writeHead(200, { ...HEADERS, 'content-type': asset.type }).end(asset.body);
    if (pathname === '/favicon.ico') return response.writeHead(204).end();
    if (pathname === '/mcp/analysis-workbench') return mcp(request, response);
    if (pathname === '/api/events' && read) {
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      response.write(': connected\n\n');
      listeners.add(response);
      response.on('close', () => listeners.delete(response));
      return;
    }
    if (pathname === '/api/analysis') {
      if (read) {
        const { assignments, ...folderOrganization } = await folders.view();
        return json({ workspaces: (await store.list()).map(item => ({ ...item, folderId: assignments[item.id] ?? null })), folderOrganization });
      }
      if (write) return json(await store.create((await body()).title));
    }
    if (pathname === '/api/analysis/folders' && write) {
      const input = await body(), ids = new Set((await store.list()).map(item => item.id));
      await folders.edit(input, id => ids.has(id));
      return json({ saved: true });
    }
    if (pathname === '/api/analysis/import' && write) return json(await store.import((await body(40 * MB)).json));

    const [saved, savedId, use] = /^\/api\/analysis-methods(?:\/([0-9a-f-]{36})(\/use)?)?$/.exec(pathname) ?? [];
    if (saved) {
      if (read && !savedId) return json({ methods: await store.library() });
      if (write && !savedId) return json(await store.saveMethod(await body()));
      if (write && use) return json(await store.useSavedMethod((await body()).workspace, savedId));
      if (method === 'DELETE' && savedId && !use) return json(await store.removeSavedMethod(savedId));
    }

    const [, id, part, source, page] = /^\/api\/analysis\/([0-9a-f-]{36})(?:\/(ops|undo|picture|sources(?:\/(\d+)\/(\d+))?|methods|export|checkpoints|restore|copy))?$/.exec(pathname) ?? [];
    if (id && read) {
      if (!part) return json(await store.get(id, { ids: true }));
      if (source) return json(await store.readSource(id, source, Number(page)));
      if (part === 'picture') return response.writeHead(200, { ...HEADERS, 'content-type': 'image/svg+xml; charset=utf-8' }).end(analysisPicture(await store.get(id)).svg);
      if (part === 'checkpoints') return json({ checkpoints: await store.checkpoints(id) });
      if (part === 'methods') return json(searchMethods(searchParams.get('q') || '', Infinity));
      if (part === 'export') {
        const file = await store.export(id, searchParams.get('format') === 'json' ? 'json' : 'markdown');
        return response.writeHead(200, { ...HEADERS, 'content-type': file.name.endsWith('.json') ? 'application/json; charset=utf-8' : 'text/markdown; charset=utf-8', 'content-disposition': `attachment; filename="${file.name}"` }).end(file.body);
      }
    }
    if (id && write) {
      if (part === 'ops') return json(await store.apply(id, await body()));
      if (part === 'undo') return json(await store.undo(id));
      if (part === 'checkpoints') return json(await store.checkpoint(id, (await body()).label));
      if (part === 'restore') return json(await store.restore(id, (await body()).checkpoint));
      if (part === 'copy') return json(await store.copy(id, { title: (await body()).title }));
      if (part === 'sources') {
        const value = await body(16 * MB);
        return json(await store.addSource(id, { name: value.name, content: value.text, ...(typeof value.pdfBase64 === 'string' ? { pdf: Buffer.from(value.pdfBase64, 'base64') } : {}) }));
      }
    }
    if (id && !part && method === 'DELETE') {
      const removed = await store.delete(id);
      await folders.forget(id).catch(() => {});
      return json(removed);
    }
    throw refused('No such page.', 'NOT_FOUND', 404);
  }

  const server = createServer((request, response) => {
    route(request, response).catch(error => {
      const known = typeof error?.code === 'string' && Number.isInteger(error.status);
      if (!known) context.logger.error('analysis.request.failed', { code: error?.code });
      if (response.headersSent) return response.destroy();
      send(response, known ? error.status : 500, { error: known ? { code: error.code, message: error.message } : { code: 'FAILED', message: 'The analysis could not be read or saved.' } });
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', reject);
      resolve(undefined);
    });
  });
  context.logger.info('miniapp.runtime.listening');

  let closing;
  const dispose = () => (closing ??= new Promise(resolve => {
    context.signal.removeEventListener('abort', dispose);
    stopping.abort();
    for (const response of listeners) response.end();
    server.close(() => resolve(undefined));
    server.closeIdleConnections();
    // Let a save in progress answer, then drop whatever is left inside the Host's two seconds.
    setTimeout(() => server.closeAllConnections(), 1000).unref();
  }));
  context.signal.addEventListener('abort', dispose, { once: true });
  if (context.signal.aborted) await dispose();
  return { dispose };
}

function send(response, status, body, headers = {}) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers }).end(JSON.stringify(body));
}

async function readJson(request, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw refused('The request is too large.', 'TOO_LARGE', 413);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw refused('The request is not valid JSON.', 'INVALID', 400);
  }
}
