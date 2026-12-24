// Deterministic scope bookkeeping, separate from model output.
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { listSourceFiles } from './ledger.mjs';
import { readBoundedSource } from './source-read.mjs';

const safePath = (p) => p && !isAbsolute(p) && !/[\\:\x00-\x1f]/.test(p) && p.split('/').every((s) => s && s !== '.' && s !== '..');

export async function detectScopeGaps(root, scannedFiles) {
  const gaps = [];
  const add = (path, state, reason, type = 'submodule') => gaps.push({ type, path, state, reason });
  const base = await realpath(root).catch(() => null);
  if (!base) {
    add('.', 'unverified', '无法读取仓库根目录', 'inventory');
    return gaps;
  }
  let text;
  try {
    const file = join(base, '.gitmodules');
    const info = await lstat(file);
    if (!info.isFile() || info.size > 1024 * 1024) throw new Error('invalid manifest');
    text = await readFile(file, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') add('.gitmodules', 'unverified', '无法安全读取子模块清单', 'inventory');
    return gaps;
  }
  const files = scannedFiles ?? await listSourceFiles(base);
  const parents = new Set();
  for (const { rel } of files) {
    for (let i = rel.indexOf('/'); i >= 0; i = rel.indexOf('/', i + 1)) parents.add(rel.slice(0, i));
  }
  const paths = new Set();
  for (const raw of text.split(/\r?\n/)) {
    const match = raw.match(/^\s*path\s*=\s*(.*)$/i);
    if (!match) continue;
    const value = match[1].trim();
    const plain = value.startsWith('"') ? value.match(/^"([^"\\]+)"\s*(?:[#;].*)?$/)?.[1] : value.split(/[#;]/, 1)[0].trim();
    if (!safePath(plain)) { add('.gitmodules', 'unverified', '存在无法安全解析的子模块路径', 'inventory'); continue; }
    paths.add(plain);
  }
  for (const p of paths) {
    try {
      const target = join(base, p);
      if (await realpath(target) !== target) {
        add(p, 'unverified', '子模块路径包含符号链接，未核实扫描范围');
        continue;
      }
      const entries = await readdir(target);
      if (!entries.length) add(p, 'not-initialized', '子模块目录为空，未纳入本次扫描');
      else if (!parents.has(p)) add(p, 'not-scanned', '目录存在，但扫描清单没有该目录下的文件');
    } catch (error) {
      if (error.code === 'ENOENT') add(p, 'not-initialized', '子模块目录不存在，未纳入本次扫描');
      else add(p, 'unverified', '无法读取子模块目录，未核实扫描范围');
    }
  }
  return gaps;
}

const EXPAND_CATEGORIES = new Set(['rce', 'deser', 'cmdi', 'ssti', 'sqli']);
const SEV_RANK = { CRITICAL: 5, HIGH: 4, MEDIUM: 3, LOW: 2, INFO: 1 };

// 常见共享 sink / helper：当某条 HIGH/CRITICAL 发现确认使用了其中之一，
// 就反向搜索其他调用点，避免只停在首个入口（例如 report 打到了 FromDataConverter，
// catalog / PAL / compile 同样共享它）。
export const SINK_TOKENS = [
  'FromDataConverter',
  'from_data_hash',
  'class_eval',
  'instance_eval',
  'module_eval',
  'create_class',
  'FormatHandler',
  'Marshal.load',
  'YAML.load',
  'pickle.loads',
  'ObjectInputStream',
  'readObject',
  'XMLDecoder',
  'ScriptEngine',
  'load-string',
  'read-string',
  'torch.load',
  'yaml.load',
  'unserialize',
  'render_template_string',
  'Template(',
  'eval(',
  'new Function',
  'vm.runIn',
  'child_process',
  'Runtime.getRuntime',
  'ProcessBuilder',
  'subprocess.',
  'os.system',
  'Popen',
  'spawn(',
  'exec.Command',
  'send_file',
  'File.read',
  'File.open',
  'fs.readFile',
  'dangerouslySetInnerHTML',
];

