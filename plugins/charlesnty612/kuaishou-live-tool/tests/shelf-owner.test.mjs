// 备货（E5）与自动补上架（D6）的上架职责互斥：同一账号同一时刻只允许一个在跑。
// 两者共用「加推广货架」这一个非幂等写；同一条商品被两条线各写一次就是两次真实写入。
// 用进程内替身：不连平台、不碰真实账号。
import path from 'node:path';
import { LiveAssistantDomain } from '../miniapp/node/lib/domain.mjs';
import { Authorizer } from '../miniapp/node/lib/auth.mjs';
import { dirs } from '../miniapp/node/lib/paths.mjs';
import { ok } from '../miniapp/node/lib/result.mjs';
import { SHELF_OWNER } from '../miniapp/node/lib/stock.mjs';
import { testAsync, assert, equal, tempDir, summary } from './_harness.mjs';

const t = tempDir('ks-shelf-owner-');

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

await testAsync('备货跑着时，自动补上架不能启动：给可读原因、不上架职责', async () => {
  const dir = t.dir + '-a';
  const d = await makeDomain(dir, makeClient());
  const accountId = await seed(d);
  const started = await d.startStock({ accountId, keyword: '口红' });
  assert(started.ok, '备货应能启动：' + (started.error && started.error.message));

  equal(d.shelfOwnerView(accountId).owner, SHELF_OWNER.STOCK);
  const denied = await d.startBacklog({ accountId });
  assert(!denied.ok, '补上架必须被拒绝');
  equal(denied.error.code, 'SHELF_OWNER_BUSY');
  assert(denied.error.message.includes('备货'), denied.error.message);
  assert(denied.error.message.includes('先暂停或停止'), denied.error.message);

  // 快照也如实反映谁在负责上架，界面据此禁用另一个入口
  const view = d.stockView(accountId);
  assert(view && view.owner !== undefined, '备货视图要带 owner 给界面');
  await d.dispose();
});

await testAsync('备货暂停后，补上架不再被职责互斥挡住（只剩它自己的前置条件）', async () => {
  const dir = t.dir + '-b';
  const d = await makeDomain(dir, makeClient());
  const accountId = await seed(d);
  await d.startStock({ accountId, keyword: '口红' });
  const paused = await d.pauseStock({ accountId });
  assert(paused.ok);
  equal(d.shelfOwnerView(accountId).owner, SHELF_OWNER.NONE);

  const denied = await d.startBacklog({ accountId });
  // 此刻要么成功、要么因「没有积压」被拒，但绝不能是「另有任务在负责上架」
  if (!denied.ok) {
    assert(denied.error.code !== 'SHELF_OWNER_BUSY', '备货已暂停，不该再报职责互斥：' + denied.error.message);
  }
  await d.dispose();
});

await testAsync('自动补上架跑着时，备货不能启动：同样给 SHELF_OWNER_BUSY', async () => {
  const dir = t.dir + '-c';
  const d = await makeDomain(dir, makeClient());
  const accountId = await seed(d);
  const started = await d.startBacklog({ accountId });
  assert(started.ok, '补上架应能启动：' + (started.error && started.error.message));
  equal(d.shelfOwnerView(accountId).owner, SHELF_OWNER.BACKLOG);

  const denied = await d.startStock({ accountId, keyword: '口红' });
  assert(!denied.ok, '备货必须被拒绝');
  equal(denied.error.code, 'SHELF_OWNER_BUSY');
  assert(denied.error.message.includes('自动补上架'), denied.error.message);
  await d.dispose();
});

await testAsync('P2-7 备货：stop 后 pause 被拒且台账仍 stopped', async () => {
  const dir = t.dir + '-p27stk';
  const d = await makeDomain(dir, makeClient());
  const accountId = await seed(d);
  const started = await d.startStock({ accountId, keyword: '口红' });
  assert(started.ok, JSON.stringify(started));
  const stopped = await d.stopStock({ accountId });
  assert(stopped.ok, JSON.stringify(stopped));
  const paused = await d.pauseStock({ accountId });
  assert(!paused.ok, 'stop 后 pause 必须失败');
  equal(paused.error.code, 'STOCK_NOT_RUNNING');
  await d.dispose();
});

summary();
t.cleanup();
