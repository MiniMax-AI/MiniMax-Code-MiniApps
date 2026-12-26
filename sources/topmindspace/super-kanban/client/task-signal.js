// A file can be inspected while the result is still unverified. Keep the
// explicit human decision available in the drawer, away from bulk acceptance.
function pendingProgressReview(task) {
  const context = task.sessionContext;
  if (!context || task.status === "done" || (task.primarySessionId && context.sessionId !== task.primarySessionId)) return null;
  if (context.verificationPending) return { kind:"review", label:t("待验证"), text:t("补齐验证并核对结果"), rank:2 };
  if (context.progressUnconfirmed) return { kind:"review", label:ATTENTION_LABELS.review, text:t("本轮已结束，任务完成情况待确认"), rank:2 };
  return null;
}

function deliveryActionLabel(version) {
  return version.state === "revise" ? t("查看修改意见") : t("查看版本");
}

function deliveryActionText(version) {
  const values = [version.name, version.number];
  return version.state === "revise" ? t("{0} 第 {1} 版需修改", values) :
    version.state === "changed" ? t("{0} 第 {1} 版来源有变化", values) : t("{0} 第 {1} 版待核对", values);
}

function taskFollowUpDue(task, today) {
  return !task.archived && task.status !== "done" && !!task.followUpDate &&
    task.followUpDate <= today && !!reviewDate(task.followUpDate);
}

function taskSignal(task, index, now) {
  const signal = taskFollowUp(task, index, now);
  if (task.archived || !task.deliverySeries?.length) return signal;
  const versions = deliveryActions(task);
  if (!versions.length) return signal;
  // Preserve approval, deadline, blocker and task-review priorities. The
  // version queue is independent and can outlive a task-level receipt.
  return signal ? { ...signal, versions } : {
    kind: "version", label: t("待处理版本"), text: deliveryActionText(versions[0]), rank: 2, versions,
  };
}

function taskFollowUp(task, index, now) {
  if (task.archived) return null;
  const pending = task.pendingSessions || [];
  if (pending.length === 1) return { label: pending[0].label, text: pending[0].title, rank: 0 };
  if (pending.length > 1) return { label: t("{0} 个会话待处理", [pending.length]), rank: 0 };
  if (task.writeOverlap) return { label: t("可能同时修改"), text: task.writeOverlap.path, rank: 1 };
  const running = task.runningSessions ?? Number(Boolean(task.sessionContext?.isLive));
  const revised = task.needsAcceptanceReview === true && !running && !taskRunningLabel(task)
    ? { kind: "acceptance", label: t("待重新验收"), text: t("验收条件已变更，需重新验收。"), rank: 2 } : null;
  if (task.status === "done") return revised;
  let missingDependency = false;
  for (const link of task.relations || []) {
    if (link.type !== "depends_on") continue;
    const target = index.get(link.taskId);
    if (!target || target.id === task.id) { missingDependency = true; continue; }
    if (target.status !== "done") return { kind: "dependency", label: t("等待依赖"), text: target.title,
      taskId: target.id, rank: 1 };
  }
  // A stale reference is worth showing, but never hides a prerequisite we can open.
  if (missingDependency) return { kind: "dependency", label: t("等待依赖"), text: t("关联任务不可用"), rank: 1 };
  const issue = task.issues?.find((item) => item.severity === "high") || task.issues?.[0];
  if (!hasPendingSessionTurn(task) && !task.sessionContext?.isLive) {
    // A merged card can still have an open issue from a supporting session.
    // Require evidence for that exact session before overriding the primary.
    const context = task.sessionContext;
    const source = context?.sessionId || task.primarySessionId;
    const matching = context?.lastTurnEnd === "error" && source && task.issues?.find(item => item.sessionId === source);
    const recorded = context?.lastTurnEnd === "error" && (!task.primarySessionId || source === task.primarySessionId || matching);
    const live = task.failedSessionIds?.length && task.issues?.find(item => item.sessionId && task.failedSessionIds.includes(item.sessionId));
    if (recorded || live) {
      const failure = recorded ? matching || (issue?.sessionId ? null : issue) : live;
      return { kind: "failed", label: t("执行失败"), text: failure?.text || task.ai?.reason,
        sessionId: recorded ? source : live.sessionId, rank: 1 };
    }
  }
  // A routine blocker must not turn a request for a reply into a
  // deferrable suggestion. Keep critical issues and live work visible.
  const waiting = !running && task.attention === "waiting_user";
  if ((task.status === "blocked" || issue) && (!waiting || issue?.severity === "high")) {
    return { kind: issue ? "issue" : "blocked", label: t("待处理问题"), text: issue?.text || task.nextSteps?.[0], rank: 1 };
  }
  // Moving a card clears attention but does not complete its verification.
  // Avoid offering one-click re-acceptance before the checks are finished.
  if (!running && (revised || task.attention === "review" || task.attention === "acceptance" ||
      (!task.attention && task.status === "in_progress" && task.sessionContext?.verificationPending))) {
    const review = pendingProgressReview(task);
    if (review) return review;
  }
  if (revised) return revised;
  if (!running && ["review", "acceptance"].includes(task.attention)) {
    const delivery = primaryArtifactOf(artifactsOf(task));
    const deliverable = delivery?.kind === "deliverable" ? delivery : null;
    const ready = deliverable || task.attention === "acceptance";
    return { kind: ready ? "acceptance" : "review", label: ready ? t("待验收") : ATTENTION_LABELS.review, text: deliverable?.name || task.ai?.reason, rank: 2 };
  }
  if (!running && Object.hasOwn(ATTENTION_LABELS, task.attention)) {
    return { kind: task.attention, label: ATTENTION_LABELS[task.attention], text: task.nextSteps?.[0] || task.ai?.reason, rank: task.attention === "waiting_user" ? 1 : 2 };
  }
  const today = localDateKey(now);
  if (task.dueDate && task.dueDate <= today) {
    return { kind: "due", label: task.dueDate < today ? t("已逾期") : t("今天到期"), text: task.dueDate, rank: 2 };
  }
  if (taskFollowUpDue(task, today)) {
    return { kind: "followup", label: t("跟进提醒"), text: task.followUpDate, rank: 2 };
  }
  if (!running && !hasPendingSessionTurn(task) && task.status === "in_progress" && !reviewDate(task.followUpDate)) {
    const at = taskActivityAt(task, now);
    if (at && now - at >= 7 * 86400000)
      return { kind: "quiet", label: t("久未更新"), text: t("上次活动 {0}", [localDateKey(at)]), rank: 3 };
  }
  return null;
}


