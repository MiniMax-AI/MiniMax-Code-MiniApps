// S2 编排层：C8–C12 的整链（含账号单例、直播间 ID 探测、本地库回写、整轮跳过）。
//
// 这里的每个用例都断言「平台上实际发生了几次写」，以及「本地库被改成了什么」。
// 只断言返回值的测试挡不住「界面显示成功但车没上」或「失败后又偷偷发了一次」。
import path from 'node:path';
import { LiveAssistantDomain } from '../miniapp/node/lib/domain.mjs';
import { Authorizer } from '../miniapp/node/lib/auth.mjs';
import { dirs } from '../miniapp/node/lib/paths.mjs';
import { ok, fail, AppError } from '../miniapp/node/lib/result.mjs';
import { settleMessage } from '../miniapp/node/lib/shared/cart-view.mjs';
import { testAsync, assert, equal, tempDir, summary, fakeClock } from './_harness.mjs';

const t = tempDir('ks-cart-domain-');

const loginCookies = () => ([
  { name: 'userId', value: '10010001', domain: '.kwaixiaodian.com' },
  { name: 'passToken', value: 'pt', domain: '.kwaixiaodian.com' },
  { name: 'sid', value: 's', domain: '.kwaixiaodian.com' },
]);

const fakeLauncher = (cookies = loginCookies()) => () => ({
  async launch() { return { async cookies() { return cookies; }, async close() {} }; },
});

const cards = (ids, soldOver = {}) => ids.map((id) => ({
  commodityId: id,
  dataIndexAreaList: [{ key: '成交/库存', value: (soldOver[id] === undefined ? 0 : soldOver[id]) + '/5000' }],
}));

/**
 * 一个可编程的平台替身：记录所有写调用，供测试断言次数与顺序。
 * 读接口（searchItems）返回固定两条商品，让本地库能装进东西。
 */
const makeClient = (script = {}) => {
  const calls = { shelfSave: [], shelfIgnore: [], modify: [], start: [], onsale: 0, waitOnSale: 0 };
  const seqPick = (seq, i, fallback) => {
    if (typeof seq === 'function') return seq(i);
    if (Array.isArray(seq)) { if (!seq.length) return fallback; return seq[Math.min(i, seq.length - 1)]; }
    if (seq !== undefined) return seq;
    return fallback;
  };
  const client = {
    calls,
    async sysInfo() { return ok({ result: 1, data: { sellerName: '测试小店' } }); },
    async searchItems(payload) {
      const kw = String(payload.keyWord || '');
      if (/^\d+$/.test(kw)) {
        const item = { relItemId: kw, distributeItemId: 'd' + kw, itemTitle: '商品' + kw, zkFinalPrice: '10', soldCountThirtyDays: '9' };
        return ok({ result: 1, data: { itemList: [item] } });
      }
      return ok({ result: 1, data: { itemList: [] } });
    },
    async saveShelfItem(args) {
      const i = calls.shelfSave.length; calls.shelfSave.push(args);
      return seqPick(script.shelfSave, i, ok({ pickSuccess: true }));
    },
    async ignoreShelfRemind(args) {
      const i = calls.shelfIgnore.length; calls.shelfIgnore.push(args);
      return seqPick(script.shelfIgnore, i, ok({ result: 1 }));
    },
    async onsale() {
      const i = calls.onsale; calls.onsale += 1;
      return seqPick(script.onsale, i, ok({ result: 1, data: { commodityCardList: [] } }));
    },
    async waitOnSale() {
      const i = calls.waitOnSale; calls.waitOnSale += 1;
      return seqPick(script.waitOnSale, i, ok({ result: 1, data: { liveStreamId: 9001 } }));
    },
    async cartModify(args) {
      const i = calls.modify.length; calls.modify.push(args);
      return seqPick(script.modify, i, ok({ result: 1 }));
    },
    async recordStart(args) {
      const i = calls.start.length; calls.start.push(args);
      return seqPick(script.start, i, ok({ result: 1 }));
    },
  };
  return client;
};

const makeDomain = async (dir, client) => {
  const authorizer = new Authorizer({
    dataDir: dirs(dir).authProfiles, launcherFactory: fakeLauncher(), timeoutMs: 5000, pollMs: 10,
  });
  const d = new LiveAssistantDomain({
    dataDir: dir, authorizer, clientFactory: () => client,
    checkTimeoutMs: 3000, importThrottleMs: 0, importSleep: async () => {},
    explainSleep: async () => {},
  });
  await d.init();
  return d;
};

/** 造一个已授权账号（走真实授权流程，用假浏览器）。 */
const seedAccount = async (d) => {
  const r = await d.authorize({ label: '测试账号' });
  assert(r.ok, '授权失败：' + (r.error && r.error.message));
  return r.value.accountId;
};

