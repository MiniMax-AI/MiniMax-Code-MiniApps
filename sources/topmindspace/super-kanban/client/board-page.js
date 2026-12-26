// A scan often updates hundreds of cards in one frame. Track expirations by
// refresh batch, not by card: one timer, one state update per expiry wave.
function createHighlightExpiry(onExpire, now = () => performance.now(), schedule = setTimeout, cancel = clearTimeout) {
  const buckets = new Map();
  const deadlines = new Map();
  let timer = null;
  function arm() {
    if (timer !== null || !buckets.size) return;
    const first = buckets.keys().next().value;
    timer = schedule(flush, Math.max(0, Math.ceil(first - now())));
  }
  function flush() {
    timer = null;
    const time = now();
    const expired = [];
    // Monotonic clock + fixed duration keep these buckets in insertion order.
    for (const [deadline, ids] of buckets) {
      if (deadline > time) break;
      for (const id of ids) {
        deadlines.delete(id);
        expired.push(id);
      }
      buckets.delete(deadline);
    }
    if (expired.length) onExpire(expired);
    arm();
  }
  return {
    mark(ids) {
      if (!ids.length) return;
      const deadline = now() + 1800;
      if (!buckets.has(deadline)) buckets.set(deadline, new Set());
      const bucket = buckets.get(deadline);
      for (const id of ids) {
        const previous = deadlines.get(id);
        if (previous === deadline) continue;
        if (previous !== undefined) {
          const old = buckets.get(previous);
          old.delete(id);
          if (!old.size) buckets.delete(previous);
        }
        bucket.add(id);
        deadlines.set(id, deadline);
      }
      arm();
    },
    clear() {
      if (timer !== null) cancel(timer);
      timer = null;
      buckets.clear();
      deadlines.clear();
    },
  };
}

function useTaskChangeHighlights(tasks, ready) {
  const prevRef = React.useRef(null);
  const expiry = React.useRef(null);
  const [highlights, setHighlights] = React.useState({});
  React.useEffect(() => {
    if (!ready) {
      setHighlights((current) => Object.keys(current).length ? {} : current);
      return;
    }
    const clock = createHighlightExpiry((expired) => setHighlights((current) => {
      const next = { ...current };
      for (const id of expired) delete next[id];
      return next;
    }));
    expiry.current = clock;
    return () => {
      clock.clear();
      expiry.current = null;
      prevRef.current = null;
    };
  }, [ready]);

  React.useEffect(() => {
    if (!ready) return;
    const nextMap = new Map();
    for (const task of tasks) {
      if (!task || !task.id) continue;
      nextMap.set(task.id, {
        status: statusOf(task),
        progress: progressOf(task),
        accepted: Boolean(isAccepted(task)),
        pendingCount: (task.pendingSessions || []).length,
        updatedAt: task.updatedAt || "",
      });
    }
    const prevMap = prevRef.current;
    prevRef.current = nextMap;
    if (prevMap === null) return;
    const diff = Object.create(null);
    for (const [id, cur] of nextMap) {
      const prev = prevMap.get(id);
      if (!prev) {
        diff[id] = "added";
      } else if (prev.status !== cur.status) {
        diff[id] = "moved";
      } else if (
        prev.progress !== cur.progress ||
        prev.accepted !== cur.accepted ||
        prev.pendingCount !== cur.pendingCount ||
        (prev.updatedAt && cur.updatedAt && prev.updatedAt !== cur.updatedAt)
      ) {
        diff[id] = "updated";
      }
    }
    const changed = Object.keys(diff);
    if (changed.length) {
      setHighlights((current) => ({ ...current, ...diff }));
      expiry.current.mark(changed);
    }
  }, [tasks, ready]);
  return highlights;
}

// If the original trigger was removed with the card, do not leave keyboard activation
// on another card or on the document. Never take focus back from the host or another pane.
function focusTaskViewIfLost(root) {
  if (!root || !root.getClientRects().length || root.ownerDocument.activeElement !== root.ownerDocument.body) return;
  const views = root.querySelector("[data-sk-board-views]");
  (views?.querySelector('[aria-pressed="true"]') || views?.querySelector("select"))?.focus({preventScroll:true});
}

// The board retains a card's contents only while its mounted drawer has unsaved work.
function useBoardTaskDrawer(pushToast, index) {
  const latest = React.useRef(index);
  React.useLayoutEffect(() => { latest.current = index; }, [index]);
  const [selection, setSelection] = React.useState(null);
  const owner = React.useRef(null);
  const held = React.useRef(null);
  const rememberDraft = React.useCallback((task, dirty, missing, inlineHint) => {
    if (dirty || missing) held.current = { task, missing, inlineHint };
    else if (held.current?.task.id === task.id) held.current = null;
  }, []);
  const warn = React.useCallback(() => {
    pushToast(held.current?.missing ? t("原任务已移出看板，未保存的草稿仍在这里。") : held.current?.inlineHint || t("请先保存或点击「取消」退出编辑"), "info");
  }, [pushToast]);
  const open = React.useCallback((id, edit = false, timelineTrail = null, section = null, verified = null) => {
    if (held.current) {
      if (id !== held.current.task.id) warn();
      return; // Even opening the same ID in a different mode would remount the editor.
    }
    // A freshly reloaded receipt can precede the React commit of its index.
    // Pin the checked identity so a replacement with the same ID cannot open.
    const task = verified?.id === id ? verified : latest.current.get(id);
    if (!task) return;
    const next = { ...taskChoice(task), edit: Boolean(edit), timelineTrail, section };
    owner.current = next;
    setSelection(next);
    return true;
  }, [warn]);
  const discard = React.useCallback(() => { owner.current = null; held.current = null; setSelection(null); }, []);
  const close = React.useCallback(() => {
    // A slow archive, delete or preview can finish after another drawer opens, even for the same ID.
    if (owner.current !== selection) return;
    if (held.current) warn(); else discard();
  }, [selection, discard, warn]);
  const resolve = (index) => {
    const live = selection && index.get(selection.id);
    const saved = held.current;
    if (selection && saved?.task.id === selection.id && (saved.missing || !sameTaskChoice(saved.task, live))) {
      return { task: saved.task, missing: true };
    }
    if (live && !sameTaskChoice(selection, live)) return { task: null, replaced: true };
    return { task: live, missing: false };
  };
  return { id: selection?.id, edit: Boolean(selection?.edit), section: selection?.section, timelineTrail: selection?.timelineTrail, rememberDraft, open, close, discard, resolve };
}

// Keep creation separate from the latest assessment. Old external imports also used
// origin:"manual"; a current link (or the absence of one) cannot identify its creator.
function cardCreationSource(task) {
  if (task.creationSource === "local-tool" && task.creationTrigger === "manual") return "local-tool-manual";
  if (["manual", "local-tool", "rules", "llm"].includes(task.creationSource)) return task.creationSource;
  const event = Array.isArray(task.history) && task.history.find(entry => entry?.kind === "create");
  if (event?.by === "source") return "local-tool";
  if (event?.by === "user") return "manual";
  if (event?.by === "ai" && ["rules", "llm"].includes(event.engine)) return event.engine;
  if (["auto", "auto+edited"].includes(task.origin)) return "session";
  return event?.by === "ai" ? "auto" : null;
}

// Archive-only tags remain valid for saved filters and recovery. Count each
// card once even if an older client saved duplicate labels.
function boardTagInventory(tasks, showArchived) {
  const known = new Set();
  const counts = new Map();
  for (const task of tasks) {
    const tags = task.tags;
    if (!Array.isArray(tags)) continue;
    for (const tag of new Set(tags)) {
      if (typeof tag !== "string" || !tag.trim()) continue;
      known.add(tag);
      if (showArchived || !task.archived) counts.set(tag, (counts.get(tag) || 0) + 1);
    }
  }
  const options = [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a));
  return {
    known, options,
    choices: selected => known.has(selected) && !counts.has(selected) ? [...options, selected] : options,
  };
}

function taskHasHiddenTag(task, hiddenTags) {
  return Boolean(hiddenTags?.size && task.tags?.some(tag => hiddenTags.has(tag)));
}

function tagVisibility(filters) {
  const hiddenTags = new Set(filters.hiddenTags);
  return task => !hiddenTags.size || taskHasHiddenTag(task, hiddenTags) === Boolean(filters.onlyHidden);
}

// Both actual rows and archive recovery must honor exactly the same non-archive filters.
function boardTaskMatcher(filters, sessionId, currentOnly, scanIds, matchesSearch) {
  const visibleByTag = tagVisibility(filters);
  const terms = filters.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return (task) => {
    if (filters.showArchived && filters.onlyArchived && !task.archived) return false;
    if (scanIds && !scanIds.has(task.id)) return false;
    if (sessionId && currentOnly && task.primarySessionId !== sessionId && !task.sessions?.some((item) => item.id === sessionId)) return false;
    if (filters.workspace && task.workspaceId !== filters.workspace) return false;
    if (filters.project && (task.projectId || "__none") !== filters.project) return false;
    if (filters.running && !taskRunningLabel(task)) return false;
    if (filters.tools.length && !taskTools(task).some((key) => filters.tools.includes(key))) return false;
    if (filters.priority && task.priority !== filters.priority) return false;
    if (filters.tag && !(task.tags || []).includes(filters.tag)) return false;
    if (!visibleByTag(task)) return false;
    if (filters.source) {
      const creation = cardCreationSource(task);
      const manualCreation = creation === "manual" || creation === "local-tool-manual";
      if (filters.source === "manual" && !manualCreation) return false;
      if (filters.source === "ai" && (!creation || manualCreation)) return false;
    }
    return matchesSearch(task, terms);
  };
}

// Diagnose an empty search without showing hidden titles or clearing a user's
// exclusions. Only offer a change that actually has a match in this same scope.
function searchRecovery(tasks, filters, historicalIds, sessionId, currentOnly, scanIds, matchesSearch) {
  // Restoring an old automatic task also moves its activity into Recent.
  // Offer a single explicit route back without dropping the user's query.
  if (filters.showArchived && filters.onlyArchived && filters.query.trim()) {
    const patch = { showArchived: false, onlyArchived: false };
    const matches = boardTaskMatcher({ ...filters, ...patch }, sessionId, currentOnly, scanIds, matchesSearch);
    let otherRange = false;
    for (const task of tasks) {
      if (task.archived || !matches(task)) continue;
      if (filters.activity !== "all" && historicalIds.has(task.id) !== (filters.activity === "history")) {
        otherRange = true;
        continue;
      }
      return { patch, help: t("有匹配的未归档任务。"), label: t("查看未归档的匹配任务") };
    }
    if (otherRange) {
      patch.activity = filters.activity === "history" ? "recent" : "history";
      return { patch, help: t("其他时间范围内有匹配的未归档任务。"), label: t("查看未归档的匹配任务") };
    }
  }
  const hasMatch = patch => {
    const matches = boardTaskMatcher({ ...filters, ...patch }, sessionId, currentOnly, scanIds, matchesSearch);
    return tasks.some(task => (filters.showArchived || !task.archived) &&
      (filters.activity === "all" || historicalIds.has(task.id) === (filters.activity === "history")) && matches(task));
  };
  if (filters.hiddenTags.length) {
    const patch = { onlyHidden: !filters.onlyHidden };
    if (hasMatch(patch)) return patch.onlyHidden
      ? { patch, help: t("匹配的任务带有已隐藏的标签。"), label: t("查看隐藏的匹配任务") }
      : { patch, help: t("当前只显示已隐藏的任务。"), label: t("返回常规任务") };
  }
  if (filters.priority || filters.running || filters.tag || filters.tools.length || filters.source) {
    const patch = { priority: "", running: false, tag: "", tools: [], source: "" };
    if (hasMatch(patch)) {
      // Retain constraints that still let the user reach a match.
      for (const field of Object.keys(patch)) {
        if (!filters[field] || (field === "tools" && !filters.tools.length)) continue;
        const cleared = patch[field];
        delete patch[field];
        if (!hasMatch(patch)) patch[field] = cleared;
      }
      return { patch, help: t("有匹配的任务被其他条件隐藏。"), label: t("保留关键词，放宽筛选") };
    }
  }
  return null;
}

// A task can be hidden by both age and archive status. Broaden neither
// project nor tag scope. Only count tasks matching every other constraint.
function archiveSearchRecovery(tasks, matches, filters, historicalIds) {
  if (filters.showArchived || filters.activity === "all" || !filters.query.trim()) return null;
  const history = filters.activity === "recent";
  let count = 0;
  for (const task of tasks) {
    if (task.archived && historicalIds.has(task.id) === history && matches(task)) count++;
  }
  if (!count) return null;
  return {
    patch: { activity: history ? "history" : "recent", showArchived: true, onlyArchived: false },
    help: t("其他时间范围内有已归档的匹配任务。"),
    label: history ? t("查看历史归档任务（{0}）", [count]) : t("查看近期归档任务（{0}）", [count]),
  };
}

function recoverableArchives(tasks, matches, historicalIds, filters, visibleCount, mode, listGroup, listPreset) {
  if (visibleCount || filters.showArchived || !(mode === "board" || mode === "hierarchy" ||
    (mode === "list" && listGroup !== "schedule" && !listPreset))) return 0;
  let count = 0;
  for (const task of tasks) {
    if (task.archived && (filters.activity === "all" || historicalIds.has(task.id) === (filters.activity === "history")) && matches(task)) count++;
  }
  return count;
}

// Two window-local slots, not persistent history. Returning to the originating surface can
// recover its last write even when the host temporarily unmounted it during the request.
const createdReceiptStores = { page: null, side: null };
let createdReceiptSerial = 0;
function createdReceiptStoreFor(surface) {
  return createdReceiptStores[surface === "side" ? "side" : "page"] ??= createStore(null);
}
function createdReceiptForOwner(receipt, owner) {
  return receipt?.owner === owner ? receipt : null;
}

function sameCreatedCard(receipt, task) {
  return sameTaskChoice(receipt, task);
}

// A receipt is local to the surface which issued the command; a later response must not
// replace a newer receipt. A write is never repeated just because /state was unavailable.
function reconcileCreatedRead(current, receipt, payload) {
  if (current?.key !== receipt.key || !["checking", "waiting"].includes(current.phase)) return current;
  const phase = !Array.isArray(payload?.tasks) ? "waiting"
    : payload.tasks.some((task) => sameCreatedCard(receipt, task)) ? "checking" : "gone";
  return phase === current.phase ? current : { ...current, phase };
}

function createdCardRow(root, id) {
  // Only rows in this mounted page/column are stamped; don't confuse same-title tasks or
  // the drawer with a paginated, closed or filtered-out result. No selector interpolation.
  return Array.from(root?.querySelectorAll("[data-task-id]") || []).find((node) =>
    node.getAttribute("data-task-id") === id && node.getClientRects().length > 0);
}

function renderedCreatedCard(root, id) {
  return !!createdCardRow(root, id);
}

