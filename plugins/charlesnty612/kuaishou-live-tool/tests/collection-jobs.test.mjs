// 采集与补上架的领域编排：接公共层（台账 / 游标 / 暂停原因 / 恢复前只读对账）、
// 单账号单任务约束、停线即停、积压递减。
//
// 全部用进程内替身：不连平台、不碰真实账号；定时器是手动的，由测试逐拍驱动。
import path from 'node:path';
import { LiveAssistantDomain } from '../miniapp/node/lib/domain.mjs';
import { Authorizer } from '../miniapp/node/lib/auth.mjs';
import { dirs } from '../miniapp/node/lib/paths.mjs';
import { JobStore } from '../miniapp/node/lib/job-store.mjs';
import { ok, fail, AppError } from '../miniapp/node/lib/result.mjs';
import { JOB_STATUS, JOB_PAUSE_REASON } from '../miniapp/node/lib/jobs.mjs';
import { testAsync, assert, equal, tempDir, summary } from './_harness.mjs';

const t = tempDir('ks-collect-');

const loginCookies = () => ([
  { name: 'userId', value: '10010001', domain: '.kwaixiaodian.com' },
  { name: 'passToken', value: 'pt', domain: '.kwaixiaodian.com' },
  { name: 'sid', value: 's', domain: '.kwaixiaodian.com' },
]);

const fakeLauncher = () => () => ({
  async launch() { return { async cookies() { return loginCookies(); }, async close() {} }; },
});

const item = (id, over = {}) => ({
  relItemId: String(id), distributeItemId: 'd' + id, itemTitle: '商品' + id,
  zkFinalPrice: '19.9', soldCountThirtyDays: '12', ...over,
});

const searchPage = (items) => ok({ result: 1, data: { itemList: items } });

/** 平台替身：搜索按脚本逐次返回；加货架按脚本逐次返回；其余是轮换所需的最小实现。 */
const makeClient = (script = {}) => {
  const calls = { search: [], payloads: [], shelf: [], shelfPayloads: [], sysInfo: 0, start: [], modify: 0 };
  const pick = (seq, i, fallback) => (typeof seq === 'function' ? seq(i) : (seq === undefined ? fallback : seq));
  return {
    calls,
    async sysInfo() {
      const i = calls.sysInfo; calls.sysInfo += 1;
      return pick(script.sysInfo, i, ok({ result: 1, data: { sellerName: '测试小店' } }));
    },
    async searchItems(payload) {
      const i = calls.search.length;
      calls.search.push(1);
      calls.payloads.push(payload);
      return pick(script.search, i, searchPage([item(1000 + i)]));
    },
    async saveShelfItem(payload) {
      const i = calls.shelf.length;
      calls.shelf.push(1);
      calls.shelfPayloads.push(payload);
      return pick(script.shelf, i, ok({ pickSuccess: true }));
    },
    async ignoreShelfRemind() { return ok({ result: 1 }); },
    async onsale() { return ok({ result: 1, data: { commodityCardList: [1, 2, 3].map((id) => ({ commodityId: id, dataIndexAreaList: [{ key: '成交/库存', value: '0/5000' }] })) } }); },
    async waitOnSale() { return ok({ result: 1, data: { liveStreamId: 9001 } }); },
    async recordStart(args) { calls.start.push(Number(args.itemId)); return ok({ result: 1 }); },
    async cartModify() { calls.modify += 1; return ok({ result: 1 }); },
  };
};

const makeTimers = () => {
  const tasks = [];
  return { tasks, setTimeout(fn, ms) { tasks.push({ fn, ms }); return tasks.length; }, clearTimeout() {} };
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
    collectionSleep: async () => {},
    collectionRhythm: { searchIntervalMs: 0, collectIntervalMs: 0, groupSwitchMs: 0, keywordSwitchMs: 0, zeroDataBackoffMs: 0, errorBackoffMs: 0 },
    runtimeId: extra.runtimeId,
  });
  await d.init();
  return { d, timers };
};

const seedAccount = async (d) => {
  const r = await d.authorize({ label: '采集测试' });
  assert(r.ok, '授权失败：' + (r.error && r.error.message));
  return r.value.accountId;
};

const journal = (dir) => new JobStore({ file: dirs(dir).jobs });
const latest = async (dir, kind) => {
  const out = await journal(dir).load();
  const recs = out.records.filter((r) => r.kind === kind);
  return recs[recs.length - 1] || null;
};

// ---------------------------------------------------------------------------
// 启动 / 每拍游标落盘 / 入库计数
// ---------------------------------------------------------------------------
await testAsync('D2 没有关键词不能开始（空跑会留下一条永远没有下一拍的「运行中」）', async () => {
  const dir = t.dir + '-a';
  const client = makeClient();
  const { d } = await makeDomain(dir, client);
  const accountId = await seedAccount(d);

  const r = await d.startCollection({ accountId });
  assert(!r.ok);
  equal(r.error.code, 'NO_KEYWORDS');
  assert(/关键词/.test(r.error.message), r.error.message);
  equal(d.jobView('collection', accountId), null, '失败的开头不能留下台账记录');
  await d.dispose();
});

await testAsync('D2 开始采集：台账立刻是运行中，游标含完整计划（关键词 + 组序列 + 统计）', async () => {
  const dir = t.dir + '-b';
  const client = makeClient();
  const { d } = await makeDomain(dir, client);
  const accountId = await seedAccount(d);
  await d.addKeywords({ accountId, text: '保温杯\n水杯' });

  const r = await d.startCollection({ accountId, hours: 1, preset: 'smart' });
  assert(r.ok, r.error && r.error.message);
  equal(r.value.status, 'running');
  equal(r.value.keywords.length, 2);

  const job = d.jobView('collection', accountId);
  equal(job.status, JOB_STATUS.RUNNING);
  equal(job.windowBound, true, '采集是随窗口暂停的长驻任务');
  assert(/保温杯/.test(job.resumeHint) || job.cursor.plan.length === 2, '游标里要有计划');
  const disk = await latest(dir, 'collection');
  equal(disk.status, 'running');
  equal(disk.cursor.plan.length, 2, '整份计划落盘（不是只存下标）');
  equal(disk.cursor.plan[0].groups.length, 36, '智能拆分 = 36 组/词');
  assert(disk.owner, '运行中必须带本实例身份，否则重启无法判定异常退出');
  await d.dispose();
});

