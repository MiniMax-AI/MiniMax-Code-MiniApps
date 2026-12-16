// @ts-check

/**
 * 任务会话（人物会话）的**进程阶梯** —— 数据层，只读。
 *
 * ⭐ 这个模块回答的问题不是「台账上这条任务是什么状态」，而是：
 *   「这条任务**从被派出去到它回来**，这段时间里它自己干了什么、现在干到哪一步了」。
 *
 * ⚠⚠ **为什么不看台账就够**：台账（bunny.sqlite 的 assignment 事件）只记
 *   派发 / 回报 / 复核 / 关闭 四个点 —— 中间那段「它到底在干什么」是空的。
 *   而**任务会话自己的记录**（宿主 runtime-state.sqlite 的 local_runtime_message_rows）
 *   里逐条助手消息都带 tool_calls[]（工具名 + 调用参数 + 时刻）⇒
 *   「读资料 / 跑命令 / 写产出」这类中间相位**是能判出来的**。
 *
 * ── 数据来源（全部只读）────────────────────────────────────────────
 *   · 宿主 runtime-state.sqlite
 *       - local_runtime_sessions      —— 任务会话本身（状态、创建/更新时刻）
 *       - local_runtime_message_rows  —— 任务会话自己的消息流
 *         （assistant 行的 data_json.tool_calls[] 里是工具名；
 *           data_json.msg_content 是它自己写的正文）
 *   · bunny.sqlite（台账，由 tasks.mjs 传入）
 *       - assignment 事件里的 task.opened / task.reported / task.closed
 *
 * ── 阶梯（7 档）───────────────────────────────────────────────────
 *   queued    已派出·未启动   推断：台账已派发，但任务会话还没有任何助手行
 *   reading   读资料/调查中   推断：最新一批工具是读类
 *   executing 执行命令/测试中 推断：最新一批工具含执行类
 *   writing   写产出中       推断：最新一批工具含写类
 *   reporting 整理回传中     推断：最后一条助手行有正文且没有可执行工具
 *   reviewing 待 Bunny 复核  确切：台账已回报、尚未复核
 *   done      已完成         确切：台账已关闭
 *
 * ⚠⚠ **两档合并的说明**：「已启动」没有单独成档 —— 实测 73/73 个任务会话的
 *   第一条助手行**都带工具调用**（不存在「醒了但没动手」的中间态），
 *   所以「已启动」与「读资料/调查中」在数据上是同一瞬间，合并。
 *
 * ⚠⚠ **置信度的诚实边界**：
 *   · 确切（exact）＝ 台账里有一条明确的事件/字段（回报、复核、关闭）。
 *   · 推断（inferred）＝ 靠「工具调用类型」反推相位；其中 run_code 内部用了
 *     哪些工具是从**调用参数文本**里认的（tools.write / tools.bash / tools.read…），
 *     这层是启发式 ⇒ 只能是推断，不能叫确切。
 *   · 读不到：宿主**没有**真正的「排队中」状态字段（pending_start_queued_at_ms
 *     全表为 NULL），也没有「等待用户批准」的待批准记录表 ⇒ queued 是推断，
 *     「等你处理」这一档**做不出来**。
 *
 * @module miniapp/node/task-phase
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { resolveHostHome } from './inventory.mjs';

/**
 * 阶梯的档位（有序：越靠后越接近完成）。
 * @type {readonly ('queued'|'reading'|'executing'|'writing'|'reporting'|'reviewing'|'done')[]}
 */
export const TASK_PHASE_STAGES = Object.freeze([
  'queued',
  'reading',
  'executing',
  'writing',
  'reporting',
  'reviewing',
  'done',
]);

/** 档位 → 面板上的中文标签（短标签，行内用）。 */
export const PHASE_STAGE_LABEL = Object.freeze({
  queued: '未启动',
  reading: '调查中',
  executing: '执行中',
  writing: '写产出',
  reporting: '整理回传',
  reviewing: '待复核',
  done: '已完成',
});

