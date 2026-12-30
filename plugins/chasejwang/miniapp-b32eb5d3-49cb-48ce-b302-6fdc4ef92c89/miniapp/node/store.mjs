// Read-only view over the MiniMax Code scheduled-task store.
//
// Reads the Host's local runtime state (SQLite, opened read-only) and the
// scheduled-task conversation transcripts. It never writes Host state: every
// mutation goes through the Host's own scheduling tools (see writer.mjs).

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describeCron, isValidTimeZone, nextRuns, parseCron } from './cron.mjs';

const execFileAsync = promisify(execFile);

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const SNIPPET_LEN = 220;
const OUTPUT_LIMIT = 30000;
const RUN_FETCH_LIMIT = 600;

export function discoverDataRoot() {
  const candidates = [];
  for (const key of ['MINIMAX_DATA_DIR', 'MCODE_DATA_DIR', 'MINIMAX_CODE_DATA_DIR']) {
    if (process.env[key]) candidates.push(process.env[key]);
  }
  candidates.push(join(homedir(), '.minimax'), join(homedir(), '.minimax-agent-cn'));
  for (const root of candidates) {
    if (existsSync(join(root, 'v2', 'sqlite', 'runtime-state.sqlite'))) return root;
  }
  return null;
}

function findCliSqlite() {
  const explicit = process.env.SQLITE3_BIN;
  if (explicit && existsSync(explicit)) return explicit;
  for (const p of ['/usr/bin/sqlite3', '/opt/homebrew/bin/sqlite3', '/usr/local/bin/sqlite3']) {
    if (existsSync(p)) return p;
  }
  return null;
}

async function openDriver(dbPath) {
  // Preferred: Node's built-in SQLite module (Node >= 22.5).
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(dbPath, { readOnly: true });
    db.prepare('SELECT 1 AS ok').all();
    return {
      name: 'node:sqlite',
      all(sql) {
        return db.prepare(sql).all();
      },
      close() {
        try { db.close(); } catch { /* already closed */ }
      },
    };
  } catch {
    // Fall through to the sqlite3 CLI.
  }
  const bin = findCliSqlite();
  if (!bin) {
    throw Object.assign(new Error('未找到可用的 SQLite 读取方式（node:sqlite 或 sqlite3 命令）'), {
      code: 'SQLITE_UNAVAILABLE',
    });
  }
  const run = async (sql) => {
    const { stdout } = await execFileAsync(bin, ['-readonly', '-json', dbPath, sql], {
      timeout: 8000,
      maxBuffer: 8 * 1024 * 1024,
    });
    const text = String(stdout ?? '').trim();
    if (!text) return [];
    return JSON.parse(text);
  };
  await run('SELECT 1 AS ok');
  return { name: 'sqlite3-cli', all: run, close() {} };
}

const SQL_DEFINITIONS = `
  SELECT cron_id, scheduler_id, agent_name, name, prompt, target_session_id, revision,
         deleted_at_ms, created_at_ms, updated_at_ms, project, model, session_target_mode
  FROM local_runtime_v2_cron_definitions
  ORDER BY created_at_ms DESC
`;
const SQL_JOBS = `
  SELECT scheduler_id, handler_key, schedule_json, run_count, state, next_run_at_ms,
         created_at_ms, updated_at_ms, schedule_generation
  FROM local_runtime_v2_scheduler_jobs
`;
const SQL_RUNS = `
  SELECT run_id, cron_id, trigger_source, session_id, status, created_at_ms,
         execution_claimed_at_ms, delivered_at_ms, failed_at_ms, error_code, error,
         scheduled_for_ms, retry_at_ms, retry_attempt
  FROM local_runtime_v2_cron_runs
  ORDER BY created_at_ms DESC
  LIMIT ${RUN_FETCH_LIMIT}
`;
const SQL_CRON_SESSIONS = `
  SELECT session_id, session_kind, status, title, origin_cron_id, error_message, error_code,
         history_relative_dir, created_at_ms, updated_at_ms, workspace_dir
  FROM local_runtime_sessions
  WHERE session_kind = 'cron'
`;

