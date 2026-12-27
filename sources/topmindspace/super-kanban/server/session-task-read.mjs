/** Small board projections for transcript-backed commands. Parsed transcripts never cross worker IPC. */
import { analyzeSessionRules, inferStatus, isCasualConversation, isSmallForAutoAi, normalizeAnalysis, pendingUserSequence, progressSignals } from "./analyzer-rules.mjs";
import { clipText } from "./http.mjs";
import { EVIDENCE_QUOTE_LIMIT } from "./store.mjs";
import { completeTodoSeq, currentTurnEnd, latestOwnerIntentSeq, LOCAL_SUBTASK_LIMIT, turnOutcome } from "./sessions.mjs";

export function compactTaskMeta(source, parsed) {
  const meta = { ...source.metaFromParsed(parsed), pendingUserSeq: pendingUserSequence(parsed) };
  Object.assign(meta, progressSignals(parsed));
  meta.smallForAutoAi = meta.discussionTurn || isSmallForAutoAi(parsed, meta);
  if (meta.origin === "subagent" && meta.parentSession) meta.childEvidence = {
    quote: clipText(parsed.lastAssistantText?.text || "", EVIDENCE_QUOTE_LIMIT), deliveries: parsed.deliverables.length,
  };
  return meta;
}

export function mapTurnEndKind(kind) {
  if (kind == null) return null;
  return kind === "aborted" ? "interrupted" : turnOutcome(kind);
}

export function sessionContextFromMeta(meta, parsed = null) {
  if (!meta) return null;
  const lastTodo = parsed?.todoSnapshots?.[parsed.todoSnapshots.length - 1];
  const parsedCounts = lastTodo
    ? (() => {
        const total = lastTodo.todos.length;
        const done = lastTodo.todos.filter((todo) => todo.status === "completed").length;
        return { todoTotal: total, todoDone: done };
      })()
    : null;
  const todoCounts = meta.todoCounts || { total: 0, completed: 0 };
  const pending = parsed ? pendingUserSequence(parsed) : meta.pendingUserSeq || 0;
  const todoTotal = parsedCounts ? parsedCounts.todoTotal : todoCounts.total || 0;
  const start = parsed ? parsed.turnStarts?.at(-1)?.seq : meta.lastTurnStartSeq;
  const intent = parsed ? latestOwnerIntentSeq(parsed) : meta.lastOwnerIntentSeq || 0;
  const todoSeq = lastTodo?.seq ?? meta.lastTodoSeq ?? 0;
  const fresh = todoSeq > Math.max(start || 0, pending, intent);
  const partial = parsed ? lastTodo?.incomplete : meta.todoSnapshotIncomplete;
  return {
    sessionId: meta.id,
    title: (parsed && parsed.title) || meta.title || "",
    isLive: parsed ? Boolean(parsed.isLive) : Boolean(meta.isLive),
    turnCount: parsed ? parsed.turnCount : meta.turnCount || 0,
    lastTurnEnd: mapTurnEndKind(currentTurnEnd(parsed ?? meta)?.kind),
    lastActivityAt: parsed ? parsed.lastActivityAt : meta.lastActivityAt || 0,
    lastEventSeq: parsed ? parsed.lastEvent?.seq || 0 : meta.lastEventSeq || 0,
    pendingUserSeq: pending,
    previousChecklist: todoTotal > 0 && todoSeq < intent,
    verificationPending: meta.verificationPending === true,
    todoCoverage: fresh && (partial || todoTotal > LOCAL_SUBTASK_LIMIT) ? (partial ? "partial" : "clipped") : null,
    todoTotal,
    todoDone: parsedCounts ? parsedCounts.todoDone : todoCounts.completed || 0,
  };
}

function checklistContext(meta, parsed, rule, subtasks) {
  const context = sessionContextFromMeta(meta, parsed);
  context.verificationPending = Boolean(rule?.verificationPending);
  context.progressUnconfirmed = Boolean(rule?.progressUnconfirmed);
  // Text is clipped before the card deduplicates it. Even a short plan can
  // therefore need the original source counts rather than the visible rows.
  if (!context.todoCoverage && subtasks.length > 1 && new Set(subtasks.map(item => item.text)).size < subtasks.length &&
      completeTodoSeq(parsed, { pendingUserSeq: context.pendingUserSeq })) context.todoCoverage = "clipped";
  return context;
}

