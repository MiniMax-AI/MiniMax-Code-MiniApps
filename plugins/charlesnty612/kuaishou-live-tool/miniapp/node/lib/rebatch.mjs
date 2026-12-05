// 整批换车的判定层：把「这一批换哪几件、分几步、撞容量满怎么退、停在中间态怎么说」
// 全部算成纯数据，不发请求、不碰磁盘、不看真实时钟。
//
// 为什么单独一层：换车是**非幂等写**最密集的地方（一次运行几十次下车 + 几十次上车），
// 三条最容易出错的判定都不在请求里，而在决定「下一步写什么」：
//
//   1) 计划数量。下车量与上车量必须相等，且受「可下车（车上非固定）」与「可上车
//      （本地库里从未上过车、且已上架）」两侧同时限制。只按一侧算，就会出现
//      「下了车补不回来」——车上数量塌陷，而用户看到的是「换车成功」。
//   2) 容量回退的几何。平台报「超过最大可挂车商品数」时，本批请求**没有落地**
//      （这是平台明确拒绝，不是结果未知），所以允许用更小的批再试一次；每次必须
//      **严格变小**，否则就是拿同一个目标反复撞墙，甚至变成重放。三次放弃路径
//      （已到最小批 / 砍无可砍 / 其它业务错误）必须各自可解释。
//   3) 中间态。REMOVE 成功、配对的 ADD 失败时，车上真的少了货。这一件事只能如实
//      记录成「只下车未上车」，不能回滚式乱补（补发写请求=又一批非幂等写），
//      也不能算成成功。
//
// 与参考实现的关系（口径照搬，不重新设计）：
//   - 每步「先 REMOVE 一批、成功后再 ADD 等量一批」，任一失败即停，整车状态保留；
//   - 两个游标分别记「下车走到哪」与「上车走到哪」，按本步**实际消费长度**推进
//     （末批不满时不按固定批大小推进，否则剩余项永远取不到）；
//   - 容量满时本批砍半重试，成功部分并入，**未尝试的剩余放回上车游标处**，下一步接着来；
//   - 有硬步数上限兜底，触顶就停并留痕，不无限重试。
//
// 与参考实现的差异（都是「本项目的既有结构里没有那个东西」造成的，不是重新设计）：
//   - 下车候选顺序：参考实现按本地库 row_id 的 FIFO 游标取；这里本地库没有等价游标，
//     按**平台返回的车序**取前 N 件非固定商品。车序是平台上的真实顺序，保序可复现。
//   - 固定区上限与「成交升级固定」属于 E4，已由结算链路负责，本层只做「固定永不下车」。
import { strictInt } from './cart.mjs';

/** 单批上下车的件数上限：与既有写车批大小一致（太大批量一失败整批不进车，也更容易撞风控）。 */
export const REBATCH_BATCH_SIZE = 50;

/** 批间节流下限（毫秒）：平台对短时间内连发写车敏感，低于它等于自找「操作过于频繁」。 */
export const REBATCH_MIN_INTERVAL_MS = 2000;

/** 降额重试的最小批：留 1 件，至少在最后给平台一次反馈机会。 */
export const REBATCH_RETRY_MIN_BATCH = 1;

/** 砍半的除数（与参考实现一致，不暴露成可调项）。 */
const HALF_DIVISOR = 2;

/** 硬步数余量：覆盖「最后一步判定耗尽」+ 防御 +1。 */
const HARD_STEP_MARGIN = 2;

/** 换不成的三类原因：界面据此说人话，而不是一律「失败」。 */
export const REBATCH_REASON = Object.freeze({
  OK: 'ok',
  NO_EVICTABLE: 'no_evictable',       // 车上全是固定商品（或车是空的），没有可下车的
  NO_ADDABLE: 'no_addable',           // 本地库里没有「从未上过车且已上架」的候选
  NO_PAIR: 'no_pair',                 // 两侧都有货但数量配不上（防御，正常不会发生）
  CART_UNREADABLE: 'cart_unreadable', // 读不到车，不知道车上有什么
  NO_LIVE: 'no_live',
});

