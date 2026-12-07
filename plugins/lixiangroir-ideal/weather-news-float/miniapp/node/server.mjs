/**
 * 天气 · 行情挂件 —— 服务端。
 *
 * 只做四件事：取天气、取自选股行情、取要闻、把自选清单写进 dataDir。
 * 没有第三方依赖，只有 node:http 与 node:fs。
 */

import http from 'node:http';
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import path from 'node:path';

import {
  DEFAULT_WATCHLIST,
  MAX_WATCHLIST,
  formatQuote,
  parseWatchlist,
  pickHeadlines,
  resolveInput,
} from './widget-core.mjs';

const USER_AGENT = 'weather-news-float/1.0 (+MiniMax Code Mini App)';
const UPSTREAM_TIMEOUT = 15_000;
const WEATHER_TTL = 600_000;
const QUOTE_TTL = 15_000;
const NEWS_TTL = 60_000;
const MAX_BODY_BYTES = 4096;
const DEFAULT_CITY = '南京';

/* ------------------------------------------------------------------ *
 * HTTP 辅助
 * ------------------------------------------------------------------ */

/**
 * @param {string} url
 * @param {{headers?: Record<string,string>, timeout?: number, encoding?: string}} [options]
 * @returns {Promise<string>}
 */
async function httpText(url, options = {}) {
  const response = await fetch(url, {
    headers: { 'user-agent': USER_AGENT, accept: '*/*', ...(options.headers ?? {}) },
    redirect: 'follow',
    signal: AbortSignal.timeout(options.timeout ?? UPSTREAM_TIMEOUT),
  });
  if (!response.ok) throw new Error(`upstream_status_${response.status}`);
  const buffer = await response.arrayBuffer();
  return new TextDecoder(options.encoding ?? 'utf-8').decode(buffer);
}

/**
 * @param {string} url
 * @param {{headers?: Record<string,string>, timeout?: number}} [options]
 * @returns {Promise<any>}
 */
async function httpJson(url, options = {}) {
  const text = await httpText(url, options);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('invalid_json');
  }
}

/* ------------------------------------------------------------------ *
 * 文本清洗
 * ------------------------------------------------------------------ */

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  middot: '·',
  times: '×',
  copy: '©',
};

/**
 * @param {string} value
 * @returns {string}
 */
function decodeEntities(value) {
  return value.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, entity) => {
    if (entity.charCodeAt(0) === 35) {
      const isHex = entity[1] === 'x' || entity[1] === 'X';
      const code = Number.parseInt(isHex ? entity.slice(2) : entity.slice(1), isHex ? 16 : 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return match;
      try {
        return String.fromCodePoint(code);
      } catch {
        return match;
      }
    }
    const mapped = NAMED_ENTITIES[entity.toLowerCase()];
    return mapped === undefined ? match : mapped;
  });
}

/**
 * 去标签、解实体、压空白、截断。
 * @param {string} value
 * @param {number} [limit]
 * @returns {string}
 */
function cleanText(value, limit = 90) {
  if (!value) return '';
  const plain = decodeEntities(String(value))
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain.length <= limit) return plain;
  return `${plain.slice(0, limit).replace(/[\s,.;:!?，。、；：！？]+$/u, '')}…`;
}

/**
 * @param {string} body
 * @param {string} tag
 * @returns {string}
 */
function pickTag(body, tag) {
  const match = body.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  if (!match) return '';
  let value = match[1].trim();
  const cdata = value.match(/^<!\[CDATA\[([\s\S]*)\]\]>$/);
  if (cdata) value = cdata[1];
  return value.trim();
}

/**
 * 只保留 https 链接。
 * @param {unknown} value
 * @returns {string}
 */
function safeHttps(value) {
  const text = String(value ?? '').trim();
  return /^https:\/\//i.test(text) ? text : '';
}

/**
 * @param {string} body
 * @returns {string}
 */
function pickLink(body) {
  const text = pickTag(body, 'link');
  const link = safeHttps(text);
  if (link) return link;
  const href = body.match(/<link[^>]*\bhref=["']([^"']+)["'][^>]*>/i);
  if (href) return safeHttps(href[1]);
  return safeHttps(pickTag(body, 'guid'));
}

