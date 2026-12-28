// Pure helpers that shape a report for the page: how findings are grouped, how the entries that
// were not analysed line by line are summarised, and how the command list is merged. They hold no
// DOM and no browser globals, so the grouping rules are covered by Node tests.

function compare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** @param {string} kind */
export function inputKindLabel(kind) {
  if (kind === 'github') return 'GitHub';
  return kind === 'zip' ? 'zip' : '目录';
}

/**
 * The level counts a history row shows: every level above zero, or `0 条发现` when all are zero.
 *
 * @param {Record<string, number> | undefined} levels
 * @param {string[]} order
 * @returns {string}
 */
export function levelSummary(levels, order) {
  const parts = order.filter((level) => (levels?.[level] ?? 0) > 0).map((level) => `${level} ${levels[level]}`);
  return parts.length > 0 ? parts.join(' · ') : '0 条发现';
}

/**
 * Findings grouped by level (in the given order) and then by rule (in first-seen order).
 *
 * @param {object[]} findings
 * @param {string[]} levelOrder
 * @returns {{ level: string, rule: string, title: string, findings: object[] }[]}
 */
export function groupFindings(findings, levelOrder) {
  const groups = new Map();
  for (const finding of findings) {
    const key = `${finding.level}\n${finding.rule}`;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { level: finding.level, rule: finding.rule, title: finding.title, findings: [finding] });
    else group.findings.push(finding);
  }
  const rank = new Map(levelOrder.map((level, index) => [level, index]));
  return [...groups.values()].sort(
    (a, b) => (rank.get(a.level) ?? levelOrder.length) - (rank.get(b.level) ?? levelOrder.length),
  );
}

/**
 * Every entry the scan did not read line by line, grouped by the reason it carries.
 *
 * @param {{ skipped?: object[], unanalyzable?: object[] }} report
 * @returns {{ key: string, text: string, count: number, files: { file: string, suffix: string }[] }[]}
 */
export function groupCoverage(report) {
  const groups = new Map();
  for (const entry of report.skipped ?? []) {
    const reason = typeof entry.detail === 'string' && entry.detail !== '' ? entry.detail : entry.label;
    const key = `skipped:${reason}`;
    const text = String(reason).replace(/。$/u, '');
    const group = groups.get(key) ?? { key, text, count: 0, files: [] };
    group.count += 1;
    group.files.push({ file: entry.file, suffix: '' });
    groups.set(key, group);
  }
  for (const entry of report.unanalyzable ?? []) {
    const key = `bundle:${entry.kind}`;
    const group = groups.get(key) ?? { key, text: entry.kind === 'vendor' ? '第三方目录' : '打包产物', count: 0, files: [] };
    group.count += 1;
    group.files.push({ file: entry.file, suffix: `（${entry.bytes} 字节）` });
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || compare(a.text, b.text));
}

/**
 * Command entries merged by their label: one row per kind of command, with every original entry
 * (its snippet and first location) kept for the expanded view.
 *
 * @param {{ label: string, snippet: string, count: number, files: string[], first?: { file: string, line: number } }[]} commands
 * @returns {{ label: string, count: number, files: string[], entries: object[] }[]}
 */
export function mergeCommands(commands) {
  const rows = new Map();
  for (const command of commands) {
    const row = rows.get(command.label) ?? { label: command.label, count: 0, files: new Set(), entries: [] };
    row.count += command.count;
    for (const file of command.files) row.files.add(file);
    row.entries.push(command);
    rows.set(command.label, row);
  }
  return [...rows.values()].map((row) => ({ label: row.label, count: row.count, files: [...row.files].sort(compare), entries: row.entries }));
}

/**
 * The rows of a list the page shows before the rest is asked for.
 *
 * @template T
 * @param {T[]} rows
 * @param {boolean} showAll
 * @param {number} [limit]
 * @returns {T[]}
 */
export function visibleRows(rows, showAll, limit = 5) {
  return showAll ? rows : rows.slice(0, limit);
}
