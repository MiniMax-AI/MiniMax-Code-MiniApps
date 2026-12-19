import { copyFile, mkdir, readFile, readdir, rm, stat } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';

const MAX_BACKUP_FILE = 24 * 1024 * 1024;
const MAX_DIFF_BYTES = 12 * 1024 * 1024;
const LCS_CELLS = 250000;
const MAX_HUNK_LINES = 400;

export async function walk(dir, base, out) {
  const target = base || dir;
  const list = out || [];
  let entries = [];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    return list;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      await walk(full, target, list);
    } else if (entry.isFile()) {
      let size = 0;
      let mtime = 0;
      try {
        const info = await stat(full);
        size = info.size;
        mtime = info.mtimeMs;
      } catch (error) {
        size = 0;
      }
      list.push({
        path: relative(target, full).split(/[\\/]/).join('/'),
        size: size,
        mtime: mtime,
      });
    }
  }
  return list;
}

export async function createBackup(sourceDir, backupDir) {
  const manifest = [];
  const skipped = [];
  const files = sourceDir ? await walk(sourceDir, sourceDir, []) : [];
  await mkdir(backupDir, { recursive: true });
  for (const file of files) {
    if (file.size > MAX_BACKUP_FILE) {
      skipped.push(file.path);
      continue;
    }
    const destination = join(backupDir, file.path);
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(join(sourceDir, file.path), destination);
    manifest.push({ path: file.path, size: file.size });
  }
  return { manifest: manifest, skipped: skipped };
}

async function readText(file) {
  try {
    const info = await stat(file);
    if (info.size > MAX_DIFF_BYTES) return null;
    return await readFile(file, 'utf8');
  } catch (error) {
    return null;
  }
}

function splitLines(text) {
  return String(text).split(/\r\n|\r|\n/);
}

function lcsOps(a, b) {
  const n = a.length;
  const m = b.length;
  if (n * m > LCS_CELLS) return null;
  const table = [];
  for (let i = 0; i <= n; i += 1) table.push(new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ type: 'ctx', text: a[i] });
      i += 1;
      j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      ops.push({ type: 'del', text: a[i] });
      i += 1;
    } else {
      ops.push({ type: 'add', text: b[j] });
      j += 1;
    }
  }
  while (i < n) { ops.push({ type: 'del', text: a[i] }); i += 1; }
  while (j < m) { ops.push({ type: 'add', text: b[j] }); j += 1; }
  return ops;
}

function anchorPairs(a, b) {
  const countA = new Map();
  for (const line of a) countA.set(line, (countA.get(line) || 0) + 1);
  const countB = new Map();
  for (const line of b) countB.set(line, (countB.get(line) || 0) + 1);
  const positionA = new Map();
  for (let index = 0; index < a.length; index += 1) {
    if (countA.get(a[index]) === 1) positionA.set(a[index], index);
  }
  const pairs = [];
  for (let index = 0; index < b.length; index += 1) {
    const line = b[index];
    if (countB.get(line) !== 1) continue;
    const left = positionA.get(line);
    if (left === undefined) continue;
    pairs.push([left, index]);
  }
  pairs.sort(function (x, y) { return x[0] - y[0] || x[1] - y[1]; });
  return pairs;
}

function longestIncreasing(pairs) {
  if (!pairs.length) return [];
  const tails = [];
  const tailIndex = [];
  const previous = new Array(pairs.length).fill(-1);
  for (let k = 0; k < pairs.length; k += 1) {
    const value = pairs[k][1];
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (tails[middle] < value) low = middle + 1;
      else high = middle;
    }
    tails[low] = value;
    tailIndex[low] = k;
    previous[k] = low > 0 ? tailIndex[low - 1] : -1;
  }
  const result = [];
  let cursor = tailIndex[tailIndex.length - 1];
  while (cursor >= 0) {
    result.push(pairs[cursor]);
    cursor = previous[cursor];
  }
  result.reverse();
  return result;
}

function diffRange(a, b, aStart, bStart, aEnd, bEnd, ops) {
  while (aStart < aEnd && bStart < bEnd && a[aStart] === b[bStart]) {
    ops.push({ type: 'ctx', text: a[aStart] });
    aStart += 1;
    bStart += 1;
  }
  const tail = [];
  while (aEnd > aStart && bEnd > bStart && a[aEnd - 1] === b[bEnd - 1]) {
    aEnd -= 1;
    bEnd -= 1;
    tail.push(a[aEnd]);
  }
  const segA = a.slice(aStart, aEnd);
  const segB = b.slice(bStart, bEnd);
  if (!segA.length && !segB.length) {
    for (let index = tail.length - 1; index >= 0; index -= 1) ops.push({ type: 'ctx', text: tail[index] });
    return;
  }
  if (!segA.length) {
    for (const line of segB) ops.push({ type: 'add', text: line });
  } else if (!segB.length) {
    for (const line of segA) ops.push({ type: 'del', text: line });
  } else if (segA.length * segB.length <= LCS_CELLS) {
    const segment = lcsOps(segA, segB);
    for (const op of segment) ops.push(op);
  } else {
    const anchors = longestIncreasing(anchorPairs(segA, segB));
    if (!anchors.length) {
      for (const line of segA) ops.push({ type: 'del', text: line });
      for (const line of segB) ops.push({ type: 'add', text: line });
    } else {
      let offsetA = 0;
      let offsetB = 0;
      for (const pair of anchors) {
        diffRange(a, b, aStart + offsetA, bStart + offsetB, aStart + pair[0], bStart + pair[1], ops);
        ops.push({ type: 'ctx', text: a[aStart + pair[0]] });
        offsetA = pair[0] + 1;
        offsetB = pair[1] + 1;
      }
      diffRange(a, b, aStart + offsetA, bStart + offsetB, aEnd, bEnd, ops);
    }
  }
  for (let index = tail.length - 1; index >= 0; index -= 1) ops.push({ type: 'ctx', text: tail[index] });
}

