import { lstat, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ICON_PATH } from './contract.mjs';

const CATALOG_BEGIN = '<!-- miniapps-catalog:start -->';
const CATALOG_END = '<!-- miniapps-catalog:end -->';
const SHOWCASE_BEGIN = '<!-- miniapps-showcase:start -->';
const SHOWCASE_END = '<!-- miniapps-showcase:end -->';
const LOCALES = {
  en: ['README.md', '| MiniApp | What it does | Author |', 'Official & Featured'],
  'zh-CN': ['README.zh-CN.md', '| MiniApp | 功能 | 作者 |', '官方与精选'],
};

export const SECTIONS = Object.freeze([
  Object.freeze({ id: 'agents', en: 'Agent Collaboration & Workflows', 'zh-CN': 'Agent 协作与工作流' }),
  Object.freeze({ id: 'code', en: 'Code, Git & DevOps', 'zh-CN': '开发、Git 与终端运维' }),
  Object.freeze({ id: 'media', en: 'Creative Studio, Video & 3D', 'zh-CN': '影像、3D 与创作工坊' }),
  Object.freeze({ id: 'office', en: 'Writing, Productivity & Business', 'zh-CN': '写作、办公与业务运营' }),
  Object.freeze({ id: 'usage', en: 'Models, Quota & Config', 'zh-CN': '模型、Token 用量与配置' }),
  Object.freeze({ id: 'life', en: 'Desktop Companions, Learning & Lifestyle', 'zh-CN': '桌面陪伴、学习与生活娱乐' }),
]);

const SECTION_IDS = new Set(SECTIONS.map((s) => s.id));
const CATEGORY_SECTION = new Map([
  ['Code', 'code'],
  ['Studio', 'media'],
  ['Design & Sites', 'media'],
  ['Office', 'office'],
  ['Business', 'office'],
  ['Sales', 'office'],
  ['Productivity', 'office'],
  ['Science & Healthcare', 'office'],
  ['Education', 'life'],
  ['Other', 'life'],
]);

const ALLOWED_KEYS = new Set([...Object.keys(LOCALES), 'section', 'featured', 'legacyOrder']);

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isLine = (value) => typeof value === 'string' && value.trim() === value && value.length > 0
  && !/[\x00-\x1f\x7f]/u.test(value);
const isPositiveInt = (value) => Number.isSafeInteger(value) && value >= 1;
const ordered = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const encodePath = (relPath) => relPath.split('/').map(encodeURIComponent).join('/');
const HAN_RE = /\p{Script=Han}/u;
const LOWER_ASCII_RE = /[a-z]/;

function isPrintableAscii(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) return false;
  }
  return true;
}

const isEnglishPhrase = (value) => value.length >= 2 && isPrintableAscii(value) && LOWER_ASCII_RE.test(value);
const isBilingualPair = (a, b) => (isEnglishPhrase(a) && HAN_RE.test(b)) || (HAN_RE.test(a) && isEnglishPhrase(b));

function splitSpacedSeparator(title, sep) {
  let matchIdx = -1;
  let from = 1;
  while (from + sep.length < title.length) {
    const idx = title.indexOf(sep, from);
    if (idx < 0 || idx + sep.length >= title.length) break;
    if (title.charCodeAt(idx - 1) <= 0x20 && title.charCodeAt(idx + sep.length) <= 0x20) {
      if (matchIdx >= 0) return null;
      matchIdx = idx;
    }
    from = idx + sep.length;
  }
  if (matchIdx < 0) return null;
  const left = title.slice(0, matchIdx).trim();
  const right = title.slice(matchIdx + sep.length).trim();
  return left && right ? [left, right] : null;
}

function splitTrailingParen(title) {
  let openChar;
  if (title.endsWith(')')) openChar = '(';
  else if (title.endsWith('）')) openChar = '（';
  else return null;
  const openIdx = title.lastIndexOf(openChar);
  if (openIdx <= 0) return null;
  const outer = title.slice(0, openIdx).trim();
  const inner = title.slice(openIdx + 1, -1).trim();
  if (!outer || !inner || /[()（）]/.test(inner)) return null;
  return [outer, inner];
}