/** Deterministic v2 task context for one session (no LLM tokens). */
export function buildV2Context(source, parsed, meta, rule) {
  const subtasks = source.extractSubtasks(parsed);
  return {
    sessionId: parsed.id,
    sessionTitle: parsed.title,
    // Deliberately no parsed log, message array or timeBySeq here: scan
    // jobs keep this small projection until the (later) board-apply phase.
    workspaceId: meta?.workspaceId || null,
    workspaceTitle: meta?.workspaceTitle || null,
    workspacePath: meta?.workspacePath || null,
    attention: rule?.attention,
    ruleStatus: rule?.status,
    ruleReason: rule?.reason,
    revisedGoalSeq: rule?.revisedGoalSeq || 0,
    completionBasis: rule?.completionBasis,
    artifacts: source.extractArtifacts(parsed, { workspacePath: meta?.workspacePath }),
    subtasks,
    todoSnapshotSeq: completeTodoSeq(parsed, { pendingUserSeq: rule?.pendingUserSeq || 0 }),
    sessionContext: checklistContext(meta, parsed, rule, subtasks),
    sessionGoal: parsed.goal?.text
      ? { text: parsed.goal.text, status: parsed.goal.status || "active" }
      : null,
  };
}


/** All parser, rules, digest and quote-lookup work stays in the same bounded read lane. */
export function readTaskProjection(source, task) {
  const { meta } = task;
  // A model answer refers to one exact log, even if the worker's 1-entry LRU
  // has since evicted it. Never attach references from a newer version.
  if (task.expectedSig && source.fileSigKey(meta.file, meta.id) !== task.expectedSig) return { changed: true };
  if (task.kind === "taskVersion") return {};
  const parsed = source.loadParsed(meta);
  let result;
  if (task.kind === "scanDigest") {
    result = { digest: source.buildDigest(parsed, { workspaceTitle: meta.workspaceTitle, baselineSeq: task.baselineSeq || 0 }) };
  } else if (task.kind === "taskTodos") {
    const todos = source.extractSubtasks(parsed, { forceAll: true });
    const rule = inferStatus(parsed);
    result = { todos, todoSnapshotSeq: completeTodoSeq(parsed, { forceAll: true }),
      context: checklistContext(meta, parsed, rule, todos),
      ruleStatus: rule.status, ruleReason: rule.reason, attention: rule.attention, discussionTurn: rule.discussionTurn };
  } else {
    const parsedMeta = task.kind === "taskCitations" ? null : compactTaskMeta(source, parsed);
    const casual = parsedMeta && (parsedMeta.discussionOnly || isCasualConversation(parsed));
    if (task.kind === "scanRules" && (task.withPlan === false || !parsedMeta.hasUserMessages || parsedMeta.origin !== "main" || parsedMeta.delegatedTask)) {
      result = { parsedMeta, casual }; // child evidence/maintenance metadata needs no task, quote lookup or artifact scan
    } else if (task.kind === "taskCitations") {
      const evidence = { ...parsed, evidence: source.collectEvidence(parsed) };
      result = { analyses: task.tasks.map((raw) => normalizeAnalysis(raw, evidence, { engine: "llm", model: task.model })).filter(Boolean) };
    } else {
      const evidence = { ...parsed, evidence: source.collectEvidence(parsed) };
      const rules = analyzeSessionRules(evidence, { workspaceTitle: meta.workspaceTitle,
        workspacePath: meta.workspacePath, maxTasks: task.maxTasks });
      result = { parsedMeta, casual, rules,
        context: buildV2Context(source, evidence, meta, rules.tasks[0]),
        digest: task.withDigest ? source.buildDigest(parsed, { workspaceTitle: meta.workspaceTitle, baselineSeq: 0 }) : "" };
    }
  }
  return source.fileSigKey(meta.file, meta.id) === parsed.sigKey && (!task.expectedSig || task.expectedSig === parsed.sigKey)
    ? { ...result, sigKey: parsed.sigKey } : { changed: true };
}
