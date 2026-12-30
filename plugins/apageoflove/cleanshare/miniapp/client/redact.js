import { labels, markCredentials, type } from './detectors.js';

const MAX_TEXT = 1024 * 1024;
const MAX_WORDS = 32768;
const encoder = new TextEncoder();

function checkText(text) {
  if (typeof text !== 'string' || text.length > MAX_TEXT || encoder.encode(text).length > MAX_TEXT) {
    throw new Error('文本须为不超过 1 MiB 的 UTF-8 文字');
  }
}

function checkTerms(terms) {
  if (!Array.isArray(terms) || terms.length > 30) throw new Error('最多添加 30 个自定义词');
  for (const term of terms) {
    if (typeof term !== 'string' || term.length > 160 || [...term].length > 80) {
      throw new Error('自定义词须为不超过 80 个字符的文字');
    }
  }
  return [...new Set(terms)].filter(Boolean);
}

// All rules mark offsets in the unchanged input. A term can overlap another
// term, itself or a built-in match without exposing either end of the overlap.
function markTerms(text, terms, mask) {
  for (const term of terms) {
    let start = text.indexOf(term);
    while (start !== -1) {
      const end = start + term.length;
      mask.fill(type.custom, start, end);
      // Skip only occurrences already fully covered. A new match can begin
      // up to length - 1 positions before the next unmasked character.
      const gap = mask.indexOf(0, end);
      if (gap === -1) break;
      start = text.indexOf(term, gap - term.length + 1);
    }
  }
}

