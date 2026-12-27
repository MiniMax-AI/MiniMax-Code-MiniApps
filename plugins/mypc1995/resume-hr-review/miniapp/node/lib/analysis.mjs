// Agent-driven HR analysis: fixed rubric, strict JSON contract, normalisation.

export const RUBRIC = [
  { key: 'match', name: '岗位匹配与经历含金量', weight: 20 },
  { key: 'evidence', name: '量化结果与业绩', weight: 20 },
  { key: 'highlight', name: '差异化亮点', weight: 15 },
  { key: 'stability', name: '稳定性与履历形态', weight: 15 },
  { key: 'presentation', name: '呈现质量与可解析性', weight: 10 },
  { key: 'education', name: '资历与学历', weight: 10 },
  { key: 'leadership', name: '团队管理与带人', weight: 10 },
];

export const REPORT_SECTIONS = [
  '结论速览',
  '评分维度',
  '提分动作',
  '总分拆解',
  '30 秒加分项',
  '扣分项',
  '岗位对照',
  '别再花时间的地方',
];

function clip(text, max) {
  if (!text) return '';
  const value = String(text);
  return value.length > max ? `${value.slice(0, max)}\n…（原文过长，已截断）` : value;
}

export function buildPrompt({ resumeText, notesText, styleText, jobTitle, jobDescription, checks }) {
  const findingLines = (checks?.issues ?? [])
    .map((issue) => `- [${issue.level === 'fail' ? '不通过' : issue.level === 'note' ? '注意' : issue.level === 'unknown' ? '无法核对' : '通过'}][${issue.category}] ${issue.title}：${issue.detail}${issue.evidence?.length ? `（证据：${issue.evidence[0].slice(0, 60)}）` : ''}`)
    .join('\n');

  const rubricText = RUBRIC.map((dimension, index) => `${index + 1}. ${dimension.name}（${dimension.key}）权重 ${dimension.weight}%`).join('\n');

  return `你是一名资深技术 HR / 招聘负责人，正在为一份简历做初筛评估。

硬性要求：
1. 只依据下面提供的材料原文作答。材料里没有的信息一律写「无法核对」，绝不编造数字、经历、指标或公司名。
2. 不要调用任何工具、不要读写任何文件，只根据下面给出的文本作答。
3. 判断依据必须引用材料中的具体数字或原文片段，便于人工复核。
4. 结论类表述统一使用四档：通过 / 注意 / 无法核对 / 不通过。
5. 最终只输出一个 JSON 对象，不要 markdown 代码块，不要任何解释性前后文。

【简历正文】
${clip(resumeText, 12000) || '（未提供）'}

【面试备忘】
${clip(notesText, 8000) || '（未提供；涉及面试口径的部分请标为无法核对）'}

【期望报告样式 / 章节结构参考】
${clip(styleText, 3000) || '（未提供，按默认章节顺序输出：' + REPORT_SECTIONS.join(' → ') + '）'}

【目标岗位】
岗位名称：${jobTitle || '（未指定，按通用技术运维岗评估）'}
岗位 JD：
${clip(jobDescription, 4000) || '（未提供）'}

【机器核对结果（规则引擎已算出，作为事实基线）】
${findingLines || '（无异常）'}
说明：机器结论只是线索。如果你的判断与它冲突，以材料原文为准，并在 risks 里写明分歧原因。

【固定评分口径（七维加权，总分 100，权重固定，不得改写或增删维度）】
${rubricText}

【输出 JSON 结构】
{
  "verdict": { "headline": "一句话结论", "decision": "建议：进面 / 有条件进面 / 备选 / 不通过", "tone": "对候选人的一句提醒" },
  "score": {
    "total": 0,
    "match": 0,
    "matchNote": "岗位匹配度的一句话依据",
    "dimensions": [ { "key": "match", "score": 0, "basis": "一句话判断依据，引用材料中的具体数字或原文" } ]
  },
  "highlights": [ { "title": "", "detail": "", "evidence": "材料原文片段" } ],
  "risks": [ { "title": "", "severity": "高|中|低", "detail": "", "evidence": "", "fix": "怎么改" } ],
  "improvements": [ { "action": "", "expectedGain": "+X 分", "effort": "高|中|低", "detail": "" } ],
  "quickWins": ["30 秒内就能说清的加分项"],
  "stopDoing": ["不值得再花时间做的事"],
  "roleFit": [ { "role": "岗位名", "score": 0, "note": "" } ],
  "interviewFocus": ["面试官必问的点"],
  "dataGaps": ["材料里缺失、需要本人补充的数据"]
}

dimensions 必须覆盖全部 7 个 key（match / evidence / highlight / stability / presentation / education / leadership），每项 0-100 分并给出 basis。`;
}

