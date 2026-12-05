// 中文维基百科抓取：日期页（历史上的今天 / 出生 / 逝世 / 节假日）与每日特色 feed。
// 整页只请求一次，再按 h2 标题切片，尽量少打扰维基接口。

import { fetchJson } from './http.mjs';
import { stripHtml } from './news.mjs';

const API = 'https://zh.wikipedia.org/w/api.php';
const FEED = 'https://zh.wikipedia.org/api/rest_v1/feed/featured';
const PERSON_ENRICH_LIMIT = 10;
const EXTRACT_LIMIT = 20;

/**
 * @param {string} html
 * @returns {string}
 */
function cleanWiki(html) {
  return tidySpacing(
    stripHtml(
      String(html)
        .replace(/<sup[\s\S]*?<\/sup>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<table[\s\S]*?<\/table>/gi, ' ')
    )
  );
}

/**
 * 去掉中文与全角标点之间因标签剥离产生的多余空格。
 * @param {string} value
 * @returns {string}
 */
function tidySpacing(value) {
  const cjk = '\\u3000-\\u303f\\u4e00-\\u9fff\\uff00-\\uffef';
  return String(value)
    .replace(new RegExp('([' + cjk + '])\\s+', 'g'), '$1')
    .replace(new RegExp('\\s+([' + cjk + '])', 'g'), '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * @param {string} html
 * @returns {string[]}
 */
function listItems(html) {
  return [...html.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map((match) => match[1]);
}

/**
 * @param {string} html
 * @returns {{ title: string, text: string, url: string }[]}
 */
function anchors(html) {
  return [...html.matchAll(/<a\s[^>]*href="\/wiki\/([^"#?]+)"[^>]*>([\s\S]*?)<\/a>/g)].map((match) => ({
    title: decodeURIComponent(match[1]).replace(/_/g, ' '),
    text: cleanWiki(match[2]),
    url: 'https://zh.wikipedia.org/wiki/' + match[1]
  }));
}

/**
 * @param {string} value
 * @param {number} limit
 * @returns {string}
 */
function truncate(value, limit) {
  const text = tidySpacing(String(value || ''));
  if (text.length <= limit) return text;
  return text.slice(0, limit).replace(/[\s，、；：,.;:]+$/, '') + '…';
}

/**
 * @param {string} year
 * @returns {number}
 */
function yearNumber(year) {
  const value = Number(String(year).replace('前', ''));
  return String(year).startsWith('前') ? -value : value;
}

/**
 * 按 h2 标题把整页 HTML 切成若干节。
 * @param {string} html
 * @returns {{ id: string, start: number, end: number }[]}
 */
export function splitSections(html) {
  const boundaries = [...html.matchAll(/<h2[^>]*\sid="([^"]*)"[^>]*>/g)].map((match) => ({
    id: decodeURIComponent(match[1]),
    start: match.index ?? 0
  }));
  return boundaries.map((boundary, index) => ({
    id: boundary.id,
    start: boundary.start,
    end: index + 1 < boundaries.length ? boundaries[index + 1].start : html.length
  }));
}

/**
 * @param {string} html
 * @returns {{ year: string, text: string, links: { title: string, url: string }[] }[]}
 */
export function parseEvents(html) {
  const events = [];
  for (const item of listItems(html)) {
    const text = cleanWiki(item);
    const yearMatch = text.match(/^(前?\d+)年/);
    if (!yearMatch) continue;
    const body = text.slice(yearMatch[0].length).replace(/^[：:\s]+/, '').trim();
    if (body.length < 4) continue;
    const links = anchors(item)
      .filter((link) => link.text && !/^前?\d+年$/.test(link.text))
      .slice(0, 3)
      .map((link) => ({ title: link.text, url: link.url }));
    events.push({ year: yearMatch[1], text: body, links });
  }
  return events;
}

/**
 * @param {string} html
 * @returns {{ year: string, name: string, description: string, pageTitle: string | null, url: string | null, extract: string | null, thumb: string | null }[]}
 */
