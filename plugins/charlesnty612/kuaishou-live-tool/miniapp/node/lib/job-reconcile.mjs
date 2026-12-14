// 恢复前只读对账：先读平台真实状态，再决定继续写、重建视图、还是原地不动。
//
// 这一层是纯函数 —— 不持有客户端、不发请求、不写磁盘。它的输入只有两样：
//   1) 本地游标（上次写到哪、队列顺序、锚点）；
//   2) 平台真实状态（只读读回来的车上商品、当前直播间）。
// 输出是一个「打算怎么做」的结论，由调用方执行。这样「对账」可以被逐种情形断言，
// 不会因为塞在业务分支里只被偶尔走到。
//
// 三条不能让步的口径：
//   - 读不到平台状态 -> block。此时本地记录可能是对的也可能是错的，唯一错误的选择是
//     按旧记录继续写（那会把平台状态写乱）。界面上保持「已暂停」，不做任何写请求。
//   - 直播间变了 -> block。上一场的讲解队列与这一场无关，接着写就是把货讲错场。
//   - 集合变了 -> rebuild。仍用车上的商品按本地顺序保留，新商品追加队尾，锚点续讲；
//     不从头再来（用户会以为白跑了一轮），也不按平台车序重排（平台把正在讲的顶到第一位）。
import { buildExplainQueue } from './rotation.mjs';
import { maskLiveStreamId } from './cart.mjs';

/** 对账结论。 */
export const RESUME_VERDICT = Object.freeze({
  OK: 'ok',                     // 本地与平台一致
  CART_CHANGED: 'cart_changed', // 车上商品变了（需要重建队列）
  EMPTY: 'empty',               // 车上没有商品（不能继续）
  UNREADABLE: 'unreadable',     // 读不到平台状态（数据缺口）
  LIVE_CHANGED: 'live_changed', // 直播间变了
  NO_LIVE: 'no_live',           // 没有直播间
  NO_CURSOR: 'no_cursor',       // 本地没有可恢复的进度
  PLAN_CHANGED: 'plan_changed', // 计划/关键词库变了，已按当前库重建
});

/** 打算怎么做。block 表示「什么都不写，保持暂停」。 */
export const RESUME_ACTION = Object.freeze({
  CONTINUE: 'continue',
  REBUILD: 'rebuild',
  BLOCK: 'block',
  STOP: 'stop',
});

const liveText = (id) => (id === null || id === undefined ? '—' : maskLiveStreamId(id));

const sameSet = (a, b) => {
  if (a.length !== b.length) return false;
  const set = new Set(b);
  for (const x of a) if (!set.has(x)) return false;
  return true;
};

/**
 * 轮换任务的恢复对账。
 *
 * cursor:   { queue, idx, lastItemId, round, liveStreamId, ... }
 * platform: { ok, ids, liveStreamId, reason }
 *
 * 返回 { verdict, action, queue, idx, note, message, liveStreamId }；
 * action=block 时 queue/idx 为 null —— 调用方不应当把它们当「可以采用的新状态」。
 */
