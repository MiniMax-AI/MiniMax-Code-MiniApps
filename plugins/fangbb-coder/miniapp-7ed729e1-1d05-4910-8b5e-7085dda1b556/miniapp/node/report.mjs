import { RISK_LEVELS, RUBRIC_EFFECTIVE_DATE, RUBRIC_VERSION, SECTION_DEFS, SECTION_LABELS, STATUS_LABELS } from './scoring.mjs';

function pad(n) { return String(n).padStart(2, '0'); }

function fmtDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}

function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

function money(wan) {
  if (wan == null || wan === '' || !Number.isFinite(Number(wan))) return '—';
  return Number(wan).toLocaleString('zh-CN') + ' 万元';
}

function pct(v) {
  if (v == null || v === '' || !Number.isFinite(Number(v))) return '—';
  return Number(v) + '%';
}

function dash(v) {
  const s = v == null ? '' : String(v).trim();
  return s || '—';
}

function mdCell(v) {
  return String(v == null ? '—' : v).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim() || '—';
}

function sourceStatus(company, key) {
  const s = company.sources?.[key];
  const status = s?.status ?? 'not_fetched';
  const label = STATUS_LABELS[status] ?? status;
  const extra = s?.lastError ? '（最近一次拉取失败：' + (STATUS_LABELS[s.lastError.status] ?? s.lastError.status) + '）' : '';
  return { status, label: label + extra, fetchedAt: s?.fetchedAt ?? s?.lastSuccessAt ?? null };
}

function topRisks(evaluation) {
  if (!evaluation.evaluable) return [];
  return evaluation.items.filter((it) => it.points > 0).sort((a, b) => b.points - a.points).slice(0, 4).map((it) => it.label + '（+' + it.points + '）');
}

