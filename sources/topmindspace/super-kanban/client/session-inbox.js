function ReportedFile({ refText, pushToast, children }) {
  return h("div", { className: "sk-reported" },
    h("div", null, h("small", null, t("会话提到，未核实")), h("div", null, refText)),
    h("button", { type: "button", className: "sk-btn ghost sk-btn-tight",
      onClick: () => copyWithToast(refText, t("文件引用"), pushToast) }, t("复制")), children);
}

function EarlierReplyFields({ draft, disabled, update }) {
  // Keep this private paste across preview/cancel and target changes. The
  // outgoing proposal and model input both have explicit field allowlists.
  const text = draft.earlierText || "";
  const fields = React.useMemo(() => earlierFields(text, draft), [text, draft.title, draft.goal, draft.criteria, draft.insight]);
  return h("details", { className: "sk-review-diff" },
    h("summary", null, t("粘贴前文补全")),
    h("p", { className: "sub" }, t("客户端仅返回最近回复。粘贴较早的回复，或用“用户：”“助手：”分行粘贴多轮。只补空缺，不改最新进展。")),
    h("textarea", { className: "sk-textarea", rows: 3, disabled, value: text, "aria-label": t("较早的回复"),
      onChange: e => update({ earlierText: e.target.value }) }),
    text.trim() && (fields && Object.keys(fields).length
      ? h(React.Fragment, null, h("pre", null, Object.values(fields).join("\n")),
        h("button", { type: "button", className: "sk-btn", disabled,
          onClick: () => update({ ...fields, earlierText: "" }) }, t("补入以上内容")))
      : h("p", { role: "status" }, text.length > 65536 ? t("粘贴内容过长，请精简到 65536 字以内。") :
        t("未找到可补入的标题、目标或验收条件，请直接编辑下方字段。"))));
}