export function planRotationResume({ cursor = {}, platform = {} } = {}) {
  const queue = Array.isArray(cursor.queue) ? cursor.queue.slice() : [];
  const idxRaw = Number(cursor.idx);
  const idx = Number.isSafeInteger(idxRaw) && idxRaw >= 0 ? idxRaw : 0;

  if (platform.ok === false) {
    return {
      verdict: RESUME_VERDICT.UNREADABLE,
      action: RESUME_ACTION.BLOCK,
      queue: null,
      idx: null,
      note: '',
      liveStreamId: platform.liveStreamId ?? null,
      message: '恢复前对账：读不到平台上的小黄车（' + String(platform.reason || '接口未成功')
        + '），未做任何写入；请等能读到车再点「继续」',
    };
  }
  if (!queue.length) {
    return {
      verdict: RESUME_VERDICT.NO_CURSOR,
      action: RESUME_ACTION.BLOCK,
      queue: null,
      idx: null,
      note: '',
      liveStreamId: platform.liveStreamId ?? null,
      message: '没有可恢复的进度：本机没有这个任务的游标，请先「开始轮换」',
    };
  }
  if (platform.liveStreamId === null || platform.liveStreamId === undefined) {
    return {
      verdict: RESUME_VERDICT.NO_LIVE,
      action: RESUME_ACTION.BLOCK,
      queue: null,
      idx: null,
      note: '',
      liveStreamId: null,
      message: '恢复前对账：没有读到当前直播间（可能已经下播），未做任何写入',
    };
  }
  if (cursor.liveStreamId !== null && cursor.liveStreamId !== undefined
    && Number(cursor.liveStreamId) !== Number(platform.liveStreamId)) {
    return {
      verdict: RESUME_VERDICT.LIVE_CHANGED,
      action: RESUME_ACTION.BLOCK,
      queue: null,
      idx: null,
      note: '',
      liveStreamId: platform.liveStreamId,
      message: '恢复前对账：直播间已变（' + liveText(cursor.liveStreamId) + ' → ' + liveText(platform.liveStreamId)
        + '），不能接着上一场继续；请重新「开始轮换」',
    };
  }

  const ids = Array.isArray(platform.ids) ? platform.ids.slice() : [];
  if (!ids.length) {
    return {
      verdict: RESUME_VERDICT.EMPTY,
      action: RESUME_ACTION.STOP,
      queue: [],
      idx: 0,
      note: '',
      liveStreamId: platform.liveStreamId,
      message: '恢复前对账：车上没有任何商品，任务已停止；先上车再重新开始',
    };
  }

  if (sameSet(queue, ids) && idx < queue.length) {
    return {
      verdict: RESUME_VERDICT.OK,
      action: RESUME_ACTION.CONTINUE,
      queue,
      idx,
      note: '恢复前对账：本地与平台一致，从断点继续',
      liveStreamId: platform.liveStreamId,
      message: '',
    };
  }

  const built = buildExplainQueue({
    prevQueue: queue, curIds: ids, lastCid: cursor.lastItemId, prevIdx: idx,
  });
  if (built.reason === 'empty' || !built.queue.length) {
    return {
      verdict: RESUME_VERDICT.EMPTY,
      action: RESUME_ACTION.STOP,
      queue: [],
      idx: 0,
      note: '',
      liveStreamId: platform.liveStreamId,
      message: '恢复前对账：对账后没有任何可讲解的商品，任务已停止',
    };
  }
  return {
    verdict: RESUME_VERDICT.CART_CHANGED,
    action: RESUME_ACTION.REBUILD,
    queue: built.queue,
    idx: built.idx,
    note: built.note || '恢复前对账：车上商品已变，已按本地顺序重建队列',
    liveStreamId: platform.liveStreamId,
    message: '',
  };
}

// ---------------------------------------------------------------------------
// 采集 / 补上架的恢复对账
// ---------------------------------------------------------------------------
//
// 这两类任务的「平台真实状态」与轮换不同：采集只读平台商品池，补上架只写货架。
// 所以对账要读的不是「车上有什么」，而是「账号还读得动吗」与「本地还该做什么」：
//
//   采集   平台侧 = 一次只读探测（登录态是否还可用）；本地侧 = 关键词库与上次的组序列。
//          关键词库被改过（增删/改排序）时不能拿旧组序列硬跑——那会去搜一个用户
//          已经删掉的词，或者在错误的预算下继续；此时按新库重建、尽量保住位置。
//   补上架 平台侧 = 同上（登录态）；本地侧 = 当前待上架积压件数。
//          积压数已经变了（别处上了架、或又采进新货）就按当前积压继续，
//          绝不按「上次还剩 12 件」去硬凑 12 次写请求。

/** 采集/补上架对账的共用前置：读不到登录态就什么都不做。 */
function blockedByPlatform(platform) {
  return platform && platform.ok === false
    ? {
      verdict: RESUME_VERDICT.UNREADABLE,
      action: RESUME_ACTION.BLOCK,
      note: '',
      message: '恢复前对账：读不到平台状态（' + String(platform.reason || '接口未成功')
        + '），未做任何写入；请确认账号仍在线后再点「继续」',
    }
    : null;
}

