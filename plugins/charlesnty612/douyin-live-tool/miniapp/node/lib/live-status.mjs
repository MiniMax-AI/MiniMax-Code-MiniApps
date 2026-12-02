// 开播状态探测与自动启停：连续读数去抖 + 冷却窗口 + 边沿编排。
//
// 三层去抖：
//   1. 连续 stableCount(=3) 次一致读数且与已确认状态不同才翻转；
//   2. 翻转后进入 cooldownMs(=30s) 冷却，期间忽略一切翻转（含反向）；
//   3. 页面不可用（关闭 / 重载中 / DOM 未就绪）视为读数无效：既不计数也不当作下播，
//      并把轮询间隔逐次翻倍降频（封顶 120s）；页面对象变化后重置去抖。
//
// 关键语义：初始确认不等于翻转。监听刚启动时第一次确认只是建立基线——
// 基线为「未直播」绝不发「已下播」，否则一启动监听就会误停任务；
// 基线为「直播中」仍发「已开播」，因为挂起时源已开播应当抢跑。

/** 基础轮询间隔 */
export const DEFAULT_POLL_MS = 30_000;
/** 连续 N 次一致读数才确认翻转 */
export const DEFAULT_STABLE_COUNT = 3;
/** 翻转后的冷却期 */
export const DEFAULT_COOLDOWN_MS = 30_000;
/** 页面不稳定时的降频上限 */
export const MAX_POLL_MS = 120_000;

/** 自动启停涉及的任务类型（Mini App 的任务键：popup / comment / listener） */
export const AUTO_START_TASK_LABELS = Object.freeze({ popup: '商品讲解', comment: '自动发言', listener: '评论监听' });

/**
 * 认领一次开播状态转换：同一状态重复上报返回 false。
 * 断线时用 clearLiveTransition 清掉，重连后再开播才算全新转换。
 */
export function claimLiveTransition(table, key, live) {
  if (table.get(key) === live) return false;
  table.set(key, live);
  return true;
}

export function clearLiveTransition(table, key) {
  table.delete(key);
}

/**
 * 吸收一次有效读数（调用方保证：读数来自稳定页面且未被代次作废）。
 * @returns {{state: object, emit: string|null, confirmed: boolean, previousConfirmed: boolean|null}}
 */
export function absorbLiveReading(state, live, config, now) {
  const stableCount = Math.max(1, Math.trunc(config?.stableCount ?? DEFAULT_STABLE_COUNT));
  const cooldownMs = Math.max(0, config?.cooldownMs ?? DEFAULT_COOLDOWN_MS);

  // 冷却期内轮询照常，但不确认任何翻转（含反向）
  if (now < state.cooldownUntil) {
    return { state, emit: null, confirmed: false, previousConfirmed: state.confirmed };
  }

  const streak = state.candidate === live ? state.streak + 1 : 1;
  const counted = { ...state, candidate: live, streak };
  if (streak < stableCount || live === state.confirmed) {
    return { state: counted, emit: null, confirmed: false, previousConfirmed: state.confirmed };
  }

  const previous = state.confirmed;
  const confirmedState = { confirmed: live, candidate: null, streak: 0, cooldownUntil: now + cooldownMs };
  if (previous === null) {
    // 初始确认只建立基线：未直播不发事件，直播中仍发「已开播」
    return {
      state: confirmedState,
      emit: live ? 'live-started' : null,
      confirmed: true,
      previousConfirmed: null,
    };
  }
  return {
    state: confirmedState,
    emit: live ? 'live-started' : 'live-ended',
    confirmed: true,
    previousConfirmed: previous,
  };
}

/**
 * 依据账号配置派生一次边沿的启停指令。
 * 开播：只启动勾选且已保存配置的任务；下播：停止所有勾选任务（停止不需要配置）。
 * 未启用自动编排时返回空数组。
 *
 * @param {object} config {enabled, autoMessage, autoPopup, autoReply, replySource}
 */
export function planAutoStartActions(config, live) {
  const cfg = config || {};
  if (!cfg.enabled) return [];
  const out = [];
  if (cfg.autoMessage) out.push({ type: 'comment' });
  if (cfg.autoPopup) out.push({ type: 'popup' });
  // 停止不需要配置：只有开播才带上监听来源
  if (cfg.autoReply) {
    out.push(live
      ? { type: 'listener', config: { source: cfg.replySource === 'compass' ? 'compass' : 'control' } }
      : { type: 'listener' });
  }
  return out;
}

/**
 * 编排结果文案：只有真的全部成功才说「已自动启动/停止」，
 * 部分失败如实列出失败项，杜绝「提示成功但一个任务都没启动」。
 */
