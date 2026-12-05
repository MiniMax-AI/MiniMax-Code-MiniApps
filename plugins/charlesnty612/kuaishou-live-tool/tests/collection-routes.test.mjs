// 采集/补上架的 HTTP 边界：参数校验、状态快照、冲突码，以及「没有关键词就不能开始」。
import path from 'node:path';
import { request as httpRequest } from 'node:http';
import { start } from '../miniapp/node/server.mjs';
import { Authorizer } from '../miniapp/node/lib/auth.mjs';
import { dirs } from '../miniapp/node/lib/paths.mjs';
import { ok } from '../miniapp/node/lib/result.mjs';
import { testAsync, assert, equal, tempDir, summary } from './_harness.mjs';

const t = tempDir('ks-collect-routes-');

const loginCookies = () => ([
  { name: 'userId', value: '10010001', domain: '.kwaixiaodian.com' },
  { name: 'passToken', value: 'pt', domain: '.kwaixiaodian.com' },
  { name: 'sid', value: 's', domain: '.kwaixiaodian.com' },
]);

const fakeLauncher = () => () => ({
  async launch() { return { async cookies() { return loginCookies(); }, async close() {} }; },
});

const item = (id, over = {}) => ({
  relItemId: String(id), distributeItemId: 'd' + id, itemTitle: '商品' + id,
  zkFinalPrice: '19.9', soldCountThirtyDays: '8', ...over,
});

const makeClient = (script = {}) => {
  const calls = { search: 0, shelf: 0 };
  return {
    calls,
    async sysInfo() { return ok({ result: 1, data: { sellerName: '测试小店' } }); },
    async searchItems() {
      calls.search += 1;
      return script.search || ok({ result: 1, data: { itemList: [item(1), item(2)] } });
    },
    async saveShelfItem() { calls.shelf += 1; return script.shelf || ok({ pickSuccess: true }); },
    async ignoreShelfRemind() { return ok({ result: 1 }); },
    async onsale() { return ok({ result: 1, data: { commodityCardList: [] } }); },
    async waitOnSale() { return ok({ result: 1, data: { liveStreamId: 9001 } }); },
    async recordStart() { return ok({ result: 1 }); },
    async cartModify() { return ok({ result: 1 }); },
  };
};

const timers = { setTimeout() { return 0; }, clearTimeout() {} };
const dir = t.dir;
const client = makeClient();
const authorizer = new Authorizer({
  dataDir: dirs(dir).authProfiles, launcherFactory: fakeLauncher(), timeoutMs: 5000, pollMs: 10,
});
const srv = await start({
  listen: { port: 0, host: '127.0.0.1' },
  logger: { info() {}, warn() {}, error() {} },
  pluginRoot: path.resolve('.'),
  dataDir: dir,
  authorizer,
  clientFactory: () => client,
  checkTimeoutMs: 3000,
  areaOverrides: {},
  explainHoldMs: 1000,
  rotationTimers: timers,
  collectionSleep: async () => {},
  collectionRhythm: { searchIntervalMs: 0, collectIntervalMs: 0, groupSwitchMs: 0, keywordSwitchMs: 0, zeroDataBackoffMs: 0, errorBackoffMs: 0 },
});
const { port, domain } = srv;

const call = ({ method = 'GET', p = '/', body = null }) => new Promise((resolve, reject) => {
  const headers = {};
  if (method === 'POST') {
    headers['content-type'] = 'application/json; charset=utf-8';
    headers['x-miniapp-request'] = '1';
  }
  const req = httpRequest({ host: '127.0.0.1', port, method, path: p, headers }, (res) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try { json = JSON.parse(raw); } catch { json = null; }
      resolve({ status: res.statusCode, json, raw });
    });
  });
  req.on('error', reject);
  if (body !== null) req.write(JSON.stringify(body));
  req.end();
});

