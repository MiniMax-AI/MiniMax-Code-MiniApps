// 补上架的执行层：挑一条积压 → 调一次加货架 → 按三态结果回写本地库。
//
// 这一层只做一件事：把「挑哪条、判成哪一类、写什么状态」串起来，真正的写入
// 仍然走本地库既有的形态（markShelfResult / markAuthBlocked），不另开一套字段。
//
// 三条不能让步的口径（与加货架服务层一致，这里不重复实现）：
//   - 结果未知（unknown）不自动重发，标成「待确认」交回人工；
//   - 需手动授权的商品永久搁置，且**不计入失败次数**（它不是「重试能好」的失败）；
//   - 明确拒绝才累计次数，到上限移出自动队列，避免同一条坏商品被无限重试。
import { BACKLOG_DEFAULTS, BACKLOG_KIND, classifyBacklogOutcome, normalizeMaxRetries } from './backlog.mjs';

/** 一步的结果状态。 */
export const BACKLOG_STEP = Object.freeze({
  EMPTY: 'empty',                     // 没有可消费的积压
  SHELVED: 'shelved',
  RETRYABLE: 'retryable',
  NON_RETRYABLE: 'non_retryable',
  MANUAL: 'manual',
  AWAITING_CONFIRM: 'awaiting_confirm',
  SESSION_INVALID: 'session_invalid',
  ERROR: 'error',
});

/**
 * 消费一条积压。
 *
 * 入参：
 *   rows         本地库当前行（含 shelvedAt / shelfFails / shelfState / authBlocked / distributeItemId）
 *   maxRetries   明确拒绝的累计上限
 *   pick         选行函数（默认最新优先，测试可注入）
 *   applyShelf   async ({ relItemId, distributeItemId, commissionId, sellerName }) => 三态结果
 *   markResult   async (relItemId, { state, authRequired, detail, fatal }) => void
 *
 * 返回 { status, relItemId, title, kind, detail, writeCalls }。
 */
export async function fillOneBacklog({
  rows = [], maxRetries = BACKLOG_DEFAULTS.maxRetries, row = null, applyShelf, markResult,
} = {}) {
  const limit = normalizeMaxRetries(maxRetries);
  const target = row || pickBacklogRowSafe(rows, limit);
  if (!target) return { status: BACKLOG_STEP.EMPTY, relItemId: '', title: '', kind: '', detail: '' };
  const rel = String(target.relItemId || '').trim();
  const title = String(target.title || '');
  const dist = String(target.distributeItemId || '').trim();

  const verdict = classifyBacklogOutcome({
    state: 'failure', authRequired: false, hasDistributeId: Boolean(dist),
    shelfFails: target.shelfFails, maxRetries: limit,
  });
  if (!dist) {
    // 缺分销商品 ID：不拿空串去请求（平台会把它当真实条件），直接移出自动队列。
    if (typeof markResult === 'function') {
      await markResult(rel, { state: 'failure', authRequired: false, detail: verdict.reason, fatal: true });
    }
    return {
      status: BACKLOG_STEP.NON_RETRYABLE, relItemId: rel, title,
      kind: BACKLOG_KIND.NON_RETRYABLE, detail: verdict.reason, writeCalls: 0,
    };
  }

  let out;
  try {
    out = await applyShelf({
      relItemId: rel,
      distributeItemId: dist,
      commissionId: target.bestCommissionId || null,
      sellerName: target.seller,
    });
  } catch (e) {
    // 异常不等同于「平台拒绝」：这一次什么都没确认，不累计拒绝次数，下一轮再试。
    return {
      status: BACKLOG_STEP.ERROR, relItemId: rel, title, kind: '',
      detail: '加货架请求异常：' + String(e?.message || e).slice(0, 120), writeCalls: 0,
    };
  }

  if (out && out.sessionInvalid) {
    return {
      status: BACKLOG_STEP.SESSION_INVALID, relItemId: rel, title, kind: '',
      detail: String(out.detail || '登录态已失效'), writeCalls: Number(out.writeCalls) || 0,
    };
  }

  const decided = classifyBacklogOutcome({
    state: out && out.state ? out.state : 'unknown',
    authRequired: Boolean(out && out.authRequired),
    hasDistributeId: true,
    shelfFails: target.shelfFails,
    maxRetries: limit,
  });

  if (typeof markResult === 'function') {
    await markResult(rel, {
      state: out && out.state ? out.state : 'unknown',
      authRequired: Boolean(out && out.authRequired),
      detail: String((out && out.detail) || decided.reason || '').slice(0, 200),
      fatal: Boolean(decided.fatal && decided.kind !== BACKLOG_KIND.SHELVED),
    });
  }

  const map = {
    [BACKLOG_KIND.SHELVED]: BACKLOG_STEP.SHELVED,
    [BACKLOG_KIND.RETRYABLE]: BACKLOG_STEP.RETRYABLE,
    [BACKLOG_KIND.NON_RETRYABLE]: BACKLOG_STEP.NON_RETRYABLE,
    [BACKLOG_KIND.MANUAL]: BACKLOG_STEP.MANUAL,
    [BACKLOG_KIND.AWAITING_CONFIRM]: BACKLOG_STEP.AWAITING_CONFIRM,
  };
  return {
    status: map[decided.kind] || BACKLOG_STEP.RETRYABLE,
    relItemId: rel,
    title,
    kind: decided.kind,
    detail: String((out && out.detail) || decided.reason || ''),
    writeCalls: Number(out && out.writeCalls) || 0,
  };
}

/** 选行小包装：把「最新优先」的口径固定在执行层，调用方不必各写一份。 */
function pickBacklogRowSafe(rows, limit) {
  const list = Array.isArray(rows) ? rows : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const row = list[i];
    if (!row || typeof row !== 'object') continue;
    if (Number(row.shelvedAt) > 0) continue;
    if (Number(row.authBlocked) > 0) continue;
    if (String(row.shelfState || '') === 'unknown') continue;
    if (Number(row.shelfFails) >= limit) continue;
    if (!String(row.relItemId || '').trim()) continue;
    return row;
  }
  return null;
}