/** 档位 → 完整说法（文档/说明用）。 */
export const PHASE_STAGE_FULL = Object.freeze({
  queued: '已派出·未启动',
  reading: '读资料/调查中',
  executing: '执行命令/测试中',
  writing: '写产出中',
  reporting: '整理回传中',
  reviewing: '待 Bunny 复核',
  done: '已完成',
});

/** 相位强度：写 > 执行 > 读（同一批里取最强的那一个信号）。 */
const PHASE_RANK = Object.freeze({ read: 1, exec: 2, write: 3 });
const RANK_STAGE = Object.freeze({ 1: 'reading', 2: 'executing', 3: 'writing' });

/** 「最近一批工具」的窗口：取最近 N 批里最强的信号（避免读写交替时标签乱跳）。 */
export const PHASE_WINDOW_BATCHES = 3;

/* ── 工具 → 相位类 ──────────────────────────────────────────────── */

/** 读类工具（看资料、找线索）。 */
const READ_TOOLS = new Set([
  'read', 'glob', 'grep', 'web_fetch', 'web_search',
  'skill', 'tool_search', 'session_messages', 'session_get', 'session_list',
]);

/** 执行类工具（真的在做事：跑命令、测、操作界面、开子代理）。 */
const EXEC_TOOLS = new Set([
  'bash', 'task', 'task_output', 'task_query',
  'miniapp', 'mcp_browser', 'session_open', 'session_send', 'session_wait',
]);

/** 元工具（规划/收尾/自检）—— 不参与相位判定，只算「活动」。 */
const META_TOOLS = new Set([
  'todowrite', 'extension', 'wrap_up', 'self_reminder',
  'plugin_list', 'search_plugins', 'mcp_server_list',
]);

/**
 * 工具名 → 相位类。
 *
 * ⚠⚠ **run_code 是 PTC 的壳**：它内部调用的真实工具写在 tool_call_args.code 里，
 *   所以要靠 inner 提示（write / exec / read）才知道它到底在干嘛。
 *   inner 取不到就当元工具（不参与相位）—— **宁可少判，不硬猜**。
 *
 * @param {string} name 工具名
 * @param {string} [inner] run_code 内部的动作提示（write/exec/read）
 * @returns {'read'|'exec'|'write'|''} 空串 = 元工具/未知（不参与相位）
 */
export function toolKindOf(name, inner = '') {
  const n = String(name || '').trim();
  if (!n) return '';
  if (n === 'write' || n === 'edit' || n === 'patch') return 'write';
  if (n === 'run_code') {
    const i = String(inner || '').trim();
    return i === 'write' || i === 'exec' || i === 'read' ? i : '';
  }
  if (READ_TOOLS.has(n)) return 'read';
  if (EXEC_TOOLS.has(n)) return 'exec';
  if (META_TOOLS.has(n)) return '';
  if (n.startsWith('mcp__')) return 'exec';
  return '';
}

/**
 * 工具名 → 「最近在做什么」的中文短说。
 * @param {string} name
 * @returns {string}
 */
export function toolLabelOf(name) {
  const n = String(name || '').trim();
  const map = {
    read: '读文件',
    glob: '找文件',
    grep: '搜代码',
    web_fetch: '抓网页',
    web_search: '搜资料',
    write: '写文件',
    edit: '改文件',
    patch: '打补丁',
    bash: '跑命令',
    run_code: '执行脚本',
    task: '派子代理',
    task_output: '收子代理结果',
    task_query: '查子任务',
    miniapp: '操作小程序',
    mcp_browser: '操作浏览器',
    todowrite: '更新待办',
    extension: '调扩展',
    wrap_up: '收尾',
    skill: '读技能',
    tool_search: '找工具',
    session_open: '开会话',
    session_send: '发消息',
    session_messages: '读会话',
    session_get: '读会话',
    session_list: '列会话',
    session_wait: '等会话',
    self_reminder: '设提醒',
    plugin_list: '列插件',
    search_plugins: '搜插件',
  };
  if (map[n]) return map[n];
  if (n.startsWith('mcp__')) return '调外部工具';
  return n || '未知动作';
}

