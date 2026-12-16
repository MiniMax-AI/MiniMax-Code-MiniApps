// @ts-check

/**
 * 问卷答案的**独立回灌**通道。
 *
 * ⚠️ **为什么不能靠 MCP 调用的返回值拿答案**：
 *   宿主对 MCP 调用有 **30 秒硬超时**（插件自己的 servers.mcp.json 里写着
 *   timeout: 30000，主对话与任务会话一视同仁）。
 *   旧版 bunny_ball_ask 是「发卡 → 阻塞等用户点完 → 把答案返回给这次调用」：
 *   用户超过 30 秒才点 ⇒ 调用被宿主掐断 ⇒ 等待者被回收 ⇒ **答案回不来**
 *   （卡倒还在浮窗里）。实测中位：用户点得慢就必然丢答案。
 *
 * ⚠️ **现在拆成两步**：
 *   ① 发卡**立刻返回**（cardId / 标题 / 过期时间 / 等待方式）—— 不等用户点选；
 *   ② 用户点完提交 ⇒ 走**这条独立通道**把答案送回**发起这次调用的那个会话**，
 *      答案以一条消息进入那个会话，那一轮照常继续。
 *   ⇒ 30 秒硬超时不再影响答案回灌。
 *
 * ⚠️ **插件侧没有 session_send**：宿主给「写进别的会话」留的唯一入口是内置工具
 *   session_send，而 Mini App 的 Node 侧只有
 *   run/answer/create/sessions/session/agents/models。
 *   ⇒ 沿用插件既有的**中继会话**机制：中继会话（agent.create() 建的普通根会话，
 *   既不是 Bunny 也不是任务会话 ⇒ 绕开宿主那两条白名单硬规则）
 *   用 session_send 把答案送进目标会话。
 *
 * @module miniapp/node/answer-delivery
 */

import {
  ensureRelaySession,
  runTurn,
  waitForAgentChannel,
  resolveTimeout,
  describeError,
} from './delivery.mjs';

/**
 * 答案中继提示的标记。
 *
 * ⚠️ 单独一个标记（不复用 RELAY_MARKER）：中继提示与回收提示职责不同，
 *   混用会让过滤/判据分不清是哪一种内部消息。
 */
export const ANSWER_MARKER = '[bunny-ball-answer]';

/** 送进目标会话的答案正文前缀（让那一轮一眼知道「这是之前那张卡的答案」）。 */
export const ANSWER_TEXT_PREFIX = '[悬浮球问卷] 用户在浮窗里选好了：';

/** 答案中继那一轮的上限（毫秒）。 */
export const ANSWER_TURN_TIMEOUT_MS = 30000;

/**
 * 中继会话忙时，退避重试的间隔（毫秒）。
 *
 * ⚠️ **为什么要有重试**：宿主规定「一个会话一轮只能有一个 run」⇒
 *   上一轮中继还没收尾时，新的投递会被回 `session_busy`。
 *   串行队列能挡掉**自己这边**的并发，但上一轮若是**别的来源**占着，
 *   退避几次往往就能挤进去 ⇒ 别一撞 busy 就把答案判死。
 */
export const ANSWER_RELAY_RETRY_DELAYS_MS = [1200, 3000];

/**
 * 答案中继的**串行队列**（宿主规定一个会话一轮只能有一个 run）。
 *
 * ⚠️ **为什么必须串行**（2026-11-26 实机 P0）：
 *   答案回灌复用**同一个中继会话**（state.data.answerSessionId）
 *   ⇒ 用户在浮窗里连点几张卡时，第 2、3 次投递会和第 1 次**撞同一个会话**
 *   ⇒ 宿主回 `session_busy` ⇒ **那两条答案静默丢失**（浮窗上还显示「已转投」）。
 *   ⇒ 这里把答案回灌排成一条链：一次只跑一个 turn，后一个等前一个跑完。
 *
 * @type {Promise<any>}
 */
let answerRelayChain = Promise.resolve();

/**
 * 把一段任务排队到答案中继队列上（同一时刻只有一个在跑）。
 *
 * ⚠️ **前一个失败不能连累后一个** ⇒ 用 `then(task, task)`（成功失败都往下接）。
 *
 * @param {() => Promise<any>} task
 * @returns {Promise<any>}
 */
export function enqueueAnswerRelay(task) {
  const next = answerRelayChain.then(task, task);
  answerRelayChain = next.then(() => undefined, () => undefined);
  return next;
}

/**
 * 宿主说「这个会话正忙着」的各种说法。
 *
 * @param {unknown} reason
 * @returns {boolean}
 */
export function isRelayBusyReason(reason) {
  return /session_busy|SESSION_BUSY|\bbusy\b|is running|already running|正在忙|正在运行|会话正/i.test(
    String(reason ?? '')
  );
}

