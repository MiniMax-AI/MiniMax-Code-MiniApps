// 轮换的编排层：定时器、账号单例、暂停/停止、任务留痕、HTTP 路由。
//
// 这一层最容易被写成「看起来停了」：状态改了但定时器还挂着，或者锁没放掉、
// 用户点别的操作一直被告知账号忙。所以每个用例都断言三件事：状态、定时器、锁。
import path from 'node:path';
import { LiveAssistantDomain } from '../miniapp/node/lib/domain.mjs';
import { Authorizer } from '../miniapp/node/lib/auth.mjs';
import { dirs } from '../miniapp/node/lib/paths.mjs';
import { ok, fail, AppError } from '../miniapp/node/lib/result.mjs';
import { start } from '../miniapp/node/server.mjs';
import { testAsync, assert, equal, tempDir, summary } from './_harness.mjs';

const t = tempDir('ks-rotation-domain-');

const loginCookies = () => ([
  { name: 'userId', value: '10010001', domain: '.kwaixiaodian.com' },
  { name: 'passToken', value: 'pt', domain: '.kwaixiaodian.com' },
  { name: 'sid', value: 's', domain: '.kwaixiaodian.com' },
]);

const fakeLauncher = () => () => ({
  async launch() { return { async cookies() { return loginCookies(); }, async close() {} }; },
});

const cards = (ids, sold = {}) => ids.map((id) => ({
  commodityId: id,
  dataIndexAreaList: [{ key: '成交/库存', value: (sold[id] === undefined ? 0 : sold[id]) + '/5000' }],
}));

/**
 * 平台替身：onsale 按脚本返回，waitOnSale 默认给同一个直播间，
 * recordStart 记录每次讲解的商品（不区分写操作是否"真实"——这里本来就没有真实账号）。
 */
const makeClient = (script = {}) => {
  const calls = { onsale: 0, wait: 0, start: [], modify: [] };
  const pick = (seq, i, fallback) => {
    if (typeof seq === 'function') return seq(i);
    if (Array.isArray(seq)) { if (!seq.length) return fallback; return seq[Math.min(i, seq.length - 1)]; }
    if (seq !== undefined) return seq;
    return fallback;
  };
  return {
    calls,
    async sysInfo() { return ok({ result: 1, data: { sellerName: '测试小店' } }); },
    async searchItems(payload) {
      const kw = String(payload.keyWord || '');
      if (/^\d+$/.test(kw)) {
        return ok({ result: 1, data: { itemList: [{ relItemId: kw, distributeItemId: 'd' + kw, itemTitle: '商品' + kw, zkFinalPrice: '10', soldCountThirtyDays: '9' }] } });
      }
      return ok({ result: 1, data: { itemList: [] } });
    },
    async onsale() {
      const i = calls.onsale; calls.onsale += 1;
      return pick(script.onsale, i, ok({ result: 1, data: { commodityCardList: [] } }));
    },
    async waitOnSale() {
      const i = calls.wait; calls.wait += 1;
      return pick(script.waitOnSale, i, ok({ result: 1, data: { liveStreamId: 9001 } }));
    },
    async recordStart(args) {
      const i = calls.start.length; calls.start.push(Number(args.itemId));
      return pick(script.start, i, ok({ result: 1 }));
    },
    async cartModify(args) { calls.modify.push(args); return ok({ result: 1 }); },
  };
};

/** 手动定时器：只记录回调，由测试决定什么时候跑（不真等 15 秒）。 */
const makeTimers = () => {
  const tasks = [];
  const cleared = [];
  return {
    tasks, cleared,
    setTimeout(fn, ms) { tasks.push({ fn, ms }); return tasks.length; },
    clearTimeout(handle) { cleared.push(handle); },
    /** 取最后一个待跑任务并执行它（模拟定时器到点）。 */
    async fire(domain, accountId) {
      tasks.length = 0;
      return domain.services.rotation.rotationTick({ accountId });
    },
  };
};

