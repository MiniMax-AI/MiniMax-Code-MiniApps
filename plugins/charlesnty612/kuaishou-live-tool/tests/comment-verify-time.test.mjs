// 批七：评论回查的时间窗（comment-sender 的 verify 回调）。
//
// 桌面版生产实现读的是 commentTime（毫秒时间戳），MiniApp 之前的取值链
// createTime ?? timestamp ?? time 在真实响应里恒为 undefined ⇒ ms=NaN ⇒ 时间窗
// 被整段跳过，回查退化成「只看作者 + 内容完全相等」，很久前发过的同一句话会被
// 误判成本次已发送。这里锁住四件事：commentTime 毫秒、commentTime 秒、兜底键、
// 时间字段全缺时的保守降级；并顺带守住 P3-5 已验收的四条行为不被改动。
import { commentSenderFor } from '../miniapp/node/lib/shared/comment-sender.mjs';
import { ok, appError } from '../miniapp/node/lib/result.mjs';
import { ERROR_CODES } from '../miniapp/node/lib/ks-errors.mjs';
import { testAsync, equal, fakeClock, summary } from './_harness.mjs';

// perform 内部 registeredAt = now()，所以把「本次发送时刻」钉死在 SENT_AT；
// 回查窗口是 sentAt - 5000，窗口外的判据就是「早于 SENT_AT - 5000」。
const SENT_AT = 1_700_000_000_000;
const OUT_OF_WINDOW = SENT_AT - 600_000;   // 10 分钟前：必须被时间窗挡掉
const IN_WINDOW = SENT_AT - 1_000;         // 1 秒前：必须算命中
const SELF = { userIds: new Set(['u-1']), nicknames: new Set(['主播']) };

// 走完整条链：send 判「结果未知」⇒ 触发 verify ⇒ 读 fetchLatestComments 的返回。
const runVerify = async (comments, { profile = SELF } = {}) => {
  const clock = fakeClock(SENT_AT);
  const client = {
    async commentPublish() { return appError(ERROR_CODES.INDETERMINATE_WRITE, '写请求结果未知'); },
    async fetchLatestComments() { return ok(comments); },
  };
  const sender = commentSenderFor({
    commentSenders: new Map(),
    clientFor: async () => client,
    profileFor: async () => profile,
    now: clock.now,
    sleep: async () => {},
  }, 'acc-1');
  return sender.send({ liveId: '9001', content: '欢迎光临' });
};

const selfComment = (extra) => ({ fromUserId: 'u-1', commentContent: '欢迎光临', ...extra });

// ---------- 1) commentTime 毫秒 ----------
await testAsync('commentTime 毫秒在窗口内：回查确认已发出', async () => {
  const out = await runVerify([selfComment({ commentTime: IN_WINDOW })]);
  equal(out.verified, true, '窗口内的 commentTime(ms) 必须算命中');
  equal(out.state, 'sent');
});

await testAsync('commentTime 毫秒早于窗口：不得判成本次已发送', async () => {
  const out = await runVerify([selfComment({ commentTime: OUT_OF_WINDOW })]);
  equal(out.verified, false, '窗口外的 commentTime(ms) 必须被时间窗挡掉');
  equal(out.state, 'needs_confirm');
});

// ---------- 2) commentTime 秒 ----------
await testAsync('commentTime 秒在窗口内：按 >1e9 分支换算成毫秒后算命中', async () => {
  const out = await runVerify([selfComment({ commentTime: IN_WINDOW / 1000 })]);
  equal(out.verified, true, '秒级 commentTime 应 *1000 后参与比较');
  equal(out.state, 'sent');
});

await testAsync('commentTime 秒早于窗口：换算后仍要被挡掉', async () => {
  const out = await runVerify([selfComment({ commentTime: OUT_OF_WINDOW / 1000 })]);
  equal(out.verified, false, '窗口外的秒级 commentTime 必须被挡掉');
  equal(out.state, 'needs_confirm');
});

// ---------- 3) commentTime 优先级高于兜底键 ----------
await testAsync('commentTime 与 createTime 冲突时以 commentTime 为准', async () => {
  const out = await runVerify([selfComment({ commentTime: OUT_OF_WINDOW, createTime: IN_WINDOW })]);
  equal(out.verified, false, 'commentTime 是平台真实字段，必须优先于 createTime');
  equal(out.state, 'needs_confirm');
});

// ---------- 4) 兜底键仍然生效（对外契约不动） ----------
await testAsync('无 commentTime 时 createTime 兜底：窗口外被挡', async () => {
  const out = await runVerify([selfComment({ createTime: OUT_OF_WINDOW })]);
  equal(out.verified, false);
  equal(out.state, 'needs_confirm');
});

