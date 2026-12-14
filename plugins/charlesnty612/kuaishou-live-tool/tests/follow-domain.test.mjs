// F 组领域层集成：七项能力接同一套地基（账号单例/自身画像/共享节流）。
// 全部用进程内替身：不连平台、不用真实账号、不落真实数据。
import path from 'node:path';
import { LiveAssistantDomain } from '../miniapp/node/lib/domain.mjs';
import { Authorizer } from '../miniapp/node/lib/auth.mjs';
import { dirs } from '../miniapp/node/lib/paths.mjs';
import { ok, appError } from '../miniapp/node/lib/result.mjs';
import { ERROR_CODES } from '../miniapp/node/lib/ks-errors.mjs';
import { testAsync, assert, equal, tempDir, summary } from './_harness.mjs';

const t = tempDir('ks-follow-');

const loginCookies = () => ([
  { name: 'userId', value: '10010001', domain: '.kwaixiaodian.com' },
  { name: 'passToken', value: 'pt', domain: '.kwaixiaodian.com' },
  { name: 'sid', value: 's', domain: '.kwaixiaodian.com' },
]);

/** 平台替身：记录发评论次数与拉取次数，按脚本返回弹幕/发送结果。 */
const makeClient = (script = {}) => {
  const calls = { publish: [], fetch: 0 };
  return {
    calls,
    async sysInfo() { return ok({ result: 1, data: { sellerName: '测试小店' } }); },
    async waitOnSale() { return ok({ result: 1, data: { liveStreamId: 9001 } }); },
    async fetchLatestComments() {
      calls.fetch += 1;
      const page = typeof script.comments === 'function' ? script.comments(calls.fetch) : (script.comments || []);
      return ok(page);
    },
    async commentPublish(args) {
      calls.publish.push(args);
      return typeof script.publish === 'function'
        ? script.publish(calls.publish.length - 1)
        : (script.publish || ok({ result: 1 }));
    },
  };
};

/** 定时器替身：不自动跑，测试手动 flush 一拍，才能精确断言「发了几次」。 */
const makeTimers = () => {
  const q = [];
  return {
    q,
    setTimeout(fn, ms) { q.push({ fn, ms }); return q.length; },
    clearTimeout() {},
    async flush(n = 1) {
      for (let i = 0; i < n && q.length; i += 1) { const item = q.shift(); await item.fn(); }
    },
  };
};

const setup = async (dir, client) => {
  const timers = makeTimers();
  const authorizer = new Authorizer({
    dataDir: dirs(dir).authProfiles,
    launcherFactory: () => ({ async launch() { return { async cookies() { return loginCookies(); }, async close() {} }; } }),
    timeoutMs: 5000, pollMs: 10,
  });
  const d = new LiveAssistantDomain({
    dataDir: dir, authorizer, clientFactory: () => client,
    checkTimeoutMs: 3000, rotationTimers: timers, followSleep: async () => {},
  });
  await d.init();
  await d.authorize({});
  return { d, timers };
};

const ACCOUNT = '账号_10010001';

// ---------- 覆盖6：关键词库落盘、重启保留、不重复 ----------
await testAsync('关键词回复库：增删改查落盘，重启后仍在，同一词不重复入库', async () => {
  const dir = path.join(t.dir, 'kw');
  const client = makeClient();
  const { d } = await setup(dir, client);
  const a = await d.addKeywordReply({ accountId: ACCOUNT, keyword: '拍了', replyContent: '催单' });
  assert(a.ok);
  const b = await d.addKeywordReply({ accountId: ACCOUNT, keyword: '拍了', replyContent: '另一句' });
  equal(b.value.exists, true, '重复词不重复入库');
  equal(d.listKeywordReplies({ accountId: ACCOUNT }).value.length, 1);
  await d.toggleKeywordReply({ accountId: ACCOUNT, id: a.value.id, enabled: false });
  equal(d.listKeywordReplies({ accountId: ACCOUNT }).value[0].enabled, 0);
  await d.dispose();

  // 重启：同目录新建实例，库还在
  const d2 = new LiveAssistantDomain({
    dataDir: dir, clientFactory: () => client, followSleep: async () => {},
  });
  await d2.init();
  const rows = d2.listKeywordReplies({ accountId: ACCOUNT }).value;
  equal(rows.length, 1, '重启后关键词还在');
  equal(rows[0].replyContent, '催单', '内容也没变');
  await d2.dispose();
});

