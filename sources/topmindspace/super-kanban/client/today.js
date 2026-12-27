function todayPriority(task) {
  return Boolean(task.pinned || task.priority === "P0" || task.priority === "P1");
}

function compareTodayOverdue(a, b) {
  if (todayPriority(a) || todayPriority(b)) return compareTasks(a, b);
  return a.dueDate.localeCompare(b.dueDate) || compareTasks(a, b);
}

// Only categorize the current filtered scope. The drawer traverses these same
// rows, including the off-page items in each group, without changing a task.
function todayCollection(tasks, signals, now, allSignals = signals) {
  const today = localDateKey(now);
  const buckets = { reply: [], unblock: [], review: [], overdue: [], today: [], followup: [], doing: [], next: [], undated: [] };
  const seen = new Set();
  const versions = [];
  // These are a local preview only, never part of ranking, planning or focus.
  const upcoming = [];
  let deferred = 0, overdue = 0, dueToday = 0;
  for (const task of tasks) {
    if (task.archived || seen.has(task.id)) continue;
    seen.add(task.id);
    const signal = signals.get(task.id);
    for (const version of allSignals.get(task.id)?.versions || []) versions.push({ task, version });
    const deadline = deadlineKind(task, today);
    const attention = signal && signal.kind !== "version" && attentionSection(signal);
    // Calendar counts are independent of the one action group a row belongs to.
    if (deadline === "overdue") overdue++;
    if (deadline === "today") dueToday++;
    if (attention && attention !== "follow") buckets[attention].push(task);
    else if (deadline) buckets[deadline].push(task);
    else if (task.status === "blocked") buckets.unblock.push(task);
    // A completed card is only relevant above if it actually needs attention
    // (e.g. changed acceptance criteria). A moved card is not a receipt.
    else if (task.status === "done") continue;
    else if (taskFollowUpDue(task, today)) buckets.followup.push(task);
    else if (task.status === "in_progress") buckets.doing.push(task);
    else if (todayPriority(task)) buckets.next.push(task);
    else if (!task.dueDate) buckets.undated.push(task);
    else {
      deferred++;
      const i = upcoming.findIndex(other => task.dueDate < other.dueDate ||
        (task.dueDate === other.dueDate && compareTasks(task, other) < 0));
      if (i >= 0) upcoming.splice(i, 0, task);
      else if (upcoming.length < 3) upcoming.push(task);
      if (upcoming.length > 3) upcoming.pop();
    }
  }
  // An attention signal takes precedence over the calendar group. Bring its
  // deadlines into the preview before ordinary work, including after collapse.
  const urgency = task => {
    const kind = deadlineKind(task, today);
    return kind === "overdue" ? 0 : kind === "today" ? 1 : taskFollowUpDue(task, today) ? 2 :
      todayCriticalIssue(task, signals.get(task.id)) ? 3 : 4;
  };
  const compareQueue = (a, b) => urgency(a) - urgency(b) || compareTasks(a, b);
  const groups = [];
  for (const [key, items] of Object.entries(buckets)) {
    if (!items.length) continue;
    items.sort(key === "followup" ? (a, b) => a.followUpDate.localeCompare(b.followUpDate) || compareTasks(a, b) :
      key === "overdue" ? compareTodayOverdue :
      key === "review" || key === "unblock" ? compareQueue :
      key === "reply" ? (a, b) => compareAttentionTasks(a, signals.get(a.id), b, signals.get(b.id)) : compareTasks);
    groups.push({ key, items });
  }
  return {
    rows: groups.flatMap(group => group.items), groups, today, now, deferred, versions, upcoming,
    counts: { overdue, today: dueToday, visible: seen.size },
  };
}

// Preview repetitive queues, but never fold a pin, a high priority item, a
// deadline, a direct request for a reply or an explicit search result.
function todayPreview(group, expanded, today, searching, signals) {
  const { key, items } = group;
  if (searching || items.length <= 3 || !["undated", "review", "unblock"].includes(key)) return group;
  let limit = 3;
  while (limit < items.length && (todayPriority(items[limit]) || deadlineKind(items[limit], today) ||
    taskFollowUpDue(items[limit], today) || todayCriticalIssue(items[limit], signals.get(items[limit].id)))) limit++;
  if (limit === items.length) return group;
  return { key, items: expanded ? items : items.slice(0, limit), total: items.length, expanded };
}

