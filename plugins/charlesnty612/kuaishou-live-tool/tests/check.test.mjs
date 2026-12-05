// A3 登录态校验：判定口径、超时收口、状态映射。
import {
  judgeLoginState, probeResult, extractNickname, AccountChecker, CHECK_TIMEOUT_MS,
} from '../miniapp/node/lib/check.mjs';
import { ERROR_CODES } from '../miniapp/node/lib/ks-errors.mjs';
import { ok, fail, AppError } from '../miniapp/node/lib/result.mjs';
import { test, testAsync, assert, equal, throws, summary } from './_harness.mjs';

test('判定：pickSuccess 优先（布尔/数字/字符串都吃）', () => {
  equal(judgeLoginState({ pickSuccess: true }), { ok: true, message: '在线' });
  equal(judgeLoginState({ pickSuccess: 1 }), { ok: true, message: '在线' });
  equal(judgeLoginState({ pickSuccess: '1' }), { ok: true, message: '在线' });
  const bad = judgeLoginState({ pickSuccess: false, result: 1 });
  equal(bad.ok, false);
});

test('判定：没有 pickSuccess 时回退 result === 1 / "1"', () => {
  equal(judgeLoginState({ result: 1 }).ok, true);
  equal(judgeLoginState({ result: '1' }).ok, true);
  equal(judgeLoginState({ result: 0 }).ok, false);
  equal(judgeLoginState({ result: '0' }).ok, false);
});

test('判定：data === 1 不能当成在线（恒假分支的坑）', () => {
  equal(judgeLoginState({ result: { data: 1 } }).ok, false);
  equal(judgeLoginState({ data: 1 }).ok, false);
});

test('判定：失败文案取 errorMsg / pickFailMsg，并截断到 80 字', () => {
  const long = 'x'.repeat(200);
  const r = judgeLoginState({ result: 0, errorMsg: long });
  equal(r.message.length, '失效:'.length + 80);
  const r2 = judgeLoginState({ result: 0, pickFailMsg: '推广位无效' });
  assert(r2.message.includes('推广位无效'), r2.message);
});

test('判定：非对象响应按异常处理（不静默判在线）', () => {
  throws(() => judgeLoginState('nope'), '响应不是对象');
  throws(() => judgeLoginState(null), '响应不是对象');
});

test('结果映射：超时与异常的文案前缀不同', () => {
  const timeout = probeResult({ timeoutError: new Error('超过 30 秒未返回') });
  equal(timeout.ok, false);
  assert(timeout.message.startsWith('校验超时: '), timeout.message);
  const err = probeResult({ error: new Error('ECONNRESET') });
  assert(err.message.startsWith('异常:'), err.message);
});

test('默认超时：30 秒（含 connect + read 余量）', () => {
  equal(CHECK_TIMEOUT_MS, 30000);
});

test('昵称提取：只从已知字段取，取不到返回空串', () => {
  equal(extractNickname({ result: 1, data: { sellerName: '小店' } }), '小店');
  equal(extractNickname({ result: 1, data: { nickName: ' 阿金 ' } }), '阿金');
  equal(extractNickname({ result: 1, data: {} }), '');
  equal(extractNickname(null), '');
  equal(extractNickname({ data: { sellerName: 'x'.repeat(80) } }).length, 40);
});

const checkerWith = (sysInfoImpl, timeoutMs = 5000) => new AccountChecker({
  clientFactory: () => ({ sysInfo: sysInfoImpl }),
  timeoutMs,
});

await testAsync('在线：返回 online + 昵称', async () => {
  const c = checkerWith(async () => ok({ result: 1, data: { sellerName: '小店' } }));
  const r = await c.check({ accountId: '账号_10010001', cookies: [{ name: 'userId', value: '1' }] });
  assert(r.ok, JSON.stringify(r));
  equal(r.value.status, 'online');
  equal(r.value.message, '在线');
  equal(r.value.nickname, '小店');
});

