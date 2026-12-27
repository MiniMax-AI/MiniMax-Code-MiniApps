// Proposal state is private to one review. The outgoing write is derived from
// the reviewed snapshot only, never from the current filter or newest event.
// Number collisions before filtering or ranking the choices. Labels are
// presentation only, never used for a task title, lookup, or write receipt.
function reviewNameMap(items, nameOf = item => item.name) {
  const rows = items.map(item => ({ id: item.id, name: nameOf(item) }));
  const labels = typeof briefProjectLabels === "function" ? briefProjectLabels(rows) : rows.map(row => row.name);
  return new Map(rows.map(({ id }, i) => [id, labels[i]]));
}

function sameReviewTime(task, row) {
  if (!task || !Number.isSafeInteger(row.stamp) || row.stamp <= 0) return false;
  // An activity time or another link's receipt is not evidence of a prior review.
  return row.stamp === (row.key ? captureLinks(task).find(link => link.key === row.key)?.stamp
    : task.sessions?.find(link => link.id === row.id)?.inboxStamp);
}

function sessionDraft(result, projectId) {
  const { task, insight, row } = result;
  return { ...result, fixed: !!task, projectId, title: insight.title, goal: insight.goal, criteria: insight.criteria,
    status: task?.status || (insight.status === "done" ? "in_progress" : insight.status),
    summary: insight.summary, steps: insight.nextSteps.join("\n"), priority: insight.priority,
    files: sameReviewTime(task, row) ? [] : insight.artifacts.map(file => file.ref),
    selectedSteps: [], applyDate: false, dirty: false };
}

function sessionTitleKey(value) {
  return (value || "").normalize("NFKC").replace(/\s+/g, "").toLowerCase();
}

function similarSessionTitles(source, title) {
  return !!(source && title && (source === title ||
    (Math.min(source.length, title.length) >= 4 && (source.includes(title) || title.includes(source)))));
}

// Rank explicit destinations locally. Even an exact title match never
// preselects a task. No following turn may silently change the destination.
function sessionTargets(tasks, row, standalone, projectId) {
  const source = sessionTitleKey(row.title), options = [];
  for (const task of tasks) {
    if (task.archived || task.status === "done") continue;
    const count = standalone ? captureLinks(task).length : (task.sessions || []).length;
    if (count >= CAPTURE_LINK_LIMIT) continue;
    const title = sessionTitleKey(task.title);
    const match = similarSessionTitles(source, title);
    options.push({ task, count, match, title, rank: (match ? 2 : 0) + (projectId && projectId === task.projectId ? 1 : 0) });
  }
  return options.sort((a, b) => b.rank - a.rank);
}

// A title supplied by the user, earlier context or AI can differ from the
// chat title. Only surface a single eligible, visible card in the chosen
// project. Keep ambiguous matches in the explicit destination picker.
function suggestedSessionTarget(choices, visible, title, projectId) {
  const source = sessionTitleKey(title);
  if (!source || !visible?.size) return null;
  let found = null;
  for (const option of choices) {
    const current = visible.get(option.task.id);
    if (!current || current.createdAt !== option.task.createdAt || current.updatedAt !== option.task.updatedAt ||
        (projectId && option.task.projectId !== projectId) ||
        !similarSessionTitles(source, option.title)) continue;
    if (found) return null;
    found = option.task;
  }
  return found;
}

