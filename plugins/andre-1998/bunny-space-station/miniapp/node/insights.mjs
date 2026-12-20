// @ts-check

import path from 'node:path';
import fs from 'node:fs/promises';
import { factRootPaths, assertInsideRealpath } from './paths.mjs';
import { appendJsonl, readJsonl } from './store.mjs';
import { listAllFacts, listAllActions, listAllReviews, effectiveFacts, effectiveActions,
  isoWeekRangeOf } from './facts.mjs';
import { writeJsonAtomic } from './audit.mjs';

/**
 * 周期 · 启示 · 素材。
 * 铁律：每条启示都必须能点回事实（带 fact_ids 或 action_ids）；没依据就不产，绝不编造。
 */

export const PERIODS = ['day', 'week', 'month', 'year'];

function pad(n) {
  return String(n).padStart(2, '0');
}

/** 月末天数：交给 Date 处理闰年，不自己算。 */
export function monthEndDate(year, month) {
  return new Date(year, month, 0).getDate();
}

/**
 * 周期区间。
 * day: YYYY-MM-DD；week: YYYY-Www；month: YYYY-MM；year: YYYY。
 */
export function periodRange(period, key) {
  const text = String(key || '').trim();
  if (period === 'day') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
      throw periodError('日周期的 key 必须是 YYYY-MM-DD');
    }
    return { from: text, to: text };
  }
  if (period === 'week') {
    if (!/^\d{4}-W\d{2}$/.test(text)) {
      throw periodError('周周期的 key 必须是 YYYY-Www');
    }
    return isoWeekRangeOf(text);
  }
  if (period === 'month') {
    if (!/^\d{4}-\d{2}$/.test(text)) {
      throw periodError('月周期的 key 必须是 YYYY-MM');
    }
    const year = Number(text.slice(0, 4));
    const month = Number(text.slice(5, 7));
    if (month < 1 || month > 12) throw periodError('月份不合法');
    return { from: text + '-01', to: text + '-' + pad(monthEndDate(year, month)) };
  }
  if (period === 'year') {
    if (!/^\d{4}$/.test(text)) {
      throw periodError('年周期的 key 必须是 YYYY');
    }
    return { from: text + '-01-01', to: text + '-12-31' };
  }
  throw periodError('周期只能是 day / week / month / year');
}

function periodError(message) {
  const error = new Error(message);
  error.code = 'PERIOD_INVALID';
  error.status = 400;
  return error;
}

/** 收集一个周期内的事实、行动项、复盘。 */
export async function collectPeriod(factRoot, range) {
  const { rows: factRows } = await listAllFacts(factRoot);
  const facts = effectiveFacts(factRows)
    .filter((f) => f.date >= range.from && f.date <= range.to)
    .sort((a, b) => a.date.localeCompare(b.date));
  const actions = effectiveActions(await listAllActions(factRoot));
  const inRange = actions.filter((a) => {
    const created = String(a.created_at || '').slice(0, 10);
    return (a.due >= range.from && a.due <= range.to) || (created >= range.from && created <= range.to);
  });
  const reviews = (await listAllReviews(factRoot)).filter((r) => {
    const weekRange = Array.isArray(r.range) ? r.range : null;
    if (!weekRange || weekRange.length !== 2) return false;
    return weekRange[1] >= range.from && weekRange[0] <= range.to;
  });
  return { facts, actions: inRange, reviews };
}

/**
 * 启示规则引擎。六类规则，每条都带 fact_ids 或 action_ids。
 * 触发不到就不产：空数组比编一条更诚实。
 */
