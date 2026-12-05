// P0-15：SSE 视图契约 —— 增量事件不是终点，整拍快照才是界面追平的唯一来源。
//
// 判据（每条对应一处可回退的实现）：
//   1) 弹幕：每拍结束发一次带 view 的快照（增量事件只带 kind）；
//   2) 弹幕：无 view 的增量 comment / autoReply 也要能就地追加进界面视图；
//   3) 场控：onSent 增量事件带最新 view；
//   4) 场控：每拍结束发一次带 view 的快照（不带 kind）。
import { createDanmakuService } from '../miniapp/node/lib/services/danmaku.mjs';
import { createFollowService } from '../miniapp/node/lib/services/follow.mjs';
import { createClientEnv, flush } from './_client-vm.mjs';
import { testAsync, assert, equal, summary } from './_harness.mjs';

const NOW = 1_700_000_000_000;

function makeDanmakuDeps(events) {
  const pollers = new Map();
  const scheduled = { fn: null };
  const deps = {
    requireAccount: (accountId) => ({ id: String(accountId), error: null }),
    cookiesFor: async () => ([{ name: 'userId', value: '1' }]),
    clientFactory: () => ({ async fetchLatestComments() { return { ok: true, value: [] }; } }),
    ensureLiveId: async () => ({ id: '9001' }),
    selfProfile: async () => ({ userId: '1', nickname: '我' }),
    commentSenderFor: () => ({ async send() { return { state: 'sent' }; } }),
    followSleep: async () => {},
    danmakuPollers: pollers,
    replyStore: { listKeywordReplies: () => [] },
    emit: (type, payload) => { events.push({ type, payload }); },
    log: async () => {},
    jobView: () => null,
    jobs: { upsert: async () => {}, stop: async () => {}, view: () => null },
    jobsRuntime: {
      claim: () => ({ taskId: 'f1', record: { id: 'f1' } }),
      clear: () => {}, release: () => false, pause: async () => {}, syncCursor: async () => {},
    },
    followSchedule: (entry, fn) => { scheduled.fn = fn; },
    now: () => NOW,
  };
  return { deps, pollers, scheduled };
}

function makeFollowDeps(events) {
  const controls = new Map();
  const scheduled = { fn: null };
  const deps = {
    requireAccount: (accountId) => ({ id: String(accountId), error: null }),
    cookiesFor: async () => ([{ name: 'userId', value: '1' }]),
    log: async () => {},
    emit: (type, payload) => { events.push({ type, payload }); },
    clientFactory: () => ({}),
    now: () => NOW,
    jobView: () => null,
    jobs: { upsert: async () => {}, stop: async () => {}, view: () => null },
    jobsRuntime: {
      claim: () => ({ taskId: 'f2', record: { id: 'f2' } }),
      clear: () => {}, release: () => false, pause: async () => {}, syncCursor: async () => {},
    },
    replyStore: {
      listFieldMsgs: () => ([{ content: '场控文案一', enabled: 1, sort: 1 }]),
      listKeywordReplies: () => [],
    },
    fieldControls: controls,
    followSleep: async () => {},
    selfProfile: async () => ({}),
    followClient: async () => ({}),
    commentSenderFor: () => ({ async send() { return { state: 'sent' }; } }),
    ensureLiveId: async () => ({ id: '9001' }),
    followSchedule: (entry, fn) => { scheduled.fn = fn; },
    danmakuEntry: () => null,
  };
  return { deps, controls, scheduled };
}

function dispatch(env, msg) {
  const es = env.eventSources[0];
  assert(es && typeof es.onmessage === 'function', '事件流没有建立');
  es.onmessage({ data: JSON.stringify(msg) });
}

await testAsync('P0-15 弹幕：每拍结束发一次带 view 的快照', async () => {
  const events = [];
  const { deps, scheduled } = makeDanmakuDeps(events);
  const svc = createDanmakuService(deps);
  const started = await svc.startDanmaku({ accountId: '1' });
  assert(started.ok, '启动失败：' + JSON.stringify(started));

  events.length = 0;
  assert(typeof scheduled.fn === 'function', '没有排上第一拍');
  await scheduled.fn();

  const snapshots = events.filter((e) => e.type === 'danmaku' && e.payload.view);
  equal(snapshots.length, 1, '每拍结束必须发一次带 view 的快照');
  equal(snapshots[0].payload.view.accountId, '1');
  assert(Array.isArray(snapshots[0].payload.view.lastComments), '快照要带弹幕列表');
  assert(Array.isArray(snapshots[0].payload.view.autoReplies), '快照要带自动回复列表');
});

