// 隐私脱敏：日志与导出文本的唯一出口。
//
// 两类需要脱敏的内容分开处理，不要合并成一个宽泛正则：
//   1) 账号名 —— 平台身份派生的长串（账号_ + 8 位以上字母数字）。日志里出现等于把
//      谁的账号写进了可导出的文件；统一替换成占位标记，且替换必须幂等（再次脱敏不变形）。
//   2) 凭据值 —— cookie / token / 会话字段的值。键名保留（排障要看是哪个字段），
//      值换成 <redacted>。
//
// 判定只认已登记的整词与形态：把 cookie、login 这类普通词当作命中条件，
// 会让正常业务日志被过度替换，反而看不出问题。

export const ACCOUNT_NAME_MIN_LEN = 8;
export const REDACTED_ACCOUNT = '账号_<redacted>';
export const REDACTED_VALUE = '<redacted>';
// 系统级事件（启动、裁剪、单例冲突）不属于任何账号，单独一桶记录。
export const SYSTEM_ACCOUNT_ID = '__system__';

// 账号名形态：账号_ + 至少 8 位 ASCII 字母数字。
// 不含 CJK：用户自起的昵称不是平台 ID 派生，不属于凭据泄露面。
const ACCOUNT_NAME_RE = /账号_[A-Za-z0-9]{8,}/g;
const ACCOUNT_NAME_FULL_RE = /^账号_[A-Za-z0-9]{8,}$/;

export const isAccountName = (text) => ACCOUNT_NAME_FULL_RE.test(String(text ?? ''));

/** 把文本里所有明文账号名替换成占位标记；已替换过的形态不会被二次命中。 */
export function redactAccountNames(text) {
  const s = String(text ?? '');
  if (!s) return s;
  return s.replace(ACCOUNT_NAME_RE, REDACTED_ACCOUNT);
}

// 需要脱敏值的键名（整词）+ 前缀族（token/session 等派生名）。
const SENSITIVE_KEYS = [
  'userId', 'sellerId', 'merchantSellerId', 'passToken', 'merchantSessionKey',
  'kuaishou.shop.b_st', 'sid', 'userInfo', 'nickName', 'sellerNick', 'pt_pin',
  'unick', 'accessToken', 'refreshToken', 'access_token', 'refresh_token',
  'cookie', 'set-cookie', 'authorization',
  // AppID/Secret 这类第三方凭据的键名。它们不属于快手登录 cookie，但同样是
  // 可导出文件里绝不能出现的值；键名保留便于排障，值统一换成占位标记。
  'appId', 'appSecret', 'appKey', 'apiKey', 'clientId', 'clientSecret',
  'secret', 'accessKey', 'secretKey',
];
const SENSITIVE_PREFIXES = [
  'syt_', 'chenzhongtech', 'ks_', 'kuaishou', 'login', 'passport', 'session', 'token', 'auth',
];
const KEY_SET = new Set(SENSITIVE_KEYS.map((k) => k.toLowerCase()));

/**
 * 键名是否敏感。结构化脱敏（对象键名）与文本脱敏（正则里的 KEY_ALT）共用这一份口径，
 * 两处各写一份清单必然漂移：改了一处、另一处的数字原值就漏出去了。
 */
export function isSensitiveKey(key) {
  const k = String(key ?? '').trim().toLowerCase();
  if (!k) return false;
  return KEY_SET.has(k) || SENSITIVE_PREFIXES.some((p) => k.startsWith(p));
}

// 注意：字符类里把美元符号放在末尾，避免与左花括号形成模板插值形态。
const escapeRe = (s) => s.replace(/[.*+?^{}()|[\]\\$]/g, '\\$&');
const KEY_ALT = '(?:' + SENSITIVE_KEYS.map(escapeRe).join('|') + '|'
  + SENSITIVE_PREFIXES.map((p) => escapeRe(p) + '[A-Za-z0-9_.-]*').join('|') + ')';

