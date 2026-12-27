// A reported path is a quotation, not a native file handle. Keep the owner,
// source class and session in the identity so a matching basename (or even
// a matching path on another host) cannot borrow preview permissions.
function artifactCatalog(tasks, tools = []) {
  const items = [];
  for (const task of tasks) {
    const unique = new Map();
    const series = new Map((task.deliverySeries || []).map(item => [item.key, item]));
    function add(artifact, source, id) {
      const key = JSON.stringify([task.id, task.createdAt, source, id]);
      const previous = unique.get(key);
      if (previous) {
        const rank = Number(previous.artifact.kind === "deliverable") - Number(artifact.kind === "deliverable");
        if (rank > 0 || (!rank && previous.artifact.time >= artifact.time)) return;
      }
      const type = artifactExtension(artifact) || "none";
      const kind = source === "host" ? artifact.missing ? "missing" :
        artifact.kind === "deliverable" ? "deliverable" : "changes" : source;
      const seriesKey = JSON.stringify([source, id]);
      const versions = series.get(seriesKey)?.versions || [];
      const observed = source === "host" ? JSON.stringify([artifact.sessionId || null, artifact.seq || 0, artifact.time || 0]) :
        source === "snapshot" ? JSON.stringify(artifact.modified || null) : "";
      unique.set(key, { key, task, artifact, type, kind, seriesKey, versions, observed });
    }
    if (!tools.length || tools.includes("dsh")) {
      for (const artifact of artifactsOf(task)) {
        const location = artifactHostPath(artifact) || artifact.name;
        add(artifact, "host", [isHostAbsolutePath(location) ? null : artifact.sessionId || null, location]);
      }
    }
    for (const file of task.localFiles || []) {
      if (tools.length && !tools.includes(file.tool)) continue;
      add({ ...file, kind: "snapshot", time: timeValue(file.modified) }, "snapshot", [file.tool, file.id]);
    }
    if (!tools.length) for (const path of task.reportedFiles || []) {
      if (typeof path !== "string" || !path.trim()) continue;
      add({ name: fileNameOf(path), path, kind: "reported", time: timeValue(task.updatedAt) }, "reported", path);
    }
    // A source can disappear after an unlink, import or a limited host scan.
    // Keep the owner's prior decisions accessible without exposing a file action.
    if (!tools.length && series.size) {
      for (const row of unique.values()) series.delete(row.seriesKey);
      for (const saved of series.values()) {
        const key = JSON.stringify([task.id, task.createdAt, "retired", saved.key]);
        const artifact = { name: saved.name, time: timeValue(saved.versions.at(-1).at) };
        unique.set(key, { key, task, artifact, kind: "missing", type: artifactExtension(artifact) || "none",
          seriesKey: saved.key, versions: saved.versions, retired: true });
      }
    }
    items.push(...unique.values());
  }
  items.sort((a, b) => Number(b.artifact.kind === "deliverable") - Number(a.artifact.kind === "deliverable") ||
    b.artifact.time - a.artifact.time);
  const counts = new Map(), kinds = new Map();
  for (const { type, kind } of items) {
    counts.set(type, (counts.get(type) || 0) + 1);
    kinds.set(kind, (kinds.get(kind) || 0) + 1);
  }
  return { items, counts, kinds };
}

function artifactRowsForType(catalog, fileType, filter) {
  const terms = filter?.query?.trim().toLowerCase().split(/\s+/).filter(Boolean) || [];
  const filtered = !fileType && !filter?.kind && !filter?.verdict && !terms.length ? catalog.items :
    catalog.items.filter(row => {
    const { task, artifact, type, kind } = row;
    if (filter?.verdict) {
      const state = deliveryVerdict(row);
      if (filter.verdict === "action" ? !["pending", "revise", "changed"].includes(state) : state !== filter.verdict) return false;
    }
    if ((fileType && fileType !== type) || (filter?.kind && filter.kind !== kind)) return false;
    if (!terms.length) return true;
    const fields = [artifact.name, artifact.path, artifact.absPath, artifact.sessionTitle, task.id, task.title, taskScopeLabel(task)].filter(Boolean).join("\n").toLowerCase();
    return terms.every(term => fields.includes(term));
  });
  if (!filter?.grouped) return filtered;
  const groups = new Map();
  for (const row of filtered) {
    if (!groups.has(row.task.id)) groups.set(row.task.id, []);
    groups.get(row.task.id).push(row);
  }
  return Array.from(groups.values()).flat();
}