const planSignature = (plan) => JSON.stringify((Array.isArray(plan) ? plan : []).map((p) => ({
  keyword: String((p && p.keyword) || ''),
  groups: (Array.isArray(p && p.groups) ? p.groups : []).map((g) => String((g && g.key) || '')),
})));

/**
 * 采集的恢复对账。
 *
 * cursor: 上次落盘的游标（plan / planIdx / groupIdx / round / stats）
 * platform: { ok, reason }
 * plan:   当前关键词库算出来的组序列（调用方给；不给表示「库没变，用游标里的」）
 *
 * 返回 { verdict, action, note, message, plan, planIdx, groupIdx }。
 * action=block 时 plan 为 null —— 调用方不应当把它当「可采用的新计划」。
 */
export function planCollectionResume({ cursor = {}, platform = {}, plan = null } = {}) {
  const blocked = blockedByPlatform(platform);
  if (blocked) return { ...blocked, plan: null, planIdx: null, groupIdx: null };

  const saved = Array.isArray(cursor.plan) ? cursor.plan.filter((p) => p && p.keyword) : [];
  const next = Array.isArray(plan)
    ? plan.filter((p) => p && p.keyword && Array.isArray(p.groups) && p.groups.length) : [];
  if (!saved.length && !next.length) {
    return {
      verdict: RESUME_VERDICT.NO_CURSOR,
      action: RESUME_ACTION.BLOCK,
      note: '',
      message: '没有可恢复的进度：本机既没有这个任务的游标，也没有可用关键词；请先添加关键词再「开始采集」',
      plan: null,
      planIdx: null,
      groupIdx: null,
    };
  }
  if (Array.isArray(plan) && !next.length) {
    return {
      verdict: RESUME_VERDICT.EMPTY,
      action: RESUME_ACTION.STOP,
      note: '',
      message: '恢复前对账：当前关键词库已清空，自动采集已停止（不再沿用旧游标搜索已删关键词）',
      plan: [],
      planIdx: 0,
      groupIdx: 0,
    };
  }
  const usable = next.length ? next : saved;
  const savedIdx = Number.isSafeInteger(Number(cursor.planIdx)) ? Math.max(0, Number(cursor.planIdx)) : 0;
  const savedKeyword = saved.length ? String(saved[Math.min(savedIdx, saved.length - 1)].keyword || '') : '';

  if (!saved.length) {
    return {
      verdict: RESUME_VERDICT.NO_CURSOR,
      action: RESUME_ACTION.REBUILD,
      note: '恢复前对账：本机没有可用的采集游标，已按当前关键词库安排采集（从第一个词开始）',
      message: '',
      plan: usable,
      planIdx: 0,
      groupIdx: 0,
    };
  }
  if (next.length && planSignature(next) !== planSignature(saved)) {
    // P1-19：库变了是 PLAN_CHANGED（原来引用了不存在的 RESUME_VERDICT.REBUILD ⇒ undefined）。
    // 关键词库变了：按新库重建，尽量停在同一个关键词上（没有它就从头开始）。
    const at = usable.findIndex((p) => String(p.keyword) === savedKeyword);
    const idx = at >= 0 ? at : 0;
    const glen = usable[idx].groups.length;
    const gi = at >= 0 ? Math.min(Math.max(Number(cursor.groupIdx) || 0, 0), Math.max(0, glen - 1)) : 0;
    return {
      verdict: RESUME_VERDICT.PLAN_CHANGED,
      action: RESUME_ACTION.REBUILD,
      note: '恢复前对账：关键词库已变，已按当前关键词库重建采集计划'
        + (at >= 0 ? '（仍在「' + savedKeyword + '」）' : '（原关键词已不在库中，从第一个词开始）'),
      message: '',
      plan: usable,
      planIdx: idx,
      groupIdx: gi,
    };
  }
  return {
    verdict: RESUME_VERDICT.OK,
    action: RESUME_ACTION.CONTINUE,
    note: '恢复前对账：登录态可读、关键词库未变，从断点继续',
    message: '',
    plan: usable,
    planIdx: Math.min(savedIdx, usable.length - 1),
    groupIdx: Math.max(0, Number(cursor.groupIdx) || 0),
  };
}

