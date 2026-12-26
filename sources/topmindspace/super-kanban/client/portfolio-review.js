// Only explicit, live projects in the current view participate. Never fall
// back to all projects if a filter, archive, or sync removes a selection.
function portfolioGroups(tasks, projects) {
  const byId = new Map(projects.filter(p => p && !p.archived && typeof p.id === "string" && p.id.trim())
    .map(p => [p.id, { id: p.id, name: p.displayName || p.name, due: reviewDate(p.dueDate), tasks: [] }]));
  const seen = new Set();
  for (const task of tasks) {
    if (typeof task?.id !== "string" || !task.id.trim() || task.archived || seen.has(task.id) ||
        portfolioActionKind(task)) continue;
    const group = byId.get(task.projectId);
    if (!group) continue;
    seen.add(task.id);
    group.tasks.push(task);
  }
  return [...byId.values()].filter(group => group.tasks.length);
}

function portfolioReviewSnapshot(groups, signals, now) {
  if (groups.length < 2 || !Number.isFinite(new Date(now).getTime())) return null;
  const today = localDateKey(now);
  const days = reviewWeek(now);
  const totals = { total: 0, activeWeek: 0, acceptedWeek: 0, blocked: 0, overdue: 0, attention: 0 };
  const compare = (a, b) => a.rank - b.rank || compareTasks(a.task, b.task) || a.task.id.localeCompare(b.task.id);
  const rows = groups.map(({ id, name, due, tasks }) => {
    // Use the single-project definitions of activity and acceptance, and the
    // brief's action ranking, so a delivery approval never signs off a task.
    const facts = projectReviewSnapshot({ scope: "project:" + id, tasks, now, signals });
    const actions = [];
    for (const task of tasks) {
      const status = reviewTaskFacts(task, signals?.get(task.id), today);
      const action = briefTaskAction(task, status, status.due === today);
      if (action) actions.push(action);
    }
    actions.sort(compare);
    const { total, activeWeek, acceptedWeek, blocked, overdue, open, version } = facts;
    for (const [i, day] of facts.days.entries()) {
      for (const key of ["active", "accepted", "passed", "revise"]) days[i][key] += day[key];
    }
    const summary = { total, activeWeek, acceptedWeek, blocked, overdue, open, version, attention: actions.length,
      days: facts.days };
    for (const key of Object.keys(totals)) totals[key] += summary[key];
    return { id, name, due: facts.open ? reviewDate(due) : "", actions, summary };
  });
  rows.sort((a, b) => (a.actions[0]?.rank ?? 99) - (b.actions[0]?.rank ?? 99) ||
    (a.due || "9999-99-99").localeCompare(b.due || "9999-99-99") ||
    b.actions.length - a.actions.length || b.summary.activeWeek - a.summary.activeWeek || a.id.localeCompare(b.id));
  const names = briefProjectLabels(rows);
  const projects = rows.slice(0, 8);
  const lines = [
    t("仅用纯文本回答。禁止调用工具、读写文件、联网或执行任务。"),
    t("根据匿名样本比较项目进度、风险和优先级。只依据信息明确的事实，勿推断项目间依赖。没有依据时说明不足。"),
    t("最多建议三项行动。每项另起一行，以给出的任务编号 T 加数字开头，写明下一步、理由和验收标准。没有任务编号时不列行动。"),
    t("截至 {0} 的近 7 天 · 列出 {1}/{2} 个项目。活动与验收按任务去重，需处理的原因可重叠。", [today, projects.length, rows.length]),
  ];
  const timelines = [];
  for (const [i, row] of projects.entries()) {
    row.label = "P" + (i + 1);
    row.name = names[i];
    const s = row.summary;
    lines.push([row.label, t("共 {0} 项 · 未完成 {1} · 待处理 {2}", [s.total, s.open, s.attention]),
      t("活动 {0} 项", [s.activeWeek]), t("验收 {0} 项", [s.acceptedWeek]),
      t("阻碍 {0} · 逾期 {1}", [s.blocked, s.overdue]),
      row.due && t("项目截止 · {0}", [row.due])].filter(Boolean).join(" · "));
    if (s.activeWeek) timelines.push(row.label + " · " + reviewDaySeries(s.days));
  }
  // Take one urgent action per project before filling additional slots.
  // Only allow-listed reasons and ordinal numbers reach the transport.
  const priorities = [];
  let input = lines.join("\n");
  if (input.length > CHAT_INPUT_LIMIT) return null;
  const candidates = projects.map(p => p.actions[0]).filter(Boolean)
    .concat(projects.flatMap(p => p.actions.slice(1)).sort(compare));
  const selection = candidates.slice(0, 12).sort(compare);
  const guidance = [t("确认待回复的问题"), t("核对退修意见并安排修改"), t("核实进度，调整交付计划"),
    t("确认解除阻碍所需的条件"), t("对照验收条件检查结果"), t("检查并验收最新版本"),
    t("比较来源变化再验收"), t("核对今天的交付进度"), t("确认最新进展，决定下一步")];
  for (const { task, labels, rank } of selection) {
    const project = projects.find(p => p.id === task.projectId);
    const label = "T" + (priorities.length + 1);
    const reason = labels.join(" · ");
    const line = "\n" + [label, project.label, reason].join(" · ");
    if (input.length + line.length > CHAT_INPUT_LIMIT) break;
    input += line;
    priorities.push({ label, id: task.id, title: task.title, reason, guidance: guidance[rank],
      projectId: task.projectId, createdAt: task.createdAt ?? null, updatedAt: task.updatedAt ?? null,
      project: project.label, name: project.name });
  }
  // Keep actionable references ahead of optional detail. A busy seven-day
  // sample must not push the last project's only action out of the prompt.
  if (timelines.length) {
    const detail = "\n" + reviewDayLegend() + "\n" + timelines.join("\n");
    if (input.length + detail.length <= CHAT_INPUT_LIMIT) input += detail;
  }
  const version = JSON.stringify([input, today, rows.map(r => [r.name, r.due, r.summary.version]),
    priorities.map(a => [a.id, a.title])]);
  return { portfolio: true, today, days, input, version, ...totals, projectCount: rows.length, priorities,
    projects: projects.map(({ name, label, summary, due }) => ({ name, label, summary, due })) };
}