function versionMatchesTools(version, tools) {
  return !tools?.length || (version.tool != null && tools.includes(version.tool));
}

// Keep the originating view mounted, including its active project, query,
// page, plan selection and focus. Never replace a listed version with a
// newly registered one after a refresh, even for a repeated task ID.
function currentVersionQueue(targets, tasks, signals, tools) {
  const owners = new Map(tasks.map(task => [task.id, task]));
  const visible = [], hidden = [];
  for (const target of targets) {
    const task = owners.get(target.task.id);
    if (!sameTaskChoice(target.task, task) || task.archived) continue;
    const version = signals.get(task.id)?.versions?.find(v => v.key === target.key && v.versionId === target.id);
    if (version) (versionMatchesTools(version, tools) ? visible : hidden).push({ task, version });
  }
  return { visible, hidden };
}

function useDeliveryFocus(panel, onClose, fallbackFocus, boardRoot) {
  // Capture the actual trigger before layout effects move focus into the dialog.
  const trigger = React.useRef(typeof document !== "undefined" ? document.activeElement : null);
  useDialogFocus(panel, onClose, trigger);
  React.useLayoutEffect(() => () => {
    if (!trigger.current?.isConnected || trigger.current === document.body) {
      trigger.current = fallbackFocus?.current || boardRoot?.current?.querySelector('[data-sk-view][aria-pressed="true"]');
    }
  }, [fallbackFocus, boardRoot]);
}

function VersionQueueDialog({ targets, tasks, signals, tools, onVersion, onClose, boardRoot }) {
  const panel = React.useRef(null);
  const [include, setInclude] = React.useState(false);
  const [requested, setPage] = React.useState(0);
  const { visible, hidden } = React.useMemo(() => currentVersionQueue(targets, tasks, signals, tools),
    [targets, tasks, signals, tools]);
  const rows = include ? visible.concat(hidden) : visible;
  const page = taskCollectionPage(rows.length, null, requested, 10);
  useDeliveryFocus(panel, onClose, null, boardRoot);
  useBodyScrollLock(panel);
  React.useLayoutEffect(() => {
    const body = panel.current?.querySelector(".sk-modal-body");
    if (body) body.scrollTop = 0;
  }, [page.page, include]);
  return h("div", { className: "sk-modal-mask", "data-window-drag-exclude": "" },
    h("section", { ref: panel, className: "sk-modal sk-version-queue", role: "dialog", "aria-modal": "true",
      "aria-label": t("待处理版本") },
    h("h3", null, t("待处理版本"), " · ", visible.length + hidden.length),
    h("div", { className: "sk-modal-body" },
      hidden.length > 0 && h("div", { className: "sk-version-scope" },
        h("span", { role: "status" }, include ? t("仅在此清单显示被隐藏的版本，原筛选不变。")
          : t("另有 {0} 个版本被工具筛选隐藏", [hidden.length])),
        h("button", { type: "button", className: "sk-text", onClick: () => {
          setInclude(!include); setPage(0);
        } }, include ? t("按原筛选查看") : t("仅本次显示这些版本"))),
      !visible.length && !hidden.length ? h("p", { role: "status" }, t("这些版本已处理或来源已变化，请返回核对。")) :
        targets.length > visible.length + hidden.length && h("p", { role: "status" },
          t("另有 {0} 个版本已处理或来源已变化。", [targets.length - visible.length - hidden.length])),
      taskCollectionPager(t("待处理版本"), page, rows.length, setPage, false),
      rows.slice(page.start, page.end).map(({ task, version }) => h("button", {
        key: taskChoiceKey(task) + version.versionId, type: "button", className: "sk-version-target",
        "aria-haspopup": "dialog", onClick: event => {
          event.currentTarget.focus({ preventScroll: true }); onVersion(task, version);
        },
      }, h("strong", null, deliveryActionText(version)), h("small", null, task.title, " · ",
        version.tool === "dsh" ? t("来源文件") : version.tool ? t("仅文件信息") : t("文字引用，未核实")),
      h("span", null, deliveryActionLabel(version))))),
    h("div", { className: "sk-modal-foot" }, h("button", { type: "button", className: "sk-btn", onClick: onClose }, t("返回")))));
}

