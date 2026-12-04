// 发言是非幂等写：任何重试路径都不得重发同一条；结果未知只做只读回查，
// 查不到就标「待人工确认」。这一层把「节流 + 40 字截断 + 配额结算 + 回查」收在
// 一处，自动回复 / 手动 @ 回复 / 场控都走它，不允许各自发明重试。
import { createCommentSender, COMMENT_MAX_LEN } from '../miniapp/node/lib/comment-service.mjs';
import { ok, appError } from '../miniapp/node/lib/result.mjs';
import { ERROR_CODES } from '../miniapp/node/lib/ks-errors.mjs';
import { test, testAsync, assert, equal, fakeClock, summary } from './_harness.mjs';

const mkEnv = (interval = 3000) => {
  const clock = fakeClock();
  const sleepCalls = [];
  const sleep = async (ms) => { sleepCalls.push(ms); clock.advance(ms); };
  return { clock, sleep, sleepCalls, interval };
};

// ---------- 成功路径 ----------
await testAsync('明确成功：只发一次，state=sent，无回查', async () => {
  const env = mkEnv();
  let sends = 0;
  let verifies = 0;
  const sender = createCommentSender({
    send: async () => { sends += 1; return ok({ result: 1 }); },
    verify: async () => { verifies += 1; return false; },
    now: env.clock.now, sleep: env.sleep, minIntervalMs: env.interval,
  });
  const out = await sender.send({ liveId: '9001', content: '欢迎光临' });
  equal(out.state, 'sent');
  equal(sends, 1, '成功只发一次');
  equal(verifies, 0, '明确成功不需要回查');
});

// ---------- 结果未知：只读回查，绝不重发 ----------
await testAsync('结果未知 + 回查查到：state=sent，只发一次，回查一次', async () => {
  const env = mkEnv();
  let sends = 0;
  let verifies = 0;
  const sender = createCommentSender({
    send: async () => { sends += 1; return appError(ERROR_CODES.INDETERMINATE_WRITE, '写请求结果未知'); },
    verify: async () => { verifies += 1; return true; },
    now: env.clock.now, sleep: env.sleep, minIntervalMs: env.interval,
  });
  const out = await sender.send({ liveId: '9001', content: '欢迎光临' });
  equal(out.state, 'sent');
  equal(out.verified, true);
  equal(sends, 1, '结果未知绝不重发');
  equal(verifies, 1, '只读回查恰好一次');
});

await testAsync('结果未知 + 回查查不到：state=needs_confirm（待人工确认），只发一次', async () => {
  const env = mkEnv();
  let sends = 0;
  let verifies = 0;
  const sender = createCommentSender({
    send: async () => { sends += 1; return appError(ERROR_CODES.INDETERMINATE_WRITE, '写请求结果未知'); },
    verify: async () => { verifies += 1; return false; },
    now: env.clock.now, sleep: env.sleep, minIntervalMs: env.interval,
  });
  const out = await sender.send({ liveId: '9001', content: '欢迎光临' });
  equal(out.state, 'needs_confirm');
  assert(/人工/.test(out.message), '文案要说清是待人工确认：' + out.message);
  equal(sends, 1, '查不到也不重发');
  equal(verifies, 1);
});

await testAsync('结果未知 + 无回查能力：保守标 needs_confirm，不重发', async () => {
  const env = mkEnv();
  let sends = 0;
  const sender = createCommentSender({
    send: async () => { sends += 1; return appError(ERROR_CODES.INDETERMINATE_WRITE, '写请求结果未知'); },
    now: env.clock.now, sleep: env.sleep, minIntervalMs: env.interval,
  });
  const out = await sender.send({ liveId: '9001', content: '欢迎光临' });
  equal(out.state, 'needs_confirm');
  equal(sends, 1);
});

await testAsync('回查本身抛错：按查不到处理，绝不重发', async () => {
  const env = mkEnv();
  let sends = 0;
  const sender = createCommentSender({
    send: async () => { sends += 1; return appError(ERROR_CODES.INDETERMINATE_WRITE, '未知'); },
    verify: async () => { throw new Error('回查接口挂了'); },
    now: env.clock.now, sleep: env.sleep, minIntervalMs: env.interval,
  });
  const out = await sender.send({ liveId: '9001', content: '欢迎光临' });
  equal(out.state, 'needs_confirm');
  equal(sends, 1, '回查失败也不重发');
});

