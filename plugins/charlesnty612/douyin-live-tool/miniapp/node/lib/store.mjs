// 轻量持久化：dataDir 原子写（唯一临时文件 + fsync + rename），写入串行化；损坏文件先备份再重建
import fs from 'node:fs/promises';
import path from 'node:path';

// 首次运行或损坏重建时的空状态（调用方仍要按形状校验，不直接信任磁盘内容）
export const defaultState = () => ({ accounts: [], configs: {}, listenerState: {} });

const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

export class Store {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.file = path.join(dataDir, 'state.json');
    this.seq = 0;
    // 实例级串行写队列：同一实例的每次 write 按调用顺序落盘，
    // 不会出现两条写同时用同一个临时文件、rename 互相踩掉（并发下 ENOENT / 半截 JSON）。
    this.queue = Promise.resolve();
  }

  /**
   * 读状态。
   * - 文件不存在（ENOENT）：首次运行，返回默认空状态；
   * - 其他任何情况（权限、截断 JSON、顶层不是对象）：把原文件改名为
   *   state.json.corrupt-<ts> 备份，再返回默认状态并带上 corrupt/reason，
   *   由 domain.init() 记入 lastErrorHistory 供界面提示——绝不静默覆盖用户原数据。
   */
  async load() {
    let raw;
    try {
      raw = await fs.readFile(this.file, 'utf8');
    } catch (e) {
      if (e && e.code === 'ENOENT') return { state: defaultState(), corrupt: false, reason: null, backup: null };
      return this.#quarantine('读取状态文件失败：' + (e?.message || String(e)));
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      return this.#quarantine('状态文件不是合法 JSON：' + (e?.message || String(e)));
    }
    if (!isPlainObject(parsed)) {
      return this.#quarantine('状态文件顶层不是对象（可能是 null / 数组 / 原始值）');
    }
    return { state: parsed, corrupt: false, reason: null, backup: null };
  }

  async #quarantine(reason) {
    const backup = `${this.file}.corrupt-${Date.now()}`;
    try {
      await fs.rename(this.file, backup);
      return { state: defaultState(), corrupt: true, reason, backup };
    } catch (e) {
      // 备份也失败（例如权限不足）：如实上报，交由上层提示，不假装已经备份
      return {
        state: defaultState(),
        corrupt: true,
        reason: reason + '；备份原文件也失败：' + (e?.message || String(e)),
        backup: null,
      };
    }
  }

  // 串行写入：返回的 Promise 表示「本次写已落盘」，异常只影响本次调用，不打断后续队列。
  // 入口同步序列化：绝不能延迟到队列执行时才 stringify(state)——调用方随后修改同一个
  // state 引用会让「这次写」落盘成修改后的内容（P2-13）。
  write(state) {
    const body = JSON.stringify(state, null, 2);
    const run = () => this.#writeOnce(body);
    const next = this.queue.then(run, run);
    this.queue = next.then(() => {}, () => {});
    return next;
  }

  async #writeOnce(body) {
    await fs.mkdir(this.dataDir, { recursive: true });
    // 临时文件名加随机后缀：同进程多实例共享 dataDir 时 pid 相同、seq 各自从 0 起，
    // 仅靠 pid+seq 仍会碰撞（P2-13）。
    const tmp = `${this.file}.${process.pid}.${++this.seq}.${Math.random().toString(36).slice(2)}.tmp`;
    let handle = null;
    try {
      handle = await fs.open(tmp, 'w');
      await handle.writeFile(body, 'utf8');
      // rename 前先落盘：避免断电/崩溃后留下一个「长度对但内容空」的主文件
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
