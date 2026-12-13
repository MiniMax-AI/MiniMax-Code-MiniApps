// 小黄车与讲解的协议口径：纯函数，不发请求、不碰磁盘。
//
// 这一层为三件事服务，每一件都对应一次真实的事故形状：
//   1) 读车**失败**不能当空车。读不到就返回 failed，让调用方整轮跳过；
//      把「读不到」写成 [] 会让上层以为车空了，然后去补货——补的都是已经在车上的。
//   2) 成交件数**读不到**不能当 0。「0 件」是一个确凿结论（该清下车），
//      「读不到」是数据缺口（必须保留）。写混了会整车被误判成没成交。
//   3) 讲解有覆盖语义，但也有两条硬限制：同品重复 start 返回 21（视为已在讲），
//      两次 start 间隔不足会撞 120103005（操作过于频繁）。

/** 读小黄车当前内容。 */
export const ONSALE_PATH = '/rest/pc/live/assistant/dynamic/onsale';

/** 等开播 / 读当前直播间 ID（同一个接口）。 */
export const WAIT_ON_SALE_PATH = '/rest/pc/live/assistant/dynamic/waitOnSale';

/** 小黄车增删。 */
export const CART_MODIFY_PATH = '/rest/pc/live/assistant/shopCar/item/modify';

/** 开始讲解（覆盖语义，没有「结束讲解」这个动作）。 */
export const RECORD_START_PATH = '/rest/pc/live/assistant/shopCar/record/start';

/** 车上操作类型。平台只认这三个。 */
export const CART_OP = Object.freeze({ ADD: 'ADD', REMOVE: 'REMOVE', MOVE: 'MOVE' });

/** 「当前商品正在讲解中」：同品重复 start 的平台返回码。 */
export const CODE_ALREADY_EXPLAINING = 21;
/** 「操作过于频繁」：讲解间隔太短。 */
export const CODE_EXPLAIN_TOO_FREQUENT = 120103005;
/** 讲解之间的最小安全间隔（毫秒）。低于它必撞 120103005。 */
export const EXPLAIN_MIN_INTERVAL_MS = 2500;

/** 等待时的安全余量（毫秒）：吸收定时器抖动与登记→发出之间的开销。 */
export const EXPLAIN_INTERVAL_MARGIN_MS = 50;

/** 小黄车目标容量（平台上限 200，留出轮换余量后由用户按需调整）。 */
export const CART_TARGET = 200;

/** 单次 cart_modify 的批量上限。太大批量一旦失败会整批不进车，且更容易撞风控。 */
export const CART_BATCH = 50;

/** 快照过期：平台判定「你提交的车上快照已经过期」的两个文案。 */
export const SNAPSHOT_STALE_TEXTS = Object.freeze(['已产生变更', '请刷新']);

/** 容量满：车上已达上限，继续 ADD 必失败。 */
export const CAPACITY_FULL_TEXT = '超过最大可挂车商品数';

/**
 * 连续多少轮「快照过期且刷新失败」才判定直播间/会话可能已失效。
 * 单轮瞬态（刷新重试成功）不计入，避免一次抖动就把整场停掉。
 */
export const SNAPSHOT_STALE_INVALID_THRESHOLD = 3;

/** 读车结果的三态。 */
export const CART_READ = Object.freeze({
  OK: 'ok',        // 读到了，ids 是真值（可能为空数组 = 车里确实没货）
  FAILED: 'failed', // 没读到（网络/结构/业务失败）—— 不能当空车
});

/**
 * 严格整数解析：解析不出来返回 null（= 不知道），绝不返回 0。
 *
 * 只认整数 / 纯整数字符串 / 千分位整数字符串：
 *   true   -> null（bool 是 int 的子类，不能当 1 件成交）
 *   3.9    -> null（小数形态说明字段语义变了，不猜成 39）
 *   {}     -> null（不做「抠数字」）
 *   "-3"   -> null（成交件数没有负数）
 *   "0"    -> 0（这是确凿的 0）
 */
export function strictInt(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return null;
  if (typeof value === 'number') return Number.isInteger(value) && value >= 0 ? value : null;
  if (typeof value === 'string') {
    let body = value.trim();
    if (!body) return null;
    if (body.includes(',')) {
      const groups = body.split(',');
      if (groups[0].length < 1 || groups[0].length > 3) return null;
      if (!groups.every((g, i) => (i === 0 ? /^[0-9]+$/.test(g) : /^[0-9]{3}$/.test(g)))) return null;
      body = groups.join('');
    } else if (!/^[0-9]+$/.test(body)) {
      return null;
    }
    const n = Number(body);
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
  }
  return null;
}

