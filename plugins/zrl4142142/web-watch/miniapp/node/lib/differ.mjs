// 行级差异：LCS 对齐 + 上下文裁剪。
// 输出 op 列表：{ type: 'ctx' | 'add' | 'del' | 'gap', a, b, text }
// a / b 是各自数组里的行号（1 起），null 表示该侧没有对应行。

const MAX_LCS_CELLS = 2_000_000; // ~2M 格，超出就退化成整块替换
const CONTEXT = 3;

function lcsOps(a, b) {
  const n = a.length;
  const m = b.length;
  if (n === 0) return b.map((text, i) => ({ type: 'add', a: null, b: i + 1, text }));
  if (m === 0) return a.map((text, i) => ({ type: 'del', a: i + 1, b: null, text }));

  if (n * m > MAX_LCS_CELLS) {
    return [
      ...a.map((text, i) => ({ type: 'del', a: i + 1, b: null, text })),
      ...b.map((text, i) => ({ type: 'add', a: null, b: i + 1, text })),
    ];
  }

  const width = m + 1;
  const dp = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    const rowBase = i * width;
    const nextBase = (i + 1) * width;
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[rowBase + j] = a[i] === b[j]
        ? dp[nextBase + j + 1] + 1
        : Math.max(dp[nextBase + j], dp[rowBase + j + 1]);
    }
  }

  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ type: 'ctx', a: i + 1, b: j + 1, text: a[i] });
      i += 1;
      j += 1;
    } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
      ops.push({ type: 'del', a: i + 1, b: null, text: a[i] });
      i += 1;
    } else {
      ops.push({ type: 'add', a: null, b: j + 1, text: b[j] });
      j += 1;
    }
  }
  while (i < n) {
    ops.push({ type: 'del', a: i + 1, b: null, text: a[i] });
    i += 1;
  }
  while (j < m) {
    ops.push({ type: 'add', a: null, b: j + 1, text: b[j] });
    j += 1;
  }
  return ops;
}

/** 去掉公共前后缀，让 LCS 只跑在真正变化的片段上。 */
function trimCommon(a, b) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  return { start, endA, endB };
}

/**
 * 比较前后两版正文行。
 * 返回 { ops, added, removed, changed, summary }。
 * ops 里只保留变更点附近的上下文，其余折叠成 gap，避免快照膨胀。
 */
export function diffLines(prevLines, nextLines) {
  const a = Array.isArray(prevLines) ? prevLines : [];
  const b = Array.isArray(nextLines) ? nextLines : [];

  const { start, endA, endB } = trimCommon(a, b);
  const midOps = lcsOps(a.slice(start, endA), b.slice(start, endB));

  const rawOps = [];
  for (let i = 0; i < start; i += 1) rawOps.push({ type: 'ctx', a: i + 1, b: i + 1, text: a[i] });
  for (const op of midOps) {
    rawOps.push({
      type: op.type,
      a: op.a === null ? null : op.a + start,
      b: op.b === null ? null : op.b + start,
      text: op.text,
    });
  }
  for (let k = 0; k < a.length - endA; k += 1) {
    const aIdx = endA + k + 1;
    const bIdx = endB + k + 1;
    rawOps.push({ type: 'ctx', a: aIdx, b: bIdx, text: a[aIdx - 1] });
  }

  let added = 0;
  let removed = 0;
  for (const op of rawOps) {
    if (op.type === 'add') added += 1;
    if (op.type === 'del') removed += 1;
  }

  const keep = new Set();
  rawOps.forEach((op, index) => {
    if (op.type === 'ctx') return;
    for (let k = index - CONTEXT; k <= index + CONTEXT; k += 1) {
      if (k >= 0 && k < rawOps.length) keep.add(k);
    }
  });

  const ops = [];
  let gapFrom = -1;
  rawOps.forEach((op, index) => {
    if (keep.has(index)) {
      if (gapFrom >= 0) {
        ops.push({ type: 'gap', a: null, b: null, count: gapFrom - index });
        gapFrom = -1;
      }
      ops.push(op);
    } else if (gapFrom < 0) {
      gapFrom = index;
    }
  });
  if (gapFrom >= 0) ops.push({ type: 'gap', a: null, b: null, count: rawOps.length - gapFrom });

  const changed = added + removed;
  return {
    ops,
    added,
    removed,
    changed,
    summary: changed === 0 ? '内容无变化' : `新增 ${added} 行 / 删除 ${removed} 行`,
  };
}
