// 规则扫描：circle-ir 污点分析 + 内置安全规则 + fiora 补充规则。
// 确定性、无模型调用。产出候选（带 source/sink 坐标）与状态型发现（硬编码密钥等）。
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { setImmediate as yieldToRuntime } from 'node:timers/promises';
import { setup as setupVendorResolution } from './vendor/register.mjs';
import { normalizeCategory } from './quality.mjs';

// circle-ir 以裸模块名引用 web-tree-sitter / yaml；产物目录不允许 node_modules，
// 依赖平铺在 vendor/ 下，先注册解析钩子再加载它。
setupVendorResolution();
const CORE = await import('./vendor/circle-ir/dist/core/circle-ir-core.js');
const CIRCLE = await import('./vendor/circle-ir/dist/index.js');

// fiora 规则里 circle-ir 内置没有覆盖的输入源与危险函数（实测补充后召回 25/27）。
const EXTRA_SOURCES = [
  { method: 'Get', class: 'Query', type: 'http_param', severity: 'high', return_tainted: true, languages: ['go'], note: 'r.URL.Query().Get()' },
  { method: 'PathValue', class: 'Request', type: 'http_path', severity: 'high', return_tainted: true, languages: ['go'], note: 'r.PathValue()' },
  { method: 'Get', class: 'Header', type: 'http_header', severity: 'high', return_tainted: true, languages: ['go'], note: 'r.Header.Get()' },
];
const EXTRA_SINKS = [
  { method: 'Run', type: 'command_injection', cwe: 'CWE-78', severity: 'critical', arg_positions: [], languages: ['go'], note: 'exec.Cmd.Run()' },
  { method: 'Start', type: 'command_injection', cwe: 'CWE-78', severity: 'critical', arg_positions: [], languages: ['go'], note: 'exec.Cmd.Start()' },
  { method: 'Output', type: 'command_injection', cwe: 'CWE-78', severity: 'critical', arg_positions: [], languages: ['go'], note: 'exec.Cmd.Output()' },
  { method: 'CombinedOutput', type: 'command_injection', cwe: 'CWE-78', severity: 'critical', arg_positions: [], languages: ['go'], note: 'exec.Cmd.CombinedOutput()' },
];

// circle-ir 的漏洞类型 -> fiora 类别词表（判定层沿用这套词表）。
const TYPE_TO_CATEGORY = {
  sql_injection: 'sqli', nosql_injection: 'nosql', command_injection: 'cmdi', code_injection: 'rce',
  path_traversal: 'path-traversal', ssrf: 'ssrf', xss: 'xss', template_injection: 'ssti',
  deserialization: 'deser', xxe: 'xxe', open_redirect: 'open-redirect', crlf: 'header-injection',
  ldap_injection: 'ldap', xpath_injection: 'xpath', trust_boundary: 'trust-boundary',
  mass_assignment: 'mass-assignment', prototype_pollution: 'prototype-pollution', log_injection: 'log-injection',
  prompt_injection: 'prompt-injection', cache_poisoning: 'cache-poisoning', redos: 'redos',
  hardcoded_credential: 'hardcoded', hardcoded_credential_entropy: 'hardcoded',
  jwt_verify_disabled: 'auth', csrf_protection_disabled: 'csrf', insecure_cookie: 'cookie',
  plaintext_password_storage: 'crypto', weak_hash: 'crypto', weak_crypto: 'crypto', weak_random: 'crypto',
  tls_verify_disabled: 'tls', unrestricted_file_upload: 'file-upload', xml_entity_expansion: 'xxe',
};
const SEV_RANK = { critical: 4, high: 3, medium: 2, low: 1, note: 0 };

