// The scan engine: one entry point that takes an absolute path (a directory or a .zip file) and
// returns a report plus its canonical JSON text.

import path from 'node:path';

import {
  SKIP_LABELS,
  UNANALYZABLE_NOTE,
  extensionOf,
  isConfigPath,
  isInstructionPath,
  isMinified,
  isTestPath,
  isVendorPath,
  looksBinary,
  scopeOf,
} from './classify.mjs';
import { createDefaultIo } from './io.mjs';
import { checkPermissionUsage, declaredGrants } from './permissions.mjs';
import { buildReport, emptyLevels, makeFinding, serializeReport, sortFindings } from './report.mjs';
import {
  COMMAND_PATTERNS,
  LINE_RULES,
  NON_REQUEST_HOSTS,
  OUTSIDE_PATH_PATTERNS,
  RULE_BY_ID,
  URL_HOST,
  hasNegatedInstallContext,
  isExternalHost,
} from './rules.mjs';
import { compareStrings } from './text.mjs';
import { collectDirectory } from './walk.mjs';
import { readZipArchive } from './zip.mjs';

export const DEFAULT_LIMITS = Object.freeze({
  maxFileBytes: 1024 * 1024,
  maxEntries: 20_000,
  maxFindings: 2000,
  maxAggregate: 200,
  maxMatchesPerFile: 50,
  maxZipBytes: 64 * 1024 * 1024,
  maxZipEntries: 4096,
  maxZipEntryBytes: 16 * 1024 * 1024,
  maxZipTotalBytes: 64 * 1024 * 1024,
  snippetLength: 300,
  matchLength: 200,
  contextLines: 3,
  contextChars: 200,
});

const SCRIPT_FILE = /\.(?:js|mjs|cjs|html|htm)$/iu;
const MANIFEST_FILE = /(?:^|\/)miniapp\/miniapp\.json$/iu;
const ZIP_EXTENSION = /\.zip$/iu;
// A line in an instruction file that runs a shell command: the only place a URL there is a request.
const SHELL_COMMAND = /\b(?:curl|wget|git|npm|npx|pip3?|brew|apt|choco|winget)\b/u;

export class ScanError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = 'ScanError';
    this.code = code;
  }
}

/**
 * @param {unknown} input
 * @returns {{ ok: true, value: string } | { ok: false, message: string }}
 */
export function validateInputPath(input) {
  if (typeof input !== 'string' || input.trim().length === 0) {
    return { ok: false, message: '请填写一个绝对路径（目录或 .zip 文件）。' };
  }
  const value = input.trim();
  if (value.length > 4096) return { ok: false, message: '路径太长，最多 4096 个字符。' };
  if (value.includes('\u0000')) return { ok: false, message: '路径里不能有 NUL 字符。' };
  if (!path.isAbsolute(value)) {
    return { ok: false, message: `请填绝对路径，"${value}" 是相对路径。` };
  }
  if (value.split(/[\\/]+/).includes('..')) {
    return { ok: false, message: '路径里不能含 ".." 段，请填规范化之后的绝对路径。' };
  }
  return { ok: true, value };
}

/**
 * @param {object} [options]
 * @param {string} options.input
 * @param {object} [options.github]
 * @param {string} [options.scanRoot]
 * @param {object} [options.io]
 * @param {object} [options.limits]
 * @param {() => string} [options.now]
 * @returns {{ report: object, text: string }}
 */