/**
 * 补上架的恢复对账。
 *
 * cursor:  { pendingCount, done, failed, ... }
 * platform:{ ok, reason, pending }
 *
 * 返回 { verdict, action, note, message, pendingCount }。
 */
export function planBacklogResume({ cursor = {}, platform = {} } = {}) {
  const blocked = blockedByPlatform(platform);
  if (blocked) return { ...blocked, pendingCount: null };

  const pending = Math.max(0, Number(platform.pending) || 0);
  if (!pending) {
    return {
      verdict: RESUME_VERDICT.EMPTY,
      action: RESUME_ACTION.STOP,
      note: '',
      message: '恢复前对账：当前没有待上架的积压，自动补上架已停止（有新积压时可重新开始）',
      pendingCount: 0,
    };
  }
  const had = cursor.pendingCount === undefined || cursor.pendingCount === null
    ? null : Math.max(0, Number(cursor.pendingCount) || 0);
  if (had === null) {
    return {
      verdict: RESUME_VERDICT.NO_CURSOR,
      action: RESUME_ACTION.REBUILD,
      note: '恢复前对账：没有上次的积压计数，已按当前积压（' + pending + ' 件）继续',
      message: '',
      pendingCount: pending,
    };
  }
  if (had !== pending) {
    return {
      verdict: RESUME_VERDICT.CART_CHANGED,
      action: RESUME_ACTION.REBUILD,
      note: '恢复前对账：积压数已变（' + had + ' → ' + pending + ' 件），按当前积压继续，不按旧计数硬凑请求',
      message: '',
      pendingCount: pending,
    };
  }
  return {
    verdict: RESUME_VERDICT.OK,
    action: RESUME_ACTION.CONTINUE,
    note: '恢复前对账：登录态可读、积压数与上次一致（' + pending + ' 件），从断点继续',
    message: '',
    pendingCount: pending,
  };
}

// ---------------------------------------------------------------------------
// 整批换车 / 备货的恢复对账
// ---------------------------------------------------------------------------
//
// 换车对账读的是「车上现在有什么」：本批计划是照着上一次的平台快照算的，用户可能
// 在暂停期间手动上过车、下过车，或者上一拍正好撞了「结果未知」。三种都必须以平台
// 为准重建，绝不按旧计划硬写——那会把刚换下去的商品再挂一次（重复挂车），
// 或者把用户手动上的货当成「不存在」又加一遍。

/**
 * 整批换车的恢复对账。
 *
 * cursor:   { plan: { evict, add }, evictCursor, addCursor, cur, liveStreamId, ... }
 * platform: { ok, ids, liveStreamId, reason }
 *
 * 返回 { verdict, action, plan, note, message, liveStreamId, cart }
 *   action=block 时 plan 为 null —— 调用方不应当把它当「可采用的新计划」。
 *
 * 重建规则（三条，都只为「不重放」）：
 *   1) 未尝试的上车项里，**已经在车上的**一律剔除 —— 它们可能就是上一次「结果未知」
 *      的写请求真的生效了；再发一次就是重复挂车。
 *   2) 下车项按平台当前车序重新取（固定区排除在外），数量与剩余上车项配平；
 *      没有可下车的（车空了 / 只剩固定）就只上车，不强行找东西下车。
 *   3) 两边都没有了就是「本批已完成」，给 STOP 让台账收口成终态。
 */