export const REBATCH_REASON_TEXT = Object.freeze({
  [REBATCH_REASON.OK]: '',
  [REBATCH_REASON.NO_EVICTABLE]: '车上没有可下车的商品（全是固定商品，或车是空的）',
  [REBATCH_REASON.NO_ADDABLE]: '本地库里没有可上车的新品（需要「从未上过车」且已上架的商品）',
  [REBATCH_REASON.NO_PAIR]: '可下车与可上车数量对不上，未开始换车（避免只下不上）',
  [REBATCH_REASON.CART_UNREADABLE]: '读不到小黄车，不知道车上有什么，未做任何写入',
  [REBATCH_REASON.NO_LIVE]: '没有读到当前直播间',
});

/** 写车结果的三态 → 换车这一步的处置。 */
export const REBATCH_OUTCOME = Object.freeze({
  OK: 'ok',
  FAILED: 'failed',     // 平台明确拒绝：可以停，且知道为什么
  UNKNOWN: 'unknown',   // 没拿到确认：只能只读回查，绝不重发
});

/** 归一化 id 列表：只认正整数，保序去重（与讲解队列同一口径）。 */
export function toIdList(raw) {
  const out = [];
  const seen = new Set();
  // P1-10：固定区等多处以 Set 传入。旧写法只遍历数组，Set 会被当成空集，
  // 于是固定区过滤整体失效、固定商品被当上车候选写进小黄车。Set 同样按迭代取值。
  const values = raw instanceof Set ? raw : (Array.isArray(raw) ? raw : []);
  for (const v of values) {
    const n = strictInt(v);
    if (n === null || n <= 0) continue;
    if (seen.has(n)) continue;
    seen.add(n);
    out.push(n);
  }
  return out;
}

/**
 * 本地库里「可以上车」的候选。
 *
 * 三个条件缺一不可：
 *   - shelvedAt > 0：没上货架的商品挂不上车，平台会回「商品不在架」，白撞一次写；
 *   - cartAddedAt === 0：只上「从未上过车」的新品，否则会把刚换下去的又放回来；
 *   - 不在车上、不在固定区：重复上车平台会判快照不一致，固定区用户已经指定常驻。
 *
 * 车厢里的行保持本地库顺序（与参考实现「按库顺序取批」一致），不额外排序——
 * 排序会让「同一批货重复被选中」，而顺序前进才能保证整库轮得动。
 */
export function pickAddableRows(rows, { onCarIds = [], fixedIds = [], batchSize = REBATCH_BATCH_SIZE } = {}) {
  const onCar = new Set(toIdList(onCarIds));
  const fixed = new Set(toIdList(fixedIds));
  const out = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object') continue;
    const id = strictInt(row.relItemId);
    if (id === null || id <= 0) continue;
    if (onCar.has(id) || fixed.has(id)) continue;
    if (!(Number(row.shelvedAt) > 0)) continue;
    if (Number(row.cartAddedAt) > 0) continue;
    // 结果未知（可能已经上架了）与需人工授权的行不参与换车：拿它们去挂车只会换来
    // 一次「不在架」或重复上架，属于把货架侧的不确定性带进车里。
    if (String(row.shelfState || '') === 'unknown') continue;
    if (Number(row.authBlocked) > 0) continue;
    out.push(id);
    if (out.length >= Math.max(1, Number(batchSize) || REBATCH_BATCH_SIZE) * 8) break;
  }
  return out;
}

/**
 * 算这一批换车的计划。
 *
 * 数量口径（照搬参考实现）：可换数量 = min(可下车数, 可上车数)。
 * 为什么要取小：两者不等时按大的算，一定会出现「下了车没货补」——
 * 车上数量净减少，而下一轮又因为车上没货可换而停住。
 *
 * maxCount 是用户主动设的上限（一次别换太多），也参与取小。
 */
