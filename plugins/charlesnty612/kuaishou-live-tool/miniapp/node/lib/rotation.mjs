// 讲解轮换的状态机：纯计算，不发请求、不碰磁盘、不看时钟。
//
// 这一层单独存在，是因为轮换里最容易出错的四件事都是**判定**，而不是请求：
//
//   1) 队列顺序不能采信平台返回的车序。平台会把「正在讲解的商品」顶到第 1 位，
//      于是每轮读回来的顺序都在变；如果拿它当队列，游标每轮都被打回开头，
//      实际永远只讲前几个。所以顺序由本地维护：仍在车上的旧商品按本地那份顺序
//      保留，新上车的追加到队尾。与既有口径一致。
//   2) 一轮里每个商品只讲一次；讲完一轮重新开轮（从头开始），不会停在最后一个。
//   3) 出单才升级为固定，且**读不到成交不算出单**。「0 件」是确凿结论，
//      「读不到」是数据缺口；把两者混在一起就会把整车误升级或误清。
//   4) 平台对讲解有频率上限（操作过于频繁）。撞上就按指数退避，但退避必须有
//      上限，否则一次误判会把整场直播挂在那里；连撞多次则暂停轮换，把决定权
//      交回用户，而不是继续硬撞。

/** 讲解曝光窗口（毫秒）：每件商品讲满这么久再切下一个。沿用既有默认值。 */
export const EXPLAIN_HOLD_MS = 15000;

/** 退避上限（毫秒）：单次等待绝不超过它，避免「看起来在跑其实卡死」。 */
export const EXPLAIN_BACKOFF_MAX_MS = 60000;

/** 连续多少次「操作过于频繁」就停下轮换，交给用户判断。 */
export const EXPLAIN_TOO_FAST_LIMIT = 4;

/** 轮换的四个状态。 */
export const ROTATION_STATUS = Object.freeze({
  IDLE: 'idle',
  RUNNING: 'running',
  PAUSED: 'paused',
  STOPPED: 'stopped',
});

/** 停止原因分类：界面据此决定给什么引导，而不是一律「出错了」。 */
export const STOP_REASON = Object.freeze({
  MANUAL: 'manual',            // 用户点的停止
  NO_LIVE: 'no_live',          // 直播流没了 / 换场
  CART_UNREADABLE: 'cart_unreadable', // 读车失败，无法确定车上有什么
  EMPTY_CART: 'empty_cart',    // 车上已经没有任何可讲商品
  TOO_FAST: 'too_fast',        // 连续被平台判为操作过于频繁
  SESSION_INVALID: 'session_invalid',
  ERROR: 'error',
});

/** 归一化 ID 列表：只认正整数，保序去重。解析不出来的直接丢掉（不猜）。 */
export function normalizeIdList(raw) {
  const out = [];
  const seen = new Set();
  for (const v of Array.isArray(raw) ? raw : []) {
    const n = typeof v === 'number' ? v : Number(String(v ?? '').trim());
    if (!Number.isSafeInteger(n) || n <= 0) continue;
    if (seen.has(n)) continue;
    seen.add(n);
    out.push(n);
  }
  return out;
}

const sameSet = (arr, set) => {
  if (arr.length !== set.size) return false;
  for (const x of arr) if (!set.has(x)) return false;
  return true;
};

/**
 * 构建本轮讲解队列与起始游标。
 *
 * 入参：
 *   prevQueue  上一轮的队列（本地维护的那份顺序）
 *   curIds     平台当前车上商品（顺序不可信，只当集合用）
 *   lastCid    上一拍讲完的商品（锚点）
 *   prevIdx    上一轮的游标
 *   fixedIds   固定区（只影响「是否常驻」与展示，不向队列补成员）
 *
 * 返回 { queue, idx, note, reason }：
 *   note   给用户看的一行说明（续讲 / 换轮），没有可说的就是 null
 *   reason 'empty' 表示车上没有可讲商品
 *
 * 固定商品与本地标记**不会**往队列里补成员：平台只会讲解「在车上」的商品，
 * 把不在车上的固定商品塞进队列，只会换来一次注定失败的请求。固定区的作用是
 * 「这轮结束后不被换下」，那件事发生在结算口径里（见 planSettlement）。
 */
