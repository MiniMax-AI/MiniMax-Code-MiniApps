/**
 * 插件自己的状态 / 任务 / 日志。全部原子写，全部走 camelCase。
 *
 * 状态与任务由面板、MCP、守护进程共用同一份文件，所以这里只做「读进来归一化、写出去原样落盘」。
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { readJson, writeJsonAtomic } from './json.mjs';

export const TASK_PENDING = 'pending';
export const TASK_RESUMED = 'resumed';
export const TASK_FAILED = 'failed';
export const TASK_CANCELLED = 'cancelled';
export const TASK_UNKNOWN = 'unknown';

/** session = 让 Agent 用 session_send 把续跑指令送进目标会话；command = 交给执行器命令。 */
export const TASK_KIND_SESSION = 'session';
export const TASK_KIND_COMMAND = 'command';
export const TASK_KINDS = [TASK_KIND_SESSION, TASK_KIND_COMMAND];

export const JOURNAL_MAX_LINES = 2000;
export const JOURNAL_KEEP_LINES = 1000;

export function defaultState() {
  return {
    schemaVersion: 1,
    /** 最近一次额度读数（缓存给面板看，来源是 mmx）。 */
    quota: null,
    lastSweepMs: null,
    sweepCount: 0,
    consecutiveErrors: 0,
    lastError: null,
    lastSweepSource: null,
    lastResetMs: null,
    lastResetAttemptMs: null,
    lastResetResult: null,
    resetFailures: 0,
    resetPendingLedgerRefresh: false,
    pendingReset: null,
    /** 人在面板上授权自动核销的时间；没有它，auto 模式只会给建议、不会核销。 */
    autoSpendAuthorizedAtMs: null,
    /** 本次授权的有效期（毫秒）：授权当时记下的，改配置不会延长它。 */
    autoSpendGrantMs: null,
    /** 最近一次从官方同步重置卡的时间。 */
    lastCardSyncMs: null,
    /** 最近一次同步失败的原因。 */
    lastCardSyncError: null,
    /** 上一次同步时官方回答的区域。 */
    lastCardSyncRegion: null,
  };
}

const numOr = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const numOrNull = (value) => (value == null || !Number.isFinite(Number(value)) ? null : Number(value));

export function loadState(path) {
  const { ok, value, error } = readJson(path, null);
  if (!ok) throw new Error(error);
  const base = defaultState();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return base;
  return {
    ...base,
    ...value,
    quota: value.quota && typeof value.quota === 'object' ? value.quota : null,
    sweepCount: numOr(value.sweepCount, 0),
    consecutiveErrors: numOr(value.consecutiveErrors, 0),
    resetFailures: numOr(value.resetFailures, 0),
    lastSweepMs: numOrNull(value.lastSweepMs),
    lastResetMs: numOrNull(value.lastResetMs),
    lastResetAttemptMs: numOrNull(value.lastResetAttemptMs),
    resetPendingLedgerRefresh: value.resetPendingLedgerRefresh === true,
    pendingReset: value.pendingReset && typeof value.pendingReset === 'object' ? value.pendingReset : null,
    autoSpendAuthorizedAtMs: numOrNull(value.autoSpendAuthorizedAtMs),
    autoSpendGrantMs: numOrNull(value.autoSpendGrantMs),
    lastCardSyncMs: numOrNull(value.lastCardSyncMs),
    lastCardSyncError: value.lastCardSyncError == null ? null : String(value.lastCardSyncError),
    lastCardSyncRegion: value.lastCardSyncRegion == null ? null : String(value.lastCardSyncRegion),
  };
}

export function saveState(path, state) {
  writeJsonAtomic(path, state);
}

export function loadTasks(path) {
  const { ok, value, error } = readJson(path, { tasks: [] });
  if (!ok) throw new Error(error);
  const items = Array.isArray(value) ? value : value?.tasks;
  if (!Array.isArray(items)) throw new Error(`任务文件格式异常：${path}（tasks 不是数组）`);
  return items.map((item, index) => ({
    taskId: String(item?.taskId ?? `task_${index}`),
    kind: TASK_KINDS.includes(item?.kind) ? item.kind : item?.sessionId ? TASK_KIND_SESSION : TASK_KIND_COMMAND,
    title: String(item?.title ?? '(未命名任务)'),
    sessionId: item?.sessionId == null ? null : String(item.sessionId),
    prompt: item?.prompt == null ? null : String(item.prompt),
    note: String(item?.note ?? ''),
    status: String(item?.status ?? TASK_PENDING),
    createdAtMs: numOr(item?.createdAtMs, 0),
    resumedAtMs: numOrNull(item?.resumedAtMs),
    attempts: numOr(item?.attempts, 0),
    lastAttemptAtMs: numOr(item?.lastAttemptAtMs, 0),
    lastError: item?.lastError == null ? null : String(item.lastError),
    nextAttemptMs: numOrNull(item?.nextAttemptMs),
    claimPid: numOr(item?.claimPid, 0),
    claimAtMs: numOr(item?.claimAtMs, 0),
  }));
}

export function saveTasks(path, tasks) {
  writeJsonAtomic(path, { tasks });
}

export function newTask({ kind, title, sessionId = null, prompt = null, note = '' }, nowMs) {
  return {
    taskId: `task_${randomBytes(5).toString('hex')}`,
    kind,
    title: String(title).trim() || '(未命名任务)',
    sessionId: sessionId == null ? null : String(sessionId),
    prompt: prompt == null ? null : String(prompt),
    note: String(note ?? ''),
    status: TASK_PENDING,
    createdAtMs: nowMs,
    resumedAtMs: null,
    attempts: 0,
    lastAttemptAtMs: 0,
    lastError: null,
    nextAttemptMs: null,
    claimPid: 0,
    claimAtMs: 0,
  };
}

/** 只追加的 JSONL 日志，超过上限就原地轮转（保留最近一半）。 */
export class Journal {
  constructor(path) {
    this.path = path;
  }

  append(record) {
    const tsMs = Number.isFinite(Number(record?.tsMs)) ? Number(record.tsMs) : Date.now();
    const entry = { tsMs, iso: new Date(tsMs).toISOString(), ...record, tsMs };
    mkdirSync(dirname(this.path), { recursive: true });
    appendFileSync(this.path, `${JSON.stringify(entry)}\n`, { encoding: 'utf8', mode: 0o600 });
    this.rotateIfNeeded();
    return entry;
  }

  rotateIfNeeded() {
    if (!existsSync(this.path)) return;
    const lines = readFileSync(this.path, 'utf8').split('\n').filter((line) => line.trim() !== '');
    if (lines.length <= JOURNAL_MAX_LINES) return;
    const kept = lines.slice(-JOURNAL_KEEP_LINES);
    const tmp = join(dirname(this.path), `.${randomBytes(6).toString('hex')}.tmp`);
    writeFileSync(tmp, `${kept.join('\n')}\n`, 'utf8');
    renameSync(tmp, this.path);
  }

  tail(limit = 50) {
    if (!existsSync(this.path)) return [];
    // 先滤掉空行再取尾部：文件以换行结尾时，slice(-limit) 会把末尾空行算进名额
    const lines = readFileSync(this.path, 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '')
      .slice(-limit);
    const out = [];
    for (const raw of lines) {
      const line = raw.trim();
      try {
        out.push(JSON.parse(line));
      } catch {
        out.push({ kind: 'corrupt', message: line, tsMs: 0 });
      }
    }
    return out;
  }
}
