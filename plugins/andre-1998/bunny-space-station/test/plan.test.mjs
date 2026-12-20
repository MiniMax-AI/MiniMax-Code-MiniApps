import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import { boot, get } from './helpers.mjs';
import { makeBunnyHome } from './fixture.mjs';

const fixture = makeBunnyHome();
const { t0 } = fixture.times;
const MIN = 60 * 1000;

const TASK_ID = 'tsk_mvs_plan';
const SESSION_ID = 'mvs_plan';
const OPENED = t0; // 任务真正开跑
const DONE_THIRD = t0 + 5 * MIN; // 清单里排第三的那条先做完
const DONE_FIRST_TWO = t0 + 10 * MIN;
const REASSIGNED = t0 + 30 * MIN; // 中途被重新派出，assigned_at_ms 被改写成这个时刻

function todos(items) {
  return JSON.stringify({ todos: items });
}

function messageRow(id, at, calls) {
  return {
    id,
    msg_id: `msg_plan_${id}`,
    session_id: SESSION_ID,
    role: 'assistant',
    turn_id: 'turn-1',
    created_at_ms: at,
    data_json: JSON.stringify({ msg_type: 2, msg_content: '', thinking_content: '', tool_calls: calls }),
  };
}

function todowriteCall(id, items) {
  return {
    tool_call_id: id,
    tool_name: 'todowrite',
    tool_call_status: 2,
    tool_call_args: todos(items),
    tool_call_result_data: 'null',
  };
}

const bunny = new DatabaseSync(fixture.paths.bunnyDb);
bunny.prepare(`insert into local_runtime_assignment_tasks (
  task_id, session_id, assigner_session_id, assigner_agent_name, depth, via, report_back,
  assigned_at_ms, updated_at_ms, revision, goal, user_words, done_when_json
) values (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
  TASK_ID, SESSION_ID, 'mvs_main', 'bunny', 1, 'assign', 1,
  REASSIGNED, REASSIGNED, 2, '清单顺序和完成顺序不一致', '', '[]',
);
bunny.prepare('insert into local_runtime_assignment_task_events (task_id, seq, type, created_at_ms, payload_json) values (?,?,?,?,?)')
  .run(TASK_ID, 1, 'task.opened', OPENED, '{}');
bunny.prepare('insert into local_runtime_assignment_task_events (task_id, seq, type, created_at_ms, payload_json) values (?,?,?,?,?)')
  .run(TASK_ID, 2, 'task.reassigned', REASSIGNED, '{"reason":"decision"}');
bunny.close();

const runtime = new DatabaseSync(fixture.paths.runtimeDb);
runtime.prepare(`insert into local_runtime_sessions (
  session_id, title, status, session_type, session_kind, purpose, agent_name, workspace_dir,
  created_at_ms, updated_at_ms, archived, visibility, error_message
) values (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
  SESSION_ID, '顺序错位的任务', 'idle', 'task', 'task', '', 'bunny', '',
  OPENED, REASSIGNED, 0, 'visible', null,
);
const rows = [
  messageRow(9001, OPENED + MIN, [todowriteCall('p1', [
    { content: '甲', status: 'in_progress', priority: 'high' },
    { content: '乙', status: 'pending', priority: 'medium' },
    { content: '丙', status: 'pending', priority: 'medium' },
  ])]),
  messageRow(9002, DONE_THIRD, [todowriteCall('p2', [
    { content: '甲', status: 'in_progress', priority: 'high' },
    { content: '乙', status: 'pending', priority: 'medium' },
    { content: '丙', status: 'completed', priority: 'medium' },
  ])]),
  messageRow(9003, DONE_FIRST_TWO, [todowriteCall('p3', [
    { content: '甲', status: 'completed', priority: 'high' },
    { content: '乙', status: 'completed', priority: 'medium' },
    { content: '丙', status: 'completed', priority: 'medium' },
  ])]),
];
for (const row of rows) {
  runtime.prepare(`insert into local_runtime_message_rows (id, msg_id, session_id, role, turn_id, created_at_ms, data_json)
    values (?,?,?,?,?,?,?)`).run(row.id, row.msg_id, row.session_id, row.role, row.turn_id, row.created_at_ms, row.data_json);
}
runtime.close();

const panel = await boot({ home: fixture.home });

after(async () => { await panel.handle.dispose(); });

test('阶段分组：清单顺序不等于完成顺序时，按完成时刻分组，时间窗不倒挂', async () => {
  const res = await get(panel.port, `/api/tasks/${TASK_ID}`);
  assert.equal(res.status, 200);
  const plan = res.body.plan;
  assert.equal(plan.total, 3);
  assert.equal(plan.done, 3);
  assert.equal(plan.groups.length, 2, '先做完的丙单独成组，甲乙同一次更新标完成归一组');

  assert.deepEqual(plan.groups[0].items.map((item) => item.content), ['丙']);
  assert.deepEqual(plan.groups[1].items.map((item) => item.content), ['甲', '乙']);
  assert.equal(plan.groups[0].started_at_ms, OPENED, '起点取任务最早一条事件，不取被改写过的 assigned_at_ms');
  assert.equal(plan.groups[0].ended_at_ms, DONE_THIRD);
  assert.equal(plan.groups[1].started_at_ms, DONE_THIRD);
  assert.equal(plan.groups[1].ended_at_ms, DONE_FIRST_TWO);

  assert.equal(plan.groups[0].steps, 2, '开跑后到丙完成：两条消息');
  assert.equal(plan.groups[1].steps, 1, '把丙标完成的那条消息只算在第一组');
  const steps = await get(panel.port, `/api/tasks/${TASK_ID}/steps?limit=50`);
  const sum = plan.groups.reduce((acc, group) => acc + group.steps, 0);
  assert.equal(sum, steps.body.total, '各组步数加起来不能超过会话里的消息行数');

  for (const group of plan.groups) {
    const drill = await get(panel.port, `/api/tasks/${TASK_ID}/steps?from=${group.from_ms}&to=${group.ended_at_ms}&limit=50`);
    assert.equal(drill.body.total, group.steps, `点进阶段组 ${group.index} 看到的条数要和卡片上的步数一致`);
  }
});
