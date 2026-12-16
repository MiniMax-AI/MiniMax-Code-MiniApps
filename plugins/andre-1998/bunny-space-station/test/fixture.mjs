// 测试用的合成 Bunny 家目录：两座 SQLite + spaces 镜像，字段只建面板真正查到的那几列。
// 面板对它是只读的；测试跑完会校验这些文件一个字节都没变。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const HOUR = 60 * 60 * 1000;

export const SPACE_ID = '11111111-2222-3333-4444-555555555555';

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
);
`;

function insert(db, table, row) {
  const keys = Object.keys(row);
  const sql = `insert into ${table} (${keys.join(', ')}) values (${keys.map(() => '?').join(', ')})`;
  db.prepare(sql).run(...keys.map((key) => row[key]));
}

function message(row) {
  const payload = {
    msg_type: row.msg_type,
    msg_content: row.content || '',
    thinking_content: row.thinking || '',
    tool_calls: row.calls || [],
  };
  return {
    id: row.id,
    msg_id: `msg_${row.id}`,
    session_id: row.session_id,
    role: row.role,
    turn_id: row.turn_id === undefined ? null : row.turn_id,
    created_at_ms: row.at,
    data_json: JSON.stringify(payload),
  };
}

function call(id, name, status, args, result) {
  return {
    tool_call_id: id,
    tool_name: name,
    tool_call_status: status,
    tool_call_args: typeof args === 'string' ? args : JSON.stringify(args),
    tool_call_result_data: typeof result === 'string' ? result : JSON.stringify(result ?? null),
  };
}

function todos(items) {
  return JSON.stringify({ todos: items });
}

/**
 * 造一个完整的假 Bunny 家目录，返回 { home, paths, times }。
 * 八种任务状态各一条，另加一条已答问卷（不该出现在「需要你」里）。
 */
export function makeBunnyHome(now = Date.now()) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bunny-fixture-'));
  const bunnyDb = path.join(home, 'bunny', 'data', 'bunny.sqlite');
  const runtimeDb = path.join(home, 'v2', 'sqlite', 'runtime-state.sqlite');
  const spacesDir = path.join(home, 'bunny', 'spaces');
  fs.mkdirSync(path.dirname(bunnyDb), { recursive: true });
  fs.mkdirSync(path.dirname(runtimeDb), { recursive: true });

  const t0 = now - 3 * HOUR; // 派出
  const t1 = now - 2 * HOUR;
  const t2 = now - 1 * HOUR; // 结案

  const bunny = new DatabaseSync(bunnyDb);
  bunny.exec(BUNNY_SCHEMA);
  insert(bunny, 'local_runtime_task_spaces', {
    id: SPACE_ID, name: '测试事项', color: 'blue', objective: '把火箭造出来',
    projects_json: JSON.stringify(['火箭']), status: 'active',
    created_at_ms: t0 - HOUR, updated_at_ms: t2,
  });

  const sessions = [
    { session_id: 'mvs_done', title: '造火箭', status: 'idle', session_type: 'task', session_kind: 'task', purpose: '', agent_name: 'bunny', workspace_dir: '', created_at_ms: t0, updated_at_ms: t2, archived: 0, visibility: 'visible', error_message: null },
    { session_id: 'mvs_running', title: '正在跑的任务', status: 'started', session_type: 'task', session_kind: 'task', purpose: '', agent_name: 'bunny', workspace_dir: '', created_at_ms: now - 10 * 60 * 1000, updated_at_ms: now - 60 * 1000, archived: 0, visibility: 'visible', error_message: null },
    { session_id: 'mvs_waiting', title: '等你回答的任务', status: 'idle', session_type: 'task', session_kind: 'task', purpose: '', agent_name: 'bunny', workspace_dir: '', created_at_ms: t1, updated_at_ms: t1, archived: 0, visibility: 'visible', error_message: null },
    { session_id: 'mvs_reviewing', title: '待验收的任务', status: 'idle', session_type: 'task', session_kind: 'task', purpose: '', agent_name: 'bunny', workspace_dir: '', created_at_ms: t1, updated_at_ms: t1 + 1000, archived: 0, visibility: 'visible', error_message: null },
    { session_id: 'mvs_stalled', title: '卡住的任务', status: 'error', session_type: 'task', session_kind: 'task', purpose: '', agent_name: 'bunny', workspace_dir: '', created_at_ms: t1, updated_at_ms: t1, archived: 0, visibility: 'visible', error_message: '工具连续失败' },
    { session_id: 'mvs_queued', title: '排队中的任务', status: 'idle', session_type: 'task', session_kind: 'task', purpose: '', agent_name: 'bunny', workspace_dir: '', created_at_ms: t1, updated_at_ms: t1, archived: 0, visibility: 'visible', error_message: null },
    { session_id: 'mvs_paused', title: '停着的任务', status: 'idle', session_type: 'task', session_kind: 'task', purpose: '', agent_name: 'bunny', workspace_dir: '', created_at_ms: t0 - 10 * HOUR, updated_at_ms: t0 - 9 * HOUR, archived: 0, visibility: 'visible', error_message: null },
    { session_id: 'mvs_taken', title: '被换手的任务', status: 'idle', session_type: 'task', session_kind: 'task', purpose: '', agent_name: 'bunny', workspace_dir: '', created_at_ms: t0, updated_at_ms: t1, archived: 0, visibility: 'visible', error_message: null },
    { session_id: 'mvs_main', title: 'Bunny 主对话', status: 'idle', session_type: 'root', session_kind: 'main', purpose: '', agent_name: 'bunny', workspace_dir: '', created_at_ms: t0 - 2 * HOUR, updated_at_ms: now, archived: 0, visibility: 'visible', error_message: null },
  ];

  const task = (over) => ({
    task_id: `tsk_${over.session_id}`,
    session_id: over.session_id,
    assigner_session_id: over.assigner_session_id || 'mvs_main',
    assigner_agent_name: 'bunny',
    depth: 1,
    via: 'assign',
    report_back: 1,
    assigned_at_ms: over.assigned_at_ms,
    updated_at_ms: over.updated_at_ms,
    revision: 1,
    goal: over.goal,
    user_words: over.user_words || '',
    done_when_json: JSON.stringify(over.done_when || []),
    completion_state: over.completion_state || null,
    completion_by: over.completion_by || null,
    completion_at_ms: over.completion_at_ms || null,
    completion_summary: over.completion_summary || null,
    review_session_id: over.review_session_id || null,
    review_summary: over.review_summary || null,
    pending_start_content: over.pending_start_content || null,
    pending_start_queued_at_ms: over.pending_start_queued_at_ms || null,
    pending_start_attachments_json: null,
    origin_channel_json: null,
  });

  const tasks = [
    task({ session_id: 'mvs_done', assigned_at_ms: t0, updated_at_ms: t2, goal: '造一枚火箭', user_words: '帮我造火箭', done_when: ['火箭能飞'], completion_state: 'completed', completion_by: 'bunny', completion_at_ms: t2, completion_summary: '火箭造好了', review_session_id: 'mvs_main', review_summary: '验收通过' }),
    task({ session_id: 'mvs_running', assigned_at_ms: now - 10 * 60 * 1000, updated_at_ms: now - 60 * 1000, goal: '正在跑的任务' }),
    task({ session_id: 'mvs_waiting', assigned_at_ms: t1, updated_at_ms: t1, goal: '等你回答的任务' }),
    task({ session_id: 'mvs_reviewing', assigned_at_ms: t1, updated_at_ms: t1 + 1000, goal: '待验收的任务' }),
    task({ session_id: 'mvs_stalled', assigned_at_ms: t1, updated_at_ms: t1, goal: '卡住的任务' }),
    task({ session_id: 'mvs_queued', assigned_at_ms: t1, updated_at_ms: t1, goal: '排队中的任务', pending_start_queued_at_ms: t1, pending_start_content: '等前面那个跑完' }),
    task({ session_id: 'mvs_paused', assigned_at_ms: t0 - 10 * HOUR, updated_at_ms: t0 - 9 * HOUR, goal: '停着的任务' }),
    task({ session_id: 'mvs_taken', assigned_at_ms: t0, updated_at_ms: t1, goal: '被换手的任务', completion_state: 'taken_over', completion_at_ms: t1, assigner_session_id: 'mvs_reviewing' }),
  ];

  for (const row of tasks) insert(bunny, 'local_runtime_assignment_tasks', row);
  for (const row of sessions) insert(bunny, 'local_runtime_task_space_sessions', { session_id: row.session_id, space_id: SPACE_ID });

  const event = (taskId, seq, type, at, payload) => insert(bunny, 'local_runtime_assignment_task_events', {
    task_id: taskId, seq, type, created_at_ms: at, payload_json: JSON.stringify(payload || {}),
  });

  event('tsk_mvs_done', 1, 'task.opened', t0, { assigner: 'bunny', execLocation: 'local' });
  event('tsk_mvs_done', 2, 'task.round_ended', t0 + 2 * 60 * 1000, { state: 'running' });
  event('tsk_mvs_done', 3, 'task.reported', t2 - 2 * 60 * 1000, { reviewing: true });
  event('tsk_mvs_done', 4, 'task.details_set', t2 - 60 * 1000, {
    details: {
      completionReason: '按计划完成',
      completionDeliverables: ['D:/交付/火箭图纸.md'],
      completionArtifacts: ['D:/交付/推进器.step'],
      completionEvidence: ['D:/交付/试飞记录.txt'],
      successorSessionId: 'mvs_running',
    },
  });
  event('tsk_mvs_done', 5, 'review.finished', t2 - 30 * 1000, { result: 'passed', attempt: 1 });
  event('tsk_mvs_done', 6, 'task.closed', t2, { state: 'completed', by: 'bunny', reason: '按计划完成', rounds: 2, userTurns: 1, durationMs: 2 * HOUR, totalTokens: 1234 });
  event('tsk_mvs_reviewing', 1, 'task.opened', t1, {});
  event('tsk_mvs_reviewing', 2, 'task.reported', t1 + 1000, { reviewing: true });
  event('tsk_mvs_stalled', 1, 'task.opened', t1, {});
  event('tsk_mvs_stalled', 2, 'task.stalled', t1 + 500, { kind: 'repeated_error' });
  event('tsk_mvs_running', 1, 'task.opened', now - 10 * 60 * 1000, {});
  event('tsk_mvs_waiting', 1, 'task.opened', t1, {});
  event('tsk_mvs_queued', 1, 'task.opened', t1, {});
  event('tsk_mvs_paused', 1, 'task.opened', t0 - 10 * HOUR, {});
  event('tsk_mvs_taken', 1, 'task.opened', t0, {});
  event('tsk_mvs_taken', 2, 'task.reassigned', t1, { reason: 'decision' });
  bunny.close();

  const runtime = new DatabaseSync(runtimeDb);
  runtime.exec(RUNTIME_SCHEMA);
  for (const row of sessions) insert(runtime, 'local_runtime_sessions', row);
  insert(runtime, 'agents', { agent_name: 'bunny', agent_role: 'bunny', main_session_id: 'mvs_main' });

  const rows = [
    message({ id: 1, session_id: 'mvs_done', role: 'user', turn_id: 'turn-1', at: t0 + 60 * 1000, msg_type: 1, content: '帮我造一枚火箭' }),
    message({
      id: 2, session_id: 'mvs_done', role: 'assistant', turn_id: 'turn-1', at: t0 + 2 * 60 * 1000, msg_type: 2,
      content: '先画图纸', thinking: '先出图纸再动手',
      calls: [call('c1', 'todowrite', 2, todos([{ content: '画图纸', status: 'completed', priority: 'high' }, { content: '制作元件', status: 'in_progress', priority: 'medium' }, { content: '组装推进器', status: 'pending', priority: 'medium' }]))],
    }),
    message({
      id: 3, session_id: 'mvs_done', role: 'assistant', turn_id: 'turn-2', at: t1 + 60 * 1000, msg_type: 2,
      calls: [call('c2', 'read', 2, { path: '图纸.md' }, '图纸内容')],
    }),
    message({
      id: 4, session_id: 'mvs_done', role: 'assistant', turn_id: 'turn-2', at: t2 - 60 * 1000, msg_type: 2,
      content: '元件和推进器都做完了',
      calls: [
        call('c3', 'todowrite', 2, todos([{ content: '画图纸', status: 'completed', priority: 'high' }, { content: '制作元件', status: 'completed', priority: 'medium' }, { content: '组装推进器', status: 'completed', priority: 'medium' }])),
        call('c4', 'write', 3, { path: '推进器.step' }, '写入失败'),
      ],
    }),
    message({ id: 5, session_id: 'mvs_done', role: 'system', turn_id: null, at: t2 - 30 * 1000, msg_type: 3, content: JSON.stringify({ type: 'task.closed' }) }),
    message({ id: 6, session_id: 'mvs_running', role: 'assistant', turn_id: 'turn-1', at: now - 60 * 1000, msg_type: 2, content: '正在跑' }),
  ];
  for (const row of rows) insert(runtime, 'local_runtime_message_rows', row);

  insert(runtime, 'local_runtime_session_assets', { id: 1, session_id: 'mvs_done', asset_key: 'k1', source_tag: 'deliver-assets', name: '火箭图纸.md', path: 'D:/交付/火箭图纸.md', asset_type: 'file', role: 'deliverable', created_at_ms: t2 - 60 * 1000 });
  insert(runtime, 'local_runtime_session_assets', { id: 2, session_id: 'mvs_done', asset_key: 'k2', source_tag: 'media', name: '试飞.png', path: 'D:/交付/试飞.png', asset_type: 'image', role: 'asset', created_at_ms: t2 - 30 * 1000 });
  // 一个真存在的产物，面板才能真的读出元信息、字节和预览。
  const realArtifact = path.join(home, '交付', '火箭图纸.md');
  fs.mkdirSync(path.dirname(realArtifact), { recursive: true });
  fs.writeFileSync(realArtifact, '# 火箭图纸\n\n- 先画图纸\n- 再做推进器\n', 'utf8');
  insert(runtime, 'local_runtime_session_assets', { id: 3, session_id: 'mvs_done', asset_key: 'k3', source_tag: 'deliver-assets', name: '真实图纸.md', path: realArtifact, asset_type: 'file', role: 'deliverable', created_at_ms: t2 - 20 * 1000 });

  const ask = (requestId, sessionId, at, title, question) => insert(runtime, 'questionnaire_requests', {
    request_id: requestId,
    session_id: sessionId,
    agent_name: 'bunny',
    msg_id: `msg_${requestId}`,
    status: 'pending',
    created_at: at,
    request_json: JSON.stringify({
      title,
      countdownSeconds: 0,
      steps: [{
        id: 's1', header: '', question, description: '', selectionMode: 'single', allowOther: false, required: true,
        options: [{ id: 'o1', label: '先画图纸', description: '', recommended: true }, { id: 'o2', label: '直接开造', description: '', recommended: false }],
      }],
    }),
    response_mode: 'blocking',
  });
  ask('q-task', 'mvs_waiting', t1, '推进器怎么装', '推进器先装哪个？');
  ask('q-main', 'mvs_main', now - 5 * 60 * 1000, '下一步怎么走', '先做哪一件？');
  insert(runtime, 'questionnaire_requests', {
    request_id: 'q-answered', session_id: 'mvs_main', agent_name: 'bunny', msg_id: 'msg_answered',
    status: 'answered', created_at: t0, request_json: JSON.stringify({ title: '已答', steps: [] }), response_mode: 'blocking',
  });
  runtime.close();

  const spaceDir = path.join(spacesDir, `测试事项-${SPACE_ID}`);
  fs.mkdirSync(path.join(spaceDir, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(spaceDir, 'meta.json'), JSON.stringify({ name: '测试事项', created_at_ms: t0 - HOUR }), 'utf8');
  fs.writeFileSync(path.join(spaceDir, 'context.md'), [
    '<goal>把火箭造出来</goal>',
    '<summary>',
    '## 最新进展',
    '火箭已经造好，试飞通过',
    '',
    '## 推进建议',
    '- 下一步可以造第二枚',
    '',
    '## 约定',
    '- 每轮先出图纸',
    '',
    '## 待定问题',
    '- 第二枚要不要换燃料',
    '',
    '## 下一步',
    '- 准备第二枚的图纸',
    '</summary>',
    '',
  ].join('\n'), 'utf8');
  fs.writeFileSync(path.join(spaceDir, 'artifacts', 'a1.link.json'), JSON.stringify({
    title: '火箭图纸', session_id: 'mvs_done', path: 'D:/交付/火箭图纸.md', run_location: 'local', created_at_ms: t2 - 60 * 1000,
  }), 'utf8');

  return {
    home,
    realArtifact,
    paths: { bunnyDb, runtimeDb, spacesDir },
    times: { t0, t1, t2, now },
  };
}
