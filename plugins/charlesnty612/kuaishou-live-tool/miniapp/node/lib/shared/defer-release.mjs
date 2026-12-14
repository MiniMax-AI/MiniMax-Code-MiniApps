// 长驻任务在途暂停/停止时的锁收口：pause/stop 立即返回、绝不 await 在途 tick；
// 锁延后到 tick 的 finally 释放，避免在途写与后续任务并发（E-race）。
// 纯函数、不持有状态、不 import 服务；jobsRuntime 等依赖由调用方注入。

/**
 * pause/stop 时是否需要把释放延后到 tick 的 finally。
 * 只有「在途 tick 正在跑、且本任务尚未释放过」才需要延后；
 * 静默态的暂停/停止仍走原来的立即释放，不改变既有同步语义。
 */
export function shouldDefer(entry) {
  return Boolean(entry && entry.busy && !entry.released);
}

/**
 * tick 的 finally 里调用：仅当 entry 仍是 Map 中的当前句柄、且尚未释放时，
 * 用注入的 jobsRuntime.release 收口延后的终态，并把 entry.released 置位。
 * 句柄校验保证旧 tick 不会把新任务的锁放掉、也不会覆盖新任务的台账。
 * 返回是否真的释放了（调用方可据此记日志/断言）。
 */
export function releaseInFinally({ entry, current, jobsRuntime }) {
  const spec = entry && entry.deferRelease;
  if (!spec || current !== entry || entry.released) return false;
  jobsRuntime.release({ taskId: entry.taskId, record: entry.record }, spec);
  entry.released = true;
  entry.deferRelease = undefined;
  return true;
}