export function buildRebatchPlan({
  curIds = [], fixedIds = [], rows = [], batchSize = REBATCH_BATCH_SIZE, maxCount = 0,
} = {}) {
  const cur = toIdList(curIds);
  const fixed = new Set(toIdList(fixedIds));
  const evictable = cur.filter((id) => !fixed.has(id));
  // 上车候选按库顺序取「可下车数」那么多，且至少取够可下车数才可能配平。
  const addableAll = pickAddableRows(rows, { onCarIds: cur, fixedIds: fixed, batchSize });
  const cap = Math.max(0, Math.trunc(Number(maxCount) || 0));
  let k = Math.min(evictable.length, addableAll.length);
  if (cap > 0) k = Math.min(k, cap);
  const batch = Math.max(1, Math.trunc(Number(batchSize) || REBATCH_BATCH_SIZE));
  if (k > batch * 100) k = batch * 100; // 防御：离谱的计划不执行（车最多几百件）

  if (!evictable.length) {
    return {
      evict: [], add: [], planned: 0, evictableCount: 0, addableCount: addableAll.length,
      reason: cur.length ? REBATCH_REASON.NO_EVICTABLE : REBATCH_REASON.NO_EVICTABLE,
      note: cur.length
        ? '车上 ' + cur.length + ' 件全是固定商品，没有可下车的；固定商品永不下车'
        : '车上没有商品，没有可下车的',
    };
  }
  if (!addableAll.length) {
    return {
      evict: [], add: [], planned: 0, evictableCount: evictable.length, addableCount: 0,
      reason: REBATCH_REASON.NO_ADDABLE,
      note: REBATCH_REASON_TEXT[REBATCH_REASON.NO_ADDABLE],
    };
  }
  if (!k) {
    return {
      evict: [], add: [], planned: 0, evictableCount: evictable.length, addableCount: addableAll.length,
      reason: REBATCH_REASON.NO_PAIR,
      note: REBATCH_REASON_TEXT[REBATCH_REASON.NO_PAIR],
    };
  }
  return {
    // 下车按车序取前 k 件（保序、可复现）；上车按库顺序取前 k 件。
    evict: evictable.slice(0, k),
    add: addableAll.slice(0, k),
    planned: k,
    evictableCount: evictable.length,
    addableCount: addableAll.length,
    reason: REBATCH_REASON.OK,
    note: '本批计划换 ' + k + ' 件（可下车 ' + evictable.length + ' 件，可上车 ' + addableAll.length + ' 件）',
  };
}

/** 归一化批参数：低于节流下限一律夹到下限（这是风控值，不是审美偏好）。 */
export function normalizeRebatchConfig({ batchSize, batchIntervalMs, maxCount } = {}) {
  const size = Math.max(1, Math.min(REBATCH_BATCH_SIZE, Math.trunc(Number(batchSize) || REBATCH_BATCH_SIZE)));
  const interval = Math.max(REBATCH_MIN_INTERVAL_MS, Math.trunc(Number(batchIntervalMs) || REBATCH_MIN_INTERVAL_MS));
  const cap = Math.max(0, Math.trunc(Number(maxCount) || 0));
  return { batchSize: size, batchIntervalMs: interval, maxCount: cap };
}

/**
 * 一步的计划：按两个游标各切一批。
 *
 * 关键：切片长度取「本步实际要消费的长度」，不是固定批大小。末批常常不满，
 * 按固定大小推进会让「剩余项」落在下一个切片起点之前，永远取不到。
 */
