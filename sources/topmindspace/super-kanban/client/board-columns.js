/* ================================ cards =============================== */

function TaskCard({ task, host, scopeContext, signal, onOpen, onApprove, onAccept, taskActions, onDragStart, onDragEnd, dragging, freshKind = "", enterIndex = 0 }) {
  const subtasks = subtasksOf(task);
  const issueList = Array.isArray(task.issues) ? task.issues.filter(Boolean) : [];
  const issues = issueList.length;
  const artifacts = scopeContext?.tools?.length && !scopeContext.tools.includes("dsh") ? [] : artifactsOf(task);
  const primaryArtifact = primaryArtifactOf(artifacts);
  const priority = task.priority || "P2";
  const taskStatus = statusOf(task);
  const done = taskStatus === "done";
  const highIssue = issueList.some((issue) => issue && issue.severity === "high");
  const subtaskDone = subtasks.filter((item) => item.done).length;
  const allSubtasksDone = subtasks.length > 0 && subtaskDone === subtasks.length;
  // Checklist counts from a previous turn are context, never evidence of current progress.
  const bounded = boundedTodoProgress(task);
  const previousChecklist = bounded?.historical || (hasPendingSessionTurn(task) && !task.sessionContext?.todoCoverage &&
    subtasks.every(item => !(item.seq >= task.sessionContext.pendingUserSeq)));
  const progress = taskOverviewProgress(task, subtasks);
  const checklistText = t(previousChecklist ? "历史子任务：{0}/{1}" : "子任务 {0}/{1}", [subtaskDone, subtasks.length]);
  const lockedCount = !host?.standalone && Array.isArray(task.lockedFields) ? task.lockedFields.length : 0;
  const statusLocked = lockedCount > 0 && task.lockedFields.includes("status");
  const labels = lockedCount && task.lockedFields.includes("tags") ? task.tags?.filter(Boolean) : null;
  const showFlags = Boolean(task.pinned || task.archived || lockedCount);
  const lockLabel = lockedCount ? [statusLocked && t("状态已固定"), t("已手动锁定 {0} 个字段", [lockedCount])].filter(Boolean).join(" · ") : "";
  const prioClass = priority === "P0" ? "is-p0" : priority === "P1" ? "is-p1" : "is-rest";
  const summary = signal && signal.kind !== "due"
    ? [signal.label, signal.text].filter(Boolean).join(" · ")
    : (!done ? task.nextSteps?.[0] : null);
  const running = taskRunningLabel(task);
  const sessionState = sessionLiveState(task, host);
  const sessionLabel = sessionState.label;
  const actionablePending = (task.pendingSessions || []).filter((item) => item?.canAct && item.canAnswer?.());
  const firstApproval = actionablePending[0] || null;
  const readyToAccept = !firstApproval && awaitsAcceptance(task, signal, primaryArtifact);
  const version = signal?.versions?.[0];
  const remainingSubtasks = unfinishedSubtasks(task);
  const reviewFile = !remainingSubtasks && !task.needsAcceptanceReview &&
    (primaryArtifact?.kind === "deliverable" || (!scopeContext?.tools?.length && task.reportedFiles?.length));
  const namedDelivery = primaryArtifact?.kind === "deliverable";
  const urgent = signal && signal.kind !== "due" && signal.rank <= 2 ? signal : null;
  const manual = manualCompletionInfo(task);
  const completion = manual?.label || sessionCompletionLabel(task);
  const scope = taskScopeLabel(task, scopeContext), activity = timeValue(task.lastActivityAt);
  const supporting = Boolean(urgent || readyToAccept || firstApproval || (completion && !running));
  const today = task.dueDate ? localDateKey(Date.now()) : "";
  const deadline = deadlineKind(task, today);
  const dueMeta = supporting && task.dueDate ? dueLabel(task, today) : "";
  const reviewIssue = Boolean(urgent?.kind === "issue" && issues && !firstApproval && !readyToAccept);
  const showChecklistMetric = !done && subtasks.length > 0 && (previousChecklist || (!progress?.checklist && !bounded));
  const showMetrics = priority !== "P2" || (!done && ((!reviewIssue && issues) || artifacts.length || showChecklistMetric));

  const externalTools = task.externalRefs?.length || task.localFiles?.length
    ? taskTools(task).filter((k) => k !== "dsh").map((k) => toolNameOf(k)).join(" · ")
    : "";
  return h(
    "article",
    {
      className: cx(
        "sk-card",
        "sk-card-v3",
        "is-" + taskStatus,
        done && "is-done",
        dragging && "dragging",
        Boolean(running) && "is-running",
        Boolean(firstApproval && onApprove) && "has-approval",
        Boolean(readyToAccept && onAccept) && "has-accept",
        freshKind && "is-fresh-" + freshKind,
      ),
      style: freshKind === "added" ? { "--sk-enter-i": Math.min(enterIndex, 6) } : undefined,
      "data-task-id": task.id,
      "data-fresh": freshKind || undefined,
      draggable: !task.archived,
      onDragStart: (event) => {
        if (task.archived) { event.preventDefault(); return; }
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData(TASK_DRAG_TYPE, task.id);
        if (onDragStart(task.id, task.updatedAt) === false) event.preventDefault();
      },
      onDragEnd: () => onDragEnd(),
      onClick: (event) => {
        if (event?.target?.closest?.("a,button,input,select,textarea,.sk-card-approval,.sk-card-accept,.sk-simple-done")) return;
        event.currentTarget.querySelector(".sk-card-open")?.focus({ preventScroll: true });
        onOpen(task.id);
      },
      ...taskActions.handlers(task),
    },
    h(
      "div",
      { className: "sk-card-v3-head" },
      taskActions.complete && isSimpleTodo(task)
        ? h(SimpleDone, { task, onComplete: taskActions.complete })
        : h("span", { className: cx("sk-dot", "is-" + taskStatus), title: STATUS_META[taskStatus].label }),
      h("h3", { className: "sk-card-title-v3" }, h("button", {
        type: "button", className: "sk-card-open", "aria-haspopup": "dialog",
        onClick: () => onOpen(task.id),
        "aria-label": t("{0}（{1}）", [task.title, [STATUS_META[taskStatus].label, statusLocked && t("状态已固定"), sessionLabel, signal?.label && signal.label !== sessionLabel ? signal.label : ""].filter(Boolean).join(" · ")]),
      }, task.title)),
      SessionStateBadge({ state: sessionState }),
      taskActions.button(task),
    ),
    scope || externalTools || activity || dueMeta || showMetrics || showFlags ? h(
      "div",
      { className: cx("sk-card-meta-v3", showFlags && "has-flags") },
      showFlags ? h("span", { className: "sk-card-flags" },
        task.pinned ? h("span", { className: "sk-archived-mark" }, t("置顶")) : null,
        task.archived ? h("span", { className: "sk-archived-mark", title: t("已归档任务（筛选「含归档」时显示）") }, t("已归档")) : null,
        lockedCount > 0 ? h("span", { className: "sk-card-lock", role: "img", title: lockLabel, "aria-label": lockLabel, "data-status-locked": statusLocked || undefined },
          h(Icon, { name: "lock", size: 11 }), statusLocked ? t("状态已固定") : null) : null) : null,
      scope || externalTools || activity || dueMeta ? h("span", { className: "sk-card-origin" },
        scope ? h("span", { className: "sk-card-ws", title: [scope, task.workspacePath].filter(Boolean).join(" · ") }, scope) : null,
        externalTools ? h(React.Fragment, null, scope ? h("span", { className: "sk-card-ws-sep", "aria-hidden": true }, "·") : null, h("span", { className: "sk-source-label", title: externalTools }, externalTools)) : null,
        (dueMeta || activity) && (scope || externalTools) ? h("span", { className: "sk-card-ws-sep", "aria-hidden": true }, "·") : null,
        dueMeta ? h("span", { className: "sk-card-time", "data-deadline": deadline || undefined, title: task.dueDate }, dueMeta)
          : activity ? h("span", { className: "sk-card-time" }, relTime(activity)) : null) : null,
      h(
        "span",
        { className: "sk-card-metrics" },
        priority !== "P2" ? h("span", { className: cx("sk-prio-text", prioClass), title: t("优先级") }, priorityOption(priority)) : null,
        !reviewIssue && issues > 0
          ? h("span", { className: cx("sk-card-metric", "is-warn", highIssue && "is-error"), title: t("{0} 个问题{1}", [issues, highIssue ? t("（含高优先级）") : ""]) }, h(Icon, { name: "alert", size: 10 }), issues)
          : null,
        artifacts.length > 0
          ? h("span", { className: "sk-card-metric", title: t("{0} 个产物", [artifacts.length]) }, h(Icon, { name: "file", size: 10 }), artifacts.length)
          : null,
        showChecklistMetric
          ? h("span", { className: cx("sk-card-metric", previousChecklist && "is-history", allSubtasksDone && !previousChecklist && "is-done"), title: checklistText },
              h(Icon, { name: previousChecklist ? "clock" : "check", size: 10 }), checklistText)
          : null,
      ),
    ) : null,
    labels?.length ? h("div", { className: "sk-card-tags", title: labels.join(listSeparator()) },
      [...new Set(labels)].map(tag => h("span", { key: tag }, tag))) : null,
    h("div", { className: "sk-card-focus" },
      firstApproval && onApprove
        ? h("div", { className: "sk-card-approval" },
            h("span", { className: "sk-approval-dot", "aria-hidden": "true" }),
            h("span", { className: "sk-card-approval-text", title: firstApproval.headline || firstApproval.label },
              actionablePending.length > 1
                ? t("{0} 项待审批", [actionablePending.length])
                : [firstApproval.label, firstApproval.toolName || firstApproval.subject?.name].filter(Boolean).join(" · ")),
            h("button", {
              type: "button",
              className: "sk-btn primary",
              "aria-label": t("审批：{0}", [task.title]),
              onClick: (event) => {
                event.stopPropagation();
                onApprove(firstApproval.key);
              },
            }, t("审批")))
        : version && !firstApproval && ["acceptance", "review", "version", "due"].includes(signal.kind)
          ? h("div", { className: "sk-card-accept" },
              h("span", { className: "sk-card-accept-text", title: deliveryActionText(version) }, deliveryActionText(version)),
              h("button", { type: "button", className: "sk-btn primary", "aria-haspopup": "dialog",
                onClick: event => { event.stopPropagation(); taskActions.version(task, version); } }, deliveryActionLabel(version)))
        : readyToAccept && onAccept
          ? h("div", { className: "sk-card-accept" },
              reviewFile
                ? h("button", { type: "button", className: "sk-card-accept-text sk-card-delivery-link",
                    "aria-haspopup": "dialog", "aria-label": namedDelivery ? t("查看交付物") + " · " + t("待验收 · {0}", [primaryArtifact.name]) :
                      t("未核实的文件引用（{0}）", [task.reportedFiles.length]),
                    title: namedDelivery ? t("查看任务详情") + " · " + primaryArtifact.name : t("会话提及的文件"),
                    onClick: (event) => {
                      event.stopPropagation();
                      event.currentTarget.focus({ preventScroll: true });
                      onOpen(task.id, "delivery");
                    } }, h(Icon, { name: "file", size: 12 }),
                    h("span", null, namedDelivery ? t("待验收 · {0}", [primaryArtifact.name]) :
                      t("未核实的文件引用（{0}）", [task.reportedFiles.length])))
                : h("span", { className: "sk-card-accept-text", title: primaryArtifact?.name || t("待验收") },
                    remainingSubtasks > 0 ? t("待验收 · 剩 {0} 项子任务", [remainingSubtasks]) : task.needsAcceptanceReview ? t("验收条件已变更，需重新验收。") : primaryArtifact?.name ? t("待验收 · {0}", [primaryArtifact.name]) : t("已交付，待验收")),
              h("button", {
                type: "button",
                className: cx("sk-btn", remainingSubtasks ? "ghost" : "primary"),
                "aria-label": remainingSubtasks ? t("查看未完成子任务：{0}", [task.title]) : task.needsAcceptanceReview ? t("重新验收：{0}", [task.title]) : t("确认验收：{0}", [task.title]),
                onClick: (event) => {
                  event.stopPropagation();
                  if (remainingSubtasks) onOpen(task.id, "remaining"); else onAccept(task);
                },
              }, remainingSubtasks ? t("查看子任务") : acceptanceActionLabel(task)))
          : urgent ? h("div", { className: "sk-card-action-line", title: summary },
              reviewIssue ? h("button", { type: "button", className: "sk-card-issue-link", "aria-haspopup": "dialog",
                "aria-label": t("查看问题") + " · " + task.title,
                onClick: (event) => {
                  event.stopPropagation();
                  event.currentTarget.focus({ preventScroll: true });
                  onOpen(task.id, "issues");
                } }, t("查看问题"), issues > 1 ? ` (${issues})` : "", h(Icon, { name:"chevron", size:11 })) : h("strong", null, urgent.label),
              urgent.text ? h("span", null, urgent.text) : null)
          : completion && !running ? h("span", { className: cx("sk-card-receipt", manual?.verified && "is-accepted") },
              h(Icon, { name: manual?.verified ? "check" : "file", size: 12 }), completion)
          : task.dueDate
            ? h("div", { className: "sk-card-planning" },
                h("time", { dateTime: task.dueDate, title: task.dueDate, "data-deadline": deadline || undefined },
                  h(Icon, { name: deadline === "overdue" ? "clock" : "calendar", size: 13 }), dueLabel(task, today)))
            : summary
              ? h("div", { className: "sk-card-summary", title: summary }, summary)
              : null),
    progress?.value === null ? (urgent?.label === progress.label ? null : h("span", { className: "sk-card-progress-label" }, progress.label)) :
      progress ? h("div", { className: "sk-card-progress-readout", role: "progressbar", "aria-label": t("事项进度"),
      "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": progress.value, "aria-valuetext": progress.label },
      h("span", { className: "sk-card-progress-label", "aria-hidden": true }, progress.label),
      h("span", { className: "sk-card-progress-v3", "aria-hidden": true }, h("i", { style: { width: `${progress.value}%` } }))) : null,
  );
}

