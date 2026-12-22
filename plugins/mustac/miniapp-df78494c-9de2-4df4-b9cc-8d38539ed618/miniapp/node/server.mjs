import { createServer } from 'node:http';
import { mkdir, readFile, rmdir, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { Store } from './lib/store.mjs';
import * as wow from './lib/wow.mjs';
import { diffFolders, restoreBackup } from './lib/changes.mjs';
import { tgaToPng } from './lib/image.mjs';
import { AgentRunner, buildPrompt, publicRecord } from './lib/agent.mjs';

const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

const FOLDER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 _.()&+'-]{0,79}$/;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(body);
}

async function readBody(request, limit) {
  const cap = limit || 24 * 1024 * 1024;
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > cap) {
      const error = new Error('payload_too_large');
      error.code = 'payload_too_large';
      throw error;
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (error) {
    const failure = new Error('invalid_json');
    failure.code = 'invalid_json';
    throw failure;
  }
}

function randomId() {
  return 'req_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

function decodeImageDataUrl(dataUrl) {
  const match = String(dataUrl || '').match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!match) return null;
  const mime = match[1].toLowerCase();
  const ext = mime === 'image/jpeg' ? '.jpg' : mime === 'image/png' ? '.png' : mime === 'image/webp' ? '.webp' : mime === 'image/gif' ? '.gif' : null;
  if (!ext) return null;
  const buffer = Buffer.from(match[2], 'base64');
  if (!buffer.length || buffer.length > MAX_IMAGE_BYTES) return null;
  return { buffer: buffer, ext: ext };
}