export function hasBilingualConcatenatedTitle(enTitle, zhTitle) {
  for (const sep of ['/', '|']) {
    for (const title of [enTitle, zhTitle]) {
      const pair = splitSpacedSeparator(title, sep);
      if (pair && isBilingualPair(pair[0], pair[1])) return true;
    }
  }
  if (enTitle !== zhTitle) {
    const enDot = splitSpacedSeparator(enTitle, '·');
    if (enDot && isBilingualPair(enDot[0], enDot[1])) return true;
    const zhDot = splitSpacedSeparator(zhTitle, '·');
    if (zhDot && HAN_RE.test(zhDot[0]) && zhDot[1].toLowerCase() === enTitle.toLowerCase() && isEnglishPhrase(zhDot[1])) {
      return true;
    }
  }
  for (const title of [enTitle, zhTitle]) {
    const pair = splitTrailingParen(title);
    if (pair && isBilingualPair(pair[0], pair[1])) return true;
  }
  return false;
}

function assertLocale(locale) {
  if (typeof locale !== 'string' || !Object.hasOwn(LOCALES, locale)) {
    throw new Error('unknown locale: ' + String(locale));
  }
}

export function githubSlug(heading) {
  return heading.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '').replace(/ /g, '-');
}

async function readManifestDefaults(pkgDir) {
  let manifest;
  try {
    manifest = JSON.parse(await readFile(path.join(pkgDir, '.minimax-plugin', 'plugin.json'), 'utf8'));
  } catch {
    return {};
  }
  if (!isObject(manifest)) return {};
  const section = typeof manifest.category === 'string' ? CATEGORY_SECTION.get(manifest.category) : undefined;
  let icon;
  if (typeof manifest.icon === 'string' && ICON_PATH.test(manifest.icon)) {
    try {
      const iconFile = path.join(pkgDir, manifest.icon);
      if ((await lstat(iconFile)).isFile()) {
        const rel = path.relative(await realpath(pkgDir), await realpath(iconFile)).split(path.sep).join('/');
        if (rel === manifest.icon) icon = manifest.icon;
      }
    } catch {
      icon = undefined;
    }
  }
  return { section, icon };
}

