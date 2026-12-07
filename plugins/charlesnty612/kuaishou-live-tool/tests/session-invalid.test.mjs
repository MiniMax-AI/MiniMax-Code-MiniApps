// B7 登录失效判定 + 去重窗口 + 节流时钟。
import {
  isSessionInvalid, hasSessionKeyword, parseRetryAfter, SessionInvalidNotifier, Throttle,
  NON_IDEMPOTENT_WRITE_PATHS, SESSION_INVALID_KEYWORDS, RETRY_AFTER_CAP_S, DEFAULT_NOTIFY_DEDUP_MS,
} from '../miniapp/node/lib/ks-errors.mjs';
import { test, testAsync, assert, equal, fakeClock, summary } from './_harness.mjs';

test('状态码：401 / 403 无条件判失效', () => {
  equal(isSessionInvalid(401, null), true);
  equal(isSessionInvalid(403, null), true);
});

test('状态码：412 单独出现不判失效（平台用它承载业务失败）', () => {
  equal(isSessionInvalid(412, { result: 0, errorMsg: '直播不存在' }), false);
  equal(isSessionInvalid(412, null), false);
});

test('状态码：412 + 登录文案 才判失效', () => {
  equal(isSessionInvalid(412, { errorMsg: '登录已失效，请重新登录' }), true);
});

test('业务码 109 + 空文案：仍判失效（否则静默空转）', () => {
  equal(isSessionInvalid(200, { result: 109, errorMsg: '', pcursor: 0 }), true);
  equal(isSessionInvalid(200, { code: '109' }), true);
  equal(isSessionInvalid(200, { result: 0, errorMsg: '' }), false);
});

test('业务码：布尔 true 不被当成 1', () => {
  equal(isSessionInvalid(200, { result: true }), false);
});

test('文案：中文整词短语命中', () => {
  for (const kw of ['登录失效', '请重新登录', '会话已过期', '未登录']) {
    equal(hasSessionKeyword(kw), true, kw);
  }
});

test('文案：英文大小写与空白不敏感', () => {
  equal(hasSessionKeyword('Login  Required'), true);
  equal(hasSessionKeyword('session   EXPIRED'), true);
});

test('文案：宽泛词不再算失效（避免误停有效账号）', () => {
  for (const text of ['非法请求', '请求频繁，请稍后再试', '风控拦截', 'loginId 校验失败', 'cookie 参数缺失']) {
    equal(hasSessionKeyword(text), false, text);
  }
});

test('文案：嵌套 data.remindContent 也能识别', () => {
  equal(isSessionInvalid(200, { result: 0, data: { remindContent: '登录态失效，请重新扫码' } }), true);
});

test('文案：响应体是字符串时按整串判定', () => {
  equal(isSessionInvalid(200, '请重新登录'), true);
  equal(isSessionInvalid(200, 'ok'), false);
});

test('空/畸形输入不判失效（无法确认时判 False）', () => {
  equal(isSessionInvalid(null, null), false);
  equal(isSessionInvalid(undefined, undefined), false);
  equal(isSessionInvalid(200, []), false);
});

test('Retry-After：秒数解析并按上限封顶', () => {
  equal(parseRetryAfter({ get: () => '3' }), 3);
  equal(parseRetryAfter({ get: () => '9999' }), RETRY_AFTER_CAP_S);
  equal(parseRetryAfter({ get: () => 'Wed, 21 Oct 2026 07:28:00 GMT' }), null);
  equal(parseRetryAfter({ get: () => '-5' }), null);
  equal(parseRetryAfter(null), null);
});

test('非幂等写清单：三个高危写接口都在里面', () => {
  assert(NON_IDEMPOTENT_WRITE_PATHS.has('/rest/pc/live/assistant/shopCar/item/modify'), '缺少上车/下车');
  assert(NON_IDEMPOTENT_WRITE_PATHS.has('/rest/pc/live/assistant/shopCar/record/start'), '缺少开讲');
  assert(NON_IDEMPOTENT_WRITE_PATHS.has('/rest/pc/live/assistant/comment/publish'), '缺少发评论');
});

