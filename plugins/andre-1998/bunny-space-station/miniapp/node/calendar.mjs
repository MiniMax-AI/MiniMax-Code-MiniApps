// @ts-check
// 日历：按天回答「Bunny 那天做了什么」。全部从真实任务、事件、产物时间戳聚合，没有任何手工补录。

import { clip, dayKeyOf, safeJson } from './bunny-db.mjs';

function dayBounds(dayKey) {
  const [y, m, d] = String(dayKey).split('-').map(Number);
  if (!y || !m || !d) return null;
  const start = new Date(y, m - 1, d, 0, 0, 0, 0);
  if (start.getFullYear() !== y || start.getMonth() !== m - 1 || start.getDate() !== d) return null;
  return { start: start.getTime(), end: new Date(y, m - 1, d, 23, 59, 59, 999).getTime() };
}

function monthBounds(year, month) {
  const start = new Date(year, month - 1, 1, 0, 0, 0, 0).getTime();
  const end = new Date(year, month, 0, 23, 59, 59, 999).getTime();
  return { start, end };
}

function emptyDay(day) {
  return { day, dispatched: 0, completed: 0, events: 0, deliverables: 0, active: 0 };
}

export function createCalendar(data, tasks) {
  function month(year, monthNumber) {
    const { start, end } = monthBounds(year, monthNumber);
    const days = new Map();
    const touch = (day) => {
      if (!day) return null;
      if (!days.has(day)) days.set(day, emptyDay(day));
      return days.get(day);
    };
    for (const row of data.bunny.all(
      `select date(assigned_at_ms / 1000, 'unixepoch', 'localtime') as d, count(*) as n
       from local_runtime_assignment_tasks where assigned_at_ms between ? and ? group by d`,
      start, end,
    )) {
      const bucket = touch(row.d);
      if (bucket) bucket.dispatched = Number(row.n) || 0;
    }
    for (const row of data.bunny.all(
      `select date(completion_at_ms / 1000, 'unixepoch', 'localtime') as d, count(*) as n
       from local_runtime_assignment_tasks where completion_at_ms between ? and ? group by d`,
      start, end,
    )) {
      const bucket = touch(row.d);
      if (bucket) bucket.completed = Number(row.n) || 0;
    }
    for (const row of data.bunny.all(
      `select date(created_at_ms / 1000, 'unixepoch', 'localtime') as d, count(*) as n
       from local_runtime_assignment_task_events where created_at_ms between ? and ? group by d`,
      start, end,
    )) {
      const bucket = touch(row.d);
      if (bucket) bucket.events = Number(row.n) || 0;
    }
    for (const row of data.runtime.all(
      `select date(created_at_ms / 1000, 'unixepoch', 'localtime') as d, count(*) as n
       from local_runtime_session_assets where created_at_ms between ? and ? group by d`,
      start, end,
    )) {
      const bucket = touch(row.d);
      if (bucket) bucket.deliverables = Number(row.n) || 0;
    }
    for (const task of tasks.baseTasks()) {
      const day = dayKeyOf(task.assigned_at_ms);
      if (!day) continue;
      const bucket = days.get(day);
      if (bucket && (task.state === 'running' || task.state === 'queued' || task.state === 'paused')) bucket.active += 1;
    }
    const list = [...days.values()].sort((a, b) => a.day.localeCompare(b.day));
    const max = list.reduce((peak, item) => Math.max(peak, item.dispatched + item.completed + item.deliverables), 0);
    return {
      year,
      month: monthNumber,
      first_weekday: new Date(year, monthNumber - 1, 1).getDay(),
      days_in_month: new Date(year, monthNumber, 0).getDate(),
      peak: max,
      days: list,
    };
  }

  function day(dayKey) {
    const bounds = dayBounds(dayKey);
    if (!bounds) return null;
    const all = tasks.baseTasks();
    const byId = new Map(all.map((task) => [task.task_id, task]));
    const dispatched = all.filter((task) => dayKeyOf(task.assigned_at_ms) === dayKey);
    const completed = all.filter((task) => dayKeyOf(task.completion_at_ms) === dayKey);
    const eventRows = data.bunny.all(
      `select task_id, type, created_at_ms, substr(payload_json, 1, 300) as payload
       from local_runtime_assignment_task_events where created_at_ms between ? and ? order by created_at_ms limit 200`,
      bounds.start, bounds.end,
    );
    const eventTotalRow = data.bunny.get(
      'select count(*) as n from local_runtime_assignment_task_events where created_at_ms between ? and ?',
      bounds.start, bounds.end,
    );
    const eventTotal = Number(eventTotalRow && eventTotalRow.n) || 0;
    const events = eventRows.map((row) => {
      const task = byId.get(row.task_id) || null;
      return {
        task_id: row.task_id,
        type: row.type,
        at_ms: row.created_at_ms,
        payload: safeJson(row.payload, null),
        task: task
          ? { task_id: task.task_id, goal: clip(task.goal, 120), state: task.state, state_label: task.state_label, space: task.space, session: task.session }
          : null,
      };
    });
    const assetRows = data.runtime.all(
      `select session_id, name, path, source_tag, created_at_ms
       from local_runtime_session_assets where created_at_ms between ? and ? order by created_at_ms desc limit 120`,
      bounds.start, bounds.end,
    );
    const assetTotal = data.runtime.get(
      'select count(*) as n from local_runtime_session_assets where created_at_ms between ? and ?',
      bounds.start, bounds.end,
    );
    const deliverablesTotal = Number(assetTotal && assetTotal.n) || 0;
    const sessionTask = new Map(all.map((task) => [task.session_id, task]));
    const deliverables = assetRows.map((row) => {
      const task = sessionTask.get(row.session_id) || null;
      return {
        name: row.name || String(row.path || '').split(/[\\/]/).pop(),
        path: row.path || '',
        tag: row.source_tag || '',
        at_ms: row.created_at_ms,
        task: task ? { task_id: task.task_id, goal: clip(task.goal, 100), state: task.state, state_label: task.state_label, space: task.space } : null,
      };
    });
    const spaces = new Set();
    for (const task of [...dispatched, ...completed]) if (task.space) spaces.add(task.space.name);
    return {
      day: dayKey,
      summary: {
        dispatched: dispatched.length,
        completed: completed.length,
        events: eventTotal,
        events_listed: events.length,
        deliverables: deliverablesTotal,
        deliverables_listed: deliverables.length,
        spaces: [...spaces],
        line: buildLine(dayKey, dispatched.length, completed.length, deliverablesTotal, spaces.size),
      },
      dispatched,
      completed,
      events,
      deliverables,
    };
  }

  function buildLine(dayKey, dispatched, completed, deliverables, spaceCount) {
    if (!dispatched && !completed && !deliverables) return `${dayKey} 这天 Bunny 没有留下记录`;
    const parts = [];
    if (dispatched) parts.push(`派出 ${dispatched} 个任务`);
    if (completed) parts.push(`完成 ${completed} 个`);
    if (deliverables) parts.push(`产出 ${deliverables} 个文件`);
    if (spaceCount) parts.push(`涉及 ${spaceCount} 个事项`);
    return parts.join('，') + '。';
  }

  return { month, day };
}
