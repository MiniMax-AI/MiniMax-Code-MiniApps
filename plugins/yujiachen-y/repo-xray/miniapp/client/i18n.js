/**
 * Language selection for the Repo X-Ray page.
 *
 * Chinese stays in the code as the default; this module holds the English for
 * every user-visible string and swaps between them. The choice is remembered in
 * localStorage, so it survives a reload and the next launch; sessionStorage
 * takes over when the browser will not write to localStorage.
 */
import { STRINGS } from './strings.js';

const DEFAULT_LANG = 'zh';
export const STORAGE_KEY = 'rr-lang';

function readStored() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'en' || saved === 'zh') return saved;
  } catch {}
  try {
    const saved = sessionStorage.getItem(STORAGE_KEY);
    if (saved === 'en' || saved === 'zh') return saved;
  } catch {}
  return DEFAULT_LANG;
}

// Read at module load: the page's own constants call t() while this module is
// still initialising, so the language has to be known before that happens.
let lang = readStored();

/** The active language. */
export const getLang = () => lang;

function setLang(next) {
  lang = next === 'en' ? 'en' : 'zh';
  try {
    localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    try {
      sessionStorage.setItem(STORAGE_KEY, lang);
      // The old value would shadow the new one on the next load, so drop it.
      localStorage.removeItem(STORAGE_KEY);
    } catch {}
  }
  return lang;
}

/** Switch between the two languages and remember the choice. */
export function toggleLang() {
  return setLang(lang === 'en' ? 'zh' : 'en');
}



/** BCP 47 tag for dates and numbers, so they follow the interface language. */
export const localeTag = () => (lang === 'en' ? 'en-US' : 'zh-CN');

/** Fill the placeholders in one pass, so a value that looks like one is left alone. */
function fill(template, args) {
  return template.replace(/\{(\d+)\}/g, (whole, i) => (Number(i) < args.length ? String(args[Number(i)]) : whole));
}

/** The English for a key; a key with two readings gives the first. */
const reading = (entry, i) => (Array.isArray(entry) ? entry[i] : entry);

/** The string for the active language; the key is the Chinese text, {0} placeholders filled in order. */
export function t(key, ...args) {
  return fill(lang === 'en' ? (reading(STRINGS[key], 0) ?? key) : key, args);
}

/** The second English reading of a Chinese text that needs two; the Chinese is the same. */
export function tAlt(key, ...args) {
  return fill(lang === 'en' ? (reading(STRINGS[key], 1) ?? key) : key, args);
}

// The history is language-neutral, so two labels that the Node side bakes into
// a name or a path are marked in Chinese and swapped for display.
const MARKERS = { '（令牌）': ' (token)', '（根目录）': ' (root)' };

/** A name without the markers the history bakes in, for showing its first letters. */
export function plainName(s) {
  if (typeof s !== 'string') return '';
  let out = s;
  for (const zh of Object.keys(MARKERS)) out = out.split(zh).join('');
  return out.trim();
}

/** A name or path from the report, with the markers the history bakes in shown in the active language. */
export function displayText(s) {
  if (typeof s !== 'string' || lang === 'zh') return typeof s === 'string' ? s : '';
  let out = s;
  for (const [zh, en] of Object.entries(MARKERS)) out = out.split(zh).join(en);
  return out;
}