await testAsync('失效：401 映射为 expired 并把原因带出来', async () => {
  const c = checkerWith(async () => fail(new AppError(ERROR_CODES.SESSION_INVALID, '登录态已失效，请重新扫码授权')));
  const r = await c.check({ accountId: '账号_10010001', cookies: [{ name: 'userId', value: '1' }] });
  equal(r.value.status, 'expired');
  assert(r.value.message.includes('登录失效'), r.value.message);
});

await testAsync('业务失败：映射为 offline 且保留平台文案', async () => {
  const c = checkerWith(async () => fail(new AppError(ERROR_CODES.PLATFORM_ERROR, '推广位不存在')));
  const r = await c.check({ accountId: '账号_10010001', cookies: [{ name: 'userId', value: '1' }] });
  equal(r.value.status, 'offline');
  assert(r.value.message.startsWith('失效:'), r.value.message);
});

await testAsync('超时：Promise.race 收口，返回"校验超时"而不是一直挂起', async () => {
  let aborted = false;
  const c = checkerWith(({ signal } = {}) => new Promise(() => {
    signal?.addEventListener?.('abort', () => { aborted = true; });
  }), 30);
  const started = Date.now();
  const r = await c.check({ accountId: '账号_10010001', cookies: [{ name: 'userId', value: '1' }] });
  equal(r.value.status, 'offline');
  assert(r.value.message.startsWith('校验超时'), r.value.message);
  assert(Date.now() - started < 3000, '超时收口没有生效');
});

await testAsync('网络异常：映射为 offline + 异常前缀', async () => {
  const c = checkerWith(async () => fail(new AppError(ERROR_CODES.NETWORK_ERROR, 'ECONNRESET')));
  const r = await c.check({ accountId: '账号_10010001', cookies: [{ name: 'userId', value: '1' }] });
  equal(r.value.status, 'offline');
  assert(r.value.message.startsWith('异常:'), r.value.message);
});

await testAsync('限流：单独提示，不判失效', async () => {
  const c = checkerWith(async () => fail(new AppError(ERROR_CODES.RATE_LIMITED, '平台限流（429）')));
  const r = await c.check({ accountId: '账号_10010001', cookies: [{ name: 'userId', value: '1' }] });
  equal(r.value.status, 'offline');
  assert(r.value.message.includes('限流'), r.value.message);
});

await testAsync('本地无登录态：直接拒绝，不发请求', async () => {
  let called = false;
  const c = checkerWith(async () => { called = true; return ok({ result: 1 }); });
  const r = await c.check({ accountId: '账号_10010001', cookies: [] });
  assert(!r.ok, '应失败');
  equal(r.error.code, 'NO_COOKIES');
  equal(called, false);
});

await testAsync('响应不是对象：走异常分支而不是冒充在线', async () => {
  const c = checkerWith(async () => ok('plain text'));
  const r = await c.check({ accountId: '账号_10010001', cookies: [{ name: 'userId', value: '1' }] });
  equal(r.value.status, 'offline');
  assert(r.value.message.startsWith('异常:'), r.value.message);
});

await testAsync('P2-1 HTTP 200 pickSuccess:false + 未登录文案 -> expired（判定失败，非解析异常）', async () => {
  const c = checkerWith(async () => ok({ pickSuccess: false, pickFailMsg: '未登录' }));
  const r = await c.check({ accountId: '账号_10010001', cookies: [{ name: 'userId', value: '1' }] });
  equal(r.value.status, 'expired');
  assert(r.value.message.includes('未登录'), r.value.message);
});

await testAsync('P2-1 PLATFORM_ERROR 文案含登录失效关键词 -> expired；普通业务失败仍 offline', async () => {
  const expired = checkerWith(async () => fail(new AppError(ERROR_CODES.PLATFORM_ERROR, '登录态失效')));
  const r1 = await expired.check({ accountId: '账号_10010001', cookies: [{ name: 'userId', value: '1' }] });
  equal(r1.value.status, 'expired');
  const offline = checkerWith(async () => fail(new AppError(ERROR_CODES.PLATFORM_ERROR, '推广位不存在')));
  const r2 = await offline.check({ accountId: '账号_10010001', cookies: [{ name: 'userId', value: '1' }] });
  equal(r2.value.status, 'offline', 'T4：普通业务失败维持 offline');
});

summary();