// A model can suggest an action, never choose a board ID or issue a command.
// Malformed answers remain inert text. Only numbered rows in the frozen
// sample can expose a button, once per action and at most three in total.
function portfolioModelActions(text, priorities) {
  if (typeof text !== "string" || text.length > 12000) return [];
  const used = new Set();
  const items = [];
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:[-*•]|\d{1,2}[.)、])?\s*(?:\*\*)?(T[1-9]\d?)(?:\*\*)?[\s:：|·\-—、]+(\S.*)$/.exec(line);
    if (!match || used.has(match[1])) continue;
    const row = priorities.find(item => item.label === match[1]);
    if (!row) continue;
    // Treat model prose as untrusted plain text, never as a title ID,
    // destination, owner, status, link or other actionable metadata.
    const suggestion = match[2].trim();
    if (!suggestion || suggestion.length > TEXT_LIMITS.notes) continue;
    // Echoed facts and references to multiple tasks stay readable in the
    // response, but cannot become an action attached to the wrong parent.
    if (!hasModelRationale(suggestion, row.reason?.split(" · "), row.project)) continue;
    used.add(row.label);
    items.push({ ...row, suggestion });
    if (items.length === 3) break;
  }
  return items;
}

function PortfolioReviewBody({ snapshot, answer, stale, onOpen, onDraft, tasks, board }) {
  const s = snapshot;
  const matched = answer ? portfolioModelActions(answer, s.priorities) : [];
  const follow = portfolioFollowUps(tasks);
  // A sync may retain two follow-ups for the same source. The tracker is
  // ordered open-first, so a finished sibling must not replace the link.
  const current = new Map();
  for (const { parentId, task } of follow) {
    if (parentId && !current.has(parentId)) current.set(parentId, task);
  }
  // A follow-up hidden by the current filter must still prevent a second
  // creation. Never reveal its title or navigate outside the visible list.
  const occupied = new Set((board?.tasks || []).filter(task => !task.archived && portfolioActionKind(task))
    .map(task => task.relations?.find(r => r.type === "parent")?.taskId));
  const stats = [[t("近 7 天有活动"), s.activeWeek], [t("近 7 天已验收"), s.acceptedWeek],
    [t("有阻碍"), s.blocked], [t("已逾期"), s.overdue]];
  const taskList = (items, local = true) => h("div", { className: "sk-portfolio-tasks" }, items.map(item =>
    h("div", { key: item.label, className: "sk-review-item" },
    h("button", { type: "button", className: "sk-portfolio-action",
      "aria-haspopup": "dialog", disabled: stale, onClick: () => onOpen(item.id) },
    h("span", null, item.label + " · " + item.project + " · " + item.name),
    h("strong", null, item.title),
    h("small", null, item.reason), local && h("b", null, item.guidance), h(Icon, { name: "chevron", size: 12 })),
    current.has(item.id) ? h("button", { type: "button", className: "sk-text sk-link-text sk-review-linked",
      disabled: stale, onClick: () => onOpen(current.get(item.id).id), "aria-haspopup": "dialog" },
      t("查看行动") + " · " + STATUS_META[statusOf(current.get(item.id))].label) :
      occupied.has(item.id) ? h("small", { className: "sub" }, t("已有行动，当前筛选未显示。")) :
      onDraft && h("button", { type: "button", className: "sk-btn sk-review-convert",
        disabled: stale, onClick: () => onDraft(item) }, t("转为任务")))));
  const facts = h(React.Fragment, null,
    h("strong", null, t("看板事实 · {0} 个项目 · {1} 项任务", [s.projectCount, s.total])),
    h("p", { className: "sub" }, t("只统计当前筛选中未归档的项目任务，复盘行动单独跟进。")),
    h("dl", { className: "sk-retro-stats" }, stats.map(([name, n]) =>
      h("div", { key: name }, h("dt", null, name), h("dd", null, n)))),
    h(ReviewDays, { days: s.days }),
    h("details", { className: "sk-retro-index sk-portfolio-projects", open: !s.priorities.length || undefined },
      h("summary", null, t("项目对照 · 近 7 天（{0}/{1}）", [s.projects.length, s.projectCount])),
      s.projects.map(({ label, name, summary, due }) => h("div", { key: label },
        h("strong", null, label + " · " + name), due && h("span", null, t("项目截止 · {0}", [due])),
        h("small", null, briefProjectStats({ active: summary.activeWeek, accepted: summary.acceptedWeek,
          passed: summary.days.reduce((n, day) => n + day.passed, 0),
          revise: summary.days.reduce((n, day) => n + day.revise, 0), attention: summary.attention }, true),
        " · ", t("阻碍 {0} · 逾期 {1}", [summary.blocked, summary.overdue]))))),
    s.priorities.length ? h(React.Fragment, null,
      h("strong", null, t("建议先处理 · 本机排序（{0}/{1}）", [s.priorities.length, s.attention])),
      taskList(s.priorities)) : h("p", null, t("暂无需要优先处理的任务。")),
    h("p", { className: "sub" }, t("提纲最多列出 8 个项目、12 项行动，优先覆盖不同项目。名称和标题仅在本机对照。")));
  const tracker = h(PortfolioTracker, { follow, onOpen, stale });
  if (!answer) return h(React.Fragment, null, tracker, facts);
  return h(React.Fragment, null,
    h("section", { className: "sk-retro-answer" }, h("strong", null, t("AI 建议 · 请核对")),
      h("pre", null, answer)),
    !matched.length && s.priorities.length > 0 && h("p", { className: "sub" },
      t("没有能对应到单项任务的行动建议。可展开下方本机建议。")),
    matched.length > 0 && h("strong", null, t("打开建议中的任务")),
    matched.length > 0 && taskList(matched, false),
    tracker,
    h("details", { className: "sk-retro-index" }, h("summary", null, t("核对本机事实与编号")), facts));
}

