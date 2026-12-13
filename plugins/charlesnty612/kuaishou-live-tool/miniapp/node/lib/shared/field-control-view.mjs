// 定时场控视图的纯映射：运行中有控制器就用它的 view，否则按台账游标还原。
// 从 services/follow.mjs 纯搬迁，无行为变更。entry / rec / intervalMs 由调用方取好传入。
import { maskLiveStreamId } from '../cart.mjs';
import { JOB_KINDS } from '../jobs.mjs';

/** 定时场控的界面视图；内存 entry 与台账都没有时返回 null（界面显示「未开始」）。 */
export function buildFieldControlView({ id, entry, rec, intervalMs, enabledMsgCount }) {
  if (!entry && !rec) return null;
  if (entry && entry.ctrl) {
    const v = entry.ctrl.view();
    return {
      ...v,
      accountId: id,
      intervalMs: entry.intervalMs,
      newMessages: Number(enabledMsgCount) || 0,
    };
  }
  const base = rec || {};
  const c = base.cursor || {};
  return {
    kind: JOB_KINDS.field_control.kind, accountId: id,
    status: base.status || 'idle', statusText: base.statusText || '',
    running: Boolean(base.running), paused: Boolean(base.paused),
    pauseReason: String(base.pauseReason || ''), pauseReasonText: String(base.pauseReasonText || ''),
    resumeHint: String(base.resumeHint || ''), message: String(base.message || ''),
    idx: Number(c.idx) || 0, round: Number(c.round) || 0,
    sent: Number(c.sent) || 0, failed: Number(c.failed) || 0,
    lastState: String(c.lastState || ''), totalMsgs: 0,
    liveStreamIdMasked: c.liveStreamId ? maskLiveStreamId(c.liveStreamId) : '—',
  };
}

/** 启用中的场控文案条数（界面上的「本轮将发 N 条」）。 */
export function enabledFieldMsgCount(list) {
  return (Array.isArray(list) ? list : []).filter((m) => Number(m.enabled) === 1).length;
}
