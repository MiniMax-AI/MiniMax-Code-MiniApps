import { decodeHostConnectorValue } from './host-connector-value.mjs';
import { SECTION_DEFS, SECTION_LABELS, STATUS_LABELS } from './scoring.mjs';

export class SectionError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function isRecord(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function str(v, max = 4000) {
  if (v == null) return '';
  return String(v).replace(/\s+/g, ' ').trim().slice(0, max);
}

function numOrNull(v) {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : null;
}

function parseCapital(v) {
  if (v == null) return null;
  const s = String(v).replace(/,/g, '');
  const m = s.match(/([\d.]+)\s*(亿|万)?/);
  if (!m) return null;
  let n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  if (m[2] === '亿') n *= 10000;
  return Math.round(n * 10000) / 10000;
}

function safeHttpUrl(u) {
  const s = str(u, 500);
  return /^https?:\/\//i.test(s) ? s : '';
}

export function classifyConnectorError(error) {
  const code = error && error.code;
  const rawMsg = String(error?.message ?? '');
  if (code === 'PERMISSION_DENIED') return { status: 'denied', message: '企查查数据通道未授权（已拒绝或已在插件详情中关闭），该维度未取得。' };
  if (code === 'APPROVAL_REQUIRED') return { status: 'approval_required', message: '尚未完成企查查授权：请重试并在授权提示中选择允许。' };
  if (code === 'NOT_PERMITTED') return { status: 'unavailable', message: '应用未声明企查查数据通道权限，无法拉取。' };
  if (code === 'CONNECTOR_PROVIDER_ERROR') {
    if (/credit_balance_insufficient|402|积分|额度|余额/i.test(rawMsg)) return { status: 'quota', message: '企查查接口额度不足（credit_balance_insufficient），该维度未取得。' };
    return { status: 'error', message: '企查查接口报错，该维度未取得。' };
  }
  if (code === 'CONNECTOR_UNAVAILABLE') return { status: 'unavailable', message: '企查查数据通道当前不可用。' };
  if (code === 'CONNECTOR_TIMEOUT') return { status: 'error', message: '企查查接口调用超时，该维度未取得。' };
  if (code === 'REQUEST_CANCELLED') return { status: 'error', message: '请求已取消，该维度未取得。' };
  return { status: 'error', message: '数据通道异常，该维度未取得。' };
}

// ---------- 解析器：仅按实测返回结构解析；结构不符即报 parse_error，不当作“无记录” ----------

function parseRegistration(obj, now) {
  if (!isRecord(obj) || (!obj.统一社会信用代码 && !obj.企业名称 && !obj.登记状态)) {
    throw new SectionError('parse_error', '工商登记返回结构无法识别');
  }
  const ind = isRecord(obj.国标行业) ? [obj.国标行业.门类, obj.国标行业.大类, obj.国标行业.中类, obj.国标行业.小类].filter(Boolean).join(' / ') : '';
  const facts = {};
  const set = (k, v) => { if (v !== '' && v != null) facts[k] = v; };
  set('status', str(obj.登记状态, 80));
  set('legalRep', str(obj.法定代表人, 80));
  set('establishedDate', str(obj.成立日期, 20));
  const rc = parseCapital(obj.注册资本);
  const pc = parseCapital(obj.实缴资本);
  if (rc != null) facts.registeredCapital = rc;
  if (pc != null) facts.paidInCapital = pc;
  set('enterpriseType', str(obj.企业类型, 120));
  set('industry', str(ind, 160));
  set('region', str(obj.所属地区, 120));
  set('address', str(obj.注册地址, 300));
  set('registrationAuthority', str(obj.登记机关, 160));
  set('approvalDate', str(obj.核准日期, 20));
  const ins = numOrNull(obj.参保人数);
  const bins = numOrNull(obj.分支机构参保人数);
  if (ins != null) facts.socialInsuranceCount = ins;
  if (bins != null) facts.branchInsuranceCount = bins;
  set('taxpayerQualification', str(obj.纳税人资质, 120));
  set('businessScope', str(obj.经营范围, 4000));
  return { facts, creditCode: str(obj.统一社会信用代码, 32), matchedName: str(obj.企业名称, 120) };
}

function parseRiskScan(obj, now) {
  if (!isRecord(obj) || !Array.isArray(obj.风险因子扫描)) throw new SectionError('parse_error', '风险扫描返回结构无法识别');
  const factors = obj.风险因子扫描.map((f) => ({
    factor: str(f?.风险因子, 40),
    count: Math.max(0, Math.round(Number(f?.条目数) || 0)),
    tool: str(f?.明细工具, 60),
  })).filter((f) => f.factor);
  if (factors.length === 0) throw new SectionError('parse_error', '风险扫描返回的风险因子列表为空，无法识别');
  const positiveCount = factors.filter((f) => f.count > 0).length;
  return {
    riskScan: {
      fetchedAt: now,
      factors,
      positiveCount,
      zeroCount: factors.length - positiveCount,
      summary: str(obj.摘要, 600),
    },
  };
}

function parseRelatedRisk(obj, now) {
  if (!isRecord(obj) || !isRecord(obj.维度计数汇总)) throw new SectionError('parse_error', '关联风险返回结构无法识别');
  const dims = obj.维度计数汇总;
  const keyCounts = {};
  if (isRecord(dims.关键风险)) {
    for (const [k, v] of Object.entries(dims.关键风险)) keyCounts[str(k, 40)] = Math.max(0, Math.round(Number(v) || 0));
  }
  const mapList = (arr) => Array.isArray(arr) ? arr.map((it) => ({ type: str(it?.类型, 60), count: Math.max(0, Math.round(Number(it?.条目数) || 0)) })).filter((it) => it.type) : [];
  return {
    relatedRisk: {
      fetchedAt: now,
      riskyCount: Math.max(0, Math.round(Number(obj.有风险关联方数) || 0)),
      summary: str(obj.摘要, 800),
      keyCounts,
      judicialTypes: mapList(dims.司法案件),
      otherRisks: mapList(dims.其他关联风险),
    },
  };
}

function parseNews(obj, now) {
  if (!isRecord(obj)) throw new SectionError('parse_error', '舆情返回结构无法识别');
  const hasArray = Array.isArray(obj.新闻舆情信息);
  const summary = str(obj.摘要, 400);
  if (!hasArray && !/共有\s*0\s*条/.test(summary)) throw new SectionError('parse_error', '舆情返回结构无法识别');
  const rawItems = hasArray ? obj.新闻舆情信息 : [];
  const items = rawItems.slice(0, 40).map((it) => ({
    title: str(it?.标题, 200),
    sentiment: str(it?.情感类型, 10) || '未知',
    date: str(it?.发布时间, 30),
    source: str(it?.来源, 60),
    url: safeHttpUrl(it?.链接),
  })).filter((it) => it.title);
  const m = summary.match(/共有\s*(\d+)\s*条/);
  const total = m ? Number(m[1]) : items.length;
  const negativeCount = items.filter((it) => it.sentiment === '消极').length;
  return {
    news: {
      fetchedAt: now,
      total,
      returned: items.length,
      negativeCount,
      items,
      summary,
    },
  };
}

function parseProfile(obj) {
  if (!isRecord(obj)) throw new SectionError('parse_error', '企业画像返回结构无法识别');
  const facts = {};
  if (obj.企业规模) facts.companySize = str(obj.企业规模, 40);
  if (isRecord(obj.企查查行业)) facts.industryProfile = [obj.企查查行业.一级, obj.企查查行业.二级, obj.企查查行业.三级, obj.企查查行业.四级].filter(Boolean).map((x) => str(x, 40)).join(' / ');
  if (obj.简介) facts.profileSummary = str(obj.简介, 3000);
  if (Object.keys(facts).length === 0) throw new SectionError('parse_error', '企业画像返回结构无法识别');
  return { facts };
}

function parseShareholder(obj) {
  if (!isRecord(obj)) throw new SectionError('parse_error', '股东信息返回结构无法识别');
  const arr = obj.股东信息;
  if (!Array.isArray(arr)) {
    if (/共有\s*0\s*条|无.*记录/.test(str(obj.摘要, 400))) return { facts: { shareholders: '暂无股东信息记录' } };
    throw new SectionError('parse_error', '股东信息返回结构无法识别');
  }
  const text = arr.map((s) => {
    const name = str(s?.股东名称, 120);
    if (!name) return '';
    const ratio = str(s?.持股比例, 20);
    const sub = str(s?.认缴出资额, 60);
    const paid = str(s?.实缴出资额, 80);
    return name + '（持股 ' + (ratio || '未披露') + (sub ? '，认缴 ' + sub : '') + (paid ? '，实缴 ' + paid : '') + '）';
  }).filter(Boolean).join('；');
  return { facts: { shareholders: text || '暂无股东信息记录' } };
}

function parseActualController(obj) {
  if (!isRecord(obj)) throw new SectionError('parse_error', '实际控制人返回结构无法识别');
  const arr = obj.实际控制人信息;
  if (!Array.isArray(arr)) throw new SectionError('parse_error', '实际控制人返回结构无法识别');
  const text = arr.map((a) => {
    const name = str(a?.实际控制人名称, 120);
    if (!name) return '';
    const parts = [];
    if (a?.总持股比例) parts.push('总持股 ' + str(a.总持股比例, 20));
    if (a?.表决权比例) parts.push('表决权 ' + str(a.表决权比例, 20));
    return name + (parts.length ? '（' + parts.join('，') + '）' : '');
  }).filter(Boolean).join('；');
  return { facts: { actualController: text || '暂无实际控制人记录' } };
}

function parseKeyPersonnel(obj) {
  if (!isRecord(obj)) throw new SectionError('parse_error', '主要人员返回结构无法识别');
  const arr = obj.主要人员信息;
  if (!Array.isArray(arr)) {
    if (/共有\s*0\s*条|无.*记录/.test(str(obj.摘要, 400))) return { facts: { keyPersonnel: '暂无主要人员记录' } };
    throw new SectionError('parse_error', '主要人员返回结构无法识别');
  }
  const text = arr.map((p) => {
    const name = str(p?.姓名, 60);
    if (!name) return '';
    return name + (p?.职务 ? '（' + str(p.职务, 120) + '）' : '');
  }).filter(Boolean).join('；');
  return { facts: { keyPersonnel: text || '暂无主要人员记录' } };
}

function parseQualifications(obj) {
  if (!isRecord(obj)) throw new SectionError('parse_error', '资质证书返回结构无法识别');
  const summary = str(obj.摘要, 1000);
  const arr = Array.isArray(obj.资质证书信息) ? obj.资质证书信息 : null;
  if (!summary && !arr) throw new SectionError('parse_error', '资质证书返回结构无法识别');
  let text = summary;
  if (arr && arr.length > 0) {
    const names = arr.slice(0, 8).map((q) => str(q?.资质名称, 60) + (q?.证书状态 ? '（' + str(q.证书状态, 20) + '）' : '')).filter(Boolean);
    text = (summary ? summary + ' ' : '') + '证书样例：' + names.join('、');
  }
  return { facts: { qualificationsSummary: text.slice(0, 1200) } };
}

function parseTaxpayer(obj) {
  if (!isRecord(obj)) throw new SectionError('parse_error', '纳税人资质返回结构无法识别');
  const arr = obj.纳税人资质信息;
  if (!Array.isArray(arr)) throw new SectionError('parse_error', '纳税人资质返回结构无法识别');
  const text = arr.map((it) => {
    const type = str(it?.纳税人资格类型, 40);
    if (!type) return '';
    return type + (it?.状态 ? '（' + str(it.状态, 20) + '）' : '');
  }).filter(Boolean).join('；');
  return { facts: { taxpayerSummary: text || str(obj.摘要, 300) || '暂无纳税人资质记录' } };
}

const PARSERS = {
  registration: parseRegistration,
  riskScan: parseRiskScan,
  relatedRisk: parseRelatedRisk,
  news: parseNews,
  profile: parseProfile,
  shareholder: parseShareholder,
  actualController: parseActualController,
  keyPersonnel: parseKeyPersonnel,
  qualifications: parseQualifications,
  taxpayer: parseTaxpayer,
};

// ---------- 调用编排 ----------

function toolNameMatches(tool, toolName) {
  const n = String(tool?.name ?? '');
  return n === toolName || n === 'connector__qichacha__' + toolName || n.endsWith('__' + toolName) || n.endsWith(toolName);
}

async function listTools(context, signal) {
  const inv = await context.connector.list({ signal });
  const tools = Array.isArray(inv?.tools) ? inv.tools : [];
  const qcc = tools.filter((t) => t && t.provider === 'qichacha');
  return qcc;
}

function findTool(tools, toolName) {
  return tools.find((t) => toolNameMatches(t, toolName)) ?? null;
}

async function callOne(context, tools, toolName, args, signal) {
  let tool = findTool(tools, toolName);
  if (!tool) throw new SectionError('unavailable', '未找到企查查工具：' + toolName);
  let result;
  try {
    result = await context.connector.call(tool.toolRef, args, { signal });
  } catch (error) {
    if (error && error.code === 'TOOL_REF_STALE') {
      const fresh = await listTools(context, signal);
      tools.length = 0;
      tools.push(...fresh);
      tool = findTool(tools, toolName);
      if (!tool) throw new SectionError('unavailable', '未找到企查查工具：' + toolName);
      result = await context.connector.call(tool.toolRef, args, { signal });
    } else {
      throw error;
    }
  }
  const decoded = decodeHostConnectorValue(result?.value);
  if (decoded == null) throw new SectionError('parse_error', '数据通道返回为空');
  return decoded;
}

async function runPool(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  async function run() {
    while (next < items.length) {
      const idx = next++;
      results[idx] = await worker(items[idx], idx);
    }
  }
  const runners = [];
  for (let i = 0; i < Math.min(limit, items.length); i++) runners.push(run());
  await Promise.all(runners);
  return results;
}

/**
 * 从企查查拉取一家公司的数据。
 * 返回待应用补丁：{ factsPatch, creditCode, matchedName, updates, sectionResults, anchorOk, message, lastFetch }
 */
export async function fetchCompanyFromQichacha(context, company, optionalKeys, signal) {
  const now = new Date().toISOString();
  const sectionResults = [];
  const updates = { factsPatch: {}, creditCode: '', matchedName: '' };

  let tools;
  try {
    tools = await listTools(context, signal);
  } catch (error) {
    const info = classifyConnectorError(error);
    return {
      anchorOk: false,
      message: '无法获取企查查数据通道清单：' + info.message,
      sectionResults,
      updates,
      lastFetch: { at: now, ok: false, message: '数据通道不可用', status: info.status },
    };
  }
  if (!findTool(tools, 'get_company_by_query')) {
    return {
      anchorOk: false,
      message: '当前环境未连接企查查连接器或工具清单不完整，无法拉取实时数据；可先人工录入信息。',
      sectionResults,
      updates,
      lastFetch: { at: now, ok: false, message: '企查查数据通道不可用', status: 'unavailable' },
    };
  }

  // 1) 主体锚定
  let anchor;
  try {
    anchor = await callOne(context, tools, 'get_company_by_query', { searchKey: company.name }, signal);
  } catch (error) {
    const info = error instanceof SectionError ? { status: error.status, message: error.message } : classifyConnectorError(error);
    return {
      anchorOk: false,
      message: '主体识别失败：' + info.message,
      sectionResults,
      updates,
      lastFetch: { at: now, ok: false, message: info.message, status: info.status },
    };
  }
  if (!isRecord(anchor) || typeof anchor.匹配结果 !== 'string') {
    return {
      anchorOk: false,
      message: '主体识别返回结构无法识别，未继续拉取。',
      sectionResults,
      updates,
      lastFetch: { at: now, ok: false, message: '主体识别返回结构无法识别', status: 'parse_error' },
    };
  }
  const match = anchor.匹配结果;
  const infoObj = isRecord(anchor.企业信息) ? anchor.企业信息 : null;
  if (match !== '唯一精确匹配' || !infoObj) {
    let extra = '';
    const cands = Array.isArray(anchor.候选企业) ? anchor.候选企业 : Array.isArray(anchor.候选列表) ? anchor.候选列表 : null;
    if (cands && cands.length) {
      extra = ' 候选：' + cands.slice(0, 3).map((c) => str(c?.企业名称, 60)).filter(Boolean).join('、');
    }
    return {
      anchorOk: false,
      message: '未唯一精确匹配到主体（匹配结果：' + match + '）。请核对并填写完整工商注册名称后重试。' + extra,
      sectionResults,
      updates,
      lastFetch: { at: now, ok: false, message: '主体未唯一精确匹配：' + match, status: 'not_found' },
    };
  }
  const code = str(infoObj.统一社会信用代码, 32);
  const matchedName = str(infoObj.企业名称, 120);
  if (!code) {
    return {
      anchorOk: false,
      message: '主体已匹配但未返回统一社会信用代码，无法继续拉取明细。',
      sectionResults,
      updates,
      lastFetch: { at: now, ok: false, message: '缺少统一社会信用代码', status: 'not_found' },
    };
  }
  updates.creditCode = code;
  updates.matchedName = matchedName;

  // 2) 按维度拉取（核心四项 + 用户勾选的扩展项）
  const wanted = SECTION_DEFS.filter((def) => def.core || (Array.isArray(optionalKeys) && optionalKeys.includes(def.key)));
  const results = await runPool(wanted, 4, async (def) => {
    try {
      const decoded = await callOne(context, tools, def.tool, { searchKey: code }, signal);
      if (!isRecord(decoded)) throw new SectionError('parse_error', (def.label + '返回结构无法识别'));
      const parsed = PARSERS[def.key](decoded, now);
      return { key: def.key, label: def.label, ok: true, status: 'ok', message: '', parsed };
    } catch (error) {
      const info = error instanceof SectionError ? { status: error.status, message: error.message } : classifyConnectorError(error);
      return { key: def.key, label: def.label, ok: false, status: info.status, message: info.message, parsed: null };
    }
  });

  const applied = { facts: null, riskScan: null, relatedRisk: null, news: null };
  for (const r of results) {
    sectionResults.push({ key: r.key, label: r.label, ok: r.ok, status: r.status, statusLabel: STATUS_LABELS[r.status] ?? r.status, message: r.message });
    if (!r.ok || !r.parsed) continue;
    if (r.parsed.facts) updates.factsPatch = { ...updates.factsPatch, ...r.parsed.facts };
    if (r.parsed.riskScan) applied.riskScan = r.parsed.riskScan;
    if (r.parsed.relatedRisk) applied.relatedRisk = r.parsed.relatedRisk;
    if (r.parsed.news) applied.news = r.parsed.news;
    if (r.key === 'registration') {
      if (r.parsed.creditCode) updates.creditCode = r.parsed.creditCode;
      if (r.parsed.matchedName) updates.matchedName = r.parsed.matchedName;
    }
  }
  updates.riskScan = applied.riskScan;
  updates.relatedRisk = applied.relatedRisk;
  updates.news = applied.news;

  const okCount = sectionResults.filter((r) => r.ok).length;
  const failCount = sectionResults.length - okCount;
  const message = failCount === 0
    ? '已从企查查拉取 ' + okCount + ' 个维度。'
    : '已取得 ' + okCount + ' 个维度，' + failCount + ' 个维度未取得（见数据来源状态；未取得不等同于无记录）。';
  const allOk = failCount === 0;
  return {
    anchorOk: true,
    message,
    sectionResults,
    updates,
    lastFetch: { at: now, ok: allOk, message, status: allOk ? 'ok' : 'partial' },
  };
}

export async function probeConnector(context) {
  try {
    const tools = await listTools(context, undefined);
    const has = (t) => !!findTool(tools, t);
    return {
      available: has('get_company_by_query') && has('get_company_registration_info') && has('get_company_risk_scan'),
      provider: 'qichacha',
      toolsFound: tools.length,
      checkedAt: new Date().toISOString(),
      message: tools.length ? '企查查连接器已接入（' + tools.length + ' 个工具可用）' : '未发现企查查连接器工具',
    };
  } catch (error) {
    const info = classifyConnectorError(error);
    return { available: false, provider: 'qichacha', toolsFound: 0, checkedAt: new Date().toISOString(), message: '数据通道检查失败：' + info.message };
  }
}