export function generateInsights(facts, actions, options = {}) {
  const today = options.today || new Date().toISOString().slice(0, 10);
  const insights = [];
  let counter = 0;
  const nextId = (prefix) => prefix + '-' + String(++counter).padStart(2, '0');

  // overdue：逾期未复查的行动项。
  const overdue = actions.filter((a) => a.status === 'open' && a.due && a.due < today);
  if (overdue.length) {
    insights.push({
      id: nextId('IN'),
      kind: 'overdue',
      title: '有 ' + overdue.length + ' 件事一直拖着没复查',
      text: overdue.map((a) => a.id + '（到期 ' + a.due + '）：' + a.text).join('；'),
      fact_ids: [],
      action_ids: overdue.map((a) => a.id),
      source: 'rule',
    });
  }

  // repeat：同一 item 或同一 pod 出现 3 次以上。
  const itemCount = new Map();
  const podCount = new Map();
  for (const fact of facts) {
    const itemKey = fact.item ? String(fact.item).trim() : '';
    if (itemKey) {
      const list = itemCount.get(itemKey) || [];
      list.push(fact.id);
      itemCount.set(itemKey, list);
    }
    const podKey = fact.pod ? String(fact.pod) : '';
    if (podKey) {
      const list = podCount.get(podKey) || [];
      list.push(fact.id);
      podCount.set(podKey, list);
    }
  }
  for (const [key, ids] of itemCount) {
    if (ids.length < 3) continue;
    insights.push({
      id: nextId('IN'),
      kind: 'repeat',
      title: '「' + key + '」这个事项在本周期出现了 ' + ids.length + ' 次',
      text: '反复出现的往往是没定流程的事，建议给它写一条做法。',
      fact_ids: ids,
      action_ids: [],
      source: 'rule',
    });
  }
  for (const [key, ids] of podCount) {
    if (ids.length < 3) continue;
    insights.push({
      id: nextId('IN'),
      kind: 'repeat',
      title: '舱「' + key + '」在本周期有 ' + ids.length + ' 条事实',
      text: '同一个舱反复产出，产线可能已经成型，值得固化成模板。',
      fact_ids: ids,
      action_ids: [],
      source: 'rule',
    });
  }

  // evidence_gap：有效事实里 evidence 为空的比例超过 30%。
  if (facts.length) {
    const missing = facts.filter((f) => !f.evidence);
    const ratio = missing.length / facts.length;
    if (ratio > 0.3) {
      insights.push({
        id: nextId('IN'),
        kind: 'evidence_gap',
        title: '本周期 ' + Math.round(ratio * 100) + '% 的事实没有证据',
        text: '缺证据的是这些事实：' + missing.map((f) => f.id).join('、'),
        fact_ids: missing.map((f) => f.id),
        action_ids: [],
        source: 'rule',
      });
    }
  }

  // reusable：同一 pod 下事实数 3 条以上且 method 非空。
  for (const [key, ids] of podCount) {
    if (ids.length < 3) continue;
    const withMethod = facts.filter((f) => f.pod === key && f.method);
    if (withMethod.length < 3) continue;
    insights.push({
      id: nextId('IN'),
      kind: 'reusable',
      title: '舱「' + key + '」的做法可以复用',
      text: '这几条事实都写清了方法，攒成一条流程说明就能直接用。',
      fact_ids: withMethod.map((f) => f.id),
      action_ids: [],
      source: 'rule',
    });
  }

  // pod_concentration：某舱事实占比超过 50%。
  if (facts.length >= 2) {
    for (const [key, ids] of podCount) {
      const ratio = ids.length / facts.length;
      if (ratio <= 0.5) continue;
      insights.push({
        id: nextId('IN'),
        kind: 'pod_concentration',
        title: '本周期 ' + Math.round(ratio * 100) + '% 的精力在舱「' + key + '」',
        text: '占比过高时容易顾此失彼，看看是不是该开一个新舱分担。',
        fact_ids: ids,
        action_ids: [],
        source: 'rule',
      });
    }
  }

  // idle：周期内零事实但存在未复查行动项。
  if (!facts.length) {
    const open = actions.filter((a) => a.status === 'open');
    if (open.length) {
      insights.push({
        id: nextId('IN'),
        kind: 'idle',
        title: '本周期没有记录，但有 ' + open.length + ' 件事还没复查',
        text: '先把这些事复查一遍，再开新活。',
        fact_ids: [],
        action_ids: open.map((a) => a.id),
        source: 'rule',
      });
    }
  }

  return insights;
}