// Live status always comes from the task. A new review, a completed source,
// and a missing parent must not erase a follow-up or expose hidden titles.
function portfolioFollowUps(tasks) {
  const byId = new Map(tasks.filter(task => !task.archived).map(task => [task.id, task]));
  const result = [];
  for (const task of byId.values()) {
    const kind = portfolioActionKind(task);
    if (!kind) continue;
    const parentId = task.relations?.find(edge => edge.type === "parent")?.taskId;
    result.push({ task, kind, parentId, source: byId.get(parentId) });
  }
  return result.sort((a, b) => Number(a.task.status === "done") - Number(b.task.status === "done") ||
    compareTasks(a.task, b.task));
}

function PortfolioTracker({ follow, onOpen, stale }) {
  const [all, setAll] = React.useState(false);
  if (!follow.length) return null;
  const open = follow.filter(row => row.task.status !== "done").length;
  return h("section", { className: "sk-review-tracker" },
    h("strong", null, t("复盘行动 · 待完成 {0}/{1}", [open, follow.length])),
    (all ? follow : follow.slice(0, 3)).map(({ task, source, kind }) => {
      const status = STATUS_META[statusOf(task)].label;
      const progress = taskProgressLabel(task);
      return h("div", { key: task.id, className: "sk-review-track" },
        h("button", { type: "button", className: "sk-brief-row", "aria-haspopup": "dialog",
          disabled: stale, onClick: () => onOpen(task.id) },
        h("span", null, task.title), h("small", null, [status, progress !== status && progress !== t("进度未知") && progress,
          task.status !== "done" && task.dueDate].filter(Boolean).join(" · "))),
        h("div", null, h("small", null, kind === "ai" ? t("AI 复盘") : t("本机建议")),
          source ? h("button", { type: "button", className: "sk-text sk-link-text", disabled: stale,
            onClick: () => onOpen(source.id), "aria-haspopup": "dialog" }, t("来源 · {0}", [source.title])) :
            h("small", null, t("来源未关联或不在当前范围"))));
    }),
    follow.length > 3 && h("button", { type: "button", className: "sk-text sk-link-text",
      "aria-expanded": all, onClick: () => setAll(value => !value) }, all ? t("收起行动") : t("查看全部行动")));
}

