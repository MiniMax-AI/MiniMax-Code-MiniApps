// Fit the actual floating panel, not the window behind it. At most one control per action is mounted.
function FloatingLayoutTools({ anchor, setAnchor, isLarge, switchSurface }) {
  const groupRef = React.useRef(null), roomy = useRoomyPanel(groupRef, ".sk-float-panel");
  const label = t("更多悬浮看板操作");
  const resize = { id:"size", label:isLarge ? t("还原面板大小") : t("放大面板"), icon:isLarge ? "shrink" : "expand",
    run:() => updatePrefs({floatSize:isLarge ? "normal" : "large"}) };
  const locations = [
    { id:"side", label:t("停靠到会话右侧"), icon:SURFACE_ICONS.side, run:() => switchSurface("side") },
    { id:"page", label:t("打开全局看板"), icon:SURFACE_ICONS.page, run:() => switchSurface("page") },
  ];
  React.useLayoutEffect(() => { if (roomy && anchor) setAnchor(null); }, [roomy, anchor, setAnchor]);
  return h("span", { ref:groupRef, className:"sk-float-layout-tools", "data-sk-reflow":"" },
    roomy ? [...locations, resize].map(item => h("button", { key:item.id, type:"button", className:"sk-float-icon",
      "aria-label":item.label, "data-sk-tip":item.label, "data-sk-reflow-default":item === resize ? "" : undefined,
      onClick:item.run }, h(Icon, {name:item.icon, size:15})))
    : h(React.Fragment, null, h(QuickMenuButton, {label, expanded:Boolean(anchor), onOpen:setAnchor}),
      anchor && h(QuickMenu, {anchor, items:[resize, "divider", ...locations], label, onClose:() => setAnchor(null)})));
}