// Require a left boundary before scanning long atoms. Retrying an unbounded
// local part from every character of a log line would be quadratic.
const email = /(?<![\w.%+-])[\w%+-]+(?:\.[\w%+-]+)*@(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z]{2,63}(?![\w-])/gi;
const ipv4 = /(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?!\w|\.\d)/g;
const mobile = /(?<!\w)(?:(?:\+|00)?86[ -]?)?1[3-9]\d(?:[ -]?\d{4}){2}(?!\w)/g;
const keys = /(?<![\w-])(?:(?:sk-|sk_(?:live|test)_|gh[pousr]_|github_pat_|glpat-|xox[baprs]-)[\w-]{8,}|(?:AKIA|ASIA)[A-Z\d]{16}\b|AIza[\w-]{35}|eyJ[\w-]{4,}\.[\w-]+\.[\w-]+)/g;
const privateKey = /-----[ \t]*(BEGIN|END)[ \t]*(?:(?:RSA|DSA|EC|OPENSSH|ENCRYPTED|PGP)[ \t]*)?PRIVATE[ \t]*KEY(?:[ \t]*BLOCK)?[ \t]*-----/gi;
const quotedPath = /(["'`])((?:[a-z]:[\\/]|\\\\|\/(?!\/))[^"'`\r\n]+)\1/gid;
// An unquoted space can be internal to a directory such as Program Files.
// Do not extend the path into arbitrary following prose or a second root.
const path = /(?<![\w.\/\\<])(?:[a-z]:[\\/]|\\\\|\/(?!\/))(?:[^\s"'`<>|:;,!?()[\]{}，。！？；：、]| (?=[\p{L}\d_.-]+(?: \(x86\))?[\\/])| \(x86\)(?=[\\/]))+/giu;

function markBuiltins(text, mask, ocr = false) {
  const cookiePaths = markCredentials(text, mask, ocr);
  for (const [rule, kind] of [[email, type.email], [mobile, type.mobile], [keys, type.token]]) {
    for (const match of text.matchAll(rule)) {
      // A database password followed by @host may itself look like mail.
      if (rule === email && mask[match.index] === type.password) continue;
      mask.fill(kind, match.index, match.index + match[0].length);
    }
  }
  for (const match of text.matchAll(ipv4)) {
    if (match[0].split('.').every(octet => Number(octet) <= 255)) {
      mask.fill(type.ip, match.index, match.index + match[0].length);
    }
  }
  const localPath = start => (!mask[start] || mask[start] === type.custom) && !cookiePaths.has(start);
  for (const match of text.matchAll(quotedPath)) {
    if (localPath(match.indices[2][0])) mask.fill(type.path, ...match.indices[2]);
  }
  for (const match of text.matchAll(path)) {
    // A signature can begin with '/', but it ends before the next query field.
    if (!localPath(match.index)) continue;
    let end = match.index + match[0].length;
    while (text[end - 1] === '.') end--;
    mask.fill(type.path, match.index, end);
  }
  // A single pass also handles truncated logs and repeated BEGIN markers.
  let start;
  for (const match of text.matchAll(privateKey)) {
    if (match[1].toUpperCase() === 'BEGIN') start ??= match.index;
    else if (start !== undefined) {
      mask.fill(type.privateKey, start, match.index + match[0].length);
      start = undefined;
    }
  }
  if (start !== undefined) mask.fill(type.privateKey, start);
}

function* ranges(mask) {
  for (let from = 0; from < mask.length;) {
    while (from < mask.length && !mask[from]) from++;
    if (from === mask.length) return;
    const start = from;
    const gap = mask.indexOf(0, start);
    from = gap < 0 ? mask.length : gap;
    yield [start, from];
  }
}

export function redact(text, terms = [], mode = 'mask') {
  checkText(text);
  const literals = checkTerms(terms);
  const mask = new Uint8Array(text.length);
  markTerms(text, literals, mask);
  markBuiltins(text, mask);
  const parts = [];
  let cursor = 0;
  let count = 0;
  for (const [start, end] of ranges(mask)) {
    const kind = mask[start];
    const replacement = mode === 'label' ? `[${labels[kind]}]` : '***';
    const span = text.slice(start, end);
    // Wrapping can bridge indentation, not just the line ending. Keep that
    // whitespace, but never trim spaces inside a quoted value or literal.
    const wrapped = kind !== type.custom && kind !== type.privateKey && /[\r\n]/.test(span);
    const pattern = wrapped ? /[^ \t\r\n](?:[^\r\n]*[^ \t\r\n])?/g : /[^\r\n]+/g;
    parts.push(text.slice(cursor, start), span.replace(pattern, replacement));
    cursor = end;
    count++;
  }
  parts.push(text.slice(cursor));
  return { text: parts.join(''), count };
}

function ocrWords(lines) {
  if (!Array.isArray(lines) || lines.length > MAX_WORDS) throw new Error('识别行数过多或格式无效');
  const words = [];
  let size = 0;
  let count = 0;
  for (const [line, row] of lines.entries()) {
    if (!Array.isArray(row) || row.length + count > MAX_WORDS) throw new Error('识别词数过多或格式无效');
    count += row.length;
    for (const box of row) {
      if (typeof box?.text !== 'string' || ![box.x, box.y, box.width, box.height].every(Number.isFinite)
          || box.width <= 0 || box.height <= 0 || box.width > 8192 || box.height > 8192
          || Math.abs(box.x) > 8192 || Math.abs(box.y) > 8192) {
        throw new Error('识别文字或坐标无效');
      }
      size += box.text.length + (words.length ? 1 : 0);
      if (size > MAX_TEXT) throw new Error('识别文字过多');
      const text = box.text.trim().replace(/\s+/g, ' ');
      if (text) words.push({ line, text, box });
    }
  }
  return words;
}

// Preserve word ownership in three readings of the same OCR lines. Prefer
// the most precise one for built-ins so "mail alice @ example . org today"
// doesn't accidentally include the two surrounding words in the rectangle.
function readWords(words, mode) {
  const starts = new Uint32Array(words.length);
  const ends = new Uint32Array(words.length);
  let text = '';
  for (const [i, word] of words.entries()) {
    let token = word.text;
    if (mode === 'punctuation') token = token.replace(/ (?=[.@%_+-])|(?<=[.@%_+-]) /g, '');
    if (mode === 'compact') token = token.replaceAll(' ', '');
    if (i && word.line !== words[i - 1].line) text += word.line - words[i - 1].line > 1 ? '\n\n' : '\n';
    else if (i && mode !== 'compact') {
      const prev = words[i - 1];
      // A tiny intra-word gap can split a mailbox into e.g. "samp" and
      // "le@example.org". The second part alone also matches the email rule.
      const gap = word.box.x - prev.box.x - prev.box.width;
      const tight = Math.abs(gap) <= Math.min(prev.box.height, word.box.height) / 4;
      const adjoining = tight || /[.@%_+-]$/.test(prev.text) || /^[.@%_+-]/.test(token);
      if (mode !== 'punctuation' || !adjoining) text += ' ';
    }
    starts[i] = text.length;
    text += token;
    ends[i] = text.length;
  }
  return { text, starts, ends };
}

function recordHits(view, mask, hits, covered, fallback) {
  let first = 0;
  for (const [start, end] of ranges(mask)) {
    while (first < hits.length && view.ends[first] <= start) first++;
    let stop = first;
    let known = false;
    while (stop < hits.length && view.starts[stop] < end) {
      if (covered?.[stop]) known = true;
      stop++;
    }
    if (first === stop || (fallback && known)) continue;
    hits[first] = Math.max(hits[first], stop);
    covered?.fill(1, first, stop);
  }
}

function rectangles(words, hits) {
  const result = [];
  let stop = 0;
  for (let i = 0; i < words.length;) {
    stop = Math.max(stop, hits[i]);
    if (i >= stop) {
      i++;
      continue;
    }
    const line = words[i].line;
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    while (i < stop && words[i].line === line) {
      stop = Math.max(stop, hits[i]);
      const { x, y, width, height } = words[i++].box;
      left = Math.min(left, Math.floor(x) - 3);
      top = Math.min(top, Math.floor(y) - 3);
      right = Math.max(right, Math.ceil(x + width) + 3);
      bottom = Math.max(bottom, Math.ceil(y + height) + 3);
    }
    result.push({ x: left, y: top, width: right - left, height: bottom - top });
  }
  return result;
}

export function suggest(lines, terms = []) {
  const literals = checkTerms(terms);
  const words = ocrWords(lines);
  const hits = new Uint32Array(words.length);
  const covered = new Uint8Array(words.length);
  for (const mode of ['spaced', 'punctuation', 'compact']) {
    const view = readWords(words, mode);
    if (mode === 'spaced') checkText(view.text);
    const mask = new Uint8Array(view.text.length);
    markBuiltins(view.text, mask, mode);
    recordHits(view, mask, hits, covered, mode === 'compact');
    if (literals.length) {
      mask.fill(0);
      markTerms(view.text, literals, mask);
      recordHits(view, mask, hits);
    }
  }
  return rectangles(words, hits);
}
