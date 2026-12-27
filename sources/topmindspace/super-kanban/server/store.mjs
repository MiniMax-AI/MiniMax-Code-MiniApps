import { t } from "./i18n.mjs";
/**
 * Super Kanban — persistence (v2).
 *
 * Two JSON documents under $DSH_HOME/storages/super-kanban/:
 *   state.json          board state: tasks, settings, usage, ignored sessions, scan
 *   sessions-cache.json per-session parse signatures + compact metadata
 *
 * Writes are atomic (tmp file + rename). Corrupt files are moved to backups/
 * and replaced with defaults instead of crashing the plugin.
 *
 * v2 adds: state.version=2, usage counters, AI budget settings, task-v2 fields
 * (keyFacts/subtasks/artifacts/goal/sessionContext) and tighter storage caps.
 * Loading a v1 state migrates it; a failed migration backs up and rebuilds.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { validDeliverySeries } from "./delivery-versions.mjs";
import { currentAcceptanceReceipt } from "./acceptance.mjs";
import { budgetStorageError, createAiBudgetLedger } from "./ai-budget-ledger.mjs";
import { nativeOwnershipConflict } from "./native-session-ownership.mjs";
import { normalizeRelations, validateRelationGraph } from "./task-relations.mjs";
import { clipText, validSessionId } from "./http.mjs";
import { validProjectMemories, normalizeProjects, normalizeTaskPlanning, NOTES_LIMIT, PROJECT_NAME_LIMIT } from "./projects.mjs";

import { normalizeRefs, normalizeConnections, normalizeSourceScanIssues, normalizeExternalExclusions, sourceKey, REF_LIMIT, SOURCE_IGNORE_LIMIT, validSourceId, localFileRecord, FILE_LIMIT } from "./source-records.mjs";

import { normalizeSessionExclusions } from "./session-exclusions.mjs";

export const STORE_VERSION = 2;
export const WORKSPACE_EXCLUSION_LIMIT = 100;
export const IDEA_LIMIT = 200;
export const IDEA_TEXT_LIMIT = 1000;
// A successful maximum-size delete fits alongside 50 older single-card entries.
export const TASK_BATCH_LIMIT = 200;
export const RECOVERY_LIMIT = TASK_BATCH_LIMIT + 50;

/** v2 storage caps (contract §E). */
export const EVIDENCE_LIMIT = 8;
export const KEYFACT_LIMIT = 6;
export const SUBTASK_LIMIT = 12;
export const MANUAL_SUBTASK_LIMIT = 100;
export const MAX_SESSIONS_PER_TASK = 12;
// An explicit checkbox change controls this item's completion, not its source or siblings.
export const isUserSubtask = item => item?.source === "manual" || item?.doneByUser === true;
export const ARTIFACT_LIMIT = 24;
export const HISTORY_LIMIT = 20;
export const EVIDENCE_QUOTE_LIMIT = 160;
export const KEYFACT_TEXT_LIMIT = 60;

/**
 * Persisted text limits — the single source of truth for host-side truncation.
 *
 * `task.create`, `task.update` and `truncateTask` (used on load and save) all
 * read these constants, so a value can never be clipped differently depending
 * on which code path wrote it. The board UI must use the same maxima:
 *   title ≤80, goal ≤280, acceptance criteria ≤600, tags ≤4×12, subtasks ≤12×60,
 *   issues ≤5×160, nextSteps ≤5×160, milestones ≤20×120,
 *   keyFacts ≤6×60, evidence ≤8 (text ≤200, quote ≤160), artifact name ≤80.
 */
export const TITLE_TEXT_LIMIT = 80;
export const GOAL_TEXT_LIMIT = 280;
export const ACCEPTANCE_TEXT_LIMIT = 600;
export const TAG_LIMIT = 4;
export const TAG_TEXT_LIMIT = 12;
export const SUBTASK_TEXT_LIMIT = 60;
export const ISSUE_LIMIT = 5;
export const ISSUE_TEXT_LIMIT = 160;
export const NEXTSTEP_LIMIT = 5;
export const NEXTSTEP_TEXT_LIMIT = 160;
export const MILESTONE_LIMIT = 20;
export const MILESTONE_TEXT_LIMIT = 120;
export const ARTIFACT_NAME_LIMIT = 80;
export const EVIDENCE_TEXT_LIMIT = 200;

/** Frozen snapshot of the persisted maxima (exported for docs/client parity). */
export const TEXT_LIMITS = Object.freeze({
  title: TITLE_TEXT_LIMIT,
  goal: GOAL_TEXT_LIMIT,
  acceptanceCriteria: ACCEPTANCE_TEXT_LIMIT,
  notes: NOTES_LIMIT,
  projectName: PROJECT_NAME_LIMIT,
  tags: TAG_LIMIT,
  tagText: TAG_TEXT_LIMIT,
  subtasks: SUBTASK_LIMIT,
  subtaskText: SUBTASK_TEXT_LIMIT,
  issues: ISSUE_LIMIT,
  issueText: ISSUE_TEXT_LIMIT,
  nextSteps: NEXTSTEP_LIMIT,
  nextStepText: NEXTSTEP_TEXT_LIMIT,
  milestones: MILESTONE_LIMIT,
  milestoneText: MILESTONE_TEXT_LIMIT,
  keyFacts: KEYFACT_LIMIT,
  keyFactText: KEYFACT_TEXT_LIMIT,
  evidence: EVIDENCE_LIMIT,
  evidenceText: EVIDENCE_TEXT_LIMIT,
  evidenceQuote: EVIDENCE_QUOTE_LIMIT,
  artifactName: ARTIFACT_NAME_LIMIT,
});

const BACKUP_KEEP = 10;
const SYNC_POINT_HOUR = 3_600_000;

/** Turn-end kinds a queued review notice may carry (mirrors the session parser). */
export const REVIEW_KINDS = new Set(["completed", "error", "interrupted", "aborted"]);
/** Sessions remembered for the "a new turn ended since the last scan" ledger. */
export const REVIEW_SEEN_LIMIT = 500;

/**
 * v3 AI model selection. Provider ids come from the DSH model catalog and model
 * ids may contain real-world characters (`alibaba/qwen-3-14b`,
 * `amazon.nova-2-lite-v1:0`), so the charsets are permissive; the empty string
 * means "follow the DSH default model".
 */
const AI_PROVIDER_RE = /^[A-Za-z0-9._:-]{0,100}$/;
const AI_MODEL_RE = /^[A-Za-z0-9._:/@-]{0,200}$/;

/** v3: fixed per-scan AI budget bounds (`maxAiCallsPerScan`; auto is daily-bounded). */
export const AI_CALLS_PER_SCAN_MIN = 5;
export const AI_CALLS_PER_SCAN_MAX = 150;

/**
 * A model route is either fully explicit (provider + model) or "follow the DSH
 * default" (both empty). Half-set input is normalized to "follow default" so
 * the board never carries a mixed state that cannot be resolved.
 *
 * @param {object} settings mutated in place.
 * @returns {object} the same settings object.
 */
export function normalizeAiRoutePair(settings) {
  if (!settings || typeof settings !== "object") return settings;
  const provider = typeof settings.aiProvider === "string" ? settings.aiProvider.trim() : "";
  const model = typeof settings.aiModel === "string" ? settings.aiModel.trim() : "";
  if (Boolean(provider) !== Boolean(model)) {
    settings.aiProvider = "";
    settings.aiModel = "";
  } else {
    settings.aiProvider = provider;
    settings.aiModel = model;
  }
  return settings;
}

export const DEFAULT_SETTINGS = {
  autoScan: true,
  scanIntervalSeconds: 120,
  aiEnabled: false,
  /**
   * @deprecated v0.5 — the model is resolved from the DSH native LLM service
   * (`settings.aiProvider/aiModel` or the DSH default). Kept only so old states
   * and third-party clients keep loading; it is normalized but never used for
   * analysis.
   */
  model: "deepseek-flash",
  initialDays: 7,
  maxTasksPerSession: 3,
  excludeWorkspaces: [],
  lastScanAt: null,
  // v2 AI budget
  maxAiCallsPerScan: 40,
  dailyAiCallLimit: 150,
  // v3 model selection: "" = follow the DSH default model; set together.
  aiProvider: "",
  aiModel: "",
  /** "auto" = min(due sessions, daily remaining); "fixed" = maxAiCallsPerScan. */
  aiBudgetMode: "auto",
};

