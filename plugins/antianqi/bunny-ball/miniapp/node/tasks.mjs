// @ts-check

/**
 * 悬停任务卡片 / 任务树面板的数据层 —— **全程只读**。
 *
 * 宿主**没有**给 Mini App 任何 task/todo/progress 接口（Mini App 的 API 全集里
 * 根本没有这一路）。任务状态的真源在**本机会话记录**里：Agent 调 todowrite
 * 时，整份任务列表会作为一条记录落进目标会话的 messages.jsonl。
 *
 * 这个模块干三件事：
 *   1. **定位会话目录**：优先查宿主 sqlite 的 local_runtime_sessions.history_relative_dir
 *      （只读查询，主键命中，亚秒级）；查不到再按「日期目录 + base64url 会话名」精确探测。
 *   2. **扫描 todowrite 的全部落盘形态**（见下面的 TODO_SHAPES），取**最后一次有效清单**。
 *   3. **算出口径**：进度 = 已完成数 ÷ 总数（done/total），未全完成封顶 99%。
 *
 * ⭐ **todowrite 不是只有一种落盘形态**（2026-11-25 实测 60 个会话记录、14 个命中文件）：
 *
 *   | 形态 | 落点 | 谁写的 | 说明 |
 *   |------|------|--------|------|
 *   | 'toolCall'   | message.content[].type='toolCall' && name='todowrite' | 宿主记的**顶层**工具调用 | 普通（非 PTC）会话的形态 |
 *   | 'ptc'        | message.details.ptc.child_calls[].tool_name='todowrite' | 宿主记的 **run_code 嵌套**调用 | PTC 会话形态：todowrite 是 run_code 里的子调用 |
 *   | 'toolResult' | message.role='toolResult' && toolName='todowrite' && details.todos | 宿主**回写**的执行结果 | 与上面两种同源，内容一致 |
 *   | 'reminder'   | message.customType='todo_reminder' && message.details.todos | 宿主**注入**的提醒块 | 补充来源：它只在下一轮被注入时更新，**可能比真实调用旧** |
 *
 * ⚠️ **为什么必须四种都认**：
 *   之前只认顶层 toolCall ⇒ PTC 会话（run_code 里调 todowrite）取不到清单，
 *   卡在「上一次提醒块」的旧数据上（老会话显旧清单），turn.complete 再用陈旧快照覆盖新值 ⇒ 数字倒退。
 *
 * ⭐⭐ **第五种形态：Bunny 根会话形态（'bunnyAssignments'）—— 2026-11-25 实测补上**
 *
 *   Bunny 主对话（协调者根会话）**自己从不调 todowrite**：
 *     · 它的 messages.jsonl（宿主会话记录文件）
 *       共 149 行，todowrite **调用 0 条**（DB 侧 local_runtime_message_rows 里
 *       「tool_name=todowrite」的行数也是 0；此前"52 条"是文本里出现 todowrite 字样的误命中）；
 *     · 它是**协调者**：任务由它派给子会话（assignment_create），
 *       子会话各有自己的会话记录与 todowrite。
 *   ⇒ 根会话的「任务清单」真源是 **Bunny 自己的分配任务表**：
 *       <home>/bunny/data/bunny.sqlite
 *       · local_runtime_assignment_tasks  —— 61 条（assigner_session_id = 根会话 id）
 *         字段：session_id / goal / completion_state / assigned_at_ms / updated_at_ms
 *       · local_runtime_task_space_sessions + local_runtime_task_spaces —— 任务所属「事项」
 *       · 任务名取宿主 sqlite local_runtime_sessions.title（真实标题），取不到才退回 goal 首行。
 *
 *   ⚠️ **只读**：本模块只对 bunny.sqlite 做 **readOnly** 查询；
 *      万一 WAL 需要恢复（readOnly 打不开），退化成「把库拷到临时目录再读」——
 *      写的是临时副本，**绝不动宿主数据库**。
 *
 *   ⚠️ **优先级**：会话自己的 todowrite 清单优先（会话内清单是活的事实）；
 *      只有**会话记录里一条 todowrite 都找不到**时，才走这条腿。
 *      （Bunny 根会话会话记录里 0 条 ⇒ 必然落到这条腿。）
 *
 * ⚠️ **一条铁律：这里永远不抛错。**
 *   定位失败 / 文件不在 / 坏 JSON / 格式不符 / 清单为空 ⇒ 一律返回 null 或 available=false。
 *   卡片那边把 null 渲染成「暂无任务」，不影响小球的任何既有行为。
 *   （宿主升级改了会话目录布局 —— 这不是公开契约 —— 也不能把小球搞挂。）
 *
 * @module miniapp/node/tasks
 */

import { readFile, readdir, stat, open } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { resolveHostHome } from './inventory.mjs';
import { readTaskSessionStreams, phaseOf } from './task-phase.mjs';
import { roundProgressOf, taskProgressOf, taskWeightMsOf } from './task-progress.mjs';

/**
 * 读 messages.jsonl 的**尾部**上限（字节）。
 * ⚠️ 为什么要截：会话记录可能很大（几十 MB），全读进内存没必要 ——
 *   「最近一次 todowrite」几乎总在文件尾部。超了就读尾这块。
 */
export const MAX_TAIL_BYTES = 8 * 1024 * 1024;

/** 按日期目录探测时，往前找多少天。 */
export const PROBE_DAYS = 30;

/**
 * 状态判定用的常量（宿主 todowrite 的三个状态）。
 * @type {readonly ['completed', 'in_progress', 'pending']}
 */
export const TODO_STATUSES = ['completed', 'in_progress', 'pending'];

/**
 * todowrite 的落盘形态（见文件头的表）。
 * @type {readonly ['toolCall', 'ptc', 'toolResult', 'reminder']}
 */
export const TODO_SHAPES = ['toolCall', 'ptc', 'toolResult', 'reminder'];

/**
 * Bunny 根会话形态：清单不在会话记录里，在 Bunny 自己的分配任务表里（bunny.sqlite）。
 * ⚠️ 它**不是** todowrite 的落盘形态（根会话压根不调 todowrite），
 *   但对外的 shape 字段用这个值标明「这份清单是从哪儿来的」。
 */
export const BUNNY_ROOT_SHAPE = 'bunnyAssignments';

/**
 * 解析器算出来的快照。
 * @typedef {{
 *   total: number,
 *   done: number,
 *   active: number,
 *   pending: number,
 *   current: string,
 *   updatedAt: number,
 * }} TaskSnapshot
 */

/**
 * @typedef {{
 *   hostHome?: string,
 *   sessionsRoot?: string,
 *   sqlitePath?: string,
 *   maxBytes?: number,
 *   probeDays?: number,
 *   now?: () => number,
 * }} TaskOptions
 */

/**
 * 一次 todowrite 落盘事件。
 * @typedef {{
 *   todos: unknown[],
 *   shape: 'toolCall' | 'ptc' | 'toolResult' | 'reminder',
 *   at: number,
 *   order: number,
 * }} TodoEvent
 */

/* =========================================================
 * 纯函数部分（可单测，不碰磁盘）
 * ========================================================= */

/**
 * 从一份 todowrite 的 todos 列表算快照。
 *
 * ⚠️ **口径：完成数 ÷ 总数**（done/total），不做加权。
 *   Bunny 的任务条目里**没有**权重、也**没有**单条数值进度 ——
 *   加权公式在这里根本没有输入，硬套只能拍脑袋编权重，编出来的是假精确。
 *
 * @param {unknown} todos
 * @param {number} [updatedAt] 这次 todowrite 的时刻（毫秒）
 * @returns {TaskSnapshot | null}
 */
export function summarizeTodos(todos, updatedAt = 0) {
  if (!Array.isArray(todos) || todos.length === 0) return null;
  let done = 0;
  let active = 0;
  let pending = 0;
  let current = '';
  for (const item of todos) {
    // ⚠️ 格式不符（非对象）⇒ 整个快照判为不可用，而不是猜。
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const status = String((/** @type {any} */ (item).status) ?? '').trim();
    const content = String((/** @type {any} */ (item).content) ?? '').trim();
    if (status === 'completed') done += 1;
    else if (status === 'in_progress') {
      active += 1;
      // ⚠️ in_progress 可能有多条（并行）⇒ 当前任务名取**第一条**，
      //   并行的那几条由卡片自己补「以及另外 N 项进行中」。
      if (!current) current = content;
    } else pending += 1;
  }
  const total = todos.length;
  return {
    total,
    done,
    active,
    pending,
    current,
    updatedAt: Number(updatedAt) || 0,
  };
}

/**
 * 进度百分比 —— **完成数 ÷ 总数**。
 *
 * ⚠️ 两条显示规则（照 DSH 的经验）：
 *   1. 未全部完成封顶 99%（别让「看着像做完了」）。
 *   2. 百分比和完成数**分开写**（「2/5 完成 · 40%」）—— 两者同分母，
 *      但读者容易把 40% 当成「工作量完成度」，并排写才不含糊。
 *
 * ⚠️ **两位小数名副其实**：底层值就保留两位小数（不再先 Math.floor 成整数），
 *   formatPercent 的 toFixed(2) 只负责补宽度，不再把小数抹掉。
 *   62/63 ⇒ 98.41%、63/64 ⇒ 98.44%。
 *
 * @param {TaskSnapshot | null} snapshot
 * @returns {number} 0..100
 */
export function progressPercent(snapshot) {
  if (!snapshot || !snapshot.total) return 0;
  if (snapshot.done >= snapshot.total) return 100;
  const raw = (snapshot.done / snapshot.total) * 100;
  // ⚠️ 先截到两位小数，**再**封顶 99 ⇒ 未全部完成绝不会出现 100.00%。
  return Math.min(99, Math.round(raw * 100) / 100);
}

/**
 * 百分比文本（**两位小数**）—— 口径契约里的展示格式。
 *
 * ⚠️ 悬停卡片那条路上仍然是整数 %（卡片是 168×64 的固定几何，不许改版式），
 *   面板那条路（band / pane）用这个两位小数的格式。
 *
 * @param {TaskSnapshot | null} snapshot
 * @returns {string} 形如 '40.00%'
 */
export function formatPercent(snapshot) {
  return progressPercent(snapshot).toFixed(2) + '%';
}

/**
 * 一份 todos 数组**形状**是否合规。
 *
 * ⚠️ 空数组是**合法的**：Agent 显式清空清单 ⇒ 「暂无任务」，不是「读不到」。
 * ⚠️ 条目不是对象 ⇒ 不合规 ⇒ 这一份**不算**有效清单（跳过它，继续找上一次有效的）。
 *
 * @param {unknown} todos
 * @returns {boolean}
 */
export function isValidTodos(todos) {
  if (!Array.isArray(todos)) return false;
  for (const item of todos) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
  }
  return true;
}

/**
 * 从工具入参里取出 todos 数组（入参可能是对象，也可能是 JSON 字符串）。
 *
 * @param {unknown} args
 * @returns {unknown[] | null} 取不到就是 null
 */