/** 从一张车上卡片解析「本场成交件数」：dataIndexAreaList 里 key 为「成交/库存」的值形如「3/5000」。 */
export function soldFromCard(card) {
  if (!card || typeof card !== 'object' || Array.isArray(card)) return null;
  const areas = card.dataIndexAreaList;
  if (!Array.isArray(areas)) {
    // 兜底字段名：命中且能解析才返回（含确凿 0）；解析不出就继续试下一个，
    // 一个都不中才是「不知道」。绝不把「不知道」写成 0。
    for (const key of ['soldCount', 'soldCountThirtyDays', 'paySuccessNum']) {
      if (key in card) {
        const got = strictInt(card[key]);
        if (got !== null) return got;
      }
    }
    return null;
  }
  for (const area of areas) {
    if (!area || typeof area !== 'object' || Array.isArray(area)) continue;
    if (area.key !== '成交/库存') continue;
    const v = area.value;
    if (v === null || v === undefined || typeof v === 'boolean') return null;
    if (typeof v === 'number') return strictInt(v);
    if (typeof v !== 'string') return null;
    // 只取斜杠前那一段，且那段必须严格是整数（"3.5/5" 不能被拼成 35）。
    return strictInt(v.split('/', 1)[0]);
  }
  // 没找到「成交/库存」项：不回退到别的字段（否则可能拿到全场统计）。
  return null;
}

/**
 * 解析 onsale 响应：{ ids, sales, dupCount, reason }。
 *
 * ids   车上商品 ID（保序去重）。讲解切换瞬间平台会对同一商品返回两张卡片，
 *       不去重会让快照多算一个 -> 后续 cart_modify 全部报「已产生变更」。
 * sales { id -> 成交件数 | null }，null 表示「读不到」，不是 0。
 *
 * 返回 ok=false 时调用方必须按「读车失败」处理，不能当作空车。
 */
export function parseOnsale(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, ids: [], sales: {}, dupCount: 0, reason: '平台没有返回小黄车数据', totalCards: 0 };
  }
  const data = body.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, ids: [], sales: {}, dupCount: 0, reason: '小黄车数据结构与预期不符', totalCards: 0 };
  }
  const cards = data.commodityCardList;
  if (!Array.isArray(cards)) {
    return { ok: false, ids: [], sales: {}, dupCount: 0, reason: '小黄车商品列表格式与预期不符', totalCards: 0 };
  }
  const ids = [];
  const seen = new Set();
  const sales = {};
  let dupCount = 0;
  for (const card of cards) {
    if (!card || typeof card !== 'object' || Array.isArray(card)) continue;
    const cid = strictInt(card.commodityId);
    if (cid === null) continue;
    sales[cid] = soldFromCard(card); // 同一 id 的重复卡片以最后一张为准
    if (seen.has(cid)) { dupCount += 1; continue; }
    seen.add(cid);
    ids.push(cid);
  }
  return { ok: true, ids, sales, dupCount, reason: null, totalCards: cards.length };
}

/**
 * 读「当前正在讲解」的商品：waitOnSale 的 data.shopCarItem.recordingItemList 里
 * recordStatus==1 的项。列表为空 / 字段缺失都返回 null（= 没有在讲，或读不到）。
 *
 * 这里刻意不区分「没有在讲」与「读不到」：这个值只用来显示与一致性告警，
 * 不作为任何写操作的依据。
 */
export function explainingItemId(body) {
  if (!body || typeof body !== 'object') return null;
  const data = body.data;
  if (!data || typeof data !== 'object') return null;
  const sc = data.shopCarItem;
  if (!sc || typeof sc !== 'object') return null;
  const list = sc.recordingItemList;
  if (!Array.isArray(list) || !list.length) return null;
  for (const it of list) {
    if (!it || typeof it !== 'object') continue;
    const status = Number(it.recordStatus);
    if (Number.isFinite(status) && status === 1) {
      const id = strictInt(it.itemId);
      return id === null ? null : id;
    }
  }
  return null;
}