function deliveryKindLabel(kind) {
  switch (kind) {
    case "reported": return t("文字引用，未核实");
    case "snapshot": return t("文件信息");
    case "deliverable": return t("来源文件");
    case "missing": return t("文件不可用");
    case "changes": return t("其他文件");
    default: return t("全部");
  }
}

// Deliberately export only what the current page displays. Never include file
// contents, stored excerpts, host IDs, hidden host paths or other pages.
function deliveryPageText(rows) {
  const clean = value => String(value || "").replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ").trim();
  return rows.map(row => {
    const { task, artifact, kind } = row;
    const location = kind === "reported" ? artifact.path : artifact.path || artifact.name;
    return [deliveryKindLabel(kind), row.versions?.length && deliveryBadge(row), clean(location), clean(task.title), clean(taskScopeLabel(task))].filter(Boolean).join(" · ");
  }).join("\n");
}

function ArtifactsView({ catalog, visible, fileType, setFileType, filter, setFilter, searchRef, pageRef,
  host, desktopFiles, pushToast, onOpen, emptyAction, pageKey = "", reload, canReview }) {
  const { query = "", kind = "", grouped = false, verdict = "" } = filter || {};
  const [review, setReview] = React.useState(null);
  const scope = JSON.stringify([pageKey, fileType, query, kind, grouped, verdict]);
  const [requested, setRequested] = React.useState(() => pageRef?.current || { scope, page: 0 });
  const scroller = React.useRef(null);
  const { items, kinds } = catalog;
  // Extension counts describe what clicking a pill will actually return;
  // category and text filters stay active when switching file types.
  const { counts, total } = React.useMemo(() => {
    if (!kind && !verdict && !query.trim()) return { counts: catalog.counts, total: items.length };
    const matching = artifactRowsForType(catalog, "", { query, kind, verdict });
    const counts = new Map();
    for (const { type } of matching) counts.set(type, (counts.get(type) || 0) + 1);
    return { counts, total: matching.length };
  }, [catalog, kind, query, verdict]);
  const types = [...counts.keys()];
  if (fileType && !counts.has(fileType)) types.push(fileType);
  const page = taskCollectionPage(visible.length, null, requested.scope === scope ? requested.page : 0);
  const rows = visible.slice(page.start, page.end);
  const manifest = deliveryPageText(rows);
  const reset = () => { setFileType(""); setFilter(null); searchRef?.current?.focus(); };
  const filtered = Boolean(query || kind || fileType || verdict);
  React.useEffect(() => {
    if (pageRef) pageRef.current = { scope, page: page.page };
    if (requested.scope !== scope || requested.page !== page.page) setRequested({ scope, page: page.page });
  }, [requested, scope, page.page, pageRef]);
  React.useLayoutEffect(() => { if (scroller.current) scroller.current.scrollTop = 0; }, [scope, page.page]);
  const content = h("div", { ref: scroller, className: "sk-collection sk-deliveries" },
    h("div", { className: "sk-delivery-controls" },
      h("input", { className: "sk-input", type: "search", maxLength: 160, value: query, ref: searchRef, "aria-keyshortcuts": "/",
        placeholder: t("搜索文件、引用、路径或任务"), "aria-label": t("搜索文件、引用、路径或任务"),
        onChange: event => setFilter({ grouped, kind, verdict, query: event.target.value }) }),
      h("select", { className: "sk-select", "aria-label": t("文件类别"), value: kind,
        onChange: event => setFilter({ grouped, query, verdict, kind: event.target.value }) },
        ["", "deliverable", "reported", "snapshot", "changes", "missing"].filter(key => !key || kinds.has(key) || kind === key)
          .map(key => h("option", { key, value: key }, t("{0}（{1}）", [deliveryKindLabel(key), key ? kinds.get(key) || 0 : items.length])))),
      (verdict || items.some(row => row.versions?.length)) &&
        h("select", { className: "sk-select", "aria-label": t("版本验收状态"), value: verdict,
          onChange: event => setFilter({ grouped, query, kind, verdict: event.target.value }) },
          [["", t("全部验收状态")], ["action", t("待处理版本")], ["pending", t("版本待验收")],
            ["revise", t("需修改")], ["changed", t("来源有变化")], ["accepted", t("已通过")], ["retired", t("仅保留版本记录")]]
            .map(([value, label]) => h("option", { key: value, value }, label))),
      h("label", { className: "sk-version-group" }, h("input", { type: "checkbox", checked: grouped,
        onChange: event => setFilter({ query, kind, verdict, grouped: event.target.checked }) }), t("按来源任务分组")),
      filtered && h("button", { type: "button", className: "sk-text", onClick: reset }, t("清除文件筛选"))),
    types.length ? h("div", { className: "sk-batchbar" },
      h("span", { className: "sk-batch-label" }, t("文件类型")),
      h(OptionPills, {
        label: t("文件类型"),
        value: fileType,
        compact: true,
        onChange: setFileType,
        options: [
          { value: "", label: t("全部类型（{0}）", [total]) },
          ...types.sort().map(type => ({
            value: type,
            label: t("{0}（{1}）", [type === "none" ? t("无扩展名") : type, counts.get(type) || 0]),
          })),
        ],
      })) : null,
    visible.length > 0 && h("details", { key: JSON.stringify([scope, page.page]), className: "sk-delivery-sheet" },
      h("summary", null, t("本页清单 · {0} 项，来自 {1} 个任务", [rows.length, new Set(rows.map(row => row.task.id)).size])),
      h("p", { className: "sub" }, t("清单含路径和任务名，分享前请核对。未核验引用仅为文字。")),
      h("textarea", { className: "sk-textarea", readOnly: true, value: manifest, "aria-label": t("本页文件清单") }),
      h("button", { type: "button", className: "sk-btn", onClick: () => copyWithToast(manifest, t("本页文件清单"), pushToast) }, t("复制本页清单"))),
    taskCollectionPager(t("交付文件"), page, visible.length, n => setRequested({ scope, page: n })),
    visible.length ? h("ul", { className: "sk-task-list" }, rows.map((row, index) => {
      const { key, task, artifact, kind } = row;
      const source = [task.title, taskScopeLabel(task)].filter(Boolean).join(" · ");
      const groupStart = grouped && task.id !== rows[index - 1]?.task.id;
      return h(React.Fragment, { key },
        groupStart && h("li", { className: "sk-version-heading" }, h("strong", null, source)),
        h("li", { className: "sk-task-row sk-artifact-row", "data-kind": kind },
        row.retired ? h("span", { className: "sk-version-retired" }, t("仅保留版本记录"), " · ", artifact.name) :
        kind === "reported" ? h(ReportedFile, { refText: artifact.path, pushToast }) :
          kind === "snapshot" ? h(FileSnapshot, { file: artifact }) :
          h(ArtifactEntry, { artifact, task, host, desktopFiles, pushToast, details: true }),
        !grouped && h("span", { className: "sk-artifact-task-ref", title: source }, source),
        (kind !== "missing" || row.versions.length > 0) && h("button", { className: "sk-text sk-version-open",
          type: "button", "aria-haspopup": "dialog", "data-review": deliveryVerdict(row), onClick: () => setReview(row) },
          deliveryBadge(row)),
        h("button", { className: "sk-btn", type: "button", onClick: () => onOpen(task.id) }, t("来源任务"))));
    }))
      : h("div", { className: "sk-empty-v3", role: "status" }, query || kind || verdict ? t("没有匹配的文件或引用") :
          fileType ? t("当前范围没有此类型的文件") : t("当前范围没有交付文件"),
          !filtered && emptyAction ? h("button", { type: "button", className: "sk-text", onClick: emptyAction.run }, emptyAction.label) : null));
  return h(React.Fragment, null, content,
    review && h(DeliveryReview, { initial: review, current: items.find(item => item.key === review.key),
      canReview, reload, fallbackFocus: searchRef, onClose: () => setReview(null) }));
}