function findingText(f) {
  return [
    f.title,
    f.sinkSymbol,
    f.description,
    f.dataFlow,
    f.impact,
    ...(Array.isArray(f.impactProof?.evidence) ? f.impactProof.evidence : []),
    ...(Array.isArray(f.evidence?.entries) ? f.evidence.entries : []).filter((x) => typeof x === 'string'),
  ].filter(Boolean).join('\n');
}

function isDefinitionOrComment(line) {
  const t = line.trim();
  if (!t) return true;
  if (/^(#|\/\/|;|--)/.test(t)) return true;
  if (/^(?:class|module|def|function|interface|type|enum)\b/.test(t)) return true;
  return false;
}

/**
 * 共享 sink 反向扩展：从已确认的 HIGH/CRITICAL 发现出发，扫描范围内的其他调用点，
 * 生成待确认线索交给同一套证据纪律处理。有界（每条发现最多 maxPerFinding，总数 maxNew），
 * 且只会使用在发现证据中出现过的 sink 标识，避免无差别噪声。
 */
export async function expandSinkSurfaces({ root, files, findings, leads = [], maxNew = 16, maxPerFinding = 4 }) {
  const out = [];
  const existing = new Set(
    [...(leads ?? []), ...(findings ?? [])]
      .filter((x) => x && x.file && Number.isInteger(x.line))
      .map((x) => x.file + '|' + x.line),
  );
  const byRel = new Map(files.map((f) => [f.rel, f]));
  const cache = new Map();
  const readText = async (rel) => {
    if (cache.has(rel)) return cache.get(rel);
    let code = '';
    if (byRel.has(rel)) {
      try { code = new TextDecoder('utf-8', { fatal: true }).decode(await readBoundedSource(root, rel)); } catch { code = ''; }
    }
    cache.set(rel, code);
    return code;
  };

  const confirmed = (findings ?? []).filter((f) => {
    if (!f || (f.conclusion && f.conclusion !== 'true-positive')) return false;
    if (!EXPAND_CATEGORIES.has(String(f.category ?? '').toLowerCase())) return false;
    const rank = f.severityRank ?? SEV_RANK[String(f.severity ?? '').toUpperCase()] ?? 0;
    return rank >= 4;
  });

  for (const f of confirmed) {
    if (out.length >= maxNew) break;
    const text = findingText(f);
    const tokens = SINK_TOKENS.filter((t) => text.includes(t));
    if (tokens.length === 0 && f.sinkSymbol) {
      for (const m of String(f.sinkSymbol).matchAll(/[A-Za-z_][\w.]{4,}/g)) {
        if (!tokens.includes(m[0])) tokens.push(m[0]);
        if (tokens.length >= 3) break;
      }
    }
    let added = 0;
    for (const token of tokens) {
      if (added >= maxPerFinding || out.length >= maxNew) break;
      const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(escaped);
      for (const file of files) {
        if (added >= maxPerFinding || out.length >= maxNew) break;
        const code = await readText(file.rel);
        if (!code || !re.test(code)) continue;
        const lines = code.split('\n');
        const idx = lines.findIndex((line, index) => re.test(line) && !isDefinitionOrComment(line) && !existing.has(file.rel + '|' + (index + 1)));
        if (idx < 0) continue;
        const key = file.rel + '|' + (idx + 1);
        if (existing.has(key)) continue;
        existing.add(key);
        out.push({
          file: file.rel,
          line: idx + 1,
          slug: 'other-' + (f.category === 'rce' ? 'deser' : String(f.category || 'sink')),
          severity: 'MEDIUM',
          note: `同根因 sink 扩展：${f.file}:${f.line} 确认的危险 sink「${token}」在扫描范围内也有使用，核查这里是否存在独立入口与可控输入（entry → source → sink）。`,
          snippet: lines[idx].trim().slice(0, 300),
          channel: 'sink-expansion',
          originFindingId: f.id,
          token,
          status: 'pending',
          at: new Date().toISOString(),
        });
        added++;
      }
    }
  }
  return out;
}