export function formatOrchestrateResult(accountName, live, failedLabels) {
  const prefix = '账号 ' + (accountName || '') + (live ? ' 已开播' : ' 已下播');
  const action = live ? '自动启动任务' : '自动停止任务';
  if (!failedLabels || failedLabels.length === 0) return { kind: 'success', text: prefix + '，已' + action };
  return { kind: 'error', text: prefix + '，' + action + '部分失败：' + failedLabels.join('、') };
}

const clamp = (v, min, max) => Math.min(Math.max(v, min), max);

// 单次探测的最长等待：页面卡死时 page.evaluate 可能永不返回，
// 不设上限会让 #tick 一直挂着，watcher 表面 watching=true 却再也不会更新。
export const PROBE_TIMEOUT_MS = 5000;
const TIMED_OUT = Symbol('probe-timeout');
function withProbeTimeout(promise, ms = PROBE_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(TIMED_OUT), ms);
    Promise.resolve(promise).then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); resolve(Object.assign(new Error(e?.message || String(e)), { __probeError: true })); },
    );
  });
}

/**
 * 每账号一个的开播状态监听器：只探测开播状态并推边沿事件，
 * 不持有任务配置、不直接启动任务（编排在 domain 里做，便于用替身直测）。
 *
 * deps:
 *   isLive()            -> Result<boolean>
 *   getPage()           -> page|null          页面可能被换页替换
 *   now()               -> number
 *   emit(event, payload)
 *   logger              {info,warn,error}
 *   onEdge(key, live)   去抖确认后的边沿（含基线「直播中」抢跑）
 */
export class LiveStatusWatcher {
  constructor(deps = {}) {
    this.deps = {
      isLive: deps.isLive,
      getPage: deps.getPage || (() => null),
      now: deps.now || (() => Date.now()),
      emit: deps.emit || (() => {}),
      logger: deps.logger || { info() {}, warn() {}, error() {} },
      onEdge: deps.onEdge || (() => {}),
      setTimeout: deps.setTimeout || setTimeout,
      clearTimeout: deps.clearTimeout || clearTimeout,
    };
    this.states = new Map(); // key -> state
  }

  /** 单账号状态快照（供界面回放）；未监听返回 null/0 */
  stateOf(key) {
    const s = this.states.get(key);
    if (!s) return { watching: false, confirmed: null, cooldownUntil: 0, lastEdge: null, lastAction: null };
    return {
      watching: Boolean(s.config.watch),
      confirmed: s.confirmed,
      cooldownUntil: s.cooldownUntil,
      lastEdge: s.lastEdge || null,
      lastAction: s.lastAction || null,
    };
  }

  /**
   * 开启/关闭某账号探测。重复调用不叠加定时器。
   * @param {string} key 会话键（身份::账号）
   */
  watch(key, { watch = true, stableCount, cooldownMs } = {}) {
    let state = this.states.get(key);
    if (!state) {
      state = {
        config: { watch: false, stableCount: DEFAULT_STABLE_COUNT, cooldownMs: DEFAULT_COOLDOWN_MS },
        confirmed: null,
        candidate: null,
        streak: 0,
        cooldownUntil: 0,
        pollMs: DEFAULT_POLL_MS,
        lastPage: null,
        timer: null,
        generation: 0,
        lastEdge: null,
        lastAction: null,
      };
      this.states.set(key, state);
    }
    state.config = {
      watch: Boolean(watch),
      stableCount: clamp(Math.trunc(stableCount ?? DEFAULT_STABLE_COUNT), 1, 10),
      cooldownMs: Math.max(0, cooldownMs ?? DEFAULT_COOLDOWN_MS),
    };
    if (state.config.watch) {
      if (!state.timer) this.#start(key, state);
    } else {
      this.#stop(state);
      // 关闭时清空去抖状态，下次开启从干净状态重新累计
      state.confirmed = null;
      state.candidate = null;
      state.streak = 0;
      state.cooldownUntil = 0;
      state.pollMs = DEFAULT_POLL_MS;
      state.lastPage = null;
    }
    return this.stateOf(key);
  }

  /** 账号断开/停止：停轮询并丢弃去抖状态（引用不保留，重新连接需再次开启） */
  stop(key) {
    const state = this.states.get(key);
    if (state) this.#stop(state);
    this.states.delete(key);
  }

  /** 退出收尾：停掉全部定时器 */
  stopAll() {
    for (const key of [...this.states.keys()]) {
      const state = this.states.get(key);
      if (state) this.#stop(state);
      this.states.delete(key);
    }
  }

