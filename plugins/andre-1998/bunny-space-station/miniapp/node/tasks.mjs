// @ts-check
// 任务与事项：把 Bunny 的任务表、事件链、会话、消息行拼成「可以一层层点开」的结构。
// 只读查询；所有派生（状态、阶段、步骤）都在这里算，页面只负责画。

import { SourceError, clip, dayKeyOf, safeJson } from './bunny-db.mjs';

const LIST_COLUMNS = `
  task_id, session_id, assigner_session_id, assigner_agent_name, depth, via, report_back,
  assigned_at_ms, updated_at_ms, revision,
  substr(goal, 1, 420) as goal_brief,
  substr(user_words, 1, 240) as user_words_brief,
  completion_state, completion_by, completion_at_ms,
  substr(completion_summary, 1, 420) as summary_brief,
  review_session_id, substr(review_summary, 1, 320) as review_brief,
  pending_start_queued_at_ms, substr(pending_start_content, 1, 320) as pending_start_brief
`;

const DETAIL_COLUMNS = `
  task_id, session_id, assigner_session_id, assigner_agent_name, depth, via, report_back,
  assigned_at_ms, updated_at_ms, revision, goal, user_words, done_when_json,
  completion_state, completion_by, completion_at_ms, completion_summary,
  review_session_id, review_summary, pending_start_content, pending_start_queued_at_ms,
  pending_start_attachments_json, origin_channel_json
`;

const SESSION_COLUMNS = `
  session_id, title, status, session_type, session_kind, purpose, agent_name, workspace_dir,
  created_at_ms, updated_at_ms, archived, visibility, error_message
`;

/** 任务状态口径（页面与设置页共用同一套文案）。 */
export const TASK_STATES = {
  running: { label: '进行中', tone: 'live' },
  queued: { label: '排队中', tone: 'wait' },
  waiting: { label: '等你回答', tone: 'ask' },
  reviewing: { label: '待验收', tone: 'wait' },
  paused: { label: '已暂停', tone: 'hold' },
  done: { label: '已完成', tone: 'done' },
  stalled: { label: '卡住了', tone: 'bad' },
  taken_over: { label: '已换任务接手', tone: 'hold' },
};

/** 宿主里的工具调用状态枚举：1 开始 / 2 成功 / 3 失败 / 4 准备中 / 5 已就绪。 */
export const TOOL_STATUS = { 1: '开始', 2: '成功', 3: '失败', 4: '准备中', 5: '已就绪' };

const RECENT_WINDOW_MS = 24 * 60 * 60 * 1000;
/** 会话没标 started 但最近还有新动作，也算「进行中」。 */
const ACTIVE_WINDOW_MS = 15 * 60 * 1000;
const REVIEW_EVENTS = new Set([
  'review.finished', 'review.redelivered', 'review.retries_set',
  'task.verdict_recorded', 'task.verdict_delivered', 'task.verdict_review_abandoned',
]);

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

function placeholders(count) {
  return new Array(count).fill('?').join(',');
}

function isReviewing(lastEvent) {
  if (!lastEvent) return false;
  if (lastEvent.type === 'task.reported') return Boolean(lastEvent.payload && lastEvent.payload.reviewing);
  return REVIEW_EVENTS.has(lastEvent.type);
}

/**
 * 状态推导（只读派生，不是 Bunny 的官方枚举）：
 *  - 已完成 / 已换任务接手：completion_state 直接给
 *  - 排队中：有 pending_start（还没被放行开跑）
 *  - 卡住了：会话报错，或最后一条事件是 task.stalled
 *  - 等你回答：这个任务的会话上挂着待答问卷
 *  - 待验收：已回报且 Bunny 正在验收
 *  - 进行中：会话 started，或最近 15 分钟内还有新动作
 *  - 已暂停：没完成、也没新动作 —— 停在这里，可以接着跑
 */
export function deriveTaskState(task, session, lastEvent, signals = {}) {
  if (task.completion_state === 'completed') return 'done';
  if (task.completion_state === 'taken_over') return 'taken_over';
  if (task.pending_start_queued_at_ms) return 'queued';
  const sessionStatus = session && session.status ? String(session.status) : null;
  if (sessionStatus === 'error' || sessionStatus === 'aborted') return 'stalled';
  if (lastEvent && lastEvent.type === 'task.stalled') return 'stalled';
  if (signals.pendingAsk) return 'waiting';
  if (isReviewing(lastEvent)) return 'reviewing';
  if (sessionStatus === 'started') return 'running';
  if (signals.lastActivityMs && Date.now() - signals.lastActivityMs <= ACTIVE_WINDOW_MS) return 'running';
  return 'paused';
}

