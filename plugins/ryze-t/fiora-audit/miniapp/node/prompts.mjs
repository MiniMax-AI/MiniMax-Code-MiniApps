// 提示词与输出解析。判定协议沿用 fiora：三者齐备 + 六问反驳 + 证据挂载。
import { createHash } from 'node:crypto';
import { explicitSourceEndpoint } from './source-read.mjs';
import { CANONICAL_CATEGORIES, normalizeCategory, normalizeImpactProof, normalizeAutoLabel, applyImpactGate } from './quality.mjs';

const SEV_RANK = { CRITICAL: 5, HIGH: 4, MEDIUM: 3, LOW: 2, INFO: 1, HIGH_BUG: 1, BUG: 1 };
export const ZH_TEXT_RULE = '所有可读文本必须使用简体中文（标题、描述、影响、前置条件、数据流说明、理由、备注、覆盖率理由等）；代码标识符、文件路径、API/路由、HTTP 方法、CWE/CVE、slug 和固定枚举值保持原文。不要用英文写标题或解释。';
export const CATEGORY_RULE = 'category 必须使用固定词表之一：' + CANONICAL_CATEGORIES.join(' | ') + '。不要自造长句分类。';
export const EVIDENCE_FIELDS_RULE = 'cwe 与 evidence.critical_operation 均为可选。若能明确归类，用单个 CWE 编号；若现有证据明确了关键操作的位置，记录仓库相对 file 与整数 line。不能确定就省略对应字段，不猜测，不用发现主位置代填。';
export const FINDING_SCHEMA_JSON = '{"slug":"...","category":"...","cwe":null,"title":"...","severity":"CRITICAL|HIGH|MEDIUM","file":"...","line":1,"sink_symbol":"...","enclosing_fn":"...","description":"...","impact":"...","preconditions":["..."],"reach_tier":"unconditional|network|deploy-mode|supply-chain|workflow","data_flow":"entry -> ... -> sink","evidence":{"entries":[],"critical_operation":null,"call_chain":[{"from":"...","to":"...","quality":"traced"}],"sources":[]},"impact_proof":{"level":"rce|env-injection|other","proven":false,"rce_proven":false,"execution_primitive":"","evidence":["file:line"],"missing_link":""},"verdict":{"conclusion":"true-positive","confidence":"high|medium|low","reasoning":"...","rebuttals":{"parameterized":false,"reachable":true,"business_method":false,"allowed":false,"user_input_controlled":true,"protected_by_guard":false,"notes":"..."}}}';
export const IMPACT_RULE = '凡声明 HIGH / CRITICAL 或 RCE / 代码执行 / 命令执行，必须填写 impact_proof：level（rce|code-execution|env-injection|auth-bypass|ssrf|sqli|file-write|dos|info-leak|other）、proven（布尔，是否证明最终影响）、rce_proven（布尔，仅 RCE 使用）、execution_primitive（具体执行/影响原语）、evidence（带 file:line 的证据数组）、missing_link（缺失前提，全部满足则留空）。只有证明攻击者能控制要执行的代码、命令或可加载文件/路径才可 rce_proven=true；仅能注入环境变量、配置、路径或参数但未证明消费方执行/加载时，proven=false、rce_proven=false，level=env-injection 或其他真实影响，severity 最高 HIGH，并在 title 中标注“RCE 待验证”。';
export const HIGH_RISK_RULE = [
  '高危优先（目标是找出可利用的高危问题，规则候选只是起点）：',
  '- 优先挖掘：RCE/代码执行、命令注入、反序列化、模板注入、SQL 注入、路径穿越/任意文件读写、文件上传、SSRF 访问内网或元数据、鉴权绕过/越权、状态机与竞态导致的高危绕过，以及导致接管的密钥/配置泄露。',
  '- 不要只验证候选本身：同一危险 sink/helper 的其他调用入口、未被规则覆盖的路由或分支，以及“A 的产出/能力流入 B 的输入”的组合链，只要证据充分就要报告。',
  '- 对每条 HIGH/CRITICAL，明确入口（entry）、可控 source、危险 sink、最后一跳影响和缺失前提；证据不足时降级为 uncertain，不要把中间能力硬升为 RCE。',
].join('\n');
export const DEEP_EVIDENCE_RULE = [
  '深层证据规则（适用于所有仓库与所有 HIGH / CRITICAL 结论）：',
  '- 不要停在“中间能力”。必须从可控输入追到最终安全影响，至少核对最后一跳的消费方、执行方或加载方，并引用 file:line。',
  '- 环境变量、配置、路径、参数可控只是中间能力：必须证明谁读取它、是否触发执行/加载/鉴权绕过/数据泄露；否则不能声称 RCE、接管或内网影响。',
  '- RCE / 命令执行：必须定位实际执行或加载原语（exec/eval/Popen/子进程、反序列化加载器、动态库/脚本/插件/模板/表达式执行等），并说明攻击者如何控制要执行的代码、命令或文件内容。',
  '- 反序列化：核查加载器语义与危险配置（是否允许任意类型/类、过滤器是否缺失），不能只看到 unserialize/loads 就判定 RCE。',
  '- 鉴权绕过 / 越权：核查入口是否可达、身份与资源归属校验是否缺失、受保护操作是否真的执行；注意全局中间件、网关和上游校验。',
  '- SSRF / 开放重定向：核查目标地址是否可控、协议/端口/重定向/DNS 限制，以及是否真的能访问内网或回显敏感响应。',
  '- SQLi / 命令注入 / 模板注入：核查参数化、转义、白名单与 sink 的实际执行语义。',
  '- 路径穿越 / 文件上传 / 文件写入：核查规范化、根目录限制、写权限与后续加载/读取边界。',
  '- 信息泄露 / DoS：核查敏感数据是否真的返回给攻击者，资源耗尽是否能被少量请求触发。',
  '- 组合链：每一跳都要有代码证据；不能把两个独立成立的点直接拼成更强影响，必须证明输出/能力确实流入下一跳输入或前置条件。',
].join('\n');

