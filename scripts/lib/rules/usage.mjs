import path from 'node:path';

import { BROWSER_PERMISSION_GATE_VERSION, MINIAPP_API_VERSION } from '../contract.mjs';
import { collectPayloadFiles, readText } from '../fs.mjs';
import { parseHtmlScriptsAndHandlers, quotedEnd, readTemplateChunk, stripCommentsAndRegexes } from '../js-source.mjs';
import { compareVersions } from '../version.mjs';

// Files that run in the page or in Node. Declaration files (.ts) never run and are skipped.
const SCANNED_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.html', '.htm']);
const HTML_EXTENSIONS = new Set(['.html', '.htm']);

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

export async function checkAccessUsage(report, { packageDir, clientRoots = [], nodeRoots = [], access, minimum }) {
  const gated = minimum !== undefined && compareVersions(minimum, BROWSER_PERMISSION_GATE_VERSION) >= 0;
  const targetsCurrentApi = minimum !== undefined && compareVersions(minimum, MINIAPP_API_VERSION) >= 0;

  const files = await collectPayloadFiles(packageDir, [...clientRoots, ...nodeRoots], SCANNED_EXTENSIONS);
  for (const relativePath of files) {
    const raw = await readText(path.join(packageDir, ...relativePath.split('/')));
    if (raw === undefined) continue;
    const isHtml = HTML_EXTENSIONS.has(path.extname(relativePath).toLowerCase());
    const code = stripCommentsAndRegexes(isHtml ? parseHtmlScriptsAndHandlers(raw).executableCode : raw);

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
  const templates = [];
  for (let end = index; end < source.length; end += 1) {
    const char = source[end];
    if (char === '"' || char === "'") {
      end = quotedEnd(source, end);
      if (end === -1) return undefined;
    } else if (char === '`') {
      const chunk = readTemplateChunk(source, end + 1);
      end = chunk.end;
      if (chunk.openedExpression) {
        templates.push(0);
        depth += 1;
      }
    } else if (char === '{') {
      if (templates.length > 0) templates[templates.length - 1] += 1;
      depth += 1;
    } else if (char === '}') {
      if (templates.length > 0 && templates.at(-1) === 0) {
        templates.pop();
        depth -= 1;
        const chunk = readTemplateChunk(source, end + 1);
        end = chunk.end;
        if (chunk.openedExpression) {
          templates.push(0);
          depth += 1;
        }
      } else {
        if (templates.length > 0) templates[templates.length - 1] -= 1;
        if ((depth -= 1) === 0) return source.slice(index, end + 1);
      }
    }
  }
  return undefined;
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
