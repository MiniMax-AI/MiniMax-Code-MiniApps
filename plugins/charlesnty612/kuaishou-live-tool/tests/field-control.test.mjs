// 定时场控：按 sort 轮发文案 + 四态（运行/暂停/异常退出/停止）+ 断点续发。
// 接公共层 createJob：暂停带原因、异常退出转 paused+process_exit 且不自动恢复。
import { createFieldController, FIELD_CONTROL_DEFAULTS } from '../miniapp/node/lib/field-control.mjs';
import { createJob, JOB_KINDS, JOB_STATUS, JOB_PAUSE_REASON } from '../miniapp/node/lib/jobs.mjs';
import { test, testAsync, assert, equal, fakeClock, summary } from './_harness.mjs';

test('公共层注册了 field_control 种类（windowBound=true）', () => {
  assert(JOB_KINDS.field_control, '要在任务种类注册表里');
  equal(JOB_KINDS.field_control.kind, 'field_control');
  equal(JOB_KINDS.field_control.windowBound, true);
});

test('默认间隔与文案上限照搬（最小间隔=3s 风控）', () => {
  equal(FIELD_CONTROL_DEFAULTS.intervalMs, 15000);
  equal(FIELD_CONTROL_DEFAULTS.minIntervalMs, 3000);
});

const mk = (opts = {}) => {
  const clock = fakeClock();
  const sent = [];
  const warns = [];
  const job = createJob({ kind: 'field_control', accountId: '账号_1', now: clock.now });
  const msgs = [
    { id: '1', content: '欢迎来到直播间', enabled: 1, sort: 0 },
    { id: '2', content: '点关注不迷路', enabled: 1, sort: 1 },
    { id: '3', content: '小黄车1号链接', enabled: 1, sort: 2 },
  ];
  const ctrl = createFieldController({
    liveId: '9001', accountId: '账号_1', job,
    getMsgs: () => msgs,
    send: async (p) => { sent.push(p); return { state: 'sent', message: 'ok' }; },
    onWarn: (m) => warns.push(m),
    now: clock.now, sleep: async (ms) => { clock.advance(ms); },
    ...opts,
  });
  return { ctrl, job, sent, warns, clock, msgs };
};

await testAsync('启动：四态进入运行中，光标从第 0 条开始', async () => {
  const { ctrl, job } = mk();
  equal(job.start(), true);
  equal(ctrl.view().status, JOB_STATUS.RUNNING);
  equal(ctrl.view().idx, 0);
});

await testAsync('按 sort 顺序轮发，一轮后回到第 0 条', async () => {
  const { ctrl, job, sent } = mk();
  job.start();
  await ctrl.tick();
  await ctrl.tick();
  await ctrl.tick();
  equal(sent.map((s) => s.content), ['欢迎来到直播间', '点关注不迷路', '小黄车1号链接']);
  equal(ctrl.view().idx, 0, '发完一轮回到开头');
  equal(ctrl.view().round, 1);
  await ctrl.tick();
  equal(sent.length, 4);
  equal(ctrl.view().idx, 1);
});

await testAsync('暂停：running=false、带原因，再 tick 不发（真正停住）', async () => {
  const { ctrl, job, sent } = mk();
  job.start();
  await ctrl.tick();
  equal(sent.length, 1);
  equal(job.pause({ reason: JOB_PAUSE_REASON.USER, message: '用户暂停' }), true);
  equal(ctrl.view().running, false);
  equal(ctrl.view().pauseReason, JOB_PAUSE_REASON.USER);
  await ctrl.tick();
  equal(sent.length, 1, '暂停后不再发');
});

await testAsync('恢复：从上次 idx 继续，不从开头重来', async () => {
  const { ctrl, job, sent } = mk();
  job.start();
  await ctrl.tick();
  await ctrl.tick();
  equal(sent.length, 2);
  job.pause({ reason: JOB_PAUSE_REASON.WINDOW });
  job.resume();
  await ctrl.tick();
  equal(sent.length, 3);
  equal(sent[2].content, '小黄车1号链接', '从上次位置继续');
  equal(ctrl.view().idx, 0);
});

await testAsync('异常退出：转 paused+process_exit，不自动恢复', async () => {
  const { ctrl, job, sent } = mk();
  job.start();
  await ctrl.tick();
  ctrl.markExited();
  const v = ctrl.view();
  equal(v.status, JOB_STATUS.PAUSED);
  equal(v.pauseReason, JOB_PAUSE_REASON.PROCESS_EXIT);
  await ctrl.tick();
  equal(sent.length, 1, '异常退出后不自动继续');
  equal(ctrl.view().status, JOB_STATUS.PAUSED, '仍是暂停态，等用户显式恢复');
});

await testAsync('停止：终态，不能再发也不能恢复', async () => {
  const { ctrl, job, sent } = mk();
  job.start();
  await ctrl.tick();
  job.stop({ message: '用户停止' });
  await ctrl.tick();
  equal(sent.length, 1);
  equal(job.resume(), false, '停止是终态');
});

await testAsync('无启用文案：不发、告警，不动光标', async () => {
  const { ctrl, job, sent, warns } = mk({ getMsgs: () => [] });
  job.start();
  await ctrl.tick();
  equal(sent.length, 0);
  assert(warns.length >= 1, '要给可恢复告警');
  equal(ctrl.view().idx, 0);
});

await testAsync('发送结果未知：如实记录 needs_confirm，不重发当前条', async () => {
  const { ctrl, job, sent } = mk({
    send: async (p) => { sent.push(p); return { state: 'needs_confirm', message: '待人工确认' }; },
  });
  job.start();
  await ctrl.tick();
  equal(sent.length, 1);
  equal(ctrl.view().lastState, 'needs_confirm');
  equal(ctrl.view().idx, 1, '光标仍推进，不重发同一条');
});

summary();