export function buildProfilePrompt(root) {
  return '你是一名安全研究员，请为下面的代码仓库提取一份"狩猎简报"。这份简报会注入后续的审计会话，作为注意力引导，不作为证据。\n\n' +
    '请先调查再思考：\n' +
    '1. 阅读清单文件、入口、README：这个项目是什么、用什么技术栈、有哪些入口、信任边界在哪里。\n' +
    '2. 思考这类技术栈的历史漏洞模式：哪类问题反复出现（反序列化、鉴权边界、注入、供应链、管理面暴露等）。只在确信存在时才引用 CVE 编号。\n' +
    '3. 针对这个仓库的具体结构推理：如果要在这里找漏洞，会先打开哪些文件或模块，为什么。\n\n' +
    '诚实规则：不要编造 CVE 编号；只写和这个仓库相关的优先级，不写通用威胁目录。\n\n' +
    '仓库路径：' + root + '\n\n' +
    '所有描述性文本只用简体中文（JSON 键、技术栈名称、路径、CVE 保持原文）。只输出严格的 JSON，不要代码块，不要解释：\n' +
    '{"summary":"一句话画像","stack":["..."],"entry_surfaces":["..."],"trust_boundaries":["..."],"cve_patterns":[{"pattern":"...","cve":"CVE-... 或 null","why":"..."}],"hunting_priorities":[{"focus":"...","reason":"...","severity_hint":"high|medium"}]}';
}

function profileTextOf(profile) {
  return profile?.summary
    ? '项目画像：' + profile.summary + '\n技术栈：' + (profile.stack ?? []).join('、') + '\n入口：' + (profile.entry_surfaces ?? []).join('、') +
      '\n信任边界：' + (profile.trust_boundaries ?? []).join('、') + '\n狩猎重点：' + (profile.hunting_priorities ?? []).map((h) => h.focus + '（' + h.reason + '）').join('；')
    : '（无项目画像）';
}

export function parseProfile(text) {
  const j = extractJson(text);
  if (typeof j?.summary !== 'string' || !j.summary.trim()) return { summary: '', stack: [], entry_surfaces: [], trust_boundaries: [], cve_patterns: [], hunting_priorities: [], parseError: true };
  return {
    summary: str(j.summary), stack: arr(j.stack), entry_surfaces: arr(j.entry_surfaces),
    trust_boundaries: arr(j.trust_boundaries),
    cve_patterns: Array.isArray(j.cve_patterns) ? j.cve_patterns.map((c) => ({ pattern: str(c?.pattern), cve: c?.cve ?? null, why: str(c?.why) })) : [],
    hunting_priorities: Array.isArray(j.hunting_priorities) ? j.hunting_priorities.map((h) => ({ focus: str(h?.focus), reason: str(h?.reason), severity_hint: str(h?.severity_hint) })) : [],
    parseError: false,
  };
}

// 单个文件内联进提示词的上限：超过的文件只给候选位置附近的片段，其余让 Agent 自己按路径读取。
// 提示词过大会被 Host 以 INVALID_ARGUMENTS 拒绝，表现为「Agent 未返回结果」。
const MAX_INLINE_FILE_CHARS = 20000;
const SNIPPET_RADIUS = 40;

