// 项目文件树 Mini App 的 Node 运行时：列出项目目录树、读写文本文件、搜索、代码分析、只读 Git 视图并持久化视图与 AI 会话状态。
import { createServer } from 'node:http';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { readFile, writeFile, rename, stat, realpath, readdir, open, unlink, mkdir } from 'node:fs/promises';
import { join, resolve, relative, isAbsolute, basename, dirname, posix } from 'node:path';

/* 修改备注：2026-12-19，Mavis，新增项目级调用关系分析模块（只读扫描，产出函数调用图） */
import { analyzeCallGraph } from './call-graph.mjs';
/* 修改备注：2026-12-24，Mavis，命令面板使用全项目文件清单；忽略目录集合改为复用该模块 */
import { listProjectFiles, SEARCH_IGNORED_DIRS } from './file-index.mjs';
/* 修改备注：2026-12-20，Mavis，新增只读文档预览解析（DOCX 转 HTML） */
import { parseDocx } from './document-preview.mjs';

const execFileAsync = promisify(execFile);

/** 单个文件最多读取的字节数（超出部分截断，只读查看足够）。 */
const MAX_FILE_BYTES = 256 * 1024;
/** 图片预览：单张图片大小上限（超过时不返回图片字节，仅展示文件信息）。 */
const MAX_IMAGE_PREVIEW_BYTES = 20 * 1024 * 1024;
/** 文档预览大小上限：PDF 原样输出、DOCX 解析，均限制在 20 MB。 */
const MAX_DOCUMENT_PREVIEW_BYTES = 20 * 1024 * 1024;
/** 图片预览：支持在文件视图直接显示的图片格式（按小写扩展名映射 MIME，SVG 仍按可编辑文本处理）。 */
const IMAGE_MIME_BY_EXT = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  avif: 'image/avif',
  tif: 'image/tiff',
  tiff: 'image/tiff',
};
/** HTML 预览：单文件（页面或相对资源）大小上限与响应 MIME 映射。 */
const MAX_PREVIEW_ASSET_BYTES = 20 * 1024 * 1024;
const PREVIEW_MIME_BY_EXT = {
  html: 'text/html',
  htm: 'text/html',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  xml: 'application/xml; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  avif: 'image/avif',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  wasm: 'application/wasm',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  txt: 'text/plain; charset=utf-8',
};
/** 单个文件最多返回的行数（超出部分截断）。 */
const MAX_LINES = 4000;
/** 单个目录最多列出的条目数。 */
const MAX_DIR_ENTRIES = 5000;
/** 目录选择器：单次最多返回的子目录数。 */
const MAX_PICKER_DIRS = 500;
/** 请求体大小上限。 */
const MAX_BODY_BYTES = 64 * 1024;
/** 保存文件请求体大小上限（JSON 转义后的文本可能大于原文件）。 */
const MAX_WRITE_BODY_BYTES = 2 * 1024 * 1024;
/* 修改备注：2026-12-19，Mavis，Markdown 导出文件保存请求体与成品大小上限 */
const MAX_EXPORT_BODY_BYTES = 64 * 1024 * 1024;
const MAX_EXPORT_FILE_BYTES = 48 * 1024 * 1024;
/** 持久化的已展开目录数量上限，防止状态文件无限膨胀。 */
const MAX_EXPANDED_PATHS = 3000;
/** 持久化的已打开标签数量上限。 */
const MAX_OPEN_TABS = 12;
/** 持久化的最近打开文件数量上限。 */
const MAX_RECENT_FILES = 50;
/** 命令面板文件清单：单次最多返回的文件数。 */
const MAX_FILE_INDEX = 5000;
/** AI 会话持久化：最多保留的消息条数与状态文件大小上限。 */
const MAX_AI_MESSAGES = 200;
const MAX_AI_STATE_BYTES = 256 * 1024;
/** 代码分析：最多返回的符号与引用数量。 */
const MAX_SYMBOLS = 500;
const MAX_IMPORTS = 200;
/** Git 与 diff：输出与行数上限。 */
const MAX_GIT_OUTPUT_BYTES = 4 * 1024 * 1024;
const MAX_DIFF_LINES = 2000;
const MAX_DIFF_FILE_BYTES = 512 * 1024;
const MAX_GIT_STATUS_FILES = 1000;
/** 全局搜索：查询串长度上限。 */
const MAX_SEARCH_QUERY = 200;
/** 全局搜索：文件名匹配结果上限。 */
const MAX_SEARCH_FILES = 100;
/** 全局搜索：内容匹配结果上限。 */
const MAX_SEARCH_MATCHES = 200;
/** 全局搜索：单个文件最多返回的内容匹配数。 */
const MAX_MATCHES_PER_FILE = 20;
/** 全局搜索：单个文件参与内容搜索的大小上限（字节）。 */
const MAX_SEARCH_FILE_BYTES = 512 * 1024;
/** 全局搜索：最多扫描的文件数。 */
const MAX_SEARCH_SCAN_FILES = 3000;
/** 全局搜索：最多遍历的目录条目数。 */
const MAX_SEARCH_VISITED = 20000;
/** 全局搜索：最多读取的总字节数（防止大仓库搜索过慢）。 */
const MAX_SEARCH_TOTAL_BYTES = 20 * 1024 * 1024;
/** 托管 MCP：单次 read_lines 最多返回的行数。 */
const MAX_MCP_LINES = 400;
/** 托管 MCP：服务端支持的协议版本。 */
const MCP_PROTOCOL_VERSION = '2025-06-18';
/** 界面缩放：允许范围与默认值。 */
const MIN_UI_SCALE = 0.6;
const MAX_UI_SCALE = 2;
const DEFAULT_UI_SCALE = 1;
/* 修改备注：2026-12-19，Mavis，新增托管 MCP 工具定义（全部只读，不提供写入/执行/切换目录工具） */
/** 托管 MCP 暴露给宿主 Agent 的只读工具清单。 */
const MCP_TOOLS = Object.freeze([
  {
    name: 'idetree.tree',
    description: '列出当前项目目录树中某一层的文件与目录（只读，限定在项目根目录内）。',
    inputSchema: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: '相对项目根目录的目录路径，空字符串表示根目录' },
        showHidden: { type: 'boolean', description: '是否包含以点开头的隐藏条目' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'idetree.search',
    description: '在当前项目内按文件名或文本内容全局搜索，返回带行号的命中（只读）。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '搜索关键词' },
        includeHidden: { type: 'boolean', description: '是否搜索隐藏文件与隐藏目录' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'idetree.read_lines',
    description: '读取当前项目内某个文本文件的指定行范围（1-based 闭区间，单次最多 400 行）。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '相对项目根目录的文件路径' },
        start: { type: 'integer', minimum: 1, description: '起始行，从 1 开始' },
        end: { type: 'integer', minimum: 1, description: '结束行（含），从 1 开始' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'idetree.outline',
    description: '提取当前项目内某个程序文件的符号大纲（函数、类、方法、标题等）。',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: '相对项目根目录的文件路径' } },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'idetree.imports',
    description: '提取当前项目内某个文件的 import/require 引用，并解析项目内目标文件。',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: '相对项目根目录的文件路径' } },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    /* 修改备注：2026-12-19，Mavis，新增调用图工具：输出按调用深度分层的函数节点与调用边 */
    name: 'idetree.call_graph',
    description: '分析当前项目内的函数调用关系，返回按调用深度分层的节点、调用边与统计信息。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'idetree.git_status',
    description: '读取当前项目的只读 Git 工作区状态（已修改、已暂存、未跟踪文件）。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'idetree.git_diff',
    description: '读取当前项目内某个文件的只读 unified diff，可切换工作区/暂存区/未跟踪文件。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '相对项目根目录的文件路径' },
        staged: { type: 'boolean', description: '是否读取暂存区 diff' },
        untracked: { type: 'boolean', description: '是否读取未跟踪文件的合成 diff' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
]);
/** 默认关闭的高风险本地操作开关（文件写入、脚本执行、任意目录切换、导出文档保存）。 */
/* 修改备注：2026-12-24，Mavis，
   新增导出文档保存开关 allowExportSave（默认关闭），将 POST /api/export-save 纳入默认只读边界 */
const PREFERENCE_KEYS = ['allowFileWrites', 'allowScriptExecution', 'allowCustomRoot', 'allowExportSave'];
const DEFAULT_PREFERENCES = Object.freeze({
  allowFileWrites: false,
  allowScriptExecution: false,
  allowCustomRoot: false,
  allowExportSave: false,
});
/** Host / Origin 防御性校验允许的本机回环主机名。 */
const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '::1']);

/* 修改备注：2026-12-17 20:35，Mavis，
   把 bat/cmd 映射为批处理语言，修复 .bat 文件因 GBK 编码被误判为二进制文件无法查看的问题 */
/** 扩展名 → 语言标识，供前端选择高亮规则。 */
const LANGUAGE_BY_EXT = {
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  json: 'json',
  jsonc: 'json',
  java: 'java',
  kt: 'kotlin',
  kts: 'kotlin',
  groovy: 'groovy',
  gradle: 'groovy',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  go: 'go',
  rs: 'rust',
  php: 'php',
  rb: 'ruby',
  swift: 'swift',
  py: 'python',
  pyw: 'python',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  /* 修改备注：2026-12-17 20:35，Mavis，新增 Windows 批处理扩展名映射，前端按 batch 规则高亮 */
  bat: 'batch',
  cmd: 'batch',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'properties',
  ini: 'properties',
  conf: 'properties',
  properties: 'properties',
  env: 'properties',
  xml: 'xml',
  html: 'html',
  htm: 'html',
  vue: 'html',
  svelte: 'html',
  css: 'css',
  scss: 'css',
  less: 'css',
  sql: 'sql',
  md: 'markdown',
  markdown: 'markdown',
  txt: 'text',
  log: 'text',
};

/**
 * 根据文件名推断语言标识。
 * @param {string} name 文件名
 * @returns {string} 语言标识
 */
function detectLanguage(name) {
  const lower = name.toLowerCase();
  if (lower === 'dockerfile') return 'docker';
  if (lower === 'makefile') return 'make';
  const dot = lower.lastIndexOf('.');
  if (dot <= 0) return 'text';
  return LANGUAGE_BY_EXT[lower.slice(dot + 1)] ?? 'text';
}

/**
 * 规范化相对路径参数：仅允许以 '/' 分隔、不含 '.' 与 '..' 的路径段。
 * @param {unknown} rel 相对路径
 * @returns {string[] | null} 路径段数组；非法时返回 null
 */
function normalizeRel(rel) {
  if (typeof rel !== 'string') return null;
  if (rel.includes('\0')) return null;
  const parts = rel.split('/').filter((segment) => segment !== '');
  if (parts.some((segment) => segment === '.' || segment === '..')) return null;
  return parts;
}

/**
 * 把相对路径段拼成绝对路径。
 * @param {string} root 项目根目录（realpath）
 * @param {string[]} parts 路径段
 * @returns {string} 绝对路径
 */
function toAbs(root, parts) {
  return resolve(root, ...parts);
}

/**
 * 判断绝对路径是否位于项目根目录之内。
 * @param {string} root 项目根目录（realpath）
 * @param {string} abs 待检查的绝对路径
 * @returns {boolean} 是否在根目录之内
 */
function isInside(root, abs) {
  const rel = relative(root, abs);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * 解码 UTF-8 文本；被字节截断时尝试回退最多 3 个尾部字节（截断多字节字符的情况）。
 * @param {Buffer} buffer 字节内容
 * @param {boolean} truncated 是否发生了字节截断
 * @returns {string | null} 解码结果；不是有效 UTF-8 时返回 null
 */
function decodeUtf8(buffer, truncated) {
  const maxTrim = truncated ? 3 : 0;
  for (let trim = 0; trim <= maxTrim; trim += 1) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, buffer.length - trim));
    } catch {
      // 尝试更短的尾部，直到可以完整解码
    }
  }
  return null;
}

/* 修改备注：2026-12-17 20:35，Mavis，
   新增 GB18030 与带 BOM 的 UTF-16 解码回退及二进制扩展名表，
   修复中文 Windows 下 GBK 编码的 .bat/.cmd 等文本文件被误判为二进制文件的问题 */
/** 明确的二进制文件扩展名：命中后直接按二进制处理，避免被编码回退误判成文本。 */
const BINARY_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'tif', 'tiff', 'avif',
  'pdf', 'zip', 'jar', 'war', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'tar',
  'class', 'exe', 'dll', 'so', 'dylib', 'bin', 'o', 'a', 'lib', 'wasm', 'pyc',
  'woff', 'woff2', 'ttf', 'otf', 'eot',
  'mp3', 'wav', 'flac', 'ogg', 'mp4', 'mov', 'avi', 'mkv', 'webm',
  'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx',
  'sqlite', 'sqlite3', 'db', 'dbf',
]);

/**
 * 按扩展名判断是否属于明确的二进制文件类型。
 * @param {string} name 文件名
 * @returns {boolean} 是否二进制扩展名
 */
function isBinaryExtension(name) {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return false;
  return BINARY_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

/**
 * 根据文件名推断可直接预览的图片 MIME 类型；不是支持的图片格式时返回 null。
 * @param {string} name 文件名
 * @returns {string | null} 图片 MIME 类型
 */
function detectImageMime(name) {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return null;
  return IMAGE_MIME_BY_EXT[name.slice(dot + 1).toLowerCase()] ?? null;
}

/**
 * 解码带 BOM 的 UTF-16 文本（LE/BE）；截断造成奇数字节时丢弃末尾半个字符。
 * @param {Buffer} buffer 字节内容（已确认以 UTF-16 BOM 开头）
 * @param {boolean} truncated 是否发生了字节截断
 * @returns {string} 解码结果
 */
function decodeUtf16Bom(buffer, truncated) {
  const littleEndian = buffer[0] === 0xff && buffer[1] === 0xfe;
  const end = truncated && buffer.length % 2 === 1 ? buffer.length - 1 : buffer.length;
  const decoder = new TextDecoder(littleEndian ? 'utf-16le' : 'utf-16be');
  return decoder.decode(buffer.subarray(0, end));
}

/**
 * 解码 GB18030（兼容 GBK/GB2312）文本；被截断时回退最多 3 个尾部字节重试。
 * @param {Buffer} buffer 字节内容
 * @param {boolean} truncated 是否发生了字节截断
 * @returns {string | null} 解码结果；不是有效 GB18030 时返回 null
 */
function decodeGb18030(buffer, truncated) {
  const maxTrim = truncated ? 3 : 0;
  for (let trim = 0; trim <= maxTrim; trim += 1) {
    try {
      return new TextDecoder('gb18030', { fatal: true }).decode(buffer.subarray(0, buffer.length - trim));
    } catch {
      // 尝试更短的尾部，直到可以完整解码
    }
  }
  return null;
}

/**
 * 判定并解码文本内容，同时返回实际使用的编码。
 * @param {Buffer} buffer 字节内容
 * @param {boolean} truncated 是否发生了字节截断
 * @param {string} name 文件名（用于二进制扩展名判断）
 * @returns {{ text: string, encoding: string } | null} 解码结果；无法作为文本解码时返回 null
 */
function decodeTextDetailed(buffer, truncated, name) {
  if (isBinaryExtension(name)) return null;
  if (buffer.length >= 2) {
    const hasUtf16Bom =
      (buffer[0] === 0xff && buffer[1] === 0xfe) || (buffer[0] === 0xfe && buffer[1] === 0xff);
    if (hasUtf16Bom) {
      const encoding = buffer[0] === 0xff && buffer[1] === 0xfe ? 'utf16le' : 'utf16be';
      return { text: decodeUtf16Bom(buffer, truncated), encoding };
    }
  }
  if (buffer.includes(0)) return null;
  const utf8 = decodeUtf8(buffer, truncated);
  if (utf8 !== null) return { text: utf8, encoding: 'utf8' };
  const gb = decodeGb18030(buffer, truncated);
  if (gb !== null) return { text: gb, encoding: 'gb18030' };
  return null;
}

/**
 * 判定并解码文本内容：UTF-8 优先，失败后按 GB18030 兜底；二进制内容返回 null。
 * @param {Buffer} buffer 字节内容
 * @param {boolean} truncated 是否发生了字节截断
 * @param {string} name 文件名（用于二进制扩展名判断）
 * @returns {string | null} 文本内容；无法作为文本解码时返回 null
 */
function decodeText(buffer, truncated, name) {
  const decoded = decodeTextDetailed(buffer, truncated, name);
  return decoded ? decoded.text : null;
}

// ---------- 代码大纲与 import 分析 ----------

const JS_CONTROL_WORDS = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'typeof', 'await',
  'new', 'delete', 'void', 'throw', 'else', 'do', 'try', 'with', 'yield', 'super',
]);