// ---------- 明确失败：归还配额 ----------
await testAsync('平台明确拒绝：state=rejected，归还配额（下一次不等待）', async () => {
  const env = mkEnv();
  const sender = createCommentSender({
    send: async () => appError(ERROR_CODES.PLATFORM_ERROR, '内容违规'),
    now: env.clock.now, sleep: env.sleep, minIntervalMs: env.interval,
  });
  const out = await sender.send({ liveId: '9001', content: 'A' });
  equal(out.state, 'rejected');
  equal(out.quotaReturned, true, '明确失败要归还配额');
  const out2 = await sender.send({ liveId: '9001', content: 'B' });
  equal(out2.waitedMs, 0, '归还配额后下一次不必等待');
});

await testAsync('登录态失效：state=rejected，不回查、不重发', async () => {
  const env = mkEnv();
  let verifies = 0;
  const sender = createCommentSender({
    send: async () => appError(ERROR_CODES.SESSION_INVALID, '登录失效'),
    verify: async () => { verifies += 1; return false; },
    now: env.clock.now, sleep: env.sleep, minIntervalMs: env.interval,
  });
  const out = await sender.send({ liveId: '9001', content: 'A' });
  equal(out.state, 'rejected');
  equal(verifies, 0, '登录失效不需要回查');
});

// ---------- 节流 ----------
await testAsync('节流：间隔不足时等待补齐，并把等待写进 waitedMs', async () => {
  const env = mkEnv();
  const sender = createCommentSender({
    send: async () => ok({ result: 1 }),
    now: env.clock.now, sleep: env.sleep, minIntervalMs: env.interval,
  });
  await sender.send({ liveId: '9001', content: 'A' });
  equal(env.sleepCalls.length, 0, '首次发送不等待');
  const out2 = await sender.send({ liveId: '9001', content: 'B' });
  equal(out2.waitedMs, 3000, '第二次要补齐 3 秒');
  assert(env.sleepCalls.some((ms) => ms >= 3000), '真的 sleep 了补齐时长');
});

await testAsync('结果未知消耗配额：下一次发送仍要等完整间隔', async () => {
  const env = mkEnv();
  const sender = createCommentSender({
    send: async () => appError(ERROR_CODES.INDETERMINATE_WRITE, '未知'),
    verify: async () => false,
    now: env.clock.now, sleep: env.sleep, minIntervalMs: env.interval,
  });
  await sender.send({ liveId: '9001', content: 'A' });
  const out2 = await sender.send({ liveId: '9001', content: 'B' });
  equal(out2.waitedMs, 3000, '结果未知按「可能已发出」消耗配额，下一次仍等满间隔');
});

// ---------- 40 字截断 ----------
await testAsync('超长内容截断到 40 字再发，out.truncated=true', async () => {
  const env = mkEnv();
  let sentContent = '';
  const sender = createCommentSender({
    send: async (p) => { sentContent = p.content; return ok({ result: 1 }); },
    now: env.clock.now, sleep: env.sleep, minIntervalMs: env.interval,
  });
  const long = 'x'.repeat(100);
  const out = await sender.send({ liveId: '9001', content: long });
  equal(sentContent.length, COMMENT_MAX_LEN);
  equal(out.truncated, true);
});

test('COMMENT_MAX_LEN 为 40', () => {
  equal(COMMENT_MAX_LEN, 40);
});

// ---------- P1-4：perform 必须在入队后才执行（不是先执行后排队） ----------
await testAsync('并发：A 明确失败回滚后，B 与 C 仍满足最小间隔（不是 2ms 连发）', async () => {
  const env = mkEnv();
  let releaseA;
  const aGate = new Promise((r) => { releaseA = r; });
  const sendAt = [];
  const sender = createCommentSender({
    send: async ({ content }) => {
      sendAt.push({ content, at: env.clock.now() });
      if (content === 'A') {
        await aGate;
        return appError(ERROR_CODES.PLATFORM_ERROR, '内容违规');
      }
      return ok({ result: 1 });
    },
    now: env.clock.now, sleep: env.sleep, minIntervalMs: 3000,
  });
  const pA = sender.send({ liveId: '9001', content: 'A' });
  const pB = sender.send({ liveId: '9001', content: 'B' });
  const pC = sender.send({ liveId: '9001', content: 'C' });
  releaseA();
  const [a, b, c] = await Promise.all([pA, pB, pC]);
  equal(a.state, 'rejected');
  equal(b.state, 'sent');
  equal(c.state, 'sent');
  const bt = sendAt.find((x) => x.content === 'B').at;
  const ct = sendAt.find((x) => x.content === 'C').at;
  assert(ct - bt >= 3000, 'B→C 间隔必须 >= 3000，实际 ' + (ct - bt));
});