function todayNote(task, signal) {
  if (!signal || signal.kind === "due" || signal.kind === "version" || signal.kind === "followup") {
    if (hasPendingSessionTurn(task) || taskRunningLabel(task) || boundedTodoProgress(task)?.historical) return "";
    const next = subtasksOf(task).find(item => !item.done)?.text ||
      (task.nextSteps?.length && continuationWork(task).suggestions[0]);
    return !next || next === task.title ? "" : t("接下来 · {0}", [next]);
  }
  if (signal.kind === "acceptance" && !task.needsAcceptanceReview) {
    const remaining = unfinishedSubtasks(task);
    if (remaining) return t("待验收 · 剩 {0} 项子任务", [remaining]);
  }
  // A dependency can be outside the active filter. Generic review messages
  // repeat the same instruction across every row; keep the decision label.
  if (signal.kind === "dependency" || (signal.kind === "acceptance" && task.needsAcceptanceReview) ||
    (signal.kind === "review" && (task.sessionContext?.progressUnconfirmed || task.sessionContext?.verificationPending))) return signal.label;
  const detail = signal.text === task.title || signal.text === signal.label ? "" : signal.text;
  if (signal.kind === "blocked" && task.status === "blocked") return detail;
  return [signal.label, detail].filter(Boolean).join(" · ");
}

function todayRow(task, group, signal, today, scopeContext, onOpen, standalone) {
  const status = statusOf(task);
  const note = todayNote(task, signal);
  const progress = taskOverviewProgress(task);
  const meta = [
    task.status !== "done" && group !== "today" && (group === "overdue" ? task.dueDate : dueLabel(task, today)),
    taskFollowUpDue(task, today) && (group !== "followup" ? t("跟进提醒") :
      task.followUpDate < today && t("原定 {0} 跟进", [task.followUpDate])),
    taskScopeLabel(task, scopeContext),
    status !== "backlog" && group !== "doing" && STATUS_META[status].label,
    !standalone && task.lockedFields?.includes("status") && t("状态已固定"),
    (progress?.value !== 0 || progress?.checklist || task.lockedFields?.includes("progress")) && progress?.label,
    taskRunningLabel(task),
  ].filter(Boolean).join(" · ");
  return h("button", {
    type: "button", key: taskChoiceKey(task), className: "sk-today-row", "data-task-id": task.id,
    "aria-haspopup": "dialog", onClick: () => onOpen(task.id),
  },
  h("span", { className: "sk-today-title", title: task.title },
    task.pinned ? h("span", { className: "sk-today-pin", title: t("已置顶") },
      h(Icon, { name: "pin", size: 14 }), h("span", { className: "sk-sr-only" }, t("已置顶"))) : null,
    task.priority === "P0" || task.priority === "P1" ? h("span", { className: "sk-today-priority", "data-priority": task.priority }, priorityOption(task.priority)) : null,
    task.title),
  note ? h("span", { className: "sk-today-note", title: note }, note) : null,
  meta ? h("span", { className: "sk-today-meta", title: meta }, meta) : null);
}

// Storage is origin-local. Use the host's opaque board identity too, since
// a host can serve several boards from the same origin. Never use a path,
// conversation, project, task title or model response as a key or value.
const todayFocusListeners = new Set();
function todayLocalStore(standalone, boardId, kind) {
  const key = boardId ? "super-kanban:" + kind + ":v1:" + (standalone ? "web:" : "dsh:") + boardId : null;
  let pending;
  function get() {
    if (pending !== undefined) return pending;
    try { return key ? localStorage.getItem(key) : null; }
    catch { return undefined; }
  }
  function save(value) {
    try {
      if (key && value === null) localStorage.removeItem(key);
      else if (key) localStorage.setItem(key, value);
      pending = key ? undefined : value;
    } catch { pending = value; }
    for (const notify of todayFocusListeners) notify();
  }
  function subscribe(notify) {
    const sync = event => { if (!event.key || event.key === key) notify(); };
    todayFocusListeners.add(notify);
    if (key) window.addEventListener("storage", sync);
    return () => {
      todayFocusListeners.delete(notify);
      if (key) window.removeEventListener("storage", sync);
    };
  }
  return { key, get, save, subscribe, unsaved: () => pending !== undefined };
}

function readTodayFocus(value, now, taskIndex, savedAt) {
  const empty = { picks: [], previous: [], removed: 0 };
  if (value === null) return empty;
  if (value === undefined || value.length > 8192) return { ...empty, invalid: true };
  const calendar = reviewCalendar(now, 8), [today, yesterday] = calendar;
  let record;
  try { record = JSON.parse(value); } catch { return { ...empty, invalid: true }; }
  const { day, picks, removed = 0 } = record || {};
  if (!reviewDate(day) || !Array.isArray(picks) || picks.length > 3 ||
      !Number.isInteger(removed) || removed < 0 || removed + picks.length > 3 ||
      picks.some(item => !item || typeof item.id !== "string" || !item.id || item.createdAt === undefined) ||
      new Set(picks.map(item => item.id)).size !== picks.length) return { ...empty, invalid: true };
  if (!calendar.some(d => d.day === day)) return empty;
  // A second window can publish a new card's focus before this window
  // reads the card. Reserve its slot even when adding another choice here.
  const behind = typeof record.savedAt === "string" && Date.parse(record.savedAt) > Date.parse(savedAt);
  const remaining = picks.filter(pick => {
    if (behind) return true;
    const task = taskIndex.get(pick.id);
    return sameTaskChoice(pick, task) && !task.archived && task.status !== "done";
  }).map(taskChoice);
  if (behind) empty.savedAt = record.savedAt;
  if (day !== today.day) return { ...empty, previous: remaining, previousDay: day, earlier: day !== yesterday.day && day };
  return { ...empty, picks: remaining, removed: removed + picks.length - remaining.length,
    pruned: remaining.length !== picks.length };
}

