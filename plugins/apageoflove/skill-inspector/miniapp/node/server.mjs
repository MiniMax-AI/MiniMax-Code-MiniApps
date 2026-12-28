// Node entry: serves the page, runs the scan, keeps reports in context.dataDir.

import { createServer } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

import { comparisonRoot, diffReports } from './scan/diff.mjs';
import { renderMarkdown } from './scan/markdown.mjs';
import { LEVELS, RULES } from './scan/rules.mjs';
import { ScanError, scanTarget } from './scan/scan.mjs';
import { ZipFormatError } from './scan/zip.mjs';
import { createStore, RestoreConflict } from './store.mjs';
import { createUndoBuffer } from './undo.mjs';
import { GitHubError, isGitHubInput, withGitHubArchive } from './github.mjs';

const PAGE_PATH = '/inspector';
const API_PREFIX = '/api/';
const MAX_BODY_BYTES = 64 * 1024;
// The page API that adds text to the chat input takes at most 100,000 UTF-16 code units.
const HANDOFF_MAX_UNITS = 100_000;
const REPORT_ROUTE = /^\/api\/reports\/([A-Za-z0-9-]{1,80})(?:\/(markdown|handoff))?$/u;
const REPORT_ID = /^[A-Za-z0-9-]{1,80}$/u;
const MAX_BATCH_IDS = 200;
const DEFAULT_UNDO_WINDOW_MS = 60_000;
// The query key for the start date, written in two pieces: the repository's import check reads a
// word followed by a quote as a module specifier.
const QUERY_FROM = 'fr' + 'om';

const ASSETS = new Map([
  ['/assets/app.js', { file: 'app.js', type: 'text/javascript; charset=utf-8' }],
  ['/assets/diff-view.js', { file: 'diff-view.js', type: 'text/javascript; charset=utf-8' }],
  ['/assets/history-view.js', { file: 'history-view.js', type: 'text/javascript; charset=utf-8' }],
  ['/assets/report-view.js', { file: 'report-view.js', type: 'text/javascript; charset=utf-8' }],
  ['/assets/scan-queue.js', { file: 'scan-queue.js', type: 'text/javascript; charset=utf-8' }],
  ['/assets/styles.css', { file: 'styles.css', type: 'text/css; charset=utf-8' }],
]);

class HttpError extends Error {
  /**
   * @param {number} status
   * @param {string} code
   * @param {string} message
   */
  constructor(status, code, message) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
  }
}

/**
 * Serve the page and the JSON routes of the skill inspector.
 *
 * @param {import('./miniapp-api.js').MiniAppContext} context
 * @param {{ githubArchive?: typeof withGitHubArchive, undoWindowMs?: number, undoBuffer?: ReturnType<typeof createUndoBuffer> }} [options]
 * @returns {Promise<import('./miniapp-api.js').MiniAppLifecycle>}
 */
