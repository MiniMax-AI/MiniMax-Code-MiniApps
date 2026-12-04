// 小黄车写后判定的纯助手：回查口径、写失败归类、讲解节流、快照过期计数。
//
// 从 cart-service.mjs 纯搬迁，无行为变更。它们原本就是「只吃参数、只吐结论」的纯函数，
// 留在写车主流程里只会让读车/写车那台状态机更难读。readCart 由调用方注入，
// 本模块不发请求、不触碰任何状态。
import { CART_OP, SNAPSHOT_STALE_INVALID_THRESHOLD, EXPLAIN_MIN_INTERVAL_MS, explainWaitMs } from '../cart.mjs';

/** 回查结论。 */
export const RECHECK = Object.freeze({ ACHIEVED: 'achieved', NOT_ACHIEVED: 'not_achieved', UNKNOWN: 'unknown' });

/** 写车的结论：成功 / 明确失败 / 不知道（可能已生效）。 */
export const CART_WRITE = Object.freeze({ OK: 'ok', FAILED: 'failed', UNKNOWN: 'unknown' });

/**
 * 写车之后的**只读回查**：这次变更到底生效没有。
 *
 * 口径按 opType 不同（与平台语义一致）：
 *   ADD    本次**新增**的那批是否都在车上
 *   REMOVE 本次要下车的那批是否都不在车上
 *   MOVE   双方共有 id 的相对次序是否等于目标序
 *
 * 只比「本次变更涉及的部分」：拿整份 afterIds 去比，只要平台读数漏报一个
 * **操作前就有**的 id，就会把「其实已经上车」误判成「没上车」。
 */
export async function recheckCartWith(readCart, client, { opType, beforeIds, afterIds } = {}) {
  let fresh;
  try {
    fresh = await readCart(client);
  } catch (e) {
    return { verdict: RECHECK.UNKNOWN, detail: '回查读车失败: ' + String(e?.message || e), curIds: null };
  }
  if (!fresh.ok) return { verdict: RECHECK.UNKNOWN, detail: '回查读车失败: ' + fresh.reason, curIds: null };
  const cur = fresh.ids;
  const curSet = new Set(cur);
  const beforeSet = new Set((beforeIds || []).map(Number));
  const afterList = (afterIds || []).map(Number);

  if (opType === CART_OP.ADD) {
    const delta = afterList.filter((x) => !beforeSet.has(x));
    const missing = delta.filter((x) => !curSet.has(x));
    if (missing.length) {
      return { verdict: RECHECK.NOT_ACHIEVED, detail: '回查后本批 ' + missing.length + '/' + delta.length + ' 个仍不在车', curIds: cur };
    }
    return { verdict: RECHECK.ACHIEVED, detail: '回查后本批 ' + delta.length + ' 个均已在车', curIds: cur };
  }
  if (opType === CART_OP.REMOVE) {
    const still = afterList.filter((x) => curSet.has(x));
    if (still.length) {
      return { verdict: RECHECK.NOT_ACHIEVED, detail: '回查后本批 ' + still.length + '/' + afterList.length + ' 个仍在车', curIds: cur };
    }
    return { verdict: RECHECK.ACHIEVED, detail: '回查后本批 ' + afterList.length + ' 个均已不在车', curIds: cur };
  }
  if (opType === CART_OP.MOVE) {
    const afterSet = new Set(afterList);
    const want = afterList.filter((x) => curSet.has(x));
    const got = cur.filter((x) => afterSet.has(x));
    const same = want.length === got.length && want.every((x, i) => x === got[i]);
    return same
      ? { verdict: RECHECK.ACHIEVED, detail: '回查后共有商品次序与目标一致', curIds: cur }
      : { verdict: RECHECK.NOT_ACHIEVED, detail: '回查后共有商品次序仍不一致', curIds: cur };
  }
  return { verdict: RECHECK.UNKNOWN, detail: '未知操作类型: ' + String(opType), curIds: cur };
}

/** 把一次写失败归类成 outcome。4xx = 平台明确拒绝；其余 = 不知道。 */
export function classifyWriteFailure(error) {
  const code = String(error?.code || '');
  const status = Number(error?.extra?.status);
  const msg = String(error?.message || '写车失败');
  if (code === 'SESSION_INVALID') return { outcome: CART_WRITE.FAILED, errText: msg, sessionInvalid: true };
  if (code === 'RATE_LIMITED' || code === 'BAD_REQUEST') return { outcome: CART_WRITE.FAILED, errText: msg, sessionInvalid: false };
  if (code === 'HTTP_ERROR' && Number.isFinite(status) && status >= 400 && status < 500 && status !== 429) {
    return { outcome: CART_WRITE.FAILED, errText: msg, sessionInvalid: false };
  }
  if (code === 'PLATFORM_ERROR') {
    // 平台明确回了业务错误（有 error_msg），是确定的拒绝。
    return { outcome: CART_WRITE.FAILED, errText: msg, sessionInvalid: false };
  }
  return { outcome: CART_WRITE.UNKNOWN, errText: msg, sessionInvalid: false };
}

/**
 * 讲解节流器。节流状态放在调用方传入的 throttle 上（同账号共享一个），
 * 不是每次 new 一个：否则两个入口各自算出 wait≈0，间隔看起来配了、实际没生效。
 */
export function createExplainThrottle({
  minIntervalMs = EXPLAIN_MIN_INTERVAL_MS, now = () => Date.now(),
  sleep = (ms) => new Promise((r) => { setTimeout(r, ms); }),
} = {}) {
  return {
    minIntervalMs: Math.max(0, Number(minIntervalMs) || 0),
    lastSentAt: 0,
    now,
    sleep,
    async waitReady() {
      const wait = explainWaitMs(this.lastSentAt, this.now(), this.minIntervalMs);
      if (wait > 0) await this.sleep(wait);
      return wait;
    },
    markSent() { this.lastSentAt = this.now(); },
    reset() { this.lastSentAt = 0; },
  };
}

/**
 * 快照过期失败计数器：连续多少轮「快照过期且刷新失败」。
 *
 * 用途只有一个——达到阈值时把结论升级为「直播间或登录态可能已失效」，
 * 提示用户重新扫码/换直播间，而不是让写车在一整场里无声地全部失败。
 * 单轮瞬态（刷新重试成功）不计数。
 */
export function createSnapshotTracker({ threshold = SNAPSHOT_STALE_INVALID_THRESHOLD } = {}) {
  return {
    threshold: Math.max(1, Number(threshold) || 1),
    count: 0,
    note(outcome) {
      if (outcome && outcome.snapshotStale && outcome.outcome !== CART_WRITE.OK) this.count += 1;
      else if (outcome && outcome.outcome === CART_WRITE.OK) this.count = 0;
      return this.count;
    },
    reached() { return this.count >= this.threshold; },
    reset() { this.count = 0; },
  };
}

/** 结果车况：ADD/MOVE 的 afterIds 本身就是操作后的完整车况；REMOVE 的 afterIds 是
 * 「本次要下车的列表」，操作后的车况 = 快照 - 待删。把两者混用会让界面上的
 * 「车上 N 件」显示成被删掉的那批数量。 */
export function remainingAfter(opType, snapshot, targetAfter) {
  if (String(opType).toUpperCase() !== CART_OP.REMOVE) return targetAfter;
  const drop = new Set(targetAfter);
  return (Array.isArray(snapshot) ? snapshot : []).filter((x) => !drop.has(x));
}