function todosOfArgs(args) {
  if (typeof args === 'string') {
    try {
      return todosOfArgs(JSON.parse(args));
    } catch {
      return null;
    }
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null;
  const todos = (/** @type {any} */ (args)).todos;
  return Array.isArray(todos) ? todos : null;
}

/**
 * 一条消息里所有**有效**的清单事件（按出现顺序）。
 *
 * ⚠️ 顺序很重要：同一条记录里 todowrite 被调了多次 ⇒ **最后一次为准**（宿主语义是整体覆盖）。
 *
 * @param {any} message
 * @returns {{todos: unknown[], shape: 'toolCall'|'ptc'|'toolResult'|'reminder'}[]}
 */
function eventsOfMessage(message) {
  /** @type {{todos: unknown[], shape: 'toolCall'|'ptc'|'toolResult'|'reminder'}[]} */
  const out = [];
  const details = message && typeof message.details === 'object' && message.details ? message.details : null;

  // ① 顶层 todowrite 工具调用（普通会话）。
  const content = message && Array.isArray(message.content) ? message.content : null;
  if (content) {
    for (const block of content) {
      if (!block || typeof block !== 'object') continue;
      const b = /** @type {any} */ (block);
      if (String(b.type ?? '') !== 'toolCall') continue;
      if (String(b.name ?? '') !== 'todowrite') continue;
      const todos = todosOfArgs(b.arguments);
      if (todos && isValidTodos(todos)) out.push({ todos, shape: 'toolCall' });
    }
  }

  // ② PTC（run_code）里的嵌套 todowrite 调用。
  const ptc = details && typeof details.ptc === 'object' && details.ptc ? details.ptc : null;
  if (ptc && Array.isArray(ptc.child_calls)) {
    for (const child of ptc.child_calls) {
      if (!child || typeof child !== 'object') continue;
      const c = /** @type {any} */ (child);
      const name = String(c.tool_name ?? c.name ?? '');
      if (name !== 'todowrite') continue;
      const todos = todosOfArgs(c.input);
      if (todos && isValidTodos(todos)) out.push({ todos, shape: 'ptc' });
    }
  }

  // ③ 宿主回写的 todowrite 结果（toolResult）。
  if (String(message && message.toolName ? message.toolName : '') === 'todowrite') {
    const todos = details && Array.isArray(details.todos) ? details.todos : null;
    if (todos && isValidTodos(todos)) out.push({ todos, shape: 'toolResult' });
  }

  // ④ 宿主注入的 todo 提醒块（补充来源：可能比真实调用旧）。
  if (String(message && message.customType ? message.customType : '') === 'todo_reminder') {
    const todos = details && Array.isArray(details.todos) ? details.todos : null;
    if (todos && isValidTodos(todos)) out.push({ todos, shape: 'reminder' });
  }

  return out;
}

/**
 * 扫描一份 messages.jsonl 文本里**所有有效**的清单事件。
 *
 * ⚠️ **只跳过坏行，不整份判废**：坏 JSON / 形状不对的那一行是「没有清单」，
 *   不是「这份记录不可信」—— 后者会把后面那份好清单也一起丢掉（老会话显旧数据的另一个成因）。
 *
 * @param {string} text
 * @param {{ toleratePartialTail?: boolean }} [options]
 * @returns {TodoEvent[]}
 */
export function scanTodoEvents(text, options = {}) {
  const toleratePartialTail = options.toleratePartialTail !== false;
  const lines = String(text ?? '').split('\n');
  /** @type {TodoEvent[]} */
  const events = [];
  let order = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      // 坏行：跳过。⚠️ 尾行写了一半（会话正在追加）也是这一支。
      continue;
    }
    if (!obj || typeof obj !== 'object') continue;
    const message = (/** @type {any} */ (obj)).message;
    if (!message || typeof message !== 'object') continue;
    const at = Number((/** @type {any} */ (message)).timestamp) || 0;
    for (const one of eventsOfMessage(message)) {
      events.push({ todos: one.todos, shape: one.shape, at, order: order++ });
    }
  }

  return events;
}

/**
 * 从一堆事件里挑**最后一次有效清单**。
 *
 * ⚠️ 排序键 =（时间戳，出现顺序）：
 *   · 时间戳相同时按出现顺序（同一时刻先写的在前）；
 *   · 提醒块与真实调用**取更晚的那个** —— 提醒块只在下轮被注入时更新，
 *     常常比最后一次真实调用旧（这正是「老会话显旧数据」的根因）。
 *
 * @param {TodoEvent[]} events
 * @returns {TodoEvent | null}
 */
export function pickLatestEvent(events) {
  if (!Array.isArray(events) || !events.length) return null;
  let best = null;
  for (const one of events) {
    if (!best) { best = one; continue; }
    if (one.at > best.at || (one.at === best.at && one.order > best.order)) best = one;
  }
  return best;
}

/**
 * 从 messages.jsonl 的**文本**里解析出快照。
 *
 * 语义：
 *   · **取最后一次有效清单**（四种落盘形态都认，见 TODO_SHAPES）；
 *   · 同一条记录里 todowrite 调多次 ⇒ 最后一次为准；
 *   · 空文件 / 坏 JSON / 格式不符 / 空清单 ⇒ **返回 null，不抛错**。
 *
 * @param {string} text
 * @param {{ toleratePartialTail?: boolean }} [options]
 * @returns {TaskSnapshot | null}
 */
export function parseTaskSnapshot(text, options = {}) {
  const event = pickLatestEvent(scanTodoEvents(text, options));
  if (!event) return null;
  return summarizeTodos(event.todos, event.at);
}

/**
 * 一条任务的明细（宿主 todowrite 的形状）。
 * ⚠️ note 是**可选**的补充说明：todowrite 没有这个字段；
 *   Bunny 根会话形态下用它带「事项（space）名」。
 * @typedef {{content: string, status: string, priority: string, note?: string}} TaskItem
 */

/**
 * todos 数组 → 明细数组（状态保留原值，不在这里归一化）。
 * @param {unknown[]} todos
 * @returns {TaskItem[]}
 */
function toTaskItems(todos) {
  const out = [];
  for (const raw of todos) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const item = /** @type {any} */ (raw);
    out.push({
      content: String(item.content ?? '').trim(),
      status: String(item.status ?? '').trim(),
      priority: String(item.priority ?? '').trim(),
      note: '',
    });
  }
  return out;
}

/**
 * 快照 + 明细 + 出处（面板用）。
 *
 * ⚠️ **空清单 ≠ 读不到**：
 *   Agent 显式调 todowrite 清空清单 ⇒ 这是「暂无任务」（cleared=true），
 *   与「解析不到」（null / available=false）是两件事，界面不能混。
 *
 * @param {string} text
 * @param {{ toleratePartialTail?: boolean }} [options]
 * @returns {{snapshot: TaskSnapshot|null, items: TaskItem[], updatedAt: number, shape: string, cleared: boolean} | null}
 */
export function parseTaskPayload(text, options = {}) {
  const event = pickLatestEvent(scanTodoEvents(text, options));
  if (!event) return null;
  const items = toTaskItems(event.todos);
  if (!event.todos.length) {
    return { snapshot: null, items: [], updatedAt: event.at, shape: event.shape, cleared: true };
  }
  const snapshot = summarizeTodos(event.todos, event.at);
  if (!snapshot) return null;
  return { snapshot, items, updatedAt: event.at, shape: event.shape, cleared: false };
}

/* =========================================================
 * Bunny 根会话形态：任务清单在 Bunny 自己的分配任务表里
 * ========================================================= */

/**
 * 一条 Bunny 分配任务（bunny.sqlite 的 local_runtime_assignment_tasks 一行 + 补充字段）。
 * @typedef {{
 *   taskId?: string,
 *   sessionId?: string,
 *   goal?: string,
 *   completionState?: string|null,
 *   assignedAt?: number,
 *   updatedAt?: number,
 *   completionAt?: number,
 *   title?: string,
 *   spaceName?: string,
 *   status?: string,
 * }} BunnyAssignment
 */

/**
 * Bunny 的库在哪儿（<home>/bunny/data/bunny.sqlite）。
 * @param {string} hostHome
 * @returns {string}
 */
export function bunnyDbPathOf(hostHome) {
  return join(String(hostHome ?? ''), 'bunny', 'data', 'bunny.sqlite');
}

/**
 * goal 的第一行（当标题取不到时的退路）—— 任务名永远不能是空的。
 * @param {unknown} goal
 * @returns {string}
 */
function firstLineOfGoal(goal) {
  const text = String(goal ?? '').trim();
  if (!text) return '';
  const line = text.split(/\r?\n/).map((x) => x.trim()).find((x) => x) || '';
  return line.length > 60 ? line.slice(0, 60) + '…' : line;
}

/**
 * 分配任务行 → 明细 + 快照（**纯函数**，不碰磁盘，可单测）。
 *
 * ⚠️ **状态由状态推导**（不看百分比、不猜）：
 *   · completion_state === 'completed' ⇒ completed
 *   · completion_state 为空（未关闭）⇒ in_progress（与宿主自己标「[进行中]」一致）
 *   · 其它未知值 ⇒ pending（未知归 pending）
 *
 * ⚠️ 口径与 todowrite 形态**完全一致**：done/total、未全完成封顶 99%、两位小数。
 *
 * @param {BunnyAssignment[]} rows 已按派发时间倒序排好的分配任务
 * @returns {{snapshot: TaskSnapshot, items: TaskItem[], updatedAt: number, shape: string, cleared: boolean} | null}
 */
export function parseBunnyAssignments(rows) {
  if (!Array.isArray(rows) || !rows.length) return null;
  /** @type {TaskItem[]} */
  const items = [];
  let updatedAt = 0;
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue;
    const r = /** @type {BunnyAssignment} */ (raw);
    const content = String(r.title ?? '').trim() || firstLineOfGoal(r.goal);
    if (!content) continue;
    // ⚠⚠ **优先用显式状态**（派工批次口径按「是否已回传」算出来的那份），
    //   没有才退回旧的 completion_state 推导（老调用方行为不变）。
    const explicit = String(r.status ?? '').trim();
    const state = String(r.completionState ?? '').trim();
    let status = 'pending';
    if (explicit === 'completed' || explicit === 'in_progress' || explicit === 'pending') {
      status = explicit;
    } else if (state === 'completed') status = 'completed';
    else if (!state) status = 'in_progress';
    items.push({
      content,
      status,
      priority: '',
      // 事项（space）名：面板里当灰色摘要行显示（todowrite 没有这个字段，故走 note）。
      note: String(r.spaceName ?? '').trim(),
    });
    const at = Math.max(
      Number(r.updatedAt) || 0,
      Number(r.completionAt) || 0,
      Number(r.assignedAt) || 0,
    );
    if (at > updatedAt) updatedAt = at;
  }
  if (!items.length) return null;
  // 复用同一套计数口径（summarizeTodos）—— 不另写一份算法。
  const snapshot = summarizeTodos(items, updatedAt);
  if (!snapshot) return null;
  return { snapshot, items, updatedAt, shape: BUNNY_ROOT_SHAPE, cleared: false };
}

/**
 * 一条**统一工作项**（面板数据层的公共结构）。
 *
 * ⚠⚠ **为什么要统一**：面板展示的是「当前这次任务的工作分解与推进阶段」，
 *   而它的来源不止一种 —— 会话自己的 todowrite 清单、Bunny 主对话本轮派出的子任务，
 *   以后还可能有「阶段划分 / 计划」。三种来源统一成同一种形状，
 *   面板层就不必为每种来源各写一套渲染与计数（现在已按这个形状做）。
 *
 * @typedef {{
 *   id: string,
 *   title: string,
 *   status: 'completed' | 'in_progress' | 'pending',
 *   progress: number,
 *   source: string,
 *   order: number,
 *   startedAt: number,
 *   updatedAt: number,
 *   note?: string,
 *   changes?: TaskChange[],
 * }} WorkItem
 */

/**
 * todowrite 那条腿 → 统一工作项。
 *
 * ⚠⚠ **状态三态化**（与 Bunny 腿同口径）：completed / in_progress / pending，未知归 pending。
 * ⚠⚠ **progress 只有 0 / 100 两档**：todowrite 没有单条进度字段 ⇒ 不编中间值。
 * ⚠⚠ **order = 清单里的下标**：清单本身就是阶段顺序（Agent 写出来的次序）。
 *
 * @param {TaskItem[]} items
 * @param {string} source
 * @param {number} updatedAt
 * @returns {WorkItem[]}
 */