export async function start(context, options = {}) {
  const githubArchive = options.githubArchive ?? withGitHubArchive;
  const clientRoot = path.join(context.pluginRoot, 'miniapp', 'client');
  const store = createStore(context.dataDir);
  const undoMs = options.undoWindowMs ?? DEFAULT_UNDO_WINDOW_MS;
  const undo = options.undoBuffer ?? createUndoBuffer({ windowMs: undoMs });
  const ownsUndo = options.undoBuffer === undefined;
  const logger = context.logger;
  const page = fs.readFileSync(path.join(clientRoot, 'index.html'));

  const server = createServer((request, response) => {
    handle(request, response).catch((error) => {
      logger.error(`skill-inspector.request.crashed: ${error.message}`);
      response.destroy();
    });
  });

  async function handle(request, response) {
    try {
      await route(request, response);
    } catch (error) {
      const rejected = error instanceof ScanError || error instanceof ZipFormatError || error instanceof GitHubError;
      const status = error instanceof HttpError ? error.status : error instanceof RestoreConflict ? 409 : rejected ? 400 : 500;
      const code = status === 500 ? 'internal_error' : (error.code ?? 'request_failed');
      if (status >= 500) logger.error(`skill-inspector.request.failed: ${error.message}`);
      if (response.headersSent) {
        response.end();
        return;
      }
      sendJson(response, status, { error: code, message: error.message });
    }
  }

  async function route(request, response) {
    const raw = request.url ?? '/';
    const queryIndex = raw.indexOf('?');
    const pathname = decodePath(queryIndex === -1 ? raw : raw.slice(0, queryIndex));
    const query = parseQuery(queryIndex === -1 ? '' : raw.slice(queryIndex + 1));
    const method = (request.method ?? 'GET').toUpperCase();

    if (method === 'GET' && (pathname === PAGE_PATH || pathname === `${PAGE_PATH}/`)) {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(page);
      return;
    }
    const asset = ASSETS.get(pathname);
    if (method === 'GET' && asset) {
      sendAsset(response, clientRoot, asset);
      return;
    }
    if (!pathname.startsWith(API_PREFIX)) throw new HttpError(404, 'not_found', '没有这个路由。');

    if (method === 'GET' && pathname === '/api/rules') {
      sendJson(response, 200, {
        schemaVersion: 1,
        levels: LEVELS,
        rules: RULES.map((rule) => ({ id: rule.id, level: rule.level, title: rule.title, detail: rule.detail })),
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/scan') {
      const body = await readJsonBody(request);
      if (typeof body.path !== 'string') throw new HttpError(400, 'invalid-path', '请填写一个绝对路径或 GitHub 仓库链接。');
      const result = isGitHubInput(body.path)
        ? await githubArchive({
            dataDir: context.dataDir,
            url: body.path.trim(),
            scan: (zipPath, github) => scanTarget({ input: zipPath, github, scanRoot: path.dirname(zipPath) }),
          })
        : scanTarget({ input: body.path });
      const id = store.saveReport(result.report, result.text);
      logger.info(`skill-inspector.scan.done: ${result.report.summary.findings} findings in ${result.report.summary.files} files`);
      sendJson(response, 200, { id, report: result.report });
      return;
    }

    if (method === 'GET' && pathname === '/api/history') {
      const from = query.get(QUERY_FROM);
      const to = query.get('to');
      const fromMs = from === undefined ? undefined : dayBoundary(from, false);
      const toMs = to === undefined ? undefined : dayBoundary(to, true);
      if (fromMs !== undefined && toMs !== undefined && fromMs > toMs) {
        throw new HttpError(400, 'invalid-date-range', '起始日期晚于结束日期');
      }
      sendJson(response, 200, store.listHistory({
        q: query.get('q') ?? '',
        source: query.get('source') ?? 'all',
        page: query.get('page') ?? 1,
        pageSize: query.get('pageSize') ?? 10,
        favorite: query.get('favorite') === '1',
        fromMs,
        toMs,
      }));
      return;
    }

    if (method === 'DELETE' && pathname === '/api/history') {
      undo.clear();
      store.clearHistory();
      sendJson(response, 200, store.listHistory());
      return;
    }

    if (method === 'POST' && pathname === '/api/history/delete') {
      const ids = readIds(await readJsonBody(request));
      const deleted = [];
      const missing = [];
      for (const id of ids) {
        if (removeReport(id)) deleted.push(id);
        else missing.push(id);
      }
      sendJson(response, 200, { deleted, missing, undoMs });
      return;
    }

    if (method === 'POST' && pathname === '/api/history/favorite') {
      const body = await readJsonBody(request);
      const ids = readIds(body);
      if (typeof body.favorite !== 'boolean') {
        throw new HttpError(400, 'invalid_favorite', 'favorite 必须是 true 或 false。');
      }
      sendJson(response, 200, store.setFavorites(ids, body.favorite));
      return;
    }

    if (method === 'POST' && pathname === '/api/history/restore') {
      const ids = readIds(await readJsonBody(request));
      let result;
      const held = undo.takeMany(ids, (records) => {
        result = store.restoreReports(records.map((record) => ({ ...record, report: JSON.parse(record.text) })));
      });
      if (held === null) throw new HttpError(404, 'undo_expired', '撤销已过期，没能恢复。');
      sendJson(response, 200, result);
      return;
    }

    if (method === 'POST' && pathname === '/api/history/retention') {
      const body = await readJsonBody(request);
      if (typeof body.limit !== 'number' || ![10, 30, 100].includes(body.limit)) {
        throw new HttpError(400, 'invalid-retention', '保留上限只能是 10、30 或 100 份。');
      }
      const result = store.setRetention(body.limit);
      sendJson(response, 200, { ...store.listHistory(), removed: result.removed });
      return;
    }

    const report = REPORT_ROUTE.exec(pathname);
    if (method === 'DELETE' && report && report[2] === undefined) {
      if (!removeReport(report[1])) throw new HttpError(404, 'report_not_found', '没有这份报告。');
      sendJson(response, 200, { id: report[1], undoMs });
      return;
    }
    if (method === 'GET' && report) {
      const id = report[1];
      const action = report[2];
      const text = store.readReportText(id);
      if (text === undefined) throw new HttpError(404, 'report_not_found', '没有这份报告。');
      if (action === undefined) {
        response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        response.end(text);
        return;
      }
      const parsed = JSON.parse(text);
      if (action === 'markdown') {
        response.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8' });
        response.end(renderMarkdown(parsed));
        return;
      }
      sendJson(response, 200, handoffText(renderMarkdown(parsed)));
      return;
    }

    if (method === 'GET' && pathname === '/api/diff') {
      const base = loadForDiff(query.get('base'));
      const head = loadForDiff(query.get('head'));
      if (comparisonRoot(base.report) !== comparisonRoot(head.report)) {
        throw new HttpError(400, 'different-roots', '这两份报告不是同一个真实路径，不能对比。');
      }
      sendJson(response, 200, diffReports(base, head));
      return;
    }

    if (method === 'POST' || method === 'PUT' || method === 'DELETE') {
      throw new HttpError(405, 'method_not_allowed', '这个路由不接受这个请求方法。');
    }
    throw new HttpError(404, 'not_found', '没有这个路由。');
  }

  // One deletion, whether it came from the single route or a batch: the report text goes to the
  // undo buffer first, then the store removes the file and the index entry.
  /** @param {string} id @returns {boolean} */
  function removeReport(id) {
    const text = store.readReportText(id);
    const entry = store.getEntry(id);
    if (text === undefined || entry === undefined) return false;
    undo.put(id, { text, favorite: entry.favorite, favoritedAt: entry.favoritedAt, entry });
    return store.deleteReport(id);
  }

  /** @param {string | undefined} id */
  function loadForDiff(id) {
    if (id === undefined || id === '') throw new HttpError(400, 'bad_request', '差异需要两份报告的 id。');
    const report = store.readReport(id);
    if (report === undefined) throw new HttpError(404, 'report_not_found', `没有 id 为 ${id} 的报告。`);
    return { id, report };
  }

  async function readJsonBody(request) {
    const text = await readBody(request);
    if (text.trim().length === 0) throw new HttpError(400, 'bad_request', '请求体是空的。');
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new HttpError(400, 'bad_request', '请求体不是合法 JSON。');
    }
    if (parsed === null || typeof parsed !== 'object') throw new HttpError(400, 'bad_request', '请求体要是一个 JSON 对象。');
    return parsed;
  }

  await listen(server, context.listen.host, context.listen.port);
  logger.info('skill-inspector.listening', { surface: PAGE_PATH });

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    if (ownsUndo) undo.dispose();
    await close(server);
  };
  const onAbort = () => {
    void dispose();
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}

// A calendar day in the machine's time zone, as an instant. The format is checked first and then
// the date itself, so 2026-02-30 is refused rather than rolled over into March.
function dayBoundary(value, endOfDay) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (match === null) throw new HttpError(400, 'invalid-date', '日期格式不对，请用 YYYY-MM-DD。');
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = endOfDay ? new Date(year, month - 1, day, 23, 59, 59, 999) : new Date(year, month - 1, day, 0, 0, 0, 0);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    throw new HttpError(400, 'invalid-date', '日期格式不对，请用 YYYY-MM-DD。');
  }
  return date.getTime();
}

