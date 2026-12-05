// 长驻任务的领域层：轮换作为第一个真实使用者，验证五件事——
//   1) 启动/暂停/恢复/停止都落台账，界面读到的就是磁盘上的；
//   2) 每一拍的游标都持久化，进程重启后能接着跑；
//   3) 写入中断不产生半个状态（半截行被丢弃，旧记录仍然可用）；
//   4) 恢复前先只读对账，对不上就保持暂停、零写请求；
//   5) 进程退出后不残留幽灵运行态，重开看到的是真实状态。
//
// 全部用进程内替身：不连平台、不碰真实账号。定时器是手动的，由测试逐拍驱动。
import path from 'node:path';
import { LiveAssistantDomain } from '../miniapp/node/lib/domain.mjs';
import { Authorizer } from '../miniapp/node/lib/auth.mjs';
import { dirs } from '../miniapp/node/lib/paths.mjs';
import { JobStore } from '../miniapp/node/lib/job-store.mjs';
import { ok, fail, AppError } from '../miniapp/node/lib/result.mjs';
import { JOB_STATUS, JOB_PAUSE_REASON } from '../miniapp/node/lib/jobs.mjs';
import { appendFileSync } from 'node:fs';
import { testAsync, assert, equal, tempDir, summary } from './_harness.mjs';

const t = tempDir('ks-jobs-domain-');

const loginCookies = () => ([
  { name: 'userId', value: '10010001', domain: '.kwaixiaodian.com' },
  { name: 'passToken', value: 'pt', domain: '.kwaixiaodian.com' },
  { name: 'sid', value: 's', domain: '.kwaixiaodian.com' },
]);

const fakeLauncher = () => () => ({
  async launch() { return { async cookies() { return loginCookies(); }, async close() {} }; },
});

const cards = (ids, sold = {}) => ids.map((id) => ({
  commodityId: id,
  dataIndexAreaList: [{ key: '成交/库存', value: (sold[id] === undefined ? 0 : sold[id]) + '/5000' }],
}));

/** 平台替身：读车/探测/讲解各记一份调用，用来证明「对账只读」和「不重讲」。 */
const makeClient = (script = {}) => {
  const calls = { onsale: 0, wait: 0, start: [], modify: 0 };
  const pick = (seq, i, fallback) => (typeof seq === 'function' ? seq(i) : (seq === undefined ? fallback : seq));
  return {
    calls,
    async sysInfo() { return ok({ result: 1, data: { sellerName: '测试小店' } }); },
    async searchItems(payload) {
      const kw = String(payload.keyWord || '');
      if (/^\d+$/.test(kw)) {
        return ok({ result: 1, data: { itemList: [{ relItemId: kw, distributeItemId: 'd' + kw, itemTitle: '商品' + kw, zkFinalPrice: '10', soldCountThirtyDays: '9' }] } });
      }
      return ok({ result: 1, data: { itemList: [] } });
    },
    async onsale() {
      const i = calls.onsale; calls.onsale += 1;
      return pick(script.onsale, i, ok({ result: 1, data: { commodityCardList: cards([1, 2, 3]) } }));
    },
    async waitOnSale() {
      const i = calls.wait; calls.wait += 1;
      return pick(script.waitOnSale, i, ok({ result: 1, data: { liveStreamId: 9001 } }));
    },
    async recordStart(args) {
      calls.start.push(Number(args.itemId));
      return ok({ result: 1 });
    },
    async cartModify() { calls.modify += 1; return ok({ result: 1 }); },
  };
};

const makeTimers = () => {
  const tasks = [];
  return {
    tasks,
    setTimeout(fn, ms) { tasks.push({ fn, ms }); return tasks.length; },
    clearTimeout() {},
  };
};

const makeDomain = async (dir, client, extra = {}) => {
  const authorizer = new Authorizer({
    dataDir: dirs(dir).authProfiles, launcherFactory: fakeLauncher(), timeoutMs: 5000, pollMs: 10,
  });
  const timers = extra.timers || makeTimers();
  const d = new LiveAssistantDomain({
    dataDir: dir, authorizer, clientFactory: () => client,
    checkTimeoutMs: 3000, importThrottleMs: 0, importSleep: async () => {},
    explainSleep: async () => {},
    explainHoldMs: 1000, explainBackoffMaxMs: 4000, explainTooFastLimit: 3,
    rotationTimers: timers,
    runtimeId: extra.runtimeId,
    emit: extra.emit,
  });
  await d.init();
  return { d, timers };
};