/**
 * 归一化直播间 ID：只认正整数（数字或纯数字串）。
 *
 * 任何其它形态一律 null。把「看着像 ID」的东西传下去，平台只会回「直播不存在」
 * 这类看起来像业务失败的响应，排查时看不到「其实是 ID 形态不对」。
 */
export function normalizeLiveStreamId(raw) {
  // 只认正整数：strictInt 把 "0" 解析成确凿的 0，但 0 不是任何一场直播。
  // 放过去平台只会回「直播不存在」这类看着像业务失败的错误，排查时看不出是 ID 形态不对。
  const n = strictInt(raw);
  return n === null || n <= 0 ? null : n;
}

/** 直播间 ID 在界面/日志/快照里的脱敏显示：只留末 3 位。 */
export function maskLiveStreamId(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '—';
  if (s.length <= 3) return '***';
  return '***' + s.slice(-3);
}

/** 从 waitOnSale 响应里取当前直播间 ID（找不到返回 null，绝不硬编码默认值）。 */
export function liveStreamIdFrom(body) {
  if (!body || typeof body !== 'object') return null;
  const data = body.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  return normalizeLiveStreamId(data.liveStreamId);
}

/** 业务错误文案（拿不到返回空串）。 */
export function cartErrorText(body) {
  if (!body || typeof body !== 'object') return '';
  for (const key of ['error_msg', 'errorMsg', 'msg', 'message']) {
    const v = body[key];
    if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 200);
  }
  return '';
}

/** 随车写入失败是否属于「快照过期」——需要先重读车上快照再重试一次的那一类。 */
export function isSnapshotStale(text) {
  const s = String(text ?? '');
  return SNAPSHOT_STALE_TEXTS.some((k) => s.includes(k));
}

/** 随车写入失败是否属于「容量满」。 */
export function isCapacityFull(text) {
  return String(text ?? '').includes(CAPACITY_FULL_TEXT);
}

/** 从「商品不在架」错误文案里取被拒的商品 ID（只认最后一个冒号之后那一段）。 */
export function parseNotOnShelfIds(text) {
  const s = String(text ?? '');
  if (!s || !s.includes('不在架')) return [];
  const idx = s.lastIndexOf(':');
  if (idx < 0) return [];
  const tail = s.slice(idx + 1);
  const out = [];
  const seen = new Set();
  for (const chunk of tail.split(/[^0-9]+/)) {
    if (!chunk) continue;
    const n = Number(chunk);
    if (!Number.isSafeInteger(n)) continue;
    if (seen.has(n)) continue;
    seen.add(n);
    out.push(n);
  }
  return out;
}

/**
 * 讲解结果分类。平台事实三条：
 *   - 覆盖语义：不需要先「结束讲解」，直接对下一个 start 就会自动覆盖；
 *   - 同品重复 start 返回 21「当前商品正在讲解中」——等价于「它已经在讲」，
 *     视为成功（不能当成失败去重试，那只会再撞一次 21）；
 *   - 两次 start 间隔太短返回 120103005「操作过于频繁」——必须退避后重试一次，
 *     仍失败就跳过本商品，不许硬撞。
 *
 * 返回 kind ∈ success | already | tooFast | failure。
 */
export function classifyExplain(body) {
  if (!body || typeof body !== 'object') {
    return { kind: 'failure', code: null, text: '平台没有返回可判定的讲解结果' };
  }
  const text = cartErrorText(body);
  const code = strictInt(body.result);
  const rawResult = body.result;
  if (text && code === CODE_ALREADY_EXPLAINING) {
    return { kind: 'already', code, text };
  }
  if (Number.isFinite(Number(rawResult)) && Number(rawResult) === CODE_ALREADY_EXPLAINING) {
    return { kind: 'already', code: CODE_ALREADY_EXPLAINING, text };
  }
  if (/正在讲解中/.test(text)) return { kind: 'already', code, text };
  if (Number.isFinite(Number(rawResult)) && Number(rawResult) === CODE_EXPLAIN_TOO_FREQUENT) {
    return { kind: 'tooFast', code: CODE_EXPLAIN_TOO_FREQUENT, text };
  }
  if (/频繁/.test(text)) return { kind: 'tooFast', code, text };
  if (!text && (rawResult === 1 || rawResult === '1' || rawResult === true)) {
    return { kind: 'success', code: 1, text: '' };
  }
  return { kind: 'failure', code: Number.isFinite(code) ? code : null, text: text || '平台未给出讲解失败原因' };
}