await testAsync('等待中的调用可被中止，不把评论通道堵死', async () => {
  const env = mkEnv();
  let releaseA;
  const aGate = new Promise((r) => { releaseA = r; });
  const sender = createCommentSender({
    send: async ({ content }) => { if (content === 'A') await aGate; return ok({ result: 1 }); },
    now: env.clock.now, sleep: env.sleep, minIntervalMs: 3000,
  });
  const pA = sender.send({ liveId: '9001', content: 'A' });
  let fireAbort;
  const signal = { aborted: false, addEventListener: (_n, fn) => { fireAbort = fn; }, removeEventListener: () => {} };
  const pB = sender.send({ liveId: '9001', content: 'B', abortSignal: signal });
  signal.aborted = true;
  if (typeof fireAbort === 'function') fireAbort();
  releaseA();
  await pA.catch(() => {});
  let rejected = false;
  try { await pB; } catch { rejected = true; }
  equal(rejected, true, '等待中的 B 应能被中止');
  const c = await sender.send({ liveId: '9001', content: 'C' });
  equal(c.state, 'sent', '中止不该把通道堵死，后续评论仍能发');
});

// ---------- P0-12：排队/等待期间的中止必须真的拦住这条非幂等写 ----------
await testAsync('P0-12 退避等待中被中止：这条不发，且不吃掉节流窗口', async () => {
  const clock = fakeClock();
  let abortFn = null;
  const sleep = async (ms) => { clock.advance(ms); if (abortFn) { const fn = abortFn; abortFn = null; fn(); } };
  const signal = { aborted: false, addEventListener: (_n, fn) => { abortFn = fn; }, removeEventListener: () => {} };
  const sent = [];
  const sender = createCommentSender({
    send: async ({ content }) => { sent.push(content); return ok({ result: 1 }); },
    now: clock.now, sleep, minIntervalMs: 3000,
  });
  await sender.send({ liveId: '9001', content: 'A' });
  equal(sent, ['A']);
  const aborted = sender.send({ liveId: '9001', content: 'B', abortSignal: signal });
  let rejected = false;
  try { await aborted; } catch { rejected = true; }
  equal(rejected, true, '中止要如实拒绝调用方');
  equal(sent, ['A'], '等待中被中止的这条绝对不能发出去');
  const c = await sender.send({ liveId: '9001', content: 'C' });
  equal(c.waitedMs, 0, '被中止的那条没有消耗节流窗口：下一条不必再等');
  equal(sent, ['A', 'C']);
});

// ---------- P1-24：429 不许归还配额（否则下一条 0ms 连发，连环 429） ----------
await testAsync('P1-24 429 带 retryAfter：不回滚节流时钟，下一条按平台要求顺延冷却', async () => {
  const env = mkEnv();
  const sender = createCommentSender({
    send: async () => appError(ERROR_CODES.RATE_LIMITED, '平台限流（429），请降低频率后再试', { retryAfter: 10 }),
    now: env.clock.now, sleep: env.sleep, minIntervalMs: 3000,
  });
  const out1 = await sender.send({ liveId: '9001', content: 'A' });
  equal(out1.state, 'rejected', '限流仍是明确拒绝，不回查');
  equal(out1.quotaReturned, false, '429 不归还配额');
  const out2 = await sender.send({ liveId: '9001', content: 'B' });
  assert(out2.waitedMs >= 10000, '必须等满平台要求的 10 秒冷却，实际 ' + out2.waitedMs);
});

await testAsync('P1-24 429 冷却窗口是绝对时刻：过了 2 秒再发仍要等满剩余 8 秒', async () => {
  const env = mkEnv();
  const sender = createCommentSender({
    send: async () => appError(ERROR_CODES.RATE_LIMITED, '平台限流（429）', { retryAfter: 10 }),
    now: env.clock.now, sleep: env.sleep, minIntervalMs: 3000,
  });
  await sender.send({ liveId: '9001', content: 'A' });
  env.clock.advance(2000);
  const out2 = await sender.send({ liveId: '9001', content: 'B' });
  assert(out2.waitedMs >= 8000, '剩余冷却必须从 429 那一刻算起（10000-2000），实际 ' + out2.waitedMs);
});

// ---------- P1-25：NO_COOKIES 是发包前的本地拒绝，不清不楚地回查只会误导 ----------
await testAsync('P1-25 无登录态：直接 rejected，不回查、不标待确认', async () => {
  const env = mkEnv();
  let verifies = 0;
  const sender = createCommentSender({
    send: async () => appError(ERROR_CODES.NO_COOKIES, '该账号本机没有登录态，无法发评论'),
    verify: async () => { verifies += 1; return false; },
    now: env.clock.now, sleep: env.sleep, minIntervalMs: 3000,
  });
  const out = await sender.send({ liveId: '9001', content: 'A' });
  equal(out.state, 'rejected', '没有登录态是确定没发出去，不是「结果未知」');
  equal(verifies, 0, '本地就拒绝了，不该白跑一次回查');
  equal(out.quotaReturned, true, '确定没发出去应当归还配额');
});

summary();