export function buildMarkdown(company, evaluation, generatedAt = new Date()) {
  const facts = company.facts ?? {};
  const lines = [];
  lines.push('# ' + company.name + ' · 供应商风险报告');
  lines.push('');
  lines.push('> 评估口径 ' + RUBRIC_VERSION + '（生效 ' + RUBRIC_EFFECTIVE_DATE + '） ｜ 报告生成时间 ' + fmtDateTime(generatedAt.toISOString()));
  lines.push('> 统一社会信用代码：' + dash(company.creditCode) + ' ｜ 合作场景：' + dash(company.scenario));
  lines.push('> 数据来源：企查查 Connector（实时拉取，若已拉取）与人工录入');
  lines.push('');

  lines.push('## 一、结论速览');
  lines.push('');
  lines.push('| 项目 | 结论 |');
  lines.push('| --- | --- |');
  lines.push('| 风险等级 | ' + mdCell(evaluation.evaluable ? evaluation.level + '（综合风险分 ' + evaluation.score + '）' : '待评估（暂无数据）') + ' |');
  lines.push('| 合作建议 | ' + mdCell(evaluation.recommendation) + ' |');
  lines.push('| 结论说明 | ' + mdCell(evaluation.levelDesc) + ' |');
  lines.push('| 红线指标 | ' + mdCell(evaluation.redline.triggered ? '已触发：' + evaluation.redline.factors.map((f) => f.factor + ' ' + f.count + ' 条').join('、') : '未触发') + ' |');
  lines.push('| 核心数据完整性 | ' + evaluation.completeness.coreOk + ' / ' + evaluation.completeness.coreTotal + ' 个核心维度已取得 |');
  if (evaluation.missing.length) lines.push('| 未取得核心维度 | ' + mdCell(evaluation.missing.map((m) => m.label + '：' + m.statusLabel).join('；')) + ' |');
  lines.push('| 场景提示 | ' + mdCell(evaluation.scenarioTip) + ' |');
  if (evaluation.evaluable && topRisks(evaluation).length) lines.push('| 主要风险要点 | ' + mdCell(topRisks(evaluation).join('；')) + ' |');
  lines.push('');

  lines.push('## 二、评分明细（统一口径）');
  lines.push('');
  if (!evaluation.evaluable) {
    lines.push('暂无可用数据，未形成评分。请先拉取企查查数据或人工录入工商、风险信息。');
  } else {
    lines.push('| 维度 | 评分项 | 说明 | 分值 |');
    lines.push('| --- | --- | --- | --- |');
    for (const it of evaluation.items) {
      lines.push('| ' + mdCell(it.dimension) + ' | ' + mdCell(it.label) + ' | ' + mdCell(it.detail || '—') + ' | ' + (it.points > 0 ? '+' : '') + it.points + ' |');
    }
    lines.push('| **合计** | | | **' + evaluation.score + '** |');
    if (evaluation.unscoredFactors?.length) {
      lines.push('');
      lines.push('未纳入评分的风险因子（仅提示）：' + evaluation.unscoredFactors.map((f) => f.factor + ' ' + f.count + ' 条').join('、'));
    }
  }
  lines.push('');

  lines.push('## 三、工商基本信息');
  lines.push('');
  lines.push('| 字段 | 内容 |');
  lines.push('| --- | --- |');
  lines.push('| 企业名称 | ' + mdCell(company.name) + ' |');
  lines.push('| 统一社会信用代码 | ' + mdCell(dash(company.creditCode)) + ' |');
  lines.push('| 登记状态 | ' + mdCell(dash(facts.status)) + ' |');
  lines.push('| 法定代表人 | ' + mdCell(dash(facts.legalRep)) + ' |');
  lines.push('| 成立日期 | ' + mdCell(dash(facts.establishedDate)) + ' |');
  lines.push('| 注册资本 | ' + mdCell(money(facts.registeredCapital)) + ' |');
  lines.push('| 实缴资本 | ' + mdCell(money(facts.paidInCapital)) + ' |');
  lines.push('| 企业类型 | ' + mdCell(dash(facts.enterpriseType)) + ' |');
  lines.push('| 所属行业 | ' + mdCell(dash(facts.industry)) + ' |');
  lines.push('| 所属地区 | ' + mdCell(dash(facts.region)) + ' |');
  lines.push('| 参保人数 | ' + mdCell(facts.socialInsuranceCount != null ? String(facts.socialInsuranceCount) + ' 人' : '—') + ' |');
  lines.push('| 分支机构参保人数 | ' + mdCell(facts.branchInsuranceCount != null ? String(facts.branchInsuranceCount) + ' 人' : '—') + ' |');
  lines.push('| 登记机关 | ' + mdCell(dash(facts.registrationAuthority)) + ' |');
  lines.push('| 核准日期 | ' + mdCell(dash(facts.approvalDate)) + ' |');
  lines.push('| 注册地址 | ' + mdCell(dash(facts.address)) + ' |');
  lines.push('');

  lines.push('## 四、经营与股权');
  lines.push('');
  const opRows = [
    ['实际控制人', dash(facts.actualController)],
    ['股东结构', dash(facts.shareholders)],
    ['主要人员', dash(facts.keyPersonnel)],
    ['企业规模', dash(facts.companySize)],
    ['企查查行业归类', dash(facts.industryProfile)],
    ['资质摘要', dash(facts.qualificationsSummary)],
    ['纳税人资质', dash(facts.taxpayerSummary || facts.taxpayerQualification)],
    ['年度营收', money(facts.revenue)],
    ['净利润', money(facts.netProfit)],
    ['毛利率', pct(facts.grossMargin)],
    ['资产负债率', pct(facts.debtRatio)],
    ['年报 / 经营摘要', dash(facts.annualReportSummary)],
    ['企业简介', dash(facts.profileSummary)],
  ];
  lines.push('| 字段 | 内容 |');
  lines.push('| --- | --- |');
  for (const [k, v] of opRows) lines.push('| ' + mdCell(k) + ' | ' + mdCell(v) + ' |');
  lines.push('');

  lines.push('## 五、司法与经营风险要点');
  lines.push('');
  const rs = company.riskScan;
  if (rs && Array.isArray(rs.factors) && rs.factors.length) {
    const pos = rs.factors.filter((f) => f.count > 0);
    lines.push('- 扫描范围：' + rs.factors.length + ' 项风险因子，' + pos.length + ' 项有记录、' + (rs.factors.length - pos.length) + ' 项无记录（拉取时间 ' + fmtDateTime(rs.fetchedAt) + '）。');
    lines.push('- 硬性红线指标：' + (evaluation.redline.triggered ? '已触发（' + evaluation.redline.factors.map((f) => f.factor + ' ' + f.count + ' 条').join('、') + '）' : '未触发'));
    lines.push('');
    if (pos.length) {
      lines.push('| 风险因子 | 条数 |');
      lines.push('| --- | --- |');
      for (const f of pos.sort((a, b) => b.count - a.count)) lines.push('| ' + mdCell(f.factor) + ' | ' + f.count + ' |');
    } else {
      lines.push('本次扫描未发现任何有记录的风险因子。');
    }
  } else {
    lines.push('- 尚未拉取自身风险扫描数据（未取得不等同于无记录）。');
  }
  lines.push('');
  const rr = company.relatedRisk;
  if (rr) {
    lines.push('**关联方风险**：有风险关联方 ' + rr.riskyCount + ' 个（拉取时间 ' + fmtDateTime(rr.fetchedAt) + '）。');
    const kc = Object.entries(rr.keyCounts || {}).filter(([, v]) => Number(v) > 0);
    if (kc.length) lines.push('- 关键风险计数：' + kc.map(([k, v]) => k + ' ' + v + ' 条').join('、'));
    if (rr.judicialTypes?.length) lines.push('- 关联司法案件：' + rr.judicialTypes.map((x) => x.type + ' ' + x.count + ' 条').join('、'));
    if (rr.otherRisks?.length) lines.push('- 其他关联风险：' + rr.otherRisks.map((x) => x.type + ' ' + x.count + ' 条').join('、'));
  } else {
    lines.push('**关联方风险**：尚未拉取关联风险扫描数据（未取得不等同于无记录）。');
  }
  lines.push('');

  lines.push('## 六、舆情要点');
  lines.push('');
  const nw = company.news;
  if (nw) {
    lines.push('- 新闻舆情共 ' + (nw.total ?? '—') + ' 条，本次返回样本 ' + (nw.returned ?? nw.items?.length ?? 0) + ' 条，其中消极 ' + (nw.negativeCount ?? 0) + ' 条（拉取时间 ' + fmtDateTime(nw.fetchedAt) + '）。');
    const negs = (nw.items || []).filter((it) => it.sentiment === '消极');
    if (negs.length) {
      lines.push('');
      lines.push('| 标题 | 发布时间 | 来源 |');
      lines.push('| --- | --- | --- |');
      for (const it of negs) lines.push('| ' + mdCell(it.title) + ' | ' + mdCell(it.date) + ' | ' + mdCell(it.source) + ' |');
    } else {
      lines.push('- 本次返回样本中未发现消极舆情。');
    }
  } else {
    lines.push('尚未拉取新闻舆情数据（未取得不等同于无记录）。');
  }
  lines.push('');

  lines.push('## 七、人工补充风险与合规附加项');
  lines.push('');
  if (Array.isArray(company.manualRisks) && company.manualRisks.length) {
    lines.push('| 维度 | 严重度 | 标题 | 说明 |');
    lines.push('| --- | --- | --- | --- |');
    for (const r of company.manualRisks) lines.push('| ' + mdCell(r.dimension) + ' | ' + mdCell(r.severity) + ' | ' + mdCell(r.title) + ' | ' + mdCell(r.note || '—') + ' |');
  } else {
    lines.push('未录入人工补充风险或出海合规附加项。');
  }
  lines.push('');

  lines.push('## 八、人工备注与复核事项');
  lines.push('');
  lines.push(company.notes ? String(company.notes) : '无。');
  lines.push('');

  lines.push('## 九、数据来源与未取得项');
  lines.push('');
  lines.push('| 维度 | 状态 | 拉取时间 |');
  lines.push('| --- | --- | --- |');
  for (const def of SECTION_DEFS) {
    const s = sourceStatus(company, def.key);
    lines.push('| ' + mdCell(def.label + (def.core ? '（核心）' : '（扩展）')) + ' | ' + mdCell(s.label) + ' | ' + mdCell(fmtDateTime(s.fetchedAt)) + ' |');
  }
  lines.push('');
  lines.push('> 口径说明：企查查接口额度不足或调用失败时，对应维度标注为“未取得”，不等同于“无记录”；人工录入信息按实际填写展示。本次为桌面数据核验，不替代现场核查、财务报表与银行流水核验。');
  lines.push('');
  lines.push('---');
  lines.push('评估口径 ' + RUBRIC_VERSION + ' ｜ 报告生成于 ' + fmtDateTime(generatedAt.toISOString()));
  lines.push('');
  return lines.join('\n');
}

