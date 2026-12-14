// 任务台账服务：视图列表 / 单任务视图 / 随窗口暂停编排。
// 只依赖 jobs(台账) / jobsRuntime / 注入的 pause 回调，不 import 任何其它服务。
import { isOk } from '../result.mjs';
import { JOB_STATUS, JOB_PAUSE_REASON } from '../jobs.mjs';

export function createJobsService(deps) {
  const { jobs, jobsRuntime, pauseByKind } = deps;

  /** 台账视图列表（界面唯一来源）。 */
  function jobViews() { return jobs.views(); }

  /** 单个任务的视图；没有记录返回 null。 */
  function jobView(kind, accountId) { return jobs.view(kind, accountId); }

  /**
   * 窗口关闭 / 页面卸载：把声明「随窗口暂停」的运行中任务转成暂停。
   * 尽力而为：宿主可能立刻回收进程，真正兜底是启动对账（owner 不一致 -> process_exit）。
   * pauseByKind 由 domain 注入，指向各业务的 pause 方法——它们真的摘定时器/停轮询/放锁，
   * 不是只写台账假装暂停。
   */
  async function suspendJobs({ reason = JOB_PAUSE_REASON.WINDOW, message = '窗口已关闭，任务已暂停；重新打开后可从断点继续' } = {}) {
    const paused = [];
    for (const rec of jobs.list()) {
      if (rec.status !== JOB_STATUS.RUNNING || !rec.windowBound) continue;
      const pause = pauseByKind[rec.kind];
      if (pause) {
        const out = await pause(rec.accountId, { reason: message, reasonCode: reason });
        if (isOk(out)) paused.push({ kind: rec.kind, accountId: rec.accountId });
        continue;
      }
      // 未接执行体的种类（目前没有）：只落台账，并明确不做假的停止动作。
      await jobsRuntime.pause(rec.kind, rec.accountId, { reason, message });
      paused.push({ kind: rec.kind, accountId: rec.accountId });
    }
    return { paused: paused.length, jobs: jobViews() };
  }

  return { jobViews, jobView, suspendJobs };
}