const seed = async (d, ids = [1, 2, 3]) => {
  const r = await d.authorize({ label: '测试账号' });
  assert(r.ok, '授权失败：' + (r.error && r.error.message));
  const accountId = r.value.accountId;
  const imp = await d.importIds({ accountId, text: ids.join('\n'), target: 'local', mode: 'plain' });
  assert(imp.ok, '导入失败：' + (imp.error && imp.error.message));
  return accountId;
};

const journalFor = (dir) => new JobStore({ file: dirs(dir).jobs });

/** 读台账里最新的一条记录（不经过领域层，直接看磁盘）。 */
const latestOnDisk = async (dir) => {
  const out = await journalFor(dir).load();
  const recs = out.records.filter((r) => r.kind === 'rotation');
  return { last: recs[recs.length - 1] || null, torn: out.torn, count: recs.length };
};

// ---------------------------------------------------------------------------
// 1) 启动 / 每拍游标落盘
// ---------------------------------------------------------------------------
await testAsync('S5 开始轮换：台账立刻有运行中记录，游标包含完整队列', async () => {
  const dir = t.dir + '-a';
  const client = makeClient();
  const { d } = await makeDomain(dir, client);
  const accountId = await seed(d);

  const r = await d.startRotation({ accountId });
  assert(r.ok, r.error && r.error.message);

  const view = d.jobView('rotation', accountId);
  equal(view.status, JOB_STATUS.RUNNING);
  equal(view.windowBound, true);
  equal(view.queueLength, 3);
  const disk = await latestOnDisk(dir);
  equal(disk.last.status, 'running');
  equal(disk.last.cursor.queue, [1, 2, 3], '游标整体落盘，不是只存一个下标');
  assert(disk.last.owner, '运行中的记录必须带本实例身份，否则重启无法判定异常退出');
  await d.dispose();
});

await testAsync('S5 每一拍都推进游标并落盘：崩溃最多丢正在飞的那一拍', async () => {
  const dir = t.dir + '-b';
  const client = makeClient();
  const { d } = await makeDomain(dir, client);
  const accountId = await seed(d);
  await d.startRotation({ accountId });

  const first = await d.rotationTick({ accountId });
  equal(first.action, 'explained');
  let disk = await latestOnDisk(dir);
  equal(disk.last.cursor.idx, 1, '讲完一件后位置必须前进并落盘');
  equal(disk.last.cursor.lastItemId, 1);
  equal(disk.last.cursor.explained, 1);

  await d.rotationTick({ accountId });
  disk = await latestOnDisk(dir);
  equal(disk.last.cursor.idx, 2);
  equal(disk.last.cursor.lastItemId, 2);
  equal(client.calls.start, [1, 2]);
  await d.dispose();
});

// ---------------------------------------------------------------------------
// 2) 暂停语义：用户 / 窗口
// ---------------------------------------------------------------------------
await testAsync('S5 用户暂停：状态如实、原因可读、游标保留、不再推进', async () => {
  const dir = t.dir + '-c';
  const client = makeClient();
  const { d, timers } = await makeDomain(dir, client);
  const accountId = await seed(d);
  await d.startRotation({ accountId });
  await d.rotationTick({ accountId });

  const r = await d.pauseRotation({ accountId, reason: '用户暂停轮换' });
  assert(r.ok);
  equal(r.value.status, 'paused');
  const job = d.jobView('rotation', accountId);
  equal(job.status, 'paused');
  equal(job.pauseReason, JOB_PAUSE_REASON.USER);
  assert(/用户手动暂停/.test(job.pauseReasonText), '暂停原因要可读：' + job.pauseReasonText);
  assert(/从第 2 个继续/.test(job.resumeHint), '要告诉用户从哪继续：' + job.resumeHint);
  const disk = await latestOnDisk(dir);
  equal(disk.last.status, 'paused', '界面说暂停时磁盘上必须也是暂停');
  equal(disk.last.cursor.idx, 1, '暂停不能丢掉断点');

  timers.tasks.length = 0;
  const idle = await d.rotationTick({ accountId });
  equal(idle.action, 'idle');
  equal(client.calls.start.length, 1, '暂停期间不得再发讲解请求');
  await d.dispose();
});

