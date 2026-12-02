// 领域服务：六条主链路的唯一变更入口；状态先持久化再广播事件。
// 身份贯穿铁律：所有业务方法的边界都是 (identity, accountId)。
// runtime.identity / runtime.accountId 只用于界面展示「最近一次连接」，
// 任何路由、任务、停止、清除、AI 发送都不得据此反推身份——
// 双身份可用同一个 accountId，反推必然串号。
import { ok, fail, isOk, isFail, errText, Abort, isAbort, isSendUnconfirmed } from './result.mjs';
import { BrowserRuntime, platformSupportError, profileDirName } from './browser-runtime.mjs';
import { Store } from './store.mjs';
import { createIntervalTask, runWithRetry, buildQueue, selectNext, prepareMessages, renderMessage, nextIndex, FALLBACK_GAP_MS, RENDERED_MESSAGE_MAX } from './tasks.mjs';
import * as douyinDom from './douyin-dom.mjs';
import * as shelfMod from './shelf.mjs';
import { AIReplyEngine } from './ai-reply.mjs';
import { performJump } from './popup-jump.mjs';
import { IDENTITY, IDENTITY_DEFS, isKnownIdentity, requireIdentityDef } from './identity.mjs';
import { createPopupGate, shouldCancelAfterDisplay, jumpIsPreempted } from './popup-schedule.mjs';
import { LiveStatusWatcher, claimLiveTransition, clearLiveTransition, planAutoStartActions, formatOrchestrateResult, AUTO_START_TASK_LABELS } from './live-status.mjs';
import { createObstacleGuard, OBSTACLE_SELECTORS } from './obstacle.mjs';
import {
  previewRedPacket as previewRedPacketOnPage,
  performSendRedPacket,
  isValidExpectation,
} from './red-packet.mjs';

// 依赖缝：生产默认注入真实 DOM / shelf 实现；回归可注入替身，
// 从而让「HTTP 路由 → domain → 会话(page) → DOM 能力」整条链路可穿层断言，
// 而不是只测孤立模块。除注入点外没有任何行为分支。
const TASK_LABELS = { popup: '商品讲解', comment: '自动发言', listener: '评论监听' };

// 红包预览 token：短时效 + 数量上限。预览快照只对「刚看过的那一次投放」有效，
// 几小时前的金额/份数可能早已变化，绝不能长期可复用。
export const RED_PACKET_TOKEN_TTL_MS = 3 * 60 * 1000;
export const RED_PACKET_TOKEN_MAX = 5;

// 可中断等待：红包投放里的每个 1.5s 间隔都要能被「取消」打断，否则用户点取消后仍会继续点确定
const abortableDelay = (ms, signal) => new Promise((resolve) => {
  if (signal?.aborted) return resolve(fail(Abort()));
  const timer = setTimeout(() => resolve(ok(true)), ms);
  signal?.addEventListener?.('abort', () => { clearTimeout(timer); resolve(fail(Abort())); }, { once: true });
});

// 有界 Result：超时返回明确失败，而不是让「取消讲解」把停止流程拖住
function withTimeoutResult(promise, ms, message) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fail(new Error(message || '操作超时'))), ms);
    Promise.resolve(promise).then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); resolve(fail(e)); },
    );
  });
}

export function defaultDeps() {
  return {
    connectPage: douyinDom.connectPage,
    login: douyinDom.login,
    getAccountName: douyinDom.getAccountName,
    isLive: douyinDom.isLive,
    performPopup: douyinDom.performPopup,
    cancelPopup: douyinDom.cancelPopup,
    fetchGoodsList: douyinDom.fetchGoodsList,
    postComment: douyinDom.postComment,
    startControlListener: douyinDom.startControlListener,
    startCompassListener: douyinDom.startCompassListener,
    listAvailable: shelfMod.listAvailable,
    listLive: shelfMod.listLive,
    addGoods: shelfMod.addGoods,
    removeGoods: shelfMod.removeGoods,
    // 红包：预览只读 / 投放不可逆。抽成依赖缝，回归可用替身断言"测试绝不触发真实投放"
    previewRedPacket: previewRedPacketOnPage,
    sendRedPacket: performSendRedPacket,
  };
}

export class DouyinDomain {
  constructor({ dataDir, logger, emit, agent, deps }) {
    this.logger = logger || { info(){}, warn(){}, error(){} };
    this.emit = emit || (() => {});
    this.agent = agent || null;
    this.deps = { ...defaultDeps(), ...(deps || {}) };
    // 平台判定可注入：真机用 process.platform，回归里注入 darwin 才能验证提示文案
    this.platform = (deps && deps.platform) || process.platform;
    // AI 发送一律按「候选回复自带 bind」解析会话：绝不读全局指针
    this.ai = new AIReplyEngine({
      agent: this.agent,
      logger: this.logger,
      emit: this.emit,
      resolveSender: (bind) => this.senderFor(bind),
    });
    this.store = new Store(dataDir);
    this.runtime = new BrowserRuntime({ dataDir, logger: this.logger });
    this.state = null;
    this.tasks = new Map();   // key: identity::accountId:type -> task handle
    this.stopFns = new Map(); // key: identity::accountId:type:cleanup -> cleanup fn
    this.authControllers = new Map(); // key: identity::accountId -> AbortController
    this.liveWatchers = new Map();    // key: identity::accountId -> LiveStatusWatcher（每会话一个）
    this.liveTransitions = new Map(); // 开播边沿去重表
    this.autoStartConfigEpoch = 0; // autoStart 关→开的用户动作代次：主动求值去重用（P1-6）
    this.liveLastActions = new Map(); // 最近一次自动启停动作（供界面回放）
    this.pendingRedPacket = new Map();// token -> 预览快照（一次性、不可跨身份复用）
    this.obstacleGuards = new Map();  // sessionKey -> 遮挡守卫（有任务时轮询；页面替换定向重建）
    // 已停过的任务键：用来区分「本来就没在跑」与「刚刚已经停过」，
    // 两者都不能报成成功，但错误文案要能让用户判断该做什么。
    this.stoppedTaskKeys = new Set();
    // 连接/授权的单飞与状态机：
    //   flights      key -> 在途 connect token（同一账号同时只允许一条连接链）
    //   connectStates key -> disconnected / connecting / authorizing / connected / failed
    //   runtimeEpoch 全局代次：断开/清除/切身份时递增，在途 connect/authorize 发现过期立即收尾
    //                —— 绝不把已作废的链的结果写回 runtime 或 accounts。
    this.flights = new Map();
    this.connectStates = new Map();
    this.runtimeEpoch = 0;
    this.disposed = false;
  }

