// A restore may reuse an ID for a different card. Revisions protect writes;
// the creation stamp identifies the card the user actually chose to act on.
function taskChoice(task) { return {id:task.id, createdAt:task.createdAt ?? null}; }
function taskChoiceKey(task) { return JSON.stringify([task.id, task.createdAt ?? null]); }
function sameTaskChoice(choice, task) {
  return Boolean(choice && task && choice.id === task.id && (choice.createdAt ?? null) === (task.createdAt ?? null));
}

// Resolve on activation, including across midnight and DST changes.
function relativeDueDate(offset) {
  const date = new Date(Date.now());
  date.setDate(date.getDate() + offset);
  return localDateKey(date);
}

async function copyWithToast(value, label, pushToast) {
  const ok = await copyToClipboard(value);
  pushToast(ok ? t("{0}已复制", [label]) : t("浏览器拦截了剪贴板，请手动复制"), ok ? "info" : "error");
}

function taskHierarchy(tasks) {
  const present = new Set(tasks.map((task) => task.id));
  const children = new Map();
  const roots = [];
  for (const task of tasks) {
    const parentId = task.relations?.find((link) => link.type === "parent")?.taskId;
    if (present.has(parentId)) {
      if (!children.has(parentId)) children.set(parentId, []);
      children.get(parentId).push(task);
    } else {
      roots.push(task);
    }
  }
  const groups = new Map();
  const seen = new Set();
  for (const root of [...roots, ...tasks]) {
    if (seen.has(root.id)) continue;
    const workspaceId = root.workspaceId || "";
    if (!groups.has(workspaceId)) groups.set(workspaceId, { title: root.workspaceTitle || t("未分组"), rows: [] });
    const stack = [[root, 0, null]];
    while (stack.length) {
      const [task, depth, parent] = stack.pop();
      if (seen.has(task.id)) continue;
      seen.add(task.id);
      groups.get(workspaceId).rows.push({ task, depth, parent });
      for (const child of (children.get(task.id) || []).slice().reverse()) stack.push([child, depth + 1, task]);
    }
  }
  return groups;
}

function isReviewCard(task) {
  return !task.archived && (task.needsAcceptanceReview === true || (task.status !== "done" && ["review", "acceptance"].includes(task.attention)));
}

// Group the selected signal, not every fact on the card. A session asking
// for input stays visible even when its task also has a blocker or deadline.
function attentionSection(signal) {
  if (signal.rank === 0 || signal.kind === "waiting_user") return "reply";
  if (signal.rank === 1 || signal.kind === "interrupted") return "unblock";
  if (signal.kind === "version") return "versions";
  if (signal.kind === "review" || signal.kind === "acceptance") return "review";
  return "follow";
}

const ATTENTION_ORDER = { reply: 0, unblock: 1, review: 2, versions: 3, follow: 4 };
function compareAttentionTasks(a, first, b, second) {
  return ATTENTION_ORDER[attentionSection(first)] - ATTENTION_ORDER[attentionSection(second)] ||
    first.rank - second.rank || compareTasks(a, b);
}

function attentionSectionTitle(key) {
  if (key === "reply") return t("等你回应");
  if (key === "unblock") return t("问题与阻碍");
  if (key === "review") return t("待核对的结果");
  if (key === "versions") return t("待处理版本");
  return t("其他跟进");
}

function taskCollectionRows(tasks, mode, preset, signals, now) {
  if (mode === "attention") {
    const rows = tasks.filter(task => signals.has(task.id))
      .sort((a, b) => compareAttentionTasks(a, signals.get(a.id), b, signals.get(b.id)));
    const attention = [];
    for (const task of rows) {
      const key = attentionSection(signals.get(task.id));
      if (attention.at(-1)?.key !== key) attention.push({ key, open: true, items: [] });
      attention.at(-1).items.push(task);
    }
    // Drawer navigation, project summaries and pagination use the same order.
    return { rows, attention };
  }
  let matches = tasks;
  if (preset === "review") matches = tasks.filter(isReviewCard);
  if (preset === "open") matches = tasks.filter((task) => !task.archived && task.status !== "done");
  if (preset === "casual") matches = tasks.filter((task) => task.casualConversation);
  if (mode === "schedule") {
    const schedule = taskSchedule(matches, now, preset === "due");
    return { rows: Object.values(schedule).flat(), schedule };
  }
  const sorted = matches.slice().sort(compareTasks);
  if (mode === "project") {
    // A task can have a parent from a different project. Always use the
    // task's own project ID, never the parent's workspace or display name.
    const hierarchy = new Map();
    for (const task of sorted) {
      const key = "project:" + (task.projectId || "");
      if (!hierarchy.has(key)) hierarchy.set(key, { title: task.projectDisplayName || task.projectName || t("未归属"), rows: [] });
      hierarchy.get(key).rows.push({ task, depth: 0 });
    }
    return { rows: [...hierarchy.values()].flatMap(group => group.rows.map(({ task }) => task)), hierarchy };
  }
  if (mode === "hierarchy") {
    const hierarchy = taskHierarchy(sorted);
    return { rows: [...hierarchy.values()].flatMap((group) => group.rows.map(({ task }) => task)), hierarchy };
  }
  return { rows: sorted };
}

// One shared window across groups. A closed group consumes one slot (its header),
// so collapsing a large workspace never leaves the user paging through empty rows.
const COLLECTION_PAGE_SIZE = 50;
function taskCollectionPage(total, groups, requestedPage, pageSize = COLLECTION_PAGE_SIZE) {
  const slots = groups ? groups.reduce((sum, group) => sum + (group.open ? group.items.length : 1), 0) : total;
  const count = Math.max(1, Math.ceil(slots / pageSize));
  const page = Math.max(0, Math.min(requestedPage, count - 1));
  const start = page * pageSize;
  const end = Math.min(start + pageSize, slots);
  const sections = [];
  let offset = 0;
  for (const group of groups || []) {
    if (offset >= end) break;
    const next = offset + (group.open ? group.items.length : 1);
    if (next > start) sections.push({ ...group, visible: group.open
      ? group.items.slice(Math.max(start - offset, 0), end - offset) : [] });
    offset = next;
  }
  return { page, count, start, end, slots, sections };
}

