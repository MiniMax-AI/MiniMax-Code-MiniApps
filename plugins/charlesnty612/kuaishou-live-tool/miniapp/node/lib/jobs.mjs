// 长驻任务的生命周期契约：纯计算，不发请求、不碰磁盘、不看真实时钟。
//
// 为什么单独一层：本应用的进程随窗口存活，进程一退，内存里的「运行中」就只是一句
// 空话。若每个业务各写一套状态判断，必然出现两种最坏情况——
//   1) 界面显示「运行中」，实际早已没有下一拍（幽灵运行态）；
//   2) 进程重启后要么从头再来，要么把半截进度当成完整记录继续写。
//
// 所以这里把「启动 / 暂停 / 恢复 / 停止 / 异常退出」定成唯一口径，业务只负责三件事：
//   - 可持久化的游标（从哪继续）；
//   - 一次只读对账（恢复前先读平台真实状态）；
//   - 一拍的具体动作。
// 后续的采集、批量换车、备货等长驻任务只注册新的 kind，复用同一套状态与收口，
// 不再各自发明一套「暂停」。

/** 任务状态。异常退出不是第五种状态，而是「暂停 + process_exit 原因」。 */
export const JOB_STATUS = Object.freeze({
  IDLE: 'idle',        // 还没有开始过（仅存在于内存契约，不落盘）
  RUNNING: 'running',  // 有下一拍
  PAUSED: 'paused',    // 明确停下，且可恢复
  STOPPED: 'stopped',  // 结束，不再恢复
});

export const STATUS_TEXT = Object.freeze({
  [JOB_STATUS.IDLE]: '未开始',
  [JOB_STATUS.RUNNING]: '运行中',
  [JOB_STATUS.PAUSED]: '已暂停',
  [JOB_STATUS.STOPPED]: '已停止',
});

/**
 * 暂停原因：界面必须显示「为什么停」，否则用户无法判断该等、该修、还是该重开。
 *
 *   window_closed    窗口关闭 / 页面卸载（进程可能随后被回收）
 *   user             用户手动暂停
 *   account_offline  账号登录态失效，停线
 *   process_exit     进程异常退出，来不及优雅暂停（启动对账判定）
 *   reconcile        恢复前只读对账没通过（读不到平台状态 / 直播间已变）
 *   rate_limit       被平台限频到必须停（业务侧判定）
 */
export const JOB_PAUSE_REASON = Object.freeze({
  WINDOW: 'window_closed',
  USER: 'user',
  ACCOUNT_OFFLINE: 'account_offline',
  PROCESS_EXIT: 'process_exit',
  RECONCILE: 'reconcile',
  RATE_LIMIT: 'rate_limit',
});

export const PAUSE_REASON_TEXT = Object.freeze({
  [JOB_PAUSE_REASON.WINDOW]: '窗口已关闭（重新打开后可从断点继续）',
  [JOB_PAUSE_REASON.USER]: '用户手动暂停',
  [JOB_PAUSE_REASON.ACCOUNT_OFFLINE]: '账号登录态失效，任务已停线',
  [JOB_PAUSE_REASON.PROCESS_EXIT]: '进程已退出（上次未及优雅暂停，可从断点继续）',
  [JOB_PAUSE_REASON.RECONCILE]: '恢复前对账未通过（未做任何写入）',
  [JOB_PAUSE_REASON.RATE_LIMIT]: '被平台限频，已暂停等待',
});

/**
 * 任务种类注册表。新增一种长驻任务 = 在这里加一条 + 实现它的 start/pause/resume/stop
 * 与「恢复前只读对账」。windowBound 表示「随窗口暂停」是不是它的默认语义。
 *
 * 目前只登记已经实现的一种。后续的采集、批量换车、备货在各自落地时登记，不预先造空壳，
 * 避免界面上出现一排永远「未开始」的假任务。
 */