function portfolioTaskDraft(item) {
  const ai = !!item.suggestion;
  return {
    title: prefillTaskTitle(ai ? item.suggestion : item.guidance + " · " + item.title),
    notes: ai ? item.suggestion : item.reason + " · " + item.guidance,
    acceptanceCriteria: "", dueDate: "", priority: "P2", status: "backlog",
    projectId: item.projectId,
    reviewAction: { sourceId: item.id, createdAt: item.createdAt, updatedAt: item.updatedAt, kind: ai ? "ai" : "local" },
  };
}

function PortfolioActionEditor({ item, board, stale, lock, today, onBack, onSaved, refresh }) {
  const [draft, setDraft] = React.useState(() => portfolioTaskDraft(item));
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState("");
  const slot = React.useRef(null);
  const duplicate = board?.tasks.some(task => !task.archived && portfolioActionKind(task) &&
    task.relations?.some(edge => edge.type === "parent" && edge.taskId === item.id));
  const blocked = pending || stale || duplicate || !board?.capabilities?.portfolioActions ||
    !board?.capabilities?.taskCreateReceipts || board.storage?.writable === false;
  const save = async () => {
    if (blocked || lock.current || !draft.title.trim()) return;
    if (today !== localDateKey(Date.now())) { setError(t("任务、范围或接收模型已变化，请重新打开复盘。")); return; }
    setPending(true);
    setError("");
    lock.current = true;
    try {
      const result = await createManualCard(slot, draft, board);
      // Lost replies are safe to retry through the normal task receipt.
      // Refreshing must not turn an acknowledged write into another create.
      onSaved(result.data);
    } catch (err) {
      setError(err.message || t("无法确认原创建请求，请先返回看板核对。"));
      setPending(false);
    } finally {
      lock.current = false;
      refresh();
    }
  };
  const bind = key => ({ disabled: pending, value: draft[key], maxLength: TEXT_LIMITS[key],
    onChange: event => { setDraft({ ...draft, [key]: event.target.value }); setError(""); } });
  return h(React.Fragment, null,
    h("div", { className: "sk-modal-body sk-review-editor", tabIndex: -1 },
      h("strong", null, item.suggestion ? t("AI 复盘") : t("本机建议"), " · ", item.name),
      h("p", { className: "sub" }, t("将作为「{0}」的子任务加入待办，保留来源任务的原状态。", [item.title])),
      h("label", null, t("行动标题"), h("input", { className: "sk-input", autoFocus: true, ...bind("title") })),
      h("label", null, t("行动说明"), h("textarea", { className: "sk-textarea", ...bind("notes") })),
      h("label", null, t("验收标准"), h("textarea", { className: "sk-textarea", ...bind("acceptanceCriteria") })),
      h("div", { className: "sk-review-options" },
        h("label", null, t("优先级"), h("select", { className: "sk-select", ...bind("priority") },
          PRIORITY_ORDER.map(priority => h("option", { value: priority, key: priority }, priorityOption(priority))))),
        h("label", null, t("截止日期"), h("input", { className: "sk-input", type: "date", ...bind("dueDate") }))),
      stale || duplicate || error ? h("p", { role: "alert" }, stale ? t("来源任务或项目已变化，请刷新后重新复盘。") :
        duplicate ? t("这项任务已有复盘行动，请刷新后查看。") : error) : null),
    h("div", { className: "sk-modal-foot" },
      h("button", { type: "button", className: "sk-btn", disabled: pending, onClick: onBack }, t("返回")),
      h("button", { type: "button", className: "sk-btn primary", disabled: blocked || !draft.title.trim(),
        onClick: save }, pending ? t("正在创建…") : t("确认创建行动"))));
}