function SessionInbox({ feed, host, projects, tasks, visibleTasks, defaultProjectId, canCreate, stepLimit, expired, onClose, onOpen, onSave, onRefresh, onExternal, pushToast }) {
  const ref = React.useRef(null), controller = React.useRef(null);
  const { review, setReview: setDraft } = feed;
  const recovery = review?.recovery;
  const draft = recovery ? null : review;
  const [stage, setBusy] = React.useState("");
  const busy = draft?.saving ? "save" : stage;
  const uncertain = draft?.uncertain;
  const returnId = React.useRef(null);
  const initialized = React.useRef(false);
  const rowButtons = React.useRef(new Map());
  const [query, setQuery] = React.useState("");
  const [older, setOlder] = React.useState(null);
  const [filter, setFilter] = React.useState("all");
  const [hidden, setHidden] = React.useState(false);
  const [failedRun, setFailedRun] = React.useState(null);
  const [preflight, setPreflight] = React.useState(false);
  const [leave, setLeave] = React.useState(null);
  const [message, setMessage] = React.useState("");
  const [receipt, setReceipt] = React.useState(null);
  const { conversations: source, standalone } = host;
  const { task, row, insight } = draft || {};
  const pending = row && feed.items.find(item => item.id === row.id);
  // Discovery can evict even a newer event while the proposal stays open.
  // Recheck that source without discarding edits or losing the current owner.
  const recheck = !!draft?.recheck || (!!row && !pending);
  const newer = recheck || (pending && pending.order > row.order);
  const owner = React.useMemo(() => row && !pending ? sessionOwnerLookup(tasks, standalone)(row) : pending?.task,
    [pending, row, tasks, standalone]);
  const running = isActiveSession(row?.status) || row?.status === "pending";
  const latest = task && tasks.find(item => sameTaskChoice(item, task));
  const missingProject = !task && draft?.projectId && !projects.some(project => project.id === draft.projectId && !project.archived);
  const conflict = task ? !latest || latest.updatedAt !== task.updatedAt || latest.archived || latest.status === "done" ||
    (draft.fixed ? !sameTaskChoice(task, owner) : !!owner)
    : Boolean(owner);
  const canRecheck = conflict && latest && !latest.archived && latest.status !== "done" &&
    (draft.fixed ? sameTaskChoice(task, owner) : !owner);
  const closedLabel = item => item?.archived ? t("任务已归档") : item?.status === "done" ? t("任务已完成") : "";
  const recap = draft?.fixed && !draft.dirty && !uncertain && latest && sameTaskChoice(owner, latest) && closedLabel(latest);
  const unverified = row && !standalone && !row.stamp && !row.version;
  const canRefine = source.analyze && draft?.excerpt && !draft.model && !expired && canCreate && !running &&
    !newer && !conflict && !unverified && !missingProject && !uncertain && !draft.saving;
  const validPreview = canRefine && preflight === draft.requestId;
  const change = draft && sessionChange(draft, stepLimit);
  const choices = React.useMemo(() => row && !draft.fixed ?
    sessionTargets(tasks, row, standalone, defaultProjectId) : [], [tasks, row, standalone, defaultProjectId, draft?.fixed]);
  const destinations = React.useMemo(() => reviewNameMap(projects), [projects]);
  const titles = React.useMemo(() => reviewNameMap(tasks, item => item.title), [tasks]);
  const visibleCards = React.useMemo(() => choices.length && visibleTasks ?
    new Map(visibleTasks.map(item => [item.id, item])) : null, [visibleTasks, choices]);
  const suggested = draft && !task && !uncertain && !busy && !expired && !newer && !conflict && !missingProject &&
    !running && canCreate && suggestedSessionTarget(choices, visibleCards, draft.title, draft.projectId);
  const destination = React.useRef(null);
  const choose = selected => {
    update({ task: selected, dismissReview: false, applyDate: false, selectedSteps: [], status: selected?.status || (insight.status === "done" ? "in_progress" : insight.status) });
  };
  const update = values => setDraft(current => current && current.requestId === draft.requestId ? { ...current, ...values, dirty: true } : current);
  function undoRefinement() {
    update({ ...sessionWording(draft, draft.model, insight, draft.modelKeys), model: null, modelKeys: null,
      includeSummary: false, includeSteps: false });
    setMessage(t("已撤回提炼，保留手动编辑。"));
  }
  const button = (name, handler, primary = false, disabled = false) => h("button",
    { type: "button", className: "sk-btn " + (primary ? "primary" : "ghost"), disabled,
      onClick: handler }, name);
  const note = text => h("p", { className: "sub" }, text);
  const ask = action => {
    if (busy) return;
    if (review?.dirty || uncertain) setLeave(() => action);
    else action();
  };
  function back() {
    setMessage("");
    returnId.current = row?.id;
    setDraft(null);
    setPreflight(false);
  }
  function close() {
    if (leave) setLeave(null);
    else if (busy === "ai" || busy === "read") controller.current?.abort();
    else if (preflight) setPreflight(false);
    else ask(recovery ? () => { setDraft(null); onClose(); } : draft ? back : onClose);
  }
  useDialogFocus(ref, close);
  useBodyScrollLock(ref);
  React.useLayoutEffect(() => () => {
    controller.current?.abort();
    controller.current = null;
  }, []);
  React.useLayoutEffect(() => {
    if (!draft) setLeave(null);
    if (preflight && !validPreview) {
      if (stage === "ai") controller.current?.abort();
      setPreflight(false);
    }
  }, [draft, preflight, validPreview, stage]);
  React.useLayoutEffect(() => {
    const panel = ref.current;
    if (!panel) return;
    // Let useDialogFocus remember the external trigger before taking focus.
    if (!initialized.current) { initialized.current = true; return; }
    const body = panel.querySelector(".sk-modal-body");
    const fromList = !row && returnId.current;
    const target = leave || preflight || busy === "read" ? panel.querySelector(".sk-modal-foot button:enabled")
      : row ? panel.querySelector(".sk-inbox-summary strong") : rowButtons.current.get(fromList);
    if (body && !fromList) body.scrollTop = 0;
    if (!row && !busy) returnId.current = null;
    if (target || fromList || !panel.contains(panel.ownerDocument.activeElement)) {
      (target || panel.querySelector("button:enabled") || panel).focus({ preventScroll: !fromList });
    }
  }, [row?.order, preflight, leave, busy]);
  async function read(id, discard = false) {
    if (controller.current || busy || uncertain) return;
    returnId.current = id;
    setReceipt(null);
    setBusy("read");
    setMessage("");
    const run = new AbortController();
    controller.current = run;
    const result = await feed.read(id, run.signal);
    if (controller.current !== run) return;
    controller.current = null;
    if (result) {
      const next = draft && !discard ? refreshSessionDraft(draft, result, latest) : sessionDraft(result, defaultProjectId);
      if (next) {
        setDraft(next);
        if (draft && !discard) setMessage(draft.model && !next.model ? t("本轮的提炼已撤回。保留了手动编辑，请核对最新回复。") :
          canRecheck ? t("已保留文字，请重新核对状态、日期和子任务。") :
          t("已核对最新回复，请检查保留的编辑和勾选项。"));
      } else setMessage(t("来源或目标任务已变化，请保留编辑后重新选择。"));
      setPreflight(false);
    }
    setBusy("");
  }
  // A deliberate metadata lookup never replaces the recent feed or reads a transcript.
  async function findOlder() {
    const term = query.trim();
    if (!term || !source.searchMetadata || expired || busy || controller.current) return;
    setOlder(null);
    setMessage("");
    const run = new AbortController();
    controller.current = run;
    setBusy("read");
    try {
      const rows = await inboxRequest(signal => source.searchMetadata(term, signal), run.signal);
      if (!run.signal.aborted && controller.current === run) setOlder({ term, rows });
    } catch {
      if (!run.signal.aborted && controller.current === run) setMessage(t("无法读取会话，请检查权限后重试。"));
    } finally {
      if (controller.current === run) { controller.current = null; setBusy(""); }
    }
  }
  async function discover(linkedOnly = false) {
    setOlder(null);
    setReceipt(null);
    setBusy("read");
    const run = new AbortController();
    controller.current = run;
    if (await feed.list(run.signal, linkedOnly)) {
      setFilter(linkedOnly ? "catchup" : "all");
      if (linkedOnly) { setQuery(""); setHidden(false); }
    } else if (filter === "catchup") setFilter("all");
    controller.current = null;
    setBusy("");
  }
  async function analyze() {
    if (!validPreview || busy || controller.current) return;
    const run = new AbortController();
    controller.current = run;
    setBusy("ai");
    setFailedRun(null);
    setMessage("");
    try {
      const raw = await inboxRequest(signal => source.analyze(draft.input, signal), run.signal, 90000);
      if (run.signal.aborted || controller.current !== run) return;
      const result = refineSessionInsight(insight, raw);
      if (result === insight) throw new Error();
      const values = sessionWording(draft, insight, result, task ? ["summary", "steps"] : null);
      if (Object.keys(values).length) {
        update({ ...values, model: result, modelKeys: Object.keys(values), includeSummary: false, includeSteps: false });
        setMessage(t("已提炼，请核对文字。状态和引用仍按原会话判断。"));
      } else setMessage(t("未发现可替换的文字，已保留原稿。"));
    } catch (error) {
      if (controller.current === run) setFailedRun({ id: draft.requestId, phase: modelFailurePhase(error) });
    } finally {
      if (controller.current === run) {
        controller.current = null;
        setBusy("");
        setPreflight(false);
      }
    }
  }
  const disabled = !!busy || uncertain || unverified || !canCreate || running || newer || conflict || missingProject || change?.tooLong || change?.noWrite || (!task && draft && !draft.title.trim());
  const linking = task && !draft.fixed;
  async function save(nextId) {
    if (disabled) return;
    setDraft({ ...draft, saving: true });
    let data;
    try {
      ({ data } = await inboxRequest(signal => command(change.op, change.payload, signal), null, 20000));
      if (!data?.id || (task && !sameTaskChoice(task, data)) ||
          (standalone && !captureLinks(data).some(link => link.key === row.key && link.stamp === row.stamp)) ||
          (!standalone && !data.sessions?.some(link => link.id === row.id && (!row.stamp || link.inboxStamp === row.stamp))) ||
          change.approved.some(text => !data.subtasks?.some(item => item.source === "manual" && item.text === text))) throw new Error();
    } catch (err) {
      if (feed.denied(err)) { setMessage(""); return; }
      const rejected = err?.code === "revision-conflict" || err?.status === 409;
      const unavailable = ["session-read-unavailable", "session-read-busy", "storage-unavailable", "storage-busy", "storage-conflict"].includes(err?.code);
      const unknown = !unavailable && (!err?.status || err.status >= 500);
      if ((rejected || unknown) && onRefresh) await onRefresh().catch(() => null);
      setDraft(current => current?.requestId !== draft.requestId ? current : { ...current, saving: false,
        recheck: current.recheck || rejected || unavailable, uncertain: unknown });
      setMessage(unavailable ? t("已保留草稿。保存前请核对最新回复。") : rejected ? t("会话已有变化，请核对最新回复。") :
        t("未能确认保存，请刷新看板后核对。"));
      return;
    }
    // Stay on this list without reading a second reply. Resolve the receipt
    // against the live owner, never against an old title or a reused ID.
    if (nextId) {
      await onRefresh().catch(() => null);
      setReceipt({ ...taskChoice(data), source: row.id, linking, created: !task });
      returnId.current = nextId;
      setMessage("");
    }
    feed.mark(row);
    setDraft(current => current?.requestId === draft.requestId ? null : current);
    if (!nextId) await onSave(data, !!task, !!linking);
  }
  const field = (label, key, size, maxLength) => h("label", { className: "sk-field" }, label,
    change.confirm.includes(key) && !(key === "summary" ? draft.includeSummary : draft.includeSteps) &&
      h("small", { className: "sub" }, t("此次不追加")),
    h(size ? "textarea" : "input", { className: size ? "sk-textarea" : "sk-input", rows: size || undefined,
      "aria-label": label, value: draft[key], maxLength, disabled: !!busy,
      onChange: event => {
        const value = event.target.value;
        if (key !== "steps") return update({ [key]: value });
        const remaining = new Set(value.split("\n").map(line => line.trim()));
        update({ steps: value, selectedSteps: draft.selectedSteps.filter(text => remaining.has(text)) });
      } }));
  const select = (label, key, entries) => h("label", { className: "sk-field" }, label,
    h("select", { className: "sk-select", "aria-label": label, value: draft[key], disabled: !!busy,
      onChange: event => update({ [key]: event.target.value }) },
    entries.map(([value, text]) => h("option", { key: value, value }, text))));
  const term = query.trim();
  const canLookup = !standalone && !expired && source.searchMetadata && filter === "all" && !!term;
  const lookup = canLookup && older?.term === term ? older.rows : null;
  const matches = feed.items.filter(item => (hidden || !item.hidden) &&
    ([item.title, item.workspaceTitle, item.task?.title].some(text => text?.toLowerCase().includes(term.toLowerCase())) ||
      lookup?.some(row => row.id === item.id)));
  const extra = lookup?.filter(row => !feed.items.some(item => item.id === row.id));
  // Presentation labels only. Avoid passing host IDs, folder paths or a
  // disambiguating suffix into the proposed task title or model input.
  const names = new Map();
  for (const item of [...feed.items, ...(extra || [])]) {
    const title = item.title || t("未命名会话");
    if (!names.has(title)) names.set(title, []);
    names.get(title).push(item.id);
  }
  // Selecting a session can reorder equal timestamps. Keep duplicate
  // suffixes stable when returning from that preview.
  for (const ids of names.values()) if (ids.length > 1) ids.sort();
  const context = item => {
    const ids = names.get(item.title || t("未命名会话"));
    const index = ids?.length > 1 ? ids.indexOf(item.id) : -1;
    return [item.workspaceTitle, index >= 0 && t("同名会话 {0}", [index + 1])].filter(Boolean).join(" · ");
  };
  const buckets = [
    ["all", t("全部"), matches],
    ["unread", t("新动态"), matches.filter(item => item.unread)],
    ["linked", t("已关联"), matches.filter(item => item.task)],
    ...(feed.check ? [["catchup", t("待补查"), matches.filter(item => item.catchup)]] : []),
  ];
  const visible = (buckets.find(([id]) => id === filter) || buckets[0])[2];
  const next = draft && !disabled && onRefresh && visible.find(item => item.id !== row.id && !item.hidden &&
    (item.unread || item.catchup) && !closedLabel(item.task) && !isActiveSession(item.status) && item.status !== "pending");
  const savedRow = receipt && feed.items.find(item => item.id === receipt.source);
  const savedTask = savedRow && sameTaskChoice(receipt, savedRow.task) ? savedRow.task : null;
  const receiptName = savedTask && [destinations.get(savedTask.projectId), titles.get(savedTask.id) || savedTask.title].filter(Boolean).join(" · ");
  const clear = () => { setOlder(null); setReceipt(null); setFilter("all"); setHidden(false); setQuery(""); feed.reset(); };
  const pause = button(t("暂停跟踪"), feed.pause, false, !!busy);
  const tracking = feed.watching && h("div", { className: "sk-inbox-line" },
    h("strong", null, feed.tracking), pause);
  function inboxHelp() {
    if (!standalone) return onExternal ? t("先选 DSH 会话，或从其他工具导入。选中后再读取回复。") :
      t("这里提取 DSH 会话。要从 MiniMax Code 等工具建卡，请到「项目」连接。");
    if (!source.list) return t("仅可提取当前会话。MiniMax 授权覆盖所有对话，“本次允许”在轻应用本次运行期间有效。");
    return t("MiniMax 授权覆盖所有对话，“本次允许”在轻应用本次运行期间有效。最近 50 条先列标题，点选后才提取最新回复。");
  }
  const projectLabel = item => destinations.get(item.projectId) || t("未归属");
  const list = () => h(React.Fragment, null,
    note(inboxHelp()),
    h("div", { className: "sk-inbox-line sk-inbox-start" },
      standalone && !expired && button(t("提取当前会话"), () => read(), true, !!busy),
      source.list && !expired && button(t("发现最近会话"), () => discover(), !standalone, !!busy),
      source.list && !expired && feed.linked > 0 && button(t("检查关联会话有没有更新"), () => discover(true), false, !!busy),
      onExternal && h("button", { type: "button", className: "sk-text sk-link-text", onClick: onExternal, disabled: !!busy },
        t("从其他工具建卡"))),
    source.watch && !feed.watching && !expired && h("div", { className: "sk-inbox-discovery" },
      button(t("开启自动发现"), () => feed.watch(null), false, !!busy),
      note(t("轻应用运行时提醒新动态。只为已关联或跟踪的会话整理建议。关闭收件箱后仍继续，可随时暂停。"))),
    tracking,
    feed.check && h("section", { className: "sk-catchup", role: "status" },
      h("strong", null, t("已核对 {0} 个关联会话 · {1} 个有更新", [feed.check.seen, feed.check.newer])),
      (feed.check.missing || feed.check.uncertain) ? note(t("{0} 个未在最近列表中，{1} 个时间不明。", [feed.check.missing, feed.check.uncertain])) : null,
      note(t("仅核对最近列表。点选后读取最新回复，离线期间的中间回合可能缺失。"))),
    (feed.items.length > 0 || (feed.listed && source.searchMetadata)) && h(React.Fragment, null,
      h("input", { className: "sk-input", type: "search", placeholder: t("搜索会话或任务"), "aria-label": t("搜索会话或任务"),
        value: query, maxLength: source.searchMetadata ? 100 : undefined, disabled: !!busy,
        onChange: event => { setOlder(null); setQuery(event.target.value); } }),
      canLookup && !lookup && button(t("在本地按会话名、工作区或 ID 查找"), findOlder, false, !!busy),
      lookup && h("div", { className: "sk-inbox-line" },
        h("span", { role: "status" }, t("显示 {0} 条结果，本地索引最多返回 50 条。", [visible.length + extra.length])),
        button(t("返回最近列表"), () => { setOlder(null); setQuery(""); }, false, !!busy)),
      !lookup && h("div", { className: "sk-inbox-filters", role: "group", "aria-label": t("会话筛选") },
        buckets.map(([key, label, items]) => h("button", { type: "button", key, "aria-pressed": filter === key,
          onClick: () => setFilter(key) }, label, h("span", null, items.length)))),
      feed.items.some(item => item.hidden) && h("label", { className: "sk-inbox-check" },
        h("input", { type: "checkbox", checked: hidden, onChange: event => setHidden(event.target.checked) }), t("显示暂忽略的会话")),
      h("div", { className: "sk-inbox-list" }, visible.map(item => h("div", { key: item.id, className: "sk-inbox-item", "data-unread": item.unread || undefined },
        h("button", { type: "button", disabled: !!busy, onClick: () => read(item.id),
          ref: el => { if (el) rowButtons.current.set(item.id, el); else rowButtons.current.delete(item.id); } },
          h("strong", { title: item.title }, item.title),
          h("small", null, [item.hidden ? t("暂忽略") : item.unread ? item.task ? t("有新进展") : t("新会话") : t("已查看"),
            context(item), item.task?.title, closedLabel(item.task) || (isActiveSession(item.status) ? t("运行中") : item.proposal?.reason),
            item.stamp ? boardTime(item.stamp) : ""].filter(Boolean).join(" · "))),
        button(item.hidden ? t("恢复") : t("暂忽略"), () => feed.mark(item, !item.hidden), false, !!busy))))),
    extra?.length > 0 && h("div", { className: "sk-inbox-list" }, extra.map(item =>
      h("div", { className: "sk-inbox-item", key: item.id },
        h("button", { type: "button", disabled: !!busy, onClick: () => read(item.id),
          ref: el => { if (el) rowButtons.current.set(item.id, el); else rowButtons.current.delete(item.id); } },
          h("strong", { title: item.title }, item.title || t("未命名会话")),
          h("small", null, [context(item), item.updatedAt ? boardTime(item.updatedAt) : ""].filter(Boolean).join(" · ")))))),
    !visible.length && !extra?.length && (feed.listed || feed.items.length > 0) && note(feed.check && filter === "catchup" && !query
      ? t("当前列表没有待核对的更新。") : t("暂无匹配的会话，有新动态时会再次显示。")));
  const showChanges = task && !running && !conflict && !newer && !uncertain && !unverified;
  const evidence = draft?.excerpt && h("details", { className: "sk-review-diff" },
    h("summary", null, t("查看提取依据")), h("pre", null, draft.excerpt));
  const preview = () => recap ? h(React.Fragment, null,
    h("div", { className: "sk-inbox-summary" },
      h("strong", { tabIndex: -1, "data-sk-initial-focus": true }, latest.title),
      h("div", { role: "status" }, recap),
      row.title && row.title !== latest.title && note(t("来自会话「{0}」", [row.title])),
      note(t("已关联原任务。这里只查看会话，不会重复建卡或改动任务。"))),
    evidence) : h(React.Fragment, null,
    h("div", { className: "sk-inbox-summary" },
      h("strong", { tabIndex: -1, "data-sk-initial-focus": true }, task ? titles.get(task.id) || task.title : row.title || draft.title),
      task && note([projectLabel(task), task.workspaceTitle, task.goal?.text].filter(Boolean).join(" · ")),
      task && row.title && row.title !== task.title && note(t("来自会话「{0}」", [row.title])),
      context(row) && note(context(row)),
      showChanges && row.stamp > 0 && row.stamp < Date.parse(task.updatedAt) && !sameReviewTime(task, row) &&
        note(t("这条会话早于卡片的最近更新。请先对照原备注和下一步，以免恢复旧安排。")),
      !conflict && !newer && h("div", null, insight.reason),
      showChanges && insight.status !== task.status && insight.status !== "backlog" && insight.status !== "done" &&
        h("div", { className: "sk-inbox-line" },
          button(t("采用建议状态 · {0}", [STATUS_META[insight.status].label]), () => update({ status: insight.status }), false,
            !!busy || draft.status === insight.status || conflict || newer))),
    showChanges && h(SessionDiff, { draft, change }),
    showChanges && h(SessionRevisit, { draft, change, update, busy }),
    tracking,
    choices.length > 0 && h("label", { className: "sk-field" }, t("保存到"),
      h("select", { ref: destination, className: "sk-select", "aria-label": t("保存到"), disabled: !!busy, value: task?.id || "",
        onChange: event => choose(choices.find(candidate => candidate.task.id === event.target.value)?.task) },
        h("option", { value: "" }, t("新建任务")),
        choices.map(({ task: item, match, count }) => h("option", { key: item.id, value: item.id },
          (match ? t("标题相近") + " · " : "") + projectLabel(item) +
          " · " + [titles.get(item.id), item.workspaceTitle, item.goal?.text?.slice(0, 35),
            count && t("{0} 个会话", [count])].filter(Boolean).join(" · "))))),
    suggested && h("div", { className: "sk-inbox-match", key: JSON.stringify([draft.requestId, taskChoiceKey(suggested), suggested.updatedAt]) },
      h("span", null, t("标题相近"), " · ", projectLabel(suggested), h("strong", null, titles.get(suggested.id))),
      button(t("选用已有任务"), event => {
        if (!event.currentTarget.isConnected || !destination.current || destination.current.value) return;
        choose(suggested);
        destination.current.focus();
      })),
    task && !draft.fixed && h("div", { className: "sk-inbox-summary" },
      h("strong", null, t("新增关联 · {0}", [row.title || draft.title])),
      note(t("确认更新会将这个会话关联到所选任务。")),
      (standalone ? task.captureKey : task.sessions?.length > 0) && note(t("保留原有关联，各会话分别核对进展。"))),
    (source.watch || source.analyze || task) && h("div", { className: "sk-inbox-line" },
      source.watch && !feed.watching && !expired && button(t("跟踪此会话"), () => feed.watch(row.id), false, !!busy),
      draft.model ? button(t("撤回提炼"), undoRefinement, false, !!busy) : canRefine && h("button", { type: "button", className: "sk-btn sk-inbox-ai",
        disabled: !!busy, onClick: () => setPreflight(draft.requestId) }, h(Icon, { name: "spark", size: 14 }), t("AI 提炼")),
      latest && !uncertain && button(t("打开任务"), () => ask(() => { setDraft(null); onOpen(task.id); }), false, !!busy)),
    !running && h(ReplyComparison, { draft }),
    standalone && !running && !task && !uncertain && h(EarlierReplyFields, {
      key: draft.requestId, draft, disabled: !!busy || !!newer || !!expired, update }),
    evidence,
    insight.artifacts.length > 0 && h("div", { className: "sk-inbox-files" },
      h("strong", null, t("会话提到，未核实")), note(t("只保存文字引用，不读取或复制文件。")),
      insight.artifacts.map(({ ref }) => h("label", { key: ref, className: "sk-inbox-check" },
        h("input", { type: "checkbox", checked: draft.files.includes(ref) || !!task?.reportedFiles?.includes(ref), disabled: !!busy || task?.reportedFiles?.includes(ref),
          onChange: event => update({ files: event.target.checked ? [...draft.files, ref] : draft.files.filter(value => value !== ref) }) }), ref))),
    !task && field(t("标题"), "title", 0, 80),
    h("div", { className: "sk-inbox-group" },
      select(t("状态"), "status", STATUS_ORDER.filter(key => key !== "done" || task?.status === key).map(key => [key, STATUS_META[key].label])),
      !task && select(t("优先级"), "priority", PRIORITY_ORDER.map(key => [key, priorityOption(key)])),
      !task && select(t("项目"), "projectId", [...(missingProject ? [[draft.projectId, t("原项目（不可用）")]] : []),
        ["", t("未归属")], ...projects.filter(p => !p.archived).map(p => [p.id, destinations.get(p.id)])])),
    missingProject && note(t("原项目已不可用。请选择其他项目，或选择“未归属”。")),
    !task && field(t("目标"), "goal", 2, 280),
    field(task ? t("追加进展") : t("进展"), "summary", 3, 600),
    field(t("下一步"), "steps", 2, 840),
    !task && field(t("验收条件"), "criteria", 2, 600),
    h(SessionActions, { draft, change, update, busy: !!busy || newer || running || conflict }),
    standalone && note(t("保存时仅用会话指纹匹配后续进展，不保存原始会话 ID。")));
  return h("div", { className: "sk-modal-mask", "data-window-drag-exclude": "" },
    h("section", { ref, className: "sk-modal sk-session-inbox", role: "dialog", "aria-modal": "true", "aria-label": t("会话收件箱") },
      h("h3", null, t("会话收件箱")),
      !draft && savedRow && h("div", { className: "sk-inbox-line sk-inbox-receipt", role: "status" },
        savedTask ? h(React.Fragment, null,
          h("strong", null, receipt.created ? t("已创建「{0}」", [receiptName]) :
            receipt.linking ? t("已关联并更新「{0}」", [receiptName]) : t("已更新「{0}」", [receiptName])),
          button(t("打开任务"), () => onOpen(savedTask.id), false, !!busy)) :
          h(React.Fragment, null, t("已保存，请刷新看板核对关联。"), button(t("刷新看板"), onRefresh, false, !!busy))),
      h("div", { className: "sk-modal-body" }, leave ? t("放弃尚未保存的编辑？") : recovery ?
        h(React.Fragment, null,
          h("p", { role: "alert" }, expired ? t("连接已失效，请先复制草稿，再重新打开看板。") :
            feed.notice || t("来源或目标任务已变化，请保留编辑后重新选择。")),
          h("textarea", { className: "sk-textarea", rows: 8, readOnly: true, value: recovery,
            "aria-label": t("未保存的任务草稿"), "data-sk-initial-focus": true })) : validPreview ?
        h(React.Fragment, null, h("strong", null, t("即将发送给 MiniMax 智能体的资料")),
          note(t("可能消耗额度。智能体可能使用工具和工作区权限。“本次允许”在轻应用本次运行期间有效。请勿发送敏感内容。")),
          note(t("只提交提取的标题和最近回复摘录，不含手动编辑或粘贴的前文。")),
          h("div", { className: "sk-inbox-summary" },
            h("strong", null, t("标题")), h("p", { dir: "auto" }, draft.insight.title || t("未命名会话")),
            h("strong", null, t("最近回复")), h("p", { dir: "auto", style: { whiteSpace: "pre-wrap" } }, draft.excerpt || t("无"))),
          h("details", { className: "sk-review-diff" }, h("summary", null, t("查看会话资料原文")), h("pre", null, draft.input))) : draft ? preview() : list()),
      !leave && draft && !validPreview && failedRun && failedRun.id === draft.requestId && h("div", { className: "sk-inbox-note", role: "alert" },
        modelFailureNotice(failedRun.phase) || t("未取得可用提案，已保留原稿。智能体可能已计费，请勿重复提交。")),
      !leave && !recovery && !recap && !validPreview && (message || feed.notice || newer || running || conflict || change?.tooLong || change?.noWrite || !canCreate || unverified || uncertain) &&
        h("div", { className: "sk-inbox-note", role: "status" },
          uncertain ? owner ? t("未确认保存结果。请核对关联任务「{0}」。", [owner.title]) :
            t("未能确认保存，请刷新看板后核对。") : canRecheck ? t("任务有新修改，请重新核对。") : conflict ? t("任务已变化或已结束，请返回列表核对。") :
          recheck || unverified ? feed.notice || message || t("已保留草稿。保存前请核对最新回复。") :
          newer ? t("有新进展，请刷新提案。") : row?.status === "pending" ? t("本轮没有可确认的最终回复，暂不能保存。") : running ? t("本轮仍在生成，请在结束后刷新。") :
          change?.tooLong ? t("备注或文件引用超出上限，请精简后保存。") : !canCreate ? t("只读") :
          message || (change?.duplicate ? t("这条进展已保存。可继续编辑或返回列表。") :
          change?.noWrite ? t("本次没有选中新的内容。可编辑或勾选后更新。") : feed.notice)),
      h("div", { className: "sk-modal-foot" },
        leave ? h(React.Fragment, null, button(t("继续编辑"), () => setLeave(null), true),
          button(t("放弃编辑"), () => { setLeave(null); leave(); })) :
        recovery ? h(React.Fragment, null, button(t("关闭"), close),
          button(t("复制草稿"), () => copyWithToast(recovery, t("草稿"), pushToast), true)) :
        busy === "read" ? button(t("取消读取"), close) :
        validPreview ? h(React.Fragment, null, button(busy ? t("停止提炼") : t("取消"), close),
          button(busy ? t("提炼中…") : t("确认提炼"), analyze, true, !!busy)) :
        recap ? h(React.Fragment, null, button(t("返回列表"), close),
          button(t("打开任务"), () => { setDraft(null); onOpen(latest.id); }, true, !!busy || expired)) :
        h(React.Fragment, null,
          !draft && (feed.items.length > 0 || feed.check) && button(t("清空并停止"), clear, false, !!busy),
          draft && button(t("返回列表"), close, false, !!busy),
          !draft && button(t("关闭"), onClose, false, !!busy),
          draft && (uncertain || conflict || newer || !canCreate) && button(t("复制草稿"), () => copyWithToast(
            [task?.title || draft.title, draft.goal, draft.summary, draft.steps, draft.criteria, ...draft.files].filter(Boolean).join("\n\n"), t("草稿"), pushToast)),
          next && button(!task ? t("创建并继续") : linking ? t("关联并继续") : change.reviewOnly ? t("核对并继续") : t("更新并继续"), () => save(next.id)),
          draft && (uncertain ? owner ?
            button(t("打开任务"), () => ask(() => { setDraft(null); onOpen(owner.id); }), true, !!busy || expired) :
            button(t("刷新看板"), onRefresh, true, !!busy || expired) :
            canRecheck ? button(t("重新核对任务"), () => read(row.id), true, !!busy || expired) :
            !conflict && (newer || running || unverified) ? button(t("查看新进展"), () =>
            standalone && !recheck ? ask(() => read(row.id, true)) : read(row.id), true, !!busy || expired) :
            button(linking ? t("关联并更新") : change?.reviewOnly ? t("标记已核对") : task ? t("更新任务") : t("创建任务"),
              () => save(), true, !!disabled))))));
}

