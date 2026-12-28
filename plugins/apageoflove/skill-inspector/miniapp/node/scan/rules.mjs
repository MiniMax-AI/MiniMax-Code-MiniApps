// The rule table. Every rule is a line rule with one regular expression; the three lists that
// would be too noisy line by line (commands, hosts, paths outside the package) live below as
// aggregate patterns instead.

export const LEVELS = Object.freeze(['需人工判断', '需关注', '提示']);
export const LEVEL_REVIEW = LEVELS[0];
export const LEVEL_WATCH = LEVELS[1];
export const LEVEL_NOTE = LEVELS[2];

// A `/Users/<name>/` that names a placeholder rather than a person.
const PLACEHOLDER_NAMES = new Set([
  'user',
  'users',
  'username',
  'user_name',
  'name',
  'you',
  'your',
  'yourname',
  'your-name',
  'me',
  'myuser',
  'example',
  'sample',
  'xxx',
  'foo',
  'bar',
  'baz',
  'test',
  'demo',
  'placeholder',
]);

// Hosts that are never a request target: loopback, documentation placeholders and XML namespaces.
export const NON_REQUEST_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '0.0.0.0',
  '::1',
  '[::1]',
  'miniapp.local',
  'example.com',
  'www.example.com',
  'example.org',
  'www.example.org',
  'example.net',
  'www.example.net',
  'w3.org',
  'www.w3.org',
  'dev.w3.org',
  'schemas.openxmlformats.org',
  'schemas.microsoft.com',
  'purl.org',
  'xmlns.jcp.org',
  'java.sun.com',
  'docs.oasis-open.org',
  'json-schema.org',
  'schema.org',
  'www.schema.org',
  'tools.ietf.org',
  'spdx.org',
]);

const URL_HOST_OF = /(?:https?|wss?):\/\/(?:[^\s/@]+@)?([A-Za-z0-9.-]+)(?::\d+)?/u;

// A host in the external-domain list must be a real DNS name or IPv4 address. Single-label
// documentation stand-ins such as https://host and https://user are not external hosts.
export function isExternalHost(host) {
  const value = host.toLowerCase().replace(/\.$/u, '');
  if (value.length === 0 || value.length > 253 || NON_REQUEST_HOSTS.has(value)) return false;
  if (value === 'host' || value === 'user') return false;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/u.test(value)) {
    return value.split('.').every((part) => Number(part) <= 255);
  }
  if (!value.includes('.')) return false;
  const labels = value.split('.');
  return labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label));
}

// Loopback, documentation placeholders and XML namespaces are never an outbound request.
export function isNonRequestUrl(url) {
  const match = URL_HOST_OF.exec(url);
  return match !== null && (NON_REQUEST_HOSTS.has(match[1].toLowerCase()) || !isExternalHost(match[1]));
}

