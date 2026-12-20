import { readFile, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, isAbsolute, relative, resolve } from 'node:path';

const mime = {
  '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.json': 'application/json', '.css': 'text/css', '.html': 'text/html',
  '.png': 'image/png', '.md': 'text/markdown',
};

export async function start(context) {
  const clientRoot = await realpath(resolve(context.pluginRoot, 'miniapp/client'));
  const insideRoot = (filename) => {
    const child = relative(clientRoot, filename);
    return child !== '..' && !child.startsWith('../') && !child.startsWith('..\\') && !isAbsolute(child);
  };
  const notFound = (response) => {
    response.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify({ error: 'not_found' }));
  };
  const server = createServer(async (request, response) => {
    try {
      // Check the raw target before URL normalization removes traversal segments.
      const target = (request.url ?? '/').split(/[?#]/, 1)[0];
      const pathname = decodeURIComponent(target);
      if (request.method !== 'GET' || !pathname.startsWith('/') || pathname.startsWith('//') ||
          pathname.includes('\\') || pathname.includes(':') || pathname.includes('\0') ||
          pathname.split('/').includes('..') || /^\/__mavis(?:\/|$)/.test(pathname)) {
        notFound(response);
        return;
      }
      const child = pathname === '/dashboard' ? 'index.html' : pathname.slice(1);
      if (isAbsolute(child)) return notFound(response);
      const candidate = resolve(clientRoot, child);
      if (!insideRoot(candidate)) return notFound(response);
      // Symlinks inside client must not expose files outside it.
      const filename = await realpath(candidate);
      if (!insideRoot(filename)) return notFound(response);
      const body = await readFile(filename);
      response.writeHead(200, {
        'content-type': `${mime[extname(filename).toLowerCase()] ?? 'application/octet-stream'}; charset=utf-8`,
      });
      response.end(body);
    } catch (error) {
      if (error.code === 'ENOENT' || error instanceof URIError) {
        if (!response.headersSent) notFound(response);
        else response.destroy();
        return;
      }
      context.logger.error('Static file request failed', {
        code: error.code ?? 'UNKNOWN', path: request.url,
      });
      if (!response.headersSent) {
        response.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify({ error: 'internal_error' }));
      } else response.destroy();
    }
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolve();
    });
  });

  let disposal;
  const dispose = () => {
    if (disposal) return disposal;
    context.signal.removeEventListener('abort', onAbort);
    disposal = new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
      server.closeAllConnections();
    });
    return disposal;
  };
  const onAbort = () => {
    void dispose().catch(() => undefined);
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}