/**
 * 讲解节流：同账号两次 start 之间至少间隔 EXPLAIN_MIN_INTERVAL_MS。
 *
 * 为什么不是「一个固定 sleep」：用户可能连着点两个不同商品，间隔取决于上一次
 * 真正发出去的时刻，而不是这一次的待办时长。所以按「上次发送时间 + 最小间隔」
 * 算剩余等待，并且**由调用方确定性地传入时钟**，测试才能断言这条限制。
 */
export function explainWaitMs(lastSentAt, now, minIntervalMs = EXPLAIN_MIN_INTERVAL_MS) {
  const last = Number(lastSentAt) || 0;
  if (!last) return 0;
  const t = Number(now) || 0;
  const interval = Math.max(0, Number(minIntervalMs) || 0);
  const elapsed = t - last;
  if (elapsed >= interval) return 0;
  // 余量：定时器的实际触发时刻总比要求晚几毫秒，而且「登记发出时间」到「请求真的
  // 落到网络上」之间还有开销。只等 interval - elapsed 会让真实间隔偶尔差几十毫秒，
  // 平台那边就是 120103005。多等一个余量远比撞一次风控便宜。
  return interval - Math.max(0, elapsed) + EXPLAIN_INTERVAL_MARGIN_MS;
}

/**
 * 结算判定的**前提**：读车必须成功。
 *
 * 这是本阶段最重要的护栏：一次读车失败不能把「所有非固定商品」当成无成交清下车。
 * 读不到时整轮跳过（skip），而不是当作空车继续清理。
 */
export function settlementGate(readResult) {
  if (!readResult || readResult.ok !== true) {
    return { allowed: false, reason: 'read_failed', message: '读小黄车失败，本轮跳过结算（不清车、不升级，下轮再试）' };
  }
  return { allowed: true, reason: 'ok', message: '' };
}

/**
 * 结算默认豁免：通过本工具上过车、且上车之后尚未成功讲过一轮的商品，默认保留一个讲解窗口。
 * 纯函数：只读 localRows，不改入参。旧记录缺 lastExplainedAt 按 0 处理（向后兼容）。
 */
export function defaultSettleExemptIds(localRows = []) {
  const out = [];
  for (const row of Array.isArray(localRows) ? localRows : []) {
    const id = Number(row && row.relItemId);
    if (!Number.isSafeInteger(id) || id <= 0) continue;
    const added = Number(row.cartAddedAt) || 0;
    if (!(added > 0)) continue;
    const explained = Number(row.lastExplainedAt) || 0;
    if (explained >= added) continue;
    out.push(id);
  }
  return out;
}

/**
 * 判定结算要做什么（纯计算，不写任何东西）。
 *
 *   upgrade  车上成交 > 0 且不在固定区 -> 应升级为固定
 *   remove   车上、非固定、非豁免、且 sales 里有**确凿 0** -> 应清下车
 *   keep     其余（成交 > 0 / 读不到 / 豁免 / 固定区）
 *
 * 口径关键：只有 sales[id] === 0 才进 remove。sales[id] === null（读不到）一律保留，
 * 因为「读不到」不是「没成交」。
 */
export function planSettlement({ onCarIds = [], sales = {}, fixedIds = [], exemptIds = [] } = {}) {
  const fixed = new Set((fixedIds || []).map((x) => Number(x)));
  const exempt = new Set((exemptIds || []).map((x) => Number(x)));
  const upgrade = [];
  const remove = [];
  const keep = [];
  const unknown = [];
  const exempted = [];
  for (const raw of onCarIds || []) {
    const id = Number(raw);
    if (!Number.isSafeInteger(id)) continue;
    const sold = sales[id];
    if (sold === null || sold === undefined) { unknown.push(id); keep.push(id); continue; }
    if (sold > 0) {
      if (!fixed.has(id)) upgrade.push(id);
      keep.push(id);
      continue;
    }
    // sold === 0：确凿没成交
    if (fixed.has(id)) { keep.push(id); continue; }
    if (exempt.has(id)) { keep.push(id); exempted.push(id); continue; }
    remove.push(id);
  }
  return { upgrade, remove, keep, unknown, exempt: exempted };
}

