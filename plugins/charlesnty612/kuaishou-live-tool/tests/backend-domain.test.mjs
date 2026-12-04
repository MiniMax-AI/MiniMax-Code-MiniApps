// A5 领域测试：BackendOpener 用注入的登录态在 playwright context 打开后台页。
// 用假 launcher/page，不真起浏览器；验证的是注入与落点报告这条代码路径。
// 真实"是否登录态"的端到端证据在 docs/a5-backend-browser-evidence.md。
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { testAsync, test, assert, equal, tempDir, summary } from './_harness.mjs';
import {
  BACKEND_URLS, profileDirFor, toPlaywrightCookies, BackendOpener,
} from '../miniapp/node/lib/backend.mjs';
import { LiveAssistantDomain } from '../miniapp/node/lib/domain.mjs';
import { Authorizer } from '../miniapp/node/lib/auth.mjs';
import { dirs } from '../miniapp/node/lib/paths.mjs';
import { ok } from '../miniapp/node/lib/result.mjs';

function fakeLauncher({ failLaunch = false, urlOverride = null } = {}) {
  const calls = { launches: [], addCookies: [], gotos: [], closes: 0, listener: null };
  const factory = () => ({
    async launch({ userDataDir, headless }) {
      calls.launches.push({ userDataDir, headless });
      if (failLaunch) throw new Error('boom');
      const page = {
        async goto(url) { calls.gotos.push(url); },
        async waitForTimeout() {},
        async title() { return 'FAKE TITLE'; },
        url() { return urlOverride || calls.gotos[calls.gotos.length - 1] || ''; },
      };
      const context = {
        pages: () => [page],
        newPage: async () => page,
        addCookies: async (arr) => { calls.addCookies.push(arr); },
        close: async () => { calls.closes += 1; },
        on: (evt, fn) => { if (evt === 'close') calls.listener = fn; },
      };
      return context;
    },
  });
  return { factory, calls };
}

const COOKIES = [
  { name: 'userId', value: '123', domain: '.kwaixiaodian.com', path: '/', httpOnly: true, secure: true, sameSite: 'Lax' },
  { name: 'passToken', value: 'abc', domain: '.kwaixiaodian.com', path: '/', expires: 1999999999999 },
];

test('profile 目录稳定、账号隔离、不含原始账号串', () => {
  const a = profileDirFor('/data', '账号_123');
  const b = profileDirFor('/data', '账号_123');
  const c = profileDirFor('/data', '账号_456');
  equal(a, b, '同账号 profile 不稳定');
  assert(a !== c, '不同账号共用了 profile');
  assert(!a.includes('账号_'), 'profile 路径泄露了账号 id');
  assert(a.startsWith(path.join('/data', 'backend-profiles')), 'profile 不在约定目录');
});

test('cookie 转换：域/路径/安全属性保留，expires 毫秒转秒', () => {
  const out = toPlaywrightCookies(COOKIES);
  equal(out.length, 2);
  equal(out[0].name, 'userId');
  equal(out[0].value, '123');
  equal(out[0].domain, '.kwaixiaodian.com');
  equal(out[0].path, '/');
  equal(out[0].httpOnly, true);
  equal(out[0].secure, true);
  equal(out[0].sameSite, 'Lax');
  equal(out[1].expires, Math.floor(1999999999999 / 1000), 'expires 未从毫秒转秒');
});

test('cookie 转换：没有 domain 的 cookie 一律丢弃，不按目标页域兜底', () => {
  const out = toPlaywrightCookies([
    { name: 'x', value: 'y' },
    { name: '有域', value: 'z', domain: '.kwaixiaodian.com' },
  ]);
  equal(out.length, 1, '缺 domain 的 cookie 没有被丢弃');
  equal(out[0].name, '有域');
  equal(out[0].path, '/');
  assert(!out.some((c) => c.url), '仍有 cookie 按 url 兜底注入到快手域');
});

testAsync('登录态全是无 domain 的 cookie：返回 NO_COOKIES，不启动浏览器', async () => {
  const { factory, calls } = fakeLauncher();
  const opener = new BackendOpener({ dataDir: '/data', launcherFactory: factory });
  const r = await opener.open({ accountId: '账号_1', which: 'cps', cookies: [{ name: 'x', value: 'y' }] });
  equal(r.ok, false);
  equal(r.error.code, 'NO_COOKIES');
  equal(calls.launches.length, 0, '无可用 cookie 却起了浏览器');
});

