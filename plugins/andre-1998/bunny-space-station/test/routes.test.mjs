import test, { after } from 'node:test';
import assert from 'node:assert/strict';

import { boot, get, post, snapshotDir } from './helpers.mjs';
import { makeBunnyHome, SPACE_ID } from './fixture.mjs';
import { dayKeyOf } from '../miniapp/node/bunny-db.mjs';

const fixture = makeBunnyHome();
const { times } = fixture;
const panel = await boot({ home: fixture.home });
const { port } = panel;

after(async () => { await panel.handle.dispose(); });

const DONE = 'tsk_mvs_done';
const DONE_SESSION = 'mvs_done';

function assertErrorShape(res, label) {
  assert.equal(typeof res.status, 'number', `${label} 应有状态码`);
  assert.ok(res.status >= 400, `${label} 应为错误状态`);
  assert.ok(res.body && res.body.error, `${label} 应有 error 字段`);
  assert.equal(typeof res.body.error.code, 'string', `${label} error.code 应为字符串`);
  assert.equal(typeof res.body.error.message, 'string', `${label} error.message 应为字符串`);
}

test('接口：只读路由全 200，未知与非法输入给统一错误体', async () => {
  const ok = [
    '/api/pulse', '/api/home', '/api/needs', '/api/tasks', `/api/tasks/${DONE}`,
    `/api/tasks/${DONE}/steps`, `/api/tasks/${DONE}/turns/turn-1`, `/api/tasks/${DONE}/messages/2`,
    '/api/spaces', `/api/spaces/${SPACE_ID}`, '/api/calendar', '/api/calendar/day', '/api/runtime', '/api/prefs',
  ];
  for (const route of ok) {
    const res = await get(port, route);
    assert.equal(res.status, 200, `${route} 应为 200，实际 ${res.status}`);
  }

  const notFound = [
    '/api/nope',
    `/api/tasks/${encodeURIComponent('tsk_没有这个')}`,
    `/api/spaces/${encodeURIComponent('没有这个')}`,
    `/api/tasks/${DONE}/messages/999999`,
  ];
  for (const route of notFound) {
    const res = await get(port, route);
    assert.equal(res.status, 404, `${route} 应为 404，实际 ${res.status}`);
    assertErrorShape(res, route);
  }

  const bad = [
    '/api/calendar?year=2026&month=13', '/api/calendar?year=1999&month=1',
    '/api/calendar/day?day=2026-13-45', '/api/calendar/day?day=abc',
    `/api/tasks/${DONE}/${encodeURIComponent('胡来')}`,
  ];
  for (const route of bad) {
    const res = await get(port, route);
    assert.equal(res.status, 400, `${route} 应为 400，实际 ${res.status}`);
    assertErrorShape(res, route);
  }
});

test('状态：八种状态各归各位，计数与列表对得上', async () => {
  const all = await get(port, '/api/tasks?state=all&limit=100');
  assert.equal(all.status, 200);
  assert.equal(all.body.total, 8);
  const stateOf = new Map(all.body.items.map((item) => [item.task_id, item.state]));
  assert.equal(stateOf.get(DONE), 'done');
  assert.equal(stateOf.get('tsk_mvs_running'), 'running');
  assert.equal(stateOf.get('tsk_mvs_waiting'), 'waiting');
  assert.equal(stateOf.get('tsk_mvs_reviewing'), 'reviewing');
  assert.equal(stateOf.get('tsk_mvs_stalled'), 'stalled');
  assert.equal(stateOf.get('tsk_mvs_queued'), 'queued');
  assert.equal(stateOf.get('tsk_mvs_paused'), 'paused');
  assert.equal(stateOf.get('tsk_mvs_taken'), 'taken_over');

  const counts = all.body.counts;
  assert.equal(counts.all, 8);
  assert.equal(counts.running, 1);
  assert.equal(counts.waiting, 1);
  assert.equal(counts.reviewing, 1);
  assert.equal(counts.queued, 1);
  assert.equal(counts.paused, 1);
  assert.equal(counts.done, 1);
  assert.equal(counts.stalled, 1);
  assert.equal(counts.taken_over, 1);
  assert.equal(counts.recent, 1, '刚结束只看 24 小时内完成的任务');

  const active = await get(port, '/api/tasks?state=active');
  assert.equal(active.body.total, 5, '在办 = 进行中 + 排队 + 暂停 + 等回答 + 待验收');
  const blocked = await get(port, '/api/tasks?state=blocked');
  assert.equal(blocked.body.total, 2, '卡住 / 换手 = 卡住 + 换手');
  const recent = await get(port, '/api/tasks?state=recent');
  assert.equal(recent.body.total, 1);

  const waiting = all.body.items.find((item) => item.task_id === 'tsk_mvs_waiting');
  assert.equal(waiting.state_label, '等你回答');
  assert.equal(waiting.state_why, 'Bunny 在等你回答问卷');
  const stalled = all.body.items.find((item) => item.task_id === 'tsk_mvs_stalled');
  assert.equal(stalled.state_why, '卡在：repeated_error');
});