function sessionChange(draft, stepLimit) {
  const { row, insight, task, summary, steps, status, files } = draft;
  const existing = task?.notes || "";
  const extra = reviewAdditions(task, summary, steps.split("\n"));
  const next = extra.steps.length && t("下一步") + "\n" + extra.steps.join("\n");
  // Equal timestamps can mean either a different reply or a deliberate
  // edit at save time. Keep differing text visible for explicit selection.
  const revisit = draft.fixed && sameReviewTime(task, row);
  const confirm = [], additions = [];
  const append = (text, key, extracted, approved) => {
    if (!text || ("\n\n" + existing + "\n\n").includes("\n\n" + text + "\n\n")) return;
    if (revisit && extracted) {
      confirm.push(key);
      if (!approved) return;
    }
    additions.push(text);
  };
  append(extra.additions.join("\n\n"), "summary", summary === insight.summary ||
    (draft.modelKeys?.includes("summary") && summary === draft.model.summary), draft.includeSummary);
  append(next, "steps", steps === insight.nextSteps.join("\n") ||
    (draft.modelKeys?.includes("steps") && steps === draft.model.nextSteps.join("\n")), draft.includeSteps);
  const notes = [existing, ...additions].filter(Boolean).join("\n\n");
  const reportedFiles = [...new Set([...(task?.reportedFiles || []), ...files])];
  const requested = !!insight.review || insight.status === "done";
  const pendingReview = !!row.key && task?.attention === "acceptance" && !requested;
  const confirmReview = revisit && !!row.key && requested && task.attention !== "acceptance";
  const linking = !!task && !draft.fixed;
  const capture = row.key ? { captureKey: row.key, captureStamp: row.stamp,
    ...(linking && task.captureKey ? { appendCapture: true } : {}),
    captureReview: (requested && (!confirmReview || !!draft.includeReview)) || (pendingReview && !draft.dismissReview) } : {};
  const patch = { ...capture, notes, reportedFiles, status };
  if (!row.key && (linking || ((row.stamp || row.version) && (!task || task.sessions?.some(link => link.id === row.id))))) {
    patch.sessionId = row.id;
    if (row.stamp) patch.inboxStamp = row.stamp;
    if (row.version) patch.inboxVersion = row.version;
  }
  const choices = stepLimit > 0 ? sessionStepChoices(steps.split("\n"), task?.subtasks || []) : [];
  const occupied = (task?.subtasks || []).filter(item => item.source === "manual" || item.doneByUser).length;
  const available = Math.min(5, Math.max(0, (stepLimit || 0) - occupied));
  const approved = choices.filter(choice => !choice.reason && draft.selectedSteps.includes(choice.text)).map(item => item.text);
  if (approved.length) {
    patch.reviewedSteps = approved;
    if (!row.key && task) patch.sessionId = row.id;
  }
  if (draft.applyDate && insight.dueDate && task?.dueDate !== insight.dueDate) patch.dueDate = insight.dueDate;
  const op = !task ? "task.create" : linking && !row.key ? "task.captureSession" : "task.update";
  const payload = task ? { id: task.id, expectedUpdatedAt: task.updatedAt, patch,
    ...(op === "task.captureSession" ? { sessionId: row.id } : {}) } : {
    ...patch, requestId: draft.requestId, title: draft.title, priority: draft.priority, goal: draft.goal,
    acceptanceCriteria: draft.criteria, projectId: draft.projectId, ...(!row.key ? { sessionId: row.id } : {}),
  };
  const newFiles = reportedFiles.filter(ref => !task?.reportedFiles?.includes(ref));
  // A new review timestamp is a real write. A repeated read of a saved
  // reply is not, unless the user actually changes the card.
  const unchanged = !!task && draft.fixed && status === task.status && !additions.length && !newFiles.length &&
    !approved.length && !patch.dueDate && (!row.key || patch.captureReview === (task.attention === "acceptance"));
  const checkAgain = confirm.length > 0 || confirmReview || (revisit && insight.artifacts.some(file => !task.reportedFiles?.includes(file.ref)));
  const noWrite = unchanged && (!row.stamp || revisit);
  return { op, payload, pendingReview, additions, choices, available, approved, newFiles, patch, confirm, confirmReview, checkAgain,
    noWrite, duplicate: noWrite && !checkAgain, reviewOnly: unchanged && !noWrite,
    tooLong: notes.length > 4000 || reportedFiles.length > 24 || approved.length > available };
}