// Native buttons, distinct accessible names and full counts for each queue.
function taskCollectionPager(label, page, total, onPage, sticky = true) {
  if (page.count <= 1) return null;
  const go = (event, target) => {
    onPage(target);
    // At either end the activating button becomes disabled. A keyboard user
    // can reverse immediately instead of losing focus back to the document.
    const button = event?.currentTarget;
    if (button && event.detail === 0 && (target === 0 || target === page.count - 1)) {
      const nav = button.parentElement;
      requestAnimationFrame(() => {
        if (nav?.isConnected && (document.activeElement === button || document.activeElement === document.body)) {
          nav.querySelector("button:not(:disabled)")?.focus({ preventScroll: true });
        }
      });
    }
  };
  return h("nav", { className: cx("sk-column-pager", sticky && "sk-collection-pager"), "aria-label": t("{0}分页", [label]) },
    h("button", { type: "button", disabled: page.page === 0, "aria-label": t("{0}上一页", [label]),
      onClick: (event) => go(event, page.page - 1) }, h(Icon, { name: "back", size: 13 })),
    h("span", { "aria-live": "polite", title: t("第 {0} / {1} 页", [page.page + 1, page.count]) },
      page.slots === total ? `${page.start + 1}–${page.end} / ${total}` : t("第 {0} / {1} 页", [page.page + 1, page.count])),
    h("button", { type: "button", disabled: page.page === page.count - 1, "aria-label": t("{0}下一页", [label]),
      onClick: (event) => go(event, page.page + 1) }, h(Icon, { name: "back", size: 13 })));
}

const ATTENTION_SESSION_PAGE_SIZE = 5;
function AttentionSessionPage({ sessions, openSession, pushToast }) {
  const [requested, setRequested] = React.useState(0);
  const page = taskCollectionPage(sessions.length, null, requested, ATTENTION_SESSION_PAGE_SIZE);
  React.useEffect(() => {
    if (requested !== page.page) setRequested(page.page);
  }, [requested, page.page]);
  return h("div", null,
    taskCollectionPager(t("待处理会话"), page, sessions.length, setRequested, false),
    renderPendingInteractions(sessions.slice(page.start, page.end), { openSession, pushToast }));
}

function TaskEmptyState({ title, help, onAction, label, children }) {
  return h("section", { className: "sk-empty-v3 sk-task-empty", "aria-label": title },
    children ? h("div", { className: "sk-task-empty-filters" }, children) : null,
    h("h2", null, title),
    help ? h("p", null, help) : null,
    onAction && label ? h("button", { className: "sk-btn", type: "button", onClick: onAction }, label) : null);
}

const LIST_SELECTION_LIMIT = 200;

function batchArchiveUndoPayload(targets, data) {
  const receipt = data?.archivedTasks;
  if (!Array.isArray(receipt) || !targets.length || targets.length !== receipt.length || data.count !== targets.length) return null;
  const revisions = Object.fromEntries(targets.map(task => [task.id, task]));
  for (const row of receipt) {
    const original = row && Object.hasOwn(revisions, row.id) && revisions[row.id];
    if (!original || original.archived || !sameTaskChoice(original, row) || !Object.hasOwn(row, "createdAt") ||
        typeof row.updatedAt !== "string" || !row.updatedAt.trim() || row.updatedAt === original.updatedAt) return null;
    delete revisions[row.id];
  }
  return reviewedBatchPayload(receipt, { ids: receipt.map(row => row.id), archived: false,
    revisions: Object.fromEntries(receipt.map(row => [row.id, row.updatedAt])) });
}

function notifyTaskArchive(task, saved, standalone, pushToast, reload) {
  const label = standalone ? (task.archived ? t("已恢复任务") : t("已归档任务"))
    : task.archived ? t("仅恢复任务卡，DSH 会话未改动。") : t("仅归档任务卡，DSH 会话未改动。");
  if (task.archived || saved?.archived !== true) return pushToast(label, "info");
  // A single archive returns the updated task. Reuse the batch path to
  // enforce the same revision and creation stamp checks on undo.
  notifyBatchArchive([task], { count: 1, archivedTasks: [taskChoiceWithRevision(saved)] }, standalone, pushToast, reload, label);
}

function taskChoiceWithRevision(task) {
  return { ...taskChoice(task), updatedAt: task.updatedAt };
}

function notifyBatchArchive(targets, data, standalone, pushToast, reload, message) {
  const label = message || t("已归档 {0} 项任务", [data.count]) + (standalone ? "" : t("，DSH 会话未改动。"));
  const payload = batchArchiveUndoPayload(targets, data);
  if (!payload) return pushToast(label, "info");
  let submitted = false;
  const undo = async () => {
    if (submitted) return;
    submitted = true;
    try {
      const { data } = await command("task.batch", payload);
      pushToast(t("已恢复 {0} 项任务", [data.count]), "info");
    } catch (cause) {
      pushToast(cause.status === 409 || cause.status === 404 ?
        t("任务已变化，未撤销归档。请在归档列表核对。") : cause.message, "error");
    } finally { await reload(true); }
  };
  // The board can still show the pre-write objects until the first reload.
  // Once replaced, only the exact archived revisions can still be undone.
  const pending = new Set(targets);
  const stillCurrent = index => data.archivedTasks.every(row => {
    const current = index.get(row.id);
    return pending.has(current) || (current?.archived && sameTaskChoice(row, current) && current.updatedAt === row.updatedAt);
  });
  pushToast(h(React.Fragment, null, h("span", null, h("span", null, label), " · ", targets[0].title.slice(0, 32)),
    h("button", { type: "button", className: "sk-toast-undo", onClick: undo }, t("撤销归档"))), "info", 9000, undefined, stillCurrent);
}

function notifyBatchDelete(targets, data, pushToast, reload) {
  const label = t("已将 {0} 项任务移入回收站", [data.count]);
  const ids = new Set(targets.map(task => task.id));
  const { deletedTasks } = data;
  // Legacy hosts have no batch receipts. Never convert a partial receipt
  // into multiple unguarded restores.
  if (!Array.isArray(deletedTasks) || !deletedTasks.length || deletedTasks.length !== targets.length ||
      data.count !== targets.length || !deletedTasks.every(row => row && typeof row.receipt === "string" &&
        row.receipt.length && ids.delete(row.id))) return pushToast(label, "info");
  let submitted = false;
  const undo = async () => {
    if (submitted) return;
    submitted = true;
    try {
      const result = await command("task.restoreBatchReviewed", { deletedTasks });
      pushToast(t("已恢复 {0} 项任务", [result.data.count]), "info");
    } catch (cause) {
      pushToast(cause.message, "error");
    } finally { await reload(true); }
  };
  pushToast(h(React.Fragment, null, h("span", null, label),
    h("button", { type: "button", className: "sk-toast-undo", onClick: undo }, t("撤销删除"))), "info", 9000);
}

