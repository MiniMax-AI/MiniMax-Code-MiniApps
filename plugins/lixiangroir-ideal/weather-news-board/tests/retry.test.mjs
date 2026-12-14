/**
 * 服务连通性状态机的自测。
 *
 * 客户端把退避与重连的规则单独放在 <script id="wnb-retry"> 里，这里直接把
 * 那一段原样取出来，在 Node 的 vm 里跑——测的就是页面上真正执行的那份代码，
 * 不复制一份实现，也不会出现两边不同步。
 *
 * 取数、等待、看时间都从外面注入，所以这里能精确数出
 * 「服务一直不可达时页面一共发了多少请求」。
 *
 * 运行（仓库根目录下）：
 *   node --test "plugins/lixiangroir-ideal/weather-news-board/tests/*.test.mjs"
 *
 * 用 Node 内置的 node:test 与 node:assert，不引入任何依赖。
 */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const clientPath = fileURLToPath(new URL('../miniapp/client/index.html', import.meta.url));
const html = await readFile(clientPath, 'utf8');

const match = html.match(/<script id="wnb-retry">([\s\S]*?)<\/script>/);
assert.ok(match, 'index.html 里缺少 <script id="wnb-retry">');
const retrySource = match[1];

vm.runInThisContext(retrySource, { filename: 'wnb-retry.js' });
const retry = globalThis.WNB_RETRY;
assert.ok(retry, '重连脚本没有导出 WNB_RETRY');

/* 让所有 promise 链走完（退避用的是注入的 wait，不会真的睡）。 */
function settle(ms = 60) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* 一个连不上的服务：每次取数都按"服务不在"失败。 */
function makeOfflineLink(overrides = {}) {
  const calls = [];
  const waits = [];
  const states = [];
  const link = retry.createServiceLink({
    fetch(url) {
      calls.push(url);
      return Promise.reject(new Error('connection refused'));
    },
    wait(ms) {
      waits.push(ms);
      /* 请求数到了上限就不再放行，模拟"还在慢慢重试"。 */
      if (calls.length >= 7) return new Promise(() => {});
      return Promise.resolve();
    },
    now() {
      return 0;
    },
    startedAt: 0,
    onState(info) {
      states.push(info);
    },
    ...overrides,
  });
  return { link, calls, waits, states };
}

test('重连脚本是纯计算，不碰浏览器 API', () => {
  assert.doesNotMatch(retrySource, /\bdocument\b/);
  assert.doesNotMatch(retrySource, /\bwindow\b/);
  assert.doesNotMatch(retrySource, /\blocation\b/);
});

test('页面主脚本确实用到了这一段重连代码', () => {
  const main = html.slice(html.indexOf('<script id="wnb-retry">'));
  assert.match(main, /WNB_RETRY\.createServiceLink/);
  assert.match(main, /WNB_RETRY\.isServiceDown/);
  /* 旧的"每个端点各自一套退避"写法不能再出现 */
  assert.doesNotMatch(main, /STARTUP_RETRY_DELAYS/);
  assert.doesNotMatch(main, /startupGraceUntil/);
});

test('退避序列是 400ms 到 10 秒，用完后转 30 秒慢速重试', () => {
  assert.equal(retry.nextDelay(0), 400);
  assert.equal(retry.nextDelay(1), 800);
  assert.equal(retry.nextDelay(2), 1600);
  assert.equal(retry.nextDelay(3), 3200);
  assert.equal(retry.nextDelay(4), 6400);
  assert.equal(retry.nextDelay(5), 10000);
  assert.equal(retry.nextDelay(6), 30000);
  assert.equal(retry.nextDelay(99), 30000);
});

test('上游数据源报错不算服务不可达', () => {
  const upstream = new Error('数据源超时');
  upstream.code = 'upstream_failed';
  assert.equal(retry.isServiceDown(upstream), false);
  assert.equal(retry.isServiceDown(new Error('connection refused')), true);
});