export function buildJudgePrompt({ files, profile, root }) {
  const batch = files.map((f) => {
    const cands = (f.candidates ?? []).map((c) => '- [候选 ' + c.id + '] 类别=' + c.slug + ' 行=' + c.line + ' 备注=' + (c.note ?? '') + '\n  代码：' + (c.snippet ?? '').trim()).join('\n') || '（规则扫描未产生候选）';
    // 统一只内联候选位置附近的片段；完整文件让 Agent 按路径自己读取。
    // 把整个文件塞进提示词会在真实仓库里超出大小限制，也让 Agent 没有必要主动探索。
    const lines = String(f.code ?? '').split('\n');
    const keep = new Set();
    for (const c of f.candidates ?? []) {
      const n = Number(c.line) || 0;
      for (let i = Math.max(1, n - SNIPPET_RADIUS); i <= Math.min(lines.length, n + SNIPPET_RADIUS); i++) keep.add(i);
    }
    const picked = [...keep].sort((a, b) => a - b);
    const body = '完整路径：' + root + '/' + f.rel + '（共 ' + lines.length + ' 行）\n' +
      '候选位置附近的片段（需要看完整文件、调用方或被调用方时，请用读取 / 搜索工具）：\n' +
      (picked.length ? picked.map((i) => String(i).padStart(4) + ' | ' + lines[i - 1]).join('\n') : '（无候选，文件开头 40 行）\n' + lines.slice(0, 40).map((l, i) => String(i + 1).padStart(4) + ' | ' + l).join('\n'));
    return '### 文件 ' + f.rel + '（语言：' + f.lang + '）\n' + cands + '\n\n' + body;
  }).join('\n\n');
  const profileText = profileTextOf(profile);
  return [
    '你是一名世界级安全研究员，正在做证据挂载式代码审计。仓库根目录：' + root,
    '',
    '## 审计协议（必须遵守）',
    '对下面每一个候选：',
    '1. 核查三要素：sink（危险调用）× source（用户可控输入）× entry（信任边界入口）。三者缺一，不是漏洞。',
    '2. 核查规则扫描给出的 source/sink 坐标：用读文件、搜索的方式确认每一跳；坐标不对就修正；真实流向更远就延伸。每一跳都要引用 file:line。',
    '3. 下结论前回答六个反驳问题（尽力推翻它）：',
    '   - 是否参数化（参数化查询 / 安全 API）？',
    '   - 是否可达（真实入口？死代码？）',
    '   - 是否是业务方法而非危险 API？',
    '   - 是否有白名单 / 枚举 / 正则约束？',
    '   - 输入是否真的用户可控（常量 / 配置不算）？',
    '   - 是否有守卫（转义函数 / 安全检查）？',
    '   六问全部不成立，才是 true-positive。',
    '4. 额外检查：这些文件里有没有规则没覆盖到的安全问题（鉴权绕过、越权、状态机缺陷、逻辑漏洞等），但不要游离太远。',
    '5. 凡声称 RCE / 代码执行，且 sink 是加载 / 反序列化类，必须核查加载语义并引用（函数名 + 关键参数），例如 torch.load 的 weights_only、Java 的 ObjectInputFilter、Node 的 js-yaml 版本。',
    '6. 先读再判。只看文件名就下结论的批次视为拒答。片段只是定位用的，下结论前必须用读取工具核对完整上下文。',
    '7. 鉴权专项：如果批次里有 HTTP 处理函数或路由注册，逐个检查：是否校验身份、是否校验资源归属（越权）、是否区分管理员与普通用户。发现缺失就作为 category=auth 的发现记录。',
    '8. 共享 sink 反查：确认一个危险 sink（反序列化、eval、模板、命令执行、文件读写、上传等）后，检查同一 helper 或同类调用在其他文件/入口的复用，并在 evidence.entries 中列出；首批未命中候选的高危入口不要因为“没有候选”就跳过。',
    '9. ' + HIGH_RISK_RULE,
    '10. ' + DEEP_EVIDENCE_RULE,
    '',
    '规则：只做静态分析，不运行、不复现、不利用任何东西。拒绝分析的内容写进 refusals，不要静默跳过。',
    '',
    '## 严重度',
    'CRITICAL：RCE、鉴权绕过导致完全接管、敏感数据上的 SQL 注入、打到内网的 SSRF',
    'HIGH：XSS、SSRF、越权、硬编码密钥、不安全的反序列化、敏感操作缺少鉴权',
    'MEDIUM：开放重定向、弱加密、缺少限流、IDOR、竞态、鉴权逻辑缺陷',
    '只报告 MEDIUM 及以上的问题。影响有限、仅属加固建议、需要极端前提才能利用的问题，不要报告。',
    '',
    '## 项目上下文',
    profileText,
    '',
    '## 待审计批次（候选 + 片段）',
    batch,
    '',
    '## 输出语言与文风',
    '- ' + ZH_TEXT_RULE,
    '- 短句分点：description / impact / reasoning 用 \\n 分点，每点一行，每句不超过 25 字；先结论后细节。',
    '- ' + CATEGORY_RULE,
    '- ' + IMPACT_RULE,
    '- ' + EVIDENCE_FIELDS_RULE,
    '- title 不超过 30 字，一句话说清"哪里、什么、后果"。',
    '',
    '## 输出：只输出严格 JSON（不要代码块，不要解释），形状如下',
    '{"findings":[',
    '  {"slug":"sqli","category":"sqli","cwe":null,"title":"一句话标题","severity":"HIGH|MEDIUM|CRITICAL",',
    '   "file":"path","line":42,"sink_symbol":"db.Exec","enclosing_fn":"QueryUser",',
    '   "description":"问题是什么","impact":"攻击者能做什么、危害范围（必填）",',
    '   "preconditions":["触发前置条件，至少一条"],',
    '   "reach_tier":"unconditional | network | deploy-mode | supply-chain | workflow",',
    '   "data_flow":"entry -> ... -> sink",',
    '   "evidence":{"entries":[{"symbol":"POST /login","file":"a.go","line":5,"route":"/login"}],"critical_operation":null,',
    '               "call_chain":[{"from":"POST /login","to":"QueryUser","quality":"traced"}],',
    '               "sources":[{"symbol":"q","file":"b.go","line":11}]},',
    '   "impact_proof":{"level":"rce|code-execution|env-injection|auth-bypass|ssrf|sqli|file-write|dos|info-leak|other","proven":false,"rce_proven":false,"execution_primitive":"","evidence":["file:line ..."],"missing_link":""},',
    '   "verdict":{"conclusion":"true-positive","confidence":"high","reasoning":"为什么六问都没推翻",',
    '              "rebuttals":{"parameterized":false,"reachable":true,"business_method":false,"allowed":false,"user_input_controlled":true,"protected_by_guard":false,"notes":"..."}}}',
    '],"refusals":[]}',
    '',
    '要求：',
    '- conclusion 只能是 "true-positive" | "false-positive" | "uncertain"。',
    '- severity 只能是 "CRITICAL" | "HIGH" | "MEDIUM"。影响达不到 MEDIUM 的问题不要写进 findings。',
    '- 注入 / 数据流类发现必须带 evidence.entries 和 evidence.call_chain，且每一跳 quality 都是 "traced"（没有用读文件确认的跳不要写）。',
    '- 状态型发现（硬编码密钥、弱加密、配置错误）没有数据流：entries / call_chain 留空，在 reasoning 里说明。',
    '- 每条发现都要有 impact 和 preconditions；所有 HIGH/CRITICAL 必须满足 impact_proof 规则；无法证明最终影响时 proven=false 并写 missing_link。',
    '- 如果这些文件没有问题，返回 {"findings":[],"refusals":[]}。',
  ].join('\n');
}


export function parseJudgeOutput(text) {
  const j = extractJson(text);
  const out = { findings: [], refusals: [], parseError: false };
  if (!j || typeof j !== 'object') {
    out.parseError = true;
    const salvaged = salvageFindings(text);
    if (salvaged.length > 0) { out.findings = salvaged; out.refusals.push('整体 JSON 不合法，已逐条抢救 ' + salvaged.length + ' 条'); }
    else out.refusals.push('模型输出不是合法 JSON');
    return out;
  }
  if (!Array.isArray(j.findings) || !Array.isArray(j.refusals)) {
    return { findings: [], refusals: ['判定输出缺少 findings 或 refusals 数组'], parseError: true };
  }
  const nonblank = (value) => typeof value === 'string' && value.trim().length > 0;
  for (const raw of j.findings) {
    const severity = String(raw?.severity ?? '').toUpperCase();
    if (severity === 'LOW' || severity === 'INFO') continue;
    if (!nonblank(raw?.file) || !nonblank(raw.title) || !nonblank(raw.category ?? raw.slug) ||
        !Number.isSafeInteger(raw.line) || raw.line < 1 || !['MEDIUM', 'HIGH', 'CRITICAL'].includes(severity)) {
      return { findings: [], refusals: ['判定发现缺少必要字段或字段无效'], parseError: true };
    }
    out.findings.push(normalizeFinding(raw));
  }
  if (!j.refusals.every(nonblank)) return { findings: [], refusals: ['判定拒答说明格式无效'], parseError: true };
  out.refusals = j.refusals;
  return out;
}