// Keep the user's choice through ordinary task edits, but invalidate an
// outstanding draft or ranking whenever its reviewed inputs change.
function todayPlanVersion(task, signals) {
  return JSON.stringify([taskChoiceKey(task), task.updatedAt, task.status, task.title, task.dueDate,
    task.priority, task.pinned, task.projectId, task.projectName, task.projectDisplayName, task.followUpDate, taskRunningLabel(task),
    task.sessionContext?.pendingUserSeq, task.pendingSessions?.length, signals.get(task.id)?.label,
    signals.get(task.id)?.kind, signals.get(task.id)?.versions?.map(item => [item.versionId, item.state])]);
}

// A focus choice is a shortcut, never permission to execute or accept.
// Keep review and reply actions ahead of drafting another assignment.
function focusShortcut(task, signal, tools) {
  if (task.status === "done" || task.archived || task.pendingSessions?.length || taskRunningLabel(task) || hasPendingSessionTurn(task) ||
      task.attention === "waiting_user") return null;
  if (signal?.versions?.length) return tools?.length ? null : { label: t("查看版本"), section: "versions" };
  if (signal?.kind === "issue") return { label: t("查看问题"), section: "issues" };
  if (signal?.kind === "dependency" || task.writeOverlap) return null;
  if (signal?.kind === "acceptance" || signal?.kind === "review" || task.attention === "acceptance") {
    if (unfinishedSubtasks(task)) return { label: t("查看子任务"), section: "remaining" };
    if (task.reportedFiles?.length && !tools?.length) return { label: t("查看文件引用"), section: "delivery" };
    return { label: t("核对结果") };
  }
  if (task.origin === "manual" && !task.primarySessionId && !task.externalRefs?.length &&
      !task.sessionContext?.sessionId && !task.sessions?.length && task.status !== "blocked" &&
      !hasPendingSessionTurn(task) && task.subtasks?.some(item => !item.done && item.text)) {
    return { label: t("查看下一步"), section: "remaining" };
  }
  const external = task.externalRefs?.length && !task.primarySessionId && !task.sessionContext?.sessionId;
  if (external && !task.notes && !task.goal?.text && !task.nextSteps?.length &&
      !task.subtasks?.length && !task.acceptanceCriteria && !task.reportedFiles?.length) return null;
  const unblock = task.status === "blocked" || signal?.kind === "failed";
  return { label: unblock ? t("起草排障步骤") : t("起草续做"), purpose: unblock ? "unblock" : "continue",
    target: external ? "newSession" : "session" };
}

function todayFocusRow(task, row, focus) {
  if (!focus || task.status === "done") return row;
  const action = t("选为今日重点（最多 3 项）");
  return h("div", { className: "sk-today-focus-row", key: taskChoiceKey(task) },
    focus.complete && h(SimpleDone, { task, onComplete: focus.complete }),
    row,
    h("button", { type: "button", className: "sk-today-pick",
      "aria-label": action + " " + task.title, "data-sk-tip": focus.full ? t("今日重点已满，请先取消一项。") : action,
      disabled: focus.full, onClick: event => focus.toggle(task, event) }, h(Icon, { name: "target", size: 16 })));
}

function TodayGroup({ group, signals, today, scopeContext, onOpen, onToggle, standalone, focus }) {
  const [requested, setPage] = React.useState(0);
  const { key, items } = group;
  const label = key === "overdue" ? t("已逾期") : key === "today" ? t("今天到期")
    : key === "followup" ? t("跟进提醒") : key === "doing" ? t("进行中") : key === "next" ? t("下一步")
    : key === "undated" ? t("未设到期日") : attentionSectionTitle(key);
  const page = taskCollectionPage(items.length, null, requested, 5);
  React.useEffect(() => {
    if (page.page !== requested) setPage(page.page);
  }, [requested, page.page]);
  return h("section", { className: "sk-today-group", "data-group": key, "aria-label": label },
    h("h3", null, label, h("span", null, group.total || items.length)),
    items.slice(page.start, page.end).map(task => todayFocusRow(task,
      todayRow(task, key, signals.get(task.id), today, scopeContext, onOpen, standalone), focus)),
    page.count > 1 ? h("div", { className: "sk-today-more" },
      taskCollectionPager(label, page, items.length, setPage, false)) : null,
    group.total ? h("button", {
      type: "button", className: "sk-today-toggle", "aria-expanded": group.expanded,
      onClick: () => { setPage(0); onToggle(key); },
    }, h(Icon, { name: "chevronDown", size: 14 }),
    group.expanded ? t("收起") : t("显示更多（还有 {0} 项）", [group.total - items.length])) : null);
}

