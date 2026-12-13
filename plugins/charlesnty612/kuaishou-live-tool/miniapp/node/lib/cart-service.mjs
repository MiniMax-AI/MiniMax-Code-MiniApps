// 小黄车服务层：读车、上车、下车、讲解。
//
// 三条平台事实决定了这里的每个分支，改动前请先读一遍：
//
// 1) **写车非幂等**。cart_modify 超时/5xx 不等于平台没执行。所以：
//    - 失败时**绝不**自动再发一次 cart_modify；
//    - 唯一允许的收敛手段是**只读回查**（再读一次 onsale），按平台实际状态判定到底
//      生效没有；连回查都读不出来时，结论是「不知道」，而不是「失败」。
//    回查结论与本地原视图的关系：不知道时**保留本地原视图**（不把车判空），
//    也不谎报成功（那会把没上车的商品记成已上车，等于丢单）。
//
// 2) **快照过期要分级**。「已产生变更」/「请刷新」说明我们提交的车上快照与平台
//    不一致（讲解切换瞬间平台会瞬态变动）。这类失败允许做**一次**「重读快照 + 重试
//    同一个写」；连续多轮都发生且刷新也失败，才升级为「直播间/会话可能已失效」。
//    注意这不是「重放」：重试用的是**刚读回来的新快照**，目标状态与第一次不同。
//    单层限制（retried 标记）保证不会无限递归。
//
// 3) **讲解有覆盖语义 + 两条硬限制**。同品重复 start 返回 21（它已经在讲，视为成功、
//    不再重试）；两次 start 间隔不足会撞 120103005（必须退避一次再试，仍失败就跳过）。
import {
  CART_READ, CART_OP, CODE_ALREADY_EXPLAINING, CODE_EXPLAIN_TOO_FREQUENT,
  EXPLAIN_MIN_INTERVAL_MS,
  parseOnsale, explainingItemId, liveStreamIdFrom, cartErrorText, isSnapshotStale,
  isCapacityFull, parseNotOnShelfIds, classifyExplain, recomputeCartRetryTarget,
} from './cart.mjs';
import { isOk } from './result.mjs';
import {
  RECHECK, CART_WRITE, recheckCartWith, classifyWriteFailure as classifyWriteFailureShared,
  createExplainThrottle as createExplainThrottleShared,
  createSnapshotTracker as createSnapshotTrackerShared, remainingAfter as remainingAfterShared,
} from './shared/cart-outcome.mjs';

export { RECHECK, CART_WRITE };

const defaultSleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

/**
 * 读当前车上商品与成交件数。
 *
 * 返回 { ok, ids, sales, dupCount, reason }。ok=false 时**调用方必须整轮跳过**：
 * 把读失败当空车会让上层把已经在车上的商品再补一遍（风控面与丢单面同时被打开）。
 */
export async function readCart(client) {
  const res = await client.onsale();
  if (!isOk(res)) {
    return {
      ok: false, ids: [], sales: {}, dupCount: 0,
      reason: String(res.error?.message || '读小黄车失败（接口未成功）'),
      code: res.error?.code || null,
    };
  }
  const parsed = parseOnsale(res.value);
  return { ...parsed, code: parsed.ok ? null : 'CART_STRUCT', };
}

/**
 * 写车（ADD / REMOVE / MOVE）。一次调用 = 最多一次真实写入（快照过期时允许一次
 * 「重读快照后重试」，且只允许一层）。
 *
 * 返回：
 *   outcome   ok | failed | unknown
 *   errText   平台给的失败文案（ok 时为空）
 *   curIds    操作后车上快照（读不到时回退为传入的 afterIds / beforeIds）
 *   events    日志事件
 *   capacityFull / notOnShelf  供调用方做汇总与本地淘汰
 *   writeCalls 实际发出的写请求次数（用于测试守住「不重放」）
 */
