// 整批换车的执行层：一步 = 「REMOVE 一批 → 配对的 ADD 一批」，结果写回游标。
//
// 这一层只做一件事：把判定层算出的「这一步写什么」发出去，并把结果如实转成
// 新的游标。它不碰磁盘、不排定时器、不决定任务生命周期（那些属于长驻任务层）。
//
// 四条不能让步的口径：
//
//  1) **绝不重放写请求**。写车是非幂等的：同一条 ADD 发两次就是多挂一次。
//     所以这里只有两种「再发一次」的情形，且都不是重放：
//       - 平台**明确拒绝**容量满（请求没有落地）时，用**更小的批**重试——
//         目标与第一次不同，且每次严格变小直到最小批；
//       - 快照过期（平台说「已产生变更」）的收敛在既有的写车原语里，用的是
//         刚读回来的新快照重发同一目标（旧快照必然被判失败）。
//     超时 / 断连 / 5xx / 结果不明：一律只做**只读回查**（写车原语内部完成），
//     回查不到就记「结果未知」并停住，不重发。
//
//  2) **REMOVE 成功就必须发配对的 ADD**。下车之后不发上车，就是单边净减；
//     即使用户在这一瞬间点了停止，也要先把配对的上车发出去，再在下个入口停。
//
//  3) **每批成功后读一次车**，以平台为准更新车上快照。读不到就退回内存推算，
//     并在日志里写明「回退内存」——把读失败当空车是另一个方向的错（会把
//     已经在车上的商品再补一遍）。
//
//  4) **中途失败就停在中间态**。已下车的记已下车，已上车的记已上车，
//     失败的那批记失败与本层的原因；不做「回滚式乱补」（那是又一批非幂等写）。
import {
  CART_OP, isCapacityFull,
} from './cart.mjs';
import { CART_WRITE, readCart as readCartImpl, writeCart as writeCartImpl } from './cart-service.mjs';
import {
  REBATCH_OUTCOME, REBATCH_REASON_TEXT, advanceRebatch, failureOf, nextCapacityBatch,
  planRebatchStep, rebatchProgress, stopVerdict, toIdList, unpairedIds,
} from './rebatch.mjs';
import { waitSlice } from './collection-service.mjs';
import {
  removeFailedText, addFailedText, stoppedAt, progressTail, buildStepResult,
} from './shared/rebatch-text.mjs';

const defaultSleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

/**
 * 跑一步。
 *
 * 入参：
 *   client        平台客户端
 *   liveStreamId  直播间 ID
 *   cursor        当前游标（含 plan / 两个游标 / 车上快照）
 *   sleep         可中断等待（测试注入瞬时版本）
 *   isStopped     () => bool
 *   log           (kind, message, fields) => void
 *   deps          可注入 readCart / writeCart（默认用真实实现；测试也可只换客户端）
 *
 * 返回 { action, stop, waitMs, cursor, message, writeCalls, addedIds, notOnShelfIds, stopReason }
 *   action: removed_batch | added_batch | capacity_partial | done | stopped | idle
 */