export async function buildHunks(beforePath, afterPath) {
  const beforeText = await readText(beforePath);
  const afterText = await readText(afterPath);
  if (beforeText === null || afterText === null) {
    return { added: 0, removed: 0, hunks: [], truncated: false, binary: true };
  }
  const a = splitLines(beforeText);
  const b = splitLines(afterText);
  const ops = [];
  diffRange(a, b, 0, 0, a.length, b.length, ops);
  let added = 0;
  let removed = 0;
  for (const op of ops) {
    if (op.type === 'add') added += 1;
    else if (op.type === 'del') removed += 1;
  }
  const keep = new Set();
  for (let index = 0; index < ops.length; index += 1) {
    if (ops[index].type === 'ctx') continue;
    for (let back = 1; back <= 2; back += 1) {
      const position = index - back;
      if (position >= 0 && ops[position].type === 'ctx') keep.add(position);
    }
    for (let forward = 0; forward <= 2; forward += 1) {
      const position = index + forward;
      if (position < ops.length && ops[position].type === 'ctx') keep.add(position);
    }
  }
  const hunks = [];
  let truncated = false;
  let opened = false;
  for (let index = 0; index < ops.length; index += 1) {
    const op = ops[index];
    if (op.type === 'ctx' && !keep.has(index)) {
      if (opened) {
        hunks.push({ type: 'gap' });
        opened = false;
      }
      continue;
    }
    if (hunks.length >= MAX_HUNK_LINES) {
      truncated = true;
      break;
    }
    opened = true;
    hunks.push({ type: op.type, text: op.text });
  }
  return { added: added, removed: removed, hunks: hunks, truncated: truncated, binary: false };
}

export async function diffFolders(backupDir, currentDir, manifest) {
  const before = new Map();
  for (const item of manifest) before.set(item.path, item);
  const currentFiles = currentDir ? await walk(currentDir, currentDir, []) : [];
  const now = new Map();
  for (const item of currentFiles) now.set(item.path, item);
  const changes = [];
  for (const [path, meta] of now) {
    const previous = before.get(path);
    if (!previous) {
      let lines = 0;
      const text = await readText(join(currentDir, path));
      if (text !== null) lines = splitLines(text).length;
      changes.push({ path: path, status: 'added', added: lines, removed: 0, hunks: [], truncated: false, binary: false });
      continue;
    }
    let same = previous.size === meta.size;
    if (same) {
      const beforeText = await readText(join(backupDir, path));
      const afterText = await readText(join(currentDir, path));
      if (beforeText !== null && afterText !== null) same = beforeText === afterText;
    }
    if (same) continue;
    const detail = await buildHunks(join(backupDir, path), join(currentDir, path));
    changes.push({
      path: path,
      status: 'modified',
      added: detail.added,
      removed: detail.removed,
      hunks: detail.hunks,
      truncated: detail.truncated,
      binary: detail.binary,
    });
  }
  for (const [path] of before) {
    if (!now.has(path)) {
      changes.push({ path: path, status: 'removed', added: 0, removed: 0, hunks: [], truncated: false, binary: false });
    }
  }
  changes.sort(function (a, b) { return a.path.localeCompare(b.path); });
  return changes;
}

export async function restoreBackup(backupDir, currentDir, manifest) {
  const restored = [];
  for (const item of manifest) {
    const source = join(backupDir, item.path);
    const destination = join(currentDir, item.path);
    try {
      await stat(source);
    } catch (error) {
      continue;
    }
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(source, destination);
    restored.push(item.path);
  }
  const before = new Set(manifest.map(function (item) { return item.path; }));
  const currentFiles = currentDir ? await walk(currentDir, currentDir, []) : [];
  const removed = [];
  for (const file of currentFiles) {
    if (before.has(file.path)) continue;
    try {
      await rm(join(currentDir, file.path));
      removed.push(file.path);
    } catch (error) {
      // reported as not removed
    }
  }
  return { restored: restored, removed: removed };
}