const makeDomain = async (dir, client, extra = {}) => {
  const authorizer = new Authorizer({
    dataDir: dirs(dir).authProfiles, launcherFactory: fakeLauncher(), timeoutMs: 5000, pollMs: 10,
  });
  const timers = extra.timers || makeTimers();
  const d = new LiveAssistantDomain({
    dataDir: dir, authorizer, clientFactory: () => client,
    checkTimeoutMs: 3000, importThrottleMs: 0, importSleep: async () => {},
    explainSleep: async () => {},
    explainHoldMs: 1000, explainBackoffMaxMs: 4000, explainTooFastLimit: 3,
    rotationTimers: timers,
  });
  await d.init();
  return { d, timers };
};

const seedAccount = async (d) => {
  const r = await d.authorize({ label: '测试账号' });
  assert(r.ok, '授权失败：' + (r.error && r.error.message));
  return r.value.accountId;
};

const seedItems = async (d, accountId, ids) => {
  const r = await d.importIds({ accountId, text: ids.join('\n'), target: 'local', mode: 'plain' });
  assert(r.ok, '导入失败：' + (r.error && r.error.message));
};

// ---------------------------------------------------------------------------
// 开始 -> 逐拍推进 -> 轮末升级固定 -> 新轮
// ---------------------------------------------------------------------------
await testAsync('开始轮换：队列按车上商品建好，第一拍讲第一个', async () => {
  const client = makeClient({ onsale: () => ok({ result: 1, data: { commodityCardList: cards([201, 202, 203]) } }) });
  const { d, timers } = await makeDomain(t.dir + '-a', client);
  const accountId = await seedAccount(d);
  await seedItems(d, accountId, ['201', '202', '203']);

  const r = await d.startRotation({ accountId });
  assert(r.ok, '开始轮换失败：' + (r.error && r.error.message));
  equal(r.value.status, 'running');
  equal(r.value.queueLength, 3);
  equal(r.value.currentId, null, '还没讲过任何一件，不能宣称正在讲');
  equal(r.value.nextId, 201, '下一件应是队列第一个');
  equal(r.value.remaining, 3);
  assert(timers.tasks.length >= 1, '开始后应排好下一拍');

  const first = await d.rotationTick({ accountId });
  equal(first.action, 'explained');
  equal(client.calls.start, [201]);
  const view = d.rotationView(accountId);
  // 覆盖语义：平台还停在 201 上（直到下一次 start），所以「当前讲解」是 201。
  equal(view.currentId, 201, '讲完 201 后平台仍停在 201，界面不能提前报成 202');
  equal(view.nextId, 202);
  equal(view.remaining, 2);
  await d.dispose();
});

await testAsync('轮换成功讲解一件商品后，本地库打上 lastExplainedAt', async () => {
  const client = makeClient({ onsale: () => ok({ result: 1, data: { commodityCardList: cards([201, 202]) } }) });
  const { d } = await makeDomain(t.dir + '-explain-mark', client);
  const accountId = await seedAccount(d);
  await seedItems(d, accountId, ['201', '202']);
  await d.startRotation({ accountId });
  const before = d.catalog.findLocal(accountId, '201');
  assert(before && !(before.lastExplainedAt > 0), '讲解前不应有讲解时间');
  const out = await d.rotationTick({ accountId });
  equal(out.action, 'explained');
  assert(out.ok === true);
  const after = d.catalog.findLocal(accountId, '201');
  assert(after && after.lastExplainedAt > 0, '成功讲解后要打上 lastExplainedAt');
  await d.dispose();
});

