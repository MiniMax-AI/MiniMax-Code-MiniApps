// Bunny 对话与面板的联动同步：Bunny 那边一变，面板这边要跟着变。
//
// 全程只读 Bunny 的库：下面那些「模拟 Bunny 的动作」是测试自己直接写合成库，
// 不是面板写的。最后一条会证明：面板跑完全部接口，Bunny 的库与镜像一个字节都没变。

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { boot, get, snapshotDir } from './helpers.mjs';
import { makeBunnyHome, SPACE_ID } from './fixture.mjs';

const fixture = makeBunnyHome();
const panel = await boot({ home: fixture.home });
const { port } = panel;

after(async () => { await panel.handle.dispose(); });

const runtimeDb = path.join(fixture.home, 'v2', 'sqlite', 'runtime-state.sqlite');
const bunnyDb = path.join(fixture.home, 'bunny', 'data', 'bunny.sqlite');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// 面板对待答问卷与任务基础数据有 2 秒缓存，改完数据要等它过期才看得到新值。
const CACHE = 2200;
const listOf = (body) => (Array.isArray(body) ? body : (body.items || []));

test('联动：Bunny 那边有两条待答问卷，面板的「需要你」就列这两条，已答的不在', async () => {
  const res = await get(port, '/api/needs');
  assert.equal(res.status, 200);
  const sessions = listOf(res.body).map((need) => need.session_id).sort();
  assert.deepEqual(sessions, ['mvs_main', 'mvs_waiting'], '主对话一条、任务会话一条，已答的那条不算');
  assert.equal(res.body.total, 2);
});

test('联动：Bunny 里回答了问卷，面板这边少一条，计数也跟着少', async () => {
  const db = new DatabaseSync(runtimeDb);
  db.prepare("update questionnaire_requests set status = 'answered' where request_id = 'q-main'").run();
  db.close();
  await wait(CACHE);
  const res = await get(port, '/api/needs');
  const sessions = listOf(res.body).map((need) => need.session_id);
  assert.deepEqual(sessions, ['mvs_waiting'], '答掉的那条不该再出现在「需要你」里');
  const home = await get(port, '/api/home');
  assert.equal(home.body.counts.needs, 1, '概览上的「需要你」也要跟着少');
});

test('联动：Bunny 新派一个任务，面板的任务列表和宏观计数都跟着多', async () => {
  const before = await get(port, '/api/home');
  const now = Date.now();
  const bunny = new DatabaseSync(bunnyDb);
  bunny.prepare(`insert into local_runtime_assignment_tasks (
      task_id, session_id, assigner_session_id, assigner_agent_name, depth, via, report_back,
      assigned_at_ms, updated_at_ms, revision, goal, user_words, done_when_json,
      completion_state, completion_by, completion_at_ms, completion_summary,
      review_session_id, review_summary, pending_start_content, pending_start_queued_at_ms,
      pending_start_attachments_json, origin_channel_json
    ) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    'tsk_mvs_new', 'mvs_new', 'mvs_main', 'bunny', 1, 'assign', 1,
    now, now, 1, '刚派出去的新任务', '', '[]',
    null, null, null, null, null, null, null, null, null, null,
  );
  bunny.prepare('insert into local_runtime_task_space_sessions (session_id, space_id) values (?, ?)').run('mvs_new', SPACE_ID);
  bunny.prepare('insert into local_runtime_assignment_task_events (task_id, seq, type, created_at_ms, payload_json) values (?,?,?,?,?)')
    .run('tsk_mvs_new', 1, 'task.opened', now, '{}');
  bunny.close();
  const runtime = new DatabaseSync(runtimeDb);
  runtime.prepare(`insert into local_runtime_sessions (
      session_id, title, status, session_type, session_kind, purpose, agent_name, workspace_dir,
      created_at_ms, updated_at_ms, archived, visibility, error_message
    ) values (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    'mvs_new', '刚派出去的新任务', 'started', 'task', 'task', '', 'bunny', '',
    now, now, 0, 'visible', null,
  );
  runtime.close();
  await wait(CACHE);
  const list = await get(port, '/api/tasks?state=active&limit=100');
  const ids = listOf(list.body).map((task) => task.task_id);
  assert.ok(ids.includes('tsk_mvs_new'), '新任务要出现在面板的交办列表里');
  const after = await get(port, '/api/home');
  assert.equal(after.body.counts.tasks, before.body.counts.tasks + 1, '总任务数要加一');
  assert.equal(after.body.counts.running, before.body.counts.running + 1, '在跑的也要加一');
});

test('联动：Bunny 里任务停了、也没新动作了，面板这条任务的状态也跟着重算', async () => {
  const before = await get(port, '/api/tasks/tsk_mvs_running');
  assert.equal(before.body.session.status, 'started');
  assert.equal(before.body.state_label, '进行中');
  // 要让它真的停下来：会话不跑了，任务、事件、会话的最后动作时间都挪到窗口之外。
  // 面板的规则是「会话在跑」或「最近 15 分钟内有新动作」都算进行中，两者都满足才真的停。
  const old = Date.now() - 60 * 60 * 1000;
  const runtime = new DatabaseSync(runtimeDb);
  runtime.prepare("update local_runtime_sessions set status = 'idle', updated_at_ms = ? where session_id = 'mvs_running'")
    .run(old);
  runtime.close();
  const bunny = new DatabaseSync(bunnyDb);
  bunny.prepare('update local_runtime_assignment_tasks set updated_at_ms = ? where task_id = ?').run(old, 'tsk_mvs_running');
  bunny.prepare('update local_runtime_assignment_task_events set created_at_ms = ? where task_id = ?').run(old, 'tsk_mvs_running');
  bunny.close();
  await wait(CACHE);
  const after = await get(port, '/api/tasks/tsk_mvs_running');
  assert.equal(after.body.session.status, 'idle', '会话状态是直读的，必须跟着变');
  assert.equal(after.body.state_label, '已暂停', '状态标签是面板按 Bunny 的状态算出来的，也要跟着重算');
  assert.equal(after.body.state_why, '没有新动作，停在这里');
});

test('联动：数据变了，轮询用的版本号就跟着变', async () => {
  const before = await get(port, '/api/pulse');
  const runtime = new DatabaseSync(runtimeDb);
  runtime.prepare('update local_runtime_sessions set updated_at_ms = ? where session_id = ?')
    .run(Date.now() + 1000, 'mvs_main');
  runtime.close();
  const after = await get(port, '/api/pulse');
  assert.notEqual(after.body.version, before.body.version,
    '版本号变了，面板才知道要刷新');
});

test('只读：面板跑完全部接口，Bunny 的库与镜像一个字节都没变', async () => {
  // 快照在「模拟 Bunny 的动作」之后取：再往回比，就会把测试自己写的改动算成面板写的。
  const before = await snapshotDir(fixture.home);
  const routes = [
    '/api/home', '/api/needs', '/api/tasks', '/api/spaces', '/api/pulse',
    '/api/calendar', '/api/runtime', '/api/tasks/tsk_mvs_running', '/api/spaces/' + SPACE_ID,
  ];
  for (const route of routes) {
    const res = await get(port, route);
    assert.equal(res.status, 200, route + ' 应该 200');
  }
  const after = await snapshotDir(fixture.home);
  assert.deepEqual(after, before, '面板跑完一轮，Bunny 的库与镜像必须一个字节都不变');
});