export async function start(context) {
  const dataDir = context.dataDir;
  const paths = {
    dataDir: dataDir,
    backupsDir: join(dataDir, 'backups'),
    requestsDir: join(dataDir, 'requests'),
  };
  await mkdir(paths.backupsDir, { recursive: true });
  await mkdir(paths.requestsDir, { recursive: true });

  const store = new Store(join(dataDir, 'store.json'));
  await store.load();
  const runner = new AgentRunner(context, store, paths);

  const iconCache = new Map();
  const world = {
    root: '',
    flavors: [],
    activeFlavor: '',
    addons: [],
    hidden: 0,
    clientInterface: 0,
    scannedAt: 0,
    error: '',
  };

  async function scanWorld() {
    try {
      if (!world.root) {
        world.root = store.state.settings.wowRoot || (await wow.detectWowRoot());
      }
      world.flavors = wow.scanFlavors(world.root);
      const wanted = store.state.settings.flavor;
      const match = world.flavors.find(function (item) { return item.id === wanted; });
      world.activeFlavor = match ? match.id : (world.flavors.length ? world.flavors[0].id : '');
      const flavor = world.flavors.find(function (item) { return item.id === world.activeFlavor; });
      const scan = flavor ? wow.scanAddons(flavor.addonsDir) : { addons: [], hidden: 0 };
      world.addons = scan.addons;
      world.hidden = scan.hidden;
      world.clientInterface = wow.clientInterfaceOf(scan.addons);
      world.scannedAt = Date.now();
      world.error = '';
      store.state.settings.wowRoot = world.root;
      store.state.settings.flavor = world.activeFlavor;
      await store.save();
    } catch (error) {
      world.error = String(error && error.message ? error.message : error);
    }
  }

  function activeFlavor() {
    return world.flavors.find(function (item) { return item.id === world.activeFlavor; }) || null;
  }

  function findAddon(folder) {
    return world.addons.find(function (item) { return item.folder === folder; }) || null;
  }

  function safeAddonPath(folder) {
    const flavor = activeFlavor();
    if (!flavor) return '';
    const addon = findAddon(folder);
    if (!addon) return '';
    return addon.path;
  }

  function publicWorld() {
    const flavor = activeFlavor();
    return {
      root: world.root,
      flavors: world.flavors,
      flavor: world.activeFlavor,
      flavorLabel: flavor ? flavor.label : '',
      addonsDir: flavor ? flavor.addonsDir : '',
      clientInterface: world.clientInterface,
      hidden: world.hidden,
      scannedAt: world.scannedAt,
      error: world.error,
      agentAvailable: Boolean(context.capabilities && context.capabilities.has('agent.run')),
      addons: world.addons.map(function (addon) {
        const requestCount = store.state.requests.filter(function (item) {
          return item.addonKey === addon.folder;
        }).length;
        return {
          folder: addon.folder,
          title: addon.title,
          version: addon.version,
          author: addon.author,
          notes: addon.notes,
          interface: addon.interface,
          savedVariables: addon.savedVariables,
          tocFile: addon.tocFile,
          icon: Boolean(addon.iconFile),
          requestCount: requestCount,
        };
      }),
    };
  }

  await scanWorld();

  const server = createServer(async (request, response) => {
    const url = new URL(request.url || '/', 'http://miniapp.local');
    const pathname = url.pathname;

    try {
      if (request.method === 'GET' && (pathname === '/dashboard' || pathname === '/')) {
        const html = await readFile(join(context.pluginRoot, 'miniapp/client/index.html'));
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        response.end(html);
        return;
      }

      if (request.method === 'GET' && (pathname === '/app.js' || pathname === '/styles.css')) {
        const file = await readFile(join(context.pluginRoot, 'miniapp/client' + pathname));
        response.writeHead(200, {
          'content-type': STATIC_TYPES[extname(pathname)] || 'application/octet-stream',
          'cache-control': 'no-store',
        });
        response.end(file);
        return;
      }

      if (pathname === '/api/state' && request.method === 'GET') {
        sendJson(response, 200, publicWorld());
        return;
      }

      if (pathname === '/api/settings' && request.method === 'POST') {
        const body = await readBody(request, 1024 * 1024);
        if (typeof body.wowRoot === 'string' && body.wowRoot.trim()) {
          world.root = body.wowRoot.trim();
          store.state.settings.wowRoot = world.root;
        }
        if (typeof body.flavor === 'string' && body.flavor.trim()) {
          store.state.settings.flavor = body.flavor.trim();
        }
        await scanWorld();
        sendJson(response, 200, publicWorld());
        return;
      }

      if (pathname === '/api/rescan' && request.method === 'POST') {
        await scanWorld();
        sendJson(response, 200, publicWorld());
        return;
      }

      const iconMatch = pathname.match(/^\/api\/icon\/([^/]+)$/);
      if (iconMatch && request.method === 'GET') {
        const folder = decodeURIComponent(iconMatch[1]);
        const addon = findAddon(folder);
        if (!addon || !addon.iconFile) {
          sendJson(response, 404, { error: 'icon_not_found' });
          return;
        }
        const cached = iconCache.get(folder);
        if (cached) {
          response.writeHead(200, { 'content-type': cached.type, 'cache-control': 'no-store' });
          response.end(cached.buffer);
          return;
        }
        try {
          const raw = await readFile(join(addon.path, addon.iconFile));
          const extension = addon.iconFile.slice(addon.iconFile.lastIndexOf('.')).toLowerCase();
          let buffer = null;
          let type = 'application/octet-stream';
          if (extension === '.tga') {
            buffer = tgaToPng(raw);
            type = 'image/png';
          } else if (extension === '.png') {
            buffer = raw;
            type = 'image/png';
          } else if (extension === '.jpg' || extension === '.jpeg') {
            buffer = raw;
            type = 'image/jpeg';
          } else if (extension === '.gif') {
            buffer = raw;
            type = 'image/gif';
          }
          if (!buffer) {
            sendJson(response, 404, { error: 'icon_not_supported' });
            return;
          }
          iconCache.set(folder, { buffer: buffer, type: type });
          response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
          response.end(buffer);
        } catch (error) {
          sendJson(response, 404, { error: 'icon_not_found' });
        }
        return;
      }

      const addonMatch = pathname.match(/^\/api\/addons\/([^/]+)$/);
      if (addonMatch && request.method === 'GET') {
        const folder = decodeURIComponent(addonMatch[1]);
        const addon = findAddon(folder);
        if (!addon) {
          sendJson(response, 404, { error: 'addon_not_found' });
          return;
        }
        const files = wow.walkFiles(addon.path, addon.path, [], 20000);
        const tocText = addon.tocFile ? await readFile(join(addon.path, addon.tocFile), 'utf8') : '';
        const requests = store.state.requests
          .filter(function (item) { return item.addonKey === addon.folder; })
          .slice(-40)
          .reverse()
          .map(publicRecord);
        sendJson(response, 200, {
          addon: {
            folder: addon.folder,
            title: addon.title,
            version: addon.version,
            author: addon.author,
            notes: addon.notes,
            interface: addon.interface,
            savedVariables: addon.savedVariables,
            tocFile: addon.tocFile,
            path: addon.path,
            tocFiles: addon.tocFiles,
          },
          files: files,
          toc: tocText,
          requests: requests,
        });
        return;
      }

      if (pathname === '/api/requests' && request.method === 'POST') {
        const body = await readBody(request);
        const mode = body.mode === 'create' ? 'create' : 'modify';
        const folder = String(body.folder || '').trim();
        if (!FOLDER_PATTERN.test(folder)) {
          sendJson(response, 400, { error: 'invalid_folder' });
          return;
        }
        const flavor = activeFlavor();
        if (!flavor) {
          sendJson(response, 400, { error: 'no_wow_installation' });
          return;
        }
        let addonPath = '';
        let addon = null;
        if (mode === 'modify') {
          addon = findAddon(folder);
          if (!addon) {
            sendJson(response, 404, { error: 'addon_not_found' });
            return;
          }
          addonPath = addon.path;
        } else {
          addonPath = join(flavor.addonsDir, folder);
        }
        const scope = [];
        if (Array.isArray(body.scope)) {
          for (const entry of body.scope) {
            const name = String(entry || '').trim();
            if (!name || name === folder) continue;
            if (!FOLDER_PATTERN.test(name)) continue;
            const scoped = findAddon(name);
            if (!scoped) continue;
            scope.push(scoped.folder);
          }
        }
        const scopePaths = [addonPath].concat(scope.map(function (name) {
          const scoped = findAddon(name);
          return scoped ? scoped.path : name;
        }));
        const id = randomId();
        const note = String(body.note || '').slice(0, 20000);
        const title = String(body.title || '').slice(0, 200) || (mode === 'create' ? 'New addon ' + folder : folder);
        const images = [];
        const requestDir = join(paths.requestsDir, id);
        await mkdir(requestDir, { recursive: true });
        const incoming = Array.isArray(body.images) ? body.images.slice(0, 8) : [];
        for (let index = 0; index < incoming.length; index += 1) {
          const decoded = decodeImageDataUrl(incoming[index] && incoming[index].dataUrl);
          if (!decoded) continue;
          const fileName = 'shot-' + (index + 1) + decoded.ext;
          await writeFile(join(requestDir, fileName), decoded.buffer);
          images.push(join(requestDir, fileName));
        }
        await writeFile(join(requestDir, 'request.txt'), title + '\n\n' + note, 'utf8');
        const prompt = buildPrompt({
          mode: mode,
          folder: folder,
          title: title,
          addon: addon || { title: title, version: '', author: '' },
          addonPath: addonPath,
          flavorLabel: flavor.label,
          clientInterface: world.clientInterface || 16001,
          scopePaths: scopePaths,
          note: note,
          images: images,
        });
        const record = {
          id: id,
          addonKey: folder,
          folder: folder,
          title: title,
          mode: mode,
          note: note,
          prompt: prompt,
          addonPath: addonPath,
          status: 'queued',
          error: '',
          resultText: '',
          createdAt: Date.now(),
          startedAt: 0,
          finishedAt: 0,
          sessionId: store.state.sessions[folder] || '',
          images: images,
          scope: scope,
          changes: [],
          changedCount: 0,
          backupDir: mode === 'create' ? '' : '',
          backupManifest: [],
        };
        store.state.requests.push(record);
        if (store.state.requests.length > 120) store.state.requests.shift();
        await store.save();
        await runner.start(record);
        sendJson(response, 201, { id: id, record: publicRecord(record) });
        return;
      }

      const requestMatch = pathname.match(/^\/api\/requests\/([^/]+)$/);
      if (requestMatch && request.method === 'GET') {
        const id = decodeURIComponent(requestMatch[1]);
        const record = runner.record(id);
        if (!record) {
          sendJson(response, 404, { error: 'request_not_found' });
          return;
        }
        const job = runner.job(id);
        sendJson(response, 200, {
          record: publicRecord(record),
          events: job ? job.events : [],
        });
        return;
      }

      const eventsMatch = pathname.match(/^\/api\/requests\/([^/]+)\/events$/);
      if (eventsMatch && request.method === 'GET') {
        const id = decodeURIComponent(eventsMatch[1]);
        const record = runner.record(id);
        if (!record) {
          sendJson(response, 404, { error: 'request_not_found' });
          return;
        }
        response.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-store',
          connection: 'keep-alive',
        });
        const job = runner.job(id);
        if (!job) {
          response.write('data: ' + JSON.stringify({ type: 'snapshot', record: publicRecord(record), events: [] }) + '\n\n');
          response.end();
          return;
        }
        runner.subscribe(job, response);
        request.on('close', function () {
          runner.unsubscribe(job, response);
        });
        return;
      }

      const permissionMatch = pathname.match(/^\/api\/requests\/([^/]+)\/permission$/);
      if (permissionMatch && request.method === 'POST') {
        const id = decodeURIComponent(permissionMatch[1]);
        const job = runner.job(id);
        if (!job) {
          sendJson(response, 404, { error: 'request_not_found' });
          return;
        }
        const body = await readBody(request, 1024 * 1024);
        try {
          await runner.reply(job, {
            requestId: String(body.requestId || ''),
            decision: body.decision === 'deny' ? 'deny' : 'allowOnce',
            sessionId: body.sessionId || '',
          });
          sendJson(response, 200, { ok: true });
        } catch (error) {
          sendJson(response, 400, { error: 'reply_failed', message: String(error && error.message ? error.message : error) });
        }
        return;
      }

      const answerMatch = pathname.match(/^\/api\/requests\/([^/]+)\/answer$/);
      if (answerMatch && request.method === 'POST') {
        const id = decodeURIComponent(answerMatch[1]);
        const job = runner.job(id);
        if (!job) {
          sendJson(response, 404, { error: 'request_not_found' });
          return;
        }
        const body = await readBody(request, 1024 * 1024);
        const answers = Array.isArray(body.answers) ? body.answers : [];
        await runner.answer(job, String(body.requestId || ''), answers);
        sendJson(response, 200, { ok: true });
        return;
      }

      const cancelMatch = pathname.match(/^\/api\/requests\/([^/]+)\/cancel$/);
      if (cancelMatch && request.method === 'POST') {
        const id = decodeURIComponent(cancelMatch[1]);
        const job = runner.job(id);
        if (!job) {
          sendJson(response, 404, { error: 'request_not_found' });
          return;
        }
        runner.cancel(job);
        sendJson(response, 200, { ok: true });
        return;
      }

      const restoreMatch = pathname.match(/^\/api\/requests\/([^/]+)\/restore$/);
      if (restoreMatch && request.method === 'POST') {
        const id = decodeURIComponent(restoreMatch[1]);
        const record = runner.record(id);
        if (!record) {
          sendJson(response, 404, { error: 'request_not_found' });
          return;
        }
        if (record.mode !== 'create' && (!record.backupDir || !record.backupManifest)) {
          sendJson(response, 400, { error: 'no_backup' });
          return;
        }
        const manifest = record.backupManifest || [];
        const backupDir = record.backupDir || '';
        try {
          const result = await restoreBackup(backupDir, record.addonPath, manifest);
          let removedFolder = false;
          if (record.mode === 'create') {
            try {
              await rmdir(record.addonPath);
              removedFolder = true;
            } catch (error) {
              removedFolder = false;
            }
          }
          record.restoredAt = Date.now();
          record.changes = await diffFolders(backupDir, record.addonPath, manifest);
          record.changedCount = record.changes.length;
          await store.save();
          sendJson(response, 200, { ok: true, restored: result.restored.length, removed: result.removed.length, removedFolder: removedFolder, record: publicRecord(record) });
        } catch (error) {
          sendJson(response, 500, { error: 'restore_failed', message: String(error && error.message ? error.message : error) });
        }
        return;
      }

      sendJson(response, 404, { error: 'not_found' });
    } catch (error) {
      const code = error && error.code === 'payload_too_large' ? 413 : error && error.code === 'invalid_json' ? 400 : 500;
      sendJson(response, code, { error: String((error && error.message) || 'server_error') });
    }
  });

  await new Promise(function (resolve, reject) {
    const onError = function (error) { reject(error); };
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, function () {
      server.off('error', onError);
      resolve();
    });
  });
  context.logger.info('miniapp.runtime.listening');

  let disposed = false;
  const dispose = async function () {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    runner.dispose();
    await new Promise(function (resolve) {
      server.close(function () { resolve(); });
      server.closeAllConnections && server.closeAllConnections();
    });
  };
  const onAbort = function () {
    void dispose();
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose: dispose };
}