await testAsync('D2 拍一次：商品入库、计数可见、游标推进并落盘', async () => {
  const dir = t.dir + '-c';
  const client = makeClient({ search: () => searchPage([item(1), item(2), item(3, { soldCountThirtyDays: '0' })]) });
  const { d } = await makeDomain(dir, client);
  const accountId = await seedAccount(d);
  await d.addKeywords({ accountId, text: '保温杯' });
  await d.startCollection({ accountId, hours: 1, preset: 'off' });

  const out = await d.collectionTick({ accountId });
  equal(out.action, 'collected');
  equal(out.accepted, 2, '零销量的那条不入库');
  equal(out.belowMin, 1);
  equal(d.catalog.listLocal(accountId).length, 2);

  const view = d.collectionView(accountId);
  equal(view.totals.accepted, 2, '累计计数要能读到');
  equal(view.totals.fetched, 3);
  equal(view.totals.belowMin, 1);
  equal(view.run.stats.accepted, 2);

  const disk = await latest(dir, 'collection');
  equal(disk.status, 'running');
  equal(disk.cursor.stats.accepted, 2, '每拍落一次游标：崩溃最多丢正在飞的那一拍');
  assert(disk.cursor.planIdx === 0);
  await d.dispose();
});

await testAsync('D2 去重：已经在库的商品第二次采到只算「跳过·重复」，不产生第二行', async () => {
  const dir = t.dir + '-d';
  const client = makeClient({ search: () => searchPage([item(1), item(2)]) });
  const { d } = await makeDomain(dir, client);
  const accountId = await seedAccount(d);
  await d.addKeywords({ accountId, text: '保温杯' });
  await d.startCollection({ accountId, hours: 1, preset: 'off' });

  await d.collectionTick({ accountId });
  equal(d.catalog.listLocal(accountId).length, 2);
  const second = await d.collectionTick({ accountId });
  equal(second.accepted, 0);
  equal(second.duplicate, 2, '同一批货再采到就是重复');
  equal(d.catalog.listLocal(accountId).length, 2, '库里不能出现重复行');
  await d.dispose();
});

// ---------------------------------------------------------------------------
// 暂停 / 恢复（从游标继续）
// ---------------------------------------------------------------------------
await testAsync('D2 暂停：摘定时器 + 放锁 + 台账暂停（原因可读），暂停后不再发请求', async () => {
  const dir = t.dir + '-e';
  const client = makeClient({ search: () => searchPage([item(1)]) });
  const { d } = await makeDomain(dir, client);
  const accountId = await seedAccount(d);
  await d.addKeywords({ accountId, text: '保温杯' });
  await d.startCollection({ accountId, hours: 1, preset: 'smart' });
  await d.collectionTick({ accountId });
  const before = client.calls.search.length;

  const r = await d.pauseCollection({ accountId, reason: '用户暂停采集' });
  assert(r.ok, r.error && r.error.message);
  const job = d.jobView('collection', accountId);
  equal(job.status, JOB_STATUS.PAUSED);
  equal(job.pauseReason, JOB_PAUSE_REASON.USER);
  assert(/用户手动暂停/.test(job.pauseReasonText), job.pauseReasonText);
  assert(/保温杯/.test(job.resumeHint), '要告诉用户从哪个词继续：' + job.resumeHint);
  equal(d.locks.get(accountId), null, '暂停必须真的放掉账号锁');
  equal(d.collections.get(accountId).hasTimer, false, '暂停必须真的摘掉定时器（只写台账不摘 = 假暂停）');

  const idle = await d.collectionTick({ accountId });
  equal(idle.action, 'idle');
  equal(client.calls.search.length, before, '暂停期间不得再发搜索请求');
  await d.dispose();
});

await testAsync('D2 恢复：先只读对账，再从断点的组位置继续（不从头再来）', async () => {
  const dir = t.dir + '-f';
  const client = makeClient({ search: () => searchPage([item(1)]) });
  const { d } = await makeDomain(dir, client);
  const accountId = await seedAccount(d);
  await d.addKeywords({ accountId, text: '保温杯' });
  await d.startCollection({ accountId, hours: 1, preset: 'smart' });
  await d.collectionTick({ accountId });
  const afterFirst = d.collectionView(accountId).run.groupIndex;
  equal(afterFirst, 2, '第二组');
  await d.pauseCollection({ accountId });
  const searchesBefore = client.calls.search.length;
  const probesBefore = client.calls.sysInfo;

  const r = await d.resumeCollection({ accountId });
  assert(r.ok, r.error && r.error.message);
  equal(r.value.status, 'running');
  equal(r.value.run.groupIndex, 2, '恢复后仍停在第 2 组，不回到第 1 组');
  equal(client.calls.sysInfo, probesBefore + 1, '恢复前只做一次只读探测（不碰商品池）');
  equal(client.calls.search.length, searchesBefore, '对账阶段不发搜索请求');

  await d.collectionTick({ accountId });
  equal(client.calls.search.length, searchesBefore + 1, '恢复后第一拍接着跑断点那一组');
  await d.dispose();
});

await testAsync('D2 关键词库改了：按新库重建计划（不拿旧词硬跑）', async () => {
  const dir = t.dir + '-g';
  const client = makeClient({ search: () => searchPage([item(1)]) });
  const { d } = await makeDomain(dir, client);
  const accountId = await seedAccount(d);
  await d.addKeywords({ accountId, text: '保温杯' });
  await d.startCollection({ accountId, hours: 1, preset: 'off' });
  await d.collectionTick({ accountId });
  await d.pauseCollection({ accountId });

  await d.removeKeyword({ accountId, keyword: '保温杯' });
  await d.addKeywords({ accountId, text: '玻璃杯' });
  const r = await d.resumeCollection({ accountId });
  assert(r.ok, r.error && r.error.message);
  equal(r.value.run.keyword, '玻璃杯', '旧的词已经不在库里，必须按新库跑');
  const job = d.jobView('collection', accountId);
  assert(/关键词库已变/.test(job.message) || /重建/.test(job.message), '重建要留痕：' + job.message);
  await d.dispose();
});