function TodayView({ otherMatches, olderCount, onShowOlder, pageKey, focusCache, taskIndex, boardId, savedAt, taskActions, capture, welcome,
  scheduleDraft, scheduleCache, panelActive, sessionScope, collection, briefTasks, pushToast, onMemory, onVersions,
  onVersion, onPortfolio, onProjectReview, canReviewAI, onRank, onContinue, signals, scopeContext, emptyText,
  emptyHelp, emptyAction, onOpen, onNew, onBoard, onPlan, onProject, onInbox, inboxCount = 0, tracking, standalone }) {
  const { rows, groups, counts, today, now, deferred, versions = [] } = collection;
  const listedVersions = versions.filter(({ version }) => versionMatchesTools(version, scopeContext?.tools));
  const hiddenVersions = versions.length - listedVersions.length;
  // A search resets the result list, not the plan or board-wide schedule.
  const [expansion, setExpanded] = React.useState({});
  const expanded = expansion.pageKey === pageKey ? expansion.groups || {} : {};
  const canPlan = rows.length > 0 && onPlan;
  const store = React.useMemo(() => {
    const candidate = todayLocalStore(standalone, boardId, "focus");
    return focusCache?.current?.key === candidate.key ? focusCache.current :
      { ...candidate, later: todayLocalStore(standalone, boardId, "later") };
  }, [standalone, boardId, focusCache]);
  React.useLayoutEffect(() => {
    if (focusCache) focusCache.current = store;
  }, [focusCache, store]);
  const rawFocus = React.useSyncExternalStore(store.subscribe, store.get);
  const rawLater = React.useSyncExternalStore(store.later.subscribe, store.later.get);
  const paused = React.useMemo(() => readTodayLater(rawLater, today), [rawLater, today]);
  const focus = readTodayFocus(rawFocus, now, taskIndex, savedAt);
  const { picks, removed, invalid } = focus;
  const saveFocus = (choices, removed = 0, day = today) => {
    store.save(choices.length || removed ? JSON.stringify({ day, savedAt: focus.savedAt || savedAt,
      picks: choices.map(taskChoice), removed }) : null);
  };
  // Retire completed, archived, deleted or replaced cards against the entire
  // board. A search, hidden tag, collapsed group or session never deletes one.
  React.useLayoutEffect(() => {
    if (focus.pruned && rawFocus === store.get() && localDateKey(Date.now()) === today) saveFocus(picks, removed);
  }, [store, rawFocus, today, focus.pruned]);
  const movedTitle = React.useRef(null);
  React.useLayoutEffect(() => {
    const title = movedTitle.current;
    movedTitle.current = null;
    if (title?.isConnected) title.focus();
  }, [rawFocus]);
  const planButton = React.useRef(null);
  const movedCard = React.useRef(null);
  const returnToPlan = React.useRef(false);
  React.useLayoutEffect(() => {
    // A focused pick button disappears when the task moves between lists.
    // Follow the card for keyboard users, falling back to the plan action
    // when the original group has been folded or paged away.
    if (movedCard.current) {
      const id = movedCard.current;
      movedCard.current = null;
      const root = planButton.current?.closest(".sk-today-view");
      if (root && root.ownerDocument.activeElement === root.ownerDocument.body)
        (createdCardRow(root, id) || planButton.current).focus();
    }
    if (!returnToPlan.current) return;
    returnToPlan.current = false;
    planButton.current?.focus();
  }, [rawFocus]);
  const visibleChoices = choices => choices.map(pick =>
    rows.find(task => task.status !== "done" && sameTaskChoice(pick, task))).filter(Boolean);
  const selected = visibleChoices(picks);
  const hidden = picks.length - selected.length;
  const previous = visibleChoices(focus.previous);
  const outsidePrevious = focus.previous.filter(pick => !previous.some(task => sameTaskChoice(pick, task)));
  // If the last choice was retired or is outside the filter, never silently
  // widen the draft to the entire board. A user must choose the list again.
  const focused = Boolean(picks.length || removed || invalid);
  const display = [];
  for (const group of groups) {
    const items = selected.length ? group.items.filter(task => !selected.includes(task)) : group.items;
    if (items.length) display.push(todayPreview({ ...group, items }, !!expanded[group.key], today, scopeContext?.query?.trim(), signals));
  }
  const onToggle = key => setExpanded({ pageKey, groups: { ...expanded, [key]: !expanded[key] } });
  // The last visible task still needs a way to undo an earlier deferral.
  const candidateLimit = rows.length < 2 ? 0 : onRank ? 12 : 3 + previous.length;
  const { candidates, later } = !focused && canPlan && !scopeContext?.query?.trim()
    ? todaySuggestions(display, today, now, signals, scopeContext?.tools, paused, candidateLimit)
    : { candidates: [], later: [] };
  // One disclosure even after a weekend. Do not repeat a carry-over as
  // another local recommendation. It can still be compared in AI ranking.
  const suggestions = candidates.filter(({ task }) => !previous.includes(task)).slice(0, 3);
  const lead = suggestions[0];
  const suggestionCount = previous.length + suggestions.length;
  const heading = previous.length ? (focus.earlier ? t("{0} 还有 {1} 项重点未完成", [focus.earlier, previous.length]) :
    t("昨天还有 {0} 项重点未完成", [previous.length])) : suggestions.length ? t("建议先做") : t("明天再看");
  const hint = lead ? [lead.why, lead.action.label, taskScopeLabel(lead.task, scopeContext)].filter(Boolean).join(" · ") : "";
  const planRows = focused ? selected : display.flatMap(group => group.items);
  const version = JSON.stringify([today, store.key, sessionScope, scopeContext, rawFocus, focused, !!onRank, display.map(group => [group.key, !!group.expanded]),
    previous.map(task => todayPlanVersion(task, signals)),
    candidates.map(({ task }) => todayPlanVersion(task, signals)), planRows.slice(0, 12).map(task => todayPlanVersion(task, signals))]);
  const live = React.useRef({}).current;
  React.useLayoutEffect(() => { live.version = version; live.notify?.(); }, [live, version]);
  React.useLayoutEffect(() => () => { live.version = null; live.notify?.(); }, [live]);
  const current = () => live.version === version && localDateKey(Date.now()) === today && rawFocus === store.get();
  const toggle = (task, event) => {
    if (!current()) return;
    if (event?.detail === 0) movedCard.current = task.id;
    if (selected.includes(task)) saveFocus(picks.filter(pick => pick.id !== task.id));
    else if (picks.length < 3 && !picks.some(pick => pick.id === task.id)) saveFocus([...picks, task]);
  };
  const moveUp = (event, index) => {
    if (!current() || index < 1 || index >= selected.length) return;
    movedTitle.current = event.currentTarget.nextElementSibling;
    const next = picks.slice();
    // Leave hidden slots in place even when reordering through a filter.
    const from = next.findIndex(pick => pick.id === selected[index].id);
    const to = next.findIndex(pick => pick.id === selected[index - 1].id);
    [next[from], next[to]] = [next[to], next[from]];
    saveFocus(next, removed);
  };
  const guard = { current, watch(notify) {
    live.notify = notify;
    return () => { if (live.notify === notify) live.notify = null; };
  } };
  const suggestionsCurrent = () => current() && rawLater === store.later.get();
  const suggestionSummary = React.useRef(null);
  const updateLater = entry => {
    if (!suggestionsCurrent()) return;
    const items = new Map(paused);
    if (entry) {
      const { task, lane } = entry;
      items.delete(task.id);
      items.set(task.id, { ...taskChoice(task), lane, at: taskActivityAt(task, now),
        priority: PRIORITY_ORDER.includes(task.priority) ? task.priority : undefined });
    } else {
      // Preserve deferred choices outside the current filter, including
      // projects being worked on in a different window.
      for (const id of later) items.delete(id);
    }
    const target = !entry && !candidateLimit && !previous.length ? planButton : suggestionSummary;
    target.current?.focus({ preventScroll: true });
    store.later.save(items.size ? JSON.stringify({ day: today, items: [...items.values()].slice(-TODAY_LATER_LIMIT) }) : null);
  };
  const adopt = ids => {
    if (!suggestionsCurrent() || focused || !ids.length || ids.length > 3 || new Set(ids).size !== ids.length) return false;
    const entries = ids.map(id => candidates.find(({ task }) => task.id === id));
    if (entries.some(item => !item)) return false;
    returnToPlan.current = true;
    saveFocus(entries.map(({ task }) => task));
    return true;
  };
  const rank = onRank && candidates.length > 1 ? () => {
    if (suggestionsCurrent()) onRank({ ...dailyRankRequest(candidates, today, signals, scopeContext?.tools),
      guard: { ...guard, current: suggestionsCurrent }, adopt });
  } : null;
  const review = onPortfolio || onProjectReview;
  const plan = () => {
    if (!current() || !planRows.length) return;
    const plannedGroups = focused ? groups.map(group => ({ key: group.key, items: group.items.filter(task => selected.includes(task)) }))
      .filter(group => group.items.length) : display;
    onPlan({ ...collection, groups: plannedGroups, rows: planRows, focused, guard });
  };
  const date = new Date(now);
  const fullDate = date.toLocaleDateString(displayLocale(), { weekday: "long", month: "long", day: "numeric" });
  const shortDate = date.toLocaleDateString(displayLocale(), { weekday: "short", month: "short", day: "numeric" });
  const filteredEmpty = !counts.visible && emptyAction;
  const help = filteredEmpty ? emptyHelp : onProject ? t("先记一项待办，或按项目归类。任务会按截止日和进度出现在这里。") : deferred ? t("还有 {0} 项未来待办，到期当天会在这里提醒。", [deferred])
    : !counts.visible && onNew ? t("只需写个标题，项目和日期可以以后再补。") : "";
  const future = !otherMatches && !scopeContext?.query?.trim() && collection.upcoming?.length ? collection.upcoming : [];
  const renderGroup = group =>
      h(TodayGroup, { key: group.key + ":" + pageKey, group, signals, today, scopeContext, onOpen, onToggle, standalone,
        focus: canPlan ? { full: picks.length === 3, toggle, complete: taskActions?.complete } : null });
  return h("section", { className: "sk-today-view", "aria-label": t("今日"), "data-capture": capture ? "" : undefined },
    h("div", { className: "sk-today-header" },
      h("h2", { className: "sk-today-date" }, h("time", { dateTime: today, title: fullDate },
        h("span", { className: "sk-today-long" }, fullDate), h("span", { className: "sk-today-short" }, shortDate))),
      onInbox ? h("button", { type: "button", className: "sk-today-inbox", onClick: onInbox,
        "aria-label": t("会话收件箱"), "aria-haspopup": "dialog", title: tracking || undefined,
        "data-tracking": tracking ? "" : undefined,
        "aria-description": [tracking, inboxCount > 0 && String(inboxCount)].filter(Boolean).join(" · ") || undefined },
        h(Icon, { name: "chat", size: 15 }), t("会话收件箱"),
        inboxCount > 0 ? h("span", { className: "sk-today-badge" }, inboxCount) : null) : null,
      !welcome && (onNew || canPlan || review) ? h("div", { className: "sk-today-actions" },
        review && h("button", { type: "button", className: "sk-suggest-review", "aria-haspopup": "dialog",
          title: canReviewAI ? t("先看本地复盘，确认后再用 AI 分析") : t("查看项目进展和风险"),
          onClick: review }, h(Icon, { name: canReviewAI ? "spark" : "folder", size: 14 }),
          onPortfolio ? t("跨项目复盘") : t("项目复盘")),
        canPlan ? h("button", { type: "button", ref: planButton, className: "sk-today-plan", "aria-haspopup": "dialog",
          disabled: !planRows.length, onClick: plan }, h(Icon, { name: "spark", size: 14 }),
          focused && selected.length ? (selected.length === 1 ? t("为 1 项起草") : t("为 {0} 项起草", [selected.length])) :
            focused ? t("起草重点计划") : t("起草今日计划")) : null,
        onNew ? h("button", { type: "button", className: "sk-today-create", "aria-haspopup": "dialog", "aria-keyshortcuts": "N", "data-sk-tip": t("新建任务（n）"), onClick: onNew },
          h(Icon, { name: "plus", size: 14 }), t("新建任务")) : null) : null),
    capture,
    store.unsaved() && h("p", { role: "status", className: "sk-focus-notice" },
      t("今日重点未能保存到本机。刷新后可能恢复为上次保存的内容。")),
    otherMatches,
    display[0]?.key === "reply" && h("div", { className: "sk-today-groups" }, renderGroup(display[0])),
    (suggestionCount > 0 || later.length > 0) && h("div", { className: "sk-today-suggestions" },
      h("details", { key: pageKey + today, className: previous.length ? "sk-focus-previous" : undefined },
        h("summary", { ref: suggestionSummary }, h(Icon, { name: "target", size: 16 }),
          h("strong", null, heading), hint && h("span", { className: "sk-suggest-lead", title: hint }, hint),
          h("span", { className: "sk-suggest-count" },
            h("span", null, t("查看 {0} 项", [suggestionCount || later.length])), h("span", null, t("收起")),
            h(Icon, { name: "chevronDown", size: 13 }))),
        previous.length > 0 && h(React.Fragment, null,
          h("ol", null, previous.map(task => {
            const status = [taskScopeLabel(task, scopeContext), signals.get(task.id)?.kind !== "due" && signals.get(task.id)?.label,
              dueLabel(task, today), taskRunningLabel(task)].filter(Boolean).join(" · ");
            return h("li", { key: taskChoiceKey(task) },
              h("button", { type: "button", className: "sk-text sk-previous-task", "aria-haspopup": "dialog",
                onClick: () => { if (current()) onOpen(task.id); } }, task.title, status && h("small", null, status)));
          })),
          h("div", { className: "sk-suggest-foot" },
            outsidePrevious.length > 0 && h("small", null,
              t("只加入当前列表的重点。列表外的 {0} 项需重新选择。", [outsidePrevious.length])),
            h("button", { type: "button", className: "sk-btn", onClick: () => {
              if (!current()) return;
              returnToPlan.current = true;
              saveFocus(previous);
            } }, t("加入今天，保留原到期日")),
            h("button", { type: "button", className: "sk-text", onClick: () => {
              if (!current()) return;
              (suggestions.length || later.length ? suggestionSummary : planButton).current?.focus();
              saveFocus(outsidePrevious, 0, focus.previousDay);
            } }, t("跳过"))),
          lead && h("strong", { className: "sk-suggest-other" }, t("建议先做"))),
        lead && h("ol", null, suggestions.map(entry => {
          const { task, why, action, urgent } = entry;
          const detail = [taskScopeLabel(task, scopeContext), action.label].filter(Boolean).join(" · ");
          return h("li", { key: taskChoiceKey(task) },
            h("button", { type: "button", className: "sk-suggest-open", "aria-haspopup": "dialog",
              onClick: () => { if (suggestionsCurrent()) onOpen(task.id, action.section); } },
              h("span", { className: "sk-suggest-why" }, why),
              h("span", null, task.title, h("small", null, detail))),
            !urgent && h("button", { type: "button", className: "sk-text sk-suggest-later",
              "aria-label": t("明天再看") + " · " + task.title, onClick: () => updateLater(entry) },
              h(Icon, { name: "clock", size: 13 }), t("明天再看")));
        })),
        later.length > 0 && h("div", { className: "sk-suggest-foot", role: "status" },
          h("small", null, t("已暂缓 {0} 项本机建议。任务仍在列表中。", [later.length])),
          h("button", { type: "button", className: "sk-text sk-suggest-restore", onClick: () => updateLater(null) },
            t("恢复建议"))),
        store.later.unsaved() && h("p", { role: "status", className: "sk-focus-notice" },
          t("暂缓设置未能保存到本机，刷新后可能失效。")),
        lead && h("div", { className: "sk-suggest-foot" },
          h("small", null, t("按当前列表在本机推荐。设为重点后可调整，不改任务。")),
          h("button", { type: "button", className: "sk-btn sk-suggest-use",
            onClick: () => adopt(suggestions.map(({ task }) => task.id)) }, t("设为今日重点")))),
      rank && h("button", { type: "button", className: "sk-suggest-rank", "aria-haspopup": "dialog", onClick: rank },
        h(Icon, { name: "spark", size: 14 }), t("AI 帮我排序"))),
    onPlan && focused ? h("div", { className: "sk-today-focus" },
      h("div", { className: "sk-focus-heading" },
        h("strong", { role: "status" }, h(Icon, { name: "target", size: 15 }), t("今日重点 {0}/3", [picks.length])),
        h("button", { className: "sk-text", type: "button", onClick: () => {
          if (!current()) return;
          returnToPlan.current = true;
          saveFocus([]);
        } }, hidden ? t("清空全部 {0} 项重点", [picks.length]) : picks.length || !canPlan ? t("清空重点") : t("改用当前列表"))),
      invalid && h("span", { className: "sk-today-removed", role: "status" }, t("无法读取已保存的重点。请重新选择，或改用当前列表。")),
      removed ? h("span", { className: "sk-today-removed", role: "status" }, t("已移除 {0} 项已完成或已失效的重点。", [removed])) : null,
      hidden ? h("span", { className: "sk-today-hidden", role: "status" }, t("当前列表外有 {0} 项重点。计划只包含此处显示的重点。", [hidden])) : null,
      selected.map((task, i) => {
        const action = focusShortcut(task, signals.get(task.id), scopeContext?.tools);
        const signal = signals.get(task.id);
        const context = [signal?.kind !== "due" && signal?.label,
          signal?.kind !== "followup" && taskFollowUpDue(task, today) && t("跟进提醒"), dueLabel(task, today),
          taskRunningLabel(task), taskScopeLabel(task, scopeContext)].filter(Boolean).join(" · ");
        return h("div", { className: "sk-focus-item", key: taskChoiceKey(task) },
          taskActions?.complete && h(SimpleDone, { task, onComplete: taskActions.complete }),
          i === 0 ? h("b", { className: "sk-focus-index", "aria-hidden": true }, 1) :
            h("button", { type: "button", className: "sk-focus-index", "aria-label": t("上移一位") + " · " + task.title,
              "data-sk-tip": t("上移一位"), onClick: event => moveUp(event, i) },
              i + 1, h(Icon, { name: "chevronDown", size: 12 })),
          h("button", { className: "sk-today-chip", type: "button", "aria-haspopup": "dialog", title: task.title, "data-task-id": task.id,
            "aria-label": (i + 1) + " · " + [task.title, context].filter(Boolean).join(" · "),
            onClick: () => { if (current()) onOpen(task.id); } },
            h("span", null, task.title, context && h("small", null, context))),
          action && (!action.purpose || onContinue) && h("button", {
            className: "sk-focus-go", type: "button", "aria-haspopup": "dialog",
            "aria-label": action.label + " · " + task.title, onClick: () => {
              if (!current()) return;
              if (action.purpose) onContinue(task, action.purpose, action.target);
              else onOpen(task.id, action.section);
            },
          }, action.label, h(Icon, { name: "chevron", size: 12 })),
          h("button", { className: "sk-focus-remove", type: "button",
            "aria-label": t("取消今日重点") + " " + task.title, "data-sk-tip": t("取消今日重点"),
            onClick: event => toggle(task, event) }, h(Icon, { name: "close", size: 14 })));
      })) : null,
    versions.length ? h("section", { className: "sk-today-versions", "aria-label": t("待处理版本") },
      h("h3", null, !groups.length && !deferred && !hiddenVersions
        ? versions.every(({ version }) => version.state === "revise")
          ? t("任务已处理完，还有 {0} 个版本需修改", [versions.length])
          : t("任务已处理完，还有 {0} 个版本待核对", [versions.length])
        : t("待处理版本") + " · " + versions.length),
      hiddenVersions > 0 && h("p", { className: "sub" }, t("另有 {0} 个版本被工具筛选隐藏", [hiddenVersions])),
      listedVersions.slice(0, 3).map(({ task, version }) => h("button", {
        type: "button", className: "sk-today-row", key: taskChoiceKey(task) + version.versionId,
        "aria-haspopup": "dialog", onClick: () => onVersion(task, version),
      }, h("span", { className: "sk-today-title", title: deliveryActionText(version) }, deliveryActionText(version)),
      h("span", { className: "sk-today-note", title: task.title }, task.title),
      h("span", { className: "sk-today-meta" }, deliveryActionLabel(version)))),
      (hiddenVersions || versions.length > 3) && onVersions ? h("button", { type: "button", className: "sk-text",
        "aria-haspopup": "dialog", onClick: onVersions }, t("查看待处理版本")) : null) : null,
    groups.length || versions.length ? h("div", { className: "sk-today-groups" }, display.filter(group => group.key !== "reply").map(renderGroup))
      : otherMatches ? null : welcome || h("div", { className: "sk-today-empty" },
        h("strong", null, filteredEmpty ? emptyText : t("今天没有要跟进的任务")),
        help ? h("p", null, help) : null,
        filteredEmpty ? h("button", { type: "button", onClick: emptyAction.run }, emptyAction.label) : null,
        !filteredEmpty && onProject ? h("button", { type: "button", onClick: onProject }, t("管理项目")) :
        !filteredEmpty && !future.length && onBoard ? h("button", { type: "button", onClick: onBoard }, t("查看看板")) : null),
    future.length ? h("div", { className: "sk-coming-up" },
      h("div", { className: "sk-upcoming-head" },
        h("button", { type: "button", className: "sk-text sk-upcoming-toggle", "aria-expanded": !!expanded.future,
          onClick: () => onToggle("future") },
          h(Icon, { name: "calendar", size: 14 }), expanded.future && future.length > 1 ?
            t("接下来到期的 {0} 项", [future.length]) : t("下一项到期"),
          !expanded.future && h("time", { dateTime: future[0].dueDate }, future[0].dueDate),
          !expanded.future && h("span", { title: future[0].title }, future[0].title), h(Icon, { name: "chevronDown", size: 13 })),
        onBoard && h("button", { className: "sk-text sk-today-deferred", type: "button", onClick: onBoard },
          t("在看板查看未来待办（{0}）", [deferred]))),
      expanded.future && future.map(task => h("button", {
        type: "button", key: taskChoiceKey(task), className: "sk-upcoming-row", "aria-haspopup": "dialog",
        onClick: () => onOpen(task.id) },
        h("time", { dateTime: task.dueDate }, task.dueDate), h("span", null, task.title),
        h("small", null, taskScopeLabel(task, scopeContext)), h(Icon, { name: "chevron", size: 13 })))) : null,
    olderCount > 0 && onShowOlder && h("div", { className: "sk-older-reminders" },
      h("button", { type: "button", className: "sk-text", onClick: onShowOlder },
        h(Icon, { name: "clock", size: 14 }), t("历史中还有 {0} 项需跟进，查看全部时间", [olderCount]),
        h(Icon, { name: "chevron", size: 12 }))),
    // The live brief follows the filter. Its schedule belongs to the whole
    // board, so an empty project must not unmount it while editing.
    !welcome && (taskIndex?.size || !capture) && briefTasks && h(DailyBrief, { scheduleDraft, scheduleCache,
      panelActive, tasks: briefTasks, hasHiddenVersions: hiddenVersions > 0, signals, now, onOpen, pushToast, onMemory, onVersions, onPortfolio }));
}
