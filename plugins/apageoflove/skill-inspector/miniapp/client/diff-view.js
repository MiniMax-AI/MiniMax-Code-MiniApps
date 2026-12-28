// Pure page-state helpers for the difference view. They hold no DOM and no browser globals, so the
// field grouping and request guard are covered by Node tests instead of only by screenshots.

export const DIFF_EMPTY_MESSAGE = '还没有对比过';
export const DIFF_ONE_REPORT_MESSAGE = '至少需要同一路径的两次扫描才能对比';

/** @param {{ id: string, root?: string, compareRoot?: string }[]} entries */
export function diffEntries(entries, compareRoot) {
  if (typeof compareRoot !== 'string' || compareRoot === '') return [];
  return entries.filter((entry) => (entry.compareRoot ?? entry.root) === compareRoot);
}

/**
 * Two explicit fields. A selected value is kept only while that report is still in the same-root
 * history, so a stale selection can never leak into a cross-path request.
 *
 * @param {{ id: string, root?: string, compareRoot?: string }[]} entries
 * @param {string | undefined} compareRoot
 * @param {{ baseId?: string, headId?: string }} selected
 */
export function diffViewState(entries, compareRoot, selected = {}) {
  const available = diffEntries(entries, compareRoot);
  const ids = new Set(available.map((entry) => entry.id));
  const baseId = ids.has(selected.baseId) ? selected.baseId : '';
  const headId = ids.has(selected.headId) ? selected.headId : '';
  const ready = baseId !== '' && headId !== '';
  return {
    available,
    baseId,
    headId,
    canCompare: ready,
    message: ready
      ? DIFF_EMPTY_MESSAGE
      : available.length < 2
        ? DIFF_ONE_REPORT_MESSAGE
        : '请先选旧报告和新报告',
    fields: [
      { name: 'base', label: '旧报告', id: 'diff-base', value: baseId },
      { name: 'head', label: '新报告', id: 'diff-head', value: headId },
    ],
  };
}

/**
 * @param {{ baseId?: string, headId?: string }} selected
 * @returns {{ ok: true, baseId: string, headId: string } | { ok: false, message: string }}
 */
export function validateDiffSelection(selected) {
  if (!selected.baseId || !selected.headId) return { ok: false, message: '请先选旧报告和新报告' };
  // Selecting the same report twice is allowed and deliberately produces an all-zero difference.
  return { ok: true, baseId: selected.baseId, headId: selected.headId };
}