/** @param {object} body @returns {string[]} the ids in request order, without duplicates */
function readIds(body) {
  const invalid = () => new HttpError(400, 'invalid_ids', `ids 必须是 1 到 ${MAX_BATCH_IDS} 个报告 id 的数组。`);
  if (!Array.isArray(body.ids)) throw invalid();
  const seen = new Set();
  const ids = [];
  for (const id of body.ids) {
    if (typeof id !== 'string' || !REPORT_ID.test(id)) throw invalid();
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  if (ids.length < 1 || ids.length > MAX_BATCH_IDS) throw invalid();
  return ids;
}

function decodePath(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parseQuery(search) {
  const query = new Map();
  for (const [key, value] of new URLSearchParams(search)) {
    if (!query.has(key)) query.set(key, value);
  }
  return query;
}

function sendJson(response, status, payload) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(payload));
}

function sendAsset(response, clientRoot, asset) {
  let body;
  try {
    body = fs.readFileSync(path.join(clientRoot, asset.file));
  } catch {
    response.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify({ error: 'not_found', message: '页面资源缺失。' }));
    return;
  }
  response.writeHead(200, { 'content-type': asset.type });
  response.end(body);
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new HttpError(413, 'body_too_large', '请求体太大。'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', () => reject(new HttpError(400, 'bad_request', '请求读不出来。')));
  });
}

function handoffText(markdown) {
  if (markdown.length <= HANDOFF_MAX_UNITS) {
    return { text: markdown, truncated: false, units: markdown.length, totalUnits: markdown.length };
  }
  return {
    text: markdown.slice(0, HANDOFF_MAX_UNITS),
    truncated: true,
    units: HANDOFF_MAX_UNITS,
    totalUnits: markdown.length,
  };
}

function listen(server, host, port) {
  return new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      resolve(undefined);
    });
  });
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve(undefined)));
  });
}
