import { validDeliverySeries } from "./delivery-versions.mjs";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { badRequest, readBody } from "./http.mjs";
import { t } from "./i18n.mjs";
import { createEmptyState, rolloverUsage, STORE_VERSION, TEXT_LIMITS, HISTORY_LIMIT, IDEA_TEXT_LIMIT,
  IDEA_LIMIT, RECOVERY_LIMIT, MANUAL_SUBTASK_LIMIT } from "./store.mjs";
import { RELATION_LIMIT, RELATION_TYPES } from "./task-relations.mjs";
import { dateOnly, validProjectMemories } from "./projects.mjs";
import { captureFields } from "./session-capture.mjs";
import { CAPTURE_LINK_LIMIT, captureLinks } from "./session-plan.mjs";

// This is a file limit, not a command-envelope limit. The exact bytes downloaded
// from /export can be POSTed unchanged. Large native directories can still be
// copied offline without weakening the board's ordinary request budget.
export const BACKUP_FILE_LIMIT = 64 * 1024 * 1024;
export const FILE_DIGEST = Symbol("verified-upload-digest");

function tooLarge(standalone) {
  if (standalone) return Object.assign(new Error(t("备份超过 {0} MiB，无法通过工作台导入或导出。", [BACKUP_FILE_LIMIT / 1024 ** 2])), { code: "backup-too-large" });
  return Object.assign(new Error(t("备份超过 {0} MiB，无法通过网页导入或导出。请退出 DSH 后复制原机的整个看板存储目录。", [BACKUP_FILE_LIMIT / 1024 ** 2])), { code: "backup-too-large" });
}

export async function readBackupFile(req, limit = BACKUP_FILE_LIMIT, standalone = false) {
  if (Number(req.headers?.["content-length"]) > limit) {
    req.resume?.(); // do not buffer the body or reset before the 413 reaches the caller
    throw tooLarge(standalone);
  }
  const hash = createHash("sha256");
  try {
    const file = await readBody(req, {
      limit, timeoutMs: 120_000, allowBom: true, keepSocketOnLimit: true,
      onBytes: (chunk) => hash.update(chunk),
    });
    return { backup: file, [FILE_DIGEST]: hash.digest("hex") };
  } catch (error) {
    if (error.message === "request-too-large") throw tooLarge(standalone);
    if (error.message === "invalid-json") throw badRequest(t("备份文件不是有效的 JSON"));
    throw error;
  }
}

// Avoid materializing a gigantic whole-board string just to discover it will
// not fit. The collections in the envelope/state are measured one record at a
// time. Nothing is sent to the browser until the complete file has passed.
function* jsonFields(object, envelope) {
  yield "{";
  let separator = "";
  for (const [key, value] of Object.entries(object)) {
    if (value === undefined) continue;
    yield separator + JSON.stringify(key) + ":";
    separator = ",";
    if (envelope && key === "state") {
      yield* jsonFields(value, false);
    } else if (Array.isArray(value)) {
      yield "[";
      for (let index = 0; index < value.length; index++) {
        if (index) yield ",";
        yield JSON.stringify(value[index]) ?? "null";
      }
      yield "]";
    } else {
      yield JSON.stringify(value);
    }
  }
  yield "}";
}

export function encodeBackupFile(envelope, limit = BACKUP_FILE_LIMIT, standalone = false) {
  const parts = [];
  let bytes = 0;
  for (const token of jsonFields(envelope, true)) {
    bytes += Buffer.byteLength(token);
    if (bytes > limit) throw tooLarge(standalone);
    parts.push(token);
  }
  return { text: parts.join(""), bytes };
}

// MiniMax imports content, never a host configuration. Portable records must
// be manual even inside a deleted card or the pre-merge snapshot of its peer.
// Validate the original input before DSH's permissive legacy normalization.
const MINI_FORMAT = "super-kanban/minimax-v1";
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
// Validate the same optional fields that JSON writes. Operations on a sparse
// legacy card can assign undefined (e.g. a merge with no primary session).
// Such an optional field disappears on disk and must work before restart too.
const shape = (fields, required = []) => row => record(row) &&
  required.every(key => Object.hasOwn(row, key) && row[key] !== undefined) &&
  Object.keys(row).every(key => Object.hasOwn(fields, key) && (row[key] === undefined || fields[key](row[key])));