function csvCell(v) {
  const s = v == null ? '' : String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function buildCsv(company, evaluation, generatedAt = new Date()) {
  const facts = company.facts ?? {};
  const rows = [];
  const add = (cat, k, v) => rows.push([cat, k, v == null || v === '' ? '—' : String(v)]);
  add('报告', '公司名称', company.name);
  add('报告', '统一社会信用代码', company.creditCode);
  add('报告', '合作场景', company.scenario);
  add('报告', '评估口径版本', RUBRIC_VERSION);
  add('报告', '生成时间', fmtDateTime(generatedAt.toISOString()));
  add('结论', '是否可评估', evaluation.evaluable ? '是' : '否（待补充数据）');
  add('结论', '风险等级', evaluation.evaluable ? evaluation.level : '待评估');
  add('结论', '综合风险分', evaluation.evaluable ? evaluation.score : '—');
  add('结论', '合作建议', evaluation.recommendation);
  add('结论', '结论说明', evaluation.levelDesc);
  add('结论', '红线指标', evaluation.redline.triggered ? '已触发：' + evaluation.redline.factors.map((f) => f.factor + ' ' + f.count + ' 条').join('、') : '未触发');
  add('结论', '核心数据完整性', evaluation.completeness.coreOk + '/' + evaluation.completeness.coreTotal);
  add('结论', '未取得核心维度', evaluation.missing.map((m) => m.label + '：' + m.statusLabel).join('；'));
  add('结论', '场景提示', evaluation.scenarioTip);
  add('工商', '登记状态', facts.status);
  add('工商', '法定代表人', facts.legalRep);
  add('工商', '成立日期', facts.establishedDate);
  add('工商', '注册资本（万元）', facts.registeredCapital);
  add('工商', '实缴资本（万元）', facts.paidInCapital);
  add('工商', '企业类型', facts.enterpriseType);
  add('工商', '所属行业', facts.industry);
  add('工商', '所属地区', facts.region);
  add('工商', '参保人数', facts.socialInsuranceCount);
  add('工商', '分支机构参保人数', facts.branchInsuranceCount);
  add('工商', '登记机关', facts.registrationAuthority);
  add('工商', '核准日期', facts.approvalDate);
  add('工商', '注册地址', facts.address);
  add('经营与股权', '实际控制人', facts.actualController);
  add('经营与股权', '股东结构', facts.shareholders);
  add('经营与股权', '主要人员', facts.keyPersonnel);
  add('经营与股权', '企业规模', facts.companySize);
  add('经营与股权', '资质摘要', facts.qualificationsSummary);
  add('经营与股权', '纳税人资质', facts.taxpayerSummary || facts.taxpayerQualification);
  add('经营与股权', '年度营收（万元）', facts.revenue);
  add('经营与股权', '净利润（万元）', facts.netProfit);
  add('经营与股权', '毛利率（%）', facts.grossMargin);
  add('经营与股权', '资产负债率（%）', facts.debtRatio);
  add('经营与股权', '年报/经营摘要', facts.annualReportSummary);
  if (company.riskScan?.factors) {
    for (const f of company.riskScan.factors) {
      if (f.count > 0) add('司法与经营风险', f.factor + '（条）', f.count);
    }
    add('司法与经营风险', '扫描因子数', company.riskScan.factors.length);
    add('司法与经营风险', '有记录因子数', company.riskScan.factors.filter((f) => f.count > 0).length);
  } else {
    add('司法与经营风险', '自身风险扫描', '未取得');
  }
  if (company.relatedRisk) {
    add('关联风险', '有风险关联方数（个）', company.relatedRisk.riskyCount);
    for (const [k, v] of Object.entries(company.relatedRisk.keyCounts || {})) add('关联风险', k + '（条）', v);
  } else {
    add('关联风险', '关联方风险扫描', '未取得');
  }
  if (company.news) {
    add('舆情', '新闻舆情总数（条）', company.news.total);
    add('舆情', '返回样本数（条）', company.news.returned);
    add('舆情', '消极舆情数（条）', company.news.negativeCount);
  } else {
    add('舆情', '新闻舆情', '未取得');
  }
  for (const r of company.manualRisks || []) add('附加核查项', r.title + '（' + r.dimension + '·' + r.severity + '）', r.note || '');
  add('备注', '人工备注与复核事项', company.notes);
  for (const def of SECTION_DEFS) {
    const s = sourceStatus(company, def.key);
    add('数据来源', SECTION_LABELS[def.key], s.label + (s.fetchedAt ? '（' + fmtDateTime(s.fetchedAt) + '）' : ''));
  }
  const header = '类别,指标,值';
  const body = rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
  return '\uFEFF' + header + '\r\n' + body + '\r\n';
}

export function buildJson(company, evaluation, generatedAt = new Date()) {
  return JSON.stringify({
    rubricVersion: RUBRIC_VERSION,
    rubricEffectiveDate: RUBRIC_EFFECTIVE_DATE,
    generatedAt: generatedAt.toISOString(),
    company: {
      id: company.id,
      name: company.name,
      creditCode: company.creditCode,
      scenario: company.scenario,
      notes: company.notes,
      createdAt: company.createdAt,
      updatedAt: company.updatedAt,
      facts: company.facts,
      riskScan: company.riskScan,
      relatedRisk: company.relatedRisk,
      news: company.news,
      manualRisks: company.manualRisks,
      sources: company.sources,
      lastFetch: company.lastFetch,
    },
    evaluation,
    riskLevels: RISK_LEVELS,
  }, null, 2);
}

export function fileBaseName(company) {
  const safe = String(company.name || 'company').replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 60);
  return safe + '_供应商风险报告';
}