// circle-ir 暂无 Ruby / Clojure 语法树与规则，使用确定性的轻量正则规则给出候选，
// 再由 AI 判定阶段读取完整上下文确认 source/sink/entry，避免这些语言被静默跳过。
const REGEX_RULES = {
  ruby: [
    { id: 'ruby_cmdi', slug: 'cmdi', re: /\b(?:system|exec|spawn|IO\.popen|Open3\.(?:capture2|capture2e|capture3|popen2|popen2e|popen3)|Kernel\.system|Process\.spawn)\s*\(/, note: 'Ruby 命令执行调用，需确认参数是否包含用户可控输入' },
    { id: 'ruby_cmdi_xtick', slug: 'cmdi', re: /(?:%x\{|%x\(|`[^`]*#\{)/, note: 'Ruby 反引号/%x 命令执行，需确认插值输入可控' },
    { id: 'ruby_rce_eval', slug: 'rce', re: /\b(?:eval|instance_eval|class_eval|module_eval)\s*\(/, note: 'Ruby 动态代码执行，需确认输入可控且无白名单' },
    { id: 'ruby_rce_load', slug: 'rce', re: /(?<![\w.:])load\s*\(/, note: 'Ruby 动态加载文件，需确认路径可控' },
    { id: 'ruby_deser', slug: 'deser', re: /\b(?:Marshal\.(?:load|restore)|YAML\.(?:load|load_file)|Psych\.(?:load|load_file|unsafe_load))\b/, note: 'Ruby 反序列化/YAML 加载，需核查是否允许任意对象' },
    { id: 'ruby_ssti', slug: 'ssti', re: /\bERB\.new\b/, note: 'ERB 模板渲染，需确认模板内容可控' },
    { id: 'ruby_sqli', slug: 'sqli', re: /\b(?:execute|exec_query|find_by_sql|where)\s*\([^)]*#\{/, note: 'Ruby SQL 字符串插值，需核查参数化' },
    { id: 'ruby_ssrf', slug: 'ssrf', re: /\b(?:Net::HTTP\.(?:get|post|start)|URI\.open|Faraday\.(?:get|post)|RestClient\.(?:get|post)|HTTParty\.(?:get|post))\b/, note: 'Ruby 出站 HTTP 请求，需确认目标地址可控及协议限制' },
    { id: 'ruby_file', slug: 'path-traversal', re: /\b(?:File\.(?:open|read|write|binread|binwrite|delete|unlink|rename|chmod)|FileUtils\.(?:cp|mv|rm_rf|rm_f)|IO\.read|Pathname\.new)\b/, note: 'Ruby 文件读写/路径操作，需确认路径可控与根目录限制' },
    { id: 'ruby_tls', slug: 'tls', re: /\b(?:VERIFY_NONE|verify_ssl\s*[:=]\s*false|OpenSSL::SSL::VERIFY_NONE|verify\s*[:=]\s*false)\b/i, note: 'TLS/证书校验被关闭' },
    { id: 'ruby_secret', slug: 'hardcoded', re: /\b(?:password|passwd|secret|token|api_key)\s*[:=]\s*['"][^'"]{6,}['"]/i, note: '疑似硬编码凭据' },
  ],
  clojure: [
    { id: 'clj_cmdi', slug: 'cmdi', re: /\(\s*(?:clojure\.java\.shell\/sh|shell\/sh|sh)\s/, note: 'Clojure shell 命令执行，需确认命令/参数可控' },
    { id: 'clj_cmdi_proc', slug: 'cmdi', re: /\b(?:Runtime\/getRuntime|ProcessBuilder)\b|\.exec\s*\(/, note: 'JVM 进程执行，需确认命令可控' },
    { id: 'clj_rce_eval', slug: 'rce', re: /\(\s*(?:eval|load-string|read-string|load)\s/, note: 'Clojure 动态求值/读取，需确认输入可控' },
    { id: 'clj_rce_reader', slug: 'rce', re: /\b(?:clojure\.tools\.reader\/read-string|clojure\.edn\/read-string)\b/, note: 'Clojure reader 解析，需确认是否安全 EDN' },
    { id: 'clj_deser_yaml', slug: 'deser', re: /\b(?:clj-yaml|yaml\/parse-string|java\.io\.ObjectInputStream|readObject)\b|\(\s*yaml\/parse-string\s/, note: 'YAML/Java 反序列化，需核查是否允许任意类型' },
    { id: 'clj_ssrf', slug: 'ssrf', re: /\(\s*(?:http\/get|http\/post|http\/put|http\/delete|http\/request|clj-http\.client\/get|clj-http\.client\/post)\s|java\.net\.(?:URL|URI)|HttpClient|HttpURLConnection/, note: 'Clojure/JVM 出站请求，需核查 URL 可控与内网访问' },
    { id: 'clj_redirect', slug: 'open-redirect', re: /\(\s*(?:ring\.util\.response\/redirect|rr\/redirect)\s/, note: 'Clojure 重定向，需核查目标地址可控' },
    { id: 'clj_file', slug: 'path-traversal', re: /\(\s*(?:slurp|spit|io\/file|clojure\.java\.io\/file|clojure\.java\.io\/input-stream|clojure\.java\.io\/output-stream|file-response|rr\/file-response|resource-response)\s|java\.nio\.file\.(?:Files|Paths)|java\.io\.File\b/, note: 'Clojure 文件读写/响应，需核查路径可控与目录限制' },
    { id: 'clj_sqli', slug: 'sqli', re: /\b(?:jdbc|next\.jdbc|clojure\.java\.jdbc)\b|SELECT\s+.*\+/, note: 'Clojure SQL/JDBC 访问，需核查参数化' },
    { id: 'clj_tls', slug: 'tls', re: /\b(?:VERIFY_NONE|trust-all|insecure)\b/i, note: 'TLS/证书校验被关闭' },
    { id: 'clj_secret', slug: 'hardcoded', re: /:(?:password|secret|token|api-key)\s+"[^"]{6,}"/, note: '疑似硬编码凭据' },
  ],
  php: [
    { id: 'php_rce_eval', slug: 'rce', re: /\b(?:eval|assert|create_function)\s*\(/, note: 'PHP 动态代码执行/断言求值，需确认输入可控且无白名单' },
    { id: 'php_cmdi', slug: 'cmdi', re: /\b(?:system|exec|shell_exec|passthru|popen|proc_open|pcntl_exec)\s*\(/, note: 'PHP 命令执行函数，需确认参数可控' },
    { id: 'php_deser', slug: 'deser', re: /\b(?:unserialize|maybe_unserialize)\s*\(/, note: 'PHP 反序列化，需核查不可信输入与可利用 gadget' },
    { id: 'php_file_include', slug: 'path-traversal', re: /\b(?:include|require)(?:_once)?\s*\(?\s*\$|\b(?:readfile|file_get_contents|file_put_contents|fopen|unlink)\s*\(\s*\$/, note: 'PHP 文件包含/读写，需核查路径可控与根目录限制' },
    { id: 'php_upload', slug: 'upload', re: /\bmove_uploaded_file\s*\(/, note: 'PHP 上传文件移动，需核查扩展名/内容校验与存储目录是否可执行' },
    { id: 'php_ssrf', slug: 'ssrf', re: /\bcurl_setopt\s*\([^)]*CURLOPT_URL\s*,\s*\$|\bnew\s+SoapClient\s*\(/, note: 'PHP 出站请求目标可控，需核查内网访问与响应回显' },
    { id: 'php_redirect', slug: 'open-redirect', re: /\bheader\s*\(\s*["']Location:[^"']*\$|\bheader\s*\(\s*["']Location:\s*["']\s*\.\s*\$/, note: 'PHP 重定向目标可控，需核查是否限制站内地址' },
    { id: 'php_tls', slug: 'tls', re: /\b(?:CURLOPT_SSL_VERIFYPEER|CURLOPT_SSL_VERIFYHOST)\s*,\s*(?:false|0)|verify_peer\s*['"]?\s*=>\s*false/i, note: 'TLS/证书校验被关闭' },
    { id: 'php_secret', slug: 'hardcoded', re: /\b(?:password|passwd|secret|api_key|token)\s*=\s*['"][^'"]{6,}['"]/i, note: '疑似硬编码凭据' },
  ],
};

const JS_TS_SUPPLEMENTAL = [
  { id: 'dom_xss_assignment', slug: 'xss', re: /\b(?:innerHTML|outerHTML)\s*=\s*[A-Za-z_$][\w$.[\]'"\?()]*/ },
  { id: 'dom_xss_insert', slug: 'xss', re: /\binsertAdjacentHTML\s*\([^,]+,\s*[A-Za-z_$]/ },
  { id: 'dom_xss_document_write', slug: 'xss', re: /\bdocument\s*\.\s*(?:write|writeln)\s*\(/ },
  { id: 'dom_xss_react_html', slug: 'xss', re: /\bdangerouslySetInnerHTML\s*=/ },
  { id: 'ssrf_axios', slug: 'ssrf', re: /\baxios\s*\.\s*(?:get|post|put|delete|patch|request)\s*\(\s*(?!['"\x60])/ },
  { id: 'ssrf_fetch', slug: 'ssrf', re: /\bfetch\s*\(\s*(?!['"\x60])/ },
  { id: 'rce_dynamic_eval', slug: 'rce', re: /\b(?:eval|new\s+Function)\s*\(/ },
  { id: 'rce_vm_context', slug: 'rce', re: /\bvm\s*\.\s*runIn(?:New|This)?Context\s*\(/ },
  { id: 'cmdi_child_process', slug: 'cmdi', re: /\b(?:exec|execSync|execFile|execFileSync|spawn|spawnSync)\s*\((?:[^)'"\x60]|[^)\n]*(?:\+|\$\{))/ },
  { id: 'path_response_file', slug: 'path-traversal', re: /\bres\s*\.\s*(?:sendFile|download)\s*\(\s*(?!['"\x60])/ },
  { id: 'redirect_response', slug: 'open-redirect', re: /\bres\s*\.\s*redirect\s*\(\s*(?!['"\x60])/ },
];
const SUPPLEMENTAL_RULES = {
  java: [
    { id: 'java_deser_object_stream', slug: 'deser', cwe: 502, re: /\bnew\s+ObjectInputStream\s*\(/, note: 'Java 原生反序列化入口，需确认输入是否来自不可信来源并检查类型过滤/允许列表。' },
    { id: 'java_deser_xml_decoder', slug: 'deser', cwe: 502, re: /\bnew\s+(?:java\.beans\.)?XMLDecoder\s*\(/, note: 'XMLDecoder 反序列化入口，需确认输入是否来自不可信来源。' },
    { id: 'java_weak_message_digest', slug: 'crypto', cwe: 328, re: /^(?!\s*(?:\/\/|\/\*|\*))[^"'\r\n]*?\bMessageDigest\s*\.\s*getInstance\s*\(\s*"(?:MD[245]|SHA-?1|SHA)"\s*(?=[,)])/i, note: '弱摘要算法字面量；需确认摘要是否用于安全边界，而非非安全校验。' },
  ],
  javascript: JS_TS_SUPPLEMENTAL,
  typescript: JS_TS_SUPPLEMENTAL,
  go: [
    { id: 'go_exec_cmd_args_append', slug: 'cmdi', re: /\.Args\s*=\s*append\s*\(\s*[A-Za-z_][\w.]*\.Args\b/ },
    { id: 'go_exec_shell', slug: 'cmdi', re: /\bexec\.Command(?:Context)?\s*\(\s*["\x60]sh["\x60]\s*,\s*["\x60]-c["\x60]/ },
    { id: 'go_ssrf_http', slug: 'ssrf', re: /\bhttp\.(?:Get|Post|PostForm|Head)\s*\(\s*(?!["\x60])/ },
    { id: 'go_xss_template_html', slug: 'xss', re: /\btemplate\.(?:HTML|JS|URL|CSS)\s*\(/ },
  ],
  python: [
    { id: 'py_deser_pickle', slug: 'deser', re: /\b(?:pickle|cPickle|dill|marshal)\.loads?\s*\(/ },
    { id: 'py_deser_yaml', slug: 'deser', re: /\byaml\.load\s*\(/ },
    { id: 'py_ssti_render_string', slug: 'ssti', re: /\brender_template_string\s*\(/ },
    { id: 'py_cmdi_shell', slug: 'cmdi', re: /\bsubprocess\.(?:run|call|Popen|check_output|check_call)\s*\([^)\n]*shell\s*=\s*True/ },
  ],
};
const SUPPLEMENTAL_NOTES = {
  xss: 'DOM XSS 写入点，需确认右侧内容是否来自不可信输入',
  cmdi: '命令执行调用或参数拼接，需确认命令/参数是否可控以及是否启用 shell',
  ssrf: '出站 HTTP 请求目标不是字面量，需确认目标地址是否可控以及是否限制内网',
  rce: '动态代码执行调用，需确认执行内容是否来自不可信输入且缺少白名单',
  deser: '反序列化加载调用，需核查是否允许任意对象或类型',
  ssti: '模板字符串渲染调用，需确认模板内容是否可控',
  'path-traversal': '文件响应路径不是字面量，需确认路径是否可控及目录限制',
  'open-redirect': '重定向目标不是字面量，需确认目标是否来自不可信输入',
};

function matchLineRules(f, rules, { skip = () => false, fallback = '' } = {}) {
  const out = [];
  if (!rules?.length) return out;
  const lines = String(f.code ?? '').split('\n');
  for (const [i, raw] of lines.entries()) {
    const trimmed = raw.trim();
    if (!trimmed || skip(trimmed)) continue;
    const seen = new Set();
    for (const rule of rules) {
      if (seen.has(rule.slug) || !rule.re.test(raw)) continue;
      seen.add(rule.slug);
      const line = i + 1;
      out.push({
        id: cid(rule.slug, f.rel, line), slug: rule.slug, channel: 'rule',
        file: f.rel, line, endLine: line, snippet: trimmed.slice(0, 300),
        note: rule.note ?? SUPPLEMENTAL_NOTES[rule.slug] ?? fallback,
        evidence: { rule: rule.id, lang: f.lang, stateLike: true, ...(rule.cwe ? { cwe: rule.cwe } : {}) },
      });
    }
  }
  return out;
}

const COMMENT_LINE = { ruby: /^#/, clojure: /^;/, php: /^(?:\/\/|#|\/\*|\*)/ };

let ready = null;
export function initScanner() {
  ready ??= CIRCLE.initAnalyzer();
  return ready;
}

/** 判断某一行是否是 Go 的 encoding/json 调用（非危险反序列化）。 */
function isJsonUnmarshal(lines, line) {
  const text = ((lines[line - 1] ?? '') + ' ' + (lines[line] ?? '')).slice(0, 300);
  return /json\.Unmarshal|json\.NewDecoder|\.Decode\(/.test(text) && !/gob\.|yaml\.|xml\./.test(text);
}

function cid(slug, file, line) {
  return createHash('sha1').update(slug + '|' + file + '|' + line).digest('hex').slice(0, 12);
}

/**
 * 扫描一组文件。提供 loadSource 时按需读取正文，否则使用文件对象的 code。
 * 返回 { candidates, stateFindings, perFile }。
 */
export async function scanFiles(files, { onProgress, shouldStop, loadSource } = {}) {
  await initScanner();
  const base = CORE.getDefaultConfig();
  const cfg = {
    sources: [...base.sources, ...EXTRA_SOURCES],
    sinks: [...base.sinks, ...EXTRA_SINKS],
    sanitizers: base.sanitizers,
    sinkSemantics: base.sinkSemantics,
  };
  const candidates = [];
  const stateFindings = [];
  const perFile = {};
  for (const file of files) {
    if (shouldStop) {
      await yieldToRuntime();
      if (shouldStop()) break;
    }
    let f = file;
    if (loadSource) {
      const input = await loadSource(file);
      if (shouldStop?.()) break;
      if (input.error) {
        perFile[file.rel] = input;
        onProgress?.(file.rel);
        continue;
      }
      f = { rel: file.rel, lang: file.lang, code: input.code };
    }
    if (REGEX_RULES[f.lang]) {
      const found = matchLineRules(f, REGEX_RULES[f.lang], { skip: (line) => COMMENT_LINE[f.lang]?.test(line) });
      candidates.push(...found);
      perFile[f.rel] = { candidates: found.length };
      onProgress?.(f.rel);
      continue;
    }
    let r;
    try {
      r = await CIRCLE.analyze(f.code, f.rel, f.lang, { taintConfig: cfg, speculativeParamSources: true });
    } catch {
      perFile[f.rel] = { error: '规则分析器未能完成文件分析', kind: 'analysis-failed' };
      onProgress?.(f.rel);
      continue;
    }
    const parse = r.parse_status;
    const parseFailed = parse?.state === 'unsupported' || parse?.success === false || parse?.has_errors === true;
    const lines = f.code.split('\n');
    const seen = new Set();
    const flows = r.taint?.flows ?? [];
    for (const fl of flows) {
      const rawCat = TYPE_TO_CATEGORY[fl.sink_type] ?? fl.sink_type;
      const normalized = normalizeCategory(rawCat);
      const cat = normalized === 'other' && typeof rawCat === 'string' && rawCat.trim() ? rawCat : normalized;
      // Go 的 encoding/json 不是危险反序列化（不会实例化任意类型），
      // 这类候选几乎全是误报，且占候选总数的 1/3，直接在扫描层过滤掉。
      // circle-ir 不返回 sink 代码，按 sink 行号从源码里取一行来判断。
      if (f.lang === 'go' && cat === 'deser' && isJsonUnmarshal(lines, fl.sink_line)) continue;
      const key = cat + '|' + fl.sink_line;
      if (seen.has(key)) continue;
      seen.add(key);
      candidates.push({
        id: cid(cat, f.rel, fl.sink_line),
        slug: cat,
        channel: 'rule',
        file: f.rel,
        line: fl.sink_line,
        endLine: fl.sink_line,
        snippet: (fl.sink_code ?? fl.code ?? '').slice(0, 300),
        note: `source: ${fl.source_type} @ line ${fl.source_line}; sink: ${fl.sink_type}`,
        evidence: { sourceLine: fl.source_line, sourceType: fl.source_type, sinkType: fl.sink_type, path: fl.path ?? [] },
      });
    }
    for (const extra of matchLineRules(f, SUPPLEMENTAL_RULES[f.lang], { fallback: '规则候选，需确认是否存在不可信输入' })) {
      const key = extra.slug + '|' + extra.line;
      if (seen.has(key)) continue;
      seen.add(key);
      candidates.push(extra);
    }
    for (const x of r.findings ?? []) {
      if (x.category !== 'security') continue;
      const rawCat = TYPE_TO_CATEGORY[x.rule_id] ?? x.rule_id;
      const normalized = normalizeCategory(rawCat);
      const cat = normalized === 'other' && typeof rawCat === 'string' && rawCat.trim() ? rawCat : normalized;
      if (f.lang === 'go' && cat === 'deser' && isJsonUnmarshal(lines, x.line)) continue;
      const key = cat + '|' + x.line;
      if (seen.has(key)) continue;
      seen.add(key);
      // 状态型发现（无数据流）：直接作为候选，判定层确认后落账。
      candidates.push({
        id: cid(cat, f.rel, x.line),
        slug: cat,
        channel: 'rule',
        file: f.rel,
        line: x.line,
        endLine: x.line,
        snippet: (x.code ?? x.evidence?.code ?? '').slice(0, 300),
        note: x.message ?? '',
        evidence: { rule: x.rule_id, cwe: x.cwe, stateLike: true },
      });
      stateFindings.push({ file: f.rel, line: x.line, rule: x.rule_id, cwe: x.cwe, severity: x.severity, message: x.message });
    }
    perFile[f.rel] = parseFailed
      ? { candidates: seen.size, error: parse.state === 'unsupported' ? '缺少语言语法解析器' : '源码未能完整解析', kind: 'parse-failed' }
      : { candidates: seen.size };
    onProgress?.(f.rel);
  }
  return { candidates, stateFindings, perFile };
}
