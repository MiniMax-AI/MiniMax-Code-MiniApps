// @ts-check

/**
 * 任务会话进度 —— 数据层，纯函数（不碰盘）。
 *
 * ⭐ 这个模块回答的问题：**「这一轮做到哪了」**。
 *
 * ⚠⚠ **为什么不是「已完成数 ÷ 总数」**：
 *   完成率只认「回来没回来」，中间那段（任务会话自己干了多少）它一个字都不说。
 *   而面板要看的恰恰是中间那段 ⇒ 单条任务必须有**自己的**进度百分比，
 *   轮的进度才是这些单条进度的汇总。
 *
 * ── 标定是怎么来的（不是拍脑袋写的常数）──────────────────────────
 *   样本：2026-11-25 真实跑过的 **74 个已完成任务会话**（全池 75 个，在飞 1 个）。
 *   方法：对每个已完成任务，取它**生命周期内**（派发 → 关闭）的相位时间线，
 *         算出「进入某一档时，已经走完了这条任务最终总时长的百分之多少」，
 *         再按档位汇总（每任务每档只取**首次**进入，避免反复读写把中位数拉偏）。
 *   复跑方式：`node 开发期脚本（不进包）`（只读脚本，会打印同一张表）。
 *
 * ── 标定表（2026-11-25 实测）───────────────────────────────────
 *   档位        n     进入时进度(中位)      离开时进度   停留时长     剩余时长
 *   queued      0    —（保守取 0%）          —           —           —
 *   reading    55    1.9%  [0.4% .. 5.9%]   10.9%       75s          1391s
 *   executing  72    1.2%  [0.5% .. 2.8%]    9.2%        99s          1204s
 *   writing    73    14.1% [6.3% .. 46.0%]  97.5%       585s         855s
 *   reporting  74    98.4% [96.4% .. 99.1%] 100%         19s          19s
 *   reviewing  74    98.9% [97.5% .. 99.5%] 100%         15s          15s
 *   done        0    100%（定义）            —           —           —
 *
 * ⚠⚠ **样本不足的档位退回保守值**：
 *   · queued —— n=0（实测 75/75 个任务会话的第一条助手行都带工具调用，
 *     不存在「醒了但没动手」的中间态）⇒ 保守取 0%；
 *   · done   —— 定义就是 100%；
 *   · 其余档位样本量都 ≥55，区间（IQR）见上表。
 *
 * ── 单条进度的算法 ──────────────────────────────────────────────
 *   p = 进入该档时的典型进度 + （离开该档时的典型进度 − 进入时）× 档内推进比
 *   档内推进比 = min(1, 该档已停留时长 ÷ 该档典型停留时长)
 *   ⇒ 任务在档内每多干一会儿，进度就往上走一点（细进度条会动）。
 *
 * @module miniapp/node/task-progress
 */

/**
 * 标定表：档位 → 典型进度点与时间量。
 *
 * ⚠️ **每个数字都带样本量**：n=0 的档位不参与推算（保守值）。
 * @type {Readonly<Record<string, {
 *   n: number,
 *   entryFrac: number,
 *   entryP25?: number,
 *   entryP75?: number,
 *   exitFrac: number,
 *   dwellMs: number,
 *   remainingMs: number,
 *   confidence: 'calibrated' | 'conservative',
 *   note: string,
 * }>>}
 */
export const PROGRESS_CALIBRATION = Object.freeze({
  queued: {
    n: 0,
    entryFrac: 0,
    exitFrac: 0,
    dwellMs: 0,
    remainingMs: 0,
    confidence: 'conservative',
    note: '无样本（实测不存在「醒了没动手」态）⇒ 保守 0%',
  },
  reading: {
    n: 55,
    entryFrac: 0.019,
    entryP25: 0.004,
    entryP75: 0.059,
    exitFrac: 0.109,
    dwellMs: 75000,
    remainingMs: 1391000,
    confidence: 'calibrated',
    note: '进入时已走完总时长 1.9%（IQR 0.4%..5.9%）',
  },
  executing: {
    n: 72,
    entryFrac: 0.012,
    entryP25: 0.005,
    entryP75: 0.028,
    exitFrac: 0.092,
    dwellMs: 99000,
    remainingMs: 1204000,
    confidence: 'calibrated',
    note: '进入时已走完总时长 1.2%（IQR 0.5%..2.8%）',
  },
  writing: {
    n: 73,
    entryFrac: 0.141,
    entryP25: 0.063,
    entryP75: 0.46,
    exitFrac: 0.975,
    dwellMs: 585000,
    remainingMs: 855000,
    confidence: 'calibrated',
    note: '进入时已走完总时长 14.1%（IQR 6.3%..46.0%）',
  },
  reporting: {
    n: 74,
    entryFrac: 0.984,
    entryP25: 0.964,
    entryP75: 0.991,
    exitFrac: 1,
    dwellMs: 19000,
    remainingMs: 19000,
    confidence: 'calibrated',
    note: '进入时已走完总时长 98.4%（IQR 96.4%..99.1%）',
  },
  reviewing: {
    n: 74,
    entryFrac: 0.989,
    entryP25: 0.975,
    entryP75: 0.995,
    exitFrac: 1,
    dwellMs: 15000,
    remainingMs: 15000,
    confidence: 'calibrated',
    note: '回报时刻已走完总时长 98.9%（IQR 97.5%..99.5%）',
  },
  done: {
    n: 0,
    entryFrac: 1,
    exitFrac: 1,
    dwellMs: 0,
    remainingMs: 0,
    confidence: 'conservative',
    note: '定义即 100%',
  },
});