function stateWhy(state, task, session, lastEvent, signals) {
  switch (state) {
    case 'done': return task.completion_at_ms ? 'Bunny 已验收结案' : '已标记完成';
    case 'taken_over': return '中途换成了另一个任务接手';
    case 'queued': return '已排队，还没放行开跑';
    case 'stalled':
      if (session && session.error) return `会话出错：${clip(session.error, 80)}`;
      if (lastEvent && lastEvent.payload && lastEvent.payload.kind) return `卡在：${lastEvent.payload.kind}`;
      return '会话已中断';
    case 'waiting': return 'Bunny 在等你回答问卷';
    case 'reviewing': return '已回报，Bunny 正在验收';
    case 'running':
      return signals && signals.sessionStatus === 'started' ? '会话正在跑' : '最近 15 分钟内还有新动作';
    default: return '没有新动作，停在这里';
  }
}

export function createTasks(data, mirror) {
  function sessionsById(ids) {
    const map = new Map();
    const unique = [...new Set(ids.filter(Boolean))];
    for (const part of chunk(unique, 200)) {
      const rows = data.runtime.all(
        `select ${SESSION_COLUMNS} from local_runtime_sessions where session_id in (${placeholders(part.length)})`,
        ...part,
      );
      for (const row of rows) map.set(row.session_id, row);
    }
    return map;
  }

  function spaceBySession() {
    const rows = data.bunny.all('select session_id, space_id from local_runtime_task_space_sessions');
    const map = new Map();
    for (const row of rows) map.set(row.session_id, row.space_id);
    return map;
  }

  function spacesById() {
    const rows = data.bunny.all(
      'select id, name, color, objective, projects_json, status, created_at_ms, updated_at_ms from local_runtime_task_spaces',
    );
    const map = new Map();
    for (const row of rows) {
      map.set(row.id, {
        id: row.id,
        name: row.name,
        color: row.color,
        objective: row.objective || '',
        projects: safeJson(row.projects_json, []) || [],
        status: row.status,
        created_at_ms: row.created_at_ms,
        updated_at_ms: row.updated_at_ms,
      });
    }
    return map;
  }

  function lastEvents() {
    const rows = data.bunny.all(`
      select task_id, type, created_at_ms, substr(payload_json, 1, 260) as payload
      from (
        select task_id, type, created_at_ms, payload_json,
               row_number() over (partition by task_id order by seq desc) as rn
        from local_runtime_assignment_task_events
      ) where rn = 1
    `);
    const map = new Map();
    for (const row of rows) {
      map.set(row.task_id, { type: row.type, at_ms: row.created_at_ms, payload: safeJson(row.payload, null) });
    }
    return map;
  }

  function pendingAskSessions() {
    return data.cached('asks:pending', 2000, () => {
      const rows = data.runtime.all("select session_id from questionnaire_requests where status = 'pending'");
      return new Set(rows.map((row) => row.session_id).filter(Boolean));
    });
  }

  /**
   * Bunny 主对话：任务卡片就挂在这个会话里（「在对话中定位」要打开的就是它）。
   * 先查表在不在，老库没有 agents 表时不去硬撞——撞一次会把会话库连接打掉 5 秒。
   */
  function bunnyMainSessionId() {
    return data.cached('bunny:main-session', 5000, () => {
      try {
        const table = data.runtime.get("select 1 as ok from sqlite_master where type = 'table' and name = 'agents'");
        if (!table) return null;
        const row = data.runtime.get("select main_session_id from agents where agent_name = 'bunny' or agent_role = 'bunny' limit 1");
        return row && row.main_session_id ? String(row.main_session_id) : null;
      } catch {
        return null;
      }
    });
  }

  function shapeTask(task, session, space, lastEvent, asks) {
    const sessionStatus = session && session.status ? String(session.status) : null;
    const lastActivityMs = Math.max(
      Number(task.updated_at_ms) || 0,
      Number(session && session.updated_at_ms) || 0,
      Number(lastEvent && lastEvent.at_ms) || 0,
    ) || null;
    const signals = { pendingAsk: asks.has(task.session_id), lastActivityMs, sessionStatus };
    const state = deriveTaskState(task, session, lastEvent, signals);
    return {
      task_id: task.task_id,
      session_id: task.session_id,
      state,
      state_label: TASK_STATES[state].label,
      state_why: stateWhy(state, task, session, lastEvent, signals),
      goal: task.goal_brief || '',
      user_words: task.user_words_brief || '',
      summary: task.summary_brief || '',
      review: task.review_brief || '',
      assigned_at_ms: task.assigned_at_ms,
      updated_at_ms: task.updated_at_ms,
      last_activity_ms: lastActivityMs,
      completion_at_ms: task.completion_at_ms || null,
      completion_by: task.completion_by || null,
      depth: task.depth,
      via: task.via,
      revision: task.revision,
      report_back: Boolean(task.report_back),
      pending_start: task.pending_start_queued_at_ms
        ? { queued_at_ms: task.pending_start_queued_at_ms, content: task.pending_start_brief || '' }
        : null,
      last_event: lastEvent,
      session: session
        ? {
            session_id: session.session_id,
            title: session.title || '',
            status: session.status,
            archived: Boolean(session.archived),
            visibility: session.visibility,
            updated_at_ms: session.updated_at_ms,
            error: session.error_message || null,
          }
        : null,
      space: space ? { id: space.id, name: space.name, color: space.color } : null,
    };
  }

  /** 任务全量底表（241 行量级），列表、计数、日历都从这一份派生。 */
  function baseTasks() {
    return data.cached('tasks:base', 2000, () => {
      const rows = data.bunny.all(`select ${LIST_COLUMNS} from local_runtime_assignment_tasks order by assigned_at_ms desc`);
      const sessions = sessionsById(rows.map((r) => r.session_id));
      const spaceOf = spaceBySession();
      const spaces = spacesById();
      const events = lastEvents();
      const asks = pendingAskSessions();
      return rows.map((task) => shapeTask(
        task,
        sessions.get(task.session_id) || null,
        spaces.get(spaceOf.get(task.session_id)) || null,
        events.get(task.task_id) || null,
        asks,
      ));
    });
  }

  function isRecent(task, now) {
    return task.state === 'done' && task.completion_at_ms && now - task.completion_at_ms <= RECENT_WINDOW_MS;
  }

  function matchesQuery(task, query) {
    if (!query) return true;
    const needle = query.toLowerCase();
    const hay = [
      task.goal, task.user_words, task.summary, task.session ? task.session.title : '',
      task.space ? task.space.name : '',
    ].join(' ').toLowerCase();
    return hay.includes(needle);
  }

  function listTasks(filter = {}) {
    const now = Date.now();
    const all = baseTasks();
    const state = filter.state || 'active';
    let rows = all;
    if (filter.space) rows = rows.filter((t) => t.space && t.space.id === filter.space);
    if (filter.day) {
      rows = rows.filter((t) => dayKeyOf(t.assigned_at_ms) === filter.day || dayKeyOf(t.completion_at_ms) === filter.day);
    }
    if (filter.query) rows = rows.filter((t) => matchesQuery(t, filter.query));
    if (state === 'active') rows = rows.filter((t) => t.state === 'running' || t.state === 'queued' || t.state === 'paused' || t.state === 'waiting' || t.state === 'reviewing');
    else if (state === 'recent') rows = rows.filter((t) => isRecent(t, now));
    else if (state === 'blocked') rows = rows.filter((t) => t.state === 'stalled' || t.state === 'taken_over');
    else if (state === 'pending') rows = rows.filter((t) => t.state === 'waiting' || t.state === 'reviewing');
    else if (state === 'doing') rows = rows.filter((t) => t.state === 'running' || t.state === 'queued');
    else if (state !== 'all') rows = rows.filter((t) => t.state === state);
    const total = rows.length;
    const limit = Math.min(Math.max(Number(filter.limit) || 60, 1), 400);
    const offset = Math.max(Number(filter.offset) || 0, 0);
    return { total, items: rows.slice(offset, offset + limit), counts: counts() };
  }

  function counts() {
    const now = Date.now();
    const all = baseTasks();
    const tally = { running: 0, queued: 0, waiting: 0, reviewing: 0, paused: 0, done: 0, stalled: 0, taken_over: 0, recent: 0, all: all.length };
    for (const task of all) {
      tally[task.state] = (tally[task.state] || 0) + 1;
      if (isRecent(task, now)) tally.recent += 1;
    }
    return tally;
  }

  function listSpaces() {
    const spaces = [...spacesById().values()];
    const tasks = baseTasks();
    const bySpace = new Map();
    for (const task of tasks) {
      if (!task.space) continue;
      const bucket = bySpace.get(task.space.id) || { total: 0, active: 0, last_at_ms: 0 };
      bucket.total += 1;
      if (task.state !== 'done' && task.state !== 'taken_over') bucket.active += 1;
      bucket.last_at_ms = Math.max(bucket.last_at_ms, task.assigned_at_ms || 0, task.completion_at_ms || 0);
      bySpace.set(task.space.id, bucket);
    }
    return spaces
      .map((space) => {
        const bucket = bySpace.get(space.id) || { total: 0, active: 0, last_at_ms: 0 };
        return {
          ...space,
          task_total: bucket.total,
          task_active: bucket.active,
          last_at_ms: bucket.last_at_ms,
          brief: mirror ? mirror.brief(space.id) : null,
        };
      })
      .sort((a, b) => (b.last_at_ms || 0) - (a.last_at_ms || 0));
  }

  function getSpace(spaceId) {
    const space = spacesById().get(spaceId);
    if (!space) return null;
    const tasks = baseTasks().filter((t) => t.space && t.space.id === spaceId);
    return {
      ...space,
      tasks: tasks.slice(0, 120),
      task_total: tasks.length,
      mirror: mirror ? mirror.readSpace(spaceId) : null,
    };
  }

  function taskRow(taskId) {
    return data.bunny.get(
      `select ${DETAIL_COLUMNS} from local_runtime_assignment_tasks where task_id = ?`,
      taskId,
    ) || null;
  }

  function taskEvents(taskId) {
    const rows = data.bunny.all(
      'select seq, type, created_at_ms, payload_json from local_runtime_assignment_task_events where task_id = ? order by seq',
      taskId,
    );
    return rows.map((row) => ({
      seq: row.seq,
      type: row.type,
      at_ms: row.created_at_ms,
      payload: safeJson(row.payload_json, null),
    }));
  }

  function deliverables(taskId, sessionId, events) {
    const out = new Map();
    let reason = null;
    let successorSessionId = null;
    for (const event of events) {
      if (event.type !== 'task.details_set' || !event.payload || !event.payload.details) continue;
      const details = event.payload.details;
      if (details.completionReason) reason = String(details.completionReason);
      if (details.successorSessionId) successorSessionId = String(details.successorSessionId);
      for (const [kind, label] of [['completionDeliverables', 'deliverable'], ['completionArtifacts', 'artifact'], ['completionEvidence', 'evidence']]) {
        for (const item of details[kind] || []) {
          if (typeof item !== 'string' || !item) continue;
          out.set(item, { path: item, name: item.split(/[\\/]/).pop(), kind: label });
        }
      }
    }
    const assets = data.runtime.all(
      `select asset_key, source_tag, name, path, asset_type, role, created_at_ms
       from local_runtime_session_assets where session_id = ? order by id desc limit 60`,
      sessionId,
    );
    for (const asset of assets) {
      const key = asset.path || asset.asset_key;
      if (!key) continue;
      out.set(key, {
        path: key,
        name: asset.name || key.split(/[\\/]/).pop(),
        kind: asset.source_tag === 'deliver-assets' ? 'deliverable' : 'asset',
        asset_type: asset.asset_type || null,
        at_ms: asset.created_at_ms || null,
      });
    }
    return { items: [...out.values()], reason, successorSessionId };
  }

  function turnsOf(sessionId) {
    const rows = data.runtime.all(
      `select turn_id, count(*) as rows, min(created_at_ms) as t0, max(created_at_ms) as t1,
              sum(case when role = 'assistant' then 1 else 0 end) as assistant_rows
       from local_runtime_message_rows where session_id = ? group by turn_id order by t0`,
      sessionId,
    );
    const heads = data.runtime.all(
      `select id, turn_id, created_at_ms, substr(json_extract(data_json, '$.msg_content'), 1, 220) as content
       from local_runtime_message_rows where session_id = ? and role = 'assistant' order by id limit 1500`,
      sessionId,
    );
    const headOf = new Map();
    for (const row of heads) {
      if (!row.turn_id || headOf.has(row.turn_id)) continue;
      if (row.content && String(row.content).trim()) headOf.set(row.turn_id, String(row.content));
    }
    const toolRows = data.runtime.all(
      `select m.turn_id as turn_id, j.value->>'$.tool_name' as tool_name, count(*) as n
       from local_runtime_message_rows m, json_each(m.data_json, '$.tool_calls') j
       where m.session_id = ? group by m.turn_id, tool_name`,
      sessionId,
    );
    const toolsOf = new Map();
    for (const row of toolRows) {
      if (!row.turn_id) continue;
      const bucket = toolsOf.get(row.turn_id) || new Map();
      bucket.set(row.tool_name, Number(row.n) || 0);
      toolsOf.set(row.turn_id, bucket);
    }
    return rows.map((row, index) => {
      const tools = toolsOf.get(row.turn_id) || new Map();
      return {
        turn_id: row.turn_id || `__无轮次_${index}`,
        index: index + 1,
        rows: Number(row.rows) || 0,
        assistant_rows: Number(row.assistant_rows) || 0,
        started_at_ms: row.t0,
        ended_at_ms: row.t1,
        head: headOf.get(row.turn_id) || '',
        tools: [...tools.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
        tool_total: [...tools.values()].reduce((sum, n) => sum + n, 0),
      };
    });
  }

  function windowStats(sessionId, from, to) {
    const where = ['session_id = ?'];
    const params = [sessionId];
    if (from) { where.push('created_at_ms >= ?'); params.push(from); }
    if (to) { where.push('created_at_ms <= ?'); params.push(to); }
    const rows = data.runtime.get(`select count(*) as n from local_runtime_message_rows where ${where.join(' and ')}`, ...params);
    const calls = data.runtime.get(
      `select count(*) as n from local_runtime_message_rows m, json_each(m.data_json, '$.tool_calls') j
       where ${where.map((part) => `m.${part}`).join(' and ')}`,
      ...params,
    );
    return { steps: Number(rows && rows.n) || 0, calls: Number(calls && calls.n) || 0 };
  }

  /**
   * 阶段清单：直接取任务会话里 Bunny 自己写的 todowrite 快照（最后一次为准）。
   * 时间窗由快照推断：上一批标完成的时刻 → 这一批标完成的时刻。Bunny 常常一次更新把几条一起标完成，
   * 那些条目就归到同一组、共用一个时间窗，页面如实说明是推断出来的。
   */
  function planOf(sessionId, startedAtMs) {
    const rows = data.runtime.all(
      `select m.created_at_ms as at_ms, j.value->>'$.tool_call_args' as args
       from local_runtime_message_rows m, json_each(m.data_json, '$.tool_calls') j
       where m.session_id = ? and j.value->>'$.tool_name' = 'todowrite'
       order by m.id`,
      sessionId,
    );
    const endedAt = new Map();
    let last = null;
    for (const row of rows) {
      const parsed = safeJson(row.args, null);
      const todos = parsed && Array.isArray(parsed.todos) ? parsed.todos : null;
      if (!todos) continue;
      last = { at_ms: row.at_ms, todos };
      for (const todo of todos) {
        const content = String(todo && todo.content ? todo.content : '').trim();
        if (!content) continue;
        if (todo.status === 'completed' && !endedAt.has(content)) endedAt.set(content, row.at_ms);
      }
    }
    if (!last) return null;
    const items = [];
    for (const todo of last.todos) {
      const content = String(todo && todo.content ? todo.content : '').trim();
      if (!content) continue;
      items.push({
        content,
        status: todo.status || 'pending',
        priority: todo.priority || null,
        ended_at_ms: endedAt.has(content) ? endedAt.get(content) : null,
      });
    }
    if (!items.length) return null;
    for (let i = 0; i < items.length; i += 1) {
      if (items[i].ended_at_ms !== null) continue;
      const next = items.slice(i + 1).find((item) => item.ended_at_ms !== null);
      items[i].ended_at_ms = next ? next.ended_at_ms : null;
    }
    // Bunny 写清单的顺序不等于完成顺序（常有条目先做后面的、再回头补前面的）。
    // 按完成时刻排一遍再分组，组与组的时间窗才不会倒挂、也不会互相重叠。
    const ordered = [...items].sort((a, b) => {
      if (a.ended_at_ms === b.ended_at_ms) return 0;
      if (a.ended_at_ms === null) return 1;
      if (b.ended_at_ms === null) return -1;
      return a.ended_at_ms - b.ended_at_ms;
    });
    const groups = [];
    let cursor = startedAtMs || null;
    for (const item of ordered) {
      const tail = groups[groups.length - 1];
      if (tail && tail.ended_at_ms === item.ended_at_ms) {
        tail.items.push({ content: item.content, status: item.status, priority: item.priority });
      } else {
        groups.push({
          started_at_ms: cursor,
          ended_at_ms: item.ended_at_ms,
          items: [{ content: item.content, status: item.status, priority: item.priority }],
        });
        cursor = item.ended_at_ms === null ? cursor : item.ended_at_ms;
      }
    }
    const shaped = groups.map((group, index) => {
      // 上一组的结束时刻就是那条把上一批标完成的 todowrite 消息，它属于上一组。
      // 从第二组起把起点后移 1 毫秒：统计和点进去看的步骤列表用同一个口径，那条消息不会被数两次。
      const fromMs = index > 0 && group.started_at_ms !== null ? group.started_at_ms + 1 : group.started_at_ms;
      const stats = windowStats(sessionId, fromMs, group.ended_at_ms);
      return {
        index: index + 1,
        started_at_ms: group.started_at_ms,
        from_ms: fromMs,
        ended_at_ms: group.ended_at_ms,
        steps: stats.steps,
        calls: stats.calls,
        items: group.items,
      };
    });
    return {
      source: 'todowrite',
      at_ms: last.at_ms,
      total: items.length,
      done: items.filter((item) => item.status === 'completed').length,
      groups: shaped,
    };
  }

  /** LIKE 里的通配符要转义：会话 id 一旦带 % 或 _，匹配就会跑偏。 */
  function likeSafe(text) {
    return String(text).replace(/([\\%_])/g, '\\$1');
  }

  /**
   * 主对话里派发任务的那条原回复。
   * 主对话那条回复带原生锚点（形如 #bunny/task/<会话段>），任务详情要能跳回它。
   * 找不到就返回 null：查不到不是错误，不该把整个详情页拖垮；数据源不可用时同样静默返回 null。
   */
  function findOrigin(taskId) {
    try {
      const task = taskRow(taskId);
      if (!task) return null;
      const taskSessionId = task.session_id ? String(task.session_id) : null;
      if (!taskSessionId) return null;
      const mainSessionId = task.assigner_session_id
        ? String(task.assigner_session_id)
        : (bunnyMainSessionId() || null);
      if (!mainSessionId) return null;
      // 主对话里先出现的是「发起任务」那条工具结果：正文是空的，锚点藏在工具返回里。
      // 真正带锚点的那句回复排在它后面，所以优先挑「正文里就有锚点」的那一行。
      const pattern = `%${likeSafe('#bunny/task/' + taskSessionId)}%`;
      const row = data.runtime.get(
        `select id, msg_id, turn_id, created_at_ms,
                json_extract(data_json, '$.msg_content') as content
         from local_runtime_message_rows
         where session_id = ? and data_json like ? escape '\\'
         order by (case when json_extract(data_json, '$.msg_content') like ? escape '\\' then 0 else 1 end), id
         limit 1`,
        mainSessionId,
        pattern,
        pattern,
      );
      if (!row) return null;
      const content = typeof row.content === 'string' ? row.content : '';
      const anchor = /#bunny\/task\/[A-Za-z0-9_-]+/.exec(content);
      return {
        session_id: mainSessionId,
        row_id: row.id,
        msg_id: row.msg_id || null,
        turn_id: row.turn_id || null,
        created_at_ms: row.created_at_ms || null,
        content: clip(content, 400),
        anchor: anchor ? anchor[0] : null,
        task_session_id: taskSessionId,
      };
    } catch {
      return null;
    }
  }

  function getTask(taskId) {
    const task = taskRow(taskId);
    if (!task) return null;
    const session = sessionsById([task.session_id]).get(task.session_id) || null;
    const spaceId = spaceBySession().get(task.session_id);
    const space = spaceId ? spacesById().get(spaceId) || null : null;
    const events = taskEvents(taskId);
    const lastEvent = events.length
      ? { type: events[events.length - 1].type, at_ms: events[events.length - 1].at_ms, payload: events[events.length - 1].payload }
      : null;
    const asks = pendingAskSessions();
    const signals = {
      pendingAsk: asks.has(task.session_id),
      lastActivityMs: Math.max(Number(task.updated_at_ms) || 0, Number(session && session.updated_at_ms) || 0, Number(lastEvent && lastEvent.at_ms) || 0) || null,
      sessionStatus: session && session.status ? String(session.status) : null,
    };
    const state = deriveTaskState(task, session, lastEvent, signals);
    const delivered = deliverables(taskId, task.session_id, events);
    const closedEvent = [...events].reverse().find((event) => event.type === 'task.closed');
    // 阶段时间窗从任务最早一条事件起算：assigned_at_ms 会在 task.reassigned 时被改写成重新派出的时刻，
    // 拿它当起点会把换手前已经干完的阶段算成「0 步」。
    const openedAtMs = events.length
      ? Math.min(...events.map((event) => Number(event.at_ms) || Number.MAX_SAFE_INTEGER))
      : null;
    return {
      task_id: task.task_id,
      session_id: task.session_id,
      state,
      state_label: TASK_STATES[state].label,
      state_why: stateWhy(state, task, session, lastEvent, signals),
      goal: task.goal || '',
      user_words: task.user_words || '',
      done_when: safeJson(task.done_when_json, []) || [],
      completion_state: task.completion_state,
      completion_by: task.completion_by,
      completion_at_ms: task.completion_at_ms,
      completion_summary: task.completion_summary || '',
      completion_reason: delivered.reason,
      successor_task_id: delivered.successorSessionId ? `tsk_${delivered.successorSessionId}` : null,
      review_summary: task.review_summary || '',
      review_session_id: task.review_session_id || null,
      assigned_at_ms: task.assigned_at_ms,
      updated_at_ms: task.updated_at_ms,
      last_activity_ms: signals.lastActivityMs,
      depth: task.depth,
      via: task.via,
      revision: task.revision,
      report_back: Boolean(task.report_back),
      assigner_session_id: task.assigner_session_id,
      assigner_agent_name: task.assigner_agent_name,
      main_session_id: bunnyMainSessionId() || task.assigner_session_id || null,
      task_session_id: task.session_id,
      origin: findOrigin(taskId),
      pending_start: task.pending_start_queued_at_ms
        ? { queued_at_ms: task.pending_start_queued_at_ms, content: task.pending_start_content || '' }
        : null,
      origin_channel: safeJson(task.origin_channel_json, null),
      session: session
        ? {
            session_id: session.session_id,
            title: session.title || '',
            status: session.status,
            archived: Boolean(session.archived),
            visibility: session.visibility,
            created_at_ms: session.created_at_ms,
            updated_at_ms: session.updated_at_ms,
            error: session.error_message || null,
            purpose: session.purpose || '',
          }
        : null,
      space: space ? { id: space.id, name: space.name, color: space.color, objective: space.objective } : null,
      closed: closedEvent && closedEvent.payload ? closedEvent.payload : null,
      events,
      deliverables: delivered.items,
      plan: planOf(task.session_id, openedAtMs || task.assigned_at_ms),
      turns: turnsOf(task.session_id),
    };
  }

  /** 步骤：一条消息一行，带工具调用摘要；可按轮次或时间窗切片，供逐层展开。 */
  function getSteps(taskId, options = {}) {
    const task = taskRow(taskId);
    if (!task) return null;
    const sessionId = task.session_id;
    const where = ['session_id = ?'];
    const params = [sessionId];
    if (options.turnId !== undefined && options.turnId !== null && options.turnId !== '') {
      if (String(options.turnId).startsWith('__无轮次_')) where.push('turn_id is null');
      else { where.push('turn_id = ?'); params.push(String(options.turnId)); }
    }
    if (options.from) { where.push('created_at_ms >= ?'); params.push(Number(options.from)); }
    if (options.to) { where.push('created_at_ms <= ?'); params.push(Number(options.to)); }
    const limit = Math.min(Math.max(Number(options.limit) || 60, 1), 300);
    const offset = Math.max(Number(options.offset) || 0, 0);
    const totalRow = data.runtime.get(
      `select count(*) as n from local_runtime_message_rows where ${where.join(' and ')}`,
      ...params,
    );
    const rows = data.runtime.all(
      `select id, msg_id, role, turn_id, created_at_ms,
              json_extract(data_json, '$.msg_type') as msg_type,
              substr(json_extract(data_json, '$.msg_content'), 1, 700) as content
       from local_runtime_message_rows where ${where.join(' and ')} order by id limit ? offset ?`,
      ...params, limit, offset,
    );
    const callsByRow = new Map();
    const ids = rows.map((row) => row.id);
    if (ids.length) {
      const calls = data.runtime.all(
        `select m.id as row_id, j.value->>'$.tool_call_id' as call_id, j.value->>'$.tool_name' as tool_name,
                j.value->>'$.tool_call_status' as status, substr(j.value->>'$.tool_call_args', 1, 320) as args
         from local_runtime_message_rows m, json_each(m.data_json, '$.tool_calls') j
         where m.id in (${placeholders(ids.length)}) order by m.id`,
        ...ids,
      );
      for (const call of calls) {
        const bucket = callsByRow.get(call.row_id) || [];
        const status = call.status === null || call.status === undefined ? null : Number(call.status);
        bucket.push({
          call_id: call.call_id,
          tool_name: call.tool_name,
          status,
          status_label: TOOL_STATUS[status] || null,
          args: call.args || '',
        });
        callsByRow.set(call.row_id, bucket);
      }
    }
    const steps = rows.map((row) => {
      const toolCalls = callsByRow.get(row.id) || [];
      const content = typeof row.content === 'string' ? row.content : '';
      const msgType = row.msg_type === null ? null : Number(row.msg_type);
      let kind = 'other';
      if (msgType === 1) kind = 'user';
      else if (msgType === 3) kind = 'event';
      else if (msgType === 2) kind = content.trim() ? 'assistant' : (toolCalls.length ? 'tools' : 'assistant');
      else if (row.role === 'system') kind = 'system';
      return {
        row_id: row.id,
        msg_id: row.msg_id,
        role: row.role,
        turn_id: row.turn_id,
        at_ms: row.created_at_ms,
        kind,
        content,
        event: kind === 'event' ? safeJson(content, null) : null,
        tool_calls: toolCalls,
      };
    });
    return { task_id: taskId, total: Number(totalRow && totalRow.n) || 0, offset, limit, steps };
  }

  function getTurn(taskId, turnId, options = {}) {
    const result = getSteps(taskId, { turnId, limit: options.limit || 120, offset: options.offset || 0 });
    if (!result) return null;
    return { task_id: taskId, turn_id: turnId, total: result.total, offset: result.offset, limit: result.limit, steps: result.steps };
  }

  function getMessage(taskId, rowId) {
    const task = taskRow(taskId);
    if (!task) return null;
    const row = data.runtime.get(
      'select id, msg_id, role, turn_id, created_at_ms, data_json from local_runtime_message_rows where id = ? and session_id = ?',
      Number(rowId),
      task.session_id,
    );
    if (!row) return null;
    const payload = safeJson(row.data_json, {}) || {};
    const calls = Array.isArray(payload.tool_calls) ? payload.tool_calls.map((call) => {
      const status = call.tool_call_status === null || call.tool_call_status === undefined ? null : Number(call.tool_call_status);
      return {
        call_id: call.tool_call_id || null,
        tool_name: call.tool_name || null,
        status,
        status_label: TOOL_STATUS[status] || null,
        parent_call_id: call.parent_tool_call_id || null,
        args: clip(typeof call.tool_call_args === 'string' ? call.tool_call_args : JSON.stringify(call.tool_call_args ?? null), 4000),
        result: clip(typeof call.tool_call_result_data === 'string' ? call.tool_call_result_data : JSON.stringify(call.tool_call_result_data ?? null), 4000),
      };
    }) : [];
    return {
      row_id: row.id,
      msg_id: row.msg_id,
      role: row.role,
      turn_id: row.turn_id,
      at_ms: row.created_at_ms,
      msg_type: payload.msg_type ?? null,
      content: clip(typeof payload.msg_content === 'string' ? payload.msg_content : JSON.stringify(payload.msg_content ?? null), 6000),
      thinking: clip(typeof payload.thinking_content === 'string' ? payload.thinking_content : '', 3000),
      tool_calls: calls,
    };
  }

  return { baseTasks, listTasks, counts, listSpaces, getSpace, getTask, getTurn, getSteps, getMessage, findOrigin, isRecent };
}

export { SourceError };
