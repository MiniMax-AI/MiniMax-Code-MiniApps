// 新闻 RSS 抓取与解析：统一字段、过滤中国大陆官方媒体、去重。

import { createHash } from 'node:crypto';
import { fetchText } from './http.mjs';
import { isOfficialSource } from './sources.mjs';

const ITEM_PATTERN = /<item[\s>][\s\S]*?<\/item>/g;
const MAX_ITEMS_PER_SOURCE = 30;
const MAX_TOTAL_ITEMS = 150;
const SUMMARY_LIMIT = 190;

/**
 * @param {string} value
 * @returns {string}
 */
export function decodeEntities(value) {
  return String(value)
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

/**
 * @param {string} value
 * @returns {string}
 */
export function stripHtml(value) {
  return decodeEntities(
    String(value)
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * @param {string} block
 * @param {string} tag
 * @returns {string}
 */
function pickTag(block, tag) {
  const match = block.match(new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)<\\/' + tag + '>', 'i'));
  if (!match) return '';
  return decodeEntities(match[1].replace(/<!\[CDATA\[|\]\]>/g, '')).trim();
}

/**
 * @param {string} value
 * @returns {string | null}
 */
function parseDate(value) {
  if (!value) return null;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return null;
  return new Date(time).toISOString();
}

/**
 * @param {string} url
 * @returns {string | null}
 */
function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * @param {string} value
 * @returns {string}
 */
function truncate(value, limit) {
  if (value.length <= limit) return value;
  return value.slice(0, limit).replace(/[\s，、；：,.;:]+$/, '') + '…';
}

/**
 * @param {string} value
 * @returns {string}
 */
function titleKey(value) {
  return value.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

/**
 * 解析一个 RSS/RDF 频道。
 * @param {string} xml
 * @param {{ id: string, name: string, aggregate?: boolean }} source
 * @returns {{ items: any[], blocked: { name: string, count: number }[] }}
 */
export function parseFeed(xml, source) {
  const items = [];
  const blocked = new Map();
  for (const match of xml.matchAll(ITEM_PATTERN)) {
    const block = match[0];
    const sourceMatch = block.match(/<source([^>]*)>([\s\S]*?)<\/source>/i);
    // 只有聚合源才把 <source> 当作真实发布者；普通频道里的 <source> 常是图片版权署名。
    const publisherName = source.aggregate && sourceMatch ? stripHtml(sourceMatch[2]) : '';
    const publisherUrl = source.aggregate && sourceMatch ? (sourceMatch[1].match(/url="([^"]+)"/i) || [])[1] || '' : '';
    const link = pickTag(block, 'link');
    const rawTitle = stripHtml(pickTag(block, 'title'));
    if (!rawTitle || !link) continue;

    const publisher = publisherName || source.name;
    let title = rawTitle;
    if (source.aggregate && publisherName && title.endsWith(' - ' + publisherName)) {
      title = title.slice(0, title.length - publisherName.length - 3).trim();
    }

    const domain = hostOf(publisherUrl) || hostOf(link);
    if (isOfficialSource({ name: publisherName, domain })) {
      blocked.set(publisher, (blocked.get(publisher) || 0) + 1);
      continue;
    }

    let summary = stripHtml(pickTag(block, 'description'));
    if (source.aggregate) summary = '';
    if (summary === title) summary = '';

    items.push({
      id: createHash('sha1').update(link).digest('hex').slice(0, 16),
      sourceId: source.id,
      sourceName: source.name,
      publisher,
      title,
      summary: truncate(summary, SUMMARY_LIMIT),
      url: link,
      publishedAt: parseDate(pickTag(block, 'pubDate') || pickTag(block, 'dc:date'))
    });
  }
  return {
    items: items.slice(0, MAX_ITEMS_PER_SOURCE),
    blocked: [...blocked].map(([name, count]) => ({ name, count }))
  };
}

/**
 * 抓取全部新闻源。
 * @param {Array<{ id: string, name: string, url: string, aggregate?: boolean }>} sources
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<{ items: any[], filtered: { count: number, sources: { name: string, count: number }[] }, errors: { source: string, message: string }[] }>}
 */
export async function fetchNews(sources, options = {}) {
  const settled = await Promise.allSettled(
    sources.map(async (source) => {
      const xml = await fetchText(source.url, { timeoutMs: 20000, signal: options.signal });
      const parsed = parseFeed(xml, source);
      if (!parsed.items.length && !parsed.blocked.length) {
        throw new Error('未解析到任何条目');
      }
      return { source, ...parsed };
    })
  );

  const errors = [];
  const blocked = new Map();
  const merged = [];
  const seenIds = new Set();
  const seenTitles = new Set();

  for (let index = 0; index < settled.length; index += 1) {
    const result = settled[index];
    const source = sources[index];
    if (result.status === 'rejected') {
      errors.push({ source: source.name, message: String(result.reason?.message || result.reason) });
      continue;
    }
    for (const entry of result.value.blocked) {
      blocked.set(entry.name, (blocked.get(entry.name) || 0) + entry.count);
    }
    for (const item of result.value.items) {
      if (seenIds.has(item.id)) continue;
      const key = titleKey(item.title);
      if (key && seenTitles.has(key)) continue;
      seenIds.add(item.id);
      if (key) seenTitles.add(key);
      merged.push(item);
    }
  }

  merged.sort((a, b) => {
    const left = a.publishedAt ? Date.parse(a.publishedAt) : 0;
    const right = b.publishedAt ? Date.parse(b.publishedAt) : 0;
    return right - left;
  });

  const blockedList = [...blocked]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);

  return {
    items: merged.slice(0, MAX_TOTAL_ITEMS),
    filtered: { count: blockedList.reduce((sum, entry) => sum + entry.count, 0), sources: blockedList.slice(0, 12) },
    errors
  };
}
