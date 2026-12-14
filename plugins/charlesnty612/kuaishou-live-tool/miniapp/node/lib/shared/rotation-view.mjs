// 轮换的纯映射：日志级别、状态中文、界面视图。从 services/rotation.mjs 纯搬迁，无行为变更。
// rotation / localRows 由调用方取好传入，本模块不看任何状态。
import { maskLiveStreamId } from '../cart.mjs';
import { ROTATION_STATUS } from '../rotation.mjs';

/** 轮换日志的级别由事件种类决定：停线与失败必须 warn，正常推进用 info。 */
export function rotationLogLevel(kind) {
  return /(no_live|unreadable|too_fast|empty_cart|error|_failed)/.test(String(kind)) ? 'warn' : 'info';
}

/** 状态的中文说法：错误信息与日志都用它，不把英文枚举丢给用户。 */
export function rotationStatusText(status) {
  return ({
    [ROTATION_STATUS.IDLE]: '未开始',
    [ROTATION_STATUS.RUNNING]: '运行中',
    [ROTATION_STATUS.PAUSED]: '已暂停',
    [ROTATION_STATUS.STOPPED]: '已停止',
  })[status] || String(status);
}

/**
 * 降级视图：重启后内存里没有状态机（只剩台账记录）时用。
 * 只补「能从游标推导」的字段（remaining / progress）；运行期才有的值（当前讲解项、pinned、
 * tooFastStreak）不在台账里，不在这里伪造——编一个出来只会让界面显示假状态。
 */
export function withRotationRemaining(rec) {
  const base = rec && typeof rec === 'object' ? rec : {};
  const cursor = base.cursor && typeof base.cursor === 'object' ? base.cursor : {};
  const total = Array.isArray(cursor.queue) ? cursor.queue.length : 0;
  const idx = Math.max(0, Number(cursor.idx) || 0);
  const remaining = Math.max(0, total - idx);
  return { ...base, remaining, progress: { total, idx, remaining } };
}

/** 轮换视图：本地库标题表交给状态机渲染；直播间 ID 一律打码后再下发。 */
export function buildRotationView({ id, rotation, localRows, holdMs, backoffMaxMs }) {
  if (!rotation) return null;
  const titles = {};
  for (const row of (Array.isArray(localRows) ? localRows : [])) titles[String(row.relItemId)] = row.title;
  const view = rotation.view(titles);
  return {
    ...view,
    accountId: id,
    liveStreamIdMasked: view.liveStreamId ? maskLiveStreamId(view.liveStreamId) : '—',
    holdMs,
    backoffMaxMs,
  };
}