/** 标定元信息（面板/文档据此说明数字的来历）。 */
export const CALIBRATION_META = Object.freeze({
  calibratedAt: 1764048000000,
  calibratedAtText: '2026-11-25',
  poolSize: 74,
  poolTotal: 75,
  source: 'bunny.sqlite 分配任务表 × 宿主 runtime-state.sqlite 任务会话消息流',
  script: 'tools/calibrate-task-progress.mjs',
  timezone: 'Asia/Shanghai',
});

/**
 * 一条任务会话自己的进度。
 *
 * @typedef {{
 *   progress: number,
 *   basis: string,
 *   inStageMs?: number,
 *   frac?: number,
 * }} TaskProgress
 */

/**
 * 相位 → 这条任务自己的进度百分比（0..100）。
 *
 * ⚠⚠ **读不到相位就返回 0%**（保守）：宁可显示 0%，不编中间值。
 * ⚠⚠ **没关闭的一律 ≤99%**：纪律与面板一致（未全部完成不显示 100.00%）。
 *
 * @param {any} phase phaseOf() 的结果
 * @param {number} [now]
 * @returns {TaskProgress}
 */
export function taskProgressOf(phase, now = Date.now()) {
  if (!phase || typeof phase !== 'object') return { progress: 0, basis: 'no-phase' };
  const stage = String(phase.stage ?? '');
  if (stage === 'done') return { progress: 100, basis: 'closed' };
  const cal = PROGRESS_CALIBRATION[stage];
  if (!cal || !cal.n) return { progress: 0, basis: 'conservative:' + stage };
  const since = Number(phase.since) || Number(phase.lastActivityAt) || now;
  const inStageMs = Math.max(0, now - since);
  const frac = cal.dwellMs > 0 ? Math.min(1, inStageMs / cal.dwellMs) : 1;
  const raw = cal.entryFrac + (cal.exitFrac - cal.entryFrac) * frac;
  // ⚠⚠ **封顶纪律**：没真关闭的任务一律不超过 99%
  //   （「整理回传」「待复核」这两档的离开点就是 100% ⇒ 不封顶会显示 100.00%），
  //   与面板既有口径一致：未全部完成不显示 100.00%。
  const progress = Math.max(0, Math.min(99, raw * 100));
  return { progress, basis: 'stage:' + stage, inStageMs, frac };
}

/**
 * 这条任务**估计还要花多久**（毫秒）。
 *
 * ⚠️ 口径：标定表里「从进入该档到最终完成」的剩余时长中位数，
 *   再减去它已经在这一档里待掉的时间 ⇒ 越待越少，不会越等越久。
 *
 * @param {any} phase
 * @param {number} [now]
 * @returns {number}
 */
export function taskRemainingMsOf(phase, now = Date.now()) {
  if (!phase || typeof phase !== 'object') return 0;
  const stage = String(phase.stage ?? '');
  if (stage === 'done') return 0;
  const cal = PROGRESS_CALIBRATION[stage];
  if (!cal || !cal.remainingMs) return 0;
  const since = Number(phase.since) || Number(phase.lastActivityAt) || now;
  return Math.max(0, cal.remainingMs - Math.max(0, now - since));
}

/**
 * 这条任务**已经用了多久**（毫秒；在飞任务按「现在」算）。
 *
 * @param {any} phase
 * @param {number} [now]
 * @returns {number}
 */