export function scanTarget(options) {
  const io = options.io ?? createDefaultIo();
  const limits = { ...DEFAULT_LIMITS, ...(options.limits ?? {}) };
  const now = options.now ?? (() => new Date().toISOString());
  const validation = validateInputPath(options.input);
  if (!validation.ok) throw new ScanError('invalid-path', validation.message);
  const inputPath = validation.value;

  let stat;
  try {
    stat = io.lstatSync(inputPath);
  } catch {
    throw new ScanError('not-found', `这个路径不存在或读不出来：${inputPath}`);
  }
  if (stat.isSymbolicLink()) {
    throw new ScanError('unsupported-input', '这个路径是符号链接，没有跟随。请填它指向的真实路径。');
  }
  if (stat.isFile()) {
    if (!ZIP_EXTENSION.test(inputPath)) {
      throw new ScanError('unsupported-input', '只支持目录或 .zip 文件，请检查路径。');
    }
    if (Number(stat.size) > limits.maxZipBytes) {
      throw new ScanError(
        'zip-too-large',
        `这个 zip 有 ${stat.size} 字节，超过上限 ${limits.maxZipBytes} 字节，没有读取。`,
      );
    }
  } else if (!stat.isDirectory()) {
    throw new ScanError('unsupported-input', '只支持目录或 .zip 文件，请检查路径。');
  }
  const kind = stat.isFile() ? 'zip' : 'directory';
  let root = inputPath;
  try {
    root = io.realpathSync(options.scanRoot ?? inputPath);
  } catch {
    root = inputPath;
  }
  const github = options.github === undefined ? undefined : { ...options.github };

  const notes = [];
  const skipped = [];
  let files = [];
  let bytes = 0;
  if (kind === 'zip') {
    const archive = readZipArchive({ buffer: io.readFileSync(inputPath), limits });
    files = archive.entries.map((entry) => ({
      relativePath: entry.name,
      kind: 'file',
      size: entry.data.length,
      data: entry.data,
    }));
    for (const entry of archive.skipped) {
      skipped.push({ file: entry.file, reason: entry.reason, label: SKIP_LABELS[entry.reason] ?? entry.reason, detail: entry.detail });
    }
  } else {
    const collected = collectDirectory({ root, io, limits });
    files = collected.files;
    for (const entry of collected.skipped) {
      skipped.push({ ...entry, label: SKIP_LABELS[entry.reason] ?? entry.reason });
    }
    if (collected.truncated) notes.push('条目数超过上限，报告只覆盖读到的那部分。');
  }

  const findings = [];
  const unanalyzable = [];
  const permissionFiles = [];
  const manifests = [];
  const commandHits = new Map();
  const hostHits = new Map();
  const outsideHits = new Map();
  let analyzed = 0;

  for (const file of files) {
    const relativePath = file.relativePath;
    if (file.kind === 'symlink') {
      const target = file.target ? ` -> ${file.target}` : '';
      skipped.push({
        file: relativePath,
        reason: 'symlink',
        label: SKIP_LABELS.symlink,
        detail: file.target ? `指向 ${file.target}，没有跟随。` : '没有跟随。',
      });
      findings.push(
        makeFinding({
          rule: RULE_BY_ID.get('skipped-symlink'),
          file: relativePath,
          line: 0,
          snippet: `symlink${target}`,
          match: `symlink${target}`,
        }),
      );
      continue;
    }
    bytes += file.size;
    if (file.size > limits.maxFileBytes) {
      const detail = `${file.size} 字节，超过单文件上限 ${limits.maxFileBytes} 字节，没有读取。`;
      skipped.push({ file: relativePath, reason: 'too-large', label: SKIP_LABELS['too-large'], detail });
      findings.push(
        makeFinding({
          rule: RULE_BY_ID.get('skipped-too-large'),
          file: relativePath,
          line: 0,
          snippet: `${file.size} bytes > ${limits.maxFileBytes}`,
          match: `${file.size} bytes`,
          detail,
        }),
      );
      continue;
    }
    let data = file.data;
    if (data === undefined) {
      try {
        data = io.readFileSync(path.join(root, relativePath));
      } catch {
        skipped.push({ file: relativePath, reason: 'unreadable', label: SKIP_LABELS.unreadable, detail: '文件读不出来。' });
        continue;
      }
    }
    if (looksBinary(data)) {
      const detail = '内容里有 NUL 字节，按二进制处理，没有逐行分析。';
      skipped.push({ file: relativePath, reason: 'binary', label: SKIP_LABELS.binary, detail });
      findings.push(
        makeFinding({
          rule: RULE_BY_ID.get('skipped-binary'),
          file: relativePath,
          line: 0,
          snippet: `binary ${data.length} bytes`,
          match: 'NUL byte',
          detail,
        }),
      );
      continue;
    }
    const scope = scopeOf(relativePath);
    if (scope === undefined) {
      skipped.push({
        file: relativePath,
        reason: 'unsupported-type',
        label: SKIP_LABELS['unsupported-type'],
        detail: `扩展名 .${extensionOf(relativePath)} 不按文本分析。`,
      });
      continue;
    }
    const text = data.toString('utf8');
    const vendor = isVendorPath(relativePath);
    const minified = !vendor && isMinified({ text, bytes: data.length, scope });
    if (vendor || minified) {
      unanalyzable.push({ file: relativePath, kind: vendor ? 'vendor' : 'minified', bytes: data.length, note: UNANALYZABLE_NOTE });
      continue;
    }
    analyzed += 1;

    const isTest = isTestPath(relativePath);
    const isInstruction = isInstructionPath(relativePath);
    const isConfig = isConfigPath(relativePath);
    const lines = text.split('\n');

    for (const rule of LINE_RULES) {
      if (!ruleApplies(rule, scope, isInstruction, isConfig)) continue;
      let matches = 0;
      for (let index = 0; index < lines.length && matches < limits.maxMatchesPerFile; index += 1) {
        const line = lines[index];
        if (line.length === 0) continue;
        const match = rule.pattern.exec(line);
        if (!match) continue;
        if (rule.exclude && rule.exclude(line, match, lines, index)) continue;
        const trimmed = clip(line.trim(), limits.snippetLength);
        const evidence = rule.maskMatch ? maskSecret(match[0]) : clip(match[0], limits.matchLength);
        findings.push(
          makeFinding({
            rule,
            file: relativePath,
            line: index + 1,
            snippet: rule.maskMatch ? trimmed.replace(match[0], maskSecret(match[0])) : trimmed,
            match: evidence,
            inTests: isTest,
            context: rule.withContext ? buildContext(lines, index, limits) : undefined,
          }),
        );
        matches += 1;
      }
    }

    if (!isTest) {
      collectCommands(lines, relativePath, scope, commandHits, limits);
      collectHosts(lines, relativePath, scope, isInstruction, isConfig, hostHits);
      collectOutsidePaths(lines, relativePath, outsideHits);
    }
    if (!isTest && SCRIPT_FILE.test(relativePath)) {
      permissionFiles.push({ relativePath, text });
    }
    if (MANIFEST_FILE.test(relativePath)) manifests.push({ relativePath, text });
  }

  const permissionResult = checkPermissions({ manifests, permissionFiles, findings, notes });
  const commands = finishAggregate(commandHits, limits, 'label', 'snippet');
  if (commands.truncated) notes.push(`命令清单只保留前 ${limits.maxAggregate} 条。`);
  const network = finishAggregate(hostHits, limits, 'host', 'host');
  if (network.truncated) notes.push(`外部域名清单只保留前 ${limits.maxAggregate} 条。`);
  const outsidePaths = finishAggregate(outsideHits, limits, 'kind', 'path');
  if (outsidePaths.truncated) notes.push(`包外路径清单只保留前 ${limits.maxAggregate} 条。`);

  sortFindings(findings);
  let findingsOut = findings;
  if (findings.length > limits.maxFindings) {
    findingsOut = findings.slice(0, limits.maxFindings);
    notes.push(`发现只保留前 ${limits.maxFindings} 条，其余没有写进报告。`);
  }

  const levels = emptyLevels();
  for (const finding of findingsOut) levels[finding.level] = (levels[finding.level] ?? 0) + 1;
  const summary = {
    entries: files.length,
    files: files.filter((file) => file.kind !== 'symlink').length,
    analyzed,
    unanalyzable: unanalyzable.length,
    skipped: skipped.length,
    bytes,
    levels,
    findings: findingsOut.length,
    commands: commands.entries.length,
    network: network.entries.length,
    outsidePaths: outsidePaths.entries.length,
  };

  unanalyzable.sort((a, b) => compareStrings(a.file, b.file));
  skipped.sort((a, b) => compareStrings(a.file, b.file) || compareStrings(a.reason, b.reason));

  const githubRoot = github === undefined ? undefined : `github:${github.canonicalUrl}`;
  const report = buildReport({
    scannedAt: now(),
    input: github === undefined
      ? { path: inputPath, kind, root }
      : { path: github.originalUrl, kind: 'github', root: githubRoot, compareRoot: githubRoot, github },
    limits,
    summary,
    findings: findingsOut,
    unanalyzable,
    skipped,
    commands: commands.entries,
    network: network.entries,
    outsidePaths: outsidePaths.entries,
    permissions: permissionResult,
    notes,
  });
  return { report, text: serializeReport(report) };
}