await testAsync('D2 恢复前对账：读不到平台状态 -> 保持暂停、零写入、原因可读', async () => {
  const dir = t.dir + '-h';
  const client = makeClient({ search: () => searchPage([item(1)]) });
  const { d } = await makeDomain(dir, client);
  const accountId = await seedAccount(d);
  await d.addKeywords({ accountId, text: '保温杯' });
  await d.startCollection({ accountId, hours: 1, preset: 'off' });
  await d.collectionTick({ accountId });
  await d.pauseCollection({ accountId });

  // 对账要读平台：这里把它打成失败
  const bad = makeClient({ sysInfo: fail(new AppError('NETWORK_ERROR', '连接被重置')) });
  d.clientFactory = () => bad;
  const searchesBefore = client.calls.search.length;
  const r = await d.resumeCollection({ accountId });
  assert(!r.ok);
  equal(r.error.code, 'RECONCILE_BLOCKED');
  assert(/未做任何写入/.test(r.error.message), r.error.message);

  const job = d.jobView('collection', accountId);
  equal(job.status, JOB_STATUS.PAUSED, '对账没过就不能变成运行中');
  equal(job.pauseReason, JOB_PAUSE_REASON.RECONCILE);
  equal(client.calls.search.length, searchesBefore, '对账失败时不得发搜索请求');
  equal(bad.calls.search.length, 0);
  equal(d.locks.get(accountId), null, '对账失败不能把锁占着');
  await d.dispose();
});

// ---------------------------------------------------------------------------
// 单账号单任务 / 停线 / 窗口 / 退出
// ---------------------------------------------------------------------------
await testAsync('A6 单账号单任务：采集在跑时开讲解轮换被拒，原因说明是谁占着', async () => {
  const dir = t.dir + '-i';
  const client = makeClient({ search: () => searchPage([item(1)]) });
  const { d } = await makeDomain(dir, client);
  const accountId = await seedAccount(d);
  await d.addKeywords({ accountId, text: '保温杯' });
  await d.startCollection({ accountId, hours: 1, preset: 'off' });

  const r = await d.startRotation({ accountId });
  assert(!r.ok);
  equal(r.error.code, 'ACCOUNT_BUSY');
  assert(/自动采集/.test(r.error.message), '要说清是谁在占着：' + r.error.message);
  assert(/只允许一条任务链/.test(r.error.message), r.error.message);
  equal(client.calls.start.length, 0, '冲突时一件都不能讲');
  await d.dispose();
});

await testAsync('B7 停线：采集中登录态失效 -> 采集停止（终态）并放锁，不再发请求', async () => {
  const dir = t.dir + '-j';
  const client = makeClient({ search: () => fail(new AppError('SESSION_INVALID', '登录态已失效')) });
  const { d } = await makeDomain(dir, client);
  const accountId = await seedAccount(d);
  await d.addKeywords({ accountId, text: '保温杯' });
  await d.startCollection({ accountId, hours: 1, preset: 'off' });

  const out = await d.collectionTick({ accountId });
  equal(out.stop, true);
  assert(/登录态已失效/.test(out.message || ''), out.message);

  const job = d.jobView('collection', accountId);
  equal(job.status, JOB_STATUS.STOPPED, '停线是终态，不能停在「可恢复」上骗用户点继续');
  equal(d.locks.get(accountId), null, '停线必须放锁');
  equal(d.snapshot().sessionInvalid.some((x) => x.accountId === accountId), true, '账号要被标记为失效');

  const before = client.calls.search.length;
  const again = await d.collectionTick({ accountId });
  equal(again.action, 'idle');
  equal(client.calls.search.length, before, '停线之后不得再发请求');
  await d.dispose();
});

await testAsync('D4 连续失败到上限：暂停而不是无限重试，原因写进台账', async () => {
  const dir = t.dir + '-k';
  const client = makeClient({ search: fail(new AppError('NETWORK_ERROR', '连接被重置')) });
  const { d } = await makeDomain(dir, client);
  const accountId = await seedAccount(d);
  await d.addKeywords({ accountId, text: '保温杯' });
  await d.startCollection({ accountId, hours: 1, preset: 'off' });

  let last = null;
  for (let i = 0; i < 5; i += 1) last = await d.collectionTick({ accountId });
  equal(last.action, 'paused');
  equal(client.calls.search.length, 5, '连续 5 次失败后不再发请求');
  const job = d.jobView('collection', accountId);
  equal(job.status, JOB_STATUS.PAUSED);
  equal(job.pauseReason, JOB_PAUSE_REASON.RATE_LIMIT);
  assert(/连续 5 次请求失败/.test(job.message), job.message);
  equal(d.locks.get(accountId), null);
  const view = d.collectionView(accountId);
  equal(view.run.stats.failKinds.network, 5, '失败要按原因分桶，界面上能直接读到');
  await d.dispose();
});

await testAsync('D2 窗口关闭：采集被暂停（随窗口语义），原因写明是窗口', async () => {
  const dir = t.dir + '-l';
  const client = makeClient({ search: () => searchPage([item(1)]) });
  const { d } = await makeDomain(dir, client);
  const accountId = await seedAccount(d);
  await d.addKeywords({ accountId, text: '保温杯' });
  await d.startCollection({ accountId, hours: 1, preset: 'off' });

  const out = await d.suspendJobs();
  equal(out.paused, 1);
  const job = d.jobView('collection', accountId);
  equal(job.status, JOB_STATUS.PAUSED);
  equal(job.pauseReason, JOB_PAUSE_REASON.WINDOW);
  assert(/窗口已关闭/.test(job.pauseReasonText), job.pauseReasonText);
  equal(d.locks.get(accountId), null, '随窗口暂停也要真的放锁');
  await d.dispose();
});

await testAsync('S5 进程退出：采集收口成「已暂停（进程退出）」，重开可从断点继续', async () => {
  const dir = t.dir + '-m';
  const client = makeClient({ search: () => searchPage([item(1)]) });
  const { d } = await makeDomain(dir, client);
  const accountId = await seedAccount(d);
  await d.addKeywords({ accountId, text: '保温杯' });
  await d.startCollection({ accountId, hours: 1, preset: 'smart' });
  await d.collectionTick({ accountId });
  await d.dispose();

  const disk = await latest(dir, 'collection');
  equal(disk.status, 'paused');
  equal(disk.pauseReason, JOB_PAUSE_REASON.PROCESS_EXIT);
  assert(disk.cursor.plan.length === 1);

  const second = await makeDomain(dir, makeClient({ search: () => searchPage([item(2)]) }));
  const job = second.d.jobView('collection', accountId);
  equal(job.status, JOB_STATUS.PAUSED);
  assert(/第 2\/36 组/.test(job.resumeHint), '断点要能读回来：' + job.resumeHint);
  const r = await second.d.resumeCollection({ accountId });
  assert(r.ok, r.error && r.error.message);
  equal(r.value.run.groupIndex, 2, '恢复后仍在第 2 组');
  await second.d.dispose();
});