export const JOB_KINDS = Object.freeze({
  rotation: Object.freeze({
    kind: 'rotation',
    label: '讲解轮换',
    windowBound: true,
    // 游标字段说明：队列顺序由本地维护，idx 是「下一拍要讲的位置」。
    cursorFields: ['queue', 'idx', 'lastItemId', 'round', 'explained', 'failed', 'liveStreamId'],
  }),
  // 自动采集：游标是「关键词 → 筛选组」的两级位置 + 本词的持续起点。
  // 存整份 plan 而不是只存下标，是因为恢复时本地关键词库可能已经被改过，
  // 只有把「上次到底按哪份组序列在跑」一起存下来，才能判断要不要重建。
  collection: Object.freeze({
    kind: 'collection',
    label: '自动采集',
    windowBound: true,
    cursorFields: ['plan', 'planIdx', 'groupIdx', 'round', 'targetStartedAt', 'stats'],
  }),
  // 自动补上架：游标是「还剩多少件待上架」与已完成计数。
  // 它没有顺序性，恢复时按当前积压重新选行，所以只存计数与最近的进度。
  backlog: Object.freeze({
    kind: 'backlog',
    label: '自动补上架',
    windowBound: true,
    cursorFields: ['pendingCount', 'done', 'failed', 'manual', 'awaitingConfirm'],
  }),
  // 整批换车：两个游标（下车走到哪、上车走到哪）+ 整份计划 + 车上快照。
  // 计划必须整份存：恢复时要用它算「剩余」，而本地的「剩余」才是用户看到的进度。
  // 标 windowBound=false：它是有明确终点的批处理，窗口关掉时应该停在原地等用户回来，
  // 但不需要像讲解那样「随时可继续」——暂停后由用户显式点「继续」，恢复前先对账。
  rebatch: Object.freeze({
    kind: 'rebatch',
    label: '整批换车',
    windowBound: true,
    cursorFields: [
      'plan', 'evictCursor', 'addCursor', 'cur', 'evicted', 'added', 'failed',
      'step', 'phase', 'stopReason', 'liveStreamId',
    ],
  }),
  // 备货：游标是「本批要备几件 / 已备几件」+ 当前关键词与翻页位置。
  // 关键词显式存在游标里（不再像桌面版那样读另一个页面写的共享状态）。
  stock: Object.freeze({
    kind: 'stock',
    label: '备货',
    windowBound: true,
    cursorFields: ['keyword', 'need', 'shelved', 'skipped', 'failed', 'pageNo', 'pcursor', 'seen'],
  }),
  // 定时场控：游标是「发到哪一条 / 第几轮 / 累计成功失败」。
  // 暂停后从 idx 继续；异常退出转 process_exit，不自动恢复，由用户显式点继续。
  field_control: Object.freeze({
    kind: 'field_control',
    label: '定时场控',
    windowBound: true,
    cursorFields: ['msgs', 'idx', 'round', 'sent', 'failed', 'lastState', 'liveStreamId'],
  }),
  // 弹幕监听：游标是「已见弹幕数 / 连续空轮 / 自身过滤数」。监听按 commentId 去重，
  // 恢复时重新从平台拉最新一页即可，不依赖本地历史；异常退出转 process_exit 不自动恢复。
  danmaku: Object.freeze({
    kind: 'danmaku',
    label: '弹幕监听',
    windowBound: true,
    cursorFields: ['seenCount', 'streak', 'selfSkipped', 'newCount', 'liveStreamId'],
  }),
});

export const jobKindMeta = (kind) => JOB_KINDS[String(kind)] || null;

