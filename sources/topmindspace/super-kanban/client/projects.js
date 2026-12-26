// Reuse Schedule's local calendar window and ordering. Historical work affects
// completion of the project itself, but does not generate fresh task alerts.
function projectAgenda(project, tasks, summary, total, open, today) {
  if (project?.archived) return {};
  const milestone = project?.dueDate && (!total || open) ? project : null;
  const deadline = milestone ? deadlineKind(milestone, today) : "";
  const dated = tasks.filter(task => task.dueDate);
  if (milestone) dated.push(milestone);
  const schedule = taskSchedule(dated, today + "T12:00:00");
  const upcoming = schedule.today.concat(schedule.week);
  const nearest = upcoming.find(task => task !== milestone);
  const overdue = schedule.overdue.length - Number(deadline === "overdue");
  // Use the oldest overdue task for both the risk preview and its destination.
  // A newer blocker may otherwise obscure the date that put the project first.
  const late = schedule.overdue.find(task => task !== milestone);
  const riskItem = late ? summary.attention.find(({ task }) => task === late) :
    summary.attention.find(({ task, signal }) => task.status === "blocked" || attentionSection(signal) === "unblock");
  return { deadline, overdue, nearest, riskItem, risk: Boolean(riskItem || schedule.overdue.length),
    riskSince: schedule.overdue[0]?.dueDate, soon: upcoming[0]?.dueDate, follow: summary.attention.length > 0 };
}

// A preview can lead to the relevant part of the drawer. Reviewing a task
// here never answers an approval, changes a verdict or starts a new session.
function projectTaskAction(task, signal) {
  if (signal?.kind === "issue") return { section: "issues", label: t("查看问题") };
  if (signal?.kind === "version" && signal.versions?.length) return { section: "versions", label: deliveryActionLabel(signal.versions[0]) };
  if (signal?.kind === "acceptance" || signal?.kind === "review") {
    const remaining = unfinishedSubtasks(task);
    if (remaining) return { section: "remaining", label: t("查看剩余 {0} 项子任务", [remaining]) };
    if (signal.versions?.length) return { section: "versions", label: deliveryActionLabel(signal.versions[0]) };
    if (primaryArtifactOf(artifactsOf(task))?.kind === "deliverable") return { section: "delivery", label: t("查看交付物") };
    if (task.reportedFiles?.length) return { section: "delivery", label: t("查看文件引用") };
  }
  return { section: null, label: t("查看任务详情") };
}

function projectDeadline(project, deadline, onEdit) {
  if (!project?.dueDate) return null;
  const editable = !project.archived && onEdit;
  return h(editable ? "button" : "div", {
    className: "sk-project-deadline", "data-deadline": deadline || undefined,
    ...(editable ? { type: "button", onClick: onEdit, title: t("编辑项目 {0}", [project.name]), "aria-haspopup": "dialog" } : {}),
  }, h("time", { dateTime: project.dueDate }, t("项目截止 · {0}", [project.dueDate])),
    deadline ? h("strong", null, deadline === "overdue" ? t("已逾期") : t("今天到期")) : null,
    editable ? h(Icon, { name: "edit", size: 12 }) : null);
}

// Keep the attention queue and calendar ahead of optional work. A plain
// backlog entry is not a recommendation, nor is a session already at work.
function projectPriorityTask(tasks) {
  let best;
  for (const task of tasks) {
    if (task.archived || task.status === "done" || task.status === "blocked" || taskRunningLabel(task) || hasPendingSessionTurn(task)) continue;
    if (!todayPriority(task) && !(task.status === "in_progress" && (task.nextSteps?.[0] || unfinishedSubtasks(task)))) continue;
    if (!best || compareTasks(task, best) < 0) best = task;
  }
  return best;
}

function projectRecommendation(summary, tasks, nearest, today) {
  const first = summary.attention[0];
  const task = first?.task || nearest || projectPriorityTask(tasks);
  if (!task) return null;
  const signal = first?.signal;
  const approval = task.pendingSessions?.find(item => item?.canAct && item.canAnswer?.());
  let action = projectTaskAction(task, signal);
  let heading = t("建议先做"), reason = signal?.label, detail = signal?.text;
  if (signal?.kind === "dependency") {
    // Only name and open prerequisites in the visible project. A dependency
    // proves what is blocking the task, not who owns it.
    const prerequisite = signal.taskId && tasks.find(item => item.id === signal.taskId && !item.archived && item.status !== "done");
    if (prerequisite) return {
      task: prerequisite, heading: t("等待前置任务完成"), reason: t("影响「{0}」的进度", [task.title]),
      action: { section: null, label: t("查看前置任务") },
    };
    heading = t("检查任务依赖");
    if (signal.taskId) detail = "";
  } else if (signal?.rank === 0 || signal?.kind === "waiting_user") {
    heading = approval || signal.kind === "waiting_user" || task.pendingSessions?.some(item => item.kind === "question")
      ? t("等你回应") : t("核对会话请求");
  } else if (!signal || signal.kind === "due") {
    reason = signal || nearest ? dueLabel(task, today) : task.pinned ? t("已置顶") :
      todayPriority(task) ? priorityOption(task.priority) : t("进行中");
    const running = taskRunningLabel(task);
    if (running || hasPendingSessionTurn(task)) {
      heading = t("核对任务进展");
      detail = running;
    } else {
      detail = task.nextSteps?.[0];
      const step = !detail && task.subtasks?.find(item => !item.done);
      if (step) {
        detail = step.text;
        action = { section: "remaining", label: t("查看子任务") };
      }
    }
  } else if (attentionSection(signal) === "unblock") heading = t("先查明受阻原因");
  else if (signal.kind === "acceptance" || signal.kind === "review" || signal.kind === "version") heading = t("核对结果");
  else heading = t("核对任务进展");
  if (detail && detail !== task.title && detail !== reason) reason = [reason, detail].filter(Boolean).join(" · ");
  return { task, heading, reason, action, approval };
}

function ProjectOverview({ summary, project, tasks = [], total, totalOpen, today, historicalOpen = 0, onEdit, onOpen, onHistory, onApproval }) {
  // The deadline belongs to the entire project. The recommendation and
  // empty state describe only the tasks the user can currently see.
  const { deadline, nearest } = projectAgenda(project, tasks, summary, total, totalOpen ?? (summary.open + historicalOpen), today);
  const next = !project?.archived && projectRecommendation(summary, tasks, nearest, today);
  const hasTasks = summary.open || summary.done;
  const quiet = totalOpen != null
    ? (hasTasks ? t("当前范围没有待处理事项") : t("当前范围没有任务"))
    : (hasTasks ? t("近期任务没有待处理事项") : total ? t("暂无近期任务") : t("暂无任务"));
  return h("section", { className: "sk-project-overview", "aria-label": t("接下来关注") },
    projectDeadline(project, deadline, onEdit),
    next ? h("div", { className: "sk-overview-decision" },
      h("h3", null, next.heading),
      h("button", { type: "button", className: "sk-overview-next", "aria-haspopup": "dialog",
        onClick: () => next.approval && onApproval ? onApproval(next.approval.key) : onOpen(next.task.id, next.action.section) },
        h("strong", { title: next.task.title }, next.task.title),
        h("small", { title: next.reason }, next.reason),
        h("span", { className: "sk-overview-next-action" }, next.approval && onApproval ? t("查看请求") : next.action.label, " ›"))) :
      h("p", { className: "sk-overview-quiet" }, quiet),
    historicalOpen > 0 ? h("button", { type: "button", className: "sk-text sk-link-text", onClick: onHistory },
      t("查看历史未完成任务（{0}）", [historicalOpen])) : null);
}

// One visible scope owns one in-flight read or one retry timer. The command can
// abort its fetch; retaining the generation guard also covers late host replies.
function useProjectActivity(scope, connections) {
  const key = JSON.stringify([scope, connections.map(({ tool, directory, ignored }) => [tool, directory, ignored])]);
  const [snapshot, setSnapshot] = React.useState(null);
  const feed = React.useRef(null);
  React.useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const doc = typeof document === "undefined" ? null : document;
    const interval = 60_000;
    let timer = null, delay = interval, reading = false, forcing = false, forceNext = false;
    const clearTimer = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    };
    const read = async () => {
      if (signal.aborted || doc?.hidden || reading) return;
      clearTimer();
      reading = true;
      forcing = forceNext;
      forceNext = false;
      try {
        const { data } = await command("source.activity", { scope, refresh: forcing, joinableOnly: true }, signal);
        if (!signal.aborted && !forceNext) {
          setSnapshot({ key, data, error: "" });
          delay = interval;
        }
      } catch (error) {
        if (!signal.aborted && !forceNext) {
          setSnapshot((previous) => ({ key, data: previous?.key === key ? previous.data : null, error: error.message }));
          delay = Math.min(delay * 2, 300_000);
        }
      } finally {
        reading = false;
        forcing = false;
        if (!signal.aborted && !doc?.hidden) {
          if (forceNext) void read();
          else timer = setTimeout(() => { timer = null; void read(); }, delay);
        }
      }
    };
    const onVisibility = () => {
      clearTimer();
      if (!doc?.hidden) void read(); // Join an in-flight read instead of starting a second loop.
    };
    feed.current = { key, refresh() {
      if (forcing || signal.aborted) return;
      forceNext = true; // An explicit retry during a normal read needs exactly one fresh result.
      void read();
    } };
    doc?.addEventListener("visibilitychange", onVisibility);
    void read();
    return () => {
      controller.abort();
      clearTimer();
      doc?.removeEventListener("visibilitychange", onVisibility);
      feed.current = null;
    };
  }, [scope, key]);
  const current = snapshot?.key === key ? snapshot : null;
  return {
    activity: current?.data ?? null,
    unavailable: current?.error || "",
    refresh: () => { if (feed.current?.key === key) feed.current.refresh(); },
  };
}

// Only add a folder when the same tool is connected more than once. Prefer
// the shortest distinguishing suffix, including when two folders share a name.
function activityFolder(row, connections) {
  const path = sourceDirectoryKey(row.directory);
  if (!path) return "";
  const others = connections.filter(c => c.tool === row.tool).map(c => sourceDirectoryKey(c.directory)).filter(dir => dir && dir !== path);
  if (!others.length) return "";
  const parts = path.split("/").filter(Boolean);
  for (let n = 1; n <= parts.length; n++) {
    const suffix = parts.slice(-n).join("/");
    if (others.every(dir => dir !== suffix && !dir.endsWith("/" + suffix))) return suffix;
  }
  return path; // A filesystem root, or one complete path is another's suffix.
}

function linkedSourceLabel(owner, scope, browse = false) {
  const here = scope.startsWith("ws:") ? scope === "ws:" + owner.workspaceId : scope === "project:" + owner.projectId;
  const location = !here && ((owner.projectId && owner.projectName) || (owner.workspaceId && owner.workspaceTitle));
  const label = location ? location + " · " + owner.title : owner.title;
  if (owner.archived) return t("已归档：{0}", [label]);
  if (!here) return t("已在其他范围：{0}", [label]);
  return browse ? t("查看任务：{0}", [label]) : t("已关联：{0}", [label]);
}

