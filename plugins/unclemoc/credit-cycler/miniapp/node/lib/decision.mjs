/**
 * 纯判定模块：不读文件、不起进程、不发网络请求。
 * 所有时间都是 Unix 毫秒；所有百分比都是「剩余百分比」。
 *
 * 三件事：
 *   1. 解析 mmx quota 的输出（额度从哪来、长什么样）；
 *   2. 续跑判定（5 小时窗口够不够、现在能不能续、什么时候值得再探一次）；
 *   3. 重置卡判定（要同时满足才建议刷卡；任何一条不满足都把原因写进 blockers）。
 */
import { pickCard } from './ledger.mjs';
import { normalizeWindowName } from './config.mjs';

export const PROBE_BUFFER_MS = 5_000;
export const PENDING_TTL_MS = 2 * 60 * 60 * 1000;
/** 任务被某个进程领走之后，别人在这么长时间内不再碰它（投递可能要跑几分钟）。 */
export const CLAIM_TTL_MS = 10 * 60 * 1000;
export const BACKOFF_BASE_MS = 60_000;
export const BACKOFF_MAX_MS = 30 * 60_000;

const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function backoffMs(attempts) {
  return Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1));
}

export function isClaimFresh(task, nowMs) {
  return Number(task?.claimPid) > 0 && nowMs - Number(task?.claimAtMs || 0) < CLAIM_TTL_MS;
}

function toNumber(value) {
  const n = typeof value === 'number' ? value : Number.parseFloat(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * 把一个窗口的原始字段归一化。status：1 正常，2 已用尽，3 不限量。
 */
export function normalizeWindow(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const status = toNumber(raw.status);
  const remainingPercent = toNumber(raw.remainingPercent);
  // 状态和百分比都没有 ⇒ 这个窗口读不出来。绝不能当成「没耗尽」，否则会在数据残缺时误判额度可用。
  if (status === null && remainingPercent === null) return null;
  const startMs = toNumber(raw.startMs);
  const endMs = toNumber(raw.endMs);
  const unlimited = status === 3;
  const exhausted = !unlimited && (status === 2 || (remainingPercent !== null && remainingPercent <= 0));
  return { status, remainingPercent, startMs, endMs, unlimited, exhausted };
}

function pickWindow(entry, prefix) {
  return normalizeWindow({
    status: entry[prefix + '_status'],
    remainingPercent: entry[prefix + '_remaining_percent'],
    startMs: entry[prefix === 'current_interval' ? 'start_time' : 'weekly_start_time'],
    endMs: entry[prefix === 'current_interval' ? 'end_time' : 'weekly_end_time'],
  });
}

/**
 * 解析 mmx quota 的输出。读不到或形状不对一律返回 ok:false，绝不当作「没有额度」。
 * @param {unknown} payload
 * @param {number} fetchedAtMs
 */
export function parseQuota(payload, fetchedAtMs) {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, error: '额度返回不是对象', models: [], primary: null, fetchedAtMs };
  }
  const base = payload.base_resp;
  if (base && typeof base === 'object' && toNumber(base.status_code) !== 0) {
    return { ok: false, error: '额度接口返回业务错误 ' + String(base.status_code), models: [], primary: null, fetchedAtMs };
  }
  const list = payload.model_remains;
  if (!Array.isArray(list) || list.length === 0) {
    return { ok: false, error: '额度返回里没有窗口数据', models: [], primary: null, fetchedAtMs };
  }
  const models = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const fiveHour = pickWindow(entry, 'current_interval');
    const weekly = pickWindow(entry, 'current_weekly');
    if (!fiveHour && !weekly) continue;
    models.push({
      modelName: typeof entry.model_name === 'string' ? entry.model_name : 'unknown',
      fiveHour,
      weekly,
    });
  }
  if (models.length === 0) {
    return { ok: false, error: '额度窗口字段无法解析', models: [], primary: null, fetchedAtMs };
  }
  const primary = models.find((m) => m.modelName === 'general') ?? models[0];
  return { ok: true, error: null, models, primary, fetchedAtMs };
}

function minutesOfDay(nowMs) {
  const date = new Date(nowMs);
  return date.getHours() * 60 + date.getMinutes();
}