export function normalizeFinding(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const file = str(raw.file), title = str(raw.title), category = normalizeCategory(str(raw.category ?? raw.slug));
  if (!file || !title || !category) return null;
  if (raw.channel == null) raw = { ...raw, channel: 'rule' };
  const sev = String(raw.severity ?? 'MEDIUM').toUpperCase();
  // 只保留 MEDIUM 及以上：LOW / INFO 不挖掘、不展示、不复核。
  if (SEV_RANK[sev] != null && SEV_RANK[sev] < 3) return null;
  const v = raw.verdict ?? {};
  const conclusion = ['true-positive', 'false-positive', 'uncertain'].includes(v.conclusion) ? v.conclusion : 'uncertain';
  const evidence = raw.evidence ?? {};
  const cwe = typeof raw.cwe === 'string' && /^CWE-[1-9][0-9]*$/i.test(raw.cwe.trim()) ? raw.cwe.trim().toUpperCase() : null;
  const criticalOperation = explicitSourceEndpoint(evidence.critical_operation ?? evidence.criticalOperation);
  const chain = Array.isArray(evidence.call_chain) ? evidence.call_chain : [];
  // 证据纪律：注入类真阳性必须带完整追踪链，否则降级为 uncertain。
  const stateLike = STATE_LIKE.has(category);
  const traced = chain.length > 0 && chain.every((h) => h?.quality === 'traced');
  let finalConclusion = conclusion;
  let demoted = false;
  if (conclusion === 'true-positive' && !stateLike && !traced) { finalConclusion = 'uncertain'; demoted = true; }
  const reb = v.rebuttals ?? {};
  const rawCategory = str(raw.raw_category ?? raw.rawCategory ?? raw.category ?? raw.slug);
  const finding = {
    id: createHash('sha1').update(file + '|' + category + '|' + str(raw.sink_symbol) + '|' + str(raw.enclosing_fn) + '|' + num(raw.line) +
      (cwe || criticalOperation ? '|' + JSON.stringify([cwe, criticalOperation]) : '')).digest('hex').slice(0, 12),
    category, slug: category, rawCategory, title, severity: SEV_RANK[sev] ? sev : 'MEDIUM', severityRank: SEV_RANK[sev] ?? 3,
    ...(cwe ? { cwe } : {}),
    file, line: num(raw.line), sinkSymbol: str(raw.sink_symbol), enclosingFn: str(raw.enclosing_fn),
    description: str(raw.description), impact: str(raw.impact), preconditions: arr(raw.preconditions),
    reachTier: str(raw.reach_tier), dataFlow: str(raw.data_flow),
    impactProof: normalizeImpactProof(raw.impact_proof ?? raw.impactProof),
    evidence: { entries: evidence.entries ?? [], callChain: chain, sources: evidence.sources ?? [],
      ...(criticalOperation ? { criticalOperation } : {}) },
    conclusion: finalConclusion, demoted, channel: str(raw.channel) || 'rule', confidence: str(v.confidence) || 'medium', reasoning: str(v.reasoning),
    rebuttals: {
      parameterized: reb.parameterized ?? null, reachable: reb.reachable ?? null, businessMethod: reb.business_method ?? null,
      allowed: reb.allowed ?? null, userInputControlled: reb.user_input_controlled ?? null, protectedByGuard: reb.protected_by_guard ?? null, notes: str(reb.notes),
    },
  };
  return applyImpactGate(finding);
}

const STATE_LIKE = new Set(['hardcoded', 'crypto', 'tls', 'cookie', 'csrf', 'config', 'log-injection']);

export function buildRevalidatePrompt(f, root) {
  const candidate = { title: f.title, category: f.category, severity: f.severity, file: f.file, line: f.line, sinkSymbol: f.sinkSymbol,
    enclosingFn: f.enclosingFn, description: f.description, impact: f.impact, preconditions: f.preconditions, dataFlow: f.dataFlow, evidence: f.evidence };
  return [
    '独立复核下面这条候选发现：你不知道前一轮的结论，请只根据代码重新判断它是真漏洞还是误报。用全新的视角重读代码，两个方向都要考虑。',
    '- 默认怀疑；先写出最有说服力的误报论证，并尝试用代码证据证明它。只有误报论证被证据推翻时才判 true-positive；不得因原判看似合理就直接附和。',
    '- 判为 true-positive 前，逐项排除：已修复、被重构掉、已参数化、不可达、在别处有守卫、只是业务方法、白名单内。',
    '- 判为 false-positive 前，检查它依赖的"守卫"是否真的生效、能否绕过（填充、编码、另一条路径、平台归一化）、是否每条路径都在 sink 前执行、所谓"常量"是否来自配置 / 环境变量 / 用户输入。',
    '- 对 HIGH/CRITICAL 结论，必须验证最后一跳最终影响：不要把环境变量、配置、路径或参数可控直接当成 RCE/接管；确认执行/加载/受保护操作/敏感数据返回确实发生。',
    '能被绕过的守卫意味着 true-positive，不是 false-positive。',
    '',
    '只做静态分析，不运行、不利用任何东西。',
    '',
    '仓库根目录（绝对路径，所有文件都在这个目录下，请用绝对路径读取）：' + root,
    '候选涉及的文件：' + (root ? root.replace(/\/+$/, '') + '/' : '') + f.file,
    '',
    '候选（JSON）：',
    JSON.stringify(candidate, null, 2),
    '',
    '只输出严格 JSON（不要代码块）。' + ZH_TEXT_RULE + ' 每个反驳问题都必须在 notes 里引用 file:line；没有行号引用的回答不算数：',
    '{"conclusion":"true-positive|false-positive|uncertain","confidence":"high|medium|low","reasoning":"为什么成立或为什么是误报","rebuttals":{"parameterized":false,"reachable":true,"business_method":false,"allowed":false,"user_input_controlled":true,"protected_by_guard":false,"notes":"逐项写明核查了什么，每项带 file:line"}}',
  ].join('\n');
}

