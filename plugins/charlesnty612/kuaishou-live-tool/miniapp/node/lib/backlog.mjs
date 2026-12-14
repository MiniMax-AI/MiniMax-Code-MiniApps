// 自动补上架（D6）的判定层：从「已入库未上架」的积压里挑一条去上架，
// 并把结果分成三类——可重试 / 不可重试 / 需人工。
//
// 为什么分类必须收在这一层：
//   1) 「平台没回话」（空响应、超时）与「平台明确拒绝」看起来都是失败，但前者
//      不代表没有执行。如果按失败处理，下一次就会再发一次写请求——那可能是重复上架。
//      本项目的口径是：**结果未知不自动重发**，改为标成「待确认」等人工判断。
//   2) 「需手动授权」的商品重试一百次也不会成功，必须永久搁置，否则会一直占着
//      队首、挡住后面的积压（越积越多但一条都不上架）。
//   3) 明确拒绝要累计次数，到上限就移出队列；否则同一条坏商品会被无限重试，
//      而用户只看到「一直失败」却不知道是哪一条。
//
// 本层纯计算：不读磁盘、不发请求、不碰时钟。

/** 积压消费的默认参数。 */
export const BACKLOG_DEFAULTS = Object.freeze({
  intervalMs: 12000,     // 每两条之间的等待
  minIntervalMs: 10000,  // 下限：低于 10 秒易触发平台限流，强制夹到 10 秒
  idlePollMs: 60000,     // 积压清空后的低速轮询间隔（新积压随时可能产生）
  maxRetries: 3,         // 明确拒绝累计到这个次数后移出自动队列
});

/** 单条积压的三种结局分类（界面按这三类分别计数）。 */
export const BACKLOG_KIND = Object.freeze({
  SHELVED: 'shelved',                 // 已上架
  RETRYABLE: 'retryable',             // 明确失败但还能再试
  NON_RETRYABLE: 'non_retryable',     // 不可重试（达到上限 / 缺关键 ID）
  MANUAL: 'manual',                   // 需人工（平台要求先手动授权一次）
  AWAITING_CONFIRM: 'awaiting_confirm', // 结果未知：不再自动写，等人工判断
});

export const BACKLOG_KIND_TEXT = Object.freeze({
  [BACKLOG_KIND.SHELVED]: '已上架',
  [BACKLOG_KIND.RETRYABLE]: '可重试失败',
  [BACKLOG_KIND.NON_RETRYABLE]: '不可重试',
  [BACKLOG_KIND.MANUAL]: '需人工授权',
  [BACKLOG_KIND.AWAITING_CONFIRM]: '待确认（未重发）',
});

/** 间隔归一：非法回落默认值；低于下限夹到下限（这是风控值，不是审美偏好）。 */
export function normalizeInterval(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return BACKLOG_DEFAULTS.intervalMs;
  return Math.max(BACKLOG_DEFAULTS.minIntervalMs, Math.round(n));
}

export function normalizeMaxRetries(v) {
  const n = Math.trunc(Number(v));
  if (!Number.isFinite(n) || n <= 0) return BACKLOG_DEFAULTS.maxRetries;
  return Math.min(10, n);
}

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** 这一行是否还该被自动补上架消费。 */
export function isBacklogPending(row, { maxRetries = BACKLOG_DEFAULTS.maxRetries } = {}) {
  if (!row || typeof row !== 'object') return false;
  if (!String(row.relItemId || '').trim()) return false;
  if (num(row.shelvedAt) > 0) return false;              // 已上架
  if (num(row.authBlocked) > 0) return false;            // 需人工授权：终态
  if (String(row.shelfState || '') === 'unknown') return false; // 结果未知：不自动重发
  if (num(row.shelfFails) >= normalizeMaxRetries(maxRetries)) return false; // 到上限
  return true;
}

/**
 * 挑一条积压：**最新入库的优先**（与既有实现一致）。
 *
 * 为什么不是最老的优先：积压池里老商品往往是反复失败过的（已经沉在底部），
 * 先消化新货能让「刚采进来的货尽快上架」，也避免一条坏行长期霸占队首。
 */
export function pickBacklogRow(rows, { maxRetries = BACKLOG_DEFAULTS.maxRetries } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (isBacklogPending(list[i], { maxRetries })) return list[i];
  }
  return null;
}

/** 积压分桶：界面上的「剩余 / 待确认 / 需人工 / 已到上限」都从这里算。 */
export function backlogBuckets(rows, { maxRetries = BACKLOG_DEFAULTS.maxRetries } = {}) {
  const out = {
    total: 0, shelved: 0, pending: 0, awaitingConfirm: 0, manual: 0, exhausted: 0, missingDist: 0,
  };
  const limit = normalizeMaxRetries(maxRetries);
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object') continue;
    out.total += 1;
    if (num(row.shelvedAt) > 0) { out.shelved += 1; continue; }
    if (num(row.authBlocked) > 0) { out.manual += 1; continue; }
    if (String(row.shelfState || '') === 'unknown') { out.awaitingConfirm += 1; continue; }
    if (num(row.shelfFails) >= limit) { out.exhausted += 1; continue; }
    out.pending += 1;
    if (!String(row.distributeItemId || '').trim()) out.missingDist += 1;
  }
  return out;
}

/**
 * 一次补上架的结果归类。
 *
 *   state           'success' | 'failure' | 'unknown'（来自加货架三态判定）
 *   authRequired    平台要求先手动授权
 *   hasDistributeId 本地是否有分销商品 ID（没有就永远加不了货架）
 *   shelfFails      本次之前已累计的明确拒绝次数
 *
 * 返回 { kind, counted, fatal }：
 *   counted=true 表示这次要计入「明确拒绝」次数（只有平台明确拒绝才算）
 *   fatal=true   表示这一行不再进入自动队列（需人工处理）
 */
export function classifyBacklogOutcome({
  state, authRequired = false, hasDistributeId = true,
  shelfFails = 0, maxRetries = BACKLOG_DEFAULTS.maxRetries,
} = {}) {
  if (!hasDistributeId) {
    // 缺分销商品 ID：任何重试都不可能成功，且拿空串去请求等于写错货架关系。
    return { kind: BACKLOG_KIND.NON_RETRYABLE, counted: false, fatal: true, reason: '缺少分销商品 ID' };
  }
  const limit = normalizeMaxRetries(maxRetries);
  if (state === 'success') return { kind: BACKLOG_KIND.SHELVED, counted: false, fatal: false, reason: '' };
  if (state === 'unknown') {
    return {
      kind: BACKLOG_KIND.AWAITING_CONFIRM, counted: false, fatal: true,
      reason: '平台没有给出明确结果，未再发写请求（避免重复上架）',
    };
  }
  if (authRequired) {
    return {
      kind: BACKLOG_KIND.MANUAL, counted: false, fatal: true,
      reason: '平台要求你到快手侧手动上架该商品一次完成授权',
    };
  }
  const next = num(shelfFails) + 1;
  if (next >= limit) {
    return {
      kind: BACKLOG_KIND.NON_RETRYABLE, counted: true, fatal: true,
      reason: '已连续失败 ' + next + ' 次（上限 ' + limit + ' 次），不再自动重试',
    };
  }
  return {
    kind: BACKLOG_KIND.RETRYABLE, counted: true, fatal: false,
    reason: '平台明确拒绝（第 ' + next + '/' + limit + ' 次），稍后会再试',
  };
}