/** 往本地库塞两条商品（走真实的「按 ID 验证 → 入库」路径）。 */
const seedItems = async (d, accountId, ids = ['101', '102']) => {
  const r = await d.importIds({ accountId, text: ids.join('\n'), target: 'local', mode: 'plain' });
  assert(r.ok, '导入失败：' + (r.error && r.error.message));
  return r.value;
};

// ---------------------------------------------------------------------------
// C8 加货架
// ---------------------------------------------------------------------------
await testAsync('C8 加货架：成功时本地库置为已上货架，只发一次写', async () => {
  const client = makeClient({ shelfSave: ok({ pickSuccess: true }) });
  const d = await makeDomain(path.join(t.dir, 'shelf-ok'), client);
  const acc = await seedAccount(d);
  await seedItems(d, acc, ['101']);
  const r = await d.shelveItems({ accountId: acc, ids: ['101'] });
  assert(r.ok, r.error && r.error.message);
  equal(r.value.succeeded, 1);
  equal(r.value.failed, 0);
  equal(r.value.unknown, 0);
  equal(client.calls.shelfSave.length, 1);
  const row = d.catalog.findLocal(acc, '101');
  equal(row.shelfState, 'success');
  assert(row.shelvedAt > 0, '成功必须记下上架时间');
  await d.dispose();
});

await testAsync('C8 加货架：平台没给明确结果 -> unknown、不重发、本地库不置已上架', async () => {
  const client = makeClient({ shelfSave: ok({ data: {} }) }); // pickSuccess 缺失
  const d = await makeDomain(path.join(t.dir, 'shelf-unknown'), client);
  const acc = await seedAccount(d);
  await seedItems(d, acc, ['101']);
  const r = await d.shelveItems({ accountId: acc, ids: ['101'] });
  assert(r.ok);
  equal(r.value.unknown, 1);
  equal(r.value.succeeded, 0);
  equal(client.calls.shelfSave.length, 1, '不知道时不重发写请求');
  equal(client.calls.shelfIgnore.length, 0, '不知道时不发 ignore');
  const row = d.catalog.findLocal(acc, '101');
  equal(row.shelfState, 'unknown');
  equal(row.shelvedAt, 0, '不知道时不能写"已上架"');
  equal(row.shelfFails, 0, '不知道时也不该累计失败次数（那会催着用户重试）');
  assert(r.value.message.includes('待确认'), r.value.message);
  await d.dispose();
});

await testAsync('C8 加货架：需手动授权时标记 authBlocked，且只发一次写', async () => {
  const client = makeClient({
    shelfSave: [ok({ pickSuccess: false, data: { remindContent: '需要授权推广' } }),
                ok({ pickSuccess: false, errorMsg: 'SUCCESS', data: { remindContent: '需要授权推广, 推广持续有效' } })],
  });
  const d = await makeDomain(path.join(t.dir, 'shelf-auth'), client);
  const acc = await seedAccount(d);
  await seedItems(d, acc, ['101']);
  const r = await d.shelveItems({ accountId: acc, ids: ['101'] });
  assert(r.ok);
  equal(r.value.failed, 1);
  equal(r.value.authRequired, 1);
  equal(client.calls.shelfSave.length, 2, '确认流程是两次 save（第二次是确认后的正常重发）');
  equal(client.calls.shelfIgnore.length, 1);
  const row = d.catalog.findLocal(acc, '101');
  equal(row.authBlocked, 1);
  assert(r.value.message.includes('手动上架'), r.value.message);
  await d.dispose();
});

await testAsync('C8 加货架：缺分销商品 ID 时拒绝发请求（不拿空串顶替）', async () => {
  const client = makeClient();
  const d = await makeDomain(path.join(t.dir, 'shelf-no-dist'), client);
  const acc = await seedAccount(d);
  // 直接塞一条只有 relItemId 的记录（模拟旧数据/手工导入）
  await d.catalog.addLocal(acc, { relItemId: '999', title: '缺分销ID', soldCount: '1' }, {
    addedFrom: 'manual',
  });
  const r = await d.shelveItems({ accountId: acc, ids: ['999'] });
  assert(r.ok);
  equal(r.value.failed, 1);
  equal(client.calls.shelfSave.length, 0, '两个 ID 缺一不可，不能发请求');
  assert(r.value.rows[0].detail.includes('分销商品 ID'));
  await d.dispose();
});

await testAsync('C8 加货架：登录态失效时中止本批并明确报失效', async () => {
  const client = makeClient({ shelfSave: fail(new AppError('SESSION_INVALID', '登录态已失效', { status: 401 })) });
  const d = await makeDomain(path.join(t.dir, 'shelf-expired'), client);
  const acc = await seedAccount(d);
  await seedItems(d, acc, ['101']);
  const r = await d.shelveItems({ accountId: acc, ids: ['101'] });
  assert(!r.ok, '登录失效应整体失败');
  equal(r.error.code, 'SESSION_INVALID');
  equal(client.calls.shelfSave.length, 1, '失效后不许继续对后面的商品发写');
  await d.dispose();
});