await testAsync('一轮每品只讲一次；轮末升级出单商品并在下一轮保留', async () => {
  // 第一轮读车无成交；轮末读车时 201 已有 2 件成交
  const client = makeClient({
    onsale: (i) => ok({
      result: 1,
      // 第 0 次是开始轮换时的读车，第 1 次是轮末结算时的读车
      data: { commodityCardList: cards([201, 202], i >= 1 ? { 201: 2 } : {}) },
    }),
  });
  const { d } = await makeDomain(t.dir + '-b', client);
  const accountId = await seedAccount(d);
  await seedItems(d, accountId, ['201', '202']);
  await d.startRotation({ accountId });

  await d.rotationTick({ accountId }); // 讲 201
  await d.rotationTick({ accountId }); // 讲 202
  const roundEnd = await d.rotationTick({ accountId }); // 轮末：读车 + 升级 + 开新轮
  equal(roundEnd.action, 'round_end');
  equal(client.calls.start, [201, 202], '一轮里每个商品只应被讲一次');

  const view = d.rotationView(accountId);
  equal(view.roundNo, 2);
  equal(view.pinned, [201], '出单商品应升级为固定');
  assert(d.catalog.fixedIds(accountId).has('201'), '本地固定区应真的写入');
  equal(view.nextId, 201, '新轮从头开始（平台此刻还停在上一轮最后一件上）');
  equal(view.lastId, 202, '应记得上一轮最后讲的是谁');

  await d.rotationTick({ accountId });
  equal(client.calls.start, [201, 202, 201], '新轮应重新从第一个讲，且已升级的商品仍在队列里');
  await d.dispose();
});

await testAsync('成交读不到时不升级（读不到 ≠ 没成交，也 ≠ 出单）', async () => {
  const client = makeClient({
    onsale: () => ok({ result: 1, data: { commodityCardList: [{ commodityId: 301 }, { commodityId: 302 }] } }),
  });
  const { d } = await makeDomain(t.dir + '-c', client);
  const accountId = await seedAccount(d);
  await seedItems(d, accountId, ['301', '302']);
  await d.startRotation({ accountId });
  await d.rotationTick({ accountId });
  await d.rotationTick({ accountId });
  const roundEnd = await d.rotationTick({ accountId });
  equal(roundEnd.action, 'round_end');
  equal(d.rotationView(accountId).pinned, []);
  equal(d.catalog.fixedIds(accountId).size, 0, '读不到成交时不能升级');
  await d.dispose();
});

// ---------------------------------------------------------------------------
// 暂停 / 继续 / 停止：状态、定时器、锁三者必须一起变
// ---------------------------------------------------------------------------
await testAsync('暂停：摘掉定时器、释放账号锁，状态里不再显示"正在讲"', async () => {
  const client = makeClient({ onsale: () => ok({ result: 1, data: { commodityCardList: cards([401, 402]) } }) });
  const { d, timers } = await makeDomain(t.dir + '-d', client);
  const accountId = await seedAccount(d);
  await seedItems(d, accountId, ['401', '402']);
  await d.startRotation({ accountId });
  await d.rotationTick({ accountId });
  timers.cleared.length = 0;

  const r = await d.pauseRotation({ accountId });
  assert(r.ok);
  equal(r.value.status, 'paused');
  equal(r.value.currentId, null);
  assert(timers.cleared.length >= 1, '暂停必须真的摘掉定时器');
  equal(d.locks.get(accountId), null, '暂停应释放账号锁，让用户能去做别的写操作');

  const idle = await d.rotationTick({ accountId });
  equal(idle.action, 'idle');
  equal(client.calls.start.length, 1, '暂停期间不得再发讲解请求');

  // 暂停期间可以继续开始别的操作（锁是空的）
  const other = await d.readCart({ accountId });
  assert(other.ok, '暂停期间读车应可用');
  await d.dispose();
});

await testAsync('继续：重新占锁并接着讲下一件', async () => {
  const client = makeClient({ onsale: () => ok({ result: 1, data: { commodityCardList: cards([501, 502]) } }) });
  const { d, timers } = await makeDomain(t.dir + '-e', client);
  const accountId = await seedAccount(d);
  await seedItems(d, accountId, ['501', '502']);
  await d.startRotation({ accountId });
  await d.rotationTick({ accountId });
  await d.pauseRotation({ accountId });
  timers.tasks.length = 0;

  const r = await d.resumeRotation({ accountId });
  assert(r.ok, '继续失败：' + (r.error && r.error.message));
  equal(r.value.status, 'running');
  assert(timers.tasks.length >= 1, '继续后应重新排拍');
  assert(d.locks.get(accountId), '继续后应重新占用账号锁');

  await d.rotationTick({ accountId });
  equal(client.calls.start, [501, 502], '继续后应从下一件接着讲，不重讲已讲过的');
  await d.dispose();
});

