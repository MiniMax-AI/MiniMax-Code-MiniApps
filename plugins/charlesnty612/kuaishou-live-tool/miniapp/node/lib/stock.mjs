// 备货（E5）的判定层：决定「这一步备哪一件、什么时候换去搜索、搜完了怎么退避」。
// 纯计算：不发请求、不碰磁盘、不看真实时钟。
//
// 备货与「自动补上架（D6）」是同一件平台动作（加推广货架）的两条驱动线，所以这一层
// 必须把「谁在负责上架」讲清楚，否则两条线会各自挑同一条商品去写：
//
//   备货（本层，常驻）  = 积压优先消化一条 → 再用当前关键词搜新品补货架；
//                        它属于「自动更换商品」这条循环，跟车与讲解一起跑。
//   自动补上架（D6）    = 只消化本地积压，一条一条来，用户显式启动。
//
// 两条线**不共享写入职责**：谁在跑，另一条就不许启动（见 SHELF_OWNER），冲突时给
// 可读原因。这不只是「避免重复写」——同一条商品被两条线各写一次，就是两次非幂等
// 写，平台那边会真的加两次或直接拒一次，而本地账只记得一次。
//
// 顺序为什么是「积压优先」：积压是已经入库、已经付过搜索配额的商品，把它们先推上架，
// 用户马上就能在车里挂上；反过来先搜新品，积压会越堆越多却一件也上不去。

/** 备货的默认参数（风控值是硬下限，不是审美偏好）。 */
export const STOCK_DEFAULTS = Object.freeze({
  need: 10,                 // 一次备货要补够多少件
  maxNeed: 100,
  intervalMs: 10000,        // 两次加货架之间：平台实测必须 ≥10 秒/条
  minIntervalMs: 10000,
  pageIntervalMs: 2000,     // 翻页间隔（第 1 页不等）
  maxPages: 20,
  idleThreshold: 3,         // 同一个词连续空转多少次后开始退避
});

/** 一步的结论（界面按这些分类计数）。 */
export const STOCK_STEP = Object.freeze({
  BACKLOG: 'backlog',           // 这一步消化的是积压
  SEARCH: 'search',             // 这一步补的是搜索到的新品
  SKIPPED: 'skipped',           // 跳过（零销量 / 重复 / 已在货架）
  FAILED: 'failed',             // 平台明确拒绝
  UNKNOWN: 'unknown',           // 没拿到确认：不重发，标待确认
  AUTH: 'auth',                 // 需手动授权：永久搁置
  DONE: 'done',                 // 本轮备够 / 没有可备的
  EMPTY: 'empty',               // 既没有积压也没有搜索页可用
  ERROR: 'error',               // 请求异常（临时态）
});

export const STOCK_STEP_TEXT = Object.freeze({
  [STOCK_STEP.BACKLOG]: '消化积压',
  [STOCK_STEP.SEARCH]: '搜索补货架',
  [STOCK_STEP.SKIPPED]: '跳过',
  [STOCK_STEP.FAILED]: '平台拒绝',
  [STOCK_STEP.UNKNOWN]: '待确认（未重发）',
  [STOCK_STEP.AUTH]: '需手动授权',
  [STOCK_STEP.DONE]: '本轮已备够',
  [STOCK_STEP.EMPTY]: '没有可备的',
  [STOCK_STEP.ERROR]: '请求异常',
});

/** 上架职责的两种归属：同一账号同一时刻只能有一个。 */
export const SHELF_OWNER = Object.freeze({
  STOCK: 'stock',
  BACKLOG: 'backlog',
  NONE: 'none',
});

/** 「谁在负责上架」的一句话：与参考实现同一口径（开着自动更换就由它备货）。 */
export function shelfOwnerText(owner) {
  if (owner === SHELF_OWNER.STOCK) {
    return '备货已开：上架由备货负责（自动补上架要等备货结束才能启动）';
  }
  if (owner === SHELF_OWNER.BACKLOG) {
    return '备货已关：上架由自动补上架负责（备货要等它结束才能启动）';
  }
  return '备货已关：当前没有任务在负责上架';
}

/** 参数归一：低于 10 秒的间隔一律夹到 10 秒（这是平台风控值）。 */
export function normalizeStockConfig({ need, intervalMs, pageIntervalMs, maxPages } = {}) {
  const n = Math.trunc(Number(need));
  const count = Number.isFinite(n) && n > 0 ? Math.min(STOCK_DEFAULTS.maxNeed, n) : STOCK_DEFAULTS.need;
  const iv = Math.trunc(Number(intervalMs));
  const interval = Number.isFinite(iv) && iv > 0
    ? Math.max(STOCK_DEFAULTS.minIntervalMs, iv)
    : STOCK_DEFAULTS.intervalMs;
  const pv = Math.trunc(Number(pageIntervalMs));
  const page = Number.isFinite(pv) && pv >= 0 ? pv : STOCK_DEFAULTS.pageIntervalMs;
  const mp = Math.trunc(Number(maxPages));
  const pages = Number.isFinite(mp) && mp > 0 ? Math.min(100, mp) : STOCK_DEFAULTS.maxPages;
  return { need: count, intervalMs: interval, pageIntervalMs: page, maxPages: pages };
}

