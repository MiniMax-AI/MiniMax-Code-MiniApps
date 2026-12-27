// Project notes persist only after review. Never look up a source by task ID
// alone: restoring a backup can reuse an ID and moving a card changes its scope.
function memorySourceTask(source, tasks = [], projectId) {
  return source && tasks.find(task => task.projectId === projectId && !task.archived &&
    task.id === source.taskId && task.createdAt === source.createdAt);
}

// Resolve validity against the current board, including on the final read
// before handoff or AI. No timer writes or auto-updates to reviewed text.
function projectMemoryStatus(row, projectId, tasks, today, inventory = tasks) {
  if (row.source) {
    // Resolve identity against the complete authorized snapshot first. A
    // missing result in the filtered view can never authorize detaching it.
    if (!inventory) return "unavailable";
    const source = Array.isArray(inventory) ? inventory.find(task => task.id === row.source.taskId)
      : inventory.get(row.source.taskId);
    if (!source || (source.createdAt && source.createdAt !== row.source.createdAt)) return row.disabledAt ? "disabled" : "missing";
    if (!source.createdAt || !source.updatedAt) return "unavailable";
    if (source.archived) return "archived";
    if (source.projectId !== projectId) return "moved";
    if (tasks !== inventory && !memorySourceTask(row.source, tasks, projectId)) return "hidden";
    if (!row.disabledAt && source.updatedAt !== row.source.updatedAt) return "changed";
  }
  if (row.disabledAt) return "disabled";
  if (row.expiresOn && row.expiresOn < (today || localDateKey(Date.now()))) return "expired";
  return "active";
}

function projectMemoryStatusLabels() {
  return { active: t("可引用"), changed: t("来源有更新"), missing: t("来源任务已不存在"),
    hidden: t("来源被筛选隐藏"), unavailable: t("来源暂不可读取"),
    archived: t("来源任务已归档"), moved: t("来源任务已移出项目"),
    expired: t("已过期"), disabled: t("已停用") };
}

const memoryNeedsReview = state => state === "changed" || state === "expired" || state === "missing";

function projectMemoryPending(project, tasks, today, inventory = tasks) {
  if (!project?.memories?.length || project.archived) return 0;
  return project.memories.filter(row => memoryNeedsReview(projectMemoryStatus(row, project.id, tasks, today, inventory))).length;
}

function memoryRefinable(draft, project, tasks) {
  if (!project || project.archived || project.updatedAt !== draft.revision ||
      !["add", "edit"].includes(draft.action) || projectMemoryStatus(draft, project.id, tasks) !== "active") return false;
  if (draft.action === "add") return true;
  const current = project.memories?.find(row => row.id === draft.id);
  return !!current && projectMemoryStatus(current, project.id, tasks) === "active";
}

function projectMemorySeed(task) {
  const status = STATUS_META[statusOf(task)].label;
  const progress = taskProgressLabel(task);
  const header = [task.title, status, progress !== status && progress].filter(Boolean).join(" · ");
  const detail = (task.notes || "").trim() || (task.status !== "done" && task.nextSteps?.[0]) || task.goal?.text || "";
  const limit = 600 - header.length - 1;
  // Prefer recent notes. Mark an excerpt and avoid splitting a surrogate pair.
  const excerpt = detail.length > limit ? "…" + detail.slice(1 - limit).replace(/^[\uDC00-\uDFFF]/, "") : detail;
  return [header, excerpt].filter(Boolean).join("\n");
}

function memoryWithSource(draft, task) {
  const source = task && { taskId: task.id, createdAt: task.createdAt, updatedAt: task.updatedAt };
  const auto = task ? projectMemorySeed(task) : "";
  const text = !draft.text.trim() || draft.text === draft.auto ? auto : draft.text;
  return { ...draft, source, auto, text, dirty: true };
}

function projectMemoryKinds() {
  return { decision: t("决定"), constraint: t("约束"), lesson: t("经验"), context: t("背景") };
}

// These are local suggestions, never durable links. Keep their explanation
// separate from the saved row, review input and task continuation prompts.
const memoryStopWords = new Set((
  "任务 项目 工作 完成 核对 检查 验收 复核 测试 确认 更新 需要 必须 进行 保留 使用 整理 记录 提交 交付 之前 之后 " +
  "今天 明天 这个 这些 当前 所有 一个 一项 一种 两个 两项 两种 问题 要求 版本 文件 内容 结果 新增 修改 调整 方案 继续 支持 " +
  "the and for this that with from into before after both all must should have use keep need new update check " +
  "review verify inspect confirm task project work complete done file version changes deliver delivery tests test"
).split(" "));