export function parseRevalidate(text) {
  const j = extractJson(text);
  if (!j || typeof j !== 'object') return null;
  const conclusion = ['true-positive', 'false-positive', 'uncertain'].includes(j.conclusion) ? j.conclusion : null;
  if (!conclusion) return null;
  return { conclusion, confidence: str(j.confidence) || 'medium', reasoning: str(j.reasoning), notes: str(j.rebuttals?.notes), rebuttals: j.rebuttals && typeof j.rebuttals === 'object' ? j.rebuttals : null };
}

export function buildImpactReviewPrompt(f, root) {
  const candidate = { id: f.id, title: f.title, category: f.category, severity: f.severity, file: f.file, line: f.line, sinkSymbol: f.sinkSymbol, enclosingFn: f.enclosingFn, description: f.description, impact: f.impact, preconditions: f.preconditions, dataFlow: f.dataFlow, impactProof: f.impactProof ?? null, evidence: f.evidence };
  return [
    '你是独立的影响面复核员，也是证据链复核员。请只根据代码判断下面这条发现最终被证实的危害等级，尤其是它是否真的达到声称的影响（RCE、代码执行、接管、越权、SSRF、注入、文件写入等）。',
    '不要重复链路是否成立；重点检查最后一跳：攻击者是否真的能控制要执行的代码、命令、文件或可加载路径，或完成受保护操作/访问目标资源。',
    '任何 HIGH/CRITICAL 结论都必须有：可控原语 + 具体 file:line 证据 + 无需额外未证明前提；仅能注入环境变量、配置、路径或参数但无法证明消费方执行/加载时，proven=false、rce_proven=false，level 填 env-injection/other，severity 最高 HIGH。',
    '- 先尝试给出最保守的误报或降级论证，再用代码证据逐条排除或采纳。',
    '- ' + DEEP_EVIDENCE_RULE,
    ZH_TEXT_RULE,
    '',
    '仓库根目录：' + root,
    '发现（JSON）：' + JSON.stringify(candidate, null, 2),
    '',
    '只输出严格 JSON（不要代码块）：',
    '{"level":"rce|code-execution|env-injection|auth-bypass|ssrf|sqli|file-write|dos|info-leak|other","proven":false,"rce_proven":false,"severity":"CRITICAL|HIGH|MEDIUM","execution_primitive":"","evidence":["file:line ..."],"missing_link":"","reasoning":"为什么最终是这个影响等级"}',
  ].join('\n');
}

export function parseImpactReview(text) {
  const j = extractJson(text);
  if (!j || typeof j !== 'object') return null;
  const level = String(j.level ?? '').toLowerCase();
  const severity = String(j.severity ?? '').toUpperCase();
  const rceProven = j.rce_proven === true;
  return {
    level: ['rce', 'code-execution', 'env-injection', 'auth-bypass', 'ssrf', 'sqli', 'file-write', 'dos', 'info-leak', 'other'].includes(level) ? level : 'other',
    proven: j.proven === true || j.impact_proven === true || (rceProven && (level === 'rce' || !level)),
    rceProven,
    severity: ['CRITICAL', 'HIGH', 'MEDIUM'].includes(severity) ? severity : 'HIGH',
    executionPrimitive: str(j.execution_primitive),
    evidence: arr(j.evidence),
    missingLink: str(j.missing_link),
    reasoning: str(j.reasoning),
  };
}

/** 独立 AI 自动标注：不提供已有结论，避免把模型自己的 verdict 抄成标签。 */
export function buildAutoLabelPrompt(f, root) {
  const candidate = {
    title: f.title, category: f.category, severity: f.severity, file: f.file, line: f.line,
    sinkSymbol: f.sinkSymbol, enclosingFn: f.enclosingFn, description: f.description,
    impact: f.impact, preconditions: f.preconditions, reachTier: f.reachTier,
    dataFlow: f.dataFlow, impactProof: f.impactProof ?? null, evidence: f.evidence,
  };
  return [
    '你是独立的 AI 自动标注员。请只根据仓库源码独立判断下面这条 finding 是真漏洞还是误报，不要依赖任何已有结论。',
    '你必须用读取 / 搜索工具核对完整上下文和最后一跳影响，不能只看标题或片段。',
    '',
    '标注口径：',
    '- true-positive：代码中确实存在可达、可触发且未被守卫/参数化/白名单阻止的安全问题，并能引用 file:line 证据。',
    '- false-positive：守卫真实生效、输入不可控、路径不可达、只是业务方法、已修复，或影响达不到所述结论。',
    '- uncertain：证据不足、需要运行时条件无法静态确认，或无法读取关键文件。',
    '- 对 HIGH/CRITICAL 或 RCE/命令执行/鉴权绕过/SSRF/注入/文件写入等结论，必须验证最终影响，不要把环境变量/配置/路径/参数可控直接当成 RCE 或接管。',
    '- ' + DEEP_EVIDENCE_RULE,
    ZH_TEXT_RULE,
    '',
    '仓库根目录：' + root,
    '待标注发现（JSON）：' + JSON.stringify(candidate, null, 2),
    '',
    '只输出严格 JSON（不要代码块）：',
    '{"label":"true-positive|false-positive|uncertain","confidence":"high|medium|low","evidence":["file:line ..."],"reasoning":"为什么是这个标签","missing_link":""}',
  ].join('\n');
}

export function parseAutoLabel(text) {
  const j = extractJson(text);
  if (!j || typeof j !== 'object') return null;
  const rawLabel = String(j.label ?? '').trim();
  if (!['true-positive', 'false-positive', 'uncertain'].includes(rawLabel)) return null;
  return normalizeAutoLabel({
    ...j,
    label: rawLabel,
    reviewer: str(j.reviewer) || 'ai-auto-label',
  });
}

// ---- JSON 提取与抢救 ----

/** 从模型输出里提取最外层 JSON 对象；容忍代码块围栏和前后缀文字。 */
export function extractJson(text) { return parseWhole(text) ?? extractJsonWithKeys(text, ['{"findings"', '{"conclusion"', '{"summary"', '{']); }