/**
 * 从文本中提取轻量符号大纲（函数、类、方法、标题等）。
 * @param {string} text 文件文本
 * @param {string} language 语言标识
 * @returns {{ name: string, kind: string, line: number, depth: number }[]} 符号列表
 */
function extractSymbols(text, language) {
  const lines = String(text || '').split('\n');
  const symbols = [];
  const add = (name, kind, line, depth) => {
    if (!name || name.length > 120 || symbols.length >= MAX_SYMBOLS) return;
    symbols.push({ name, kind, line, depth: depth || 0 });
  };

  if (language === 'markdown') {
    for (let i = 0; i < lines.length; i += 1) {
      const m = lines[i].match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
      if (m) add(m[2].slice(0, 120), 'heading', i + 1, Math.max(0, m[1].length - 1));
    }
    return symbols;
  }

  if (language === 'javascript' || language === 'typescript') {
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      let m;
      if ((m = line.match(/^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/))) {
        add(m[1], 'class', i + 1, 0);
      } else if ((m = line.match(/^\s*(?:export\s+)?(?:default\s+)?interface\s+([A-Za-z_$][\w$]*)/))) {
        add(m[1], 'interface', i + 1, 0);
      } else if ((m = line.match(/^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/))) {
        add(m[1], 'function', i + 1, 0);
      } else if ((m = line.match(/^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/))) {
        add(m[1], 'function', i + 1, 0);
      } else if ((m = line.match(/^\s*(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*=/))) {
        add(m[1], 'type', i + 1, 0);
      } else if ((m = line.match(/^\s*(?:export\s+)?enum\s+([A-Za-z_$][\w$]*)/))) {
        add(m[1], 'enum', i + 1, 0);
      } else if (
        (m = line.match(/^\s{2,}(?:(?:public|private|protected|static|async|get|set|readonly|override)\s+)*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::\s*[^={]+)?\{/))
      ) {
        if (!JS_CONTROL_WORDS.has(m[1])) add(m[1], 'method', i + 1, 1);
      }
    }
    return symbols;
  }

  if (language === 'python') {
    for (let i = 0; i < lines.length; i += 1) {
      const indentMatch = lines[i].match(/^(\s*)/);
      const indent = indentMatch ? indentMatch[1].replace(/\t/g, '    ').length : 0;
      const depth = Math.floor(indent / 4);
      let m;
      if ((m = lines[i].match(/^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/))) {
        add(m[1], depth > 0 ? 'method' : 'function', i + 1, depth);
      } else if ((m = lines[i].match(/^\s*class\s+([A-Za-z_]\w*)/))) {
        add(m[1], 'class', i + 1, depth);
      }
    }
    return symbols;
  }

  if (language === 'java' || language === 'kotlin' || language === 'groovy' || language === 'csharp') {
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      let m;
      if ((m = line.match(/^\s*(?:(?:public|private|protected|internal|static|final|abstract|sealed|data|open|synchronized|partial)\s+)*(?:class|interface|enum|record|object)\s+([A-Za-z_]\w*)/))) {
        add(m[1], 'class', i + 1, 0);
      } else if ((m = line.match(/^\s*(?:(?:public|private|protected|internal|suspend|inline|override|open|operator|static)\s+)*fun\s+(?:<[^>]+>\s*)?(?:[\w.<>?]+\s*\.)?([A-Za-z_]\w*)\s*\(/))) {
        add(m[1], 'function', i + 1, 0);
      } else if ((m = line.match(/^\s+(?:(?:public|private|protected|static|final|abstract|synchronized|native|default|virtual|override|async)\s+)*(?:<[^>]+>\s+)?[\w[\].<>,?\s]+\s+([A-Za-z_]\w*)\s*\([^;]*\)\s*(?:\{|throws\b|=>)/))) {
        if (!JS_CONTROL_WORDS.has(m[1])) add(m[1], 'method', i + 1, 1);
      }
    }
    return symbols;
  }

  if (language === 'go') {
    for (let i = 0; i < lines.length; i += 1) {
      let m;
      if ((m = lines[i].match(/^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*\(/))) {
        const isMethod = /^\s*func\s+\(/.test(lines[i]);
        add(m[1], isMethod ? 'method' : 'function', i + 1, 0);
      } else if ((m = lines[i].match(/^\s*type\s+([A-Za-z_]\w*)\s+(struct|interface)?/))) {
        add(m[1], m[2] === 'interface' ? 'interface' : 'type', i + 1, 0);
      }
    }
    return symbols;
  }

  if (language === 'rust') {
    for (let i = 0; i < lines.length; i += 1) {
      let m;
      if ((m = lines[i].match(/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_]\w*)/))) {
        add(m[1], 'function', i + 1, 0);
      } else if ((m = lines[i].match(/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait|type)\s+([A-Za-z_]\w*)/))) {
        add(m[1], 'class', i + 1, 0);
      }
    }
    return symbols;
  }

  return symbols;
}

/**
 * 提取 import/require 等引用语句。
 * @param {string} text 文件文本
 * @param {string} language 语言标识
 * @returns {{ spec: string, line: number }[]} 引用列表
 */
function extractImports(text, language) {
  const lines = String(text || '').split('\n');
  const imports = [];
  const seen = new Set();
  const add = (spec, line) => {
    if (!spec || spec.length > 300 || imports.length >= MAX_IMPORTS) return;
    const key = `${line}:${spec}`;
    if (seen.has(key)) return;
    seen.add(key);
    imports.push({ spec, line });
  };

  if (language === 'javascript' || language === 'typescript') {
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      let m;
      if ((m = line.match(/^\s*(?:import|export)\b[^'"]*?\bfrom\s+['"]([^'"]+)['"]/))) add(m[1], i + 1);
      else if ((m = line.match(/^\s*import\s+['"]([^'"]+)['"]/))) add(m[1], i + 1);
      else if ((m = line.match(/\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/))) add(m[1], i + 1);
      else if ((m = line.match(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/))) add(m[1], i + 1);
    }
    return imports;
  }

  if (language === 'python') {
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      let m;
      if ((m = line.match(/^\s*from\s+([.\w]+)\s+import\s+(.+)$/))) {
        if (/^\.+$/.test(m[1])) {
          // from . import helper → 解析为 .helper 模块引用
          const names = m[2].replace(/[()]/g, '').split(',');
          for (const part of names) {
            const name = part.trim().split(/\s+as\s+/)[0].trim();
            if (name && /^[A-Za-z_]\w*$/.test(name)) add(`${m[1]}${name}`, i + 1);
          }
        } else {
          add(m[1], i + 1);
        }
      } else if ((m = line.match(/^\s*import\s+([\w.]+(?:\s*,\s*[\w.]+)*)/))) {
        for (const part of m[1].split(',')) {
          const spec = part.trim().split(/\s+as\s+/)[0];
          if (spec) add(spec, i + 1);
        }
      }
    }
    return imports;
  }

  if (language === 'java' || language === 'kotlin' || language === 'groovy') {
    for (let i = 0; i < lines.length; i += 1) {
      const m = lines[i].match(/^\s*import\s+(?:static\s+)?([\w.*]+)\s*;?/);
      if (m) add(m[1], i + 1);
    }
    return imports;
  }

  if (language === 'go') {
    let inBlock = false;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (inBlock) {
        if (/^\s*\)\s*$/.test(line)) {
          inBlock = false;
          continue;
        }
        const m = line.match(/^\s*(?:[\w.]+\s+)?"([^"]+)"/);
        if (m) add(m[1], i + 1);
        continue;
      }
      if (/^\s*import\s*\(\s*$/.test(line)) {
        inBlock = true;
        continue;
      }
      const m = line.match(/^\s*import\s+(?:[\w.]+\s+)?"([^"]+)"/);
      if (m) add(m[1], i + 1);
    }
    return imports;
  }

  return imports;
}

/**
 * 判断候选相对路径是否指向根目录内的真实文件。
 * @param {string} root 项目根目录
 * @param {string} relPath 相对路径
 * @returns {Promise<string | null>} 规范化后的相对路径或 null
 */
async function existingFileInside(root, relPath) {
  if (!relPath || relPath.startsWith('..')) return null;
  const abs = resolve(root, relPath);
  if (!isInside(root, abs)) return null;
  try {
    const real = await realpath(abs);
    if (!isInside(root, real)) return null;
    const info = await stat(real);
    if (!info.isFile()) return null;
    return relPath.split('\\').join('/');
  } catch {
    return null;
  }
}

/**
 * 解析 import 语句对应的项目内文件。
 * @param {string} root 项目根目录
 * @param {string} fromPath 当前文件相对路径
 * @param {string} spec 引用串
 * @param {string} language 语言标识
 * @returns {Promise<string | null>} 目标相对路径或 null
 */
async function resolveImportTarget(root, fromPath, spec, language) {
  const fromDir = fromPath.includes('/') ? fromPath.slice(0, fromPath.lastIndexOf('/')) : '';
  let baseRel = null;
  const candidates = [];

  if (language === 'javascript' || language === 'typescript') {
    if (!spec.startsWith('.')) return null;
    baseRel = posix.normalize(posix.join(fromDir || '.', spec));
    candidates.push(
      baseRel,
      `${baseRel}.js`,
      `${baseRel}.mjs`,
      `${baseRel}.cjs`,
      `${baseRel}.jsx`,
      `${baseRel}.ts`,
      `${baseRel}.tsx`,
      `${baseRel}.json`,
      `${baseRel}.vue`,
      `${baseRel}.svelte`,
    );
    if (/\.(?:js|mjs|cjs)$/.test(baseRel)) {
      const stem = baseRel.replace(/\.(?:js|mjs|cjs)$/, '');
      candidates.push(`${stem}.ts`, `${stem}.tsx`);
    }
    for (const name of ['index.js', 'index.ts', 'index.tsx', 'index.jsx', 'index.mjs', 'index.cjs']) {
      candidates.push(posix.join(baseRel, name));
    }
  } else if (language === 'python') {
    const relative = spec.match(/^(\.+)(.*)$/);
    if (relative) {
      let dir = fromDir;
      for (let i = 1; i < relative[1].length; i += 1) {
        dir = dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : '';
      }
      const rest = relative[2].replace(/\./g, '/');
      if (!rest) return null;
      baseRel = posix.normalize(posix.join(dir || '.', rest));
    } else {
      baseRel = posix.normalize(spec.replace(/\./g, '/'));
    }
    candidates.push(`${baseRel}.py`, posix.join(baseRel, '__init__.py'));
  } else {
    return null;
  }

  if (!baseRel || baseRel.startsWith('..') || baseRel === '.') return null;
  for (const candidate of candidates) {
    const target = await existingFileInside(root, candidate);
    if (target) return target;
  }
  return null;
}

/**
 * 分析文件内容，返回符号大纲与解析后的 import 列表。
 * @param {string} root 项目根目录
 * @param {string} relPath 文件相对路径
 * @param {string} text 文件文本
 * @param {string} language 语言标识
 * @returns {Promise<{ symbols: object[], imports: object[] }>} 分析结果
 */
async function analyzeFileContent(root, relPath, text, language) {
  const symbols = extractSymbols(text, language);
  const rawImports = extractImports(text, language);
  const imports = [];
  const cache = new Map();
  for (const item of rawImports) {
    let target = null;
    if (cache.has(item.spec)) target = cache.get(item.spec);
    else {
      target = await resolveImportTarget(root, relPath, item.spec, language);
      cache.set(item.spec, target);
    }
    imports.push({ spec: item.spec, line: item.line, target });
  }
  return { symbols, imports };
}

/**
 * 受控写入文件：仅允许 UTF-8、未截断的普通文件，校验内容哈希并原子替换。
 * @param {string} root 项目根目录
 * @param {unknown} rawPath 相对路径
 * @param {unknown} rawContent 新内容
 * @param {unknown} expectedHash 打开文件时的内容哈希
 * @returns {Promise<{ status: number, body: object }>} 响应
 */
async function writeFileContent(root, rawPath, rawContent, expectedHash) {
  const parts = normalizeRel(rawPath);
  if (parts === null || parts.length === 0) return { status: 400, body: { error: 'invalid_path' } };
  if (typeof rawContent !== 'string') return { status: 400, body: { error: 'invalid_body' } };
  const name = parts[parts.length - 1];
  if (isBinaryExtension(name)) return { status: 400, body: { error: 'not_editable', reason: 'binary' } };
  const abs = toAbs(root, parts);
  if (!isInside(root, abs)) return { status: 403, body: { error: 'outside_root' } };

  let real;
  try {
    real = await realpath(abs);
  } catch (error) {
    const code = error && error.code;
    if (code === 'EACCES' || code === 'EPERM') return { status: 403, body: { error: 'forbidden' } };
    return { status: 404, body: { error: 'not_found' } };
  }
  if (!isInside(root, real)) return { status: 403, body: { error: 'outside_root' } };

  let info;
  try {
    info = await stat(real);
  } catch (error) {
    const code = error && error.code;
    if (code === 'EACCES' || code === 'EPERM') return { status: 403, body: { error: 'forbidden' } };
    return { status: 404, body: { error: 'not_found' } };
  }
  if (!info.isFile()) return { status: 400, body: { error: 'not_file' } };
  if (info.size > MAX_FILE_BYTES) return { status: 400, body: { error: 'not_editable', reason: 'too_large' } };

  let buffer;
  try {
    buffer = await readFile(real);
  } catch {
    return { status: 400, body: { error: 'unreadable' } };
  }
  const currentHash = createHash('sha256').update(buffer).digest('hex');
  if (typeof expectedHash === 'string' && expectedHash && expectedHash !== currentHash) {
    return { status: 409, body: { error: 'conflict' } };
  }
  const decoded = decodeTextDetailed(buffer, false, name);
  if (!decoded) return { status: 400, body: { error: 'not_editable', reason: 'binary' } };
  if (decoded.encoding !== 'utf8') {
    return { status: 400, body: { error: 'not_editable', reason: 'encoding', encoding: decoded.encoding } };
  }
  if (decoded.text.split('\n').length > MAX_LINES) {
    return { status: 400, body: { error: 'not_editable', reason: 'too_many_lines' } };
  }

  const hasBom = buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf;
  const originalCrlf = decoded.text.includes('\r\n');
  let normalized = rawContent.replace(/\r\n/g, '\n');
  if (normalized.includes('\0')) return { status: 400, body: { error: 'invalid_body' } };
  if (originalCrlf) normalized = normalized.replace(/\n/g, '\r\n');
  if (normalized.split('\n').length > MAX_LINES) return { status: 413, body: { error: 'too_large' } };
  const outBuffer = Buffer.from(`${hasBom ? '\uFEFF' : ''}${normalized}`, 'utf8');
  if (outBuffer.length > MAX_FILE_BYTES) return { status: 413, body: { error: 'too_large' } };

  const tmp = join(
    dirname(real),
    `.${basename(real)}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`,
  );
  try {
    await writeFile(tmp, outBuffer, { mode: info.mode });
    await rename(tmp, real);
  } catch (error) {
    await unlink(tmp).catch(() => undefined);
    const code = error && error.code;
    if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return { status: 403, body: { error: 'forbidden' } };
    return { status: 400, body: { error: 'write_failed' } };
  }
  return readFileInfo(root, rawPath);
}

/**
 * 修改备注：2026-12-19，Mavis，将前端生成的导出文件保存到用户下载目录。
 * 仅写入新建文件（同名时追加序号，不覆盖已有文件），文件名会过滤路径分隔符与控制字符。
 * @param {object} body 请求体（name、format、data）
 * @returns {Promise<{ status: number, body: object }>} 响应
 */
