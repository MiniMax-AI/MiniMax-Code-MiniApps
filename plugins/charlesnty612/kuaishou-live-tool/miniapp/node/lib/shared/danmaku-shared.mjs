// 弹幕监听的纯映射与纯助手：视图组装、拉取重试、台账收口。
// entry / rec / jobs / jobsRuntime 全部由调用方取好传入，本模块不持有任何状态。
import { maskLiveStreamId } from '../cart.mjs';
import { createDanmakuPoller, danmakuCursor } from '../danmaku.mjs';
import { JOB_KINDS } from '../jobs.mjs';
import { isOk } from '../result.mjs';

/**
 * 弹幕监听视图（界面唯一来源）：运行态取自台账，计数与最近记录取自内存 entry。
 * 两者都没有时返回 null，界面据此显示「未开始」。
 */
export function buildDanmakuView({ id, entry, rec }) {
  if (!entry && !rec) return null;
  const base = rec || {};
  return {
    kind: JOB_KINDS.danmaku.kind,
    accountId: id,
    status: base.status || (entry && entry.poller && entry.poller.stopped ? 'paused' : 'idle'),
    statusText: base.statusText || '',
    running: Boolean(base.running),
    paused: Boolean(base.paused),
    pauseReason: String(base.pauseReason || ''),
    pauseReasonText: String(base.pauseReasonText || ''),
    resumeHint: String(base.resumeHint || ''),
    seenCount: entry ? entry.poller.seenSize : 0,
    streak: entry ? entry.poller.streak : 0,
    newCount: entry ? entry.newCount : 0,
    selfSkipped: entry ? entry.selfSkipped : 0,
    autoReplies: entry ? entry.autoReplies.slice(-20) : [],
    lastComments: entry ? entry.lastComments.slice(-30) : [],
    liveStreamIdMasked: base.cursor && base.cursor.liveStreamId
      ? maskLiveStreamId(base.cursor.liveStreamId) : '—',
    message: String(base.message || ''),
  };
}

/**
 * 拉一轮最新评论：最多三次（首次 + 两次重试）。
 * 返回 { comments, lastErr }：comments 为 null 表示这一轮没拿到（调用方按空列表继续，不打断监听）。
 */
export async function fetchCommentsWithRetry(client, liveStreamId) {
  let comments = null;
  let lastErr = null;
  for (let attempt = 0; attempt <= 2; attempt += 1) {
    try {
      const r = await client.fetchLatestComments({ liveStreamId });
      if (!isOk(r)) { lastErr = r.error?.message || '拉取失败'; break; }
      comments = r.value;
      break;
    } catch (e) { lastErr = String(e?.message || e); }
  }
  return { comments, lastErr };
}

/**
 * 跑一拍监听：拉一轮 → 交给 poller 处理 → 累计计数 → 写台账游标。
 * 返回 true 表示「这一拍应当就地停线」：游标已落盘，随后按 poller 记下的现场原因 await onShouldStop；
 * 返回 false 表示可继续排下一拍（是否真的排由调用方决定，本函数不排拍、不持状态）。
 */
export async function runDanmakuTick({
  id, entry, poller, client, liveId, jobsRuntime, log, onShouldStop, isStale = null,
}) {
  if (!entry.running || poller.stopped) return false;
  const { comments, lastErr } = await fetchCommentsWithRetry(client, liveId);
  if (!entry.running || poller.stopped || (isStale && isStale())) return false;
  const out = await poller.processComments(comments === null ? [] : comments, null);
  // P1-26：这一拍跨越了暂停/恢复/停止（代次变了）就到此为止，不计数、不写游标、不再排拍。
  if (isStale && isStale()) return false;
  // P3-6：累计本会话新增/自身过滤数，与 seenCount 同口径；不再用 seenSize 冒充、不再每拍清零。
  entry.newCount += Number(out.newCount) || 0;
  entry.selfSkipped += Number(out.selfSkipped) || 0;
  if (out.newCount) await log('info', 'danmaku_new', '新增 ' + out.newCount + ' 条弹幕');
  if (comments === null) await log('warn', 'danmaku_error', '弹幕拉取失败：' + lastErr);
  const cursor = danmakuCursor(liveId, {
    seenCount: poller.seenSize, streak: poller.streak,
    selfSkipped: entry.selfSkipped, newCount: entry.newCount, recentIds: poller.recentSeenIds(200),
  });
  try {
    await jobsRuntime.syncCursor(JOB_KINDS.danmaku.kind, id, cursor);
    // pause/stop 写台账用的是 entry.job.cursor，同步成最新避免覆盖 recentIds。
    entry.job.setCursor(cursor);
  } catch { /* 台账写入失败不阻断监听 */ }
  if (out.shouldStop && entry.running) { await onShouldStop(entry.stopReasonMsg || ''); return true; }
  return false;
}

/**
 * 新建 poller 的回调装配：把「推事件 / 写日志 / 停线 / 发回复」四条出口
 * 统一挂到调用方的 entry 与注入的 log/emit/sender 上。纯装配，不持状态。
 */
export function buildDanmakuPoller(argv) {
  const { liveId, accountId, profile, entry, replyStore, emit, log, sender, warmup, initialSeen, now, sleep, onUnmatchedComment } = argv;
  return createDanmakuPoller({
    liveId, accountId, profile,
    getKeywords: () => replyStore.listKeywordReplies(accountId).filter((r) => Number(r.enabled) === 1),
    emitDanmaku: (c) => {
      entry.lastComments.push(c);
      if (entry.lastComments.length > 200) entry.lastComments.shift();
      emit('danmaku', { accountId, kind: 'comment', comment: c });
    },
    emitAutoReply: (e) => {
      entry.autoReplies.push(e);
      if (entry.autoReplies.length > 100) entry.autoReplies.shift();
      emit('danmaku', { accountId, kind: 'autoReply', ...e });
    },
    emitLog: (m) => { void log('info', 'danmaku', String(m)); },
    emitError: (m) => { void log('warn', 'danmaku_error', String(m)); },
    emitLiveStopped: (m) => { entry.stopReasonMsg = String(m); }, onUnmatchedComment,
    sendReply: async (q) => sender.send({ liveId: q.liveId, content: q.content }),
    warmup, initialSeen,
    now, sleep,
  });
}
