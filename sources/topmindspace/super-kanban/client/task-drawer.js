function taskDraftText(draft) {
  // Include every editable field, not only the patch. Keep multiline content verbatim.
  return Object.entries(draft).map(([field, value]) => lockedFieldLabel(field) + "\n" + (value ?? "")).join("\n\n");
}

// Keep each unresolved field's original baseline. Updating the whole baseline
// after just one choice would silently authorize every other overwrite.
function mergeTaskDraft(base, draft, latest, chosen, keepMine) {
  const { patch, conflicts } = draftChanges(base, draft, latest);
  const values = { ...latest };
  for (const field of conflicts) {
    if (field !== chosen) values[field] = base[field];
    else if (!keepMine) delete patch[field];
  }
  return { values, draft: { ...latest, ...patch } };
}

function taskEditLabel(field, value, projects) {
  if (field === "projectId") return value ? projects.find(p => p.id === value)?.name || t("原项目（不可用）") : t("未归属");
  if (field === "status") return STATUS_META[value]?.label || value;
  if (field === "priority") return priorityOption(value);
  if (value == null || value === "") return t("未填写");
  return field === "progress" ? value + "%" : String(value);
}

function downloadTaskDraft(text, pushToast) {
  try {
    const link = document.createElement("a");
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
    setTimeout(() => URL.revokeObjectURL(url), 15000);
    link.href = url;
    link.download = "task-draft-" + localDateKey(Date.now()) + ".txt";
    link.click();
  } catch { pushToast(t("未能另存草稿，请复制后保留。"), "error"); }
}

// Line breaks, font and drawer width (not character count) determine whether a citation is clipped.
function EvidenceQuote({ text }) {
  const ref = React.useRef(null);
  const id = React.useId();
  const [expanded, setExpanded] = React.useState(false);
  const [clipped, setClipped] = React.useState(false);
  React.useLayoutEffect(() => {
    const node = ref.current;
    if (expanded || !node) return;
    const measure = () => setClipped(node.scrollHeight > node.clientHeight + 1);
    measure();
    const win = node.ownerDocument.defaultView;
    if (typeof win?.ResizeObserver === "function") {
      const observer = new win.ResizeObserver(measure);
      observer.observe(node);
      return () => observer.disconnect();
    }
    win?.addEventListener("resize", measure);
    return () => win?.removeEventListener("resize", measure);
  }, [expanded, text]);
  return h(React.Fragment, null,
    h("p", { id, ref, className: cx("sk-ev-quote", expanded && "open") }, text),
    (clipped || expanded) ? h("button", { type: "button", className: "sk-ev-more",
      "aria-controls": id, "aria-expanded": expanded, onClick: () => setExpanded(value => !value) }, expanded ? t("收起") : t("展开全文")) : null);
}

// Facts about the original card, the latest saved assessment and human acceptance are independent.
function traceCreationLabel(task) {
  switch (cardCreationSource(task)) {
    case "manual": return t("手动建卡");
    case "local-tool-manual": return t("从本地工具手动建卡");
    case "local-tool": return task.creationTrigger === "manual" ? t("从本地工具手动建卡") : t("本地工具自动建卡");
    case "rules": return t("本地规则建卡");
    case "llm": return t("AI 模型建卡");
    case "session": return t("DSH 会话自动建卡");
    case "auto": return t("自动建卡");
    default: return t("未记录");
  }
}
function traceEngine(engine) {
  return engine === "llm" ? t("AI 模型") : engine === "rules" ? t("本地规则") : t("引擎未记录");
}
function assessmentReceipt(data, id) {
  const sameCard = data?.task?.id === id;
  const unchanged = sameCard && (data.ignored === true || data.unchanged === true);
  const applied = sameCard && ["llm", "rules"].includes(data.engine) && !unchanged;
  const facts = [];
  // Old hosts can return engine=rules when the AI chose to ignore a card; it is not an applied rules result.
  if (applied) facts.push(traceEngine(data.engine));
  if ((applied || unchanged) && Number(data.tokens) > 0) facts.push(`${fmtTokens(data.tokens)} tokens`);
  return {
    title: unchanged ? t("本次分析：卡片未变") : applied ? t("本次分析完成") : t("本次结果未确认"),
    text: [sameCard && data.message || (!applied && !unchanged ? t("请刷新看板，核对这张卡的最新记录。") : ""), ...facts].filter(Boolean).join(" · "),
    warn: !unchanged && !applied,
  };
}
function focusTaskDisclosure(panel) {
  if (!panel) return;
  panel.open = true;
  const heading = panel.querySelector("summary");
  heading?.focus({ preventScroll: true });
  heading?.scrollIntoView({ block: "nearest" });
}

// Both the status shortcut and the full field list operate on the same revision.
function useFieldProtection({ task, beforeChange, onChanged, blocked }) {
  const flight = React.useRef(null);
  const [pending, setPending] = React.useState(""), [reply, setReply] = React.useState(null);
  React.useLayoutEffect(() => {
    setPending(""); setReply(null);
    return () => { flight.current = null; };
  }, [task.id, task.createdAt]);
  const current = reply?.base === task.updatedAt && reply?.locks ? reply.locks : Array.isArray(task.lockedFields) ? task.lockedFields : [];
  const known = [...EDITABLE_FIELDS, "subtasks", "artifacts", "issues", "keyFacts", "milestones", "nextSteps"];
  const has = field => current.includes(field) || (field === "goal" && current.includes("goalObject"));
  // Keep a formerly protected legacy field's switch in place while it has keyboard focus.
  const fields = known.filter(field => EDITABLE_FIELDS.includes(field) || has(field) || reply?.touched === field);
  const label = field => ({
    keyFacts:t("关键事实"), milestones:t("里程碑"), nextSteps:t("下一步"),
  })[field] || lockedFieldLabel(field);
  const toggle = async field => {
    if (task.archived || blocked || flight.current || !fields.includes(field) || !beforeChange()) return;
    const next = !has(field), owner = {};
    const unlock = field === "goal" ? ["goal", "goalObject"].filter(key => current.includes(key)) : [field];
    const revision = reply?.base === task.updatedAt && reply?.revision ? reply.revision : task.updatedAt;
    if (typeof revision !== "string" || !revision.trim()) {
      setReply({error:true, touched:field, text:t("未确认保护设置，请核对当前状态。")});
      return;
    }
    flight.current = owner; setPending(field); setReply(previous => previous ? {...previous, text:""} : null);
    try {
      const answer = await command(next ? "task.update" : "task.unlock", {id:task.id, expectedUpdatedAt:revision,
        ...(next ? {patch:{}, lockFields:[field]} : {fields:unlock})});
      if (flight.current !== owner) return;
      const saved = answer?.data;
      const locks = Array.isArray(saved?.lockedFields) ? saved.lockedFields : null;
      const confirmed = saved?.id === task.id && locks && typeof saved.updatedAt === "string" && saved.updatedAt.trim() &&
        (next ? locks.includes(field) : unlock.every(key => !locks.includes(key)));
      setReply(confirmed ? {base:task.updatedAt, revision:saved.updatedAt, locks, touched:field,
        text:next ? t("已保护「{0}」。", [label(field)]) : t("已取消「{0}」的保护。", [label(field)])} :
        {error:true, touched:field, text:t("未确认保护设置，请核对当前状态。")});
    } catch (cause) {
      if (flight.current === owner) setReply({error:true, touched:field, text:cause.status === 409 ?
        t("卡片已变化，请核对当前保护设置。") : t("未确认保护设置，请核对当前状态。")});
    } finally {
      if (flight.current === owner) {
        try { await onChanged(); } catch { /* Receipt stands; the board reports readback failures. */ }
        if (flight.current === owner) { flight.current = null; setPending(""); }
      }
    }
  };
  return { current, has, fields, label, toggle, reply, pending, busy:Boolean(pending || blocked) };
}

// A lock badge is an invitation to inspect, never a command to unlock every field.
function FieldProtection({ task, panelRef, protection }) {
  const { has, fields, label, toggle, reply, pending, busy } = protection;
  const count = fields.filter(has).length;
  return h("details", {ref:panelRef, className:"sk-field-protection"},
    h("summary", null, t("字段保护"), count ? h("small", null, t("已保护 {0} 项", [count])) : null),
    h("p", {className:"sk-note-tiny"}, task.archived ? t("归档任务的保护设置只读。") :
      t("勾选后，分析会保留该字段。取消保护不会立即改卡或调用模型。")),
    h("fieldset", {className:"sk-field-locks", "aria-busy":Boolean(pending) || undefined},
      h("legend", {className:"sk-sr-only"}, t("手动保护的字段")),
      fields.map(field => h("label", {key:field},
        h("input", {type:"checkbox", checked:has(field), disabled:Boolean(task.archived),
          "aria-disabled":busy || undefined, onChange:() => toggle(field)}), label(field)))),
    h("span", {role:"status", className:"sk-field-lock-receipt", "data-tone":reply?.error ? "warn" : undefined},
      pending ? t("保存中…") : reply?.text));
}

function JobReceipts({ task }) {
  const params = new URLSearchParams({ id: task.id, createdAt: task.createdAt, updatedAt: task.updatedAt });
  const [result, read] = useNativeSnapshot("/job-receipts?" + params);
  const [requested, setRequested] = React.useState(false);
  const jobs = result?.jobs;
  if (!jobs?.length && (!requested || Array.isArray(jobs))) return null;
  const status = { planned: t("待派发"), running: t("运行中"), passed: t("检查已通过"), failed: t("检查未通过") };
  const list = rows => h("ul", null, rows.map(job => h("li", { key: job.nodeId },
    h("strong", null, status[job.status] || t("未知")),
    h("span", null, job.nodeId, " · ", t("运行 ID {0}", [job.runId])), snapshotMoment(job.updatedAt))));
  return h("section", { className: "sk-drawer-sec sk-job-receipts", "aria-label": t("后台作业") },
    h("div", { className: "sk-drawer-sec-head" },
      h("h3", { className: "sk-drawer-sec-title sk-grow" }, t("后台作业")),
      h("button", { type: "button", className: "sk-text", "aria-disabled": !result || undefined,
        onClick: () => { if (result) { setRequested(true); read(); } } }, t("刷新回执"))),
    h("div", { "aria-live": "polite", "aria-busy": !result },
      !result ? t("正在读取回执…") : !jobs?.length ? t("未读到匹配的回执，请核对本地工具。") :
        h(React.Fragment, null, list(jobs.slice(0, 3)),
          jobs.length > 3 && h("details", null, h("summary", null, t("其他作业（{0}）", [jobs.length - 3])), list(jobs.slice(3))),
          h("small", null, t("本地工具的回执不改变任务验收结果。")))));
}

function CaptureLinks({ task, feed, busy, reviewRemoval }) {
  const rows = captureLinks(task).map(({ key, stamp }, index) => {
    const title = feed?.items.find(item => item.key === key)?.title;
    const label = t("会话 {0}", [index + 1]) + (title ? " · " + title : " · " + key.slice(0, 8));
    const time = stamp && Number.isFinite(new Date(stamp).getTime()) ?
      t("已核对至 {0}", [new Date(stamp).toLocaleString(displayLocale())]) : t("会话时间不明");
    return { key, label, time, title };
  });
  return h("section", { className: "sk-drawer-sec" },
    h("h4", { className: "sk-drawer-sec-title" }, t("已关联 MiniMax Code 会话") + " · " + rows.length),
    rows.map(link => h("div", { key: link.key, className: "sk-capture-link" },
      h("div", null, h("div", null, link.label), h("small", { className: "sk-note-tiny" }, link.time)),
      h("button", { type: "button", className: "sk-text", disabled: busy || !task.updatedAt,
        "aria-label": rows.length > 1 ? t("解除关联") + " · " + link.label : undefined,
        onClick: event => reviewRemoval(event, undefined, link) }, t("解除关联")))),
    rows.some(row => !row.title) && h("p", { className: "sk-note-tiny" },
      t("只保存会话指纹。可在收件箱补查近期会话后核对标题。")));
}

