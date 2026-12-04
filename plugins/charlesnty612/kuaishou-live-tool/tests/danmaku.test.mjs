// 弹幕监听引擎：增量去重 + 自身消息过滤 + 关键词匹配 + 自动回复 + 失效检测。
// 最关键的一条：自己发的弹幕即使命中关键词，也只显示不回复（防止自循环刷屏）。
import { createDanmakuPoller, DANMAKU_DEFAULTS } from '../miniapp/node/lib/danmaku.mjs';
import { test, testAsync, assert, equal, fakeClock, summary } from './_harness.mjs';

const mk = (opts = {}) => {
  const events = { danmaku: [], autoReply: [], log: [], liveStopped: [], error: [] };
  const replies = [];
  const clock = fakeClock();
  const poller = createDanmakuPoller({
    liveId: '9001', accountId: '账号_1',
    profile: { userIds: new Set(['888']), nicknames: new Set(['主播本人']) },
    emitDanmaku: (c) => events.danmaku.push(c),
    emitAutoReply: (e) => events.autoReply.push(e),
    emitLog: (m) => events.log.push(m),
    emitLiveStopped: (m) => events.liveStopped.push(m),
    emitError: (m) => events.error.push(m),
    sendReply: async (p) => { replies.push(p); return { state: 'sent', message: 'ok' }; },
    now: clock.now,
    ...opts,
  });
  return { poller, events, replies, clock };
};

const KWS = [{ keyword: '优惠券', reply_content: '点小黄车' }];

test('常量：SEEN_MAX=2000 / 失效阈值=5 / 重试=2 / 自身过滤日志窗口=60s', () => {
  equal(DANMAKU_DEFAULTS.seenMax, 2000);
  equal(DANMAKU_DEFAULTS.liveStoppedThreshold, 5);
  equal(DANMAKU_DEFAULTS.retryTimes, 2);
  equal(DANMAKU_DEFAULTS.selfSkipLogWindowMs, 60000);
});

await testAsync('自身弹幕命中关键词：显示、入去重、但不发回复（sendReply 不调用）', async () => {
  const { poller, events, replies } = mk();
  const c = { commentId: 'c1', fromUserId: '888', fromUserName: '主播本人', commentContent: '优惠券' };
  const out = await poller.processComments([c], KWS);
  equal(replies.length, 0, '自己发的不能触发回复');
  equal(events.danmaku.length, 1, '自己的弹幕仍要显示');
  equal(out.newCount, 0, '自己的不算新观众弹幕');
  equal(out.selfSkipped, 1);
  equal(events.autoReply.length, 0);
});

await testAsync('自循环完整链：场控发话 -> 弹幕回流 -> 命中关键词 -> 仍不回复', async () => {
  const { poller, replies } = mk();
  const selfComments = [
    { commentId: 's1', fromUserId: 888, fromUserName: '主播本人', commentContent: '优惠券来了' },
    { commentId: 's2', fromUserId: '888', fromUserName: '主播本人', commentContent: '优惠券' },
  ];
  await poller.processComments(selfComments, KWS);
  equal(replies.length, 0, '整条链都不产生回复');
});

await testAsync('同一 commentId 只处理一次', async () => {
  const { poller, replies, events } = mk();
  const c = { commentId: 'c1', fromUserId: '999', fromUserName: '观众', commentContent: '优惠券' };
  const out1 = await poller.processComments([c], KWS);
  const out2 = await poller.processComments([c], KWS);
  equal(out1.newCount, 1);
  equal(out2.newCount, 0, '重复弹幕不计新');
  equal(replies.length, 1, '只回复一次');
  equal(events.danmaku.length, 1, '只显示一次');
});

await testAsync('seen 超上限按 FIFO 裁旧（用 seenSize 断言）', async () => {
  const { poller } = mk({ seenMax: 5 });
  for (let i = 0; i < 10; i += 1) {
    await poller.processComments([{ commentId: 'c' + i, fromUserId: '999', commentContent: '无关' }], []);
  }
  equal(poller.seenSize, 5, '裁到上限');
});

await testAsync('新观众弹幕命中关键词：调 sendReply，@前缀完整，emit autoReply', async () => {
  const { poller, replies, events } = mk();
  const c = { commentId: 'c1', fromUserId: '999', fromUserName: '张三', commentContent: '有优惠券吗' };
  const out = await poller.processComments([c], KWS);
  equal(out.newCount, 1);
  equal(replies.length, 1);
  equal(replies[0].content, '@张三 点小黄车');
  equal(events.autoReply.length, 1);
  equal(events.autoReply[0].state, 'sent');
});

await testAsync('未命中关键词：只显示不发送', async () => {
  const { poller, replies, events } = mk();
  await poller.processComments([{ commentId: 'c1', fromUserId: '999', fromUserName: 'A', commentContent: '你好' }], KWS);
  equal(replies.length, 0);
  equal(events.danmaku.length, 1);
});