// A separate, explicit read of one tool's local metadata. Tokens are short
// lived and never stored in view preferences or passed to the native inbox.
function ExternalSessionPicker({ projects, tasks, defaultProjectId, canCreate, expired, onRefresh, onOpen, onClose, onDeleted }) {
  const ref = React.useRef(null), request = React.useRef(null), body = React.useRef(null);
  const turnPicker = useTurnPicker(), headingId = React.useId();
  const [tool, setTool] = React.useState("all");
  const [extraTools, setExtraTools] = React.useState([]);
  const defaults = availableLocalTools("minimax", true);
  const localTools = defaults.concat(extraTools);
  const combined = tool === "all";
  const toolLabel = combined ? t("常用工具") : TOOL_NAMES[tool];
  const [catalog, setCatalog] = React.useState(null);
  const [pendingRange, setPendingRange] = React.useState(null);
  const [folderQuery, setFolderQuery] = React.useState("");
  const [page, setPage] = React.useState(null);
  const [query, setQuery] = React.useState("");
  const [draft, setDraft] = React.useState(null);
  const [leaving, setLeaving] = React.useState(null);
  const [busy, setBusy] = React.useState("");
  const [error, setError] = React.useState("");
  const disabled = !!busy || expired;
  const available = projects.filter(project => !project.archived);
  const projectNames = React.useMemo(() => reviewNameMap(projects), [projects]);
  const missing = draft?.projectId && !available.some(p => p.id === draft.projectId);
  const action = (name, onClick, primary = false, blocked = disabled) => h("button", {
    type: "button", className: cx("sk-btn", primary ? "primary" : "ghost"), disabled: blocked, onClick,
  }, name);
  const note = text => h("p", { className: "sub" }, text);
  function leave(next) {
    if (busy === "save") return;
    if (leaving) setLeaving(null);
    else if (draft?.dirty && !draft.saved) setLeaving(() => next);
    else next();
  }
  const initialized = React.useRef(false);
  useDialogFocus(ref, () => turnPicker.choice ? turnPicker.dismiss() : leave(onClose));
  useBodyScrollLock(ref);
  React.useLayoutEffect(() => () => {
    request.current?.abort();
    request.current = null;
  }, []);
  React.useLayoutEffect(() => {
    // On mount the parent still owns focus. Let useDialogFocus record the
    // invoking button before taking focus inside this nested picker.
    if (!initialized.current) { initialized.current = true; return; }
    if (body.current) body.current.scrollTop = 0;
    ref.current?.querySelector("[data-sk-initial-focus]")?.focus({ preventScroll: true });
  }, [catalog, page, !!draft, !!leaving]);

  async function run(kind, work) {
    if (request.current || expired) return;
    const controller = request.current = new AbortController();
    setBusy(kind);
    setError("");
    try {
      await work(controller.signal);
    } catch (err) {
      if (controller.signal.aborted) return;
      if (kind === "save" && (!err.status || err.status >= 500)) {
        // A lost acknowledgement is not a failed write. Recheck ownership
        // from a fresh page before offering another creation.
        setDraft(previous => ({ ...previous, uncertain: true }));
      }
      setError(err.message || t("读取超时（{0} 秒）", [20]));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setPendingRange(null);
        setBusy("");
      }
    }
  }
  const call = (op, payload, signal) => inboxRequest(child => command(op, payload, child), signal, 20000);
  const find = (allTime, term = "", offset = 0, includeUngrouped = !!catalog?.includeUngrouped) => run("read", async signal => {
    // Scope belongs to this catalog only. Changing it retires every previous
    // folder token immediately, including when the replacement read fails.
    const options = { allTime, query: term, offset, ...(tool === "dsh" && { includeUngrouped }) };
    if (catalog && includeUngrouped !== !!catalog.includeUngrouped) setCatalog({ ...options, folders: [] });
    const selection = combined ? { tools: localTools } : { tool };
    const { data } = await call("external.folders", { ...selection, ...options }, signal);
    if (signal.aborted) return;
    setFolderQuery(term);
    setCatalog({ ...data, ...options });
  });
  const list = (folder, allTime, term = "", offset = 0) => run("read", async signal => {
    const { data } = await call("external.sessions", { token: folder.token, query: term, allTime, offset }, signal);
    if (signal.aborted) return;
    // Duplicate labels are local to this result. Only the opaque token can
    // identify a selection, even if its title and timestamp match another.
    const names = new Map();
    for (const item of data.rows) {
      if (!names.has(item.title)) names.set(item.title, []);
      names.get(item.title).push(item.token);
    }
    const rows = data.rows.map(item => {
      if (combined && (!folder.tools?.includes(item.tool) || !localTools.includes(item.tool))) {
        throw new Error(t("会话来源已变化，请重新查找。"));
      }
      const group = names.get(item.title);
      return group.length === 1 ? item : { ...item, ordinal: group.indexOf(item.token) + 1 };
    });
    setQuery(term);
    setPage({ ...data, rows, folder, query: term, allTime, offset });
    setDraft(null);
  });
  const refresh = () => list(page.folder, page.allTime, page.query, page.offset);
  async function open(task, signal) {
    const current = await reviewedTask(task, onRefresh, signal);
    if (signal.aborted) return;
    if (task.createdAt && current) onOpen(current);
    else setError(t("未找到这张任务卡，请刷新看板后核对。"));
  }
  function pick(item) {
    if (item.deleted) return onDeleted();
    if (item.taskId) return run("read", signal => open({ id: item.taskId, createdAt: item.taskCreatedAt }, signal));
    setError("");
    setDraft({ item, title: prefillTaskTitle(item.title || ""), projectId: defaultProjectId });
  }
  const create = () => run("save", async signal => {
    const { data } = await call("external.create", { token: draft.item.token, title: draft.title.trim(),
      ...(draft.projectId && { projectId: draft.projectId }) }, signal);
    if (signal.aborted) return;
    setDraft({ ...draft, saved: data });
    await open(data, signal);
  });
  function back() {
    setError("");
    if (draft) setDraft(null);
    else if (page) { setPage(null); setQuery(""); }
    else { setCatalog(null); setFolderQuery(""); }
  }
  const recent = (allTime, change) => h("label", { className: "sk-inbox-check" },
    h("input", { type: "checkbox", checked: pendingRange ?? allTime, disabled,
      onChange: event => { setPendingRange(event.target.checked); change(event.target.checked); } }),
    t("也查找 7 天以前的记录"));
  const search = (name, value, set) => h("input", { type: "search", className: "sk-input", maxLength: 100,
    placeholder: name, "aria-label": name, value, disabled, onChange: event => set(event.target.value) });
  const extract = item => h("button", { type: "button", className: "sk-btn", disabled: disabled || !canCreate || !!missing,
    onClick: event => turnPicker.start(event, { key: { token: item.token }, tool: item.tool || tool, at: item.at, title: item.title, pasteOnly: item.pasteOnly,
      owner: item.taskId && { id: item.taskId, createdAt: item.taskCreatedAt },
      editedTitle: draft?.dirty && draft.title, projectId: draft?.projectId ?? defaultProjectId }) },
    item.pasteOnly || !supportsTurnRead(item.tool || tool) ? t("粘贴回复提取") : item.taskId ? t("提取进展") : t("从正文提取"));
  const rows = (items, choose) => h("div", { className: "sk-inbox-list" }, items.map(item =>
    h("div", { key: item.token, className: "sk-inbox-item" }, h("button", { type: "button", disabled,
      onClick: () => choose(item) },
      h("strong", null, item.name || item.title || t("未命名会话")),
      combined && h("span", { className: "sk-matched-tools" },
        item.tools ? item.tools.map(toolNameOf).join(" · ") : toolNameOf(item.tool)),
      h("small", null, [item.ungrouped && t("未分组"), item.ordinal && t("同名会话 {0}", [item.ordinal]),
        item.at && boardTime(item.at), item.deleted ? t("已删除，前往回收站") :
        item.taskId ? t("打开已有任务") : ""].filter(Boolean).join(" · "))),
      (item.taskId || (combined && page && !item.deleted)) && extract(item))));
  const chooseTool = () => h(React.Fragment, null,
    h("label", { className: "sk-field" }, t("工具"),
      h("select", { className: "sk-select", value: tool, disabled, "data-sk-initial-focus": true,
        onChange: event => { setTool(event.target.value); setError(""); } },
        h("option", { value: "all" }, t("常用工具（{0}）", [localTools.length])),
        availableLocalTools("minimax").map(id =>
          h("option", { key: id, value: id }, TOOL_NAMES[id])))),
    combined && h("div", { className: "sk-discovery-names" }, defaults.map(id =>
      h("span", { key: id }, toolNameOf(id)))),
    combined && h("div", { className: "sk-inline-actions" }, ["pi", "grok"].map(id =>
      h("label", { key: id, className: "sk-inbox-check" }, h("input", { type: "checkbox", disabled, checked: extraTools.includes(id),
        onChange: event => {
          const add = event.target.checked;
          setExtraTools(previous => add ? [...previous, id] : previous.filter(key => key !== id));
          setError("");
        } }), t("也查找 {0}", [TOOL_NAMES[id]])))),
    h(SourceReadNotice, { tools: combined ? extraTools : [tool] }),
    combined ? note(t("点击查找后，只在本机查找近 7 天的项目和会话标题。相同文件夹会合并显示。")) :
      !["pi", "grok"].includes(tool) && note(t("只查所选工具的目录和标题。点击“从正文提取”才读取最近一轮。")),
    note(combined ? t("选中会话后再提取正文。建卡不会开启持续同步。") :
      t("建卡后不绑定原会话，也不会自动同步原会话。")),
    h("button", { type: "button", className: "sk-text", disabled: disabled || !canCreate,
      onClick: event => turnPicker.start(event, { key: { detached: true }, projectId: defaultProjectId }) }, t("粘贴回复建卡")));
  // Search and page the full index, never just the current fifty rows.
  const browse = () => {
    const result = page || catalog;
    const term = (page ? query : folderQuery).trim();
    const changed = term !== result.query;
    const load = (allTime, offset = 0) => page ? list(page.folder, allTime, term, offset) : find(allTime, term, offset);
    const items = page ? page.rows : catalog.folders;
    return h(React.Fragment, null,
      h("strong", { tabIndex: -1, "data-sk-initial-focus": true }, toolLabel, " · ", page ? page.folder.name : combined ? t("选择项目文件夹") : t("选择目录")),
      h("form", { className: "sk-external-search", onSubmit: event => {
        event.preventDefault(); load(result.allTime);
      } }, page ? search(t("搜索会话标题"), query, setQuery) : search(t("搜索目录名"), folderQuery, setFolderQuery),
      h("button", { type: "submit", className: "sk-btn", disabled }, t("搜索"))),
      recent(result.allTime, load),
      combined && !page && !items.length && !term && note(t("要查找未分组会话，请返回单选 DSH。")),
      tool === "dsh" && !page && h("label", { className: "sk-inbox-check" },
        h("input", { type: "checkbox", checked: catalog.includeUngrouped, disabled,
          onChange: event => find(catalog.allTime, term, 0, event.target.checked) }), t("也查找未分组会话")),
      changed ? note(t("点击搜索更新列表。")) : items.length ? rows(items, page ? pick : folder => list(folder, result.allTime)) :
        !busy && !error && note(page ? t("没有匹配的会话") : !result.allTime && !term ? t("最近 7 天没有找到目录。") : t("没有匹配的目录")),
      !changed && (result.offset > 0 || result.more) && h("div", { className: "sk-inbox-line sk-external-pager" },
        action(t("上一页"), () => load(result.allTime, result.offset - 50), false, disabled || !result.offset),
        h("span", null, t("第 {0} 页", [result.offset / 50 + 1])),
        action(t("下一页"), () => load(result.allTime, result.offset + 50), false, disabled || !result.more)));
  };
  const edit = () => h(React.Fragment, null,
    note([TOOL_NAMES[draft.item.tool || tool], page.folder.name, draft.item.ungrouped && t("未分组"), draft.item.title, draft.item.ordinal &&
      t("同名会话 {0}", [draft.item.ordinal]), draft.item.at && boardTime(draft.item.at)].filter(Boolean).join(" · ")),
    h("label", { className: "sk-field" }, t("任务标题"),
      h("input", { className: "sk-input", maxLength: TEXT_LIMITS.title, "data-sk-initial-focus": true,
        disabled: disabled || !!draft.saved, value: draft.title,
        onChange: event => setDraft({ ...draft, title: event.target.value, dirty: true }) })),
    h("label", { className: "sk-field" }, t("项目"),
      h("select", { className: "sk-select", disabled: disabled || !!draft.saved, value: draft.projectId,
        onChange: event => setDraft({ ...draft, projectId: event.target.value, dirty: true }) },
        h("option", { value: "" }, t("未归属")),
        missing && h("option", { value: draft.projectId, disabled: true }, t("原项目（不可用）")),
        available.map(project => h("option", { value: project.id, key: project.id }, projectNames.get(project.id))))),
    missing && note(t("原项目已不可用。请选择其他项目，或选择“未归属”。")),
    !draft.saved && !draft.uncertain && extract(draft.item),
    note(t("保存标题和工具标签，用本机标识避免重复建卡。")));
  if (turnPicker.choice) return h("div", { className: "sk-modal-mask", "data-window-drag-exclude": "" },
    h("section", { ref, className: "sk-modal sk-session-inbox sk-external-picker sk-turn-review", role: "dialog",
      "aria-modal": "true", "aria-labelledby": headingId },
      h(TurnReview, { picker: turnPicker, headingId, onRefresh, onOpen, expired, standalone: true, projects, tasks })));
  return h("div", { className: "sk-modal-mask", "data-window-drag-exclude": "" },
    h("section", { ref, className: "sk-modal sk-session-inbox sk-external-picker", role: "dialog",
      "aria-modal": "true", "aria-label": t("从其他工具建卡"), "aria-busy": !!busy },
      h("h3", null, t("从其他工具建卡")),
      h("div", { ref: body, className: "sk-modal-body" },
        leaving ? t("放弃尚未保存的编辑？") : draft ? edit() : catalog ? browse() : chooseTool(),
        !leaving && !draft && (page || catalog)?.warning && note(t("有些记录无法读取，结果可能不完整。")),
        !leaving && !draft && (page || catalog)?.errors?.length > 0 ? h("details", { className: "sk-source-warnings" },
          h("summary", null, t("部分工具未能检查")),
          (page || catalog).errors.map(({ tool: id, error: message }) => h("p", { key: id }, toolNameOf(id), " · ", message))) : null),
      !leaving && (error || busy || !canCreate || expired) && h("div", { className: "sk-inbox-note", role: "status" },
        draft?.uncertain ? t("未能确认保存，请刷新看板后核对。") :
          error || (busy === "save" ? t("创建中…") : busy ? t("读取中…") : t("只读"))),
      h("div", { className: "sk-modal-foot" },
        leaving ? h(React.Fragment, null, action(t("继续编辑"), () => setLeaving(null), true, false),
          action(t("放弃编辑"), () => { setLeaving(null); leaving(); }, false, false)) :
        h(React.Fragment, null,
          action(busy === "read" ? t("取消读取") : t("关闭"), () => leave(onClose), false, busy === "save"),
          catalog && action(t("返回"), () => leave(back), false, !!busy),
          !catalog && action(combined ? t("查找所选工具") : t("查找本机目录"), () => find(false), true),
          draft && (draft.saved ? action(t("打开任务"), () => run("read", signal => open(draft.saved, signal)), true) :
            draft.uncertain ? action(t("重新查找"), refresh, true) :
            action(t("创建任务"), create, true, disabled || !canCreate || !draft.title.trim() || !!missing))))));
}