let accountId = '';
try {
  await testAsync('D 组 GET /api/collection：没有账号时返回空视图与参数表，不编造状态', async () => {
    const r = await call({ p: '/api/collection' });
    equal(r.status, 200);
    assert(r.json.ok, r.raw);
    equal(r.json.data.view, null);
    equal(r.json.data.meta.presets.length, 3, '三档拆分预设由服务端下发');
    assert(r.json.data.meta.rhythm.searchIntervalMs > 0, '节奏参数由服务端下发');
    assert(r.json.data.backlogMeta.maxRetries >= 1);
  });

  await testAsync('D 组 关键词库：添加幂等、空串拒绝、删除可见', async () => {
    const auth = await call({ method: 'POST', p: '/api/authorize', body: { label: '路由测试' } });
    assert(auth.json.ok, auth.raw);
    accountId = auth.json.data.accountId;

    const empty = await call({ method: 'POST', p: '/api/collection/keywords/add', body: { accountId, text: '   ' } });
    equal(empty.status, 400);
    equal(empty.json.code, 'BAD_REQUEST');

    const added = await call({ method: 'POST', p: '/api/collection/keywords/add', body: { accountId, text: '保温杯,水杯' } });
    assert(added.json.ok, added.raw);
    equal(added.json.data.added, ['保温杯', '水杯']);

    const again = await call({ method: 'POST', p: '/api/collection/keywords/add', body: { accountId, text: '保温杯' } });
    assert(again.json.ok, again.raw);
    equal(again.json.data.added, [], '重复添加不产生第二行');
    equal(again.json.data.exists, ['保温杯']);

    const del = await call({ method: 'POST', p: '/api/collection/keywords/remove', body: { accountId, keyword: '水杯' } });
    assert(del.json.ok, del.raw);
    equal(del.json.data.keywords, ['保温杯']);

    const missing = await call({ method: 'POST', p: '/api/collection/keywords/remove', body: { accountId, keyword: '不存在' } });
    equal(missing.status, 400);
    equal(missing.json.code, 'KEYWORD_NOT_FOUND');
  });

  await testAsync('D 组 开始采集：关键词为空时 400 且不留台账；有词则 200 并进快照', async () => {
    // 先把关键词删空：同一账号身份由登录态决定，再授权一次还是同一个账号，
    // 所以这里用「删空关键词」制造空库，而不是指望第二个账号。
    const cleared = await call({ method: 'POST', p: '/api/collection/keywords/remove', body: { accountId, keyword: '保温杯' } });
    assert(cleared.json.ok, cleared.raw);
    equal(cleared.json.data.keywords, []);

    const denied = await call({ method: 'POST', p: '/api/collection/start', body: { accountId } });
    equal(denied.status, 400);
    equal(denied.json.code, 'NO_KEYWORDS');
    const jobsAfterDeny = await call({ p: '/api/jobs' });
    equal(jobsAfterDeny.json.data.jobs.filter((j) => j.kind === 'collection').length, 0, '被拒的开头不能留台账');

    await call({ method: 'POST', p: '/api/collection/keywords/add', body: { accountId, text: '保温杯' } });
    const started = await call({ method: 'POST', p: '/api/collection/start', body: { accountId, hours: 1, preset: 'smart' } });
    assert(started.json.ok, started.raw);
    equal(started.json.data.status, 'running');

    const state = await call({ p: '/api/state' });
    assert(state.json.data.collection[accountId], '快照必须带 collection，界面一次拉取即可');
    assert(state.json.data.backlog[accountId], '快照必须带 backlog');
    equal(state.json.data.collection[accountId].status, 'running');
    assert(state.json.data.collectionMeta.presets.length === 3);
    assert(state.json.data.backlogMeta.intervalMs >= 10000);
  });

  await testAsync('A6 冲突：采集在跑时开轮换 -> 409 + 可读原因', async () => {
    const r = await call({ method: 'POST', p: '/api/rotation/start', body: { accountId } });
    equal(r.status, 409, r.raw);
    equal(r.json.code, 'ACCOUNT_BUSY');
    assert(/自动采集/.test(r.json.error), r.json.error);
  });

  await testAsync('D 组 暂停/继续/停止：状态与台账一致，恢复先对账', async () => {
    const paused = await call({ method: 'POST', p: '/api/collection/pause', body: { accountId } });
    assert(paused.json.ok, paused.raw);
    equal(paused.json.data.status, 'paused');

    const jobs = await call({ p: '/api/jobs' });
    const mine = jobs.json.data.jobs.find((j) => j.kind === 'collection' && j.accountId === accountId);
    assert(mine, '台账里要有采集任务');
    equal(mine.status, 'paused');
    equal(mine.pauseReason, 'user');
    assert(/从「保温杯」/.test(mine.resumeHint), '断点要能说清从哪个词继续：' + mine.resumeHint);

    const resumed = await call({ method: 'POST', p: '/api/collection/resume', body: { accountId } });
    assert(resumed.json.ok, resumed.raw);
    equal(resumed.json.data.status, 'running');

    const stopped = await call({ method: 'POST', p: '/api/collection/stop', body: { accountId } });
    assert(stopped.json.ok, stopped.raw);
    equal(stopped.json.data.status, 'stopped');
  });

  await testAsync('D 组 补上架：没有积压时 400；有积压时 200 且积压可见', async () => {
    const none = await call({ method: 'POST', p: '/api/backlog/start', body: { accountId } });
    equal(none.status, 400);
    equal(none.json.code, 'NO_BACKLOG');

    await domain.catalog.addLocalMany(accountId, [item(501), item(502), item(503)], { addedFrom: 'test' });
    const view = await call({ p: '/api/collection?account=' + encodeURIComponent(accountId) });
    assert(view.json.ok, view.raw);
    equal(view.json.data.backlog.buckets.pending, 3, '界面要能读到积压数');

    const started = await call({ method: 'POST', p: '/api/backlog/start', body: { accountId } });
    assert(started.json.ok, started.raw);
    equal(started.json.data.buckets.pending, 3);

    const paused = await call({ method: 'POST', p: '/api/backlog/pause', body: { accountId } });
    assert(paused.json.ok, paused.raw);
    equal(paused.json.data.status, 'paused');

    const stopped = await call({ method: 'POST', p: '/api/backlog/stop', body: { accountId } });
    assert(stopped.json.ok, stopped.raw);
    equal(client.calls.shelf, 0, '定时器是替身，没驱动就不可能发出写请求');
  });
} finally {
  await srv.dispose();
  t.cleanup();
}

summary();