export async function writeCart({
  client, liveStreamId, opType, beforeIds, afterIds, sleep = defaultSleep, log = () => {},
} = {}) {
  const events = [];
  let writeCalls = 0;
  let before = (Array.isArray(beforeIds) ? beforeIds : []).map(Number).filter(Number.isSafeInteger);
  const after = (Array.isArray(afterIds) ? afterIds : []).map(Number).filter(Number.isSafeInteger);
  // P0-1：首次快照与目标永久保留；重试只按新快照重算目标，绝不沿用旧 after。
  const origBefore = before.slice();
  let currentAfter = after.slice();

  // 结果车况由共享助手统一算（REMOVE 的 afterIds 是待删列表，不能当结果）。
  const remainingAfter = (snapshot, targetAfter) => remainingAfterShared(opType, snapshot, targetAfter);

  const send = async (snapshot, targetAfter) => {
    writeCalls += 1;
    try {
      return await client.cartModify({ liveStreamId, opType, beforeIds: snapshot, afterIds: targetAfter });
    } catch (e) {
      // 替身抛异常也按「没拿到确认」处理，与 Result 失败同路。
      return { ok: false, error: { code: 'NETWORK_ERROR', message: String(e?.message || e) } };
    }
  };

  const res = await send(before, currentAfter);
  if (isOk(res)) {
    const body = res.value;
    const err = cartErrorText(body);
    if (!err && (Number(body?.result) === 1 || body?.result === '1')) {
      events.push({ kind: 'ok', detail: '' });
      return { outcome: CART_WRITE.OK, errText: '', curIds: remainingAfter(before, currentAfter), events, writeCalls, capacityFull: false, notOnShelf: [] };
    }
    if (err) {
      // 快照过期：允许重读快照后重试**一次**（用的是新快照，不是重放旧请求）。
      if (isSnapshotStale(err)) {
        const fresh = await readCart(client);
        if (!fresh.ok) {
          events.push({ kind: 'snapshot_stale_read_failed', detail: err });
          return {
            outcome: CART_WRITE.FAILED, errText: err, curIds: before, events,
            writeCalls, capacityFull: false, notOnShelf: [], snapshotStale: true, staleRefreshFailed: true,
          };
        }
        // P0-1：按新快照重算目标；noop=目标已达成不再写，abort=成员已变放弃重试。
        const plan = recomputeCartRetryTarget({ opType, origBefore, origAfter: after, freshIds: fresh.ids });
        if (plan.action === 'noop') {
          events.push({ kind: 'snapshot_stale_already_achieved', detail: plan.reason });
          return { outcome: CART_WRITE.OK, errText: '', curIds: fresh.ids, events, writeCalls, capacityFull: false, notOnShelf: [] };
        }
        if (plan.action === 'abort') {
          events.push({ kind: 'snapshot_stale_abort', detail: plan.reason });
          return { outcome: CART_WRITE.FAILED, errText: plan.reason, curIds: fresh.ids, events, writeCalls, capacityFull: false, notOnShelf: [], snapshotStale: true };
        }
        events.push({ kind: 'snapshot_stale_retry', detail: '重读快照 ' + fresh.ids.length + ' 项后重试一次' });
        before = fresh.ids;
        currentAfter = plan.afterIds;
        const retry = await send(before, currentAfter);
        if (!isOk(retry)) {
          const c = classifyWriteFailure(retry.error);
          // 明确拒绝直接失败；其余（超时/未知）只读回查，绝不把非幂等写当没发生再发一次。
          if (c.outcome !== CART_WRITE.FAILED) {
            const verdict = await recheckCart(client, { opType, beforeIds: before, afterIds: currentAfter });
            events.push({ kind: 'recheck', detail: verdict.verdict });
            return {
              outcome: verdict.verdict === RECHECK.ACHIEVED ? CART_WRITE.OK
                : (verdict.verdict === RECHECK.NOT_ACHIEVED ? CART_WRITE.FAILED : CART_WRITE.UNKNOWN),
              errText: verdict.verdict === RECHECK.ACHIEVED ? '' : verdict.detail, curIds: verdict.curIds || before,
              events, writeCalls, capacityFull: false, notOnShelf: [], sessionInvalid: c.sessionInvalid,
            };
          }
          return { outcome: c.outcome, errText: c.errText, curIds: before, events, writeCalls, capacityFull: false, notOnShelf: [], sessionInvalid: c.sessionInvalid };
        }
        const retryBody = retry.value;
        const retryErr = cartErrorText(retryBody);
        if (retryErr) {
          return {
            outcome: CART_WRITE.FAILED, errText: retryErr, curIds: before, events, writeCalls,
            capacityFull: isCapacityFull(retryErr), notOnShelf: parseNotOnShelfIds(retryErr),
            snapshotStale: isSnapshotStale(retryErr),
          };
        }
        // 成功但没有明确 result=1：只读回查确认，不能凭「没报错」就当写成功。
        if (!(Number(retryBody?.result) === 1 || retryBody?.result === '1')) {
          const verdict = await recheckCart(client, { opType, beforeIds: before, afterIds: currentAfter });
          events.push({ kind: 'recheck', detail: verdict.verdict });
          return {
            outcome: verdict.verdict === RECHECK.ACHIEVED ? CART_WRITE.OK
              : (verdict.verdict === RECHECK.NOT_ACHIEVED ? CART_WRITE.FAILED : CART_WRITE.UNKNOWN),
            // P2-4：回查 UNKNOWN/NOT_ACHIEVED 时 curIds 用写前真实快照，
            // 不猜写后预测态（平台可能已生效，猜预测态会和实际车况对不上）。
            errText: verdict.verdict === RECHECK.ACHIEVED ? '' : verdict.detail,
            curIds: verdict.curIds || (verdict.verdict === RECHECK.ACHIEVED ? remainingAfter(before, currentAfter) : before),
            events, writeCalls, capacityFull: false, notOnShelf: [],
          };
        }
        events.push({ kind: 'ok_after_retry', detail: '' });
        return { outcome: CART_WRITE.OK, errText: '', curIds: remainingAfter(before, currentAfter), events, writeCalls, capacityFull: false, notOnShelf: [] };
      }
      events.push({ kind: 'failed', detail: err });
      return {
        outcome: CART_WRITE.FAILED, errText: err, curIds: before, events, writeCalls,
        capacityFull: isCapacityFull(err), notOnShelf: parseNotOnShelfIds(err),
      };
    }
    // 没有 error_msg 但 result 也不是 1：平台没给明确结论。
    events.push({ kind: 'unknown', detail: '平台没有给出明确结果' });
    const verdict = await recheckCart(client, { opType, beforeIds: before, afterIds: currentAfter });
    events.push({ kind: 'recheck', detail: verdict.verdict });
    return {
      outcome: verdict.verdict === RECHECK.ACHIEVED ? CART_WRITE.OK
        : (verdict.verdict === RECHECK.NOT_ACHIEVED ? CART_WRITE.FAILED : CART_WRITE.UNKNOWN),
      errText: verdict.verdict === RECHECK.ACHIEVED ? '' : verdict.detail, curIds: verdict.curIds || before, events, writeCalls,
      capacityFull: false, notOnShelf: [],
    };
  }

  // 没拿到平台确认（超时 / 断连 / 5xx / 限流）：只读回查，绝不重发写请求。
  const c = classifyWriteFailure(res.error);
  events.push({ kind: 'no_confirmation', detail: c.errText });
  if (c.outcome === CART_WRITE.FAILED) {
    return {
      outcome: CART_WRITE.FAILED, errText: c.errText, curIds: before, events, writeCalls,
      capacityFull: false, notOnShelf: [], sessionInvalid: c.sessionInvalid,
    };
  }
  // P1-13：平台明确拒绝（401/403/429/4xx/SESSION_INVALID/BAD_REQUEST）时
  // 不该再只读回查——白撞失效账号，且可能把明确失败误判成 UNKNOWN/OK。
  // 与上面快照重试分支（:135）同口径；sessionInvalid 如实透传。
  const verdict = await recheckCart(client, { opType, beforeIds: before, afterIds: currentAfter });
  events.push({ kind: 'recheck', detail: verdict.verdict });
  if (verdict.verdict === RECHECK.ACHIEVED) {
    return { outcome: CART_WRITE.OK, errText: '', curIds: verdict.curIds || remainingAfter(before, currentAfter), events, writeCalls, capacityFull: false, notOnShelf: [] };
  }
  if (verdict.verdict === RECHECK.NOT_ACHIEVED) {
    return {
      outcome: CART_WRITE.FAILED, errText: c.errText, curIds: verdict.curIds || before, events, writeCalls,
      capacityFull: false, notOnShelf: [], sessionInvalid: c.sessionInvalid,
    };
  }
  return {
    outcome: CART_WRITE.UNKNOWN, errText: c.errText, curIds: before, events, writeCalls,
    capacityFull: false, notOnShelf: [], sessionInvalid: c.sessionInvalid,
  };
}

