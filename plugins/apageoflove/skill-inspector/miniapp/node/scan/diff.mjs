// Difference between two reports of the same scan root: which findings appeared, which went away,
// and which keep their place but changed their text or level.

import { compareStrings } from './text.mjs';

function identityKey(finding) {
  return `${finding.rule}|${finding.file}|${finding.line}`;
}

function groupFindings(findings) {
  const groups = new Map();
  for (const finding of findings) {
    const key = identityKey(finding);
    const group = groups.get(key);
    if (group) group.push(finding);
    else groups.set(key, [finding]);
  }
  return groups;
}

function sameFindings(before, after) {
  if (before.length !== after.length) return false;
  const ids = new Set(before.map((finding) => finding.id));
  for (const finding of after) {
    if (!ids.has(finding.id)) return false;
  }
  return true;
}

/**
 * The identity two reports must share to be comparable. Local scans use the real path; GitHub
 * scans use the canonical repository URL because every download gets a new temporary directory.
 * Reports written before `compareRoot` existed keep their original root-based identity.
 *
 * @param {object} report
 * @returns {string}
 */
export function comparisonRoot(report) {
  return report.input.compareRoot ?? report.input.root;
}

/**
 * @param {{ id: string, report: object }} base
 * @param {{ id: string, report: object }} head
 * @returns {object}
 */
export function diffReports(base, head) {
  const baseGroups = groupFindings(base.report.findings);
  const headGroups = groupFindings(head.report.findings);
  const keys = [...new Set([...baseGroups.keys(), ...headGroups.keys()])].sort(compareStrings);
  const added = [];
  const removed = [];
  const changed = [];
  for (const key of keys) {
    const before = baseGroups.get(key) ?? [];
    const after = headGroups.get(key) ?? [];
    if (before.length === 0) {
      added.push(...after);
      continue;
    }
    if (after.length === 0) {
      removed.push(...before);
      continue;
    }
    if (!sameFindings(before, after)) changed.push({ key, before, after });
  }
  return {
    schemaVersion: 1,
    base: { id: base.id, scannedAt: base.report.scannedAt, root: base.report.input.root },
    head: { id: head.id, scannedAt: head.report.scannedAt, root: head.report.input.root },
    sameRoot: comparisonRoot(base.report) === comparisonRoot(head.report),
    counts: {
      added: added.length,
      removed: removed.length,
      changed: changed.length,
      levels: { base: base.report.summary.levels, head: head.report.summary.levels },
    },
    added,
    removed,
    changed,
  };
}
