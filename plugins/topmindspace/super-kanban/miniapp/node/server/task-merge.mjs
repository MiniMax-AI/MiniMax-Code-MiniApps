import { analysisLabelKey } from "./analysis-text.mjs";
import { t } from "./i18n.mjs";
import { captureLinks } from "./session-plan.mjs";
import { setCaptureLinks } from "./session-capture.mjs";
import { implicitNativePrimary, nativeOwnershipConflict, ownsNativeSession } from "./native-session-ownership.mjs";
import { badRequest, clipText, conflict } from "./http.mjs";
import {
  TEXT_LIMITS,
  EVIDENCE_LIMIT,
  KEYFACT_LIMIT,
  SUBTASK_LIMIT,
  MANUAL_SUBTASK_LIMIT,
  ARTIFACT_LIMIT,
  ISSUE_LIMIT,
  NEXTSTEP_LIMIT,
  MILESTONE_LIMIT,
  TAG_LIMIT,
  isUserSubtask,
  boundedTodoAttribution,
  MAX_SESSIONS_PER_TASK,
  positiveSeqOrNull,
  pushHistory,
  shortId,
} from "./store.mjs";
import { sessionOwnsTodo } from "./sessions.mjs";
import { issueKey } from "./task-relations.mjs";
import { boundedTodoProgress } from "./todo-progress.mjs";
import { mergedDeliveries } from "./delivery-versions.mjs";
import { currentAcceptanceReceipt } from "./acceptance.mjs";
import { normalizeRefs, REF_LIMIT, FILE_LIMIT } from "./source-records.mjs";

export {
  EVIDENCE_LIMIT,
  KEYFACT_LIMIT,
  SUBTASK_LIMIT,
  MANUAL_SUBTASK_LIMIT,
  ARTIFACT_LIMIT,
  ISSUE_LIMIT,
  NEXTSTEP_LIMIT,
  MILESTONE_LIMIT,
  TAG_LIMIT,
};
export { MAX_SESSIONS_PER_TASK };

const TITLE_TEXT_LIMIT = TEXT_LIMITS.title;
const GOAL_TEXT_LIMIT = TEXT_LIMITS.goal;
const KEYFACT_TEXT_LIMIT = TEXT_LIMITS.keyFactText;
const SUBTASK_TEXT_LIMIT = TEXT_LIMITS.subtaskText;
const ACCEPTANCE_TEXT_LIMIT = TEXT_LIMITS.acceptanceCriteria;
const NOTES_LIMIT = TEXT_LIMITS.notes;

export function dedupeByText(items, limit) {
  const seen = new Set();
  const result = [];
  for (const item of items || []) {
    if (!item || typeof item.text !== "string") continue;
    const key = item.text.trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(item);
    if (result.length >= limit) break;
  }
  return result;
}

// Manual records reserve slots and explicitly reopen matching resolutions. Use
// the same issue identity as task.issue for merges and later re-judgements.
export function mergeTaskIssues(primary, secondary, resolvedIssues) {
  const manual = new Map(), inferred = new Map();
  for (const list of [primary, secondary]) {
    for (const issue of list || []) {
      const key = issueKey(issue);
      if (!key) continue;
      const records = issue.source === "manual" ? manual : inferred;
      if (!records.has(key)) records.set(key, issue);
    }
  }
  if (manual.size > ISSUE_LIMIT) {
    throw badRequest(t("合并后的手动问题超过 {0} 条，请先解决部分问题再合并", [ISSUE_LIMIT]));
  }

  const resolved = new Set((resolvedIssues || []).map(text => issueKey({ text })).filter(Boolean));
  for (const key of manual.keys()) resolved.delete(key);
  const issues = [...manual.values()];
  const known = new Set([...manual.keys(), ...resolved].map(analysisLabelKey));
  for (const [key, issue] of inferred) {
    if (issues.length >= ISSUE_LIMIT) break;
    const label = analysisLabelKey(key);
    if (!label || known.has(label)) continue;
    known.add(label);
    issues.push(issue);
  }
  return { issues, resolvedIssues: [...resolved].slice(-50) };
}

