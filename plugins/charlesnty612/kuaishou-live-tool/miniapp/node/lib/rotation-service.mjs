// 轮换的执行层：一次「拍」= 一次判断 + 最多一次真实讲解（或一次轮末结算）。
//
// 分工刻意做成这样：定时器与账号锁在编排层（domain），这里只负责「这一拍该做什么」。
// 好处是同一段逻辑既能被真实定时器驱动，也能被测试逐拍驱动，不需要真的等 15 秒。
//
// 每一拍的顺序不能调换：
//   1) 先确认直播流还在。流没了就停——不能靠重试把它等回来，那会在错误的
//      直播间里对错误的商品讲解。
//   2) 队列走完 -> 轮末结算（只做出单升级），再重算下一轮队列。
//   3) 没走完 -> 讲当前这件。被平台判「操作过于频繁」时游标不动，退避后重试同一件；
//      其它失败照常前进（失败项不重讲，与既有口径一致，避免一轮里同一件讲两次）。
import { readCart, explainItem, detectLiveStreamId } from './cart-service.mjs';
import { planSettlement } from './cart.mjs';
import { ROTATION_STATUS, STOP_REASON } from './rotation.mjs';

/** 一拍的动作结果分类。 */
export const STEP = Object.freeze({
  IDLE: 'idle',             // 不在运行态：什么都不做
  EXPLAINED: 'explained',   // 讲了一件（成功或失败都可能）
  TOO_FAST: 'too_fast',     // 被平台判为操作过于频繁（本次未生效）
  ROUND_END: 'round_end',   // 一轮走完，已做轮末结算并重算队列
  STOPPED: 'stopped',       // 本拍判定必须停下
});

const textOf = (v) => String(v ?? '').slice(0, 200);

/**
 * 执行一拍。
 *
 * 入参全部是依赖，便于替换：
 *   rotation    轮换状态机（rotation.mjs）
 *   client      平台客户端（onsale / waitOnSale / recordStart）
 *   throttle    讲解节流（同账号共享，保证两次 start 之间有最小间隔）
 *   upgrade     async ({ ids, sales }) => { upgraded, capped } —— 出单升级为固定
 *   fixedIds    () => number[] 当前固定区
 *   log         (kind, message, fields) => void
 */
