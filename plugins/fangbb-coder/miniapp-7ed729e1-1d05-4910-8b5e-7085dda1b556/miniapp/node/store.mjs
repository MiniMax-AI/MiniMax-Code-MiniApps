import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MANUAL_DIMENSIONS, MANUAL_SEVERITY_POINTS, RUBRIC_VERSION, SCENARIOS } from './scoring.mjs';

const MAX_COMPANIES = 200;
const MAX_NAME = 120;

const NUMERIC_FACT_KEYS = ['registeredCapital', 'paidInCapital', 'socialInsuranceCount', 'branchInsuranceCount', 'revenue', 'netProfit', 'grossMargin', 'debtRatio'];
const STRING_FACT_KEYS = {
  status: 80, legalRep: 80, establishedDate: 20, enterpriseType: 120, industry: 160, region: 120, address: 300,
  registrationAuthority: 160, approvalDate: 20, actualController: 300, shareholders: 1200, keyPersonnel: 800,
  companySize: 40, industryProfile: 200, profileSummary: 3000, qualificationsSummary: 1200,
  taxpayerQualification: 120, taxpayerSummary: 600, annualReportSummary: 3000, businessScope: 4000,
};

export class StateError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function createStore(dataDir) {
  const statePath = join(dataDir, 'state.json');
  let dirReady = false;

  async function ensureDir() {
    if (dirReady) return;
    await mkdir(dataDir, { recursive: true });
    dirReady = true;
  }

  async function load() {
    await ensureDir();
    let raw;
    try {
      raw = await readFile(statePath, 'utf8');
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        return { version: 1, rubricVersion: RUBRIC_VERSION, companies: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
      }
      throw new StateError('STATE_READ_FAILED', '无法读取本地数据文件：' + (error?.message ?? '未知错误'));
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new StateError('STATE_CORRUPT', '本地数据文件已损坏（不是有效的 JSON）。已保留原文件且未做任何覆盖，请先备份并修复 dataDir 下的 state.json。');
    }
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.companies)) {
      throw new StateError('STATE_CORRUPT', '本地数据文件结构异常（缺少 companies 列表）。已保留原文件且未做任何覆盖。');
    }
    return parsed;
  }

  async function save(state) {
    await ensureDir();
    state.updatedAt = new Date().toISOString();
    const tmp = statePath + '.' + process.pid + '.' + Date.now() + '.tmp';
    await writeFile(tmp, JSON.stringify(state, null, 2), 'utf8');
    await rename(tmp, statePath);
  }

  return { load, save, statePath };
}

export function cleanName(value) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
}

function cleanText(value, max) {
  if (value == null) return '';
  return String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

function cleanNumber(value) {
  if (value === '' || value == null) return null;
  const n = typeof value === 'number' ? value : Number(String(value).replace(/,/g, '').trim());
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 10000) / 10000;
}

export function sanitizeFacts(input) {
  const out = {};
  if (!input || typeof input !== 'object') return out;
  for (const key of NUMERIC_FACT_KEYS) {
    if (key in input) {
      const n = cleanNumber(input[key]);
      if (n != null) out[key] = n;
    }
  }
  for (const [key, max] of Object.entries(STRING_FACT_KEYS)) {
    if (key in input) {
      const s = cleanText(input[key], max);
      if (s) out[key] = s;
    }
  }
  return out;
}

export function sanitizeManualRisk(input) {
  if (!input || typeof input !== 'object') throw new StateError('INVALID_RISK', '风险项内容无效');
  const title = cleanText(input.title, 80);
  if (!title) throw new StateError('INVALID_RISK', '请填写风险项标题');
  const dimension = MANUAL_DIMENSIONS.includes(input.dimension) ? input.dimension : '其他';
  const severity = Object.prototype.hasOwnProperty.call(MANUAL_SEVERITY_POINTS, input.severity) ? input.severity : '关注';
  return {
    id: typeof input.id === 'string' && /^[a-z0-9_-]{6,40}$/i.test(input.id) ? input.id : 'r_' + randomUUID().slice(0, 8),
    dimension,
    severity,
    title,
    note: cleanText(input.note, 500),
    createdAt: typeof input.createdAt === 'string' ? input.createdAt : new Date().toISOString(),
  };
}