async function saveExportFile(body) {
  const format = body && body.format;
  if (format !== 'pdf' && format !== 'word') return { status: 400, body: { error: 'invalid_format' } };
  const rawData = body && typeof body.data === 'string' ? body.data : '';
  if (!rawData) return { status: 400, body: { error: 'empty_data' } };
  let buffer;
  try {
    buffer = Buffer.from(rawData, 'base64');
  } catch {
    return { status: 400, body: { error: 'invalid_data' } };
  }
  if (buffer.length === 0) return { status: 400, body: { error: 'empty_data' } };
  if (buffer.length > MAX_EXPORT_FILE_BYTES) return { status: 413, body: { error: 'too_large' } };

  const ext = format === 'pdf' ? '.pdf' : '.docx';
  let base = basename(String(body.name || body.path || 'document').replace(/\\/g, '/'));
  base = base
    .replace(/\.(md|markdown)$/i, '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .trim()
    .replace(/^\.+/, '');
  if (!base) base = 'document';
  if (base.length > 120) base = base.slice(0, 120);

  /* 修改备注：2026-12-24，Mavis，
     下载目录（~/Downloads）不可用（不是目录或无法创建）时直接返回错误，不再回退到用户主目录 */
  const dir = join(homedir(), 'Downloads');
  try {
    const info = await stat(dir);
    if (!info.isDirectory()) return { status: 500, body: { error: 'downloads_unavailable' } };
  } catch (error) {
    if (!error || error.code !== 'ENOENT') {
      if (error && (error.code === 'EACCES' || error.code === 'EPERM')) {
        return { status: 403, body: { error: 'forbidden' } };
      }
      return { status: 500, body: { error: 'downloads_unavailable' } };
    }
    try {
      await mkdir(dir, { recursive: true });
    } catch (mkdirError) {
      if (mkdirError && (mkdirError.code === 'EACCES' || mkdirError.code === 'EPERM')) {
        return { status: 403, body: { error: 'forbidden' } };
      }
      return { status: 500, body: { error: 'downloads_unavailable' } };
    }
  }

  for (let index = 0; index < 100; index += 1) {
    const filename = index === 0 ? `${base}${ext}` : `${base} (${index})${ext}`;
    const target = join(dir, filename);
    try {
      await writeFile(target, buffer, { flag: 'wx' });
      return { status: 200, body: { path: target, name: filename, size: buffer.length } };
    } catch (error) {
      const code = error && error.code;
      if (code === 'EEXIST') continue;
      if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
        return { status: 403, body: { error: 'forbidden' } };
      }
      return { status: 400, body: { error: 'write_failed' } };
    }
  }
  return { status: 409, body: { error: 'too_many_conflicts' } };
}

/**
 * 列出目录的直接子项（目录优先、名称自然排序）。
 * @param {string} root 项目根目录（realpath）
 * @param {string} rel 相对目录路径（'' 表示根）
 * @param {object} request 请求对象
 * @returns {Promise<{ status: number, body: object }>} 响应状态与响应体
 */
async function listDir(root, rel) {
  const parts = normalizeRel(rel);
  if (parts === null) return { status: 400, body: { error: 'invalid_path' } };
  const abs = toAbs(root, parts);
  if (!isInside(root, abs)) return { status: 403, body: { error: 'outside_root' } };

  let real;
  try {
    real = await realpath(abs);
  } catch (error) {
    const code = error && error.code;
    if (code === 'EACCES' || code === 'EPERM') return { status: 403, body: { error: 'forbidden' } };
    return { status: 404, body: { error: 'not_found' } };
  }
  if (!isInside(root, real)) return { status: 403, body: { error: 'outside_root' } };

  let info;
  try {
    info = await stat(real);
  } catch (error) {
    const code = error && error.code;
    if (code === 'EACCES' || code === 'EPERM') return { status: 403, body: { error: 'forbidden' } };
    return { status: 404, body: { error: 'not_found' } };
  }
  if (!info.isDirectory()) return { status: 400, body: { error: 'not_directory' } };

  let dirents;
  try {
    dirents = await readdir(real, { withFileTypes: true });
  } catch (error) {
    const code = error && error.code;
    if (code === 'EACCES' || code === 'EPERM') return { status: 403, body: { error: 'forbidden' } };
    return { status: 400, body: { error: 'unreadable' } };
  }

  const total = dirents.length;
  const truncated = total > MAX_DIR_ENTRIES;
  const page = truncated ? dirents.slice(0, MAX_DIR_ENTRIES) : dirents;
  const entries = page.map((entry) => {
    let type = 'other';
    if (entry.isSymbolicLink()) type = 'link';
    else if (entry.isDirectory()) type = 'dir';
    else if (entry.isFile()) type = 'file';
    return {
      name: entry.name,
      path: [...parts, entry.name].join('/'),
      type,
    };
  });
  entries.sort((a, b) => {
    const aRank = a.type === 'dir' ? 0 : 1;
    const bRank = b.type === 'dir' ? 0 : 1;
    if (aRank !== bRank) return aRank - bRank;
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });
  });

  return {
    status: 200,
    body: {
      dir: parts.join('/'),
      entries,
      truncated,
      total,
    },
  };
}

/**
 * 列出指定绝对目录下的子目录（供目录选择器使用；仅返回目录、跳过隐藏目录、上限 MAX_PICKER_DIRS 项）。
 * @param {string} rawPath 绝对目录路径
 * @returns {Promise<{ status: number, body: object }>} 响应状态与响应体
 */
async function listDirectories(rawPath) {
  if (typeof rawPath !== 'string' || rawPath.trim() === '') return { status: 400, body: { error: 'invalid_path' } };
  const trimmed = rawPath.trim();
  if (trimmed.length > 4096) return { status: 400, body: { error: 'invalid_path' } };
  if (!isAbsolute(trimmed)) return { status: 400, body: { error: 'not_absolute' } };

  let real;
  try {
    real = await realpath(trimmed);
  } catch (error) {
    const code = error && error.code;
    if (code === 'EACCES' || code === 'EPERM') return { status: 403, body: { error: 'forbidden' } };
    return { status: 404, body: { error: 'not_found' } };
  }

  let info;
  try {
    info = await stat(real);
  } catch (error) {
    const code = error && error.code;
    if (code === 'EACCES' || code === 'EPERM') return { status: 403, body: { error: 'forbidden' } };
    return { status: 404, body: { error: 'not_found' } };
  }
  if (!info.isDirectory()) return { status: 400, body: { error: 'not_directory' } };

  let dirents;
  try {
    dirents = await readdir(real, { withFileTypes: true });
  } catch (error) {
    const code = error && error.code;
    if (code === 'EACCES' || code === 'EPERM') return { status: 403, body: { error: 'forbidden' } };
    return { status: 400, body: { error: 'unreadable' } };
  }

  const dirs = dirents
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => ({ name: entry.name, path: join(real, entry.name) }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
  const truncated = dirs.length > MAX_PICKER_DIRS;
  const page = truncated ? dirs.slice(0, MAX_PICKER_DIRS) : dirs;
  const parent = dirname(real);

  return {
    status: 200,
    body: {
      path: real,
      name: basename(real) || real,
      parent: parent !== real ? parent : null,
      dirs: page,
      truncated,
    },
  };
}

/**
 * 读取图片文件原始字节（仅限根目录内、受支持的图片格式且不超过预览大小上限）。
 * @param {string} root 项目根目录（realpath）
 * @param {string} rel 相对文件路径
 * @returns {Promise<{ status: number, mime?: string, buffer?: Buffer, error?: string }>} 结果
 */
async function readImageFile(root, rel) {
  const parts = normalizeRel(rel);
  if (parts === null || parts.length === 0) return { status: 400, error: 'invalid_path' };
  const name = parts[parts.length - 1];
  const mime = detectImageMime(name);
  if (!mime) return { status: 400, error: 'not_image' };
  const abs = toAbs(root, parts);
  if (!isInside(root, abs)) return { status: 403, error: 'outside_root' };

  let real;
  try {
    real = await realpath(abs);
  } catch (error) {
    const code = error && error.code;
    if (code === 'EACCES' || code === 'EPERM') return { status: 403, error: 'forbidden' };
    return { status: 404, error: 'not_found' };
  }
  if (!isInside(root, real)) return { status: 403, error: 'outside_root' };

  let info;
  try {
    info = await stat(real);
  } catch (error) {
    const code = error && error.code;
    if (code === 'EACCES' || code === 'EPERM') return { status: 403, error: 'forbidden' };
    return { status: 404, error: 'not_found' };
  }
  if (!info.isFile()) return { status: 400, error: 'not_file' };
  if (info.size > MAX_IMAGE_PREVIEW_BYTES) return { status: 413, error: 'too_large' };

  try {
    const buffer = await readFile(real);
    return { status: 200, mime, buffer };
  } catch (error) {
    const code = error && error.code;
    if (code === 'EACCES' || code === 'EPERM') return { status: 403, error: 'forbidden' };
    return { status: 400, error: 'unreadable' };
  }
}

/**
 * 读取文档文件用于工作区预览：PDF 返回原始字节，DOCX 解析为 HTML 片段。
 * 仅限根目录内、受支持格式且不超过预览大小上限；完全只读。
 * @param {string} root 项目根目录（realpath）
 * @param {string} rel 相对文件路径
 * @returns {Promise<{ status: number, kind?: string, mime?: string, buffer?: Buffer, html?: string, error?: string }>} 结果
 */
async function readDocumentFile(root, rel) {
  const parts = normalizeRel(rel);
  if (parts === null || parts.length === 0) return { status: 400, error: 'invalid_path' };
  const name = parts[parts.length - 1];
  const ext = name.toLowerCase();
  const kind = ext.endsWith('.pdf') ? 'pdf' : ext.endsWith('.docx') ? 'docx' : null;
  if (!kind) return { status: 400, error: 'unsupported_document' };
  const abs = toAbs(root, parts);
  if (!isInside(root, abs)) return { status: 403, error: 'outside_root' };

  let real;
  try {
    real = await realpath(abs);
  } catch (error) {
    const code = error && error.code;
    if (code === 'EACCES' || code === 'EPERM') return { status: 403, error: 'forbidden' };
    return { status: 404, error: 'not_found' };
  }
  if (!isInside(root, real)) return { status: 403, error: 'outside_root' };

  let info;
  try {
    info = await stat(real);
  } catch (error) {
    const code = error && error.code;
    if (code === 'EACCES' || code === 'EPERM') return { status: 403, error: 'forbidden' };
    return { status: 404, error: 'not_found' };
  }
  if (!info.isFile()) return { status: 400, error: 'not_file' };
  if (info.size > MAX_DOCUMENT_PREVIEW_BYTES) return { status: 413, error: 'too_large' };

  try {
    const buffer = await readFile(real);
    if (kind === 'pdf') {
      if (buffer.subarray(0, 5).toString('latin1') !== '%PDF-') return { status: 400, error: 'invalid_pdf' };
      return { status: 200, kind, mime: 'application/pdf', buffer };
    }
    const html = parseDocx(buffer);
    return { status: 200, kind, html };
  } catch (error) {
    const code = error && error.code;
    if (code === 'EACCES' || code === 'EPERM') return { status: 403, error: 'forbidden' };
    if (code === 'invalid_docx') return { status: 400, error: 'invalid_docx' };
    return { status: 400, error: 'unreadable' };
  }
}

/**
 * 在 Windows cmd 中启动运行 .bat 文件（新控制台窗口，脱离当前 Node 进程）。
 * 仅允许运行当前项目根目录内的 .bat 文件；非 Windows 平台返回 unsupported_platform。
 * @param {string} root 项目根目录（realpath）
 * @param {string} rel 相对文件路径
 * @returns {Promise<{ status: number, body: object }>} 响应状态与响应体
 */
async function runBatFile(root, rel) {
  const parts = normalizeRel(rel);
  if (parts === null || parts.length === 0) return { status: 400, body: { error: 'invalid_path' } };
  const name = parts[parts.length - 1];
  if (!/\.bat$/i.test(name)) return { status: 400, body: { error: 'not_bat' } };
  if (process.platform !== 'win32') return { status: 400, body: { error: 'unsupported_platform' } };
  const abs = toAbs(root, parts);
  if (!isInside(root, abs)) return { status: 403, body: { error: 'outside_root' } };

  let real;
  try {
    real = await realpath(abs);
  } catch (error) {
    const code = error && error.code;
    if (code === 'EACCES' || code === 'EPERM') return { status: 403, body: { error: 'forbidden' } };
    return { status: 404, body: { error: 'not_found' } };
  }
  if (!isInside(root, real)) return { status: 403, body: { error: 'outside_root' } };

  let info;
  try {
    info = await stat(real);
  } catch (error) {
    const code = error && error.code;
    if (code === 'EACCES' || code === 'EPERM') return { status: 403, body: { error: 'forbidden' } };
    return { status: 404, body: { error: 'not_found' } };
  }
  if (!info.isFile()) return { status: 400, body: { error: 'not_file' } };

  /* cmd 会在命令串中展开 %...% 并解释部分元字符；含这些字符的路径直接拒绝，避免命令注入 */
  if (/["%!^&|<>?\r\n\0]/.test(real)) return { status: 400, body: { error: 'unsupported_path' } };

  const comspec = process.env.ComSpec || 'cmd.exe';
  let child;
  try {
    child = spawn(comspec, ['/d', '/s', '/k', `call "${real}"`], {
      cwd: dirname(real),
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
      windowsVerbatimArguments: true,
    });
  } catch {
    return { status: 500, body: { error: 'spawn_failed' } };
  }
  const spawned = await new Promise((resolve) => {
    child.once('spawn', () => resolve(true));
    child.once('error', () => resolve(false));
  });
  if (!spawned) return { status: 500, body: { error: 'spawn_failed' } };
  child.on('error', () => undefined);
  child.unref();
  return { status: 200, body: { started: true, path: parts.join('/') } };
}

/**
 * 根据扩展名判断是否为可运行的 shell 脚本（.sh / .bash / .zsh）。
 * @param {string} name 文件名
 * @returns {'sh' | 'bash' | 'zsh' | null} 脚本类型
 */
function detectShellScript(name) {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return null;
  const ext = name.slice(dot + 1).toLowerCase();
  if (ext === 'sh' || ext === 'bash' || ext === 'zsh') return ext;
  return null;
}

/**
 * 用单引号安全包裹参数，便于嵌入 POSIX shell 命令。
 * @param {string} value 原始文本
 * @returns {string} 转义后的字符串
 */
function shQuote(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

/**
 * 读取文件首行（用于识别 shebang 指定的 shell 解释器）。
 * @param {string} real 文件绝对路径
 * @returns {Promise<string>} 首行文本（失败时为空串）
 */
async function readFirstLine(real) {
  let handle = null;
  try {
    handle = await open(real, 'r');
    const buffer = Buffer.alloc(256);
    const result = await handle.read(buffer, 0, buffer.length, 0);
    const text = buffer.subarray(0, result.bytesRead).toString('utf8');
    return text.split('\n', 1)[0].replace(/\r$/, '');
  } catch {
    return '';
  } finally {
    if (handle) await handle.close().catch(() => undefined);
  }
}

/**
 * 依据 shebang 与扩展名选择 shell 解释器。
 * @param {string} real 文件绝对路径
 * @param {'sh' | 'bash' | 'zsh'} ext 扩展名类型
 * @returns {Promise<'sh' | 'bash' | 'zsh'>} 解释器类型
 */
async function pickShellInterpreter(real, ext) {
  const firstLine = await readFirstLine(real);
  let hint = null;
  if (firstLine.startsWith('#!')) {
    const parts = firstLine.slice(2).trim().split(/\s+/).filter(Boolean);
    const shellNames = new Set(['sh', 'bash', 'zsh', 'dash', 'ash', 'ksh']);
    if (parts.length > 0) {
      const first = basename(parts[0]);
      if (shellNames.has(first)) hint = first;
      else if (first === 'env' && parts.length > 1) {
        const second = basename(parts[1]);
        if (shellNames.has(second)) hint = second;
      }
    }
  }
  if (hint === 'bash' || hint === 'zsh') return hint;
  if (hint === 'sh' || hint === 'dash' || hint === 'ash' || hint === 'ksh') return 'sh';
  if (ext === 'zsh') return 'zsh';
  return 'bash';
}

/**
 * 查找解释器的绝对路径；找不到时回退为命令名（由终端 shell 的 PATH 解析）。
 * @param {'sh' | 'bash' | 'zsh'} kind 解释器类型
 * @returns {Promise<string>} 解释器路径或命令名
 */
async function resolveShellPath(kind) {
  const candidates =
    kind === 'zsh'
      ? ['/bin/zsh', '/usr/bin/zsh', '/usr/local/bin/zsh', '/opt/homebrew/bin/zsh']
      : kind === 'bash'
        ? ['/bin/bash', '/usr/bin/bash', '/usr/local/bin/bash', '/opt/homebrew/bin/bash']
        : ['/bin/sh', '/usr/bin/sh'];
  for (const candidate of candidates) {
    try {
      const info = await stat(candidate);
      if (info.isFile()) return candidate;
    } catch {
      // 尝试下一个候选路径
    }
  }
  return kind;
}

/**
 * 以脱离当前进程的方式启动一个命令，等待 spawn 结果。
 * @param {string} command 可执行文件
 * @param {string[]} args 参数列表
 * @returns {Promise<boolean>} 是否成功启动
 */
function launchDetached(command, args) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { detached: true, stdio: 'ignore' });
    } catch {
      resolve(false);
      return;
    }
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      if (ok) {
        child.on('error', () => undefined);
        child.unref();
      }
      resolve(ok);
    };
    child.once('spawn', () => finish(true));
    child.once('error', () => finish(false));
  });
}

