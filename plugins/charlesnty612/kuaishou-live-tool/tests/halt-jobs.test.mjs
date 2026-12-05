// 账号停线收口：登录态失效（自动）与手动停止共用同一族动作。
//
// 这里守的是「两类入口只差 markExpired」这条不变量：
//   - 失效：账号标 expired、七类任务全部收口成 stopped、停止码是 session_invalid；
//   - 手动停：不碰账号状态、停止码是 manual/user，绝不冒充「登录态已失效」。
// 任何一类漏停（尤其弹幕监听与定时场控）都会让进程在失效后继续撞平台。
import { JobLedger } from '../miniapp/node/lib/job-ledger.mjs';
import { createHaltAccountJobs } from '../miniapp/node/lib/shared/halt-jobs.mjs';
import { JOB_STATUS, JOB_KINDS } from '../miniapp/node/lib/jobs.mjs';
import { STOP_REASON } from '../miniapp/node/lib/rotation.mjs';
import { COLLECTION_STOP } from '../miniapp/node/lib/collection.mjs';
import { testAsync, assert, equal, summary } from './_harness.mjs';

// 内存台账：只实现 JobLedger 用到的那三个方法，落盘细节不是本用例的对象。
const memoryStore = () => {
  const rows = [];
  return {
    rows,
    async load() { return { records: rows.slice() }; },
    async put(record) { rows.push(record); },
    async compact(list) { rows.length = 0; rows.push(...list); },
  };
};

const newLedger = () => new JobLedger({ store: memoryStore(), now: () => 1000, runtimeId: 'rt-test' });

const makeDeps = (over = {}) => {
  const calls = { rotationStop: [], cleared: [], released: [], emitted: [], expired: [], offline: [], aborts: 0 };
  const aborts = new Map();
  const rotations = new Map();
  const danmakuPollers = new Map();
  const fieldControls = new Map();
  const jobs = over.jobs || newLedger();
  const deps = {
    now: () => 2000,
    aborts,
    rotations,
    danmakuPollers,
    fieldControls,
    rotationEntry: (id) => rotations.get(String(id)) || null,
    jobsRuntime: {
      clear(entry) { calls.cleared.push(entry.tag || 'entry'); return true; },
      release(ref) { calls.released.push(ref.taskId); return true; },
    },
    jobs,
    logger: { warn(kind) { calls.offline.push('warn:' + kind); } },
    stopCollectionOffline: async (id, msg, code) => { calls.offline.push(['collection', code, msg]); },
    stopBacklogOffline: async (id, msg, code) => { calls.offline.push(['backlog', code, msg]); },
    stopRebatchOffline: async (id, msg, why) => { calls.offline.push(['rebatch', why, msg]); },
    stopStockOffline: async (id, msg, why) => { calls.offline.push(['stock', why, msg]); },
    danmakuView: () => ({ kind: 'danmaku' }),
    fieldControlView: () => ({ kind: 'field_control' }),
    rotationView: () => ({ kind: 'rotation' }),
    emit: (...args) => { calls.emitted.push(args[0]); },
    expire: (id, payload) => { calls.expired.push({ id, ...payload }); },
    ...over.deps,
  };
  return { deps, calls, rotations, danmakuPollers, fieldControls, aborts, jobs };
};

const fakeRotation = () => ({
  tag: 'rotation',
  taskId: 'r-1',
  record: {},
  released: false,
  stoppedWith: null,
  rotation: {
    stop(code, text) { this.code = code; this.text = text; },
    cursor() { return { queue: [7], idx: 0 }; },
  },
});

const fakeDanmaku = () => ({
  tag: 'danmaku',
  taskId: 'f-1',
  record: {},
  released: false,
  running: true,
  hasTimer: true,
  poller: { stopped: false, stop() { this.stopped = true; } },
  job: { cursor: { liveStreamId: '9001', seenCount: 5, streak: 2, recentIds: [11, 12] } },
});

const fakeFieldControl = () => ({
  tag: 'field_control',
  taskId: 'f-2',
  record: {},
  released: false,
  running: true,
  hasTimer: true,
  ctrl: { cursor: { round: 1, sent: 3 } },
});

const prepare = () => {
  const ctx = makeDeps();
  const rot = fakeRotation();
  const dm = fakeDanmaku();
  const fc = fakeFieldControl();
  ctx.rotations.set('a', rot);
  ctx.danmakuPollers.set('a', dm);
  ctx.fieldControls.set('a', fc);
  ctx.aborts.set('a', new Set([() => { ctx.calls.aborts += 1; }]));
  const halt = createHaltAccountJobs(ctx.deps);
  return { ...ctx, rot, dm, fc, halt };
};

