// 长驻任务基座：七个能力（轮换/采集/补上架/换车/备货/弹幕/场控）的
// 占位、释放、定时器、游标解析与台账同步，从这里统一走一遍。
//
// 只守两条不变量：
//   1. 同一账号同一时刻只有一个长驻任务 —— claim 一律经 locks.acquire，
//      锁冲突就是失败，不在这里做「排队」或「抢占」这类新语义。
//   2. 暂停原因与游标一起落盘 —— sync/pause 都经 JobLedger 的 upsert/pause，
//      游标整体替换；解析不出游标时 sync 不写台账，绝不落半条。
//
// 业务差异用钩子留在能力层，基座不替它们做判断：
//   resolveEntry[kind](id)        取内存运行态（没有就返回 null）
//   resolveCursor[kind](entry,id) 从运行态算可落盘游标
//   schedule 的 opts.isAllowed / requireRunning / trackScheduledAt 保留各家的排拍前置与字段差异
import { isOk } from './result.mjs';

export function createJobsRuntime({
  clock,
  events,
  locks,
  getState,
  jobs,
  persist = () => {},
  snapshotTasks = () => [],
  maskAccount = String,
  maxTasks = 60,
  resolveEntry = {},
  resolveCursor = {},
} = {}) {
  let seq = 0;

  function cursorFor(kind, id) {
    const entry = resolveEntry[kind] ? resolveEntry[kind](id) : null;
    return entry && resolveCursor[kind] ? resolveCursor[kind](entry, id) : undefined;
  }

  // 占位：taskId 前缀由调用方给定（轮换 'r'、跟播 'f'），保留原编号形态。
  function claim(accountId, label, prefix = 'r') {
    const id = String(accountId);
    const taskId = String(prefix) + (++seq) + '-' + clock.now();
    const got = locks.acquire(id, { label, taskId });
    if (!isOk(got)) return { taskId: null, record: null, error: got.error };
    const record = {
      id: taskId, accountId: id, account: maskAccount(id), label: String(label),
      status: 'running', startedAt: clock.now(), endedAt: 0, error: '',
    };
    const state = getState();
    state.tasks.push(record);
    if (state.tasks.length > maxTasks) state.tasks = state.tasks.slice(-maxTasks);
    persist();
    events.emit('tasks', snapshotTasks());
    return { taskId, record, error: null };
  }

  // 收尾：释放锁 + 落定任务记录；重复调用安全。
  function release(claimRef, { accountId, status = 'done', error = '' } = {}) {
    if (!claimRef || !claimRef.taskId) return false;
    const released = locks.release(String(accountId ?? claimRef.record?.accountId ?? ''), claimRef.taskId);
    if (claimRef.record) {
      claimRef.record.status = status;
      claimRef.record.error = String(error || '').slice(0, 200);
      claimRef.record.endedAt = clock.now();
      persist();
      events.emit('tasks', snapshotTasks());
    }
    return released;
  }

  // 摘定时器：先清句柄再抹标记，避免「看起来停了、其实还有一拍」。
  function clear(entry) {
    if (!entry || !entry.hasTimer) return false;
    try { clock.clearTimer(entry.timer); } catch { /* 句柄已失效 */ }
    entry.timer = null;
    entry.hasTimer = false;
    entry.scheduledAt = 0;
    return true;
  }

  // 排下一拍。opts 保留各家差异，不为了统一而抹平：
  //   requireRunning    跟播：entry.running 为 false 时不排（轮换/采集没有这道门）
  //   isAllowed         轮换：业务状态非 RUNNING 时在摘掉旧定时器后不排
  //   trackScheduledAt  跟播不写 scheduledAt，其余写
  //   returnTick        跟播的回调把 tick 的 promise 返回给定时器宿主（测试逐拍 await 依赖它）；
  //                     其余能力是 fire-and-forget，回调不返回 promise。
  function schedule(entry, waitMs, tick, opts = {}) {
    if (!entry) return false;
    if (opts.requireRunning && !entry.running) return false;
    clear(entry);
    if (opts.isAllowed && !opts.isAllowed()) return false;
    const delay = Math.max(0, Number(waitMs) || 0);
    const handle = clock.setTimer(() => {
      entry.timer = null;
      entry.hasTimer = false;
      const pending = tick().catch(() => {});
      return opts.returnTick ? pending : undefined;
    }, delay);
    try { handle?.unref?.(); } catch { /* 无 unref 的实现照常工作 */ }
    entry.timer = handle ?? null;
    entry.hasTimer = true;
    if (opts.trackScheduledAt !== false) entry.scheduledAt = clock.now() + delay;
    return true;
  }

  // 游标读取：把「怎么从运行态算游标」留给各能力注册的钩子。
  function cursor(kind, accountId) {
    return cursorFor(kind, String(accountId ?? ''));
  }

  // 每拍游标：只更新游标不动状态，跟播/场控沿用既有口径。
  function syncCursor(kind, accountId, cursorValue, opts = {}) {
    return jobs.syncCursor(kind, String(accountId ?? ''), cursorValue, opts);
  }

  // 台账同步：游标整体替换；没有游标就不写（半截游标比不写更危险）。
  async function sync(kind, accountId, patch = {}) {
    const id = String(accountId ?? '');
    const cursor = patch.cursor || cursorFor(kind, id);
    if (!cursor) return null;
    return jobs.upsert({
      kind, accountId: id, status: patch.status,
      pauseReason: patch.pauseReason, message: patch.message, cursor,
      windowBound: patch.windowBound === undefined ? undefined : patch.windowBound,
    });
  }

  // 暂停：理由与游标一起写，由 JobLedger.pause 保证（已停止的任务不接受暂停）。
  // 调用方显式给出 cursor 即对账/退出时的现场游标；未给则沿用台账里的游标。
  async function pause(kind, accountId, patch = {}) {
    const id = String(accountId ?? '');
    return jobs.pause(kind, id, patch);
  }

  return { claim, release, clear, schedule, cursor, syncCursor, sync, pause, get seq() { return seq; } };
}
