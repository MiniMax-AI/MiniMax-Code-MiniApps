// 基座不变量看守：两条口径必须真的由基座守住，不能只是换个地方写。
//   1) 同一账号同一时刻只有一个长驻任务；
//   2) 暂停原因与游标一起落盘，恢复时能从游标继续。
import path from 'node:path';
import { createClock } from '../miniapp/node/lib/ports/clock.mjs';
import { createEvents } from '../miniapp/node/lib/ports/events.mjs';
import { createJobsRuntime } from '../miniapp/node/lib/jobs-runtime.mjs';
import { AccountLocks } from '../miniapp/node/lib/lock.mjs';
import { JobLedger } from '../miniapp/node/lib/job-ledger.mjs';
import { JobStore } from '../miniapp/node/lib/job-store.mjs';
import { JOB_KINDS, JOB_STATUS, JOB_PAUSE_REASON } from '../miniapp/node/lib/jobs.mjs';
import { test, testAsync, assert, equal, tempDir, fakeClock, summary } from './_harness.mjs';

const t = tempDir('ks-jobs-runtime-');

function makeRuntime(dir, { clockNow = fakeClock().now, timers = null } = {}) {
  const emitted = [];
  const state = { tasks: [], accounts: [], sessionInvalid: {}, bootCount: 0 };
  const clock = createClock({ now: clockNow, timers });
  const events = createEvents({ emit: (event, payload) => emitted.push({ event, payload }) });
  const locks = new AccountLocks({ now: clock.now });
  const jobs = new JobLedger({
    store: new JobStore({ file: path.join(dir, 'jobs.log'), now: clock.now }),
    now: clock.now, runtimeId: 'rt-test',
  });
  const rt = createJobsRuntime({
    clock, events, locks, getState: () => state, jobs,
    persist: () => {}, snapshotTasks: () => state.tasks,
    maskAccount: (id) => '账号_' + String(id).slice(-4), maxTasks: 60,
  });
  return { rt, state, emitted, locks, jobs, clock };
}

// ---- 不变量 1：同一账号同一时刻只有一个长驻任务 ----

test('同一账号第二次 claim 必失败（ACCOUNT_BUSY），与其他能力无关', () => {
  const { rt } = makeRuntime(path.join(t.dir, 'claim1'));
  const a = rt.claim('acct_A', '讲解轮换', 'r');
  const b = rt.claim('acct_A', '弹幕监听', 'f');
  const c = rt.claim('acct_B', '自动采集', 'r');
  equal(a.error, null, '首次占位不应失败');
  assert(!c.error, '不同账号可以并行占位');
  equal(b.error?.code, 'ACCOUNT_BUSY', '同账号第二个占位必须报 ACCOUNT_BUSY');
  assert(String(b.error?.message || '').includes('同一账号同时只允许一条任务链'), b.error?.message);
});

test('释放后同账号可以再次 claim；只有持有者能释放', () => {
  const { rt } = makeRuntime(path.join(t.dir, 'claim2'));
  const a = rt.claim('acct_A', '讲解轮换', 'r');
  const busy = rt.claim('acct_A', '自动采集');
  equal(busy.taskId, null, '锁被占用时不应发出 taskId');
  equal(busy.error?.code, 'ACCOUNT_BUSY');
  // 错误的 taskId 不能放掉别人的锁
  equal(rt.release({ taskId: 'not-mine', record: a.record }, { accountId: 'acct_A' }), false);
  assert(rt.claim('acct_A', '另一个').error, '错误持有者释放后锁仍应被占用');
  equal(rt.release(a, { accountId: 'acct_A' }), true);
  const again = rt.claim('acct_A', '自动采集', 'r');
  equal(again.error, null, '真正释放后应可再次占位');
});

// ---- 不变量 2：暂停原因与游标一起落盘、恢复时能从游标继续 ----

