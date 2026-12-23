// @ts-check
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { CHAPTERS, QUIZ } from '../client/guide-content.mjs';

const CHAPTER_IDS = new Set(CHAPTERS.map((c) => c.id));
const QUIZ_IDS = new Set(QUIZ.map((q) => q.id));
const MAX_BODY = 32 * 1024;
const MAX_NOTE = 4000;

function defaultState() {
  return { version: 1, chapters: {}, quiz: {}, lastChapter: null, lastVisitAt: null, updatedAt: null };
}

function sanitizeState(data) {
  const base = defaultState();
  if (!data || typeof data !== 'object') return base;
  if (data.chapters && typeof data.chapters === 'object') {
    for (const id of Object.keys(data.chapters)) {
      if (!CHAPTER_IDS.has(id)) continue;
      const v = data.chapters[id];
      if (v && (v.status === 'read' || v === true)) {
        base.chapters[id] = { status: 'read', updatedAt: v && typeof v.updatedAt === 'string' ? v.updatedAt : null };
      }
    }
  }
  if (data.quiz && typeof data.quiz === 'object') {
    for (const id of Object.keys(data.quiz)) {
      if (!QUIZ_IDS.has(id)) continue;
      const v = data.quiz[id];
      if (!v || typeof v !== 'object') continue;
      const out = {};
      if (v.result === 'correct' || v.result === 'review') out.result = v.result;
      if (typeof v.note === 'string') out.note = v.note.slice(0, MAX_NOTE);
      if (typeof v.updatedAt === 'string') out.updatedAt = v.updatedAt;
      if (Object.keys(out).length) base.quiz[id] = out;
    }
  }
  if (typeof data.lastChapter === 'string' && CHAPTER_IDS.has(data.lastChapter)) base.lastChapter = data.lastChapter;
  if (typeof data.lastVisitAt === 'string') base.lastVisitAt = data.lastVisitAt;
  if (typeof data.updatedAt === 'string') base.updatedAt = data.updatedAt;
  return base;
}

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body)
  });
  response.end(body);
}

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('too_large'), { code: 'too_large' }));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (!chunks.length) { resolve({}); return; }
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(value && typeof value === 'object' && !Array.isArray(value) ? value : {});
      } catch (_) {
        reject(Object.assign(new Error('invalid_json'), { code: 'invalid_json' }));
      }
    });
    request.on('error', () => reject(Object.assign(new Error('read_error'), { code: 'read_error' })));
  });
}