// ---------------------------------------------------------------------------
// D6：补上架 —— 积压可见且递减、未知不重发、到上限不再重试、停线即停
// ---------------------------------------------------------------------------
const seedBacklog = async (d, accountId, ids = [1, 2, 3]) => {
  const out = await d.catalog.addLocalMany(accountId, ids.map((id) => item(id)), { addedFrom: 'test' });
  equal(out.added.length, ids.length);
};

await testAsync('D6 没有积压不能开始补上架（不假装在跑）', async () => {
  const dir = t.dir + '-n';
  const client = makeClient();
  const { d } = await makeDomain(dir, client);
  const accountId = await seedAccount(d);
  const r = await d.startBacklog({ accountId });
  assert(!r.ok);
  equal(r.error.code, 'NO_BACKLOG');
  assert(/没有待上架的积压/.test(r.error.message), r.error.message);
  await d.dispose();
});

await testAsync('D6 拍一次：上架一件、积压递减、计数与台账同步', async () => {
  const dir = t.dir + '-o';
  const client = makeClient({ shelf: () => ok({ pickSuccess: true }) });
  const { d } = await makeDomain(dir, client);
  const accountId = await seedAccount(d);
  await seedBacklog(d, accountId, [1, 2, 3]);

  equal(d.backlogView(accountId).buckets.pending, 3);
  const r = await d.startBacklog({ accountId });
  assert(r.ok, r.error && r.error.message);
  equal(r.value.buckets.pending, 3);

  const out = await d.backlogTick({ accountId });
  equal(out.action, 'shelved');
  equal(out.pending, 2, '积压必须真的递减');
  equal(client.calls.shelf.length, 1, '一拍只发一次写请求');
  const view = d.backlogView(accountId);
  equal(view.buckets.pending, 2);
  equal(view.buckets.shelved, 1);
  equal(view.counters.done, 1);

  const job = d.jobView('backlog', accountId);
  equal(job.status, JOB_STATUS.RUNNING);
  equal(job.pendingCount, 2, '台账要记下还剩多少（界面与日志共用这一份）');
  assert(/还剩 2 件待上架/.test(job.cursorSummary), '游标摘要要说清还剩多少：' + job.cursorSummary);
  await d.dispose();
});

await testAsync('D6 积压清空后：进入低速轮询而不是疯狂重试', async () => {
  const dir = t.dir + '-p';
  const client = makeClient({ shelf: () => ok({ pickSuccess: true }) });
  const { d, timers } = await makeDomain(dir, client);
  const accountId = await seedAccount(d);
  await seedBacklog(d, accountId, [1]);
  await d.startBacklog({ accountId });
  await d.backlogTick({ accountId });
  timers.tasks.length = 0;

  const out = await d.backlogTick({ accountId });
  equal(out.action, 'empty');
  equal(out.waitMs, d.backlogIdlePollMs, '空积压按低速轮询间隔等待');
  equal(client.calls.shelf.length, 1, '空积压不得再发写请求');
  await d.dispose();
});

await testAsync('D6 结果未知：标成待确认，第二拍不再对同一条发写请求', async () => {
  const dir = t.dir + '-q';
  const client = makeClient({ shelf: () => ok({ pickSuccess: null }) });
  const { d } = await makeDomain(dir, client);
  const accountId = await seedAccount(d);
  await seedBacklog(d, accountId, [1]);
  await d.startBacklog({ accountId });

  const first = await d.backlogTick({ accountId });
  equal(first.action, 'awaiting_confirm');
  equal(d.backlogView(accountId).buckets.awaitingConfirm, 1);
  equal(d.backlogView(accountId).buckets.pending, 0, '未知的那条退出自动队列（不再当作正常积压）');

  const second = await d.backlogTick({ accountId });
  equal(second.action, 'empty');
  equal(client.calls.shelf.length, 1, '结果未知绝不自动重发写请求');
  await d.dispose();
});

await testAsync('D6 明确拒绝：累计到上限后不再重试同一条（三次封顶）', async () => {
  const dir = t.dir + '-r';
  const client = makeClient({ shelf: () => ok({ pickSuccess: false, errorMsg: '该商品不可推广' }) });
  const { d } = await makeDomain(dir, client);
  const accountId = await seedAccount(d);
  await seedBacklog(d, accountId, [1]);
  await d.startBacklog({ accountId });

  for (let i = 0; i < 3; i += 1) await d.backlogTick({ accountId });
  equal(client.calls.shelf.length, 3, '三次之后不再重试');
  const view = d.backlogView(accountId);
  equal(view.buckets.exhausted, 1, '到上限要单独可读');
  equal(view.counters.nonRetryable, 1);

  const after = await d.backlogTick({ accountId });
  equal(after.action, 'empty');
  equal(client.calls.shelf.length, 3, '封顶后不得再发写请求');
  await d.dispose();
});

await testAsync('D6 需手动授权：永久搁置、不计失败、界面能分别看到', async () => {
  const dir = t.dir + '-s';
  const client = makeClient({
    shelf: () => ok({
      pickSuccess: false, errorMsg: 'SUCCESS',
      data: { remindContent: '请先完成素材授权，授权后持续有效' },
    }),
  });
  const { d } = await makeDomain(dir, client);
  const accountId = await seedAccount(d);
  await seedBacklog(d, accountId, [1]);
  await d.startBacklog({ accountId });

  const out = await d.backlogTick({ accountId });
  equal(out.action, 'manual');
  const view = d.backlogView(accountId);
  equal(view.buckets.manual, 1);
  equal(view.counters.manual, 1);
  equal(view.buckets.pending, 0);
  const row = d.catalog.listLocal(accountId)[0];
  equal(row.authBlocked, 1, '本地库要标成待手动授权（用户能筛出来）');
  await d.dispose();
});