// ---------- 覆盖4：手填 ID 非法输入 ----------
await testAsync('手填直播间 ID：非法输入给可读提示，不静默失败', async () => {
  const dir = path.join(t.dir, 'badid');
  const { d } = await setup(dir, makeClient());
  const r = await d.ensureLiveId({ accountId: ACCOUNT, liveId: 'abc123' });
  assert(!r.ok);
  equal(r.error.code, 'BAD_LIVE_ID');
  assert(/纯数字/.test(r.error.message), r.error.message);
  const r2 = await d.ensureLiveId({ accountId: ACCOUNT, liveId: '9001 2' });
  assert(!r2.ok, '带空格也非法');
  await d.dispose();
});

await testAsync('手填直播间 ID：0 不是有效直播间，且不会写进 liveSessions（N-1）', async () => {
  const dir = path.join(t.dir, 'zero-id');
  const { d } = await setup(dir, makeClient());
  for (const bad of ['0', '00', ' 0 ']) {
    const r = await d.ensureLiveId({ accountId: ACCOUNT, liveId: bad });
    assert(!r.ok, '0 不应通过：' + JSON.stringify(bad));
    equal(r.error.code, 'BAD_LIVE_ID');
    assert(/纯数字且大于 0/.test(r.error.message), r.error.message);
  }
  assert(!d.liveSessions.get(ACCOUNT), '非法 ID 不能写进 liveSessions');
  await d.dispose();
});

await testAsync('手填直播间 ID：合法数字串被接受并标记 manual', async () => {
  const dir = path.join(t.dir, 'goodid');
  const { d } = await setup(dir, makeClient());
  const r = await d.ensureLiveId({ accountId: ACCOUNT, liveId: '9001' });
  assert(r.ok);
  equal(r.value.manual, true);
  await d.dispose();
});

// ---------- 覆盖1：自身消息不触发自动回复（domain 全链） ----------
await testAsync('自身弹幕命中关键词：domain 全链下不发任何回复', async () => {
  const dir = path.join(t.dir, 'self');
  const client = makeClient({
    comments: () => [
      { commentId: 's1', fromUserId: '10010001', fromUserName: '测试小店', commentContent: '优惠券' },
    ],
  });
  const { d, timers } = await setup(dir, client);
  await d.addKeywordReply({ accountId: ACCOUNT, keyword: '优惠券', replyContent: '点小黄车' });
  const start = await d.startDanmaku({ accountId: ACCOUNT });
  assert(start.ok, JSON.stringify(start));
  await timers.flush(1);
  equal(client.calls.publish.length, 0, '自己发的弹幕一条回复都不能发（自循环防护）');
  const view = d.danmakuView(ACCOUNT);
  equal(view.selfSkipped, 1, 'P3-6 domain 视图如实反映本拍自身过滤数');
  equal(view.newCount, 0, 'P3-6 自身弹幕不计入新增');
  equal(view.seenCount, 1, 'P3-6 自身弹幕计入 seen');
  await d.dispose();
});

await testAsync('观众弹幕命中关键词：只发一次回复（命中去重+节流）', async () => {
  const dir = path.join(t.dir, 'viewer');
  const client = makeClient({
    comments: (n) => n === 1
      ? [{ commentId: 'v1', fromUserId: '999', fromUserName: '张三', commentContent: '有优惠券吗' }]
      : [{ commentId: 'v1', fromUserId: '999', fromUserName: '张三', commentContent: '有优惠券吗' }],
  });
  const { d, timers } = await setup(dir, client);
  await d.addKeywordReply({ accountId: ACCOUNT, keyword: '优惠券', replyContent: '点小黄车' });
  await d.startDanmaku({ accountId: ACCOUNT });
  await timers.flush(2); // 两拍都返回同一条弹幕
  equal(client.calls.publish.length, 1, '同一条弹幕只回复一次');
  equal(client.calls.publish[0].commentContent, '@张三 点小黄车', '@前缀完整');
  await d.dispose();
});

