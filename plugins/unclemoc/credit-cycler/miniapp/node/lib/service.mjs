/**
 * 编排：一轮 sweep、任务队列、配置、账本、待确认刷卡。
 *
 * 四条硬规矩：
 *   1. 读额度（mmx，可能几秒）在锁外做；锁只保护「读-改-写」。
 *   2. 续跑（Agent 投递或执行器命令）也在锁外做：先在锁里把任务「领走」，做完再在锁里写回结果。
 *      投递一轮 Agent 回合可能要几分钟，握着锁做会把面板和守护都堵死。
 *   3. 自动刷卡在锁里做到底：判定、执行、卡核销标记、状态一次写完，不会两张卡同时被刷。
 *   4. dryRun 只写日志：不改任务状态、不写冷却锚点、不核销卡、不调执行器、不开 Agent 回合。
 */
import { homedir } from 'node:os';
import { dataFiles } from './paths.mjs';
import { readJson, withLock, writeJsonAtomic } from './json.mjs';
import { LedgerError, emptyLedger, normalizeLedger, sanitizeLedger, validateLedgerInput } from './ledger.mjs';
import { DEFAULT_CONFIG, normalizeConfig, withOverrides } from './config.mjs';
import { PENDING_TTL_MS, backoffMs, decideReset, evaluate, nextProbe, parseQuota } from './decision.mjs';
import {
  Journal,
  TASK_CANCELLED,
  TASK_FAILED,
  TASK_KIND_COMMAND,
  TASK_KIND_SESSION,
  TASK_PENDING,
  TASK_RESUMED,
  TASK_UNKNOWN,
  defaultState,
  loadState,
  loadTasks,
  newTask,
  saveState,
  saveTasks,
} from './store.mjs';
import { dryRunResult, runCommand } from './executor.mjs';
import { CARD_OUTCOME } from './resetcard.mjs';

const iso = (ms) => new Date(ms).toISOString();
/**
 * 自动核销授权的有效期：授权是在面板上给的，默认 8 小时，最长 24 小时。
 * 超时即失效，自动核销退回「只给建议」，想继续要在面板上再点一次。
 *
 * 时长写在配置里（autoSpendGrantHours），但读取时强制夹在 1~24 小时：
 * 没有「无限」这一档，Agent 也开不了自动核销。
 */
export const AUTO_SPEND_GRANT_MIN_HOURS = 1;
export const AUTO_SPEND_GRANT_DEFAULT_HOURS = 8;
export const AUTO_SPEND_GRANT_MAX_HOURS = 24;
/** 上游列卡的最短间隔：只有账本里没有可用卡时才去拉，免得每轮巡检都打扰上游。 */
const CARD_SYNC_MIN_INTERVAL_MS = 5 * 60_000;
const clone = (value) => JSON.parse(JSON.stringify(value));

/** 配置里的授权时长（小时）：非法值落回默认，最大 24 小时。 */
export function grantHoursFromConfig(config) {
  const hours = Number(config?.autoSpendGrantHours);
  if (!Number.isFinite(hours)) return AUTO_SPEND_GRANT_DEFAULT_HOURS;
  return Math.min(AUTO_SPEND_GRANT_MAX_HOURS, Math.max(AUTO_SPEND_GRANT_MIN_HOURS, Math.round(hours)));
}

/**
 * 本次授权的有效期（毫秒）：以授权当时记下的时长为准。
 * 改配置不会延长已经给出的授权，也不会把已经过期的授权复活；上限一律 24 小时。
 */
function grantTtlMs(config, state) {
  const stored = Number(state?.autoSpendGrantMs);
  if (Number.isFinite(stored) && stored > 0) {
    return Math.min(stored, AUTO_SPEND_GRANT_MAX_HOURS * 60 * 60 * 1000);
  }
  // 老版本的状态文件里没有「本次授权时长」：这份授权的期限不可知。
  // 不能回落去读配置里的时长——那个值 Agent 能改，回落就等于让它能把旧授权续命。
  // 期限不明就当它过期：重新在面板上点一次就行。
  if (Number(state?.autoSpendAuthorizedAtMs) > 0) return 0;
  // 还没有任何授权：这里只用来显示「下次会用多长」。
  return grantHoursFromConfig(config) * 60 * 60 * 1000;
}

/**
 * 自动核销的真正开关：配置选了 auto 还不够，必须有人在本面板上授权过，
 * 而且那份授权还没过期。没有授权就只会给刷卡建议，绝不自动核销。
 *
 * @param {number} nowMs 当前时间：授权过了有效期就当没授权过。
 */
function autoSpendAuthorized(config, state, nowMs) {
  if (config.resetMode !== 'auto') return false;
  const at = Number(state.autoSpendAuthorizedAtMs);
  if (!Number.isFinite(at) || at <= 0) return false;
  if (at > nowMs) return false; // 未来的时间戳不算授权（否则永远不会过期）
  return nowMs - at < grantTtlMs(config, state);
}

export class ServiceError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'ServiceError';
    this.code = code;
    this.status = status;
  }
}

function sweepMessage({ evaluation, reset, claimed, dryRunTasks, skippedNoHost, errors }) {
  const parts = [evaluation.headline];
  if (claimed.length) parts.push(`本轮续跑 ${claimed.length} 个任务`);
  if (dryRunTasks.length) parts.push(`演练模式：会续跑 ${dryRunTasks.length} 个任务（未执行）`);
  if (skippedNoHost) parts.push(`${skippedNoHost} 个会话任务需要宿主里的 Agent 投递`);
  if (reset.awaitingApproval) parts.push(`生成待确认刷卡 ${reset.pending.cardId}`);
  else if (reset.triggered) {
    if (reset.dryRun) parts.push(`演练模式：会核销 ${reset.cardId}（未执行）`);
    else parts.push(reset.ok ? `已核销 ${reset.cardId}` : `核销失败：${reset.code}`);
  } else parts.push(`不刷卡：${reset.reason}`);
  if (errors.length) parts.push(`问题 ${errors.length} 项`);
  return parts.join(' · ');
}

/**
 * @param {object} [options]
 * @param {ReturnType<import('./paths.mjs').dataFiles>} [options.files]
 * @param {() => number} [options.clock]
 * @param {{read: Function, dispose?: Function} | null} [options.quotaReader] mmx 额度读取器
 * @param {Function} [options.runner] 执行器（命令数组 + stdin JSON）
 * @param {Function | null} [options.dispatcher] 会话续跑投递（宿主里才有）
 * @param {(() => Promise<any>) | null} [options.sessions] 会话列表（宿主里才有）
 * @param {object | null} [options.cardClient] 重置卡接口客户端（宿主里才有）
 * @param {string} [options.source] 本进程的身份：panel / daemon / mcp
 */