/** 把一次写失败归类成 outcome（实现见 shared/cart-outcome.mjs）。 */
export const classifyWriteFailure = classifyWriteFailureShared;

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
export function recheckCart(client, options = {}) {
  return recheckCartWith(readCart, client, options);
}

/**
 * 上车：把 ids 里还不在车上的追加到车尾（保序去重）。
 *
 * 请求语义：itemIds = 操作前完整快照；opItemIds = 操作后目标全量。
 * 只加「不在车上」的，重复点「上车」不会把同一件挂两次。
 */
export async function addToCart({ client, liveStreamId, ids = [], sleep = defaultSleep, log = () => {} } = {}) {
  const events = [];
  const fresh = await readCart(client);
  if (!fresh.ok) {
    return {
      outcome: CART_WRITE.FAILED, added: 0, ids: [], events,
      errText: '读车失败，本轮不上车：' + fresh.reason, writeCalls: 0, readFailed: true,
    };
  }
  const cur = fresh.ids;
  const onCar = new Set(cur);
  const wanted = [];
  for (const raw of ids) {
    const id = Number(raw);
    if (!Number.isSafeInteger(id)) continue;
    if (onCar.has(id) || wanted.includes(id)) continue;
    wanted.push(id);
  }
  if (!wanted.length) {
    return { outcome: CART_WRITE.OK, added: 0, ids: cur, events: [{ kind: 'noop', detail: '都已在车上' }], errText: '', writeCalls: 0 };
  }
  const target = cur.concat(wanted);
  const out = await writeCart({ client, liveStreamId, opType: CART_OP.ADD, beforeIds: cur, afterIds: target, sleep, log });
  return {
    outcome: out.outcome, added: out.outcome === CART_WRITE.OK ? wanted.length : 0,
    ids: out.curIds || cur, events: events.concat(out.events), errText: out.errText,
    writeCalls: out.writeCalls, curIdsBefore: cur, wanted,
    capacityFull: out.capacityFull, notOnShelf: out.notOnShelf,
    snapshotStale: out.snapshotStale, staleRefreshFailed: out.staleRefreshFailed,
    sessionInvalid: out.sessionInvalid,
  };
}