// ---------------------------------------------------------------------------
// 直播间探测
// ---------------------------------------------------------------------------
await testAsync('探测直播间：读不到必须报"没读到"，不许编一个默认 ID', async () => {
  const client = makeClient({ waitOnSale: ok({ result: 1, data: {} }) });
  const d = await makeDomain(path.join(t.dir, 'probe-fail'), client);
  const acc = await seedAccount(d);
  const r = await d.probeLive({ accountId: acc });
  assert(!r.ok);
  equal(r.error.code, 'NO_LIVE_STREAM');
  assert(r.error.message.includes('开播'), r.error.message);
  await d.dispose();
});

await testAsync('探测直播间：读到 ID 后缓存到本场，写操作用它', async () => {
  const client = makeClient({ waitOnSale: ok({ data: { liveStreamId: '8801' } }) });
  const d = await makeDomain(path.join(t.dir, 'probe-ok'), client);
  const acc = await seedAccount(d);
  const r = await d.probeLive({ accountId: acc });
  assert(r.ok);
  equal(r.value.liveStreamId, 8801);
  equal(r.value.liveStreamIdMasked, '***801', '直播 ID 只保留末 3 位');
  assert(!r.value.liveStreamIdMasked.includes('8801'), '脱敏后不应还原出完整 ID');
  const st = d.snapshot();
  equal(st.live[acc].liveStreamId, 8801);
  await d.dispose();
});

await testAsync('探测直播间：缓存随「清掉本场」失效（避免写上一场）', async () => {
  const client = makeClient({ waitOnSale: ok({ data: { liveStreamId: 8801 } }) });
  const d = await makeDomain(path.join(t.dir, 'probe-clear'), client);
  const acc = await seedAccount(d);
  await d.probeLive({ accountId: acc });
  const cleared = await d.clearLive({ accountId: acc });
  assert(cleared.ok);
  equal(cleared.value.liveStreamId, null);
  await d.dispose();
});

// ---------------------------------------------------------------------------
// C11 读车
// ---------------------------------------------------------------------------
await testAsync('C11 读车：成功时给出车上商品与成交，标出无本地记录的与固定的', async () => {
  const client = makeClient({
    onsale: ok({ data: { commodityCardList: cards([101, 102, 777], { 101: 2, 102: 0, 777: 5 }) } }),
  });
  const d = await makeDomain(path.join(t.dir, 'read-ok'), client);
  const acc = await seedAccount(d);
  await seedItems(d, acc, ['101', '102']);
  await d.addFixedOne({ accountId: acc, relItemId: '102' });
  const r = await d.readCart({ accountId: acc });
  assert(r.ok);
  equal(r.value.ok, true);
  equal(r.value.count, 3);
  equal(r.value.items.find((x) => x.relItemId === '101').sold, 2);
  equal(r.value.items.find((x) => x.relItemId === '777').inLibrary, false);
  equal(r.value.items.find((x) => x.relItemId === '102').fixed, true);
  equal(r.value.unknownSales, 0);
  await d.dispose();
});

await testAsync('C11 读车：接口失败时如实返回 ok=false，不当成空车', async () => {
  const client = makeClient({ onsale: fail(new AppError('TIMEOUT', '读车超时')) });
  const d = await makeDomain(path.join(t.dir, 'read-fail'), client);
  const acc = await seedAccount(d);
  const r = await d.readCart({ accountId: acc });
  assert(r.ok, '读失败本身不是路由错误，要作为业务值返回');
  equal(r.value.ok, false);
  equal(r.value.items.length, 0);
  assert(r.value.reason.includes('超时'), r.value.reason);
  const logs = await d.recentLogs(acc);
  assert(logs.value.rows.some((x) => x.kind === 'cart_read_failed'), '读失败必须留日志');
  await d.dispose();
});

await testAsync('C11 读车：结构不对按"读不到"处理（不能当空车）', async () => {
  const client = makeClient({ onsale: ok({ data: { commodityCardList: 'oops' } }) });
  const d = await makeDomain(path.join(t.dir, 'read-struct'), client);
  const acc = await seedAccount(d);
  const r = await d.readCart({ accountId: acc });
  equal(r.value.ok, false);
  assert(r.value.reason.includes('格式'), r.value.reason);
  await d.dispose();
});