/** 一条游标的可读摘要：界面据此回答「恢复后从哪继续」。没有可用进度时返回空串。 */
export function cursorSummary(cursor) {
  if (!cursor || typeof cursor !== 'object') return '';
  const queue = Array.isArray(cursor.queue) ? cursor.queue : [];
  if (queue.length) {
    const len = queue.length;
    const idx = Number.isSafeInteger(Number(cursor.idx)) ? Math.min(Math.max(Number(cursor.idx), 0), len - 1) : 0;
    const done = Math.min(Math.max(Number(cursor.idx) || 0, 0), len);
    return '从第 ' + (idx + 1) + ' 个继续（共 ' + len + ' 个，本轮已推进 ' + done + ' 个）';
  }
  // 采集：两级位置（关键词 → 筛选组），说清「从哪个词的第几组」比只说「第 N 步」有用。
  const plan = Array.isArray(cursor.plan) ? cursor.plan : [];
  if (plan.length) {
    const pi = Number.isSafeInteger(Number(cursor.planIdx))
      ? Math.min(Math.max(Number(cursor.planIdx), 0), plan.length - 1) : 0;
    const target = plan[pi] && typeof plan[pi] === 'object' ? plan[pi] : {};
    const keyword = String(target.keyword || '');
    const groups = Array.isArray(target.groups) ? target.groups : [];
    const glen = Math.max(1, groups.length);
    const gi = Number.isSafeInteger(Number(cursor.groupIdx))
      ? Math.min(Math.max(Number(cursor.groupIdx), 0), glen - 1) : 0;
    const round = Math.max(0, Number(cursor.round) || 0);
    const accepted = Math.max(0, Number(cursor.stats && cursor.stats.accepted) || 0);
    return '从「' + keyword + '」的第 ' + (gi + 1) + '/' + glen + ' 组继续（第 ' + (round + 1)
      + ' 轮，已入库 ' + accepted + ' 条）';
  }
  // 整批换车：两个游标都要说清（下车走到哪、上车走到哪），并给「停在第几件 / 剩余」。
  if (cursor.plan && typeof cursor.plan === 'object'
    && (Array.isArray(cursor.plan.evict) || Array.isArray(cursor.plan.add))) {
    const evict = Array.isArray(cursor.plan.evict) ? cursor.plan.evict.length : 0;
    const add = Array.isArray(cursor.plan.add) ? cursor.plan.add.length : 0;
    const evicted = Array.isArray(cursor.evicted) ? cursor.evicted.length : 0;
    const added = Array.isArray(cursor.added) ? cursor.added.length : 0;
    const failed = Array.isArray(cursor.failed) ? cursor.failed.length : 0;
    const total = evict + add;
    const processed = evicted + added + failed;
    const remaining = Math.max(0, total - processed);
    if (!total) return '本批计划为空（没有可换的商品）';
    if (!remaining) return '整批换车完成：下车 ' + evicted + ' 件 / 上车 ' + added + ' 件';
    return '停在计划第 ' + (processed + 1) + ' 件（共 ' + total + ' 件），剩余 ' + remaining
      + ' 件；已下车 ' + evicted + ' / 已上车 ' + added
      + (failed ? '，失败 ' + failed : '');
  }
  // 备货：说「已上货架几件、还差几件」，以及当前关键词（换个词就是另一条线）。
  if (cursor.need !== undefined && cursor.shelved !== undefined) {
    const need = Math.max(0, Number(cursor.need) || 0);
    const shelved = Math.max(0, Number(cursor.shelved) || 0);
    const keyword = String(cursor.keyword || '');
    const where = keyword ? '（关键词「' + keyword + '」）' : '';
    if (!need) return '本批没有设定备货件数';
    if (shelved >= need) return '本批已备够 ' + shelved + '/' + need + ' 件' + where;
    return '已上货架 ' + shelved + '/' + need + ' 件，还差 ' + (need - shelved) + ' 件' + where;
  }
  // 补上架：没有顺序，只能说「还剩多少」。
  if (cursor.pendingCount !== undefined && cursor.pendingCount !== null) {
    const pending = Math.max(0, Number(cursor.pendingCount) || 0);
    if (!pending) return '积压已清空（已上架 ' + (Math.max(0, Number(cursor.done) || 0)) + ' 件）';
    return '还剩 ' + pending + ' 件待上架（已上架 ' + (Math.max(0, Number(cursor.done) || 0)) + ' 件）';
  }
  return '';
}

const num = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

const copyCursor = (cursor) => (cursor && typeof cursor === 'object' ? JSON.parse(JSON.stringify(cursor)) : {});

/**
 * 创建一条任务的生命周期状态机（无 IO）。
 *
 * 所有非法迁移一律返回 false 且不改状态：调用方据此给出「当前状态是 X，不能 Y」的
 * 可读错误，而不是把状态悄悄改坏。
 */