/**
 * 解析 RSS 2.0 / Atom 条目。
 * @param {string} xml
 * @param {string} sourceName
 */
function parseFeed(xml, sourceName) {
  /** @type {Array<{title:string, description:string, url:string, source:string, publishedAt:string|null}>} */
  const items = [];
  const pattern = /<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let match;
  while ((match = pattern.exec(xml)) !== null) {
    const body = match[2];
    const title = cleanText(pickTag(body, 'title'), 90);
    if (!title) continue;
    const published =
      pickTag(body, 'pubDate') || pickTag(body, 'published') || pickTag(body, 'updated');
    items.push({
      title,
      description: cleanText(pickTag(body, 'description') || pickTag(body, 'summary'), 110),
      url: pickLink(body),
      source: sourceName,
      publishedAt: published ? toIso(published) : null,
    });
  }
  return items;
}

/**
 * 把 RSS 日期转成 ISO 字符串，无法解析返回 null。
 * @param {string} raw
 * @returns {string|null}
 */
function toIso(raw) {
  const value = String(raw || '').trim();
  if (!value) return null;
  const minute = /^(\d+)\s*分钟前$/.exec(value);
  if (minute) return new Date(Date.now() - Number(minute[1]) * 60_000).toISOString();
  const hour = /^(\d+)\s*小时前$/.exec(value);
  if (hour) return new Date(Date.now() - Number(hour[1]) * 3_600_000).toISOString();
  const parsed = Date.parse(value);
  if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  return null;
}

/* ------------------------------------------------------------------ *
 * 天气
 * ------------------------------------------------------------------ */

/** @type {Record<number, [string, string]>} */
const WEATHER_CODES = {
  113: ['晴', 'sun'],
  116: ['局部多云', 'partly'],
  119: ['多云', 'cloud'],
  122: ['阴', 'overcast'],
  143: ['薄雾', 'fog'],
  149: ['烟霾', 'haze'],
  176: ['局部有雨', 'rain'],
  179: ['吹雪', 'snow'],
  182: ['暴雪', 'snow'],
  200: ['雷阵雨', 'thunder'],
  227: ['大风', 'wind'],
  248: ['冻毛毛雨', 'rain'],
  263: ['局部毛毛雨', 'drizzle'],
  266: ['毛毛雨', 'drizzle'],
  281: ['冻雨', 'rain'],
  293: ['局部小雨', 'rain'],
  296: ['小雨', 'rain'],
  299: ['中雨', 'rain'],
  302: ['中雨', 'rain'],
  305: ['阵雨', 'rain'],
  308: ['大雨', 'rain'],
  317: ['轻雨夹雪', 'sleet'],
  320: ['强雨夹雪', 'sleet'],
  323: ['局部小雪', 'snow'],
  326: ['小雪', 'snow'],
  329: ['局部中雪', 'snow'],
  332: ['中雪', 'snow'],
  335: ['局部大雪', 'snow'],
  338: ['大雪', 'snow'],
  350: ['冰粒', 'sleet'],
  353: ['小阵雨', 'rain'],
  356: ['强阵雨', 'rain'],
  359: ['暴雨', 'rain'],
  362: ['轻阵性雨夹雪', 'sleet'],
  365: ['强阵性雨夹雪', 'sleet'],
  368: ['小阵雪', 'snow'],
  371: ['强阵雪', 'snow'],
  374: ['阵性冰粒', 'sleet'],
  377: ['强阵性冰粒', 'sleet'],
  386: ['阵雨伴雪', 'sleet'],
  389: ['强阵雨伴雪', 'sleet'],
};

/**
 * @param {number|string} code
 * @returns {{desc:string, icon:string}}
 */
function weatherMeta(code) {
  const entry = WEATHER_CODES[Number(code)];
  return entry ? { desc: entry[0], icon: entry[1] } : { desc: '未知', icon: 'cloud' };
}

/**
 * 城市名 → 候选地点。同名的城市按上游顺序一个一个试。
 * @param {string} cityName
 */