function ProjectActivity({ scope, connections, tasks, onSource, onCreated, pushToast, browse = false }) {
  const { activity, unavailable, refresh } = useProjectActivity(scope, connections);
  const [expanded, setExpanded] = React.useState(false);
  const [busy, setBusy] = React.useState("");
  const group = React.useRef(null), addTrigger = React.useRef(null);
  // Never propose an owned source, even when it is on another board or archived.
  // Also handles older hosts which ignore the joinableOnly option and a card
  // created in another window after our last activity read.
  const owned = new Set(tasks.flatMap(task => (task.externalRefs || []).map(ref => ref.tool + ":" + ref.nativeId)));
  const activeConnections = new Set(connections.map(({ tool, directory }) => JSON.stringify([tool, directory])));
  const rows = (activity?.rows || []).filter(r => activeConnections.has(JSON.stringify([r.tool, r.directory])) && !owned.has(r.tool + ":" + r.nativeId));
  React.useEffect(() => {
    const previous = addTrigger.current;
    if (!previous || previous.isConnected) return;
    addTrigger.current = null;
    if (previous.ownerDocument.activeElement === previous.ownerDocument.body)
      (group.current?.querySelector(".sk-overview-session-title") || group.current)?.focus({ preventScroll: true });
  });
  const errors = activity?.errors || [];
  const reached = activity?.coverage ? activity.coverage.read + errors.length : null;
  const incomplete = reached !== null ? reached < activity.coverage.total : Boolean(activity?.more && !rows.length);
  const failed = Boolean(unavailable || (errors.length && (activity?.coverage ? !activity.coverage.read : errors.length >= connections.length)));
  const retry = () => h("button", { type: "button", className: "sk-btn", onClick: refresh }, t("刷新来源"));
  const reasons = () => errors.map((item) => h("p", { key: item.tool + ":" + item.directory },
    toolNameOf(item.tool), connections.filter((c) => c.tool === item.tool).length > 1 ? " · " + item.directory : "", " · ", item.error));
  async function create(row, key, trigger) {
    if (busy) return;
    addTrigger.current = trigger;
    setBusy(key);
    try {
      const { data:task } = await command("source.apply", { token: row.token, nativeId: row.nativeId, action: "create" });
      await onCreated(task);
      // The board owns the success receipt and the filtered-card handoff.
    } catch (error) {
      pushToast(error.message, "error");
      if (error.status === 409) refresh();
    } finally { setBusy(""); }
  }
  return h("section", { ref: group, tabIndex: -1, className: "sk-project-activity", "aria-label": t("可加入看板的会话") },
    h("div", { className: "sk-overview-heading" }, h("h3", null, t("可加入看板的会话")), h("small", null, t("最近 7 天"))),
    !activity && !unavailable ? h("p", { className: "sub", role: "status" }, t("正在读取本地会话…")) : null,
    activity && !rows.length && !errors.length && !unavailable && !incomplete ? h("p", { className: "sub" }, activity.more
      ? t("当前预览中没有可加入的会话，可查看本地会话。") : t("近期没有可加入的会话。")) : null,
    failed ? h("div", { className: "sk-activity-warning" }, h("strong", { role: "status" },
      unavailable && rows.length ? t("未能刷新，以下是上次读取的动态。") : t("暂时无法读取近期会话")),
      unavailable ? h("p", null, unavailable) : reasons(), retry()) : null,
    incomplete && !unavailable ? h("p", { className: "sub" }, reached === null
      ? t("概览未列全，可按连接查看会话。")
      : t("概览已检查 {0}/{1} 个连接，其余可按连接查看。", [reached, activity.coverage.total])) : null,
    rows.length ? h("ul", { className: "sk-overview-items sk-overview-session-list" }, rows.slice(0, browse || expanded ? rows.length : 2).map((row) => {
      const key = row.tool + ":" + row.nativeId;
      const folder = activityFolder(row, connections);
      return h("li", { key },
        h("button", { type: "button", className: "sk-text sk-overview-session-title", "aria-haspopup": browse ? undefined : "dialog",
          title: t("查看会话：{0}", [row.title]),
          onClick: () => onSource({ scope, directory: row.directory, tool: row.tool, nativeId: row.nativeId }) },
          h("span", null, row.title),
          h("small", { className: folder ? "sk-activity-source" : undefined, title: folder ? row.directory : undefined },
            [toolNameOf(row.tool), folder, relTime(row.at)].filter(Boolean).join(" · "))),
        browse ? h(Icon, { name: "chevron", size: 14 }) : unavailable || !row.token ? null : h("button", { type: "button", className: "sk-btn", disabled: Boolean(busy),
          onClick: event => create(row, key, event.currentTarget) }, busy === key ? t("处理中…") : t("建为待办")));
    })) : null,
    !browse && rows.length > 2 ? h("button", { type: "button", className: "sk-text", "aria-expanded": expanded,
      onClick: () => setExpanded((value) => !value) }, expanded ? t("收起") : t("再看 {0} 个会话", [rows.length - 2])) : null,
    !failed && errors.length ? h("details", null, h("summary", null, t("部分工具未能检查")), reasons(), retry()) : null);
}

// Summary and manager share these labels; selecting a tool for discovery is not permission to create cards.
function sourceImportChoice(checked, disabled, change, contextId) {
  return h("label", { className: "sk-source-auto" },
    h("input", { type: "checkbox", checked, disabled, "aria-describedby": contextId,
      onChange: event => change(event.target.checked) }), t("自动建为待办"));
}
function sourceImportNote() {
  return t("只为开启后有新活动的会话建卡，最多回看近 7 天。使用本机标题和活动时间，不调用 AI。");
}
function sourceAutomationState(c) {
  if (c.paused) return t("已暂停");
  if (c.importConflict) return t("自动建卡归属冲突");
  if (c.autoImport && c.autoRefresh) return t("自动建卡并更新");
  if (c.autoImport) return t("自动建为待办");
  return c.autoRefresh ? t("自动刷新已关联会话") : t("手动加入");
}
// Configuration and the latest sync outcome are separate: intake may fail
// even if automatic refresh of already-linked sessions is switched off.
function sourceSyncFeedback(c) {
  if (c.sync?.error) return t("上次刷新失败：{0}", [c.sync.error]);
  return c.sync?.at ? t("上次更新 {0}", [new Date(c.sync.at).toLocaleTimeString(displayLocale(), { hour: "2-digit", minute:"2-digit" })]) : "";
}
function ProjectSuggestions({ scope, directories, connections, reload, onManage, supportsAutoImport, active = true }) {
  const [open, setOpen] = React.useState(false);
  const [preferred, setDirectory] = React.useState(directories[0]);
  const directory = directories.find((dir) => dir === preferred) ||
    directories.find((dir) => sourceDirectoryKey(dir) === sourceDirectoryKey(preferred)) || directories[0];
  const directoryKey = sourceDirectoryKey(directory);
  const [auto, toggleDiscovery] = useProjectDiscovery();
  const [autoSyncOnConnect, setAutoSyncOnConnect] = React.useState(true);
  const [snapshot, setSnapshot] = React.useState(null);
  // Every visit owns its reads, writes and offers, even for A → B → A.
  // Polling the same scope/folder or adding a different folder preserves it.
  const visit = React.useMemo(() => ({ live: false, read: null, writing: false, offer: null }), [scope, directoryKey]);
  const { result = null, checked = [], busy = "", error = "", grantedTools = null } = snapshot?.visit === visit ? snapshot : {};
  const contextId = React.useId();
  const selectorFocused = React.useRef(false), findButton = React.useRef(null);
  React.useLayoutEffect(() => {
    if (preferred !== directory) setDirectory(directory);
    if (directories.length === 1 && selectorFocused.current) {
      selectorFocused.current = false;
      const button = findButton.current;
      if (button && button.ownerDocument.activeElement === button.ownerDocument.body) button.focus();
    }
  }, [preferred, directory, directories.length]);
  React.useLayoutEffect(() => {
    visit.live = true;
    return () => {
      visit.live = false; visit.offer = null;
      visit.read?.abort(); visit.read = null;
    };
  }, [visit]);
  function update(change) {
    if (!visit.live) return;
    setSnapshot((previous) => {
      if (!visit.live) return previous;
      const current = previous?.visit === visit ? previous : { visit };
      return { ...current, ...(typeof change === "function" ? change(current) : change) };
    });
  }
  const dismissKey = JSON.stringify(["sk:dismiss-source-suggestions", scope, directory]);
  async function find(refresh, includeMiniMax = false) {
    if (!visit.live || visit.writing || !directory) return;
    visit.read?.abort();
    const read = visit.read = new AbortController();
    const current = () => visit.live && visit.read === read && !read.signal.aborted;
    visit.offer = null;
    update({ busy: "find", error: "", checked: [], result: null, grantedTools: null });
    try {
      const { data } = await command("source.suggest", { scope, directory, refresh, ...(includeMiniMax ? { includeMiniMax } : {}) }, read.signal);
      if (current() && (refresh || data.tools.length || data.errors.length)) {
        visit.offer = data;
        update({ result: data, checked: data.tools || [] });
      }
    } catch (cause) { if (current()) update({ error: cause.message }); }
    finally { if (current()) { visit.read = null; update({ busy: "" }); } }
  }
  React.useEffect(() => {
    let dismissed = false;
    try { dismissed = sessionStorage.getItem(dismissKey) === "1"; } catch { /* optional */ }
    if (active && auto && !dismissed && !visit.offer) void find(false);
  }, [active, visit, auto]);
  const available = (result?.tools || []).filter((tool) => !connections.some((c) =>
    c.scope === scope && sourceDirectoryKey(c.directory) === directoryKey && c.tool === tool));
  const selected = checked.filter((tool) => available.includes(tool));
  // The folder visit already owns its scope and token. Also bind an unsaved
  // intake opt-in to the exact tools that can still be added in this visit.
  const selectionKey = selected.length ? JSON.stringify([...selected].sort()) : null;
  const autoImport = Boolean(grantedTools && grantedTools === selectionKey);
  React.useLayoutEffect(() => {
    if (grantedTools && !autoImport) update({ grantedTools: null });
  }, [visit, grantedTools, autoImport]);
  async function connect() {
    if (!visit.live || visit.read || visit.writing || !selected.length || !result?.token || visit.offer !== result) return;
    visit.writing = true;
    update({ busy: "connect", error: "" });
    try {
      await command("source.connectSuggested", { token: result.token, tools: selected, autoRefresh: autoSyncOnConnect, ...(supportsAutoImport && autoImport ? { autoImport: true } : {}) });
      if (!visit.live) return;
      visit.offer = null;
      update({ result: null, checked: [] }); setOpen(false);
      await reload();
    } catch (cause) { update({ error: cause.message }); }
    finally { visit.writing = false; update({ busy: "" }); }
  }
  const connectedHere = connections.filter((c) => c.scope === scope && sourceDirectoryKey(c.directory) === directoryKey);
  async function setVisible(connection, enabled) {
    if (!visit.live || visit.read || visit.writing) return;
    visit.writing = true;
    update({ busy: "settings", error: "" });
    try {
      await command("source.pause", { scope, tool: connection.tool, directory: connection.directory, paused: !enabled });
      if (visit.live) await reload();
    } catch (cause) { update({ error: cause.message }); }
    finally { visit.writing = false; update({ busy: "" }); }
  }
  function dismiss() {
    if (!visit.live || visit.read || visit.writing) return;
    try { sessionStorage.setItem(dismissKey, "1"); } catch { /* optional */ }
    visit.offer = null;
    update({ result: null, error: "", checked: [] }); setOpen(false);
  }
  return h("details", { open, onToggle: (e) => setOpen(e.currentTarget.open),
    className: "sk-project-discovery", "aria-label": t("同目录工具") },
    h("summary", null, available.length ? t("可接入 {0}", [available.map((tool) => toolNameOf(tool)).join(" · ")]) : t("工具来源设置")),
    h("div", { className: "sk-discovery-head" },
      h("button", { type:"button", className:"sk-btn", onClick: () => onManage(directory) }, t("管理连接")),
      h("button", { type:"button", className:"sk-btn", ref:findButton, disabled:!!busy, onClick:() => find(true) },
        busy === "find" ? t("正在查找…") : result ? t("重新查找") : t("查找同目录工具")),
      directories.length > 1 ? h("select", { className:"sk-select", value:directory, disabled:!!busy,
        "aria-label":t("项目目录"), onFocus:() => { selectorFocused.current = true; }, onBlur:() => { selectorFocused.current = false; },
        onChange:(e) => setDirectory(e.target.value) },
        directories.map((dir) => h("option",{key:dir,value:dir},dir))) : h("small", { className:"sk-discovery-directory", title:directory },directory),
      h("label", null, h("input", { type:"checkbox", checked:auto, disabled:!!busy, onChange:(e) => {
        const enabled = e.target.checked;
        try { if (enabled) sessionStorage.removeItem(dismissKey); } catch { /* optional */ }
        toggleDiscovery(enabled);
      } }), t("自动发现同目录工具"))),
    error ? h("p", { role:"alert",className:"sk-error-detail" },error) : null,
    !connectedHere.some(c => c.tool === "minimax") && h("details", { className: "sk-include-mini" },
      h("summary", null, t("也查找 MiniMax Code")),
      h("p", { className: "sk-note-tiny" }, t("只读 MiniMax Code 本机索引。共用数据目录的账号无法区分，请确认目录后连接。")),
      h("button", { type: "button", className: "sk-btn", disabled: !!busy, onClick: () => find(true, true) }, t("本次查找全部工具"))),
    connectedHere.length ? h("fieldset", { className:"sk-project-source-toggles" },
      h("legend", null, t("启用连接")),
      connectedHere.map((connection) => h("label", { key:connection.tool },
        h("input", { type:"checkbox", disabled:!!busy, checked:!connection.paused,
          "aria-label":toolNameOf(connection.tool), "aria-describedby":contextId + "-state-" + connection.tool,
          onChange:(e) => void setVisible(connection, e.target.checked) }), toolNameOf(connection.tool),
        h("small", { id:contextId + "-state-" + connection.tool, className:"sk-note-tiny" }, sourceAutomationState(connection))))) : null,
    result ? h("div", { className:"sk-discovery-body" },
      available.length ? h("fieldset", null, h("legend", null,t("这些工具在此目录近 7 天有会话")),
        available.map((tool) => h("label", {key:tool},h("input",{type:"checkbox",disabled:!!busy,checked:selected.includes(tool),
          onChange:() => update(({ checked = [] }) => ({ checked: checked.includes(tool) ? checked.filter((k) => k !== tool) : [...checked, tool], grantedTools: null }))}),toolNameOf(tool))),
        h("label", { className: "sk-discovery-autosync" },
          h("input", { type: "checkbox", disabled: !!busy, checked: autoSyncOnConnect,
            onChange: (e) => setAutoSyncOnConnect(e.target.checked) }), t("自动同步已关联会话（每 5 分钟）")),
        supportsAutoImport ? h(React.Fragment, null,
          sourceImportChoice(autoImport, !!busy || !selected.length, value => update({ grantedTools: value ? selectionKey : null }), contextId),
          h("small", { id: contextId, className: "sk-note-tiny" }, sourceImportNote())) : null,
        h("button",{type:"button",className:"sk-btn primary",disabled:!!busy || !selected.length,onClick:connect},
          t("接入所选工具（{0}）", [selected.length]))) : h("p",{role:"status"}, result.errors?.length ? t("已检查的工具中暂无匹配") : t("未发现可新增的近期来源")),
      result.errors?.length ? h("details",null,h("summary",null,t("部分工具未能检查")), result.errors.map((r) =>
        h("p",{key:r.tool},toolNameOf(r.tool)," · ",r.error))) : null,
      h("button",{type:"button",className:"sk-text",disabled:!!busy,onClick:dismiss},t("收起提示"))) : null);
}

