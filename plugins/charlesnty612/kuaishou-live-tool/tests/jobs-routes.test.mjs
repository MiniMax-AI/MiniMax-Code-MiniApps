// 长驻任务的 HTTP 边界：界面要能读到「状态 / 暂停原因 / 从哪继续」，
// 窗口卸载要有一个明确的暂停入口，恢复被对账挡住时必须是可读的 400 而不是 500。
import path from 'node:path';
import { request as httpRequest } from 'node:http';
import { start } from '../miniapp/node/server.mjs';
import { Authorizer } from '../miniapp/node/lib/auth.mjs';
import { dirs } from '../miniapp/node/lib/paths.mjs';
import { ok, fail, AppError } from '../miniapp/node/lib/result.mjs';
import { testAsync, assert, equal, tempDir, summary } from './_harness.mjs';

const t = tempDir('ks-jobs-routes-');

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

const makeClient = (script = {}) => {
  const calls = { onsale: 0, wait: 0, start: [], modify: 0 };
  const pick = (seq, fallback) => (seq === undefined ? fallback : seq);
  return {
    calls,
    async sysInfo() { return ok({ result: 1, data: { sellerName: '测试小店' } }); },
    async searchItems(payload) {
      const kw = String(payload.keyWord || '');
      if (/^\d+$/.test(kw)) {
        return ok({ result: 1, data: { itemList: [{ relItemId: kw, distributeItemId: 'd' + kw, itemTitle: '商品' + kw, zkFinalPrice: '10' }] } });
      }
      return ok({ result: 1, data: { itemList: [] } });
    },
    async onsale() { calls.onsale += 1; return pick(script.onsale, ok({ result: 1, data: { commodityCardList: cards([1, 2, 3]) } })); },
    async waitOnSale() { calls.wait += 1; return pick(script.waitOnSale, ok({ result: 1, data: { liveStreamId: 9001 } })); },
    async recordStart(args) { calls.start.push(Number(args.itemId)); return ok({ result: 1 }); },
    async cartModify() { calls.modify += 1; return ok({ result: 1 }); },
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
  await testAsync('S5 GET /api/jobs：没有任务时返回空数组，不编造状态', async () => {
    const r = await call({ p: '/api/jobs' });
    equal(r.status, 200);
    equal(r.json.data.jobs, []);
  });

  await testAsync('S5 开始轮换后：/api/jobs 能看到「运行中」，并带出随窗口暂停的声明', async () => {
    const auth = await call({ method: 'POST', p: '/api/authorize', body: { label: '路由测试' } });
    assert(auth.json.ok, auth.raw);
    accountId = auth.json.data.accountId;
    const r = await call({ method: 'POST', p: '/api/rotation/start', body: { accountId } });
    assert(r.json.ok, r.raw);

    const jobs = await call({ p: '/api/jobs' });
    equal(jobs.status, 200);
    const mine = jobs.json.data.jobs.find((j) => j.accountId === accountId);
    assert(mine, '缺少任务记录');
    equal(mine.status, 'running');
    equal(mine.statusText, '运行中');
    equal(mine.windowBound, true);
    equal(mine.queueLength, 3);
  });

  await testAsync('S5 POST /api/jobs/suspend：窗口关闭时暂停，原因与断点都能读到', async () => {
    const r = await call({ method: 'POST', p: '/api/jobs/suspend', body: { reason: 'window_closed' } });
    equal(r.status, 200);
    assert(r.json.ok, r.raw);
    equal(r.json.data.paused, 1);

    const jobs = await call({ p: '/api/jobs' });
    const mine = jobs.json.data.jobs.find((j) => j.accountId === accountId);
    equal(mine.status, 'paused');
    equal(mine.pauseReason, 'window_closed');
    assert(/窗口已关闭/.test(mine.pauseReasonText), mine.pauseReasonText);
    assert(/从第 1 个继续/.test(mine.resumeHint), '要告诉用户从哪继续：' + mine.resumeHint);

    const state = await call({ p: '/api/state' });
    assert(Array.isArray(state.json.data.jobs), '状态快照必须带上 jobs，界面一次拉取即可');
    equal(state.json.data.rotation[accountId].status, 'paused', '轮换视图与台账必须一致');
  });

  await testAsync('S5 恢复被对账挡住：400 + 明确原因 + 仍是暂停 + 零写请求', async () => {
    // 把同一个账号的读车打成失败，模拟「恢复时读不到平台状态」
    const bad = makeClient({ onsale: fail(new AppError('NETWORK_ERROR', '连接被重置')) });
    domain.clientFactory = () => bad;
    const r = await call({ method: 'POST', p: '/api/rotation/resume', body: { accountId } });
    equal(r.status, 400, r.raw);
    equal(r.json.code, 'RECONCILE_BLOCKED');
    assert(/未做任何写入/.test(r.json.error), r.json.error);

    const jobs = await call({ p: '/api/jobs' });
    const mine = jobs.json.data.jobs.find((j) => j.accountId === accountId);
    equal(mine.status, 'paused', '对账没过就不能变成运行中');
    equal(mine.pauseReason, 'reconcile');
    equal(bad.calls.start, [], '对账失败时不得发讲解请求');
    equal(bad.calls.modify, 0, '对账失败时不得写车');
  });

  await testAsync('S5 没有运行中任务时 suspend 是空操作，不报错', async () => {
    const r = await call({ method: 'POST', p: '/api/jobs/suspend', body: {} });
    equal(r.status, 200);
    equal(r.json.data.paused, 0);
  });
} finally {
  await srv.dispose();
  t.cleanup();
}

summary();