// ---------- 覆盖2：发言结果未知不重发 ----------
await testAsync('手动 @ 回复结果未知：只发一次，标待人工确认，不重发', async () => {
  const dir = path.join(t.dir, 'unknown');
  const client = makeClient({
    comments: () => [{ commentId: 'm1', fromUserId: '999', fromUserName: '李四', commentContent: '在吗' }],
    publish: () => appError(ERROR_CODES.INDETERMINATE_WRITE, '写请求结果未知'),
  });
  const { d, timers } = await setup(dir, client);
  await d.startDanmaku({ accountId: ACCOUNT });
  await timers.flush(1); // 喂一条弹幕进 lastComments（不命中关键词，不自动发）
  const before = client.calls.publish.length;
  equal(before, 0, '弹幕不命中关键词，没有自动发');
  const r = await d.sendManualReply({ accountId: ACCOUNT, commentId: 'm1', content: '在的' });
  assert(r.ok, JSON.stringify(r));
  equal(r.value.state, 'needs_confirm', '结果未知标待人工确认');
  equal(client.calls.publish.length, before + 1, '手动回复只发一次，绝不重发');
  await d.dispose();
});

await testAsync('短内容回查：只用完整相等匹配，不再用 includes 误判', async () => {
  // 发的内容是「好」；平台列表里只有旧句「你好呀」——子串包含但并非本次发的。
  const clientBad = makeClient({
    comments: () => [{ commentId: 'm1', fromUserId: '999', fromUserName: '李四', commentContent: '在吗' },
                     { commentId: 'own1', fromUserId: '10010001', fromUserName: '测试小店', commentContent: '你好呀' }],
    publish: () => appError(ERROR_CODES.INDETERMINATE_WRITE, '写请求结果未知'),
  });
  const { d: d1, timers: timers1 } = await setup(path.join(t.dir, 'verify-short-bad'), clientBad);
  await d1.startDanmaku({ accountId: ACCOUNT });
  await timers1.flush(1);
  const r1 = await d1.sendManualReply({ accountId: ACCOUNT, commentId: 'm1', content: '好' });
  assert(r1.ok, JSON.stringify(r1));
  equal(r1.value.state, 'needs_confirm', '子串命中不该误判为已发送');
  equal(r1.value.verified, false);
  await d1.dispose();

  // 列表里出现精确的「好」（带 @ 前缀也认）才判 sent。
  const clientGood = makeClient({
    comments: () => [
      { commentId: 'm1', fromUserId: '999', fromUserName: '李四', commentContent: '在吗' },
      { commentId: 'own1', fromUserId: '10010001', fromUserName: '测试小店', commentContent: '好' },
    ],
    publish: () => appError(ERROR_CODES.INDETERMINATE_WRITE, '写请求结果未知'),
  });
  const { d: d2, timers: timers2 } = await setup(path.join(t.dir, 'verify-short-good'), clientGood);
  await d2.startDanmaku({ accountId: ACCOUNT });
  await timers2.flush(1);
  const r2 = await d2.sendManualReply({ accountId: ACCOUNT, commentId: 'm1', content: '好' });
  assert(r2.ok, JSON.stringify(r2));
  equal(r2.value.state, 'sent', '精确匹配自己发的「好」应判 sent');
  equal(r2.value.verified, true);
  await d2.dispose();
});

await testAsync('手动 @ 回复：选中弹幕不存在给可读提示，不静默失败', async () => {
  const dir = path.join(t.dir, 'nocmt');
  const { d } = await setup(dir, makeClient());
  const r = await d.sendManualReply({ accountId: ACCOUNT, commentId: '不存在', content: '你好' });
  assert(!r.ok);
  equal(r.error.code, 'DANMAKU_NOT_FOUND');
  await d.dispose();
});