// A board card and a list row must report the same evidence. A fresh turn can have
// its own numeric estimate, but the previous turn's checklist cannot stand in for it.
function taskOverviewProgress(task, items = subtasksOf(task)) {
  if (statusOf(task) === "done") return null;
  const number = pct(task.progress);
  if (number !== null && task.lockedFields?.includes("progress")) return { value:number, label:taskProgressLabel(task), checklist:false };
  const bounded = boundedTodoProgress(task);
  if (bounded) return bounded.value === null && !task.sessionContext?.verificationPending ? null :
    { value: bounded.value, label: taskProgressLabel(task), checklist: true };
  if (items.length && !hasPendingSessionTurn(task)) {
    const done = items.filter(item => item.done).length;
    return { value: Math.round(100 * done / items.length), label: t("子任务 {0}/{1}", [done, items.length]), checklist: true };
  }
  return number === null ? null : { value: number, label: taskProgressLabel(task), checklist: false };
}

// Manual Done and explicit Accept share a historical completion basis but do
// not imply the same action or receipt.
function manualCompletionInfo(task) {
  if (task.status !== "done" || task.completionBasis !== "user" || task.needsAcceptanceReview === true) return null;
  const verified = isAccepted(task);
  return { verified, label: verified ? t("已人工验收") : t("手动标记完成") };
}

function reviewedBatchPayload(tasks, payload) {
  // A legacy card without a creation timestamp must not target a newly
  // created replacement. Preserve the absence explicitly across JSON.
  return { ...payload, expectedCreatedAts: Object.fromEntries(tasks.map(task => [task.id, task.createdAt ?? null])) };
}

async function submitAcceptance(taskOrSelection, payload) {
  const group = Array.isArray(taskOrSelection);
  const needsGuard = (group ? taskOrSelection : [taskOrSelection]).some(task =>
    task.status === "done" && task.completionBasis === "user" && !isAccepted(task));
  if (group) {
    payload = reviewedBatchPayload(taskOrSelection, payload);
  } else {
    payload = { ...payload, expectedCreatedAt: taskOrSelection.createdAt ?? null };
  }
  try { return await command(needsGuard ? "task.confirmCompleted" : group ? "task.batch" : "task.accept", payload); }
  catch (error) {
    if (needsGuard && error.code === "unknown-op") throw new Error(t("当前版本不能记录这次验收。请重启并更新看板后重试。"));
    throw error;
  }
}

