// 双身份（达人 / 抖店商家）参数唯一来源。
// 各身份的域与页面地址与线上页面一致：
//   达人  → 巨量百应（buyin）授权页与中控台
//   商家  → 抖店（fxg）授权页与中控台
// 两身份的域、登录页、中控台、登录态元素、账号名元素均不同，禁止互相顶替。

export const IDENTITY = Object.freeze({ TALENT: 'talent', MERCHANT: 'merchant' });

export const IDENTITY_DEFS = Object.freeze({
  // 达人（巨量百应）：独立 buyin 域
  talent: {
    key: 'talent',
    label: '达人授权',
    fullLabel: '达人（巨量百应）',
    // 用户指定的确切授权地址
    authorizeUrl: 'https://buyin.jinritemai.com/mpa/account/login?log_out=1&type=24',
    controlUrl: 'https://buyin.jinritemai.com/dashboard/live/control',
    // 登录页域与路径特征（用于识别“达人是否落到 fxg 商家链”）
    loginHost: 'buyin.jinritemai.com',
    loginPathPrefix: '/mpa/account/login',
    controlHost: 'buyin.jinritemai.com',
    controlPathPrefix: '/dashboard/live/control',
    // 达人侧的登录态与账号名元素
    selectors: {
      LOGGED_IN: '[class^="header"]',
      IN_LIVE_CONTROL: '[class^="goodsPanel"]',
      ACCOUNT_NAME: 'span.btn-item-role-exchange-name__title',
    },
    // 登录页正则只认「登录路径」，不能只认域名：
    // 只写域名会把同域的中控台也判成登录页，导致已登录的达人永远连不上。
    loginUrlRegex: /buyin\.jinritemai\.com\/mpa\/account\/login/,
  },
  // 抖店商家：fxg 商家链
  merchant: {
    key: 'merchant',
    label: '抖店商家授权',
    fullLabel: '抖店商家',
    // 用户指定的确切授权地址（from=buyin）；不接受改成裸登录页或 extra.target_url 链
    authorizeUrl: 'https://fxg.jinritemai.com/login/common?from=buyin',
    controlUrl: 'https://fxg.jinritemai.com/ffa/buyin/dashboard/live/control',
    loginHost: 'fxg.jinritemai.com',
    loginPathPrefix: '/login/common',
    controlHost: 'fxg.jinritemai.com',
    controlPathPrefix: '/ffa/buyin/dashboard/live/control',
    // 商家侧的登录态与账号名元素
    selectors: {
      LOGGED_IN: '[class^="index_userName"]',
      IN_LIVE_CONTROL: '[class^="goodsPanel"]',
      ACCOUNT_NAME: '[class^="index_userName"]',
    },
    loginUrlRegex: /fxg\.jinritemai\.com\/login\/common/,
  },
});

export const IDENTITY_KEYS = Object.freeze(Object.keys(IDENTITY_DEFS));

export function isKnownIdentity(v) { return v === IDENTITY.TALENT || v === IDENTITY.MERCHANT; }

export function requireIdentityDef(v) {
  if (!isKnownIdentity(v)) throw new Error(`未知身份：${v}（只接受 talent / merchant）`);
  return IDENTITY_DEFS[v];
}

// 授权落地页可能出现的第三方中转域（SSO / 统一登录）。
// ⚠️ 未取证：抖音真实会被重定向到哪些域，本机没有可复现的抓包证据，
// 所以这里的白名单刻意留空——宁可显式失败并报出实际落地地址，也不猜一个域放行。
// 真机验收若发现被正常重定向到其它域（例如统一登录中转），把该域补进此数组即可，
// 不需要改动判定逻辑。
export const AUTHORIZE_REDIRECT_ALLOWLIST = Object.freeze([]);

// 授权落地页上的「硬阻断」路径：验证码 / 风控 / 封禁 / 拦截。
// 注意不能复用 RISK_OR_ERROR_PATH_PATTERN——它含 login|passport，
// 而授权页路径本身就带 login，套上去会把正确的落地页也判否。
const AUTHORIZE_BLOCKED_PATH =
  /(?:captcha|verification|verify|risk|blocked|forbidden|security|challenge|antispider|interception|denied)/i;

// 授权落地页是否属于该身份。
//
// 严格模式（strict: true）：域 + 登录路径前缀都必须匹配。
// 默认模式（按域归属）：因为真实站点在扫码与会话建立前后会发生「正常重定向」
// （同域换路径、带 ticket 的中转页），严格路径会把正常重定向判成「入口不正确」，
// 用户被挡在门外却看不出原因。默认因此放宽为：
//   1) 落到「另一身份」的登录域或中控台域 → 判否（选达人落 fxg / 选商家落 buyin 都不接受）；
//   2) 同域但命中硬阻断路径（验证码/风控/拦截）→ 判否；
//   3) 同域其余路径 → 放行（容忍正常重定向）；
//   4) 其它域 → 只认 AUTHORIZE_REDIRECT_ALLOWLIST（当前为空，理由见上）。
export function isAuthorizeLandingFor(identity, url, { strict = false } = {}) {
  const def = requireIdentityDef(identity);
  if (typeof url !== 'string' || !url) return false;
  let parsed;
  try { parsed = new URL(url); } catch { return false; }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
  const otherDef = IDENTITY_DEFS[identity === IDENTITY.TALENT ? IDENTITY.MERCHANT : IDENTITY.TALENT];
  if (parsed.host === otherDef.loginHost || parsed.host === otherDef.controlHost) return false;
  if (AUTHORIZE_BLOCKED_PATH.test(parsed.pathname)) return false;
  if (parsed.host === def.loginHost) {
    return strict ? parsed.pathname.startsWith(def.loginPathPrefix) : true;
  }
  return AUTHORIZE_REDIRECT_ALLOWLIST.includes(parsed.host);
}

// 中控台就绪是否属于该身份（域 + 路径 + 登录正则 + 风控词）
export const RISK_OR_ERROR_PATH_PATTERN =
  /(?:captcha|verify|verification|risk|block|blocked|error|forbidden|security|challenge|login|passport|denied|interception|antispider)/i;

export function isControlUrlFor(identity, url) {
  const def = requireIdentityDef(identity);
  if (typeof url !== 'string' || !url) return false;
  let parsed;
  try { parsed = new URL(url); } catch { return false; }
  // 只对 origin+pathname 匹配登录正则：完整 URL 的 query 常带 login_status 等正常字段，
  // 对整串匹配会把已进中控台的页面误杀成「未连接」。
  if (def.loginUrlRegex.test(parsed.origin + parsed.pathname)) return false;
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
  // 风控/错误词只对 pathname 判定：中控台 URL 的 query 里常带 login_status、error_code=0
  // 这类正常字段，对整串匹配会把已经进中控台的页面误杀成「未连接」。
  if (RISK_OR_ERROR_PATH_PATTERN.test(parsed.pathname)) return false;
  if (parsed.host !== def.controlHost) return false;
  return parsed.pathname.startsWith(def.controlPathPrefix);
}

// 跨身份判否：一个身份的地址绝不能判成另一个身份
export function crossIdentityRejected(identity, url) {
  if (!isKnownIdentity(identity)) return false; // 非法身份不推断「另一身份」，交调用方按错误处理
  const other = identity === IDENTITY.TALENT ? IDENTITY.MERCHANT : IDENTITY.TALENT;
  return isControlUrlFor(other, url) || isAuthorizeLandingFor(other, url);
}
