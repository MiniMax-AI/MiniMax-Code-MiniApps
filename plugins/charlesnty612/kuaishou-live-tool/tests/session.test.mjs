// 会话构造：UA/Referer/Origin、按域携带 cookie、Set-Cookie 吸收。
import { buildSession, CookieJar, normalizeCookies, UA, AREAS, endpoint, areaConfig } from '../miniapp/node/lib/ks-session.mjs';
import { test, assert, equal, summary } from './_harness.mjs';

const cookies = [
  { name: 'userId', value: '1001', domain: '.kwaixiaodian.com' },
  { name: 'passToken', value: 'pt-abc', domain: '.kwaixiaodian.com' },
  { name: 'kuaishou.shop.b_st', value: 'bst-1', domain: '.kuaishou.com' },
  { name: 'sid', value: 'sid-9', domain: 'cps.kwaixiaodian.com' },
];

test('按域构造：三个域头与浏览器一致', () => {
  const cps = buildSession({ cookies, area: 'cps' });
  equal(cps.headers['user-agent'], UA);
  equal(cps.headers.referer, AREAS.cps.referer);
  equal(cps.headers.origin, 'https://cps.kwaixiaodian.com');
  const zs = buildSession({ cookies, area: 'zs' });
  equal(zs.headers.referer, AREAS.zs.referer);
  equal(zs.headers.origin, 'https://zs.kwaixiaodian.com');
});

test('cookie 域匹配：只有命中该域的 cookie 才随请求发出', () => {
  const s = buildSession({ cookies, area: 'cps' });
  const header = s.jar.headerFor('https://cps.kwaixiaodian.com/rest/x');
  assert(header.includes('userId=1001'), header);
  assert(header.includes('passToken=pt-abc'), header);
  assert(header.includes('sid=sid-9'), header);
  assert(!header.includes('kuaishou.shop.b_st'), '不该带的域被带上了：' + header);

  const headerZs = s.jar.headerFor('https://zs.kwaixiaodian.com/rest/y');
  assert(headerZs.includes('userId=1001'), headerZs);
  assert(!headerZs.includes('sid=sid-9'), '精确域 cookie 不该跨子域：' + headerZs);

  const headerLogin = s.jar.headerFor('https://login.kuaishou.com/x');
  assert(headerLogin.includes('kuaishou.shop.b_st=bst-1'), 'kuaishou 域的登录 cookie 没被带上：' + headerLogin);
  assert(!headerLogin.includes('userId=1001'), 'kwaixiaodian 的 cookie 不该发到其他域：' + headerLogin);
});

test('cookie 路径：长路径优先且不跨路径', () => {
  const jar = new CookieJar([
    { name: 'a', value: '1', domain: '.kwaixiaodian.com', path: '/' },
    { name: 'b', value: '2', domain: '.kwaixiaodian.com', path: '/pc' },
  ]);
  const h = jar.headerFor('https://cps.kwaixiaodian.com/pc/x');
  equal(h, 'b=2; a=1');
  const h2 = jar.headerFor('https://cps.kwaixiaodian.com/other');
  equal(h2, 'a=1');
});

test('cookie 形态：非数组被明确拒绝并给出原因（不静默裸奔）', () => {
  const r = normalizeCookies({ userId: '1' });
  equal(r.cookies, []);
  assert(typeof r.reason === 'string' && r.reason.length > 0, '没有给出原因');
  const s = buildSession({ cookies: { userId: '1' }, area: 'cps' });
  equal(s.jar.size, 0);
  assert(s.cookieWarning, '会话上没有留下告警');
});

test('cookie 形态：缺 name/value 的条目被丢弃并计数', () => {
  const r = normalizeCookies([{ name: 'ok', value: '1' }, { name: '', value: '2' }, { value: '3' }, null]);
  equal(r.cookies.length, 1);
  equal(r.dropped, 3);
});

test('cookie 默认域：没写域的按 kwaixiaodian 处理', () => {
  const s = buildSession({ cookies: [{ name: 'x', value: '1' }], area: 'cps' });
  assert(s.jar.headerFor('https://cps.kwaixiaodian.com/a').includes('x=1'), '默认域不生效');
});

test('Set-Cookie：同名覆盖，Max-Age=0 视为删除', () => {
  const jar = new CookieJar([{ name: 'sid', value: 'old', domain: '.kwaixiaodian.com', path: '/' }]);
  const headers = { getSetCookie: () => ['sid=newer; Path=/; Domain=.kwaixiaodian.com'] };
  jar.absorbSetCookie(headers);
  assert(jar.headerFor('https://cps.kwaixiaodian.com/x').includes('sid=newer'), '没有更新');
  jar.absorbSetCookie({ getSetCookie: () => ['sid=gone; Path=/; Domain=.kwaixiaodian.com; Max-Age=0'] });
  assert(!jar.headerFor('https://cps.kwaixiaodian.com/x').includes('sid='), '没有删除');
});

test('P2-3 域名归一：前导点与大小写不同的同名 cookie 只留一条', () => {
  const jar = new CookieJar([
    { name: 'sid', value: 'old', domain: '.kwaixiaodian.com', path: '/' },
    { name: 'sid', value: 'new', domain: 'kwaixiaodian.com', path: '/' },
    { name: 'uid', value: '1', domain: '.KWAIXIAODIAN.COM', path: '/' },
    { name: 'uid', value: '2', domain: '.kwaixiaodian.com', path: '/' },
  ]);
  equal(jar.size, 2, '同名同域的 cookie 没有去重');
  const h = jar.headerFor('https://cps.kwaixiaodian.com/x');
  equal(h.split('; ').length, 2, '同一个 cookie 被发了两遍：' + h);
  assert(h.includes('sid=new'), h);
  assert(h.includes('uid=2'), h);
  assert(!h.includes('uid=1'), '旧值仍被发送：' + h);
  jar.remove('sid', 'KWAIXIAODIAN.COM', '/');
  equal(jar.size, 1, 'remove 没有按归一后的域删除');
});

test('endpoint：拼接查询参数，跳过空值', () => {
  const s = buildSession({ cookies: [], area: 'cps' });
  const u = endpoint(s, '/rest/x', { a: 1, b: null, c: 'z z' });
  assert(u.startsWith('https://cps.kwaixiaodian.com/rest/x?'), u);
  assert(u.includes('a=1'), u);
  assert(!u.includes('b='), u);
  assert(u.includes('c=z+z') || u.includes('c=z%20z'), u);
});

test('域名覆盖：本地联调可指向替身，默认仍是官方域', () => {
  equal(areaConfig('zs').base, 'https://zs.kwaixiaodian.com');
  equal(areaConfig('zs', { zs: 'http://127.0.0.1:9000' }).base, 'http://127.0.0.1:9000');
  const s = buildSession({ cookies: [], area: 'zs', overrides: { zs: 'http://127.0.0.1:9000/' } });
  equal(s.base, 'http://127.0.0.1:9000');
});

summary();
