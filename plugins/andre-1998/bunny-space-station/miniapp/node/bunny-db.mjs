// @ts-check
// Bunny 数据接入层：只读打开 Bunny 自己的两座 SQLite，外加 spaces 镜像目录。
// 硬边界：只读。任何写入都被 readOnly + query_only 双重挡住；连接出错就降级，绝不假装有数据。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** 数据源不可用（文件缺失 / 被锁 / 库结构对不上）。调用方据此降级，不抛给页面。 */
export class SourceError extends Error {
  constructor(source, message) {
    super(message);
    this.name = 'SourceError';
    this.source = source;
  }
}

export function resolveHome(explicit) {
  if (explicit) return path.resolve(explicit);
  const fromEnv = process.env.BUNNY_STATION_HOME;
  if (fromEnv) return path.resolve(fromEnv);
  return path.join(os.homedir(), '.minimax');
}

export function dataPaths(home) {
  const root = resolveHome(home);
  return {
    home: root,
    bunnyDb: path.join(root, 'bunny', 'data', 'bunny.sqlite'),
    runtimeDb: path.join(root, 'v2', 'sqlite', 'runtime-state.sqlite'),
    spacesDir: path.join(root, 'bunny', 'spaces'),
  };
}

const REOPEN_COOLDOWN_MS = 5000;

class ReadOnlyDb {
  constructor(name, file) {
    this.name = name;
    this.file = file;
    this.db = null;
    this.error = null;
    this.failedAt = 0;
    this.statements = new Map();
  }

  available() {
    return fs.existsSync(this.file);
  }

  open() {
    if (this.db) return this.db;
    if (this.failedAt && Date.now() - this.failedAt < REOPEN_COOLDOWN_MS) return null;
    if (!this.available()) {
      this.error = '数据文件不存在';
      this.failedAt = Date.now();
      return null;
    }
    try {
      const db = new DatabaseSync(this.file, { readOnly: true, timeout: 3000 });
      db.exec('PRAGMA query_only = ON');
      db.exec('PRAGMA busy_timeout = 3000');
      this.db = db;
      this.error = null;
      this.failedAt = 0;
      return db;
    } catch (error) {
      this.error = error && error.message ? String(error.message) : '打开失败';
      this.failedAt = Date.now();
      this.db = null;
      return null;
    }
  }

  prepare(sql) {
    const db = this.open();
    if (!db) throw new SourceError(this.name, this.error || '数据源不可用');
    let stmt = this.statements.get(sql);
    if (!stmt) {
      stmt = db.prepare(sql);
      this.statements.set(sql, stmt);
    }
    return stmt;
  }

  all(sql, ...params) {
    try {
      return this.prepare(sql).all(...params);
    } catch (error) {
      this.drop(error);
      throw new SourceError(this.name, error && error.message ? String(error.message) : '查询失败');
    }
  }

  get(sql, ...params) {
    try {
      return this.prepare(sql).get(...params);
    } catch (error) {
      this.drop(error);
      throw new SourceError(this.name, error && error.message ? String(error.message) : '查询失败');
    }
  }

  /** 查询失败后丢弃连接：下一次请求重新打开，避免拿一个坏连接一直错下去。 */
  drop(error) {
    if (error && error instanceof SourceError) return;
    this.close();
    this.failedAt = Date.now();
    this.error = error && error.message ? String(error.message) : '查询失败';
  }

  close() {
    if (this.db) {
      try { this.db.close(); } catch { /* 已关闭 */ }
    }
    this.db = null;
    this.statements.clear();
  }
}

/**
 * 一次面板进程只开两座库。任务数据在 bunny.sqlite，会话与消息在 runtime-state.sqlite，
 * 两座库分开连接，关联在 JS 里做（任务只有几百行，关联成本可忽略）。
 */
export class BunnyData {
  constructor(options = {}) {
    this.paths = dataPaths(options.home);
    this.bunny = new ReadOnlyDb('bunny', this.paths.bunnyDb);
    this.runtime = new ReadOnlyDb('runtime', this.paths.runtimeDb);
    this.cache = new Map();
  }

  status() {
    const describe = (db) => ({
      ok: db.available() && (db.db !== null || !db.error),
      exists: db.available(),
      error: db.error || null,
      file: path.basename(db.file),
    });
    return {
      bunny: describe(this.bunny),
      runtime: describe(this.runtime),
      mirror: { ok: fs.existsSync(this.paths.spacesDir), dir: 'bunny/spaces' },
    };
  }

  /** 探测一次真实可读性：设置页的「数据源」用它，不靠文件存在就报 ok。 */
  probe() {
    const out = { bunny: { ok: false, error: null }, runtime: { ok: false, error: null } };
    for (const key of ['bunny', 'runtime']) {
      const db = this[key];
      try {
        db.get('select 1 as ok');
        out[key] = { ok: true, error: null };
      } catch (error) {
        out[key] = { ok: false, error: error && error.message ? String(error.message) : '不可用' };
      }
    }
    return out;
  }

  cached(key, ttlMs, build) {
    const now = Date.now();
    const hit = this.cache.get(key);
    if (hit && now - hit.at < ttlMs) return hit.value;
    const value = build();
    this.cache.set(key, { at: now, value });
    return value;
  }

  close() {
    this.bunny.close();
    this.runtime.close();
    this.cache.clear();
  }
}

/** 把 sqlite 里的毫秒时间戳转成本地日期键 YYYY-MM-DD。 */
export function dayKeyOf(ms) {
  if (!ms) return null;
  const d = new Date(Number(ms));
  if (Number.isNaN(d.getTime())) return null;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function safeJson(text, fallback = null) {
  if (text === null || text === undefined || text === '') return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export function clip(text, max = 240) {
  if (typeof text !== 'string') return text === null || text === undefined ? '' : String(text);
  return text.length > max ? text.slice(0, max) + '…' : text;
}