/**
 * 写车的请求体。语义（对齐平台抓包）：
 *   itemIds    操作前车上完整快照（平台用它做前置校验，不匹配报「已产生变更」）
 *   opType     ADD / REMOVE / MOVE
 *   opItemIds  ADD/MOVE：操作后应在车的完整列表（MOVE 时顺序即目标序）
 *              REMOVE：本次要下车的列表（平台按 itemIds - opItemIds 得到剩余）
 */
export function buildCartModifyPayload({ liveStreamId, beforeIds, afterIds, opType } = {}) {
  const op = String(opType || '').toUpperCase();
  if (![CART_OP.ADD, CART_OP.REMOVE, CART_OP.MOVE].includes(op)) return null;
  const live = normalizeLiveStreamId(liveStreamId);
  if (live === null) return null;
  const before = (Array.isArray(beforeIds) ? beforeIds : []).map((x) => Number(x)).filter((x) => Number.isSafeInteger(x));
  const after = (Array.isArray(afterIds) ? afterIds : []).map((x) => Number(x)).filter((x) => Number.isSafeInteger(x));
  return {
    liveStreamId: String(live),
    itemIds: before,
    opType: op,
    opItemIds: after,
  };
}

/**
 * 快照过期重试时按新快照重算目标列表（P0-1）。
 *
 * 纯函数：不改入参、不发请求。三种 op 的目标语义不同：
 *   ADD    目标是操作后完整车况；只补「本次真增量里仍不在新快照」的那批，
 *          保留新快照里新出现的商品——绝不复活别处撤下的商品，也不挤掉新商品。
 *   REMOVE 目标是「本次待删列表」；只删仍在新快照上的，结果车况由 writeCart 算。
 *   MOVE   目标是操作后的完整顺序；成员集合被别处改动时放弃自动重试，交回用户确认。
 *
 * 返回 { action: 'retry' | 'noop' | 'abort', afterIds, reason }。
 */
export function recomputeCartRetryTarget({ opType, origBefore = [], origAfter = [], freshIds = [] } = {}) {
  const op = String(opType || '').toUpperCase();
  const before = Array.isArray(origBefore) ? origBefore.map(Number).filter(Number.isSafeInteger) : [];
  const after = Array.isArray(origAfter) ? origAfter.map(Number).filter(Number.isSafeInteger) : [];
  const fresh = Array.isArray(freshIds) ? freshIds.map(Number).filter(Number.isSafeInteger) : [];
  const freshSet = new Set(fresh);

  if (op === CART_OP.ADD) {
    const beforeSet = new Set(before);
    const delta = after.filter((x) => !beforeSet.has(x));
    const missing = delta.filter((x) => !freshSet.has(x));
    if (!missing.length) return { action: 'noop', afterIds: fresh, reason: '目标商品均已在新车况中' };
    return { action: 'retry', afterIds: fresh.concat(missing), reason: '' };
  }
  if (op === CART_OP.REMOVE) {
    const drop = after.filter((x) => freshSet.has(x));
    if (!drop.length) return { action: 'noop', afterIds: [], reason: '待下车商品均已不在车上' };
    return { action: 'retry', afterIds: drop, reason: '' };
  }
  if (op === CART_OP.MOVE) {
    const beforeSet = new Set(before);
    const sameMembers = fresh.length === beforeSet.size && fresh.every((x) => beforeSet.has(x));
    if (!sameMembers) {
      return {
        action: 'abort', afterIds: [],
        reason: '车况成员已变动（有新增或撤下商品），取消自动重试 MOVE，请重读车况后确认',
      };
    }
    return { action: 'retry', afterIds: after, reason: '' };
  }
  return { action: 'abort', afterIds: [], reason: '未知操作类型，取消自动重试' };
}

/** 讲解请求体。itemId 必须是正整数，否则平台只会回一个看着像业务的失败。 */
export function buildRecordStartPayload({ liveStreamId, itemId, setLatest = true } = {}) {
  const live = normalizeLiveStreamId(liveStreamId);
  const item = strictInt(itemId);
  // 商品 ID 必须是正整数：0 与空值都不是「某件商品」，平台只会回一个看着像业务
  // 失败的响应（例如「直播不存在」），排查时看不出其实是 ID 形态不对。
  if (live === null || item === null || item <= 0) return null;
  return { liveStreamId: String(live), itemId: item, setLatest: Boolean(setLatest) };
}

/** 探测开播的请求体。 */
export const WAIT_ON_SALE_PAYLOAD = Object.freeze({ version: 2 });
