// @ts-check
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';

/**
 * @param {any} context
 * @returns {Promise<{ dispose: () => Promise<void> }>}
 */
export async function start(context) {
  const clientDir = resolve(context.pluginRoot, 'miniapp/client');
  const dataDir = context.dataDir;
  const statePath = join(dataDir, 'state.json');
  await mkdir(dataDir, { recursive: true });

  const types = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png'
  };

  const sendJson = (response, status, body) => {
    const payload = JSON.stringify(body);
    response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(payload) });
    response.end(payload);
  };

  const readBody = (request) => new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > 512 * 1024) {
        rejectBody(new Error('payload_too_large'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
    request.on('error', rejectBody);
  });

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    const pathname = decodeURIComponent(url.pathname);

    if (pathname === '/api/state' && request.method === 'GET') {
      try {
        const raw = await readFile(statePath, 'utf8');
        sendJson(response, 200, JSON.parse(raw));
      } catch {
        sendJson(response, 200, {});
      }
      return;
    }

    if (pathname === '/api/state' && request.method === 'POST') {
      try {
        const raw = await readBody(request);
        const parsed = JSON.parse(raw || '{}');
        const safe = {
          variant: typeof parsed.variant === 'string' ? parsed.variant : 'test',
          week: Number.isFinite(parsed.week) ? parsed.week : 1,
          day: Number.isFinite(parsed.day) ? parsed.day : 1,
          age: Number.isFinite(parsed.age) ? parsed.age : 22,
          inputs: parsed.inputs && typeof parsed.inputs === 'object' ? parsed.inputs : {}
        };
        const tmp = statePath + '.tmp';
        await writeFile(tmp, JSON.stringify(safe), 'utf8');
        await rename(tmp, statePath);
        sendJson(response, 200, { ok: true });
      } catch {
        sendJson(response, 400, { error: 'invalid_state' });
      }
      return;
    }

    if (request.method === 'GET' || request.method === 'HEAD') {
      const rel = pathname === '/' || pathname === '/dashboard' ? '/index.html' : pathname;
      const filePath = resolve(join(clientDir, rel));
      if (filePath.startsWith(clientDir)) {
        try {
          const body = await readFile(filePath);
          const dot = filePath.lastIndexOf('.');
          const type = dot > -1 ? (types[filePath.slice(dot)] || 'application/octet-stream') : 'application/octet-stream';
          response.writeHead(200, { 'content-type': type, 'content-length': body.length, 'cache-control': 'no-store' });
          response.end(request.method === 'HEAD' ? undefined : body);
          return;
        } catch {
          response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
          response.end('not_found');
          return;
        }
      }
    }

    response.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify({ error: 'not_found' }));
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
  return new Promise((resolveListen, rejectListen) => {
    const onError = (error) => rejectListen(error);
    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      resolveListen();
    });
  });
}

function close(server) {
  return new Promise((resolveClose, rejectClose) => {
    server.close((error) => (error ? rejectClose(error) : resolveClose()));
  });
}