await testAsync('P0-15 弹幕：无 view 的增量 comment 也能追加进界面列表', async () => {
  const env = createClientEnv();
  await flush(); // 等首屏 loadState 落定，避免它把注入的 state.data 覆盖掉
  env.probe.follow.account = '1';
  env.probe.state.data = { danmaku: {} };
  dispatch(env, {
    type: 'danmaku',
    payload: {
      accountId: '1', kind: 'comment',
      comment: { commentId: 'c1', fromUserName: '观众甲', commentContent: '增量弹幕内容' },
    },
  });
  await flush();
  const html = env.el('danmaku-list').innerHTML;
  assert(html.includes('增量弹幕内容'), '增量弹幕没有追加进列表：' + html);
  assert(!html.includes('暂无弹幕'), '列表仍停在空态');
});

await testAsync('P0-15 弹幕：无 view 的增量 autoReply 也能追加进视图并标已回复', async () => {
  const env = createClientEnv();
  await flush(); // 同上：先让首屏状态落定
  env.probe.follow.account = '1';
  env.probe.state.data = { danmaku: {} };
  dispatch(env, {
    type: 'danmaku',
    payload: {
      accountId: '1', kind: 'comment',
      comment: { commentId: 'c9', fromUserName: '观众乙', commentContent: '被回复的弹幕' },
    },
  });
  dispatch(env, {
    type: 'danmaku',
    payload: {
      accountId: '1', kind: 'autoReply',
      comment: { commentId: 'c9', fromUserName: '观众乙', commentContent: '被回复的弹幕' },
      kw: '多少钱', reply: '99 元', content: '@观众乙 99 元', state: 'sent', message: 'ok',
    },
  });
  await flush();
  const view = env.probe.state.data.danmaku['1'];
  equal(view.autoReplies.length, 1, '增量自动回复没有写进视图');
  assert(env.el('danmaku-list').innerHTML.includes('已回复'), '已回复标记没有出现');
});

await testAsync('P0-15 场控：onSent 增量事件带最新 view', async () => {
  const events = [];
  const { deps, scheduled } = makeFollowDeps(events);
  const svc = createFollowService(deps);
  const started = await svc.startFieldControl({ accountId: '1' });
  assert(started.ok, '启动失败：' + JSON.stringify(started));

  events.length = 0;
  assert(typeof scheduled.fn === 'function', '没有排上第一拍');
  await scheduled.fn();

  const increments = events.filter((e) => e.type === 'fieldControl' && e.payload.kind === 'sent');
  equal(increments.length, 1, '应当有一条 onSent 增量事件');
  assert(increments[0].payload.view, 'onSent 增量事件必须带最新 view');
  equal(increments[0].payload.view.accountId, '1');
});

await testAsync('P0-15 场控：每拍结束发一次带 view 的快照（不带 kind）', async () => {
  const events = [];
  const { deps, scheduled } = makeFollowDeps(events);
  const svc = createFollowService(deps);
  const started = await svc.startFieldControl({ accountId: '1' });
  assert(started.ok, '启动失败：' + JSON.stringify(started));

  events.length = 0;
  await scheduled.fn();

  const snapshots = events.filter((e) => e.type === 'fieldControl' && e.payload.view && e.payload.kind === undefined);
  equal(snapshots.length, 1, '每拍结束必须发一次不带 kind 的 view 快照');
  equal(snapshots[0].payload.view.totalMsgs, 1, '快照要带本轮文案条数');
  equal(snapshots[0].payload.view.round, 1, '发完一条后应进入下一轮');
});

// ---------- P1-38：auth SSE 的等待态与计时基准 ----------

