export const CLASSIC_SCRIPT_TYPES = new Set([
  '',
  'text/javascript',
  'application/javascript',
  'text/ecmascript',
  'application/ecmascript',
  'javascript',
]);

// Single-pass HTML tokenizer: `<!-- ... -->` comments outside `<script>` are skipped, while raw
// `<script>` bodies keep strings like `"<!-- -->"` intact.
const HTML_TOKEN = /<!--[\s\S]*?-->|<script\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/script>/giu;
const INLINE_HANDLER_ATTR = /\bon[a-z]+\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"'=<>`]+))/giu;

export function parseHtmlScriptsAndHandlers(html) {
  const scripts = [];
  const chunks = [];
  let cursor = 0;
  for (const match of html.matchAll(HTML_TOKEN)) {
    collectInlineHandlers(html.slice(cursor, match.index), chunks);
    cursor = match.index + match[0].length;
    if (match[0].startsWith('<!--')) continue;
    const attributes = match[1];
    const body = match[2];
    const type = scriptMimeEssence(attributes);
    const src = readHtmlAttribute(attributes, 'src');
    scripts.push({ type, src, body });
    if (type === 'module' || CLASSIC_SCRIPT_TYPES.has(type)) chunks.push(body);
  }
  collectInlineHandlers(html.slice(cursor), chunks);
  return { scripts, executableCode: chunks.join('\n') };
}

function collectInlineHandlers(markup, chunks) {
  for (const match of markup.matchAll(INLINE_HANDLER_ATTR)) {
    chunks.push(match[1] ?? match[2] ?? match[3] ?? '');
  }
}

function readHtmlAttribute(attributes, name) {
  const match = new RegExp(String.raw`\b${name}\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))`, 'iu').exec(attributes);
  return match ? (match[1] ?? match[2] ?? match[3] ?? '').trim() : undefined;
}

function scriptMimeEssence(attributes) {
  const raw = readHtmlAttribute(attributes, 'type');
  return raw === undefined ? '' : raw.toLowerCase().split(';', 1)[0].trim();
}

const REGEX_PRECEDING_KEYWORDS = new Set([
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
]);
const CONDITION_PAREN_KEYWORDS = new Set(['if', 'while', 'for', 'with']);
const REGEX_PRECEDING_CHARS = new Set('(,=:[!&|?{};+-*%~^<>');

// Strips `//` and `/* ... */` comments and blanks `/.../` regex bodies so neither comments nor
// regex patterns trigger source checks, while keeping string and template literals intact.
export function stripCommentsAndRegexes(source) {
  let out = '';
  let canStartRegex = true;
  let nextParenIsCondition = false;
  const parenStack = [];
  const templateBraceDepths = [];

  const appendTemplateChunk = (fromIndex) => {
    const chunk = readTemplateChunk(source, fromIndex + 1);
    out += source.slice(fromIndex, chunk.end + 1);
    nextParenIsCondition = false;
    if (chunk.openedExpression) {
      templateBraceDepths.push(0);
      canStartRegex = true;
    } else {
      canStartRegex = false;
    }
    return chunk.end;
  };

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    const next = source[index + 1];
    if (char === '"' || char === "'") {
      const end = quotedEnd(source, index);
      if (end === -1) {
        out += source.slice(index);
        break;
      }
      out += source.slice(index, end + 1);
      index = end;
      canStartRegex = false;
      nextParenIsCondition = false;
    } else if (char === '`') {
      index = appendTemplateChunk(index);
    } else if (char === '{' && templateBraceDepths.length > 0) {
      templateBraceDepths[templateBraceDepths.length - 1] += 1;
      out += char;
      canStartRegex = true;
      nextParenIsCondition = false;
    } else if (char === '}' && templateBraceDepths.length > 0 && templateBraceDepths.at(-1) === 0) {
      templateBraceDepths.pop();
      index = appendTemplateChunk(index);
    } else if (char === '}' && templateBraceDepths.length > 0) {
      templateBraceDepths[templateBraceDepths.length - 1] -= 1;
      out += char;
      canStartRegex = true;
      nextParenIsCondition = false;
    } else if (char === '/' && next === '/') {
      const newline = source.indexOf('\n', index + 2);
      if (newline === -1) break;
      out += '\n';
      index = newline;
    } else if (char === '/' && next === '*') {
      const close = source.indexOf('*/', index + 2);
      if (close === -1) break;
      out += ' ';
      index = close + 1;
    } else if (char === '/' && canStartRegex) {
      const end = regexEnd(source, index);
      if (end !== -1) {
        out += '/ /';
        index = end;
        canStartRegex = false;
        nextParenIsCondition = false;
      } else {
        out += char;
      }
    } else if (char === '(') {
      parenStack.push(nextParenIsCondition);
      nextParenIsCondition = false;
      canStartRegex = true;
      out += char;
    } else if (char === ')') {
      canStartRegex = parenStack.pop() ?? false;
      nextParenIsCondition = false;
      out += char;
    } else {
      out += char;
      if (/[A-Za-z0-9_$]/u.test(char)) {
        let wordEnd = index;
        while (/[A-Za-z0-9_$]/u.test(source[wordEnd + 1] ?? '')) wordEnd += 1;
        const word = source.slice(index, wordEnd + 1);
        out += source.slice(index + 1, wordEnd + 1);
        index = wordEnd;
        canStartRegex = REGEX_PRECEDING_KEYWORDS.has(word);
        nextParenIsCondition = CONDITION_PAREN_KEYWORDS.has(word);
      } else if (!/\s/u.test(char)) {
        canStartRegex = REGEX_PRECEDING_CHARS.has(char);
        nextParenIsCondition = false;
      }
    }
  }
  return out;
}

export function quotedEnd(source, start) {
  const quote = source[start];
  for (let index = start + 1; index < source.length; index += 1) {
    if (source[index] === '\\') index += 1;
    else if (source[index] === quote) return index;
  }
  return -1;
}

export function readTemplateChunk(source, start) {
  for (let index = start; index < source.length; index += 1) {
    const char = source[index];
    if (char === '\\') index += 1;
    else if (char === '`') return { end: index, openedExpression: false };
    else if (char === '$' && source[index + 1] === '{') return { end: index + 1, openedExpression: true };
  }
  return { end: source.length - 1, openedExpression: false };
}

function regexEnd(source, start) {
  let inCharClass = false;
  for (let index = start + 1; index < source.length; index += 1) {
    const char = source[index];
    if (char === '\\') index += 1;
    else if (char === '\n' || char === '\r') return -1;
    else if (char === '[') inCharClass = true;
    else if (char === ']') inCharClass = false;
    else if (char === '/' && !inCharClass) return index;
  }
  return -1;
}