await testAsync('S5 窗口关闭：声明随窗口暂停的任务被暂停，原因写明是窗口', async () => {
  const dir = t.dir + '-d';
  const client = makeClient();
  const { d } = await makeDomain(dir, client);
  const accountId = await seed(d);
  await d.startRotation({ accountId });

  const out = await d.suspendJobs();
  equal(out.paused, 1);
  const job = d.jobView('rotation', accountId);
  equal(job.status, 'paused');
  equal(job.pauseReason, JOB_PAUSE_REASON.WINDOW);
  assert(/窗口已关闭/.test(job.pauseReasonText), job.pauseReasonText);
  equal(d.locks.get(accountId), null, '随手暂停也要真的放掉账号锁');

  const again = await d.suspendJobs();
  equal(again.paused, 0, '已经暂停的任务不应被重复计数');
  await d.dispose();
});

// ---------------------------------------------------------------------------
// 3) 进程重启：幽灵运行态收口 + 从游标继续
// ---------------------------------------------------------------------------
await testAsync('S5 进程异常退出：上次的运行中记录被收口为「已暂停（进程退出）」，没有幽灵', async () => {
  const dir = t.dir + '-e';
  const client = makeClient();
  const { d } = await makeDomain(dir, client);
  const accountId = await seed(d);
  await d.startRotation({ accountId });
  await d.rotationTick({ accountId }); // 断点 idx=1
  // 刻意不 dispose：模拟进程被直接杀掉，磁盘上仍是 running

  const client2 = makeClient();
  const second = await makeDomain(dir, client2);
  const job = second.d.jobView('rotation', accountId);
  equal(job.status, 'paused', '重开后看到的必须是暂停，而不是仍在跑');
  equal(job.pauseReason, JOB_PAUSE_REASON.PROCESS_EXIT);
  assert(/进程已退出/.test(job.pauseReasonText), job.pauseReasonText);
  assert(/从第 2 个继续/.test(job.resumeHint), '要能说清断点：' + job.resumeHint);

  const snap = second.d.snapshot();
  const running = (snap.jobs || []).filter((j) => j.status === 'running');
  equal(running, [], '快照里不允许出现幽灵运行态');
  equal(client2.calls.start.length, 0, '重启本身不应发出任何讲解请求');
  await second.d.dispose();
});

await testAsync('S5 重启后继续：从游标的位置接着讲，不重讲已讲过的、也不从头再来', async () => {
  const dir = t.dir + '-f';
  const client = makeClient();
  const { d } = await makeDomain(dir, client);
  const accountId = await seed(d);
  await d.startRotation({ accountId });
  await d.rotationTick({ accountId }); // 讲了 1，断点 idx=1

  const client2 = makeClient();
  const second = await makeDomain(dir, client2);
  const r = await second.d.resumeRotation({ accountId });
  assert(r.ok, '重启后继续失败：' + (r.error && r.error.message));
  equal(r.value.status, 'running');
  equal(r.value.nextId, 2, '应从第 2 个继续');

  await second.d.rotationTick({ accountId });
  equal(client2.calls.start, [2], '恢复后的第一拍必须是断点位置，不能重讲 1');
  await second.d.dispose();
});

// ---------------------------------------------------------------------------
// 4) 恢复前只读对账
// ---------------------------------------------------------------------------
await testAsync('S5 恢复前对账：车上商品变了 -> 按本地顺序重建队列，再接着写', async () => {
  const dir = t.dir + '-g';
  const client = makeClient();
  const { d } = await makeDomain(dir, client);
  const accountId = await seed(d);
  await d.startRotation({ accountId });
  await d.rotationTick({ accountId }); // 讲 1；本地队列 [1,2,3]

  // 重启后平台车上只剩 1 和 3（2 被换下）
  const client2 = makeClient({ onsale: () => ok({ result: 1, data: { commodityCardList: cards([1, 3]) } }) });
  const second = await makeDomain(dir, client2);
  const r = await second.d.resumeRotation({ accountId });
  assert(r.ok, r.error && r.error.message);
  equal(r.value.queueLength, 2, '队列应按平台现状重建');
  equal(r.value.nextId, 3, '锚点续讲：1 之后是 3，而不是回到 1');

  await second.d.rotationTick({ accountId });
  equal(client2.calls.start, [3], '重建后第一拍应讲 3');
  await second.d.dispose();
});

