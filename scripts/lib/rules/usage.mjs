import path from 'node:path';
import { Script } from 'node:vm';

import { BROWSER_PERMISSION_GATE_VERSION, MINIAPP_API_VERSION } from '../contract.mjs';
import { collectPayloadFiles, pathExists, readText } from '../fs.mjs';
import { isCoveredBy } from '../paths.mjs';
import { compareVersions } from '../version.mjs';

// Files that run in the page or in Node. Declaration files (.ts) never run and are skipped.
const SCANNED_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.html', '.htm']);
const HTML_EXTENSIONS = new Set(['.html', '.htm']);
const CLASSIC_SCRIPT_TYPES = new Set([
  '',
  'text/javascript',
  'application/javascript',
  'text/ecmascript',
  'application/ecmascript',
  'javascript',
]);

// Mini App APIs that never work without their declaration, on any client.
// `agent.cancel(requestId)` is omitted on purpose: it needs no grant and also cancels `session.observe`.
const AGENT_PREFIX = String.raw`\b(?:context|miniapp)\??\.agent\??\.`;
const SESSION_PREFIX = String.raw`\b(?:context|miniapp)\??\.session\??\.`;
const AGENT_RUN_CALL = new RegExp(String.raw`${AGENT_PREFIX}(?:run|answer|reply|open|models|list|agents|create)\s*\(`, 'u');
const OWN_SESSION_CALL = new RegExp(
  String.raw`(?:${AGENT_PREFIX}(?:observe|session)|${SESSION_PREFIX}(?:observe|get))\s*\(`,
  'u',
);
const USER_SESSION_CALL = new RegExp(
  [
    String.raw`${SESSION_PREFIX}list\s*\(`,
    String.raw`\bagent\??\.sessions\s*\(`,
    String.raw`(?:${SESSION_PREFIX}|\bagent\??\.)observe\s*\(\s*\{\s*all\s*:\s*(?:true|!0)`,
    String.raw`\b(?:miniapp\??\.session\??\.get|agent\??\.session)\s*\(\s*\)`,
  ].join('|'),
  'u',
);

