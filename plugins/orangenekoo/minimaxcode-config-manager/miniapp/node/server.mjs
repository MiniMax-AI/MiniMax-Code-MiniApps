import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path, { join } from 'node:path';
import { MAX, Invalid } from './core.mjs';
import { Service } from './service.mjs';

const fail = (code, args = []) => ({ ok: false, code, args });
const ACTIONS = new Set(['scan', 'preview', 'export', 'apply-preview', 'apply', 'cancel', 'write-preference', 'rollback', 'set-language']);
const PREVIEW_LIMIT = Math.ceil((MAX * 5 * 4) / 3) + 4096;

export function profileFor(ctx, env = process.env, paths = path) {
  // Use the host's active profile, never a guessed home directory or a path from the backup.
  for (const anchor of [ctx.dataDir, ctx.pluginRoot]) {
    if (!anchor || !paths.isAbsolute(anchor)) continue;
    let dir = paths.resolve(anchor);
    while (paths.dirname(dir) !== dir) {
      if (/^\.minimax(?:-[a-z\d_.-]+)?$/i.test(paths.basename(dir))) return dir;
      dir = paths.dirname(dir);
    }
  }
  const explicit = env.MINIMAX_DATA_DIR || env.MAVIS_DATA_DIR;
  if (!explicit || !paths.isAbsolute(explicit)) return null;
  const dir = paths.resolve(explicit);
  return paths.dirname(dir) === dir ? null : dir;
}

async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      const error = new Error('too-large');
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function start(context) {
  const assets = new Map();
  for (const [name, mime] of [['index.html', 'text/html'], ['style.css', 'text/css'], ['app.js', 'text/javascript'], ['i18n.js', 'text/javascript']]) {
    const key = name === 'index.html' ? '/dashboard' : '/' + name;
    assets.set(key, [mime, await readFile(join(context.pluginRoot, 'miniapp/client', name))]);
  }
  const profile = profileFor(context);
  const service = profile ? new Service(profile, context.dataDir) : null;

  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    const send = (obj, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(obj));
    };
    try {
      const path = (req.url || '/').split('?')[0];
      if (req.method === 'GET' && assets.has(path)) {
        const [mime, body] = assets.get(path);
        res.writeHead(200, { 'content-type': mime + '; charset=utf-8' });
        res.end(body);
        return;
      }
      const action = path.startsWith('/api/') ? path.slice(5) : '';
      if (req.method !== 'POST' || !ACTIONS.has(action)) return send(fail('err.notFound'), 404);
      if (req.headers['x-config-manager'] !== '1' || req.headers['content-type'] !== 'application/json' ||
        (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')) {
        return send(fail('err.badRequest'), 403);
      }
      let raw;
      try { raw = await readBody(req, action === 'preview' ? PREVIEW_LIMIT : 262144); }
      catch (e) { return send(fail('err.tooLarge'), e.status || 400); }
      let body;
      try { body = JSON.parse(raw.toString('utf8')); } catch { return send(fail('err.invalidPayload'), 400); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return send(fail('err.invalidPayload'), 400);
      const { session, revision, ids, encrypted, enabled, confirmed, data, key, pendingChoice } = body;
      if (typeof session !== 'string' || !/^[a-f0-9]{32}$/.test(session)) return send(fail('err.invalidSession'), 400);
      if (!service) return send(fail('err.profileUnknown'));
      if (['export', 'apply', 'apply-preview'].includes(action)) {
        if (typeof revision !== 'string' || !/^[a-f0-9]{32}$/.test(revision) ||
          !Array.isArray(ids) || ids.length === 0 || !ids.every(x => typeof x === 'string' && /^[a-f0-9]{24}$/.test(x))) {
          return send(fail('err.selectValid'), 400);
        }
      }
      if (action === 'export' && typeof encrypted !== 'boolean') return send(fail('err.selectValid'), 400);
      if (action === 'write-preference' && typeof enabled !== 'boolean') return send(fail('err.invalidSetting'), 400);
      if (action === 'set-language') {
        try {
          await service.setLanguage(body.language);
          return send({ ok: true, language: body.language });
        } catch (e) {
          if (e instanceof Invalid) return send({ ok: false, code: e.code, args: e.args || [] });
          return send(fail('err.unexpected'));
        }
      }
      try {
        const result = await service.run({ action, session, revision, ids, encrypted, enabled, confirmed, data, key, pendingChoice });
        if (action === 'scan') result.language = await service.getLanguage();
        return send({ ok: true, ...result });
      } catch (e) {
        if (e instanceof Invalid) return send({ ok: false, code: e.code, args: e.args || [] });
        context.logger?.warn?.('config-manager.request-failed', { action, error: e?.name || 'Error' });
        return send({ ok: false, code: 'err.unexpected', args: [] });
      }
    } catch {
      return send(fail('err.unexpected'), 500);
    }
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });

  let disposal;
  const dispose = () => {
    if (!disposal) {
      context.signal.removeEventListener('abort', dispose);
      disposal = new Promise(resolveClose => server.close(resolveClose));
      server.closeAllConnections();
    }
    return disposal;
  };
  context.signal.addEventListener('abort', dispose, { once: true });
  if (context.signal.aborted) await dispose();
  return { dispose };
}
