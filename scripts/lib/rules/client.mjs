import path from 'node:path';
import { Script } from 'node:vm';

import { collectPayloadFiles, pathExists, readText } from '../fs.mjs';
import {
  CLASSIC_SCRIPT_TYPES,
  parseHtmlScriptsAndHandlers,
  quotedEnd,
  readTemplateChunk,
  stripCommentsAndRegexes,
} from '../js-source.mjs';
import { isCoveredBy } from '../paths.mjs';

const HTML_EXTENSIONS = new Set(['.html', '.htm']);
const EXPR_BEFORE_FUNCTION = new Set([
  '=',
  '(',
  '[',
  ',',
  ':',
  '?',
  '!',
  '~',
  '+',
  '-',
  '*',
  '%',
  '&',
  '|',
  '^',
  '<',
  '>',
  'return',
  'throw',
  'typeof',
  'void',
  'delete',
  'new',
  'await',
  'yield',
  'in',
  'of',
  'instanceof',
]);

export async function checkClient(report, { packageDir, clientRoots }) {
  const checkedExternal = new Set();
  for (const relativePath of await collectPayloadFiles(packageDir, clientRoots, HTML_EXTENSIONS)) {
    const raw = await readText(path.join(packageDir, ...relativePath.split('/')));
    if (raw === undefined) continue;
    const { scripts } = parseHtmlScriptsAndHandlers(raw);
    let reportedInline = false;
    for (const { type, src, body } of scripts) {
      if (!CLASSIC_SCRIPT_TYPES.has(type)) continue;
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

// Pure parse-time check (never executes plugin code, and behaves identically across Node 22+ V8):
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
  const templateBraceDepths = [];

  const enterTemplateChunk = (fromIndex) => {
    const chunk = readTemplateChunk(stripped, fromIndex + 1);
    if (chunk.openedExpression) {
      templateBraceDepths.push(0);
      depth += 1;
      prevToken = '{';
    } else {
      prevToken = 'lit';
    }
    return chunk.end;
  };

  for (let index = 0; index < stripped.length; index += 1) {
    const char = stripped[index];
    if (/\s/u.test(char)) continue;
    if (char === '"' || char === "'") {
      const end = quotedEnd(stripped, index);
      if (end === -1) break;
      index = end;
      prevToken = 'lit';
    } else if (char === '`') {
      index = enterTemplateChunk(index);
    } else if (char === '{' && templateBraceDepths.length > 0) {
      templateBraceDepths[templateBraceDepths.length - 1] += 1;
      depth += 1;
      prevToken = char;
    } else if (char === '}' && templateBraceDepths.length > 0 && templateBraceDepths.at(-1) === 0) {
      templateBraceDepths.pop();
      depth = Math.max(0, depth - 1);
      index = enterTemplateChunk(index);
    } else if (char === '}' && templateBraceDepths.length > 0) {
      templateBraceDepths[templateBraceDepths.length - 1] -= 1;
      depth = Math.max(0, depth - 1);
      prevToken = char;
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
