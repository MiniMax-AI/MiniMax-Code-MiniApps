// A1 扫码授权：命中数判据、一账号一上下文、失败/超时/取消都清理干净。
import { readdir, mkdir, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  Authorizer, loginCookieHits, LOGIN_COOKIE_KEYS, MIN_LOGIN_COOKIE_HITS, LOGIN_URL, withCloseTimeout,
} from '../miniapp/node/lib/auth.mjs';
import { test, testAsync, assert, equal, tempDir, fakeClock, summary } from './_harness.mjs';

const t = tempDir('ks-auth-');

const cookie = (name, value = 'v') => ({ name, value, domain: '.kwaixiaodian.com' });
const loginSet = () => [cookie('userId', '1001'), cookie('passToken', 'pt'), cookie('sid', 's')];

test('命中数：关键 cookie 去重计数，空值不算', () => {
  const r = loginCookieHits([cookie('userId'), cookie('userId'), cookie('passToken'), cookie('sid'), cookie('other')]);
  equal(r.hits, 3);
  equal(r.satisfied, true);
  const empty = loginCookieHits([cookie('userId', ''), cookie('passToken')]);
  equal(empty.hits, 1);
  equal(empty.satisfied, false);
});

test('命中数：不足 3 个判未完成，且列出缺失项', () => {
  const r = loginCookieHits([cookie('userId'), cookie('passToken')]);
  equal(r.satisfied, false);
  assert(r.missing.includes('sid'), '缺失项没列出来');
  equal(r.required, MIN_LOGIN_COOKIE_HITS);
});

test('判据清单：身份字段 + 登录 token 系，登录页地址指向快手', () => {
  for (const k of ['userId', 'sellerId', 'merchantSellerId', 'passToken', 'merchantSessionKey', 'kuaishou.shop.b_st', 'sid']) {
    assert(LOGIN_COOKIE_KEYS.includes(k), '缺少关键 cookie：' + k);
  }
  assert(LOGIN_URL.includes('kwaixiaodian.com'), LOGIN_URL);
});

const makeLauncher = (seq, { onLaunch = null } = {}) => {
  const launches = [];
  let closed = 0;
  const factory = () => ({
    async launch({ userDataDir, url }) {
      launches.push({ userDataDir, url });
      onLaunch?.(userDataDir);
      let i = 0;
      return {
        async cookies() {
          const v = seq[Math.min(i, seq.length - 1)];
          i += 1;
          return v;
        },
        async close() { closed += 1; },
      };
    },
  });
  return { factory, launches, closedCount: () => closed };
};

await testAsync('成功：读到 3 个关键 cookie 即返回并落结果', async () => {
  const clock = fakeClock();
  const { factory, launches, closedCount } = makeLauncher([[], [cookie('userId')], loginSet()]);
  const a = new Authorizer({
    dataDir: t.dir,
    launcherFactory: factory,
    now: clock.now,
    sleep: async (ms) => clock.advance(ms),
    pollMs: 100,
  });
  const r = await a.start();
  assert(r.ok, '应成功：' + JSON.stringify(r));
  equal(r.value.hits, 3);
  equal(launches.length, 1);
  assert(launches[0].url === LOGIN_URL, '没有打开登录页');
  equal(closedCount(), 1, '成功后必须关闭上下文');
  const left = (await readdir(t.dir)).filter((n) => n.startsWith('attempt-'));
  equal(left, [], '成功后必须删除临时 profile 目录');
});

await testAsync('每次授权一个全新目录（不复用，杜绝串号）', async () => {
  const clock = fakeClock();
  const dirs = [];
  const { factory } = makeLauncher([loginSet()], { onLaunch: (d) => dirs.push(d) });
  const a = new Authorizer({ dataDir: t.dir, launcherFactory: factory, now: clock.now, sleep: async () => {} });
  await a.start();
  await a.start();
  equal(dirs.length, 2);
  assert(dirs[0] !== dirs[1], '两次授权复用了同一目录');
});

await testAsync('超时：返回可读原因、关闭上下文、删掉目录', async () => {
  const clock = fakeClock();
  const { factory, closedCount } = makeLauncher([[cookie('userId')]]);
  const a = new Authorizer({
    dataDir: t.dir, launcherFactory: factory, now: clock.now,
    sleep: async (ms) => clock.advance(ms), pollMs: 1000, timeoutMs: 3000,
  });
  const r = await a.start();
  assert(!r.ok, '应超时');
  equal(r.error.code, 'AUTH_TIMEOUT');
  assert(r.error.message.includes('扫码'), r.error.message);
  equal(closedCount(), 1);
  const left = (await readdir(t.dir)).filter((n) => n.startsWith('attempt-'));
  equal(left, [], '超时后目录没有清理');
});