export function toWorkItems(items, source, updatedAt = 0) {
  const list = Array.isArray(items) ? items : [];
  const at = Number(updatedAt) || 0;
  return list.map((item, index) => {
    const raw = String(item.status ?? '').trim();
    const status = raw === 'completed' ? 'completed' : raw === 'in_progress' ? 'in_progress' : 'pending';
    const title = String(item.content ?? '').trim();
    return {
      // ⚠⚠ id：内容哈希（同一来源内稳定）；不同来源同名时靠 source 区分。
      id: 'todowrite-' + hashText(title) + '-' + index,
      title,
      status,
      progress: status === 'completed' ? 100 : 0,
      source: String(source || 'todowrite'),
      order: index,
      startedAt: at,
      updatedAt: at,
      ...(item.note ? { note: String(item.note) } : {}),
      changes: [],
    };
  });
}

/**
 * 文本 → 短哈希（给工作项造稳定 id 用）。
 * ⚠⚠ 只用于**同一来源内**区分同名项，不是安全哈希。
 * @param {string} text
 * @returns {string}
 */
export function hashText(text) {
  const s = String(text ?? '');
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

/* =========================================================
 * 「本轮」切分：把累计台账收窄到当前这一次任务
 * ========================================================= */

/**
 * 本轮切分的**静默阈值**：距上一次**用户真发话**超过它，就算断了一段。
 *
 * ⚠⚠ **阈值是算出来的，不是写死的分钟数**（2026-11-25 改）：
 *   旧版把 60 分钟写死在代码里（ROUND_IDLE_GAP_MS）⇒ 阈值与「这次工作」无关：
 *   换个节奏（午休久一点、或连着追着问）就会把本轮切碎，或者把历史带进来。
 *   现在改成：**从本会话自己的用户节奏里导出** ——
 *   取最近 ROUND_SEGMENT_WINDOW_DAYS 天内「相邻两次用户真发话的间隔」，
 *   取第 ROUND_IDLE_GAP_PERCENTILE 百分位，再夹到 [MIN, MAX] 里。
 *
 * ⚠⚠ **判据是「会话内的轮次连续性」，不是时间窗**：
 *   先由根会话的**用户轮次**排出时间轴，再取**最后一个连续段**，
 *   最后只认派发轮次落在这一段里的任务（⚠⚠ 靠 local_runtime_assignment_task_events
 *   里 task.opened 的 dispatchTurnId 锚定到具体轮次，不是靠 assigned_at_ms 猜）。
 */
export const ROUND_IDLE_GAP_MIN_MS = 45 * 60 * 1000;
export const ROUND_IDLE_GAP_MAX_MS = 180 * 60 * 1000;
export const ROUND_IDLE_GAP_FALLBACK_MS = 60 * 60 * 1000;
export const ROUND_IDLE_GAP_PERCENTILE = 0.9;
export const ROUND_SEGMENT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * **当前事项收敛**开关：true = 面板只显示「用户此刻在推进的那件事」的分解。
 *
 * ⚠⚠ 改成 false ⇒ 同段内其它事项（并行线，例如小红书账号运营）也计入分母。
 *   事项归属来自 bunny.sqlite 的 local_runtime_task_space_sessions（宿主自己写的）。
 */
export const ROUND_SPACE_FILTER = true;

/**
 * 这个 user 轮次是**用户真发话**，还是宿主注入的子任务回报？
 *
 * ⚠⚠ **判据是宿主自己写下的字段**：local_runtime_message_rows.source_context_json
 *   里的 origin.assignmentReport —— 有它 ⇒ 这条 user 消息是「宿主把子任务完成
 *   情况回报进来」，**不是用户敲的**；没有它 ⇒ 用户自己发的。
 *
 * ⚠⚠ **为什么必须区分**：子任务回报会**插在**用户的两句话中间。
 *   当成「用户还在说话」会把用户真实的离开（午休、吃饭）桥接掉，
 *   让工作段被撑得过长；反过来，一个跑了很久的子任务迟到的回报，
 *   会在用户早已离开的时间轴上留下一条假的“活动”。
 *
 * @param {unknown} sourceContextJson
 * @returns {boolean} true = 用户真发话
 */
export function isUserSpoke(sourceContextJson) {
  let ctx = null;
  try {
    ctx = JSON.parse(String(sourceContextJson ?? '{}'));
  } catch {
    ctx = null;
  }
  if (!ctx || typeof ctx !== 'object') return true;
  const origin = (/** @type {any} */ (ctx)).origin;
  if (!origin || typeof origin !== 'object') return true;
  if ((/** @type {any} */ (origin)).assignmentReport) return false;
  return true;
}

/**
 * 从一段轮次里导出**静默阈值**（自适应，不是写死的分钟数）。
 *
 * ⚠⚠ **纯函数**（不碰磁盘），可单测。
 *
 * @param {{turnId: string, at: number, spoke?: boolean}[]} turns
 * @param {{windowMs?: number, percentile?: number}} [options]
 * @returns {number} 毫秒
 */
export function deriveIdleGapMs(turns, options = {}) {
  const windowMs = Number(options.windowMs) > 0 ? Number(options.windowMs) : ROUND_SEGMENT_WINDOW_MS;
  const pct = Number(options.percentile) > 0 ? Number(options.percentile) : ROUND_IDLE_GAP_PERCENTILE;
  const list = (Array.isArray(turns) ? turns : [])
    .filter((t) => t && t.turnId && t.at > 0 && t.spoke !== false)
    .slice()
    .sort((a, b) => a.at - b.at);
  if (list.length < 4) return ROUND_IDLE_GAP_FALLBACK_MS;
  const newest = list[list.length - 1].at;
  /** @type {number[]} */
  const gaps = [];
  // ⚠⚠ **从最新往回收集**（列表按时间升序）：一旦越过窗口就停。
  //   反过来从最旧开始收集的话，第一步就会因为「最旧的那条超出窗口」而直接跳出，
  //   结果一条间隔都收集不到（实测踩过：阈值永远退化成兜底值 60 分钟）。
  for (let i = list.length - 1; i > 0; i -= 1) {
    if (newest - list[i - 1].at > windowMs) break;
    const gap = list[i].at - list[i - 1].at;
    if (gap > 0) gaps.push(gap);
  }
  if (!gaps.length) return ROUND_IDLE_GAP_FALLBACK_MS;
  gaps.sort((a, b) => a - b);
  const index = Math.min(gaps.length - 1, Math.max(0, Math.ceil(pct * gaps.length) - 1));
  const derived = gaps[index];
  return Math.min(ROUND_IDLE_GAP_MAX_MS, Math.max(ROUND_IDLE_GAP_MIN_MS, derived));
}

/**
 * 取「当前工作段」：从最新一个轮次往回走，**静默**超过阈值就断。
 *
 * ⚠⚠ **静默按「距上一次用户真发话」算，不是按「距上一个轮次」算**：
 *   宿主注入的子任务回报会插在用户的两句话中间，按轮次间距算就会把用户
 *   真实的离开桥接掉、把工作段撑得过长；按「距上一次真实用户发话」算，
 *   用户一停手超过阈值，这一段就真的断了，而回报轮次仍留在段内
 *   （它们的派发血缘照常生效）。
 *
 * ⚠⚠ **纯函数**（不碰磁盘），可单测。
 *
 * @param {{turnId: string, at: number, spoke?: boolean}[]} turns
 * @param {number} gapMs 静默阈值（毫秒）
 * @returns {Set<string>} 落在当前工作段里的轮次 id
 */
export function lastContinuousWorkSegment(turns, gapMs = ROUND_IDLE_GAP_FALLBACK_MS) {
  const list = (Array.isArray(turns) ? turns : []).filter((t) => t && t.turnId && t.at > 0);
  if (!list.length) return new Set();
  const sorted = list.slice().sort((a, b) => a.at - b.at);
  const gap = Number(gapMs) > 0 ? Number(gapMs) : ROUND_IDLE_GAP_FALLBACK_MS;
  /** @type {Set<string>} */
  const segment = new Set();
  let lastSpokeAt = 0;
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    const turn = sorted[i];
    // ⚠⚠ 静默 = 这一轮距离「最近一次用户真发话」有多久。
    // ⚠️⚠️ **先判静默、再更新 lastSpokeAt** —— 顺序反了会把真正的那段静默吞掉：
    //   遇到用户发话的那一轮时，若先把它自己登记成「刚刚才说过话」，
    //   下一轮更老的轮次就只差 0 分钟，永远断不开（用户离开多久都不断）。
    if (lastSpokeAt && lastSpokeAt - turn.at > gap) break;
    if (turn.spoke !== false) lastSpokeAt = turn.at;
    segment.add(turn.turnId);
  }
  return segment;
}

/**
 * 退路口径的时间窗（拿不到可靠会话标识时才用）：最近 24 小时。
 *⚠⚠ 这条是**退路**，必须在文档与载荷里明确标注（scope.mode='fallback-window'）。
 */
export const ROUND_FALLBACK_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * 取「最后一个连续段」：从最新一个轮次往回走，相邻间隔 ≤ gapMs 就继续，
 * 遇到断点停。
 *
 * ⚠⚠ **纯函数**（不碰磁盘），可单测。
 *
 * @param {{turnId: string, at: number}[]} turns 已按时间升序排好的轮次
 * @param {number} gapMs 空闲阈值（毫秒）
 * @returns {Set<string>} 落在最后一段里的轮次 id
 *
 * ⚠⚠ **已被 lastContinuousWorkSegment 取代**（2026-11-25）：这个版本按「轮次间距」
 *   判静默，会被宿主注入的子任务回报桥接掉；新版本按「距上一次用户真发话」判。
 *   保留导出只为兼容旧调用与自检。
 */
export function lastContinuousTurnBatch(turns, gapMs = ROUND_IDLE_GAP_FALLBACK_MS) {
  const list = Array.isArray(turns) ? turns.filter((t) => t && t.turnId && t.at > 0) : [];
  if (!list.length) return new Set();
  const sorted = list.slice().sort((a, b) => a.at - b.at);
  const gap = Number(gapMs) > 0 ? Number(gapMs) : ROUND_IDLE_GAP_FALLBACK_MS;
  /** @type {Set<string>} */
  const batch = new Set([sorted[sorted.length - 1].turnId]);
  for (let i = sorted.length - 1; i > 0; i -= 1) {
    if (sorted[i].at - sorted[i - 1].at > gap) break;
    batch.add(sorted[i - 1].turnId);
  }
  return batch;
}

/**
 * 退路口径：按 assigned_at_ms 取最近 N 毫秒内派发的任务。
 * @param {{assignedAt?: number}[]} rows
 * @param {number} now
 * @param {number} windowMs
 * @returns {boolean[]} 与 rows 等长的保留标记
 */
export function fallbackWindowMask(rows, now, windowMs = ROUND_FALLBACK_WINDOW_MS) {
  const list = Array.isArray(rows) ? rows : [];
  const t = Number(now) || 0;
  const win = Number(windowMs) > 0 ? Number(windowMs) : ROUND_FALLBACK_WINDOW_MS;
  return list.map((row) => {
    const at = Number((row && row.assignedAt) || 0);
    if (!at) return false;
    return t - at <= win;
  });
}