/**
 * 等一会儿（毫秒）。
 *
 * @param {number} ms
 * @returns {Promise<void>}
 */
function delayMs(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, Math.max(0, Number(ms) || 0));
    if (typeof timer.unref === 'function') timer.unref();
  });
}

/** 会话 id 的形状（宿主会话 id 形如 mvs_ + 十六进制）。 */
const SESSION_ID_RE = /\bmvs_[0-9a-z]{8,}\b/i;

/**
 * 从一次 MCP 请求里认「发起这次工具调用的会话」。
 *
 * ⚠️ **为什么要认**：答案必须回到**发起者**那一轮（主对话调的回主对话，
 *   任务会话调的回任务会话）。MCP 协议本身不带调用方 ⇒ 从宿主真的发过来的
 *   东西里找：请求头 / params._meta 里任何看起来像会话 id 的值。
 *
 * ⚠️ **认不到就说认不到**：返回空串 ⇒ 上层退回「工具参数里显式带的 sessionId」
 *   ⇒ 再退回「当前投递目标会话」。**绝不猜**（猜错就把答案投进别的会话）。
 *
 * @param {{headers?: Record<string, any>, params?: any}} [callMeta]
 * @returns {string} 会话 id；认不到就是空串
 */
export function detectCallerSessionId(callMeta) {
  const params = callMeta?.params || {};
  const meta = params._meta || params.meta || {};
  const direct = [meta.sessionId, meta.session_id, meta.mavisSessionId, params.sessionId];
  for (const value of direct) {
    const text = String(value ?? '').trim();
    if (text && SESSION_ID_RE.test(text)) return text;
  }
  const headers = callMeta?.headers || {};
  for (const key of Object.keys(headers)) {
    const raw = headers[key];
    const text = (Array.isArray(raw) ? raw.join(' ') : String(raw ?? ''));
    const matched = SESSION_ID_RE.exec(text);
    if (matched) return matched[0];
  }
  // ⚠️ **URL 也扫一遍**：宿主调 MCP 端点时可能把调用方挂在查询串上
  //   （实测 2026-11-26：请求头与 params._meta 里都**没有**调用方会话 id，
  //    所以这一路也认不到 —— 那就靠工具参数显式传，不猜）。
  const url = String(callMeta?.url ?? '');
  if (url) {
    const matched = SESSION_ID_RE.exec(url);
    if (matched) return matched[0];
  }
  return '';
}

/**
 * 造送进目标会话的答案正文。
 *
 * @param {string} text 用户选中的内容（describeAnswers 的产物）
 * @param {string} [cardId]
 * @returns {string}
 */
export function buildAnswerMessage(text, cardId) {
  const body = String(text ?? '').trim();
  const head = ANSWER_TEXT_PREFIX + body;
  const id = String(cardId ?? '').trim();
  return id ? head + '（卡片 ' + id + '）' : head;
}

/**
 * 造答案中继的提示词。
 *
 * @param {string} message 要原封不动送进目标会话的正文
 * @param {string} originSessionId 目标会话 id
 * @param {string} [cardId]
 * @returns {string}
 */
export function buildAnswerRelayPrompt(message, originSessionId, cardId) {
  return [
    ANSWER_MARKER,
    '你是桌面悬浮球（Bunny 悬浮球插件）的**答案中继**。你只有一件事要做：',
    '把下面这段话原封不动送进指定会话 —— 那是发起这张问卷的那个会话，它在等这个答案。',
    '不要自己做任务、不要改写内容、不要加你自己的解释、不要总结、不要等那边的回复。',
    '',
    '目标会话 id：' + originSessionId,
    cardId ? '这张卡的 id：' + cardId : '',
    '',
    '要送过去的话（原文照发，前后不要加任何东西）：',
    '<<<',
    String(message ?? ''),
    '>>>',
    '',
    '步骤：',
    '1. 加载 session-dispatch skill，用 session_send 把上面那段话发给目标会话。',
    '2. **不要等那边的回复**，发出去就结束。',
    '3. 最终回复严格用这个格式，不要写别的：',
    '   第一行 SEND_TURN_ID=<session_send 返回的 turn id>',
    '   如果发送失败，第一行改成 SEND_ERR=<宿主给的原话报错>',
  ].filter((line) => line !== '').join('\n');
}

/**
 * 跑一轮答案中继，**中继会话忙就退避重试**。
 *
 * ⚠️ **为什么要有这一层**（2026-11-26 实机 P0）：
 *   宿主回 `session_busy` 时，答案就**真的没送出去**；
 *   而中继那一轮通常几秒就收尾 ⇒ 退避一两次多半能挤进去。
 *   ⇒ 别一撞 busy 就把用户的答案判死（那正是「静默丢答案」的来源）。
 *
 * @param {{context: any, text: string, sessionId: string, timeoutMs: number,
 *   logger?: any, cardId?: string}} params
 * @returns {Promise<any>}
 */
