// S2 接口层：rawBody 语义 + 五个新协议方法 + 继续走既有非幂等清单。
//
// 这一层最容易出错的地方：请求层替调用方"判业务成功"。加货架的「需要确认」
// 与讲解的「21 已在讲」都是业务语义，请求层判死会直接把它们变成失败。
import { KsClient } from '../miniapp/node/lib/ks-client.mjs';
import { buildSession } from '../miniapp/node/lib/ks-session.mjs';
import { NON_IDEMPOTENT_WRITE_PATHS, ERROR_CODES } from '../miniapp/node/lib/ks-errors.mjs';
import { SHELF_SAVE_PATH, SHELF_IGNORE_PATH } from '../miniapp/node/lib/shelf.mjs';
import {
  ONSALE_PATH, WAIT_ON_SALE_PATH, CART_MODIFY_PATH, RECORD_START_PATH,
} from '../miniapp/node/lib/cart.mjs';
import { test, testAsync, assert, equal, summary } from './_harness.mjs';

const cookies = [{ name: 'userId', value: '10010001', domain: '.kwaixiaodian.com' }];

const makeFetch = (script = {}, log = []) => async (url, init) => {
  const path = String(url).replace('https://zs.kwaixiaodian.com', '').replace(/\?.*/, '');
  log.push({ path, method: init.method, body: init.body ? JSON.parse(init.body) : null, url: String(url) });
  let res = typeof script === 'function' ? script(path, init) : script[path];
  if (!res) res = { status: 200, body: { result: 1 } };
  if (res instanceof Error) throw res;
  visible = res;
  return {
    status: res.status ?? 200,
    headers: { get: () => null, getSetCookie: () => [] },
    async text() { return JSON.stringify(res.body ?? ''); },
  };
};
let visible = null;

const makeClient = async (script, { log = [], retries = 2 } = {}) => {
  const session = buildSession({ cookies, area: 'zs' });
  const fetchImpl = makeFetch(script, log);
  return new KsClient({ session, fetchImpl, retries, backoffMs: 0, timeoutMs: 2000 });
};

test('非幂等清单仍然只包含三条平台写路径（照搬，不新增也不删）', () => {
  equal(NON_IDEMPOTENT_WRITE_PATHS.size, 3);
  assert(NON_IDEMPOTENT_WRITE_PATHS.has(CART_MODIFY_PATH), '上车/下车必须在清单里');
  assert(NON_IDEMPOTENT_WRITE_PATHS.has(RECORD_START_PATH), '讲解必须在清单里');
  assert(!NON_IDEMPOTENT_WRITE_PATHS.has(SHELF_SAVE_PATH), '加货架是幂等写，不该进清单');
});

test('五个协议方法的路径都能构造出请求地址', () => {
  equal(ONSALE_PATH, '/rest/pc/live/assistant/dynamic/onsale');
  equal(WAIT_ON_SALE_PATH, '/rest/pc/live/assistant/dynamic/waitOnSale');
  equal(CART_MODIFY_PATH, '/rest/pc/live/assistant/shopCar/item/modify');
  equal(RECORD_START_PATH, '/rest/pc/live/assistant/shopCar/record/start');
  equal(SHELF_SAVE_PATH, '/gateway/distribute/match/shelf/item/save');
  equal(SHELF_IGNORE_PATH, '/gateway/distribute/match/shelf/remind/type/ignore');
});

await testAsync('rawBody：pickSuccess=false 不再被请求层判成失败（原样交给调用方）', async () => {
  const log = [];
  const client = await makeClient({
    [SHELF_SAVE_PATH]: { status: 200, body: { pickSuccess: false, errorMsg: 'SUCCESS', data: { remindContent: '新手期支付上限' } } },
  }, { log });
  const r = await client.saveShelfItem({ relItemId: '1', distributeItemId: 'd1' });
  assert(r.ok, '需要确认的响应不能被判成错误');
  equal(r.value.pickSuccess, false);
  equal(r.value.data.remindContent, '新手期支付上限');
});

await testAsync('非 rawBody：同样的 pickSuccess=false 仍按失败返回（不影响既有接口）', async () => {
  const log = [];
  const client = await makeClient({
    '/rest/pc/live/assistant/sys/info': { status: 200, body: { pickSuccess: false, errorMsg: '商品失效' } },
  }, { log });
  const r = await client.sysInfo();
  assert(!r.ok);
  equal(r.error.code, ERROR_CODES.PLATFORM_ERROR);
});

