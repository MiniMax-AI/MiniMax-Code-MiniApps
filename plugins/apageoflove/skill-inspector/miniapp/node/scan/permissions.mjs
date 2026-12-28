// Declared access must match the code: the same check `npm run check` runs on this repository, but
// for the package under inspection, and only on executable script code.

import { blankCommentsAndStrings, compareStrings, executableHtmlUnits, lineOfOffset } from './text.mjs';

const SCRIPT_EXTENSIONS = new Set(['.js', '.mjs', '.cjs']);
const HTML_EXTENSIONS = new Set(['.html', '.htm']);

// Each entry names the grant a call needs. `session:own` is the "either grant" case of the Host:
// reading the Mini App's own sessions works with agent run or session read.
const PERMISSION_CALLS = Object.freeze([
  {
    grant: 'agent:run',
    title: '运行 Agent',
    pattern: /\b(?:context|miniapp)\??\.agent\??\.(?:run|answer|reply|open|models|list|create)\s*\(/u,
  },
  {
    grant: 'session:read',
    title: '列出或观察用户的会话',
    pattern:
      /\b(?:context|miniapp)\??\.session\??\.list\s*\(|\bagent\??\.sessions\s*\(|\b(?:context|miniapp)\??\.session\??\.get\s*\(\s*\)|\b(?:context|miniapp)\??\.session\??\.observe\s*\(\s*\{\s*all\s*:\s*(?:true|!0)/u,
  },
  {
    grant: 'session:own',
    title: '读取自己的会话',
    pattern:
      /\b(?:context|miniapp)\??\.session\??\.get\s*\(\s*[^)\s]|\bagent\??\.session\s*\(\s*[^)\s]|\b(?:context|miniapp)\??\.session\??\.observe\s*\(\s*\{\s*sessionId|\bagent\??\.observe\s*\(\s*\{\s*sessionId/u,
  },
  {
    grant: 'tool:call',
    title: '调用工具',
    pattern: /\bcontext\??\.tool\??\.(?:call|list|request)\s*\(|\btool\.request\s*\(/u,
  },
  {
    grant: 'connector',
    title: '调用 Connector',
    pattern: /\bcontext\??\.(?:connector|hostConnector)\??\.(?:call|list)\s*\(/u,
  },
  {
    grant: 'device:microphone',
    title: '使用麦克风',
    pattern: /\bgetUserMedia\s*\(\s*\{[^}]*\baudio\b|\bspeech\??\.transcribe\s*\(/u,
  },
  { grant: 'device:camera', title: '使用摄像头', pattern: /\bgetUserMedia\s*\(\s*\{[^}]*\bvideo\b/u },
  {
    grant: 'device:notifications',
    title: '发系统通知',
    pattern: /\bnew\s+(?:window\.)?Notification\s*\(|\bNotification\s*\.\s*requestPermission/u,
  },
  {
    grant: 'host:navigation.read',
    title: '读取宿主导航状态',
    pattern: /\b\w*[Hh]ost\??\.navigation\??\.(?:getState|subscribe)\s*(?:\?\.)?\s*\(/u,
  },
]);

const GRANT_NEEDS = Object.freeze({
  'agent:run': ['agent:run'],
  'session:read': ['session:read'],
  'session:own': ['agent:run', 'session:read'],
  'tool:call': ['tool:call'],
  connector: 'connector',
  'device:microphone': ['device:microphone'],
  'device:camera': ['device:camera'],
  'device:notifications': ['device:notifications'],
  'host:navigation.read': ['host:navigation.read'],
});

/**
 * The grants a miniapp.json declares, in both the current and the legacy spelling.
 *
 * @param {unknown} manifest
 * @returns {Set<string>}
 */
export function declaredGrants(manifest) {
  const declared = new Set();
  if (manifest === null || typeof manifest !== 'object') return declared;
  const permissions = manifest.permissions;
  if (permissions !== null && typeof permissions === 'object' && !Array.isArray(permissions)) {
    for (const [group, items] of Object.entries(permissions)) {
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        if (typeof item !== 'string') continue;
        declared.add(`${group}:${item}`);
      }
    }
  }
  const legacy = manifest.agentAccess;
  if (Array.isArray(legacy)) {
    if (legacy.includes('session.run')) declared.add('agent:run');
    if (legacy.includes('session.read')) declared.add('session:read');
  }
  if (Array.isArray(manifest.toolAccess) && manifest.toolAccess.includes('call')) declared.add('tool:call');
  if (Array.isArray(manifest.deviceAccess)) {
    for (const item of manifest.deviceAccess) declared.add(`device:${item}`);
  }
  if (Array.isArray(manifest.hostAccess) && manifest.hostAccess.includes('navigation.read')) {
    declared.add('host:navigation.read');
  }
  const connectorAccess = manifest.hostConnectorAccess;
  if (connectorAccess !== null && typeof connectorAccess === 'object' && Array.isArray(connectorAccess.providers)) {
    for (const provider of connectorAccess.providers) declared.add(`connector:${provider}`);
  }
  return declared;
}

function grantSatisfied(grant, declared) {
  const needs = GRANT_NEEDS[grant];
  if (needs === 'connector') return [...declared].some((entry) => entry.startsWith('connector:'));
  return needs.some((entry) => declared.has(entry));
}

// One scan unit: a whole script file, or one executable piece of an HTML page (a `<script>` body or
// an inline `on*` handler), with the offset it starts at.
function scriptUnits(relativePath, text) {
  const dot = relativePath.lastIndexOf('.');
  const extension = dot === -1 ? '' : relativePath.slice(dot).toLowerCase();
  if (HTML_EXTENSIONS.has(extension)) {
    return executableHtmlUnits(text).map((unit) => ({
      code: blankCommentsAndStrings(unit.code),
      offset: unit.offset,
    }));
  }
  return [{ code: blankCommentsAndStrings(text), offset: 0 }];
}

function firstMatchLine(code, offset, source, pattern) {
  const lines = code.split('\n');
  let lineStart = offset;
  for (let index = 0; index < lines.length; index += 1) {
    const match = pattern.exec(lines[index]);
    if (match) return { line: lineOfOffset(source, lineStart), matched: match[0] };
    lineStart += lines[index].length + 1;
  }
  return undefined;
}

/**
 * @param {object} options
 * @param {{ relativePath: string, text: string }[]} options.files
 * @param {Set<string>} options.declared
 * @returns {{ used: object[], mismatches: object[] }}
 */
export function checkPermissionUsage({ files, declared }) {
  const used = [];
  const mismatches = [];
  for (const file of files) {
    for (const call of PERMISSION_CALLS) {
      let hit;
      for (const unit of scriptUnits(file.relativePath, file.text)) {
        hit = firstMatchLine(unit.code, unit.offset, file.text, call.pattern);
        if (hit) break;
      }
      if (!hit) continue;
      used.push({ grant: call.grant, title: call.title, file: file.relativePath, line: hit.line });
      if (!grantSatisfied(call.grant, declared)) {
        mismatches.push({
          grant: call.grant,
          title: call.title,
          file: file.relativePath,
          line: hit.line,
          snippet: lineText(file.text, hit.line),
        });
      }
    }
  }
  const order = (a, b) => compareStrings(a.file, b.file) || a.line - b.line || compareStrings(a.grant, b.grant);
  used.sort(order);
  mismatches.sort(order);
  return { used, mismatches };
}

function lineText(text, line) {
  return (text.split('\n')[line - 1] ?? '').trim();
}