await testAsync('S5 恢复前对账：读不到车 -> 保持暂停、零写入，并说明原因', async () => {
  const dir = t.dir + '-h';
  const client = makeClient();
  const { d } = await makeDomain(dir, client);
  const accountId = await seed(d);
  await d.startRotation({ accountId });
  await d.rotationTick({ accountId });

  const client2 = makeClient({ onsale: () => fail(new AppError('NETWORK_ERROR', '连接被重置')) });
  const second = await makeDomain(dir, client2);
  const r = await second.d.resumeRotation({ accountId });
  assert(!r.ok);
  equal(r.error.code, 'RECONCILE_BLOCKED');
  assert(/未做任何写入/.test(r.error.message), '必须说清没有写：' + r.error.message);

  const job = second.d.jobView('rotation', accountId);
  equal(job.status, 'paused', '对账没过就必须保持暂停');
  equal(job.pauseReason, JOB_PAUSE_REASON.RECONCILE);
  equal(client2.calls.start, [], '对账失败时不得发讲解请求');
  equal(client2.calls.modify, 0, '对账失败时不得写车');
  equal(second.d.locks.get(accountId), null, '对账失败不能把账号锁占着');
  await second.d.dispose();
});

await testAsync('S5 恢复前对账：直播间换了 -> 拒绝接着上一场继续', async () => {
  const dir = t.dir + '-i';
  const client = makeClient();
  const { d } = await makeDomain(dir, client);
  const accountId = await seed(d);
  await d.startRotation({ accountId });
  await d.rotationTick({ accountId });

  const client2 = makeClient({ waitOnSale: () => ok({ result: 1, data: { liveStreamId: 9100 } }) });
  const second = await makeDomain(dir, client2);
  const r = await second.d.resumeRotation({ accountId });
  assert(!r.ok);
  equal(r.error.code, 'RECONCILE_BLOCKED');
  assert(/直播间已变/.test(r.error.message), r.error.message);
  equal(second.d.jobView('rotation', accountId).status, 'paused');
  equal(client2.calls.start, [], '换场时一件都不能讲');
  await second.d.dispose();
});

await testAsync('S5 恢复前对账：车上没商品 -> 任务停止（终态），不再可继续', async () => {
  const dir = t.dir + '-j';
  const client = makeClient();
  const { d } = await makeDomain(dir, client);
  const accountId = await seed(d);
  await d.startRotation({ accountId });
  await d.rotationTick({ accountId });

  const client2 = makeClient({ onsale: () => ok({ result: 1, data: { commodityCardList: [] } }) });
  const second = await makeDomain(dir, client2);
  const r = await second.d.resumeRotation({ accountId });
  assert(!r.ok);
  equal(r.error.code, 'EMPTY_CART');
  equal(second.d.jobView('rotation', accountId).status, 'stopped');
  equal(second.d.jobView('rotation', accountId).resumeHint, '', '停止后不该再引导「继续」');
  await second.d.dispose();
});

// ---------------------------------------------------------------------------
// 5) 停止 / 退出收口 / 写入中断
// ---------------------------------------------------------------------------
await testAsync('S5 停止：终态落盘，之后既不能继续也不能恢复（要重新开始）', async () => {
  const dir = t.dir + '-k';
  const client = makeClient();
  const { d } = await makeDomain(dir, client);
  const accountId = await seed(d);
  await d.startRotation({ accountId });

  const r = await d.stopRotation({ accountId, reason: '测试停止' });
  assert(r.ok);
  equal(r.value.status, 'stopped');
  equal(d.jobView('rotation', accountId).status, 'stopped');
  const disk = await latestOnDisk(dir);
  equal(disk.last.status, 'stopped');

  const resumed = await d.resumeRotation({ accountId });
  assert(!resumed.ok);
  assert(/终态|重新开始/.test(resumed.error.message), resumed.error.message);

  // 重启后仍是停止，不会自己变回可恢复
  const second = await makeDomain(dir, makeClient());
  equal(second.d.jobView('rotation', accountId).status, 'stopped');
  await second.d.dispose();
});

await testAsync('S5 dispose：进程退出时把运行中任务收口成暂停（可从断点继续），不是停止', async () => {
  const dir = t.dir + '-l';
  const client = makeClient();
  const { d } = await makeDomain(dir, client);
  const accountId = await seed(d);
  await d.startRotation({ accountId });
  await d.rotationTick({ accountId });

  await d.dispose();
  const disk = await latestOnDisk(dir);
  equal(disk.last.status, 'paused');
  equal(disk.last.pauseReason, JOB_PAUSE_REASON.PROCESS_EXIT);
  equal(disk.last.cursor.idx, 1, '退出时游标必须保留（这就是「从断点继续」的依据）');

  const second = await makeDomain(dir, makeClient());
  const job = second.d.jobView('rotation', accountId);
  equal(job.status, 'paused');
  assert(/从第 2 个继续/.test(job.resumeHint), job.resumeHint);
  await second.d.dispose();
});