const API_RULES = [
  {
    pattern: /\b(?:context|miniapp)\??\.tool\??\.(?:call|list|request)\s*\(/u,
    granted: (access) => access.tool,
    message:
      'calls the tool API but miniapp.json does not declare permissions.tool ["call"] (or toolAccess ["call"]); calls reject with NOT_PERMITTED',
  },
  {
    pattern: /\bcontext\??\.(?:connector|hostConnector)\??\.(?:call|list)\s*\(/u,
    granted: (access) => (access.connector?.length ?? 0) > 0,
    message:
      'calls context.connector but miniapp.json does not declare permissions.connector (or hostConnectorAccess); calls reject with NOT_PERMITTED',
  },
  {
    pattern: /\bspeech\??\.transcribe\s*\(/u,
    granted: (access) => access.device.includes('microphone'),
    message:
      'calls speech.transcribe but miniapp.json does not declare permissions.device ["microphone"] (or deviceAccess ["microphone"]); every call rejects with NOT_PERMITTED',
  },
  {
    // Any identifier ending in host/Host, such as `miniAppHost`; a bare `navigation` is a router's.
    pattern: /\b\w*[Hh]ost\??\.navigation\??\.(?:getState|subscribe)\s*(?:\?\.)?\s*\(/u,
    granted: (access) => access.host.includes('navigation.read'),
    message:
      'reads Host navigation but miniapp.json does not declare permissions.host ["navigation.read"] (or hostAccess ["navigation.read"]); the calls reject with NOT_PERMITTED',
  },
];

const DEPRECATED_API_RULES = [
  { pattern: /\bwindow\s*\.\s*mcode\b|\bmcode\??\.miniapp\b/u, replacement: 'window.miniapp' },
  { pattern: /\bminiapp\??\.message\??\.append\s*\(/u, replacement: 'host.composer.append' },
  { pattern: new RegExp(String.raw`${AGENT_PREFIX}agents\s*\(`, 'u'), replacement: 'agent.list' },
  { pattern: new RegExp(String.raw`${AGENT_PREFIX}sessions\s*\(`, 'u'), replacement: 'session.list' },
  { pattern: new RegExp(String.raw`${AGENT_PREFIX}session\s*\(`, 'u'), replacement: 'session.get' },
  { pattern: new RegExp(String.raw`${AGENT_PREFIX}observe\s*\(`, 'u'), replacement: 'session.observe' },
  {
    pattern: /\bcontext\??\.hostConnector\b|\bcapabilities\??\.has\s*\(\s*['"]hostConnector(?:\.(?:list|call))?['"]\s*\)/u,
    replacement: 'context.connector',
  },
];

const CURRENT_ONLY_API_RULES = [
  { pattern: /\bwindow\s*\.\s*miniapp\b/u, name: 'window.miniapp' },
  { pattern: new RegExp(String.raw`${SESSION_PREFIX}(?:list|get|observe)\s*\(`, 'u'), name: 'session.*' },
  { pattern: new RegExp(String.raw`${AGENT_PREFIX}list\s*\(`, 'u'), name: 'agent.list' },
  { pattern: /\b\w*[Hh]ost\??\.composer\??\.append\s*\(/u, name: 'host.composer.append' },
  {
    pattern: /\bcontext\??\.connector\b|\bcapabilities\??\.has\s*\(\s*['"]connector(?:\.(?:list|call))?['"]\s*\)/u,
    name: 'context.connector',
  },
];

const COMPATIBILITY_FALLBACK = /\bwindow\s*\.\s*mcode\b|\bmcode\??\.miniapp\b|\bcapabilities\??\.has\s*\(/u;
const REMOVED_ERROR_CODES = ['TOOL_NOT_PERMITTED', 'CONNECTOR_NOT_PERMITTED'];

const GET_USER_MEDIA = /\bgetUserMedia\s*\(/gu;
const NOTIFICATION = /\bnew\s+(?:window\.)?Notification\s*\(|\bNotification\s*\.\s*requestPermission\s*\(/u;
const DEVICE_ORDER = ['microphone', 'camera', 'notifications'];
const FALSE_LIKE = new Set(['false', '!1', '0', 'null', 'undefined']);
const EITHER_MEDIA_DEVICE = '"microphone" or "camera"';

export async function checkAccessUsage(report, { packageDir, roots, clientRoots = [], nodeRoots = [], access, minimum }) {
  const allRoots = roots ?? [...clientRoots, ...nodeRoots];
  const gated = minimum !== undefined && compareVersions(minimum, BROWSER_PERMISSION_GATE_VERSION) >= 0;
  const targetsCurrentApi = minimum !== undefined && compareVersions(minimum, MINIAPP_API_VERSION) >= 0;

  const files = await collectPayloadFiles(packageDir, allRoots, SCANNED_EXTENSIONS);
  const sources = [];
  for (const relativePath of files) {
    const raw = await readText(path.join(packageDir, ...relativePath.split('/')));
    if (raw === undefined) continue;
    const isHtml = HTML_EXTENSIONS.has(path.extname(relativePath).toLowerCase());
    const htmlScripts = isHtml ? parseHtmlScriptsAndHandlers(raw) : undefined;
    const code = stripCommentsAndRegexes(isHtml ? htmlScripts.executableCode : raw);
    sources.push({ relativePath, isHtml, htmlScripts, code });
  }

  for (const { relativePath, code } of sources) {
    checkAgentAndSessionUsage(report, code, access, relativePath);
    for (const rule of API_RULES) {
      if (!rule.granted(access) && rule.pattern.test(code)) report.error('ACCESS_UNDECLARED', rule.message, relativePath);
    }
    checkBrowserPermissions(report, code, access.device, relativePath, gated);

    if (targetsCurrentApi) {
      checkDeprecatedApis(report, code, relativePath);
      checkRemovedErrorCodes(report, code, relativePath);
    } else if (!COMPATIBILITY_FALLBACK.test(code)) {
      checkMissingCurrentEngines(report, code, relativePath);
    }
  }

  const effectiveClientRoots = clientRoots.length > 0 ? clientRoots : allRoots;
  await checkClassicScriptsForGlobalMiniapp(report, packageDir, effectiveClientRoots, sources);
}

// Single-pass HTML tokenizer: `<!-- ... -->` comments outside `<script>` are skipped, while raw
// `<script>` bodies keep strings like `"<!-- -->"` intact.
const HTML_TOKEN = /<!--[\s\S]*?-->|<script\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/script>/giu;
const INLINE_HANDLER_ATTR = /\bon[a-z]+\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"'=<>`]+))/giu;

function parseHtmlScriptsAndHandlers(html) {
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
    scripts.push({ attributes, body, type });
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

function scriptMimeEssence(attributes) {
  const match = /\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/iu.exec(attributes);
  if (!match) return '';
  return (match[1] ?? match[2] ?? match[3] ?? '').trim().toLowerCase().split(';', 1)[0].trim();
}

function scriptSrcAttribute(attributes) {
  const match = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/iu.exec(attributes);
  return match ? (match[1] ?? match[2] ?? match[3] ?? '').trim() : undefined;
}

async function checkClassicScriptsForGlobalMiniapp(report, packageDir, clientRoots, sources) {
  const checkedExternal = new Set();
  for (const { relativePath, isHtml, htmlScripts } of sources) {
    if (!isHtml || !isCoveredBy(relativePath, clientRoots)) continue;
    let reportedInline = false;
    for (const { attributes, body, type } of htmlScripts.scripts) {
      if (!CLASSIC_SCRIPT_TYPES.has(type)) continue;
      const src = scriptSrcAttribute(attributes);
      if (src !== undefined) {
        const target = await resolveClientScriptSrc(packageDir, clientRoots, relativePath, src);
        if (!target || checkedExternal.has(target)) continue;
        checkedExternal.add(target);
        const externalCode = await readText(path.join(packageDir, ...target.split('/')));
        if (externalCode !== undefined && declaresTopLevelMiniapp(externalCode)) {
          reportGlobalMiniapp(report, target);
        }
      } else if (!reportedInline && declaresTopLevelMiniapp(body)) {
        reportedInline = true;
        reportGlobalMiniapp(report, relativePath);
      }
    }
  }
}

async function resolveClientScriptSrc(packageDir, clientRoots, htmlRelativePath, src) {
  if (!src || /^(?:https?:|\/\/|data:|blob:|javascript:)/iu.test(src)) return undefined;
  const clean = src.split(/[?#]/u, 1)[0];
  if (!clean) return undefined;
  const candidates = clean.startsWith('/')
    ? clientRoots.map((root) => path.posix.normalize(`${root}${clean}`))
    : [path.posix.normalize(path.posix.join(path.posix.dirname(htmlRelativePath), clean))];
  for (const candidate of candidates) {
    if (!isCoveredBy(candidate, clientRoots)) continue;
    if (await pathExists(path.join(packageDir, ...candidate.split('/')), 'file')) return candidate;
  }
  return undefined;
}

const EXPR_BEFORE_FUNCTION = new Set(['=', '(', '[', ',', ':', '?', '!', '~', '+', '-', '*', '%', '&', '|', '^', '<', '>', 'return', 'throw', 'typeof', 'void', 'delete', 'new', 'await', 'yield', 'in', 'of', 'instanceof']);

// Pure parse-time check (never executes plugin code, and works identically across Node 22+ V8 versions):
// 1. `;var miniapp;` fails at parse time for any top-level `const` / `let` / `class` binding named `miniapp`.
// 2. `;const miniapp = 0;` fails only for top-level `var` or `function` bindings; `hasTopLevelFunctionDeclaration`
//    then separates top-level `function miniapp` declarations (which fail on Electron's non-configurable global)
//    from `var miniapp` and named function expressions (`const x = function miniapp() {}`).
function declaresTopLevelMiniapp(code) {
  if (!/\bminiapp\b/u.test(code)) return false;
  try {
    new Script(code);
  } catch {
    return false;
  }
  const body = code.replace(/^#!.*\r?\n/u, '');
  try {
    new Script(`${body}\n;var miniapp;`);
  } catch {
    return true;
  }
  try {
    new Script(`${body}\n;const miniapp = 0;`);
    return false;
  } catch {
    return hasTopLevelFunctionDeclaration(stripCommentsAndRegexes(body));
  }
}

function hasTopLevelFunctionDeclaration(stripped) {
  let depth = 0;
  let prevToken = '';
  for (let index = 0; index < stripped.length; index += 1) {
    const char = stripped[index];
    if (/\s/u.test(char)) continue;
    if (char === '"' || char === "'") {
      const end = quotedEnd(stripped, index);
      if (end === -1) break;
      index = end;
      prevToken = 'lit';
    } else if (char === '`') {
      for (index += 1; index < stripped.length; index += 1) {
        if (stripped[index] === '\\') index += 1;
        else if (stripped[index] === '`') break;
        else if (stripped[index] === '$' && stripped[index + 1] === '{') {
          depth += 1;
          index += 1;
        }
      }
      prevToken = 'lit';
    } else if (char === '{' || char === '(' || char === '[') {
      depth += 1;
      prevToken = char;
    } else if (char === '}' || char === ')' || char === ']') {
      depth = Math.max(0, depth - 1);
      prevToken = char;
    } else if (/[A-Za-z0-9_$]/u.test(char)) {
      let end = index;
      while (/[A-Za-z0-9_$]/u.test(stripped[end + 1] ?? '')) end += 1;
      const word = stripped.slice(index, end + 1);
      if (depth === 0 && word === 'function' && !EXPR_BEFORE_FUNCTION.has(prevToken)) {
        if (/^\s*\*?\s*miniapp\b/u.test(stripped.slice(end + 1))) return true;
      }
      if (word !== 'async') prevToken = word;
      index = end;
    } else {
      prevToken = char;
    }
  }
  return false;
}

function reportGlobalMiniapp(report, relativePath) {
  report.error(
    'CLIENT_GLOBAL_MINIAPP',
    'declares a top-level "miniapp" binding in a classic script, which collides with the read-only window.miniapp global on MiniMax Code 3.1.20 and later; rename the binding or use <script type="module">',
    relativePath,
  );
}

function checkDeprecatedApis(report, code, relativePath) {
  const replacements = DEPRECATED_API_RULES.filter((rule) => rule.pattern.test(code)).map((rule) => rule.replacement);
  if (replacements.length === 0) return;
  const unique = [...new Set(replacements)];
  report.warning(
    'DEPRECATED_API',
    `targets MiniMax Code ${MINIAPP_API_VERSION} or later but still uses deprecated Mini App APIs; switch to ${listOf(unique)}`,
    relativePath,
  );
}

function checkRemovedErrorCodes(report, code, relativePath) {
  const found = REMOVED_ERROR_CODES.filter((name) => new RegExp(String.raw`\b${name}\b`, 'u').test(code));
  if (found.length === 0) return;
  report.warning(
    'REMOVED_ERROR_CODE',
    `checks removed error code ${listOf(found.map((c) => `"${c}"`))}; MiniMax Code ${MINIAPP_API_VERSION} and later reject switched-off or denied grants with "PERMISSION_DENIED" (and undeclared grants with "NOT_PERMITTED")`,
    relativePath,
  );
}

function checkMissingCurrentEngines(report, code, relativePath) {
  const used = CURRENT_ONLY_API_RULES.filter((rule) => rule.pattern.test(code)).map((rule) => rule.name);
  if (used.length === 0) return;
  report.warning(
    'ENGINES_MIN_VERSION_MISSING',
    `uses MiniMax Code ${MINIAPP_API_VERSION} APIs (${listOf(used)}) without engines.mcode ">=${MINIAPP_API_VERSION}" or a compatibility fallback; clients before ${MINIAPP_API_VERSION} install the package without those APIs`,
    relativePath,
  );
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
// regex patterns trigger API-call checks, while keeping string and template literals intact.
function stripCommentsAndRegexes(source) {
  let out = '';
  let canStartRegex = true;
  let nextParenIsCondition = false;
  const parenStack = [];
  const templateBraceDepths = [];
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
      const chunk = readTemplateChunk(source, index + 1);
      out += source.slice(index, chunk.end + 1);
      index = chunk.end;
      nextParenIsCondition = false;
      if (chunk.openedExpression) {
        templateBraceDepths.push(0);
        canStartRegex = true;
      } else {
        canStartRegex = false;
      }
    } else if (char === '{' && templateBraceDepths.length > 0) {
      templateBraceDepths[templateBraceDepths.length - 1] += 1;
      out += char;
      canStartRegex = true;
      nextParenIsCondition = false;
    } else if (char === '}' && templateBraceDepths.length > 0 && templateBraceDepths.at(-1) === 0) {
      templateBraceDepths.pop();
      const chunk = readTemplateChunk(source, index + 1);
      out += source.slice(index, chunk.end + 1);
      index = chunk.end;
      nextParenIsCondition = false;
      if (chunk.openedExpression) {
        templateBraceDepths.push(0);
        canStartRegex = true;
      } else {
        canStartRegex = false;
      }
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

function quotedEnd(source, start) {
  const quote = source[start];
  for (let index = start + 1; index < source.length; index += 1) {
    if (source[index] === '\\') index += 1;
    else if (source[index] === quote) return index;
  }
  return -1;
}

function readTemplateChunk(source, start) {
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

// The devices each getUserMedia call asks for: its literal constraints when it has them, or
// undefined when the request cannot be read (not an object literal, or one naming neither key).
function requestedMediaDevices(source) {
  const requests = [];
  for (const match of source.matchAll(GET_USER_MEDIA)) {
    const literal = objectLiteralAt(source, match.index + match[0].length);
    const audio = literal === undefined ? undefined : keyRequest(literal, 'audio');
    const video = literal === undefined ? undefined : keyRequest(literal, 'video');
    if (audio === undefined && video === undefined) requests.push(undefined);
    else requests.push([audio && 'microphone', video && 'camera'].filter(Boolean));
  }
  return requests;
}

// The `{ ... }` starting at `start`, skipping braces inside string and template literals.
function objectLiteralAt(source, start) {
  let index = start;
  while (/\s/u.test(source[index] ?? '')) index += 1;
  if (source[index] !== '{') return undefined;
  let depth = 0;
  for (let end = index; end < source.length; end += 1) {
    const char = source[end];
    if (char === '"' || char === "'" || char === '`') {
      end = stringEnd(source, end);
      if (end === -1) return undefined;
    } else if (char === '{') depth += 1;
    else if (char === '}' && (depth -= 1) === 0) return source.slice(index, end + 1);
  }
  return undefined;
}

function stringEnd(source, start) {
  for (let index = start + 1; index < source.length; index += 1) {
    if (source[index] === '\\') index += 1;
    else if (source[index] === source[start]) return index;
  }
  return -1;
}

// `{ audio: true }`, `{ "audio": !0 }`, and shorthand `{ audio }` ask for the device; false-like
// values do not. Undefined when the literal does not name the key.
function keyRequest(literal, key) {
  const value = new RegExp(String.raw`(?:^|[{,\s])["']?${key}["']?\s*:\s*([^,}\s]+)`, 'u').exec(literal);
  if (value) return !FALSE_LIKE.has(value[1]);
  return new RegExp(String.raw`[{,]\s*${key}\s*[,}]`, 'u').test(literal) ? true : undefined;
}

// One diagnostic per file for every device its browser-permission calls need and lack. Clients
// before the gate granted these silently, so the calls fail on every client that installs the
// package only when the package already needs a gated client.
function checkBrowserPermissions(report, source, granted, relativePath, gated) {
  const needed = new Set();
  let unknownMedia = false;
  for (const request of requestedMediaDevices(source)) {
    if (request === undefined) unknownMedia = true;
    else for (const device of request) needed.add(device);
  }
  if (NOTIFICATION.test(source)) needed.add('notifications');
  const missing = DEVICE_ORDER.filter((device) => needed.has(device) && !granted.includes(device)).map((device) => `"${device}"`);
  if (unknownMedia && !granted.includes('microphone') && !granted.includes('camera') && !needed.has('microphone') && !needed.has('camera')) {
    missing.push(EITHER_MEDIA_DEVICE);
  }
  if (missing.length === 0) return;
  const base = `uses browser permissions that need permissions.device ${listOf(missing)} (or deviceAccess); MiniMax Code ${BROWSER_PERMISSION_GATE_VERSION} and later deny them`;
  if (gated) {
    report.error('ACCESS_UNDECLARED', `${base}, and this package needs ${BROWSER_PERMISSION_GATE_VERSION} or later`, relativePath);
  } else {
    report.warning(
      'ACCESS_UNDECLARED',
      `${base}; they work only on clients before ${BROWSER_PERMISSION_GATE_VERSION}. Declaring permissions.device raises the package's minimum client version (docs/package-contract.md)`,
      relativePath,
    );
  }
}

function listOf(items) {
  if (items.length <= 2) return items.join(' and ');
  return `${items.slice(0, -1).join(', ')}, and ${items.at(-1)}`;
}

// One diagnostic per file, naming every Agent/session grant the file's calls need and lack.
function checkAgentAndSessionUsage(report, source, access, relativePath) {
  const hasRun = access.agent.includes('run');
  const hasRead = (access.session ?? []).includes('read');
  const missing = [];
  if (!hasRun && AGENT_RUN_CALL.test(source)) missing.push('permissions.agent ["run"]');
  if (!hasRead && USER_SESSION_CALL.test(source)) missing.push('permissions.session ["read"]');
  // Reading or observing the Mini App's own sessions works with either grant.
  if (missing.length === 0 && !hasRun && !hasRead && OWN_SESSION_CALL.test(source)) {
    missing.push('permissions.agent ["run"] or permissions.session ["read"]');
  }
  if (missing.length === 0) return;
  report.error(
    'ACCESS_UNDECLARED',
    `calls Agent/session APIs that need ${missing.join(' and ')} (or legacy agentAccess); without it calls reject with NOT_PERMITTED`,
    relativePath,
  );
}