function memoryTerms(value, segmenter) {
  const words = new Set();
  if (!safeMemoryText(value)) return words;
  const text = value.normalize("NFKC").toLowerCase();
  const add = word => {
    if (word.length <= 32 && !memoryStopWords.has(word) &&
        (/^[\p{Script=Han}]{2,}$/u.test(word) || /^[\p{L}][\p{L}\p{N}]{2,}$/u.test(word))) words.add(word);
  };
  if (segmenter) {
    // ICU can split a compound such as 校样 into consecutive single Han
    // characters. Never join across punctuation, whitespace or stop words.
    let previous = "";
    for (const { segment, isWordLike } of segmenter.segment(text)) {
      if (isWordLike) add(segment);
      const single = /^\p{Script=Han}$/u.test(segment) && !/[的与和或在请还要先前后了并需把将对做]/u.test(segment);
      if (previous && single) add(previous + segment);
      previous = single ? segment : "";
    }
  } else {
    for (const word of text.match(/[\p{L}\p{N}]+/gu) || []) add(word);
  }
  return words;
}

function projectMemoryRecommendations(project, tasks = [], targets, today = localDateKey(Date.now()), goal = "") {
  if (!project?.id || project.archived || !project.memories?.length || (!targets?.length && !goal)) return [];
  const active = new Map();
  for (const task of tasks) {
    if (task?.id && task.projectId === project.id && !task.archived) active.set(task.id, task);
  }
  const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter("zh", { granularity: "word" }) : null;
  // A typed planning goal is a local search, not authorization to include
  // a matching memory in the request. A review and a drawer use only the
  // numbered or open cards. Never scan notes or conversational data.
  const contexts = [];
  if (goal) {
    const terms = new Map();
    for (const word of memoryTerms(goal, segmenter)) terms.set(word, { name: t("项目目标"), weight: 5 });
    if (terms.size) contexts.push({ id: null, terms });
  }
  for (const { id, label } of targets || []) {
    const task = active.get(id);
    if (!task) continue;
    const terms = new Map();
    const field = (value, name, weight) => {
      for (const word of memoryTerms(value, segmenter)) if (!terms.has(word)) terms.set(word, { name, weight });
    };
    field(task.title, t("任务标题"), 5);
    for (const tag of task.tags || []) field(tag, t("标签"), 4);
    field(task.acceptanceCriteria, t("验收条件"), 3);
    for (const step of projectManualSteps(task)) if (!step.done) field(step.text, t("未勾选的步骤"), 3);
    field(task.goal?.text, t("任务目标"), 2);
    contexts.push({ id, label, terms });
  }
  if (!contexts.length) return [];
  const found = new Map(), kinds = projectMemoryKinds();
  for (const row of project.memories) {
    if (!Object.hasOwn(kinds, row.kind) || !safeMemoryText(row.text) ||
        projectMemoryStatus(row, project.id, tasks, today) !== "active") continue;
    const source = row.source && active.get(row.source.taskId);
    const words = memoryTerms(row.text, segmenter);
    let best = null;
    for (const { id, label, terms } of contexts) {
      const direct = source?.id === id;
      let score = 0, strongest = 0, reason;
      if (direct) {
        score = 100;
        reason = label ? t("来自{0}", [label]) : t("来自这项任务");
      } else {
        for (const word of words) {
          const hit = terms.get(word);
          if (!hit) continue;
          score = Math.min(40, score + hit.weight);
          if (hit.weight > strongest) {
            strongest = hit.weight;
            reason = (label ? label + " · " : "") + t("{0}含「{1}」", [hit.name, word]);
          }
        }
      }
      if (!score || best && score <= best.score) continue;
      best = { row, score, reason };
    }
    if (best) {
      const key = memoryFingerprint(row.text);
      if (best.score > (found.get(key)?.score || 0)) found.set(key, best);
    }
  }
  return [...found.values()].sort((a, b) => b.score - a.score ||
    b.row.updatedAt.localeCompare(a.row.updatedAt)).slice(0, 3);
}

