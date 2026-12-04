// 账号记录：从登录 cookie 里推导稳定的账号标识，并把"身份"与"展示名"分开。
//
// 为什么用 cookie 里的身份字段做主键：同一个账号重复扫码必须落到同一条记录，
// 否则用户每扫一次就多一条账号，统计与日志也会被拆成多份。身份字段优先级
// userId > sellerId > merchantSellerId。
//
// 记录里**绝不存 cookie 值**：账号文件（state.json）是会被导出/排查的，
// 登录态单独存在 secrets/ 下。
// 身份字段（唯一清单）：登录态判定与账号主键都引用这里，避免两处口径漂移。
export const COOKIE_ID_KEYS = Object.freeze(['userId', 'sellerId', 'merchantSellerId']);

const cleanId = (v) => String(v ?? '').trim();

/** 从 cookie 列表里取身份字段（第一个命中的键）。 */
export function cookieIdentity(cookies) {
  const map = new Map();
  for (const c of Array.isArray(cookies) ? cookies : []) {
    if (!c || typeof c.name !== 'string') continue;
    if (!map.has(c.name)) map.set(c.name, String(c.value ?? ''));
  }
  const found = {};
  for (const key of COOKIE_ID_KEYS) {
    const v = map.get(key);
    if (v) found[key] = v;
  }
  return found;
}

/**
 * 账号主键：账号_ + 身份值。
 * 拿不到身份字段时返回 null——不能猜一个随机 id，否则同一账号会重复入库。
 */
export function accountIdFromCookies(cookies) {
  const id = cookieIdentity(cookies);
  for (const key of COOKIE_ID_KEYS) {
    if (id[key]) return '账号_' + id[key];
  }
  return null;
}

export const ACCOUNT_STATUSES = Object.freeze(['online', 'offline', 'checking', 'expired', 'unknown']);

export function normalizeAccountRecord(record = {}, now = Date.now()) {
  const id = cleanId(record.id);
  if (!id) throw new Error('账号记录缺少 id');
  const status = ACCOUNT_STATUSES.includes(record.status) ? record.status : 'unknown';
  return {
    id,
    label: cleanId(record.label) || id,
    nickname: cleanId(record.nickname),
    status,
    createdAt: Number(record.createdAt) || now,
    updatedAt: Number(record.updatedAt) || now,
    lastCheckedAt: Number(record.lastCheckedAt) || 0,
    lastMessage: cleanId(record.lastMessage),
    cookieCount: Math.max(0, Number(record.cookieCount) || 0),
    loginCookieHits: Math.max(0, Number(record.loginCookieHits) || 0),
    // 登录态是否落盘：由领域层按磁盘实际存在性回填，不从记录里推断。
    hasCookies: Boolean(record.hasCookies),
  };
}

/** 给前端的账号视图：附加派生字段，但绝不包含 cookie。 */
export function toAccountView(record, stats) {
  return {
    id: record.id,
    label: record.label,
    nickname: record.nickname,
    status: record.status,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    lastCheckedAt: record.lastCheckedAt,
    lastMessage: record.lastMessage,
    cookieCount: record.cookieCount,
    loginCookieHits: record.loginCookieHits,
    hasCookies: Boolean(record.hasCookies),
    stats: stats || null,
  };
}