testAsync('无 cookie 时返回 NO_COOKIES，不起浏览器', async () => {
  const { factory, calls } = fakeLauncher();
  const opener = new BackendOpener({ dataDir: '/data', launcherFactory: factory });
  const r = await opener.open({ accountId: '账号_1', which: 'cps', cookies: [] });
  equal(r.ok, false);
  equal(r.error.code, 'NO_COOKIES');
  equal(calls.launches.length, 0, '无 cookie 却起了浏览器');
});

testAsync('打开 CPS：注入 cookie 到可见 persistent context 并打开官方 URL', async () => {
  const { factory, calls } = fakeLauncher();
  const opener = new BackendOpener({ dataDir: '/data', launcherFactory: factory });
  const r = await opener.open({ accountId: '账号_123', which: 'cps', cookies: COOKIES });
  equal(r.ok, true, '打开失败');
  equal(calls.launches.length, 1, '没起浏览器');
  equal(calls.launches[0].headless, false, '不是可见窗口');
  equal(calls.addCookies.length, 1, '没有注入 cookie');
  equal(calls.addCookies[0].length, 2, '注入 cookie 数不对');
  equal(calls.gotos[0], BACKEND_URLS.cps, '打开的 URL 不对');
  equal(r.value.cookieCount, 2);
  equal(r.value.atLogin, false, 'fake 落点不应是登录页');
  equal(r.value.reused, false);
});

testAsync('同一账号第二次打开复用 context，不重复起浏览器', async () => {
  const { factory, calls } = fakeLauncher();
  const opener = new BackendOpener({ dataDir: '/data', launcherFactory: factory });
  await opener.open({ accountId: '账号_123', which: 'cps', cookies: COOKIES });
  const r2 = await opener.open({ accountId: '账号_123', which: 'zs', cookies: COOKIES });
  equal(r2.ok, true);
  equal(calls.launches.length, 1, '重复起了浏览器');
  equal(r2.value.reused, true, '没有标记复用');
  equal(calls.gotos[1], BACKEND_URLS.zs, '第二次没打开 ZS');
});

testAsync('落点是登录页时 atLogin=true', async () => {
  const loginUrl = 'https://login.kwaixiaodian.com/?redirect_url=zs';
  const { factory } = fakeLauncher({ urlOverride: loginUrl });
  const opener = new BackendOpener({ dataDir: '/data', launcherFactory: factory });
  const r = await opener.open({ accountId: '账号_1', which: 'zs', cookies: COOKIES });
  equal(r.ok, true);
  equal(r.value.atLogin, true, '没识别出登录页落点');
});

testAsync('浏览器启动失败返回 BROWSER_LAUNCH_FAILED', async () => {
  const { factory } = fakeLauncher({ failLaunch: true });
  const opener = new BackendOpener({ dataDir: '/data', launcherFactory: factory });
  const r = await opener.open({ accountId: '账号_1', which: 'cps', cookies: COOKIES });
  equal(r.ok, false);
  equal(r.error.code, 'BROWSER_LAUNCH_FAILED');
});

await testAsync('P1-4 同账号并发 open：只 launch 一次，第二次复用同一 context', async () => {
  const { factory, calls } = fakeLauncher();
  const opener = new BackendOpener({ dataDir: '/data', launcherFactory: factory });
  const [r1, r2] = await Promise.all([
    opener.open({ accountId: '账号_并发', which: 'cps', cookies: COOKIES }),
    opener.open({ accountId: '账号_并发', which: 'zs', cookies: COOKIES }),
  ]);
  equal(r1.ok, true, '第一个 open 失败：' + JSON.stringify(r1));
  equal(r2.ok, true, '第二个 open 失败：' + JSON.stringify(r2));
  equal(calls.launches.length, 1, '并发 open 起了两个浏览器（先起的 context 会永久泄漏）');
  equal(opener.contexts.size, 1, '上下文被覆盖成多条');
  equal([r1.value.reused, r2.value.reused].filter(Boolean).length, 1, '应恰好一个复用');
});