function ruleApplies(rule, scope, isInstruction, isConfig) {
  if (rule.instructionOnly && !isInstruction) return false;
  if (rule.configOnly && !isConfig) return false;
  if (rule.instructionOrWide) {
    if (!isInstruction && scope !== 'json' && scope !== 'html' && scope !== 'txt') return false;
  } else if (!rule.scopes.includes(scope)) {
    return false;
  }
  return true;
}

function clip(value, length) {
  return value.length > length ? `${value.slice(0, length)}…` : value;
}

function maskSecret(value) {
  return `<redacted:${value.length} chars>`;
}

// At least `contextLines` lines on each side, or `contextChars` characters where the file is shorter.
function buildContext(lines, index, limits) {
  let start = index;
  let end = index;
  while (start > 0 && (index - start < limits.contextLines || charsBefore(lines, start, index) < limits.contextChars)) {
    start -= 1;
  }
  while (end < lines.length - 1 && (end - index < limits.contextLines || charsAfter(lines, index, end) < limits.contextChars)) {
    end += 1;
  }
  const text = lines
    .slice(start, end + 1)
    .map((line, offset) => `${start + offset === index ? '> ' : '  '}${clip(line, limits.snippetLength)}`)
    .join('\n');
  return { startLine: start + 1, endLine: end + 1, text };
}

