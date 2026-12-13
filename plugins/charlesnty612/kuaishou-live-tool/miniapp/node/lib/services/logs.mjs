// 日志与统计服务：从 domain.mjs 纯搬迁，无行为变更。
// 只依赖 ports/store/纯工具；共享助手以 deps 注入。
import { ok, fail, AppError } from '../result.mjs';
import { SYSTEM_ACCOUNT_ID, maskAccountLabel } from '../privacy.mjs';

export function createLogsService(deps) {
  const { logs, statsStore, find, accounts, log, now } = deps;

  async function svc_exportLogs(accountId) {
    const id = String(accountId ?? '');
    if (id !== SYSTEM_ACCOUNT_ID && !find(id)) {
      return fail(new AppError('ACCOUNT_NOT_FOUND', '账号不存在：' + id));
    }
    const out = await logs.exportText(id, { now: now });
    await log(SYSTEM_ACCOUNT_ID, 'info', 'log_export',
      '已导出 ' + maskAccountLabel(id) + ' 的运行日志（' + out.rows + ' 条）',
      { rows: out.rows, prunedBefore: out.stats.prunedBefore });
    return ok(out);
  }

  async function svc_recentLogs(accountId, limit = 200) {
    const rows = await logs.recent(String(accountId), limit);
    const stats = await logs.stats(String(accountId));
    return ok({ rows, stats });
  }

  async function svc_logAccounts() {
    const ids = [...accounts().map((a) => a.id), SYSTEM_ACCOUNT_ID];
    return ok(ids.map((id) => ({ id, label: id === SYSTEM_ACCOUNT_ID ? '系统' : id })));
  }

  async function svc_accountStats(accountId) {
    const id = String(accountId);
    if (id !== SYSTEM_ACCOUNT_ID && !find(id)) {
      return fail(new AppError('ACCOUNT_NOT_FOUND', '账号不存在：' + id));
    }
    return ok({ stats: statsStore.snapshot(id), log: await logs.stats(id) });
  }

  async function svc_startRound(accountId) {
    const id = String(accountId);
    if (!find(id)) return fail(new AppError('ACCOUNT_NOT_FOUND', '账号不存在：' + id));
    const stats = await statsStore.startRound(id);
    await log(id, 'info', 'round_start', '开始新一轮：本轮上车计数已清零，累计与讲解历史保留');
    return ok({ stats });
  }

  async function svc_recordCartAdded(accountId, n = 1) {
    const id = String(accountId);
    const stats = await statsStore.cartAdded(id, n);
    await log(id, 'info', 'cart_added', '上车成功 ' + n + ' 件', { round: stats.roundCarted, total: stats.totalCarted });
    return ok({ stats });
  }

  async function svc_recordExplained(accountId, itemId) {
    const id = String(accountId);
    const stats = await statsStore.explained(id, itemId);
    await log(id, 'info', 'explained', '开始讲解商品 ' + String(itemId).slice(0, 32), { total: stats.explainedTotal });
    return ok({ stats });
  }

  return {
    exportLogs: svc_exportLogs,
    recentLogs: svc_recentLogs,
    logAccounts: svc_logAccounts,
    accountStats: svc_accountStats,
    startRound: svc_startRound,
    recordCartAdded: svc_recordCartAdded,
    recordExplained: svc_recordExplained,
  };
}