// Catalog entries are repository metadata, not part of the Mini App manifest.
export async function readCatalogEntry(pkg) {
  const filename = path.join(pkg.dir, 'catalog.json');
  let entry;
  try {
    if (!(await lstat(filename)).isFile()) throw new Error('must be a regular file');
    entry = JSON.parse(await readFile(filename, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('add a catalog.json with an English and Chinese listing');
    throw new Error('cannot read catalog.json: ' + error.message);
  }
  if (!isObject(entry) || Object.keys(entry).some((key) => !ALLOWED_KEYS.has(key))) {
    throw new Error('expected en and zh-CN objects, with optional section and featured');
  }
  if (entry.section !== undefined && (typeof entry.section !== 'string' || !SECTION_IDS.has(entry.section))) {
    throw new Error('section must be one of: ' + [...SECTION_IDS].join(', '));
  }
  if (entry.featured !== undefined && !isPositiveInt(entry.featured)) {
    throw new Error('featured must be a positive integer');
  }
  if (entry.legacyOrder !== undefined && !isPositiveInt(entry.legacyOrder)) {
    throw new Error('legacyOrder must be a positive integer');
  }

  for (const locale of Object.keys(LOCALES)) {
    const item = entry[locale];
    if (!isObject(item) || Object.keys(item).some((k) => !['title', 'description', 'readme', 'credit'].includes(k))) {
      throw new Error(locale + ': expected title, description and credit, with optional readme');
    }
    if (!isLine(item.title) || !isLine(item.description) || !isLine(item.credit)) {
      throw new Error(locale + ': title, description and credit must be nonempty single lines');
    }
    if (item.readme !== undefined) {
      // Render a package-relative filename. Do not accept paths, URLs or symlink targets.
      if (typeof item.readme !== 'string' || !/^README(?:[._-][A-Za-z0-9-]+)?\.md$/i.test(item.readme)) {
        throw new Error(locale + ': readme must be a README filename in this package');
      }
      const file = await lstat(path.join(pkg.dir, item.readme)).catch((error) => {
        if (error.code === 'ENOENT') return undefined;
        throw error;
      });
      if (!file?.isFile()) throw new Error(locale + ': README is not a regular file: ' + item.readme);
    }
  }
  const defaults = await readManifestDefaults(pkg.dir);
  const sectionExplicit = entry.section !== undefined;
  const section = entry.section ?? defaults.section ?? 'life';
  return {
    ...entry,
    label: pkg.label,
    section,
    sectionExplicit,
    ...(defaults.icon ? { icon: defaults.icon } : {}),
  };
}

const cell = (value) => value.replace(/(?<!\\)\|/g, '\\|');
const linkText = (value) => cell(value.replace(/(?<!\\)[\[\]]/g, '\\$&'));
const sortByLocaleTitle = (locale) => (a, b) =>
  ordered(a[locale].title.toLowerCase(), b[locale].title.toLowerCase()) || ordered(a.label, b.label);

const ASCII_TOKEN_CHAR = /[A-Za-z0-9._/-]/;
const TRAILING_PUNCT = new Set([...'，、；：,;:—–-']);

function isBackslashEscaped(text, idx) {
  let slashes = 0;
  for (let p = idx - 1; p >= 0 && text.charCodeAt(p) === 0x5c; p -= 1) slashes += 1;
  return slashes % 2 === 1;
}

// Single-pass CommonMark code-span scanner: O(n) even on repeated unmatched backtick runs.
function scanCodeSpans(text) {
  const runs = [];
  const byLen = new Map();
  for (let i = 0; i < text.length;) {
    const idx = text.indexOf('`', i);
    if (idx < 0) break;
    if (isBackslashEscaped(text, idx)) {
      // Outside a code span, a backslash escapes only the single backtick immediately following it.
      // Record it as a 1-char escaped run so it can still close an already-open 1-backtick span if needed,
      // while letting any remaining adjacent backticks at idx + 1 form their own unescaped run.
      const runIndex = runs.length;
      runs.push({ start: idx, end: idx + 1, len: 1, escapedOpen: true });
      let list = byLen.get(1);
      if (!list) {
        list = [];
        byLen.set(1, list);
      }
      list.push(runIndex);
      i = idx + 1;
      continue;
    }
    let end = idx + 1;
    while (end < text.length && text.charCodeAt(end) === 0x60) end += 1;
    const len = end - idx;
    const runIndex = runs.length;
    runs.push({ start: idx, end, len, escapedOpen: false });
    let list = byLen.get(len);
    if (!list) {
      list = [];
      byLen.set(len, list);
    }
    list.push(runIndex);
    i = end;
  }

  const spans = [];
  let firstUnclosed = -1;
  const cursors = new Map();
  for (let r = 0; r < runs.length;) {
    const open = runs[r];
    if (open.escapedOpen) {
      r += 1;
      continue;
    }
    const list = byLen.get(open.len);
    let c = cursors.get(open.len) ?? 0;
    while (c < list.length && list[c] <= r) c += 1;
    if (c >= list.length) {
      cursors.set(open.len, c);
      if (firstUnclosed < 0) firstUnclosed = open.start;
      r += 1;
      continue;
    }
    const closeRunIdx = list[c];
    cursors.set(open.len, c + 1);
    spans.push([open.start, runs[closeRunIdx].end]);
    r = closeRunIdx + 1;
  }
  return { spans, firstUnclosed };
}

const ASCII_PUNCT_RE = /^[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]$/;
const SAFE_HTTP_URL_RE = /^https?:\/\/[^\s"'<>()]+$/i;
const escapeHtml = (value) => value
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

function renderPlainOrBoldHtml(segment) {
  let out = '';
  let noMoreBold = false;
  for (let i = 0; i < segment.length;) {
    if (segment[i] === '\\' && i + 1 < segment.length && ASCII_PUNCT_RE.test(segment[i + 1])) {
      out += escapeHtml(segment[i + 1]);
      i += 2;
      continue;
    }
    if (!noMoreBold && segment[i] === '*' && segment[i + 1] === '*') {
      let close = -1;
      for (let j = i + 2; j + 1 < segment.length; j += 1) {
        if (segment[j] === '\\' && j + 1 < segment.length) {
          j += 1;
          continue;
        }
        if (segment[j] === '*' && segment[j + 1] === '*') {
          close = j;
          break;
        }
      }
      if (close < 0) {
        noMoreBold = true;
      } else if (close > i + 2) {
        let inner = '';
        for (let k = i + 2; k < close; k += 1) {
          if (segment[k] === '\\' && k + 1 < close && ASCII_PUNCT_RE.test(segment[k + 1])) k += 1;
          inner += escapeHtml(segment[k]);
        }
        out += `<strong>${inner}</strong>`;
        i = close + 2;
        continue;
      }
    }
    out += escapeHtml(segment[i]);
    i += 1;
  }
  return out;
}

function renderTextSegmentHtml(segment, { allowLinks = false } = {}) {
  if (!allowLinks) return renderPlainOrBoldHtml(segment);
  let out = '';
  let plainStart = 0;
  for (let i = 0; i < segment.length;) {
    if (segment[i] === '\\' && i + 1 < segment.length) {
      i += 2;
      continue;
    }
    if (segment[i] === '[') {
      let openBracket = i;
      let closeBracket = -1;
      for (let j = i + 1; j < segment.length; j += 1) {
        if (segment[j] === '\\' && j + 1 < segment.length) {
          j += 1;
          continue;
        }
        if (segment[j] === '[') {
          openBracket = j;
          continue;
        }
        if (segment[j] === ']') {
          closeBracket = j;
          break;
        }
      }
      if (closeBracket < 0) break;
      if (closeBracket > openBracket + 1 && segment[closeBracket + 1] === '(') {
        let k = closeBracket + 2;
        while (k < segment.length && segment.charCodeAt(k) > 0x20 && !'()"\'<>'.includes(segment[k])) {
          k += 1;
        }
        if (k > closeBracket + 2 && segment[k] === ')') {
          const url = segment.slice(closeBracket + 2, k);
          if (SAFE_HTTP_URL_RE.test(url)) {
            out += renderPlainOrBoldHtml(segment.slice(plainStart, openBracket));
            const label = renderPlainOrBoldHtml(segment.slice(openBracket + 1, closeBracket));
            out += `<a href="${escapeHtml(url)}">${label}</a>`;
            i = k + 1;
            plainStart = i;
            continue;
          }
        }
      }
      i = closeBracket + 1;
      continue;
    }
    i += 1;
  }
  out += renderPlainOrBoldHtml(segment.slice(plainStart));
  return out;
}

function renderInlineHtml(value, options = {}) {
  const { spans } = scanCodeSpans(value);
  if (spans.length === 0) return renderTextSegmentHtml(value, options);
  let out = '';
  let pos = 0;
  for (const [start, end] of spans) {
    out += renderTextSegmentHtml(value.slice(pos, start), options);
    let tickLen = 0;
    while (start + tickLen < end && value.charCodeAt(start + tickLen) === 0x60) tickLen += 1;
    let inner = value.slice(start + tickLen, end - tickLen);
    if (inner.length >= 2 && inner.startsWith(' ') && inner.endsWith(' ') && inner.trim().length > 0) {
      inner = inner.slice(1, -1);
    }
    out += `<code>${escapeHtml(inner)}</code>`;
    pos = end;
  }
  out += renderTextSegmentHtml(value.slice(pos), options);
  return out;
}

function stripRequirementSuffix(text, locale) {
  const lower = text.toLowerCase();
  if (locale === 'en') {
    const needle = 'requires minimax code';
    let from = 40;
    while (from < lower.length) {
      const idx = lower.indexOf(needle, from);
      if (idx < 0) return text;
      const after = idx + needle.length;
      if (after < lower.length && /[a-z0-9]/i.test(lower[after])) {
        from = after;
        continue;
      }
      let p = idx - 1;
      while (p >= 0 && text.charCodeAt(p) <= 0x20) p -= 1;
      if (p >= 40 && (text[p] === '.' || text[p] === ';')) {
        let cut = p;
        while (cut > 0 && text.charCodeAt(cut - 1) <= 0x20) cut -= 1;
        if (cut >= 40) return text.slice(0, cut);
      }
      from = after;
    }
    return text;
  }

  let from = 18;
  while (from < text.length) {
    const idx = text.indexOf('需要', from);
    if (idx < 0) return text;
    let q = idx + 2;
    while (q < text.length && text.charCodeAt(q) <= 0x20) q += 1;
    if (lower.startsWith('minimax code', q)) {
      let p = idx - 1;
      while (p >= 0 && text.charCodeAt(p) <= 0x20) p -= 1;
      const hasPunct = p >= 0 && (text[p] === '。' || text[p] === '；');
      const sepBefore = p < idx - 1 || hasPunct;
      let cutAt = hasPunct ? p : p + 1;
      while (cutAt > 0 && text.charCodeAt(cutAt - 1) <= 0x20) cutAt -= 1;
      if (sepBefore && cutAt >= 18) return text.slice(0, cutAt);
    }
    from = idx + 2;
  }
  return text;
}

function trimDanglingSurrogate(value) {
  if (value.length === 0) return value;
  const last = value.charCodeAt(value.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? value.slice(0, -1) : value;
}

function trimTrailingPunctuation(value) {
  let end = value.length;
  while (end > 0 && (value.charCodeAt(end - 1) <= 0x20 || TRAILING_PUNCT.has(value[end - 1]))) {
    end -= 1;
  }
  return value.slice(0, end);
}

function findCodeSpanEnd(spans, spanCursor, index) {
  let c = spanCursor;
  while (c < spans.length && spans[c][1] <= index) c += 1;
  return { cursor: c, end: c < spans.length && spans[c][0] <= index ? spans[c][1] : -1 };
}

function cleanTruncatedFragment(fragment) {
  let s = trimDanglingSurrogate(fragment);
  let { spans, firstUnclosed } = scanCodeSpans(s);
  if (firstUnclosed >= 0) {
    s = trimDanglingSurrogate(s.slice(0, firstUnclosed));
    ({ spans } = scanCodeSpans(s));
  }

  let cutAt = s.length;
  let spanCursor = 0;
  const boldStarts = [];
  const asciiParens = [];
  const cjkParens = [];

  for (let i = 0; i < s.length;) {
    const span = findCodeSpanEnd(spans, spanCursor, i);
    spanCursor = span.cursor;
    if (span.end >= 0) {
      i = span.end;
      continue;
    }
    const ch = s[i];
    if (ch === '\\' && i + 1 < s.length) {
      i += 2;
      continue;
    }
    if (ch === '[') {
      let j = i + 1;
      let closeBracket = -1;
      let localCursor = spanCursor;
      while (j < s.length) {
        const innerSpan = findCodeSpanEnd(spans, localCursor, j);
        localCursor = innerSpan.cursor;
        if (innerSpan.end >= 0) {
          j = innerSpan.end;
          continue;
        }
        if (s[j] === '\\' && j + 1 < s.length) {
          j += 2;
          continue;
        }
        if (s[j] === ']') {
          closeBracket = j;
          break;
        }
        j += 1;
      }
      if (closeBracket < 0) {
        cutAt = Math.min(cutAt, i);
        break;
      }
      if (closeBracket + 1 < s.length && s[closeBracket + 1] === '(') {
        let depth = 1;
        let k = closeBracket + 2;
        while (k < s.length && depth > 0) {
          if (s[k] === '\\' && k + 1 < s.length) {
            k += 2;
            continue;
          }
          if (s[k] === '(') depth += 1;
          else if (s[k] === ')') depth -= 1;
          k += 1;
        }
        if (depth > 0) {
          cutAt = Math.min(cutAt, i);
          break;
        }
        i = k;
        continue;
      }
      i = closeBracket + 1;
      continue;
    }
    if (ch === '*' && s[i + 1] === '*') {
      boldStarts.push(i);
      i += 2;
      continue;
    }
    if (ch === '(') asciiParens.push(i);
    else if (ch === ')' && asciiParens.length > 0) asciiParens.pop();
    else if (ch === '（') cjkParens.push(i);
    else if (ch === '）' && cjkParens.length > 0) cjkParens.pop();
    i += 1;
  }

  if (asciiParens.length > 0) cutAt = Math.min(cutAt, asciiParens[0]);
  if (cjkParens.length > 0) cutAt = Math.min(cutAt, cjkParens[0]);
  const keptBolds = boldStarts.filter((pos) => pos < cutAt);
  if (keptBolds.length % 2 === 1) cutAt = Math.min(cutAt, keptBolds[keptBolds.length - 1]);

  if (cutAt < s.length) s = trimDanglingSurrogate(s.slice(0, cutAt));
  return trimTrailingPunctuation(s);
}

export function summarizeDescription(text, locale) {
  assertLocale(locale);
  const stripped = stripRequirementSuffix(text, locale);

  const max = locale === 'en' ? 135 : 62;
  const slack = locale === 'en' ? 15 : 8;
  if (stripped.length <= max + slack) return stripped;

  if (locale === 'en') {
    const head = stripped.slice(0, max + 1);
    let sentenceIdx = -1;
    for (const m of head.matchAll(/\.\s+(?=[A-Z0-9*])/g)) {
      if (m.index >= 45 && m.index <= max) sentenceIdx = m.index;
    }
    if (sentenceIdx >= 0) return cleanTruncatedFragment(stripped.slice(0, sentenceIdx)) + '.';

    let clauseIdx = -1;
    for (const m of head.matchAll(/(?:;|,|\s—)\s+/g)) {
      if (m.index >= 75 && m.index <= max) clauseIdx = m.index;
    }
    let cut = clauseIdx >= 0 ? stripped.slice(0, clauseIdx) : stripped.slice(0, max);
    if (clauseIdx < 0) {
      const space = cut.lastIndexOf(' ');
      if (space >= 65) cut = cut.slice(0, space);
    }
    return cleanTruncatedFragment(cut) + '…';
  }

  const head = stripped.slice(0, max + 1);
  let sentenceIdx = -1;
  for (const m of head.matchAll(/。/g)) {
    if (m.index >= 20 && m.index < max) sentenceIdx = m.index;
  }
  if (sentenceIdx >= 0) return cleanTruncatedFragment(stripped.slice(0, sentenceIdx)) + '。';

  let clauseIdx = -1;
  for (const m of head.matchAll(/[；，、]/g)) {
    if (m.index >= 28 && m.index <= max) clauseIdx = m.index;
  }
  if (clauseIdx >= 0) return cleanTruncatedFragment(stripped.slice(0, clauseIdx)) + '…';

  let idx = max;
  if (idx > 0 && stripped.charCodeAt(idx - 1) >= 0xd800 && stripped.charCodeAt(idx - 1) <= 0xdbff) {
    idx -= 1;
  }
  if (idx < stripped.length && ASCII_TOKEN_CHAR.test(stripped[idx - 1]) && ASCII_TOKEN_CHAR.test(stripped[idx])) {
    let tokenStart = idx - 1;
    while (tokenStart > 0 && ASCII_TOKEN_CHAR.test(stripped[tokenStart - 1])) {
      tokenStart -= 1;
    }
    if (tokenStart > 0) idx = tokenStart;
  }
  return cleanTruncatedFragment(stripped.slice(0, idx)) + '…';
}

function renderTable(locale, items) {
  const [, header] = LOCALES[locale];
  const rows = items.map((entry) => {
    const item = entry[locale];
    const pkgPath = encodePath(entry.label);
    const target = pkgPath + '/' + (item.readme ? encodeURIComponent(item.readme) : '');
    return '| [' + linkText(item.title) + '](' + target + ') | ' + cell(item.description) + ' | ' + cell(item.credit) + ' |';
  });
  return [header, '| --- | --- | --- |', ...rows].join('\n');
}

function renderGridCell(locale, entry, { showIcons = false } = {}) {
  const item = entry[locale];
  const pkgPath = encodePath(entry.label);
  const target = pkgPath + '/' + (item.readme ? encodeURIComponent(item.readme) : '');
  const iconPrefix = showIcons && entry.icon
    ? `<a href="${target}"><img src="${pkgPath}/${encodePath(entry.icon)}" width="20" height="20" alt="" align="absmiddle"></a> `
    : '';
  const titleHtml = `<a href="${target}"><strong>${escapeHtml(item.title)}</strong></a>`;
  const creditHtml = renderInlineHtml(item.credit, { allowLinks: true });
  const summaryHtml = renderInlineHtml(summarizeDescription(item.description, locale), { allowLinks: true });
  return `<td width="50%" valign="top">${iconPrefix}${titleHtml} · <sub>${creditHtml}</sub><br>${summaryHtml}</td>`;
}

function renderGrid(locale, items, options = {}) {
  const rows = [];
  for (let i = 0; i < items.length; i += 2) {
    const left = renderGridCell(locale, items[i], options);
    const right = i + 1 < items.length
      ? renderGridCell(locale, items[i + 1], options)
      : '<td width="50%" valign="top"></td>';
    rows.push(`<tr>\n${left}\n${right}\n</tr>`);
  }
  return `<table width="100%">\n${rows.join('\n')}\n</table>`;
}

// Single uninterrupted Markdown table kept under miniapps-catalog markers for MiniApp Market clients.
// Featured entries lead in rank order so MiniApp Market's Discover tab surfaces them first.
export function renderCatalog(locale, entries) {
  assertLocale(locale);
  const sorted = [...entries].sort((a, b) =>
    (a.featured ?? Infinity) - (b.featured ?? Infinity) || sortByLocaleTitle(locale)(a, b));
  return renderTable(locale, sorted);
}

// Visible two-column card showcase with jump bar, Official & Featured icons, and six balanced sections.
export function renderShowcase(locale, entries) {
  assertLocale(locale);
  if (entries.length === 0) return '';
  const [, , featuredHeading] = LOCALES[locale];
  const featuredEntries = entries
    .filter((entry) => entry.featured !== undefined)
    .sort((a, b) => a.featured - b.featured || ordered(a.label, b.label));

  const activeSections = SECTIONS.map((sec) => {
    const items = entries
      .filter((entry) => (SECTION_IDS.has(entry.section) ? entry.section : 'life') === sec.id)
      .sort(sortByLocaleTitle(locale));
    return { sec, items };
  }).filter(({ items }) => items.length > 0);

  if (featuredEntries.length === 0 && activeSections.length === 1) {
    return renderGrid(locale, activeSections[0].items);
  }

  const jumpLinks = [];
  if (featuredEntries.length > 0) {
    jumpLinks.push(`[${featuredHeading}](#${githubSlug(featuredHeading)})`);
  }
  for (const { sec, items } of activeSections) {
    const title = sec[locale];
    const count = locale === 'en' ? ` (${items.length})` : `（${items.length}）`;
    jumpLinks.push(`[${title}](#${githubSlug(title)})${count}`);
  }
  const summaryPrefix = locale === 'en'
    ? `**${entries.length} MiniApps** — `
    : `**共收录 ${entries.length} 款 MiniApp** — `;

  const blocks = [summaryPrefix + jumpLinks.join(' · ')];
  if (featuredEntries.length > 0) {
    blocks.push(`### ${featuredHeading}\n\n${renderGrid(locale, featuredEntries, { showIcons: true })}`);
  }
  for (const { sec, items } of activeSections) {
    blocks.push(`### ${sec[locale]}\n\n${renderGrid(locale, items)}`);
  }
  return blocks.join('\n\n');
}

function replaceRegion(text, begin, end, content, file, label) {
  const lines = text.split('\n');
  const first = lines.indexOf(begin);
  const last = lines.indexOf(end);
  if (first < 0 || last <= first || lines.lastIndexOf(begin) !== first || lines.lastIndexOf(end) !== last) {
    throw new Error(`${file}: expected one generated ${label} marker pair`);
  }
  return [...lines.slice(0, first + 1), content, ...lines.slice(last)].join('\n');
}

function hasShowcaseMarkers(text) {
  const lines = text.split('\n');
  return lines.includes(SHOWCASE_BEGIN) || lines.includes(SHOWCASE_END);
}

export async function refreshCatalog(root, entries, { check = false } = {}) {
  // Prepare both outputs before writing either, so invalid markers cannot cause a partial refresh.
  const outputs = await Promise.all(Object.entries(LOCALES).map(async ([locale, [name]]) => {
    const file = path.join(root, name);
    const before = await readFile(file, 'utf8');
    let after = before;
    if (hasShowcaseMarkers(after)) {
      after = replaceRegion(after, SHOWCASE_BEGIN, SHOWCASE_END, renderShowcase(locale, entries), name, 'showcase');
    }
    after = replaceRegion(after, CATALOG_BEGIN, CATALOG_END, renderCatalog(locale, entries), name, 'catalog');
    return { file, name, before, after };
  }));
  const changed = outputs.filter(({ before, after }) => before !== after);
  if (!check) await Promise.all(changed.map(({ file, after }) => writeFile(file, after)));
  return changed.map(({ name }) => name);
}