// A reading cue on the card, not an attention-queue entry or permission to accept.
// Historical imports and records with no completion evidence don't claim a new delivery.
function sessionCompletionLabel(task) {
  if (task.status !== "done" || task.needsAcceptanceReview || isAccepted(task)) return "";
  return ["session_goal", "session_todos"].includes(task.completionBasis) ? t("会话已完成，未经人工验收") : "";
}

// Activity can come from any linked session. A quiet supporting session (even
// an archived one) must not replace the primary session's own last-turn state.
const SESSION_STATE_RANK = Object.freeze({ pending: 0, running: 1, estimated: 2, error: 3 });

function sessionLiveState(task, host, options = null) {
  const sessions = Array.isArray(task?.sessions) ? task.sessions.filter(item => item?.id) : [];
  const primaryId = task?.primarySessionId || task?.sessionContext?.sessionId || sessions[0]?.id;
  const context = !task?.sessionContext?.sessionId || task.sessionContext.sessionId === primaryId ? task?.sessionContext : null;
  const links = new Map();
  if (primaryId) links.set(primaryId, context?.title || "");
  for (const { id, title } of sessions) links.set(id, title || links.get(id) || "");
  if (!links.size) {
    // External tools have no DSH channel. Suppress their badge entirely.
    return { kind: task?.externalRefs?.length ? "unknown" : "none", label: "", tooltip: "", count: 0, sessions: [] };
  }

  const pending = new Map((task.pendingSessions || []).filter(item => item?.id).map(item => [item.id, item]));
  const running = new Set(task.runningSessionIds || []);
  const idle = new Set(task.idleSessionIds || []);
  const failed = new Set(task.failedSessionIds || []);
  const liveChannel = Array.isArray(task.runningSessionIds);
  const inspect = (id, title) => {
    const row = (kind, label) => ({ id, title, kind, label });
    const request = pending.get(id);
    if (request) {
      const priority = typeof INTERACTION_PRIORITY === "object" && Object.hasOwn(INTERACTION_PRIORITY, request.kind)
        ? INTERACTION_PRIORITY[request.kind] : 9;
      return { ...row("pending", request.label || t("待你处理")), priority };
    }
    const snapshot = id === primaryId ? context : null;
    if (running.has(id) || (!liveChannel && snapshot?.isLive && !snapshot.estimated)) return row("running", t("会话运行中"));
    if (typeof archiveSessionState === "function" && archiveSessionState(host, id) === "archived") return row("archived", t("会话已归档"));
    if (failed.has(id)) return row("error", t("上一轮出错"));
    // Missing status does not establish inactivity or deletion. Do not let
    // an old scan make an unavailable linked session look finished.
    if (liveChannel && !idle.has(id)) return row("unknown", t("会话状态未知"));
    if (!liveChannel && snapshot?.isLive && snapshot.estimated) return row("estimated", t("可能运行中"));
    // A follow-up can arrive after the recorded turn end and before a new
    // turn starts. Its result is not the previous turn's result.
    switch (snapshot?.pendingUserSeq > 0 ? null : snapshot?.lastTurnEnd) {
      case "error": return row("error", t("上一轮出错"));
      case "interrupted":
      case "aborted": return row("interrupted", t("上一轮中断"));
      case "completed": return row("completed", t("上一轮已完成"));
      default: return idle.has(id) ? row("idle", t("会话空闲")) : row("unknown", t("会话状态未知"));
    }
  };

  const target = options?.sessionId;
  const entries = target ? [inspect(target, links.get(target) || "")] : Array.from(links, ([id, title]) => inspect(id, title));
  // Stable sorting preserves the primary session first for all quiet states.
  entries.sort((a, b) => (SESSION_STATE_RANK[a.kind] ?? 4) - (SESSION_STATE_RANK[b.kind] ?? 4)
    || (a.priority ?? 9) - (b.priority ?? 9));
  const first = entries[0], kind = first.kind;
  const count = entries.filter(item => item.kind === kind).length;
  const label = count > 1 && kind === "pending" ? t("{0} 个会话待处理", [count])
    : count > 1 && kind === "running" ? t("{0} 个会话运行中", [count]) : first.label;
  const headline = kind === "estimated" ? t("可能运行中（推测，宿主未提供实时状态）") : label;
  const tooltip = entries.length === 1
    ? [headline, first.title].filter(Boolean).join(" · ")
    : [headline, ...entries.map(item => [item.label, item.title].filter(Boolean).join(" · "))].join("\n");
  return { kind, label, tooltip, count, sessions: entries };
}
