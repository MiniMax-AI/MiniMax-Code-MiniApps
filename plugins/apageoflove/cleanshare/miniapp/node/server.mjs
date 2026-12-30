import { createServer } from 'node:http';
import { join } from 'node:path';
import { readFile, readdir } from 'node:fs/promises';
import { historyHandler } from './history.mjs';

const common = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self' blob:; base-uri 'none'; form-action 'none'; object-src 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

async function assetMap(root) {
  const dir = join(root, 'miniapp/client');
  const index = { path: join(dir, 'index.html'), mime: 'text/html; charset=utf-8' };
  const routes = new Map([
    ['/clean', index], ['/clean/', index],
    ['/assets/mark.svg', { path: join(dir, 'mark.svg'), mime: 'image/svg+xml' }],
  ]);
  for (const file of await readdir(dir, { withFileTypes: true })) {
    if (!file.isFile() || !/^[a-z0-9_-]+\.(js|css)$/.test(file.name)) continue;
    const mime = file.name.endsWith('.css') ? 'text/css' : 'text/javascript';
    routes.set(`/assets/${file.name}`, { path: join(dir, file.name), mime: `${mime}; charset=utf-8` });
  }
  for (const [name, mime] of [
    ['tesseract-core-lstm.js', 'text/javascript'],
    ['tesseract-core-lstm.wasm', 'application/wasm'],
    ['eng.traineddata', 'application/octet-stream'],
    ['chi_sim.traineddata', 'application/octet-stream'],
  ]) {
    routes.set('/assets/vendor/' + name, { path: join(dir, 'vendor', name), mime });
  }
  return routes;
}

export async function start(context) {
  const routes = await assetMap(context.pluginRoot);
  const history = historyHandler(context, common);
  const server = createServer(async (req, res) => {
    if (req.url.startsWith('/history')) return history.request(req, res);
    const asset = req.method === 'GET' && routes.get(req.url);
    if (!asset) {
      res.writeHead(404, common).end();
      return;
    }
    try {
      const body = await readFile(asset.path);
      res.writeHead(200, { ...common, 'Content-Type': asset.mime }).end(body);
    } catch {
      if (!res.destroyed) res.writeHead(404, common).end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', reject);
      resolve();
    });
  });
  let closing;
  function dispose() {
    context.signal.removeEventListener('abort', dispose);
    return closing ??= new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    }).then(() => history.done());
  }
  context.signal.addEventListener('abort', dispose, { once: true });
  if (context.signal.aborted) await dispose();
  return { dispose };
}