function CaptureRemovalDialog({ receipt, task, guarded, onClose, onChanged, pushToast }) {
  const { original, refText } = receipt;
  const unlink = refText === undefined;
  const key = receipt.link?.key || original.captureKey;
  const remaining = captureLinks(original).filter(link => link.key !== key);
  const dialog = React.useRef(null), submitted = React.useRef(false), active = React.useRef(true);
  const [busy, setBusy] = React.useState(false);
  const titleId = React.useId(), noteId = React.useId();
  const valid = !guarded && task.id === original.id && task.createdAt === original.createdAt &&
    task.updatedAt === original.updatedAt && (unlink ? captureLinks(task).some(link => link.key === key) : task.reportedFiles?.includes(refText));
  React.useLayoutEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const close = () => { active.current = false; onClose(); };
  useDialogFocus(dialog, close, receipt.trigger);
  useBodyScrollLock(dialog);

  const confirm = async () => {
    if (!valid || !active.current || submitted.current) return;
    submitted.current = true;
    setBusy(true);
    const patch = unlink ? { unlinkCapture: key } :
      { reportedFiles: original.reportedFiles.filter(value => value !== refText) };
    try {
      const { data } = await command("task.update", { id: original.id, expectedUpdatedAt: original.updatedAt, patch });
      // Older hosts can silently ignore an unknown task.update field.
      const actual = captureLinks(data);
      const kept = remaining.length === actual.length &&
        remaining.every((item, index) => item.key === actual[index].key && item.stamp === actual[index].stamp);
      const saved = data?.id === original.id && data.createdAt === original.createdAt && data.updatedAt &&
        data.updatedAt !== original.updatedAt && (unlink ? kept && (actual.length || data.captureStamp == null) :
          Array.isArray(data.reportedFiles) && !data.reportedFiles.includes(refText));
      if (saved) pushToast(unlink ? t("已解除关联") : t("已移除文件引用"), "info");
      else pushToast(t("未能确认操作结果，请刷新任务核对。"), "error");
    } catch (cause) {
      pushToast(cause.status === 409 ? t("任务或关联已变化。请关闭并重新核对。") :
        cause.code === "miniapp-expired" ? cause.message : t("未能确认操作结果，请刷新任务核对。"), "error");
    } finally {
      if (active.current) close();
      await onChanged();
    }
  };
  return h("div", { className: "sk-modal-mask", "data-window-drag-exclude": "",
    onMouseDown: e => { if (e.target === e.currentTarget) close(); } },
    h("section", { ref: dialog, className: "sk-modal sk-native-review", role: "dialog", "aria-modal": "true",
      "aria-labelledby": titleId, "aria-describedby": noteId },
      h("h3", { id: titleId }, unlink ? t("解除关联") : t("移除文件引用")),
      h("div", { className: "sk-modal-body" },
        h("dl", { className: "sk-native-targets" },
          h("dt", null, t("任务")), h("dd", null, original.title),
          unlink && receipt.link && h("dt", null, t("会话")),
          unlink && receipt.link && h("dd", null, receipt.link.label + " · " + receipt.link.time),
          !unlink && h("dt", null, t("文件引用")), !unlink && h("dd", null, refText)),
        h("p", { id: noteId, role: "status" }, !valid && !busy ? t("任务或关联已变化。请关闭并重新核对。") :
          unlink ? t("解除后可将会话关联到其他任务。备注和文件引用会保留，原会话和单独开启的跟踪不受影响。") +
            (remaining.length ? " " + t("其余 {0} 个关联会话保持不变。", [remaining.length]) :
              original.attention === "acceptance" ? " " + t("这次会话带来的待验收提醒也会清除。") : "") :
            t("仅移除这张任务卡上的引用，保留备注。不会删除文件或更改原会话。") +
            (original.deliverySeries?.some(row => row.key === JSON.stringify(["reported", refText])) ?
              " " + t("交付文件中仍会保留这条路径和历史验收记录。") : ""))),
      h("div", { className: "sk-modal-foot" },
        h("button", { type: "button", className: "sk-btn ghost", "data-sk-initial-focus": true, onClick: close },
          busy ? t("返回任务卡") : t("取消")),
        h("button", { type: "button", className: "sk-btn danger", disabled: busy || !valid, onClick: confirm },
          busy ? t("处理中…") : unlink ? t("确认解除关联") : t("确认移除引用")))));
}

// Editing a native date field emits intermediate years. Save only an explicit
// choice, and never apply a staged change to a task refreshed in another tab.
function TaskSchedule({ task, disabled, save, saveReminder }) {
  const [draft, setDraft] = React.useState(null);
  const trigger = React.useRef(null);
  const due = task.dueDate || "", reminder = task.followUpDate || "";
  const following = draft?.following;
  const date = following ? reminder : due;
  const stale = draft && (draft.revision !== task.updatedAt || draft.base !== date ||
    draft.id !== taskChoiceKey(task));
  const edit = (event, following, base, value = base) => {
    trigger.current = event.currentTarget;
    setDraft({ following, base, value, revision: task.updatedAt, id: taskChoiceKey(task) });
  };
  const close = () => {
    setDraft(null);
    trigger.current?.focus({ preventScroll: true });
  };
  const today = relativeDueDate(0), tomorrow = relativeDueDate(1);
  const active = !task.archived && task.status !== "done";
  const caption = !due ? t("安排到期日") : active && due === tomorrow ? t("明天到期") : dueLabel(task, today);
  const ready = taskFollowUpDue(task, today);
  const assign = value => {
    if (disabled || stale || value === date || (following && value && value < relativeDueDate(0))) return;
    if ((following ? saveReminder : save)(value || null) && draft) close();
  };
  return h("div", { className: "sk-drawer-schedule", role: "group", "aria-label": t("安排到期日"),
    "data-urgency": deadlineKind(task, today) || undefined,
    onKeyDown: event => {
      if (event.key === "Escape" && draft && !isComposingKey(event)) {
        event.preventDefault(); event.stopPropagation(); close();
      }
    } },
    h("button", { type: "button", className: "sk-text sk-date-trigger", disabled,
      "aria-expanded": !!draft && !following, title: [t("设置或修改到期日"), due].filter(Boolean).join(" · "),
      onClick: event => draft && !following ? close() : edit(event, false, due) },
      h(Icon, { name: "calendar", size: 14 }), caption, h(Icon, { name: "chevron", size: 12 })),
    !draft && active && [[today, t("今天")], [tomorrow, t("明天")]].map(([value, label]) =>
      date === value ? null : h("button", { type: "button", key: label, className: "sk-text sk-date-shortcut",
        disabled, onClick: () => assign(value) }, label)),
    active && task.updatedAt && saveReminder && h("button", {
      type: "button", className: "sk-text sk-followup-trigger", disabled, "aria-expanded": !!following,
      "data-ready": ready || undefined, title: t("在「今日」提醒，不改变到期日"),
      onClick: event => following ? close() : edit(event, true, reminder, !reminder || ready ? tomorrow : reminder),
    }, h(Icon, { name: "clock", size: 14 }),
      !reminder ? t("提醒我跟进") : ready ? t("待跟进") : t("{0} 跟进", [reminder])),
    !draft && ready && saveReminder && task.updatedAt && h("button", { type: "button", className: "sk-text sk-mark-followed",
      disabled, onClick: () => saveReminder(null) }, h(Icon, { name: "check", size: 13 }), t("已跟进")),
    draft && h("div", { className: "sk-date-edit", key: following ? "followup" : "deadline" },
      stale ? h("span", { role: "status" }, t("这项任务已更新，请重新选择日期。")) : h(React.Fragment, null,
        following && h("span", { className: "sk-followup-help" },
          ready ? t("原定 {0} 跟进，可标记已跟进或另选日期。", [reminder]) : t("当天起在「今日」提醒，不改变到期日。")),
        h("input", { type: "date", className: "sk-drawer-date", "aria-label": following ? t("跟进日期") : t("选择日期"),
          autoFocus: true, disabled, value: draft.value, min: following ? today : undefined, max: "9999-12-31",
          onChange: event => setDraft({ ...draft, value: event.target.value }) }),
        h("button", { type: "button", className: "sk-btn primary",
          disabled: disabled || !reviewDate(draft.value) || draft.value === date || (following && draft.value < today),
          onClick: () => assign(draft.value) }, following ? draft.value === tomorrow ? t("明天提醒") : t("保存提醒") : t("保存")),
        date && h("button", { type: "button", className: "sk-text", disabled, onClick: () => assign("") },
          !following ? t("清除到期日") : ready ? t("已跟进") : t("取消提醒"))),
      h("button", { type: "button", className: "sk-text", onClick: close }, t("取消"))));
}

