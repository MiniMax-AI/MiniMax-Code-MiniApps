// The report object and its canonical text form. Every array is sorted and every object is built
// in a fixed key order, so the same input always serialises to the same bytes.

import { createHash } from 'node:crypto';

import { LEVELS } from './rules.mjs';
import { compareStrings } from './text.mjs';

export function hashId(...parts) {
  return createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 16);
}

export function emptyLevels() {
  const levels = {};
  for (const level of LEVELS) levels[level] = 0;
  return levels;
}

/**
 * @param {object} options
 * @param {object} options.rule
 * @param {string} options.file
 * @param {number} options.line
 * @param {string} options.snippet
 * @param {string} [options.match]
 * @param {string} [options.detail]
 * @param {boolean} [options.inTests]
 * @param {object} [options.context]
 */
export function makeFinding({ rule, file, line, snippet, match, detail, inTests = false, context }) {
  const finding = {
    id: hashId(rule.id, file, String(line), snippet),
    rule: rule.id,
    level: rule.level,
    title: rule.title,
    detail: detail ?? rule.detail,
    file,
    line,
    snippet,
    match: match ?? snippet,
    inTests,
  };
  if (context !== undefined) finding.context = context;
  return finding;
}

export function sortFindings(findings) {
  return findings.sort(
    (a, b) =>
      compareStrings(a.file, b.file) ||
      a.line - b.line ||
      compareStrings(a.rule, b.rule) ||
      compareStrings(a.id, b.id),
  );
}

export function serializeReport(report) {
  return `${JSON.stringify(report, null, 2)}\n`;
}

/**
 * @param {object} options
 * @returns {object}
 */
export function buildReport({
  scannedAt,
  input,
  limits,
  summary,
  findings,
  unanalyzable,
  skipped,
  commands,
  network,
  outsidePaths,
  permissions,
  notes,
}) {
  return {
    schemaVersion: 1,
    tool: 'skill-inspector',
    scannedAt,
    input,
    limits: {
      maxFileBytes: limits.maxFileBytes,
      maxEntries: limits.maxEntries,
      maxFindings: limits.maxFindings,
      maxAggregate: limits.maxAggregate,
      maxZipEntries: limits.maxZipEntries,
      maxZipEntryBytes: limits.maxZipEntryBytes,
      maxZipTotalBytes: limits.maxZipTotalBytes,
    },
    summary,
    findings,
    unanalyzable,
    skipped,
    commands,
    network,
    outsidePaths,
    permissions,
    notes: [
      '规则是静态文本匹配，有盲区；别名调用、动态拼接、模板字符串表达式和二进制内容可能漏报。',
      '覆盖统计只说明读到了多少条目，不代表已完整检查；第三方打包和跳过的内容没有逐行分析。',
      '发现数是命中条数，不是风险数；请结合原文和上下文逐条判断。',
      ...notes,
    ],
  };
}
