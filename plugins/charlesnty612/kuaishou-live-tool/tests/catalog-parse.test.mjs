// 选品纯函数：平台两种响应形态、销量占位符、缺失字段 ≠ 0、粘贴文本解析。
import {
  extractItems, normalizeItem, hasErrorSignal, classifyResponse, summarizeResponse,
  parseSoldCount, soldGate, filterItems, sortItems, toNumber,
  parseFixedIdText, parseLinkOrIdText, channelIdFor, tagCodesFor, sortSpecFor,
  buildSearchPayload, PAGE_SIZE, DEFAULT_CHANNEL_ID,
} from '../miniapp/node/lib/catalog.mjs';
import { test, assert, equal, summary } from './_harness.mjs';

const rawItem = (over = {}) => ({
  relItemId: 12345678901,
  distributeItemId: 'd1',
  itemTitle: '测试商品',
  sellerName: '测试店',
  zkFinalPrice: '19.90',
  commissionRate: '20.5',
  profitAmount: '4.07',
  soldCountThirtyDays: '1500',
  itemImgUrl: 'img',
  isAdd: false,
  ...over,
});

test('形态 A（result 是对象）：仍能取到商品', () => {
  const items = extractItems({ result: { data: { itemList: [rawItem()] } } });
  equal(items.length, 1);
  equal(items[0].relItemId, '12345678901');
  equal(items[0].title, '测试商品');
});

test('形态 B（result 是业务码）：取顶层 data 下的商品', () => {
  const items = extractItems({ result: 1, data: { itemList: [rawItem(), rawItem({ relItemId: 2 })] } });
  equal(items.length, 2);
  equal(items[1].relItemId, '2');
});

test('data.list / data.items 两种键名都认', () => {
  equal(extractItems({ result: 1, data: { list: [rawItem()] } }).length, 1);
  equal(extractItems({ result: 1, data: { items: [rawItem()] } }).length, 1);
});

test('data 直接是数组时也能解析', () => {
  equal(extractItems({ result: { data: [rawItem()] } }).length, 1);
});

test('鉴权失败（result=109）：即使带形似商品的数组也返回空', () => {
  const resp = { result: 109, errorMsg: '当前登录失效', data: { list: [rawItem()] } };
  equal(hasErrorSignal(resp), true);
  equal(extractItems(resp), []);
  equal(classifyResponse(resp), 'biz_error');
});

test('errorMsg 只是成功回显（SUCCESS）时不算错误', () => {
  const resp = { result: 1, pickSuccess: false, errorMsg: 'SUCCESS', data: { itemList: [rawItem()] } };
  equal(hasErrorSignal(resp), false);
  equal(extractItems(resp).length, 1);
});

test('结构漂移兜底：固定键落空但存在商品数组', () => {
  const resp = { result: { data: { wrapper: { deeper: [rawItem()] } } } };
  equal(extractItems(resp).length, 1);
});

test('结构漂移兜底不会把非商品数组当成商品', () => {
  const resp = { result: { data: { stats: [{ n: 1 }, { n: 2 }] } } };
  equal(extractItems(resp), []);
  equal(classifyResponse(resp), 'malformed');
});

test('非对象响应：安全返回空', () => {
  equal(extractItems(null), []);
  equal(extractItems('oops'), []);
  equal(extractItems([rawItem()]), []);
  equal(classifyResponse(null), 'no_body');
  equal(classifyResponse('oops'), 'malformed');
});

test('normalizeItem：缺字段落空串，不用 undefined 污染', () => {
  const it = normalizeItem({ relItemId: 1 });
  equal(it.title, '');
  equal(it.price, '');
  equal(it.soldCount, '');
  equal(normalizeItem(null), null);
});

test('normalizeItem：正常价缺失时回落到标价', () => {
  const it = normalizeItem({ relItemId: 1, reservePrice: '99' });
  equal(it.price, '99');
});

test('normalizeItem：已加购判定兼容两个字段', () => {
  equal(normalizeItem(rawItem({ isAdd: true })).isAdded, true);
  equal(normalizeItem(rawItem({ shelfItemStatus: 1 })).isAdded, true);
  equal(normalizeItem(rawItem()).isAdded, false);
});