export function buildExplainQueue({
  prevQueue = [], curIds = [], lastCid = null, prevIdx = 0,
} = {}) {
  const cur = normalizeIdList(curIds);
  const prev = normalizeIdList(prevQueue);
  const curSet = new Set(cur);
  const alive = prev.filter((c) => curSet.has(c));
  const aliveSet = new Set(alive);
  const queue = alive.concat(cur.filter((c) => !aliveSet.has(c)));
  if (!queue.length) {
    return { queue, idx: 0, note: null, reason: 'empty' };
  }
  const anchor = Number.isSafeInteger(Number(lastCid)) && Number(lastCid) > 0 ? Number(lastCid) : null;
  if (anchor !== null && queue.includes(anchor)) {
    const next = queue.indexOf(anchor) + 1;
    if (next < queue.length) {
      return {
        queue, idx: next, reason: 'ok',
        note: '续讲：上轮讲到 ' + anchor + '，本轮从第 ' + (next + 1) + ' 个接上（共 ' + queue.length + ' 个）',
      };
    }
    return {
      queue, idx: 0, reason: 'new_round',
      note: '换轮：上轮已讲到队尾（' + queue.length + ' 个整批讲完），本轮从头开始',
    };
  }
  if (prev.length && sameSet(prev, curSet)) {
    const idx = Number(prevIdx);
    if (Number.isSafeInteger(idx) && idx >= 0 && idx < queue.length) {
      return { queue, idx, reason: 'ok', note: null };
    }
    return {
      queue, idx: 0, reason: 'new_round',
      note: '换轮：上一轮已讲完 ' + queue.length + ' 个，本轮从头开始',
    };
  }
  if (prev.length) {
    return {
      queue, idx: 0, reason: 'cart_changed',
      note: '换轮：车上商品已变（上轮 ' + prev.length + ' 个 → 本轮 ' + queue.length + ' 个），本轮从头开始',
    };
  }
  return { queue, idx: 0, reason: 'start', note: '本轮队列 ' + queue.length + ' 个，从第 1 个开始' };
}

/**
 * 两次讲解之间的等待时长。
 *
 *   streak = 0  → 正常曝光窗口 holdMs
 *   streak > 0  → 按 2 的幂退避，但**封顶 capMs**
 *
 * 为什么要有上限：退避的目的是「别硬撞限流」，不是「停摆」。无上限的指数退避在
 * 连撞几次之后会把间隔推到几十分钟，界面上看起来还在跑、实际整场不会再讲一件。
 */
export function explainBackoffMs({
  streak = 0, holdMs = EXPLAIN_HOLD_MS, capMs = EXPLAIN_BACKOFF_MAX_MS,
} = {}) {
  const base = Math.max(0, Number(holdMs) || 0);
  const cap = Math.max(base, Number(capMs) || 0);
  const s = Math.max(0, Math.floor(Number(streak) || 0));
  if (s === 0) return base;
  const grown = base * Math.pow(2, Math.min(s, 8));
  return Math.min(cap, Math.max(base, grown));
}

/**
 * 轮换状态机。无 IO：调用方负责发请求、排定时器、写日志。
 *
 * 刻意把「推进游标」与「发请求」分开，是为了让「一轮每品只讲一次」这类断言
 * 不依赖任何替身的调用顺序——直接看游标与队列就够了。
 */