async function geocodeCity(cityName) {
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(
    cityName,
  )}&count=5&language=zh&format=json`;
  const json = await httpJson(url);
  const results = Array.isArray(json?.results) ? json.results : [];
  return results.map((item) => ({
    name: String(item.name ?? ''),
    admin1: String(item.admin1 ?? ''),
    latitude: Number(item.latitude),
    longitude: Number(item.longitude),
  }));
}

/**
 * @param {{latitude:number, longitude:number}} candidate
 */
async function fetchWeatherAt(candidate) {
  const url = `https://wttr.in/${candidate.latitude},${candidate.longitude}?format=j1`;
  const json = await httpJson(url, { timeout: 20_000 });
  const current = json?.current_condition?.[0];
  const area = json?.nearest_area?.[0];
  const days = Array.isArray(json?.weather) ? json.weather : [];
  if (!current || days.length === 0) throw new Error('weather_shape');

  const meta = weatherMeta(current.weatherCode);
  const place = area?.areaName?.[0]?.value ?? candidate.name;
  const region = area?.region?.[0]?.value ?? candidate.admin1;

  const forecast = days.slice(0, 3).map((day, index) => {
    const hourly = Array.isArray(day.hourly) ? day.hourly : [];
    const mid = hourly[Math.floor(hourly.length / 2)] ?? hourly[0] ?? {};
    const dayMeta = weatherMeta(mid.weatherCode ?? current.weatherCode);
    const probability = hourly.reduce(
      (max, slot) => Math.max(max, Number(slot.chanceofrain) || 0),
      0,
    );
    return {
      label: index === 0 ? '今天' : index === 1 ? '明天' : '后天',
      high: Number(day.maxtempC ?? 0),
      low: Number(day.mintempC ?? 0),
      probability,
      desc: dayMeta.desc,
      icon: dayMeta.icon,
    };
  });

  return {
    place,
    region,
    condition: meta.desc,
    icon: meta.icon,
    temperature: Number(current.temp_C ?? 0),
    feelsLike: Number(current.FeelsLikeC ?? 0),
    humidity: Number(current.humidity ?? 0),
    windKph: Number(current.windspeedKmph ?? 0),
    forecast,
    updatedAt: new Date().toISOString(),
  };
}

/* ------------------------------------------------------------------ *
 * 行情
 * ------------------------------------------------------------------ */

const STOCK_FIELDS = 'f43,f44,f45,f46,f57,f58,f59,f60,f86,f169,f170';

/**
 * @param {string} code 带市场前缀的代码
 * @returns {string} 东方财富的 secid
 */
function secidOf(code) {
  const market = code.slice(0, 2);
  const digits = code.slice(2);
  const prefix = market === 'sh' ? '1.' : '0.';
  return `${prefix}${digits}`;
}

/**
 * @param {string} code
 */
async function fetchQuote(code) {
  const url = `https://push2.eastmoney.com/api/qt/stock/get?ut=fa5fd1943c7b386f172d6893dbfba10b&invt=2&fields=${STOCK_FIELDS}&secid=${secidOf(
    code,
  )}`;
  const json = await httpJson(url);
  const data = json?.data;
  if (!data || typeof data.f43 !== 'number' || data.f43 === 0) throw new Error('empty_quote');
  const factor = 10 ** (data.f59 || 2);
  return {
    code: String(data.f57 ?? code),
    name: String(data.f58 ?? ''),
    price: data.f43 / factor,
    change: Number(data.f169 ?? 0) / factor,
    changePercent: Number(data.f170 ?? 0) / factor,
    updatedAt: data.f86 ? new Date(data.f86 * 1000).toISOString() : null,
  };
}

/**
 * 取一批行情。单只取不到不影响其它：那一行单独标成取不到。
 * @param {string[]} codes
 * @param {boolean} refresh
 * @returns {Promise<Array<any>>}
 */
async function fetchAllQuotes(codes, refresh) {
  const results = await Promise.all(
    codes.map(async (code) => {
      const key = `quote:${code}`;
      const cached = quoteCache.get(key);
      if (!refresh && cached && Date.now() - cached.at < QUOTE_TTL) {
        return cached.value ?? { code, error: true };
      }
      try {
        const value = formatQuote(await fetchQuote(code));
        quoteCache.set(key, { at: Date.now(), value });
        return value ?? { code, error: true };
      } catch {
        quoteCache.set(key, { at: Date.now(), value: null });
        return { code, error: true };
      }
    }),
  );
  return results;
}

