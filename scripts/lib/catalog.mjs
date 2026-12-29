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

function findMatchingBackticks(text, from, runLen) {
  let i = from;
  while (i < text.length) {
    const idx = text.indexOf('`', i);
    if (idx < 0) return -1;
    let end = idx + 1;
    while (end < text.length && text.charCodeAt(end) === 0x60) end += 1;
    if (end - idx === runLen) return idx;
    i = end;
  }
  return -1;
}

const escapeAngles = (segment) => segment.replace(/</g, '&lt;').replace(/>/g, '&gt;');

function escapeHtmlOutsideCode(value) {
  let out = '';
  let i = 0;
  while (i < value.length) {
    const tick = value.indexOf('`', i);
    if (tick < 0) {
      out += escapeAngles(value.slice(i));
      break;
    }
    out += escapeAngles(value.slice(i, tick));
    let tickEnd = tick + 1;
    while (tickEnd < value.length && value.charCodeAt(tickEnd) === 0x60) tickEnd += 1;
    const runLen = tickEnd - tick;
    const close = findMatchingBackticks(value, tickEnd, runLen);
    if (close < 0) {
      out += value.slice(tick, tickEnd);
      i = tickEnd;
    } else {
      out += value.slice(tick, close + runLen);
      i = close + runLen;
    }
  }
  return out;
}

function cleanTruncatedFragment(fragment) {
  let s = fragment;
  if ((s.match(/`/g) || []).length % 2 === 1) s = s.slice(0, s.lastIndexOf('`')).trimEnd();
  if ((s.match(/\*\*/g) || []).length % 2 === 1) s = s.slice(0, s.lastIndexOf('**')).trimEnd();
  if (s.lastIndexOf('[') > s.lastIndexOf(')')) s = s.slice(0, s.lastIndexOf('[')).trimEnd();
  while ((s.match(/\(/g) || []).length > (s.match(/\)/g) || []).length) {
    s = s.slice(0, s.lastIndexOf('(')).trimEnd();
  }
  while ((s.match(/（/g) || []).length > (s.match(/）/g) || []).length) {
    s = s.slice(0, s.lastIndexOf('（')).trimEnd();
  }
  return s.replace(/[，、；：,;:—–\-\s]+$/u, '');
}

export function summarizeDescription(text, locale) {
  assertLocale(locale);
  const stripped = locale === 'en'
    ? text.replace(/(?:\.\s+|\s*;\s*)Requires\s+MiniMax\s+Code\b.*$/i, (m, off) => (off >= 40 ? '' : m))
    : text.replace(/(?:[。；]\s*|\s+)需要\s*MiniMax\s*Code\b.*$/i, (m, off) => (off >= 18 ? '' : m));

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
  while (idx > 25 && /[A-Za-z0-9._/-]/.test(stripped[idx - 1]) && /[A-Za-z0-9._/-]/.test(stripped[idx])) {
    idx -= 1;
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

const gridTitle = (value) => escapeHtmlOutsideCode(value.replace(/(?<!\\)[\[\]]/g, '\\$&'));

function renderGridCell(locale, entry, { showIcons = false } = {}) {
  const item = entry[locale];
  const pkgPath = encodePath(entry.label);
  const target = pkgPath + '/' + (item.readme ? encodeURIComponent(item.readme) : '');
  const iconPrefix = showIcons && entry.icon
    ? `[<img src="${pkgPath}/${encodePath(entry.icon)}" width="20" height="20" alt="" align="absmiddle">](${target}) `
    : '';
  const summary = escapeHtmlOutsideCode(summarizeDescription(item.description, locale));
  const credit = escapeHtmlOutsideCode(item.credit);
  return `<td width="50%" valign="top">\n\n${iconPrefix}**[${gridTitle(item.title)}](${target})** · <sub>${credit}</sub><br>${summary}\n\n</td>`;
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