function LocalSourcesDialog({ notifications, paneBound = false, initial, connections, projects, workspaces, tasks, supportsAutoImport, onChanged, onOpen, onBoard, onClose }) {
  const [scope, setScope] = React.useState(initial.scope);
  const importing = scope === "new";
  const saved = connections.filter((item) => item.scope === scope);
  const currentSources = saved.filter(item => !item.paused);
  const [combinedScope, setCombinedScope] = React.useState(null);
  const [highlight, setHighlight] = React.useState(null);
  const combined = !importing && currentSources.length > 1 && scope === combinedScope;
  React.useEffect(() => {
    if (!combined) setCombinedScope(null);
  }, [combined]);
  // Entering management from a named folder/connection is navigation only:
  // put that binding first and keep the same folder for "Add another tool".
  const managedFolder = scope === initial.scope && initial.manage ? sourceDirectoryKey(initial.manageDirectory) : "";
  const connectionLabel = c => saved.some(other => other !== c && other.tool === c.tool)
    ? toolNameOf(c.tool) + " · " + c.directory : toolNameOf(c.tool);
  const rank = c => sourceDirectoryKey(c.directory) !== managedFolder ? 2 : initial.tool && c.tool !== initial.tool ? 1 : 0;
  if (managedFolder) saved.sort((a,b) => rank(a) - rank(b)); // saved is a filtered copy
  const managed = managedFolder ? saved.find(c => rank(c) === 0) : null;
  const requested = saved.find((c) => c.tool === initial.tool && sourceDirectoryKey(c.directory) === sourceDirectoryKey(initial.directory));
  // A generic browse entry should never read a paused binding just because it was saved first.
  // Keep explicitly selected manual previews possible, even when auto activity is paused.
  const browseFirst = initial.tool ? requested : saved.find((c) => !c.paused);
  const first = managedFolder ? managed : browseFirst || saved[0];
  const [setupOpen, setSetupOpen] = React.useState(Boolean(initial.manage || initial.tools) || !browseFirst);
  // The automatic first preview may finish after the person has already
  // chosen Connections. Only explicit connect/browse actions can navigate then.
  const managerWanted = React.useRef(Boolean(initial.manage)), firstBrowsePending = React.useRef(false);
  const [adding, setAdding] = React.useState(Boolean(initial.tools || (managedFolder && !managed)) || !saved.length);
  const [importGrant, setImportGrant] = React.useState(null);
  const [autoSyncNew, setAutoSyncNew] = React.useState(true);
  const [tool, setTool] = React.useState(first?.tool || "codex");
  const [checkedTools, setCheckedTools] = React.useState(initial.tools || (!initial.manage && first ? [first.tool] : []));
  const [directory, setDirectory] = React.useState(initial.tools ? initial.directory : (managedFolder && initial.manageDirectory) || first?.directory || initial.directory || "");
  const [preview, setPreview] = React.useState(null);
  const [directories, setDirectories] = React.useState(null);
  const [importMode, setImportMode] = React.useState(initial.tools ? "manual" : "find");
  const [extraTools, setExtraTools] = React.useState([]);
  const [includeMini, setIncludeMini] = React.useState(false);
  const smart = importing && importMode !== "manual";
  const finding = smart && importMode === "find";
  const nextField = React.useRef(false);
  React.useLayoutEffect(() => {
    if (!nextField.current) return;
    nextField.current = false;
    dialog.current?.querySelector("[data-sk-import-focus], .sk-tool-picker input")?.focus();
  }, [importMode]);
  // null follows suggestions; "" requires an explicit replacement for a lost target.
  const [destinationChoice, setDestinationChoice] = React.useState(null);
  const [nameOverride, setNameOverride] = React.useState(null);
  const [query, setQuery] = React.useState("");
  const [filter, setFilter] = React.useState("all");
  const [allTime, setAllTime] = React.useState(false);
  const [submittedQuery, setSubmittedQuery] = React.useState("");
  // A view owns one read and one set of row actions. Never expose a previous
  // token under a new search, filter or page after a read fails.
  const [readRequest, setReadRequest] = React.useState(null);
  const livePreview = React.useRef(null);
  const searchInput = React.useRef(null);
  const retryButton = React.useRef(null);
  const requestId = React.useRef(null);
  const pending = React.useRef(false);
  const [linkId, setLinkId] = React.useState("");
  const [target, setTarget] = React.useState("");
  const [targetQuery, setTargetQuery] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [notice, setNotice] = React.useState("");
  const dialog = React.useRef(null);
  const mask = React.useRef(null);
  const selectedRow = React.useRef(null);
  const linkInput = React.useRef(null);
  const linkOrigin = React.useRef(null);
  const focusPending = React.useRef(false);
  const resultFocus = React.useRef(null), receiptButton = React.useRef(null);
  const previousPage = React.useRef(null), nextPage = React.useRef(null);
  const titleId = React.useId();
  const turnPicker = useTurnPicker();
  const [review, setReview] = React.useState(null);
  const reviewRef = React.useRef(null), keepConnection = React.useRef(null), disconnectTrigger = React.useRef(null);
  const liveSaved = React.useRef(saved), returnTo = React.useRef(null);
  liveSaved.current = saved;
  const sameSource = (a, b) => Boolean(a && b && a.scope === b.scope && a.tool === b.tool && a.directory === b.directory);
  const matchesReview = (r, c) => sameSource(r, c) && r.expectedIgnored.length === (c.ignored || []).length &&
    r.expectedIgnored.every((id, index) => id === c.ignored[index]);
  const reviewedSource = review && saved.find(c => sameSource(review, c));
  const canDisconnect = Boolean(review && !review.rejected && matchesReview(review, reviewedSource));
  const showReview = (c) => {
    const next = { scope: c.scope, tool: c.tool, directory: c.directory, expectedIgnored: [...(c.ignored || [])] };
    returnTo.current = next;
    reviewRef.current = next; setReview(next); setError(""); setNotice("");
  };
  const endReview = () => { reviewRef.current = null; setReview(null); setError(""); };
  const close = () => {
    // Initial browsing uses an existing connection. A pending readback
    // must not trap the user here, while explicit writes still own the dialog.
    if (pending.current && !firstBrowsePending.current) return;
    if (turnPicker.choice) return turnPicker.dismiss();
    if (reviewRef.current) endReview();
    else onClose(scope);
  };
  React.useLayoutEffect(() => {
    if (busy) return;
    if (review) keepConnection.current?.focus();
    else if (returnTo.current) {
      (disconnectTrigger.current || dialog.current?.querySelector("button:not(:disabled), input:not(:disabled)"))?.focus();
      returnTo.current = null;
    }
  }, [review, canDisconnect, busy]);
  // A top-layer popover uses the viewport as containing block, even with position:absolute.
  // Only the global board needs to rise above sibling host surfaces.
  const topLayer = useTopLayerPopover(mask, !paneBound);
  useDialogFocus(dialog, close);
  useBodyScrollLock(dialog);
  const connection = saved.find((c) => c.tool === tool && sourceDirectoryKey(c.directory) === sourceDirectoryKey(directory));
  const activeConnection = React.useRef(null);
  activeConnection.current = connection;
  const eligible = tasks.filter((task) => !task.archived && (scope.startsWith("ws:") ?
    task.workspaceId === scope.slice(3) : task.projectId === scope.slice(8)));
  const importDirectory = directory.trim();
  const projectName = nameOverride ?? (importDirectory.split(/[\\/]/).filter(Boolean).pop()?.slice(0, TEXT_LIMITS.projectName) || "");
  const projectLabel = projects.find((p) => scope === "project:" + p.id)?.name ||
    workspaces.find((w) => scope === "ws:" + w.id)?.title || initial.name || projectName;
  const destinations = importing ? [
    { value: "new", label: t("新建独立项目") },
    ...matchingSourceWorkspaces(importDirectory, workspaces).map(w => ({ value: "ws:" + w.id, label: w.title + " · DSH" })),
    ...projects.filter(p => !p.archived).map(p => ({ value: "project:" + p.id, label: p.displayName || p.name })),
  ] : [];
  const suggested = importing && importDirectory ? suggestedSourceScope(importDirectory, checkedTools, connections, projects, workspaces) : "";
  const suggestion = suggested ? destinations.find(d => d.value === suggested) : null;
  const chosen = destinationChoice === null ? suggestion : destinations.find(d => d.value === destinationChoice);
  const destination = chosen?.value || "";
  const selectValue = destinationChoice === null && suggestion ? "__suggested" : destination;
  const targetScope = importing ? destination : scope;
  const newTools = checkedTools.filter(item => !connections.some(c => c.scope === targetScope && c.tool === item &&
    sourceDirectoryKey(c.directory) === sourceDirectoryKey(importDirectory)));
  const allSelectedSaved = Boolean(targetScope && importDirectory && checkedTools.length && !newTools.length);
  // A tentative opt-in belongs to the exact visible destination and selected tools. A live
  // suggestion, or another window adding/removing a connection, cannot move or revive it.
  const grantKey = targetScope && importDirectory && newTools.length && (targetScope !== "new" || projectName.trim()) ?
    JSON.stringify([targetScope, targetScope === "new" ? projectName.trim() : "", sourceDirectoryKey(importDirectory),
      [...checkedTools].sort(), [...newTools].sort()]) : null;
  const autoImportNew = Boolean(grantKey && grantKey === importGrant);
  const setAutoImportNew = enabled => setImportGrant(enabled ? grantKey : null);
  React.useLayoutEffect(() => {
    if (importGrant && importGrant !== grantKey) setImportGrant(null);
  }, [grantKey, importGrant]);
  React.useLayoutEffect(() => {
    if (importing && destinationChoice && !destination) {
      // A different folder or board update made the reviewed workspace/project ineligible.
      // Even if it later returns, do not silently revive it or switch to another project.
      setDestinationChoice(""); requestId.current = null;
    }
  }, [importing, destinationChoice, destination]);
  const chooseDirectory = (value) => { setDirectory(value); setAutoImportNew(false); requestId.current = null; };
  const selectedTask = eligible.find((task) => task.id === target);
  const targetOptions = linkId && taskPickerOptions(eligible, null, targetQuery, selectedTask);
  const owners = new Map();
  for (const task of tasks) for (const ref of task.externalRefs || []) if (ref.tool === tool) owners.set(ref.nativeId, task);
  const reset = () => { livePreview.current = null; setPreview(null); setReadRequest(null); setLinkId(""); setTarget(""); setFilter("all"); setQuery(""); setSubmittedQuery(""); setAllTime(false); setNotice(""); setError(""); };
  const run = async (fn, firstBrowse = false) => {
    if (pending.current) return;
    pending.current = true; firstBrowsePending.current = firstBrowse; setBusy(true); setError(""); setNotice("");
    try { await fn(); } catch (cause) { setError(cause.message); }
    finally { pending.current = false; firstBrowsePending.current = false; setBusy(false); }
  };
  const discover = (tools, offset = 0, query = "") => run(async () => {
    const response = await command("source.directories", { tools, ...(offset ? { offset } : {}), ...(query ? { query } : {}) });
    setDirectories({ ...response.data, allowed: tools, offset, query });
  });
  const changeMode = mode => {
    reset(); setDirectories(null); setIncludeMini(false); setAutoImportNew(false);
    if (mode === "find") {
      chooseDirectory(""); setCheckedTools([]); setDestinationChoice(null); setNameOverride(null); setAutoSyncNew(false);
    }
    nextField.current = true;
    setImportMode(mode);
  };
  const folderList = directories && h(SourceFolderResults, { result: directories, busy, search: discover, onPick: d => {
    if (finding) {
      const tools = d.tools.filter(key => directories.allowed.includes(key));
      if (!tools.length) return;
      changeMode("review"); setCheckedTools(tools); setAutoSyncNew(false);
    }
    reset(); chooseDirectory(d.directory); setDirectories(null);
  } });
  const currentView = () => ({ nextFilter: filter, nextAllTime: allTime, nextQuery: submittedQuery,
    offset: preview?.offset ?? readRequest?.view?.offset ?? 0, nextScope: scope, nextTool: tool, nextDirectory: directory });
  const beginRead = (request) => {
    setHighlight(null);
    const active = dialog.current?.ownerDocument?.activeElement;
    if (active?.dataset?.skSourcePage) {
      resultFocus.current = { kind: "page", direction: active.dataset.skSourcePage, origin: active };
    } else if (resultFocus.current?.kind === "page" && active !== retryButton.current) {
      resultFocus.current = null;
    }
    if (active && (active === retryButton.current || active.closest?.(".sk-source-row, .sk-source-results nav"))) {
      focusPending.current = true;
      linkOrigin.current = null;
    }
    livePreview.current = null;
    setPreview(null); setReadRequest(request); setLinkId(""); setTarget("");
  };
  const acceptRead = (data) => {
    livePreview.current = data;
    setReadRequest(null); setPreview(data);
  };
  const loadPage = async (overrides = {}) => {
    const view = { ...currentView(), offset: 0, ...overrides };
    const { nextScope, nextTool, nextDirectory, nextFilter, nextAllTime, nextQuery, offset } = view;
    const params = { scope: nextScope, tool: nextTool, directory: nextDirectory, filter: nextFilter, allTime: nextAllTime, query: nextQuery };
    beginRead({ kind: "list", view });
    setFilter(nextFilter); setAllTime(nextAllTime); setSubmittedQuery(nextQuery); setQuery(nextQuery);
    let { data } = await command("source.list", { ...params, offset });
    // Another window (or the last action) can remove the final row on this page.
    if (offset > 0 && !data.rows.length) ({ data } = await command("source.list", { ...params, offset: 0 }));
    acceptRead(data);
    return data;
  };
  // Resolve a selection against a fresh, joinable-only list. The merged
  // preview is never an authorization to read text, link, or create a card.
  const openRecent = selected => {
    if (pending.current || !liveSaved.current.some(row => sameSource(row, selected) && !row.paused)) return;
    setCombinedScope(null);
    reset();
    setSetupOpen(false);
    setTool(selected.tool); setCheckedTools([selected.tool]); setDirectory(selected.directory);
    resultFocus.current = null; linkOrigin.current = null; focusPending.current = true;
    void run(async () => {
      const data = await loadPage({ nextScope: scope, nextTool: selected.tool,
        nextDirectory: selected.directory, nextFilter: "new", nextAllTime: false, nextQuery: "" });
      if (data.rows.some(row => row.nativeId === selected.nativeId)) {
        setHighlight(selected);
      } else setNotice(t("这条会话已变化或不在当前列表，请刷新来源再选择。"));
    });
  };
  const readPreview = async (request) => {
    const { payload, view, firstLoad } = request;
    beginRead(request);
    let result;
    try { result = await command("source.preview", payload); }
    catch (cause) {
      if (!firstLoad || !managerWanted.current) throw cause;
      setReadRequest(null); return; // A superseded preview must not obscure connection management.
    }
    if (firstLoad && managerWanted.current) {
      setReadRequest(null);
      await onChanged(); // Existing metadata can have changed; do not change tab, form choices, or focus.
      return;
    }
    const nextTool = payload.tools[0];
    setTool(nextTool); setCheckedTools([nextTool]); setScope(result.data.scope); setDirectory(result.data.directory); setDirectories(null); setSetupOpen(false);
    if (view) {
      await loadPage({ ...view, nextScope: result.data.scope, nextTool, nextDirectory: result.data.directory });
    } else {
      acceptRead(result.data); setQuery(""); setSubmittedQuery(""); setFilter("all"); setAllTime(false);
    }
    if (firstLoad && initial.link) focusPending.current = true;
    setLinkId(firstLoad && initial.link ? initial.nativeId : "");
    setTargetQuery("");
    setTarget("");
    await onChanged();
  };
  const scan = (selected = null, firstLoad = false) => run(async () => {
    const selection = setupOpen || importing ? checkedTools : [tool];
    const nextTools = selected ? [selected.tool] : selection;
    const nextTool = nextTools[0];
    const nextDirectory = selected?.directory || directory.trim();
    const dest = importing ? destination : scope;
    if (importing && (!dest || !nextDirectory || !nextTools.length || (dest === "new" && !projectName.trim()))) return;
    if (!nextTools.length || !nextDirectory) return;
    if (dest === "new" && !requestId.current) requestId.current = newCreationIntentId();
    const allKnown = nextTools.length && nextTools.every(item => connections.some(c => c.scope === dest && c.tool === item &&
      sourceDirectoryKey(c.directory) === sourceDirectoryKey(nextDirectory)));
    const existingOnly = Boolean(selected || allKnown);
    const view = currentView();
    await readPreview({ kind: "preview", firstLoad,
      view: !selected && !setupOpen && (submittedQuery || filter !== "all" || allTime || view.offset) ? view : null,
      payload: { scope: dest, tools: nextTools, directory: nextDirectory, existingOnly,
        ...(!existingOnly ? { autoRefresh: autoSyncNew, ...(supportsAutoImport && autoImportNew ? { autoImport: true } : {}) } : {}),
        ...(dest === "new" ? { name: projectName.trim(), requestId: requestId.current } : {}) } });
  }, firstLoad && Boolean(selected));
  React.useEffect(() => {
    if (preview) selectedRow.current?.scrollIntoView({ block: "nearest" });
  }, [preview, highlight]);
  React.useLayoutEffect(() => {
    if (busy || !focusPending.current) return;
    focusPending.current = false;
    const intent = resultFocus.current;
    resultFocus.current = null;
    const doc = dialog.current?.ownerDocument;
    if (intent && doc?.activeElement && doc.activeElement !== doc.body && doc.activeElement !== intent.origin) return;
    if (intent?.kind === "page" && error && retryButton.current) {
      resultFocus.current = { ...intent, origin: retryButton.current };
      retryButton.current.focus(); return;
    }
    const pager = intent?.direction === "next" ? [nextPage.current, previousPage.current] : [previousPage.current, nextPage.current];
    const result = intent?.kind === "page" ? pager.find(button => button && !button.disabled) :
      intent?.kind === "receipt" ? receiptButton.current : null;
    const linkTarget = linkId ? linkInput.current : linkOrigin.current?.querySelector("[data-sk-link-trigger]");
    const target = linkTarget?.isConnected === false ? null : linkTarget;
    (result || target || retryButton.current || (highlight && selectedRow.current) || searchInput.current)?.focus();
  }, [busy, linkId, error]);
  const switchConnection = (selected) => {
    if (!selected || selected === connection || pending.current) return;
    reset(); setTool(selected.tool); setDirectory(selected.directory); void scan(selected);
  };
  const opened = React.useRef(false);
  React.useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    if (browseFirst && !initial.tools && !initial.manage && !managerWanted.current) void scan(browseFirst, true);
  }, []);
  const apply = (row, action) => {
    const current = activeConnection.current;
    if (!current || current.scope !== scope || current.tool !== tool ||
        sourceDirectoryKey(current.directory) !== sourceDirectoryKey(directory) || !preview || preview !== livePreview.current) return;
    if (action === "unignore" && (filter !== "ignored" || !current.ignored?.includes(row.nativeId))) return;
    const origin = dialog.current?.ownerDocument.activeElement;
    return run(async () => {
      let confirmedTask;
      try {
        if (action === "unignore") {
          await command("source.restoreIgnored", { scope, tool, directory, nativeId: row.nativeId });
        } else {
          if (filter === "ignored" || !preview.token) return;
          const result = await command("source.apply", { token: preview.token, nativeId: row.nativeId, action,
            id: action === "link" ? target : undefined,
            ...(action === "link" && selectedTask?.updatedAt ? { expectedUpdatedAt: selectedTask.updatedAt } : {}) });
          if (action === "link" || action === "create") confirmedTask = result.data?.id;
        }
      } catch (cause) {
        // A stale token or changed ownership requires a new read, never a replay of a write.
        if (cause.status === 409) {
          beginRead({ kind: "list", view: currentView() });
          if (origin?.closest?.(".sk-source-row")) {
            resultFocus.current = { kind: "retry", origin }; focusPending.current = true;
          }
        }
        throw cause;
      }
      setLinkId(""); setTarget("");
      const message = action === "ignore" ? t("已忽略") : action === "unignore" ? t("已恢复") :
        action === "link" ? t("已关联到任务") : t("已加入项目看板");
      setNotice(confirmedTask ? { message, id: confirmedTask, nativeId: row.nativeId, scope, tool, directory } : message);
      if (confirmedTask && origin?.closest?.(".sk-source-row")) {
        resultFocus.current = { kind: "receipt", origin }; focusPending.current = true;
      }
      await onChanged();
      if (action === "ignore" || action === "unignore" || filter === "new") {
        await loadPage({ offset: preview.offset || 0 });
      }
    });
  };
  const confirmDisconnect = () => {
    const current = liveSaved.current.find(c => sameSource(c, review));
    if (!review || reviewRef.current !== review || review.rejected || !matchesReview(review, current)) return;
    return run(async () => {
      try {
        const { scope, tool, directory, expectedIgnored } = review;
        await command("source.disconnect", { scope, tool, directory, expectedIgnored });
      } catch (cause) {
        if (cause.code !== "revision-conflict") throw cause;
        const rejected = { ...review, rejected: true };
        reviewRef.current = rejected; setReview(rejected);
        await onChanged(); // Read only. A conflict must never replay the removal.
        return;
      }
      if (sameSource(activeConnection.current, review)) reset();
      endReview();
      setNotice(t("已断开，已关联的任务仍可查看"));
      await onChanged();
    });
  };
  const recheck = () => run(async () => {
    if (reviewRef.current !== review) return;
    const seen = liveSaved.current.find(c => sameSource(c, review));
    if (seen && !matchesReview(review, seen)) { showReview(seen); return; }
    // The write raced ahead of the last board poll, or the list changed back.
    // An unsuccessful read cannot count as reviewing the same old snapshot.
    const fresh = await onChanged();
    const next = fresh?.localSources?.find(c => sameSource(c, review));
    if (next) showReview(next);
    else setError(t("未能重新核对连接，请刷新后重试。"));
  });
  const ignored = new Set(connection?.ignored || []);
  const statusOf = (row) => ignored.has(row.nativeId) ? "ignored" : owners.has(row.nativeId) ? "linked" : "new";
  const rows = (preview?.rows || []).filter((r) => filter === "all" ? statusOf(r) !== "ignored" : statusOf(r) === filter);
  const receipt = typeof notice === "object" && connection && !setupOpen && sameSource(notice, connection) ? notice : null;
  const receiptOwner = receipt && owners.get(receipt.nativeId)?.id === receipt.id ? owners.get(receipt.nativeId) : null;
  const noticeText = receipt ? (receiptOwner ? receipt.message : busy ? "" : t("看板上暂未找到这条关联，可刷新来源核对。")) :
    (typeof notice === "string" ? notice : "");
  const selectTool = (value) => {
    const selection = checkedTools.includes(value) ? checkedTools.filter((name) => name !== value) : [...checkedTools, value];
    setNotice(""); setError(""); setDirectories(null); setCheckedTools(selection); setAutoImportNew(false);
    if (importing) requestId.current = null;
  };
  const manage = () => { setCombinedScope(null); managerWanted.current = true; setCheckedTools([]); setAutoImportNew(false); setAdding(false); setSetupOpen(true); };
  const configure = (c, op, value) => run(async () => {
    const key = { scope: c.scope, tool: c.tool, directory: c.directory };
    await command(op, { ...key, ...(op === "source.pause" ? { paused: !value } : { enabled: value }) });
    await onChanged();
  });
  const maskProps = { ref: mask, popover: !paneBound && topLayer ? "manual" : undefined, className: "sk-modal-mask sk-source-mask", "data-window-drag-exclude": "",
    onMouseDown: (event) => { if (event.target === event.currentTarget) { event.preventDefault(); close(); } } };
  const dialogProps = { className: "sk-modal sk-source-modal", role: "dialog", "aria-modal": "true", "aria-labelledby": titleId, ref: dialog };
  // The browser top layer covers all normal z-index values. Put notices
  // inside the same focus scope so keyboard users can also reach Undo.
  const section = (props, ...children) => h("section", props, ...children, notifications);
  if (turnPicker.choice) return h("div", maskProps,
    section({ ...dialogProps, className: "sk-modal sk-session-inbox sk-external-picker sk-turn-review" },
      h(TurnReview, { headingId: titleId, picker: turnPicker, projects, tasks, onRefresh: onChanged, onOpen: task => onOpen(task.id, task) })));
  if (review) return h("div", maskProps, section(dialogProps,
    h("h3", { id: titleId }, t("断开此来源连接？")),
    h("div", { className: "sk-modal-body" },
      h("strong", null, [toolNameOf(review.tool), projectLabel].filter(Boolean).join(" · ")),
      h("p", { className: "sk-note-tiny", dir: "auto", style: { overflowWrap: "anywhere" } }, review.directory),
      h("p", { role: "status" }, !reviewedSource ? t("来源连接已断开") : !canDisconnect
        ? t("此连接的忽略记录已变化，尚未断开。请重新核对。")
        : t("将清除此连接的 {0} 条忽略记录，重新接入不会恢复。已关联的任务和会话快照会保留。", [review.expectedIgnored.length])),
      reviewedSource ? h("p", { className: "sub" }, t("只想暂停？取消「启用连接」即可，已有卡片和忽略记录都会保留。")) : null,
      error ? h("p", { role: "alert", className: "sk-error-detail" }, error) : null),
    h("div", { className: "sk-modal-foot" },
      h("button", { type: "button", className: "sk-btn", ref: keepConnection, disabled: busy, onClick: close },
        reviewedSource ? t("保留连接") : t("返回连接管理")),
      canDisconnect ? h("button", { type: "button", className: "sk-btn danger", disabled: busy, onClick: confirmDisconnect }, t("确认断开连接"))
        : reviewedSource ? h("button", { type: "button", className: "sk-btn", disabled: busy, onClick: recheck }, t("重新核对忽略记录")) : null)));
  return h("div", maskProps,
    section(dialogProps,
      h("header", { className: "sk-source-heading" },
        h("span", { className: "sk-source-icon", "aria-hidden": true }, h(Icon, { name: "folder", size: 21 })),
        h("div", null, h("h3", { id: titleId }, importing ? t("从工具导入项目") : t("本地工具")),
          h("p", { className: "sub" }, importing ? t("选择近期工作的目录，再决定归入哪个项目。") : projectLabel)),
        !importing && saved.length > 0 ? h("div", { className: "sk-source-mode-tabs", role: "group", "aria-label": t("本地工具") },
          h("button", { type: "button", className: "sk-pill", "aria-pressed": !setupOpen && !combined, disabled: !connection || (busy && !firstBrowsePending.current),
            onClick: () => { setCombinedScope(null); managerWanted.current = false; setSetupOpen(false); if (!preview && connection) void scan(connection); } }, t("近期会话")),
          currentSources.length > 1 && connection && !setupOpen && h("button", { type: "button", className: "sk-pill sk-source-combined",
            "aria-pressed": combined, disabled: busy || !!linkId, onClick: () => setCombinedScope(scope) }, t("新会话汇总")),
          h("button", { type: "button", className: "sk-pill", "aria-pressed": setupOpen, disabled: busy && !firstBrowsePending.current,
            onClick: manage }, t("连接与同步（{0}）", [saved.length]))) : null),
      h("div", { className: "sk-modal-body" },
        combined && connection && !setupOpen ? h("div", { className: "sk-combined-view" },
          h("p", { className: "sub" }, t("这里汇总本项目最近 7 天可加入的会话，按时间最多列出 6 条。选择后核对原工具中的记录。")),
          h(ProjectActivity, { browse: true, scope, connections: currentSources, tasks, onSource: openRecent })) : h(React.Fragment, null,
        !importing && !setupOpen && connection ? h("div", { className: "sk-connected-strip" },
          h("div", null, saved.length > 1 && saved.length <= 4 ? h("div", { className: "sk-tools-row sk-connection-tabs", role: "group", "aria-label": t("切换来源连接") },
            saved.map((c) => {
              const title = toolNameOf(c.tool) + " · " + c.directory;
              return h("button", { type: "button", key: title, title, "aria-label": title, disabled: busy,
                "aria-pressed": c === connection, onClick: () => switchConnection(c) }, connectionLabel(c));
            })) : saved.length > 4 ? h("select", { className: "sk-select", "aria-label": t("切换来源连接"),
            disabled: busy, value: saved.indexOf(connection), onChange: (e) => switchConnection(saved[Number(e.target.value)]) },
            saved.map((c,i) => h("option", { key: i, value:i }, connectionLabel(c))))
            : h("strong", null, toolNameOf(tool)), h("details", { className: "sk-folder-path", key: directory },
              h("summary", { title: directory, "aria-label": t("查看完整文件夹路径") },
                h(Icon, { name: "folder", size: 13 }), activityFolder(connection, saved) || directory.split(/[\\/]/).filter(Boolean).pop() || directory),
              h("small", null, directory)),
            supportsAutoImport || connection.paused ? h("small", { className: "sk-note-tiny" }, sourceAutomationState(connection)) : null,
            connection.sync?.error || connection.sync?.at ? h("small", { className: connection.sync.error ? "sk-source-conn-err" : "sk-note-tiny",
              role: connection.sync.error ? "status" : undefined }, sourceSyncFeedback(connection)) : null),
          h("div", { className: "sk-inline-actions" },
            h("button", { type: "button", className: "sk-btn", disabled: busy, onClick: () => scan() }, busy ? t("处理中…") : t("刷新来源")),
            h("button", { type: "button", className: "sk-text", disabled: busy, onClick: manage }, t("管理连接")))) : null,
        setupOpen || importing || !connection ? h("div", { className: "sk-source-setup" },
        !importing && saved.length > 0 ? h("div", { className: "sk-source-conn-list", "aria-label": t("已连接的目录") },
          saved.map((c, index) => h("div", { key: c.tool + ":" + c.directory, role: "group",
            "aria-label": [projectLabel, toolNameOf(c.tool), c.directory].filter(Boolean).join(" · "),
            className: cx("sk-source-conn-card", c.paused && "is-paused") },
            h("div", { className: "sk-source-conn-main" },
              h("div", { className: "sk-source-conn-head" },
                h("strong", null, toolNameOf(c.tool)),
                h("span", { className: cx("sk-source-conn-badge", c.paused ? "is-paused" : "is-live") }, sourceAutomationState(c)),
                c.sync?.error || c.sync?.at ? h("span", { className: c.sync.error ? "sk-source-conn-err" : "sk-note-tiny" }, sourceSyncFeedback(c)) : null),
              h("small", { className: "sk-source-conn-dir", title: c.directory }, c.directory),
              c.importConflict ? h("small", { className: "sk-source-conn-err", role: "status" },
                t("多个项目为这个工具和目录开启了自动建卡。请只在一个项目保留；已关联会话仍按原设置更新。")) : null),
            h("div", { className: "sk-source-conn-controls" },
              h("label", { className: "sk-settings-check" },
                h("input", { type: "checkbox", checked: !c.paused, disabled: busy,
                  "data-sk-initial-focus": initial.manage && (managedFolder ? c === managed : index === 0) ? true : undefined,
                  onChange: (e) => configure(c, "source.pause", e.target.checked) }),
                t("启用连接")),
              h("label", { className: "sk-settings-check" },
                h("input", { type: "checkbox", checked: c.autoRefresh === true, disabled: busy || c.paused,
                  onChange: (e) => configure(c, "source.autoRefresh", e.target.checked) }),
                t("自动刷新已关联会话")),
              supportsAutoImport ? sourceImportChoice(c.autoImport === true, busy || c.paused,
                value => configure(c, "source.autoImport", value), titleId + "-rules") : null,
              h("button", { type: "button", className: "sk-btn ghost", disabled: busy, onClick: () => {
                setSetupOpen(false);
                if (c === connection) void scan(c);
                else switchConnection(c);
              } }, t("近期会话")),
              h("button", { type: "button", className: "sk-text", disabled: busy,
                ref: sameSource(returnTo.current, c) ? disconnectTrigger : undefined,
                onClick: () => { if (!pending.current) showReview(c); } }, t("断开连接")))))) : null,
        saved.length && !importing && supportsAutoImport ? h("small", { id: titleId + "-rules", className: "sk-note-tiny" }, sourceImportNote()) : null,
        saved.length && !importing && !adding ? h("div", { className: "sk-inline-actions" },
          h("button", { type: "button", className: "sk-btn", disabled: busy, onClick: () => { setCheckedTools([]); setAutoImportNew(false); setAdding(true); } },
            t("添加其他工具"))) : null,
        !saved.length || adding || importing ? h(React.Fragment, null,
        smart ? h("div", { className: "sk-smart-discovery" },
          finding ? h(React.Fragment, null,
            h("strong", null, t("查找最近用过的项目")),
            h("p", { className: "sk-note-tiny" }, t("只在本机查找近 7 天的会话。同一文件夹的工具会合并显示。")),
            h("div", { className: "sk-discovery-names" }, availableLocalTools("dsh", true).map(key =>
              h("span", { key }, toolNameOf(key)))),
            h("label", null, h("input", { type: "checkbox", disabled: busy, checked: includeMini, onChange: e => {
              setIncludeMini(e.target.checked); setDirectories(null); setError("");
            } }), t("也查找 MiniMax Code")),
            h("div", { className: "sk-inline-actions" }, ["pi", "grok"].map(id => h("label", { key: id },
              h("input", { type: "checkbox", disabled: busy, checked: extraTools.includes(id), onChange: event => {
                const add = event.target.checked;
                setExtraTools(previous => add ? [...previous, id] : previous.filter(key => key !== id));
                setDirectories(null); setError("");
              } }), t("也查找 {0}", [toolNameOf(id)])))),
            h(SourceReadNotice, { tools: extraTools }),
            includeMini && h("p", { className: "sk-note-tiny", role: "status" },
              t("只读 MiniMax Code 本机索引。共用数据目录的账号无法区分，请确认目录后连接。")),
            h("button", { type: "button", className: "sk-btn primary", disabled: busy, "data-sk-initial-focus": true,
              "data-sk-import-focus": true, onClick: () => discover([...availableLocalTools("dsh", true), ...(includeMini ? ["minimax"] : []), ...extraTools]) }, busy ? t("正在查找…") : directories ? t("重新查找") : t("查找本机项目")),
            folderList) : h(React.Fragment, null,
            h("strong", { tabIndex: -1, "data-sk-import-focus": true }, checkedTools.map(toolNameOf).join(" · ")),
            h("small", { dir: "auto" }, directory),
            h("small", null, t("确认后关联这些工具。你可以逐条选择要建卡的会话。"))),
          h("div", { className: "sk-inline-actions" },
            !finding && h("button", { type: "button", className: "sk-text", disabled: busy, onClick: () => changeMode("find") }, t("重选文件夹")),
            h("button", { type: "button", className: "sk-text", disabled: busy, onClick: () => changeMode("manual") },
              finding ? t("自选工具或输入路径") : t("修改工具和同步设置")),
            finding && h("button", { type: "button", className: "sk-text", disabled: busy,
              onClick: event => turnPicker.start(event, { key: { detached: true } }) }, t("粘贴回复建卡")))) :
        h(React.Fragment, null,
        importing && h("button", { type: "button", className: "sk-text", disabled: busy, onClick: () => changeMode("find") }, t("返回智能查找")),
        h("fieldset", { className: "sk-tool-picker", disabled: busy },
          h("legend", null, !importing && saved.length > 0 ? t("添加其他工具") : t("工具 · 可多选")),
          Object.entries(TOOL_NAMES).filter(([key]) => key !== "dsh").map(([key, name]) =>
            h("label", { key },
              h("input", { type: "checkbox", value: key, checked: checkedTools.includes(key), "data-sk-initial-focus": !saved.length && key === "codex" ? true : undefined,
                onChange: () => selectTool(key) }),
              name, ["claude", "workbuddy", "antigravity", "minimax", "pi", "grok"].includes(key) ? h("small", null, t("实验")) : null))),
        h(SourceReadNotice, { tools: checkedTools }),
        checkedTools.includes("minimax") && h("p", { className: "sk-note-tiny", role: "status" },
          t("只读 MiniMax Code 本机索引。共用数据目录的账号无法区分，请确认目录后连接。")),
        h("label", { className: "sk-field" }, t("项目目录"), h("input", { className: "sk-input", value: directory, disabled: busy,
          readOnly: scope.startsWith("ws:"), title: directory, placeholder: t("输入本机绝对路径"),
          onChange: (event) => { reset(); chooseDirectory(event.target.value); } })),
        !scope.startsWith("ws:") ? h("div", { className: "sk-directory-picker" },
          h("button", { type: "button", className: "sk-btn", disabled: busy || !checkedTools.length, onClick: () => discover(checkedTools) }, t("查找近期目录")),
          importing && h("button", { type: "button", className: "sk-text", disabled: busy,
            onClick: event => turnPicker.start(event, { key: { detached: true } }) }, t("粘贴回复建卡")),
          !checkedTools.length ? h("small", { className: "sk-note-tiny" }, importing ? t("查找目录前，请先勾选工具。粘贴回复无需勾选。") : t("请先勾选至少一个工具")) : null,
          folderList) : null),
        importing && directory.trim() ? h("div", { className: "sk-source-fields" },
          h("label", { className: "sk-field" }, t("归入项目"), h("select", { className: "sk-select", disabled: busy,
            value: selectValue, onChange: (e) => {
              setDestinationChoice(e.target.value === "__suggested" ? null : e.target.value); setAutoImportNew(false); requestId.current = null;
            } },
            !selectValue ? h("option", { value: "", disabled: true }, t("请选择归入的项目")) : null,
            suggestion ? h("option", { value: "__suggested" }, t("自动建议：{0}", [suggestion.label])) : null,
            destinations.map(d => h("option", { key: d.value, value: d.value }, d.label)))),
          destinationChoice === "" ? h("small", { className: "sk-note-tiny", role: "status" }, t("原先的归属已不可用，请重新选择项目。")) : null,
          destination === "new" ? h("label", { className: "sk-field" }, t("项目名称"), h("input", { className: "sk-input",
            disabled: busy, maxLength: TEXT_LIMITS.projectName, value: projectName, onChange: (e) => {
              setNameOverride(e.target.value); setDestinationChoice("new"); requestId.current = null;
            } })) : null) : null,
        smart ? null : allSelectedSaved ? h("p", { role: "status", className: "sk-note-tiny" }, t("这些工具已连接，将沿用保存的设置。")) : h(React.Fragment, null,
        checkedTools.length !== newTools.length ? h("p", { className: "sk-note-tiny" }, t("以下选择只用于新连接，已有设置不变。")) : null,
        h("label", { className: "sk-source-auto" },
          h("input", { type: "checkbox", checked: autoSyncNew, disabled: busy, onChange: (e) => setAutoSyncNew(e.target.checked) }),
          h("span", null, t("自动同步已关联会话（每 5 分钟）"))),
        supportsAutoImport ? h(React.Fragment, null, sourceImportChoice(autoImportNew, busy || !grantKey, setAutoImportNew, titleId + "-new"),
          h("small", { className: "sk-note-tiny", id: titleId + "-new" }, sourceImportNote())) :
          h("small", { className: "sk-note-tiny" }, t("只读查看此目录最近 7 天的会话标题与活动时间。由你选择加入看板的记录。"))),
        finding ? null : h("div", { className: "sk-inline-actions" },
          h("button", { type: "button", className: preview ? "sk-btn" : "sk-btn primary", disabled: busy || !checkedTools.length || !directory.trim() || (importing && (!destination || (destination === "new" && !projectName.trim()))), onClick: () => scan() }, busy ? t("处理中…") : importing && destination === "new" ? t("创建项目并预览") : allSelectedSaved ? t("查看本地会话") : t("连接并预览")),
          connection && !importing ? h("button", { type: "button", className: "sk-text", disabled: busy, onClick: () => setAdding(false) }, t("收起设置")) : null)) : null) : null,
        connection && !setupOpen ? h("label", { className: "sk-source-auto" },
          h("input", { type: "checkbox", checked: connection.autoRefresh === true, disabled: busy || connection.paused,
            onChange: (e) => configure(connection, "source.autoRefresh", e.target.checked) }),
          h("span", null, t("自动刷新已关联会话"), h("small", null, t("约每 5 分钟更新标题和活动时间")))) : null,
        error ? h("div", { className: "sk-inline-actions" },
          h("p", { role: "alert", className: "sk-error-detail" }, error),
          connection && !setupOpen && readRequest && (readRequest.kind === "list" || readRequest.payload.existingOnly) ?
            h("button", { ref: retryButton, type: "button", className: "sk-btn", disabled: busy,
              onClick: () => void run(() => readRequest.kind === "list" ? loadPage(readRequest.view) : readPreview(readRequest),
                readRequest.firstLoad === true && readRequest.payload?.existingOnly === true) }, t("重试读取")) : null) : null,
        noticeText ? h("div", { className: "sk-inline-actions sk-source-receipt" },
          h("span", { role: "status", className: "sub" }, noticeText),
          receiptOwner && !rows.some(row => row.nativeId === receipt.nativeId) ? h("button", { type: "button", ref: receiptButton,
            className: "sk-btn", disabled: busy, onClick: () => onOpen(receiptOwner.id) }, linkedSourceLabel(receiptOwner, scope, true)) : null) : null,
        busy && !preview && !setupOpen ? h("p", { role: "status", className: "sub" }, t("正在读取本地会话…")) : null,
        connection && !setupOpen ? h("section", { className: "sk-source-results", "aria-busy": busy, "aria-label": t("本地会话") },
          h("div", { className: "sk-source-results-head" }, h("h4", null, filter === "ignored" ? t("已忽略") : allTime ? t("全部历史") : t("近期会话"))),
          h("form", { className: "sk-source-search", onSubmit: (event) => { event.preventDefault(); void run(() => loadPage({ nextQuery: query.trim() })); } },
            h("input", { ref: searchInput, type: "search", className: "sk-input", value: query, placeholder: t("搜索标题或会话 ID"), maxLength: 160,
              "aria-label": t("搜索会话"), onChange: (e) => setQuery(e.target.value) }),
            h(OptionPills, {
              label: t("本地会话时间范围"),
              value: allTime ? "all" : "recent",
              segmented: true,
              disabled: busy || filter === "ignored",
              onChange: (value) => void run(() => loadPage({ nextAllTime: value === "all", nextQuery: query.trim() })),
              options: [{ value: "recent", label: t("最近 7 天") }, { value: "all", label: t("全部历史") }],
            }),
            h("button", { type: "submit", className: "sk-btn", disabled: busy }, t("搜索"))),
          h("div", { className: "sk-source-tabs", role: "group", "aria-label": t("会话范围") },
            [["all",t("未忽略")],["new",t("可加入")],["linked",t("已关联")],["ignored",t("已忽略")]].map(([key,label]) =>
              h("button", { key, type: "button", "aria-pressed": filter === key, disabled: busy,
                onClick: () => void run(() => loadPage({ nextFilter: key, nextQuery: query.trim() })) }, label, key === "ignored" ? ` ${ignored.size}` : ""))),
          !connection.autoImport && rows.some((row) => statusOf(row) === "new") && ["all", "new"].includes(filter) ? h("p", { className: "sub" }, t("建为待办或关联已有任务后，会话才会出现在看板。")) : null,
          preview?.indexWarning && filter === "ignored" ? h("div", { className: "sk-activity-warning" },
            h("strong", { role: "status" }, t("暂时读不到标题，仍可按会话 ID 搜索或恢复。")), h("p", null, preview.indexWarning),
            h("button", { type: "button", ref: retryButton, className: "sk-btn", disabled: busy,
              onClick: () => void run(() => loadPage(currentView())) }, t("重试读取"))) : null,
          !rows.length && preview ? h("div", { className: "sk-inline-actions" },
            h("p", { className: "sub", role: "status" }, busy ? t("正在读取会话…") :
              submittedQuery ? preview.indexWarning ? t("没有匹配的会话 ID") : t("没有匹配的会话") : t("此范围内暂无可显示的会话")),
            !busy && submittedQuery ? h("button", { type: "button", className: "sk-text",
              onClick: () => { setQuery(""); void run(() => loadPage({ nextQuery: "" })); } }, t("清除搜索")) : null,
            !busy && !allTime && filter !== "ignored" ? h("button", { type: "button", className: "sk-text",
              onClick: () => void run(() => loadPage({ nextAllTime: true })) }, t("搜索全部历史")) : null) : null,
          rows.map((row) => {
            const owner = owners.get(row.nativeId);
            const pasteOnly = tool === "grok" && preview.pasteOnly?.includes(row.nativeId);
            const extract = preview.token && !connection?.paused && (!owner || (!owner.archived && owner.status !== "done")) &&
              h("button", { type: "button", className: "sk-text", disabled: busy, onClick: e => turnPicker.start(e, {
                key: { token: preview.token, nativeId: row.nativeId }, tool, owner: owner && taskChoice(owner),
                title: row.title, at: row.at, scope, pasteOnly,
              }) }, pasteOnly || !supportsTurnRead(tool) ? t("粘贴回复提取") : owner ? t("提取进展") : t("从正文提取"));
            const chosen = sameSource(highlight, connection) && row.nativeId === highlight.nativeId;
            return h("article", { className: "sk-source-row", key: row.nativeId, tabIndex: chosen ? -1 : undefined,
              "data-chosen": chosen || undefined, ref: (highlight ? chosen : sameSource(initial, connection) && row.nativeId === initial.nativeId) ? selectedRow : null },
              h("strong", null, row.title || row.nativeId), h("small", null, row.at ? `${toolNameOf(tool)} · ${new Date(row.at).toLocaleString(displayLocale())}` : preview.indexWarning ? toolNameOf(tool) : t("本次索引中未查到会话标题")),
              filter === "ignored" ? h("button", { type: "button", className: "sk-text", disabled: busy, onClick: () => apply(row,"unignore") }, t("恢复")) :
                owner ? h("div", { className: "sk-inline-actions" },
                  h("button", { type: "button", className: "sk-text", ref: receiptOwner === owner && receipt.nativeId === row.nativeId ? receiptButton : undefined,
                  onClick: () => onOpen(owner.id) }, linkedSourceLabel(owner, scope, true)), extract) :
                !preview.token ? null : linkId === row.nativeId ? h("div", { className: "sk-source-link" },
                  eligible.length > 50 ? h("input", { ref: linkInput, className: "sk-input", type: "search", value: targetQuery,
                    "aria-label": t("搜索可关联的任务"), placeholder: t("搜索可关联的任务"), maxLength: 160,
                    disabled: busy, onChange: (e) => setTargetQuery(e.target.value) }) : null,
                  h("select", { ref: eligible.length > 50 ? undefined : linkInput, className: "sk-select", value: selectedTask?.id || "", disabled: busy,
                    "aria-label": t("选择已有任务"), onChange: (e) => setTarget(e.target.value) },
                    h("option", { value: "" }, t("选择已有任务")),
                    targetOptions.options.map((task) => h("option", { key: task.id, value: task.id },
                      [task.title, task.workspaceTitle].filter(Boolean).join(" · ")))),
                  targetOptions.empty && targetQuery ? h("small", { role: "status" }, t("没有匹配的任务")) :
                    targetOptions.more ? h("small", { role: "status" }, t("仅显示前 50 项，请缩小搜索范围")) : null,
                  h("div", { className: "sk-inline-actions" },
                    h("button", { type: "button", className: "sk-btn primary", disabled: busy || !selectedTask, onClick: () => apply(row,"link") }, t("确认关联")),
                    h("button", { type: "button", className: "sk-text", disabled: busy, onClick: () => { focusPending.current = true; setLinkId(""); } }, t("取消")))) :
                h("div", { className: "sk-inline-actions" },
                  h("button", { type: "button", className: "sk-btn", disabled: busy, onClick: () => apply(row,"create") }, t("建为待办")), extract,
                  eligible.length ? h("button", { type: "button", className: "sk-text", disabled: busy, "data-sk-link-trigger": true,
                    onClick: (event) => {
                      linkOrigin.current = event.currentTarget.closest(".sk-source-row");
                      focusPending.current = true;
                      setLinkId(row.nativeId); setTarget(""); setTargetQuery("");
                    } }, t("关联已有任务")) : null,
                  h("button", { type: "button", className: "sk-text", disabled: busy, onClick: () => apply(row,"ignore") }, t("忽略"))));
          }),
          !preview && readRequest?.view?.offset ? h("p", { className: "sk-note-tiny" }, t("第 {0} 页", [Math.floor(readRequest.view.offset / 50) + 1])) : null,
          preview?.more || preview?.offset ? h("nav", { className: "sk-inline-actions", "aria-label": t("本地会话分页") },
            h("button", { className: "sk-btn", type: "button", ref: previousPage, "data-sk-source-page": "previous", disabled: busy || !preview.offset,
              onClick: () => void run(() => loadPage({ offset: preview.offset - 50 })) }, t("上一页")),
            h("span", { className: "sk-note-tiny", "aria-live": "polite" }, t("第 {0} 页", [Math.floor((preview.offset || 0) / 50) + 1])),
            h("button", { className: "sk-btn", type: "button", ref: nextPage, "data-sk-source-page": "next", disabled: busy || !preview.more,
              onClick: () => void run(() => loadPage({ offset: (preview.offset || 0) + 50 })) }, t("下一页"))) : null) : null)),
      h("div", { className: "sk-modal-foot" }, h("button", { type: "button", className: "sk-btn", disabled: busy && !firstBrowsePending.current, onClick: close }, initial.fromSettings ? t("返回看板设置") : t("关闭")),
        !importing && connection ? h("button", { type: "button", className: "sk-btn primary", disabled: busy,
          onClick: () => onBoard(scope) }, t("打开项目看板")) : null)));
}

