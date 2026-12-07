// @ts-check

import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';

/** @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext */
/** @typedef {import('./miniapp-api.js').MiniAppLifecycle} MiniAppLifecycle */

/**
 * @typedef {Object} Note
 * @property {string} id
 * @property {string} title
 * @property {'book' | 'article' | 'other'} kind
 * @property {string} excerpt
 * @property {string} thought
 * @property {string[]} tags
 * @property {number} createdAt
 * @property {number} updatedAt
 */

const LIMITS = {
  title: 200,
  excerpt: 4000,
  thought: 8000,
  tag: 24,
  tags: 12,
};

const KINDS = new Set(['book', 'article', 'other']);
const CLIENT_ENTRY = join('miniapp', 'client', 'index.html');
const MAX_BODY_BYTES = 1024 * 1024;
const INVALID_BODY = Symbol('invalid_body');

/**
 * @param {MiniAppContext} context
 * @returns {Promise<MiniAppLifecycle>}
 */
export async function start(context) {
  const store = createStore(context.dataDir);
  await store.load();

  /** @type {Set<import('node:http').ServerResponse>} */
  const streams = new Set();

  const server = createServer((request, response) => {
    handle(request, response, { store, streams, context }).catch((error) => {
      context.logger.error('miniapp.request.failed', { message: String(error?.message ?? error) });
      if (!response.headersSent) {
        response.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
      }
      if (!response.writableEnded) {
        response.end(JSON.stringify({ error: 'internal_error', message: '服务处理请求时出错。' }));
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
    for (const stream of streams) {
      try {
        stream.end();
      } catch {
        /* the client may already be gone */
      }
    }
    streams.clear();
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
}

/**
 * @param {import('node:http').IncomingMessage} request
 * @param {import('node:http').ServerResponse} response
 * @param {{ store: ReturnType<typeof createStore>, streams: Set<import('node:http').ServerResponse>, context: MiniAppContext }} deps
 */
async function handle(request, response, deps) {
  const { store, streams, context } = deps;
  const url = new URL(request.url ?? '/', 'http://miniapp.local');
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = request.method ?? 'GET';

  if (method === 'GET' && (path === '/' || path === '/notes')) {
    const html = await readFile(join(context.pluginRoot, CLIENT_ENTRY), 'utf8');
    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
    });
    response.end(html);
    return;
  }

  if (method === 'GET' && path === '/api/events') {
    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
    });
    response.write('retry: 2000\n\n');
    streams.add(response);
    request.on('close', () => streams.delete(response));
    return;
  }

  if (method === 'GET' && path === '/api/notes') {
    sendJson(response, 200, {
      notes: queryNotes(store.list(), url),
      tags: collectTags(store.list()),
    });
    return;
  }

  if (method === 'GET' && path === '/api/tags') {
    sendJson(response, 200, { tags: collectTags(store.list()) });
    return;
  }

  if (method === 'POST' && path === '/api/notes') {
    const body = await readJson(request);
    if (body === INVALID_BODY) {
      sendJson(response, 400, { error: 'invalid_json', message: '请求内容不是有效的 JSON。' });
      return;
    }
    const parsed = parseNoteInput(body, true);
    if (parsed.error) {
      sendJson(response, 400, { error: 'invalid_note', message: parsed.error });
      return;
    }
    const now = Date.now();
    /** @type {Note} */
    const note = {
      id: randomUUID(),
      title: parsed.value.title,
      kind: parsed.value.kind,
      excerpt: parsed.value.excerpt,
      thought: parsed.value.thought,
      tags: parsed.value.tags,
      createdAt: now,
      updatedAt: now,
    };
    await store.save(store.list().concat([note]));
    broadcast(streams, { type: 'notes.changed' });
    sendJson(response, 201, { note });
    return;
  }

  const noteMatch = /^\/api\/notes\/([^/]+)$/.exec(path);
  if (noteMatch) {
    const id = decodeURIComponent(noteMatch[1] ?? '');
    const existing = store.list().find((note) => note.id === id);
    if (!existing) {
      sendJson(response, 404, { error: 'not_found', message: '这条摘记不存在。' });
      return;
    }
    if (method === 'PUT') {
      const body = await readJson(request);
      if (body === INVALID_BODY) {
        sendJson(response, 400, { error: 'invalid_json', message: '请求内容不是有效的 JSON。' });
        return;
      }
      const parsed = parseNoteInput(body, false);
      if (parsed.error) {
        sendJson(response, 400, { error: 'invalid_note', message: parsed.error });
        return;
      }
      /** @type {Note} */
      const updated = {
        ...existing,
        title: parsed.value.title,
        kind: parsed.value.kind,
        excerpt: parsed.value.excerpt,
        thought: parsed.value.thought,
        tags: parsed.value.tags,
        updatedAt: Date.now(),
      };
      await store.save(store.list().map((note) => (note.id === id ? updated : note)));
      broadcast(streams, { type: 'notes.changed' });
      sendJson(response, 200, { note: updated });
      return;
    }
    if (method === 'DELETE') {
      await store.save(store.list().filter((note) => note.id !== id));
      broadcast(streams, { type: 'notes.changed' });
      sendJson(response, 200, { deleted: id });
      return;
    }
  }

  sendJson(response, 404, { error: 'not_found', message: '未找到该地址。' });
}

/**
 * @param {string} dataDir
 */
function createStore(dataDir) {
  const file = join(dataDir, 'notes.json');
  /** @type {Note[]} */
  let notes = [];
  /** @type {Promise<void>} */
  let queue = Promise.resolve();

  return {
    file,
    list: () => notes,
    async load() {
      await mkdir(dataDir, { recursive: true });
      try {
        const raw = await readFile(file, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.notes)) {
          notes = parsed.notes.map(normalizeNote).filter(Boolean);
        }
      } catch (error) {
        if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') {
          notes = [];
          return;
        }
        const broken = `${file}.corrupt-${Date.now()}`;
        await rename(file, broken).catch(() => undefined);
        notes = [];
      }
    },
    async save(next) {
      notes = next;
      queue = queue.then(async () => {
        await mkdir(dataDir, { recursive: true });
        const temp = `${file}.tmp-${randomUUID()}`;
        await writeFile(temp, JSON.stringify({ version: 1, notes }, null, 2), 'utf8');
        await rename(temp, file);
      });
      await queue;
    },
  };
}

