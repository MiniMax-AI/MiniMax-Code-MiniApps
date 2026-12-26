import { createServer } from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';

import { createState } from './state.mjs';
import { handleRpc } from './mcp.mjs';
import { isInside, listDirectory, listWorkspaceMarkdown, resolveWorkspace } from './fs-browser.mjs';
import { assetMime, trustedRequest } from './guard.mjs';
import { json, serveStatic } from './static.mjs';
import { readWorkspaceRecent, writeWorkspaceRecent } from './storage.mjs';

const MAX_BODY = 8 * 1024 * 1024;
const DEFAULT_DOC_CANDIDATES = ['README.zh-CN.md', 'README.md', 'docs/README.zh-CN.md', 'docs/README.md'];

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
  const workspaces = new Map();
  let disposed = false;

  function getOrCreateEntry(key, root) {
    let entry = workspaces.get(key);
    if (entry) {
      if (root && !entry.workspaceDir) entry.workspaceDir = root;
      return entry;
    }
    entry = {
      key,
      workspaceDir: root ?? null,
      current: null,
      keepAlive: null,
      lastActiveAt: Date.now(),
      state: null,
    };
    const page = {
      isConnected: () => entry.current !== null,
      send: (event) => {
        if (!entry.current) return false;
        try {
          entry.current.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n');
          return true;
        } catch {
          return false;
        }
      },
    };
    entry.state = createState({
      dataDir: context.dataDir,
      logger: context.logger,
      page,
      workspaceKey: key,
    });
    workspaces.set(key, entry);
    return entry;
  }

  function mostRecentlyActive() {
    let best = null;
    for (const entry of workspaces.values()) {
      if (!best || entry.lastActiveAt > best.lastActiveAt) best = entry;
    }
    return best;
  }

  async function findEntryByWorkspace(rawWorkspace) {
    const text = typeof rawWorkspace === 'string' ? rawWorkspace.trim() : '';
    if (!text) return null;
    const { key } = await resolveWorkspace(text);
    return workspaces.get(key) ?? null;
  }

  function findEntryByDocId(docId) {
    if (!docId) return null;
    let best = null;
    for (const entry of workspaces.values()) {
      if (entry.state.doc?.docId !== docId) continue;
      if (!best) {
        best = entry;
        continue;
      }
      const connDiff = (entry.state.isConnected() ? 1 : 0) - (best.state.isConnected() ? 1 : 0);
      if (connDiff > 0 || (connDiff === 0 && entry.lastActiveAt > best.lastActiveAt)) best = entry;
    }
    return best;
  }

  const router = {
    entries: () => [...workspaces.values()],
    touch: (entry) => {
      if (entry) entry.lastActiveAt = Date.now();
    },
  };

  const server = createServer((request, response) => {
    void route(request, response).catch((error) => {
      json(response, 500, { error: 'INTERNAL', message: error instanceof Error ? error.message : String(error) });
    });
  });

  async function route(request, response) {
    const url = new URL(request.url ?? '/', 'http://editor.local');
    const guarded = url.pathname.startsWith('/api/') || url.pathname === '/mcp/editor';
    if (guarded && !trustedRequest(request)) return json(response, 403, { error: 'ORIGIN_NOT_ALLOWED' });
    if (request.method === 'GET' && url.pathname === '/api/events') return events(request, url, response);
    if (request.method === 'GET' && url.pathname === '/api/doc/current') return json(response, 200, await currentDoc(url));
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

  async function currentDoc(url) {
    const rawWorkspace = url.searchParams.get('workspaceDir') ?? '';
    const { key, root } = await resolveWorkspace(rawWorkspace);
    const entry = workspaces.get(key);
    if (entry?.state.doc) return entry.state.current();
    if (!root) return { status: 'NO_DOCUMENT' };

    const recent = await readWorkspaceRecent(context.dataDir);
    const saved = recent[key];
    if (saved && typeof saved.docPath === 'string' && /\.(md|markdown)$/i.test(saved.docPath)) {
      const realSaved = await fs.realpath(saved.docPath).catch(() => null);
      if (realSaved && isInside(root, realSaved)) {
        const stat = await fs.stat(realSaved).catch(() => null);
        if (stat?.isFile()) {
          return { status: 'RECENT', docPath: saved.docPath, workspaceDir: root };
        }
      }
    }

    for (const rel of DEFAULT_DOC_CANDIDATES) {
      const candidate = path.join(root, rel);
      const stat = await fs.stat(candidate).catch(() => null);
      if (!stat?.isFile()) continue;
      const realCand = await fs.realpath(candidate).catch(() => null);
      if (realCand && isInside(root, realCand)) {
        return { status: 'AUTO', docPath: candidate, workspaceDir: root };
      }
    }

    const listed = await listWorkspaceMarkdown(root, 2).catch(() => null);
    if (listed && listed.files.length === 1) {
      return { status: 'AUTO', docPath: listed.files[0].path, workspaceDir: root };
    }

    return { status: 'NO_DOCUMENT', workspaceDir: root };
  }

  async function api(request, response, pathname) {
    let body;
    try {
      body = await readJson(request);
    } catch (error) {
      return json(response, 400, { error: error instanceof Error ? error.message : 'BAD_BODY' });
    }
    if (pathname === '/api/doc/open') {
      const { key, root } = await resolveWorkspace(body.workspaceDir);
      const entry = getOrCreateEntry(key, root);
      const opened = await entry.state.openDoc({
        ...body,
        workspaceDir: root ?? body.workspaceDir,
      });
      if (opened.status === 'OPENED') {
        entry.lastActiveAt = Date.now();
        await entry.state.writeLive(true);
        if (root) {
          const realDoc = await fs.realpath(opened.docPath).catch(() => path.resolve(opened.docPath));
          if (isInside(root, realDoc)) {
            await writeWorkspaceRecent(context.dataDir, key, opened.docPath).catch((error) =>
              context.logger.warn('editor.recent.failed', { message: String(error) }),
            );
          }
        }
      }
      return json(response, 200, opened);
    }
    if (pathname === '/api/doc/mirror') {
      let entry = null;
      if (typeof body.workspaceDir === 'string' && body.workspaceDir.trim()) {
        entry = await findEntryByWorkspace(body.workspaceDir);
      } else if (body.docId) {
        const def = workspaces.get('__default__');
        entry = def?.state.doc?.docId === body.docId ? def : findEntryByDocId(String(body.docId));
      } else {
        entry = workspaces.get('__default__') ?? null;
      }
      if (!entry) return json(response, 200, { ok: false, error: 'DOC_MISMATCH' });
      const result = entry.state.mirror(body);
      if (result.ok) entry.lastActiveAt = Date.now();
      return json(response, 200, result);
    }
    if (pathname === '/api/doc/patch-ack') {
      const patchId = String(body.patchId ?? '');
      let entry = await findEntryByWorkspace(body.workspaceDir);
      if (entry && !entry.state.hasPatch(patchId)) entry = null;
      if (!entry) {
        for (const candidate of workspaces.values()) {
          if (candidate.state.hasPatch(patchId)) {
            entry = candidate;
            break;
          }
        }
      }
      if (!entry) entry = mostRecentlyActive();
      const ok = entry ? entry.state.ack(patchId, body) : false;
      if (ok && entry) entry.lastActiveAt = Date.now();
      return json(response, ok ? 200 : 404, { ok });
    }
    if (pathname === '/api/doc/open-ack') {
      const requestId = String(body.requestId ?? '');
      let entry = await findEntryByWorkspace(body.workspaceDir);
      if (entry && !entry.state.hasOpenRequest(requestId)) entry = null;
      if (!entry) {
        for (const candidate of workspaces.values()) {
          if (candidate.state.hasOpenRequest(requestId)) {
            entry = candidate;
            break;
          }
        }
      }
      if (!entry) entry = mostRecentlyActive();
      const ok = entry ? entry.state.ackOpen(requestId, body) : false;
      if (ok && entry) entry.lastActiveAt = Date.now();
      return json(response, ok ? 200 : 404, { ok });
    }
    if (pathname === '/api/doc/undo-patch') {
      const patchId = body.patchId ? String(body.patchId) : '';
      let entry = null;
      if (typeof body.workspaceDir === 'string' && body.workspaceDir.trim()) {
        entry = await findEntryByWorkspace(body.workspaceDir);
      } else if (patchId) {
        for (const candidate of workspaces.values()) {
          if (candidate.state.hasUndo(patchId)) {
            entry = candidate;
            break;
          }
        }
      } else {
        entry = mostRecentlyActive();
      }
      if (!entry) return json(response, 200, { status: 'PATCH_NOT_FOUND' });
      entry.lastActiveAt = Date.now();
      const result = await entry.state.undo(body);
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
    const result = await handleRpc(body, router);
    if (result === null) {
      response.writeHead(202);
      response.end();
      return;
    }
    json(response, 200, result);
  }

  async function asset(url, response) {
    const docId = url.searchParams.get('docId');
    if (!docId) return json(response, 404, { error: 'DOC_NOT_FOUND' });
    const matchingDocs = [];
    for (const entry of workspaces.values()) {
      if (entry.state.doc?.docId === docId) matchingDocs.push(entry.state.doc);
    }
    if (!matchingDocs.length) return json(response, 404, { error: 'DOC_NOT_FOUND' });
    const rawRel = url.searchParams.get('rel');
    if (!rawRel) return json(response, 400, { error: 'REL_MISSING' });

    const doc = matchingDocs[0];
    const docDir = path.dirname(doc.docPath);
    const realDocDir = await fs.realpath(docDir).catch(() => path.resolve(docDir));
    const realWorkspaceDirs = [];
    for (const item of matchingDocs) {
      if (item.workspaceDir) {
        realWorkspaceDirs.push(await fs.realpath(item.workspaceDir).catch(() => path.resolve(item.workspaceDir)));
      }
    }
    const allowedRoots = [realDocDir, ...realWorkspaceDirs];

    const isRootRelative = rawRel.startsWith('/') && !rawRel.startsWith('//');
    const baseDir = isRootRelative ? (realWorkspaceDirs[0] ?? realDocDir) : realDocDir;
    const relVariants = [];
    const pushRel = (value) => {
      if (value && !relVariants.includes(value)) relVariants.push(value);
    };
    // Try full rel first (preserves literal '#' or '?' in filenames), then fall back to query/hash stripped.
    pushRel(rawRel);
    if (rawRel.includes('%')) {
      try {
        pushRel(decodeURIComponent(rawRel));
      } catch {
        // ignore malformed percent sequence
      }
    }
    const strippedRel = rawRel.split(/[?#]/)[0];
    if (strippedRel && strippedRel !== rawRel) {
      pushRel(strippedRel);
      if (strippedRel.includes('%')) {
        try {
          pushRel(decodeURIComponent(strippedRel));
        } catch {
          // ignore malformed percent sequence
        }
      }
    }
    if (!relVariants.length) return json(response, 400, { error: 'REL_MISSING' });

    let resolved = null;
    const candidates = [];
    for (const rel of relVariants) {
      const normalized = isRootRelative ? rel.replace(/^\/+/, '') : rel;
      if (!normalized) continue;
      const candidate = path.resolve(baseDir, normalized);
      candidates.push(candidate);
      const real = await fs.realpath(candidate).catch(() => null);
      if (real) {
        resolved = real;
        break;
      }
    }
    if (!resolved) {
      const insideAny = candidates.some((candidate) => allowedRoots.some((root) => isInside(root, candidate)));
      return json(response, insideAny ? 404 : 403, { error: insideAny ? 'FILE_NOT_FOUND' : 'OUT_OF_WORKSPACE' });
    }
    if (!allowedRoots.some((root) => isInside(root, resolved))) {
      return json(response, 403, { error: 'OUT_OF_WORKSPACE' });
    }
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

  async function events(request, url, response) {
    const rawWorkspace = url.searchParams.get('workspaceDir') ?? '';
    const { key, root } = await resolveWorkspace(rawWorkspace);
    const entry = getOrCreateEntry(key, root);
    entry.lastActiveAt = Date.now();

    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    if (entry.current && entry.current !== response) {
      try {
        entry.current.end();
      } catch {
        // the old page for this workspace is already gone
      }
    }
    clearInterval(entry.keepAlive);
    entry.current = response;
    if (entry.state.doc) void entry.state.writeLive(true);
    response.write('retry: 1000\n\n');
    response.write('event: hello\ndata: ' + JSON.stringify({ ok: true }) + '\n\n');
    const timer = setInterval(() => {
      try {
        response.write(': ping\n\n');
      } catch {
        // the client vanished; close handles it
      }
    }, 20000);
    entry.keepAlive = timer;
    request.on('close', () => {
      clearInterval(timer);
      if (entry.current === response) {
        entry.current = null;
        entry.keepAlive = null;
        void entry.state.writeLive(true);
      }
    });
  }

  async function dispose() {
    if (disposed) return;
    disposed = true;
    const flushes = [];
    for (const entry of workspaces.values()) {
      clearInterval(entry.keepAlive);
      entry.keepAlive = null;
      if (entry.current) {
        try {
          entry.current.end();
        } catch {
          // already closed
        }
        entry.current = null;
      }
      entry.state.dispose();
      flushes.push(entry.state.flush().catch(() => {}));
    }
    await Promise.all(flushes);
    await new Promise((resolve) => {
      server.close(() => resolve());
      server.closeIdleConnections?.();
    });
  }

  return {
    server,
    workspaces,
    get state() {
      return getOrCreateEntry('__default__', null).state;
    },
    dispose,
  };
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