export async function runRebatchStep({
  client, liveStreamId, cursor = {}, sleep = defaultSleep, isStopped = () => false,
  log = () => {}, deps = {},
} = {}) {
  const readCart = typeof deps.readCart === 'function' ? deps.readCart : readCartImpl;
  const writeCart = typeof deps.writeCart === 'function' ? deps.writeCart : writeCartImpl;
  const batchSize = Math.max(1, Math.trunc(Number(cursor.batchSize) || 50));
  const interval = Math.max(0, Math.trunc(Number(cursor.batchIntervalMs) || 0));
  const evicted = [...(cursor.evicted || [])];
  const added = [...(cursor.added || [])];
  const failed = [...(cursor.failed || [])];
  const addedIds = [];
  const notOnShelfIds = [];
  let writeCalls = 0;
  let plan = {
    evict: toIdList(cursor.plan && cursor.plan.evict),
    add: toIdList(cursor.plan && cursor.plan.add),
  };
  let evictCursor = Math.max(0, Math.trunc(Number(cursor.evictCursor) || 0));
  let addCursor = Math.max(0, Math.trunc(Number(cursor.addCursor) || 0));
  let cur = toIdList(cursor.cur);
  let capacityFull = Boolean(cursor.capacityFull);

  const step = planRebatchStep({ plan, evictCursor, addCursor }, { batchSize });
  const base = {
    ...cursor, plan, evictCursor, addCursor, cur, evicted, added, failed,
    step: Math.max(0, Math.trunc(Number(cursor.step) || 0)),
  };

  const finish = (patch = {}) => buildStepResult({
    // 快照字段按调用时刻取值（闭包变量在这一步可能已被段 1/段 2 改写）。
    base, plan, evictCursor, addCursor, cur, evicted, added, failed, capacityFull,
    patch, writeCalls, addedIds, notOnShelfIds, unpairedIds, rebatchProgress,
  });

  if (step.done) {
    return finish({ action: 'done', stop: true, phase: 'done', stopReason: '', message: rebatchProgress({ ...base, phase: 'done' }).text });
  }
  // 硬步数兜底：正常永远到不了，到了就是有异常的往复，必须停并留痕。
  if (base.step >= Math.max(1, Number(cursor.hardStepCap) || 1)) {
    const text = '步数达到上限（' + cursor.hardStepCap + '），停止换车；已下车 ' + evicted.length + ' / 已上车 ' + added.length;
    log('rebatch_hard_cap', text, { step: base.step });
    return finish(stoppedAt('hard_cap', text));
  }
  // 只下车、没有配对的上车候选：参考实现把这种情形当「必须可见」的边界并停住。
  if (step.unpaired) {
    const text = '本步有 ' + step.evBatch.length + ' 件可下车但没有配对的上车候选，停止换车（避免只下不上）；车保留 ' + cur.length + ' 个';
    log('rebatch_unpaired', text, { evBatch: step.evBatch.length });
    return finish(stoppedAt('unpaired', text));
  }
  if (!step.evBatch.length && !step.adBatch.length) {
    return finish({ action: 'done', stop: true, phase: 'done', message: rebatchProgress({ ...base, phase: 'done' }).text });
  }

  let mustStop = null;

  // ---- 段 1：REMOVE 一批 ----
  if (step.evBatch.length) {
    if (isStopped()) {
      const text = '收到停止信号，本步未下车（已下车 ' + evicted.length + ' / 已上车 ' + added.length + '）';
      return finish(stoppedAt('user', text));
    }
    const out = await writeCart({
      client, liveStreamId, opType: CART_OP.REMOVE, beforeIds: cur, afterIds: step.evBatch, sleep, log,
    });
    writeCalls += Number(out.writeCalls) || 0;
    if (out.outcome !== CART_WRITE.OK) {
      // 这批已经尝试过：移出「待处理」，否则「失败件数」与「剩余」会重复计同一批。
      evictCursor += step.evBatch.length;
      failed.push(failureOf({
        phase: 'evict', ids: step.evBatch,
        detail: out.errText || '下车未成功', verdict: out.outcome,
      }));
      const verdict = stopVerdict({ outcome: out.outcome, detail: out.errText });
      const text = removeFailedText({
        evictedCount: evicted.length, addedCount: added.length, cur: cur.length, verdict,
      });
      log('rebatch_remove_failed', text, { outcome: out.outcome, errText: out.errText });
      return finish({
        action: 'stopped', stop: true, phase: 'stopped', stopReason: verdict ? verdict.reason : 'failed',
        stopText: verdict ? verdict.text : String(out.errText || ''), message: text,
      });
    }
    evicted.push(...step.evBatch);
    evictCursor += step.evBatch.length;
    log('rebatch_removed', 'REMOVE -' + step.evBatch.length + ' 个，车上按平台将变为 ' + Math.max(0, cur.length - step.evBatch.length), { removed: step.evBatch.length });
    // 以平台为准刷新车上快照；读不到就回退内存推算（不把读失败当空车）。
    const fresh = await readCart(client);
    cur = fresh.ok
      ? fresh.ids
      : cur.filter((id) => !step.evBatch.includes(id));
    if (!fresh.ok) log('rebatch_refresh_failed', 'REMOVE 后读车失败，回退内存推算：' + String(fresh.reason || ''), {});
    // 批间节流：中断也不阻断配对的上车（否则就是单边下车）。
    const okSleep = interval ? await waitSlice(sleep, interval, isStopped) : true;
    if (!okSleep) log('rebatch_pacing_interrupted', '下车后节流被中断（收到停止信号），仍进入配对上车', {});
  }

  // ---- 段 2：ADD 等量一批 ----
  if (step.adBatch.length) {
    const adBatch = step.adBatch;
    let target = cur.concat(adBatch);
    let out = await writeCart({
      client, liveStreamId, opType: CART_OP.ADD, beforeIds: cur, afterIds: target, sleep, log,
    });
    writeCalls += Number(out.writeCalls) || 0;

    if (out.outcome === CART_WRITE.OK) {
      added.push(...adBatch);
      addedIds.push(...adBatch);
      addCursor += adBatch.length;
      const fresh = await readCart(client);
      cur = fresh.ok ? fresh.ids : target;
      if (!fresh.ok) log('rebatch_refresh_failed', 'ADD 后读车失败，回退内存推算：' + String(fresh.reason || ''), {});
      log('rebatch_added', 'ADD +' + adBatch.length + ' 个，车上 ' + cur.length, { added: adBatch.length, onCar: cur.length });
    } else if (out.capacityFull && isCapacityFull(out.errText || '')) {
      // 平台明确拒绝「超过最大可挂车商品数」：本批请求没有落地，允许用更小的批再试
      // （目标严格变小，不是重放）。成功部分并入已上车，未尝试的剩余放回上车游标处。
      capacityFull = true;
      let retryLen = nextCapacityBatch(adBatch.length);
      let got = 0;
      while (retryLen !== null) {
        const slept = interval ? await waitSlice(sleep, interval, isStopped) : true;
        if (!slept) {
          mustStop = {
            reason: 'user',
            text: '降额重试期间收到停止信号，立即停止（' + progressTail(evicted.length, added.length) + '）',
          };
          break;
        }
        const slice = adBatch.slice(0, retryLen);
        log('rebatch_capacity_retry', 'ADD 撞容量满，降额重试 ' + retryLen + ' 个（原批 ' + adBatch.length + '，本地车上 ' + cur.length + '，err=' + String(out.errText || '') + '）',
          { retry: retryLen, batch: adBatch.length, onCar: cur.length });
        const retry = await writeCart({
          client, liveStreamId, opType: CART_OP.ADD, beforeIds: cur, afterIds: cur.concat(slice), sleep, log,
        });
        writeCalls += Number(retry.writeCalls) || 0;
        if (retry.outcome === CART_WRITE.OK) {
          got = retryLen;
          added.push(...slice);
          addedIds.push(...slice);
          const freshAfter = await readCart(client);
          cur = freshAfter.ok ? freshAfter.ids : cur.concat(slice);
          log('rebatch_capacity_ok', 'ADD 降额重试成功 +' + retryLen + ' 个，车上 ' + cur.length, { added: retryLen, onCar: cur.length });
          break;
        }
        if (retry.outcome === CART_WRITE.UNKNOWN) {
          // 没拿到确认：只能只读回查（写车原语内部已做）。这里绝不重发。
          mustStop = {
            reason: 'unknown',
            text: '降额重试没有拿到平台确认（' + String(retry.errText || '') + '），已做只读回查，未重发写请求',
          };
          break;
        }
        // P1-12：不在架先收集再判断停止原因。否则降额重试因「不在架」被拒时，
        // break 会跳过收集，本地库永远淘汰不了这几件，下一轮还会再撞一次。
        if (retry.notOnShelf && retry.notOnShelf.length) notOnShelfIds.push(...retry.notOnShelf);
        if (!retry.capacityFull) {
          mustStop = { reason: 'failed', text: '降额重试被平台拒绝：' + String(retry.errText || '') };
          break;
        }
        const cut = nextCapacityBatch(retryLen);
        if (cut === null) {
          mustStop = {
            reason: 'capacity',
            text: '平台提示「' + String(retry.errText || '超过最大可挂车商品数') + '」，已降到最小批 ' + retryLen + ' 仍装不下，本批放弃',
          };
          break;
        }
        retryLen = cut;
      }
      if (got > 0) {
        // 部分成功：未尝试的剩余替换「本批」，上车游标不动 —— 下一步的切片正好从剩余开头取起。
        const rest = adBatch.slice(got);
        plan = {
          evict: plan.evict,
          add: plan.add.slice(0, addCursor).concat(rest, plan.add.slice(addCursor + adBatch.length)),
        };
        const text = 'ADD 降额部分成功 +' + got + ' 个，本批剩余 ' + rest.length + ' 个留到下个 step 继续（已下 '
          + evicted.length + ' / 已上 ' + added.length + '）';
        log('rebatch_capacity_partial', text, { added: got, rest: rest.length });
        return finish({
          action: 'capacity_partial', stop: false, phase: 'add', waitMs: interval,
          // P2-5：真实写车成功的退出点必须推进 step，否则 hardStepCap 永远触不到。
          step: advanceRebatch(base, { cur, capacityFull }).step,
          message: text,
        });
      }
      if (!mustStop) {
        mustStop = { reason: 'capacity', text: 'ADD 撞容量满且无可再砍的批，本批放弃（' + progressTail(evicted.length, added.length) + '）' };
      }
    } else {
      if (out.notOnShelf && out.notOnShelf.length) {
        notOnShelfIds.push(...out.notOnShelf);
        log('rebatch_not_on_shelf', 'ADD 报「不在架」，被拒商品 ' + out.notOnShelf.length + ' 个已交回本地库淘汰；立即停止', { ids: out.notOnShelf.length });
      }
      mustStop = {
        reason: out.outcome === CART_WRITE.UNKNOWN ? 'unknown' : 'failed',
        text: (out.outcome === CART_WRITE.UNKNOWN
          ? 'ADD 没有拿到平台确认（' + String(out.errText || '') + '），已做只读回查，未重发写请求'
          : 'ADD 批失败，立即停止：' + String(out.errText || '平台拒绝')),
      };
    }
  }

  if (mustStop) {
    if (mustStop.reason === 'user') {
      // P0-7：降额等待中用户暂停/停止，本批 ADD 尚未发出（首发被平台明确拒绝
      // 容量满，没有落地）。既不推进游标也不记失败，留给恢复时重新对账再发。
      // 否则恢复会漏掉这一批，且界面把「用户暂停」误报成写入失败。
      log('rebatch_stopped', mustStop.text, { reason: 'user' });
      return finish(stoppedAt('user', mustStop.text));
    }
    // 上车批已尝试（无论成功与否）：移出「待处理」，避免同一批既算失败又算剩余。
    addCursor += step.adBatch.length;
    failed.push(failureOf({
      phase: 'add', ids: step.adBatch, detail: mustStop.text, verdict: mustStop.reason,
    }));
    const text = addFailedText({
      evictedCount: evicted.length, addedCount: added.length, cur: cur.length, stopText: mustStop.text,
    });
    log('rebatch_stopped', text, { reason: mustStop.reason });
    return finish({
      action: 'stopped', stop: true, phase: 'stopped', stopReason: mustStop.reason,
      stopText: mustStop.text, message: text,
    });
  }

  const moreWork = evictCursor < plan.evict.length || addCursor < plan.add.length;
  return finish({
    action: step.evBatch.length ? 'removed_batch' : 'added_batch',
    stop: !moreWork,
    phase: moreWork ? 'evict' : 'done',
    waitMs: moreWork ? interval : 0,
    // P2-5：每批真写车成功后推进 step，让 hardStepCap 兜底真正生效。
    step: advanceRebatch(base, { cur, capacityFull }).step,
  });
}

/** 入口读车：读不到就明确说「不知道车上有什么」，由调用方决定不开始（不做任何写入）。 */
export async function readCartForRebatch(client, { readCart = readCartImpl } = {}) {
  const out = await readCart(client);
  if (!out || out.ok !== true) {
    return {
      ok: false, ids: [], reason: String((out && out.reason) || REBATCH_REASON_TEXT.cart_unreadable),
    };
  }
  return { ok: true, ids: toIdList(out.ids), sales: out.sales || {}, reason: '' };
}

export { REBATCH_OUTCOME };
