// pause/stop 的锁收口（P1-22）：在途 tick 未收尾就把释放延后到它的 finally，
// 避免「暂停即放锁」让在途写与后续任务并发。判定与收口复用 defer-release.mjs，
// 不另写一套在途锁逻辑。
import { shouldDefer, releaseInFinally } from './defer-release.mjs';

export { releaseInFinally };

/** 释放或延后释放账号锁；返回 true 表示已立即释放。 */
export function pauseRelease(entry, { jobsRuntime, id, status = 'done', error }) {
  if (!entry || entry.released) return false;
  const spec = { accountId: id, status, error: String(error || '') };
  if (shouldDefer(entry)) {
    entry.deferRelease = spec;
    return false;
  }
  jobsRuntime.release({ taskId: entry.taskId, record: entry.record }, spec);
  entry.released = true;
  return true;
}
