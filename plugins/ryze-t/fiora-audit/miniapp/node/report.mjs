import { missingDirectoryStatements, scopeGapDetails } from './coverage.mjs';
import { stageModel } from './model-selection.mjs';
import { explicitSourceEndpoint } from './source-read.mjs';

const entries = (value) => Array.isArray(value) ? value : [];
const malformedList = (value, valid) => value != null && (!Array.isArray(value) || value.some((item) => !valid(item)));
const validChain = (item) => Array.isArray(item?.chain) && item.chain.length >= 2 && item.chain.every((id) => typeof id === 'string');
const validRefusal = (item) => typeof item?.note === 'string';
const validHop = (item) => typeof item?.from === 'string' && typeof item?.to === 'string';

const RANK = { CRITICAL: 5, HIGH: 4, MEDIUM: 3, LOW: 2, INFO: 1 };
const validFindingEntry = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
export function reportSeverityRank(f) {
  if (!validFindingEntry(f)) return 0;
  const severity = typeof f.severity === 'string' ? f.severity.trim().toUpperCase() : '';
  if (Object.hasOwn(RANK, severity)) return RANK[severity];
  const rank = f.severityRank;
  return Number.isInteger(rank) && rank >= 1 && rank <= 5 ? rank : 0;
}
export function reportable(f) { return reportSeverityRank(f) >= 3; }
const severityByRank = Object.fromEntries(Object.entries(RANK).map(([name, rank]) => [rank, name]));
export function inspectionSummary(s, findings = entries(s.findings).filter(reportable)) {
  const count = (n) => Number.isSafeInteger(n) && n > 0 ? n : 0;
  const stats = s.stats ?? {};
  const scope = scopeGapDetails(s.scopeGaps);
  const failed = Math.max(count(stats.scanFailedFiles), Object.values(s.perFile ?? {}).filter((entry) => entry?.error).length);
  const gaps = [
    [failed, '规则扫描未完成', '个文件'],
    [count(stats.exploreBudgetSkippedDirs), '因预算跳过', '个目录'],
    [Math.max(count(stats.exploreUnreportedDirs), s.stage === 'done' ? missingDirectoryStatements(s.files, s.exploreCoverage).length : 0), '缺少覆盖说明', '个目录'],
    [scope.count, '范围缺口', '项'],
    [count(s.pendingReviewCount), '待补跑复核或标注', '条'],
  ].filter(([n]) => n > 0).map(([n, label, unit]) => label + ' ' + n + ' ' + unit);
  if (scope.malformed) gaps.push('范围缺口明细格式异常');
  if (entries(s.refusals).some(validRefusal)) gaps.push('有调用失败或拒答记录');
  if (malformedList(s.refusals, validRefusal)) gaps.push('失败与拒答明细格式异常');
  if (s.profileError || s.profile?.parseError) gaps.push('项目画像未完成');
  if (s.exploreFailed) gaps.push('语义探索未完成');
  if (s.blocker) gaps.push('审计遇到阻塞');
  if (s.runtimeFailure) gaps.push('审计因运行异常中断');
  if (s.cancelled) gaps.push('审计已取消');
  if (s.judgeFailed || s.files?.some((file) => ['pending', 'judge-failed', 'refused'].includes(file?.status))) gaps.push('AI 判定未完成');
  const unresolved = (item) => item?.status === 'pending' || item?.status === 'unconfirmed';
  if (entries(s.exploreLeads).some(unresolved)) gaps.push('有探索线索未确认');
  const compositionIncomplete = s.composeDone === false || entries(s.chains).some((chain) => unresolved(chain) || chain?.status === 'unresolved');
  if (compositionIncomplete) gaps.push('组合检查未完成');
  const invalidChainDetails = malformedList(s.chains, validChain);
  if (invalidChainDetails) gaps.push('组合链明细格式异常');
  if (!count(stats.exploreBudgetSkippedDirs) && count(stats.exploreSkippedSessions)) gaps.push('因预算跳过 ' + stats.exploreSkippedSessions + ' 批探索');
  const invalidFindingEntries = entries(s.findings).filter((finding) => reportSeverityRank(finding) === 0).length;
  if (invalidFindingEntries) gaps.push('发现列表有 ' + invalidFindingEntries + ' 个无效条目，未展示');
  if (findings.some((finding) => entries(finding.sourceReferences?.results).some((ref) => ref?.status === 'source-changed'))) gaps.push('存在源码版本变化的证据引用');
  if (entries(s.chains).some((chain) => entries(chain?.sourceReferences?.results).some((ref) => ref?.status === 'source-changed'))) gaps.push('存在源码版本变化的组合链证据引用');
  if (s.configFingerprint?.complete === false) gaps.push('根目录配置指纹采集不完整，不适合作为有效对照');
  if (s.configFingerprintChanged === true) gaps.push('收尾核对发现根目录配置变化或无法读取，不适合作为有效对照');
  if (s.modelConfigurationChangedAfterCalls === true) gaps.push('审计期间更改过模型配置，不适合作为单配置对照');
  if (s.incremental?.reusedConclusions === true) gaps.push('含历史复用结论，不等同于本轮重新检查');
  else if (s.incremental && s.incremental.reusedConclusions !== false) gaps.push('旧结论复用情况未注明，不能确认本轮已重新检查');
  const active = findings.some((f) => f.conclusion !== 'false-positive');
  const noFindingsNote = active ? '' : s.running || s.stage !== 'done' ? '审计尚未结束，当前没有可报告的发现。'
    : gaps.length
      ? '没有可报告的发现，但检查有缺口，不能据此判断仓库无问题。'
      : '没有可报告的发现；这不等于仓库已被完整审查或没有问题。';
  return { gaps, noFindingsNote, ...(invalidFindingEntries ? { invalidFindingEntries } : {}),
    ...(invalidChainDetails ? { invalidChainDetails: true } : {}),
    ...(compositionIncomplete ? { compositionIncomplete: true } : {}) };
}
function verificationScopeLabel(record) {
  if (record.status !== 'verified') return '未记录验证成功';
  if (record.scope === 'component') return '记录为组件验证通过（不代表端到端通过）';
  if (record.scope === 'end-to-end') return '记录为端到端验证通过（仅限所述场景）';
  return '记录为验证通过，但范围未注明（不代表端到端通过）';
}