/**
 * 下车：把 ids 从车上移除。
 *
 * 请求语义：itemIds = 操作前完整快照；opItemIds = 本次要下车的列表。
 * 不在车上的 id 直接忽略（平台会把它当成「操作后仍有这个 id」而报快照不一致）。
 */
export async function removeFromCart({ client, liveStreamId, ids = [], sleep = defaultSleep, log = () => {} } = {}) {
  const fresh = await readCart(client);
  if (!fresh.ok) {
    return {
      outcome: CART_WRITE.FAILED, removed: 0, ids: [], events: [],
      errText: '读车失败，本轮不下车：' + fresh.reason, writeCalls: 0, readFailed: true,
    };
  }
  const cur = fresh.ids;
  const onCar = new Set(cur);
  const wanted = [];
  for (const raw of ids) {
    const id = Number(raw);
    if (!Number.isSafeInteger(id)) continue;
    if (!onCar.has(id) || wanted.includes(id)) continue;
    wanted.push(id);
  }
  if (!wanted.length) {
    return { outcome: CART_WRITE.OK, removed: 0, ids: cur, events: [{ kind: 'noop', detail: '都不在车上' }], errText: '', writeCalls: 0 };
  }
  const out = await writeCart({ client, liveStreamId, opType: CART_OP.REMOVE, beforeIds: cur, afterIds: wanted, sleep, log });
  // 结果车况由 writeCart 统一算（REMOVE 的 afterIds 是待删列表，不能当结果）。
  return {
    outcome: out.outcome, removed: out.outcome === CART_WRITE.OK ? wanted.length : 0,
    ids: out.curIds || cur, events: out.events, errText: out.errText,
    writeCalls: out.writeCalls, curIdsBefore: cur, wanted,
    snapshotStale: out.snapshotStale, staleRefreshFailed: out.staleRefreshFailed,
    sessionInvalid: out.sessionInvalid,
  };
}

