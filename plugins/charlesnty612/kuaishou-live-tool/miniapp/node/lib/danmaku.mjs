// 弹幕监听引擎（纯逻辑 + 回调，零 IO、零平台依赖）。
//
// 核心契约：
//   - 增量去重：commentId 进 Map（保插入序），超上限按 FIFO 裁旧；
//   - 自身消息：显示给 UI、入去重、节流留痕，但不计数、不匹配关键词、不发回复
//     ——这是「自己回自己」刷屏事故的唯一防线；
//   - 新观众弹幕命中关键词才发送，发送结果如实回传；
//   - 连续 N 次空/异常视为下播或 ID 失效，只发一次停止信号。
import {
  isSelfMessageWithReason, matchKeyword, resolveMentionUser, buildMentionedReply,
} from './reply.mjs';

/** 弹幕监听游标：纯构造，服务层据此落盘/续接；recentIds 供重启预热去重。 */
export function danmakuCursor(liveId, {
  seenCount = 0, streak = 0, selfSkipped = 0, newCount = 0, recentIds = [],
} = {}) {
  return { liveStreamId: liveId, seenCount, streak, selfSkipped, newCount, recentIds };
}

export const DANMAKU_DEFAULTS = Object.freeze({
  pollIntervalMs: 3000,
  retryTimes: 2,
  retrySleepMs: 1000,
  liveStoppedThreshold: 5,
  seenMax: 2000,
  selfSkipLogWindowMs: 60000,
});