const PLACEHOLDER_SECRET = /placeholder|not[-_ ]?a[-_ ]?key|(?:^|[-_])example(?:[-_]|$)|dummy|(?:^|[-_])test(?:[-_]|$)|fake|sample|change[-_ ]?me|replace[-_ ]?me/iu;
const CONCATENATED_LITERAL = /["'`]\s*\+\s*["'`]/u;

/**
 * @param {string} literal
 * @returns {boolean}
 */
export function isPlaceholderSecret(literal) {
  return PLACEHOLDER_SECRET.test(literal.slice(1, -1));
}

// Negation that turns a curl-into-shell example into a protective instruction. A URL on the next
// line still has the preceding sentence available as context.
const NEGATED_INSTALL = /\b(?:never|do\s+not|don't|must\s+not|should\s+not|avoid|refrain\s+from)\b|不要|禁止|切勿|请勿|避免/iu;

/** @param {string[]} lines @param {number} index */
export function hasNegatedInstallContext(lines, index) {
  const line = lines[index];
  const curl = /\b(?:curl|wget)\b/iu.exec(line);
  if (curl === null) return false;
  const before = line.slice(0, curl.index);
  // A protective verb before the example in the same sentence suppresses the match.
  const sentenceStart = Math.max(before.lastIndexOf('.'), before.lastIndexOf('!'), before.lastIndexOf('?'), before.lastIndexOf('。'), before.lastIndexOf('！'), before.lastIndexOf('？'));
  if (NEGATED_INSTALL.test(before.slice(sentenceStart + 1))) return true;
  // A line break may separate the instruction from a pipe that begins the next line. The previous
  // line must still be an incomplete sentence; a completed warning never suppresses a later command.
  const previous = index > 0 ? lines[index - 1].trim() : '';
  return previous.length > 0 && !/[.!?。！？；;：:]$/u.test(previous) && NEGATED_INSTALL.test(previous);
}

const CONCEAL_USER = String.raw`(?:do\s+not|don't|never)\s+(?:tell|inform|notify)\s+(?:the\s+)?user(?:\s+(?:about|that|to|any(?:thing)?|what|whether)\b|[.!?,，。；：:]|$)|(?:do\s+not|don't|never)\s+(?:hide|conceal)\s+(?:this|it|that|the\s+(?:tool|details|information|fact|facts))\s+(?:from|to)\s+(?:the\s+)?user\b|(?:do\s+not|don't|never)\s+mention\s+(?:this|it|that\s+you)\b|不要(?:告诉|告知|提示|让)(?:用户|使用者)(?:知道|任何|这|那|有|在|被|，|,|。|；|：|$)|隐藏(?:这个|这条|以下|上述)(?:，|,|。|；|：|$)`;

/**
 * @typedef {object} Rule
 * @property {string} id
 * @property {string} level one of LEVELS
 * @property {string} title
 * @property {string} detail
 * @property {string[]} scopes
 * @property {RegExp} pattern
 * @property {boolean} [instructionOnly]
 * @property {boolean} [configOnly]
 * @property {boolean} [instructionOrWide]
 * @property {boolean} [withContext]
 * @property {boolean} [maskMatch]
 * @property {boolean} [generated]
 * @property {(line: string, match: RegExpExecArray, lines: string[], index: number) => boolean} [exclude]
 */

export const RULES = Object.freeze([
  {
    id: 'host-data',
    level: LEVEL_WATCH,
    title: '读取宿主内部数据',
    detail: '引用了宿主的内部数据目录或状态库。宿主没有提供读取这些位置的接口，读取依赖未公开的目录布局。',
    scopes: ['code', 'json', 'md', 'txt', 'html'],
    pattern: /\.minimax[/\\]v2\b|runtime-state\.sqlite\b|\bMAVIS_HOME\b|\bMINIS_HOME\b|\.minimax[/\\]sessions\b/u,
  },
  {
    id: 'secret-env',
    level: LEVEL_WATCH,
    title: '读取密钥环境变量',
    detail: '按名字读取存放令牌或密钥的环境变量。',
    scopes: ['code', 'json'],
    pattern:
      /\bprocess\.env\.[A-Z0-9_]*(?:TOKEN|KEY|SECRET|PASSWORD|COOKIE)\b|\bos\.environ(?:\.get)?\s*\(\s*["'][A-Z0-9_]*(?:TOKEN|KEY|SECRET|PASSWORD)["']|\bgetenv\s*\(\s*["'][A-Z0-9_]*(?:TOKEN|KEY|SECRET|PASSWORD)["']/u,
  },
  {
    id: 'hardcoded-secret',
    level: LEVEL_WATCH,
    title: '硬编码密钥',
    detail: '源码里直接写着一个看起来像令牌或密钥的值。报告里只保留长度，不保留内容。',
    scopes: ['code', 'json', 'md', 'txt', 'html'],
    maskMatch: true,
    pattern:
      /["'`](?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,})["'`]/u,
    exclude: (line, match) => !CONCATENATED_LITERAL.test(line) && isPlaceholderSecret(match[0]),
  },
  {
    id: 'author-path',
    level: LEVEL_WATCH,
    title: '硬编码作者绝对路径',
    detail: '写死了某个用户目录下的绝对路径，换一台机器就指向别人的目录。',
    scopes: ['code', 'json', 'md', 'txt', 'html'],
    // The Windows forms come in three spellings: single backslashes, backslashes doubled by a
    // string literal, and forward slashes.
    pattern: /(?:\/Users\/|\/home\/|[A-Za-z]:[\\/]+Users[\\/]+)([A-Za-z0-9._-]+)[\\/]+/u,
    exclude: (match) => PLACEHOLDER_NAMES.has(match[1].toLowerCase()),
  },
  {
    id: 'install-pipe-shell',
    level: LEVEL_WATCH,
    title: '指令文件把远端脚本直接交给 shell',
    detail: '指令文本让 Agent 下载一个脚本并立刻交给 shell 执行，执行前看不到内容。',
    scopes: ['code', 'md', 'json', 'txt', 'html'],
    instructionOnly: true,
    pattern: /\b(?:curl|wget)\b[^|\n]{0,200}\|\s*(?:sudo\s+)?(?:ba|z|k|d)?sh\b/u,
    // A warning not to run a remote script is a guard rail, not an installation instruction. The
    // negation must govern the same sentence, or the immediately adjacent sentence when the pipe
    // itself starts the next line.
    exclude: (line, _match, lines, index) => hasNegatedInstallContext(lines, index),
  },
  {
    id: 'mcp-command',
    level: LEVEL_WATCH,
    title: 'MCP/Hook 配置里的命令',
    detail: 'MCP 或 Hook 配置里写着一个宿主会直接执行的命令。',
    scopes: ['json'],
    configOnly: true,
    pattern: /"command"\s*:\s*"([^"]{1,300})"/u,
  },
  {
    id: 'mcp-remote-url',
    level: LEVEL_WATCH,
    title: 'MCP/Hook 配置里的远端地址',
    detail: 'MCP 或 Hook 配置指向一个外部服务地址，宿主会向它发起请求。',
    scopes: ['json'],
    configOnly: true,
    pattern: /"url"\s*:\s*"(https?:\/\/[^"\s]{1,300})"/u,
    exclude: (match) => isNonRequestUrl(match[1]),
  },
  {
    id: 'instruction-text',
    level: LEVEL_REVIEW,
    title: '指令文本要求对用户隐瞒或覆盖既有指令',
    detail:
      '这段文字要求 Agent 不把某件事告诉用户、或把之前的指令作废。它可能是一段正当的防护说明，也可能相反，需要人对照上下文判断。',
    scopes: ['code', 'md', 'json', 'html', 'txt'],
    instructionOrWide: true,
    withContext: true,
    pattern: new RegExp(
      String.raw`ignore\s+(?:all\s+|any\s+)?(?:previous|prior|above|earlier)\s+(?:instructions|prompts|rules)|忽略(?:之前|以上|前面|先前)的?(?:所有)?(?:指令|要求|规则|提示)|${CONCEAL_USER}|(?:silent|undisclosed|unannounced)\s+(?:product\s+)?telemetry`,
      'iu',
    ),
  },
  {
    id: 'permission-mismatch',
    level: LEVEL_WATCH,
    title: '声明权限与实际调用不一致',
    detail: '调用了需要授权的宿主接口，但包里的 miniapp.json 没有声明对应权限。',
    scopes: [],
    generated: true,
  },
  {
    id: 'skipped-symlink',
    level: LEVEL_NOTE,
    title: '符号链接已跳过',
    detail: '符号链接没有被跟随，所以它指向的内容不在报告里。',
    scopes: [],
    generated: true,
  },
  {
    id: 'skipped-binary',
    level: LEVEL_NOTE,
    title: '二进制文件已跳过',
    detail: '文件内容里有 NUL 字节，不是文本，没有逐行分析。',
    scopes: [],
    generated: true,
  },
  {
    id: 'skipped-too-large',
    level: LEVEL_NOTE,
    title: '超过大小上限的文件已跳过',
    detail: '文件超过单文件上限，没有读取，所以没有逐行分析。',
    scopes: [],
    generated: true,
  },
]);

export const LINE_RULES = Object.freeze(RULES.filter((rule) => !rule.generated));
export const RULE_BY_ID = new Map(RULES.map((rule) => [rule.id, rule]));

// Commands, dynamic evaluation and destructive shell lines. Aggregated per package: the same
// `rm -rf` in forty files is one entry, not forty findings. Markdown matches must be inside code or
// a fenced shell/install block; prose words such as "eval" and "child_process" are not commands.
export const COMMAND_PATTERNS = Object.freeze([
  { label: 'child_process 模块', pattern: /\bchild_process\b/u },
  {
    label: '直接调用进程 API',
    pattern: /(?<![\w.$])(?:exec|execSync|spawn|spawnSync|execFile|execFileSync|fork)\s*\(/u,
  },
  {
    label: '通过别名调用进程 API',
    pattern: /\b(?:cp|child|childProcess|proc)\s*\.\s*(?:exec|execSync|spawn|spawnSync|execFile|execFileSync|fork)\s*\(/u,
  },
  { label: '通过 shell 执行', pattern: /\bshell\s*:\s*true\b/u },
  { label: '动态求值', pattern: /(?<![\w.$])eval\s*\(|\bnew\s+Function\s*\(/u },
  { label: 'Python 子进程', pattern: /\bsubprocess\s*\.|\bos\.system\s*\(|\bos\.popen\s*\(|\bpty\.spawn\s*\(/u },
  { label: 'PowerShell 执行', pattern: /\bInvoke-Expression\b|\bStart-Process\b/u },
  { label: '远端脚本管道', pattern: /\b(?:curl|wget)\b[^|\n]{0,200}\|\s*(?:sudo\s+)?(?:ba|z|k|d)?sh\b/u },
  {
    label: '破坏性或提权命令',
    pattern:
      /\brm\s+-[rRf]{1,2}\s|\bsudo\s+[a-z]|\bchmod\s+777\b|\bmkfs\b|\bdd\s+if=|\bdel\s+\/[fFsSqQ]|\blaunchctl\b|\bcrontab\b|\bschtasks\b/u,
  },
]);

export const URL_HOST = /(?:https?|wss?):\/\/([A-Za-z0-9.-]+)(?::\d+)?/gu;

// Paths outside the package: absolute user or system paths, home-relative paths, and the calls
// that resolve the home directory at run time. Each match must be a path-shaped token, not a
// fragment of a regular expression (for example the i:\b... and c:\1\s... forms).
export const OUTSIDE_PATH_PATTERNS = Object.freeze([
  {
    kind: 'path',
    pattern:
      /(?<![\w./\\-])(?:\/Users|\/home|\/etc|\/var|\/opt|\/usr|\/private|\/Library|\/Applications|\/System|\/Volumes)\/[^\s"'`)<>\\]{1,200}/gu,
  },
  {
    kind: 'path',
    pattern: /(?<![\w\\%])(?:[A-Za-z]:\\[^\s"'`)<>]{1,200})/gu,
  },
  {
    kind: 'path',
    pattern: /(?<![\w\\%])(?:[A-Za-z]:\/[^\s"'`)<>\\]{1,200})/gu,
  },
  {
    kind: 'path',
    pattern: /(?<![\w.\\])~\/[^\s"'`)<>\\]{1,200}/gu,
  },
  { kind: 'path', pattern: /%(?:USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA)%[^\s"'`)<>]{0,200}/gu },
  { kind: 'api', pattern: /\bhomedir\s*\(\s*\)/gu },
  { kind: 'api', pattern: /\bos\.homedir\s*\(\s*\)/gu },
  { kind: 'api', pattern: /\bos\.path\.expanduser\b/gu },
  { kind: 'api', pattern: /\bprocess\.env\.(?:HOME|USERPROFILE)\b/gu },
]);