  // 顶层与元素级形状校验：磁盘内容不可信（手改、截断、旧版本），
  // 非法条目一律过滤，绝不让 null/数组/原始值流进业务逻辑导致 TypeError 或半截状态。
  sanitizeState(raw) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const out = { ...src };
    // accounts：对象 + 非空字符串 id；identity 只认已知身份（无身份的旧记录保留但不可路由）
    const accounts = [];
    const seen = new Set();
    for (const a of Array.isArray(src.accounts) ? src.accounts : []) {
      if (!a || typeof a !== 'object' || Array.isArray(a)) continue;
      if (typeof a.id !== 'string' || a.id === '') continue;
      const identity = isKnownIdentity(a.identity) ? a.identity : null;
      const key = identity + '::' + a.id;
      if (seen.has(key)) continue;
      seen.add(key);
      accounts.push({ ...a, id: a.id, identity, platform: 'douyin', name: typeof a.name === 'string' ? a.name : '' });
    }
    out.accounts = accounts;
    // configs：保留对象值；作用域键（ai 或 identity::account）之外的旧键交给 migrateConfigs 处理
    const configs = {};
    const rawConfigs = src.configs && typeof src.configs === 'object' && !Array.isArray(src.configs) ? src.configs : {};
    for (const [k, v] of Object.entries(rawConfigs)) {
      if (v && typeof v === 'object' && !Array.isArray(v)) configs[k] = v;
    }
    out.configs = configs;
    // runtime：对象；tasks 只保留字符串状态
    const runtime = src.runtime && typeof src.runtime === 'object' && !Array.isArray(src.runtime) ? { ...src.runtime } : {};
    const tasks = {};
    const rawTasks = runtime.tasks && typeof runtime.tasks === 'object' && !Array.isArray(runtime.tasks) ? runtime.tasks : {};
    for (const [k, v] of Object.entries(rawTasks)) if (typeof v === 'string') tasks[k] = v;
    runtime.tasks = tasks;
    if (typeof runtime.connected !== 'boolean') runtime.connected = false;
    if (typeof runtime.authorized !== 'boolean') runtime.authorized = false;
    if (!isKnownIdentity(runtime.identity)) runtime.identity = null;
    if (typeof runtime.accountId !== 'string' || runtime.accountId === '') runtime.accountId = null;
    if (typeof runtime.accountName !== 'string') runtime.accountName = '';
    if (runtime.lastError && typeof runtime.lastError !== 'string') runtime.lastError = String(runtime.lastError);
    if (runtime.irreversible !== null && (typeof runtime.irreversible !== 'object' || Array.isArray(runtime.irreversible))) runtime.irreversible = null;
    out.runtime = runtime;
    // listenerState：recent 必须是对象数组（旧版本可能写成字符串/空值）
    const ls = src.listenerState && typeof src.listenerState === 'object' && !Array.isArray(src.listenerState) ? { ...src.listenerState } : {};
    ls.recent = (Array.isArray(ls.recent) ? ls.recent : []).filter(c => c && typeof c === 'object' && !Array.isArray(c)).slice(-50);
    const partitions = {};
    const rawPartitions = ls.partitions && typeof ls.partitions === 'object' && !Array.isArray(ls.partitions) ? ls.partitions : {};
    for (const [k, v] of Object.entries(rawPartitions)) {
      if (!Array.isArray(v)) continue;
      partitions[k] = v.filter(c => c && typeof c === 'object' && !Array.isArray(c)).slice(-50);
    }
    ls.partitions = partitions;
    out.listenerState = ls;
    return out;
  }

  async init() {
    const loaded = await this.store.load();
    this.state = this.sanitizeState(loaded.state);
    this.state.runtime.platform = this.platform;
    this.state.runtime.platformBlocked = platformSupportError(this.platform);
    this.migrateConfigs();
    // 回收恢复：绝不自动执行外部业务；任务一律 stopped，登录态保留供用户手动重连
    for (const k of Object.keys(this.state.runtime.tasks)) this.state.runtime.tasks[k] = 'stopped';
    // 开播基线不跨进程继承：上次会话的 confirmed 若留存，重开后的首次真实翻转会被当成"同一状态"吞掉
    this.state.runtime.live = {};
    // 不可逆标记**保留**（不能因为重启就当没发生过）：红包投放/作废后必须人工核查才能清除
    if (!this.state.runtime.irreversible) this.state.runtime.irreversible = null;
    // AI 配置回灌：只恢复配置（提示词/关键词/限频/模型），enabled 恒为 false，不自动对外
    if (this.state.configs.ai) this.ai.applyPersisted(this.state.configs.ai);
    // 上一次会话的错误是历史，不是本次连接错误：保留供查看但不当作当前告警
    if (this.state.runtime.lastError) {
      this.state.runtime.lastErrorHistory = this.state.runtime.lastError;
      this.state.runtime.lastError = null;
    }
    // 状态文件损坏：Store 已把原文件备份为 state.json.corrupt-<ts>，
    // 这里把原因挂到历史提示，让界面能说清「重建了状态、原文件在哪」，而不是静默清空。
    if (loaded.corrupt) {
      const backupName = loaded.backup ? String(loaded.backup).split(/[\\/]/).pop() : '';
      this.state.runtime.lastErrorHistory = '状态文件损坏，已备份并重建：' + (loaded.reason || '未知原因') +
        (backupName ? '（备份：' + backupName + '）' : '（备份失败，请检查磁盘权限）');
    }
    // 落盘失败（例如磁盘只读）不能让 Mini App 起不来：状态仍可用，但必须在界面提示
    try {
      await this.persist();
    } catch (e) {
      this.state.runtime.lastErrorHistory = '状态写入失败（本次运行不会持久化）：' +
        (e?.message || String(e)) + (this.state.runtime.lastErrorHistory ? '；' + this.state.runtime.lastErrorHistory : '');
      this.logger.error('状态写入失败：' + (e?.message || String(e)));
    }
    this.emit('state', this.snapshot());
  }

  // 旧版把账号配置按 accountId 单键存（configs['default']），无身份信息。
  // 只有「该 accountId 恰好只对应一个已知身份」时才迁移；其余丢弃——
  // 宁可让用户重填，也不把配置猜给另一身份。
  migrateConfigs() {
    const cfg = this.state.configs;
    const moved = {};
    for (const [k, v] of Object.entries(cfg)) {
      if (k === 'ai' || k.includes('::')) continue;
      const owners = [...new Set(this.state.accounts
        .filter(a => a && a.id === k && isKnownIdentity(a.identity))
        .map(a => a.identity))];
      if (owners.length === 1) moved[`${owners[0]}::${k}`] = v;
      delete cfg[k];
    }
    // 已存在的新作用域配置优先：旧的无身份配置不能覆盖它。
    for (const [k, v] of Object.entries(moved)) cfg[k] = { ...v, ...(cfg[k] || {}) };
  }

  snapshot() {
    return {
      runtime: { ...this.state.runtime, lastErrorHistory: this.state.runtime.lastErrorHistory || null },
      active: { identity: this.activeIdentity(), accountId: this.state.runtime.accountId || null },
      accounts: this.state.accounts.map(a => ({
        id: a.id, name: a.name, platform: 'douyin',
        identity: a.identity || null,
        key: isKnownIdentity(a.identity) ? this.sessionKey(a.identity, a.id) : null,
        active: a.identity === this.activeIdentity() && a.id === (this.state.runtime.accountId || null),
      })),
      identities: Object.keys(IDENTITY_DEFS).map(k => ({
        key: k,
        label: IDENTITY_DEFS[k].label,
        fullLabel: IDENTITY_DEFS[k].fullLabel,
        authorizeUrl: IDENTITY_DEFS[k].authorizeUrl,
        controlUrl: IDENTITY_DEFS[k].controlUrl,
      })),
      configs: this.state.configs,
      listener: { recent: this.listenerRecent(this.activeIdentity(), this.activeAccountId()) },
      ai: this.ai ? this.ai.snapshot() : null,
      live: this.liveSnapshot(),
      redPacket: this.redPacketSnapshot(),
      shelf: { cartLimit: 200, lastReport: this.state.runtime.lastShelfReport || null },
    };
  }

  async persist() { await this.store.write(this.state); }
  async publish() { await this.persist(); this.emit('state', this.snapshot()); }

  // ===== 身份边界 =====
  // 会话键 = 身份 + 账号：达人/商家各自独立浏览器分区、独立任务、独立配置
  sessionKey(identity, accountId) { return `${identity}::${accountId}`; }
  // 任务/监听清理键沿用会话键前缀，两个身份的同名任务互不覆盖
  taskKey(identity, accountId, type) { return `${this.sessionKey(identity, accountId)}:${type}`; }
  key(identity, accountId, type) { return this.taskKey(identity, accountId, type); }
  configKey(identity, accountId) { return this.sessionKey(identity, accountId); }
  sessionOf(identity, accountId) {
    if (!isKnownIdentity(identity)) return undefined;
    return this.runtime.contexts.get(this.sessionKey(identity, accountId));
  }
  // 账号记录以 identity+accountId 为唯一键：同一 accountId 的达人/商家是两条记录
  findAccount(identity, accountId) {
    return this.state.accounts.find(a => a.id === accountId && a.identity === identity);
  }
  upsertAccount(identity, accountId, name, def) {
    let acc = this.findAccount(identity, accountId);
    if (!acc) {
      acc = { id: accountId, identity, platform: 'douyin', name: '' };
      this.state.accounts.push(acc);
    }
    if (name) acc.name = name;
    if (!acc.name) acc.name = def?.fullLabel || identity;
    acc.platform = 'douyin';
    acc.identity = identity;
    return acc;
  }
  // AI 发送端解析：只认 bind 指向的会话；会话不存在就明确失败，绝不退到别的账号
  senderFor(bind) {
    if (!bind || !isKnownIdentity(bind.identity) || !bind.accountId) return null;
    const s = this.sessionOf(bind.identity, bind.accountId);
    if (!s) return null;
    // 透传调用方选项（signal）：点「停止 AI」后，尚未发出的自动回复能被真正取消
    return (content, opts) => this.deps.postComment(s.page, content, opts);
  }

  // ===== 运行时唯一活动身份 =====
  // 达人与抖店商家是「当次二选一」：两类登录态和账号数据都可分别持久保存，
  // 但同一时刻只允许一个身份在运行（一套会话、一组任务、一个 AI 绑定）。
  activeIdentity() { return isKnownIdentity(this.state.runtime.identity) ? this.state.runtime.identity : null; }
  activeAccountId() { return this.state.runtime.accountId || null; }

  // 阻断项：正在跑的任务 + 进行中的扫码授权
  blockersFor(identity) {
    const out = [];
    const prefix = `${identity}::`;
    for (const [k, task] of this.tasks.entries()) {
      if (k.startsWith(prefix) && task.isRunning()) out.push({ kind: 'task', type: k.slice(k.lastIndexOf(':') + 1) });
    }
    for (const [k] of this.authControllers) if (k.startsWith(prefix)) out.push({ kind: 'authorize' });
    return out;
  }
  describeBlockers(blockers) {
    return blockers.map(b => b.kind === 'task' ? (TASK_LABELS[b.type] || b.type) : '扫码授权').join('、');
  }
  async closeSessionsOf(identity) {
    let n = 0;
    for (const id of this.runtime.listSessions()) {
      if (id.startsWith(`${identity}::`)) { await this.runtime.closeSession(id); n++; }
    }
    return n;
  }
  // 只保留该身份的一条会话（切换账号时用）
  async keepOnlySession(identity, keepKey) {
    for (const id of this.runtime.listSessions()) {
      if (id.startsWith(`${identity}::`) && id !== keepKey) await this.runtime.closeSession(id);
    }
  }
  async stopAllOfIdentity(identity) {
    const prefix = `${identity}::`;
    for (const [k, task] of [...this.tasks.entries()]) {
      if (!k.startsWith(prefix)) continue;
      try { await task.stop(); } catch {}
      this.tasks.delete(k);
    }
    for (const [k, fn] of [...this.stopFns.entries()]) {
      if (!k.startsWith(prefix)) continue;
      try { fn(); } catch {}
      this.stopFns.delete(k);
    }
  }

  // 在途连接/授权单飞表：同一「身份::账号」同时只允许一条链，
  // 连点连接或连接中断开都不会出现两条 async 链互相覆盖 runtime 状态。
  flightOf(key) { return this.flights.get(key) || null; }
  connectStateOf(identity, accountId) {
    return this.connectStates.get(this.sessionKey(identity, accountId)) || 'disconnected';
  }
  setConnectState(key, state) {
    const prev = this.connectStates.get(key) || 'disconnected';
    if (prev === state) return;
    this.connectStates.set(key, state);
    this.emit('connect-state', { key, state, previous: prev });
  }
  // 该账号正在跑的任务/授权（阻断项的统一来源）
  runningTasksOf(identity, accountId) {
    const out = [];
    const prefix = this.sessionKey(identity, accountId) + ':';
    for (const [k, t] of this.tasks.entries()) {
      if (k.startsWith(prefix) && t.isRunning()) out.push({ kind: 'task', type: k.slice(k.lastIndexOf(':') + 1) });
    }
    if (this.authControllers.has(this.sessionKey(identity, accountId))) out.push({ kind: 'authorize' });
    return out;
  }
  // 账号级清理：任务 → 探测 → 遮挡轮询 → AI 绑定 → 红包 token → 评论分区 → 会话。
  // switchIdentity / ensureActive / connect 换账号都走这一条，避免「各处各清一半」。
  async teardownAccount(identity, accountId, { closeSession = true, reason = 'account-switched' } = {}) {
    const key = this.sessionKey(identity, accountId);
    // 在途授权必须一起中止，否则授权完成后会重新写回账号/profile
    const auth = this.authControllers.get(key);
    if (auth) { try { auth.abort(); } catch {} }
    await this.stopAllFor(identity, accountId);
    this.stopLiveWatcherKey(this.liveKeyOf(identity, accountId));
    this.stopAllObstacles();
    if (this.ai?.bind && this.ai.bind.identity === identity && this.ai.bind.accountId === accountId) {
      try { this.ai.stop(); } catch {}
    }
    const discardedRedPackets = this.discardRedPacketsFor(identity, accountId, reason);
    const discardedPending = this.ai?.discardPending?.(reason) || 0;
    this.dropListenerPartition(identity, accountId);
    if (closeSession) await this.runtime.closeSession(key);
    return { discardedPending, discardedRedPackets };
  }
  // 连接/授权失败后按「实际会话状态」复位运行态：绝不留下「说已连接、实际没页面」的假连接。
  async resetConnectStateAfterFailure(identity, accountId, message, state = 'failed', code = null) {
    const key = this.sessionKey(identity, accountId);
    const s = this.sessionOf(identity, accountId);
    const alive = Boolean(s && s.page && !s.page.isClosed?.() && !s.context?.isClosed?.());
    const isActive = this.activeIdentity() === identity && this.activeAccountId() === accountId;
    if (isActive) {
      this.state.runtime.connected = false;
      if (!alive) {
        this.state.runtime.authorized = false;
        this.state.runtime.accountName = '';
      }
    }
    this.setConnectState(key, state);
    return this.failResult(message, code);
  }

  // 写回前复检：会话已被断开/切换/清除，或对象已释放，立即作废在途链。
  // 必须与 upsertAccount 紧邻调用，中间不许夹 await——否则 epoch 可能在 await
  // 期间被别的路径递增，作废判定就形同虚设（P1-1 TOCTOU）。
  #staleForWrite(tokenEpoch) {
    return this.disposed || tokenEpoch !== this.runtimeEpoch;
  }
  // 会话已关的出栈账号必须把连接状态复位；会话仍存活则保持现值，
  // 不许为了整齐把活着的会话标成断开（P1-5）。
  #resetConnectStateByKey(key) {
    if (!this.connectStates.has(key)) return;
    const s = this.runtime.contexts.get(key);
    const alive = Boolean(s && s.page && !s.page.isClosed?.() && !s.context?.isClosed?.());
    if (!alive) this.setConnectState(key, 'disconnected');
  }

  // authorize/connect 前确保「这次操作的身份 + 账号」就是活动身份与活动账号。
  // 只在真的需要切换时才走 switchIdentity（它负责 409 阻断与清理）。
  async ensureActive(identity, accountId, { force = false } = {}) {
    const active = this.activeIdentity();
    if (active === identity && this.activeAccountId() === accountId) return { ok: true, epoch: this.runtimeEpoch };
    const r = await this.switchIdentity(identity, accountId, { force });
    if (!isOk(r)) return { ok: false, message: r.error.message, code: r.error.code };
    return { ok: true, switched: true, epoch: this.runtimeEpoch };
  }
  // 业务动作守卫：只能操作当前活动身份，绝不串到另一身份
  assertActive(identity) {
    const active = this.activeIdentity();
    if (!active) {
      return { ok: false, message: '当前没有活动身份：请先在「授权登录」选择达人（巨量百应）或抖店商家并连接中控台' };
    }
    if (active !== identity) {
      return { ok: false, message: `当前活动身份是${IDENTITY_DEFS[active].fullLabel}，请先切换到${IDENTITY_DEFS[identity].fullLabel}再操作` };
    }
    return { ok: true };
  }
  // 账号作用域守卫：同一身份下活动账号只有一个。
  // 请求里的 accountId 与活动账号不一致时，停止/探测这类「安全刹车」必须先拦住——
  // 否则用户以为停了自己在跑的账号，实际停在一条不存在的记录上（或反过来）。
  accountScopeError(identity, accountId) {
    if (this.activeIdentity() !== identity) return null; // 身份不符由 assertActive / 调用方负责
    const cur = this.activeAccountId();
    if (!cur || cur === accountId) return null;
    return `当前活动账号是 ${cur}，请求里是 ${accountId}：请先切换/连接到该账号再操作`;
  }

  // 清掉 runtime.tasks 里的状态键：账号被删除/断开后，界面上不该再残留它的任务
  clearTaskStates(prefix) {
    const tasks = this.state?.runtime?.tasks;
    if (!tasks) return 0;
    let n = 0;
    for (const k of Object.keys(tasks)) {
      if (!prefix || k.startsWith(prefix)) { delete tasks[k]; n++; }
    }
    return n;
  }
  setTaskState(identity, accountId, type, status, extra = {}) {
    const k = this.key(identity, accountId, type);
    this.state.runtime.tasks[k] = status;
    // 记住「停过」：再次点停止时要能区分「刚刚已停」与「从来没跑过」，两者都不能报成成功
    if (status === 'running') this.stoppedTaskKeys.delete(k);
    else if (status === 'stopped') this.stoppedTaskKeys.add(k);
    this.emit('task', { identity, accountId, type, status, ...extra });
  }
  // code 必须能透传：前端/路由要按 code 区分「需要停止后再操作」「已失效」等状态，
  // 只留 message 会让调用方只能靠中文文案猜（文案一改即失效）。
  failResult(message, code) {
    this.state.runtime.lastError = message;
    this.emit('error', { message, code: code || null });
    const e = new Error(message);
    if (code) e.code = code;
    return fail(e);
  }
  // 发送结果未确认：不算已发送、也不重试。带 code 让客户端能把它显示成「待人工核查」而不是成功
  sendUnconfirmed(message) {
    const e = new Error(message);
    e.code = 'SEND_UNCONFIRMED';
    this.emit('send', { unconfirmed: true, message });
    return fail(e);
  }

  // 显式切换活动身份/账号：有任务/授权时默认拒绝并说明，force 才停掉旧的
  async switchIdentity(identity, accountId, { force = false } = {}) {
    try { requireIdentityDef(identity); }
    catch (e) { return this.failResult(e?.message || '身份无效'); }
    const active = this.activeIdentity();
    const curAccount = this.activeAccountId();
    if (active === identity && curAccount === accountId) {
      return ok({ switched: false, active: identity, accountId, already: true, discardedPending: 0 });
    }
    // 同身份换账号：与跨身份切换同一套清理（旧实现只改 state，任务/AI/探测全留在旧账号）
    if (active === identity) {
      const blockers = this.runningTasksOf(identity, curAccount);
      if (blockers.length && !force) {
        const msg = `账号 ${curAccount} 还有未结束的操作：${this.describeBlockers(blockers)}。请先停止/取消，或用 force 停止后再切换`;
        return fail(Object.assign(new Error(msg), { code: 'NEED_STOP', blockers }));
      }
      this.runtimeEpoch += 1; // 作废在途 connect/authorize
      const t = await this.teardownAccount(identity, curAccount, { reason: 'account-switched' });
      this.#resetConnectStateByKey(this.sessionKey(identity, curAccount));
      this.state.runtime.accountId = accountId;
      this.state.runtime.connected = false;
      this.state.runtime.authorized = false;
      const acc = this.findAccount(identity, accountId);
      this.state.runtime.accountName = acc?.name || '';
      await this.publish();
      this.emit('identity', { from: identity, to: identity, active: identity, accountChanged: true, fromAccountId: curAccount, ...t });
      return ok({ switched: true, from: identity, active: identity, accountId, accountChanged: true, fromAccountId: curAccount, ...t });
    }
    if (!active) {
      this.runtimeEpoch += 1;
      this.state.runtime.identity = identity;
      this.state.runtime.accountId = accountId;
      const acc = this.findAccount(identity, accountId);
      this.state.runtime.accountName = acc?.name || '';
      await this.publish();
      this.emit('identity', { from: null, to: identity, active: identity });
      return ok({ switched: true, from: null, active: identity, accountId, stopped: [] });
    }
    const blockers = this.blockersFor(active);
    if (blockers.length && !force) {
      const msg = `当前活动身份是${IDENTITY_DEFS[active].fullLabel}，还有未结束的操作：${this.describeBlockers(blockers)}。请先停止/取消，再切换`;
      return fail(Object.assign(new Error(msg), { code: 'NEED_STOP', blockers }));
    }
    // 清理旧身份：任务 → 探测 → 遮挡 → 红包 → 授权 → 会话 → AI
    this.runtimeEpoch += 1;
    await this.stopAllOfIdentity(active);
    this.stopAllLiveWatchers();
    this.stopAllObstacles();
    const discardedRedPackets = this.discardRedPackets('identity-switched');
    for (const [k, c] of [...this.authControllers.entries()]) {
      if (!k.startsWith(`${active}::`)) continue;
      try { c.abort(); } catch {}
    }
    await this.waitAuthIdle();
    await this.closeSessionsOf(active);
    // 旧身份的出栈账号：会话真关了才复位状态，仍存活则保持（P1-5）
    for (const k of [...this.connectStates.keys()]) {
      if (k.startsWith(`${active}::`)) this.#resetConnectStateByKey(k);
    }
    if (this.ai?.bind?.identity === active) { try { this.ai.stop(); } catch {} }
    // 切换活动身份 = 换中控台：旧身份的待确认回复随切换作废并清空，
    // 不允许「切回来再发」这种跨身份滞留（用户 2026-12-01 明确）。
    const discardedPending = this.ai?.discardPending?.('identity-switched') || 0;
    this.state.runtime.identity = identity;
    this.state.runtime.accountId = accountId;
    this.state.runtime.connected = false;
    this.state.runtime.authorized = false;
    this.state.runtime.accountName = '';
    await this.publish();
    this.emit('identity', { from: active, to: identity, active: identity, stopped: blockers, discardedPending, discardedRedPackets });
    return ok({ switched: true, from: active, active: identity, accountId, stopped: blockers, discardedPending, discardedRedPackets });
  }

  // 连接中控台：单飞 + 幂等 + 失败必复位。
  // 已连接且页面健康时直接返回（不再 reload 正在使用的页面，也不会打断在跑的任务）。
  async connect(identity, accountId, { headless = false, force = false } = {}) {
    if (this.disposed) return this.failResult('服务已释放');
    const pe = platformSupportError(this.platform);
    if (pe) return this.failResult(pe);
    let def;
    try { def = requireIdentityDef(identity); }
    catch (e) { return this.failResult(e?.message || '身份无效'); }
    const key = this.sessionKey(identity, accountId);
    if (this.flights.has(key)) return fail(Object.assign(new Error('该账号正在连接中，请等待完成或先断开'), { code: 'BUSY' }));
    if (this.authControllers.has(key)) return fail(Object.assign(new Error('该账号正在扫码授权中，请等待完成或先取消授权'), { code: 'BUSY' }));
    const token = { kind: 'connect', epoch: this.runtimeEpoch };
    this.flights.set(key, token);
    this.setConnectState(key, 'connecting');
    try {
      const gate = await this.ensureActive(identity, accountId, { force });
      if (!gate.ok) return this.resetConnectStateAfterFailure(identity, accountId, gate.message, 'failed', gate.code);
      token.epoch = gate.epoch; // ensureActive 内的主动切换不算「被取消」
      const existing = this.sessionOf(identity, accountId);
      const healthy = Boolean(existing && existing.page && !existing.page.isClosed?.() && !existing.context?.isClosed?.());
      if (healthy && this.state.runtime.connected && this.activeIdentity() === identity && this.activeAccountId() === accountId) {
        this.setConnectState(key, 'connected');
        return ok({ identity, accountId, name: this.state.runtime.accountName, controlUrl: def.controlUrl, already: true });
      }
      // 目标账号有在跑的任务：刷新页面会打断它们，必须由用户显式确认
      const running = this.runningTasksOf(identity, accountId).filter(b => b.kind === 'task');
      if (running.length && !force) {
        const msg = `账号 ${accountId} 还有在跑的任务：${this.describeBlockers(running)}。重新连接会刷新中控台页面并打断它们，请先停止或用「停止并连接」`;
        this.setConnectState(key, 'failed');
        return fail(Object.assign(new Error(msg), { code: 'NEED_STOP', blockers: running }));
      }
      if (running.length && force) await this.stopAllFor(identity, accountId);
      const r = await this.runtime.getSession(key, { headless });
      if (!isOk(r)) return this.resetConnectStateAfterFailure(identity, accountId, r.error.message);
      if (token.epoch !== this.runtimeEpoch) {
        await this.runtime.closeSession(key);
        this.setConnectState(key, 'disconnected');
        return fail(Object.assign(new Error('连接已被取消（期间发生了断开或切换）'), { code: 'ABORTED' }));
      }
      const { page } = r.value;
      // 按身份打开并校验各自中控台；跨身份地址不会被判成功
      const guard = await this.deps.connectPage(page, undefined, { identity });
      if (!isOk(guard)) {
        await this.runtime.closeSession(key);
        return this.resetConnectStateAfterFailure(identity, accountId, guard.error.message);
      }
      if (token.epoch !== this.runtimeEpoch) {
        await this.runtime.closeSession(key);
        this.setConnectState(key, 'disconnected');
        return fail(Object.assign(new Error('连接已被取消（期间发生了断开或切换）'), { code: 'ABORTED' }));
      }
      // 同一身份只保留一条会话：换账号即关闭旧会话（登录态保留在磁盘）
      await this.keepOnlySession(identity, key);
      const name = await this.deps.getAccountName(page, { identity });
      if (this.#staleForWrite(token.epoch)) {
        await this.runtime.closeSession(key);
        this.setConnectState(key, 'disconnected');
        return fail(Object.assign(new Error('连接已被取消（期间发生了断开或切换）'), { code: 'ABORTED' }));
      }
      const acc = this.upsertAccount(identity, accountId, name.value, def);
      this.state.runtime.connected = true;
      this.state.runtime.identity = identity;
      this.state.runtime.accountId = accountId;
      this.state.runtime.accountName = acc.name;
      this.state.runtime.lastError = null;
      this.setConnectState(key, 'connected');
      await this.publish();
      return ok({ identity, accountId, name: acc.name, controlUrl: def.controlUrl });
    } finally {
      if (this.flights.get(key) === token) this.flights.delete(key);
    }
  }

  async authorize(identity, accountId, { timeoutMs, force = false } = {}) {
    if (this.disposed) return this.failResult('服务已释放');
    const pe = platformSupportError(this.platform);
    if (pe) return this.failResult(pe);
    // 身份必填：用户只选择身份，不接受技术 URL；未知身份直接拒绝，绝不猜默认
    let def;
    try { def = requireIdentityDef(identity); }
    catch (e) { return this.failResult(e?.message || '身份无效'); }
    const key = this.sessionKey(identity, accountId);
    if (this.authControllers.has(key)) {
      const cur = this.authControllers.get(key);
      return this.failResult(`该账号正在${cur.identityLabel || '授权'}中，请等待完成或先点「取消授权」`);
    }
    // 同时只允许一个授权窗口（含另一身份），避免两个登录窗口并行
    if (this.authControllers.size > 0) {
      return this.failResult('已有一次扫码授权在进行中，请先完成或点「取消授权」再切换身份');
    }
    if (this.flights.has(key)) return this.failResult('该账号正在连接中，请等待完成或先断开');
    const gate = await this.ensureActive(identity, accountId, { force });
    if (!gate.ok) return this.failResult(gate.message);
    // 重新授权会新开登录标签并关闭旧中控台页：有任务在跑时必须先停，不能悄悄把页面抽走
    const running = this.runningTasksOf(identity, accountId).filter(b => b.kind === 'task');
    if (running.length && !force) {
      const msg = `账号 ${accountId} 还有在跑的任务：${this.describeBlockers(running)}。重新授权会关闭当前中控台页面并打断它们，请先停止或用「停止并授权」`;
      return fail(Object.assign(new Error(msg), { code: 'NEED_STOP', blockers: running }));
    }
    if (running.length && force) await this.stopAllFor(identity, accountId);

    const controller = new AbortController();
    controller.identityLabel = def.label;
    controller.identity = identity;
    const epoch = gate.epoch;
    this.authControllers.set(key, controller);
    this.setConnectState(key, 'authorizing');
    try {
      // 授权必须可见窗口；会话按「身份+账号」独立分区，达人/商家不共用 cookie
      const r = await this.runtime.getSession(key, { headless: false });
      if (!isOk(r)) return this.resetConnectStateAfterFailure(identity, accountId, r.error.message);
      this.emit('auth', {
        identity, accountId,
        status: 'awaiting_scan',
        label: def.label,
        authorizeUrl: def.authorizeUrl,
        message: `已打开${def.fullLabel}授权窗口，请用抖音 App 扫码；本工具不读取账号密码。可随时点「取消授权」。`,
      });
      // 授权必须在「账号作用域」里新开标签打开登录页：
      // 抖店有小反爬，直接在当前中控台页 goto 登录地址会打乱登录页样式。
      // 新标签由 runtime.newTab(sk) 创建，sk 即「身份::账号」，绝不跨账号串用 cookie。
      const loginR = await this.deps.login(r.value.page, controller.signal, {
        ...(timeoutMs ? { timeoutMs } : {}),
        identity,
        openTab: (url) => this.runtime.newTab(key, url),
      });
      if (this.runtimeEpoch !== epoch) {
        // 期间发生了断开/切换：绝不回写账号或 authorization 状态
        await this.runtime.closeSession(key);
        this.setConnectState(key, 'disconnected');
        return fail(Object.assign(new Error('授权已被取消（期间发生了断开或切换）'), { code: 'ABORTED' }));
      }
      if (!isOk(loginR)) {
        await this.runtime.closeSession(key);
        const cancelled = controller.signal.aborted;
        const msg = cancelled ? `已取消${def.label}` : loginR.error.message;
        this.emit('auth', { identity, accountId, status: cancelled ? 'cancelled' : 'failed', label: def.label, message: msg });
        return this.resetConnectStateAfterFailure(identity, accountId, msg, cancelled ? 'disconnected' : 'failed');
      }
      await this.keepOnlySession(identity, key);
      // 登录页已换到账号作用域新标签：会话主页面同步过去（等价 browserSession.page = newPage）。
      // 不换的话，后面的「连接中控台 / 弹窗 / 发言」仍会操作那个已被关闭的旧页。
      const authPage = loginR.value && typeof loginR.value === 'object' && loginR.value.page ? loginR.value.page : null;
      if (authPage) r.value.page = authPage;
      const name = await this.deps.getAccountName(r.value.page, { identity });
      if (this.#staleForWrite(epoch)) {
        await this.runtime.closeSession(key);
        this.setConnectState(key, 'disconnected');
        return fail(Object.assign(new Error('授权已被取消（期间发生了断开或切换）'), { code: 'ABORTED' }));
      }
      const acc = this.upsertAccount(identity, accountId, name.value, def);
      // 授权成功不等于连上中控台：身份已知，但 connected 必须为 false，
      // 用户要再点「连接中控台」按身份校验（旧实现在已连接状态重新授权后会残留 connected=true）
      this.state.runtime.identity = identity;
      this.state.runtime.accountId = accountId;
      this.state.runtime.accountName = acc.name;
      this.state.runtime.authorized = true;
      this.state.runtime.connected = false;
      this.setConnectState(key, 'disconnected');
      await this.publish();
      this.emit('auth', { identity, accountId, status: 'authorized', label: def.label, name: acc.name });
      return ok({ identity, accountId, name: acc.name, authorizeUrl: def.authorizeUrl });
    } finally {
      this.authControllers.delete(key);
    }
  }

  // 释放时中止全部进行中的授权等待（不阻塞 dispose）
  cancelAllAuth() {
    // 只 abort，不 clear：紧随的 waitAuthIdle() 要等 authorize 的 finally 真正删除键，
    // 立刻 clear 会让「浏览器还没关闭就并发删盘」的竞态重新出现。
    for (const [, controller] of this.authControllers) { try { controller.abort(); } catch {} }
  }
  // 取消进行中的扫码授权：只中止「本身份+本账号」的等待并回收其浏览器
  async cancelAuthorize(identity, accountId) {
    try { requireIdentityDef(identity); }
    catch (e) { return this.failResult(e?.message || '身份无效'); }
    const sk = this.sessionKey(identity, accountId);
    const controller = this.authControllers.get(sk);
    if (!controller) return this.failResult('当前没有进行中的授权');
    controller.abort();
    return ok({ identity, accountId, cancelled: true });
  }
  // 取消任意身份下的进行中授权（仅当用户未指明身份时的显式兜底）
  async cancelAnyAuthorize(accountId) {
    const keys = [...this.authControllers.keys()].filter(k => k.endsWith(`::${accountId}`));
    if (!keys.length) return this.failResult('当前没有进行中的授权');
    for (const k of keys) { try { this.authControllers.get(k)?.abort(); } catch {} }
    return ok({ cancelled: keys.length });
  }

  // 断开：停止全部任务并回收全部会话（这是显式的「全部断开」，不是身份作用域操作）
  async disconnect() {
    this.runtimeEpoch += 1; // 作废在途 connect/authorize
    // 先中止在途扫码授权：否则断开后授权仍会完成，并重新写回 authorized/账号记录
    this.cancelAllAuth();
    const authIdle = await this.waitAuthIdle();
    // 先停开播探测，再停任务——两者都持有页面句柄，页面关掉后再停会空转
    this.stopAllLiveWatchers();
    await this.stopAllTasks();
    this.stopAllObstacles();
    try { this.ai?.stop?.(); } catch {}
    try { this.ai?.discardPending?.('disconnected'); } catch {}
    const targets = this.runtime.listSessions();
    for (const id of targets) await this.runtime.closeSession(id);
    // 全部断开：所有账号的连接状态都必须显式复位，不能让界面继续显示已连接（P1-5）
    for (const k of [...this.connectStates.keys()]) this.setConnectState(k, 'disconnected');
    this.state.runtime.connected = false;
    this.state.runtime.identity = null;
    this.state.runtime.accountId = null;
    this.state.runtime.accountName = '';
    this.state.runtime.authorized = false;
    this.clearTaskStates('');
    await this.publish();
    this.emit('auth', { status: 'disconnected' });
    return ok({ disconnected: targets.length, authIdle });
  }

  // 有界等待在途扫码授权退出（authorize 的 finally 会清 authControllers）
  async waitAuthIdle(timeoutMs = 5000) {
    const deadline = Date.now() + Math.max(0, timeoutMs);
    while (this.authControllers.size > 0 && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 20));
    }
    return this.authControllers.size === 0;
  }
  // 清掉某账号在评论流里的记录：账号被清除后不该再把它的评论留在界面上
  dropListenerPartition(identity, accountId) {
    const ls = this.state.listenerState;
    if (!ls) return;
    if (ls.partitions && typeof ls.partitions === 'object') {
      delete ls.partitions[this.sessionKey(identity, accountId)];
    }
    if (Array.isArray(ls.recent)) {
      ls.recent = ls.recent.filter(c => !(c && c.identity === identity && c.accountId === accountId));
    }
  }
  // 清空「最近一次会话」的运行态（会话没了就不该再声称已连接/已授权）
  resetRuntimeAfterPurge() {
    this.state.runtime.connected = false;
    this.state.runtime.identity = null;
    this.state.runtime.accountId = null;
    this.state.runtime.accountName = '';
    this.state.runtime.authorized = false;
  }

  // 清除：只作用于「本身份+本账号」——任务、监听、配置、账号记录、登录目录
  // 顺序铁律：先删磁盘并回读确认，再改 state。删盘失败就保留账号记录并标 purgeFailed 供重试，
  // 否则用户既看不到这条账号、也无法再对它点「清除」，登录态会永久留在磁盘上。
  async purgeAccount(identity, accountId) {
    try { requireIdentityDef(identity); }
    catch (e) { return this.failResult(e?.message || '身份无效'); }
    this.runtimeEpoch += 1; // 作废在途 connect/authorize
    const key = this.sessionKey(identity, accountId);
    // 1) 先中止该账号在途授权：授权完成后会重新写回账号与 profile
    const auth = this.authControllers.get(key);
    if (auth) {
      try { auth.abort(); } catch {}
      await this.waitAuthIdle();
    }
    // 2) 停任务/探测/遮挡/AI，并作废该账号的红包快照
    await this.stopAllFor(identity, accountId);
    this.stopLiveWatcherKey(key);
    this.stopObstacleFor(identity, accountId);
    if (this.ai?.bind && this.ai.bind.identity === identity && this.ai.bind.accountId === accountId) {
      try { this.ai.stop(); } catch {}
    }
    this.discardRedPacketsFor(identity, accountId, 'account-purged');
    // 3) 先删磁盘并回读校验。
    // 历史目录名是纯字符替换（中文/特殊字符→下划线），不同账号可能撞到同一名字；
    // 若目标 legacy 目录同时是另一个账号的历史目录，宁可保留它也不误删别人的登录态。
    let keepLegacy = false;
    try {
      const legacy = this.runtime.legacyUserDataDir(key);
      keepLegacy = this.state.accounts.some(a => {
        if (!a || a.id === accountId && a.identity === identity) return false;
        try { return this.runtime.legacyUserDataDir(this.sessionKey(a.identity, a.id)) === legacy; }
        catch { return false; }
      });
      if (keepLegacy) this.logger.warn?.('历史登录目录与其他账号重名，已保留该目录（未删除）：' + key);
    } catch {}
    const r = await this.runtime.purgeAccount(key, { keepLegacy });
    if (!isOk(r)) {
      const acc = this.findAccount(identity, accountId);
      if (acc) acc.purgeFailed = { at: Date.now(), message: r.error.message };
      await this.publish();
      return r;
    }
    // 4) 磁盘确认已删除后才改状态
    this.state.accounts = this.state.accounts.filter(a => !(a.id === accountId && a.identity === identity));
    delete this.state.configs[key];
    // 账号已删：连接状态一并移除，账号都不存在了不该留状态（P1-5）
    this.connectStates.delete(key);
    // 该账号的任务状态一并清掉：账号已删除，界面不该再显示它的任务
    this.clearTaskStates(`${key}:`);
    if (this.state.runtime.identity === identity && this.state.runtime.accountId === accountId) {
      this.state.runtime.connected = false;
      this.state.runtime.identity = null;
      this.state.runtime.accountId = null;
      this.state.runtime.accountName = '';
      this.state.runtime.authorized = false;
    }
    // 该账号的评论分区与红包 token 同步清掉（账号已不存在，界面不该再显示它的评论）
    this.dropListenerPartition(identity, accountId);
    await this.publish();
    this.emit('auth', { identity, accountId, status: 'purged' });
    return ok({ identity, accountId, purged: true });
  }

  // 全部清除：必须由用户显式选择（scope=all），不因单身份清除而触发。
  // 关键：不遍历「当前打开的会话」，而是扫描 browser-profiles 下全部目录——
  // 没打开会话的账号，磁盘登录态同样必须被删掉，否则就是假清除。
  async purgeAll() {
    this.runtimeEpoch += 1; // 作废在途 connect/authorize
    // 账号全部清除：不留任何连接状态（P1-5）
    this.connectStates.clear();
    // 1) 中止全部在途授权并等它们退出（避免授权完成后再写回账号/profile）
    this.cancelAllAuth();
    const authIdle = await this.waitAuthIdle();
    // 2) 停一切任务/探测/遮挡/AI/评论分区/红包 token
    this.stopAllLiveWatchers();
    await this.stopAllTasks();
    this.stopAllObstacles();
    try { this.ai?.stop?.(); } catch {}
    try { this.ai?.discardPending?.('purged-all'); } catch {}
    this.discardRedPackets('purged-all');
    this.state.listenerState = { recent: [], partitions: {} };
    // 3) 扫盘删除全部 profile 并逐个回读
    const r = await this.runtime.purgeAllProfiles();
    const failedDirs = isOk(r) ? [] : (r.error?.failed || []).map(f => f.dir);
    if (!isOk(r)) {
      // 只保留「目录确实没删掉」的账号记录，其余确实已清；
      // 保留的记录带 purgeFailed，用户可重试清除，不会出现「账号没了但磁盘还在」。
      const kept = this.state.accounts.filter(acc => acc.identity && failedDirs.includes(profileDirName(this.sessionKey(acc.identity, acc.id))));
      const keptKeys = new Set(kept.map(acc => this.configKey(acc.identity, acc.id)));
      this.state.accounts = kept.map(acc => ({ ...acc, purgeFailed: { at: Date.now(), message: '登录目录删除失败，可重试清除' } }));
      for (const k of Object.keys(this.state.configs)) {
        if (k === 'ai' || keptKeys.has(k)) continue;
        delete this.state.configs[k];
      }
      this.clearTaskStates('');
      this.resetRuntimeAfterPurge();
      await this.publish();
      this.emit('auth', { status: 'purged-all', failed: failedDirs.length });
      return fail(Object.assign(
        new Error(`有 ${failedDirs.length} 个账号登录目录未能删除（被占用或权限不足），已保留这些账号记录供重试；其余已清除`),
        { code: 'PURGE_FAILED', failed: failedDirs },
      ));
    }
    this.state.accounts = [];
    this.clearTaskStates('');
    this.state.configs = this.state.configs.ai ? { ai: this.state.configs.ai } : {};
    this.resetRuntimeAfterPurge();
    await this.publish();
    this.emit('auth', { status: 'purged-all' });
    return ok({ removedDirs: isOk(r) ? r.value.removed : 0, authIdle });
  }

  // ===== 商品讲解弹窗（与自动弹窗同一功能） =====
  async startPopup(identity, accountId, config) {
    try { requireIdentityDef(identity); } catch (e) { return this.failResult(e?.message || '身份无效'); }
    const act = this.assertActive(identity);
    if (!act.ok) return this.failResult(act.message);
    const s = this.sessionOf(identity, accountId);
    if (!s) return this.failResult('请先连接/授权抖音账号');
    const queue = buildQueue(config);
    if (!queue.length) return this.failResult('请至少选择一个商品');
    const k = this.key(identity, accountId, 'popup');
    if (this.tasks.get(k)?.isRunning()) return ok({ already: true });
    let index = -1, round = 0;
    // 点名并发/代次：jumpDepth 保证只有全部点名结束才恢复轮播；activeJumpEpoch 标记最新代次（P2-1）
    let jumpDepth = 0, activeJumpEpoch = 0;
    const jumpControllers = new Set(); // 在途点名的 controller，供 stop 中止（P2-1）
    // 记录「当前真正在讲解的商品」：只由 performPopup 成功置位、收尾/被取消后清空。
    // 停止时按它取消，绝不用 index 猜（index=-1 时旧实现会去取消 queue[0]，误杀用户手动开的讲解）。
    let activeItem = null;
    // 互斥/时序统一交给 popup-schedule（代次 + 单飞锁），domain 不再各自维护副本
    const gate = createPopupGate();
    const withPageLock = (fn) => gate.withLock(fn);
    const task = createIntervalTask({
      taskName: '商品讲解弹窗',
      logger: this.logger,
      // 「空档」必须真的进入调度间隔：旧实现让 gapMs 只影响「要不要取消」，
      // 实际两轮之间恒为 1 秒（createIntervalTask 的默认值），用户设 5000ms 也无效。
      getConfig: () => {
        // 单品空档优先（P2-1）：sequential 下预知下一轮将选中的商品，用它的 gapMs；
        // 否则退回全局 config.gapMs，再兜底 FALLBACK_GAP_MS；最小 1ms 保护不突破全局下限。
        const loopMode = config.loopMode || 'sequential';
        let g;
        if (loopMode === 'sequential' && queue.length) {
          const next = queue[(index + 1) % queue.length];
          if (next && Number.isFinite(next.gapMs) && next.gapMs >= 0) g = next.gapMs;
        }
        if (g === undefined) g = Number.isFinite(config?.gapMs) && config.gapMs >= 0 ? config.gapMs : FALLBACK_GAP_MS;
        return { ...config, scheduler: { interval: Math.max(1, g) } };
      },
      execute: async (signal, cfg) => {
        // 越过过去的执行一律跳过（点名/跳转已接手页面）
        if (signal?.aborted) return fail(Abort());
        const epochAtStart = gate.epoch;
        const sel = selectNext(cfg.loopMode || 'sequential', queue, index);
        if (!sel) return fail(new Error('商品队列为空'));
        if (!gate.stillCurrent(epochAtStart, signal)) return ok(true); // 被点名抢占，本轮不启动
        index = sel.index;
        const item = sel.item;
        const r = await runWithRetry(
          () => withPageLock(() => this.deps.performPopup(s.page, item.id, signal)),
          {
            signal, maxRetries: 3, retryDelay: 1000, logger: this.logger,
            // 讲解是 toggle 语义：只有「元素没找到/不可用」这类没产生副作用的失败才可重试。
            // 把 ContentMismatch 也重试，会在「已切到取消讲解」时再点一次，把取消当成开启。
            shouldRetry: (e) => e?.name === 'ElementNotFoundError' || e?.name === 'ElementDisabledError',
            onRetryError: (e) => this.emit('warn', { message: `讲解失败，重试中：${e.message}` }),
          },
        );
        if (!isOk(r)) return r;
        activeItem = item;
        this.emit('popup', { identity, accountId, goodsId: item.id, goodsName: item.name, index: index + 1, total: queue.length, round, phase: 'displaying' });
        if (item.displayMs > 0) {
          const { sleep } = await import('./tasks.mjs');
          try { await sleep(item.displayMs, signal); } catch { return fail(Abort()); }
          // 收尾前必须复查：点名/跳转已接手时，绝不 cancel 正在讲解的目标
          if (shouldCancelAfterDisplay({ epochAtStart, gate, signal, item })) {
            await withPageLock(async () => {
              if (!shouldCancelAfterDisplay({ epochAtStart, gate, signal, item })) return;
              const c = await this.deps.cancelPopup(s.page, item.id, signal);
              if (isFail(c)) this.logger.warn(`取消讲解失败：${c.error.message}`);
              else activeItem = null;
            });
          }
        }
        if (!gate.stillCurrent(epochAtStart, signal)) return ok(true); // 收尾被抢占，不再推进轮次
        round++;
        if (round % queue.length === 0) round = 0;
        this.emit('popup', { identity, accountId, index: index + 1, total: queue.length, round, phase: 'gap' });
        return ok(true);
      },
      onEvent: (e) => {
        if (e.type === 'running') this.setTaskState(identity, accountId, 'popup', 'running');
        if (e.type === 'stopped') {
          this.setTaskState(identity, accountId, 'popup', 'stopped', { reason: e.reason, error: e.error });
          // 熔断/异常停止与手动停止同等对待——没有任务就不许继续遮挡轮询
          this.refreshObstacle(identity, accountId);
        }
      },
      // 停止清理：只取消「确实在讲解」的那一件，并且走页面锁 + 5 秒上限。
      // 失败要抛出（由 createIntervalTask 记录 stopCleanupFailed），不能悄悄当作已停干净。
      onStop: async () => {
        // 停止必须中止在途点名：否则用户点停止后，点名仍会跑完 90s 并继续点击（P2-1）
        for (const c of jumpControllers) { try { c.abort(); } catch {} }
        const target = activeItem;
        activeItem = null;
        if (!target) return;
        const c = await withTimeoutResult(
          withPageLock(() => this.deps.cancelPopup(s.page, target.id, undefined)),
          5000,
          `取消讲解「${target.name || target.id}」超时`,
        );
        if (!isOk(c)) throw new Error(`停止时取消当前讲解失败：${c.error.message}`);
      },
    });
    // 点名：定位用户选中序号 → 取消当前讲解（若不同）→ 对目标执行真实 performPopup
    task.jump = async (position) => {
      // 抢占当前轮播：递增代次使在飞轮播的收尾作废，并「暂停」而不是立刻起新一轮——
      // 旧实现用 updateConfig()，新 tick 会立刻和点名抢同一把页面锁，可能先讲一次别的商品。
      const myEpoch = gate.bumpJump();
      activeJumpEpoch = myEpoch; // 最新点名代次：只有它结束时才恢复轮播（P2-1）
      jumpDepth += 1;
      task.suspend();
      const controller = new AbortController();
      jumpControllers.add(controller); // 登记：stop 时一并中止（P2-1）
      const timer = setTimeout(() => controller.abort(), 90000);
      try {
        const r = await withPageLock(() => performJump({
          queue, position, currentIndex: index, page: s.page, signal: controller.signal,
          performPopup: this.deps.performPopup, cancelPopup: this.deps.cancelPopup,
          emit: this.emit, identity, accountId, logger: this.logger,
        }));
        // 被 stop 中止：立即以 Abort 收尾，不再执行后续点击、不写回结果（P2-1）
        if (controller.signal.aborted || (r && r.error && isAbort(r.error))) return fail(Abort());
        if (jumpIsPreempted(myEpoch, gate)) return fail(new Error('点名被新的操作抢占，已作废'));
        if (isOk(r)) {
          index = r.value.position - 1;
          round = 0;
          activeItem = queue[index] || null;
          await this.publish();
        }
        return r;
      } finally {
        clearTimeout(timer);
        jumpControllers.delete(controller);
        jumpDepth -= 1;
        // 只有全部点名都结束、且本次代次未被更新的点名抢占时才恢复轮播（P2-1）：
        // 旧实现每次 finally 无条件 resume，导致并发点名时先完成的那个提前恢复轮播。
        if (jumpDepth === 0 && myEpoch === activeJumpEpoch) task.resume();
      }
    };
    this.tasks.set(k, task);
    task.start();
    // 商品讲解是遮挡弹窗最常出现的场景（「讲解录制及分发」引导就是讲着讲着弹出来的）：
    // 它必须和其它任务一样在同一条遮挡生命周期里，否则只跑讲解时守卫永远不轮询。
    this.refreshObstacle(identity, accountId);
    await this.publish();
    return ok({ started: true, total: queue.length, identity, accountId });
  }
  // 带配置启动（供 /api/popup/start 使用）：先校验，再保存，最后启动。
  // 顺序铁律（P2-25/P2-30）：
  //   1) 身份/会话/配置不合法 → 直接失败，绝不先写盘（旧实现先 save 再校验，坏配置会覆盖好的）；
  //   2) 任务已在运行 → 拒绝覆盖（运行中的任务用的是旧配置，写盘只会「下次重启突然生效」）；
  //   3) 保存失败 → 不启动（否则任务用内存配置跑起来，重启即丢）。
  async startPopupWithConfig(identity, accountId, config) {
    try { requireIdentityDef(identity); }
    catch (e) { return this.failResult(e?.message || '身份无效'); }
    const act = this.assertActive(identity);
    if (!act.ok) return this.failResult(act.message);
    if (!this.sessionOf(identity, accountId)) return this.failResult('请先连接/授权抖音账号');
    if (this.tasks.get(this.key(identity, accountId, 'popup'))?.isRunning()) {
      return this.failResult('商品讲解正在运行：请先停止再修改配置（运行中的任务仍使用旧配置，本次未保存）', 'TASK_RUNNING');
    }
    const queue = buildQueue(config);
    if (!queue.length) return this.failResult('请至少选择一个商品（本次配置未保存）');
    const saved = await this.saveConfig(identity, accountId, { popup: config });
    if (!isOk(saved)) return saved;
    return this.startPopup(identity, accountId, config);
  }
  // 点名：必须真正定位到用户选中的队列商品并执行真实讲解，不能只发事件改文字
  async jumpTo(identity, accountId, position) {
    try { requireIdentityDef(identity); } catch (e) { return this.failResult(e?.message || '身份无效'); }
    const act = this.assertActive(identity);
    if (!act.ok) return this.failResult(act.message);
    const task = this.tasks.get(this.key(identity, accountId, 'popup'));
    if (!task?.isRunning()) return this.failResult('弹窗任务未运行，请先点「开始讲解」');
    if (typeof task.jump !== 'function') return this.failResult('当前弹窗任务不支持点名');
    const pos = Number(position);
    if (!Number.isInteger(pos) || pos < 1) return this.failResult('点名序号必须是正整数');
    const r = await task.jump(pos);
    if (!isOk(r)) return this.failResult(r.error.message);
    this.emit('popup', { identity, accountId, phase: 'jump', ...r.value });
    return ok(r.value);
  }
  async fetchGoods(identity, accountId) {
    try { requireIdentityDef(identity); } catch (e) { return this.failResult(e?.message || '身份无效'); }
    const act = this.assertActive(identity);
    if (!act.ok) return this.failResult(act.message);
    const s = this.sessionOf(identity, accountId);
    if (!s) return this.failResult('请先连接/授权抖音账号');
    const r = await this.deps.fetchGoodsList(s.page);
    return isOk(r) ? ok(r.value) : this.failResult(r.error.message);
  }

  // ===== 自动发言 =====
  async startAutoComment(identity, accountId, config) {
    try { requireIdentityDef(identity); } catch (e) { return this.failResult(e?.message || '身份无效'); }
    const act = this.assertActive(identity);
    if (!act.ok) return this.failResult(act.message);
    const s = this.sessionOf(identity, accountId);
    if (!s) return this.failResult('请先连接/授权抖音账号');
    const prepared = prepareMessages(config);
    if (!isOk(prepared)) return this.failResult(prepared.error.message);
    const k = this.key(identity, accountId, 'comment');
    if (this.tasks.get(k)?.isRunning()) return ok({ already: true });
    // 执行期必须用「过滤后的」话术数组：旧实现只拿 prepared 做校验，
    // 执行仍按原始数组轮播，空白项会被当成一条真实话术去发（并触发重试/熔断）。
    const execConfig = { ...config, messages: prepared.value };
    let idx = -1;
    const task = createIntervalTask({
      taskName: '自动发言', logger: this.logger, getConfig: () => execConfig,
      execute: async (signal) => {
        if (!execConfig.messages.length) return ok(true);
        idx = nextIndex(execConfig, idx);
        const msg = execConfig.messages[idx];
        const content = renderMessage(msg.content, execConfig.extraSpaces);
        // 渲染后再校验长度：变体替换与随机空格会把 50 字撑到 56+，平台会截断/拒绝
        if (content.length > RENDERED_MESSAGE_MAX) {
          this.emit('warn', { message: `第 ${idx + 1} 条话术渲染后 ${content.length} 字，超过 ${RENDERED_MESSAGE_MAX} 字上限，已跳过` });
          return ok(true);
        }
        const r = await runWithRetry(
          () => this.deps.postComment(s.page, content, { pinTop: msg.pinTop, signal }),
          {
            signal, maxRetries: 3, retryDelay: 1000, logger: this.logger,
            // 未确认不重试（可能重复对外发言）；空话术也不重试（重试 4 次只会卡住整个轮播）
            shouldRetry: (e) => !isSendUnconfirmed(e) && e?.name !== 'EmptyCommentError',
          },
        );
        if (isOk(r)) this.emit('comment', { identity, accountId, content, index: idx + 1, total: execConfig.messages.length, pinned: r.value });
        if (isFail(r) && isSendUnconfirmed(r.error)) {
          // 结果未确认：立刻停掉本任务（不继续发），把这条标成待人工核查，绝不当成已发送
          this.setTaskState(identity, accountId, 'comment', 'stopped', { reason: 'unconfirmed', error: r.error.message });
          this.emit('comment', { identity, accountId, content, unconfirmed: true, message: r.error.message });
          // 不能在 execute 内 await stop()：stop 会等本轮 inFlight（正是自己）→ 15s 自锁。
          // 异步触发且 waitIdle=false，reason 保留 unconfirmed，不用 manual 覆盖告警态。
          try { void task.stop({ waitIdle: false, reason: 'unconfirmed', error: r.error.message }); } catch {}
          return ok({ unconfirmed: true });
        }
        return r;
      },
      onEvent: (e) => {
        if (e.type === 'running') this.setTaskState(identity, accountId, 'comment', 'running');
        if (e.type === 'stopped') {
          this.setTaskState(identity, accountId, 'comment', 'stopped', { reason: e.reason, error: e.error });
          // 熔断/异常停止后立即停遮挡轮询
          this.refreshObstacle(identity, accountId);
        }
      },
    });
    this.tasks.set(k, task); task.start(); this.refreshObstacle(identity, accountId); await this.publish();
    return ok({ started: true, identity, accountId });
  }
  // 带配置启动自动发言：与弹窗同一顺序（校验 → 保存 → 启动），空白话术在第 1 步就被拒，
  // 不会先把空配置写盘再报错。
  async startCommentWithConfig(identity, accountId, config) {
    try { requireIdentityDef(identity); }
    catch (e) { return this.failResult(e?.message || '身份无效'); }
    const act = this.assertActive(identity);
    if (!act.ok) return this.failResult(act.message);
    if (!this.sessionOf(identity, accountId)) return this.failResult('请先连接/授权抖音账号');
    if (this.tasks.get(this.key(identity, accountId, 'comment'))?.isRunning()) {
      return this.failResult('自动发言正在运行：请先停止再修改配置（运行中的任务仍使用旧配置，本次未保存）', 'TASK_RUNNING');
    }
    const prepared = prepareMessages(config);
    if (!isOk(prepared)) return this.failResult(prepared.error.message + '（本次配置未保存）');
    const saved = await this.saveConfig(identity, accountId, { comment: config });
    if (!isOk(saved)) return saved;
    return this.startAutoComment(identity, accountId, config);
  }
  async sendBatch(identity, accountId, messages, count = 1, { signal, delayMs = 500 } = {}) {
    try { requireIdentityDef(identity); } catch (e) { return this.failResult(e?.message || '身份无效'); }
    const act = this.assertActive(identity);
    if (!act.ok) return this.failResult(act.message);
    const s = this.sessionOf(identity, accountId);
    if (!s) return this.failResult('请先连接/授权抖音账号');
    // 严格入参：非数组会让 String(m) 变成 "undefined"/"[object Object]" 直接发出去；
    // 非字符串项一律拒收，绝不替用户猜内容。
    if (!Array.isArray(messages)) return this.failResult('messages 必须是字符串数组', 'BAD_MESSAGES');
    const list = [];
    for (const m of messages) {
      if (typeof m !== 'string') return this.failResult('messages 里每一项都必须是字符串', 'BAD_MESSAGES');
      const t = m.trim();
      if (t) list.push(t);
    }
    if (!list.length) return this.failResult('请提供要发送的内容');
    const n = Math.max(1, Math.min(100, Number(count) || 1));
    const gap = Number.isFinite(delayMs) && delayMs >= 0 ? delayMs : 500;
    let sent = 0;
    for (let i = 0; i < n; i++) {
      for (const m of list) {
        // 条间节流：连续上百条会在几秒内触发平台风控，也给「停止」留出生效窗口
        if (sent > 0 && gap > 0) {
          const waited = await abortableDelay(gap, signal);
          if (!isOk(waited)) return this.failResult(`已发送 ${sent} 条后取消，剩余未发送`, 'BATCH_CANCELLED');
        }
        if (signal?.aborted) return this.failResult(`已发送 ${sent} 条后取消，剩余未发送`, 'BATCH_CANCELLED');
        const r = await this.deps.postComment(s.page, m, { signal });
        if (isOk(r)) { sent++; continue; }
        if (isSendUnconfirmed(r.error)) {
          // 已确认发出去几条、这一条状态未知：如实分开报，且不再继续发后面的
          return this.sendUnconfirmed(
            `已确认发送 ${sent} 条；第 ${sent + 1} 条发送结果未确认（可能已发出，也可能未发出），` +
            '请到中控台核查后再继续，后续内容未发送',
          );
        }
        return this.failResult(r.error.message);
      }
    }
    this.emit('comment', { identity, accountId, content: `批量发送 ${sent} 条`, index: sent, total: sent });
    return ok({ sent, identity, accountId });
  }

  // ===== 评论监听 =====
  async startListener(identity, accountId, config) {
    try { requireIdentityDef(identity); } catch (e) { return this.failResult(e?.message || '身份无效'); }
    const act = this.assertActive(identity);
    if (!act.ok) return this.failResult(act.message);
    const s = this.sessionOf(identity, accountId);
    if (!s) return this.failResult('请先连接/授权抖音账号');
    const k = this.key(identity, accountId, 'listener');
    if (this.tasks.get(k)?.isRunning()) return ok({ already: true });
    const source = config.source || 'control';
    const cleanupKey = `${k}:cleanup`;
    let stopFn;
    if (source === 'compass') {
      const r = await this.deps.startCompassListener(s.page, s.context, c => this.onComment(identity, accountId, c), (lvl, msg) => this.emit('warn', { message: msg }));
      if (!isOk(r)) return this.failResult(r.error.message);
      const handle = r.value;
      stopFn = () => { try { handle?.stop?.(); } catch {} };
    } else {
      // 中控台监听返回的是「解绑函数」本身，不是 { stop } 对象：
      // 旧代码统一按 .stop?.() 调用，导致 response 监听从未解绑（真实泄漏）。
      const ret = this.deps.startControlListener(s.page, c => this.onComment(identity, accountId, c), (lvl, msg) => this.emit('warn', { message: msg }));
      stopFn = typeof ret === 'function'
        ? () => { try { ret(); } catch {} }
        : () => { try { ret?.stop?.(); } catch {} };
    }
    this.stopFns.set(cleanupKey, stopFn);
    const task = createIntervalTask({
      taskName: '评论监听', logger: this.logger, getConfig: () => config,
      execute: async (signal) => {
        // 监听器在 response 事件上工作；这里保持任务态并检查页面存活
        if (!s.page || s.page.isClosed()) return fail(new Error('监听页面已关闭'));
        // 保活等待必须可中断：否则停止监听要卡顿最多 3 秒，期间页面还在收评论。
        await new Promise((resolve, reject) => {
          if (signal?.aborted) return reject(new DOMException('已取消', 'AbortError'));
          const onAbort = () => { clearTimeout(t); reject(new DOMException('已取消', 'AbortError')); };
          const t = setTimeout(() => { signal?.removeEventListener?.('abort', onAbort); resolve(); }, 3000);
          signal?.addEventListener?.('abort', onAbort, { once: true });
        });
        return ok(true);
      },
      onEvent: (e) => {
        if (e.type === 'running') this.setTaskState(identity, accountId, 'listener', 'running', { source });
        if (e.type === 'stopped') {
          this.setTaskState(identity, accountId, 'listener', 'stopped', { reason: e.reason, error: e.error });
          // 监听异常停止同样收掉遮挡轮询
          this.refreshObstacle(identity, accountId);
        }
      },
      onStop: async () => { const fn = this.stopFns.get(cleanupKey); if (fn) { fn(); this.stopFns.delete(cleanupKey); } },
    });
    this.tasks.set(k, task); task.start(); this.refreshObstacle(identity, accountId); await this.publish();
    return ok({ started: true, source, identity, accountId });
  }
  onComment(identity, accountId, comment) {
    // AI 闭环：评论带着「来源身份+账号」进入，AI 只处理绑定到同一路中控台的评论
    void this.ai?.onComment?.(comment, { identity, accountId })
      .catch?.(e => this.logger.warn('AI 回复流程异常：' + (e?.message || String(e))));
    const ls = this.state.listenerState ||= { recent: [] };
    const key = this.sessionKey(identity, accountId);
    // 评论流按「身份::账号」分区：换账号/清除后不能把上一路直播间的观众评论留在界面上
    ls.partitions = ls.partitions && typeof ls.partitions === 'object' ? ls.partitions : {};
    const part = Array.isArray(ls.partitions[key]) ? ls.partitions[key] : [];
    part.push({ ...comment, identity, accountId });
    ls.partitions[key] = part.slice(-50);
    // 旧的全局 recent 仍维护最近 50 条（诊断/老客户端兼容），但展示只读分区
    ls.recent = Array.isArray(ls.recent) ? ls.recent : [];
    ls.recent.push({ ...comment, identity, accountId });
    if (ls.recent.length > 50) ls.recent = ls.recent.slice(-50);
    this.emit('comment', { identity, accountId, ...comment });
    this.persist().catch(() => {});
  }
  // 当前活动账号的评论流（分区优先；旧状态没有分区时按来源字段过滤，绝不串号）
  listenerRecent(identity, accountId) {
    if (!identity || !accountId) return [];
    const ls = this.state.listenerState || {};
    const key = this.sessionKey(identity, accountId);
    if (ls.partitions && Array.isArray(ls.partitions[key])) return ls.partitions[key].slice(-30);
    return (Array.isArray(ls.recent) ? ls.recent : [])
      .filter(c => c && c.identity === identity && c.accountId === accountId)
      .slice(-30);
  }
  // 手动回复：必须显式身份，绝不按 accountId 反推
  async reply(identity, accountId, content) {
    return this.sendBatch(identity, accountId, [content], 1);
  }

  // ===== 商品自动上车/上下架（与商品讲解弹窗分开）=====
  async shelfListAvailable(identity, accountId) {
    try { requireIdentityDef(identity); } catch (e) { return this.failResult(e?.message || '身份无效'); }
    const act = this.assertActive(identity);
    if (!act.ok) return this.failResult(act.message);
    const s = this.sessionOf(identity, accountId);
    if (!s) return this.failResult('请先连接/授权抖音账号');
    const r = await this.deps.listAvailable(s.page);
    return isOk(r) ? ok({ items: r.value }) : this.failResult(r.error.message);
  }
  async shelfListLive(identity, accountId) {
    try { requireIdentityDef(identity); } catch (e) { return this.failResult(e?.message || '身份无效'); }
    const act = this.assertActive(identity);
    if (!act.ok) return this.failResult(act.message);
    const s = this.sessionOf(identity, accountId);
    if (!s) return this.failResult('请先连接/授权抖音账号');
    const r = await this.deps.listLive(s.page);
    return isOk(r) ? ok({ items: r.value }) : this.failResult(r.error.message);
  }
  async shelfAdd(identity, accountId, ids) {
    try { requireIdentityDef(identity); } catch (e) { return this.failResult(e?.message || '身份无效'); }
    const act = this.assertActive(identity);
    if (!act.ok) return this.failResult(act.message);
    const s = this.sessionOf(identity, accountId);
    if (!s) return this.failResult('请先连接/授权抖音账号');
    if (!Array.isArray(ids) || ids.length === 0) return this.failResult('请提供要加车的商品链接或款号');
    const r = await this.deps.addGoods(s.page, ids.map(String));
    if (!isOk(r)) return this.failResult(r.error.message);
    this.state.runtime.lastShelfReport = r.value;
    await this.publish();
    this.emit('shelf', { identity, accountId, phase: 'added', report: r.value });
    return ok(r.value);
  }
  async shelfRemove(identity, accountId, ids) {
    try { requireIdentityDef(identity); } catch (e) { return this.failResult(e?.message || '身份无效'); }
    const act = this.assertActive(identity);
    if (!act.ok) return this.failResult(act.message);
    const s = this.sessionOf(identity, accountId);
    if (!s) return this.failResult('请先连接/授权抖音账号');
    if (!Array.isArray(ids) || ids.length === 0) return this.failResult('请提供要移出的商品序号或商品 ID');
    // 仅由 Client 二次确认后显式调用一次；点击后一律回查车内商品
    const r = await this.deps.removeGoods(s.page, ids, { logger: this.logger });
    if (!isOk(r)) return this.failResult(r.error.message);
    this.state.runtime.lastShelfReport = r.value;
    await this.publish();
    this.emit('shelf', { identity, accountId, phase: 'removed', report: r.value });
    return ok(r.value);
  }

  // ===== AI 自动回复（内置订阅 Agent 优先）=====
  async persistAi() {
    const snap = this.ai.snapshot();
    this.state.configs = { ...this.state.configs, ai: {
      enabled: snap.enabled, autoSend: snap.autoSend, model: snap.model, prompt: snap.prompt,
      triggerKeywords: snap.triggerKeywords, excludeKeywords: snap.excludeKeywords,
      perMinute: snap.perMinute, maxConcurrent: snap.maxConcurrent,
      bind: this.ai.bind || null,
    } };
    await this.publish();
    this.emit('ai-config', { config: snap });
  }
  async aiSetConfig(patch) {
    // 剥离 enabled：保存配置绝不能绕过 aiStart()/aiStop() 的身份/会话/绑定校验。
    const safe = { ...(patch || {}) };
    delete safe.enabled;
    try { this.ai.setConfig(safe); }
    catch (e) { return this.failResult(e?.message || 'AI 配置无效'); }
    await this.persistAi();
    return ok(this.ai.snapshot());
  }
  // 独立启动：必须绑定到一条已连接的中控台，AI 只对该身份+账号的评论生效
  async aiStart(identity, accountId) {
    let def;
    try { def = requireIdentityDef(identity); }
    catch (e) { return this.failResult(e?.message || '身份无效'); }
    const act = this.assertActive(identity);
    if (!act.ok) return this.failResult(act.message);
    const s = this.sessionOf(identity, accountId);
    if (!s) return this.failResult(`请先连接${def.fullLabel}中控台，再启动 AI 回复`);
    try {
      this.ai.start({ identity, accountId });
    } catch (e) {
      // 已在运行且绑定另一路中控台：拒绝静默改绑
      return this.failResult(e?.message || 'AI 回复正在运行，请先停止', 'AI_RUNNING');
    }
    await this.persistAi();
    return ok(this.ai.snapshot());
  }
  async aiStop() {
    this.ai.stop();
    await this.persistAi();
    return ok(this.ai.snapshot());
  }
  // 确认发送：按候选回复自带的身份+账号解析会话，绝不使用当前绑定或全局指针
  async aiConfirm(id) {
    const r = await this.ai.confirm(String(id));
    // code 必须透传：前端要靠 SEND_UNCONFIRMED 把结果显示成「待人工核查」而不是普通失败
    return isOk(r) ? ok(r.value) : this.failResult(r.error.message, r.error.code);
  }
  async aiReject(id) { this.ai.reject(String(id)); return ok(true); }
  async aiModels() {
    if (!this.agent || typeof this.agent.models !== 'function') return fail(new Error('当前 Host 未提供模型目录'));
    try { const m = await this.agent.models(); return ok(m); } catch (e) { return this.failResult(e?.message || '读取模型目录失败'); }
  }

  // ===== 开播状态探测 + 开播/下播自动启停 =====
  // 开播探测与自动启停的语义：
  //   - 探测只读（isLive 看直播标签），不产生任何对外业务动作；
  //   - 边沿经三层去抖确认后才编排一次，同一状态重复上报被去重表拦下；
  //   - 编排调用的是用户已保存的任务配置，未保存就不启动并如实记为失败。
  liveConfigOf(identity, accountId) {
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
  liveKeyOf(identity, accountId) { return this.sessionKey(identity, accountId); }
  liveSnapshot() {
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
  redPacketSnapshot() {
    const list = [];
    for (const [token, item] of this.pendingRedPacket) {
      list.push({ token, identity: item.identity, accountId: item.accountId, expectation: item.expectation, at: item.at });
    }
    return {
      pending: list,
      // 不可逆标记：投放/作废一旦发生就置位，直到用户人工核查后显式清除
      irreversible: this.state.runtime.irreversible || null,
    };
  }
  liveWatcherFor(identity, accountId) {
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
  async setAutoStartConfig(identity, accountId, patch) {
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
      await this.#evaluateAutoStartNow(identity, accountId);
    }
    return ok(next);
  }
  async startLiveWatch(identity, accountId, patch) {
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
  async stopLiveWatch(identity, accountId) {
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
  async handleLiveEdge(key, live, meta) {
    return this.#runAutoStart(key, live, meta, key);
  }

  // 启用 autoStart 时，若 watcher 已锁存直播中，按「用户动作代次」主动求值一次（P1-6）。
  // 去重键带 configEpoch：同一次关→开内的重复调用被去重，用户再次关→开才放行——不清空去重表。
  async #evaluateAutoStartNow(identity, accountId) {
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
    return this.#runAutoStart(key, true, { baseline: false }, dedupKey);
  }

  // 开播/下播编排的共用决策链：plan → claim → 起停 → 发一次动作事件。
  // dedupKey 默认用会话键（真实边沿）；主动求值传带 configEpoch 的键，使同一用户动作只放行一次。
  async #runAutoStart(key, live, meta, dedupKey) {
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

  // ===== 红包 / 福袋投放（不可逆业务动作）=====
  // 两条铁律：
  //   1. 预览只读，金额读不到就不许投放；
  //   2. 投放必须用「本次预览」发出的一次性 token，且最近发生过不可逆操作时一律拒绝重试。
  async previewRedPacket(identity, accountId) {
    try { requireIdentityDef(identity); } catch (e) { return this.failResult(e?.message || '身份无效'); }
    const act = this.assertActive(identity);
    if (!act.ok) return this.failResult(act.message);
    const s = this.sessionOf(identity, accountId);
    if (!s || !s.page) return this.failResult('请先连接抖音中控台，再预览红包');
    if (this.state.runtime.irreversible) {
      return this.failResult('上一次红包操作已发生不可逆动作（作废或投放），请先到中控台人工核查当前红包状态，再点「我已核查」清除标记');
    }
    const r = await this.deps.previewRedPacket(s.page, { sleep: abortableDelay });
    if (!isOk(r)) return this.failResult(r.error.message);
    const preview = r.value || {};
    if (!isValidExpectation({ identity: preview.identity, amount: preview.amount, count: preview.count })) {
      return this.failResult('预览到的红包金额/身份不可用（金额未读到或为 0）：为避免误投放，本工具不允许确认');
    }
    // 新预览到来前清理：过期项 + 同账号旧预览（同账号重预览后，旧快照不该还能投放）
    this.prunePendingRedPackets();
    const token = 'rp-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
    this.pendingRedPacket.set(token, {
      identity, accountId, at: Date.now(),
      expiresAt: Date.now() + RED_PACKET_TOKEN_TTL_MS,
      expectation: { identity: preview.identity, amount: preview.amount, count: preview.count ?? null },
    });
    for (const [k, item] of [...this.pendingRedPacket]) {
      if (k !== token && item.identity === identity && item.accountId === accountId) this.pendingRedPacket.delete(k);
    }
    // 上限兜底：token 只增不减会让预览无限堆积
    while (this.pendingRedPacket.size > RED_PACKET_TOKEN_MAX) {
      const oldest = [...this.pendingRedPacket.entries()].sort((a, b) => (a[1].at || 0) - (b[1].at || 0))[0];
      if (!oldest) break;
      this.pendingRedPacket.delete(oldest[0]);
    }
    await this.publish();
    return ok({ token, expiresAt: Date.now() + RED_PACKET_TOKEN_TTL_MS, ttlMs: RED_PACKET_TOKEN_TTL_MS, ...preview });
  }
  async sendRedPacket(identity, accountId, { token, duration, confirm } = {}) {
    try { requireIdentityDef(identity); } catch (e) { return this.failResult(e?.message || '身份无效'); }
    const act = this.assertActive(identity);
    if (!act.ok) return this.failResult(act.message);
    if (confirm !== true) return this.failResult('投放红包不可撤回，必须显式确认后再提交');
    if (this.state.runtime.irreversible) {
      return this.failResult('上一次红包操作已发生不可逆动作，请先人工核查并点「我已核查」清除标记，再重新预览投放');
    }
    const tokenKey = String(token || '');
    const pending = this.pendingRedPacket.get(tokenKey);
    if (!pending) return this.failResult('预览已失效：请重新预览并在预览结果上确认投放');
    // 先校验身份/账号/时效，再消费：不匹配时保留 token，
    // 用户切回正确账号仍能用这份预览（旧实现先 delete，误点一下就白预览了）。
    if (pending.identity !== identity || pending.accountId !== accountId) {
      return this.failResult('预览与当前身份/账号不一致：请切回该账号再投放（本次未消费这份预览）');
    }
    if (pending.expiresAt && Date.now() > pending.expiresAt) {
      this.pendingRedPacket.delete(tokenKey);
      return this.failResult('预览已过期（有效期 ' + Math.round(RED_PACKET_TOKEN_TTL_MS / 1000) + ' 秒）：请重新预览后再投放');
    }
    // 一次性：校验通过后立即消费，避免用同一份快照反复提交
    this.pendingRedPacket.delete(tokenKey);
    const s = this.sessionOf(identity, accountId);
    if (!s || !s.page) return this.failResult('请先连接抖音中控台，再投放红包');

    let irreversible = false;
    const res = await this.deps.sendRedPacket(s.page, {
      duration: String(duration || ''),
      expectation: pending.expectation,
      sleep: abortableDelay,
      onIrreversible: () => {
        irreversible = true;
        // 不可逆事实必须立刻落盘：后续即使任务被取消也要留下"需要人工核查"
        this.state.runtime.irreversible = {
          kind: 'red-packet', at: Date.now(), identity, accountId,
          expectation: pending.expectation,
        };
        this.emit('red-packet', { identity, accountId, irreversible: true, expectation: pending.expectation });
        void this.publish().catch(() => {});
      },
    });
    // 结果优先，落盘其次：Store 写失败不能把「明确的业务失败」变成含糊的 500，
    // 也不能抹掉「已发生不可逆操作」这个更重要的信息。
    let persistError = null;
    try { await this.publish(); } catch (e) { persistError = e?.message || String(e); }
    if (!isOk(res)) {
      // 模块层在提交点上已给出"不可逆需人工核查"的准确表述：不重复追加，
      // 但仍以本地回调状态兜底（防止未来模块漏报时 domain 侧把它说成普通失败）
      let msg = irreversible && !/不可逆/.test(res.error.message)
        ? res.error.message + '（已发生不可逆操作：作废或投放已提交，请到中控台人工核查红包状态）'
        : res.error.message;
      if (persistError) msg += '（状态落盘失败：' + persistError + '，重启后可能丢失本次标记，请优先到中控台核查）';
      return this.failResult(msg);
    }
    if (persistError) {
      this.logger.warn('红包结果已返回但状态落盘失败：' + persistError);
      return ok({ ...(res.value || {}), irreversible, persistError });
    }
    return ok({ ...(res.value || {}), irreversible });
  }
  // 人工核查后清除不可逆标记（唯一清除入口，必须由用户显式调用并指明身份）。
  //
  // 为什么必须带身份：达人与抖店商家共用同一个 state 文件，标记却是「某个账号的红包
  // 刚被作废/投放」这一具体事实。若不带身份就能清，B 身份可以一键抹掉 A 身份的警告，
  // A 再预览时就会以为"没人被阻断"——这正是跨身份串号。
  // 兼容旧状态：早期状态里可能没有 identity 字段，此时按"当前活动身份"认定归属，
  // 仍要求调用方显式给出身份，绝不做无身份清除。
  async clearIrreversible(identity, accountId) {
    // 先自己判一次，给用户可读的提示；不要让 requireIdentityDef 的
    // "未知身份：undefined（只接受 talent / merchant）" 这种内部措辞直接暴露到界面
    if (!isKnownIdentity(identity)) {
      return this.failResult('请先选择身份（达人（巨量百应）或抖店商家）后再清除不可逆标记：标记属于具体身份，不能用另一个身份清除');
    }
    try { requireIdentityDef(identity); }
    catch (e) { return this.failResult(e?.message || '身份无效'); }
    const flag = this.state.runtime.irreversible;
    if (!flag) return ok({ cleared: false, reason: 'none' });
    const owner = isKnownIdentity(flag.identity) ? flag.identity : this.activeIdentity();
    if (owner && owner !== identity) {
      return this.failResult('当前不可逆标记属于' + IDENTITY_DEFS[owner].fullLabel + '：请切换回该身份、人工核查后再清除，不能用另一身份清掉它的警告');
    }
    // 账号也必须对上：同身份下另一个账号不能清掉这条警告（标记属于某个账号的具体事实）。
    // 历史数据缺 accountId 时按当前活动账号兼容。
    const ownerAccount = typeof flag.accountId === 'string' && flag.accountId ? flag.accountId : this.activeAccountId();
    // 标记有归属账号时，调用方省略/传空 accountId 一律拒绝：不能绕过账号归属校验。
    if (ownerAccount && (!accountId || ownerAccount !== accountId)) {
      return this.failResult('当前不可逆标记属于账号 ' + ownerAccount + '：请切回该账号、人工核查后再清除，不能用账号 ' + accountId + ' 清掉它的警告');
    }
    this.state.runtime.irreversible = null;
    await this.publish();
    return ok({ cleared: true, owner: owner || identity, accountId: ownerAccount || accountId || null });
  }
  // 清掉已过期的预览 token（每次预览/投放前调用，避免过期项长期留在快照里）
  prunePendingRedPackets(now = Date.now()) {
    let n = 0;
    for (const [token, item] of [...this.pendingRedPacket]) {
      if (item.expiresAt && now > item.expiresAt) { this.pendingRedPacket.delete(token); n++; }
    }
    return n;
  }
  // 按账号作废红包预览 token：清除/换账号只影响该账号，不牵连另一身份
  discardRedPacketsFor(identity, accountId, reason) {
    let n = 0;
    for (const [token, item] of [...this.pendingRedPacket]) {
      if (item.identity === identity && item.accountId === accountId) { this.pendingRedPacket.delete(token); n++; }
    }
    if (n) this.emit('red-packet', { discarded: n, reason: reason || 'discarded' });
    return n;
  }
  discardRedPackets(reason) {
    const n = this.pendingRedPacket.size;
    this.pendingRedPacket.clear();
    if (n) this.emit('red-packet', { discarded: n, reason: reason || 'discarded' });
    return n;
  }

  // ===== 弹窗遮挡守卫（讲解录制引导）=====
  // 只在「该会话有任务在跑」时轮询；无任务立即停，绝不在空闲页面乱点。
  obstacleGuardFor(identity, accountId, page) {
    if (!page) return null;
    const key = this.sessionKey(identity, accountId);
    let g = this.obstacleGuards.get(key);
    // 页面被替换（重连换页 / 授权换标签）：先停旧守卫再按新页重建，
    // 绝不出现「旧守卫靠 getter 漂移 + 新建守卫」两个守卫同时点同一引导（P1-2）。
    if (g && g.boundPage !== page) {
      try { g.stop(); } catch {}
      g = null;
    }
    if (!g) {
      g = createObstacleGuard(page, [OBSTACLE_SELECTORS.RECORDING_GUIDE], {
        logger: {
          debug: (m) => this.logger.info?.(m),
          info: (m) => this.logger.info?.(m),
          warn: (m) => this.logger.warn?.(m),
        },
      });
      g.boundPage = page; // 守卫只轮询绑定那一刻的页；换页必须显式重建，不靠 getter 漂移
      this.obstacleGuards.set(key, g);
    }
    return g;
  }
  refreshObstacle(identity, accountId) {
    const s = this.sessionOf(identity, accountId);
    if (!s || !s.page) return;
    const prefix = this.sessionKey(identity, accountId) + ':';
    const running = [...this.tasks.entries()].some(([k, t]) => k.startsWith(prefix) && t.isRunning());
    const g = this.obstacleGuardFor(identity, accountId, s.page);
    if (!g) return;
    // getter 固定返回守卫创建时绑定的那一页，不再漂移去读「会话当前页」
    if (running) g.startPolling(() => g.boundPage || null);
    else g.stop();
  }
  // 定向停某账号的遮挡守卫并从表移除（账号移除/换页兜底）；整表清由 stopAllObstacles 负责
  stopObstacleFor(identity, accountId) {
    const key = this.sessionKey(identity, accountId);
    const g = this.obstacleGuards.get(key);
    if (!g) return;
    try { g.stop(); } catch {}
    this.obstacleGuards.delete(key);
  }
  stopAllObstacles() {
    for (const g of this.obstacleGuards.values()) { try { g.stop(); } catch {} }
    this.obstacleGuards.clear();
  }

  // ===== 通用停止 / 清理 =====
  // 停止必须显式给身份：缺身份一律拒绝，绝不按 accountId 猜归属
  // 返回值是真实结果：stopped / already-stopped / not-found / stop-failed。
  // 「未命中」绝不能返回成功——那会让用户以为安全刹车生效了，任务却还在别的账号上跑。
  async stopTask(identity, accountId, type) {
    try { requireIdentityDef(identity); }
    catch (e) { return this.failResult(e?.message || '身份无效'); }
    const KNOWN_TASK_TYPES = ['popup', 'comment', 'listener'];
    if (!type) return this.failResult('请指定要停止的任务类型');
    if (!KNOWN_TASK_TYPES.includes(type)) return this.failResult(`未知的任务类型：${String(type)}（只支持 popup / comment / listener）`);
    const scope = this.accountScopeError(identity, accountId);
    if (scope) return fail(Object.assign(new Error(scope), { code: 'ACCOUNT_MISMATCH' }));
    const label = TASK_LABELS[type] || type;
    const k = this.key(identity, accountId, type);
    const cleanupKey = `${k}:cleanup`;
    const cleanup = this.stopFns.get(cleanupKey);
    let outcome = 'not-found';
    let detail = null;
    const task = this.tasks.get(k);
    if (task) {
      const wasRunning = task.isRunning();
      const r = await task.stop();
      this.tasks.delete(k);
      if (r && r.stopCleanupFailed) { outcome = 'stop-failed'; detail = r.stopCleanupFailed; }
      else if (r && r.idle === false) { outcome = 'stop-failed'; detail = '在途执行未在限定时间内收尾，清理未完成'; }
      else outcome = wasRunning ? 'stopped' : 'already-stopped';
    }
    if (cleanup) {
      try { cleanup(); this.stopFns.delete(cleanupKey); if (outcome === 'not-found') outcome = 'stopped'; }
      catch (e) { this.stopFns.delete(cleanupKey); outcome = 'stop-failed'; detail = e?.message || String(e); }
    }
    // 只有真正停下才把任务状态写成 stopped；未命中时保留原状态，避免伪造「已停」
    if (outcome === 'stopped' || outcome === 'already-stopped') {
      this.setTaskState(identity, accountId, type, 'stopped', { reason: 'manual' });
    }
    // 任务全停后立刻停止遮挡轮询：空闲页面不许继续点击
    this.refreshObstacle(identity, accountId);
    await this.publish();
    if (outcome === 'stopped') return ok({ identity, accountId, type, status: 'stopped', found: true });
    if (outcome === 'already-stopped') {
      return fail(Object.assign(new Error(`${label}当前并没有在运行（可能已被熔断或已停止）`), { code: 'TASK_ALREADY_STOPPED', status: outcome }));
    }
    if (outcome === 'stop-failed') {
      return fail(Object.assign(new Error(`${label}停止未确认：${detail || '清理失败'}`), { code: 'STOP_FAILED', status: outcome }));
    }
    if (this.stoppedTaskKeys.has(k)) {
      return fail(Object.assign(new Error(`${label}刚刚已经停止，当前没有在运行的任务`), { code: 'TASK_ALREADY_STOPPED', status: 'already-stopped' }));
    }
    return fail(Object.assign(
      new Error(`没有找到${label}任务：当前身份/账号下没有在运行的任务（请确认账号标识与活动账号一致）`),
      { code: 'TASK_NOT_FOUND', status: outcome },
    ));
  }
  // 只停「本身份+本账号」的任务、订阅与开播探测
  async stopAllFor(identity, accountId) {
    const prefix = `${this.sessionKey(identity, accountId)}:`;
    for (const [k, task] of [...this.tasks.entries()]) {
      if (!k.startsWith(prefix)) continue;
      try { await task.stop(); } catch {}
      this.tasks.delete(k);
    }
    for (const [k, fn] of [...this.stopFns.entries()]) {
      if (!k.startsWith(prefix)) continue;
      try { fn(); } catch {}
      this.stopFns.delete(k);
    }
    // 任务停了但探测器还在每 30 秒读状态，等于没停干净：一并停掉
    this.stopLiveWatcherKey(this.sessionKey(identity, accountId));
    // 无任务后遮挡轮询必须立即停，不能留在空闲页面上继续点
    this.refreshObstacle(identity, accountId);
  }
  // 停全部（断开 / 全部清除 / dispose 用）
  async stopAllTasks() {
    for (const [k, task] of [...this.tasks.entries()]) { try { await task.stop(); } catch {} this.tasks.delete(k); }
    for (const [k, fn] of [...this.stopFns.entries()]) { try { fn(); } catch {} this.stopFns.delete(k); }
    // 任务全停 = 不再需要遮挡轮询；同时作废未使用的红包预览
    this.stopAllObstacles();
    this.discardRedPackets('tasks-stopped');
  }
  // 停单个「身份::账号」的开播探测（断开/清除/换账号/停任务都要收干净）
  // 只 delete 引用不够：必须 stop(key) 让定时器真的停，再清去重表、最近动作与持久化记录，
  // 否则重连后 watcher 会凭旧记录自己恢复轮询 —— 等于绕过用户重新点「开始探测」
  stopLiveWatcherKey(key) {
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
  stopAllLiveWatchers() {
    for (const [, w] of this.liveWatchers) { try { w.stopAll(); } catch {} }
    this.liveWatchers.clear();
    this.liveTransitions.clear();
    this.liveLastActions.clear();
    this.state.runtime.live = {};
  }
  // 配置按「身份::账号」存并合并：启动弹窗不再抹掉同账号的发言配置
  async saveConfig(identity, accountId, config) {
    try { requireIdentityDef(identity); }
    catch (e) { return this.failResult(e?.message || '身份无效'); }
    const key = this.configKey(identity, accountId);
    this.state.configs[key] = { ...(this.state.configs[key] || {}), ...(config || {}) };
    await this.publish();
    return ok(true);
  }
  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.runtimeEpoch += 1; // 作废在途 connect/authorize
    try { this.cancelAllAuth(); } catch {} // 中止在途扫码，别让它 dispose 后回写账号
    // 探测器/遮挡轮询/红包快照必须最先停：它们都持有页面句柄，页面关掉后再停会空转或报错
    try { this.stopAllLiveWatchers(); } catch {}
    try { this.stopAllObstacles(); } catch {}
    try { this.discardRedPackets('disposed'); } catch {}
    // 先停全部任务与订阅（含 response 监听、WS），再关浏览器进程
    for (const [k, task] of [...this.tasks.entries()]) { try { await task.stop(); } catch {} }
    this.tasks.clear();
    for (const fn of this.stopFns.values()) { try { fn(); } catch {} }
    this.stopFns.clear();
    try { this.ai?.stop?.(); } catch {}
    try { await this.persist(); } catch {}
    await this.runtime.dispose();
    this.logger.info('领域服务已释放');
  }
}