/**
 * 开始讲解（覆盖语义：对下一个商品直接 start，不需要先结束上一个）。
 *
 * 平台限制（本轮硬要求，原样保留）：
 *   - 同品重复 start 返回 21 -> 视为「已在讲解中」，**成功**，不重试；
 *   - 两次 start 间隔 < 2.5 秒 -> 120103005；这里先按「距上次发送的间隔」补齐等待，
 *     万一仍撞上就按平台事实退避一次再试，再失败则跳过本商品（不硬撞）。
 *
 * 节流状态放在调用方传入的 throttle 上（同账号共享一个），不是每次 new 一个：
 * 否则两个入口各自算出 wait≈0，间隔看起来配了、实际没生效。
 */
export function createExplainThrottle({ minIntervalMs = EXPLAIN_MIN_INTERVAL_MS, now = () => Date.now(), sleep = defaultSleep } = {}) {
  return createExplainThrottleShared({ minIntervalMs, now, sleep });
}

export async function explainItem({
  client, liveStreamId, itemId, throttle = null, backoffMs = 10000, sleep = defaultSleep, retryOnTooFast = true,
} = {}) {
  const events = [];
  const item = Number(itemId);
  if (!Number.isSafeInteger(item) || item <= 0) {
    return { ok: false, kind: 'failure', itemId: null, events, text: '商品 ID 不可用，未发讲解请求' };
  }
  const send = async () => {
    if (throttle) await throttle.waitReady();
    const res = await client.recordStart({ liveStreamId, itemId: item });
    if (throttle) throttle.markSent();
    return res;
  };

  let res = await send();
  if (!isOk(res)) {
    const code = res.error?.code;
    const status = Number(res.error?.extra?.status);
    if (code === 'INDETERMINATE_WRITE') {
      // 讲解是非幂等写：没拿到确认时不重发。只读回查「当前正在讲的是不是它」。
      const now = await currentExplaining(client);
      if (now === item) {
        events.push({ kind: 'recheck_achieved', detail: '回查后确认正在讲解' });
        return { ok: true, kind: 'success', itemId: item, events, text: '', rechecked: true };
      }
      events.push({ kind: 'unknown', detail: String(res.error?.message || '') });
      return { ok: false, kind: 'unknown', itemId: item, events, text: String(res.error?.message || '讲解结果未知') };
    }
    if (code === 'HTTP_ERROR' && Number.isFinite(status) && status >= 400 && status < 500) {
      return { ok: false, kind: 'failure', itemId: item, events, text: String(res.error?.message || '平台拒绝讲解请求') };
    }
    return { ok: false, kind: 'failure', itemId: item, events, text: String(res.error?.message || '讲解请求失败') };
  }

  let verdict = classifyExplain(res.value);
  if (verdict.kind === 'success' || verdict.kind === 'already') {
    return { ok: true, kind: verdict.kind, itemId: item, events, text: verdict.text || '' };
  }

  if (verdict.kind === 'tooFast' && retryOnTooFast) {
    // 平台明确说「太快」= 这次讲解**没有生效**（请求被拒），退避后重试一次是安全的。
    events.push({ kind: 'too_fast', detail: verdict.text });
    await sleep(Math.max(Number(backoffMs) || 0, EXPLAIN_MIN_INTERVAL_MS));
    res = await send();
    if (!isOk(res)) {
      // P1-17：retry 是第二次非幂等写，没拿到确认时可能已经生效。
      // 与首发 INDETERMINATE 同口径：只读回查当前讲解项，命中即成功，
      // 不把「可能已生效」一律判 failure（那会让轮换重复选同一件再 start）。
      if (res.error?.code === 'INDETERMINATE_WRITE') {
        const now = await currentExplaining(client);
        if (now === item) {
          events.push({ kind: 'recheck_achieved', detail: '回查后确认正在讲解' });
          return { ok: true, kind: 'success', itemId: item, events, text: '', rechecked: true };
        }
        events.push({ kind: 'unknown', detail: String(res.error?.message || '') });
        return { ok: false, kind: 'unknown', itemId: item, events, text: String(res.error?.message || '退避后仍未知') };
      }
      return { ok: false, kind: 'failure', itemId: item, events, text: String(res.error?.message || '退避后仍失败') };
    }
    verdict = classifyExplain(res.value);
    if (verdict.kind === 'success' || verdict.kind === 'already') {
      events.push({ kind: 'ok_after_backoff', detail: verdict.text || '' });
      return { ok: true, kind: verdict.kind, itemId: item, events, text: verdict.text || '', retried: true };
    }
    events.push({ kind: 'too_fast_giveup', detail: verdict.text });
    return { ok: false, kind: verdict.kind, itemId: item, events, text: verdict.text };
  }

  return { ok: false, kind: verdict.kind, itemId: item, events, text: verdict.text };
}

