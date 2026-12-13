// 采集执行层：翻页节流、平台返空的三类区分、页数上限、去重与「不空翻」。
//
// 这一层只读平台（搜索），所以测试全部用进程内替身：不连平台、不碰真实账号。
// 重点不是「能搜到货」，而是「搜到货之后会不会重复入库、会不会把故障当搜完、
// 会不会在没货时一直翻页烧配额」。
import { collectOneGroup, mergeGroupCounts, describeGroup, GROUP_RESULT, waitSlice } from '../miniapp/node/lib/collection-service.mjs';
import { ok, fail, AppError } from '../miniapp/node/lib/result.mjs';
import { normalizeRhythm, MAX_CONSECUTIVE_NO_NEW } from '../miniapp/node/lib/collection.mjs';
import { test, testAsync, assert, equal, summary } from './_harness.mjs';

const rhythm0 = normalizeRhythm({ searchIntervalMs: 0, groupSwitchMs: 0 });

const item = (id, over = {}) => ({
  relItemId: String(id),
  distributeItemId: 'd' + id,
  itemTitle: '商品' + id,
  zkFinalPrice: '19.9',
  soldCountThirtyDays: '12',
  ...over,
});

/** 平台替身：按脚本逐页返回；记录每次请求的 payload 与等待。 */
const makeClient = (pages = []) => {
  const calls = { search: [], payloads: [] };
  return {
    calls,
    async searchItems(payload) {
      calls.payloads.push(payload);
      const idx = calls.search.length;
      calls.search.push(1);
      const page = pages[idx];
      if (typeof page === 'function') return page(payload, idx);
      if (page === undefined) return ok({ result: 1, data: { itemList: [] } });
      return page;
    },
  };
};

const pageOf = (items) => ok({ result: 1, data: { itemList: items } });

// ---------------------------------------------------------------------------
// 翻页与节流
// ---------------------------------------------------------------------------
await testAsync('D2 翻页：第 1 页不等，后续每页前按「翻页间隔」等待', async () => {
  const client = makeClient([
    pageOf(Array.from({ length: 20 }, (_, i) => item(i + 1))),
    pageOf(Array.from({ length: 20 }, (_, i) => item(i + 21))),
    pageOf([item(41)]),
  ]);
  const sleeps = [];
  const sleep = async (ms) => { sleeps.push(ms); };
  const out = await collectOneGroup({
    client, keyword: '保温杯', spec: {}, sleep, rhythm: normalizeRhythm({ searchIntervalMs: 2000 }),
    maxPages: 5, pageSize: 20,
  });
  equal(out.status, GROUP_RESULT.OK);
  equal(out.pages, 3);
  equal(out.fetched, 41);
  equal(client.calls.search.length, 3);
  equal(sleeps.reduce((a, b) => a + b, 0), 4000, '两页之间各等 2000ms，第 1 页不等');
  assert(sleeps.every((ms) => ms <= 1000), '等待要分片，停止才能秒级响应：' + JSON.stringify(sleeps));
});

await testAsync('D2 翻页：请求体带上组规格与游标（区间为空时不写字段）', async () => {
  const client = makeClient([pageOf([item(1)])]);
  await collectOneGroup({
    client, keyword: '水杯', spec: { channelId: 9, priceMin: 0, priceMax: 30 }, rhythm: rhythm0,
    maxPages: 2, pageSize: 20,
  });
  const p0 = client.calls.payloads[0];
  equal(p0.keyWord, '水杯');
  equal(p0.channelId, 9);
  equal(String(p0.priceStart), '0');
  equal(String(p0.priceEnd), '30');
  assert(!('rateStart' in p0), '没设佣金下限就不写该字段');
  equal(p0.pcursor, 0);
});

