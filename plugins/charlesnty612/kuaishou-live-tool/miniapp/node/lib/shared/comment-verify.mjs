// 评论回查的纯判定：从 shared/comment-sender.mjs 纯搬迁，无行为变更。
//
// 口径（P3-5 + 批七）：
//   - 作者判据走 isSelfMessage（fromUserId 强证据，昵称兜底）；
//   - 内容判据是**精确相等**（不是 includes），两种形态都认：原文，或去掉开头 @提及后的正文；
//   - 时间窗：以发送时间前 5 秒为界，早于它的同文评论不算本次已发送。
//     时间字段优先 commentTime（毫秒，桌面 page.py:1646 的渲染字段），后三键兜底；
//     三个键都读不到时 ms=NaN，此时**不做时间过滤**（保守降级，宁可不判死也不误判）。
import { isSelfMessage } from '../reply.mjs';

const norm = (s) => String(s ?? '').trim();

/** 是不是「本次发送的那条」：原样或完全不带 @ 前缀才算，绝不剥掉别人自带的 @ 前缀。 */
export function isSentComment(c, { want, body, since, profile }) {
  if (!isSelfMessage(c, profile)) return false;
  const t = Number(c && (c.commentTime ?? c.createTime ?? c.timestamp ?? c.time));
  const ms = t > 1e12 ? t : (t > 1e9 ? t * 1000 : NaN);
  if (since !== null && Number.isFinite(ms) && ms < since) return false;
  const got = norm(c && c.commentContent);
  return got === want || (want.startsWith('@') && !got.startsWith('@') && got === body);
}

/** 从一份评论列表里判定「本次发送是否已被回查确认」。 */
export function verifySentInList(list, { content, sentAt, profile }) {
  const want = norm(content);
  const body = want.replace(/^@\S+\s+/, '');
  const since = Number(sentAt) > 0 ? Number(sentAt) - 5000 : null;
  return Boolean(want) && list.some((c) => isSentComment(c, { want, body, since, profile }));
}