/** 与 extractJson 相同，但允许调用方指定优先定位的键名（如组合狩猎的 "compositions"）。 */
function extractJsonWithKeys(text, keys) {
  if (typeof text !== 'string') return null;
  let t = text.trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) t = fence[1].trim();
  t = repairJson(t);
  for (const key of keys) {
    let i = t.lastIndexOf(key);
    while (i >= 0) {
      const end = matchBrace(t, i);
      if (end > 0) {
        try { return JSON.parse(t.slice(i, end + 1)); } catch { /* 继续往前找 */ }
      }
      // lastIndexOf 的负数位置会被钳到 0：匹配点在开头且解析失败时必须直接退出，否则死循环。
      if (i <= 0) break;
      i = t.lastIndexOf(key, i - 1);
    }
  }
  return null;
}

function parseWhole(text) {
  if (typeof text !== 'string') return null;
  let t = text.trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) t = fence[1].trim();
  try { return JSON.parse(repairJson(t)); } catch { return null; }
}

function matchBrace(s, start) {
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) { if (esc) esc = false; else if (c === String.fromCharCode(92)) esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return i; }
  }
  return -1;
}

/**
 * 修复模型输出里常见的括号缺失：finding 对象在 verdict 之后少写一个 "}"，
 * 导致 "}}]," 本应是 "}}}],". 只在整体解析失败时尝试，修不好就原样返回。
 */
export function repairJson(text) {
  if (typeof text !== 'string') return text;
  let t = text;
  for (let i = 0; i < 10; i++) {
    try { JSON.parse(t); return t; } catch { /* 继续修 */ }
    // 模式 1：finding 结尾少一个 "}"，"}}" 后直接是 "]" 或下一个对象。
    let m = /\}\}\](\s*[,\}])/.exec(t);
    if (m) { t = t.slice(0, m.index + 2) + '}' + t.slice(m.index + 2); continue; }
    // 模式 2：数组元素之间漏了逗号，"}}" 后直接换行接 "{"。
    m = /\}\}\s*\n\s*\{/.exec(t);
    if (m) { t = t.slice(0, m.index + 2) + ',' + t.slice(m.index + 2); continue; }
    // 模式 3：最后一个元素结尾漏了 "}"，"}}" 后是换行加 "]"。
    m = /\}\}\s*\n\s*\]/.exec(t);
    if (m) { t = t.slice(0, m.index + 2) + '}' + t.slice(m.index + 2); continue; }
    // 模式 4：字符串值漏了结束引号，值和下一个键连在一起（"high,"reasoning":）。
    // 原文形如 "confidence":"high,"reasoning": —— 值的结束引号缺失，逗号后直接是下一个键。
    m = /"([A-Za-z_][A-Za-z0-9_]*)"\s*:\s*"([^"\n{}]*?),\s*("[A-Za-z_][A-Za-z0-9_]*")\s*:/.exec(t);
    if (m) { t = t.slice(0, m.index) + '"' + m[1] + '":"' + m[2] + '",' + m[3] + ':' + t.slice(m.index + m[0].length); continue; }
    // 模式 5：整体少闭合括号（单个对象结尾漏了 "}"）。按括号深度把缺的补在末尾。
    const missing = missingClosers(t);
    if (missing > 0) { t = t + '}'.repeat(missing); continue; }
    break;
  }
  return t;
}

/** 计算字符串外还缺多少个闭合花括号；括号多出来时返回 0。 */
function missingClosers(s) {
  let depth = 0, inStr = false, esc = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inStr) { if (esc) esc = false; else if (c === String.fromCharCode(92)) esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth < 0) return 0; }
  }
  return inStr ? 0 : depth;
}

/** 逐条抢救：整体解析失败时，把能解析的单条 finding 捞出来。 */
export function salvageFindings(text) {
  const out = [];
  const re = /"slug"\s*:/g;
  let m;
  while ((m = re.exec(text))) {
    const start = text.lastIndexOf('{', m.index);
    if (start < 0) continue;
    const end = matchBrace(text, start);
    if (end < 0) continue;
    try {
      const f = normalizeFinding(JSON.parse(text.slice(start, end + 1)));
      if (f) out.push(f);
    } catch { /* 坏条目跳过 */ }
    re.lastIndex = end;
  }
  return out;
}


// ---- 语义探索（通道 B）与组合狩猎 ----