export function reportState(s) {
  const visible = (s.findings ?? []).filter(reportable);
  const ids = new Set(visible.map((f) => f.id));
  const findings = visible.map((f) => ({ ...f,
    severity: severityByRank[reportSeverityRank(f)], severityRank: reportSeverityRank(f),
    ...(Array.isArray(f.relatedFindingIds) ? { relatedFindingIds: f.relatedFindingIds.filter((id) => ids.has(id) && id !== f.id) } : {}),
    ...(f.verification ? { verificationScopeLabel: verificationScopeLabel(f.verification) } : {}),
  }));
  const exploreCoverage = (Array.isArray(s.exploreCoverage) ? s.exploreCoverage : []).filter((entry) =>
    typeof entry?.module === 'string' && entry.module.trim() &&
    typeof entry.status === 'string' && typeof entry.reason === 'string');
  return { ...s, exploreCoverage, inspection: inspectionSummary(s, findings), findings, chains: entries(s.chains).filter((c) => validChain(c) && c.chain.every((id) => ids.has(id))) };
}
const REF_STATUS_TEXT = {
  matched: '已提取的引用均匹配账本版本及行号',
  incomplete: '部分引用无法核对',
  unavailable: '没有可核对的引用',
};
const REF_REASON_TEXT = new Map([
  ['source-changed', '源码版本已变化'], ['invalid-line', '行号或范围无效'],
  ['out-of-scope', '不在可核对的扫描范围内'], ['no-recorded-hash', '账本无有效源码哈希'],
  ['unreadable', '无法读取源码'],
]);
function refFailuresMarkdown(refs) {
  const failures = (Array.isArray(refs?.results) ? refs.results : []).filter((ref) => ref && ref.status !== 'matched');
  const lines = [];
  for (const ref of failures) {
    const range = ref.end != null && ref.end !== ref.line ? '–' + ref.end : '';
    lines.push('- ' + markdownInline(String(ref.file) + ':' + ref.line + range) + '：' + (REF_REASON_TEXT.get(ref.status) ?? '无法核对'));
  }
  if (failures.length) lines.push('');
  if (refs?.omitted) lines.push('部分引用超出检查上限，未核对。', '');
  return lines;
}
function markdownInline(value) {
  const safe = String(value ?? '—').replace(/[\x00-\x1f\x7f\u2028\u2029]/g, ' ')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return safe.replace(/[\\`*_{}\[\]()#+.!|~]/g, (char) => '\\' + char);
}

function markdownParagraph(value) {
  return String(value ?? '').split(/\r\n|[\n\r\u2028\u2029]/)
    .map((line) => markdownInline(line).trim().replace(/^[-=]+/, (prefix) => prefix.replace(/./g, (char) => '\\' + char)))
    .join('\n');
}

function markdownSection(label, value) {
  const text = markdownParagraph(value);
  return text.includes('\n') ? label + '\n\n' + text : label + ' ' + text;
}

export function markdownReport(raw, { snapshotInspection } = {}) {
  const s = reportState(raw);
  const inspection = snapshotInspection ?? s.inspection;
  const status = s.running ? (s.cancelled ? '正在停止（取消状态已保存）' : '运行中（以下内容来自已保存的检查点）')
    : s.stage === 'done' ? '已完成' : s.cancelled ? '已暂停'
    : s.blocker || s.runtimeFailure ? '已中断' : '未完成';
  const lines = ['# Fiora 代码审计', '', '仓库：' + markdownInline(s.root), '状态：' + status, '已保存阶段：' + markdownInline(s.stage), '更新时间：' + markdownInline(s.updatedAt), '', '仅报告 MEDIUM 及以上；默认基于静态分析；如有额外核验，以各条发现注明的验证范围为准。模型结论与 AI 自动标注不等同于人工验证。', ''];
  const modelStages = [['判定', 'judge'], ['语义探索', 'explore'], ['复核', 'revalidate'], ['组合检查', 'compose'], ['AI 自动标注', 'label']];
  if (s.model || s.models) {
    lines.push('**账本中的阶段模型配置（不代表逐次调用记录）：**', '');
    for (const [label, stage] of modelStages) {
      const model = stageModel(s, stage);
      const text = model ? [model.providerId + ' / ' + model.modelId, model.variant, model.thinking?.effort].filter(Boolean).join(' · ') : '未记录';
      lines.push('- ' + label + '：' + markdownInline(text));
    }
    lines.push('');
  }
  const evolution = s.evolution;
  const evolutionText = new Map([
    ['awaiting-receipt', '尚无本轮回执，不影响审计结果。'],
    ['failed', '本轮未完成，不影响审计结果。'],
    ['unavailable', '回执无法读取或核对。'],
  ]).get(evolution?.status);
  if (evolutionText) lines.push('**后台进化：** ' + evolutionText, '');
  if (evolution?.status === 'completed' && [evolution.signals, evolution.suggestions].every((n) => Number.isSafeInteger(n) && n >= 0)) {
    lines.push('**后台进化：** 已完成 · ' + evolution.signals + ' 条信号 · ' + evolution.suggestions + ' 条新建议（不自动启用）', '');
  }
  if (inspection.noFindingsNote) lines.push(inspection.noFindingsNote, '');
  if (inspection.gaps.length) lines.push('**检查缺口：** ' + inspection.gaps.join(' · '), '');
  if (s.profile?.summary) lines.push('## 项目画像', '', markdownParagraph(s.profile.summary), '');
  const scope = scopeGapDetails(s.scopeGaps);
  if (scope.count || scope.malformed) {
    lines.push('## 范围缺口', '');
    for (const gap of scope.valid) lines.push('- ' + markdownInline(gap.path) + '（' + markdownInline(gap.state) + '）：' + markdownInline(gap.reason ?? ''));
    if (scope.malformed) lines.push('范围缺口明细格式异常，无法展示。');
    if (scope.omitted) lines.push('有 ' + scope.omitted + ' 条范围缺口明细格式异常，未展示。');
    lines.push('');
  }
  const scanFailures = Object.entries(s.perFile ?? {}).filter(([, entry]) => entry?.error);
  if (scanFailures.length) {
    lines.push('## 规则扫描未完成', '');
    const reasons = { 'read-failed': '读取失败', 'missing-result': '无扫描结果', 'missing-hash': '缺少可核对的源码哈希', 'source-changed': '源码已与账本记录不符', 'parse-failed': '源码未能完整解析' };
    for (const [file, entry] of scanFailures) lines.push('- ' + '"' + markdownInline(file) + '"：' + (reasons[entry.kind] ?? '分析失败'));
    lines.push('');
  }
  const active = s.findings.filter((f) => f.conclusion !== 'false-positive');
  const excluded = s.findings.filter((f) => f.conclusion === 'false-positive');
  const pushFindings = (title, list) => {
    if (!list.length) return;
    lines.push('## ' + title + '（' + list.length + '）', '');
    for (const f of list) {
      const operation = explicitSourceEndpoint(f.evidence?.criticalOperation);
      const cwe = typeof f.cwe === 'string' && /^CWE-[1-9][0-9]*$/i.test(f.cwe.trim()) ? f.cwe.trim().toUpperCase() : null;
      const recordedEvidence = [
        cwe && '记录的 CWE：' + markdownInline(cwe),
        operation && '记录的关键操作：' + markdownInline(operation.file + ':' + operation.line),
      ].filter(Boolean);
      const recordedEntries = new Set();
      for (const rawEntry of entries(f.evidence?.entries)) {
        const entry = explicitSourceEndpoint(rawEntry);
        if (entry) recordedEntries.add(entry.file + ':' + entry.line);
        if (recordedEntries.size >= 64) break;
      }
      for (const coordinate of recordedEntries) recordedEvidence.push('记录的入口：' + markdownInline(coordinate));
      const channelZh = { rule: '规则', semantic: '语义探索', composition: '组合狩猎' };
      const channels = (Array.isArray(f.channels) && f.channels.length ? f.channels : [f.channel || 'rule']).map((c) => channelZh[c] || c).join(' / ');
      const merged = Array.isArray(f.mergedFrom) && f.mergedFrom.length ? '（已合并 ' + f.mergedFrom.length + ' 条同根因发现）' : '';
      lines.push('### [' + markdownInline(f.severity) + '] ' + markdownInline(f.title), '', '位置：' + markdownInline(f.file + ':' + f.line), ...recordedEvidence, '来源：' + markdownInline(channels) + (Array.isArray(f.compositionIds) && f.compositionIds.length ? '（组合 ' + markdownInline(f.compositionIds.join('、')) + '）' : '') + merged + ' · 结论：' + markdownInline(f.conclusion) + ' · 置信度：' + markdownInline(f.confidence), '', markdownParagraph(f.description), '', markdownSection('**影响：**', f.impact), '', markdownSection('**前置条件：**', Array.isArray(f.preconditions) ? f.preconditions.join('；') : typeof f.preconditions === 'string' ? f.preconditions : f.preconditions == null ? '' : '前置条件明细格式异常，未展示。'), '', markdownSection('**数据流：**', f.dataFlow), '', markdownSection('**判定理由：**', f.reasoning), '', markdownSection('**复核：**', f.rebuttalNotes ?? '未复核'), '');
      if (f.impactGate?.downgraded) lines.push(markdownSection('**影响门槛：**', '原定级 ' + f.impactGate.from + '，因缺少最终影响证据调整为 ' + f.impactGate.to + '（' + (f.impactGate.reason ?? '') + '）'), '');
      if (f.impactReview?.reasoning) lines.push(markdownSection('**影响面复核：**', f.impactReview.reasoning + (f.impactProof?.missingLink ? '（缺失前提：' + f.impactProof.missingLink + '）' : '')), '');
      if (f.relatedFindingIds?.length) lines.push('**相关发现（互引，不等同同根因）：** ' + markdownInline(f.relatedFindingIds.join('、')), '');
      if (f.sourceReferences) {
        const status = REF_STATUS_TEXT[f.sourceReferences.status];
        if (status) lines.push('**源码引用：** ' + status + '（不代表结论已验证）', '');
        lines.push(...refFailuresMarkdown(f.sourceReferences));
      }
      if (f.verification) lines.push(markdownSection('**Docker 验证：**', f.verificationScopeLabel + (f.verification.summary ? '：' + f.verification.summary : '') + (f.verification.artifact ? '（证据：' + f.verification.artifact + '）' : '')), '');
      if (f.autoLabel) lines.push(markdownSection('**AI 自动标注：**', f.autoLabel.label + '（置信度：' + (f.autoLabel.confidence ?? '—') + '，来源：' + (f.autoLabel.reviewer ?? 'ai') + '）' + (f.autoLabel.reasoning ? '：' + f.autoLabel.reasoning : '') + (Array.isArray(f.autoLabel.evidence) && f.autoLabel.evidence.length ? '（证据：' + f.autoLabel.evidence.join('；') + '）' : '')), '');
      if (f.revalidationChange) lines.push(markdownSection('**复核推翻：**', f.revalidationChange.from + ' → ' + f.revalidationChange.to + '：' + (f.revalidationChange.reasoning ?? '')), '');
      if (malformedList(f.evidence?.callChain, validHop)) lines.push('调用链明细格式异常，部分或全部未展示。', '');
      for (const h of entries(f.evidence?.callChain).filter(validHop)) lines.push('- ' + markdownInline(h.from) + ' → ' + markdownInline(h.to) + ' (' + markdownInline(h.quality) + ')');
      lines.push('');
    }
  };
  pushFindings('发现', active);
  pushFindings('已排除', excluded);
  lines.push('## 语义探索覆盖（模型自报）', '', '以下是模型提交的目录说明，不代表独立验证。', '');
  for (const c of s.exploreCoverage ?? []) lines.push('- ' + markdownInline(c.module) + ' · ' + markdownInline(c.status) + '：' + markdownInline(c.reason ?? ''));
  lines.push('', '## 组合链', '', '链路状态与影响来自模型；源码引用核对只检查版本与行号，不验证链路是否成立。', '');
  const findingById = new Map(s.findings.map((f) => [f.id, f]));
  for (const c of s.chains) {
    const steps = c.chain.map((id) => {
      const f = findingById.get(id);
      return f
        ? markdownInline(id) + '（' + markdownInline(f.title ?? '') + ' @ ' + markdownInline(String(f.file ?? '') + ':' + String(f.line ?? '')) + '）'
        : markdownInline(id);
    }).join(' → ');
    lines.push('### ' + markdownInline(c.id) + ' · ' + markdownInline(c.status === 'confirmed' ? '模型判为成立' : c.status) + (c.findingId ? ' · 发现 ' + markdownInline(c.findingId) : ''), '', steps, '');
    if (Array.isArray(c.links) && c.links.length) {
      lines.push('**模型提供的逐跳引用：**', '');
      for (const l of c.links) {
        if (!l || typeof l !== 'object') continue;
        lines.push('- ' + markdownInline(l.from) + ' → ' + markdownInline(l.to) + (l.flow ? '：' + markdownInline(l.flow) : '') + (Array.isArray(l.evidence) && l.evidence.length ? '（' + l.evidence.map(markdownInline).join('；') + '）' : ''));
      }
      lines.push('');
    }
    if (c.sourceReferences) {
      const status = REF_STATUS_TEXT[c.sourceReferences.status];
      if (status) lines.push('**链路源码引用：** ' + status + '（不代表链路结论已验证）', '');
      lines.push(...refFailuresMarkdown(c.sourceReferences));
    }
    lines.push(markdownParagraph(c.claim), '', c.impact ? markdownSection('**模型描述的影响：**', c.impact) : '', '', markdownParagraph(c.reasoning ?? c.hypothesis), '', markdownParagraph(c.notes), '');
  }
  lines.push('## 失败与拒答记录', '');
  for (const r of entries(s.refusals).filter(validRefusal)) lines.push('- ' + markdownInline(r.note));
  return lines.join('\n');
}