test('任务详情：事件链、阶段分组、交付物、轮次都能逐层展开', async () => {
  const res = await get(port, `/api/tasks/${DONE}`);
  assert.equal(res.status, 200);
  const task = res.body;
  assert.equal(task.state, 'done');
  assert.equal(task.state_why, 'Bunny 已验收结案');
  assert.equal(task.completion_reason, '按计划完成');
  assert.equal(task.successor_task_id, 'tsk_mvs_running');
  assert.equal(task.space.id, SPACE_ID);
  assert.equal(task.session.session_id, DONE_SESSION);

  assert.equal(task.events.length, 6);
  assert.equal(task.events[task.events.length - 1].type, 'task.closed');
  assert.equal(task.closed.state, 'completed');
  assert.equal(task.closed.totalTokens, 1234);

  const plan = task.plan;
  assert.equal(plan.source, 'todowrite');
  assert.equal(plan.total, 3);
  assert.equal(plan.done, 3);
  assert.equal(plan.groups.length, 2, '同一次更新里一起标完成的归为一组');
  assert.deepEqual(plan.groups[0].items.map((item) => item.content), ['画图纸']);
  assert.deepEqual(plan.groups[1].items.map((item) => item.content), ['制作元件', '组装推进器']);
  assert.equal(plan.groups[0].started_at_ms, times.t0);
  assert.equal(plan.groups[0].ended_at_ms, times.t0 + 2 * 60 * 1000);
  assert.equal(plan.groups[0].steps, 2);
  assert.equal(plan.groups[0].calls, 1);
  assert.equal(plan.groups[1].steps, 2);
  assert.equal(plan.groups[1].calls, 3);

  assert.equal(task.deliverables.length, 5, '结案信息里的三项 + 资产里的两张图 + 磁盘上真在的那份；重复路径只留一条');
  assert.ok(task.deliverables.some((item) => item.path === 'D:/交付/火箭图纸.md' && item.kind === 'deliverable'));
  assert.ok(task.deliverables.some((item) => item.path === 'D:/交付/推进器.step' && item.kind === 'artifact'));

  assert.equal(task.turns.length, 3, '两个有轮次的 + 一组没有轮次的系统消息');
  const first = task.turns.find((turn) => turn.turn_id === 'turn-1');
  assert.equal(first.rows, 2);
  assert.equal(first.head, '先画图纸');
  assert.equal(first.tool_total, 1);
  const second = task.turns.find((turn) => turn.turn_id === 'turn-2');
  assert.equal(second.head, '元件和推进器都做完了', '轮次标题取第一条有正文的助手消息，跳过纯工具步');
});