await testAsync('失效停线：七类全部收口，弹幕/场控真的被摘掉，台账不留 running', async () => {
  const { halt, calls, jobs, rotations, danmakuPollers, fieldControls, dm, fc, rot } = prepare();
  await halt('a', { reason: '登录态已失效', stopJobReason: '登录态已失效，', markExpired: true });

  equal(calls.expired.length, 1, '失效入口必须先把账号标成 expired');
  equal(calls.expired[0].reason, '登录态已失效');
  equal(calls.aborts, 1, '在途请求必须被中止');
  equal(rot.rotation.code, STOP_REASON.SESSION_INVALID, '轮换要用失效原因停');

  // 弹幕：置位 + 停轮询 + 摘定时器 + 出 Map + 台账终态
  equal(dm.running, false, '弹幕 entry 必须置为非运行');
  equal(dm.poller.stopped, true, '弹幕 poller 必须被停止（否则还会再跑一拍）');
  assert(calls.cleared.includes('danmaku'), '弹幕定时器没摘');
  assert(!danmakuPollers.has('a'), '弹幕 entry 仍留在 Map 里');
  equal(jobs.view(JOB_KINDS.danmaku.kind, 'a').status, JOB_STATUS.STOPPED, '弹幕台账没写终态');
  equal(jobs.view(JOB_KINDS.danmaku.kind, 'a').cursor.recentIds, [11, 12], '弹幕游标必须保留 recentIds');

  // 场控：同上
  equal(fc.running, false, '场控 entry 必须置为非运行');
  assert(calls.cleared.includes('field_control'), '场控定时器没摘');
  assert(!fieldControls.has('a'), '场控 entry 仍留在 Map 里');
  equal(jobs.view(JOB_KINDS.field_control.kind, 'a').status, JOB_STATUS.STOPPED, '场控台账没写终态');

  // 轮换：release 不写台账，必须显式 stop（否则残留 running）
  equal(jobs.view(JOB_KINDS.rotation.kind, 'a').status, JOB_STATUS.STOPPED, '轮换台账残留 running');
  assert(rotations.has('a'), '轮换 entry 不该在这里删（状态机自己收尾）');
  equal(rot.released, true, '轮换占位没释放');

  // 四类离线任务：失效口径
  const byKind = Object.fromEntries(calls.offline.filter(Array.isArray).map((x) => [x[0], x]));
  equal(byKind.collection[1], COLLECTION_STOP.SESSION_INVALID, '采集停止码应是失效');
  equal(byKind.rebatch[1], 'session', '换车停止原因应是 session');
  equal(byKind.stock[1], 'session', '备货停止原因应是 session');
  assert(calls.emitted.includes('danmaku') && calls.emitted.includes('fieldControl'), '停线后要推视图');
});

await testAsync('手动停线：不改账号状态，停止码是 manual/user，不冒充登录失效', async () => {
  const { halt, calls, jobs, rot } = prepare();
  await halt('a', { reason: '手动停止', stopJobReason: '手动停止，', markExpired: false });

  equal(calls.expired.length, 0, '手动停不得把账号标成 expired');
  equal(rot.rotation.code, STOP_REASON.MANUAL, '手动停要用手动原因');
  const byKind = Object.fromEntries(calls.offline.filter(Array.isArray).map((x) => [x[0], x]));
  equal(byKind.collection[1], COLLECTION_STOP.MANUAL, '手动停不能写失效码');
  equal(byKind.backlog[1], COLLECTION_STOP.MANUAL, '手动停不能写失效码');
  equal(byKind.rebatch[1], 'user', '换车停止原因应是 user');
  equal(byKind.stock[1], 'user', '备货停止原因应是 user');
  equal(jobs.view(JOB_KINDS.rotation.kind, 'a').status, JOB_STATUS.STOPPED, '手动停也是终态');
});

await testAsync('单个分支出错不阻塞其它停线，也不把异常抛给调用方', async () => {
  const ctx = makeDeps();
  ctx.rotations.set('a', fakeRotation());
  ctx.danmakuPollers.set('a', fakeDanmaku());
  ctx.fieldControls.set('a', fakeFieldControl());
  const halted = [];
  ctx.deps.stopCollectionOffline = async () => { throw new Error('模拟采集停线失败'); };
  ctx.deps.stopStockOffline = async () => { halted.push('stock'); };
  await createHaltAccountJobs(ctx.deps)('a', { reason: 'r', stopJobReason: 'r，' });
  equal(halted, ['stock'], '前一个分支抛错后，后面的分支仍要执行');
  assert(ctx.calls.offline.includes('warn:collection_stop_offline_failed'), '失败要留一条可读告警');
});

await testAsync('占位只释放一次：重复停线不会二次释放锁', async () => {
  const ctx = makeDeps();
  ctx.rotations.set('a', fakeRotation());
  const halt = createHaltAccountJobs(ctx.deps);
  await halt('a', { reason: 'r', stopJobReason: 'r，' });
  const first = ctx.calls.released.filter((t) => t === 'r-1').length;
  await halt('a', { reason: 'r', stopJobReason: 'r，' });
  equal(first, 1);
  equal(ctx.calls.released.filter((t) => t === 'r-1').length, 1, '第二次停线不得重复释放');
});

await testAsync('轮换停线抛错：其余六类仍被收口，只记一条告警', async () => {
  const ctx = makeDeps();
  const rot = fakeRotation();
  rot.rotation.stop = () => { throw new Error('模拟轮换停线失败'); };
  ctx.rotations.set('a', rot);
  ctx.danmakuPollers.set('a', fakeDanmaku());
  ctx.fieldControls.set('a', fakeFieldControl());

  await createHaltAccountJobs(ctx.deps)('a', { reason: 'r', stopJobReason: 'r，' });

  const offline = ctx.calls.offline.filter(Array.isArray).map((x) => x[0]);
  equal(offline, ['collection', 'backlog', 'rebatch', 'stock'], '轮换抛错后四类离线任务没停完');
  assert(!ctx.danmakuPollers.has('a'), '轮换抛错后弹幕监听没停');
  assert(!ctx.fieldControls.has('a'), '轮换抛错后定时场控没停');
  assert(ctx.calls.offline.includes('warn:rotation_stop_offline_failed'), '轮换失败没留告警');
});

summary();