function deliveryVerdict(row) {
  const latest = row.versions.at(-1);
  if (!latest) return "";
  if (row.kind === "missing") return "retired";
  return latest.observed === row.observed ? latest.decision || "pending" : "changed";
}

function deliveryBadge(row) {
  const state = deliveryVerdict(row);
  if (!state) return t("登记版本");
  const label = state === "retired" ? t("历史记录") : state === "changed" ? t("来源有变化") :
    state === "accepted" ? t("已通过") : state === "revise" ? t("需修改") : t("待核对");
  return "v" + row.versions.length + " · " + label;
}

// The reviewed row remains pinned across live refreshes. Replacing a task,
// registering another revision or an unrelated edit invalidates the write.
function deliveryReviewCurrent(row, current) {
  return Boolean(current && current.key === row.key && current.task.updatedAt === row.task.updatedAt &&
    Boolean(current.task.archived) === Boolean(row.task.archived) && current.observed === row.observed &&
    current.kind === row.kind && current.versions.length === row.versions.length &&
    current.versions.every((version, index) => {
      const prior = row.versions[index];
      return version.id === prior.id && version.decision === prior.decision && version.observed === prior.observed &&
        version.at === prior.at && version.note === prior.note && version.reviewedAt === prior.reviewedAt &&
        version.reviewNote === prior.reviewNote;
    }));
}