/** 读「当前正在讲解的商品」。读不到返回 null（只用于显示与回查，不作为写依据）。 */
export async function currentExplaining(client) {
  const res = await client.waitOnSale();
  if (!isOk(res)) return null;
  return explainingItemId(res.value);
}

/** 探测当前直播间 ID。读不到返回 null，由调用方给出可读提示（绝不硬编码默认值）。 */
export async function detectLiveStreamId(client) {
  const res = await client.waitOnSale();
  if (!isOk(res)) {
    return { id: null, reason: String(res.error?.message || '探测直播间失败') };
  }
  const id = liveStreamIdFrom(res.value);
  return {
    id,
    reason: id === null ? '没有读到当前直播间：请确认直播已经开播（开播后平台有几十秒延迟），并确认选的是正在开播的那个账号' : null,
  };
}

/**
 * 快照过期失败计数器：连续多少轮「快照过期且刷新失败」。
 *
 * 用途只有一个——达到阈值时把结论升级为「直播间或登录态可能已失效」，
 * 提示用户重新扫码/换直播间，而不是让写车在一整场里无声地全部失败。
 * 单轮瞬态（刷新重试成功）不计数。
 */
export function createSnapshotTracker({ threshold } = {}) {
  return createSnapshotTrackerShared({ threshold });
}

export { CART_READ, CODE_ALREADY_EXPLAINING, CODE_EXPLAIN_TOO_FREQUENT, EXPLAIN_MIN_INTERVAL_MS };