/**
 * The user's local calendar day as `YYYY-MM-DD`.
 * The AI daily budget and the "今日" counters must follow the user's day, not
 * the UTC day (they disagree near midnight for every non-UTC timezone).
 */
export function todayKey(now = Date.now()) {
  const date = new Date(now);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function emptyUsage() {
  return {
    date: todayKey(),
    calls: 0,
    budgetUsed: 0,
    attempts: 0,
    tokens: 0,
    lastScan: { calls: 0, tokens: 0, durationMs: 0, digestBytesAvg: 0 },
  };
}

/** Roll the daily counters over at the user's local midnight. */
export function rolloverUsage(usage, now = Date.now()) {
  const date = todayKey(now);
  const base = usage?.date === date ? usage : {};
  const calls = Math.max(0, Number(base.calls) || 0);
  // An older board (including a placeholder zero) has no independently
  // established dispatch counter. Seed that floor from successes once. After
  // migration, a success settled today may have reserved its unit yesterday.
  const dispatchCounter = base.budgetBasis === "dispatch" &&
    Number.isSafeInteger(base.budgetUsed) && base.budgetUsed >= 0;
  return {
    date,
    budgetBasis: "dispatch",
    calls,
    budgetUsed: dispatchCounter ? base.budgetUsed : Math.max(calls, Number(base.budgetUsed) || 0),
    attempts: Math.max(calls, Number(base.attempts) || 0),
    tokens: Math.max(0, Number(base.tokens) || 0),
    lastScan: {
      calls: Math.max(0, Number(base.lastScan?.calls) || 0),
      tokens: Math.max(0, Number(base.lastScan?.tokens) || 0),
      durationMs: Math.max(0, Number(base.lastScan?.durationMs) || 0),
      digestBytesAvg: Math.max(0, Number(base.lastScan?.digestBytesAvg) || 0),
    },
  };
}

export function emptyScanState() {
  return {
    state: "idle",
    phase: null,
    mode: null,
    first: false,
    manual: false,
    trigger: null,
    retryOf: null,
    resultKind: null,
    workspaceId: null,
    workspaceTitle: null,
    startedAt: null,
    finishedAt: null,
    processed: 0,
    total: 0,
    historicalSkipped: 0,
    conversationSkipped: 0,
    sessionReadFailures: 0,
    applyFailures: 0,
    applyTotal: 0,
    applyProcessed: 0,
    cancelling: false,
    cancelled: false,
    discoveryIncomplete: false,
    externalSourceIssues: [],
    newTasks: 0,
    updatedTasks: 0,
    aiCalls: 0,
    tokens: 0,
    // v3 additive observability fields (old clients ignore them).
    aiDue: 0,
    aiBudget: 0,
    aiBudgetUsed: 0,
    aiDailyUsed: 0,
    aiDailyLimit: 0,
    aiAttempts: 0,
    aiPending: 0,
    aiFailures: 0,
    aiFallbackReason: null,
    aiDeferredReason: null, // null | "budget" | "time" | "daily" | "settings"
    message: t("等待首次扫描"),
    error: null,
  };
}

function normalizeScanState(raw) {
  const workspaceId = typeof raw.workspaceId === "string" && raw.workspaceId.length <= 220 ? raw.workspaceId : null;
  return { ...emptyScanState(), ...raw, manual: raw.manual === true, workspaceId,
    trigger: raw.trigger === (raw.manual === true ? "manual" : "automatic") ? raw.trigger : null,
    aiFailures: Number.isSafeInteger(raw.aiFailures) && raw.aiFailures >= 0 ? raw.aiFailures : 0,
    aiFallbackReason: ["llm-unavailable", "no-default-model", "provider-unavailable", "credential", "sign-in", "quota"]
      .includes(raw.aiFallbackReason) ? raw.aiFallbackReason : null,
    externalSourceIssues: normalizeSourceScanIssues(raw.externalSourceIssues),
    workspaceTitle: workspaceId && typeof raw.workspaceTitle === "string" ? raw.workspaceTitle.slice(0, 220) : null };
}

export function createEmptyState() {
  return {
    version: STORE_VERSION,
    savedAt: new Date().toISOString(),
    tasks: [],
    ideas: [],
    projects: [],
    localSources: [],
    externalImportExclusions: [], // deleted/unlinked external sessions remain available for explicit manual linking
    settings: { ...DEFAULT_SETTINGS },
    usage: emptyUsage(),
    ignoredSessions: [],
    suppressedSessions: [], // sessions whose auto task was deleted by the user
    reviewSeen: {}, // sessionId → last turn-end seq already surfaced as a review card
    // sessionId → dismissal time (ms): a provisional (seq 0) review was dismissed.
    // The settle scan records the real seq without re-queuing that turn; a later
    // turn that ended after the dismissal still pins.
    reviewDeferred: {},
    deletedLog: [], // last N deleted task tombstones (traceability)
    recovery: [],
    workspaces: [],
    activity: [],
    scan: emptyScanState(),
    scanHistory: [],
  };
}

export function createEmptyCache() {
  return { version: STORE_VERSION, updatedAt: null, sessions: Object.create(null) };
}

/** Stable auto-task id: seeded by the primary session so rescans keep the id. */
export function stableTaskId(seed, index = 0) {
  const digest = crypto.createHash("sha1").update(`${seed}#${index}`).digest("hex");
  return `t_${digest.slice(0, 8)}`;
}

let manualCounter = 0;
export function newManualTaskId(title) {
  manualCounter = (manualCounter + 1) % 1000000;
  const digest = crypto.createHash("sha1").update(`manual:${Date.now()}:${manualCounter}:${crypto.randomUUID()}:${title}`).digest("hex");
  return `t_${digest.slice(0, 16)}`;
}

export function shortId(prefix, seed) {
  const digest = crypto.createHash("sha1").update(String(seed)).digest("hex");
  return `${prefix}_${digest.slice(0, 8)}`;
}

export function pushHistory(task, entry, limit = HISTORY_LIMIT) {
  if (!task || !entry) return;
  task.history = Array.isArray(task.history) ? task.history : [];
  task.history.push({ at: new Date().toISOString(), by: "ai", ...entry });
  if (task.history.length > limit) task.history = task.history.slice(-limit);
}

export function markUserEdited(task) {
  if (task?.origin === "auto") task.origin = "auto+edited";
}

// Keep ownership and activity identical for local edits and confirmed portable
// changes. A sync must never manufacture an acceptance or clear a host review.
export function recordManualChange(task, entry, duplicate = false) {
  markUserEdited(task);
  if (entry.kind === "status") task.lockedFields = [...new Set([...(task.lockedFields || []), "status"])];
  if (!duplicate) pushHistory(task, { ...entry, by: "user" });
}

/** Positive integer sequence number, or null when absent/invalid (never 0). */
export function positiveSeqOrNull(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : null;
}

/**
 * A queued "this turn ended, approve it" notice pinned to the floating entry.
 * Only the last turn matters, so a task carries at most one. Invalid records are
 * dropped instead of being partly persisted.
 */
export function normalizeTaskReview(value) {
  if (!isRecord(value)) return null;
  const sessionId = typeof value.sessionId === "string" ? value.sessionId.trim().slice(0, 200) : "";
  const at = Number(value.at);
  if (!sessionId || !Number.isFinite(at) || at <= 0) return null;
  return {
    at: Math.floor(at),
    sessionId,
    seq: positiveSeqOrNull(value.seq) || 0,
    kind: REVIEW_KINDS.has(value.kind) ? value.kind : "completed",
  };
}

/** Bounded ledger of the last turn-end seq already considered per session. */
export function normalizeReviewSeen(value) {
  const result = Object.create(null);
  if (!isRecord(value)) return result;
  // Keep the newest entries: the service deletes the oldest ones first.
  const entries = Object.entries(value);
  for (const [id, seq] of entries.slice(Math.max(0, entries.length - REVIEW_SEEN_LIMIT))) {
    if (typeof id !== "string" || !id || id.length > 200) continue;
    const number = Number(seq);
    if (Number.isFinite(number) && number > 0) result[id] = Math.floor(number);
  }
  return result;
}

/** Bounded map of sessions whose provisional review was dismissed, to a timestamp. */
export function normalizeReviewDeferred(value) {
  const result = Object.create(null);
  if (!isRecord(value)) return result;
  const entries = Object.entries(value);
  for (const [id, flag] of entries.slice(Math.max(0, entries.length - REVIEW_SEEN_LIMIT))) {
    if (typeof id !== "string" || !id || id.length > 200) continue;
    const number = Number(flag);
    if (Number.isFinite(number) && number > 0) result[id] = Math.floor(number);
  }
  return result;
}

/** Sanitize one issue entry (objects from the analyzer, strings via the API). */
export function normalizeIssueRecord(item) {
  if (typeof item === "string") {
    const text = clipText(item, ISSUE_TEXT_LIMIT);
    return text ? { text, severity: "medium", sessionId: null, seq: null } : null;
  }
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  const text = clipText(typeof item.text === "string" ? item.text : "", ISSUE_TEXT_LIMIT);
  if (!text) return null;
  const record = {
    text,
    severity: ["high", "medium", "low"].includes(item.severity) ? item.severity : "medium",
    sessionId: typeof item.sessionId === "string" ? item.sessionId : null,
    seq: positiveSeqOrNull(item.seq),
  };
  if (typeof item.id === "string" && item.id) record.id = item.id;
  if (item.source === "manual") record.source = "manual";
  return record;
}

/** Sanitize one milestone entry (v1 field still surfaced by the client). */
export function normalizeMilestoneRecord(item) {
  if (typeof item === "string") {
    const text = clipText(item, MILESTONE_TEXT_LIMIT);
    return text ? { text, done: false, sessionId: null, seq: null } : null;
  }
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  const text = clipText(typeof item.text === "string" ? item.text : "", MILESTONE_TEXT_LIMIT);
  if (!text) return null;
  const record = {
    text,
    done: item.done === true,
    sessionId: typeof item.sessionId === "string" ? item.sessionId : null,
    seq: positiveSeqOrNull(item.seq),
  };
  if (typeof item.id === "string" && item.id) record.id = item.id;
  return record;
}

// A shared checklist label has one visible item plus at most one lightweight
// record for each other linked session. Never retain arbitrary backup fields.
export function boundedTodoAttribution(item) {
  if (item.source !== "todo" || isUserSubtask(item)) return {};
  const raw = item.otherTodoSources;
  if (!raw && !item.todoSourcesIncomplete) return {};
  const refs = [];
  let incomplete = item.todoSourcesIncomplete === true || (raw != null &&
    (!Array.isArray(raw) || raw.length >= MAX_SESSIONS_PER_TASK));
  for (const ref of (Array.isArray(raw) ? raw.slice(0, MAX_SESSIONS_PER_TASK - 1) : [])) {
    if (!ref || typeof ref.id !== "string" || !ref.id || ref.id.length > 200 ||
        (ref.sessionId != null && (typeof ref.sessionId !== "string" || !ref.sessionId || ref.sessionId.length > 200))) {
      incomplete = true; continue;
    }
    refs.push({ id: ref.id, seq: positiveSeqOrNull(ref.seq), done: ref.done === true,
      ...(ref.sessionId ? { sessionId: ref.sessionId } : {}) });
  }
  return { ...(refs.length ? { otherTodoSources: refs } : {}), ...(incomplete ? { todoSourcesIncomplete: true } : {}) };
}

/** Keep task payloads bounded before persisting/serving them (v2 caps). */
export function truncateTask(task, projectIds) {
  if (!task) return task;
  normalizeTaskPlanning(task, projectIds);
  if (!["manual","local-tool","rules","llm"].includes(task.creationSource)) delete task.creationSource;
  if (task.creationSource !== "local-tool" || task.creationTrigger !== "manual") delete task.creationTrigger;
  if (typeof task.createIntent !== "string" || !/^[0-9a-f]{64}$/.test(task.createIntent)) delete task.createIntent;
  if (task.localFiles) task.localFiles = Array.isArray(task.localFiles) ? task.localFiles.map(localFileRecord).filter(Boolean).slice(0, FILE_LIMIT) : [];
  if (task.externalRefs) task.externalRefs = normalizeRefs(task.externalRefs).slice(0, REF_LIMIT);
  const firstRef = task.externalRefs?.[0];
  if (task.creationSource !== "local-tool" || firstRef?.titleFallback !== true || task.sourceTitleKey !== sourceKey(firstRef)) {
    delete task.sourceTitleKey;
  }
  if (Array.isArray(task.evidence)) {
    const valid = task.evidence.filter((item) => item && typeof item === "object");
    const head = Math.min(2, Math.max(0, EVIDENCE_LIMIT - 2));
    const bounded = valid.length <= EVIDENCE_LIMIT
      ? valid
      : [...valid.slice(0, head), ...valid.slice(-(EVIDENCE_LIMIT - head))];
    task.evidence = bounded.map((item) => ({
      ...item,
      text: clipText(item.text, EVIDENCE_TEXT_LIMIT),
      quote: clipText(item.quote, EVIDENCE_QUOTE_LIMIT),
    }));
  } else {
    task.evidence = [];
  }
  if (Array.isArray(task.keyFacts)) {
    task.keyFacts = task.keyFacts
      .filter((item) => item && typeof item === "object")
      .slice(0, KEYFACT_LIMIT)
      .map((item) => ({ ...item, text: clipText(item.text, KEYFACT_TEXT_LIMIT) }));
  } else {
    task.keyFacts = [];
  }
  if (Array.isArray(task.subtasks)) {
    const items = task.subtasks.filter((item) => item && typeof item === "object");
    task.subtasks = [
      ...items.filter(isUserSubtask).slice(0, MANUAL_SUBTASK_LIMIT),
      ...items.filter((item) => !isUserSubtask(item)).slice(0, SUBTASK_LIMIT),
    ]
      .map((item) => {
        const { otherTodoSources, todoSourcesIncomplete, ...row } = item;
        return { ...row, text: clipText(item.text, SUBTASK_TEXT_LIMIT),
          ...(otherTodoSources != null || todoSourcesIncomplete ? boundedTodoAttribution(item) : {}) };
      });
  } else {
    task.subtasks = [];
  }
  if (Object.hasOwn(task, "deliverySeries") && !validDeliverySeries(task.deliverySeries)) delete task.deliverySeries;
  if (Array.isArray(task.artifacts)) {
    task.artifacts = task.artifacts
      .filter((item) => item && typeof item === "object")
      .slice(0, ARTIFACT_LIMIT)
      .map((item) => ({ ...item, name: clipText(item.name, ARTIFACT_NAME_LIMIT) }));
  } else {
    task.artifacts = [];
  }
  // Migrate a real legacy acceptance before its limited history rolls off.
  // Ordinary status edits, revisions to criteria and reopenings invalidate it.
  const accepted = currentAcceptanceReceipt(task);
  if (accepted?.at) task.acceptedAt = accepted.at;
  else delete task.acceptedAt;
  task.history = Array.isArray(task.history) ? task.history.filter(isRecord).slice(-HISTORY_LIMIT).map(entry => {
    if (!Object.hasOwn(entry,"engine") || (entry.by === "ai" && ["rules","llm"].includes(entry.engine))) return entry;
    const {engine, ...rest} = entry;
    return rest;
  }) : [];
  if (!Array.isArray(task.lockedFields)) task.lockedFields = [];
  if (Array.isArray(task.tags)) {
    task.tags = task.tags
      .filter((tag) => typeof tag === "string")
      .slice(0, TAG_LIMIT)
      .map((tag) => clipText(tag, TAG_TEXT_LIMIT));
  } else {
    task.tags = [];
  }
  if (Array.isArray(task.issues)) {
    // Filter invalid entries before applying the cap, so junk cannot push real
    // entries out of the persisted list.
    task.issues = task.issues.map(normalizeIssueRecord).filter(Boolean).slice(0, ISSUE_LIMIT);
  } else {
    task.issues = [];
  }
  if (Array.isArray(task.nextSteps)) {
    task.nextSteps = task.nextSteps
      .map((step) => clipText(typeof step === "string" ? step : step?.text, NEXTSTEP_TEXT_LIMIT))
      .filter(Boolean)
      .slice(0, NEXTSTEP_LIMIT);
  } else {
    task.nextSteps = [];
  }
  if (Array.isArray(task.milestones)) {
    task.milestones = task.milestones.map(normalizeMilestoneRecord).filter(Boolean).slice(0, MILESTONE_LIMIT);
  } else {
    task.milestones = [];
  }
  task.sessions = Array.isArray(task.sessions)
    ? task.sessions.filter((session) => isRecord(session) && typeof session.id === "string" && session.id)
    : [];
  task.relations = normalizeRelations(task.relations, task.id);
  task.resolvedIssues = Array.isArray(task.resolvedIssues) ? task.resolvedIssues.filter((item) => typeof item === "string").slice(-50) : [];
  if (typeof task.title === "string") task.title = clipText(task.title, TITLE_TEXT_LIMIT);
  task.acceptanceCriteria = clipText(typeof task.acceptanceCriteria === "string" ? task.acceptanceCriteria.trim() : "", ACCEPTANCE_TEXT_LIMIT);
  if (isRecord(task.goal)) {
    task.goal.text = clipText(task.goal.text, GOAL_TEXT_LIMIT);
    if (!["active", "done", "none"].includes(task.goal.status)) task.goal.status = task.goal.text ? "active" : "none";
    if (!["session", "task"].includes(task.goal.source)) task.goal.source = "task";
  } else {
    const text = typeof task.goal === "string" ? task.goal : "";
    task.goal = { text: clipText(text, GOAL_TEXT_LIMIT), status: text ? "active" : "none", source: "task" };
  }
  if (!isRecord(task.sessionContext) || (task.primarySessionId && task.sessionContext.sessionId &&
      task.primarySessionId !== task.sessionContext.sessionId)) task.sessionContext = null;
  task.review = normalizeTaskReview(task.review);
  if (task.maintenanceRetained === true) task.maintenanceRetained = true;
  else delete task.maintenanceRetained;
  return task;
}

/* ------------------------------------------------------------------ */
/* v1 → v2 migration                                                   */
/* ------------------------------------------------------------------ */

function migrateTaskV1V2(task) {
  if (!task || typeof task !== "object") return task;
  const sessions = Array.isArray(task.sessions) ? task.sessions : [];
  const firstSession = sessions[0] || null;
  const evidence = (Array.isArray(task.evidence) ? task.evidence : []).slice(0, EVIDENCE_LIMIT).map((item) => ({
    ...item,
    quote: clipText(item?.quote || item?.text, EVIDENCE_QUOTE_LIMIT),
  }));
  const keyFacts = evidence.slice(0, 3).map((item, index) => ({
    id: shortId("k", `mig:${task.id}:${index}`),
    text: clipText(item?.text || item?.quote, KEYFACT_TEXT_LIMIT),
    kind: item?.kind === "error" ? "issue" : item?.kind === "deliverable" || item?.kind === "artifact" ? "artifact" : "status",
    sessionId: item?.sessionId || firstSession?.id || null,
    seq: Number(item?.seq) || 0,
  }));
  const subtasks = (Array.isArray(task.milestones) ? task.milestones : []).slice(0, SUBTASK_LIMIT).map((milestone, index) => ({
    id: shortId("s", `mig:${task.id}:${index}`),
    text: clipText(milestone?.text, SUBTASK_TEXT_LIMIT),
    done: milestone?.done === true,
    source: "manual",
    seq: Number(milestone?.seq) || 0,
  }));
  const goalText = clipText(typeof task.goal === "string" ? task.goal : task.goal?.text || "", GOAL_TEXT_LIMIT);
  return {
    ...task,
    title: clipText(task.title, TITLE_TEXT_LIMIT),
    goal: {
      text: goalText,
      status: goalText ? (task.status === "done" ? "done" : "active") : "none",
      source: "task",
    },
    keyFacts,
    subtasks,
    artifacts: [],
    sessionContext: firstSession
      ? {
          sessionId: firstSession.id,
          title: firstSession.title || "",
          isLive: false,
          turnCount: 0,
          lastTurnEnd: null,
          lastActivityAt: Number(task.lastActivityAt) || 0,
          todoTotal: 0,
          todoDone: 0,
        }
      : null,
    evidence,
    history: (Array.isArray(task.history) ? task.history : []).slice(-HISTORY_LIMIT),
    lockedFields: Array.isArray(task.lockedFields) ? task.lockedFields : [],
  };
}

/** True for JSON objects (arrays/null excluded). */
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Recovery and portable backups must agree on which task snapshots can be read. */
export function canRecoverTask(task) {
  return isRecord(task) && typeof task.id === "string" && Boolean(task.id) &&
    typeof task.title === "string" && Boolean(task.title.trim());
}

const batchIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
function recoveryBatchId(entry) {
  return entry?.kind === "delete" && typeof entry.batchId === "string" && batchIdPattern.test(entry.batchId)
    ? entry.batchId : null;
}

// Batch members are appended together in one transaction. Keep a chronological
// suffix but never cut through such a group. Legacy entries and merges age out
// individually. A partial manual restore leaves the remaining members together.
function retainRecovery(entries) {
  let start = entries.length - RECOVERY_LIMIT;
  if (start <= 0) return entries;
  const previous = recoveryBatchId(entries[start - 1]);
  if (previous) while (start < entries.length && recoveryBatchId(entries[start]) === previous) start++;
  return entries.slice(start);
}

function normalizeIdeas(value) {
  const ideas = [];
  const ids = new Set();
  if (!Array.isArray(value)) return ideas;
  for (const item of value) {
    if (!isRecord(item) || typeof item.id !== "string" || !item.id || item.id.length > 200 || ids.has(item.id) ||
        typeof item.text !== "string" || !item.text.trim() || item.text.length > IDEA_TEXT_LIMIT ||
        typeof item.pinned !== "boolean" || typeof item.done !== "boolean" ||
        typeof item.createdAt !== "string" || !Number.isFinite(Date.parse(item.createdAt)) ||
        typeof item.updatedAt !== "string" || !Number.isFinite(Date.parse(item.updatedAt))) continue;
    const { id, text, pinned, done, createdAt, updatedAt } = item;
    ids.add(id);
    ideas.push({ id, text: text.trim(), pinned, done, createdAt, updatedAt,
      ...(typeof item.createIntent === "string" && /^[0-9a-f]{64}$/.test(item.createIntent) ? { createIntent: item.createIntent } : {}) });
    if (ideas.length >= IDEA_LIMIT) break;
  }
  return ideas;
}

/** Task records from untrusted JSON; non-objects are dropped, not crashed on. */
function taskList(value) {
  return (Array.isArray(value) ? value : []).filter(isRecord);
}

/** String list from untrusted JSON (ids are opaque strings). */
function stringList(value) {
  return (Array.isArray(value) ? value : []).filter((item) => typeof item === "string");
}

function migrateStateV1V2(raw) {
  const state = createEmptyState();
  state.tasks = taskList(raw.tasks).map((task) => truncateTask(migrateTaskV1V2(task)));
  if (isRecord(raw.settings)) {
    state.settings = normalizeAiRoutePair({
      ...DEFAULT_SETTINGS,
      ...normalizeSettingsPatch(raw.settings),
      lastScanAt: raw.settings.lastScanAt || null,
    });
  }
  if (Array.isArray(raw.ignoredSessions)) state.ignoredSessions = normalizeSessionExclusions(raw.ignoredSessions);
  if (Array.isArray(raw.suppressedSessions)) state.suppressedSessions = normalizeSessionExclusions(raw.suppressedSessions);
  if (Array.isArray(raw.deletedLog)) state.deletedLog = raw.deletedLog.filter(isRecord);
  if (Array.isArray(raw.workspaces)) state.workspaces = raw.workspaces.filter(isRecord);
  if (Array.isArray(raw.activity)) state.activity = raw.activity.filter(isRecord);
  if (isRecord(raw.scan)) state.scan = normalizeScanState(raw.scan);
  state.usage = rolloverUsage(raw.usage);
  return state;
}

/** Coerce arbitrary settings patches into the contract shape + valid ranges. */
export function normalizeSettingsPatch(patch) {
  const result = {};
  if (!patch || typeof patch !== "object") return result;
  const hasNumber = (value) => (typeof value === "number" || (typeof value === "string" && value.trim())) &&
    Number.isFinite(Number(value));
  if (typeof patch.autoScan === "boolean") result.autoScan = patch.autoScan;
  if (typeof patch.jobReceipts === "boolean") result.jobReceipts = patch.jobReceipts;
  if (hasNumber(patch.scanIntervalSeconds)) {
    result.scanIntervalSeconds = Math.min(3600, Math.max(30, Math.round(Number(patch.scanIntervalSeconds))));
  }
  if (typeof patch.aiEnabled === "boolean") result.aiEnabled = patch.aiEnabled;
  if (typeof patch.model === "string" && /^[A-Za-z0-9._-]{1,64}$/.test(patch.model.trim())) {
    result.model = patch.model.trim();
  }
  if (hasNumber(patch.initialDays)) {
    result.initialDays = Math.min(365, Math.max(1, Math.round(Number(patch.initialDays))));
  }
  if (hasNumber(patch.maxTasksPerSession)) {
    result.maxTasksPerSession = Math.min(10, Math.max(1, Math.round(Number(patch.maxTasksPerSession))));
  }
  if (Array.isArray(patch.excludeWorkspaces)) {
    result.excludeWorkspaces = [...new Set(patch.excludeWorkspaces.filter((id) => typeof id === "string"))].slice(0, WORKSPACE_EXCLUSION_LIMIT);
  }
  if (hasNumber(patch.maxAiCallsPerScan)) {
    result.maxAiCallsPerScan = Math.min(
      AI_CALLS_PER_SCAN_MAX,
      Math.max(AI_CALLS_PER_SCAN_MIN, Math.round(Number(patch.maxAiCallsPerScan))),
    );
  }
  if (typeof patch.aiProvider === "string") {
    const value = patch.aiProvider.trim();
    if (AI_PROVIDER_RE.test(value)) result.aiProvider = value;
  }
  if (typeof patch.aiModel === "string") {
    const value = patch.aiModel.trim();
    if (AI_MODEL_RE.test(value)) result.aiModel = value;
  }
  if (patch.aiBudgetMode === "auto" || patch.aiBudgetMode === "fixed") {
    result.aiBudgetMode = patch.aiBudgetMode;
  }
  if (hasNumber(patch.dailyAiCallLimit)) {
    result.dailyAiCallLimit = Math.min(500, Math.max(10, Math.round(Number(patch.dailyAiCallLimit))));
  }
  return result;
}

export function createStore({ dshHome, dataDir, logger } = {}) {
  const standalone = dataDir !== undefined;
  if (standalone && (dshHome !== undefined || typeof dataDir !== "string" || !path.isAbsolute(dataDir))) {
    throw new TypeError("invalid-standalone-storage");
  }
  if (!standalone && !dshHome) throw new Error("createStore requires dshHome");
  const dir = path.join(standalone ? dataDir : path.join(dshHome, "storages"), "super-kanban");
  const backupsDir = path.join(dir, "backups");
  const stateFile = path.join(dir, "state.json");
  const cacheFile = path.join(dir, "sessions-cache.json");
  const budgetFile = path.join(dir, "ai-budget.json");
  const budgetLedger = standalone ? null : createAiBudgetLedger({ file: budgetFile, write: record => writeJson(budgetFile, record, true) });
  const log = logger || console;
  let stateWriteBlocked = false;
  let cacheWriteBlocked = false;
  let stateConflict = false, cacheConflict = false;
  const stamps = new Map();
  const lockFile = path.join(dir, "write-lock.sqlite");
  function assertPrivateDirs() {
    // DSH owns its home and may relocate it. The board, backup folder and
    // Mini App storage grant themselves must always be real directories.
    for (const folder of standalone ? [dataDir, dir, backupsDir] : [dir, backupsDir]) {
      const stat = fs.lstatSync(folder, { throwIfNoEntry: false });
      if (stat && !stat.isDirectory()) throw new Error(standalone ? "invalid-standalone-storage" : "invalid-board-storage");
    }
  }
  assertPrivateDirs();
  // Every supported runtime includes node:sqlite. The empty DB supplies an
  // OS-released mutex, not a data store. No PID file to steal or clear after a crash.
  function writeLease(work, recovery) {
    ensureDirs();
    try { fs.closeSync(fs.openSync(lockFile, "wx", 0o600)); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
    const lockStat = fs.lstatSync(lockFile);
    if (!lockStat.isFile() || lockStat.nlink !== 1) throw new Error("invalid-board-write-lock");
    {
      // SQLite can open existing sidecars on its own, even for a write lease.
      for (const suffix of ["-journal", "-wal", "-shm"]) {
        const stat = fs.lstatSync(lockFile + suffix, { throwIfNoEntry: false });
        if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error("invalid-board-write-lock");
      }
    }
    const Sqlite = process.getBuiltinModule("node:sqlite")?.DatabaseSync;
    if (typeof Sqlite !== "function") throw new Error("board-write-lock-unavailable");
    const lock = new Sqlite(lockFile);
    try {
      try { lock.exec("PRAGMA busy_timeout=40; BEGIN IMMEDIATE"); }
      catch (error) {
        if (error.errcode === 5 || error.errcode === 6) throw Object.assign(new Error("board-writer-busy"), { code: "storage-busy" });
        throw error;
      }
      return work();
    } finally {
      // Only failed large imports may defer release, until their precise
      // compensation finishes. Ordinary callbacks (including relay setup)
      // always lose their lease on return, even when they return a Promise.
      if (recovery?.pending) {
        const close = () => lock.close();
        recovery.pending.then(close, close);
      } else lock.close();
    }
  }
  // Cooperating hosts replace files atomically. Ignore ctime: moving an
  // obstructed file aside and restoring that same inode changes only its ctime.
  function stamp(file) {
    try {
      const s = fs.lstatSync(file, { bigint: true });
      if (!s.isFile() || s.nlink !== 1n) throw Object.assign(new Error("storage-path-unavailable"), { code: "storage-unavailable" });
      return `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}`;
    } catch (error) { if (error.code === "ENOENT") return null; throw error; }
  }
  for (const file of standalone ? [stateFile] : [stateFile, cacheFile]) {
    // Direct initialization helpers may save before load; pin their starting version too.
    try { stamps.set(file, stamp(file)); } catch { /* a later load can establish a readable baseline */ }
  }
  function conflict(file) {
    if (file === stateFile) { stateConflict = true; stateWriteBlocked = true; }
    else { cacheConflict = true; cacheWriteBlocked = true; }
    return Object.assign(new Error("another-host-changed-storage"), { code: "storage-conflict" });
  }
  function assertCurrent(file) {
    if (!stamps.has(file)) throw Object.assign(new Error("storage-baseline-unavailable"), { code: "storage-unavailable" });
    const current = stamp(file), previous = stamps.get(file);
    // A missing formerly-present target may also be a temporary obstruction.
    // Never recreate it from memory; retry only once the verified file is back.
    if (previous !== null && current === null) throw Object.assign(new Error("storage-path-unavailable"), { code: "storage-unavailable" });
    if (previous !== current) throw conflict(file);
  }
  function guardedBackup(file, backup) {
    try { return writeLease(() => {
      assertCurrent(file);
      const done = backup();
      if (done) stamps.set(file, stamp(file));
      return done;
    }); } catch { return false; }
  }


  function ensureDirs() {
    assertPrivateDirs();
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(backupsDir, { recursive: true, mode: 0o700 });
  }

  function backupCorrupt(file, label = "corrupt") {
    try {
      ensureDirs();
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const target = path.join(backupsDir, `${path.basename(file)}.${stamp}.${label}`);
      fs.renameSync(file, target);
      // JSON parser errors can quote the damaged document. Log only the
      // recovery location, and keep logger failures out of backup decisions.
      try { log.warn?.(`[super-kanban] store file moved to backups/${path.basename(target)}`); }
      catch { /* optional host logger */ }
      const backups = fs
        .readdirSync(backupsDir)
        .filter((name) => /\.(corrupt|v1|migrate-failed)$/.test(name))
        .sort();
      for (const name of backups.slice(0, Math.max(0, backups.length - BACKUP_KEEP))) {
        try {
          fs.unlinkSync(path.join(backupsDir, name));
        } catch {
          /* ignore */
        }
      }
      return true;
    } catch {
      try { log.warn?.(`[super-kanban] could not back up ${path.basename(file)}`); }
      catch { /* optional host logger */ }
      return false;
    }
  }

  function copyToBackup(file, label = "v1") {
    try {
      ensureDirs();
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const target = path.join(backupsDir, `${path.basename(file)}.${stamp}.${label}`);
      fs.copyFileSync(file, target, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(target, 0o600);
      return true;
    } catch {
      return false;
    }
  }

  function readJson(file, fallback) {
    let text;
    try {
      // A stamp taken only AFTER readFile can label old bytes with a newer
      // writer's version. Bracket the read; detect races, never accept that pairing.
      stamps.set(file, stamp(file));
      text = fs.readFileSync(file, "utf8");
      assertCurrent(file);
    } catch (error) {
      if (error?.code === "ENOENT" && stamps.get(file) === null) return { data: fallback, error: null };
      return { data: fallback, error, blocked: true };
    }
    try {
      const data = JSON.parse(text);
      if (!isRecord(data)) throw new Error("not-an-object");
      return { data, error: null };
    } catch (error) {
      return { data: fallback, error, blocked: !guardedBackup(file, () => backupCorrupt(file)) };
    }
  }

  let writeSeq = 0;
  /** Atomic write: JSON.stringify → tmp file → rename over the target. */
  function writeJson(file, data, durable = false, json = JSON.stringify(data), flush = durable) {
    ensureDirs();
    writeSeq = (writeSeq + 1) % 1000000;
    const tmp = `${file}.${process.pid}.${Date.now()}.${writeSeq}.tmp`;
    try {
      fs.writeFileSync(tmp, json, { encoding: "utf8", mode: 0o600, flush, flag: "wx" });
      fs.renameSync(tmp, file);
      if (durable && process.platform !== "win32") {
        // Persist the directory entry too before a model call or board replacement.
        const fd = fs.openSync(path.dirname(file), "r");
        try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      }
    } catch (error) {
      if (error.code === "EEXIST") throw error;
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* ignore */
      }
      throw error;
    }
  }

  function restorePointFingerprint(json) {
    return crypto.createHash("sha256").update(json).digest("hex").slice(0, 32)
      .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
  }

  function writeChecked(file, data, restorePoint, installCopies) {
    const json = JSON.stringify(data); // large serialization must not hold the cross-process lock
    const before = restorePoint && JSON.stringify({ state: restorePoint.state });
    const fingerprint = before && restorePointFingerprint(before);
    const recovery = {};
    return writeLease(() => {
      assertCurrent(stateFile);
      let pointId, publishId;
      if (before) {
        // Pin the preimage under the very same cross-host lease as the
        // destructive replacement. A stale writer must not touch history.
        try {
          if (!["reset", "restore", "merge", "sync"].includes(restorePoint.reason)) throw new Error("unknown-restore-point");
          const suffix = "-" + restorePoint.reason + "-" + fingerprint + ".json";
          publishId = "point-" + Date.now() + suffix;
          pointId = listRestorePoints().find(point => point.id.endsWith(suffix))?.id ?? publishId;
          writeJson(path.join(backupsDir, pointId), null, true, before);
        } catch (cause) {
          throw Object.assign(new Error("restore-point-unavailable", { cause }), { code: "restore-point-unavailable" });
        }
      }
      if (file !== stateFile) assertCurrent(file);
      // Copy bytes first under the same lease. Publication is a single rename.
      // No imported card can become visible before its file has committed.
      const undo = installCopies?.(pending => { recovery.pending = pending; });
      try { writeJson(file, data, false, json, file === stateFile); }
      catch (error) { undo?.(); throw error; }
      stamps.set(file, stamp(file));
      // A failed attempt can be retried hours later. Keep one durable
      // preimage while failing, but rotate it in the successful write's hour.
      if (pointId && pointId !== publishId) {
        try {
          fs.renameSync(path.join(backupsDir, pointId), path.join(backupsDir, publishId));
          pointId = publishId;
        } catch {
          // The board is already committed. Keep the original undo point.
          return;
        }
      }
      if (pointId) pruneRestorePoints(pointId, restorePoint.reason); // prune only after successful publication
    }, recovery);
  }

  function load() {
    assertPrivateDirs();
    stateConflict = cacheConflict = false;
    const diagnostics = [];
    const stateRead = readJson(stateFile, null);
    stateWriteBlocked = stateRead.blocked === true;
    const cacheRead = standalone ? {} : readJson(cacheFile, null);
    // Filesystem errors can include local paths and JSON errors can quote
    // user content. Report the recovery outcome without retaining either.
    for (const [kind, result] of [["state", stateRead], ["cache", cacheRead]]) {
      if (result.error) diagnostics.push({ kind, message: result.blocked
        ? t("无法安全读取或备份文件，已暂停写入。") : t("损坏文件已备份，已载入默认值。") });
    }

    let repairedState = Boolean(stateRead.error && !stateRead.blocked);
    let state = createEmptyState();
    if (stateRead.data) {
      const version = Number(stateRead.data.version) || 1;
      try {
        if (version >= STORE_VERSION) {
          state = createEmptyState();
          copyFields(state, stateRead.data);
          // Local only. Importing a backup must not revive a previous sync cursor.
          if (typeof stateRead.data.syncEpoch === "string" && /^[a-f0-9-]{36}$/.test(stateRead.data.syncEpoch))
            state.syncEpoch = stateRead.data.syncEpoch;
          if (typeof stateRead.data.pairEpoch === "string" && /^[a-f0-9-]{36}$/.test(stateRead.data.pairEpoch))
            state.pairEpoch = stateRead.data.pairEpoch;
          if (version > STORE_VERSION) stateWriteBlocked = true;
        } else {
          // Keep a pristine copy of the v1 document before rewriting it.
          if (!guardedBackup(stateFile, () => copyToBackup(stateFile, "v1"))) stateWriteBlocked = true;
          state = migrateStateV1V2(stateRead.data);
          diagnostics.push({ kind: "migrate", message: t("state v{0} → v{1}（任务 {2} 个）", [version, STORE_VERSION, state.tasks.length]) });
        }
      } catch {
        // Only a successful backup allows replacement of an older board.
        stateWriteBlocked = version > STORE_VERSION || !guardedBackup(stateFile, () => backupCorrupt(stateFile, "migrate-failed"));
        state = createEmptyState();
        repairedState ||= !stateWriteBlocked;
        diagnostics.push({ kind: "migrate", message: stateWriteBlocked
          ? t("无法安全迁移看板，已暂停写入。") : t("迁移失败，原文件已备份，已载入默认值。") });
      }
      // A scan that was "running" when the process died can never finish.
      repairedState ||= version < STORE_VERSION;
      if (state.scan && state.scan.state === "running") {
        repairedState = true;
        state.scan.state = "idle";
        state.scan.phase = null;
        state.scan.cancelling = false;
        state.scan.finishedAt = new Date().toISOString();
        state.scan.message = t("上次扫描未完成（进程重启）");
      }
    }
    state.usage = rolloverUsage(state.usage);
    if (!standalone) {
      try { state.usage = budgetLedger.reconcile(state.usage); } catch {
        diagnostics.push({ kind: "ai-budget", message: t("无法保存或读取 AI 额度记录，本次未调用模型。请检查本地存储后重试。") });
      }
    }
    for (const task of state.tasks) truncateTask(task);

    const cache = createEmptyCache();
    const cacheVersion = Number(cacheRead.data?.version) || 1;
    // A derived cache may have a newer independent schema even when the
    // board itself is fully writable. Never consume or downgrade that file.
    cacheWriteBlocked = cacheRead.blocked === true || cacheVersion > STORE_VERSION;
    if (cacheVersion > STORE_VERSION) diagnostics.push({ kind: "cache", message: `sessions-cache v${cacheVersion} > v${STORE_VERSION}; cache preserved` });
    if (cacheRead.data && !cacheWriteBlocked) {
      if (isRecord(cacheRead.data.sessions)) {
        for (const [id, entry] of Object.entries(cacheRead.data.sessions)) {
          // Only entries the scanner can actually consume: a corrupt cache must
          // degrade to "scan this session again", never crash the scan.
          if (validSessionId(id) && isRecord(entry) && isRecord(entry.meta)) cache.sessions[id] = entry;
        }
      }
      if (typeof cacheRead.data.updatedAt === "string") cache.updatedAt = cacheRead.data.updatedAt;
      if (cacheVersion < STORE_VERSION) {
        // v2 gate markers did not exist in v1: clear them so the first v2 scan
        // re-judges each session once (necessary to populate v2 fields).
        for (const entry of Object.values(cache.sessions)) {
          const meta = entry?.meta;
          if (!meta || typeof meta !== "object") continue;
          delete meta.aiAt;
          delete meta.aiLastSeq;
          delete meta.aiUserCount;
          delete meta.aiTurnEndKind;
          delete meta.aiDigestBytes;
          delete meta.aiIgnored;
          delete meta.llmError;
        }
        diagnostics.push({ kind: "migrate", message: t("sessions-cache v{0} → v{1}（AI 门控标记已重置，首扫将重新研判）", [cacheVersion, STORE_VERSION]) });
      }
    }
    return { state, cache, diagnostics, repairedState,
      repairedCache: Boolean((cacheRead.error || (cacheRead.data && cacheVersion < STORE_VERSION)) && !cacheWriteBlocked),
      get stateWriteBlocked() { return stateWriteBlocked; }, get cacheWriteBlocked() { return cacheWriteBlocked; },
      get sharedStateChanged() { return stateConflict; }, get sharedCacheChanged() { return cacheConflict; },
    };
  }

  function copyFields(target, raw, projects = normalizeProjects(raw.projects)) {
    // Hand-edited/partially corrupted JSON must never crash the board later:
    // keep only records with the shape the rest of the service assumes.
    target.tasks = taskList(raw.tasks);
    target.ideas = normalizeIdeas(raw.ideas);
    target.projects = projects;
    const projectIds = new Set(target.projects.map((project) => project.id));
    target.externalImportExclusions = normalizeExternalExclusions(raw.externalImportExclusions);
    target.localSources = normalizeConnections(raw.localSources)
      .filter((c) => !c.scope.startsWith("project:") || projectIds.has(c.scope.slice(8)));
    if (isRecord(raw.settings)) {
      target.settings = normalizeAiRoutePair({
        ...DEFAULT_SETTINGS,
        ...normalizeSettingsPatch(raw.settings),
        lastScanAt: raw.settings.lastScanAt || null,
      });
    }
    if (Array.isArray(raw.ignoredSessions)) target.ignoredSessions = normalizeSessionExclusions(raw.ignoredSessions);
    if (Array.isArray(raw.suppressedSessions)) target.suppressedSessions = normalizeSessionExclusions(raw.suppressedSessions);
    if (isRecord(raw.reviewSeen)) target.reviewSeen = normalizeReviewSeen(raw.reviewSeen);
    if (isRecord(raw.reviewDeferred)) target.reviewDeferred = normalizeReviewDeferred(raw.reviewDeferred);
    if (Array.isArray(raw.deletedLog)) target.deletedLog = raw.deletedLog.filter(isRecord);
    if (Array.isArray(raw.workspaces)) target.workspaces = raw.workspaces.filter(isRecord);
    if (Array.isArray(raw.activity)) target.activity = raw.activity.filter(isRecord);
    if (isRecord(raw.scan)) target.scan = normalizeScanState(raw.scan);
    if (Array.isArray(raw.scanHistory)) target.scanHistory = raw.scanHistory.filter((entry) => isRecord(entry) &&
      isRecord(entry.scan) && typeof entry.scan.startedAt === "string").slice(0, 10).map((entry) => ({
      scan: normalizeScanState(entry.scan), createdIds: stringList(entry.createdIds), updatedIds: stringList(entry.updatedIds),
      failures: Array.isArray(entry.failures) ? entry.failures.filter((item) => isRecord(item) && typeof item.id === "string") : [],
    }));
    if (typeof raw.savedAt === "string" && Number.isFinite(Date.parse(raw.savedAt))) target.savedAt = raw.savedAt;
    target.usage = rolloverUsage(raw.usage);
    for (const task of target.tasks) truncateTask(task, projectIds);
    if (Array.isArray(raw.recovery)) {
      target.recovery = retainRecovery(raw.recovery.filter((entry) => isRecord(entry) && canRecoverTask(entry.task) &&
        (entry.kind !== "merge" || (canRecoverTask(entry.beforeTarget) && typeof entry.targetUpdatedAt === "string"))));
      for (const entry of target.recovery) {
        if (Object.hasOwn(entry, "batchId") && !recoveryBatchId(entry)) delete entry.batchId;
        truncateTask(entry.task, projectIds);
        // Missing or malformed provenance on older/portable recovery entries
        // never grants permission to share a source. Preserve only exact peers.
        if (entry.splitSiblings !== undefined) {
          entry.splitSiblings = entry.kind === "delete" && Array.isArray(entry.splitSiblings)
            ? entry.splitSiblings.filter((peer) => isRecord(peer) && typeof peer.id === "string" &&
                peer.id.length > 0 && peer.id.length <= 200 && peer.id !== entry.task.id &&
                typeof peer.createdAt === "string" && Number.isFinite(Date.parse(peer.createdAt)))
                .slice(0, RECOVERY_LIMIT).map(({ id, createdAt }) => ({ id, createdAt }))
            : [];
        }
        if (entry.kind === "merge") truncateTask(entry.beforeTarget, projectIds);
      }
    }
  }

  function saveState(state, { dirtyTasks, dirtyTaskIds, restorePoint, installCopies } = {}) {
    if (stateConflict) throw conflict(stateFile);
    if (stateWriteBlocked) throw Object.assign(new Error("state-file-unavailable"), { code: "storage-unavailable" });
    const lastSavedAt = state.savedAt;
    state.version = STORE_VERSION;
    state.savedAt = new Date(Math.max(Date.now(), (Date.parse(state.savedAt) || 0) + 1)).toISOString();
    state.usage = rolloverUsage(state.usage);
    if (dirtyTasks !== undefined) {
      // These are the detached draft records themselves (safe even for a
      // malformed legacy board with duplicate IDs). The disk snapshot stays complete.
      for (const task of dirtyTasks) truncateTask(task);
    } else if (dirtyTaskIds === undefined) {
      for (const task of state.tasks) truncateTask(task);
    } else if (dirtyTaskIds.size > 0) {
      for (const task of state.tasks) if (dirtyTaskIds.has(task.id)) truncateTask(task);
    }
    // Limit recovery history, never the owner’s durable native session exclusions.
    if (state.deletedLog.length > 50) state.deletedLog = state.deletedLog.slice(-50);
    state.recovery = retainRecovery(state.recovery || []);
    try { writeChecked(stateFile, state, restorePoint, installCopies); } catch (error) { state.savedAt = lastSavedAt; throw error; }
  }

  function reserveAiBudget(usage, limit, now = Date.now()) {
    if (standalone || stateWriteBlocked) throw budgetStorageError();
    try {
      return writeLease(() => {
        assertCurrent(stateFile); // do not spend against another host's edited routing/limits
        return budgetLedger.reserve(rolloverUsage(usage, now), limit);
      });
    } catch (error) { throw budgetStorageError(error); }
  }

  function saveCache(cache) {
    if (standalone) throw new Error("session-cache-disabled");
    if (stateConflict) throw conflict(stateFile);
    if (cacheConflict) throw conflict(cacheFile);
    if (cacheWriteBlocked) throw Object.assign(new Error("cache-file-unavailable"), { code: "cache-unavailable" });
    const lastUpdatedAt = cache.updatedAt;
    cache.version = STORE_VERSION;
    cache.updatedAt = new Date().toISOString();
    try { writeChecked(cacheFile, cache); } catch (error) { cache.updatedAt = lastUpdatedAt; throw error; }
  }

  function readBackup(raw) {
    if (!isRecord(raw) || raw.version !== STORE_VERSION || !Array.isArray(raw.tasks) || !isRecord(raw.settings)) {
      throw new TypeError(t("请选择当前看板导出的备份文件"));
    }
    // Normal startup tolerates damaged legacy rows. A reviewed replacement
    // must reject them before truncateTask can discard a whole version group.
    function checkDeliveries(task) {
      if (isRecord(task) && Object.hasOwn(task, "deliverySeries") && !validDeliverySeries(task.deliverySeries)) {
        throw new TypeError(t("备份中的交付版本记录无效，请核对原看板后重新导出。"));
      }
    }
    for (const entry of Array.isArray(raw.recovery) ? raw.recovery : []) {
      checkDeliveries(entry?.task);
      if (entry?.kind === "merge") checkDeliveries(entry.beforeTarget);
    }
    const projects = normalizeProjects(raw.projects);
    if (Object.hasOwn(raw, "ideas") && (!Array.isArray(raw.ideas) || normalizeIdeas(raw.ideas).length !== raw.ideas.length)) {
      throw new TypeError(t("备份中有无效或重复的灵感便签"));
    }
    if (Object.hasOwn(raw, "projects") && (!Array.isArray(raw.projects) || projects.length !== raw.projects.length ||
        raw.projects.some(item => Object.hasOwn(item, "memories") && !validProjectMemories(item.memories)) ||
        projects.some((project, index) => project.workspaceId !== (raw.projects[index].workspaceId || null)))) {
      throw new TypeError(t("备份中有无效项目、重复项目或重复的工作区绑定"));
    }
    const projectIds = new Set(projects.map((project) => project.id));
    if (raw.localSources !== undefined && (!Array.isArray(raw.localSources) ||
        normalizeConnections(raw.localSources).length !== raw.localSources.length ||
        raw.localSources.some((c) => c.scope.startsWith("project:") && !projectIds.has(c.scope.slice(8)))))
      throw new TypeError(t("备份中有无效或重复的本地工具连接"));
    // Normal load tolerates legacy shapes. A confirmed replacement must not
    // silently drop opt-outs just to fit the current format.
    if (Array.isArray(raw.settings.excludeWorkspaces) &&
        new Set(raw.settings.excludeWorkspaces.filter(id => typeof id === "string")).size > WORKSPACE_EXCLUSION_LIMIT) {
      throw new TypeError(t("最多可排除 100 个工作区"));
    }
    if (raw.localSources?.some(c => Array.isArray(c.ignored) &&
        new Set(c.ignored.filter(validSourceId)).size > SOURCE_IGNORE_LIMIT)) {
      throw new TypeError(t("每个来源最多可忽略 500 个会话。请先核对忽略名单。"));
    }
    const ids = new Set();
    const linkedRefs = new Set();
    for (const task of raw.tasks) {
      checkDeliveries(task);
      if (!canRecoverTask(task) || ids.has(task.id)) {
        throw new TypeError(t("备份中有无效或重复的任务"));
      }
      if (task.projectId != null && task.projectId !== "" && !projectIds.has(task.projectId)) {
        throw new TypeError(t("备份中的任务关联了缺失的项目"));
      }
      if (task.localFiles !== undefined && (!Array.isArray(task.localFiles) || task.localFiles.length > FILE_LIMIT ||
          !task.localFiles.every(localFileRecord) || new Set(task.localFiles.map((f) => f.id)).size !== task.localFiles.length))
        throw new TypeError(t("文件信息无效或重复"));
      if (task.externalRefs !== undefined) {
        const refs = normalizeRefs(task.externalRefs);
        if (!Array.isArray(task.externalRefs) || refs.length > REF_LIMIT || refs.length !== task.externalRefs.length ||
            refs.some((ref) => linkedRefs.has(sourceKey(ref)))) throw new TypeError(t("备份中有无效或重复的本地会话"));
        for (const ref of refs) linkedRefs.add(sourceKey(ref));
      }
      ids.add(task.id);
    }
    if (nativeOwnershipConflict(raw.tasks)) {
      throw new TypeError(t("备份中同一 DSH 会话被多张任务卡显式或辅助关联。请在原看板核对并解除重复关联，再重新导出。"));
    }
    const relationCheck = validateRelationGraph(raw.tasks);
    if (!relationCheck.ok) throw new TypeError(relationCheck.error);
    const restored = createEmptyState();
    copyFields(restored, raw, projects);
    restored.scan = emptyScanState();
    return restored;
  }

  function listRestorePoints() {
    try {
      assertPrivateDirs();
      return fs.readdirSync(backupsDir, { withFileTypes: true }).flatMap((entry) => {
        if (!entry.isFile()) return [];
        if (!standalone && entry.name === "before-restore.json") return [{ id: entry.name, at: null, reason: "restore" }];
        const match = /^point-(\d{13})-(reset|restore|merge|sync)-[a-f\d-]{36}\.json$/.exec(entry.name);
        if (standalone && match && (match[2] === "reset" ||
            fs.lstatSync(path.join(backupsDir, entry.name), { throwIfNoEntry: false })?.nlink !== 1)) return [];
        return match ? [{ id: entry.name, at: Number(match[1]), reason: match[2] }] : [];
      }).sort((a, b) => b.at - a.at || b.id.localeCompare(a.id));
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
  }

  function inspectRestorePoint(id) {
    if (!listRestorePoints().some((point) => point.id === id)) throw new TypeError(t("找不到该恢复点"));
    const file = path.join(backupsDir, id);
    stamp(file);
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1) throw new Error("invalid-restore-point");
      const json = fs.readFileSync(fd, "utf8");
      const state = JSON.parse(json).state;
      const verified = id.endsWith("-" + restorePointFingerprint(json) + ".json");
      // Earlier DSH releases used random UUIDs for reset/restore. Never use
      // that fallback for a modern state just because its digest looks like v4.
      const legacy = !standalone && (id === "before-restore.json" ||
        (/^point-\d{13}-(reset|restore)-[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}\.json$/.test(id) &&
          !["externalImportExclusions", "pairEpoch", "syncEpoch"].some(key => Object.hasOwn(state, key))));
      if (!verified && !legacy) throw new Error("invalid-restore-point");
      return { state, verified };
    } finally { fs.closeSync(fd); }
  }

  function pruneRestorePoints(id, reason) {
    let pruneFailed = false;
    try {
      // Never evict a manual preimage for an unattended transfer. For automatic
      // merges preserve the latest undo point per hour, including this write.
      const automatic = reason === "sync";
      const hours = new Set([Math.floor(Number(id.split("-")[1]) / SYNC_POINT_HOUR)]);
      let kept = 1;
      for (const point of listRestorePoints()) {
        if (point.id === id || !point.at || (point.reason === "sync") !== automatic) continue;
        const hour = Math.floor(point.at / SYNC_POINT_HOUR);
        if (kept < BACKUP_KEEP && (!automatic || !hours.has(hour))) {
          hours.add(hour);
          kept++;
          continue;
        }
        try {
          fs.unlinkSync(path.join(backupsDir, point.id));
        } catch {
          pruneFailed = true;
        }
      }
    } catch {
      pruneFailed = true;
    }
    if (pruneFailed) {
      try { log.warn?.("[super-kanban] could not prune old board restore points"); }
      catch { /* a completed write cannot be rolled back */ }
    }
  }

  return {
    dir,
    stateFile,
    cacheFile,
    budgetFile,
    backupsDir,
    reserveAiBudget,
    load,
    assertStateCurrent: () => assertCurrent(stateFile),
    // A sidecar operation must see the same board revision as its caller.
    // Only synchronous callbacks can finish before the OS-backed lease closes.
    withBoardLease: writeLease,
    withCurrentBoard: work => writeLease(() => {
      assertCurrent(stateFile);
      if (stateWriteBlocked) throw Object.assign(new Error("state-file-unavailable"), { code: "storage-unavailable" });
      return work();
    }),
    saveState,
    saveCache,
    readBackup,
    listRestorePoints,
    inspectRestorePoint,
    readRestorePoint: id => inspectRestorePoint(id).state,
    ensureDirs,
    backupCorrupt,
  };
}
