// @ts-check

import { readFile, writeFile, rename, mkdir, unlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';

import { buildDataset, DatasetFormatError } from './dataset.mjs';
import { WorkbookError } from './xlsx.mjs';

/** @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext */
/** @typedef {import('./miniapp-api.js').MiniAppLifecycle} MiniAppLifecycle */

const CLIENT_DIR = 'miniapp/client';
const SOURCE_WORKBOOK = 'miniapp/node/data/estadistica.xlsx';
const IMPORTED_WORKBOOK = 'imported-source.xlsx';
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

/**
 * @param {MiniAppContext} context
 * @returns {Promise<MiniAppLifecycle>}
 */
export async function start(context) {
  const sourcePath = join(context.pluginRoot, SOURCE_WORKBOOK);
  const importedPath = join(context.dataDir, IMPORTED_WORKBOOK);

  /** @type {object | null} */
  let dataset = null;
  /** @type {string} */
  let sourceLabel = 'Estadística.xlsx';
  /** @type {Buffer | null} */
  let sourceBuffer = null;
  /** @type {Promise<object> | null} */
  let pending = null;

  /** Load the dataset once; a persisted import wins over the bundled workbook. */
  const loadDataset = () => {
    if (dataset) return Promise.resolve(dataset);
    if (!pending) {
      pending = (async () => {
        let buffer = null;
        try {
          buffer = await readFile(importedPath);
          sourceLabel = 'archivo importado';
        } catch {
          buffer = await readFile(sourcePath);
          sourceLabel = 'Estadística.xlsx';
        }
        sourceBuffer = buffer;
        const built = buildDataset(buffer);
        dataset = { ...built, meta: { ...built.meta, sourceLabel } };
        return dataset;
      })().catch((error) => {
        pending = null;
        throw error;
      });
    }
    return pending;
  };

  const server = createServer((request, response) => {
    handle(request, response).catch((error) => {
      context.logger.error('miniapp.request.failed', { message: String(error?.message ?? error) });
      if (!response.headersSent) {
        response.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
      }
      response.end(JSON.stringify({ error: 'server_error', message: 'No se pudo completar la solicitud.' }));
    });
  });

  /**
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   */
  async function handle(request, response) {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    const method = request.method ?? 'GET';

    if (method === 'GET' && url.pathname === '/api/dataset') {
      const built = await loadDataset();
      const body = JSON.stringify(built);
      response.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
      response.end(body);
      return;
    }

    if (method === 'POST' && url.pathname === '/api/import') {
      const buffer = await readBody(request);
      let built;
      try {
        built = buildDataset(buffer);
      } catch (error) {
        const status = error instanceof DatasetFormatError || error instanceof WorkbookError ? 400 : 500;
        response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
        response.end(
          JSON.stringify({
            error: status === 400 ? 'invalid_workbook' : 'server_error',
            message:
              status === 400
                ? String(error?.message ?? 'El archivo no pudo procesarse.')
                : 'No se pudo procesar el archivo.',
            details: error instanceof DatasetFormatError ? error.details : [],
          }),
        );
        return;
      }
      await mkdir(context.dataDir, { recursive: true });
      await writeFileAtomically(importedPath, buffer);
      sourceBuffer = buffer;
      dataset = { ...built, meta: { ...built.meta, sourceLabel: 'archivo importado' } };
      sourceLabel = 'archivo importado';
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify(dataset));
      return;
    }

    if (method === 'GET' && url.pathname === '/api/template') {
      // The workbook in use, so it can be edited in a spreadsheet and imported back.
      const current = dataset ?? (await loadDataset());
      const buffer = sourceBuffer ?? (await readFile(sourcePath));
      const period = String(current?.meta?.evaluationPeriod ?? 'periodo')
        .replace(/[^\p{L}\p{N}._-]+/gu, '-')
        .replace(/^-|-$/g, '');
      const fileName = `plantilla-evaluacion-${period || 'periodo'}.xlsx`;
      response.writeHead(200, {
        'content-type':
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'content-disposition': `attachment; filename="${fileName}"`,
        'content-length': String(buffer.length),
        'cache-control': 'no-store',
      });
      response.end(buffer);
      return;
    }

    if (method === 'POST' && url.pathname === '/api/reset') {
      try {
        await unlink(importedPath);
      } catch {
        // Nothing persisted yet: the bundled workbook is already in use.
      }
      dataset = null;
      pending = null;
      const built = await loadDataset();
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify(built));
      return;
    }

    if (method === 'GET' && (url.pathname === '/dashboard' || url.pathname === '/')) {
      const html = await readFile(join(context.pluginRoot, CLIENT_DIR, 'index.html'));
      response.writeHead(200, { 'content-type': CONTENT_TYPES['.html'] });
      response.end(html);
      return;
    }

    if (method === 'GET' && url.pathname.startsWith('/assets/')) {
      const name = url.pathname.slice('/assets/'.length);
      if (!/^[a-z0-9._-]+$/i.test(name)) {
        response.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify({ error: 'not_found' }));
        return;
      }
      const extension = name.slice(name.lastIndexOf('.')).toLowerCase();
      const contentType = CONTENT_TYPES[extension];
      if (!contentType) {
        response.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify({ error: 'not_found' }));
        return;
      }
      const asset = await readFile(join(context.pluginRoot, CLIENT_DIR, name));
      response.writeHead(200, { 'content-type': contentType, 'cache-control': 'no-store' });
      response.end(asset);
      return;
    }

    response.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify({ error: 'not_found' }));
  }

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolve(undefined);
    });
  });
  context.logger.info('miniapp.runtime.listening');

  let disposal;
  const dispose = () => {
    if (disposal) return disposal;
    context.signal.removeEventListener('abort', onAbort);
    disposal = new Promise((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve(undefined));
    });
    return disposal;
  };
  const onAbort = () => {
    void dispose();
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}

/**
 * @param {import('node:http').IncomingMessage} request
 * @returns {Promise<Buffer>}
 */
function readBody(request) {
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_UPLOAD_BYTES) {
        reject(new Error('El archivo excede el tamaño máximo permitido (25 MB).'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks)));
    request.on('error', (error) => reject(error));
  });
}

/**
 * Write a file atomically: a temporary file in the same directory, then a rename.
 * @param {string} target
 * @param {Buffer} content
 */
async function writeFileAtomically(target, content) {
  const temporary = `${target}.tmp`;
  await writeFile(temporary, content);
  await rename(temporary, target);
}