function TaskCollection({ mode, host, otherMatches, scopeContext, pageKey = "", listGroup = "flat", onListGroup, tasks, projects = [], signals, allSignals = signals, unlinkedPending = [], onOpen, onAccept, onContinue, onPreviewArtifact, onSetDueDate, taskActions, openSession, reload, pushToast, emptyText, emptyHelp, onClear, clearLabel, preset = "", onPreset, onOrganizeReview,
  collection = taskCollectionRows(tasks, mode === "list" ? listGroup : mode, preset, signals, Date.now()) }) {
  const [checked, setChecked] = React.useState([]);
  const [busy, setBusy] = React.useState(false);
  const [deleteReview, setDeleteReview] = React.useState(null);
  const deleteTrigger = React.useRef(null), pendingBatch = React.useRef(false);
  const cancelDelete = () => {
    setDeleteReview(null);
    deleteTrigger.current?.focus({ preventScroll: true });
  };
  const rangeAnchor = React.useRef(null);
  const effectiveMode = mode === "list" && listGroup !== "flat" ? listGroup : mode;
  const isListMode = mode === "list";
  const sorted = collection.rows;
  const [disclosures, setDisclosures] = React.useState(() => new Map());
  const [requested, setRequested] = React.useState({ scope: "", page: 0 });
  const scroller = React.useRef(null);
  const scope = JSON.stringify([pageKey, mode, listGroup, preset]);
  const groups = React.useMemo(() => {
    if (effectiveMode === "attention") return collection.attention;
    if (effectiveMode === "hierarchy" || effectiveMode === "project") return [...collection.hierarchy].map(([key, group]) => ({
      key, title: group.title, items: group.rows, open: disclosures.get("workspace:" + key) ?? true,
    }));
    if (effectiveMode !== "schedule") return null;
    const labels = { overdue: t("已逾期"), today: t("今天"), week: t("未来 7 天"), later: t("更晚"), undated: t("未设到期日") };
    const sections = Object.entries(collection.schedule).filter(([, list]) => list.length);
    return sections.map(([key, items]) => ({
      key, title: labels[key], items, open: key !== "undated" || (disclosures.get("schedule:undated") ?? (sections.length === 1 && isListMode)),
    }));
  }, [effectiveMode, collection, disclosures, isListMode, activeLanguage()]);
  const setDisclosure = (key, open) => setDisclosures((last) => {
    if (last.get(key) === open) return last;
    const next = new Map(last);
    next.set(key, open);
    return next;
  });
  const window = taskCollectionPage(sorted.length, groups, requested.scope === scope ? requested.page : 0);
  React.useEffect(() => {
    if (requested.scope !== scope || requested.page !== window.page) setRequested({ scope, page: window.page });
  }, [requested, scope, window.page]);
  const attentionStart = React.useRef(null);
  const changedTaskPage = React.useRef(false);
  React.useLayoutEffect(() => {
    const container = scroller.current;
    // Changing the task page should not send the reader back above the
    // independent approvals queue. Initial entry and scope changes start there.
    if (container && changedTaskPage.current && attentionStart.current) {
      container.scrollTop += attentionStart.current.getBoundingClientRect().top - container.getBoundingClientRect().top;
    } else if (container) container.scrollTop = 0;
    changedTaskPage.current = false;
  }, [scope, window.page]);
  const pager = taskCollectionPager(VIEW_MODES[effectiveMode], window, sorted.length, (page) => {
    changedTaskPage.current = true;
    setRequested({ scope, page });
  });
  const casualCount = isListMode ? tasks.filter((task) => task.casualConversation).length : 0;
  const reviewCount = isListMode ? tasks.filter(isReviewCard).length : 0;
  const togglePreset = (name, enabled) => {
    onPreset(enabled ? name : "");
    setChecked([]);
    setDeleteReview(null);
  };
  const casualFilter = casualCount || preset === "casual" ? h("label", { className: "sk-inline-actions" },
    h("input", { type: "checkbox", checked: preset === "casual", disabled: busy,
      onChange: (event) => togglePreset("casual", event.target.checked) }), t("仅显示闲聊任务（{0}）", [casualCount])) : null;
  const reviewFilter = reviewCount || preset === "review" ? h("label", { className: "sk-inline-actions" },
    h("input", { type: "checkbox", checked: preset === "review", disabled: busy,
      onChange: (event) => togglePreset("review", event.target.checked) }), t("仅显示待确认（{0}）", [reviewCount])) : null;
  const openFilter = preset === "open" ? h("label", { className: "sk-inline-actions" },
    h("input", { type: "checkbox", checked: true, onChange: () => togglePreset("open", false) }), t("仅显示未完成")) : null;
  const dueFilter = effectiveMode === "schedule" ? h("label", { className: "sk-inline-actions sk-due-filter" },
    h("input", { type: "checkbox", checked: preset === "due", disabled: busy,
      onChange: event => togglePreset("due", event.target.checked) }), t("只看逾期和今天到期")) : null;
  const choices = new Map(checked.map(choice => [choice.id, choice]));
  const selected = choices.size ? sorted.filter(task => sameTaskChoice(choices.get(task.id), task)) : [];
  const active = selected.map((task) => task.id), checkedIds = new Set(active);
  const retained = () => active.map(id => choices.get(id));
  const currentPage = effectiveMode === "list" ? sorted.slice(window.start, window.end) : [];
  const availableRows = currentPage.filter(item => !checkedIds.has(item.id));
  const otherPages = active.length - currentPage.length + availableRows.length;
  const spare = LIST_SELECTION_LIMIT - active.length;
  const changeSelection = next => {
    rangeAnchor.current = null;
    setDeleteReview(null);
    setChecked(next);
  };
  const togglePage = () => {
    if (availableRows.length) changeSelection([...retained(), ...availableRows.slice(0, spare).map(taskChoice)]);
    else {
      const pageIds = new Set(currentPage.map(task => task.id));
      changeSelection(retained().filter(choice => !pageIds.has(choice.id)));
    }
  };
  // Selection can start near the end of a long page. Keep a compact route
  // to the actions in reach without permanently covering rows on phones.
  const actionBar = React.useRef(null), jump = React.useRef(null);
  React.useLayoutEffect(() => {
    const root = scroller.current, bar = actionBar.current, link = jump.current;
    if (!root || !bar || !link) return;
    const sync = () => { link.hidden = bar.getBoundingClientRect().top >= root.getBoundingClientRect().top - 2; };
    sync();
    root.addEventListener("scroll", sync, { passive: true });
    return () => root.removeEventListener("scroll", sync);
  }, [scope, active.length, window.page, sorted]);
  // Keep all pages in the current result, but never reselect a card that left the result on a previous filter.
  React.useLayoutEffect(() => {
    if (checked.length !== active.length) setChecked(retained());
  }, [checked, sorted]);
  React.useLayoutEffect(() => { rangeAnchor.current = null; }, [scope]);
  // An SSE refresh can replace or reorder the list between the two clicks. A
  // change to another card is fine; a change to a reviewed card is not.
  const confirmBatchDelete = Boolean(deleteReview && deleteReview.scope === scope &&
    deleteReview.ids.length === selected.length && selected.every((task) =>
      Object.hasOwn(deleteReview.revisions, task.id) && deleteReview.revisions[task.id] === task.updatedAt));
  React.useEffect(() => {
    if (deleteReview && !confirmBatchDelete && !busy) {
      setDeleteReview(null);
      pushToast(t("所选任务已变化，未执行删除。请核对最新内容后重新确认。"), "info");
    }
  }, [deleteReview, confirmBatchDelete, busy, pushToast]);
  const hasIncompleteSelection = selected.some((task) => unfinishedSubtasks(task) > 0);
  const unaccepted = selected.filter((task) => !isAccepted(task));
  const needsIndividualReview = unaccepted.some(task => pendingProgressReview(task));
  const versionReview = unaccepted.find(task => allSignals.get(task.id)?.versions?.length);
  const canBatchAccept = unaccepted.length > 0 && !hasIncompleteSelection &&
    !needsIndividualReview && !versionReview && selected.every(task => canAcceptTask(task));
  const activeProjects = projects.filter((item) => !item.archived);
  const toggleRowCheck = (task, isChecked, shiftKey) => {
    setDeleteReview(null);
    if (shiftKey && rangeAnchor.current && !sameTaskChoice(rangeAnchor.current, task)) {
      const from = sorted.findIndex(item => sameTaskChoice(rangeAnchor.current, item));
      const to = sorted.findIndex((item) => item.id === task.id);
      if (from >= 0 && to >= 0) {
        const [start, end] = from < to ? [from, to] : [to, from];
        const slice = sorted.slice(start, end + 1);
        const within = new Set(slice.map(item => item.id));
        const next = isChecked
          ? [...retained(), ...slice.filter(item => !checkedIds.has(item.id)).map(taskChoice)]
          : retained().filter(choice => !within.has(choice.id));
        if (next.length > LIST_SELECTION_LIMIT) {
          pushToast(t("每批最多 200 项，请缩小选择范围。"), "info");
          return;
        }
        setChecked(next);
        rangeAnchor.current = taskChoice(task);
        return;
      }
    }
    rangeAnchor.current = taskChoice(task);
    setChecked(isChecked ? [...retained(), rangeAnchor.current] : retained().filter(choice => choice.id !== task.id));
  };
  const selectedRevisions = (targets = selected) => {
    // Missing timestamps disappear in JSON. Never silently omit a guard for
    // a legacy or duplicated row, even when every other card has a revision.
    if (targets.some((task) => typeof task.updatedAt !== "string" || !task.updatedAt.trim())) return null;
    const revisions = Object.fromEntries(targets.map((task) => [task.id, task.updatedAt]));
    return Object.keys(revisions).length === targets.length ? revisions : null;
  };
  const batch = async (patch) => {
    if (!active.length || pendingBatch.current || (patch.delete && !confirmBatchDelete) || (patch.accept && !canBatchAccept)) return;
    // Ordinary actions act on the rows as rendered at activation. Deletion
    // uses the earlier review. The host checks all revisions before any edit.
    // Re-accepting an already accepted card would also acknowledge its newer, unread session result.
    const targets = patch.accept ? unaccepted : typeof patch.archived === "boolean"
      ? selected.filter(item => !!item.archived !== patch.archived) : selected;
    if (!targets.length) return;
    const ids = patch.delete ? deleteReview.ids : targets.map((task) => task.id);
    const revisions = patch.delete ? deleteReview.revisions : selectedRevisions(targets);
    if (!revisions) {
      pushToast(t("部分任务缺少可核对的版本。请刷新列表；若仍无法操作，请先打开并保存这些任务。"), "error");
      return;
    }
    pendingBatch.current = true;
    setBusy(true);
    setDeleteReview(null);
    try {
      const payload = { ...patch, ids, revisions, ...(patch.archived === true ? { includeArchiveReceipt: true } : {}),
        ...(patch.delete ? { includeDeleteReceipt: true } : {}) };
      const result = patch.accept ? await submitAcceptance(targets, payload) : await command("task.batch", reviewedBatchPayload(targets, payload));
      if (patch.archived === true) notifyBatchArchive(targets, result.data, host?.standalone, pushToast, reload);
      else if (patch.delete) notifyBatchDelete(targets, result.data, pushToast, reload);
      else pushToast(patch.archived === false ? t("已恢复 {0} 项任务", [result.data.count]) + (host?.standalone ? "" : t("，DSH 会话未改动。")) :
          t("已更新 {0} 项任务", [result.data.count]), "info");
      changeSelection([]);
      await reload(true);
    } catch (cause) {
      const staleSelection = cause.code === "revision-conflict" || cause.status === 404;
      pushToast(staleSelection
        ? (patch.delete ? t("所选任务已变化，未执行删除。请核对最新内容后重新确认。") : t("所选任务已变化，未执行批量操作。请核对最新内容后重试。"))
        : cause.message, "error");
      if (cause.status === 409 || staleSelection) await reload(true);
    } finally {
      pendingBatch.current = false;
      setBusy(false);
    }
  };

  // Moving across date groups remounts the row. Restore lost keyboard
  // focus only in this view and never steal it from an intervening action.
  const dateFocus = React.useRef(null);
  React.useLayoutEffect(() => {
    const pending = dateFocus.current;
    if (!pending) return;
    const root = scroller.current;
    if (!root || pending.scope !== scope || pending.page !== window.page) {
      dateFocus.current = null;
      return;
    }
    if (pending.trigger.isConnected) return;
    dateFocus.current = null;
    if (root.ownerDocument.activeElement !== root.ownerDocument.body) return;
    if (!sorted.some(task => sameTaskChoice(pending.choice, task) && task.dueDate === pending.date)) {
      // Moving to tomorrow can remove the final result from the due filter.
      if (preset === "due" && tasks.some(task => sameTaskChoice(pending.choice, task) && task.dueDate === pending.date))
        root.querySelector(".sk-due-filter input")?.focus();
      return;
    }
    const moved = Array.from(root.querySelectorAll("[data-sk-date-row]")).find(node => node.dataset.skDateRow === pending.choice.id);
    (moved || root.querySelector(".sk-task-row-main"))?.focus();
  }, [scope, sorted, window.page, tasks, preset]);
  // Resolve local calendar days on activation: an open board can cross midnight or a DST change.
  const setRelativeDueDate = async (task, offset, trigger) => {
    const due = relativeDueDate(offset);
    const pending = trigger && trigger.ownerDocument.activeElement === trigger
      ? { scope, page: window.page, choice: taskChoice(task), date: due, trigger } : null;
    dateFocus.current = pending;
    const saved = await onSetDueDate(task.id, due);
    if (!saved && dateFocus.current === pending) dateFocus.current = null;
  };

  const listHeaderBar = isListMode ? h("div", { className: "sk-list-controls" },
    onListGroup ? h("div", { className: "sk-batch-group" },
      h("span", { className: "sk-batch-label" }, t("分组")),
      h(OptionPills, {
        label: t("列表分组"),
        value: listGroup,
        segmented: true,
        onChange: (next) => {
          setChecked([]); setDeleteReview(null);
          if (preset === "due" && next !== "schedule") onPreset("");
          onListGroup(next);
        },
        options: Object.entries(LIST_GROUP_LABELS).filter(([value]) => !host?.standalone || value !== "hierarchy").map(([value, label]) => ({ value, label })),
      })) : null,
    h("div", { className: "sk-batchbar", style: { margin: 0 } },
      dueFilter,
      reviewFilter,
      openFilter,
      casualFilter,
      effectiveMode === "list" && window.count > 1 && h("button", { className: "sk-btn", type: "button",
        disabled: busy || (!spare && !!availableRows.length), onClick: togglePage },
        !availableRows.length ? t("取消本页选择") : spare && availableRows.length > spare ? t("再选本页 {0} 项", [spare]) : t("选择本页")),
      effectiveMode === "list" && sorted.length > 0 && (sorted.length <= LIST_SELECTION_LIMIT ||
        (window.page === 0 && !sorted.slice(LIST_SELECTION_LIMIT).some(task => checkedIds.has(task.id)))) ?
        h("button", { className: "sk-btn", type: "button", disabled: busy || active.length >= Math.min(sorted.length, LIST_SELECTION_LIMIT),
          onClick: () => changeSelection(sorted.slice(0, LIST_SELECTION_LIMIT).map(taskChoice)) },
        sorted.length > LIST_SELECTION_LIMIT ? t("选择前 200 项") : t("全选")) : null)) : null;

  const statusLockedByArchive = selected.some((task) => task.archived);
  const archivedCount = selected.filter(task => task.archived).length;
  const mixedArchive = archivedCount > 0 && archivedCount < selected.length;
  const batchActionBar = isListMode && effectiveMode === "list" && active.length > 0 ? h("div", { className: "sk-batchbar is-active", role: "region", "aria-label": t("批量操作"), ref: actionBar, tabIndex: -1,
    onKeyDown: event => {
      if (confirmBatchDelete && event.key === "Escape" && !isComposingKey(event)) {
        event.preventDefault(); event.stopPropagation(); cancelDelete();
      }
    } },
    h("button", { className: "sk-text", type: "button", disabled: busy, onClick: () => changeSelection([]) },
      active.length === 1 ? t("取消选择 1 项") : t("取消选择 {0} 项", [active.length])),
    (otherPages > 0 || !spare) && h("span", { className: "sk-note-tiny", role: "status" },
      [otherPages > 0 && t("其中 {0} 项在其他页", [otherPages]), !spare && t("已到 200 项上限")].filter(Boolean).join(" · ")),
    canBatchAccept ? h("button", { className: "sk-btn primary", type: "button", disabled: busy, onClick: () => batch({ accept: true }) }, t("批量验收")) : null,
    versionReview ? h("button", { className: "sk-text sk-link-text", type: "button", disabled: busy,
      onClick: () => onOpen(versionReview.id, "versions") }, t("有版本待处理，请逐项验收")) : null,
    hasIncompleteSelection ? h("span", { className: "sk-note-tiny" }, t("所选任务还有未完成的子任务")) : null,
    needsIndividualReview ? h("span", { className: "sk-note-tiny", role:"status" },
      t("有任务尚待核实，请打开详情逐项验收。")) : null,
    h("div", { className: "sk-batch-group" },
      h("span", { className: "sk-batch-label" }, t("状态")),
      h(OptionPills, {
        label: t("批量状态"),
        value: "",
        compact: true,
        disabled: busy || statusLockedByArchive,
        onChange: (nextStatus) => { if (nextStatus) void batch({ status: nextStatus }); },
        options: STATUS_ORDER.map((value) => ({ value, label: STATUS_META[value].label, dot: "is-" + value })),
      })),
    statusLockedByArchive ? h("span", { className: "sk-note-tiny" }, t("请先恢复归档任务再更改状态")) : null,
    h("div", { className: "sk-batch-group" },
      h("span", { className: "sk-batch-label" }, t("优先级")),
      h(OptionPills, {
        label: t("批量优先级"),
        value: "",
        compact: true,
        disabled: busy,
        onChange: (nextPrio) => { if (nextPrio) void batch({ priority: nextPrio }); },
        options: PRIORITY_ORDER.map((value) => ({ value, label: priorityOption(value) })),
      })),
    activeProjects.length > 0 ? h("div", { className: "sk-batch-group" },
      h("span", { className: "sk-batch-label" }, t("项目")),
      activeProjects.length <= 4
        ? h(OptionPills, {
            label: t("批量归属项目"),
            value: "",
            compact: true,
            disabled: busy,
            onChange: (nextProj) => { if (nextProj) void batch({ projectId: nextProj === "__none" ? null : nextProj }); },
            options: [
              ...activeProjects.map((item) => ({ value: item.id, label: item.displayName || item.name })),
              { value: "__none", label: t("移出项目") },
            ],
          })
        : h("select", {
            className: "sk-select", "aria-label": t("批量归属项目"), value: "", disabled: busy,
            onChange: (event) => { if (event.target.value) void batch({ projectId: event.target.value === "__none" ? null : event.target.value }); },
          },
            h("option", { value: "" }, t("归属项目…")),
            h("option", { value: "__none" }, t("移出项目")),
            activeProjects.map((item) => h("option", { key: item.id, value: item.id }, item.displayName || item.name)))) : null,
    selected.length > archivedCount ? h("button", { className: "sk-btn", type: "button", disabled: busy, onClick: () => batch({ archived: true }) },
      mixedArchive ? t("归档 {0} 项", [selected.length - archivedCount]) : t("归档")) : null,
    archivedCount ? h("button", { className: "sk-btn", type: "button", disabled: busy, onClick: () => batch({ archived: false }) },
      mixedArchive ? t("恢复 {0} 项", [archivedCount]) : t("恢复")) : null,
    h("button", {
      className: cx("sk-btn", !confirmBatchDelete && "danger-ghost"),
      type: "button", ref: deleteTrigger, "aria-expanded": confirmBatchDelete,
      disabled: busy,
      onKeyDown: event => { if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault(); },
      onClick: event => {
        if (event?.detail > 1) return;
        if (confirmBatchDelete) { cancelDelete(); return; }
        const revisions = selectedRevisions();
        if (!revisions) {
          pushToast(t("部分任务缺少可核对的版本。请刷新列表；若仍无法删除，请先打开并保存这些任务。"), "error");
          return;
        }
        setDeleteReview({ scope, ids: active, revisions });
      },
    }, confirmBatchDelete ? t("取消删除") : t("删除")),
    // Keep the original target non-destructive: a double click or repeating Enter on it cannot confirm.
    confirmBatchDelete ? h("button", { className: "sk-btn danger", type: "button", disabled: busy,
      onClick: event => { if (!(event?.detail > 1)) void batch({ delete: true }); },
    }, t("确认删除 {0} 项", [active.length])) : null,
    confirmBatchDelete ? h("span", { className: "sk-note-tiny", role: "status" },
      t("本次任务会全部进入回收站。回收站最多保留 250 项，空间不足时会整批移除最早的记录。")) : null) : null;

  const row = (task, depth = 0, { allowQuickDate = false, offPageParent } = {}) => {
    const signal = signals.get(task.id);
    const pending = mode === "attention" ? task.pendingSessions || [] : [];
    const artifacts = scopeContext?.tools?.length && !scopeContext.tools.includes("dsh") ? [] : artifactsOf(task), primaryArtifact = primaryArtifactOf(artifacts);
    const sessionState = sessionLiveState(task, host), status = STATUS_META[statusOf(task)].label;
    const progress = task.status === "done"
      ? (task.completionBasis === "user" ? manualCompletionInfo(task)?.label : taskProgressLabel(task))
      : taskOverviewProgress(task)?.label;
    const summary = pending.length ? null : signal
      ? [signal.label !== progress && signal.label, signal.versions?.length && signal.kind === "acceptance"
          ? deliveryActionText(signal.versions[0]) : signal.text].filter(Boolean).join(" · ")
      : task.status === "done" ? null : task.nextSteps?.[0] || goalInfoOf(task)?.text;
    const rowMeta = [offPageParent ? t("父任务") + ": " + offPageParent.title : "",
      effectiveMode === "project" ? (scopeContext?.workspace === task.workspaceId ? "" : task.workspaceTitle) :
      effectiveMode === "hierarchy" ? (scopeContext?.project && scopeContext.project === task.projectId ? "" : task.projectDisplayName || task.projectName)
        : taskScopeLabel(task, scopeContext), task.archived ? t("已归档") : status,
      !host?.standalone && task.lockedFields?.includes("status") ? t("状态已固定") : "",
      progress && progress !== t("进度未知") && progress !== status ? progress : "",
      task.priority && (task.priority !== "P2" || task.lockedFields?.includes("priority")) ? priorityOption(task.priority) : "",
      signal?.kind === "due" ? "" : dueLabel(task), artifacts.length === 1 ? t("1 个来源文件") : artifacts.length ? t("{0} 个来源文件", [artifacts.length]) : ""];
    const actions = [];
    if (mode === "attention" && !pending.length) {
      const ready = awaitsAcceptance(task, signal, primaryArtifact);
      const remaining = ready ? unfinishedSubtasks(task) : 0;
      const failedId = signal?.kind === "failed" ? signal.sessionId : null;
      const source = failedId || signal?.sessionId || primaryArtifact?.sessionId || task.primarySessionId || sessionContextOf(task).sessionId;
      const reviewDelivery = ready && (primaryArtifact?.kind === "deliverable" || (!scopeContext?.tools?.length && task.reportedFiles?.length)) && onOpen;
      // Each row leads with a single useful next step. Reviewing evidence and
      // jumping to an unchecked item never write to the card or send a message.
      const checklist = remaining && onOpen ? ["checklist", t("查看剩余 {0} 项子任务", [remaining]), () => onOpen(task.id, "remaining")] : null;
      const issue = task.issues?.length && onOpen ? ["issues", t("查看问题"), () => onOpen(task.id, "issues")] : null;
      const dependency = signal?.kind === "dependency" && signal.taskId && onOpen
        ? ["dependency", t("查看前置任务"), () => onOpen(signal.taskId)] : null;
      const details = onOpen ? ["details", t("查看任务详情"), () => onOpen(task.id)] : null;
      const receipt = reviewDelivery ? ["delivery", primaryArtifact?.kind === "deliverable" ? t("查看交付物") :
        t("查看文件引用"), () => onOpen(task.id, "delivery")] : null;
      const preview = !receipt && primaryArtifact?.path && onPreviewArtifact
        ? ["preview", primaryArtifact.kind === "deliverable" ? t("查看交付物") : t("查看文件"), () => onPreviewArtifact(task, primaryArtifact)] : null;
      const session = source && openSession ? ["source", failedId ? t("打开失败会话") : t("打开来源"), () => openSession(source, task)] : null;
      const resume = onContinue && statusOf(task) !== "done"
        ? ["continue", t("继续"), () => onContinue(task, ready ? "verify" : statusOf(task) === "blocked" ? "unblock" : "continue")] : null;
      const accept = ready && !remaining && onAccept ? ["accept", acceptanceActionLabel(task), () => onAccept(task)] : null;
      const version = signal?.versions?.[0];
      const reviewVersion = version && ["version", "acceptance", "review", "due"].includes(signal.kind)
        ? ["version", deliveryActionLabel(version), () => taskActions.version(task, version)] : null;
      const lead = reviewVersion || checklist || (failedId && session) || dependency || issue || receipt || accept ||
        (signal?.kind === "waiting_user" && session) || details || resume || session || preview;
      if (lead) actions.push(lead, ...[issue, receipt || preview, session, resume, accept].filter(a => a && a !== lead));
    }
    return h("li", { key: taskChoiceKey(task), className: cx("sk-task-row", (pending.length > 0 || actions.length > 0) && "has-session-actions"),
      style: { "--sk-depth": Math.min(depth, 5) }, ...taskActions.handlers(task) },
      effectiveMode === "list" ? h("input", {
        type: "checkbox", "aria-label": t("选择 {0}", [task.title]), checked: checkedIds.has(task.id),
        disabled: busy || (!spare && !checkedIds.has(task.id)),
        onChange: (event) => toggleRowCheck(task, event.target.checked, Boolean(event.nativeEvent?.shiftKey || event.shiftKey)),
      }) : null,
      h("button", { className: "sk-task-row-main", type: "button", "data-sk-date-row": effectiveMode === "schedule" ? task.id : undefined,
        "aria-haspopup": "dialog", onClick: () => onOpen(task.id) },
        h("span", { className: "sk-task-row-title" }, h("span", { className: cx("sk-dot", "is-" + statusOf(task)) }), task.title),
        summary ? h("span", { className: "sk-task-row-summary" }, summary) : null,
        h("span", { className: "sk-task-row-meta" },
          SessionStateBadge({ state: sessionState, showLabel: true }),
          rowMeta.filter(Boolean).join(" · "))),
      allowQuickDate && onSetDueDate && !task.archived && statusOf(task) !== "done" ? h("span", {
        className: "sk-row-due-quick", role: "group", "aria-label": task.title },
        h("button", { type: "button", className: "sk-text", onClick: event => setRelativeDueDate(task, 0, event?.currentTarget) },
          task.dueDate ? t("改到今天") : t("设今天")),
        h("button", { type: "button", className: "sk-text", onClick: event => setRelativeDueDate(task, 1, event?.currentTarget) },
          task.dueDate ? t("改到明天") : t("设明天"))) : null,
      h("div", { className: "sk-row-tools" },
        !busy && taskActions.complete && h(SimpleDone, { task, onComplete: taskActions.complete }),
        taskActions.button(task)),
      actions.length ? h("div", { className: "sk-attention-actions" },
        actions.map(([key, label, invoke], index) => h("button", {
          key, className: cx("sk-btn", index === 0 ? "primary" : "ghost"), type:"button", onClick: (event) => {
            if (["delivery", "checklist", "issues", "dependency", "details"].includes(key)) event?.currentTarget?.focus({ preventScroll: true });
            invoke();
          },
        }, label))) : null,
      renderPendingInteractions(pending, { openSession, pushToast }));
  };

  if (effectiveMode === "schedule") {
    const schedules = !host?.standalone && h(NativeSchedules, { openSession });
    if (!groups.length) return h("div", { ref: scroller, className: "sk-collection" }, listHeaderBar, schedules,
      h(TaskEmptyState, { title: preset === "due" ? t("没有逾期或今天到期的任务") :
        preset === "review" ? t("当前范围没有待确认任务") : preset === "casual" ? t("当前范围没有闲聊任务") :
        tasks.length ? t("当前范围没有未完成的任务") : emptyText, help: !tasks.length ? emptyHelp : null,
        onAction: preset === "due" ? () => togglePreset("due", false) : !tasks.length ? onClear : null,
        label: preset === "due" ? t("查看完整日程") : clearLabel }));
    return h("div", { ref: scroller, className: "sk-collection", "aria-label": t("任务日程") }, listHeaderBar, schedules, pager,
      window.sections.map(({ key, title, items, visible, open }) => {
        const rows = open ? h("ul", { className: "sk-task-list" }, visible.map((task) => row(task, 0, { allowQuickDate: key === "undated" || key === "overdue" }))) : null;
        return key === "undated"
          ? h("details", { key, className: "sk-workspace-group", open,
              onToggle: (event) => { if (event.currentTarget.open !== open) setDisclosure("schedule:undated", event.currentTarget.open); } },
            h("summary", null, title, h("span", null, items.length)), rows)
          : h("section", { key, className: "sk-schedule-group", "data-deadline": key }, h("h2", null, title, h("span", null, items.length)), rows);
      }));
  }

  const attentionUnlinked = mode === "attention" ? unlinkedPending : [];
  if (!sorted.length && !attentionUnlinked.length) {
    if (otherMatches) return h("div", { className: "sk-collection" }, otherMatches);
    const title = preset === "casual" ? t("当前范围没有闲聊任务") :
      preset === "review" ? t("当前范围没有待确认任务") :
      mode === "attention" && tasks.length ? t("当前没有待处理事项") : emptyText;
    return h("div", { className: "sk-collection" }, listHeaderBar,
      h(TaskEmptyState, { title, help: title === emptyText ? emptyHelp : null,
        onAction: !preset ? onClear : null, label: clearLabel },
        !isListMode ? h(React.Fragment, null, reviewFilter, openFilter, casualFilter) : null));
  }
  if (effectiveMode === "hierarchy" || effectiveMode === "project") {
    const pageIds = new Set(window.sections.flatMap(({ visible }) => visible.map(({ task }) => task.id)));
    return h("div", { ref: scroller, className: "sk-collection" }, listHeaderBar, pager, window.sections.map(({ key, title, items, visible, open }) =>
      h("details", { key, className: "sk-workspace-group", open,
        onToggle: (event) => { if (event.currentTarget.open !== open) setDisclosure("workspace:" + key, event.currentTarget.open); } },
        h("summary", null, title, h("span", null, items.length)),
        open ? h("ul", { className: "sk-task-list" }, visible.map(({ task, depth, parent }) =>
          row(task, depth, { offPageParent: parent && !pageIds.has(parent.id) ? parent : null }))) : null)));
  }
  const taskList = (items) => h("ul", { className: "sk-task-list" }, items.map((task) => row(task)));
  const rows = mode === "attention" ? window.sections.map(({ key, items, visible }) => {
    const title = attentionSectionTitle(key);
    return h("section", { key, className: "sk-attention-section", "aria-label": title },
      h("div", { className: "sk-attention-section-head" }, h("h2", null, title, h("span", null, items.length)),
        key === "review" && items.length >= 2 && onOrganizeReview
          ? h("button", { className: "sk-text", type: "button", onClick: onOrganizeReview }, t("批量整理")) : null),
      taskList(visible));
  }) : taskList(sorted.slice(window.start, window.end));
  return h("div", { ref: scroller, className: "sk-collection" },
    otherMatches,
    attentionUnlinked.length > 0 ? h("div", { className: "sk-attention-unlinked" },
      h("div", { className: "sk-attention-unlinked-head" }, t("活跃会话待处理（{0}）", [attentionUnlinked.length])),
      h(AttentionSessionPage, { key: scope, sessions: attentionUnlinked, openSession, pushToast })) : null,
    listHeaderBar,
    batchActionBar,
    mode === "attention" ? h("div", { ref: attentionStart }, pager, rows) : pager,
    mode === "attention" ? null : rows,
    batchActionBar && h("button", { ref: jump, type: "button", className: "sk-btn primary sk-batch-jump", hidden: true,
      onClick: () => {
        actionBar.current?.scrollIntoView({ block: "start" });
        actionBar.current?.focus({ preventScroll: true });
      } }, t("批量操作（{0}）", [active.length])));
}

