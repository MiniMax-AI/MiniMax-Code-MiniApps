// 发言发送编排：节流 + 40 字截断 + 配额结算 + 结果未知只读回查。
//
// 最重要的一条：发评论是非幂等写，任何路径都**不重发同一条**。
//   - 明确成功（sent）：登记发送时刻（消耗配额）；
//   - 平台明确拒绝（rejected）：归还配额，允许立即改词重试；
//   - 结果未知（INDETERMINATE/网络/超时）：按「可能已发出」消耗配额，只做只读回查；
//     回查查到算 sent，查不到标 needs_confirm（待人工确认），**绝不重发**。
// 节流与登记的读-等-写在同一串行队列内完成，避免并发两条同时算出 wait≈0。
import { isOk, isFail } from './result.mjs';
import { ERROR_CODES } from './ks-errors.mjs';
import { truncate, createSerialAbortableQueue } from './reply.mjs';

export const COMMENT_MAX_LEN = 40;
export const DEFAULT_COMMENT_MIN_INTERVAL_MS = 3000;

// 明确失败（平台已给出确定结论）→ 归还配额，不需要回查。
const DEFINITE_FAILURE_CODES = new Set([
  ERROR_CODES.PLATFORM_ERROR,
  ERROR_CODES.HTTP_ERROR,
  ERROR_CODES.SESSION_INVALID,
  // P1-25：没有登录态是「发包前就拒绝」，既不该回查也不该标成「结果未知」。
  ERROR_CODES.NO_COOKIES,
  'BAD_REQUEST',
]);

/**
 * 创建一个发言发送器（每账号一份，跨自动回复/手动回复/场控共享同一个节流时钟）。
 * send/verify 都是注入的：send 调 KsClient.commentPublish，verify 做只读回查
 * （例如按内容与时间窗在最新评论里找这条是否已出现）；测试用替身。
 */
export function createCommentSender({
  send, verify = null, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  minIntervalMs = DEFAULT_COMMENT_MIN_INTERVAL_MS, maxLen = COMMENT_MAX_LEN,
} = {}) {
  if (typeof send !== 'function') throw new Error('CommentSender 需要 send 函数');
  const interval = Math.max(0, Number(minIntervalMs) || 0);
  const limit = Math.max(1, Number(maxLen) || COMMENT_MAX_LEN);
  let lastTs = 0;                 // 上次「已登记发送」的时刻；0 = 从未发过
  let rateLimitUntil = 0;         // P1-24：被 429 打到之后，这一时刻之前不许再发
  // P1-4：perform 入队后才执行；等待中的调用可被中止，不把评论通道堵成长锁。
  const enqueue = createSerialAbortableQueue();

  async function perform({ liveId, content, minIntervalMs: perCallInterval }, isCancelled = () => false) {
    // 排队期间已被中止：绝不发这条非幂等写，队列继续推进。
    if (isCancelled()) return { state: 'aborted', message: '评论发送已中止', truncated: false, waitedMs: 0, liveId, content, verified: false, quotaReturned: false };
    const body = truncate(content, limit);
    const truncated = String(content === null || content === undefined ? '' : content).length > limit;
    const gap = perCallInterval === undefined ? interval : Math.max(0, Number(perCallInterval) || 0);

    // 1) 节流：读上次时刻 -> 等待补齐 -> 登记「本次发送时刻」。
    // lastTs===0 表示从未发过，首条不等。读-等-写在同一串行队列内，避免并发失效。
    const prevTs = lastTs;
    const sendAt = now();
    const wait = Math.max(prevTs === 0 ? 0 : gap - (sendAt - prevTs), rateLimitUntil - sendAt);
    const waitedMs = Math.max(0, wait);
    if (waitedMs > 0) await sleep(waitedMs);
    const base = { truncated, waitedMs, liveId, content: body };
    // P0-12：唤醒后复检。排队/等待期间被中止就不许发这条非幂等写，也不登记发送时刻
    // （登记了就等于白吃一次节流窗口，下一条会被无谓延后）。
    if (isCancelled()) return { ...base, state: 'aborted', message: '评论发送已中止，未发出', verified: false, quotaReturned: true };
    const registeredAt = now();
    lastTs = registeredAt;

    // 2) 发送，只调用一次；任何路径都不重发。
    let r;
    try {
      r = await send({ liveId, content: body });
    } catch (e) {
      r = { ok: false, error: { code: ERROR_CODES.NETWORK_ERROR, message: String(e?.message || e) } };
    }

    if (isOk(r)) {
      return { ...base, state: 'sent', message: 'ok', verified: false, quotaReturned: false };
    }
    if (isFail(r)) {
      const code = r.error && r.error.code;
      const message = (r.error && r.error.message) || '发送失败';
      if (code === ERROR_CODES.RATE_LIMITED) {
        // P1-24：429 是平台明确要求降频。归还配额会让下一条 0ms 再发，变成连环 429；
        // 这里保留登记时刻，并按 retryAfter 顺延冷却（没有 retryAfter 时兜底为常规间隔）。
        const sec = Number(r.error && r.error.extra && r.error.extra.retryAfter);
        const cool = Number.isFinite(sec) && sec > 0 ? sec * 1000 : gap;
        rateLimitUntil = Math.max(rateLimitUntil, registeredAt + Math.max(cool, gap));
        return { ...base, state: 'rejected', message, verified: false, quotaReturned: false, code };
      }
      if (DEFINITE_FAILURE_CODES.has(code)) {
        // 平台明确拒绝：评论确实没发出去，归还配额到「发送前」，下次可立即重试。
        // 只有 lastTs 仍是本次登记值才回滚，绝不抹掉期间其它已登记发送的时刻。
        if (lastTs === registeredAt) lastTs = prevTs;
        return { ...base, state: 'rejected', message, verified: false, quotaReturned: true, code };
      }
      // 结果未知：只读回查，绝不重发。配额保持「可能已发出」的登记时刻。
      let verified = false;
      if (typeof verify === 'function') {
        try { verified = Boolean(await verify({ liveId, content: body, sentAt: registeredAt })); }
        catch { verified = false; }
      }
      return {
        ...base,
        state: verified ? 'sent' : 'needs_confirm',
        message: verified ? 'ok（回查确认已发出）' : '结果未知，未重发；请人工确认这条是否已发出',
        verified, quotaReturned: false, code,
      };
    }
    // 非标准返回：保守按「结果未知」处理，不重发。
    return {
      ...base, state: 'needs_confirm',
      message: '结果未知，未重发；请人工确认这条是否已发出',
      verified: false, quotaReturned: false,
    };
  }

  return {
    send(args) { return enqueue((isCancelled) => perform(args, isCancelled), args && args.abortSignal); },
    /** 供测试/重置：清空节流时钟（例如账号换场）。 */
    reset() { lastTs = 0; rateLimitUntil = 0; },
    get lastTs() { return lastTs; },
  };
}
