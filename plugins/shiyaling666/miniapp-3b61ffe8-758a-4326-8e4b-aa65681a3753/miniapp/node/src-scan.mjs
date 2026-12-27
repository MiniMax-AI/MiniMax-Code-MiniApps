import { readdir, readFile } from 'node:fs/promises';
import { join, relative, extname } from 'node:path';
import { scanMembers } from './src-members.mjs';

export const LANGUAGE_LABELS = {
  csharp: 'C#', java: 'Java', typescript: 'TypeScript', javascript: 'JavaScript',
  python: 'Python', go: 'Go', rust: 'Rust', kotlin: 'Kotlin', swift: 'Swift',
  php: 'PHP', ruby: 'Ruby', c: 'C/C++', cpp: 'C/C++', dart: 'Dart', vue: 'Vue'
};

const SOURCE_EXT = {
  '.cs': 'csharp', '.java': 'java', '.ts': 'typescript', '.tsx': 'typescript',
  '.js': 'javascript', '.jsx': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript',
  '.py': 'python', '.go': 'go', '.rs': 'rust', '.kt': 'kotlin', '.kts': 'kotlin',
  '.swift': 'swift', '.php': 'php', '.rb': 'ruby', '.c': 'c', '.h': 'c',
  '.cpp': 'cpp', '.hpp': 'cpp', '.vue': 'vue', '.dart': 'dart'
};

const SKIP_DIRS = new Set([
  'node_modules', '.git', '.svn', '.hg', '.vs', '.vscode', '.idea', 'bin', 'obj',
  'dist', 'build', 'out', 'target', 'vendor', 'packages', 'coverage', '__pycache__',
  '.next', '.nuxt', '.cache', '.pytest_cache', '.mypy_cache', '.gradle', 'gradle',
  'bower_components', 'site-packages', 'deps', 'artifacts'
]);

export const LIMITS = { maxFiles: 400, maxFileBytes: 512 * 1024, maxDepth: 12 };

export async function collectFiles(root) {
  const files = [];
  async function walk(dir, depth) {
    if (depth > LIMITS.maxDepth || files.length >= LIMITS.maxFiles) return;
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); }
    catch (error) { return; }
    for (const entry of entries) {
      if (files.length >= LIMITS.maxFiles) return;
      const name = entry.name;
      const full = join(dir, name);
      if (entry.isDirectory()) {
        const lower = name.toLowerCase();
        if (SKIP_DIRS.has(lower)) continue;
        if (name.charAt(0) === '.') continue;
        await walk(full, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      const lang = SOURCE_EXT[extname(name).toLowerCase()];
      if (!lang) continue;
      files.push({
        abs: full,
        rel: relative(root, full).split('\\').join('/'),
        name: name,
        language: lang
      });
    }
  }
  await walk(root, 0);
  files.sort((a, b) => (a.rel < b.rel ? -1 : 1));
  return files;
}