/* ── 纯函数：把一批助手消息折成进程摘要 ────────────────────────── */

/**
 * @typedef {{
 *   at: number,
 *   names: string[],
 *   inner: string[],
 *   head: string,
 * }} StreamBatch
 */

/**
 * 把任务会话的助手消息流折成进程摘要（纯函数，可单测）。
 *
 * @param {StreamBatch[]} batches 按时间升序的助手消息批次
 * @returns {{
 *   started: boolean,
 *   firstActivityAt: number,
 *   lastActivityAt: number,
 *   toolCalls: number,
 *   toolCounts: {read: number, exec: number, write: number},
 *   lastTool: string,
 *   lastToolAt: number,
 *   lastToolLabel: string,
 *   stage: 'queued'|'reading'|'executing'|'writing'|'reporting',
 *   stageSince: number,
 *   stages: {stage: string, at: number}[],
 * }}
 */
export function summarizeTaskStream(batches) {
  /** @type {StreamBatch[]} */
  const list = Array.isArray(batches) ? batches : [];
  /** @type {{stage: string, at: number}[]} */
  const stages = [];
  let firstActivityAt = 0;
  let lastActivityAt = 0;
  let toolCalls = 0;
  const toolCounts = { read: 0, exec: 0, write: 0 };
  let lastTool = '';
  let lastToolAt = 0;
  let lastToolStatus = 0;
  /** @type {string[][]} */
  const window = [];

  for (const batch of list) {
    const at = Number(batch.at) || 0;
    if (!firstActivityAt && at) firstActivityAt = at;
    if (at) lastActivityAt = Math.max(lastActivityAt, at);
    const names = Array.isArray(batch.names) ? batch.names : [];
    const inners = Array.isArray(batch.inner) ? batch.inner : [];
    const statuses = Array.isArray(batch.statuses) ? batch.statuses : [];
    /** @type {string[]} */
    const kinds = [];
    for (let i = 0; i < names.length; i += 1) {
      const kind = toolKindOf(names[i], inners[i] || '');
      kinds.push(kind);
      if (kind) toolCounts[kind] += 1;
    }
    toolCalls += names.length;
    if (names.length) {
      lastTool = names[names.length - 1];
      lastToolAt = at;
      lastToolStatus = Number(statuses[statuses.length - 1]) || 0;
    }
    const actionable = kinds.filter((k) => k === 'read' || k === 'exec' || k === 'write');
    if (actionable.length) {
      window.push(actionable);
      if (window.length > PHASE_WINDOW_BATCHES) window.shift();
    }
    let rank = 0;
    for (const group of window) {
      for (const kind of group) rank = Math.max(rank, PHASE_RANK[kind] || 0);
    }
    let stage = rank ? RANK_STAGE[rank] : (list.length ? 'reading' : 'queued');
    // 最后一条助手行「有正文、且没有可执行工具」⇒ 它在写最终回传。
    if (batch === list[list.length - 1] && String(batch.head || '').trim() && !actionable.length) {
      stage = 'reporting';
    }
    const prev = stages[stages.length - 1];
    if (!prev || prev.stage !== stage) stages.push({ stage, at });
  }

  const last = stages[stages.length - 1];
  return {
    started: firstActivityAt > 0,
    firstActivityAt,
    lastActivityAt,
    toolCalls,
    toolCounts,
    lastTool,
    lastToolAt,
    lastToolStatus: lastToolStatus,
    lastToolLabel: toolLabelOf(lastTool),
    // ⚠️ **宿主会话状态列**（这一轮 turn 在不在飞）—— 面板与浮窗共用同一把尺子。
    sessionStatus: list.length ? String(list[0].sessionStatus || '') : '',
    stage: last ? last.stage : 'queued',
    stageSince: last ? last.at : 0,
    stages,
  };
}