/** 语义探索：让 Agent 在规则扫描没有覆盖到的目录里，按假设驱动找规则看不见的问题。 */
export function buildExplorePrompt({ dirs, covered, profile, root, entryFiles = [], playbooks = [] }) {
  const coveredText = covered.length ? covered.slice(0, 400).join('、') : '（无）';
  const profileText = profileTextOf(profile);
  return [
    '你是一名资深漏洞猎人，正在做假设驱动的深度探索。仓库根目录：' + root,
    '',
    '以下文件已有规则候选（规则扫描偏重数据流；语义漏洞仍可能存在，可作为上下文参考，不要只因为已有候选就跳过）：',
    coveredText,
    '',
    '## 你负责的模块（规则扫描没有产生候选的目录）',
    dirs.map((d) => '- ' + d).join('\n'),
    '',
    ...(entryFiles.length ? ['## 优先入口（先从这里反查调用链）', entryFiles.map((f) => '- ' + f).join('\n'), ''] : []),
    '',
    '## 项目上下文',
    profileText,
    '',
    ...(playbooks.length ? [
      '## 相关经验（按画像自动检索，最多 3 条）',
      ...playbooks.slice(0, 3).map((p) => '- [' + p.id + '] ' + p.hint),
      '',
    ] : []),
    '## 狩猎协议（按阶段执行，不要跳过）',
    '阶段 1 — 攻击面梳理（先不读函数体）：列出这些模块的入口：HTTP 路由、RPC 处理函数、队列 / 文件 / CLI 输入、跨服务调用。对每个入口说明信任边界：谁能触达、需要什么权限。',
    '阶段 2 — 提出假设并验证：对每条信任边界假设具体的失效方式，例如：',
    '  - 混淆代理：服务用自己的高权限凭证替低权限调用方办事（代理、聚合、转发路径是重点）',
    '  - 信任反转：内部数据结构被外部输入污染',
    '  - 授权缺口：入口的可达权限低于其效果所需的权限',
    '  - 状态机缺陷：顺序、竞态、幂等假设被恶意调用方打破',
    '  - 多跳组合：A 单独安全、B 单独安全，A → B 串起来才有危害',
    '  - 凭证流向：这里读到的凭证会流到哪里（日志、状态接口、URL、其他服务）',
    '  - 高危原语直达：不可信输入进入 eval / 反序列化 / 模板 / 命令执行 / 路径拼接 / 上传 / 出站请求时，追到最终影响（RCE、任意读写、内网访问、接管）；确认后反查共享同一 helper/sink 的其他入口与调用方。',
    '  每个假设都要读真实代码流（调用方 → sink），跨文件追到底，不要只看可疑的那一行。',
    '阶段 3 — 深度：对第一个可疑函数，顺着数据再追 2-3 跳再下结论；一个函数看起来安全时，问「谁调用它、带什么参数」；找到一个缺陷后，检查它的邻近有没有组合变体；对 HIGH/CRITICAL 线索必须验证最后一跳最终影响，不能把环境变量/配置/路径可控直接当成 RCE 或接管。',
    HIGH_RISK_RULE,
    '阶段 4 — 覆盖核算（必须最后做）：对每个模块给出 explored / clean 与一行理由。没探索的模块不能声称干净。',
    '',
    '## 规则',
    '- 只做静态分析，不运行、不利用任何东西。',
    '- 每条异常必须引用 file:line，并说明为什么可利用（入口 → 数据流 → 危害）；中间能力不等于最终影响。模糊的直觉不要报。',
    '- 不报风格问题、普通 bug、推测性的加固建议。',
    '- 只报告 MEDIUM 及以上的问题；影响有限的问题不要报。LOW / INFO 不写入 findings。',
    '- 模块干净就返回空列表，这是好结果。',
    '- ' + ZH_TEXT_RULE,
    '',
    '只输出严格 JSON（不要代码块，不要解释）：',
    '{"findings":[{"file":"相对路径","line":42,"slug":"confused-deputy","severity":"CRITICAL|HIGH|MEDIUM","note":"入口 → 流向 → 危害，一两句话","snippet":"可疑代码行"}],"coverage":[{"module":"pkg/foo","status":"explored|clean","reason":"..."}]}',
    'slug 词表（都不合适时用 other-*）：confused-deputy | auth-bypass | missing-auth | acl-check | trust-boundary | state-flaw | race | secret-gravity | debug-endpoint | suppressed-alert | backdoor | logic-flaw | multi-hop | other-*',
  ].join('\n');
}

/** 组合狩猎：把已确认的发现连同它们赖以安全的假设交给 Agent，找「A 的产出喂进 B」的组合。 */
export function buildComposePrompt({ observations, profile, root, existing = [], followUp = [] }) {
  const table = observations.map((o) => {
    const meta = [o.kind, o.severity, o.category].filter(Boolean).join(' · ');
    const extra = [];
    if (o.dataFlow) extra.push('  flow: ' + o.dataFlow);
    if (Array.isArray(o.preconditions) && o.preconditions.length) extra.push('  前提: ' + o.preconditions.join('；'));
    if (o.impactLevel) extra.push('  影响级别: ' + o.impactLevel);
    return '- [' + o.id + '] (' + meta + ') ' + o.area + '\n  claim: ' + o.claim + '\n  safety/前提: ' + o.safety + extra.join('\n');
  }).join('\n');
  const existingSection = existing.length
    ? ['', '## 已规划的组合（不要重复相同的 chain 两端）', ...existing.map((c) => '- ' + c.id + ': ' + (Array.isArray(c.chain) ? c.chain.join(' → ') : c.chain))].join('\n')
    : '';
  const followUpSection = followUp.length
    ? ['', '## 追加组合轮', '上一轮已确认新的组合发现（' + followUp.join('、') + '）。请优先把它们与其他观察继续串联成更深的多跳链；每条新组合必须至少包含其中一个新发现；没有新的有效组合就返回空数组。'].join('\n')
    : '';
  return [
    '你在通过组合寻找高危漏洞：单独安全的观察，串起来可能变成严重问题。仓库根目录：' + root,
    '',
    '下面每条观察都带着它「为什么看起来安全」的假设——把每个假设都当作攻击面。',
    '',
    '## 观察清单',
    table,
    existingSection,
    followUpSection,
    '',
    '## 组合模式',
    '1. 击破假设：A 之所以安全是因为守卫 / 策略 / 组件 X 成立——找能削弱、绕过或伪造 X 的 C。',
    '2. 输出 → 输入：一个观察的输出 / 能力喂进另一个观察的输入 / 前置条件（信息泄露 + 可伪造输入；写原语 + 读取方；错误配置 + sink）。',
    '3. 跨信任边界：边界两侧的观察连接起来（用户可写字段被高权限组件消费；低权限 A 触达高权限 B）。',
    '4. 能力叠加：弱原语组合（读 + 写 = 覆盖；反射 + 转发 = 伪造；竞态 + 重试 = 绕过）。',
    '5. 高危升级目标：优先寻找能升级为 RCE/接管/任意文件读写/内网访问/越权操作的组合；仅有两个同框架观察的并列不算组合。',
    '- ' + ZH_TEXT_RULE,
    '',
    '只输出严格 JSON（不要代码块，不要解释）：',
    '{"compositions":[{"id":"C1","chain":["观察 id"],"pattern":"dataflow|privilege|stacking","claim":"一句话：什么和什么组合成什么","impact":"组合后的最坏情况","preconditions":["必须成立的前提"],"links":[{"from":"观察 id","to":"观察 id","flow":"A 的产出或能力如何进入 B","evidence":["file:line"]}],"missing_link":"尚未验证的环节，全部有据则留空"}]}',
    '要求：chain 只能引用清单里的 id；links 逐跳说明连接方式并附代码证据，没有证据就留空不要编造；优先找能击破某条安全假设的组合；1-8 条；宁缺毋滥——各部分实际不相连的组合是噪声。',
  ].filter(Boolean).join('\n');
}

