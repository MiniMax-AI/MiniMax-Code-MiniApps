// 长驻任务的生命周期契约：状态迁移、暂停原因、游标摘要、异常退出收口。
//
// 这一层是纯计算，所以每条断言都能盯住「界面会不会说谎」：
//   - 暂停后 running 必须为 false（否则界面显示在跑、实际没有下一拍）；
//   - 暂停必须带得出原因（否则用户不知道该等还是该修）；
//   - 异常退出必须转成「暂停 + process_exit」，不能留下 running。
import {
  createJob, jobViewOf, cursorSummary, recoverRunningRecord,
  JOB_STATUS, JOB_PAUSE_REASON, PAUSE_REASON_TEXT, STATUS_TEXT, JOB_KINDS,
} from '../miniapp/node/lib/jobs.mjs';
import { test, assert, equal, summary } from './_harness.mjs';

const fixedClock = (start = 1_700_000_000_000) => {
  let t = start;
  const now = () => t;
  now.advance = (ms) => { t += ms; };
  return now;
};

const newJob = (opts = {}) => {
  const now = fixedClock();
  const job = createJob({ kind: 'rotation', accountId: '账号_1', now, ...opts });
  return { job, now };
};

test('S5 新建任务：未开始，轮换默认「随窗口暂停」', () => {
  const { job } = newJob();
  const v = job.view();
  equal(v.status, JOB_STATUS.IDLE);
  equal(v.statusText, '未开始');
  equal(v.running, false);
  equal(v.windowBound, true, '轮换属于随窗口暂停的任务');
  equal(v.pauseReasonText, '', '没暂停就不该编造暂停原因');
  equal(JOB_KINDS.rotation.windowBound, true);
});

test('S5 启动：只有未开始/已停止能启动，运行中重复启动被拒绝且状态不变', () => {
  const { job } = newJob();
  equal(job.start(), true);
  equal(job.status, JOB_STATUS.RUNNING);
  equal(job.view().running, true);
  equal(job.start(), false, '运行中再启动必须是无效迁移');
  equal(job.status, JOB_STATUS.RUNNING, '无效迁移不能把状态改坏');

  job.stop({ message: '用户停止' });
  equal(job.status, JOB_STATUS.STOPPED);
  equal(job.start(), true, '停止后允许重新开始');
  equal(job.status, JOB_STATUS.RUNNING);
});

test('S5 暂停：必须带原因，暂停后不再显示为运行中', () => {
  const { job } = newJob();
  equal(job.pause({ reason: JOB_PAUSE_REASON.USER }), false, '未开始不能暂停');
  job.start();
  equal(job.pause({ reason: JOB_PAUSE_REASON.WINDOW }), true);
  const v = job.view();
  equal(v.status, JOB_STATUS.PAUSED);
  equal(v.running, false, '暂停后 running 必须为 false');
  equal(v.paused, true);
  equal(v.pauseReason, JOB_PAUSE_REASON.WINDOW);
  assert(/窗口已关闭/.test(v.pauseReasonText), '暂停原因要可读：' + v.pauseReasonText);
  equal(job.pause({ reason: JOB_PAUSE_REASON.USER }), false, '已暂停不能再暂停');
});

test('S5 所有暂停原因都有中文文案（界面不允许显示英文枚举）', () => {
  for (const [key, code] of Object.entries(JOB_PAUSE_REASON)) {
    const text = PAUSE_REASON_TEXT[code];
    assert(typeof text === 'string' && text.length > 0, '缺少暂停原因文案：' + key);
    assert(/[\u4e00-\u9fa5]/.test(text), '文案不是中文：' + text);
  }
  for (const [k, v] of Object.entries(STATUS_TEXT)) {
    assert(/[\u4e00-\u9fa5]/.test(v), '状态文案不是中文：' + k);
  }
});

test('S5 恢复：只有暂停中能恢复，恢复后暂停原因清空并记录恢复时间', () => {
  const { job, now } = newJob();
  equal(job.resume(), false, '未开始不能恢复');
  job.start();
  equal(job.resume(), false, '运行中不需要恢复');
  job.pause({ reason: JOB_PAUSE_REASON.WINDOW });
  now.advance(5000);
  equal(job.resume(), true);
  const v = job.view();
  equal(v.status, JOB_STATUS.RUNNING);
  equal(v.pauseReason, '');
  equal(v.pauseReasonText, '');
  equal(v.resumedAt, now(), '恢复时间要如实记录');
});

test('S5 停止：运行中/暂停中都能停，停止是终态且保留游标', () => {
  const { job } = newJob();
  equal(job.stop(), false, '没开始过就没有可停止的');
  job.start();
  job.setCursor({ queue: [1, 2, 3], idx: 1 });
  equal(job.stop({ message: '用户停止' }), true);
  const v = job.view();
  equal(v.status, JOB_STATUS.STOPPED);
  equal(v.message, '用户停止');
  equal(v.queueLength, 3, '停止后队列仍可查看');
  equal(job.resume(), false, '停止是终态，不能恢复');
  equal(job.stop(), true, '重复停止是幂等的');
});

