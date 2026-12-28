// Line numbers, source snippets, and a blanker that removes comments and string literals while
// keeping every newline, so a match still points at the line it came from.

const REGEX_PRECEDING_CHARS = new Set('(,=:[!&|?{};+-*%~^<>');
const REGEX_PRECEDING_WORDS = new Set([
  'return',
  'throw',
  'case',
  'typeof',
  'void',
  'delete',
  'in',
  'of',
  'instanceof',
  'new',
  'yield',
  'await',
  'else',
  'do',
]);

function isWordChar(code) {
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    code === 95 || // _
    code === 36 // $
  );
}

export function isWhitespace(char) {
  return char === ' ' || char === '\t' || char === '\r' || char === '\f' || char === '\v';
}

// Plain code-unit comparison: the report must not depend on the ICU build it runs on.
export function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

// 1-based line number of the character at `offset`.
export function lineOfOffset(text, offset) {
  let line = 1;
  const end = Math.min(offset, text.length);
  for (let index = 0; index < end; index += 1) {
    if (text.charCodeAt(index) === 10) line += 1;
  }
  return line;
}

// End index of the quoted literal that starts at `start`, or -1 when it never closes.
function quotedEnd(source, start) {
  const quote = source[start];
  for (let index = start + 1; index < source.length; index += 1) {
    if (source[index] === '\\') index += 1;
    else if (source[index] === quote) return index;
  }
  return -1;
}

// End index of the regular expression that starts at `start`, or -1 when it ends on another line.
function regexEnd(source, start) {
  let inCharClass = false;
  for (let index = start + 1; index < source.length; index += 1) {
    const char = source[index];
    if (char === '\\') index += 1;
    else if (char === '\n') return -1;
    else if (char === '[') inCharClass = true;
    else if (char === ']') inCharClass = false;
    else if (char === '/' && !inCharClass) return index;
  }
  return -1;
}

/**
 * Blanks comments and fills string and regular-expression bodies with a placeholder, keeping the
 * quotes, the slashes and every newline. The result has the same length and the same line numbers
 * as the input, and a call that names an argument still looks like one: `get('own-id')` becomes
 * `get("SSSSSSS")`, which does not read as the argument-less `get()`.
 *
 * @param {string} source
 * @returns {string}
 */
export function blankCommentsAndStrings(source) {
  const out = [];
  const length = source.length;
  let index = 0;
  let canStartRegex = true;
  while (index < length) {
    const char = source[index];
    const next = index + 1 < length ? source[index + 1] : '';
    if (char === '\n') {
      out.push('\n');
      index += 1;
      canStartRegex = true;
      continue;
    }
    if (char === '"' || char === "'" || char === '`') {
      const end = quotedEnd(source, index);
      const close = end === -1 ? length : end;
      out.push(char);
      pushFiller(out, source, index + 1, close);
      if (end !== -1) out.push(source[end]);
      index = close + 1;
      canStartRegex = false;
      continue;
    }
    if (char === '/' && next === '/') {
      let cursor = index;
      while (cursor < length && source[cursor] !== '\n') {
        out.push(' ');
        cursor += 1;
      }
      index = cursor;
      continue;
    }
    if (char === '/' && next === '*') {
      let cursor = index + 2;
      out.push(' ', ' ');
      while (cursor < length && !(source[cursor] === '*' && source[cursor + 1] === '/')) {
        out.push(source[cursor] === '\n' ? '\n' : ' ');
        cursor += 1;
      }
      if (cursor < length) {
        out.push(' ', ' ');
        cursor += 2;
      }
      index = cursor;
      canStartRegex = true;
      continue;
    }
    if (char === '/' && canStartRegex) {
      const end = regexEnd(source, index);
      if (end !== -1) {
        out.push('/');
        pushFiller(out, source, index + 1, end);
        out.push('/');
        index = end + 1;
        canStartRegex = false;
        continue;
      }
    }
    out.push(char);
    if (isWordChar(source.charCodeAt(index))) {
      let wordEnd = index;
      while (wordEnd + 1 < length && isWordChar(source.charCodeAt(wordEnd + 1))) wordEnd += 1;
      for (let cursor = index + 1; cursor <= wordEnd; cursor += 1) out.push(source[cursor]);
      const word = source.slice(index, wordEnd + 1);
      index = wordEnd + 1;
      canStartRegex = REGEX_PRECEDING_WORDS.has(word);
      continue;
    }
    if (!isWhitespace(char)) canStartRegex = REGEX_PRECEDING_CHARS.has(char);
    index += 1;
  }
  return out.join('');
}

// The placeholder that replaces a character inside a string or a regular expression. A letter, so
// the filled region still reads as one token; a newline stays a newline.
function pushFiller(out, source, from, to) {
  for (let index = from; index < to; index += 1) {
    out.push(source[index] === '\n' ? '\n' : 'S');
  }
}

// The `<script>` blocks of an HTML page, and the inline `on*` handlers the Host would run.
const SCRIPT_BLOCK = /<script\b([^>]*)>([\s\S]*?)<\/script>/giu;
const SCRIPT_TYPE = /\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/iu;
const INLINE_HANDLER_ATTR = /\bon[a-z]+\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"'=<>`]+))/giu;
const EXECUTABLE_TYPES = new Set(['', 'module', 'text/javascript', 'application/javascript', 'text/ecmascript', 'application/ecmascript', 'javascript']);

/**
 * Every piece of executable code in an HTML page: the executable `<script>` bodies and the inline
 * `on*` handler values, each with the offset it starts at. This is the same selection the
 * repository's own validator makes (`scripts/lib/js-source.mjs`).
 *
 * @param {string} html
 * @returns {{ code: string, offset: number }[]}
 */
export function executableHtmlUnits(html) {
  const units = [];
  const scriptRanges = [];
  for (const match of html.matchAll(SCRIPT_BLOCK)) {
    const bodyStart = match.index + '<script'.length + match[1].length + 1;
    scriptRanges.push([match.index, match.index + match[0].length]);
    if (!EXECUTABLE_TYPES.has(scriptType(match[1]))) continue;
    units.push({ code: match[2], offset: bodyStart });
  }
  for (const match of html.matchAll(INLINE_HANDLER_ATTR)) {
    const insideScript = scriptRanges.some(([from, to]) => match.index >= from && match.index < to);
    if (insideScript) continue;
    const value = match[1] ?? match[2] ?? match[3] ?? '';
    if (value.length === 0) continue;
    units.push({ code: value, offset: handlerValueOffset(html, match) });
  }
  units.sort((a, b) => a.offset - b.offset);
  return units;
}

// Offset of the code inside an `on*="..."` attribute: after the `=`, the spaces and the quote.
function handlerValueOffset(html, match) {
  let offset = match.index + match[0].indexOf('=') + 1;
  while (offset < html.length && isWhitespace(html[offset])) offset += 1;
  const quote = html[offset];
  if (quote === '"' || quote === "'") offset += 1;
  return offset;
}

function scriptType(attributes) {
  const match = SCRIPT_TYPE.exec(attributes);
  if (!match) return '';
  return (match[1] ?? match[2] ?? match[3] ?? '').split(';', 1)[0].trim().toLowerCase();
}