// ---------------------------------------------------------------------------
// C9 上车 / 下车
// ---------------------------------------------------------------------------
await testAsync('C9 上车：只加新的，写一次，本地库打上上车时间', async () => {
  const client = makeClient({
    onsale: ok({ data: { commodityCardList: cards([101]) } }),
    waitOnSale: ok({ data: { liveStreamId: 9001 } }),
    modify: ok({ result: 1 }),
  });
  const d = await makeDomain(path.join(t.dir, 'add'), client);
  const acc = await seedAccount(d);
  await seedItems(d, acc, ['102']);
  const r = await d.addToCart({ accountId: acc, ids: ['101', '102'] });
  assert(r.ok, r.error && r.error.message);
  equal(r.value.added, 1);
  equal(client.calls.modify.length, 1);
  equal(client.calls.modify[0].opType, 'ADD');
  equal(client.calls.modify[0].afterIds, [101, 102]);
  const row = d.catalog.findLocal(acc, '102');
  assert(row.cartAddedAt > 0, '上车成功要打上时间');
  const logs = await d.recentLogs(acc);
  assert(logs.value.rows.some((x) => x.kind === 'cart_add'), '上车要留日志');
  await d.dispose();
});

await testAsync('C9 上车：结果未知时只发一次写，日志明确写"结果未知"', async () => {
  const client = makeClient({
    onsale: [ok({ data: { commodityCardList: cards([101]) } }), fail(new AppError('NETWORK_ERROR', '回查也失败'))],
    waitOnSale: ok({ data: { liveStreamId: 9001 } }),
    modify: fail(new AppError('TIMEOUT', '超时')),
  });
  const d = await makeDomain(path.join(t.dir, 'add-unknown'), client);
  const acc = await seedAccount(d);
  const r = await d.addToCart({ accountId: acc, ids: ['102'] });
  assert(r.ok);
  equal(r.value.outcome, 'unknown');
  equal(client.calls.modify.length, 1, '结果未知时不能重发 cart_modify');
  const logs = await d.recentLogs(acc);
  assert(logs.value.rows.some((x) => x.kind === 'cart_add_unknown'), '结果未知必须留痕');
  await d.dispose();
});

await testAsync('C9 上车：读车失败时本轮不上车，且不写车', async () => {
  const client = makeClient({
    onsale: fail(new AppError('NETWORK_ERROR', '读不到车')),
    waitOnSale: ok({ data: { liveStreamId: 9001 } }),
  });
  const d = await makeDomain(path.join(t.dir, 'add-readfail'), client);
  const acc = await seedAccount(d);
  const r = await d.addToCart({ accountId: acc, ids: ['102'] });
  assert(r.ok);
  equal(client.calls.modify.length, 0);
  assert(r.value.message.includes('读车失败'), r.value.message);
  await d.dispose();
});

await testAsync('C9 上车：没有直播间时明确拒绝，不发写', async () => {
  const client = makeClient({ waitOnSale: ok({ data: {} }) });
  const d = await makeDomain(path.join(t.dir, 'add-nolive'), client);
  const acc = await seedAccount(d);
  const r = await d.addToCart({ accountId: acc, ids: ['102'] });
  assert(!r.ok);
  equal(r.error.code, 'NO_LIVE_STREAM');
  equal(client.calls.modify.length, 0);
  await d.dispose();
});

await testAsync('C9 下车：写一次，车上的商品数按平台返回更新', async () => {
  const client = makeClient({
    onsale: ok({ data: { commodityCardList: cards([101, 102]) } }),
    waitOnSale: ok({ data: { liveStreamId: 9001 } }),
    modify: ok({ result: 1 }),
  });
  const d = await makeDomain(path.join(t.dir, 'remove'), client);
  const acc = await seedAccount(d);
  const r = await d.removeFromCart({ accountId: acc, ids: ['102'] });
  assert(r.ok);
  equal(r.value.removed, 1);
  equal(client.calls.modify.length, 1);
  equal(client.calls.modify[0].opType, 'REMOVE');
  await d.dispose();
});

await testAsync('C9 下车：平台报「不在架」时淘汰本地候选（清已上架标记）', async () => {
  const client = makeClient({
    onsale: ok({ data: { commodityCardList: cards([101]) } }),
    waitOnSale: ok({ data: { liveStreamId: 9001 } }),
    modify: ok({ result: 0, error_msg: '以下商品无法上车:商品不在架, 请上架后再试:102' }),
  });
  const d = await makeDomain(path.join(t.dir, 'add-noshelf'), client);
  const acc = await seedAccount(d);
  await seedItems(d, acc, ['102']);
  await d.catalog.markShelfResult(acc, '102', { state: 'success' });
  const r = await d.addToCart({ accountId: acc, ids: ['102'] });
  assert(r.ok);
  equal(r.value.outcome, 'failed');
  const row = d.catalog.findLocal(acc, '102');
  equal(row.shelvedAt, 0, '平台说不在架，本地的"已上架"必须撤掉');
  assert(row.shelfFails >= 1);
  await d.dispose();
});