await testAsync('S5 写入中断：半截记录被丢弃，不会把半截数据当完整记录，旧断点仍可用', async () => {
  const dir = t.dir + '-m';
  const client = makeClient();
  const { d } = await makeDomain(dir, client);
  const accountId = await seed(d);
  await d.startRotation({ accountId });
  await d.rotationTick({ accountId });

  // 在完整记录之后追加一行「看起来像运行中、但只有半截」的内容
  appendFileSync(dirs(dir).jobs, '0badc0de {"v":1,"record":{"v":1,"kind":"rotation","accountId":"账号_x","status":"run', 'utf8');

  const second = await makeDomain(dir, makeClient());
  const jobs = second.d.snapshot().jobs || [];
  assert(!jobs.some((j) => j.accountId === '账号_x'), '半截行不能变成一条任务记录');
  const mine = jobs.find((j) => j.accountId === accountId);
  assert(mine, '完整记录必须仍然可用');
  equal(mine.status, 'paused');
  assert(/从第 2 个继续/.test(mine.resumeHint), '断点要能读回来：' + mine.resumeHint);

  const again = await latestOnDisk(dir);
  equal(again.torn, 0, '加载后应压实，半截行不再残留');
  await second.d.dispose();
});

// ---------------------------------------------------------------------------
// P2-15：台账变化要广播 jobs 事件，界面才能实时刷新任务卡片
// ---------------------------------------------------------------------------
await testAsync('P2-15 任务状态变更推送 jobs 事件；每拍游标微调不刷屏', async () => {
  const dir = t.dir + '-emit';
  const client = makeClient();
  const events = [];
  const { d } = await makeDomain(dir, client, { emit: (ev, payload) => events.push({ ev, payload }) });
  const accountId = await seed(d);

  events.length = 0;
  await d.startRotation({ accountId });
  const started = events.filter((e) => e.ev === 'jobs');
  assert(started.length >= 1, '开始轮换后没有推送 jobs 事件');
  const last = started[started.length - 1].payload;
  assert(Array.isArray(last), 'jobs 推送的 payload 必须是任务数组');
  assert(last.some((j) => j.status === JOB_STATUS.RUNNING), '推送里没有运行中的任务');

  events.length = 0;
  await d.pauseRotation({ accountId, reason: '用户暂停轮换' });
  assert(events.filter((e) => e.ev === 'jobs').length >= 1, '暂停后没有推送 jobs 事件');

  // 口径：只有状态/暂停原因/提示语变化才广播；运行中每拍仅推进游标，不该反复推。
  events.length = 0;
  await d.resumeRotation({ accountId });
  events.length = 0;
  const before = d.jobView('rotation', accountId).status;
  await d.rotationTick({ accountId });
  const after = d.jobView('rotation', accountId).status;
  equal(after, before, '本用例只验证游标微调：这一拍不应该改变任务状态');
  equal(events.filter((e) => e.ev === 'jobs').length, 0, '状态未变的纯游标写入不该推 jobs（会每拍刷屏）');

  await d.dispose();
});

// ---------------------------------------------------------------------------
// 暂停与在途一拍并发：收尾不得把台账从 paused 写回 running
// ---------------------------------------------------------------------------
await testAsync('E-race 讲解请求在飞时暂停：该拍收尾后台账仍是 paused，且不再排下一拍', async () => {
  const dir = t.dir + '-race';
  const client = makeClient();
  // 让 recordStart 挂起，制造「暂停时有一拍讲解请求在飞」的窗口。
  let releaseStart = null;
  const gate = new Promise((r) => { releaseStart = r; });
  client.recordStart = async (args) => {
    client.calls.start.push(Number(args.itemId));
    await gate;
    return ok({ result: 1 });
  };
  const { d, timers } = await makeDomain(dir, client);
  const accountId = await seed(d);
  await d.startRotation({ accountId });
  equal(d.jobView('rotation', accountId).status, JOB_STATUS.RUNNING, '开始后应为运行中');

  // 一拍启动，卡在 recordStart 上不返回。
  const tickP = d.rotationTick({ accountId });
  await new Promise((r) => setTimeout(r, 20));

  const paused = await d.pauseRotation({ accountId, reason: '用户暂停轮换' });
  assert(paused.ok, '暂停失败：' + (paused.error && paused.error.message));
  equal(paused.value.status, JOB_STATUS.PAUSED, '暂停接口必须如实返回 paused');

  // 暂停之后、放行之前记下定时器数量：收尾不该再排新的一拍。
  const scheduledAfterPause = timers.tasks.length;

  releaseStart();
  await tickP;

  equal(d.jobView('rotation', accountId).status, JOB_STATUS.PAUSED,
    '在途那一拍收尾把台账从 paused 写回了 ' + d.jobView('rotation', accountId).status);
  const disk = await latestOnDisk(dir);
  equal(disk.last.status, 'paused', '磁盘台账也被写回了 ' + disk.last.status);
  equal(timers.tasks.length, scheduledAfterPause, '暂停后仍在排下一拍定时器');

  await d.dispose();
});