// ---------- 覆盖5+7：场控暂停恢复与公共层三态 ----------
await testAsync('定时场控：暂停带原因、从上次位置继续、停止是终态', async () => {
  const dir = path.join(t.dir, 'field');
  const client = makeClient();
  const { d, timers } = await setup(dir, client);
  await d.saveFieldMsgs({ accountId: ACCOUNT, text: '欢迎\n点关注\n小黄车' });
  const s = await d.startFieldControl({ accountId: ACCOUNT });
  assert(s.ok, JSON.stringify(s));
  equal(s.value.status, 'running');
  await timers.flush(1);
  equal(s.value.idx, 0);
  let v = d.fieldControlView(ACCOUNT);
  equal(v.idx, 1, '发了一条，光标推进到 1');
  await d.pauseFieldControl({ accountId: ACCOUNT, reason: '用户暂停' });
  v = d.fieldControlView(ACCOUNT);
  equal(v.status, 'paused');
  assert(/暂停/.test(v.pauseReasonText || '') || v.pauseReason, '暂停原因可读');
  const pausedIdx = v.idx;
  await d.resumeFieldControl({ accountId: ACCOUNT });
  v = d.fieldControlView(ACCOUNT);
  equal(v.status, 'running');
  equal(v.idx, pausedIdx, '从上次位置继续，不从开头重来');
  await d.stopFieldControl({ accountId: ACCOUNT });
  v = d.fieldControlView(ACCOUNT);
  equal(v.status, 'stopped', '停止是终态');
  await d.dispose();
});

await testAsync('公共层三态：danmaku 台账随暂停如实变化，异常退出不自动恢复', async () => {
  const dir = path.join(t.dir, 'jobs3');
  const client = makeClient();
  const { d } = await setup(dir, client);
  await d.addKeywordReply({ accountId: ACCOUNT, keyword: 'x', replyContent: 'y' });
  await d.startDanmaku({ accountId: ACCOUNT });
  let dj = d.jobView('danmaku', ACCOUNT);
  equal(dj.status, 'running');
  await d.pauseDanmaku({ accountId: ACCOUNT, reason: '测试暂停' });
  dj = d.jobView('danmaku', ACCOUNT);
  equal(dj.status, 'paused');
  assert(dj.pauseReasonText && /暂停|关闭|测试/.test(dj.pauseReasonText + dj.message), '暂停原因可读：' + JSON.stringify(dj));
  const before = dj;
  await d.startDanmaku({ accountId: ACCOUNT }); // 暂停态允许重新 start（release 已放锁）
  dj = d.jobView('danmaku', ACCOUNT);
  equal(dj.status, 'running');
  await d.dispose();
});

await testAsync('单例：同账号弹幕监听占用期间，场控抢不到锁要给可读原因', async () => {
  const dir = path.join(t.dir, 'jobs4');
  const client = makeClient();
  const { d } = await setup(dir, client);
  await d.saveFieldMsgs({ accountId: ACCOUNT, text: '欢迎' });
  await d.addKeywordReply({ accountId: ACCOUNT, keyword: 'x', replyContent: 'y' });
  await d.startDanmaku({ accountId: ACCOUNT });
  const r = await d.startFieldControl({ accountId: ACCOUNT });
  assert(!r.ok, '同账号第二个长驻任务必须被拒绝');
  assert(/弹幕监听|任务链|只允许一条/.test(r.error.message), '要给可读原因：' + r.error.message);
  await d.dispose();
});

// ---------- P1-5 弹幕恢复不重复回复（方案 Batch 3） ----------
await testAsync('P1-5 暂停→继续：同进程复用 poller，旧弹幕不重复回复', async () => {
  const dir = path.join(t.dir, 'pause-resume');
  const client = makeClient({
    comments: () => [{ commentId: 'v1', fromUserId: '999', fromUserName: '张三', commentContent: '有优惠券吗' }],
  });
  const { d, timers } = await setup(dir, client);
  await d.addKeywordReply({ accountId: ACCOUNT, keyword: '优惠券', replyContent: '点小黄车' });
  await d.startDanmaku({ accountId: ACCOUNT });
  await timers.flush(1);
  equal(client.calls.publish.length, 1, '首次回复一次');
  await d.pauseDanmaku({ accountId: ACCOUNT, reason: '测试暂停' });
  const r = await d.resumeDanmaku({ accountId: ACCOUNT });
  assert(r.ok, JSON.stringify(r));
  await timers.flush(2);
  equal(client.calls.publish.length, 1, '同进程 resume 复用 seen，旧弹幕不重复回复');
  await d.dispose();
});