test('S5 异常退出：运行中的记录转成「已暂停 + process_exit」，不会留下幽灵运行态', () => {
  const { job } = newJob();
  job.start();
  job.setCursor({ queue: [7, 8], idx: 1, liveStreamId: 9001 });
  equal(job.markExited(), true);
  const v = job.view();
  equal(v.status, JOB_STATUS.PAUSED);
  equal(v.pauseReason, JOB_PAUSE_REASON.PROCESS_EXIT);
  assert(/进程已退出/.test(v.pauseReasonText), '要说清是进程退出：' + v.pauseReasonText);
  assert(/从第 2 个继续/.test(v.resumeHint), '要告诉用户从哪继续：' + v.resumeHint);
  equal(job.markExited(), false, '已暂停的不会再被判为异常退出');
});

test('S5 启动对账：owner 不是本实例的运行中记录才算异常退出', () => {
  const rec = { kind: 'rotation', accountId: 'a', status: JOB_STATUS.RUNNING, owner: 'rt-old', cursor: { queue: [1], idx: 0 } };
  const out = recoverRunningRecord(rec, { runtimeId: 'rt-new' });
  equal(out.changed, true);
  equal(out.record.status, JOB_STATUS.PAUSED);
  equal(out.record.pauseReason, JOB_PAUSE_REASON.PROCESS_EXIT);
  equal(out.record.owner, '', '收口后不能还挂着旧 owner');
  assert(!out.record.message.includes('rt-old'), '提示里不应出现内部实例标识');

  const same = recoverRunningRecord({ ...rec, owner: 'rt-new' }, { runtimeId: 'rt-new' });
  equal(same.changed, false, '同一实例重复加载不能误伤自己');

  const paused = recoverRunningRecord({ ...rec, status: JOB_STATUS.PAUSED }, { runtimeId: 'rt-x' });
  equal(paused.changed, false, '已暂停的不用再判');
  equal(recoverRunningRecord(null, { runtimeId: 'rt-x' }).changed, false);
});

test('S5 游标摘要：说清「第几个、共几个、已推进几个」，越界不会算出第 0 个', () => {
  equal(cursorSummary({ queue: [1, 2, 3], idx: 1 }), '从第 2 个继续（共 3 个，本轮已推进 1 个）');
  equal(cursorSummary({ queue: [1, 2, 3], idx: 0 }), '从第 1 个继续（共 3 个，本轮已推进 0 个）');
  equal(cursorSummary({ queue: [], idx: 0 }), '', '没有队列就没有可继续的进度');
  equal(cursorSummary(null), '');
  assert(cursorSummary({ queue: [1, 2], idx: 9 }).includes('从第 2 个继续'), '越界要夹紧到最后一个，而不是显示第 10 个');
});

test('S5 游标整体替换：不会出现半更新（队列变了但位置还是旧的）', () => {
  const { job } = newJob();
  job.start();
  job.setCursor({ queue: [11, 12], idx: 1, lastItemId: 11, round: 2, explained: 5 });
  let v = job.view();
  equal(v.queueLength, 2);
  equal(v.index, 1);
  equal(v.round, 2);
  equal(v.explained, 5);
  job.setCursor({ queue: [13], idx: 0, lastItemId: null, round: 3, explained: 6 });
  v = job.view();
  equal(v.queueLength, 1, '队列被整体替换，不是与旧队列拼接');
  equal(v.index, 0);
  equal(v.lastItemId, undefined, 'view 不暴露内部字段名之外的东西');
  equal(v.cursor.queue, [13]);
  // 外部改动返回的快照不能反向污染内部游标
  v.cursor.queue.push(99);
  equal(job.view().cursor.queue, [13]);
});

test('S5 记录视图：纯记录也能算出「从哪继续」，停止后不再给恢复提示', () => {
  const paused = jobViewOf({
    kind: 'rotation', accountId: 'a', status: JOB_STATUS.PAUSED, pauseReason: JOB_PAUSE_REASON.PROCESS_EXIT,
    cursor: { queue: [1, 2, 3], idx: 2, round: 1, explained: 2 }, updatedAt: 1,
  });
  equal(paused.statusText, '已暂停');
  assert(/从第 3 个继续/.test(paused.resumeHint), '暂停中要给出断点：' + paused.resumeHint);
  equal(paused.pauseReasonText, PAUSE_REASON_TEXT[JOB_PAUSE_REASON.PROCESS_EXIT]);

  const stopped = jobViewOf({ kind: 'rotation', accountId: 'a', status: JOB_STATUS.STOPPED, cursor: { queue: [1], idx: 0 } });
  equal(stopped.resumeHint, '', '停止后不该引导用户「继续」');
  equal(stopped.statusText, '已停止');

  const unknown = jobViewOf({ kind: 'not-registered', accountId: 'a', status: JOB_STATUS.PAUSED, cursor: {} });
  equal(unknown.kindLabel, 'not-registered', '未登记的种类用原名回退，不编造中文标签');
});

summary();
