// 备货一步的纯结果映射：把「积压结果的五类结论」翻成计数推进 / 步骤标记 / 文案。
// 从 stock-service.mjs 纯搬迁，无行为变更。只吃参数、只吐 patch，不碰游标以外的任何状态。
import { STOCK_STEP } from '../stock.mjs';

/**
 * 积压结果的五类推进：纯映射，只改游标计数与「这一步算哪类」。
 * 文案与计数口径与原内联分支逐字一致（成功 / 待确认 / 需授权 / 不再重试 / 失败）。
 */
export function backlogVerdictPatch({ kind, rel, detail, reason, next }) {
  const patch = {};
  if (kind === 'shelved') {
    next.shelved += 1;
    next.backlogPicked += 1;
    next.consecutiveFailures = 0;
    patch.lastStep = STOCK_STEP.BACKLOG;
    patch.message = '积压加货架成功：' + rel + '（本批已上货架 ' + next.shelved + '/' + next.need + '）';
  } else if (kind === 'awaiting_confirm') {
    next.consecutiveFailures += 1;
    patch.lastStep = STOCK_STEP.UNKNOWN;
    patch.message = '积压「' + rel + '」结果未知，未重发写请求，已标「待确认」：' + detail;
  } else if (kind === 'manual') {
    next.skipped += 1;
    next.consecutiveFailures += 1;
    patch.lastStep = STOCK_STEP.AUTH;
    patch.message = '积压「' + rel + '」需要你到快手侧手动上架一次完成授权（已永久跳过）';
  } else if (kind === 'non_retryable') {
    next.failed += 1;
    next.consecutiveFailures += 1;
    patch.lastStep = STOCK_STEP.FAILED;
    patch.message = '积压「' + rel + '」不再自动重试：' + reason;
  } else {
    next.failed += 1;
    next.consecutiveFailures += 1;
    patch.lastStep = STOCK_STEP.FAILED;
    patch.message = '积压「' + rel + '」加货架失败：' + detail;
  }
  return patch;
}

