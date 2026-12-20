// @ts-check

import fs from 'node:fs/promises';
import path from 'node:path';
import { isInside, assertInsideRealpath, STATION_DATA_DIR } from './paths.mjs';

/**
 * 工作空间投影（只读）。
 * 为什么单独一层：空间站原先把工作空间当纯契约，只在系绳体检时读一个 space.json，
 * 界面里看不到工作空间本身。要「打开就是工作空间真实内容」，就得把目录结构读出来，
 * 但工作空间是用户资产：这里一律只读 —— 不建目录、不写文件、不跟随符号链接。
 */

/* 深度上限只防跑飞：10_代码 的 .pnpm 目录能到 20 层以上，压太低会把文件漏掉。 */
const MAX_DEPTH = 64;
const ZONE_BUDGET_MS = 45000;
const CACHE_TTL_MS = 10 * 60 * 1000;
const ENTRY_LIMIT_MAX = 500;

/** 每个工作空间一份快照；换工作空间整份作废。 */
const snapshots = new Map();

function keyOf(root) {
  return path.resolve(root).toLowerCase();
}

/** 下划线 / 点开头算系统区（_归档、_运行时、.tmp-bunny 这类），界面单独标。 */
function isSystemZone(name) {
  return name.startsWith('_') || name.startsWith('.');
}

async function statOf(target) {
  try {
    return await fs.lstat(target);
  } catch {
    return null;
  }
}

/** 一级条目：一次 readdir，快且可核对。 */
async function readShallow(root) {
  const zones = [];
  let entries;
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return { zones, error: 'READ_FAILED' };
  }
  for (const entry of entries) {
    // 空间站自己的记录区不是用户内容，不作为分区呈现。
    if (entry.name === STATION_DATA_DIR) continue;
    const full = path.join(root, entry.name);
    const stat = await statOf(full);
    if (!stat) continue;
    const link = stat.isSymbolicLink();
    const dir = !link && stat.isDirectory();
    zones.push({
      name: entry.name,
      kind: link ? 'link' : dir ? 'dir' : 'file',
      system: isSystemZone(entry.name),
      size: dir ? null : stat.size,
      mtime: stat.mtime.toISOString(),
      entries: dir ? 0 : null,
    });
  }
  for (const zone of zones) {
    if (zone.kind !== 'dir') continue;
    try {
      zone.entries = (await fs.readdir(path.join(root, zone.name))).length;
    } catch {
      zone.entries = null;
    }
  }
  zones.sort((a, b) => {
    if (a.kind === 'dir' && b.kind !== 'dir') return -1;
    if (a.kind !== 'dir' && b.kind === 'dir') return 1;
    return a.name.localeCompare(b.name);
  });
  return { zones, error: null };
}

/** 逐区深扫：每区一个预算，超预算标 partial，绝不让界面无限等。 */
async function scanDeep(root, snapshot) {
  const order = snapshot.zones
    .filter((zone) => zone.kind === 'dir')
    .slice()
    .sort((a, b) => (a.entries ?? 0) - (b.entries ?? 0));
  for (const zone of order) {
    snapshot.current = zone.name;
    const started = Date.now();
    const count = { files: 0, dirs: 0, bytes: 0, links: 0, partial: false };
    const stack = [{ dir: path.join(root, zone.name), depth: 1 }];
    while (stack.length) {
      if (Date.now() - started > ZONE_BUDGET_MS) {
        count.partial = true;
        break;
      }
      const { dir, depth } = stack.pop();
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      snapshot.visited += entries.length;
      for (const entry of entries) {
        if (entry.isSymbolicLink()) {
          count.links += 1;
          continue;
        }
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          count.dirs += 1;
          if (depth < MAX_DEPTH) stack.push({ dir: full, depth: depth + 1 });
          else count.partial = true;
          continue;
        }
        count.files += 1;
        try {
          count.bytes += (await fs.lstat(full)).size;
        } catch {
          /* 读不到大小不计体量，文件数照算 */
        }
      }
    }
    snapshot.counts.set(zone.name, count);
  }
  snapshot.current = null;
  snapshot.finishedAt = Date.now();
  snapshot.running = false;
}

/**
 * 起一次扫描。返回快照对象本身；连续调用不会起第二份。
 * 为什么后台跑：10_代码 这类大区深扫要 20 秒，阻塞请求会让界面像挂了。
 */