await testAsync('取消：返回 AUTH_CANCELLED 并清理', async () => {
  const clock = fakeClock();
  let a = null;
  const { factory, closedCount } = makeLauncher([[]]);
  a = new Authorizer({
    dataDir: t.dir, launcherFactory: factory, now: clock.now,
    sleep: async (ms) => { clock.advance(ms); if (a.isRunning()) a.cancel(); },
    pollMs: 100, timeoutMs: 60000,
  });
  const r = await a.start();
  assert(!r.ok, '应被取消');
  equal(r.error.code, 'AUTH_CANCELLED');
  equal(closedCount(), 1);
});

await testAsync('并发：第二次授权被拒绝，给出可读原因', async () => {
  const clock = fakeClock();
  let release = null;
  const gate = new Promise((r) => { release = r; });
  const { factory } = makeLauncher([[]]);
  const a = new Authorizer({
    dataDir: t.dir, launcherFactory: factory, now: clock.now,
    sleep: async (ms) => { clock.advance(ms); await gate; }, pollMs: 100, timeoutMs: 60000,
  });
  const first = a.start();
  const second = await a.start();
  assert(!second.ok, '第二次应被拒绝');
  equal(second.error.code, 'AUTH_RUNNING');
  a.cancel();
  release();
  await first;
});

await testAsync('没有浏览器：给出可读提示，不抛堆栈', async () => {
  const a = new Authorizer({ dataDir: t.dir, launcherFactory: () => null, now: fakeClock().now });
  const r = await a.start();
  assert(!r.ok, '应失败');
  equal(r.error.code, 'BROWSER_NOT_FOUND');
  assert(r.error.message.includes('Chrome'), r.error.message);
});

await testAsync('启动失败：报 BROWSER_LAUNCH_FAILED 且不留下目录', async () => {
  const factory = () => ({ launch: async () => { throw new Error('profile locked'); } });
  const a = new Authorizer({ dataDir: t.dir, launcherFactory: factory, now: fakeClock().now });
  const r = await a.start();
  assert(!r.ok);
  equal(r.error.code, 'BROWSER_LAUNCH_FAILED');
  assert(r.error.message.includes('profile locked'), r.error.message);
  const left = (await readdir(t.dir)).filter((n) => n.startsWith('attempt-'));
  equal(left, []);
});

await testAsync('启动时清扫上次残留的授权目录（含登录态，不能留）', async () => {
  const stale = path.join(t.dir, 'attempt-stale-0001');
  await mkdir(stale, { recursive: true });
  await writeFile(path.join(stale, 'Cookies'), 'secret', 'utf8');
  const { factory } = makeLauncher([loginSet()]);
  const a = new Authorizer({ dataDir: t.dir, launcherFactory: factory, now: fakeClock().now, sleep: async () => {} });
  await a.start();
  const left = (await readdir(t.dir)).filter((n) => n.startsWith('attempt-'));
  equal(left, [], '残留目录没有被清除');
});

await testAsync('P2-1 关闭超时：close 立即返回时定时器被清掉且已 unref', async () => {
  const timers = [];
  const cleared = [];
  const r = await withCloseTimeout(async () => 'closed', 5000, {
    setTimer: (fn, ms) => {
      const t2 = { fn, ms, unrefed: false, unref() { this.unrefed = true; } };
      timers.push(t2);
      return t2;
    },
    clearTimer: (t2) => cleared.push(t2),
  });
  equal(r, 'closed');
  equal(timers.length, 1);
  equal(cleared.length, 1, '定时器没有被清理（close 立刻返回后仍留存活的 Timeout 句柄）');
  equal(timers[0].unrefed, true, '定时器没有 unref');
});

await testAsync('P2-1 关闭超时：close 挂住时按上限返回，不无限等待', async () => {
  // 守卫定时器是 unref 的（不拖住进程），所以这里自己拿一个定时器把事件循环撑住，
  // 否则独立测试进程会在 10ms 前就空转退出，测不到"按上限返回"。
  const keep = setTimeout(() => {}, 200);
  try {
    const r = await withCloseTimeout(() => new Promise(() => {}), 10);
    equal(r, undefined);
  } finally {
    clearTimeout(keep);
  }
});

test('P2-1 auth 与 backend 的 context 关闭都走同一个带清理的 helper', () => {
  const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
  for (const f of ['miniapp/node/lib/auth.mjs', 'miniapp/node/lib/backend.mjs']) {
    const text = readFileSync(path.join(ROOT, f), 'utf8');
    assert(text.includes('withCloseTimeout('), f + ' 的关闭没有走 withCloseTimeout');
  }
});

summary();
t.cleanup();
