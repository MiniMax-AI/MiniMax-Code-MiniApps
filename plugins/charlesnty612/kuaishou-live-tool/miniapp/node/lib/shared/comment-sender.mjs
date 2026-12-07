// 发言发送器纯助手：只装配 send / verify 回调与按账号惰性取 sender。
// client / profile / 发送器 Map 全部由调用方注入，本模块不持有状态。
import { isOk, appError } from '../result.mjs';
import { ERROR_CODES, businessMessage } from '../ks-errors.mjs';
import { buildSelfProfile } from '../reply.mjs';
import { createCommentSender } from '../comment-service.mjs';
import { verifySentInList } from './comment-verify.mjs';

/** 该账号的任务客户端：只在任务「真的在跑」时复用，否则按登录态重建。
 *  P0-13：暂停/停止后 entry 仍留在 Map 里供恢复复用，它揣的是那一刻的 CookieJar，
 *  重新授权后再拿它发评论就是用旧登录态。 */
export async function followClient({ pollers, controls, cookiesFor, clientFactory }, id) {
  const entry = pollers.get(id) || controls.get(id);
  if (entry && entry.running === true && entry.client) return entry.client;
  const cookies = await cookiesFor(id);
  if (!cookies) return null;
  return clientFactory({ accountId: id, cookies, signal: undefined });
}

/** 登录态被重新写入后，清掉非活跃任务上残留的旧 client（运行中的任务不动）。 */
export function forgetInactiveClients({ pollers, controls }, id) {
  for (const map of [pollers, controls]) {
    const entry = map.get(String(id));
    if (entry && entry.running !== true) entry.client = null;
  }
}

/** 组装自己的账号资料；find / cookiesFor 由调用方注入。 */
export async function selfProfile({ find, cookiesFor }, id) {
  const rec = find(id);
  const cookies = await cookiesFor(id);
  return buildSelfProfile(rec, cookies);
}

/**
 * 每账号一份发言发送器（跨自动回复/手动回复/场控共享节流时钟）。
 * clientFor / profileFor 是注入的「按当前账号取客户端/资料」回调。
 */
export function commentSenderFor({ commentSenders, clientFor, profileFor, now, sleep }, id) {
  let sender = commentSenders.get(id);
  if (sender) return sender;
  sender = createCommentSender({
    send: async ({ liveId, content }) => {
      const client = await clientFor();
      if (!client) return appError(ERROR_CODES.NO_COOKIES, '该账号本机没有登录态，无法发评论');
      const r = await client.commentPublish({ liveStreamId: liveId, commentContent: content });
      if (isOk(r) && Number(r.value && r.value.result) !== 1) {
        return appError(ERROR_CODES.PLATFORM_ERROR, businessMessage(r.value) || '平台拒绝发言');
      }
      return r;
    },
    // P3-5：精确匹配（非 includes）；时间字段缺失时不做时间过滤，保守降级。判定见 comment-verify.mjs。
    verify: async ({ liveId, content, sentAt }) => {
      const client = await clientFor();
      if (!client) return false;
      const r = await client.fetchLatestComments({ liveStreamId: liveId });
      if (!isOk(r) || !Array.isArray(r.value)) return false;
      const profile = await profileFor();
      return verifySentInList(r.value, { content, sentAt, profile });
    },
    now,
    sleep: sleep || undefined,
  });
  commentSenders.set(id, sender);
  return sender;
}

/** 跟播排拍差异：entry.running 才排、不写 scheduledAt、回调返回 tick 的 promise。 */
export function followSchedule(jobsRuntime, entry, tick, waitMs) {
  return jobsRuntime.schedule(entry, waitMs, tick, {
    requireRunning: true, trackScheduledAt: false, returnTick: true,
  });
}