/**
 * 派发轮次 → 任务 id 的映射（来自 bunny.sqlite 的 task.opened 事件）。
 *
 * ⚠⚠ **依据**：local_runtime_assignment_task_events 里 type='task.opened' 的
 *   payload_json.dispatchTurnId —— 它记的是「这条任务是在根会话的哪一个 turn 上被派出去的」。
 *   这是**宿主自己写下的血缘**，不是靠时间戳猜出来的。
 *
 * @param {any} db
 * @returns {Map<string, string>} taskId → dispatchTurnId
 */
function readDispatchTurns(db) {
  /** @type {Map<string, string>} */
  const out = new Map();
  try {
    const rows = db
      .prepare(
        "SELECT task_id, payload_json FROM local_runtime_assignment_task_events WHERE type = 'task.opened'",
      )
      .all();
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const r = /** @type {any} */ (row);
      const taskId = String(r.task_id ?? '');
      if (!taskId) continue;
      let payload = {};
      try {
        payload = JSON.parse(String(r.payload_json ?? '{}'));
      } catch {
        payload = {};
      }
      const turn = String(payload.dispatchTurnId ?? '').trim();
      if (turn) out.set(taskId, turn);
    }
  } catch {
    // ⚠⚠ 读不到就当没有血缘信息（退路窗口会接手）。
  }
  return out;
}

/* =========================================================
 * 派工批次口径（**新默认**）：一次派工 = 一个批次
 * ========================================================= */

/**
 * 派工批次口径（面板的**新默认**口径）。
 *
 * ⚠⚠⚠ **口径的方向（2026-11-25 用户纠正后的样子）**：
 *   面板看的不是「一段时间里派过的所有任务」，而是**一次派工批次** ——
 *   任务会话被派出就进面板，跑着是进行中，回来就是已完成；
 *   一个批次全部回来就收工，下一次派工开新批次；早该收尾的历史批次**不再占分母**。
 *
 *   三条硬规则：
 *   1. **批次起点** = 根会话里「最后一次派出任务」的那个用户轮次；
 *   2. **在飞优先** = 只要还有任何任务没回传（不管它属于哪一批），它必须一直显示，
 *      绝不能因为批次切换而消失；
 *   3. **状态以是否已回传为准** = 宿主注入的 assignmentReport / 任务已关闭 ⇒ 已完成；
 *      没回传 ⇒ 进行中（已开始）或待开始（还没开始）。
 */
export const DISPATCH_BATCH_MODE = 'dispatch-batch';

/**
 * 对照口径（保留）：工作段 + 当前事项收敛（旧实现，留给用户对比选）。
 */
export const ROUND_MODE = 'session-batch';

/**
 * 面板可选的两套口径（**第一个是默认**）。
 */
export const TASK_METRIC_MODES = [DISPATCH_BATCH_MODE, ROUND_MODE];

/**
 * 派工批次口径下，一条任务需要的全部信息。
 * @typedef {{
 *   taskId: string,
 *   sessionId?: string,
 *   assignedAt?: number,
 *   dispatchTurnId?: string,
 *   started?: boolean,
 *   returned?: boolean,
 *   status?: string,
 * }} DispatchRow
 */

/**
 * 派工批次口径的结果。
 * @typedef {{
 *   mode: string,
 *   kept: DispatchRow[],
 *   batchTurnId: string,
 *   batchTurnAt: number,
 *   batchTaskCount: number,
 *   inFlightCount: number,
 *   totalBefore: number,
 *   keptCount: number,
 * }} DispatchBatchScope
 */

/**
 * 算「派工批次」范围（**纯函数**，不碰磁盘，可单测）。
 *
 * ⚠⚠ **判据（一步一步说清）**：
 *   1. 只认**锚在轮次上**的任务（血缘 = 宿主写在 task.opened / task.reassigned 里的
 *      dispatchTurnId，不是拿时间戳猜的）；
 *   2. **批次起点** = 这些任务里**最后一次派出**的那个轮次（轮次时刻最晚的那个；
 *      同一时刻再按派发时刻取更晚的）；
 *   3. **批次** = 该轮次及之后派出的全部任务；
 *   4. **在飞优先** = 任何**没回传**的任务（不管属于哪一批，也不管有没有血缘）
 *      都必须一起显示 ⇒ 批次切换不会让在飞任务掉出面板；
 *   5. 已回传的历史批次**不再占分母**（不回灌）。
 *
 * ⚠⚠ **负向注入能抓到它**：把某个任务的 returned 翻成 true，它就会从在飞集合里掉出去；
 *   把锚点轮次换掉，整批会跟着换批 —— 判据不是恒真。
 *
 * @param {DispatchRow[]} rows 这个根会话派出过的全部任务
 * @param {{turnId: string, at: number}[]} timeline 根会话的轮次时间轴
 * @returns {DispatchBatchScope | null} 判不出来就是 null（调用方走退路，不猜）
 */
export function computeDispatchBatchScope(rows, timeline) {
  const list = (Array.isArray(rows) ? rows : []).filter(Boolean);
  const turns = (Array.isArray(timeline) ? timeline : []).filter((t) => t && t.turnId && t.at > 0);
  if (!list.length || !turns.length) return null;
  /** @type {Map<string, number>} */
  const turnAt = new Map();
  for (const turn of turns) turnAt.set(String(turn.turnId), Number(turn.at) || 0);

  // ① 只认锚在轮次上的任务。
  const anchored = list.filter((row) => {
    const turn = String(row.dispatchTurnId ?? '');
    return Boolean(turn) && turnAt.has(turn);
  });
  if (!anchored.length) return null;

  // ② 批次起点 = 最后一次派出任务的那个轮次。
  const ordered = anchored.slice().sort((a, b) => {
    const ta = turnAt.get(String(a.dispatchTurnId)) || 0;
    const tb = turnAt.get(String(b.dispatchTurnId)) || 0;
    if (ta !== tb) return ta - tb;
    return (Number(a.assignedAt) || 0) - (Number(b.assignedAt) || 0);
  });
  const last = ordered[ordered.length - 1];
  const startTurn = String(last.dispatchTurnId);
  const startAt = turnAt.get(startTurn) || 0;

  // ③ 批次 = 该轮次及之后派出的全部任务。
  const batch = anchored.filter((row) => (turnAt.get(String(row.dispatchTurnId)) || 0) >= startAt);
  // ④ 在飞优先：没回传的一律带上（没有血缘的也算 —— 它确实派出去了、确实还没回来）。
  const inFlight = list.filter((row) => {
    if (batch.indexOf(row) >= 0) return false;
    if (row.returned === true) return false;
    return true;
  });
  const kept = [...batch, ...inFlight].sort(
    (a, b) => (Number(a.assignedAt) || 0) - (Number(b.assignedAt) || 0),
  );
  // 批次里涉及几个派发轮次（一个轮次可以派多个任务）。
  const batchTurns = new Set(batch.map((row) => String(row.dispatchTurnId)));
  return {
    mode: DISPATCH_BATCH_MODE,
    kept,
    batchTurnId: startTurn,
    batchTurnAt: startAt,
    batchTurnCount: batchTurns.size,
    batchTaskCount: batch.length,
    inFlightCount: inFlight.length,
    totalBefore: list.length,
    keptCount: kept.length,
  };
}

/* =========================================================
 * 严格「本轮」口径的闸门（面板只许看本轮批次）
 * ========================================================= */

/**
 * 哪些 scope 才算**严格的本轮**（更早的批次一条都不在里面）。
 *
 * ⚠⚠ **为什么只有这两种**（2026-11-26）：
 *   · dispatch-batch    —— 一次派工 = 一个批次（面板的**默认口径**）：
 *     批次起点 = 根会话里最后一次派出任务的那个轮次；其后派出的都算本轮；
 *     在飞任务永远显示；批次全回传后收工；**更早的批次一条不带、不进分母**。
 *   · session-todowrite —— 会话自己刚写下的活清单（会话内的活事实），
 *     它本来就是「此刻这件事」⇒ 天然就是本轮。
 *
 * ⚠⚠⚠ **被挡在外面的两种**：
 *   · session-batch（对照口径：工作段 + 当前事项收敛）——
 *     ⚠️ 它**含更早批次的已完成条目**（实测：本机 9 条里 7 条是更早批次的已完成任务）
 *     ⇒ 拿它顶替「本轮」就是把历史搬回面板。
 *   · fallback-window（退路口径：最近 24 小时）—— 同理，含历史。
 *
 * @type {readonly string[]}
 */
export const STRICT_ROUND_SCOPES = Object.freeze(['dispatch-batch', 'session-todowrite']);

/**
 * 这个 scope 是不是**严格的本轮**（不含更早批次）。
 *
 * @param {unknown} mode
 * @returns {boolean}
 */
export function isStrictRoundScope(mode) {
  return STRICT_ROUND_SCOPES.indexOf(String(mode ?? '')) >= 0;
}

/**
 * 把一份取数结果裁到「严格的本轮」（**纯函数**，不碰磁盘，可单测）。
 *
 * ⚠⚠ **这是面板取数范围的唯一闸门**（2026-11-26）：
 *   数据层本来就有派工批次口径（computeDispatchBatchScope），但它**判不出来**的时候
 *   会退到「工作段 + 事项收敛」那套对照口径 —— 而那一套**含更早批次的已完成条目**
 *   （实测：对照口径 9 条里 7 条是更早批次的已完成任务）。
 *   ⇒ 面板要的是「本轮」，不是「对照」：判不出批次时**宁可一条都不给**
 *   （面板显示「本轮批次待判定」），也绝不把历史条目摆到用户面前。
 *
 * ⚠⚠ **三类条数只从本轮那批工作项里数**（completed / in_progress / 其余归待办）
 *   —— 与 roundProgressOf 的计数规则**逐字一致**，不另写一套。
 *
 * @param {any} payload readTaskPayload() 的结果
 * @param {number} [now]
 * @returns {{
 *   strict: boolean, mode: string, reason: string,
 *   items: any[], counts: {total: number, done: number, active: number, pending: number},
 *   roundProgress: any, updatedAt: number,
 * }}
 */
export function strictRoundView(payload, now = Date.now()) {
  const src = payload && typeof payload === 'object' ? payload : {};
  const scope = src.scope && typeof src.scope === 'object' ? src.scope : null;
  const mode = String((scope && scope.mode) || '');
  const strict = isStrictRoundScope(mode);
  /** @type {any[]} */
  const items = strict && Array.isArray(src.workItems) ? src.workItems : [];
  const counts = { total: items.length, done: 0, active: 0, pending: 0 };
  for (const item of items) {
    const status = String((item && item.status) || '');
    if (status === 'completed') counts.done += 1;
    else if (status === 'in_progress') counts.active += 1;
    else counts.pending += 1;
  }
  // ⚠⚠ **进度沿用既有口径**（task-progress.mjs）：等权 / 剩余时间加权 / 完成率 三套并列。
  //   载荷里没有就现算一遍（口径同一个函数，不另起一套算法）。
  const roundProgress = strict
    ? (src.roundProgress || (items.length ? roundProgressOf(items, now) : null))
    : null;
  return {
    strict,
    mode,
    // ⚠️ reason 写清**为什么不给**（面板照它显示，不猜）。
    reason: strict ? '' : (mode ? ('scope-not-strict:' + mode) : 'scope-missing'),
    items,
    counts,
    roundProgress,
    updatedAt: Number(src.updatedAt) || 0,
  };
}

