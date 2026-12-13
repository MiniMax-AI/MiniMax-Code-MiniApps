// 退出编排：dispose 只把「真的在跑」的任务写成 process_exit 暂停。
//
// 守两件事：
//   - 用户手动暂停（user）或对账暂停（reconcile）的原因，是重开界面后唯一的线索，
//     不能被进程退出覆盖；
//   - 弹幕监听的游标必须整份沿用 entry.job.cursor，手拼会丢掉 recentIds
//     （重启预热靠它跳过旧弹幕，丢了就会重复回复）。
import { JobLedger } from '../miniapp/node/lib/job-ledger.mjs';
import { createLifecycleService } from '../miniapp/node/lib/services/lifecycle.mjs';
import { JOB_STATUS, JOB_PAUSE_REASON } from '../miniapp/node/lib/jobs.mjs';
import { COLLECTION_STATUS } from '../miniapp/node/lib/collection.mjs';
import { testAsync, assert, equal, summary } from './_harness.mjs';

const memoryStore = () => {
  const rows = [];
  return {
    rows,
    async load() { return { records: rows.slice() }; },
    async put(record) { rows.push(record); },
    async compact(list) { rows.length = 0; rows.push(...list); },
  };
};

const makeService = async (seed) => {
  const store = memoryStore();
  const jobs = new JobLedger({ store, now: () => 1000, runtimeId: 'rt-test' });
  const deps = {
    backendOpener: { dispose: async () => {} },
    authorizer: { cancel: () => {} },
    jobsRuntime: {
      clear: () => true,
      release: () => true,
      pause: (kind, accountId, patch) => jobs.pause(kind, accountId, patch),
    },
    jobs,
    logger: { warn() {} },
    rotations: new Map(), collections: new Map(), backlogs: new Map(), rebatches: new Map(),
    stocks: new Map(), danmakuPollers: new Map(), fieldControls: new Map(),
    commentSenders: new Map(), aborts: new Map(),
    unregisterNotifier: () => {},
    getPersistQueue: async () => {},
  };
  for (const rec of seed) await jobs.upsert(rec);
  return { service: createLifecycleService(deps), jobs, deps };
};

// 内存里的采集条目：status 就是「在不在跑」的判据，run.stop/cursor 只是可调用的出口。
const collectionEntry = (status) => ({
  released: true, taskId: 'c-' + status, record: {},
  run: { status, stop() { this.status = 'stopped'; }, cursor() { return { round: 1 }; } },
  meta: { preset: 'standard', hours: 2 },
});

await testAsync('P1-1 已手动暂停的采集任务：dispose 后仍是 user 原因，不被 process_exit 覆盖', async () => {
  const { service, jobs, deps } = await makeService([
    { kind: 'collection', accountId: 'a', status: JOB_STATUS.PAUSED, pauseReason: JOB_PAUSE_REASON.USER },
  ]);
  // 条目仍在内存里（用户暂停后进程未退出）：退出时只该摘定时器与句柄，不重写台账。
  deps.collections.set('a', collectionEntry(COLLECTION_STATUS.PAUSED));
  equal(jobs.view('collection', 'a').pauseReason, JOB_PAUSE_REASON.USER, '前置：应已按用户原因暂停');

  await service.dispose();

  const rec = jobs.view('collection', 'a');
  equal(rec.status, JOB_STATUS.PAUSED);
  equal(rec.pauseReason, JOB_PAUSE_REASON.USER, '用户暂停原因被进程退出覆盖了');
});

await testAsync('P1-1 运行中的采集任务：dispose 后变成 process_exit 暂停', async () => {
  const { service, jobs, deps } = await makeService([
    { kind: 'collection', accountId: 'b', status: JOB_STATUS.RUNNING },
  ]);
  deps.collections.set('b', collectionEntry(COLLECTION_STATUS.RUNNING));

  await service.dispose();

  const rec = jobs.view('collection', 'b');
  equal(rec.status, JOB_STATUS.PAUSED);
  equal(rec.pauseReason, JOB_PAUSE_REASON.PROCESS_EXIT);
});

await testAsync('P1-1 弹幕监听：dispose 落盘的游标保留 recentIds 与真实 seenCount', async () => {
  const store = memoryStore();
  const jobs = new JobLedger({ store, now: () => 1000, runtimeId: 'rt-test' });
  const jobsRuntime = {
    clear: () => true,
    release: () => true,
    pause: (kind, accountId, patch) => jobs.pause(kind, accountId, patch),
  };
  const danmakuPollers = new Map();
  const cursor = { liveStreamId: '9001', seenCount: 7, streak: 3, newCount: 42, recentIds: [11, 12, 13] };
  danmakuPollers.set('a', {
    running: true, released: true, taskId: 'f-1', record: {},
    poller: { stopped: false, stop() { this.stopped = true; } },
    job: { cursor },
  });
  const service = createLifecycleService({
    backendOpener: { dispose: async () => {} }, authorizer: { cancel: () => {} },
    jobsRuntime, jobs, logger: { warn() {} },
    rotations: new Map(), collections: new Map(), backlogs: new Map(), rebatches: new Map(),
    stocks: new Map(), danmakuPollers, fieldControls: new Map(),
    commentSenders: new Map(), aborts: new Map(),
    unregisterNotifier: () => {}, getPersistQueue: async () => {},
  });

  await service.dispose();

  const rec = jobs.view('danmaku', 'a');
  equal(rec.status, JOB_STATUS.PAUSED);
  equal(rec.pauseReason, JOB_PAUSE_REASON.PROCESS_EXIT);
  equal(rec.cursor.recentIds, [11, 12, 13], '游标丢了 recentIds（重启会重复回复旧弹幕）');
  equal(rec.cursor.seenCount, 7, 'seenCount 被写成了别的计数');
  equal(rec.cursor.streak, 3, 'streak 丢了');
  equal(danmakuPollers.size, 0, '弹幕 entry 没清掉');
});

await testAsync('P1-1 已手动暂停、尚未做完的换车：dispose 不覆写 message 与 cursor', async () => {
  const ledgerCursor = { phase: 'paused', added: [101], evicted: [201] };
  const { service, jobs, deps } = await makeService([
    {
      kind: 'rebatch', accountId: 'a', status: JOB_STATUS.PAUSED, pauseReason: JOB_PAUSE_REASON.USER,
      message: '用户点了暂停', cursor: ledgerCursor,
    },
  ]);
  // done=false：这是关键——按「!entry.done」判据它看着像"还在跑"，
  // 只有 PAUSED 守卫能挡住进程退出把它改写成 process_exit。
  deps.rebatches.set('a', {
    done: false, released: true, taskId: 'b-1', record: {},
    cursor: { phase: 'running', added: [999], evicted: [] },
  });

  await service.dispose();

  const rec = jobs.view('rebatch', 'a');
  equal(rec.status, JOB_STATUS.PAUSED);
  equal(rec.pauseReason, JOB_PAUSE_REASON.USER, '用户暂停原因被进程退出覆盖了');
  equal(rec.message, '用户点了暂停', '暂停提示被进程退出覆盖了');
  equal(rec.cursor.added, [101], '游标被进程退出写成了运行态现场');
});

summary();
