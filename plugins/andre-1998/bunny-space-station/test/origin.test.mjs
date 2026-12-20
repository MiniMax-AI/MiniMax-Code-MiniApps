// findOrigin：主对话里派发任务的那条原回复能不能被找到。
// 用合成 fixture（两座 SQLite 只建面板真正查到的那几列），全程不碰真 Bunny 库。

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { boot, get } from './helpers.mjs';
import { BunnyData } from '../miniapp/node/bunny-db.mjs';
import { createTasks } from '../miniapp/node/tasks.mjs';

const HOUR = 60 * 60 * 1000;

const BUNNY_SCHEMA = `
create table local_runtime_task_spaces (
  id text primary key, name text, color text, objective text, projects_json text,
  status text, created_at_ms integer, updated_at_ms integer
);
create table local_runtime_task_space_sessions (session_id text primary key, space_id text);
create table local_runtime_assignment_tasks (
  task_id text primary key, session_id text, assigner_session_id text, assigner_agent_name text,
  depth integer, via text, report_back integer, assigned_at_ms integer, updated_at_ms integer,
  revision integer, goal text, user_words text, done_when_json text,
  completion_state text, completion_by text, completion_at_ms integer, completion_summary text,
  review_session_id text, review_summary text, pending_start_content text,
  pending_start_queued_at_ms integer, pending_start_attachments_json text, origin_channel_json text
);
create table local_runtime_assignment_task_events (
  task_id text, seq integer, type text, created_at_ms integer, payload_json text
);
`;

const RUNTIME_SCHEMA = `
create table local_runtime_sessions (
  session_id text primary key, title text, status text, session_type text, session_kind text,
  purpose text, agent_name text, workspace_dir text, created_at_ms integer, updated_at_ms integer,
  archived integer, visibility text, error_message text
);
create table local_runtime_message_rows (
  id integer primary key, msg_id text, session_id text, role text, turn_id text,
  created_at_ms integer, data_json text
);
create table local_runtime_session_assets (
  id integer primary key, session_id text, asset_key text, source_tag text, name text,
  path text, asset_type text, role text, created_at_ms integer
);
create table questionnaire_requests (
  request_id text primary key, session_id text, agent_name text, msg_id text, status text,
  created_at integer, request_json text, response_mode text
);
create table agents (
  agent_name text primary key, agent_role text, main_session_id text
);`;

function insert(db, table, row) {
  const keys = Object.keys(row);
  const sql = `insert into ${table} (${keys.join(', ')}) values (${keys.map(() => '?').join(', ')})`;
  db.prepare(sql).run(...keys.map((key) => row[key]));
}

function message(id, sessionId, role, at, content, turnId = null) {
  return {
    id,
    msg_id: `msg_${id}`,
    session_id: sessionId,
    role,
    turn_id: turnId,
    created_at_ms: at,
    data_json: JSON.stringify({
      msg_type: role === 'user' ? 1 : 2,
      msg_content: content,
      thinking_content: '',
      tool_calls: [],
    }),
  };
}

const MAIN = 'mvs_main';
const CHILD = 'mvs_child';

/**
 * 合成一个 Bunny 家目录：
 *  - 主对话 mvs_main 里有一条带锚点的派发回复（id=2），前后各有一条无关回复
 *  - 任务 tsk_mvs_child 的会话段是 mvs_child
 *  - 另有一条任务 tsk_mvs_orphan，主对话里找不到它的锚点
 */