/* ------------------------------------------------------------------ *
 * 新闻
 * ------------------------------------------------------------------ */

const NEWS_FEEDS = {
  headlines: { label: '要闻', feeds: [{ url: 'https://www.chinanews.com.cn/rss/importnews.xml', name: '中新网' }] },
  tech: { label: '科技', feeds: [{ url: 'https://www.ithome.com/rss/', name: 'IT之家' }] },
};

/**
 * @param {string} key
 * @param {boolean} refresh
 */
async function loadNews(key, refresh) {
  const definition = NEWS_FEEDS[key] ?? NEWS_FEEDS.headlines;
  const cached = newsCache.get(key);
  if (!refresh && cached && Date.now() - cached.at < NEWS_TTL) return cached.value;

  const items = [];
  for (const feed of definition.feeds) {
    try {
      const xml = await httpText(feed.url);
      items.push(...parseFeed(xml, feed.name));
    } catch {
      /* 这个源没答上来就跳过，不影响别的源 */
    }
  }
  const value = { label: definition.label, items: pickHeadlines(items, 8) };
  newsCache.set(key, { at: Date.now(), value });
  return value;
}

/* ------------------------------------------------------------------ *
 * 自选清单
 * ------------------------------------------------------------------ */

/**
 * 自选清单存在宿主给的 dataDir 里，先写临时文件再改名，避免写一半被断电。
 * @param {string} dataDir
 * @param {any} context
 */
function createWatchlistStore(dataDir, context) {
  const file = path.join(dataDir, 'watchlist.json');
  /** @type {string[]} */
  let codes = [...DEFAULT_WATCHLIST];

  return {
    async load() {
      try {
        const raw = await readFile(file, 'utf8');
        const parsed = JSON.parse(raw);
        const list = Array.isArray(parsed?.codes) ? parsed.codes : [];
        const resolved = list.map((code) => resolveInput(code)).filter(Boolean);
        if (resolved.length) codes = resolved.slice(0, MAX_WATCHLIST);
      } catch {
        /* 没有存档就用预置的指数清单 */
      }
      return codes;
    },
    list() {
      return [...codes];
    },
    async save(next) {
      codes = [...next];
      try {
        await mkdir(dataDir, { recursive: true });
        const temporary = `${file}.tmp`;
        await writeFile(
          temporary,
          JSON.stringify({ codes, updatedAt: new Date().toISOString() }, null, 2),
          'utf8',
        );
        await rename(temporary, file);
      } catch {
        context.logger.warn('miniapp.watchlist.persist_failed', {});
      }
    },
  };
}

/* ------------------------------------------------------------------ *
 * HTTP 层
 * ------------------------------------------------------------------ */

/** @type {Map<string, {at:number, value:any}>} */
const quoteCache = new Map();
/** @type {Map<string, {at:number, value:any}>} */
const newsCache = new Map();
/** @type {Map<string, {at:number, value:any}>} */
const weatherCache = new Map();

/**
 * @param {import('node:http').ServerResponse} response
 * @param {number} status
 * @param {any} payload
 */
function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  response.end(body);
}

/**
 * @param {import('node:http').IncomingMessage} request
 * @returns {Promise<{ok:boolean, body:any}>}
 */
async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return { ok: false, body: null };
    chunks.push(chunk);
  }
  if (!chunks.length) return { ok: true, body: {} };
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return { ok: true, body: parsed && typeof parsed === 'object' ? parsed : {} };
  } catch {
    return { ok: false, body: null };
  }
}

/**
 * @param {string} city
 * @returns {string}
 */
function safeCity(city) {
  const value = String(city ?? '').replace(/[ -]/g, '').trim();
  if (!value) return DEFAULT_CITY;
  return value.slice(0, 20);
}

/**
 * @param {any} context
 * @param {{list: () => string[], save: (next: string[]) => Promise<void>}} watchlist
 * @param {import('node:http').IncomingMessage} request
 * @param {import('node:http').ServerResponse} response
 */