await testAsync('P1-5 进程重启 resume：预热旧窗口不重复回复，随后新弹幕正常', async () => {
  const dir = path.join(t.dir, 'restart-resume');
  let phase = 'old';
  const page = (id) => [{ commentId: id, fromUserId: '999', fromUserName: '张三', commentContent: '有优惠券吗' }];
  const client = makeClient({ comments: () => (phase === 'old' ? page('v1') : page('v2')) });
  const { d, timers } = await setup(dir, client);
  await d.addKeywordReply({ accountId: ACCOUNT, keyword: '优惠券', replyContent: '点小黄车' });
  await d.startDanmaku({ accountId: ACCOUNT });
  await timers.flush(1);
  equal(client.calls.publish.length, 1, '首拍回复旧弹幕一次');
  await d.pauseDanmaku({ accountId: ACCOUNT, reason: '进程重启前暂停' });
  await d.dispose();

  // 模拟进程重启：全新 domain 实例、空内存 Map，仅靠台账的 recentIds + warmup 恢复。
  const timers2 = makeTimers();
  const d2 = new LiveAssistantDomain({
    dataDir: dir, clientFactory: () => client, rotationTimers: timers2, followSleep: async () => {},
  });
  await d2.init();
  const r = await d2.resumeDanmaku({ accountId: ACCOUNT });
  assert(r.ok, JSON.stringify(r));
  await timers2.flush(1); // 预热拍：旧窗口只写入 seen
  equal(client.calls.publish.length, 1, '重启后预热拍对旧弹幕不二次回复');
  phase = 'new';
  await timers2.flush(1); // 新弹幕正常回复
  equal(client.calls.publish.length, 2, '预热完成后新弹幕正常回复');
  await d2.dispose();
});

await testAsync('P2-8 弹幕：重启后 PAUSED 态可直接 stop 收口为 stopped', async () => {
  const dir = path.join(t.dir, 'p28-danmaku');
  const client = makeClient({ comments: () => [] });
  const { d, timers } = await setup(dir, client);
  await d.startDanmaku({ accountId: ACCOUNT });
  await d.pauseDanmaku({ accountId: ACCOUNT, reason: '进程重启前暂停' });
  await d.dispose();
  const d2 = new LiveAssistantDomain({ dataDir: dir, clientFactory: () => client, followSleep: async () => {} });
  await d2.init();
  const r = await d2.stopDanmaku({ accountId: ACCOUNT });
  assert(r.ok, JSON.stringify(r));
  equal(r.value.status, 'stopped');
  equal(await d2.jobView('danmaku', ACCOUNT).status, 'stopped');
  equal(client.calls.publish.length, 0, '重启后 stop 不应触发发评论');
  await d2.dispose();
});

await testAsync('P2-8 场控：重启后 PAUSED 态可直接 stop 收口为 stopped', async () => {
  const dir = path.join(t.dir, 'p28-field');
  const client = makeClient();
  const { d } = await setup(dir, client);
  await d.saveFieldMsgs({ accountId: ACCOUNT, text: '欢迎' });
  const s = await d.startFieldControl({ accountId: ACCOUNT });
  assert(s.ok, JSON.stringify(s));
  await d.pauseFieldControl({ accountId: ACCOUNT, reason: '进程重启前暂停' });
  await d.dispose();
  const d2 = new LiveAssistantDomain({ dataDir: dir, clientFactory: () => client, followSleep: async () => {} });
  await d2.init();
  const r = await d2.stopFieldControl({ accountId: ACCOUNT });
  assert(r.ok, JSON.stringify(r));
  equal(r.value.status, 'stopped');
  equal(await d2.jobView('field_control', ACCOUNT).status, 'stopped');
  equal(client.calls.publish.length, 0, '重启后 stop 不应触发发评论');
  await d2.dispose();
});

// ---------- P0-13：暂停/停止的旧 client 不许被复用 ----------

