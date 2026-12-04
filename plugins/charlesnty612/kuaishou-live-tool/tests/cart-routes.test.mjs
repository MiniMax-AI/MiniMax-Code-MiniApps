// S2 路由连通：真起本地 HTTP 服务（替身平台），走真实请求把中控链路跑一遍。
//
// 这一层补的是「界面能不能真的操作」：路由挂漏了、请求头守卫拦错了、或者
// 三态在 HTTP 序列化后丢了，都只有真发请求才看得见。
import path from 'node:path';
import { start } from '../miniapp/node/server.mjs';
import { Authorizer } from '../miniapp/node/lib/auth.mjs';
import { dirs } from '../miniapp/node/lib/paths.mjs';
import { ok, fail, AppError } from '../miniapp/node/lib/result.mjs';
import { testAsync, assert, equal, tempDir, summary } from './_harness.mjs';

const t = tempDir('ks-c2-routes-');

const loginCookies = () => ([
  { name: 'userId', value: '10010001', domain: '.kwaixiaodian.com' },
  { name: 'passToken', value: 'pt', domain: '.kwaixiaodian.com' },
  { name: 'sid', value: 's', domain: '.kwaixiaodian.com' },
]);

const cards = (ids, soldOver = {}) => ids.map((id) => ({
  commodityId: id,
  dataIndexAreaList: [{ key: '成交/库存', value: (soldOver[id] === undefined ? 0 : soldOver[id]) + '/5000' }],
}));

const makeClient = (script = {}) => {
  const calls = { shelfSave: [], shelfIgnore: [], modify: [], start: [], onsale: 0, waitOnSale: 0 };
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
    async saveShelfItem(a) { const i = calls.shelfSave.length; calls.shelfSave.push(a); return pick(script.shelfSave, i, ok({ pickSuccess: true })); },
    async ignoreShelfRemind(a) { const i = calls.shelfIgnore.length; calls.shelfIgnore.push(a); return pick(script.shelfIgnore, i, ok({ result: 1 })); },
    async onsale() { const i = calls.onsale; calls.onsale += 1; return pick(script.onsale, i, ok({ result: 1, data: { commodityCardList: [] } })); },
    async waitOnSale() { const i = calls.waitOnSale; calls.waitOnSale += 1; return pick(script.waitOnSale, i, ok({ result: 1, data: { liveStreamId: 9001 } })); },
    async cartModify(a) { const i = calls.modify.length; calls.modify.push(a); return pick(script.modify, i, ok({ result: 1 })); },
    async recordStart(a) { const i = calls.start.length; calls.start.push(a); return pick(script.start, i, ok({ result: 1 })); },
  };
};

const boot = async (dir, client) => {
  const authorizer = new Authorizer({
    dataDir: dirs(dir).authProfiles, launcherFactory: () => ({
      async launch() { return { async cookies() { return loginCookies(); }, async close() {} }; },
    }),
    timeoutMs: 5000, pollMs: 10,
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
  });
  return srv;
};

const call = async (port, pathname, { method = 'POST', body } = {}) => {
  const init = { method, headers: {} };
  if (method === 'POST') {
    init.headers['content-type'] = 'application/json';
    init.headers['x-miniapp-request'] = '1';
    init.body = JSON.stringify(body || {});
  }
  const res = await fetch('http://127.0.0.1:' + port + pathname, init);
  const json = await res.json();
  return { status: res.status, json };
};

