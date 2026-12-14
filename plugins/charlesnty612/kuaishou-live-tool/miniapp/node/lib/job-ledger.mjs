// 长驻任务台账：把「本进程在跑什么」与「磁盘上记着什么」对齐。
//
// 职责边界刻意收在这里，业务层（轮换 / 后续的采集、换车、备货）只调用
// pause / resume / stop / upsert，不直接碰文件；文件格式与崩溃判定只在 JobStore。
//
// 启动时做一次对账：记录里还是「运行中」但 owner 不是本实例，一律判为异常退出，
// 转成「已暂停 + process_exit」。这样重开界面看到的是真实状态，不会残留幽灵运行态。
import { COMPACT_THRESHOLD, recordKey } from './job-store.mjs';
import {
  JOB_STATUS, JOB_PAUSE_REASON, jobViewOf, recoverRunningRecord, jobKindMeta,
} from './jobs.mjs';

// 只有「界面真正看得出来」的字段变化才值得广播：状态、暂停原因、提示语、记录增删。
// 每拍的游标微调（syncCursor）不算，否则每拍都推一次会把 SSE 刷爆。
const SHOWN_FIELDS = ['status', 'pauseReason', 'message'];

const shownChanged = (prev, next) => {
  if (!prev || !next) return prev !== next;
  return SHOWN_FIELDS.some((k) => String(prev[k] ?? '') !== String(next[k] ?? ''));
};

export class JobLedger {
  constructor({
    store, now = () => Date.now(), runtimeId = 'runtime', onChange = null,
  } = {}) {
    if (!store) throw new Error('JobLedger 需要 store');
    this.onChange = typeof onChange === 'function' ? onChange : null;
    this.store = store;
    this.now = now;
    this.runtimeId = String(runtimeId || 'runtime');
    this.records = new Map();
    this.recovered = 0;
    this.tornLines = 0;
    this.lastError = null;
    this.loaded = false;
  }

  /**
   * 读盘 + 启动对账。
   * 返回 { recovered, torn, total, missing, error }：recovered>0 说明上次是异常退出。
   */
  async load() {
    const res = await this.store.load();
    this.tornLines = Number(res.torn) || 0;
    const latest = new Map();
    for (const rec of res.records) {
      if (!rec || !rec.kind) continue;
      latest.set(recordKey(rec.kind, rec.accountId), rec);
    }
    let recovered = 0;
    for (const [key, rec] of latest) {
      const out = recoverRunningRecord(rec, { runtimeId: this.runtimeId, now: this.now });
      if (out.changed) {
        recovered += 1;
        latest.set(key, out.record);
      }
    }
    this.records = latest;
    this.recovered = recovered;
    this.lastError = res.error || null;
    this.loaded = true;
    // 半截行或记录过多时压实一次：把垃圾行真正清掉，文件不会越滚越大。
    // P1-20：按物理行数判断（重复记录会把 latest.size 压得很小，文件却一直在涨）。
    if (recovered > 0 || this.tornLines > 0 || res.lines > COMPACT_THRESHOLD) {
      try { await this.store.compact([...latest.values()]); } catch (e) {
        this.lastError = this.lastError || (e?.message || String(e));
      }
    }
    return {
      recovered, torn: this.tornLines, total: latest.size, missing: Boolean(res.missing), error: res.error || null,
    };
  }

  /** 全部记录（按最近更新排前面，界面直接用）。 */
  list() {
    return [...this.records.values()].sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
  }

  /** 界面视图列表：与 snapshot 里其他区块同形，都是「服务端算好、界面照画」。 */
  views() {
    return this.list().map((rec) => jobViewOf(rec));
  }

  /** 删除账号：从内存与磁盘台账里移除该账号的所有任务记录。 */
  async removeAccount(accountId) {
    const id = String(accountId ?? '');
    let removed = 0;
    for (const [key, rec] of [...this.records.entries()]) {
      if (String(rec.accountId) === id) { this.records.delete(key); removed += 1; }
    }
    if (removed) {
      await this.store.compact([...this.records.values()]);
      if (this.onChange) { try { this.onChange(); } catch { /* 通知失败不影响台账 */ } }
    }
    return { removed };
  }

  get(kind, accountId) {
    return this.records.get(recordKey(kind, accountId)) || null;
  }

  view(kind, accountId) {
    const rec = this.get(kind, accountId);
    return rec ? jobViewOf(rec) : null;
  }

