// 发现质量规则：分类规范化、同根因去重、RCE 影响门槛。
import { explicitSourceEndpoint } from './source-read.mjs';

// Older ledgers could retain the failure note without a structured failure flag.
const LEGACY_REVALIDATION_FAILURES = new Set([
  '复核 Agent 未返回结果，保留原结论。',
  '复核结果无法解析，保留原结论。',
  '组合发现复核未返回结果，保留组合确认结论。',
  '组合发现复核结果无法解析，保留组合确认结论。',
]);

export function hasCompletedRevalidation(finding) {
  const at = finding?.revalidatedAt;
  return typeof at === 'string' && Boolean(at.trim()) && !finding.revalidationFailed &&
    !LEGACY_REVALIDATION_FAILURES.has(typeof finding.rebuttalNotes === 'string' ? finding.rebuttalNotes.trim() : null);
}

const RANK = { CRITICAL: 5, HIGH: 4, MEDIUM: 3, LOW: 2, INFO: 1 };
export const CANONICAL_CATEGORIES = [
  'sqli', 'cmdi', 'rce', 'path-traversal', 'ssrf', 'xss', 'ssti', 'deser', 'open-redirect',
  'auth', 'auth-bypass', 'hardcoded', 'crypto', 'tls', 'cookie', 'csrf', 'config',
  'log-injection', 'dos', 'upload', 'info-leak', 'logic-flaw', 'trust-boundary', 'state-flaw', 'xxe',
  'race', 'secret-gravity', 'debug-endpoint', 'suppressed-alert', 'backdoor', 'multi-hop',
  'confused-deputy', 'env-injection', 'injection', 'other',
];
const CATEGORY_SET = new Set(CANONICAL_CATEGORIES);
const CATEGORY_ALIASES = {
  'sql-injection': 'sqli', sql: 'sqli', 'sqli-injection': 'sqli',
  'command-injection': 'cmdi', cmdi: 'cmdi', 'os-command-injection': 'cmdi',
  'code-injection': 'rce', 'code-execution': 'rce', 'remote-code-execution': 'rce', rce: 'rce',
  traversal: 'path-traversal', 'directory-traversal': 'path-traversal', 'path-traversal': 'path-traversal',
  'server-side-request-forgery': 'ssrf', ssrf: 'ssrf',
  'cross-site-scripting': 'xss', xss: 'xss',
  'template-injection': 'ssti', ssti: 'ssti',
  deserialization: 'deser', 'unsafe-deserialization': 'deser', deser: 'deser',
  xxe: 'xxe', 'xml-entity-expansion': 'xxe', 'xml-external-entity': 'xxe',
  redirect: 'open-redirect', 'open-redirect': 'open-redirect',
  auth: 'auth', authn: 'auth', authz: 'auth', authentication: 'auth', authorization: 'auth',
  'missing-authentication': 'auth', 'missing-auth': 'auth', 'unauthorized-access': 'auth',
  unauthorized_access: 'auth', 'access-control': 'auth', 'acl-check': 'auth', 'broken-access-control': 'auth',
  'auth-bypass': 'auth-bypass', 'authentication-bypass': 'auth-bypass', 'authorization-bypass': 'auth-bypass',
  hardcoded: 'hardcoded', secret: 'hardcoded', 'hardcoded-credential': 'hardcoded', 'hardcoded-secret': 'hardcoded',
  credential: 'hardcoded', credentials: 'hardcoded',
  crypto: 'crypto', 'weak-crypto': 'crypto', 'weak-cryptography': 'crypto', 'insecure-random': 'crypto',
  tls: 'tls', 'tls-verify-disabled': 'tls', cookie: 'cookie', 'insecure-cookie': 'cookie', csrf: 'csrf', config: 'config',
  'security-misconfiguration': 'config', 'missing-x-frame-options': 'config',
  'log-injection': 'log-injection', 'log-forging': 'log-injection',
  dos: 'dos', 'denial-of-service': 'dos', 'denial_of_service': 'dos', resource_exhaustion: 'dos', 'resource-exhaustion': 'dos',
  upload: 'upload', 'file-upload': 'upload', 'unrestricted-upload': 'upload',
  'info-leak': 'info-leak', 'information-disclosure': 'info-leak', 'data-leakage': 'info-leak', 'information-leak': 'info-leak',
  logic: 'logic-flaw', 'logic-flaw': 'logic-flaw', 'business-logic': 'logic-flaw', 'business-logic-flaw': 'logic-flaw',
  'trust-boundary': 'trust-boundary', 'trustboundary': 'trust-boundary',
  'state-flaw': 'state-flaw', 'state-machine': 'state-flaw',
  race: 'race', 'race-condition': 'race', 'race-conditions': 'race',
  'secret-gravity': 'secret-gravity', 'debug-endpoint': 'debug-endpoint', 'debug-endpoints': 'debug-endpoint',
  'suppressed-alert': 'suppressed-alert', 'suppressed-alerts': 'suppressed-alert',
  backdoor: 'backdoor', 'multi-hop': 'multi-hop', 'confused-deputy': 'confused-deputy',
  'env-injection': 'env-injection', 'environment-injection': 'env-injection', 'environment-variable-injection': 'env-injection',
  injection: 'injection', other: 'other', 'other-dos': 'dos',
  ssti: 'ssti', 'unsafe-reflection': 'injection', inclusion: 'path-traversal', 'path-inclusion': 'path-traversal',
};
const CATEGORY_PATTERNS = [
  [/\bssrf\b|server[- ]side request forgery/i, 'ssrf'],
  [/\bsqli\b|sql injection/i, 'sqli'],
  [/\bcmdi\b|command injection/i, 'cmdi'],
  [/\brce\b|remote code execution|code execution/i, 'rce'],
  [/path[- ]traversal|traversal/i, 'path-traversal'],
  [/\bxss\b|cross[- ]site scripting/i, 'xss'],
  [/\bssti\b|template injection/i, 'ssti'],
  [/deserializ/i, 'deser'],
  [/open[- ]redirect/i, 'open-redirect'],
  [/log[- ]injection|日志注入/i, 'log-injection'],
  [/hardcoded|硬编码|credential|secret|密钥/i, 'hardcoded'],
  [/env[- ]injection|环境变量/i, 'env-injection'],
  [/告警被静默|suppressed.?alert|静默抑制|告警.*抑制/i, 'suppressed-alert'],
  [/trust[- ]?boundary|信任边界/i, 'trust-boundary'],
  [/auth[- ]?bypass|鉴权绕过|认证绕过/i, 'auth-bypass'],
  [/unauthori[sz]ed|missing[- ]?auth|authentication|authorization|鉴权|授权|权限/i, 'auth'],
  [/logic|逻辑/i, 'logic-flaw'],
  [/denial[- ]of[- ]service|resource[- ]exhaustion|oom|拒绝服务|内存耗尽/i, 'dos'],
  [/info[- ]?leak|information disclosure|data leakage|信息泄露/i, 'info-leak'],
  [/injection|注入/i, 'injection'],
];
export function normalizeCategory(c) {
  const raw = String(c ?? '').toLowerCase().trim();
  if (!raw) return 'other';
  if (CATEGORY_SET.has(raw)) return raw;
  if (CATEGORY_ALIASES[raw]) return CATEGORY_ALIASES[raw];
  const compact = raw.replace(/[\s_]+/g, '-').replace(/[^a-z0-9\u4e00-\u9fff-]/g, '');
  if (CATEGORY_SET.has(compact)) return compact;
  if (CATEGORY_ALIASES[compact]) return CATEGORY_ALIASES[compact];
  // 复合描述（如 "ssrf / 未鉴权敏感操作触发"）：取第一个片段再匹配。
  const head = raw.split(/\s*[/·,;]\s*/)[0];
  if (head && head !== raw) {
    const h = head.replace(/[\s_]+/g, '-').replace(/[^a-z0-9\u4e00-\u9fff-]/g, '');
    if (CATEGORY_SET.has(h)) return h;
    if (CATEGORY_ALIASES[h]) return CATEGORY_ALIASES[h];
  }
  for (const [re, cat] of CATEGORY_PATTERNS) if (re.test(raw)) return cat;
  return 'other';
}

