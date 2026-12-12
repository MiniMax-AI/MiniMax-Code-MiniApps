// @ts-check
/**
 * Ask-Agent context assembly.
 *
 * Builds the text a user is about to send to the Agent. Two rules dominate:
 *
 *  1. Whitelist only. Host type / display name / address / port / username,
 *     client and protocol versions, the local error code+summary, and a short
 *     terminal tail (or the RDP error). Nothing else is ever read from a host
 *     record, so credentialRef, secrets and notes cannot leak by accident.
 *  2. Scrub what does come through. Even terminal output can contain a password
 *     the user typed, a key blob or an absolute path, so every line is scanned
 *     and masked before it reaches the preview.
 *
 * No live byte stream is included: the tail is a bounded, on-demand snapshot.
 */

const MAX_LINES = 200;
const DEFAULT_TAIL_LINES = 50;
const MAX_LINE_CHARS = 500;
const MAX_TOTAL_BYTES = 8 * 1024;
/** Below the host's 100,000 code-unit limit, with room for the user's question. */
const MAX_TEXT_UNITS = 20_000;

/**
 * Remove terminal control sequences so the preview is readable.
 * Covers CSI (colors, cursor), OSC (titles, hyperlinks), charset selection and
 * stray carriage-return overwrites (progress bars).
 * @param {string} text
 */