await testAsync('D6 停线：补上架过程中登录态失效 -> 停止并放锁，不再发写请求', async () => {
  const dir = t.dir + '-t';
  const client = makeClient({ shelf: fail(new AppError('SESSION_INVALID', '登录态已失效')) });
  const { d } = await makeDomain(dir, client);
  const accountId = await seedAccount(d);
  await seedBacklog(d, accountId, [1, 2]);
  await d.startBacklog({ accountId });

  const out = await d.backlogTick({ accountId });
  equal(out.action, 'stopped');
  equal(d.jobView('backlog', accountId).status, JOB_STATUS.STOPPED);
  equal(d.locks.get(accountId), null);
  const before = client.calls.shelf.length;
  await d.backlogTick({ accountId });
  equal(client.calls.shelf.length, before, '停线后不得再发写请求');
  await d.dispose();
});

await testAsync('D6 暂停/恢复：恢复前只读对账，积压数变了按当前积压继续', async () => {
  const dir = t.dir + '-u';
  const client = makeClient({ shelf: () => ok({ pickSuccess: true }) });
  const { d } = await makeDomain(dir, client);
  const accountId = await seedAccount(d);
  await seedBacklog(d, accountId, [1, 2, 3]);
  await d.startBacklog({ accountId });
  await d.backlogTick({ accountId });   // 上架 1 件，剩 2
  const paused = await d.pauseBacklog({ accountId, reason: '用户暂停补上架' });
  assert(paused.ok);
  equal(d.jobView('backlog', accountId).status, JOB_STATUS.PAUSED);
  equal(d.locks.get(accountId), null);

  // 暂停期间又采进一件新货：积压数从 2 变 3
  await seedBacklog(d, accountId, [9]);
  const probesBefore = client.calls.sysInfo;
  const r = await d.resumeBacklog({ accountId });
  assert(r.ok, r.error && r.error.message);
  equal(client.calls.sysInfo, probesBefore + 1, '恢复前只做一次只读探测');
  const job = d.jobView('backlog', accountId);
  assert(/积压数已变/.test(job.message) || /2 → 3/.test(job.message), '要如实说明积压数变了：' + job.message);
  equal(d.backlogView(accountId).buckets.pending, 3);
  await d.dispose();
});

await testAsync('D6 恢复前对账失败：保持暂停、零写请求', async () => {
  const dir = t.dir + '-v';
  const client = makeClient({ shelf: () => ok({ pickSuccess: true }) });
  const { d } = await makeDomain(dir, client);
  const accountId = await seedAccount(d);
  await seedBacklog(d, accountId, [1, 2]);
  await d.startBacklog({ accountId });
  await d.pauseBacklog({ accountId });

  d.clientFactory = () => makeClient({ sysInfo: fail(new AppError('NETWORK_ERROR', '连接被重置')) });
  const r = await d.resumeBacklog({ accountId });
  assert(!r.ok);
  equal(r.error.code, 'RECONCILE_BLOCKED');
  const job = d.jobView('backlog', accountId);
  equal(job.status, JOB_STATUS.PAUSED);
  equal(job.pauseReason, JOB_PAUSE_REASON.RECONCILE);
  equal(client.calls.shelf.length, 0);
  await d.dispose();
});

await testAsync('P2-6 补上架：stop 后 pause 被拒且台账仍 stopped，resume 也被拒', async () => {
  const dir = t.dir + '-p26';
  const { d } = await makeDomain(dir, makeClient());
  const accountId = await seedAccount(d);
  await seedBacklog(d, accountId, [1, 2, 3]);
  const started = await d.startBacklog({ accountId });
  assert(started.ok, JSON.stringify(started));
  const stopped = await d.stopBacklog({ accountId });
  assert(stopped.ok, JSON.stringify(stopped));
  const paused = await d.pauseBacklog({ accountId });
  assert(!paused.ok, 'stop 后 pause 必须失败');
  equal(paused.error.code, 'BACKLOG_NOT_RUNNING');
  const rec = await latest(dir, 'backlog');
  equal(rec.status, 'stopped', '台账不能被 pause 覆写回 paused');
  const resumed = await d.resumeBacklog({ accountId });
  assert(!resumed.ok, 'stop 后 resume 必须失败');
  equal(resumed.error.code, 'BACKLOG_NOT_RUNNING');
  await d.dispose();
});

await testAsync('P2-7 采集：stop 后 pause 被拒且台账仍 stopped', async () => {
  const dir = t.dir + '-p27col';
  const { d } = await makeDomain(dir, makeClient());
  const accountId = await seedAccount(d);
  await d.addKeywords({ accountId, text: '口红\t好评' });
  const started = await d.startCollection({ accountId, hours: 1, preset: 'off' });
  assert(started.ok, JSON.stringify(started));
  const stopped = await d.stopCollection({ accountId });
  assert(stopped.ok, JSON.stringify(stopped));
  const paused = await d.pauseCollection({ accountId });
  assert(!paused.ok, 'stop 后 pause 必须失败');
  equal(paused.error.code, 'COLLECTION_NOT_RUNNING');
  const rec = await latest(dir, 'collection');
  equal(rec.status, 'stopped', '台账不能被 pause 覆写回 paused');
  await d.dispose();
});

// ---------------------------------------------------------------------------
// E-race：暂停/停止时有一拍在飞，收尾不得把台账写回 running
// ---------------------------------------------------------------------------
await testAsync('E-race 采集：暂停时有一拍在飞，收尾后台账仍是 paused 且不再排拍', async () => {
  const dir = t.dir + '-race-col';
  let release; const gate = new Promise((r) => { release = r; });
  const client = makeClient();
  const baseSearch = client.searchItems;
  let gated = false;
  client.searchItems = async (payload) => {
    if (!gated) { gated = true; await gate; }
    return baseSearch(payload);
  };
  const { d, timers } = await makeDomain(dir, client, {});
  const accountId = await seedAccount(d);
  await d.addKeywords({ accountId, text: '口红' });
  const started = await d.startCollection({ accountId, hours: 1, preset: 'off' });
  assert(started.ok, JSON.stringify(started));

  const tickP = d.collectionTick({ accountId });
  for (let i = 0; i < 200 && !gated; i += 1) await new Promise((r) => setTimeout(r, 5));
  assert(gated, '没有制造出「有一拍在飞」的窗口');

  const paused = await d.pauseCollection({ accountId, reason: '用户暂停采集' });
  assert(paused.ok, JSON.stringify(paused));
  equal(paused.value.status, JOB_STATUS.PAUSED, '暂停接口必须如实返回 paused');
  const scheduledAfterPause = timers.tasks.length;

  release();
  let out; try { out = await tickP; } catch (e) { out = { action: 'threw:' + e.message }; }

  equal(d.jobView('collection', accountId).status, JOB_STATUS.PAUSED,
    '在途那一拍收尾把台账写回了 ' + d.jobView('collection', accountId).status
    + '（tickAction=' + out.action + '）');
  const rec = await latest(dir, 'collection');
  equal(rec.status, 'paused', '磁盘台账也被写回了 ' + rec.status);
  equal(timers.tasks.length, scheduledAfterPause, '暂停后仍在排下一拍定时器');
  await d.dispose();
});