export function parseCompositions(text) {
  // 模型常把 JSON 写成多行缩进格式：先按整体解析，失败再按 "compositions" 键定位。
  const j = parseWhole(text) ?? extractJsonWithKeys(text, ['{"compositions"', '"compositions"']);
  if (!j || !Array.isArray(j.compositions)) return [];
  return j.compositions.filter((c) => c && Array.isArray(c.chain) && c.chain.length >= 2 && c.chain.every((id) => typeof id === 'string' && id.trim()) && new Set(c.chain).size === c.chain.length).map((c) => {
    const links = Array.isArray(c.links) ? c.links.filter((l) => l && typeof l.from === 'string' && typeof l.to === 'string' && l.from.trim() && l.to.trim())
      .map((l) => ({ from: str(l.from), to: str(l.to), flow: str(l.flow ?? l.description), evidence: Array.isArray(l.evidence) ? l.evidence.filter((value) => typeof value === 'string' && value.trim()).map((value) => value.trim()) : [] })).slice(0, 16) : [];
    return {
      id: str(c.id), chain: c.chain.map(str), pattern: str(c.pattern) || 'stacking', claim: str(c.claim), impact: str(c.impact),
      preconditions: arr(c.preconditions), ...(links.length ? { links } : {}), missingLink: str(c.missing_link),
    };
  });
}

/** 组合确认：让 Agent 真追代码，确认或否决一条组合假设；确认时必须给出可落账的 finding。 */
export function buildComposeVerifyPrompt(comp, observations, root) {
  const ids = new Set(Array.isArray(comp?.chain) ? comp.chain : []);
  const referenced = observations.filter((o) => ids.has(o.id));
  const refs = observations.map((o) => '- [' + o.id + '] ' + o.area + ' — ' + o.claim).join('\n');
  const detail = referenced.length ? '\n\n## 引用观察详情\n' + JSON.stringify(referenced, null, 2) : '';
  return [
    '通过阅读真实代码，确认或否决下面这条组合假设。仓库根目录：' + root,
    '',
    '默认怀疑：找不到完整、逐跳可验证的利用链时，判 false-positive。',
    '',
    '## 待验证的组合',
    JSON.stringify(comp, null, 2),
    '',
    '## 引用的观察',
    refs + detail,
    '',
    '## 协议',
    '- 追踪各部分之间真实的数据 / 能力流（读文件、搜索，每一跳引用 file:line），核对 comp.links 中每一跳是否真的成立；不相连就否决或给出缺失环节。',
    '- 若组合宣称 RCE/接管/任意文件读写/内网访问，最后一跳必须有执行/加载/受保护操作/目标资源访问的代码证据；仅环境变量、配置、路径或参数可控只能算中间能力。',
    '- 回答六个反驳问题：是否参数化、是否可达、是否业务方法、是否有白名单、输入是否用户可控、是否有守卫。任何一问成立即不是 true-positive。',
    '- ' + DEEP_EVIDENCE_RULE,
    '- 组合成立时，必须给出 finding（形状与判定阶段完全一致，含 file/line/severity/evidence/verdict/impact_proof），只输出严格 JSON（不要代码块）：',
    '- ' + CATEGORY_RULE + ' ' + IMPACT_RULE,
    '- ' + EVIDENCE_FIELDS_RULE,
    '{"conclusion":"true-positive","confidence":"high|medium|low","reasoning":"组合为什么成立","notes":"每一跳带 file:line","finding":' + FINDING_SCHEMA_JSON + '}',
    '- 组合不成立（各部分不相连 / 假设比声称的更强）时输出：',
    '{"conclusion":"false-positive","confidence":"high|medium|low","reasoning":"为什么死了，一两句话","notes":"引用 file:line"}',
    '- 只做静态分析。' + ZH_TEXT_RULE + ' 静默放弃是被禁止的：必须二选一。',
  ].join('\n');
}

export function parseComposeVerify(text) {
  const j = extractJson(text);
  if (!j || typeof j !== 'object') return null;
  const conclusion = ['true-positive', 'false-positive', 'uncertain'].includes(j.conclusion) ? j.conclusion : null;
  if (!conclusion) return null;
  const finding = conclusion === 'true-positive' && j.finding ? normalizeFinding({ ...j.finding, channel: 'composition' }) : null;
  return {
    conclusion, confidence: str(j.confidence) || 'medium', reasoning: str(j.reasoning),
    notes: str(j.notes ?? j.rebuttals?.notes), finding,
    rebuttals: j.rebuttals && typeof j.rebuttals === 'object' ? j.rebuttals : null,
  };
}

export function parseExplore(text) {
  const j = extractJson(text);
  if (!Array.isArray(j?.findings) || !Array.isArray(j?.coverage)) return { findings: [], coverage: [], parseError: true };
  const findings = j.findings.map((x) => {
    const sev = String(x?.severity ?? '').toUpperCase();
    // 线索阶段同样遵守：LOW / INFO 不挖掘；且必须显式给出严重度，不能缺省成 MEDIUM。
    if (sev !== 'CRITICAL' && sev !== 'HIGH' && sev !== 'MEDIUM') return null;
    return {
      file: str(x?.file), line: num(x?.line), slug: str(x?.slug) || 'other', severity: sev,
      note: str(x?.note), snippet: str(x?.snippet).slice(0, 300),
    };
  }).filter((x) => x && x.file && x.line > 0);
  const coverage = j.coverage.filter((c) =>
    typeof c?.module === 'string' && c.module.trim() &&
    ['clean', 'explored', 'skipped'].includes(c.status) &&
    typeof c.reason === 'string' && c.reason.trim()
  ).map(({ module, status, reason }) => ({ module, status, reason: reason.trim() }));
  return { findings, coverage, parseError: false };
}

function str(v) {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return '';
}
function arr(v) { return Array.isArray(v) ? v.map(str).filter(Boolean) : []; }
function num(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }
