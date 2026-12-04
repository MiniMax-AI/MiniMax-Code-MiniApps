// 长驻任务游标的持久化：追加日志 + 每行校验和 + 半截行丢弃 + 压实。
//
// 为什么不是「每次整份覆盖写」：游标会随每一拍变化，整份覆盖写在小文件上看似安全，
// 但一旦进程在写入中途被杀，读回来的是**半截 JSON**；如果解析失败就按默认值重建，
// 用户看到的是「进度回到了起点」，而真实情况是「上一份完整记录还在磁盘上只是被覆盖」。
//
// 这里的做法：
//   - 每次只**追加**一整行（一行 = 一条完整记录），写入后 fsync；
//   - 每行带 FNV-1a 校验和与换行符，缺换行、校验不符、JSON 不完整都算「半截」，
//     读的时候直接丢弃并计数，绝不把半截内容当完整记录；
//   - 丢弃半截行之后自动压实（写临时文件 + fsync + rename），让文件不会无限长；
//   - 压实是原子替换：要么是旧的完整文件，要么是新的完整文件。
import fs from 'node:fs/promises';
import path from 'node:path';

const LINE_VERSION = 1;
/** 文件行数超过它就在加载后压实一次，避免日志无限增长。 */
export const COMPACT_THRESHOLD = 120;

/** FNV-1a 32 位：足够挡住截断/串行，不用于任何安全目的。 */
export function checksum(text) {
  let h = 0x811c9dc5;
  const s = String(text);
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

const hex8 = (n) => n.toString(16).padStart(8, '0');
const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** 一条记录 -> 一行文本（含校验和与结尾换行，缺一不可）。 */
export function encodeLine(record) {
  const body = JSON.stringify({ v: LINE_VERSION, record });
  return hex8(checksum(body)) + ' ' + body + '\n';
}

/** 一行文本 -> 记录；不完整/被截断/校验不符返回 null（绝不半解析成功）。 */
export function decodeLine(line) {
  if (typeof line !== 'string' || !line) return null;
  const space = line.indexOf(' ');
  if (space !== 8) return null;
  const sum = line.slice(0, 8);
  const body = line.slice(9);
  if (!/^[0-9a-f]{8}$/.test(sum)) return null;
  if (checksum(body) !== parseInt(sum, 16)) return null;
  let parsed;
  try { parsed = JSON.parse(body); } catch { return null; }
  if (!isPlainObject(parsed) || parsed.v !== LINE_VERSION) return null;
  if (!isPlainObject(parsed.record)) return null;
  return parsed.record;
}

export const recordKey = (kind, accountId) => String(kind) + ':' + String(accountId ?? '');

export class JobStore {
  constructor({ file, now = () => Date.now() } = {}) {
    if (!file) throw new Error('JobStore 需要 file');
    this.file = path.resolve(file);
    this.now = now;
    this.seq = 0;
    this.queue = Promise.resolve();
  }

  /**
   * 读取全部记录。
   *
   * 返回 { records, lines, torn, unsupported, missing, error }：
   *   torn         半截/校验不符被丢弃的行数（>0 说明上次写入没写完）
   *   missing      文件不存在（首次启动，不是错误）
   *   error        读取本身失败（权限/IO），上层应如实提示而不是当成空库
   */
  async load() {
    let raw;
    try {
      raw = await fs.readFile(this.file, 'utf8');
    } catch (e) {
      if (e && e.code === 'ENOENT') {
        return { records: [], lines: 0, torn: 0, unsupported: 0, missing: true, error: null };
      }
      return { records: [], lines: 0, torn: 0, unsupported: 0, missing: false, error: e?.message || String(e) };
    }
    const records = [];
    let torn = 0;
    let unsupported = 0;
    let lines = 0;
    // 只有「以换行结尾」的部分才是确定写完的；结尾残留的字符是半截行。
    const endsWithNewline = raw.endsWith('\n');
    const parts = raw.split('\n');
    if (!endsWithNewline) {
      const tail = parts.pop();
      if (tail) torn += 1; // 半截行：宁可丢一条，也不能把它当完整记录
    } else {
      parts.pop(); // 结尾换行产生的空串
    }
    for (const line of parts) {
      if (!line) continue;
      lines += 1;
      const rec = decodeLine(line);
      if (!rec) { torn += 1; continue; }
      if (!rec.kind || rec.accountId === undefined) { unsupported += 1; continue; }
      records.push(rec);
    }
    return { records, lines, torn, unsupported, missing: false, error: null };
  }

  /** 追加一条记录（串行，进程内不会交错）。返回本次写入的字节数。 */
  put(record) {
    const run = () => this.#appendOnce(record);
    const next = this.queue.then(run, run);
    this.queue = next.then(() => {}, () => {});
    return next;
  }

  async #appendOnce(record) {
    const line = encodeLine({ ...record, seq: ++this.seq, at: this.now() });
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const handle = await fs.open(this.file, 'a');
    try {
      await handle.writeFile(line, 'utf8');
      await handle.sync();
    } finally {
      try { await handle.close(); } catch { /* 已关闭时无补救手段 */ }
    }
    return Buffer.byteLength(line);
  }

  /**
   * 压实：把「每个 key 的最新一条」写成新文件再原子替换。
   *
   * 先把所有写入排空（queue），否则压实会与正在进行的追加竞争，丢掉刚写的那一条。
   */
  async compact(records) {
    const run = () => this.#compactOnce(records);
    const next = this.queue.then(run, run);
    this.queue = next.then(() => {}, () => {});
    return next;
  }

  async #compactOnce(records) {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.' + process.pid + '.compact.tmp';
    const body = (Array.isArray(records) ? records : []).map((r) => encodeLine(r)).join('');
    let handle = null;
    try {
      handle = await fs.open(tmp, 'w');
      await handle.writeFile(body, 'utf8');
      await handle.sync();
      await handle.close();
      handle = null;
      await fs.rename(tmp, this.file);
    } catch (e) {
      try { if (handle) await handle.close(); } catch {}
      try { await fs.rm(tmp, { force: true }); } catch {}
      throw e;
    }
    return { bytes: Buffer.byteLength(body), records: (Array.isArray(records) ? records : []).length };
  }
}