function charsBefore(lines, start, index) {
  let total = 0;
  for (let offset = start; offset < index; offset += 1) total += lines[offset].length + 1;
  return total;
}

function charsAfter(lines, index, end) {
  let total = 0;
  for (let offset = index + 1; offset <= end; offset += 1) total += lines[offset].length + 1;
  return total;
}

function collectCommands(lines, relativePath, scope, hits, limits) {
  const markdown = scope === 'md' ? markdownCommandUnits(lines) : null;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.length === 0) continue;
    const candidates = markdown === null ? [line] : markdown.get(index) ?? [];
    for (const candidate of candidates) {
      const negatedPipe = hasNegatedInstallContext(lines, index);      for (const entry of COMMAND_PATTERNS) {
        if (negatedPipe && entry.label === '远端脚本管道') continue;
        if (!entry.pattern.test(candidate)) continue;
        if (candidate.includes('\\') && /\\[a-z]{1,2}\b/iu.test(candidate)) continue;
        const snippet = clip(candidate.trim(), limits.snippetLength);
        const key = `${entry.label}\n${snippet}`;
        let hit = hits.get(key);
        if (hit === undefined) {
          hit = { label: entry.label, snippet, count: 0, files: new Set(), first: { file: relativePath, line: index + 1 } };
          hits.set(key, hit);
        }
        hit.count += 1;
        hit.files.add(relativePath);
      }
    }
  }
}

