// View-specific defaults are projections. Visiting Today or Files must not
// erase the task query, archive preference, or timeline's event range.
function taskViewFilters(saved, mode, standalone) {
  let result = saved;
  if (standalone && mode !== "timeline" && saved.activity !== "all") result = { ...result, activity: "all" };
  if (mode === "artifacts" && saved.query) return { ...result, query: "" };
  if (mode === "today" && (saved.showArchived || saved.onlyArchived)) {
    return { ...result, showArchived: false, onlyArchived: false };
  }
  return result;
}

// Count the destination, not the source view. Usually the two share the
// same rows. A scan, timeline or file search can have different constraints.
function attentionTaskCount(tasks, visible, filters, target, scan, sessionId, currentOnly, matchesSearch, historicalIds, signals) {
  if (!signals.size) return 0;
  let count = 0;
  if (filters === target && !scan) {
    for (const task of visible) if (signals.has(task.id)) count++;
    return count;
  }
  const matches = boardTaskMatcher(target, sessionId, currentOnly, null, matchesSearch);
  for (const task of tasks) {
    if (!signals.has(task.id) || (task.archived && !target.showArchived)) continue;
    if (target.activity !== "all" && historicalIds.has(task.id) !== (target.activity === "history")) continue;
    if (matches(task)) count++;
  }
  return count;
}

// These are search results, never extra plan items or pending decisions.
function otherTaskMatches(tasks, rows) {
  if (tasks.length === rows.length) return [];
  const displayed = new Set(rows.map(task => task.id));
  const preview = [];
  for (const task of tasks) {
    if (!displayed.has(task.id)) preview.push(task);
    if (preview.length === 3) break;
  }
  return preview;
}

function OtherMatches({ preview, count, total, mode, scopeContext, onOpen, onList }) {
  const label = mode === "today" ? t("今日计划外还有 {0} 项匹配", [count]) : t("待处理列表外还有 {0} 项匹配", [count]);
  return h("section", { className: "sk-other-matches", "aria-label": label },
    h("div", null, h("strong", { role: "status" }, label),
      h("button", { className: "sk-text sk-show-matches", type: "button", onClick: onList }, t("在列表查看全部 {0} 项", [total]))),
    preview.map(task => h("button", { key: task.id, type: "button", className: "sk-match-open",
      "aria-haspopup": "dialog", onClick: () => onOpen(task) },
      h("span", { title: task.title }, task.title),
      h("small", null, [taskScopeLabel(task, scopeContext), task.archived ? t("已归档") : STATUS_META[statusOf(task)].label]
        .filter(Boolean).join(" · ")))));
}

// Read-only inputs for the brief and project reviews. Apply the same evidence
// policy as the file catalog, including unverified and retired references.
// Never use this projection as a mutation payload or an acceptance guard.
function reviewEvidence(task, tools) {
  if (!tools?.length) return task;
  const scoped = { ...task, reviewTools: tools, artifacts: tools.includes("dsh") ? task.artifacts : [],
    reportedFiles: [], localFiles: task.localFiles?.filter(file => tools.includes(file.tool)) };
  if (task.deliverySeries?.length) {
    const inventory = deliveryEvidence(scoped);
    scoped.deliverySeries = task.deliverySeries.filter(series => inventory.has(series.key));
  }
  return scoped;
}

function reviewSignals(all, tasks, tools, index, now) {
  if (!tools?.length) return all;
  const scoped = new Map(all);
  for (const task of tasks) {
    const original = all.get(task.id);
    if (!original || (!original.versions?.length && (!task.artifacts?.length || tools.includes("dsh")))) continue;
    const signal = taskSignal(reviewEvidence(task, tools), index, now);
    if (!signal) scoped.delete(task.id);
    else if (original.versions?.length > (signal.versions?.length || 0)) scoped.set(task.id, { ...signal, hasHiddenVersions: true });
    else scoped.set(task.id, signal);
  }
  return scoped;
}

// The card still has a blocker, but a hidden prerequisite's name and
// direct shortcut do not belong in summaries or project suggestions.
function visibleDependencySignals(signals, index, hiddenTags, onlyHidden) {
  if (!hiddenTags.length) return signals;
  const included = tagVisibility({ hiddenTags, onlyHidden });
  const scoped = new Map(signals);
  for (const [id, signal] of signals) {
    if (signal.kind !== "dependency" || !signal.taskId) continue;
    const target = index.get(signal.taskId);
    if (!target || !included(target)) scoped.set(id, { ...signal, text: "", taskId: null });
  }
  return scoped;
}