test('步骤：分页、按轮次切片、单条消息', async () => {
  const page = await get(port, `/api/tasks/${DONE}/steps?limit=2`);
  assert.equal(page.status, 200);
  assert.equal(page.body.total, 5);
  assert.equal(page.body.limit, 2);
  assert.equal(page.body.offset, 0);
  assert.equal(page.body.steps.length, 2);
  assert.equal(page.body.steps[0].kind, 'user');
  assert.equal(page.body.steps[1].kind, 'assistant', '有正文的助手消息归为对话步');

  const next = await get(port, `/api/tasks/${DONE}/steps?limit=2&offset=2`);
  assert.deepEqual(next.body.steps.map((step) => step.row_id), [3, 4]);
  assert.equal(next.body.steps[0].kind, 'tools', '只有工具调用、没有正文的助手消息归为工具步');

  const turn = await get(port, `/api/tasks/${DONE}/turns/turn-2`);
  assert.equal(turn.body.total, 2);
  assert.deepEqual(turn.body.steps.map((step) => step.row_id), [3, 4]);

  const noTurn = await get(port, `/api/tasks/${DONE}/steps?turn_id=${encodeURIComponent('__无轮次_2')}`);
  assert.equal(noTurn.body.total, 1);
  assert.equal(noTurn.body.steps[0].kind, 'event');

  const msg = await get(port, `/api/tasks/${DONE}/messages/2`);
  assert.equal(msg.body.content, '先画图纸');
  assert.equal(msg.body.thinking, '先出图纸再动手');
  assert.equal(msg.body.tool_calls.length, 1);
  assert.equal(msg.body.tool_calls[0].tool_name, 'todowrite');
  assert.equal(msg.body.tool_calls[0].status_label, '成功');

  const failed = await get(port, `/api/tasks/${DONE}/messages/4`);
  const write = failed.body.tool_calls.find((item) => item.tool_name === 'write');
  assert.equal(write.status_label, '失败');
});

test('日历：月视图与日视图对得上，非法日期被拒', async () => {
  const doneDay = dayKeyOf(times.t2);
  const assignedDay = dayKeyOf(times.t0);
  const [year, month] = doneDay.split('-').map(Number);

  const monthRes = await get(port, `/api/calendar?year=${year}&month=${month}`);
  assert.equal(monthRes.status, 200);
  assert.equal(monthRes.body.days_in_month, new Date(year, month, 0).getDate());
  const doneCell = monthRes.body.days.find((day) => day.day === doneDay);
  assert.ok(doneCell, '月视图里应有完成那天');
  assert.ok(doneCell.completed >= 1);

  const dayRes = await get(port, `/api/calendar/day?day=${doneDay}`);
  assert.equal(dayRes.status, 200);
  const summary = dayRes.body.summary;
  assert.equal(summary.completed, dayRes.body.completed.length);
  assert.equal(summary.dispatched, dayRes.body.dispatched.length);
  assert.equal(summary.deliverables, 3);
  assert.equal(summary.deliverables_listed, 3);
  assert.ok(summary.events >= summary.events_listed);
  assert.ok(summary.line.includes('完成'));
  assert.deepEqual(summary.spaces, ['测试事项']);

  const assignedRes = await get(port, `/api/calendar/day?day=${assignedDay}`);
  assert.equal(assignedRes.status, 200);
  assert.ok(assignedRes.body.summary.dispatched >= 1);
});

test('需要你：只列待答问卷，主对话与任务会话分得清', async () => {
  const res = await get(port, '/api/needs');
  assert.equal(res.status, 200);
  assert.equal(res.body.total, 2, '已答问卷不该出现在「需要你」里');

  const main = res.body.items.find((item) => item.request_id === 'q-main');
  assert.equal(main.session.is_main, true);
  assert.equal(main.task, null);
  assert.equal(main.headline, '先做哪一件？');
  assert.equal(main.steps[0].options.length, 2);

  const onTask = res.body.items.find((item) => item.request_id === 'q-task');
  assert.equal(onTask.session.is_main, false);
  assert.equal(onTask.task.task_id, 'tsk_mvs_waiting');
  assert.equal(onTask.task.state, 'waiting');
});

