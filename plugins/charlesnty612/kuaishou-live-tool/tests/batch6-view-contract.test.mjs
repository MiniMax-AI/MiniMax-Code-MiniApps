// P1-34 + P1-35：重启残留任务的 stop 必须返回完整视图；上架职责随视图双向同步。
//
// 重启模拟用「同一个数据目录起第二个 domain」：台账在磁盘上，内存 entry 已经没了，
// 正是重启后点「停止」时走的那条分支。
import path from 'node:path';
import { LiveAssistantDomain } from '../miniapp/node/lib/domain.mjs';
import { Authorizer } from '../miniapp/node/lib/auth.mjs';
import { dirs } from '../miniapp/node/lib/paths.mjs';
import { ok } from '../miniapp/node/lib/result.mjs';
import { SHELF_OWNER } from '../miniapp/node/lib/stock.mjs';
import { createClientEnv, flush } from './_client-vm.mjs';
import { testAsync, assert, equal, tempDir, summary } from './_harness.mjs';

const t = tempDir('ks-batch6-view-');

const loginCookies = () => ([
  { name: 'userId', value: '10010001', domain: '.kwaixiaodian.com' },
  { name: 'passToken', value: 'pt', domain: '.kwaixiaodian.com' },
  { name: 'sid', value: 's', domain: '.kwaixiaodian.com' },
]);
const fakeLauncher = () => () => ({
  async launch() { return { async cookies() { return loginCookies(); }, async close() {} }; },
});
const cards = (ids) => ids.map((id) => ({
  commodityId: id,
  dataIndexAreaList: [{ key: '成交/库存', value: '0/5000' }],
}));
const makeClient = () => ({
  async sysInfo() { return ok({ result: 1, data: { sellerName: '测试小店' } }); },
  async searchItems(payload) {
    const kw = String(payload.keyWord || '');
    if (/^\d+$/.test(kw)) {
      return ok({ result: 1, data: { itemList: [
        { relItemId: kw, distributeItemId: 'd' + kw, itemTitle: '商品' + kw, zkFinalPrice: '10', soldCountThirtyDays: '9' },
      ] } });
    }
    return ok({ result: 1, data: { itemList: [] } });
  },
  async onsale() { return ok({ result: 1, data: { commodityCardList: cards([1, 2, 3]) } }); },
  async waitOnSale() { return ok({ result: 1, data: { liveStreamId: 9001 } }); },
  async recordStart() { return ok({ result: 1 }); },
  async cartModify() { return ok({ result: 1 }); },
});
const makeTimers = () => ({ tasks: [], setTimeout(fn, ms) { this.tasks.push({ fn, ms }); return this.tasks.length; }, clearTimeout() {} });

const makeDomain = async (dir, client) => {
  const authorizer = new Authorizer({
    dataDir: dirs(dir).authProfiles, launcherFactory: fakeLauncher(), timeoutMs: 5000, pollMs: 10,
  });
  const d = new LiveAssistantDomain({
    dataDir: dir, authorizer, clientFactory: () => client,
    checkTimeoutMs: 3000, importThrottleMs: 0, importSleep: async () => {},
    explainSleep: async () => {}, explainHoldMs: 1000, explainBackoffMaxMs: 4000, explainTooFastLimit: 3,
    rotationTimers: makeTimers(),
  });
  await d.init();
  return d;
};
const seed = async (d, ids = [1, 2, 3]) => {
  const r = await d.authorize({ label: '测试账号' });
  assert(r.ok, '授权失败');
  const accountId = r.value.accountId;
  const imp = await d.importIds({ accountId, text: ids.join('\n'), target: 'local', mode: 'plain' });
  assert(imp.ok, '导入失败');
  return accountId;
};

await testAsync('P1-34 轮换：重启残留（暂停→新进程）后 stop 返回带 remaining/progress 的视图', async () => {
  const dir = t.dir + '-rot';
  const d1 = await makeDomain(dir, makeClient());
  const accountId = await seed(d1);
  const started = await d1.startRotation({ accountId });
  assert(started.ok, '开始轮换失败：' + JSON.stringify(started));
  const paused = await d1.pauseRotation({ accountId });
  assert(paused.ok, '暂停失败：' + JSON.stringify(paused));
  await d1.dispose();

  const d2 = await makeDomain(dir, makeClient());
  const stopped = await d2.stopRotation({ accountId });
  assert(stopped.ok, '重启后停止失败：' + JSON.stringify(stopped));
  const v = stopped.value;
  equal(v.status, 'stopped', '停止后必须是终态');
  equal(v.queueLength, 3, '台账里应保留队列长度');
  equal(v.remaining, 3, '暂停在第 0 位，剩余应为 3');
  assert(v.progress && v.progress.remaining === 3, '缺 progress.remaining：' + JSON.stringify(v.progress));
  equal(v.progress.total, 3);
  await d2.dispose();
});

