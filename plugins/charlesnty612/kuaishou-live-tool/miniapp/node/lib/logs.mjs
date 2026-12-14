// 本地运行日志（分账号 + 可裁剪 + 已脱敏）。
//
// 设计要点（每一条都对应一个会真实发生的失败）：
//   1) 分账号文件：一个账号一次长跑几千条，混在一个文件里就没法单独导出，
//      裁剪时也会互相挤掉对方的现场。文件名用「可读前缀 + 稳定 hash」，
//      避免非 ASCII 账号名落到同一文件。
//   2) 先追加再裁剪：裁剪绝不能先清表——先落盘保证崩溃时现场还在，
//      超过水位（retention + slack）后再整文件重写成最近 retention 条。
//   3) 裁剪必须留水位：写 meta.prunedBefore（被丢弃的最后一条的时间戳），
//      导出时据此标注「已裁剪」，否则用户拿到的是"看起来完整"的文件。
//   4) 写入即脱敏：所有 message / fields 都过 redactForLog / redactDeep，
//      这样调用方随手打日志也不会把账号名与 cookie 值带进可导出文件。
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { redactForLog, redactDeep, maskAccountLabel } from './privacy.mjs';

export const DEFAULT_RETENTION_ROWS = 20000;
export const DEFAULT_TRIM_SLACK = 200;

const LEVELS = new Set(['debug', 'info', 'warn', 'error']);

const pad2 = (n) => String(n).padStart(2, '0');
/** 导出头与文件名都用它；本地时区与桌面版一致，不用 UTC 误导用户。 */
const formatStamp = (ts) => {
  const d = new Date(Number(ts) || 0);
  return String(d.getFullYear()) + pad2(d.getMonth() + 1) + pad2(d.getDate())
    + '_' + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());
};
const formatTime = (ts) => {
  if (!(Number(ts) > 0)) return '1970-01-01 08:00:00';
  const d = new Date(Number(ts));
  return String(d.getFullYear()) + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
    + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
};

/** 账号 -> 稳定文件名：ASCII 可读前缀（最多 24 字符）+ sha256 前 12 位。 */
export function logFileKey(accountId) {
  const raw = String(accountId ?? '');
  const ascii = raw.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || 'acct';
  const digest = createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 12);
  return ascii + '__' + digest;
}

const toLine = (row) => JSON.stringify(row);
const parseLine = (line) => {
  try { return JSON.parse(line); } catch { return null; }
};

export class LogStore {
  constructor({ dir, retentionRows = DEFAULT_RETENTION_ROWS, trimSlack = DEFAULT_TRIM_SLACK, now = () => Date.now() } = {}) {
    if (!dir) throw new Error('LogStore 需要 dir');
    this.dir = path.resolve(dir);
    this.retentionRows = Math.max(1, Number(retentionRows) || DEFAULT_RETENTION_ROWS);
    this.trimSlack = Math.max(0, Number(trimSlack));
    this.now = now;
    this.queues = new Map(); // accountId -> 串行队列
    this.counts = new Map(); // accountId -> 已知行数
    this.meta = { accounts: {} };
    this.metaReady = null;
    this.metaChain = Promise.resolve(); // meta 的读-改-写串行链（跨账号共享，不只按账号）
    this.metaSeq = 0;                   // 唯一临时文件名序号
  }

  fileFor(accountId) {
    return path.join(this.dir, logFileKey(accountId) + '.jsonl');
  }

  metaFile() { return path.join(this.dir, 'meta.json'); }