export function parsePersons(html) {
  const persons = [];
  for (const item of listItems(html)) {
    const text = cleanWiki(item);
    const match = text.match(/^(前?\d+)年[：:]\s*(.+)$/);
    if (!match) continue;
    const rest = match[2].trim();
    const personLink = anchors(item).find((link) => link.text && !/^前?\d+年$/.test(link.text));
    const name = personLink ? personLink.text : rest.split(/[，,（(]/)[0].trim();
    if (!name) continue;
    const description = rest.startsWith(name)
      ? rest.slice(name.length).replace(/^[，,、：:\s]+/, '').trim()
      : rest;
    persons.push({
      year: match[1],
      name,
      description,
      pageTitle: personLink ? personLink.title : null,
      url: personLink ? personLink.url : null,
      extract: null,
      thumb: null
    });
  }
  return persons;
}

/**
 * 维基接口限流保护：串行排队 + 429/5xx 退避重试。
 * @type {number}
 */
let lastWikiRequestAt = 0;
const MIN_GAP_MS = 400;

/**
 * @param {number} ms
 * @param {AbortSignal | undefined} signal
 */
function sleep(ms, signal) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (signal) {
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true }
      );
    }
  });
}

/**
 * @param {string} url
 * @param {{ timeoutMs?: number, signal?: AbortSignal }} [options]
 * @returns {Promise<any>}
 */
async function wikiJson(url, options = {}) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const wait = lastWikiRequestAt + MIN_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait, options.signal);
    lastWikiRequestAt = Date.now();
    try {
      return await fetchJson(url, options);
    } catch (error) {
      const message = String(error?.message || error);
      const retryable = /HTTP (429|500|502|503|504)/.test(message) || message === 'timeout';
      if (!retryable || attempt === 3) throw error;
      await sleep(1500 * (attempt + 1), options.signal);
    }
  }
  throw new Error('维基接口重试失败');
}

/**
 * 一次请求为出生与逝世人物补充中文维基导语与缩略图。
 * @param {any[]} groups
 * @param {{ signal?: AbortSignal }} options
 */
async function enrichPersons(groups, options) {
  const selected = groups.flatMap((list) => list.filter((person) => person.pageTitle).slice(-PERSON_ENRICH_LIMIT));
  const titles = [...new Set(selected.map((person) => person.pageTitle))].slice(0, EXTRACT_LIMIT);
  if (!titles.length) return;
  const url =
    API +
    '?action=query&prop=extracts|pageimages|info&exintro=1&explaintext=1&inprop=url&piprop=thumbnail&pithumbsize=240' +
    '&redirects=1&format=json&formatversion=2&variant=zh-cn&titles=' +
    encodeURIComponent(titles.join('|'));
  const json = await wikiJson(url, { timeoutMs: 20000, signal: options.signal });
  const pages = json?.query?.pages || [];
  const byTitle = new Map(pages.map((page) => [page.title, page]));
  const alias = new Map();
  for (const entry of json?.query?.normalized || []) alias.set(entry.from, entry.to);
  for (const entry of json?.query?.redirects || []) alias.set(entry.from, entry.to);
  const resolve = (title) => {
    let current = title;
    for (let step = 0; step < 4; step += 1) {
      const next = alias.get(current);
      if (!next) break;
      current = next;
    }
    return byTitle.get(current);
  };
  for (const person of selected) {
    const page = resolve(person.pageTitle);
    if (!page) continue;
    person.url = page.fullurl || person.url;
    person.thumb = page.thumbnail?.source || null;
    const extract = truncate(page.extract || '', 190);
    person.extract = extract || null;
  }
}

/**
 * @param {Date} date
 * @param {{ signal?: AbortSignal }} options
 */
