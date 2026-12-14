// 整批换车的纯文案与纯游标推进：从 rebatch-service.mjs 纯搬迁，无行为变更。
// 这两个动作原本内联在「一步」的主流程里，各出现两三次；表达式逐字保留，只换位置。

/** 「已下 N / 已上 M」这段进度尾注：四处文案都带它，口径必须一致。 */
export function progressTail(evictedCount, addedCount) {
  return '已下 ' + evictedCount + ' / 已上 ' + addedCount;
}

/** REMOVE 批失败的停止文案（含判据给出的原因，没有就留空）。 */
export function removeFailedText({ evictedCount, addedCount, cur, verdict }) {
  return 'REMOVE 批失败，立即停止（' + progressTail(evictedCount, addedCount)
    + '）；车保留 ' + cur + ' 个。' + (verdict ? verdict.text : '');
}

/** ADD 批失败的停止文案。 */
export function addFailedText({ evictedCount, addedCount, cur, stopText }) {
  return stopText + '（' + progressTail(evictedCount, addedCount) + '，车保留 ' + cur + ' 个）';
}

/** 换车停在这一步的统一 patch：action/stop/phase/reason/stopText/message 六件必须一起给。 */
export function stoppedAt(reason, text) {
  return {
    action: 'stopped', stop: true, phase: 'stopped', stopReason: reason,
    stopText: text, message: text,
  };
}

/**
 * 「一步」的返回值组装：纯映射。调用方把当前快照与 patch 交进来，
 * 本函数补齐 unpaired/progress 并给出稳定形状（action/stop/waitMs/cursor/message）。
 * unpairedIds / rebatchProgress 由调用方注入——它们是判定层的纯函数，本模块不重复实现。
 */
export function buildStepResult({
  base, plan, evictCursor, addCursor, cur, evicted, added, failed, capacityFull,
  patch = {}, writeCalls, addedIds, notOnShelfIds, unpairedIds, rebatchProgress,
}) {
  const next = {
    ...base, plan, evictCursor, addCursor, cur, evicted, added, failed, capacityFull, ...patch,
  };
  next.unpaired = unpairedIds(next);
  next.progress = rebatchProgress(next);
  return {
    action: patch.action || 'idle',
    stop: Boolean(patch.stop),
    stopReason: String(patch.stopReason || ''),
    waitMs: Math.max(0, Number(patch.waitMs) || 0),
    cursor: next,
    message: String(patch.message || next.progress.text),
    writeCalls,
    addedIds,
    notOnShelfIds,
  };
}