test('normalizeItem：isAdded 防御字符串 "0" / "false" / 空白，不当成已上架', () => {
  equal(normalizeItem(rawItem({ isAdd: '0' })).isAdded, false, '字符串 "0" 必须是假');
  equal(normalizeItem(rawItem({ isAdd: 'false' })).isAdded, false);
  equal(normalizeItem(rawItem({ isAdd: 0 })).isAdded, false);
  equal(normalizeItem(rawItem({ shelfItemStatus: '0' })).isAdded, false, 'shelfItemStatus 字符串 "0" 也必须是假');
  equal(normalizeItem(rawItem({ shelfItemStatus: 'false' })).isAdded, false);
  equal(normalizeItem(rawItem({ isAdd: '1' })).isAdded, true);
  equal(normalizeItem(rawItem({ isAdd: 'true' })).isAdded, true);
  equal(normalizeItem(rawItem({ shelfItemStatus: 1 })).isAdded, true);
  equal(normalizeItem(rawItem({ isAdd: true })).isAdded, true);
  equal(normalizeItem(rawItem({ isAdd: '  0  ' })).isAdded, false);
});

test('classifyResponse：空列表是 empty（真无结果），不是错误', () => {
  equal(classifyResponse({ result: 1, data: { itemList: [] } }), 'empty');
  equal(classifyResponse({ result: { data: { itemList: [] } } }), 'empty');
});

test('classifyResponse：有商品是 items', () => {
  equal(classifyResponse({ result: 1, data: { itemList: [rawItem()] } }), 'items');
});

test('summarizeResponse：限长且带分类', () => {
  const s = summarizeResponse({ result: 109, errorMsg: 'x'.repeat(500) }, 60);
  assert(s.length <= 60, '摘要没限长：' + s.length);
  assert(s.includes('kind=biz_error'), s);
});

test('parseSoldCount：实测五种形态', () => {
  equal(parseSoldCount('1500'), 1500);
  equal(parseSoldCount('0'), 0);
  equal(parseSoldCount('-'), 0);
  equal(parseSoldCount('1,500'), 1500);
  equal(parseSoldCount('7.0'), 7);
});

test('parseSoldCount：脏值收口为 0，万形态按万解析', () => {
  equal(parseSoldCount('1.5万'), 15000);
  equal(parseSoldCount('abc'), 0);
  equal(parseSoldCount(''), 0);
  equal(parseSoldCount(null), 0);
  equal(parseSoldCount(undefined), 0);
  equal(parseSoldCount(Number.POSITIVE_INFINITY), 0);
  equal(parseSoldCount(12), 12);
});

test('soldGate：缺键是数据缺口（放行），不是零销量', () => {
  const r = soldGate({ title: 'x' });
  equal(r.ok, true);
  equal(r.reason, 'missing');
});

test('soldGate：平台占位符 "-" 按 0 处理，门槛 1 时拦下', () => {
  equal(soldGate({ soldCount: '-' }).ok, false);
  equal(soldGate({ soldCount: '0' }).ok, false);
  // T2（方案允许修订）：空串是「缺数据」，不是「销量为 0」——见下方全形态用例。
  equal(soldGate({ soldCount: '' }), { ok: true, reason: 'missing' });
  equal(soldGate({ soldCount: '3' }).ok, true);
});

test('soldGate：缺失/空串/空白/null/undefined 都是数据缺口（放行），显式 0 与 - 仍拦下', () => {
  const missing = { ok: true, reason: 'missing' };
  equal(soldGate({}), missing);
  equal(soldGate({ title: 'x' }), missing);
  equal(soldGate({ soldCount: '' }), missing);
  equal(soldGate({ soldCount: '   ' }), missing);
  equal(soldGate({ soldCount: null }), missing);
  equal(soldGate({ soldCount: undefined }), missing);
  equal(soldGate(normalizeItem({ relItemId: 1 })), missing, 'normalizeItem 把缺字段落成空串，仍须放行');
  equal(soldGate({ soldCount: '-' }).ok, false);
  equal(soldGate({ soldCount: '0' }).ok, false);
  equal(soldGate({ soldCount: 0 }).ok, false);
  equal(soldGate({ soldCount: '3' }).ok, true);
  equal(soldGate({ soldCount: '3' }, 5).ok, false, '门槛可调');
});

test('filterItems：一个条件都没设时不做任何解析（占位符商品保留）', () => {
  const items = [{ price: '19', commissionRate: '', soldCount: '-' }, { price: 'x', soldCount: '2' }];
  equal(filterItems(items, {}).length, 2);
});

test('filterItems：设了上限时，数值未知不按 0 放行', () => {
  const items = [{ soldCount: '9' }, { soldCount: '-' }];
  const out = filterItems(items, { soldMax: 100 });
  equal(out.length, 1);
});

test('filterItems：价格/佣金/销量区间分别生效', () => {
  const items = [{ price: '10', commissionRate: '5', soldCount: '100' }, { price: '100', commissionRate: '30', soldCount: '5' }];
  equal(filterItems(items, { priceMax: 50 }).length, 1);
  equal(filterItems(items, { commissionMin: 10 }).length, 1);
  equal(filterItems(items, { soldMin: 50 }).length, 1);
  equal(filterItems(items, { soldMin: 1 }).length, 2);
});