/**
 * 空转退避：同一个词连续搜不到可上架商品时，重搜的间隔按档放大。
 * 3 次内 1 倍；≥3 次 3 倍；≥10 次 6 倍；≥20 次 10 倍（与参考实现的档位一致）。
 *
 * 为什么要退避而不是继续每 10 秒搜一遍：空转也在打平台搜索接口。一个已经搜空的词
 * 连着搜一小时，既拿不到货，又把配额与风控额度烧完了。
 */
export function idleBackoffMs({ idleRounds = 0, baseMs = STOCK_DEFAULTS.intervalMs } = {}) {
  const base = Math.max(1, Math.trunc(Number(baseMs) || STOCK_DEFAULTS.intervalMs));
  const idle = Math.max(0, Math.trunc(Number(idleRounds) || 0));
  if (idle >= 20) return base * 10;
  if (idle >= 10) return base * 6;
  if (idle >= STOCK_DEFAULTS.idleThreshold) return base * 3;
  return base;
}

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/**
 * 从本地库里挑一条「可以现在去上架」的积压。
 *
 * 与自动补上架同一套判定（isBacklogPending 的三个终态：已上架 / 需人工 / 结果未知），
 * 另加一个**排除集**：本轮已经试过的商品不再重复挑，否则一步失败后下一步还会挑它，
 * 看起来在跑，其实一直在同一条上打转。
 *
 * 顺序：最新入库优先（与既有实现一致）。积压池底部往往是反复失败过的老货，
 * 先消化新货能让刚采进来的尽快上架，也不让一条坏行长期占着队首。
 */
export function pickStockBacklogRow(rows, {
  exclude = [], maxRetries = 3,
} = {}) {
  const skip = new Set((Array.isArray(exclude) ? exclude : []).map((x) => String(x)));
  const list = Array.isArray(rows) ? rows : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const row = list[i];
    if (!row || typeof row !== 'object') continue;
    const rel = String(row.relItemId || '').trim();
    if (!rel || skip.has(rel)) continue;
    if (num(row.shelvedAt) > 0) continue;
    if (num(row.authBlocked) > 0) continue;
    if (String(row.shelfState || '') === 'unknown') continue;
    if (num(row.shelfFails) >= Math.max(1, num(maxRetries) || 3)) continue;
    return row;
  }
  return null;
}

/** 本地库里还有多少条「还没上架、也不在终态」的积压（界面上的「剩余」）。 */
export function countStockBacklog(rows, { maxRetries = 3 } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const limit = Math.max(1, num(maxRetries) || 3);
  let pending = 0;
  for (const row of list) {
    if (!row || typeof row !== 'object') continue;
    if (!String(row.relItemId || '').trim()) continue;
    if (num(row.shelvedAt) > 0) continue;
    if (num(row.authBlocked) > 0) continue;
    if (String(row.shelfState || '') === 'unknown') continue;
    if (num(row.shelfFails) >= limit) continue;
    pending += 1;
  }
  return pending;
}

/**
 * 从当前搜索页里取下一个要上架的商品。
 *
 * 跳过三类（都不发请求，因此不消耗风控额度）：
 *   - 本词已见过（seen，跨页共享）：同一件货反复搜到很正常，反复 save 就不正常；
 *   - 本地库里已有：已经在库的商品该走积压线，不该再由搜索线写一次；
 *   - 平台已标 is_add：它已经在货架上，只记 seen，不重复加。
 *
 * 返回 { item, seenIds }。item 为 null 表示本页已无可用。
 */
export function nextSearchItem(pageItems, { seen = [], localIds = [] } = {}) {
  const seenSet = new Set((Array.isArray(seen) ? seen : []).map((x) => String(x)));
  const localSet = new Set((Array.isArray(localIds) ? localIds : []).map((x) => String(x)));
  const seenIds = [];
  for (const item of Array.isArray(pageItems) ? pageItems : []) {
    if (!item || typeof item !== 'object') continue;
    const rel = String(item.relItemId ?? '').trim();
    if (!rel) continue;
    if (seenSet.has(rel)) continue;
    seenIds.push(rel);
    if (localSet.has(rel)) continue;          // 已在库：交给积压线，不在这里重复写
    if (item.isAdded === true) continue;      // 平台说已在货架：只记 seen
    if (!String(item.distributeItemId ?? '').trim()) continue; // 缺分销 ID 永远加不上
    return { item, seenIds };
  }
  return { item: null, seenIds };
}