test('服务一直不可达时，总共只发 7 次请求', async () => {
  const { link, calls, waits } = makeOfflineLink();
  const results = await Promise.allSettled([
    link.request('/api/board?source=weather'),
    link.request('/api/board?source=news'),
    link.request('/api/stocks'),
  ]);
  await settle();

  assert.equal(results.length, 3);
  assert.ok(results.every((r) => r.status === 'rejected'), '三个端点都应该失败');

  /* 1 次初始请求 + 6 次退避探测，正好 7 次；
     不是每个端点各跑一遍退避（那会是 21 次）。 */
  assert.equal(calls.length, 7);
  /* 只有探针那个地址被请求过，另外两个端点一次都没发出去 */
  assert.deepEqual([...new Set(calls)], ['/api/board?source=weather']);
  /* 前六次按退避序列等，第七次转慢速重试 */
  assert.deepEqual(waits.slice(0, 6), [400, 800, 1600, 3200, 6400, 10000]);
  assert.equal(waits[6], 30000);
});

test('服务不可达时提示条不会空着——先说启动中，宽限期后说未就绪', async () => {
  const { link, states } = makeOfflineLink();
  await link.request('/api/board?source=weather').catch(() => {});
  await settle();

  assert.ok(states.length > 0, '应该至少通知过一次状态');
  const down = states[states.length - 1];
  assert.equal(down.up, false);
  assert.equal(down.withinGrace, true, '页面刚打开时还在冷启动宽限期内');
  assert.equal(typeof down.delay, 'number');
});

test('冷启动宽限期过了以后，提示条依然出现，只是换成「未就绪」', async () => {
  let clock = 0;
  const { link, states } = makeOfflineLink({
    now() {
      return clock;
    },
  });
  clock = retry.STARTUP_GRACE_MS + 1000;
  await link.request('/api/board?source=weather').catch(() => {});
  await settle();

  const down = states[states.length - 1];
  assert.equal(down.up, false);
  assert.equal(down.withinGrace, false);
});

test('服务回来以后由页面统一刷新，状态回到可用', async () => {
  let calls = 0;
  let recovered = 0;
  const link = retry.createServiceLink({
    fetch() {
      calls += 1;
      /* 第一次是初始请求，第二次是退避探测，第三次探测成功 */
      if (calls <= 2) return Promise.reject(new Error('connection refused'));
      return Promise.resolve({ ok: true });
    },
    wait() {
      return Promise.resolve();
    },
    now() {
      return 0;
    },
    startedAt: 0,
    onRecover() {
      recovered += 1;
    },
  });

  await link.request('/api/board?source=weather').catch(() => {});
  await settle();

  assert.equal(recovered, 1, '服务恢复后应该通知页面刷新一次');
  assert.equal(link.state.up, true);
});

test('服务可用时三个端点各发一次请求', async () => {
  const calls = [];
  const link = retry.createServiceLink({
    fetch(url) {
      calls.push(url);
      return Promise.resolve({ ok: true });
    },
    wait() {
      return Promise.resolve();
    },
    now() {
      return 0;
    },
    startedAt: 0,
  });

  await Promise.all([
    link.request('/api/board?source=weather'),
    link.request('/api/board?source=news'),
    link.request('/api/stocks'),
  ]);

  assert.equal(calls.length, 3);
  assert.equal(link.state.up, true);
});

test('写操作会等服务回来再写，不会直接失败', async () => {
  let calls = 0;
  const link = retry.createServiceLink({
    fetch() {
      calls += 1;
      /* 第一次失败（服务还没起来），之后探测成功 */
      if (calls === 1) return Promise.reject(new Error('connection refused'));
      return Promise.resolve({ ok: true });
    },
    wait() {
      return Promise.resolve();
    },
    now() {
      return 0;
    },
    startedAt: 0,
  });

  await link.request('/api/board?source=weather').catch(() => {});
  const written = await link.request('/api/watchlist', {
    method: 'POST',
    body: { action: 'add', code: 'sh000001' },
    waitForService: true,
  });

  assert.deepEqual(written, { ok: true });
});