  async #save(record) {
    const key = recordKey(record.kind, record.accountId);
    const prev = this.records.get(key) || null;
    this.records.set(key, record);
    if (this.onChange && shownChanged(prev, record)) {
      try { this.onChange(); } catch { /* 通知失败不影响台账 */ }
    }
    try {
      return await this.store.put(record);
    } catch (e) {
      if (this.records.get(key) === record) {
        if (prev) this.records.set(key, prev);
        else this.records.delete(key);
        if (this.onChange && shownChanged(record, prev)) {
          try { this.onChange(); } catch { /* ignore */ }
        }
      }
      throw e;
    }
  }

  /**
   * 写入/更新一条任务记录。
   *
   * 状态为 running 时把 owner 记成本实例：这是「异常退出」唯一的判据，不靠时钟。
   * cursor 要求整体替换（业务每拍算一份完整游标），避免「半更新的游标」这种更隐蔽的坏状态。
   */
  async upsert({ kind, accountId, status, pauseReason, message, cursor, windowBound, startedAt } = {}) {
    const meta = jobKindMeta(kind);
    if (!meta) throw new Error('未登记的长驻任务种类：' + String(kind));
    const id = String(accountId ?? '');
    const prev = this.get(kind, id) || {};
    const at = this.now();
    const nextStatus = status || prev.status || JOB_STATUS.PAUSED;
    const record = {
      v: 1,
      kind: String(kind),
      accountId: id,
      status: nextStatus,
      windowBound: windowBound === undefined ? (prev.windowBound === undefined ? true : prev.windowBound) : Boolean(windowBound),
      pauseReason: pauseReason === undefined ? (prev.pauseReason || '') : String(pauseReason || ''),
      message: message === undefined ? (prev.message || '') : String(message || ''),
      cursor: cursor && typeof cursor === 'object' ? JSON.parse(JSON.stringify(cursor)) : (prev.cursor || {}),
      startedAt: startedAt === undefined ? (Number(prev.startedAt) || at) : Number(startedAt) || at,
      updatedAt: at,
      resumedAt: Number(prev.resumedAt) || 0,
      stoppedAt: Number(prev.stoppedAt) || 0,
      owner: nextStatus === JOB_STATUS.RUNNING ? this.runtimeId : '',
      beatAt: nextStatus === JOB_STATUS.RUNNING ? at : 0,
    };
    await this.#save(record);
    return record;
  }

  /** 暂停：记录现状 + 原因。已停止的任务不接受暂停（停止是终态）。 */
  async pause(kind, accountId, { reason = JOB_PAUSE_REASON.USER, message = '', cursor } = {}) {
    const prev = this.get(kind, accountId);
    if (prev && prev.status === JOB_STATUS.STOPPED) return prev;
    // N-3：已暂停的条目不被「进程退出」覆盖既有原因（用户/对账原因保持可读）。
    const keepReason = prev && prev.status === JOB_STATUS.PAUSED && reason === JOB_PAUSE_REASON.PROCESS_EXIT && prev.pauseReason;
    return this.upsert({
      kind,
      accountId,
      status: JOB_STATUS.PAUSED,
      pauseReason: keepReason ? prev.pauseReason : reason,
      message,
      cursor: cursor || prev?.cursor,
      windowBound: prev?.windowBound,
      startedAt: prev?.startedAt,
    });
  }

  /** 恢复：只有暂停中的记录能恢复（运行中重复调用是无害的幂等）。 */
  async resume(kind, accountId, { message = '', cursor } = {}) {
    const prev = this.get(kind, accountId);
    if (!prev) return null;
    if (prev.status === JOB_STATUS.STOPPED) return prev;
    const record = await this.upsert({
      kind,
      accountId,
      status: JOB_STATUS.RUNNING,
      pauseReason: '',
      message,
      cursor: cursor || prev.cursor,
      windowBound: prev.windowBound,
      startedAt: prev.startedAt,
    });
    const next = { ...record, resumedAt: this.now() };
    await this.#save(next);
    return next;
  }

  /** 停止：终态。保留游标供查看，但界面不再给「继续」。 */
  async stop(kind, accountId, { message = '', cursor } = {}) {
    const prev = this.get(kind, accountId) || {};
    const at = this.now();
    const record = {
      v: 1,
      kind: String(kind),
      accountId: String(accountId ?? ''),
      status: JOB_STATUS.STOPPED,
      windowBound: prev.windowBound === undefined ? true : Boolean(prev.windowBound),
      pauseReason: '',
      message: String(message || ''),
      cursor: cursor && typeof cursor === 'object' ? JSON.parse(JSON.stringify(cursor)) : (prev.cursor || {}),
      startedAt: Number(prev.startedAt) || at,
      updatedAt: at,
      resumedAt: Number(prev.resumedAt) || 0,
      stoppedAt: at,
      owner: '',
      beatAt: 0,
    };
    await this.#save(record);
    return record;
  }

  /** 只更新游标（每拍调用）：不动状态，避免把「还在跑」误写成别的状态。 */
  async syncCursor(kind, accountId, cursor, { message } = {}) {
    const prev = this.get(kind, accountId);
    if (!prev) return null;
    return this.upsert({
      kind,
      accountId,
      status: prev.status,
      pauseReason: prev.pauseReason,
      message: message === undefined ? prev.message : message,
      cursor,
      windowBound: prev.windowBound,
      startedAt: prev.startedAt,
    });
  }
}