// Both hosts share the same picker. Native conversations have their own
// permission flow. Never probe the MiniMax multi-account index implicitly.
function availableLocalTools(native, automatic = false) {
  return Object.keys(TOOL_NAMES).filter(key => key !== native && !(automatic && ["minimax", "pi", "grok"].includes(key)));
}

const TOOL_NAMES = { dsh: "DSH", codex: "Codex", opencode: "OpenCode", claude: "Claude Code", workbuddy: "WorkBuddy", antigravity: "Antigravity", minimax: "MiniMax Code", pi: "pi", grok: "Grok Build" };
function SourceReadNotice({ tools }) {
  return h(React.Fragment, null,
    tools.includes("pi") && h("p", { className: "sk-note-tiny", role: "status" },
      t("查找和刷新 pi 时会在本机读取日志首尾，提取目录、标题和时间。选中会话后才分析回复。")),
    tools.includes("grok") && h("p", { className: "sk-note-tiny", role: "status" },
      t("Grok Build 2.x 只列出会话信息。要提取进展，请粘贴回复。")));
}

function taskTools(task) {
  const ids = new Set([...(task.externalRefs || []), ...(task.localFiles || [])].map((ref) => ref.tool));
  if (!ids.size || task.hasDshSource === true || task.sessions?.length || task.primarySessionId) return ["dsh", ...ids];
  return [...ids];
}