await testAsync('E-race 采集：停止时有一拍在飞，收尾后台账仍是 stopped', async () => {
  const dir = t.dir + '-race-col-stop';
  let release; const gate = new Promise((r) => { release = r; });
  const client = makeClient();
  const baseSearch = client.searchItems;
  let gated = false;
  client.searchItems = async (payload) => {
    if (!gated) { gated = true; await gate; }
    return baseSearch(payload);
  };
  const { d, timers } = await makeDomain(dir, client, {});
  const accountId = await seedAccount(d);
  await d.addKeywords({ accountId, text: '口红' });
  await d.startCollection({ accountId, hours: 1, preset: 'off' });

  const tickP = d.collectionTick({ accountId });
  for (let i = 0; i < 200 && !gated; i += 1) await new Promise((r) => setTimeout(r, 5));
  assert(gated, '没有制造出「有一拍在飞」的窗口');

  const stopped = await d.stopCollection({ accountId });
  assert(stopped.ok, JSON.stringify(stopped));
  const scheduledAfterStop = timers.tasks.length;

  release();
  let out; try { out = await tickP; } catch (e) { out = { action: 'threw:' + e.message }; }

  equal(d.jobView('collection', accountId).status, JOB_STATUS.STOPPED,
    '在途那一拍收尾把停止的终态降级成了 ' + d.jobView('collection', accountId).status
    + '（tickAction=' + out.action + '）');
  const rec = await latest(dir, 'collection');
  equal(rec.status, 'stopped', '磁盘台账被降级成了 ' + rec.status);
  equal(timers.tasks.length, scheduledAfterStop, '停止后仍在排下一拍定时器');
  await d.dispose();
});

// ---------------------------------------------------------------------------
// E-race backlog：暂停/停止时有一拍在飞，收尾不得把台账写回 running
// ---------------------------------------------------------------------------
const makeGatedClient = () => {
  let release; let gated = false;
  const gate = new Promise((r) => { release = r; });
  const client = makeClient();
  const base = client.saveShelfItem;
  client.saveShelfItem = async (payload) => {
    if (!gated) { gated = true; await gate; }
    return base(payload);
  };
  return { client, release: () => release(), isGated: () => gated };
};

await testAsync('E-race 补上架：暂停时有一拍在飞，收尾后台账仍是 paused 且不再排拍', async () => {
  const dir = t.dir + '-race-bl';
  const { client, release, isGated } = makeGatedClient();
  const { d, timers } = await makeDomain(dir, client, {});
  const accountId = await seedAccount(d);
  // 直接落本地库的「待上货架」行：importIds 要过平台校验，这里只需积压池非空。
  for (const id of [1, 2, 3]) {
    await d.catalog.addLocal(accountId, { relItemId: String(id), distributeItemId: 'd' + id, title: '商品' + id, soldCountThirtyDays: '9' }, { shelved: false, addedFrom: 'seed' });
  }
  const started = await d.startBacklog({ accountId });
  assert(started.ok, JSON.stringify(started));

  const tickP = d.backlogTick({ accountId });
  for (let i = 0; i < 200 && !isGated(); i += 1) await new Promise((r) => setTimeout(r, 5));
  assert(isGated(), '没有制造出「有一拍在飞」的窗口');

  const paused = await d.pauseBacklog({ accountId, reason: '用户暂停补上架' });
  assert(paused.ok, JSON.stringify(paused));
  equal(paused.value.status, JOB_STATUS.PAUSED, '暂停接口必须如实返回 paused');
  const scheduledAfterPause = timers.tasks.length;

  release();
  let out; try { out = await tickP; } catch (e) { out = { action: 'threw:' + e.message }; }

  equal(d.jobView('backlog', accountId).status, JOB_STATUS.PAUSED,
    '在途那一拍收尾把台账写回了 ' + d.jobView('backlog', accountId).status
    + '（tickAction=' + out.action + '）');
  const rec = await latest(dir, 'backlog');
  equal(rec.status, 'paused', '磁盘台账也被写回了 ' + rec.status);
  equal(timers.tasks.length, scheduledAfterPause, '暂停后仍在排下一拍定时器');
  await d.dispose();
});

await testAsync('E-race 补上架：停止时有一拍在飞，收尾后台账仍是 stopped', async () => {
  const dir = t.dir + '-race-bl-stop';
  const { client, release, isGated } = makeGatedClient();
  const { d, timers } = await makeDomain(dir, client, {});
  const accountId = await seedAccount(d);
  for (const id of [1, 2, 3]) {
    await d.catalog.addLocal(accountId, { relItemId: String(id), distributeItemId: 'd' + id, title: '商品' + id, soldCountThirtyDays: '9' }, { shelved: false, addedFrom: 'seed' });
  }
  await d.startBacklog({ accountId });

  const tickP = d.backlogTick({ accountId });
  for (let i = 0; i < 200 && !isGated(); i += 1) await new Promise((r) => setTimeout(r, 5));
  assert(isGated(), '没有制造出「有一拍在飞」的窗口');

  const stopped = await d.stopBacklog({ accountId });
  assert(stopped.ok, JSON.stringify(stopped));
  const scheduledAfterStop = timers.tasks.length;

  release();
  let out; try { out = await tickP; } catch (e) { out = { action: 'threw:' + e.message }; }

  equal(d.jobView('backlog', accountId).status, JOB_STATUS.STOPPED,
    '在途那一拍收尾把停止终态降级成了 ' + d.jobView('backlog', accountId).status
    + '（tickAction=' + out.action + '）');
  const rec = await latest(dir, 'backlog');
  equal(rec.status, 'stopped', '磁盘台账被降级成了 ' + rec.status);
  equal(timers.tasks.length, scheduledAfterStop, '停止后仍在排下一拍定时器');
  await d.dispose();
});