async function handleRequest(context, watchlist, request, response) {
  const url = new URL(request.url ?? '/', 'http://miniapp.local');
  const route = url.pathname;
  const method = request.method ?? 'GET';
  const refresh = url.searchParams.get('refresh') === '1';

  if (method === 'GET' && route === '/widget') {
    const html = await readFile(path.join(context.pluginRoot, 'miniapp/client/index.html'));
    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': html.length,
    });
    response.end(html);
    return;
  }

  if (method === 'GET' && route === '/api/health') {
    sendJson(response, 200, { ok: true });
    return;
  }

  if (method === 'GET' && route === '/api/widget') {
    const city = safeCity(url.searchParams.get('city'));
    const column = url.searchParams.get('column') === 'tech' ? 'tech' : 'headlines';
    const codes = watchlist.list();

    const [weather, news, quotes] = await Promise.all([
      loadWeather(city, refresh).catch(() => null),
      loadNews(column, refresh).catch(() => ({ label: NEWS_FEEDS[column].label, items: [] })),
      fetchAllQuotes(codes, refresh),
    ]);

    sendJson(response, 200, {
      ok: true,
      city,
      column,
      watchlist: codes,
      weather,
      news,
      quotes,
      updatedAt: new Date().toISOString(),
    });
    return;
  }

  if (method === 'POST' && route === '/api/watchlist') {
    const body = await readBody(request);
    if (!body.ok) {
      sendJson(response, 400, { ok: false, error: 'invalid_body', message: '请求体不对' });
      return;
    }
    const action = body.body?.action === 'remove' ? 'remove' : 'add';
    const resolved = resolveInput(body.body?.code);
    if (!resolved) {
      sendJson(response, 400, {
        ok: false,
        error: 'invalid_code',
        message: '只认 6 位 A 股代码、sh/sz/bj 前缀代码，或常见指数名称',
      });
      return;
    }
    const codes = watchlist.list();
    if (action === 'add') {
      if (!codes.includes(resolved)) {
        if (codes.length >= MAX_WATCHLIST) {
          sendJson(response, 400, {
            ok: false,
            error: 'watchlist_full',
            message: `自选清单最多 ${MAX_WATCHLIST} 个，先移掉一个`,
          });
          return;
        }
        codes.push(resolved);
      }
    } else {
      const index = codes.indexOf(resolved);
      if (index >= 0) codes.splice(index, 1);
    }
    await watchlist.save(codes);
    sendJson(response, 200, { ok: true, watchlist: codes });
    return;
  }

  sendJson(response, 404, { ok: false, error: 'not_found', message: '接口不存在' });
}

/**
 * 取天气。同名的城市按上游顺序一个一个试，第一个成功的就用它。
 * @param {string} city
 * @param {boolean} refresh
 */
async function loadWeather(city, refresh) {
  const cached = weatherCache.get(city);
  if (!refresh && cached && Date.now() - cached.at < WEATHER_TTL) return cached.value;
  const candidates = await geocodeCity(city);
  for (const candidate of candidates) {
    try {
      const value = await fetchWeatherAt(candidate);
      weatherCache.set(city, { at: Date.now(), value });
      return value;
    } catch {
      /* 这个地点没取到就试下一个同名城市 */
    }
  }
  throw new Error('weather_unavailable');
}

/**
 * @param {any} context
 */
export async function start(context) {
  const watchlist = createWatchlistStore(context.dataDir, context);
  await watchlist.load();

  const server = http.createServer((request, response) => {
    handleRequest(context, watchlist, request, response).catch(() => {
      context.logger.warn('miniapp.request.failed', {});
      if (!response.headersSent) {
        sendJson(response, 500, { ok: false, error: 'internal', message: '服务内部异常' });
      } else {
        response.end();
      }
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', reject);
      resolve(undefined);
    });
  });
  context.logger.info('miniapp.runtime.listening', {});

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    quoteCache.clear();
    newsCache.clear();
    weatherCache.clear();
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve(undefined)));
    });
  };
  const onAbort = () => {
    void dispose();
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}