  async #ensureMeta() {
    if (!this.metaReady) {
      this.metaReady = (async () => {
        try {
          const raw = await fs.readFile(this.metaFile(), 'utf8');
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object' && parsed.accounts && typeof parsed.accounts === 'object') {
            this.meta = parsed;
          }
        } catch { /* 首次运行或损坏：用空 meta，不影响日志写入 */ }
      })();
    }
    await this.metaReady;
  }

  /** meta 的「读 → 改 → 写」整体串行：只在写上加锁仍会丢更新（各自读到同一份旧 meta）。 */
  #withMeta(fn) {
    const run = async () => { await this.#ensureMeta(); return fn(); };
    const next = this.metaChain.then(run, run);
    this.metaChain = next.then(() => {}, () => {});
    return next;
  }

  /** 临时文件名带 pid + 序号：固定名 meta.json.tmp 会让两个账号的裁剪互相覆盖。 */
  async #writeMeta() {
    await fs.mkdir(this.dir, { recursive: true });
    const tmp = this.metaFile() + '.' + process.pid + '.' + (this.metaSeq += 1) + '.tmp';
    try {
      await fs.writeFile(tmp, JSON.stringify(this.meta, null, 2), 'utf8');
      await fs.rename(tmp, this.metaFile());
    } catch (e) {
      try { await fs.rm(tmp, { force: true }); } catch { /* 残留清理失败不能掩盖原始错误 */ }
      throw e;
    }
  }

  #enqueue(accountId, fn) {
    const key = String(accountId);
    const prev = this.queues.get(key) || Promise.resolve();
    const next = prev.then(fn, fn);
    this.queues.set(key, next.then(() => {}, () => {}));
    return next;
  }

  async #countRows(accountId) {
    if (this.counts.has(accountId)) return this.counts.get(accountId);
    let n = 0;
    try {
      const raw = await fs.readFile(this.fileFor(accountId), 'utf8');
      for (const line of raw.split('\n')) if (line.trim()) n++;
    } catch (e) {
      if (!e || e.code !== 'ENOENT') throw e;
    }
    this.counts.set(accountId, n);
    return n;
  }

  /**
   * 追加一行日志。返回写入后的可见行数信息。
   * level 不认识时按 info 记（不因为一个拼错的级别把日志吞掉）。
   */
  append(accountId, entry = {}) {
    const id = String(accountId ?? '');
    if (!id) return Promise.reject(new Error('append 需要 accountId'));
    const level = LEVELS.has(String(entry.level)) ? String(entry.level) : 'info';
    const row = {
      ts: Number(entry.ts) || this.now(),
      level,
      kind: String(entry.kind || 'event').slice(0, 64),
      account: maskAccountLabel(id),
      msg: redactForLog(String(entry.message ?? '')),
    };
    if (entry.fields && typeof entry.fields === 'object') row.fields = redactDeep(entry.fields);
    return this.#enqueue(id, async () => {
      await fs.mkdir(this.dir, { recursive: true });
      // 先按「写入前」的行数算：冷启动 counts 为空时 #countRows 读到的是已含新行的文件，
      // 会多算一行，让裁剪提前一条触发（用户看到的是"刚写就丢"）。
      const count = (await this.#countRows(id)) + 1;
      await fs.appendFile(this.fileFor(id), toLine(row) + '\n', 'utf8');
      this.counts.set(id, count);
      if (count > this.retentionRows + this.trimSlack) {
        return this.#trimLocked(id);
      }
      return { count, trimmed: false };
    });
  }

  async #trimLocked(id) {
    const file = this.fileFor(id);
    let raw;
    try {
      raw = await fs.readFile(file, 'utf8');
    } catch (e) {
      if (e && e.code === 'ENOENT') return { count: 0, trimmed: false };
      throw e;
    }
    const lines = raw.split('\n').filter((l) => l.trim());
    const keep = lines.slice(Math.max(0, lines.length - this.retentionRows));
    const dropped = lines.length - keep.length;
    if (dropped <= 0) return { count: lines.length, trimmed: false };
    const lastDropped = parseLine(lines[dropped - 1]);
    const tmp = file + '.tmp';
    await fs.writeFile(tmp, keep.join('\n') + '\n', 'utf8');
    await fs.rename(tmp, file);
    this.counts.set(id, keep.length);
    await this.#withMeta(async () => {
      const prev = this.meta.accounts[id] || {};
      this.meta.accounts[id] = {
        prunedBefore: Number(lastDropped?.ts) || Number(prev.prunedBefore) || 0,
        droppedTotal: (Number(prev.droppedTotal) || 0) + dropped,
        updatedAt: this.now(),
      };
      await this.#writeMeta();
    });
    return { count: keep.length, trimmed: true, dropped };
  }

  /** 读最近 limit 条（新的在后）。文件不存在返回空数组，不抛。 */
  async recent(accountId, limit = 200) {
    const id = String(accountId ?? '');
    const n = Math.max(1, Math.min(2000, Number(limit) || 200));
    let raw;
    try {
      raw = await fs.readFile(this.fileFor(id), 'utf8');
    } catch (e) {
      if (e && e.code === 'ENOENT') return [];
      throw e;
    }
    const lines = raw.split('\n').filter((l) => l.trim());
    return lines.slice(Math.max(0, lines.length - n)).map(parseLine).filter(Boolean);
  }

  async stats(accountId) {
    await this.#ensureMeta();
    const id = String(accountId ?? '');
    let count = 0;
    try {
      const raw = await fs.readFile(this.fileFor(id), 'utf8');
      count = raw.split('\n').filter((l) => l.trim()).length;
    } catch (e) {
      if (!e || e.code !== 'ENOENT') throw e;
    }
    const meta = this.meta.accounts[id] || {};
    return {
      account: maskAccountLabel(id),
      rows: count,
      retentionRows: this.retentionRows,
      prunedBefore: Number(meta.prunedBefore) || 0,
      droppedTotal: Number(meta.droppedTotal) || 0,
    };
  }

  /** 读该账号全部日志（导出用，不受 recent 的 2000 条上限约束）。 */
  async all(accountId) {
    const id = String(accountId ?? '');
    let raw;
    try {
      raw = await fs.readFile(this.fileFor(id), 'utf8');
    } catch (e) {
      if (e && e.code === 'ENOENT') return [];
      throw e;
    }
    return raw.split('\n').filter((l) => l.trim()).map(parseLine).filter(Boolean);
  }

  /** 删除账号：只删该账号的日志文件与 meta 条目，其它账号日志原样保留。 */
  removeAccount(accountId) {
    const id = String(accountId ?? '');
    return this.#enqueue(id, async () => {
      let removed = 0;
      try { await fs.rm(this.fileFor(id), { force: true }); removed = 1; } catch { /* 已不存在视为成功 */ }
      await this.#withMeta(async () => {
        if (!Object.prototype.hasOwnProperty.call(this.meta.accounts, id)) return;
        delete this.meta.accounts[id];
        await this.#writeMeta();
      });
      this.counts.delete(id);
      return { removed };
    });
  }

  /**
   * I2 导出：生成带 BOM 的可查看文本 + 哈希前缀文件名。
   * 头部照桌面版口径标注账号（脱敏）/时间范围/条数/是否被裁剪；正文行在
   * 写入时已脱敏，这里对整份文本再过一次 redactForLog，防止任何调用方
   * 绕过日志层写进来的明文值进入导出文件。
   */
  async exportText(accountId, { now = this.now } = {}) {
    const id = String(accountId ?? '');
    // 导出时间与文件名共用一个注入时钟：原来头部写死 Date.now()，注入了假时钟也测不到。
    const at = Number(now()) || Date.now();
    await this.trim(id);
    const rows = await this.all(id);
    const info = await this.stats(id);
    const lines = [
      '账号: ' + maskAccountLabel(id),
      '导出时间: ' + formatTime(at),
      '日志时间范围: ' + formatTime(rows[0]?.ts) + ' ~ ' + formatTime(rows[rows.length - 1]?.ts),
      '日志条数: ' + rows.length,
      info.prunedBefore
        ? '是否被裁剪: 是 (裁剪边界 ' + formatTime(info.prunedBefore) + '，该时刻及更早的日志已被丢弃)'
        : '是否被裁剪: 否',
      '----------------------------------------',
    ];
    for (const row of rows) {
      const fields = row.fields && typeof row.fields === 'object' ? ' ' + JSON.stringify(row.fields) : '';
      lines.push('[' + formatTime(row.ts) + '] [' + maskAccountLabel(row.account ?? id) + '] ['
        + String(row.kind || 'event') + '] ' + String(row.msg || '') + fields);
    }
    return {
      filename: '运行日志_' + createHash('sha256').update(id, 'utf8').digest('hex').slice(0, 8)
        + '_' + formatStamp(at) + '.txt',
      text: redactForLog('\uFEFF' + lines.join('\n') + '\n'),
      rows: rows.length,
      stats: info,
    };
  }

  /** 强制裁剪（导出前调用，保证文件不会因为 slack 里的尾巴而超水位）。 */
  trim(accountId) {
    const id = String(accountId ?? '');
    return this.#enqueue(id, () => this.#trimLocked(id));
  }
}