// ---------------------------------------------------------------------------
// P0-10 恢复对账判定 STOP：内存条目必须落终态，否则视图仍「已暂停」、按钮转向「继续」，
// 任务再也起不来（台账已 stopped，内存却还是 paused）。
// ---------------------------------------------------------------------------
await testAsync('P0-10 补上架 resume 遇 STOP：内存条目转 stopped，可直接重新开始', async () => {
  const dir = t.dir + '-p010b';
  const client = makeClient({ shelf: () => ok({ pickSuccess: true }) });
  const { d } = await makeDomain(dir, client);
  const accountId = await seedAccount(d);
  await seedBacklog(d, accountId, [1]);
  await d.startBacklog({ accountId });
  await d.backlogTick({ accountId });
  await d.pauseBacklog({ accountId });
  const resumed = await d.resumeBacklog({ accountId });
  assert(!resumed.ok, '积压为 0 时 resume 应判 STOP');
  equal(d.backlogs.get(accountId).status, 'stopped', '内存条目必须转 stopped，不能停在 paused');
  const restarted = await d.startBacklog({ accountId });
  assert(!/暂停中/.test(String(restarted.error?.message || '')), '重开不能被内存里的旧 paused 挡住：' + (restarted.error?.message || 'ok'));
  await d.dispose();
});

await testAsync('P0-10 备货 resume 遇 STOP：内存条目转 stopped，可直接重新开始', async () => {
  const dir = t.dir + '-p010s';
  const client = makeClient({ search: () => searchPage([item(1)]), shelf: () => ok({ pickSuccess: true }) });
  const { d } = await makeDomain(dir, client);
  const accountId = await seedAccount(d);
  const started = await d.services.stock.startStock({ accountId, keyword: '保温杯', need: 1 });
  assert(started.ok, started.error && started.error.message);
  await d.services.stock.stockTick({ accountId });
  const paused = await d.services.stock.pauseStock({ accountId, reason: '用户暂停备货' });
  assert(paused.ok, paused.error && paused.error.message);
  const resumed = await d.services.stock.resumeStock({ accountId });
  assert(!resumed.ok, '已备够时 resume 应判 STOP');
  equal(d.stocks.get(accountId).status, 'stopped', '内存条目必须转 stopped，不能停在 paused');
  const restarted = await d.services.stock.startStock({ accountId, keyword: '保温杯', need: 1 });
  assert(restarted.ok, '重开不能被内存里的旧 paused 挡住：' + (restarted.error?.message || ''));
  await d.dispose();
});

// ---------------------------------------------------------------------------
// P1-22 在途暂停：pause 立即返回但不放锁，锁由在途 tick 的 finally 收口。
// ---------------------------------------------------------------------------
const gateOn = (client, method) => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const orig = client[method].bind(client);
  client[method] = async (payload) => { await gate; return orig(payload); };
  return () => release();
};

await testAsync('P1-22 采集在途暂停：锁延后到 tick finally，收尾后释放', async () => {
  const dir = t.dir + '-p122c';
  const client = makeClient({ search: () => searchPage([item(1)]) });
  const { d } = await makeDomain(dir, client);
  const accountId = await seedAccount(d);
  await d.addKeywords({ accountId, text: '保温杯' });
  await d.startCollection({ accountId, hours: 1, preset: 'off' });
  const open = gateOn(client, 'searchItems');
  const tickP = d.collectionTick({ accountId });
  const paused = await d.pauseCollection({ accountId, reason: '在途暂停' });
  assert(paused.ok, paused.error && paused.error.message);
  assert(d.locks.get(accountId) !== null, '在途 tick 未收尾前不得放锁');
  open();
  await tickP;
  equal(d.locks.get(accountId), null, 'tick finally 必须收口释放');
  await d.dispose();
});

await testAsync('P1-22 补上架在途暂停：锁延后到 tick finally，收尾后释放', async () => {
  const dir = t.dir + '-p122b';
  const client = makeClient({ shelf: () => ok({ pickSuccess: true }) });
  const { d } = await makeDomain(dir, client);
  const accountId = await seedAccount(d);
  await seedBacklog(d, accountId, [1]);
  await d.startBacklog({ accountId });
  const open = gateOn(client, 'saveShelfItem');
  const tickP = d.backlogTick({ accountId });
  const paused = await d.pauseBacklog({ accountId, reason: '在途暂停' });
  assert(paused.ok, paused.error && paused.error.message);
  assert(d.locks.get(accountId) !== null, '在途 tick 未收尾前不得放锁');
  open();
  await tickP;
  equal(d.locks.get(accountId), null, 'tick finally 必须收口释放');
  await d.dispose();
});

await testAsync('P1-22 备货在途暂停：锁延后到 tick finally，收尾后释放', async () => {
  const dir = t.dir + '-p122s';
  const client = makeClient({ search: () => searchPage([item(1)]), shelf: () => ok({ pickSuccess: true }) });
  const { d } = await makeDomain(dir, client);
  const accountId = await seedAccount(d);
  await d.services.stock.startStock({ accountId, keyword: '保温杯', need: 3 });
  const open = gateOn(client, 'searchItems');
  const tickP = d.services.stock.stockTick({ accountId });
  const paused = await d.services.stock.pauseStock({ accountId, reason: '在途暂停' });
  assert(paused.ok, paused.error && paused.error.message);
  assert(d.locks.get(accountId) !== null, '在途 tick 未收尾前不得放锁');
  open();
  await tickP;
  equal(d.locks.get(accountId), null, 'tick finally 必须收口释放');
  await d.dispose();
});