export function stripAnsi(text) {
  return String(text ?? '')
    // CSI: ESC [ ... final byte
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    // OSC: ESC ] ... BEL or ESC \
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
    // Other two-byte escapes (charset selection, keypad modes)
    .replace(/\u001b[()#][0-9A-Za-z]/g, '')
    .replace(/\u001b[=>]/g, '')
    // Remaining ESC
    .replace(/\u001b/g, '')
    // Backspace / bell
    .replace(/[\u0007\u0008]/g, '')
    // A carriage return means the line was overwritten: keep the last segment.
    .replace(/\r(?!\n)/g, '\n');
}

const VERSIONS = {
  app: '1.1.0',
  ssh: 'ssh2 1.17.0 (PTY: xterm-256color)',
  rdp: 'guacamole-common-js 1.6.0 / guacd 1.6.0',
  channel: 'WebSocket → Node 网关 → 目标',
};

/**
 * Masking rules for text that comes from the remote side.
 * Each entry is [pattern, replacement, label].
 * @type {Array<[RegExp, string, string]>}
 */
const SCRUBBERS = [
  // A whole PEM/OpenSSH key block, however many lines it spans.
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[已移除：私钥内容]', 'privateKey'],
  // key=value style secrets.
  [/((?:pass(?:word|wd)?|pwd|secret|token|api[_-]?key|passphrase)\s*[=:]\s*)("[^"]*"|'[^']*'|\S+)/gi, '$1[已隐去]', 'secretAssignment'],
  // Passwords echoed by a prompt such as "Password:" then a value on the next token.
  [/(password\s+for\s+[^:\s]+:\s*)\S+/gi, '$1[已隐去]', 'passwordPrompt'],
  // Long opaque blobs: base64 keys, hashes, ciphertext.
  [/\b[A-Za-z0-9+/]{40,}={0,2}\b/g, '[已省略长串]', 'longToken'],
  // Host identity strings: systemd machine-id / boot-id and UUIDs. They identify
  // the machine but add nothing to troubleshooting, so they are masked too.
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[已隐去主机标识]', 'uuid'],
  [/\b[0-9a-f]{24,}\b/gi, '[已隐去主机标识]', 'hostId'],
  // Absolute Windows paths (they can carry a user name and host layout).
  [/\b[A-Za-z]:[\\/][^\s'"]+/g, '[路径已省略]', 'winPath'],
  // Unix home paths.
  [/\/home\/[^\s'"]+/g, '[路径已省略]', 'homePath'],
];

/**
 * @param {string} text
 * @returns {{ text: string, hits: Record<string, number> }}
 */
export function scrub(text) {
  let out = String(text ?? '');
  /** @type {Record<string, number>} */
  const hits = {};
  for (const [pattern, replacement, label] of SCRUBBERS) {
    out = out.replace(pattern, (...args) => {
      hits[label] = (hits[label] ?? 0) + 1;
      // Keep $1 style expansion for the capture-group rules.
      return replacement.includes('$1') ? replacement.replace('$1', args[1] ?? '') : replacement;
    });
  }
  return { text: out, hits };
}

/**
 * Trim text to a UTF-8 byte budget without cutting a character in half.
 * @param {string} text
 * @param {number} maxBytes
 */
function clipUtf8(text, maxBytes) {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  let bytes = 0;
  let out = '';
  for (const char of text) {
    const size = Buffer.byteLength(char, 'utf8');
    if (bytes + size > maxBytes) break;
    bytes += size;
    out += char;
  }
  // A trailing lone surrogate would still render as a box; drop it.
  return out.replace(/[\uD800-\uDBFF]$/, '');
}

/**
 * @param {unknown} value
 * @param {number} max
 */
function clip(value, max) {
  const text = String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
  return text.length > max ? text.slice(0, max) + '…' : text;
}

/**
 * Reduce terminal output to a bounded, scrubbed tail.
 * @param {string[] | string} tail
 * @param {number} limit
 */
export function buildTail(tail, limit = DEFAULT_TAIL_LINES) {
  const raw = Array.isArray(tail) ? tail : String(tail ?? '').split(/\r?\n/);
  const lines = raw
    .map((line) => stripAnsi(String(line ?? '')).replace(/\s+$/, ''))
    .filter((line) => line.trim() !== '');
  const kept = lines.slice(-Math.min(limit, MAX_LINES)).map((line) => clip(line, MAX_LINE_CHARS));
  const hits = {};
  const scrubbed = kept.map((line) => {
    const result = scrub(line);
    for (const [key, count] of Object.entries(result.hits)) hits[key] = (hits[key] ?? 0) + count;
    return result.text;
  });
  return { lines: scrubbed, hits };
}

/**
 * Assemble the ask text.
 *
 * @param {{
 *   host?: { type?: string, name?: string, host?: string, port?: number, username?: string } | null,
 *   error?: { code?: string, message?: string } | null,
 *   tail?: string[] | string | null,
 *   tailLines?: number,
 *   question?: string,
 *   rdp?: { width?: number, height?: number, state?: string } | null,
 * }} input
 */
export function buildAskContext(input) {
  const host = input.host ?? null;
  const type = host?.type === 'rdp' ? 'rdp' : 'ssh';
  const lines = [];
  lines.push('[AirTerm 求助] 我在使用远程连接时遇到问题，请帮我分析。');
  lines.push('');
  lines.push('## 主机');
  lines.push('- 协议：' + type.toUpperCase());
  if (host?.name) lines.push('- 显示名：' + clip(host.name, 64));
  if (host?.host) lines.push('- 地址：' + clip(host.host, 253));
  if (host?.port) lines.push('- 端口：' + Number(host.port));
  // The user asked for the username to be included; it is not a secret, but it
  // is still the only identity field that is sent.
  if (host?.username) lines.push('- 用户名：' + clip(host.username, 64));

  lines.push('');
  lines.push('## 客户端');
  lines.push('- 应用版本：' + VERSIONS.app);
  lines.push('- 协议实现：' + (type === 'ssh' ? VERSIONS.ssh : VERSIONS.rdp));
  lines.push('- 通道：' + VERSIONS.channel);

  if (input.error?.message || input.error?.code) {
    lines.push('');
    lines.push('## 错误');
    if (input.error?.code) lines.push('- 错误码：' + clip(input.error.code, 64));
    const described = scrub(clip(input.error?.message ?? '', MAX_LINE_CHARS));
    lines.push('- 错误摘要：' + described.text);
  }

  if (type === 'rdp' && input.rdp) {
    lines.push('');
    lines.push('## 远程桌面状态');
    if (input.rdp.state) lines.push('- 状态：' + clip(input.rdp.state, 40));
    if (input.rdp.width && input.rdp.height) lines.push('- 画面尺寸：' + input.rdp.width + '×' + input.rdp.height);
  }

  const tail = buildTail(input.tail ?? [], input.tailLines ?? DEFAULT_TAIL_LINES);
  if (tail.lines.length) {
    lines.push('');
    lines.push('## 终端最近 ' + tail.lines.length + ' 行（已脱敏）');
    lines.push('~~~');
    for (const line of tail.lines) lines.push(line);
    lines.push('~~~');
  }

  lines.push('');
  lines.push('## 我的问题');
  const question = String(input.question ?? '').trim();
  lines.push(question || '（请在这里补充我遇到的具体现象和想做的事）');

  let text = lines.join('\n');
  // Final budget pass. Both caps are applied on the string, never on raw bytes:
  // slicing a byte buffer in the middle of a multi-byte character produces the
  // replacement glyphs that made the first preview unreadable.
  if (Buffer.byteLength(text, 'utf8') > MAX_TOTAL_BYTES) {
    text = clipUtf8(text, MAX_TOTAL_BYTES) + '\n…（已截断）';
  }
  if (text.length > MAX_TEXT_UNITS) text = text.slice(0, MAX_TEXT_UNITS);

  const finalScan = scrub(text);
  text = finalScan.text;

  return {
    text,
    meta: {
      lines: tail.lines.length,
      tailHitTypes: tail.hits,
      finalHitTypes: finalScan.hits,
      bytes: Buffer.byteLength(text, 'utf8'),
      units: text.length,
      type,
    },
  };
}

export { MAX_LINES, MAX_LINE_CHARS, MAX_TOTAL_BYTES, MAX_TEXT_UNITS, VERSIONS };