function makeOriginHome(now = Date.now()) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'origin-fixture-'));
  const bunnyDb = path.join(home, 'bunny', 'data', 'bunny.sqlite');
  const runtimeDb = path.join(home, 'v2', 'sqlite', 'runtime-state.sqlite');
  fs.mkdirSync(path.dirname(bunnyDb), { recursive: true });
  fs.mkdirSync(path.dirname(runtimeDb), { recursive: true });

  const t0 = now - 2 * HOUR;

  const bunny = new DatabaseSync(bunnyDb);
  bunny.exec(BUNNY_SCHEMA);
  insert(bunny, 'local_runtime_task_spaces', {
    id: 'space-1', name: '测试事项', color: 'blue', objective: '', projects_json: '[]',
    status: 'active', created_at_ms: t0, updated_at_ms: t0,
  });
  insert(bunny, 'local_runtime_task_space_sessions', { session_id: CHILD, space_id: 'space-1' });
  const task = (id, sessionId, assigner) => ({
    task_id: id,
    session_id: sessionId,
    assigner_session_id: assigner,
    assigner_agent_name: 'bunny',
    depth: 1,
    via: 'assign',
    report_back: 1,
    assigned_at_ms: t0,
    updated_at_ms: t0,
    revision: 1,
    goal: `做 ${sessionId} 的事`,
    user_words: '',
    done_when_json: '[]',
    completion_state: null,
    completion_by: null,
    completion_at_ms: null,
    completion_summary: null,
    review_session_id: null,
    review_summary: null,
    pending_start_content: null,
    pending_start_queued_at_ms: null,
    pending_start_attachments_json: null,
    origin_channel_json: null,
  });
  insert(bunny, 'local_runtime_assignment_tasks', task('tsk_' + CHILD, CHILD, MAIN));
  insert(bunny, 'local_runtime_assignment_tasks', task('tsk_mvs_orphan', 'mvs_orphan', MAIN));
  insert(bunny, 'local_runtime_assignment_task_events', {
    task_id: 'tsk_' + CHILD, seq: 1, type: 'task.opened', created_at_ms: t0, payload_json: '{}',
  });
  bunny.close();

  const runtime = new DatabaseSync(runtimeDb);
  runtime.exec(RUNTIME_SCHEMA);
  for (const sessionId of [MAIN, CHILD, 'mvs_orphan']) {
    insert(runtime, 'local_runtime_sessions', {
      session_id: sessionId,
      title: sessionId,
      status: 'idle',
      session_type: sessionId === MAIN ? 'root' : 'task',
      session_kind: sessionId === MAIN ? 'main' : 'task',
      purpose: '',
      agent_name: 'bunny',
      workspace_dir: '',
      created_at_ms: t0,
      updated_at_ms: t0,
      archived: 0,
      visibility: 'visible',
      error_message: null,
    });
  }
  insert(runtime, 'agents', { agent_name: 'bunny', agent_role: 'bunny', main_session_id: MAIN });

  const rows = [
    // 发起任务的那条工具结果：正文是空的，锚点藏在工具返回里，不能当原回复。
    {
      id: 0,
      msg_id: 'msg_0',
      session_id: MAIN,
      role: 'assistant',
      turn_id: 'turn-1',
      created_at_ms: t0 + 500,
      data_json: JSON.stringify({
        msg_type: 2,
        msg_content: '',
        tool_calls: [{ tool_name: 'bunny_assign', args: JSON.stringify({ url: '#bunny/task/' + CHILD }) }],
      }),
    },
    // 主对话里最早的一条回复没有锚点，不该被选中。
    message(1, MAIN, 'assistant', t0, '收到，我先看看情况。', 'turn-1'),
    // 这条才是派发回复：锚点指向任务自己的会话段。
    message(2, MAIN, 'assistant', t0 + 1000, '已派[空间站 MiniApp 重装与接入](#bunny/task/' + CHILD + ')：按清单处理。', 'turn-1'),
    // 另一条别的任务的锚点，不该被这条任务选中。
    message(3, MAIN, 'assistant', t0 + 2000, '顺手一提：[别的任务](#bunny/task/mvs_other) 也派了。', 'turn-2'),
    // 任务会话里自己说的话不该被当成主对话的原回复。
    message(4, CHILD, 'assistant', t0 + 3000, '我这边记一条 [自己](#bunny/task/' + CHILD + ')。', 'turn-1'),
  ];
  for (const row of rows) insert(runtime, 'local_runtime_message_rows', row);
  runtime.close();

  return { home, times: { t0 } };
}

const fixture = makeOriginHome();
const panel = await boot({ home: fixture.home });
const { port } = panel;

after(async () => { await panel.handle.dispose(); });

test('原回复：主对话里带锚点的那条回复能被找到', () => {
  const data = new BunnyData({ home: fixture.home });
  try {
    const tasks = createTasks(data, null);
    const origin = tasks.findOrigin('tsk_' + CHILD);
    assert.ok(origin, '应该找得到原回复');
    assert.equal(origin.session_id, MAIN, '原回复在主对话里');
    assert.equal(origin.row_id, 2, '取最早一条正文里带锚点的回复：工具结果那行正文是空的，不算');
    assert.equal(origin.anchor, '#bunny/task/' + CHILD, '锚点原样取出');
    assert.ok(origin.content.includes('已派'));
    assert.equal(origin.task_session_id, CHILD);
    assert.equal(typeof origin.created_at_ms, 'number');
  } finally {
    data.close();
  }
});

test('原回复：找不到就是 null，不抛异常', () => {
  const data = new BunnyData({ home: fixture.home });
  try {
    const tasks = createTasks(data, null);
    assert.equal(tasks.findOrigin('tsk_mvs_orphan'), null, '主对话里没这条锚点就是 null');
    assert.equal(tasks.findOrigin('tsk_根本没有这个任务'), null, '任务不存在就是 null');
    assert.equal(tasks.findOrigin(''), null);
  } finally {
    data.close();
  }
});

test('原回复：任务详情里带 origin 与 task_session_id', async () => {
  const res = await get(port, '/api/tasks/tsk_' + CHILD);
  assert.equal(res.status, 200);
  assert.equal(res.body.task_session_id, CHILD);
  assert.ok(res.body.origin, '详情里应该有 origin');
  assert.equal(res.body.origin.anchor, '#bunny/task/' + CHILD);
  assert.equal(res.body.origin.session_id, MAIN);
  assert.equal(res.body.origin.row_id, 2);

  const orphan = await get(port, '/api/tasks/tsk_mvs_orphan');
  assert.equal(orphan.status, 200);
  assert.equal(orphan.body.origin, null, '找不到原回复就是 null，不是空对象');
});