await testAsync('拿不到明确结果时原样返回（不制造失败）', async () => {
  const client = await makeClient({
    [SHELF_SAVE_PATH]: { status: 200, body: { data: {} } },
  });
  const r = await client.saveShelfItem({ relItemId: '1', distributeItemId: 'd1' });
  assert(r.ok);
  equal(r.value.pickSuccess, undefined);
});

await testAsync('saveShelfItem 缺 ID 时不发请求（不拿空串顶替真实条件）', async () => {
  const log = [];
  const client = await makeClient({}, { log });
  const r = await client.saveShelfItem({ relItemId: '1' });
  assert(!r.ok);
  equal(r.error.code, 'BAD_REQUEST');
  equal(log.length, 0, '参数不完整时不应该真的发出去');
});

await testAsync('ignoreShelfRemind 走 GET，有 remindType 才带它', async () => {
  const log = [];
  const client = await makeClient({ [SHELF_IGNORE_PATH]: { status: 200, body: { result: 1 } } }, { log });
  await client.ignoreShelfRemind({ relItemId: '123', remindType: 2 });
  equal(log[0].method, 'GET');
  assert(log[0].url.includes('itemId=123'), log[0].url);
  assert(log[0].url.includes('remindType=2'), log[0].url);
  log.length = 0;
  await client.ignoreShelfRemind({ relItemId: '123' });
  assert(!log[0].url.includes('remindType'), '没有 remindType 时不该带空参数');
});

await testAsync('cartModify：非幂等，5xx 只报一次、不重放', async () => {
  const log = [];
  const client = await makeClient({ [CART_MODIFY_PATH]: { status: 503, body: {} } }, { log });
  const r = await client.cartModify({ liveStreamId: 9001, beforeIds: [], afterIds: [1], opType: 'ADD' });
  assert(!r.ok);
  equal(r.error.code, ERROR_CODES.INDETERMINATE_WRITE);
  equal(log.length, 1, 'cart_modify 被重放了');
  assert(r.error.message.includes('结果未知'), r.error.message);
});

await testAsync('cartModify：请求体就是平台要的四个字段', async () => {
  const log = [];
  const client = await makeClient({ [CART_MODIFY_PATH]: { status: 200, body: { result: 1 } } }, { log });
  await client.cartModify({ liveStreamId: '9001', beforeIds: [1, 2], afterIds: [1, 2, 3], opType: 'ADD' });
  equal(log[0].body.liveStreamId, '9001');
  equal(log[0].body.itemIds, [1, 2]);
  equal(log[0].body.opItemIds, [1, 2, 3]);
  equal(log[0].body.opType, 'ADD');
  equal(Object.keys(log[0].body).sort(), ['itemIds', 'liveStreamId', 'opItemIds', 'opType']);
});

await testAsync('recordStart：非幂等，5xx 不重放；21 原样交回调用方', async () => {
  const log = [];
  const client = await makeClient({ [RECORD_START_PATH]: { status: 503, body: {} } }, { log });
  const r = await client.recordStart({ liveStreamId: 9001, itemId: 55 });
  equal(log.length, 1);
  equal(r.error.code, ERROR_CODES.INDETERMINATE_WRITE);

  const log2 = [];
  const client2 = await makeClient({ [RECORD_START_PATH]: { status: 200, body: { result: 21, error_msg: '当前商品正在讲解中' } } }, { log: log2 });
  const r2 = await client2.recordStart({ liveStreamId: 9001, itemId: 55 });
  assert(r2.ok, '21 是业务语义，请求层不许判成错误');
  equal(r2.value.result, 21);
  equal(log2[0].body.itemId, 55);
  equal(log2[0].body.liveStreamId, '9001');
});

await testAsync('onsale / waitOnSale：读操作可重试，结构异常原样返回', async () => {
  const log = [];
  let n = 0;
  const client = await makeClient(() => {
    n += 1;
    if (n === 1) return { status: 500, body: {} };
    return { status: 200, body: { result: 1, data: { commodityCardList: [] } } };
  }, { log });
  const r = await client.onsale();
  assert(r.ok, '读接口失败后应当重试成功');
  equal(log.length, 2, '读接口应该允许重试');
});

await testAsync('登录态失效在写请求上也会被识别（不是只在读接口）', async () => {
  const log = [];
  const client = await makeClient({
    [CART_MODIFY_PATH]: { status: 200, body: { result: 109, errorMsg: '' } },
  }, { log });
  const r = await client.cartModify({ liveStreamId: 9001, beforeIds: [], afterIds: [1], opType: 'ADD' });
  assert(!r.ok);
  equal(r.error.code, ERROR_CODES.SESSION_INVALID);
});

summary();