export function planRebatchResume({ cursor = {}, platform = {} } = {}) {
  const blocked = blockedByPlatform(platform);
  if (blocked) return { ...blocked, plan: null, cart: null };
  if (platform.liveStreamId === null || platform.liveStreamId === undefined) {
    return {
      verdict: RESUME_VERDICT.NO_LIVE,
      action: RESUME_ACTION.BLOCK,
      plan: null,
      cart: null,
      liveStreamId: null,
      note: '',
      message: '恢复前对账：没有读到当前直播间（可能已经下播），未做任何写入',
    };
  }
  if (cursor.liveStreamId !== null && cursor.liveStreamId !== undefined
    && Number(cursor.liveStreamId) !== Number(platform.liveStreamId)) {
    return {
      verdict: RESUME_VERDICT.LIVE_CHANGED,
      action: RESUME_ACTION.BLOCK,
      plan: null,
      cart: null,
      liveStreamId: platform.liveStreamId,
      note: '',
      message: '恢复前对账：直播间已变（' + liveText(cursor.liveStreamId) + ' → ' + liveText(platform.liveStreamId)
        + '），不能接着上一场继续；请重新「发起整批换车」',
    };
  }

  const saved = cursor.plan && typeof cursor.plan === 'object' ? cursor.plan : {};
  const savedAdd = Array.isArray(saved.add) ? saved.add.map(Number).filter(Number.isSafeInteger) : [];
  const savedEvict = Array.isArray(saved.evict) ? saved.evict.map(Number).filter(Number.isSafeInteger) : [];
  const addCursor = Math.max(0, Number(cursor.addCursor) || 0);
  const evictCursor = Math.max(0, Number(cursor.evictCursor) || 0);
  const remainingAddSaved = savedAdd.slice(addCursor);
  const remainingEvictSaved = savedEvict.slice(evictCursor);
  if (!savedAdd.length && !savedEvict.length) {
    return {
      verdict: RESUME_VERDICT.NO_CURSOR,
      action: RESUME_ACTION.BLOCK,
      plan: null,
      cart: null,
      liveStreamId: platform.liveStreamId,
      note: '',
      message: '没有可恢复的换车计划：本机这个任务没有计划记录，请重新「发起整批换车」',
    };
  }

  const ids = Array.isArray(platform.ids) ? platform.ids.slice() : [];
  const onCar = new Set(ids);
  // 1) 未尝试的上车项里剔掉「已经在车上」的（可能是未确认的写真的生效了）。
  const remainingAdd = remainingAddSaved.filter((id) => !onCar.has(id));
  const dropped = remainingAddSaved.length - remainingAdd.length;
  // 2) 下车项按平台当前车序重建；固定区与本轮已上车新品不参与下车，且下车量不超剩余配额。
  const fixed = new Set(Array.isArray(cursor.fixedIds) ? cursor.fixedIds.map(Number) : []);
  const alreadyAdded = new Set([
    ...(Array.isArray(cursor.added) ? cursor.added : []),
    ...savedAdd,
  ].map(Number));
  const evictable = ids.filter((id) => !fixed.has(id) && !alreadyAdded.has(id));
  const evictQuota = Math.min(remainingEvictSaved.length, remainingAdd.length, evictable.length);
  const addOnly = !evictable.length && remainingAdd.length > 0
    ? { evict: [], add: remainingAdd }
    : null;
  const finalPlan = addOnly || {
    evict: evictable.slice(0, evictQuota),
    add: remainingAdd.slice(0, remainingEvictSaved.length < remainingAdd.length ? remainingAdd.length : evictQuota),
  };
  if (!finalPlan.add.length && !finalPlan.evict.length) {
    if (remainingEvictSaved.length && !ids.length) {
      return {
        verdict: RESUME_VERDICT.EMPTY,
        action: RESUME_ACTION.STOP,
        plan: { evict: [], add: [] },
        cart: ids,
        liveStreamId: platform.liveStreamId,
        note: '',
        message: '恢复前对账：车上已经没有商品，且没有剩余可上车的货，本批换车结束',
      };
    }
    return {
      verdict: RESUME_VERDICT.OK,
      action: RESUME_ACTION.STOP,
      plan: { evict: [], add: [] },
      cart: ids,
      liveStreamId: platform.liveStreamId,
      note: '',
      message: '恢复前对账：本批计划已执行完（车上 ' + ids.length + ' 件），不需要继续；要再换一批请重新发起',
    };
  }

  // P2-7：plan.evict = evictable.slice(0, pairs) 恒使 length===pairs，旧比较是恒假；
  // 且只比首元素会漏掉后续项变化。改为逐项比对实际下车计划与台账剩余，
  // addOnly 分支 finalPlan.evict 为空、与 remainingEvictSaved 不等即判 changed。
  const evictChanged = finalPlan.evict.length !== remainingEvictSaved.length
    || finalPlan.evict.some((id, i) => id !== remainingEvictSaved[i]);
  const addChanged = finalPlan.add.length !== remainingAddSaved.length
    || finalPlan.add.some((id, i) => id !== remainingAddSaved[i]);
  const changed = dropped > 0 || evictChanged || addChanged;
  const note = changed
    ? '恢复前对账：车上集合已变，已按平台现状重建本批计划（剩余 ' + finalPlan.add.length + ' 对'
      + (dropped ? '，其中 ' + dropped + ' 件已在车上不再重复上车' : '') + '）'
    : '恢复前对账：车上集合与上次一致，从断点继续';
  return {
    verdict: changed ? RESUME_VERDICT.CART_CHANGED : RESUME_VERDICT.OK,
    action: changed ? RESUME_ACTION.REBUILD : RESUME_ACTION.CONTINUE,
    plan: finalPlan,
    cart: ids,
    liveStreamId: platform.liveStreamId,
    note,
    message: '',
  };
}

