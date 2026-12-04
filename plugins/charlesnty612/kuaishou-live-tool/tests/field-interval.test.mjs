// 场控间隔：从界面填入 → 路由透传 → 领域校验 → 真正驱动调度定时器。
// 「填了不生效」是本文件要抓的核心缺陷：domain 曾把调度间隔硬编码为 15000。
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { LiveAssistantDomain } from '../miniapp/node/lib/domain.mjs';
import { Authorizer } from '../miniapp/node/lib/auth.mjs';
import { dirs } from '../miniapp/node/lib/paths.mjs';
import { ok } from '../miniapp/node/lib/result.mjs';
import { testAsync, test, assert, equal, tempDir, summary } from './_harness.mjs';
import { clientSource } from './_client-source.mjs'; // 取法：前端已拆片，改从拼接源读取，断言不变

const t = tempDir('ks-field-interval-');
const loginCookies = () => ([
  { name: 'userId', value: '50050001', domain: '.kwaixiaodian.com' },
  { name: 'passToken', value: 'pt', domain: '.kwaixiaodian.com' },
  { name: 'sid', value: 's', domain: '.kwaixiaodian.com' },
]);
const makeClient = () => ({
  async sysInfo() { return ok({ result: 1, data: { sellerName: '测试小店' } }); },
  async waitOnSale() { return ok({ result: 1, data: { liveStreamId: 9001 } }); },
  async commentPublish() { return ok({ result: 1 }); },
});
const makeTimers = () => {
  const q = [];
  return {
    q,
    setTimeout(fn, ms) { q.push({ fn, ms }); return q.length; },
    clearTimeout() {},
    async flush(n = 1) { for (let i = 0; i < n && q.length; i += 1) { const item = q.shift(); await item.fn(); } },
  };
};
const setup = async (dir) => {
  const timers = makeTimers();
  const authorizer = new Authorizer({
    dataDir: dirs(dir).authProfiles,
    launcherFactory: () => ({ async launch() { return { async cookies() { return loginCookies(); }, async close() {} }; } }),
    timeoutMs: 5000, pollMs: 10,
  });
  const d = new LiveAssistantDomain({
    dataDir: dir, authorizer, clientFactory: () => makeClient(),
    checkTimeoutMs: 3000, rotationTimers: timers, followSleep: async () => {},
  });
  await d.init();
  await d.authorize({});
  await d.saveFieldMsgs({ accountId: ACCOUNT, text: '欢迎来到直播间\n点关注不迷路' });
  return { d, timers };
};
const ACCOUNT = '账号_50050001';

await testAsync('领域层：传入 5000ms 后，视图回报生效的间隔', async () => {
  const { d } = await setup(path.join(t.dir, 'view'));
  const r = await d.startFieldControl({ accountId: ACCOUNT, intervalMs: 5000 });
  assert(r.ok, JSON.stringify(r));
  equal(r.value.intervalMs, 5000, '视图没有回报生效间隔');
  await d.dispose();
});

await testAsync('调度实证：假定时器收到的下一次唤醒是 5000ms，不是硬编码 15000', async () => {
  const { d, timers } = await setup(path.join(t.dir, 'schedule'));
  await d.startFieldControl({ accountId: ACCOUNT, intervalMs: 5000 });
  const first = timers.q.shift();
  equal(first.ms, 0, '首拍应立即执行');
  await first.fn();
  const next = timers.q[timers.q.length - 1];
  assert(next, '没有排下一次调度');
  equal(next.ms, 5000, '下一次调度没有使用填入的间隔');
  await d.dispose();
});

await testAsync('调度实证：另一个值 9000ms 同样作用到调度', async () => {
  const { d, timers } = await setup(path.join(t.dir, 'schedule2'));
  await d.startFieldControl({ accountId: ACCOUNT, intervalMs: 9000 });
  const first = timers.q.shift();
  await first.fn();
  equal(timers.q[timers.q.length - 1].ms, 9000);
  equal((await d.fieldControlView(ACCOUNT)).intervalMs, 9000);
  await d.dispose();
});

await testAsync('非法值：低于下限明确拒绝，不悄悄夹到下限', async () => {
  const { d } = await setup(path.join(t.dir, 'low'));
  const r = await d.startFieldControl({ accountId: ACCOUNT, intervalMs: 1000 });
  assert(!r.ok, '低于下限应拒绝');
  equal(r.error.code, 'BAD_REQUEST');
  assert(r.error.message.includes('秒'), r.error.message);
  assert(r.error.message.includes('3'), r.error.message);
  await d.dispose();
});

await testAsync('非法值：高于上限明确拒绝；非数字也拒绝', async () => {
  const { d } = await setup(path.join(t.dir, 'high'));
  const high = await d.startFieldControl({ accountId: ACCOUNT, intervalMs: 3600001 });
  assert(!high.ok && high.error.code === 'BAD_REQUEST', JSON.stringify(high));
  assert(high.error.message.includes('3600'), high.error.message);
  const bad = await d.startFieldControl({ accountId: ACCOUNT, intervalMs: 'abc' });
  assert(!bad.ok && bad.error.code === 'BAD_REQUEST', JSON.stringify(bad));
  await d.dispose();
});

test('界面与路由：有间隔输入框、路由透传 intervalMs', () => {
  const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
  const html = readFileSync(path.join(ROOT, 'miniapp/client/index.html'), 'utf8');
  const js = clientSource(); // 取法变更：原为 readFileSync(app.js)，现按 server 顺序拼接分片
  const server = readFileSync(path.join(ROOT, 'miniapp/node/server.mjs'), 'utf8');
  assert(html.includes('id="field-interval"'), '缺少场控间隔输入框');
  assert(js.includes('intervalMs:'), '启动请求没有透传间隔');
  const route = server.slice(server.indexOf("'/api/follow/field-control/start'"), server.indexOf("'/api/follow/field-control/start'") + 400);
  assert(route.includes('intervalMs'), '服务端路由没有读取 intervalMs');
});

t.cleanup();
await testAsync('P3-2 非法间隔文案同时写明接口单位毫秒与秒范围', async () => {
  const { d } = await setup(path.join(t.dir, 'interval-unit'));
  const low = await d.startFieldControl({ accountId: ACCOUNT, intervalMs: 1000 });
  assert(!low.ok);
  assert(low.error.message.includes('毫秒'), low.error.message);
  assert(low.error.message.includes('秒'), low.error.message);
  const bad = await d.startFieldControl({ accountId: ACCOUNT, intervalMs: 'abc' });
  assert(!bad.ok);
  assert(bad.error.message.includes('毫秒'), bad.error.message);
  assert(bad.error.message.includes('秒'), bad.error.message);
  await d.dispose();
});

summary();