/**
 * 台账 + 会话流 → 一个任务的进程相位（纯函数）。
 *
 * ⚠⚠ **优先级**：台账的确切事件盖过会话流的推断 ——
 *   任务已经回报了，就算最后一条工具是写文件，它也已经不在「写产出中」了。
 *
 * @param {{
 *   stream?: ReturnType<typeof summarizeTaskStream>,
 *   dispatchedAt?: number,
 *   reportedAt?: number,
 *   closedAt?: number,
 *   now?: number,
 * }} input
 * @returns {{
 *   stage: string,
 *   since: number,
 *   confidence: 'exact'|'inferred',
 *   dispatchedAt: number,
 *   startedAt: number,
 *   lastActivityAt: number,
 *   elapsedMs: number,
 *   lastTool: string,
 *   lastToolLabel: string,
 *   toolCalls: number,
 *   toolCounts: {read: number, exec: number, write: number},
 *   stages: {stage: string, at: number}[],
 * } | null}
 */
export function phaseOf(input) {
  const src = input || {};
  const stream = src.stream || null;
  // ⚠⚠ **读不到就不给相位**（返回 null）——
  //   「会话记录读不出来」和「会话记录读出来、但还没有任何助手行」是两件事：
  //   前者面板不显示相位，后者才是「已派出·未启动」。混起来就是编数据。
  if (!stream) return null;
  const dispatchedAt = Number(src.dispatchedAt) || 0;
  const reportedAt = Number(src.reportedAt) || 0;
  const closedAt = Number(src.closedAt) || 0;
  const now = Number(src.now) || 0;

  let stage = 'queued';
  let since = dispatchedAt;
  let confidence = /** @type {'exact'|'inferred'} */ ('inferred');

  if (closedAt > 0) {
    stage = 'done';
    since = closedAt;
    confidence = 'exact';
  } else if (reportedAt > 0) {
    stage = 'reviewing';
    since = reportedAt;
    confidence = 'exact';
  } else if (stream.started) {
    stage = stream.stage;
    since = stream.stageSince || stream.firstActivityAt;
    confidence = 'inferred';
  } else {
    stage = 'queued';
    since = dispatchedAt;
    confidence = 'inferred';
  }

  const lastActivityAt = stream ? stream.lastActivityAt : 0;
  // 已用时长：完成/复核之后按回传时刻算，在飞按「现在」算。
  const endAt = closedAt || reportedAt || (now > 0 ? now : 0);
  const elapsedMs = dispatchedAt > 0 && endAt > dispatchedAt ? endAt - dispatchedAt : 0;

  return {
    stage,
    since,
    confidence,
    dispatchedAt,
    startedAt: stream ? stream.firstActivityAt : 0,
    lastActivityAt,
    elapsedMs,
    lastTool: stream ? stream.lastTool : '',
    lastToolLabel: stream ? stream.lastToolLabel : '',
    toolCalls: stream ? stream.toolCalls : 0,
    toolCounts: stream ? stream.toolCounts : { read: 0, exec: 0, write: 0 },
    stages: stream ? stream.stages : [],
  };
}

/* ── IO：读任务会话自己的消息流 ─────────────────────────────────── */

/**
 * 从一条 assistant 消息行里取出「工具名 + run_code 内部动作 + 正文摘要」。
 * @param {any} row
 * @returns {StreamBatch}
 */
function toBatch(row) {
  const names = String((row && row.names) || '').split(',').filter(Boolean);
  const inner = String((row && row.inner) || '').split(',');
  // ⚠️ **工具调用的在飞/完成状态**（2026-11-27 加）：宿主运行库里 tool_call_status
  //   是整数（1=running / 2=done / 3=error / 4=aborted），没有它就分不出
  //   「还在跑」和「早跑完了」。
  const statuses = String((row && row.sts) || '').split(',')
    .map((x) => Number(x) || 0);
  return {
    at: Number((row && row.created_at_ms) || 0),
    names,
    inner,
    statuses,
    // ⚠️ **宿主会话自己的状态列**（idle/started/finished/error/aborted/interrupted）
    //   —— 「这一轮 turn 在不在飞」的权威判据就在这一列。
    sessionStatus: String((row && row.sstatus) || ''),
    head: String((row && row.head) || ''),
  };
}