// ---------------------------------------------------------------------------
// C10 讲解
// ---------------------------------------------------------------------------
await testAsync('C10 讲解：同品重复 start 返回 21 -> 报"已在讲解中"，只发一次', async () => {
  const client = makeClient({
    waitOnSale: ok({ data: { liveStreamId: 9001 } }),
    start: ok({ result: 21, error_msg: '当前商品正在讲解中' }),
  });
  const d = await makeDomain(path.join(t.dir, 'explain-21'), client);
  const acc = await seedAccount(d);
  const r = await d.explainItem({ accountId: acc, relItemId: '101' });
  assert(r.ok, r.error && r.error.message);
  equal(r.value.ok, true);
  equal(r.value.kind, 'already');
  equal(client.calls.start.length, 1);
  assert(r.value.text.includes('已经在讲解中'), r.value.text);
  await d.dispose();
});

await testAsync('C10 讲解：120103005 -> 退避一次后成功，两次 start 之间有等待', async () => {
  const slept = [];
  const client = makeClient({
    waitOnSale: ok({ data: { liveStreamId: 9001 } }),
    start: [ok({ result: 120103005, error_msg: '操作过于频繁' }), ok({ result: 1 })],
  });
  const authorizer = new Authorizer({
    dataDir: dirs(path.join(t.dir, 'explain-fast')).authProfiles,
    launcherFactory: fakeLauncher(), timeoutMs: 5000, pollMs: 10,
  });
  const d = new LiveAssistantDomain({
    dataDir: path.join(t.dir, 'explain-fast'),
    authorizer, clientFactory: () => client, checkTimeoutMs: 3000,
    importThrottleMs: 0, importSleep: async () => {},
    explainSleep: async (ms) => { slept.push(ms); },
  });
  await d.init();
  const acc = await seedAccount(d);
  const r = await d.explainItem({ accountId: acc, relItemId: '101' });
  assert(r.ok);
  equal(r.value.ok, true);
  equal(client.calls.start.length, 2);
  assert(slept.length >= 1 && slept[0] >= 2500, '退避等待不足 2.5 秒：' + slept.join(','));
  await d.dispose();
});

await testAsync('C10 讲解：连点两次不同商品，第二次前会补足 2.5 秒间隔', async () => {
  const waits = [];
  const client = makeClient({
    waitOnSale: ok({ data: { liveStreamId: 9001 } }),
    start: ok({ result: 1 }),
  });
  const dir = path.join(t.dir, 'explain-gap');
  const authorizer = new Authorizer({
    dataDir: dirs(dir).authProfiles, launcherFactory: fakeLauncher(), timeoutMs: 5000, pollMs: 10,
  });
  const clock = fakeClock();
  const d = new LiveAssistantDomain({
    dataDir: dir, authorizer, clientFactory: () => client, checkTimeoutMs: 3000,
    now: clock.now,
    importThrottleMs: 0, importSleep: async () => {},
    explainSleep: async (ms) => { waits.push(ms); clock.advance(ms); },
  });
  await d.init();
  const acc = await seedAccount(d);
  await d.explainItem({ accountId: acc, relItemId: '101' });
  await d.explainItem({ accountId: acc, relItemId: '102' });
  equal(client.calls.start.length, 2);
  equal(waits.length, 1, '第二次讲解前应补足间隔');
  assert(waits[0] >= 2500, '间隔不足 2.5 秒：' + waits[0]);
  await d.dispose();
});

await testAsync('C10 讲解：失败时不留"讲解成功"记录', async () => {
  const client = makeClient({
    waitOnSale: ok({ data: { liveStreamId: 9001 } }),
    start: ok({ result: 0, error_msg: '直播不存在' }),
  });
  const d = await makeDomain(path.join(t.dir, 'explain-fail'), client);
  const acc = await seedAccount(d);
  const before = d.stats.snapshot(acc).explainedTotal;
  const r = await d.explainItem({ accountId: acc, relItemId: '101' });
  assert(r.ok);
  equal(r.value.ok, false);
  equal(d.stats.snapshot(acc).explainedTotal, before, '讲解失败不该计入讲解次数');
  await d.dispose();
});

await testAsync('B3 读正在讲解：没有在讲时返回 null（不编造商品）', async () => {
  const client = makeClient({ waitOnSale: ok({ data: { shopCarItem: { recordingItemList: [] } } }) });
  const d = await makeDomain(path.join(t.dir, 'explaining-none'), client);
  const acc = await seedAccount(d);
  const r = await d.readExplaining({ accountId: acc });
  assert(r.ok);
  equal(r.value.itemId, null);
  await d.dispose();
});

