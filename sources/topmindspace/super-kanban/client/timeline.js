function historyActor(entry) {
  if (entry.by === "user") return t("手动");
  if (entry.by === "source") return t("本地工具");
  if (entry.by !== "ai") return t("操作者未记录");
  return entry.engine === "llm" ? t("AI 模型") : entry.engine === "rules" ? t("本地规则") : t("看板自动维护");
}
const TIMELINE_HISTORY = { get ai() { return t("研判更新"); }, get create() { return t("新建任务"); }, get status() { return t("状态变化"); }, get progress() { return t("进度更新"); }, get archive() { return t("归档变更"); }, get merge() { return t("合并任务"); }, get edit() { return t("任务更新"); } };
const TIMELINE_EVIDENCE = { get user() { return t("需求与反馈"); }, get assistant() { return t("会话进展"); }, get deliverable() { return t("交付"); }, get artifact() { return t("产物"); }, get error() { return t("问题"); }, get todo() { return t("事项进度"); } };

function timelineEvents(tasks, range, cutoff, tools = []) {
  const events = [];
  const seen = new Set();
  const inRange = (at) => at && (range === "all" || (range === "history" ? at < cutoff : at >= cutoff));
  for (const task of tasks) {
    const before = events.length;
    const historical = isHistoricalTask(task, cutoff);
    (task.history || []).forEach((item, index) => {
      const at = timeValue(item.at);
      // Older histories recorded only the localized note at the time of acceptance.
      const accepted = item.kind === "status" && item.by === "user" && (!item.to || item.to === "done") && (item.action === "accept" ||
        (!item.action && (item.note === "确认验收" || item.note === "Accept")));
      const label = accepted ? t("已验收") : TIMELINE_HISTORY[item.kind];
      if (!label || !inRange(at) || (tools.length && !tools.includes("dsh") && item.by === "ai") || (range === "recent" && historical && item.by === "ai")) return;
      const detail = item.kind === "status" && STATUS_META[item.to] ? STATUS_META[item.to].label :
        item.kind === "progress" && typeof item.to === "number" ? `${item.to}%` : item.note || "";
      events.push({ key: `${task.id}:history:${index}`, at, label, detail, task, actor: historyActor(item), section: "trace" });
    });
    const includeDsh = !tools.length || tools.includes("dsh");
    const evidence = includeDsh ? task.evidence || [] : [];
    const deliveries = new Set();
    let hasSourceEvent = false;
    for (const ref of task.externalRefs || []) {
      if (tools.length && !tools.includes(ref.tool)) continue;
      const key = JSON.stringify(["local", ref.tool, ref.nativeId]);
      const at = timeValue(ref.at);
      if (!inRange(at) || seen.has(key)) continue;
      seen.add(key);
      hasSourceEvent = true;
      events.push({ key, at, label: t("{0} 会话更新", [TOOL_NAMES[ref.tool]]), detail: ref.title, task });
    }
    for (const item of evidence) {
      const at = timeValue(item.time);
      const label = TIMELINE_EVIDENCE[item.kind];
      const sessionId = item.sessionId || task.primarySessionId;
      const key = JSON.stringify([sessionId || task.id, item.kind, item.seq || at, item.seq ? "" : item.text]);
      if (!label || !inRange(at)) continue;
      hasSourceEvent = true;
      if (item.kind === "deliverable" && item.seq) deliveries.add(JSON.stringify([sessionId, item.seq]));
      if (seen.has(key)) continue;
      seen.add(key);
      const detail = item.kind === "assistant" || item.kind === "user" ? item.quote || item.text : item.text;
      events.push({ key, at, label, detail, task, sessionId, sessionTitle: item.sessionTitle });
    }
    for (const artifact of includeDsh ? artifactsOf(task) : []) {
      const at = timeValue(artifact.time);
      const sessionId = artifact.sessionId || task.primarySessionId;
      if (artifact.kind !== "deliverable" || !inRange(at)) continue;
      hasSourceEvent = true;
      if (deliveries.has(JSON.stringify([sessionId, artifact.seq]))) continue;
      const key = JSON.stringify([sessionId || task.id, "delivery-file", artifact.seq || at, artifact.path || artifact.name]);
      if (seen.has(key)) continue;
      seen.add(key);
      events.push({ key, at, label: t("交付"), detail: artifact.name, task, sessionId });
    }
    const at = taskActivityAt(task);
    if (includeDsh && events.length === before && !hasSourceEvent && inRange(at)) {
      events.push({ key: `${task.id}:activity`, at, label: t("最近活动"), detail: "", task, sessionId: task.primarySessionId });
    }
  }
  return events.sort((a, b) => b.at - a.at || a.key.localeCompare(b.key));
}