function availableTaskTools(tasks, project, workspace) {
  const tools = new Set(["dsh"]);
  for (const task of tasks) {
    if (project && (task.projectId || "__none") !== project) continue;
    if (workspace && task.workspaceId !== workspace) continue;
    for (const tool of taskTools(task)) tools.add(tool);
  }
  return Object.keys(TOOL_NAMES).filter((tool) => tools.has(tool));
}

function sourceDirectoryKey(directory) {
  if (!directory) return "";
  if (/^(?:[a-z]:[\\/]|\\\\)/i.test(directory)) {
    const value = directory.replace(/\\/g, "/");
    return /^[a-z]:\/+$/i.test(value) ? value.slice(0, 3) : value.replace(/\/+$/, "");
  }
  return directory.replace(/\/+$/, "") || "/";
}

function matchingSourceWorkspaces(directory, workspaces) {
  const key = sourceDirectoryKey(directory);
  return workspaces.filter((w) => w.included !== false && w.path && sourceDirectoryKey(w.path) === key);
}

function suggestedSourceScope(directory, tool, connections, projects, workspaces) {
  const matches = matchingSourceWorkspaces(directory, workspaces);
  const scopes = new Set(projects.filter((p) => !p.archived).map((p) => "project:" + p.id));
  for (const workspace of matches) scopes.add("ws:" + workspace.id);
  const key = sourceDirectoryKey(directory);
  const known = connections.filter((c) => sourceDirectoryKey(c.directory) === key && scopes.has(c.scope));
  const selected = Array.isArray(tool) ? tool : [tool];
  const previous = new Set(known.filter((c) => selected.includes(c.tool)).map((c) => c.scope));
  if (previous.size === 1) return [...previous][0];
  if (previous.size > 1 || matches.length > 1) return "";
  if (matches.length) return "ws:" + matches[0].id;
  const alternatives = new Set(known.map((c) => c.scope));
  if (alternatives.size > 1) return "";
  return alternatives.size ? [...alternatives][0] : "new";
}