export async function rotationStep({
  rotation, client, throttle = null, upgrade = null, fixedIds = () => [], log = () => {},
} = {}) {
  if (!rotation || rotation.status !== ROTATION_STATUS.RUNNING) {
    return { action: STEP.IDLE, stop: false, waitMs: 0 };
  }

  // ---- 1) 直播流还在吗 ----
  const probe = await detectLiveStreamId(client);
  if (rotation.status !== ROTATION_STATUS.RUNNING) return { action: STEP.IDLE, stop: false, waitMs: 0 };
  if (probe.id === null) {
    const reason = '没有读到当前直播间，轮换已停止：' + textOf(probe.reason || '可能已经下播或换了直播间');
    rotation.stop(STOP_REASON.NO_LIVE, reason);
    log('rotation_no_live', reason, {});
    return { action: STEP.STOPPED, stop: true, waitMs: 0, stopKind: STOP_REASON.NO_LIVE, message: reason };
  }
  if (rotation.liveStreamId !== null && rotation.liveStreamId !== probe.id) {
    const reason = '直播间已变（本场 ' + rotation.liveStreamId + ' → 现在 ' + probe.id + '），已停止轮换，'
      + '避免把货讲到另一场去；确认开播后重新点「探测直播间」再开始';
    rotation.stop(STOP_REASON.NO_LIVE, reason);
    log('rotation_live_changed', reason, {});
    return { action: STEP.STOPPED, stop: true, waitMs: 0, stopKind: STOP_REASON.NO_LIVE, message: reason };
  }
  if (rotation.liveStreamId === null) rotation.attachLive(probe.id);
  const liveStreamId = probe.id;

  // ---- 2) 队列走完 -> 轮末结算 + 重算队列 ----
  if (rotation.current() === null) {
    const fresh = await readCart(client);
    if (rotation.status !== ROTATION_STATUS.RUNNING) return { action: STEP.IDLE, stop: false, waitMs: 0 };
    if (!fresh.ok) {
      const reason = '轮末读小黄车失败，已停止轮换（读不到车就不动账）：' + textOf(fresh.reason);
      rotation.stop(STOP_REASON.CART_UNREADABLE, reason);
      log('rotation_cart_unreadable', reason, {});
      return { action: STEP.STOPPED, stop: true, waitMs: 0, stopKind: STOP_REASON.CART_UNREADABLE, message: reason };
    }
    // 出单升级：判据完全交给 planSettlement —— 只有「读到确凿成交 > 0」才升级，
    // 读不到（null）既不算出单，也不当作没出单去做任何降级。
    const plan = planSettlement({
      onCarIds: fresh.ids, sales: fresh.sales, fixedIds: fixedIds(),
    });
    let upgraded = 0;
    let capped = false;
    if (plan.upgrade.length && typeof upgrade === 'function') {
      const up = await upgrade({ ids: plan.upgrade, sales: fresh.sales });
      upgraded = Number(up?.upgraded) || 0;
      capped = Boolean(up?.capped);
      // 只有真的写进固定区的才算「已出单升级」：固定区满了的时候，
      // 把没写成功的也列出来会让用户以为它们已经常驻了。
      const done = Array.isArray(up?.ids) && up.ids.length ? up.ids : plan.upgrade.slice(0, upgraded);
      if (upgraded) rotation.markUpgraded(done);
      log('rotation_upgrade',
        '轮末结算：出单升级固定 ' + upgraded + ' 件' + (capped ? '（固定区已满，其余未升级）' : ''),
        { upgrade: plan.upgrade.length, upgraded, capped });
    }
    if (plan.unknown.length) {
      // 只留痕、不动手：读不到成交时既不升级也不降级，这是本阶段的硬口径。
      log('rotation_unknown_sales',
        '有 ' + plan.unknown.length + ' 件成交读不到（未升级、未换下）', { count: plan.unknown.length });
    }
    const built = rotation.beginRound({ curIds: fresh.ids });
    if (built.reason === 'empty') {
      const reason = '车上没有可讲解的商品，轮换已停止：先上车再开始';
      rotation.stop(STOP_REASON.EMPTY_CART, reason);
      log('rotation_empty_cart', reason, {});
      return { action: STEP.STOPPED, stop: true, waitMs: 0, stopKind: STOP_REASON.EMPTY_CART, message: reason };
    }
    const waitMs = rotation.nextWaitMs();
    log('rotation_round', '第 ' + built.roundNo + ' 轮开始：队列 ' + built.queue.length
      + ' 个，从第 ' + (built.idx + 1) + ' 个开始（升级固定 ' + upgraded + ' 件）',
    { round: built.roundNo, queue: built.queue.length, idx: built.idx, upgraded });
    return {
      action: STEP.ROUND_END, stop: false, waitMs, upgraded, roundNo: built.roundNo,
      message: built.note || '',
    };
  }

  // ---- 3) 讲当前这件 ----
  const itemId = rotation.current();
  rotation.markCurrent(itemId);
  const out = await explainItem({
    client, liveStreamId, itemId, throttle,
    // 退避交给轮换自己按「拍」推进（见下）；这里不让讲解内部再 sleep 重试，
    // 否则一次限频会把整拍阻塞十几秒，别的事情都排在它后面。
    retryOnTooFast: false,
  });

  if (out.kind === 'tooFast') {
    // 请求被平台拒绝 = 这次讲解没有生效。游标不动，退避后重试同一件。
    rotation.recordExplain({ itemId, ok: false, kind: 'tooFast', advance: false });
    log('rotation_too_fast', '平台判定讲解过快（' + textOf(out.text) + '）：退避后重试同一件',
      { streak: rotation.view().tooFastStreak });
    if (rotation.tooFastExhausted()) {
      const reason = '连续 ' + rotation.view().tooFastStreak + ' 次被平台判为「操作过于频繁」，已暂停轮换：'
        + '请降低讲解频率或稍后再继续，不要连续硬撞平台限流';
      rotation.pause(reason);
      log('rotation_too_fast_pause', reason, {});
      return { action: STEP.STOPPED, stop: true, waitMs: 0, stopKind: STOP_REASON.TOO_FAST, message: reason };
    }
    const waitMs = rotation.nextWaitMs();
    return { action: STEP.TOO_FAST, stop: false, waitMs, itemId, message: textOf(out.text) };
  }

  rotation.recordExplain({ itemId, ok: Boolean(out.ok), kind: out.kind || (out.ok ? 'success' : 'failure'), advance: true });
  const waitMs = rotation.nextWaitMs();
  log(out.ok ? 'rotation_explain' : 'rotation_explain_failed',
    (out.ok ? '已讲解 ' : '讲解未成功，跳过这件：') + itemId + (out.ok ? '' : '（' + textOf(out.text) + '）'),
    { item: itemId, kind: out.kind, round: rotation.view().roundNo });
  return {
    action: STEP.EXPLAINED, stop: false, waitMs, itemId, ok: Boolean(out.ok), kind: out.kind,
    message: out.ok ? '' : textOf(out.text),
  };
}
