import { mapTurnEndKind, sessionContextFromMeta } from "./session-task-read.mjs";
import { portfolioActionDraft, linkPortfolioAction } from "./portfolio-actions.mjs";
import { applyProjectPlan } from "./project-plan.mjs";
import { sendBoardPackage, receiveBoardPackage } from "./board-package.mjs";
import { applyDelivery, assertDeliveryAcceptance } from "./delivery-versions.mjs";
import { createBoardResponse } from "./board-response.mjs";
import { createPairedSync } from "./paired-sync.mjs";
import { describeBackupAgent } from "./backup-agent.mjs";
import { createBackupSchedule } from "./backup-schedule.mjs";
import { createBriefSchedule } from "./brief-schedule.mjs";
import { commandPlan, standaloneCommand, standaloneDataDir, standaloneRoute } from "./board-runtime.mjs";
import { isSimpleTodo, sessionStepChoices } from "./session-plan.mjs";
import { captureFields, applyCaptureFields, assertCaptureOwner, mergedCapturesMatch, assertInboxVersion, inboxVersion } from "./session-capture.mjs";
import { createIdeaCommands } from "./ideas.mjs";
import { createSseHub } from "./sse.mjs";
import { boundedTodoProgress } from "./todo-progress.mjs";
import { aiRouteFailureMessage, assertExpectedRoute, createAiRouteController } from "./ai-route.mjs";
import { modelFailureKind, modelFailureAdvice } from "./native-llm.mjs";
import { buildContinuePrompt } from "./continue-prompt.mjs";
import {
  mergeKeyFacts,
  appendManualSteps,
  mergeSubtasks,
  retainedChecklist,
  mergeArtifacts,
  mergeTaskEvidence,
  refreshSessionEvidenceCounts,
  progressFromSubtasks,
  trustedUnfinishedSubtasks,
  keepInProgressForUnfinishedUserWork,
  closeSubtasksForDoneTask,
  reopenIfSubtasksUnfinished,
  syncProgressFromSubtasks,
  goalObjectFor,
  syncGoalStatus,
  sessionPlaceholderTitle,
  clippedTitleVariants,
  titlesAlign,
  isSourceSessionForTask,
  lastAppliedSessionTitle,
  isAutoTrackedTitle,
  canFollowSessionTitle,
  canAnalysisUpdateTitle,
  syncTaskTitleFromSession,
  mergeTaskInto,
  mergeTaskIssues,
  setTaskAcceptanceCriteria,
} from "./task-merge.mjs";
import { createLocalSourceController } from "./local-source-commands.mjs";
import messages from "../locales/en.mjs";
import { createTranslator, currentLanguage, t, runWithLanguage } from "./i18n.mjs";
import { localeFromRequest, localeFromSnapshot, profileNameFromContext, readStoredLocale } from "./locale.mjs";
import { createTextProjection } from "./text-projection.mjs";

const scanTranslators = {
  zh: createTranslator(messages, "zh"),
  en: createTranslator(messages, "en"),
};
/**
 * Super Kanban — host service.
 *
 * Orchestrates the whole host half:
 *   - session discovery + rules/LLM analysis on an automatic scan schedule
 *   - merge policy (stable session↔task binding, locked fields, history)
 *   - persistence (state.json / sessions-cache.json)
 *   - the HTTP surface consumed by client.js (contract: docs/CONTRACT.md)
 *
 * Module boundaries: sessions.mjs = read-only session parsing; analyzer-*.mjs =
 * the two analysis engines; store.mjs = persistence + migrations; http.mjs =
 * protocol/payload helpers; auth.mjs = owner admission; titles.mjs = merge
 * scoring. This file owns board state + orchestration only.
 *
 * Public surface (also the contract with index.mjs):
 *   createKanbanService({ ctx }) -> { handle(req,res,{route,url,method}), start(), stop() }
 *   createKanbanService({ runtime: { kind: "standalone", dataDir } }) -> same owner UI surface,
 *   with only board-local actions. The embedding host still authenticates each request.
 */
import fs from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { homedir } from "node:os";

import { currentAcceptanceReceipt } from "./acceptance.mjs";
import { BACKUP_FILE_LIMIT, encodeBackupFile, FILE_DIGEST, readBackupFile, standaloneBackupState, standaloneExport } from "./backup-file.mjs";
import { sourceKey, suppressExternalRefs } from "./source-records.mjs";
import { implicitNativePrimary as splitPrimary, nativeOwnershipConflict, ownsNativeSession } from "./native-session-ownership.mjs";
import { createTranscriptReview } from "./transcript-review.mjs";
import { previewLocalIndex } from "./local-sources.mjs";
import { createExternalImport } from "./external-import.mjs";
import { createScanTaskIndex, matchSplitSubjects } from "./scan-task-index.mjs";
import { createSessionExclusionIndex, pageSessionExclusions } from "./session-exclusions.mjs";
import { createSessionReadIndex, createSessionReadLane, knownSessionRowsUsable, MAX_SESSION_READS, selectSessionPage } from "./session-reads.mjs";
import { alternateSessionLog, createSessionSource, currentTurnEnd, extractToolCallDetail, NATIVE_IDENTITY_REV, RECENT_WRITE_MS, sessionFileSignature, turnOutcome, workspaceRootContext } from "./sessions.mjs";
import { STALE_SESSION_DAYS, trustedAnalysis } from "./analyzer-rules.mjs";
import { createLlmAnalyzer, PROMPT_POLISH_LIMIT } from "./analyzer-llm.mjs";
import { makeDeliveryFileHandler } from "./delivery-files.mjs";
import { analysisText } from "./analysis-text.mjs";
import { validSessionId, badRequest, classifyError, isStorageFull, clipText, conflict, decodeId, isStringArray, json, notFound, readBody } from "./http.mjs";
import { titleMergeScore } from "./titles.mjs";
import { detachedLinksForEdit, editRelation, issueKey, recoverTaskRelations, retirePendingBatchPeer } from "./task-relations.mjs";
import { preserveRestoreConsent } from "./restore-policy.mjs";
import { changeProjectMemories, dateOnly, notesText, NOTES_LIMIT, PROJECT_NAME_LIMIT } from "./projects.mjs";
import { createQuickChat } from "./quick-chat.mjs";
import { readNativeSchedules } from "./native-schedules.mjs";
import { readJobReceipts } from "./job-receipts.mjs";
import {
  ACCEPTANCE_TEXT_LIMIT,
  AI_CALLS_PER_SCAN_MAX,
  AI_CALLS_PER_SCAN_MIN,
  ARTIFACT_LIMIT,
  createEmptyCache,
  createStore,
  DEFAULT_SETTINGS,
  EVIDENCE_LIMIT,
  EVIDENCE_QUOTE_LIMIT,
  EVIDENCE_TEXT_LIMIT,
  emptyScanState,
  GOAL_TEXT_LIMIT,
  ISSUE_LIMIT,
  ISSUE_TEXT_LIMIT,
  KEYFACT_LIMIT,
  KEYFACT_TEXT_LIMIT,
  MILESTONE_LIMIT,
  MANUAL_SUBTASK_LIMIT,
  isUserSubtask,
  newManualTaskId,
  NEXTSTEP_LIMIT,
  NEXTSTEP_TEXT_LIMIT,
  normalizeAiRoutePair,
  normalizeSettingsPatch,
  positiveSeqOrNull,
  pushHistory,
  markUserEdited,
  recordManualChange,
  REVIEW_SEEN_LIMIT,
  rolloverUsage,
  stableTaskId,
  SUBTASK_LIMIT,
  SUBTASK_TEXT_LIMIT,
  TASK_BATCH_LIMIT,
  RECOVERY_LIMIT,
  WORKSPACE_EXCLUSION_LIMIT,
  canRecoverTask,
  TAG_LIMIT,
  TAG_TEXT_LIMIT,
  TITLE_TEXT_LIMIT,
  truncateTask,
} from "./store.mjs";

const DAY = 86_400_000;
const MAX_AI_CONCURRENCY = 2;
const MAX_SESSIONS_PER_TASK = 12;
const MIN_AI_INTERVAL_MS = 180_000; // v2: same-session re-analysis cooldown
/** v3 AI-phase guards (code constants, not user settings). */
const AI_SCAN_MAX_MS = 600_000; // 10 min wall clock for the whole AI stage
const AI_ERROR_COOLDOWN_MS = 300_000; // 5 min cooldown for sessions whose analysis failed
const AI_CATALOG_TTL_MS = 30_000; // GET /ai/models cache
const AI_CATALOG_TIMEOUT_MS = 12_000; // GET /ai/models and fallback-catalog timeout
const FIELD_NAMES = ["title", "goal", "status", "progress", "priority", "tags", "issues", "nextSteps", "milestones"];
const LOCKABLE_FIELDS = [...FIELD_NAMES, "keyFacts", "subtasks", "artifacts", "goalObject"];
const STATUSES = ["backlog", "in_progress", "blocked", "done"];
/** Chinese labels for generated prompt text (users read the prompt, not the raw key). */
const STATUS_LABELS = {
  get backlog() { return t("待办"); },
  get in_progress() { return t("进行中"); },
  get blocked() { return t("受阻"); },
  get done() { return t("已完成"); },
};
const PRIORITIES = ["P0", "P1", "P2", "P3"];
const SSE_HEARTBEAT_MS = 15_000;
const SSE_MAX_CLIENTS = 32;
/** Drop an SSE client whose unread socket buffer exceeds this (backpressure). */
const SSE_MAX_BUFFER_BYTES = 1024 * 1024;
const TURN_SETTLE_MS = 2000;
const TURN_SCAN_MAX_WAIT_MS = 10_000;
const TURN_SCAN_MIN_INTERVAL_MS = 15_000;
// A finished turn first seen within this window counts as "just ended", so a
// fresh install surfaces today's work without pinning every historical turn.
const REVIEW_FRESH_MS = 10 * 60_000;
const SCAN_SLICE_MS = 25;
/** Bounded in-memory LRU for live tool/call events powering in-board approval details. */
const RECENT_TOOL_CALLS_LIMIT = 200;

function indexSessionChildren(pairs) {
  const children = new Map();
  for (const [childId, parentId] of pairs) {
    if (!children.has(parentId)) children.set(parentId, []);
    children.get(parentId).push(childId);
  }
  return children;
}

/* ------------------------------------------------------------------ */
/* Service                                                             */
/* ------------------------------------------------------------------ */

// Match @deepseek-ai/dsh-home-paths for relative paths, blank overrides and
// quoted tilde prefixes. Marker paths in the segment store are absolute.
export function resolveBoardHome(configured, userHome = homedir()) {
  if (!configured?.trim()) return path.join(userHome, ".dsh");
  if (configured === "~") return userHome;
  if (/^~[\\/]/.test(configured)) return path.resolve(path.join(userHome, configured.slice(2)));
  return path.resolve(configured);
}

