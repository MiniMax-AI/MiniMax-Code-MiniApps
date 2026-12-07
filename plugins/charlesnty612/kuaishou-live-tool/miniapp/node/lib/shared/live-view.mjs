// 直播间现场纯助手：视图组装 / 按账号惰性取对象 / 直播间 ID 探测决策。
// liveSessions / explainThrottles / snapshotTrackers 等 state 全部由调用方注入。
import { maskLiveStreamId, EXPLAIN_MIN_INTERVAL_MS } from '../cart.mjs';
import { detectLiveStreamId } from '../cart-service.mjs';

/** 产线位视图：live / snap 由调用方按账号取好，纯组装，不触发平台调用。 */
export function buildLiveView(live, snap) {
  return {
    liveStreamId: live ? live.id : null,
    liveStreamIdMasked: live ? maskLiveStreamId(live.id) : '—',
    detectedAt: live ? live.at : 0,
    snapshotStaleCount: snap.count,
    snapshotStaleThreshold: snap.threshold,
    snapshotInvalid: snap.reached(),
    explainMinIntervalMs: EXPLAIN_MIN_INTERVAL_MS,
  };
}

/** 从现场 Map 取这一场的直播间 ID（内存，不落盘）。 */
export function liveIdFor(liveSessions, id) {
  return liveSessions.get(id) || null;
}

/** 按账号惰性取一份对象：map / factory 由调用方注入。 */
export function lazyFor(map, id, factory) {
  if (!map.has(id)) map.set(id, factory());
  return map.get(id);
}

/**
 * 取直播间 ID：优先复用本场已探测值，否则探测。
 * liveSessions 由调用方注入；写入现场值属于调用方的 state 变更。
 */
export async function ensureLiveId({ liveSessions, now }, id, client) {
  const cached = liveIdFor(liveSessions, id);
  if (cached && cached.id) return { id: cached.id, detected: false };
  const probe = await detectLiveStreamId(client);
  if (probe.id !== null) {
    liveSessions.set(id, { id: probe.id, at: now() });
    return { id: probe.id, detected: true };
  }
  return { id: null, detected: false, reason: probe.reason };
}