function FloatingPanel({ host, prefs, open, sessionStatuses }) {
  const { data, loading, error, reload, connectionExpired } = useBoardData();
  const writeBlock = boardWriteBlock(data, connectionExpired, error);
  const [category, setCategory] = React.useState("");
  const autoLanding = React.useRef(false);
  const [limit, setLimit] = React.useState(0);
  const [continuation, setContinuation] = React.useState(() => null);
  const [approvalKey, setApprovalKey] = React.useState(() => null);
  const continuationTrigger = React.useRef(null);
  const [busyId, setBusyId] = React.useState("");
  const [message, setMessage] = React.useState("");
  const busy = React.useRef(false);
  const [pulse, setPulse] = React.useState(0);
  const searchRef = React.useRef(null);
  const [query, setQuery] = React.useState("");
  const [quickTitle, setQuickTitle] = React.useState("");
  const quickComposing = React.useRef(false);
  const [menuAnchor, setMenuAnchor] = React.useState(false);
  const [panelMenuAnchor, setPanelMenuAnchor] = React.useState(null);
  const [deliveryMenu, setDeliveryMenu] = React.useState(null);
  const [quickAddBusy, setQuickAddBusy] = React.useState(false);
  const createIntent = React.useRef(null);
  const notice = useStore(floatNoticeStore);
  const setNotice = floatNoticeStore.set;
  const [dragPosition, setDragPosition] = React.useState(() => null);
  const drag = React.useRef(null);
  const suppressClick = React.useRef(false);
  const previousAcceptance = React.useRef(null);
  const root = React.useRef(null);
  const heading = React.useRef(null);
  const trigger = React.useRef(null);
  const wasOpen = React.useRef(false);
  const titleId = React.useId();
  const panelId = React.useId();
  const activePanel = useActivePanel(host);
  const dialogs = useStore(dialogCountStore);
  const sideBoards = useStore(sideCountStore);
  const now = useBoardTime(data?.tasks, 60_000);
  useNativeArchiveWatch(host, open);
  const tasks = React.useMemo(() => {
    const names = new Map(labeledProjects(data?.projects || []).map(project => [project.id, project.displayName || project.name]));
    return (data?.tasks || []).map((task) => names.has(task.projectId) ? { ...task, projectName: names.get(task.projectId) } : task);
  }, [data?.tasks, data?.projects]);
  const hidden = useStore(floatingHiddenTags);
  const hiddenTags = React.useMemo(() => new Set(hidden), [hidden]);
  const summary = React.useMemo(() => floatingSummary(tasks, sessionStatuses, data?.settings?.initialDays, now, hiddenTags),
    [tasks, sessionStatuses, data?.settings?.initialDays, now, hiddenTags]);
  const liveApprovals = React.useMemo(() => collectLiveApprovals(tasks, sessionStatuses, host), [tasks, sessionStatuses, host]);
  // 当前打开的会话：它自己的待审批卡先收起，切到别的会话再露出来。
  const [currentSessionId, setCurrentSessionId] = React.useState(() => host.currentSession?.() || "");
  React.useEffect(() => {
    const visible = () => typeof document === "undefined" || !document.hidden;
    let timer = null, observed = false;
    const sync = () => {
      if (!visible()) return;
      const id = host.currentSession?.() || "";
      setCurrentSessionId((previous) => (previous === id ? previous : id));
    };
    const retime = () => {
      if (timer !== null) { clearInterval(timer); timer = null; }
      if (!observed && visible() && typeof host.currentSession === "function") timer = setInterval(sync, 2000);
    };
    const visibility = () => { sync(); retime(); };
    const unsubscribe = host.watchCurrentSession?.(sync, (available) => {
      observed = available === true;
      retime();
    });
    visibility();
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", visibility);
    if (typeof window !== "undefined") window.addEventListener("focus", sync);
    return () => {
      unsubscribe?.();
      if (timer !== null) clearInterval(timer);
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", visibility);
      if (typeof window !== "undefined") window.removeEventListener("focus", sync);
    };
  }, [host]);
  const titleOf = (row) => host.sessionTitle?.(row.sessionId) || row.task.title;
  const floatingApprovals = React.useMemo(
    () => liveApprovals.actionable.filter((item) => !currentSessionId || item.id !== currentSessionId),
    [liveApprovals.actionable, currentSessionId],
  );
  const unlinkedApprovals = React.useMemo(
    () => liveApprovals.actionable.filter((item) => !item.taskId && !item.archivedTask),
    [liveApprovals.actionable],
  );
  React.useEffect(() => {
    if (approvalKey !== null && !liveApprovals.actionable.length) setApprovalKey(null);
  }, [approvalKey, liveApprovals.actionable.length]);
  const allReviews = React.useMemo(() => floatingReview(tasks, sessionStatuses, now, "", hiddenTags)
    .map((row) => ({ ...row, title: titleOf(row) })), [tasks, sessionStatuses, now, host, hiddenTags]);
  const reviews = React.useMemo(() => currentSessionId
    ? allReviews.filter(row => row.sessionId !== currentSessionId) : allReviews, [allReviews, currentSessionId]);
  // 当前会话的卡先收起，但它还需要一个「点完成」的入口：留一颗悬浮对号。
  const activeReview = currentSessionId
    ? allReviews.find((row) => row.sessionId === currentSessionId) || null
    : null;
  const [stripExpanded, setStripExpanded] = React.useState(false);
  React.useEffect(() => {
    if (!reviews.length) setStripExpanded(false);
  }, [reviews.length]);
  const metrics = prefs.floatSummaries.map((id) => ({ id, label: FLOAT_SUMMARIES[id], count: summary[id].length }));
  const tabs = Object.entries(FLOAT_TABS).map(([id, label]) => ({
    id,
    label,
    count: summary[id].length + (id === "attention" ? unlinkedApprovals.length : 0),
  }));
  React.useEffect(() => {
    if (!data) return;
    const pending = prefs.floatSummaries.includes("acceptance") ? summary.acceptance.map(({ task }) => task.id) : [];
    const current = new Set([...pending, ...reviews.map(({ task }) => task.id)]);
    const previous = previousAcceptance.current;
    if (previous && [...current].some((id) => !previous.has(id))) setPulse((value) => value + 1);
    previousAcceptance.current = current;
  }, [data, prefs.floatSummaries, summary.acceptance, reviews]);
  React.useEffect(() => {
    if (open) return;
    setLimit(0);
    setContinuation(null);
    setQuery("");
  }, [open]);
  // 全局看板显示时不保留悬浮面板：三种形态只显示一种。
  const onBoardPage = activePanel === PANEL_ID;
  React.useEffect(() => {
    if (onBoardPage && open) setFloatingOpen(false);
  }, [onBoardPage, open]);
  React.useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(null), 8000);
    return () => clearTimeout(timer);
  }, [notice]);
  React.useEffect(() => {
    if (!message) return undefined;
    const timer = setTimeout(() => setMessage(""), 6000);
    return () => clearTimeout(timer);
  }, [message]);
  const needsReply = unlinkedApprovals.length > 0 || summary.attention.some(({ signal }) => signal.rank === 0);
  const preferred = needsReply ? "attention" : tabs.find(({ count }) => count > 0)?.id || "recent";
  const selected = Object.hasOwn(FLOAT_TABS, category) ? category : preferred;
  // Pick a surface once per opening, after data arrives. Live updates never move
  // the user's reading position; an explicit tab choice also survives reopening.
  React.useLayoutEffect(() => {
    if (open && !category && data && !loading) {
      autoLanding.current = true;
      setCategory(preferred);
    } else if (!open && autoLanding.current) {
      autoLanding.current = false;
      setCategory("");
    }
  }, [open, category, data, loading, preferred]);
  const selectCategory = id => { autoLanding.current = false; setCategory(id); setLimit(0); setDeliveryMenu(null); };
  const continueSource = continuation && continuationSource(continuation.task, data?.tasks?.find((task) => task.id === continuation.task.id));
  React.useLayoutEffect(() => {
    if (continuation && !continuationTrigger.current?.isConnected) continuationTrigger.current = heading.current || trigger.current;
  }, [continuation, continueSource?.unavailable]);
  const visibleMetrics = metrics.filter(({ count }) => count > 0);
  const showPanel = open && !onBoardPage;
  const approvalModalOpen = approvalKey !== null && liveApprovals.actionable.length > 0;
  // 全局或右侧看板正在显示时入口让位：同一时刻只出现一种看板形态。
  const showTrigger = !showPanel && !onBoardPage && sideBoards === 0 && prefs.floatEnabled &&
    (!prefs.floatHideEmpty || visibleMetrics.length > 0 || reviews.length > 0 || floatingApprovals.length > 0 || Boolean(activeReview) ||
      Boolean(message) || Boolean(error));
  const showRoot = showPanel || showTrigger || approvalModalOpen || Boolean(notice);
  const topLayer = useTopLayerPopover(root, showRoot);
  React.useLayoutEffect(() => {
    if (!showPanel) {
      setPanelMenuAnchor(null);
      setDeliveryMenu(null);
      // 面板收起后把焦点还给重新出现的悬浮入口。
      if (wasOpen.current && root.current && (!document.activeElement || document.activeElement === document.body)) {
        trigger.current?.focus({ preventScroll: true });
      }
      wasOpen.current = false;
      return undefined;
    }
    // 只在展开的那一刻把焦点移到标题；固定状态变化引起的重新订阅不抢焦点。
    if (!wasOpen.current) heading.current?.focus({ preventScroll: true });
    wasOpen.current = true;
    const closeOutside = (event) => {
      if (prefs.floatPinned || root.current?.contains(event.target)) return;
      if (event.target?.closest?.(".sk-overlay-host,.sk-quick-menu")) return;
      setFloatingOpen(false);
    };
    const closeOnEscape = (event) => {
      if (isComposingKey(event)) return;
      if (event.target?.closest?.(".sk-continue-modal,.sk-approval-modal,.sk-quick-menu")) return;
      if (event.key === "Escape" && !event.defaultPrevented && root.current?.contains(document.activeElement)) {
        event.preventDefault();
        event.stopPropagation();
        setFloatingOpen(false);
      }
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeOnEscape, true);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeOnEscape, true);
    };
  }, [showPanel, prefs.floatPinned]);
  const accept = async (task, acknowledge = false) => {
    if (busy.current || (acknowledge ? !task.review || !canAcceptReview(task)
      : !canAcceptTask(task) || isAccepted(task) || unfinishedSubtasks(task) || deliveryActions(task).length)) return;
    busy.current = true;
    heading.current?.focus({ preventScroll: true });
    setBusyId(task.id);
    setMessage("");
    try {
      const receipt = { id: task.id, expectedUpdatedAt: task.updatedAt };
      if (acknowledge) await command("task.acknowledgeReview", { ...receipt,
        sessionId: task.review.sessionId, seq: task.review.seq, at: task.review.at });
      else await submitAcceptance(task, receipt);
      await reload(true);
      setMessage(acknowledge ? t("已标记本轮已查看「{0}」", [task.title]) : t("已验收「{0}」", [task.title]));
    } catch (cause) {
      setMessage(cause.message);
      if (cause.status === 409) await reload(true);
    } finally {
      busy.current = false;
      setBusyId("");
    }
  };
  const navigate = (action, ...args) => {
    if (action?.(...args)) { setFloatingOpen(false); return true; }
    setMessage(t("当前环境无法打开该入口。"));
    return false;
  };
  // Ordinary Open never changes native archive state. A review signal by itself is not a card link.
  const openFloatingSource = async (id, sourceTask) => {
    if (archiveSessionState(host, id) === "archived") {
      const owner = sourceTask?.id && tasks.find(task => task.id === sourceTask.id && task.createdAt === sourceTask.createdAt);
      const opened = owner && reviewedNativeLink(owner, id) && host.openTask?.(owner.id);
      setNotice({ text: opened
        ? t("来源会话已在 DSH 归档，可在这张卡的会话区核对并恢复。")
        : t("DSH 会话已归档，请在 DSH 中核对。") });
      return Boolean(opened);
    }
    const origin = root.current, panel = origin?.querySelector(".sk-float-panel");
    const opened = await host.openSession?.(id);
    if (opened === null || root.current !== origin || origin?.querySelector(".sk-float-panel") !== panel) return null;
    if (!opened) { setMessage(t("当前无法打开会话")); return false; }
    setFloatingOpen(false);
    // An accepted request is not proof of a mounted session. Keep review pins until DSH selects it.
    if (host.currentSession?.() === id) setCurrentSessionId(id);
    return true;
  };
  // remember=true 时把所选形态记为会话页头的默认形态；点悬浮入口本身不改默认值。
  const switchSurface = async (surface, remember = true) => {
    const session = host.currentSession?.();
    const opened = await host.openSurface?.(surface, session);
    if (opened) {
      if (remember) updatePrefs({ surface });
    } else if (opened !== null) {
      setNotice({ text: surface === "side" ? t("无法打开右侧看板。请先打开一个会话，再重试。") : t("当前环境无法打开此看板形态。") });
    }
  };
  const openChat = () => host.openChat?.({ sessionId: host.currentSession?.() });
  const quickAdd = async (event) => {
    event.preventDefault();
    const title = quickTitle.trim();
    if (quickComposing.current || writeBlock || !title || busy.current) return;
    busy.current = true;
    setQuickAddBusy(true);
    setMessage("");
    try {
      const { data: task } = await createManualCard(createIntent, quickCapturePayload(title, data?.tasks || [], host.currentSession?.()), data);
      setQuickTitle((current) => current.trim() === title ? "" : current);
      setQuery("");
      selectCategory("recent");
      const workspace = data?.workspaces?.find(row => row.id === task.workspaceId);
      const destination = task.projectName || workspace?.title || STATUS_META.backlog.label;
      setNotice({ text: t("已添加到「{0}」", [destination]),
        receipt: { id: task.id, createdAt: task.createdAt } });
      // A read failure cannot undo an acknowledged write. The panel owns read errors.
      void reload(true).catch(() => {});
    } catch (cause) {
      setMessage(t("保存失败：{0}", [cause.message]));
    } finally {
      busy.current = false;
      setQuickAddBusy(false);
    }
  };
  const hideEntry = () => {
    setFloatingOpen(false);
    updatePrefs({ floatEnabled: false });
    setNotice({ text: t("已隐藏悬浮入口。可在会话页头的看板菜单或「看板设置 → 提醒与外观」重新显示。"), undo: () => updatePrefs({ floatEnabled: true }) });
  };
  const entryMenu = [
    { label: t("展开悬浮看板"), icon: SURFACE_ICONS.float, run: () => switchSurface("float", false) },
    { label: t("打开右侧看板"), icon: SURFACE_ICONS.side, run: () => switchSurface("side") },
    { label: t("打开全局看板"), icon: SURFACE_ICONS.page, run: () => switchSurface("page") },
    "divider",
    { label: t("快聊"), icon: "chat", run: openChat },
    "divider",
    { label: prefs.floatPosition === "left" ? t("移到右侧") : t("移到左侧"), icon: prefs.floatPosition === "left" ? "arrow" : "sideLeft",
      run: () => updatePrefs({ floatPosition: prefs.floatPosition === "left" ? "right" : "left" }) },
    prefs.floatOffset > 0 && { label: t("回到底部"), icon: "chevronDown", run: () => updatePrefs({ floatOffset: 0 }) },
    { label: t("隐藏悬浮入口"), icon: "eyeOff", run: hideEntry },
  ];
  // 拖动悬浮入口：竖直方向调整高度，越过屏幕中线则换边；位移很小时仍视为点击。
  const dragHandlers = {
    onPointerDown: (event) => {
      if (event.button !== 0) return;
      drag.current = { x: event.clientX, y: event.clientY, offset: prefs.floatOffset, moved: false };
      // 立即捕获指针：快速拖动时指针会先离开按钮，后续移动仍要交给它处理。
      event.currentTarget.setPointerCapture?.(event.pointerId);
    },
    onPointerMove: (event) => {
      const state = drag.current;
      if (!state) return;
      if (!state.moved && Math.hypot(event.clientX - state.x, event.clientY - state.y) < 6) return;
      state.moved = true;
      const height = event.currentTarget.offsetHeight || 44;
      const offset = Math.round(Math.max(0, Math.min(window.innerHeight - height - 28, state.offset - (event.clientY - state.y))));
      state.next = { offset, side: event.clientX < window.innerWidth / 2 ? "left" : "right" };
      setDragPosition(state.next);
    },
    onPointerUp: () => {
      const state = drag.current;
      drag.current = null;
      if (!state?.moved) return;
      suppressClick.current = true;
      if (state.next) updatePrefs({ floatOffset: state.next.offset, floatPosition: state.next.side });
      setDragPosition(null);
    },
    onPointerCancel: () => {
      drag.current = null;
      setDragPosition(null);
    },
  };
  if (!showRoot) return null;
  const reviewCount = reviews.length;
  const liveApprovalCount = floatingApprovals.length;
  const counts = [liveApprovalCount ? t("待审批权限 {0}", [liveApprovalCount]) : "",
    reviewCount ? t("待查看 {0}", [reviewCount]) : "",
    ...metrics.map(({ label, count }) => `${label} ${count}`)].filter(Boolean).join(listSeparator());
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matchesTask = ({ task }) => {
    const text = [task.title, task.workspaceTitle, task.projectName, ...(task.tags || [])].filter(Boolean).join(" ").toLowerCase();
    return terms.every(term => text.includes(term));
  };
  const rows = terms.length ? summary[selected].filter(matchesTask) : summary[selected];
  const visibleUnlinkedApprovals = selected === "attention"
    ? unlinkedApprovals.filter((item) => !terms.length ||
        terms.every((term) => [item.title, item.toolName, item.subject?.name, item.headline, item.label].filter(Boolean).join(" ").toLowerCase().includes(term)))
    : [];
  const recentMatches = terms.length && selected !== "recent" && !rows.length && !visibleUnlinkedApprovals.length
    ? summary.recent.reduce((count, row) => count + Number(matchesTask(row)), 0) : 0;
  const visibleLimit = limit || (selected === "running" ? 3 : FLOAT_PAGE_SIZE);
  const side = dragPosition?.side || prefs.floatPosition;
  const offset = dragPosition?.offset ?? prefs.floatOffset;
  const badge = liveApprovalCount || reviewCount || (visibleMetrics[0] || metrics[0]).count;
  const deliveryMenuLabel = t("更多交付操作");
  const isLarge = prefs.floatSize === "large";
  const iconButton = (icon, label, onClick, extra) => h("button", { type: "button", className: "sk-float-icon", "data-sk-tip": label, "aria-label": label, onClick, ...extra },
    h(Icon, { name: icon, size: 15 }));
  const noticeNode = notice ? h("div", { className: "sk-float-notice", "data-window-drag-exclude": "", role: "status" }, h("span", null, notice.text),
    notice.receipt ? h("button", { type: "button", className: "sk-text", onClick: () => {
      if (navigate(host.openTask, notice.receipt.id, null, notice.receipt)) setNotice(null);
    } }, t("打开任务")) : null,
    notice.undo ? h("button", { type: "button", className: "sk-text", onClick: () => { notice.undo(); setNotice(null); } }, t("撤销")) : null,
    h("button", { type: "button", className: "sk-text", "aria-label": t("关闭提示"), onClick: () => setNotice(null) }, t("知道了"))) : null;
  const panel = showPanel ? h("section", { id: panelId, className: cx("sk-float-panel", "is-" + prefs.floatSize),
    "data-window-drag-exclude": "", role: "dialog", "aria-modal": "false", "aria-labelledby": titleId, inert: inertProp(Boolean(continueSource || approvalModalOpen)) },
    h("header", null,
      h("h2", { ref: heading, tabIndex: -1, id: titleId }, t("任务看板")),
      h("span", { className: "sk-float-tools" },
        h("button", { type: "button", className: "sk-float-icon sk-float-chat", "data-sk-tip": t("快聊"), onClick: openChat },
          h(Icon, { name: "chat", size: 15 }), t("快聊")),
        iconButton("pin", prefs.floatPinned ? t("取消固定（点击面板外会收起）") : t("固定面板（点击面板外不收起）"),
          () => updatePrefs({ floatPinned: !prefs.floatPinned }), { "aria-pressed": prefs.floatPinned }),
        h(FloatingLayoutTools, {anchor:panelMenuAnchor, setAnchor:setPanelMenuAnchor, isLarge, switchSurface}),
        iconButton("close", t("收起悬浮看板"), () => setFloatingOpen(false)))),
    h("div", { className: "sk-float-metrics", role: "group", "aria-label": t("任务类别") },
      tabs.map(({ id, label, count }) => h("button", { key: id, type: "button", className: "sk-btn", "aria-pressed": selected === id,
        onClick: () => selectCategory(id) }, label, " ", h("b", null, count))),
      h("label", { className: "sk-float-search" }, h(Icon, { name: "search", size: 13 }),
        h("input", { ref: searchRef, type: "search", value: query, placeholder: t("筛选当前类别"), "aria-label": t("筛选当前类别的任务"),
          onChange: (event) => { setQuery(event.target.value); setLimit(0); setDeliveryMenu(null); } }))),
    h("div", { className: "sk-float-content" },
      error ? h("p", { role: "alert" }, t("连接异常。"), h("button", { type: "button", className: "sk-text", onClick: () => reload(false) }, t("重试"))) : null,
      selected === "attention" && visibleUnlinkedApprovals.length > 0
        ? h("div", { className: "sk-float-approvals" },
            h("div", { className: "sk-float-approvals-head" }, t("活跃会话待审批（{0}）", [visibleUnlinkedApprovals.length])),
            renderPendingInteractions(visibleUnlinkedApprovals, {
              openSession: (id) => openFloatingSource(id),
              pushToast: (text) => setMessage(text),
              compact: true,
            }))
        : null,
      !rows.length && !visibleUnlinkedApprovals.length ? h("div", { className: "sk-float-empty" },
        h("p", { role: "status" }, loading ? t("正在加载任务…") : terms.length ? t("当前类别没有匹配项。") :
          selected === "recent" ? t("近期还没有任务。在下方随手记一条，或到会话里开始工作。") : t("暂无{0}任务。", [FLOAT_TABS[selected]])),
        !loading && terms.length > 0 ? h("div", { className: "sk-inline-actions" },
          recentMatches > 0 ? h("button", { type: "button", className: "sk-btn", onClick: () => {
            selectCategory("recent"); searchRef.current?.focus();
          } }, t("在「最近」查看匹配项（{0}）", [recentMatches])) : null,
          h("button", { type: "button", className: "sk-text", onClick: () => {
            setQuery(""); setLimit(0); searchRef.current?.focus();
          } }, t("清除搜索"))) : null) : null,
      rows.slice(0, visibleLimit).map(({ task, signal, artifact }) => {
        const mainSession = task.primarySessionId || sessionContextOf(task).sessionId;
        const pending = task.pendingSessions || [];
        const ready = awaitsAcceptance(task, signal, artifact);
        const version = !pending.length && signal?.versions?.[0];
        const deliverable = artifact?.kind === "deliverable" ? artifact : ready
          ? artifactsOf(task).filter((item) => item.kind === "deliverable" && item.missing).sort((a, b) => b.time - a.time)[0]
          : null;
        const source = selected === "running" ? task.runningSessionIds?.[0] || mainSession :
          signal?.sessionId || deliverable?.sessionId || artifact?.sessionId || mainSession;
        const artifactSession = deliverable?.sessionId || mainSession;
        const canPreview = ready && deliverable?.path && !deliverable.missing && artifactSession &&
          archiveSessionState(host, artifactSession) !== "archived" && host.canOpenResource?.();
        const remaining = ready ? unfinishedSubtasks(task) : 0;
        const sourceVisible = source && (selected === "running" || !pending.length);
        const menu = ready && deliveryMenu?.id === task.id && deliveryMenu.anchor.trigger.isConnected ? deliveryMenu.anchor : null;
        const draft = (trigger) => {
          continuationTrigger.current = trigger;
          setMessage("");
          setContinuation({ task, sessionId: deliverable?.sessionId || mainSession, purpose: ready ? "verify" : status === "blocked" ? "unblock" : "continue" });
        };
        const at = ready ? acceptanceEvidenceAt({ task, artifact: deliverable }) : 0;
        const status = statusOf(task);
        const sessionState = sessionLiveState(task, host);
        const running = taskRunningLabel(task);
        const progressLabel = taskProgressLabel(task);
        // One linked session may be waiting while others are still running.
        // Keep the running count even when the badge prioritizes the request.
        const detail = selected === "running" ? [running]
          : selected === "recent" ? [STATUS_META[status].label, running || signal?.label, progressLabel === t("进度未知") ? "" : progressLabel, relTime(taskActivityAt(task))]
          : [signal?.label, version ? deliveryActionText(version) : deliverable?.name || signal?.text, at ? relTime(at) : ""];
        return h("article", { key: task.id, className: "sk-float-row" },
          h("div", { className: "sk-float-row-head" },
            h("span", { className: cx("sk-dot", "is-" + status), title: STATUS_META[status].label }),
            h("button", { type: "button", className: "sk-text sk-float-task", title: t("查看任务详情（⌘/Alt + 点击打开主会话）"), onClick: (event) =>
              mainSession && (event.metaKey || event.altKey) ? openFloatingSource(mainSession, task) : navigate(host.openTask, task.id) }, task.title),
            SessionStateBadge({ state: sessionState })),
          h("p", null, [taskScopeLabel(task), ...detail].filter(Boolean).join(" · ")),
          ready && task.acceptanceCriteria ? h("p", { className: "sk-float-criteria", title: task.acceptanceCriteria }, t("验收条件 · "), task.acceptanceCriteria) : null,
          h("div", { className: "sk-inline-actions" },
            version ? h("button", { type: "button", className: "sk-btn primary", title: deliveryActionText(version),
              onClick: () => navigate(host.openTask, task.id, "versions") }, deliveryActionLabel(version)) : null,
            canPreview
              ? h("button", { type: "button", className: cx("sk-btn", !remaining && "primary"), onClick: async () => {
                  if (await host.openResource(artifactSession, artifactHostPath(deliverable))) setFloatingOpen(false);
                  else setMessage(t("无法预览交付物，请打开来源会话。"));
                } }, t("查看交付物")) : null,
            sourceVisible && !canPreview ? h("button", { type: "button", className: cx("sk-btn", ready && !remaining && "primary"),
              onClick: () => openFloatingSource(source, task) },
              selected === "running" ? t("打开运行会话") : selected === "recent" ? t("打开会话") : t("打开来源")) : null,
            !ready && selected === "recent" && status !== "done" && !pending.length
              ? h("button", { type: "button", className: "sk-btn ghost", disabled: Boolean(busyId || error),
                  onClick: (event) => draft(event.currentTarget) }, t("继续")) : null,
            ready ? (remaining
              ? h("button", { type: "button", className: "sk-btn primary", onClick: () =>
                  navigate(host.openTask, task.id, "remaining") }, t("查看剩余 {0} 项子任务", [remaining]))
              : h("button", { type: "button", className: cx("sk-btn", !canPreview && !sourceVisible && "primary"),
                  disabled: Boolean(busyId || error), onClick: () => accept(task) }, busyId === task.id ? t("正在验收…") : acceptanceActionLabel(task))) : null,
            ready ? h(QuickMenuButton, { label: deliveryMenuLabel, expanded: Boolean(menu),
              onOpen: (anchor) => setDeliveryMenu(anchor ? { id: task.id, anchor } : null) }) : null,
            menu ? h(QuickMenu, { anchor: menu, label: deliveryMenuLabel, onClose: () => setDeliveryMenu(null), items: [
              canPreview && sourceVisible && { label: t("打开来源"), icon: "link", run: () => openFloatingSource(source, task) },
              { label: t("起草检查清单"), icon: "spark", disabled: Boolean(busyId || error), run: () => draft(menu.trigger) },
            ] }) : null),
          renderPendingInteractions(pending, {
            openSession: (id) => openFloatingSource(id, task),
            pushToast: (text) => setMessage(text),
            compact: true,
          }));
      }),
      rows.length > visibleLimit ? h("button", { type: "button", className: "sk-btn sk-float-more",
        onClick: () => setLimit(selected === "running" ? rows.length : visibleLimit + FLOAT_PAGE_SIZE) },
        selected === "running" ? t("查看全部 {0} 项", [rows.length]) : t("显示更多（还有 {0} 项）", [rows.length - visibleLimit])) : null),
    h("form", { className: "sk-float-add", onSubmit: quickAdd },
      h(Icon, { name: "plus", size: 14 }),
      h("input", { value: quickTitle, maxLength: 120, readOnly: quickAddBusy, placeholder: t("新建待办，回车保存"), "aria-label": t("随手记一条待办任务"),
        onCompositionStart: () => { quickComposing.current = true; },
        onCompositionEnd: () => { quickComposing.current = false; },
        onBlur: () => { quickComposing.current = false; },
        onKeyDown: event => {
          if (event.key === "Enter" && (isComposingKey(event) || event.repeat)) event.preventDefault();
        },
        onChange: (event) => setQuickTitle(event.target.value) }),
      quickTitle.trim() ? h("button", { type: "submit", className: "sk-btn", disabled: !!writeBlock || quickAddBusy }, quickAddBusy ? t("处理中…") : t("建待办")) : null),
    data && writeBlock ? h(WriteNotice, { reason: writeBlock, retry: !connectionExpired && (() => reload(true)) }) : null,
    noticeNode,
    message ? h("footer", null, h("span", { role: "status" }, message)) : h("span", { className: "sk-sr-only", role: "status" })) : null;
  const approvalStrip = showTrigger && dialogs === 0 && floatingApprovals.length
    ? h(ApprovalStrip, {
        items: floatingApprovals,
        onApprove: (key) => setApprovalKey(key),
      })
    : null;
  const strip = showTrigger && dialogs === 0 && reviews.length
    ? h(ReviewStrip, {
        rows: reviews, busyId, error: Boolean(error), expanded: stripExpanded, message,
        onOpen: (row) => openFloatingSource(row.sessionId, row.task),
        onAccept: (task) => accept(task, true),
        onExpand: () => setStripExpanded((value) => !value),
      })
    : null;
  const entry = showTrigger ? h("button", { ref: trigger, type: "button",
    className: cx("sk-float-trigger", "is-" + prefs.floatStyle, dragPosition && "is-dragging", dialogs > 0 && "is-behind"),
    "data-window-drag-exclude": "",
    title: t("任务看板 · {0}\n点击展开 · 拖动调整位置 · 右键更多", [counts]), "aria-label": t("任务看板，{0}", [counts]), "aria-haspopup": "dialog", "aria-expanded": false,
    ...dragHandlers,
    ...quickMenuHandlers(setMenuAnchor, (event) => event.currentTarget),
    onClick: () => {
      if (suppressClick.current) {
        suppressClick.current = false;
        return;
      }
      switchSurface("float", false);
    } },
    h("span", { key: pulse, className: cx("sk-float-mark", pulse > 0 && "is-new") }, h(Icon, { name: "board", size: 18 })),
    prefs.floatStyle === "badge"
      ? [badge > 0 ? h("span", { key: "count", className: cx("sk-float-count", liveApprovalCount > 0 && "is-approval") }, badge > 99 ? "99+" : badge) : null,
          summary.running.length ? h("span", { key: "run", className: "sk-float-live", title: t("{0} 个任务运行中", [summary.running.length]) }) : null]
      : prefs.floatStyle === "pill"
        ? h("span", null, [liveApprovalCount ? t("待审批权限 {0}", [liveApprovalCount]) : "",
            reviewCount ? t("待查看 {0}", [reviewCount]) : "",
            ...visibleMetrics.map(({ label, count }) => `${label} ${count}`)].filter(Boolean).join(" · ") || t("任务看板"))
        : [liveApprovalCount ? h("span", { key: "approval" }, t("待审批权限 "), h("b", null, liveApprovalCount)) : null,
            reviewCount ? h("span", { key: "review" }, t("待查看 "), h("b", null, reviewCount)) : null,
            ...metrics.map(({ id, label, count }) => h("span", { key: id }, label, " ", h("b", null, count)))]) : null;
  const activeCheck = activeReview && !showPanel && dialogs === 0
    ? h("button", { type: "button", className: "sk-pin-check is-floating", "data-window-drag-exclude": "",
        disabled: Boolean(busyId || error),
        title: t("标记本轮已查看：{0}", [activeReview.title]),
        "aria-label": t("标记本轮已查看：{0}", [activeReview.title]),
        onClick: () => accept(activeReview.task, true) },
        busyId === activeReview.task.id ? h("span", { className: "sk-pin-spin" }) : h(Icon, { name: "check", size: 15 }))
    : null;
  // 验收反馈在条子/面板都不在场时也要可见（最后一张卡、只有悬浮对号时）。
  const floatingStatus = message && !showPanel && !reviews.length
    ? h("p", { className: "sk-pin-status is-floating", role: "status" }, message)
    : null;
  return h("div", { ref: root, className: cx("sk-floating", "is-" + side, showPanel && "is-open", showPanel && isLarge && "is-large"), popover: topLayer ? "manual" : undefined,
    onClickCapture: focusClickedButton, style: { "--sk-float-offset": `${offset}px` } },
    panel,
    approvalStrip,
    strip,
    floatingStatus,
    activeCheck,
    entry,
    !showPanel ? noticeNode : null,
    menuAnchor ? h(QuickMenu, { anchor: menuAnchor, items: entryMenu, label: t("悬浮入口操作"), onClose: () => setMenuAnchor(false) }) : null,
    approvalModalOpen ? h(ApprovalModal, {
      items: liveApprovals.actionable,
      initialKey: approvalKey,
      openSession: (id) => {
        // A queue item has no explicit source card. Handoff only when exactly one card links the session.
        const owners = tasks.filter(task => reviewedNativeLink(task, id));
        return openFloatingSource(id, owners.length === 1 ? owners[0] : null);
      },
      pushToast: (text) => setMessage(text),
      returnFocus: trigger,
      onClose: () => setApprovalKey(null),
    }) : null,
    showPanel && continueSource ? h(ContinueTaskModal, {
      ...continueSource, initialTarget: "session", initialPurpose: continuation.purpose || "verify", initialSessionId: continuation.sessionId,
      ctxProps: { host }, workspaces: data?.workspaces, pushToast: setMessage, feedback: message,
      expectedRoute: expectedModelRoute(data?.settings, data?.aiRoute), onRefreshRoute: () => reload(true),
      returnFocus: continuationTrigger,
      onClose: () => setContinuation(null), onDone: () => { setFloatingOpen(false); void reload(true); },
    }) : null);
}

function FloatingEntry({ host, useSessionStatus }) {
  const prefs = useUiPrefs();
  const open = useStore(floatStore);
  const notice = useStore(floatNoticeStore);
  // 入口已隐藏且面板未展开时不挂载面板，也就不会为它轮询看板数据。
  if (!prefs.floatEnabled && !open && !notice) return null;
  const props = { host, prefs, open };
  return typeof useSessionStatus === "function" ? h(FloatingWithStatus, { ...props, useSessionStatus }) : h(FloatingPanel, props);
}

function FloatingWithStatus({ useSessionStatus, ...props }) {
  const sessionStatuses = useQuestionUpdates(useSessionStatus((snapshot) => snapshot));
  return h(FloatingPanel, { ...props, sessionStatuses });
}
