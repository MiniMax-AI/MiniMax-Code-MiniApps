// @ts-check
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { join } from 'node:path';

/** @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext */
/** @typedef {import('./miniapp-api.js').MiniAppLifecycle} MiniAppLifecycle */

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

const INDICES = [
  { code: '000001', name: '上证指数', em: '1.000001', tx: 'sh000001', sina: 'sh000001' },
  { code: '399001', name: '深证成指', em: '0.399001', tx: 'sz399001', sina: 'sz399001' },
  { code: '399006', name: '创业板指', em: '0.399006', tx: 'sz399006', sina: 'sz399006' }
];

const WATCHLIST = [
  { code: '300750', name: '宁德时代', em: '0.300750', tx: 'sz300750', sina: 'sz300750', group: '核心持仓', focus: true },
  { code: '002594', name: '比亚迪', em: '0.002594', tx: 'sz002594', sina: 'sz002594', group: '核心持仓' },
  { code: '300014', name: '亿纬锂能', em: '0.300014', tx: 'sz300014', sina: 'sz300014', group: '产业链' },
  { code: '300274', name: '阳光电源', em: '0.300274', tx: 'sz300274', sina: 'sz300274', group: '产业链' },
  { code: '002460', name: '赣锋锂业', em: '0.002460', tx: 'sz002460', sina: 'sz002460', group: '产业链' },
  { code: '688599', name: '天合光能', em: '1.688599', tx: 'sh688599', sina: 'sh688599', group: '产业链' }
];

const ALL = INDICES.concat(WATCHLIST);
const EM_FIELDS = 'f1,f2,f3,f4,f5,f6,f8,f9,f10,f12,f13,f14,f15,f16,f17,f18,f20,f21,f23,f114,f115';
const CACHE_TTL_MS = 8000;
const REQUEST_TIMEOUT_MS = 12000;

