// live-watch 服务：开播探测与自动启停。纯搬迁——函数体逐字取自 domain.mjs，
// 仅把两个 #私有方法改成 _前缀普通方法（搬出类后私有语法不可用，行为不变）。
// install 把方法装回 domain 实例，所有 this.X 仍指向同一份状态，调用方零改动。
// 服务之间不互相 import；只依赖 result / identity / live-status 纯工具。
import { ok, fail, isOk, isFail } from '../result.mjs';
import { isKnownIdentity, requireIdentityDef } from '../identity.mjs';
import {
  LiveStatusWatcher, claimLiveTransition, clearLiveTransition,
  planAutoStartActions, formatOrchestrateResult, AUTO_START_TASK_LABELS,
} from '../live-status.mjs';


  // ===== 开播状态探测 + 开播/下播自动启停 =====
  // 开播探测与自动启停的语义：
  //   - 探测只读（isLive 看直播标签），不产生任何对外业务动作；
  //   - 边沿经三层去抖确认后才编排一次，同一状态重复上报被去重表拦下；
  //   - 编排调用的是用户已保存的任务配置，未保存就不启动并如实记为失败。
  function liveConfigOf(identity, accountId) {
    const cfg = this.state.configs[this.configKey(identity, accountId)] || {};
    const a = cfg.autoStart || {};
    return {
      enabled: a.enabled === true,
      autoMessage: a.autoMessage === true,
      autoPopup: a.autoPopup === true,
      autoReply: a.autoReply === true,
      replySource: a.replySource === 'compass' ? 'compass' : 'control',
    };
  }
  function liveKeyOf(identity, accountId) { return this.sessionKey(identity, accountId); }
  function liveSnapshot() {
    const identity = this.activeIdentity();
    const accountId = this.activeAccountId();
    const key = identity && accountId ? this.liveKeyOf(identity, accountId) : null;
    const watcher = key ? this.liveWatchers.get(key) : null;
    const st = watcher ? watcher.stateOf(key) : { watching: false, confirmed: null, cooldownUntil: 0, lastEdge: null };
    return {
      key,
      watching: Boolean(st.watching),
      confirmed: st.confirmed,
      cooldownRemainingMs: Math.max(0, (st.cooldownUntil || 0) - Date.now()),
      lastEdge: st.lastEdge || null,
      lastAction: key ? (this.liveLastActions.get(key) || null) : null,
      config: identity && accountId ? this.liveConfigOf(identity, accountId) : null,
    };
  }
  function liveWatcherFor(identity, accountId) {
    const key = this.liveKeyOf(identity, accountId);
    let w = this.liveWatchers.get(key);
    if (!w) {
      w = new LiveStatusWatcher({
        // 每次探测现取会话页面：换页/重连后页面对象会变，缓存旧页会把状态读成"下播"
        isLive: (page) => this.deps.isLive(page),
        getPage: () => this.sessionOf(identity, accountId)?.page || null,
        emit: (type, payload) => this.emit(type, payload),
        logger: this.logger,
        onEdge: (k, live, meta) => { void this.handleLiveEdge(k, live, meta); },
      });
      this.liveWatchers.set(key, w);
    }
    return w;
  }
  async function setAutoStartConfig(identity, accountId, patch) {
    try { requireIdentityDef(identity); } catch (e) { return this.failResult(e?.message || '身份无效'); }
    const act = this.assertActive(identity);
    if (!act.ok) return this.failResult(act.message);
    const prev = this.liveConfigOf(identity, accountId);
    const next = { ...prev, ...(patch || {}) };
    const saved = await this.saveConfig(identity, accountId, { autoStart: next });
    if (!isOk(saved)) return saved;
    // autoStart 从关→开：递增用户动作代次；watcher 已锁存直播中则主动求值一次（P1-6）。
    // 已开播后才启用时 watcher.confirmed 已锁存 true、边沿不再触发，必须在这里补一次编排。
    if (prev.enabled !== true && next.enabled === true) {
      this.autoStartConfigEpoch += 1;
      await this._evaluateAutoStartNow(identity, accountId);
    }
    return ok(next);
  }
  async function startLiveWatch(identity, accountId, patch) {
    try { requireIdentityDef(identity); } catch (e) { return this.failResult(e?.message || '身份无效'); }
    const act = this.assertActive(identity);
    if (!act.ok) return this.failResult(act.message);
    const s = this.sessionOf(identity, accountId);
    if (!s) return this.failResult('请先连接/授权抖音账号，再开启开播探测');
    if (patch && Object.keys(patch).length) {
      const r = await this.setAutoStartConfig(identity, accountId, patch);
      if (!isOk(r)) return r;
    }
    const key = this.liveKeyOf(identity, accountId);
    const w = this.liveWatcherFor(identity, accountId);
    w.watch(key, { watch: true });
    this.state.runtime.live ||= {};
    this.state.runtime.live[key] = { watch: true, at: Date.now() };
    await this.publish();
    this.emit('live', { identity, accountId, watching: true });
    return ok({ watching: true, config: this.liveConfigOf(identity, accountId) });
  }
  async function stopLiveWatch(identity, accountId) {
    try { requireIdentityDef(identity); }
    catch (e) { return this.failResult(e?.message || '身份无效'); }
    const scope = this.accountScopeError(identity, accountId);
    if (scope) return fail(Object.assign(new Error(scope), { code: 'ACCOUNT_MISMATCH' }));
    const key = this.liveKeyOf(identity, accountId);
    const w = this.liveWatchers.get(key);
    const wasWatching = Boolean(w && w.stateOf(key).watching);
    if (w) { try { w.stop(key); } catch {} }
    this.liveWatchers.delete(key);
    // 停止探测同时清掉去重值：再次开启后的首个同状态边沿应被当作全新转换
    clearLiveTransition(this.liveTransitions, key);
    this.liveLastActions.delete(key);
    if (this.state.runtime.live) delete this.state.runtime.live[key];
    await this.publish();
    this.emit('live', { identity, accountId, watching: false });
    if (!wasWatching) {
      // 没在探测就不是「已停止」：如实报未命中，前端显示为失败而不是绿色成功
      return fail(Object.assign(new Error('当前没有运行中的开播探测'), { code: 'LIVE_WATCH_NOT_FOUND' }));
    }
    return ok({ watching: false, status: 'stopped' });
  }

  // 开播/下播边沿 → 一次编排（去重后）。真实边沿用会话键去重。
  async function handleLiveEdge(key, live, meta) {
    return this._runAutoStart(key, live, meta, key);
  }

  // 启用 autoStart 时，若 watcher 已锁存直播中，按「用户动作代次」主动求值一次（P1-6）。
  // 去重键带 configEpoch：同一次关→开内的重复调用被去重，用户再次关→开才放行——不清空去重表。
  async function _evaluateAutoStartNow(identity, accountId) {
    const key = this.liveKeyOf(identity, accountId);
    const w = this.liveWatchers.get(key);
    if (!w) return null;
    if (w.stateOf(key).confirmed !== true) return null; // 未确认在播 → 空操作
    const cfg = this.liveConfigOf(identity, accountId);
    if (!cfg.enabled) return null; // autoStart 关闭 → 空操作
    const plans = planAutoStartActions(cfg, true);
    if (!plans.length) return null;
    // 幂等：目标任务都已在运行则不动，不消耗去重键
    if (plans.every(p => this.tasks.get(this.key(identity, accountId, p.type))?.isRunning() === true)) return null;
    const dedupKey = key + '::cfg' + this.autoStartConfigEpoch;
    return this._runAutoStart(key, true, { baseline: false }, dedupKey);
  }

  // 开播/下播编排的共用决策链：plan → claim → 起停 → 发一次动作事件。
  // dedupKey 默认用会话键（真实边沿）；主动求值传带 configEpoch 的键，使同一用户动作只放行一次。
  async function _runAutoStart(key, live, meta, dedupKey) {
    const idx = key.indexOf('::');
    if (idx <= 0) return null;
    const identity = key.slice(0, idx);
    const accountId = key.slice(idx + 2);
    if (!isKnownIdentity(identity)) return null;
    // 只编排活动身份：切换身份时旧身份的监听已被停掉，这里再兜一层
    if (this.activeIdentity() !== identity) return null;
    const cfg = this.liveConfigOf(identity, accountId);
    const plans = planAutoStartActions(cfg, live);
    if (!plans.length) return null;
    if (!claimLiveTransition(this.liveTransitions, dedupKey || key, live)) return null;

    const failed = [];
    const savedCfg = this.state.configs[this.configKey(identity, accountId)] || {};
    for (const plan of plans) {
      const label = AUTO_START_TASK_LABELS[plan.type] || plan.type;
      try {
        if (live) {
          let r;
          if (plan.type === 'popup') {
            if (!savedCfg.popup) { failed.push(label + '（未保存配置）'); continue; }
            r = await this.startPopup(identity, accountId, savedCfg.popup);
          } else if (plan.type === 'comment') {
            if (!savedCfg.comment) { failed.push(label + '（未保存配置）'); continue; }
            r = await this.startAutoComment(identity, accountId, savedCfg.comment);
          } else {
            r = await this.startListener(identity, accountId, plan.config || { source: cfg.replySource });
          }
          if (!isOk(r)) failed.push(label);
        } else {
          // 下播编排：任务本来就没在跑不算失败（否则每次下播都报「部分失败」）
          const stopped = await this.stopTask(identity, accountId, plan.type);
          const benign = stopped.error?.code === 'TASK_NOT_FOUND' || stopped.error?.code === 'TASK_ALREADY_STOPPED';
          if (!isOk(stopped) && !benign) failed.push(label);
        }
      } catch (e) {
        failed.push(label);
        this.logger.error('开播自动' + (live ? '启动' : '停止') + '「' + label + '」异常：' + (e?.message || String(e)));
      }
    }
    const account = this.findAccount(identity, accountId);
    const action = {
      live,
      baseline: Boolean(meta && meta.baseline),
      taskTypes: plans.map(x => x.type),
      failed,
      at: Date.now(),
      text: formatOrchestrateResult(account?.name || accountId, live, failed),
    };
    this.liveLastActions.set(key, action);
    this.emit('live', { identity, accountId, watching: true, edge: live ? 'live-started' : 'live-ended', action });
    return action;
  }

  function stopLiveWatcherKey(key) {
    if (!key) return false;
    const w = this.liveWatchers.get(key);
    if (w) { try { w.stop(key); } catch {} }
    this.liveWatchers.delete(key);
    clearLiveTransition(this.liveTransitions, key);
    this.liveLastActions.delete(key);
    if (this.state?.runtime?.live) delete this.state.runtime.live[key];
    return Boolean(w);
  }
  // 停开播监听：切身份/断开/全部清除时必须调用，否则定时器会对着已关闭的页面空转
  function stopAllLiveWatchers() {
    for (const [, w] of this.liveWatchers) { try { w.stopAll(); } catch {} }
    this.liveWatchers.clear();
    this.liveTransitions.clear();
    this.liveLastActions.clear();
    this.state.runtime.live = {};
  }

export function installLiveWatchService(domain) {
  Object.assign(domain, { liveConfigOf, liveKeyOf, liveSnapshot, liveWatcherFor, setAutoStartConfig, startLiveWatch, stopLiveWatch, handleLiveEdge, _evaluateAutoStartNow, _runAutoStart, stopLiveWatcherKey, stopAllLiveWatchers });
  return domain;
}