function ColumnCards({ host, scopeContext, id, labelledBy, label, className, tasks, signals, highlights, onOpen, onApprove, onAccept, taskActions, draggingId, onDragStart, onDragEnd, emptyText }) {
  const [page, setPage] = React.useState(0);
  const scrollRef = React.useRef(null);
  const pagination = taskCollectionPage(tasks.length, null, page, COLUMN_PAGE_SIZE);
  const currentPage = pagination.page;
  React.useLayoutEffect(() => { if (scrollRef.current) scrollRef.current.scrollTop = 0; }, [currentPage]);
  React.useEffect(() => { if (page !== currentPage) setPage(currentPage); }, [page, currentPage]);
  return h(React.Fragment, null,
    h("div", { id, ref: scrollRef, className, role: labelledBy ? "tabpanel" : "region", "aria-labelledby": labelledBy, "aria-label": labelledBy ? undefined : label },
      tasks.length ? tasks.slice(pagination.start, pagination.end).map((task, idx) => h(TaskCard, {
        key: taskChoiceKey(task), task, host, scopeContext, signal: signals.get(task.id), freshKind: highlights?.[task.id] || "", enterIndex: idx,
        onOpen, onApprove, onAccept, taskActions, onDragStart, onDragEnd, dragging: draggingId === task.id,
      })) : h("div", { className: labelledBy ? "sk-narrow-empty" : "sk-col-empty" }, emptyText)),
    taskCollectionPager(label, pagination, tasks.length, setPage, false));
}