  #stop(state) {
    state.generation += 1;
    if (state.timer) { this.deps.clearTimeout(state.timer); state.timer = null; }
  }

  #start(key, state) {
    state.generation += 1;
    const generation = state.generation;
    // 首次立即探测，之后按间隔轮询
    this.#schedule(key, state, generation, 0);
  }

  #schedule(key, state, generation, delay) {
    if (state.generation !== generation || !state.config.watch) return;
    state.timer = this.deps.setTimeout(() => {
      state.timer = null;
      void this.#tick(key, state, generation);
    }, delay);
  }

  #current(state, generation) {
    return state.generation === generation && state.config.watch;
  }

  #backoff(state) {
    state.pollMs = Math.min(state.pollMs * 2, MAX_POLL_MS);
    return state.pollMs;
  }

  /** 页面可用性：关闭 / 重载中 / 无 DOM 都算不稳定，避免过渡页被误判成下播 */
  async #pageStable(page) {
    if (!page || (typeof page.isClosed === 'function' && page.isClosed())) return false;
    if (typeof page.evaluate !== 'function') return false;
    const st = await withProbeTimeout(page.evaluate(() => ({
      readyState: document.readyState,
      hasBody: Boolean(document.body && document.body.children.length > 0),
    })));
    if (st === TIMED_OUT || !st || typeof st !== 'object') return false;
    return st.readyState === 'complete' && st.hasBody;
  }

  async #tick(key, state, generation) {
    if (!this.#current(state, generation)) return;
    let nextDelay = DEFAULT_POLL_MS;
    try {
      const page = this.deps.getPage();
      const stable = await this.#pageStable(page);
      // 第二个 await 之后复检：期间可能 stop()
      if (!this.#current(state, generation)) return;
      if (!stable) {
        // 页面变化说明视图重建：重置去抖，同时降频
        if (page !== state.lastPage) { state.candidate = null; state.streak = 0; }
        state.lastPage = page;
        nextDelay = this.#backoff(state);
        return;
      }
      if (page !== state.lastPage) { state.candidate = null; state.streak = 0; state.lastPage = page; }

      let live;
      try {
        // 读状态同样有界：卡死的页面不能把整个 watcher 挂在一次探测上
        const r = await withProbeTimeout(this.deps.isLive(page));
        // 探测失败（Result 失败 / 超时）按读数无效处理，不冒泡打断轮询
        if (r === TIMED_OUT || !r || r.ok !== true) {
          // 超时与异步异常必须分开记，日志不能把异常说成 TIMED_OUT（P2-3）。
          if (r === TIMED_OUT) this.deps.logger.warn('探测开播状态超时（' + PROBE_TIMEOUT_MS + 'ms），本次读数作废');
          else if (r && r.__probeError) this.deps.logger.warn('探测开播状态异常：' + (r.message || String(r)));
          nextDelay = this.#backoff(state);
          return;
        }
        live = r.value === true;
      } catch (e) {
        this.deps.logger.warn('探测开播状态失败：' + (e?.message || String(e)));
        nextDelay = this.#backoff(state);
        return;
      }
      // 第三个 await 之后、considerFlip 之前复检：陈旧读数不得触发翻转
      if (!this.#current(state, generation)) return;

      state.pollMs = DEFAULT_POLL_MS;
      this.#considerFlip(key, state, live);
    } finally {
      this.#schedule(key, state, generation, nextDelay);
    }
  }

  #considerFlip(key, state, live) {
    const outcome = absorbLiveReading(
      { confirmed: state.confirmed, candidate: state.candidate, streak: state.streak, cooldownUntil: state.cooldownUntil },
      live,
      state.config,
      this.deps.now(),
    );
    state.confirmed = outcome.state.confirmed;
    state.candidate = outcome.state.candidate;
    state.streak = outcome.state.streak;
    state.cooldownUntil = outcome.state.cooldownUntil;

    if (outcome.confirmed) {
      this.deps.logger.info(
        '开播状态' + (outcome.previousConfirmed === null ? '初始确认（基线）：' : '翻转：') + (live ? '直播中' : '未直播'),
      );
      state.lastEdge = { live, at: this.deps.now(), baseline: outcome.previousConfirmed === null };
      this.deps.emit('live-status', { key, live, baseline: outcome.previousConfirmed === null });
    }
    if (outcome.emit) {
      try { this.deps.onEdge(key, live, { baseline: outcome.previousConfirmed === null }); }
      catch (e) { this.deps.logger.error('开播边沿处理异常', e); }
    }
  }
}