export function normalizeImpactProof(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const levelRaw = String(raw.level ?? raw.impact_level ?? raw.impactLevel ?? '').trim().toLowerCase();
  const level = levelRaw === 'rce' ? 'rce' : levelRaw || null;
  const evidence = Array.isArray(raw.evidence) ? raw.evidence.map((x) => String(x ?? '').trim()).filter(Boolean) : [];
  const rceProven = raw.rce_proven === true || raw.rceProven === true;
  return {
    level,
    proven: raw.proven === true || raw.impact_proven === true || raw.impactProven === true || rceProven,
    rceProven,
    executionPrimitive: String(raw.execution_primitive ?? raw.executionPrimitive ?? '').trim(),
    evidence,
    missingLink: String(raw.missing_link ?? raw.missingLink ?? '').trim(),
    reasoning: String(raw.reasoning ?? '').trim(),
  };
}

const AUTO_LABELS = new Set(['true-positive', 'false-positive', 'uncertain']);

/** 自动标注归一化：AI 标签必须带证据；无行号证据的 TP/FP 降级为不确定，避免把模型结论当事实。 */
export function normalizeAutoLabel(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const rawLabel = String(raw.label ?? '').trim();
  const label = AUTO_LABELS.has(rawLabel) ? rawLabel : 'uncertain';
  const evidence = Array.isArray(raw.evidence)
    ? raw.evidence.filter((x) => typeof x === 'string').map((x) => x.trim()).filter(Boolean)
    : (typeof raw.evidence === 'string' && raw.evidence.trim() ? [raw.evidence.trim()] : []);
  const reasoning = String(raw.reasoning ?? '').trim();
  const confidenceRaw = String(raw.confidence ?? '').trim().toLowerCase();
  const confidence = ['high', 'medium', 'low'].includes(confidenceRaw) ? confidenceRaw : 'medium';
  const reviewer = String(raw.reviewer ?? 'ai-auto-label').trim() || 'ai-auto-label';
  const hasLineEvidence = evidence.some((x) => /:\d+/.test(x));
  const finalLabel = label !== 'uncertain' && !hasLineEvidence ? 'uncertain' : label;
  const finalReasoning = label !== 'uncertain' && !hasLineEvidence
    ? (reasoning ? reasoning + '；' : '') + '缺少带行号的证据，自动标注降级为不确定'
    : reasoning;
  return {
    label: finalLabel,
    confidence: finalLabel === 'uncertain' && confidence === 'high' ? 'low' : confidence,
    evidence,
    reasoning: finalReasoning,
    reviewer,
    source: 'ai',
    ...(raw.model && typeof raw.model === 'object' ? { model: raw.model } : {}),
    ...(raw.at ? { at: String(raw.at) } : {}),
  };
}