test('filterItems：非对象元素显式失败，而不是静默丢掉', () => {
  let threw = false;
  try { filterItems([null], { priceMin: 1 }); } catch { threw = true; }
  equal(threw, true);
});

test('sortItems：数值未知排最后，不冒充最高价', () => {
  const items = [{ relItemId: 'a', price: '30' }, { relItemId: 'b', price: '-' }, { relItemId: 'c', price: '10' }];
  equal(sortItems(items, 'price-asc').map((x) => x.relItemId), ['c', 'a', 'b']);
  equal(sortItems(items, 'price-desc').map((x) => x.relItemId), ['a', 'c', 'b']);
});

test('sortItems：platform 档保持原序且不改原数组', () => {
  const items = [{ relItemId: 'a' }, { relItemId: 'b' }];
  const out = sortItems(items, 'platform');
  equal(out.map((x) => x.relItemId), ['a', 'b']);
  assert(out !== items, '应返回新数组');
});

test('sortItems：月销降序', () => {
  const items = [{ relItemId: 'a', soldCount: '5' }, { relItemId: 'b', soldCount: '50' }];
  equal(sortItems(items, 'sold-desc').map((x) => x.relItemId), ['b', 'a']);
});

test('toNumber：千分位可解析，未知不猜 0', () => {
  equal(toNumber('1,500'), 1500);
  equal(toNumber(''), null);
  equal(toNumber('-'), null);
  equal(toNumber(true), null);
  equal(toNumber('0'), 0);
});

test('parseFixedIdText：只收纯数字、去重保序', () => {
  equal(parseFixedIdText('123456，123456 789012;abc 345 ￥199 99999999999'),
    ['123456', '789012', '345', '99999999999']);
});

test('parseFixedIdText：空输入安全', () => {
  equal(parseFixedIdText(''), []);
  equal(parseFixedIdText(null), []);
});

test('parseLinkOrIdText：从链接抽 6 位以上数字，短数字丢弃', () => {
  const text = '见 itemId=12345678901、纯ID 987654321 和 199';
  equal(parseLinkOrIdText(text), ['12345678901', '987654321']);
});

test('parseLinkOrIdText：同一 ID 重复出现只留一次', () => {
  equal(parseLinkOrIdText('1234567 1234567 7654321'), ['1234567', '7654321']);
});

test('类目/属性/排序映射：认不出来回落默认，不改类目', () => {
  equal(channelIdFor('零食饮料'), 3);
  equal(channelIdFor('不存在的类目'), DEFAULT_CHANNEL_ID);
  equal(channelIdFor(9), 9);
  equal(tagCodesFor(['包邮', '不存在']), ['distribute_free_ship']);
  equal(sortSpecFor('销量').orderType, 1);
  equal(sortSpecFor('销量').orderVal, 6);
  equal(sortSpecFor('不存在'), { orderType: 0, orderVal: 0 });
});

test('buildSearchPayload：未设置的区间不写字段（写 0 会变成真实过滤）', () => {
  const payload = buildSearchPayload({ keyword: '杯' });
  equal(payload.keyWord, '杯');
  equal(payload.channelId, DEFAULT_CHANNEL_ID);
  equal(payload.pageSize, PAGE_SIZE);
  equal(payload.requestType, '1_1');
  assert(!('priceStart' in payload), '未设置的价格起点被写出去了');
  assert(!('soldCountStart' in payload), '未设置的销量起点被写出去了');
  assert(!('orderVal' in payload), '综合排序不该带 orderVal');
});

test('buildSearchPayload：区间以字符串下发，排序附带 orderVal', () => {
  const payload = buildSearchPayload({
    keyword: '杯', channelId: 3, orderType: 1, orderVal: 6, tagCodes: ['distribute_free_ship'],
    priceMin: 10, priceMax: 20, commissionMin: 5, soldMin: 1, pcursor: 40,
  });
  equal(payload.priceStart, '10');
  equal(payload.priceEnd, '20');
  equal(payload.rateStart, '5');
  equal(payload.soldCountStart, '1');
  equal(payload.orderVal, 6);
  equal(payload.pcursor, 40);
  equal(payload.itemTagCode, ['distribute_free_ship']);
});

test('buildSearchPayload：非法区间值当作未设置', () => {
  const payload = buildSearchPayload({ keyword: 'x', priceMin: 'abc', priceMax: '' });
  assert(!('priceStart' in payload), 'abc 被当成筛选条件');
  assert(!('priceEnd' in payload), '空串被当成筛选条件');
});

summary();