export function planRebatchStep(cursor = {}, { batchSize = REBATCH_BATCH_SIZE } = {}) {
  const plan = cursor.plan && typeof cursor.plan === 'object' ? cursor.plan : {};
  const evict = toIdList(plan.evict);
  const add = toIdList(plan.add);
  const evIdx = Math.max(0, Math.trunc(Number(cursor.evictCursor) || 0));
  const addIdx = Math.max(0, Math.trunc(Number(cursor.addCursor) || 0));
  const batch = Math.max(1, Math.trunc(Number(batchSize) || REBATCH_BATCH_SIZE));
  const evBatch = evict.slice(evIdx, evIdx + batch);
  const adBatch = add.slice(addIdx, addIdx + batch);
  const evDone = evIdx >= evict.length;
  const addDone = addIdx >= add.length;
  return {
    evBatch,
    adBatch,
    evictDone: evDone,
    addDone,
    done: evDone && addDone,
    evictTotal: evict.length,
    addTotal: add.length,
    // 下车成功但没有配对的 ADD 候选：参考实现把这一情形当「理论边界」并留痕停住。
    // 这里同样停，因为它意味着「只下车不上车」，继续跑就是净减。
    unpaired: Boolean(evBatch.length && !adBatch.length),
  };
}

/**
 * 容量满后的下一批长度（降额几何）。
 *
 * 语义与参考实现一致：
 *   - 首次已经用整批发过（平台反馈确定），所以起点是**砍半一次**；
 *   - 之后每次仍撞容量满就继续砍半，直到能装下或降到最小批；
 *   - 返回 null 表示「不能再砍」（已到最小批，或砍了也不会变短）——
 *     这两种情况都必须放弃本批，否则就是拿同一个目标反复撞。
 */
export function nextCapacityBatch(currentLen, { minBatch = REBATCH_RETRY_MIN_BATCH } = {}) {
  const len = Math.trunc(Number(currentLen) || 0);
  const min = Math.max(1, Math.trunc(Number(minBatch) || 1));
  if (len <= min) return null;
  const cut = Math.max(min, Math.floor(len / HALF_DIVISOR));
  if (cut >= len) return null;
  return cut;
}

/** 硬步数上限：每步至少推进「上车游标 / 缩短 add / 下车游标」之一，据此给出上界。 */
export function rebatchHardStepCap(cursor = {}) {
  const plan = cursor.plan && typeof cursor.plan === 'object' ? cursor.plan : {};
  const addLen = toIdList(plan.add).length;
  const evLen = toIdList(plan.evict).length;
  return 2 * addLen + evLen + HARD_STEP_MARGIN;
}

/** 空游标（还没开始，或要重建时用）。 */
export function emptyRebatchCursor({ liveStreamId = null, batchSize = REBATCH_BATCH_SIZE, batchIntervalMs = REBATCH_MIN_INTERVAL_MS, maxCount = 0 } = {}) {
  const cfg = normalizeRebatchConfig({ batchSize, batchIntervalMs, maxCount });
  return {
    v: 1,
    liveStreamId: liveStreamId === null || liveStreamId === undefined ? null : strictInt(liveStreamId),
    plan: { evict: [], add: [] },
    planned: 0,
    evictCursor: 0,
    addCursor: 0,
    cur: [],
    evicted: [],
    added: [],
    failed: [],
    step: 0,
    hardStepCap: HARD_STEP_MARGIN,
    phase: 'idle',
    stopReason: '',
    stopText: '',
    capacityFull: false,
    unpaired: [],
    batchSize: cfg.batchSize,
    batchIntervalMs: cfg.batchIntervalMs,
    maxCount: cfg.maxCount,
    startedAt: 0,
    updatedAt: 0,
  };
}

/** 用计划填游标（计划一定，游标归零）。 */
export function withRebatchPlan(cursor = {}, plan = {}, { at = 0 } = {}) {
  const base = { ...emptyRebatchCursor(cursor), ...cursor };
  const evict = toIdList(plan.evict);
  const add = toIdList(plan.add);
  const next = {
    ...base,
    plan: { evict, add },
    planned: Math.min(evict.length, add.length),
    evictCursor: 0,
    addCursor: 0,
    cur: toIdList(cursor.cur),
    evicted: toIdList(cursor.evicted),
    added: toIdList(cursor.added),
    failed: Array.isArray(cursor.failed) ? cursor.failed.slice() : [],
    step: 0,
    phase: 'evict',
    stopReason: '',
    stopText: '',
    capacityFull: false,
    unpaired: [],
    startedAt: base.startedAt || at,
    updatedAt: at || base.updatedAt || 0,
  };
  next.hardStepCap = rebatchHardStepCap(next);
  return next;
}