export function isRceFinding(f) {
  if (!f) return false;
  if (f.rceClaimed || f.rceUnverified) return true;
  const cat = String(f.category ?? '').toLowerCase();
  if (cat === 'rce' || normalizeCategory(f.rawCategory) === 'rce') return true;
  const text = String(f.title ?? '') + ' ' + String(f.category ?? '');
  return /(^|[^a-z])rce([^a-z]|$)|远程代码执行|代码执行|命令执行/i.test(text);
}

export function severityOf(rank) {
  if (rank >= 5) return 'CRITICAL';
  if (rank >= 4) return 'HIGH';
  if (rank >= 3) return 'MEDIUM';
  if (rank >= 2) return 'LOW';
  return 'INFO';
}

/** 影响面门槛：RCE 必须有执行原语证据；其他 HIGH/CRITICAL 的影响复核未证明时也保守降级并标注缺失环节。 */
export function applyImpactGate(f, review) {
  if (!f) return f;
  const rce = isRceFinding(f);
  if (review !== undefined) {
    f.impactReview = review;
    f.impactReviewedAt = new Date().toISOString();
    const evidence = Array.isArray(review?.evidence)
      ? review.evidence.map((x) => String(x ?? '').trim()).filter(Boolean)
      : [];
    const proven = !!(review && (review.proven === true || (rce && review.rceProven === true)) && evidence.length > 0);
    if (proven) {
      f.impactProof = {
        level: rce ? 'rce' : (review.level || f.impactProof?.level || 'other'),
        proven: true,
        rceProven: rce,
        executionPrimitive: String(review.executionPrimitive ?? f.impactProof?.executionPrimitive ?? ''),
        evidence,
        missingLink: '',
        reasoning: String(review.reasoning ?? ''),
      };
      if (rce) {
        f.category = 'rce';
        f.slug = 'rce';
        delete f.rceUnverified;
        f.title = String(f.title ?? '').replace(/\s*（RCE 待验证）\s*$/, '');
      }
      delete f.impactUnverified;
      delete f.impactGate;
      if (review?.severity && RANK[review.severity]) {
        if (rce && review.severity === 'CRITICAL') { f.severity = 'CRITICAL'; f.severityRank = 5; }
        else if ((f.severityRank ?? 0) > RANK[review.severity]) {
          f.severityRank = RANK[review.severity];
          f.severity = severityOf(f.severityRank);
        }
      }
    } else if (review) {
      const level = review.level === 'rce' && !rce ? 'other' : (review.level || (rce ? 'env-injection' : 'other'));
      f.impactProof = {
        level,
        proven: false,
        rceProven: false,
        executionPrimitive: String(review.executionPrimitive ?? f.impactProof?.executionPrimitive ?? ''),
        evidence,
        missingLink: String(review.missingLink ?? f.impactProof?.missingLink ?? ''),
        reasoning: String(review.reasoning ?? ''),
      };
      f.impactUnverified = true;
      const beforeRank = f.severityRank ?? RANK[String(f.severity ?? '').toUpperCase()] ?? 3;
      const beforeSev = String(f.severity ?? severityOf(beforeRank)).toUpperCase();
      const cap = Math.min(RANK[review.severity] ?? 4, 4);
      const cappedRank = Math.min(beforeRank, cap);
      f.severityRank = cappedRank;
      f.severity = severityOf(cappedRank);
      f.impactGate = {
        downgraded: beforeRank > cappedRank,
        from: beforeSev,
        to: f.severity,
        reason: (f.impactProof.missingLink) || (f.impactProof.reasoning) || '影响面复核未证明最终影响，结论保守调整',
      };
      if (rce) {
        f.rceUnverified = true;
        if (level !== 'rce' && CATEGORY_SET.has(level)) { f.category = level; f.slug = level; }
        const title = String(f.title ?? '');
        if (!title.includes('RCE 待验证')) f.title = (title ? title + ' ' : '') + '（RCE 待验证）';
      }
    }
  }
  if (!rce) {
    const proof = f.impactProof;
    if (proof && proof.proven === true && Array.isArray(proof.evidence) && proof.evidence.length > 0) {
      delete f.impactUnverified;
      delete f.impactGate;
    }
    return f;
  }
  f.rceClaimed = true;
  const proof = f.impactProof;
  const proven = !!(proof && (proof.rceProven === true || proof.proven === true) && Array.isArray(proof.evidence) && proof.evidence.length > 0);
  if (proven) {
    if (review && review.severity === 'CRITICAL') { f.severity = 'CRITICAL'; f.severityRank = 5; }
    if (proof.level === 'rce' || !proof.level) { f.category = 'rce'; f.slug = 'rce'; }
    delete f.rceUnverified;
    delete f.impactUnverified;
    delete f.impactGate;
    f.title = String(f.title ?? '').replace(/\s*（RCE 待验证）\s*$/, '');
    return f;
  }
  if (review && review.severity) {
    const cap = Math.min(RANK[review.severity] ?? 4, 4);
    if ((f.severityRank ?? 0) > cap) { f.severityRank = cap; f.severity = severityOf(cap); }
  }
  const beforeRank = f.severityRank ?? RANK[String(f.severity ?? '').toUpperCase()] ?? 3;
  const cappedRank = Math.min(beforeRank, 4);
  const beforeSev = String(f.severity ?? severityOf(beforeRank)).toUpperCase();
  f.severityRank = cappedRank;
  f.severity = severityOf(cappedRank);
  f.rceUnverified = true;
  f.impactUnverified = true;
  f.impactGate = {
    downgraded: beforeRank > cappedRank,
    from: beforeSev,
    to: f.severity,
    reason: (proof && proof.missingLink) || (proof && proof.reasoning) || '缺少执行原语与加载路径证据，RCE 结论调整为待验证',
  };
  if (proof && proof.level && proof.level !== 'rce' && CATEGORY_SET.has(proof.level)) {
    f.category = proof.level;
    f.slug = proof.level;
  }
  const title = String(f.title ?? '');
  if (!title.includes('RCE 待验证')) f.title = (title ? title + ' ' : '') + '（RCE 待验证）';
  return f;
}