// This preference controls suggestions only. Saved source permissions live in the board state.
const PROJECT_DISCOVERY_KEY = "sk:project-discovery";
const projectDiscoveryListeners = new Set();
let sessionDiscoveryPreference;
function readProjectDiscovery() {
  try { return localStorage.getItem(PROJECT_DISCOVERY_KEY) !== "off"; } catch { return sessionDiscoveryPreference ?? false; }
}
function useProjectDiscovery() {
  const [auto, setAuto] = React.useState(readProjectDiscovery);
  React.useEffect(() => {
    const sync = () => setAuto(readProjectDiscovery());
    const onStorage = event => { if (!event.key || event.key === PROJECT_DISCOVERY_KEY) sync(); };
    projectDiscoveryListeners.add(sync);
    window.addEventListener("storage", onStorage);
    sync();
    return () => { projectDiscoveryListeners.delete(sync); window.removeEventListener("storage", onStorage); };
  }, []);
  return [auto, enabled => {
    sessionDiscoveryPreference = enabled;
    try { localStorage.setItem(PROJECT_DISCOVERY_KEY, enabled ? "on" : "off"); } catch { /* Private window: this session only. */ }
    for (const listener of projectDiscoveryListeners) listener();
  }];
}

function projectSnapshot(tasks, signals) {
  const counts = { running: 0, open: 0, done: 0, llm: 0, rules: 0, analyzedAt: 0 };
  const attention = [];
  for (const task of tasks) {
    if (task.archived) continue;
    if (statusOf(task) === "done") counts.done++;
    else counts.open++;
    if (taskRunningLabel(task)) counts.running++;
    const ai = aiInfoOf(task);
    if (ai?.analyzedAt) {
      if (ai.engine) counts[ai.engine]++;
      counts.analyzedAt = Math.max(counts.analyzedAt, ai.analyzedAt);
    }
    const signal = signals.get(task.id);
    if (signal) attention.push({ task, signal });
  }
  attention.sort((a, b) => compareAttentionTasks(a.task, a.signal, b.task, b.signal));
  return { ...counts, attention };
}