// Choose tools for the actual pane width, including a resized desktop sidebar.
function visibleHeaderTools(width) {
  return width >= 850 ? 4 : width >= 650 ? 2 : width >= 520 ? 1 : 0;
}
function BoardPage(props) {
  const ctxProps = props || {};
  const surface = ctxProps.surface === "side" ? "side" : "page";
  // DSH keeps a collapsed side tab mounted. Keep its local UI, not its background work.
  const surfaceActive = surface !== "side" || ctxProps.visible !== false;
  const host = ctxProps.host || {};
  const standalone = host.standalone === true;
  useNativeArchiveWatch(host, surfaceActive);
  const prefs = useUiPrefs();
  const rootRef = React.useRef(null);
  const observerRef = React.useRef(null);
  const overflowFocus = React.useRef(null);
  const measureHeader = React.useCallback(node => {
    if (!node) return;
    const width = node.clientWidth || 0, active = node.ownerDocument?.activeElement;
    if (active?.hasAttribute("data-sk-header-tool") && node.contains(active) &&
        Number(active.dataset.skHeaderTool) >= visibleHeaderTools(width)) overflowFocus.current = active;
    setRootWidth(width);
  }, []);
  const [rootWidth, setRootWidth] = React.useState(0);
  // Keep unfinished column drafts in this board surface only, not in persistent or host storage.
  const columnDrafts = React.useMemo(() => new Map(), []);
  const [columnChoice, setColumnChoice] = React.useState(() => null);

  // Measure the pane itself, including sidebar drags that do not resize the window.
  React.useEffect(() => {
    if (typeof ResizeObserver === "function") return undefined;
    const measure = () => {
      const node = rootRef.current;
      if (!node) return;
      measureHeader(node);
    };
    measure();
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("resize", measure);
    };
  }, []);

  const attachRoot = React.useCallback((node) => {
    observerRef.current?.disconnect();
    observerRef.current = null;
    rootRef.current = node;
    if (!node) return;
    const measure = () => measureHeader(node);
    measure();
    if (typeof ResizeObserver === "function") {
      observerRef.current = new ResizeObserver(measure);
      observerRef.current.observe(node);
    }
  }, []);

  const tier = surface === "side" ? (rootWidth >= 980 ? "wide" : rootWidth >= 620 ? "medium" : "narrow")
    : rootWidth > 0 && rootWidth < 700 ? "narrow" : "wide";
  const isNarrow = tier === "narrow";
  const inlineToolCount = standalone ? 0 : visibleHeaderTools(rootWidth);
  // Only presentation varies with the pane. Navigation controls stay mounted.
  const fullViews = rootWidth >= 520;
  const compactHeader = isNarrow || (rootWidth > 0 && rootWidth < 850);
  const tightHeader = !compactHeader && rootWidth > 0 && rootWidth < 1180;
  const pageClass = cx("sk-page", surface === "side" && "is-side", "sk-tier-" + tier, compactHeader && "sk-compact-header", isNarrow && rootWidth > 0 && rootWidth < 420 && "sk-small-pane", tightHeader && "sk-tight-header");
  const pageProps = { ref: attachRoot, className: pageClass, onClickCapture: focusClickedButton,
    "data-super-kanban": "page", "data-surface": surface, "data-tier": tier, "data-root-width": rootWidth };

  const [toasts, pushToast, clearToastGroup] = useToasts();
  const { data, error, loading, reload, setData, connectionExpired } = useBoardData(surfaceActive);
  // Preferences under edit belong to this board instance, not to a list query.
  // Keep only the unsaved time/options in memory, never snapshot titles or history.
  const scheduleDraft = React.useRef(null);
  // Capture drafts stay on this surface. Focus stores only ordered card identities.
  const captureDrafts = React.useRef(new Map());
  const activeCapture = React.useRef(null);
  const todayFocus = React.useRef(null);
  const projectList = React.useRef(null);
  const scheduleCache = React.useRef(null);
  const panelActive = React.useSyncExternalStore(subscribePanelVisibility, panelVisible) && surfaceActive && !connectionExpired;
  const [inboxOpen, setInboxOpen] = React.useState(false);
  const [externalOpen, setExternalOpen] = React.useState(false);
  const openExternal = standalone && !connectionExpired ? () => setExternalOpen(true) : null;
  const feed = useSessionFeed(host, data?.tasks || [], surfaceActive && !connectionExpired, connectionExpired);
  const openInbox = host.conversations && !connectionExpired ? () => {
    clearToastGroup("inbox");
    clearToastGroup("created");
    setInboxOpen(true);
  } : null;
  const writeBlock = boardWriteBlock(data, connectionExpired, error);
  const canCreate = !writeBlock;
  const onRetryWrite = connectionExpired ? null : () => reload(true);
  const retryTrigger = React.useRef(null);
  React.useLayoutEffect(() => {
    if (!data || !retryTrigger.current) return;
    const previous = retryTrigger.current;
    retryTrigger.current = null;
    const doc = previous.ownerDocument;
    if (!surfaceActive || (doc.activeElement !== previous && doc.activeElement !== doc.body)) return;
    const root = rootRef.current;
    const target = root?.querySelector(".sk-start-card h2") || root?.querySelector(".sk-header-v3 h1, .sk-header-v3 button");
    target?.focus({ preventScroll: true });
  }, [Boolean(data), surfaceActive]);
  const shortcutsActive = surfaceActive && Boolean(data);
  const sessionId = surface === "side" ? ctxProps.sessionId : null;
  const [currentOnly, setCurrentOnly] = React.useState(true);
  const [listPreset, setListPreset] = React.useState("");
  const [scanTaskIds, setScanTaskIds] = React.useState(null);
  const [scanDetailsAt, setScanDetailsAt] = React.useState(null);
  const viewKey = standalone ? "super-kanban:web:view" : `dsh-super-kanban:view:${surface}`;
  const [preferredMode, setMode] = React.useState(() => initialBoardMode(viewKey, standalone, surface));
  const mode = preferredMode || (data?.tasks?.length === 0 ? "today" : "board");
  const previousView = React.useRef(mode);
  const taskView = mode !== "projects" && mode !== "maintenance";
  const [listGroup, setListGroup] = React.useState(() => {
    if (mode === "hierarchy") return "hierarchy";
    if (mode === "schedule") return "schedule";
    return "flat";
  });
  // Focus during the navigation commit. A delayed frame can steal an Enter
  // key from a date action the user has already moved to.
  const focusDueList = React.useRef(false);
  React.useLayoutEffect(() => {
    if (!focusDueList.current) return;
    focusDueList.current = false;
    if (mode === "list" && listPreset === "due") {
      rootRef.current?.querySelector('.sk-list-controls .sk-pill[aria-pressed="true"]')?.focus({ preventScroll: true });
    }
  }, [mode, listPreset]);
  React.useEffect(() => {
    if (mode !== "list" && mode !== "maintenance" && listPreset) setListPreset("");
    if (mode !== "list" && mode !== "maintenance" && scanTaskIds) setScanTaskIds(null);
  }, [mode, listPreset, scanTaskIds]);
  const preferenceScope = standalone ? "web" : surface;
  const [savedFilters, setFilters] = React.useState(() => readFilters(preferenceScope));
  const attentionFilters = React.useMemo(() => taskViewFilters(savedFilters, "attention", standalone), [savedFilters, standalone]);
  const filters = React.useMemo(() => mode === "timeline" ? savedFilters : taskViewFilters(attentionFilters, mode, false),
    [savedFilters, attentionFilters, mode]);
  const selectedProject = data?.projects?.find((project) => project.id === filters.project);
  const collapseKey = `dsh-super-kanban:done-collapsed:${surface}`;
  const [doneCollapsed, setDoneCollapsed] = React.useState(() => {
    try { return localStorage.getItem(collapseKey) === "true"; } catch { return false; }
  });
  const pageKey = JSON.stringify([filters, sessionId, currentOnly]);
  const [, setHandoffTick] = React.useState(0);
  const searchRef = React.useRef(null);
  const filterPanelId = React.useId();
  const [quickContinue, setQuickContinue] = React.useState(null);
  const continuationTrigger = React.useRef(null);
  const beginContinuation = (task, purpose, target = "session", sessionId, fromDrawer = false, issueFocus) => {
    continuationTrigger.current = document.activeElement;
    setQuickContinue({ task, purpose, target, sessionId, fromDrawer, issueFocus });
  };
  const [newTaskDraft, setNewTaskDraft] = React.useState(null);
  const receiptStore = createdReceiptStoreFor(surface);
  const surfaceReceipt = useStore(receiptStore);
  const receiptOwner = sessionId || "";
  const createdReceipt = createdReceiptForOwner(surfaceReceipt, receiptOwner);
  const setCreatedReceipt = receiptStore.set;
  const receiptRead = React.useRef(null);
  const focusCreated = React.useRef(null);
  const openNewTask = (status, title = "", afterCreate, createSlot) => {
    if (!canCreate || selectedProject?.archived) return;
    const capture = mode === "today" && !createSlot && !title && activeCapture.current;
    if (capture && (capture.title || capture.steps || capture.dueDate)) {
      // Keep a single receipt across the two entry points, and leave the
      // original draft untouched if the longer form is dismissed.
      if (capture.saving || capture.request?.current) {
        pushToast(t("请先等待保存完成或停止当前请求。"), "info");
        return;
      }
      const { title, steps, dueDate } = capture;
      setNewTaskDraft({ status, title, steps, dueDate, createSlot: capture.slot, afterCreate: () => {
        if (capture.title === title && capture.steps === steps && capture.dueDate === dueDate) {
          Object.assign(capture, { title: "", steps: "", dueDate: "", expanded: false });
          for (const notify of capture.listeners) notify();
        }
        afterCreate?.();
      } });
    } else setNewTaskDraft({ status, title, afterCreate, createSlot });
  };
  const [ideasOpen, setIdeasOpen] = React.useState(false);
  const [ideaDraft, setIdeaDraft] = React.useState("");
  const ideaCreateSlot = React.useRef(null); // survives closing/reopening this draft
  const [promotionIdea, setPromotionIdea] = React.useState(null);
  const ideaTrigger = React.useRef(null);
  const [localScope, setLocalScope] = React.useState(null);
  const [projectEditor, setProjectEditor] = React.useState(null);
  const [projectSave, setProjectSave] = React.useState(() => null);
  React.useEffect(() => {
    if (mode !== "projects" || newTaskDraft) clearToastGroup("project");
  }, [mode, newTaskDraft, clearToastGroup]);
  const [memoryId, setMemoryId] = React.useState(null);
  const [planningProject, setPlanningProject] = React.useState(null);
  const [reviewPlan, setReviewPlan] = React.useState(null);
  const [plan, setPlan] = React.useState(null);
  const [rankPlan, setRankPlan] = React.useState(null);
  const [chatOpen, setChatOpen] = React.useState(false);
  const [chatSeed, setChatSeed] = React.useState(() => null);
  const [chatToken, setChatToken] = React.useState(0);
  const [projectHomeExpanded, setProjectHomeExpanded] = React.useState(null);
  const projectHomeId = React.useId();
  const [modelOpen, setModelOpen] = React.useState(false);
  const modelTriggerRef = React.useRef(null);
  const openModel = (event) => {
    modelTriggerRef.current = event?.currentTarget || moreAnchor?.trigger;
    setModelOpen(true);
  };
  // 快聊优先由浮层承载（三种形态共用同一个全窗口弹窗）；旧版 DSH 没有浮层插槽时退回本面板内的弹窗。
  const chatScope = task => {
    const project = task ? data?.projects?.find(p => p.id === task.projectId) : selectedProject;
    const workspaceId = task ? task.workspaceId : filters.workspace || project?.workspaceId;
    return { projectId: task ? task.projectId : project?.id, projectName: project?.name || task?.projectName,
      workspaceId, workspaceTitle: data?.workspaces?.find(w => w.id === workspaceId)?.title || task?.workspaceTitle };
  };
  const openChat = (seed, task) => {
    const request = { ...seed, scope: chatScope(task), sessionId };
    if (overlayHosts > 0 && host.openChat) return host.openChat(request);
    else {
      setChatSeed({ ...request, onOpenTask: receipt => openTaskDrawer(receipt.id, false, null, null, receipt) });
      setChatToken((n) => n + 1);
      setChatOpen(true);
    }
  };
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const sourceSettingsReturn = React.useRef(null), settingsTrigger = React.useRef(null);
  const openSettings = (destination, event) => {
    settingsTrigger.current = event?.currentTarget || moreAnchor?.trigger || rootRef.current?.ownerDocument?.activeElement;
    setSettingsOpen(destination);
  };
  const [approvalKey, setApprovalKey] = React.useState(null);
  const [dragOrigin, setDragOrigin] = React.useState(null);
  const draggingId = dragOrigin?.id || null;
  const [scanBusy, setScanBusy] = React.useState(false);
  const scanBlocked = scanBusy || !canCreate;
  const scanMutation = React.useRef(false);
  const [dismissedScan, setDismissedScan] = React.useState(null);
  const nowTick = useBoardTime(data?.tasks, 30_000, panelActive);
  const [filterOpen, setFilterOpen] = React.useState(false);
  const [moreAnchor, setMoreAnchor] = React.useState(null);
  const previousTools = React.useRef(inlineToolCount);
  React.useLayoutEffect(() => {
    const root = rootRef.current, focused = root?.ownerDocument.activeElement;
    const lostButton = overflowFocus.current;
    overflowFocus.current = null;
    if (lostButton && !lostButton.isConnected && focused === root?.ownerDocument.body) {
      root.querySelector(".sk-header-actions .sk-quick-trigger")?.focus({ preventScroll: true });
    }
    if (previousTools.current !== inlineToolCount && moreAnchor) {
      if (focused?.closest(".sk-header-actions .sk-quick-menu")) moreAnchor.trigger.focus({ preventScroll: true });
      setMoreAnchor(null);
    }
    previousTools.current = inlineToolCount;
  }, [inlineToolCount, moreAnchor, fullViews]);
  const [quickTask, setQuickTask] = React.useState(null);
  const [desktopFiles, setDesktopFiles] = React.useState(false);
  const filterRef = React.useRef(null);
  const movingTasks = React.useRef(new Set());
  const busyTaskOps = React.useRef(new Set());

  React.useEffect(() => {
    let generation = 0;
    const refresh = () => {
      const request = ++generation;
      host.canOpenNativeFile?.().then((available) => { if (request === generation) setDesktopFiles(available); });
    };
    const stop = host.watchNativeFiles?.(refresh);
    refresh();
    return () => { generation++; stop?.(); };
  }, [host]);

  // 右侧看板登记自己的关闭动作：切到悬浮形态时由 host.closeSide() 调用，两种形态不同时出现。
  const closeTab = React.useRef(ctxProps.closeTab);
  closeTab.current = ctxProps.closeTab;
  // DSH 收起右侧栏时标签页内容仍然挂载，所以按「是否可见」而不是「是否挂载」登记。
  const sideVisible = surface === "side" && surfaceActive;
  React.useEffect(() => {
    if (!sideVisible) return undefined;
    const close = () => {
      if (typeof closeTab.current !== "function") return false;
      closeTab.current();
      return true;
    };
    sideClosers.add(close);
    sideCountStore.set(sideClosers.size);
    // 右侧看板出现（包括从 DSH 右栏直接打开）时收起悬浮面板。
    setFloatingOpen(false);
    return () => {
      sideClosers.delete(close);
      sideCountStore.set(sideClosers.size);
    };
  }, [sideVisible]);

  React.useEffect(() => {
    if (mode === "maintenance" || (!preferredMode && !data)) return;
    if (!preferredMode) setMode(mode);
    previousView.current = mode;
    try { localStorage.setItem(viewKey, mode); } catch { /* optional preference */ }
  }, [mode, preferredMode, viewKey, Boolean(data)]);

  React.useEffect(() => {
    try { localStorage.setItem(collapseKey, String(doneCollapsed)); } catch { /* optional preference */ }
  }, [collapseKey, doneCollapsed]);

  React.useEffect(() => { setQuickTask(null); }, [mode, columnChoice, filters, currentOnly]);
  React.useEffect(() => { setProjectHomeExpanded(null); }, [filters.project, filters.workspace]);

  React.useEffect(() => {
    if (!shortcutsActive) return;
    const onKey = (event) => {
      if (event.defaultPrevented || isComposingKey(event)) return;
      const target = event.target;
      if (target?.closest?.(".sk-floating,.sk-overlay-host,.sk-quick-menu")) return;
      const root = rootRef.current;
      const activeSurface = target?.closest?.(".sk-page");
      if (!root || (activeSurface && activeSurface !== root) || (!activeSurface && (surface === "side" || !root.getClientRects().length))) return;
      const typing = Boolean(
        target?.isContentEditable || target?.closest?.("input,textarea,select,[role=textbox],[role=searchbox],[role=combobox],[role=spinbutton]"),
      );
      if (event.key === "Escape") {
        // 模态对话框的 Esc 交由各自的 useDialogFocus 焦点栈处理，此处只收起非模态弹层。
        if (hasOpenDialog(root)) return;
        if (moreAnchor) setMoreAnchor(null);
        else if (filterOpen) {
          filterRef.current?.querySelector("button")?.focus({ preventScroll: true });
          setFilterOpen(false);
        }
        return;
      }
      if (typing || hasOpenDialog(root) || (!activeSurface && target?.closest?.("button,a,[role=dialog]"))) return;
      if (event.key === "/" && (searchRef.current || (taskView && isNarrow && filterRef.current)) && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        if (searchRef.current) searchRef.current.focus();
        else if (isNarrow) {
          setFilterOpen(true);
          requestAnimationFrame(() => searchRef.current?.focus());
        }
      } else if (event.key.toLowerCase() === "i" && !event.repeat && !event.metaKey && !event.ctrlKey && !event.altKey && ideaTrigger.current) {
        event.preventDefault();
        setIdeasOpen(true);
      } else if ((event.key === "n" || event.key === "N") && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        if (!canCreate) return;
        if (mode === "projects") setProjectEditor("new");
        else if (taskView && !selectedProject?.archived) openNewTask("backlog");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shortcutsActive, moreAnchor, filterOpen, surface, isNarrow, mode, selectedProject?.archived, canCreate]);

  React.useEffect(() => {
    writeFilters(savedFilters, preferenceScope);
  }, [savedFilters, preferenceScope]);
  React.useEffect(() => {
    if (!filterOpen) return undefined;
    const onMouseDown = (event) => {
      if (filterRef.current?.contains(event.target)) return;
      setFilterOpen(false);
    };
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, [filterOpen]);

  // DSH panes may end well above the browser viewport. Keep the results/footer
  // inside this board; focusing a filter must never scroll the whole board away.
  React.useLayoutEffect(() => {
    if (!filterOpen) return;
    const root = rootRef.current, panel = filterRef.current?.querySelector(".sk-filter-popover");
    if (!root || !panel) return;
    const doc = root.ownerDocument, win = doc.defaultView;
    const fit = () => {
      const parent = panel.offsetParent;
      if (!parent) return;
      const top = parent.getBoundingClientRect().top + parent.clientTop + panel.offsetTop;
      const bottom = Math.min(root.getBoundingClientRect().bottom, win.innerHeight);
      panel.style.setProperty("--sk-filter-room", Math.max(0, Math.floor(bottom - top - 8)) + "px");
    };
    fit();
    const resize = typeof ResizeObserver === "function" ? new ResizeObserver(fit) : null;
    // Navigation can move without a window resize (e.g. scan/approval banners).
    for (const child of root.children) { resize?.observe(child); if (child.contains(panel)) break; }
    resize?.observe(root); win.addEventListener("resize", fit);
    return () => { resize?.disconnect(); win.removeEventListener("resize", fit); };
  }, [filterOpen, mode, rootWidth, data?.scan?.state, data?.scan?.startedAt]);
  React.useEffect(() => { setFilterOpen(false); }, [mode]);
  React.useEffect(() => {
    if (filterOpen && isNarrow && mode !== "artifacts") searchRef.current?.focus({ preventScroll: true });
  }, [filterOpen, isNarrow, mode]);

  const projects = React.useMemo(() => labeledProjects(data?.projects || []), [data?.projects]);
  // Native statuses change through the host subscription. Only a live
  // estimate from a host without that subscription needs to age on ticks.
  const hasEstimates = React.useMemo(() => typeof ctxProps.sessionStatuses?.get !== "function" &&
    data?.tasks?.some(task => task.sessionContext?.isLive), [data?.tasks, ctxProps.sessionStatuses]);
  const estimateTime = hasEstimates ? nowTick : null;
  const tasks = React.useMemo(() => {
    const list = data?.tasks || [];
    const statuses = ctxProps.sessionStatuses;
    const bySession = new Map();
    const byProject = new Map(projects.map((project) => [project.id, project]));
    const now = estimateTime ?? Date.now();
    if (typeof statuses?.get === "function" && data?.writeOverlaps?.length) {
      const titles = new Map(list.flatMap((task) => (task.sessions || []).map((session) => [session.id, session.title])));
      for (const group of data.writeOverlaps) {
        const running = group.sessions.filter(({ id }) => {
          const status = statuses.get(id);
          return status?.running === true && !status.pendingInteraction;
        });
        if (running.length < 2) continue;
        const overlap = { path: group.path, sessions: running.map((item) => ({ ...item, title: titles.get(item.id) || t("来源会话") })) };
        for (const { id } of running) if (!bySession.has(id)) bySession.set(id, overlap);
      }
    }
    return list.map((task) => {
      const project = byProject.get(task.projectId);
      const projected = withSessionStatus(project ? { ...task, projectName: project.name, projectDisplayName: project.displayName } : task, statuses, now);
      const overlap = bySession.get(task.primarySessionId) || task.sessions?.map((session) => bySession.get(session.id)).find(Boolean);
      return overlap && !task.archived ? { ...projected, writeOverlap: overlap } : projected;
    });
  }, [data?.tasks, data?.writeOverlaps, ctxProps.sessionStatuses, projects, estimateTime, activeLanguage()]);
  const settings = (data && data.settings) || {};
  const aiRoute = data?.aiRoute;
  const scan = (data && data.scan) || { state: "idle" };
  const workspaces = React.useMemo(() => labeledWorkspaces(data?.workspaces || [], projects), [data?.workspaces, projects]);
  const selectedWorkspace = workspaces.find((workspace) => workspace.id === filters.workspace);
  const stats = (data && data.stats) || { byStatus: {}, doneRate: 0, total: 0 };
  const usage = usageOf(data);
  // An explicitly selected tool remains visible/removable when its last matching card
  // disappears. A board refresh or reload must not silently widen a filtered worklist.
  const toolOptions = React.useMemo(() => {
    const available = new Set([...availableTaskTools(tasks, filters.project, filters.workspace), ...filters.tools]);
    return Object.keys(TOOL_NAMES).filter(key => available.has(key));
  }, [tasks, filters.project, filters.workspace, filters.tools]);
  const hasTaskFilters = Boolean(filters.query.trim() || filters.running || filters.priority ||
    filters.source || filters.tools.length || filters.tag || filters.hiddenTags.length || filters.showArchived || (filters.project && filters.workspace));
  const selectTag = (tag) => setFilters(value => ({ ...value, onlyHidden: false, tag: value.tag === tag ? "" : tag,
    hiddenTags: value.hiddenTags.filter(hidden => hidden !== tag) }));
  const toggleHiddenTag = (tag) => setFilters(value => ({ ...value, onlyHidden: false, tag: value.tag === tag ? "" : value.tag,
    hiddenTags: value.hiddenTags.includes(tag) ? value.hiddenTags.filter(hidden => hidden !== tag) : [...value.hiddenTags, tag] }));
  const clearFilters = () => setFilters(({ project, workspace, activity, query }) => ({ ...EMPTY_FILTERS, project,
    workspace: project ? "" : workspace, activity, ...(mode === "artifacts" ? { query } : {}) }));
  const inventory = React.useMemo(() => boardTagInventory(data?.tasks || [], filters.showArchived),
    [data?.tasks, filters.showArchived]);
  const tags = inventory.choices(filters.tag);
  const hiddenTagSet = React.useMemo(() => new Set(filters.hiddenTags), [filters.hiddenTags]);
  // I5：筛选下拉的「有效值」范围（与渲染的选项一致）：工作区按「未排除」、标签按当前任务集合。
  const workspaceFilterIds = React.useMemo(
    () => new Set(workspaces.filter((workspace) => workspace.included !== false).map((workspace) => workspace.id)),
    [workspaces],
  );
  // I5：持久化的筛选值可能因工作区被排除 / 工作区或标签消失而失效；数据到达后自愈回退，
  // 避免出现「下拉显示全部工作区、看板却 0 条」且用户无法直接点回全量的状态。
  React.useEffect(() => {
    if (!data) return;
    const workspaceKnown = Array.isArray(data.workspaces);
    const tagsKnown = Array.isArray(data.tasks);
    setFilters((current) => {
      const workspaceGone = Boolean(current.workspace) && workspaceKnown && !workspaceFilterIds.has(current.workspace);
      const tagGone = Boolean(current.tag) && tagsKnown && !inventory.known.has(current.tag);
      const projectGone = current.project && current.project !== "__none" && !projects.some((project) => project.id === current.project);
      const hiddenTags = tagsKnown && current.hiddenTags.length
        ? current.hiddenTags.filter(tag => inventory.known.has(tag))
        : current.hiddenTags;
      if (!workspaceGone && !tagGone && !projectGone && hiddenTags.length === current.hiddenTags.length) return current;
      return { ...current, hiddenTags, onlyHidden: Boolean(hiddenTags.length && current.onlyHidden),
        workspace: workspaceGone ? "" : current.workspace, tag: tagGone ? "" : current.tag, project: projectGone ? "" : current.project };
    });
  }, [data, workspaceFilterIds, inventory, projects]);

  const cutoff = activityCutoff(settings.initialDays, nowTick);
  const projectInventory = React.useMemo(() => filters.hiddenTags.length && (mode === "projects" ||
    (mode === "board" && (filters.project || filters.workspace))) ? tasks.filter(tagVisibility(filters)) : tasks,
    [tasks, filters.hiddenTags, filters.onlyHidden, filters.project, filters.workspace, mode]);
  const matchesSearch = React.useMemo(createTaskSearch, [data?.tasks, projects]);
  const historicalIds = React.useMemo(() => new Set(tasks.filter((task) => isHistoricalTask(task, cutoff, nowTick)).map((task) => task.id)), [tasks, cutoff, nowTick]);
  const matchesBoardTask = React.useMemo(() => boardTaskMatcher(filters, sessionId, currentOnly, mode === "list" ? scanTaskIds : null, matchesSearch),
    [filters, sessionId, currentOnly, mode, scanTaskIds, matchesSearch]);
  const filteredTasks = React.useMemo(() => tasks.filter((task) => (filters.showArchived || !task.archived) && matchesBoardTask(task)),
    [tasks, filters.showArchived, matchesBoardTask]);
  const visible = React.useMemo(() => filteredTasks.filter((task) => filters.activity === "all" ||
    historicalIds.has(task.id) === (filters.activity === "history")), [filteredTasks, filters.activity, historicalIds]);
  const reviewTasks = React.useMemo(() => filters.tools.length && (mode === "today" || mode === "board")
    ? visible.map(task => reviewEvidence(task, filters.tools)) : visible, [visible, filters.tools, mode]);
  const portfolio = React.useMemo(() => mode === "today" ? portfolioGroups(reviewTasks, projects) : [],
    [mode, reviewTasks, projects]);

  // The deliverables view and its drawer use the same live rows, before the 50-row page window.
  const [artifactFilter, setArtifactFilter] = React.useState(null);
  const [versionReview, setVersionReview] = React.useState(null);
  const [versionQueue, setVersionQueue] = React.useState(null);
  const artifactPage = React.useRef(null);
  const [artifactType, setArtifactType] = React.useState(() => "");
  const catalog = React.useMemo(() => mode === "artifacts" ? artifactCatalog(visible, filters.tools) : null,
    [mode, visible, filters.tools]);
  const artifactRows = React.useMemo(() => catalog ? artifactRowsForType(catalog, artifactType, artifactFilter) : [],
    [catalog, artifactType, artifactFilter]);

  const searchQueue = (mode === "today" || mode === "attention") && Boolean(filters.query.trim());
  const hiddenArchived = React.useMemo(() => recoverableArchives(tasks, matchesBoardTask, historicalIds, filters,
    visible.length, searchQueue ? "board" : mode, listGroup, listPreset),
    [tasks, matchesBoardTask, historicalIds, filters, visible.length, searchQueue, mode, listGroup, listPreset]);
  const recoveryFocus = React.useRef(null);
  const rememberRecovery = (event) => {
    if (event?.detail === 0) recoveryFocus.current = event.currentTarget;
  };
  // Explicit result links must not reapply a dormant "archived only",
  // scan selection or due-date grouping when leaving a queue.
  const openMatches = (event, patch = {}) => {
    rememberRecovery(event);
    setFilters(current => ({ ...current, showArchived: filters.showArchived, onlyArchived: filters.onlyArchived, ...patch }));
    setScanTaskIds(null); setListPreset(""); setListGroup("flat"); setMode("list");
  };
  const revealArchived = (event) => {
    if (searchQueue) return openMatches(event, { showArchived: true, onlyArchived: true });
    rememberRecovery(event);
    setFilters((value) => ({ ...value, showArchived: true }));
  };
  React.useLayoutEffect(() => {
    const trigger = recoveryFocus.current;
    if (!trigger) return;
    recoveryFocus.current = null;
    // Do not steal focus if the original control survived or the user moved elsewhere.
    if (trigger.isConnected || (document.activeElement && document.activeElement !== document.body)) return;
    const root = rootRef.current;
    const target = root?.querySelector(".sk-card-open,.sk-task-row-main,.sk-today-chip,.sk-today-row,.sk-match-open") || root?.querySelector("[data-sk-archive-filter]") ||
      root?.querySelector(".sk-header-actions button:not(:disabled)");
    target?.focus({ preventScroll: true });
  }, [filters, currentOnly]);
  const byStatus = React.useMemo(() => {
    const map = { backlog: [], in_progress: [], blocked: [], done: [] };
    if (mode !== "board") return map;
    for (const task of visible) {
      const status = statusOf(task);
      (map[status] || map.backlog).push(task);
    }
    for (const key of STATUS_ORDER) map[key].sort(compareTasks);
    return map;
  }, [visible, mode]);

  const sideStatus = columnChoice?.key === pageKey ? columnChoice.status
    : byStatus.in_progress.length ? "in_progress" : STATUS_ORDER.find((status) => byStatus[status].length) || "backlog";
  const setSideStatus = (status) => setColumnChoice({ key: pageKey, status });

  const taskIndex = React.useMemo(() => new Map(tasks.map((task) => [task.id, task])), [tasks]);
  React.useLayoutEffect(() => {
    for (const toast of toasts) {
      if (toast.stillCurrent && !toast.stillCurrent(taskIndex)) toast.dismiss();
    }
  }, [toasts, taskIndex]);
  const memoryInventory = surfaceActive && !connectionExpired && !error && Array.isArray(data?.tasks) &&
    data.storage?.writable !== false ? taskIndex : null;
  const drawer = useBoardTaskDrawer(pushToast, taskIndex);
  const { id: drawerId, edit: drawerInitialEdit, open: openTaskDrawer, close: closeTaskDrawer } = drawer;
  // A native drag can outlive its source element. A refreshed card must
  // never grant an older gesture permission to change its new status.
  React.useEffect(() => {
    if (!dragOrigin) return;
    if (!surfaceActive || mode !== "board" || dragOrigin.scope !== pageKey) {
      setDragOrigin(null);
    } else if (taskIndex.get(dragOrigin.id)?.updatedAt !== dragOrigin.revision) {
      setDragOrigin(null);
      pushToast(t("任务已变化，本次拖动已取消。请核对最新状态后再拖动。"), "info");
    }
  }, [dragOrigin, taskIndex, surfaceActive, mode, pageKey, pushToast]);
  const receiptTask = createdReceipt && taskIndex.get(createdReceipt.id);
  const createdShortcut = React.useRef(null);
  React.useLayoutEffect(() => {
    if (drawerId && createdShortcut.current === drawerId) {
      clearToastGroup("created");
      createdShortcut.current = null;
    }
  }, [drawerId, clearToastGroup]);
  const canOpenReceipt = ["view", "filtered"].includes(createdReceipt?.phase) && sameCreatedCard(createdReceipt, receiptTask);
  const receiptDestination = receiptTask && (projects.find(project => project.id === receiptTask.projectId)?.name ||
    receiptTask.projectDisplayName || receiptTask.projectName || STATUS_META[receiptTask.status]?.label || t("看板"));
  React.useLayoutEffect(() => {
    if (!createdReceipt || createdReceipt.phase === "gone" || !surfaceActive || !data) return;
    const { phase } = createdReceipt;
    if (!receiptTask && (phase === "checking" || phase === "waiting")) return;
    let next = "gone";
    if (sameCreatedCard(createdReceipt, receiptTask)) {
      const inRange = filters.activity === "all" || historicalIds.has(receiptTask.id) === (filters.activity === "history");
      const inFilters = (filters.showArchived || !receiptTask.archived) && inRange && matchesBoardTask(receiptTask);
      next = renderedCreatedCard(rootRef.current, receiptTask.id) ? "shown" : inFilters ? "view" : "filtered";
    }
    if (next === phase || receiptStore.get() !== createdReceipt) return;
    // Decide once, against the committed view. A hidden card has a persistent
    // notice instead of two identical actions layered on top of one another.
    if (next === "shown" && (phase === "checking" || phase === "waiting")) {
      createdShortcut.current = receiptTask.id;
      pushToast(h(React.Fragment, null,
        h("span", null, t("已添加到「{0}」", [receiptDestination]), " · ", clip(receiptTask.title, 48)),
        h("button", { type: "button", className: "sk-toast-undo", onClick: () =>
          openTaskDrawer(createdReceipt.id, false, null, null, createdReceipt) }, t("打开任务"))), "info", 5000, "created");
      if (focusCreated.current === createdReceipt.key) {
        focusCreated.current = null;
        const root = rootRef.current;
        if (root && root.ownerDocument.activeElement === root.ownerDocument.body) {
          const row = createdCardRow(root, receiptTask.id);
          const target = row?.matches(".sk-today-row,.sk-today-chip") ? row : row?.querySelector(".sk-card-open,.sk-task-row-main");
          target?.focus({ preventScroll: true });
        }
      }
    }
    setCreatedReceipt(next === "shown" ? null : { ...createdReceipt, phase: next });
  }, [createdReceipt, receiptTask, receiptDestination, receiptStore, surfaceActive, data, filters, historicalIds,
    matchesBoardTask, mode, listGroup, listPreset, sideStatus, doneCollapsed, openTaskDrawer, pushToast]);
  React.useLayoutEffect(() => {
    if (!canOpenReceipt || !surfaceActive || focusCreated.current !== createdReceipt.key) return;
    focusCreated.current = null;
    const root = rootRef.current, active = root?.ownerDocument.activeElement;
    // A full form can return to the new-task trigger, obscuring this notice on small
    // screens. Inline capture and anyone already typing elsewhere keep their focus.
    if (root && (active === root.ownerDocument.body || (root.contains(active) && active.matches(".sk-btn-primary-v3"))))
      root.querySelector(".sk-create-receipt .sk-btn")?.focus({ preventScroll: true });
  }, [canOpenReceipt, createdReceipt, surfaceActive]);
  const readCreatedCard = async (receipt) => {
    if (receiptRead.current === receipt.key) return;
    receiptRead.current = receipt.key;
    try {
      const payload = await reload(true);
      setCreatedReceipt((current) => reconcileCreatedRead(current, receipt, payload));
    } catch {
      setCreatedReceipt((current) => reconcileCreatedRead(current, receipt, null));
    } finally {
      if (receiptRead.current === receipt.key) receiptRead.current = null;
    }
  };
  const finishCreatedCard = async (task, fromForm = false) => {
    if (!task?.id) { await reload(true); return; }
    // Keep even the narrow status tab unchanged; if the card landed in a different
    // column, its receipt is the route there instead of moving the user's board.
    const receipt = { id: task.id, createdAt: task.createdAt, title: task.title, owner: receiptOwner, key: ++createdReceiptSerial, phase: "checking" };
    // The latest receipt replaces only the previous creation action, never an undo.
    clearToastGroup("created");
    focusCreated.current = fromForm ? receipt.key : null;
    setCreatedReceipt(receipt);
    await readCreatedCard(receipt);
  };
  const taskHighlights = useTaskChangeHighlights(tasks, Boolean(data) && mode === "board" && (surface !== "side" || sideVisible));
  const liveApprovals = React.useMemo(() => collectLiveApprovals(tasks, ctxProps.sessionStatuses, host), [tasks, ctxProps.sessionStatuses, host]);
  React.useEffect(() => {
    if (approvalKey !== null && !liveApprovals.actionable.length) setApprovalKey(null);
  }, [approvalKey, liveApprovals.actionable.length]);
  const allSignals = React.useMemo(() => {
    const result = new Map();
    for (const task of tasks) {
      const signal = taskSignal(task, taskIndex, nowTick);
      if (signal) result.set(task.id, signal);
    }
    return result;
  }, [tasks, taskIndex, nowTick]);
  const projectSignals = React.useMemo(() => visibleDependencySignals(allSignals, taskIndex, filters.hiddenTags, filters.onlyHidden),
    [allSignals, taskIndex, filters.hiddenTags, filters.onlyHidden]);
  const signals = React.useMemo(() => filters.tools.length
    ? visibleDependencySignals(reviewSignals(allSignals, tasks, filters.tools, taskIndex, nowTick), taskIndex, filters.hiddenTags, filters.onlyHidden)
    : projectSignals, [allSignals, tasks, filters.tools, filters.hiddenTags, filters.onlyHidden, taskIndex, nowTick, projectSignals]);
  const hasDrawer = Boolean(drawerId);
  const collectionMode = mode === "list" && listGroup !== "flat" ? listGroup : mode;
  const collection = React.useMemo(() => {
    if (collectionMode === "today") return todayCollection(visible, signals, nowTick, allSignals);
    if (!["list", "project", "hierarchy", "schedule", "attention"].includes(collectionMode)) return null;
    return taskCollectionRows(visible, collectionMode, mode === "list" ? listPreset : "", signals, nowTick);
  }, [visible, collectionMode, mode, listPreset, signals, nowTick, allSignals]);
  const orderedDrawerIds = React.useMemo(() => {
    if (!hasDrawer || mode === "projects") return [];
    if (mode === "board") {
      const columns = isNarrow ? [sideStatus] : STATUS_ORDER;
      return columns.flatMap((status) => byStatus[status].map((task) => task.id));
    }
    if (mode === "timeline") {
      // Event time and task recency are different. Keep the order actually opened, but
      // do not page into a removed/replaced card or one that no longer matches the filters.
      const ids = [];
      for (const [id, createdAt] of drawer.timelineTrail || []) {
        const task = taskIndex.get(id);
        if (task && (createdAt == null || task.createdAt == null || createdAt === task.createdAt) &&
            (filters.showArchived || !task.archived) && matchesBoardTask(task)) ids.push(id);
      }
      return ids;
    }
    if (mode === "artifacts") {
      // Keep each file's owner once, in its first matching result position across all pages.
      return [...new Set(artifactRows.map(({ task }) => task.id))];
    }
    if (collection) return collection.rows.map((task) => task.id);
    return visible.slice().sort(compareTasks).map((task) => task.id);
  }, [hasDrawer, mode, byStatus, visible, collection, artifactRows, isNarrow, sideStatus, drawer.timelineTrail, taskIndex, filters.showArchived, matchesBoardTask]);
  const hasNarrowingTaskFilter = Boolean(
    attentionFilters.workspace || attentionFilters.project || attentionFilters.query.trim() ||
    (attentionFilters.tools.length && !attentionFilters.tools.includes("dsh")) || attentionFilters.priority ||
    attentionFilters.source || attentionFilters.tag || attentionFilters.running || attentionFilters.showArchived || attentionFilters.onlyHidden,
  );
  const scopedUnlinkedPending = React.useMemo(
    () => (hasNarrowingTaskFilter
      ? []
      : liveApprovals.actionable.filter((item) => !item.taskId && !item.archivedTask && (!currentOnly || !sessionId || item.id === sessionId))),
    [hasNarrowingTaskFilter, liveApprovals.actionable, currentOnly, sessionId],
  );
  const attentionCount = React.useMemo(() => attentionTaskCount(tasks, visible, filters, attentionFilters,
    mode === "list" && scanTaskIds, sessionId, currentOnly, matchesSearch, historicalIds, signals),
    [tasks, visible, filters, attentionFilters, mode, scanTaskIds, sessionId, currentOnly, matchesSearch, historicalIds, signals]) +
    scopedUnlinkedPending.length;
  const runningCount = visible.filter(taskRunningLabel).length;
  const emptyProject = selectedProject && !selectedProject.archived &&
    !tasks.some((task) => task.projectId === selectedProject.id);
  const openScope = (scope, nextMode, activity, grouping = "flat") => {
    if (nextMode === "list") {
      setListGroup(grouping);
      setListPreset("");
    }
    setScanTaskIds(null);
    setFilters(current => ({ ...EMPTY_FILTERS, ...scope, activity, hiddenTags: current.hiddenTags, onlyHidden: current.onlyHidden }));
    setCurrentOnly(false);
    setColumnChoice(null);
    setMode(nextMode);
  };
  const openProject = (id, mode = "board", activity = "recent") => {
    if (mode === "schedule" || mode === "hierarchy") {
      openScope({ project: id }, "list", activity, mode);
      return;
    }
    openScope({ project: id }, mode, activity);
  };
  const openWorkspaceProject = (id, mode = "board", activity = "recent") => {
    if (mode === "schedule" || mode === "hierarchy") {
      openScope({ workspace: id }, "list", activity, mode);
      return;
    }
    openScope({ workspace: id }, mode, activity);
  };
  const clearScope = () => setFilters((value) => ({ ...value, workspace: "", project: "" }));
  const openAttentionSession = async (id, sourceTask) => {
    if (archiveSessionState(host, id) === "archived") {
      const owner = sourceTask?.id && taskIndex.get(sourceTask.id);
      if (owner && reviewedNativeLink(owner, id)) {
        openTaskDrawer(owner.id);
        pushToast(t("来源会话已在 DSH 归档，可在这张卡的会话区核对并恢复。"), "info");
        return true;
      }
      pushToast(t("DSH 会话已归档，请在 DSH 中核对。"), "info");
      return false;
    }
    const opened = await host.openSession?.(id);
    if (!opened && opened !== null) pushToast(t("无法打开来源会话"), "error");
    return opened;
  };
  const { task: drawerTask, missing: drawerTaskMissing, replaced: drawerTaskReplaced } = drawer.resolve(taskIndex);
  React.useEffect(() => {
    if (surface !== "page" || !data) return undefined;
    const open = () => {
      if (!requestedPageTask) return;
      const { id, section, receipt } = requestedPageTask;
      requestedPageTask = null;
      if (receipt) {
        void reload(true).then(current => {
          if (current?.tasks?.some(task => sameTaskChoice(task, receipt))) openTaskDrawer(id, false, null, section, receipt);
          else pushToast(t("未能打开刚保存的任务，请刷新看板后核对。"), "error");
        });
      } else openTaskDrawer(id, false, null, section);
    };
    pageTaskListeners.add(open);
    open();
    return () => pageTaskListeners.delete(open);
  }, [surface, Boolean(data), openTaskDrawer, reload, pushToast]);
  const liveHandoff = pendingHandoff?.expires > Date.now() ? pendingHandoff : null;
  const attachHandoff = async () => {
    if (!liveHandoff || liveHandoff.targetId !== sessionId) return;
    try {
      await command("task.linkSession", { id: liveHandoff.id, sessionId, continuation: true, expectedUpdatedAt: liveHandoff.expectedUpdatedAt });
      pendingHandoff = null;
      setHandoffTick((value) => value + 1);
      pushToast(t("已关联续做会话"), "info");
      await reload(true);
    } catch (cause) {
      if ((cause.status === 409 || cause.status === 404) && pendingHandoff === liveHandoff) {
        pendingHandoff = null;
        setHandoffTick((value) => value + 1);
      }
      pushToast(cause.message, "error");
    }
  };
  // Without a draft, forget a removed card so restoring it cannot reopen the drawer.
  React.useEffect(() => {
    if (data && drawerId && !drawerTask) {
      closeTaskDrawer();
      if (drawerTaskReplaced) {
        focusTaskViewIfLost(rootRef.current);
        pushToast(t("这张任务卡已被替换，请重新打开要查看的卡片。"), "info");
      }
    }
  }, [data, drawerId, drawerTask, drawerTaskReplaced, closeTaskDrawer, pushToast]);
  const continueSource = quickContinue && continuationSource(quickContinue.task, taskIndex.get(quickContinue.task.id));
  // The opener can disappear along with an archived row or a deleted drawer.
  React.useLayoutEffect(() => {
    if (quickContinue && !continuationTrigger.current?.isConnected) {
      continuationTrigger.current = rootRef.current?.querySelector(".sk-view-switch button, .sk-view-picker, .sk-header-actions button");
    }
  }, [quickContinue, continueSource?.unavailable, drawerTask]);

  const scanRunning = scan.state === "running";
  // 运行中 AI 进度：Host 已把 aiBudgetMode 解析成 scan.aiBudget；旧 Host 无该字段时只显示已用次数。
  const scanProgress = scanRunning ? scanProgressInfo(scan, data?.usage, settings) : null;
  const scanHeading = scan.retryOf ? t("重试失败会话") : scan.mode === "full" ? t("扫描全部历史") : scan.first ? t("首次扫描") : t("扫描会话");
  // 完成播报补「剩余 N 个下次继续」：scan.aiPending 含失败待重试（Host 可选字段）。
  const scanPending = Number(scan.aiPending) > 0 ? Math.round(Number(scan.aiPending)) : 0;
  // Use this run's captured outcome, not today's model setting, to describe a past scan.
  const manualAiAttention = run => run?.manual && scanAiIssue(run);
  // Keep background problems visible without repeated banners, toasts or polling announcements.
  const backgroundAiAttention = scan.trigger === "automatic" && scanAiIssue(scan, true);
  // 读屏播报扫描状态（可见区已有文字，这里不重复显示）。
  const scanAnnounce = scanRunning
    ? scanProgress.label
    : scan.state === "error"
      ? t("扫描失败：{0}", [scan.error || scan.message || t("未知错误")])
      : scan.cancelled ? t("扫描已取消（已完成部分保留）") : backgroundAiAttention ? "" : scan.resultKind === "partial" || manualAiAttention(scan)
        ? scan.message : scan.state === "done"
        ? t("扫描完成：新增 {0}，更新 {1}{2}", [scan.newTasks || 0, scan.updatedTasks || 0, scanPending > 0 ? t("，剩余 {0} 个会话下次扫描继续", [scanPending]) : ""])
        : "";

  // Manual scans with changes have an inline result; zero-change manual scans use a quiet toast.
  const prevScan = React.useRef(null);
  React.useEffect(() => {
    if (!data) return;
    const previous = prevScan.current;
    prevScan.current = { finishedAt: scan.finishedAt };
    if (!previous || previous.finishedAt === scan.finishedAt) return;
    if (scan.state === "done" && !scan.cancelled && scan.resultKind !== "partial") {
      if (scan.manual && !manualAiAttention(scan) && !(scan.newTasks > 0) && !(scan.updatedTasks > 0) && !scan.first && scan.mode !== "full") {
        pushToast(t("扫描完成，暂无新增或更新"), "info");
      } else if (!scan.manual && !backgroundAiAttention && scan.newTasks > 0) {
        pushToast(t("扫描完成：新增 {0} · 更新 {1}", [scan.newTasks, scan.updatedTasks || 0]), "info");
      }
    }
  }, [Boolean(data), scan.state, scan.finishedAt]);

  // Toolbar, scoped overview and open receipts share one request at a time.
  // React's disabled state alone cannot block two activations in the same event batch.
  const runScanCommand = async (op, payload, failed, onAccepted) => {
    if (scanMutation.current || (op !== "scan.cancel" && writeBlock)) return false;
    scanMutation.current = true;
    setScanBusy(true);
    try {
      await command(op, payload);
      onAccepted?.();
      await reload(true);
      return true;
    } catch (cause) {
      pushToast(failed(cause.message), "error");
      return false;
    } finally {
      scanMutation.current = false;
      setScanBusy(false);
    }
  };

  const startScan = (mode, workspaceId, onAccepted) =>
    runScanCommand("scan.start", { mode: mode || "incremental", ...(workspaceId ? { workspaceId } : {}) },
      message => t("扫描失败：{0}", [message]), onAccepted);
  const cancelScan = () => runScanCommand("scan.cancel", {}, message => t("取消失败：{0}", [message]));

  const patchTaskLocal = (before, patch, hold = false) => {
    return setData((current) =>
      current
        ? { ...current, tasks: current.tasks.map((task) =>
          sameTaskChoice(task, before) && task.updatedAt === before.updatedAt ? { ...task, ...patch } : task) }
        : current,
      hold,
    );
  };

  const moveTask = async (id, status, dragRevision) => {
    const before = taskIndex.get(id);
    if (dragRevision !== undefined && before?.updatedAt !== dragRevision) {
      pushToast(t("任务已变化，本次拖动已取消。请核对最新状态后再拖动。"), "info");
      return;
    }
    if (before?.archived) {
      pushToast(t("请先恢复归档任务再更改状态"), "info");
      return;
    }
    if (!before || before.status === status || movingTasks.current.has(id)) return;
    movingTasks.current.add(id);
    // 乐观更新：先落到本地，失败再回滚，避免"松手后卡片跳回去再刷新"的闪烁。
    const release = patchTaskLocal(before, { status }, true);
    try {
      try { await command("task.move", { id, status, expectedUpdatedAt: dragRevision ?? before.updatedAt }); }
      finally { release(); }
      pushToast(t("已移动到「{0}」", [STATUS_META[status].label]), "info");
      await reload(true);
    } catch (cause) {
      patchTaskLocal(before, { status: before.status });
      if (cause.status === 409) await reload(true);
      pushToast(t("移动失败：{0}", [cause.message]), "error");
    } finally {
      movingTasks.current.delete(id);
    }
  };

  const startTaskDrag = (id, revision) => {
    if (typeof revision !== "string" || !revision.trim()) {
      setDragOrigin(null);
      pushToast(t("无法核对任务版本，请刷新看板后再拖动。"), "info");
      return false;
    }
    setDragOrigin({ id, revision, scope: pageKey });
    return true;
  };
  const endTaskDrag = () => setDragOrigin(null);
  const dropTask = (id, status) => {
    // Moving across columns unmounts the original card; its dragend is not
    // guaranteed to fire. Release the faded visual even on no-op/conflict.
    endTaskDrag();
    if (dragOrigin?.id === id && dragOrigin.scope === pageKey) {
      void moveTask(id, status, dragOrigin.revision);
    }
  };

  const acceptTaskQuick = async (task) => {
    if (!task || isAccepted(task) || unfinishedSubtasks(task) > 0) return;
    if (deliveryActions(task).length) return openTaskDrawer(task.id, false, null, "versions");
    const key = `accept:${task.id}`;
    if (busyTaskOps.current.has(key)) return;
    busyTaskOps.current.add(key);
    try {
      await submitAcceptance(task, { id: task.id, expectedUpdatedAt: task.updatedAt });
      pushToast(t("已确认验收「{0}」", [clip(task.title, 24)]), "info");
      await reload(true);
    } catch (cause) {
      pushToast(t("验收失败：") + cause.message, "error");
      if (cause.status === 409) await reload(true);
    } finally {
      busyTaskOps.current.delete(key);
    }
  };

  const setTaskDueDate = async (id, dueDate) => {
    const key = `due:${id}`;
    if (busyTaskOps.current.has(key)) return;
    busyTaskOps.current.add(key);
    const current = taskIndex.get(id);
    try {
      await command("task.update", { id, patch: { dueDate }, ...(current?.updatedAt ? { expectedUpdatedAt: current.updatedAt } : {}) });
      pushToast(t("到期日已设为 {0}", [dueDate]), "info");
      await reload(true);
      return true;
    } catch (cause) {
      pushToast(t("更新失败：") + cause.message, "error");
      if (cause.status === 409) await reload(true);
    } finally {
      busyTaskOps.current.delete(key);
    }
  };

  const previewTaskArtifact = async (task, artifact) => {
    const sid = artifact?.sessionId || task.primarySessionId || sessionContextOf(task).sessionId;
    if (sid && artifact?.path && await host.openResource?.(sid, artifactHostPath(artifact))) return;
    pushToast(t("无法预览交付物，请打开来源会话"), "error");
  };

  const openTaskMenu = (task, anchor) => {
    setMoreAnchor(null);
    setFilterOpen(false);
    deletion.clear();
    setQuickTask(anchor ? { ...taskChoice(task), anchor } : null);
  };
  const inspectVersion = (task, version) => {
    const row = artifactCatalog([task]).items.find(item => item.seriesKey === version.key &&
      item.versions.at(-1)?.id === version.versionId && deliveryVerdict(item) === version.state);
    if (row) setVersionReview(row);
    else pushToast(t("来源已变化，请重新查看交付文件。"), "info");
  };
  const openVersionQueue = (rows, trigger) => {
    trigger?.focus({ preventScroll: true });
    setVersionQueue(rows.map(({ task, version }) => ({ task: taskChoice(task), key: version.key, id: version.versionId })));
  };
  const taskActions = {
    complete: useSimpleCompletion({ reload, pushToast, writeBlock }),
    version(task, version) {
      if (!versionMatchesTools(version, filters.tools)) return openVersionQueue([{ task, version }]);
      inspectVersion(task, version);
    },
    handlers: (task) => ({ "data-task-id": task.id, ...quickMenuHandlers((anchor) => openTaskMenu(task, anchor), (event) =>
      event.target.closest?.(".sk-card-open,.sk-task-row-main,.sk-quick-trigger") || event.currentTarget.querySelector(".sk-quick-trigger")) }),
    button: (task) => h(QuickMenuButton, {
      label: t("任务操作：{0}", [task.title]), expanded: sameTaskChoice(quickTask, task), onOpen: (anchor) => openTaskMenu(task, anchor),
    }),
  };
  const menuTask = quickTask && visible.find((task) => sameTaskChoice(quickTask, task));
  React.useEffect(() => {
    if (!quickTask || menuTask) return;
    setQuickTask(null);
    const current = taskIndex.get(quickTask.id);
    if (current && !sameTaskChoice(quickTask, current)) focusTaskViewIfLost(rootRef.current);
  }, [quickTask, menuTask, taskIndex]);
  const deletion = useTaskDeleteReview(menuTask, pushToast);
  const taskMenuItems = (task) => {
    const source = sessionContextOf(task).sessionId;
    const actionable = (task.pendingSessions || []).filter((item) => item?.canAct && item.canAnswer?.());
    const signal = signals.get(task.id);
    const primaryArtifact = primaryArtifactOf(artifactsOf(reviewEvidence(task, filters.tools)));
    const ready = awaitsAcceptance(task, signal, primaryArtifact) && unfinishedSubtasks(task) === 0;
    const archivedSource = reviewedNativeLink(task, source) && archiveSessionState(host, source) === "archived";
    const changeFlag = async (flag, message) => {
      try {
        const { data } = await command(flag === "pinned" ? "task.pin" : "task.archive", { id: task.id, [flag]: !task[flag], expectedUpdatedAt: task.updatedAt });
        if (flag === "archived") notifyTaskArchive(task, data, standalone, pushToast, reload);
        else pushToast(message, "info");
        await reload(true);
      } catch (cause) {
        pushToast(cause.message, "error");
        if (cause.status === 409) await reload(true);
      }
    };
    const deleteFromMenu = async () => {
      const reviewed = deletion.begin();
      if (!reviewed) return;
      try {
        const result = await command("task.delete", reviewed);
        setQuickTask((current) => current === quickTask ? null : current);
        notifyTaskDeleted(result, pushToast, () => reload(true), task.title);
        await reload(true);
      } catch (cause) {
        pushToast(t("删除失败：") + cause.message, "error");
        if (cause.status === 409) await reload(true);
      } finally { deletion.finish(); }
    };
    return [
      actionable.length > 0 && { label: t("处理待审批请求"), icon: "alert", run: () => setApprovalKey(actionable[0].key) },
      signal?.versions?.length && { label: deliveryActionLabel(signal.versions[0]), icon: "file",
        run: () => taskActions.version(task, signal.versions[0]) },
      ready && { label: acceptanceActionLabel(task), icon: "check", run: () => acceptTaskQuick(task) },
      { label: t("查看任务详情"), icon: "board", run: () => openTaskDrawer(task.id, false) },
      !task.archived && statusOf(task) !== "done" && { label: t("继续此任务"), icon: "play", run: () => beginContinuation(task, ready ? "verify" : statusOf(task) === "blocked" ? "unblock" : "continue") },
      source && { label: archivedSource ? t("恢复并打开 DSH 会话") : t("打开来源会话"), icon: "chat", run: () => {
        if (archivedSource) openTaskDrawer(task.id, false, null, "restore-session");
        else openAttentionSession(source, task);
      } },
      { label: t("编辑任务"), icon: "edit", run: () => openTaskDrawer(task.id, true) },
      { label: t("复制任务标题"), icon: "copy", run: () => copyWithToast(task.title, t("任务标题"), pushToast) },
      "divider",
      ...(!task.archived ? STATUS_ORDER.filter((status) => status !== statusOf(task)).map((status) => ({
        label: t("移至{0}", [STATUS_META[status].label]), icon: "arrow", run: () => moveTask(task.id, status),
      })) : []),
      "divider",
      { label: task.pinned ? t("取消置顶") : t("置顶任务"), icon: "arrow", run: () => changeFlag("pinned", task.pinned ? t("已取消置顶") : t("已置顶")) },
      { label: task.archived ? t("恢复任务") : t("归档任务"), icon: "archive", run: () => changeFlag("archived") },
      !task.archived && canOfferLinkedArchive(task, host) &&
        { label: t("归档任务和主会话…"), icon: "archive", run: () => openTaskDrawer(task.id, false, null, "archive-session") },
      deletion.item(deleteFromMenu),
    ];
  };

  if (loading && !data && !error) {
    return h(
      "div",
      { ...pageProps, "aria-busy": "true" },
      h(
        "header",
        { className: "sk-header-v3" },
        h("div", { className: "sk-header-main" }, h("h1", { className: "sk-title-v3" }, t("任务看板")), h("p", { className: "sk-stats-v3", role: "status", "aria-live": "polite" }, t("正在加载…"))),
      ),
      h(BoardSkeleton, { narrow: isNarrow, scanning: false }),
    );
  }

  if (error && !data) {
    return h(
      "div",
      pageProps,
      h(
        "header",
        { className: "sk-header-v3" },
        h("div", { className: "sk-header-main" }, h("h1", { className: "sk-title-v3" }, t("任务看板"))),
      ),
      h("div", { className: "sk-start" },
        h("section", { className: "sk-start-card" },
          h("span", { className: "sk-start-icon", "aria-hidden": "true" }, h(Icon, { name: "alert", size: 20 })),
          h("h2", null, t("看板加载失败")),
          h("p", { role: "alert", className: "sk-load-detail" }, error),
          !connectionExpired && h("button", { type: "button", className: "sk-btn primary", "aria-disabled": loading, onClick: (event) => {
            if (loading) return;
            retryTrigger.current = event.currentTarget;
            void reload(false);
          } },
            h(Icon, { name: "refresh", size: 14 }), loading ? t("正在加载…") : t("重试")),
          !connectionExpired && h("p", null, t("看板会自动重试连接。")))),
    );
  }

  const firstUse = (mode === "board" || mode === "today") && !tasks.length && !hasTaskFilters &&
    !filters.workspace && !filters.project && !(sessionId && currentOnly) && !filterOpen;
  const showFilters = taskView && !firstUse;
  const toolCount = firstUse ? 0 : inlineToolCount;
  const scopedStats = taskView;
  const summaryTasks = searchQueue ? visible : collection?.rows ?? visible;
  const scanLastAt = Date.parse(scan.finishedAt || settings.lastScanAt || "") || null;
  // Host 的 scan.message 已是完整结论（含 AI 调用 / 跳过 / 合并等信息），客户端不再拼接。
  const scanOutcomeText =
    scan.state === "done" ? String(scan.message || t("扫描完成：{0}/{1} 个会话", [scan.processed || 0, scan.total || 0])) : "";
  const scanErrorText = scan.state === "error" ? String(scan.error || scan.message || t("未知错误")) : "";
  const scanTitleText =
    scan.state === "done" && Number(scan.aiCalls) > 0 && Number(scan.tokens) > 0 && !/tokens/.test(scanOutcomeText)
      ? `${scanOutcomeText} · ${fmtTokens(scan.tokens)} tokens`
      : scanOutcomeText || scanErrorText;
  const taskCount = scopedStats ? summaryTasks.length : stats.total || tasks.length;
  const versionCount = mode === "today" ? collection.versions.length : 0;
  const totalLabel = mode === "projects" && standalone ? t("在用项目 {0}", [projects.filter(p => !p.archived).length])
    : mode === "artifacts" ? t("文件与引用 {0}", [artifactRows.length])
    : searchQueue ? t("匹配 {0} 项", [taskCount])
    : mode === "attention" && scopedUnlinkedPending.length
      ? t("{0} 项任务 · {1} 条会话", [taskCount, scopedUnlinkedPending.length])
    : versionCount ? t("任务 {0} · 待处理版本 {1}", [taskCount, versionCount])
    : mode === "projects" ? t("工作区 {0} · 在用项目 {1}", [
    workspaces.filter(w => w.included !== false).length, projects.filter(p => !p.archived).length,
  ]) : filters.query.trim() && (mode === "board" || mode === "list") ? t("匹配 {0} 项", [taskCount])
    : taskCount === 1 ? t("1 项") : t("{0} 项", [taskCount]);
  const exportJson = async () => {
    try {
      await downloadExport();
      pushToast(t("已请求下载 JSON，请确认文件已保存。"), "info");
    } catch (cause) {
      pushToast(t("导出失败：") + cause.message, "error");
    }
  };

  const switchSurface = async (next) => {
    const opened = await host.openSurface?.(next, sessionId, surface);
    if (opened || opened === null) return;
    const text = next === "side" ? t("无法打开右侧看板。请先打开一个会话，再重试。") : t("当前环境无法打开此看板形态");
    if (rootRef.current?.isConnected) pushToast(text, "error");
    else floatNoticeStore.set({ text }); // If the original page remounted, its local toast no longer exists.
  };
  const headerTools = standalone ? [] : [
    { id: "settings", label: t("设置"), icon: "settings", run: (event) => openSettings(true, event) },
    { id: "model", label: t("选择模型"), icon: "spark", run: openModel },
    ...Object.entries(SURFACES).filter(([id]) => id !== surface).map(([id, label]) => ({
      id, label: t("打开{0}", [label]), icon: SURFACE_ICONS[id], run: () => switchSurface(id),
    })),
  ];
  const boardMenuItems = [
    ...headerTools.slice(toolCount),
    toolCount < headerTools.length && "divider",
    openInbox && { label: t("会话收件箱"), icon: "chat", run: openInbox },
    mode !== "maintenance" && { label: t("维护与备份"), icon: "refresh", run: () => setMode("maintenance") },
    { label: t("只导出记录 · 明文，不含文件"), icon: "file", run: exportJson },
  ];

  const scanFailed = scan.state === "error";
  const scanInterrupted = scan.state === "idle" && Boolean(scan.startedAt);
  const retryScan = scanFailed || scanInterrupted || scan.cancelled || scan.discoveryIncomplete || scan.resultKind === "partial";
  const previousManual = data.lastManualScan;
  const manualStillVisible = Date.parse(previousManual?.finishedAt || "") >= nowTick - 180000;
  const scanHasChanges = (scan.newTasks || 0) > 0 || (scan.updatedTasks || 0) > 0;
  const outcome = !scan.manual && scan.state === "done" && !retryScan && !scanHasChanges && !backgroundAiAttention && manualStillVisible ? previousManual : scan;
  const retryOutcome = outcome.state === "error" || outcome.cancelled || outcome.discoveryIncomplete || outcome.resultKind === "partial" ||
    (outcome.state === "idle" && Boolean(outcome.startedAt));
  const scanScope = scan.workspaceTitle || t("全部工作区");
  const budgetEmpty = Boolean(settings.aiEnabled && usage?.date === localDateKey(nowTick) &&
    Number.isSafeInteger(settings.dailyAiCallLimit) && settings.dailyAiCallLimit > 0 && usage.budgetUsed >= settings.dailyAiCallLimit);
  const rulesOnly = settings.aiEnabled === false || aiRoute?.ok === false || budgetEmpty;
  const scanLabel = retryScan ? t("重试扫描") : rulesOnly ? t("从近期会话整理任务") : t("扫描会话");
  const retry = (selection) => startScan(selection.mode === "full" ? "full" : "incremental", selection.workspaceId);
  const scanTooltip = scanFailed ? t("上次扫描失败：{0} · 点击重试", [scanErrorText])
    : [rulesOnly ? t("只用本地规则，不调用模型。") : t("AI 扫描"), settings.aiEnabled && aiRoute?.ok === false ? aiRoute.message : "", budgetEmpty ? t("今日分析额度已用完") : "", scanLastAt ? t("上次扫描 {0}", [relTime(scanLastAt)]) : "", scanTitleText].filter(Boolean).join(" · ");
  const outcomeHasChanges = (outcome.newTasks || 0) > 0 || (outcome.updatedTasks || 0) > 0;
  const quietAiIssue = outcome === scan && backgroundAiAttention;
  const aiAttention = manualAiAttention(outcome) || quietAiIssue;
  const recentResult = (outcomeHasChanges || aiAttention) && Date.parse(outcome.finishedAt || "") >= nowTick - 180000;
  // Keep a successful, unchanged startup scan available without leaving
  // a full-width notice across the board for the entire session.
  const emptyStartup = firstUse && !standalone && !outcome.total && !outcome.aiPending && outcome.resultKind === "complete";
  const quietStartup = outcome.first && !outcome.manual && (!firstUse || emptyStartup) && !outcomeHasChanges && !aiAttention &&
    outcome.state === "done" && outcome.finishedAt && outcome.startedAt && outcome.resultKind && !retryOutcome;
  const automaticReceipt = quietStartup || (!outcome.manual && !outcome.first && outcome.mode !== "full" && !retryOutcome);
  const scanResultVisible = mode !== "maintenance" && outcome.startedAt !== dismissedScan &&
    (retryOutcome || (outcome.state === "done" && (outcome.first || outcome.mode === "full" || recentResult)));
  const showAutomaticRefresh = scanResultVisible && automaticReceipt && outcome.startedAt && outcome.resultKind;
  const viewScanTasks = () => setScanDetailsAt(outcome.startedAt);
  const deadlineCounts = { overdue: 0, today: 0 };
  if (surface === "page" && mode === "board" && !showAutomaticRefresh) {
    const today = localDateKey(nowTick);
    for (const task of visible) {
      const kind = deadlineKind(task, today);
      if (kind) deadlineCounts[kind]++;
    }
  }
  const dueShortcut = deadlineCounts.overdue ? t("{0} 项逾期", [deadlineCounts.overdue])
    : deadlineCounts.today ? t("今天到期 {0} 项", [deadlineCounts.today]) : "";
  const statsLine = h("p", { className: "sk-stats-v3", title: mode === "timeline" ? undefined : versionCount || (mode === "attention" && scopedUnlinkedPending.length) ? totalLabel : scopedStats && summaryTasks.length !== tasks.length
    ? t("筛选范围内 {0} 项，共 {1} 项", [summaryTasks.length, tasks.length]) : undefined },
    mode !== "timeline" && h("span", { className: cx("sk-stats-total", mode === "projects" && "is-projects", versionCount > 0 && "has-versions") }, totalLabel),
    dueShortcut ? h("button", { type: "button", className: "sk-deadline-shortcut",
      "data-deadline": deadlineCounts.overdue ? "overdue" : "today",
      "aria-label": dueShortcut + " · " + t("按到期日查看任务"), "data-sk-tip": t("按到期日查看任务"),
      onClick: () => {
        // Keep the exact project, date range, tool filters and search query.
        focusDueList.current = true;
        setListPreset("due"); setListGroup("schedule"); setMode("list");
      } }, h(Icon, { name: "calendar", size: 13 }), h("span", null, dueShortcut), h(Icon, { name: "chevron", size: 11 })) : null,
    showAutomaticRefresh ? h("button", { type: "button", className: "sk-auto-scan-receipt", onClick: viewScanTasks,
      "data-tone":quietAiIssue ? "warn" : undefined,
      title: quietAiIssue ? outcome.message : t("新增 {0} · 更新 {1}", [outcome.newTasks || 0, outcome.updatedTasks || 0]),
      "aria-label": quietStartup ? t("查看本次扫描明细") : quietAiIssue ? t("查看自动扫描的分析问题") : t("查看自动更新明细") },
      quietStartup ? t("未发现变化") : quietAiIssue ? t("分析未完成") : t("自动更新")) : null);
  const scanButton = h(
    "button",
    {
      type: "button",
      className: cx("sk-iconbtn-v3", "sk-scan-button", scanFailed && "is-failed"),
      "data-sk-tip": writeBlock || scanTooltip,
      "aria-label": scanLabel,
      onClick: retryScan ? () => retry(scan) : () => startScan("incremental"),
      disabled: scanBlocked,
    },
    h(Icon, { name: scanFailed ? "alert" : "refresh", size: 15 }),
    retryScan ? h("span", null, t("重试")) : !tightHeader && !compactHeader ? h("span", null, scanLabel) : null,
  );
  const actionIcon = (name, title, onClick, extraClass) =>
    h(
      "button",
      { type: "button", className: cx("sk-iconbtn-v3", extraClass), "data-sk-tip": title, "aria-label": title, onClick },
      h(Icon, { name, size: 15 }),
    );
  const showCaptureLabels = rootWidth >= 1040;
  const chatButton = h("button", { type: "button", className: "sk-iconbtn-v3 sk-capture sk-chat-trigger",
    "aria-label": t("快聊"), "data-sk-tip": t("快聊"), onClick: () => openChat() },
    h(Icon, { name: "chat", size: 15 }), showCaptureLabels && h("span", null, t("快聊")));
  const ideas = data.ideas || [];
  const ideaCount = ideas.filter((idea) => !idea.done).length;
  const ideaLabel = t("灵感便签（I）");
  const ideaButton = h("button", { ref: ideaTrigger, type: "button", "data-sk-tip": ideaLabel,
    className: cx("sk-iconbtn-v3", "sk-capture", "sk-idea-trigger", ideaCount > 0 && "is-populated"), "aria-haspopup": "dialog",
    "aria-label": ideaCount ? t("灵感便签（{0} 条待处理）", [ideaCount]) : t("灵感便签"),
    "aria-keyshortcuts": "I", "aria-expanded": ideasOpen, onClick: () => setIdeasOpen(true) },
    h(Icon, { name: "bulb", size: 16 }), showCaptureLabels && h("span", null, t("灵感便签")), ideaCount > 0 ? h("span", { className: "sk-idea-dot", "aria-hidden": "true" }) : null);
  const newTextButton = h(
    "button",
    { type: "button", className: "sk-btn-primary-v3", onClick: () => openNewTask("backlog"), "data-sk-tip": createdReceipt ? undefined : t("新建任务（n）"), "aria-keyshortcuts": "N", "aria-label": t("新建任务") },
    isNarrow ? t("新建") : t("新建任务"),
  );

  const closeFilters = () => {
    setFilterOpen(false);
    filterRef.current?.querySelector("button")?.focus({ preventScroll: true });
  };
  const searchField = h("div", { className: "sk-search-v3" },
    h(Icon, { name: "search", size: 14 }),
    h("input", { ref: searchRef, "aria-keyshortcuts": "/", "aria-label": standalone ? t("搜索任务或标签") : t("搜索任务、会话或标签"), value: filters.query,
      title: standalone ? t("搜索任务或标签") : t("搜索任务、会话或标签"),
      placeholder: standalone || tightHeader || compactHeader ? t("搜索任务") : t("搜索任务 / 会话 / 标签"),
      onKeyDown: (event) => {
        if (isNarrow && event.key === "Enter" && !isComposingKey(event)) {
          // The native Enter activation would click the newly focused toggle and reopen it.
          event.preventDefault();
          closeFilters();
        }
      }, onChange: (event) => setFilters((value) => ({ ...value, query: event.target.value })) }),
    filters.query ? h("button", { className: "sk-search-clear", type: "button", "aria-label": t("清除搜索"), onClick: () => {
      setFilters((value) => ({ ...value, query: "" }));
      searchRef.current?.focus();
    } }, h(Icon, { name: "close", size: 13 })) : null);
  const headerNode = h("header", { className: "sk-header-v3" },
    h("div", { className: "sk-header-main" },
      surface === "page" ? h("h1", { className: "sk-title-v3", tabIndex: -1, title: scopedStats ? selectedProject?.displayName || selectedProject?.name || selectedWorkspace?.displayTitle || selectedWorkspace?.title : undefined },
        mode === "projects" ? t("项目总览") : mode === "today" ? selectedProject?.displayName || selectedProject?.name || selectedWorkspace?.displayTitle || selectedWorkspace?.title || t("个人工作台") : scopedStats && (selectedProject?.displayName || selectedProject?.name || selectedWorkspace?.displayTitle || selectedWorkspace?.title) || (mode === "board" ? t("任务看板") : VIEW_MODES[mode])) : null,
      !firstUse && mode !== "maintenance" && statsLine),
    h("div", { className: "sk-header-actions" },
      !isNarrow && showFilters && mode !== "artifacts" ? searchField : null,
      standalone || scanRunning || (firstUse && !retryScan) ? null : scanButton, !standalone && chatButton, ideaButton,
      !canCreate || !taskView || mode === "today" || firstUse || selectedProject?.archived ? null : surface === "side"
        ? actionIcon("plus", t("新建任务"), () => openNewTask("backlog"), "is-primary")
        : newTextButton,
      toolCount > 0 && h("div", { className: "sk-header-utilities" }, headerTools.slice(0, toolCount).map((tool, index) =>
        h("button", { key: tool.id, type: "button", className: "sk-iconbtn-v3", "aria-label": tool.label,
          "aria-haspopup": tool.id === "model" || tool.id === "settings" ? "dialog" : undefined,
          "data-sk-header-tool": index, "data-sk-tip": tool.label, onClick: tool.run }, h(Icon, { name: tool.icon, size: 15 })))),
      h(QuickMenuButton, { label: t("更多看板操作"), expanded: Boolean(moreAnchor), onOpen: setMoreAnchor }),
      moreAnchor ? h(QuickMenu, { anchor: moreAnchor, items: boardMenuItems, label: t("更多看板操作"), onClose: () => setMoreAnchor(null) }) : null));

  const viewSwitch = boardNavigation({ mode, setMode, attentionCount, fullViews, firstUse });
  const includedWorkspaces = workspaces.filter((workspace) => workspace.included !== false);
  const workspaceSelect = (className) => h("select", {
    className, "aria-label": t("按工作区筛选"), value: filters.workspace,
    title: workspaces.find((workspace) => workspace.id === filters.workspace)?.title || t("全部工作区"),
    onChange: (event) => setFilters((value) => ({ ...value, workspace: event.target.value })),
  }, h("option", { value: "" }, t("全部工作区")),
  includedWorkspaces.map((workspace) => h("option", { key: workspace.id, value: workspace.id }, workspace.displayTitle || workspace.title)));
  const showProjectFilter = projects.length > 0 || filters.project === "__none";
  const scopeValue = filters.project || (filters.workspace ? `ws:${filters.workspace}` : "");
  const selectScopeValue = (scope) => {
    if (!scope) {
      clearScope();
      return;
    }
    setFilters((value) => ({ ...value, workspace: scope.startsWith("ws:") ? scope.slice(3) : "",
      project: scope.startsWith("ws:") ? "" : scope }));
  };
  const discoveryScope = selectedProject ? "project:" + selectedProject.id :
    !filters.project && selectedWorkspace && selectedWorkspace.included !== false ? "ws:" + selectedWorkspace.id : "";
  const boundWorkspace = selectedProject ? workspaces.find((w) => w.id === selectedProject.workspaceId) : selectedWorkspace;
  const knownConnections = data?.localSources || [];
  const scopedConnections = knownConnections.filter((c) => c.scope === discoveryScope);
  const visibleConnections = scopedConnections.filter((c) => !c.paused);
  const localSessionsLabel = visibleConnections.length ? t("查看本地会话") : scopedConnections.length ? t("管理连接") : t("本地工具");
  const directory = boundWorkspace?.included !== false ? boundWorkspace?.path : "";
  const discoveryDirectories = [...new Set([directory, ...scopedConnections.map((c) => c.directory)].filter(Boolean))];
  const supportsAutoImport = data?.capabilities?.sourceAutoImport === true;
  const openLocalSessions = !standalone && discoveryScope && !selectedProject?.archived &&
    (surface !== "side" || (mode === "board" && !(sessionId && currentOnly))) ? () => setLocalScope({
    scope: discoveryScope, name: selectedProject?.displayName || selectedProject?.name || selectedWorkspace?.displayTitle || selectedWorkspace?.title, directory: directory || "",
  }) : null;
  const hiddenByTime = !visible.length && filteredTasks.length > 0 && filters.activity !== "all";
  const historyCount = hiddenByTime && filters.activity === "recent" ? filteredTasks.length : 0;
  const emptySearch = !visible.length && !!filters.query.trim() && !hiddenArchived && !hiddenByTime &&
    (searchQueue || mode === "board" || (mode === "list" && !listPreset && listGroup !== "schedule"));
  const recovery = emptySearch && (searchRecovery(tasks, filters, historicalIds, sessionId, currentOnly,
    mode === "list" ? scanTaskIds : null, matchesSearch) ||
    archiveSearchRecovery(tasks, matchesBoardTask, filters, historicalIds));
  const emptyHelp = emptySearch ? recovery?.help || t("换个关键词，或清除搜索后再试。") :
    filters.query.trim() && !hiddenArchived && !hiddenByTime ? t("换个关键词，或清除筛选条件后再试。") : null;
  const emptyText = hiddenArchived ? t("当前范围内匹配的任务都已归档。") : hiddenByTime ? (historyCount ? t("当前范围没有近期任务") : t("当前范围没有历史任务"))
    : sessionId && currentOnly && !hasTaskFilters ? t("当前会话还没有关联任务") : t("没有匹配的任务");
  const emptyAction = hiddenArchived ? { label: searchQueue ? t("在列表查看归档匹配（{0}）", [hiddenArchived]) : t("显示归档任务（{0}）", [hiddenArchived]), run: revealArchived } : hiddenByTime ? {
    label: historyCount ? t("查看历史任务（{0}）", [historyCount]) : t("查看近期任务（{0}）", [filteredTasks.length]),
    run: (event) => { rememberRecovery(event); setFilters((value) => ({ ...value, activity: historyCount ? "history" : "recent" })); },
  } : emptySearch ? { label: recovery?.label || t("清除关键词"), run: event => {
    rememberRecovery(event);
    if (searchQueue && recovery?.patch?.showArchived) return openMatches(event, recovery.patch);
    setFilters(current => ({ ...current, ...(recovery?.patch || { query: "" }) }));
  } } : hasTaskFilters ? { label: t("清空筛选"), run: (event) => { rememberRecovery(event); clearFilters(); } }
    : sessionId && currentOnly ? { label: t("查看看板全部任务"), run: (event) => { rememberRecovery(event); setCurrentOnly(false); } } : null;
  const otherMatches = searchQueue && visible.length > collection.rows.length ? h(OtherMatches, {
    preview: otherTaskMatches(visible, collection.rows), total: visible.length, count: visible.length - collection.rows.length,
    mode, scopeContext: filters, onList: openMatches, onOpen: task => openTaskDrawer(task.id, false, null, null, task),
  }) : null;
  const scanFoundNothing = scan.state === "done" && !scan.cancelled && !retryScan &&
    !scan.newTasks && !scan.updatedTasks && !scanPending && (scan.workspaceId || null) === (filters.workspace || null);
  const showProjectOverview = mode === "board" &&
    (openLocalSessions || (standalone && selectedProject && !selectedProject.archived));
  const scanWorkspace = boundWorkspace?.included !== false ? boundWorkspace?.id : null;
  const columnDraftKey = (status) => JSON.stringify([scopeValue, filters.workspace || scanWorkspace || "", currentOnly ? sessionId || null : null, status]);
  const quickCreateTask = async (status, title, intent) => {
    if (!canCreate || selectedProject?.archived || (filters.project && filters.project !== "__none" && !selectedProject)) return false;
    try {
      const { data: task } = await createManualCard(intent, {
        title,
        status,
        priority: "P2",
        workspaceId: filters.workspace || scanWorkspace || undefined,
        projectId: selectedProject && !selectedProject.archived ? selectedProject.id : "",
        sessionId: currentOnly ? sessionId : undefined,
      }, data);
      await finishCreatedCard(task);
      return true;
    } catch (cause) {
      pushToast(t("创建失败：{0}", [cause.message]), "error");
      return false;
    }
  };
  const activeFilterPills = [];
  if (filters.project && filters.workspace) activeFilterPills.push({ key: "workspace", label: t("工作区：{0}", [selectedWorkspace?.title || filters.workspace]), clear: () => setFilters((v) => ({ ...v, workspace: "" })) });
  if (filters.priority) activeFilterPills.push({ key: "priority", label: t("优先级：{0}", [priorityOption(filters.priority)]), clear: () => setFilters((v) => ({ ...v, priority: "" })) });
  if (filters.source) activeFilterPills.push({ key: "source", label: filters.source === "ai" ? t("自动建卡") : t("手动建卡"), clear: () => setFilters((v) => ({ ...v, source: "" })) });
  if (filters.tag) activeFilterPills.push({ key: "tag", label: t("标签：{0}", [filters.tag]), clear: () => setFilters((v) => ({ ...v, tag: "" })) });
  if (filters.hiddenTags.length) activeFilterPills.push({ key: "hiddenTags",
    label: filters.onlyHidden ? t("只看已隐藏：{0}", [filters.hiddenTags.join(listSeparator())]) : t("已隐藏：{0}", [filters.hiddenTags.join(listSeparator())]),
    clear: () => setFilters(value => ({ ...value, hiddenTags: [], onlyHidden: false })) });
  if (filters.tools.length) activeFilterPills.push({ key: "tools", label: t("工具：{0}", [filters.tools.map((id) => toolNameOf(id)).join(" · ")]), clear: () => setFilters((v) => ({ ...v, tools: [] })) });
  if (filters.running) activeFilterPills.push({ key: "running", label: t("仅运行中"), clear: () => setFilters((v) => ({ ...v, running: false })) });
  if (filters.showArchived) activeFilterPills.push({ key: "archived", label: filters.onlyArchived ? t("只看归档") : t("含归档"), clear: () => setFilters((v) => ({ ...v, showArchived: false, onlyArchived: false })) });
  if (isNarrow && filters.query.trim()) activeFilterPills.push({ key: "query", label: t("搜索：{0}", [clip(filters.query.trim(), 16)]), clear: () => setFilters((v) => ({ ...v, query: "" })) });
  const activeFilterCount = activeFilterPills.length;
  const shownPills = mode === "projects" ? activeFilterPills.filter(pill => pill.key === "hiddenTags") : activeFilterPills;
  // Count the current presentation, not the board total: list presets and the
  // selected output type can narrow it further. Timeline counts events, not cards.
  const filterResult = mode === "timeline" ? "" : mode === "artifacts" ? totalLabel
    : searchQueue || versionCount || (mode === "attention" && scopedUnlinkedPending.length) ? totalLabel
    : t("匹配任务：{0}", [summaryTasks.length]);
  const clearFromControl = (event, inPanel) => {
    if (event.detail === 0) {
      const next = inPanel ? (isNarrow && mode !== "artifacts" ? searchRef.current : filterRef.current?.querySelector(".sk-filter-done")) :
        filterRef.current?.querySelector("button");
      next?.focus({ preventScroll: true });
    }
    clearFilters();
  };
  const drawerIndex = drawerId ? orderedDrawerIds.indexOf(drawerId) : -1;
  const prevDrawerTaskId = drawerIndex > 0 ? orderedDrawerIds[drawerIndex - 1] : null;
  const nextDrawerTaskId = drawerIndex >= 0 && drawerIndex < orderedDrawerIds.length - 1 ? orderedDrawerIds[drawerIndex + 1] : null;
  const hasNonEmptyCol = STATUS_ORDER.some((status) => (byStatus[status] || []).length > 0);
  const mediumCols = tier === "medium" || (rootWidth > 0 && rootWidth < 980);
  const boardColTemplate = hasNonEmptyCol
    ? STATUS_ORDER.map((status) => {
        if (status === "done" && doneCollapsed) return "max-content";
        if (mediumCols) return (byStatus[status] || []).length > 0 ? "minmax(188px,1.2fr)" : "minmax(144px,0.6fr)";
        return (byStatus[status] || []).length > 0 ? "minmax(220px,1.25fr)" : "minmax(172px,0.6fr)";
      }).join(" ")
    : undefined;
  const retryFailedSessions = (startedAt, id) =>
    runScanCommand("scan.retry", { startedAt, id }, message => t("扫描失败：{0}", [message]),
      () => setScanDetailsAt(current => current === startedAt ? null : current));
  const widenTimeRange = () => setFilters((value) => ({ ...value, activity: "all" }));
  const projectAllTasks = showProjectOverview ? projectInventory.filter((task) => !task.archived &&
    (selectedProject ? task.projectId === selectedProject.id : task.workspaceId === selectedWorkspace.id)) : [];
  const projectTasks = showProjectOverview ? reviewTasks.filter(task => !task.archived) : [];
  const historicalOpen = showProjectOverview && filters.activity === "recent" ? filteredTasks.reduce((n, task) =>
    n + Number(historicalIds.has(task.id) && !task.archived && statusOf(task) !== "done"), 0) : 0;
  const todayProject = mode === "today" && selectedProject && !selectedProject.archived &&
    visible.some(task => !task.archived && task.projectId === selectedProject.id);
  const reviewSnapshot = () => (showProjectOverview || todayProject) && projectReviewSnapshot({ scope: discoveryScope, tasks: reviewTasks,
    now: Date.now(), signals, dueDate: selectedProject?.dueDate });
  const portfolioSnapshot = () => portfolioReviewSnapshot(portfolio, signals, Date.now());
  const projectStripSummary = showProjectOverview ? projectSnapshot(projectTasks, signals) : null;
  const scopeDone = projectAllTasks.reduce((n, task) => n + Number(statusOf(task) === "done"), 0);
  const projectStripTotal = { done: scopeDone, open: projectAllTasks.length - scopeDone };
  const projectHomeOpen = projectHomeExpanded?.scope === discoveryScope
    ? projectHomeExpanded.open
    : Boolean(surface === "page" && !isNarrow && projectTasks.length === 0 && visibleConnections.length > 0);
  const scopeMatches = projectTasks.length;
  const projectStripTools = showProjectOverview ? [...new Set(visibleConnections.map((c) => toolNameOf(c.tool)))] : [];

  const startCard = !tasks.length && (mode === "board" || (!standalone && firstUse && surface === "page")) && (
    scanRunning ? h(BoardSkeleton, { narrow: isNarrow, scanning: true }) : h(
      "div", { className: "sk-start" },
      h("section", { className: "sk-start-card" },
        h("span", { className: "sk-start-icon", "aria-hidden": "true" }, h(Icon, { name: "board", size: 20 })),
        h("h2", { tabIndex: -1 }, t("看板还没有任务")),
        h("p", null, scanFoundNothing && !quietStartup ? t("本次扫描没有找到可建卡的会话。") :
          canCreate ? (mode === "today" ? t("打开完整表单可选择项目、添加备注和验收条件。") : t("只需写个标题，项目和日期可以以后再补。")) : t("看板存储暂不可写")),
        h("div", { className: "sk-start-actions" },
          canCreate && !selectedProject?.archived
            ? h("button", { type: "button", className: "sk-btn primary", "aria-haspopup": "dialog", "aria-keyshortcuts": "N",
                onClick: () => openNewTask("backlog", "", mode === "today" ? () => setMode("board") : undefined) }, h(Icon, { name: "plus", size: 14 }), t("写下第一件事")) : null,
          mode === "board" && openInbox && h("button", { type: "button", className: "sk-btn", "aria-haspopup": "dialog", onClick: openInbox },
            t("从会话挑选"))),
        !standalone && ((canCreate && !retryScan) || (surface === "page" && !scopeValue)) ? h("details", { className: "sk-start-scan" },
          h("summary", null, t("更多导入方式")),
          quietStartup && showAutomaticRefresh ? h("button", { type: "button", className: "sk-text", onClick: viewScanTasks },
            t("查看本次扫描明细")) : null,
          canCreate && !retryScan ? h("div", null,
            h("p", null, t("在运行 DSH 的设备上读取近期会话，可能自动创建或更新任务。")),
            h("p", null, rulesOnly ? t("只用本地规则，不调用模型。") : t("已启用 AI，可能向所选模型发送会话内容。")),
            h("button", { type: "button", className: "sk-btn", disabled: scanBlocked, onClick: () => startScan("incremental", scanWorkspace) },
              h(Icon, { name: "refresh", size: 14 }), t("扫描近期会话"))) : null,
          surface === "page" && !scopeValue
            ? h("button", { type: "button", className: "sk-text sk-start-projects", onClick: () => setMode("projects") }, t("从项目连接本地工具")) : null) : null)));


  const notifications = h("div", { className: "sk-toasts", "data-drawer": !!drawerTask || undefined,
    role: "status", "aria-live": "polite", "aria-atomic": "false" },
    toasts.map(toast => h(ToastNotice, { key: toast.id, toast })));

  return h(
    "div",
    { ...pageProps, "data-tick": nowTick },
    headerNode,
    liveApprovals.actionable.length > 0
      ? h("div", { className: "sk-approval-banner", role: "region", "aria-label": t("待审批权限请求") },
          h("span", { className: "sk-approval-dot", "aria-hidden": "true" }),
          h("div", { className: "sk-approval-banner-text" },
            h("strong", null, t("{0} 项待审批", [liveApprovals.actionable.length])),
            (scopeValue || (sessionId && currentOnly)) ? h("span", { className: "sk-approval-scope" }, t("全部会话")) : null,
            h("span", { className: "sk-approval-banner-preview", title: liveApprovals.actionable[0].headline || liveApprovals.actionable[0].title },
              [liveApprovals.actionable[0].taskTitle || liveApprovals.actionable[0].title,
                liveApprovals.actionable[0].toolName || liveApprovals.actionable[0].subject?.name,
                liveApprovals.actionable[0].headline].filter(Boolean).join(" · "))),
          h("div", { className: "sk-approval-banner-actions" },
            liveApprovals.actionable.length === 1
              ? h("button", { type: "button", className: "sk-btn ghost", onClick: () => openAttentionSession(liveApprovals.actionable[0].id) }, t("打开会话"))
              : null,
            h("button", { type: "button", className: "sk-btn primary", "aria-haspopup": "dialog", onClick: () => setApprovalKey(liveApprovals.actionable[0].key) }, t("查看请求"))))
      : null,
    createdReceipt && createdReceipt.phase !== "checking" ? h("div", { className: "sk-board-notice sk-create-receipt" },
      h("span", { role: "status", style: { minWidth: 0, overflowWrap: "anywhere" } },
        createdReceipt.phase === "waiting" ? t("已创建「{0}」，等待看板刷新。", [clip(createdReceipt.title, 60)]) :
        !canOpenReceipt ? t("刚创建的任务已不在看板中。") :
        mode === "today" && createdReceipt.phase === "view" && collection.upcoming?.some(task => task.id === receiptTask.id)
          ? t("已记下「{0}」，{1} 到期。", [clip(receiptTask.title, 60), receiptTask.dueDate]) :
        mode === "projects" ? t("「{0}」已加入「{1}」。", [clip(receiptTask.title, 60), receiptDestination]) :
        createdReceipt.phase === "filtered"
          ? t("「{0}」已加入「{1}」，不在当前筛选结果中。", [clip(receiptTask.title, 60), receiptDestination])
          : t("「{0}」已加入「{1}」，当前页面未显示。", [clip(receiptTask.title, 60), receiptDestination])),
      canOpenReceipt
        ? h("button", { type: "button", className: "sk-btn", onClick: () => openTaskDrawer(createdReceipt.id, false, null, null, createdReceipt) }, t("打开任务")) : null,
      createdReceipt.phase === "waiting" ? h("button", { type: "button", className: "sk-btn", onClick: () => readCreatedCard(createdReceipt) }, t("刷新看板")) : null,
      h("button", { type: "button", className: "sk-text", onClick: (event) => {
        if (event.detail === 0) rootRef.current?.querySelector(".sk-btn-primary-v3,.sk-header-actions .is-primary,.sk-view-switch button,.sk-view-picker")?.focus({ preventScroll: true });
        setCreatedReceipt((current) => current?.key === createdReceipt.key ? null : current);
      } }, t("关闭创建提示"))) : null,
    mode === "list" && scanTaskIds ? h("div", { className: "sk-board-notice" }, t("仅显示本轮变更的任务"),
      h("button", { className: "sk-text", type: "button", onClick: () => setScanTaskIds(null) }, t("清除扫描筛选"))) : null,
    h("div", { className: "sk-sr-only", role: "status", "aria-live": "polite", "aria-atomic": "true" }, scanAnnounce),
    scanProgress ? h("div", { className: "sk-board-notice sk-scan-banner is-scanning" },
      h("span", { className: "sk-scan-spinner", "aria-hidden": "true" }),
      h("strong", null, scan.workspaceTitle ? t("扫描 {0}", [scanScope]) : scanHeading),
      h("span", { className: "sk-scan-label" }, scanProgress.label),
      rulesOnly && !scan.cancelling && scan.phase !== "ai"
        ? h("small", { className: "sk-scan-mode" }, t("本地规则模式")) : null,
      h("progress", { className: cx("sk-scan-progress", !scanProgress.total && "is-indeterminate"), "aria-label": scanProgress.label,
        max: scanProgress.total || 1, value: scanProgress.total ? scanProgress.value : undefined }),
      h("button", { className: "sk-btn", type: "button", disabled: scanBusy || scan.cancelling, onClick: cancelScan }, t("取消扫描")))
      : scanResultVisible && !automaticReceipt
        ? h("div", {
            className: "sk-board-notice sk-scan-result",
            "data-tone": outcome.state === "error" ? "error" : (retryOutcome || aiAttention || outcome.cancelled) ? "warn" : "done",
            role: outcome.state === "error" ? "alert" : undefined,
          },
          h("div", { className: "sk-scan-result-copy" },
            h("span", { className: "sk-scan-result-icon", "aria-hidden": "true" }, h(Icon, { name: outcome.state === "error" || retryOutcome || aiAttention ? "alert" : "check", size: 13 })),
            h("strong", null, outcome.workspaceTitle || t("全部工作区")), h("span", null, outcome.message || scanAnnounce),
            outcome.state === "done" && !outcome.cancelled ? h("small", null, t("新增 {0} · 更新 {1}", [outcome.newTasks || 0, outcome.updatedTasks || 0])) : null),
          h("div", { className: "sk-inline-actions" },
            aiAttention && outcome.aiFallbackReason ? h("button", { className: "sk-btn", type: "button", onClick: openModel }, t("选择模型")) : null,
            aiAttention && ["daily", "budget"].includes(outcome.aiDeferredReason) ? h("button", { className: "sk-btn", type: "button", onClick: (event) => openSettings("ai", event) }, t("查看分析设置")) : null,
            retryOutcome && !outcome.retryOf ? h("button", { className: "sk-btn", type: "button", onClick: () => retry(outcome), disabled: scanBlocked }, t("重试扫描")) : null,
            outcome.finishedAt && outcome.resultKind ? h("button", { className: "sk-btn", type: "button", onClick: viewScanTasks }, t("查看明细")) : null,
            h("button", { className: "sk-text", type: "button", onClick: () => setDismissedScan(outcome.startedAt) }, t("收起提示")))) : null,
    error
      ? h(
          "div",
          { className: "sk-banner", role: "alert" },
          h(Icon, { name: "alert", size: 13 }),
          h("span", { className: "grow" }, t("连接异常：{0}（看板显示上一次数据）", [error])),
          !connectionExpired && h("button", { type: "button", className: "sk-btn ghost sk-btn-tight", onClick: () => reload(false) }, t("重试")),
        )
      : null,
    h(
      "div",
      { className: cx("sk-slimbar", fullViews && rootWidth < 760 && "has-view-row", mode === "projects" && "is-project-view", isNarrow && rootWidth > 0 && rootWidth < 420 && "is-small-pane") },
      viewSwitch,
      (showFilters || (firstUse && (showProjectFilter || includedWorkspaces.length))) && (!standalone || showProjectFilter) ? h(
            "span",
            { className: "sk-ws-picker" },
            h("select", { className: "sk-select sk-ws-select", "aria-label": (standalone ? t("按项目筛选") : t("按项目或工作区筛选")), title: selectedProject?.displayName || selectedProject?.name || selectedWorkspace?.displayTitle || selectedWorkspace?.title || (standalone ? t("按项目筛选") : t("按项目或工作区筛选")), value: scopeValue,
              onChange: (event) => selectScopeValue(event.target.value) },
              h("option", { value: "" }, t("全部范围")),
              includedWorkspaces.length ? h("optgroup", { label: t("工作区") }, includedWorkspaces
                .map((workspace) => h("option", { key: workspace.id, value: `ws:${workspace.id}` }, workspace.displayTitle || workspace.title))) : null,
              showProjectFilter ? h("optgroup", { label: t("项目") },
                projects.map((project) => h("option", { key: project.id, value: project.id }, (project.displayName || project.name) + (project.archived ? t("（已归档）") : ""))),
                h("option", { value: "__none" }, t("未归入自建项目"))) : null),
            h(Icon, { name: "chevronDown", size: 12, className: "sk-ws-caret" }),
          ) : null,
      openLocalSessions && !showProjectOverview && !["projects", "maintenance"].includes(mode)
        ? h("button", { type: "button", className: "sk-slim-icon", onClick: openLocalSessions },
            localSessionsLabel) : null,
      showFilters && (!standalone || mode === "timeline") ? h("span", { className: "sk-ws-picker sk-activity-picker" },
          h("select", { className: "sk-select sk-ws-select", "aria-label": t("任务时间范围"),
            value: filters.activity, title: filters.activity === "recent" ? t("近期：最近 {0} 天", [settings.initialDays || DEFAULT_INITIAL_DAYS]) : ACTIVITY_RANGES[filters.activity],
            onChange: (event) => setFilters((value) => ({ ...value, activity: event.target.value })) },
            Object.entries(ACTIVITY_RANGES).map(([id, label]) => h("option", { key: id, value: id }, label))),
          h(Icon, { name: "chevronDown", size: 12, className: "sk-ws-caret" })) : null,
      taskView && sessionId ? h("button", { type: "button", className: "sk-slim-icon sk-session-scope", "aria-pressed": currentOnly,
        title: currentOnly ? t("当前会话，点击查看全部会话") : t("全部会话，点击仅看当前会话"),
        onClick: () => setCurrentOnly((value) => !value),
      }, currentOnly ? t("当前会话") : t("全部会话")) : null,
      showFilters && h(
        "div",
        { className: "sk-filter-wrap", ref: filterRef },
        h(
          "button",
          {
            type: "button",
            className: cx("sk-slim-icon", activeFilterCount > 0 && "is-on"),
            "aria-expanded": filterOpen,
            "aria-controls": filterOpen ? filterPanelId : undefined,
            "aria-label": isNarrow ? t("搜索与筛选任务") : t("筛选任务"),
            onClick: () => setFilterOpen((value) => !value),
            title: isNarrow ? t("搜索与筛选任务") : t("筛选任务"),
          },
          h(Icon, { name: "filter", size: 14 }),
          isNarrow ? t("搜索与筛选") : t("筛选"),
          activeFilterCount > 0 ? h("span", { className: "sk-filter-count" }, activeFilterCount) : null,
        ),
        filterOpen
          ? h(
              "div",
              { className: "sk-filter-popover", id: filterPanelId, role: "group", "aria-label": t("筛选条件") },
              isNarrow && mode !== "artifacts" ? h("div", { className: "sk-filter-search" }, searchField) : null,
              h("div", { className: "sk-filter-choices" }, filters.project && includedWorkspaces.length > 0 ? h("label", { className: "sk-field" }, t("工作区"), workspaceSelect("sk-select")) : null,
              !(standalone && mode === "today") && h("div", { className: "sk-filter-row", role: "group", "aria-label": t("状态") },
                h("div", { className: "sk-filter-label" }, t("状态")),
                h("div", { className: "sk-filter-chips" },
                  !standalone && h("button", { type: "button", className: cx("sk-chip", filters.running && "on"),
                    "aria-pressed": filters.running, "aria-label": t("仅看运行中的任务（{0} 项）", [runningCount]),
                    onClick: () => setFilters((value) => ({ ...value, running: !value.running })) }, t("仅运行中"), " · ", runningCount),
                  mode !== "today" && h("button", { type: "button", className: cx("sk-chip", filters.showArchived && "on"),
                    "aria-pressed": filters.showArchived,
                    onClick: () => setFilters((value) => ({ ...value, showArchived: !value.showArchived, onlyArchived: false })) }, t("含归档")))),
              toolOptions.length > 1 || filters.tools.length ? h("div", { className: "sk-filter-row", role: "group", "aria-label": t("按工具筛选") },
                h("div", { className: "sk-filter-label" }, t("工具 · 可多选")),
                h("div", { className: "sk-filter-chips" },
                  h("button", { type: "button", className: cx("sk-chip", !filters.tools.length && "on"), "aria-pressed": !filters.tools.length,
                    onClick: () => setFilters((value) => ({ ...value, tools: [] })) }, t("全部工具")),
                  toolOptions.map((key) => h("button", { key, type: "button", className: cx("sk-chip", filters.tools.includes(key) && "on"),
                    "aria-pressed": filters.tools.includes(key), onClick: () => setFilters((value) => ({ ...value,
                      tools: value.tools.includes(key) ? value.tools.filter((id) => id !== key) : [...value.tools, key],
                    })) }, toolNameOf(key))))) : null,
              h(
                "div",
                { className: "sk-filter-row" },
                h("div", { className: "sk-filter-label" }, t("优先级")),
                h(
                  "div",
                  { className: "sk-filter-chips" },
                  h("button", { type: "button", "aria-pressed": !filters.priority, className: cx("sk-chip", !filters.priority && "on"), onClick: () => setFilters((value) => ({ ...value, priority: "" })) }, t("全部")),
                  PRIORITY_ORDER.map((priority) =>
                    h(
                      "button",
                      { key: priority, type: "button", "aria-pressed": filters.priority === priority, className: cx("sk-chip", filters.priority === priority && "on"), onClick: () => setFilters((value) => ({ ...value, priority: value.priority === priority ? "" : priority })) },
                      priorityOption(priority),
                    ),
                  ),
                ),
              ),
              !standalone && h(
                "div",
                { className: "sk-filter-row" },
                h("div", { className: "sk-filter-label" }, t("建卡方式")),
                h(
                  "div",
                  { className: "sk-filter-chips" },
                  h("button", { type: "button", "aria-pressed": !filters.source, className: cx("sk-chip", !filters.source && "on"), onClick: () => setFilters((value) => ({ ...value, source: "" })) }, t("全部")),
                  h("button", { type: "button", "aria-pressed": filters.source === "ai", className: cx("sk-chip", filters.source === "ai" && "on"), onClick: () => setFilters((value) => ({ ...value, source: value.source === "ai" ? "" : "ai" })) }, t("自动建卡")),
                  h("button", { type: "button", "aria-pressed": filters.source === "manual", className: cx("sk-chip", filters.source === "manual" && "on"), onClick: () => setFilters((value) => ({ ...value, source: value.source === "manual" ? "" : "manual" })) }, t("手动")),
                ),
              ),
              tags.length
                ? h(
                    "div",
                    { className: "sk-filter-row" },
                    h("div", { className: "sk-filter-label" }, t("标签")),
                    tags.length <= 10
                      ? h(OptionPills, {
                          label: t("按标签筛选"),
                          value: filters.tag,
                          compact: true,
                          onChange: selectTag,
                          options: [{ value: "", label: t("全部") }, ...tags.map((tag) => ({ value: tag, label: tag }))],
                        })
                      : h(
                          "select",
                          { className: "sk-select sk-select-full", "aria-label": t("按标签筛选"), value: filters.tag, onChange: (event) => selectTag(event.target.value) },
                          h("option", { value: "" }, t("全部标签")),
                          tags.map((tag) => h("option", { key: tag, value: tag }, tag)),
                        ),
                  )
                : null,
              tags.length || filters.hiddenTags.length ? h("div", { className: "sk-filter-row" },
                h("label", { className: "sk-filter-label" }, t("隐藏带有以下标签的任务"),
                  h("select", { className: "sk-select sk-select-full", "aria-label": t("选择要隐藏的标签"), value: "",
                    onChange: event => { if (event.target.value) toggleHiddenTag(event.target.value); } },
                    h("option", { value: "" }, t("选择要隐藏的标签")),
                    tags.filter(tag => !hiddenTagSet.has(tag)).map(tag => h("option", { key: tag, value: tag }, tag)))),
                surface === "page" ? h("span", { className: "sk-note-tiny" }, t("悬浮看板同步隐藏，审批和提问仍会提醒。")) : null,
                filters.hiddenTags.length ? h("div", { className: "sk-hidden-tags" }, filters.hiddenTags.map(tag =>
                  h("button", { type: "button", className: "sk-filter-pill", key: tag, "aria-label": t("恢复显示：{0}", [tag]),
                    onClick: () => toggleHiddenTag(tag) }, h("span", null, tag), h(Icon, { name: "close", size: 11 })))) : null) : null),
              h(
                "div",
                { className: "sk-filter-foot" },
                filterResult ? h("span", { role: "status", "aria-atomic": true, className: "sk-filter-result" }, filterResult) : null,
                hasTaskFilters ? h("button", { type: "button", className: "sk-clear", onClick: event => clearFromControl(event, true) }, t("清空筛选")) : null,
                h("button", { type: "button", className: "sk-btn primary sk-filter-done", onClick: closeFilters }, t("完成")),
              ),
            )
          : null,
      ),
    ),
    shownPills.length > 0 && mode !== "maintenance" ? h("div", { className: "sk-active-filters", role: "region", "aria-label": t("已启用筛选") },
      shownPills.map((pill) => {
        const label = t("移除筛选：{0}", [pill.label]);
        return h("button", { key: pill.key, type: "button", className: "sk-filter-pill",
          "data-sk-archive-filter": pill.key === "archived" ? "" : undefined, "aria-label": label, title: label,
          onClick: (event) => {
            if (event.detail === 0) filterRef.current?.querySelector("button")?.focus({ preventScroll: true });
            pill.clear();
          } }, h("span", null, pill.label), h(Icon, { name: "close", size: 11 }));
      }),
      filters.showArchived && mode !== "projects" && (filters.onlyArchived || tasks.some(task => task.archived)) ?
        h("button", { type: "button", className: "sk-text", onClick: () => setFilters(value => ({ ...value, onlyArchived: !value.onlyArchived })) },
          filters.onlyArchived ? t("同时显示未归档") : t("只看归档")) : null,
      filters.hiddenTags.length ? h("button", { type: "button", className: "sk-text",
        onClick: () => setFilters(value => ({ ...value, onlyHidden: !value.onlyHidden })) },
        filters.onlyHidden ? t("返回常规任务") : t("只看已隐藏")) : null,
      mode !== "projects" && !(shownPills.length === 1 && shownPills[0].key === "query")
        ? h("button", { type: "button", className: "sk-clear", onClick: event => clearFromControl(event, false) }, t("清空筛选")) : null) : null,
    showProjectOverview ? h("section", { className: "sk-project-fold", "aria-label": t("项目概览") },
      h("div", { className: "sk-project-strip" },
        h("button", { type: "button", className: "sk-project-strip-meta", "aria-expanded": projectHomeOpen, "aria-controls": projectHomeId,
          "aria-label": projectHomeOpen ? t("收起项目概览") : t("展开项目概览"), "aria-describedby": projectHomeId + "-summary",
          onClick: () => setProjectHomeExpanded({ scope: discoveryScope, open: !projectHomeOpen }) },
          h(Icon, { name: "chevron", size: 12, className: "sk-project-strip-chevron" }),
          h("span", { className: "sk-project-strip-label" }, t("项目概览")),
          h("span", { className: "sk-overview-counts", id: projectHomeId + "-summary" },
            h("strong", null, t("总计 {0} 项未完成 · {1} 项完成", [projectStripTotal.open, projectStripTotal.done])),
            scopeMatches !== projectStripTotal.open + projectStripTotal.done ? h("small", null, t("筛选内 {0} 项未归档任务", [scopeMatches])) : null,
            projectStripSummary.running ? h("span", { className: "sk-run-label" }, t("{0} 项运行中", [projectStripSummary.running])) : null)),
        h("div", { className: "sk-project-strip-actions" },
          projectStripSummary.attention.length > (projectHomeOpen ? 1 : 0) ? h("button", { type: "button", className: "sk-btn sk-overview-attention",
            onClick: () => setMode("attention") },
            t("{0} 项待处理", [projectStripSummary.attention.length])) : null,
          selectedProject && !selectedProject.archived && canCreate && data?.capabilities?.projectPlan &&
            h("button", { type: "button", className: "sk-btn", "aria-haspopup": "dialog", onClick: () => setPlanningProject(selectedProject) },
              h(Icon, { name: "spark", size: 14 }), t("拆分项目")),
          selectedProject && h("button", { type: "button", className: "sk-btn sk-project-memory",
            "aria-haspopup": "dialog", onClick: () => setMemoryId(selectedProject.id) }, t("项目记忆")),
          visible.some(task => !task.archived) && h("button", { type: "button", className: "sk-btn sk-project-retro",
            "aria-haspopup": "dialog", onClick: () => setReviewPlan(reviewSnapshot()) },
            h(Icon, { name: "spark", size: 14 }), t("项目复盘")),
          standalone && h("button", { type: "button", className: "sk-btn", onClick: () => setMode("today") }, t("项目今日任务")),
          openLocalSessions && h("button", { type: "button", className: "sk-btn", onClick: openLocalSessions,
            title: projectStripTools.length ? t("已连接：{0}", [projectStripTools.join(listSeparator())]) : undefined },
            localSessionsLabel),
          scanWorkspace ? h("button", { type: "button", className: "sk-btn", disabled: scanBlocked || scanRunning,
            title: [t("扫描工作区「{0}」", [boundWorkspace.title || scanWorkspace]),
              rulesOnly ? t("从近期会话整理任务") : t("按设置使用 AI 分析"), budgetEmpty ? t("今日分析额度已用完") : ""].filter(Boolean).join(" · "),
            onClick: () => startScan("incremental", scanWorkspace) }, t("扫描此工作区")) : null)),
      h("div", { id: projectHomeId, hidden: !projectHomeOpen, className: cx("sk-project-home", visibleConnections.length && "has-activity") },
        h(ProjectOverview, { summary: projectStripSummary, project: selectedProject, tasks: projectTasks, today: localDateKey(nowTick),
          total: projectAllTasks.length, onEdit: selectedProject && canCreate ? () => setProjectEditor(selectedProject.id) : null,
          historicalOpen, totalOpen: projectStripTotal.open,
          onOpen: (id, section) => openTaskDrawer(id, false, null, section), onApproval: setApprovalKey, onHistory: () => {
            setFilters(value => ({ ...value, activity: "history", showArchived: false, onlyArchived: false }));
            setListGroup("flat"); setListPreset("open"); setMode("list");
          } }),
        projectHomeOpen && visibleConnections.length ? h(ProjectActivity, { key:"activity:" + discoveryScope, scope:discoveryScope, connections:visibleConnections,
          tasks, onSource:setLocalScope, pushToast, onCreated: finishCreatedCard }) : null,
        !visibleConnections.length && scopedConnections.length ? h("p", { className: "sk-overview-paused" }, t("此项目的工具连接已暂停。")) : null,
        surface === "page" && discoveryDirectories.length ? h(ProjectSuggestions, { key: "suggestions:" + discoveryScope, active:projectHomeOpen,
          scope:discoveryScope, directories:discoveryDirectories, connections:knownConnections, supportsAutoImport, reload:() => reload(true),
          onManage:folder => setLocalScope({ scope:discoveryScope, directory:folder, manageDirectory:folder, name:selectedProject?.displayName || selectedProject?.name || selectedWorkspace?.displayTitle || selectedWorkspace?.title, manage:true }) }) : null)) : null,
    data.storage?.writable === false
      ? h("div", { className: "sk-board-notice", role: "alert" }, standalone ? t("看板存储暂不可写") : data.storage.conflict === "state" ? t("其他 DSH 实例或本地工具已更新看板。本实例不会覆盖它；请关闭共用此目录的实例，再重启一个以载入最新数据。") : data.storage.requiresRestart
        ? t("无法读取看板存储，请检查后重启 DSH") : t("看板存储暂不可写"),
          onRetryWrite && h("button", { type: "button", className: "sk-btn", onClick: onRetryWrite }, t("刷新看板")),
          h("button", { type: "button", className: "sk-btn", onClick: () => setMode("maintenance") }, standalone ? t("查看详情") : t("查看维护")))
      : null,
    data.storage?.cacheWritable === false && data.storage?.writable !== false
      ? h("div", { className: "sk-board-notice", role: "status" }, data.storage.conflict === "cache" ? t("其他实例已更新会话缓存，本实例已暂停扫描。请关闭共用此目录的实例，再重启一个；任务仍可编辑。") : t("会话缓存不可读或来自较新版本，扫描已暂停。任务仍可编辑；请检查缓存权限或使用兼容版本，然后重启 DSH。"))
      : null,
    data.maintenance?.syncAttention && mode !== "maintenance"
      ? h("div", { className: "sk-board-notice", role: "status" },
          data.maintenance.syncAttention > 0 ? t("后台同步有 {0} 处待核对", [data.maintenance.syncAttention]) : t("后台同步需要检查"),
          h("button", { type: "button", className: "sk-btn", onClick: () => setMode("maintenance") }, t("查看同步")))
      : null,
    selectedProject?.archived && mode !== "projects"
      ? h("div", { className: "sk-board-notice" }, t("此项目已归档"),
          h("button", { type: "button", className: "sk-btn", onClick: () => setProjectEditor(selectedProject.id) }, t("编辑项目")))
      : null,
    sessionId && liveHandoff?.targetId === sessionId
      ? h("div", { className: "sk-board-notice" }, t("继续任务 · {0}", [liveHandoff.title]),
          h("button", { type: "button", className: "sk-btn", onClick: attachHandoff }, t("关联当前会话")),
          h("button", { type: "button", className: "sk-text", onClick: () => { pendingHandoff = null; setHandoffTick((value) => value + 1); } }, t("关闭")))
      : null,
    mode === "today"
      ? h(TodayView, { pageKey, focusCache: todayFocus, boardId: data.storage?.boardId, savedAt: data.storage?.savedAt, taskIndex, taskActions,
          scheduleDraft, scheduleCache, panelActive, sessionScope: currentOnly ? sessionId : null, standalone,
          briefTasks: reviewTasks, pushToast, collection, welcome: startCard,
          olderCount: filters.activity === "recent" && !filters.query.trim() && visible.length
            ? filteredTasks.filter(task => historicalIds.has(task.id) && signals.has(task.id) && !task.archived).length : 0,
          onShowOlder: widenTimeRange,
          capture: surface === "page" && canCreate && !selectedProject?.archived && !(sessionId && currentOnly) && !filters.query.trim()
            ? h(QuickCapture, { board: data, host, aiRoute, writeBlock, drafts: captureDrafts, activeCapture, firstUse, projectId: selectedProject?.id || "",
              workspaceId: filters.workspace || scanWorkspace || "", onCreated: task => finishCreatedCard(task, true), pushToast,
              key: JSON.stringify([data.storage?.boardId, filters.workspace || scanWorkspace, selectedProject?.id]) }) : null,
          onVersion: taskActions.version,
          onProjectReview: todayProject ? () => setReviewPlan(reviewSnapshot()) : null,
          canReviewAI: standalone ? !!host.reviewProject : !!aiRoute?.ok,
          onPortfolio: portfolio.length > 1 ? () => setReviewPlan(portfolioSnapshot()) : null,
          onMemory: selectedProject ? () => setMemoryId(selectedProject.id) : null,
          onVersions: event => openVersionQueue(collection.versions, event.currentTarget), signals, scopeContext: filters, emptyText, emptyHelp, emptyAction,
          onOpen: (id, section) => openTaskDrawer(id, false, null, section), otherMatches,
          onBoard: () => {
            if (savedFilters.showArchived) setFilters(current => ({ ...current, showArchived: false, onlyArchived: false }));
            setMode("board");
          },
          onContinue: surfaceActive && !connectionExpired && !error ? beginContinuation : null,
          onRank: surfaceActive && !connectionExpired && !error && (standalone ? !!host.reviewProject : aiRoute?.ok && chatRouteSnapshot(aiRoute))
            ? setRankPlan : null,
          onInbox: openInbox, inboxCount: feed.count, tracking: feed.tracking,
          onPlan: (snapshot = collection) => setPlan(dailyPlanDraft(snapshot, signals)),
          onProject: canCreate && !tasks.length && !projects.length && !scopeValue ? () => setMode("projects") : null,
          onNew: canCreate && !selectedProject?.archived ? () => openNewTask("backlog") : null })
      : mode === "projects"
      ? h(ProjectsView, { standalone, onExternal: openExternal, memoryInventory, onMemory: setMemoryId, onExample: () => setReviewPlan(sampleProjectReview()), searchFieldRef: searchRef, pageHeading: surface === "page", onScan: !standalone && !tasks.length ? () => startScan("incremental") : null, scanBusy:scanBlocked || scanRunning, onSources: standalone || surface === "side" ? null : setLocalScope, connections: data?.localSources, projects, workspaces, tasks: projectInventory, historicalIds, signals: projectSignals, onOpen: openProject, onWorkspace: openWorkspaceProject, onNew: canCreate ? () => setProjectEditor("new") : null,
          listCache: projectList, inspecting: Boolean(drawerId),
          onLinked: async match => {
            const fresh = await reload(true);
            pushToast(fresh ? t("已关联 {0}，打开项目即可查看会话。", [match.tools.map(toolNameOf).join(" · ")]) :
              t("关联已保存，请刷新看板查看。"), "info");
          },
          onInspect: (task, section) => openTaskDrawer(task.id, false, null, section, task),
          onPlan: canCreate && data?.capabilities?.projectPlan ? setPlanningProject : null,
          onAddTask: canCreate ? project => {
            if (!project.archived) setNewTaskDraft({ status: "backlog", projectId: project.id });
          } : null,
          onEdit: setProjectEditor, projectSave, today: localDateKey(Date.now()) })
      : mode === "maintenance"
      ? h(MaintenanceView, { standalone, data, reload, pushToast, panelActive, startScan, scanBlocked, onScanDetails: setScanDetailsAt,
          onOpen: row => {
            if (taskIndex.get(row.taskId)?.createdAt === row.createdAt) openTaskDrawer(row.taskId);
            else pushToast(t("原任务已变化，请刷新后核对。"), "info");
          }, onBack: () => setMode(previousView.current), backLabel: t("返回{0}", [VIEW_MODES[previousView.current]]) })
      : mode === "timeline"
        ? h(TimelineView, { key: `${scopeValue}:${filters.activity}`, tasks: filteredTasks, range: filters.activity, tools: filters.tools, cutoff,
            title: selectedProject?.displayName || selectedProject?.name || selectedWorkspace?.displayTitle || selectedWorkspace?.title, onAllTime: filters.activity === "all" ? null : widenTimeRange, onClearFilters: hasTaskFilters ? clearFilters : null, onOpen: (id, trail, section) => openTaskDrawer(id, false, trail, section), onSession: openAttentionSession })
      : mode === "artifacts"
        ? h(ArtifactsView, { reload, canReview: surfaceActive && !connectionExpired, catalog, filter: artifactFilter, setFilter: setArtifactFilter, visible: artifactRows, fileType: artifactType, setFileType: setArtifactType, pageKey,
            searchRef, pageRef: artifactPage,
            emptyAction: hasTaskFilters || hiddenByTime ? emptyAction : null, host, desktopFiles, pushToast, onOpen: (id) => openTaskDrawer(id, false) })
        : mode !== "board"
          ? h(TaskCollection, { key: mode, mode, host, otherMatches, scopeContext: filters, pageKey, listGroup, onListGroup: setListGroup, tasks: visible, collection, projects, signals, allSignals, unlinkedPending: scopedUnlinkedPending,
              onOpen: (id, section) => openTaskDrawer(id, false, null, section), onAccept: acceptTaskQuick, onContinue: (task, purpose) => beginContinuation(task, purpose), onPreviewArtifact: previewTaskArtifact, onSetDueDate: setTaskDueDate,
              taskActions, openSession: openAttentionSession, reload, pushToast,
              preset: mode === "list" ? listPreset : "", onPreset: setListPreset,
              onOrganizeReview: () => { setListGroup("flat"); setListPreset("review"); setMode("list"); },
              emptyText, emptyHelp, onClear: emptyAction?.run, clearLabel: emptyAction?.label })
    : !visible.length && !hiddenArchived && !hasTaskFilters && openLocalSessions && !(sessionId && currentOnly) && (scopedConnections.length || historyCount)
      ? h("div", { className: "sk-board-v3" }, h("div", { className: "sk-empty-v3 sk-project-empty" },
          h("strong", null, filters.activity === "recent" ? t("此项目近期没有匹配的任务") : t("没有匹配的任务")),
          visibleConnections.length ? h("p", null, t("可从本地会话添加待办，也可以直接新建任务。")) : null,
          h("div", { className: "sk-inline-actions" },
            visibleConnections.length ? h("button", { type: "button", className: "sk-btn", disabled: !canCreate, onClick: () => openNewTask("backlog") }, t("新建项目任务")) :
              scopedConnections.length ? h("button", { type: "button", className: "sk-btn", onClick: openLocalSessions }, localSessionsLabel) : null,
            hasTaskFilters ? h("button", { type: "button", className: "sk-text", onClick: clearFilters }, t("清空筛选")) : null,
            hiddenByTime ? h("button", { type: "button", className: "sk-btn", onClick: emptyAction.run }, emptyAction.label) : null)))
    : emptyProject && visible.length === 0 && !hasTaskFilters && !(sessionId && currentOnly)
      ? h("div", { className: "sk-empty-v3" }, t("项目还没有任务。"),
          h("button", { type: "button", className: "sk-btn", disabled: !canCreate, onClick: () => openNewTask("backlog") }, t("新建项目任务")),
          tasks.some((task) => !task.projectId && !task.archived) ?
            h("button", { type: "button", className: "sk-text", onClick: () => openProject("__none", "list") }, t("查看未归属任务")) : null)
    : visible.length === 0 && (tasks.length > 0 || hasTaskFilters || (sessionId && currentOnly))
      ? h(
          "div",
          { className: "sk-board-v3" },
          h(TaskEmptyState, { title: emptyText, help: emptyHelp, onAction: emptyAction?.run, label: emptyAction?.label }),
        )
      : tasks.length === 0
        ? startCard
        : isNarrow
          ? h(NarrowBoard, {
              host, status: sideStatus, scopeContext: filters, columnDrafts, draftScope: columnDraftKey(sideStatus),
              setStatus: setSideStatus,
              byStatus,
              signals,
              highlights: taskHighlights,
              pageKey,
              onOpen: (id, section) => openTaskDrawer(id, false, null, section),
              onApprove: setApprovalKey,
              onAccept: acceptTaskQuick,
              taskActions,
              onAdd: !canCreate || selectedProject?.archived ? null : openNewTask,
              draggingId,
              onDragStart: startTaskDrag,
              onDragEnd: endTaskDrag,
            })
          : h(
              "div",
              { className: cx("sk-board-v3", doneCollapsed && "is-done-collapsed"), style: boardColTemplate ? { "--sk-col-tpl": boardColTemplate } : undefined },
              STATUS_ORDER.map((status) =>
                h(Column, {
                  key: columnDraftKey(status), host, scopeContext: filters, draftScope: columnDraftKey(status), columnDrafts,
                  status,
                  tasks: byStatus[status] || [],
                  signals,
                  highlights: taskHighlights,
                  onOpen: (id, section) => openTaskDrawer(id, false, null, section),
                  onApprove: setApprovalKey,
                  onAccept: acceptTaskQuick,
                  taskActions,
                  pageKey,
                  collapsed: status === "done" && doneCollapsed,
                  onToggle: status === "done" ? () => setDoneCollapsed((value) => !value) : null,
                  onAdd: !canCreate || selectedProject?.archived ? null : openNewTask,
                  onQuickCreate: quickCreateTask, writeBlock: writeBlock || (selectedProject?.archived ? t("项目已归档") : ""),
                  onDropTask: dropTask,
                  draggingId,
                  onDragStart: startTaskDrag,
                  onDragEnd: endTaskDrag,
                }),
              ),
            ),
    menuTask ? h(QuickMenu, { anchor: quickTask.anchor, items: taskMenuItems(menuTask), label: t("任务操作：{0}", [menuTask.title]), onClose: () => { setQuickTask(null); deletion.clear(); } }) : null,
    approvalKey !== null && liveApprovals.actionable.length > 0
      ? h(ApprovalModal, {
          items: liveApprovals.actionable,
          initialKey: approvalKey,
          openSession: openAttentionSession,
          pushToast,
          onClose: () => setApprovalKey(null),
        })
      : null,
    scanDetailsAt ? h(ScanDetails, { key: scanDetailsAt, startedAt: scanDetailsAt, tasks: taskIndex, busy: scan.state === "running" || scanBlocked,
      onClose: () => setScanDetailsAt(null), onRetry: retryFailedSessions, openSession: openAttentionSession,
      onRescanSources: workspaceId => startScan("incremental", workspaceId,
        () => setScanDetailsAt(current => current === scanDetailsAt ? null : current)),
      onAiSettings: () => { setScanDetailsAt(null); openSettings("ai"); },
      onTask: (id) => { setScanDetailsAt(null); openTaskDrawer(id, false, null, "trace"); },
      onList: (ids) => { openScope({}, "list", "all"); setFilters((value) => ({ ...value, showArchived: true }));
        setListPreset(""); setScanTaskIds(new Set(ids)); setScanDetailsAt(null); },
    }) : null,
    drawerTask
      ? h(TaskDrawer, { sessionFeed: feed, key: `${drawerTask.id}:${drawerInitialEdit ? "edit" : "view"}`, task: drawerTask, signal: allSignals.get(drawerTask.id), tasks, workspaces, projects,
          onOpenTask: (id) => openTaskDrawer(id, false, mode === "timeline" && drawer.timelineTrail?.has(id) ? drawer.timelineTrail : null),
          memoryTasks: visible, prevTaskId: prevDrawerTaskId, nextTaskId: nextDrawerTaskId, initialEditing: drawerInitialEdit, initialSection: drawer.section,
          ctxProps, settings, aiRoute, budgetEmpty, desktopFiles, canUpdateProgress: !writeBlock && !drawerTaskMissing,
          simpleCompleted: isSimpleTodo(drawerTask, true),
          onSimpleDone: taskActions.complete && !drawerTaskMissing && isSimpleTodo(drawerTask)
            ? () => { closeTaskDrawer(); taskActions.complete(drawerTask); } : null,
          canReviewReferences: surfaceActive && canCreate && !filters.tools?.length,
          missingSource: drawerTaskMissing, onDraftStatus: drawer.rememberDraft, onDiscardDraft: drawer.discard,
          onVersion: taskActions.version,
          continueOpen: Boolean(quickContinue?.fromDrawer), onContinue: (target, purpose, sessionId, issueFocus) => beginContinuation(drawerTask, purpose, target, sessionId, true, issueFocus),
          onClose: closeTaskDrawer, onChanged: () => reload(true),
          onAskChat: standalone ? null : (task) => openChat({ reference: taskChatReference(task) }, task), pushToast })
      : null,
    versionQueue ? h(VersionQueueDialog, { boardRoot: rootRef, targets: versionQueue, tasks: visible, signals: allSignals, tools: filters.tools,
      onVersion: inspectVersion, onClose: () => setVersionQueue(null) }) : null,
    versionReview ? h(DeliveryReview, { boardRoot: rootRef, initial: versionReview,
      current: artifactCatalog([taskIndex.get(versionReview.task.id)].filter(Boolean)).items.find(row => row.key === versionReview.key),
      canReview: surfaceActive && canCreate, reload, onClose: () => setVersionReview(null) }) : null,
    // Keep the editor outside the live drawer/row so a board refresh cannot unmount the user's text.
    continueSource ? h(ContinueTaskModal, {
      ...continueSource, initialTarget: quickContinue.target, initialPurpose: quickContinue.purpose, initialSessionId: quickContinue.sessionId, issueFocus: quickContinue.issueFocus,
      ctxProps, workspaces, pushToast, returnFocus: continuationTrigger,
      expectedRoute: expectedModelRoute(settings, aiRoute, budgetEmpty), onRefreshRoute: () => reload(true),
      onDone: () => { if (quickContinue.fromDrawer) closeTaskDrawer(); void reload(true); },
      onClose: () => setQuickContinue(null),
    }) : null,
    ideasOpen ? h(IdeaPad, { ideas, draft: ideaDraft, setDraft: setIdeaDraft, createSlot: ideaCreateSlot, board: data, returnFocus: ideaTrigger, blocked: Boolean(promotionIdea),
      onClose: () => setIdeasOpen(false), onPromote: canCreate ? setPromotionIdea : null, writeBlock, onRetryWrite, reload, pushToast }) : null,
    newTaskDraft || promotionIdea
      ? h(NewTaskModal, { host, board: data, writeBlock, onRetryWrite, createSlot: newTaskDraft?.createSlot, defaultStatus: newTaskDraft?.status, defaultTitle: newTaskDraft?.title, defaultSteps: newTaskDraft?.steps, defaultDue: newTaskDraft?.dueDate, workspaces, projects, idea: promotionIdea,
          latestIdea: promotionIdea ? ideas.find((item) => item.id === promotionIdea.id) || null : undefined,
          onIdeaRefresh: () => reload(true),
          defaultProjectId: newTaskDraft?.projectId ?? (selectedProject && !selectedProject.archived ? selectedProject.id : ""),
          fromProjectCard: !!newTaskDraft?.projectId, defaultWorkspaceId: filters.workspace || scanWorkspace || "",
          // A project card is an explicit destination, independent of a previous
          // board's workspace filter or a conversation bound to the side pane.
          sessionId: !newTaskDraft?.projectId && currentOnly ? sessionId : null,
          sessionTitle: !newTaskDraft?.projectId && currentOnly && sessionId ? host.sessionTitle?.(sessionId) : "",
          onClose: () => { setNewTaskDraft(null); setPromotionIdea(null); }, onCreate: async (task) => {
            newTaskDraft?.afterCreate?.();
            setNewTaskDraft(null);
            setPromotionIdea(null);
            await finishCreatedCard(task, !!newTaskDraft);
          }, pushToast })
      : null,
    localScope ? h(LocalSourcesDialog, { notifications, paneBound: surface === "side", initial: localScope, connections: knownConnections, supportsAutoImport, projects, workspaces, tasks, onChanged: () => reload(true),
      onBoard: (scope) => { setLocalScope(null); if (scope.startsWith("ws:")) openWorkspaceProject(scope.slice(3), "board"); else openProject(scope.slice(8), "board"); },
      onClose: viewedScope => { setLocalScope(null); if (localScope.fromSettings) {
        const scope = viewedScope && viewedScope !== "new" ? viewedScope : localScope.returnScope || "new";
        sourceSettingsReturn.current = localScope.manageDirectory && localScope.tool && scope === localScope.scope
          ? { scope, directory:localScope.manageDirectory, tool:localScope.tool } : scope;
        setSettingsOpen(true);
      } },
      onOpen: (id, task) => { setLocalScope(null); openTaskDrawer(id, false, null, null, task); } }) : null,
    projectEditor
      ? h(ProjectModal, { standalone, key: projectEditor, editingId: projectEditor === "new" ? null : projectEditor, project: projects.find((project) => project.id === projectEditor), workspaces,
          supportsCreateReceipt: data?.capabilities?.projectCreateReceipts === true,
          guardedCreateAt: data?.capabilities?.projectCreateMissingGuard === true ? data.storage?.savedAt : null,
          onClose: () => setProjectEditor(null),
          onChanged: () => reload(true),
          onSave: async (receipt) => {
            setProjectEditor(null);
            pushToast(t("项目已保存"), "info", 2400, "project");
            setProjectSave(receipt);
            await reload(true);
          } })
      : null,
    inboxOpen && host.conversations && surfaceActive ? h(SessionInbox, { feed, host, projects, visibleTasks: visible, tasks: data.tasks, canCreate, pushToast,
      onExternal: openExternal || (surface === "page" && !connectionExpired && !standalone ? () => {
        setInboxOpen(false);
        setLocalScope({ scope: "new" });
      } : null),
      onRefresh: () => reload(true),
      stepLimit: data.capabilities?.sessionChecklistLimit,
      defaultProjectId: selectedProject && !selectedProject.archived ? selectedProject.id : "",
      onClose: () => setInboxOpen(false),
      onOpen: id => { setInboxOpen(false); openTaskDrawer(id, false); },
      expired: connectionExpired,
      onSave: async (task, updating, linked) => {
        setInboxOpen(false);
        if (updating) {
          await reload(true);
          pushToast(linked ? t("已关联并更新「{0}」", [clip(task.title, 60)]) : t("已更新「{0}」", [clip(task.title, 60)]), "info", 3200, "inbox");
        }
        else await finishCreatedCard(task);
      } }) : null,
    externalOpen && standalone && surfaceActive ? h(ExternalSessionPicker, {
      projects, tasks, canCreate, expired: connectionExpired,
      defaultProjectId: selectedProject && !selectedProject.archived ? selectedProject.id : "",
      onClose: () => setExternalOpen(false), onRefresh: () => reload(true),
      onOpen: task => {
        setExternalOpen(false);
        setInboxOpen(false);
        openTaskDrawer(task.id, false, null, null, task);
      },
      onDeleted: () => {
        setExternalOpen(false);
        setInboxOpen(false);
        setMode("maintenance");
        requestAnimationFrame(() => {
          const trash = rootRef.current?.querySelector(".sk-recovery-list");
          trash?.querySelector("input")?.focus({ preventScroll: true });
          trash?.scrollIntoView({ block: "start" });
        });
      },
    }) : null,
    memoryId ? h(ProjectMemoryModal, { key: memoryId, project: projects.find(project => project.id === memoryId),
      inventory: memoryInventory, tasks: mode === "projects" ? projectInventory : visible,
      onFilters: () => {
        setMemoryId(null);
        if (mode !== "projects") setFilterOpen(true);
        requestAnimationFrame(() => {
          const target = mode === "projects" ? rootRef.current?.querySelector(".sk-active-filters .sk-filter-pill")
            : filterRef.current?.querySelector(".sk-hidden-tags button, .sk-filter-done");
          target?.focus();
        });
      }, host, route: aiRoute, pushToast, onSaved: () => reload(true), onClose: () => setMemoryId(null),
      disabled: !memoryInventory }) : null,
    planningProject && h(ProjectPlanner, { project: planningProject, board: data, route: aiRoute, host,
      tasks: mode === "projects" ? projectInventory : visible,
      active: surfaceActive && !connectionExpired && !error && canCreate, refresh: () => reload(true).catch(() => {}),
      onClose: () => setPlanningProject(null),
      onOpen: task => { setPlanningProject(null); openTaskDrawer(task.id, false, null, null, task); } }),
    reviewPlan ? h(ProjectReviewModal, { snapshot: reviewPlan, current: !connectionExpired && surfaceActive ?
      (reviewPlan.portfolio ? portfolioSnapshot() : reviewPlan.sample ? sampleProjectReview() : reviewSnapshot()) : null,
      board: data, refresh: () => reload(true).catch(() => {}),
      onOpen: id => { setReviewPlan(null); openTaskDrawer(id, false); },
      onPlan: canCreate && data?.capabilities?.projectPlan ? project => { setReviewPlan(null); setPlanningProject(project); } : null,
      project: reviewPlan.sample ? null : selectedProject, tasks: visible, route: aiRoute, host, pushToast, onClose: () => setReviewPlan(null) }) : null,
    rankPlan ? h(TodayRankModal, { snapshot: rankPlan, route: aiRoute, host,
      active: surfaceActive && !connectionExpired && !error, onClose: () => setRankPlan(null) }) : null,
    plan ? h(DailyPlanModal, { plan, host, pushToast, openChat, planChatStore: chatThreadFor(chatScope()).store, onClose: () => setPlan(null) }) : null,
    chatOpen ? h(QuickChat, { board: data, projectOptions: projects, key: chatToken, route: aiRoute, modelOpen, onModel: openModel, onRefreshRoute: () => reload(true), host, sessionId, seed: chatSeed, pushToast,
      workspaceId: quickCapturePayload("", tasks, sessionId).workspaceId, expired: connectionExpired, readError: error,
      onClose: () => { setChatOpen(false); setChatSeed(null); } }) : null,
    settingsOpen
      ? h(SettingsModal, {
          standalone, settings, writeBlock, onRetryWrite,
          route: aiRoute, initialAi:settingsOpen === "ai", returnFocus: settingsTrigger,
          modelOpen,
          onModel: openModel,
          workspaces,
          prefs,
          usage,
          onPrefsChange: updatePrefs,
          projects, connections: knownConnections, initialSourceScope: sourceSettingsReturn.current,
          onSources: (target) => { sourceSettingsReturn.current = null; setSettingsOpen(false); setLocalScope(target); },
          onClose: () => { sourceSettingsReturn.current = null; setSettingsOpen(false); },
          onSave: async (destination) => {
            setSettingsOpen(false);
            sourceSettingsReturn.current = null;
            if (destination?.fromSettings) setLocalScope(destination);
            else if (destination === "maintenance") setMode("maintenance");
            await reload(true);
          },
          onRefresh: () => reload(true),
          onMaintenance: () => { sourceSettingsReturn.current = null; setSettingsOpen(false); setMode("maintenance"); },
          pushToast,
        })
      : null,
    modelOpen ? h(ModelModal, { settings, writeBlock, onRetryWrite, returnFocus: modelTriggerRef, onRefresh: () => reload(true), onClose: () => setModelOpen(false),
      onSave: ({ settings, aiRoute }) => {
        setData((current) => current ? { ...current, settings, aiRoute } : current);
        setModelOpen(false);
        pushToast(t("已切换模型"), "info");
        void reload(true);
      } }) : null,
    !localScope && notifications,
  );
}
