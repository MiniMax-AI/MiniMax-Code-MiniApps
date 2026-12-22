/**
 * 领域服务：条目的状态机、统计、焦点推荐与导出。
 *
 * 这是页面所有写操作的唯一入口：HTTP 路由 -> 校验 -> 领域服务 -> 事务提交 -> 返回快照。
 * 页面只负责展示，不持有任何业务判断逻辑。
 */
import { randomUUID } from 'node:crypto';
import { ARCHIVES, PRIORITIES, STATUSES, TYPES, toItem } from './db.mjs';

/** 优先级排序权重：高 > 中 > 低 */
const PRIORITY_RANK = { 高: 0, 中: 1, 低: 2 };

const MAX_TITLE = 120;
const MAX_NOTE = 500;
const MAX_ID = 200;

/** 业务错误：带 HTTP 状态码，路由层直接转成响应 */
export class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * @param {{ db: import('node:sqlite').DatabaseSync, statements: Record<string, any> }} handle
 */
export function createService(handle) {
  const { db, statements } = handle;

  /** 读出全部条目，按默认顺序（优先级 -> 创建时间倒序）返回 */
  function listItems() {
    return sortItems(statements.listAll.all().map(toItem), 'priority');
  }

  /** 新建条目，默认状态为「停放」 */
  function createItem(input) {
    const title = readString(input.title, '标题', MAX_TITLE, true);
    const note = readString(input.note, '说明', MAX_NOTE, false);
    const type = readEnum(input.type, TYPES, '类型', '想法');
    const priority = readEnum(input.priority, PRIORITIES, '优先级', '中');
    const archive = readEnum(input.archive, ARCHIVES, '归档去向', '不归档');

    const now = Date.now();
    const id = randomUUID();
    statements.insert.run(id, title, note, type, priority, '停放', archive, now, now, null, null, null);
    return toItem(statements.getById.get(id));
  }

  /** 编辑条目字段；不改动状态，状态只能走状态流转接口 */
  function updateItem(id, patch) {
    const current = mustGet(id);
    const title = patch.title === undefined ? current.title : readString(patch.title, '标题', MAX_TITLE, true);
    const note = patch.note === undefined ? current.note : readString(patch.note, '说明', MAX_NOTE, false);
    const type = patch.type === undefined ? current.type : readEnum(patch.type, TYPES, '类型');
    const priority = patch.priority === undefined ? current.priority : readEnum(patch.priority, PRIORITIES, '优先级');
    const archive = patch.archive === undefined ? current.archive : readEnum(patch.archive, ARCHIVES, '归档去向');

    const now = Date.now();
    statements.updateFields.run(title, note, type, priority, archive, now, id);
    return toItem(statements.getById.get(id));
  }

  /**
   * 状态流转。核心原则「一次只推进一件事」由页面负责提醒，
   * 这里允许同时存在多件推进中（温和提醒而非硬拦截），但会维护好时间戳。
   */
  function changeStatus(id, nextStatus) {
    const current = mustGet(id);
    if (!STATUSES.includes(nextStatus)) {
      throw new HttpError(400, 'invalid_status', `未知的状态：${nextStatus}`);
    }

    const now = Date.now();
    let startedAt = current.startedAt;
    let completedAt = current.completedAt;
    let killedAt = current.killedAt;

    if (nextStatus === '推进中') {
      // 重新开始推进时，清掉历史完成/砍掉时间
      startedAt = now;
      completedAt = null;
      killedAt = null;
    } else if (nextStatus === '已完成') {
      completedAt = now;
      killedAt = null; // 从「已砍掉」直接改成完成时清掉旧的砍掉时间，避免统计仍算作本周砍掉
      if (startedAt === null) startedAt = now;
    } else if (nextStatus === '已砍掉') {
      killedAt = now;
      completedAt = null; // 同理，清掉旧的完成时间，保持状态与时间戳一致
    } else {
      // 恢复为「停放」：清空流转时间戳，回到未开始的状态
      startedAt = null;
      completedAt = null;
      killedAt = null;
    }

    statements.updateStatus.run(nextStatus, now, startedAt, completedAt, killedAt, id);
    return toItem(statements.getById.get(id));
  }

  /** 删除条目（页面负责二次确认） */
  function deleteItem(id) {
    mustGet(id);
    statements.remove.run(id);
    return { id };
  }

  /**
   * 按 id 合并导入：同 id 的条目用导入内容整体覆盖（含原始时间戳），新 id 追加；
   * 任一条校验失败都会抛错，由外层事务整批回滚。
   * @param {unknown[]} items
   */
  function importItems(items) {
    const normalized = items.map((raw, index) => normalizeImportedItem(raw, index));
    let added = 0;
    let updated = 0;
    for (const item of normalized) {
      if (statements.getById.get(item.id)) {
        statements.importUpdate.run(
          item.title,
          item.note,
          item.type,
          item.priority,
          item.status,
          item.archive,
          item.createdAt,
          item.updatedAt,
          item.startedAt,
          item.completedAt,
          item.killedAt,
          item.id,
        );
        updated += 1;
      } else {
        statements.insert.run(
          item.id,
          item.title,
          item.note,
          item.type,
          item.priority,
          item.status,
          item.archive,
          item.createdAt,
          item.updatedAt,
          item.startedAt,
          item.completedAt,
          item.killedAt,
        );
        added += 1;
      }
    }
    return { added, updated };
  }

  /** 统计：停放数量、推进中数量、本周新增、本周砍掉 */
  function getStats(items) {
    const weekStart = startOfWeek(Date.now());
    return {
      parked: items.filter((item) => item.status === '停放').length,
      active: items.filter((item) => item.status === '推进中').length,
      createdThisWeek: items.filter((item) => item.createdAt >= weekStart).length,
      killedThisWeek: items.filter((item) => item.killedAt !== null && item.killedAt >= weekStart).length,
    };
  }

  /**
   * 首页「现在只推进这一件」：
   * 1. 有推进中的条目 -> 取第一件；
   * 2. 没有 -> 推荐停放区里优先级最高的一件；
   * 3. 推进中超过一件 -> 多出的部分作为提醒返回。
   */
  function getFocus(items) {
    const active = items.filter((item) => item.status === '推进中');
    if (active.length > 0) {
      return {
        kind: 'active',
        current: active[0],
        extra: active.slice(1),
        activeCount: active.length,
      };
    }

    const parked = sortItems(items.filter((item) => item.status === '停放'), 'priority');
    if (parked.length === 0) {
      return { kind: 'empty', current: null, extra: [], activeCount: 0 };
    }
    return { kind: 'recommended', current: parked[0], extra: [], activeCount: 0 };
  }

  /** 完整快照：页面一次拿全，避免多次请求造成状态漂移 */
  function getSnapshot() {
    const items = listItems();
    return { items, stats: getStats(items), focus: getFocus(items) };
  }

  /** 导出 JSON：原样输出条目数组 + 导出时间 */
  function exportJson() {
    const items = listItems();
    return JSON.stringify(
      {
        app: '需求管理面板',
        exportedAt: new Date().toISOString(),
        stats: getStats(items),
        focus: getFocus(items),
        items,
      },
      null,
      2,
    );
  }

  /** 导出 Markdown：按状态分组，方便直接贴进笔记或知识库 */
  function exportMarkdown() {
    const items = listItems();
    const stats = getStats(items);
    const focus = getFocus(items);
    const lines = [];

    lines.push('# 需求管理面板 · 导出');
    lines.push('');
    lines.push(`- 导出时间：${formatDateTime(Date.now())}`);
    if (focus.current) {
      const tag = focus.kind === 'active' ? '正在推进' : '建议推进';
      lines.push(`- ${tag}：${focus.current.title}`);
    }
    if (focus.extra.length > 0) {
      lines.push(`- ⚠️ 另有 ${focus.extra.length} 件也在推进中：${focus.extra.map((item) => item.title).join('、')}`);
    }
    lines.push('');
    lines.push('## 统计');
    lines.push('');
    lines.push(`- 停放：${stats.parked}`);
    lines.push(`- 推进中：${stats.active}`);
    lines.push(`- 本周新增：${stats.createdThisWeek}`);
    lines.push(`- 本周砍掉：${stats.killedThisWeek}`);
    lines.push('');

    const order = ['推进中', '停放', '已完成', '已砍掉'];
    for (const status of order) {
      const group = items.filter((item) => item.status === status);
      if (group.length === 0) continue;
      lines.push(`## ${status}（${group.length}）`);
      lines.push('');
      for (const item of group) {
        lines.push(`- **${item.title}** ｜ ${item.type} ｜ 优先级 ${item.priority}`);
        if (item.note) lines.push(`  - 说明：${item.note}`);
        lines.push(`  - 归档去向：${item.archive}`);
        lines.push(`  - 创建于：${formatDateTime(item.createdAt)}`);
      }
      lines.push('');
    }

    return lines.join('\n');
  }

  /** 事务包装：一次写操作的原子性由 SQLite 保证 */
  function withTransaction(fn) {
    db.exec('BEGIN');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function mustGet(id) {
    const item = toItem(statements.getById.get(id));
    if (!item) throw new HttpError(404, 'item_not_found', '这条记录已经不在了。');
    return item;
  }

  return {
    listItems,
    createItem,
    updateItem,
    changeStatus,
    deleteItem,
    importItems,
    getStats,
    getFocus,
    getSnapshot,
    exportJson,
    exportMarkdown,
    withTransaction,
  };
}

// ---------- 工具函数 ----------

/** 排序：priority（优先级优先）/ created-desc / created-asc */
export function sortItems(items, sort) {
  const copy = [...items];
  if (sort === 'created-desc') {
    copy.sort((a, b) => b.createdAt - a.createdAt);
  } else if (sort === 'created-asc') {
    copy.sort((a, b) => a.createdAt - b.createdAt);
  } else {
    copy.sort(
      (a, b) => (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9) || b.createdAt - a.createdAt,
    );
  }
  return copy;
}

/** 读取并校验字符串 */
function readString(value, label, maxLength, required) {
  if (value === undefined || value === null) {
    if (required) throw new HttpError(400, 'invalid_input', `请填写${label}。`);
    return '';
  }
  if (typeof value !== 'string') throw new HttpError(400, 'invalid_input', `${label}格式不对。`);
  const trimmed = value.trim();
  if (required && !trimmed) throw new HttpError(400, 'invalid_input', `请填写${label}。`);
  if (trimmed.length > maxLength) {
    throw new HttpError(400, 'invalid_input', `${label}最多 ${maxLength} 个字。`);
  }
  return trimmed;
}

/** 读取并校验枚举值 */
function readEnum(value, allowed, label, fallback) {
  if (value === undefined || value === null || value === '') {
    if (fallback !== undefined) return fallback;
    throw new HttpError(400, 'invalid_input', `请选择${label}。`);
  }
  if (!allowed.includes(value)) {
    throw new HttpError(400, 'invalid_input', `未知的${label}：${value}`);
  }
  return value;
}

/**
 * 校验并规整一条待导入的条目；错误信息带上序号，方便在导入文件里定位。
 * 兼容两个版本：当前导出（字符串 id、archive、毫秒时间戳、三个流转时间）与
 * 旧版面板导出（数字 id、archiveTo、ISO 时间字符串、只有一个 statusChangedAt）。
 */
function normalizeImportedItem(raw, index) {
  const prefix = `第 ${index + 1} 条：`;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new HttpError(400, 'invalid_import', `${prefix}格式不对。`);
  }
  let id = '';
  if (typeof raw.id === 'string') id = raw.id.trim();
  else if (typeof raw.id === 'number' && Number.isFinite(raw.id)) id = String(raw.id);
  if (!id) {
    throw new HttpError(400, 'invalid_import', `${prefix}缺少 id，无法按 id 合并。`);
  }
  if (id.length > MAX_ID) {
    throw new HttpError(400, 'invalid_import', `${prefix}id 太长了。`);
  }
  try {
    const now = Date.now();
    const createdAt = readTimestamp(raw.createdAt, now, '创建时间');
    const updatedAt = readTimestamp(raw.updatedAt, createdAt, '更新时间');
    const status = readEnum(raw.status, STATUSES, '状态');

    // 归档字段：当前版本叫 archive；旧版叫 archiveTo，空字符串表示「不归档」
    let archiveValue = raw.archive;
    if (archiveValue === undefined && raw.archiveTo !== undefined) {
      archiveValue = raw.archiveTo === '' ? '不归档' : raw.archiveTo;
    }

    let startedAt = readOptionalTimestamp(raw.startedAt, '开始时间');
    let completedAt = readOptionalTimestamp(raw.completedAt, '完成时间');
    let killedAt = readOptionalTimestamp(raw.killedAt, '砍掉时间');
    // 旧版只有一个 statusChangedAt：按当前状态折算成对应的流转时间
    const changedAt = readOptionalTimestamp(raw.statusChangedAt, '状态变化时间');
    if (changedAt !== null) {
      if (status === '推进中' && startedAt === null) startedAt = changedAt;
      else if (status === '已完成' && completedAt === null) completedAt = changedAt;
      else if (status === '已砍掉' && killedAt === null) killedAt = changedAt;
    }

    return {
      id,
      title: readString(raw.title, '标题', MAX_TITLE, true),
      note: readString(raw.note, '说明', MAX_NOTE, false),
      type: readEnum(raw.type, TYPES, '类型'),
      priority: readEnum(raw.priority, PRIORITIES, '优先级'),
      status,
      archive: readEnum(archiveValue, ARCHIVES, '归档去向'),
      createdAt,
      updatedAt,
      startedAt,
      completedAt,
      killedAt,
    };
  } catch (error) {
    if (error instanceof HttpError) throw new HttpError(error.status, error.code, `${prefix}${error.message}`);
    throw error;
  }
}

