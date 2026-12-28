// What a file is: its scope, whether it is third-party or minified, and how the report labels it.

const CODE_EXTENSIONS = new Set([
  'js',
  'mjs',
  'cjs',
  'ts',
  'tsx',
  'jsx',
  'py',
  'sh',
  'bash',
  'zsh',
  'ps1',
  'bat',
  'cmd',
  'rb',
  'php',
  'go',
  'rs',
  'java',
  'lua',
  'pl',
  'sql',
]);
const MARKDOWN_EXTENSIONS = new Set(['md', 'markdown', 'mdc']);
const JSON_EXTENSIONS = new Set(['json', 'jsonc', 'json5', 'webmanifest']);
const HTML_EXTENSIONS = new Set(['html', 'htm', 'xhtml']);
const STYLE_EXTENSIONS = new Set(['css', 'scss', 'less']);
const TEXT_EXTENSIONS = new Set(['txt', 'yml', 'yaml', 'toml', 'ini', 'cfg', 'conf', 'xml', 'env', 'properties', 'lock', 'log']);

// A path segment that marks the file as third-party code.
const VENDOR_SEGMENTS = new Set([
  'vendor',
  'third_party',
  'third-party',
  'thirdparty',
  'node_modules',
  'bower_components',
  'site-packages',
  '.venv',
]);
const TEST_SEGMENTS = new Set(['test', 'tests', '__tests__', 'spec', 'specs', 'fixture', 'fixtures', 'e2e']);
const TEST_FILE = /\.(?:test|spec)\.[a-z0-9]+$/iu;
const INSTRUCTION_BASENAMES = new Set(['skill.md', 'agents.md', 'claude.md', 'gemini.md', 'copilot.md']);
const README_BASENAME = /^readme(?:\.[a-z0-9-]+)?\.md$/iu;
const CONFIG_BASENAMES = new Set(['mcp.json', 'settings.json', 'plugin.json']);
const BINARY_SNIFF_BYTES = 4096;

export function extensionOf(relativePath) {
  const base = relativePath.slice(relativePath.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return '';
  return base.slice(dot + 1).toLowerCase();
}

/**
 * The scope a file is read in, or undefined for a file this tool does not read as text.
 *
 * @param {string} relativePath
 * @returns {'code' | 'md' | 'json' | 'html' | 'style' | 'txt' | undefined}
 */
export function scopeOf(relativePath) {
  const extension = extensionOf(relativePath);
  if (extension === '') return 'txt';
  if (CODE_EXTENSIONS.has(extension)) return 'code';
  if (MARKDOWN_EXTENSIONS.has(extension)) return 'md';
  if (JSON_EXTENSIONS.has(extension)) return 'json';
  if (HTML_EXTENSIONS.has(extension)) return 'html';
  if (STYLE_EXTENSIONS.has(extension)) return 'style';
  if (TEXT_EXTENSIONS.has(extension)) return 'txt';
  return undefined;
}

export function segmentsOf(relativePath) {
  return relativePath.split('/');
}

export function isVendorPath(relativePath) {
  return segmentsOf(relativePath).some((segment) => VENDOR_SEGMENTS.has(segment.toLowerCase()));
}

export function isTestPath(relativePath) {
  const base = relativePath.slice(relativePath.lastIndexOf('/') + 1);
  if (TEST_FILE.test(base)) return true;
  return segmentsOf(relativePath).some((segment) => TEST_SEGMENTS.has(segment.toLowerCase()));
}

// Files the Agent reads as instructions: skills, subagents and the agent docs at a package root.
export function isInstructionPath(relativePath) {
  const base = relativePath.slice(relativePath.lastIndexOf('/') + 1).toLowerCase();
  if (INSTRUCTION_BASENAMES.has(base)) return true;
  if (README_BASENAME.test(base)) return true;
  const segments = segmentsOf(relativePath).map((segment) => segment.toLowerCase());
  if (segments.length >= 2 && segments.at(-2) === 'agents' && base.endsWith('.md')) return true;
  return segments.some((segment) => segment === 'skills') && base.endsWith('.md');
}

// JSON files that hold MCP servers, hooks or plugin bindings the Host would act on.
export function isConfigPath(relativePath) {
  const base = relativePath.slice(relativePath.lastIndexOf('/') + 1).toLowerCase();
  if (base.endsWith('.mcp.json')) return true;
  if (CONFIG_BASENAMES.has(base)) return true;
  const segments = segmentsOf(relativePath).map((segment) => segment.toLowerCase());
  if (segments.includes('hooks') && base.endsWith('.json')) return true;
  if (segments.includes('bindings') && base.endsWith('.binding.json')) return true;
  return false;
}

export function looksBinary(buffer) {
  return buffer.subarray(0, BINARY_SNIFF_BYTES).includes(0);
}

// Long single lines, or a huge file with almost no line breaks: the shape of a bundle, where a
// line number says nothing about what the code does.
const MINIFIED_LINE_LENGTH = 3000;
const MINIFIED_LINE_COUNT = 3;
const MINIFIED_BYTES = 20_000;

export function isMinified({ text, bytes, scope }) {
  if (scope !== 'code' && scope !== 'style') return false;
  const lines = text.split('\n');
  const checked = Math.min(lines.length, 200);
  let longest = 0;
  for (let index = 0; index < checked; index += 1) {
    if (lines[index].length > longest) longest = lines[index].length;
  }
  if (longest > MINIFIED_LINE_LENGTH) return true;
  return lines.length <= MINIFIED_LINE_COUNT && bytes > MINIFIED_BYTES;
}

export const UNANALYZABLE_NOTE = '第三方打包代码，无法逐行分析';

// The label a skipped entry carries in the report, by reason code.
export const SKIP_LABELS = Object.freeze({
  symlink: '符号链接已跳过',
  binary: '二进制文件已跳过',
  'too-large': '超过大小上限的文件已跳过',
  'unsupported-type': '不按文本分析的文件已跳过',
  unreadable: '读不出来的条目已跳过',
  'ignored-directory': '未扫描的目录',
  'special-file': '特殊文件已跳过',
  'zip-entry-path': 'zip 条目路径不合规，已跳过',
  'zip-entry-encrypted': 'zip 加密条目，已跳过',
  'zip-entry-symlink': 'zip 符号链接条目，已跳过',
  'zip-entry-method': 'zip 不支持的压缩算法，已跳过',
  'zip-entry-too-large': 'zip 条目超过大小上限，已跳过',
  'zip-entry-duplicate': 'zip 重名条目，只保留第一个',
  'zip-entry-corrupt': 'zip 条目损坏，已跳过',
  'zip-entry-inflate-failed': 'zip 条目解压失败，已跳过',
  'zip-entry-crc': 'zip 条目校验值不一致，已跳过',
  'zip-limit-entries': 'zip 条目数超过上限',
  'zip-limit-total': 'zip 解压总量超过上限',
  'limit-entries': '条目数超过上限',
});
