/* 项目级调用关系分析：把源码文件列表转换为函数调用图模型（只读，不修改任何文件）。 */
import { readdir, readFile, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';

/** 调用与定义识别时忽略的关键字。 */
const CALL_KEYWORDS = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'return', 'new', 'typeof', 'await', 'function', 'class',
  'import', 'export', 'from', 'default', 'else', 'do', 'try', 'with', 'yield', 'super', 'delete',
  'void', 'throw', 'case', 'break', 'continue', 'const', 'let', 'var', 'def', 'fun', 'fn', 'func',
  'sub', 'public', 'private', 'protected', 'static', 'final', 'abstract', 'async', 'extends',
  'implements', 'interface', 'struct', 'enum', 'type', 'package', 'namespace', 'using', 'lambda',
  'in', 'is', 'not', 'and', 'or', 'elif', 'except', 'finally', 'global', 'nonlocal', 'assert', 'raise',
]);

/** 行首出现这些关键字时，该行是语句而不是函数定义。 */
const LEADING_BLOCKERS = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'return', 'else', 'do', 'try', 'new', 'typeof',
  'delete', 'void', 'throw', 'case', 'break', 'continue', 'yield', 'await', 'in', 'is', 'not',
  'and', 'or', 'elif', 'except', 'finally', 'assert', 'raise', 'import', 'from', 'with', 'lambda',
]);

/** 使用 # 作为行注释的扩展名。 */
const HASH_COMMENT_PATTERN = /\.(py|pyw|rb|sh|bash|zsh|pl|yaml|yml)$/i;

/** 扫描时跳过的目录。 */
const CALL_GRAPH_IGNORED_DIRS = new Set([
  '.git', '.hg', '.svn', 'node_modules', '.venv', 'venv', '__pycache__', '.idea', '.next',
  '.nuxt', '.turbo', 'dist', 'build', 'coverage', 'target', '.gradle',
]);

/** 明确按二进制跳过的扩展名。 */
const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.pdf', '.zip', '.gz', '.tar', '.rar',
  '.jar', '.class', '.so', '.dll', '.exe', '.dmg', '.mp3', '.mp4', '.mov', '.avi', '.woff',
  '.woff2', '.ttf', '.eot', '.bin', '.wasm', '.db', '.sqlite',
]);

/** 文档与纯数据文件：其中的代码块是示例，不应作为项目函数调用被扫描。 */
const NON_CODE_EXTENSIONS = new Set([
  '.md', '.markdown', '.mdx', '.txt', '.rst', '.adoc',
  '.json', '.jsonc', '.json5', '.yaml', '.yml', '.toml', '.ini', '.cfg', '.csv', '.xml',
]);

const MAX_CALL_GRAPH_FILES = 3000;
const MAX_CALL_GRAPH_BYTES = 20 * 1024 * 1024;
const MAX_CALL_GRAPH_FILE_BYTES = 512 * 1024;
const MAX_CALL_GRAPH_NODES = 1500;
const MAX_CALL_GRAPH_EXTERNAL = 200;
const MAX_CALL_GRAPH_DEPTH = 12;