/**
 * 在 macOS / Linux 的终端窗口中启动运行 shell 脚本（.sh / .bash / .zsh）。
 * macOS 使用系统 Terminal 打开临时 .command 包装脚本；Linux 依次尝试常见终端模拟器。
 * @param {string} root 项目根目录（realpath）
 * @param {string} rel 相对文件路径
 * @returns {Promise<{ status: number, body: object }>} 响应状态与响应体
 */
async function runShellFile(root, rel) {
  const parts = normalizeRel(rel);
  if (parts === null || parts.length === 0) return { status: 400, body: { error: 'invalid_path' } };
  const name = parts[parts.length - 1];
  const ext = detectShellScript(name);
  if (!ext) return { status: 400, body: { error: 'not_shell' } };
  if (process.platform !== 'darwin' && process.platform !== 'linux') {
    return { status: 400, body: { error: 'unsupported_platform' } };
  }
  const abs = toAbs(root, parts);
  if (!isInside(root, abs)) return { status: 403, body: { error: 'outside_root' } };

  let real;
  try {
    real = await realpath(abs);
  } catch (error) {
    const code = error && error.code;
    if (code === 'EACCES' || code === 'EPERM') return { status: 403, body: { error: 'forbidden' } };
    return { status: 404, body: { error: 'not_found' } };
  }
  if (!isInside(root, real)) return { status: 403, body: { error: 'outside_root' } };

  let info;
  try {
    info = await stat(real);
  } catch (error) {
    const code = error && error.code;
    if (code === 'EACCES' || code === 'EPERM') return { status: 403, body: { error: 'forbidden' } };
    return { status: 404, body: { error: 'not_found' } };
  }
  if (!info.isFile()) return { status: 400, body: { error: 'not_file' } };
  if (/[\r\n\0]/.test(real)) return { status: 400, body: { error: 'unsupported_path' } };

  const kind = await pickShellInterpreter(real, ext);
  const interpreter = await resolveShellPath(kind);
  const wrapper = join(
    tmpdir(),
    `minimax-ide-tree-run-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.command`,
  );
  const wrapperScript = [
    '#!/bin/sh',
    `cd ${shQuote(dirname(real))} || exit 1`,
    `${shQuote(interpreter)} ${shQuote(real)}`,
    'status=$?',
    `printf '\\n[Process exited with code %s]\\n' "$status"`,
    'shell="${SHELL:-}"',
    'if [ -z "$shell" ] || [ ! -x "$shell" ]; then',
    '  if [ -x /bin/zsh ]; then shell=/bin/zsh; else shell=/bin/sh; fi',
    'fi',
    'exec "$shell" -i',
    '',
  ].join('\n');
  try {
    await writeFile(wrapper, wrapperScript, { mode: 0o700, encoding: 'utf8' });
  } catch {
    return { status: 500, body: { error: 'spawn_failed' } };
  }

  const scheduleCleanup = () => {
    const timer = setTimeout(() => {
      void unlink(wrapper).catch(() => undefined);
    }, 5 * 60 * 1000);
    if (typeof timer.unref === 'function') timer.unref();
  };

  /* 修改备注：2026-12-19，Mavis，提取终端启动与清理逻辑，供项目一键运行复用 */
  const launched = await openTerminalWrapper(wrapper);
  if (!launched) {
    await unlink(wrapper).catch(() => undefined);
    return { status: 500, body: { error: 'no_terminal' } };
  }
  scheduleCleanup();
  return { status: 200, body: { started: true, path: parts.join('/') } };
}

/* 修改备注：2026-12-19，Mavis，在系统终端窗口中运行临时包装脚本，供 Shell 脚本与一键运行项目共用 */
/**
 * 把已经写好的临时包装脚本在系统终端窗口中打开。
 * macOS 使用系统 Terminal；Linux 依次尝试常见终端模拟器。
 * @param {string} wrapper 包装脚本绝对路径
 * @returns {Promise<boolean>} 是否成功启动终端
 */
async function openTerminalWrapper(wrapper) {
  if (process.platform === 'darwin') {
    try {
      await execFileAsync('/usr/bin/open', ['-a', 'Terminal', wrapper], { timeout: 10000 });
      return true;
    } catch {
      return false;
    }
  }
  if (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) {
    const candidates = [
      ['gnome-terminal', ['--', '/bin/sh', wrapper]],
      ['konsole', ['-e', '/bin/sh', wrapper]],
      ['xfce4-terminal', ['-x', '/bin/sh', wrapper]],
      ['x-terminal-emulator', ['-e', '/bin/sh', wrapper]],
      ['kitty', ['/bin/sh', wrapper]],
      ['alacritty', ['-e', '/bin/sh', wrapper]],
      ['xterm', ['-e', '/bin/sh', wrapper]],
    ];
    for (const [bin, args] of candidates) {
      if (await launchDetached(bin, args)) return true;
    }
  }
  return false;
}

/* 修改备注：2026-12-19，Mavis，临时包装脚本五分钟后自动清理 */
/**
 * 安排临时包装脚本的延迟清理。
 * @param {string} wrapper 包装脚本绝对路径
 */
function scheduleWrapperCleanup(wrapper) {
  const timer = setTimeout(() => {
    void unlink(wrapper).catch(() => undefined);
  }, 5 * 60 * 1000);
  if (typeof timer.unref === 'function') timer.unref();
}

/* 修改备注：2026-12-19，Mavis，
   新增项目类型自动识别与一键运行（▶️）：按项目根目录的清单文件识别启动命令，命令仅由服务端白名单模板生成 */
const MAX_RUN_MANIFEST_BYTES = 512 * 1024;

/**
 * 读取项目根目录中的小体积清单文件；不存在、不是文件或超出上限时返回 null。
 * @param {string} root 项目根目录（realpath）
 * @param {string} name 相对根目录的文件名
 * @returns {Promise<string | null>} 文件文本或 null
 */
async function readRunManifest(root, name) {
  const abs = join(root, name);
  let info;
  try {
    info = await stat(abs);
  } catch {
    return null;
  }
  if (!info.isFile() || info.size > MAX_RUN_MANIFEST_BYTES) return null;
  try {
    return await readFile(abs, 'utf8');
  } catch {
    return null;
  }
}

/**
 * 判断项目根目录下的相对路径是否为普通文件；存在时返回 stat 信息。
 * @param {string} root 项目根目录（realpath）
 * @param {string} rel 相对路径
 * @returns {Promise<import('node:fs').Stats | null>} stat 信息或 null
 */
async function entryFileInfo(root, rel) {
  const abs = join(root, rel);
  if (!isInside(root, abs)) return null;
  try {
    const info = await stat(abs);
    return info.isFile() ? info : null;
  } catch {
    return null;
  }
}

/**
 * 根据 lockfile 或 package.json 的 packageManager 字段判断 Node 包管理器。
 * @param {string} root 项目根目录（realpath）
 * @param {object | null} pkg package.json 解析结果
 * @returns {Promise<'npm' | 'pnpm' | 'yarn' | 'bun'>} 包管理器
 */
async function detectNodePackageManager(root, pkg) {
  const markers = [
    ['pnpm-lock.yaml', 'pnpm'],
    ['yarn.lock', 'yarn'],
    ['bun.lockb', 'bun'],
    ['bun.lock', 'bun'],
    ['package-lock.json', 'npm'],
    ['npm-shrinkwrap.json', 'npm'],
  ];
  for (const [file, manager] of markers) {
    if (await entryFileInfo(root, file)) return manager;
  }
  const declared = pkg && typeof pkg.packageManager === 'string' ? pkg.packageManager.trim().toLowerCase() : '';
  if (declared.startsWith('pnpm@')) return 'pnpm';
  if (declared.startsWith('yarn@')) return 'yarn';
  if (declared.startsWith('bun@')) return 'bun';
  if (declared.startsWith('npm@')) return 'npm';
  return 'npm';
}

/**
 * 优先使用项目内的 Maven / Gradle wrapper，不存在时回退到全局命令。
 * @param {string} root 项目根目录（realpath）
 * @param {boolean} isWin 是否为 Windows 平台
 * @param {string} base wrapper 基础名（mvnw / gradlew）
 * @param {string} fallback 全局命令（mvn / gradle）
 * @returns {Promise<string[]>} 命令前缀参数
 */
async function resolveJavaWrapper(root, isWin, base, fallback) {
  if (isWin) {
    if (await entryFileInfo(root, `${base}.cmd`)) return [`${base}.cmd`];
    if (await entryFileInfo(root, `${base}.bat`)) return [`${base}.bat`];
    return [fallback];
  }
  const info = await entryFileInfo(root, base);
  if (info) {
    if ((info.mode & 0o111) !== 0) return [`./${base}`];
    return ['sh', `./${base}`];
  }
  return [fallback];
}

/**
 * 选择运行 Python 入口的解释器：优先项目内虚拟环境，其次系统 Python。
 * @param {string} root 项目根目录（realpath）
 * @param {boolean} isWin 是否为 Windows 平台
 * @returns {Promise<string>} 解释器相对路径或命令名
 */
async function detectPythonInterpreter(root, isWin) {
  const candidates = isWin
    ? ['.venv\\Scripts\\python.exe', 'venv\\Scripts\\python.exe', 'env\\Scripts\\python.exe']
    : ['.venv/bin/python', 'venv/bin/python', 'env/bin/python'];
  for (const rel of candidates) {
    if (await entryFileInfo(root, rel)) return rel;
  }
  return isWin ? 'python' : 'python3';
}

/**
 * 自动识别项目类型与启动命令（只读，不执行）。
 * 顺序：Node/Web（package.json）→ Python 入口 → Java（Maven/Gradle）→ Go/Rust/.NET
 * → 根目录通用启动脚本（start.sh / run.sh / start.bat / run.bat）。
 * @param {string} root 项目根目录（realpath）
 * @returns {Promise<{ kind: string, label: string, command: string, argv?: string[], script?: string, shell?: string } | null>} 识别结果
 */