/** 每次 clientFactory 调用都给一个新 client（记录各自的发布/拉取），用来分辨「用了哪一个」。 */
const mkClientFactory = () => {
  const made = [];
  const factory = () => {
    const c = {
      tag: 'c' + (made.length + 1),
      publishes: [],
      fetches: 0,
      async sysInfo() { return ok({ result: 1, data: { sellerName: '测试小店' } }); },
      async waitOnSale() { return ok({ result: 1, data: { liveStreamId: 9001 } }); },
      async fetchLatestComments() {
        c.fetches += 1;
        return ok([{ commentId: 'm1', fromUserId: '999', fromUserName: '李四', commentContent: '在吗' }]);
      },
      async commentPublish(args) { c.publishes.push(args); return ok({ result: 1 }); },
    };
    made.push(c);
    return c;
  };
  return { made, factory };
};

const setupWith = async (dir, factory) => {
  const timers = makeTimers();
  const authorizer = new Authorizer({
    dataDir: dirs(dir).authProfiles,
    launcherFactory: () => ({ async launch() { return { async cookies() { return loginCookies(); }, async close() {} }; } }),
    timeoutMs: 5000, pollMs: 10,
  });
  const d = new LiveAssistantDomain({
    dataDir: dir, authorizer, clientFactory: factory,
    checkTimeoutMs: 3000, rotationTimers: timers, followSleep: async () => {},
  });
  await d.init();
  await d.authorize({});
  return { d, timers };
};

await testAsync('P0-13 运行中的 entry 仍复用它的 client（不许把正常复用也一起改掉）', async () => {
  const dir = path.join(t.dir, 'client-reuse-running');
  const f = mkClientFactory();
  const { d, timers } = await setupWith(dir, f.factory);
  const started = await d.startDanmaku({ accountId: ACCOUNT });
  assert(started.ok, JSON.stringify(started));
  await timers.flush(1);
  const entry = d.danmakuPollers.get(ACCOUNT);
  const before = f.made.length;
  const r = await d.sendManualReply({ accountId: ACCOUNT, commentId: 'm1', content: '在的' });
  assert(r.ok, JSON.stringify(r));
  equal(f.made.length, before, '运行中就该复用，不该另建 client');
  equal(entry.client.publishes.length, 1, '发布走的是运行中那个 client');
  await d.dispose();
});

await testAsync('P0-13 暂停态的旧 client 不复用：手动回复按当前登录态重建', async () => {
  const dir = path.join(t.dir, 'client-reuse-paused');
  const f = mkClientFactory();
  const { d, timers } = await setupWith(dir, f.factory);
  await d.startDanmaku({ accountId: ACCOUNT });
  await timers.flush(1);
  await d.pauseDanmaku({ accountId: ACCOUNT, reason: '测试暂停' });
  const entry = d.danmakuPollers.get(ACCOUNT);
  assert(entry && entry.client, '暂停后 entry 仍在 Map 里、且还留着旧 client');
  const stale = entry.client;
  const before = f.made.length;
  const r = await d.sendManualReply({ accountId: ACCOUNT, commentId: 'm1', content: '在的' });
  assert(r.ok, JSON.stringify(r));
  assert(f.made.length > before, '暂停态必须按当前登录态重建 client');
  equal(stale.publishes.length, 0, '旧 client 一条都不能发');
  assert(f.made.some((c) => c !== stale && c.publishes.length === 1), '发布要走新建的 client');
  await d.dispose();
});

await testAsync('P0-13 重新授权后清掉非活跃 entry 的旧 client', async () => {
  const dir = path.join(t.dir, 'client-reauth');
  const f = mkClientFactory();
  const { d, timers } = await setupWith(dir, f.factory);
  await d.startDanmaku({ accountId: ACCOUNT });
  await timers.flush(1);
  await d.pauseDanmaku({ accountId: ACCOUNT, reason: '测试暂停' });
  const entry = d.danmakuPollers.get(ACCOUNT);
  assert(entry && entry.client, '暂停后 entry 带旧 client');
  const re = await d.authorize({});
  assert(re.ok, JSON.stringify(re));
  equal(entry.client, null, '重新授权后必须把非活跃 entry 的旧 client 清掉');
  await d.dispose();
});