function ProjectsView({ standalone, onLinked, listCache, onAddTask, onPlan, onExample, onMemory, memoryInventory, searchFieldRef, pageHeading = false, onSources, onExternal, connections = [], projects, workspaces, tasks, historicalIds, signals, onOpen, onWorkspace, onInspect, inspecting, onEdit, onNew, projectSave, today, onScan, scanBusy }) {
  const [query, setQuery] = React.useState(listCache?.current?.query || "");
  const [focus, setFocus] = React.useState(listCache?.current?.focus || "all");
  const [paging, setPaging] = React.useState(listCache?.current?.paging || {});
  const pageKey = JSON.stringify([query, focus]);
  const pages = paging.key === pageKey ? paging : { key: pageKey };
  React.useLayoutEffect(() => {
    if (listCache) listCache.current = { query, focus, paging: pages };
  }, [listCache, query, focus, paging]);
  const handledSave = React.useRef(projectSave), savedCard = React.useRef(null);
  const fallbackSearch = React.useRef(null), projectSearch = searchFieldRef || fallbackSearch;
  const lastPreview = React.useRef(null);
  React.useEffect(() => {
    // The drawer normally returns to its trigger. Resolving the final issue
    // can remove that button, or the whole project from the selected filter.
    if (inspecting || !lastPreview.current) return;
    const { trigger, card, list } = lastPreview.current;
    lastPreview.current = null;
    const doc = trigger.ownerDocument;
    if (!list?.isConnected || doc.activeElement !== doc.body) return;
    const target = trigger.isConnected ? trigger : card?.isConnected ? card.querySelector(".sk-project-open") :
      list.querySelector('.sk-project-filters [aria-pressed="true"]') || projectSearch.current;
    target?.focus();
  }, [inspecting]);
  const previews = new Map();
  const livePreviews = React.useRef(null);
  React.useLayoutEffect(() => {
    livePreviews.current = previews;
    return () => { livePreviews.current = null; };
  });
  const groupHeading = pageHeading ? "h2" : "h3";
  const byWorkspace = new Map();
  const byProject = new Map();
  const add = (groups, id, task) => {
    if (!id) return;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(task);
  };
  for (const task of tasks) {
    if (task.archived) continue;
    add(byWorkspace, task.workspaceId, task);
    add(byProject, task.projectId, task);
  }
  const [auto, toggleDiscovery] = useProjectDiscovery();
  const [lookup, setLookup] = React.useState(null);
  const liveLookup = React.useRef(null);
  const [cardMenu, setCardMenu] = React.useState(null);
  const targets = [];
  function addDirectories(scope, workspace) {
    const directories = new Set(connections.filter((c) => c.scope === scope).map((c) => c.directory));
    if (workspace?.included !== false && workspace?.path) directories.add(workspace.path);
    for (const directory of directories) targets.push({ scope, directory });
  }
  for (const ws of workspaces.filter((w) => w.included !== false)) addDirectories("ws:" + ws.id, ws);
  for (const p of projects.filter((p) => !p.archived)) addDirectories("project:" + p.id, workspaces.find((w) => w.id === p.workspaceId));
  // State polling replaces arrays. Recheck only when the project directories or connections change.
  const discoveryKey = JSON.stringify([targets, connections.map(({ scope, directory, tool }) => [scope, directory, tool])]);
  React.useEffect(() => {
    let active = true;
    if (!auto || !onSources) { setLookup(null); return; }
    void (async () => {
      const grouped = new Map(), errors = new Set();
      for (let i = 0; active && i < targets.length; i += 50) {
        try {
          const { data } = await command("source.matches", { targets: targets.slice(i, i + 50) });
          for (const match of data.matches) {
            if (!grouped.has(match.scope)) grouped.set(match.scope, new Map());
            grouped.get(match.scope).set(match.directory, match);
          }
          for (const issue of data.errors) errors.add(toolNameOf(issue.tool) + " · " + issue.error);
        } catch (error) { errors.add(error.message); }
      }
      if (active) setLookup({ key: discoveryKey, errors: [...errors],
        matches: new Map([...grouped].map(([scope, folders]) => [scope, [...folders.values()]])) });
    })();
    return () => { active = false; };
  }, [auto, Boolean(onSources), discoveryKey]);
  // Never open setup with a folder/tool pair from an old project snapshot.
  const discovery = auto && onSources && lookup?.key === discoveryKey ? lookup : null;
  const lookupErrors = discovery?.errors || [];
  React.useLayoutEffect(() => {
    liveLookup.current = discovery;
    return () => { liveLookup.current = null; };
  }, [discovery]);
  function openMatch(scope, name, match) {
    if (!liveLookup.current?.matches.get(scope)?.includes(match)) return;
    onSources({ scope, name, directory: match.directory, tools: [...match.tools] });
  }
  const folderMenu = cardMenu?.kind === "folders";
  const folderChoices = folderMenu && cardMenu.discovery === discovery ? discovery?.matches.get(cardMenu.id) : null;
  React.useLayoutEffect(() => {
    if (!folderMenu || (folderChoices?.length > 1 && cardMenu.anchor.trigger.isConnected)) return;
    setCardMenu(null);
    const { trigger } = cardMenu.anchor;
    if (trigger.ownerDocument.activeElement === trigger.ownerDocument.body) {
      (trigger.isConnected ? trigger : cardMenu.fallback)?.focus({ preventScroll: true });
    }
  }, [cardMenu, folderChoices, query]);
  const describe = (project, isWorkspace = false) => {
    const group = (isWorkspace ? byWorkspace : byProject).get(project.id) || [];
    const members = group.filter((task) => !historicalIds.has(task.id));
    const historical = group.length - members.length;
    const done = group.filter((task) => task.status === "done").length;
    const snapshot = projectSnapshot(members, signals);
    return { project, isWorkspace, group, members, historical, done, snapshot,
      ...projectAgenda(project, members, snapshot, group.length, group.length - done, today) };
  };
  const card = ({ project, isWorkspace, group, members, historical, done, snapshot, deadline, nearest, riskItem, overdue }) => {
    const displayName = project.displayName || project.name;
    const progressPct = group.length > 0 ? Math.round((done / group.length) * 100) : 0;
    const waiting = snapshot.attention.length;
    const pendingMemory = !isWorkspace && !project.archived && project.memories?.length
      ? projectMemoryPending(project, group, today, memoryInventory) : 0;
    const open = (mode, activity) => (isWorkspace ? onWorkspace : onOpen)(project.id, mode, activity);
    const scope = (isWorkspace ? "ws:" : "project:") + project.id;
    const saved = connections.filter((c) => c.scope === scope);
    const connectedTools = [...new Set(saved.filter((c) => !c.paused).map((c) => toolNameOf(c.tool)))];
    const detectedList = !project.archived && discovery?.matches.get(scope);
    const single = detectedList?.length === 1 ? detectedList[0] : null;
    const detectedToolsText = single?.tools.map(toolNameOf).join(" · ");
    const aiTooltip = [
      snapshot.llm ? t("AI 研判 {0} 项", [snapshot.llm]) : "",
      snapshot.rules ? t("规则整理 {0} 项", [snapshot.rules]) : "",
      historical ? t("历史 {0}", [historical]) : "",
    ].filter(Boolean).join(" · ");
    const coreMetrics = [
      members.length ? standalone ? t("{0} 项", [members.length]) : t("近期 {0} 项", [members.length]) : group.length ? t("暂无近期任务") : t("暂无任务"),
      !project.archived && snapshot.running ? t("{0} 项运行中", [snapshot.running]) : "",
      overdue ? t("{0} 项逾期", [overdue]) : "",
    ].filter(Boolean).join(" · ");
    const nextAttention = !project.archived && (focus === "risk" ? riskItem : focus !== "soon" && snapshot.attention[0]);
    const upcoming = !nextAttention && focus !== "risk" && nearest;
    const task = upcoming || nextAttention?.task;
    const direct = Boolean(onInspect && task && (upcoming || waiting === 1 || focus === "risk"));
    const signal = upcoming ? signals.get(task.id) : nextAttention?.signal;
    const action = direct && projectTaskAction(task, signal);
    const overdueLabel = task && deadlineKind(task, today) === "overdue" && dueLabel(task, today);
    const headline = upcoming ? t("下次到期 · {0}", [upcoming.dueDate]) :
      !direct ? t("{0} 项待处理", [waiting]) : action.section ? action.label :
        signal.kind === "due" && overdueLabel ? overdueLabel : signal.label;
    const reason = overdueLabel && (direct || focus === "risk") ? overdueLabel :
      !upcoming && !(direct && signal?.kind === "issue") && signal?.label;
    const preview = task && (reason && reason !== headline && reason !== task.title ? reason + " · " + task.title : task.title);
    if (direct) previews.set(scope, { task, section: action.section, pageKey });
    const inspect = event => {
      const current = livePreviews.current?.get(scope);
      if (!current || current.pageKey !== pageKey || !sameTaskChoice(task, current.task) ||
          current.task.updatedAt !== task.updatedAt || current.section !== action.section) return;
      const trigger = event.currentTarget;
      lastPreview.current = { trigger, card: trigger.closest(".sk-project-card"), list: trigger.closest(".sk-projects") };
      onInspect(current.task, action.section);
    };
    const historyOnly = historical && !members.length;
    const projectNote = !nextAttention && !upcoming && !historyOnly && !project.dueDate && project.notes?.replace(/\s+/g, " ").trim();
    const menuItems = [
      !project.archived && { label: t("项目今日任务"), icon: "board", run: () => open("today") },
      { label: t("时间线"), icon: "clock", run: () => open("timeline") },
      { label: t("日程"), icon: "calendar", run: () => open("schedule") },
      onSources && !project.archived && {
        label: saved.length ? t("查看本地会话") : t("本地工具"),
        icon: "folder",
        run: () => {
          const ws = workspaces.find((w) => w.id === (isWorkspace ? project.id : project.workspaceId));
          onSources({ scope, directory: ws?.path || "", name: displayName });
        },
      },
      historical > 0 && { label: t("历史 {0}", [historical]), icon: "archive", run: () => open("list", "history") },
      !isWorkspace && onMemory && { label: t("项目记忆"), icon: "clock", run: () => onMemory(project.id) },
      !isWorkspace && { label: t("编辑"), icon: "edit", run: () => onEdit(project.id) },
    ];
    return h("article", {
      key: project.id,
      ref: !isWorkspace && project.id === projectSave?.id ? savedCard : undefined,
      className: cx("sk-project-card", group.length === 0 && "is-empty-project"),
      onClick: (event) => {
        if (event.target?.closest?.("button,a,input,details,.sk-quick-trigger")) return;
        open("board");
      },
    },
      h("div", { className: "sk-project-title" },
        h(Icon, { name: "folder", size: 16 }),
        h("h4", { title: displayName }, displayName),
        group.length ? h("span", {
          className: cx("sk-project-ratio", done === group.length && "is-complete"),
          title: t("全部任务 {0}/{1} 已完成", [done, group.length]),
        }, t("完成 {0}/{1}", [done, group.length])) : null),
      group.length ? h("div", { className: "sk-project-progress", "aria-hidden": true },
        h("i", { style: { width: `${progressPct}%` } })) : null,
      h("div", { className: "sk-project-body" },
        h("p", { className: "sk-project-metrics", title: aiTooltip || coreMetrics }, coreMetrics),
        projectDeadline(project, deadline, onNew && onEdit && (() => onEdit(project.id))),
        nextAttention || upcoming ? h("button", {
          type: "button", className: cx("sk-project-attention", upcoming && "sk-project-upcoming"),
          title: direct ? action.label + " · " + preview : upcoming ? t("查看项目日程 {0}", [displayName]) : preview,
          "aria-haspopup": direct ? "dialog" : undefined,
          onClick: direct ? inspect : () => open(upcoming ? "schedule" : "attention"),
        }, h(Icon, { name: upcoming ? "calendar" : "alert", size: 13 }),
          h("strong", null, headline),
          h("span", { className: "sk-project-attention-preview" }, preview),
          h(Icon, { name: "chevron", size: 12, className: "sk-project-attention-chevron" })) : null,
        historyOnly ? h("button", { type: "button", className: "sk-text sk-link-text", onClick: () => open("list", "history") },
          t("查看历史任务（{0}）", [historical])) : null,
        projectNote ? h("p", { className: "sk-project-focus is-note", title: projectNote }, projectNote) : null,
        connectedTools.length || detectedList?.length ? h("div", { className: "sk-project-tools-slot" },
          connectedTools.slice(0, 3).map((label) => h("span", { key: label, className: "sk-project-tool-tag" }, label)),
          connectedTools.length > 3 ? h("span", { className: "sk-project-tool-tag is-more", title: connectedTools.join(" · ") }, `+${connectedTools.length - 3}`) : null,
          single && onLinked ? h(ProjectMatch, {
            key: JSON.stringify([scope, single.directory, single.tools]),
            match: single, live: () => liveLookup.current?.matches.get(scope)?.includes(single),
            onChoose: () => openMatch(scope, displayName, single), onLinked,
          }) : detectedList?.length ? h("button", {
            type: "button", className: "sk-detected-pill",
            title: single ? t("可接入 {0}", [detectedToolsText]) + " · " + single.directory : t("选择工具来源目录：{0}", [displayName]),
            "aria-haspopup": single ? undefined : "menu",
            "aria-expanded": single ? undefined : Boolean(folderMenu && cardMenu.id === scope && folderChoices?.length),
            onClick: (event) => {
              if (single) { event.stopPropagation(); openMatch(scope, displayName, single); return; }
              const anchor = quickMenuAnchor(event, "button");
              setCardMenu(folderMenu && cardMenu.id === scope ? null : { kind: "folders", id: scope, name: displayName, anchor, discovery,
                fallback: anchor.trigger.closest(".sk-project-card")?.querySelector(".sk-project-foot button") });
            },
          }, "+ " + (single ? t("接入 {0}", [detectedToolsText]) : t("接入工具（{0} 个目录）", [detectedList.length]))) : null) : null),
      h("div", { className: "sk-inline-actions sk-project-foot" },
        h("button", { type: "button", className: "sk-project-open sk-text", "aria-label": t("查看项目看板 {0}", [displayName]),
          onClick: () => open("board") }, t("打开项目"), h(Icon, { name: "arrow", size: 13 })),
        !isWorkspace && !project.archived && onPlan && h("button", {
          type: "button", className: "sk-text sk-project-plan", "aria-haspopup": "dialog",
          "aria-label": t("拆分项目「{0}」", [displayName]), onClick: () => onPlan(project),
        }, h(Icon, { name: "spark", size: 13 }), t("拆分项目")),
        !isWorkspace && !project.archived && onAddTask ? h("button", {
          type: "button", className: "sk-text sk-project-add", "aria-haspopup": "dialog",
          "aria-label": t("在项目「{0}」新建任务", [displayName]), onClick: () => onAddTask(project),
        }, h(Icon, { name: "plus", size: 13 }), t("新建任务")) : null,
        h("span", { className: "sk-grow" }),
        !isWorkspace && onMemory && project.memories?.length > 0 && h("button", { type: "button",
          className: "sk-text sk-memory-count", "aria-haspopup": "dialog", onClick: () => onMemory(project.id) },
          pendingMemory ? t("{0} 条记忆待核对", [pendingMemory]) : t("记忆 {0}", [project.memories.length])),
        h(QuickMenuButton, {
          label: t("更多项目操作：{0}", [displayName]),
          expanded: !folderMenu && cardMenu?.id === scope,
          onOpen: (anchor) => setCardMenu(anchor ? { id: scope, name: displayName, anchor, items: menuItems } : null),
        })));
  };
  const term = query.trim().toLowerCase();
  const matches = (name) => !term || String(name || "").toLowerCase().includes(term);
  const filtered = focus !== "all";
  const workspacesInBoard = workspaces.filter((workspace) => workspace.included !== false);
  // Count matching scopes before the selected tab and pagination. Keep the
  // default order stable; only the focused queues prioritize the next action.
  const counts = { risk: 0, soon: 0, follow: 0 };
  const byAttention = (a, b) => compareAttentionTasks(a.task, a.signal, b.task, b.signal);
  const select = (items) => {
    for (const item of items) {
      if (item.risk) counts.risk++;
      if (item.soon) counts.soon++;
      if (item.follow) counts.follow++;
    }
    if (!filtered) return items;
    const result = items.filter(item => item[focus]);
    if (focus === "soon") result.sort((a, b) => a.soon.localeCompare(b.soon));
    if (focus === "risk") result.sort((a, b) => {
      if (a.riskSince && b.riskSince) return a.riskSince.localeCompare(b.riskSince);
      if (a.riskSince || b.riskSince) return a.riskSince ? -1 : 1;
      return a.riskItem && b.riskItem ? byAttention(a.riskItem, b.riskItem) : 0;
    });
    if (focus === "follow") result.sort((a, b) => byAttention(a.snapshot.attention[0], b.snapshot.attention[0]));
    return result;
  };
  const defaults = select(workspacesInBoard.filter(ws => matches(ws.title)).map(ws => describe({ id: ws.id, name: ws.title, displayName: ws.displayTitle }, true)));
  const custom = select(projects.filter(p => !p.archived && matches(p.name)).map(p => describe(p)));
  const archived = filtered ? [] : projects.filter(p => p.archived && matches(p.name));
  // Limit the mounted cards independently in each section. A title search
  // still sees the whole collection, including collapsed archived projects.
  const pageSize = 12;
  const grid = (key, label, rows, render = card) => {
    if (rows.length <= pageSize) return h("div", { className: "sk-project-grid" }, rows.map(render));
    const page = taskCollectionPage(rows.length, null, pages[key] || 0, pageSize);
    const jump = target => setPaging({ ...pages, [key]: target });
    return h("div", { className: "sk-project-pages" },
      taskCollectionPager(label, page, rows.length, jump, false),
      h("div", { className: "sk-project-grid" }, rows.slice(page.start, page.end).map(render)),
      h("div", { className: "sk-project-bottom", onClick: event => {
        const trigger = event.target.closest("button");
        if (!trigger) return;
        const top = event.currentTarget.parentElement.firstElementChild;
        const bottom = trigger.parentElement;
        requestAnimationFrame(() => {
          if (!top.isConnected) return;
          if (event.detail === 0) {
            // The footer can leave the viewport, especially on the last page.
            // Keep keyboard navigation at the newly visible end of the grid.
            if (document.activeElement !== document.body && !bottom.contains(document.activeElement)) return;
            const same = trigger === bottom.lastElementChild ? top.lastElementChild : top.firstElementChild;
            const target = same.disabled ? top.querySelector("button:not(:disabled)") : same;
            target?.focus({ preventScroll: true });
          }
          top.scrollIntoView({ block: "nearest" });
        });
      } }, taskCollectionPager(t("{0}底部", [label]), page, rows.length, jump, false)));
  };
  // Reveal only a locally confirmed save. Polls and cancelled edits must
  // never discard the current search or move the project list.
  React.useLayoutEffect(() => {
    if (!projectSave || projectSave === handledSave.current) return;
    const saved = projects.find(project => project.id === projectSave.id);
    // A superseded read can still show the old name under the same ID.
    if (!saved || saved.updatedAt !== projectSave.revision) return;
    if (!matches(saved.name)) { setQuery(""); return; }
    if (filtered && !custom.some(item => item.project.id === saved.id)) { setFocus("all"); return; }
    const key = saved.archived ? "archived" : "custom";
    const index = saved.archived ? archived.indexOf(saved) : custom.findIndex(item => item.project.id === saved.id);
    if (index >= 0 && Math.floor(index / pageSize) !== (pages[key] || 0)) {
      setPaging({ ...pages, [key]: Math.floor(index / pageSize) });
      return;
    }
    handledSave.current = projectSave;
    if (saved.archived) savedCard.current?.closest("details")?.setAttribute("open", "");
    savedCard.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [projectSave, projects, query, focus, paging]);
  const emptyBoard = !tasks.length && !projects.some((project) => !project.archived);
  const firstAction = emptyBoard && defaults.length && onScan ? "scan" : emptyBoard && onSources ? "import" : "new";
  return h("section", { className: "sk-collection sk-projects", "aria-label": t("项目管理") },
    h("div", { className: "sk-projects-head" },
      pageHeading ? null : h("h2", null, t("项目")),
      (workspacesInBoard.length + projects.length > 1 || query) ? h("div", { className: "sk-search-v3" },
        h(Icon, { name: "search", size: 14 }),
        h("input", { ref: projectSearch, value: query, "aria-keyshortcuts": "/", placeholder: standalone ? t("搜索项目") : t("搜索项目或工作区"), "aria-label": standalone ? t("搜索项目") : t("搜索项目或工作区"), onChange: (event) => setQuery(event.target.value) }),
        query ? h("button", { type: "button", className: "sk-search-clear", "aria-label": t("清除搜索"), onClick: () => { setQuery(""); projectSearch.current?.focus(); } }, h(Icon, { name: "close", size: 13 })) : null) : null,
      onScan ? h("button", { type: "button", className: cx("sk-btn", firstAction === "scan" && "primary"), disabled: scanBusy, onClick: onScan }, t("扫描 DSH 会话")) : null,
      onSources ? h("button", { type: "button", className: cx("sk-btn", firstAction === "import" && "primary"), onClick: () => onSources({ scope: "new" }) }, t("从工具导入项目")) : null,
      onExternal && h("button", { type: "button", className: "sk-btn", "aria-haspopup": "dialog", onClick: onExternal }, t("从其他工具建卡")),
      h("button", { type: "button", className: cx("sk-btn", firstAction === "new" && "primary"), disabled: !onNew, onClick: onNew }, t("新建项目"))),
    emptyBoard && onExample && !filtered && !term && h("button", { className: "sk-text sk-link-text sk-retro-sample", type: "button", "aria-haspopup": "dialog", onClick: onExample }, t("用示例项目体验复盘")),
    onSources ? h("label", { className: "sk-projects-guide" }, h("input", { type:"checkbox", checked:auto,
      onChange:(e) => toggleDiscovery(e.target.checked) }), " ", t("自动发现同目录工具")) : null,
    auto && onSources && lookupErrors.length ? h("details", { className:"sk-projects-guide" }, h("summary", null, t("部分工具未能检查")),
      lookupErrors.map((message) => h("p", { key:message }, message))) : null,
    filtered || workspacesInBoard.length + projects.filter(p => !p.archived).length > 1
      ? h("div", { className: "sk-project-filters", role: "group", "aria-label": t("项目筛选") },
        [
          ["all", t("全部")],
          ["risk", t("有风险"), t("项目或任务已逾期，或有任务受阻")],
          ["soon", t("即将到期"), t("今天及未来 7 天到期的项目或任务")],
          ["follow", t("待跟进"), t("近期有待处理任务")],
        ].map(([key, label, title]) => h("button", { key, type: "button", "aria-pressed": focus === key, title,
          "aria-label": label, "aria-description": key !== "all" ? t("匹配项目数 · {0}", [counts[key]]) : undefined,
          onClick: () => { setCardMenu(null); setFocus(key); } }, label,
          key !== "all" && h("span", { "aria-hidden": true }, counts[key])))) : null,
    defaults.length ? h("section", { className: "sk-project-section" }, h(groupHeading, null, t("工作区项目"), h("span", null, t("按 DSH 工作区自动生成"))),
      grid("workspaces", t("工作区项目"), defaults)) : null,
    ((!term && !filtered) || custom.length > 0) && h("section", { className: "sk-project-section" }, h(groupHeading, null, t("我的项目"), !standalone && h("span", null, t("手动创建，可跨工作区"))),
      custom.length ? grid("custom", t("我的项目"), custom)
        : h("p", { className: "sk-project-metrics" }, standalone ? t("建一个项目，把相关任务和截止日期放在一起。") : t("需要跨工作区归组时，再新建项目。"))),
    archived.length ? h("details", { className: "sk-project-archive", open: term ? true : undefined },
      h("summary", null, t("已归档项目（{0}）", [archived.length])), grid("archived", t("已归档项目"), archived, project => card(describe(project)))) : null,
    (term || filtered) && !defaults.length && !custom.length && !archived.length ? h("div", { className: "sk-empty-v3" },
      h("span", { role: "status" }, filtered ? t("没有符合当前筛选的项目") : standalone ? t("没有匹配的项目") : t("没有匹配的项目或工作区")),
      h("button", { type: "button", className: "sk-text", onClick: () => { setFocus("all"); setQuery(""); projectSearch.current?.focus(); } }, filtered ? t("清空筛选") : t("清除搜索"))) : null,
    cardMenu && (!folderMenu || folderChoices?.length > 1) ? h(QuickMenu, {
      anchor: cardMenu.anchor,
      label: t(folderMenu ? "选择工具来源目录：{0}" : "更多项目操作：{0}", [cardMenu.name]),
      items: folderMenu ? folderChoices.map((match) => ({
        id: match.directory,
        label: h("span", { className: "sk-source-match-row" },
          h("strong", null, match.tools.map(toolNameOf).join(" · ")), h("small", { dir: "auto" }, match.directory)),
        run: () => openMatch(cardMenu.id, cardMenu.name, match),
      })) : cardMenu.items,
      onClose: () => setCardMenu(null),
    }) : null);
}