/**
 * 读一批任务会话的消息流（只读宿主 runtime-state.sqlite）。
 *
 * ⚠⚠ **只取需要的字段**：data_json 一行能到几百 KB，全拉会拖垮面板刷新。
 *   这里用 SQLite 的 json_each 在**库内**就把工具名抽出来，只把
 *   run_code 的调用参数做一次文本匹配（判断它内部是写/执行/读）。
 *
 * @param {string[]} sessionIds 任务会话 id
 * @param {{sqlitePath?: string, hostHome?: string}} [options]
 * @returns {Promise<Map<string, ReturnType<typeof summarizeTaskStream>>>} sessionId → 进程摘要
 */
export async function readTaskSessionStreams(sessionIds, options = {}) {
  /** @type {Map<string, ReturnType<typeof summarizeTaskStream>>} */
  const out = new Map();
  const ids = (Array.isArray(sessionIds) ? sessionIds : []).filter(Boolean);
  if (!ids.length) return out;

  let hostHome = options.hostHome || '';
  try {
    hostHome = hostHome || (await resolveHostHome(options)) || '';
  } catch {
    hostHome = '';
  }
  const sqlitePath =
    options.sqlitePath || (hostHome ? join(hostHome, 'v2', 'sqlite', 'runtime-state.sqlite') : '');
  if (!sqlitePath || !existsSync(sqlitePath)) return out;

  let db = null;
  try {
    const { DatabaseSync } = await import('node:sqlite');
    db = new DatabaseSync(sqlitePath, { readOnly: true });
    // ⚠ 表结构对不上（老库 / 假库）⇒ 当作读不到（返回空表），不抛错、不硬猜。
    const cols = db.prepare('PRAGMA table_info(local_runtime_message_rows)').all();
    if (!cols.some((c) => String(c && c.name) === 'data_json')) return out;
    const sql = [
      'SELECT m.created_at_ms,',
      " (SELECT group_concat(json_extract(t.value,'$.tool_name'),',')",
      "  FROM json_each(json_extract(CASE WHEN json_valid(m.data_json) THEN m.data_json ELSE '{}' END,'$.tool_calls')) t) AS names,",
      " (SELECT group_concat(json_extract(t.value,'$.tool_call_status'),',')",
      "  FROM json_each(json_extract(CASE WHEN json_valid(m.data_json) THEN m.data_json ELSE '{}' END,'$.tool_calls')) t) AS sts,",
      " (SELECT group_concat(CASE",
      "   WHEN json_extract(t.value,'$.tool_name')='run_code' THEN",
      "    (CASE WHEN json_extract(t.value,'$.tool_call_args') LIKE '%tools.write(%'",
      "       OR json_extract(t.value,'$.tool_call_args') LIKE '%tools.edit(%' THEN 'write'",
      "     WHEN json_extract(t.value,'$.tool_call_args') LIKE '%tools.bash(%' THEN 'exec'",
      "     WHEN json_extract(t.value,'$.tool_call_args') LIKE '%tools.read(%'",
      "       OR json_extract(t.value,'$.tool_call_args') LIKE '%tools.grep(%'",
      "       OR json_extract(t.value,'$.tool_call_args') LIKE '%tools.glob(%'",
      "       OR json_extract(t.value,'$.tool_call_args') LIKE '%tools.web_fetch(%' THEN 'read'",
      "     ELSE '' END)",
      "   ELSE '' END, ',')",
      "  FROM json_each(json_extract(CASE WHEN json_valid(m.data_json) THEN m.data_json ELSE '{}' END,'$.tool_calls')) t) AS inner,",
      " substr(json_extract(CASE WHEN json_valid(m.data_json) THEN m.data_json ELSE '{}' END,'$.msg_content'),1,200) AS head,",
      " (SELECT s.status FROM local_runtime_sessions s WHERE s.session_id = m.session_id) AS sstatus",
      " FROM local_runtime_message_rows m",
      " WHERE m.session_id = ? AND m.role = 'assistant'",
      ' ORDER BY m.created_at_ms ASC, m.id ASC',
    ].join(' ');
    const stmt = db.prepare(sql);
    for (const sid of ids) {
      try {
        const rows = stmt.all(sid);
        const batches = rows.map(toBatch);
        out.set(sid, summarizeTaskStream(batches));
      } catch {
        // ⚠ 读不到这个会话就当它没有流（调用方按「未开动」处理，不抛错）。
      }
    }
  } catch {
    // ⚠ 整个读不到就返回空表（面板不显示相位，不报错）。
  } finally {
    try {
      if (db) db.close();
    } catch {
      // 忽略关闭失败。
    }
  }
  return out;
}

