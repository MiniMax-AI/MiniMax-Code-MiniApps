// 领域编排：S0 的全部能力在这里收口。
//
// 单一入口原则：路由层只做参数校验 + 调这里，不直接碰 client / 浏览器 / 文件。
// 这样"同一账号只允许一条任务链"、"cookie 失效必须停线"这两条约束只有一个实现点，
// 不会因为某个新路由绕过去而失效。
import path from 'node:path';
import { JsonStore } from './store.mjs';
import { dirs } from './paths.mjs';
import { LogStore } from './logs.mjs';
import { StatsStore } from './stats.mjs';
import { SecretStore } from './secrets.mjs';
import { AccountLocks } from './lock.mjs';
import { Authorizer } from './auth.mjs';
import { BackendOpener } from './backend.mjs';
import { AccountChecker, CHECK_TIMEOUT_MS } from './check.mjs';
import { SessionInvalidNotifier } from './ks-errors.mjs';
import { buildSession } from './ks-session.mjs';
import { KsClient } from './ks-client.mjs';
import { SYSTEM_ACCOUNT_ID, maskAccountLabel } from './privacy.mjs';
import { CatalogStore } from './catalog-store.mjs';
import { createExplainThrottle, createSnapshotTracker } from './cart-service.mjs';
import { EXPLAIN_MIN_INTERVAL_MS } from './cart.mjs';
import { EXPLAIN_HOLD_MS, EXPLAIN_BACKOFF_MAX_MS } from './rotation.mjs';
import { JOB_KINDS } from './jobs.mjs';
import { JobStore } from './job-store.mjs';
import { JobLedger } from './job-ledger.mjs';
import {
  PAGES_PER_GROUP, HOURS_DEFAULT, RHYTHM_DEFAULTS, MAX_CONSECUTIVE_ERRORS, MAX_EMPTY_ROUNDS, normalizeRhythm, normalizeHours,
} from './collection.mjs';
import { CollectionStore } from './collection-store.mjs';
import { BACKLOG_DEFAULTS, backlogBuckets, normalizeInterval } from './backlog.mjs';
import { REBATCH_BATCH_SIZE, REBATCH_MIN_INTERVAL_MS, normalizeRebatchConfig } from './rebatch.mjs';
import { STOCK_DEFAULTS, normalizeStockConfig } from './stock.mjs';
import { ReplyStore } from './reply-store.mjs';
import { createClock } from './ports/clock.mjs';
import { createEvents } from './ports/events.mjs';
import { createJobsRuntime } from './jobs-runtime.mjs';
import { createCatalogService } from './services/catalog.mjs';
import { createCartService } from './services/cart.mjs';
import { createRotationService } from './services/rotation.mjs';
import { createCollectionService } from './services/collection.mjs';
import { createBacklogService } from './services/backlog.mjs';
import { createRebatchService } from './services/rebatch.mjs';
import { createStockService } from './services/stock.mjs';
import { createFollowService } from './services/follow.mjs';
import { createDanmakuService } from './services/danmaku.mjs';
import { createAiService } from './services/ai.mjs';
import { createLogsService } from './services/logs.mjs';
import { createAccountsService, defaultState as accountsDefaultState } from './services/accounts.mjs';
import { createLifecycleService } from './services/lifecycle.mjs';
import { createJobsService } from './services/jobs.mjs';
import { FACADE } from './facade.mjs';
import * as accountAccess from './shared/account-access.mjs';
import * as liveViewShared from './shared/live-view.mjs';
import * as commentShared from './shared/comment-sender.mjs';
import * as offlineShared from './shared/offline-stop.mjs';

export const defaultState = accountsDefaultState;

const MAX_TASKS = 60;

/** 逐条验证导入时每条之间的等待（毫秒）：平台对高频搜索有风控，宁可慢一点。 */
export const IMPORT_THROTTLE_MS = 1000;

export class LiveAssistantDomain {
  #unregisterNotifier = null;
  #accountsService = null;
  #lifecycleService = null;
  #catalogService = null;
  #cartService = null;
  #rotationService = null;
  #collectionService = null;
  #backlogService = null;
  #rebatchService = null;
  #stockService = null;
  #followService = null;
  #danmakuService = null;
  #aiCtrl = null;
  #logsService = null;
  #jobsService = null;

