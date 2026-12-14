// 补上架视图的纯映射：运行态、计数、参数表。从 services/backlog.mjs 纯搬迁，无行为变更。
// entry / job / buckets 由调用方取好传入，本模块不看任何状态。
import { COLLECTION_STATUS } from '../collection.mjs';
import { JOB_STATUS } from '../jobs.mjs';
import { BACKLOG_KIND_TEXT } from '../backlog.mjs';

/** 补上架的运行态：内存 entry 优先，重启后按台账还原，两者都没有才是「未开始」。 */
export function backlogStatusOf(entry, job) {
  const running = Boolean(entry && entry.status === COLLECTION_STATUS.RUNNING);
  const paused = Boolean(entry && entry.status === COLLECTION_STATUS.PAUSED)
    || Boolean(!entry && job && job.status === JOB_STATUS.PAUSED);
  const status = entry ? entry.status : (job ? job.status : COLLECTION_STATUS.IDLE);
  const statusText = entry
    ? (running ? '运行中' : (paused ? '已暂停' : '已停止'))
    : (job ? job.statusText : '未开始');
  return { running, paused, status, statusText };
}

/** 补上架的界面视图（参数表与计数一并下发，界面不自己抄一份）。 */
export function buildBacklogView({ id, buckets, entry, job, intervalMs, idlePollMs, maxRetries, owner, ownerText }) {
  const { running, paused, status, statusText } = backlogStatusOf(entry, job);
  return {
    accountId: id,
    buckets,
    counters: entry ? { ...entry.counters } : { done: 0, failed: 0, manual: 0, awaiting: 0, nonRetryable: 0 },
    status,
    statusText,
    running,
    paused,
    pauseReasonText: job ? job.pauseReasonText : '',
    resumeHint: job ? job.resumeHint : '',
    message: entry ? String(entry.message || '') : '',
    // P1-35：上架职责互斥由服务端判定后随视图下发，界面照画不自己猜。
    owner: String(owner || 'none'),
    ownerText: String(ownerText || ''),
    intervalMs,
    idlePollMs,
    maxRetries,
    kinds: Object.entries(BACKLOG_KIND_TEXT).map(([value, label]) => ({ value, label })),
  };
}