/* ── 宿主主会话的忙碌态（对齐宿主主对话的忙碌指示）────────────────── */

/**
 * 宿主运行库里 tool_call_status 的枚举（本机实测）。
 *   1 = running（正在跑）/ 2 = done / 3 = error / 4 = aborted
 */
export const TOOL_CALL_STATUS = Object.freeze({
  running: 1,
  done: 2,
  error: 3,
  aborted: 4,
});

/** 派工类工具名（宿主分类器里的 assignment 族）。 */
const ASSIGNMENT_TOOLS = new Set([
  'assignment_create', 'assignment_send', 'assignment_cancel', 'assignment_stop',
]);

/**
 * 从工具调用的入参里取任务名（只有 assignment_create 带 title）。
 *
 * ⚠️ 宿主运行库里 tool_call_args 是 **JSON 字符串**（不是对象）⇒ 先 parse。
 *
 * @param {unknown} raw
 * @returns {string}
 */
export function taskTitleOf(raw) {
  let obj = raw;
  if (typeof obj === 'string') {
    const s = obj.trim();
    if (!s) return '';
    try {
      obj = JSON.parse(s);
    } catch {
      const m = /"title"\s*:\s*"([^"]*)"/.exec(s);
      return m ? String(m[1] || '').trim() : '';
    }
  }
  if (!obj || typeof obj !== 'object') return '';
  const t = obj.title;
  return typeof t === 'string' ? t.trim() : '';
}

/**
 * 宿主主会话忙不忙 + 忙在干什么（**纯函数**，可单测）。
 *
 * ⚠️⚠️ **判据顺序照抄宿主**（查证报告 §5.1 / 宿主 qP）：
 *   ① 总闸门：local_runtime_sessions.status === 'started'（这一轮 turn 在飞）
 *   ② 本轮内**最近一个带 tool_calls 的 assistant 行**（不是「最新 assistant 行」——
 *      那一行可能只有文本、没有工具调用）
 *   ③ 最后一个工具调用 = 该行 tool_calls 数组的**最后一个**
 *   ④ assignment_create 且 tool_call_args.title 非空 ⇒ 安排档（带任务名）
 *
 * @param {{sessionStatus?: string, toolCalls?: Array<any>}} [input]
 * @returns {{busy: boolean, phase: 'none'|'thinking'|'working'|'assigning', taskTitle: string}}
 */
