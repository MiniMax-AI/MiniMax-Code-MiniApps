import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const HJ_BASE = 'https://api2.huangjinetf.com/asset/api';
const HJ_HEADERS = { 'Content-Type': 'application/json; charset=utf-8', Accept: 'application/json', 'User-Agent': UA };
const EM_HEADERS = { 'User-Agent': UA, Referer: 'https://quote.eastmoney.com/' };
const SINA_HEADERS = { 'User-Agent': UA, Referer: 'https://finance.sina.com.cn/' };
const SECID_RE = /^\d{1,10}$/;
const CODE_RE = /^[A-Za-z0-9.]{1,20}$/;
const KIND_SET = new Set(['A股', '美股', '港股', 'ETF', '指数']);
const DETAIL_KINDS = new Set(['A股', '美股', '港股', 'ETF', '指数', '暗盘']);
const K_PERIODS = new Set(['day', 'week', 'month']);
const MIN_PERIODS = new Set(['5', '15', '30', '60']);
const RANKING_PATHS = { heat: 'StockHeatTop', pick: 'StockPickTop', limitUp: 'StockLimitUpTop', limitDown: 'StockLimitDownTop' };
const CLIENT_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/dashboard': ['index.html', 'text/html; charset=utf-8'],
  '/app.css': ['styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function toNum(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v !== '' && v !== '-') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function parseEastTime(s) {
  if (!s) return null;
  const str = String(s);
  const iso = /[zZ]$|[+-]\d{2}:?\d{2}$/.test(str) ? str : str + '+08:00';
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
}

function kindForSearch(code, assetType) {
  if (assetType === 2) return '指数';
  if (assetType === 3) return /^\d{6}$/.test(code) && /^(5|1[568])/.test(code) ? 'ETF' : null;
  if (assetType === 1) {
    if (/^\d{6}$/.test(code)) return 'A股';
    if (/^\d{5}$/.test(code)) return '港股';
    if (/^[A-Za-z][A-Za-z.\-]{0,9}$/.test(code)) return '美股';
  }
  return null;
}

function validStoredItem(it) {
  return Boolean(it) && typeof it === 'object'
    && typeof it.secid === 'string' && SECID_RE.test(it.secid)
    && typeof it.code === 'string' && CODE_RE.test(it.code)
    && typeof it.name === 'string' && it.name.length > 0 && it.name.length <= 60
    && typeof it.kind === 'string' && KIND_SET.has(it.kind);
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(JSON.stringify(payload));
}

function mapHjQuote(d, kind) {
  const secid = String(d.symbolId || '');
  const marketCode = String(d.marketCode || '');
  const resolvedKind = KIND_SET.has(kind) ? kind : marketCode === 'US' ? '美股' : marketCode === 'HK' ? '港股' : 'A股';
  const ts = parseEastTime(d.quoteTime);
  return {
    secid,
    code: String(d.code || ''),
    name: String(d.name || ''),
    kind: resolvedKind,
    price: toNum(d.price),
    pct: toNum(d.changePercent),
    change: toNum(d.changeAmount),
    volume: toNum(d.volume),
    amount: toNum(d.amount),
    turnover: toNum(d.turnoverRate),
    high: toNum(d.high),
    low: toNum(d.low),
    open: toNum(d.open),
    prevClose: toNum(d.previousClose),
    marketCap: null,
    industry: null,
    ts,
  };
}

