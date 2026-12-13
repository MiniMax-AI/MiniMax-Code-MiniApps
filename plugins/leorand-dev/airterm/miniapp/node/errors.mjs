// @ts-check
/**
 * Error description: a Chinese explanation for the user plus the raw error kept
 * for troubleshooting.
 *
 * Every error the UI shows carries three things:
 *   code  - the stable machine code (ssh2 / system / our own vocabulary)
 *   message - the Chinese explanation shown in the UI
 *   raw   - the original text, so a user can copy it into a bug report
 *
 * Matching is done on the raw text because node/ssh2/guacd surface free-form
 * messages (e.g. "connect ECONNREFUSED server.example.com:2222").
 */

/** @type {Array<{ test: RegExp, code: string, message: string, hint?: string }>} */
const RULES = [
  // ---------------------------------------------------------------- vault
  {
    // No lock state exists any more; this covers a vault file that cannot be
    // read at all (an old master-password file, a missing or mismatched key).
    test: /vault_unavailable|vault_legacy_password|vault_key_missing|vault_key_mismatch|vault_corrupt/,
    code: 'vault_unavailable',
    message: '凭据库不可用，无法读取凭据',
    hint: '打开设置里的「凭据库」查看具体原因与该处理的文件。',
  },
  {
    test: /credential_unreadable|Unsupported state|auth tag/i,
    code: 'credential_unreadable',
    message: '无法解密该主机的凭据（密文损坏或密钥文件不匹配）',
    hint: '重新录入该主机的凭据即可。',
  },
  {
    test: /credential_missing|no_credential/,
    code: 'credential_missing',
    message: '该主机还没有绑定凭据',
    hint: '编辑主机，在「凭据」里录入口令或私钥。',
  },

  // ---------------------------------------------------------------- SSH auth
  {
    test: /All configured authentication methods failed|authentication methods failed/i,
    code: 'ssh_auth_failed',
    message: '认证失败：用户名或口令（私钥）不正确',
    hint: '确认主机上的用户名、口令/私钥，以及该用户是否允许口令或密钥登录。',
  },
  {
    test: /Cannot parse privateKey|bad passphrase|Encrypted private OpenSSH key detected|key format/i,
    code: 'ssh_key_invalid',
    message: '私钥无法解析或口令不对',
    hint: '粘贴完整的私钥（含 BEGIN/END 行）；加密私钥还需要填写私钥口令。',
  },
  {
    test: /Host key verification|host key|主机密钥/i,
    code: 'ssh_hostkey',
    message: '主机密钥校验未通过',
    hint: '该主机的密钥与记录不一致，可能存在中间人，也可能是主机重装过。',
  },
  {
    test: /Timed out while waiting for handshake|handshake|readyTimeout|Timed out/i,
    code: 'ssh_handshake_timeout',
    message: 'SSH 握手超时：目标可能不是 SSH 服务，或网络被拦截',
    hint: '确认端口正确、对端 sshd 正常、防火墙放行。',
  },

  // ------------------------------------------------------------------ VNC
  // Kept before the RDP block: the RDP rules match on "password", which would
  // otherwise swallow every VNC authentication failure and print an RDP hint.
  {
    test: /VNC 认证失败|VNC authentication failed|password check failed/,
    code: 'vnc_auth_failed',
    message: 'VNC 认证失败：口令不正确',
    hint: '确认该主机的 VNC 口令。RFB 的口令最多 8 个字符，超出部分会被服务端忽略。',
  },
  {
    test: /VNC 服务端要求口令|server requires a VNC password/,
    code: 'vnc_password_required',
    message: '该 VNC 服务端要求口令，但主机没有绑定凭据',
    hint: '编辑主机，在「凭据」里录入 VNC 口令；服务端不设口令时留空即可。',
  },
  {
    test: /安全类型不受支持|Unsupported security types|协议版本应答异常|目标不是 VNC 服务/,
    code: 'vnc_unsupported',
    message: 'VNC 服务端的安全类型不受支持（该端口可能不是 VNC 服务）',
    hint: '确认端口是 VNC 端口（默认 5900），且服务端允许 VNC 认证或 None。',
  },
  {
    test: /VNC 握手超时|timeout waiting for|VNC 服务端在握手过程中关闭|VNC 服务端拒绝连接/,
    code: 'vnc_handshake_failed',
    message: 'VNC 握手失败：服务端没有按 RFB 协议应答',
    hint: '确认服务端是 VNC（RFB）、端口正确，且连接没有被防火墙或中间设备截断。',
  },

  // ---------------------------------------------------------------- network
  {
    test: /ECONNREFUSED/,
    code: 'econnrefused',
    message: '连接被拒绝：目标端口没有服务在监听',
    hint: '确认地址与端口正确，且对端服务已启动。',
  },
  {
    test: /ENOTFOUND|EAI_AGAIN/,
    code: 'dns_failed',
    message: '无法解析主机名',
    hint: '检查地址拼写，或改用 IP。',
  },
  {
    test: /EHOSTUNREACH|ENETUNREACH/,
    code: 'unreachable',
    message: '主机不可达：网络不通或路由缺失',
    hint: '确认本机与目标在同一网络、VPN 已连接。',
  },
  {
    test: /ECONNRESET|EPIPE|socket hang up|ECONNABORTED/,
    code: 'conn_reset',
    message: '连接被对端重置',
    hint: '可能是网络抖动或对端服务重启，将自动重连。',
  },
  {
    test: /ETIMEDOUT|timeout|timed out/i,
    code: 'timeout',
    message: '连接超时',
    hint: '目标无响应或网络很慢。',
  },

  // ---------------------------------------------------------------- guacd / RDP
  // Kept above the generic RDP rules: a certificate failure is neither an
  // authentication failure nor an unreachable guacd, and pointing the user at
  // the wrong cause is worse than saying nothing.
  {
    test: /证书不受信任|certificate|CERT_|SSL|TLS 握手失败/i,
    code: 'rdp_cert',
    message: 'RDP 服务端证书校验未通过',
    hint: '该主机的证书不受信任。确认它确实使用自签名证书后，可在主机编辑里打开「允许不受信任的证书」；内建引擎则改用指纹钉住。',
  },
  {
    test: /guacd_unreachable|guacd 不可达|guacd connect/i,
    code: 'guacd_unreachable',
    message: 'guacd 不可达：请检查设置里的 guacd 地址与端口',
    hint: 'RDP 会话由 guacd 中转，guacd 不通时所有 RDP 主机都连不上。',
  },
  {
    test: /Server refused connection|wrong security type/i,
    code: 'rdp_refused',
    message: 'RDP 服务端拒绝了连接（安全类型不匹配或端口不是 RDP）',
    hint: '确认目标端口是 3389 且远程桌面已开启。',
  },
  {
    test: /authentication fail|Login failed|invalid credentials|password/i,
    code: 'rdp_auth_failed',
    message: 'RDP 认证失败：用户名或口令不正确',
    hint: '确认 Windows/xrdp 账号与口令，注意域账号写法。',
  },
  {
    test: /RDP server refused|Error connecting to RDP server|Guacamole 错误/i,
    code: 'rdp_error',
    message: 'RDP 服务端返回错误',
    hint: '查看原始错误定位；常见原因是远程桌面未开启或账号无登录权限。',
  },

  // ---------------------------------------------------------------- sessions
  {
    test: /session_limit|并发会话上限/,
    code: 'session_limit',
    message: '已达到并发会话上限（8），请先关闭一个会话',
    hint: '上限用于防止一个页面拖垮宿主。',
  },
  {
    test: /host_not_found|host_missing/,
    code: 'host_missing',
    message: '该主机已不存在',
    hint: '主机可能已被删除，请刷新列表。',
  },
  {
    test: /deliberate/,
    code: 'closed_by_user',
    message: '已断开',
  },
];