export function mergeKeyFacts(primary = [], secondary = []) {
  const merged = dedupeByText([...(primary || []), ...(secondary || [])], KEYFACT_LIMIT);
  return merged.map((fact, index) => {
    // Never invent seq 0: unresolved citations stay null (UI hides them).
    const seq = positiveSeqOrNull(fact.seq);
    return {
      id: fact.id || shortId("k", `${fact.sessionId || ""}:${seq ?? "na"}:${fact.text}:${index}`),
      text: clipText(fact.text, KEYFACT_TEXT_LIMIT),
      kind: ["status", "progress", "issue", "decision", "artifact", "goal"].includes(fact.kind) ? fact.kind : "status",
      sessionId: fact.sessionId || null,
      seq,
    };
  });
}

// One visible row per text, but two sessions can genuinely own the same
// checklist text. Keep their bounded individual states so a primary-session
// replacement can expose the surviving source with its own checkbox and ID.
function todoVariants(item) {
  if (!Array.isArray(item.otherTodoSources) || !item.otherTodoSources.length) return [item];
  const { otherTodoSources, ...first } = item;
  return [first, ...otherTodoSources.map(ref => ({ ...ref, text: item.text, source: "todo" }))];
}

function sameTodoOwner(first, other) {
  if (first.sessionId) return sessionOwnsTodo(other, first.sessionId);
  if (other.sessionId) return sessionOwnsTodo(first, other.sessionId);
  return first.id === other.id;
}

export function retainedChecklist(task, sessionId, snapshotSeq) {
  const previous = task.subtasks || [];
  if (!snapshotSeq || (task.lockedFields || []).includes("subtasks")) return previous;
  return previous.flatMap(item => {
    if (isUserSubtask(item) || item.source !== "todo" || item.todoSourcesIncomplete) return [item];
    return todoVariants(item).filter(v => !Number.isSafeInteger(v.seq) || v.seq < 1 ||
      v.seq > snapshotSeq || !sessionOwnsTodo(v, sessionId));
  });
}

// Add approved text as open, user-owned work. Never import completion
// flags, identifiers or ownership supplied by a model.
export function appendManualSteps(task, texts) {
  const previous = task.subtasks || [];
  const now = Date.now();
  task.subtasks = mergeSubtasks(previous, texts.map(text => ({
    id: shortId("s", "manual:" + task.id + ":" + now + ":" + text),
    text, done: false, source: "manual", seq: null,
  })));
  reopenIfSubtasksUnfinished(task, previous);
  syncProgressFromSubtasks(task);
}

export function mergeSubtasks(...sources) {
  const manual = [];
  const todoGroups = new Map();
  function addTodo(item) {
    const group = todoGroups.get(item.text);
    if (!group) { todoGroups.set(item.text, [item]); return; }
    if (item.todoSourcesIncomplete) group[0].todoSourcesIncomplete = true;
    const owner = group.findIndex(previous => sameTodoOwner(previous, item));
    if (owner !== -1) {
      // Two rows of one snapshot can share a label after clipping. Keep an
      // actual open action visible without reviving a superseded snapshot.
      const prior = group[owner];
      if (prior.seq && prior.seq === item.seq && prior.done && !item.done) {
        if (prior.todoSourcesIncomplete) item.todoSourcesIncomplete = true;
        group[owner] = item;
      }
      return;
    }
    if (group.length < MAX_SESSIONS_PER_TASK) group.push(item);
    else group[0].todoSourcesIncomplete = true; // attribution overflow: never retire by absence
  }
  const inferred = [];
  for (const sourceList of sources) {
    for (const subtask of sourceList || []) {
      const text = typeof subtask?.text === "string" ? subtask.text.trim() : "";
      if (!text) continue;
      const item = {
        id: subtask.id || shortId("s", `${subtask.source || "ai"}:${text}`),
        text: clipText(text, SUBTASK_TEXT_LIMIT),
        done: subtask.done === true,
        source: ["ai", "todo", "manual"].includes(subtask.source) ? subtask.source : "ai",
        seq: positiveSeqOrNull(subtask.seq),
        ...(subtask.source === "todo" && typeof subtask.sessionId === "string" && subtask.sessionId.length > 0 &&
          subtask.sessionId.length <= 200 ? { sessionId: subtask.sessionId } : {}),
        ...(subtask.doneByUser === true ? { doneByUser: true } : {}),
      };
      if (isUserSubtask(item)) manual.push(item);
      else if (item.source === "todo") {
        for (const v of todoVariants({ ...item, ...boundedTodoAttribution(subtask) })) addTodo(v);
      }
      else inferred.push(item);
    }
  }
  const todos = [...todoGroups.values()].map(([first, ...others]) => {
    // Do not persist empty source arrays on the overwhelmingly common single-source row.
    if (others.length) first.otherTodoSources = others.map(({ id, seq, done, sessionId }) =>
      ({ id, seq, done, ...(sessionId ? { sessionId } : {}) }));
    return first;
  });
  // Owner changes take precedence, followed by the latest DSH todo snapshot.
  const userItems = dedupeByText(manual, MANUAL_SUBTASK_LIMIT);
  const userTexts = new Set(userItems.map((item) => item.text));
  // Only coalesce suggestions. Never reinterpret distinct user instructions
  // or native checklist entries as a single task on a spelling heuristic.
  const known = new Set([...userItems, ...todos].map(item => analysisLabelKey(item.text)));
  const suggestions = inferred.filter(item => {
    const key = analysisLabelKey(item.text);
    if (!key || known.has(key)) return false;
    known.add(key);
    return true;
  });
  const result = [...userItems, ...dedupeByText([...todos.filter(item => !userTexts.has(item.text)), ...suggestions], SUBTASK_LIMIT)];
  // A model may reuse slot 0 for a completely different item next time. Keep
  // the reviewed ID; give the newcomer a stable, distinct command target.
  const reserved = new Set(result.map(item => item.id));
  if (reserved.size === result.length) return result;
  const used = new Set();
  for (const item of result) {
    if (used.has(item.id)) {
      const base = shortId("s", JSON.stringify([item.id, item.source, item.text]));
      let next = base;
      for (let i = 1; reserved.has(next) || used.has(next); i++) next = base + "_" + i;
      item.id = next;
    }
    used.add(item.id);
  }
  return result;
}

