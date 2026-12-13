// @ts-check

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isInside } from './paths.mjs';

/**
 * Bunny 事项镜像（只读）。
 * 为什么只读：~/.minimax/bunny 是 Bunny 自己的账本与镜像，空间站只负责把它投影出来。
 * 这里一律 lstat、不跟随符号链接、不建目录不写文件 —— 镜像读取全程零写入。
 * 为什么不直读 bunny.sqlite：事项 / 任务 / 交付物在镜像里已经是完整契约（meta.json 声明 readOnly），
 * 直读数据库既脆又越界；镜像读不到就如实标状态，不猜。
 */

const SUPPORTED_SCHEMA = 1;
const CACHE_TTL_MS = 20 * 1000;
const META_CAP_BYTES = 256 * 1024;
const LINK_CAP_BYTES = 128 * 1024;
export const CONTEXT_CAP_BYTES = 256 * 1024;
const DEFAULT_LINK_LIMIT = 400;

const snapshots = new Map();
const pending = new Map();

function keyOf(root) {
  return path.resolve(root).toLowerCase();
}

function str(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** 只 lstat：符号链接一律当读不到，镜像读取不跟随任何链接。 */
async function lstatOf(target) {
  try {
    return await fs.lstat(target);
  } catch {
    return null;
  }
}

/** 读一个 JSON 文件；不存在 / 是链接 / 太大 / 解析失败都回 reason，不抛。 */
async function readJsonFile(file, cap) {
  const stat = await lstatOf(file);
  if (!stat) return { value: null, reason: 'MISSING', size: null };
  if (stat.isSymbolicLink()) return { value: null, reason: 'SYMLINK', size: stat.size };
  if (!stat.isFile()) return { value: null, reason: 'NOT_FILE', size: stat.size };
  if (stat.size > cap) return { value: null, reason: 'TOO_LARGE', size: stat.size };
  try {
    return { value: JSON.parse(await fs.readFile(file, 'utf8')), reason: null, size: stat.size };
  } catch {
    return { value: null, reason: 'BAD_JSON', size: stat.size };
  }
}

/** 简报路径只允许落在事项目录内；声明的路径越界就当没有简报。 */
function resolveContextPath(spaceDir, declared) {
  const raw = str(declared);
  if (!raw) return path.join(spaceDir, 'context.md');
  const target = path.resolve(spaceDir, raw);
  return isInside(spaceDir, target) ? target : null;
}

/** 取某个标题下的正文：遇到同级或更高级标题就收。 */
export function extractSection(text, keyword) {
  const lines = String(text || '').split(/\r?\n/);
  let start = -1;
  let level = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const match = /^(#{1,6})\s+(.*)$/.exec(lines[i]);
    if (!match) continue;
    if (start === -1) {
      if (match[2].includes(keyword)) {
        start = i + 1;
        level = match[1].length;
      }
      continue;
    }
    if (match[1].length <= level) {
      return lines.slice(start, i).join('\n').trim() || null;
    }
  }
  return start === -1 ? null : lines.slice(start).join('\n').trim() || null;
}

/** 读事项目录下的产物链接。只认 *.link.json，按时间倒序。 */
async function readArtifacts(spaceDir) {
  const dir = path.join(spaceDir, 'artifacts');
  const stat = await lstatOf(dir);
  if (!stat) return { rows: [], total: 0, reason: null };
  if (!stat.isDirectory()) {
    return { rows: [], total: 0, reason: '产物目录不是普通目录（可能是符号链接）' };
  }
  let names;
  try {
    names = await fs.readdir(dir);
  } catch {
    return { rows: [], total: 0, reason: '产物目录读不了' };
  }
  const rows = [];
  for (const name of names) {
    if (!name.endsWith('.link.json')) continue;
    const read = await readJsonFile(path.join(dir, name), LINK_CAP_BYTES);
    const value = read.value && typeof read.value === 'object' ? read.value : null;
    rows.push({
      name,
      state: value ? 'ok' : 'degraded',
      reason: value ? null : read.reason,
      title: value ? str(value.title) : null,
      path: value ? str(value.path) : null,
      run_location: value ? str(value.run_location) : null,
      session_id: value ? str(value.session_id) : null,
      created_at_ms: value ? num(value.created_at_ms) : null,
    });
  }
  rows.sort((a, b) => (b.created_at_ms || 0) - (a.created_at_ms || 0));
  return { rows, total: rows.length, reason: null };
}

function degrade(state) {
  return state === 'ok' ? 'degraded' : state;
}

/** 读一个事项目录。返回 null 表示这不是事项目录（没有 meta.json）。 */
async function readSpace(root, entryName) {
  const dir = path.join(root, entryName);
  const dirStat = await lstatOf(dir);
  if (!dirStat || !dirStat.isDirectory()) return null;
  const metaRead = await readJsonFile(path.join(dir, 'meta.json'), META_CAP_BYTES);
  if (metaRead.reason === 'MISSING') return null;
  const meta = metaRead.value && typeof metaRead.value === 'object' ? metaRead.value : null;
  if (!meta) {
    return {
      id: entryName,
      name: entryName,
      goal: null,
      status: null,
      linked_projects: [],
      context_path: null,
      context_bytes: null,
      context_mtime: null,
      synced_at_ms: null,
      artifacts: [],
      artifact_count: 0,
      last_activity_ms: null,
      state: 'degraded',
      reasons: ['meta.json ' + (metaRead.reason === 'BAD_JSON' ? '解析失败' : '读不出来（' + metaRead.reason + '）')],
    };
  }

  const reasons = [];
  let state = 'ok';
  if (meta.schemaVersion !== SUPPORTED_SCHEMA) {
    state = 'unknown_schema';
    reasons.push('meta.schemaVersion=' + String(meta.schemaVersion) + '，本面板只认 ' + SUPPORTED_SCHEMA);
  }
  if (meta.readOnly !== true) {
    state = degrade(state);
    reasons.push('镜像没有声明 readOnly');
  }

  const contextFile = resolveContextPath(dir, meta['context-path'] ?? meta.context_path);
  let contextBytes = null;
  let contextMtime = null;
  if (!contextFile) {
    state = degrade(state);
    reasons.push('简报路径越出事项目录');
  } else {
    const contextStat = await lstatOf(contextFile);
    if (!contextStat || !contextStat.isFile()) {
      state = degrade(state);
      reasons.push('简报文件读不到');
    } else {
      contextBytes = contextStat.size;
      contextMtime = contextStat.mtime.toISOString();
    }
  }

  const artifactRead = await readArtifacts(dir);
  if (artifactRead.reason) {
    state = degrade(state);
    reasons.push(artifactRead.reason);
  }

  let lastActivity = null;
  for (const row of artifactRead.rows) {
    if (row.created_at_ms && (lastActivity === null || row.created_at_ms > lastActivity)) {
      lastActivity = row.created_at_ms;
    }
  }
  const syncedAt = num(meta.synced_at_ms);
  if (lastActivity === null) lastActivity = syncedAt;
  if (lastActivity === null && contextMtime) lastActivity = Date.parse(contextMtime) || null;

  return {
    id: str(meta.space_id) || entryName,
    name: str(meta.space_name) || entryName,
    goal: str(meta.goal),
    status: str(meta.status),
    linked_projects: Array.isArray(meta.linked_projects) ? meta.linked_projects.map(String) : [],
    context_path: contextFile ? path.relative(root, contextFile).split(path.sep).join('/') : null,
    context_bytes: contextBytes,
    context_mtime: contextMtime,
    synced_at_ms: syncedAt,
    artifacts: artifactRead.rows,
    artifact_count: artifactRead.total,
    last_activity_ms: lastActivity,
    state,
    reasons,
  };
}

async function scan(root) {
  const snapshot = {
    root: path.resolve(root),
    scanned_at: null,
    loaded_ms: 0,
    spaces: [],
    warnings: [],
    unknown_schema: false,
    error: null,
  };
  let names;
  try {
    names = await fs.readdir(root);
  } catch (error) {
    snapshot.error = error && error.code === 'ENOENT' ? 'NOT_FOUND' : 'READ_FAILED';
    snapshot.scanned_at = new Date().toISOString();
    return snapshot;
  }
  let skipped = 0;
  for (const name of names.sort()) {
    const space = await readSpace(root, name);
    if (!space) {
      skipped += 1;
      continue;
    }
    snapshot.spaces.push(space);
    if (space.state === 'unknown_schema') snapshot.unknown_schema = true;
  }
  if (skipped > 0) {
    snapshot.warnings.push({ code: 'not_a_space_dir', count: skipped, detail: '有目录没有 meta.json，已跳过' });
  }
  snapshot.spaces.sort((a, b) => (b.last_activity_ms || 0) - (a.last_activity_ms || 0));
  snapshot.scanned_at = new Date().toISOString();
  return snapshot;
}

/** 取镜像快照。20 秒内复用；并发调用只扫一次。 */
export async function loadSpaceSnapshot(root, options = {}) {
  const key = keyOf(root);
  const existing = snapshots.get(key);
  if (existing && !options.force && Date.now() - existing.loaded_ms < CACHE_TTL_MS) return existing;
  if (!options.force && pending.has(key)) return pending.get(key);
  const task = scan(root).then((snapshot) => {
    snapshot.loaded_ms = Date.now();
    snapshots.set(key, snapshot);
    pending.delete(key);
    return snapshot;
  }, (error) => {
    pending.delete(key);
    throw error;
  });
  pending.set(key, task);
  return task;
}

/** 镜像根：偏好优先，缺省落在 ~/.minimax/bunny/spaces。 */
export function resolveSpacesRoot(prefs, home) {
  const configured = prefs && typeof prefs.bunny_spaces_root === 'string' ? prefs.bunny_spaces_root.trim() : '';
  if (configured) return path.resolve(configured);
  return path.join(home || os.homedir(), '.minimax', 'bunny', 'spaces');
}

export function indexPayload(snapshot) {
  return {
    root: snapshot.root,
    exists: !snapshot.error,
    count: snapshot.spaces.length,
    ok: snapshot.spaces.filter((s) => s.state === 'ok').length,
    degraded: snapshot.spaces.filter((s) => s.state === 'degraded').length,
    unknown_schema: snapshot.unknown_schema,
    scanned_at: snapshot.scanned_at,
    error: snapshot.error,
    warnings: snapshot.warnings,
  };
}

/** L0 用的轻量事项：不给全量产物，只给最近三条。 */
export function spaceSummary(space, artifactLimit = 3) {
  return {
    id: space.id,
    name: space.name,
    goal: space.goal,
    status: space.status,
    linked_projects: space.linked_projects,
    context_bytes: space.context_bytes,
    context_mtime: space.context_mtime,
    synced_at_ms: space.synced_at_ms,
    artifact_count: space.artifact_count,
    last_activity_ms: space.last_activity_ms,
    latest_artifacts: space.artifacts.slice(0, artifactLimit),
    state: space.state,
    reasons: space.reasons,
  };
}

export function spaceDetail(space) {
  return { ...spaceSummary(space), context_path: space.context_path, artifacts: space.artifacts };
}

export function findSpace(snapshot, spaceId) {
  return snapshot.spaces.find((space) => space.id === spaceId) || null;
}

/** 读事项简报。上限 256 KiB，超了截断并如实标 truncated。 */
export async function readSpaceContext(root, spaceId, cap) {
  const snapshot = await loadSpaceSnapshot(root);
  const space = findSpace(snapshot, spaceId);
  if (!space) {
    const error = new Error('镜像里没有这个事项：' + spaceId);
    error.code = 'SPACE_NOT_FOUND';
    error.status = 404;
    throw error;
  }
  if (!space.context_path) {
    const error = new Error('这个事项没有简报文件');
    error.code = 'CONTEXT_MISSING';
    error.status = 404;
    throw error;
  }
  const file = path.join(snapshot.root, space.context_path.split('/').join(path.sep));
  if (!isInside(snapshot.root, file)) {
    const error = new Error('简报路径越出镜像根');
    error.code = 'FORBIDDEN';
    error.status = 403;
    throw error;
  }
  const stat = await lstatOf(file);
  if (!stat || !stat.isFile()) {
    const error = new Error('简报文件读不到');
    error.code = 'CONTEXT_MISSING';
    error.status = 404;
    throw error;
  }
  const limit = Math.min(Number(cap) > 0 ? Number(cap) : CONTEXT_CAP_BYTES, CONTEXT_CAP_BYTES);
  const buffer = await fs.readFile(file);
  const truncated = buffer.length > limit;
  // 按字节截断可能切断一个多字节字符，尾部残字要去掉再呈现。
  const text = truncated
    ? buffer.subarray(0, limit).toString('utf8').replace(/\uFFFD+$/, '')
    : buffer.toString('utf8');
  return {
    space_id: space.id,
    bytes: stat.size,
    mtime: stat.mtime.toISOString(),
    truncated,
    latest: extractSection(text, '最新进展'),
    advice: extractSection(text, '推进建议'),
    text,
  };
}

export { DEFAULT_LINK_LIMIT };
