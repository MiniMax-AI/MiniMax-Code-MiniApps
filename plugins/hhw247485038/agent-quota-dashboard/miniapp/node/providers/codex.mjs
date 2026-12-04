// The Codex account: plan and rate-limit windows read from the official app server.

import { codexQuery, findCli, providerShell } from '../provider-cli.mjs';

const TIMEOUT_MS = 15_000;

/** One window of a Codex rate limit bucket, read from the account's own numbers. */
function windowFrom(raw, id, label) {
  if (!raw || typeof raw !== 'object') return undefined;
  const used = Number(raw.usedPercent);
  if (!Number.isFinite(used)) return undefined;
  const resetsAt = Number(raw.resetsAt);
  const resetsInSeconds =
    Number.isFinite(resetsAt) && resetsAt > 0 ? Math.max(0, Math.floor(resetsAt - Date.now() / 1000)) : 0;
  const minutes = Number(raw.windowDurationMins);
  const durationSeconds = Number.isFinite(minutes) && minutes > 0 ? minutes * 60 : undefined;
  const duration =
    Number.isFinite(minutes) && minutes > 0
      ? minutes % 1440 === 0
        ? `${minutes / 1440} 天`
        : minutes >= 60
          ? `${Math.round(minutes / 60)} 小时`
          : `${minutes} 分钟`
      : '';
  return {
    id,
    label: duration ? `${label}（${duration}）` : label,
    durationSeconds,
    remainingPercent: Math.max(0, Math.min(100, 100 - used)),
    resetsInSeconds,
  };
}

export async function readCodex() {
  const provider = providerShell('codex', 'Codex', 'codex app-server · account/rateLimits/read');

  const spec = findCli('codex', '@openai/codex');
  if (!spec) {
    provider.status = 'not-installed';
    provider.note = '未检测到 Codex CLI';
    return provider;
  }

  const answer = await codexQuery(spec, ['account/read', 'account/rateLimits/read'], TIMEOUT_MS);
  if (!answer.ok) {
    provider.status = 'error';
    provider.note = '读取 Codex 额度失败（CLI 未运行或未登录）';
    return provider;
  }

  const account = answer.answers['account/read'];
  const limits = answer.answers['account/rateLimits/read'];
  provider.plan = account?.account?.planType ?? limits?.rateLimits?.planType ?? '';
  if (!account?.account && !limits) {
    provider.status = 'signed-out';
    provider.note = 'Codex CLI 未登录';
    return provider;
  }

  const buckets = limits?.rateLimitsByLimitId ?? {};
  const ids = Object.keys(buckets);
  for (const limitId of ids.length ? ids : ['codex']) {
    const bucket = buckets[limitId] ?? limits?.rateLimits;
    if (!bucket) continue;
    const primary = windowFrom(bucket.primary, `${limitId}-primary`, '主窗口');
    const secondary = windowFrom(bucket.secondary, `${limitId}-secondary`, '次窗口');
    for (const item of [primary, secondary]) {
      if (item) provider.windows.push(item);
    }
  }

  provider.status = 'ok';
  if (!provider.windows.length) {
    provider.note = '当前账户没有可用的限额窗口';
  }
  return provider;
}