function rootKeyOf(f) {
  // Same location does not imply the same weakness. Keep distinct categories
  // and explicitly reported CWEs separate rather than borrowing a verdict.
  const file = String(f.file ?? '').trim();
  const line = Number(f.line) || 0;
  const category = normalizeCategory(f.category || f.slug);
  const cwe = typeof f.cwe === 'string' && /^CWE-[1-9][0-9]*$/i.test(f.cwe.trim()) ? f.cwe.trim().toUpperCase() : null;
  const operation = explicitSourceEndpoint(f.evidence?.criticalOperation);
  return JSON.stringify([file, line, category, cwe, operation]);
}
function findingScore(f) {
  const rank = f.severityRank ?? RANK[String(f.severity ?? '').toUpperCase()] ?? 0;
  const chain = Array.isArray(f.evidence?.callChain) ? f.evidence.callChain.length : 0;
  return rank * 1000 + (f.conclusion === 'true-positive' ? 200 : 0) + chain * 5 + (f.compositionIds?.length ? 10 : 0);
}
const CROSS_FILE_DEDUPE_CATEGORIES = new Set(['sqli', 'cmdi', 'rce', 'path-traversal', 'ssrf', 'xss', 'ssti', 'deser', 'open-redirect', 'auth', 'auth-bypass', 'upload', 'logic-flaw', 'trust-boundary', 'state-flaw', 'race', 'confused-deputy', 'env-injection', 'injection']);
function resolveCitedFile(raw, knownFiles) {
  const direct = raw.replace(/^\.\//, '');
  if (!knownFiles?.size || knownFiles.has(direct)) return direct;
  const prose = /^[\p{L}\p{N}_@-]+/u.exec(direct)?.[0] ?? '';
  for (let i = 1; i < prose.length; i++) {
    const suffix = direct.slice(i);
    if (knownFiles.has(suffix)) return suffix;
  }
  return direct;
}
function extractFindingLocations(f, knownFiles) {
  const map = new Map();
  const add = (file, start, end) => {
    const fileNorm = String(file ?? '').replace(/^\.\//, '').trim();
    const s = Number(start) || 0;
    if (!fileNorm || !/^[\p{L}\p{N}_./-]+\.[A-Za-z0-9]+$/u.test(fileNorm) ||
      !fileNorm.split('/').every((part) => part && part !== '.' && part !== '..') || s <= 0) return;
    const e = Math.max(s, Number(end) || s);
    if (!map.has(fileNorm)) map.set(fileNorm, new Set());
    const lines = map.get(fileNorm);
    for (let i = s; i <= Math.min(e, s + 200); i++) lines.add(i);
  };
  if (f.file && f.line) add(f.file, f.line, f.line);
  const walk = (obj, depth = 0) => {
    if (obj == null || depth > 6) return;
    if (typeof obj === 'string') {
      const re = /([\p{L}\p{N}_./-]+\.(?:clj|cljc|cljs|rb|java|py|go|js|jsx|ts|tsx|php)):([0-9]+)(?:\s*[-–]\s*([0-9]+))?/gu;
      for (const m of obj.matchAll(re)) add(resolveCitedFile(m[1], knownFiles), m[2], m[3] || m[2]);
      return;
    }
    if (Array.isArray(obj)) { for (const x of obj) walk(x, depth + 1); return; }
    if (typeof obj === 'object') {
      if (typeof obj.file === 'string') {
        const start = obj.line ?? obj.lineStart ?? obj.line_start;
        const end = obj.lineEnd ?? obj.line_end ?? start;
        add(obj.file, start, end);
      }
      for (const v of Object.values(obj)) walk(v, depth + 1);
    }
  };
  walk(f.evidence);
  walk(f.dataFlow);
  return map;
}
function mutuallyCitedLocations(a, b, aSites, bSites) {
  const ca = normalizeCategory(a.category);
  if (a.file === b.file || ca !== normalizeCategory(b.category) || !CROSS_FILE_DEDUPE_CATEGORIES.has(ca)) return false;
  return Boolean(aSites.get(b.file)?.has(b.line) && bSites.get(a.file)?.has(a.line));
}
function uniqueBy(list, keyFn) {
  const seen = new Set();
  const out = [];
  for (const x of list ?? []) {
    const k = keyFn(x);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(x);
  }
  return out;
}
function mergeFinding(primary, other, opts = {}) {
  const { resetRevalidationForComposition = true } = opts;
  primary.channels = [...new Set([...(primary.channels || [primary.channel || 'rule']), ...(other.channels || [other.channel || 'rule'])])];
  primary.compositionIds = [...new Set([...(primary.compositionIds || []), ...(other.compositionIds || [])])];
  const hadComposition = (other.channel === 'composition') || (Array.isArray(other.compositionIds) && other.compositionIds.length > 0);
  if (hadComposition && resetRevalidationForComposition) {
    primary.revalidatedAt = null;
    delete primary.revalidationFailed;
  }
  if ((other.severityRank ?? 0) > (primary.severityRank ?? 0)) {
    primary.severity = other.severity;
    primary.severityRank = other.severityRank;
  }
  if (primary.conclusion !== 'true-positive' && other.conclusion === 'true-positive') primary.conclusion = 'true-positive';
  for (const key of ['description', 'impact', 'dataFlow', 'enclosingFn', 'sinkSymbol', 'reachTier', 'confidence']) {
    if (!primary[key] && other[key]) primary[key] = other[key];
  }
  if (other.rceClaimed || other.rceUnverified) primary.rceClaimed = true;
  if (!primary.impactProof && other.impactProof) primary.impactProof = other.impactProof;
  if (!primary.impactReview && other.impactReview) primary.impactReview = other.impactReview;
  if (!primary.autoLabel && other.autoLabel) primary.autoLabel = other.autoLabel;
  const evA = primary.evidence || {};
  const evB = other.evidence || {};
  const operationA = explicitSourceEndpoint(evA.criticalOperation);
  const operationB = explicitSourceEndpoint(evB.criticalOperation);
  // Do not pair merged entry points with an operation only one record asserted.
  const sharedOperation = operationA && operationB && operationA.file === operationB.file && operationA.line === operationB.line;
  primary.evidence = {
    ...(sharedOperation ? { criticalOperation: operationA } : {}),
    entries: uniqueBy([...(evA.entries || []), ...(evB.entries || [])], (x) => typeof x === 'string' ? x : JSON.stringify(x)),
    callChain: uniqueBy([...(evA.callChain || []), ...(evB.callChain || [])], (x) => [x?.from, x?.to, x?.quality].join('|')),
    sources: uniqueBy([...(evA.sources || []), ...(evB.sources || [])], (x) => typeof x === 'string' ? x : JSON.stringify(x)),
  };
  primary.preconditions = [...new Set([...(primary.preconditions || []), ...(other.preconditions || [])].map((x) => String(x ?? '').trim()).filter(Boolean))];
  primary.rawCategories = [...new Set([...(primary.rawCategories || (primary.rawCategory ? [primary.rawCategory] : [])), ...(other.rawCategories || (other.rawCategory ? [other.rawCategory] : [])), other.category].filter(Boolean))];
  const seenFrom = new Set((primary.mergedFrom || []).map((x) => x.id));
  const mergedFrom = [...(primary.mergedFrom || [])];
  for (const x of [...(other.mergedFrom || []), { id: other.id, title: other.title, channel: other.channel || 'rule', category: other.category || '' }]) {
    if (!x || seenFrom.has(x.id) || x.id === primary.id) continue;
    seenFrom.add(x.id);
    mergedFrom.push(x);
  }
  primary.mergedFrom = mergedFrom;
  primary.updatedAt = new Date().toISOString();
  applyImpactGate(primary);
  return primary;
}

/** 按位置、弱点和显式关键操作合并重复发现，并更新组合链/线索引用。 */
export function dedupeFindings(s, opts = {}) {
  const findings = Array.isArray(s.findings) ? s.findings : [];
  const groups = new Map();
  const order = [];
  for (const f of findings) {
    if (!f || !f.file || !f.line) { order.push({ ungrouped: f }); continue; }
    // Unconfirmed composition claims must not inherit an independent TP verdict.
    const isolatedComposition = f.conclusion !== 'true-positive' && (f.channel === 'composition' || f.compositionIds?.length > 0);
    const key = rootKeyOf(f) + (isolatedComposition ? '|composition|' + f.id : '');
    if (!groups.has(key)) { groups.set(key, []); order.push({ key }); }
    groups.get(key).push(f);
  }
  const result = [];
  const idMap = new Map();
  for (const item of order) {
    if ('ungrouped' in item) { result.push(item.ungrouped); continue; }
    const list = groups.get(item.key);
    if (list.length === 1) { result.push(list[0]); continue; }
    const primary = list.slice().sort((a, b) => findingScore(b) - findingScore(a))[0];
    for (const f of list) {
      if (f === primary) continue;
      mergeFinding(primary, f, opts);
      if (f.id && primary.id) idMap.set(f.id, primary.id);
    }
    result.push(primary);
  }
  // 互相引用只建立关系，不合并原始记录或继承对方判定。
  const located = result.filter((f) => f?.id && f.file && f.line);
  const knownFiles = new Set(result.map((f) => String(f?.file ?? '').replace(/^\.\//, '').trim()).filter(Boolean));
  const locs = located.map((f) => extractFindingLocations(f, knownFiles));
  for (const f of located) delete f.relatedFindingIds;
  for (let i = 0; i < located.length; i++) {
    const a = located[i];
    for (let j = i + 1; j < located.length; j++) {
      const b = located[j];
      if (a.id === b.id || !mutuallyCitedLocations(a, b, locs[i], locs[j])) continue;
      (a.relatedFindingIds ??= []).push(b.id);
      (b.relatedFindingIds ??= []).push(a.id);
    }
  }
  if (idMap.size) {
    const remap = (id) => idMap.get(id) || id;
    for (const c of s.chains || []) {
      if (c && c.findingId) c.findingId = remap(c.findingId);
      if (c && Array.isArray(c.chain)) c.chain = [...new Set(c.chain.map(remap))];
      if (c && Array.isArray(c.links)) {
        c.links = c.links.flatMap((link) => {
          if (typeof link?.from !== 'string' || typeof link?.to !== 'string') return [link];
          const from = remap(link.from), to = remap(link.to);
          return from === to ? [] : [{ ...link, from, to }];
        });
      }
    }
    for (const l of s.exploreLeads || []) if (l && l.findingId) l.findingId = remap(l.findingId);
  }
  s.findings = result;
  s.stats ??= {};
  if (idMap.size) s.stats.deduped = (s.stats.deduped ?? 0) + idMap.size;
  return { removed: idMap.size, map: Object.fromEntries(idMap) };
}

/** 对整份账本应用分类归一化、影响门槛与去重；用于执行期和离线整理。 */
export function reconcileState(s, opts = {}) {
  const before = (s.findings || []).length;
  for (const f of s.findings || []) {
    if (!f) continue;
    if (!f.rawCategory) f.rawCategory = f.category || f.slug || '';
    const canonical = normalizeCategory(f.category || f.slug);
    f.category = canonical;
    f.slug = canonical;
    if (f.autoLabel) {
      const normalized = normalizeAutoLabel(f.autoLabel);
      if (normalized) f.autoLabel = { ...normalized, ...(f.autoLabel.at ? { at: f.autoLabel.at } : {}) };
    }
    applyImpactGate(f);
  }
  const { removed } = dedupeFindings(s, opts);
  for (const f of s.findings || []) applyImpactGate(f);
  s.stats ??= {};
  s.stats.reconciled = { before, after: (s.findings || []).length, removed, at: new Date().toISOString() };
  return { before, after: (s.findings || []).length, removed };
}