/**
 * 派工血缘（任务 → 它被**派出**的那个轮次）。
 *
 * ⚠⚠ 依据：bunny.sqlite 的 local_runtime_assignment_task_events 里
 *   type='task.opened' 的 payload_json.dispatchTurnId ——
 *   那是**宿主自己写下的血缘**（这条任务会话是在根会话的哪一个 turn 上被派出去的），
 *   不是靠时间戳猜出来的。
 *
 * ⚠⚠⚠ **只认 task.opened，不认 task.reassigned**（2026-11-25 实测踩到）：
 *   宿主在**回报注入**的那一轮里会把刚回来的任务**重派**一次，
 *   那条 task.reassigned 的 dispatchTurnId 指向的其实是**回报注入轮**
 *   （source_context_json.origin.assignmentReport，不是用户发话）。
 *   ⇒ 用它锚定批次，批次起点会落在「任务回来」那一刻，而不是「用户派工」那一刻 ——
 *   批次口径整个就歪了。
 *   （task.reassigned 只作为「任务又开始跑了」的生命周期**信号**用，不当派工锚点。）
 *
 * @param {any} db
 * @param {(turnId: string) => number} [turnAtOf] 轮次时刻（没有就按事件顺序取最晚）
 * @returns {Map<string, string>} taskId → dispatchTurnId
 */
function readLatestDispatchTurns(db, turnAtOf) {
  /** @type {Map<string, {turnId: string, at: number, order: number}>} */
  const seen = new Map();
  try {
    const rows = db
      .prepare(
        "SELECT task_id, type, payload_json, created_at_ms FROM local_runtime_assignment_task_events"
        + " WHERE type = 'task.opened' ORDER BY seq ASC",
      )
      .all();
    let order = 0;
    for (const row of rows) {
      order += 1;
      if (!row || typeof row !== 'object') continue;
      const r = /** @type {any} */ (row);
      const taskId = String(r.task_id ?? '');
      if (!taskId) continue;
      let payload = {};
      try {
        payload = JSON.parse(String(r.payload_json ?? '{}'));
      } catch {
        payload = {};
      }
      const turn = String(payload.dispatchTurnId ?? '').trim();
      if (!turn) continue;
      const at =
        typeof turnAtOf === 'function'
          ? Number(turnAtOf(turn)) || 0
          : Number(r.created_at_ms) || 0;
      const prev = seen.get(taskId);
      // ⚠ 同一轮次里重派多次 ⇒ 还是那一轮（不换批）。
      if (!prev || at > prev.at || (at === prev.at && order > prev.order)) {
        seen.set(taskId, { turnId: turn, at, order });
      }
    }
  } catch {
    // ⚠ 读不到就当没有血缘信息（调用方走退路，不猜）。
  }
  /** @type {Map<string, string>} */
  const out = new Map();
  for (const [taskId, info] of seen) out.set(taskId, info.turnId);
  return out;
}

/**
 * 每条任务的**生命周期信号**（判「是否已回传」的依据）。
 *
 * ⚠⚠ 判据（按时刻取**最后一条**信号）：
 *   · task.opened / task.reopened / task.reassigned ⇒ 又开始跑了 ⇒ 进行中
 *   · task.reported（回报）/ task.closed（关闭）        ⇒ 已回传 ⇒ 已完成
 *   · 一条信号都没有 ⇒ 还没开始 ⇒ 待开始
 *
 * ⚠⚠ **为什么不能只看 completion_state**：任务被重开后 completion_state 可能还留着
 *   上一次的 'completed' ⇒ 面板会把还在跑的任务显示成已完成。
 *
 * @param {any} db
 * @returns {Map<string, {at: number, kind: 'open'|'returned'}[]>}
 */
function readTaskSignals(db) {
  /** @type {Map<string, {at: number, kind: 'open'|'returned'}[]>} */
  const out = new Map();
  try {
    const rows = db
      .prepare(
        "SELECT task_id, type, created_at_ms FROM local_runtime_assignment_task_events"
        + " WHERE type IN ('task.opened','task.reopened','task.reassigned','task.reported','task.closed')"
        + " ORDER BY seq ASC",
      )
      .all();
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const r = /** @type {any} */ (row);
      const taskId = String(r.task_id ?? '');
      if (!taskId) continue;
      const type = String(r.type ?? '');
      const kind = type === 'task.reported' || type === 'task.closed' ? 'returned' : 'open';
      if (!out.has(taskId)) out.set(taskId, []);
      out.get(taskId).push({ at: Number(r.created_at_ms) || 0, kind });
    }
  } catch {
    // ⚠ 读不到就当没有信号（调用方按「没回传」处理，宁可多显示不漏显示）。
  }
  return out;
}

/**
 * 根会话收到的**子任务回报注入**（assignmentReport）—— 「已回传」的第二个依据。
 *
 * ⚠ 依据：宿主 runtime-state.sqlite 的 local_runtime_message_rows.source_context_json
 *   里的 origin.assignmentReport.items[].sessionId —— 宿主把任务回传时写下的。
 *
 * @param {string} sessionId 根会话 id
 * @param {TaskOptions & {sqlitePath?: string}} [options]
 * @returns {Promise<Map<string, {at: number, state: string}>>} 子会话 id → 回报
 */
export async function readAssignmentReports(sessionId, options = {}) {
  /** @type {Map<string, {at: number, state: string}>} */
  const out = new Map();
  const id = String(sessionId ?? '').trim();
  if (!id) return out;
  try {
    const hostHome = await hostHomeOf(options);
    if (!hostHome) return out;
    const sqlitePath =
      options.sqlitePath || join(hostHome, 'v2', 'sqlite', 'runtime-state.sqlite');
    if (!existsSync(sqlitePath)) return out;
    let db = null;
    try {
      const { DatabaseSync } = await import('node:sqlite');
      db = new DatabaseSync(sqlitePath, { readOnly: true });
      const rows = db
        .prepare(
          "SELECT created_at_ms, source_context_json FROM local_runtime_message_rows"
          + " WHERE session_id = ? AND role = 'user' ORDER BY id ASC",
        )
        .all(id);
      for (const row of rows) {
        if (!row || typeof row !== 'object') continue;
        const r = /** @type {any} */ (row);
        let ctx = null;
        try {
          ctx = JSON.parse(String(r.source_context_json ?? '{}'));
        } catch {
          ctx = null;
        }
        const origin = ctx && typeof ctx === 'object' ? (/** @type {any} */ (ctx)).origin : null;
        const report =
          origin && typeof origin === 'object' ? (/** @type {any} */ (origin)).assignmentReport : null;
        if (!report || typeof report !== 'object') continue;
        const items = Array.isArray((/** @type {any} */ (report)).items)
          ? (/** @type {any} */ (report)).items
          : [];
        const at = Number(r.created_at_ms) || 0;
        for (const item of items) {
          if (!item || typeof item !== 'object') continue;
          const sid = String((/** @type {any} */ (item)).sessionId ?? '').trim();
          if (!sid) continue;
          const state = String((/** @type {any} */ (item)).state ?? '').trim();
          const prev = out.get(sid);
          if (!prev || at >= prev.at) out.set(sid, { at, state });
        }
      }
    } finally {
      try {
        if (db) db.close();
      } catch {
        // ⚠ 忽略关闭失败。
      }
    }
  } catch {
    // ⚠ 读不到就当没有回报（不抛错）。
  }
  return out;
}

/**
 * 根会话的**用户轮次时间轴**（宿主 runtime-state.sqlite 的 local_runtime_message_rows）。
 *
 * ⚠⚠ **只读**，按 session_id 走索引（实测 383 个轮次只要 2ms）。
 *
 * ⚠⚠ 每条轮次额外带一个 **spoke** 标记：这一轮是**用户真发话**（true），
 *   还是宿主注入的子任务回报（false）—— 判据见 isUserSpoke。
 *
 * @param {string} sessionId 根会话 id
 * @param {TaskOptions & {sqlitePath?: string}} options
 * @returns {Promise<{turnId: string, at: number, spoke: boolean}[]>}
 */
export async function readUserTurnTimeline(sessionId, options = {}) {
  const id = String(sessionId ?? '').trim();
  if (!id) return [];
  const hostHome = await hostHomeOf(options);
  if (!hostHome) return [];
  const sqlitePath = options.sqlitePath || join(hostHome, 'v2', 'sqlite', 'runtime-state.sqlite');
  if (!existsSync(sqlitePath)) return [];
  let db = null;
  try {
    const { DatabaseSync } = await import('node:sqlite');
    db = new DatabaseSync(sqlitePath, { readOnly: true });
    // ⚠⚠ 取该会话所有 user 行（按 id 升序），在 JS 里按 turn_id 归并：
    //   同一个 turn 可能有多条 user 行；**第一条**（最早的 id）就是这条 turn 的
    //   那条 user 消息，它的 source_context_json 决定 spoke。
    const rows = db
      .prepare(
        "SELECT id, turn_id, created_at_ms, source_context_json FROM local_runtime_message_rows"
        + " WHERE session_id = ? AND role = 'user' ORDER BY id ASC",
      )
      .all(id);
    /** @type {Map<string, {turnId: string, at: number, spoke: boolean}>} */
    const byTurn = new Map();
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const r = /** @type {any} */ (row);
      const turnId = String(r.turn_id ?? '');
      if (!turnId) continue;
      const at = Number(r.created_at_ms) || 0;
      const prev = byTurn.get(turnId);
      if (!prev) {
        byTurn.set(turnId, { turnId, at, spoke: isUserSpoke(r.source_context_json) });
      } else if (at && (!prev.at || at < prev.at)) {
        // ⚠⚠ 同一 turn 的更早一条 user 行 ⇒ 以它为准（轮次起点）。
        prev.at = at;
      }
    }
    /** @type {{turnId: string, at: number, spoke: boolean}[]} */
    const out = [];
    for (const turn of byTurn.values()) {
      if (turn.at > 0) out.push(turn);
    }
    out.sort((a, b) => a.at - b.at);
    return out;
  } catch {
    return [];
  } finally {
    try {
      if (db) db.close();
    } catch {
      // ⚠⚠ 忽略关闭失败。
    }
  }
}

/**
 * 一条任务的**变更历史**（时间点 + 状态迁移）。
 *
 * ⚠⚠ **依据**：bunny.sqlite 的 local_runtime_assignment_task_events ——
 *   task.opened → task.reported/review.finished → task.closed 是这条任务真实的生命周期事件。
 *   ⚠⚠ **不凭空造字段**：只映射到面板口径里的三态（completed / in_progress / pending），
 *   没有依据的阶段就不出现。
 *
 * @typedef {{
 *   at: number,
 *   status: 'completed' | 'in_progress' | 'pending',
 *   event: string,
 *   detail?: string,
 * }} TaskChange
 */

/**
 * 事件类型 → 面板三态。
 *⚠⚠ 只认有依据的：opened（进行中）/ reported·closed（完成）。
 * @param {string} type
 * @param {any} payload
 * @returns {{status: 'completed' | 'in_progress' | 'pending', event: string, detail?: string} | null}
 */
export function classifyTaskEvent(type, payload) {
  const p = payload && typeof payload === 'object' ? payload : {};
  switch (type) {
    case 'task.opened':
      return { status: 'in_progress', event: '派发', detail: p.trigger ? String(p.trigger) : undefined };
    case 'task.reported':
      return { status: 'in_progress', event: '回报', detail: p.state ? String(p.state) : undefined };
    case 'review.finished':
      return { status: 'in_progress', event: '复核', detail: p.result ? String(p.result) : undefined };
    case 'task.closed': {
      const state = String(p.state ?? 'completed');
      return {
        status: state === 'completed' ? 'completed' : 'in_progress',
        event: '关闭',
        detail: p.reason ? String(p.reason) : undefined,
      };
    }
    default:
      // ⚠⚠ 其它事件（details_set / stalled / reassigned / reopened ……）没有
      //   面板三态上的对应含义 ⇒ 不进变更历史（不编造）。
      return null;
  }
}