// ---------------------------------------------------------------------------
// C12 结算
// ---------------------------------------------------------------------------
await testAsync('C12 结算：读车失败整轮跳过，不清任何非固定商品、也不升级', async () => {
  const client = makeClient({
    onsale: fail(new AppError('TIMEOUT', '读车超时')),
    waitOnSale: ok({ data: { liveStreamId: 9001 } }),
  });
  const d = await makeDomain(path.join(t.dir, 'settle-skip'), client);
  const acc = await seedAccount(d);
  await seedItems(d, acc, ['101', '102']);
  const r = await d.settleCart({ accountId: acc });
  assert(r.ok, r.error && r.error.message);
  equal(r.value.skipped, true);
  equal(r.value.reason, 'read_failed');
  equal(r.value.removed, 0);
  equal(r.value.upgraded, 0);
  equal(client.calls.modify.length, 0, '读不到车时一次写车都不许发');
  const logs = await d.recentLogs(acc);
  assert(logs.value.rows.some((x) => x.kind === 'settle_skipped'), '整轮跳过必须留痕');
  assert(r.value.message.includes('跳过结算'), r.value.message);
  await d.dispose();
});

await testAsync('C12 结算：出单的升级固定，确凿 0 成交的清下车', async () => {
  const client = makeClient({
    onsale: ok({ data: { commodityCardList: cards([101, 102], { 101: 3, 102: 0 }) } }),
    waitOnSale: ok({ data: { liveStreamId: 9001 } }),
    modify: ok({ result: 1 }),
  });
  const d = await makeDomain(path.join(t.dir, 'settle'), client);
  const acc = await seedAccount(d);
  await seedItems(d, acc, ['101', '102']);
  const r = await d.settleCart({ accountId: acc });
  assert(r.ok);
  equal(r.value.upgraded, 1);
  equal(r.value.removed, 1);
  equal(client.calls.modify.length, 1);
  equal(client.calls.modify[0].opType, 'REMOVE');
  const fixed = d.catalog.listFixed(acc);
  assert(fixed.some((x) => String(x.relItemId) === '101'), '成交商品应进固定区');
  await d.dispose();
});

await testAsync('C12 结算：成交读不到的商品一律保留（不当成 0 成交清掉）', async () => {
  const client = makeClient({
    onsale: ok({ data: { commodityCardList: [{ commodityId: 101 }, { commodityId: 102 }] } }), // 两张卡都没有成交字段
    waitOnSale: ok({ data: { liveStreamId: 9001 } }),
  });
  const d = await makeDomain(path.join(t.dir, 'settle-unknown'), client);
  const acc = await seedAccount(d);
  await seedItems(d, acc, ['101', '102']);
  const r = await d.settleCart({ accountId: acc });
  assert(r.ok);
  equal(r.value.removed, 0, '读不到成交不许当 0');
  equal(r.value.upgraded, 0);
  equal(client.calls.modify.length, 0);
  equal(r.value.unknownSales, 2);
  await d.dispose();
});

await testAsync('C12 结算：固定区里的商品即使 0 成交也不清', async () => {
  const client = makeClient({
    onsale: ok({ data: { commodityCardList: cards([101], { 101: 0 }) } }),
    waitOnSale: ok({ data: { liveStreamId: 9001 } }),
    modify: ok({ result: 1 }),
  });
  const d = await makeDomain(path.join(t.dir, 'settle-fixed'), client);
  const acc = await seedAccount(d);
  await seedItems(d, acc, ['101']);
  await d.addFixedOne({ accountId: acc, relItemId: '101' });
  const r = await d.settleCart({ accountId: acc });
  assert(r.ok);
  equal(r.value.removed, 0);
  equal(client.calls.modify.length, 0);
  await d.dispose();
});

await testAsync('C12 结算：试运行只算不做（零写请求）', async () => {
  const client = makeClient({
    onsale: ok({ data: { commodityCardList: cards([101, 102], { 101: 3, 102: 0 }) } }),
    waitOnSale: ok({ data: { liveStreamId: 9001 } }),
  });
  const d = await makeDomain(path.join(t.dir, 'settle-dry'), client);
  const acc = await seedAccount(d);
  await seedItems(d, acc, ['101', '102']);
  const r = await d.settleCart({ accountId: acc, dryRun: true });
  assert(r.ok);
  equal(r.value.dryRun, true);
  equal(r.value.plan.upgrade.length, 1);
  equal(r.value.plan.remove.length, 1);
  equal(client.calls.modify.length, 0, '试运行不许发写');
  equal(d.catalog.listFixed(acc).length, 0, '试运行不许改本地固定区');
  await d.dispose();
});

await testAsync('C12 结算：豁免集合里的新货先留一轮（不立刻清）', async () => {
  const client = makeClient({
    onsale: ok({ data: { commodityCardList: cards([101, 102], { 101: 0, 102: 0 }) } }),
    waitOnSale: ok({ data: { liveStreamId: 9001 } }),
    modify: ok({ result: 1 }),
  });
  const d = await makeDomain(path.join(t.dir, 'settle-exempt'), client);
  const acc = await seedAccount(d);
  await seedItems(d, acc, ['101', '102']);
  const r = await d.settleCart({ accountId: acc, exemptIds: [102] });
  assert(r.ok);
  equal(r.value.removed, 1, '只有未被豁免的 101 该被清');
  equal(client.calls.modify[0].afterIds, [101]);
  await d.dispose();
});