// One slot per destination and status, shared only while its title or submit is alive.
// Notifying just this editor keeps typing from re-rendering large boards.
function useColumnQuickDraft(drafts, key) {
  const draft = React.useMemo(() => {
    if (drafts.has(key)) return drafts.get(key);
    const store = createStore({ open: false, title: "", busy: false });
    const slot = {
      store, intent: { current: null },
      set(patch) {
        const next = { ...store.get(), ...patch };
        if (next.title || next.busy) drafts.set(key, slot);
        else if (drafts.get(key) === slot) drafts.delete(key);
        store.set(next);
      },
    };
    return slot;
  }, [drafts, key]);
  return [draft, React.useSyncExternalStore(draft.store.subscribe, draft.store.get, draft.store.get)];
}

function Column({ host, status, tasks, scopeContext, signals, highlights, onOpen, onApprove, onAccept, taskActions, onAdd, onQuickCreate, writeBlock, onDropTask, draggingId, onDragStart, onDragEnd, pageKey, columnDrafts, draftScope, collapsed, onToggle }) {
  const meta = STATUS_META[status];
  const [dragOver, setDragOver] = React.useState(false);
  // If a live update cancels a drag while it is over this column, the
  // browser may no longer dispatch drop/dragleave to clear the cue.
  React.useEffect(() => { if (!draggingId) setDragOver(false); }, [draggingId]);
  const [draft, { open: quickOpen, title: quickTitle, busy: quickBusy }] = useColumnQuickDraft(columnDrafts, draftScope);
  const quickInputRef = React.useRef(null);
  const focusOnOpen = React.useRef(false);
  const addRef = React.useRef(null);
  const closeQuick = () => {
    draft.set({ open: false });
    addRef.current?.focus({ preventScroll: true });
  };
  const contentId = React.useId();
  React.useEffect(() => {
    // An explicit add focuses the field; restoring a view must not steal focus from its navigation.
    if (quickOpen && focusOnOpen.current) quickInputRef.current?.focus();
    focusOnOpen.current = false;
  }, [quickOpen]);
  const submitQuick = async () => {
    const text = quickTitle.trim();
    if (writeBlock || !text || draft.store.get().busy || !onQuickCreate) return;
    draft.set({ busy: true });
    try {
      const ok = await onQuickCreate(status, text, draft.intent);
      if (ok !== false) draft.set({ title: "" });
    } finally {
      draft.set({ busy: false });
      if (document.activeElement === document.body) quickInputRef.current?.focus({ preventScroll: true });
    }
  };
  const heading = h(React.Fragment, null,
    h("span", { className: cx("sk-dot", "is-" + status) }),
    h("span", { className: "sk-col-title" }, meta.label),
    h("span", { className: "sk-col-count" }, tasks.length));
  return h(
    "section",
    {
      className: cx("sk-col", draggingId && dragOver && "dragover", collapsed && "is-collapsed", !collapsed && tasks.length === 0 && !quickOpen && "is-empty-col"),
      onDragOver: (event) => {
        if (!draggingId || !event.dataTransfer.types.includes(TASK_DRAG_TYPE)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        setDragOver(true);
      },
      onDragLeave: (event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setDragOver(false);
      },
      onDrop: (event) => {
        setDragOver(false);
        const id = event.dataTransfer.getData(TASK_DRAG_TYPE);
        if (!id || id !== draggingId) return;
        event.preventDefault();
        onDropTask(id, status);
      },
    },
    h(
      "header",
      { className: "sk-col-head" },
      onToggle ? h("button", { type: "button", className: "sk-col-toggle", "aria-expanded": !collapsed, "aria-controls": contentId,
        "aria-label": t("{0}已完成 {1}", [collapsed ? t("展开") : t("折叠"), tasks.length === 1 ? t("1 项") : t("{0} 项", [tasks.length])]), onClick: onToggle },
        heading, h(Icon, { name: "chevronDown", size: 13 })) : heading,
      !collapsed ? h("span", { className: "sk-col-head-spacer" }) : null,
      !collapsed && !writeBlock && (onQuickCreate || onAdd) ? h(
        "button",
        {
          type: "button",
          className: "sk-col-add", ref: addRef, "aria-expanded": onQuickCreate ? quickOpen : undefined, disabled: quickBusy,
          title: t("在「{0}」快速新建", [meta.label]),
          "aria-label": t("在「{0}」新建任务", [meta.label]),
          onClick: () => {
            if (!onQuickCreate) return onAdd(status);
            focusOnOpen.current = !quickOpen;
            draft.set({ open: !quickOpen });
          },
        },
        h(Icon, { name: "plus", size: 14 }),
      ) : null,
    ),
    !collapsed && onQuickCreate && quickOpen ? h("div", { className: "sk-col-quickadd" },
      h("input", {
        ref: quickInputRef,
        value: quickTitle, readOnly: quickBusy,
        maxLength: TEXT_LIMITS.title,
        placeholder: t("输入任务标题，回车保存…"),
        "aria-label": t("在「{0}」快速新建任务", [meta.label]),
        onChange: (event) => draft.set({ title: event.target.value }),
        onKeyDown: (event) => {
          if (quickBusy || isComposingKey(event)) return;
          if (event.key === "Enter") { event.preventDefault(); void submitQuick(); }
          else if (event.key === "Escape") { event.stopPropagation(); closeQuick(); }
        },
      }),
      h("div", { className: "sk-col-quickadd-foot" },
        onAdd ? h("button", { type: "button", className: "sk-text", disabled: quickBusy, onClick: () => onAdd(status, quickTitle, () => { draft.set({ title: "" }); closeQuick(); }, draft.intent) }, t("完整表单")) : null,
        h("button", { type: "button", className: "sk-btn ghost", disabled: quickBusy, onClick: () => { draft.intent.current = null; draft.set({ title: "" }); closeQuick(); } }, t("取消")),
        h("button", { type: "button", className: "sk-btn primary", disabled: !!writeBlock || !quickTitle.trim() || quickBusy, onClick: submitQuick }, quickBusy ? t("保存中…") : t("添加")),
      ),
    ) : null,
    collapsed ? h("div", { id: contentId, hidden: true }) : h(ColumnCards, {
      key: pageKey, host, scopeContext, id: contentId, label: meta.label, className: "sk-col-body", tasks, signals, highlights, onOpen, onApprove, onAccept, taskActions, draggingId, onDragStart, onDragEnd,
      emptyText: status === "blocked" ? t("暂无受阻任务") : t("暂无任务，拖拽卡片到这里"),
    }),
  );
}

/** 窄屏（右侧栏 <620px）：文字状态 tab + 单列卡片。 */
function NarrowBoard({ host, status, setStatus, scopeContext, byStatus, signals, highlights, onOpen, onApprove, onAccept, taskActions, onAdd, draggingId, onDragStart, onDragEnd, pageKey, columnDrafts, draftScope }) {
  const [draft, quick] = useColumnQuickDraft(columnDrafts, draftScope);
  const list = byStatus[status] || [];
  // Each mounted surface owns its own tab and panel ids.
  const panelId = React.useId();
  const tabId = (item) => `${panelId}-${item}`;
  const changeTabByKey = (event) => {
    const current = STATUS_ORDER.indexOf(status);
    const last = STATUS_ORDER.length - 1;
    const index = { ArrowLeft: current === 0 ? last : current - 1, ArrowRight: current === last ? 0 : current + 1, Home: 0, End: last }[event.key];
    if (index === undefined) return;
    event.preventDefault();
    const next = STATUS_ORDER[index];
    setStatus(next);
    document.getElementById(tabId(next))?.focus();
  };
  return h(
    React.Fragment,
    null,
    h(
      "div",
      { className: "sk-status-tabs", role: "tablist", "aria-label": t("任务状态"), onKeyDown: changeTabByKey },
      STATUS_ORDER.map((item) =>
        h(
          "button",
          {
            key: item,
            id: tabId(item),
            type: "button",
            role: "tab",
            tabIndex: status === item ? 0 : -1,
            "aria-selected": status === item,
            "aria-controls": panelId,
            className: cx("sk-status-tab", status === item && "is-on"),
            onClick: () => setStatus(item),
          },
          STATUS_META[item].label,
          h("span", { className: "sk-status-tab-count" }, (byStatus[item] || []).length),
        ),
      ),
    ),
    h(ColumnCards, { key: `${status}:${pageKey}`, host, scopeContext, id: panelId, labelledBy: tabId(status), label: STATUS_META[status].label,
      className: "sk-narrow-list", tasks: list, signals, highlights, onOpen, onApprove, onAccept, taskActions, draggingId, onDragStart, onDragEnd,
      emptyText: t("「{0}」暂无任务", [STATUS_META[status].label]) }),
    onAdd ? h(
      "button",
      { type: "button", className: "sk-narrow-add", disabled: quick.busy, onClick: () => quick.title
        ? onAdd(status, quick.title, () => draft.set({ open: false, title: "" }), draft.intent) : onAdd(status) },
      h(Icon, { name: "plus", size: 13 }),
      quick.busy ? t("保存中…") : quick.title ? t("继续填写任务草稿") : t("在「{0}」新建任务", [STATUS_META[status].label]),
    ) : null,
  );
}

/** 首屏加载与空板首次自动扫描时的 DSH 原生四列/单列流光骨架，避免出现空白等待。 */
function BoardSkeleton({ narrow = false, scanning = false }) {
  const skeletonCard = (key, widths, showProgress = true) =>
    h(
      "div",
      { key, className: "sk-skel-card" },
      h("div", { className: "sk-skel-head" },
        h("span", { className: "sk-skel-dot" }),
        h("span", { className: "sk-skel-line is-title", style: { width: widths[0] } })),
      h("span", { className: "sk-skel-line is-meta", style: { width: widths[1] } }),
      showProgress ? h("span", { className: "sk-skel-bar" }) : null,
    );

  if (narrow) {
    return h(
      "div",
      { className: cx("sk-loading-v3", "sk-skeleton-narrow", scanning && "is-scanning"), "aria-hidden": "true" },
      h("div", { className: "sk-skeleton-tabs" },
        STATUS_ORDER.map((status) => h("span", { key: status, className: "sk-skeleton-tab" }, STATUS_META[status].label))),
      h("div", { className: "sk-skeleton-list" },
        skeletonCard("n1", ["78%", "52%"]),
        skeletonCard("n2", ["66%", "46%"]),
        skeletonCard("n3", ["84%", "58%"], false)),
    );
  }

  const colPlan = {
    backlog: [["76%", "48%"], ["62%", "42%"]],
    in_progress: [["84%", "56%"], ["72%", "50%"]],
    blocked: [["68%", "44%"]],
    done: [["74%", "40%"]],
  };
  return h(
    "div",
    { className: cx("sk-board-v3", "sk-loading-v3", "sk-skeleton-board", scanning && "is-scanning"), "aria-hidden": "true" },
    STATUS_ORDER.map((status) =>
      h(
        "div",
        { key: status, className: "sk-col sk-skel-col" },
        h("div", { className: "sk-col-head" },
          h("span", { className: cx("sk-dot", "is-" + status) }),
          h("span", { className: "sk-col-title" }, STATUS_META[status].label),
          h("span", { className: "sk-skel-count" })),
        h("div", { className: "sk-col-body" },
          (colPlan[status] || []).map((widths, idx) => skeletonCard(`${status}-${idx}`, widths, status !== "done"))),
      ),
    ),
  );
}