// ---------------------------------------------------------------------------
// P0-6：在途暂停/停止不立即放锁，锁延后到 tick 的 finally 收口
// ---------------------------------------------------------------------------
await testAsync('P0-6 在途暂停：pause 立即返回但锁不释放，tick 收尾后才释放', async () => {
  const dir = t.dir + '-defer-pause';
  const client = makeClient();
  let releaseStart = null;
  const gate = new Promise((r) => { releaseStart = r; });
  client.recordStart = async (args) => {
    client.calls.start.push(Number(args.itemId));
    await gate;
    return ok({ result: 1 });
  };
  const { d } = await makeDomain(dir, client);
  const accountId = await seed(d);
  await d.startRotation({ accountId });
  assert(d.locks.get(accountId), '前置：开始后应持有账号锁');

  const tickP = d.rotationTick({ accountId });
  await new Promise((r) => setTimeout(r, 20));
  const paused = await d.pauseRotation({ accountId, reason: '用户暂停轮换' });
  assert(paused.ok, '暂停失败：' + (paused.error && paused.error.message));
  equal(paused.value.status, JOB_STATUS.PAUSED);
  assert(d.locks.get(accountId), '在途写没结束前不能放锁（否则后续任务会并发）');

  releaseStart();
  await tickP;
  equal(d.locks.get(accountId), null, 'tick 收尾后延后的锁应被释放');
  await d.dispose();
});

await testAsync('P0-6 在途停止：stop 立即返回但锁不释放，tick 收尾后才释放', async () => {
  const dir = t.dir + '-defer-stop';
  const client = makeClient();
  let releaseStart = null;
  const gate = new Promise((r) => { releaseStart = r; });
  client.recordStart = async (args) => {
    client.calls.start.push(Number(args.itemId));
    await gate;
    return ok({ result: 1 });
  };
  const { d } = await makeDomain(dir, client);
  const accountId = await seed(d);
  await d.startRotation({ accountId });
  assert(d.locks.get(accountId), '前置：开始后应持有账号锁');

  const tickP = d.rotationTick({ accountId });
  await new Promise((r) => setTimeout(r, 20));
  const stopped = await d.stopRotation({ accountId, reason: '用户停止轮换' });
  assert(stopped.ok, '停止失败：' + (stopped.error && stopped.error.message));
  assert(d.locks.get(accountId), '在途写没结束前不能放锁');

  releaseStart();
  await tickP;
  equal(d.locks.get(accountId), null, 'tick 收尾后延后的锁应被释放');
  await d.dispose();
});

// ---------------------------------------------------------------------------
// P1-9：tick 抛错后台账收口（与 haltAccountJobs 共用收口助手）
// ---------------------------------------------------------------------------
await testAsync('P1-9 tick 抛错后：台账与磁盘都收口为 stopped（不再残留 running）', async () => {
  const dir = t.dir + '-tick-error';
  const client = makeClient();
  client.recordStart = async () => { throw new Error('平台爆炸'); };
  const { d } = await makeDomain(dir, client);
  const accountId = await seed(d);
  await d.startRotation({ accountId });
  const out = await d.rotationTick({ accountId });
  equal(out.action, 'stopped');
  equal(d.jobView('rotation', accountId).status, JOB_STATUS.STOPPED, '台账仍是 ' + d.jobView('rotation', accountId).status);
  const disk = await latestOnDisk(dir);
  equal(disk.last.status, 'stopped', '磁盘台账仍是 ' + disk.last.status);
  await d.dispose();
});

summary();
t.cleanup();