await testAsync('D2 翻页：页数上限到了就停（不在平台里翻到天荒地老）', async () => {
  const full = () => pageOf(Array.from({ length: 20 }, (_, i) => item(Math.random())));
  const client = makeClient([full, full, full, full]);
  const out = await collectOneGroup({
    client, keyword: 'k', spec: {}, rhythm: rhythm0, maxPages: 2, pageSize: 20,
  });
  equal(client.calls.search.length, 2);
  equal(out.pages, 2);
  equal(out.status, GROUP_RESULT.OK);
});

await testAsync('D2 短页即到底：不满一页就结束本组，不再多请求一次', async () => {
  const client = makeClient([pageOf([item(1), item(2)])]);
  const out = await collectOneGroup({ client, keyword: 'k', spec: {}, rhythm: rhythm0, pageSize: 20 });
  equal(client.calls.search.length, 1);
  equal(out.status, GROUP_RESULT.OK);
  equal(out.fetched, 2);
});

// ---------------------------------------------------------------------------
// 去重
// ---------------------------------------------------------------------------
await testAsync('D2 去重：已在库的不再返回，本批重复只留一条', async () => {
  const client = makeClient([pageOf([item(1), item(2), item(2), item(3)])]);
  const out = await collectOneGroup({
    client, keyword: 'k', spec: {}, rhythm: rhythm0,
    existingIds: new Set(['3']), pageSize: 20,
  });
  equal(out.items.map((x) => x.relItemId), ['1', '2']);
  equal(out.duplicate, 1, '已在库单独计一档');
  equal(out.repeated, 1, '本批重复单独计一档');
  equal(out.invalid, 0);
});

await testAsync('D2 去重：跨页共享 seen（同一件货在第二页又出现时不算新品）', async () => {
  const client = makeClient([
    pageOf(Array.from({ length: 20 }, (_, i) => item(i + 1))),
    pageOf([item(1), item(2), item(99)]),
  ]);
  const seen = new Set();
  const out = await collectOneGroup({ client, keyword: 'k', spec: {}, rhythm: rhythm0, seen, pageSize: 20 });
  equal(out.fetched, 23, '两页原始读到的条数都算');
  equal(out.items.length, 21, '第一页 20 条 + 第二页真正新的 1 条');
  assert(out.items.some((x) => x.relItemId === '99'), '第二页的新品要进 accept');
  equal(out.duplicate, 0);
  equal(out.repeated, 2, '第二页里重复出现的 1、2 要单独计数');
  assert(seen.has('1') && seen.has('99'), 'seen 要带着跨页结果交回调用方');
});

// ---------------------------------------------------------------------------
// 平台返空：三类区分
// ---------------------------------------------------------------------------
await testAsync('D2 返空：正常空列表 = 零数据（不是故障），交给调用方升退避档', async () => {
  const client = makeClient([pageOf([])]);
  const out = await collectOneGroup({ client, keyword: 'k', spec: {}, rhythm: rhythm0 });
  equal(out.status, GROUP_RESULT.ZERO_DATA);
  equal(out.emptyKind, 'empty');
  equal(out.error, null, '平台正常应答不该被当成错误');
});

await testAsync('D2 返空：业务错误（result=109）= 故障，要退避重试而不是当成搜完', async () => {
  const client = makeClient([ok({ result: 109, errorMsg: '' })]);
  const out = await collectOneGroup({ client, keyword: 'k', spec: {}, rhythm: rhythm0 });
  equal(out.status, GROUP_RESULT.ERROR);
  equal(out.error.kind, 'platform');
  equal(out.error.retryable, true);
});

await testAsync('D2 返空：空响应体 = 网络类故障（no_body），不当成搜完', async () => {
  const client = makeClient([ok(null)]);
  const out = await collectOneGroup({ client, keyword: 'k', spec: {}, rhythm: rhythm0 });
  equal(out.status, GROUP_RESULT.ERROR);
  equal(out.error.kind, 'network');
});