await testAsync('P1-4 首次 open 失败不留在途占位：第二次必须重新 launch 并成功', async () => {
  let n = 0;
  let launches = 0;
  const factory = () => ({
    async launch() {
      launches += 1;
      n += 1;
      if (n === 1) throw new Error('profile locked');
      const page = {
        async goto() {}, async waitForTimeout() {}, async title() { return 'FAKE TITLE'; },
        url() { return 'https://cps.kwaixiaodian.com/ok'; },
      };
      return {
        pages: () => [page], newPage: async () => page,
        addCookies: async () => {}, close: async () => {}, on: () => {},
      };
    },
  });
  const opener = new BackendOpener({ dataDir: '/data', launcherFactory: factory });
  const first = await opener.open({ accountId: '账号_重试', which: 'cps', cookies: COOKIES });
  equal(first.ok, false);
  equal(first.error.code, 'BROWSER_LAUNCH_FAILED');
  equal(opener.opening.size, 0, '失败的 launch 留下了在途占位（第二次 open 会复用这次失败）');
  const second = await opener.open({ accountId: '账号_重试', which: 'cps', cookies: COOKIES });
  equal(second.ok, true, '第二次 open 没有重新 launch：' + JSON.stringify(second));
  equal(launches, 2, '第二次没有真正重新 launch');
  equal(opener.contexts.size, 1);
});

testAsync('dispose 关闭所有已打开的浏览器 context', async () => {
  const { factory, calls } = fakeLauncher();
  const opener = new BackendOpener({ dataDir: '/data', launcherFactory: factory });
  await opener.open({ accountId: 'a', which: 'cps', cookies: COOKIES });
  await opener.open({ accountId: 'b', which: 'zs', cookies: COOKIES });
  await opener.dispose();
  equal(calls.closes, 2, '没有关闭全部 context');
  equal(opener.contexts.size, 0);
});

const t4 = tempDir('ks-be-domain-');
await testAsync('P2-2 不存在的账号调用 openBackend：返回 ACCOUNT_NOT_FOUND，不抛 TypeError', async () => {
  const authorizer = new Authorizer({
    dataDir: dirs(t4.dir).authProfiles,
    launcherFactory: () => ({ async launch() { return { async cookies() { return []; }, async close() {} }; } }),
    timeoutMs: 5000, pollMs: 10,
  });
  const d = new LiveAssistantDomain({
    dataDir: t4.dir, authorizer,
    clientFactory: () => ({ async sysInfo() { return ok({ result: 1 }); } }), checkTimeoutMs: 3000,
  });
  await d.init();
  const r = await d.openBackend({ accountId: '账号_不存在', which: 'zs' });
  assert(!r.ok, '不存在账号应失败');
  equal(r.error.code, 'ACCOUNT_NOT_FOUND');
  await d.dispose();
});

await testAsync('P1-5 removeAccount：关窗口 + 删 backend-profiles 登录目录，删后重开必须重新 launch', async () => {
  const dir = tempDir('ks-backend-remove-');
  try {
    const { factory, calls } = fakeLauncher();
    const opener = new BackendOpener({ dataDir: dir.dir, launcherFactory: factory });
    const opened = await opener.open({ accountId: '账号_9', which: 'cps', cookies: COOKIES });
    equal(opened.ok, true, '前置：打开应成功');
    const profile = profileDirFor(dir.dir, '账号_9');
    await mkdir(profile, { recursive: true });
    await writeFile(path.join(profile, 'Cookies'), '{"token":"x"}', 'utf8');
    assert(existsSync(profile), '前置：profile 目录应已存在');

    await opener.removeAccount('账号_9');

    equal(calls.closes, 1, '后台窗口没被关闭');
    equal(existsSync(profile), false, 'backend-profiles 登录目录仍留在盘上（登录态没清）');

    // 删完再打开必须重新 launch：不能复用已被删掉 profile 的陈旧 context。
    const again = await opener.open({ accountId: '账号_9', which: 'cps', cookies: COOKIES });
    equal(again.ok, true, '删号后重开失败');
    equal(calls.launches.length, 2, '删号后再次打开没有重新启动浏览器');
  } finally { dir.cleanup(); }
});

summary();