/** 人工补写的启示存在 30_复盘/启示.jsonl。 */
export async function readAuthoredInsights(factRoot) {
  const { insightsFile } = factRootPaths(factRoot);
  const result = await readJsonl(insightsFile);
  return result.rows.filter((row) => row && typeof row === 'object');
}

/** 写一条人工启示。 */
export async function appendAuthoredInsight(factRoot, payload) {
  const { insightsFile } = factRootPaths(factRoot);
  // 边界复核：启示文件必须在事实根内。
  await assertInsideRealpath(factRoot, insightsFile);
  const existing = await readJsonl(insightsFile);
  const seq = existing.rows.length + 1;
  const row = {
    v: 1,
    id: 'IN-A-' + String(seq).padStart(4, '0'),
    created_at: new Date().toISOString(),
    period: payload.period || null,
    key: payload.key || null,
    kind: 'authored',
    title: String(payload.title || '').trim(),
    text: String(payload.text || '').trim(),
    fact_ids: Array.isArray(payload.fact_ids) ? payload.fact_ids.map(String) : [],
    action_ids: Array.isArray(payload.action_ids) ? payload.action_ids.map(String) : [],
    source: 'authored',
  };
  if (!row.title && !row.text) {
    const error = new Error('启示至少要有标题或正文');
    error.code = 'INSIGHT_EMPTY';
    error.status = 400;
    throw error;
  }
  await appendJsonl(insightsFile, row);
  return row;
}

/**
 * 周期汇总接口的数据层。
 * 周期内零事实时 insights 为空数组，summary 里说明，不编造。
 */
export async function buildPeriodPayload(factRoot, period, key) {
  const range = periodRange(period, key);
  const { facts, actions, reviews } = await collectPeriod(factRoot, range);
  const ruleInsights = generateInsights(facts, actions);
  const authored = await readAuthoredInsights(factRoot);
  const scopedAuthored = authored.filter((row) => {
    if (!row.period || !row.key) return true;
    return row.period === period && row.key === key;
  });
  const insights = ruleInsights.concat(scopedAuthored);
  // 零事实时不编造事实类启示；但行动项类的规则（逾期、没动的事）仍然成立，
  // 它们带的是 action_ids，不算编造。所以提示语要说清这周期到底有没有事实。
  const summary = {
    facts_count: facts.length,
    actions_count: actions.length,
    reviews_count: reviews.length,
    insights_count: insights.length,
    note: facts.length
      ? '本周期共 ' + facts.length + ' 条事实、' + actions.length + ' 条行动项'
      : (insights.length
        ? '本周期没有可分析的事实；这 ' + insights.length + ' 条启示来自未复查的行动项'
        : '本周期没有可分析的事实，不生成启示'),
  };
  return { period, key, range, facts, actions, reviews, insights, summary };
}

