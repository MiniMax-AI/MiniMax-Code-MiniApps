// 恢复对账判定为 STOP 时的统一收尾（备货 / 补上架共用）。
//
// 原先只写台账（jobs.stop → log → emit），内存 entry 仍停在 PAUSED：视图继续显示
// 「已暂停」、按钮转向「继续」，再点「开始」会被判成「在暂停中」，任务再也起不来。
// 这里把内存条目一并落终态、摘定时器、释放（若尚未释放），再写台账与广播。
import { pauseRelease } from './job-release.mjs';

export async function applyResumeStop(entry, id, decision, deps) {
  const { jobs, jobsRuntime, log, emit, kind, channel, view, logKind, stoppedStatus } = deps;
  if (entry) {
    entry.status = stoppedStatus;
    entry.message = decision.message;
    jobsRuntime.clear(entry);
    pauseRelease(entry, { jobsRuntime, id, status: 'done', error: decision.message });
  }
  await jobs.stop(kind, id, { message: decision.message });
  await log(id, 'warn', logKind, decision.message, { verdict: decision.verdict });
  emit(channel, { accountId: id, view: view(id) });
}
