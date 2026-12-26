// 把变更记录变成人话。
// 优先调 Agent（Agent 拥有完整能力，可以直接调本 Mini App 的 MCP 工具）；
// 没有授权或调用失败时，退回结构化摘要，保证页面和 MCP 都有输出。

import { categoryLabel } from './categories.mjs';
import { hoursAgoIso } from './util.mjs';

export function buildDigest(changes, { category, hours = 24 } = {}) {
  const since = hoursAgoIso(hours);
  const rows = changes
    .filter((c) => (category && category !== 'all' ? c.category === category : true))
    .filter((c) => Date.parse(c.detectedAt) >= Date.parse(since))
    .slice(0, 120);

  if (!rows.length) {
    return {
      count: 0,
      since,
      text: `最近 ${hours} 小时内没有检测到页面变更。`,
      rows: [],
    };
  }

  const lines = rows.map((c) => {
    const diff = c.diff
      ?.filter((op) => op.type === 'add' || op.type === 'del')
      .slice(0, 6)
      .map((op) => `${op.type === 'add' ? '+' : '-'} ${op.text}`)
      .join('；');
    return [
      `- [${categoryLabel(c.category)}] ${c.targetName}（${c.detectedAt}）`,
      `  ${c.diffSummary}；关注点：${c.headline}`,
      diff ? `  片段：${diff}` : null,
    ].filter(Boolean).join('\n');
  });

  const byCategory = new Map();
  for (const row of rows) {
    byCategory.set(row.category, (byCategory.get(row.category) ?? 0) + 1);
  }
  const breakdown = [...byCategory.entries()]
    .map(([key, value]) => `${categoryLabel(key)} ${value} 条`)
    .join('，');

  return {
    count: rows.length,
    since,
    text: [
      `监控到 ${rows.length} 条网页变更（${breakdown}）：`,
      ...lines,
    ].join('\n'),
    rows,
  };
}

const PROMPT = [
  '你是「网页变更监控台」的分析师。下面是监控到的网页变更记录。',
  '请用中文写一段简明总结，回答「这些页面今天哪些变了」。',
  '要求：',
  '1. 按分类分组（价格页 / 库存页 / 公告页 / 竞品页 / 招聘页）说明关键变化；',
  '2. 价格写出具体数字变化方向，库存写出有货/缺货等状态变化，公告写出要点，竞品写出调价幅度，招聘写出岗位增减；',
  '3. 最后单列一行「需要关注」，挑出最值得人工确认的 1-3 条；',
  '4. 只使用下面给出的记录，不要编造，也不要使用本地文件或命令行工具。',
  '',
].join('\n');

export async function summarizeChanges(context, { changes, category, hours = 24, logger } = {}) {
  const digest = buildDigest(changes, { category, hours });
  if (!digest.count) {
    return { ok: true, text: digest.text, digest, source: 'empty' };
  }

  const agent = context?.agent;
  if (!agent || typeof agent.run !== 'function') {
    return { ok: false, text: digest.text, digest, source: 'digest', error: 'agent_unavailable' };
  }

  try {
    const result = await agent.run({
      text: `${PROMPT}\n${digest.text}`,
    });
    if (result?.status === 'finished' && result.text) {
      return { ok: true, text: result.text, digest, source: 'agent', sessionId: result.sessionId };
    }
    logger?.warn?.('web-watch.agent.summary.failed', { status: result?.status ?? 'unknown' });
    return {
      ok: false,
      text: digest.text,
      digest,
      source: 'digest',
      error: result?.error?.code ?? result?.status ?? 'agent_failed',
    };
  } catch (error) {
    const code = error?.code ?? error?.message ?? 'agent_failed';
    logger?.warn?.('web-watch.agent.summary.error', { error: String(code) });
    return { ok: false, text: digest.text, digest, source: 'digest', error: String(code) };
  }
}