test('搜索：没有 Bunny 时如实退回本机线索，接上 Bunny 才给判断', async () => {
  const local = await post(port, '/api/search', { query: '造一枚火箭' });
  assert.equal(local.status, 200);
  assert.equal(local.body.mode, 'local');
  assert.ok(local.body.note.includes('本机线索'));
  assert.equal(local.body.results[0].task_id, DONE);
  assert.equal(local.body.results[0].confidence, null);

  const empty = await post(port, '/api/search', { query: '   ' });
  assert.equal(empty.body.mode, 'empty');
  assert.deepEqual(empty.body.results, []);

  const agentPanel = await boot({
    home: fixture.home,
    agent: {
      async run() {
        return { status: 'ok', text: JSON.stringify({ matches: [{ task_id: DONE, confidence: 0.92, why: '就是造火箭那件' }], note: '' }) };
      },
    },
  });
  try {
    const bunny = await post(agentPanel.port, '/api/search', { query: '造火箭' });
    assert.equal(bunny.body.mode, 'bunny');
    assert.equal(bunny.body.results.length, 1);
    assert.equal(bunny.body.results[0].task_id, DONE);
    assert.equal(bunny.body.results[0].confidence, 0.92);
    assert.equal(bunny.body.results[0].why, '就是造火箭那件');
  } finally {
    await agentPanel.handle.dispose();
  }

  const noMatchPanel = await boot({
    home: fixture.home,
    agent: {
      async run() {
        return { status: 'ok', text: JSON.stringify({ matches: [{ task_id: 'tsk_编出来的', confidence: 0.9, why: '编的' }], note: '候选里没有你说的那件' }) };
      },
    },
  });
  try {
    const noMatch = await post(noMatchPanel.port, '/api/search', { query: '造火箭' });
    assert.equal(noMatch.body.mode, 'bunny');
    assert.ok(noMatch.body.note.includes('候选里没有你说的那件'));
    assert.equal(noMatch.body.results[0].confidence, null, 'Bunny 说不像时退回本机线索，不给置信度');
    assert.ok(noMatch.body.results.every((item) => item.task_id !== 'tsk_编出来的'), '候选之外的任务一律丢掉');
  } finally {
    await noMatchPanel.handle.dispose();
  }

  const brokenPanel = await boot({
    home: fixture.home,
    agent: { async run() { return { status: 'error', error: { message: 'agent 不可用' } }; } },
  });
  try {
    const fallback = await post(brokenPanel.port, '/api/search', { query: '造一枚火箭' });
    assert.equal(fallback.body.mode, 'local');
    assert.ok(fallback.body.note.includes('没跑成'));
  } finally {
    await brokenPanel.handle.dispose();
  }
});

test('偏好：只接受白名单键，写后能读回', async () => {
  const res = await post(port, '/api/prefs', { theme: 'dark', default_tab: 'calendar', 胡来: 'x' });
  assert.equal(res.status, 200);
  assert.equal(res.body.theme, 'dark');
  assert.equal(res.body.default_tab, 'calendar');
  assert.equal(res.body.胡来, undefined);
  const back = await get(port, '/api/prefs');
  assert.equal(back.body.theme, 'dark');
});

test('设置页：两座库与镜像都报可读，宿主能力如实', async () => {
  const res = await get(port, '/api/runtime');
  assert.equal(res.status, 200);
  assert.equal(res.body.sources.bunny.ok, true);
  assert.equal(res.body.sources.runtime.ok, true);
  assert.equal(res.body.sources.mirror.ok, true);
  assert.equal(res.body.host.has_agent, false);
  assert.equal(res.body.host.has_session, false);
  assert.equal(res.body.counts.all, 8);
  assert.equal(res.body.plugin_id, 'bunny-space-station');
});

test('只读：跑完全部接口，Bunny 的库与镜像一个字节都没变', async () => {
  const before = await snapshotDir(fixture.home);
  const sweep = [
    '/api/pulse', '/api/home', '/api/needs', '/api/tasks?state=all', `/api/tasks/${DONE}`,
    `/api/tasks/${DONE}/steps?limit=300`, `/api/tasks/${DONE}/turns/turn-1`, `/api/tasks/${DONE}/messages/2`,
    '/api/spaces', `/api/spaces/${SPACE_ID}`, '/api/calendar', '/api/calendar/day', '/api/runtime',
  ];
  for (const route of sweep) {
    const res = await get(port, route);
    assert.equal(res.status, 200, `${route} 应为 200`);
  }
  await post(port, '/api/search', { query: '火箭' });
  await post(port, '/api/prefs', { theme: 'light' });
  const after = await snapshotDir(fixture.home);
  assert.deepEqual(after, before, '面板不该写 Bunny 的任何文件');
  const stray = Object.keys(after).filter((name) => name.endsWith('-wal') || name.endsWith('-shm'));
  assert.deepEqual(stray, [], '只读连接不该留下 WAL 文件');
});
