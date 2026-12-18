// 供应商尽调统一评估口径（规则评分，全部公司共用同一版本）
export const RUBRIC_VERSION = 'v1.0';
export const RUBRIC_EFFECTIVE_DATE = '2026-12-16';

export const SCENARIOS = ['我方付款采购', '签约合作', '联合投标', '我方收款销售', '其他'];

export const SCENARIO_TIPS = {
  '我方付款采购': '建议落实原厂授权链、履约保证金或银行保函、按验收节点付款；单笔超 50 万元订单要求履约担保。',
  '签约合作': '建议明确授权范围与代理等级、客户与区域边界、质保与连带责任划分。',
  '联合投标': '建议明确联合体分工与连带责任、牵头方及收款路径。',
  '我方收款销售': '建议核定信用额度与账期，约定逾期违约与停止供货条款。',
  '其他': '建议按通用采购与合规条款把关，并在合同中约定退出与替换机制。',
};

export const SECTION_DEFS = [
  { key: 'registration', label: '工商登记信息', core: true, tool: 'get_company_registration_info' },
  { key: 'riskScan', label: '自身风险扫描', core: true, tool: 'get_company_risk_scan' },
  { key: 'relatedRisk', label: '关联方风险扫描', core: true, tool: 'get_company_related_risk_scan' },
  { key: 'news', label: '新闻舆情', core: true, tool: 'get_news_sentiment' },
  { key: 'profile', label: '企业画像', core: false, tool: 'get_company_profile' },
  { key: 'shareholder', label: '股东信息', core: false, tool: 'get_shareholder_info' },
  { key: 'actualController', label: '实际控制人', core: false, tool: 'get_actual_controller' },
  { key: 'keyPersonnel', label: '主要人员', core: false, tool: 'get_key_personnel' },
  { key: 'qualifications', label: '资质证书', core: false, tool: 'get_qualifications' },
  { key: 'taxpayer', label: '纳税人资质', core: false, tool: 'get_taxpayer_qualification' },
];

export const SECTION_LABELS = Object.fromEntries(SECTION_DEFS.map((s) => [s.key, s.label]));

export const STATUS_LABELS = {
  ok: '已取得',
  not_fetched: '未拉取',
  quota: '未取得（接口额度不足）',
  denied: '未取得（未授权或已拒绝）',
  approval_required: '未取得（待授权）',
  unavailable: '未取得（通道不可用）',
  parse_error: '未取得（返回结构无法识别）',
  error: '未取得（接口异常）',
  not_found: '未匹配到主体',
};

// 硬性风险指标：任一命中即触发红线，等级不低于“中高”
export const RED_LINE_FACTORS = ['失信信息', '被执行人', '限制高消费', '终本案件', '严重违法', '经营异常', '破产重整', '注销备案', '简易注销', '清算信息'];