await testAsync('C12 结算：刚上车未讲解的商品默认豁免，讲过一轮后才清', async () => {
  const zeroCar = ok({ data: { commodityCardList: cards([101], { 101: 0 }) } });
  const client = makeClient({
    onsale: [ok({ data: { commodityCardList: [] } }), zeroCar, zeroCar],
    waitOnSale: ok({ data: { liveStreamId: 9001 } }),
    modify: ok({ result: 1 }),
    start: ok({ result: 1 }),
  });
  const d = await makeDomain(path.join(t.dir, 'settle-default-exempt'), client);
  const acc = await seedAccount(d);
  await seedItems(d, acc, ['101']);
  // 走真实上车路径，给本地库打上 cartAddedAt
  const added = await d.addToCart({ accountId: acc, ids: ['101'] });
  assert(added.ok, JSON.stringify(added.error));
  equal(client.calls.modify.length, 1);
  const row = d.catalog.findLocal(acc, '101');
  assert(row.cartAddedAt > 0, '上车要打时间');

  // 第一次结算：刚上车未讲 -> 默认豁免，不清
  const r1 = await d.settleCart({ accountId: acc });
  assert(r1.ok, JSON.stringify(r1.error));
  equal(r1.value.removed, 0, '刚上车未讲解，默认豁免，不立刻清下车');
  assert(r1.value.plan.exempt.includes(101), 'plan.exempt 应包含 101');
  equal(client.calls.modify.length, 1, '豁免后结算不再发写');

  // 讲解成功后：讲过一轮 -> 不再豁免
  const ex = await d.explainItem({ accountId: acc, relItemId: '101' });
  assert(ex.ok && ex.value.ok, JSON.stringify(ex));
  const row2 = d.catalog.findLocal(acc, '101');
  assert(row2.lastExplainedAt > 0, '讲解成功要打 lastExplainedAt');

  // 第二次结算：讲过了 -> 清下车
  const r2 = await d.settleCart({ accountId: acc });
  assert(r2.ok);
  equal(r2.value.removed, 1, '讲过一轮后不再豁免，该清下车');
  assert(!r2.value.plan.exempt.includes(101));
  await d.dispose();
});

// ---------------------------------------------------------------------------
// P1-2 文案：豁免件数必须让用户看得见（后端两处 message）。
// 既有用例只断言 removed / plan.exempt，看不到「界面不提示」，这里钉死整句。
// ---------------------------------------------------------------------------
await testAsync('P1-2 文案：试运行结算在有豁免件时点名豁免件数', async () => {
  const zeroCar = ok({ data: { commodityCardList: cards([101], { 101: 0 }) } });
  const client = makeClient({
    onsale: [ok({ data: { commodityCardList: [] } }), zeroCar],
    waitOnSale: ok({ data: { liveStreamId: 9001 } }),
    modify: ok({ result: 1 }),
    start: ok({ result: 1 }),
  });
  const d = await makeDomain(path.join(t.dir, 'settle-exempt-dryrun-msg'), client);
  const acc = await seedAccount(d);
  await seedItems(d, acc, ['101']);
  const added = await d.addToCart({ accountId: acc, ids: ['101'] });
  assert(added.ok, JSON.stringify(added.error));

  const r = await d.settleCart({ accountId: acc, dryRun: true });
  assert(r.ok, JSON.stringify(r.error));
  equal(r.value.plan.exempt, [101], '试运行也要把被豁免的 0 成交 ID 收进 plan.exempt');
  equal(r.value.message,
    '试运行：将升级 0 件、清下车 0 件、豁免 1 件（刚上车尚未讲解）（未做任何写操作）');
  equal(client.calls.modify.length, 1, '试运行不许发写（modify 只有上车那一次）');
  await d.dispose();
});

await testAsync('P1-2 文案：正式结算在有豁免件时点名豁免件数', async () => {
  const zeroCar = ok({ data: { commodityCardList: cards([101], { 101: 0 }) } });
  const client = makeClient({
    onsale: [ok({ data: { commodityCardList: [] } }), zeroCar],
    waitOnSale: ok({ data: { liveStreamId: 9001 } }),
    modify: ok({ result: 1 }),
    start: ok({ result: 1 }),
  });
  const d = await makeDomain(path.join(t.dir, 'settle-exempt-run-msg'), client);
  const acc = await seedAccount(d);
  await seedItems(d, acc, ['101']);
  const added = await d.addToCart({ accountId: acc, ids: ['101'] });
  assert(added.ok, JSON.stringify(added.error));

  const r = await d.settleCart({ accountId: acc });
  assert(r.ok, JSON.stringify(r.error));
  equal(r.value.plan.exempt, [101], '正式结算同样要把被豁免的 0 成交 ID 收进 plan.exempt');
  equal(r.value.removed, 0, '豁免件不该被清下车');
  equal(r.value.message, '结算完成：升级固定 0 件，清下车 0 件、豁免 1 件（刚上车尚未讲解）');
  equal(client.calls.modify.length, 1, '豁免后结算不再发写（modify 只有上车那一次）');
  await d.dispose();
});