export function mergeArtifacts(primary = [], secondary = []) {
  const seen = new Set();
  const merged = [];
  const candidates = [...(primary || []), ...(secondary || [])].sort((left, right) =>
    Number(right?.kind === "deliverable") - Number(left?.kind === "deliverable") || (right?.time || 0) - (left?.time || 0),
  );
  for (const item of candidates) {
    if (!item || typeof item !== "object") continue;
    const location = item.absPath || item.path || item.name;
    if (!location) continue;
    // A relative file belongs to the producing session. Its working
    // directory can differ from that of another session on the same card.
    const absolute = /^(?:\/|[a-z]:[/\\]|\\\\)/i.test(location);
    const key = JSON.stringify([absolute ? null : item.sessionId || null, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    // Only native session extraction checks local files. A saved card or
    // imported snapshot never grants permission to probe a filesystem path.
    merged.push({ ...item });
    if (merged.length >= ARTIFACT_LIMIT) break;
  }
  return merged;
}

/**
 * Merge LLM-picked evidence with rules-extracted evidence (dedupe by
 * session+kind+seq).
 */
export function mergeTaskEvidence(primary, secondary = [], limit = EVIDENCE_LIMIT) {
  const merged = [];
  const seen = new Set();
  for (const source of [primary || [], secondary || []]) {
    for (const item of source) {
      if (!item || typeof item !== "object") continue;
      // Unresolved citations (seq null) must dedupe by identity/content, not by
      // a shared "null" slot, otherwise distinct quoted evidence disappears.
      const key =
        item.seq === null || item.seq === undefined
          ? `${item.sessionId || ""}:${item.kind || ""}:t:${item.id || item.quote || item.text || ""}`
          : `${item.sessionId || ""}:${item.kind || ""}:s:${item.seq}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(item);
    }
  }
  merged.sort((left, right) => (left.time || 0) - (right.time || 0) || (left.seq || 0) - (right.seq || 0));
  if (merged.length <= limit) return merged;
  // Keep opening context plus the most recent evidence (aligned with store.truncateTask).
  const head = Math.min(2, Math.max(0, limit - 2));
  return [...merged.slice(0, head), ...merged.slice(-(limit - head))];
}

/** Keep sessions[].evidenceCount truthful after evidence merges/refreshes. */
export function refreshSessionEvidenceCounts(task) {
  if (!task || !Array.isArray(task.evidence) || !Array.isArray(task.sessions)) return;
  const counts = new Map();
  for (const item of task.evidence) {
    if (!item || !item.sessionId) continue;
    counts.set(item.sessionId, (counts.get(item.sessionId) || 0) + 1);
  }
  for (const session of task.sessions) session.evidenceCount = counts.get(session.id) || 0;
}

export function progressFromSubtasks(subtasks, pendingUserSeq = 0) {
  if (!Array.isArray(subtasks)) return null;
  // Preserve historical checkboxes. A transcript-derived item from before a
  // new request measures the previous work, not the current request.
  if (pendingUserSeq > 0) subtasks = subtasks.filter((item) => isUserSubtask(item) || item.seq >= pendingUserSeq);
  if (!subtasks.length) return null;
  const done = subtasks.filter((subtask) => subtask.done).length;
  return Math.round((done / subtasks.length) * 100);
}

export function trustedUnfinishedSubtasks(task) {
  if (!task || !Array.isArray(task.subtasks)) return [];
  const subtasksLocked = (task.lockedFields || []).includes("subtasks");
  return task.subtasks.filter((subtask) => !subtask.done && (isUserSubtask(subtask) || subtasksLocked));
}

export function keepInProgressForUnfinishedUserWork(task, engine) {
  if (!task || task.status !== "done") return false;
  if ((task.lockedFields || []).includes("status")) return false;
  const unfinished = trustedUnfinishedSubtasks(task);
  if (unfinished.length === 0) return false;
  const manual = unfinished.filter(isUserSubtask).length;
  const reason = manual > 0 ? t("{0} 个手动子任务", [manual]) : t("{0} 个锁定的子任务", [unfinished.length]);
  const label = engine === "llm" ? "AI" : t("规则引擎");
  task.status = "in_progress";
  pushHistory(task, {
    kind: "status",
    from: "done",
    to: "in_progress",
    by: "ai", engine,
    note: t("{0}建议完成，但仍有 {1}未完成；保持进行中，请手动确认后归档", [label, reason]),
  });
  return true;
}

export function closeSubtasksForDoneTask(task) {
  if (!task || task.status !== "done" || !Array.isArray(task.subtasks) || task.subtasks.length === 0) return false;
  if ((task.lockedFields || []).includes("subtasks")) return false;
  const closable = task.subtasks.filter((subtask) => !subtask.done && !isUserSubtask(subtask));
  if (closable.length === 0) return false;
  task.subtasks = task.subtasks.map((subtask) =>
    !subtask.done && !isUserSubtask(subtask) ? { ...subtask, done: true } : subtask,
  );
  return true;
}

export function goalObjectFor(analysis, context, status) {
  const sessionGoal = context?.sessionGoal;
  const text = clipText(sessionGoal?.text || analysis?.goalText || analysis?.goal || "", GOAL_TEXT_LIMIT);
  const doneStatus = status === "done" ? "done" : null;
  if (sessionGoal?.text) {
    return { text, status: sessionGoal.status === "done" || doneStatus === "done" ? "done" : "active", source: "session" };
  }
  return { text, status: doneStatus === "done" ? "done" : text ? "active" : "none", source: "task" };
}

/** goal.status must follow task.status (active/done; none when no goal text). */
export function syncGoalStatus(task) {
  if (!task || !task.goal || typeof task.goal !== "object") return false;
  const next = task.goal.text ? (task.status === "done" ? "done" : "active") : "none";
  if (task.goal.status === next) return false;
  task.goal = { ...task.goal, status: next };
  return true;
}

/** Explicit checklist changes reopen completed work, never move an archived card. */
export function reopenIfSubtasksUnfinished(task, previous = []) {
  if (task?.status !== "done" || !task.subtasks?.some(item => !item.done)) return false;
  if (task.archived) {
    // A legacy archive may already have open items. Permit removing/completing
    // them, not introducing new unfinished work. Match checklist text (not
    // session snapshot IDs, which may change); count duplicates defensively.
    const open = new Map();
    for (const item of previous) if (!item.done) open.set(item.text, (open.get(item.text) || 0) + 1);
    for (const item of task.subtasks) if (!item.done) {
      if (!open.get(item.text)) throw conflict(t("请先恢复归档任务再更改状态"));
      open.set(item.text, open.get(item.text) - 1);
    }
    return false;
  }
  task.status = "in_progress";
  task.completionBasis = null;
  delete task.needsAcceptanceReview;
  task.attention = null;
  syncGoalStatus(task);
  pushHistory(task, { kind: "status", from: "done", to: "in_progress", by: "user", note: t("子任务未完成，任务回到进行中") });
  return true;
}

/** v2 contract: progress follows subtask completion when subtasks exist. */
export function syncProgressFromSubtasks(task, { clearWhenEmpty = false } = {}) {
  if (!task || (task.lockedFields || []).includes("progress")) return false;
  const bounded = boundedTodoProgress(task);
  if (bounded) {
    if (task.progress === bounded.value) return false;
    task.progress = bounded.value;
    return true;
  }
  const pendingUserSeq = task.status !== "done" ? task.sessionContext?.pendingUserSeq || 0 : 0;
  const next = progressFromSubtasks(task.subtasks, pendingUserSeq);
  if (next === null) {
    if ((!clearWhenEmpty && !pendingUserSeq) || task.status === "done" || task.progress === null) return false;
    task.progress = null;
    return true;
  }
  if (task.progress === next) return false;
  task.progress = next;
  return true;
}

export function sessionPlaceholderTitle(sessionId) {
  return t("会话 {0}", [String(sessionId || "").slice(-6)]);
}

export function clippedTitleVariants(title) {
  const raw = typeof title === "string" ? title.trim() : "";
  if (!raw) return [];
  return [...new Set([raw, clipText(raw, 40), clipText(raw, 48), clipText(raw, TITLE_TEXT_LIMIT)])];
}

export function titlesAlign(left, right) {
  if (!left || !right) return false;
  const rightSet = new Set(clippedTitleVariants(right));
  return clippedTitleVariants(left).some((item) => rightSet.has(item));
}

export function isSourceSessionForTask(task, sessionId) {
  if (!task || !sessionId) return false;
  if (task.primarySessionId) return task.primarySessionId === sessionId;
  return task.sessions?.[0]?.id === sessionId;
}

export function lastAppliedSessionTitle(task, sessionId) {
  const entry = (task.sessions || []).find((session) => session.id === sessionId);
  return typeof entry?.title === "string" ? entry.title.trim() : "";
}

export function isAutoTrackedTitle(task, sessionId) {
  const current = typeof task.title === "string" ? task.title.trim() : "";
  if (!current) return true;
  if (current === sessionPlaceholderTitle(sessionId)) return true;
  const last = lastAppliedSessionTitle(task, sessionId);
  return Boolean(last) && titlesAlign(current, last);
}

export function canFollowSessionTitle(task, sessionId) {
  if (!task || task.origin === "manual") return false;
  if ((task.lockedFields || []).includes("title")) return false;
  if (!isSourceSessionForTask(task, sessionId)) return false;
  return isAutoTrackedTitle(task, sessionId);
}

export function canAnalysisUpdateTitle(task, meta, options = {}) {
  if (!task) return false;
  if ((task.lockedFields || []).includes("title")) return false;
  if (!isSourceSessionForTask(task, meta?.id)) return false;
  if (options.explicit) return true;
  if (task.origin === "manual") return false;
  if (task.origin === "auto") return true;
  return isAutoTrackedTitle(task, meta.id);
}

export function syncTaskTitleFromSession(task, meta) {
  if (!task || !meta) return false;
  const next = clipText(meta.title || "", TITLE_TEXT_LIMIT);
  if (!next || task.title === next) return false;
  if (!canFollowSessionTitle(task, meta.id)) return false;
  task.title = next;
  return true;
}

// Acceptance certifies the criteria at the time, not all future revisions.
// Keep the owner's column, locks, progress and prior history intact.
export function setTaskAcceptanceCriteria(task, value) {
  const previous = typeof task.acceptanceCriteria === "string" ? task.acceptanceCriteria.trim() : "";
  if (value === previous) return false;
  if (currentAcceptanceReceipt(task)) {
    task.needsAcceptanceReview = true;
    task.completionBasis = null;
  }
  task.acceptanceCriteria = value;
  if (!value && task.attention === "acceptance") task.attention = "review";
  return true;
}

export function mergeTaskInto(target, source, { state, touchTask }) {
  const beforeTarget = structuredClone(target);
  const deliverySeries = mergedDeliveries(target.deliverySeries, source.deliverySeries);
  const reported = [...new Set([...(target.reportedFiles || []), ...(source.reportedFiles || [])])];
  if (reported.length > 24) throw badRequest(t("合并后文件引用超过 24 条，请先精简引用。"));
  const pendingCapture = source.captureKey && source.attention === "acceptance";
  if (pendingCapture && target.status === "done") {
    throw conflict(t("来源任务仍有待验收结果，请先验收或选择未完成的目标任务。"));
  }
  const sessions = new Map((target.sessions || []).map((session) => [session.id, session]));
  for (const session of source.sessions || []) {
    if (!sessions.has(session.id)) sessions.set(session.id, session);
  }
  if (sessions.size > MAX_SESSIONS_PER_TASK) throw badRequest(t("合并后关联会话过多"));
  // A card can hold one pending turn, and a supporting session cannot own it.
  // Only migrate the exact receipt to its surviving primary; a merge is not a
  // review acknowledgement. Undo retains the original card snapshots.
  const primary = target.primarySessionId || source.primarySessionId || null;
  const sameReview = (a, b) => a.sessionId === b.sessionId && a.seq === b.seq && a.at === b.at && a.kind === b.kind;
  if ((source.review && (target.archived || source.review.sessionId !== primary || !sessions.has(primary) ||
        (target.review && !sameReview(target.review, source.review)))) ||
      (target.review && !target.primarySessionId && primary && target.review.sessionId !== primary)) {
    throw conflict(t("有待查看的会话结果无法保留在合并后的主会话。请先在原卡查看并确认已读，再合并。"));
  }
  // The normal evidence dedupe is correct within a card. An explicit merge
  // must not discard a different owner decision just because the label matches.
  const manualStates = new Map();
  for (const item of [...(target.subtasks || []), ...(source.subtasks || [])]) {
    if (!isUserSubtask(item)) continue;
    const text = clipText(typeof item.text === "string" ? item.text.trim() : "", SUBTASK_TEXT_LIMIT);
    if (!text) continue;
    const done = item.done === true;
    if (manualStates.has(text) && manualStates.get(text) !== done) {
      throw conflict(t("同名子任务「{0}」的勾选状态不同。请先核对两张卡的清单，再合并。", [text]));
    }
    manualStates.set(text, done);
  }
  const subtasks = mergeSubtasks(target.subtasks || [], source.subtasks || []);
  if (manualStates.size > MANUAL_SUBTASK_LIMIT) throw badRequest(t("合并后手动子任务过多"));
  const mergedIssues = mergeTaskIssues(target.issues, source.issues, [
    ...(target.resolvedIssues || []), ...(source.resolvedIssues || []),
  ]);
  const acceptanceCriteria = [...new Set([target.acceptanceCriteria, source.acceptanceCriteria].map(text => text?.trim()).filter(Boolean))].join("\n\n");
  if (acceptanceCriteria.length > ACCEPTANCE_TEXT_LIMIT) throw badRequest(t("合并后验收条件过长，请先精简验收条件"));
  if (target.projectId && source.projectId && target.projectId !== source.projectId) {
    throw badRequest(t("两张任务属于不同项目，请先调整项目归属"));
  }
  const notes = [...new Set([target.notes, source.notes].filter(Boolean))].join("\n\n");
  if (notes.length > NOTES_LIMIT) throw badRequest(t("合并后备注过长，请先精简备注"));
  target.projectId ||= source.projectId;
  const refs = normalizeRefs([...(target.externalRefs || []), ...(source.externalRefs || [])]);
  if (refs.length > REF_LIMIT) throw badRequest(t("此任务的本地会话已达上限"));
  if (refs.length) target.externalRefs = refs;
  const files = new Map([...(target.localFiles || []), ...(source.localFiles || [])].map((f) => [f.id, f]));
  if (files.size > FILE_LIMIT) throw badRequest(t("每项任务最多保存 12 份文件信息"));
  if (files.size) target.localFiles = [...files.values()];
  if (refs.length || files.size) {
    const hasDshSource = (task) => task.hasDshSource === true || (!task.externalRefs?.length && !task.localFiles?.length);
    if (hasDshSource(source) || hasDshSource(beforeTarget)) target.hasDshSource = true;
  }
  target.notes = notes;
  target.dueDate = [target.dueDate, source.dueDate].filter(Boolean).sort()[0] || null;
  if (source.followUpDate && (!target.followUpDate || source.followUpDate < target.followUpDate))
    target.followUpDate = source.followUpDate;
  setTaskAcceptanceCriteria(target, acceptanceCriteria);
  const nextSessions = [...sessions.values()].map(entry => ({ ...entry, linkedByUser: true }));
  // Merging two of three split siblings must not turn the surviving shared
  // primary into an exclusive manual claim. Never promote supporting claims.
  const effectivePrimary = primary || nextSessions[0]?.id;
  if (effectivePrimary && [target, source].every(card => !ownsNativeSession(card, effectivePrimary) ||
      implicitNativePrimary(card) === effectivePrimary) &&
      state.tasks.some(card => card !== target && card !== source && ownsNativeSession(card, effectivePrimary))) {
    const shared = nextSessions.find(row => row.id === effectivePrimary);
    if (shared) delete shared.linkedByUser;
  }
  if (nativeOwnershipConflict(state.tasks, { ...target, primarySessionId: primary, sessions: nextSessions }, source)) {
    throw conflict(t("合并会使一个 DSH 会话同时属于多张卡。请先核对其他卡片的来源并解除重复关联。"));
  }
  target.sessions = nextSessions;
  if (deliverySeries?.length) target.deliverySeries = deliverySeries;
  target.primarySessionId ||= source.primarySessionId;
  if (!target.review && source.review) target.review = { ...source.review };
  // A supporting session contributes evidence, not live status or a failed
  // turn for a different primary. Older missing context remains unknown.
  target.sessionContext = [beforeTarget.sessionContext, source.sessionContext]
    .find(context => effectivePrimary && context?.sessionId === effectivePrimary) || null;
  target.goal = target.goal?.text ? target.goal : source.goal;
  target.evidence = mergeTaskEvidence(target.evidence, source.evidence);
  target.keyFacts = mergeKeyFacts(target.keyFacts, source.keyFacts);
  target.subtasks = subtasks;
  if (reported.length) target.reportedFiles = reported;
  // Keep each reviewed watermark in order so undo can verify both cards.
  if (source.captureKey) setCaptureLinks(target, [...captureLinks(target), ...captureLinks(source)]);
  if (pendingCapture) target.attention = "acceptance";
  target.artifacts = mergeArtifacts(target.artifacts, source.artifacts);
  target.issues = mergedIssues.issues;
  target.resolvedIssues = mergedIssues.resolvedIssues;
  // A protected category can also be deliberately empty. A supporting card
  // must not silently move the survivor into a hidden category.
  if (!target.lockedFields?.includes("tags")) {
    target.tags = [...new Set([...(target.tags || []), ...(source.tags || [])])].slice(0, TAG_LIMIT);
  }
  const importedTags = source.tags?.some(tag => tag.trim() && target.tags?.includes(tag));
  // Status and numeric progress belong to the surviving card. Neither is
  // imported from the supporting card, so its locks must not freeze them.
  const importedLocks = (source.lockedFields || []).filter(field =>
    field !== "status" && field !== "progress" && (field !== "tags" || importedTags));
  target.lockedFields = [...new Set([...(target.lockedFields || []), ...importedLocks])];
  target.nextSteps = [...new Set([...(target.nextSteps || []), ...(source.nextSteps || [])])].slice(0, NEXTSTEP_LIMIT);
  target.milestones = dedupeByText([...(target.milestones || []), ...(source.milestones || [])], MILESTONE_LIMIT);
  target.lastActivityAt = Math.max(target.lastActivityAt || 0, source.lastActivityAt || 0);
  target.origin = target.origin === "auto" ? "auto+edited" : target.origin;
  reopenIfSubtasksUnfinished(target, beforeTarget.subtasks || []);
  syncProgressFromSubtasks(target);
  syncGoalStatus(target);
  refreshSessionEvidenceCounts(target);
  touchTask(target);
  pushHistory(target, { kind: "merge", by: "user", note: t("合并任务：{0}", [source.title]) });
  state.recovery.push({
    task: source,
    kind: "merge",
    at: new Date().toISOString(),
    beforeTarget,
    targetUpdatedAt: target.updatedAt,
  });
  state.tasks = state.tasks.filter((task) => task.id !== source.id);
  return target;
}