/** 素材块导出：Markdown + 同名 JSON，落到 40_产物/素材/，并登记产物索引。 */
export async function exportMaterial(factRoot, period, key) {
  if (!['week', 'month', 'year'].includes(period)) {
    const error = new Error('素材导出只支持 week / month / year');
    error.code = 'PERIOD_INVALID';
    error.status = 400;
    throw error;
  }
  const payload = await buildPeriodPayload(factRoot, period, key);
  if (!payload.facts.length) {
    const error = new Error('本周期没有事实，没有素材可导出');
    error.code = 'MATERIAL_EMPTY';
    error.status = 400;
    throw error;
  }
  const typeName = period === 'week' ? '周报' : (period === 'month' ? '月报' : '述职');
  const safeKey = String(key).replace(/[\\/:*?"<>|]/g, '-');
  const baseName = safeKey + '-' + typeName;
  const { materialDir, artifactIndexFile } = factRootPaths(factRoot);
  const mdFile = path.join(materialDir, baseName + '.md');
  const jsonFile = path.join(materialDir, baseName + '.json');

  const blocks = payload.facts.map((fact) => ({
    title: fact.item || fact.pod_label || fact.pod || '事实',
    summary: fact.result,
    fact_ids: [fact.id],
    evidence_paths: fact.evidence ? [fact.evidence] : [],
  }));
  const oneLiner = payload.facts.length
    ? '本周期完成 ' + payload.facts.length + ' 件事，其中可点回证据的有 '
      + payload.facts.filter((f) => f.evidence).length + ' 件。'
    : '';

  const mdLines = [];
  mdLines.push('# ' + typeName + '素材（' + key + '）');
  mdLines.push('');
  mdLines.push('## 一句话结论');
  mdLines.push(oneLiner);
  mdLines.push('');
  mdLines.push('## 支撑事实');
  for (const fact of payload.facts) {
    mdLines.push('- ' + fact.date + ' · ' + fact.result + '（证据：' + (fact.evidence || '无') + '，事实 ' + fact.id + '）');
  }
  mdLines.push('');
  mdLines.push('## 证据路径清单');
  const evidencePaths = [];
  for (const fact of payload.facts) {
    if (fact.evidence && !evidencePaths.includes(fact.evidence)) evidencePaths.push(fact.evidence);
  }
  if (evidencePaths.length) {
    for (const item of evidencePaths) mdLines.push('- ' + item);
  } else {
    mdLines.push('- 本周期没有登记证据路径');
  }
  mdLines.push('');
  mdLines.push('## 建议表述');
  mdLines.push(oneLiner ? '可以这样写：' + oneLiner : '本周期没有事实，先补事实再写结论。');
  mdLines.push('');

  const jsonPayload = {
    v: 1,
    type: 'material',
    period,
    key,
    range: payload.range,
    generated_at: new Date().toISOString(),
    summary: oneLiner,
    blocks,
    evidence_paths: evidencePaths,
  };

  await fs.mkdir(materialDir, { recursive: true });
  // 边界复核：素材落位必须留在事实根内，符号链接逃逸一律拒绝。
  await assertInsideRealpath(factRoot, mdFile);
  await assertInsideRealpath(factRoot, jsonFile);
  await writeJsonAtomic(jsonFile, jsonPayload);
  await fs.writeFile(mdFile, mdLines.join('\n'), 'utf8');

  const artifact = {
    v: 1,
    id: 'ART-' + Date.now().toString(36).toUpperCase(),
    created_at: new Date().toISOString(),
    kind: 'material',
    pod: null,
    paths: [
      path.relative(factRoot, mdFile).split(path.sep).join('/'),
      path.relative(factRoot, jsonFile).split(path.sep).join('/'),
    ],
    source: { kind: 'host', locator: 'miniapp://api/material/export', retrieved_at: new Date().toISOString(), note: null },
    note: typeName + '素材块（' + key + '）',
  };
  await appendJsonl(artifactIndexFile, artifact);

  return {
    ok: true,
    md_path: path.relative(factRoot, mdFile).split(path.sep).join('/'),
    json_path: path.relative(factRoot, jsonFile).split(path.sep).join('/'),
    blocks,
  };
}

/** 产物索引列表。 */
export async function listArtifacts(factRoot) {
  const { artifactIndexFile } = factRootPaths(factRoot);
  const result = await readJsonl(artifactIndexFile);
  const rows = result.rows.filter((row) => row && typeof row === 'object');
  return rows.map((row) => ({
    id: row.id || null,
    created_at: row.created_at || null,
    kind: row.kind || null,
    pod: row.pod || null,
    paths: Array.isArray(row.paths) ? row.paths : [],
    source: row.source || null,
    note: row.note || null,
  }));
}
