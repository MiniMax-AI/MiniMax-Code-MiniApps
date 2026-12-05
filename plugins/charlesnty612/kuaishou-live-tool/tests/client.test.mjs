// 接口层：重试策略、非幂等写保护、错误分类、失效通知、限流。
import { KsClient } from '../miniapp/node/lib/ks-client.mjs';
import { buildSession } from '../miniapp/node/lib/ks-session.mjs';
import { SessionInvalidNotifier, ERROR_CODES } from '../miniapp/node/lib/ks-errors.mjs';
import { testAsync, assert, equal, summary, fakeClock } from './_harness.mjs';

const resp = ({ status = 200, body = {}, headers = {} } = {}) => ({
  status,
  headers: {
    get: (k) => (k.toLowerCase() === 'retry-after' ? headers['retry-after'] ?? null : null),
    getSetCookie: () => headers['set-cookie'] ?? [],
  },
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

const mkClient = (handler, opts = {}) => {
  const calls = [];
  const client = new KsClient({
    session: buildSession({
      cookies: [{ name: 'userId', value: '1001', domain: '.kwaixiaodian.com' }],
      area: 'zs',
    }),
    accountId: opts.accountId ?? '账号_10010001',
    notifier: opts.notifier ?? null,
    fetchImpl: async (url, init) => { calls.push({ url, init }); return handler(url, init, calls.length); },
    sleep: opts.sleep ?? (async () => {}),
    backoffMs: opts.backoffMs ?? 0,
    retries: opts.retries ?? 2,
    timeoutMs: opts.timeoutMs ?? 5000,
  });
  return { client, calls };
};

await testAsync('成功响应：返回解析后的响应体', async () => {
  const { client } = mkClient(() => resp({ body: { result: 1, data: { sellerId: '9' } } }));
  const r = await client.sysInfo();
  assert(r.ok, '应成功：' + JSON.stringify(r));
  equal(r.value.data.sellerId, '9');
});

await testAsync('请求形状：POST + JSON + 登录态 cookie 头', async () => {
  const { client, calls } = mkClient(() => resp({ body: { result: 1 } }));
  await client.sysInfo();
  const c = calls[0];
  equal(c.init.method, 'POST');
  equal(c.init.headers['content-type'], 'application/json; charset=utf-8');
  assert(String(c.init.headers.cookie).includes('userId=1001'), '未带登录态');
  equal(c.url, 'https://zs.kwaixiaodian.com/rest/pc/live/assistant/sys/info');
  equal(c.init.body, '{}');
});

await testAsync('读接口 5xx：按指数退避重试后成功', async () => {
  const { client, calls } = mkClient((url, init, n) => (n < 3 ? resp({ status: 502, body: 'bad gateway' }) : resp({ body: { result: 1 } })));
  const r = await client.sysInfo();
  assert(r.ok, '应重试后成功：' + JSON.stringify(r));
  equal(calls.length, 3);
});

await testAsync('读接口 5xx 连续失败：重试耗尽后报 HTTP_ERROR', async () => {
  const { client, calls } = mkClient(() => resp({ status: 500, body: 'boom' }));
  const r = await client.sysInfo();
  assert(!r.ok, '应失败');
  equal(r.error.code, ERROR_CODES.HTTP_ERROR);
  equal(calls.length, 3);
});

await testAsync('非幂等写：5xx 不重试，报"结果未知"', async () => {
  const { client, calls } = mkClient(() => resp({ status: 500, body: 'boom' }));
  const r = await client.request({ path: '/rest/pc/live/assistant/shopCar/item/modify', body: { x: 1 } });
  assert(!r.ok, '应失败');
  equal(r.error.code, ERROR_CODES.INDETERMINATE_WRITE);
  equal(calls.length, 1, '非幂等写被重放了');
  assert(r.error.message.includes('可能已执行'), r.error.message);
});

await testAsync('非幂等写：网络异常同样只报一次、不重放', async () => {
  let n = 0;
  const { client } = mkClient(() => { n++; throw new Error('ECONNRESET'); });
  const r = await client.request({ path: '/rest/pc/live/assistant/comment/publish', body: {} });
  equal(r.error.code, ERROR_CODES.INDETERMINATE_WRITE);
  equal(n, 1);
});

await testAsync('幂等写（显式声明）：允许重试', async () => {
  const { client, calls } = mkClient((url, init, n) => (n < 2 ? resp({ status: 503, body: '' }) : resp({ body: { result: 1 } })));
  const r = await client.request({ path: '/rest/pc/x', body: {}, idempotent: true });
  assert(r.ok, '应重试成功');
  equal(calls.length, 2);
});

await testAsync('401：判失效、触发通知、返回 SESSION_INVALID', async () => {
  const notifier = new SessionInvalidNotifier({ now: fakeClock().now });
  const hits = [];
  notifier.register((id) => hits.push(id));
  const { client, calls } = mkClient(() => resp({ status: 401, body: { errorMsg: '' } }), { notifier });
  const r = await client.sysInfo();
  assert(!r.ok, '应失败');
  equal(r.error.code, ERROR_CODES.SESSION_INVALID);
  equal(hits, ['账号_10010001']);
  equal(calls.length, 1, '401 不应重试');
});

await testAsync('200 + result 109：仍判失效（空文案形态）', async () => {
  const notifier = new SessionInvalidNotifier({ now: fakeClock().now });
  const hits = [];
  notifier.register((id) => hits.push(id));
  const { client } = mkClient(() => resp({ body: { result: 109, errorMsg: '', data: null } }), { notifier });
  const r = await client.sysInfo();
  equal(r.error.code, ERROR_CODES.SESSION_INVALID);
  equal(hits.length, 1);
});

await testAsync('412 业务失败：不判失效、不停线', async () => {
  const notifier = new SessionInvalidNotifier({ now: fakeClock().now });
  const hits = [];
  notifier.register((id) => hits.push(id));
  const { client } = mkClient(() => resp({ status: 412, body: { result: 0, errorMsg: '直播不存在' } }), { notifier });
  const r = await client.sysInfo();
  equal(r.error.code, ERROR_CODES.HTTP_ERROR);
  equal(hits, [], '业务 412 不该停线');
});

await testAsync('业务失败（200 + result 0）：报 PLATFORM_ERROR 并带平台文案', async () => {
  const { client } = mkClient(() => resp({ body: { result: 0, errorMsg: '参数不合法' } }));
  const r = await client.sysInfo();
  equal(r.error.code, ERROR_CODES.PLATFORM_ERROR);
  assert(r.error.message.includes('参数不合法'), r.error.message);
});

await testAsync('429：按 Retry-After 等待后重试，成功', async () => {
  const slept = [];
  const { client, calls } = mkClient(
    (url, init, n) => (n === 1 ? resp({ status: 429, headers: { 'retry-after': '2' } }) : resp({ body: { result: 1 } })),
    { sleep: async (ms) => { slept.push(ms); } },
  );
  const r = await client.sysInfo();
  assert(r.ok, '应重试成功');
  equal(calls.length, 2);
  equal(slept[0], 2000);
});

await testAsync('429：重试耗尽后报 RATE_LIMITED，并带上平台要求', async () => {
  const { client } = mkClient(() => resp({ status: 429, headers: { 'retry-after': '9' } }));
  const r = await client.sysInfo();
  equal(r.error.code, ERROR_CODES.RATE_LIMITED);
  equal(r.error.extra.retryAfter, 9);
  assert(r.error.message.includes('9 秒'), r.error.message);
});

await testAsync('超时：报 TIMEOUT 并中止底层请求', async () => {
  let sawAbort = false;
  const { client } = mkClient((url, init) => new Promise((_, reject) => {
    init.signal.addEventListener('abort', () => { sawAbort = true; reject(new Error('aborted')); });
  }), { timeoutMs: 1000, retries: 0 });
  // 用极短超时直接验证分类，不依赖真实等待
  client.timeoutMs = 20;
  const r = await client.sysInfo();
  equal(r.error.code, ERROR_CODES.TIMEOUT);
  assert(sawAbort, '超时后没有中止请求');
});

await testAsync('路径必须以 / 开头（防止拼出错误 URL）', async () => {
  const { client } = mkClient(() => resp({ body: { result: 1 } }));
  const r = await client.request({ path: 'rest/x' });
  equal(r.error.code, 'BAD_REQUEST');
});

await testAsync('Cookie 刷新：响应 Set-Cookie 被吸收进会话', async () => {
  const { client } = mkClient(() => resp({ body: { result: 1 }, headers: { 'set-cookie': ['userId=2002; Path=/; Domain=.kwaixiaodian.com'] } }));
  await client.sysInfo();
  assert(client.session.jar.headerFor('https://zs.kwaixiaodian.com/x').includes('userId=2002'), '会话没有更新 cookie');
});

await testAsync('P1-3 入口已取消：非幂等写不发请求、不进退避，返回 ABORTED', async () => {
  const slept = [];
  const { client, calls } = mkClient(() => resp({ body: { result: 1 } }), { sleep: async (ms) => { slept.push(ms); } });
  const ac = new AbortController();
  ac.abort();
  const r = await client.request({ path: '/rest/pc/live/assistant/shopCar/item/modify', body: {}, signal: ac.signal });
  assert(!r.ok, '应失败');
  equal(r.error.code, ERROR_CODES.ABORTED);
  equal(r.error.extra.aborted, true);
  equal(calls.length, 0, '已取消仍发出了请求');
  equal(slept.length, 0, '已取消仍进退避');
});

await testAsync('P1-3 在飞中被取消（非幂等写）：报 ABORTED 而不是「可能已执行」', async () => {
  const slept = [];
  const ac = new AbortController();
  const { client, calls } = mkClient((url, init) => new Promise((_, reject) => {
    init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  }), { sleep: async (ms) => { slept.push(ms); } });
  const p = client.request({ path: '/rest/pc/live/assistant/shopCar/item/modify', body: {}, signal: ac.signal });
  ac.abort();
  const r = await p;
  equal(r.error.code, ERROR_CODES.ABORTED);
  assert(r.error.code !== ERROR_CODES.INDETERMINATE_WRITE, '取消不该报「可能已执行」');
  equal(calls.length, 1, '取消后重发了');
  equal(slept.length, 0, '取消后退避了');
});

await testAsync('P1-3 在飞中被取消（幂等写）：不重试、不进退避', async () => {
  const slept = [];
  const ac = new AbortController();
  const { client, calls } = mkClient((url, init) => new Promise((_, reject) => {
    init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  }), { sleep: async (ms) => { slept.push(ms); }, retries: 3 });
  const p = client.request({ path: '/rest/pc/live/assistant/sys/info', body: {}, idempotent: true, signal: ac.signal });
  ac.abort();
  const r = await p;
  equal(r.error.code, ERROR_CODES.ABORTED);
  equal(calls.length, 1, '幂等写取消后仍重试了');
  equal(slept.length, 0, '幂等写取消后退避了');
});

await testAsync('P1-3 退避等待期间取消（幂等写）：不得声称「没有发送到平台」', async () => {
  const ac = new AbortController();
  const slept = [];
  const { client, calls } = mkClient(() => { throw new Error('ECONNRESET'); }, {
    sleep: async (ms) => { slept.push(ms); ac.abort(); }, retries: 2,
  });
  const r = await client.request({ path: '/rest/pc/live/assistant/sys/info', body: {}, idempotent: true, signal: ac.signal });
  equal(r.error.code, ERROR_CODES.ABORTED);
  equal(calls.length, 1, '取消后不该再发请求');
  equal(slept.length, 1, '应进入过一次退避等待');
  assert(!r.error.message.includes('没有发送到平台'), '第 2 次进入时仍声称「没有发送到平台」：' + r.error.message);
  // 对照：入口取消时一次都没有发出，文案必须与退避期取消不同。
  const ac2 = new AbortController();
  ac2.abort();
  const entry = await client.request({ path: '/rest/pc/live/assistant/sys/info', body: {}, idempotent: true, signal: ac2.signal });
  equal(entry.error.code, ERROR_CODES.ABORTED);
  assert(entry.error.message.includes('没有发送到平台'), entry.error.message);
  assert(r.error.message !== entry.error.message, '退避期取消与入口取消的文案相同：' + r.error.message);
});

await testAsync('P1-3 入口取消与在飞取消的文案必须可区分（一字不差即泄漏语义）', async () => {
  const ac1 = new AbortController();
  ac1.abort();
  const c1 = mkClient(() => resp({ body: { result: 1 } }));
  const entry = await c1.client.request({ path: '/rest/pc/x', body: {}, idempotent: true, signal: ac1.signal });
  const ac2 = new AbortController();
  const c2 = mkClient((url, init) => new Promise((_, reject) => {
    init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  }));
  const p = c2.client.request({ path: '/rest/pc/x', body: {}, idempotent: true, signal: ac2.signal });
  ac2.abort();
  const inflight = await p;
  equal(entry.error.code, ERROR_CODES.ABORTED);
  equal(inflight.error.code, ERROR_CODES.ABORTED);
  assert(entry.error.message !== inflight.error.message, '入口取消与在飞取消的文案一字不差：' + entry.error.message);
  assert(entry.error.message.includes('没有发送到平台'), entry.error.message);
  assert(inflight.error.message.includes('未拿到平台确认'), inflight.error.message);
});

summary();