function num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function parseScheduleJson(text) {
  const fallback = {
    kind: 'unknown', expression: null, timezone: null, runAtMs: null, raw: text ?? null,
  };
  if (!text) return fallback;
  let raw;
  try { raw = JSON.parse(text); } catch { return fallback; }
  if (!raw || typeof raw !== 'object') return fallback;
  const tz = typeof raw.timezone === 'string' ? raw.timezone : null;
  if (typeof raw.expression === 'string' && raw.expression.trim()) {
    return { kind: 'cron', expression: raw.expression.trim(), timezone: tz, runAtMs: null, raw };
  }
  if (typeof raw.runAtMs === 'number' || typeof raw.run_at_ms === 'number') {
    return { kind: 'once', expression: null, timezone: tz, runAtMs: num(raw.runAtMs ?? raw.run_at_ms), raw };
  }
  if (typeof raw.at === 'number' || typeof raw.atMs === 'number') {
    return { kind: 'once', expression: null, timezone: tz, runAtMs: num(raw.atMs ?? raw.at), raw };
  }
  // Generic scan: find a cron-looking string and a timezone-looking string.
  let expr = null;
  let zone = tz;
  const visit = (value, depth) => {
    if (!value || depth > 4) return;
    if (typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) {
        if (typeof v === 'string') {
          if (!expr && /^\s*[\d*\-,/]+(\s+[\d*\-,/A-Za-z]+){4}\s*$/.test(v)) expr = v.trim();
          if (!zone && /tz|zone|timezone/i.test(k) && isValidTimeZone(v)) zone = v;
        } else visit(v, depth + 1);
      }
    }
  };
  visit(raw, 0);
  if (expr) return { kind: 'cron', expression: expr, timezone: zone, runAtMs: null, raw };
  return fallback;
}

function normaliseOutput(text) {
  return String(text ?? '').replace(/\r\n/g, '\n').trim();
}

function makeSnippet(text) {
  const t = normaliseOutput(text).replace(/\s+/g, ' ');
  return t.length > SNIPPET_LEN ? `${t.slice(0, SNIPPET_LEN)}…` : t;
}

function deriveOutcome(run, session, output) {
  if (run.status === 'failed') {
    return {
      kind: 'failed',
      label: '失败',
      title: run.error || '运行失败',
      message: run.error || '运行失败',
      code: run.error_code || 'RUN_FAILED',
    };
  }
  if (run.status === 'pending') {
    if (run.execution_claimed_at_ms) {
      return { kind: 'running', label: '运行中', title: '正在执行', message: null, code: null };
    }
    return { kind: 'queued', label: '等待中', title: '等待调度执行', message: null, code: null };
  }
  // delivered
  if (session && session.status === 'error') {
    return {
      kind: 'failed',
      label: '失败',
      title: session.error_message || '会话运行出错',
      message: session.error_message || '会话运行出错',
      code: session.error_code ? String(session.error_code) : 'SESSION_ERROR',
    };
  }
  if (session && session.status === 'aborted') {
    return { kind: 'aborted', label: '已中止', title: '运行被中止', message: session.error_message || null, code: 'ABORTED' };
  }
  if (output && (output.stopReason === 'error' || output.stopReason === 'aborted')) {
    if (output.stopReason === 'aborted') {
      return { kind: 'aborted', label: '已中止', title: '运行被中止', message: null, code: 'ABORTED' };
    }
    return { kind: 'failed', label: '失败', title: '模型运行出错', message: '模型运行出错', code: 'MODEL_ERROR' };
  }
  if (!output && session && (session.status === 'started' || session.status === 'running')) {
    return { kind: 'running', label: '运行中', title: '正在执行', message: null, code: null };
  }
  if (!output && run.delivered_at_ms && Date.now() - run.delivered_at_ms < 90 * 1000) {
    return { kind: 'running', label: '运行中', title: '已投递，等待产出', message: null, code: null };
  }
  if (!output) {
    return { kind: 'empty', label: '已投递', title: '已投递，但没有文字产出', message: null, code: null };
  }
  return { kind: 'ok', label: '成功', title: '运行成功', message: null, code: null };
}