export async function parseFile(file) {
  let text = '';
  try { text = await readFile(file.abs, 'utf8'); } catch (error) { text = ''; }
  const truncated = text.length > LIMITS.maxFileBytes;
  if (truncated) text = text.slice(0, LIMITS.maxFileBytes);
  const records = buildLineRecords(text.split(/\r\n|\r|\n/), file.language);
  const result = {
    rel: file.rel, abs: file.abs, name: file.name, language: file.language,
    bytes: text.length, truncated: truncated, lineCount: records.length,
    records: records,
    header: { notes: [], purpose: '', role: '' },
    types: [], functions: [], corpus: []
  };
  extractHeader(result);
  scanMembers(result);
  buildCorpus(result);
  return result;
}
function buildLineRecords(lines, lang) {
  const records = [];
  let inBlock = false;
  let blockIsDoc = false;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    let code = '';
    const notes = [];
    let doc = '';
    let j = 0;
    while (j < raw.length) {
      if (inBlock) {
        const end = raw.indexOf('*/', j);
        const chunk = end === -1 ? raw.slice(j) : raw.slice(j, end);
        const clean = chunk.replace(/^\s*\*+\s?/, '').trim();
        if (clean) { if (blockIsDoc) doc += clean + '\n'; else notes.push(clean); }
        if (end === -1) { j = raw.length; } else { inBlock = false; j = end + 2; }
        continue;
      }
      const ch = raw.charAt(j);
      if (ch === '"' || ch === "'" || ch.charCodeAt(0) === 96) {
        const quote = ch;
        j += 1;
        while (j < raw.length) {
          if (raw.charAt(j) === '\\') { j += 2; continue; }
          if (raw.charAt(j) === quote) { j += 1; break; }
          j += 1;
        }
        code += ' ';
        continue;
      }
      if (raw.startsWith('//', j)) {
        const clean = raw.slice(j).replace(/^\/+/, '').trim();
        if (clean.charAt(0) === '<') doc += clean + '\n';
        else if (clean) notes.push(clean);
        j = raw.length;
        continue;
      }
      if ((lang === 'python' || lang === 'ruby') && ch === '#') {
        const clean = raw.slice(j + 1).trim();
        if (clean) notes.push(clean);
        j = raw.length;
        continue;
      }
      if (raw.startsWith('/*', j)) {
        blockIsDoc = raw.startsWith('/**', j);
        inBlock = true;
        j += 2;
        continue;
      }
      code += ch;
      j += 1;
    }
    records.push({ n: i + 1, code: code, notes: notes, doc: doc.trim() });
  }
  return records;
}

const ROLE_WORDS = [
  [/(演示|demo|sample|example)/i, '演示层'],
  [/(入口|entry|main|启动|可执行)/i, '入口层'],
  [/(协议|protocol|帧格式|frame|报文|packet)/i, '协议层'],
  [/(拆帧|分帧|解析|parse|拆包)/i, '拆帧层'],
  [/(业务|business|服务|service|规则)/i, '业务层'],
  [/(数据|data|存储|store|仓储)/i, '数据层'],
  [/(通信|网络|network|socket|串口|serial|设备)/i, '通信层'],
  [/(工具|util|helper|公共|common)/i, '工具层']
];

export function normalizeRole(phrase) {
  if (!phrase) return '';
  const layer = phrase.match(/([\u4e00-\u9fa5A-Za-z0-9]{1,8}层)/);
  if (layer) return layer[1];
  for (const pair of ROLE_WORDS) {
    if (pair[0].test(phrase)) return pair[1];
  }
  return '';
}

function extractHeader(file) {
  const notes = [];
  for (const rec of file.records) {
    if (rec.code.trim()) {
      if (/^\s*(using|import|package|namespace|export\s+\*|#!)/.test(rec.code)) continue;
      break;
    }
    for (const note of rec.notes) notes.push(note);
    if (rec.doc) notes.push(rec.doc);
  }
  file.header.notes = notes;
  const joined = notes.join('\n');
  const match = joined.match(/(作用|职责|用途|负责|功能|定位|Purpose|Responsibility)\s*[：:]\s*([^\n]+)/);
  if (match) {
    const phrase = match[2].trim().split(/[。;；!]/)[0].trim();
    file.header.purpose = phrase;
    file.header.role = normalizeRole(phrase);
  }
}

function buildCorpus(file) {
  const corpus = [];
  for (const rec of file.records) {
    if (rec.code.trim()) corpus.push({ file: file.rel, line: rec.n, text: rec.code.trim(), kind: 'code' });
    for (const note of rec.notes) {
      if (note) corpus.push({ file: file.rel, line: rec.n, text: note, kind: 'comment' });
    }
    if (rec.doc) corpus.push({ file: file.rel, line: rec.n, text: rec.doc, kind: 'doc' });
  }
  file.corpus = corpus;
}