function TimelineView({ tasks, range, cutoff, tools, title, onOpen, onSession, onAllTime, onClearFilters }) {
  const pageSize = 40;
  const [page, setPage] = React.useState(0);
  const [query, setQuery] = React.useState("");
  const [searchPage, setSearchPage] = React.useState(0);
  const root = React.useRef(null);
  const search = React.useRef(null);
  const events = React.useMemo(() => timelineEvents(tasks, range, cutoff, tools), [tasks, range, cutoff, tools]);
  const needle = query.trim().toLowerCase();
  const matches = React.useMemo(() => needle ? events.filter(item =>
    [item.detail, item.label, item.actor, item.sessionTitle, item.task.title, item.task.projectName, item.task.workspaceTitle]
      .some(value => value && String(value).toLowerCase().includes(needle)) ||
      (/^[0-9-]+$/.test(needle) && localDateKey(item.at).includes(needle))) : events, [events, needle]);
  const pages = Math.ceil(matches.length / pageSize);
  const current = Math.min(needle ? searchPage : page, Math.max(0, pages - 1));
  const changePage = needle ? setSearchPage : setPage;
  React.useEffect(() => {
    if (current !== (needle ? searchPage : page)) changePage(current);
  }, [current, needle, page, searchPage]);
  const go = index => {
    changePage(index);
    root.current.scrollTop = 0;
    root.current.querySelector("h2")?.focus({ preventScroll: true });
  };
  const pager = () => pages > 1 && h("div", { className: "sk-timeline-pages" },
    h("button", { type: "button", className: "sk-btn", disabled: !current, onClick: () => go(current - 1) }, t("上一页")),
    h("span", null, t("第 {0} / {1} 页", [current + 1, pages])),
    h("button", { type: "button", className: "sk-btn", disabled: current + 1 >= pages, onClick: () => go(current + 1) }, t("下一页")));
  const days = new Map(), taskTrail = new Map();
  for (const item of matches.slice(current * pageSize, (current + 1) * pageSize)) {
    // First visible event wins. Keep only this rendered window, not the whole timeline.
    if (!taskTrail.has(item.task.id)) taskTrail.set(item.task.id, item.task.createdAt);
    const day = localDateKey(item.at);
    if (!days.has(day)) days.set(day, []);
    days.get(day).push(item);
  }
  return h("section", { ref: root, className: "sk-collection sk-timeline", "aria-label": t("项目时间线") },
    h("h2", { tabIndex: -1 }, title ? t("{0} · 时间线", [title]) : t("项目时间线")),
    (events.length > 1 || query) && h("div", { className: "sk-timeline-tools" },
      h("input", { ref: search, type: "search", className: "sk-input", value: query, maxLength: 200,
        placeholder: t("查找记录内容或日期"), "aria-label": t("查找记录内容或日期"),
        onChange: event => { setQuery(event.target.value); setSearchPage(0); } }),
      query && h("button", { type: "button", className: "sk-text", onClick: () => {
        setQuery(""); setSearchPage(0); search.current?.focus();
      } }, t("清除搜索")),
      h("span", { role: "status" }, t("共 {0} 条记录", [matches.length])),
      pager()),
    events.length > 0 && !matches.length && h("div", { className: "sk-empty-v3" }, t("换个关键词，或清除搜索后再试。")),
    !events.length ? h("div", { className: "sk-empty-v3" }, t("这个范围内还没有可展示的进展。"),
      onAllTime ? h("button", { type: "button", className: "sk-text", onClick: onAllTime }, t("查看全部时间")) : null,
      onClearFilters ? h("button", { type: "button", className: "sk-text", onClick: onClearFilters }, t("清空筛选")) : null) : null,
    [...days].map(([day, entries]) => h("section", { key: day, className: "sk-timeline-day" },
      h("h3", null, h("time", { dateTime: day }, new Date(entries[0].at).toLocaleDateString(displayLocale(), { year: "numeric", month: "long", day: "numeric" }))),
      h("ol", null, entries.map((item) => h("li", { key: item.key },
        h("div", { className: "sk-timeline-meta" },
          h("time", { dateTime: new Date(item.at).toISOString() }, new Date(item.at).toLocaleTimeString(displayLocale(), { hour: "2-digit", minute: "2-digit" })),
          h("span", null, item.label), item.actor ? h("span", null, item.actor) : null,
          item.task.projectName && item.task.projectName !== title ? h("span", { className: "sk-timeline-project" }, item.task.projectName) : null,
          item.task.workspaceTitle && item.task.workspaceTitle !== item.task.projectName && item.task.workspaceTitle !== title ?
            h("span", null, item.task.workspaceTitle) : null),
        h("div", { className: "sk-timeline-links" },
          h("button", { type: "button", className: "sk-text sk-timeline-task", "data-task-id": item.task.id, onClick: () => onOpen(item.task.id, taskTrail, item.section) }, item.task.title),
          item.sessionId ? h("button", { type: "button", className: "sk-text",
            title: item.sessionTitle || undefined, "aria-label": item.sessionTitle ? t("打开来源会话：{0}", [item.sessionTitle]) : undefined,
            onClick: () => onSession(item.sessionId) }, t("打开来源会话")) : null),
        item.detail ? h("p", null, item.detail) : null))))),
    pager());
}
