// 领域服务：六条主链路的唯一变更入口；状态先持久化再广播事件。
// 身份贯穿铁律：所有业务方法的边界都是 (identity, accountId)。
// runtime.identity / runtime.accountId 只用于界面展示「最近一次连接」，
// 任何路由、任务、停止、清除、AI 发送都不得据此反推身份——
// 双身份可用同一个 accountId，反推必然串号。
import { ok, fail, isOk, isFail, errText, Abort, isAbort, isSendUnconfirmed } from './result.mjs';
import { BrowserRuntime, platformSupportError, profileDirName } from './browser-runtime.mjs';
import { Store } from './store.mjs';
import { buildQueue, selectNext, prepareMessages, renderMessage, nextIndex, FALLBACK_GAP_MS, RENDERED_MESSAGE_MAX } from './tasks.mjs';
import { createClock } from './ports/clock.mjs';
import { createEvents } from './ports/events.mjs';
import { createJobsRuntime } from './jobs-runtime.mjs';
import * as douyinDom from './douyin-dom.mjs';
import * as shelfMod from './shelf.mjs';
import { AIReplyEngine } from './ai-reply.mjs';
import { performJump } from './popup-jump.mjs';
import { IDENTITY, IDENTITY_DEFS, isKnownIdentity, requireIdentityDef } from './identity.mjs';
import { createPopupGate, shouldCancelAfterDisplay, jumpIsPreempted } from './popup-schedule.mjs';
import { installAccountsService } from './services/accounts.mjs';
import { installLiveWatchService } from './services/live-watch.mjs';
import { installCatalogService } from './services/catalog.mjs';
import { installRedPacketService } from './services/red-packet.mjs';
import { installAiService } from './services/ai.mjs';
import { installCommentService } from './services/comment.mjs';
import { installObstacleService } from './services/obstacle.mjs';
import { installLifecycleService } from './services/lifecycle.mjs';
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

// 红包预览 token 常量已迁至 services/red-packet.mjs；此处透明再导出，对外导入路径不变。
export { RED_PACKET_TOKEN_TTL_MS, RED_PACKET_TOKEN_MAX } from './services/red-packet.mjs';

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
    // 长驻任务基座：计时与事件端口在此收口；默认真实时钟/宿主 emit，行为与搬迁前一致。
    this.clock = createClock({});
    this.events = createEvents({ emit: (event, payload) => this.emit(event, payload) });
    this.jobs = createJobsRuntime({ clock: this.clock, events: this.events, logger: this.logger });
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
    this.autoStartConfigEpoch = 0; // autoStart 关→开的用户动作代次：主动求值去重用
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
    // 第二步纯搬迁：accounts / live-watch 方法体已移到 services/，此处装回实例；this.X 指向同一份状态。
    installAccountsService(this);
    installLiveWatchService(this);
    installCatalogService(this); // 第三步纯搬迁：catalog 方法体已移到 services/catalog.mjs
    installRedPacketService(this); // 第三步纯搬迁：red-packet 方法体（含 redPacketSnapshot）已移到 services/red-packet.mjs
    installAiService(this); // 第四步纯搬迁：ai 方法体已移到 services/ai.mjs
    installCommentService(this); // 第五步纯搬迁：comment/listener 方法体已移到 services/comment.mjs
    installObstacleService(this); // 第六步纯搬迁：obstacle 方法体已移到 services/obstacle.mjs
    installLifecycleService(this); // 第六步纯搬迁：stop/cleanup/配置落盘（含配置备份）方法体已移到 services/lifecycle.mjs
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
}