/** 一步写车后的游标推进（纯函数，返回新游标）。 */
export function advanceRebatch(cursor = {}, {
  removed = 0, added = 0, cur = null, capacityFull = false, at = 0,
} = {}) {
  const next = {
    ...cursor,
    plan: { evict: toIdList(cursor.plan && cursor.plan.evict), add: toIdList(cursor.plan && cursor.plan.add) },
    evicted: [...(cursor.evicted || [])],
    added: [...(cursor.added || [])],
    failed: [...(cursor.failed || [])],
    unpaired: [...(cursor.unpaired || [])],
    step: Math.max(0, Math.trunc(Number(cursor.step) || 0)) + 1,
    capacityFull: Boolean(capacityFull || cursor.capacityFull),
    updatedAt: at || cursor.updatedAt || 0,
  };
  if (Array.isArray(cur)) next.cur = toIdList(cur);
  return next;
}

/**
 * 计划里第 n 个下车项与第 n 个上车项是「配对」的（同一步里先下后上）。
 * 用它把「只下车未上车」的中间态算出来：已下车记录比已上车记录多出来的那几件，
 * 就是真的掉了货的那几件。
 */
export function unpairedIds(cursor = {}) {
  // 按实际记录算（evicted 的第 n 件对应 added 的第 n 件），不能拿两个游标的差推：
  // ADD 失败时上车游标必须前移（否则失败批会被重复算进「剩余」），游标差就配平了，
  // 但车上其实真的少了货 —— 那正是要如实显示给用户的中间态。
  const evicted = toIdList(cursor.evicted);
  const added = toIdList(cursor.added);
  if (evicted.length <= added.length) return [];
  return evicted.slice(added.length);
}

/**
 * 进度（界面第一眼要看的那几个数字）+ 一句如实的话。
 *
 * 口径：
 *   planned     本批计划下车/上车各多少件（两者相等才是正常计划）
 *   evicted     已下车件数
 *   added       已上车件数
 *   failed      失败件数（下车失败 + 上车失败各算一件）
 *   remaining   还没处理的件数（按「下车 + 上车」两侧总件数算）
 *   stoppedAt   停在计划第几件（1 起；已全部完成时为 null）
 *   intermediate 是否停在中途（有只下车未上车 / 有失败），界面据此显示真实情况
 */