export function createService({
  files = dataFiles(),
  clock = () => Date.now(),
  quotaReader = null,
  runner = runCommand,
  dispatcher = null,
  sessions = null,
  cardClient = null,
  source = 'panel',
} = {}) {
  const journal = new Journal(files.journal);
  let sweepInFlight = null;

  /** 页面不该看到本机绝对路径：把数据目录与主目录换成占位。 */
  function mask(text) {
    if (typeof text !== 'string' || text === '') return text;
    let out = text.split(files.dir).join('<数据目录>');
    const home = homedir();
    if (home) out = out.split(home).join('~');
    return out;
  }

  // ── 读 ────────────────────────────────────────────────────────────────

  function readConfig() {
    const { ok, value, error } = readJson(files.config, null);
    if (!ok) return { config: clone(DEFAULT_CONFIG), errors: [mask(error)], notices: [] };
    return normalizeConfig(value);
  }

  function readLedgerRaw() {
    const { ok, value, error, missing } = readJson(files.ledger, null);
    if (!ok) throw new LedgerError(mask(error));
    if (missing) throw new LedgerError('账本不存在（请在面板的账本编辑器里创建）');
    return value;
  }

  function readSnapshot(nowMs) {
    return normalizeLedger(readLedgerRaw(), { nowMs, path: files.ledger });
  }

  function readState() {
    try {
      return { state: loadState(files.state), error: null };
    } catch (error) {
      return { state: defaultState(), error: mask(error.message) };
    }
  }

  async function readQuota() {
    if (!quotaReader) {
      return { ok: false, error: '没有可用的额度读取器', models: [], primary: null, fetchedAtMs: clock() };
    }
    let result;
    try {
      result = await quotaReader.read();
    } catch (error) {
      return {
        ok: false,
        error: '读取额度失败：' + (error?.message ?? String(error)),
        models: [],
        primary: null,
        fetchedAtMs: clock(),
      };
    }
    const fetchedAtMs = clock();
    if (!result?.ok) {
      return { ok: false, error: result?.error ?? '读取额度失败', models: [], primary: null, fetchedAtMs };
    }
    return parseQuota(result.payload, fetchedAtMs);
  }

  function loadTasksOrThrow() {
    try {
      return loadTasks(files.tasks);
    } catch (error) {
      throw new ServiceError('TASKS_BROKEN', '任务文件异常：' + mask(error.message), 409);
    }
  }

  /** 给面板 / MCP / 守护看的完整快照。不抛错：读不到的东西都以错误字段呈现。 */
  function status() {
    const nowMs = clock();
    const { config, errors: configErrors, notices } = readConfig();
    const { state, error: stateError } = readState();
    const quota = state.quota ?? null;

    const out = {
      tsMs: nowMs,
      iso: iso(nowMs),
      dataDir: files.dir,
      config,
      configErrors: configErrors.map(mask),
      configNotices: notices.map(mask),
      stateError,
      quota,
      state: {
        lastSweepMs: state.lastSweepMs,
        lastSweepIso: state.lastSweepMs ? iso(state.lastSweepMs) : null,
        lastSweepSource: state.lastSweepSource,
        sweepCount: state.sweepCount,
        consecutiveErrors: state.consecutiveErrors,
        lastError: mask(state.lastError),
        lastResetMs: state.lastResetMs,
        lastResetIso: state.lastResetMs ? iso(state.lastResetMs) : null,
        lastResetResult: state.lastResetResult,
        resetFailures: state.resetFailures,
        resetPendingLedgerRefresh: state.resetPendingLedgerRefresh,
      },
      pendingReset: state.pendingReset,
      executor: {
        resumeConfigured: Array.isArray(config.executor.resumeCommand) && config.executor.resumeCommand.length > 0,
      },
      autoSpend: {
        /** 自动核销是否已由人在面板上授权（没授权就只给建议，不会核销）。 */
        authorized: autoSpendAuthorized(config, state, nowMs),
        authorizedAtMs: state.autoSpendAuthorizedAtMs ?? null,
        /** 授权到什么时候就失效。没授权过时是 null。 */
        authorizedUntilMs:
          Number(state.autoSpendAuthorizedAtMs) > 0
            ? Number(state.autoSpendAuthorizedAtMs) + grantTtlMs(config, state)
            : null,
        /** 本次授权的有效期（小时）。 */
        grantHours: Math.round(grantTtlMs(config, state) / (60 * 60 * 1000)),
        /** 授权有过、但已经过期了：自动核销不会再发生。 */
        expired:
          Number(state.autoSpendAuthorizedAtMs) > 0 &&
          nowMs - Number(state.autoSpendAuthorizedAtMs) >= grantTtlMs(config, state),
        /** 下次授权会用多长（小时）：配置里的值。 */
        nextGrantHours: grantHoursFromConfig(config),
        mode: config.resetMode,
      },
      cards: {
        /** 宿主通道是否被允许使用（要人在配置里显式打开）。 */
        apiEnabled: config.cardApiEnabled === true,
        /** 本进程有没有重置卡接口（宿主外没有）。 */
        apiAvailable: Boolean(cardClient),
        lastSyncMs: state.lastCardSyncMs,
        lastSyncRegion: state.lastCardSyncRegion,
        lastSyncError: mask(state.lastCardSyncError),
      },
      ledger: null,
      ledgerError: null,
      evaluation: null,
      decision: null,
      tasks: [],
      tasksError: null,
      runtime: {
        polling: true,
        pollSeconds: config.pollSeconds,
        lastTickMs: state.lastSweepMs,
        lastTickError: mask(state.lastError),
        busy: Boolean(sweepInFlight),
        nextProbeAtMs: null,
        nextProbeReason: null,
      },
    };

    let snapshot = null;
    try {
      snapshot = readSnapshot(nowMs);
      const { path: _path, ...ledgerOut } = snapshot;
      out.ledger = ledgerOut;
    } catch (error) {
      out.ledgerError = mask(error.message);
    }

    try {
      out.tasks = loadTasks(files.tasks);
    } catch (error) {
      out.tasksError = mask(error.message);
    }

    const evaluation = evaluate({ quota, config, tasks: out.tasks, nowMs });
    out.evaluation = evaluation;
    out.decision = {
      resume: evaluation.resume,
      reset: decideReset({
        config,
        quota,
        snapshot,
        nowMs,
        state,
        configErrors,
        autoAuthorized: autoSpendAuthorized(config, state, nowMs),
      }),
    };
    const probe = nextProbe({ evaluation, config, tasks: out.tasks, quota, state, nowMs });
    out.runtime.nextProbeAtMs = probe.atMs;
    out.runtime.nextProbeReason = probe.reason;
    return out;
  }

  function nextProbeAt() {
    const snapshot = status();
    return { atMs: snapshot.runtime.nextProbeAtMs, reason: snapshot.runtime.nextProbeReason };
  }

  function journalTail(limit = 50) {
    return journal.tail(Math.max(1, Math.min(500, Number(limit) || 50)));
  }

  async function listSessions() {
    if (!sessions) throw new ServiceError('NOT_PERMITTED', '当前运行环境没有会话列表', 501);
    const result = await sessions();
    return (result?.sessions ?? []).map((session) => ({
      sessionId: session.sessionId,
      title: session.title ?? '未命名会话',
      status: session.status,
      updatedAtMs: session.updatedAtMs,
    }));
  }

  // ── 写：配置 / 账本 / 任务 ─────────────────────────────────────────────

  async function setConfig(changes) {
    // 自动核销只能由人在面板上授权：页面表单和 MCP 工具都不许把它打开。
    if (changes && changes.resetMode === 'auto') {
      throw new ServiceError(
        'AUTO_SPEND_PANEL_ONLY',
        '自动核销只能在面板上由人开启（两步确认 + 页面红色提示）；这里只能改回人工确认。',
        403,
      );
    }
    return withLock(files.lock, () => {
      const { config, errors } = readConfig();
      if (errors.length > 0) {
        throw new ServiceError('CONFIG_BROKEN', '现有配置存在错误，先修复再改：' + errors.join('；'), 409);
      }
      const next = withOverrides(config, changes);
      writeJsonAtomic(files.config, next);
      // 改回人工确认 = 撤销授权：授权时间戳在 state.json 里，只改 config 不够。
      // 不清它的话，之后有人手改 config.json 把 resetMode 写回 auto，自动核销就复活了。
      if (changes && changes.resetMode === 'manual') {
        const { state } = readState();
        if (state.autoSpendAuthorizedAtMs != null) {
          state.autoSpendAuthorizedAtMs = null;
          state.autoSpendGrantMs = null;
          saveState(files.state, state);
          journal.append({ kind: 'config', message: '改回人工确认：自动核销授权已撤销', keys: ['resetMode'] });
        }
      }
      journal.append({
        kind: 'config',
        message: '配置已更新：' + Object.keys(changes ?? {}).join('、'),
        keys: Object.keys(changes ?? {}),
      });
      return next;
    });
  }

  /**
   * 打开自动核销：只有面板上的人能调这一个入口。
   * 一次做完三件事：打开官方通道、切到 auto、关掉演练，并记下授权时间与本次时长。
   * 授权到期自动失效（默认 8 小时、最长 24 小时）：想继续要在面板上再点一次。
   *
   * @param {{hours?: number}} [options] 本次授权的有效期（小时），1~24；不给就用配置里的值。
   */
  async function armAutoSpend({ hours } = {}) {
    return withLock(files.lock, () => {
      const { config, errors } = readConfig();
      if (errors.length > 0) {
        throw new ServiceError('CONFIG_BROKEN', '现有配置存在错误，先修复再开：' + errors.join('；'), 409);
      }
      const wantHours = Number(hours);
      const grantHours = Number.isFinite(wantHours)
        ? Math.min(AUTO_SPEND_GRANT_MAX_HOURS, Math.max(AUTO_SPEND_GRANT_MIN_HOURS, Math.round(wantHours)))
        : grantHoursFromConfig(config);
      const next = withOverrides(config, {
        cardApiEnabled: true,
        resetMode: 'auto',
        dryRun: false,
        autoSpendGrantHours: grantHours,
      });
      writeJsonAtomic(files.config, next);
      const { state } = readState();
      state.autoSpendAuthorizedAtMs = clock();
      state.autoSpendGrantMs = grantHours * 60 * 60 * 1000;
      // 自动核销接手了，之前那张待确认单就没意义了：留着会挡住自动路径。
      if (state.pendingReset != null) state.pendingReset = null;
      saveState(files.state, state);
      journal.append({
        kind: 'config',
        message:
          `面板授权自动核销（有效期 ${grantHours} 小时）：额度跌破阈值时直接用掉最早到期的那张重置卡（不可撤销）`,
        keys: ['cardApiEnabled', 'resetMode', 'dryRun', 'autoSpendGrantHours'],
      });
      return next;
    });
  }

  /**
   * 授权过期后把模式落回人工确认。
   *
   * 只在「本来有人授权过、现在过期了」时才做：从来没授权过（config 被人手改成 auto）
   * 或者已经撤销过的，都不动——那条授权本来就没生效，改它没有意义。
   *
   * 时间戳留着不清：面板靠它显示「已过期」，而且它已经过期，
   * 谁再手改 config.json 把 resetMode 写回 auto 也开不了自动核销。
   *
   * 写配置失败（比如文件只读）不该把整轮巡检带崩：授权本来就过期了，
   * 不会核销，只是模式还留在 auto。这时报一条问题，巡检继续。
   *
   * @returns {null | {config: object} | {error: string}} 没落回返回 null，落回失败返回 error。
   */
  function expireGrantIfNeeded({ config, state, nowMs, configErrors }) {
    if (config.resetMode !== 'auto') return null;
    if ((configErrors ?? []).length > 0) return null;
    const at = Number(state.autoSpendAuthorizedAtMs);
    if (!Number.isFinite(at) || at <= 0) return null;
    if (nowMs - at < grantTtlMs(config, state)) return null;
    let next;
    try {
      next = withOverrides(config, { resetMode: 'manual' });
      writeJsonAtomic(files.config, next);
    } catch (error) {
      return { error: '授权过期后落回人工确认失败：' + mask(error.message) };
    }
    journal.append({
      tsMs: nowMs,
      kind: 'config',
      message: '自动核销授权已过期：模式自动落回人工确认',
      keys: ['resetMode'],
    });
    return { config: next };
  }

  /**
   * 改回人工确认，并撤销刚才的授权。
   *
   * 授权时间戳在 state.json 里，模式在 config.json 里：两条都得清。
   * 只清其中一条的话，剩下的那条还能把自动核销复活。
   */
  async function disarmAutoSpend() {
    return withLock(files.lock, () => {
      const { config, errors } = readConfig();
      if (errors.length > 0) {
        throw new ServiceError('CONFIG_BROKEN', '现有配置存在错误，先修复再改：' + errors.join('；'), 409);
      }
      const next = withOverrides(config, { resetMode: 'manual' });
      writeJsonAtomic(files.config, next);
      const { state } = readState();
      state.autoSpendAuthorizedAtMs = null;
      state.autoSpendGrantMs = null;
      saveState(files.state, state);
      journal.append({ kind: 'config', message: '已改回人工确认，自动核销授权已撤销', keys: ['resetMode'] });
      return next;
    });
  }

  function getLedger() {
    const { ok, value, missing, error } = readJson(files.ledger, null);
    if (!ok) throw new LedgerError(mask(error));
    if (missing) return { ledger: emptyLedger(clock()), missing: true };
    return { ledger: value, missing: false };
  }

  /** 人工更新账本：同时清掉连续失败计数。 */
  async function setLedger(raw) {
    validateLedgerInput(raw);
    const nowMs = clock();
    return withLock(files.lock, () => {
      const next = sanitizeLedger(raw, nowMs);
      writeJsonAtomic(files.ledger, next);
      const { state } = readState();
      state.resetFailures = 0;
      saveState(files.state, state);
      journal.append({
        tsMs: nowMs,
        kind: 'ledger',
        message: `账本已人工更新：${next.cards.length} 张卡、${next.credits.length} 条赠送额度`,
        cards: next.cards.length,
        credits: next.credits.length,
      });
      return next;
    });
  }

  async function addTask(input) {
    const { config } = readConfig();
    const kind = input?.kind === TASK_KIND_COMMAND ? TASK_KIND_COMMAND : TASK_KIND_SESSION;
    let title = typeof input?.title === 'string' ? input.title.trim() : '';
    let sessionId = null;
    let prompt = null;
    let note = '';
    if (kind === TASK_KIND_SESSION) {
      sessionId = typeof input?.sessionId === 'string' ? input.sessionId.trim() : '';
      if (!sessionId) throw new ServiceError('BAD_REQUEST', 'sessionId 不能为空');
      if (sessionId.length > 200) throw new ServiceError('BAD_REQUEST', 'sessionId 超过 200 字');
      const promptRaw = typeof input?.prompt === 'string' && input.prompt.trim() ? input.prompt : config.resumePrompt;
      prompt = promptRaw.trim();
      if (prompt.length > 2000) throw new ServiceError('BAD_REQUEST', '续跑指令超过 2000 字');
      if (!title) title = '未命名会话';
    } else {
      if (!title) throw new ServiceError('BAD_REQUEST', 'title 不能为空');
      note = typeof input?.note === 'string' ? input.note.slice(0, 2000) : '';
    }
    if (title.length > 200) throw new ServiceError('BAD_REQUEST', 'title 超过 200 字');

    const nowMs = clock();
    return withLock(files.lock, () => {
      const tasks = loadTasksOrThrow();
      const task = newTask({ kind, title, sessionId, prompt, note }, nowMs);
      tasks.push(task);
      saveTasks(files.tasks, tasks);
      journal.append({
        tsMs: nowMs,
        kind: 'task',
        message: `加入队列：「${task.title}」（${kind === TASK_KIND_SESSION ? '会话续跑' : '执行器命令'}）`,
        taskId: task.taskId,
      });
      return task;
    });
  }

  async function cancelTask(taskId) {
    const nowMs = clock();
    return withLock(files.lock, () => {
      const tasks = loadTasksOrThrow();
      const task = tasks.find((item) => item.taskId === taskId);
      if (!task) throw new ServiceError('NOT_FOUND', `任务不存在：${taskId}`, 404);
      if (task.status !== TASK_PENDING && task.status !== TASK_FAILED) {
        throw new ServiceError('BAD_STATE', `任务 ${taskId} 当前状态为 ${task.status}，不可取消`, 409);
      }
      task.status = TASK_CANCELLED;
      saveTasks(files.tasks, tasks);
      journal.append({ tsMs: nowMs, kind: 'task', message: `取消续跑：「${task.title}」`, taskId });
      return task;
    });
  }

  async function removeTask(taskId) {
    const nowMs = clock();
    return withLock(files.lock, () => {
      const tasks = loadTasksOrThrow();
      const index = tasks.findIndex((item) => item.taskId === taskId);
      if (index < 0) throw new ServiceError('NOT_FOUND', `任务不存在：${taskId}`, 404);
      const [task] = tasks.splice(index, 1);
      saveTasks(files.tasks, tasks);
      journal.append({ tsMs: nowMs, kind: 'task', message: `移除任务：「${task.title}」`, taskId });
      return task;
    });
  }

  /** 改已入队任务的续跑指令：只动 prompt，别的字段一概不碰。 */
  async function updateTask(taskId, input) {
    const nowMs = clock();
    return withLock(files.lock, () => {
      const tasks = loadTasksOrThrow();
      const task = tasks.find((item) => item.taskId === taskId);
      if (!task) throw new ServiceError('NOT_FOUND', `任务不存在：${taskId}`, 404);
      if (task.kind !== TASK_KIND_SESSION) {
        throw new ServiceError('BAD_REQUEST', '执行器命令方式的任务不支持编辑续跑指令', 400);
      }
      if (task.status !== TASK_PENDING && task.status !== TASK_FAILED) {
        throw new ServiceError('BAD_STATE', `任务 ${taskId} 当前状态为 ${task.status}，不可修改续跑指令`, 409);
      }
      const prompt = typeof input?.prompt === 'string' ? input.prompt.trim() : '';
      if (!prompt) throw new ServiceError('BAD_REQUEST', '续跑指令不能为空');
      if (prompt.length > 2000) throw new ServiceError('BAD_REQUEST', '续跑指令超过 2000 字');
      task.prompt = prompt;
      saveTasks(files.tasks, tasks);
      journal.append({ tsMs: nowMs, kind: 'task', message: `修改续跑指令：「${task.title}」`, taskId });
      return task;
    });
  }

  // ── 续跑 ──────────────────────────────────────────────────────────────

  async function resumeOne(task, config, nowMs) {
    if (task.kind === TASK_KIND_SESSION) {
      if (!dispatcher) {
        return { taskId: task.taskId, title: task.title, ok: false, code: 'NO_HOST', detail: '宿主外无法投递 Agent 回合' };
      }
      const outcome = await dispatcher(task, { model: config.dispatchModel });
      return { taskId: task.taskId, title: task.title, ...outcome };
    }
    const payload = { action: 'resume_task', taskId: task.taskId, title: task.title, note: task.note, tsMs: nowMs };
    const result = await runner(config.executor.resumeCommand, payload);
    return { taskId: task.taskId, title: task.title, ok: result.ok, code: result.code, detail: result.detail };
  }

  function applyResults(results) {
    const nowMs = clock();
    const { config } = readConfig();
    let tasks;
    try {
      tasks = loadTasks(files.tasks);
    } catch (error) {
      journal.append({ tsMs: nowMs, kind: 'error', message: '任务状态写入失败：' + mask(error.message) });
      return;
    }
    for (const result of results) {
      const task = tasks.find((item) => item.taskId === result.taskId);
      if (!task) continue;
      task.claimPid = 0;
      task.claimAtMs = 0;
      task.attempts += 1;
      task.lastAttemptAtMs = nowMs;
      let message;
      if (result.ok) {
        task.status = TASK_RESUMED;
        task.resumedAtMs = nowMs;
        task.lastError = null;
        task.nextAttemptMs = null;
        message = `已向「${task.title}」发送续跑指令`;
        if (result.pendingQuestion) message += '（投递那一轮停在问卷上，需要人工回答）';
      } else if (result.unknown) {
        task.status = TASK_UNKNOWN;
        task.lastError = result.detail;
        task.nextAttemptMs = null;
        message = `「${task.title}」续跑结果未知，未自动重试`;
      } else if (task.attempts >= config.maxResumeAttempts) {
        task.status = TASK_FAILED;
        task.lastError = `已失败 ${task.attempts} 次：${result.detail}`;
        task.nextAttemptMs = null;
        message = `「${task.title}」续跑失败已达上限（${task.attempts} 次）：${result.detail}`;
      } else {
        const waitMs = backoffMs(task.attempts);
        task.lastError = result.detail;
        task.nextAttemptMs = nowMs + waitMs;
        message = `「${task.title}」续跑失败（${result.code}）：${result.detail}，${Math.round(waitMs / 60_000)} 分钟后重试`;
      }
      journal.append({
        tsMs: nowMs,
        kind: 'resume',
        message,
        taskId: task.taskId,
        title: task.title,
        taskKind: task.kind,
        ok: result.ok === true,
        code: result.code,
      });
    }
    saveTasks(files.tasks, tasks);
  }

  /** 手动立刻续跑一个任务：不受额度与夜间窗口限制，但仍受 dryRun 约束。 */
  async function runTask(taskId) {
    const nowMs = clock();
    const phase = await withLock(files.lock, () => {
      const { config } = readConfig();
      const tasks = loadTasksOrThrow();
      const task = tasks.find((item) => item.taskId === taskId);
      if (!task) throw new ServiceError('NOT_FOUND', `任务不存在：${taskId}`, 404);
      if (task.status !== TASK_PENDING && task.status !== TASK_FAILED) {
        throw new ServiceError('BAD_STATE', `任务 ${taskId} 当前状态为 ${task.status}，不可续跑`, 409);
      }
      if (config.dryRun) return { config, task: null, dryRun: true, title: task.title };
      if (task.kind === TASK_KIND_SESSION && !dispatcher) return { config, task: null, noHost: true, title: task.title };
      task.status = TASK_PENDING;
      task.attempts = 0;
      task.nextAttemptMs = null;
      task.lastError = null;
      task.claimPid = process.pid;
      task.claimAtMs = nowMs;
      saveTasks(files.tasks, tasks);
      return { config, task: { ...task } };
    });

    if (phase.dryRun) {
      journal.append({ tsMs: nowMs, kind: 'resume', message: `演练模式开启，未真的续跑「${phase.title}」`, dryRun: true, taskId });
      return { taskId, ok: false, code: 'DRY_RUN', detail: '演练模式开启，未真的续跑（关掉演练模式后重试）' };
    }
    if (phase.noHost) {
      return { taskId, ok: false, code: 'NO_HOST', detail: '宿主外无法投递 Agent 回合' };
    }
    const result = await resumeOne(phase.task, phase.config, clock());
    await withLock(files.lock, () => applyResults([result]));
    return result;
  }

  // ── 官方重置卡 ─────────────────────────────────────────────────────────

  /** 账本文件不存在时建一个空的：官方列出来的卡会往里填。 */
  function ensureLedgerFile(nowMs) {
    const { ok, value, missing, error } = readJson(files.ledger, null);
    if (!ok) throw new LedgerError(mask(error));
    if (!missing) return value;
    const empty = emptyLedger(nowMs);
    writeJsonAtomic(files.ledger, empty);
    return empty;
  }

  /**
   * 把官方列出来的卡灌进账本：补上缺的、刷新到期时间，但绝不覆盖已核销标记。
   * 官方只列「还能用」的卡，所以用掉的卡会留在账本里，只是不再被刷新。
   */
  function mergeUpstreamCards(raw, upstream, nowMs) {
    const cards = Array.isArray(raw.cards) ? raw.cards.map((card) => ({ ...card })) : [];
    let added = 0;
    let refreshed = 0;
    for (const card of upstream) {
      const existing = cards.find((item) => String(item.cardId ?? '') === card.cardId);
      if (!existing) {
        cards.push({
          cardId: card.cardId,
          label: card.label ?? '',
          sourceType: card.sourceType ?? '',
          outBizNo: card.outBizNo ?? '',
          expireTimeMs: card.expireTimeMs ?? null,
          usedAtMs: null,
        });
        added += 1;
        continue;
      }
      let changed = false;
      if (card.expireTimeMs != null && existing.expireTimeMs !== card.expireTimeMs) {
        existing.expireTimeMs = card.expireTimeMs;
        changed = true;
      }
      if (!existing.sourceType && card.sourceType) {
        existing.sourceType = card.sourceType;
        changed = true;
      }
      if (!existing.outBizNo && card.outBizNo) {
        existing.outBizNo = card.outBizNo;
        changed = true;
      }
      if (changed) refreshed += 1;
    }
    const next = sanitizeLedger({ ...raw, cards }, nowMs);
    writeJsonAtomic(files.ledger, next);
    return { added, refreshed, total: next.cards.length };
  }

  /**
   * 从官方同步重置卡。调用方必须已经持有锁（sweep 里就是）。
   * 这里只写账本，不碰状态文件 —— 状态由调用方一起写，避免两次写互相覆盖。
   */
  async function syncCardsUnsafe(nowMs, { force = false } = {}) {
    if (!cardClient) return { ok: false, code: 'CARD_API_UNAVAILABLE', error: '本进程没有重置卡接口（宿主外）' };
    const { config } = readConfig();
    // 宿主通道必须由人显式允许：它要读宿主的能力文件
    if (config.cardApiEnabled !== true) {
      return { ok: false, code: 'CARD_API_DISABLED', error: '宿主令牌通道未启用（配置里的 cardApiEnabled）' };
    }
    const { state } = readState();
    if (!force && state.lastCardSyncMs != null && nowMs - Number(state.lastCardSyncMs) < CARD_SYNC_MIN_INTERVAL_MS) {
      return { ok: true, skipped: true, reason: '刚同步过，等下一轮再拉' };
    }
    const listed = await cardClient.listCards();
    if (!listed.ok) {
      return { ok: false, code: listed.code ?? 'CARD_LIST_FAILED', error: listed.error ?? '列卡失败' };
    }
    const raw = ensureLedgerFile(nowMs);
    const merged = mergeUpstreamCards(raw, listed.cards ?? [], nowMs);
    journal.append({
      tsMs: nowMs,
      kind: 'ledger',
      message: `已从官方同步重置卡：新增 ${merged.added} 张、刷新 ${merged.refreshed} 张（账本共 ${merged.total} 张）`,
      added: merged.added,
      refreshed: merged.refreshed,
      region: listed.region ?? null,
    });
    return { ok: true, region: listed.region ?? null, ...merged };
  }

  /** 面板 / MCP 触发的同步：自己拿锁。 */
  async function syncCards(options = {}) {
    return withLock(files.lock, async () => {
      const nowMs = clock();
      const result = await syncCardsUnsafe(nowMs, options);
      const { state } = readState();
      state.lastCardSyncMs = nowMs;
      state.lastCardSyncError = result.ok ? null : result.error ?? '同步失败';
      state.lastCardSyncRegion = result.ok ? result.region ?? null : state.lastCardSyncRegion ?? null;
      saveState(files.state, state);
      return result;
    });
  }

  /** 面板 / MCP 看官方账号里有哪些卡（只读，不核销）。 */
  async function listUpstreamCards() {
    if (!cardClient) {
      return { ok: false, code: 'CARD_API_UNAVAILABLE', error: '本进程没有重置卡接口（宿主外）', cards: [] };
    }
    const { config } = readConfig();
    if (config.cardApiEnabled !== true) {
      return { ok: false, code: 'CARD_API_DISABLED', error: '宿主令牌通道未启用（配置里的 cardApiEnabled）', cards: [] };
    }
    const listed = await cardClient.listCards();
    if (!listed.ok) {
      return { ok: false, code: listed.code ?? 'CARD_LIST_FAILED', error: listed.error ?? '列卡失败', cards: [] };
    }
    const cards = listed.cards ?? [];
    return { ok: true, region: listed.region ?? null, cards, total: listed.total ?? cards.length };
  }

  /**
   * 用宿主租约通道直接核销一张卡：先列一次官方账号里的卡（拿到最新的
   * source_type / out_biz_no），挑最早到期的一张，再发核销请求。
   * 核销不可撤销，所以只挑「还没过期、还没用掉」的那张。
   */
  async function spendUpstreamCard({ nowMs, state }) {
    const listed = await cardClient.listCards();
    if (!listed.ok) {
      return { ok: false, code: listed.code ?? 'CARD_LIST_FAILED', detail: listed.error ?? '列卡失败', cardId: null };
    }
    // 官方卡先记进账本：核销之后要能指出「哪张卡被用掉了」
    try {
      const raw = ensureLedgerFile(nowMs);
      mergeUpstreamCards(raw, listed.cards ?? [], nowMs);
    } catch (error) {
      journal.append({ tsMs: nowMs, kind: 'error', message: '官方卡片写入账本失败：' + mask(error.message) });
    }
    state.lastCardSyncMs = nowMs;
    state.lastCardSyncError = null;
    state.lastCardSyncRegion = listed.region ?? null;

    const usable = (listed.cards ?? [])
      .filter((card) => card.usable !== false && (card.expireTimeMs == null || card.expireTimeMs > nowMs))
      .sort((a, b) => {
        const ax = a.expireTimeMs ?? Number.MAX_SAFE_INTEGER;
        const bx = b.expireTimeMs ?? Number.MAX_SAFE_INTEGER;
        return ax === bx ? String(a.cardId).localeCompare(String(b.cardId)) : ax - bx;
      });
    const card = usable[0];
    if (!card) return { ok: false, code: 'NO_CARD', detail: '官方没有可用重置卡', cardId: null };

    const used = await cardClient.useCard({ card, region: listed.region });
    return {
      ok: used.ok === true,
      code: used.code ?? (used.ok ? 'OK' : 'CARD_USE_FAILED'),
      detail: used.ok ? `已核销 ${card.cardId}` : used.error ?? '核销失败',
      cardId: card.cardId,
      outcome: used.status ?? null,
    };
  }

  // ── 重置卡 ────────────────────────────────────────────────────────────

  async function executeReset({ config, state, resetDecision, nowMs, preferUpstream = false }) {
    const payload = {
      action: 'spend_reset_card',
      cardId: resetDecision.card.cardId,
      window: resetDecision.window,
      remainingPercent: resetDecision.remainingPercent,
      thresholdPercent: resetDecision.thresholdPercent,
      tsMs: nowMs,
    };

    if (config.dryRun) {
      const result = dryRunResult(payload);
      journal.append({
        tsMs: nowMs,
        kind: 'reset',
        message: `演练模式：会核销 ${payload.cardId}（未执行）`,
        dryRun: true,
        cardId: payload.cardId,
        window: payload.window,
      });
      return { triggered: true, dryRun: true, ok: true, code: result.code, detail: result.detail, cardId: payload.cardId };
    }

    // 账本里的卡也带上核销真正需要的两个字段：执行器命令据此就能自己拼核销请求
    if (resetDecision.card.sourceType) payload.sourceType = resetDecision.card.sourceType;
    if (resetDecision.card.outBizNo) payload.outBizNo = resetDecision.card.outBizNo;

    const canUseUpstream = preferUpstream && Boolean(cardClient) && config.cardApiEnabled === true;
    let result;
    let cardId = payload.cardId;
    if (canUseUpstream) {
      const spent = await spendUpstreamCard({ nowMs, state });
      result = {
        ok: spent.ok === true,
        code: spent.code,
        detail: spent.detail,
        payload: spent.outcome ? { outcome: spent.outcome } : null,
      };
      cardId = spent.cardId ?? cardId;
      // 已经被人用掉 / 上游找不到：从账本里标成已核销，免得下次又挑它
      if (spent.outcome === CARD_OUTCOME.ALREADY_USED || spent.outcome === CARD_OUTCOME.NOT_FOUND) {
        markCardUsed(cardId, nowMs);
      }
    } else {
      // 核销卡只走官方通道：没有通道就不核销，执行器命令不再有这条路。
      result = {
        ok: false,
        code: 'CARD_CHANNEL_UNAVAILABLE',
        detail: '官方重置卡通道不可用（宿主令牌通道未开启或当前环境没有通道），未核销',
      };
    }

    state.lastResetAttemptMs = nowMs;
    state.lastResetResult = `${result.code}: ${result.detail}`;
    state.pendingReset = null;

    if (result.ok) {
      state.lastResetMs = nowMs;
      state.resetFailures = 0;
      state.resetPendingLedgerRefresh = true;
      markCardUsed(cardId, nowMs);
    } else {
      state.resetFailures += 1;
    }

    journal.append({
      tsMs: nowMs,
      kind: 'reset',
      message: result.ok ? `已核销重置卡 ${cardId}` : `核销 ${cardId} 失败（${result.code}）：${result.detail}`,
      triggered: true,
      dryRun: false,
      cardId,
      window: payload.window,
      remainingPercent: payload.remainingPercent,
      thresholdPercent: payload.thresholdPercent,
      result,
    });

    return {
      triggered: true,
      dryRun: false,
      ok: result.ok,
      code: result.code,
      detail: result.detail,
      cardId,
    };
  }

  /** 刷卡成功后把卡标记为已核销，避免同一张卡被重复使用。 */
  function markCardUsed(cardId, nowMs) {
    try {
      const raw = readLedgerRaw();
      const cards = Array.isArray(raw.cards) ? raw.cards : [];
      const card = cards.find((item) => String(item.cardId ?? item.id ?? '') === cardId);
      if (!card) return;
      card.usedAtMs = nowMs;
      writeJsonAtomic(files.ledger, raw);
    } catch (error) {
      journal.append({ tsMs: nowMs, kind: 'error', message: '核销标记写入账本失败：' + mask(error.message) });
    }
  }

  /** 人工确认待处理的刷卡：确认时用刚读到的额度重新判定一次，避免按过期结论动手。 */
  async function approveReset() {
    const quota = await readQuota();
    if (!quota.ok) {
      throw new ServiceError('QUOTA_UNAVAILABLE', '读不到额度数据，暂时无法确认刷卡：' + quota.error, 409);
    }
    const nowMs = clock();
    return withLock(files.lock, async () => {
      const { config, errors: configErrors } = readConfig();
      const { state } = readState();
      const pending = state.pendingReset;
      if (pending == null) throw new ServiceError('NOT_FOUND', '没有待确认的刷卡', 404);
      if (configErrors.length > 0) {
        throw new ServiceError('CONFIG_BROKEN', '配置存在错误，先修复再确认：' + configErrors.join('；'), 409);
      }
      state.quota = quota;
      if (state.resetPendingLedgerRefresh && quota.fetchedAtMs > Number(state.lastResetMs || 0)) {
        state.resetPendingLedgerRefresh = false;
      }
      const snapshot = readSnapshot(nowMs);
      // 判定时把 pendingReset 视为空：这张单就是本次要结算的对象，不能让它自己挡住自己
      // （否则 manual 生成单、切到 auto 之后，面板确认会被判成「已失效」）。
      const decision = decideReset({ config, quota, snapshot, nowMs, state: { ...state, pendingReset: null }, configErrors });
      const card = snapshot.cards.find((item) => item.cardId === pending.cardId);
      if (!decision.shouldReset || decision.card?.cardId !== pending.cardId || card == null || card.blocker != null) {
        state.pendingReset = null;
        saveState(files.state, state);
        const reason = card == null ? '卡已不存在' : (card.blocker ?? decision.reason);
        journal.append({ tsMs: nowMs, kind: 'dismiss', message: `待确认的刷卡已失效：${reason}`, pending, reason });
        return { ok: false, triggered: false, reason: `待确认的刷卡已失效：${reason}`, blockers: decision.blockers };
      }
      const result = await executeReset({ config, state, resetDecision: decision, nowMs, preferUpstream: true });
      saveState(files.state, state);
      return result;
    });
  }

  async function dismissReset() {
    const nowMs = clock();
    return withLock(files.lock, () => {
      const { state } = readState();
      const pending = state.pendingReset;
      state.pendingReset = null;
      saveState(files.state, state);
      journal.append({ tsMs: nowMs, kind: 'dismiss', message: '已忽略待确认的刷卡', pending });
      return { dismissed: pending };
    });
  }

  // ── 一轮 sweep ────────────────────────────────────────────────────────

  async function sweep({ source: src = source } = {}) {
    if (sweepInFlight) return sweepInFlight;
    sweepInFlight = (async () => {
      const quota = await readQuota();
      const nowMs = clock();

      const phase = await withLock(files.lock, async () => {
        let { config, errors: configErrors, notices } = readConfig();
        const { state, error: stateError } = readState();
        const errors = [...configErrors];
        if (stateError) errors.push(stateError);
        // 授权过期：自动核销立刻停，配置里的模式也落回人工确认。
        const expired = expireGrantIfNeeded({ config, state, nowMs, configErrors });
        if (expired?.config) config = expired.config;
        if (expired?.error) errors.push(expired.error);
        state.quota = quota;
        if (state.resetPendingLedgerRefresh && quota.ok && quota.fetchedAtMs > Number(state.lastResetMs || 0)) {
          state.resetPendingLedgerRefresh = false;
          journal.append({ tsMs: nowMs, kind: 'reset', message: '已读到重置之后的额度读数，解除「等额度刷新」闸' });
        }

        let snapshot = null;
        try {
          snapshot = readSnapshot(nowMs);
        } catch (error) {
          errors.push(mask(error.message));
        }

        // 账本里没有可用卡时，去官方拉一次（只在宿主通道被允许时）
        let cardSyncError = null;
        if (config.cardApiEnabled === true && cardClient) {
          if (!snapshot) {
            try {
              ensureLedgerFile(nowMs);
              snapshot = readSnapshot(nowMs);
            } catch (error) {
              errors.push(mask(error.message));
            }
          }
          if (snapshot && snapshot.usableCardCount === 0) {
            const synced = await syncCardsUnsafe(nowMs);
            state.lastCardSyncMs = nowMs;
            if (synced.ok) {
              state.lastCardSyncError = null;
              state.lastCardSyncRegion = synced.region ?? null;
              try {
                snapshot = readSnapshot(nowMs);
              } catch (error) {
                errors.push(mask(error.message));
              }
            } else {
              state.lastCardSyncError = synced.error ?? '同步失败';
              cardSyncError = synced.error ?? '未知原因';
            }
          }
        }

        let tasks = [];
        try {
          tasks = loadTasks(files.tasks);
        } catch (error) {
          errors.push(mask(error.message));
        }

        const evaluation = evaluate({ quota, config, tasks, nowMs });
        const resetDecision = decideReset({
          config,
          quota,
          snapshot,
          nowMs,
          state,
          configErrors,
          cardSyncError,
          autoAuthorized: autoSpendAuthorized(config, state, nowMs),
        });

        const claimed = [];
        let skippedNoHost = 0;
        if (config.autoResume && evaluation.resume.state === 'due') {
          for (const task of evaluation.resume.runnable) {
            if (task.kind === TASK_KIND_SESSION && !dispatcher) {
              skippedNoHost += 1;
              continue;
            }
            if (config.dryRun) continue; // 演练：只记日志，不领任务
            task.claimPid = process.pid;
            task.claimAtMs = nowMs;
            claimed.push(task);
          }
          if (claimed.length) saveTasks(files.tasks, tasks);
        }

        const dryRunTasks =
          config.dryRun && config.autoResume && evaluation.resume.state === 'due'
            ? evaluation.resume.runnable.map((task) => ({ taskId: task.taskId, title: task.title, kind: task.kind }))
            : [];

        let reset;
        if (!resetDecision.shouldReset) {
          reset = { triggered: false, reason: resetDecision.reason, blockers: resetDecision.blockers };
        } else if (config.resetMode !== 'auto' || !autoSpendAuthorized(config, state, nowMs)) {
          // 人工确认，或者选了 auto 但没人授权过：都只给建议，不核销
          const fresh =
            state.pendingReset != null && nowMs - Number(state.pendingReset.createdAtMs || 0) < PENDING_TTL_MS;
          state.pendingReset = {
            cardId: resetDecision.card.cardId,
            // 面板上不显示卡号，只显示卡种与到期时间，所以这里带上这两个字段
            sourceType: resetDecision.card.sourceType ?? '',
            expireTimeMs: resetDecision.card.expireTimeMs ?? null,
            window: resetDecision.window,
            remainingPercent: resetDecision.remainingPercent,
            thresholdPercent: resetDecision.thresholdPercent,
            createdAtMs: fresh ? state.pendingReset.createdAtMs : nowMs,
            reason: resetDecision.reason,
          };
          reset = { triggered: false, awaitingApproval: true, pending: state.pendingReset };
        } else {
          reset = await executeReset({ config, state, resetDecision, nowMs, preferUpstream: true });
        }

        state.lastSweepMs = nowMs;
        state.sweepCount += 1;
        state.lastSweepSource = src;
        if (errors.length > 0) {
          state.consecutiveErrors += 1;
          state.lastError = errors.join('；');
        } else {
          state.consecutiveErrors = 0;
          state.lastError = null;
        }
        saveState(files.state, state);

        journal.append({
          tsMs: nowMs,
          kind: 'sweep',
          source: src,
          message: sweepMessage({ evaluation, reset, claimed, dryRunTasks, skippedNoHost, errors }),
          quotaOk: quota.ok,
          fiveHour: quota.ok ? (quota.primary?.fiveHour ?? null) : null,
          weekly: quota.ok ? (quota.primary?.weekly ?? null) : null,
          resumeState: evaluation.resume.state,
          triggered: reset.triggered === true,
          awaitingApproval: reset.awaitingApproval === true,
          decisionReason: resetDecision.reason,
          blockers: resetDecision.blockers,
          warnings: resetDecision.warnings,
          resetResult: reset,
          claimed: claimed.map((task) => task.taskId),
          dryRun: config.dryRun,
          errors,
        });
        if (dryRunTasks.length) {
          journal.append({
            tsMs: nowMs,
            kind: 'resume',
            message: `演练模式：本轮会续跑 ${dryRunTasks.length} 个任务（未执行）`,
            dryRun: true,
            tasks: dryRunTasks,
          });
        }
        if (skippedNoHost) {
          journal.append({
            tsMs: nowMs,
            kind: 'resume',
            message: `${skippedNoHost} 个会话续跑任务需要宿主里的 Agent 投递，守护进程已跳过`,
            skipped: skippedNoHost,
          });
        }

        return {
          config,
          claimed: claimed.map((task) => ({ ...task })),
          reset,
          resetDecision,
          evaluation,
          errors,
          notices,
          snapshot,
          skippedNoHost,
        };
      });

      const results = [];
      for (const task of phase.claimed) {
        results.push(await resumeOne(task, phase.config, clock()));
      }
      if (results.length) await withLock(files.lock, () => applyResults(results));

      const resumed = results.filter((result) => result.ok).length;
      const ledgerOut = phase.snapshot ? (({ path: _path, ...rest }) => rest)(phase.snapshot) : null;
      return {
        ok: phase.errors.length === 0 && phase.reset.ok !== false,
        tsMs: nowMs,
        iso: iso(nowMs),
        source: src,
        quota,
        evaluation: phase.evaluation,
        decision: { reset: phase.resetDecision },
        ledger: ledgerOut,
        reset: phase.reset,
        resume: {
          attempted: results.length,
          resumed,
          failed: results.length - resumed,
          skippedReason: phase.evaluation.resume.state === 'due' ? null : phase.evaluation.resume.reason,
          skippedNoHost: phase.skippedNoHost,
          dryRun: phase.config.dryRun,
        },
        errors: phase.errors,
        configNotices: phase.notices,
      };
    })();
    try {
      return await sweepInFlight;
    } finally {
      sweepInFlight = null;
    }
  }

  return {
    status,
    nextProbe: nextProbeAt,
    sweep,
    runTask,
    addTask,
    cancelTask,
    removeTask,
    updateTask,
    setConfig,
    armAutoSpend,
    disarmAutoSpend,
    readConfig,
    getLedger,
    setLedger,
    listUpstreamCards,
    syncCards,
    approveReset,
    dismissReset,
    journalTail,
    listSessions,
    mask,
    get files() {
      return files;
    },
  };
}