export function parseModelJson(text) {
  if (!text) return null;
  const cleaned = text.replace(/^\s*```(?:json)?/i, '').replace(/```\s*$/, '').trim();
  const start = cleaned.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < cleaned.length; index += 1) {
    const char = cleaned[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(cleaned.slice(start, index + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function clampScore(value) {
  // A missing or empty score means "could not be verified", not zero. Turning
  // it into 0 would silently mark the dimension as available and drag the
  // weighted total down.
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'boolean') return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.max(0, Math.min(100, Math.round(number)));
}

function asString(value, fallback = '') {
  if (typeof value === 'string') return value.trim();
  if (value === null || value === undefined) return fallback;
  return String(value);
}

function asList(value) {
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === 'string' ? item.trim() : asString(item?.title ?? item?.detail ?? '')))
      .filter(Boolean);
  }
  return [];
}

/**
 * Recompute the weighted total from a dimension list. Dimensions without a score are
 * excluded from both the sum and the weight base, so a partial edit never produces a
 * silently wrong total.
 */
export function recomputeScore(analysis) {
  if (!analysis?.score?.dimensions) return analysis;
  const dimensions = analysis.score.dimensions.map((dimension) => ({
    ...dimension,
    score: clampScore(dimension.score),
  }));
  const available = dimensions.filter((dimension) => dimension.score !== null);
  const weightSum = available.reduce((total, dimension) => total + (dimension.weight ?? 0), 0);
  const computedTotal = weightSum
    ? available.reduce((total, dimension) => total + dimension.score * dimension.weight, 0) / weightSum
    : 0;
  return {
    ...analysis,
    score: {
      ...analysis.score,
      dimensions,
      total: Math.round(computedTotal),
    },
  };
}

export function normalizeAnalysis(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const verdictSource = source.verdict ?? {};
  const scoreSource = source.score ?? {};
  const byKey = new Map();
  for (const dimension of Array.isArray(scoreSource.dimensions) ? scoreSource.dimensions : []) {
    if (dimension && typeof dimension.key === 'string') byKey.set(dimension.key.toLowerCase(), dimension);
  }

  const dimensions = RUBRIC.map((definition) => {
    const provided = byKey.get(definition.key);
    const score = clampScore(provided?.score);
    return {
      key: definition.key,
      name: definition.name,
      weight: definition.weight,
      score,
      basis: asString(provided?.basis, '无法核对（模型未给出该项判断）'),
      available: score !== null,
    };
  });

  const available = dimensions.filter((dimension) => dimension.available);
  const weightSum = available.reduce((total, dimension) => total + dimension.weight, 0);
  const computedTotal = weightSum
    ? available.reduce((total, dimension) => total + dimension.score * dimension.weight, 0) / weightSum
    : 0;
  const modelTotal = clampScore(scoreSource.total);
  const total = Math.round(computedTotal);

  const highlights = (Array.isArray(source.highlights) ? source.highlights : [])
    .map((item) => ({
      title: asString(item?.title, '亮点'),
      detail: asString(item?.detail),
      evidence: asString(item?.evidence),
    }))
    .filter((item) => item.detail || item.evidence);

  const risks = (Array.isArray(source.risks) ? source.risks : [])
    .map((item) => ({
      title: asString(item?.title, '风险'),
      severity: asString(item?.severity, '中'),
      detail: asString(item?.detail),
      evidence: asString(item?.evidence),
      fix: asString(item?.fix),
    }))
    .filter((item) => item.detail || item.evidence);

  const improvements = (Array.isArray(source.improvements) ? source.improvements : [])
    .map((item) => ({
      action: asString(item?.action, '改进动作'),
      expectedGain: asString(item?.expectedGain, '无法量化'),
      effort: asString(item?.effort, '中'),
      detail: asString(item?.detail),
    }))
    .filter((item) => item.action);

  const roleFit = (Array.isArray(source.roleFit) ? source.roleFit : [])
    .map((item) => ({
      role: asString(item?.role, '岗位'),
      score: clampScore(item?.score) ?? 0,
      note: asString(item?.note),
    }))
    .filter((item) => item.role);

  const notes = [];
  if (modelTotal !== null && Math.abs(modelTotal - total) >= 5) {
    notes.push(`模型自报总分 ${modelTotal}，与固定权重复算结果 ${total} 不一致，报告采用复算值`);
  }
  if (available.length < RUBRIC.length) {
    notes.push(`${RUBRIC.length - available.length} 个维度无法核对，总分是已核对维度的加权值`);
  }

  return {
    verdict: {
      headline: asString(verdictSource.headline, '无法核对（模型未给出结论）'),
      decision: asString(verdictSource.decision, '无法核对'),
      tone: asString(verdictSource.tone),
    },
    score: {
      total,
      match: clampScore(scoreSource.match) ?? 0,
      matchNote: asString(scoreSource.matchNote),
      dimensions,
    },
    highlights,
    risks,
    improvements,
    quickWins: asList(source.quickWins),
    stopDoing: asList(source.stopDoing),
    roleFit,
    interviewFocus: asList(source.interviewFocus),
    dataGaps: asList(source.dataGaps),
    notes,
  };
}
