// @ts-check
// 「需要你」：只认 Bunny 真实挂起、等人回答的问卷。有就是有，没有就是没有。

import { clip, safeJson } from './bunny-db.mjs';

const PENDING_SQL = `
  select request_id, session_id, agent_name, msg_id, status, created_at, request_json, response_mode
  from questionnaire_requests where status = 'pending' order by created_at desc
`;

function shapeStep(step) {
  return {
    id: step && step.id ? String(step.id) : null,
    header: step && step.header ? String(step.header) : '',
    question: step && step.question ? String(step.question) : '',
    description: step && step.description ? String(step.description) : '',
    selection_mode: step && step.selectionMode ? String(step.selectionMode) : 'single',
    allow_other: Boolean(step && step.allowOther),
    required: step ? step.required !== false : true,
    options: Array.isArray(step && step.options)
      ? step.options.map((option) => ({
          id: option && option.id ? String(option.id) : null,
          label: option && option.label ? String(option.label) : '',
          description: option && option.description ? String(option.description) : '',
          recommended: Boolean(option && option.recommended),
        }))
      : [],
  };
}

export function createNeeds(data, tasks) {
  function list(limit = 50) {
    const rows = data.runtime.all(PENDING_SQL);
    const items = rows.map((row) => {
      const request = safeJson(row.request_json, {}) || {};
      const steps = Array.isArray(request.steps) ? request.steps.map(shapeStep) : [];
      return {
        request_id: row.request_id,
        session_id: row.session_id,
        agent_name: row.agent_name || '',
        created_at_ms: row.created_at,
        response_mode: row.response_mode || null,
        title: request.title ? String(request.title) : '',
        countdown_seconds: Number(request.countdownSeconds) || 0,
        steps,
        step_count: steps.length,
        headline: steps.length ? clip(steps[0].question, 160) : '（问卷没有题干）',
      };
    });

    // 问卷挂在哪个会话上：主对话还是某个任务会话，决定点进去跳到哪里。
    const bySession = new Map();
    for (const task of tasks.baseTasks()) bySession.set(task.session_id, task);
    const sessionIds = [...new Set(items.map((item) => item.session_id).filter(Boolean))];
    const sessions = new Map();
    if (sessionIds.length) {
      const marks = sessionIds.map(() => '?').join(',');
      for (const row of data.runtime.all(
        `select session_id, title, status, agent_name, session_type, visibility from local_runtime_sessions where session_id in (${marks})`,
        ...sessionIds,
      )) sessions.set(row.session_id, row);
    }
    const enriched = items.map((item) => {
      const session = sessions.get(item.session_id) || null;
      const task = bySession.get(item.session_id) || null;
      return {
        ...item,
        session: session
          ? {
              session_id: session.session_id,
              title: session.title || '',
              status: session.status,
              agent_name: session.agent_name || '',
              is_main: session.session_type === 'root',
            }
          : null,
        task: task
          ? { task_id: task.task_id, state: task.state, state_label: task.state_label, goal: clip(task.goal, 120), space: task.space }
          : null,
      };
    });
    return { total: enriched.length, items: enriched.slice(0, Math.max(1, Math.min(Number(limit) || 50, 200))) };
  }

  function count() {
    const row = data.runtime.get("select count(*) as n from questionnaire_requests where status = 'pending'");
    return row ? Number(row.n) || 0 : 0;
  }

  return { list, count };
}