export function createDanmakuPoller({
  liveId = '', accountId = '', profile = null,
  getKeywords = () => [],
  emitDanmaku = () => {}, emitAutoReply = () => {}, emitLog = () => {},
  emitLiveStopped = () => {}, emitError = () => {}, onUnmatchedComment = null,
  sendReply = async () => ({ state: 'skipped', message: '未配置发送器' }),
  now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  pollIntervalMs = DANMAKU_DEFAULTS.pollIntervalMs,
  retryTimes = DANMAKU_DEFAULTS.retryTimes,
  retrySleepMs = DANMAKU_DEFAULTS.retrySleepMs,
  liveStoppedThreshold = DANMAKU_DEFAULTS.liveStoppedThreshold,
  seenMax = DANMAKU_DEFAULTS.seenMax,
  selfSkipLogWindowMs = DANMAKU_DEFAULTS.selfSkipLogWindowMs,
  initialSeen = [], warmup = false,
} = {}) {
  const seen = new Map();
  const selfSkipLogState = new Map();
  let streak = 0;
  let stopped = false;
  let liveStoppedEmitted = false;
  let warmingUp = Boolean(warmup);
  const threshold = Math.max(1, Number(liveStoppedThreshold) || 5);
  const cap = Math.max(1, Number(seenMax) || 2000);
  const window = Math.max(0, Number(selfSkipLogWindowMs) || 60000);
  // 恢复时把历史已处理 ID 灌回去重集合，按 cap 截断（保插入序，FIFO 裁旧）。
  for (const id of Array.isArray(initialSeen) ? initialSeen : []) {
    const s = String(id ?? '');
    if (!s) continue;
    seen.set(s, null);
    while (seen.size > cap) seen.delete(seen.keys().next().value);
  }

  const noteSelfSkip = (comment, reason) => {
    const key = reason || 'uid';
    const rec = selfSkipLogState.get(key);
    const t = now();
    if (rec && (t - rec.ts) < window) { rec.count += 1; return; }
    const prev = rec ? rec.count : 0;
    selfSkipLogState.set(key, { ts: t, count: 0 });
    const user = String((comment && (comment.fromUserName || comment.fromUserId)) || '').trim();
    let msg = '[自动回复] 忽略自己账号消息' + (user ? ': @' + user : '');
    if (reason === 'nickname') msg += '（按昵称兜底，撞名观众可能被误伤）';
    if (prev > 0) msg += '（近 ' + Math.round(window / 1000) + 's 累计 ' + prev + ' 条）';
    emitLog(msg);
  };

  async function processComments(comments, keywords) {
    let kwList = keywords;
    if (kwList === undefined || kwList === null) {
      try { kwList = getKeywords(); } catch { kwList = []; }
    }
    let newCount = 0;
    let selfSkipped = 0;
    let warmedUp = false;
    const hasWindow = Array.isArray(comments) && comments.length > 0;
    if (warmingUp && hasWindow) warmedUp = true;
    for (const c of Array.isArray(comments) ? comments : []) {
      if (stopped) break;
      if (!c || typeof c !== 'object') continue;
      const cid = c.commentId;
      if (cid === null || cid === undefined) continue;
      const cidS = String(cid);
      if (seen.has(cidS)) continue;
      seen.set(cidS, null);
      while (seen.size > cap) {
        const oldest = seen.keys().next().value;
        if (oldest === undefined) break;
        seen.delete(oldest);
      }
      // 预热窗：首个非空窗只把整个窗口写进 seen，不显示、不计数、不回复、不刷屏。
      if (warmingUp) continue;
      const self = isSelfMessageWithReason(c, profile);
      if (self.isSelf) {
        emitDanmaku(c);
        noteSelfSkip(c, self.reason);
        selfSkipped += 1;
        continue;
      }
      newCount += 1;
      emitDanmaku(c);
      const { kw, reply } = matchKeyword(c.commentContent, kwList);
      if (!kw || !reply) { if (onUnmatchedComment) onUnmatchedComment(c, { liveId, accountId }); continue; }
      const user = resolveMentionUser(c);
      const content = buildMentionedReply(user, reply);
      let out;
      try { out = await sendReply({ liveId, accountId, comment: c, kw, reply, content }); }
      catch (e) { out = { state: 'needs_confirm', message: String(e?.message || e) }; }
      emitAutoReply({
        comment: c, kw, reply, content,
        state: out && out.state, message: out && out.message,
      });
    }
    if (!Array.isArray(comments) || comments.length === 0) {
      streak += 1;
      if (streak >= threshold && !liveStoppedEmitted) {
        liveStoppedEmitted = true;
        emitLiveStopped('直播间 ' + liveId + ' 持续无弹幕或接口异常，可能已下播或 ID 失效');
      }
    } else {
      streak = 0;
      liveStoppedEmitted = false;
    }
    if (warmedUp) warmingUp = false;
    return { newCount, selfSkipped, warmedUp, shouldStop: liveStoppedEmitted, seenSize: seen.size };
  }

  async function run({ fetchComments } = {}) {
    if (typeof fetchComments !== 'function') return;
    if (!String(liveId || '').trim()) { emitLog('直播间 ID 为空，拒绝运行'); return; }
    emitLog('[弹幕监听+自动回复] 启动（直播间 ' + liveId + '，间隔 ' + Math.round(pollIntervalMs / 1000) + 's）');
    while (!stopped) {
      let comments = null;
      let lastErr = null;
      for (let attempt = 0; attempt <= retryTimes; attempt += 1) {
        if (stopped) break;
        try {
          comments = await fetchComments({ liveId });
          lastErr = null;
          break;
        } catch (e) {
          lastErr = String(e?.message || e);
          if (attempt < retryTimes) await sleep(retrySleepMs);
        }
      }
      if (stopped) break;
      if (comments === null) {
        emitError('弹幕拉取失败：' + (lastErr || '未知错误'));
        const out = await processComments([], null);
        if (out && out.shouldStop) break;
      } else {
        const out = await processComments(comments, null);
        if (out && out.newCount) emitLog('新增 ' + out.newCount + ' 条弹幕');
        if (out && out.shouldStop) break;
      }
      await sleep(pollIntervalMs);
    }
  }

  return {
    processComments, run,
    stop() { stopped = true; },
    // 同进程恢复：解除停止并清掉失效计数，但完整保留内存 seen 与自身过滤留痕。
    resume() { stopped = false; streak = 0; liveStoppedEmitted = false; },
    // 最近 limit 个已处理 ID（保插入序），供台账持久化做重启预热种子。
    recentSeenIds(limit = 200) { return Array.from(seen.keys()).slice(-Math.max(0, Number(limit) || 200)); },
    get stopped() { return stopped; },
    get seenSize() { return seen.size; },
    get streak() { return streak; },
  };
}
