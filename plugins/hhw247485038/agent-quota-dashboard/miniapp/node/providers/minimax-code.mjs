// M Plan quota for the account the user authorized for this dashboard.

import { readPlanQuota } from '../quota-core.mjs';
import { providerShell } from '../provider-cli.mjs';

export async function readMiniMaxCode(authorization) {
  const plan = await readPlanQuota(authorization);
  const provider = providerShell('minimax-code', 'MiniMax M Plan', '已授权账号 · M Plan 额度');

  if (plan.status !== 'available') {
    if (plan.reason === 'subscription-unavailable') {
      provider.status = 'auth-only';
      provider.note = '授权账号没有可用的 M Plan 额度窗口';
    } else if (plan.reason === 'quota-request-unavailable') {
      provider.note = 'M Plan 额度接口暂时不可用';
    } else {
      provider.status = 'signed-out';
      provider.note = plan.reason === 'authorization-required'
        ? '请在看板的凭据文件中配置 M Plan 订阅 Key'
        : '请检查 M Plan 订阅 Key 和所属站点';
    }
    return provider;
  }

  const general = plan.models[0];
  for (const [id, label, durationSeconds] of [
    ['interval', '5 小时窗口', 5 * 3_600],
    ['weekly', '每周窗口', 7 * 86_400],
  ]) {
    const source = general ? general[id] : undefined;
    if (!source) continue;
    const remaining = source.remainingPercent;
    const unlimited = remaining === 'unlimited';
    provider.windows.push({
      id,
      label,
      durationSeconds,
      remainingPercent: unlimited ? 100 : remaining,
      resetsInSeconds: source.resetsInSeconds,
      unlimited,
      unknown: false,
    });
  }
  provider.status = 'ok';
  return provider;
}