await testAsync('P2-5 settleMessage：removeFailed>0 报失败件数；=0 时文案逐字不变（R6）', async () => {
  // R6：既有精确串必须逐字保持
  equal(settleMessage({ upgraded: 0, removed: 0, exemptCount: 1 }),
    '结算完成：升级固定 0 件，清下车 0 件、豁免 1 件（刚上车尚未讲解）');
  const withFail = settleMessage({ upgraded: 0, removed: 0, removeFailed: 3, exemptCount: 1 });
  assert(withFail.includes('失败 3 件'), withFail);
});

await testAsync('P2-5 分批清车首读失败：剩余批次也计入 removeFailed（不漏报）', async () => {
  // 51 件 -> 2 批（CART_BATCH=50）；第一批读车失败提前退出，剩余 1 件也要计入失败。
  const ids51 = Array.from({ length: 51 }, (_, i) => 1000 + i);
  let onsaleCount = 0;
  let failOn = -1;
  const zeroCart = ok({ data: { commodityCardList: cards(ids51, Object.fromEntries(ids51.map((id) => [id, 0]))) } });
  const client = makeClient({
    onsale: () => { onsaleCount += 1; return onsaleCount === failOn ? fail(new AppError('NETWORK_ERROR', '清车读失败')) : zeroCart; },
    waitOnSale: ok({ data: { liveStreamId: 9001 } }),
    modify: ok({ result: 1 }),
  });
  const d = await makeDomain(path.join(t.dir, 'settle-readfail'), client);
  const acc = await seedAccount(d);
  await seedItems(d, acc, ids51.map(String));
  const add = await d.addToCart({ accountId: acc, ids: ids51.map(String) });
  assert(add.ok, JSON.stringify(add.error));
  // 全部讲过一轮 -> 不再豁免，进入 remove 计划
  for (const id of ids51) d.catalog.markExplained(acc, String(id));
  // settleCart 的第 1 次读车正常，第 2 次（第一批清车的 removeFromCart）读失败
  onsaleCount = 0; failOn = 2;
  const r = await d.settleCart({ accountId: acc });
  assert(r.ok, JSON.stringify(r.error));
  equal(r.value.removeFailed, 51, '首批读失败后剩余批次没计入');
  assert(r.value.message.includes('失败 51 件'), r.value.message);
  await d.dispose();
});
await testAsync('C12 结算：写车失败不谎报成功（removed 只计真正的成功）', async () => {
  const client = makeClient({
    onsale: [ok({ data: { commodityCardList: cards([101, 102], { 101: 0, 102: 0 }) } }),
             ok({ data: { commodityCardList: cards([101, 102]) } })],
    waitOnSale: ok({ data: { liveStreamId: 9001 } }),
    modify: ok({ result: 0, error_msg: '超过最大可挂车商品数, 当前 200 个' }),
  });
  const d = await makeDomain(path.join(t.dir, 'settle-wfail'), client);
  const acc = await seedAccount(d);
  await seedItems(d, acc, ['101', '102']);
  const r = await d.settleCart({ accountId: acc });
  assert(r.ok);
  equal(r.value.removed, 0, '写失败不能被记成已清');
  assert(r.value.removeFailed >= 1);
  await d.dispose();
});

// ---------------------------------------------------------------------------
// 全局：写请求一律走账号单例
// ---------------------------------------------------------------------------
await testAsync('写操作期间同一账号被单例锁住（第二个任务被拒）', async () => {
  let release = null;
  const gate = new Promise((r) => { release = r; });
  const client = makeClient({ shelfSave: async () => { await gate; return ok({ pickSuccess: true }); } });
  const d = await makeDomain(path.join(t.dir, 'lock'), client);
  const acc = await seedAccount(d);
  await seedItems(d, acc, ['101']);
  const first = d.shelveItems({ accountId: acc, ids: ['101'] });
  await new Promise((r) => { setTimeout(r, 20); });
  const second = await d.probeLive({ accountId: acc });
  assert(!second.ok, '并发任务应被拒');
  equal(second.error.code, 'ACCOUNT_BUSY');
  release();
  const done = await first;
  assert(done.ok);
  await d.dispose();
});

summary();