await testAsync('命中但回复为空：不发送', async () => {
  const { poller, replies } = mk();
  await poller.processComments(
    [{ commentId: 'c1', fromUserId: '999', fromUserName: 'A', commentContent: '你好' }],
    [{ keyword: '你好', reply_content: '' }]
  );
  equal(replies.length, 0);
});

await testAsync('发送结果未知（needs_confirm）：autoReply 如实记录，不重发', async () => {
  const { poller, replies, events } = mk({
    sendReply: async (p) => { replies.push(p); return { state: 'needs_confirm', message: '待人工确认' }; },
  });
  await poller.processComments([{ commentId: 'c1', fromUserId: '999', fromUserName: 'A', commentContent: '优惠券' }], KWS);
  equal(replies.length, 1);
  equal(events.autoReply[0].state, 'needs_confirm');
});

await testAsync('连续空列表达到阈值 5：emitLiveStopped 恰好一次', async () => {
  const { poller, events } = mk();
  for (let i = 0; i < 4; i += 1) await poller.processComments([], KWS);
  equal(events.liveStopped.length, 0);
  await poller.processComments([], KWS);
  equal(events.liveStopped.length, 1, '第 5 次判失效');
});

await testAsync('中途有弹幕则重置失效计数', async () => {
  const { poller, events } = mk();
  for (let i = 0; i < 4; i += 1) await poller.processComments([], KWS);
  await poller.processComments([{ commentId: 'x', fromUserId: '999', commentContent: '在' }], []);
  await poller.processComments([], KWS);
  equal(events.liveStopped.length, 0, '计数被重置');
});

await testAsync('自身消息过滤日志 60s 窗口内只留一条（防场控话术刷屏）', async () => {
  const { poller, events, clock } = mk();
  for (let i = 0; i < 5; i += 1) {
    await poller.processComments([{ commentId: 's' + i, fromUserId: '888', fromUserName: '主播本人', commentContent: '优惠券' }], KWS);
  }
  const skipLogs = events.log.filter((m) => /忽略自己账号消息/.test(m));
  equal(skipLogs.length, 1, '窗口内只留一条');
  clock.advance(61000);
  await poller.processComments([{ commentId: 's9', fromUserId: '888', fromUserName: '主播本人', commentContent: '优惠券' }], KWS);
  equal(events.log.filter((m) => /忽略自己账号消息/.test(m)).length, 2, '过窗口后再留一条');
});

await testAsync('P1-5 warmup：首拍非空窗口只记 seen 不回复，次拍新弹幕才回复', async () => {
  const { poller, replies } = mk({ warmup: true });
  const old = { commentId: 'old', fromUserId: '999', fromUserName: 'A', commentContent: '优惠券' };
  const out1 = await poller.processComments([old], KWS);
  equal(out1.newCount, 0, '预热拍不计新增');
  equal(replies.length, 0, '预热拍不回复旧弹幕');
  equal(out1.warmedUp, true, '首个非空窗完成预热');
  equal(out1.seenSize, 1, '旧弹幕写入 seen');
  const fresh = { commentId: 'fresh', fromUserId: '999', fromUserName: 'B', commentContent: '优惠券' };
  const out2 = await poller.processComments([fresh], KWS);
  equal(out2.newCount, 1, '次拍新弹幕计数');
  equal(replies.length, 1, '次拍新弹幕正常回复');
  await poller.processComments([old], KWS);
  equal(replies.length, 1, '预热过的旧弹幕不重复回复');
});

await testAsync('P1-5 warmup：首拍空数组保持预热，首个非空窗才预热完成', async () => {
  const { poller, replies } = mk({ warmup: true });
  const out1 = await poller.processComments([], KWS);
  equal(out1.warmedUp, false, '空数组不算完成预热');
  const c = { commentId: 'x', fromUserId: '999', commentContent: '优惠券' };
  const out2 = await poller.processComments([c], KWS);
  equal(replies.length, 0, '空窗后的首个非空窗仍预热，不回复');
  equal(out2.warmedUp, true);
});

await testAsync('P1-5 initialSeen：初始已处理集合里的 ID 不再处理', async () => {
  const { poller, replies } = mk({ initialSeen: ['old'] });
  const old = { commentId: 'old', fromUserId: '999', commentContent: '优惠券' };
  const fresh = { commentId: 'fresh', fromUserId: '999', commentContent: '优惠券' };
  const out = await poller.processComments([old, fresh], KWS);
  equal(out.newCount, 1, '旧 ID 被跳过，只算新弹幕');
  equal(replies.length, 1, '只回复新弹幕');
});

await testAsync('P1-5 stop→resume：保留 seen 不重复回复', async () => {
  const { poller, replies } = mk();
  const c = { commentId: 'c1', fromUserId: '999', commentContent: '优惠券' };
  await poller.processComments([c], KWS);
  equal(replies.length, 1);
  poller.stop();
  poller.resume();
  await poller.processComments([c], KWS);
  equal(replies.length, 1, 'resume 后同一条不重复回复');
});
summary();