function TaskMemorySuggestions({ task, project, tasks, pushToast }) {
  const locale = displayLocale(), today = localDateKey(Date.now());
  const matches = React.useMemo(() => projectMemoryRecommendations(project, tasks, [{ id: task.id }], today),
    [project, task, tasks, locale, today]);
  const pending = !project?.archived && project?.memories?.filter(row =>
    memorySourceTask(row.source, [task], project.id) && memoryNeedsReview(projectMemoryStatus(row, project.id, [task], today))).length;
  if (!matches.length && !pending) return null;
  const kinds = projectMemoryKinds();
  return h("details", { className: "sk-drawer-sec sk-drawer-fold sk-task-memories" },
    h("summary", null, matches.length > 0 && t("相关项目记忆（{0}）", [matches.length]),
      pending > 0 && h("span", { className: "sk-memory-count" }, t("{0} 条记忆待核对", [pending]))),
    pending > 0 && h("p", { className: "sub" }, t("请在项目记忆中核对关联内容。核对前暂停引用。")),
    matches.length > 0 && h("p", { className: "sub" }, t("仅供本机参考，不会自动加入会话或任务。")),
    matches.map(({ row, reason }) => h("article", { key: row.id, className: "sk-memory-item" },
      h("div", { className: "sk-memory-meta" }, h("strong", null, kinds[row.kind]),
        h("small", { className: "sk-memory-reason" }, reason)),
      h("p", null, row.text),
      h("button", { type: "button", className: "sk-text",
        onClick: () => copyCurrentMemory(project, row, pushToast) }, t("复制这条记忆")))));
}

async function copyCurrentMemory(project, row, pushToast) {
  try {
    const board = await inboxRequest(signal => apiRequest("/state?maintenance=summary", { signal }), null, 10000);
    const live = board.projects.find(item => item.id === project.id);
    const picked = { id: project.id, revision: project.updatedAt, items: [row] };
    if (!projectMemoryHandoff(live, picked, board.tasks)) throw new Error();
    await copyWithToast(row.text, t("项目记忆"), pushToast);
  } catch { pushToast(t("无法核对最新记忆，未复制。请刷新后重试。"), "error"); }
}

// Preserve the reviewed order. Replacing even one entry invalidates the
// whole selection, rather than silently dropping or substituting text.
function projectMemoryHandoff(project, picked, tasks) {
  if (!picked?.items?.length || project?.id !== picked.id || project.updatedAt !== picked.revision) return null;
  const current = new Map((project.memories || []).map(row => [row.id, row]));
  const kinds = projectMemoryKinds(), lines = [];
  for (const row of picked.items) {
    const next = current.get(row.id);
    if (!next || projectMemoryStatus(next, project.id, tasks) !== "active" ||
        next.createdAt !== row.createdAt || next.updatedAt !== row.updatedAt ||
        next.source?.taskId !== row.source?.taskId || next.source?.createdAt !== row.source?.createdAt ||
        next.source?.updatedAt !== row.source?.updatedAt || next.expiresOn !== row.expiresOn || next.disabledAt !== row.disabledAt ||
        next.kind !== row.kind || next.text !== row.text) return null;
    current.delete(row.id);
    lines.push("[" + kinds[row.kind] + "] " + row.text);
  }
  return lines.join("\n\n");
}