test('关键词表：不含宽泛词 cookie / login', () => {
  assert(!SESSION_INVALID_KEYWORDS.includes('cookie'), '关键词表不应含宽泛词 cookie');
  assert(!SESSION_INVALID_KEYWORDS.includes('login'), '关键词表不应含宽泛词 login');
});

test('去重窗口：默认 5 分钟，窗口内只触发一次', () => {
  equal(DEFAULT_NOTIFY_DEDUP_MS, 5 * 60 * 1000);
  const clock = fakeClock();
  const n = new SessionInvalidNotifier({ now: clock.now });
  const calls = [];
  n.register((id) => calls.push(id));
  equal(n.notify('账号_11112222'), true);
  equal(n.notify('账号_11112222'), false);
  equal(calls, ['账号_11112222']);
  clock.advance(DEFAULT_NOTIFY_DEDUP_MS + 1);
  equal(n.notify('账号_11112222'), true);
  equal(calls.length, 2);
});

test('去重窗口：不同账号互不影响', () => {
  const n = new SessionInvalidNotifier({ now: fakeClock().now });
  equal(n.notify('账号_11112222'), true);
  equal(n.notify('账号_33334444'), true);
});

test('去重窗口：无账号名不触发（不无差别轰炸）', () => {
  const n = new SessionInvalidNotifier({ now: fakeClock().now });
  const calls = [];
  n.register(() => calls.push(1));
  equal(n.notify(''), false);
  equal(n.notify(null), false);
  equal(calls.length, 0);
});

test('去重窗口：单个回调抛错不影响其它回调', () => {
  const n = new SessionInvalidNotifier({ now: fakeClock().now });
  const calls = [];
  n.register(() => { throw new Error('boom'); });
  n.register((id) => calls.push(id));
  equal(n.notify('账号_55556666'), true);
  equal(calls, ['账号_55556666']);
});

test('去重窗口：reset 后可立即再触发', () => {
  const clock = fakeClock();
  const n = new SessionInvalidNotifier({ now: clock.now });
  n.notify('账号_77778888');
  n.reset('账号_77778888');
  equal(n.notify('账号_77778888'), true);
});

test('去重窗口：窗口为 0 时每次都触发（测试/强制场景）', () => {
  const n = new SessionInvalidNotifier({ dedupWindowMs: 0, now: fakeClock().now });
  equal(n.notify('账号_99990000'), true);
  equal(n.notify('账号_99990000'), true);
});

await testAsync('节流：两次发送的实际间隔不小于设定值', async () => {
  let clock = 1000;
  const slept = [];
  const t = new Throttle({
    minIntervalMs: 3000,
    now: () => clock,
    sleep: async (ms) => { slept.push(ms); clock += ms; },
  });
  await t.waitReady();
  await t.waitReady();
  equal(slept.length, 1);
  assert(slept[0] > 2500 && slept[0] <= 3000, '等待时间不符：' + slept[0]);
});

await testAsync('节流：并发调用被串行化（不会各自算出 0 等待）', async () => {
  let clock = 5000;
  const slept = [];
  const t = new Throttle({
    minIntervalMs: 2000,
    now: () => clock,
    sleep: async (ms) => { await Promise.resolve(); slept.push(ms); clock += ms; },
  });
  await Promise.all([t.waitReady(), t.waitReady(), t.waitReady()]);
  equal(slept.length, 2);
  assert(slept.every((ms) => ms > 1500), '存在未生效的等待：' + JSON.stringify(slept));
});

await testAsync('节流：间隔设置 <=0 时直接放行', async () => {
  const t = new Throttle({ minIntervalMs: 0, now: () => 1, sleep: async () => { throw new Error('不该等待'); } });
  equal(await t.waitReady(), 0);
});

summary();