function DeliveryReview({ initial, current, canReview, reload, onClose, fallbackFocus, boardRoot }) {
  const panel = React.useRef(null), saving = React.useRef(false);
  const [row, setRow] = React.useState(initial);
  const [mode, setMode] = React.useState(initial.versions.length ? "history" : "register");
  const [note, setNote] = React.useState("");
  const [feedback, setFeedback] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [leave, setLeave] = React.useState(false);
  const [comparing, setComparing] = React.useState(false);
  const [uncertain, setUncertain] = React.useState(false);
  const { task, versions, seriesKey, artifact, kind } = row;
  const latest = versions.at(-1);
  const registering = mode === "register", editing = mode !== "history";
  const stale = !deliveryReviewCurrent(row, current) || !canReview;
  const readOnly = stale || task.archived || kind === "missing" || uncertain;
  const canArchive = Boolean(task.createdAt && task.updatedAt);
  const archive = useDeliveryArchive(row, canArchive && !stale && !uncertain && !!versions.length);
  const reviewingFiles = !!archive.pending || comparing;
  const changeMode = next => {
    setMode(next);
    setNote("");
    setFeedback("");
    setLeave(false);
  };
  const close = () => {
    if (saving.current || archive.busy) return;
    if (archive.pending) { archive.cancel(); return; }
    if (comparing) { setComparing(false); return; }
    if (leave) setLeave(false);
    else if (editing && note.trim() && !uncertain) setLeave(true);
    else if (editing && latest && !readOnly) changeMode("history");
    else onClose();
  };
  useDeliveryFocus(panel, close, fallbackFocus, boardRoot);
  useBodyScrollLock(panel);
  React.useLayoutEffect(() => {
    const body = panel.current?.querySelector(".sk-modal-body");
    if (body) {
      body.scrollTop = 0;
      const target = leave ? panel.current.querySelector(".sk-modal-foot button") : body.querySelector("textarea") || body;
      target?.focus({ preventScroll: true });
    }
  }, [mode, leave, reviewingFiles]);
  const submit = async () => {
    if (saving.current || readOnly || !editing || (mode !== "accepted" && !note.trim())) return;
    setBusy(true);
    saving.current = true;
    setFeedback("");
    try {
      const payload = { id: task.id, expectedCreatedAt: task.createdAt, expectedUpdatedAt: task.updatedAt,
        key: seriesKey, versionId: latest?.id || null, action: mode, note };
      const { data } = await inboxRequest(signal => command("task.delivery", payload, signal), null, 20000);
      const saved = data?.deliverySeries?.find(item => item.key === seriesKey)?.versions;
      const result = saved?.at(-1);
      if (data?.id !== task.id || data?.createdAt !== task.createdAt || !result ||
          (registering ? result.id === latest?.id || result.note !== note.trim() :
            result.id !== latest.id || result.decision !== mode)) throw new Error();
      setRow({ ...row, task: data, versions: saved });
      changeMode("history");
      setFeedback(registering ? t("已登记版本，等待人工核对。") : mode === "accepted" ?
        t("第 {0} 版已通过，整项验收状态不变。", [saved.length]) :
        t("第 {0} 版已退修。修改后请登记新版本。", [saved.length]));
    } catch (err) {
      const unknown = !err?.status || err.status >= 500;
      setUncertain(unknown);
      setFeedback(unknown ? t("未能确认保存结果，请刷新后核对，避免重复登记。") :
        err.message || t("保存失败，请重试。"));
    } finally {
      try { await reload(true); } finally {
        saving.current = false;
        setBusy(false);
      }
    }
  };
  const button = (label, onClick, primary = false, disabled = false) =>
    h("button", { type: "button", className: cx("sk-btn", primary && "primary"),
      onKeyDown: event => { if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault(); },
      onClick: event => { if (!(event?.detail > 1)) onClick(); }, disabled: busy || archive.busy || disabled }, label);
  const date = at => new Date(at).toLocaleString(displayLocale());
  const text = registering ? t("版本说明") : t("验收备注");
  const changed = deliveryVerdict(row) === "changed";
  return h("div", { className: "sk-modal-mask", "data-window-drag-exclude": "",
    onMouseDown: event => {
      // A second press may land on the backdrop as the confirmation shrinks.
      if (event.target === event.currentTarget || event.target === panel.current ||
          (event.target.closest(".sk-modal-foot") && (!event.target.closest("button") || event.detail > 1))) event.preventDefault();
    } },
    h("section", { className: "sk-modal sk-delivery-review", role: "dialog", ref: panel, "aria-modal": "true",
      "aria-label": t("查看版本") },
      h("h3", null, t("查看版本")),
      h("div", { className: "sk-modal-body", tabIndex: -1 },
        h("header", null, h("strong", null, artifact.path || artifact.name), h("p", { className: "sub" }, task.title),
          h("p", null, deliveryKindLabel(kind), " · ", currentAcceptanceReceipt(task) ? t("整项已验收") : t("整项未验收"))),
        h("p", { className: "sub" }, kind === "reported" ? t("这是未核验的文字引用，请在原处核对文件。") + " " : "",
          mode === "accepted" ? t("只通过第 {0} 版，整项任务的验收状态不变。", [versions.length]) :
            t("登记版本不会自动保存文件或改变整项任务的验收状态。")),
        !busy && stale && h("p", { role: "alert" }, t("来源已变化，请重新查看交付文件。")),
        !stale && task.archived && h("p", { className: "sub" }, t("请先恢复归档任务再登记或验收版本。")),
        kind === "missing" && h("p", { className: "sub" }, t("仅保留版本记录")),
        changed && h("p", { className: "sub" }, t("来源已有变化，请登记新版本。")),
        feedback && !reviewingFiles && h("p", { role: "status" }, feedback),
        archive.feedback && h("p", { role: "status" }, archive.feedback),
        archive.busy && h("p", { role: "status" }, t("正在处理副本…")),
        archive.pending && h(DeliveryArchiveConfirm, { archive, versions }),
        comparing && !stale && h(DeliveryComparison, { row, archive }),
        leave && h("p", { role: "alert" }, t("放弃未保存的修改？")),
        editing && !leave && (!readOnly || note) && h("label", { className: "sk-field" },
          text + " · v" + (versions.length + Number(registering)),
          h("textarea", { className: "sk-textarea", rows: 3, maxLength: 280, value: note, disabled: busy, readOnly,
            "aria-label": text, placeholder: registering ? t("写明这次交付的内容和变化") :
              mode === "revise" ? t("写明需要修改的内容") : t("核对依据或验收意见（选填）"),
            onChange: event => setNote(event.target.value) })),
        !readOnly && registering && latest && !latest.decision &&
          h("p", { className: "sub" }, t("新版本会替代尚未验收的上一版，历史记录仍保留。")),
        !reviewingFiles && !!versions.length && h("ol", { className: "sk-version-list" }, versions.slice().reverse().map((v, i) =>
          h("li", { key: v.id, "data-version": versions.length - i },
            h("div", null, h("strong", null, "v" + (versions.length - i), " · ",
              v.decision === "accepted" ? t("已通过") : v.decision === "revise" ? t("需修改") :
              i ? t("已被替代") : t("待核对")),
            h("time", { dateTime: v.at }, date(v.at))),
            h("p", null, v.note),
            v.reviewedAt && h("div", { className: "sk-version-verdict" },
              h("time", { dateTime: v.reviewedAt }, date(v.reviewedAt)), h("p", null, v.reviewNote || t("已通过"))),
            !editing && !busy && !stale && !uncertain && h(DeliveryArchiveEntry, { version: v, number: versions.length - i,
              archive, archived: task.archived })))),
        !editing && !reviewingFiles && !busy && !stale && !uncertain && h("div", { className: "sk-archive-toolbar" },
          versions.length > 1 && button(t("比较版本"), () => setComparing(true)),
          !canArchive && h("span", { className: "sub" }, t("旧任务缺少创建或更新时间，只能核对版本记录，不能管理文件副本。")),
          canArchive && !archive.operation && button(t("刷新副本列表"), archive.load),
          archive.meta && h("span", { className: "sub" },
            t("副本已用 {0} / {1} · 单个文件限 {2}", [deliveryBytes(archive.meta.usedBytes), deliveryBytes(archive.meta.limitBytes),
              deliveryBytes(archive.meta.maxFileBytes)])))),
      h("div", { className: "sk-modal-foot" }, archive.pending ? h(React.Fragment, null,
        button(t("取消"), close), button(archive.pending.action === "attach" ? t("确认保存副本") : t("确认移除"),
          archive.confirm, true, stale || uncertain)) : comparing ? button(t("返回"), close) : leave ? h(React.Fragment, null,
        button(t("继续编辑"), () => setLeave(false)), button(t("放弃修改"), onClose)) :
        h(React.Fragment, null,
          button(editing && latest && !readOnly ? t("返回") : t("关闭"), close),
          !readOnly && !editing && button(t("登记新版本"), () => changeMode("register"), changed || !!latest?.decision),
          !readOnly && !editing && latest && !latest.decision && !changed && h(React.Fragment, null,
            button(t("要求修改"), () => changeMode("revise")),
            button(t("验收此版本"), () => changeMode("accepted"), true)),
          !readOnly && editing && button(registering ? t("登记版本") : mode === "revise" ? t("确认退修") : t("确认通过"),
            submit, true, mode !== "accepted" && !note.trim())))));
}