/**
 * @param {unknown} raw
 * @returns {Note | null}
 */
function normalizeNote(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const value = /** @type {Record<string, unknown>} */ (raw);
  if (typeof value.id !== 'string' || typeof value.title !== 'string') return null;
  return {
    id: value.id,
    title: value.title,
    kind: /** @type {any} */ (KINDS.has(value.kind) ? value.kind : 'other'),
    excerpt: typeof value.excerpt === 'string' ? value.excerpt : '',
    thought: typeof value.thought === 'string' ? value.thought : '',
    tags: Array.isArray(value.tags) ? value.tags.filter((tag) => typeof tag === 'string') : [],
    createdAt: typeof value.createdAt === 'number' ? value.createdAt : Date.now(),
    updatedAt: typeof value.updatedAt === 'number' ? value.updatedAt : Date.now(),
  };
}

/**
 * @param {unknown} body
 * @param {boolean} isCreate
 * @returns {{ error?: string, value?: { title: string, kind: 'book' | 'article' | 'other', excerpt: string, thought: string, tags: string[] } }}
 */
function parseNoteInput(body, isCreate) {
  const source = body && typeof body === 'object' ? /** @type {Record<string, unknown>} */ (body) : {};
  const title = typeof source.title === 'string' ? source.title.trim() : '';
  if (isCreate && !title) {
    return { error: '请填写书名或文章标题。' };
  }
  if (title.length > LIMITS.title) {
    return { error: `标题不能超过 ${LIMITS.title} 个字符。` };
  }
  const kind = /** @type {any} */ (KINDS.has(source.kind) ? source.kind : 'other');
  const excerpt = typeof source.excerpt === 'string' ? source.excerpt.trim() : '';
  const thought = typeof source.thought === 'string' ? source.thought.trim() : '';
  if (excerpt.length > LIMITS.excerpt) {
    return { error: `摘录不能超过 ${LIMITS.excerpt} 个字符。` };
  }
  if (thought.length > LIMITS.thought) {
    return { error: `想法不能超过 ${LIMITS.thought} 个字符。` };
  }
  const tags = normalizeTags(source.tags);
  if (!tags) {
    return { error: `标签最多 ${LIMITS.tags} 个，每个不超过 ${LIMITS.tag} 个字符。` };
  }
  return { value: { title, kind, excerpt, thought, tags } };
}

/**
 * @param {unknown} raw
 * @returns {string[] | null}
 */
function normalizeTags(raw) {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[,，]/) : [];
  /** @type {string[]} */
  const tags = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const tag = item.trim();
    if (!tag) continue;
    if (tag.length > LIMITS.tag) return null;
    if (!tags.includes(tag)) tags.push(tag);
    if (tags.length > LIMITS.tags) return null;
  }
  return tags;
}

/**
 * @param {Note[]} notes
 * @param {URL} url
 */
function queryNotes(notes, url) {
  const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
  const mode = url.searchParams.get('mode') === 'any' ? 'any' : 'all';
  const selected = (url.searchParams.get('tags') ?? '')
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean);
  const sort = url.searchParams.get('sort') ?? 'updated';

  let result = notes;
  if (selected.length > 0) {
    result = result.filter((note) =>
      mode === 'any'
        ? selected.some((tag) => note.tags.includes(tag))
        : selected.every((tag) => note.tags.includes(tag)),
    );
  }
  if (q) {
    const tokens = q.split(/\s+/).filter(Boolean);
    result = result.filter((note) => {
      const haystack = [note.title, note.excerpt, note.thought, ...note.tags]
        .join('\n')
        .toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    });
  }
  const sorted = result.slice();
  if (sort === 'created') {
    sorted.sort((a, b) => b.createdAt - a.createdAt);
  } else if (sort === 'title') {
    sorted.sort((a, b) => a.title.localeCompare(b.title, 'zh-Hans-CN'));
  } else {
    sorted.sort((a, b) => b.updatedAt - a.updatedAt);
  }
  return sorted;
}

/**
 * @param {Note[]} notes
 * @returns {{ tag: string, count: number }[]}
 */
function collectTags(notes) {
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (const note of notes) {
    for (const tag of note.tags) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh-Hans-CN'));
}

/**
 * @param {import('node:http').IncomingMessage} request
 * @returns {Promise<unknown>}
 */
async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      throw new Error('request_too_large');
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return INVALID_BODY;
  }
}

/**
 * @param {import('node:http').ServerResponse} response
 * @param {number} status
 * @param {unknown} payload
 */
function sendJson(response, status, payload) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(JSON.stringify(payload));
}

/**
 * @param {Set<import('node:http').ServerResponse>} streams
 * @param {{ type: string }} payload
 */
function broadcast(streams, payload) {
  const data = `data: ${JSON.stringify(payload)}\n\n`;
  for (const stream of streams) {
    try {
      stream.write(data);
    } catch {
      streams.delete(stream);
    }
  }
}
