// @ts-check

import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, extname } from 'node:path';

const CLIENT_DIR = 'miniapp/client';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

/**
 * @param {import('./miniapp-api.js').MiniAppContext} context
 * @returns {Promise<import('./miniapp-api.js').MiniAppLifecycle>}
 */
export async function start(context) {
  const clientDir = join(context.pluginRoot, CLIENT_DIR);
  const dataDir = context.dataDir;
  const progressFile = join(dataDir, 'progress.json');
  await mkdir(dataDir, { recursive: true });

  /** @type {Record<string, boolean>} */
  let progress = {};
  try {
    progress = JSON.parse(await readFile(progressFile, 'utf8'));
  } catch {
    progress = {};
  }

  let writeChain = Promise.resolve();
  const persist = () => {
    writeChain = writeChain
      .then(async () => {
        const tmp = progressFile + '.tmp';
        await writeFile(tmp, JSON.stringify(progress), 'utf8');
        await rename(tmp, progressFile);
      })
      .catch(() => {});
    return writeChain;
  };

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    const path = url.pathname;

    const send = (status, type, body) => {
      response.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
      response.end(body);
    };

    if (request.method === 'GET' && (path === '/dashboard' || path === '/')) {
      readFile(join(clientDir, 'index.html'))
        .then((buf) => send(200, MIME['.html'], buf))
        .catch(() => send(500, MIME['.json'], JSON.stringify({ error: 'client_missing' })));
      return;
    }

    if (request.method === 'GET' && path === '/api/progress') {
      send(200, MIME['.json'], JSON.stringify(progress));
      return;
    }

    if (request.method === 'POST' && path === '/api/progress') {
      const chunks = [];
      request.on('data', (c) => chunks.push(c));
      request.on('end', () => {
        try {
          const raw = Buffer.concat(chunks).toString('utf8');
          const parsed = raw ? JSON.parse(raw) : {};
          if (parsed && typeof parsed.key === 'string') {
            progress[parsed.key] = Boolean(parsed.done);
            void persist();
          }
          send(200, MIME['.json'], JSON.stringify({ ok: true }));
        } catch {
          send(400, MIME['.json'], JSON.stringify({ error: 'bad_request' }));
        }
      });
      return;
    }

    if (request.method === 'GET') {
      const rel = path.replace(/^\/+/, '');
      if (rel && !rel.includes('..') && !rel.includes('\\')) {
        const file = join(clientDir, rel);
        const ext = extname(file).toLowerCase();
        if (MIME[ext]) {
          readFile(file)
            .then((buf) => send(200, MIME[ext], buf))
            .catch(() => send(404, MIME['.json'], JSON.stringify({ error: 'not_found' })));
          return;
        }
      }
    }

    send(404, MIME['.json'], JSON.stringify({ error: 'not_found' }));
  });

  await listen(server, context.listen.host, context.listen.port);
  context.logger.info('miniapp.runtime.listening');

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    await writeChain.catch(() => {});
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