// JS Date 能表示的毫秒上界；超出后客户端 new Date(...).toISOString() 会抛错，导入时必须挡住
const MAX_TIMESTAMP = 8.64e15;

/** 时间戳统一成毫秒：接受合法范围内的非负数字，或可解析的日期字符串（旧版导出是 ISO 字符串） */
function parseTimestampValue(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_TIMESTAMP) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/** 导入用时间戳：缺省时回退到 fallback */
function readTimestamp(value, fallback, label) {
  if (value === undefined || value === null) return fallback;
  const parsed = parseTimestampValue(value);
  if (parsed !== null) return parsed;
  throw new HttpError(400, 'invalid_import', `${label}格式不对。`);
}

/** 导入用可选时间戳：缺省为 null */
function readOptionalTimestamp(value, label) {
  if (value === undefined || value === null) return null;
  const parsed = parseTimestampValue(value);
  if (parsed !== null) return parsed;
  throw new HttpError(400, 'invalid_import', `${label}格式不对。`);
}

/** 本自然周的周一 00:00（本地时区） */
export function startOfWeek(now) {
  const date = new Date(now);
  const weekday = date.getDay(); // 0 = 周日
  const offset = weekday === 0 ? 6 : weekday - 1; // 以周一为一周起点
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() - offset);
  return date.getTime();
}

/** 2026-12-17 09:30 */
export function formatDateTime(timestamp) {
  const date = new Date(timestamp);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