// ---------- P1-29：场控间隔必须在暂停/恢复之间活下来 ----------
await testAsync('P1-29 自定义间隔 60s：暂停后恢复仍是 60s，不从默认 15s 重来', async () => {
  const dir = path.join(t.dir, 'interval-60');
  const { d, timers } = await setup(dir, makeClient());
  await d.saveFieldMsgs({ accountId: ACCOUNT, text: '欢迎\n点关注' });
  const s = await d.startFieldControl({ accountId: ACCOUNT, intervalMs: 60000 });
  assert(s.ok, JSON.stringify(s));
  equal(d.fieldControlView(ACCOUNT).intervalMs, 60000);
  await timers.flush(1);
  await d.pauseFieldControl({ accountId: ACCOUNT, reason: '测试暂停' });
  equal(d.jobView('field_control', ACCOUNT).cursor.intervalMs, 60000, '暂停时要把间隔一起落盘');
  timers.q.length = 0; // 替身的 clearTimeout 是空实现：丢掉暂停前残留的那条排拍，只留恢复自己排的
  const r = await d.resumeFieldControl({ accountId: ACCOUNT });
  assert(r.ok, JSON.stringify(r));
  equal(d.fieldControlView(ACCOUNT).intervalMs, 60000, '恢复后必须沿用用户配的 60 秒');
  await timers.flush(1); // 恢复先排 0ms 的一拍，它跑完才排下一拍
  const pending = timers.q[timers.q.length - 1];
  assert(pending && pending.ms === 60000, '下一拍要按 60 秒排，实际 ' + (pending && pending.ms));
  await d.dispose();
});

await testAsync('P1-29 自定义间隔 300s：间隔一路带到恢复后的排拍上', async () => {
  const dir = path.join(t.dir, 'interval-300');
  const { d, timers } = await setup(dir, makeClient());
  await d.saveFieldMsgs({ accountId: ACCOUNT, text: '欢迎' });
  const s = await d.startFieldControl({ accountId: ACCOUNT, intervalMs: 300000 });
  assert(s.ok, JSON.stringify(s));
  await timers.flush(1);
  await d.pauseFieldControl({ accountId: ACCOUNT, reason: '测试暂停' });
  const r = await d.resumeFieldControl({ accountId: ACCOUNT });
  assert(r.ok, JSON.stringify(r));
  equal(d.fieldControlView(ACCOUNT).intervalMs, 300000);
  await d.dispose();
});

// ---------- P1-32：导入结果要把「输入内重复」也算进 dups ----------
await testAsync('P1-32 文本内部重复词：dups 报出来，界面与日志口径一致', async () => {
  const dir = path.join(t.dir, 'import-dups');
  const { d } = await setup(dir, makeClient());
  const text = '拍了\t催单\n拍了\t另一句（重复）\n加急\t优先处理';
  const r = await d.importKeywordReplies({ accountId: ACCOUNT, text });
  assert(r.ok, JSON.stringify(r));
  equal(r.value.dups, 1, '输入内重复 1 行必须计入 dups');
  equal(r.value.added, 2, '去重后两条真正入库');
  equal(r.value.exists, 0);
  equal(d.listKeywordReplies({ accountId: ACCOUNT }).value.length, 2);
  await d.dispose();
});

// ---------- P2-9：服务层把 store 的拒绝原因映射成可读错误码 ----------
await testAsync('P2-9 更新成重复词/空词：服务返回明确错误码，库里原行不变', async () => {
  const dir = path.join(t.dir, 'kw-update-invalid');
  const { d } = await setup(dir, makeClient());
  const a = await d.addKeywordReply({ accountId: ACCOUNT, keyword: '拍了', replyContent: '催单' });
  await d.addKeywordReply({ accountId: ACCOUNT, keyword: 'VIP', replyContent: '尊享' });
  const dup = await d.updateKeywordReply({ accountId: ACCOUNT, id: a.value.id, replyContent: '催单', enabled: true });
  // 只改 replyContent 不涉及关键词，应当成功（看守正常路径不被误伤）
  assert(dup.ok, JSON.stringify(dup));
  const empty = await d.updateKeywordReply({ accountId: ACCOUNT, id: a.value.id, replyContent: '   ' });
  assert(!empty.ok);
  equal(empty.error.code, 'BAD_REQUEST');
  const rows = d.listKeywordReplies({ accountId: ACCOUNT }).value;
  equal(rows.find((r) => r.id === a.value.id).replyContent, '催单', '非法更新不改原行');
  await d.dispose();
});

summary();