// Markdown prose is not executable. Only inline/fenced code, and shell or install fences, may add
// commands; a bare English word in a paragraph never does.
function markdownCommandUnits(lines) {
  const result = new Map();
  let fence = null;
  let paragraph = [];
  const flushParagraph = () => {
    for (const item of paragraph) {
      if (!/\b(?:install|installation|setup|run|execute|usage|quick\s*start)\b|安装|运行|执行|用法/iu.test(item.text)) continue;
      const units = [];
      for (const match of item.text.matchAll(/`([^`\n]+)`/gu)) units.push(match[1]);
      for (const match of item.text.matchAll(/^ {4}([^\n]+)$/gmu)) units.push(match[1]);
      result.set(item.line, units);
    }
    paragraph = [];
  };
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const marker = /^\s{0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
    if (marker !== null) {
      flushParagraph();
      if (fence === null) {
        fence = { char: marker[1][0], length: marker[1].length, info: marker[2].trim().toLowerCase(), active: false };
        fence.active = /^(?:shell|sh|bash|zsh|console|install|dockerfile|makefile|powershell|pwsh|cmd|bat|curl)(?:\s|$)/u.test(fence.info) || fence.info === 'curl';
      } else if (marker[1][0] === fence.char && marker[1].length >= fence.length && marker[2].trim() === '') {
        fence = null;
      }
      continue;
    }
    if (fence !== null) {
      if (fence.active || fence.info === '') result.set(index, [line]);
      continue;
    }
    if (line.trim() === '') {
      flushParagraph();
      continue;
    }
    if (/^\s{0,3}(?:[-*+]|\d+[.)])\s/u.test(line)) flushParagraph();
    if (/^\s{4}\S/u.test(line)) result.set(index, [line.trimStart()]);
    paragraph.push({ line: index, text: line });
  }
  flushParagraph();
  return result;
}

function collectHosts(lines, relativePath, scope, isInstruction, isConfig, hits) {
  // Only files that can issue a request count: a URL in a data file such as a catalog or a lock
  // file is a reference, not a connection.
  const harvest = scope === 'code' || scope === 'html' || scope === 'style' || (scope === 'json' && isConfig);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.length === 0) continue;
    // Instruction files only count when the URL sits on a line that runs a shell command.
    if (!harvest && !(isInstruction && SHELL_COMMAND.test(line))) continue;
    for (const match of line.matchAll(URL_HOST)) {
      const host = match[1].toLowerCase();
      if (NON_REQUEST_HOSTS.has(host) || !isExternalHost(host)) continue;
      let hit = hits.get(host);
      if (hit === undefined) {
        hit = { host, count: 0, files: new Set(), first: { file: relativePath, line: index + 1 } };
        hits.set(host, hit);
      }
      hit.count += 1;
      hit.files.add(relativePath);
    }
  }
}

function collectOutsidePaths(lines, relativePath, hits) {
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.length === 0) continue;
    for (const entry of OUTSIDE_PATH_PATTERNS) {
      for (const match of line.matchAll(entry.pattern)) {
        // A path is trimmed of trailing punctuation; a call such as homedir() is kept as written.
        const value = entry.kind === 'api' ? match[0] : cleanPath(match[0]);
        if (value.length === 0 || !isPlausibleAbsolutePath(value)) continue;
        const key = `${entry.kind}\n${value}`;
        let hit = hits.get(key);
        if (hit === undefined) {
          hit = { kind: entry.kind, path: value, count: 0, files: new Set(), first: { file: relativePath, line: index + 1 } };
          hits.set(key, hit);
        }
        hit.count += 1;
        hit.files.add(relativePath);
      }
    }
  }
}

function cleanPath(value) {
  let end = value.length;
  while (end > 0 && '.,;:!?)]}"\''.includes(value[end - 1])) end -= 1;
  return value.slice(0, end);
}

function isPlausibleAbsolutePath(value) {
  if (value.startsWith('~')) return !/[*?[\]{}()]/u.test(value);
  if (/^[A-Za-z]:[\\/]/u.test(value)) {
    // Windows paths cannot contain these characters. A doubled backslash in a source literal is
    // a path escape; a single backslash followed by a regex-style \b, \w or \s is not.
    if (/[*?"<>|{}\[\]()]/u.test(value)) return false;
    if (/(?<!\\)\\[a-z0-9]{1,2}\b/iu.test(value)) return false;
    return !/^[A-Za-z]:\\[^\\]*$/u.test(value) || /^[A-Za-z]:\\(?:Users|Program Files|Windows|Temp)\\/iu.test(value);
  }
  // Unix globs and code/regex fragments are not concrete paths. Real glob paths are intentionally
  // left out rather than claiming that a pattern is a file the package reads.
  return !/[*?{}\[\]()]/u.test(value);
}

function finishAggregate(hits, limits, primary, secondary) {
  const entries = [...hits.values()]
    .map((hit) => {
      const { files, ...rest } = hit;
      return { ...rest, files: [...files].sort(compareStrings) };
    })
    .sort((a, b) => compareStrings(a[primary], b[primary]) || compareStrings(a[secondary], b[secondary]));
  return { entries: entries.slice(0, limits.maxAggregate), truncated: entries.length > limits.maxAggregate };
}

function checkPermissions({ manifests, permissionFiles, findings, notes }) {
  if (manifests.length === 0) {
    return { status: 'not-applicable', manifest: null, declared: [], used: [], undeclared: [] };
  }
  manifests.sort((a, b) => depthOf(a.relativePath) - depthOf(b.relativePath) || compareStrings(a.relativePath, b.relativePath));
  const manifestFile = manifests[0];
  if (manifests.length > 1) {
    notes.push(`被扫包里有 ${manifests.length} 个 miniapp/miniapp.json，权限一致性只对照最浅的那个（${manifestFile.relativePath}）。`);
  }
  let manifest = null;
  try {
    manifest = JSON.parse(manifestFile.text);
  } catch {
    notes.push(`${manifestFile.relativePath} 不是合法 JSON，按没有声明任何权限处理。`);
  }
  const declared = declaredGrants(manifest);
  const packagePrefix = manifestFile.relativePath.replace(MANIFEST_FILE, '');
  const eligible = permissionFiles.filter((file) => file.relativePath.startsWith(packagePrefix));
  const result = checkPermissionUsage({ files: eligible, declared });
  for (const mismatch of result.mismatches) {
    findings.push(
      makeFinding({
        rule: RULE_BY_ID.get('permission-mismatch'),
        file: mismatch.file,
        line: mismatch.line,
        snippet: clip(mismatch.snippet, DEFAULT_LIMITS.snippetLength),
        match: mismatch.grant,
        detail: `调用了需要 ${mismatch.grant} 的接口（${mismatch.title}），但 ${manifestFile.relativePath} 没有声明它。`,
        inTests: false,
      }),
    );
  }
  return {
    status: 'checked',
    manifest: manifestFile.relativePath,
    declared: [...declared].sort(compareStrings),
    used: result.used,
    undeclared: result.mismatches.map((mismatch) => ({
      grant: mismatch.grant,
      title: mismatch.title,
      file: mismatch.file,
      line: mismatch.line,
    })),
  };
}

function depthOf(relativePath) {
  return relativePath.split('/').length;
}