/**
 * 读一批任务的变更历史（纯函数之外的 IO 部分）。
 * @param {any} db
 * @param {string[]} taskIds
 * @returns {Map<string, TaskChange[]>}
 */
function readTaskChanges(db, taskIds) {
  /** @type {Map<string, TaskChange[]>} */
  const out = new Map();
  const ids = (taskIds || []).filter(Boolean);
  if (!ids.length) return out;
  try {
    const rows = db
      .prepare(
        "SELECT task_id, type, payload_json, created_at_ms FROM local_runtime_assignment_task_events"
        + " WHERE task_id IN (" + ids.map(() => '?').join(',') + ") ORDER BY created_at_ms ASC",
      )
      .all(...ids);
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const r = /** @type {any} */ (row);
      const taskId = String(r.task_id ?? '');
      if (!taskId) continue;
      let payload = {};
      try {
        payload = JSON.parse(String(r.payload_json ?? '{}'));
      } catch {
        payload = {};
      }
      const mapped = classifyTaskEvent(String(r.type ?? ''), payload);
      if (!mapped) continue;
      const at = Number(r.created_at_ms) || 0;
      if (!at) continue;
      if (!out.has(taskId)) out.set(taskId, []);
      /** @type {TaskChange[]} */
      const list = /** @type {any} */ (out.get(taskId));
      list.push({
        at,
        status: mapped.status,
        event: mapped.event,
        ...(mapped.detail ? { detail: mapped.detail } : {}),
      });
    }
  } catch {
    // ⚠⚠ 读不到就当没有变更历史（面板显示「无变更记录」，不编）。
  }
  return out;
}

/**
 * 只读打开 Bunny 的库；readOnly 打不开（WAL 需要恢复）时，退化成「拷到临时目录再读」。
 *
 * ⚠️ **绝不动宿主数据库**：拷贝写的是临时目录里的副本。
 *
 * @param {string} dbPath
 * @returns {Promise<any>} DatabaseSync 实例（调用方负责 close）
 */
async function openBunnyDb(dbPath) {
  const { DatabaseSync } = await import('node:sqlite');
  try {
    return new DatabaseSync(dbPath, { readOnly: true });
  } catch {
    // 退化路径：拷 db + wal（**不拷 shm**：旧 shm 反而会干扰 WAL 恢复）。
    const { mkdtemp, copyFile } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const dir = await mkdtemp(join(tmpdir(), 'bunny-ball-db-'));
    const copy = join(dir, 'bunny.sqlite');
    await copyFile(dbPath, copy);
    try {
      await copyFile(dbPath + '-wal', copy + '-wal');
    } catch {
      // 没有 WAL 也照样能读。
    }
    return new DatabaseSync(copy);
  }
}

/**
 * 查这批任务各自属于哪个「事项」（space）。
 * @param {any} db
 * @param {string[]} sessionIds
 * @returns {Map<string, string>}
 */
function readSpaceNames(db, sessionIds) {
  /** @type {Map<string, string>} */
  const out = new Map();
  try {
    const rows = db
      .prepare(
        'SELECT ss.session_id AS sid, sp.name AS name FROM local_runtime_task_space_sessions ss'
        + ' LEFT JOIN local_runtime_task_spaces sp ON sp.id = ss.space_id',
      )
      .all();
    const want = new Set(sessionIds.map((x) => String(x)));
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const sid = String((/** @type {any} */ (row)).sid ?? '');
      if (!sid || !want.has(sid)) continue;
      const name = String((/** @type {any} */ (row)).name ?? '').trim();
      if (name) out.set(sid, name);
    }
  } catch {
    // 读不到就当没有事项名（不影响主流程）。
  }
  return out;
}

/**
 * 查一批会话的**真实标题**（宿主 sqlite local_runtime_sessions.title）。
 *
 * ⚠️ 任务名用会话标题，不用 goal —— goal 是派任务时的原始长文，第一行常是
 *   「目标：让 ……」这种长句，不像任务名。标题才是宿主自己在界面上显示的那个名字。
 *
 * @param {string[]} sessionIds
 * @param {TaskOptions & {dataDir?: string, pluginRoot?: string}} options
 * @returns {Promise<Map<string, string>>}
 */
export async function lookupSessionTitles(sessionIds, options = {}) {
  /** @type {Map<string, string>} */
  const out = new Map();
  const ids = (Array.isArray(sessionIds) ? sessionIds : [])
    .map((x) => String(x ?? '').trim())
    .filter(Boolean);
  if (!ids.length) return out;
  const hostHome = await hostHomeOf(options);
  if (!hostHome) return out;
  const sqlitePath = options.sqlitePath || join(hostHome, 'v2', 'sqlite', 'runtime-state.sqlite');
  if (!existsSync(sqlitePath)) return out;
  let db = null;
  try {
    const { DatabaseSync } = await import('node:sqlite');
    db = new DatabaseSync(sqlitePath, { readOnly: true });
    // 分批查（每批 50 个），避免 SQL 变量过多。
    for (let i = 0; i < ids.length; i += 50) {
      const batch = ids.slice(i, i + 50);
      const sql =
        'SELECT session_id, title FROM local_runtime_sessions WHERE session_id IN ('
        + batch.map(() => '?').join(',')
        + ')';
      for (const row of db.prepare(sql).all(...batch)) {
        if (!row || typeof row !== 'object') continue;
        const r = /** @type {any} */ (row);
        const sid = String(r.session_id ?? '');
        const title = String(r.title ?? '').trim();
        if (sid && title) out.set(sid, title);
      }
    }
  } catch {
    // 读不到标题就退回 goal 首行。
  } finally {
    try {
      if (db) db.close();
    } catch {
      // 忽略关闭失败。
    }
  }
  return out;
}

/**
 * 读一个会话在 **Bunny 根会话形态** 下的任务清单。
 *
 * 语义：这个会话作为协调者**派出去**的任务（而不是它自己会话里的 todowrite）。
 * 只有它确实是某个派任务的发起方（assigner_session_id = 它）才有清单 ⇒ 其它会话读到这里是 null。
 *
 * ⚠️ 全程只读、全程不抛错。
 *
 * @param {string} sessionId
 * @param {TaskOptions & {dataDir?: string, pluginRoot?: string, bunnyDbPath?: string}} [options]
 * @returns {Promise<{snapshot: TaskSnapshot, items: TaskItem[], updatedAt: number, shape: string, cleared: boolean} | null>}
 */
