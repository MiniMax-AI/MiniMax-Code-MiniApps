// 加货架的服务层：把一次 save 收口成「成功 / 失败 / 不知道」三态，并且在
// 「不知道」时**不发任何补偿写**。
//
// 这一层的判断依据只有一条：平台有没有明确说成功或失败。
//   - 明确成功   -> success，结束
//   - 明确失败 + 有确认触发条件 -> 发一次 ignore（标记已确认）+ 重发一次同样的 save
//   - 明确失败 + 无确认条件     -> failure（普通业务失败 / 需手动授权）
//   - 没有明确结果（字段缺失、空响应、超时） -> unknown，只读返回
//
// 为什么不把 unknown 当 failure：failure 的语义是「平台明确拒绝，可以换个条件再试」。
// 如果上层按 failure 处理，很自然的动作就是再发一次 save —— 而这次 save 是一次真实
// 写入。平台其实已经收到并可能已经上架了，这一发就是重复写。
import {
  SHELF_STATE, classifyFirstSave, classifySecondSave,
} from './shelf.mjs';
import { ERROR_CODES } from './ks-errors.mjs';
import { isOk } from './result.mjs';

/** 一次加货架最多发几个写请求（首次 save + 确认后 save）。用于测试守住「不重放」。 */
export const SHELF_MAX_WRITE_CALLS = 2;

/**
 * 把一次平台调用失败（Result.error）归类成三态。
 *
 * 关键分界：**HTTP 4xx 是平台明确拒绝**（请求没有落地）⇒ failure；
 * 超时 / 断连 / 5xx **不能说明平台没执行** ⇒ unknown。把它们混在一起，
 * 就成了「超时后自动再发一次写」。
 */
export function classifyCallError(error) {
  const code = error?.code || '';
  const status = Number(error?.extra?.status);
  if (code === ERROR_CODES.SESSION_INVALID) {
    return { state: SHELF_STATE.FAILURE, sessionInvalid: true, detail: String(error?.message || '登录态已失效') };
  }
  // 429 是「平台拒绝受理（限流）」，请求没有落地，可以判失败并稍后再试；
  // 它和超时/5xx 不是一类：后者无法说明平台到底执行没有。
  if (code === ERROR_CODES.RATE_LIMITED || code === 'BAD_REQUEST') {
    return { state: SHELF_STATE.FAILURE, sessionInvalid: false, detail: String(error?.message || '请求参数无效或被限流') };
  }
  if (code === ERROR_CODES.HTTP_ERROR && Number.isFinite(status) && status >= 400 && status < 500 && status !== 429) {
    return { state: SHELF_STATE.FAILURE, sessionInvalid: false, detail: String(error?.message || '平台拒绝请求') };
  }
  // 其它一律「不知道」：超时、断连、5xx、限流（429 可能在重试窗口里已经落地）。
  return {
    state: SHELF_STATE.UNKNOWN, sessionInvalid: false,
    detail: '写请求没有得到平台确认（' + String(error?.message || code || '未知原因').slice(0, 120) + '），平台可能已经上架',
  };
}

/**
 * 对单个商品执行「加货架」。
 *
 * 返回（不再包 Result，因为三态本身就是业务值）：
 *   state        success | failure | unknown
 *   detail       失败/未知的可读原因
 *   remind       需要确认时的弹窗文案（仅用于显示，用户已经不需要手点）
 *   authRequired 是否属于「需手动授权」
 *   writeCalls   本次实际发出的写请求数（1 或 2）；unknown 时恒为 1
 *   events       给日志用的事件（按发生顺序）
 */
export async function applyShelfOne({
  client, relItemId, distributeItemId, commissionId = null, sellerName = '', matchId = '',
} = {}) {
  const events = [];
  const rel = String(relItemId ?? '').trim();
  const dist = String(distributeItemId ?? '').trim();
  if (!rel || !dist) {
    return {
      state: SHELF_STATE.FAILURE, detail: !rel ? '商品 ID 为空，未发请求' : '分销商品 ID 为空，未发请求', remind: '',
      authRequired: false, writeCalls: 0, events,
    };
  }

  let first = await client.saveShelfItem({ relItemId: rel, distributeItemId, commissionId, sellerName, matchId });
  if (!isOk(first)) {
    const c = classifyCallError(first.error);
    events.push({ kind: c.state === SHELF_STATE.UNKNOWN ? 'unknown' : 'rejected', detail: c.detail });
    return {
      state: c.state, detail: c.detail, remind: '', authRequired: false,
      writeCalls: 1, sessionInvalid: c.sessionInvalid, events,
    };
  }

  const verdict = classifyFirstSave(first.value);
  if (verdict.state !== 'confirm') {
    events.push({ kind: verdict.state, detail: verdict.detail, remind: verdict.remind });
    return {
      state: verdict.state, detail: verdict.detail, remind: verdict.remind,
      authRequired: verdict.authRequired, writeCalls: 1, sessionInvalid: false, events,
    };
  }

  // 需要二次确认：平台要的是「把这类提醒标记为已确认，再发一次同样的请求」。
  // ignore 失败不改变结论——按第一次的判定走，绝不因此再发一次 save。
  events.push({ kind: 'confirm', detail: verdict.remind });
  const ignored = await client.ignoreShelfRemind({ relItemId: rel, remindType: verdict.remindType });
  if (!isOk(ignored)) {
    // 平台已明确 pickSuccess=false 且要求确认；确认没做成、第二次 save 未发出
    // ⇒ 确定未上架，按 FAILURE（可重试），不能打成 UNKNOWN 永久踢出自动链路。
    const c = classifyCallError(ignored.error);
    events.push({ kind: 'confirm_failed', detail: c.detail });
    return {
      state: SHELF_STATE.FAILURE,
      detail: '平台要求确认，但确认没有成功（' + String(ignored.error?.message || '未知原因').slice(0, 100)
        + '），未再发写请求；确定未上架',
      remind: verdict.remind, authRequired: false, writeCalls: 1, sessionInvalid: c.sessionInvalid, events,
    };
  }

  const second = await client.saveShelfItem({ relItemId: rel, distributeItemId, commissionId, sellerName, matchId });
  if (!isOk(second)) {
    const c = classifyCallError(second.error);
    events.push({ kind: 'confirm_write_' + c.state, detail: c.detail });
    return {
      state: c.state, detail: c.detail, remind: verdict.remind,
      authRequired: false, writeCalls: 2, sessionInvalid: c.sessionInvalid, events,
    };
  }

  const secondVerdict = classifySecondSave(second.value);
  events.push({ kind: secondVerdict.state, detail: secondVerdict.detail, remind: secondVerdict.remind });
  return {
    state: secondVerdict.state, detail: secondVerdict.detail, remind: secondVerdict.remind,
    authRequired: secondVerdict.authRequired, writeCalls: 2, sessionInvalid: false, events,
  };
}

/** 三态在界面/日志里的中文说法。口径必须一致，别各处自己写一份。 */
export const SHELF_STATE_TEXT = Object.freeze({
  [SHELF_STATE.SUCCESS]: '已上货架',
  [SHELF_STATE.FAILURE]: '上货架失败',
  [SHELF_STATE.UNKNOWN]: '结果未知（未重发）',
});