async function fetchFeatured(date, options) {
  for (const offset of [0, -1]) {
    const target = new Date(date.getTime() + offset * 86400000);
    const year = target.getFullYear();
    const month = String(target.getMonth() + 1).padStart(2, '0');
    const day = String(target.getDate()).padStart(2, '0');
    try {
      const json = await wikiJson(FEED + '/' + year + '/' + month + '/' + day + '?variant=zh-cn', {
        timeoutMs: 20000,
        signal: options.signal
      });
      if (!json?.tfa && !json?.image) continue;
      const tfa = json.tfa;
      const image = json.image;
      return {
        dateKey: year + '-' + month + '-' + day,
        featured: tfa
          ? {
              title: cleanWiki(tfa.normalizedtitle || tfa.title || ''),
              description: tfa.description ? cleanWiki(tfa.description) : null,
              extract: truncate(tfa.extract || '', 260),
              url: tfa.content_urls?.desktop?.page || null,
              thumb: tfa.thumbnail?.source || null
            }
          : null,
        image: image
          ? {
              title: cleanWiki(image.title || '').replace(/^File:/i, '').replace(/^文件:/, ''),
              description: truncate(image.description?.text || '', 200),
              thumb: image.thumbnail?.source || image.image?.source || null,
              page: typeof image.file_page === 'string' ? image.file_page : null,
              artist: cleanWiki(image.artist?.text || '') || null
            }
          : null
      };
    } catch {
      // 尝试前一天
    }
  }
  return null;
}

/**
 * 抓取某一天的维基内容。
 * @param {Date} date
 * @param {{ signal?: AbortSignal }} [options]
 */
export async function fetchWikiDay(date, options = {}) {
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const pageTitle = month + '月' + day + '日';
  const errors = [];

  const pageJson = await wikiJson(
    API +
      '?action=parse&page=' +
      encodeURIComponent(pageTitle) +
      '&prop=text&format=json&formatversion=2&variant=zh-cn&redirects=1',
    { timeoutMs: 25000, signal: options.signal }
  );
  const html = pageJson?.parse?.text;
  if (typeof html !== 'string' || !html.length) throw new Error('日期页内容不可用');

  const sections = splitSections(html);
  const findSection = (pattern) => sections.find((section) => pattern.test(section.id));
  const eventsSection = findSection(/大事[记記]/);
  const birthsSection = findSection(/^出生$/);
  const deathsSection = findSection(/^逝世$/);
  const holidaysSection = findSection(/节假|節假|节日|節日/);
  if (!eventsSection && !birthsSection && !deathsSection) throw new Error('日期页缺少大事记与人物章节');

  const slice = (section) => (section ? html.slice(section.start, section.end) : '');
  const events = eventsSection
    ? parseEvents(html.slice(eventsSection.start, birthsSection ? birthsSection.start : eventsSection.end))
    : [];
  const births = parsePersons(slice(birthsSection));
  const deaths = parsePersons(slice(deathsSection));
  const holidays = [];
  for (const item of listItems(slice(holidaysSection))) {
    const text = cleanWiki(item);
    if (text.length >= 2 && !holidays.includes(text)) holidays.push(text);
  }

  const seenEvents = new Set();
  const uniqueEvents = events
    .filter((event) => {
      const key = event.year + '|' + event.text;
      if (seenEvents.has(key)) return false;
      seenEvents.add(key);
      return true;
    })
    .sort((a, b) => yearNumber(b.year) - yearNumber(a.year));

  try {
    await enrichPersons([births, deaths], options);
  } catch (error) {
    errors.push({ source: '维基·人物导语', message: String(error?.message || error) });
  }

  // 展示顺序：年份由近到远，带导语与照片的最近若干位排在最前。
  const byYearDesc = (left, right) => yearNumber(right.year) - yearNumber(left.year);
  births.sort(byYearDesc);
  deaths.sort(byYearDesc);

  let featuredInfo = null;
  try {
    featuredInfo = await fetchFeatured(date, options);
  } catch (error) {
    errors.push({ source: '维基·每日特色', message: String(error?.message || error) });
  }
  if (!featuredInfo) errors.push({ source: '维基·每日特色', message: '未取到当日特色内容' });

  return {
    pageTitle,
    pageUrl: 'https://zh.wikipedia.org/wiki/' + encodeURIComponent(pageTitle),
    events: uniqueEvents,
    births,
    deaths,
    holidays,
    featured: featuredInfo?.featured || null,
    image: featuredInfo?.image || null,
    featuredDateKey: featuredInfo?.dateKey || null,
    errors
  };
}