await testAsync('停止：状态、定时器、锁、任务记录一次性收干净', async () => {
  const client = makeClient({ onsale: () => ok({ result: 1, data: { commodityCardList: cards([601, 602]) } }) });
  const { d, timers } = await makeDomain(t.dir + '-f', client);
  const accountId = await seedAccount(d);
  await seedItems(d, accountId, ['601', '602']);
  await d.startRotation({ accountId });
  const runningTask = d.snapshot().tasks.find((x) => x.label === '讲解轮换' && x.status === 'running');
  assert(runningTask, '开始轮换应留下一条任务记录');
  timers.cleared.length = 0;

  const r = await d.stopRotation({ accountId, reason: '测试停止' });
  assert(r.ok);
  equal(r.value.status, 'stopped');
  equal(r.value.running, false);
  equal(r.value.currentId, null);
  equal(r.value.reason, '测试停止');
  assert(timers.cleared.length >= 1, '停止必须真的摘掉定时器');
  equal(d.locks.get(accountId), null, '停止应释放账号锁');

  const snap = d.snapshot();
  const rec = snap.tasks.find((x) => x.id === runningTask.id);
  assert(rec, '任务记录应仍然可见');
  assert(rec.status !== 'running', '停止后任务记录不能还停在 running');

  const idle = await d.rotationTick({ accountId });
  equal(idle.action, 'idle');
  equal(client.calls.start.length, 0, '还没跑过任何一拍，停止后更不应发讲解请求');

  // 停止后可以重新开始
  const again = await d.startRotation({ accountId });
  assert(again.ok, '停止后应允许重新开始：' + (again.error && again.error.message));
  equal(again.value.status, 'running');
  await d.dispose();
});

await testAsync('已经在跑时再次开始：明确拒绝，不产生第二个循环', async () => {
  const client = makeClient({ onsale: () => ok({ result: 1, data: { commodityCardList: cards([701]) } }) });
  const { d } = await makeDomain(t.dir + '-g', client);
  const accountId = await seedAccount(d);
  await d.startRotation({ accountId });
  const again = await d.startRotation({ accountId });
  assert(!again.ok);
  equal(again.error.code, 'ROTATION_RUNNING');
  await d.pauseRotation({ accountId });
  const third = await d.startRotation({ accountId });
  assert(!third.ok, '暂停中也不该允许再开一个');
  assert(/暂停/.test(third.error.message), '要告诉用户去点继续或停止：' + third.error.message);
  await d.dispose();
});

// ---------------------------------------------------------------------------
// 直播流消失
// ---------------------------------------------------------------------------
await testAsync('直播流消失：停下、留下可读原因、不再排拍', async () => {
  const client = makeClient({
    onsale: () => ok({ result: 1, data: { commodityCardList: cards([801]) } }),
    waitOnSale: (i) => (i === 0 ? ok({ result: 1, data: { liveStreamId: 9001 } }) : ok({ result: 1, data: {} })),
  });
  const { d, timers } = await makeDomain(t.dir + '-h', client);
  const accountId = await seedAccount(d);
  await d.startRotation({ accountId });
  timers.tasks.length = 0;
  timers.cleared.length = 0;

  const out = await d.rotationTick({ accountId });
  equal(out.stop, true);
  equal(out.stopKind, 'no_live');
  const view = d.rotationView(accountId);
  equal(view.status, 'stopped');
  assert(/没有读到当前直播间/.test(view.reason), '原因要可读：' + view.reason);
  equal(d.locks.get(accountId), null, '停线后锁必须释放，否则用户什么都点不动');
  equal(timers.tasks.length, 0, '停线后不得再排下一拍（不无限重试）');
  equal(client.calls.start.length, 0);

  const again = await d.rotationTick({ accountId });
  equal(again.action, 'idle');
  equal(client.calls.wait, 2, '停线后只应探测过一次直播流，不再轮询');
  await d.dispose();
});