// Re-read the same reply after a pause or a conflict. Explicit edits win over
// freshly extracted wording. A changed source never opts into new dates, file
// references, status changes or another destination on the user's behalf.
function refreshSessionDraft(draft, result, latest = draft.task) {
  const { row, insight } = result;
  if (draft.row.id !== row.id || draft.row.key !== row.key) return null;
  if (draft.fixed && (!result.task || !sameTaskChoice(result.task, draft.task))) return null;
  if (!draft.fixed && result.task) return null;
  if (draft.task) {
    const task = draft.fixed ? result.task : latest;
    if (!sameTaskChoice(task, draft.task) || task.archived || task.status === "done") return null;
    // An explicit recheck may advance the same task. Keep written text,
    // but require a fresh decision for status, date and checklist changes.
    if (task.updatedAt !== draft.task.updatedAt) draft = { ...draft, task, status: task.status,
      selectedSteps: [], applyDate: false, dismissReview: false, includeSummary: false, includeSteps: false, includeReview: false,
      files: sameReviewTime(task, row) ? [] : draft.files };
  }
  const same = draft.row.version === row.version && draft.row.stamp === row.stamp &&
    draft.row.status === row.status && result.input === draft.input;
  if (same) return { ...draft, row, recheck: false };
  const previous = replySnapshot(draft.insight, draft.row.stamp);
  // Revert untouched model wording before comparing to the old local text.
  // Otherwise a stale suggestion looks like a handwritten edit.
  if (draft.model) draft = { ...draft, ...sessionWording(draft, draft.model, draft.insight, draft.modelKeys) };
  return { ...draft, ...sessionWording(draft, draft.insight, insight),
    row, insight, input: result.input, excerpt: result.excerpt, prior: previous,
    priorFromHost: false, requestId: result.requestId, recheck: false,
    model: null, modelKeys: null, dismissReview: false,
    includeSummary: false, includeSteps: false, includeReview: false,
    applyDate: draft.applyDate && draft.insight.dueDate === insight.dueDate,
    files: sameReviewTime(draft.task, row) ? [] : draft.files.filter(ref => insight.artifacts.some(file => file.ref === ref)),
  };
}

// Preserve edits made before or after a model pass. Rolling back a suggestion
// only restores values that still match the suggested text.
function sessionWording(draft, from, to, allowed) {
  const values = {};
  for (const key of ["title", "goal", "criteria", "summary"]) {
    if ((!allowed || allowed.includes(key)) && draft[key] === from[key] && from[key] !== to[key]) values[key] = to[key];
  }
  if ((!allowed || allowed.includes("steps")) && !draft.selectedSteps.length && draft.steps === from.nextSteps.join("\n") &&
      draft.steps !== to.nextSteps.join("\n")) values.steps = to.nextSteps.join("\n");
  return values;
}

function SessionActions({ draft, change, update, busy }) {
  const { choices, approved, available } = change;
  const due = draft.insight.dueDate;
  const showDue = due && due !== draft.task?.dueDate;
  if (!showDue && !choices.length && !change.pendingReview) return null;
  return h("section", { className: "sk-review-actions", "aria-label": t("可选操作") },
    change.pendingReview && h("label", { className: "sk-inbox-check" },
      h("input", { type: "checkbox", disabled: busy, checked: !!draft.dismissReview,
        onChange: event => update({ dismissReview: event.target.checked }) }), t("清除待验收提醒")),
    showDue && h("label", { className: "sk-inbox-check" },
      h("input", { type: "checkbox", disabled: busy, checked: draft.applyDate,
        onChange: event => update({ applyDate: event.target.checked }) }),
      draft.task?.dueDate ? t("到期日从 {0} 改为 {1}", [draft.task.dueDate, due]) : t("设为 {0} 到期", [due])),
    choices.length > 0 && h(React.Fragment, null,
      h("strong", null, t("同时添加为子任务")),
      h("p", { className: "sub" }, available ? t("按行勾选，最多 {0} 项。进度将按清单计算，已锁定的进度保持不变。", [available]) :
        t("子任务已满，下一步仍可保存为备注。")),
      choices.map(({ text, reason }) => {
        const selected = approved.includes(text);
        const disabled = busy || !!reason || (!selected && approved.length >= available);
        return h("label", { key: text, className: "sk-inbox-check" },
          h("input", { type: "checkbox", disabled, checked: selected,
            onChange: e => update({ selectedSteps: e.target.checked ? [...approved, text] : approved.filter(item => item !== text) }) }),
          h("span", null, text, reason && h("small", null, reason === "existing" ? t("已在清单中") : t("请精简至 60 字以内"))));
      })));
}