await testAsync('D2 失败分类：登录失效带上 stop 标记，调用方据此停线', async () => {
  const client = makeClient([() => fail(new AppError('SESSION_INVALID', '登录态已失效'))]);
  const out = await collectOneGroup({ client, keyword: 'k', spec: {}, rhythm: rhythm0 });
  equal(out.status, GROUP_RESULT.ERROR);
  equal(out.error.kind, 'session');
  equal(out.error.stop, true);
});

// ---------------------------------------------------------------------------
// 连续无新品：提前结束，不空翻
// ---------------------------------------------------------------------------
await testAsync('D2 连续无新品：达到阈值就结束本组（空翻只是在烧配额）', async () => {
  // 每页都是「已在库」的商品：有数据但一条都进不了库
  const existing = new Set(Array.from({ length: 200 }, (_, i) => String(i + 1)));
  const pages = Array.from({ length: 6 }, (_, p) => () => pageOf(
    Array.from({ length: 20 }, (_, i) => item(p * 20 + i + 1)),
  ));
  const client = makeClient(pages);
  const out = await collectOneGroup({
    client, keyword: 'k', spec: {}, rhythm: rhythm0, existingIds: existing, maxPages: 10, pageSize: 20,
  });
  equal(out.status, GROUP_RESULT.NO_NEW);
  equal(client.calls.search.length, MAX_CONSECUTIVE_NO_NEW, '连续 ' + MAX_CONSECUTIVE_NO_NEW + ' 页无新品就停');
  equal(out.items.length, 0);
});

// ---------------------------------------------------------------------------
// 停止与计数合并
// ---------------------------------------------------------------------------
await testAsync('D2 停止：等待期间被停止会立刻结束，不再发下一次请求', async () => {
  const client = makeClient([pageOf(Array.from({ length: 20 }, (_, i) => item(i + 1)))]);
  let stopped = false;
  const sleep = async () => { stopped = true; };
  const out = await collectOneGroup({
    client, keyword: 'k', spec: {}, rhythm: normalizeRhythm({ searchIntervalMs: 5000 }),
    sleep, isStopped: () => stopped, maxPages: 5, pageSize: 20,
  });
  equal(out.status, GROUP_RESULT.STOPPED);
  equal(client.calls.search.length, 1, '停止后不得再发请求');
});

await testAsync('D2 waitSlice：分片等待，停止后立刻返回 false', async () => {
  const slices = [];
  let stop = false;
  const p = waitSlice(async (ms) => { slices.push(ms); if (slices.length === 2) stop = true; }, 5000, () => stop);
  equal(await p, false);
  equal(slices, [1000, 1000], '每片最多 1 秒');
  equal(await waitSlice(async () => {}, 0, () => false), true);
});

test('D2 计数合并：入库结果来自本地库写入层（单一真源），这里只做合并', () => {
  const merged = mergeGroupCounts(
    { fetched: 20, duplicate: 1, repeated: 1, invalid: 1 },
    { added: ['1', '2'], exists: ['3'], zeroSales: ['4'], invalid: [] },
  );
  equal(merged.accepted, 2);
  equal(merged.duplicate, 2, '本批重复 + 已在库合并成「跳过·重复」');
  equal(merged.belowMin, 1, '月销量门槛只有本地库写入层一个实现');
  equal(merged.invalid, 1);
  equal(merged.fetched, 20);
});

test('D2 日志措辞：零数据 / 饱和 / 正常三种说法不同（不给用户「搜完了」的假象）', () => {
  const zero = describeGroup({ status: GROUP_RESULT.ZERO_DATA, keyword: 'k' });
  const full = describeGroup({ status: GROUP_RESULT.NO_NEW, keyword: 'k', counts: { fetched: 60, accepted: 0 } });
  const okText = describeGroup({ status: GROUP_RESULT.OK, keyword: 'k', groupLabel: '价<30', counts: { fetched: 20, accepted: 3, duplicate: 2 } });
  assert(/一条数据都没返回/.test(zero), zero);
  assert(/已饱和/.test(full), full);
  assert(/入库 3 条/.test(okText), okText);
  assert(zero !== full && full !== okText);
});

summary();