async function detectProjectRun(root) {
  const isWin = process.platform === 'win32';

  // 1. Node / Web 项目：读取 package.json 的 scripts，按常见启动脚本优先级选择
  const pkgText = await readRunManifest(root, 'package.json');
  if (pkgText) {
    let pkg = null;
    try {
      pkg = JSON.parse(pkgText);
    } catch {
      pkg = null;
    }
    const scripts = pkg && typeof pkg === 'object' && pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : null;
    if (scripts) {
      const scriptName = ['dev', 'start', 'serve', 'develop', 'preview'].find(
        (name) => typeof scripts[name] === 'string' && scripts[name].trim() !== '',
      );
      if (scriptName) {
        const manager = await detectNodePackageManager(root, pkg);
        const argv = [manager, 'run', scriptName];
        return { kind: 'node', label: 'Node / Web 项目', command: argv.join(' '), argv };
      }
    }
  }

  // 2. Python 项目：识别常见入口文件，优先使用项目虚拟环境的 Python
  for (const entry of ['manage.py', 'main.py', 'app.py', 'run.py']) {
    if (!(await entryFileInfo(root, entry))) continue;
    const python = await detectPythonInterpreter(root, isWin);
    const argv = entry === 'manage.py' ? [python, entry, 'runserver'] : [python, entry];
    return { kind: 'python', label: 'Python 项目', command: argv.join(' '), argv };
  }

  // 3. Java 项目：Maven（Spring Boot / exec-maven-plugin）与 Gradle（Spring Boot / application 插件）
  const pomText = await readRunManifest(root, 'pom.xml');
  if (pomText) {
    const usesSpringBoot = /spring-boot-maven-plugin|spring-boot-starter-parent/.test(pomText);
    const usesExec = /exec-maven-plugin/.test(pomText) && /<mainClass>/.test(pomText);
    if (usesSpringBoot || usesExec) {
      const base = await resolveJavaWrapper(root, isWin, 'mvnw', 'mvn');
      const goal = usesSpringBoot ? 'spring-boot:run' : 'exec:java';
      const argv = [...base, goal];
      return { kind: 'java', label: 'Java 项目（Maven）', command: argv.join(' '), argv };
    }
  }
  for (const file of ['build.gradle', 'build.gradle.kts']) {
    const text = await readRunManifest(root, file);
    if (!text) continue;
    let goal = null;
    if (/org\.springframework\.boot/.test(text)) goal = 'bootRun';
    else if (/id\s*\(?\s*['"]application['"]/.test(text) || /apply\s+plugin\s*:\s*['"]application['"]/.test(text)) goal = 'run';
    if (!goal) continue;
    const base = await resolveJavaWrapper(root, isWin, 'gradlew', 'gradle');
    const argv = [...base, goal];
    return { kind: 'java', label: 'Java 项目（Gradle）', command: argv.join(' '), argv };
  }

  // 4. Go / Rust / .NET
  if (await entryFileInfo(root, 'go.mod')) {
    return { kind: 'go', label: 'Go 项目', command: 'go run .', argv: ['go', 'run', '.'] };
  }
  if (await entryFileInfo(root, 'Cargo.toml')) {
    return { kind: 'rust', label: 'Rust 项目', command: 'cargo run', argv: ['cargo', 'run'] };
  }
  let entries = [];
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    entries = [];
  }
  if (entries.some((entry) => entry.isFile() && /\.csproj$/i.test(entry.name))) {
    return { kind: 'dotnet', label: '.NET 项目', command: 'dotnet run', argv: ['dotnet', 'run'] };
  }

  // 5. 通用兜底：项目根目录已有启动脚本
  const scripts = isWin ? ['start.bat', 'run.bat'] : ['start.sh', 'run.sh'];
  for (const name of scripts) {
    if (!(await entryFileInfo(root, name))) continue;
    return {
      kind: 'script',
      label: '项目启动脚本',
      command: name,
      script: name,
      shell: isWin ? 'bat' : 'sh',
    };
  }
  return null;
}

/**
 * 在系统终端窗口中以项目根目录为工作目录运行检测到的启动命令。
 * macOS/Linux 写入临时 .command 包装脚本；Windows 启动新 cmd 窗口。
 * @param {string} root 项目根目录（realpath）
 * @param {{ argv: string[], command: string }} detected 识别结果
 * @returns {Promise<{ status: number, body: object }>} 响应状态与响应体
 */
async function launchProjectCommand(root, detected) {
  const argv = Array.isArray(detected.argv) ? detected.argv : [];
  if (argv.length === 0) return { status: 400, body: { error: 'not_runnable' } };
  if (process.platform === 'win32') {
    /* 修改备注：2026-12-19，Mavis，Windows 下用新 cmd 窗口运行；拒绝含 cmd 元字符的路径/参数，避免命令注入 */
    if (/["%!^&|<>?\r\n\0]/.test(root)) return { status: 400, body: { error: 'unsupported_path' } };
    for (const arg of argv) {
      if (/["%!^&|<>?\r\n\0]/.test(arg)) return { status: 400, body: { error: 'unsupported_path' } };
    }
    const comspec = process.env.ComSpec || 'cmd.exe';
    let child;
    try {
      child = spawn(comspec, ['/d', '/s', '/k', argv.join(' ')], {
        cwd: root,
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
        windowsVerbatimArguments: true,
      });
    } catch {
      return { status: 500, body: { error: 'spawn_failed' } };
    }
    const spawned = await new Promise((resolveSpawn) => {
      child.once('spawn', () => resolveSpawn(true));
      child.once('error', () => resolveSpawn(false));
    });
    if (!spawned) return { status: 500, body: { error: 'spawn_failed' } };
    child.on('error', () => undefined);
    child.unref();
    return { status: 200, body: { started: true, command: detected.command } };
  }

  /* 修改备注：2026-12-19，Mavis，包装脚本改为单层登录交互 shell 执行命令并自行保留交互终端，避免命令退出后嵌套 zsh 因进程组切换被挂起 */
  // POSIX：包装脚本用用户默认登录交互 shell 执行命令（加载 nvm/conda 等 PATH 配置），结束后在同一前台进程组内保留交互终端
  const commandLine = argv.map(shQuote).join(' ');
  const wrapper = join(
    tmpdir(),
    `minimax-ide-tree-project-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.command`,
  );
  /* 修改备注：2026-12-19，Mavis，zsh 中 status 为只读特殊变量，改用 project_exit_code 保存退出码 */
  const innerCommand = `${commandLine}; project_exit_code=$?; printf '\\n[Process exited with code %s]\\n' "$project_exit_code"; exec "$project_shell" -i`;
  const wrapperScript = [
    '#!/bin/sh',
    `cd ${shQuote(root)} || exit 1`,
    'project_shell="${SHELL:-/bin/zsh}"',
    'if [ ! -x "$project_shell" ]; then project_shell=/bin/zsh; fi',
    'export project_shell',
    `exec "$project_shell" -ilc ${shQuote(innerCommand)}`,
    '',
  ].join('\n');
  try {
    await writeFile(wrapper, wrapperScript, { mode: 0o700, encoding: 'utf8' });
  } catch {
    return { status: 500, body: { error: 'spawn_failed' } };
  }
  const launched = await openTerminalWrapper(wrapper);
  if (!launched) {
    await unlink(wrapper).catch(() => undefined);
    return { status: 500, body: { error: 'no_terminal' } };
  }
  scheduleWrapperCleanup(wrapper);
  return { status: 200, body: { started: true, command: detected.command } };
}

/**
 * 执行识别到的项目启动方式：根目录启动脚本复用现有 BAT/Shell 启动逻辑，其余命令走通用终端启动。
 * @param {string} root 项目根目录（realpath）
 * @param {object} detected detectProjectRun 的返回结果
 * @returns {Promise<{ status: number, body: object }>} 响应状态与响应体
 */
async function runDetectedProject(root, detected) {
  if (detected.script) {
    const result =
      detected.shell === 'bat'
        ? await runBatFile(root, detected.script)
        : await runShellFile(root, detected.script);
    if (result.status === 200 && result.body && result.body.started) {
      return { status: 200, body: { ...result.body, started: true, command: detected.command } };
    }
    return result;
  }
  return launchProjectCommand(root, detected);
}

/**
 * 读取单个文件（只读、限量、二进制判定）。
 * @param {string} root 项目根目录（realpath）
 * @param {string} rel 相对文件路径
 * @returns {Promise<{ status: number, body: object }>} 响应状态与响应体
 */
async function readFileInfo(root, rel) {
  const parts = normalizeRel(rel);
  if (parts === null || parts.length === 0) return { status: 400, body: { error: 'invalid_path' } };
  const abs = toAbs(root, parts);
  if (!isInside(root, abs)) return { status: 403, body: { error: 'outside_root' } };

  let real;
  try {
    real = await realpath(abs);
  } catch (error) {
    const code = error && error.code;
    if (code === 'EACCES' || code === 'EPERM') return { status: 403, body: { error: 'forbidden' } };
    return { status: 404, body: { error: 'not_found' } };
  }
  if (!isInside(root, real)) return { status: 403, body: { error: 'outside_root' } };

  let info;
  try {
    info = await stat(real);
  } catch (error) {
    const code = error && error.code;
    if (code === 'EACCES' || code === 'EPERM') return { status: 403, body: { error: 'forbidden' } };
    return { status: 404, body: { error: 'not_found' } };
  }
  if (!info.isFile()) return { status: 400, body: { error: 'not_file' } };

  const name = parts[parts.length - 1];
  const size = info.size;
  const language = detectLanguage(name);
  /* 修改备注：2026-12-18，Mavis，
     仅 .bat 文件返回 runBat 能力信息，前端据此显示「运行BAT」按钮（非 bat 文件不显示） */
  const runBat = /\.bat$/i.test(name)
    ? { supported: process.platform === 'win32', platform: process.platform }
    : null;
  const runShell = detectShellScript(name)
    ? { supported: process.platform === 'darwin' || process.platform === 'linux', platform: process.platform }
    : null;
  const previewHtml = /\.html?$/i.test(name);
  const imageMime = detectImageMime(name);
  /* 修改备注：2026-12-20，Mavis，PDF/DOCX 返回结构化 document 信息供前端通过 /api/document 预览 */
  const documentKind = /\.pdf$/i.test(name) ? 'pdf' : /\.docx$/i.test(name) ? 'docx' : null;
  if (documentKind) {
    const docPath = parts.join('/');
    const mtimeMs = Math.round(info.mtimeMs);
    return {
      status: 200,
      body: {
        path: docPath,
        name,
        size,
        binary: true,
        language,
        document: {
          kind: documentKind,
          tooLarge: size > MAX_DOCUMENT_PREVIEW_BYTES,
          url: `/api/document?path=${encodeURIComponent(docPath)}&v=${mtimeMs}`,
        },
        mtimeMs,
        editable: false,
        previewHtml: false,
      },
    };
  }
  if (imageMime) {
    /* 修改备注：2026-12-18，Mavis，
       图片文件不再读取文本内容，返回结构化的 image 信息供前端通过 /api/image 预览 */
    const imagePath = parts.join('/');
    const mtimeMs = Math.round(info.mtimeMs);
    return {
      status: 200,
      body: {
        path: imagePath,
        name,
        size,
        binary: true,
        language,
        image: {
          mime: imageMime,
          tooLarge: size > MAX_IMAGE_PREVIEW_BYTES,
          url: `/api/image?path=${encodeURIComponent(imagePath)}&v=${mtimeMs}`,
        },
        mtimeMs,
        editable: false,
      },
    };
  }
  const limit = Math.min(size, MAX_FILE_BYTES);
  let buffer = Buffer.alloc(limit);
  let bytesRead = 0;
  let handle = null;
  try {
    handle = await open(real, 'r');
    if (limit > 0) {
      const result = await handle.read(buffer, 0, limit, 0);
      bytesRead = result.bytesRead;
    }
  } catch (error) {
    const code = error && error.code;
    if (code === 'EACCES' || code === 'EPERM') return { status: 403, body: { error: 'forbidden' } };
    return { status: 400, body: { error: 'unreadable' } };
  } finally {
    if (handle) await handle.close().catch(() => undefined);
  }
  buffer = buffer.subarray(0, bytesRead);
  const truncatedBytes = size > bytesRead;
  const path = parts.join('/');
  const contentHash = createHash('sha256').update(buffer).digest('hex');
  const mtimeMs = Math.round(info.mtimeMs);

  /* 修改备注：2026-12-17 20:35，Mavis，
     改用 decodeText 统一判定：UTF-8 → GB18030 → 带 BOM 的 UTF-16，不再把 GBK 编码的 .bat 判为二进制 */
  const decoded = decodeTextDetailed(buffer, truncatedBytes, name);
  if (decoded === null) {
    return {
      status: 200,
      body: { path, name, size, binary: true, language, contentHash, mtimeMs, editable: false, runBat, runShell, previewHtml: false },
    };
  }
  const text = decoded.text;

  const allLines = text.split('\n');
  let content = text;
  let truncatedLines = false;
  let lineCount = allLines.length;
  if (allLines.length > MAX_LINES) {
    content = allLines.slice(0, MAX_LINES).join('\n');
    truncatedLines = true;
    lineCount = MAX_LINES;
  }

  const truncated = truncatedBytes || truncatedLines;
  const analysis = await analyzeFileContent(root, path, content, language);
  const editable = decoded.encoding === 'utf8' && !truncated;

  return {
    status: 200,
    body: {
      path,
      name,
      size,
      binary: false,
      language,
      encoding: decoded.encoding,
      eol: text.includes('\r\n') ? 'crlf' : 'lf',
      editable,
      content,
      lineCount,
      truncated,
      truncatedBytes,
      truncatedLines,
      contentHash,
      mtimeMs,
      symbols: analysis.symbols,
      imports: analysis.imports,
      runBat,
      runShell,
      previewHtml,
    },
  };
}

/**
 * 生成内容搜索命中的单行摘要，过长时在命中位置附近截取。
 * @param {string} line 原始行
 * @param {number} index 命中位置（基于整行）
 * @param {number} needleLength 查询串长度
 * @returns {string} 摘要文本
 */
function buildSearchSnippet(line, index, needleLength) {
  const trimmed = line.trim();
  if (trimmed.length <= 240) return trimmed;
  const leading = line.length - line.trimStart().length;
  const relative = Math.max(0, index - leading);
  const start = Math.max(0, relative - 90);
  const end = Math.min(trimmed.length, relative + needleLength + 150);
  return `${start > 0 ? '…' : ''}${trimmed.slice(start, end)}${end < trimmed.length ? '…' : ''}`;
}

/**
 * 在项目根目录内搜索文件名与文本内容（只读、限量）。
 * @param {string} root 项目根目录（realpath）
 * @param {string} rawQuery 查询串
 * @param {{ includeHidden?: boolean }} [options] 选项
 * @returns {Promise<object>} 搜索结果
 */
async function searchProject(root, rawQuery, options) {
  const includeHidden = !!(options && options.includeHidden);
  const query = rawQuery.toLowerCase();
  const needleLength = query.length;
  /** @type {{ path: string, name: string }[]} */
  const files = [];
  /** @type {{ path: string, name: string, line: number, text: string }[]} */
  const matches = [];
  let truncated = false;
  let scannedFiles = 0;
  let visited = 0;
  let totalBytes = 0;
  const queue = [{ abs: root, rel: '' }];

  while (queue.length > 0) {
    const current = queue.shift();
    let dirents;
    try {
      dirents = await readdir(current.abs, { withFileTypes: true });
    } catch {
      continue;
    }
    dirents.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of dirents) {
      visited += 1;
      if (visited > MAX_SEARCH_VISITED) {
        truncated = true;
        break;
      }
      const name = ent.name;
      if (name === '.DS_Store') continue;
      if (!includeHidden && name.startsWith('.')) continue;
      if (ent.isSymbolicLink()) continue;
      const childRel = current.rel ? `${current.rel}/${name}` : name;
      if (ent.isDirectory()) {
        if (SEARCH_IGNORED_DIRS.has(name)) continue;
        queue.push({ abs: join(current.abs, name), rel: childRel });
        continue;
      }
      if (!ent.isFile()) continue;
      scannedFiles += 1;
      if (scannedFiles > MAX_SEARCH_SCAN_FILES) {
        truncated = true;
        break;
      }

      const lowerName = name.toLowerCase();
      const lowerPath = childRel.toLowerCase();
      if (lowerName.includes(query) || lowerPath.includes(query)) {
        if (files.length < MAX_SEARCH_FILES) files.push({ path: childRel, name });
        else truncated = true;
      }

      if (matches.length >= MAX_SEARCH_MATCHES) {
        truncated = true;
        continue;
      }
      if (isBinaryExtension(name)) continue;
      if (totalBytes >= MAX_SEARCH_TOTAL_BYTES) {
        truncated = true;
        break;
      }
      const absPath = join(current.abs, name);
      let info;
      try {
        info = await stat(absPath);
      } catch {
        continue;
      }
      if (!info.isFile() || info.size === 0 || info.size > MAX_SEARCH_FILE_BYTES) continue;
      const budget = Math.min(info.size, MAX_SEARCH_TOTAL_BYTES - totalBytes);
      let buffer;
      try {
        buffer = await readFile(absPath);
      } catch {
        continue;
      }
      if (buffer.length > budget) buffer = buffer.subarray(0, budget);
      totalBytes += buffer.length;
      const text = decodeText(buffer, buffer.length < info.size, name);
      if (text === null) continue;
      const lines = text.split('\n');
      let fileHits = 0;
      for (let i = 0; i < lines.length; i += 1) {
        if (matches.length >= MAX_SEARCH_MATCHES || fileHits >= MAX_MATCHES_PER_FILE) {
          truncated = true;
          break;
        }
        const line = lines[i];
        const pos = line.toLowerCase().indexOf(query);
        if (pos === -1) continue;
        matches.push({
          path: childRel,
          name,
          line: i + 1,
          text: buildSearchSnippet(line, pos, needleLength),
        });
        fileHits += 1;
      }
    }
    if (scannedFiles > MAX_SEARCH_SCAN_FILES || visited > MAX_SEARCH_VISITED) break;
  }

  files.sort((a, b) => {
    const an = a.name.toLowerCase().startsWith(query) ? 0 : a.name.toLowerCase().includes(query) ? 1 : 2;
    const bn = b.name.toLowerCase().startsWith(query) ? 0 : b.name.toLowerCase().includes(query) ? 1 : 2;
    if (an !== bn) return an - bn;
    return a.path.localeCompare(b.path);
  });

  return {
    query: rawQuery,
    files,
    matches,
    truncated,
    scannedFiles,
  };
}

// ---------- 只读 Git 视图 ----------

/**
 * 把 execFile 失败原因归类为稳定的错误码。
 * @param {object} error 错误对象
 * @returns {string} 原因码
 */
function gitFailureReason(error) {
  if (!error) return 'git_failed';
  const code = error.code;
  if (code === 'ENOENT') return 'git_unavailable';
  if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return 'too_large';
  if (error.killed) return 'timeout';
  const stderr = String(error.stderr || '');
  if (/not a git repository/i.test(stderr)) return 'not_a_repo';
  return 'git_failed';
}

/**
 * 在项目根目录内执行只读 git 命令（不经过 shell）。
 * @param {string} root 项目根目录
 * @param {string[]} args git 参数（不含 -C）
 * @returns {Promise<{ ok: boolean, stdout?: string, reason?: string }>} 执行结果
 */
async function runGit(root, args) {
  try {
    const result = await execFileAsync(
      'git',
      ['-C', root, '--no-pager', '-c', 'core.quotepath=false', ...args],
      { encoding: 'utf8', maxBuffer: MAX_GIT_OUTPUT_BYTES, timeout: 10000, windowsHide: true },
    );
    return { ok: true, stdout: String(result.stdout || '') };
  } catch (error) {
    return { ok: false, reason: gitFailureReason(error) };
  }
}

/**
 * 检查根目录是否位于一个 Git 工作区中，并计算相对仓库顶层的路径前缀。
 * @param {string} root 项目根目录（realpath）
 * @returns {Promise<{ ok: boolean, reason?: string, prefix?: string }>} 检查结果
 */
async function checkGitRepo(root) {
  const result = await runGit(root, ['rev-parse', '--is-inside-work-tree', '--show-toplevel']);
  if (!result.ok) return { ok: false, reason: result.reason };
  const lines = result.stdout.trim().split('\n');
  if (lines[0] !== 'true' || !lines[1]) return { ok: false, reason: 'not_a_repo' };
  let repoRoot;
  try {
    repoRoot = await realpath(lines[1]);
  } catch {
    repoRoot = resolve(lines[1]);
  }
  let rootReal = root;
  try {
    rootReal = await realpath(root);
  } catch {
    // 使用传入的根目录
  }
  if (!isInside(repoRoot, rootReal)) return { ok: false, reason: 'not_a_repo' };
  const prefix = relative(repoRoot, rootReal).split('\\').join('/');
  return { ok: true, prefix };
}

/**
 * 把 git 输出的（相对仓库顶层的）路径转换为相对项目根目录的路径；不在根目录内时返回 null。
 * @param {string} prefix 根目录相对仓库顶层的路径前缀
 * @param {string} repoPath git 输出的路径
 * @returns {string | null} 相对根目录的路径
 */
function stripRepoPrefix(prefix, repoPath) {
  const normalized = repoPath.split('\\').join('/');
  if (!prefix) return normalized;
  if (normalized === prefix) return '';
  if (normalized.startsWith(`${prefix}/`)) return normalized.slice(prefix.length + 1);
  return null;
}

/**
 * 读取 Git 工作区状态（只读）。
 * @param {string} root 项目根目录（realpath）
 * @returns {Promise<object>} 状态响应体
 */
async function getGitStatus(root) {
  const repo = await checkGitRepo(root);
  if (!repo.ok) return { available: false, reason: repo.reason };

  let branch = '';
  const branchResult = await runGit(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (branchResult.ok) branch = branchResult.stdout.trim();
  else if (branchResult.reason === 'not_a_repo') return { available: false, reason: 'not_a_repo' };
  else if (branchResult.reason === 'git_unavailable') return { available: false, reason: 'git_unavailable' };

  const statusResult = await runGit(root, [
    'status',
    '--porcelain=v1',
    '-z',
    '--untracked-files=all',
    '--',
    '.',
  ]);
  if (!statusResult.ok) return { available: false, reason: statusResult.reason };

  const tokens = statusResult.stdout.split('\0');
  const files = [];
  let truncated = false;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token || token.length < 4) continue;
    const xy = token.slice(0, 2);
    const repoPath = token.slice(3);
    let repoOrigPath = null;
    if (xy[0] === 'R' || xy[0] === 'C' || xy[1] === 'R' || xy[1] === 'C') {
      repoOrigPath = tokens[i + 1] ?? null;
      i += 1;
    }
    if (xy === '!!') continue;
    const relPath = stripRepoPrefix(repo.prefix, repoPath);
    if (!relPath) continue;
    let origPath = null;
    if (repoOrigPath) {
      const stripped = stripRepoPrefix(repo.prefix, repoOrigPath);
      if (stripped) origPath = stripped;
    }
    if (files.length >= MAX_GIT_STATUS_FILES) {
      truncated = true;
      break;
    }
    const untracked = xy === '??';
    const conflict = xy.includes('U') || xy === 'AA' || xy === 'DD';
    const staged = !untracked && !conflict && xy[0] !== ' ';
    const unstaged = !untracked && !conflict && xy[1] !== ' ';
    let status = 'modified';
    if (untracked) status = 'untracked';
    else if (conflict) status = 'conflict';
    else if (xy[0] === 'A' || xy[1] === 'A') status = 'added';
    else if (xy[0] === 'R' || xy[1] === 'R') status = 'renamed';
    else if (xy[0] === 'D' || xy[1] === 'D') status = 'deleted';
    const entry = { path: relPath, status, xy, staged, unstaged, untracked };
    if (origPath) entry.origPath = origPath;
    files.push(entry);
  }

  return {
    available: true,
    branch,
    files,
    truncated,
  };
}

/**
 * 为未跟踪文件合成 unified diff（受限读取、跳过二进制与超大文件）。
 * @param {string} root 项目根目录（realpath）
 * @param {string[]} parts 相对路径段
 * @param {string} relPath 相对路径
 * @returns {Promise<{ status: number, body: object }>} 响应
 */
async function synthesizeUntrackedDiff(root, parts, relPath) {
  const abs = toAbs(root, parts);
  if (!isInside(root, abs)) return { status: 403, body: { error: 'outside_root' } };
  let real;
  try {
    real = await realpath(abs);
  } catch (error) {
    const code = error && error.code;
    if (code === 'EACCES' || code === 'EPERM') return { status: 403, body: { error: 'forbidden' } };
    return { status: 404, body: { error: 'not_found' } };
  }
  if (!isInside(root, real)) return { status: 403, body: { error: 'outside_root' } };
  let info;
  try {
    info = await stat(real);
  } catch {
    return { status: 404, body: { error: 'not_found' } };
  }
  if (!info.isFile()) return { status: 400, body: { error: 'not_file' } };
  const base = { available: true, path: relPath, staged: false, untracked: true };
  if (info.size > MAX_DIFF_FILE_BYTES) {
    return {
      status: 200,
      body: { ...base, diff: '', additions: 0, deletions: 0, truncated: true, binary: false, tooLarge: true },
    };
  }
  let buffer;
  try {
    buffer = await readFile(real);
  } catch {
    return { status: 400, body: { error: 'unreadable' } };
  }
  const name = parts[parts.length - 1];
  const decoded = decodeTextDetailed(buffer, false, name);
  if (!decoded) {
    return {
      status: 200,
      body: { ...base, diff: '', additions: 0, deletions: 0, truncated: false, binary: true },
    };
  }
  const lines = decoded.text.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  let truncated = false;
  let usedLines = lines;
  if (usedLines.length > MAX_DIFF_LINES - 6) {
    usedLines = usedLines.slice(0, MAX_DIFF_LINES - 6);
    truncated = true;
  }
  const header = [
    `diff --git a/${relPath} b/${relPath}`,
    'new file mode 100644',
    '--- /dev/null',
    `+++ b/${relPath}`,
  ];
  if (usedLines.length > 0) header.push(`@@ -0,0 +1,${usedLines.length} @@`);
  const bodyLines = usedLines.map((line) => `+${line}`);
  const diff = [...header, ...bodyLines].join('\n');
  return {
    status: 200,
    body: {
      ...base,
      diff,
      additions: usedLines.length,
      deletions: 0,
      truncated,
      binary: false,
    },
  };
}

/**
 * 读取单个文件的 Git diff（只读）。
 * @param {string} root 项目根目录（realpath）
 * @param {unknown} rawPath 相对路径
 * @param {{ staged?: boolean, untracked?: boolean }} [options] 选项
 * @returns {Promise<{ status: number, body: object }>} 响应
 */
async function getGitDiff(root, rawPath, options) {
  const untracked = !!(options && options.untracked);
  const staged = !!(options && options.staged);
  const parts = normalizeRel(rawPath);
  if (parts === null || parts.length === 0) return { status: 400, body: { error: 'invalid_path' } };
  if (parts[0].startsWith(':')) return { status: 400, body: { error: 'invalid_path' } };
  const relPath = parts.join('/');

  const repo = await checkGitRepo(root);
  if (!repo.ok) return { status: 200, body: { available: false, reason: repo.reason } };

  if (untracked) return synthesizeUntrackedDiff(root, parts, relPath);

  const args = ['diff', '--no-color', '--no-ext-diff', '--unified=3'];
  if (staged) args.push('--cached');
  args.push('--', relPath);
  const result = await runGit(root, args);
  if (!result.ok) {
    if (result.reason === 'too_large') {
      return {
        status: 200,
        body: {
          available: true,
          path: relPath,
          staged,
          untracked: false,
          diff: '',
          additions: 0,
          deletions: 0,
          truncated: true,
          binary: false,
          tooLarge: true,
        },
      };
    }
    if (result.reason === 'not_a_repo' || result.reason === 'git_unavailable') {
      return { status: 200, body: { available: false, reason: result.reason } };
    }
    return {
      status: 200,
      body: {
        available: true,
        path: relPath,
        staged,
        untracked: false,
        diff: '',
        additions: 0,
        deletions: 0,
        truncated: false,
        binary: false,
        error: 'git_failed',
      },
    };
  }

  let diff = result.stdout;
  let truncated = false;
  const rawLines = diff.split('\n');
  if (rawLines.length > MAX_DIFF_LINES) {
    diff = rawLines.slice(0, MAX_DIFF_LINES).join('\n');
    truncated = true;
  } else {
    diff = rawLines.join('\n');
  }
  let additions = 0;
  let deletions = 0;
  let binary = false;
  for (const line of rawLines) {
    if (/^Binary files .* differ$/.test(line) || line === 'GIT binary patch') binary = true;
    if (line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('+')) additions += 1;
    else if (line.startsWith('-')) deletions += 1;
  }
  return {
    status: 200,
    body: {
      available: true,
      path: relPath,
      staged,
      untracked: false,
      diff,
      additions,
      deletions,
      truncated,
      binary,
    },
  };
}

// ---------- AI 会话状态持久化 ----------

/** 单条持久化 AI 消息的文本长度上限。 */
const MAX_AI_MESSAGE_CHARS = 20000;

/**
 * 清理并限制待持久化的 AI 消息列表。
 * @param {unknown} rawMessages 原始消息数组
 * @returns {{ role: string, text: string, error?: boolean, tools?: string[] }[]} 清理后的消息
 */
function normalizeAiMessages(rawMessages) {
  if (!Array.isArray(rawMessages)) return [];
  const out = [];
  for (const item of rawMessages.slice(-MAX_AI_MESSAGES)) {
    if (!item || typeof item !== 'object') continue;
    const role = item.role === 'user' ? 'user' : item.role === 'assistant' ? 'assistant' : null;
    if (!role || typeof item.text !== 'string') continue;
    let text = item.text;
    if (text.length > MAX_AI_MESSAGE_CHARS) text = `${text.slice(0, MAX_AI_MESSAGE_CHARS)}\n…`;
    /** @type {{ role: string, text: string, error?: boolean, tools?: string[] }} */
    const msg = { role, text };
    if (item.error === true) msg.error = true;
    if (Array.isArray(item.tools)) {
      const tools = [];
      for (const tool of item.tools) {
        if (typeof tool !== 'string' || !tool) continue;
        tools.push(tool.length > 300 ? `${tool.slice(0, 300)}…` : tool);
        if (tools.length >= 50) break;
      }
      if (tools.length > 0) msg.tools = tools;
    }
    out.push(msg);
  }
  return out;
}

/**
 * 从 Host/Origin 的 authority 中提取主机名（去掉端口与 IPv6 方括号）。
 * @param {string} authority 主机头或 URL host
 * @returns {string} 小写主机名
 */
function hostnameOfAuthority(authority) {
  const value = String(authority || '').trim().toLowerCase();
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    return end === -1 ? value : value.slice(1, end);
  }
  const colon = value.lastIndexOf(':');
  return colon === -1 ? value : value.slice(0, colon);
}

/**
 * Host / Origin 防御性校验：只接受本机回环地址与当前监听端口。
 * 非回环 Host 一律拒绝；Origin 仅在存在时校验（同源 GET 请求通常不带 Origin）。
 * @param {object} request HTTP 请求
 * @param {number} port 当前监听端口
 * @returns {boolean} 是否允许继续处理
 */
function requestSourceAllowed(request, port) {
  const host = request.headers.host;
  if (typeof host === 'string' && host.trim() !== '') {
    let parsed;
    try {
      parsed = new URL(`http://${host.trim()}`);
    } catch {
      return false;
    }
    if (!LOOPBACK_HOSTNAMES.has(hostnameOfAuthority(parsed.host))) return false;
    const hostPort = parsed.port ? Number(parsed.port) : 80;
    if (hostPort !== port) return false;
  }
  const origin = request.headers.origin;
  if (typeof origin === 'string' && origin.trim() !== '') {
    let parsed;
    try {
      parsed = new URL(origin.trim());
    } catch {
      return false;
    }
    if (parsed.protocol !== 'http:') return false;
    if (!LOOPBACK_HOSTNAMES.has(hostnameOfAuthority(parsed.host))) return false;
    const originPort = parsed.port ? Number(parsed.port) : 80;
    if (originPort !== port) return false;
  }
  return true;
}

/**
 * 发送 JSON 响应。
 * @param {object} response HTTP 响应
 * @param {number} status 状态码
 * @param {object} body 响应体
 */
function sendJson(response, status, body) {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(payload);
}

/**
 * 规范化界面缩放比例：限制范围并保留两位小数。
 * @param {unknown} value 输入值
 * @returns {number} 规范化后的缩放比例
 */
function normalizeUiScale(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_UI_SCALE;
  const rounded = Math.round(value * 100) / 100;
  return Math.min(MAX_UI_SCALE, Math.max(MIN_UI_SCALE, rounded));
}

/**
 * 清洗路径数组：仅保留合法相对路径、去重并截断到上限。
 * @param {unknown} value 输入值
 * @param {number} limit 数量上限
 * @returns {string[]} 清洗后的路径数组
 */
function sanitizePathList(value, limit) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const cleaned = [];
  for (const item of value) {
    if (typeof item !== 'string' || item.length > 1024) continue;
    const parts = normalizeRel(item);
    if (parts === null || parts.length === 0) continue;
    const normalized = parts.join('/');
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    cleaned.push(normalized);
    if (cleaned.length >= limit) break;
  }
  return cleaned;
}

/**
 * 读取并解析 JSON 请求体（带大小上限）。
 * @param {object} request HTTP 请求
 * @param {number} [maxBytes] 请求体大小上限
 * @returns {Promise<object>} 解析后的 JSON 对象
 */
function readJsonBody(request, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolveBody, rejectBody) => {
    let size = 0;
    const chunks = [];
    let settled = false;
    const fail = (code) => {
      if (settled) return;
      settled = true;
      rejectBody(Object.assign(new Error(code), { code }));
    };
    request.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > maxBytes) {
        fail('too_large');
        chunks.length = 0;
        request.resume();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (settled) return;
      settled = true;
      const text = Buffer.concat(chunks).toString('utf8');
      if (text.trim() === '') {
        resolveBody({});
        return;
      }
      try {
        const parsed = JSON.parse(text);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          rejectBody(Object.assign(new Error('invalid_body'), { code: 'invalid_body' }));
          return;
        }
        resolveBody(parsed);
      } catch {
        rejectBody(Object.assign(new Error('invalid_json'), { code: 'invalid_json' }));
      }
    });
    request.on('error', () => fail('request_error'));
  });
}