/** @param {any} context */
export async function start(context) {
  const clientDir = join(context.pluginRoot, 'miniapp/client');
  const [indexHtml, appJs, stylesCss, contentJs] = await Promise.all([
    readFile(join(clientDir, 'index.html')),
    readFile(join(clientDir, 'app.mjs')),
    readFile(join(clientDir, 'styles.css')),
    readFile(join(clientDir, 'guide-content.mjs'))
  ]);
  const staticFiles = new Map([
    ['/', ['text/html; charset=utf-8', indexHtml]],
    ['/dashboard', ['text/html; charset=utf-8', indexHtml]],
    ['/dashboard/', ['text/html; charset=utf-8', indexHtml]],
    ['/app.mjs', ['text/javascript; charset=utf-8', appJs]],
    ['/styles.css', ['text/css; charset=utf-8', stylesCss]],
    ['/guide-content.mjs', ['text/javascript; charset=utf-8', contentJs]]
  ]);

  await mkdir(context.dataDir, { recursive: true });
  const stateFile = join(context.dataDir, 'progress.json');
  let state = await loadState(stateFile, context);
  let mutationChain = Promise.resolve();
  let tmpSeq = 0;

  function commit(mutator) {
    const job = async () => {
      const next = JSON.parse(JSON.stringify(state));
      mutator(next);
      next.updatedAt = new Date().toISOString();
      const snapshot = JSON.stringify(next, null, 2);
      const tmp = join(context.dataDir, `.progress.${process.pid}.${++tmpSeq}.tmp`);
      await writeFile(tmp, snapshot, 'utf8');
      await rename(tmp, stateFile);
      state = next;
      return state;
    };
    const run = mutationChain.then(job, job);
    mutationChain = run.catch(() => undefined);
    return run;
  }

  async function handle(request, response) {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    const pathname = url.pathname;

    if (request.method === 'GET') {
      if (pathname === '/favicon.ico') { response.writeHead(204); response.end(); return; }
      const asset = staticFiles.get(pathname);
      if (asset) {
        response.writeHead(200, { 'content-type': asset[0], 'cache-control': 'no-store' });
        response.end(asset[1]);
        return;
      }
      if (pathname === '/api/state') { sendJson(response, 200, { ok: true, state }); return; }
      sendJson(response, 404, { ok: false, error: 'not_found' });
      return;
    }

    if (request.method === 'POST') {
      if (!pathname.startsWith('/api/')) { sendJson(response, 404, { ok: false, error: 'not_found' }); return; }
      let body;
      try {
        body = await readJsonBody(request);
      } catch (error) {
        const code = error && error.code === 'too_large' ? 'too_large' : 'invalid_json';
        sendJson(response, error && error.code === 'too_large' ? 413 : 400, { ok: false, error: code });
        return;
      }
      try {
        if (pathname === '/api/visit') {
          const id = body.id;
          if (typeof id !== 'string' || !CHAPTER_IDS.has(id)) { sendJson(response, 400, { ok: false, error: 'invalid_chapter' }); return; }
          const now = new Date().toISOString();
          const next = await commit((s) => { s.lastChapter = id; s.lastVisitAt = now; });
          sendJson(response, 200, { ok: true, state: next });
          return;
        }
        if (pathname === '/api/chapter') {
          const { id, status } = body;
          if (typeof id !== 'string' || !CHAPTER_IDS.has(id) || (status !== 'read' && status !== 'unread')) {
            sendJson(response, 400, { ok: false, error: 'invalid_chapter' });
            return;
          }
          const now = new Date().toISOString();
          const next = await commit((s) => {
            if (status === 'read') s.chapters[id] = { status: 'read', updatedAt: now };
            else delete s.chapters[id];
          });
          sendJson(response, 200, { ok: true, state: next });
          return;
        }
        if (pathname === '/api/quiz') {
          const { id, result, note } = body;
          if (typeof id !== 'string' || !QUIZ_IDS.has(id)) { sendJson(response, 400, { ok: false, error: 'invalid_question' }); return; }
          if (result !== undefined && result !== 'correct' && result !== 'review' && result !== 'none') {
            sendJson(response, 400, { ok: false, error: 'invalid_result' });
            return;
          }
          if (note !== undefined && (typeof note !== 'string' || note.length > MAX_NOTE)) {
            sendJson(response, 400, { ok: false, error: 'invalid_note' });
            return;
          }
          if (result === undefined && note === undefined) { sendJson(response, 400, { ok: false, error: 'empty_update' }); return; }
          const now = new Date().toISOString();
          const next = await commit((s) => {
            const cur = s.quiz[id] && typeof s.quiz[id] === 'object' ? s.quiz[id] : {};
            if (result !== undefined) {
              if (result === 'none') delete cur.result;
              else cur.result = result;
            }
            if (note !== undefined) cur.note = note;
            cur.updatedAt = now;
            s.quiz[id] = cur;
          });
          sendJson(response, 200, { ok: true, state: next });
          return;
        }
        if (pathname === '/api/reset') {
          const next = await commit((s) => {
            const fresh = defaultState();
            s.chapters = fresh.chapters;
            s.quiz = fresh.quiz;
            s.lastChapter = null;
            s.lastVisitAt = null;
          });
          sendJson(response, 200, { ok: true, state: next });
          return;
        }
        sendJson(response, 404, { ok: false, error: 'not_found' });
      } catch (error) {
        context.logger?.warn?.('miniapp.infra_guide.commit_failed', { message: String(error && error.message || error) });
        sendJson(response, 500, { ok: false, error: 'save_failed' });
      }
      return;
    }

    response.writeHead(405, { allow: 'GET, POST', 'content-type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify({ ok: false, error: 'method_not_allowed' }));
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error) => {
      context.logger?.warn?.('miniapp.infra_guide.request_failed', { message: String(error && error.message || error) });
      if (!response.headersSent) sendJson(response, 500, { ok: false, error: 'internal_error' });
      else { try { response.end(); } catch (_) { /* ignore */ } }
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
  context.logger?.info?.('miniapp.infra_guide.listening');

  let disposal;
  const dispose = () => {
    if (disposal) return disposal;
    context.signal.removeEventListener('abort', onAbort);
    disposal = new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    });
    return disposal;
  };
  const onAbort = () => { void dispose().catch(() => undefined); };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}

async function loadState(file, context) {
  try {
    const raw = await readFile(file, 'utf8');
    return sanitizeState(JSON.parse(raw));
  } catch (error) {
    if (error && error.code === 'ENOENT') return defaultState();
    context.logger?.warn?.('miniapp.infra_guide.state_unreadable', { code: error && error.code });
    try { await rename(file, file + '.corrupt-' + Date.now()); } catch (_) { /* ignore */ }
    return defaultState();
  }
}