export async function start(context) {
  const dataDir = context.dataDir;
  const clientDir = join(context.pluginRoot, 'miniapp', 'client');
  const watchPath = join(dataDir, 'watchlist.json');
  await mkdir(dataDir, { recursive: true });

  let tmpSeq = 0;
  let watchLock = Promise.resolve();
  let disposed = false;
  const cache = new Map();
  const eastSecidCache = new Map();
  const activeControllers = new Set();

  function withWatchLock(task) {
    const run = watchLock.then(task, task);
    watchLock = run.catch(() => undefined);
    return run;
  }

  async function readWatch() {
    let text;
    try {
      text = await readFile(watchPath, 'utf8');
    } catch (err) {
      if (err && err.code === 'ENOENT') return { items: [] };
      throw new HttpError(500, '读取自选数据失败');
    }
    let obj;
    try {
      obj = JSON.parse(text);
    } catch {
      throw new HttpError(500, '自选数据文件损坏，已保留原文件未覆盖');
    }
    if (!obj || !Array.isArray(obj.items)) {
      throw new HttpError(500, '自选数据格式异常，已保留原文件未覆盖');
    }
    if (obj.items.every(validStoredItem)) return { items: obj.items };
    const migrated = [];
    let complete = true;
    for (const it of obj.items) {
      if (validStoredItem(it)) {
        migrated.push(it);
        continue;
      }
      if (!it || typeof it !== 'object') continue;
      const code = String(it.code || '').trim();
      const name = String(it.name || '').trim();
      const kind = String(it.kind || '');
      if (!code || !name || !KIND_SET.has(kind)) continue;
      try {
        const found = await searchSymbols(code);
        const hit = found.find((x) => x.code.toLowerCase() === code.toLowerCase() && x.kind === kind)
          || found.find((x) => x.code.toLowerCase() === code.toLowerCase());
        if (hit) {
          migrated.push({
            secid: hit.secid, code: hit.code, name: hit.name || name, kind: hit.kind,
            addedAt: it.addedAt || new Date().toISOString(),
          });
        }
      } catch {
        complete = false;
      }
    }
    if (complete) {
      try { await writeWatch({ items: migrated }); } catch { /* 迁移写盘失败时仍返回内存结果 */ }
    }
    return { items: migrated };
  }

  async function writeWatch(obj) {
    const tmp = watchPath + '.' + process.pid + '.' + (++tmpSeq) + '.tmp';
    await writeFile(tmp, JSON.stringify({ items: obj.items }, null, 2), 'utf8');
    await rename(tmp, watchPath);
  }

  async function cached(key, ttl, loader) {
    const now = Date.now();
    const hit = cache.get(key);
    if (hit && now - hit.at < ttl) return hit.value;
    const value = await loader();
    cache.set(key, { at: Date.now(), value });
    if (cache.size > 320) {
      for (const [k, v] of cache) {
        if (Date.now() - v.at > 300000) cache.delete(k);
      }
    }
    return value;
  }

  async function requestRaw(url, headers, timeoutMs = 9000, init = null) {
    const ctl = new AbortController();
    activeControllers.add(ctl);
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const opts = { headers, signal: ctl.signal };
      if (init && init.method) opts.method = init.method;
      if (init && init.body !== undefined) {
        opts.method = (init && init.method) || 'POST';
        opts.body = JSON.stringify(init.body);
      }
      const res = await fetch(url, opts);
      if (!res.ok) throw new HttpError(502, '行情数据源返回 HTTP ' + res.status);
      return Buffer.from(await res.arrayBuffer());
    } catch (err) {
      if (err instanceof HttpError) throw err;
      if (err && err.name === 'AbortError') throw new HttpError(504, '行情数据源响应超时，请稍后重试');
      throw new HttpError(502, '行情数据源暂不可用，请稍后重试');
    } finally {
      clearTimeout(timer);
      activeControllers.delete(ctl);
    }
  }

  async function requestJson(url, headers, timeoutMs = 10000, init = null) {
    const buf = await requestRaw(url, headers, timeoutMs, init);
    try {
      return JSON.parse(buf.toString('utf8'));
    } catch {
      throw new HttpError(502, '行情数据源返回了无法解析的内容');
    }
  }

  async function hjJson(path, timeoutMs = 10000) {
    const obj = await requestJson(HJ_BASE + path, HJ_HEADERS, timeoutMs);
    if (obj && obj.code === 200) return obj.data;
    if (obj && obj.code === 401) throw new HttpError(502, '该行情接口需要登录后才能使用');
    const msg = obj && obj.message ? String(obj.message).slice(0, 60) : '未知错误';
    throw new HttpError(502, '行情数据源返回错误：' + msg);
  }

  async function hjPostJson(path, body, timeoutMs = 12000) {
    const obj = await requestJson(HJ_BASE + path, HJ_HEADERS, timeoutMs, { method: 'POST', body });
    if (obj && obj.code === 200) return obj.data;
    if (obj && obj.code === 401) throw new HttpError(502, '该行情接口需要登录后才能使用');
    const msg = obj && obj.message ? String(obj.message).slice(0, 60) : '未知错误';
    throw new HttpError(502, '行情数据源返回错误：' + msg);
  }

  function itemFromQuery(params) {
    const secid = String(params.get('secid') || '').trim();
    const code = String(params.get('code') || '').trim();
    const kind = String(params.get('kind') || '').trim();
    const name = String(params.get('name') || '').trim().slice(0, 60);
    if (!SECID_RE.test(secid) || !DETAIL_KINDS.has(kind)) throw new HttpError(400, '标的参数无效');
    if (code && !CODE_RE.test(code)) throw new HttpError(400, '标的代码无效');
    if (kind === 'ETF' && !/^\d{6}$/.test(code)) throw new HttpError(400, 'ETF 需要提供代码');
    return { secid, code, kind, name };
  }

  function parseItemInput(obj) {
    const secid = String(obj && obj.secid || '').trim();
    const code = String(obj && obj.code || '').trim().slice(0, 20);
    const kind = obj && obj.kind;
    const name = String(obj && obj.name || '').trim().slice(0, 60);
    if (!SECID_RE.test(secid) || !code || !CODE_RE.test(code) || !KIND_SET.has(kind)) throw new HttpError(400, '标的参数无效');
    if (kind === 'ETF' && !/^\d{6}$/.test(code)) throw new HttpError(400, 'ETF 代码无效');
    return { secid, code, kind, name };
  }

  // ---------- Quotes ----------
  async function fetchSinaHqMap(symbols) {
    const url = 'https://hq.sinajs.cn/list=' + symbols.join(',');
    const buf = await requestRaw(url, SINA_HEADERS, 8000);
    const text = new TextDecoder('gbk').decode(buf);
    const map = new Map();
    for (const line of text.split('\n')) {
      const m = /hq_str_([a-z]{2}\d{6})="([^"]*)"/.exec(line);
      if (m) map.set(m[1], m[2]);
    }
    return map;
  }

  async function fetchSinaEtfQuote(item) {
    const symbol = (item.code.startsWith('5') ? 'sh' : 'sz') + item.code;
    const map = await cached('sina-hq:' + symbol, 3000, () => fetchSinaHqMap([symbol]));
    const raw = map.get(symbol);
    if (!raw) throw new HttpError(404, '未找到该 ETF 行情');
    const f = raw.split(',');
    const open = toNum(f[1]);
    const prevClose = toNum(f[2]);
    let price = toNum(f[3]);
    if (price == null) throw new HttpError(404, '未找到该 ETF 行情');
    if (price === 0 && prevClose) price = prevClose;
    const change = prevClose ? +(price - prevClose).toFixed(4) : null;
    const pct = prevClose ? +(((price - prevClose) / prevClose) * 100).toFixed(4) : null;
    const date = f[30] || '';
    const time = f[31] || '';
    const ts = date && time ? Date.parse(date + 'T' + time + '+08:00') : null;
    return {
      secid: item.secid,
      code: item.code,
      name: f[0] || item.name || '',
      kind: 'ETF',
      price,
      pct,
      change,
      volume: toNum(f[8]),
      amount: toNum(f[9]),
      turnover: null,
      high: toNum(f[4]),
      low: toNum(f[5]),
      open,
      prevClose,
      marketCap: null,
      industry: null,
      ts: Number.isFinite(ts) ? ts : null,
    };
  }

  async function fetchOneQuote(item) {
    const key = 'quote:' + item.kind + ':' + item.secid;
    return cached(key, 3000, async () => {
      if (item.kind === 'ETF') return fetchSinaEtfQuote(item);
      if (item.kind === '暗盘') return fetchDarkQuote(item);
      const base = item.kind === '指数' ? '/IndexDetail/' : '/StockDetail/';
      const d = await hjJson(base + encodeURIComponent(item.secid) + '/quote', 9000);
      if (!d || typeof d !== 'object') throw new HttpError(404, '未找到该标的行情');
      const quote = mapHjQuote(d, item.kind);
      if (!quote.code && item.code) quote.code = item.code;
      if (!quote.secid) quote.secid = item.secid;
      return quote;
    });
  }

  async function fetchManyQuotes(items) {
    const out = new Array(items.length).fill(null);
    const errors = [];
    let cursor = 0;
    async function worker() {
      while (cursor < items.length) {
        const i = cursor++;
        try {
          out[i] = await fetchOneQuote(items[i]);
        } catch (err) {
          errors.push(err);
        }
      }
    }
    const workers = [];
    for (let i = 0; i < Math.min(4, items.length); i++) workers.push(worker());
    await Promise.all(workers);
    const quotes = out.filter(Boolean);
    if (!quotes.length && items.length) {
      const err = errors[0];
      throw err instanceof HttpError ? err : new HttpError(502, '行情暂不可用，请稍后重试');
    }
    return quotes;
  }

  // ---------- Overview ----------
  async function fetchHjIndices(market) {
    const mt = market === 'cn' ? 'CN' : 'US';
    return cached('hj-index:' + market, 6000, async () => {
      const d = await hjJson('/Symbol/indexes?MarketType=' + mt + '&PageIndex=1&PageSize=12', 9000);
      const items = d && Array.isArray(d.items) ? d.items : [];
      if (!items.length) throw new HttpError(502, '指数行情暂不可用');
      return items.map((it) => {
        const lp = it.latestPrice && typeof it.latestPrice === 'object' ? it.latestPrice : {};
        const price = toNum(lp.latestPrice != null ? lp.latestPrice : it.price);
        const pct = toNum(lp.chgRate != null ? lp.chgRate : it.chgRate);
        const change = toNum(lp.change != null ? lp.change : lp.changeAmount);
        return {
          secid: String(it.symbolId || ''),
          code: String(it.code || ''),
          name: String(it.shortName || it.name || ''),
          price,
          pct,
          change,
        };
      }).filter((r) => r.name);
    });
  }

  async function fetchDistribution(market) {
    return cached('hj-dist:' + market, 15000, async () => {
      const d = await hjJson('/Market/StockChangeCount?market=' + market, 9000);
      const buckets = (d && Array.isArray(d.changeCount) ? d.changeCount : []).map((b) => ({
        name: String(b.name || ''),
        count: toNum(b.count) || 0,
      }));
      let up = 0, down = 0, flat = 0;
      for (const b of buckets) {
        const n = b.name.trim();
        if (n === '0' || n === '0%') flat += b.count;
        else if (n.startsWith('<') || n.startsWith('-')) down += b.count;
        else up += b.count;
      }
      return {
        date: d && d.date ? String(d.date).slice(0, 10) : null,
        isClosed: Boolean(d && d.isClosed),
        buckets,
        limitUpCount: toNum(d && d.limitUpCount) || 0,
        limitDownCount: toNum(d && d.limitDownCount) || 0,
        up,
        down,
        flat,
      };
    });
  }

  async function fetchRanking(kind) {
    const rankingPath = RANKING_PATHS[kind];
    if (!rankingPath) throw new HttpError(400, '不支持的榜单');
    return cached('hj-rank:' + kind, 15000, async () => {
      const d = await hjJson('/Market/' + rankingPath + '?pageIndex=1&pageSize=10', 9000);
      const items = d && Array.isArray(d.items) ? d.items : [];
      return items.map((it) => ({
        secid: String(it.symbolId || ''),
        code: String(it.code || ''),
        name: String(it.shortName || ''),
        kind: 'A股',
        price: toNum(it.price),
        pct: toNum(it.changeRate),
        amount: toNum(it.amount),
        turnover: toNum(it.turnoverRate),
        industry: it.sectorName ? String(it.sectorName) : null,
        limitStreak: toNum(it.limitStreak) || 0,
      })).filter((r) => SECID_RE.test(r.secid) && r.name);
    });
  }

  async function buildOverview(market) {
    if (market === 'cn') {
      const [indices, distribution, heat, pick, limitUp, limitDown] = await Promise.all([
        fetchHjIndices('cn'), fetchDistribution('cn'),
        fetchRanking('heat'), fetchRanking('pick'), fetchRanking('limitUp'), fetchRanking('limitDown'),
      ]);
      return {
        market: 'cn', indices: indices.slice(0, 4), distribution,
        rankings: { heat, pick, limitUp, limitDown },
        status: cnStatus(), updatedAt: new Date().toISOString(),
      };
    }
    if (market === 'us') {
      const [indices, distribution] = await Promise.all([fetchHjIndices('us'), fetchDistribution('us')]);
      return {
        market: 'us', indices: indices.slice(0, 4), distribution, rankings: {},
        status: usStatus(), updatedAt: new Date().toISOString(),
      };
    }
    throw new HttpError(400, '不支持的市场');
  }

  // ---------- Kline / Intraday ----------
  async function fetchHjKline(item, period) {
    return cached('hjk:' + item.kind + ':' + item.secid + ':' + period, 30000, async () => {
      const base = item.kind === '指数' ? '/IndexDetail/' : '/StockDetail/';
      const d = await hjJson(base + encodeURIComponent(item.secid) + '/kline?period=' + period + '&limit=200', 12000);
      const rawBars = d && Array.isArray(d.bars) ? d.bars : [];
      const bars = [];
      for (const b of rawBars) {
        const t = String(b.tradeDate || '').slice(0, 10);
        const o = toNum(b.open), h = toNum(b.high), l = toNum(b.low), c = toNum(b.close);
        if (!t || [o, h, l, c].some((v) => v == null)) continue;
        bars.push({ t, o, h, l, c, v: toNum(b.volume), a: toNum(b.amount), pct: toNum(b.changePercent) });
      }
      if (!bars.length) throw new HttpError(404, '暂无该周期的 K 线数据');
      return { secid: item.secid, period, name: String(d.name || ''), code: String(d.code || item.code || ''), bars };
    });
  }

  async function fetchSinaDailyBars(code) {
    const symbol = (code.startsWith('5') ? 'sh' : 'sz') + code;
    return cached('sina-daily:' + symbol, 60000, async () => {
      const url = 'https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData?symbol=' + symbol + '&scale=240&ma=no&datalen=1000';
      const rows = await requestJson(url, SINA_HEADERS, 12000);
      if (!Array.isArray(rows) || rows.length === 0) throw new HttpError(404, '暂无该周期的 K 线数据');
      const bars = [];
      for (const r of rows) {
        const t = String(r.day || '').slice(0, 10);
        const o = toNum(r.open), h = toNum(r.high), l = toNum(r.low), c = toNum(r.close);
        if (!t || [o, h, l, c].some((v) => v == null)) continue;
        bars.push({ t, o, h, l, c, v: toNum(r.volume), a: null, pct: null });
      }
      for (let i = 1; i < bars.length; i++) {
        const prev = bars[i - 1].c;
        bars[i].pct = prev ? ((bars[i].c - prev) / prev) * 100 : null;
      }
      if (!bars.length) throw new HttpError(404, '暂无该周期的 K 线数据');
      return bars;
    });
  }

  function aggregateBars(daily, mode) {
    const groups = new Map();
    for (const b of daily) {
      const parts = b.t.split('-').map(Number);
      let key;
      if (mode === 'week') {
        const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
        const dow = dt.getUTCDay() || 7;
        dt.setUTCDate(dt.getUTCDate() - dow + 1);
        key = dt.toISOString().slice(0, 10);
      } else {
        key = b.t.slice(0, 7) + '-01';
      }
      const g = groups.get(key);
      if (!g) {
        groups.set(key, { t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v || 0, a: null, pct: null });
      } else {
        g.h = Math.max(g.h, b.h);
        g.l = Math.min(g.l, b.l);
        g.c = b.c;
        g.v = (g.v || 0) + (b.v || 0);
        g.t = b.t;
      }
    }
    const list = Array.from(groups.values());
    for (let i = 1; i < list.length; i++) {
      const prev = list[i - 1].c;
      list[i].pct = prev ? ((list[i].c - prev) / prev) * 100 : null;
    }
    return list;
  }

  async function fetchEtfKline(item, period) {
    return cached('etfk:' + item.code + ':' + period, 60000, async () => {
      const daily = await fetchSinaDailyBars(item.code);
      const bars = (period === 'day' ? daily : aggregateBars(daily, period)).slice(-200);
      if (!bars.length) throw new HttpError(404, '暂无该周期的 K 线数据');
      return { secid: item.secid, period, name: item.name || '', code: item.code, bars };
    });
  }

  async function fetchEtfIntraday(item) {
    const symbol = (item.code.startsWith('5') ? 'sh' : 'sz') + item.code;
    return cached('sina-intra:' + symbol, 12000, async () => {
      const url = 'https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData?symbol=' + symbol + '&scale=1&ma=no&datalen=250';
      const rows = await requestJson(url, SINA_HEADERS, 10000);
      if (!Array.isArray(rows) || rows.length === 0) throw new HttpError(404, '暂无该标的的分时数据');
      const dates = rows.map((r) => String(r.day || '').slice(0, 10)).filter(Boolean);
      const lastDate = dates[dates.length - 1];
      const today = rows.filter((r) => String(r.day || '').startsWith(lastDate));
      let cumVol = 0, cumAmt = 0;
      const points = [];
      for (const r of today) {
        const p = toNum(r.close);
        if (p == null) continue;
        const vol = toNum(r.volume) || 0;
        const amt = toNum(r.amount) || 0;
        cumVol += vol;
        cumAmt += amt;
        const avg = cumVol > 0 && cumAmt > 0 ? cumAmt / cumVol : null;
        points.push({ t: String(r.day || '').slice(11, 16), dt: String(r.day || ''), p, avg, v: vol, a: amt });
      }
      if (!points.length) throw new HttpError(404, '暂无该标的的分时数据');
      let preClose = null;
      try {
        const quote = await fetchOneQuote(item);
        preClose = quote.prevClose;
      } catch { /* ignore */ }
      if (preClose == null) {
        try {
          const daily = await fetchSinaDailyBars(item.code);
          const idx = daily.findIndex((b) => b.t === lastDate);
          if (idx > 0) preClose = daily[idx - 1].c;
        } catch { /* ignore */ }
      }
      return { secid: item.secid, period: 'intraday', name: item.name || '', code: item.code, date: lastDate, preClose, points };
    });
  }

  async function fetchHjIntraday(item) {
    return cached('hj-intra:' + item.kind + ':' + item.secid, 12000, async () => {
      const base = item.kind === '指数' ? '/IndexDetail/' : '/StockDetail/';
      const d = await hjJson(base + encodeURIComponent(item.secid) + '/intraday?days=1', 12000);
      const sessions = d && Array.isArray(d.sessions) ? d.sessions : [];
      let session = null;
      for (let i = sessions.length - 1; i >= 0; i--) {
        if (sessions[i] && Array.isArray(sessions[i].points) && sessions[i].points.length) {
          session = sessions[i];
          break;
        }
      }
      if (!session) throw new HttpError(404, '暂无该标的的分时数据');
      const points = [];
      let prevCumVol = 0;
      let prevCumAmt = 0;
      for (let i = 0; i < session.points.length; i++) {
        const pt = session.points[i];
        const p = toNum(pt.price);
        if (p == null) continue;
        const dt = String(pt.time || '');
        const t = dt.slice(11, 16);
        if (item.kind === '指数') {
          const cumVol = toNum(pt.cumulativeVolume);
          let v = toNum(pt.volume);
          if (cumVol != null) {
            const delta = i === 0 ? cumVol : Math.max(0, cumVol - prevCumVol);
            if (v == null || (v === 0 && delta > 0)) v = delta;
            prevCumVol = cumVol;
          }
          points.push({ t, dt, p, avg: null, v: v == null ? null : Math.max(0, v), a: null });
        } else if (item.kind === '美股') {
          // 美股分时的 volume / amount 已是每分钟值，不是累计；averagePrice 接口为空
          points.push({ t, dt, p, avg: toNum(pt.averagePrice), v: toNum(pt.volume), a: toNum(pt.amount) });
        } else {
          // A股 / 港股的 volume、amount 为当日累计值，这里换算成每分钟增量
          const cumVol = toNum(pt.volume);
          const cumAmt = toNum(pt.amount);
          let v = null;
          let a = null;
          if (cumVol != null) {
            v = i === 0 ? cumVol : Math.max(0, cumVol - prevCumVol);
            prevCumVol = cumVol;
          }
          if (cumAmt != null) {
            a = i === 0 ? cumAmt : Math.max(0, cumAmt - prevCumAmt);
            prevCumAmt = cumAmt;
          }
          points.push({ t, dt, p, avg: toNum(pt.averagePrice), v, a });
        }
      }
      if (!points.length) throw new HttpError(404, '暂无该标的的分时数据');
      while (points.length > 1) {
        const last = points[points.length - 1];
        const prev = points[points.length - 2];
        if (last.p === prev.p && (last.v == null || last.v === 0) && (last.a == null || last.a === 0)) points.pop();
        else break;
      }
      const tradeDate = String(session.tradeDate || points[0].dt || '').slice(0, 10);
      return {
        secid: item.secid, period: 'intraday', name: String(d.name || ''), code: String(d.code || item.code || ''),
        date: tradeDate, preClose: toNum(session.previousClose), points,
      };
    });
  }

  function eastSecidQuick(item) {
    if (item.kind === 'A股' && /^\d{6}$/.test(item.code)) return (/^(6|9)/.test(item.code) ? '1.' : '0.') + item.code;
    if (item.kind === 'ETF' && /^\d{6}$/.test(item.code)) return (item.code.startsWith('5') ? '1.' : '0.') + item.code;
    if (item.kind === '港股' && /^\d{5}$/.test(item.code)) return '116.' + item.code;
    return null;
  }

  async function resolveEastSecid(item) {
    const quick = eastSecidQuick(item);
    if (quick) return quick;
    const key = item.kind + ':' + item.code;
    if (eastSecidCache.has(key)) return eastSecidCache.get(key);
    const token = 'D43BF722C8E33BDC906FB84D85E326E8';
    const url = 'https://searchapi.eastmoney.com/api/suggest/get?input=' + encodeURIComponent(item.code) + '&type=14&token=' + token + '&count=10';
    const json = await cached('emsuggest:' + item.code.toUpperCase(), 3600000, () => requestJson(url, EM_HEADERS, 8000));
    const list = json && json.QuotationCodeTable && Array.isArray(json.QuotationCodeTable.Data) ? json.QuotationCodeTable.Data : [];
    const want = item.kind === '美股' ? 'UsStock' : item.kind === '指数' ? 'Index' : null;
    const found = list.find((x) => x && String(x.Code || '').toUpperCase() === item.code.toUpperCase() && x.QuoteID && (!want || x.Classify === want));
    if (!found) throw new HttpError(404, '暂无该周期的分钟数据');
    eastSecidCache.set(key, found.QuoteID);
    return found.QuoteID;
  }

  async function fetchEastMinuteKline(item, period) {
    return cached('em-min:' + item.kind + ':' + item.secid + ':' + period, 30000, async () => {
      const eastSecid = await resolveEastSecid(item);
      const url = 'https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=' + eastSecid
        + '&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61'
        + '&klt=' + period + '&fqt=1&end=20500101&lmt=240';
      const json = await requestJson(url, EM_HEADERS, 12000);
      const d = json && json.data;
      const klines = d && Array.isArray(d.klines) ? d.klines : [];
      if (!klines.length) throw new HttpError(404, '暂无该周期的 K 线数据');
      const bars = [];
      for (const line of klines) {
        const p = String(line).split(',');
        const o = toNum(p[1]), c = toNum(p[2]), h = toNum(p[3]), l = toNum(p[4]);
        if ([o, h, l, c].some((v) => v == null)) continue;
        bars.push({ t: p[0], o, h, l, c, v: toNum(p[5]), a: toNum(p[6]), pct: toNum(p[8]) });
      }
      if (!bars.length) throw new HttpError(404, '暂无该周期的 K 线数据');
      return { secid: item.secid, period, name: item.name || String(d.name || ''), code: item.code, bars };
    });
  }

  async function fetchKline(item, period) {
    if (item.kind === '暗盘') return fetchDarkKline(item, period);
    if (period === 'intraday') return item.kind === 'ETF' ? fetchEtfIntraday(item) : fetchHjIntraday(item);
    if (K_PERIODS.has(period)) return item.kind === 'ETF' ? fetchEtfKline(item, period) : fetchHjKline(item, period);
    if (MIN_PERIODS.has(period)) return fetchEastMinuteKline(item, period);
    throw new HttpError(400, '不支持的 K 线周期');
  }

  // ---------- News / AI context ----------
  function stripHtml(s) {
    return String(s || '')
      .replace(/<[^>]*>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function newsKeyword(name, code) {
    let k = String(name || '').trim();
    if (k) k = k.replace(/-[A-Za-z]{1,3}$/, '').trim();
    if (!k) k = String(code || '').trim();
    return k.slice(0, 40);
  }

  async function fetchStockNews(keyword, code, kind) {
    const key = 'news:' + keyword + ':' + code + ':' + kind;
    return cached(key, 300000, async () => {
      const body = {
        uid: '', keyword, type: ['cmsArticleWebOld'], client: 'web', clientType: 'web', clientVersion: 'curr',
        param: { cmsArticleWebOld: { searchScope: 'default', sort: 'default', pageIndex: 1, pageSize: 6, preTag: '', postTag: '' } },
      };
      const url = 'https://search-api-web.eastmoney.com/search/jsonp?cb=cb&param=' + encodeURIComponent(JSON.stringify(body));
      const buf = await requestRaw(url, { 'User-Agent': UA, Referer: 'https://so.eastmoney.com/' }, 9000);
      const text = buf.toString('utf8');
      const s = text.indexOf('(');
      const e = text.lastIndexOf(')');
      let root = null;
      if (s >= 0 && e > s) {
        try { root = JSON.parse(text.slice(s + 1, e)); } catch { root = null; }
      }
      const arr = root && root.result && Array.isArray(root.result.cmsArticleWebOld) ? root.result.cmsArticleWebOld : [];
      const cutoff = Date.now() - 30 * 24 * 3600 * 1000;
      const news = [];
      for (const el of arr) {
        if (!el || typeof el !== 'object') continue;
        const title = stripHtml(el.title).slice(0, 80);
        if (!title) continue;
        const date = String(el.date || '');
        const ts = Date.parse(date.replace(' ', 'T') + '+08:00');
        if (Number.isFinite(ts) && ts < cutoff) continue;
        news.push({
          type: 'news', date, title,
          media: stripHtml(el.mediaName).slice(0, 24),
          url: String(el.url || ''),
          snippet: stripHtml(el.content).slice(0, 140),
        });
      }
      news.sort((a, b) => String(b.date).localeCompare(String(a.date)));
      let announcements = [];
      if (kind === 'A股' && /^\d{6}$/.test(code)) {
        try {
          const au = 'https://np-anotice-stock.eastmoney.com/api/security/ann?sr=-1&page_size=4&page_index=1&ann_type=A&client_source=web&stock_list=' + encodeURIComponent(code) + '&f_node=0&s_node=0';
          const aj = await requestJson(au, { 'User-Agent': UA, Referer: 'https://data.eastmoney.com/' }, 9000);
          const list = aj && aj.data && Array.isArray(aj.data.list) ? aj.data.list : [];
          announcements = list.slice(0, 4).map((a) => ({
            type: 'announcement',
            date: String(a.notice_date || '').slice(0, 10),
            title: stripHtml(a.title).slice(0, 80),
            media: '公告',
            url: a.art_code ? 'https://data.eastmoney.com/notices/detail/' + code + '/' + a.art_code + '.html' : '',
            snippet: '',
          })).filter((x) => x.title);
        } catch { /* 公告失败只返回新闻 */ }
      }
      return announcements.concat(news)
        .sort((a, b) => String(b.date).localeCompare(String(a.date)))
        .filter((x, i, list) => list.findIndex((y) => y.title === x.title) === i)
        .slice(0, 6);
    });
  }

  async function fetchFlashNews(limit) {
    const lim = Math.max(5, Math.min(30, limit || 20));
    return cached('flash:' + lim, 120000, async () => {
      const url = 'https://newsapi.eastmoney.com/kuaixun/v1/getlist_102_ajaxResult_50_1_.html';
      const buf = await requestRaw(url, { 'User-Agent': UA, Referer: 'https://kuaixun.eastmoney.com/' }, 9000);
      const text = buf.toString('utf8');
      const s = text.indexOf('{');
      const e = text.lastIndexOf('}');
      let root = null;
      if (s >= 0 && e > s) {
        try { root = JSON.parse(text.slice(s, e + 1)); } catch { root = null; }
      }
      const list = root && Array.isArray(root.LivesList) ? root.LivesList : [];
      return list.slice(0, lim).map((it) => ({
        id: String(it.id || it.newsid || ''),
        title: stripHtml(it.title || it.simtitle).slice(0, 90),
        digest: stripHtml(it.digest || it.simdigest).slice(0, 220),
        url: String(it.url_w || it.url_unique || it.url_m || ''),
        time: String(it.showtime || it.ordertime || ''),
      })).filter((x) => x.title);
    });
  }

  function fundflowEligibleKind(kind) {
    return kind === 'A股' || kind === '美股' || kind === '港股';
  }

  function smaLast(values, period) {
    if (values.length < period) return null;
    let sum = 0;
    for (let i = values.length - period; i < values.length; i++) sum += values[i];
    return Number((sum / period).toFixed(4));
  }

  function computeIndicatorsForAi(bars) {
    const closes = bars.map((b) => b.c).filter((v) => typeof v === 'number');
    const n = closes.length;
    if (!n) return null;
    const ema = (period) => {
      const k = 2 / (period + 1);
      const out = [];
      let prev = closes[0];
      for (let i = 0; i < n; i++) {
        prev = i === 0 ? closes[i] : closes[i] * k + prev * (1 - k);
        out.push(prev);
      }
      return out;
    };
    let macd = null;
    let rsi14 = null;
    let boll = null;
    if (n >= 26) {
      const e12 = ema(12);
      const e26 = ema(26);
      const dif = closes.map((_, i) => e12[i] - e26[i]);
      const dea = [];
      let prev = dif[0] || 0;
      for (let i = 0; i < n; i++) {
        prev = i === 0 ? dif[0] : dif[i] * 0.2 + prev * 0.8;
        dea.push(prev);
      }
      const hist = dif.map((d, i) => 2 * (d - dea[i]));
      macd = {
        dif: +dif[n - 1].toFixed(4),
        dea: +dea[n - 1].toFixed(4),
        hist: +hist[n - 1].toFixed(4),
        prevHist: n > 1 ? +hist[n - 2].toFixed(4) : null,
      };
    }
    if (n >= 15) {
      let gain = 0;
      let loss = 0;
      for (let i = n - 14; i < n; i++) {
        const ch = closes[i] - closes[i - 1];
        if (ch >= 0) gain += ch;
        else loss -= ch;
      }
      const ag = gain / 14;
      const al = loss / 14;
      rsi14 = al === 0 ? 100 : +(100 - 100 / (1 + ag / al)).toFixed(2);
    }
    if (n >= 20) {
      const last20 = closes.slice(-20);
      const mid = last20.reduce((a, b) => a + b, 0) / 20;
      const sd = Math.sqrt(last20.reduce((a, b) => a + (b - mid) * (b - mid), 0) / 20);
      boll = { mid: +mid.toFixed(4), upper: +(mid + 2 * sd).toFixed(4), lower: +(mid - 2 * sd).toFixed(4) };
    }
    const range = (len) => {
      const slice = bars.slice(-Math.min(len, bars.length));
      let hi = -Infinity;
      let lo = Infinity;
      for (const b of slice) {
        if (b.h > hi) hi = b.h;
        if (b.l < lo) lo = b.l;
      }
      return { high: Number.isFinite(hi) ? hi : null, low: Number.isFinite(lo) ? lo : null };
    };
    const r20 = range(20);
    const r60 = range(60);
    return {
      lastClose: closes[n - 1],
      ma5: smaLast(closes, 5), ma10: smaLast(closes, 10), ma20: smaLast(closes, 20), ma60: smaLast(closes, 60),
      macd, rsi14, boll, high20: r20.high, low20: r20.low, high60: r60.high, low60: r60.low,
    };
  }

  async function buildAiContext(item) {
    const quote = await fetchOneQuote(item);
    const dailyRes = await fetchKline(item, 'day');
    const bars = dailyRes && Array.isArray(dailyRes.bars) ? dailyRes.bars : [];
    let intraday = null;
    try {
      const it = await fetchKline(item, 'intraday');
      if (it && Array.isArray(it.points) && it.points.length) intraday = it;
    } catch { /* ignore */ }
    let fund = null;
    if (fundflowEligibleKind(item.kind)) {
      try { fund = await fetchFundFlow(item); } catch { fund = null; }
    }
    let news = [];
    if (item.kind !== '暗盘') {
      try {
        const kw = newsKeyword(quote.name || item.name || '', item.code || quote.code);
        if (kw) news = await fetchStockNews(kw, item.code || quote.code, item.kind);
      } catch { news = []; }
    }
    let intradaySummary = null;
    if (intraday) {
      const pts = intraday.points;
      const prices = pts.map((p) => p.p).filter((v) => typeof v === 'number');
      let vwap = null;
      for (let i = pts.length - 1; i >= 0; i--) {
        if (pts[i].avg != null) { vwap = pts[i].avg; break; }
      }
      if (vwap == null) {
        let cv = 0;
        let ca = 0;
        for (const p of pts) {
          if (p.v) cv += p.v;
          if (p.a) ca += p.a;
        }
        if (cv > 0 && ca > 0) vwap = ca / cv;
      }
      intradaySummary = {
        date: intraday.date || null,
        points: pts.length,
        lastPrice: pts[pts.length - 1].p,
        vwap: vwap != null ? Number(Number(vwap).toFixed(4)) : null,
        high: prices.length ? Math.max.apply(null, prices) : null,
        low: prices.length ? Math.min.apply(null, prices) : null,
        preClose: intraday.preClose != null ? intraday.preClose : null,
      };
    }
    const q = {
      price: quote.price, pct: quote.pct, change: quote.change, open: quote.open, high: quote.high,
      low: quote.low, prevClose: quote.prevClose, volume: quote.volume, amount: quote.amount,
      turnover: quote.turnover, ts: quote.ts,
    };
    if (item.kind === '暗盘') {
      q.markPrice = quote.markPrice;
      q.indexPrice = quote.indexPrice;
      q.fundingRate = quote.fundingRate;
      q.nextFundingTime = quote.nextFundingTime;
    }
    return {
      name: quote.name || item.name || '',
      code: quote.code || item.code || '',
      kind: item.kind,
      secid: item.secid,
      quote: q,
      indicators: computeIndicatorsForAi(bars),
      recentBars: bars.slice(-24).map((b) => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v })),
      intraday: intradaySummary,
      fundFlow: fund && fund.hasData ? { today: fund.today, periods: fund.periods } : null,
      news: news.slice(0, 5).map((n) => ({ date: n.date, title: n.title, type: n.type, media: n.media })),
      generatedAt: new Date().toISOString(),
    };
  }

  // ---------- Dark market / Funds / Fund flow ----------
  function stripDarkCode(raw) {
    return String(raw || '').replace(/(USDT|USD1)$/i, '');
  }

  function mapDarkListItem(it) {
    const sid = String(it.symbolId || '');
    const rawCode = String(it.symbolCode || '');
    return {
      secid: sid,
      code: stripDarkCode(rawCode),
      rawCode,
      name: String(it.shortName || ''),
      price: toNum(it.price),
      pct: toNum(it.changePct),
      volume: toNum(it.volume),
      amount: toNum(it.quoteVolume),
      markPrice: toNum(it.markPrice),
      fundingRate: toNum(it.fundingRate),
      nextFundingTime: toNum(it.nextFundingTime),
    };
  }

  function mapDarkQuote(it) {
    return {
      secid: String(it.symbolId || ''),
      price: toNum(it.price),
      pct: toNum(it.changePercent),
      change: toNum(it.change),
      high: toNum(it.high),
      low: toNum(it.low),
      volume: toNum(it.volume),
      amount: toNum(it.quoteVolume),
      markPrice: toNum(it.markPrice),
      indexPrice: toNum(it.indexPrice),
      fundingRate: toNum(it.fundingRate),
      nextFundingTime: toNum(it.nextFundingTime),
      ts: toNum(it.time),
    };
  }

  async function fetchDarkStatus() {
    return cached('dark-status', 5000, async () => {
      const d = await hjJson('/Asset/dark-market/status?code=dark2', 9000);
      return {
        isClosed: Boolean(d && d.isClosed),
        isTradingDay: Boolean(d && d.isTradingDay),
        currentTime: d && d.currentTime ? String(d.currentTime) : null,
        nextOpenAt: d && d.nextOpenAt ? String(d.nextOpenAt) : null,
        countdownSeconds: toNum(d && d.countdownSeconds),
        title: d && d.title ? String(d.title) : '',
        message: d && d.message ? String(d.message) : '',
        serverTime: Date.now(),
      };
    });
  }

  async function fetchDarkList(sort, order, page, pageSize) {
    const allowedSort = new Set(['quoteVolume', 'price', 'chg', 'code', 'custom']);
    const s = allowedSort.has(sort) ? sort : 'quoteVolume';
    const o = order === 'asc' ? 'asc' : 'desc';
    const p = Math.max(1, Math.min(1000, page));
    const ps = Math.max(5, Math.min(100, pageSize));
    return cached('dark-list:' + s + ':' + o + ':' + p + ':' + ps, 5000, async () => {
      const d = await hjJson('/us-perp-contracts?page=' + p + '&pageSize=' + ps + '&sort=' + s + '&order=' + o, 9000);
      const items = d && Array.isArray(d.items) ? d.items : [];
      return {
        total: toNum(d && d.total) || items.length,
        page: p, pageSize: ps, sort: s, order: o,
        items: items.map(mapDarkListItem).filter((x) => x.secid && x.name),
      };
    });
  }

  async function fetchDarkQuotes(ids) {
    const clean = ids.map((x) => String(x)).filter((x) => SECID_RE.test(x));
    if (!clean.length) return [];
    const key = 'dark-quotes:' + clean.slice().sort().join(',');
    return cached(key, 3000, async () => {
      const d = await hjJson('/us-perp-contracts/quotes?symbolIds=' + clean.join(','), 9000);
      const arr = Array.isArray(d) ? d : [];
      return arr.map(mapDarkQuote).filter((q) => q.secid);
    });
  }

  async function fetchDarkCatalog() {
    return cached('dark-catalog', 60000, async () => {
      const map = new Map();
      let total = 0;
      for (let page = 1; page <= 8; page++) {
        const d = await hjJson('/us-perp-contracts?page=' + page + '&pageSize=100&sort=code&order=asc', 12000);
        const items = d && Array.isArray(d.items) ? d.items : [];
        total = toNum(d && d.total) || total;
        for (const it of items) {
          const m = mapDarkListItem(it);
          if (m.secid) map.set(Number(m.secid), m);
        }
        if (items.length < 100 || (total && map.size >= total)) break;
      }
      return map;
    });
  }

  async function fetchDarkPlatesRaw() {
    return cached('dark-plates', 30000, async () => {
      const d = await hjJson('/us-perp-contracts/plates', 9000);
      return Array.isArray(d) ? d.map((p) => ({
        name: String(p.plateName || ''),
        change: toNum(p.plateChange),
        changeText: String(p.plateChangeStr || ''),
        direction: toNum(p.direction) || 0,
        symbolIds: Array.isArray(p.symbolIdList) ? p.symbolIdList.map(String) : [],
      })).filter((p) => p.name) : [];
    });
  }

  async function fetchStockQuoteById(id) {
    return cached('plate-stock-quote:' + id, 30000, async () => {
      const d = await hjJson('/StockDetail/' + encodeURIComponent(id) + '/quote', 9000);
      if (!d || typeof d !== 'object' || d.price == null) throw new HttpError(404, '未找到行情');
      const q = mapHjQuote(d, undefined);
      if (!q.secid) q.secid = String(id);
      return q;
    });
  }

  async function fetchDarkPlateDetail(name) {
    const plates = await fetchDarkPlatesRaw();
    const plate = plates.find((p) => p.name === name);
    if (!plate) throw new HttpError(404, '未找到该板块');
    const ids = plate.symbolIds.slice(0, 60);
    const catalog = await fetchDarkCatalog().catch(() => new Map());
    const darkIds = ids.filter((id) => catalog.has(Number(id)));
    const stockIds = ids.filter((id) => !catalog.has(Number(id)));
    const quotes = darkIds.length ? await fetchDarkQuotes(darkIds).catch(() => []) : [];
    const qmap = new Map(quotes.map((q) => [q.secid, q]));
    const members = [];
    for (const id of darkIds) {
      const meta = catalog.get(Number(id));
      const q = qmap.get(id);
      if (!meta && !q) continue;
      members.push({
        secid: id,
        kind: '暗盘',
        code: (meta && meta.code) || '',
        name: (meta && meta.name) || '',
        price: q ? q.price : (meta ? meta.price : null),
        pct: q ? q.pct : (meta ? meta.pct : null),
        amount: q ? q.amount : (meta ? meta.amount : null),
        fundingRate: q ? q.fundingRate : null,
      });
    }
    if (stockIds.length) {
      const stockQuotes = await Promise.all(stockIds.map((id) => fetchStockQuoteById(id).catch(() => null)));
      for (const q of stockQuotes) {
        if (!q || !q.name) continue;
        members.push({
          secid: q.secid,
          kind: q.kind || '美股',
          code: q.code,
          name: q.name,
          price: q.price,
          pct: q.pct,
          amount: q.amount,
          fundingRate: null,
        });
      }
    }
    members.sort((a, b) => (b.amount || 0) - (a.amount || 0));
    return { name: plate.name, change: plate.change, changeText: plate.changeText, direction: plate.direction, count: plate.symbolIds.length, members };
  }

  function normalizeFlowWindow(w) {
    if (!w || typeof w !== 'object') return null;
    return {
      netAmount: toNum(w.netAmount),
      buyAmount: toNum(w.buyAmount),
      sellAmount: toNum(w.sellAmount),
      tradeAmount: toNum(w.tradeAmount),
      buckets: (Array.isArray(w.buckets) ? w.buckets : []).map((b) => ({
        key: String(b.key || ''),
        label: String(b.label || b.key || ''),
        netAmount: toNum(b.netAmount),
        buyAmount: toNum(b.buyAmount),
        sellAmount: toNum(b.sellAmount),
      })),
    };
  }

  async function fetchDarkFlow(windowName, topN) {
    const win = windowName === 'utc' ? 'utc' : 'rolling24h';
    const top = Math.max(1, Math.min(24, topN || 10));
    return cached('dark-flow:' + win + ':' + top, 12000, async () => {
      const d = await hjJson('/us-perp-contracts/plates/flow?window=' + win + '&topN=' + top, 9000);
      const data = d && typeof d === 'object' ? d : {};
      const winKey = win === 'utc' ? 'utcDay' : 'rolling24h';
      const mapItem = (it) => {
        const w = normalizeFlowWindow(it && it[winKey]);
        return {
          plateId: it && it.plateId != null ? String(it.plateId) : '',
          name: String((it && it.plateName) || ''),
          validMembers: toNum(it && it.validMembers),
          totalMembers: toNum(it && it.totalMembers),
          netAmount: w ? w.netAmount : null,
          tradeAmount: w ? w.tradeAmount : null,
          buckets: w ? w.buckets : [],
        };
      };
      const mk = data.market && typeof data.market === 'object' ? data.market : {};
      const mw = normalizeFlowWindow(mk[winKey]);
      return {
        window: win,
        updatedAt: toNum(data.updatedAt),
        dataStartTime: toNum(data.dataStartTime),
        market: {
          up: toNum(mk.upCount) || 0,
          down: toNum(mk.downCount) || 0,
          flat: toNum(mk.flatCount) || 0,
          netAmount: mw ? mw.netAmount : null,
          tradeAmount: mw ? mw.tradeAmount : null,
          buckets: mw ? mw.buckets : [],
        },
        inflow: (Array.isArray(data.inflow) ? data.inflow : []).map(mapItem).filter((x) => x.name),
        outflow: (Array.isArray(data.outflow) ? data.outflow : []).map(mapItem).filter((x) => x.name),
      };
    });
  }

  async function fetchDarkQuote(item) {
    const quotes = await fetchDarkQuotes([item.secid]);
    const q = quotes.find((x) => x.secid === String(item.secid)) || quotes[0];
    if (!q) throw new HttpError(404, '未找到该暗盘合约行情');
    let meta = null;
    try {
      const catalog = await fetchDarkCatalog();
      meta = catalog.get(Number(item.secid)) || null;
    } catch { /* ignore */ }
    const price = q.price;
    const prevClose = price != null && q.pct != null && q.pct !== -100 ? Number((price / (1 + q.pct / 100)).toFixed(6)) : null;
    return {
      secid: String(item.secid),
      code: (meta && meta.code) || item.code || '',
      name: (meta && meta.name) || item.name || '',
      kind: '暗盘',
      price, pct: q.pct, change: q.change, volume: q.volume, amount: q.amount, turnover: null,
      high: q.high, low: q.low, open: null, prevClose, marketCap: null, industry: null, ts: q.ts,
      markPrice: q.markPrice, indexPrice: q.indexPrice, fundingRate: q.fundingRate, nextFundingTime: q.nextFundingTime,
    };
  }

  function beijingTime(ts) {
    const d = new Date(Number(ts) + 8 * 3600 * 1000);
    const p = (x) => String(x).padStart(2, '0');
    return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
  }

  async function fetchDarkDailyBars(secid) {
    return cached('dark-daily:' + secid, 60000, async () => {
      const data = await hjJson('/us-perp-contracts/' + encodeURIComponent(secid) + '/daily?days=365', 12000);
      const arr = Array.isArray(data) ? data : [];
      const bars = [];
      for (const b of arr) {
        const t = String(b.tradeDate || '').slice(0, 10);
        const o = toNum(b.open), h = toNum(b.high), l = toNum(b.low), c = toNum(b.close);
        if (!t || [o, h, l, c].some((v) => v == null)) continue;
        bars.push({ t, o, h, l, c, v: toNum(b.volume), a: toNum(b.amount), pct: null });
      }
      for (let i = 1; i < bars.length; i++) {
        const prev = bars[i - 1].c;
        bars[i].pct = prev ? ((bars[i].c - prev) / prev) * 100 : null;
      }
      return bars;
    });
  }

  async function fetchDarkTrendPoints(secid) {
    return cached('dark-trend:' + secid, 6000, async () => {
      const data = await hjJson('/us-perp-contracts/' + encodeURIComponent(secid) + '/trend', 12000);
      const arr = Array.isArray(data) ? data : [];
      const points = [];
      for (const b of arr) {
        const ts = toNum(b.openTime);
        const p = toNum(b.close);
        if (ts == null || p == null) continue;
        const dt = beijingTime(ts);
        points.push({ ts, dt, t: dt.slice(11, 16), p, o: toNum(b.open), h: toNum(b.high), l: toNum(b.low), v: toNum(b.volume), a: toNum(b.quoteVolume) });
      }
      return points;
    });
  }

  async function fetchDarkKline(item, period) {
    const secid = item.secid;
    if (K_PERIODS.has(period)) {
      const daily = await fetchDarkDailyBars(secid);
      if (!daily.length) throw new HttpError(404, '暂无该周期的 K 线数据');
      const bars = (period === 'day' ? daily : aggregateBars(daily, period)).slice(-200);
      return { secid, period, name: item.name || '', code: item.code || '', bars };
    }
    const pts = await fetchDarkTrendPoints(secid);
    if (!pts.length) throw new HttpError(404, '暂无该标的的分时数据');
    if (period === 'intraday') {
      const points = pts.map((p) => ({ t: p.t, dt: p.dt, p: p.p, avg: null, v: p.v, a: p.a }));
      let preClose = null;
      try {
        const daily = await fetchDarkDailyBars(secid);
        const firstDate = (pts[0].dt || '').slice(0, 10);
        const idx = daily.findIndex((b) => b.t >= firstDate);
        if (idx > 0) preClose = daily[idx - 1].c;
        else if (daily.length) preClose = daily[daily.length - 1].c;
      } catch { /* ignore */ }
      return { secid, period: 'intraday', name: item.name || '', code: item.code || '', date: (pts[pts.length - 1].dt || '').slice(0, 10), preClose, points };
    }
    const n = Number(period);
    if (![5, 15, 30, 60].includes(n)) throw new HttpError(400, '不支持的 K 线周期');
    const groupMs = n * 60000;
    const groups = new Map();
    for (const p of pts) {
      const bucket = Math.floor(p.ts / groupMs) * groupMs;
      const g = groups.get(bucket);
      if (!g) {
        groups.set(bucket, {
          ts: bucket,
          o: p.o != null ? p.o : p.p,
          h: p.h != null ? p.h : p.p,
          l: p.l != null ? p.l : p.p,
          c: p.p,
          v: p.v || 0,
          a: p.a || 0,
        });
      } else {
        g.h = Math.max(g.h, p.h != null ? p.h : p.p);
        g.l = Math.min(g.l, p.l != null ? p.l : p.p);
        g.c = p.p;
        g.v += p.v || 0;
        g.a += p.a || 0;
      }
    }
    const list = Array.from(groups.values()).sort((a, b) => a.ts - b.ts);
    const bars = list.map((g) => ({ t: beijingTime(g.ts), o: g.o, h: g.h, l: g.l, c: g.c, v: g.v, a: g.a, pct: null }));
    for (let i = 1; i < bars.length; i++) {
      const prev = bars[i - 1].c;
      bars[i].pct = prev ? ((bars[i].c - prev) / prev) * 100 : null;
    }
    if (!bars.length) throw new HttpError(404, '暂无该周期的 K 线数据');
    return { secid, period, name: item.name || '', code: item.code || '', bars };
  }

  async function fetchFundFlow(item) {
    return cached('fundflow:' + item.secid, 60000, async () => {
      const d = await hjJson('/StockDetail/' + encodeURIComponent(item.secid) + '/fundFlow', 12000);
      if (!d || !d.hasData) return { hasData: false, updatedAt: null, today: null, periods: null };
      const pick = (o) => (o && typeof o === 'object' ? { netInflow: toNum(o.netInflow), netInflowRatio: toNum(o.netInflowRatio) } : null);
      const raw = d.today || {};
      const periodsRaw = d.periods || {};
      return {
        hasData: true,
        updatedAt: d.sourceUpdatedAt ? String(d.sourceUpdatedAt) : null,
        today: {
          main: pick(raw.main), superLarge: pick(raw.superLarge), large: pick(raw.large),
          medium: pick(raw.medium), small: pick(raw.small),
        },
        periods: { fiveDay: periodsRaw.fiveDay || null, twentyDay: periodsRaw.twentyDay || null },
      };
    });
  }

  async function fetchUsFunds(type) {
    const t = type === 'all' ? 'all' : 'hot';
    return cached('usfunds:' + t, 12000, async () => {
      const data = await hjPostJson('/Asset/xiaobei/valuation/fundClassificationYangji/getMarketSnapshot', {
        firstClass: 'us', dataSource: 4, type: t, version: '3.8.2.3', clientType: 'APP',
      }, 12000);
      const d = data && typeof data === 'object' ? data : {};
      const rawFunds = t === 'hot'
        ? ((Array.isArray(d.h24Funds) && d.h24Funds.length ? d.h24Funds : d.hotFunds) || [])
        : ((Array.isArray(d.nightFunds) && d.nightFunds.length ? d.nightFunds : d.allFunds) || []);
      const rates = d.exchangeRate && typeof d.exchangeRate === 'object' ? d.exchangeRate : {};
      return {
        type: t,
        generatedAt: d.generatedAt ? String(d.generatedAt) : null,
        tradeDate: d.tradeDate ? String(d.tradeDate) : null,
        quoteUpdate: d.quoteUpdate ? String(d.quoteUpdate) : null,
        themes: (Array.isArray(d.marketThemes) ? d.marketThemes : []).map((m) => ({
          name: String(m.themeName || ''), code: String(m.indexCode || ''), change: toNum(m.change), price: toNum(m.price),
        })).filter((m) => m.name),
        exchangeRate: { japan: toNum(rates.japan), us: toNum(rates.us), hk: toNum(rates.hk) },
        funds: rawFunds.map((f) => ({
          code: String(f.fundCode || ''), name: String(f.fundName || ''), industry: String(f.industryName || ''),
          purchaseState: String(f.purchaseState || ''), limit: toNum(f.limit), change: toNum(f.change),
        })).filter((f) => f.code && f.name),
      };
    });
  }

  // ---------- Search ----------
  async function searchSymbols(q) {
    return cached('hj-search:' + q.toLowerCase(), 20000, async () => {
      const data = await hjJson('/Symbol/search?keyword=' + encodeURIComponent(q), 9000);
      const list = Array.isArray(data) ? data : [];
      const ql = q.toLowerCase();
      const candidates = [];
      const seen = new Set();
      for (let i = 0; i < list.length; i++) {
        const it = list[i];
        if (!it || !it.symbolId) continue;
        const code = String(it.code || '').trim();
        const kind = kindForSearch(code, it.assetType);
        if (!kind) continue;
        const id = String(it.symbolId);
        if (seen.has(id)) continue;
        seen.add(id);
        const name = String(it.shortName || it.name || '');
        const nl = name.toLowerCase();
        let score = 4;
        if (code.toLowerCase() === ql || nl === ql) score = 0;
        else if (nl.startsWith(ql) || code.toLowerCase().startsWith(ql)) score = 1;
        else if (kind === 'A股' || kind === '美股' || kind === '港股') score = 2;
        else if (kind === '指数') score = 3;
        candidates.push({ secid: id, code, name, kind, score, order: i });
      }
      candidates.sort((a, b) => a.score - b.score || a.order - b.order);
      return candidates.slice(0, 8).map(({ secid, code, name, kind }) => ({ secid, code, name, kind }));
    });
  }

  function cnStatus() {
    const cn = new Date(Date.now() + 8 * 3600 * 1000);
    const day = cn.getUTCDay();
    const mins = cn.getUTCHours() * 60 + cn.getUTCMinutes();
    if (day === 0 || day === 6) return '休市';
    if (mins < 570) return '未开盘';
    if (mins < 690) return '交易中';
    if (mins < 780) return '午间休市';
    if (mins < 900) return '交易中';
    return '已收盘';
  }

  function usStatus() {
    try {
      const fmt = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
      });
      const parts = {};
      for (const p of fmt.formatToParts(new Date())) parts[p.type] = p.value;
      const minutes = Number(parts.hour) * 60 + Number(parts.minute);
      const open = parts.weekday !== 'Sat' && parts.weekday !== 'Sun' && minutes >= 570 && minutes < 960;
      return (open ? '交易中' : '休市') + ' · 美东 ' + parts.hour + ':' + parts.minute;
    } catch {
      return '最近交易日行情';
    }
  }

  async function readBody(req) {
    const chunks = [];
    let total = 0;
    for await (const chunk of req) {
      total += chunk.length;
      if (total > 65536) throw new HttpError(413, '请求内容过大');
      chunks.push(chunk);
    }
    if (total === 0) return {};
    try {
      const obj = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      return obj && typeof obj === 'object' ? obj : {};
    } catch {
      throw new HttpError(400, '请求内容格式错误');
    }
  }

  async function handle(req, res) {
    const url = new URL(req.url ?? '/', 'http://miniapp.local');
    const path = url.pathname;
    const method = req.method || 'GET';

    if (method === 'GET' && Object.prototype.hasOwnProperty.call(CLIENT_FILES, path)) {
      const [file, type] = CLIENT_FILES[path];
      let buf;
      try {
        buf = await readFile(join(clientDir, file));
      } catch {
        throw new HttpError(500, '页面资源读取失败');
      }
      res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      res.end(buf);
      return;
    }

    if (!path.startsWith('/api/')) throw new HttpError(404, '未找到该页面');

    if (path === '/api/status' && method === 'GET') {
      return sendJson(res, 200, { cn: cnStatus(), us: usStatus() });
    }

    if (path === '/api/dark/status' && method === 'GET') {
      return sendJson(res, 200, await fetchDarkStatus());
    }
    if (path === '/api/dark/list' && method === 'GET') {
      const sort = url.searchParams.get('sort') || 'quoteVolume';
      const order = url.searchParams.get('order') || 'desc';
      const page = Number(url.searchParams.get('page') || '1') || 1;
      const pageSize = Number(url.searchParams.get('pageSize') || '20') || 20;
      return sendJson(res, 200, await fetchDarkList(sort, order, page, pageSize));
    }
    if (path === '/api/dark/quotes' && method === 'GET') {
      const raw = url.searchParams.get('symbolIds') || '';
      const ids = raw.split(',').map((s) => s.trim()).filter(Boolean);
      if (ids.length > 60) throw new HttpError(400, '一次最多查询 60 个合约');
      if (ids.some((id) => !SECID_RE.test(id))) throw new HttpError(400, '合约参数无效');
      return sendJson(res, 200, { quotes: await fetchDarkQuotes(ids) });
    }
    if (path === '/api/dark/plates' && method === 'GET') {
      const raw = await fetchDarkPlatesRaw();
      return sendJson(res, 200, {
        plates: raw.map((p) => ({ name: p.name, change: p.change, changeText: p.changeText, direction: p.direction, count: p.symbolIds.length })),
      });
    }
    if (path === '/api/dark/plate' && method === 'GET') {
      const name = (url.searchParams.get('name') || '').trim();
      if (!name || name.length > 40) throw new HttpError(400, '板块名称无效');
      return sendJson(res, 200, await fetchDarkPlateDetail(name));
    }
    if (path === '/api/dark/flow' && method === 'GET') {
      const win = url.searchParams.get('window') === 'utc' ? 'utc' : 'rolling24h';
      const topN = Number(url.searchParams.get('topN') || '10') || 10;
      return sendJson(res, 200, await fetchDarkFlow(win, topN));
    }
    if (path === '/api/fundflow' && method === 'GET') {
      const item = itemFromQuery(url.searchParams);
      if (!['A股', '美股', '港股'].includes(item.kind)) throw new HttpError(400, '该类型不支持资金流');
      return sendJson(res, 200, await fetchFundFlow(item));
    }
    if (path === '/api/funds' && method === 'GET') {
      const type = url.searchParams.get('type') === 'all' ? 'all' : 'hot';
      return sendJson(res, 200, await fetchUsFunds(type));
    }

    if (path === '/api/news' && method === 'GET') {
      const name = (url.searchParams.get('name') || '').trim();
      const code = (url.searchParams.get('code') || '').trim();
      const kind = (url.searchParams.get('kind') || '').trim();
      const keyword = newsKeyword(name, code);
      if (!keyword) throw new HttpError(400, '缺少新闻关键词');
      if (keyword.length > 40) throw new HttpError(400, '关键词过长');
      return sendJson(res, 200, { keyword, items: await fetchStockNews(keyword, code, kind) });
    }
    if (path === '/api/news/flash' && method === 'GET') {
      const limit = Number(url.searchParams.get('limit') || '20') || 20;
      return sendJson(res, 200, { items: await fetchFlashNews(limit), updatedAt: new Date().toISOString() });
    }
    if (path === '/api/ai/context' && method === 'GET') {
      const item = itemFromQuery(url.searchParams);
      return sendJson(res, 200, await buildAiContext(item));
    }

    if (path === '/api/overview' && method === 'GET') {
      const market = url.searchParams.get('market') || 'cn';
      if (market !== 'cn' && market !== 'us') throw new HttpError(400, '不支持的市场');
      return sendJson(res, 200, await buildOverview(market));
    }

    if (path === '/api/kline' && method === 'GET') {
      const period = url.searchParams.get('period') || 'day';
      const item = itemFromQuery(url.searchParams);
      return sendJson(res, 200, await fetchKline(item, period));
    }

    if (path === '/api/quote' && method === 'GET') {
      const item = itemFromQuery(url.searchParams);
      return sendJson(res, 200, await fetchOneQuote(item));
    }

    if (path === '/api/quotes' && method === 'POST') {
      const body = await readBody(req);
      const rawItems = Array.isArray(body.items) ? body.items : [];
      if (rawItems.length > 50) throw new HttpError(400, '一次最多查询 50 个标的');
      if (rawItems.length === 0) return sendJson(res, 200, { quotes: [] });
      const items = rawItems.map(parseItemInput);
      return sendJson(res, 200, { quotes: await fetchManyQuotes(items) });
    }

    if (path === '/api/search' && method === 'GET') {
      const q = (url.searchParams.get('q') || '').trim();
      if (!q) return sendJson(res, 200, { items: [] });
      if (q.length > 40) throw new HttpError(400, '搜索关键词过长');
      return sendJson(res, 200, { items: await searchSymbols(q) });
    }

    if (path === '/api/watchlist') {
      if (method === 'GET') return sendJson(res, 200, await readWatch());
      if (method === 'POST') {
        const body = await readBody(req);
        const parsed = parseItemInput(body);
        if (!parsed.name) throw new HttpError(400, '自选标的参数无效');
        const result = await withWatchLock(async () => {
          const obj = await readWatch();
          if (!obj.items.some((x) => x.secid === parsed.secid)) {
            if (obj.items.length >= 50) throw new HttpError(400, '自选最多保存 50 个标的');
            obj.items.unshift({ secid: parsed.secid, code: parsed.code, name: parsed.name, kind: parsed.kind, addedAt: new Date().toISOString() });
            await writeWatch(obj);
          }
          return obj;
        });
        return sendJson(res, 200, result);
      }
      if (method === 'DELETE') {
        const secid = url.searchParams.get('secid') || '';
        if (!SECID_RE.test(secid)) throw new HttpError(400, '自选标的参数无效');
        const result = await withWatchLock(async () => {
          const obj = await readWatch();
          const next = obj.items.filter((x) => x.secid !== secid);
          if (next.length !== obj.items.length) await writeWatch({ items: next });
          return { items: next };
        });
        return sendJson(res, 200, result);
      }
      throw new HttpError(405, '不支持的请求方法');
    }

    throw new HttpError(404, '接口不存在');
  }

  const server = createServer((req, res) => {
    Promise.resolve().then(() => handle(req, res)).catch((err) => {
      const status = err instanceof HttpError ? err.status : 500;
      const message = err instanceof HttpError ? err.message : '服务暂时出错，请稍后重试';
      if (!res.headersSent) sendJson(res, status, { error: message });
      else res.end();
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

  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    for (const ctl of activeControllers) {
      try { ctl.abort(); } catch { /* ignore */ }
    }
    activeControllers.clear();
    cache.clear();
    eastSecidCache.clear();
    await new Promise((resolve) => {
      server.close(() => resolve());
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    });
  };
  const onAbort = () => { void dispose(); };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}