const list = (check, max = Infinity) => rows => Array.isArray(rows) && rows.length <= max && rows.every(check);
const text = max => value => typeof value === "string" && value.length <= max;
const oneOf = (...values) => value => values.includes(value);
const matches = pattern => value => typeof value === "string" && pattern.test(value);
const bool = value => typeof value === "boolean";
const uint = value => Number.isSafeInteger(value) && value >= 0;
const nil = value => value === null;
const empty = value => Array.isArray(value) && !value.length;
const stamp = value => text(24)(value) && /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value));
const due = value => value === null || Boolean(dateOnly(value));
const hash = matches(/^[0-9a-f]{64}$/);
const taskId = matches(/^t_(?:[a-f0-9]{16}|[a-f0-9-]{36})$/);
const uuid = matches(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
const status = oneOf("backlog", "in_progress", "blocked", "done");
const progress = value => value === null || (uint(value) && value <= 100);
const transition = value => status(value) || progress(value) || bool(value);
const relation = shape({ type: oneOf(...RELATION_TYPES), taskId, superseded: bool }, ["type", "taskId"]);
const manual = oneOf("manual");
const limits = TEXT_LIMITS;
const project = shape({
  memories: validProjectMemories,
  id: matches(/^p_[a-f0-9-]{36}$/), name: text(limits.projectName), notes: text(limits.notes), dueDate: due,
  archived: bool, workspaceId: nil, updatedAt: stamp, createIntent: hash,
}, ["id", "name", "updatedAt"]);
const idea = shape({
  id: uuid, text: text(IDEA_TEXT_LIMIT), pinned: bool, done: bool, createdAt: stamp, updatedAt: stamp, createIntent: hash,
});
const task = shape({
  id: taskId, title: text(limits.title), acceptanceCriteria: text(limits.acceptanceCriteria), createIntent: hash,
  goal: shape({ text: text(limits.goal), source: oneOf("task"), status: oneOf("none", "active", "done") }, ["text"]),
  createdAt: stamp, updatedAt: stamp, lastActivityAt: uint, status, progress, priority: oneOf("P0", "P1", "P2", "P3"),
  origin: manual, creationSource: manual, projectId: value => nil(value) || text(38)(value),
  notes: text(limits.notes), dueDate: due, followUpDate: due, archived: bool, pinned: bool, acceptedAt: stamp,
  completionBasis: oneOf(null, "user"), needsAcceptanceReview: bool,
  tags: list(text(limits.tagText), limits.tags), lockedFields: list(text(32), 20),
  nextSteps: list(text(limits.nextStepText), limits.nextSteps), resolvedIssues: list(text(512), 50),
  subtasks: list(shape({ id: text(200), text: text(limits.subtaskText), done: bool, source: manual,
    seq: nil, doneByUser: bool }, ["id", "text", "done", "source"]), MANUAL_SUBTASK_LIMIT),
  // Early manual editors persisted an empty string for an unbound row.
  issues: list(shape({ id: text(200), text: text(limits.issueText), severity: oneOf("low", "medium", "high"),
    source: manual, seq: nil, sessionId: oneOf(null, "") }, ["text"]), limits.issues),
  milestones: list(shape({ id: text(200), text: text(limits.milestoneText), done: bool, seq: nil, sessionId: oneOf(null, "") },
    ["text"]), limits.milestones),
  history: list(shape({ at: stamp, by: oneOf("user"), kind: oneOf("create", "edit", "archive", "merge", "status", "progress"),
    action: oneOf("accept"), note: text(1024), from: transition, to: transition }, ["at", "by", "kind"]), HISTORY_LIMIT),
  relations: list(relation, RELATION_LIMIT),
  workspaceId: nil, workspaceTitle: nil, workspacePath: nil, primarySessionId: nil, sessionContext: nil,
  ai: nil, attention: oneOf(null, "acceptance"), review: nil, sessions: empty, keyFacts: empty, evidence: empty, artifacts: empty,
  externalRefs: empty, localFiles: empty, deliverySeries: value => validDeliverySeries(value, true),
  // The capture contract validates these together in snapshotTask below.
  captureKey: hash, captureStamp: uint, reportedFiles: Array.isArray,
  captureLinks: list(shape({ key: hash, stamp: uint }, ["key", "stamp"]), CAPTURE_LINK_LIMIT - 1),
}, ["id", "title", "origin", "createdAt", "updatedAt", "status"]);

function snapshotTask(row) {
  if (!task(row) || !row.title.trim()) return false;
  try {
    const { captureLinks: extras, ...primary } = row;
    const checked = captureFields(primary, true);
    if (extras && (!checked.captureKey || !extras.length ||
        new Set(captureLinks(row).map(link => link.key)).size !== extras.length + 1)) return false;
    if (row.attention === "acceptance" && (!checked.captureKey || row.status === "done")) return false;
    return !checked.reportedFiles || isDeepStrictEqual(checked.reportedFiles, row.reportedFiles);
  } catch { return false; }
}
const deleted = shape({ id: taskId, title: text(limits.title), origin: manual, deletedAt: stamp, sessionIds: empty },
  ["id", "title", "origin", "deletedAt"]);
const recoveryFields = { task: snapshotTask, at: stamp };
const deletedEntry = shape({
  ...recoveryFields, kind: oneOf("delete"), suppressed: empty, batchId: uuid, pendingBatchPeers: list(taskId),
  removedRelations: list(shape({ taskId, links: list(relation, RELATION_LIMIT) }, ["taskId", "links"])),
}, ["kind", "task", "at"]);
const mergedEntry = shape({
  ...recoveryFields, kind: oneOf("merge"), beforeTarget: snapshotTask, targetUpdatedAt: stamp,
}, ["kind", "task", "at", "beforeTarget", "targetUpdatedAt"]);
const content = {
  version: oneOf(STORE_VERSION), tasks: list(snapshotTask), projects: list(project), ideas: list(idea, IDEA_LIMIT),
  deletedLog: list(deleted, 50), recovery: list(row => deletedEntry(row) || mergedEntry(row), RECOVERY_LIMIT),
};
const validContent = shape(content, Object.keys(content));
function manualContent(value) {
  if (!validContent(value)) return false;
  const liveCaptures = new Set(), ids = new Set();
  for (const row of value.tasks) {
    if (ids.has(row.id)) return false;
    for (const { key } of captureLinks(row)) {
      if (liveCaptures.has(key)) return false;
      liveCaptures.add(key);
    }
    ids.add(row.id);
  }
  for (const entry of value.recovery) {
    if (ids.has(entry.task.id)) return false;
    ids.add(entry.task.id);
  }
  return true;
}
const legacyStats = shape({
  total: uint, archived: uint, doneRate: Number.isFinite, avgProgress: value => nil(value) || Number.isFinite(value),
  issues: uint, activeSessions: oneOf(0), aiAnalyzed: oneOf(0),
  byStatus: shape({ backlog: uint, in_progress: uint, blocked: uint, done: uint }),
});
const fileHeader = shape({ ok: oneOf(true), generatedAt: stamp, state: record, sessions: empty, format: oneOf(MINI_FORMAT) },
  ["ok", "generatedAt", "state", "sessions"]);
const invalidBackup = () => badRequest(t("请选择仅含手动任务的 MiniMax 工作台备份。无法恢复其他宿主、会话关联或自动化设置。"));

function portableContent(state) {
  return Object.fromEntries(Object.keys(content).map(key => [key, state[key]]));
}

export function standaloneExport(state) {
  const portable = portableContent(state);
  if (!manualContent(portable)) throw invalidBackup();
  return { ok: true, generatedAt: new Date().toISOString(), state: portable, format: MINI_FORMAT, sessions: [] };
}

// The first experimental package exported an untagged DSH-shaped envelope.
// Its disabled settings and empty host state distinguish it from DSH exports.
// Local recovery points are full snapshots, never accepted as portable files.
export function standaloneBackupState(file, point) {
  const local = point !== undefined;
  if (!local && !fileHeader(file)) throw invalidBackup();
  const raw = local ? point : file.state;
  const defaults = createEmptyState();
  const settings = { ...defaults.settings, autoScan: false, aiEnabled: false, model: "", aiProvider: "", aiModel: "" };
  if (!local && file.format === MINI_FORMAT) {
    if (!manualContent(raw)) throw invalidBackup();
  } else {
    const allowed = new Set(Object.keys(defaults));
    // Local snapshots are exact preimages. Validate the private marker here
    // but never copy it into portable content or accept it from uploaded JSON.
    if (local && typeof raw?.syncEpoch === "string" && /^[a-f0-9-]{36}$/.test(raw.syncEpoch))
      allowed.add("syncEpoch");
    if (local && typeof raw?.pairEpoch === "string" && /^[a-f0-9-]{36}$/.test(raw.pairEpoch))
      allowed.add("pairEpoch");
    if (!local) {
      for (const name of ["savedAt", "scanHistory", "reviewSeen", "reviewDeferred"]) allowed.delete(name);
      allowed.add("stats");
    }
    if (!record(raw) || Object.keys(raw).some(key => !allowed.has(key)) ||
        !isDeepStrictEqual(raw.settings, settings) || (!local && !legacyStats(raw.stats)) ||
        !isDeepStrictEqual(raw.scan, { ...defaults.scan, message: raw.scan?.message }) || !text(256)(raw.scan?.message) ||
        !isDeepStrictEqual(raw.usage, { ...rolloverUsage(defaults.usage), date: raw.usage?.date }) || !dateOnly(raw.usage?.date) ||
        !["localSources", "externalImportExclusions", "ignoredSessions", "suppressedSessions", "workspaces", "activity"].every(key => empty(raw[key])) ||
        (local && (!empty(raw.scanHistory) || !isDeepStrictEqual(raw.reviewSeen, {}) || !isDeepStrictEqual(raw.reviewDeferred, {}))) ||
        !manualContent(portableContent(raw))) throw invalidBackup();
    if (!local && [raw.tasks, raw.recovery.map(row => row.task), raw.recovery.map(row => row.beforeTarget)]
      .some(rows => rows.some(row => row && (row.captureKey || row.reportedFiles)))) throw invalidBackup();
  }
  return { ...portableContent(raw), settings };
}