// 形态一：JSON 双引号值（支持转义引号），如 "userId":"98765"
const QUOTED_RE = new RegExp('(?<![\\w-])("?)(' + KEY_ALT + ')\\1(\\s*[:=]\\s*)"((?:\\\\.|[^"\\\\])*)"', 'gi');
// 形态二：cookie / query 串，如 sid=abc; kuaishou.shop.b_st=qqq
const BARE_RE = new RegExp('(?<![\\w-])(' + KEY_ALT + ')=([^;\\s,)}]+)', 'gi');
// 形态三：Authorization: Bearer/Basic/Token <secret>
const AUTH_SCHEME_RE = /(?<![\w-])(authorization\s*:\s*(?:Bearer|Basic|Token)\s+)([^\s,;)}\]"]+)/gi;
// 形态四：敏感键的无引号原始值，如 "userId":987654321 / "cookie":true / "sid":null。
const PRIMITIVE_RE = new RegExp('(?<![\\w-])("?)(' + KEY_ALT + ')\\1(\\s*[:=]\\s*)'
  + '(-?\\d+(?:\\.\\d+)?|true|false|null)(?=[\\s,}\\]&]|$)', 'gi');
// 形态五：非引号冒号凭据，如 passToken: abc123
const COLON_BARE_RE = new RegExp('(?<![\\w-])(' + KEY_ALT + ')(\\s*:\\s*)(?!["\'\\[{])(?![^\\s,;)}\\]]*=)([^\\s,;)}\\]]+)', 'gi');

/** 把 key=value / "key":"value" / key: value 里的值替换掉，保留键名与引号形态。 */
export function redactSensitiveValues(text) {
  const s = String(text ?? '');
  if (!s) return s;
  return s
    .replace(QUOTED_RE, (m, quote, key, sep, value) => quote + key + quote + sep + '"' + (value === REDACTED_VALUE ? value : REDACTED_VALUE) + '"')
    .replace(AUTH_SCHEME_RE, (m, prefix) => prefix + REDACTED_VALUE)
    .replace(BARE_RE, (m, key) => key + '=' + REDACTED_VALUE)
    .replace(PRIMITIVE_RE, (m, quote, key, sep) => quote + key + quote + sep + '"' + REDACTED_VALUE + '"')
    .replace(COLON_BARE_RE, (m, key, sep, value) => (
      key.toLowerCase() === 'authorization' && /^(?:Bearer|Basic|Token)$/i.test(value)
        ? m
        : key + sep + (value === REDACTED_VALUE ? value : REDACTED_VALUE)
    ));
}

/** 日志/导出文本的统一入口：先脱账号名，再脱凭据值。 */
export function redactForLog(text) {
  return redactSensitiveValues(redactAccountNames(text));
}

/**
 * 日志里引用某个账号时的显示形态。
 * - 平台 ID 形态（账号_<数字/字母>）→ 占位标记；
 * - 其他字符串 → 保留首 3 位 + 4 个星号 + 末 2 位（长度不足 6 位一律 ***）。
 * 前端展示不使用本函数：界面是本机的私密视图，需要能区分不同账号。
 */
export function maskAccountLabel(name) {
  const s = String(name ?? '');
  if (!s) return s;
  if (s === SYSTEM_ACCOUNT_ID || s === '系统') return '系统';
  if (s === REDACTED_ACCOUNT || s === '***' || /^.{3}\*{4}.{2}$/.test(s)) return s;
  if (ACCOUNT_NAME_FULL_RE.test(s)) return REDACTED_ACCOUNT;
  if (s.length < 6) return '***';
  return s.slice(0, 3) + '****' + s.slice(-2);
}

/**
 * 递归脱敏任意结构（用于日志字段，避免调用方漏掉某一层）。
 * 对象先按键名判：数字/布尔/null 的值本身没有可识别的形态，只能靠键名判定，
 * 否则 { userId: 987654321 } 会原样写进可导出文件。
 */
export function redactDeep(value, depth = 0) {
  if (depth > 6) return '[deep]';
  if (typeof value === 'string') return redactForLog(value);
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = isSensitiveKey(k) ? REDACTED_VALUE : redactDeep(v, depth + 1);
    return out;
  }
  return value;
}