export function createRotation({
  now = () => Date.now(), holdMs = EXPLAIN_HOLD_MS,
  capMs = EXPLAIN_BACKOFF_MAX_MS, tooFastLimit = EXPLAIN_TOO_FAST_LIMIT,
} = {}) {
  const st = {
    status: ROTATION_STATUS.IDLE,
    roundNo: 0,
    queue: [],
    idx: 0,
    currentId: null,
    lastCid: null,
    note: '',
    reason: '',
    stopKind: '',
    liveStreamId: null,
    startedAt: 0,
    updatedAt: now(),
    explained: 0,
    roundExplained: 0,
    failed: 0,
    tooFastStreak: 0,
    tooFastTotal: 0,
    waitMs: 0,
    pinned: [],       // 本场因出单升级为固定的商品（展示用）
    upgraded: 0,      // 累计升级成功的件数
    ticks: 0,
  };
  const settle = () => { st.updatedAt = now(); };

  return {
    get status() { return st.status; },
    get liveStreamId() { return st.liveStreamId; },
    get holdMs() { return Math.max(0, Number(holdMs) || 0); },

    /** 记下本场的直播间 ID（换场必须停，见调用方）。 */
    attachLive(liveStreamId) {
      const id = Number(liveStreamId);
      st.liveStreamId = Number.isSafeInteger(id) && id > 0 ? id : null;
      settle();
      return st.liveStreamId;
    },

    /** 开一轮：重算队列与游标。roundNo 只在「真的开了一轮」时自增。 */
    beginRound({ curIds = [], lastCid = st.lastCid } = {}) {
      const built = buildExplainQueue({
        prevQueue: st.queue, curIds, lastCid, prevIdx: st.idx,
      });
      st.queue = built.queue;
      st.idx = built.idx;
      st.roundNo += 1;
      st.roundExplained = 0;
      st.note = built.note || '';
      st.reason = built.reason;
      st.currentId = null;
      st.ticks += 1;
      settle();
      return { ...built, roundNo: st.roundNo };
    },

    /**
     * 从持久化游标恢复（进程重启后「接着跑」，而不是从头再来）。
     *
     * 只接受能对上的队列：队列为空时返回 null，由调用方决定重新开轮。
     * idx 会被夹在本轮范围内——夹紧而不是报错，是因为「越界一点点」比「整轮重来」
     * 更符合用户预期；真正越界（队列已换）应走对账重建，不该进到这里。
     */
    restore({ queue = [], idx = 0, lastItemId = null, round = 0, explained = 0, failed = 0 } = {}) {
      const restored = normalizeIdList(queue);
      if (!restored.length) return null;
      const at = Number(idx);
      st.queue = restored;
      st.idx = Number.isSafeInteger(at) ? Math.min(Math.max(at, 0), restored.length - 1) : 0;
      const anchor = Number(lastItemId);
      st.lastCid = Number.isSafeInteger(anchor) && anchor > 0 && restored.includes(anchor) ? anchor : null;
      st.roundNo = Math.max(0, Number(round) || 0);
      st.explained = Math.max(0, Number(explained) || 0);
      st.failed = Math.max(0, Number(failed) || 0);
      st.roundExplained = 0;
      st.currentId = null;
      st.note = '已从上次的断点恢复：第 ' + (st.idx + 1) + ' 个（共 ' + st.queue.length + ' 个）';
      st.reason = 'restored';
      settle();
      return { queue: st.queue.slice(), idx: st.idx };
    },

    /** 游标快照（唯一需要落盘的字段）：整体替换写，不做字段级增量。 */
    cursor() {
      return {
        queue: st.queue.slice(),
        idx: st.idx,
        lastItemId: st.lastCid,
        round: st.roundNo,
        explained: st.explained,
        failed: st.failed,
        liveStreamId: st.liveStreamId,
      };
    },

    /** 当前这一拍该讲哪个（不发请求，只读状态）。 */
    current() {
      if (st.idx < 0 || st.idx >= st.queue.length) return null;
      return st.queue[st.idx];
    },

    /** 下一个是谁（当前之后那一个，到队尾返回 null）。 */
    following() {
      const i = st.idx + 1;
      return i < st.queue.length ? st.queue[i] : null;
    },

    remaining() {
      return Math.max(0, st.queue.length - st.idx);
    },

    /** 标记「这一拍正在讲它」——界面在请求飞行期间也要能看到讲到哪个。 */
    markCurrent(itemId) {
      st.currentId = Number(itemId) || null;
      settle();
      return st.currentId;
    },

    /**
     * 记一次讲解结果。
     *
     *   ok           平台确认（含「同品重复 start 返 21 = 已在讲解」）
     *   kind         success / already / tooFast / failure / unknown
     *   advance      false 表示「这次被平台拒绝、什么都没发生」，游标不动、下一拍重试同一件
     *
     * 判定口径与既有实现一致：失败项**不重讲**（游标照常前进），只有「操作过于频繁」
     * 这种「请求被拒、平台没执行」的情形才原地重试——否则一轮里同一件商品会被讲两次。
     */
    recordExplain({ itemId, ok = false, kind = 'failure', advance = true } = {}) {
      const id = Number(itemId) || null;
      st.currentId = null;
      st.ticks += 1;
      if (kind === 'tooFast') {
        st.tooFastStreak += 1;
        st.tooFastTotal += 1;
      } else if (ok) {
        st.tooFastStreak = 0;
        st.explained += 1;
        st.roundExplained += 1;
        if (id !== null) st.lastCid = id;
      } else {
        st.tooFastStreak = 0;
        st.failed += 1;
        st.roundExplained += 1;
        if (id !== null) st.lastCid = id;
      }
      if (advance && id !== null) st.idx += 1;
      settle();
      return { idx: st.idx, lastCid: st.lastCid, roundExplained: st.roundExplained };
    },

    /** 本轮该等多久再讲下一件（含退避）。 */
    nextWaitMs() {
      const wait = explainBackoffMs({ streak: st.tooFastStreak, holdMs, capMs });
      st.waitMs = wait;
      settle();
      return wait;
    },

    /** 连续限频是否已到该停的程度。 */
    tooFastExhausted() {
      const limit = Math.max(1, Number(tooFastLimit) || 1);
      return st.tooFastStreak >= limit;
    },

    /** 记一笔出单升级（展示用）。 */
    markUpgraded(ids = []) {
      const list = normalizeIdList(ids);
      for (const id of list) if (!st.pinned.includes(id)) st.pinned.push(id);
      st.upgraded += list.length;
      settle();
      return list;
    },

    pause(reason = '已暂停') {
      if (st.status !== ROTATION_STATUS.RUNNING) return false;
      st.status = ROTATION_STATUS.PAUSED;
      st.reason = String(reason);
      st.currentId = null;
      settle();
      return true;
    },

    resume() {
      if (st.status !== ROTATION_STATUS.PAUSED) return false;
      st.status = ROTATION_STATUS.RUNNING;
      st.reason = '';
      settle();
      return true;
    },

    start(liveStreamId = null) {
      st.status = ROTATION_STATUS.RUNNING;
      st.startedAt = st.startedAt || now();
      st.reason = '';
      st.stopKind = '';
      if (liveStreamId !== null) this.attachLive(liveStreamId);
      settle();
      return true;
    },

    stop(kind = STOP_REASON.MANUAL, reason = '已停止') {
      st.status = ROTATION_STATUS.STOPPED;
      st.stopKind = String(kind);
      st.reason = String(reason);
      st.currentId = null;
      settle();
      return true;
    },

    /**
     * 状态快照（界面唯一来源）。titles 是 id → 标题的映射，缺失就留空。
     *
     * currentId 的两种含义必须区分开：请求飞行期间是「正在讲这件」，静止时是
     * 「下一拍要讲这件」。后者为 null 才代表这一轮讲完了。界面上把两者混起来，
     * 就会出现「明明讲完了却还显示在讲」。
     */
    view(titles = {}) {
      const titleOf = (id) => (id === null ? '' : String(titles[String(id)] || ''));
      // 讲解是覆盖语义：平台会一直停在「最后一次 start 的那件」上，直到下一次 start。
      // 所以运行态的「当前讲解」= 正在发请求的那件，否则就是最后讲成的那件；
      // 「下一个」才是队列里即将要讲的那件。把这两个混起来，界面会在还没切之前
      // 就宣称已经讲到下一件了。
      //
      // 暂停/停止之后不再显示「正在讲」：那时平台可能仍停在那件上，但那已经不是
      // 我们在推进的状态，显示成"正在讲"就是「看起来在跑其实停了」。
      const running = st.status === ROTATION_STATUS.RUNNING;
      const cur = running ? (st.currentId !== null ? st.currentId : st.lastCid) : null;
      const queued = st.currentId !== null ? this.following() : this.current();
      const nextId = (running || st.status === ROTATION_STATUS.PAUSED) ? queued : null;
      return {
        status: st.status,
        running: st.status === ROTATION_STATUS.RUNNING,
        roundNo: st.roundNo,
        currentId: cur,
        currentTitle: titleOf(cur),
        nextId,
        nextTitle: titleOf(nextId),
        // 最后讲完的那件：停止后仍然如实告诉用户"最后讲的是谁"，但不假装还在讲。
        lastId: st.lastCid,
        lastTitle: titleOf(st.lastCid),
        remaining: this.remaining(),
        queueLength: st.queue.length,
        roundExplained: st.roundExplained,
        explained: st.explained,
        failed: st.failed,
        pinned: st.pinned.slice(),
        pinnedTitles: st.pinned.map((id) => titleOf(id)),
        upgraded: st.upgraded,
        tooFastStreak: st.tooFastStreak,
        tooFastTotal: st.tooFastTotal,
        waitMs: st.waitMs,
        holdMs: Math.max(0, Number(holdMs) || 0),
        backoffMaxMs: Math.max(0, Number(capMs) || 0),
        note: st.note,
        reason: st.reason,
        stopKind: st.stopKind,
        liveStreamId: st.liveStreamId,
        startedAt: st.startedAt,
        updatedAt: st.updatedAt,
      };
    },
  };
}