export function ensureStationScan(root, options = {}) {
  const key = keyOf(root);
  const existing = snapshots.get(key);
  if (existing) {
    if (existing.running) return existing;
    const fresh = Date.now() - (existing.finishedAt || 0) < CACHE_TTL_MS;
    if (fresh && !options.force) return existing;
  }
  const snapshot = {
    root: path.resolve(root),
    startedAt: Date.now(),
    finishedAt: null,
    running: true,
    current: null,
    visited: 0,
    zones: [],
    counts: new Map(),
    error: null,
  };
  snapshots.set(key, snapshot);
  void (async () => {
    try {
      const { zones, error } = await readShallow(snapshot.root);
      if (error) {
        snapshot.error = error;
        snapshot.running = false;
        snapshot.finishedAt = Date.now();
        return;
      }
      snapshot.zones = zones;
      await scanDeep(snapshot.root, snapshot);
    } catch (error) {
      snapshot.error = (error && error.code) || 'SCAN_FAILED';
      snapshot.running = false;
      snapshot.finishedAt = Date.now();
    }
  })();
  return snapshot;
}

function zonePayload(zone, count) {
  return {
    name: zone.name,
    kind: zone.kind,
    system: zone.system,
    size: zone.size,
    mtime: zone.mtime,
    entries: zone.entries,
    deep: count
      ? { files: count.files, dirs: count.dirs, bytes: count.bytes, links: count.links, partial: count.partial }
      : null,
  };
}

/** 工作空间总览：一级条目立即给，深扫数字有多少给多少。 */
export async function stationOverview(root, options = {}) {
  const snapshot = ensureStationScan(root, options);
  const zones = snapshot.zones.map((zone) => zonePayload(zone, snapshot.counts.get(zone.name)));
  let files = 0;
  let dirs = 0;
  let bytes = 0;
  let counted = 0;
  const pending = [];
  for (const zone of zones) {
    if (zone.deep) {
      files += zone.deep.files;
      dirs += zone.deep.dirs;
      bytes += zone.deep.bytes;
      counted += 1;
      continue;
    }
    if (zone.kind === 'dir') pending.push(zone.name);
  }
  return {
    root: snapshot.root,
    exists: !snapshot.error,
    zones,
    totals: {
      zones: zones.length,
      counted_zones: counted,
      files,
      dirs,
      bytes,
      top_files: zones.filter((zone) => zone.kind === 'file').length,
    },
    scan: {
      running: snapshot.running,
      started_at: new Date(snapshot.startedAt).toISOString(),
      finished_at: snapshot.finishedAt ? new Date(snapshot.finishedAt).toISOString() : null,
      current: snapshot.current,
      visited: snapshot.visited,
      pending,
      error: snapshot.error,
    },
  };
}

/** 分区条目：只列一层，点目录再往下要。 */
export async function listStationEntries(root, zoneName, rel, limit) {
  const zone = String(zoneName || '').trim();
  if (!zone) {
    const error = new Error('先选一个分区');
    error.code = 'ZONE_REQUIRED';
    error.status = 400;
    throw error;
  }
  const snapshot = ensureStationScan(root);
  const known = snapshot.zones.find((item) => item.name === zone);
  if (!known) {
    const error = new Error('工作空间里没有这个分区：' + zone);
    error.code = 'ZONE_NOT_FOUND';
    error.status = 404;
    throw error;
  }
  const base = path.join(path.resolve(root), zone);
  const target = rel ? path.join(base, String(rel)) : base;
  if (!isInside(base, target)) {
    const error = new Error('目标越出分区目录');
    error.code = 'FORBIDDEN';
    error.status = 403;
    throw error;
  }
  await assertInsideRealpath(path.resolve(root), target);
  const stat = await statOf(target);
  if (!stat || !stat.isDirectory()) {
    const error = new Error('这个位置不是目录：' + zone + '/' + rel);
    error.code = 'NOT_A_DIRECTORY';
    error.status = 400;
    throw error;
  }
  const max = Math.min(Number(limit) > 0 ? Number(limit) : 200, ENTRY_LIMIT_MAX);
  let listing;
  try {
    listing = await fs.readdir(target, { withFileTypes: true });
  } catch {
    const error = new Error('这个目录读不了');
    error.code = 'READ_FAILED';
    error.status = 403;
    throw error;
  }
  const rows = [];
  for (const entry of listing) {
    const full = path.join(target, entry.name);
    const item = await statOf(full);
    if (!item) continue;
    const link = item.isSymbolicLink();
    const dir = !link && item.isDirectory();
    const row = {
      name: entry.name,
      kind: link ? 'link' : dir ? 'dir' : 'file',
      size: dir ? null : item.size,
      mtime: item.mtime.toISOString(),
      entries: null,
    };
    if (dir) {
      try {
        row.entries = (await fs.readdir(full)).length;
      } catch {
        row.entries = null;
      }
    }
    rows.push(row);
  }
  rows.sort((a, b) => {
    if (a.kind === 'dir' && b.kind !== 'dir') return -1;
    if (a.kind !== 'dir' && b.kind === 'dir') return 1;
    return a.name.localeCompare(b.name);
  });
  return {
    root: path.resolve(root),
    zone,
    rel: rel ? String(rel) : '',
    path: [zone, rel].filter(Boolean).join('/'),
    total: rows.length,
    entries: rows.slice(0, max),
    truncated: rows.length > max,
  };
}
