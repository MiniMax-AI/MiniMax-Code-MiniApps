// @ts-check

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NEWS_SOURCES, OFFICIAL_DOMAINS, OFFICIAL_NAMES } from './sources.mjs';
import { fetchNews } from './news.mjs';
import { fetchWikiDay } from './wiki.mjs';
import { loadState, saveState } from './store.mjs';

/** @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext */

const REFRESH_INTERVAL_MS = 60 * 60 * 1000;
const SURFACE_PATH = '/briefing';
const MAX_BODY_BYTES = 4096;
const STATIC_FILES = [
  { route: '/assets/app.js', file: 'app.js', type: 'text/javascript; charset=utf-8' },
  { route: '/assets/styles.css', file: 'styles.css', type: 'text/css; charset=utf-8' }
];

/**
 * @param {Date} date
 * @returns {string}
 */
function dateKey(date) {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return date.getFullYear() + '-' + month + '-' + day;
}

/**
 * @param {import('node:http').ServerResponse} response
 * @param {number} status
 * @param {unknown} body
 */
function sendJson(response, status, body) {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store'
  });
  response.end(payload);
}

/**
 * @param {import('node:http').IncomingMessage} request
 * @returns {Promise<void>}
 */
function drainBody(request) {
  return new Promise((resolve) => {
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) request.destroy();
    });
    request.on('end', () => resolve());
    request.on('error', () => resolve());
    request.on('close', () => resolve());
  });
}

/**
 * @param {MiniAppContext} context
 */
export async function start(context) {
  const clientRoot = join(context.pluginRoot, 'miniapp/client');
  const indexHtml = await readFile(join(clientRoot, 'index.html'));
  const assets = [];
  for (const entry of STATIC_FILES) {
    assets.push({ route: entry.route, type: entry.type, body: await readFile(join(clientRoot, entry.file)) });
  }

  let state = (await loadState(context.dataDir)) || { version: 1, snapshot: null };
  /** @type {Promise<void> | null} */
  let inflight = null;

  /**
   * @param {any} snapshot
   * @returns {boolean}
   */
  const isStale = (snapshot) => {
    if (!snapshot || !snapshot.fetchedAt) return true;
    if (snapshot.dateKey !== dateKey(new Date())) return true;
    return Date.now() - Date.parse(snapshot.fetchedAt) > REFRESH_INTERVAL_MS;
  };

  const refresh = () => {
    if (inflight) return inflight;
    inflight = (async () => {
      const now = new Date();
      const previous = state.snapshot;
      const [newsResult, wikiResult] = await Promise.allSettled([
        fetchNews(NEWS_SOURCES, { signal: context.signal }),
        fetchWikiDay(now, { signal: context.signal })
      ]);

      const errors = [];
      const news = newsResult.status === 'fulfilled' ? newsResult.value : null;
      if (newsResult.status === 'rejected') {
        errors.push({ source: '新闻源', message: String(newsResult.reason?.message || newsResult.reason) });
      } else {
        for (const entry of news.errors) errors.push({ source: entry.source, message: entry.message });
      }
      const wiki = wikiResult.status === 'fulfilled' ? wikiResult.value : null;
      if (wikiResult.status === 'rejected') {
        errors.push({ source: '维基百科', message: String(wikiResult.reason?.message || wikiResult.reason) });
      } else {
        for (const entry of wiki.errors) errors.push({ source: entry.source, message: entry.message });
      }

      const previousIds = new Set((previous?.news || []).map((item) => item.id));
      const snapshot = {
        dateKey: dateKey(now),
        fetchedAt: now.toISOString(),
        news: news
          ? news.items.map((item) => ({ ...item, isNew: Boolean(previous) && !previousIds.has(item.id) }))
          : previous?.news || [],
        filtered: news ? news.filtered : previous?.filtered || { count: 0, sources: [] },
        wiki: wiki
          ? {
              pageTitle: wiki.pageTitle,
              pageUrl: wiki.pageUrl,
              events: wiki.events,
              births: wiki.births,
              deaths: wiki.deaths,
              holidays: wiki.holidays,
              featured: wiki.featured,
              image: wiki.image,
              featuredDateKey: wiki.featuredDateKey
            }
          : previous?.wiki || null,
        errors
      };
      state = { version: 1, snapshot };
      await saveState(context.dataDir, state);
    })().finally(() => {
      inflight = null;
    });
    return inflight;
  };

  const payload = () => {
    const snapshot = state.snapshot;
    const fetchedAt = snapshot?.fetchedAt ? Date.parse(snapshot.fetchedAt) : 0;
    return {
      now: new Date().toISOString(),
      refreshing: Boolean(inflight),
      stale: isStale(snapshot),
      intervalMinutes: REFRESH_INTERVAL_MS / 60000,
      nextRefreshAt: fetchedAt ? new Date(fetchedAt + REFRESH_INTERVAL_MS).toISOString() : null,
      sources: NEWS_SOURCES.map((source) => ({
        id: source.id,
        name: source.name,
        site: source.site,
        aggregate: Boolean(source.aggregate)
      })),
      filter: { names: OFFICIAL_NAMES.length, domains: OFFICIAL_DOMAINS.length },
      snapshot
    };
  };

  /**
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   */
  const handle = async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    const path = url.pathname;

    if (request.method === 'GET' && (path === SURFACE_PATH || path === '/')) {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      response.end(indexHtml);
      return;
    }

    if (request.method === 'GET') {
      const asset = assets.find((entry) => entry.route === path);
      if (asset) {
        response.writeHead(200, { 'content-type': asset.type, 'cache-control': 'no-store' });
        response.end(asset.body);
        return;
      }
    }

    if (request.method === 'GET' && path === '/api/briefing') {
      if (isStale(state.snapshot)) {
        try {
          await refresh();
        } catch (error) {
          context.logger.warn('miniapp.refresh.failed', { message: String(error?.message || error) });
        }
      }
      sendJson(response, 200, payload());
      return;
    }

    if (request.method === 'POST' && path === '/api/refresh') {
      await drainBody(request);
      try {
        await refresh();
      } catch (error) {
        context.logger.warn('miniapp.refresh.failed', { message: String(error?.message || error) });
        sendJson(response, 502, { error: 'refresh_failed', message: '抓取失败，请稍后重试' });
        return;
      }
      sendJson(response, 200, payload());
      return;
    }

    if (request.method === 'POST' && path === '/api/seen') {
      await drainBody(request);
      const snapshot = state.snapshot;
      if (snapshot && snapshot.news.some((item) => item.isNew)) {
        snapshot.news = snapshot.news.map((item) => (item.isNew ? { ...item, isNew: false } : item));
        state = { version: 1, snapshot };
        await saveState(context.dataDir, state);
      }
      sendJson(response, 200, payload());
      return;
    }

    sendJson(response, 404, { error: 'not_found' });
  };

  const server = createServer((request, response) => {
    void handle(request, response).catch((error) => {
      context.logger.warn('miniapp.request.failed', { message: String(error?.message || error) });
      if (!response.headersSent) sendJson(response, 500, { error: 'internal_error' });
      else response.end();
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