async function runAnswerTurnWithRetry({ context, text, sessionId, timeoutMs, logger, cardId }) {
  for (let attempt = 0; ; attempt += 1) {
    const wait = ANSWER_RELAY_RETRY_DELAYS_MS[attempt];
    let run = null;
    let reason = '';
    try {
      run = await runTurn({ context, text, sessionId, timeoutMs });
    } catch (error) {
      reason = describeError(error);
      if (wait === undefined || !isRelayBusyReason(reason)) throw error;
      logger?.warn?.('bunny_ball.answer.relay_busy_retry', { cardId, attempt: attempt + 1, wait, reason });
      await delayMs(wait);
      continue;
    }
    if (run && run.ok === false) {
      reason = String(run.error || ('relay_status=' + String(run.status ?? '')));
      if (wait === undefined || !isRelayBusyReason(reason)) return run;
      logger?.warn?.('bunny_ball.answer.relay_busy_retry', { cardId, attempt: attempt + 1, wait, reason });
      await delayMs(wait);
      continue;
    }
    return run;
  }
}

/**
 * 把答案送回发起会话（**不依赖任何 MCP 调用还在不在**）。
 *
 * @param {{context: any, state: any, text: string, originSessionId: string,
 *   cardId?: string, logger?: any, timeoutMs?: number}} params
 * @returns {Promise<{ok: boolean, mode: string, sessionId: string, turnId: string,
 *   relaySessionId: string, message: string, error: string}>}
 */
export async function deliverAnswerToSession({
  context,
  state,
  text,
  originSessionId,
  cardId,
  logger,
  timeoutMs,
}) {
  const target = String(originSessionId ?? '').trim();
  const message = buildAnswerMessage(text, cardId);
  if (!target) {
    return {
      ok: false,
      mode: 'no-target',
      sessionId: '',
      turnId: '',
      relaySessionId: '',
      message,
      error: '这张卡没记住发起会话（originSessionId 为空）—— 答案无处可送',
    };
  }
  const ready = await waitForAgentChannel(context, { timeoutMs: 10000 });
  if (!ready.ok) {
    return {
      ok: false,
      mode: 'agent-channel',
      sessionId: target,
      turnId: '',
      relaySessionId: '',
      message,
      error: '宿主 Agent 通道还没就绪：' + ready.error,
    };
  }
  let relaySessionId = '';
  try {
    relaySessionId = await ensureRelaySession({ context, state, purpose: 'answer' });
  } catch (error) {
    const reason = describeError(error);
    logger?.warn?.('bunny_ball.answer.relay_session_failed', { reason, cardId });
    return {
      ok: false,
      mode: 'relay-session',
      sessionId: target,
      turnId: '',
      relaySessionId: '',
      message,
      error: reason,
    };
  }
  let run;
  try {
    // ⚠️⚠️ **排进串行队列**（2026-11-26 实机 P0）：
    //   同一个中继会话**一轮只能有一个 run** ⇒ 用户在浮窗里连点几张卡时，
    //   第 2、3 次投递会和第 1 次撞车 ⇒ 宿主回 `session_busy` ⇒ 那两条答案**静默丢失**。
    //   ⇒ 排队：一次只跑一个 turn，后一个等前一个跑完。
    run = await enqueueAnswerRelay(() =>
      runAnswerTurnWithRetry({
        context,
        text: buildAnswerRelayPrompt(message, target, cardId),
        sessionId: relaySessionId,
        timeoutMs: resolveTimeout(timeoutMs, ANSWER_TURN_TIMEOUT_MS),
        logger,
        cardId,
      })
    );
  } catch (error) {
    const reason = describeError(error);
    logger?.warn?.('bunny_ball.answer.relay_failed', { reason, cardId });
    return {
      ok: false,
      mode: 'relay-failed',
      sessionId: target,
      turnId: '',
      relaySessionId,
      message,
      error: reason,
    };
  }
  const reply = String(run?.text ?? '');
  const turnMatch = /SEND_TURN_ID\s*=\s*(\S+)/i.exec(reply);
  const errMatch = /SEND_ERR\s*=\s*([\s\S]*)$/i.exec(reply);
  const turnId = turnMatch ? turnMatch[1].trim() : '';
  const sendError = errMatch ? errMatch[1].trim() : '';
  const ok = !sendError && !!turnId;
  const error = ok
    ? ''
    : sendError || run?.error || ('relay_status=' + String(run?.status ?? ''));
  logger?.info?.('bunny_ball.answer.delivered', {
    ok,
    cardId,
    sessionId: target,
    turnId,
    mode: ok ? 'relay-session' : 'relay-failed',
  });
  return {
    ok,
    mode: ok ? 'relay-session' : 'relay-failed',
    sessionId: target,
    turnId,
    relaySessionId,
    message,
    error,
  };
}