const okOutcome = (kind) => kind === 'ok' || kind === 'empty';
const issueOutcome = (kind) => kind === 'failed' || kind === 'aborted';

/**
 * Create the read store.
 * @param {{ logger?: { info: Function, warn: Function } }} [options]
 */
export async function createStore(options = {}) {
  const logger = options.logger;
  const dataRoot = discoverDataRoot();
  if (!dataRoot) {
    const error = new Error('找不到 MiniMax Code 的本地运行数据');
    error.code = 'DATA_ROOT_NOT_FOUND';
    throw error;
  }
  const dbPath = join(dataRoot, 'v2', 'sqlite', 'runtime-state.sqlite');
  const driver = await openDriver(dbPath);
  const transcriptCache = new Map(); // sessionId -> { mtimeMs, size, entries }

  async function readTranscript(session) {
    const dir = session?.history_relative_dir;
    if (!dir || typeof dir !== 'string' || dir.includes('..') || dir.startsWith('/')) return [];
    const file = join(dataRoot, 'v2', 'sessions', dir, 'messages.jsonl');
    let info;
    try { info = await stat(file); } catch { return []; }
    const cached = transcriptCache.get(session.session_id);
    if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) return cached.entries;

    let text;
    try {
      if (info.size > 12 * 1024 * 1024) {
        const fh = await readFile(file);
        text = fh.subarray(fh.length - 8 * 1024 * 1024).toString('utf8');
        const nl = text.indexOf('\n');
        text = nl >= 0 ? text.slice(nl + 1) : '';
      } else {
        text = await readFile(file, 'utf8');
      }
    } catch {
      return [];
    }
    const entries = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      const msg = row?.message;
      if (!msg || msg.role !== 'assistant') continue;
      const content = msg.content;
      let reply = '';
      let thinking = '';
      if (Array.isArray(content)) {
        for (const block of content) {
          if (!block || typeof block !== 'object') continue;
          if (block.type === 'text' && typeof block.text === 'string') reply += block.text;
          else if (block.type === 'thinking' && typeof block.thinking === 'string') thinking += block.thinking;
        }
      } else if (typeof content === 'string') {
        reply = content;
      }
      entries.push({
        timestamp: num(msg.timestamp) ?? 0,
        text: reply,
        hasText: reply.trim().length > 0,
        thinkingLength: thinking.length,
        model: msg.model ?? null,
        provider: msg.provider ?? null,
        tokens: num(msg.usage?.totalTokens),
        inputTokens: num(msg.usage?.input),
        outputTokens: num(msg.usage?.output),
        stopReason: msg.stopReason ?? null,
      });
    }
    transcriptCache.set(session.session_id, { mtimeMs: info.mtimeMs, size: info.size, entries });
    return entries;
  }

  async function readState() {
    const [definitions, jobs, runs, sessions] = await Promise.all([
      driver.all(SQL_DEFINITIONS),
      driver.all(SQL_JOBS),
      driver.all(SQL_RUNS),
      driver.all(SQL_CRON_SESSIONS),
    ]);
    const jobsByScheduler = new Map();
    for (const job of jobs) jobsByScheduler.set(job.scheduler_id, job);
    const sessionsById = new Map();
    for (const s of sessions) sessionsById.set(s.session_id, s);
    return { definitions, jobsByScheduler, runs, sessionsById };
  }

  function buildRun(run, session, output, now) {
    const startedMs = run.execution_claimed_at_ms ?? run.created_at_ms;
    const finishedMs = run.delivered_at_ms ?? run.failed_at_ms ?? null;
    const durationMs = finishedMs && startedMs ? Math.max(0, finishedMs - startedMs) : null;
    const outcome = deriveOutcome(run, session ?? null, output ?? null);
    let text = output?.text ?? null;
    let truncated = false;
    if (text && text.length > OUTPUT_LIMIT) {
      text = `${text.slice(0, OUTPUT_LIMIT)}\n…（内容较长，已截断）`;
      truncated = true;
    }
    return {
      runId: run.run_id,
      cronId: run.cron_id,
      triggerSource: run.trigger_source === 'manual' ? 'manual' : 'scheduled',
      status: run.status,
      createdAtMs: num(run.created_at_ms),
      scheduledForMs: num(run.scheduled_for_ms),
      claimedAtMs: num(run.execution_claimed_at_ms),
      deliveredAtMs: num(run.delivered_at_ms),
      failedAtMs: num(run.failed_at_ms),
      retryAtMs: num(run.retry_at_ms),
      retryAttempt: num(run.retry_attempt) ?? 0,
      durationMs,
      errorCode: run.error_code ?? null,
      error: run.error ?? null,
      sessionId: run.session_id ?? null,
      sessionStatus: session?.status ?? null,
      outcome,
      output: output
        ? {
          text: normaliseOutput(text),
          snippet: makeSnippet(text),
          truncated,
          model: output.model,
          provider: output.provider,
          tokens: output.tokens,
          stopReason: output.stopReason,
          atMs: output.timestamp || null,
        }
        : null,
    };
  }

  async function describeTask(definition, job, cronRuns, sessionsById, now, detail) {
    const schedule = parseScheduleJson(job?.schedule_json ?? null);
    const deleted = definition.deleted_at_ms != null;

    // Runs, newest first, with next-run boundaries for reused conversations.
    const sorted = [...cronRuns].sort((a, b) =>
      (num(b.created_at_ms) ?? 0) - (num(a.created_at_ms) ?? 0) ||
      String(b.run_id).localeCompare(String(a.run_id)));
    const runsAsc = [...sorted].reverse();
    const limit = detail ? 25 : 1;
    const selected = sorted.slice(0, limit);
    const runVms = [];
    for (const run of selected) {
      const session = run.session_id ? sessionsById.get(run.session_id) : null;
      let output = null;
      if (run.status === 'delivered' && run.session_id && session) {
        const entries = await readTranscript(session);
        if (entries.length > 0) {
          const windowStart = (num(run.created_at_ms) ?? 0) - 2500;
          const ascIndex = runsAsc.findIndex((r) => r.run_id === run.run_id);
          const nextRun = ascIndex >= 0 ? runsAsc[ascIndex + 1] : null;
          const windowEnd = nextRun ? (num(nextRun.created_at_ms) ?? Infinity) : Infinity;
          let candidates = entries.filter((e) => e.timestamp >= windowStart && e.timestamp < windowEnd);
          if (candidates.length === 0) {
            const sameSessionRuns = runsAsc.filter((r) => r.session_id === run.session_id);
            if (sameSessionRuns.length <= 1 || nextRun === null) {
              candidates = entries.slice(-1);
            }
          }
          const withText = candidates.filter((e) => e.hasText);
          const chosen = (withText.length > 0 ? withText[withText.length - 1] : candidates[candidates.length - 1]) ?? null;
          if (chosen) output = chosen;
        }
      }
      runVms.push(buildRun(run, session, output, now));
    }

    // Totals across all fetched runs.
    let total = 0;
    let ok = 0;
    let failed = 0;
    let weekTotal = 0;
    let weekOk = 0;
    let weekFailed = 0;
    for (const run of sorted) {
      total += 1;
      const session = run.session_id ? sessionsById.get(run.session_id) : null;
      const kind = run.status === 'delivered'
        ? (session && session.status === 'error' ? 'failed'
          : session && session.status === 'aborted' ? 'aborted' : 'ok')
        : run.status === 'failed' ? 'failed' : 'pending';
      if (kind === 'ok') ok += 1;
      if (issueOutcome(kind)) failed += 1;
      const created = num(run.created_at_ms) ?? 0;
      if (created >= now - WEEK_MS) {
        weekTotal += 1;
        if (kind === 'ok') weekOk += 1;
        if (issueOutcome(kind)) weekFailed += 1;
      }
    }

    // Scheduler-derived status.
    let status = 'unknown';
    if (!deleted) {
      if (!job) status = 'unknown';
      else if (job.state === 'active') status = 'active';
      else if (job.state === 'cancelled') status = 'paused';
      else if (job.state === 'completed') status = 'completed';
      else if (job.state === 'expired') status = 'expired';
    }

    const nextRunAtMs = status === 'active' ? num(job.next_run_at_ms) : null;
    const tz = schedule.timezone && isValidTimeZone(schedule.timezone) ? schedule.timezone : null;
    let upcoming = [];
    let upcomingNote = null;
    if (schedule.kind === 'cron' && parseCron(schedule.expression).ok && tz) {
      if (status === 'active' && nextRunAtMs) {
        const rest = nextRuns(schedule.expression, tz, nextRunAtMs, detail ? 8 : 3);
        upcoming = [nextRunAtMs, ...rest.filter((t) => t > nextRunAtMs)];
      } else if (status !== 'completed' && status !== 'expired') {
        upcoming = nextRuns(schedule.expression, tz, now, detail ? 8 : 3);
        if (status === 'paused') upcomingNote = '已暂停：以下为恢复后的预计运行时间';
      }
    } else if (schedule.kind === 'once') {
      const at = schedule.runAtMs ?? nextRunAtMs;
      if (at && at > now && status !== 'completed' && status !== 'expired') {
        upcoming = [at];
      }
      if (status === 'paused') upcomingNote = '已暂停：恢复后将在设定时间运行一次';
    }
    upcoming = upcoming.slice(0, detail ? 8 : 3);

    const scheduleText = schedule.kind === 'cron'
      ? (parseCron(schedule.expression).ok ? (describeCron(schedule.expression) ?? '自定义周期') : '排期表达式无效')
      : schedule.kind === 'once' ? '仅运行一次' : '排期未知';

    const base = {
      id: definition.cron_id,
      name: definition.name,
      agentName: definition.agent_name,
      revision: num(definition.revision) ?? 0,
      createdAtMs: num(definition.created_at_ms),
      updatedAtMs: num(definition.updated_at_ms),
      sessionTargetMode: definition.session_target_mode === 'sessionId' ? 'sessionId' : 'new',
      targetSessionId: definition.target_session_id ?? null,
      schedule: {
        kind: schedule.kind,
        expression: schedule.expression,
        timezone: tz ?? schedule.timezone ?? null,
        runAtMs: schedule.runAtMs,
        valid: schedule.kind === 'cron'
          ? parseCron(schedule.expression).ok && !!tz
          : schedule.kind === 'once' ? !!schedule.runAtMs : false,
        description: scheduleText,
      },
      scheduler: job
        ? {
          state: job.state,
          nextRunAtMs: num(job.next_run_at_ms),
          runCount: num(job.run_count) ?? 0,
          generation: num(job.schedule_generation) ?? 0,
          updatedAtMs: num(job.updated_at_ms),
        }
        : null,
      status,
      nextRunAtMs,
      upcoming,
      upcomingNote,
      stats: {
        total, ok, failed,
        week: { total: weekTotal, ok: weekOk, failed: weekFailed, successRate: weekTotal ? weekOk / weekTotal : null },
      },
      runs: runVms,
      lastRun: runVms[0] ?? null,
    };
    if (detail) {
      base.prompt = definition.prompt;
      base.project = definition.project || null;
      base.model = definition.model || null;
    }
    return base;
  }

  async function snapshot() {
    const now = Date.now();
    const state = await readState();
    const runsByCron = new Map();
    for (const run of state.runs) {
      if (!runsByCron.has(run.cron_id)) runsByCron.set(run.cron_id, []);
      runsByCron.get(run.cron_id).push(run);
    }
    const activeDefs = state.definitions.filter((d) => d.deleted_at_ms == null);
    const tasks = [];
    for (const def of activeDefs) {
      const job = state.jobsByScheduler.get(def.scheduler_id) ?? null;
      const cronRuns = runsByCron.get(def.cron_id) ?? [];
      tasks.push(await describeTask(def, job, cronRuns, state.sessionsById, now, false));
    }
    tasks.sort((a, b) => {
      const rank = { active: 0, paused: 1, completed: 2, expired: 3, unknown: 4 };
      return (rank[a.status] ?? 5) - (rank[b.status] ?? 5) || (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0);
    });

    let active = 0;
    let paused = 0;
    let completed = 0;
    let other = 0;
    let runs7 = 0;
    let ok7 = 0;
    let failed7 = 0;
    let nextUp = null;
    for (const t of tasks) {
      if (t.status === 'active') active += 1;
      else if (t.status === 'paused') paused += 1;
      else if (t.status === 'completed') completed += 1;
      else other += 1;
      runs7 += t.stats.week.total;
      ok7 += t.stats.week.ok;
      failed7 += t.stats.week.failed;
      if (t.status === 'active' && t.nextRunAtMs && (!nextUp || t.nextRunAtMs < nextUp.atMs)) {
        nextUp = { cronId: t.id, name: t.name, atMs: t.nextRunAtMs };
      }
    }
    return {
      ok: true,
      now,
      source: { driver: driver.name, database: 'runtime-state.sqlite' },
      summary: {
        total: tasks.length,
        active, paused, completed, other,
        week: { runs: runs7, ok: ok7, failed: failed7, successRate: runs7 ? ok7 / runs7 : null },
        nextUp,
      },
      tasks,
    };
  }

  async function detail(cronId) {
    const now = Date.now();
    const state = await readState();
    const def = state.definitions.find((d) => d.cron_id === cronId && d.deleted_at_ms == null);
    if (!def) return null;
    const job = state.jobsByScheduler.get(def.scheduler_id) ?? null;
    const cronRuns = state.runs.filter((r) => r.cron_id === cronId);
    return describeTask(def, job, cronRuns, state.sessionsById, now, true);
  }

  async function findActiveByName(name) {
    const state = await readState();
    return state.definitions.find((d) => d.deleted_at_ms == null && d.name === name) ?? null;
  }

  async function rawDefinitions() {
    const state = await readState();
    return state.definitions.map((d) => ({
      cronId: d.cron_id,
      schedulerId: d.scheduler_id,
      name: d.name,
      agentName: d.agent_name,
      prompt: d.prompt,
      project: d.project || null,
      model: d.model || null,
      sessionTargetMode: d.session_target_mode,
      targetSessionId: d.target_session_id || null,
      revision: num(d.revision) ?? 0,
      deletedAtMs: num(d.deleted_at_ms),
      createdAtMs: num(d.created_at_ms),
      updatedAtMs: num(d.updated_at_ms),
      job: state.jobsByScheduler.get(d.scheduler_id) ? {
        state: state.jobsByScheduler.get(d.scheduler_id).state,
        scheduleJson: state.jobsByScheduler.get(d.scheduler_id).schedule_json,
        nextRunAtMs: num(state.jobsByScheduler.get(d.scheduler_id).next_run_at_ms),
      } : null,
    }));
  }

  return {
    driverName: driver.name,
    dataRoot,
    dbPath,
    snapshot,
    detail,
    findActiveByName,
    rawDefinitions,
    close() { driver.close(); },
    logger,
  };
}