await testAsync('中控整链：探测 → 上货架（三态）→ 上车 → 讲解 → 读车 → 结算', async () => {
  const client = makeClient({
    shelfSave: [ok({ pickSuccess: true }), ok({ data: {} }), ok({ pickSuccess: true })],
    onsale: ok({ data: { commodityCardList: cards([101, 102], { 101: 2, 102: 0 }) } }),
    waitOnSale: ok({ data: { liveStreamId: 9001 } }),
    modify: ok({ result: 1 }),
    start: ok({ result: 1 }),
  });
  const dir = path.join(t.dir, 'e2e');
  const srv = await boot(dir, client);
  const base = { accountId: '' };
  try {
    // 0) 授权拿账号
    const auth = await call(srv.port, '/api/authorize', { body: { label: '测试账号' } });
    assert(auth.json.ok, '授权失败：' + JSON.stringify(auth.json));
    const accountId = auth.json.data.accountId;
    base.accountId = accountId;

    // 1) 导入两件商品（走真实路由）
    const imp = await call(srv.port, '/api/catalog/import', { body: { accountId, text: '101\n102', target: 'local', mode: 'plain' } });
    assert(imp.json.ok, '导入失败：' + JSON.stringify(imp.json));

    // 2) 探测直播间
    const probe = await call(srv.port, '/api/live/probe', { body: { accountId } });
    assert(probe.json.ok, '探测失败');
    equal(probe.json.data.liveStreamId, 9001);
    assert(!String(probe.json.data.liveStreamIdMasked).includes('9001'), '路由返回里不该出现完整直播 ID');

    // 3) 上货架：一次成功 + 一次待确认（三态都要能从 HTTP 看到）
    const shelf = await call(srv.port, '/api/cart/shelve', { body: { accountId, ids: ['101', '102'] } });
    assert(shelf.json.ok, '上货架失败：' + JSON.stringify(shelf.json));
    equal(shelf.json.data.succeeded, 1);
    equal(shelf.json.data.unknown, 1);
    const states = shelf.json.data.rows.map((r) => r.state);
    assert(states.includes('success') && states.includes('unknown'), '三态没有如实返回：' + states.join(','));
    assert(shelf.json.data.message.includes('待确认'), shelf.json.data.message);

    // 4) 上车
    const add = await call(srv.port, '/api/cart/add', { body: { accountId, ids: ['101'] } });
    assert(add.json.ok, '上车失败：' + JSON.stringify(add.json));
    equal(add.json.data.outcome, 'ok');

    // 5) 讲解
    const ex = await call(srv.port, '/api/cart/explain', { body: { accountId, relItemId: '101' } });
    assert(ex.json.ok, '讲解失败');
    equal(ex.json.data.ok, true);

    // 6) 读车
    const cart = await call(srv.port, '/api/cart?account=' + encodeURIComponent(accountId), { method: 'GET' });
    assert(cart.json.ok);
    equal(cart.json.data.count, 2);
    equal(cart.json.data.items.find((x) => x.relItemId === '101').sold, 2);

    // 7) 结算（试运行 + 执行）
    const dry = await call(srv.port, '/api/cart/settle', { body: { accountId, dryRun: true } });
    assert(dry.json.ok);
    equal(dry.json.data.plan.upgrade.length, 1);
    equal(dry.json.data.plan.remove.length, 1);
    const runs = client.calls.modify.length;
    const run = await call(srv.port, '/api/cart/settle', { body: { accountId } });
    assert(run.json.ok, JSON.stringify(run.json));
    equal(run.json.data.removed, 1);
    equal(client.calls.modify.length, runs + 1, '执行结算应该只发一次写车');

    // 8) 页面本身能取到，且包含中控区
    const page = await fetch('http://127.0.0.1:' + srv.port + '/dashboard');
    const html = await page.text();
    assert(html.includes('直播中控'), '页面里没有中控区');
    assert(html.includes('btn-shelf-add'), '页面里没有上货架按钮');
  } finally {
    await srv.dispose();
  }
});

await testAsync('读车失败时结算整轮跳过（HTTP 层同样可见）', async () => {
  const client = makeClient({
    onsale: fail(new AppError('TIMEOUT', '读车超时')),
    waitOnSale: ok({ data: { liveStreamId: 9001 } }),
  });
  const dir = path.join(t.dir, 'skip');
  const srv = await boot(dir, client);
  try {
    const auth = await call(srv.port, '/api/authorize', { body: {} });
    const accountId = auth.json.data.accountId;
    const r = await call(srv.port, '/api/cart/settle', { body: { accountId } });
    assert(r.json.ok);
    equal(r.json.data.skipped, true);
    equal(r.json.data.removed, 0);
    equal(client.calls.modify.length, 0, '读不到车时不许发任何写车请求');
  } finally {
    await srv.dispose();
  }
});

await testAsync('缺账号 / 缺勾选时给出可读的 400，而不是 500', async () => {
  const client = makeClient();
  const dir = path.join(t.dir, 'bad');
  const srv = await boot(dir, client);
  try {
    const noAccount = await call(srv.port, '/api/cart/shelve', { body: { accountId: '', ids: ['101'] } });
    equal(noAccount.status, 400);
    assert(noAccount.json.ok === false);
    assert(String(noAccount.json.error).includes('账号'), noAccount.json.error);

    const auth = await call(srv.port, '/api/authorize', { body: {} });
    const accountId = auth.json.data.accountId;
    const noIds = await call(srv.port, '/api/cart/shelve', { body: { accountId, ids: [] } });
    equal(noIds.status, 400);
    assert(String(noIds.json.error).includes('勾选'), noIds.json.error);
  } finally {
    await srv.dispose();
  }
});

await testAsync('POST 缺本地请求头时被拒（写接口不允许跨站顺手调用）', async () => {
  const client = makeClient();
  const dir = path.join(t.dir, 'guard');
  const srv = await boot(dir, client);
  try {
    const res = await fetch('http://127.0.0.1:' + srv.port + '/api/cart/add', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ accountId: 'x', ids: [1] }),
    });
    equal(res.status, 403);
  } finally {
    await srv.dispose();
  }
});

summary();
