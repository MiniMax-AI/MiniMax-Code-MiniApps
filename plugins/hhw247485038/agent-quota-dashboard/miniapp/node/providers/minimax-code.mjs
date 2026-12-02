// The MiniMax Code account: the Token Plan quota windows the account has left.

import { readPlanQuota } from '../quota-core.mjs';
import { providerShell } from '../provider-cli.mjs';

export async function readMiniMaxCode() {
  const plan = await readPlanQuota();
  const provider = providerShell('minimax-code', 'MiniMax Code', '账号 Token Plan 接口');

  if (plan.status !== 'available') {
    provider.status = plan.reason === 'account-unavailable' ? 'signed-out' : 'error';
    provider.note =
      plan.reason === 'account-unavailable'
        ? '本机没有可用的账号凭证'
        : '账号额度接口暂时不可用';
    return provider;
  }

  provider.plan = plan.tier ?? '';
  const general = (plan.models ?? []).find((model) => model.name === 'general') ?? (plan.models ?? [])[0];
  for (const [id, label, durationSeconds] of [
    ['interval', '5 小时窗口', 5 * 3_600],
    ['weekly', '每周窗口', 7 * 86_400],
  ]) {
    const source = general ? general[id] : undefined;
    if (!source) continue;
    const remaining = source.remainingPercent;
    provider.windows.push({
      id,
      label,
      durationSeconds,
      remainingPercent: remaining === 'unlimited' ? 100 : Number(remaining) || 0,
      resetsInSeconds: id === 'interval' ? general?.intervalResetSeconds ?? 0 : general?.weeklyResetSeconds ?? 0,
      unlimited: remaining === 'unlimited',
      unknown: remaining === 'unknown',
    });
  }
  provider.status = 'ok';
  return provider;
}