// 风险因子评分：fixed 固定分；fn 按条数计分
const FACTOR_RULES = {
  失信信息: { fixed: 25, redline: true },
  被执行人: { fixed: 20, redline: true },
  限制高消费: { fixed: 15, redline: true },
  终本案件: { fixed: 15, redline: true },
  严重违法: { fixed: 20, redline: true },
  经营异常: { fixed: 12, redline: true },
  破产重整: { fixed: 25, redline: true },
  税收违法: { fixed: 10 },
  欠税公告: { fixed: 8 },
  惩戒名单: { fixed: 8 },
  股权冻结: { fixed: 8 },
  司法拍卖: { fixed: 5 },
  违约事项: { fixed: 8 },
  税务非正常户: { fixed: 10 },
  限制出境: { fixed: 10 },
  简易注销: { fixed: 15, redline: true },
  注销备案: { fixed: 15, redline: true },
  清算信息: { fixed: 15, redline: true },
  行政处罚: { fn: (n) => Math.min(n, 2) * 6 },
  环保处罚: { fn: (n) => Math.min(n, 2) * 4 },
  裁判文书: { fn: (n) => Math.min(n, 5) * 1 },
  立案信息: { fn: (n) => Math.min(n, 5) * 1 },
  开庭公告: { fn: (n) => Math.min(Math.ceil(Math.min(n, 8) / 2), 4) },
  法院公告: { fn: (n) => Math.min(Math.ceil(Math.min(n, 6) / 2), 3) },
  送达公告: { fn: (n) => Math.min(Math.ceil(Math.min(n, 4) / 2), 2) },
  诉前调解: { fn: (n) => Math.min(Math.ceil(Math.min(n, 4) / 2), 2) },
  担保信息: { fn: (n) => Math.min(Math.ceil(Math.min(n, 8) / 2), 4) },
  股权出质: { fn: (n) => Math.min(Math.ceil(Math.min(n, 4) / 2), 2) },
  动产抵押: { fn: (n) => Math.min(Math.ceil(Math.min(n, 4) / 2), 2) },
  土地抵押: { fn: (n) => Math.min(Math.ceil(Math.min(n, 4) / 2), 2) },
  劳动仲裁: { fn: (n) => Math.min(Math.ceil(Math.min(n, 4) / 2), 2) },
};

export const FACTOR_RULE_TABLE = Object.entries(FACTOR_RULES).map(([factor, r]) => ({
  factor,
  points: r.fixed != null ? r.fixed : null,
  formula: r.fn ? r.fn.toString() : null,
  redline: !!r.redline,
}));

export const RISK_LEVELS = [
  { level: '低', tone: 'low', min: 0, max: 9, recommendation: '建议合作', desc: '可作核心供应商，按常规采购流程推进。' },
  { level: '中低', tone: 'midlow', min: 10, max: 19, recommendation: '建议合作（限定品类）', desc: '可作二供或定制项目供货方，小额起步。' },
  { level: '中', tone: 'mid', min: 20, max: 34, recommendation: '有条件合作（限定品类 + 履约担保）', desc: '限定品类与金额，要求履约担保并控制敞口。' },
  { level: '中高', tone: 'midhigh', min: 35, max: 54, recommendation: '谨慎合作（条件苛刻才用）', desc: '接受履约保函、里程碑付款与背靠背条款方可合作。' },
  { level: '高', tone: 'high', min: 55, max: Infinity, recommendation: '不建议合作', desc: '风险显著，建议评估替代供应商。' },
];

export const MANUAL_SEVERITY_POINTS = { 关注: 2, 重要: 5, 严重: 10 };
export const MANUAL_DIMENSIONS = ['经营与股权', '司法与诉讼', '舆情', '出海合规', '其他'];