export function hostBusyOf(input) {
  const src = input || {};
  const sessionStatus = String(src.sessionStatus || '').trim();
  const calls = Array.isArray(src.toolCalls) ? src.toolCalls : [];
  if (sessionStatus !== 'started') {
    return { busy: false, phase: 'none', taskTitle: '' };
  }
  if (!calls.length) {
    // ⚠️ 本轮还没调工具 ⇒ 宿主那一档就是「正在思考 / 正在琢磨」（同槽轮换）。
    return { busy: true, phase: 'thinking', taskTitle: '' };
  }
  const last = calls[calls.length - 1] || {};
  const name = String(last.tool_name || last.name || '').trim().toLowerCase();
  const status = Number(last.tool_call_status ?? last.status) || 0;
  const title = taskTitleOf(last.tool_call_args ?? last.args);
  if (name === 'assignment_create') {
    // ⚠️ 宿主：error 状态不取 title（那一档只显示「正在安排任务」）。
    return {
      busy: true,
      phase: 'assigning',
      taskTitle: status === TOOL_CALL_STATUS.error ? '' : title,
    };
  }
  if (ASSIGNMENT_TOOLS.has(name)) {
    return { busy: true, phase: 'assigning', taskTitle: '' };
  }
  return { busy: true, phase: 'working', taskTitle: '' };
}

/** 宿主忙碌态那一条 SQL：取本轮内最近一个带 tool_calls 的 assistant 行。 */
const HOST_BUSY_SQL = [
  'SELECT m.id AS rid, m.created_at_ms AS at,',
  " json_extract(CASE WHEN json_valid(m.data_json) THEN m.data_json ELSE '{}' END,'$.tool_calls') AS calls",
  ' FROM local_runtime_message_rows m',
  " WHERE m.session_id = ? AND m.role = 'assistant' AND m.id > ?",
  "  AND json_array_length(json_extract(CASE WHEN json_valid(m.data_json) THEN m.data_json ELSE '{}' END,'$.tool_calls')) > 0",
  ' ORDER BY m.id DESC LIMIT 1',
].join(' ');

/**
 * 读宿主运行库 ⇒ 目标会话此刻忙不忙（**只读**）。
 *
 * ⚠️ **读不到就返回 null**（不抛错、不硬猜）⇒ 上层按降级链退到 mood。
 *
 * @param {string} sessionId 目标会话 id
 * @param {{sqlitePath?: string, hostHome?: string}} [options]
 * @returns {Promise<{busy: boolean, phase: string, taskTitle: string}|null>} null = 读不到
 */
export async function readHostBusy(sessionId, options = {}) {
  const id = String(sessionId || '').trim();
  if (!id) return null;
  let hostHome = options.hostHome || '';
  try {
    hostHome = hostHome || (await resolveHostHome(options)) || '';
  } catch {
    hostHome = '';
  }
  const sqlitePath =
    options.sqlitePath || (hostHome ? join(hostHome, 'v2', 'sqlite', 'runtime-state.sqlite') : '');
  if (!sqlitePath || !existsSync(sqlitePath)) return null;
  let db = null;
  try {
    const { DatabaseSync } = await import('node:sqlite');
    db = new DatabaseSync(sqlitePath, { readOnly: true });
    const cols = db.prepare('PRAGMA table_info(local_runtime_message_rows)').all();
    if (!cols.some((c) => String(c && c.name) === 'data_json')) return null;
    const sst = db.prepare('SELECT status FROM local_runtime_sessions WHERE session_id = ?').get(id);
    const sessionStatus = String((sst && sst.status) || '').trim();
    // ⚠️ **会话状态列取不到 ⇒ 判不了**（不是「不忙」）⇒ 交给上层降级。
    if (!sessionStatus) return null;
    const lastUser = db
      .prepare("SELECT max(id) AS mid FROM local_runtime_message_rows WHERE session_id = ? AND role = 'user'")
      .get(id);
    const since = Number(lastUser && lastUser.mid) || 0;
    const row = db.prepare(HOST_BUSY_SQL).get(id, since);
    let calls = [];
    if (row && row.calls) {
      try {
        const parsed = JSON.parse(String(row.calls));
        if (Array.isArray(parsed)) calls = parsed;
      } catch {
        calls = [];
      }
    }
    return hostBusyOf({ sessionStatus, toolCalls: calls });
  } catch {
    return null;
  } finally {
    try {
      if (db) db.close();
    } catch {
      // 忽略关闭失败。
    }
  }
}