  constructor({
    dataDir, logger = null, emit = () => {}, now = () => Date.now(),
    logStore = null, statsStore = null, secretStore = null, locks = null,
    authorizer = null, checker = null, clientFactory = null, notifier = null,
    launcherFactory = null, fetchImpl = undefined, checkTimeoutMs = CHECK_TIMEOUT_MS,
    areaOverrides = null, catalogStore = null, importSleep = null, importThrottleMs = IMPORT_THROTTLE_MS,
    explainSleep = null, explainHoldMs = EXPLAIN_HOLD_MS, explainBackoffMaxMs = EXPLAIN_BACKOFF_MAX_MS,
    explainTooFastLimit = 4, rotationTimers = null,
    jobStore = null, jobLedger = null, runtimeId = null,
    collectionStore = null, collectionRhythm = null, collectionHours = undefined,
    collectionMaxErrors = MAX_CONSECUTIVE_ERRORS, collectionMaxEmptyRounds = MAX_EMPTY_ROUNDS,
    collectionPagesPerGroup = PAGES_PER_GROUP, collectionSleep = null,
    backlogIntervalMs = undefined, backlogIdlePollMs = undefined, backlogMaxRetries = undefined,
    rebatchBatchSize = undefined, rebatchBatchIntervalMs = undefined, rebatchMaxCount = undefined,
    stockNeed = undefined, stockIntervalMs = undefined, stockPageIntervalMs = undefined,
    stockMaxPages = undefined, stockPageSize = 20,
    replyStore = null, followSleep = null, agent = null,
  } = {}) {
    if (!dataDir) throw new Error('Domain 需要 dataDir');
    this.dataDir = path.resolve(dataDir);
    this.paths = dirs(this.dataDir);
    this.now = now;
    this.emit = emit;
    this.logger = logger;
    this.lastError = null;
    this.state = defaultState();
    this.seq = 0;
    this.aborts = new Map();     // accountId -> Set<() => void>
    this.persistQueue = Promise.resolve();

    this.store = new JsonStore({ file: this.paths.state, defaults: defaultState });
    this.logs = logStore || new LogStore({ dir: this.paths.logs, now });
    this.stats = statsStore || new StatsStore({ file: this.paths.stats, now });
    this.secrets = secretStore || new SecretStore({ dir: this.paths.secrets });
    this.locks = locks || new AccountLocks({ now });
    // 选品：本地库/固定区持久化 + 每账号最近一次搜索结果（内存，不落盘）。
    this.catalog = catalogStore || new CatalogStore({ file: this.paths.catalog, now });
    this.searchStates = new Map();
    this.importSleep = typeof importSleep === 'function' ? importSleep : null;
    // 讲解退避与节流用的等待实现：测试注入瞬时版本，生产用真实定时器。
    this.explainSleep = typeof explainSleep === 'function' ? explainSleep : null;
    this.importThrottleMs = Math.max(0, Number(importThrottleMs) || 0);
    this.notifier = notifier || new SessionInvalidNotifier({ now });
    // 讲解节流与快照过期计数都是「每账号一份」的跨调用状态：
    // 节流必须共享（否则两个入口各自算出 wait≈0，间隔看起来配了实际没生效）；
    // 快照计数必须跨轮累积（阈值 3 轮，单次请求看不到它）。
    this.explainThrottles = new Map();
    this.snapshotTrackers = new Map();
    // 本阶段没有常驻任务：直播间 ID 由用户点「探测直播间」取回后存在这里，
    // 不落盘——它属于「这一场直播」的现场值，跨场复用会把货挂到上一场去。
    this.liveSessions = new Map();

    // 讲解轮换：每个账号最多一份，状态机 + 这一拍的客户端 + 定时器句柄。
    // 定时器与「拍」分离，是为了让轮换在测试里能被逐拍驱动，不必真等 15 秒；
    // 也为了停止时能确切地摘掉那一个定时器（不是「看起来停了」）。
    this.rotations = new Map();
    this.explainHoldMs = Math.max(EXPLAIN_MIN_INTERVAL_MS, Number(explainHoldMs) || EXPLAIN_HOLD_MS);
    this.explainBackoffMaxMs = Math.max(this.explainHoldMs, Number(explainBackoffMaxMs) || EXPLAIN_BACKOFF_MAX_MS);
    this.explainTooFastLimit = Math.max(1, Number(explainTooFastLimit) || 4);
    this.rotationTimers = rotationTimers && typeof rotationTimers.setTimeout === 'function'
      ? rotationTimers
      : {
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout: (handle) => clearTimeout(handle),
      };

    // 自动采集（D 组）：关键词库 + 累计计数落一个独立文件（写频率远低于商品库）。
    this.collectionStore = collectionStore || new CollectionStore({ file: this.paths.collection, now });
    // 跟播（F 组）：关键词回复库/场控文案落盘；发送器与监听器每账号一份。
    // commentSenders 跨自动回复/手动回复/场控共享同一个节流时钟。
    this.replyStore = replyStore || new ReplyStore({ file: this.paths.reply, now });
    this.commentSenders = new Map();
    this.danmakuPollers = new Map();
    this.fieldControls = new Map();
    this.followSleep = typeof followSleep === 'function' ? followSleep : null;
    // 采集节奏与每词时长：启动时快照一次（运行中改节奏会让「这组跑了几页」失去参照）。
    this.collectionRhythm = normalizeRhythm(collectionRhythm || RHYTHM_DEFAULTS);
    this.collectionHours = normalizeHours(collectionHours === undefined ? HOURS_DEFAULT : collectionHours);
    this.collectionMaxErrors = Math.max(1, Number(collectionMaxErrors) || MAX_CONSECUTIVE_ERRORS);
    this.collectionMaxEmptyRounds = Math.max(1, Number(collectionMaxEmptyRounds) || MAX_EMPTY_ROUNDS);
    this.collectionPagesPerGroup = Math.max(1, Number(collectionPagesPerGroup) || PAGES_PER_GROUP);
    // 采集的等待实现：测试注入瞬时版本，生产用真实定时器（分片等待，停止能秒级响应）。
    this.collectionSleep = typeof collectionSleep === 'function' ? collectionSleep : null;

    // 自动补上架（D6）：间隔与重试上限。间隔是风控值，低于下限会被夹到下限。
    this.backlogIntervalMs = normalizeInterval(backlogIntervalMs === undefined ? BACKLOG_DEFAULTS.intervalMs : backlogIntervalMs);
    this.backlogIdlePollMs = Math.max(1000, Number(backlogIdlePollMs) || BACKLOG_DEFAULTS.idlePollMs);
    this.backlogMaxRetries = Math.max(1, Number(backlogMaxRetries) || BACKLOG_DEFAULTS.maxRetries);

    // 采集与补上架的内存运行态：键是账号，与轮换同形（各自最多一份）。
    this.collections = new Map();
    this.backlogs = new Map();

    // 整批换车（E2）：批大小 / 批间节流 / 单次上限。批间节流是风控值，低于下限夹到下限。
    const rebatchCfg = normalizeRebatchConfig({
      batchSize: rebatchBatchSize === undefined ? REBATCH_BATCH_SIZE : rebatchBatchSize,
      batchIntervalMs: rebatchBatchIntervalMs === undefined ? REBATCH_MIN_INTERVAL_MS : rebatchBatchIntervalMs,
      maxCount: rebatchMaxCount === undefined ? 0 : rebatchMaxCount,
    });
    this.rebatchBatchSize = rebatchCfg.batchSize;
    this.rebatchBatchIntervalMs = rebatchCfg.batchIntervalMs;
    this.rebatchMaxCount = rebatchCfg.maxCount;

    // 备货（E5）：本批件数 / 加货架间隔 / 翻页间隔 / 翻页上限。
    const stockCfg = normalizeStockConfig({
      need: stockNeed === undefined ? STOCK_DEFAULTS.need : stockNeed,
      intervalMs: stockIntervalMs === undefined ? STOCK_DEFAULTS.intervalMs : stockIntervalMs,
      pageIntervalMs: stockPageIntervalMs === undefined ? STOCK_DEFAULTS.pageIntervalMs : stockPageIntervalMs,
      maxPages: stockMaxPages === undefined ? STOCK_DEFAULTS.maxPages : stockMaxPages,
    });
    this.stockDefaults = stockCfg;
    this.stockPageSize = Math.max(1, Number(stockPageSize) || 20);

    // 两类任务的内存运行态（各自每账号最多一份）。
    this.rebatches = new Map();
    this.stocks = new Map();

    // 长驻任务台账：每一次启动/暂停/恢复/停止与每一拍的游标都落在这里。
    // runtimeId 是「本实例」的身份，异常退出的判据就是记录里的 owner 与它不一致。
    this.runtimeId = String(runtimeId || ('rt-' + process.pid + '-' + this.now().toString(36)
      + '-' + Math.random().toString(36).slice(2, 8)));
    this.jobs = jobLedger || new JobLedger({ store: jobStore || new JobStore({ file: this.paths.jobs, now }), now, runtimeId: this.runtimeId, onChange: () => this.emit('jobs', this.#accountsService.snapshot().jobs) });

    // 共享基座：占位/定时器/游标/暂停原因的唯一收口点。业务差异以钩子注入，
    // 基座只守两条不变量（同账号单长驻任务、暂停原因与游标一起落盘）。
    this.clock = createClock({ now, timers: rotationTimers });
    this.events = createEvents({ emit });
    this.jobsRuntime = createJobsRuntime({
      clock: this.clock,
      events: this.events,
      locks: this.locks,
      getState: () => this.state,
      jobs: this.jobs,
      persist: () => { void this.#persist(); },
      snapshotTasks: () => this.#accountsService.snapshot().tasks,
      maskAccount: maskAccountLabel,
      maxTasks: MAX_TASKS,
      resolveEntry: {
        [JOB_KINDS.rotation.kind]: (id) => this.#rotationEntry(id),
        [JOB_KINDS.collection.kind]: (id) => this.#collectionEntry(id),
        [JOB_KINDS.backlog.kind]: (id) => this.#backlogEntry(id),
        [JOB_KINDS.rebatch.kind]: (id) => this.#rebatchEntry(id),
        [JOB_KINDS.stock.kind]: (id) => this.#stockEntry(id),
        [JOB_KINDS.danmaku.kind]: (id) => this.danmakuPollers.get(String(id)) || null,
        [JOB_KINDS.field_control.kind]: (id) => this.fieldControls.get(String(id)) || null,
      },
      resolveCursor: {
        // 轮换：状态机游标；恢复靠 job-reconcile 的只读对账重建队列。
        [JOB_KINDS.rotation.kind]: (entry) => (entry ? entry.rotation.cursor() : undefined),
        // 采集：游标带本次运行的参数（恢复时按同一组参数重建计划）。
        [JOB_KINDS.collection.kind]: (entry) => (entry
          ? { ...entry.run.cursor(), preset: entry.meta.preset, hours: entry.meta.hours } : undefined),
        // 补上架：没有顺序性，按当前积压重算 pendingCount（这是它相对其他家的特殊分支）。
        [JOB_KINDS.backlog.kind]: (entry, id) => {
          if (!entry) return undefined;
          const buckets = backlogBuckets(this.catalog.listLocal(id), { maxRetries: this.backlogMaxRetries });
          return { pendingCount: buckets.pending, ...entry.counters };
        },
        [JOB_KINDS.rebatch.kind]: (entry) => (entry ? entry.cursor : undefined),
        [JOB_KINDS.stock.kind]: (entry) => (entry ? entry.cursor : undefined),
        [JOB_KINDS.danmaku.kind]: (entry) => (entry ? entry.job.cursor : undefined),
        [JOB_KINDS.field_control.kind]: (entry) => (entry ? entry.ctrl.cursor : undefined),
      },
    });

    this.fetchImpl = fetchImpl;
    // areaOverrides 只服务本地联调（把接口域名指向本机替身）；默认永远是官方域名。
    this.areaOverrides = areaOverrides && typeof areaOverrides === 'object' ? areaOverrides : {};
    this.clientFactory = clientFactory || (({ accountId, cookies, signal }) => {
      const session = buildSession({ cookies, area: 'zs', overrides: this.areaOverrides });
      return new KsClient({
        session, accountId, notifier: this.notifier, fetchImpl: this.fetchImpl || globalThis.fetch,
      });
    });
    this.checker = checker || new AccountChecker({ clientFactory: this.clientFactory, timeoutMs: checkTimeoutMs });
    // A5：用该账号 cookie 在 playwright 持久化 profile 里打开中控后台（可见浏览器窗口）。
    this.backendOpener = new BackendOpener({
      dataDir: this.dataDir,
      launcherFactory: launcherFactory || (() => null),
      logger: this.logger,
    });
    this.authorizer = authorizer || new Authorizer({
      dataDir: this.paths.authProfiles, launcherFactory, emit, logger, now,
    });
    const self = this;
    this.#accountsService = createAccountsService({
      getState: () => self.state, setState: (s) => { self.state = s; },
      getLastError: () => self.lastError, setLastError: (e) => { self.lastError = e; },
      nextSeq: () => (++self.seq),
      store: self.store, locks: self.locks, secrets: self.secrets, stats: self.stats,
      jobs: self.jobs, catalog: self.catalog, collectionStore: self.collectionStore,
      replyStore: self.replyStore, logs: self.logs,
      authorizer: self.authorizer, backendOpener: self.backendOpener, checker: self.checker,
      notifier: self.notifier, clientFactory: (...args) => self.clientFactory(...args),
      aborts: self.aborts, liveSessions: self.liveSessions, rotations: self.rotations,
      collections: self.collections, backlogs: self.backlogs, rebatches: self.rebatches,
      stocks: self.stocks, danmakuPollers: self.danmakuPollers, fieldControls: self.fieldControls,
      commentSenders: self.commentSenders, searchStates: self.searchStates,
      explainThrottles: self.explainThrottles, snapshotTrackers: self.snapshotTrackers,
      now: (...args) => self.now(...args), log: (...args) => self.#log(...args),
      persist: () => self.#persist(), emit: (...args) => self.emit(...args), logger: self.logger,
      requireAccount: (a) => self.#requireAccount(a), cookiesFor: (id) => self.#cookiesFor(id),
      liveView: (id) => self.#liveView(id),
      rotationView: (id) => self.#rotationService.rotationView(id),
      collectionView: (id) => self.#collectionService.collectionView(id),
      backlogView: (id) => self.#backlogService.backlogView(id),
      rebatchView: (id) => self.#rebatchService.rebatchView(id),
      stockView: (id) => self.#stockService.stockView(id),
      danmakuView: (id) => self.#danmakuService.danmakuView(id),
      fieldControlView: (id) => self.#followService.fieldControlView(id),
      shelfOwnerView: (id) => self.#cartService.shelfOwnerView(id),
      collectionMeta: () => self.#collectionService.collectionMeta(),
      backlogMeta: () => self.#backlogService.backlogMeta(),
      rebatchMeta: () => self.#rebatchService.rebatchMeta(),
      stockMeta: () => self.#stockService.stockMeta(),
      jobViews: () => self.#jobsService.jobViews(), aiView: () => self.#aiCtrl.service.aiSnapshot(),
      onInitAi: (cfg) => self.#aiCtrl.applyPersisted(cfg), stopAiForAccount: (id, r) => self.#aiCtrl.stopForAccount(id, r),
      rotationEntry: (id) => self.#rotationEntry(id), jobsRuntime: self.jobsRuntime,
      stopCollectionOffline: (id, msg, code) => self.#stopCollectionOffline(id, msg, code),
      stopBacklogOffline: (id, msg) => self.#stopBacklogOffline(id, msg),
      stopRebatchOffline: (id, msg, why) => self.#stopRebatchOffline(id, msg, why),
      stopStockOffline: (id, msg, why) => self.#stopStockOffline(id, msg, why),
      maxTasks: MAX_TASKS,
    });
    this.#lifecycleService = createLifecycleService({
      backendOpener: self.backendOpener, authorizer: self.authorizer,
      jobsRuntime: self.jobsRuntime, jobs: self.jobs, logger: self.logger,
      rotations: self.rotations, collections: self.collections, backlogs: self.backlogs,
      rebatches: self.rebatches, stocks: self.stocks, danmakuPollers: self.danmakuPollers,
      fieldControls: self.fieldControls, commentSenders: self.commentSenders, aborts: self.aborts,
      unregisterNotifier: () => self.#unregisterNotifier?.(), getPersistQueue: () => self.persistQueue,
      disposeAi: () => self.#aiCtrl?.dispose(),
    });
    this.#unregisterNotifier = this.notifier.register((accountId) => this.#accountsService.onSessionInvalid(accountId));
    this.#catalogService = createCatalogService({ catalogStore: self.catalog, clientFactory: (...args) => self.clientFactory(...args), cookiesFor: (id) => self.#cookiesFor(id), emit: (...args) => self.emit(...args), importSleep: self.importSleep, importThrottleMs: self.importThrottleMs, log: (...args) => self.#log(...args), now: self.now, registerAbort: (id, fn) => self.#accountsService.registerAbort(id, fn), requireAccount: (a) => self.#requireAccount(a), runExclusive: (id, label, fn) => self.#accountsService.runExclusive(id, label, fn), searchStates: self.searchStates });
    this.#cartService = createCartService({ catalogStore: self.catalog, clientFactory: (...args) => self.clientFactory(...args), cookiesFor: (id) => self.#cookiesFor(id), ensureLiveId: (id, client) => self.#ensureLiveId(id, client), explainSleep: self.explainSleep, explainThrottleFor: (id) => self.#explainThrottleFor(id), liveSessions: self.liveSessions, liveView: (id) => self.#liveView(id), log: (...args) => self.#log(...args), now: self.now, recordCartAdded: (id, n) => self.recordCartAdded(id, n), recordExplained: (id, item) => self.recordExplained(id, item), requireAccount: (a) => self.#requireAccount(a), runExclusive: (id, label, fn) => self.#accountsService.runExclusive(id, label, fn), shelfOwner: (id) => self.#shelfOwner(id), snapshotTrackerFor: (id) => self.#snapshotTrackerFor(id), stats: self.stats });
    this.#rotationService = createRotationService({
      requireAccount: (a) => self.#requireAccount(a), cookiesFor: (id) => self.#cookiesFor(id),
      ensureLiveId: (id, client) => self.#ensureLiveId(id, client), explainThrottleFor: (id) => self.#explainThrottleFor(id),
      log: (...args) => self.#log(...args), jobView: (kind, id) => self.jobView(kind, id),
      emit: (...args) => self.emit(...args), clientFactory: (...args) => self.clientFactory(...args),
      now: (...args) => self.now(...args), rotationEntry: (id) => self.#rotationEntry(id),
      catalog: self.catalog, jobs: self.jobs, jobsRuntime: self.jobsRuntime, rotations: self.rotations,
      explainHoldMs: self.explainHoldMs, explainBackoffMaxMs: self.explainBackoffMaxMs, explainTooFastLimit: self.explainTooFastLimit,
    });
    this.#collectionService = createCollectionService({
      requireAccount: (a) => self.#requireAccount(a), cookiesFor: (id) => self.#cookiesFor(id),
      log: (...args) => self.#log(...args), emit: (...args) => self.emit(...args),
      clientFactory: (...args) => self.clientFactory(...args), now: (...args) => self.now(...args), jobView: (k, id) => self.jobView(k, id),
      collectionEntry: (id) => self.#collectionEntry(id), collections: self.collections,
      backlogView: (id) => self.#backlogService.backlogView(id), stopCollectionOffline: (id, msg) => self.#stopCollectionOffline(id, msg),
      notifier: self.notifier, catalog: self.catalog, collectionStore: self.collectionStore, jobs: self.jobs, jobsRuntime: self.jobsRuntime,
      collectionHours: self.collectionHours, collectionMaxEmptyRounds: self.collectionMaxEmptyRounds, collectionMaxErrors: self.collectionMaxErrors,
      collectionPagesPerGroup: self.collectionPagesPerGroup, collectionRhythm: self.collectionRhythm, collectionSleep: self.collectionSleep,
    });
    this.#backlogService = createBacklogService({
      requireAccount: (a) => self.#requireAccount(a), cookiesFor: (id) => self.#cookiesFor(id),
      log: (...args) => self.#log(...args), emit: (...args) => self.emit(...args),
      clientFactory: (...args) => self.clientFactory(...args), jobView: (k, id) => self.jobView(k, id),
      backlogEntry: (id) => self.#backlogEntry(id), backlogs: self.backlogs,
      shelfOwner: (id) => self.#shelfOwner(id), stopBacklogOffline: (id, msg) => self.#stopBacklogOffline(id, msg),
      notifier: self.notifier, catalog: self.catalog, jobs: self.jobs, jobsRuntime: self.jobsRuntime,
      backlogIdlePollMs: self.backlogIdlePollMs, backlogIntervalMs: self.backlogIntervalMs, backlogMaxRetries: self.backlogMaxRetries,
      collectionMaxErrors: self.collectionMaxErrors, collectionRhythm: self.collectionRhythm,
    });
    this.#rebatchService = createRebatchService({
      requireAccount: (a) => self.#requireAccount(a), cookiesFor: (id) => self.#cookiesFor(id),
      ensureLiveId: (id, client) => self.#ensureLiveId(id, client), log: (...args) => self.#log(...args),
      emit: (...args) => self.emit(...args), clientFactory: (...args) => self.clientFactory(...args),
      jobView: (k, id) => self.jobView(k, id), now: (...args) => self.now(...args),
      rebatchEntry: (id) => self.#rebatchEntry(id), rebatches: self.rebatches, catalog: self.catalog,
      jobs: self.jobs, jobsRuntime: self.jobsRuntime, logger: self.logger, explainSleep: self.explainSleep,
      rebatchBatchIntervalMs: self.rebatchBatchIntervalMs, rebatchBatchSize: self.rebatchBatchSize, rebatchMaxCount: self.rebatchMaxCount,
    });
    this.#stockService = createStockService({
      requireAccount: (a) => self.#requireAccount(a), cookiesFor: (id) => self.#cookiesFor(id),
      log: (...args) => self.#log(...args), emit: (...args) => self.emit(...args),
      clientFactory: (...args) => self.clientFactory(...args), jobView: (k, id) => self.jobView(k, id),
      now: (...args) => self.now(...args), stockEntry: (id) => self.#stockEntry(id),
      collectionEntry: (id) => self.#collectionEntry(id), shelfOwner: (id) => self.#shelfOwner(id),
      catalog: self.catalog, collectionStore: self.collectionStore, jobs: self.jobs, jobsRuntime: self.jobsRuntime, stocks: self.stocks,
      stockDefaults: self.stockDefaults, stockPageSize: self.stockPageSize,
      backlogMaxRetries: self.backlogMaxRetries, collectionSleep: self.collectionSleep,
    });
    this.#followService = createFollowService({
      requireAccount: (a) => self.#requireAccount(a), cookiesFor: (id) => self.#cookiesFor(id),
      log: (...args) => self.#log(...args), emit: (...args) => self.emit(...args),
      clientFactory: (...args) => self.clientFactory(...args), now: (...args) => self.now(...args),
      jobView: (k, id) => self.jobView(k, id), jobs: self.jobs, jobsRuntime: self.jobsRuntime,
      replyStore: self.replyStore, fieldControls: self.fieldControls, followSleep: self.followSleep,
      selfProfile: (id) => self.#selfProfile(id), followClient: (id) => self.#followClient(id),
      commentSenderFor: (id) => self.#commentSenderFor(id),
      ensureLiveId: (id, client) => self.#ensureLiveId(id, client),
      followSchedule: (entry, tick, waitMs) => self.#followSchedule(entry, tick, waitMs),
      danmakuEntry: (id) => self.danmakuPollers.get(id),
    });
    this.#danmakuService = createDanmakuService({
      requireAccount: (a) => self.#requireAccount(a), cookiesFor: (id) => self.#cookiesFor(id),
      clientFactory: (...args) => self.clientFactory(...args), ensureLiveId: (id, client) => self.#ensureLiveId(id, client),
      selfProfile: (id) => self.#selfProfile(id), commentSenderFor: (id) => self.#commentSenderFor(id),
      followSleep: self.followSleep, danmakuPollers: self.danmakuPollers, replyStore: self.replyStore,
      emit: (...args) => self.emit(...args), log: (...args) => self.#log(...args),
      jobView: (k, id) => self.jobView(k, id), jobs: self.jobs, jobsRuntime: self.jobsRuntime,
      followSchedule: (entry, tick, waitMs) => self.#followSchedule(entry, tick, waitMs),
      now: (...args) => self.now(...args), onUnmatchedComment: (id, c, liveId) => self.#aiCtrl.onComment(id, c, liveId),
    });
    this.#aiCtrl = createAiService({
      agent, logger: self.logger, emit: (...args) => self.emit(...args), now: (...args) => self.now(...args),
      getState: () => self.state, persist: () => self.#persist(), log: (...args) => self.#log(...args),
      requireAccount: (a) => self.#requireAccount(a), cookiesFor: (id) => self.#cookiesFor(id),
      clientFactory: (...args) => self.clientFactory(...args), ensureLiveId: (id, c) => self.#ensureLiveId(id, c),
      commentSenderFor: (id) => self.#commentSenderFor(id), liveSessions: self.liveSessions, danmakuPollers: self.danmakuPollers,
    });
    this.#logsService = createLogsService({
      logs: self.logs, statsStore: self.stats, find: (id) => self.#find(id),
      accounts: () => self.state.accounts, log: (...args) => self.#log(...args), now: self.now,
    });
    // 任务台账服务：pauseByKind 由各业务服务的 pause 方法注入（回调，不是 service import）。
    // 窗口关闭时按 kind 分发到真实暂停实现，未接执行体的种类仍有 jobsRuntime 兜底。
    this.#jobsService = createJobsService({
      jobs: self.jobs, jobsRuntime: self.jobsRuntime,
      pauseByKind: {
        [JOB_KINDS.rotation.kind]: (accountId, patch) => self.#rotationService.pauseRotation({ accountId, ...patch }),
        [JOB_KINDS.rebatch.kind]: (accountId, patch) => self.#rebatchService.pauseRebatch({ accountId, ...patch }),
        [JOB_KINDS.stock.kind]: (accountId, patch) => self.#stockService.pauseStock({ accountId, ...patch }),
        [JOB_KINDS.collection.kind]: (accountId, patch) => self.#collectionService.pauseCollection({ accountId, ...patch }),
        [JOB_KINDS.backlog.kind]: (accountId, patch) => self.#backlogService.pauseBacklog({ accountId, ...patch }),
        [JOB_KINDS.danmaku.kind]: (accountId, patch) => self.#danmakuService.pauseDanmaku({ accountId, ...patch }),
        [JOB_KINDS.field_control.kind]: (accountId, patch) => self.#followService.pauseFieldControl({ accountId, ...patch }),
      },
    });

    // 服务注册表：server 与测试从这里直取服务，domain 不再保留纯转发门面。
    // 服务实例就是上面注入时创建的那些，状态与 domain 共享同一份。
    this.services = {
      accounts: this.#accountsService, catalog: this.#catalogService, cart: this.#cartService,
      rotation: this.#rotationService, collection: this.#collectionService,
      backlog: this.#backlogService, rebatch: this.#rebatchService, stock: this.#stockService,
      follow: this.#followService, danmaku: this.#danmakuService, ai: this.#aiCtrl.service,
      logs: this.#logsService, jobs: this.#jobsService, lifecycle: this.#lifecycleService,
    };

    // 门面兼容层：测试与少量遗留调用仍走 domain.<method>()。这里用统一映射
    // 动态挂到实例上，不逐个写方法（省行数）；转发目标就是上面注册的那批服务
    // 实例，与 server 直调的是同一份，不复制状态。
    for (const [svc, names] of Object.entries(FACADE)) {
      for (const name of names.split(' ')) {
        this[name] = (...args) => this.services[svc][name](...args);
      }
    }
    // init 原门面返回 this（domain 实例），保持这个细节。
    this.init = async () => { await this.services.accounts.init(); return this; };

  }

  #log(accountId, level, kind, message, fields) {
    return this.logs.append(accountId || SYSTEM_ACCOUNT_ID, { level, kind, message, fields })
      .catch((e) => { this.logger?.warn?.('log.write_failed', { error: e?.message || String(e) }); });
  }

  async #persist() {
    const snapshot = this.state;
    const next = this.persistQueue.then(() => this.store.save(snapshot), () => this.store.save(snapshot));
    this.persistQueue = next.then(() => {}, () => {});
    return next;
  }

  #find(accountId) { return this.#accountsService.find(accountId); }

  // ---------- C1–C7：选品（找货 → 收进自己的库 → 管本地库） ----------
  //
  // 只在只读平台上工作：搜索、按 ID 验证都是读；写入只落在本机 catalog.json。
  // 每个会打平台的动作都走账号单例，避免"搜索还在翻页、导入又开一条"把同一账号
  // 打成两条并发链。

  #requireAccount(accountId) {
    return accountAccess.requireAccount(accountId, (id) => this.#find(id));
  }

  async #cookiesFor(id) {
    return accountAccess.normalizeCookies(await this.secrets.load(id));
  }

  #explainThrottleFor(id) {
    return liveViewShared.lazyFor(this.explainThrottles, id, () => createExplainThrottle({
      minIntervalMs: EXPLAIN_MIN_INTERVAL_MS, now: this.now, sleep: this.explainSleep || undefined,
    }));
  }

  #snapshotTrackerFor(id) {
    return liveViewShared.lazyFor(this.snapshotTrackers, id, createSnapshotTracker);
  }

  /** 当前这一场的直播间 ID（内存，不落盘）。 */
  #liveIdFor(id) {
    return liveViewShared.liveIdFor(this.liveSessions, id);
  }

  /** 产线位视图：界面据此画「中控」区（不触发任何平台调用）。 */
  #liveView(id) {
    return liveViewShared.buildLiveView(this.#liveIdFor(id), this.#snapshotTrackerFor(id));
  }

  /**
   * 取当前直播间 ID：先探测，失败则用这一场已经探测到的值（如果有）。
   *
   * 不硬编码默认值：探测失败且手上没有上一场的值时，直接把「没有直播间」交给调用方。
   */
  async #ensureLiveId(id, client) {
    return liveViewShared.ensureLiveId({ liveSessions: this.liveSessions, now: this.now }, id, client);
  }

  /**
   * B1：探测当前直播间（开播后平台有几十秒延迟，所以给出可读引导）。
   * 只读操作，但探测结果决定后续写操作的目标，因此也走账号单例。
   */
  #rotationEntry(accountId) {
    return offlineShared.entryFor(this.rotations, accountId);
  }

  // ---------- 长驻任务公共层（S5） ----------
  //
  // 轮换是这套契约的第一个真实使用者：它的启动/暂停/恢复/停止与每一拍游标都经过
  // 同一套台账。后续的采集、批量换车、备货登记新的 kind 后直接复用，不另写一套状态。

  #collectionEntry(accountId) {
    return offlineShared.entryFor(this.collections, accountId);
  }

  #backlogEntry(accountId) {
    return offlineShared.entryFor(this.backlogs, accountId);
  }

  async #stopCollectionOffline(id, message, code) {
    await offlineShared.stopCollectionOffline({
      entry: this.#collectionEntry(id), jobsRuntime: this.jobsRuntime, jobs: this.jobs,
      emit: (accountId, view) => this.emit('collection', { accountId, view }), view: (id) => this.collectionView(id),
    }, id, message, code);
  }

  /** 换车停线：留下游标（停在中间态的真相不能被清掉），台账收口成终态。 */
  async #stopRebatchOffline(id, message, stopReason) {
    await offlineShared.stopRebatchOffline({
      entry: this.#rebatchEntry(id), jobView: (k, id) => this.jobView(k, id),
      jobsRuntime: this.jobsRuntime, jobs: this.jobs,
      emit: (...args) => this.emit(...args), view: (id) => this.rebatchView(id),
    }, id, message, stopReason);
  }

  /** 备货停线：同样是终态（失效不能靠「继续」恢复）。 */
  async #stopStockOffline(id, message, stopReason) {
    await offlineShared.stopStockOffline({
      entry: this.#stockEntry(id), jobView: (k, id) => this.jobView(k, id),
      jobsRuntime: this.jobsRuntime, jobs: this.jobs,
      emit: (...args) => this.emit(...args), view: (id) => this.stockView(id),
    }, id, message, stopReason);
  }

  async #stopBacklogOffline(id, message) {
    await offlineShared.stopBacklogOffline({
      entry: this.#backlogEntry(id), jobsRuntime: this.jobsRuntime, jobs: this.jobs,
      emit: (accountId, view) => this.emit('backlog', { accountId, view }), view: (id) => this.backlogView(id),
    }, id, message);
  }

  #rebatchEntry(accountId) {
    return offlineShared.entryFor(this.rebatches, accountId);
  }

  #stockEntry(accountId) {
    return offlineShared.entryFor(this.stocks, accountId);
  }

  #shelfOwner(id) {
    return offlineShared.shelfOwner({ stocks: this.stocks, backlogs: this.backlogs }, id);
  }

  async #selfProfile(id) {
    return commentShared.selfProfile({ find: (id) => this.#find(id), cookiesFor: (id) => this.#cookiesFor(id) }, id);
  }

  /** 该账号的任务客户端：优先复用监听器/场控已建立的 client，否则按登录态重建。 */
  async #followClient(id) {
    return commentShared.followClient({
      pollers: this.danmakuPollers, controls: this.fieldControls,
      cookiesFor: (id) => this.#cookiesFor(id), clientFactory: (...args) => this.clientFactory(...args),
    }, id);
  }

  /**
   * 每账号一份发言发送器（跨自动回复/手动回复/场控共享节流时钟）。
   * send 调平台非幂等写；verify 是只读回查：拉最新评论找「自己发的同内容」。
   */
  #commentSenderFor(id) {
    return commentShared.commentSenderFor({
      commentSenders: this.commentSenders, clientFor: () => this.#followClient(id),
      profileFor: () => this.#selfProfile(id), now: this.now, sleep: this.followSleep,
    }, id);
  }

  // ---------- F6：关键词回复库（落盘、去重、重启保留） ----------
  #followSchedule(entry, tick, waitMs) {
    return commentShared.followSchedule(this.jobsRuntime, entry, tick, waitMs);
  }

}