export async function readBunnyRootTasks(sessionId, options = {}) {
  const id = String(sessionId ?? '').trim();
  if (!id) return null;
  const hostHome = await hostHomeOf(options);
  if (!hostHome) return null;
  const dbPath = options.bunnyDbPath || bunnyDbPathOf(hostHome);
  if (!existsSync(dbPath)) return null;
  let db = null;
  try {
    db = await openBunnyDb(dbPath);
    const rows = db
      .prepare(
        'SELECT task_id, session_id, goal, completion_state, assigned_at_ms, updated_at_ms, completion_at_ms'
        + ' FROM local_runtime_assignment_tasks WHERE assigner_session_id = ?'
        + ' ORDER BY assigned_at_ms DESC',
      )
      .all(id);
    if (!rows.length) return null;
    const sessionIds = rows
      .map((r) => String((r && typeof r === 'object' ? (/** @type {any} */ (r)).session_id : '') ?? ''))
      .filter(Boolean);
    const spaceNames = readSpaceNames(db, sessionIds);
    const titles = await lookupSessionTitles(sessionIds, options);
    const merged = /** @type {any[]} */ (rows.map((r) => {
      const row = /** @type {any} */ (r);
      const sid = String(row.session_id ?? '');
      return {
        taskId: String(row.task_id ?? ''),
        sessionId: sid,
        goal: String(row.goal ?? ''),
        completionState: row.completion_state === undefined ? null : row.completion_state,
        assignedAt: Number(row.assigned_at_ms) || 0,
        updatedAt: Number(row.updated_at_ms) || 0,
        completionAt: Number(row.completion_at_ms) || 0,
        title: titles.get(sid) || '',
        spaceName: spaceNames.get(sid) || '',
      };
    }));

    // ⚠⚠ **两套口径同时算**（面板侧有开关可切；**默认用派工批次**）：
    //   ① dispatch-batch（新默认）：一次派工 = 一个批次 ⇒ 派工即进面板、回传即完成、
    //      批次全回传后收工、**不回灌**更早的历史批次；任何没回传的任务都一直显示（在飞优先）。
    //   ② session-batch（对照口径）：工作段 + 当前事项收敛（旧实现，留给用户对比选）。
    const timeline = await readUserTurnTimeline(id, options);
    /** @type {Map<string, number>} */
    const turnAtById = new Map();
    for (const turn of timeline) turnAtById.set(String(turn.turnId), Number(turn.at) || 0);

    // ⚠⚠ 状态：**以「是否已回传」为准**（宿主注入的 assignmentReport / 任务已关闭 ⇒ 已完成；
    //   没回传 ⇒ 进行中（已开始）或待开始（还没开始））。
    const signals = readTaskSignals(db);
    const reports = await readAssignmentReports(id, options);
    const dispatchTurns = readLatestDispatchTurns(db, (turnId) => turnAtById.get(turnId) || 0);
    for (const row of merged) {
      const list = (signals.get(String(row.taskId)) || []).slice();
      const report = reports.get(String(row.sessionId));
      if (report) list.push({ at: report.at, kind: 'returned' });
      list.sort((a, b) => a.at - b.at);
      const last = list.length ? list[list.length - 1] : null;
      const started = list.some((one) => one.kind === 'open');
      const returned = Boolean(last) && last.kind === 'returned';
      row.started = started;
      row.returned = returned;
      if (last) {
        // ⚠⚠ 有生命周期信号 ⇒ 状态**以是否已回传为准**（重开过的任务不会假装已完成）。
        row.status = returned ? 'completed' : (started ? 'in_progress' : 'pending');
      } else {
        // ⚠⚠ 一条信号都没有（老数据 / 事件表缺失）⇒ 退回旧的 completion_state 推导
        //   （completed ⇒ 完成；空 ⇒ 进行中；其它未知 ⇒ 待开始）。
        const state = String(row.completionState ?? '').trim();
        row.status = state === 'completed' ? 'completed' : (state ? 'pending' : 'in_progress');
        row.returned = state === 'completed';
      }
      row.dispatchTurnId = dispatchTurns.get(String(row.taskId)) || '';
    }

    // ① 派工批次口径（新默认）。
    const batch = computeDispatchBatchScope(merged, timeline);
    // ② 对照口径（工作段 + 事项收敛）。
    const round = await resolveRoundScope(id, merged, db, options, timeline);

    const primaryKept = batch ? batch.kept : (round.kept || []);
    if (!primaryKept.length) return null;

    // ⚠⚠ **变更历史**：读这些任务真实发生过的事件（opened / reported / closed ……）。
    const changeIds = [
      ...new Set([...primaryKept, ...(round.kept || [])].map((row) => String(row.taskId))),
    ];
    const changes = readTaskChanges(db, changeIds);

    // ⚠⚠ **进程阶梯**：读**任务会话自己的记录**（宿主 runtime-state.sqlite，只读）。
    //   台账只记「派发 / 回报 / 复核 / 关闭」四个点，中间那段「它在干什么」是空的；
    //   任务会话的助手消息流里逐条带 tool_calls[] ⇒ 读/执行/写产出三档能判出来。
    const phaseRows = [...primaryKept, ...(round.kept || [])];
    const phaseSessionIds = [
      ...new Set(phaseRows.map((row) => String(row.sessionId ?? '')).filter(Boolean)),
    ];
    const streams = await readTaskSessionStreams(phaseSessionIds, options);
    const phaseNow = Date.now();
    /** @type {Map<string, any>} taskId → 进程相位 */
    const phases = new Map();
    for (const row of phaseRows) {
      const taskId = String(row.taskId ?? '');
      if (!taskId || phases.has(taskId)) continue;
      const history = changes.get(taskId) || [];
      // ⚠ 派出时刻取台账的「派发」事件（task.opened）—— 比 assigned_at_ms 更准：
      //   实测 22 条里有 1 条两者差 4412 秒（assigned_at_ms 是台账行写入时刻）。
      const dispatchedAt =
        Number((history.find((one) => one.event === '派发') || {}).at) ||
        Number(row.assignedAt) ||
        0;
      const reportedAt =
        Number((history.filter((one) => one.event === '回报').pop() || {}).at) || 0;
      const closedAt = Number((history.find((one) => one.event === '关闭') || {}).at) || 0;
      const stream = streams.get(String(row.sessionId ?? '')) || null;
      const phase = phaseOf({ stream, dispatchedAt, reportedAt, closedAt, now: phaseNow });
      if (phase) phases.set(taskId, phase);
    }

    /**
     * 一组任务 → 明细 + 统一工作项（两套口径共用同一套折叠 ⇒ 形状完全一致）。
     * @param {any[]} kept
     */
    const buildWork = (kept) => {
      const parsed = parseBunnyAssignments(kept);
      if (!parsed) return null;
      return {
        parsed,
        // ⚠⚠ **统一工作项结构**：来源标记 + 阶段序号 + 起止时刻 + 变更历史。
        workItems: parsed.items.map((item, index) => {
          const row = kept[index];
          const taskId = String(row.taskId ?? '');
          return {
            id: taskId || row.sessionId || ('assignment-' + index),
            title: item.content,
            status: item.status,
            // ⚠⚠ **单条进度**：不再是 0 / 100 两档 —— 用**标定过的相位**折算
            //   （task-progress.mjs：进入某档时典型已走完总时长的百分之多少）。
            //   已关闭的任务恒为 100（它真的干完了）；读不到相位的在飞任务保守取 0。
            progress:
              item.status === 'completed'
                ? 100
                : taskProgressOf(phases.get(taskId) || null, phaseNow).progress,
            // ⚠️ **权重**（毫秒）= 已用 + 估计剩余 ⇒ 汇总时「长任务权重大」。
            //   面板按它算「剩余时间加权」那一路；等权那一路不用它。
            weightMs: taskWeightMsOf(phases.get(taskId) || null, phaseNow),
            source: 'bunnyAssignments',
            order: index,
            startedAt: Number(row.assignedAt) || 0,
            updatedAt: Math.max(
              Number(row.updatedAt) || 0,
              Number(row.completionAt) || 0,
              Number(row.assignedAt) || 0,
            ),
            note: item.note,
            changes: changes.get(taskId) || [],
            // ⚠⚠ **进程相位**（可选字段）：读不到就没有这个键 ⇒ 面板不显示相位，
            //   绝不用「猜出来的档」去覆盖任务本身的三态口径。
            ...(phases.has(taskId) ? { phase: phases.get(taskId) } : {}),
          };
        }),
      };
    };

    const primary = buildWork(primaryKept);
    if (!primary) return null;
    const compare = round.kept && round.kept.length ? buildWork(round.kept) : null;

    return {
      ...primary.parsed,
      // ⚠⚠ **本轮口径标记**：默认是派工批次；批次起点 = 最后一次派出任务的那个轮次。
      scope: batch
        ? {
            mode: DISPATCH_BATCH_MODE,
            batchStartAt: batch.batchTurnAt,
            batchTurnCount: batch.batchTurnCount,
            totalBefore: batch.totalBefore,
            keptCount: batch.keptCount,
            // ⚠⚠ 批次元信息（面板据此标注「派工批次」，不假装知道）。
            batchTurnId: batch.batchTurnId,
            batchTaskCount: batch.batchTaskCount,
            inFlightCount: batch.inFlightCount,
          }
        : {
            mode: round.mode,
            batchStartAt: round.batchStartAt,
            batchTurnCount: round.batchTurnCount,
            totalBefore: round.totalBefore,
            keptCount: round.keptCount,
            idleGapMs: round.idleGapMs,
            spaceName: round.spaceName,
            spaceFiltered: round.spaceFiltered,
          },
      workItems: primary.workItems,
      // ⚠⚠ **这一轮的进度**（两种汇总口径并列 + 完成率并列）：
      //   equal / weighted / completion 三套数一起出去，面板自己挑显示哪一套。
      roundProgress: roundProgressOf(primary.workItems, phaseNow),
      // ⚠️ 对照口径的那一套（面板切到「口径：对照」时用这个）。
      compareRoundProgress: compare ? roundProgressOf(compare.workItems, phaseNow) : null,
      // ⚠⚠ **对照口径**（工作段 + 事项收敛）：面板的开关切到它时用这一份。
      compareScope: compare
        ? {
            mode: round.mode,
            batchStartAt: round.batchStartAt,
            batchTurnCount: round.batchTurnCount,
            totalBefore: round.totalBefore,
            keptCount: round.keptCount,
            // ⚠⚠ 对照口径的**依据**（静默阈值 / 事项收敛）随载荷一起出去。
            idleGapMs: round.idleGapMs,
            spaceName: round.spaceName,
            spaceFiltered: round.spaceFiltered,
          }
        : null,
      compareWorkItems: compare ? compare.workItems : [],
    };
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

/**
 * 算出「本轮」的范围。
 *
 * ⚠⚠ **主路径（scope.mode='session-batch'）**：
 *   1. 取根会话的**用户轮次时间轴**（宿主 runtime-state.sqlite，只读，带 spoke 标记）；
 *   2. 用**自适应静默阈值**切出**当前工作段**（lastContinuousWorkSegment）；
 *   3. 只保留 dispatchTurnId 落在这一段里的任务（血缘来自 task.opened 事件）。
 *
 * ⚠⚠ **退路（scope.mode='fallback-window'）**：
 *   拿不到轮次时间轴（读不到宿主库 / 轮次为空）⇒ 退到**最近 24 小时**时间窗。
 *   这条路径必须在载荷与文档里明确标注（不假装它是主口径）。
 *
 * @param {string} sessionId 根会话 id
 * @param {{taskId: string, assignedAt: number, spaceName?: string}[]} rows
 * @param {any} db
 * @param {TaskOptions & {sqlitePath?: string, now?: () => number}} options
 * @returns {Promise<{mode: string, kept: any[], batchStartAt: number, batchTurnCount: number, totalBefore: number, keptCount: number, idleGapMs: number, spaceName: string, spaceFiltered: boolean}>}
 */
async function resolveRoundScope(sessionId, rows, db, options = {}, timelineOverride = null) {
  const totalBefore = Array.isArray(rows) ? rows.length : 0;
  const timeline = Array.isArray(timelineOverride)
    ? timelineOverride
    : await readUserTurnTimeline(sessionId, options);
  const dispatchTurns = readDispatchTurns(db);
  const allRows = Array.isArray(rows) ? rows : [];

  // ⚠⚠ **既没有轮次时间轴、也没有任何派发血缘** ⇒ 这台机器上没有可判定的「轮次」
  //   （例如自检用的假库、老数据）⇒ **不切分**（mode='all'），把该会话的任务原样交出去。
  //   ⚠⚠ 理由：切分的目的是**排除历史**，前提是能判定哪些属于本轮；
  //   判不了的时候宁可不切（不丢数据），也不能把清单清空。
  if (!timeline.length && dispatchTurns.size === 0) {
    return {
      mode: 'all',
      kept: allRows,
      batchStartAt: 0,
      batchTurnCount: 0,
      totalBefore,
      keptCount: totalBefore,
      idleGapMs: 0,
      spaceName: '',
      spaceFiltered: false,
    };
  }

  if (timeline.length) {
    // ⚠⚠ 静默阈值**自适应**：从本会话自己的用户节奏导出（不是写死的分钟数）。
    const idleGapMs = deriveIdleGapMs(timeline, options);
    const segment = lastContinuousWorkSegment(timeline, idleGapMs);
    let kept = allRows.filter((row) => {
      const turn = dispatchTurns.get(String(row.taskId ?? '')) || '';
      // ⚠⚠ 派发轮次落在当前工作段里 ⇒ 属于本轮。
      //   没有血缘（老数据 / 事件缺失）⇒ 保守**不收**（宁可少收，不回灌历史）。
      return Boolean(turn) && segment.has(turn);
    });
    if (kept.length === 0 && dispatchTurns.size === 0) {
      // ⚠⚠ 有轮次时间轴，但这些任务**一条血缘都没有** ⇒ 判不出本轮 ⇒ 同样不切分。
      return {
        mode: 'all',
        kept: allRows,
        batchStartAt: 0,
        batchTurnCount: 0,
        totalBefore,
        keptCount: totalBefore,
        idleGapMs,
        spaceName: '',
        spaceFiltered: false,
      };
    }
    if (kept.length > 0) {
      // ── 当前事项收敛（可选）────────────────────────────────────────────
      // ⚠⚠ 判据：**本段内派发次数最多的事项**（并列时取最近派出的那个）
      //   = 用户此刻正在推进的那件事。
      //   事项归属来自宿主自己写的 local_runtime_task_space_sessions。
      let spaceName = '';
      let spaceFiltered = false;
      if (ROUND_SPACE_FILTER) {
        /** @type {Map<string, {count: number, at: number}>} */
        const bySpace = new Map();
        for (const row of kept) {
          const name = String((/** @type {any} */ (row)).spaceName ?? '').trim();
          if (!name) continue;
          const at = Number((/** @type {any} */ (row)).assignedAt) || 0;
          const cur = bySpace.get(name);
          if (!cur) bySpace.set(name, { count: 1, at });
          else {
            cur.count += 1;
            if (at > cur.at) cur.at = at;
          }
        }
        let best = null;
        for (const [name, info] of bySpace) {
          if (!best || info.count > best.count || (info.count === best.count && info.at > best.at)) {
            best = { name, count: info.count, at: info.at };
          }
        }
        if (best) {
          spaceName = best.name;
          const narrowed = kept.filter(
            (row) => String((/** @type {any} */ (row)).spaceName ?? '').trim() === spaceName,
          );
          // ⚠⚠ 收敛后一条不剩 ⇒ 宁可保留原样（不把清单清空）。
          if (narrowed.length) {
            kept = narrowed;
            spaceFiltered = true;
          }
        }
      }
      const times = timeline.filter((t) => segment.has(t.turnId)).map((t) => t.at);
      return {
        mode: 'session-batch',
        kept,
        batchStartAt: times.length ? Math.min(...times) : 0,
        batchTurnCount: segment.size,
        totalBefore,
        keptCount: kept.length,
        idleGapMs,
        spaceName,
        spaceFiltered,
      };
    }
  }

  // ⚠⚠ 退路：最近 24 小时窗口（**退路口径**，载荷里会标注 mode='fallback-window'）。
  const now = typeof options.now === 'function' ? options.now() : Date.now();
  const mask = fallbackWindowMask(allRows, now, ROUND_FALLBACK_WINDOW_MS);
  const kept = allRows.filter((_, index) => mask[index] === true);
  return {
    mode: 'fallback-window',
    kept,
    batchStartAt: 0,
    batchTurnCount: 0,
    totalBefore,
    keptCount: kept.length,
  };
}

/* =========================================================
 * 定位会话目录
 * ========================================================= */

/**
 * 会话目录名里那一段 base64url —— 宿主把 sessionId 编进去当目录名。
 * ⚠️ 这是「定位」的**精确**依据（不是模糊扫目录）：同名目录只可能属于这一个会话。
 *
 * @param {string} sessionId
 * @returns {string}
 */
export function sessionDirSuffix(sessionId) {
  try {
    return Buffer.from(String(sessionId ?? ''), 'utf8').toString('base64url');
  } catch {
    return '';
  }
}

/**
 * 宿主数据目录（那个 .minimax）。
 * @param {TaskOptions & {dataDir?: string, pluginRoot?: string}} options
 * @returns {Promise<string>}
 */
async function hostHomeOf(options) {
  if (options.hostHome) return options.hostHome;
  try {
    return await resolveHostHome({
      dataDir: options.dataDir,
      pluginRoot: options.pluginRoot,
    });
  } catch {
    return '';
  }
}

/**
 * 查 sqlite 的 local_runtime_sessions.history_relative_dir（**只读**）。
 *
 * ⚠️ 只查主键一行，不做全表扫描（那张表在 4.5 GB 的库里，全扫会卡住小程序）。
 * ⚠️ 库打不开 / node:sqlite 不可用 / 会话不在表里 ⇒ 返回 null（静默降级）。
 *
 * @param {string} sessionId
 * @param {TaskOptions & {dataDir?: string, pluginRoot?: string}} options
 * @returns {Promise<string | null>}
 */
export async function lookupHistoryRelativeDir(sessionId, options = {}) {
  const id = String(sessionId ?? '').trim();
  if (!id) return null;
  const hostHome = await hostHomeOf(options);
  if (!hostHome) return null;
  const sqlitePath = options.sqlitePath || join(hostHome, 'v2', 'sqlite', 'runtime-state.sqlite');
  if (!existsSync(sqlitePath)) return null;
  try {
    // ⚠️ 动态 import：node:sqlite 不是所有 Node 版本都有 ⇒ 不能在模块顶层 import。
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(sqlitePath, { readOnly: true });
    try {
      const row = db
        .prepare('SELECT history_relative_dir FROM local_runtime_sessions WHERE session_id = ?')
        .get(id);
      const rel = row && typeof row === 'object' ? String((/** @type {any} */ (row)).history_relative_dir ?? '') : '';
      return rel ? rel : null;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

/**
 * 按日期目录探测（sqlite 查不到时的第二条腿）。
 *
 * ⚠️ 宿主布局是 <sessions>/YYYY/MM/DD/<HH-MM-SS-mmm>-session_<base64url(sessionId)>/。
 *   所以「今天 / 昨天 / 往前 30 天」里挨个翻，命中后缀完全一致的那个目录。
 *
 * @param {string} sessionId
 * @param {TaskOptions} options
 * @returns {Promise<string | null>}
 */
export async function probeSessionDirByDate(sessionId, options = {}) {
  const id = String(sessionId ?? '').trim();
  if (!id) return null;
  const hostHome = await hostHomeOf(options);
  if (!hostHome) return null;
  const sessionsRoot = options.sessionsRoot || join(hostHome, 'v2', 'sessions');
  const suffix = '-session_' + sessionDirSuffix(id);
  if (!suffix || suffix === '-session_') return null;
  const days = Number(options.probeDays) > 0 ? Number(options.probeDays) : PROBE_DAYS;
  const now = typeof options.now === 'function' ? options.now() : Date.now();

  for (let back = 0; back <= days; back += 1) {
    const d = new Date(now - back * 86400000);
    const y = String(d.getFullYear());
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    const dayDir = join(sessionsRoot, y, m, day);
    /** @type {string[]} */
    let names;
    try {
      names = await readdir(dayDir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.endsWith(suffix)) continue;
      const dir = join(dayDir, name);
      if (existsSync(join(dir, 'messages.jsonl'))) return dir;
    }
  }
  return null;
}

/**
 * 定位一个会话的消息文件。
 *
 * 优先 sqlite 的 history_relative_dir；查不到再按日期目录探测；
 * 两条腿都没有 ⇒ 返回 null（静默）。
 *
 * @param {string} sessionId
 * @param {TaskOptions & {dataDir?: string, pluginRoot?: string}} [options]
 * @returns {Promise<string | null>} messages.jsonl 的绝对路径
 */
export async function resolveMessagesFile(sessionId, options = {}) {
  const id = String(sessionId ?? '').trim();
  if (!id) return null;
  const hostHome = await hostHomeOf(options);
  if (!hostHome) return null;
  const sessionsRoot = options.sessionsRoot || join(hostHome, 'v2', 'sessions');

  const rel = await lookupHistoryRelativeDir(id, options);
  if (rel) {
    const file = join(sessionsRoot, ...rel.split('/').filter(Boolean), 'messages.jsonl');
    if (existsSync(file)) return file;
  }
  const dir = await probeSessionDirByDate(id, options);
  if (!dir) return null;
  const file = join(dir, 'messages.jsonl');
  return existsSync(file) ? file : null;
}

/* =========================================================
 * 读文件 → 快照
 * ========================================================= */

/**
 * 读文件的尾部（超大文件只读尾这块）。
 *
 * @param {string} file
 * @param {number} maxBytes
 * @returns {Promise<{text: string, partial: boolean}>}
 */
async function readTail(file, maxBytes) {
  const st = await stat(file);
  if (st.size <= maxBytes) {
    return { text: await readFile(file, 'utf8'), partial: false };
  }
  const length = maxBytes;
  const start = st.size - length;
  const handle = await open(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(length);
    await handle.read(buf, 0, length, start);
    // ⚠️ 尾部起点可能落在一条记录的中间 ⇒ 砍到第一个换行之后（那半行扔掉）。
    const cut = buf.indexOf(0x0a);
    const text = cut >= 0 ? buf.slice(cut + 1).toString('utf8') : buf.toString('utf8');
    return { text, partial: true };
  } finally {
    await handle.close();
  }
}

/**
 * 读一个会话的任务快照。
 *
 * @param {string} sessionId
 * @param {TaskOptions & {dataDir?: string, pluginRoot?: string}} [options]
 * @returns {Promise<TaskSnapshot | null>} 拿不到就是 null（不抛错）
 */
export async function readTaskSnapshot(sessionId, options = {}) {
  try {
    const file = await resolveMessagesFile(sessionId, options);
    if (file) {
      const maxBytes = Number(options.maxBytes) > 0 ? Number(options.maxBytes) : MAX_TAIL_BYTES;
      const { text } = await readTail(file, maxBytes);
      const snapshot = parseTaskSnapshot(text, { toleratePartialTail: true });
      // ⚠️ 会话自己有 todowrite 清单 ⇒ 用它（会话内的活事实优先）。
      if (snapshot) return snapshot;
    }
  } catch {
    // ⚠️ 任何异常都吞掉 —— 往下走 Bunny 根会话形态。
  }
  // ⭐ 退化：Bunny 根会话形态（会话记录里一条 todowrite 都没有 ⇒ 清单在 Bunny 的库里）。
  const rootTasks = await readBunnyRootTasks(sessionId, options);
  return rootTasks ? rootTasks.snapshot : null;
}

/**
 * 一次读完：快照 + 百分比（给接口直接用）。
 *
 * @param {string} sessionId
 * @param {TaskOptions & {dataDir?: string, pluginRoot?: string}} [options]
 * @returns {Promise<{available: boolean, tasks: (TaskSnapshot & {pct: number}) | null}>}
 */
export async function readTaskSnapshotWithPercent(sessionId, options = {}) {
  const tasks = await readTaskSnapshot(sessionId, options);
  if (!tasks) return { available: false, tasks: null };
  return { available: true, tasks: { ...tasks, pct: progressPercent(tasks) } };
}

/**
 * 读一个会话的任务载荷（面板用）：快照 + 明细 + 出处。
 * ⭐ 载荷里还带**这一轮的进度**（等权 / 剩余时间加权 / 完成率，见 task-progress.mjs）。
 *
 * ⚠️ 全程只读，且**永远不抛错**（与本文件其它入口同铁律）。
 * ⚠️ 读不到 ⇒ available=false（**不猜、不拿旧值当新值**）。
 *
 * @param {string} sessionId
 * @param {TaskOptions & {dataDir?: string, pluginRoot?: string}} [options]
 * @returns {Promise<{available: boolean, tasks: (TaskSnapshot & {pct: number}) | null, items: TaskItem[], updatedAt: number, shape: string, cleared: boolean}>}
 */
export async function readTaskPayload(sessionId, options = {}) {
  /** @type {{available: boolean, tasks: (TaskSnapshot & {pct: number}) | null, items: TaskItem[], updatedAt: number, shape: string, cleared: boolean}} */
  const empty = { available: false, tasks: null, items: [], updatedAt: 0, shape: '', cleared: false };
  try {
    const file = await resolveMessagesFile(sessionId, options);
    if (file) {
      const maxBytes = Number(options.maxBytes) > 0 ? Number(options.maxBytes) : MAX_TAIL_BYTES;
      const { text } = await readTail(file, maxBytes);
      const payload = parseTaskPayload(text, { toleratePartialTail: true });
      // ⚠️ 会话自己有 todowrite 清单 ⇒ 用它（会话内的活事实优先）。
      if (payload) {
        return {
          available: true,
          tasks: payload.snapshot
            ? { ...payload.snapshot, pct: progressPercent(payload.snapshot), pctText: formatPercent(payload.snapshot) }
            : null,
          items: payload.items,
          // ⚠⚠ **统一工作项结构**（见 unifyWorkItems）：todowrite 这条腿也产出同样的形状，
          //   source 标记来源（'todowrite' / 'bunnyAssignments'），便于以后接第三种来源。
          workItems: toWorkItems(payload.items, 'todowrite', payload.updatedAt),
          updatedAt: payload.updatedAt,
          shape: payload.shape,
          cleared: payload.cleared,
          // ⚠⚠ todowrite 这条腿**天然就是本轮**（会话内活事实）⇒ mode='session-todowrite'。
          scope: {
            mode: 'session-todowrite',
            totalBefore: payload.items.length,
            keptCount: payload.items.length,
            batchTurnCount: 0,
            batchStartAt: 0,
          },
        };
      }
    }
  } catch {
    // ⚠️ 任何异常都吞掉 —— 往下走 Bunny 根会话形态。
  }
  // ⭐ **Bunny 根会话形态**：会话记录里一条 todowrite 都没有（Bunny 主对话就是这种），
  //    清单真源是 Bunny 自己的分配任务表（bunny.sqlite）。
  const rootTasks = await readBunnyRootTasks(sessionId, options);
  if (rootTasks && rootTasks.snapshot) {
    return {
      available: true,
      tasks: {
        ...rootTasks.snapshot,
        pct: progressPercent(rootTasks.snapshot),
        pctText: formatPercent(rootTasks.snapshot),
      },
      items: rootTasks.items,
      // ⚠⚠ 统一工作项（含来源标记 / 阶段序号 / 起止时刻 / 变更历史）。
      workItems: rootTasks.workItems || [],
      // ⚠⚠ **轮次进度**（等权 / 剩余时间加权 / 完成率）—— 面板顶部那个百分比。
      roundProgress: rootTasks.roundProgress || null,
      compareRoundProgress: rootTasks.compareRoundProgress || null,
      updatedAt: rootTasks.updatedAt,
      shape: rootTasks.shape,
      cleared: rootTasks.cleared,
      // ⚠⚠ **本轮范围标记**：mode 区分主口径与退路口径，面板据此标注。
      scope: rootTasks.scope || null,
      // ⚠⚠ **对照口径**（工作段 + 事项收敛）：面板的开关切到它时用这一份。
      compareScope: rootTasks.compareScope || null,
      compareWorkItems: rootTasks.compareWorkItems || [],
    };
  }
  return empty;
}