export function createKanbanService({ ctx: hostContext, runtime, syncHome, aiScanMaxMs, aiCatalogTimeoutMs, localPreview = previewLocalIndex, transcriptRead = previewLocalIndex, makeSessionReadLane = createSessionReadLane, makeScanReadLane = createSessionReadLane } = {}) {
  const dataDir = standaloneDataDir(runtime);
  const standalone = dataDir !== null;
  const ctx = standalone ? undefined : hostContext;
  const logger = ctx?.logger;
  const dshHome = standalone ? null : resolveBoardHome(process.env.DSH_HOME);
  const boardResponses = { full: createBoardResponse(), summary: createBoardResponse() };
  const textProjection = standalone
    ? { revision: () => null, text: value => value, task: task => task, tasks: tasks => tasks }
    : createTextProjection(dshHome, logger, { enabled: () => currentLanguage() === "en" });
  const source = standalone ? null : createSessionSource({ dshHome, logger });
  const sessionReads = standalone ? null : makeSessionReadLane(dshHome);
  // A link edit must be able to supersede an in-flight transcript import. This
  // separate metadata-only FIFO starts lazily and retires after two idle seconds.
  const bindingReads = standalone ? null : makeSessionReadLane(dshHome, { idleMs: 2_000 });
  // Scans can run for minutes. Never put their decoding or citations ahead of
  // interactive reads; reuse one cancellable worker and its bounded parse cache.
  const scanReads = standalone ? null : makeScanReadLane(dshHome, { parsedCacheLimit: MAX_AI_CONCURRENCY });
  const requestIndex = standalone ? null : createSessionReadIndex({
    discover: (signal) => sessionReads.read({ kind: "discover" }, signal),
    apply: applySessionIndex,
  });
  const sessionReadClients = new Set();
  const coldTurns = new Map(); // one pending classification for each cold, linked session
  const coldTurnAbort = new AbortController();
  const archiveChecks = new Set(); // at most MAX_SESSION_READS, only while a preview is outstanding
  // The analyzer resolves the DSH native llm service lazily from `ctx`; a host
  // composition without one degrades AI analysis to the rules engine.
  const analyzer = standalone ? null : createLlmAnalyzer({ ctx, logger, reserveUnit: reserveAiUnit });
  const store = createStore(standalone ? { dataDir } : { dshHome, logger });
  // Scope on-device preferences without returning a home or workspace path.
  const boardId = createHash("sha256").update(JSON.stringify(["board/v1", standalone, store.dir])).digest("hex");
  const briefSchedule = createBriefSchedule(store);
  function currentForBackup() {
    if (stopped) throw Object.assign(new Error(t("服务已停止")), { code: "stopped" });
    if (scanPromise || aiBusy || queuedStateSave) throw conflict(t("请等待扫描或研判结束后再恢复"));
    if (loaded.stateWriteBlocked || storageFailed) throw stateStorageError();
    return state;
  }
  const packageOptions = { store, standalone, current: currentForBackup,
    decode: backup => decodeBackup({ backup }).restored,
    commit(next, portable, installCopies, reason) {
      commitState(() => {
        if (portable) state = structuredClone(next);
        else useRestoredBoard(next, true);
      }, "task", { restorePointReason: reason, installCopies });
      recoveryEpoch = randomUUID();
      lastManualScan = null;
      localSources?.onCommandSettled("backup.restore", {});
      externalImport?.clear();
      transcriptReview.clear();
    },
  };
  const pairedSync = createPairedSync({ ...packageOptions, syncHome, onAttention: () => emitChanged("settings") });
  const backupSchedule = createBackupSchedule({ store, standalone, current: currentForBackup });
  let reportedLanguage = null;
  let backupFileInFlight = false;
  function resolveBoardLanguage() {
    if (reportedLanguage) return reportedLanguage;
    if (standalone) return "zh";
    return localeFromSnapshot(ctx) || readStoredLocale(dshHome, profileNameFromContext(ctx)) || "zh";
  }
  /**
   * Test seams only (production uses the module constants): the AI-phase wall
   * clock and the model-catalog timeout.
   */
  const aiScanMaxMsValue = Number.isFinite(aiScanMaxMs) && aiScanMaxMs >= 0 ? aiScanMaxMs : AI_SCAN_MAX_MS;
  const aiCatalogTimeoutMsValue =
    Number.isFinite(aiCatalogTimeoutMs) && aiCatalogTimeoutMs > 0 ? aiCatalogTimeoutMs : AI_CATALOG_TIMEOUT_MS;

  const exclusions = createSessionExclusionIndex();
  const loaded = runWithLanguage(resolveBoardLanguage(), () => store.load());
  let state = loaded.state;
  if (standalone) {
    Object.assign(state.settings, { autoScan: false, aiEnabled: false, model: "", aiProvider: "", aiModel: "" });
    delete state.settings.jobReceipts;
  } else state.settings.jobReceipts ??= false; // DSH only. Keep the legacy Mini App settings shape unchanged.
  const priorManualScan = state.scanHistory.find((entry) => entry.scan.manual)?.scan;
  let lastManualScan = priorManualScan || (state.scan.manual && state.scan.finishedAt ? state.scan : null);
  lastManualScan = lastManualScan ? { scan: lastManualScan, messages: null } : null;
  let scanDetails = null;
  let cache = loaded.cache;
  let stopped = false;
  const handleDeliveryFiles = makeDeliveryFileHandler(store, () => {
    if (stopped) throw Object.assign(new Error("stopped"), { code: "stopped" });
    if (loaded.stateWriteBlocked || storageFailed) throw stateStorageError();
    return state.tasks;
  });
  state.usage = rolloverUsage(state.usage);
  // Additive fields: hand-edited or older state files may not carry the ledgers.
  if (!state.reviewSeen || typeof state.reviewSeen !== "object") state.reviewSeen = {};
  if (!state.reviewDeferred || typeof state.reviewDeferred !== "object") state.reviewDeferred = {};

  /** id -> SessionMeta (compact, includes workspace + last todo counts). */
  let sessionsById = new Map();
  /** parent session id -> child (subagent) session ids. */
  let parentToChildren = indexSessionChildren(Object.entries(cache.sessions).flatMap(([id, entry]) => {
    const meta = entry?.meta;
    return meta?.parentSession && !meta.parseError ? [[id, meta.parentSession]] : [];
  }));
  /** `${sessionId}\0${callId}` -> live tool/call payload for instant approval previews. */
  const recentToolCalls = new Map();
  /** sessionId -> latest execution context observed on session/event. */
  const liveRoots = new Map();

  function rememberBounded(map, key, value, limit) {
    map.delete(key);
    map.set(key, value);
    while (map.size > limit) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }

  function executionContext(session, id) {
    // A resumed session may already be on a remote host when the plugin loads.
    // Snapshot at call time. A later change must never relocate an earlier command.
    try {
      const directory = ctx?.get?.("workingDirectory");
      if (typeof directory?.host === "function" && typeof directory.get === "function") {
        return workspaceRootContext({ cwd: directory.get(session), host: directory.host(session) });
      }
    } catch {
      return liveRoots.get(id)?.context || { cwd: null, hostId: null };
    }
    return liveRoots.get(id)?.context || { cwd: session?.header?.cwd || metaForSessionId(id)?.cwd || null };
  }

  function rememberLiveToolCall(sessionId, call) {
    if (!sessionId || !call?.callId) return;
    // A malformed replacement must also supersede a previous preview on disk.
    const detail = extractToolCallDetail(call);
    rememberBounded(recentToolCalls, `${sessionId}\0${call.callId}`, detail, RECENT_TOOL_CALLS_LIMIT);
  }

  let scanPromise = null;
  let scanModelAbort = null;
  let scanMessages = null;
  let scanHasConclusion = false;
  let scanCancel = false;
  let scanAbort = null;
  /**
   * Single in-process AI mutex. `task.analyze` / `task.polishPrompt` and scans
   * share ONE analyzer instance (budget, transport, retries), so overlapping them
   * would let the two flows reset each other's budget and corrupt usage/session
   * accounting. Explicit AI commands own this flag; scans are refused while it is
   * set (and auto scans silently retry on their next tick).
   */
  let aiBusy = false;
  let explicitAiAbort = null;
  let lastAiBusySkipLoggedAt = 0;
  let startupTimer = null;
  let autoTimer = null;
  let turnScanSettledAt = 0;
  let turnScanDeadline = 0;
  let lastScanStartedAt = 0;
  let lastGlobalScanFinishedAt = null; // Local scheduling clock; not a last-success timestamp.
  let offSessionEvents = null;
  let saveTimer = null;
  let queuedStateSave = false;
  let storageFailed = loaded.stateWriteBlocked;
  let stateRepairPending = loaded.repairedState, cacheWritePending = loaded.repairedCache;
  let lastStorageCode = null;
  const sharedStorage = () => loaded.sharedStateChanged ? "state" : loaded.sharedCacheChanged ? "cache" : null;
  const sharedMessage = () => standalone ? t("其他实例已更新看板。请关闭共用此目录的实例，再重新打开看板以载入最新数据。")
    : loaded.sharedStateChanged ? t("其他 DSH 实例或本地工具已更新看板。本实例不会覆盖它；请关闭共用此目录的实例，再重启一个以载入最新数据。") : t("其他实例已更新会话缓存，本实例已暂停扫描。请关闭共用此目录的实例，再重启一个；任务仍可编辑。");
  function stateStorageError() {
    if (loaded.sharedStateChanged) return Object.assign(new Error(sharedMessage()), { code: "storage-conflict" });
    if (lastStorageCode === "ENOSPC") return Object.assign(new Error(t("磁盘空间不足。请释放空间后重试，导入前请重新预览。")), { code: "ENOSPC" });
    if (lastStorageCode === "restore-point-unavailable") return Object.assign(new Error(t("无法保存当前看板的恢复点")), { code: "storage-unavailable" });
    if (lastStorageCode === "storage-busy" && !loaded.stateWriteBlocked) return Object.assign(new Error(t("另一个实例正在保存，请稍后重试。")), { code: "storage-busy" });
    const message = !loaded.stateWriteBlocked ? t("无法保存看板，请检查存储后重试")
      : standalone ? t("无法读取看板存储，请检查后重新打开看板") : t("无法读取看板存储，请检查后重启 DSH");
    return Object.assign(new Error(message), { code: "storage-unavailable" });
  }
  let scanDigestBytes = []; // digest byte sizes of the current scan (usage.lastScan.digestBytesAvg)
  let scanRetiredMaintenanceCards = 0;
  let scanUsageRecorded = { calls: 0, attempts: 0, tokens: 0 };

  /** Host loggers are external code: a broken logger must never break the board. */
  function logInfo(message) {
    try {
      logger?.info?.(message);
    } catch {
      /* ignore logger failures */
    }
  }
  function logWarn(message) {
    try {
      logger?.warn?.(message);
    } catch {
      /* ignore logger failures */
    }
  }

  /* --------------------- AI: route + catalog helpers ------------------ */

  const aiRoute = standalone ? null : createAiRouteController({
    ctx,
    getSettings: () => state.settings,
    logWarn,
    catalogTimeoutMs: aiCatalogTimeoutMsValue,
    catalogTtlMs: AI_CATALOG_TTL_MS,
  });
  const { llmService, defaultModelSelection, aiSelection, resolveAiRoute, getAiCatalog, invalidateAiCatalog } = aiRoute || {};
  const quickChat = standalone ? null : createQuickChat({ llmService, resolveAiRoute });

  const sseHub = createSseHub({
    getScanState: () => state.scan,
    getTaskCount: () => state.tasks.length,
    maxClients: SSE_MAX_CLIENTS,
    heartbeatMs: SSE_HEARTBEAT_MS,
    maxBufferBytes: SSE_MAX_BUFFER_BYTES,
  });
  const { broadcast, emitChanged, broadcastScan, handleSse } = sseHub;

  /** Snapshot of the analyzer budget (call/attempt accounting; never throws). */
  function readAnalyzerBudget() {
    try {
      const budget = typeof analyzer.getBudget === "function" ? analyzer.getBudget() : null;
      return {
        calls: Math.max(0, Number(budget?.calls) || 0),
        attempts: Math.max(0, Number(budget?.attempts) || 0),
        tokens: Math.max(0, Number(budget?.tokens) || 0),
      };
    } catch {
      return { calls: 0, attempts: 0, tokens: 0 };
    }
  }

  /** Record a failed analysis so the session cools down before the next try. */
  function aiRouteKey(route) { return JSON.stringify([route.provider, route.model]); }

  function markAiError(meta, route) {
    const entry = cache.sessions[meta.id] || { sigKey: meta.sigKey, meta };
    entry.meta = {
      ...(entry.meta || meta),
      llmError: "llm-failed",
      aiErrorRoute: aiRouteKey(route),
      aiErrorAt: new Date().toISOString(),
    };
    cache.sessions[meta.id] = entry;
    sessionsById.set(meta.id, entry.meta);
  }

  /**
   * Per-scan AI budget limit: "auto" is unbounded here (the daily remaining caps
   * it), "fixed" is the sanitized `maxAiCallsPerScan`.
   */
  function perScanAiLimit() {
    if (state.settings.aiBudgetMode !== "fixed") return Number.POSITIVE_INFINITY;
    const value = Number(state.settings.maxAiCallsPerScan);
    if (!Number.isFinite(value)) return DEFAULT_SETTINGS.maxAiCallsPerScan;
    return Math.min(AI_CALLS_PER_SCAN_MAX, Math.max(AI_CALLS_PER_SCAN_MIN, Math.round(value)));
  }

  /** Deterministic AI order: never-analyzed debt > changed > recent activity > id. */
  function compareAiJobs(a, b) {
    if (Boolean(a.firstAnalysis) !== Boolean(b.firstAnalysis)) return a.firstAnalysis ? -1 : 1;
    if (Boolean(a.changed) !== Boolean(b.changed)) return a.changed ? -1 : 1;
    const byActivity = (b.meta.lastActivityAt || 0) - (a.meta.lastActivityAt || 0);
    if (byActivity !== 0) return byActivity;
    return String(a.meta.id).localeCompare(String(b.meta.id));
  }

  /**
   * Claim the shared AI mutex for one explicit command.
   * Throws before any budget/usage bookkeeping starts; the caller must release
   * it in a `finally` so every return/throw path frees it. `stopped` maps to 503
   * through the shared http.classifyError.
   */
  function acquireAiTask() {
    if (stopped) throw Object.assign(new Error(t("服务已停止")), { code: "stopped" });
    if (loaded.stateWriteBlocked) throw stateStorageError();
    if (scanPromise) throw conflict(t("扫描进行中，请稍后再试"));
    if (aiBusy) throw conflict(t("其他 AI 任务进行中，请稍后再试"));
    aiBusy = true;
    explicitAiAbort = new AbortController();
    return explicitAiAbort.signal;
  }

  function releaseAiTask() {
    aiBusy = false;
    explicitAiAbort = null;
  }

  /** Keep the display text available to both languages without relabeling the scan's generated data. */
  function setScanMessage(render) {
    const localized = { zh: render(scanTranslators.zh), en: render(scanTranslators.en) };
    state.scan.message = localized[currentLanguage()];
    scanMessages = { startedAt: state.scan.startedAt, original: state.scan.message, localized };
  }

  /** Compose the human-readable scan conclusion (the host owns scan.message). */
  function buildScanMessage(t, {
    lowValueSkipped = 0,
    unavailableRoute = null,
    aiDeferredReason = null,
    aiBudget = 0,
    aiPending = 0,
    providerStopCode = null,
  } = {}) {
    const failures = state.scan.sessionReadFailures + state.scan.applyFailures;
    const sourceIssues = state.scan.externalSourceIssues;
    const parts = [failures
      ? t("扫描部分完成：{0} 个会话未失败 · {1} 个失败", [Math.max(0, state.scan.processed - failures), failures])
      : sourceIssues.length
        ? t("扫描部分完成：{0}/{1} 个会话", [state.scan.processed, state.scan.total])
        : t("扫描完成：{0}/{1} 个会话", [state.scan.processed, state.scan.total])];
    if (sourceIssues.length) {
      const count = (status) => sourceIssues.reduce((n, issue) => n + (issue.status === status ? issue.count : 0), 0);
      parts.push(t("外部来源未全部刷新：{0} 个失败，{1} 个待重试", [count("failed"), count("deferred")]));
    }
    const usedAfter = state.usage.budgetUsed;
    const dailyLimit = Number(state.settings.dailyAiCallLimit) || DEFAULT_SETTINGS.dailyAiCallLimit;
    const pending = Math.max(0, Math.round(Number(aiPending) || 0));
    if (state.scan.aiCalls > 0) parts.push(t("AI {0} 次/{1} tokens", [state.scan.aiCalls, state.scan.tokens]));
    else if (state.settings.aiEnabled && !state.scan.aiBudgetUsed) parts.push(t("本次无 AI 调用"));
    if (lowValueSkipped > 0) parts.push(t("低价值跳过 {0}", [lowValueSkipped]));
    if (state.scan.sessionReadFailures > 0) parts.push(t("{0} 个会话读取失败", [state.scan.sessionReadFailures]));
    if (state.scan.applyFailures > 0) parts.push(t("{0} 个会话未能更新任务", [state.scan.applyFailures]));
    if (state.scan.conversationSkipped > 0) parts.push(t("跳过 {0} 个闲聊会话", [state.scan.conversationSkipped]));
    if (unavailableRoute) parts.push(aiRouteFailureMessage(unavailableRoute, t));
    if (providerStopCode) parts.push(t("{0} 本轮其余会话使用本地规则。", [modelFailureAdvice(providerStopCode, t)]));
    if (aiDeferredReason === "daily") {
      parts.push(t("今日 AI 预算已用完（{0}/{1}）", [usedAfter, dailyLimit]));
      if (pending > 0) parts.push(t("剩余 {0} 个会话可在看板每日额度重置后扫描（本次其余仅规则）", [pending]));
    } else if (aiDeferredReason === "time") {
      parts.push(t("本次 AI 阶段已达 10 分钟上限"));
      if (pending > 0) parts.push(t("剩余 {0} 个会话下次扫描继续", [pending]));
    } else if (aiDeferredReason === "settings") {
      parts.push(t("研判设置已更新，剩余会话使用本地规则"));
      if (pending > 0) parts.push(t("剩余 {0} 个会话下次扫描继续", [pending]));
    } else if (aiDeferredReason === "storage") {
      parts.push(t("无法保存或读取 AI 额度记录，剩余会话使用本地规则。请检查本地存储后重试。"));
      if (pending > 0) parts.push(t("剩余 {0} 个会话下次扫描继续", [pending]));
    } else if (aiDeferredReason === "budget") {
      parts.push(t("本次 AI 预算已用完（{0} 次）其余仅规则", [Math.max(0, Math.round(Number(aiBudget) || 0))]));
      if (pending > 0) parts.push(t("剩余 {0} 个会话下次扫描继续", [pending]));
    } else if (pending > 0) {
      parts.push(t("剩余 {0} 个会话下次扫描继续", [pending]));
    }
    if (state.scan.aiFailures > 0) parts.push(t("{0} 个会话研判失败{1}", [state.scan.aiFailures,
      providerStopCode || aiDeferredReason === "daily" ? "" : t("，最早可在 5 分钟后重新扫描")]));
    const summary = parts.join(" · ");
    return state.scan.historicalSkipped ? summary + t(" · 跳过 {0} 个历史会话", [state.scan.historicalSkipped]) : summary;
  }

  for (const diagnostic of loaded.diagnostics) {
    logWarn(`[super-kanban] store: ${diagnostic.kind}`);
  }
  logInfo(
    `[super-kanban] host ready · tasks=${state.tasks.length} · sessions cached=${Object.keys(cache.sessions).length}`,
  );

  /* ------------------------------ persistence ---------------------- */

  function persistState(options) {
    try {
      store.saveState(state, options);
      storageFailed = false;
      stateRepairPending = false;
      lastStorageCode = null;
      return true;
    } catch (error) {
      if (options?.installCopies && error.code === "revision-conflict") throw error;
      const code = isStorageFull(error) ? "ENOSPC" : error?.code || "unknown";
      const changed = !storageFailed || lastStorageCode !== code;
      storageFailed = true;
      lastStorageCode = code;
      if (changed && !stopped) emitChanged("settings");
      logWarn(`[super-kanban] state write failed (${error?.code || "unknown"})`);
      return false;
    }
  }

  /** Synchronous commit boundary: publish changes only after the atomic write. */
  function commitState(change, reason = "task", { skipTaskTruncation = false, singleTaskId, restorePointReason, installCopies } = {}) {
    if (loaded.stateWriteBlocked) throw stateStorageError();
    const previous = state;
    let saveOptions = skipTaskTruncation ? { dirtyTasks: [] } : undefined;
    if (typeof singleTaskId === "string" && !scanPromise && !aiBusy && !saveTimer && !storageFailed) {
      const index = previous.tasks.findIndex((task) => task.id === singleTaskId);
      if (index < 0) throw notFound("task-not-found");
      // Keep unrelated normalized cards by reference, but isolate board order,
      // review ledgers and all other metadata until the write succeeds.
      const draft = structuredClone({ ...previous, tasks: [] });
      draft.tasks = previous.tasks.slice();
      const task = structuredClone(previous.tasks[index]);
      draft.tasks[index] = task;
      saveOptions = { dirtyTasks: [task] };
      state = draft;
    } else {
      // Other commands, pending background work and storage retries may touch
      // several cards. Keep the original full transaction boundary for these.
      state = structuredClone(previous);
    }
    try {
      const result = change();
      if (restorePointReason) saveOptions = { ...saveOptions, restorePoint: { reason: restorePointReason, state: previous } };
      if (installCopies) saveOptions = { ...saveOptions, installCopies };
      if (!persistState(saveOptions)) {
        throw stateStorageError();
      }
      // This commit already covered the queued state. Preserve the derived
      // session cache update even if no further scan step is scheduled.
      if (saveTimer && queuedStateSave) {
        clearTimeout(saveTimer);
        saveTimer = null;
        queuedStateSave = false;
        persistCache();
      }
      emitChanged(reason, reason === "task" ? 1 : 0);
      return result;
    } catch (error) {
      state = previous;
      throw error;
    }
  }

  function decodeBackup(payload) {
    let raw = payload.backup?.state;
    let legacyPoint = false;
    if (payload.restorePointId) {
      try {
        const point = store.inspectRestorePoint(payload.restorePointId);
        raw = point.state;
        legacyPoint = !point.verified;
      } catch { throw badRequest(t("无法读取或核对该恢复点。请刷新列表或改选其他恢复点。")); }
    }
    try {
      const content = standalone ? standaloneBackupState(payload.backup, payload.restorePointId ? raw : undefined) : raw;
      const restored = store.readBackup(content);
      // Never apply DSH's default model or restore host settings in a Mini App.
      if (standalone) restored.settings = content.settings;
      else preserveRestoreConsent(state, restored);
      const hasIdeas = Object.hasOwn(raw, "ideas");
      if (!hasIdeas) restored.ideas = structuredClone(state.ideas);
      const hash = payload[FILE_DIGEST] || createHash("sha256").update(JSON.stringify(raw)).digest("hex");
      return { restored, hash, hasIdeas, legacyPoint };
    } catch (error) {
      throw badRequest(error.message);
    }
  }

  /** Portable files carry cards, not the host's review history. Reuse local
   * watermarks only for the same native source AND the same review-owning
   * card incarnation. A local restore point instead carries its own history. */
  function retainLocalReviewWatermarks(restored) {
    restored.reviewSeen = Object.create(null);
    restored.reviewDeferred = Object.create(null);
    const currentOwners = createScanTaskIndex(() => state.tasks);
    const restoredOwners = createScanTaskIndex(() => restored.tasks);
    const ids = new Set([...Object.keys(state.reviewSeen), ...Object.keys(state.reviewDeferred)]);
    for (const sid of ids) {
      const current = currentOwners.reviewOwner(sid);
      const incoming = restoredOwners.reviewOwner(sid);
      if (!current || !incoming || current.id !== incoming.id || typeof current.createdAt !== "string" ||
          !Number.isFinite(Date.parse(current.createdAt)) || current.createdAt !== incoming.createdAt) continue;

      // "Seen" includes turns merely surfaced, not necessarily acknowledged.
      // Leave an outstanding local turn eligible when restoring an older file.
      const pending = current.review?.sessionId === sid ? current.review : null;
      const seen = Number(state.reviewSeen[sid]) || 0;
      const watermark = pending ? Math.min(seen, Number(pending.seq) - 1) : seen;
      if (watermark > 0) restored.reviewSeen[sid] = watermark;
      if (!pending && Object.hasOwn(state.reviewDeferred, sid)) restored.reviewDeferred[sid] = state.reviewDeferred[sid];
    }
  }

  // An ID that refers to two rows cannot be recovered by ID. A legacy row
  // without a usable title would be dropped when its recovery snapshot loads.
  function unsafeRecoveryIds() {
    const seen = new Set(), unsafe = new Set();
    for (const task of state.tasks) {
      if (seen.has(task.id) || !canRecoverTask(task)) unsafe.add(task.id);
      seen.add(task.id);
    }
    return unsafe;
  }

  function useRestoredBoard(restored, hasIdeas, restorePointId) {
    const currentTasks = new Map(state.tasks.map((task) => [task.id, task.updatedAt]));
    const currentProjects = new Map(state.projects.map((project) => [project.id, project.updatedAt]));
    const floor = Date.parse(state.savedAt) || 0;
    // Restoring invalidates open editors, not the provenance of unchanged
    // notes. Never refresh a link that was already stale in the source.
    const revisions = new Map();
    for (const task of restored.tasks) {
      revisions.set(task.id, { task, prior: task.updatedAt });
      touchRecoveredTask(task, restored.recovery, Math.max(floor, Date.parse(currentTasks.get(task.id)) || 0));
    }
    for (const project of restored.projects) {
      for (const row of project.memories || []) {
        const link = row.source, match = link && revisions.get(link.taskId);
        if (match && match.task.projectId === project.id && match.task.createdAt === link.createdAt &&
            match.prior === link.updatedAt) link.updatedAt = match.task.updatedAt;
      }
      touchTask(project, Math.max(floor, Date.parse(currentProjects.get(project.id)) || 0));
    }
    if (hasIdeas) {
      const currentIdeas = new Map(state.ideas.map((idea) => [idea.id, idea.updatedAt]));
      for (const idea of restored.ideas) touchTask(idea, Math.max(floor, Date.parse(currentIdeas.get(idea.id)) || 0));
    }
    const currentUsage = rolloverUsage(state.usage);
    for (const field of ["budgetUsed", "calls", "attempts", "tokens"]) {
      restored.usage[field] = Math.max(restored.usage[field], currentUsage[field]);
    }
    if (!standalone && !restorePointId) retainLocalReviewWatermarks(restored);
    restored.savedAt = state.savedAt;
    restored.syncEpoch = randomUUID();
    restored.pairEpoch = randomUUID();
    state = restored;
    return { count: state.tasks.length };
  }

  function rebuildableTasks() {
    const protectedIds = new Set(state.tasks.filter((task) => task.origin !== "auto" || task.pinned || task.archived || task.review ||
      task.completionBasis === "user" || task.lockedFields?.length || task.externalRefs?.length || task.localFiles?.length ||
      task.notes || task.acceptanceCriteria || task.dueDate || task.followUpDate || task.subtasks?.some(isUserSubtask) ||
      task.issues?.some((item) => item.source === "manual") || task.history?.some((entry) => entry.by === "user") ||
      task.sessions?.some((entry) => entry.linkedByUser) || task.relations?.length).map((task) => task.id));
    for (const id of unsafeRecoveryIds()) protectedIds.add(id);
    const relatedIds = new Set(state.tasks.flatMap((task) => (task.relations || []).map((relation) => relation.taskId)));
    for (const entry of state.recovery) {
      if (entry.beforeTarget?.id) relatedIds.add(entry.beforeTarget.id);
      for (const relation of entry.task?.relations || []) relatedIds.add(relation.taskId);
    }
    return state.tasks.filter((task) => !protectedIds.has(task.id) && !relatedIds.has(task.id));
  }

  function assertStatusEditable(task) {
    if (task.archived) throw conflict(t("请先恢复归档任务再更改状态"));
  }

  function assertTaskCompletable(task) {
    if (task.subtasks?.some((item) => !item.done)) throw conflict(t("任务还有未完成的子任务，请先处理再完成"));
  }

  function touchTask(task, after = 0) {
    task.updatedAt = new Date(Math.max(Date.now(), (Date.parse(task.updatedAt) || 0) + 1, after + 1)).toISOString();
  }

  function touchRecoveredTask(task, recovery, after) {
    const previous = task.updatedAt;
    touchTask(task, after);
    if (typeof previous !== "string" || !previous) return;
    for (const entry of recovery) {
      if (entry.kind === "merge" && entry.beforeTarget?.id === task.id && entry.targetUpdatedAt === previous) {
        entry.targetUpdatedAt = task.updatedAt;
      }
    }
  }

  function persistCache() {
    if (loaded.cacheWriteBlocked || loaded.stateWriteBlocked) return false;
    const priorConflict = sharedStorage();
    try {
      store.saveCache(cache);
      cacheWritePending = false;
      return true;
    } catch (error) {
      cacheWritePending = true;
      if (sharedStorage() !== priorConflict && !stopped) emitChanged("settings");
      logWarn("[super-kanban] failed to save session cache");
      return false;
    }
  }

  /** Persist state at most every few seconds during a long scan. */
  function schedulePersist() {
    if (stopped) return;
    queuedStateSave = true;
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      const writeState = queuedStateSave;
      queuedStateSave = false;
      if (!writeState || persistState()) persistCache();
    }, 2000);
  }

  /* ------------------------------ derived state -------------------- */

  function workspaceById(id) {
    return state.workspaces.find((workspace) => workspace.id === id) || null;
  }

  function boardWorkspaces({ forSources = false } = {}) {
    if (standalone) return [];
    const registry = source.readWorkspaceRegistry();
    if (registry.diagnostics.length) {
      if (!forSources) return state.workspaces;
      // Cached labels can still be shown, but cannot authorize local reads.
      // A profile using only cwd-derived workspaces may never have had a
      // registry. Treat other failures as unknown, not an empty registry.
      const discovered = new Set(state.workspaces.filter(w => w.source === "discovered").map(w => w.id));
      if (!registry.diagnostics.every(d => d.missing) || discovered.size !== state.workspaces.length ||
          state.settings.excludeWorkspaces.some(id => !discovered.has(id))) return null;
    }
    const cached = new Map(state.workspaces.map((workspace) => [workspace.id, workspace]));
    const excluded = new Set(state.settings.excludeWorkspaces);
    const current = registry.workspaces.map((workspace) => ({
      id: workspace.id, title: workspace.title, path: workspace.path, source: workspace.source,
      sessionCount: cached.get(workspace.id)?.sessionCount ?? workspace.sessionIds.length,
      lastActivityAt: cached.get(workspace.id)?.lastActivityAt ?? 0,
      included: !excluded.has(workspace.id),
    }));
    const registered = new Set(current.map((workspace) => workspace.id));
    return [...current, ...state.workspaces.filter((workspace) => workspace.source === "discovered" && !registered.has(workspace.id))];
  }

  function computeStats() {
    const active = state.tasks.filter((task) => !task.archived);
    const byStatus = { backlog: 0, in_progress: 0, blocked: 0, done: 0 };
    let progressSum = 0;
    let progressCount = 0;
    let issues = 0;
    let aiAnalyzed = 0;
    for (const task of active) {
      if (byStatus[task.status] !== undefined) byStatus[task.status] += 1;
      if (Number.isFinite(task.progress)) {
        progressSum += task.progress;
        progressCount += 1;
      }
      issues += Array.isArray(task.issues) ? task.issues.length : 0;
      if (task.ai && task.ai.analyzedAt) aiAnalyzed += 1;
    }
    const total = state.tasks.length;
    const archived = total - active.length;
    const now = Date.now();
    let activeSessions = 0;
    for (const entry of Object.values(cache.sessions)) {
      if (entry?.meta?.lastActivityAt && now - entry.meta.lastActivityAt < DAY) activeSessions += 1;
    }
    return {
      total,
      archived,
      byStatus,
      doneRate: active.length > 0 ? Math.round((byStatus.done / active.length) * 100) / 100 : 0,
      activeSessions,
      avgProgress: progressCount > 0 ? Math.round(progressSum / progressCount) : 0,
      aiAnalyzed,
      issues,
    };
  }

  function computeActivity(days = 14) {
    const counts = new Map();
    const now = Date.now();
    for (let offset = days - 1; offset >= 0; offset -= 1) {
      counts.set(new Date(now - offset * DAY).toISOString().slice(0, 10), 0);
    }
    for (const entry of Object.values(cache.sessions)) {
      const activity = entry?.meta?.activity;
      if (!activity) continue;
      for (const [day, count] of Object.entries(activity)) {
        if (counts.has(day)) counts.set(day, counts.get(day) + count);
      }
    }
    return [...counts.entries()].map(([day, count]) => ({ day, count }));
  }

  function computeWorkspaces(discoveryWorkspaces = null, sessions = null) {
    const metas = sessions || [...sessionsById.values()];
    const lastActivity = new Map();
    const mainSessionCounts = new Map();
    for (const meta of metas) {
      if (!meta.workspaceId) continue;
      const previous = lastActivity.get(meta.workspaceId) || 0;
      lastActivity.set(meta.workspaceId, Math.max(previous, meta.lastActivityAt || 0));
      if (meta.origin === "main") mainSessionCounts.set(meta.workspaceId, (mainSessionCounts.get(meta.workspaceId) || 0) + 1);
    }
    const base = discoveryWorkspaces || state.workspaces;
    const excluded = new Set(state.settings.excludeWorkspaces || []);
    return base.map((workspace) => ({
      id: workspace.id,
      title: workspace.title,
      path: workspace.path,
      sessionCount:
        discoveryWorkspaces && sessions
          ? mainSessionCounts.get(workspace.id) || 0
          : workspace.sessionCount || 0,
      included: !excluded.has(workspace.id),
      lastActivityAt: lastActivity.get(workspace.id) || workspace.lastActivityAt || 0,
      source: workspace.source || "registry",
    }));
  }

  function fileWriteOverlaps() {
    const now = Date.now();
    const cutoff = now - RECENT_WRITE_MS;
    const ids = new Set();
    for (const task of state.tasks) {
      if (task.archived) continue;
      if (task.primarySessionId) ids.add(task.primarySessionId);
      for (const session of task.sessions || []) if (session?.id) ids.add(session.id);
    }
    const groups = new Map();
    for (const id of ids) {
      const meta = cache.sessions[id]?.meta;
      if (meta?.parseError || !meta?.hasOpenTurn || !Array.isArray(meta.recentWrites)) continue;
      for (const write of meta.recentWrites) {
        if (!write?.key || !write.path || !Number.isFinite(write.at) || write.at < cutoff || write.at > now) continue;
        if (!groups.has(write.key)) groups.set(write.key, { path: write.path, sessions: [] });
        groups.get(write.key).sessions.push({ id, at: write.at, seq: write.seq });
      }
    }
    return [...groups.values()].filter((group) => group.sessions.length > 1).slice(0, 100);
  }

  function localizedScan(scan, messages, projection = textProjection) {
    const hasCurrentText = messages && messages.startedAt === scan.startedAt && messages.original === scan.message;
    return {
      ...scan,
      message: scan.state === "idle" && !scan.startedAt ? t("等待首次扫描")
        : hasCurrentText ? messages.localized[currentLanguage()] : projection.text(scan.message),
    };
  }

  // A trash row selects an action, not a permanent card ID. A restored
  // card gets a newer revision before it can be deleted or merged again.
  // The epoch also invalidates old tabs on host restart / whole-board restore.
  let recoveryEpoch = randomUUID();
  function recoveryReceipt(entry) {
    return JSON.stringify([recoveryEpoch, entry.task.id, entry.task.createdAt, entry.task.updatedAt,
      entry.kind, entry.at, entry.beforeTarget?.id, entry.targetUpdatedAt]);
  }

  function boardMetadata(projection = textProjection, summary = false) {
    return {
      ok: true,
      capabilities: { standalone, personalPlan: true, projectPlan: true, portfolioActions: true, sessionChecklistLimit: MANUAL_SUBTASK_LIMIT, sourceAutoImport: !standalone, projectCreateReceipts: true, projectCreateMissingGuard: true, taskCreateReceipts: true, ideaCreateReceipts: true },
      projects: state.projects,
      ideas: state.ideas,
      localSources: localSources?.metadataSources() || [],
      writeOverlaps: fileWriteOverlaps(),
      storage: { boardId, writable: !storageFailed && !loaded.stateWriteBlocked,
        cacheWritable: standalone ? undefined : !loaded.cacheWriteBlocked && !loaded.sharedStateChanged,
        savedAt: state.savedAt, requiresRestart: loaded.stateWriteBlocked, conflict: sharedStorage() },
      maintenance: {
        ...(pairedSync.attention() && { syncAttention: pairedSync.attention() }),
        backupFileMaxBytes: BACKUP_FILE_LIMIT,
        resetCount: rebuildableTasks().length,
        recovery: state.recovery.map((entry) => ({ id: entry.task.id, title: projection.text(entry.task.title),
          projectId: entry.task.projectId || null, at: entry.at, kind: entry.kind, receipt: recoveryReceipt(entry) })),
        ...(summary ? { ignoredSessionCount: state.ignoredSessions.length } :
          { ignoredSessions: state.ignoredSessions.map((id) => ({ id, title: metaForSessionId(id)?.title || id })) }),
        parseFailures: Object.values(cache.sessions).filter((entry) => entry?.meta?.parseError).length,
      },
      stats: computeStats(),
      activity: state.activity,
      workspaces: boardWorkspaces(),
      scan: localizedScan(state.scan, scanMessages, projection),
      lastManualScan: lastManualScan ? localizedScan(lastManualScan.scan, lastManualScan.messages, projection) : null,
      settings: state.settings,
      aiRoute: standalone ? { ok: false, reason: "llm-unavailable" } : resolveAiRoute(),
      usage: rolloverUsage(state.usage),
    };
  }

  /* --------------------------- v2 helpers -------------------------- */

  function completionEvidenceLost(task, context) {
    // A user receipt can outlive an explicit unlock. The guard in the caller
    // checks current locks; a receipt cannot close subsequently added work.
    if (task.status !== "done" || context?.completionBasis) return false;
    const source = context?.sessionContext;
    return Boolean(source?.pendingUserSeq || source?.verificationPending || source?.progressUnconfirmed ||
      source?.todoCoverage === "partial" || context?.subtasks?.some(item => !item.done) ||
      task.completionBasis === "history_completed" ||
      (["session_todos", "session_goal"].includes(task.completionBasis) && !source?.isLive) ||
      (!task.completionBasis && context?.attention));
  }

  // An older model result can classify the card, but it cannot describe
  // a later failed attempt, a new request or a verified retry. Title-only
  // edits, tool writes and replaying the same turn are not new verdicts.
  function hasNewNativeVerdict(task, meta, context) {
    const prior = task.sessionContext;
    if (task.origin === "manual" || task.lockedFields?.includes("status") ||
        prior?.sessionId !== meta.id || !(prior.lastEventSeq > 0) || !context?.ruleStatus) return false;
    const requested = meta.lastOwnerIntentSeq > prior.lastEventSeq;
    const settled = meta.lastTurnEnd?.seq > prior.lastEventSeq && !meta.hasOpenTurn;
    const staleGoal = context.revisedGoalSeq && task.goal?.source === "session" && !context.sessionGoal &&
      !task.lockedFields?.some(field => field === "goal" || field === "goalObject");
    if (context.revisedGoalSeq > prior.lastEventSeq || staleGoal) return true;
    if (!requested && !settled) return false;
    if (context.ruleStatus === "blocked" ||
        context.attention === "waiting_user" || context.attention === "interrupted" ||
        meta.verificationPending || meta.partialWork || completionEvidenceLost(task, context)) return true;
    const retry = task.status === "blocked" && settled && context.sessionContext?.lastTurnEnd === "completed";
    if (retry && prior.lastTurnEnd === "error") return true;
    // Rehydrating an old checklist with no model checkpoint does not tell
    // us which turn was judged. Require a fresh request or a retry there.
    if (!meta.aiAt && !requested && !prior.pendingUserSeq && !retry) return false;
    return Boolean(context.completionBasis) || (settled && meta.lastTodoSeq > prior.lastEventSeq);
  }

  // An ignored suggestion cannot veto contradictory evidence on an existing card.
  function recheckIgnoredResult(task, meta, context) {
    return hasNewNativeVerdict(task, meta, context) || meta.verificationPending || meta.partialWork || (task.origin !== "manual" &&
      !task.lockedFields?.includes("status") && completionEvidenceLost(task, context));
  }

  // Do not silently switch a manual card from a recorded percentage to a
  // measured checklist. Existing lists and deliberate imports still sync.
  function hasManualProgressOnly(task) {
    return task.origin === "manual" && !task.subtasks?.length && Number.isFinite(task.progress);
  }

  /** Keep deterministic fields fresh, replacing a verdict only on new evidence. */
  function refreshTaskDeterministic(task, meta, context, rules, taskIndex) {
    if (!task || task.archived) return false;
    // A session-wide outcome cannot be assigned to one of several subjects.
    if (hasNewNativeVerdict(task, meta, context) && !splitReviewPeers(task, meta.id, taskIndex)) {
      const before = task.updatedAt;
      updateTaskFromAnalysis(task, rules.tasks[0], meta, { engine: "rules", context, rules });
      return task.updatedAt !== before;
    }
    let changed = false;
    if (syncTaskTitleFromSession(task, meta)) changed = true;
    const existingEntry = (task.sessions || []).find((session) => session.id === meta.id);
    const nextEntryTitle = meta.title || sessionPlaceholderTitle(meta.id);
    if (existingEntry && nextEntryTitle && existingEntry.title !== nextEntryTitle) changed = true;
    const locked = new Set(task.lockedFields || []);
    const priorContext = task.sessionContext;
    const previousSubtasks = JSON.stringify(task.subtasks || []);
    const hadChecklist = Boolean(task.subtasks?.length);
    const manualProgress = hasManualProgressOnly(task);
    const mergedSubtasks = mergeSubtasks(context?.subtasks || [],
      retainedChecklist(task, meta.id, context?.todoSnapshotSeq));
    if (!manualProgress && !locked.has("subtasks") && !((locked.has("status") || task.origin === "manual") && task.status === "done") &&
        JSON.stringify(mergedSubtasks) !== previousSubtasks) {
      task.subtasks = mergedSubtasks;
      changed = true;
    }
    const artifacts = mergeArtifacts(context?.artifacts || [], task.artifacts || []);
    if (!locked.has("artifacts") && JSON.stringify(artifacts) !== JSON.stringify(task.artifacts || [])) {
      task.artifacts = artifacts;
      changed = true;
    }
    if (context?.sessionContext && (!task.sessionContext || task.primarySessionId === meta.id)) {
      const nextContext = { ...context.sessionContext };
      if (JSON.stringify(nextContext) !== JSON.stringify(task.sessionContext)) {
        task.sessionContext = nextContext;
        changed = true;
      }
    }
    const attention = task.acceptanceCriteria && context?.completionBasis && trustedUnfinishedSubtasks(task).length === 0
      ? "acceptance" : context?.attention;
    if (attention !== undefined && task.status !== "done" && task.attention !== attention) {
      task.attention = attention;
      changed = true;
    }
    // A previous model verdict can be reused while the model is offline or
    // cooling down. Its completion evidence cannot survive a contradictory turn.
    const withdrawn = completionEvidenceLost(task, context);
    const resumed = task.status === "backlog" && task.origin === "auto" &&
      priorContext?.lastActivityAt > 0 && priorContext.lastActivityAt < Date.now() - STALE_SESSION_DAYS * DAY &&
      meta.lastOwnerIntentSeq > priorContext.lastEventSeq && context?.ruleStatus === "in_progress";
    if ((withdrawn || resumed) && !locked.has("status") && task.origin !== "manual") {
      const from = task.status;
      task.status = context?.ruleStatus || "in_progress";
      task.completionBasis = null;
      if (!locked.has("progress")) task.progress = progressFromSubtasks(task.subtasks, context?.sessionContext?.pendingUserSeq);
      task.attention = context?.attention || null;
      pushHistory(task, { kind: "status", from, to: task.status, by: "ai", engine: "rules", note: context?.ruleReason });
      changed = true;
    }
    if (!locked.has("goal") && !locked.has("goalObject") && context?.sessionGoal && (!task.goal || !task.goal.text)) {
      task.goal = goalObjectFor(null, context, task.status);
      changed = true;
    }
    if (closeSubtasksForDoneTask(task)) changed = true;
    if (!manualProgress && syncProgressFromSubtasks(task, { clearWhenEmpty: hadChecklist && !task.subtasks?.length })) changed = true;
    if (
      task.status === "done" && !manualProgress &&
      !(task.lockedFields || []).includes("progress") &&
      task.progress !== 100 &&
      trustedUnfinishedSubtasks(task).length === 0
    ) {
      task.progress = 100;
      changed = true;
    }
    if (syncGoalStatus(task)) changed = true;
    if (changed) {
      attachSession(task, meta, (task.evidence || []).length);
      task.lastActivityAt = Math.max(task.lastActivityAt || 0, meta.lastActivityAt || 0);
      touchTask(task);
      truncateTask(task);
    }
    return changed;
  }

  /**
   * Meaningful-change gate (v2 token efficiency).
   * Re-judge only when: first analysis, a turn ended after the last analysis, or
   * a new user message arrived (after the cooldown). Live turns wait for their
   * end — tool-only appends never trigger an LLM call.
   */
  function shouldRunAi(meta, cachedMeta) {
    // A recent writer lock can outlive turn/end. Only an actually open,
    // active turn is provisional; the explicit per-card command is separate.
    if (meta.isLive && meta.hasOpenTurn) return false;
    if (!cachedMeta || !cachedMeta.aiAt) return true; // first settled analysis
    const intervalOk = Date.now() - (Date.parse(cachedMeta.aiAt) || 0) >= MIN_AI_INTERVAL_MS;
    return intervalOk && hasNewAiInput(meta, cachedMeta, !meta.isLive);
  }

  function hasNewAiInput(meta, cachedMeta, includeUser = true) {
    return (Number(meta.lastTurnEnd?.seq) || 0) > (Number(cachedMeta.aiLastSeq) || 0) ||
      (includeUser && (Number.isSafeInteger(meta.lastOwnerIntentSeq)
        ? meta.lastOwnerIntentSeq > (Number(cachedMeta.aiLastSeq) || 0)
        : (meta.userCount || 0) > (cachedMeta.aiUserCount || 0)));
  }

  function hasCurrentAiIgnore(meta, cachedMeta) {
    return Boolean(cachedMeta?.aiAt && cachedMeta.aiIgnored === true && !hasNewAiInput(meta, cachedMeta));
  }

  /** Very small sessions are cheap to card with rules only. */
  function isLowValueForAi(meta) {
    if (typeof meta.smallForAutoAi === "boolean") return meta.smallForAutoAi;
    // Old/projection-only caches have no content-derived admission signal.
    const userCount = meta.userCount || 0;
    const eventCount = meta.eventCount || 0;
    const signals = (meta.deliverableCount || 0) + (meta.errorCount || 0);
    return userCount < 2 && eventCount < 60 && signals === 0;
  }

  function dailyAiRemaining() {
    const usage = rolloverUsage(state.usage);
    state.usage = usage;
    return Math.max(0, (state.settings.dailyAiCallLimit || DEFAULT_SETTINGS.dailyAiCallLimit) - usage.budgetUsed);
  }

  function reserveAiUnit() {
    if (stopped) return false;
    if (loaded.stateWriteBlocked) throw Object.assign(new Error("budget-storage"), { code: "budget-storage" });
    const priorConflict = sharedStorage();
    let usage;
    try { usage = store.reserveAiBudget(state.usage, state.settings.dailyAiCallLimit || DEFAULT_SETTINGS.dailyAiCallLimit); }
    catch (error) { if (sharedStorage() !== priorConflict && !stopped) emitChanged("settings"); throw error; }
    if (!usage) return false;
    state.usage = usage;
    return true;
  }

  function recordUsage({ calls = 0, attempts = 0, tokens = 0 } = {}) {
    state.usage = rolloverUsage(state.usage);
    state.usage.calls += Math.max(0, Number(calls) || 0);
    state.usage.attempts += Math.max(0, Number(attempts) || 0);
    state.usage.tokens += Math.max(0, Number(tokens) || 0);
  }

  function persistExplicitAiUsage(result) {
    if (stopped) return;
    const budget = readAnalyzerBudget();
    if (!budget.calls) return;
    recordUsage({ calls: result.ok ? 1 : 0, attempts: budget.attempts, tokens: budget.tokens });
    if (persistState()) emitChanged("settings");
  }

  function applyAiMeta(meta, { digestBytes = 0, ignored = false } = {}) {
    const previous = cache.sessions[meta.id];
    const alreadyParsed = previous && previous.sigKey === meta.sigKey && !previous.unparsed && !previous.meta.parseError;
    const entry = alreadyParsed ? previous : { sigKey: meta.sigKey, pendingApply: true };
    entry.meta = {
      ...meta,
      aiAt: new Date().toISOString(),
      aiLastSeq: meta.lastEventSeq || 0,
      aiUserCount: meta.userCount || 0,
      aiTurnEndKind: meta.lastTurnEnd?.kind || null,
      aiDigestBytes: digestBytes || 0,
      aiIgnored: ignored,
      aiSplitAttempt: null,
      // A successful analysis clears the previous failure/cooldown markers so a
      // stale error can never gate the next meaningful change.
      llmError: null,
      aiErrorAt: null,
      aiErrorRoute: null,
    };
    cache.sessions[meta.id] = entry;
    sessionsById.set(meta.id, entry.meta);
    return entry.meta;
  }

  /* ------------------------------ scan ----------------------------- */

  function findTaskBySession(sessionId) {
    if (!sessionId) return null;
    let archived = null;
    for (const task of state.tasks) {
      if (task.primarySessionId !== sessionId && !task.sessions?.some((session) => session.id === sessionId)) continue;
      if (!task.archived) return task;
      archived ||= task;
    }
    return archived;
  }

  function recordedSibling(entry, other) {
    const sid = splitPrimary(other);
    return entry.kind === "delete" && sid && sid === splitPrimary(entry.task) &&
      Array.isArray(entry.splitSiblings) && entry.splitSiblings.some((s) =>
        s?.id === other.id && typeof other.createdAt === "string" && s.createdAt === other.createdAt);
  }

  function splitSiblingsAtDeletion(task) {
    const sid = splitPrimary(task);
    if (!sid || typeof task.createdAt !== "string") return [];
    const peers = state.tasks.filter((other) => other !== task && splitPrimary(other) === sid);
    // A sibling already in the bin is known ONLY when its own deletion record
    // explicitly observed this incarnation. This makes restore order irrelevant.
    for (const entry of state.recovery) if (recordedSibling(entry, task)) peers.push(entry.task);
    const peersWithIdentity = peers.filter((other) => typeof other.createdAt === "string");
    if (peersWithIdentity.length > RECOVERY_LIMIT) throw conflict(t("同源任务过多，无法安全保留恢复记录"));
    return peersWithIdentity.map(({ id, createdAt }) => ({ id, createdAt }));
  }

  function isSupportingSession(task, sessionId) {
    return Boolean(task?.primarySessionId && task.primarySessionId !== sessionId);
  }

  /**
   * A plugin's own maintenance conversation (for example dsh-mnemon's idle
   * review) runs as a normal top-level session once the plugin stops spawning
   * it as a subagent, so `origin`/`delegationDepth` no longer identify it. It
   * has no human requester and must never become a task card: the board would
   * grow one card per maintenance pass, each looking like work the owner did.
   */
  function isMachineDelegatedSession(meta) {
    return typeof meta?.delegatedTask === "string" && meta.delegatedTask !== "";
  }

  function isSubordinate(meta) {
    return meta?.origin === "subagent" || Number(meta?.delegationDepth) > 0 || isMachineDelegatedSession(meta);
  }

  function pinTurn(task, turn) {
    const { sessionId, seq } = turn;
    if (seq && ((Object.hasOwn(state.reviewSeen, sessionId) && state.reviewSeen[sessionId] >= seq) ||
        (task.review?.sessionId === sessionId && task.review.seq >= seq))) return;
    if (markTaskReview(task, turn)) {
      schedulePersist();
      emitChanged("turn-end", 1);
    }
  }

  function observeColdTurn(task, turn) {
    const id = turn.sessionId, pending = coldTurns.get(id);
    const receipt = { turn, id: task.id, revision: task.updatedAt };
    if (pending) {
      if (pending.receipt.id !== task.id || !turn.seq || !pending.receipt.turn.seq || turn.seq >= pending.receipt.turn.seq) pending.receipt = receipt;
      return;
    }
    // Leave room in the scan lane for the scan itself. When saturated or unreadable,
    // fail closed; the ordinary scan still reconciles the on-disk end event.
    if (coldTurns.size >= MAX_SESSION_READS - 1) return;
    const job = { receipt };
    coldTurns.set(id, job);
    void scanReads.read({ kind: "liveReview", sessionId: id }, coldTurnAbort.signal).then(async verdict => {
      if (!verdict || stopped || coldTurns.get(id) !== job) return;
      // The file can be replaced or removed while the worker reply is in transit.
      if (!await transcriptCurrent({ ...verdict, id }, coldTurnAbort.signal) ||
          stopped || loaded.stateWriteBlocked || coldTurns.get(id) !== job ||
          exclusions.entries(state.ignoredSessions).has(id) || exclusions.entries(state.suppressedSessions).has(id)) return;
      const current = primaryTaskForSession(id), meta = metaForSessionId(id);
      if (current?.id !== job.receipt.id || current.updatedAt !== job.receipt.revision ||
          (meta?.sigKey === verdict.sigKey && (meta.parseError || isSubordinate(meta))) ||
          (meta?.file && meta.file !== verdict.file) ||
          [verdict.workspaceId, meta?.workspaceId].some(ws => ws && state.settings.excludeWorkspaces.includes(ws))) return;
      pinTurn(current, job.receipt.turn);
    }).catch(() => { /* Never classify a failed/cancelled read as human. */ })
      .finally(() => { if (coldTurns.get(id) === job) coldTurns.delete(id); });
  }

  /**
   * Remove cards whose only source sessions are machine-delegated maintenance
   * runs. Earlier versions of this board could not tell those sessions from a
   * human conversation, so every maintenance pass left a card behind — and its
   * analyzer sometimes re-derived the owner's real tasks from the reviewed
   * checkpoint, which is how duplicates appeared next to the genuine card.
   *
   * Such a card has no owner meaning: its source is a machine review, and the
   * genuine task keeps its own human-sourced card. Two dispositions keep this
   * lossless:
   *   - untouched auto card → deleted (recorded in `state.recovery` within the
   *     store's bounded recovery window so `task.restore` brings it back, and
   *     the session is suppressed so a later scan cannot rebuild it);
   *   - owner-touched auto card (edited provenance, renamed, locked a field,
   *     added a manual subtask, pinned it, accepted it, or referenced by
   *     another task's relations) → archived instead, preserving all user edits
   *     and keeping any pending merge undo valid;
   *   - manually created cards (`origin === "manual"`) and cards the owner
   *     explicitly restored or unarchived (`maintenanceRetained`) are never
   *     retired.
   * AI-written subtasks and AI-set fields never protect a card: the maintenance
   * run wrote those itself.
   *
   * Also clears stale `task.review` notices owned by confirmed maintenance
   * sessions even when a card stays active due to human supporting sessions.
   *
   * @returns {Promise<number>} cards removed, archived, or review-cleared by this scan.
   */
  async function retireMaintenanceCards(scanned, discoveredById) {
    if (!scanned) return 0;
    // A restore can bring back a board without bringing back its log. A stale
    // cache row, even one previously classified correctly, cannot authorize a
    // deletion. Reuse the scan's index and stat only actual retirement candidates.
    const candidate = id => {
      const row = discoveredById.get(id), entry = cache.sessions[id], meta = entry?.meta;
      return row && meta && !entry.unparsed && !meta.parseError && meta.nativeIdentityRev === NATIVE_IDENTITY_REV &&
        meta.delegatedRev === 1 && isMachineDelegatedSession(meta) &&
        entry.sigKey === row.sigKey && meta.file === row.file &&
        !state.settings.excludeWorkspaces.includes(row.workspaceId) &&
        !exclusions.entries(state.ignoredSessions).has(id) && !exclusions.entries(state.suppressedSessions).has(id);
    };
    const pending = new Set(), verified = new Set();
    const consider = id => { if (id && candidate(id)) pending.add(id); };
    for (const task of state.tasks) if (!task.archived) {
      consider(task.review?.sessionId);
      if (task.origin !== "manual" && !task.maintenanceRetained) for (const session of task.sessions || []) consider(session.id);
    }
    for (const id of pending) {
      if (stopped || scanCancel) return 0;
      const row = discoveredById.get(id);
      if (await scanSourceStillCurrent(row)) verified.add(id);
      else if (!stopped && !scanCancel && candidate(id) && !scanDetails.failures.has(id)) recordScanFailure(row, "apply", "session-changed");
    }
    if (stopped || scanCancel || !verified.size) return 0;
    // Re-resolve cards, relations and current exclusions after the async stat.
    const confirmed = id => verified.has(id) && candidate(id);
    let changed = 0;
    // Pre-index reverse relation references and session reference counts in O(N).
    const referencedIds = new Set();
    const sessionRefCount = new Map();
    for (const task of state.tasks) {
      for (const link of task.relations || []) {
        if (link?.taskId && link.taskId !== task.id) referencedIds.add(link.taskId);
      }
      const seen = new Set();
      if (task.primarySessionId) seen.add(task.primarySessionId);
      for (const entry of task.sessions || []) if (entry?.id) seen.add(entry.id);
      for (const sid of seen) sessionRefCount.set(sid, (sessionRefCount.get(sid) || 0) + 1);
    }
    const removedIds = new Set();
    const unsafe = unsafeRecoveryIds();
    for (const task of state.tasks) {
      if (task.archived || unsafe.has(task.id)) continue;
      if (task.review?.sessionId) {
        const reviewId = task.review.sessionId;
        if (confirmed(reviewId)) {
          dismissReview(task);
          touchRecoveredTask(task, state.recovery, 0);
          changed += 1;
        }
      }
      if (task.origin === "manual" || task.maintenanceRetained === true) continue;
      const sessions = (task.sessions || []).map((entry) => entry.id).filter(Boolean);
      if (!sessions.length) continue;
      // Every source session must have a clean, current parse classifying it as
      // machine work; one human or unverified session keeps the card active.
      if (!sessions.every(confirmed)) continue;
      const hasManualSubtask = (task.subtasks || []).some(isUserSubtask);
      const hasLockedField = (task.lockedFields || []).some((field) => field !== "status");
      const hasUserHistory = (task.history || []).some((entry) => entry?.by === "user" && entry.kind !== "create");
      const hasOwnerMetadata = Boolean(
        task.notes || task.acceptanceCriteria || task.dueDate || task.followUpDate ||
        task.externalRefs?.length || task.localFiles?.length || task.relations?.length,
      );
      const ownerTouched =
        task.origin === "auto+edited" ||
        task.pinned === true ||
        hasManualSubtask ||
        hasLockedField ||
        hasUserHistory ||
        hasOwnerMetadata ||
        referencedIds.has(task.id);
      if (ownerTouched) {
        if (task.archived !== true) {
          dismissReview(task);
          pushHistory(task, {
            kind: "archive",
            from: false,
            to: true,
            by: "ai",
            note: t("来源为插件自动维护会话，已归档"),
          });
          task.archived = true;
          touchRecoveredTask(task, state.recovery, 0);
          changed += 1;
        }
        continue;
      }
      removedIds.add(task.id);
      const seenOnCard = new Set([task.primarySessionId, ...sessions].filter(Boolean));
      for (const sid of seenOnCard) sessionRefCount.set(sid, Math.max(0, (sessionRefCount.get(sid) || 0) - 1));
      const suppress = sessions.filter((id) => !exclusions.entries(state.suppressedSessions).has(id) && (sessionRefCount.get(id) || 0) === 0);
      state.recovery.push({
        task,
        kind: "delete",
        at: new Date().toISOString(),
        suppressed: suppress,
        automatic: "maintenance-session",
      });
      state.deletedLog.push({
        id: task.id,
        title: task.title,
        origin: task.origin,
        deletedAt: new Date().toISOString(),
        sessionIds: sessions,
        automatic: "maintenance-session",
      });
      exclusions.remember(state.suppressedSessions, suppress);
      changed += 1;
    }
    if (removedIds.size) state.tasks = state.tasks.filter((candidate) => !removedIds.has(candidate.id));
    if (changed) {
      logInfo(`[super-kanban] retired ${changed} card(s) created for plugin maintenance sessions`);
      schedulePersist();
    }
    return changed;
  }

  /**
   * Upgrade-safe cleanup for historical auto cards created by earlier versions
   * (or lingering past the stale window) that still carry active review /
   * interrupted / waiting_user attention. Never touches manual, edited, pinned,
   * locked-status, acceptance-criteria, live, or unfinished-user-subtask cards.
   */
  async function retireStaleReviewAttention() {
    const baseline = state;
    const candidates = [];
    const probes = new Map();
    const cutoff = Date.now() - STALE_SESSION_DAYS * DAY;
    let settled = 0;
    for (const task of state.tasks) {
      if (!task || task.archived || task.origin !== "auto") continue;
      if (task.pinned || task.acceptanceCriteria) continue;
      if (task.status === "done") continue;
      const locked = new Set(Array.isArray(task.lockedFields) ? task.lockedFields : []);
      if (locked.has("status")) continue;
      if (!["review", "interrupted", "waiting_user"].includes(task.attention)) continue;
      if (task.sessionContext?.isLive) continue;
      if (trustedUnfinishedSubtasks(task).length > 0) continue;
      const activityAt = Math.max(Number(task.lastActivityAt) || 0, Number(task.sessionContext?.lastActivityAt) || 0);
      if (!activityAt || activityAt >= cutoff) continue;
      const linked = [];
      for (const sid of new Set([task.primarySessionId, ...(task.sessions || []).map(entry => entry?.id)].filter(Boolean))) {
        const meta = sessionsById.get(sid) || cache.sessions[sid]?.meta;
        if (!meta) continue;
        linked.push(meta);
        if (!probes.has(meta)) {
          const { dir, file, hasOpenTurn, lastActivityAt } = meta;
          probes.set(meta, { dir, file, hasOpenTurn, lastActivityAt });
        }
      }
      candidates.push({ task, updatedAt: task.updatedAt, linked });
    }
    if (!candidates.length) return 0;
    // A lock probe may touch a slow volume. Reuse the bounded read lane and
    // keep reminders intact if a scan is interrupted or a probe fails.
    const metas = [...probes.keys()];
    const inactive = new Set();
    for (let i = 0; i < metas.length; i += 256) {
      const batch = metas.slice(i, i + 256);
      let live;
      try {
        live = await scanReads.read({ kind: "live", rows: batch.map(meta => probes.get(meta)) }, scanAbort.signal);
      } catch { return 0; }
      if (stopped || scanCancel || state !== baseline) return 0;
      batch.forEach((meta, index) => { if (live?.[index] === false) inactive.add(meta); });
    }
    const current = new Set(state.tasks);
    for (const { task, updatedAt, linked } of candidates) {
      if (!current.has(task) || task.updatedAt !== updatedAt || task.sessionContext?.isLive ||
          linked.some(meta => !inactive.has(meta) || (sessionsById.get(meta.id) || cache.sessions[meta.id]?.meta) !== meta)) continue;

      const from = task.status;
      // Inactivity quiets the reminder. It supplies no evidence of completion.
      task.attention = null;
      if (task.status === "in_progress") {
        task.status = "backlog";
        syncGoalStatus(task);
        pushHistory(task, {
          kind: "status",
          from,
          to: "backlog",
          by: "ai",
          note: t("历史会话已多日无活动，移出待处理"),
        });
      } else {
        pushHistory(task, {
          kind: "ai",
          by: "ai",
          note: t("历史会话已多日无活动，清除待处理提示"),
        });
      }
      touchTask(task);
      truncateTask(task);
      settled += 1;
    }
    if (settled > 0) {
      logInfo(`[super-kanban] settled ${settled} stale historical attention card(s)`);
      schedulePersist();
    }
    return settled;
  }

  function isCasualSession(meta) {
    return meta?.casualConversation === true && !meta.goalText && !meta.parseError && !parentToChildren.get(meta.id)?.length;
  }

  /* ------------------------- review strip --------------------------- */

  /**
   * The task a session speaks for. An explicit primary session wins over a
   * supporting link so one conversation never pins a shared teammate's card.
   */
  function primaryTaskForSession(sessionId) {
    if (!sessionId) return null;
    let fallback = null;
    for (const task of state.tasks) {
      if (!task || task.archived) continue;
      if (task.primarySessionId === sessionId) return task;
      // Legacy cards without an explicit primary can still be adopted; a card
      // that names another session as primary never owns this session's review.
      if (!fallback && !task.primarySessionId && task.sessions?.some((session) => session?.id === sessionId)) fallback = task;
    }
    return fallback;
  }

  /**
   * Queue (or refresh) the "turn ended, awaiting approval" notice pinned above
   * the floating entry. Idempotent for the same turn; an accepted card is never
   * re-queued by a late scan of the turn the user already approved.
   */
  function markTaskReview(task, { sessionId, seq = 0, at = Date.now(), kind } = {}) {
    if (!task || task.archived || !sessionId) return false;
    const nextSeq = Number(seq) > 0 ? Math.floor(Number(seq)) : 0;
    const previous = task.review;
    if (previous && previous.sessionId === sessionId && Number(previous.seq) === nextSeq && nextSeq > 0) return false;
    task.review = {
      at: Math.floor(Number(at) > 0 ? Number(at) : Date.now()),
      sessionId,
      seq: nextSeq,
      kind: turnOutcome(kind),
    };
    touchTask(task);
    return true;
  }

  /** Clear the notice and remember the dismissed turn so the settle scan cannot re-queue it. */
  function dismissReview(task) {
    const review = task?.review;
    if (review?.sessionId) {
      const seq = Number(review.seq);
      if (seq > 0) recordReviewSeen(review.sessionId, seq);
      // A live event may land with seq 0; remember the dismissal so the
      // settle scan can record the real seq without pinning the same turn again.
      else recordReviewDeferred(review.sessionId);
    }
    if (task) task.review = null;
  }

  /** Remember the newest processed turn-end seq for one session (bounded). */
  function recordReviewSeen(sessionId, seq) {
    const number = Number(seq);
    if (!sessionId || !(number > 0)) return;
    const prev = Object.hasOwn(state.reviewSeen, sessionId) ? Number(state.reviewSeen[sessionId]) : 0;
    if (!(prev >= number)) state.reviewSeen[sessionId] = Math.floor(number);
    const keys = Object.keys(state.reviewSeen);
    if (keys.length > REVIEW_SEEN_LIMIT) {
      for (const key of keys.slice(0, keys.length - REVIEW_SEEN_LIMIT)) delete state.reviewSeen[key];
    }
  }

  /** Remember a seq-0 dismissal until the settle scan observes the real turn. */
  function recordReviewDeferred(sessionId) {
    if (!sessionId) return;
    // Wall-clock time of the dismissal, so a later turn that ends afterwards
    // can still pin even if it lands before the settle scan.
    state.reviewDeferred[sessionId] = Date.now();
    const keys = Object.keys(state.reviewDeferred);
    if (keys.length > REVIEW_SEEN_LIMIT) {
      for (const key of keys.slice(0, keys.length - REVIEW_SEEN_LIMIT)) delete state.reviewDeferred[key];
    }
  }

  /** Consume a deferred dismissal. Returns the dismissal timestamp, or 0. */
  function consumeReviewDeferred(sessionId) {
    if (!sessionId || !Object.hasOwn(state.reviewDeferred, sessionId) || !state.reviewDeferred[sessionId]) return 0;
    const at = Number(state.reviewDeferred[sessionId]) || 0;
    delete state.reviewDeferred[sessionId];
    return at;
  }

  /**
   * Scan-side turn-end bookkeeping. The first sighting of an old session only
   * seeds the ledger; a later turn-end on the same session pins a review card.
   */
  function markScanReview(meta, findReviewOwner) {
    const sessionId = meta?.id;
    const seq = Number(currentTurnEnd(meta)?.seq) || 0;
    if (!sessionId || !seq) return false;
    const firstSighting = !Object.hasOwn(state.reviewSeen, sessionId) || !state.reviewSeen[sessionId];
    const seen = Object.hasOwn(state.reviewSeen, sessionId) ? Number(state.reviewSeen[sessionId]) || 0 : 0;
    const fresh = Date.now() - (Number(meta.lastTurnEnd.time) || 0) <= REVIEW_FRESH_MS;
    const deferredAt = Object.hasOwn(state.reviewDeferred, sessionId) ? Number(state.reviewDeferred[sessionId]) || 0 : 0;
    // Observations that would not pin anyway (seed-only or already in the
    // ledger) must keep the deferred marker: an in-flight or early scan may
    // still be looking at a turn older than the one the user just dismissed.
    if (firstSighting ? !fresh : seen >= seq) {
      recordReviewSeen(sessionId, seq);
      return false;
    }
    if (meta.origin === "subagent" || Number(meta.delegationDepth) > 0 || isMachineDelegatedSession(meta)) {
      recordReviewSeen(sessionId, seq);
      return false;
    }
    const task = findReviewOwner(sessionId);
    if (!task) {
      recordReviewSeen(sessionId, seq);
      return false;
    }
    // This observation would pin a card. Consume a deferred dismissal only
    // here, and only skip when it is the same turn (ended at or before the
    // dismissal). A later turn that landed before this scan still pins.
    // Values <= 1 are a legacy boolean sentinel that cannot tell turns apart.
    if (deferredAt) {
      consumeReviewDeferred(sessionId);
      recordReviewSeen(sessionId, seq);
      const turnTime = Number(meta.lastTurnEnd.time) || 0;
      if (deferredAt <= 1 || turnTime <= deferredAt) return false;
    } else {
      recordReviewSeen(sessionId, seq);
    }
    return markTaskReview(task, {
      sessionId,
      seq,
      at: meta.lastTurnEnd.time || Date.now(),
      kind: meta.lastTurnEnd.kind,
    });
  }

  /* --------------------- cross-session duplicate merge --------------- */

  function sessionEntryFromMeta(meta, evidenceCount = 0) {
    return {
      id: meta.id,
      title: meta.title || t("会话 {0}", [String(meta.id).slice(-6)]),
      seqEnd: meta.lastEventSeq || 0,
      evidenceCount,
    };
  }

  function isEligibleForAutoTask(meta, cutoff) {
    if (meta.origin !== "main") return false;
    // A plugin's own maintenance run is machine work, not an owner task.
    if (isMachineDelegatedSession(meta)) return false;
    if (!meta.hasUserMessages) return false;
    if (exclusions.entries(state.ignoredSessions).has(meta.id)) return false;
    if (exclusions.entries(state.suppressedSessions).has(meta.id)) return false;
    if (meta.workspaceId && (state.settings.excludeWorkspaces || []).includes(meta.workspaceId)) return false;
    const activityAt = Number(meta.lastActivityAt) || 0;
    return !activityAt || activityAt >= cutoff || source.sessionLiveness(meta);
  }

  function activeCutoff() {
    return Date.now() - state.settings.initialDays * DAY;
  }

  function splitReviewPeers(task, sessionId, index) {
    if (splitPrimary(task) !== sessionId) return null;
    const peers = index ? index.implicitPrimaries(sessionId).filter(other => other.id !== task.id) :
      state.tasks.filter(other => other.id !== task.id && splitPrimary(other) === sessionId);
    for (const entry of state.recovery) if (recordedSibling(entry, task)) peers.push(entry.task);
    // A generated non-zero slot is still a split even if the original sibling is no longer in recovery.
    if (peers.length) return peers;
    if (task.id === stableTaskId(sessionId)) return null;
    for (let slot = 1; slot < 10; slot++) if (stableTaskId(sessionId, slot) === task.id) return peers;
    return null;
  }

  function finishCacheMeta(meta, discovered, turnOutline, casualConversation) {
    const cached = cache.sessions[meta.id]?.meta;
    // An ID can be restored from an earlier backup, or reused for a new log.
    // Neither an old ignore decision nor its budget/cooldown checkpoint is
    // evidence about the replacement. Normal appends (or a simple file move)
    // preserve the previous verdict. Owner-authored exclusions live separately.
    const replaced = cached?.parsedAt && ((meta.createdAt > 0 && cached.createdAt > 0 && meta.createdAt !== cached.createdAt) ||
      (meta.lastEventSeq > 0 && meta.lastEventSeq < (cached.aiLastSeq || 0)));
    const previous = replaced ? null : cached;
    meta.workspaceId = discovered?.workspaceId ?? previous?.workspaceId ?? null;
    meta.workspaceTitle = discovered?.workspaceTitle ?? previous?.workspaceTitle ?? null;
    meta.workspacePath = discovered?.workspacePath ?? previous?.workspacePath ?? null;
    // Parsed goals include explicit clears and take precedence over projections.
    meta.turnOutline = turnOutline || previous?.turnOutline || [];
    // Projection ownership can change independently of immutable log bytes.
    // Keep inputs separate from the child's own parsed header/metadata.
    meta.catalogParent = discovered?.parentSession || null;
    meta.catalogDepth = discovered?.delegationDepth || 0;
    // Keep the meaningful-change gate markers across re-parses.
    meta.aiAt = previous?.aiAt || null;
    meta.aiLastSeq = previous?.aiLastSeq || 0;
    meta.aiUserCount = previous?.aiUserCount || 0;
    meta.aiTurnEndKind = previous?.aiTurnEndKind ?? null;
    meta.aiDigestBytes = previous?.aiDigestBytes || 0;
    meta.aiIgnored = previous?.aiIgnored === true;
    meta.aiSplitAttempt = previous?.aiSplitAttempt || null;
    meta.llmError = previous?.llmError || null;
    meta.aiErrorAt = previous?.aiErrorAt || null;
    meta.aiErrorRoute = previous?.aiErrorRoute || null;
    // Marks a parse that prefers session/title events over the projcache
    // placeholder. Stale caches from earlier versions re-parse once.
    meta.titleRev = 2;
    // Marks a parse that classifies machine-delegated maintenance sessions.
    // Caches written before this field existed re-parse once so the cards that
    // those passes created are never resurrected by an unchanged log.
    meta.delegatedRev = 1;
    meta.todoSyncRev = 1;
    meta.casualConversation = casualConversation;
    return { sigKey: meta.sigKey, meta };
  }

  function hydrateMeta(discovered) {
    const cached = cache.sessions[discovered.id];
    const meta = cached?.meta
      ? { ...cached.meta }
      : {
          id: discovered.id,
          file: discovered.file,
          dir: discovered.dir,
          sig: discovered.sig,
          sigKey: discovered.sigKey,
          title: discovered.title,
          createdAt: discovered.createdAt,
          cwd: discovered.cwd,
          parentSession: discovered.parentSession,
          delegationDepth: discovered.delegationDepth,
          origin: discovered.origin,
          lastActivityAt: discovered.lastActivityAt,
          lastEventSeq: 0,
          eventCount: 0,
          turnCount: discovered.turnCount,
          isLive: false,
          hasUserMessages: false,
          userCount: 0,
          deliverableCount: 0,
          errorCount: 0,
          todoCounts: { total: 0, completed: 0, pending: 0, inProgress: 0 },
          turnOutline: discovered.turnOutline,
          activity: {},
          aiAt: null,
        };
    // Workspace registry can change between scans — always trust discovery.
    meta.workspaceId = discovered.workspaceId ?? meta.workspaceId ?? null;
    meta.workspaceTitle = discovered.workspaceTitle ?? meta.workspaceTitle ?? null;
    meta.workspacePath = discovered.workspacePath ?? meta.workspacePath ?? null;
    if (!meta.goalFromLog || cached?.sigKey !== discovered.sigKey || meta.file !== discovered.file) {
      meta.goalText = discovered.goalText ?? null;
      meta.goalStatus = discovered.goalStatus ?? null;
    }
    meta.file = discovered.file;
    meta.dir = discovered.dir;
    meta.sig = discovered.sig;
    meta.sigKey = discovered.sigKey;
    return meta;
  }

  function childEvidenceRow(meta) {
    const outcome = { completed: t("本轮结束"), error: t("以错误结束"), aborted: t("已中止"), interrupted: t("已中断") };
    const end = currentTurnEnd(meta);
    const label = meta.isLive ? t("运行中") : outcome[end && turnOutcome(end.kind)] || t("状态待确认");
    const count = meta.childEvidence.deliveries;
    return {
      id: `e_${meta.id.slice(-6)}_subagent`, kind: meta.isLive ? "tool" : "artifact",
      text: clipText(t("子代理会话「{0}」{1}（{2} 事件{3}）", [clipText(meta.title, 40), label, meta.eventCount, count ? t("，{0} 次交付", [count]) : ""]), EVIDENCE_TEXT_LIMIT),
      quote: clipText(meta.childEvidence.quote || meta.title, EVIDENCE_QUOTE_LIMIT),
      seq: meta.lastEventSeq, time: meta.lastActivityAt, sessionId: meta.id, sessionTitle: meta.title,
    };
  }

  // A rendered short ID is not an identity: two siblings can share a suffix.
  const isChildRow = (row) => typeof row?.id === "string" && row.id.endsWith("_subagent");
  function replaceChildRows(current, rows) {
    return mergeTaskEvidence([...rows.values()], current.filter(row => !isChildRow(row) || !rows.has(row.sessionId)));
  }

  function childEvidenceOwner(parentId, taskIndex) {
    const bound = taskIndex.bySession(parentId);
    if (!bound || bound.archived) return null;
    if (isSupportingSession(bound, parentId) || bound.origin === "manual" ||
        bound.sessions?.some(s => s.id === parentId && s.linkedByUser)) return bound;
    const slot = resolveGeneratedTask(parentId, 0, taskIndex);
    // Do not substitute a split sibling for a deleted or archived slot zero.
    if (!slot.task && state.recovery.some(entry => entry.task.id === slot.id && recordedSibling(entry, bound))) return null;
    const owner = splitPrimary(slot.task) === parentId ? slot.task : bound;
    return owner.archived ? null : owner;
  }

  async function refreshChildEvidence(groups, discoveredById, taskIndex, cutoff, workspaceId) {
    for (const [parentId, children] of groups) {
      if (stopped || scanCancel) break;
      const sourceParent = discoveredById.get(parentId);
      const allowed = () => {
        const parent = metaForSessionId(parentId);
        return sourceParent && parent && !parent.parseError && !scanDetails.failures.has(parentId) &&
          (!workspaceId || parent.workspaceId === workspaceId) && isEligibleForAutoTask(parent, cutoff);
      };
      const original = allowed() && childEvidenceOwner(parentId, taskIndex);
      if (!original) continue;
      const allowedChild = (id, meta, indexed) => indexed.has(id) && meta.parentSession === parentId &&
        !state.settings.excludeWorkspaces.includes(meta.workspaceId) && !exclusions.entries(state.ignoredSessions).has(id) &&
        !exclusions.entries(state.suppressedSessions).has(id);
      const indexed = new Set(parentToChildren.get(parentId) || []);
      const rows = new Map();
      for (const [id, meta] of children) if (allowedChild(id, meta, indexed)) rows.set(id, childEvidenceRow(meta));
      const previous = original.evidence || [];
      const preview = replaceChildRows(previous, rows);
      if (JSON.stringify(previous) === JSON.stringify(preview)) continue;
      // Only the bounded visible window can change. Check the old window too:
      // a replaced row that would now fall outside the cap must be verified.
      const visible = new Set([...previous, ...preview].filter(isChildRow).map(row => row.sessionId));
      const changed = [...visible].filter(id => rows.has(id) &&
        JSON.stringify(previous.filter(row => isChildRow(row) && row.sessionId === id)) !== JSON.stringify([rows.get(id)]));
      if (!changed.length) continue;
      const checks = [];
      // Shared database sessions need individual worker checks. Leave room
      // for active turn notifications even when a parent has many children.
      for (const id of changed) {
        if (stopped || scanCancel) return;
        checks.push(await scanSourceStillCurrent(children.get(id)));
      }
      // Read the parent last; it may have changed while the children were checked.
      if (stopped || scanCancel) break;
      const parentOk = await scanSourceStillCurrent(sourceParent);
      if (stopped || scanCancel) break;
      const owner = allowed() && childEvidenceOwner(parentId, taskIndex);
      if (!owner || owner.id !== original.id || owner.createdAt !== original.createdAt) continue;
      if (!parentOk) {
        recordScanFailure(sourceParent, "apply", "session-changed");
        // Retrying this scan must revisit the child deltas as well as the parent.
        for (const id of changed) if (!scanDetails.failures.has(id)) recordScanFailure(children.get(id), "apply", "session-changed");
        continue;
      }
      const currentChildren = new Set(parentToChildren.get(parentId) || []);
      const verified = new Map();
      changed.forEach((id, index) => {
        const meta = children.get(id), latest = metaForSessionId(id);
        if (!allowedChild(id, meta, currentChildren)) return;
        if (checks[index] && latest?.file === meta.file && latest.sigKey === meta.sigKey) verified.set(id, rows.get(id));
        else if (!scanDetails.failures.has(id)) recordScanFailure(children.get(id), "apply", "session-changed");
      });
      if (!verified.size) continue;
      const evidence = replaceChildRows(owner.evidence || [], verified);
      if (JSON.stringify(evidence) === JSON.stringify(owner.evidence)) continue;
      owner.evidence = evidence;
      refreshSessionEvidenceCounts(owner);
      touchTask(owner);
      if (!scanDetails.created.has(owner.id)) scanDetails.updated.add(owner.id);
      state.scan.updatedTasks = scanDetails.updated.size;
      schedulePersist();
    }
  }

  // Prior cache versions recorded transient native/worker errors as corrupt
  // bytes. Retry those once upgraded; genuinely malformed same bytes stay cold.
  const transientLegacyParse = message => typeof message === "string" &&
    /^(?:scan-read-timeout|scan-read-worker-ended|session-read-unavailable|decompress-failed: (?:EACCES|EPERM|ENOENT|EIO|EBUSY|EMFILE|ENFILE|ETIMEDOUT|ESTALE)\b)/.test(message);

  function startScan(mode = "incremental", request = {}) {
    return runWithLanguage(resolveBoardLanguage(), () => scanNow(mode, request));
  }

  function scanNow(mode, { workspace, manual = false, targets, retryOf = null }) {
    if (stopped) return { ok: false, error: "stopped", message: t("服务已停止") };
    if (sharedStorage()) return { ok: false, error: "storage-conflict", message: sharedMessage() };
    if (loaded.stateWriteBlocked) return { ok: false, error: "storage-unavailable", message: t("无法读取看板存储，请检查后重启 DSH") };
    if (loaded.cacheWriteBlocked) return { ok: false, error: "cache-unavailable", message: t("会话缓存不可读或来自较新版本，扫描已暂停。任务仍可编辑；请检查缓存权限或使用兼容版本，然后重启 DSH。") };
    // The analyzer instance (budget/transport) is shared with explicit AI
    // commands, so a scan must never overlap task.analyze/task.polishPrompt.
    if (aiBusy) return { ok: false, error: "busy", message: t("AI 任务进行中，请稍后再试") };
    if (scanPromise) return { ok: false, error: "busy", message: t("扫描正在进行中") };
    const scanMode = mode === "full" ? "full" : "incremental";
    scanCancel = false;
    scanAbort = new AbortController();
    const startedAt = new Date();
    if (!workspace && !targets) {
      lastScanStartedAt = startedAt.getTime();
      if (turnScanSettledAt <= lastScanStartedAt) {
        turnScanSettledAt = 0;
        turnScanDeadline = 0;
      } else if (turnScanDeadline <= lastScanStartedAt) {
        // A burst can trigger a scan while its most recent event is still settling.
        turnScanDeadline = lastScanStartedAt + TURN_SCAN_MAX_WAIT_MS;
      }
    }
    scanHasConclusion = false;
    state.scan = {
      ...emptyScanState(),
      state: "running",
      phase: "discover",
      mode: scanMode,
      manual,
      trigger: manual ? "manual" : "automatic",
      retryOf,
      workspaceId: workspace?.id ?? null,
      workspaceTitle: workspace?.title ?? null,
      first: !workspace && !targets && (!state.settings.lastScanAt ||
        (!state.scan.workspaceId && state.scan.first && (state.scan.state !== "done" || state.scan.cancelled))),
      startedAt: startedAt.toISOString(),
    };
    scanDetails = { failures: new Map(), created: new Set(), updated: new Set() };
    setScanMessage((t) => t("正在发现会话…"));
    scanDigestBytes = [];
    scanRetiredMaintenanceCards = 0;
    scanUsageRecorded = { calls: 0, attempts: 0, tokens: 0 };
    broadcastScan(true);
    scanPromise = (async () => {
      let failure = null;
      try {
        await new Promise(setImmediate);
        if (!stopped && !scanCancel) await runScanBody(scanMode, workspace?.id, targets);
      } catch (error) {
        if (!scanCancel && !stopped) {
          failure = error;
          logWarn("[super-kanban] scan failed");
        }
      } finally {
        // Finalization must never reject: scanPromise is the scan mutex, so a
        // throw here would leave every future scan permanently "busy" and emit
        // an unhandled rejection into the host process.
        try {
          if (!stopped) finalizeScan(failure, startedAt);
        } catch (error) {
          logWarn("[super-kanban] scan finalize failed");
        } finally {
          scanPromise = null;
          scanAbort = null;
          scanModelAbort = null;
        }
      }
    })();
    return { ok: true, data: { accepted: true, mode: scanMode, workspaceId: state.scan.workspaceId, startedAt: state.scan.startedAt } };
  }

  /** Commit one scan's outcome, usage counters and derived board data. */
  function finalizeScan(failure, startedAt) {
    const finishedAt = new Date();
    state.scan.state = failure ? "error" : "done";
    state.scan.phase = null;
    state.scan.cancelling = false;
    state.scan.cancelled = scanCancel;
    state.scan.finishedAt = finishedAt.toISOString();
    state.scan.error = failure ? String(failure?.message || failure) : null;
    state.scan.resultKind = failure ? "failed" : scanCancel ? "cancelled" :
      state.scan.discoveryIncomplete || scanDetails.failures.size || state.scan.externalSourceIssues.length ? "partial" : "complete";
    if (failure) setScanMessage((t) => t("扫描失败：{0}", [state.scan.error]));
    else if (scanCancel) setScanMessage((t) => t("扫描已取消（已完成部分保留）"));
    else if (!scanHasConclusion) {
      setScanMessage((t) => t("扫描完成：{0}/{1} 个会话", [state.scan.processed, state.scan.total]));
    }
    if (!state.scan.workspaceId && !state.scan.retryOf) {
      lastGlobalScanFinishedAt = finishedAt.getTime();
      if (!failure && !scanCancel) state.settings.lastScanAt = finishedAt.toISOString();
    }
    state.activity = computeActivity();
    const durationMs = Math.max(0, finishedAt.getTime() - startedAt.getTime());
    const digestBytesAvg = scanDigestBytes.length
      ? Math.round(scanDigestBytes.reduce((sum, value) => sum + value, 0) / scanDigestBytes.length)
      : 0;
    state.usage = rolloverUsage(state.usage);
    state.usage.lastScan = {
      calls: state.scan.aiCalls,
      tokens: state.scan.tokens,
      durationMs,
      digestBytesAvg,
    };
    const remainingCalls = Math.max(0, state.scan.aiCalls - scanUsageRecorded.calls);
    const remainingAttempts = Math.max(0, state.scan.aiAttempts - scanUsageRecorded.attempts);
    const remainingTokens = Math.max(0, state.scan.tokens - scanUsageRecorded.tokens);
    if (remainingCalls || remainingAttempts || remainingTokens) {
      recordUsage({ calls: remainingCalls, attempts: remainingAttempts, tokens: remainingTokens });
      scanUsageRecorded.calls += remainingCalls;
      scanUsageRecorded.attempts += remainingAttempts;
      scanUsageRecorded.tokens += remainingTokens;
    }
    const entry = { scan: { ...state.scan }, failures: [...scanDetails.failures.values()],
      createdIds: [...scanDetails.created], updatedIds: [...scanDetails.updated] };
    state.scanHistory = [entry, ...state.scanHistory].slice(0, 10);
    if (!persistState()) {
      state.scan.state = "error";
      state.scan.resultKind = "failed";
      state.scan.error = t("无法保存扫描结果");
      setScanMessage((t) => loaded.sharedStateChanged ? sharedMessage() : t("扫描结果尚未保存，请检查存储后重试"));
      entry.scan = { ...state.scan };
      if (saveTimer) queuedStateSave = true;
    } else {
      // The final synchronous board save covers this checkpoint. Rewriting it
      // would advance savedAt and invalidate an otherwise current preview.
      queuedStateSave = false;
      if (persistCache() && saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      // A failed cache still gets its queued retry; a new background mutation
      // can promote that cache-only retry back to a full checkpoint.
    }
    if (state.scan.manual) lastManualScan = { scan: { ...state.scan }, messages: scanMessages };
    broadcastScan(true);
    emitChanged("scan", state.scan.newTasks + state.scan.updatedTasks + scanRetiredMaintenanceCards);
    logInfo(
      `[super-kanban] scan ${failure ? "failed" : "done"} · processed=${state.scan.processed}/${state.scan.total} · new=${state.scan.newTasks} updated=${state.scan.updatedTasks}${scanRetiredMaintenanceCards ? ` retired=${scanRetiredMaintenanceCards}` : ""} aiCalls=${state.scan.aiCalls}`,
    );
  }

  function recordScanFailure(meta, phase, reason) {
    const normalized = typeof reason === "string" ? reason.replace(/^decompress-failed:\s*/, "") : "";
    scanDetails.failures.set(meta.id, { id: meta.id, title: clipText(meta.title || meta.id, 160), phase,
      reason: ["session-changed", "session-identity-mismatch", "session-log-too-large", "empty-session-log", "invalid-session-file", "zstd-decompress-failed", "split-subject-unmatched"].includes(normalized)
        ? normalized : phase === "read" ? "unreadable" : "apply-failed" });
    if (phase === "read") state.scan.sessionReadFailures += 1;
    else state.scan.applyFailures += 1;
  }

  // The database file timestamp misses WAL writes and conflates unrelated
  // sessions. Recheck the individual head in the existing worker, including
  // JSONL sessions that might have migrated since discovery.
  async function transcriptCurrent(meta, signal) {
    if (!meta.sigKey) return false;
    if (!meta.sigKey.startsWith("sqlite:")) {
      const other = alternateSessionLog(meta.file);
      const present = file => fs.promises.lstat(file).then(() => true, error => error.code !== "ENOENT");
      const [stat, ambiguous, segments] = await Promise.all([
        fs.promises.lstat(meta.file), other && present(other), present(path.join(source.sessionsRoot, ".segments")),
      ]);
      if (ambiguous || !stat.isFile() || sessionFileSignature(stat) !== meta.sigKey) return false;
      if (!segments) return true;
    }
    const result = await scanReads.read({ kind: "taskVersion", meta: { id: meta.id, file: meta.file },
      expectedSig: meta.sigKey }, signal);
    return Boolean(result && !result.changed);
  }

  // Check at apply, not just at dispatch: a later AI batch may keep a verdict waiting.
  async function scanSourceStillCurrent(meta) {
    try {
      if (!await transcriptCurrent(meta, scanAbort.signal)) return false;
      const current = metaForSessionId(meta.id);
      return current?.file === meta.file && current.sigKey === meta.sigKey;
    } catch { return false; }
  }

  async function runScanBody(mode, workspaceId, targets) {
    const indexTicket = requestIndex.ticket();
    const discovery = await scanReads.read({ kind: "discover" }, scanAbort.signal);
    state.scan.discoveryIncomplete = discovery.inaccessible || Boolean(discovery.segmented);
    const registryIssue = discovery.diagnostics?.find(entry => entry.kind === "workspace-registry");
    if (registryIssue) {
      // DSH can start without a registry: a fresh profile may legitimately use
      // only cwd-derived workspaces. A broken registry or a previously known
      // registration is different: falling back to cwd can change ownership,
      // bypass exclusions, or turn "scan this workspace" into a false empty success.
      const synthetic = new Set([...state.workspaces, ...discovery.workspaces]
        .filter(ws => ws.source === "discovered").map(ws => ws.id));
      if (!registryIssue.missing || state.workspaces.some(ws => ws.source !== "discovered") ||
          (workspaceId && !synthetic.has(workspaceId)) || state.settings.excludeWorkspaces.some(id => !synthetic.has(id))) {
        state.scan.discoveryIncomplete = true;
        throw new Error(t("暂时无法确认会话属于哪个工作区。请等 DSH 工作区列表恢复后重新扫描。"));
      }
    }
    if (!discovery.complete && !discovery.segmented && discovery.sessions.length === 0 &&
        (!discovery.missingRoot || Object.keys(cache.sessions).length || sessionsById.size)) {
      throw new Error(t("会话目录暂不可读，请检查 DSH 数据目录后重试"));
    }
    requestIndex.publish(indexTicket, discovery);
    const excluded = new Set(state.settings.excludeWorkspaces);
    const discoverySessions = discovery.sessions.filter((entry) =>
      (!targets || targets.has(entry.id)) && (!workspaceId || entry.workspaceId === workspaceId) && !excluded.has(entry.workspaceId));
    if (targets) for (const id of targets) {
      if (!discoverySessions.some((entry) => entry.id === id)) recordScanFailure({ id, title: metaForSessionId(id)?.title }, "read", "unreadable");
    }
    state.scan.phase = "read";
    state.scan.total = targets?.size ?? discoverySessions.length;
    if (targets) state.scan.processed = targets.size - discoverySessions.length;
    setScanMessage((t) => t("发现 {0} 个会话，开始分析…", [discoverySessions.length]));
    broadcastScan(true);

    const cutoff = mode === "full" ? 0 : activeCutoff();
    const discoveredById = new Map(discovery.sessions.map((entry) => [entry.id, entry]));
    const taskIndex = createScanTaskIndex(() => state.tasks);
    const retirementCandidateSessions = new Set();
    for (const task of state.tasks) {
      if (!task || task.archived || (workspaceId && task.workspaceId !== workspaceId)) continue;
      if (task.review?.sessionId) retirementCandidateSessions.add(task.review.sessionId);
      if (task.origin === "manual" || task.maintenanceRetained === true) continue;
      for (const entry of task.sessions || []) {
        if (entry?.id) retirementCandidateSessions.add(entry.id);
      }
    }
    const childGroups = new Map();
    let lowValueSkipped = 0;
    let aiBudgetExhausted = false;
    const startingRoute = aiSelection(llmService());
    // A paid but unassignable verdict is not a successful AI checkpoint.
    // Remember only its source version + route; do not pay again on the
    // same input unless the owner explicitly retries the failed row.
    const splitAttemptKey = (meta, route) => JSON.stringify([meta.file, meta.sigKey, route.provider, route.model]);
    const heldSplit = (meta) => !targets && startingRoute.ok && meta?.aiSplitAttempt &&
      meta.aiSplitAttempt === splitAttemptKey(meta, startingRoute);
    const cooling = meta => Boolean(meta?.aiErrorAt &&
      (!meta.aiErrorRoute || meta.aiErrorRoute === aiRouteKey(startingRoute)) &&
      Date.now() - (Date.parse(meta.aiErrorAt) || 0) < AI_ERROR_COOLDOWN_MS);
    const canPrepareDebt = startingRoute.ok && dailyAiRemaining() > 0;
    const cachedDebt = [];
    scanDigestBytes = [];
    // Hold compact rules and the source version, not a prompt for every due row.
    const analysisJobs = [];

    let yieldAt = performance.now() + SCAN_SLICE_MS;
    for (const discovered of discoverySessions) {
      if (performance.now() >= yieldAt) {
        await new Promise(setImmediate);
        yieldAt = performance.now() + SCAN_SLICE_MS;
      }
      if (stopped || scanCancel) break;
      if (state.settings.excludeWorkspaces.includes(discovered.workspaceId)) continue;
      state.scan.processed += 1;
      if (state.scan.processed % 4 === 0) {
        setScanMessage((t) => t("分析 {0}/{1} 个会话…", [state.scan.processed, state.scan.total]));
        broadcastScan();
      }
      try {
        const cached = cache.sessions[discovered.id];
        const changed = !cached || cached.sigKey !== discovered.sigKey || cached.meta.file !== discovered.file;
        let meta = hydrationSafe(discovered);
        let prepared = null, scanInput = null;
        const activityAt = Math.max(Number(discovered.lastActivityAt) || 0, Number(meta?.lastActivityAt) || 0);
        // A changed log may contain a new turn even while the projection cache
        // is stale. Unchanged historical logs only need their compact metadata,
        // except when an active legacy card needs one-time `delegatedRev`
        // classification so incremental scans can retire old maintenance cards.
        // Until a damaged replacement is readable, its last good activity may
        // be stale. Use the same file timestamp that admitted the first failure.
        const latest = changed || cached?.meta?.parseError
          ? Math.max(activityAt, discovered.sig.mtimeMs) : activityAt || discovered.sig.mtimeMs;
        const needsMaintenanceCheck =
          retirementCandidateSessions.has(discovered.id) &&
          !cached?.meta?.parseError &&
          (cached?.meta?.delegatedRev !== 1 || cached.meta.nativeIdentityRev !== NATIVE_IDENTITY_REV || cached.unparsed || changed);
        if (latest < cutoff && !source.sessionLiveness(meta || discovered) && !needsMaintenanceCheck) {
          state.scan.historicalSkipped += 1;
          if (meta) {
            if (!cached) cache.sessions[discovered.id] = { sigKey: discovered.sigKey, meta, unparsed: true };
            sessionsById.set(discovered.id, meta);
          }
          continue;
        }
        const bound = taskIndex.bySession(discovered.id);
        const preEligible = meta && !bound?.archived && isEligibleForAutoTask(meta, cutoff);
        const supporting = isSupportingSession(bound, discovered.id);

        // Revisit unchanged logs whose latest turn still needs an AI verdict,
        // including retries for a turn newer than an existing verdict.
        const aiDueBeforeParse = preEligible && !supporting && state.settings.aiEnabled &&
          !heldSplit(meta) && !cooling(meta) && !isLowValueForAi(meta) && shouldRunAi(meta, cached?.meta);
        const cachedCasual = isCasualSession(meta);
        const cachedIgnore = preEligible && hasCurrentAiIgnore(meta, cached?.meta);
        const forceMainParse =
          preEligible && (mode === "full" || (!meta.parseError && (
            (!cachedCasual && ((!bound && !cachedIgnore) || (aiDueBeforeParse && canPrepareDebt) || cached?.pendingApply)) ||
            typeof meta.hasOpenTurn !== "boolean" || source.sessionLiveness(meta) !== meta.isLive
          )));
        // Earlier caches lack the preferred title or the conversation verdict.
        // Re-parse once so existing cards get both on upgrade.
        // An unchanged file that already failed to parse must not be retried
        // every incremental scan (the error path stores the current signature
        // for that reason). A later file change still retries via `changed`.
        const metadataStale =
          Boolean(cached?.meta) && (cached.meta.nativeIdentityRev !== NATIVE_IDENTITY_REV || cached.meta.titleRev !== 2 ||
            (cached.meta.goalText ?? null) !== (meta?.goalText ?? null) || (cached.meta.goalStatus ?? null) !== (meta?.goalStatus ?? null) ||
            (cached.meta.goalFromLog && cached.meta.goalText && !Number.isSafeInteger(cached.meta.goalChangeSeq)) ||
            (cached.meta.catalogParent || null) !== (discovered.parentSession || null) ||
            (cached.meta.catalogDepth || 0) !== (discovered.delegationDepth || 0) ||
            !Number.isSafeInteger(cached.meta.lastOwnerIntentSeq) || typeof cached.meta.casualConversation !== "boolean" || cached.meta.delegatedRev !== 1 ||
            typeof cached.meta.verificationPending !== "boolean" ||
            (preEligible && !supporting && !bound?.archived && !cachedCasual && !cached.meta.aiAt &&
              state.settings.aiEnabled && typeof cached.meta.smallForAutoAi !== "boolean" && isLowValueForAi(meta)) ||
            (preEligible && !supporting && bound && !(bound.lockedFields || []).includes("subtasks") &&
              (cached.meta.todoSyncRev !== 1 || typeof cached.meta.todoSnapshotIncomplete !== "boolean") &&
              (bound.completionBasis === "session_todos" || bound.subtasks?.some(item => !isUserSubtask(item) && item.source === "todo"))) ||
            (cached.meta.pendingUserSeq === undefined && cached.meta.lastTurnEnd?.seq > 0 &&
              cached.meta.lastEventSeq > cached.meta.lastTurnEnd.seq) ||
            (discovered.parentSession && cached.meta.origin === "subagent" && !cached.meta.childEvidence)) && !cached.meta.parseError;
        if (changed || cached?.unparsed || transientLegacyParse(cached?.meta?.parseError) || forceMainParse || metadataStale || (mode === "full" && meta?.parseError)) {
          try {
            scanInput = { ...meta, parentSession: discovered.parentSession, delegationDepth: discovered.delegationDepth };
            prepared = await scanReads.read({ kind: "scanRules", meta: scanInput, expectedSig: discovered.sigKey,
              maxTasks: state.settings.maxTasksPerSession || 3, withPlan: !bound?.archived &&
                !exclusions.entries(state.ignoredSessions).has(discovered.id) && !exclusions.entries(state.suppressedSessions).has(discovered.id),
            }, scanAbort.signal);
            if (stopped || scanCancel) break;
            if (prepared.changed) throw Object.assign(new Error("session-changed"), { retryableRead: true });
            const entry = finishCacheMeta(prepared.parsedMeta, discovered, meta.turnOutline, prepared.casual);
            meta = entry.meta;
            cache.sessions[discovered.id] = entry;
          } catch (error) {
            if (scanCancel || stopped) break;
            const previous = cache.sessions[discovered.id];
            const retryable = error?.retryableRead || ["session-read-unavailable", "session-read-busy"].includes(error?.code);
            const message = error?.message === "session-changed" ? "session-changed" : retryable ? "unreadable" : String(error?.message || error);
            // Keep the last good metadata (the board stays usable) but store the
            // CURRENT signature: an unchanged corrupt file is then not re-read on
            // every scan. A partially-written log keeps growing, so its sigKey
            // changes and the next scan retries the parse automatically.
            cache.sessions[discovered.id] = {
              sigKey: discovered.sigKey, ...(retryable ? { unparsed: true } : {}),
              // Hydration retains the last good data but updates the location:
              // a relocated broken log must not look newly changed on every scan.
              meta: { ...(message === "session-identity-mismatch" ? discovered : (meta || previous?.meta || {})),
                id: discovered.id, file: discovered.file, parseError: message },
            };
            // Older caches may have derived titles, goals or an AI checkpoint
            // from this foreign log. Do not keep serving them as the last good read.
            if (message === "session-identity-mismatch") sessionsById.set(discovered.id, cache.sessions[discovered.id].meta);
            recordScanFailure(discovered, "read", message);
            logWarn("[super-kanban] could not read a session log");
            continue;
          }
        } else if (meta) {
          cache.sessions[discovered.id] = { ...cached, sigKey: discovered.sigKey, meta };
        }
        if (!meta || meta.parseError) {
          // This in-scope source is still unreadable even if we correctly
          // skipped decoding the same bytes. Keep this scan's retry row.
          recordScanFailure(discovered, "read", meta?.parseError);
          continue;
        }
        // A successful parse already retained only checkpoints for this incarnation.
        const cachedMeta = meta;
        // Re-evaluate eligibility with fresh parse data (first scan has no cache).
        const eligible = isEligibleForAutoTask(meta, cutoff);
        // Compare with the actual card on every in-scope scan, not a consumed
        // marker: cancelled/failed applies and restarts remain retryable.
        if (meta.origin === "subagent" && meta.childEvidence && discovered.parentSession === meta.parentSession && meta.parentSession) {
          if (!childGroups.has(meta.parentSession)) childGroups.set(meta.parentSession, new Map());
          childGroups.get(meta.parentSession).set(meta.id, meta);
        }
        sessionsById.set(discovered.id, meta);
        if (eligible && !bound?.archived && !supporting && state.settings.aiEnabled && heldSplit(meta)) {
          recordScanFailure(meta, "apply", "split-subject-unmatched");
          continue;
        }
        if (eligible && !bound && isCasualSession(meta)) {
          state.scan.conversationSkipped += 1;
          continue;
        }
        // Its rules already reached the board. Keep unpaid AI debt visible
        // without reopening the unchanged transcript on every incremental scan.
        if (!prepared && aiDueBeforeParse && !canPrepareDebt) cachedDebt.push(meta);
        if (prepared && eligible) {
          // Persist this marker with the parse signature until the card has
          // actually consumed the result. A cancel/restart can happen in between.
          cache.sessions[meta.id].pendingApply = true;
          // Archived bindings reserve their existing slot. Keep new input
          // pending for restore, but do not spend budget or rewrite the card.
          if (!prepared.rules || taskIndex.bySession(meta.id)?.archived) continue;
          const { rules, context } = prepared;
          // v2 token gate: low-value sessions and unchanged verdict inputs stay rules-only.
          const lowValue = isLowValueForAi(meta);
          if (lowValue) lowValueSkipped += 1;
          // A session whose last analysis failed cools down before it burns
          // another budget unit (upstream outages must not drain the daily budget).
          const aiDue = !supporting && state.settings.aiEnabled && !lowValue && !cooling(meta) && shouldRunAi(meta, cachedMeta);
          analysisJobs.push({
            meta,
            changed,
            firstAnalysis: !cachedMeta?.aiAt,
            scanInput: aiDue ? scanInput : null,
            baselineSeq: cachedMeta?.aiLastSeq || 0,
            digestBytes: 0,
            rules,
            context,
            lowValue,
            cachedIgnore: hasCurrentAiIgnore(meta, cachedMeta),
            needsAi: aiDue,
          });
        }
      } catch {
        // One broken session must never break the scan.
        recordScanFailure(discovered, "read");
        logWarn("[super-kanban] could not process a session");
      }
      if (state.scan.processed % 6 === 0) schedulePersist();
    }

    // Phase B: LLM analysis (model route + meaningful-change gate + budgets).
    // The model route is resolved once per scan; an unavailable route degrades
    // the whole AI phase to rules-only instead of failing the scan.
    let aiDeferredReason = null;
    let unavailableRoute = state.settings.aiEnabled && !startingRoute.ok ? startingRoute : null;
    let providerStopCode = null;
    const isAiCandidate = ({ meta }) => {
      const bound = taskIndex.bySession(meta.id);
      return !bound?.archived && !isSupportingSession(bound, meta.id) && isEligibleForAutoTask(meta, cutoff);
    };
    let dispatchedRoute = null;
    const checkScanRoute = () => {
      if (!dispatchedRoute || scanModelAbort.signal.aborted) return;
      const current = aiSelection(llmService());
      if (!state.settings.aiEnabled || !current.ok || aiRouteKey(current) !== dispatchedRoute) scanModelAbort.abort();
    };
    const aiJobs = analysisJobs.filter((job) => job.needsAi && isAiCandidate(job)).sort(compareAiJobs);
    state.scan.aiDue = aiJobs.length;
    if (aiJobs.length > 0) {
      const dailyRemaining = dailyAiRemaining();
      if (!state.settings.aiEnabled || scanCancel || stopped) {
        state.scan.aiBudget = 0;
        state.scan.aiPending = aiJobs.length;
      } else {
        const route = aiSelection(llmService());
        unavailableRoute = route.ok ? null : route;
        if (!route.ok) {
          state.scan.aiBudget = 0;
          state.scan.aiPending = aiJobs.length;
          logWarn(`[super-kanban] AI route unavailable (${route.reason}); rules only this scan`);
        } else {
          const dailyLimit = Number(state.settings.dailyAiCallLimit) || DEFAULT_SETTINGS.dailyAiCallLimit;
          const perScanLimit = perScanAiLimit();
          // The contract defines the scan budget as min(due sessions, per-scan
          // limit, daily remaining); capping at the due count also keeps the
          // reported budget/progress meaningful (e.g. 1/2, not 1/150).
          const scanBudget = Math.max(0, Math.min(perScanLimit, dailyRemaining, aiJobs.length));
          const dailyCapped = dailyRemaining <= perScanLimit;
          state.scan.aiBudget = scanBudget;
          state.scan.aiDailyUsed = state.usage.budgetUsed;
          state.scan.aiDailyLimit = dailyLimit;
          analyzer.resetBudget(scanBudget);
          if (scanBudget <= 0) {
            aiDeferredReason = "daily";
            aiBudgetExhausted = true;
            state.scan.aiPending = aiJobs.length;
            setScanMessage((t) => t("今日 AI 预算已用完（{0}/{1}），本次仅规则分析", [state.usage.budgetUsed, state.settings.dailyAiCallLimit]));
            logWarn("[super-kanban] daily AI budget exhausted; rules only this scan");
          } else {
            state.scan.phase = "ai";
            setScanMessage((t) => t("AI 研判 {0} 个会话（预算 {1}）…", [aiJobs.length, scanBudget]));
            broadcastScan(true);
            // Wall-clock guard for the whole AI stage: a slow/retrying provider
            // must never keep the scan mutex for hours. Use an unref'd timer
            // instead of AbortSignal.timeout so the timer is released promptly.
            const aiDeadline = Date.now() + aiScanMaxMsValue;
            const phaseTimeoutCtrl = new AbortController();
            const phaseTimer = setTimeout(() => phaseTimeoutCtrl.abort(), Math.max(1, Math.ceil(aiScanMaxMsValue)));
            phaseTimer.unref?.();
            const modelAbort = scanModelAbort = new AbortController();
            dispatchedRoute = aiRouteKey(route);
            const phaseSignal = AbortSignal.any([scanAbort.signal, modelAbort.signal, phaseTimeoutCtrl.signal]);
            try {
            for (let index = 0; index < aiJobs.length;) {
              if (scanCancel || stopped || modelAbort.signal.aborted) break;
              if (Date.now() >= aiDeadline) {
                aiDeferredReason = "time";
                logWarn("[super-kanban] AI stage wall-clock limit reached; remaining sessions deferred");
                break;
              }
              // Budget accounting uses analyzer attempts (failed analyses count
              // against the budget too), not just successful calls.
              const remaining = scanBudget - readAnalyzerBudget().calls;
              if (remaining <= 0) {
                aiDeferredReason = dailyCapped ? "daily" : "budget";
                aiBudgetExhausted = true;
                logWarn("[super-kanban] per-scan AI budget exhausted; remaining sessions deferred");
                break;
              }
              // A slower file check must not let a lower-ranked job take the last
              // unit. A stale candidate spends nothing; the next row can still run.
              const width = Math.min(MAX_AI_CONCURRENCY, remaining);
              const batch = aiJobs.slice(index, index + width).filter(isAiCandidate);
              index += width;
              await Promise.all(
                batch.map(async (job) => {
                  // Only the ranked, funded batch gets a prompt; recheck its
                  // exact source before any model reservation or transmission.
                  if (!await scanSourceStillCurrent(job.meta)) {
                    job.needsFreshRead = true;
                    return;
                  }
                  if (phaseSignal.aborted || providerStopCode || !isAiCandidate(job)) return;
                  let digest;
                  try {
                    const result = await scanReads.read({ kind: "scanDigest", meta: job.scanInput,
                      expectedSig: job.meta.sigKey, baselineSeq: job.baselineSeq }, phaseSignal);
                    if (result.changed) { job.needsFreshRead = true; return; }
                    digest = result.digest;
                  } catch (error) {
                    if (!phaseSignal.aborted) { recordScanFailure(job.meta, "read", error?.message); job.needsFreshRead = true; }
                    return;
                  }
                  if (phaseSignal.aborted || providerStopCode || !isAiCandidate(job)) return;
                  job.digestBytes = Buffer.byteLength(digest, "utf8");
                  scanDigestBytes.push(job.digestBytes);
                  const result = await analyzer.analyze({
                    provider: route.provider,
                    model: route.model,
                    digest,
                    boundTask: taskIndex.bySession(job.meta.id),
                    signal: phaseSignal,
                  });
                  if (result.ok) {
                    state.scan.aiCalls += 1; // dispatched usage survives aborts and stale/rejected projections
                    if (!phaseSignal.aborted) {
                      try {
                        const checked = result.ignore ? {} : await scanReads.read({ kind: "taskCitations",
                          meta: job.scanInput, expectedSig: job.meta.sigKey, tasks: result.tasks.slice(0, 10),
                          model: result.model || "" }, phaseSignal);
                        if (checked.changed) job.needsFreshRead = true;
                        else if (!phaseSignal.aborted) job.llm = { model: result.model, provider: result.provider,
                          ignore: result.ignore, tasks: checked.analyses || [] };
                      } catch (error) {
                        if (!phaseSignal.aborted) { recordScanFailure(job.meta, "read", error?.message); job.needsFreshRead = true; }
                      }
                    }
                  } else if (result.code === "budget-storage") {
                    aiDeferredReason = "storage";
                  } else if (result.code === "budget") {
                    // Fix the mixed case: a budget hit alone must still emit the
                    // "budget used up" hint even when other calls failed.
                    aiBudgetExhausted = true;
                  } else if (result.code !== "aborted") {
                    state.scan.aiFailures += 1;
                    // Only confirmed route-wide failures stop new dispatches.
                    // Accepted in-flight calls retain their real result/usage.
                    const kind = modelFailureKind(result.code);
                    if (!providerStopCode && ["credential", "sign-in", "quota"].includes(kind)) {
                      providerStopCode = result.code;
                      state.scan.aiFallbackReason = kind;
                    }
                    // Defer cooldown metadata as well as successful verdicts.
                    // A failed call on an old log must not throttle its replacement.
                    job.failedRoute = route;
                    logWarn("[super-kanban] LLM analysis degraded to rules");
                  }
                }),
              );
              checkScanRoute();
              const spent = readAnalyzerBudget();
              state.scan.aiBudgetUsed = spent.calls;
              state.scan.aiAttempts = spent.attempts;
              state.scan.tokens = spent.tokens;
              state.scan.aiDailyUsed = state.usage.budgetUsed;
              // Attribute telemetry to batch completion day; the actual budget
              // units were already reserved separately on their dispatch days.
              const deltaCalls = Math.max(0, state.scan.aiCalls - scanUsageRecorded.calls);
              const deltaAttempts = Math.max(0, spent.attempts - scanUsageRecorded.attempts);
              const deltaTokens = Math.max(0, spent.tokens - scanUsageRecorded.tokens);
              if (deltaCalls || deltaAttempts || deltaTokens) {
                recordUsage({ calls: deltaCalls, attempts: deltaAttempts, tokens: deltaTokens });
                scanUsageRecorded.calls += deltaCalls;
                scanUsageRecorded.attempts += deltaAttempts;
                scanUsageRecorded.tokens += deltaTokens;
              }
              setScanMessage((t) => t("AI 研判 {0}/{1} 个会话（今日 {2}/{3}）…", [state.scan.aiBudgetUsed, aiJobs.length, state.usage.budgetUsed, state.settings.dailyAiCallLimit]));
              broadcastScan();
              if (aiDeferredReason === "storage" || providerStopCode) break;
              if (modelAbort.signal.aborted || phaseTimeoutCtrl.signal.aborted) {
                aiDeferredReason = modelAbort.signal.aborted ? "settings" : "time";
                break;
              }
            }
            } finally {
              clearTimeout(phaseTimer);
            }
          }
          const budgetAfter = readAnalyzerBudget();
          state.scan.aiBudgetUsed = budgetAfter.calls;
          state.scan.aiDailyUsed = state.usage.budgetUsed;
          state.scan.aiAttempts = budgetAfter.attempts;
          state.scan.tokens = budgetAfter.tokens;
          state.scan.aiPending = state.settings.aiEnabled ? aiJobs.filter((job) => !job.llm && isAiCandidate(job)).length : 0;
          if (!aiDeferredReason && state.scan.aiPending && dailyAiRemaining() <= 0) aiDeferredReason = "daily";
          else if (!aiDeferredReason && aiBudgetExhausted) aiDeferredReason = dailyCapped ? "daily" : "budget";
          state.scan.aiDeferredReason = aiDeferredReason;
        }
      }
    }

    if (state.settings.aiEnabled) {
      const deferred = cachedDebt.filter(meta => isAiCandidate({ meta })).length;
      state.scan.aiPending += deferred;
      state.scan.aiDue += deferred;
      if (unavailableRoute) state.scan.aiFallbackReason = unavailableRoute.reason;
      if (deferred && !unavailableRoute && !aiDeferredReason && dailyAiRemaining() === 0) {
        state.scan.aiDeferredReason = aiDeferredReason = "daily";
        state.scan.aiDailyUsed = state.usage.budgetUsed;
        state.scan.aiDailyLimit = state.settings.dailyAiCallLimit;
      }
    }

    // Phase C: merge analyses into the board.
    if (!stopped && !scanCancel) {
      state.scan.phase = "apply";
      state.scan.applyTotal = analysisJobs.length;
      setScanMessage((t) => t("正在更新看板…"));
      broadcastScan(true);
    }
    // Results from a finished call can still be queued when another batch changes route.
    checkScanRoute();
    let addedReviews = 0;
    yieldAt = performance.now() + SCAN_SLICE_MS;
    for (const job of analysisJobs) {
      if (performance.now() >= yieldAt) {
        await new Promise(setImmediate);
        yieldAt = performance.now() + SCAN_SLICE_MS;
        checkScanRoute();
      }
      if (stopped || scanCancel) break;
      const { meta, rules, context } = job;
      const currentSource = !job.needsFreshRead && await scanSourceStillCurrent(meta);
      if (stopped || scanCancel) break;
      if (job.llm) checkScanRoute();
      if (job.llm && scanModelAbort?.signal.aborted) {
        job.llm = null;
        state.scan.aiDeferredReason = "settings";
        if (state.settings.aiEnabled && isAiCandidate(job)) state.scan.aiPending += 1;
      }
      state.scan.applyProcessed += 1;
      broadcastScan();
      // The user may delete, ignore or move a session out of scope during either await.
      if (!isEligibleForAutoTask(meta, cutoff)) continue;
      if (!currentSource) {
        // Preserve the pending marker (including if a live notification has
        // already published a newer parse). Never record the old verdict,
        // deterministic fields, ignore/cooldown, or review on the new version.
        const entry = cache.sessions[meta.id];
        if (entry && entry.sigKey === meta.sigKey) entry.pendingApply = true;
        if (!scanDetails.failures.has(meta.id)) recordScanFailure(meta, "apply", "session-changed");
        if (job.llm && state.settings.aiEnabled && isAiCandidate(job)) state.scan.aiPending += 1;
        continue;
      }
      let changes;
      try {
        const bound = taskIndex.bySession(meta.id);
        if (bound?.archived) continue;
        if (job.failedRoute) markAiError(meta, job.failedRoute);
        if (isSupportingSession(bound, meta.id) || (bound && meta.discussionTurn)) {
          const analysis = rules.tasks[0];
          if (updateSupportingSession(bound, meta, context, analysis?.evidence || [])) changes = { updated: [bound.id] };
        } else if (job.llm?.ignore || (!job.llm && job.cachedIgnore)) {
          if (bound && recheckIgnoredResult(bound, meta, context) && refreshTaskDeterministic(bound, meta, context, rules, taskIndex)) {
            changes = { updated: [bound.id] };
          }
          if (job.llm?.ignore) applyAiMeta(meta, { digestBytes: job.digestBytes, ignored: true });
          // Review bookkeeping still advances for the observed turn.
        } else if (job.llm) {
          const llmModel = job.llm.model || "";
          const llmProvider = job.llm.provider || null;
          const normalized = job.llm.tasks
            .slice(0, 10)
            .filter(Boolean)
            .map((analysis) => ({
              ...analysis,
              evidence: mergeTaskEvidence(analysis.evidence, rules.tasks?.[0]?.evidence || []),
              keyFacts: mergeKeyFacts(analysis.keyFacts, rules.tasks?.[0]?.keyFacts || []),
            }));
          if (normalized.length > 0) {
            changes = applyAnalysisList(normalized, meta, {
              engine: "llm",
              model: llmModel,
              provider: llmProvider,
              rules,
              context,
            }, taskIndex);
          } else {
            changes = applyAnalysisList(rules.tasks, meta, {
              engine: "rules",
              model: "",
              provider: null,
              rules,
              context,
            }, taskIndex);
          }
          if (changes?.unmatched) {
            recordScanFailure(meta, "apply", "split-subject-unmatched");
            // This paid result could not be applied, not unpaid AI debt
            // scheduled to resume automatically on the next scan.
            cache.sessions[meta.id].meta.aiSplitAttempt = splitAttemptKey(meta, job.llm);
          } else applyAiMeta(meta, { digestBytes: job.digestBytes });
        } else {
          // No AI this round. Reuse an existing verdict while it still
          // describes the current work.
          if (bound?.ai?.engine === "llm") {
            if (refreshTaskDeterministic(bound, meta, context, rules, taskIndex)) changes = { updated: [bound.id] };
          } else {
            changes = applyAnalysisList(rules.tasks, meta, {
              engine: "rules",
              model: "",
              provider: null,
              rules,
              context,
            }, taskIndex);
          }
        }
        if (changes) {
          for (const id of changes.created || []) scanDetails.created.add(id);
          for (const id of changes.updated) if (!scanDetails.created.has(id)) scanDetails.updated.add(id);
          state.scan.updatedTasks = scanDetails.updated.size;
          state.scan.newTasks = scanDetails.created.size;
          if (changes.updated.length || changes.created?.length) schedulePersist();
        }
        delete cache.sessions[meta.id].pendingApply;
      } catch {
        recordScanFailure(meta, "apply");
        logWarn("[super-kanban] could not apply a session result");
      }
      // A turn that ended since the last scan pins its review card, whether or
      // not the analysis produced a field change. Accepted cards are skipped.
      if (!scanCancel && markScanReview(meta, taskIndex.reviewOwner)) {
        addedReviews += 1;
        schedulePersist();
      }
    }

    // Independent of parent AI/rule jobs: a child can finish long after its
    // parent was last written. This updates existing cards only, once per parent.
    await refreshChildEvidence(childGroups, discoveredById, taskIndex, cutoff, workspaceId);
    if (addedReviews > 0) emitChanged("turn-end", addedReviews);
    // Repair cards that earlier scans created for a plugin's own maintenance
    // sessions (they used to look like ordinary top-level sessions). Their
    // source session is re-classified above, so the card has no owner meaning
    // and must go; the sessions are suppressed so no later scan rebuilds them.
    if (!targets && !workspaceId && !scanCancel && discovery.complete) {
      scanRetiredMaintenanceCards = await retireMaintenanceCards(state.scan.processed, discoveredById);
      if (!stopped && !scanCancel) scanRetiredMaintenanceCards += await retireStaleReviewAttention();
    }
    // Phase D: also sync connected external local tools in scope so one scan refreshes everything.
    if (!scanCancel && !targets) {
      try {
        const { updated, created = [], issues } = await localSources.refreshConnectedForScan(workspaceId, scanAbort.signal, { automatic: !state.scan.manual });
        state.scan.externalSourceIssues = issues;
        for (const id of created) { scanDetails.created.add(id); scanDetails.updated.delete(id); }
        state.scan.newTasks = scanDetails.created.size;
        for (const id of updated) if (!scanDetails.created.has(id)) scanDetails.updated.add(id);
        state.scan.updatedTasks = scanDetails.updated.size;
      } catch {
        if (!scanCancel) state.scan.externalSourceIssues = [{ tool: null, status: "failed", reason: "unreadable", count: 1 }];
      }
    }
    // Phase D: persist derived board data + the human-readable scan conclusion.
    if (!targets && !workspaceId && discovery.complete) pruneCache(discovery.sessions);
    const workspaces = new Map(discovery.complete ? [] : state.workspaces.map((workspace) => [workspace.id, workspace]));
    for (const workspace of discovery.workspaces) workspaces.set(workspace.id, workspace);
    const workspaceSessions = new Map(discovery.complete ? [] : sessionsById);
    for (const entry of discovery.sessions) workspaceSessions.set(entry.id, sessionsById.get(entry.id) ?? entry);
    state.workspaces = computeWorkspaces([...workspaces.values()], [...workspaceSessions.values()]);
    if (scanCancel) {
      setScanMessage((t) => t("扫描已取消"));
    } else {
      setScanMessage((t) => buildScanMessage(t, {
        lowValueSkipped,
        unavailableRoute,
        aiDeferredReason,
        aiBudget: state.scan.aiBudget,
        aiPending: state.scan.aiPending,
        providerStopCode,
      }) + (discovery.segmented ? t(" · 部分 SQLite 会话无法读取，请在 DSH 中打开冷归档或检查存储后重试") : "")
         + (discovery.inaccessible ? t(" · 部分会话目录无法读取，请检查后重试") : ""));
      scanHasConclusion = true;
    }
    broadcastScan(true);
    // Cache entries for sessions that were never parsed keep their old meta.
    for (const discovered of discoverySessions) {
      if (!cache.sessions[discovered.id]) {
        cache.sessions[discovered.id] = { sigKey: discovered.sigKey, meta: hydrateMeta(discovered), unparsed: true };
      }
    }
  }

  function hydrationSafe(discovered) {
    try {
      return hydrateMeta(discovered);
    } catch {
      return null;
    }
  }

  function pruneCache(discoveredSessions) {
    const alive = new Set(discoveredSessions.map((session) => session.id));
    for (const id of Object.keys(cache.sessions)) if (!alive.has(id)) delete cache.sessions[id];
    for (const [id, meta] of sessionsById) if (!alive.has(id)) sessionsById.delete(id);
  }

  /* ------------------------------ merge ---------------------------- */

  function attachSession(task, meta, evidenceCount) {
    const entry = sessionEntryFromMeta(meta, evidenceCount);
    const existing = task.sessions.find((session) => session.id === entry.id);
    if (existing) {
      existing.title = entry.title;
      existing.seqEnd = entry.seqEnd;
      existing.evidenceCount = entry.evidenceCount;
    } else if (task.sessions.length < MAX_SESSIONS_PER_TASK) {
      task.sessions.push(entry);
    }
  }

  function resolveGeneratedTask(sessionId, index, taskIndex) {
    // A previously unlinked task can still own the old generated ID.
    // Find a free ID or one already associated with this source.
    let attempt = 0;
    for (;;) {
      const id = stableTaskId(attempt === 0 ? sessionId : `${sessionId}:replacement:${attempt}`, index);
      const task = taskIndex.byId(id);
      if (!task || task.primarySessionId === sessionId || task.sessions?.some((item) => item.id === sessionId)) {
        return { id, task };
      }
      attempt += 1;
    }
  }

  function updateSupportingSession(task, meta, context, evidence) {
    const snapshot = () => JSON.stringify([task.artifacts, task.evidence, task.sessions, task.lastActivityAt]);
    const before = snapshot();
    if (!(task.lockedFields || []).includes("artifacts")) task.artifacts = mergeArtifacts(task.artifacts, context.artifacts);
    task.evidence = mergeTaskEvidence(evidence, task.evidence);
    attachSession(task, meta, evidence?.length || 0);
    refreshSessionEvidenceCounts(task);
    task.lastActivityAt = Math.max(task.lastActivityAt || 0, meta.lastActivityAt || 0);
    if (snapshot() === before) return false;
    touchTask(task);
    return true;
  }

  function applyAnalysisList(analyses, meta, options, taskIndex) {
    const multipleSubjects = analyses.length > 1;
    const updated = [];
    const created = [];
    const limit = Math.max(1, Math.min(10, state.settings.maxTasksPerSession || 3));
    const bound = taskIndex.bySession(meta.id);
    const explicit = isSupportingSession(bound, meta.id) ||
      bound?.origin === "manual" || bound?.sessions?.some((session) => session.id === meta.id && session.linkedByUser);
    const deletedSlots = new Set();
    if (!explicit && bound && splitPrimary(bound) === meta.id) {
      for (const entry of state.recovery) {
        if (recordedSibling(entry, bound)) deletedSlots.add(entry.task.id);
      }
    }
    // A second evaluation may reverse, omit or add subjects. Generated IDs
    // pin the original cards, not the order of a new model response. Plan
    // every assignment before mutating even the first card.
    let destinations = null;
    if (explicit && analyses.length > 1 && options.engine === "llm") {
      // A deliberately linked session has one owner. An unrelated first
      // suggestion must not change that card's status, issues or next steps.
      const match = matchSplitSubjects(analyses, [bound], true)?.indexOf(bound) ?? -1;
      if (match < 0) return { updated, created, unmatched: true };
      analyses = [analyses[match]];
    }
    if (bound && !explicit && options.engine === "llm") {
      const peers = splitReviewPeers(bound, meta.id, taskIndex);
      if (peers || (analyses.length > 1 && (bound.ai?.engine === "llm" || bound.origin === "auto+edited"))) {
        const known = [bound, ...(peers || [])];
        const matches = matchSplitSubjects(analyses, known, !peers || peers.length > 0);
        const unmatched = { updated, created, unmatched: true };
        if (!matches) return unmatched;
        const occupied = new Set(known.map(task => task.id));
        let next = 0;
        destinations = [];
        for (const match of matches) {
          if (match) {
            destinations.push({ id: match.id, task: taskIndex.byId(match.id) });
            continue;
          }
          // Creation limits apply only after resolving existing subjects.
          // An extra suggestion must not displace a match later in the list.
          if (occupied.size >= limit) {
            destinations.push(null);
            continue;
          }
          let free;
          while (next < limit) {
            const slot = resolveGeneratedTask(meta.id, next++, taskIndex);
            if (!slot.task && !occupied.has(slot.id)) { free = slot; break; }
          }
          if (!free) return unmatched;
          occupied.add(free.id);
          destinations.push(free);
        }
      }
    }
    if (multipleSubjects || destinations) options = { ...options, multipleSubjects: true };
    const selected = destinations ? analyses : analyses.slice(0, explicit ? 1 : limit);
    selected.forEach((analysis, index) => {
      if (destinations && !destinations[index]) return;
      const slot = resolveGeneratedTask(meta.id, index, taskIndex);
      if (!destinations && !slot.task && deletedSlots.has(slot.id)) return;
      // Restoring slot 0 can place it after its siblings in board order.
      // The first analysis still belongs to slot 0, not whichever is first.
      const useBound = index === 0 && bound && (explicit || !slot.task || splitPrimary(slot.task) !== meta.id);
      const { id, task: target } = destinations?.[index] || (useBound ? { id: bound.id, task: bound } : slot);
      if (!target && deletedSlots.has(id)) return;
      if (target) {
        // A multi-card session may have archived slots alongside an active
        // sibling. Reserve each archived ID; do not retarget its verdict.
        if (target.archived) return;
        const before = target.updatedAt;
        const primaryBefore = target.primarySessionId;
        if (isSupportingSession(target, meta.id)) {
          updateSupportingSession(target, meta, options.context, analysis.evidence);
        } else {
          try {
            const matched = destinations?.[index]?.task;
            updateTaskFromAnalysis(target, matched ? { ...analysis, title: target.title } : analysis, meta, options);
          } finally {
            // Adopting a legacy task can change which of its sessions owns review.
            if (target.primarySessionId === meta.id && !primaryBefore) taskIndex.invalidate();
          }
        }
        if (target.updatedAt !== before) updated.push(target.id);
      } else {
        taskIndex.add(createTaskFromAnalysis(analysis, meta, id, options));
        created.push(id);
      }
    });
    return { created, updated };
  }

  /**
   * `task.ai` provenance. LLM verdicts record the requested provider+model;
   * rules verdicts keep an empty model and a null provider (the deprecated
   * `settings.model` is never attributed to a rules result).
   */
  function analysisAiInfo(analysis, { engine, model, provider } = {}) {
    const isLlm = engine === "llm";
    return {
      analyzedAt: new Date().toISOString(),
      model: isLlm ? String(model || "") : "",
      provider: isLlm && typeof provider === "string" && provider ? provider : null,
      confidence: Number.isFinite(analysis.confidence) ? analysis.confidence : null,
      reason: analysis.reason || "",
      engine,
    };
  }

  function analysisSourceLabel(engine) {
    return engine === "llm" ? t("AI 模型") : t("本地规则");
  }

  function createTaskFromAnalysis(analysis, meta, taskId, options) {
    analysis = trustedAnalysis(analysis, options);
    const nowIso = new Date().toISOString();
    const context = options.context || {};
    const subtasks = mergeSubtasks(analysis.subtasks || [], context.subtasks || []);
    const progress = progressFromSubtasks(subtasks) ?? (Number.isFinite(analysis.progress) ? analysis.progress : null);
    const goal = goalObjectFor(analysis, context, analysis.status);
    const task = {
      id: taskId,
      title: clipText(analysis.title, TITLE_TEXT_LIMIT),
      goal,
      status: STATUSES.includes(analysis.status) ? analysis.status : "backlog",
      progress,
      attention: analysis.attention || null,
      completionBasis: analysis.completionBasis || null,
      priority: PRIORITIES.includes(analysis.priority) ? analysis.priority : "P2",
      tags: Array.isArray(analysis.tags) ? analysis.tags.slice(0, TAG_LIMIT) : [],
      origin: "auto", creationSource: options.engine === "llm" ? "llm" : "rules",
      projectId: defaultProjectForWorkspace(meta.workspaceId)?.id || null,
      workspaceId: meta.workspaceId || null,
      workspaceTitle: meta.workspaceTitle || null,
      workspacePath: meta.workspacePath || null,
      sessions: [sessionEntryFromMeta(meta, (analysis.evidence || []).length)],
      primarySessionId: meta.id,
      keyFacts: mergeKeyFacts(analysis.keyFacts || [], []),
      subtasks,
      artifacts: mergeArtifacts(context.artifacts || [], []),
      sessionContext: context.sessionContext ? { ...context.sessionContext } : null,
      issues: mergeTaskIssues([], analysis.issues, []).issues,
      nextSteps: analysis.nextSteps || [],
      milestones: analysis.milestones || [],
      evidence: mergeTaskEvidence(analysis.evidence),
      ai: analysisAiInfo(analysis, options),
      lockedFields: [],
      createdAt: nowIso,
      updatedAt: nowIso,
      lastActivityAt: meta.lastActivityAt || Date.now(),
      archived: false,
      history: [],
    };
    closeSubtasksForDoneTask(task);
    syncProgressFromSubtasks(task);
    if (task.status === "done" && trustedUnfinishedSubtasks(task).length === 0) task.progress = 100;
    syncGoalStatus(task);
    refreshSessionEvidenceCounts(task);
    pushHistory(task, {
      kind: "create",
      by: "ai", engine: options.engine,
      note: t("从会话「{0}」自动建卡 · {1}", [clipText(meta.title || t("未命名会话"), 40), analysisSourceLabel(options.engine)]),
    });
    truncateTask(task);
    state.tasks.push(task);
    return task;
  }

  function updateTaskFromAnalysis(task, analysis, meta, options) {
    if (task.archived) return;
    const before = options.engine === "rules" && !options.explicit ? JSON.stringify(task) : null;
    const priorHistory = before === null ? null : (task.history || []).slice();
    const supplied = field => !analysis.supplied || analysis.supplied[field] === true;
    if (options.engine === "llm") {
      analysis = trustedAnalysis(analysis, { ...options,
        newerVerdict: !options.multipleSubjects && hasNewNativeVerdict(task, meta, options.context) }, task);
    }
    if (task.acceptanceCriteria && task.status !== "done" && analysis.status === "done") {
      analysis = { ...analysis, status: "in_progress", attention: "acceptance", completionBasis: null };
    }
    const locked = new Set(Array.isArray(task.lockedFields) ? task.lockedFields : []);
    const context = options.context || {};
    const hadChecklist = Boolean(task.subtasks?.length);
    const manualProgress = !options.explicit && hasManualProgressOnly(task);
    // Updating a previously modelled card from native evidence is a status
    // refresh. Do not replace its classification with rule defaults.
    if (!options.explicit && options.engine === "rules" && (meta.aiAt || task.ai?.engine === "llm")) {
      locked.add("priority");
      locked.add("tags");
      if (!analysis.revisedGoalSeq) {
        locked.add("title");
        if (task.goal?.text && task.goal.source !== "session" && !context.sessionGoal?.text) locked.add("goal");
      }
    }
    if (task.origin === "manual" && !options.explicit) {
      for (const field of ["title", "goal", "priority", "tags", "status", "progress"]) locked.add(field);
      if (manualProgress) locked.add("subtasks");
    }
    let otherChanged = false;
    const setField = (field, value) => {
      if (locked.has(field)) return false;
      if (value === undefined || value === null) return false;
      const current = task[field];
      const same = Array.isArray(value) && Array.isArray(current) ? JSON.stringify(value) === JSON.stringify(current) : current === value;
      if (same) return false;
      task[field] = value;
      return true;
    };

    const titleBefore = task.title;
    if (canAnalysisUpdateTitle(task, meta, options)) setField("title", clipText(analysis.title, TITLE_TEXT_LIMIT));
    syncTaskTitleFromSession(task, meta);
    if (task.title !== titleBefore) otherChanged = true;
    if (supplied("priority") && setField("priority", PRIORITIES.includes(analysis.priority) ? analysis.priority : undefined)) otherChanged = true;
    if (supplied("tags") && setField("tags", Array.isArray(analysis.tags) ? analysis.tags.slice(0, TAG_LIMIT) : undefined)) otherChanged = true;
    if (supplied("issues")) {
      const manualIssues = (task.issues || []).filter((issue) => issue.source === "manual");
      const { issues } = mergeTaskIssues(manualIssues, analysis.issues, task.resolvedIssues);
      if (setField("issues", issues)) otherChanged = true;
    }
    if (supplied("nextSteps") && setField("nextSteps", analysis.nextSteps)) otherChanged = true;
    if (!locked.has("milestones") && Array.isArray(analysis.milestones) && analysis.milestones.length > 0) {
      task.milestones = analysis.milestones;
    }
    if (!locked.has("keyFacts") && Array.isArray(analysis.keyFacts) && analysis.keyFacts.length > 0) {
      // These facts also go into the continuation draft. A replacement goal
      // supersedes that session's old goal, never another source's evidence.
      const refreshedGoal = analysis.keyFacts.some(fact => fact.kind === "goal" && fact.sessionId === meta.id);
      const priorFacts = (task.keyFacts || []).slice(0, 2).filter(fact => {
        if (fact.sessionId !== meta.id) return true;
        if (!options.multipleSubjects && context.revisedGoalSeq > (fact.seq || 0)) return false;
        if (fact.kind === "goal" && refreshedGoal) return false;
        return !["progress", "issue", "status"].includes(fact.kind);
      });
      const nextFacts = mergeKeyFacts(analysis.keyFacts, priorFacts);
      if (JSON.stringify(nextFacts) !== JSON.stringify(task.keyFacts || [])) {
        task.keyFacts = nextFacts;
        otherChanged = true;
      }
    }

    if (!locked.has("goal") && !locked.has("goalObject")) {
      const nextGoal = context.sessionGoal?.text
        ? goalObjectFor(analysis, context, analysis.status)
        : task.goal?.source === "session" || !task.goal ? { text: "", status: "none", source: "task" } : { ...task.goal };
      if (!context.sessionGoal?.text && analysis.goalText) {
        nextGoal.text = clipText(analysis.goalText, GOAL_TEXT_LIMIT);
        nextGoal.source = "task";
      }
      nextGoal.status = nextGoal.text ? (analysis.status === "done" ? "done" : nextGoal.status === "done" ? "done" : "active") : "none";
      if (JSON.stringify(nextGoal) !== JSON.stringify(task.goal)) {
        task.goal = nextGoal;
        otherChanged = true;
      }
    }

    // Subtasks: AI/rule subtasks + deterministic todo import + the user's items.
    // User-managed items always win. Missing, truncated or stale projections
    // cannot silently erase earlier imports.
    if (!locked.has("subtasks") && !(locked.has("status") && task.status === "done")) {
      const retained = retainedChecklist(task, meta.id, context.todoSnapshotSeq)
        .filter(subtask => !supplied("subtasks") || subtask.source === "todo" || isUserSubtask(subtask));
      const mergedSubtasks = mergeSubtasks(analysis.subtasks || [], context.subtasks || [], retained);
      if (JSON.stringify(mergedSubtasks) !== JSON.stringify(task.subtasks || [])) {
        task.subtasks = mergedSubtasks;
        otherChanged = true;
      }
    }
    // Artifacts: deterministic union (deliverables + write/edit paths).
    if (!locked.has("artifacts")) {
      const mergedArtifacts = mergeArtifacts(context.artifacts || [], task.artifacts || []);
      if (JSON.stringify(mergedArtifacts) !== JSON.stringify(task.artifacts || [])) {
        task.artifacts = mergedArtifacts;
        otherChanged = true;
      }
    }
    if (context.sessionContext && (!task.sessionContext || task.primarySessionId === meta.id)) {
      task.sessionContext = { ...task.sessionContext, ...context.sessionContext };
    }

    const bounded = boundedTodoProgress({ ...task, status: locked.has("status") ? task.status : analysis.status });
    const subtaskProgress = bounded ? bounded.value : progressFromSubtasks(task.subtasks,
      locked.has("status") && task.status === "done" ? 0 : context.sessionContext?.pendingUserSeq);
    if (!locked.has("progress") && subtaskProgress !== null) {
      const previous = task.progress;
      if (previous !== subtaskProgress) {
        task.progress = subtaskProgress;
        if (previous === null || previous === undefined || Math.abs(subtaskProgress - previous) >= 5) {
          pushHistory(task, { kind: "progress", from: previous, to: subtaskProgress, by: "ai", engine:"rules", note: t("按子任务完成率更新") });
        }
      }
    } else {
      const nextProgress = bounded ? bounded.value : Number.isFinite(analysis.progress) ? analysis.progress : null;
      if (!locked.has("progress") && (bounded || supplied("progress") || context.sessionContext?.pendingUserSeq)) {
        const previous = task.progress;
        if (previous !== nextProgress) {
          const delta = previous === null || previous === undefined ? 100 : Math.abs(nextProgress - previous);
          task.progress = nextProgress;
          if (delta >= 5) {
            pushHistory(task, { kind: "progress", from: previous, to: nextProgress, by: "ai", engine:options.engine, note: analysisSourceLabel(options.engine) });
          }
        }
      }
    }
    if (!locked.has("status") && STATUSES.includes(analysis.status) && analysis.status !== task.status) {
      const from = task.status;
      task.status = analysis.status;
      pushHistory(task, { kind: "status", from, to: analysis.status, by: "ai", engine:options.engine, note: analysisSourceLabel(options.engine) });
    }
    // Trust rule: an AI/rule "done" may never silently finish user-owned work.
    // Unfinished manual subtasks (or a locked subtask list) keep the card
    // in_progress; the proposal is preserved in history instead.
    if (keepInProgressForUnfinishedUserWork(task, options.engine)) otherChanged = true;
    if (closeSubtasksForDoneTask(task)) otherChanged = true;
    if (!manualProgress) syncProgressFromSubtasks(task, { clearWhenEmpty: hadChecklist && !task.subtasks?.length });
    if (task.status === "done" && !locked.has("progress") && trustedUnfinishedSubtasks(task).length === 0) {
      task.progress = 100;
    }
    if (syncGoalStatus(task)) otherChanged = true;
    if (otherChanged) {
      pushHistory(task, {
        kind: "ai",
        by: "ai", engine: options.engine,
        note: t("更新任务信息 · {0}", [analysisSourceLabel(options.engine)]),
      });
    }

    // Evidence is derived state and always refreshed (it is what makes cards traceable).
    if (Array.isArray(analysis.evidence) && analysis.evidence.length > 0) {
      const supportingIds = new Set(task.sessions.filter((session) => session.id !== meta.id).map((session) => session.id));
      const childIds = new Set(parentToChildren.get(meta.id) || []);
      const supportingEvidence = (task.evidence || []).filter((item) =>
        supportingIds.has(item.sessionId) ||
        childIds.has(item.sessionId) ||
        (typeof item.id === "string" && item.id.endsWith("_subagent")),
      );
      task.evidence = mergeTaskEvidence(analysis.evidence, [...(options.rules?.tasks?.[0]?.evidence || []), ...supportingEvidence]);
    }
    attachSession(task, meta, (analysis.evidence || []).length);
    if (!task.primarySessionId) task.primarySessionId = meta.id;
    if (!task.workspaceId && meta.workspaceId) {
      task.workspaceId = meta.workspaceId;
      task.workspaceTitle = meta.workspaceTitle;
      task.workspacePath = meta.workspacePath;
    }
    const ai = analysisAiInfo(analysis, options);
    task.ai = before === null ? ai : { ...ai, analyzedAt: task.ai?.analyzedAt ?? null };
    const waitingOnUserWork = analysis.attention === "acceptance" && trustedUnfinishedSubtasks(task).length > 0;
    task.attention = task.status === "done" || waitingOnUserWork ? null : analysis.attention || null;
    task.completionBasis = task.status === "done" ? (locked.has("status") ? task.completionBasis || null : analysis.completionBasis || null) : null;
    task.lastActivityAt = Math.max(task.lastActivityAt || 0, meta.lastActivityAt || 0);
    truncateTask(task);
    refreshSessionEvidenceCounts(task);
    // A rule may propose Done and immediately withdraw it for an open
    // human step. The first new result records that decision. Replaying the
    // same result must not evict real history or invalidate an open editor.
    if (before !== null && JSON.stringify({ ...task, history: priorHistory }) === before) {
      task.history = priorHistory;
      return task;
    }
    task.ai.analyzedAt = ai.analyzedAt;
    touchTask(task);
    return task;
  }

  /* ------------------------------ commands ------------------------- */

  function requireTask(payload) {
    const id = typeof payload.id === "string" ? payload.id : "";
    const task = state.tasks.find((candidate) => candidate.id === id);
    if (!task) throw notFound("task-not-found");
    return task;
  }

  function checkRevision(task, expectedUpdatedAt, label = t("任务")) {
    if (typeof expectedUpdatedAt === "string" && expectedUpdatedAt !== task.updatedAt) {
      throw Object.assign(new Error(t("{0}已更新，请核对最新内容后再操作", [label])), { code: "revision-conflict" });
    }
  }

  function checkReviewedTask(task, payload) {
    checkRevision(task, payload.expectedUpdatedAt);
    if (payload.expectedCreatedAt !== undefined && payload.expectedCreatedAt !== (task.createdAt ?? null))
      throw conflict(t("任务已更新，请查看最新状态后再确认。"));
  }

  function normalizedStatus(value, fallback) {
    return STATUSES.includes(value) ? value : fallback;
  }

  /**
   * Snapshot of the user-editable fields. An auto card only loses its `auto`
   * identity (and with it duplicate-merge eligibility) when this snapshot really
   * changes — an empty patch, repeated values or a no-op reorder must not count.
   */
  function editableSnapshot(task) {
    return JSON.stringify([
      task.title,
      task.goal,
      task.acceptanceCriteria,
      task.projectId,
      task.notes,
      task.dueDate, task.followUpDate,
      task.status,
      task.progress,
      task.priority,
      task.tags,
      task.nextSteps,
      task.issues,
      task.milestones,
      task.captureKey, task.captureStamp, task.captureLinks, task.reportedFiles, task.attention, task.subtasks,
      task.sessions?.map(link => link.inboxStamp),
      task.lockedFields,
    ]);
  }

  function normalizedPriority(value, fallback) {
    return PRIORITIES.includes(value) ? value : fallback;
  }

  function workspaceFromPayload(payload) {
    if (typeof payload.workspaceId !== "string" || !payload.workspaceId) return null;
    const workspace = boardWorkspaces().find((item) => item.id === payload.workspaceId);
    return workspace || null;
  }

  function defaultProjectForWorkspace(workspaceId) {
    return workspaceId ? state.projects.find((project) => !project.archived && project.workspaceId === workspaceId) : null;
  }

  function projectAssignment(value, current = null) {
    if (value === null || value === "") return null;
    const project = state.projects.find((item) => item.id === value);
    if (!project || (project.archived && project.id !== current)) throw badRequest(t("请选择可用项目"));
    return project.id;
  }

  function planningDate(value) {
    if (value === null || value === "") return null;
    const normalized = dateOnly(value);
    if (!normalized) throw badRequest(t("请选择有效的到期日"));
    return normalized;
  }

  function planningNotes(value) {
    if (typeof value !== "string") throw badRequest(t("备注必须为文本"));
    return notesText(value);
  }

  function updateProject(project, patch) {
    const next = { ...project };
    if (Object.hasOwn(patch, "name")) next.name = clipText(typeof patch.name === "string" ? patch.name.trim() : "", PROJECT_NAME_LIMIT);
    if (!next.name) throw badRequest(t("请输入项目名称"));
    if (Object.hasOwn(patch, "notes")) next.notes = planningNotes(patch.notes);
    if (Object.hasOwn(patch, "dueDate")) next.dueDate = planningDate(patch.dueDate);
    if (typeof patch.archived === "boolean") next.archived = patch.archived;
    if (Object.hasOwn(patch, "workspaceId") && patch.workspaceId !== next.workspaceId) {
      const workspace = workspaceFromPayload(patch);
      if (patch.workspaceId && !workspace) throw badRequest(t("请选择可用工作区"));
      next.workspaceId = workspace?.id || null;
    }
    const other = defaultProjectForWorkspace(next.workspaceId);
    if (!next.archived && other && other.id !== next.id) throw conflict(t("该工作区已指定其他项目，请先调整自动归入设置"));
    if (Object.keys(next).every((field) => Object.is(next[field], project[field]))) return project;
    touchTask(next);
    Object.assign(project, next);
    return project;
  }

  function metaForSessionId(sessionId) {
    if (!sessionId) return null;
    const known = sessionsById.get(sessionId);
    if (known) return known;
    const cached = cache.sessions[sessionId]?.meta;
    if (cached) return cached;
    return null;
  }

  function applySessionIndex(discovery) {
    if (stopped) return;
    if (discovery.complete) {
      parentToChildren = indexSessionChildren(discovery.childToParent || []);
      sessionsById = new Map();
    }
    for (const discovered of discovery.sessions) sessionsById.set(discovered.id, hydrateMeta(discovered));
    if (!state.workspaces.length) {
      state.workspaces = computeWorkspaces(discovery.workspaces, [...sessionsById.values()]);
    }
  }

  // Capture scalars rather than keeping a mutable board snapshot while the
  // worker/model runs. Recheck before spending tokens and again at commit.
  function manualSessionTarget(payload, analyzing) {
    const targetId = (task) => task.primarySessionId || (analyzing && task.sessions?.[0]?.id) || "";
    const initial = requireTask(payload);
    checkRevision(initial, payload.expectedUpdatedAt);
    if (analyzing) assertStatusEditable(initial);
    const updatedAt = initial.updatedAt, id = targetId(initial);
    if (!id) throw badRequest("task-has-no-session");
    function current() {
      const task = requireTask(payload);
      if (analyzing) assertStatusEditable(task);
      if (task.updatedAt !== updatedAt || targetId(task) !== id) {
        throw Object.assign(new Error(analyzing ? t("研判期间任务已更新，请重新研判")
          : t("{0}已更新，请核对最新内容后再操作", [t("任务")])), { code: "revision-conflict" });
      }
      return task;
    }
    let indexed, input;
    function sessionChanged() {
      throw Object.assign(new Error(t("{0}已更新，请核对最新内容后再操作", [t("会话")])), { code: "revision-conflict" });
    }
    function check() {
      const task = current();
      const live = metaForSessionId(id);
      if (!live || live.file !== indexed.file || live.workspaceId !== indexed.workspaceId ||
          live.workspacePath !== indexed.workspacePath || live.workspaceTitle !== indexed.workspaceTitle ||
          live.goalText !== indexed.goalText || live.goalStatus !== indexed.goalStatus) sessionChanged();
      return task;
    }
    async function locate(signal) {
      await requestIndex.ensure(signal, true);
      signal.throwIfAborted();
      current();
      indexed = metaForSessionId(id);
      if (!indexed?.file) throw badRequest("task-has-no-session");
      input = { ...parseInput(indexed), workspaceId: indexed.workspaceId,
        workspaceTitle: indexed.workspaceTitle, workspacePath: indexed.workspacePath };
      return indexed;
    }
    async function read(job, signal) {
      let result;
      try { result = await sessionReads.read({ ...job, meta: input }, signal); }
      catch (error) {
        if (signal.aborted || error?.code) throw error;
        if (error?.message === "session-identity-mismatch") throw badRequest(t("日志与会话 ID 不一致，请检查日志是否放错目录后重试"));
        throw badRequest(`session-parse-failed: ${String(error?.message || error)}`);
      }
      signal.throwIfAborted();
      check();
      if (result.changed) sessionChanged();
      return result;
    }
    return { locate, read, check };
  }

  function relinkIds(payload) {
    if (!isStringArray(payload.sessionIds)) throw badRequest("sessionIds-required");
    // Relink replaces every existing binding. Reject an invalid selection
    // as a whole, retaining legacy whitespace trimming and stable deduplication.
    const ids = new Set();
    for (const raw of payload.sessionIds) {
      const id = raw.trim();
      if (!validSessionId(raw) || !validSessionId(id)) throw badRequest("sessionIds-invalid");
      ids.add(id);
      if (ids.size > MAX_SESSIONS_PER_TASK) throw badRequest(t("关联会话已达上限"));
    }
    if (!ids.size) throw badRequest("sessionIds-invalid");
    return [...ids];
  }

  // A new binding must refer to the observed native log. The scan cache may
  // retain last-good data after a move, replacement or failed decode.
  function observedBindingMetas(discovery, ids, allowOffline = false) {
    if (!knownSessionRowsUsable(discovery) && !allowOffline) {
      throw Object.assign(new Error("session-read-unavailable"), { code: "session-read-unavailable" });
    }
    const wanted = new Set(ids), metas = new Map();
    for (const row of discovery.sessions) if (wanted.has(row.id)) {
      const cached = cache.sessions[row.id];
      const current = cached?.meta && !cached.unparsed && !cached.meta.parseError &&
        cached.sigKey === row.sigKey && cached.meta.file === row.file;
      metas.set(row.id, current ? hydrateMeta(row) : row);
      if (metas.size === wanted.size) break;
    }
    if (!discovery.complete && !allowOffline && metas.size !== wanted.size) {
      throw Object.assign(new Error("session-read-unavailable"), { code: "session-read-unavailable" });
    }
    return metas;
  }

  async function bindNativeSources(op, payload, signal) {
    const initial = requireTask(payload);
    if ((op === "task.captureSession" || op === "task.update") && !payload.expectedUpdatedAt) throw badRequest("revision-required");
    checkRevision(initial, payload.expectedUpdatedAt);
    const revision = initial.updatedAt;
    const ids = op === "task.relink" ? relinkIds(payload) : [op === "task.update" ? payload.patch.sessionId : payload.sessionId];
    if (!validSessionId(ids[0])) throw badRequest(t("无效会话"));
    const version = requestIndex.ticket();
    const discovery = await bindingReads.read({kind: "discover"}, signal);
    signal.throwIfAborted();
    checkRevision(requireTask(payload), revision);
    // A fresh profile may legitimately have no sessions directory yet. Only
    // the host-only offline-ID API can use that state, without borrowing any
    // metadata. An unavailable previously observed index is not an empty one.
    const emptyOfflineHome = op === "task.relink" && discovery.missingRoot && !sessionsById.size &&
      !Object.keys(cache.sessions).length;
    const metas = observedBindingMetas(discovery, ids, emptyOfflineHome);
    if (op !== "task.relink" && !metas.has(ids[0])) throw notFound(t("会话不可用，请先打开或刷新 DSH 会话"));
    return commitState(() => {
      checkRevision(requireTask(payload), revision);
      // Publish to ordinary read caches, but derive a new binding strictly from
      // this observed row; never fall back to an old/absent source in those caches.
      requestIndex.publish(version, discovery);
      if (op === "task.update") {
        const meta = metas.get(ids[0]);
        if (isMachineDelegatedSession(meta)) throw conflict(t("任务或关联已变化。请关闭并重新核对。"));
        assertInboxVersion(payload.patch, meta);
        const task = requireTask(payload);
        if (!task.sessions?.some(link => link.id === ids[0]) || task.archived || task.status === "done")
          throw conflict(t("任务或关联已变化。请关闭并重新核对。"));
        return ops[op](payload, task);
      }
      return ops[op](payload, metas, ids);
    });
  }

  const externalImport = standalone ? createExternalImport({
    preview: localPreview,
    resolveDshHome: () => resolveBoardHome(process.env.DSH_HOME),
    getState: () => state,
    create: (payload, digest) => commitState(() => ops["task.create"](payload, { id: "t_" + randomUUID(), digest })),
  }) : null;
  const localSources = standalone ? null : createLocalSourceController({
    getState: () => state,
    isStopped: () => stopped,
    isStateWriteBlocked: () => loaded.stateWriteBlocked,
    localPreview,
    boardWorkspaces: () => boardWorkspaces({ forSources: true }),
    workspaceFromPayload: ({ workspaceId }) => boardWorkspaces({ forSources: true })?.find(w => w.id === workspaceId),
    projectAssignment,
    defaultProjectForWorkspace,
    updateProject,
    requireTask,
    checkRevision,
    touchTask,
    commitState,
    // This callback is private to external intake: a button click and a
    // standing grant have the same source but different actors.
    createTask: (payload, { fromSource: automatic }) => ops["task.create"](payload, null, null, automatic ? "auto" : "manual"),
  });

  // Canonicalize only the user's draft, not mutable project/session metadata.
  // A retry after another window edits or archives the card returns today's
  // card without undoing that update or writing a second time.
  function manualTaskDraft(payload) {
    const title = typeof payload.title === "string" ? payload.title.trim() : "";
    if (!title) throw badRequest("title-required");
    // Personal checklists have no import or session owner. Validate all steps
    // before issuing a creation receipt so a retry cannot create half a plan.
    let plannedSteps;
    if (Object.hasOwn(payload, "plannedSteps")) {
      const rows = payload.plannedSteps;
      if (payload.sessionId || payload.captureKey || payload.inboxStamp || payload.reviewedSteps ||
          payload.reviewAction || payload.status === "done" || !Array.isArray(rows) || !rows.length ||
          rows.length > Math.min(5, MANUAL_SUBTASK_LIMIT) || !rows.every(row => typeof row === "string" && row.length <= 60))
        throw badRequest("invalid-personal-plan");
      const choices = sessionStepChoices(rows);
      if (choices.length !== rows.length || choices.some(choice => choice.reason)) throw badRequest("invalid-personal-plan");
      plannedSteps = choices.map(choice => choice.text);
    }
    const goal = typeof payload.goal === "string" ? payload.goal : payload.goal?.text;
    const v = payload.progress;
    const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
    return {
      title: clipText(title, TITLE_TEXT_LIMIT),
      goal: clipText(typeof goal === "string" ? goal.trim() : "", GOAL_TEXT_LIMIT),
      acceptanceCriteria: clipText(typeof payload.acceptanceCriteria === "string" ? payload.acceptanceCriteria.trim() : "", ACCEPTANCE_TEXT_LIMIT),
      status: normalizedStatus(payload.status, "backlog"), priority: normalizedPriority(payload.priority, "P2"),
      progress: Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : null,
      tags: isStringArray(payload.tags) ? payload.tags.slice(0, TAG_LIMIT).map(tag => clipText(tag, TAG_TEXT_LIMIT)) : [],
      notes: notesText(payload.notes), dueDate: planningDate(payload.dueDate ?? null),
      projectId: payload.projectId === "" ? null : payload.projectId ?? null,
      workspaceId: typeof payload.workspaceId === "string" && payload.workspaceId || null,
      sessionId: typeof payload.sessionId === "string" && payload.sessionId || null,
      ...captureFields(payload, standalone),
      ...(plannedSteps ? { plannedSteps } : {}),
      ...portfolioActionDraft(payload),
    };
  }

  function manualCreateReceipt(payload, plan = null) {
    if (typeof payload.requestId !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(payload.requestId)) {
      throw badRequest(t("任务创建标识无效，请重新打开新建窗口。"));
    }
    const id = "t_" + payload.requestId.toLowerCase();
    const draft = manualTaskDraft(payload);
    const intent = plan ? ["project-plan/v1", id, plan] : ["manual-task/v1", id, draft];
    const digest = createHash("sha256").update(JSON.stringify(intent)).digest("hex");
    function replay() {
      const task = state.tasks.find(row => row.id === id);
      if (task?.createIntent === digest) return task;
      // Do not re-create an erased, restored, or unrelated same-ID card.
      if (task || state.recovery.some(row => row.task?.id === id) || state.deletedLog.some(row => row.id === id) ||
          (Object.hasOwn(payload, "ifMissingAt") && state.savedAt !== payload.ifMissingAt)) {
        throw Object.assign(new Error(t("无法确认原创建请求，请先返回看板核对。")), { code: "revision-conflict" });
      }
      return null;
    }
    return { id, digest, draft, replay };
  }

  // A user-selected source is part of the operation, not a best-effort hint.
  // Discovery runs outside the write transaction on the bounded session reader.
  async function createFromDraft(op, payload, signal) {
    const receipt = op === "task.create" && Object.hasOwn(payload, "requestId") ? manualCreateReceipt(payload) : null;
    const existing = receipt?.replay();
    if (existing) return existing;
    const id = payload.sessionId;
    let meta = null;
    if (id != null && id !== "") {
      if (!validSessionId(id)) throw badRequest(t("无效会话"));
      const discovery = await sessionReads.read({ kind: "discover" }, signal);
      signal.throwIfAborted();
      // Another window (or this very same request retried) could have won
      // while discovery ran. Never fall back to an old sessions-cache row.
      const saved = receipt?.replay();
      if (saved) return saved;
      meta = observedBindingMetas(discovery, [id]).get(id);
      if (!meta) throw notFound(t("会话不可用，请先打开或刷新 DSH 会话"));
      if (Object.hasOwn(payload, "inboxStamp") || Object.hasOwn(payload, "inboxVersion")) {
        if (isMachineDelegatedSession(meta)) throw conflict(t("任务或关联已变化。请关闭并重新核对。"));
        assertInboxVersion(payload, meta);
      }
    }
    // No await from the final ownership / idea revision check to the disk write.
    const created = commitState(() => op === "idea.promote" ? ops[op](payload, meta)
      : ops[op](payload, receipt, meta));
    if (meta) sessionsById.set(meta.id, meta);
    return created;
  }

  const transcriptReview = createTranscriptReview({
    getState: () => state,
    standalone, read: transcriptRead, dshHome: () => resolveBoardHome(process.env.DSH_HOME),
    select: (externalImport || localSources).transcriptSelection,
    commit: (selected, owner, patch, projectId) => commitState(() => {
      // Work on the transaction's clone, never the task from the read phase.
      const current = selected.owner();
      if (current?.id !== owner?.id || current?.createdAt !== owner?.createdAt || current?.updatedAt !== owner?.updatedAt) {
        throw conflict(t("会话或任务已变化，请返回列表重新核对。"));
      }
      if (selected.linkTarget) selected.linkTarget(current);
      const task = current || (selected.detached
        ? ops["task.create"]({ title: patch.title, projectId })
        : standalone
        ? ops["task.create"]({ title: patch.title, projectId, tags: [selected.tag] },
          { id: "t_" + randomUUID(), digest: selected.digest })
        : selected.create(patch.title));
      return ops["task.update"]({ id: task.id, expectedUpdatedAt: task.updatedAt, patch }, task);
    }),
  });

  const ops = {
    ...createIdeaCommands({
      getState: () => state,
      createTask: (payload, meta) => ops["task.create"](payload, null, meta),
      checkRevision,
      touchTask,
      commitState,
    }),
    ...localSources?.commands,
    ...externalImport?.commands,
    ...transcriptReview.commands,
    "project.applyPlan"(payload) {
      return applyProjectPlan(payload, { boardId, state, titleLimit: TITLE_TEXT_LIMIT,
        receipt: manualCreateReceipt, create: ops["task.create"], commit: commitState });
    },

    "project.create"(payload) {
      const keyed = Object.hasOwn(payload, "requestId");
      if (keyed && (typeof payload.requestId !== "string" ||
          !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(payload.requestId))) {
        throw badRequest(t("项目创建标识无效，请重新打开新建窗口。"));
      }
      const id = "p_" + (keyed ? payload.requestId.toLowerCase() : randomUUID());
      // Compare the original, normalized intent, not the current project: an
      // edit made in another window after a lost response must not be undone.
      const input = keyed ? {
        name: clipText(typeof payload.name === "string" ? payload.name.trim() : "", PROJECT_NAME_LIMIT),
        notes: Object.hasOwn(payload, "notes") ? planningNotes(payload.notes) : "",
        dueDate: Object.hasOwn(payload, "dueDate") ? planningDate(payload.dueDate) : null,
        workspaceId: payload.workspaceId || null,
        archived: payload.archived === true,
      } : payload;
      const createIntent = keyed && createHash("sha256").update(JSON.stringify(["manual-project/v1", id, input])).digest("hex");
      const existing = keyed && state.projects.find(item => item.id === id);
      if (existing) {
        if (existing.createIntent !== createIntent) {
          throw Object.assign(new Error(t("这次创建标识已有其他记录，请返回项目列表核对。")), { code: "revision-conflict" });
        }
        return existing; // An exact replay needs no disk write, revision bump or change event.
      }
      if (keyed && Object.hasOwn(payload, "ifMissingAt") && state.savedAt !== payload.ifMissingAt) {
        throw Object.assign(new Error(t("无法核对这次创建，不会再次提交。请返回项目列表检查。")), { code: "revision-conflict" });
      }
      // No await between the receipt check and this synchronous transaction.
      return commitState(() => {
        const project = updateProject({ id, name: "", notes: "", dueDate: null, workspaceId: null, archived: false }, input);
        if (keyed) project.createIntent = createIntent;
        state.projects.push(project);
        return project;
      }, "settings", { skipTaskTruncation: true });
    },

    // A distinct op makes an already-open client fail closed if HMR replaces
    // the host with an older version that ignores ifMissingAt on project.create.
    "project.retryCreate"(payload) {
      if (typeof payload.requestId !== "string" || typeof payload.ifMissingAt !== "string" || !payload.ifMissingAt) {
        throw badRequest(t("项目创建标识无效，请重新打开新建窗口。"));
      }
      return ops["project.create"](payload);
    },

    "project.update"(payload) {
      const project = state.projects.find((item) => item.id === payload.id);
      if (!project) throw notFound(t("项目不存在"));
      checkRevision(project, payload.expectedUpdatedAt, t("项目"));
      if (Object.hasOwn(payload.patch || {}, "memory")) {
        if (!payload.expectedUpdatedAt) throw badRequest("revision-required");
        const memories = changeProjectMemories(project, payload, state.tasks);
        touchTask(project);
        project.memories = memories;
        return project;
      }
      return updateProject(project, payload.patch || {});
    },

    "task.create"(payload, receipt, sessionMeta = null, sourceTrigger = null) {
      const draft = receipt?.draft || manualTaskDraft(payload);
      const { title } = draft;
      assertCaptureOwner(state.tasks, draft);
      if (draft.sessionId) {
        if (sessionMeta?.id !== draft.sessionId) throw notFound(t("会话不可用，请先打开或刷新 DSH 会话"));
        if (findTaskBySession(draft.sessionId)) throw conflict(t("当前会话已有关联任务。请打开原卡，或切到全部会话后新建独立任务。"));
      }
      const requestedWorkspace = draft.workspaceId ? workspaceFromPayload(draft) : null;
      // A chosen destination is not a hint. A freshly discovered session may
      // confirm that same workspace before it reaches the board, never a different one.
      if (draft.workspaceId && !requestedWorkspace && sessionMeta?.workspaceId !== draft.workspaceId) {
        throw badRequest(t("请选择可用工作区"));
      }
      const workspace = requestedWorkspace || (sessionMeta ? workspaceById(sessionMeta.workspaceId) : null);
      const nowIso = new Date().toISOString();
      const task = {
        id: receipt?.id || (() => {
          let candidate = newManualTaskId(title);
          while (state.tasks.some((existing) => existing.id === candidate)) candidate = newManualTaskId(title);
          return candidate;
        })(),
        ...(receipt ? { createIntent: receipt.digest } : {}),
        title, acceptanceCriteria: draft.acceptanceCriteria,
        goal: { text: draft.goal, status: "active", source: "task" },
        status: draft.status, progress: draft.progress, priority: draft.priority, tags: draft.tags,
        origin: "manual", creationSource: sourceTrigger ? "local-tool" : "manual",
        ...(sourceTrigger === "manual" ? { creationTrigger: "manual" } : {}),
        projectId: projectAssignment(draft.projectId),
        notes: draft.notes, dueDate: draft.dueDate,
        workspaceId: workspace?.id || sessionMeta?.workspaceId || null,
        workspaceTitle: workspace?.title || sessionMeta?.workspaceTitle || null,
        workspacePath: workspace?.path || sessionMeta?.workspacePath || null,
        sessions: sessionMeta ? [sessionEntryFromMeta(sessionMeta, 0)] : [],
        primarySessionId: sessionMeta?.id || null,
        keyFacts: [],
        subtasks: [],
        artifacts: [],
        sessionContext: sessionMeta ? sessionContextFromMeta(sessionMeta) : null,
        issues: [],
        nextSteps: [],
        milestones: [],
        evidence: [],
        ai: null,
        lockedFields: !sourceTrigger && draft.tags.some(tag => tag.trim()) ? ["tags"] : [],
        createdAt: nowIso,
        updatedAt: nowIso,
        lastActivityAt: sessionMeta?.lastActivityAt || Date.now(),
        archived: false,
        history: [],
      };
      if (draft.reviewAction) linkPortfolioAction(state, task, draft.reviewAction);
      applyCaptureFields(task, captureFields(draft, standalone), draft.sessionId);
      if (draft.reviewedSteps) appendManualSteps(task, draft.reviewedSteps);
      if (draft.plannedSteps) appendManualSteps(task, draft.plannedSteps);
      // Same invariant as AI-created cards: goal.status follows task.status.
      if (task.status === "done") task.completionBasis = "user";
      syncGoalStatus(task);
      if (sessionMeta) {
        state.suppressedSessions = state.suppressedSessions.filter((id) => id !== sessionMeta.id);
      }
      pushHistory(task, sourceTrigger === "auto" ? { kind: "create", by: "source", note: t("从已授权的本地工具自动加入") } :
        { kind: "create", by: "user", note: sourceTrigger === "manual" ? t("从本地工具手动加入") : t("手动创建任务") });
      state.tasks.push(task);
      return task;
    },

    "task.update"(payload, task = requireTask(payload)) {
      const patch = payload.patch && typeof payload.patch === "object" ? payload.patch : {};
      checkReviewedTask(task, payload);
      const nextStatus = Object.hasOwn(patch, "status") ? normalizedStatus(patch.status, task.status) : task.status;
      if (payload.personalToggle === true && (typeof payload.expectedUpdatedAt !== "string" || !payload.expectedUpdatedAt ||
          typeof payload.expectedCreatedAt !== "string" || !payload.expectedCreatedAt ||
          Object.keys(patch).length !== 1 || !Object.hasOwn(patch, "status") ||
          !isSimpleTodo(task, nextStatus !== "done") || !["backlog", "in_progress", "done"].includes(nextStatus)))
        throw conflict(t("任务已更新，请查看最新状态后再确认。"));
      if (nextStatus !== task.status) assertStatusEditable(task);
      if (Object.hasOwn(patch, "followUpDate")) {
        if (typeof payload.expectedUpdatedAt !== "string" || !payload.expectedUpdatedAt || payload.expectedCreatedAt === undefined)
          throw conflict(t("任务已更新，请查看最新状态后再确认。"));
        if (task.archived || nextStatus === "done") throw conflict(t("任务已结束，无法设置跟进提醒。"));
        if (patch.followUpDate !== null && !dateOnly(patch.followUpDate)) throw badRequest(t("请选择有效的跟进日期"));
      }
      const beforeEdit = editableSnapshot(task);
      const captured = captureFields(patch, standalone, task);
      if (captured.unlinkCapture && Object.hasOwn(payload, "lockFields")) throw badRequest("invalid-capture");
      assertCaptureOwner(state.tasks, captured, task);
      const hasCapture = Object.keys(captured).length > 0;
      if (hasCapture && (typeof payload.expectedUpdatedAt !== "string" || !payload.expectedUpdatedAt)) throw badRequest("revision-required");
      let otherChanged = hasCapture;
      for (const [field, normalize] of [
        ["projectId", (value) => projectAssignment(value, task.projectId)],
        ["notes", planningNotes],
        ["dueDate", planningDate],
        ["followUpDate", dateOnly],
      ]) {
        if (!Object.hasOwn(patch, field)) continue;
        const next = normalize(patch[field]);
        if (field === "followUpDate" && next === null && !task[field]) continue;
        if (task[field] !== next) {
          task[field] = next;
          otherChanged = true;
        }
      }
      if (Object.hasOwn(patch, "acceptanceCriteria") && typeof patch.acceptanceCriteria === "string") {
        const criteria = clipText(patch.acceptanceCriteria.trim(), ACCEPTANCE_TEXT_LIMIT);
        // A captured delivery is independent of whether the owner also
        // entered criteria. Clearing criteria alone must not dismiss it.
        const capturePending = standalone && task.captureKey && task.attention === "acceptance";
        if (setTaskAcceptanceCriteria(task, criteria)) otherChanged = true;
        if (capturePending) task.attention = "acceptance";
      }
      for (const field of FIELD_NAMES) {
        // hasOwn: a patch with "__proto__"/"constructor" keys must not be read
        // through the prototype chain.
        if (!Object.hasOwn(patch, field)) continue;
        const value = patch[field];
        if (field === "status") {
          const next = nextStatus;
          if (next !== task.status) {
            if (next === "done") assertTaskCompletable(task);
            const from = task.status;
            task.status = next;
            task.completionBasis = next === "done" ? "user" : null;
            delete task.needsAcceptanceReview;
            task.attention = null;
            dismissReview(task);
            // Ticking an unlinked personal item must not leave a model field
            // lock behind when the user immediately undoes that gesture.
            if (payload.personalToggle === true) pushHistory(task, { kind: "status", by: "user", from, to: next, note: t("用户编辑") });
            else recordManualChange(task, { kind: "status", from, to: next, note: t("用户编辑") });
          }
          continue;
        }
        if (field === "priority") {
          const next = normalizedPriority(value, task.priority);
          if (next !== task.priority) {
            task.priority = next;
            otherChanged = true;
          }
          continue;
        }
        if (field === "progress") {
          const n = typeof value === "number" ? value : (typeof value === "string" && value.trim() !== "" ? Number(value) : NaN);
          const next = value === null ? null : Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : task.progress;
          if (next !== task.progress) {
            recordManualChange(task, { kind: "progress", from: task.progress, to: next, note: t("用户编辑") });
            task.progress = next;
          }
          continue;
        }
        if (field === "title") {
          if (typeof value === "string") {
            const next = clipText(value.trim(), TITLE_TEXT_LIMIT);
            if (next && next !== task.title) {
              task.title = next;
              delete task.sourceTitleKey;
              otherChanged = true;
            }
          }
          continue;
        }
        if (field === "goal") {
          const goalText = typeof value === "string" ? value : value?.text;
          if (typeof goalText === "string") {
            const next = { ...(task.goal || {}), text: clipText(goalText.trim(), GOAL_TEXT_LIMIT), source: "task" };
            next.status = next.text ? (value?.status === "done" || task.status === "done" ? "done" : "active") : "none";
            if (JSON.stringify(next) !== JSON.stringify(task.goal)) {
              task.goal = next;
              otherChanged = true;
            }
          }
          continue;
        }
        if (field === "tags") {
          if (isStringArray(value)) {
            const next = value.slice(0, TAG_LIMIT).map((tag) => clipText(tag, TAG_TEXT_LIMIT));
            if (JSON.stringify(next) !== JSON.stringify(task.tags || [])) {
              task.tags = next;
              otherChanged = true;
            }
          }
          continue;
        }
        if (field === "nextSteps") {
          if (Array.isArray(value)) {
            // Accept plain strings (normal UI payload) and {text} records; other
            // shapes are dropped instead of being persisted unvalidated.
            const next = value
              .slice(0, NEXTSTEP_LIMIT)
              .map((step) => clipText(typeof step === "string" ? step : step?.text, NEXTSTEP_TEXT_LIMIT))
              .filter(Boolean);
            if (JSON.stringify(next) !== JSON.stringify(task.nextSteps || [])) {
              task.nextSteps = next;
              otherChanged = true;
            }
          }
          continue;
        }
        if (field === "issues" || field === "milestones") {
          if (Array.isArray(value)) {
            const limit = field === "issues" ? ISSUE_LIMIT : MILESTONE_LIMIT;
            const beforeField = JSON.stringify(task[field] || []);
            task[field] = value.slice(0, limit * 4);
            truncateTask(task);
            if (standalone) for (const item of task[field]) {
              // Keep every saved row compatible with the portable backup
              // schema. Truncating an opaque ID could merge two identities.
              if (item.id?.length > 200) throw badRequest("invalid-item-id");
              if (item.sessionId === "") item.sessionId = null;
            }
            if (JSON.stringify(task[field] || []) !== beforeField) otherChanged = true;
          }
          continue;
        }
      }
      if (isStringArray(payload.lockFields) && payload.lockFields.length > 0) {
        const locks = new Set([...(task.lockedFields || []), ...payload.lockFields.filter((field) => LOCKABLE_FIELDS.includes(field))]);
        task.lockedFields = [...locks];
        otherChanged = true;
      }
      if (hasCapture) applyCaptureFields(task, captured, patch.sessionId);
      if (captured.reviewedSteps) appendManualSteps(task, captured.reviewedSteps);
      syncGoalStatus(task);
      truncateTask(task);
      if (editableSnapshot(task) === beforeEdit) return task;
      if (otherChanged) pushHistory(task, { kind: "edit", by: "user", note: captured.unlinkCapture ? t("已解除关联") :
        Object.keys(patch).length === 1 && Object.hasOwn(patch, "followUpDate") ?
          (task.followUpDate ? t("跟进提醒已设为 {0}", [task.followUpDate]) : t("已取消跟进提醒")) : t("用户编辑任务") });
      // Only a real user change detaches an auto card from duplicate merging; a
      // no-op or invalid patch must not wash away its auto identity.
      if (task.origin === "auto") task.origin = "auto+edited";
      touchTask(task);
      return task;
    },

    // Mixed-version guard: an older host used to return success for manual Done
    // without actually recording an acceptance. Keep a mixed selection atomic.
    "task.confirmCompleted"(payload) {
      if (Object.hasOwn(payload, "ids")) {
        if (Object.hasOwn(payload, "id")) throw badRequest(t("请选择批量操作"));
        return ops["task.batch"]({ ids: payload.ids, revisions: payload.revisions,
          expectedCreatedAts: payload.expectedCreatedAts, accept: true });
      }
      return ops["task.accept"](payload);
    },

    "task.accept"(payload, task = requireTask(payload)) {
      checkReviewedTask(task, payload);
      if (task.archived) throw conflict(t("请先恢复归档任务再确认验收"));
      assertDeliveryAcceptance(task, payload);
      // Older boards can contain an accepted receipt alongside open imported
      // items. Never acknowledge or clear a newer result until the checklist passes.
      assertTaskCompletable(task);
      if (currentAcceptanceReceipt(task)) {
        // A later turn on an accepted task pins a fresh review; accepting it
        // clears the notice without changing the already-locked completion.
        if (task.review) {
          dismissReview(task);
          touchTask(task);
        }
        return task;
      }
      const from = task.status;
      task.status = "done";
      task.attention = null;
      dismissReview(task);
      task.completionBasis = "user";
      delete task.needsAcceptanceReview;
      task.lockedFields = [...new Set([...(task.lockedFields || []), "status"])];
      if (task.origin === "auto") task.origin = "auto+edited";
      if (!(task.lockedFields || []).includes("progress")) task.progress = progressFromSubtasks(task.subtasks) ?? 100;
      syncGoalStatus(task);
      pushHistory(task, { kind: "status", action: "accept", from, to: "done", by: "user", note: t("确认验收") });
      touchTask(task);
      return task;
    },

    "task.acknowledgeReview"(payload) {
      const task = requireTask(payload);
      checkRevision(task, payload.expectedUpdatedAt);
      if (!task.review) return task;
      if (task.review.sessionId !== payload.sessionId || task.review.seq !== payload.seq || task.review.at !== payload.at) {
        throw conflict(t("本轮结果已更新，请重新查看"));
      }
      dismissReview(task);
      touchTask(task);
      return task;
    },

    "task.move"(payload) {
      const task = requireTask(payload);
      checkRevision(task, payload.expectedUpdatedAt);
      assertStatusEditable(task);
      const nextStatus = normalizedStatus(payload.status, task.status);
      if (nextStatus === "done" && nextStatus !== task.status) assertTaskCompletable(task);
      const index = typeof payload.index === "string" && payload.index.trim() ? Number(payload.index) : payload.index;
      if (index != null && !Number.isSafeInteger(index)) throw badRequest(t("任务位置必须是整数"));
      const position = state.tasks.indexOf(task);
      if (position >= 0) state.tasks.splice(position, 1);
      if (nextStatus !== task.status) {
        recordManualChange(task, { kind: "status", from: task.status, to: nextStatus, note: t("拖拽换列") });
        task.status = nextStatus;
        task.completionBasis = nextStatus === "done" ? "user" : null;
        if (nextStatus === "done" && !task.subtasks?.length && !task.lockedFields?.includes("progress")) task.progress = 100;
        delete task.needsAcceptanceReview;
        task.attention = null;
        dismissReview(task);
        syncGoalStatus(task);
      }
      const group = state.tasks
        .map((candidate, candidateIndex) => ({ candidate, candidateIndex }))
        .filter((entry) => !entry.candidate.archived && entry.candidate.status === nextStatus);
      let insertAt;
      if (index != null && index >= 0 && index < group.length) insertAt = group[index].candidateIndex;
      else insertAt = group.length > 0 ? group[group.length - 1].candidateIndex + 1 : state.tasks.length;
      state.tasks.splice(insertAt, 0, task);
      touchTask(task);
      return task;
    },

    // Advisory only: never archive a DSH session here. The client must still
    // check the native host state immediately before its separate owner action.
    async "task.nativeArchivePreview"(payload, signal) {
      const { id, sessionId, expectedUpdatedAt, withTask } = payload;
      if (typeof id !== "string" || !id || !validSessionId(sessionId) ||
          typeof expectedUpdatedAt !== "string" || !expectedUpdatedAt) throw badRequest("archive-preview-fields-required");
      function boardReason() {
        store.assertStateCurrent();
        if (loaded.stateWriteBlocked) throw stateStorageError();
        const task = requireTask(payload);
        checkRevision(task, expectedUpdatedAt);
        if (withTask === true && task.archived) return "changed";
        if (withTask !== true && !task.archived) return "task-not-archived";
        if (task.externalRefs?.length || task.localFiles?.length) return "external";
        if (task.primarySessionId !== sessionId || !task.sessions?.some(row => row.id === sessionId)) return "not-primary";
        // A deleted sibling may still be restored. Archiving its source now
        // would leave that peer attached to a conversation hidden in DSH.
        if (state.tasks.some(peer => peer !== task && ownsNativeSession(peer, sessionId)) ||
            state.recovery.some(entry => ownsNativeSession(entry.task, sessionId))) return "shared";
        return null;
      }
      let reason = boardReason();
      if (!reason) {
        const check = { sessionId, changed: false };
        archiveChecks.add(check);
        try {
          const observation = await sessionReads.read({ kind: "nativeArchiveReason", sessionId }, signal);
          signal.throwIfAborted();
          reason = boardReason() || (check.changed ? "active" : observation);
        } finally { archiveChecks.delete(check); }
      }
      return { eligible: reason === null, reason, sessionId };
    },

    "task.archive"(payload, task = requireTask(payload)) {
      checkRevision(task, payload.expectedUpdatedAt);
      const archived = payload.archived !== false;
      if (task.archived !== archived) {
        pushHistory(task, {
          kind: "archive",
          from: task.archived,
          to: archived,
          by: "user",
          note: archived ? t("用户归档") : t("用户恢复"),
        });
        task.archived = archived;
        // Explicitly unarchiving a maintenance-sourced card records the owner's
        // decision so the next scan does not automatically archive it again.
        if (!archived && (
          (task.sessions || []).some((entry) => isMachineDelegatedSession(cache.sessions[entry.id]?.meta)) ||
          (task.history || []).some((entry) => entry?.kind === "archive" && entry.by === "ai" && entry.to === true)
        )) {
          task.maintenanceRetained = true;
        }
        touchTask(task);
      }
      return task;
    },

    "task.delete"(payload, batchId, task = requireTask(payload)) {
      // task.batch has already verified the entire selection in this transaction.
      if (!batchId && unsafeRecoveryIds().has(task.id)) throw conflict(t("所选任务存在无效或重复记录，无法安全删除"));
      checkReviewedTask(task, payload);
      const sessionIds = (task.sessions || []).map((session) => session.id);
      const splitSiblings = splitSiblingsAtDeletion(task);
      suppressExternalRefs(state, task.externalRefs);
      retirePendingBatchPeer(state.recovery, task.id);
      state.tasks = state.tasks.filter((candidate) => candidate.id !== task.id);
      // Clean up reverse relation references so surviving tasks are never permanently
      // stuck waiting on a deleted dependency, while preserving them for restore.
      const removedRelations = [];
      for (const other of state.tasks) {
        if (!Array.isArray(other.relations) || !other.relations.length) continue;
        const removed = other.relations.filter((link) => link.taskId === task.id);
        if (!removed.length) continue;
        other.relations = other.relations.filter((link) => link.taskId !== task.id);
        removedRelations.push({ taskId: other.id, links: removed });
        touchTask(other);
      }
      const suppressed = task.origin === "manual" ? [] : sessionIds.filter((id) => !exclusions.entries(state.suppressedSessions).has(id) && !findTaskBySession(id));
      state.recovery.push({
        task,
        kind: "delete",
        at: new Date().toISOString(),
        suppressed,
        ...(batchId ? { batchId } : {}),
        ...(splitSiblings.length ? { splitSiblings } : {}),
        ...(removedRelations.length ? { removedRelations } : {}),
      });
      state.deletedLog.push({
        id: task.id,
        title: task.title,
        origin: task.origin,
        deletedAt: new Date().toISOString(),
        sessionIds,
      });
      exclusions.remember(state.suppressedSessions, suppressed);
      return { id: task.id, deleted: true, ...(!batchId && payload.expectedUpdatedAt
        ? { receipt: recoveryReceipt(state.recovery.at(-1)) } : {}) };
    },

    // Distinct command: a mixed-version host must not ignore the selector
    // and silently perform the historical ID-only restore.
    "task.restoreReviewed"(payload) {
      const entry = state.recovery.findLast(item => item.task.id === payload.id);
      if (!entry || typeof payload.receipt !== "string" || payload.receipt !== recoveryReceipt(entry)) {
        throw Object.assign(new Error(t("回收记录已变化，请核对最新记录后重试。")), { code: "revision-conflict" });
      }
      return ops["task.restore"](payload);
    },

    "task.restoreBatchReviewed"({ deletedTasks }) {
      if (!Array.isArray(deletedTasks) || !deletedTasks.length || deletedTasks.length > TASK_BATCH_LIMIT) {
        throw badRequest(t("请选择 1–200 项任务"));
      }
      const reviewed = new Map(deletedTasks.map(item => [item?.id, item?.receipt]));
      const latest = new Map(state.recovery.map(entry => [entry.task.id, entry]));
      const batchId = latest.get(deletedTasks[0]?.id)?.batchId;
      const batch = batchId && state.recovery.filter(entry => entry.batchId === batchId);
      if (!batch || batch.length !== deletedTasks.length || reviewed.size !== batch.length ||
          batch.some(entry => entry.kind !== "delete" || latest.get(entry.task.id) !== entry ||
            reviewed.get(entry.task.id) !== recoveryReceipt(entry))) {
        throw Object.assign(new Error(t("回收记录已变化，请核对最新记录后重试。")), { code: "revision-conflict" });
      }
      // Restore in reverse deletion order under one commit, irrespective of
      // request ordering. Any changed ownership rolls back the entire batch.
      for (const entry of batch.reverse()) {
        const restored = ops["task.restore"]({ id: entry.task.id });
        if (restored.skippedRelations) {
          throw Object.assign(new Error(t("任务关系已变化，未撤销这批删除。请在回收站逐项核对。")), { code: "revision-conflict" });
        }
      }
      return { count: batch.length };
    },

    "task.restore"(payload) {
      const entry = state.recovery.findLast((item) => item.task.id === payload.id);
      if (!entry) throw notFound(t("恢复记录不存在"));
      if (state.tasks.some((task) => task.id === payload.id)) throw conflict(t("任务已存在"));
      // Recovery records do not reserve a conversation. Check both sides of
      // an undo before replacing the survivor or changing recovery receipts.
      const otherTasks = state.tasks.filter((task) => entry.kind !== "merge" || task.id !== entry.beforeTarget?.id);
      assertCaptureOwner(otherTasks, entry.task);
      if (entry.kind === "merge") {
        const index = state.tasks.findIndex((task) => task.id === entry.beforeTarget?.id);
        const current = state.tasks[index];
        if (!current || !entry.targetUpdatedAt || current.updatedAt !== entry.targetUpdatedAt ||
            !mergedCapturesMatch(current, entry.beforeTarget, entry.task)) {
          throw conflict(t("合并后的任务已变化，无法安全撤销"));
        }
        if (entry.beforeTarget.captureKey) assertCaptureOwner([...otherTasks, entry.task], entry.beforeTarget);
        touchRecoveredTask(entry.beforeTarget, state.recovery, Date.parse(current.updatedAt) || 0);
        state.tasks[index] = entry.beforeTarget;
      }
      if (entry.automatic === "maintenance-session" ||
          (entry.task.sessions || []).some((session) => isMachineDelegatedSession(cache.sessions[session.id]?.meta))) {
        entry.task.maintenanceRetained = true;
      }
      // A deleted card's sources (DSH sessions or external refs) may have been claimed since deletion.
      const claimed = new Set(otherTasks.flatMap((task) => (task.externalRefs || []).map(sourceKey)));
      if (entry.task.externalRefs?.some((ref) => claimed.has(sourceKey(ref)))) throw conflict(t("该会话已关联其他任务"));
      if (entry.kind !== "merge") {
        const restoringDsh = new Set([entry.task.primarySessionId, ...(entry.task.sessions || []).map((s) => s.id)].filter(Boolean));
        for (const other of otherTasks) {
          const originalSharedSid = recordedSibling(entry, other) ? splitPrimary(other) : null;
          if ([other.primarySessionId, ...(other.sessions || []).map((s) => s.id)]
            .some((sid) => sid !== originalSharedSid && restoringDsh.has(sid))) {
            throw conflict(t("该会话已关联其他任务"));
          }
        }
      }
      touchRecoveredTask(entry.task, state.recovery, Date.parse(state.savedAt) || 0);
      state.tasks.push(entry.task);
      const { skipped, deferred } = recoverTaskRelations(state.tasks, entry, state.recovery, touchTask);
      state.recovery = state.recovery.filter((item) => item !== entry);
      const suppressed = new Set(Array.isArray(entry.suppressed) ? entry.suppressed : []);
      // If several siblings were deleted, only the last delete suppressed the
      // shared session. Whichever sibling is restored first revives that source.
      const revivedPrimary = splitPrimary(entry.task);
      for (const peer of state.recovery) {
        if (revivedPrimary && recordedSibling(peer, entry.task) && peer.suppressed?.includes(revivedPrimary)) {
          suppressed.add(revivedPrimary);
        }
      }
      state.suppressedSessions = state.suppressedSessions.filter((id) => !suppressed.has(id));
      return skipped || deferred ? { ...entry.task, ...(skipped ? { skippedRelations: skipped } : {}),
        ...(deferred ? { deferredRelations: deferred } : {}) } : entry.task;
    },

    "task.merge"(payload) {
      const target = requireTask(payload);
      const source = requireTask({ id: payload.sourceId });
      checkRevision(target, payload.expectedUpdatedAt);
      checkRevision(source, payload.expectedSourceUpdatedAt);
      if (target === source) throw badRequest(t("请选择两张不同的任务"));
      const unsafe = unsafeRecoveryIds();
      if (unsafe.has(target.id) || unsafe.has(source.id)) throw conflict(t("所选任务存在无效或重复记录，无法安全合并"));
      if (source.relations?.length || state.tasks.some((task) => task.relations?.some((link) => link.taskId === source.id))) {
        throw badRequest(t("来源任务仍有关联，请先调整其关系"));
      }
      return mergeTaskInto(target, source, { state, touchTask });
    },

    "task.relate"(payload) {
      const task = requireTask(payload);
      const relations = editRelation(state.tasks, task, payload);
      const superseded = detachedLinksForEdit(state.recovery, task.id, payload, relations !== task.relations);
      if (relations === task.relations && !superseded.length) return task;
      checkRevision(task, payload.expectedUpdatedAt);
      for (const link of superseded) link.superseded = true;
      task.relations = relations;
      markUserEdited(task);
      touchTask(task);
      pushHistory(task, { kind: "edit", by: "user", note: payload.remove ? t("移除任务关系") : t("更新任务关系") });
      return task;
    },

    "task.pin"(payload) {
      const task = requireTask(payload);
      checkRevision(task, payload.expectedUpdatedAt);
      task.pinned = payload.pinned === true;
      markUserEdited(task);
      touchTask(task);
      return task;
    },

    "task.batch"(payload) {
      if (!isStringArray(payload.ids) || payload.ids.length === 0 || payload.ids.length > TASK_BATCH_LIMIT) throw badRequest(t("请选择 1–200 项任务"));
      // Resolve each distinct id once in request order, keeping requireTask's
      // first-match semantics. Only retain the (at most 200) selected rows.
      const selected = new Map(payload.ids.map(id => [id, null]));
      let missing = selected.size;
      for (const task of state.tasks) {
        if (selected.get(task.id) !== null) continue;
        selected.set(task.id, task);
        if (--missing === 0) break;
      }
      if (missing) throw notFound("task-not-found");
      const targets = [...selected.values()];
      const remove = payload.delete === true;
      const hasProject = Object.hasOwn(payload, "projectId");
      const projectId = hasProject ? projectAssignment(payload.projectId) : null;
      const hasStatus = Object.hasOwn(payload, "status");
      const hasPriority = Object.hasOwn(payload, "priority") && payload.priority !== undefined && payload.priority !== null;
      const accept = payload.accept === true;
      if (hasStatus && !STATUSES.includes(payload.status)) throw badRequest(t("无效任务状态"));
      if (hasPriority && !PRIORITIES.includes(payload.priority)) throw badRequest(t("请选择批量操作"));
      if (accept && hasStatus) throw badRequest(t("批量确认完成不能与批量状态同时使用"));
      if (remove && (typeof payload.archived === "boolean" || hasPriority || hasProject || hasStatus || accept)) {
        throw badRequest(t("批量删除不能与其他批量修改同时使用"));
      }
      if (!remove && typeof payload.archived !== "boolean" && !hasPriority && !hasProject && !hasStatus && !accept) throw badRequest(t("请选择批量操作"));
      if (payload.revisions !== undefined) {
        if (!payload.revisions || typeof payload.revisions !== "object" || Array.isArray(payload.revisions)) {
          throw badRequest(t("请选择批量操作"));
        }
        for (const task of targets) {
          const revision = Object.hasOwn(payload.revisions, task.id) ? payload.revisions[task.id] : undefined;
          if (typeof revision !== "string" || !revision.trim()) {
            throw Object.assign(new Error(t("部分任务缺少可核对的版本。请刷新列表；若仍无法操作，请先打开并保存这些任务。")), { code: "revision-conflict" });
          }
          checkRevision(task, revision);
        }
      }
      // Check the whole selection before any changes, including reverse links.
      const stamps = payload.expectedCreatedAts;
      if (stamps !== undefined && (!stamps || typeof stamps !== "object" || Array.isArray(stamps) ||
          targets.some(task => !Object.hasOwn(stamps, task.id) || stamps[task.id] !== (task.createdAt ?? null))))
        throw conflict(t("所选任务已变化，未执行批量操作。请核对最新内容后重试。"));
      if (remove) {
        const unsafe = unsafeRecoveryIds();
        if (targets.some(task => unsafe.has(task.id))) {
          throw conflict(t("所选任务存在无效或重复记录，无法安全删除"));
        }
        const batchId = randomUUID();
        for (const task of targets) ops["task.delete"]({ id: task.id }, batchId, task);
        if (payload.includeDeleteReceipt === true) {
          const deletedTasks = state.recovery.slice(-targets.length).map(entry => ({
            id: entry.task.id, receipt: recoveryReceipt(entry),
          }));
          return { count: targets.length, deletedTasks };
        }
        return { count: targets.length };
      }
      // Explicit restore+move is supported below. Otherwise reject the entire
      // selection before editing even the first live card.
      if (hasStatus && payload.archived !== false) {
        for (const task of targets) if (payload.status !== task.status) assertStatusEditable(task);
      }
      if (accept && payload.archived !== false && targets.some((task) => task.archived)) {
        throw conflict(t("请先恢复归档任务再确认验收"));
      }
      // Never infer consent for version exceptions from a batch selection.
      if (accept) for (const task of targets) assertDeliveryAcceptance(task, {});
      // Capture membership before editing and revisions after editing, inside
      // this transaction. A later board read could already contain other edits.
      const archivedNow = payload.archived === true && payload.includeArchiveReceipt === true
        ? targets.filter(task => !task.archived) : null;
      for (const task of targets) {
        if (payload.archived === false) ops["task.archive"]({ id: task.id, archived: false }, task);
        if (accept) ops["task.accept"]({ id: task.id }, task);
        const patch = {};
        const lockFields = [];
        // An archived card can only reach this branch with an unchanged status.
        // Ignore that form field: a batch must not lock its historical status.
        if (!accept && hasStatus && !task.archived) {
          patch.status = payload.status;
          lockFields.push("status");
        }
        if (hasPriority) {
          patch.priority = payload.priority;
          lockFields.push("priority");
        }
        if (hasProject && task.projectId !== projectId) patch.projectId = projectId;
        if (Object.keys(patch).length) ops["task.update"]({ id: task.id, patch, ...(lockFields.length ? { lockFields } : {}) }, task);
        if (payload.archived === true) ops["task.archive"]({ id: task.id, archived: true }, task);
      }
      if (archivedNow) return { count: targets.length, archivedTasks: archivedNow.map(task => ({
        id: task.id, createdAt: task.createdAt ?? null, updatedAt: task.updatedAt,
      })) };
      return { count: targets.length };
    },

    "task.delivery"(payload) {
      const task = requireTask(payload);
      if (typeof payload.expectedUpdatedAt !== "string" || !payload.expectedUpdatedAt) throw badRequest("revision-required");
      checkRevision(task, payload.expectedUpdatedAt);
      if (task.createdAt !== payload.expectedCreatedAt) throw conflict(t("来源已变化，请重新查看交付文件。"));
      applyDelivery(task, payload, standalone);
      if (task.origin === "auto") task.origin = "auto+edited";
      const note = payload.action === "register" ? t("登记交付版本") :
        payload.action === "accepted" ? t("通过交付版本验收") : t("交付版本要求修改");
      pushHistory(task, { kind: "edit", by: "user", note });
      touchTask(task);
      return task;
    },

    "task.issue"(payload) {
      const task = requireTask(payload);
      checkRevision(task, payload.expectedUpdatedAt);
      const text = clipText(typeof payload.text === "string" ? payload.text.trim() : "", ISSUE_TEXT_LIMIT);
      const key = issueKey({ text });
      if (!key) throw badRequest(t("请输入问题内容"));
      if (payload.resolve === true) {
        if (!task.issues.some((issue) => issueKey(issue) === key)) throw notFound(t("问题已变化"));
        task.resolvedIssues = [...new Set([...(task.resolvedIssues || []), key])].slice(-50);
        task.issues = task.issues.filter((issue) => issueKey(issue) !== key);
      } else {
        if (task.issues.some((issue) => issueKey(issue) === key)) throw badRequest(t("问题已存在"));
        if (task.issues.length >= ISSUE_LIMIT) throw badRequest(t("待处理问题已达上限"));
        task.resolvedIssues = (task.resolvedIssues || []).filter((item) => item !== key);
        task.issues.push({ text, severity: "medium", source: "manual", sessionId: null, seq: null });
      }
      markUserEdited(task);
      touchTask(task);
      pushHistory(task, { kind: "edit", by: "user", note: payload.resolve ? t("解决问题：{0}", [text]) : t("新增问题：{0}", [text]) });
      return task;
    },

    // Both writes run inside bindNativeSources' one transaction. An older
    // host rejects the distinct command instead of updating an unlinked task.
    "task.captureSession"(payload, metas) {
      const task = requireTask(payload);
      const { id, sessionId, expectedUpdatedAt, patch } = payload;
      if (standalone || typeof expectedUpdatedAt !== "string" || !expectedUpdatedAt || !patch ||
          patch.sessionId !== sessionId || patch.status === "done" ||
          Object.keys(patch).some(key => !["sessionId", "inboxStamp", "inboxVersion", "notes", "reportedFiles", "reviewedSteps", "dueDate", "status"].includes(key))) {
        throw badRequest("invalid-capture");
      }
      checkRevision(task, expectedUpdatedAt);
      const meta = metas?.get(sessionId);
      if (!meta || isMachineDelegatedSession(meta) || task.archived || task.status === "done" ||
          task.primarySessionId === sessionId || task.sessions.some(link => link.id === sessionId)) {
        throw conflict(t("任务或关联已变化。请关闭并重新核对。"));
      }
      assertInboxVersion(patch, meta);
      ops["task.linkSession"]({ id, sessionId, expectedUpdatedAt }, metas);
      return ops["task.update"]({ id, patch, expectedUpdatedAt: task.updatedAt }, task);
    },

    "task.linkSession"(payload, metas) {
      const task = requireTask(payload);
      checkRevision(task, payload.expectedUpdatedAt);
      const id = typeof payload.sessionId === "string" ? payload.sessionId : "";
      if (!validSessionId(id)) throw badRequest(t("无效会话"));
      const current = task.sessions.find((item) => item.id === id);
      if (payload.remove === true) {
        if (!current) return task;
        task.sessions = task.sessions.filter((item) => item.id !== id);
        if (task.review?.sessionId === id) dismissReview(task);
      } else {
        const meta = metas?.get(id);
        if (!meta) throw notFound(t("会话不可用，请先打开或刷新 DSH 会话"));
        if (!current && task.sessions.length >= MAX_SESSIONS_PER_TASK) throw badRequest(t("关联会话已达上限"));
        if (!current) {
          task.sessions.push({ ...sessionEntryFromMeta(meta), linkedByUser: true, continuedAt: payload.continuation ? new Date().toISOString() : null });
        } else if (payload.continuation) {
          current.linkedByUser = true;
          current.continuedAt ||= new Date().toISOString();
        }
        state.suppressedSessions = state.suppressedSessions.filter((sid) => sid !== id);
      }
      if (payload.remove !== true && (payload.primary || payload.continuation)) task.primarySessionId = id;
      if (!task.sessions.some((item) => item.id === task.primarySessionId)) task.primarySessionId = task.sessions[0]?.id || null;
      if (payload.remove !== true && nativeOwnershipConflict(state.tasks, task)) {
        throw conflict(t("会话已关联其他任务，可先合并任务"));
      }
      const primary = metas?.get(task.primarySessionId) || metaForSessionId(task.primarySessionId);
      task.sessionContext = sessionContextFromMeta(primary);
      if (!task.workspaceId && task.primarySessionId) {
        task.workspaceId = primary?.workspaceId || null;
        task.workspaceTitle = primary?.workspaceTitle || null;
        task.workspacePath = primary?.workspacePath || null;
      }
      markUserEdited(task);
      touchTask(task);
      pushHistory(task, { kind: "edit", by: "user", note: payload.remove ? t("解除会话关联") : payload.continuation ? t("关联续做会话") : t("关联来源会话") });
      return task;
    },

    "storage.retry"() {
      return { saved: true };
    },

    "backup.points"() {
      return store.listRestorePoints();
    },

    "backup.preview"(payload) {
      const { restored, hash, legacyPoint } = decodeBackup(payload);
      return {
        ...(legacyPoint && { legacyPoint: true }),
        ...(!payload.restorePointId && typeof payload.backup?.generatedAt === "string" && Number.isFinite(Date.parse(payload.backup.generatedAt)) &&
          { generatedAt: Date.parse(payload.backup.generatedAt) }),
        current: state.tasks.length, incoming: restored.tasks.length,
        currentProjects: state.projects.length, incomingProjects: restored.projects.length,
        currentIdeas: state.ideas.length, incomingIdeas: restored.ideas.length,
        currentRecovery: state.recovery.length, incomingRecovery: restored.recovery.length,
        expectedSavedAt: state.savedAt, backupHash: hash,
      };
    },

    "backup.restore"(payload) {
      if (scanPromise || aiBusy) throw conflict(t("请等待扫描或研判结束后再恢复"));
      if (typeof payload.expectedSavedAt !== "string" || payload.expectedSavedAt !== state.savedAt) {
        throw Object.assign(new Error(t("看板已变化，请重新预览备份")), { code: "revision-conflict" });
      }
      const { restored, hash, hasIdeas } = decodeBackup(payload);
      if (payload.backupHash !== hash) {
        throw Object.assign(new Error(t("备份内容已变化，请重新预览")), { code: "revision-conflict" });
      }
      return useRestoredBoard(restored, hasIdeas, payload.restorePointId);
    },

    "task.relink"(payload, metas, sessionIds) {
      const task = requireTask(payload);
      checkRevision(task, payload.expectedUpdatedAt);
      // Legacy host-only exact-list API can preserve an offline ID as an
      // explicitly named placeholder, but never borrow old metadata for it.
      const sessions = [];
      for (const sessionId of sessionIds) {
        const meta = metas.get(sessionId);
        sessions.push({ ...(meta ? sessionEntryFromMeta(meta, 0) : { id: sessionId, title: sessionId, seqEnd: 0, evidenceCount: 0 }), linkedByUser: true });
      }
      task.sessions = sessions;
      task.primarySessionId = sessions[0]?.id || null;
      if (nativeOwnershipConflict(state.tasks, task)) throw conflict(t("会话已关联其他任务，可先合并任务"));
      if (task.review?.sessionId && !sessions.some((s) => s.id === task.review.sessionId)) dismissReview(task);
      task.sessionContext = sessionContextFromMeta(metas.get(task.primarySessionId));
      const firstMeta = metas.get(task.primarySessionId);
      if (firstMeta) {
        task.workspaceId = firstMeta.workspaceId || task.workspaceId;
        task.workspaceTitle = firstMeta.workspaceTitle || task.workspaceTitle;
        task.workspacePath = firstMeta.workspacePath || task.workspacePath;
      }
      state.suppressedSessions = state.suppressedSessions.filter((id) => !sessionIds.includes(id));
      touchTask(task);
      pushHistory(task, { kind: "edit", by: "user", note: t("重新关联 {0} 个来源会话", [sessions.length]) });
      markUserEdited(task);
      return task;
    },

    "task.unlock"(payload) {
      const task = requireTask(payload);
      checkRevision(task, payload.expectedUpdatedAt);
      // Only omitting fields means unlock all. Reject a malformed selection
      // before it can clear unrelated locks or create a misleading history row.
      if (Object.hasOwn(payload, "fields") && (!isStringArray(payload.fields) || !payload.fields.length ||
          payload.fields.some((field) => !LOCKABLE_FIELDS.includes(field)))) {
        throw badRequest(t("请选择有效的解锁字段"));
      }
      // Repeated selections represent one action, including in history.
      const fields = payload.fields && [...new Set(payload.fields)];
      const remaining = fields ? task.lockedFields.filter((field) => !fields.includes(field)) : [];
      if (remaining.length === task.lockedFields.length) return task;
      task.lockedFields = remaining;
      touchTask(task);
      pushHistory(task, { kind: "edit", by: "user", note: fields ? t("解锁字段：{0}", [fields.join("、")]) : t("解锁全部字段") });
      return task;
    },

    async "task.analyze"(payload, clientSignal) {
      const target = manualSessionTarget(payload, true);
      // Keep the existing exclusion contract, but reserve no tokens or board
      // transaction during discovery/decode; settings or disconnect can cancel both.
      const aiSignal = acquireAiTask();
      const signal = AbortSignal.any([aiSignal, clientSignal]);
      try {
        const indexed = await target.locate(signal);
        const prepared = await target.read({ kind: "taskRules", withDigest: state.settings.aiEnabled,
          maxTasks: state.settings.maxTasksPerSession || 3 }, signal);
        const { meta } = finishCacheMeta(prepared.parsedMeta, indexed, indexed.turnOutline, prepared.casual);
        const { context, rules, digest } = prepared;
        if (meta.discussionTurn) {
          const task = target.check();
          return { task, engine: "rules", unchanged: true, ignored: false, aiCalls: 0, tokens: 0, sessions: 1,
            message: t("本轮仅讨论方案，未计入任务进度") };
        }
        const route = resolveAiRoute();
        const dailyRemaining = dailyAiRemaining();
        const budgetExhausted = state.settings.aiEnabled && dailyRemaining <= 0;
        const aiEnabled = state.settings.aiEnabled && route.ok && dailyRemaining > 0;
        // One click = at most one budget unit.
        analyzer.resetBudget(aiEnabled ? 1 : 0);
        let aiCalls = 0;
        let tokens = 0;
        let engine = "rules";
        let model = "";
        let provider = null;
        let budgetHit = false;
        let budgetStorageUnavailable = false;
        let acceptedDigestBytes = null;
        let modelFailureCode = null;
        let ambiguousSubjects = false;
        let analyses = rules.tasks;
        let jobEngine = "rules";
        let jobModel = "";
        let jobProvider = null;
        let ignored = false;
        const selectedTask = target.check();
        const splitPeers = splitReviewPeers(selectedTask, meta.id);
        if (aiEnabled) {
          assertExpectedRoute(payload, route);
          const result = await analyzer.analyze({
            provider: route.provider,
            model: route.model,
            digest,
            boundTask: selectedTask, focused: Boolean(splitPeers),
            signal,
          });
          persistExplicitAiUsage(result);
          tokens = readAnalyzerBudget().tokens;
          if (stopped) throw Object.assign(new Error(t("服务已停止")), { code: "stopped" });
          signal.throwIfAborted();
          target.check();
          // Catch file rewrites even on ignore or fallback. The worker checks
          // the same signature before and after validating model quotations.
          const checked = await target.read(result.ok && !result.ignore ? { kind: "taskCitations",
            // The creation limit cannot decide the subject of an existing card.
            tasks: result.tasks.slice(0, 10),
            model: result.model || route.model, expectedSig: prepared.sigKey }
            : { kind: "taskVersion", expectedSig: prepared.sigKey }, signal);
          if (result.ok) {
            // A successful analysis consumes one budget unit even when the model
            // says "no card needed" (ignore) — the tokens were still spent.
            aiCalls += 1;
            ignored = result.ignore;
            if (ignored) {
              engine = "llm"; model = result.model || route.model; provider = result.provider || route.provider;
            }
            const normalized = (checked.analyses || [])
              .map((analysis) => ({
                ...analysis,
                evidence: mergeTaskEvidence(analysis.evidence, rules.tasks?.[0]?.evidence || []),
                keyFacts: mergeKeyFacts(analysis.keyFacts, rules.tasks?.[0]?.keyFacts || []),
              }));
            if (normalized.length > 0 && !result.ignore) {
              analyses = normalized;
              jobEngine = "llm";
              jobModel = result.model || route.model;
              jobProvider = result.provider || route.provider;
              engine = "llm";
              model = jobModel;
              provider = jobProvider;
            }
            acceptedDigestBytes = Buffer.byteLength(digest, "utf8");
          } else if (result.code === "budget-storage") {
            budgetStorageUnavailable = true;
          } else if (result.code === "budget") {
            budgetHit = true;
            logWarn("[super-kanban] task.analyze budget exhausted; rules fallback");
          } else if (result.code !== "aborted") {
            modelFailureCode = result.code || "other";
            ambiguousSubjects = result.error === "duplicate-analysis-subject";
            logWarn("[super-kanban] task.analyze LLM degraded to rules");
          }
        }
        // Explicit analyze updates exactly this task (scan owns auto splitting).
        // Peers may have been restored or renamed during the provider call.
        // Keep the narrower scope if the request began as a split, too.
        const selected = target.check();
        const currentPeers = splitReviewPeers(selected, meta.id);
        const focusedReview = Boolean(splitPeers || currentPeers);
        const needsMatch = focusedReview || analyses.length > 1 || ambiguousSubjects;
        const plan = needsMatch && !ambiguousSubjects
          ? matchSplitSubjects(analyses, [selected, ...(currentPeers || [])], true) : null;
        const matched = plan?.indexOf(selected) ?? -1;
        const primary = !needsMatch ? analyses[0] : matched < 0 ? null : { ...analyses[matched], title: selected.title };
        let verdict;
        if (ignored && !focusedReview && recheckIgnoredResult(selected, meta, context)) {
          verdict = commitState(() => {
            const task = target.check();
            refreshTaskDeterministic(task, meta, context, rules);
            return { task, engine: "rules", ignored: false, aiCalls, tokens, sessions: 1, message: context.ruleReason };
          });
        } else if (ignored) {
          const message = t("AI 判断该会话无需建卡（已消耗 {0} 次）", [aiCalls]);
          verdict = { task: selected, engine, ignored, aiCalls, tokens, sessions: 1, message, model, provider };
        } else if (needsMatch && !primary) {
          const reason = modelFailureCode ? modelFailureAdvice(modelFailureCode) :
            budgetHit || budgetExhausted ? t("今日 AI 预算已用完（{0}/{1}）", [state.usage.budgetUsed, state.settings.dailyAiCallLimit]) :
            budgetStorageUnavailable ? t("无法保存或读取 AI 额度记录，已使用本地规则重判。请检查本地存储后重试。") :
            state.settings.aiEnabled && !route.ok ? route.message : "";
          const message = [reason, t("未找到与这张拆分卡唯一对应的研判结果，已保留原卡。")].filter(Boolean).join(" ");
          verdict = { task: selected, engine, unchanged: true, ignored: false, aiCalls, tokens, sessions: 1, message, model, provider };
        } else verdict = commitState(() => {
          const current = target.check();
          if (primary) {
            updateTaskFromAnalysis(current, primary, meta, {
              engine: jobEngine,
              explicit: true,
              multipleSubjects: needsMatch,
              model: jobModel,
              provider: jobProvider,
              rules,
              context,
            });
          }
          current.origin = current.origin === "auto" ? "auto+edited" : current.origin;
          touchTask(current);
          truncateTask(current);
          let message;
          if (engine === "llm") message = t("AI 研判完成");
          else if (budgetStorageUnavailable) message = t("无法保存或读取 AI 额度记录，已使用本地规则重判。请检查本地存储后重试。");
          else if (budgetHit || budgetExhausted) message = t("今日 AI 额度已用完，已用本地规则重新分析。");
          else if (state.settings.aiEnabled && !route.ok) message = t("已用本地规则重新分析。{0}", [route.message]);
          else if (modelFailureCode) message = t("已用本地规则重新分析。{0}",
            [modelFailureAdvice(modelFailureCode) || t("模型调用未成功")]);
          else message = t("已用本地规则重新分析。");
          return { task: current, engine, aiCalls, tokens, sessions: 1, message, model, provider };
        });
        if (!focusedReview && modelFailureCode) { markAiError(meta, route); persistCache(); }
        if (!focusedReview && (!needsMatch || primary) && acceptedDigestBytes !== null) {
          applyAiMeta(meta, { digestBytes: acceptedDigestBytes, ignored });
          persistCache();
        }
        return verdict;
      } catch (error) {
        if (stopped) throw Object.assign(new Error(t("服务已停止")), { code: "stopped" });
        if (aiSignal.aborted) throw conflict(t("研判设置已更新，请重试"));
        throw error;
      } finally {
        // Every return/throw path must free the shared AI mutex.
        releaseAiTask();
      }
    },

    /* ----------------------- v2 linkage ops ------------------------ */

    "task.continuePrompt"(payload) {
      const task = textProjection.task(requireTask(payload));
      return buildContinuePrompt(task, payload, {
        metaForSessionId,
        sessionContextFromMeta,
        allTasks: state.tasks,
      });
    },

    async "task.importTodos"(payload, signal) {
      const target = manualSessionTarget(payload, false);
      await target.locate(signal);
      const { todos, todoSnapshotSeq, context, ruleStatus, ruleReason, attention, discussionTurn } =
        await target.read({ kind: "taskTodos" }, signal);
      return commitState(() => {
        const task = target.check();
        const previous = task.subtasks || [];
        const merged = mergeSubtasks(todos, retainedChecklist(task, context.sessionId, todoSnapshotSeq));
        const changed = JSON.stringify(merged) !== JSON.stringify(previous);
        if (changed) task.subtasks = merged;
        let reopened = reopenIfSubtasksUnfinished(task, previous);
        // A partial snapshot or new request can withdraw the evidence for
        // machine completion even when the visible rows did not change.
        const unconfirmed = context.todoCoverage === "partial" || context.verificationPending || context.progressUnconfirmed;
        if (!reopened && unconfirmed && !discussionTurn && ruleStatus !== "done" &&
            ["session_todos", "session_goal", "history_completed"].includes(task.completionBasis) &&
            task.status === "done" && !task.archived && !task.lockedFields?.includes("status")) {
          task.status = ruleStatus;
          task.completionBasis = null;
          task.attention = attention;
          syncGoalStatus(task);
          pushHistory(task, { kind: "status", from: "done", to: task.status, by: "ai", engine: "rules", note: ruleReason });
          reopened = true;
        }
        const coverageChanged = (context.todoCoverage || task.sessionContext?.todoCoverage) &&
          (context.todoCoverage !== task.sessionContext?.todoCoverage || context.todoTotal !== task.sessionContext?.todoTotal ||
            context.todoDone !== task.sessionContext?.todoDone);
        const evidenceChanged = !discussionTurn && (Boolean(context.previousChecklist) !== Boolean(task.sessionContext?.previousChecklist) ||
          Boolean(context.verificationPending) !== Boolean(task.sessionContext?.verificationPending) ||
          Boolean(context.progressUnconfirmed) !== Boolean(task.sessionContext?.progressUnconfirmed));
        if (!changed && !reopened && !coverageChanged && !evidenceChanged) return task;
        markUserEdited(task);
        task.sessionContext = context;
        syncProgressFromSubtasks(task, { clearWhenEmpty: previous.length > 0 && !merged.length });
        touchTask(task);
        pushHistory(task, { kind: "edit", by: "user", note: t("从会话导入待办 {0} 项", [todos.length]) });
        truncateTask(task);
        return task;
      }, "task", { singleTaskId: payload.id });
    },

    "task.toggleSubtask"(payload) {
      const task = requireTask(payload);
      checkRevision(task, payload.expectedUpdatedAt);
      const subtaskId = typeof payload.subtaskId === "string" ? payload.subtaskId : "";
      const subtask = (task.subtasks || []).find((item) => item.id === subtaskId);
      if (!subtask) throw notFound("subtask-not-found");
      const done = typeof payload.done === "boolean" ? payload.done : !subtask.done;
      if (subtask.done === done) return task;
      const takeover = !isUserSubtask(subtask);
      if (takeover && task.subtasks.filter(isUserSubtask).length >= MANUAL_SUBTASK_LIMIT) {
        throw badRequest(t("手动子任务已达 {0} 项上限", [MANUAL_SUBTASK_LIMIT]));
      }
      const previous = task.subtasks;
      task.subtasks = previous.map(item => item === subtask
        ? { ...item, done, ...(takeover ? { doneByUser: true } : {}) } : item);
      markUserEdited(task);
      reopenIfSubtasksUnfinished(task, previous);
      syncProgressFromSubtasks(task);
      touchTask(task);
      pushHistory(task, { kind: "edit", by: "user", note: t("{0}子任务：{1}", [done ? t("完成") : t("取消完成"), clipText(subtask.text, 30)]) });
      truncateTask(task);
      return task;
    },

    "task.addSubtask"(payload) {
      const task = requireTask(payload);
      checkRevision(task, payload.expectedUpdatedAt);
      const text = typeof payload.text === "string" ? payload.text.trim() : "";
      if (!text) throw badRequest("text-required");
      const clipped = clipText(text, SUBTASK_TEXT_LIMIT);
      const items = task.subtasks || [];
      if (items.some((item) => item.text === clipped && isUserSubtask(item))) {
        throw badRequest(t("已有同名手动子任务"));
      }
      if (items.filter(isUserSubtask).length >= MANUAL_SUBTASK_LIMIT) {
        throw badRequest(t("手动子任务已达 {0} 项上限", [MANUAL_SUBTASK_LIMIT]));
      }
      markUserEdited(task);
      appendManualSteps(task, [clipped]);
      touchTask(task);
      pushHistory(task, { kind: "edit", by: "user", note: t("新增子任务：{0}", [clipText(text, 30)]) });
      truncateTask(task);
      return task;
    },

    "task.removeSubtask"(payload) {
      const task = requireTask(payload);
      checkRevision(task, payload.expectedUpdatedAt);
      const subtaskId = typeof payload.subtaskId === "string" ? payload.subtaskId : "";
      const previous = task.subtasks || [];
      task.subtasks = previous.filter(item => item.id !== subtaskId);
      if (task.subtasks.length === previous.length) throw notFound("subtask-not-found");
      markUserEdited(task);
      reopenIfSubtasksUnfinished(task, previous);
      syncProgressFromSubtasks(task, { clearWhenEmpty: true });
      touchTask(task);
      pushHistory(task, { kind: "edit", by: "user", note: t("删除子任务") });
      truncateTask(task);
      return task;
    },

    async "task.polishPrompt"(payload, clientSignal) {
      const original = typeof payload.prompt === "string" ? payload.prompt.trim() : "";
      if (!original) throw badRequest("prompt-required");
      if (original.length > PROMPT_POLISH_LIMIT) throw badRequest("prompt-too-long");
      const aiSignal = acquireAiTask();
      try {
        const signal = AbortSignal.any([aiSignal, clientSignal]);
        const route = resolveAiRoute();
        const dailyRemaining = dailyAiRemaining();
        if (!state.settings.aiEnabled) {
          return { prompt: original, polished: false, reason: "ai-disabled", message: t("未开启联网 AI 研判，已保留原文") };
        }
        if (!route.ok) {
          return { prompt: original, polished: false, reason: "no-route", message: route.message || t("DSH 暂未配置可用模型，已保留原文") };
        }
        if (dailyRemaining <= 0) {
          return { prompt: original, polished: false, reason: "daily-budget", message: t("今日 AI 调用额度已用完，已保留原文") };
        }
        assertExpectedRoute(payload, route);
        analyzer.resetBudget(Math.min(perScanAiLimit(), dailyRemaining, 1));
        const result = await analyzer.polish({ provider: route.provider, model: route.model, prompt: analysisText(original), signal });
        // A dispatched unit and observed usage remain spent; a discarded draft
        // does not publish a successful polish, even if the provider finishes late.
        persistExplicitAiUsage(clientSignal.aborted ? { ok: false } : result);
        clientSignal.throwIfAborted();
        if (aiSignal.aborted && !stopped) {
          return { prompt: original, polished: false, reason: "settings-changed", message: t("研判设置已更新，请重试") };
        }
        if (!result.ok) {
          const code = String(result.code || "");
          if (code === "budget-storage") return { prompt: original, polished: false, reason: code,
            message: t("无法保存或读取 AI 额度记录，已保留原稿。请检查本地存储后重试。") };
          if (code === "budget") return { prompt: original, polished: false, reason: "daily-budget",
            message: t("今日 AI 调用额度已用完，已保留原文") };
          const advice = modelFailureAdvice(code);
          const message = code === "truncated" ? t("润色稿超出长度限制，已保留原稿。可精简草稿后重试。")
            : advice ? t("{0} 已保留原稿。", [advice]) : t("模型调用未成功，已保留原文");
          return { prompt: original, polished: false, reason: "model-error", message };
        }
        return { prompt: result.prompt || original, polished: Boolean(result.prompt) };
      } finally {
        releaseAiTask();
      }
    },

    "session.ignore"(payload) {
      const sessionId = typeof payload.sessionId === "string" ? payload.sessionId : "";
      if (!validSessionId(sessionId)) throw badRequest("sessionId-required");
      exclusions.remember(state.ignoredSessions, [sessionId]);
      state.suppressedSessions = state.suppressedSessions.filter((id) => id !== sessionId);
      const reviewTask = primaryTaskForSession(sessionId);
      if (reviewTask?.review?.sessionId === sessionId) {
        dismissReview(reviewTask);
        touchTask(reviewTask);
      }
      return { sessionId, ignored: true };
    },

    "session.unignore"(payload) {
      const sessionId = typeof payload.sessionId === "string" ? payload.sessionId : "";
      if (!validSessionId(sessionId)) throw badRequest("sessionId-required");
      state.ignoredSessions = state.ignoredSessions.filter((id) => id !== sessionId);
      return { sessionId, ignored: false };
    },

    "settings.model"(payload) {
      const readPair = (value) => {
        const pair = normalizeSettingsPatch({ aiProvider: value?.provider, aiModel: value?.model });
        if (pair.aiProvider === undefined || pair.aiModel === undefined ||
            Boolean(pair.aiProvider) !== Boolean(pair.aiModel)) {
          throw badRequest(t("请提供完整的模型提供方和模型，或将两者清空以跟随 DSH 默认"));
        }
        return pair;
      };
      const patch = readPair(payload);
      // Optional for older clients. Compare only the explicit route, inside
      // the write transaction; budget/scan edits are independent.
      if (Object.hasOwn(payload, "expectedRoute")) {
        const expected = readPair(payload.expectedRoute);
        if (expected.aiProvider !== state.settings.aiProvider || expected.aiModel !== state.settings.aiModel) {
          throw Object.assign(new Error(t("{0}已更新，请核对最新内容后再操作", [t("模型")])), { code: "revision-conflict" });
        }
      }
      const settings = ops["settings.update"]({ patch });
      return { settings, aiRoute: resolveAiRoute() };
    },

    "settings.update"(payload) {
      const patch = payload.patch && typeof payload.patch === "object" ? payload.patch : payload;
      if (Array.isArray(patch.excludeWorkspaces) &&
          new Set(patch.excludeWorkspaces.filter(id => typeof id === "string")).size > WORKSPACE_EXCLUSION_LIMIT) {
        throw badRequest(t("最多可排除 100 个工作区"));
      }
      const normalized = normalizeSettingsPatch(patch);
      // Modern forms compare only the scalar fields the user actually changed.
      // Check inside the transaction, before any workspace or budget update.
      const guarded = Object.hasOwn(payload, "expectedFields");
      if (guarded) {
        const expected = payload.expectedFields, keys = Object.keys(normalized);
        if (!expected || typeof expected !== "object" || Array.isArray(expected) ||
            !payload.patch || Object.keys(expected).length !== keys.length || keys.length !== Object.keys(patch).length ||
            keys.some(key => !Object.hasOwn(expected, key) || !Object.hasOwn(state.settings, key) ||
              !["number", "boolean", "string"].includes(typeof expected[key]) || typeof expected[key] !== typeof state.settings[key]))
          throw badRequest(t("请选择有效的工作区设置"));
        if (keys.some(key => state.settings[key] !== expected[key] && state.settings[key] !== normalized[key]))
          throw Object.assign(new Error(t("{0}已更新，请核对最新内容后再操作", [t("看板设置")])), { code: "revision-conflict" });
      }
      // Old clients (pre-0.5) save the whole settings form without `aiBudgetMode`
      // (and without the new model-route fields), so a maxAiCallsPerScan value
      // alone does NOT prove the user touched the budget. Only a patch whose keys
      // are all budget fields proves that; then infer `fixed` for this update so
      // the legacy numeric control keeps working. Any other legacy save (e.g.
      // just autoScan) must leave the current mode untouched.
      const patchKeys = Object.keys(patch);
      const legacyBudgetOnly =
        normalized.maxAiCallsPerScan !== undefined &&
        patchKeys.every((key) => key === "maxAiCallsPerScan" || key === "dailyAiCallLimit");
      if (!guarded && legacyBudgetOnly) normalized.aiBudgetMode = "fixed";
      if (Array.isArray(payload.workspaceChanges)) {
        if (payload.workspaceChanges.length > 100 || payload.workspaceChanges.some((item) =>
          !item || typeof item.id !== "string" || !item.id || item.id.length > 220 || typeof item.excluded !== "boolean"))
          throw badRequest(t("请选择有效的工作区设置"));
        const excluded = new Set(normalized.excludeWorkspaces ?? state.settings.excludeWorkspaces);
        for (const change of payload.workspaceChanges) {
          if (change.excluded) excluded.add(change.id);
          else excluded.delete(change.id);
        }
        if (excluded.size > WORKSPACE_EXCLUSION_LIMIT) throw badRequest(t("最多可排除 100 个工作区"));
        normalized.excludeWorkspaces = [...excluded];
      }
      const previous = state.settings;
      // normalizeSettingsPatch only returns contract settings keys, so a hostile
      // patch can never add __proto__/lastScanAt/unknown properties here.
      const merged = { ...state.settings, ...normalized };
      const halfRoute = Boolean(merged.aiProvider) !== Boolean(merged.aiModel);
      if (halfRoute) logWarn("[super-kanban] half-set AI model route normalized to follow-default");
      state.settings = normalizeAiRoutePair(merged);
      if (JSON.stringify(previous) !== JSON.stringify(state.settings)) {
        state.workspaces = state.workspaces.map((workspace) => ({
          ...workspace,
          included: !(state.settings.excludeWorkspaces || []).includes(workspace.id),
        }));
      }
      return state.settings;
    },

    "scan.start"(payload) {
      const workspace = payload.workspaceId === undefined || payload.workspaceId === null
        ? null : workspaceFromPayload(payload);
      if ((payload.workspaceId != null && !workspace) || workspace?.included === false)
        throw badRequest(t("请选择已纳入扫描的工作区"));
      const result = startScan(payload.mode === "full" ? "full" : "incremental", { workspace, manual: true });
      if (!result.ok) throw Object.assign(new Error(result.message || t("扫描进行中")), { code: result.error || "busy" });
      return result.data;
    },

    "scan.history"() {
      return state.scanHistory.map(({ scan }) => scan);
    },

    "scan.details"(payload) {
      const entry = state.scanHistory.find(({ scan }) => scan.startedAt === payload.startedAt);
      if (!entry) throw notFound(t("这次扫描的明细已不在记录中"));
      return entry;
    },

    "scan.retry"(payload) {
      const entry = ops["scan.details"](payload);
      const targets = new Set(entry.failures.filter((failure) => !payload.id || failure.id === payload.id).map((failure) => failure.id));
      if (!targets.size) throw badRequest(t("没有可重试的失败会话"));
      const workspace = entry.scan.workspaceId ? workspaceFromPayload({ workspaceId: entry.scan.workspaceId }) : null;
      if (entry.scan.workspaceId && (!workspace || workspace.included === false)) throw badRequest(t("请选择已纳入扫描的工作区"));
      const result = startScan("full", { workspace, manual: true, targets, retryOf: entry.scan.startedAt });
      if (!result.ok) throw Object.assign(new Error(result.message), { code: result.error });
      return result.data;
    },

    "scan.cancel"() {
      if (!scanPromise) return { cancelling: false };
      scanCancel = true;
      state.scan.cancelling = true;
      try {
        scanAbort?.abort();
      } catch {
        /* ignore */
      }
      setScanMessage((t) => t("正在取消扫描…"));
      broadcastScan(true);
      return { cancelling: true };
    },

    "board.resetPreview"() {
      const tasks = rebuildableTasks();
      return { expectedSavedAt: state.savedAt, count: tasks.length,
        titles: tasks.slice(0, 12).map((task) => textProjection.text(task.title)) };
    },

    "board.reset"(payload) {
      if (scanPromise || aiBusy) throw conflict(t("请等待扫描或研判结束后再重置"));
      if (payload.expectedSavedAt !== undefined && (typeof payload.expectedSavedAt !== "string" || payload.expectedSavedAt !== state.savedAt)) {
        throw Object.assign(new Error(t("看板已变化，请重新预览重置范围")), { code: "revision-conflict" });
      }
      let nextDays = state.settings.initialDays;
      if (payload.days !== undefined && payload.days !== null) {
        const numeric = typeof payload.days === "boolean" || (typeof payload.days === "string" && !payload.days.trim())
          ? Number.NaN
          : Number(payload.days);
        if (!Number.isFinite(numeric) || numeric < 1 || numeric > 365) {
          throw badRequest(t("活跃周期必须为 1–365 天"));
        }
        nextDays = Math.round(numeric);
      }
      const rebuildIds = new Set(rebuildableTasks().map((task) => task.id));
      const keptTasks = state.tasks.filter((task) => !rebuildIds.has(task.id));
      const removed = state.tasks.length - keptTasks.length;
      state.tasks = keptTasks;
      state.syncEpoch = randomUUID();
      state.pairEpoch = randomUUID();
      state.settings = { ...state.settings, initialDays: nextDays, lastScanAt: null };
      state.scan = emptyScanState();
      state.activity = computeActivity();
      return {
        removed,
        kept: keptTasks.length,
        initialDays: nextDays,
        rescanStarted: false,
      };
    },
  };

  /* ------------------------------ routes --------------------------- */

  function withSessionRequest(res, work) {
    return withClientSignal(res, work, sessionReadClients);
  }

  // Pure model requests also follow the connection, without occupying a
  // session-reader slot or acquiring per-request model resources before dispatch.
  async function withClientSignal(res, work, readers = null) {
    if (readers && readers.size >= MAX_SESSION_READS) {
      throw Object.assign(new Error("session-read-busy"), { code: "session-read-busy" });
    }
    const controller = new AbortController();
    const close = () => controller.abort();
    res.once?.("close", close);
    if (res.destroyed) close();
    readers?.add(controller);
    try {
      controller.signal.throwIfAborted();
      const value = await work(controller.signal);
      controller.signal.throwIfAborted();
      return value;
    } finally {
      res.removeListener?.("close", close);
      readers?.delete(controller);
    }
  }

  async function findReadMeta(sessionId, signal) {
    let meta = metaForSessionId(sessionId);
    if (!meta) {
      // A session can appear just after a successful search. A direct lookup
      // for an unknown ID deliberately bypasses the typeahead freshness window.
      await requestIndex.ensure(signal, true);
      meta = metaForSessionId(sessionId);
    }
    return typeof meta?.file === "string" && meta.file ? meta : null;
  }

  // Only pass fields consumed by the parser, not the board's evidence/cache ledger.
  function parseInput(meta) {
    const { id, file, dir, sig, sigKey, title, parentSession, delegationDepth,
      createdAt, cwd, goalText, goalStatus } = meta;
    return { id, file, dir: dir || path.dirname(file), sig, sigKey, title, parentSession,
      delegationDepth, createdAt, cwd, goalText, goalStatus };
  }

  async function buildSessionResponse(sessionId, { after, limit }, signal) {
    const meta = await findReadMeta(sessionId, signal);
    if (!meta) return null;
    let page;
    try {
      page = await sessionReads.read({ kind: "page", meta: parseInput(meta), after, limit }, signal);
    } catch (error) {
      if (error?.code || signal.aborted) throw error;
      const msg = String(error?.message || error);
      if (/ENOENT/.test(msg)) return null;
      if (msg === "session-identity-mismatch") throw badRequest(t("日志与会话 ID 不一致，请检查日志是否放错目录后重试"));
      logWarn("[super-kanban] session read failed");
      throw badRequest("session-parse-failed");
    }
    const workspace = meta.workspaceId ? workspaceById(meta.workspaceId) : null;
    return { ok: true, session: { ...page.session, workspaceId: meta.workspaceId || null,
      ...(after == null && page.parsedSigKey && { reviewVersion: inboxVersion({ ...meta, sigKey: page.parsedSigKey }, page.session.lastActivityAt) }),
      workspaceTitle: meta.workspaceTitle || workspace?.title || null }, events: page.events };
  }

  function liveToolResponse(sessionId, callId) {
    const key = `${sessionId}\0${callId}`;
    const live = recentToolCalls.get(key);
    if (live === undefined) return null;
    rememberBounded(recentToolCalls, key, live, RECENT_TOOL_CALLS_LIMIT);
    return { ok: true, found: Boolean(live), toolCall: live };
  }

  async function diskToolResponse(sessionId, callId, signal) {
    const meta = await findReadMeta(sessionId, signal);
    let detail = null;
    if (meta) {
      try {
        detail = await sessionReads.read({ kind: "tool", meta: parseInput(meta), callId }, signal);
      } catch (error) {
        if (error?.code || signal.aborted) throw error;
        logWarn("[super-kanban] tool-call lookup failed");
      }
    }
    // A live correlation may have arrived while its on-disk fallback was queued.
    return liveToolResponse(sessionId, callId) || { ok: true, found: Boolean(detail), toolCall: detail };
  }

  async function buildSessionList(query, signal) {
    await requestIndex.ensure(signal);
    const { rows, total } = await selectSessionPage([...sessionsById.values()], query, signal);
    const liveness = rows.length ? await sessionReads.read({ kind: "live", rows: rows.map(
      ({ dir, file, hasOpenTurn, lastActivityAt }) => ({ dir, file, hasOpenTurn, lastActivityAt }),
    ) }, signal) : [];
    const ignored = exclusions.entries(state.ignoredSessions);
    const sessions = rows.map((meta, index) => ({
      id: meta.id, title: meta.title, workspaceTitle: meta.workspaceTitle, parentId: meta.parentSession,
      lastActivityAt: meta.lastActivityAt, isLive: liveness[index], lastTurnEnd: mapTurnEndKind(currentTurnEnd(meta)?.kind), ignored: ignored.has(meta.id),
    }));
    return { ok: true, sessions, total };
  }

  function buildExport() {
    if (standalone) return standaloneExport(state);
    const sessions = Object.entries(cache.sessions).map(([id, entry]) => ({
      id,
      title: entry?.meta?.title || null,
      workspaceTitle: entry?.meta?.workspaceTitle || null,
      lastActivityAt: entry?.meta?.lastActivityAt || null,
      eventCount: entry?.meta?.eventCount || 0,
      isLive: Boolean(entry?.meta?.isLive),
      aiAt: entry?.meta?.aiAt || null,
    }));
    return {
      ok: true,
      generatedAt: new Date().toISOString(),
      state: {
        version: state.version,
        tasks: state.tasks,
        projects: state.projects,
        ideas: state.ideas,
        localSources: state.localSources,
        externalImportExclusions: state.externalImportExclusions,
        settings: state.settings,
        usage: rolloverUsage(state.usage),
        ignoredSessions: state.ignoredSessions,
        suppressedSessions: state.suppressedSessions,
        deletedLog: state.deletedLog,
        recovery: state.recovery,
        workspaces: boardWorkspaces(),
        activity: state.activity,
        scan: state.scan,
        stats: computeStats(),
      },
      sessions,
    };
  }

  async function handle(req, res, options = {}) {
    const reported = localeFromRequest(req, options.url);
    // EventSource reconnects with its original URL, including any locale from an older client.
    if (reported && options.route !== "/events") reportedLanguage = reported;
    return runWithLanguage(reported || resolveBoardLanguage(), () => handleLocalized(req, res, options));
  }

  function dispatchCommand(op, payload, res) {
    const handler = ops[op];
    const plan = commandPlan(op, payload, standalone);
    switch (plan.mode) {
      case "apply": return withClientSignal(res, signal => localSources.applyPreview(payload, signal));
      case "session":
      case "cancellable": return withClientSignal(res, signal => handler(payload, signal),
        plan.mode === "session" ? sessionReadClients : null);
      case "bind": return withSessionRequest(res, signal => bindNativeSources(op, payload, signal));
      case "create": return withClientSignal(res, signal => createFromDraft(op, payload, signal),
        payload.sessionId ? sessionReadClients : null);
      case "direct": return handler(payload);
      case "commit": return commitState(() => handler(payload), plan.reason, plan.options);
      default: throw badRequest("unknown-command-mode");
    }
  }

  async function handleLocalized(req, res, { route = "/", url, method = "GET" } = {}) {
    if (stopped) {
      json(res, 503, { ok: false, error: "stopped", message: "service stopped" });
      return;
    }
    if (standalone && !standaloneRoute(method, route)) {
      req.resume?.();
      json(res, 403, { ok: false, error: "capability-unavailable", message: t("该请求不支持此操作") });
      return;
    }
    const fileOp = method === "POST" && (route === "/backup/preview" ? "backup.preview" : route === "/backup/restore" ? "backup.restore" : null);
    const packageOp = method === "POST" && ["/paired-sync", "/backup-schedule", "/package/export", "/package/preview", "/package/restore"].includes(route);
    let ownsBackup = Boolean(fileOp || packageOp || (route === "/backup" && method === "POST"));
    if (ownsBackup && backupFileInFlight) {
      req.resume?.();
      json(res, 409, { ok: false, error: "busy", message: t("正在处理另一个备份文件，请稍后重试。") });
      return;
    }
    if (ownsBackup) backupFileInFlight = true;
    try {
      if (packageOp) {
        if (route === "/backup-schedule") {
          if (!/^application\/json(?:\s*;|\s*$)/i.test(req.headers?.["content-type"] || "")) throw badRequest("invalid-content-type");
          const input = await readBody(req, { limit: 4096 });
          if (input?.op === "download") await backupSchedule.download(input.day, res);
          else if (input?.op === "agent" && standalone) json(res, 403, { ok: false, error: "capability-unavailable", message: t("该请求不支持此操作") });
          else if (input?.op === "agent") json(res, 200, { ok: true, data: describeBackupAgent(store.dir) });
          else json(res, 200, { ok: true, data: await backupSchedule.command(input) });
          return;
        }
        if (route === "/paired-sync") {
          if (!/^application\/json(?:\s*;|\s*$)/i.test(req.headers?.["content-type"] || "")) throw badRequest("invalid-content-type");
          const input = await readBody(req, { limit: 4 * 1024 ** 2 });
          if (input?.op === "tick") throw badRequest("invalid-command");
          json(res, 200, { ok: true, data: await pairedSync.command(input) });
          return;
        }
        const options = packageOptions;
        if (route === "/package/export") await sendBoardPackage(req, res, options);
        else json(res, 200, { ok: true, data: await receiveBoardPackage(req, route === "/package/restore", options) });
        return;
      }
      if (route === "/delivery-files" && method === "POST") {
        const files = await handleDeliveryFiles(req);
        json(res, 200, { ok: true, ...files });
        return;
      }
      if (route === "/brief-schedule" && (method === "GET" || method === "POST")) {
        if (method === "POST" && !/^application\/json(?:\s*;|\s*$)/i.test(req.headers?.["content-type"] || "")) {
          throw badRequest("invalid-content-type");
        }
        const data = method === "GET" ? briefSchedule.read(url?.searchParams?.get("summary") === "1")
          : briefSchedule.command(await readBody(req, { limit: 4096 }));
        json(res, 200, { ok: true, data });
        return;
      }
      if (route === "/ping" && method === "GET") {
        json(res, 200, {
          ok: true,
          plugin: "dsh-super-kanban",
          dshHome,
          version: 2,
          time: new Date().toISOString(),
        });
        return;
      }
      if (route === "/state" && method === "GET") {
        const snap = textProjection.snapshot?.() || textProjection;
        const casual = new Set(state.tasks.filter((task) => task.origin === "auto" && task.sessions?.length &&
          task.sessions.every(({ id }) => isCasualSession(cache.sessions[id]?.meta))).map((task) => task.id));
        const summary = url?.searchParams?.get("maintenance") === "summary";
        boardResponses[summary ? "summary" : "full"](req, res, {
          tasks: state.tasks,
          metadata: boardMetadata(snap, summary),
          casual,
          projection: snap,
          language: currentLanguage(),
          scanning: Boolean(scanPromise),
        });
        return;
      }
      if (route === "/maintenance/ignored-sessions" && method === "GET") {
        const params = url?.searchParams;
        json(res, 200, { ok: true, ...pageSessionExclusions(state.ignoredSessions,
          id => metaForSessionId(id)?.title, params?.get("q"), params?.get("page")) });
        return;
      }
      if (route === "/native-schedules" && method === "GET") {
        json(res, 200, await readNativeSchedules(ctx, url?.searchParams));
        return;
      }
      if (route === "/job-receipts" && method === "GET") {
        if (state.settings.jobReceipts !== true) {
          json(res, 403, { ok: false, error: "capability-unavailable", message: t("该请求不支持此操作") });
          return;
        }
        const params = url?.searchParams;
        const task = requireTask({ id: params?.get("id") });
        if (!task.createdAt || !task.updatedAt || task.createdAt !== params.get("createdAt") || task.updatedAt !== params.get("updatedAt"))
          throw conflict(t("任务已更新，请查看最新状态后再确认。"));
        json(res, 200, { ok: true, jobs: readJobReceipts(store.dir, task) });
        return;
      }
      if (route === "/sessions" && method === "GET") {
        const query = (url?.searchParams?.get("q") || "").slice(0, 100).trim().toLowerCase();
        json(res, 200, await withSessionRequest(res, (signal) => buildSessionList(query, signal)));
        return;
      }
      if (route === "/merge-candidates" && method === "GET") {
        const task = requireTask({ id: url?.searchParams?.get("id") });
        const candidates = state.tasks.filter((item) => item.id !== task.id && !item.archived &&
          (standalone ? (item.projectId ?? null) === (task.projectId ?? null) : task.workspaceId && item.workspaceId === task.workspaceId))
          .map((item) => ({ id: item.id, title: item.title, score: titleMergeScore(task.title, item.title) }))
          .filter((item) => item.score >= 0.62).sort((left, right) => right.score - left.score).slice(0, 5);
        json(res, 200, { ok: true, candidates: textProjection.tasks(candidates) });
        return;
      }
      if (route === "/ai/models" && method === "GET") {
        // Owner admission is enforced by the prefix handler in index.mjs. The
        // catalog is additive and never part of /state (4s polling stays small).
        const catalog = await getAiCatalog(url?.searchParams?.get("refresh") === "1");
        json(res, 200, { ok: true, ...catalog, default: catalog.catalogAvailable ? defaultModelSelection() : null });
        return;
      }
      if (route === "/chat" && method === "POST") {
        await quickChat.handle(req, res);
        return;
      }
      if ((route === "/command" || route === "/backup" || fileOp) && method === "POST") {
        if (!/^application\/json(?:\s*;|\s*$)/i.test(req.headers?.["content-type"] || "")) {
          json(res, 400, { ok: false, error: "invalid-input", message: "Content-Type must be application/json" });
          return;
        }
        const body = fileOp ? {
          op: fileOp,
          payload: { ...(await readBackupFile(req, BACKUP_FILE_LIMIT, standalone)),
            expectedSavedAt: req.headers?.["x-super-kanban-expected-saved-at"],
            backupHash: req.headers?.["x-super-kanban-backup-hash"],
          },
        } : await readBody(req, route === "/backup" && !standalone ? { limit: 16 * 1024 * 1024 } : undefined);
        if (stopped) throw Object.assign(new Error(t("服务已停止")), { code: "stopped" });
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          json(res, 400, { ok: false, error: "invalid-input", message: "command body must be a JSON object" });
          return;
        }
        const op = typeof body.op === "string" ? body.op : "";
        if (standalone && !standaloneCommand(op, body.payload, route)) {
          json(res, 403, { ok: false, error: "capability-unavailable", message: t("该请求不支持此操作") });
          return;
        }
        // hasOwn: ops inherits Object.prototype, so "constructor"/"toString"
        // must be rejected as unknown ops instead of being called.
        if (!Object.hasOwn(ops, op) || (route === "/backup" && !["backup.points", "backup.preview", "backup.restore"].includes(op))) {
          json(res, 400, { ok: false, error: "unknown-op", message: `unknown op: ${op}` });
          return;
        }
        if (!ownsBackup && (op.startsWith("backup.") || op === "board.reset")) {
          if (backupFileInFlight) {
            json(res, 409, { ok: false, error: "busy", message: t("正在处理另一个备份文件，请稍后重试。") });
            return;
          }
          ownsBackup = backupFileInFlight = true;
        }
        try {
          const payload = body.payload && typeof body.payload === "object" ? body.payload : {};
          const modelSettings = (scanModelAbort || explicitAiAbort) && ["settings.model", "settings.update"].includes(op) ? state.settings : null;
          const result = dispatchCommand(op, payload, res);
          // Preserve the synchronous edit + settle boundary for ordinary writes.
          let data = result instanceof Promise ? await result : result;
          const connKey = data?._key || payload;
          if (data && typeof data === "object" && Object.hasOwn(data, "_key")) {
            const { _key, ...publicData } = data;
            data = publicData;
          }
          if (modelSettings && ["aiEnabled", "aiProvider", "aiModel", "aiBudgetMode", "maxAiCallsPerScan", "dailyAiCallLimit"]
            .some((key) => modelSettings[key] !== state.settings[key])) scanModelAbort?.abort();
          if (modelSettings && ["aiEnabled", "aiProvider", "aiModel"]
            .some((key) => modelSettings[key] !== state.settings[key])) explicitAiAbort?.abort();
          localSources?.onCommandSettled(op, payload, connKey);
          if (op === "backup.restore") {
            recoveryEpoch = randomUUID();
            externalImport?.clear();
            transcriptReview.clear();
          }
          if (op === "backup.restore" || op === "board.reset") lastManualScan = null;
          if (op === "board.reset") {
            transcriptReview.clear();
            cache = createEmptyCache();
            sessionsById.clear();
            parentToChildren = new Map();
            persistCache();
            if (payload.rescan !== false) {
              const started = startScan("incremental", { manual: true });
              data = { ...data, rescanStarted: Boolean(started?.ok) };
            }
          }
          const projected = op.startsWith("task.") && data && typeof data === "object"
            ? data.task ? { ...data, task: textProjection.task(data.task) }
              : data.id && data.title ? textProjection.task(data) : data
            : data;
          json(res, 200, { ok: true, data: projected });
        } catch (error) {
          if (res.destroyed) return;
          if (error?.code === "session-read-busy" || error?.code === "session-read-unavailable") res.setHeader?.("Retry-After", "1");
          const status = classifyError(error);
          if (status >= 500) logWarn(`[super-kanban] command failed (HTTP ${status})`);
          json(res, status, {
            ok: false,
            error: isStorageFull(error) ? "storage-unavailable" : error?.code || "internal",
            message: isStorageFull(error) ? t("磁盘空间不足。请释放空间后重试，导入前请重新预览。")
              : error?.code === "storage-conflict" ? sharedMessage()
              : error?.code === "storage-busy" ? t("另一个实例正在保存，请稍后重试。")
              : error?.code === "cache-unavailable" ? t("会话缓存不可读或来自较新版本，扫描已暂停。任务仍可编辑；请检查缓存权限或使用兼容版本，然后重启 DSH。")
              : error?.code === "session-read-busy" ? t("会话读取队列已满，请稍后重试。")
              : error?.code === "session-read-unavailable" ? t("暂时无法读取会话，请稍后重试。")
              : status >= 500 ? t("服务内部错误，请稍后重试") : String(error?.message || error),
          });
        }
        return;
      }
      if (route === "/export" && method === "GET") {
        const { text, bytes } = encodeBackupFile(buildExport(), BACKUP_FILE_LIMIT, standalone);
        const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Length": String(bytes),
          "Content-Disposition": `attachment; filename="super-kanban-${stamp}.json"`,
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        });
        res.end(text);
        return;
      }
      if (route === "/events" && method === "GET") {
        handleSse(req, res);
        return;
      }
      if (route.startsWith("/session/") && route.endsWith("/tool-call") && route.length > "/session/".length + "/tool-call".length && method === "GET") {
        const encodedSessionId = route.slice("/session/".length, -"/tool-call".length);
        const sessionId = decodeId(encodedSessionId);
        const callId = String(url?.searchParams?.get("callId") || "").trim();
        if (!sessionId || !callId || callId.length > 200 || /[\u0000-\u001f\u007f]/.test(callId)) {
          json(res, 400, { ok: false, error: "invalid-input", message: "invalid session id or callId" });
          return;
        }
        const live = liveToolResponse(sessionId, callId);
        json(res, 200, live || await withSessionRequest(res, (signal) => diskToolResponse(sessionId, callId, signal)));
        return;
      }
      if (route.startsWith("/session/") && method === "GET") {
        // decodeId rejects malformed escapes and path separators: a session id is
        // an opaque lookup key, never a filesystem path.
        const sessionId = decodeId(route.slice("/session/".length));
        if (!sessionId) {
          json(res, 400, { ok: false, error: "invalid-input", message: "invalid session id" });
          return;
        }
        // Empty/absent params keep the documented defaults; only real numbers
        // are paging values (a non-numeric ?limit= must not disable the cap).
        const afterParam = url?.searchParams?.get("after");
        const limitParam = url?.searchParams?.get("limit");
        const afterRaw = afterParam === null || afterParam === "" ? Number.NaN : Number(afterParam);
        const limitRaw = limitParam === null || limitParam === "" ? Number.NaN : Number(limitParam);
        const payload = await withSessionRequest(res, (signal) => buildSessionResponse(sessionId, {
          after: Number.isFinite(afterRaw) ? afterRaw : null,
          limit: Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : 200,
        }, signal));
        if (!payload) {
          json(res, 404, { ok: false, error: "session-not-found", message: `session not found: ${sessionId}` });
          return;
        }
        json(res, 200, payload);
        return;
      }
      json(res, 404, { ok: false, error: "not-found", route });
    } catch (error) {
      if (res.destroyed) return;
      if (error?.code === "session-read-busy" || error?.code === "session-read-unavailable") res.setHeader?.("Retry-After", "1");
      const status = classifyError(error);
      logWarn(`[super-kanban] request failed (HTTP ${status})`);
      if (!res.headersSent) {
        try {
          json(res, status, {
            ok: false,
            error: isStorageFull(error) ? "storage-unavailable" : error?.code || "internal",
            message: isStorageFull(error) ? t("磁盘空间不足。请释放空间后重试，导入前请重新预览。")
              : error?.code === "storage-conflict" ? sharedMessage()
              : error?.code === "storage-busy" ? t("另一个实例正在保存，请稍后重试。")
              : error?.code === "session-read-busy" ? t("会话读取队列已满，请稍后重试。")
              : error?.code === "session-read-unavailable" ? t("暂时无法读取会话，请稍后重试。")
              : status >= 500 ? t("服务内部错误，请稍后重试") : String(error?.message || error),
          });
        } catch {
          /* socket already closed */
        }
      } else {
        try {
          res.end();
        } catch {
          /* response already gone */
        }
      }
    } finally {
      if (ownsBackup) backupFileInFlight = false;
    }
  }

  /* ------------------------------ lifecycle ------------------------ */

  function maybeAutoScan() {
    if (stopped || scanPromise || loaded.stateWriteBlocked || loaded.cacheWriteBlocked) return;
    if (aiBusy) {
      // Never queue a scan behind an explicit AI command: retry on a later tick
      // and log at most once a minute so a long re-judge cannot spam the host log.
      if (Date.now() - lastAiBusySkipLoggedAt > 60_000) {
        lastAiBusySkipLoggedAt = Date.now();
        logInfo("[super-kanban] auto scan skipped: an explicit AI task is running");
      }
      return;
    }
    if (!state.settings.autoScan) {
      turnScanSettledAt = 0;
      turnScanDeadline = 0;
      return;
    }
    const now = Date.now();
    const last = Math.max(lastGlobalScanFinishedAt ?? 0, Date.parse(state.settings.lastScanAt || "") || 0);
    const interval = (state.settings.scanIntervalSeconds || 120) * 1000;
    const turnDue = turnScanDeadline && now >= Math.min(turnScanSettledAt, turnScanDeadline) &&
      now - lastScanStartedAt >= TURN_SCAN_MIN_INTERVAL_MS;
    if (turnDue || now - last >= interval) startScan("incremental");
  }

  let started = false;
  function start() {
    if (started || stopped) return;
    started = true;
    briefSchedule.start();
    void backupSchedule.start();
    pairedSync.start();
    if (standalone) return;
    aiRoute.subscribeEvents();
    try {
      offSessionEvents = ctx?.on?.("session/event", (session, event) => {
        if (stopped || !event) return;
        const id = session?.id || session?.header?.id;
        // The native event can precede its matching on-disk append.
        for (const check of archiveChecks) if (check.sessionId === id) check.changed = true;
        if (event.type === "workspace-root/change" || event.type === "working-directory/change") {
          const modern = event.type === "workspace-root/change";
          if (id && (modern || !liveRoots.get(id)?.modern)) {
            rememberBounded(liveRoots, id, { modern, context: workspaceRootContext(event.data) }, RECENT_TOOL_CALLS_LIMIT);
          }
          return;
        }
        if (event.type === "tool/call") {
          const data = event.data && typeof event.data === "object" ? event.data : {};
          const callId = typeof data.callId === "string" ? data.callId.trim() : "";
          const name = typeof data.name === "string" ? data.name.trim() : "";
          if (id && callId && callId.length <= 200) {
            let args = "";
            if (typeof data.arguments === "string") args = data.arguments;
            else if (data.arguments && typeof data.arguments === "object" && !Array.isArray(data.arguments)) args = data.arguments;
            else if (data.arguments !== undefined) {
              try {
                args = JSON.stringify(data.arguments);
              } catch {
                args = "";
              }
            }
            rememberLiveToolCall(id, {
              callId,
              name,
              args,
              ...executionContext(session, id),
              seq: Number(event.seq) > 0 ? Number(event.seq) : null,
              time: Number(event.time) > 0 ? Number(event.time) : Date.now(),
            });
          }
          return;
        }
        if (event.type !== "turn/end") return;
        if (loaded.stateWriteBlocked) return;
        if (id && (exclusions.entries(state.ignoredSessions).has(id) || exclusions.entries(state.suppressedSessions).has(id))) return;
        const meta = id ? metaForSessionId(id) : null;
        const workspaceId = meta?.workspaceId;
        if (workspaceId && state.settings.excludeWorkspaces.includes(workspaceId)) return;
        // Classified sessions pin immediately, even with scans disabled. A cold
        // or pre-upgrade card must not walk the workspace or decode a log on DSH's event thread.
        if (id && !isSubordinate(meta)) {
          const task = primaryTaskForSession(id);
          if (task) {
            const turn = { sessionId: id, seq: positiveSeqOrNull(event.seq) || 0,
              at: Date.now(), kind: event.data?.reason?.kind };
            if (meta?.nativeIdentityRev === NATIVE_IDENTITY_REV && meta.delegatedRev === 1 && Number.isSafeInteger(meta.lastOwnerIntentSeq) && meta.hasUserMessages && !meta.parseError) pinTurn(task, turn);
            else observeColdTurn(task, turn);
          }
        }
        if (!state.settings.autoScan) return;
        const now = Date.now();
        turnScanSettledAt = now + TURN_SETTLE_MS;
        turnScanDeadline ||= now + TURN_SCAN_MAX_WAIT_MS;
      }, { global: true });
    } catch {
      /* Older or minimal hosts still use the interval scan. */
    }
    // First scan runs on a short delayed boot timer.
    startupTimer = setTimeout(() => {
      startupTimer = null;
      if (stopped || scanPromise || aiBusy || loaded.stateWriteBlocked || loaded.cacheWriteBlocked) return;
      if (state.settings.autoScan && lastGlobalScanFinishedAt === null) startScan("incremental");
    }, 3000);
    if (typeof startupTimer.unref === "function") startupTimer.unref();
    autoTimer = setInterval(() => { maybeAutoScan(); if (!scanPromise) void localSources.refreshNextSource(); }, 5000);
    if (typeof autoTimer.unref === "function") autoTimer.unref();
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    briefSchedule.stop();
    backupSchedule.stop();
    pairedSync.stop();
    for (const client of sessionReadClients) client.abort(Object.assign(new Error("stopped"), { code: "stopped" }));
    sessionReadClients.clear();
    coldTurns.clear();
    coldTurnAbort.abort();
    sessionReads?.stop();
    bindingReads?.stop();
    scanReads?.stop();
    localSources?.clearCaches();
    externalImport?.clear();
    transcriptReview.clear();
    scanCancel = true;
    scanAbort?.abort();
    scanModelAbort?.abort();
    explicitAiAbort?.abort();
    quickChat?.stop();
    if (startupTimer) clearTimeout(startupTimer);
    startupTimer = null;
    if (autoTimer) clearInterval(autoTimer);
    autoTimer = null;
    try {
      if (typeof offSessionEvents === "function") offSessionEvents();
    } catch {
      /* disposer is host code */
    }
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    aiRoute?.dispose();
    sseHub.closeAll();
    recentToolCalls.clear();
    liveRoots.clear();
    // Flush once before another host instance can open the store. Settle any
    // in-flight scan usage and reset an interrupted running flag cleanly.
    if (scanPromise) {
      const spent = readAnalyzerBudget();
      const deltaCalls = Math.max(0, state.scan.aiCalls - scanUsageRecorded.calls);
      const deltaAttempts = Math.max(0, spent.attempts - scanUsageRecorded.attempts);
      const deltaTokens = Math.max(0, spent.tokens - scanUsageRecorded.tokens);
      if (deltaCalls || deltaAttempts || deltaTokens) {
        recordUsage({ calls: deltaCalls, attempts: deltaAttempts, tokens: deltaTokens });
        scanUsageRecorded.calls += deltaCalls;
        scanUsageRecorded.attempts += deltaAttempts;
        scanUsageRecorded.tokens += deltaTokens;
      }
      if (state.scan.state === "running") {
        state.scan.state = "idle";
        state.scan.phase = null;
        state.scan.cancelling = false;
      }
    }
    // A read-only/idle Desktop must not advance disk revisions when it exits:
    // another open host would then reject its first real edit as a stale write.
    // Flush actual pending work or a load-time repair. Cache-only retries do
    // not need another state write, just the store's existing revision guard.
    const pendingState = scanPromise || aiBusy || queuedStateSave || storageFailed || stateRepairPending;
    const pendingCache = scanPromise || queuedStateSave || cacheWritePending;
    if (!loaded.stateWriteBlocked && (!pendingState || persistState()) && pendingCache) persistCache();
    logInfo("[super-kanban] host service stopped");
  }

  // Direct service consumers expect an active service; the plugin's idempotent
  // start hook then binds teardown to its host lifetime.
  start();

  return { handle, start, stop };
}

export { DEFAULT_SETTINGS, EVIDENCE_LIMIT };