export function taskElapsedMsOf(phase, now = Date.now()) {
  if (!phase || typeof phase !== 'object') return 0;
  const dispatchedAt = Number(phase.dispatchedAt) || 0;
  if (phase.stage === 'done' || phase.stage === 'reviewing') {
    const fixed = Number(phase.elapsedMs) || 0;
    if (fixed > 0) return fixed;
    return dispatchedAt > 0 ? Math.max(0, Number(phase.since) - dispatchedAt) : 0;
  }
  if (dispatchedAt > 0 && now > dispatchedAt) return now - dispatchedAt;
  return Number(phase.elapsedMs) || 0;
}

/**
 * 这条任务的**权重**（毫秒）：它在这轮里大约占多少时间。
 *
 * ⚠️ 权重 = 已用时长 + 估计剩余时长 ⇒ 「长任务权重大」的依据。
 *   已完成的任务：剩余 0，权重就是它真实花掉的时间。
 *
 * @param {any} phase
 * @param {number} [now]
 * @returns {number}
 */
export function taskWeightMsOf(phase, now = Date.now()) {
  if (!phase || typeof phase !== 'object') return 0;
  return taskElapsedMsOf(phase, now) + taskRemainingMsOf(phase, now);
}

/**
 * 未全部完成时的封顶（与面板既有纪律一致：未全完成绝不显示 100.00%）。
 *
 * @param {number} value 0..100
 * @param {boolean} allDone
 * @returns {number}
 */
export function capProgress(value, allDone) {
  const raw = Number(value);
  if (!Number.isFinite(raw)) return 0;
  if (allDone) return 100;
  return Math.max(0, Math.min(99, Math.round(raw * 100) / 100));
}

/**
 * 一组工作项 → 这一轮的进度（两种汇总口径并列）。
 *
 * ⚠⚠ **两个口径的定义**：
 *   · equal    —— 等权平均：每条任务一票（每条任务会话的地位一样）。
 *   · weighted —— 剩余时间加权：按「这条任务还要占多少时间」加权
 *                 （长任务权重大；等价于 1 − 总剩余 ÷ 总估计工作量）。
 *   · completion —— 完成率（已完成数 ÷ 总数）—— **保留的并列口径**，不替换。
 *
 * @param {any[]} items 工作项（要带 phase 与 status；progress / weightMs 有就用它们）
 * @param {number} [now]
 * @returns {{
 *   total: number, done: number, active: number, pending: number,
 *   equal: number, weighted: number, completion: number,
 *   estimatedTotalMs: number, remainingMs: number,
 * }}
 */
export function roundProgressOf(items, now = Date.now()) {
  const list = (Array.isArray(items) ? items : []).filter(Boolean);
  const total = list.length;
  let done = 0;
  let active = 0;
  let pending = 0;
  let equalSum = 0;
  let weightSum = 0;
  let weightedSum = 0;
  let remainingSum = 0;
  for (const item of list) {
    const status = String((item && item.status) ?? '');
    if (status === 'completed') done += 1;
    else if (status === 'in_progress') active += 1;
    else pending += 1;
    const phase = (item && item.phase) || null;
    // ⚠⚠ **优先用工项里已经算好的值**（progress / weightMs）——
    //   它们与面板显示的同源同刻；只有没有时才回退去相位现算（不重复算、也不会差一拍）。
    const rawProgress = Number(item && item.progress);
    const progress = Number.isFinite(rawProgress)
      ? Math.max(0, Math.min(100, rawProgress))
      : taskProgressOf(phase, now).progress;
    const rawWeight = Number(item && item.weightMs);
    const weight = Number.isFinite(rawWeight) && rawWeight > 0
      ? rawWeight
      : taskWeightMsOf(phase, now);
    const elapsed = taskElapsedMsOf(phase, now);
    equalSum += progress;
    weightSum += weight;
    weightedSum += progress * weight;
    remainingSum += Math.max(0, weight - elapsed);
  }
  const equal = total > 0 ? equalSum / total : 0;
  const weighted = weightSum > 0 ? weightedSum / weightSum : equal;
  const completion = total > 0 ? (done / total) * 100 : 0;
  const allDone = total > 0 && done >= total;
  return {
    total,
    done,
    active,
    pending,
    equal: capProgress(equal, allDone),
    weighted: capProgress(weighted, allDone),
    completion: capProgress(completion, allDone),
    estimatedTotalMs: weightSum,
    remainingMs: remainingSum,
  };
}