function num(value) {
  if (value === null || value === undefined || value === '' || value === '-') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function httpRequestOnce(url, headers, family) {
  return new Promise(function (resolve, reject) {
    const request = httpsRequest(
      url,
      { method: 'GET', headers: headers, family: family, timeout: REQUEST_TIMEOUT_MS },
      function (response) {
        const chunks = [];
        response.on('data', function (chunk) {
          chunks.push(chunk);
        });
        response.on('end', function () {
          resolve({ status: response.statusCode || 0, body: Buffer.concat(chunks) });
        });
        response.on('error', reject);
      }
    );
    request.on('timeout', function () {
      request.destroy(new Error('request_timeout'));
    });
    request.on('error', function (error) {
      reject(error && error.cause && error.cause.code ? error.cause : error);
    });
    request.end();
  });
}

// Several mainland quote hosts resolve to IPv6 addresses that reset the connection,
// while the IPv4 path stays reliable, so IPv4 is tried first and the others are fallbacks.
async function httpGet(url, headers, encoding) {
  let lastError = null;
  const families = [4, 6, 0];
  for (const family of families) {
    try {
      const result = await httpRequestOnce(url, headers, family);
      if (result.status < 200 || result.status >= 300) {
        throw new Error('http_status_' + result.status);
      }
      if (!encoding) return result.body.toString('utf8');
      try {
        return new TextDecoder(encoding).decode(result.body);
      } catch (error) {
        return new TextDecoder('utf-8').decode(result.body);
      }
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error('request_failed');
}

function baseQuote(item) {
  return {
    code: item.code,
    name: item.name,
    group: item.group || '指数',
    focus: Boolean(item.focus),
    isIndex: !item.group,
    price: null,
    change: null,
    changePct: null,
    open: null,
    prevClose: null,
    high: null,
    low: null,
    volume: null,
    amount: null,
    turnover: null,
    volumeRatio: null,
    peTtm: null,
    peDynamic: null,
    peStatic: null,
    pb: null,
    marketCap: null,
    floatCap: null
  };
}

async function fetchEastmoney() {
  const secids = ALL.map(function (item) {
    return item.em;
  }).join(',');
  const url =
    'https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&secids=' + secids + '&fields=' + EM_FIELDS;
  const text = await httpGet(url, { 'User-Agent': UA, Referer: 'https://quote.eastmoney.com/' });
  const payload = JSON.parse(text);
  const rows =
    payload && payload.data && Array.isArray(payload.data.diff) ? payload.data.diff : [];
  if (!rows.length) throw new Error('empty_result');
  const byCode = new Map();
  rows.forEach(function (row) {
    byCode.set(String(row.f12), row);
  });
  const quotes = ALL.map(function (item) {
    const row = byCode.get(item.code);
    if (!row) return null;
    const quote = baseQuote(item);
    quote.name = row.f14 || quote.name;
    quote.price = num(row.f2);
    quote.change = num(row.f4);
    quote.changePct = num(row.f3);
    quote.open = num(row.f17);
    quote.prevClose = num(row.f18);
    quote.high = num(row.f15);
    quote.low = num(row.f16);
    quote.volume = num(row.f5);
    quote.amount = num(row.f6);
    quote.turnover = num(row.f8);
    quote.volumeRatio = num(row.f10);
    quote.peTtm = num(row.f115);
    quote.peDynamic = num(row.f9);
    quote.peStatic = num(row.f114);
    quote.pb = num(row.f23);
    quote.marketCap = num(row.f20);
    quote.floatCap = num(row.f21);
    return quote;
  }).filter(Boolean);
  if (!quotes.length) throw new Error('no_quotes');
  return { quotes: quotes, tradeTime: null };
}

async function fetchTencent() {
  const symbols = ALL.map(function (item) {
    return item.tx;
  }).join(',');
  const text = await httpGet('https://qt.gtimg.cn/q=' + symbols, { 'User-Agent': UA }, 'gbk');
  const rows = new Map();
  text.split(';').forEach(function (chunk) {
    const match = chunk.match(/v_([a-z]{2}[0-9]{6})="([^"]*)"/);
    if (!match) return;
    const parts = match[2].split('~');
    if (parts.length < 40) return;
    rows.set(match[1], parts);
  });
  const quotes = ALL.map(function (item) {
    const parts = rows.get(item.tx);
    if (!parts) return null;
    const quote = baseQuote(item);
    quote.name = parts[1] || quote.name;
    quote.price = num(parts[3]);
    quote.change = num(parts[31]);
    quote.changePct = num(parts[32]);
    quote.open = num(parts[5]);
    quote.prevClose = num(parts[4]);
    quote.high = num(parts[33]);
    quote.low = num(parts[34]);
    quote.volume = num(parts[36]);
    quote.amount = parts[37] ? num(parts[37]) * 10000 : null;
    quote.turnover = num(parts[38]);
    quote.volumeRatio = num(parts[49]);
    quote.peTtm = num(parts[39]);
    quote.peDynamic = num(parts[52]);
    quote.peStatic = num(parts[53]);
    quote.pb = num(parts[46]);
    quote.marketCap = parts[45] ? num(parts[45]) * 100000000 : null;
    quote.floatCap = parts[44] ? num(parts[44]) * 100000000 : null;
    return quote;
  }).filter(Boolean);
  if (!quotes.length) throw new Error('no_quotes');
  return { quotes: quotes, tradeTime: null };
}

async function fetchSina() {
  const list = ALL.map(function (item) {
    return item.sina;
  }).join(',');
  const text = await httpGet('https://hq.sinajs.cn/list=' + list, { 'User-Agent': UA, Referer: 'https://finance.sina.com.cn/' }, 'gb18030');
  const rows = new Map();
  text.split(';').forEach(function (chunk) {
    const match = chunk.match(/hq_str_([a-z]{2}[0-9]{6})="([^"]*)"/);
    if (!match) return;
    rows.set(match[1], match[2]);
  });
  const quotes = ALL.map(function (item) {
    const payload = rows.get(item.sina);
    if (!payload) return null;
    const parts = payload.split(',');
    if (parts.length < 10) return null;
    const quote = baseQuote(item);
    quote.name = parts[0] || quote.name;
    quote.open = num(parts[1]);
    quote.prevClose = num(parts[2]);
    quote.price = num(parts[3]);
    quote.high = num(parts[4]);
    quote.low = num(parts[5]);
    quote.volume = num(parts[8]);
    quote.amount = num(parts[9]);
    if (quote.price !== null && quote.prevClose) {
      quote.change = Number((quote.price - quote.prevClose).toFixed(2));
      quote.changePct = Number(((quote.change / quote.prevClose) * 100).toFixed(2));
    }
    return quote;
  }).filter(Boolean);
  if (!quotes.length) throw new Error('no_quotes');
  return { quotes: quotes, tradeTime: null };
}

const PROVIDERS = [
  { label: '东方财富 push2 实时行情', run: fetchEastmoney },
  { label: '腾讯财经行情', run: fetchTencent },
  { label: '新浪财经行情', run: fetchSina }
];

// A provider that just failed is skipped for a short while, so a rate-limited
// primary source does not make every refresh wait for its timeouts.
const PROVIDER_COOLDOWN_MS = 45000;
const providerState = new Map();

async function loadQuotes() {
  const failures = [];
  const now = Date.now();
  for (const provider of PROVIDERS) {
    const state = providerState.get(provider.label);
    if (state && now < state.cooldownUntil) {
      failures.push(provider.label + ': 冷却中（稍后重试）');
      continue;
    }
    try {
      const result = await provider.run();
      providerState.set(provider.label, { cooldownUntil: 0 });
      result.source = provider.label;
      result.quotes = result.quotes.map(function (quote) {
        if (!quote.isIndex) return quote;
        quote.peTtm = null;
        quote.peDynamic = null;
        quote.peStatic = null;
        quote.pb = null;
        return quote;
      });
      return result;
    } catch (error) {
      providerState.set(provider.label, { cooldownUntil: Date.now() + PROVIDER_COOLDOWN_MS });
      failures.push(provider.label + ': ' + (error && error.message ? error.message : 'unknown'));
    }
  }
  throw new Error(failures.join(' | '));
}

function formatLocal(date) {
  const pad = function (value) {
    return String(value).padStart(2, '0');
  };
  return (
    date.getFullYear() +
    '-' +
    pad(date.getMonth() + 1) +
    '-' +
    pad(date.getDate()) +
    ' ' +
    pad(date.getHours()) +
    ':' +
    pad(date.getMinutes()) +
    ':' +
    pad(date.getSeconds())
  );
}

export async function start(context) {
  const clientHtml = await readFile(join(context.pluginRoot, 'miniapp/client/index.html'), 'utf8');
  const snapshotPath = join(context.dataDir, 'quote-snapshot.json');
  const tempPath = join(context.dataDir, 'quote-snapshot.tmp');
  await mkdir(context.dataDir, { recursive: true });

  let cache = { at: 0, payload: null };
  let inflight = null;

  async function persist(payload) {
    await writeFile(tempPath, JSON.stringify(payload), 'utf8');
    await rename(tempPath, snapshotPath);
  }

  async function getSnapshot(force) {
    const now = Date.now();
    if (!force && cache.payload && now - cache.at < CACHE_TTL_MS) return cache.payload;
    if (inflight) return inflight;
    inflight = (async function () {
      try {
        const result = await loadQuotes();
        const payload = {
          updatedAt: new Date().toISOString(),
          updatedAtLocal: formatLocal(new Date()),
          source: result.source,
          quotes: result.quotes
        };
        cache = { at: Date.now(), payload: payload };
        try {
          await persist(payload);
        } catch (error) {
          context.logger.warn('miniapp.quote.snapshot_write_failed');
        }
        return payload;
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  }

  const server = createServer(function (request, response) {
    const url = new URL(request.url || '/', 'http://miniapp.local');
    if (request.method === 'GET' && (url.pathname === '/board' || url.pathname === '/')) {
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store'
      });
      response.end(clientHtml);
      return;
    }
    if (request.method === 'GET' && url.pathname === '/api/quotes') {
      getSnapshot(false).then(
        function (payload) {
          response.writeHead(200, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store'
          });
          response.end(JSON.stringify(payload));
        },
        function (error) {
          response.writeHead(503, { 'content-type': 'application/json; charset=utf-8' });
          response.end(
            JSON.stringify({
              error: 'quote_unavailable',
              message: error && error.message ? error.message : String(error)
            })
          );
        }
      );
      return;
    }
    response.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify({ error: 'not_found' }));
  });

  await new Promise(function (resolve, reject) {
    const onError = function (error) {
      reject(error);
    };
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, function () {
      server.off('error', onError);
      resolve();
    });
  });
  context.logger.info('miniapp.runtime.listening');

  let disposal;
  const dispose = function () {
    if (disposal) return disposal;
    context.signal.removeEventListener('abort', onAbort);
    disposal = new Promise(function (resolve, reject) {
      server.close(function (error) {
        if (error) reject(error);
        else resolve();
      });
    });
    return disposal;
  };
  const onAbort = function () {
    void dispose().catch(function () {
      return undefined;
    });
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose: dispose };
}
