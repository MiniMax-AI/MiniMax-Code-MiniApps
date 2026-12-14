// @ts-check

/**
 * 证券名称搜索。
 *
 * 自选股除了 6 位代码和静态别名，也支持按名称模糊搜索（“平安银行”“沪深”“科创”）。
 * 名称检索走东方财富的公开搜索接口，一次请求就能拿到候选；
 * 查到的名称会写进本机缓存（context.dataDir），下次直接命中本地，离线也能搜到搜过的名字。
 *
 * 为什么不用“拉一份全市场清单再本地匹配”：
 * 全市场清单要连续翻将近一百页，而上游对这种密集请求会直接掐连接，
 * 被掐之后连看板自己的行情接口也会一起取不到数。名称检索一次只发一个请求，
 * 既快又不会拖累行情。
 *
 * 安全边界：
 *  - 只有一个固定地址，用户输入只作为 input 参数，不接受任何其他外部地址；
 *  - 响应只取代码、名称、品种三项，不转发上游返回的其他字段；
 *  - 上游不可用时退回本地缓存和内置别名表，功能不中断。
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import dns from 'node:dns';

import { SECURITY_ALIASES } from './security-aliases.mjs';

/* 这台机器上行情与搜索主机的 IPv6 链路经常被中途重置，优先走 IPv4。 */
dns.setDefaultResultOrder('ipv4first');

const SUGGEST_ENDPOINT = 'https://searchapi.eastmoney.com/api/suggest/get';
const SUGGEST_TYPE = '14';
const SUGGEST_TIMEOUT = 8000;
const CACHE_LIMIT = 2000;

/**
 * @typedef {{code: string, name: string, kind: 'stock' | 'etf' | 'index'}} SecurityEntry
 */

/** 上游的品种分类 → 本包的种类。板块、美股、港股、开放式基金都不收。 */
const KIND_BY_CLASSIFY = {
  AStock: 'stock',
  BStock: 'stock',
  Fund: 'etf',
  Index: 'index',
};

/**
 * 归一化查询串：去空白、转小写。
 * @param {string} query
 * @returns {string}
 */
export function normalizeQuery(query) {
  return String(query ?? '')
    .trim()
    .replace(/\s+/g, '')
    .toLowerCase();
}

/**
 * 把搜索接口的响应整理成候选条目。
 *
 * 只保留个股、ETF 与指数：板块（BK）、美股、港股和开放式基金都跳过；
 * 新三板（NEEQ）里只有 920 段是北证 A 股，其余是挂牌公司，取不到行情。
 *
 * @param {any} payload
 * @returns {SecurityEntry[]}
 */
export function parseSuggestEntries(payload) {
  const rows = payload?.QuotationCodeTable?.Data;
  if (!Array.isArray(rows)) return [];
  const entries = [];
  const seenCodes = new Set();
  const seenNames = new Set();
  for (const row of rows) {
    const quoteId = String(row?.QuoteID ?? '');
    const dot = quoteId.indexOf('.');
    if (dot < 0) continue;
    const market = quoteId.slice(0, dot);
    const digits = quoteId.slice(dot + 1);
    if (!/^[0-9]{6}$/.test(digits)) continue;
    const name = String(row?.Name ?? '').trim();
    if (!name) continue;
    const classify = String(row?.Classify ?? '');
    /** @type {string} */
    let prefix;
    /** @type {'stock' | 'etf' | 'index'} */
    let kind;
    if (classify === 'NEEQ') {
      if (!digits.startsWith('92')) continue;
      kind = 'stock';
      prefix = 'bj';
    } else {
      const mapped = KIND_BY_CLASSIFY[classify];
      if (!mapped) continue;
      kind = mapped;
      prefix = market === '1' ? 'sh' : 'sz';
    }
    const code = `${prefix}${digits}`;
    if (seenCodes.has(code) || seenNames.has(name)) continue;
    seenCodes.add(code);
    seenNames.add(name);
    entries.push({ code, name, kind });
  }
  return entries;
}

/**
 * 给候选排序：名称完全相同 → 名称前缀 → 名称包含 → 其余（拼音命中等）保持上游顺序。
 * @param {SecurityEntry[]} entries
 * @param {string} query
 * @param {number} [limit]
 * @returns {SecurityEntry[]}
 */
export function rankSuggestEntries(entries, query, limit = 12) {
  const q = normalizeQuery(query);
  const scored = (entries ?? []).map((entry, index) => {
    const name = normalizeQuery(entry.name);
    let score = 3;
    if (q && name === q) score = 0;
    else if (q && name.startsWith(q)) score = 1;
    else if (q && name.includes(q)) score = 2;
    return { entry, score, index };
  });
  scored.sort((a, b) => (a.score !== b.score ? a.score - b.score : a.index - b.index));
  return scored.slice(0, limit).map((item) => item.entry);
}

