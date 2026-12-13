// 轻量持久化：原子写（唯一临时文件 + fsync + rename）+ 实例级串行队列。
//
// 为什么不用「直接覆盖写」：进程在写一半时被宿主关掉，会留下截断的 JSON，
// 下次启动读不出来，用户的账号列表就"凭空消失"。原子写保证要么是旧内容、
// 要么是新内容。
//
// 读失败时也不静默重建：把原文件改名成 <file>.corrupt-<ts> 备份后再返回默认值，
// 让用户有机会人工恢复，同时把原因交给上层提示。
import fs from 'node:fs/promises';
import path from 'node:path';

const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

export class JsonStore {
  constructor({ file, defaults }) {
    if (!file) throw new Error('JsonStore 需要 file');
    this.file = path.resolve(file);
    this.defaults = typeof defaults === 'function' ? defaults : () => (defaults ?? {});
    this.seq = 0;
    this.queue = Promise.resolve();
  }

  async load() {
    let raw;
    try {
      raw = await fs.readFile(this.file, 'utf8');
    } catch (e) {
      if (e && e.code === 'ENOENT') return { value: this.defaults(), corrupt: false, reason: null, backup: null };
      return this.#quarantine('读取失败：' + (e?.message || String(e)));
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      return this.#quarantine('不是合法 JSON：' + (e?.message || String(e)));
    }
    if (!isPlainObject(parsed)) return this.#quarantine('顶层不是对象');
    return { value: parsed, corrupt: false, reason: null, backup: null };
  }

  async #quarantine(reason) {
    const backup = this.file + '.corrupt-' + Date.now();
    try {
      await fs.rename(this.file, backup);
      return { value: this.defaults(), corrupt: true, reason, backup };
    } catch (e) {
      return {
        value: this.defaults(),
        corrupt: true,
        reason: reason + '；备份原文件也失败：' + (e?.message || String(e)),
        backup: null,
      };
    }
  }

  save(value) {
    const run = () => this.#writeOnce(value);
    const next = this.queue.then(run, run);
    this.queue = next.then(() => {}, () => {});
    return next;
  }

  async #writeOnce(value) {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.' + process.pid + '.' + (++this.seq) + '.tmp';
    const body = JSON.stringify(value, null, 2);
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
  }
}