function num(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function hasAnyFact(facts) {
  if (!facts || typeof facts !== 'object') return false;
  return Object.entries(facts).some(([k, v]) => {
    if (v == null || v === '') return false;
    if (Array.isArray(v)) return v.length > 0;
    return true;
  });
}

export function levelForScore(score) {
  return RISK_LEVELS.find((l) => score >= l.min && score <= l.max) ?? RISK_LEVELS[RISK_LEVELS.length - 1];
}

/**
 * 对一家公司按统一口径实时计算评估结论。
 * @param {any} company
 * @param {Date} [now]
 */
export function evaluateCompany(company, now = new Date()) {
  const facts = company?.facts ?? {};
  const sources = company?.sources ?? {};
  const riskScan = company?.riskScan ?? null;
  const relatedRisk = company?.relatedRisk ?? null;
  const news = company?.news ?? null;
  const manualRisks = Array.isArray(company?.manualRisks) ? company.manualRisks : [];

  const regOk = sources.registration?.status === 'ok';
  const evaluable = regOk || hasAnyFact(facts) || (riskScan && Array.isArray(riskScan.factors)) || !!news || !!relatedRisk || manualRisks.length > 0;

  const items = [];
  const redlineFactors = [];
  const unscoredFactors = [];

  // A. 主体与存续
  const status = typeof facts.status === 'string' ? facts.status.trim() : '';
  if (status && !/存续|在营|开业|在业|正常/.test(status)) {
    items.push({ dimension: '主体与存续', label: '登记状态异常', points: 30, detail: '登记状态为“' + status + '”' });
  }
  let ageYears = null;
  if (typeof facts.establishedDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(facts.establishedDate)) {
    const t = Date.parse(facts.establishedDate.slice(0, 10) + 'T00:00:00Z');
    if (Number.isFinite(t)) {
      ageYears = Math.max(0, (now.getTime() - t) / (365.25 * 24 * 3600 * 1000));
      if (ageYears < 2) items.push({ dimension: '主体与存续', label: '成立年限不足 2 年', points: 6, detail: '成立约 ' + ageYears.toFixed(1) + ' 年' });
      else if (ageYears < 5) items.push({ dimension: '主体与存续', label: '成立年限不足 5 年', points: 3, detail: '成立约 ' + ageYears.toFixed(1) + ' 年' });
    }
  }
  const regCap = num(facts.registeredCapital);
  const paidCap = num(facts.paidInCapital);
  let paidRatio = null;
  if (regCap != null && regCap > 0 && paidCap != null && paidCap >= 0) {
    paidRatio = paidCap / regCap;
    if (paidRatio < 0.3) items.push({ dimension: '主体与存续', label: '实缴资本不足注册资本 30%', points: 8, detail: '实缴率 ' + (paidRatio * 100).toFixed(1) + '%（实缴 ' + paidCap + ' 万 / 注册 ' + regCap + ' 万）' });
    else if (paidRatio < 0.6) items.push({ dimension: '主体与存续', label: '实缴资本不足注册资本 60%', points: 4, detail: '实缴率 ' + (paidRatio * 100).toFixed(1) + '%（实缴 ' + paidCap + ' 万 / 注册 ' + regCap + ' 万）' });
  }
  const insured = num(facts.socialInsuranceCount);
  if (insured != null) {
    if (insured < 20) items.push({ dimension: '主体与存续', label: '参保人数少于 20 人', points: 6, detail: '参保 ' + insured + ' 人' });
    else if (insured < 50) items.push({ dimension: '主体与存续', label: '参保人数少于 50 人', points: 4, detail: '参保 ' + insured + ' 人' });
    else if (insured < 100) items.push({ dimension: '主体与存续', label: '参保人数少于 100 人', points: 2, detail: '参保 ' + insured + ' 人' });
  }

  // B. 司法与经营风险
  let scanPositive = null;
  if (riskScan && Array.isArray(riskScan.factors) && riskScan.factors.length > 0) {
    scanPositive = 0;
    for (const f of riskScan.factors) {
      const count = Number(f.count) || 0;
      if (count <= 0) continue;
      scanPositive += 1;
      const rule = FACTOR_RULES[f.factor];
      if (!rule) { unscoredFactors.push({ factor: f.factor, count }); continue; }
      const pts = rule.fixed != null ? rule.fixed : rule.fn(count);
      if (pts > 0) items.push({ dimension: '司法与经营风险', label: f.factor, points: pts, detail: f.factor + ' ' + count + ' 条' });
      if (rule.redline || RED_LINE_FACTORS.includes(f.factor)) redlineFactors.push({ factor: f.factor, count });
    }
    if (scanPositive === 0) {
      items.push({ dimension: '司法与经营风险', label: '风险因子扫描', points: 0, detail: riskScan.factors.length + ' 项风险因子均无记录' });
    }
  }
  if (relatedRisk) {
    const n = Number(relatedRisk.riskyCount);
    if (Number.isFinite(n) && n > 0) {
      const pts = n >= 50 ? 5 : n >= 10 ? 3 : 1;
      items.push({ dimension: '司法与经营风险', label: '关联方风险', points: pts, detail: '有风险关联方 ' + n + ' 个' });
    }
  }

  // C. 舆情
  if (news) {
    const neg = Number(news.negativeCount) || 0;
    if (neg > 5) items.push({ dimension: '舆情', label: '消极舆情偏多', points: 8, detail: '消极舆情 ' + neg + ' 条（共 ' + (news.total ?? '—') + ' 条）' });
    else if (neg >= 3) items.push({ dimension: '舆情', label: '存在消极舆情', points: 6, detail: '消极舆情 ' + neg + ' 条（共 ' + (news.total ?? '—') + ' 条）' });
    else if (neg >= 1) items.push({ dimension: '舆情', label: '存在消极舆情', points: 3, detail: '消极舆情 ' + neg + ' 条（共 ' + (news.total ?? '—') + ' 条）' });
    else items.push({ dimension: '舆情', label: '新闻舆情', points: 0, detail: '未发现消极舆情' });
  }

  // D. 附加核查项（人工补充风险）
  let manualTotal = 0;
  for (const r of manualRisks) {
    const pts = MANUAL_SEVERITY_POINTS[r.severity] ?? 2;
    manualTotal += pts;
    items.push({ dimension: '附加核查项', label: (r.title || '未命名风险') + '（' + (r.dimension || '其他') + '·' + (r.severity || '关注') + '）', points: pts, detail: r.note || '' });
  }
  if (manualTotal > 20) {
    items.push({ dimension: '附加核查项', label: '附加项封顶（上限 20 分）', points: 20 - manualTotal, detail: '人工附加项合计 ' + manualTotal + ' 分，超过上限部分不计入' });
  }

  let total = items.reduce((sum, it) => sum + it.points, 0);
  const redlineTriggered = redlineFactors.length > 0;
  if (redlineTriggered && total < 35) {
    items.push({ dimension: '红线校验', label: '触发硬性风险指标，风险分下限 35', points: 35 - total, detail: redlineFactors.map((f) => f.factor + ' ' + f.count + ' 条').join('、') });
    total = 35;
  }
  const score = Math.max(0, Math.min(100, Math.round(total)));

  const missing = [];
  let coreOk = 0;
  for (const def of SECTION_DEFS) {
    if (!def.core) continue;
    const st = sources[def.key]?.status ?? 'not_fetched';
    if (st === 'ok') coreOk += 1;
    else missing.push({ key: def.key, label: def.label, status: st, statusLabel: STATUS_LABELS[st] ?? st });
  }

  if (!evaluable) {
    return {
      evaluable: false,
      score: null,
      level: '待评估',
      tone: 'none',
      recommendation: '待补充数据后评估',
      levelDesc: '尚未取得工商、风险或人工录入信息，无法形成评估结论。',
      redline: { triggered: false, factors: [] },
      items: [],
      missing,
      completeness: { coreOk, coreTotal: 4, anySection: false },
      unscoredFactors,
      scenario: company?.scenario ?? '',
      scenarioTip: SCENARIO_TIPS[company?.scenario] ?? SCENARIO_TIPS['其他'],
      rubricVersion: RUBRIC_VERSION,
    };
  }

  const lv = levelForScore(score);
  return {
    evaluable: true,
    score,
    level: lv.level,
    tone: lv.tone,
    recommendation: lv.recommendation,
    levelDesc: lv.desc,
    redline: { triggered: redlineTriggered, factors: redlineFactors },
    items,
    missing,
    completeness: { coreOk, coreTotal: 4, anySection: coreOk > 0 || !!news || !!relatedRisk || !!riskScan || hasAnyFact(facts) },
    unscoredFactors,
    scenario: company?.scenario ?? '',
    scenarioTip: SCENARIO_TIPS[company?.scenario] ?? SCENARIO_TIPS['其他'],
    rubricVersion: RUBRIC_VERSION,
  };
}

export function evaluableSummary(company) {
  return evaluateCompany(company);
}