export function createJob({
  kind = 'rotation', accountId = '', windowBound = null, now = () => Date.now(),
} = {}) {
  const meta = jobKindMeta(kind);
  const st = {
    kind: String(kind),
    accountId: String(accountId ?? ''),
    status: JOB_STATUS.IDLE,
    windowBound: windowBound === null ? Boolean(meta?.windowBound ?? true) : Boolean(windowBound),
    pauseReason: '',
    message: '',
    cursor: {},
    startedAt: 0,
    updatedAt: now(),
    resumedAt: 0,
    stoppedAt: 0,
    owner: '',
    beatAt: 0,
  };

  const touch = () => { st.updatedAt = now(); };

  return {
    get kind() { return st.kind; },
    get accountId() { return st.accountId; },
    get status() { return st.status; },
    get windowBound() { return st.windowBound; },
    get pauseReason() { return st.pauseReason; },
    get cursor() { return copyCursor(st.cursor); },

    /** 启动：只允许从「未开始 / 已停止」进入。已暂停请走 resume。 */
    start({ at = null } = {}) {
      if (st.status !== JOB_STATUS.IDLE && st.status !== JOB_STATUS.STOPPED) return false;
      st.status = JOB_STATUS.RUNNING;
      st.startedAt = st.startedAt || (at === null ? now() : at);
      st.pauseReason = '';
      st.message = '';
      st.resumedAt = 0;
      st.stoppedAt = 0;
      st.owner = '';
      touch();
      return true;
    },

    /** 暂停：只有运行中能暂停。原因必须给，界面不允许显示「已暂停」却说不出为什么。 */
    pause({ reason = JOB_PAUSE_REASON.USER, message = '' } = {}) {
      if (st.status !== JOB_STATUS.RUNNING) return false;
      st.status = JOB_STATUS.PAUSED;
      st.pauseReason = String(reason);
      st.message = String(message || '');
      touch();
      return true;
    },

    /** 恢复：只有暂停中能恢复；恢复动作本身不在这里做对账，由业务层先行。 */
    resume({ at = null } = {}) {
      if (st.status !== JOB_STATUS.PAUSED) return false;
      st.status = JOB_STATUS.RUNNING;
      st.pauseReason = '';
      st.message = '';
      st.resumedAt = at === null ? now() : at;
      st.owner = '';
      touch();
      return true;
    },

    /** 停止：从运行中或暂停中都能停。停止后不再恢复，但保留游标供查看。 */
    stop({ message = '' } = {}) {
      if (st.status === JOB_STATUS.STOPPED) return true;
      if (st.status === JOB_STATUS.IDLE) return false;
      st.status = JOB_STATUS.STOPPED;
      st.pauseReason = '';
      st.message = String(message || '');
      st.stoppedAt = now();
      touch();
      return true;
    },

    /**
     * 异常退出收口：进程没了，但记录还是「运行中」。这不是运行中，必须转成
     * 「已暂停 + process_exit」，否则重开界面看到的是一个永远不动却显示在跑的幽灵。
     */
    markExited({ message = '进程已退出，任务已暂停' } = {}) {
      if (st.status !== JOB_STATUS.RUNNING) return false;
      st.status = JOB_STATUS.PAUSED;
      st.pauseReason = JOB_PAUSE_REASON.PROCESS_EXIT;
      st.message = String(message);
      touch();
      return true;
    },

    /** 游标：整体替换（业务每拍算一份完整游标，避免半更新）。 */
    setCursor(cursor) {
      st.cursor = copyCursor(cursor);
      touch();
      return st.cursor;
    },

    setOwner(owner) {
      st.owner = String(owner || '');
      st.beatAt = now();
      touch();
      return st.owner;
    },

    setMessage(message) {
      st.message = String(message || '');
      touch();
      return st.message;
    },

    /** 状态快照（界面唯一来源）：与 jobViewOf 同一份口径，不另写一套文案。 */
    view() { return jobViewOf(st); },

    /** 序列化（落盘用）：只存事实字段，不存派生文案。 */
    toRecord() {
      return {
        v: 1,
        kind: st.kind,
        accountId: st.accountId,
        status: st.status,
        windowBound: st.windowBound,
        pauseReason: st.pauseReason,
        message: st.message,
        cursor: copyCursor(st.cursor),
        startedAt: st.startedAt,
        updatedAt: st.updatedAt,
        resumedAt: st.resumedAt,
        stoppedAt: st.stoppedAt,
        owner: st.owner,
        beatAt: st.beatAt,
      };
    },
  };
}

// P2-6/P2-7/P2-8 统一终态守卫（纯函数）：五个长驻服务共用这一套语义，
// 避免在 services/ 之间互相 import。entryStatus / viewStatus 均为 JOB_STATUS 的字符串值。
/**
 * 暂停判定：STOPPED 是不可逆终态（reject，严禁写 PAUSED）；PAUSED 幂等（idempotent）；
 * 仅 RUNNING 可推进（proceed）；两边都无状态也 reject。
 */