/**
 * Error codes that a connection trust check produces itself.
 *
 * Their message is already a complete Chinese explanation containing the
 * fingerprints, so it is shown verbatim instead of being run through the
 * pattern table (which would replace it with a generic sentence and lose the
 * one piece of information the user needs to make a decision).
 */
export const TRUST_CODES = new Set([
  'hostkey_rejected',
  'hostkey_mismatch',
  'hostkey_unreadable',
  'hostkey_error',
  'rdp_cert_rejected',
  'rdp_cert_mismatch',
  'trust_store_unavailable',
]);

/** @param {string | undefined} code */
export function isTrustCode(code) {
  return TRUST_CODES.has(String(code ?? ''));
}

/**
 * @param {{ code?: string, message?: string, scope?: 'ssh'|'rdp'|'vnc'|'vault'|'session'|'any' }} input
 * @returns {{ code: string, message: string, hint?: string, raw: string }}
 */
export function describeError(input) {
  const raw = String(input?.message ?? input?.code ?? '未知错误');
  // A trust verdict speaks for itself: keep it, and do not prefix it.
  if (isTrustCode(input?.code)) {
    return { code: String(input?.code), message: raw, raw };
  }
  const haystack = raw;

  for (const rule of RULES) {
    if (rule.test.test(haystack)) {
      return {
        code: rule.code,
        message: rule.message,
        ...(rule.hint ? { hint: rule.hint } : {}),
        raw,
      };
    }
  }

  const scope = input?.scope ?? 'any';
  const prefix =
    scope === 'ssh'
      ? 'SSH 连接失败'
      : scope === 'rdp'
        ? '远程桌面连接失败'
        : scope === 'vnc'
          ? 'VNC 连接失败'
          : '操作失败';
  return {
    code: String(input?.code ?? 'unknown'),
    message: prefix + '：' + raw,
    raw,
  };
}

/**
 * A one-line string for the card badge: Chinese explanation, raw text kept in
 * the tooltip by the UI.
 * @param {{ code?: string, message?: string, raw?: string }} error
 */
export function errorLine(error) {
  const described = /** @type {any} */ (error);
  if (!described) return '';
  if (described.message && described.raw && described.message !== described.raw) {
    return described.message;
  }
  return String(described.message ?? described.raw ?? '');
}