export function newCompany(name, scenario, notes, creditCode) {
  const now = new Date().toISOString();
  return {
    id: 'c_' + randomUUID().replace(/-/g, '').slice(0, 12),
    name,
    scenario: SCENARIOS.includes(scenario) ? scenario : SCENARIOS[0],
    creditCode: cleanText(creditCode, 32),
    notes: cleanText(notes, 2000),
    facts: {},
    sources: {},
    riskScan: null,
    relatedRisk: null,
    news: null,
    manualRisks: [],
    lastFetch: null,
    createdAt: now,
    updatedAt: now,
  };
}

export function addCompanies(state, payload) {
  const scenario = SCENARIOS.includes(payload?.scenario) ? payload.scenario : SCENARIOS[0];
  const notes = cleanText(payload?.notes, 2000);
  let rawNames = [];
  if (Array.isArray(payload?.names)) rawNames = payload.names;
  else if (typeof payload?.name === 'string') rawNames = [payload.name];
  if (rawNames.length === 0) throw new StateError('INVALID_NAME', '请至少输入一个公司名称');
  if (rawNames.length > 100) throw new StateError('INVALID_NAME', '单次最多录入 100 家公司');

  const existing = new Set(state.companies.map((c) => cleanName(c.name)));
  const seen = new Set();
  const added = [];
  const skipped = [];
  for (const raw of rawNames) {
    const name = cleanName(raw);
    if (!name) continue;
    if (existing.has(name) || seen.has(name)) { skipped.push({ name, reason: '已存在' }); continue; }
    if (state.companies.length + added.length >= MAX_COMPANIES) { skipped.push({ name, reason: '已达上限 ' + MAX_COMPANIES + ' 家' }); continue; }
    seen.add(name);
    added.push(newCompany(name, scenario, notes, payload?.creditCode));
  }
  if (added.length === 0 && skipped.length === 0) throw new StateError('INVALID_NAME', '请至少输入一个有效的公司名称');
  state.companies.push(...added);
  return { added, skipped };
}

export function updateCompany(company, patch) {
  const now = new Date().toISOString();
  if (typeof patch?.name === 'string') {
    const name = cleanName(patch.name);
    if (name) company.name = name;
  }
  if (typeof patch?.scenario === 'string' && SCENARIOS.includes(patch.scenario)) company.scenario = patch.scenario;
  if (typeof patch?.creditCode === 'string') company.creditCode = cleanText(patch.creditCode, 32);
  if (typeof patch?.notes === 'string') company.notes = cleanText(patch.notes, 2000);
  if (patch && typeof patch.facts === 'object' && patch.facts !== null) {
    const next = sanitizeFacts(patch.facts);
    // 编辑表单采用“提交即覆盖”：未出现在提交里的字段视为清空
    company.facts = { ...company.facts, ...next };
    for (const key of [...NUMERIC_FACT_KEYS, ...Object.keys(STRING_FACT_KEYS)]) {
      if (!(key in next)) delete company.facts[key];
    }
  }
  if (patch && patch.manualRisk && typeof patch.manualRisk === 'object') {
    const risk = sanitizeManualRisk(patch.manualRisk);
    if (!company.manualRisks.some((r) => r.title === risk.title)) company.manualRisks.push(risk);
  }
  if (Array.isArray(patch?.manualRisks)) {
    company.manualRisks = patch.manualRisks.map((r) => sanitizeManualRisk(r));
  }
  if (patch && typeof patch.removeManualRiskId === 'string') {
    company.manualRisks = company.manualRisks.filter((r) => r.id !== patch.removeManualRiskId);
  }
  company.updatedAt = now;
  return company;
}