/**
 * 在本地缓存里做名称模糊匹配。
 * @param {SecurityEntry[]} entries
 * @param {string} query
 * @param {number} [limit]
 * @returns {SecurityEntry[]}
 */
export function matchCachedEntries(entries, query, limit = 12) {
  const q = normalizeQuery(query);
  if (!q) return [];
  const scored = [];
  for (const entry of entries ?? []) {
    const name = normalizeQuery(entry.name);
    let score = -1;
    if (name === q) score = 0;
    else if (name.startsWith(q)) score = 1;
    else if (name.includes(q)) score = 2;
    if (score < 0) continue;
    scored.push({ entry, score, length: entry.name.length, code: entry.code });
  }
  scored.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    if (a.length !== b.length) return a.length - b.length;
    return a.code < b.code ? -1 : 1;
  });
  return scored.slice(0, limit).map((item) => item.entry);
}

/**
 * 静态别名表的模糊匹配，作为最后一道兜底。
 * @param {string} query
 * @param {number} [limit]
 * @returns {SecurityEntry[]}
 */
export function searchSecurityAliases(query, limit = 12) {
  const q = normalizeQuery(query);
  if (!q) return [];
  const scored = [];
  for (const [name, code] of Object.entries(SECURITY_ALIASES)) {
    const lower = normalizeQuery(name);
    let score = -1;
    if (lower === q) score = 0;
    else if (lower.startsWith(q)) score = 1;
    else if (lower.includes(q)) score = 2;
    if (score < 0) continue;
    scored.push({ entry: { code, name, kind: 'stock' }, score, length: name.length, code });
  }
  scored.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    if (a.length !== b.length) return a.length - b.length;
    return a.code < b.code ? -1 : 1;
  });
  return scored.slice(0, limit).map((item) => item.entry);
}

/**
 * 名称检索：上游实时检索 + 本地缓存 + 静态别名兜底。
 *
 * @param {{dataDir: string, logger?: {warn?: (event: string, data?: any) => void}, httpJson: (url: string, options?: any) => Promise<any>}} options
 */
export function createSecurityIndexStore(options) {
  const { dataDir, logger, httpJson } = options;
  const file = join(dataDir, 'security-index.json');
  /** @type {SecurityEntry[]} */
  let entries = [];
  let diskLoaded = false;

  async function loadFromDisk() {
    if (diskLoaded) return;
    diskLoaded = true;
    try {
      const raw = await readFile(file, 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.entries)) return;
      entries = parsed.entries
        .map((row) =>
          Array.isArray(row) && row.length >= 3
            ? { code: String(row[0]), name: String(row[1]), kind: String(row[2]) }
            : null,
        )
        .filter((row) => row !== null);
    } catch {
      /* 没有缓存就用空列表 */
    }
  }

  /**
   * 把新查到的名称并进本地缓存。
   * @param {SecurityEntry[]} fresh
   */
  function mergeIntoCache(fresh) {
    const map = new Map();
    for (const entry of entries) map.set(entry.code, entry);
    for (const entry of fresh) map.set(entry.code, entry);
    entries = [...map.values()].slice(-CACHE_LIMIT);
  }

  async function saveToDisk() {
    try {
      await mkdir(dataDir, { recursive: true });
      const temporary = `${file}.tmp`;
      const payload = {
        updatedAt: new Date().toISOString(),
        entries: entries.map((entry) => [entry.code, entry.name, entry.kind]),
      };
      await writeFile(temporary, JSON.stringify(payload), 'utf8');
      await rename(temporary, file);
    } catch (error) {
      logger?.warn?.('miniapp.security_index.save_failed', {});
    }
  }

  return {
    /**
     * 名称搜索。上游通就返回实时候选，不通就退回本地缓存和内置别名。
     * @param {string} query
     * @param {number} [limit]
     * @returns {Promise<SecurityEntry[]>}
     */
    async search(query, limit = 12) {
      await loadFromDisk();
      const q = normalizeQuery(query);
      if (!q) return [];
      const local = matchCachedEntries(entries, q, limit);
      try {
        const url = `${SUGGEST_ENDPOINT}?input=${encodeURIComponent(q)}&type=${SUGGEST_TYPE}&count=${Math.min(limit + 6, 20)}`;
        const payload = await httpJson(url, { timeout: SUGGEST_TIMEOUT });
        const fresh = parseSuggestEntries(payload);
        if (fresh.length) {
          mergeIntoCache(fresh);
          /* 写盘要等完：否则进程被换掉时缓存可能还没落盘，下次离线就搜不到。 */
          await saveToDisk();
          const live = rankSuggestEntries(fresh, q, limit);
          if (live.length) return live;
        }
      } catch (error) {
        logger?.warn?.('miniapp.security_index.suggest_failed', {});
      }
      if (local.length) return local;
      return searchSecurityAliases(q, limit);
    },

    /**
     * 本地缓存规模，供自检使用。
     */
    size() {
      return entries.length;
    },
  };
}