function ProjectMemoryModal({ project, tasks = [], inventory = tasks, onFilters, host, route, onClose, onSaved, pushToast, disabled }) {
  const ref = React.useRef(null);
  const [draft, setDraft] = React.useState(null);
  const [query, setQuery] = React.useState("");
  const [filter, setFilter] = React.useState("");
  const [leaving, setLeaving] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [uncertain, setUncertain] = React.useState(false);
  // A change notification can supersede the reload started by save(). Don't
  // offer another action on a revision the server has already replaced.
  const [savedFrom, setSavedFrom] = React.useState(null);
  const refreshing = savedFrom !== null && project?.updatedAt === savedFrom;
  const [message, setMessage] = React.useState("");
  const [picked, setPicked] = React.useState(null);
  const [preview, setPreview] = React.useState(null);
  const [candidates, setCandidates] = React.useState(false);
  const [refining, setRefining] = React.useState(false);
  const handoff = inventory && projectMemoryHandoff(project, picked, tasks);
  const canCopy = !!preview && preview === handoff && !disabled;
  const eligible = React.useRef(false);
  React.useLayoutEffect(() => {
    eligible.current = canCopy;
    return () => { eligible.current = false; };
  }, [canCopy]);
  const invalidateSelection = () => {
    setPicked(null);
    setPreview(null);
    setMessage(t("项目或记忆已变化，请重新选择。"));
  };
  React.useEffect(() => {
    if (picked && (!handoff || (preview && preview !== handoff))) invalidateSelection();
  }, [picked, handoff, preview]);
  const select = (row, include) => {
    const prior = handoff ? picked.items : [];
    const items = include ? [...prior, { ...row }] : prior.filter(item => item.id !== row.id);
    setPicked(items.length ? { id: project.id, revision: project.updatedAt, items } : null);
    setMessage("");
  };
  const copyHandoff = async () => {
    if (!canCopy || busy) return;
    setBusy(true);
    setMessage("");
    try {
      // An event in another window may still be in transit. Read through
      // the host without a cached response before changing the clipboard.
      const board = await inboxRequest(signal => apiRequest("/state?maintenance=summary", { signal }), null, 10000);
      if (!eligible.current) return;
      const live = board.projects.find(item => item.id === picked.id);
      if (projectMemoryHandoff(live, picked, board.tasks) !== preview) {
        invalidateSelection();
        await onSaved?.();
        return;
      }
      await copyWithToast(preview, t("项目交接摘要"), pushToast);
    } catch {
      setMessage(t("无法核对最新记忆，未复制。请刷新后重试。"));
    } finally { setBusy(false); }
  };
  const available = React.useMemo(() => !inventory ? [] : tasks.filter(task => project && task.projectId === project.id && !task.archived &&
    task.createdAt && task.updatedAt), [tasks, project, inventory]);
  const entries = project?.memories || [];
  const kinds = projectMemoryKinds();
  const adding = draft?.action === "add", removing = draft?.action === "remove";
  const disabling = draft?.action === "disable", reviewing = draft?.action === "review", detaching = draft?.action === "detach";
  const today = localDateKey(Date.now()), labels = projectMemoryStatusLabels();
  const expired = !!draft?.expiresOn && draft.expiresOn < today;
  const source = row => memorySourceTask(row.source, available, project?.id);
  // A replacement may reuse the same ID, and a stale revision may still
  // have its old title. Require an explicit re-selection before rebinding.
  const invalidChoice = adding && draft.source && source(draft)?.updatedAt !== draft.source.updatedAt;
  const status = row => projectMemoryStatus(row, project?.id, available, today, inventory);
  const restricted = state => ["hidden", "unavailable", "archived", "moved"].includes(state);
  const lost = row => row?.source && status({ ...row, disabledAt: null }) === "missing";
  const stale = draft && (project?.updatedAt !== draft.revision ||
    (detaching && !lost(draft)) ||
    (!removing && !disabling && !detaching && draft.source && source(draft)?.updatedAt !== draft.source.updatedAt));
  const blocked = !project || project.archived || disabled || busy || uncertain || refreshing;
  const duplicate = draft && !removing && entries.some(row => row.id !== draft.id &&
    (draft.candidate || row.kind === draft.kind) && memoryFingerprint(row.text) === memoryFingerprint(draft.text));
  const modelEnabled = host?.standalone ? !!host.reviewProject : !!route?.ok;
  const back = () => { setDraft(null); setLeaving(false); setMessage(""); };
  const close = () => {
    if (busy) return;
    if (refining) setRefining(false);
    else if (preview) { setPreview(null); setMessage(""); }
    else if (leaving) setLeaving(false);
    else if (draft?.dirty && !removing) setLeaving(true);
    else if (draft) back();
    else if (candidates) { setCandidates(false); setMessage(""); }
    else onClose();
  };
  useDialogFocus(ref, close);
  useBodyScrollLock(ref);
  React.useLayoutEffect(() => {
    const body = ref.current?.querySelector(".sk-modal-body");
    if (!body) return;
    body.scrollTop = 0;
    const next = leaving || removing || disabling ? ref.current.querySelector(".sk-modal-foot button") :
      draft ? body.querySelector("textarea") : body.querySelector("input");
    (next || body).focus({ preventScroll: true });
  }, [draft?.action, leaving, preview, refining, candidates, refreshing]);
  const start = (action, row) => {
    const task = row && source(row);
    if (action === "review" && row.source && !task) {
      if (!lost(row)) return;
      action = "detach";
    }
    setDraft({ action, revision: project.updatedAt, id: row?.id, kind: row?.kind || "decision",
      text: row?.text || "", expiresOn: row?.expiresOn || "", dirty: false,
      source: action === "review" && task ? { ...row.source, updatedAt: task.updatedAt } : row?.source });
    setMessage("");
  };
  const canSave = !blocked && !stale && !refining && draft && (removing || disabling || (!duplicate && draft.text.trim() &&
    (adding || reviewing || detaching || draft.dirty) && (!(reviewing || detaching) || !expired) && draft.text.length <= 600));
  const save = async () => {
    if (!canSave) return;
    const { id, kind, action, text } = draft;
    const memory = removing || disabling ? { action, id } : { action, kind, text: text.trim(),
      expiresOn: draft.expiresOn || null, ...(!adding && { id }),
      ...((adding || reviewing) && draft.source && { source: draft.source }) };
    setBusy(true);
    setMessage("");
    try {
      const { data } = await inboxRequest(signal => command("project.update", {
        id: project.id, expectedUpdatedAt: draft.revision, patch: { memory },
      }, signal), null, 20000);
      // Older DSH services can silently ignore unfamiliar patch fields.
      if (data?.id !== project.id || !Array.isArray(data.memories) || data.updatedAt === draft.revision) throw new Error();
      const saved = data.memories.find(row => id ? row.id === id : row.kind === kind && row.text === memory.text);
      const expected = detaching ? null : draft.source;
      if (removing ? !!saved : disabling ? !saved?.disabledAt :
          !saved || saved.disabledAt || saved.kind !== kind || saved.text !== memory.text ||
          (saved.expiresOn || null) !== memory.expiresOn || saved.source?.taskId !== expected?.taskId ||
          saved.source?.createdAt !== expected?.createdAt || saved.source?.updatedAt !== expected?.updatedAt) throw new Error();
      setSavedFrom(draft.revision);
      setPicked(null);
      setCandidates(false);
      back();
      setQuery("");
      if (filter !== "pending" || !projectMemoryPending(data, available, today, inventory)) setFilter("");
      pushToast(removing ? t("已移除项目记忆") : disabling ? t("已停用项目记忆") : t("已保存项目记忆"), "info");
    } catch (error) {
      setUncertain(!error?.status || error.status >= 500);
      setMessage(error?.code === "revision-conflict" ? t("项目或来源任务已变化，请核对后再保存。") :
        error?.status === 400 ? error.message : t("无法确认记忆是否已保存。请刷新后核对，避免重复提交。"));
    } finally {
      try { await onSaved?.(); } finally { setBusy(false); }
    }
  };
  const button = (label, onClick, inactive = false, style = "") => h("button", {
    className: cx("sk-btn", style), type: "button", disabled: busy || inactive, onClick,
  }, label);
  const sourceLabel = row => !row.source ? t("手动记录") :
    source(row)?.title || t("来源任务已不可见");
  const copy = text => copyWithToast(text, t("项目记忆"), pushToast);
  const term = query.trim().toLocaleLowerCase();
  const counts = new Map();
  const matches = entries.filter(row => {
    const state = status(row);
    counts.set(state, (counts.get(state) || 0) + 1);
    return (!filter || state === filter || (filter === "pending" && memoryNeedsReview(state))) &&
      (!term || (restricted(state) ? [kinds[row.kind], labels[state]] : [row.text, kinds[row.kind], sourceLabel(row)]).some(
      value => value.toLocaleLowerCase().includes(term)));
  });
  const pending = projectMemoryPending(project, available, today, inventory);
  const stamp = at => new Date(at).toLocaleString(displayLocale(), { dateStyle: "medium", timeStyle: "short" });
  const renderRow = row => {
    const state = status(row), active = state === "active", missing = lost(row);
    if (restricted(state)) return h("article", { key: row.id, className: "sk-memory-item", "data-state": state },
      h("div", { className: "sk-memory-meta" }, h("strong", null, kinds[row.kind]),
        h("small", { className: "sk-memory-state" }, labels[state]),
        state === "hidden" && onFilters && button(t("查看筛选"), onFilters, disabled, "ghost")),
      h("p", { className: "sub" }, state === "archived" ? t("恢复来源任务后可重新核对。") :
        state === "moved" ? t("来源回到本项目后可重新核对。") :
        state === "unavailable" ? t("连接恢复后再核对来源。") : t("恢复显示后可核对和引用这条记忆。")));
    return h("article", { key: row.id, className: "sk-memory-item", "data-state": state },
    h("div", { className: "sk-memory-meta" },
      h("label", null, h("input", { type: "checkbox", "aria-label": t("选择记忆 {0}", [row.text.slice(0, 50)]),
        checked: !!picked?.items.some(item => item.id === row.id), disabled: disabled || busy || !active,
        onChange: event => select(row, event.target.checked) }), h("strong", null, kinds[row.kind])),
      !active && h("small", { className: "sk-memory-state" }, labels[state]),
      h("time", { className: "sub", dateTime: row.updatedAt, title: stamp(row.createdAt) }, stamp(row.updatedAt))),
    h("p", null, row.text),
    h("div", { className: "sub" }, state === "missing" ? "" : sourceLabel(row),
      row.expiresOn && h("span", null, state !== "missing" && " · ", t("有效至 {0}", [row.expiresOn]))),
    h("div", { className: "sk-memory-tools" },
      active && button(t("复制"), () => copyCurrentMemory(project, row, pushToast), disabled, "ghost"),
      !project.archived && (active ? button(t("编辑"), () => start("edit", row), blocked, "ghost") :
        button(missing ? t("转为手动记录") : row.disabledAt ? t("核对并恢复") : t("核对更新"),
          () => start("review", row), blocked)),
      !project.archived && !row.disabledAt && button(t("停用"), () => start("disable", row), blocked, "ghost"),
      !project.archived && button(t("移除"), () => start("remove", row), blocked, "ghost")));
  };
  const list = () => h(React.Fragment, null,
    h("p", { className: "sub" }, t("记录以后仍要用的决定、约束和经验。随项目备份，不自动发给模型。")),
    pending > 0 && h("div", { className: "sk-memory-queue" },
      h("strong", { role: "status" }, t("{0} 条记忆待核对", [pending])),
      button(filter === "pending" ? t("查看全部") : t("仅看待核对"), () => {
        setQuery(""); setFilter(filter === "pending" ? "" : "pending");
      }, false, "ghost")),
    !project.archived && available.length > 0 && button(t("提炼候选"), () => {
      setCandidates(true); setMessage("");
    }, blocked || entries.length >= 60),
    entries.length > 0 && h("div", { className: "sk-memory-filter" },
      h("input", { className: "sk-input", type: "search", value: query,
      placeholder: t("搜索记忆、分类或来源"), "aria-label": t("搜索记忆、分类或来源"),
      onChange: event => setQuery(event.target.value) }),
      h("select", { className: "sk-select", "aria-label": t("记忆状态"), value: filter, onChange: e => setFilter(e.target.value) },
        h("option", { value: "" }, t("全部") + " (" + entries.length + ")"),
        (pending > 0 || filter === "pending") && h("option", { value: "pending" }, t("待核对") + " (" + pending + ")"),
        Object.entries(labels).filter(([key]) => counts.has(key) || filter === key)
          .map(([key, label]) => h("option", { key, value: key }, label + " (" + (counts.get(key) || 0) + ")")))),
    entries.length > (counts.get("active") || 0) && h("p", { className: "sub" }, t("仅可引用的记忆会参与推荐、交接和复盘。")),
    entries.length > 0 && h("div", { className: "sk-memory-meta" },
      h("span", { className: "sub" }, t("按勾选顺序整理交接摘要。")),
      handoff && button(t("清空选择"), () => setPicked(null), false, "ghost")),
    entries.length === 0 && h("p", { className: "sk-memory-empty" }, project.archived ? t("暂无项目记忆") :
      t("可以手动记录，也可以从一项任务的进展开始。")),
    entries.length > 0 && !matches.length && h("p", { role: "status" }, t("没有匹配的记忆")),
    entries.length >= 60 && h("p", { role: "status" }, t("项目记忆已满，请先整理已有记录。")),
    matches.map(renderRow));
  const latest = reviewing && !stale && source(draft);
  const original = latest && entries.find(row => row.id === draft.id);
  const updated = original && original.source?.updatedAt !== latest.updatedAt;
  const locale = displayLocale();
  const evidence = React.useMemo(() => updated ? memoryUpdateEvidence(project, original, latest) : null,
    [updated, original, latest, project, locale]);
  const selected = evidence?.items.find(item => item.text === draft.evidence) || evidence?.items[0];
  const sameText = original && original.text === draft.text;
  const restore = () => setDraft({ ...draft, text: original.text, kind: original.kind, dirty: true });
  const compare = () => h("div", { className: "sk-memory-check sk-memory-compare" },
    h("div", null, h("strong", null, t("原记忆 · {0}", [kinds[original.kind]])),
      h("small", { className: "sub" }, t("上次核对的来源 · {0}", [stamp(original.source.updatedAt)])),
      h("p", null, original.text)),
    h("div", null, h("strong", null, t("当前任务 · {0}", [stamp(latest.updatedAt)])),
      h("small", { className: "sub" }, latest.title),
      evidence.retained && h("p", { className: "sub" },
        t("仍可在{0}中找到原文。", [evidence.retained.fields.join(" · ")])),
      !selected && !evidence.retained && h("p", { className: "sub" },
        t("没有找到同类依据。请核对任务后决定是否保留。")),
      selected && h(React.Fragment, null,
        evidence.items.length > 1 && h("label", { className: "sk-field" },
          t("选择一条依据（{0}）", [evidence.items.length]),
          h("select", { className: "sk-select", "aria-label": t("核对依据"), value: selected.text,
            disabled: busy || refining, onChange: event => setDraft({ ...draft, evidence: event.target.value }) },
          evidence.items.map((item, i) => h("option", { key: item.text, value: item.text }, (i + 1) + " · " + item.text)))),
        h("p", { className: "sk-memory-evidence" }, selected.text),
        h("small", { className: "sub" }, selected.fields.join(" · "),
          selected.overlap.length > 0 && " · " + t("共同词语：{0}", [selected.overlap.slice(0, 3).join(" · ")])),
        h("div", { className: "sk-memory-tools" },
          button(t("填入此建议"), () => setDraft({ ...draft, text: selected.text, kind: original.kind,
            dirty: true }), draft.text === selected.text, "ghost"),
          modelEnabled && !draft.attempted && sameText && memoryUpdatePrompt(project, draft, available, selected) &&
            button(t("预览 AI 更新"), () => setRefining(true), blocked || stale)),
        modelEnabled && !safeMemoryText(original.text) &&
          h("p", { className: "sub" }, t("含敏感信息、路径或指令的内容仅可在本机使用。"))),
      h("details", null, h("summary", null, t("查看任务摘要")), h("p", null, projectMemorySeed(latest)))),
    h("div", null, h("strong", null, sameText ? t("保存时保留原文") : t("保存后将替换原文")),
      !sameText && h("p", null, draft.text),
      (!sameText || draft.kind !== original.kind) && button(t("还原原文"), restore, busy, "ghost")),
    h("small", { className: "sub" }, t("核对后可保留原文或修改，保存时将关联到当前任务版本。")));
  const edit = () => h("div", { className: "sk-memory-form" },
    detaching && h("p", { role: "status" }, t("保存后将解除来源关联，作为可引用的手动记忆。")),
    updated ? compare() : latest && h("div", { className: "sk-memory-check" },
      h("strong", null, t("当前任务 · {0}", [stamp(latest.updatedAt)])),
      h("p", null, projectMemorySeed(latest)),
      h("small", { className: "sub" }, t("核对后可保留原文或修改，保存时将关联到当前任务版本。")),
      !sameText && button(t("还原原文"), restore, busy, "ghost")),
    h("label", { className: "sk-field" }, t("记忆分类"),
      h("select", { className: "sk-select", "aria-label": t("记忆分类"), value: draft.kind, disabled: busy,
        onChange: e => setDraft({ ...draft, kind: e.target.value, dirty: true }) },
      Object.entries(kinds).map(([key, value]) => h("option", { key, value: key }, value)))),
    adding && !draft.candidate && (available.length > 0 || draft.source) && h("label", { className: "sk-field" }, t("来源任务"),
      h("select", { className: "sk-select", "aria-label": t("来源任务"),
        value: invalidChoice ? "__stale" : draft.source?.taskId || "", disabled: busy,
        onChange: e => setDraft(memoryWithSource(draft, available.find(item => item.id === e.target.value))) },
      invalidChoice && h("option", { value: "__stale", disabled: true }, labels[status(draft)]),
      h("option", { value: "" }, t("手动记录")),
      available.map(task => h("option", { key: JSON.stringify([task.id, task.createdAt]), value: task.id }, task.title)))),
    (!adding || draft.candidate) && draft.source && !latest && h("div", { className: "sub" }, sourceLabel(draft)),
    h("label", { className: "sk-field" }, t("记忆内容"),
      h("textarea", { className: "sk-textarea", "aria-label": t("记忆内容"), rows: 6,
        value: draft.text, maxLength: 600, disabled: busy, onChange: e => setDraft({ ...draft, text: e.target.value, dirty: true }) })),
    h("span", { className: "sub" }, draft.text.length + "/600"),
    h("label", { className: "sk-field" }, t("有效至（含当天，留空长期有效）"),
      h("input", { className: "sk-input", type: "date", "aria-label": t("记忆有效期"), max: "9999-12-31",
        value: draft.expiresOn || "", disabled: busy, onChange: e => setDraft({ ...draft, expiresOn: e.target.value, dirty: true }) })),
    expired && h("p", { role: "status" }, t("有效期已过，请延长或清空日期后再引用。")),
    h("p", { className: "sub" }, t("只保存你核对的文字。选择来源可填入进展摘要，手动修改的内容会保留。")),
    duplicate && h("p", { role: "alert" }, t("已有相同记忆，请核对后再保存。")),
    draft.candidate && draft.text !== draft.candidate &&
      h("details", null, h("summary", null, t("查看提取依据")), h("p", { className: "sk-memory-preview" }, draft.candidate)),
    modelEnabled && !draft.attempted && draft.text.trim() && !duplicate && memoryRefinable(draft, project, available) && (safeMemoryText(draft.text) ?
      button(t("预览 AI 提炼"), () => setRefining(true), blocked || stale) :
      h("p", { className: "sub" }, t("含敏感信息、路径或指令的内容仅可在本机使用。"))));
  return h("div", { className: "sk-modal-mask", "data-window-drag-exclude": "" },
    h("section", { ref, className: "sk-modal sk-memory", role: "dialog", "aria-modal": "true", "aria-label": t("项目记忆") },
      h("h3", null, t("项目记忆"), project && " · " + project.name),
      h("div", { className: "sk-modal-body", tabIndex: -1 },
        !project && h("p", { role: "alert" }, t("项目不存在")),
        project?.archived && h("p", { role: "status" }, t("已归档项目仅可查看和复制记忆。")),
        refining ? h(MemoryRefinement, { project, draft, host, route, tasks: available, evidence: selected,
          stale: stale || blocked || (!reviewing && !memoryRefinable(draft, project, available)),
          onAttempt: () => setDraft(item => ({ ...item, attempted: true })),
          onAdopt: text => { setDraft(item => ({ ...item, text, dirty: true })); setRefining(false); } }) :
          preview ? canCopy && h(React.Fragment, null,
          h("strong", null, t("项目交接摘要")),
          h("p", { className: "sub" }, t("只复制下方文字，不附加项目名和来源。请先核对敏感信息。")),
          h("p", { className: "sk-memory-preview" }, preview)) :
          leaving ? h("p", null, t("放弃尚未保存的项目记忆？")) :
          removing || disabling ? h(React.Fragment, null, h("strong", null, disabling ?
            t("停用后将退出推荐、交接和复盘，可随时核对并恢复。") : t("移除这条项目记忆？来源任务会保留。")),
            h("p", { className: "sk-memory-preview" }, draft.text)) : draft ? edit() :
              candidates ? h(MemoryCandidates, { project, tasks: available, onPick: setDraft, disabled: blocked || entries.length >= 60 }) :
                refreshing ? h("p", { role: "status" }, busy ? t("正在加载…") : t("请刷新看板核对")) :
                  project && list(),
        message || stale ? h("p", { role: "alert" }, message || t("项目或来源任务已变化，请核对后再保存。")) : null),
      h("div", { className: "sk-modal-foot" },
        button(refining || preview || (candidates && !draft) ? t("返回") : leaving ? t("继续编辑") : draft ? t("取消") : t("关闭"), close),
        refreshing ? button(t("刷新看板"), onSaved) :
          refining || (candidates && !draft) ? null : preview ? button(t("复制交接摘要"), copyHandoff, !canCopy, "primary") :
          leaving ? button(t("放弃修改"), back) : draft ? h(React.Fragment, null,
          (stale || uncertain) && draft.dirty && button(t("复制"), () => copy(draft.text)),
          button(removing ? t("确认移除") : disabling ? t("确认停用") : reviewing ? t("确认有效并保存") :
            detaching ? t("确认转为手动记录") : t("保存记忆"), save, !canSave, removing ? "danger" : "primary")) :
          h(React.Fragment, null,
            handoff && button(t("预览交接摘要（{0}）", [picked.items.length]),
              () => { setMessage(""); setPreview(handoff); }, disabled, "primary"),
            project && !project.archived && button(t("新增记忆"), () => start("add"),
              blocked || entries.length >= 60, handoff ? "" : "primary")))));
}
