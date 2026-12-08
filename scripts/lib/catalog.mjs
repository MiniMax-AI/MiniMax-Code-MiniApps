import { lstat, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const BEGIN = '<!-- miniapps-catalog:start -->';
const END = '<!-- miniapps-catalog:end -->';
const LOCALES = {
  en: ['README.md', '| MiniApp | What it does | Author |'],
  'zh-CN': ['README.zh-CN.md', '| MiniApp | 功能 | 作者 |'],
};

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isLine = (value) => typeof value === 'string' && value.trim() === value && value.length > 0
  && !/[\x00-\x1f\x7f]/u.test(value);
const ordered = (a, b) => a < b ? -1 : a > b ? 1 : 0;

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
  if (!isObject(entry) || Object.keys(entry).some((key) => !(Object.hasOwn(LOCALES, key) || key === 'legacyOrder'))) {
    throw new Error('expected en and zh-CN objects, with optional migration-only legacyOrder');
  }
  if (entry.legacyOrder !== undefined && (!Number.isSafeInteger(entry.legacyOrder) || entry.legacyOrder < 1)) {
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
  return { ...entry, label: pkg.label };
}

const cell = (value) => value.replace(/(?<!\\)\|/g, '\\|');
const linkText = (value) => cell(value.replace(/(?<!\\)[\[\]]/g, '\\$&'));

export function renderCatalog(locale, entries) {
  const [, header] = LOCALES[locale];
  const sorted = [...entries].sort((a, b) =>
    (a.legacyOrder ?? Infinity) - (b.legacyOrder ?? Infinity) || ordered(a.label, b.label));
  const rows = sorted.map((entry) => {
    const item = entry[locale];
    const target = entry.label.split('/').map(encodeURIComponent).join('/') + '/' + (item.readme ?? '');
    return '| [' + linkText(item.title) + '](' + target + ') | ' + cell(item.description) + ' | ' + cell(item.credit) + ' |';
  });
  return [header, '| --- | --- | --- |', ...rows].join('\n');
}

function replaceRegion(text, table, file) {
  const lines = text.split('\n');
  const first = lines.indexOf(BEGIN);
  const last = lines.indexOf(END);
  if (first < 0 || last <= first || lines.lastIndexOf(BEGIN) !== first || lines.lastIndexOf(END) !== last) {
    throw new Error(file + ': expected one generated catalog marker pair');
  }
  return [...lines.slice(0, first + 1), table, ...lines.slice(last)].join('\n');
}

export async function refreshCatalog(root, entries, { check = false } = {}) {
  // Prepare both outputs before writing either, so invalid markers cannot cause a partial refresh.
  const outputs = await Promise.all(Object.entries(LOCALES).map(async ([locale, [name]]) => {
    const file = path.join(root, name);
    const before = await readFile(file, 'utf8');
    const after = replaceRegion(before, renderCatalog(locale, entries), name);
    return { file, name, before, after };
  }));
  const changed = outputs.filter(({ before, after }) => before !== after);
  if (!check) await Promise.all(changed.map(({ file, after }) => writeFile(file, after)));
  return changed.map(({ name }) => name);
}