export function pauseVerdict(entryStatus, viewStatus) {
  if (entryStatus === JOB_STATUS.STOPPED || viewStatus === JOB_STATUS.STOPPED) return 'reject';
  const s = entryStatus || viewStatus;
  if (!s) return 'reject';
  if (s === JOB_STATUS.PAUSED) return 'idempotent';
  // P1-18：只有 RUNNING 可推进；IDLE 等其它合法态一律拒绝（原先会放行）。
  return s === JOB_STATUS.RUNNING ? 'proceed' : 'reject';
}

/** 无内存 entry 时的停止判定：仅「台账存在且非 STOPPED」可收口成终态（重启后的 PAUSED 要能停）。 */
export function canStopWithoutEntry(view) {
  return Boolean(view) && view.status !== JOB_STATUS.STOPPED;
}

/** 一条记录 -> 界面视图（与状态机 view() 同形，字段口径只有这一份）。 */
export function jobViewOf(record) {
  const rec = record && typeof record === 'object' ? record : {};
  const meta = jobKindMeta(rec.kind);
  const status = rec.status || JOB_STATUS.PAUSED;
  const cursor = copyCursor(rec.cursor);
  const summary = cursorSummary(cursor);
  const paused = status === JOB_STATUS.PAUSED;
  return {
    kind: String(rec.kind || ''),
    kindLabel: meta?.label || String(rec.kind || ''),
    accountId: String(rec.accountId ?? ''),
    status,
    statusText: STATUS_TEXT[status] || status,
    running: status === JOB_STATUS.RUNNING,
    paused,
    windowBound: rec.windowBound === undefined ? Boolean(meta?.windowBound ?? true) : Boolean(rec.windowBound),
    pauseReason: String(rec.pauseReason || ''),
    pauseReasonText: rec.pauseReason ? (PAUSE_REASON_TEXT[rec.pauseReason] || String(rec.pauseReason)) : '',
    message: String(rec.message || ''),
    cursor,
    queueLength: Array.isArray(cursor.queue) ? cursor.queue.length : 0,
    // 采集 / 补上架各自的进度字段：界面不需要知道它们属于哪种任务，照字段画即可。
    groupCount: Array.isArray(cursor.plan) && cursor.plan[Number(cursor.planIdx) || 0]
      ? (Array.isArray(cursor.plan[Number(cursor.planIdx) || 0].groups) ? cursor.plan[Number(cursor.planIdx) || 0].groups.length : 0)
      : 0,
    targetKeyword: Array.isArray(cursor.plan) && cursor.plan[Number(cursor.planIdx) || 0]
      ? String(cursor.plan[Number(cursor.planIdx) || 0].keyword || '') : '',
    pendingCount: cursor.pendingCount === undefined ? null : num(cursor.pendingCount, 0),
    index: num(cursor.idx, 0),
    round: num(cursor.round, 0),
    explained: num(cursor.explained, 0),
    failed: num(cursor.failed, 0),
    resumeHint: paused ? (summary || '没有可恢复的进度') : '',
    cursorSummary: summary,
    startedAt: num(rec.startedAt, 0),
    updatedAt: num(rec.updatedAt, 0),
    resumedAt: num(rec.resumedAt, 0),
    stoppedAt: num(rec.stoppedAt, 0),
    owner: String(rec.owner || ''),
  };
}

/**
 * 启动对账：把「上次进程留下的运行中」判定为异常退出。
 *
 * 判据只有一条——记录里的 owner 不是当前运行实例。同一实例内重复 load 不会误伤自己，
 * 也不能靠时间窗口猜（时钟不可信）。
 */
export function recoverRunningRecord(record, { runtimeId = '', now = () => Date.now() } = {}) {
  if (!record || record.status !== JOB_STATUS.RUNNING) return { record, changed: false };
  if (String(record.owner || '') && String(record.owner) === String(runtimeId)) {
    return { record, changed: false };
  }
  const at = now();
  return {
    record: {
      ...record,
      status: JOB_STATUS.PAUSED,
      pauseReason: JOB_PAUSE_REASON.PROCESS_EXIT,
      message: '上次进程退出时任务仍在运行，已暂停；重新开始前会先读平台真实状态对账',
      updatedAt: at,
      beatAt: 0,
      owner: '',
    },
    changed: true,
  };
}