await testAsync('账号没有直播间：开始轮换被明确拒绝，且不占锁', async () => {
  const client = makeClient({ waitOnSale: () => ok({ result: 1, data: {} }) });
  const { d } = await makeDomain(t.dir + '-i', client);
  const accountId = await seedAccount(d);
  const r = await d.startRotation({ accountId });
  assert(!r.ok);
  equal(r.error.code, 'NO_LIVE_STREAM');
  equal(d.locks.get(accountId), null, '失败路径不能把锁留在那儿');
  equal(d.rotationView(accountId), null);
  await d.dispose();
});

await testAsync('车上没有商品：拒绝开始，不建一个空转的循环', async () => {
  const client = makeClient({ onsale: () => ok({ result: 1, data: { commodityCardList: [] } }) });
  const { d } = await makeDomain(t.dir + '-j', client);
  const accountId = await seedAccount(d);
  const r = await d.startRotation({ accountId });
  assert(!r.ok);
  equal(r.error.code, 'EMPTY_CART');
  equal(d.locks.get(accountId), null);
  await d.dispose();
});

// ---------------------------------------------------------------------------
// HTTP 路由：界面能真的开始/暂停/继续/停止并读到状态
// ---------------------------------------------------------------------------
await testAsync('轮换接口：开始/暂停/继续/停止与状态读取都通', async () => {
  const client = makeClient({ onsale: () => ok({ result: 1, data: { commodityCardList: cards([901, 902]) } }) });
  const timers = makeTimers();
  const authorizer = new Authorizer({
    dataDir: dirs(t.dir + '-k').authProfiles, launcherFactory: fakeLauncher(), timeoutMs: 5000, pollMs: 10,
  });
  const srv = await start({
    listen: { port: 0, host: '127.0.0.1' },
    logger: { info() {}, warn() {}, error() {} },
    pluginRoot: path.resolve('.'),
    dataDir: t.dir + '-k',
    authorizer,
    clientFactory: () => client,
    checkTimeoutMs: 3000,
    areaOverrides: {},
    explainHoldMs: 1000,
    rotationTimers: timers,
  });
  const port = srv.port;
  const call = async (pathname, { method = 'POST', body } = {}) => {
    const init = { method, headers: {} };
    if (method === 'POST') {
      init.headers['content-type'] = 'application/json';
      init.headers['x-miniapp-request'] = '1';
      init.body = JSON.stringify(body || {});
    }
    const res = await fetch('http://127.0.0.1:' + port + pathname, init);
    return res.json();
  };
  try {
    const auth = await call('/api/authorize', { body: { label: '路由测试' } });
    assert(auth.ok, '授权失败：' + auth.error);
    const accountId = auth.data.accountId;

    const empty = await call('/api/rotation?account=' + encodeURIComponent(accountId), { method: 'GET' });
    assert(empty.ok);
    equal(empty.data.view, null, '未开始时不应伪造一个状态');

    const started = await call('/api/rotation/start', { body: { accountId } });
    assert(started.ok, '开始失败：' + started.error);
    equal(started.data.status, 'running');
    equal(started.data.currentId, null, '刚开始时还没有任何一件被讲');
    equal(started.data.nextId, 901);

    const paused = await call('/api/rotation/pause', { body: { accountId } });
    assert(paused.ok);
    equal(paused.data.status, 'paused');

    const resumed = await call('/api/rotation/resume', { body: { accountId } });
    assert(resumed.ok);
    equal(resumed.data.status, 'running');

    const stopped = await call('/api/rotation/stop', { body: { accountId, reason: '路由停止' } });
    assert(stopped.ok);
    equal(stopped.data.status, 'stopped');
    equal(stopped.data.reason, '路由停止');

    const state = await call('/api/state', { method: 'GET' });
    assert(state.ok);
    equal(state.data.rotation[accountId].status, 'stopped', '状态快照里要带上轮换视图');
  } finally {
    await srv.dispose();
  }
});

summary();