await testAsync('P1-38 waiting_scan：进入等待态即置位，面板与进度就位', async () => {
  const env = createClientEnv();
  await flush();
  env.probe.state.data = {};
  dispatch(env, { type: 'auth', payload: { phase: 'waiting_scan', hits: 1, required: 3 } });
  await flush();
  equal(env.probe.state.authRunning, true, '扫码等待期间 authRunning 必须置位（计时器靠它启动）');
  equal(env.el('auth-progress').textContent, '1/3 个关键 cookie');
  equal(env.el('auth-panel').classList.contains('hidden'), false, '面板要显示');
  equal(env.el('auth-elapsed').textContent, '已等待 0 秒');
  equal(env.probe.state.data.auth.running, true, '计时器还要求 state.data.auth.running 为真');
  assert(Number.isFinite(env.probe.state.data.auth.elapsedSec), 'elapsedSec 必须是数字，否则计时器会算出 NaN');
});

await testAsync('P1-38 重复 waiting_scan：不重置计时基准（已等待秒数继续累加）', async () => {
  const env = createClientEnv();
  await flush();
  env.probe.state.data = {};
  dispatch(env, { type: 'auth', payload: { phase: 'waiting_scan', hits: 1, required: 3 } });
  await flush();
  // 模拟已经等了 5 秒：把基准往前挪，再推一次轮询事件。
  env.probe.state.pulledAt = Date.now() - 5000;
  const base = env.probe.state.pulledAt;
  dispatch(env, { type: 'auth', payload: { phase: 'waiting_scan', hits: 2, required: 3 } });
  await flush();
  equal(env.probe.state.pulledAt, base, '重复轮询不得重置计时基准');
  assert(env.el('auth-elapsed').textContent.includes('5 秒'), '已等待秒数应继续累加：' + env.el('auth-elapsed').textContent);
  equal(env.el('auth-progress').textContent, '2/3 个关键 cookie', '轮询要刷新命中数');
});

await testAsync('P1-38 idle：等待态彻底复位（计时停、面板收、按钮可用）', async () => {
  const env = createClientEnv();
  await flush();
  env.probe.state.data = {};
  dispatch(env, { type: 'auth', payload: { phase: 'waiting_scan', hits: 1, required: 3 } });
  await flush();
  dispatch(env, { type: 'auth', payload: { phase: 'idle' } });
  await flush();
  equal(env.probe.state.authRunning, false, 'idle 必须停掉计时');
  equal(env.el('auth-panel').classList.contains('hidden'), true, 'idle 要收起面板');
  equal(env.el('btn-scan').disabled, false, 'idle 要让「扫码添加账号」可用');
  equal(env.el('auth-progress').textContent, '');
  equal(env.el('auth-elapsed').textContent, '');
});

// ---------- P2-10：tasks SSE 实时刷新「正在执行」 ----------

await testAsync('P2-10 tasks 事件：只列运行中的任务，并补算已运行秒数', async () => {
  const env = createClientEnv();
  await flush();
  env.probe.state.data = {};
  const startedAt = Date.now() - 3000;
  dispatch(env, { type: 'tasks', payload: [
    { id: 't1', account: '账号A', label: '弹幕监听', status: 'running', startedAt },
    { id: 't2', account: '账号B', label: '讲解轮换', status: 'done', startedAt: Date.now() - 90000, endedAt: Date.now() },
  ] });
  await flush();
  const html = env.el('running').innerHTML;
  assert(html.includes('弹幕监听'), '#running 缺少运行中任务：' + html);
  assert(!html.includes('讲解轮换'), '已结束的任务不该出现在「正在执行」：' + html);
  assert(!html.includes('undefined'), '秒数没算出来：' + html);
  assert(/（3 秒）|（4 秒）/.test(html), '已运行秒数应按 startedAt 补算：' + html);
  equal(env.el('running').classList.contains('hidden'), false, '有运行中任务时不能隐藏');
  equal(env.probe.state.data.running.length, 1, 'state.data.running 只应派生运行中的任务');
});

await testAsync('P2-10 tasks 事件：全部结束后收起「正在执行」', async () => {
  const env = createClientEnv();
  await flush();
  env.probe.state.data = {};
  dispatch(env, { type: 'tasks', payload: [
    { id: 't1', account: '账号A', label: '弹幕监听', status: 'running', startedAt: Date.now() },
  ] });
  await flush();
  equal(env.el('running').classList.contains('hidden'), false);
  dispatch(env, { type: 'tasks', payload: [
    { id: 't1', account: '账号A', label: '弹幕监听', status: 'done', startedAt: Date.now() - 5000, endedAt: Date.now() },
  ] });
  await flush();
  equal(env.el('running').classList.contains('hidden'), true, '没有运行中任务时应收起');
});

summary();