function parseMinutes(text) {
  const match = TIME_PATTERN.exec(text);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/** 窗口关闭时恒为 true（即全天生效）。跨零点的时间段按「start > end」处理。 */
export function inNightWindow(window, nowMs) {
  if (!window || !window.enabled) return true;
  const start = parseMinutes(window.start);
  const end = parseMinutes(window.end);
  if (start === null || end === null) return true;
  const now = minutesOfDay(nowMs);
  if (start === end) return true;
  if (start < end) return now >= start && now < end;
  return now >= start || now < end;
}

/** 夜间窗口的下一次开始时间；窗口关闭、读不懂或正在窗口内时返回 null。 */
export function nextWindowStartMs(window, nowMs) {
  if (!window || !window.enabled) return null;
  const start = parseMinutes(window.start);
  const end = parseMinutes(window.end);
  if (start === null || end === null || start === end) return null;
  const now = new Date(nowMs);
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const todayStart = midnight + start * 60_000;
  if (start < end) {
    const todayEnd = midnight + end * 60_000;
    if (nowMs < todayStart) return todayStart;
    if (nowMs >= todayEnd) return todayStart + 24 * 3_600_000;
    return null;
  }
  return nowMs < todayStart ? todayStart : todayStart + 24 * 3_600_000;
}

function windowLabel(name, window) {
  if (!window) return name + '读不到';
  if (window.unlimited) return name + '不限量';
  if (window.remainingPercent === null) return name + (window.exhausted ? '已用尽' : '正常');
  return name + '剩余 ' + Math.round(window.remainingPercent) + '%' + (window.exhausted ? '（已用尽）' : '');
}

/**
 * 续跑判定：只看额度与队列，判断现在能不能续跑。
 * @param {{quota: any, config: any, tasks: any[], nowMs: number}} input
 */
export function evaluate({ quota, config, tasks, nowMs }) {
  const fiveHour = quota && quota.ok ? quota.primary?.fiveHour ?? null : null;
  const weekly = quota && quota.ok ? quota.primary?.weekly ?? null : null;
  const inWindow = inNightWindow(config.nightWindow, nowMs);
  const pending = Array.isArray(tasks) ? tasks.filter((task) => task && task.status === 'pending') : [];

  let resume;
  if (!quota || !quota.ok || !fiveHour) {
    resume = { state: 'blocked', reason: '读不到额度数据，无法判断 5 小时窗口', dueAtMs: null, runnable: [] };
  } else if (!inWindow) {
    resume = { state: 'blocked', reason: '当前不在夜间窗口内，不自动续跑', dueAtMs: null, runnable: [] };
  } else if (pending.length === 0) {
    resume = { state: 'idle', reason: '没有待续跑的任务', dueAtMs: null, runnable: [] };
  } else {
    const windowPassed = typeof fiveHour.endMs === 'number' && nowMs >= fiveHour.endMs;
    const threshold = config.resumeQuotaThresholdPercent;
    const remaining = fiveHour.remainingPercent;
    const enough = !fiveHour.exhausted && (remaining === null || remaining >= threshold);
    if (enough || windowPassed) {
      const runnable = pending.filter((task) => (task.nextAttemptMs ?? 0) <= nowMs && !isClaimFresh(task, nowMs));
      resume = {
        state: 'due',
        reason: windowPassed && !enough ? '5 小时窗口已到刷新时间' : '5 小时额度已恢复',
        dueAtMs: null,
        runnable,
      };
    } else {
      resume = {
        state: 'waiting',
        reason: fiveHour.exhausted
          ? '5 小时额度已用尽，等到窗口刷新后自动续跑'
          : `5 小时剩余 ${remaining.toFixed(2)}% 低于续跑阈值 ${threshold}%，等到窗口刷新`,
        dueAtMs: fiveHour.endMs ?? null,
        runnable: [],
      };
    }
  }

  let headline;
  if (!quota || !quota.ok) {
    headline = '读不到额度数据：' + (quota?.error ?? '未知原因');
  } else if (resume.state === 'due') {
    headline = '5 小时额度已恢复，可以续跑 ' + resume.runnable.length + ' 个任务';
  } else if (resume.state === 'waiting') {
    headline = '5 小时额度已用尽，等待窗口刷新后自动续跑';
  } else {
    headline = windowLabel('5 小时额度', fiveHour) + ' · ' + windowLabel('周额度', weekly);
  }

  return { resume, headline, inWindow };
}

/** 失败退避：60 秒起步，翻倍，顶部等于冷却总长。 */
export function resetBackoffMs(config, state) {
  const cooldownTotalMs = config.resetCooldownMinutes * 60_000;
  return Math.min(cooldownTotalMs, 60_000 * 2 ** Math.min(Number(state.resetFailures || 0), 8));
}

/**
 * 下一次探针：程序自己算出「什么时候值得再看一眼额度」，不依赖任何 Agent。
 * 事件时间优先，pollSeconds 只是兜底上限。
 * @param {{evaluation: any, config: any, tasks: any[], quota: any, state?: any, nowMs: number}} input
 * @returns {{atMs: number, reason: string}}
 */
export function nextProbe({ evaluation, config, tasks, quota, state = null, nowMs }) {
  const candidates = [];
  const push = (atMs, reason) => {
    if (typeof atMs === 'number' && Number.isFinite(atMs) && atMs > nowMs) candidates.push({ atMs, reason });
  };

  if (evaluation.resume.state === 'waiting') push(evaluation.resume.dueAtMs + PROBE_BUFFER_MS, '5 小时窗口刷新');
  if (!evaluation.inWindow) push(nextWindowStartMs(config.nightWindow, nowMs), '夜间窗口开始');
  if (Array.isArray(tasks)) {
    for (const task of tasks) {
      if (!task || (task.status !== 'pending' && task.status !== 'failed')) continue;
      push((task.nextAttemptMs ?? 0) + PROBE_BUFFER_MS, '续跑重试');
    }
  }
  const weekly = quota && quota.ok ? quota.primary?.weekly ?? null : null;
  if (weekly) push(weekly.endMs + PROBE_BUFFER_MS, '周窗口刷新');
  if (state) {
    if (state.lastResetMs != null) {
      push(Number(state.lastResetMs) + config.resetCooldownMinutes * 60_000 + PROBE_BUFFER_MS, '重置冷却结束');
    }
    if (state.lastResetAttemptMs != null && Number(state.resetFailures) > 0) {
      push(Number(state.lastResetAttemptMs) + resetBackoffMs(config, state) + PROBE_BUFFER_MS, '失败退避结束');
    }
    if (state.pendingReset?.createdAtMs != null) {
      push(Number(state.pendingReset.createdAtMs) + PENDING_TTL_MS + PROBE_BUFFER_MS, '待确认刷卡过期');
    }
  }

  const ceiling = { atMs: nowMs + config.pollSeconds * 1000, reason: '例行轮询' };
  if (candidates.length === 0) return ceiling;
  const soonest = candidates.reduce((a, b) => (a.atMs < b.atMs ? a : b));
  return soonest.atMs <= ceiling.atMs ? soonest : ceiling;
}

/**
 * 重置卡判定：要同时满足才建议刷卡；任何一条不满足都把原因写进 blockers，
 * 面板和 MCP 直接读得到。
 *
 * @param {object} input
 * @param {object} input.config        归一化后的配置
 * @param {object|null} input.quota    mmx 读到的额度（{ok, error, primary, fetchedAtMs}）
 * @param {object|null} input.snapshot 归一化后的账本快照（卡与赠送额度）
 * @param {number} input.nowMs
 * @param {object} input.state         持久化状态
 * @param {string[]} [input.configErrors] 配置本身非法时，不做任何动作
 */
export function decideReset({
  config,
  quota,
  snapshot,
  nowMs,
  state,
  configErrors = [],
  cardSyncError = null,
  autoAuthorized = false,
}) {
  const blockers = [];
  const warnings = [];
  /** 自动核销要两件事同时成立：配置选了 auto，而且人在面板上授权过。 */
  const autoMode = config.resetMode === 'auto' && autoAuthorized === true;
  const windowName = normalizeWindowName(config.resetWindow);
  const win = quota && quota.ok && quota.primary ? quota.primary[windowName] ?? null : null;
  const remaining = win ? win.remainingPercent : null;
  const card = snapshot ? pickCard(snapshot) : null;

  const cooldownTotalMs = config.resetCooldownMinutes * 60_000;
  let cooldownRemainingSeconds = 0;
  if (state.lastResetMs != null) {
    const elapsed = nowMs - Number(state.lastResetMs);
    if (elapsed < cooldownTotalMs) cooldownRemainingSeconds = Math.ceil((cooldownTotalMs - elapsed) / 1000);
  }

  let backoffRemainingSeconds = 0;
  if (state.lastResetAttemptMs != null && Number(state.resetFailures) > 0) {
    const backoffMs = resetBackoffMs(config, state);
    const elapsed = nowMs - Number(state.lastResetAttemptMs);
    if (elapsed < backoffMs) backoffRemainingSeconds = Math.ceil((backoffMs - elapsed) / 1000);
  }

  const ledgerAgeMinutes =
    snapshot && snapshot.updatedAtMs ? Math.max(0, (nowMs - snapshot.updatedAtMs) / 60_000) : null;
  const naturalResetInMinutes = win && win.endMs != null ? Math.round((win.endMs - nowMs) / 60_000) : null;

  const pendingFresh =
    state.pendingReset != null && nowMs - Number(state.pendingReset.createdAtMs || 0) < PENDING_TTL_MS;

  const base = {
    window: windowName,
    remainingPercent: remaining == null ? null : Number(remaining.toFixed(2)),
    thresholdPercent: config.resetThresholdPercent,
    card: card
      ? {
          cardId: card.cardId,
          expireTimeMs: card.expireTimeMs,
          sourceType: card.sourceType ?? '',
          outBizNo: card.outBizNo ?? '',
        }
      : null,
    usableCardCount: snapshot ? snapshot.usableCardCount : 0,
    cooldownRemainingSeconds,
    backoffRemainingSeconds,
    naturalResetInMinutes,
    ledgerAgeMinutes: ledgerAgeMinutes == null ? null : Number(ledgerAgeMinutes.toFixed(1)),
    requiresApproval: !autoMode,
  };

  const done = (shouldReset, reason) => ({ shouldReset, reason, blockers, warnings, ...base });

  if (configErrors.length > 0) {
    blockers.push('配置存在错误：' + configErrors.join('；'));
    return done(false, '配置非法，不做任何动作');
  }
  if (!config.resetCardEnabled) {
    blockers.push('重置卡总开关关闭');
    return done(false, '重置卡未启用');
  }
  if (!quota || !quota.ok) {
    blockers.push('读不到额度数据：' + (quota?.error ?? '未知原因'));
    return done(false, '读不到额度数据，保守不刷');
  }
  if (!win) {
    blockers.push(`额度读数里没有 ${windowName} 窗口`);
    return done(false, `缺少 ${windowName} 窗口数据`);
  }
  if (win.unlimited) {
    blockers.push(`${windowName} 窗口不限量`);
    return done(false, '窗口不限量，重置卡无意义');
  }
  if (remaining == null) {
    blockers.push('剩余额度不可知');
    return done(false, '剩余额度不可知，保守不刷');
  }
  if (remaining > config.resetThresholdPercent) {
    blockers.push(`剩余 ${remaining.toFixed(2)}% 高于阈值 ${config.resetThresholdPercent.toFixed(2)}%`);
    return done(false, '额度水位尚未达到重置阈值');
  }
  if (cardSyncError) {
    warnings.push('官方重置卡同步失败：' + cardSyncError);
  }
  if (!snapshot) {
    blockers.push('账本不可用');
    return done(false, '账本不可用，保守不刷');
  }
  if (snapshot.issues.length > 0) {
    blockers.push('账本数据不完整：' + snapshot.issues.join('；'));
    return done(false, '账本数据不完整，保守不刷');
  }
  if (state.resetPendingLedgerRefresh) {
    blockers.push('上次重置后还没有读到新的额度读数');
    return done(false, '等额度读数刷新后再考虑下一张卡');
  }
  if (naturalResetInMinutes != null && naturalResetInMinutes <= config.skipBeforeResetMinutes) {
    blockers.push(`距自然重置仅 ${naturalResetInMinutes} 分钟（阈值 ${config.skipBeforeResetMinutes}）`);
    return done(false, '马上自然重置，刷卡是浪费');
  }
  if (cooldownRemainingSeconds > 0) {
    blockers.push(`重置冷却中，还需 ${cooldownRemainingSeconds} 秒`);
    return done(false, '冷却未结束，跳过本轮');
  }
  if (backoffRemainingSeconds > 0) {
    blockers.push(`上次执行失败，退避中，还需 ${backoffRemainingSeconds} 秒`);
    return done(false, '失败退避中，跳过本轮');
  }
  if (Number(state.resetFailures) >= config.maxResetAttempts) {
    blockers.push(`已连续失败 ${state.resetFailures} 次，需要人工处理（在面板更新账本后重置计数）`);
    return done(false, '连续失败次数已达上限');
  }
  if (pendingFresh && autoMode) {
    blockers.push('已有一张待确认的刷卡尚未处理');
    return done(false, '存在未结算的待确认刷卡');
  }
  if (card == null) {
    blockers.push('没有可用重置卡（需同时具备 outBizNo 与 sourceType，且未核销、未过期）');
    return done(false, '无可用重置卡');
  }
  if (config.maxLedgerAgeMinutes > 0 && ledgerAgeMinutes != null && ledgerAgeMinutes > config.maxLedgerAgeMinutes) {
    blockers.push(`账本已 ${ledgerAgeMinutes} 分钟未更新（上限 ${config.maxLedgerAgeMinutes}）`);
    return done(false, '账本超龄，保守不刷');
  }
  if (ledgerAgeMinutes != null && ledgerAgeMinutes > 60) {
    warnings.push(`账本已 ${ledgerAgeMinutes} 分钟未更新，卡的状态可能过时`);
  }

  return done(
    true,
    `${windowName} 剩余 ${remaining.toFixed(2)}% ≤ 阈值 ${config.resetThresholdPercent.toFixed(2)}%，` +
      `冷却已过，可用卡 ${snapshot.usableCardCount} 张 → ` +
      (autoMode ? '自动核销一张重置卡' : '生成待确认刷卡'),
  );
}