/**
 * 启动 Mini App 的 HTTP 服务。
 * @param {object} context Mini App 注入上下文
 * @returns {Promise<{ dispose: () => Promise<void> }>} 生命周期对象
 */
export async function start(context) {
  const clientDir = join(context.pluginRoot, 'miniapp', 'client');
  const assetSpecs = new Map([
    ['/dashboard', { file: join(clientDir, 'index.html'), type: 'text/html; charset=utf-8' }],
    ['/assets/app.css', { file: join(clientDir, 'app.css'), type: 'text/css; charset=utf-8' }],
    /* 修改备注：2026-12-19，Mavis，新增 Markdown 导出模块静态资源 /assets/export.js */
    ['/assets/export.js', { file: join(clientDir, 'export.js'), type: 'text/javascript; charset=utf-8' }],
    /* 修改备注：2026-12-24，Mavis，新增 Markdown 渲染预览模块静态资源 /assets/markdown-preview.js */
    ['/assets/markdown-preview.js', { file: join(clientDir, 'markdown-preview.js'), type: 'text/javascript; charset=utf-8' }],
    ['/assets/er-diagram.js', { file: join(clientDir, 'er-diagram.js'), type: 'text/javascript; charset=utf-8' }],
    /* 修改备注：2026-12-19，Mavis，新增代码调用层次图模块静态资源 /assets/call-graph.js */
    ['/assets/call-graph.js', { file: join(clientDir, 'call-graph.js'), type: 'text/javascript; charset=utf-8' }],
    /* 修改备注：2026-12-24，Mavis，新增标签页与命令面板模块静态资源 */
    ['/assets/tabs.js', { file: join(clientDir, 'tabs.js'), type: 'text/javascript; charset=utf-8' }],
    ['/assets/command-palette.js', { file: join(clientDir, 'command-palette.js'), type: 'text/javascript; charset=utf-8' }],
    /* 修改备注：2026-12-24，Mavis，新增调用流方框点击预览工具静态资源 /assets/call-flow-preview.js */
    ['/assets/call-flow-preview.js', { file: join(clientDir, 'call-flow-preview.js'), type: 'text/javascript; charset=utf-8' }],
    ['/assets/app.js', { file: join(clientDir, 'app.js'), type: 'text/javascript; charset=utf-8' }],
  ]);
  const assets = new Map();
  for (const [route, spec] of assetSpecs) {
    assets.set(route, { body: await readFile(spec.file), type: spec.type });
  }

  const stateFile = join(context.dataDir, 'state.json');
  /** @type {{ root: string | null, expanded: string[], selectedFile: string | null, showHidden: boolean, uiScale: number, openTabs: string[], recentFiles: string[] }} */
  const state = {
    root: null,
    expanded: [],
    selectedFile: null,
    showHidden: false,
    uiScale: DEFAULT_UI_SCALE,
    openTabs: [],
    recentFiles: [],
  };
  /** 调用图结果缓存：键为项目根目录 realpath，值为最近一次分析结果。 */
  const callGraphCache = new Map();
  try {
    const raw = JSON.parse(await readFile(stateFile, 'utf8'));
    if (raw && typeof raw === 'object') {
      if (typeof raw.root === 'string') state.root = raw.root;
      if (Array.isArray(raw.expanded)) {
        state.expanded = raw.expanded
          .filter((item) => typeof item === 'string' && normalizeRel(item) !== null)
          .slice(0, MAX_EXPANDED_PATHS);
      }
      if (typeof raw.selectedFile === 'string') state.selectedFile = raw.selectedFile;
      if (typeof raw.showHidden === 'boolean') state.showHidden = raw.showHidden;
      state.uiScale = normalizeUiScale(raw.uiScale);
      state.openTabs = sanitizePathList(raw.openTabs, MAX_OPEN_TABS);
      state.recentFiles = sanitizePathList(raw.recentFiles, MAX_RECENT_FILES);
    }
  } catch {
    // 状态文件不存在或损坏：用默认值开始
  }

  let rootReal = state.root && isAbsolute(state.root) ? state.root : null;
  let writeChain = Promise.resolve();

  const aiStateFile = join(context.dataDir, 'ai-state.json');
  /** @type {{ sessionId: string | null, messages: { role: string, text: string, error?: boolean, tools?: string[] }[] }} */
  let aiState = { sessionId: null, messages: [] };
  try {
    const raw = JSON.parse(await readFile(aiStateFile, 'utf8'));
    if (raw && typeof raw === 'object') {
      if (typeof raw.sessionId === 'string' && raw.sessionId.trim() && raw.sessionId.length <= 200) {
        aiState.sessionId = raw.sessionId.trim();
      }
      aiState.messages = normalizeAiMessages(raw.messages);
    }
  } catch {
    // AI 状态文件不存在或损坏：从空状态开始
  }
  let aiWriteChain = Promise.resolve();

  const preferencesFile = join(context.dataDir, 'preferences.json');
  /** @type {{ allowFileWrites: boolean, allowScriptExecution: boolean, allowCustomRoot: boolean, allowExportSave: boolean }} */
  const preferences = { ...DEFAULT_PREFERENCES };
  try {
    const raw = JSON.parse(await readFile(preferencesFile, 'utf8'));
    if (raw && typeof raw === 'object') {
      for (const key of PREFERENCE_KEYS) {
        if (typeof raw[key] === 'boolean') preferences[key] = raw[key];
      }
    }
  } catch {
    // 权限配置文件不存在或损坏：保持默认的只读模式（所有开关关闭）
  }
  let preferencesWriteChain = Promise.resolve();

  /**
   * 对本地操作权限开关的公开视图。
   * @returns {{ allowFileWrites: boolean, allowScriptExecution: boolean, allowCustomRoot: boolean, allowExportSave: boolean }} 权限开关
   */
  function publicPreferences() {
    return { ...preferences };
  }

  /**
   * 原子写入权限配置文件（临时文件 + rename）。
   * @returns {Promise<void>} 写入完成
   */
  function persistPreferences() {
    const snapshot = JSON.stringify({ ...preferences, updatedAt: Date.now() }, null, 2);
    preferencesWriteChain = preferencesWriteChain
      .then(async () => {
        const tmp = `${preferencesFile}.tmp`;
        await writeFile(tmp, snapshot, 'utf8');
        await rename(tmp, preferencesFile);
      })
      .catch((error) => {
        context.logger.warn('miniapp.preferences.persist_failed', {
          message: String(error && error.code ? error.code : error),
        });
      });
    return preferencesWriteChain;
  }

  /**
   * 对当前 AI 会话状态的公开视图。
   * @returns {{ sessionId: string | null, messages: object[] }} 可返回给页面的 AI 状态
   */
  function publicAiState() {
    return { sessionId: aiState.sessionId, messages: aiState.messages.slice() };
  }

  /**
   * 原子写入 AI 会话状态（临时文件 + rename）。
   * @returns {Promise<void>} 写入完成
   */
  function persistAiState() {
    const snapshot = JSON.stringify(
      { sessionId: aiState.sessionId, messages: aiState.messages, updatedAt: Date.now() },
      null,
      2,
    );
    aiWriteChain = aiWriteChain
      .then(async () => {
        const tmp = `${aiStateFile}.tmp`;
        await writeFile(tmp, snapshot, 'utf8');
        await rename(tmp, aiStateFile);
      })
      .catch((error) => {
        context.logger.warn('miniapp.ai_state.persist_failed', {
          message: String(error && error.code ? error.code : error),
        });
      });
    return aiWriteChain;
  }

  /**
   * 原子写入状态文件（临时文件 + rename）。
   * @returns {Promise<void>} 写入完成
   */
  function persistState() {
    const snapshot = JSON.stringify(state, null, 2);
    writeChain = writeChain
      .then(async () => {
        const tmp = `${stateFile}.tmp`;
        await writeFile(tmp, snapshot, 'utf8');
        await rename(tmp, stateFile);
      })
      .catch((error) => {
        context.logger.warn('miniapp.state.persist_failed', {
          message: String(error && error.code ? error.code : error),
        });
      });
    return writeChain;
  }

  /**
   * 校验已保存的根目录是否仍然有效，失效则清空。
   * @returns {Promise<string | null>} 有效的根目录（realpath）
   */
  async function ensureRoot() {
    if (!rootReal) return null;
    try {
      const info = await stat(rootReal);
      if (!info.isDirectory()) rootReal = null;
    } catch {
      rootReal = null;
    }
    return rootReal;
  }

  /**
   * 校验并返回可用的目录绝对路径。
   * @param {unknown} candidate 候选路径
   * @returns {Promise<{ root?: string, error?: string }>} 校验结果
   */
  async function validateRoot(candidate) {
    if (typeof candidate !== 'string' || candidate.trim() === '') return { error: 'invalid_path' };
    const trimmed = candidate.trim();
    if (!isAbsolute(trimmed)) return { error: 'not_absolute' };
    try {
      const real = await realpath(trimmed);
      const info = await stat(real);
      if (!info.isDirectory()) return { error: 'not_directory' };
      return { root: real };
    } catch (error) {
      const code = error && error.code;
      if (code === 'EACCES' || code === 'EPERM') return { error: 'forbidden' };
      return { error: 'not_found' };
    }
  }

  /**
   * 判断候选目录是否为指定会话的工作目录。
   * 默认只读模式下只允许打开当前会话的项目目录，避免切换到本机任意目录。
   * @param {unknown} sessionId 会话 ID（由页面从当前会话取得）
   * @param {string} candidateReal 候选目录的 realpath
   * @returns {Promise<boolean>} 是否为该会话的工作目录
   */
  async function isSessionWorkspace(sessionId, candidateReal) {
    if (typeof sessionId !== 'string' || sessionId.trim() === '') return false;
    if (!context.session || typeof context.session.get !== 'function') return false;
    try {
      const session = await context.session.get(sessionId.trim());
      if (!session || session.isDefaultWorkspace) return false;
      if (typeof session.workspaceDir !== 'string' || session.workspaceDir === '') return false;
      const real = await realpath(session.workspaceDir);
      return real === candidateReal;
    } catch {
      return false;
    }
  }

  /**
   * 对当前状态的公开视图。
   * @returns {object} 可返回给页面的状态
   */
  function publicState() {
    if (!rootReal) {
      return {
        root: null,
        expanded: [],
        selectedFile: null,
        showHidden: state.showHidden,
        uiScale: state.uiScale,
        openTabs: state.openTabs.slice(),
        recentFiles: state.recentFiles.slice(),
      };
    }
    return {
      root: rootReal,
      expanded: state.expanded.slice(),
      selectedFile: state.selectedFile,
      showHidden: state.showHidden,
      uiScale: state.uiScale,
      openTabs: state.openTabs.slice(),
      recentFiles: state.recentFiles.slice(),
    };
  }

  /**
   * 提供 HTML 预览页面及其相对静态资源（只读、限定项目根目录内）。
   * HTML 响应附带 CSP：禁止网络请求与表单提交，配合前端沙箱 iframe 隔离编辑器接口。
   * @param {object} request HTTP 请求
   * @param {object} response HTTP 响应
   * @param {string} pathname 请求路径（/preview/...）
   * @returns {Promise<void>} 处理完成
   */
  async function handlePreviewRequest(request, response, pathname) {
    const root = await ensureRoot();
    if (!root) {
      sendJson(response, 409, { error: 'no_root' });
      return;
    }
    let decoded;
    try {
      decoded = decodeURIComponent(pathname.slice('/preview/'.length));
    } catch {
      sendJson(response, 400, { error: 'invalid_path' });
      return;
    }
    const parts = normalizeRel(decoded);
    if (parts === null || parts.length === 0) {
      sendJson(response, 400, { error: 'invalid_path' });
      return;
    }
    const abs = toAbs(root, parts);
    if (!isInside(root, abs)) {
      sendJson(response, 403, { error: 'outside_root' });
      return;
    }
    let real;
    try {
      real = await realpath(abs);
    } catch (error) {
      const code = error && error.code;
      if (code === 'EACCES' || code === 'EPERM') sendJson(response, 403, { error: 'forbidden' });
      else sendJson(response, 404, { error: 'not_found' });
      return;
    }
    if (!isInside(root, real)) {
      sendJson(response, 403, { error: 'outside_root' });
      return;
    }
    let info;
    try {
      info = await stat(real);
    } catch (error) {
      const code = error && error.code;
      if (code === 'EACCES' || code === 'EPERM') sendJson(response, 403, { error: 'forbidden' });
      else sendJson(response, 404, { error: 'not_found' });
      return;
    }
    if (!info.isFile()) {
      sendJson(response, 400, { error: 'not_file' });
      return;
    }
    if (info.size > MAX_PREVIEW_ASSET_BYTES) {
      sendJson(response, 413, { error: 'too_large' });
      return;
    }
    let buffer;
    try {
      buffer = await readFile(real);
    } catch (error) {
      const code = error && error.code;
      if (code === 'EACCES' || code === 'EPERM') sendJson(response, 403, { error: 'forbidden' });
      else sendJson(response, 400, { error: 'unreadable' });
      return;
    }
    const name = parts[parts.length - 1];
    const lower = name.toLowerCase();
    const dot = lower.lastIndexOf('.');
    const ext = dot > 0 ? lower.slice(dot + 1) : '';
    const isHtml = ext === 'html' || ext === 'htm';
    const type = PREVIEW_MIME_BY_EXT[ext] || 'application/octet-stream';
    const headers = {
      'content-type': type,
      'content-length': buffer.length,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    };
    if (isHtml) {
      const rawHost = request.headers.host || '';
      const host = /^[a-z0-9.\-]+(:\d+)?$/i.test(rawHost) ? rawHost : '127.0.0.1';
      const origin = `http://${host}`;
      headers['content-security-policy'] = [
        `default-src ${origin} data: blob: https: http:`,
        `script-src ${origin} 'unsafe-inline' 'unsafe-eval' data: blob: https: http:`,
        `style-src ${origin} 'unsafe-inline' data: blob: https: http:`,
        `img-src ${origin} data: blob: https: http:`,
        `font-src ${origin} data: blob: https: http:`,
        `media-src ${origin} data: blob: https: http:`,
        `frame-src ${origin} data: blob: https: http:`,
        `connect-src 'none'`,
        `form-action 'none'`,
        `object-src 'none'`,
        `base-uri ${origin}`,
      ].join('; ');
    }
    response.writeHead(200, headers);
    response.end(buffer);
  }

  /**
   * 处理 /api/* 路由。
   * @param {object} request HTTP 请求
   * @param {object} response HTTP 响应
   * @param {URL} url 解析后的 URL
   * @returns {Promise<void>} 处理完成
   */
  async function handleApi(request, response, url) {
    const pathname = url.pathname;
    const method = request.method ?? 'GET';

    if (!requestSourceAllowed(request, context.listen.port)) {
      sendJson(response, 403, { error: 'forbidden_origin' });
      return;
    }

    if (method === 'GET' && pathname === '/api/preferences') {
      sendJson(response, 200, publicPreferences());
      return;
    }

    if (method === 'POST' && pathname === '/api/preferences') {
      let body;
      try {
        body = await readJsonBody(request);
      } catch (error) {
        sendJson(response, 400, { error: error.code ?? 'invalid_body' });
        return;
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        sendJson(response, 400, { error: 'invalid_preferences' });
        return;
      }
      const keys = Object.keys(body);
      if (keys.length === 0 || keys.some((key) => !PREFERENCE_KEYS.includes(key) || typeof body[key] !== 'boolean')) {
        sendJson(response, 400, { error: 'invalid_preferences' });
        return;
      }
      for (const key of keys) preferences[key] = body[key];
      await persistPreferences();
      sendJson(response, 200, publicPreferences());
      return;
    }

    if (method === 'GET' && pathname === '/api/state') {
      await ensureRoot();
      sendJson(response, 200, publicState());
      return;
    }

    if (method === 'POST' && pathname === '/api/state') {
      let body;
      try {
        body = await readJsonBody(request);
      } catch (error) {
        sendJson(response, 400, { error: error.code ?? 'invalid_body' });
        return;
      }
      await ensureRoot();
      if (Array.isArray(body.expanded)) {
        const seen = new Set();
        const cleaned = [];
        for (const item of body.expanded) {
          if (typeof item !== 'string' || item.length > 1024) continue;
          if (normalizeRel(item) === null) continue;
          const normalized = normalizeRel(item).join('/');
          if (!normalized || seen.has(normalized)) continue;
          seen.add(normalized);
          cleaned.push(normalized);
          if (cleaned.length >= MAX_EXPANDED_PATHS) break;
        }
        state.expanded = cleaned;
      }
      if (body.selectedFile === null) {
        state.selectedFile = null;
      } else if (typeof body.selectedFile === 'string' && body.selectedFile.length <= 1024) {
        const parts = normalizeRel(body.selectedFile);
        if (parts && parts.length > 0) state.selectedFile = parts.join('/');
      }
      if (typeof body.showHidden === 'boolean') state.showHidden = body.showHidden;
      if (typeof body.uiScale === 'number' && Number.isFinite(body.uiScale)) {
        state.uiScale = normalizeUiScale(body.uiScale);
      }
      if (body.openTabs !== undefined) state.openTabs = sanitizePathList(body.openTabs, MAX_OPEN_TABS);
      if (body.recentFiles !== undefined) state.recentFiles = sanitizePathList(body.recentFiles, MAX_RECENT_FILES);
      state.root = rootReal;
      await persistState();
      sendJson(response, 200, publicState());
      return;
    }

    if (method === 'GET' && pathname === '/api/root') {
      const root = await ensureRoot();
      sendJson(response, 200, { root });
      return;
    }

    if (method === 'POST' && pathname === '/api/root') {
      let body;
      try {
        body = await readJsonBody(request);
      } catch (error) {
        sendJson(response, 400, { error: error.code ?? 'invalid_body' });
        return;
      }
      const result = await validateRoot(body.path);
      if (!result.root) {
        sendJson(response, 400, { error: result.error ?? 'invalid_path' });
        return;
      }
      if (!preferences.allowCustomRoot && !(await isSessionWorkspace(body.sessionId, result.root))) {
        sendJson(response, 403, { error: 'custom_root_disabled' });
        return;
      }
      if (state.root !== result.root) {
        state.expanded = [];
        state.selectedFile = null;
        /* 修改备注：2026-12-24，Mavis，切换项目目录后清空已打开标签与最近文件，避免残留旧项目路径 */
        state.openTabs = [];
        state.recentFiles = [];
        if (aiState.sessionId || aiState.messages.length > 0) {
          aiState = { sessionId: null, messages: [] };
          await persistAiState();
        }
      }
      rootReal = result.root;
      state.root = result.root;
      await persistState();
      sendJson(response, 200, { ...publicState(), name: basename(result.root) });
      return;
    }

    if (method === 'GET' && pathname === '/api/dirs') {
      if (!preferences.allowCustomRoot) {
        sendJson(response, 403, { error: 'custom_root_disabled' });
        return;
      }
      const requested = url.searchParams.get('path') ?? '';
      let start = requested;
      if (!start) {
        const root = await ensureRoot();
        start = root || homedir();
      }
      const result = await listDirectories(start);
      sendJson(response, result.status, result.body);
      return;
    }

    if (method === 'GET' && pathname === '/api/tree') {
      const root = await ensureRoot();
      if (!root) {
        sendJson(response, 409, { error: 'no_root' });
        return;
      }
      const dir = url.searchParams.get('dir') ?? '';
      const result = await listDir(root, dir);
      sendJson(response, result.status, result.body);
      return;
    }

    /* 修改备注：2026-12-24，Mavis，新增只读文件清单接口，供命令面板跳转使用 */
    if (method === 'GET' && pathname === '/api/files') {
      const root = await ensureRoot();
      if (!root) {
        sendJson(response, 409, { error: 'no_root' });
        return;
      }
      const includeHidden = url.searchParams.get('hidden') === '1';
      const result = await listProjectFiles(root, { includeHidden, limit: MAX_FILE_INDEX });
      sendJson(response, 200, result);
      return;
    }

    if (method === 'GET' && pathname === '/api/file') {
      const root = await ensureRoot();
      if (!root) {
        sendJson(response, 409, { error: 'no_root' });
        return;
      }
      const filePath = url.searchParams.get('path') ?? '';
      const result = await readFileInfo(root, filePath);
      sendJson(response, result.status, result.body);
      return;
    }

    if (method === 'GET' && pathname === '/api/image') {
      const root = await ensureRoot();
      if (!root) {
        sendJson(response, 409, { error: 'no_root' });
        return;
      }
      const filePath = url.searchParams.get('path') ?? '';
      const result = await readImageFile(root, filePath);
      if (result.status !== 200) {
        sendJson(response, result.status, { error: result.error ?? 'unreadable' });
        return;
      }
      response.writeHead(200, {
        'content-type': result.mime,
        'content-length': result.buffer.length,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      });
      response.end(result.buffer);
      return;
    }

    /* 修改备注：2026-12-20，Mavis，新增只读文档预览：PDF 输出 application/pdf，DOCX 输出解析后的 HTML 片段 */
    if (method === 'GET' && pathname === '/api/document') {
      const root = await ensureRoot();
      if (!root) {
        sendJson(response, 409, { error: 'no_root' });
        return;
      }
      const filePath = url.searchParams.get('path') ?? '';
      const result = await readDocumentFile(root, filePath);
      if (result.status !== 200) {
        sendJson(response, result.status, { error: result.error ?? 'unreadable' });
        return;
      }
      if (result.kind === 'pdf') {
        response.writeHead(200, {
          'content-type': result.mime,
          'content-length': result.buffer.length,
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          'content-security-policy': "default-src 'none'; sandbox",
        });
        response.end(result.buffer);
        return;
      }
      sendJson(response, 200, { kind: 'docx', html: result.html });
      return;
    }

    if (method === 'POST' && pathname === '/api/file') {
      if (!preferences.allowFileWrites) {
        sendJson(response, 403, { error: 'writes_disabled' });
        return;
      }
      const root = await ensureRoot();
      if (!root) {
        sendJson(response, 409, { error: 'no_root' });
        return;
      }
      let body;
      try {
        body = await readJsonBody(request, MAX_WRITE_BODY_BYTES);
      } catch (error) {
        const code = error.code ?? 'invalid_body';
        sendJson(response, code === 'too_large' ? 413 : 400, { error: code });
        return;
      }
      const result = await writeFileContent(root, body.path, body.content, body.contentHash);
      sendJson(response, result.status, result.body);
      return;
    }

    /* 修改备注：2026-12-19，Mavis，新增 Markdown 导出文件保存接口（保存到用户下载目录） */
    /* 修改备注：2026-12-24，Mavis，导出保存接口受默认关闭的 allowExportSave 开关保护，关闭时返回 403 export_save_disabled */
    if (method === 'POST' && pathname === '/api/export-save') {
      if (!preferences.allowExportSave) {
        sendJson(response, 403, { error: 'export_save_disabled' });
        return;
      }
      let body;
      try {
        body = await readJsonBody(request, MAX_EXPORT_BODY_BYTES);
      } catch (error) {
        const code = error.code ?? 'invalid_body';
        sendJson(response, code === 'too_large' ? 413 : 400, { error: code });
        return;
      }
      const result = await saveExportFile(body);
      sendJson(response, result.status, result.body);
      return;
    }

    /* 修改备注：2026-12-19，Mavis，新增项目类型识别接口（只读，不执行任何命令） */
    if (method === 'GET' && pathname === '/api/run-project') {
      const root = await ensureRoot();
      if (!root) {
        sendJson(response, 200, { runnable: false, reason: 'no_root', platform: process.platform });
        return;
      }
      const detected = await detectProjectRun(root);
      if (!detected) {
        sendJson(response, 200, { runnable: false, reason: 'unrecognized', platform: process.platform });
        return;
      }
      sendJson(response, 200, {
        runnable: true,
        kind: detected.kind,
        label: detected.label,
        command: detected.command,
        supported: true,
        platform: process.platform,
      });
      return;
    }

    /* 修改备注：2026-12-19，Mavis，新增一键运行项目接口：复用「允许运行本地脚本」开关并在系统终端启动 */
    if (method === 'POST' && pathname === '/api/run-project') {
      if (!preferences.allowScriptExecution) {
        sendJson(response, 403, { error: 'script_execution_disabled' });
        return;
      }
      const root = await ensureRoot();
      if (!root) {
        sendJson(response, 409, { error: 'no_root' });
        return;
      }
      const detected = await detectProjectRun(root);
      if (!detected) {
        sendJson(response, 400, { error: 'not_runnable' });
        return;
      }
      const result = await runDetectedProject(root, detected);
      sendJson(response, result.status, result.body);
      return;
    }

    if (method === 'POST' && pathname === '/api/run-bat') {
      if (!preferences.allowScriptExecution) {
        sendJson(response, 403, { error: 'script_execution_disabled' });
        return;
      }
      const root = await ensureRoot();
      if (!root) {
        sendJson(response, 409, { error: 'no_root' });
        return;
      }
      let body;
      try {
        body = await readJsonBody(request);
      } catch (error) {
        const code = error.code ?? 'invalid_body';
        sendJson(response, code === 'too_large' ? 413 : 400, { error: code });
        return;
      }
      const result = await runBatFile(root, body.path);
      sendJson(response, result.status, result.body);
      return;
    }

    if (method === 'POST' && pathname === '/api/run-shell') {
      if (!preferences.allowScriptExecution) {
        sendJson(response, 403, { error: 'script_execution_disabled' });
        return;
      }
      const root = await ensureRoot();
      if (!root) {
        sendJson(response, 409, { error: 'no_root' });
        return;
      }
      let body;
      try {
        body = await readJsonBody(request);
      } catch (error) {
        const code = error.code ?? 'invalid_body';
        sendJson(response, code === 'too_large' ? 413 : 400, { error: code });
        return;
      }
      const result = await runShellFile(root, body.path);
      sendJson(response, result.status, result.body);
      return;
    }

    if (method === 'GET' && pathname === '/api/ai-state') {
      sendJson(response, 200, publicAiState());
      return;
    }

    if (method === 'POST' && pathname === '/api/ai-state') {
      let body;
      try {
        body = await readJsonBody(request, MAX_WRITE_BODY_BYTES);
      } catch (error) {
        const code = error.code ?? 'invalid_body';
        sendJson(response, code === 'too_large' ? 413 : 400, { error: code });
        return;
      }
      let nextSession = aiState.sessionId;
      if (body.sessionId === null) {
        nextSession = null;
      } else if (typeof body.sessionId === 'string') {
        const trimmed = body.sessionId.trim();
        if (trimmed && trimmed.length <= 200) nextSession = trimmed;
      }
      const messages = Array.isArray(body.messages) ? normalizeAiMessages(body.messages) : aiState.messages.slice();
      while (messages.length > 0) {
        const size = Buffer.byteLength(JSON.stringify({ sessionId: nextSession, messages }), 'utf8');
        if (size <= MAX_AI_STATE_BYTES) break;
        messages.shift();
      }
      aiState = { sessionId: nextSession, messages };
      await persistAiState();
      sendJson(response, 200, publicAiState());
      return;
    }

    if (method === 'GET' && pathname === '/api/git/status') {
      const root = await ensureRoot();
      if (!root) {
        sendJson(response, 409, { error: 'no_root' });
        return;
      }
      const result = await getGitStatus(root);
      sendJson(response, 200, result);
      return;
    }

    if (method === 'GET' && pathname === '/api/git/diff') {
      const root = await ensureRoot();
      if (!root) {
        sendJson(response, 409, { error: 'no_root' });
        return;
      }
      const filePath = url.searchParams.get('path') ?? '';
      const staged = url.searchParams.get('staged') === '1';
      const untracked = url.searchParams.get('untracked') === '1';
      const result = await getGitDiff(root, filePath, { staged, untracked });
      sendJson(response, result.status, result.body);
      return;
    }

    if (method === 'GET' && pathname === '/api/search') {
      const root = await ensureRoot();
      if (!root) {
        sendJson(response, 409, { error: 'no_root' });
        return;
      }
      const query = (url.searchParams.get('q') ?? '').trim();
      if (!query) {
        sendJson(response, 400, { error: 'empty_query' });
        return;
      }
      if (query.length > MAX_SEARCH_QUERY) {
        sendJson(response, 400, { error: 'query_too_long' });
        return;
      }
      const includeHidden = url.searchParams.get('hidden') === '1';
      const result = await searchProject(root, query, { includeHidden });
      sendJson(response, 200, result);
      return;
    }

    /* 修改备注：2026-12-19，Mavis，新增只读调用图接口：按项目根目录缓存，refresh=1 强制重扫 */
    if (method === 'GET' && pathname === '/api/call-graph') {
      const root = await ensureRoot();
      if (!root) {
        sendJson(response, 409, { error: 'no_root' });
        return;
      }
      const refresh = url.searchParams.get('refresh') === '1';
      const cached = callGraphCache.get(root);
      if (cached && !refresh) {
        sendJson(response, 200, cached);
        return;
      }
      const result = await analyzeCallGraph(root);
      callGraphCache.set(root, result);
      sendJson(response, 200, result);
      return;
    }

    sendJson(response, 404, { error: 'not_found' });
  }

  /**
   * 抛出带稳定错误码的 MCP 工具错误。
   * @param {string} code 错误码
   * @param {string} [message] 可读信息
   * @returns {never} 不返回
   */
  function mcpFail(code, message) {
    throw Object.assign(new Error(message || code), { code });
  }

  /**
   * 获取 MCP 工具使用的当前项目根目录。
   * @returns {Promise<string>} 项目根目录 realpath
   */
  async function mcpRequireRoot() {
    const root = await ensureRoot();
    if (!root) mcpFail('no_root', 'no project root selected');
    return root;
  }

  /**
   * 托管 MCP 工具分发：全部复用现有只读业务逻辑，不提供写操作。
   * @param {string} name 工具名
   * @param {object} args 工具入参
   * @returns {Promise<object>} 工具返回的业务 JSON
   */
  async function callMcpTool(name, args) {
    if (name === 'idetree.search') {
      const root = await mcpRequireRoot();
      const query = typeof args.query === 'string' ? args.query.trim() : '';
      if (!query) mcpFail('empty_query', 'query must not be empty');
      if (query.length > MAX_SEARCH_QUERY) mcpFail('query_too_long', 'query is too long');
      return searchProject(root, query, { includeHidden: args.includeHidden === true });
    }

    if (name === 'idetree.tree') {
      const root = await mcpRequireRoot();
      const listed = await listDir(root, typeof args.dir === 'string' ? args.dir : '');
      if (listed.status !== 200) mcpFail(listed.body.error || 'tool_error', 'cannot list directory');
      const showHidden = args.showHidden === true;
      const entries = showHidden
        ? listed.body.entries
        : listed.body.entries.filter((entry) => !entry.name.startsWith('.'));
      return {
        root,
        dir: listed.body.dir,
        entries,
        truncated: listed.body.truncated,
        total: showHidden ? listed.body.total : entries.length,
      };
    }

    if (name === 'idetree.call_graph') {
      /* 修改备注：2026-12-19，Mavis，新增调用图工具分支：只读扫描当前项目并返回分层调用图 */
      const root = await mcpRequireRoot();
      const result = await analyzeCallGraph(root);
      return { root: result.root, stats: result.stats, nodes: result.nodes, edges: result.edges };
    }

    if (name === 'idetree.outline' || name === 'idetree.imports') {
      const root = await mcpRequireRoot();
      const parts = normalizeRel(typeof args.path === 'string' ? args.path : '');
      if (parts === null || parts.length === 0) mcpFail('invalid_path', 'invalid file path');
      const info = await readFileInfo(root, parts.join('/'));
      if (info.status !== 200) mcpFail(info.body.error || 'tool_error', 'cannot read file');
      if (info.body.binary) mcpFail('unreadable', 'binary file cannot be analyzed');
      if (name === 'idetree.outline') {
        return { path: info.body.path, symbols: info.body.symbols };
      }
      return { path: info.body.path, imports: info.body.imports };
    }

    if (name === 'idetree.git_status') {
      const root = await mcpRequireRoot();
      return getGitStatus(root);
    }

    if (name === 'idetree.git_diff') {
      const root = await mcpRequireRoot();
      const parts = normalizeRel(typeof args.path === 'string' ? args.path : '');
      if (parts === null || parts.length === 0) mcpFail('invalid_path', 'invalid file path');
      const diff = await getGitDiff(root, parts.join('/'), {
        staged: args.staged === true,
        untracked: args.untracked === true,
      });
      if (diff.status !== 200) mcpFail(diff.body.error || 'tool_error', 'cannot read git diff');
      return diff.body;
    }

    if (name === 'idetree.read_lines') {
      const root = await mcpRequireRoot();
      const parts = normalizeRel(typeof args.path === 'string' ? args.path : '');
      if (parts === null || parts.length === 0) mcpFail('invalid_path', 'invalid file path');
      const info = await readFileInfo(root, parts.join('/'));
      if (info.status !== 200) mcpFail(info.body.error || 'tool_error', 'cannot read file');
      if (info.body.binary) mcpFail('unreadable', 'binary file cannot be read as lines');

      const allLines = String(info.body.content || '')
        .split('\n')
        .map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
      const totalLines = allLines.length;
      const start = args.start === undefined ? 1 : Number(args.start);
      const end = args.end === undefined ? start + MAX_MCP_LINES - 1 : Number(args.end);
      if (!Number.isInteger(start) || start < 1) mcpFail('invalid_path', 'start must be an integer >= 1');
      if (!Number.isInteger(end) || end < start) mcpFail('invalid_path', 'end must be an integer >= start');
      if (start > totalLines) mcpFail('invalid_path', 'start is beyond end of file');

      let clamped = false;
      let requestedEnd = end;
      if (requestedEnd - start + 1 > MAX_MCP_LINES) {
        requestedEnd = start + MAX_MCP_LINES - 1;
        clamped = true;
      }
      const safeEnd = Math.min(requestedEnd, totalLines);
      const lines = allLines.slice(start - 1, safeEnd).map((text, index) => ({ line: start + index, text }));
      return {
        path: info.body.path,
        name: info.body.name,
        language: info.body.language,
        totalLines,
        range: { start, end: safeEnd },
        lines,
        hasMore: safeEnd < totalLines,
        truncated: Boolean(info.body.truncated || clamped || safeEnd < end),
        contentHash: info.body.contentHash,
      };
    }

    mcpFail('tool_error', `unknown tool: ${name}`);
  }

  /**
   * 处理托管 MCP 的 Streamable HTTP 请求（当前仅使用 JSON 响应）。
   * @param {object} request HTTP 请求
   * @param {object} response HTTP 响应
   * @returns {Promise<void>} 处理完成
   */
  async function handleMcp(request, response) {
    if (!requestSourceAllowed(request, context.listen.port)) {
      sendJson(response, 403, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32000, message: 'forbidden_origin' },
      });
      return;
    }
    if (request.method !== 'POST') {
      response.writeHead(405, { allow: 'POST' });
      response.end();
      return;
    }

    let body;
    try {
      body = await readJsonBody(request);
    } catch (error) {
      sendJson(response, 400, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: error.code ?? 'invalid_body' },
      });
      return;
    }

    if (body.id === undefined || body.id === null) {
      response.writeHead(202);
      response.end();
      return;
    }
    const id = body.id;
    const params = body.params && typeof body.params === 'object' ? body.params : {};

    if (body.method === 'initialize') {
      const requested = typeof params.protocolVersion === 'string' && params.protocolVersion
        ? params.protocolVersion
        : MCP_PROTOCOL_VERSION;
      sendJson(response, 200, {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: requested,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'minimax-ide-tree', version: '1.5.0' },
          instructions: '只读代码工作台工具：可列目录、搜索、按行读文件、查看符号/引用与 Git 状态/diff。',
        },
      });
      return;
    }

    if (body.method === 'ping') {
      sendJson(response, 200, { jsonrpc: '2.0', id, result: {} });
      return;
    }

    if (body.method === 'tools/list') {
      sendJson(response, 200, { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } });
      return;
    }

    if (body.method === 'tools/call') {
      const name = typeof params.name === 'string' ? params.name : '';
      const args = params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
        ? params.arguments
        : {};
      try {
        const payload = await callMcpTool(name, args);
        sendJson(response, 200, {
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: JSON.stringify(payload) }] },
        });
      } catch (error) {
        const code = error && typeof error.code === 'string' ? error.code : 'tool_error';
        const message = error && error.message ? error.message : 'tool_failed';
        sendJson(response, 200, {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{ type: 'text', text: JSON.stringify({ error: { code, message } }) }],
          },
        });
      }
      return;
    }

    sendJson(response, 200, {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `method not found: ${String(body.method)}` },
    });
  }

  const server = createServer((request, response) => {
    void (async () => {
      try {
        const url = new URL(request.url ?? '/', 'http://miniapp.local');
        const pathname = url.pathname;
        if (request.method === 'GET' && pathname === '/') {
          response.writeHead(302, { location: '/dashboard' });
          response.end();
          return;
        }
        if (request.method === 'GET') {
          const asset = assets.get(pathname);
          if (asset) {
            response.writeHead(200, {
              'content-type': asset.type,
              'cache-control': 'no-store',
            });
            response.end(asset.body);
            return;
          }
        }
        if (pathname === '/mcp/idetree') {
          await handleMcp(request, response);
          return;
        }
        if (pathname.startsWith('/api/')) {
          await handleApi(request, response, url);
          return;
        }
        if (request.method === 'GET' && pathname.startsWith('/preview/')) {
          await handlePreviewRequest(request, response, pathname);
          return;
        }
        sendJson(response, 404, { error: 'not_found' });
      } catch (error) {
        context.logger.error('miniapp.request_failed', {
          message: String(error && error.message ? error.message : error),
        });
        if (!response.headersSent) sendJson(response, 500, { error: 'internal_error' });
        else response.end();
      }
    })();
  });

  await new Promise((resolveListen, rejectListen) => {
    const onError = (error) => rejectListen(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolveListen();
    });
  });
  context.logger.info('miniapp.runtime.listening');

  let disposal = null;
  const dispose = () => {
    if (disposal) return disposal;
    context.signal.removeEventListener('abort', onAbort);
    disposal = new Promise((resolveClose, rejectClose) => {
      server.close((error) => (error ? rejectClose(error) : resolveClose()));
    });
    return disposal;
  };
  const onAbort = () => {
    void dispose().catch(() => undefined);
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}