/**
 * 备货的恢复对账。
 *
 * cursor:   { need, shelved, keyword, ... }
 * platform: { ok, reason, pending, keyword }
 *
 * 与补上架同理：积压数变了就按当前积压继续，绝不按「上次还剩 N 件」硬凑 N 次写；
 * 关键词变了（用户改了任务配置）就按新词继续，不拿旧词去搜。
 */
export function planStockResume({ cursor = {}, platform = {} } = {}) {
  const blocked = blockedByPlatform(platform);
  if (blocked) return { ...blocked, keyword: '', need: 0 };
  const need = Math.max(0, Number(cursor.need) || 0);
  const shelved = Math.max(0, Number(cursor.shelved) || 0);
  const keyword = String(platform.keyword === undefined ? cursor.keyword : platform.keyword || '').trim();
  if (!keyword) {
    return {
      verdict: RESUME_VERDICT.NO_CURSOR,
      action: RESUME_ACTION.BLOCK,
      note: '',
      message: '恢复前对账：没有可用的关键词（本机关键词库为空，且任务没配关键词），未做任何写入',
      keyword: '',
      need: 0,
    };
  }
  if (!need) {
    return {
      verdict: RESUME_VERDICT.NO_CURSOR,
      action: RESUME_ACTION.BLOCK,
      note: '',
      message: '没有可恢复的备货进度：本机没有这个任务的游标，请重新「开始备货」',
      keyword,
      need,
    };
  }
  if (shelved >= need) {
    return {
      verdict: RESUME_VERDICT.OK,
      action: RESUME_ACTION.STOP,
      note: '',
      message: '恢复前对账：本批已经备够（' + shelved + '/' + need + ' 件），不需要继续',
      keyword,
      need,
    };
  }
  const hadKeyword = String(cursor.keyword || '').trim();
  const pending = Math.max(0, Number(platform.pending) || 0);
  if (hadKeyword && hadKeyword !== keyword) {
    return {
      verdict: RESUME_VERDICT.CART_CHANGED,
      action: RESUME_ACTION.REBUILD,
      note: '恢复前对账：关键词已变（「' + hadKeyword + '」→「' + keyword + '」），已按新关键词继续',
      message: '',
      keyword,
      need,
    };
  }
  return {
    verdict: RESUME_VERDICT.OK,
    action: RESUME_ACTION.CONTINUE,
    note: '恢复前对账：登录态可读、关键词未变，从断点继续（已上货架 ' + shelved + '/' + need
      + ' 件' + (pending ? '，积压 ' + pending + ' 件' : '') + '）',
    message: '',
    keyword,
    need,
  };
}