await testAsync('无 commentTime 时 timestamp 兜底：窗口外被挡', async () => {
  const out = await runVerify([selfComment({ timestamp: OUT_OF_WINDOW })]);
  equal(out.verified, false);
  equal(out.state, 'needs_confirm');
});

await testAsync('无 commentTime 时 time 兜底：窗口外被挡', async () => {
  const out = await runVerify([selfComment({ time: OUT_OF_WINDOW })]);
  equal(out.verified, false);
  equal(out.state, 'needs_confirm');
});

await testAsync('createTime 秒级兜底：换算后窗口内算命中', async () => {
  const out = await runVerify([selfComment({ createTime: IN_WINDOW / 1000 })]);
  equal(out.verified, true);
  equal(out.state, 'sent');
});

// ---------- 5) 时间字段全缺：保守降级，不做时间过滤 ----------
await testAsync('时间字段全缺：不做时间过滤（保守降级不误伤）', async () => {
  const out = await runVerify([selfComment({})]);
  equal(out.verified, true, '全缺时间时维持原语义：只看作者与内容');
  equal(out.state, 'sent');
});

// ---------- 6) P3-5 已验收行为：不许被本次修复带跑 ----------
await testAsync('P3-5 内容精确匹配：非 includes，多一个字就不算', async () => {
  const out = await runVerify([{ fromUserId: 'u-1', commentContent: '欢迎光临呀', commentTime: IN_WINDOW }]);
  equal(out.verified, false, '内容匹配必须是精确相等');
  equal(out.state, 'needs_confirm');
});

await testAsync('P3-5 作者判定：别人发的同一句话不算', async () => {
  const out = await runVerify([{ fromUserId: 'u-2', fromUserName: '观众', commentContent: '欢迎光临', commentTime: IN_WINDOW }]);
  equal(out.verified, false, '非本人消息不得被判成已发送');
  equal(out.state, 'needs_confirm');
});

await testAsync('P3-5 @ 前缀：回显带前缀与不带前缀两种形态都认', async () => {
  const bare = await runVerify([{ fromUserId: 'u-1', commentContent: '你好', commentTime: IN_WINDOW }]);
  equal(bare.verified, false, 'want 是「欢迎光临」，内容「你好」不该命中');
  const clock = fakeClock(SENT_AT);
  const mk = (got) => {
    const client = {
      async commentPublish() { return appError(ERROR_CODES.INDETERMINATE_WRITE, '未知'); },
      async fetchLatestComments() { return ok([{ fromUserId: 'u-1', commentContent: got, commentTime: IN_WINDOW }]); },
    };
    return commentSenderFor({
      commentSenders: new Map(),
      clientFor: async () => client,
      profileFor: async () => SELF,
      now: clock.now,
      sleep: async () => {},
    }, 'acc-1').send({ liveId: '9001', content: '@张三 欢迎光临' });
  };
  const withAt = await mk('@张三 欢迎光临');
  equal(withAt.verified, true, '回显自带 @前缀 应命中');
  const withoutAt = await mk('欢迎光临');
  equal(withoutAt.verified, true, '回显不带 @前缀 也应命中');
});

// ---------- P1-31：回显自带别人的 @ 前缀，不能剥掉后当作自己的 ----------
await testAsync('P1-31 别人发的 @李四 欢迎光临 不算命中 @张三 欢迎光临', async () => {
  const clock = fakeClock(SENT_AT);
  const mk = (got) => {
    const client = {
      async commentPublish() { return appError(ERROR_CODES.INDETERMINATE_WRITE, '未知'); },
      async fetchLatestComments() { return ok([{ fromUserId: 'u-1', commentContent: got, commentTime: IN_WINDOW }]); },
    };
    return commentSenderFor({
      commentSenders: new Map(),
      clientFor: async () => client,
      profileFor: async () => SELF,
      now: clock.now,
      sleep: async () => {},
    }, 'acc-1').send({ liveId: '9001', content: '@张三 欢迎光临' });
  };
  const wrong = await mk('@李四 欢迎光临');
  equal(wrong.verified, false, '剥掉 @李四 后同文也不算，必须是原样或完全不带 @');
  equal(wrong.state, 'needs_confirm');
  const right = await mk('@张三 欢迎光临');
  equal(right.verified, true, '原样带自己的 @ 前缀仍要命中');
  const bare = await mk('欢迎光临');
  equal(bare.verified, true, '不带 @ 前缀仍要命中');
});

summary();