function SessionRevisit({ draft, change, update, busy }) {
  if (!change.checkAgain) return null;
  const check = (key, title, text) => h("label", { className: "sk-inbox-check" },
    h("input", { type: "checkbox", disabled: !!busy, checked: !!draft[key], "aria-label": title,
      onChange: e => update({ [key]: e.target.checked }) }),
    h("span", null, title, text && h("small", { className: "sub" }, " · ", clip(text, 90))));
  return h("div", { className: "sk-inbox-revisit" },
    h("p", { className: "sub" }, t("会话更新时间与上次核对相同。请对照原备注，勾选要追加的内容。")),
    change.confirm.includes("summary") && check("includeSummary", t("追加提取的进展"), draft.summary),
    change.confirm.includes("steps") && check("includeSteps", t("追加提取的下一步"), draft.steps),
    change.confirmReview && check("includeReview", t("加入待验收")));
}

function SessionDiff({ draft, change }) {
  const { task, status } = draft;
  if (!task) return null;
  const rows = [];
  if (task.status !== status) rows.push(STATUS_META[task.status].label + " → " + STATUS_META[status].label);
  else if (!change.reviewOnly && !change.noWrite) rows.push(t("状态仍为{0}", [STATUS_META[status].label]));
  if (change.patch.dueDate) rows.push(t("到期日") + " " + (task.dueDate ? task.dueDate + " → " : "") + change.patch.dueDate);
  if (change.additions.length) rows.push(t("新增备注 {0} 段", [change.additions.length]));
  if (change.approved.length) rows.push(t("新增子任务 {0} 项", [change.approved.length]));
  if (change.newFiles.length) rows.push(t("新增引用 {0} 条", [change.newFiles.length]));
  if (!draft.fixed) rows.push(t("关联会话"));
  if (draft.row.key && task.attention !== "acceptance" && change.patch.captureReview) rows.push(t("加入待验收"));
  if (draft.row.key && task.attention === "acceptance" && !change.patch.captureReview) rows.push(t("清除待验收提醒"));
  const details = (label, items) => items.length > 0 && h("div", null, h("strong", null, label),
    h("ul", null, items.map(text => h("li", { key: text }, text))));
  return h("details", { className: "sk-review-diff sk-review-write" },
    h("summary", null, rows.length ? h(React.Fragment, null, h("span", null, t("更新后")), " · ", rows.join(" · ")) :
      change.reviewOnly ? t("只记录本次核对，任务内容不变。") :
      change.checkAgain ? [t("待核对"), task.notes && t("原备注")].filter(Boolean).join(" · ") : t("没有新的任务内容")),
    details(t("新增子任务 {0} 项", [change.approved.length]), change.approved),
    details(t("新增引用 {0} 条", [change.newFiles.length]), change.newFiles),
    change.additions.length > 0 && h("div", null, h("strong", null, t("将追加")), h("pre", null, change.additions.join("\n\n"))),
    task.notes && h("div", null, h("strong", null, t("原备注")), h("pre", null, task.notes)),
    !change.additions.length && h("p", { className: "sub" }, t("备注保持不变。")));
}