function TaskDrawer({ task, sessionFeed, missingSource = false, onDraftStatus, onDiscardDraft, signal, onVersion, canReviewReferences, canUpdateProgress = true, simpleCompleted = false, onSimpleDone, tasks, memoryTasks = tasks, workspaces, projects = [], onOpenTask: navigateToTask, prevTaskId, nextTaskId, initialEditing = false, initialSection = null, continueOpen = false, onContinue, ctxProps, settings, aiRoute, budgetEmpty, desktopFiles, onClose, onChanged, onAskChat, pushToast }) {
  const host = (ctxProps && ctxProps.host) || {};
  const standalone = host.standalone === true;
  const goal = goalInfoOf(task);
  const session = sessionContextOf(task);
  const issuePanel = React.useRef(null);
  const openIssues = () => {
    const panel = issuePanel.current;
    if (!panel) return;
    panel.open = true;
    const target = panel.querySelector("summary");
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest" });
  };
  const currentEditValues = () => ({
    title: task.title || "",
    goal: (goal && goal.text) || "",
    acceptanceCriteria: task.acceptanceCriteria || "",
    projectId: task.projectId || "",
    notes: task.notes || "",
    dueDate: task.dueDate || "",
    status: task.status || "backlog",
    priority: task.priority || "P2",
    tags: (task.tags || []).join("\n"),
    progress: pct(task.progress),
  });
  const [draft, setDraft] = React.useState(currentEditValues);
  const [editing, setEditing] = React.useState(() => Boolean(initialEditing));
  const [quickBusy, setQuickBusy] = React.useState("");
  const quickPending = React.useRef(false);
  const [planningFocus, setPlanningFocus] = React.useState(null);
  const [saving, setSaving] = React.useState(false);
  const pendingSave = React.useRef(false);
  const saveOrigin = React.useRef(null);
  const activeEdit = React.useRef(null), conflictPanel = React.useRef(null);
  const saveButton = React.useRef(null), returnToReview = React.useRef(false);
  const [discardEdit, setDiscardEdit] = React.useState(false);
  const [saveFailure, setSaveFailure] = React.useState("");
  const [copyStatus, setCopyStatus] = React.useState("");
  const editButton = React.useRef(null), goalButton = React.useRef(null), editReturnField = React.useRef(null);
  const [subtasksExpanded, setSubtasksExpanded] = React.useState(initialSection === "remaining");
  const firstIncompleteRef = React.useRef(null), checklistHeading = React.useRef(null);
  const deliveryRef = React.useRef(null);
  const referencesHeading = React.useRef(null);
  const showReferences = () => {
    referencesHeading.current?.focus({ preventScroll: true });
    referencesHeading.current?.scrollIntoView({ block: "start" });
  };
  const focusChecklist = React.useRef(initialSection === "remaining");
  const [checklistRequest, setChecklistRequest] = React.useState(0);
  const openRemaining = () => {
    focusChecklist.current = true;
    setSubtasksExpanded(true);
    setChecklistRequest(n => n + 1);
  };
  const [evidenceOpen, setEvidenceOpen] = React.useState(false);
  const [evidenceSession, setEvidenceSession] = React.useState("");
  const [historyOpen, setHistoryOpen] = React.useState(false);
  const tracePanel = React.useRef(null), linksPanel = React.useRef(null), protectionPanel = React.useRef(null);
  const [moreAnchor, setMoreAnchor] = React.useState(null);
  const [footerAnchor, setFooterAnchor] = React.useState(null);
  const [acceptBusy, setAcceptBusy] = React.useState(false);
  const versionList = React.useRef(null);
  const [keptVersions, setKeptVersions] = React.useState(null);
  const acceptTrigger = React.useRef(null);
  const acceptedBadge = React.useRef(null);
  const [newSubtask, setNewSubtask] = React.useState("");
  const subtaskInput = React.useRef(null);
  const [enteringSubtask, setEnteringSubtask] = React.useState(false);
  const subtaskFormId = React.useId();
  React.useLayoutEffect(() => { if (enteringSubtask) subtaskInput.current?.focus(); }, [enteringSubtask]);
  const externalPanel = React.useRef(null);
  const [issueText, setIssueText] = React.useState(""), [issueBusy, setIssueBusy] = React.useState("");
  const issueInput = React.useRef(null), issueRevision = React.useRef(0), issueFlight = React.useRef(null);
  const changeIssue = value => { issueRevision.current++; setIssueText(value); };
  React.useLayoutEffect(() => () => { issueFlight.current = null; }, [task.id, task.createdAt]);
  const [subtaskBusy, setSubtaskBusy] = React.useState("");
  const subtaskPending = React.useRef(false), subtaskDraftVersion = React.useRef(0);
  const [optimisticSubtasks, setOptimisticSubtasks] = React.useState(null);
  const deletion = useTaskDeleteReview(moreAnchor ? task : null, pushToast);
  const editBase = React.useRef(null);
  const [missingId, setMissingId] = React.useState(null);
  const missing = missingSource || missingId === task.id;
  const missingRef = React.useRef(missing);
  const [confirmDiscard, setConfirmDiscard] = React.useState(false);
  const recoveryText = React.useRef(null);
  const discardTrigger = React.useRef(null);
  const cancelDiscard = React.useRef(null);
  const [analyzeBusy, setAnalyzeBusy] = React.useState(false);
  const [analyzeReceipt, setAnalyzeReceipt] = React.useState(null);
  const analyzeFlight = React.useRef(null);
  const hasAnalysisSource = Boolean(task.primarySessionId || task.sessions?.[0]?.id);
  const protection = useFieldProtection({ task, beforeChange: () => beforeLeave(), onChanged,
    blocked: quickBusy || acceptBusy || analyzeBusy || saving });
  const locked = protection.current;
  const statusLocked = protection.has("status");
  // A manually created task can only change status on an explicit reassessment.
  const statusMode = !hasAnalysisSource ? t("未固定") : task.origin === "manual" ? t("重新分析时允许改状态") : t("自动判断");
  const unlockAction = !hasAnalysisSource ? t("取消固定") : task.origin === "manual" ? t("允许重新分析时改状态") : t("恢复自动判断");
  React.useLayoutEffect(() => {
    setAnalyzeBusy(false); setAnalyzeReceipt(null);
    return () => { analyzeFlight.current = null; };
  }, [task.id, task.createdAt]);
  const dialogRef = React.useRef(null);
  const roomy = useRoomyPanel(dialogRef);
  const titleId = React.useId();
  const createNativeReview = (mode, id) => ({ mode, id:task.id, createdAt:task.createdAt, expectedUpdatedAt:task.updatedAt,
    taskTitle:task.title, sessionId:id, title:task.sessions?.find(entry => entry.id === id)?.title || (id === session.sessionId ? session.title : id) });
  const [initialNativeReview] = React.useState(() => {
    if (initialSection === "archive-session" && !task.archived && canOfferLinkedArchive(task, host)) return createNativeReview("archive-task", task.primarySessionId);
    if (initialSection === "restore-session" && reviewedNativeLink(task, session.sessionId)) return createNativeReview("restore", session.sessionId);
    return null;
  });
  const [nativeReview, setNativeReview] = React.useState(null);
  const [removal, setRemoval] = React.useState(() => null);
  const [progressDraft, setProgressDraft] = React.useState(null);
  const progressTrigger = React.useRef(null);
  const progressOpen = progressDraft !== null;
  const nativeTrigger = React.useRef(null);
  React.useEffect(() => { if (initialNativeReview) setNativeReview(initialNativeReview); }, [initialNativeReview]);
  useNativeArchiveWatch(host, true);

  const subtasks = optimisticSubtasks || subtasksOf(task);
  const subtaskDone = subtasks.filter((item) => item.done).length;
  const firstIncomplete = subtasks.find(item => !item.done);
  const facts = keyFactsOf(task);
  const artifacts = artifactsOf(task);
  const primaryArtifact = primaryArtifactOf(artifacts);
  const otherArtifacts = artifacts.filter((item) => item !== primaryArtifact);
  const pending = task.pendingSessions || [];
  const ready = signal?.kind === "acceptance";
  const accepted = isAccepted(task);
  const versions = signal?.versions || [];
  const versionKey = versions.length ? JSON.stringify([task.createdAt, task.updatedAt, versions]) : null;
  const needsConsent = Boolean(versionKey && keptVersions !== versionKey);
  React.useEffect(() => { setKeptVersions(null); }, [versionKey]);
  const manual = manualCompletionInfo(task);
  const canAccept = (!simpleCompleted || accepted) && canAcceptTask(task, primaryArtifact);
  const sessionCompletion = sessionCompletionLabel(task);
  const reviewDelivery = ready || Boolean(sessionCompletion && !taskRunningLabel(task) && !pending.length);
  const showAcceptance = reviewDelivery || (Boolean(manual) && (!simpleCompleted || accepted)) || task.needsAcceptanceReview === true || versions.length > 0;
  const focusAcceptance = reviewDelivery && canAccept && !accepted && !versions.length;
  const issueSignal = signal?.kind === "issue";
  const focusIssues = issueSignal && !focusAcceptance && !pending.length && !task.archived;
  // Both dates already have controls. Don't let a repeated date replace the next step.
  const overviewSignal = (showAcceptance && ready) || issueSignal ||
    ["version", "followup", "due"].includes(signal?.kind) ? null : signal;
  const remainingSubtasks = unfinishedSubtasks(task);
  const nextSteps = Array.isArray(task.nextSteps) ? task.nextSteps : [];
  // Match the board: concrete checklist counts, a recorded percentage, or no fabricated progress.
  const value = pct(task.progress);
  const bounded = boundedTodoProgress(task);
  const useChecklist = !bounded && subtasks.length > 0 && !hasPendingSessionTurn(task) && !(locked.includes("progress") && value !== null);
  const progressText = bounded ? taskProgressLabel(task) : useChecklist ? t("子任务 {0}/{1}", [subtaskDone, subtasks.length]) :
    value === null ? "" : locked.includes("progress") ? t("手动 {0}%", [value]) :
    task.ai?.engine === "llm" ? t("估计 {0}%", [value]) : t("进度 {0}%", [value]);
  const aiInfo = aiInfoOf(task);
  // 新旧兼容：有 provider 时显示「provider 显示名 / model」；旧任务只有 model 时保持单模型名样式。
  const aiModelText =
    aiInfo && aiInfo.engine === "llm"
      ? [aiInfo.provider ? providerLabel(aiInfo.provider) : "", aiInfo.model].filter(Boolean).join(" / ")
      : "";
  // 「可能已过期」只在会话在研判之后又产生了活动时提示：没有新活动时，
  // 旧研判仍然有效；按扫描间隔判断会让所有旧任务都误报过期。
  const lastActivityAt = Number((task.sessionContext && task.sessionContext.lastActivityAt) || task.lastActivityAt) || 0;
  const aiStale = Boolean(aiInfo && aiInfo.analyzedAt && lastActivityAt > aiInfo.analyzedAt);
  const refs = Array.isArray(task.externalRefs) ? task.externalRefs : [];
  const externalOnly = refs.length > 0 && !session.sessionId && !hasAnalysisSource;
  const toolLabels = [...new Set(refs.map(ref => toolNameOf(ref.tool)).filter(Boolean))].join(" / ");
  const lastSourceActivity = refs.reduce((at, ref) => Math.max(at, timeValue(ref.at) || 0), 0);
  const files = Array.isArray(task.localFiles) ? task.localFiles : [];
  // The external index supplies a title and activity, never a transcript or generated task brief.
  // This describes what is linked NOW, not who created the card or whether a grant is active.
  const bareExternal = externalOnly && !goal?.text && !task.notes && !task.acceptanceCriteria &&
    !subtasks.length && !task.issues?.length && !artifacts.length && !files.length && !facts.length &&
    !nextSteps.length && !task.evidence?.length && !task.reportedFiles?.length && !showAcceptance && !pending.length;
  const resumeExternal = externalOnly && !firstIncomplete && !focusAcceptance && !focusIssues &&
    !task.archived && !!(goal?.text || nextSteps.length || task.notes || task.acceptanceCriteria || task.reportedFiles?.length);
  const reportedRows = React.useMemo(() => {
    if (!canReviewReferences || !onVersion || !task.reportedFiles?.length || task.archived) return null;
    return new Map(artifactCatalog([task]).items.filter(row => row.kind === "reported")
      .map(row => [row.artifact.path, row]));
  }, [task, canReviewReferences, onVersion]);
  const historicalSteps = accepted && !versions.length;
  const nextSuggestion = historicalSteps ? null : nextSteps[0];
  const briefText = goal?.text || task.notes || "";
  const showBrief = briefText && briefText !== task.title && briefText !== (overviewSignal?.text || nextSuggestion);
  const evidence = (task.evidence || []).slice(0, 8).sort((a, b) => (b.time || 0) - (a.time || 0) || (b.seq || 0) - (a.seq || 0));
  const evidenceSources = new Map(evidence.filter((item) => item.sessionId).map((item) => [item.sessionId, item.sessionTitle || item.sessionId]));
  const evidenceScope = evidenceSources.has(evidenceSession) ? evidenceSession : "";
  const visibleEvidence = evidenceScope ? evidence.filter((item) => item.sessionId === evidenceScope) : evidence;
  const history = Array.isArray(task.history) ? task.history.slice().reverse().slice(0, 20) : [];

  React.useEffect(() => {
    if (!accepted || !acceptTrigger.current) return;
    if (document.activeElement === document.body || document.activeElement === acceptTrigger.current) {
      acceptedBadge.current?.focus();
    }
    acceptTrigger.current = null;
  }, [accepted]);

  const resetDraft = () => {
    activeEdit.current = null;
    setSaveFailure("");
    setCopyStatus("");
    setDiscardEdit(false);
    const values = currentEditValues();
    editBase.current = { values, updatedAt: task.updatedAt };
    setDraft(values);
  };

  const editPlanning = (field) => {
    editReturnField.current = field;
    resetDraft();
    setPlanningFocus(field);
    setEditing(true);
  };

  React.useLayoutEffect(() => {
    if (!editing || !planningFocus) return;
    dialogRef.current?.querySelector(`[data-planning-field="${planningFocus}"]`)?.focus();
    setPlanningFocus(null);
  }, [editing, planningFocus]);

  const values = currentEditValues();
  const changes = draftChanges(editBase.current?.values || values, draft, values);
  const editDirty = editing && Object.keys(changes.patch).length > 0;
  const unresolved = changes.conflicts.length > 0;
  const active = () => activeEdit.current?.draft === draft && activeEdit.current.revision === task.updatedAt &&
    !pendingSave.current && !missingRef.current;
  React.useLayoutEffect(() => {
    activeEdit.current = editing && !missing && !discardEdit ? { draft, revision: task.updatedAt } : null;
    return () => { activeEdit.current = null; };
  }, [editing, missing, discardEdit, draft, task.updatedAt]);
  const focusConflicts = () => {
    const target = conflictPanel.current?.querySelector?.("[data-field]");
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "start" });
  };
  React.useLayoutEffect(() => {
    if (discardEdit && !missing) cancelDiscard.current?.focus({ preventScroll: true });
    if (returnToReview.current) {
      returnToReview.current = false;
      if (unresolved) focusConflicts();
      else saveButton.current?.focus({ preventScroll: true });
    }
  }, [discardEdit, missing, draft, unresolved]);
  const subtaskHint = subtaskBusy === "add" ? t("正在添加子任务，请稍候。") : newSubtask.trim() ? t("这条子任务还没添加。请先添加，或清空输入。") : "";
  const issueHint = issueBusy === "add" ? t("正在记录问题，请稍候。") : issueText.trim() ? t("这个问题还没添加。请先添加，或清空输入。") : "";
  const inlineHint = issueHint || subtaskHint || (progressDraft?.trim() ? t("请先保存或放弃这条进展。") : "");
  const dirty = editDirty || Boolean(inlineHint);
  React.useLayoutEffect(() => {
    missingRef.current = missing;
    onDraftStatus?.(task, dirty, missing, inlineHint);
  }, [task, dirty, missing, inlineHint, onDraftStatus]);
  React.useLayoutEffect(() => {
    if (missing) recoveryText.current?.focus({ preventScroll: true });
  }, [missing]);
  React.useLayoutEffect(() => {
    if (confirmDiscard) cancelDiscard.current?.focus({ preventScroll: true });
  }, [confirmDiscard]);
  React.useLayoutEffect(() => {
    // Disabling a fieldset can put keyboard focus on the document body. On a
    // failed write, return to the draft; on success return to its edit button.
    if (saving || !saveOrigin.current) return;
    const origin = saveOrigin.current;
    saveOrigin.current = null;
    const root = dialogRef.current;
    const doc = root?.ownerDocument;
    if (missing || !root?.isConnected || !doc ||
        (doc.activeElement !== doc.body && doc.activeElement !== root && doc.activeElement !== origin)) return;
    const fallback = () => root.querySelector(".sk-edit-conflict button, .sk-edit-fields input");
    const target = editing ? (root.contains(origin) && !origin.matches(":disabled") ? origin : fallback()) : (editReturnField.current === "goal" && bareExternal && goalButton.current || editButton.current);
    target?.focus({ preventScroll: true });
  }, [saving, editing, missing]);
  const cancelDraftDiscard = () => {
    setConfirmDiscard(false);
    discardTrigger.current?.focus({ preventScroll: true });
  };
  const warnDirty = () => {
    pushToast(missing ? t("原任务已移出看板，未保存的草稿仍在这里。") : inlineHint || t("请先保存或点击「取消」退出编辑"), "info");
    if (issueHint && !missing) {
      if (issuePanel.current) issuePanel.current.open = true;
      issueInput.current?.focus();
    } else if (subtaskHint && !missing) subtaskInput.current?.focus();
  };
  // Check before calling host navigation: switching a DSH view may unmount the drawer immediately.
  const beforeLeave = () => {
    if (!missing && !dirty && !pendingSave.current) return true;
    warnDirty();
    return false;
  };
  const onOpenTask = navigateToTask && (id => { if (beforeLeave()) navigateToTask(id); });
  const rebaseDraft = (field, keepMine) => {
    if (!active()) return;
    if (field) {
      if (!changes.conflicts.includes(field)) return;
      returnToReview.current = true;
      setSaveFailure("");
    }
    const result = mergeTaskDraft(editBase.current?.values || values, draft, values, field, keepMine);
    setCopyStatus("");
    activeEdit.current = null;
    editBase.current = { values: result.values, updatedAt: task.updatedAt };
    setDraft(result.draft);
  };

  // 只在切换到另一张任务卡时重置编辑态与子状态；首次挂载须保留 initialEditing（如菜单「编辑任务」）。
  const prevTaskIdRef = React.useRef(task.id);
  React.useEffect(() => {
    resetDraft();
    if (prevTaskIdRef.current !== task.id) {
      prevTaskIdRef.current = task.id;
      setEditing(Boolean(initialEditing));
      setOptimisticSubtasks(null);
      deletion.clear();
      setNewSubtask("");
      setProgressDraft(null);
      changeIssue(""); setIssueBusy("");
      setMoreAnchor(null);
      setFooterAnchor(null);
      setEvidenceSession("");
    }
  }, [task.id]);

  React.useEffect(() => {
    setOptimisticSubtasks(null);
  }, [task.updatedAt]);
  React.useEffect(() => {
    if (!missing && editing && !saving && !discardEdit && editBase.current?.updatedAt !== task.updatedAt) rebaseDraft();
  }, [task.updatedAt, draft, editing, saving, missing, discardEdit]);

  // S10：菜单关闭 / 点别处时复位「确认删除」，避免下次打开菜单直接显示「确认删除任务」。
  const closeMore = () => {
    setMoreAnchor(null);
    deletion.clear();
  };

  // Esc 分层：先收起抽屉内浮层 / 退出编辑，最后才关闭抽屉；「继续此任务」弹窗自己处理 Esc。
  const handleEscape = () => {
    if (missing) {
      if (confirmDiscard) cancelDraftDiscard();
      else warnDirty();
      return;
    }
    if (pendingSave.current || continueOpen) return;
    if (discardEdit) { setDiscardEdit(false); returnToReview.current = true; return; }
    if (moreAnchor) {
      closeMore();
      return;
    }
    if (footerAnchor) {
      setFooterAnchor(null);
      return;
    }
    if (editing) {
      if (editDirty) return warnDirty();
      resetDraft();
      setEditing(false);
      return;
    }
    if (deletion.confirmed) {
      deletion.clear();
      return;
    }
    if (beforeLeave()) onClose();
  };
  const requestClose = () => {
    if (beforeLeave()) onClose();
  };
  useDialogFocus(dialogRef, handleEscape);
  useBodyScrollLock(dialogRef);
  React.useEffect(() => {
    if (!focusChecklist.current || !subtasksExpanded) return;
    focusChecklist.current = false;
    const first = firstIncompleteRef.current;
    const target = first && !first.disabled ? first : checklistHeading.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest" });
  }, [subtasksExpanded, checklistRequest]);
  React.useEffect(() => {
    if (initialSection === "issues") openIssues();
    if (initialSection === "trace") focusTaskDisclosure(tracePanel.current);
    if (initialSection === "versions") {
      versionList.current?.querySelector("button")?.focus({ preventScroll: true });
      versionList.current?.scrollIntoView({ block: "nearest" });
    }
  }, [initialSection]);
  // Opening a file from a card or a list only reviews its record. Preview is a separate user action.
  React.useEffect(() => {
    if (initialSection !== "delivery") return;
    const entry = deliveryRef.current;
    if (!entry) return showReferences();
    const target = entry?.querySelector(".sk-artifact:not(:disabled)") || entry?.querySelector("h3");
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest" });
  }, [initialSection]);

  const update = (patch) => {
    if (!pendingSave.current && !discardEdit) {
      setCopyStatus("");
      setDraft((value) => ({ ...value, ...patch }));
    }
  };

  const { tags: editedTags, invalid } = parseTaskTags(draft.tags);
  const invalidTags = Object.hasOwn(changes.patch, "tags") && invalid;
  const save = async () => {
    if (invalidTags) return;
    if (!active() || unresolved) return;
    if (Object.hasOwn(changes.patch, "title") && !String(changes.patch.title || "").trim()) {
      pushToast(t("标题不能为空"), "error");
      return;
    }
    // Lock synchronously: a queued change or second shortcut can precede
    // React committing the native disabled controls.
    pendingSave.current = true;
    setSaveFailure("");
    const root = dialogRef.current;
    const focused = root?.ownerDocument?.activeElement;
    saveOrigin.current = focused && root.contains(focused) ? focused : null;
    setSaving(true);
    let saveSucceeded = false;
    try {
      const patch = Object.fromEntries(Object.entries(changes.patch).map(([field, value]) =>
        [field, typeof value === "string" ? value.trim() : value]));
      if (Object.hasOwn(patch, "tags")) {
        if (JSON.stringify(editedTags) === JSON.stringify(task.tags || [])) delete patch.tags;
        else patch.tags = editedTags;
      }
      const changed = Object.keys(patch);
      if (changed.length) await command("task.update", { id: task.id, patch,
        lockFields: changed.filter((field) => EDITABLE_FIELDS.includes(field)), expectedUpdatedAt: task.updatedAt });
      if (missingRef.current) return; // A newer board refresh already removed this card.
      if (changed.length) pushToast(t("已保存"), "info");
      saveSucceeded = true;
      setEditing(false);
      resetDraft();
    } catch (cause) {
      if (cause.status === 404 && cause.message === "task-not-found") {
        // A deletion can win the race before the next board refresh reaches this window.
        missingRef.current = true;
        setMissingId(task.id);
        await onChanged();
      } else {
        setSaveFailure(cause.status === 409 ? t("任务已更新，请核对后再保存。") : t("保存失败：") + cause.message);
        if (cause.status === 409) await onChanged();
      }
    } finally {
      pendingSave.current = false;
      setSaving(false);
    }
    if (saveSucceeded) await onChanged();
  };

  const draftText = () => taskDraftText(draft) + (newSubtask.trim() ? "\n\n" + t("未添加的子任务") + "\n" + newSubtask : "")
      + (issueText.trim() ? "\n\n" + t("未添加的问题") + "\n" + issueText : "")
      + (progressDraft?.trim() ? "\n\n" + t("未保存的进展") + "\n" + progressDraft : "");
  const backupActions = () => h("div", { className: "sk-inline-actions" },
    h("button", { type: "button", className: "sk-text", onClick: async () => {
      const copied = await copyToClipboard(draftText());
      setCopyStatus(copied ? t("{0}已复制", [t("未保存的任务草稿")]) : t("浏览器拦截了剪贴板，请手动复制"));
    } }, t("复制完整草稿")),
    h("button", { type: "button", className: "sk-text", onClick: () => downloadTaskDraft(draftText(), pushToast) }, t("另存为文本")),
    copyStatus && h("span", { className: "sk-note-tiny", role: "status" }, copyStatus));
  const stopEdit = event => {
    if (pendingSave.current) return;
    saveOrigin.current = event.currentTarget;
    resetDraft();
    setEditing(false);
  };
  if (missing) {
    const text = draftText();
    const copy = async () => {
      const ok = await copyToClipboard(text);
      if (!ok) {
        recoveryText.current?.focus();
        recoveryText.current?.select();
      }
      pushToast(ok ? t("{0}已复制", [t("未保存的任务草稿")]) : t("浏览器拦截了剪贴板，请手动复制"), ok ? "info" : "error");
    };
    return h(React.Fragment, null,
      h("div", { className: "sk-mask", "data-window-drag-exclude": "", onClick: requestClose, "aria-hidden": "true" }),
      h("aside", { className: "sk-drawer sk-drawer-v3", ref: dialogRef, "data-window-drag-exclude": "",
        role: "dialog", "aria-modal": "true", "aria-labelledby": titleId },
        h("header", { className: "sk-drawer-head" }, h("h2", { className: "sk-drawer-title-v3", id: titleId }, t("未保存的任务草稿"))),
        h("div", { className: "sk-drawer-body" }, h("div", { className: "sk-drawer-sec" },
          h("p", { role: "alert" }, t("原任务已移出看板，未保存的草稿仍在这里。")),
          h("textarea", { ref: recoveryText, className: "sk-textarea", "aria-label": t("未保存的任务草稿"), rows: 12, readOnly: true, value: text }))),
        h("footer", { className: "sk-drawer-foot", "data-sk-reflow": "" },
          h("button", { type: "button", className: "sk-btn primary", onClick: copy }, t("复制完整草稿")),
          h("button", { type: "button", className: "sk-text", onClick: () => downloadTaskDraft(text, pushToast) }, t("另存为文本")),
          h("button", { type: "button", className: "sk-btn ghost", ref: discardTrigger, "aria-expanded": confirmDiscard,
            onClick: () => setConfirmDiscard(!confirmDiscard) }, t("放弃草稿并关闭")),
          confirmDiscard ? h("div", { role: "group", "aria-label": t("确认放弃草稿") },
            h("button", { type: "button", className: "sk-btn ghost", ref: cancelDiscard, onClick: cancelDraftDiscard }, t("取消")),
            h("button", { type: "button", className: "sk-btn danger", onClick: onDiscardDraft || onClose }, t("确认放弃草稿"))) : null)));
  }

  const run = async (label, fn, toastText) => {
    try {
      await fn();
      if (toastText) pushToast(toastText, "info");
      await onChanged();
    } catch (cause) {
      pushToast(t("{0}失败：{1}", [label, cause.message]), "error");
      if (cause.status === 409) await onChanged();
    }
  };

  const submitIssue = async (value, resolve) => {
    if (!value.trim() || missingRef.current || issueFlight.current) return;
    const receipt = { version: issueRevision.current };
    issueFlight.current = receipt;
    setIssueBusy(resolve ? "resolve" : "add");
    try {
      await command("task.issue", { id: task.id, text: value, resolve, expectedUpdatedAt: task.updatedAt });
      if (issueFlight.current !== receipt || missingRef.current) return;
      if (!resolve && issueRevision.current === receipt.version) setIssueText("");
      pushToast(resolve ? t("问题已解决") : t("已记录问题"), "info");
      await onChanged();
    } catch (cause) {
      if (issueFlight.current !== receipt || missingRef.current) return;
      pushToast(t("更新问题失败：{0}", [cause.message]), "error");
      if (!resolve && cause.status === 404 && cause.message === "task-not-found") {
        missingRef.current = true; setMissingId(task.id); await onChanged();
      } else if (cause.status === 409) await onChanged();
    } finally {
      if (issueFlight.current === receipt) { issueFlight.current = null; setIssueBusy(""); }
    }
  };

  const quickAction = async (operation, work) => {
    if (quickPending.current || protection.pending) return;
    quickPending.current = true;
    setQuickBusy(operation);
    try {
      await work();
    } finally {
      quickPending.current = false;
      setQuickBusy("");
    }
  };

  const quickPatch = (patch, label) => quickAction(Object.keys(patch)[0], async () => {
    try {
      const lockFields = Object.keys(patch).filter((field) => EDITABLE_FIELDS.includes(field));
      await command("task.update", { id: task.id, patch, ...(lockFields.length ? { lockFields } : {}),
        expectedUpdatedAt: task.updatedAt, ...(task.createdAt || Object.hasOwn(patch, "followUpDate") ?
          { expectedCreatedAt: task.createdAt ?? null } : {}) });
      if (label) pushToast(label, "info");
      await onChanged();
    } catch (cause) {
      pushToast(t("更新失败：") + cause.message, "error");
      if (cause.status === 409) await onChanged();
    }
  });

  // Manual cards are not reassessed in the background. Keep their optional
  // lock in Properties until a source exists or a field has been protected.
  const separateProtection = !hasAnalysisSource && !statusLocked;
  const statusProtection = task.archived || standalone ? null : h("div", { className: "sk-status-protection", "data-independent": !hasAnalysisSource || undefined, "data-locked": statusLocked || undefined },
    h("span", { role: "status" }, statusLocked ? h(Icon, { name: "lock", size: 12 }) : null,
      protection.pending === "status" ? t("保存中…") : statusLocked && hasAnalysisSource ? t("重新分析不会改动状态") :
        statusLocked ? t("状态已固定") : statusMode),
    h("button", { type: "button", className: "sk-text", "aria-disabled": protection.busy || undefined,
      title: !hasAnalysisSource ? t("独立任务不会随 DSH 会话自动更新。") :
        statusLocked ? t("下次分析可更新状态，不会立即改卡或调用模型。") : t("分析时保留当前状态。进度需单独保护。"),
      onClick: () => protection.toggle("status") },
      statusLocked ? unlockAction : t("保持我选的状态")));
  const schedule = h(TaskSchedule, {
    key: taskChoiceKey(task), task, disabled: protection.busy || Boolean(subtaskBusy || issueBusy || acceptBusy || analyzeBusy),
    saveReminder: next => {
      if (quickPending.current || !beforeLeave() || (task.followUpDate || null) === next) return false;
      void quickPatch({ followUpDate: next }, next ? t("跟进提醒已设为 {0}", [next]) :
        taskFollowUpDue(task, relativeDueDate(0)) ? t("已跟进") : t("已取消跟进提醒"));
      return true;
    },
    save: next => {
      if (quickPending.current || !beforeLeave() || (task.dueDate || null) === next) return false;
      void quickPatch({ dueDate: next }, next ? t("到期日已设为 {0}", [next]) : t("已清除到期日"));
      return true;
    },
  });
  const changeStatus = (next) => {
    if (!task.archived && next !== statusOf(task)) {
      void quickPatch({ status: next }, t("已移动到「{0}」", [STATUS_META[next].label]));
    }
  };

  const changePriority = next => {
    if (next !== (task.priority || "P2")) void quickPatch({ priority: next }, t("优先级已设为 {0}", [priorityOption(next)]));
  };

  const acceptTask = async (event) => {
    if (acceptBusy || protection.pending || !canAccept || accepted || remainingSubtasks || needsConsent) return;
    acceptTrigger.current = event.currentTarget;
    setAcceptBusy(true);
    try {
      await submitAcceptance(task, { id: task.id, expectedUpdatedAt: task.updatedAt,
        ...(versions.length ? { expectedCreatedAt: task.createdAt, keepDeliveryVersionIds: versions.map(v => v.versionId) } : {}) });
      await onChanged();
      pushToast(t("已确认验收"), "info");
    } catch (cause) {
      acceptTrigger.current = null;
      pushToast(t("验收失败：") + cause.message, "error");
      if (cause.status === 409) await onChanged();
    } finally {
      setAcceptBusy(false);
    }
  };

  const openProtection = () => {
    if (!beforeLeave() || !tracePanel.current) return;
    tracePanel.current.open = true;
    focusTaskDisclosure(protectionPanel.current);
  };

  // One write per card at a time. The input stays editable while the user prepares the next item.
  const archivedCompletion = task.archived && statusOf(task) === "done";
  const mutateSubtasks = async (key, op, fields, failure, optimistic, success) => {
    if (subtaskPending.current) return;
    subtaskPending.current = true;
    setSubtaskBusy(key);
    if (optimistic) setOptimisticSubtasks(optimistic);
    try {
      await command(op, { id: task.id, ...fields, expectedUpdatedAt: task.updatedAt });
      if (!missingRef.current) success?.();
      await onChanged();
    } catch (cause) {
      // SSE may already have displayed a newer list. Never reinstall the older click-time snapshot.
      setOptimisticSubtasks(null);
      pushToast(failure + cause.message, "error");
      if (key === "add" && cause.status === 404 && cause.message === "task-not-found") {
        missingRef.current = true;
        setMissingId(task.id);
        await onChanged();
      } else if (cause.status === 409) await onChanged();
    } finally {
      setOptimisticSubtasks(null);
      subtaskPending.current = false;
      setSubtaskBusy("");
    }
  };
  const importTodos = () => mutateSubtasks("import", "task.importTodos", {}, t("导入待办失败："), null,
    () => pushToast(t("已从会话导入待办"), "info"));
  const toggleSubtask = item => {
    if (archivedCompletion && item.done) return;
    const done = !item.done;
    return mutateSubtasks("toggle:" + item.id, "task.toggleSubtask", { subtaskId: item.id, done }, t("子任务更新失败："),
      subtasks.map(entry => entry.id === item.id ? { ...entry, done } : entry));
  };
  const addSubtask = () => {
    const text = newSubtask.trim(), version = subtaskDraftVersion.current;
    if (!text || archivedCompletion) return;
    return mutateSubtasks("add", "task.addSubtask", { text }, t("新增子任务失败："), null, () => {
      if (subtaskDraftVersion.current === version) setNewSubtask("");
    });
  };
  const removeSubtask = item => mutateSubtasks("del:" + item.id, "task.removeSubtask", { subtaskId: item.id },
    t("删除子任务失败："), subtasks.filter(entry => entry.id !== item.id));

  const nativeState = archiveSessionState(host, session.sessionId);
  const sessionState = sessionLiveState(task, host, { sessionId: session.sessionId });
  const reviewNative = (mode, id) => {
    if (!beforeLeave() || !reviewedNativeLink(task, id)) return;
    nativeTrigger.current = document.activeElement;
    setNativeReview(createNativeReview(mode, id));
  };
  const openSourceSession = async (id) => {
    if (!beforeLeave()) return;
    if (archiveSessionState(host, id) === "archived") {
      if (reviewedNativeLink(task, id)) reviewNative("restore", id);
      else pushToast(t("DSH 会话已归档，请在 DSH 中核对。"), "info");
      return;
    }
    const origin = dialogRef.current;
    const opened = await ctxProps?.openSession?.(id);
    if (opened === null || dialogRef.current !== origin) return;
    if (opened) onClose();
    else pushToast(t("当前无法打开会话"), "error");
  };
  const openSession = () => openSourceSession(session.sessionId);

  const versionButton = refText => {
    const row = reportedRows?.get(refText);
    if (!row) return null;
    const latest = row.versions.at(-1);
    return h("button", { type: "button", className: "sk-btn sk-btn-tight", "aria-haspopup": "dialog",
      "aria-description": refText, disabled: protection.busy || !task.updatedAt, onClick: event => {
        if (!beforeLeave()) return;
        event.currentTarget.focus({ preventScroll: true });
        onVersion(task, { key: row.seriesKey, versionId: latest?.id, state: deliveryVerdict(row), tool: null });
      } }, latest ? t("查看版本") : t("登记版本"));
  };
  const reviewRemoval = (event, refText, link) => {
    if (!beforeLeave() || !task.updatedAt || protection.busy) return;
    setRemoval({ original: task, refText, link, trigger: { current: event.currentTarget } });
  };
  const attachedFile = file => h(FileSnapshot, {key:file.id, file, onRemove:() => run(t("移除文件信息"), () =>
    command("source.removeFile", {id:task.id, fileId:file.id, expectedUpdatedAt:task.updatedAt}), t("已移除文件信息"))});
  const artifactButton = (artifact) => h(ArtifactEntry, {
    key: artifact.id, artifact, task, host, desktopFiles, pushToast, beforePreview: beforeLeave, onPreview: onClose,
  });
  const artifactSource = primaryArtifact?.sessionId
    ? task.sessions?.find((item) => item.id === primaryArtifact.sessionId) : null;
  const deliveryDetails = primaryArtifact ? h("div", { className: "sk-overview-item", ref: primaryArtifact.kind === "deliverable" ? deliveryRef : null },
    h("h3", { tabIndex: primaryArtifact.kind === "deliverable" ? -1 : undefined }, primaryArtifact.kind === "deliverable" ? t("主交付物") : t("最近修改文件")),
    artifactButton(primaryArtifact),
    artifactSource ? h("span", { className: "sk-note-tiny" }, t("来源 · {0}", [artifactSource.title || t("关联会话")])) : null) : null;
  const acceptanceCriteria = task.acceptanceCriteria ? h("div", { className: "sk-overview-item" },
    h("h3", null, t("验收条件")), h(EvidenceQuote, { text: task.acceptanceCriteria })) : null;
  const referenceJump = task.reportedFiles?.length ? h("button", {
    type: "button", className: "sk-text sk-link-text sk-references-jump", onClick: showReferences,
  }, t("查看未核实的文件引用（{0}）", [task.reportedFiles.length]), h(Icon, { name: "chevron", size: 12 })) : null;
  const acceptanceHint = task.needsAcceptanceReview === true
    ? task.archived ? t("验收条件已变更，恢复归档任务后可重新验收。") : t("验收条件已变更，需重新验收。")
    : ready && signal?.text && signal.text !== primaryArtifact?.name ? signal.text : "";
  const remainingHint = (primary = false) => !accepted && canAccept && remainingSubtasks
    ? h("button", { type:"button", className: primary ? "sk-btn primary sk-checklist-primary" : "sk-text sk-checklist-jump", onClick: openRemaining },
        t("查看剩余 {0} 项子任务", [remainingSubtasks])) : null;
  const acceptanceButton = canAccept ? h("button", {
    type: "button",
    ref: accepted ? acceptedBadge : undefined,
    className: cx("sk-btn", manual?.verified && "is-accepted", focusAcceptance && "primary"),
    onClick: acceptTask,
    "aria-disabled": accepted || acceptBusy || needsConsent || remainingSubtasks > 0 || Boolean(protection.pending),
    disabled: !accepted && (remainingSubtasks > 0 || Boolean(protection.pending) || needsConsent),
    "aria-busy": acceptBusy || undefined,
  }, manual?.verified ? h(Icon, { name: "check", size: 13 }) : null,
    accepted ? manual.label : acceptBusy ? t("正在确认…") : versions.length ? t("仅验收整项") : acceptanceActionLabel(task)) : null;

  const startContinue = (target, purpose) => { if (beforeLeave()) onContinue?.(target, purpose, purpose === "verify" ? primaryArtifact?.sessionId : undefined); };

  const draftIssue = (issue) => {
    if (!beforeLeave()) return;
    const source = issue.sessionId;
    const linked = source && (source === session.sessionId || task.sessions?.some(item => item.id === source));
    onContinue?.(session.sessionId ? "session" : "newSession", "continue", linked ? source : undefined,
      { issue, title: task.title, createdAt: task.createdAt, updatedAt: task.updatedAt });
  };

  const openTerminal = async () => {
    if (!session.sessionId || !beforeLeave()) return;
    const ok = await host.openTerminal?.(session.sessionId);
    if (ok === null) return; // The user chose another destination.
    if (!ok) {
      pushToast(t("无法打开来源会话的终端，请确认该会话可用且 DSH 已启用终端。"), "error");
      return;
    }
    onClose();
  };

  const copySessionId = async () => {
    const ok = await copyToClipboard(session.sessionId);
    pushToast(ok ? t("会话 ID 已复制") : t("浏览器拦截了剪贴板，请手动复制"), ok ? "info" : "error");
  };

  const removeTask = async () => {
    if (!beforeLeave()) return;
    const reviewed = deletion.begin();
    if (!reviewed) return;
    try {
      const result = await command("task.delete", reviewed);
      notifyTaskDeleted(result, pushToast, onChanged, task.title);
      onClose();
      await onChanged();
    } catch (cause) {
      pushToast(t("删除失败：") + cause.message, "error");
      if (cause.status === 409) await onChanged();
    } finally { deletion.finish(); }
  };

  const analyzeNow = async () => {
    if (task.archived || !hasAnalysisSource || protection.pending || analyzeFlight.current || !beforeLeave()) return;
    const owner = {};
    analyzeFlight.current = owner;
    if (!tracePanel.current?.open) focusTaskDisclosure(tracePanel.current);
    setAnalyzeReceipt(null); setAnalyzeBusy(true);
    try {
      const result = await command("task.analyze", { id: task.id, expectedUpdatedAt: task.updatedAt,
        expectedRoute: expectedModelRoute(settings, aiRoute, budgetEmpty) });
      if (analyzeFlight.current === owner) setAnalyzeReceipt(assessmentReceipt(result?.data, task.id));
    } catch (cause) {
      if (analyzeFlight.current === owner) setAnalyzeReceipt({ title: t("本次结果未确认"), text: analyzeErrorToast(cause), warn: true });
    } finally {
      if (analyzeFlight.current === owner) {
        analyzeFlight.current = null; setAnalyzeBusy(false);
        void onChanged(); // A readback only. Never repeat a possibly delivered review.
      }
    }
  };

  const changeArchive = () => {
    if (quickPending.current || (!task.archived && !beforeLeave())) return;
    return quickAction("archive", () => run(task.archived ? t("恢复") : t("归档"), async () => {
      const { data } = await command("task.archive", { id: task.id, archived: !task.archived, expectedUpdatedAt: task.updatedAt });
      notifyTaskArchive(task, data, standalone, pushToast, onChanged);
      if (!task.archived) onClose();
    }));
  };

  const jobSession = !standalone && settings?.jobReceipts === true && task.createdAt && task.updatedAt &&
    (task.primarySessionId || task.sessions?.[0]?.id);
  const drawerMenuItems = [
    { label: task.pinned ? t("取消置顶") : t("置顶任务"), icon: "arrow", run: () => run(task.pinned ? t("取消置顶") : t("置顶任务"), () => command("task.pin", { id: task.id, pinned: !task.pinned, expectedUpdatedAt: task.updatedAt }), task.pinned ? t("已取消置顶") : t("已置顶")) },
    { label: t("编辑详情"), icon: "edit", run: () => editPlanning("title") },
    { label: t("复制任务标题"), icon: "copy", run: () => copyWithToast(task.title, t("任务标题"), pushToast) },
    ...(jobSession ? [{ label: t("复制作业关联信息"), icon: "copy", run: () => copyWithToast(JSON.stringify({
      taskId: task.id, taskCreatedAt: task.createdAt, sessionId: jobSession,
    }), t("作业关联信息"), pushToast) }] : []),
    { label: analyzeBusy ? t("重新分析中…") : t("重新分析"), icon: "spark", disabled: Boolean(task.archived || protection.pending) || !hasAnalysisSource || analyzeBusy, run: analyzeNow },
    { label: t("查看字段保护"), icon: "lock", run: openProtection },
    "divider",
    { label: task.archived ? t("恢复任务") : t("归档任务"), icon: "archive", disabled: protection.busy, run: changeArchive },
    ...(!task.archived && canOfferLinkedArchive(task, host) ?
      [{ label: t("归档任务和主会话…"), icon: "archive", run: () => reviewNative("archive-task", task.primarySessionId) }] : []),
    deletion.item(removeTask),
  ];
  const askAboutTask = () => { if (beforeLeave()) onAskChat?.(task); };
  const footerMenuItems = [
    !roomy && onAskChat && { label: t("就此任务快聊"), icon: "chat", run: askAboutTask },
    resumeExternal ? { label: t("查看来源记录"), icon: "chat", run: () => focusTaskDisclosure(externalPanel.current) } :
    { label: externalOnly ? t("在 DSH 中起草") : t("新会话继续"), icon: "spark", run: () => startContinue("newSession", "continue") },
    !externalOnly && { label: session.sessionId ? t("打开终端") : t("打开终端（未关联会话）"), icon: "tool", disabled: !session.sessionId, run: openTerminal },
    !externalOnly && { label: t("复制会话 ID"), icon: "copy", disabled: !session.sessionId, run: copySessionId },
  ];
  const visibleProjects = projects.filter((project) => !project.archived || project.id === task.projectId);
  const scopeLabel = taskScopeLabel(task);

  // One source entry in the reading flow; opening it never requests or analyzes the external conversation.
  const externalBrief = refs.length ? h("div", {className:"sk-drawer-source-brief"},
    h("details", {ref:externalPanel, className:"sk-external-source"},
      h("summary",{className:"sk-source-jump"},
        h("span",{className:"sk-source-name"}, h(Icon,{name:"chat",size:13}), t("来源：{0}", [toolLabels]), h(Icon,{name:"chevron",size:12})),
        lastSourceActivity > 0 ? h("time", {dateTime:new Date(lastSourceActivity).toISOString(), title:new Date(lastSourceActivity).toLocaleString(displayLocale())},
          t("会话活动 {0}", [shortTime(lastSourceActivity)])) : null),
      !bareExternal ? h("p", {className:"sk-note-tiny"}, t("这里显示来源信息。要更新进展，请在项目中打开此工具，选择“提取进展”。")) : null,
      refs.map(ref => h("article", {key:ref.tool + ":" + ref.nativeId, className:"sk-source-row"},
        h("strong", null, ref.title === ref.nativeId ? t("未命名会话") : ref.title),
        h("small", null, [toolNameOf(ref.tool), timeValue(ref.at) ? new Date(timeValue(ref.at)).toLocaleString(displayLocale()) : ""].filter(Boolean).join(" · ")),
        !task.archived ? h(AttachLocalFile, { task, source:ref, onChanged, pushToast }) : null,
        h("details", {className:"sk-source-connection"},
          h("summary", null, t("连接信息")),
          h("dl",{className:"sk-trace-facts"}, h("dt",null,t("目录")), h("dd",null,ref.directory),
            h("dt",null,t("会话 ID")), h("dd",null,ref.nativeId)),
          h("div", {className:"sk-inline-actions"}, h("button", { type:"button", className:"sk-text",
            onClick:() => copyWithToast(ref.nativeId, t("会话 ID"), pushToast) }, t("复制会话 ID")),
            h("button", {type:"button",className:"sk-text",onClick:() => run(t("解除关联"), () =>
              command("source.unlink", {id:task.id, tool:ref.tool, nativeId:ref.nativeId, expectedUpdatedAt:task.updatedAt}), t("已解除关联"))}, t("解除关联")))))),
    ),
    bareExternal ? h("p", null, t("这里只带入了会话标题和活动时间，没有导入对话正文。")) : null) : null;

  const subtaskRows = (subtasksExpanded ? subtasks : subtasks.slice(0, 8)).map((item) =>
    h(
      "div",
      { key: item.id, className: cx("sk-subtask", item.done && "done") },
      h(
        "button",
        {
          type: "button",
          className: "sk-subtask-toggle",
          ref: item === firstIncomplete ? firstIncompleteRef : undefined,
          "aria-pressed": item.done,
          disabled: Boolean(subtaskBusy) || Boolean(archivedCompletion && item.done),
          "aria-label": item.done ? t("标记未完成：{0}", [item.text]) : t("标记完成：{0}", [item.text]),
          onClick: () => toggleSubtask(item),
        },
        h("span", { className: "sk-subtask-box" }, item.done ? h(Icon, { name: "check", size: 10 }) : null),
        h("span", { className: "sk-subtask-text" }, item.text),
      ),
      h(
        "button",
        { type: "button", className: "sk-subtask-del", disabled: Boolean(subtaskBusy), title: t("删除子任务"), "aria-label": t("删除子任务：{0}", [item.text]), onClick: () => removeSubtask(item) },
        h(Icon, { name: "close", size: 11 }),
      ),
    ),
  );

  return h(
    React.Fragment,
    null,
    h("div", {
      className: "sk-mask",
      "data-window-drag-exclude": "",
      onClick: requestClose,
      "aria-hidden": "true",
    }),
    h(
      "aside",
      {
        className: "sk-drawer sk-drawer-v3",
        "data-window-drag-exclude": "",
        ref: dialogRef,
        role: "dialog",
        "aria-modal": continueOpen || nativeReview || removal || progressOpen ? undefined : "true",
        inert: inertProp(continueOpen || Boolean(nativeReview || removal) || progressOpen),
        "aria-labelledby": titleId,
        onClick: (event) => event.stopPropagation(),
        onKeyDown: (event) => {
          if (event.defaultPrevented || isComposingKey(event)) return;
          if (editing && (event.metaKey || event.ctrlKey) && event.key === "Enter" && !saving) {
            event.preventDefault();
            if (!discardEdit && !event.repeat) {
              if (unresolved) focusConflicts();
              else void save();
            }
          } else if (!editing && onOpenTask && event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey &&
              (event.key === "ArrowUp" || event.key === "ArrowDown")) {
            // Native selects/date pickers and inline editors own their arrows, even outside edit mode.
            const target = event.target;
            if (target?.isContentEditable || target?.closest?.(
              'input, textarea, select, form, [role="textbox"], [role="combobox"], [role="listbox"], [role="menu"], [role="tablist"], [role="slider"], [role="spinbutton"], .sk-pills, .sk-subtask-add'
            ) || target?.closest?.('[role="dialog"], [role="alertdialog"]') !== event.currentTarget) return;
            const id = event.key === "ArrowUp" ? prevTaskId : nextTaskId;
            if (!id) return;
            event.preventDefault();
            onOpenTask(id);
          }
        },
      },
      h(
        "header",
        { className: "sk-drawer-head" },
        h(
          "button",
          { type: "button", className: "sk-iconbtn-v3 sk-drawer-back", title: t("关闭任务详情"), "aria-label": t("关闭任务详情"), onClick: requestClose },
          h(Icon, { name: "close", size: 16 }),
        ),
        h("div", { className: "sk-drawer-head-text" },
          scopeLabel ? h("div", { className: "sk-drawer-kicker", title: scopeLabel }, scopeLabel) : null,
          h("h2", { className: "sk-drawer-title-v3", id: titleId, title: task.title }, task.title)),
        (prevTaskId || nextTaskId) && onOpenTask ? h("div", { className: "sk-drawer-pager" },
          h("button", { type: "button", className: "sk-iconbtn-v3", disabled: editing || !prevTaskId, title: t("上一项任务（Alt+↑）"), "aria-label": t("上一项任务"),
            onClick: () => prevTaskId && onOpenTask(prevTaskId) }, h(Icon, { name: "chevronDown", size: 13, className: "sk-icon-flip" })),
          h("button", { type: "button", className: "sk-iconbtn-v3", disabled: editing || !nextTaskId, title: t("下一项任务（Alt+↓）"), "aria-label": t("下一项任务"),
            onClick: () => nextTaskId && onOpenTask(nextTaskId) }, h(Icon, { name: "chevronDown", size: 13 }))) : null,
        !editing && h(QuickMenuButton, { label: t("更多任务操作"), expanded: Boolean(moreAnchor), onOpen: (anchor) => anchor ? setMoreAnchor(anchor) : closeMore() }),
        moreAnchor ? h(QuickMenu, { anchor: moreAnchor, label: t("更多任务操作"), items: drawerMenuItems, onClose: closeMore }) : null,
      ),
      h(
        "div",
        { className: "sk-drawer-body" },
        h(
          "div",
          { className: "sk-drawer-sec sk-drawer-lead" },
          editing ? h("h3", { className: "sk-drawer-sec-title" }, t("编辑任务")) : null,
          editing
            ? h(
                "fieldset",
                { className: "sk-edit-fields", disabled: saving || discardEdit, "aria-busy": saving, "aria-label": t("编辑任务") },
                h("label", { className: "sk-edit-row" }, h("span", { className: "sk-edit-label" }, t("标题")), h("input", { className: "sk-input", "aria-label": t("标题"), "data-planning-field": "title", value: draft.title, maxLength: TEXT_LIMITS.title, onChange: (event) => update({ title: event.target.value }) })),
                h("label", { className: "sk-edit-row" }, h("span", { className: "sk-edit-label" }, t("目标")), h("textarea", { className: "sk-textarea", "aria-label": t("目标"), "data-planning-field": "goal", value: draft.goal, maxLength: TEXT_LIMITS.goal, rows: 3, onChange: (event) => update({ goal: event.target.value }) })),
                h("label", { className: "sk-field" }, t("验收条件"),
                  h("textarea", { className: "sk-textarea", value: draft.acceptanceCriteria, maxLength: TEXT_LIMITS.acceptanceCriteria,
                    rows: 3, placeholder: t("写下可检查的结果或验证步骤"), onChange: (event) => update({ acceptanceCriteria: event.target.value }) })),
                h(TaskTagField, { value: draft.tags, invalid: invalidTags, onChange: tags => update({ tags }) }),
                h(TaskPlanningFields, { values: draft, update, projects }),
                h(
                  "div",
                  { className: "sk-edit-row" },
                  h("span", { className: "sk-edit-label" }, t("状态")),
                  h(OptionPills, {
                    label: t("状态"),
                    value: draft.status,
                    compact: true,
                    disabled: Boolean(task.archived),
                    onChange: (value) => update({ status: value }),
                    options: STATUS_ORDER.map((status) => ({ value: status, label: STATUS_META[status].label, dot: "is-" + status })),
                  }),
                  task.archived ? h("span", { className: "sk-note-tiny" }, t("请先恢复归档任务再更改状态")) : null,
                ),
                h(
                  "div",
                  { className: "sk-edit-row" },
                  h("span", { className: "sk-edit-label" }, t("优先级")),
                  h(OptionPills, {
                    label: t("优先级"),
                    value: draft.priority,
                    compact: true,
                    onChange: (value) => update({ priority: value }),
                    options: PRIORITY_ORDER.map((priority) => ({ value: priority, label: priorityOption(priority) })),
                  }),
                ),
                h(
                  "label",
                  { className: "sk-edit-row" },
                  h("span", { className: "sk-edit-label" }, t("进度")),
                  h("input", {
                    className: "sk-slider",
                    type: "range",
                    min: 0,
                    max: 100,
                    step: 5,
                    "aria-label": t("进度"),
                    value: draft.progress === null ? 0 : draft.progress,
                    onChange: (event) => update({ progress: Number(event.target.value) }),
                  }),
                  h("span", { className: "sk-note-tiny" }, draft.progress === null ? "—" : draft.progress + "%"),
                ),
              )
            : h(
                React.Fragment,
                null,
                h("div", { className: "sk-drawer-at-a-glance" },
                  h("div", { className: cx("sk-drawer-status", roomy && !task.archived && "is-expanded"), "data-sk-reflow": "" },
                    roomy && !task.archived ? h(OptionPills, {
                      label: t("状态"), value: statusOf(task), disabled: protection.busy,
                      options: STATUS_ORDER.map(status => ({ value: status, label: STATUS_META[status].label, dot: "is-" + status })),
                      segmented: true, compact: true, onChange: changeStatus,
                    }) : h(React.Fragment, null,
                      h("span", { className: "sk-dot is-" + statusOf(task), "aria-hidden": true }),
                      h("select", { className: "sk-select", "aria-label": t("状态"), value: statusOf(task),
                        disabled: protection.busy || task.archived, onChange: event => changeStatus(event.target.value) },
                        STATUS_ORDER.map(status => h("option", { key: status, value: status }, STATUS_META[status].label))))),
                  task.archived ? h("span", { className: "sk-note-tiny" }, t("已归档")) :
                    separateProtection ? null : statusProtection,
                  progressText ? useChecklist && firstIncomplete ? h("button", { type: "button", className: "sk-text sk-drawer-progress",
                    "aria-label": t("查看子任务") + " · " + progressText, onClick: openRemaining }, progressText, h(Icon, { name: "chevron", size: 12 })) :
                    h("span", { className: "sk-drawer-progress" }, progressText) : null,
                  onSimpleDone && h("button", { type: "button", className: "sk-btn sk-drawer-done",
                    disabled: protection.busy || Boolean(subtaskBusy || issueBusy || acceptBusy || analyzeBusy),
                    onClick: () => { if (beforeLeave()) onSimpleDone(); },
                  }, h(Icon, { name: "check", size: 13 }), t("标记完成")),
                  !task.archived && task.updatedAt && canUpdateProgress ? h("button", {
                    type: "button", className: "sk-btn sk-add-progress", ref: progressTrigger, "aria-haspopup": "dialog",
                    disabled: protection.busy || Boolean(subtaskBusy || issueBusy || acceptBusy || analyzeBusy),
                    onClick: () => { if (beforeLeave()) setProgressDraft(""); },
                  }, h(Icon, { name: "plus", size: 13 }), t("补充进展")) : null,
                  h("button", { type: "button", className: "sk-text sk-summary-edit", ref: editButton, disabled: saving || Boolean(protection.pending),
                    onClick: () => editPlanning("title") }, h(Icon, { name: "edit", size: 12 }), t("编辑"))),
                !task.archived && task.status !== "done" && schedule,
                protection.reply?.error && protection.reply.touched === "status" ?
                  h("span", {role:"status", className:"sk-field-lock-receipt", "data-tone":"warn"}, protection.reply.text) : null,
                pending.length ? renderPendingInteractions(pending, { openSession: openSourceSession, pushToast }) : null,
                showAcceptance ? h("section", {
                  className: cx("sk-acceptance-summary", manual?.verified && "is-accepted"),
                  "aria-label": t("交付与验收"),
                },
                  h("div", { className: "sk-acceptance-heading" },
                    h("h3", null, t("交付与验收")),
                    manual ? h("div", { className: "sk-overview-actions" },
                      !accepted || !acceptanceButton ? h("span", { className: "sk-acceptance-state" }, manual.label) : null,
                      accepted || !versions.length ? acceptanceButton : null) :
                      ready || sessionCompletion ? h("span", { className: "sk-acceptance-state" }, ready ? signal.label : sessionCompletion) : null),
                  acceptanceHint ? h("p", { className: "sk-note-tiny" }, acceptanceHint) : null,
                  deliveryDetails,
                  referenceJump,
                  acceptanceCriteria,
                  versions.length ? h("div", { className: "sk-version-actions", ref: versionList },
                    versions.map((version, index) => h("div", { key: version.versionId },
                      h("span", null, deliveryActionText(version),
                        version.reviewNote ? h("small", null, version.reviewNote) : null),
                      h("button", { type: "button", className: cx("sk-btn", !index && "primary"),
                        "aria-haspopup": "dialog", "aria-description": deliveryActionText(version),
                        onClick: () => onVersion(task, version) }, deliveryActionLabel(version)))),
                    !accepted && canAccept ? h("div", null,
                      h("label", null, h("input", { type: "checkbox", checked: !needsConsent,
                        disabled: acceptBusy || remainingSubtasks > 0 || Boolean(protection.pending),
                        onChange: event => setKeptVersions(event.target.checked ? versionKey : null) }),
                      versions.every(v => v.state === "revise")
                        ? t("仅验收整项，保留 {0} 个退修版本", [versions.length])
                        : t("仅验收整项，保留 {0} 个待处理版本", [versions.length])),
                      acceptanceButton) : null) : null,
                  focusAcceptance && remainingSubtasks > 0 ? h("span", { className:"sk-note-tiny" }, t("还需完成 {0} 个子任务", [remainingSubtasks])) : remainingHint()) : null,
                h("div", { className: "sk-task-overview" },
                  !pending.length && !task.writeOverlap && !issueSignal && (overviewSignal?.text || overviewSignal?.sessionId || overviewSignal?.taskId || nextSuggestion) ? h("div", { className: "sk-overview-item sk-drawer-next" },
                      h("h3", null, overviewSignal?.label && overviewSignal.label !== progressText ? overviewSignal.label : t("下一步")),
                      overviewSignal?.taskId && tasks.some((item) => item.id === overviewSignal.taskId)
                        ? h("div", null, h("button", { type: "button", className: "sk-text sk-link-text", onClick: () => onOpenTask(overviewSignal.taskId) }, overviewSignal.text))
                        : overviewSignal?.text || nextSuggestion ? h(EvidenceQuote, { text: overviewSignal?.text || nextSuggestion }) : null,
                      overviewSignal?.sessionId ? h("div", null, h("button", { type: "button", className: "sk-text sk-link-text", onClick: () => openSourceSession(overviewSignal.sessionId) }, t("打开失败会话"))) : null) : null,
                  overviewSignal?.kind === "due" && overviewSignal.text && nextSuggestion &&
                    !pending.length && !task.writeOverlap && !issueSignal && overviewSignal.text !== nextSuggestion &&
                    h("div", { className: "sk-overview-item sk-drawer-next" },
                      h("h3", null, t("下一步")), h(EvidenceQuote, { text: nextSuggestion })),
                  task.writeOverlap ? h("div", { className: "sk-overview-item" },
                    h("h3", null, t("可能同时修改")), h("p", null, task.writeOverlap.path),
                    renderSessionActions(task.writeOverlap.sessions.map((item) => ({
                      ...item, label: t("写入 {0}{1}", [relTime(item.at), item.seq ? ` · #${item.seq}` : ""]),
                    })), openSourceSession, t("近期写入的会话"))) : null,
                  !showAcceptance ? deliveryDetails : null,
                  !showAcceptance && canAccept ? referenceJump : null,
                  showBrief ? h("div", { className: "sk-overview-item sk-task-purpose" },
                    h("h3", null, goal?.text ? t("目标") : t("备注")), h(EvidenceQuote, { text:briefText })) : null,
                  externalBrief,
                  !showAcceptance && canAccept ? acceptanceCriteria : null,
                  !focusAcceptance && !manual && !versions.length && acceptanceButton ? h("div", { className: "sk-overview-actions" },
                    !showAcceptance ? remainingHint() : null, acceptanceButton) : null),
              ),
          editing && !saving && !discardEdit && unresolved
            ? h("section", { ref: conflictPanel, className: "sk-edit-conflict sk-task-conflicts", "aria-label": t("核对修改") },
              h("strong", null, t("逐项选择，再保存任务。")),
              changes.conflicts.map(field => h("div", { key: field, "data-field": field, tabIndex: -1,
                role: "group", "aria-label": t("核对修改") + " · " + lockedFieldLabel(field) },
                h("strong", null, lockedFieldLabel(field)),
                h("div", { className: "sk-task-compare" }, [true, false].map(mine => h("div", { key: String(mine) },
                  h("small", null, mine ? t("我的草稿") : t("看板最新内容")),
                  h("p", { tabIndex: 0 }, taskEditLabel(field, (mine ? draft : values)[field], projects)),
                  h("button", { type: "button", className: "sk-btn", onClick: event => {
                    if (!(event.detail > 1)) rebaseDraft(field, mine);
                  } },
                    mine ? t("保留我的修改") : t("采用最新值"))))))),
              backupActions())
            : null,
        ),
        h(TaskIssues, { task, text: issueText, change: changeIssue, submit: submitIssue, busy: issueBusy, inputRef: issueInput,
          clear: () => { changeIssue(""); issueInput.current?.focus(); }, openSourceSession, onDraft: onContinue && !task.archived ? draftIssue : null, panelRef: issuePanel }),
        jobSession && !editing ? h(JobReceipts, { task, key: JSON.stringify([task.id, task.createdAt, task.updatedAt, jobSession]) }) : null,
        files.length ? h("section", {className:"sk-drawer-sec sk-drawer-files", "aria-label":t("关联文件")},
          h("h3", {className:"sk-drawer-sec-title"}, t("关联文件"), h("small",{className:"sk-fold-count"},files.length)),
          files.slice(0,3).map(attachedFile), files.length > 3 ? h("details", {className:"sk-source-connection"},
            h("summary", null, t("其他文件（{0}）", [files.length - 3])), files.slice(3).map(attachedFile)) : null) : null,
        h(
          "div",
          { className: cx("sk-drawer-sec sk-work-checklist", !subtasks.length && !enteringSubtask && "is-empty") },
          h(
            "div",
            { className: "sk-drawer-sec-head" },
            subtasks.length || enteringSubtask ? h("h3", { className: "sk-drawer-sec-title", ref: checklistHeading, tabIndex: -1 }, t("子任务")) :
              !archivedCompletion ? h("button", { type:"button", className:"sk-text sk-checklist-start", "aria-expanded":false,
                "aria-controls":subtaskFormId, onClick:() => setEnteringSubtask(true) }, h(Icon,{name:"plus",size:13}), t("新增子任务")) : null,
            subtasks.length ? h("span", { className: "sk-note-tiny" }, bounded?.historical
              ? t("历史子任务：{0}/{1}", [subtaskDone, subtasks.length]) : task.sessionContext?.todoCoverage
              ? t("已列出 {0} 项", [subtasks.length]) : `${subtaskDone}/${subtasks.length}`) : null,
            h("span", { className: "sk-grow" }),
            session.sessionId ? h("button", { type: "button", className: "sk-text", onClick: importTodos, disabled: Boolean(subtaskBusy) }, subtaskBusy === "import" ? t("导入中…") : t("从会话导入待办")) : null,
          ),
          bounded?.value === null && task.sessionContext?.verificationPending && task.sessionContext.todoCoverage !== "partial" &&
            subtasks.length > 0 && subtaskDone === subtasks.length ?
            h("span", {className:"sk-note-tiny"}, t("待办已勾完，验证结果仍待确认")) : null,
          subtasks.length
            ? h(
                "div",
                { className: "sk-subtasks" },
                subtaskRows,
                subtasks.length > 8
                  ? h("button", { type: "button", className: "sk-text sk-subtask-more", onClick: () => setSubtasksExpanded((value) => !value) }, subtasksExpanded ? t("收起") : t("展开全部 {0} 项", [subtasks.length]))
                  : null,
              )
            : null,
          h(
            "div",
            { className: "sk-subtask-add", id:subtaskFormId, hidden:!subtasks.length && !enteringSubtask },
            h("input", {
              className: "sk-input",
              "aria-label": t("新增子任务"),
              ref: subtaskInput, onFocus:() => setEnteringSubtask(true), value: newSubtask, readOnly: Boolean(archivedCompletion),
              maxLength: TEXT_LIMITS.subtaskText,
              placeholder: t("新增子任务…"),
              onChange: (event) => { subtaskDraftVersion.current++; setNewSubtask(event.target.value); },
              onKeyDown: (event) => {
                if (event.key === "Enter" && !isComposingKey(event) && !subtaskPending.current && !archivedCompletion) addSubtask();
              },
            }),
            h("button", { type: "button", className: "sk-btn", onClick: addSubtask, disabled: !newSubtask.trim() || Boolean(subtaskBusy) || Boolean(archivedCompletion) }, t("添加")),
            newSubtask.trim() ? h("button", { type: "button", className: "sk-text", disabled: subtaskBusy === "add", "aria-label": t("清空子任务输入"),
              onClick: () => { subtaskDraftVersion.current++; setNewSubtask(""); subtaskInput.current?.focus(); } }, t("清空")) : null,
          ),
        ),
        archivedCompletion ? h("p", { className: "sk-note-tiny" }, t("任务已归档且已完成。请先恢复任务，再新增子任务或取消勾选。")) : null,
        !editing ? h(React.Fragment, null,
          !task.archived && task.projectId && h(TaskMemorySuggestions, {
            key: task.projectId, task, tasks: memoryTasks, project: visibleProjects.find(item => item.id === task.projectId), pushToast,
          }),
          h("details", { className: "sk-drawer-sec sk-drawer-fold sk-props-fold" },
            h("summary", null, t("任务属性")),
            h("div", { className: "sk-drawer-inline-props" },
              task.tags?.length ? h("div", { className: "sk-drawer-prop-row" },
                h("span", { className: "sk-drawer-prop-label" }, t("标签")),
                h("span", { className: "sk-task-tags" }, task.tags.join(listSeparator()))) : null,
              h("div", { className: "sk-drawer-prop-row", "data-sk-reflow": "" },
                h("span", { className: "sk-drawer-prop-label" }, t("优先级")),
                roomy ? h(OptionPills, {
                  label: t("优先级"), value: task.priority || "P2", options: PRIORITY_ORDER.map(value => ({ value, label: priorityOption(value) })),
                  onChange: changePriority, disabled: protection.busy, compact: true, segmented: true,
                }) : h("select", { className: "sk-select", "aria-label": t("优先级"),
                  value: task.priority || "P2", disabled: protection.busy, onChange: event => changePriority(event.target.value),
                }, PRIORITY_ORDER.map(priority => h("option", { key: priority, value: priority }, priorityOption(priority))))),
              visibleProjects.length ? h("label", { className: "sk-drawer-prop-row" },
                h("span", { className: "sk-drawer-prop-label" }, t("项目")),
                h("select", { className: "sk-select",
                  "aria-label": t("所属项目"),
                  title: visibleProjects.find((project) => project.id === task.projectId)?.name,
                  value: task.projectId || "",
                  disabled: protection.busy,
                  onChange: (event) => {
                    const projectId = event.target.value || null;
                    if ((task.projectId || null) !== projectId) void quickPatch({ projectId }, t("已更新项目归属"));
                  },
                }, h("option", { value: "" }, t("未归属项目")),
                visibleProjects.map((project) => h("option", { key: project.id, value: project.id },
                  (project.displayName || project.name) + (project.archived ? t("（已归档）") : ""))))) : null,
              (task.archived || task.status === "done") && schedule,
              separateProtection && statusProtection,
              h("div", { className: "sk-drawer-plan" },
                !standalone && locked.length > 0 ? h("button", {
                  type: "button",
                  className: "sk-lock-badge",
                  title: t("查看字段保护"), onClick: openProtection,
                }, h(Icon, { name: "lock", size: 11 }), t("已锁定 {0} 项", [locked.length])) : null,
                h("button", { type: "button", className: "sk-text sk-planning-action", onClick: () => editPlanning("notes") },
                  task.notes ? t("编辑备注") : t("添加备注"))))),
          (goal?.text && task.notes) || (!showAcceptance && !canAccept && acceptanceCriteria) ? h("details", { className: "sk-drawer-sec sk-drawer-fold sk-context-fold" },
            h("summary", null, t("任务说明")),
            !showAcceptance && !canAccept ? acceptanceCriteria : null,
            goal?.text && task.notes ? h("div", { className: "sk-overview-item" }, h("h3", null, t("备注")), h("p", { className: "sk-preserve-lines" }, task.notes)) : null) : null,
          h("details", { ref: tracePanel, className: "sk-drawer-sec sk-drawer-fold sk-task-trace" },
            h("summary", null, standalone ? t("任务记录") : t("来源与分析")),
            h("dl", { className: "sk-trace-facts" },
              h("dt", null, t("建卡方式")), h("dd", null, traceCreationLabel(task)),
              !standalone && (!externalOnly || aiInfo) ? h(React.Fragment, null, h("dt", null, t("最近保存的分析")), h("dd", null, aiInfo
                ? [traceEngine(aiInfo.engine), aiModelText, aiInfo.analyzedAt ? relTime(aiInfo.analyzedAt) : "",
                  aiInfo.engine === "llm" && aiInfo.confidence !== null ? t("置信度 {0}%", [aiInfo.confidence]) : "",
                  aiStale ? t("可能已过期") : ""].filter(Boolean).join(" · ") : t("未记录"))) : null,
              !externalOnly || task.needsAcceptanceReview || manual ? h(React.Fragment, null, h("dt", null, t("人工验收")),
                h("dd", null, task.needsAcceptanceReview ? t("待重新验收") : manual?.label || t("无人工验收记录"))) : null),
            !standalone && h(FieldProtection, {key:task.id + ":" + task.createdAt, task, panelRef:protectionPanel, protection}),
            aiInfo?.reason ? h("p", { className: "sk-trace-reason" }, aiInfo.reason) : null,
            !task.archived && hasAnalysisSource ? h("div", { className:"sk-trace-review" },
              h("button", { type:"button", className:"sk-btn", "aria-disabled":analyzeBusy || Boolean(protection.pending) || undefined, onClick:analyzeNow },
                h(Icon, { name:"refresh", size:13 }), t("重新分析")),
              h("small", null, !settings?.aiEnabled ? t("只用本地规则；不会代为验收。") :
                budgetEmpty ? t("今日分析额度已用完。当前仅可用本地规则；不会代为验收。") :
                aiRoute?.ok === false ? t("当前模型不可用。仅可用本地规则；不会代为验收。") :
                  aiRoute?.ok ? t("将会话摘要发送给 {0} 分析，仍需手动验收。", [modelLabel(aiRoute.provider, aiRoute.model)]) :
                  t("按当前 AI 设置分析；不会代为验收。"))) :
              !standalone && !task.archived ? h("div", { className:"sk-trace-review" },
                h("button", { type:"button", className:"sk-text", onClick:() => focusTaskDisclosure(linksPanel.current) }, t("关联 DSH 会话")),
                h("small", null, externalOnly ? t("可选。只分析关联的 DSH 会话，不会分析外部对话。") : t("关联后可重新分析这张卡。"))) : null,
            h("div", { className:"sk-trace-result", role:"status", "aria-live":"polite", "aria-atomic":"true",
              "data-tone":analyzeReceipt?.warn ? "warn" : undefined },
              analyzeBusy ? h(React.Fragment, null, h("span", { className:"sk-scan-spinner is-inline", "aria-hidden":"true" }), t("重新分析中…")) :
                analyzeReceipt ? h(React.Fragment, null, h("strong", null, analyzeReceipt.title),
                  analyzeReceipt.text ? h("span", null, analyzeReceipt.text) : null) : null),
            history.length ? h("div", { className:"sk-trace-log" }, h("h3", null, t("最近变更")),
              h("ul", null, history.slice(0, historyOpen ? 20 : 3).map((entry,index) => h("li", { key:index },
                h("small", null, [historyActor(entry), relTimeValue(entry.at)].filter(Boolean).join(" · ")),
                h("span", null, entry.note || TIMELINE_HISTORY[entry.kind] || t("任务更新"))))),
              history.length > 3 ? h("button", { type:"button", className:"sk-text", "aria-expanded":historyOpen,
                onClick:() => setHistoryOpen(value => !value) }, historyOpen ? t("收起") : t("显示更多记录")) : null) : null),
        ) : null,
        facts.length ? h(
          "details",
          { className: "sk-drawer-sec sk-drawer-fold" },
          h("summary", null, t("关键事实"), h("span", { className: "sk-fold-count" }, t("{0} 条", [facts.length]))),
          h(
                "div",
                { className: "sk-facts" },
                facts.map((fact) => {
                  const meta = factMeta(fact.kind);
                  const tone =
                    fact.kind === "progress"
                      ? "var(--sk-brand-accent)"
                      : fact.kind === "issue"
                        ? "var(--dsw-alias-state-warn-primary,#f59e0b)"
                        : fact.kind === "artifact"
                          ? "color-mix(in srgb,var(--dsw-alias-state-success-primary,#22c55e) 80%,transparent)"
                          : "color-mix(in srgb,var(--sk-ink) 45%,transparent)";
                  return h(
                    "div",
                    { key: fact.id, className: "sk-fact" },
                    h("span", { className: "sk-fact-icon", style: { "--fact-tone": tone } }, h(Icon, { name: meta.icon, size: 14 })),
                    h("span", { className: "sk-fact-text" }, fact.text),
                  );
                }),
              ),
        ) : null,
        nextSteps.length
          ? h("details", { className: "sk-drawer-sec sk-relation-editor" },
              h("summary", null, historicalSteps ? t("验收前的建议（{0} 项）", [nextSteps.length]) : t("建议下一步 · {0} 项", [nextSteps.length])),
              h("ul", { className: "sk-overview-steps" },
                nextSteps.map((step, index) => h("li", { key: index }, step))))
          : null,
        session.sessionId ? h(
          "div",
          { className: "sk-drawer-sec" },
          h(
            "div",
            { className: "sk-drawer-sec-head" },
            h("span", { className: "sk-drawer-sec-title" }, t("会话")),
            h("span", { className: "sk-grow" }),
            h("button", { type: "button", className: "sk-text sk-link-text", onClick: openSession }, nativeState === "archived" ? t("恢复并打开 DSH 会话") : t("打开会话")),
          ),
          h(
            "div",
            { className: "sk-session-line" },
            h(Icon, { name: "chat", size: 14, className: "sk-session-icon" }),
            SessionStateBadge({ state: sessionState }),
            h("span", { className: "sk-session-title", title: session.title }, session.title),
          ),
          h(
            "div",
            { className: "sk-session-meta" },
            nativeState === "archived" ? h("span", null, t("DSH 会话已归档")) : null,
            task.archived && task.primarySessionId && nativeState !== "archived" ?
              h("button", { type:"button", className:"sk-text", onClick:() => reviewNative("archive", task.primarySessionId) }, t("核对主会话归档")) : null,
            nativeState === "archived" ? null : sessionState.label ? h("span", null, sessionState.label) : null,
            session.turnCount ? h("span", null, t("第 {0} 轮", [session.turnCount])) : null,
            task.sessionContext?.todoCoverage === "partial" ? h("span", null, t("会话待办记录不完整，不能判断整体进度。")) :
              session.todoTotal ? h("span", null, t("待办 {0}/{1}", [session.todoDone, session.todoTotal])) : null,
          ),
        ) : null,
        h(TaskLinks, { task, tasks, host, run, panelRef: linksPanel, onOpenTask, beforeOpenSession: beforeLeave, reviewArchivedSession: reviewNative, pushToast }),
        standalone && task.captureKey ? h(CaptureLinks, { task, feed: sessionFeed, busy: protection.busy, reviewRemoval }) : null,
        task.reportedFiles?.length ? h("section", { className: "sk-drawer-sec" },
          h("h4", { className: "sk-drawer-sec-title", tabIndex: -1, ref: referencesHeading }, t("会话提及的文件")),
          task.reportedFiles.map(refText => h(ReportedFile, { key: refText, refText, pushToast },
            versionButton(refText),
            h("button", { type: "button", className: "sk-btn ghost sk-btn-tight", disabled: protection.busy || !task.updatedAt,
              "aria-label": t("移除文件引用") + " " + refText, onClick: event => reviewRemoval(event, refText) }, t("移除"))))) : null,
        otherArtifacts.length
          ? h(
              "details",
              { className: "sk-drawer-sec" },
              h("summary", { className: "sk-drawer-sec-title" }, t("{0} · {1} 项", [primaryArtifact ? t("其他文件") : t("产物记录"), otherArtifacts.length])),
              h("div", { className: "sk-artifacts" }, otherArtifacts.map(artifactButton)),
            )
          : null,
        evidence.length
          ? h(
              "div",
              { className: "sk-fold" },
              h("button", { type: "button", className: "sk-fold-head", "aria-expanded": evidenceOpen, onClick: () => setEvidenceOpen((value) => !value) }, h(Icon, { name: evidenceOpen ? "chevronDown" : "chevron", size: 12 }), t("活动与证据"), h("span", { className: "sk-fold-count" }, t("{0} 条", [evidence.length]))),
              evidenceOpen
                ? h(
                    "div",
                    { className: "sk-evidence" },
                    evidenceSources.size > 1 ? h("select", { className: "sk-select", "aria-label": t("按来源会话筛选证据"), value: evidenceScope, onChange: (event) => setEvidenceSession(event.target.value) },
                      h("option", { value: "" }, t("全部来源")),
                      [...evidenceSources].map(([id, title]) => h("option", { key: id, value: id }, title))) : null,
                    visibleEvidence.map((item) => {
                      const meta = KIND_META[item.kind] || KIND_META.assistant;
                      const text = item.quote || item.text || "";
                      const key = JSON.stringify([item.sessionId, item.id, item.kind, item.seq, item.time, text]);
                      return h(
                        "div",
                        { key, className: "sk-ev" },
                        h("div", { className: "sk-ev-icon" }, h(Icon, { name: meta.icon, size: 12 })),
                        h(
                          "div",
                          { className: "sk-ev-body" },
                          h(
                            "div",
                            { className: "sk-ev-meta" },
                            h("span", { className: "kind" }, meta.label),
                            item.time ? h("span", null, shortTime(item.time)) : null,
                            seqOf(item.seq) ? h("span", null, "#" + seqOf(item.seq)) : null,
                            item.sessionId ? h("button", { className: "sk-text", type: "button", onClick: () => openSourceSession(item.sessionId) }, t("打开来源会话")) : null,
                          ),
                          h(EvidenceQuote, { text }),
                        ),
                      );
                    }),
                  )
                : null,
            )
          : null,
      ),
      h(
        "footer",
        { className: "sk-drawer-foot", "data-sk-reflow": "" },
        editing && discardEdit ? h(React.Fragment, null,
          h("strong", { role: "alert", className: "sk-task-edit-message" }, t("放弃未保存的修改？")),
          h("button", { type: "button", className: "sk-btn", ref: cancelDiscard,
            onClick: () => { returnToReview.current = true; setDiscardEdit(false); } }, t("继续编辑")),
          h("button", { type: "button", className: "sk-btn danger", onClick: stopEdit }, t("放弃修改")),
          backupActions()) : editing
          ? h(
              React.Fragment,
              null,
              !saving && unresolved && h(React.Fragment, null,
                h("span", { role: "status", className: "sk-task-edit-message" }, t("有 {0} 项内容也在别处修改过。", [changes.conflicts.length])),
                h("button", { type: "button", className: "sk-btn primary", onClick: focusConflicts }, t("核对修改"))),
              !saving && !unresolved && saveFailure && h("span", { className: "sk-task-edit-message", role: "alert" }, saveFailure),
              h("button", { type: "button", ref: saveButton, className: cx("sk-btn", !unresolved && "primary"),
                onClick: save, disabled: saving || invalidTags || unresolved }, saving ? t("保存中…") : t("保存")),
              h("button", { type: "button", className: "sk-btn ghost", disabled: saving, onClick: event => {
                if (pendingSave.current) return;
                if (editDirty) { setCopyStatus(""); setDiscardEdit(true); }
                else stopEdit(event);
              } }, t("取消")),
              !saving && !unresolved && saveFailure && backupActions(),
            )
          : h(
              React.Fragment,
              null,
              h("div", { className: "sk-drawer-action-row" },
                task.archived ? h("button", { type: "button", className: "sk-btn primary", disabled: protection.busy, onClick: changeArchive }, t("恢复任务")) :
                  focusAcceptance ? (remainingSubtasks > 0 ? remainingHint(true) : acceptanceButton) :
                  focusIssues ? h("button", { type: "button", className: "sk-btn primary sk-primary-issue", onClick: openIssues }, h(Icon, { name: "alert", size: 14 }), t("查看问题")) : null,
                externalOnly && !reviewDelivery && !resumeExternal ? (!task.archived && !focusIssues && !focusAcceptance ?
                  h("button", {type:"button",className:"sk-btn primary", ref:bareExternal ? goalButton : undefined, onClick:bareExternal ? () => editPlanning("goal") :
                    firstIncomplete ? openRemaining : () => focusTaskDisclosure(externalPanel.current)},
                    bareExternal ? t("补充任务目标") : firstIncomplete ? t("查看子任务") : t("查看来源记录")) : null) :
                  h("button", { type: "button", className: cx("sk-btn", (task.archived || focusAcceptance || focusIssues) ? "ghost" : "primary"), onClick: () => startContinue(externalOnly ? "newSession" : "session", reviewDelivery ? "verify" : task.status === "blocked" ? "unblock" : "continue") }, reviewDelivery ? t("起草检查清单") : t("继续此任务")),
                roomy && onAskChat ? h("button", { type:"button", className:"sk-btn sk-task-chat",
                  "aria-label": t("就此任务快聊"), "data-sk-tip": t("就此任务快聊"), onClick: askAboutTask },
                  h(Icon, { name:"chat", size:14 }), t("快聊")) : null),
              !standalone && h(QuickMenuButton, { label: t("更多继续操作"), expanded: Boolean(footerAnchor), onOpen: setFooterAnchor }),
              footerAnchor ? h(QuickMenu, { anchor: footerAnchor, label: t("更多继续操作"), items: footerMenuItems, onClose: () => setFooterAnchor(null) }) : null,
            ),
      ),
    ),
    progressOpen ? h(TaskProgressDialog, { task, tasks: memoryTasks, draft: progressDraft, setDraft: setProgressDraft,
      writable: canUpdateProgress, trigger: progressTrigger, onClose: () => setProgressDraft(null), onChanged }) : null,
    removal ? h(CaptureRemovalDialog, { receipt: removal, task, guarded: dirty || missing || Boolean(pendingSave.current),
      onClose: () => setRemoval(null), onChanged, pushToast }) : null,
    nativeReview ? h(NativeSessionReview, { key:nativeReview.mode + ":" + nativeReview.sessionId, receipt:nativeReview, task, host,
      guarded:dirty || missing || Boolean(pendingSave.current), returnFocus:nativeTrigger, onCardChanged:onChanged,
      onClose:dispatched => {
        setNativeReview(null);
        if (dispatched === "session") pushToast(t("已返回任务卡。DSH 可能仍在处理，请在会话列表核对结果。"), "info");
        if (dispatched === "task") pushToast(t("请在任务卡核对归档结果。尚未请求归档主会话。"), "info");
      },
      onOpened:() => { setNativeReview(null); onClose(); } }) : null,
  );
}
