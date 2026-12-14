// 会话构造：cookie 注入、UA / Referer / Origin、域匹配。
//
// 为什么自己实现 cookie jar：Node 的 fetch 没有 cookie 容器，跨请求登录态必须
// 自己按域携带。快手是多域登录态（kwaixiaodian / kuaishou / chenzhongtech / syt），
// 每个 cookie 必须按**自己的域**随请求发出——统一降级成单一域会让依赖别的域的
// 接口缺 cookie，表现为"偶发 401"。
//
// 三个域头必须与浏览器页面一致：平台会校验 Referer/Origin 与登录态是否匹配，
// 只带 UA 的请求容易被判成异常来源。

export const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36';

export const AREAS = Object.freeze({
  cps: Object.freeze({
    base: 'https://cps.kwaixiaodian.com',
    referer: 'https://cps.kwaixiaodian.com/pc/promoter/selection-center/home',
    origin: 'https://cps.kwaixiaodian.com',
    label: '选品中心',
  }),
  zs: Object.freeze({
    base: 'https://zs.kwaixiaodian.com',
    referer: 'https://zs.kwaixiaodian.com/page/helper',
    origin: 'https://zs.kwaixiaodian.com',
    label: '直播助手',
  }),
});

export const AREA_NAMES = Object.freeze(Object.keys(AREAS));

/**
 * 域名归一：去空白、转小写、去前导点。存储形态保持原样（playwright 需要原始 domain），
 * 只在**比较**时归一——否则 ".kwaixiaodian.com" 与 "kwaixiaodian.com"、大小写不同的
 * 同名 cookie 会同时留在 jar 里，headerFor 把同一个 cookie 发两遍。
 */
const normDomain = (d) => String(d ?? '').trim().toLowerCase().replace(/^\./, '');

/** 允许通过环境变量把接口域名指向本地替身（仅本地联调/自测；默认官方域名）。 */
export function areaConfig(area, overrides = {}) {
  const name = AREA_NAMES.includes(area) ? area : 'cps';
  const base = overrides[name] || AREAS[name].base;
  return { ...AREAS[name], base: String(base).replace(/\/+$/, '') };
}

const isHostOf = (host, domain) => {
  const h = String(host || '').toLowerCase();
  const d = String(domain || '').toLowerCase().replace(/^\./, '');
  if (!d) return false;
  return h === d || h.endsWith('.' + d);
};

/**
 * 校验并规范化 cookie 形态。只接受 [{name, value, domain?, path?}]。
 * 传入非数组（例如直接把 dict 传进来）时必须**明确拒绝并返回原因**——
 * 静默返回空 jar 会让后续请求全部 401，而日志里看不出"cookie 根本没装上"。
 */
export function normalizeCookies(input) {
  if (!Array.isArray(input)) {
    return { cookies: [], dropped: 0, reason: 'cookie 不是数组，未注入任何 cookie' };
  }
  const out = [];
  let dropped = 0;
  for (const c of input) {
    if (!c || typeof c !== 'object') { dropped++; continue; }
    const name = typeof c.name === 'string' ? c.name.trim() : '';
    if (!name || c.value === undefined || c.value === null) { dropped++; continue; }
    out.push({
      name,
      value: String(c.value),
      domain: typeof c.domain === 'string' && c.domain.trim() ? c.domain.trim() : '.kwaixiaodian.com',
      path: typeof c.path === 'string' && c.path.trim() ? c.path.trim() : '/',
    });
  }
  return { cookies: out, dropped, reason: null };
}

export class CookieJar {
  constructor(cookies = []) {
    this.cookies = [];
    for (const c of normalizeCookies(cookies).cookies) this.set(c);
  }

  get size() { return this.cookies.length; }

  set(cookie) {
    const dom = normDomain(cookie.domain);
    const idx = this.cookies.findIndex((c) => c.name === cookie.name && normDomain(c.domain) === dom && c.path === cookie.path);
    if (idx >= 0) this.cookies[idx] = cookie;
    else this.cookies.push(cookie);
  }

  remove(name, domain, path) {
    const dom = normDomain(domain);
    this.cookies = this.cookies.filter((c) => !(c.name === name && normDomain(c.domain) === dom && (path === undefined || c.path === path)));
  }

  /** 按 RFC 6265 的口径为某个 URL 生成 Cookie 头：域匹配 + 路径前缀，长路径优先。 */
  headerFor(url) {
    let u;
    try { u = new URL(String(url)); } catch { return ''; }
    const host = u.hostname;
    const pathName = u.pathname || '/';
    const picked = this.cookies.filter((c) => {
      if (!isHostOf(host, c.domain)) return false;
      const p = c.path || '/';
      if (p === '/') return true;
      return pathName === p || pathName.startsWith(p.endsWith('/') ? p : p + '/');
    });
    picked.sort((a, b) => (b.path || '/').length - (a.path || '/').length);
    return picked.map((c) => c.name + '=' + c.value).join('; ');
  }

  /** 吸收响应的 Set-Cookie（保持登录态新鲜；分号属性只取 Domain/Path/Max-Age）。 */
  absorbSetCookie(headers) {
    if (!headers) return 0;
    let list = [];
    try {
      if (typeof headers.getSetCookie === 'function') list = headers.getSetCookie() || [];
      else {
        const raw = typeof headers.get === 'function' ? headers.get('set-cookie') : null;
        if (raw) list = [raw];
      }
    } catch { list = []; }
    let n = 0;
    for (const line of list) {
      const parts = String(line).split(';').map((s) => s.trim());
      const first = parts.shift() || '';
      const eq = first.indexOf('=');
      if (eq <= 0) continue;
      const name = first.slice(0, eq).trim();
      const value = first.slice(eq + 1).trim();
      let domain = null;
      let path = '/';
      let expired = false;
      for (const attr of parts) {
        const [k, ...rest] = attr.split('=');
        const key = k.trim().toLowerCase();
        const v = rest.join('=').trim();
        if (key === 'domain' && v) domain = v;
        else if (key === 'path' && v) path = v;
        else if (key === 'max-age' && Number(v) <= 0) expired = true;
      }
      const dom = domain || '.kwaixiaodian.com';
      if (expired) this.remove(name, dom, path);
      else { this.set({ name, value, domain: dom, path }); n++; }
    }
    return n;
  }
}

/**
 * 构造一个已注入登录态的会话对象。
 * 返回的 headers 是「该域固定头」，Cookie 由调用方按实际 URL 从 jar 取。
 */
export function buildSession({ cookies, area = 'cps', overrides = {} } = {}) {
  const cfg = areaConfig(area, overrides);
  const normalized = normalizeCookies(cookies);
  return {
    area: AREA_NAMES.includes(area) ? area : 'cps',
    base: cfg.base,
    referer: cfg.referer,
    origin: cfg.origin,
    headers: {
      'user-agent': UA,
      referer: cfg.referer,
      origin: cfg.origin,
      accept: 'application/json, text/plain, */*',
      'accept-language': 'zh-CN,zh;q=0.9',
    },
    jar: new CookieJar(normalized.cookies),
    cookieWarning: normalized.reason,
    droppedCookies: normalized.dropped,
  };
}

/** 该 area 的接口全地址（后续阶段的写接口也用同一构造）。 */
export function endpoint(sessionLike, path, query) {
  const base = String(sessionLike.base).replace(/\/+$/, '');
  const url = new URL(base + path);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null) continue;
      url.searchParams.set(k, String(v));
    }
  }
  return url.toString();
}