export function rebatchProgress(cursor = {}) {
  const plan = cursor.plan && typeof cursor.plan === 'object' ? cursor.plan : {};
  const evict = toIdList(plan.evict);
  const add = toIdList(plan.add);
  const evictCursor = Math.max(0, Math.trunc(Number(cursor.evictCursor) || 0));
  const addCursor = Math.max(0, Math.trunc(Number(cursor.addCursor) || 0));
  // 「剩余」直接看还没处理的队列，而不是「总数 - 已做」：恢复时被剔除的项
  // （已经在车上、或已不在车上的）确实不用再做，硬用旧总数算会显示一个假的剩余量。
  const pendingEvict = Math.max(0, evict.length - evictCursor);
  const pendingAdd = Math.max(0, add.length - addCursor);
  const remaining = pendingEvict + pendingAdd;
  const evicted = (cursor.evicted || []).length;
  const added = (cursor.added || []).length;
  const failed = failedItemCount(cursor);
  const processed = evicted + added + failed;
  // 本批的总件数 = 已处理 + 还剩余的（两侧各算各的），它随重建如实变小。
  const evictTotal = evicted + pendingEvict;
  const addTotal = added + pendingAdd;
  const total = processed + remaining;
  const planned = Math.min(evictTotal, addTotal);
  const stopped = cursor.phase === 'stopped' || cursor.phase === 'done';
  const unpaired = unpairedIds(cursor);
  const intermediate = unpaired.length > 0 || (cursor.phase === 'stopped' && remaining > 0);
  const stoppedAt = cursor.phase === 'stopped' && remaining > 0 ? processed + 1 : null;
  let text;
  if (cursor.phase === 'done' || (cursor.phase !== 'stopped' && total > 0 && !remaining)) {
    text = '整批换车完成：下车 ' + evicted + ' 件 / 上车 ' + added + ' 件'
      + (failed ? '，失败 ' + failed + ' 件' : '');
  } else if (!total) {
    text = '还没有可执行的计划';
  } else if (cursor.phase === 'stopped') {
    text = '整批换车中途停止，停在计划第 ' + (stoppedAt === null ? processed : stoppedAt) + ' 件（共 ' + total + ' 件），剩余 ' + remaining + ' 件'
      + '；已下车 ' + evicted + ' 件 / 已上车 ' + added + ' 件'
      + (unpaired.length ? '，其中 ' + unpaired.length + ' 件只下车未上车（车比开始时少 ' + unpaired.length + ' 件）' : '')
      + (cursor.stopText ? '；原因：' + cursor.stopText : '');
  } else {
    text = '进行中：已下车 ' + evicted + ' 件 / 已上车 ' + added + ' 件，剩余 ' + remaining + ' 件';
  }
  return {
    planned, total, evicted, added, failed, remaining,
    evictTotal, addTotal, pendingEvict, pendingAdd,
    processed, stoppedAt, running: cursor.phase !== 'stopped' && cursor.phase !== 'done' && total > 0, stopped, intermediate, unpaired,
    phase: String(cursor.phase || 'idle'),
    text,
  };
}

/** 失败件数：按「件」累计（一条失败记录可能代表一批里的多件）。 */
export function failedItemCount(cursor = {}) {
  const list = Array.isArray(cursor.failed) ? cursor.failed : [];
  let n = 0;
  for (const rec of list) {
    if (!rec || typeof rec !== 'object') { n += 1; continue; }
    const count = Math.trunc(Number(rec.count) || 0);
    n += count > 0 ? count : (Array.isArray(rec.ids) && rec.ids.length ? rec.ids.length : 1);
  }
  return n;
}

/** 失败记录：带上「是哪一侧、哪一件、平台说了什么」，不让界面只说「失败」。 */
export function failureOf({ phase, ids = [], detail = '', verdict = '' } = {}) {
  const list = toIdList(ids);
  return {
    phase: String(phase || ''),
    ids: list,
    count: list.length || 1,
    detail: String(detail || '').slice(0, 200),
    verdict: String(verdict || ''),
  };
}

/**
 * 一步之后要不要停，以及为什么停。
 *
 * 这里刻意把「停」分成三档，因为界面必须能区分它们：
 *   unknown  没拿到平台确认 -> 只读回查已做过，**绝不重发**；停在中间态
 *   failed   平台明确拒绝   -> 停，整车状态保留
 *   capacity 容量满且已无更小的批可试 -> 停，说明「车装不下」
 */
export function stopVerdict({ outcome, capacityFull = false, detail = '', exhaustedCapacity = false } = {}) {
  if (outcome === REBATCH_OUTCOME.OK) return null;
  if (outcome === REBATCH_OUTCOME.UNKNOWN) {
    return {
      reason: 'unknown',
      text: '平台没有给出明确结果（' + String(detail || '未确认') + '），已做只读回查，未重发写请求',
    };
  }
  if (capacityFull) {
    return {
      reason: exhaustedCapacity ? 'capacity' : 'capacity_retry',
      text: exhaustedCapacity
        ? '平台提示「' + String(detail || '超过最大可挂车商品数') + '」，且已降到最小批仍装不下，本批放弃'
        : '平台提示容量满（' + String(detail || '') + '），已按更小的批重试',
    };
  }
  return { reason: 'failed', text: '平台拒绝：' + String(detail || '未给出原因') };
}