await testAsync('P1-22 旧 tick 收尾前句柄已被替换：不写台账、不排下一拍', async () => {
  const dir = t.dir + '-p122h';
  const client = makeClient({ search: () => searchPage([item(1)]), shelf: () => ok({ pickSuccess: true }) });
  const { d } = await makeDomain(dir, client);
  const accountId = await seedAccount(d);
  await d.services.stock.startStock({ accountId, keyword: '旧词', need: 3 });
  const open = gateOn(client, 'searchItems');
  const staleTick = d.services.stock.stockTick({ accountId });
  const stopped = await d.services.stock.stopStock({ accountId, reason: '换任务' });
  assert(stopped.ok, stopped.error && stopped.error.message);
  // 在途 stop 会延后放锁；此时同账号不可能再 start（ACCOUNT_BUSY）。条目被替换
  // 只能来自 dispose / 外部重载这类路径，这里直接模拟：句柄已不是 Map 里的当前条目。
  d.stocks.set(accountId, { ...d.stocks.get(accountId), status: 'running', message: '新任务', released: true, busy: false });
  let writes = 0;
  const origSyncCursor = d.jobsRuntime.syncCursor;
  d.jobsRuntime.syncCursor = (...args) => { writes += 1; return origSyncCursor(...args); };
  open();
  await staleTick;
  equal(writes, 0, '旧 tick 收尾不得再写台账（句柄已不是当前条目）');
  equal(d.stocks.get(accountId).message, '新任务', '旧 tick 不得改写当前条目的消息');
  await d.dispose();
});

// ---------------------------------------------------------------------------
// P1-23 启动/恢复的持久化失败必须原子回滚内存 Map，不留幽灵 RUNNING。
// ---------------------------------------------------------------------------
const failSync = (d) => {
  const orig = d.jobsRuntime.sync;
  d.jobsRuntime.sync = async () => { throw new Error('持久化失败（测试注入）'); };
  return () => { d.jobsRuntime.sync = orig; };
};

await testAsync('P1-23 采集 start 持久化失败：内存不留幽灵 RUNNING', async () => {
  const dir = t.dir + '-p123c1';
  const { d } = await makeDomain(dir, makeClient());
  const accountId = await seedAccount(d);
  await d.addKeywords({ accountId, text: '保温杯' });
  const restore = failSync(d);
  const r = await d.startCollection({ accountId, hours: 1, preset: 'off' });
  restore();
  assert(!r.ok);
  equal(d.collections.get(accountId), undefined, '启动失败必须回滚 Map 条目');
  await d.dispose();
});

await testAsync('P1-23 补上架 start 持久化失败：内存不留幽灵 RUNNING', async () => {
  const dir = t.dir + '-p123b1';
  const { d } = await makeDomain(dir, makeClient());
  const accountId = await seedAccount(d);
  await seedBacklog(d, accountId, [1]);
  const restore = failSync(d);
  const r = await d.startBacklog({ accountId });
  restore();
  assert(!r.ok);
  equal(d.backlogs.get(accountId), undefined, '启动失败必须回滚 Map 条目');
  await d.dispose();
});

await testAsync('P1-23 备货 start 持久化失败：内存不留幽灵 RUNNING', async () => {
  const dir = t.dir + '-p123s1';
  const { d } = await makeDomain(dir, makeClient());
  const accountId = await seedAccount(d);
  const restore = failSync(d);
  const r = await d.services.stock.startStock({ accountId, keyword: '保温杯', need: 1 });
  restore();
  assert(!r.ok);
  equal(d.stocks.get(accountId), undefined, '启动失败必须回滚 Map 条目');
  await d.dispose();
});

await testAsync('P1-23 采集 resume 持久化失败：还原暂停条目', async () => {
  const dir = t.dir + '-p123c2';
  const { d } = await makeDomain(dir, makeClient({ search: () => searchPage([item(1)]) }));
  const accountId = await seedAccount(d);
  await d.addKeywords({ accountId, text: '保温杯' });
  await d.startCollection({ accountId, hours: 1, preset: 'off' });
  await d.pauseCollection({ accountId });
  const restore = failSync(d);
  const r = await d.resumeCollection({ accountId });
  restore();
  assert(!r.ok);
  equal(d.collections.get(accountId).run.status, 'paused', '恢复失败必须还原暂停条目');
  await d.dispose();
});

await testAsync('P1-23 补上架 resume 持久化失败：还原暂停条目', async () => {
  const dir = t.dir + '-p123b2';
  const { d } = await makeDomain(dir, makeClient({ shelf: () => ok({ pickSuccess: true }) }));
  const accountId = await seedAccount(d);
  await seedBacklog(d, accountId, [1, 2]);
  await d.startBacklog({ accountId });
  await d.pauseBacklog({ accountId });
  const restore = failSync(d);
  const r = await d.resumeBacklog({ accountId });
  restore();
  assert(!r.ok);
  equal(d.backlogs.get(accountId).status, 'paused', '恢复失败必须还原暂停条目');
  await d.dispose();
});

await testAsync('P1-23 备货 resume 持久化失败：还原暂停条目', async () => {
  const dir = t.dir + '-p123s2';
  const { d } = await makeDomain(dir, makeClient({ search: () => searchPage([item(1)]), shelf: () => ok({ pickSuccess: true }) }));
  const accountId = await seedAccount(d);
  await d.services.stock.startStock({ accountId, keyword: '保温杯', need: 5 });
  await d.services.stock.pauseStock({ accountId, reason: '用户暂停备货' });
  const restore = failSync(d);
  const r = await d.services.stock.resumeStock({ accountId });
  restore();
  assert(!r.ok);
  equal(d.stocks.get(accountId).status, 'paused', '恢复失败必须还原暂停条目');
  await d.dispose();
});

await testAsync('P2-6 采集空扫换词：绕回整圈也计白扫并递进退避（30s→60s）', async () => {
  const dir = t.dir + '-p26w';
  const client = makeClient({ search: () => searchPage([]) });
  const { d } = await makeDomain(dir, client);
  const accountId = await seedAccount(d);
  await d.addKeywords({ accountId, text: '保温杯' });
  await d.startCollection({ accountId, hours: 1, preset: 'off' });
  const waits = [];
  for (let i = 0; i < 20 && waits.length < 2; i += 1) {
    const out = await d.collectionTick({ accountId });
    if (out && (out.action === 'switch_keyword_empty' || out.action === 'switch_keyword_zero')) waits.push(out.waitMs);
  }
  equal(waits.length, 2, '两个整圈都应触发换词');
  assert(waits[0] >= 30000, '整圈白扫至少要退避 30 秒（原先零数据分支用 keywordSwitchMs，可能为 0）：' + waits[0]);
  assert(waits[1] > waits[0], '第二次整圈白扫必须递进加大退避：' + waits.join(' → '));
  await d.dispose();
});

summary();
t.cleanup();
