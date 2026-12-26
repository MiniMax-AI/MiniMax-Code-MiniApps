// Punto de entrada Node de la Mini App «Libros DesignCraft».
// Sirve la página en /books y las rutas de negocio en /api; el CLI se invoca desde books.mjs.

import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { createBookService, DomainError, EXPORT_PRESETS } from './books.mjs';
import { CliError, createCliRunner, resolveCliPath } from './cli.mjs';

const PAGE_ROUTE = '/books';
const MAX_BODY_BYTES = 64 * 1024;
const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'content-security-policy':
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'",
};

const CLI_ERROR_STATUS = {
  not_found: 503,
  spawn_failed: 503,
  shutting_down: 503,
  timeout: 504,
  cancelled: 409,
  output_too_large: 502,
  cli_unparsed: 502,
  cli_failed: 422,
};

export async function start(context) {
  const clientEntry = await readFile(join(context.pluginRoot, 'miniapp/client/index.html'));
  const cli = createCliRunner({ logger: context.logger, signal: context.signal });
  const service = createBookService({ dataDir: context.dataDir, cli, logger: context.logger });
  await service.init();

  const server = createServer((request, response) => {
    handle(request, response).catch((error) => {
      context.logger.error('miniapp.request.failed', { code: error?.code ?? 'unknown' });
      if (!response.headersSent) {
        sendJson(response, 500, { error: { code: 'internal', message: 'Error interno del servicio.' } });
      } else {
        response.end();
      }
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
    cli.dispose();
    disposal = new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    return disposal;
  };
  const onAbort = () => {
    void dispose().catch(() => undefined);
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };

  async function handle(request, response) {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    const path = url.pathname;
    const method = request.method ?? 'GET';

    if (method === 'GET' && path === PAGE_ROUTE) {
      response.writeHead(200, PAGE_HEADERS);
      response.end(clientEntry);
      return;
    }
    if (method === 'GET' && path === '/') {
      response.writeHead(302, { location: PAGE_ROUTE, 'cache-control': 'no-store' });
      response.end();
      return;
    }
    if (!path.startsWith('/api/')) {
      sendJson(response, 404, { error: { code: 'not_found', message: 'Ruta no encontrada.' } });
      return;
    }

    try {
      if (method === 'GET' && path === '/api/state') {
        sendJson(response, 200, {
          books: service.listBooks(),
          jobs: service.listJobs(),
          cliAvailable: await cliAvailable(),
          ghostscriptAvailable: await service.ghostscriptAvailable(),
          presets: EXPORT_PRESETS.map(({ id, label, options }) => ({ id, label, options })),
          chapter: service.chapterOptions(),
        });
        return;
      }
      if (method === 'POST' && path === '/api/books') {
        const body = await readJsonBody(request);
        sendJson(response, 201, await service.addBook(body.path));
        return;
      }
      if (method === 'POST' && path === '/api/books/create') {
        const body = await readJsonBody(request);
        sendJson(response, 201, await service.createBook(body));
        return;
      }
      if (method === 'POST' && path === '/api/books/scan') {
        const body = await readJsonBody(request);
        sendJson(response, 200, await service.scanFolder(body.dir));
        return;
      }
      if (method === 'GET' && path === '/api/jobs') {
        sendJson(response, 200, { jobs: service.listJobs() });
        return;
      }

      let match = /^\/api\/books\/([a-f0-9]{16})$/.exec(path);
      if (match) {
        if (method === 'GET') {
          const result = await service.getBook(match[1]);
          sendJson(response, 200, { ...result, defaultOutputPath: service.defaultOutputPath(result.book.path) });
          return;
        }
        if (method === 'DELETE') {
          await service.removeBook(match[1]);
          sendJson(response, 200, { ok: true });
          return;
        }
      }

      match = /^\/api\/books\/([a-f0-9]{16})\/export$/.exec(path);
      if (match && method === 'POST') {
        const body = await readJsonBody(request);
        sendJson(response, 202, { job: await service.startExport(match[1], body) });
        return;
      }

      match = /^\/api\/books\/([a-f0-9]{16})\/documents$/.exec(path);
      if (match && method === 'POST') {
        const body = await readJsonBody(request);
        sendJson(response, 200, await service.addDocument(match[1], body));
        return;
      }

      match = /^\/api\/books\/([a-f0-9]{16})\/documents\/(remove|move|relink|scan)$/.exec(path);
      if (match && method === 'POST') {
        const body = await readJsonBody(request);
        const action = match[2];
        const result =
          action === 'remove'
            ? await service.removeDocument(match[1], body)
            : action === 'move'
              ? await service.moveDocument(match[1], body)
              : action === 'relink'
                ? await service.relinkDocument(match[1], body)
                : await service.scanDocuments(match[1], body.dir);
        sendJson(response, 200, result);
        return;
      }

      match = /^\/api\/books\/([a-f0-9]{16})\/documents\/(\d+)\/open$/.exec(path);
      if (match && method === 'POST') {
        sendJson(response, 200, await service.openDocument(match[1], Number(match[2])));
        return;
      }

      match = /^\/api\/books\/([a-f0-9]{16})\/chapters$/.exec(path);
      if (match && method === 'GET') {
        sendJson(response, 200, await service.chapterNumbering(match[1]));
        return;
      }

      match = /^\/api\/books\/([a-f0-9]{16})\/documents\/(\d+)\/numbering$/.exec(path);
      if (match) {
        const index = Number(match[2]);
        if (method === 'GET') {
          sendJson(response, 200, await service.chapterNumbering(match[1], index));
          return;
        }
        if (method === 'POST') {
          const body = await readJsonBody(request);
          sendJson(response, 200, await service.setChapterNumbering(match[1], { ...body, index }));
          return;
        }
      }

      match = /^\/api\/books\/([a-f0-9]{16})\/numbering$/.exec(path);
      if (match) {
        if (method === 'GET') {
          sendJson(response, 200, await service.numberingPreview(match[1]));
          return;
        }
        if (method === 'POST') {
          const body = await readJsonBody(request);
          sendJson(response, 200, await service.updateNumbering(match[1], body));
          return;
        }
      }

      match = /^\/api\/books\/([a-f0-9]{16})\/numbering\/discard$/.exec(path);
      if (match && method === 'POST') {
        const body = await readJsonBody(request);
        sendJson(response, 200, await service.discardPendingNumbering(match[1], body));
        return;
      }

      match = /^\/api\/jobs\/([a-f0-9]{16})\/cancel$/.exec(path);
      if (match && method === 'POST') {
        sendJson(response, 200, { job: service.cancelJob(match[1]) });
        return;
      }

      sendJson(response, 404, { error: { code: 'not_found', message: 'Ruta no encontrada.' } });
    } catch (error) {
      sendError(response, error);
    }
  }
}

async function cliAvailable() {
  try {
    return (await stat(resolveCliPath())).isFile();
  } catch {
    return false;
  }
}

function sendError(response, error) {
  if (error instanceof DomainError) {
    sendJson(response, error.status, { error: { code: error.code, message: error.message } });
    return;
  }
  if (error instanceof CliError) {
    sendJson(response, CLI_ERROR_STATUS[error.code] ?? 502, {
      error: { code: error.code, message: error.message },
    });
    return;
  }
  throw error;
}

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  response.end(body);
}

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let text = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => {
      size += Buffer.byteLength(chunk);
      if (size > MAX_BODY_BYTES) {
        reject(new DomainError('bad_request', 'La petición es demasiado grande.', 413));
        request.destroy();
        return;
      }
      text += chunk;
    });
    request.on('error', () => reject(new DomainError('bad_request', 'No se puede leer la petición.')));
    request.on('end', () => {
      if (!text.trim()) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new DomainError('bad_request', 'El cuerpo de la petición no es un objeto JSON.'));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new DomainError('bad_request', 'El cuerpo de la petición no es JSON válido.'));
      }
    });
  });
}