const GO_FUNCTION_RE = /^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_$][\w$]*)\s*\(/;
const ARROW_FUNCTION_RE =
  /^\s*(?:(?:export|default|public|private|protected|static|final|abstract|async)\s+)*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/;
const GENERIC_FUNCTION_RE =
  /^\s*(?:(?:public|private|protected|internal|static|final|abstract|async|export|default|override|suspend|inline|pub|unsafe|extern|virtual|operator|def|function|func|sub|fun)\s+)*(?:[A-Za-z_$][\w$<>,\[\].]*\s+)?([A-Za-z_$][\w$]*)\s*\(/;
const LEADING_KEYWORD_RE = /^\s*([A-Za-z_$][\w$]*)/;
const SIMPLE_CALL_RE = /(^|[^\w$.])([A-Za-z_$][\w$]*)\s*\(/g;
const MEMBER_CALL_RE = /(^|[^\w$])([A-Za-z_$][\w$]*)\s*\.\s*([A-Za-z_$][\w$]*)\s*\(/g;
const IMPORT_SPEC_RE = /(?:from\s+|import\s+|require\(\s*)['"]([^'"]+)['"]/g;

/**
 * 判断文件是否使用 # 作为行注释。
 * @param {string} filePath 相对路径
 * @returns {boolean} 是否使用 # 注释
 */
function usesHashComments(filePath) {
  return HASH_COMMENT_PATTERN.test(filePath);
}

/**
 * 解码文本内容，二进制返回 null。
 * @param {Buffer} buffer 原始字节
 * @returns {string | null} 文本内容
 */
function decodeText(buffer) {
  if (buffer.length === 0) return '';
  if (buffer.includes(0)) return null;
  const text = buffer.toString('utf8');
  return text.includes('\uFFFD') ? null : text;
}

/**
 * 剥离注释与字符串字面量，避免其中的调用被误判。
 * @param {string} text 源码文本
 * @param {boolean} hashComments 是否使用 # 行注释
 * @returns {string} 清洗后的文本
 */
function stripNoise(text, hashComments) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '/' && text[i + 1] === '*') {
      out += '  ';
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
        out += text[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      if (i < text.length) {
        out += '  ';
        i += 2;
      }
      continue;
    }
    if (!hashComments && ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }
    if (hashComments && ch === '#') {
      while (i < text.length && text[i] !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      out += ' ';
      i += 1;
      while (i < text.length) {
        if (text[i] === '\\') {
          out += '  ';
          i += 2;
          continue;
        }
        if (text[i] === quote) {
          out += ' ';
          i += 1;
          break;
        }
        out += text[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * 判断一行是否为函数定义，返回函数名。
 * @param {string} line 已清洗的行
 * @returns {string | null} 函数名
 */
function matchDefinitionName(line) {
  const trimmed = line.trim();
  if (!trimmed) return null;
  const lead = LEADING_KEYWORD_RE.exec(line);
  if (lead && LEADING_BLOCKERS.has(lead[1])) return null;

  let match = GO_FUNCTION_RE.exec(line);
  if (!match) match = ARROW_FUNCTION_RE.exec(line);
  if (!match) match = GENERIC_FUNCTION_RE.exec(line);
  if (!match) return null;

  const name = match[1];
  if (CALL_KEYWORDS.has(name)) return null;

  const open = line.indexOf('(', line.indexOf(name));
  if (open < 0) return null;
  let close = -1;
  for (let i = open + 1; i < line.length; i += 1) {
    if (line[i] === ')') {
      close = i;
      break;
    }
  }
  if (close < 0) return null;
  const rest = line.slice(close + 1);
  if (!/[{:=]|=>|->/.test(rest)) return null;
  return name;
}

/**
 * 计算函数体范围。
 * @param {string[]} lines 已清洗的行数组
 * @param {number} defIndex 定义所在行下标
 * @param {number} nameIndex 函数名在行内的下标
 * @param {boolean} allowIndentBody 是否允许按缩进推断函数体（仅 Python 风格文件启用）
 * @returns {{ start: number, end: number, inline: string }} 函数体范围
 */
function findBodyRange(lines, defIndex, nameIndex, allowIndentBody) {
  const line = lines[defIndex];
  const open = line.indexOf('(', nameIndex < 0 ? 0 : nameIndex);
  let close = -1;
  for (let i = open + 1; i < line.length; i += 1) {
    if (line[i] === ')') {
      close = i;
      break;
    }
  }
  const rest = close >= 0 ? line.slice(close + 1) : '';
  const braceIndex = line.indexOf('{', close >= 0 ? close + 1 : 0);
  if (braceIndex >= 0) {
    const inline = line.slice(braceIndex);
    let depth = 0;
    let started = false;
    for (let i = defIndex; i < lines.length; i += 1) {
      const current = lines[i];
      for (let c = 0; c < current.length; c += 1) {
        if (current[c] === '{') {
          depth += 1;
          started = true;
        } else if (current[c] === '}') {
          depth -= 1;
          if (started && depth === 0) return { start: defIndex + 1, end: i + 1, inline };
        }
      }
    }
    return { start: defIndex + 1, end: lines.length, inline };
  }

  if (allowIndentBody && rest.trimStart().startsWith(':')) {
    const indent = line.match(/^\s*/)[0].length;
    let end = defIndex + 1;
    for (let i = defIndex + 1; i < lines.length; i += 1) {
      const current = lines[i];
      if (!current.trim()) continue;
      if (current.match(/^\s*/)[0].length <= indent) break;
      end = i + 1;
    }
    return { start: defIndex + 1, end, inline: '' };
  }

  return { start: defIndex + 1, end: defIndex + 1, inline: '' };
}

/**
 * 收集函数体中的调用名。
 * @param {string[]} bodyLines 函数体行
 * @returns {string[]} 调用名列表
 */
function collectCalls(bodyLines) {
  const names = [];
  const seen = new Set();
  for (const line of bodyLines) {
    SIMPLE_CALL_RE.lastIndex = 0;
    let match = SIMPLE_CALL_RE.exec(line);
    while (match) {
      const name = match[2];
      if (!CALL_KEYWORDS.has(name) && !seen.has(name)) {
        seen.add(name);
        names.push(name);
      }
      match = SIMPLE_CALL_RE.exec(line);
    }
    MEMBER_CALL_RE.lastIndex = 0;
    match = MEMBER_CALL_RE.exec(line);
    while (match) {
      const name = match[3];
      if (!CALL_KEYWORDS.has(name) && !seen.has(name)) {
        seen.add(name);
        names.push(name);
      }
      match = MEMBER_CALL_RE.exec(line);
    }
  }
  return names;
}

/**
 * 提取文件 import 的模块基名，用于同名符号消歧。
 * @param {string} text 原始文本
 * @returns {Set<string>} 模块基名集合
 */
function importedBasenames(text) {
  const out = new Set();
  IMPORT_SPEC_RE.lastIndex = 0;
  let match = IMPORT_SPEC_RE.exec(text);
  while (match) {
    const base = match[1].split('/').pop().replace(/\.(js|mjs|cjs|jsx|ts|tsx|py)$/i, '');
    if (base) out.add(base);
    match = IMPORT_SPEC_RE.exec(text);
  }
  return out;
}

/**
 * 取文件基名（去掉扩展名）。
 * @param {string} filePath 相对路径
 * @returns {string} 基名
 */
function baseNameOf(filePath) {
  const name = filePath.split('/').pop() || filePath;
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

/**
 * 由源码文件列表构建调用图模型（纯函数，可单测）。
 * @param {{ path: string, text: string }[]} files 源码文件列表
 * @returns {{ nodes: object[], edges: object[], stats: object }} 调用图模型
 */
export function buildCallGraph(files) {
  const definitions = [];
  for (const file of files) {
    const hashComments = usesHashComments(file.path);
    const lines = stripNoise(file.text, hashComments).split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      const name = matchDefinitionName(lines[i]);
      if (!name) continue;
      const range = findBodyRange(lines, i, lines[i].indexOf(name), hashComments);
      definitions.push({
        file: file.path,
        name,
        line: i + 1,
        bodyStart: range.start,
        bodyEnd: range.end,
        inline: range.inline,
        lines,
      });
    }
  }

  const idCounts = new Map();
  for (const def of definitions) {
    const base = `${def.file}::${def.name}`;
    const count = idCounts.get(base) || 0;
    idCounts.set(base, count + 1);
    def.id = count === 0 ? base : `${base}#${def.line}`;
  }

  const byName = new Map();
  for (const def of definitions) {
    if (!byName.has(def.name)) byName.set(def.name, []);
    byName.get(def.name).push(def);
  }

  const importsByFile = new Map();
  for (const file of files) importsByFile.set(file.path, importedBasenames(file.text));

  const internalEdges = [];
  const externalCalls = new Map();
  let ambiguousCount = 0;

  for (const def of definitions) {
    const bodyLines = [];
    if (def.inline && def.inline.trim()) bodyLines.push(def.inline);
    for (let i = def.bodyStart; i < def.bodyEnd && i < def.lines.length; i += 1) bodyLines.push(def.lines[i]);
    const imported = importsByFile.get(def.file) || new Set();
    for (const name of collectCalls(bodyLines)) {
      if (name === def.name) continue;
      const candidates = byName.get(name) || [];
      let target = null;
      if (candidates.length === 1) {
        target = candidates[0];
      } else if (candidates.length > 1) {
        const sameFile = candidates.filter((item) => item.file === def.file);
        if (sameFile.length === 1) {
          target = sameFile[0];
        } else {
          const importedCandidates = candidates.filter((item) => imported.has(baseNameOf(item.file)));
          if (importedCandidates.length === 1) target = importedCandidates[0];
          else {
            ambiguousCount += 1;
            continue;
          }
        }
      }
      if (target) {
        internalEdges.push({ from: def.id, to: target.id, external: false, ambiguous: false });
        continue;
      }
      if (!externalCalls.has(name)) externalCalls.set(name, { count: 0, callers: new Set() });
      const entry = externalCalls.get(name);
      entry.count += 1;
      entry.callers.add(def.id);
    }
  }

  // 深度语义：节点距离根节点（没有入边的函数）的调用链长度，根节点深度为 0。
  const successors = new Map();
  const indegree = new Map();
  for (const def of definitions) {
    successors.set(def.id, []);
    indegree.set(def.id, 0);
  }
  const seenPairs = new Set();
  for (const edge of internalEdges) {
    if (edge.from === edge.to) continue;
    const key = `${edge.from}\u0000${edge.to}`;
    if (seenPairs.has(key)) continue;
    seenPairs.add(key);
    successors.get(edge.from).push(edge.to);
    indegree.set(edge.to, indegree.get(edge.to) + 1);
  }

  const depthById = new Map();
  const queue = [];
  for (const def of definitions) {
    if (indegree.get(def.id) === 0) {
      depthById.set(def.id, 0);
      queue.push(def.id);
    }
  }
  while (queue.length > 0) {
    const id = queue.shift();
    const nextDepth = Math.min(depthById.get(id) + 1, MAX_CALL_GRAPH_DEPTH);
    for (const next of successors.get(id) || []) {
      if (!depthById.has(next) || depthById.get(next) < nextDepth) depthById.set(next, nextDepth);
      indegree.set(next, indegree.get(next) - 1);
      if (indegree.get(next) === 0) queue.push(next);
    }
  }
  // 处于环中的节点无法由拓扑排序定出深度，统一按 0 处理。
  for (const def of definitions) {
    if (!depthById.has(def.id)) depthById.set(def.id, 0);
  }

  const internalNodes = definitions.map((def) => ({
    id: def.id,
    label: def.name,
    file: def.file,
    line: def.line,
    kind: 'function',
    external: false,
    depth: depthById.get(def.id),
  }));

  const externalEntries = [...externalCalls.entries()].sort((a, b) => b[1].count - a[1].count);
  const externalKept = externalEntries.slice(0, MAX_CALL_GRAPH_EXTERNAL);
  const externalDropped = externalEntries.length - externalKept.length;
  const externalNodes = externalKept.map(([name, info]) => {
    let depth = MAX_CALL_GRAPH_DEPTH + 1;
    for (const callerId of info.callers) {
      depth = Math.min(depth, (depthById.get(callerId) || 0) + 1);
    }
    return { id: `ext::${name}`, label: name, file: null, line: null, kind: 'external', external: true, depth };
  });

  const externalEdges = [];
  for (const [name, info] of externalKept) {
    for (const callerId of info.callers) {
      externalEdges.push({ from: callerId, to: `ext::${name}`, external: true, ambiguous: false });
    }
  }

  let nodes = internalNodes.concat(externalNodes);
  let truncated = false;
  if (nodes.length > MAX_CALL_GRAPH_NODES) {
    nodes = nodes.slice(0, MAX_CALL_GRAPH_NODES);
    truncated = true;
  }
  const nodeIds = new Set(nodes.map((node) => node.id));
  const edges = internalEdges.concat(externalEdges).filter((edge) => nodeIds.has(edge.from) && nodeIds.has(edge.to));

  const stats = {
    scannedFiles: files.length,
    skippedFiles: 0,
    totalBytes: 0,
    nodeCount: nodes.length,
    internalEdgeCount: internalEdges.length,
    externalNodeCount: externalNodes.length,
    externalCallCount: externalEntries.length,
    externalDroppedCount: externalDropped,
    externalTruncated: externalDropped > 0,
    ambiguousCount,
    truncated,
    depthTruncated: [...depthById.values()].some((value) => value >= MAX_CALL_GRAPH_DEPTH),
    limits: {
      maxFiles: MAX_CALL_GRAPH_FILES,
      maxBytes: MAX_CALL_GRAPH_BYTES,
      maxNodes: MAX_CALL_GRAPH_NODES,
      maxExternalNodes: MAX_CALL_GRAPH_EXTERNAL,
    },
  };

  return { nodes, edges, stats };
}

/**
 * 扫描项目目录并生成调用图模型。
 * @param {string} root 项目根目录
 * @returns {Promise<object>} 调用图模型
 */
export async function analyzeCallGraph(root) {
  const files = [];
  const queue = [{ abs: root, rel: '' }];
  let scannedFiles = 0;
  let skippedFiles = 0;
  let totalBytes = 0;
  let truncated = false;

  while (queue.length > 0 && !truncated) {
    const current = queue.shift();
    let dirents;
    try {
      dirents = await readdir(current.abs, { withFileTypes: true });
    } catch {
      continue;
    }
    dirents.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of dirents) {
      const name = ent.name;
      if (name === '.DS_Store') continue;
      if (name.startsWith('.')) {
        skippedFiles += 1;
        continue;
      }
      if (ent.isSymbolicLink()) {
        skippedFiles += 1;
        continue;
      }
      const childRel = current.rel ? `${current.rel}/${name}` : name;
      if (ent.isDirectory()) {
        if (CALL_GRAPH_IGNORED_DIRS.has(name)) {
          skippedFiles += 1;
          continue;
        }
        queue.push({ abs: join(current.abs, name), rel: childRel });
        continue;
      }
      if (!ent.isFile()) continue;
      const ext = extname(name).toLowerCase();
      if (BINARY_EXTENSIONS.has(ext) || NON_CODE_EXTENSIONS.has(ext)) {
        skippedFiles += 1;
        continue;
      }
      if (scannedFiles >= MAX_CALL_GRAPH_FILES) {
        truncated = true;
        break;
      }
      const absPath = join(current.abs, name);
      let info;
      try {
        info = await stat(absPath);
      } catch {
        skippedFiles += 1;
        continue;
      }
      if (!info.isFile() || info.size === 0 || info.size > MAX_CALL_GRAPH_FILE_BYTES) {
        skippedFiles += 1;
        continue;
      }
      if (totalBytes + info.size > MAX_CALL_GRAPH_BYTES) {
        truncated = true;
        break;
      }
      let buffer;
      try {
        buffer = await readFile(absPath);
      } catch {
        skippedFiles += 1;
        continue;
      }
      totalBytes += buffer.length;
      const text = decodeText(buffer);
      if (text === null) {
        skippedFiles += 1;
        continue;
      }
      files.push({ path: childRel, text });
      scannedFiles += 1;
    }
  }

  const model = buildCallGraph(files);
  model.root = root;
  model.generatedAt = Date.now();
  model.stats.scannedFiles = scannedFiles;
  model.stats.skippedFiles = skippedFiles;
  model.stats.totalBytes = totalBytes;
  model.stats.truncated = model.stats.truncated || truncated;
  return model;
}