await testAsync('P1-34 换车：重启残留后 stop 返回带 progress 的完整视图', async () => {
  const dir = t.dir + '-reb';
  const d1 = await makeDomain(dir, makeClient());
  // 车上 3 件、本地 5 件：留出可上车候选，换车才起得来。
  const accountId = await seed(d1, [1, 2, 3, 4, 5]);
  // 可上车候选要求 shelvedAt>0（没上货架的商品平台会回「不在架」），把车外的 4、5 标成已上架。
  for (const rid of ['4', '5']) {
    const marked = await d1.catalog.markShelfResult(accountId, rid, { state: 'success' });
    assert(marked.updated, '标记已上架失败：' + rid);
  }
  const started = await d1.startRebatch({ accountId });
  assert(started.ok, '开始换车失败：' + JSON.stringify(started));
  const paused = await d1.pauseRebatch({ accountId });
  assert(paused.ok, '暂停失败：' + JSON.stringify(paused));
  await d1.dispose();

  const d2 = await makeDomain(dir, makeClient());
  const stopped = await d2.stopRebatch({ accountId });
  assert(stopped.ok, '重启后停止失败：' + JSON.stringify(stopped));
  const v = stopped.value;
  equal(v.status, 'stopped');
  assert(v.progress && typeof v.progress.remaining === 'number', '缺 progress.remaining：' + JSON.stringify(v.progress));
  assert(typeof v.onCar === 'number', '缺车上件数 onCar');
  assert(Array.isArray(v.planEvict), '缺本批计划（planEvict）');
  await d2.dispose();
});

await testAsync('P1-34 备货：重启残留后 stop 返回带 progress/owner/ownerText 的完整视图', async () => {
  const dir = t.dir + '-stk';
  const d1 = await makeDomain(dir, makeClient());
  const accountId = await seed(d1);
  const started = await d1.startStock({ accountId, keyword: '口红' });
  assert(started.ok, '开始备货失败：' + JSON.stringify(started));
  const paused = await d1.pauseStock({ accountId });
  assert(paused.ok, '暂停失败：' + JSON.stringify(paused));
  await d1.dispose();

  const d2 = await makeDomain(dir, makeClient());
  const stopped = await d2.stopStock({ accountId });
  assert(stopped.ok, '重启后停止失败：' + JSON.stringify(stopped));
  const v = stopped.value;
  equal(v.status, 'stopped');
  assert(v.progress && typeof v.progress.remaining === 'number', '缺 progress.remaining：' + JSON.stringify(v.progress));
  equal(v.owner, SHELF_OWNER.NONE, '没人负责上架时应是 none');
  assert(typeof v.ownerText === 'string' && v.ownerText.length > 0, '缺 ownerText');
  await d2.dispose();
});

await testAsync('P1-35 后端：补上架视图带 owner/ownerText，备货在跑时归属变 stock', async () => {
  const dir = t.dir + '-owner';
  const d = await makeDomain(dir, makeClient());
  const accountId = await seed(d);
  const before = d.backlogView(accountId);
  assert(before && before.owner !== undefined, '补上架视图必须带 owner');
  equal(before.owner, SHELF_OWNER.NONE);

  const started = await d.startStock({ accountId, keyword: '口红' });
  assert(started.ok, JSON.stringify(started));
  const after = d.backlogView(accountId);
  equal(after.owner, SHELF_OWNER.STOCK, '备货在跑时归属应为 stock');
  assert(after.ownerText.includes('备货'), 'ownerText 要说清谁在负责：' + after.ownerText);
  await d.dispose();
});

await testAsync('P1-35 前端：backlog 事件同步 shelfOwner，补上架按钮立即禁用', async () => {
  const env = createClientEnv();
  await flush();
  env.probe.live.account = '1';
  env.el('col-account').value = '1';
  env.probe.state.data = {};
  const es = env.eventSources[0];
  assert(es && typeof es.onmessage === 'function', '事件流没建立');
  es.onmessage({ data: JSON.stringify({
    type: 'backlog',
    payload: {
      accountId: '1',
      view: {
        owner: 'stock', ownerText: '备货已开：上架由备货负责',
        status: 'idle', statusText: '未开始', running: false, paused: false,
        buckets: { pending: 2, total: 2, shelved: 0, awaitingConfirm: 0, manual: 0, exhausted: 0 },
        counters: {},
      },
    },
  }) });
  await flush();
  equal(env.el('btn-bl-start').disabled, true, '备货负责上架时补上架启动必须禁用');
  assert(env.el('st-owner').textContent.includes('备货'), '备货区没有同步显示归属：' + env.el('st-owner').textContent);
});

await testAsync('P1-35 前端：stock 事件也要重画补上架区（否则按钮禁用态晚一拍）', async () => {
  const env = createClientEnv();
  await flush();
  env.probe.live.account = '1';
  env.el('col-account').value = '1';
  env.probe.state.data = {};
  const es = env.eventSources[0];
  es.onmessage({ data: JSON.stringify({
    type: 'stock',
    payload: {
      accountId: '1',
      view: {
        owner: 'stock', ownerText: '备货已开：上架由备货负责',
        status: 'running', statusText: '运行中', progress: {}, pending: 0,
      },
    },
  }) });
  await flush();
  equal(env.el('btn-bl-start').disabled, true, 'stock 事件后补上架按钮必须立刻禁用');
});

summary();
t.cleanup();