/** 备货进度：本批要备几件、已成几件、跳过几件、失败几件、剩多少。 */
export function stockProgress(cursor = {}) {
  const need = Math.max(0, num(cursor.need) || STOCK_DEFAULTS.need);
  const shelved = Math.max(0, num(cursor.shelved));
  const skipped = Math.max(0, num(cursor.skipped));
  const failed = Math.max(0, num(cursor.failed));
  const backlogPicked = Math.max(0, num(cursor.backlogPicked));
  const remaining = Math.max(0, need - shelved);
  const done = cursor.phase === 'done' || (need > 0 && remaining === 0);
  const stopped = cursor.phase === 'stopped';
  let text;
  if (done) {
    text = '备货完成：本批 ' + need + ' 件，已上货架 ' + shelved + ' 件'
      + (skipped ? '，跳过 ' + skipped + ' 件' : '')
      + (failed ? '，失败 ' + failed + ' 件' : '');
  } else if (stopped) {
    text = '备货中途停止：已上货架 ' + shelved + '/' + need + ' 件，剩余 ' + remaining + ' 件'
      + (skipped ? '，跳过 ' + skipped + ' 件' : '')
      + (failed ? '，失败 ' + failed + ' 件' : '')
      + (cursor.stopText ? '；原因：' + cursor.stopText : '');
  } else {
    text = '进行中：已上货架 ' + shelved + '/' + need + ' 件，剩余 ' + remaining + ' 件'
      + (backlogPicked ? '（其中积压 ' + backlogPicked + ' 件）' : '')
      + (failed ? '，失败 ' + failed + ' 件' : '');
  }
  return {
    need, shelved, skipped, failed, remaining, backlogPicked,
    done, stopped, phase: String(cursor.phase || 'idle'), text,
    keyword: String(cursor.keyword || ''),
    pending: Math.max(0, num(cursor.pending)),
  };
}

/** 空游标。 */
export function emptyStockCursor({
  need = STOCK_DEFAULTS.need, keyword = '', intervalMs = STOCK_DEFAULTS.intervalMs,
  pageIntervalMs = STOCK_DEFAULTS.pageIntervalMs, maxPages = STOCK_DEFAULTS.maxPages,
  pending = 0, at = 0,
} = {}) {
  const cfg = normalizeStockConfig({ need, intervalMs, pageIntervalMs, maxPages });
  return {
    v: 1,
    keyword: String(keyword || ''),
    need: cfg.need,
    intervalMs: cfg.intervalMs,
    pageIntervalMs: cfg.pageIntervalMs,
    maxPages: cfg.maxPages,
    shelved: 0,
    skipped: 0,
    failed: 0,
    backlogPicked: 0,
    pending: Math.max(0, num(pending)),
    seen: [],
    tried: [],
    pageItems: [],
    pageNo: 0,
    pcursor: 0,
    pageExhausted: false,
    pageNoNew: 0,
    idleRounds: 0,
    phase: 'idle',
    stopReason: '',
    stopText: '',
    lastStep: '',
    lastDetail: '',
    startedAt: at,
    updatedAt: at,
  };
}

/** 一次备货动作之后要不要停下（备够 / 无可备 / 连续失败）。 */
export function stockShouldStop(cursor = {}, { maxConsecutiveFailures = 5 } = {}) {
  const need = Math.max(0, num(cursor.need));
  if (need && Math.max(0, num(cursor.shelved)) >= need) return { stop: true, reason: 'need_met' };
  if (num(cursor.consecutiveFailures) >= Math.max(1, num(maxConsecutiveFailures) || 5)) {
    return { stop: true, reason: 'failures' };
  }
  return { stop: false, reason: '' };
}

/**
 * 连续失败达上限时的「自动停线」标记（P1-21）。
 * 返回 true 表示本拍收尾就该停线，并把游标置为 stopped（附可读原因）。
 * 只认 failures：need_met 由 runStockStep 开头的守卫处理，登录态失效 / 用户停止等
 * 更具体的原因不在这里覆盖。
 */
export function autoStopPatch(cursor = {}) {
  const verdict = stockShouldStop(cursor);
  if (!verdict.stop || verdict.reason !== 'failures') return false;
  cursor.phase = 'stopped';
  cursor.stopText = '连续失败 ' + num(cursor.consecutiveFailures) + ' 次，已自动停线';
  return true;
}