await testAsync('sync 写入的游标整体替换；pause 把原因与游标一起落盘', async () => {
  const { rt, jobs } = makeRuntime(path.join(t.dir, 'pause1'));
  const kind = JOB_KINDS.rotation.kind;
  await rt.sync(kind, 'acct_A', {
    status: JOB_STATUS.RUNNING, cursor: { queue: [11, 22, 33], idx: 1, round: 2 }, windowBound: true,
  });
  const running = jobs.view(kind, 'acct_A');
  equal(running.status, JOB_STATUS.RUNNING);
  equal(running.cursor.idx, 1);

  await rt.pause(kind, 'acct_A', {
    reason: JOB_PAUSE_REASON.RATE_LIMIT, message: '被限频，等下一轮',
    cursor: { queue: [11, 22, 33], idx: 2, round: 2 },
  });
  const paused = jobs.view(kind, 'acct_A');
  equal(paused.status, JOB_STATUS.PAUSED);
  equal(paused.pauseReason, JOB_PAUSE_REASON.RATE_LIMIT, '暂停原因必须落盘');
  equal(paused.message, '被限频，等下一轮', '暂停说明必须落盘');
  equal(paused.cursor.idx, 2, '暂停时的游标必须一起落盘');
  equal(paused.cursor.queue, [11, 22, 33], '游标未被半截覆盖');

  // 恢复：游标保留，可从暂停处继续
  await jobs.resume(kind, 'acct_A', { message: '继续' });
  const resumed = jobs.view(kind, 'acct_A');
  equal(resumed.status, JOB_STATUS.RUNNING);
  equal(resumed.pauseReason, '', '恢复后暂停原因清空');
  equal(resumed.cursor.idx, 2, '恢复后仍从暂停时的游标继续');
});

await testAsync('没有游标时 sync 不写台账（绝不落半条）', async () => {
  const { rt, jobs } = makeRuntime(path.join(t.dir, 'pause2'));
  const out = await rt.sync(JOB_KINDS.collection.kind, 'acct_A', { status: JOB_STATUS.RUNNING });
  equal(out, null);
  equal(jobs.view(JOB_KINDS.collection.kind, 'acct_A'), null, '没有游标就不该在台账里留下记录');
});

await testAsync('pause 不覆盖已停止的终态', async () => {
  const { rt, jobs } = makeRuntime(path.join(t.dir, 'pause3'));
  const kind = JOB_KINDS.stock.kind;
  await rt.sync(kind, 'acct_A', { status: JOB_STATUS.RUNNING, cursor: { keyword: 'k', need: 3 } });
  await jobs.stop(kind, 'acct_A', { message: '已完成' });
  await rt.pause(kind, 'acct_A', { reason: JOB_PAUSE_REASON.USER, message: '不该覆盖', cursor: { keyword: 'k', need: 3 } });
  equal(jobs.view(kind, 'acct_A').status, JOB_STATUS.STOPPED, '停止是终态，不能被暂停改写');
});

// ---- 定时器：清掉才算停；跟播差异保留 ----

await testAsync('clear 真正摘掉定时器；跟播的 returnTick/requireRunning 差异可保留', async () => {
  const queued = [];
  const timers = {
    setTimeout(fn, ms) { const h = { fn, ms, cleared: false }; queued.push(h); return h; },
    clearTimeout(h) { if (h) h.cleared = true; },
  };
  const { rt } = makeRuntime(path.join(t.dir, 'timer'), { timers });
  const entry = { running: true, timer: null, hasTimer: false, scheduledAt: 0 };
  equal(rt.schedule(entry, 3000, async () => {}), true);
  equal(entry.hasTimer, true);
  equal(queued[0].ms, 3000);
  equal(rt.clear(entry), true);
  equal(queued[0].cleared, true, 'clear 必须真正调用 clearTimeout');
  equal(entry.scheduledAt, 0);

  // 跟播：running=false 不排；回调返回 tick 的 promise；不写 scheduledAt
  const follow = { running: false, timer: null, hasTimer: false, scheduledAt: 0 };
  equal(rt.schedule(follow, 10, async () => {}, { requireRunning: true, trackScheduledAt: false, returnTick: true }), false);
  follow.running = true;
  equal(rt.schedule(follow, 10, async () => {}, { requireRunning: true, trackScheduledAt: false, returnTick: true }), true);
  equal(follow.scheduledAt, 0, '跟播不写 scheduledAt');
  const pending = queued[queued.length - 1].fn();
  assert(pending && typeof pending.then === 'function', '跟播回调必须返回 tick 的 promise');
  await pending;
});

t.cleanup();
summary();
