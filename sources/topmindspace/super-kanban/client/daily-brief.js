// Keep the action order and evidence consistent across the daily brief
// and the weekly portfolio. Never use a signal's free-form description.
function briefTaskAction(task, facts, today) {
  const needs = [
    facts.reply && t("等你回应"),
    facts.versions.revise > 0 && t("交付物需修改"),
    facts.overdue && t("已逾期"),
    facts.blocked && t("问题与阻碍"),
    facts.review && t("待核对的结果"),
    facts.versions.pending > 0 && t("版本待验收"),
    facts.versions.changed > 0 && t("来源有变化"),
    today && t("今天到期"),
    facts.followUp && t("跟进提醒"),
  ];
  const rank = needs.findIndex(Boolean);
  return rank < 0 ? null : { task, rank, labels: needs.filter(Boolean),
    versionAction: !!(facts.versions.revise || facts.versions.pending || facts.versions.changed) };
}

// Live, filtered view. Scheduled all-board snapshots are a separate opt-in section.
function dailyBrief(tasks, signals, now) {
  const days = reviewWeek(now).map(day => ({ ...day, rows: [] }));
  const seen = new Set(), actions = [], projects = new Map();
  let due = 0;
  for (const task of tasks) {
    if (!task?.id || task.archived || seen.has(task.id)) continue;
    seen.add(task.id);
    if (task.projectId && !projects.get(task.projectId)) projects.set(task.projectId, task.projectDisplayName || task.projectName);
    const facts = reviewTaskFacts(task, signals.get(task.id), days[0].day);
    const today = facts.due === days[0].day;
    if (today) due++;
    const action = briefTaskAction(task, facts, today);
    if (action) actions.push(action);
    for (const [day, { kinds, move, ...row }] of reviewActivity(task, facts.receipt, days, now)) {
      row.labels = [
        kinds.has("created") && t("新建任务"),
        kinds.has("chat") ? t("会话进展") : kinds.has("source") && t("来源会话有动态"),
        move && t("移至{0}", [STATUS_META[move.status].label]),
        kinds.has("registered") && t("已登记版本"),
        kinds.has("passed") && t("版本已通过"),
        kinds.has("revise") && t("版本退修"),
        kinds.has("accepted") && t("整项已验收"),
      ].filter(Boolean);
      if (!row.labels.length) row.labels.push(kinds.has("edited") ? t("用户编辑") : t("有活动"));
      day.rows.push(row);
    }
  }
  // Number twins in the full visible scope once. Changing dates, ranking,
  // or which project has attention must not swap their local keys.
  const labels = briefProjectLabels(Array.from(projects, ([id, name]) => ({ id, name })));
  const projectLabels = new Map(Array.from(projects.keys(), (id, i) => [id, labels[i]]));
  actions.sort((a, b) => a.rank - b.rank || compareTasks(a.task, b.task) || a.task.id.localeCompare(b.task.id));
  for (const day of days) {
    day.rows.sort((a, b) => b.at - a.at || compareTasks(a.task, b.task));
    // Keep today's priorities ahead of ordinary activity without adding
    // a second active task or projecting today's problems into past days.
    const active = new Map(day.rows.map(row => [row.task.id, row]));
    const records = [];
    if (day === days[0]) for (const action of actions) {
      const activity = active.get(action.task.id);
      records.push(activity ? { ...activity, ...action, labels: [...action.labels, ...activity.labels] } : action);
      active.delete(action.task.id);
    }
    // Keep the full activity ledger for metrics. Present today's activity
    // on the corresponding action, once, in both the UI and the copy.
    day.priorities = records;
    day.otherActivity = records.length ? [...active.values()] : day.rows;
    day.projects = briefProjects(records.concat(day.otherActivity));
    day.labels = day.projects.map(group => projectLabels.get(group.id) || t("未归属项目"));
  }
  return { days, actions, due, projectLabels };
}

function briefProjectLabels(groups) {
  const seen = new Map();
  // Saved digests deliberately have no IDs. Their numbers only apply to
  // that snapshot. Live projections can use stable IDs without showing them.
  const ids = groups.map((group, i) => group.id ?? i);
  const names = groups.map((group, i) => {
    const label = group.unassigned || group.id === null ? t("未归属项目") : group.name || group.rows?.[0]?.task.projectName || "";
    const name = label.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ").trim() || t("项目组 {0}", [i + 1]);
    if (!seen.has(name)) seen.set(name, new Map());
    seen.get(name).set(ids[i], 0);
    return name;
  });
  const reserved = new Set(names);
  for (const [name, matches] of seen) {
    if (matches.size < 2) continue;
    let number = 0;
    for (const id of [...matches.keys()].sort()) {
      let label;
      do { label = name + " · #" + (++number); } while (reserved.has(label));
      reserved.add(label);
      matches.set(id, label);
    }
  }
  return names.map((name, i) => seen.get(name).get(ids[i]) || name);
}

function briefTaskScope(brief, task) {
  const name = brief.projectLabels.get(task.projectId);
  return taskScopeLabel(name && name !== task.projectName ? { ...task, projectName: name } : task);
}

function briefProjectStats(group, current) {
  return [t("活动 {0} 项", [group.active]), group.accepted && t("验收 {0} 项", [group.accepted]),
    group.passed && t("版本通过 {0} 个", [group.passed]), group.revise && t("退修 {0} 个", [group.revise]),
    current && group.attention && t("待处理 {0} 项", [group.attention])].filter(Boolean).join(" · ");
}

function briefProjectLines(day, current, reasons) {
  if (!day.projects?.length) return [];
  const lines = ["", t("按项目汇总")];
  const names = day.labels || briefProjectLabels(day.projects);
  day.projects.slice(0, 10).forEach((group, i) => {
    const reason = group.attention && (reasons ? reasons[group.reason] : group.rows[0].labels[0]);
    lines.push("• " + [names[i], briefProjectStats(group, current), reason].filter(Boolean).join(" · "));
  });
  const more = day.moreProjects || day.projects.length - 10;
  if (more > 0) lines.push(t("另有 {0} 组未列出", [more]));
  if (day.projectNames === false) lines.push(t("项目组编号仅在本份简报内有效。"));
  return lines;
}

function BriefProjectRow({ group, name, current, onOpen }) {
  const [expanded, setExpanded] = React.useState(false);
  const next = group.rows[0];
  return h("details", { className: "sk-brief-project", onToggle: e => setExpanded(e.currentTarget.open) },
    h("summary", null,
      h(Icon, { name: "chevron", size: 12 }), h("strong", null, name),
      h("span", null, briefProjectStats(group, current)),
      next.rank != null && h("small", null, next.labels[0])),
    expanded && h("div", { className: "sk-brief-project-tasks" }, group.rows.map(({ task, labels }) =>
      h("button", { className: "sk-brief-row", type: "button", key: task.id,
        onClick: () => onOpen(task.id), "aria-haspopup": "dialog" },
      h("span", null, task.title), h("small", null, labels.join(" · "))))));
}

function BriefProjects({ day, current, onOpen }) {
  const [all, setAll] = React.useState(false);
  if (!day.projects.length) return null;
  const names = day.labels;
  return h("section", { className: "sk-brief-projects" },
    h("h4", null, t("按项目汇总"), " · ", day.projects.length),
    (all ? day.projects : day.projects.slice(0, 5)).map((group, i) =>
      h(BriefProjectRow, { key: group.id || "unassigned", group, name: names[i], current, onOpen })),
    day.projects.length > 5 && h("button", { type: "button", className: "sk-text sk-link-text",
      "aria-expanded": all, onClick: () => setAll(value => !value) },
    all ? t("收起项目分组") : t("再看 {0} 组", [day.projects.length - 5])));
}

function briefMetrics(day) {
  return [[t("有活动的任务"), day.rows.length], [t("整项已验收"), day.accepted],
    [t("版本已通过"), day.passed], [t("版本退修"), day.revise]];
}

function dailyBriefText(brief, day) {
  const clean = value => String(value || "").replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ").trim();
  const lines = [t("每日简报") + " · " + day.day, briefMetrics(day).map(([name, n]) => name + " " + n).join(" · ")];
  lines.push(...briefProjectLines(day, day === brief.days[0]));
  const list = (title, items) => {
    if (!items.length) return;
    lines.push("", title);
    for (const { task, labels } of items.slice(0, 12)) {
      lines.push("- " + [clean(task.title), clean(briefTaskScope(brief, task)), ...labels].filter(Boolean).join(" · "));
    }
    if (items.length > 12) lines.push(t("另有 {0} 项未列出", [items.length - 12]));
  };
  list(t("今天先处理"), day.priorities);
  list(day.priorities.length ? t("其他动态") : t("当天动态"), day.otherActivity);
  return lines.join("\n");
}

function DailyBrief({ hasHiddenVersions, scheduleDraft, scheduleCache, panelActive, tasks, signals, now, onOpen, pushToast, onMemory, onVersions, onPortfolio }) {
  const [selected, setSelected] = React.useState("");
  const [expanded, setExpanded] = React.useState(false);
  const [unread, setUnread] = React.useState(scheduleCache?.current?.summary.unread || 0);
  const brief = React.useMemo(() => dailyBrief(tasks, signals, Math.max(now, Date.now())), [tasks, signals, now, activeLanguage()]);
  const [today, yesterday] = brief.days;
  const day = brief.days.find(item => item.day === selected) || today;
  const current = day === today;
  const follow = React.useMemo(() => expanded ? portfolioFollowUps(tasks) : [], [tasks, expanded]);
  const intro = tasks.length ? t("昨日 {0} 项有活动 · 今日到期 {1} · 待处理 {2}",
    [yesterday.rows.length, brief.due, brief.actions.length]) : t("当前范围还没有任务");
  const text = expanded ? dailyBriefText(brief, day) : "";
  function list(title, items) {
    if (!items.length) return null;
    return h("section", { className: "sk-brief-section" },
      h("h4", null, title, " · ", items.length),
      items.slice(0, 5).map(({ task, labels }) => h("button", {
        type: "button", className: "sk-brief-row", key: task.id, onClick: () => onOpen(task.id), "aria-haspopup": "dialog",
      }, h("span", null, task.title), h("small", null, [briefTaskScope(brief, task), ...labels].filter(Boolean).join(" · ")))),
      items.length > 5 && h("span", { className: "sub" }, t("另有 {0} 项未列出", [items.length - 5])));
  }
  return h("details", { className: "sk-brief", onToggle: e => {
    if (e.target === e.currentTarget) setExpanded(e.currentTarget.open);
  } },
    h("summary", null, h(Icon, { name: "chevron", size: 13 }),
      h("strong", null, t("每日简报")), h("span", null, intro,
        unread > 0 && h("b", { className: "sk-brief-unread" }, t("{0} 份定时简报未读", [unread])))),
    h("div", { className: "sk-brief-body" },
      h(BriefSchedule, { scheduleDraft, scheduleCache, panelActive, expanded, pushToast, onUnread: setUnread }),
      expanded && h(React.Fragment, null,
        h("div", { className: "sk-brief-bar" },
          h("select", { className: "sk-select", value: day.day, "aria-label": t("简报日期"),
            onChange: event => setSelected(event.target.value === today.day ? "" : event.target.value) },
            brief.days.map((item, i) => h("option", { value: item.day, key: item.day },
              (i === 0 ? t("今天") + " · " : i === 1 ? t("昨天") + " · " : "") + item.day))),
          current && onPortfolio && h("button", { className: "sk-text sk-link-text sk-portfolio-open",
            type: "button", "aria-haspopup": "dialog", onClick: onPortfolio }, t("跨项目复盘")),
          current && onVersions && (hasHiddenVersions || brief.actions.some(row => row.versionAction)) &&
            h("button", { className: "sk-text sk-link-text", type: "button", "aria-haspopup": "dialog", onClick: onVersions }, t("查看待处理版本")),
          onMemory && h("button", { className: "sk-text sk-link-text", type: "button", onClick: onMemory,
            "aria-haspopup": "dialog" }, t("项目记忆"))),
        h("dl", { className: "sk-brief-stats" }, briefMetrics(day).map(([name, n]) =>
          h("div", { key: name }, h("dt", null, name), h("dd", null, n)))),
        current && follow.length > 0 && h(PortfolioTracker, { follow, onOpen }),
        h(BriefProjects, { day, current, onOpen, key: "groups-" + day.day }),
        h("div", { className: "sk-brief-lists" }, list(t("今天先处理"), day.priorities),
          list(day.priorities.length ? t("其他动态") : t("当天动态"), day.otherActivity)),
        !day.rows.length && h("p", { className: "sub" }, t("当前范围没有这一天的活动记录。")),
        h("p", { className: "sub" }, t("按当前筛选和保留的记录自动汇总近七天。整项验收只计仍有效的记录。")),
        (day.rows.length > 0 || (current && brief.actions.length > 0)) && h("details", { className: "sk-brief-copy", key: day.day },
          h("summary", null, t("预览并复制简报")),
          h("pre", null, text),
          h("button", { type: "button", className: "sk-btn", onClick: () => copyWithToast(text, t("每日简报"), pushToast) }, t("复制简报"))))));
}

function scheduledBriefText(row, zone) {
  const labels = {
    reply: t("等你回应"), revise: t("交付物需修改"), overdue: t("已逾期"), blocked: t("问题与阻碍"),
    review: t("待核对的结果"), due: t("今天到期"), followup: t("跟进提醒"), priority: t("优先处理"), activity: t("有活动"),
  };
  const lines = [t("每日简报") + " · " + row.day + " · " + t("全看板"),
    t("有活动 {0} 项 · 整项验收 {1} 项", [row.active, row.accepted]),
    t("版本通过 {0} 个 · 退修 {1} 个", [row.passed, row.revise])];
  if (row.due !== null) {
    lines.push(t("当天到期 {0} 项 · 逾期 {1} 项 · 受阻 {2} 项 · 待核对 {3} 项",
      [row.due, row.overdue, row.blocked, row.review]));
    if (row.followUps) lines.push(t("跟进提醒 {0} 项", [row.followUps]));
  } else lines.push(t("依据保留的活动记录补生成，无法还原当天的待办状态。"));
  lines.push(...briefProjectLines(row, row.due !== null, labels));
  if (row.items.length) lines.push("", ...row.items.map(item => "• " + labels[item.reason] + " · " + item.title));
  lines.push("", (row.late ? t("补生成") : t("生成于")) + " · " + boardTime(row.at, zone));
  return lines.join("\n");
}

function briefScheduleSummary(settings) {
  const time = settings.time || t("未设置时间");
  const content = !settings.includeTitles ? t("不含标题和项目名称")
    : settings.includeProjectNames ? t("含标题和项目名称") : t("仅含任务标题");
  return [settings.enabled ? t("每天 {0}", [time]) : t("未启用") + " · " + time, content].join(" · ");
}

function BriefSchedule({ scheduleDraft, scheduleCache, panelActive = true, expanded, pushToast, onUnread }) {
  const [disclosed, setOpen] = React.useState(false);
  const open = expanded && disclosed;
  // An open nested <details> stays open in the DOM when its parent folds.
  // Only request history while the user can see it. Keep the shared summary.
  const [saved, setSaved] = React.useState(scheduleCache?.current?.summary || null);
  const [draft, edit] = React.useState(scheduleDraft?.current || null);
  const setDraft = value => {
    if (scheduleDraft) scheduleDraft.current = value;
    edit(value);
  };
  const [selected, setSelected] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [clear, setClear] = React.useState(false);
  const [error, setError] = React.useState("");
  const pending = React.useRef(null);
  const paused = React.useRef(!panelActive);
  const controls = React.useRef(null);
  const keepDraft = keep => {
    setDraft(keep ? { ...draft, revision: saved.revision } : null);
    // The choice disappears. Return keyboard users to the next relevant control.
    requestAnimationFrame(() => controls.current?.querySelector(keep ? "button.primary:enabled" : "input")?.focus());
  };
  const saveResult = data => {
    // The board instance shares only non-content metadata across view changes.
    const { history, ...summary } = data;
    if (scheduleCache) scheduleCache.current = { minute: Math.floor(Date.now() / 60000), summary };
    setSaved(data);
    onUnread(data.unread);
    setError("");
  };
  const load = async (op, withHistory = open) => {
    if (pending.current?.writing || (op === "set" && (error || conflict || !draft))) return;
    pending.current?.abort();
    const run = new AbortController();
    run.writing = !!op;
    pending.current = run;
    if (op || error) setBusy(true);
    const timeout = setTimeout(() => run.abort(), 12000);
    try {
      const body = op === "set" ? { op, expectedRevision: draft.revision, enabled: draft.enabled,
        time: draft.time, includeTitles: draft.includeTitles,
        includeProjectNames: !!(draft.includeTitles && draft.includeProjectNames) } : op ? { op, expectedRevision: saved.revision } : null;
      const { data } = await apiRequest("/brief-schedule" + (op || withHistory ? "" : "?summary=1"), {
        signal: run.signal, ...(body ? { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body) } : {}),
      });
      if (pending.current !== run) return;
      if (!data?.revision || ((op || withHistory) && !Array.isArray(data.history))) throw new Error();
      saveResult(data);
      if (op) {
        setDraft(null);
        setClear(false);
        if (op !== "seen") setSelected("");
        pushToast(op === "clear" ? t("简报历史已清除") : op === "seen" ? t("已全部标为已读") :
          data.enabled ? t("已保存定时设置") : t("定时简报已停用"), "info");
      }
    } catch (cause) {
      if (pending.current !== run) return;
      if (op === "set" && cause.status === 409 && cause.code === "revision-conflict") {
        // Only refresh. Never repeat the write or advance the draft's revision here.
        pending.current = null;
        return load(null, true);
      }
      setError(op === "set" ? t("无法确认保存结果，请重新读取。") :
        !op && draft ? t("未读到最新设置，已保留你的修改。") :
        cause.status === 409 ? t("简报在其他窗口有更新，重新载入后再操作。") :
        t("无法确认定时简报状态，请重新载入。"));
    } finally {
      clearTimeout(timeout);
      if (pending.current === run) {
        pending.current = null;
        setBusy(false);
      }
    }
  };
  React.useEffect(() => () => {
    pending.current?.abort();
    pending.current = null;
  }, []);
  // Use the board clock, including when another window enabled the schedule.
  // Reopening Today in the same minute reuses the summary, not a title list.
  const minute = Math.floor(Date.now() / 60000);
  React.useEffect(() => {
    if (!panelActive) {
      paused.current = true;
      if (pending.current && !pending.current.writing) {
        pending.current.abort();
        pending.current = null;
        setBusy(false);
      }
      return;
    }
    const resume = paused.current;
    paused.current = false;
    if (!open && clear) setClear(false);
    if ((open && clear) || draft || error) return;
    const cache = scheduleCache?.current;
    if (!resume && !open && cache?.minute === minute) {
      if (pending.current && !pending.current.writing) {
        pending.current.abort();
        pending.current = null;
      }
      setSaved(cache.summary);
      return;
    }
    void load(null, open);
  }, [open, minute, panelActive]);
  const form = draft || saved;
  // Keep both versions visible after a read conflict. Retrying a read must
  // never discard the unsaved time, nor give it permission to overwrite.
  const conflict = draft && saved && draft.revision !== saved.revision;
  const issue = React.useRef(null);
  React.useLayoutEffect(() => {
    if (open && panelActive && !busy && draft && (error || conflict)) issue.current?.focus();
  }, [open, panelActive, busy, error, !!conflict]);
  const update = patch => {
    setDraft({ revision: form.revision, enabled: form.enabled, time: form.time, includeTitles: form.includeTitles,
      includeProjectNames: form.includeProjectNames, ...patch });
    setClear(false);
  };
  const row = saved?.history?.find(item => item.day === selected) || saved?.history?.[0];
  const text = row && scheduledBriefText(row, saved.clock?.zone);
  const action = (label, handler, disabled = false, kind = "") => h("button", { type: "button",
    className: "sk-btn " + kind, disabled: busy || disabled, onClick: handler }, label);
  return h("details", { className: "sk-brief-schedule", onToggle: e => {
    setOpen(e.currentTarget.open);
    if (!e.currentTarget.open) setClear(false);
  } },
    h("summary", null, h(Icon, { name: "chevron", size: 12 }), h("strong", null, t("定时简报")),
      h("span", null, t("全看板")),
      draft ? h("span", null, t("有未保存的设置")) : saved && h("span", null, saved.enabled ? t("每天 {0}", [saved.time]) : t("未启用"))),
    open && h("div", { className: "sk-schedule-body" },
      h("p", { className: "sub" }, t("按看板服务所在设备的时间汇总全看板未归档任务，不受筛选影响。服务运行时每天生成一份，重启后最多补近 14 天。")),
      saved && h("p", { className: "sub" }, scheduleTimeLabel(draft ? { zone: saved.clock?.zone } : saved.clock)),
      error && h("div", { className: "sk-brief-bar", role: "alert", ref: issue, tabIndex: -1 }, error,
        action(draft ? t("重新读取") : t("重新载入"), () => { setClear(false); void load(null, true); })),
      !error && conflict && h("div", { className: "sk-schedule-body sk-schedule-conflict", role: "alert", ref: issue, tabIndex: -1 },
        h("strong", null, t("简报设置已更新，请核对")),
        h("div", null, h("b", null, t("已保存")), " · ", briefScheduleSummary(saved)),
        h("div", null, h("b", null, t("我的草稿")), " · ", briefScheduleSummary(draft)),
        h("div", { className: "sk-brief-bar" },
          action(t("采用已保存设置"), () => keepDraft(false)),
          action(t("保留我的修改"), () => keepDraft(true))),
        h("span", { className: "sub" }, t("保留修改后，还需点“保存定时设置”。"))),
      saved?.delayed && h("p", { role: "status" }, t("本次生成暂未完成，服务将自动重试。")),
      form && h("div", { className: "sk-schedule-controls", ref: controls },
        h("label", null, h("input", { type: "checkbox", checked: form.enabled, disabled: busy,
          onChange: e => update({ enabled: e.target.checked }) }), t("每天自动生成")),
        h("input", { type: "time", className: "sk-input", "aria-label": t("生成时间"), value: form.time,
          disabled: busy || !form.enabled, onChange: e => update({ time: e.target.value }) }),
        h("label", null, h("input", { type: "checkbox", checked: form.includeTitles, disabled: busy || !form.enabled,
          onChange: e => update({ includeTitles: e.target.checked, includeProjectNames: false }) }), t("包含任务标题")),
        form.includeTitles && h("label", null, h("input", { type: "checkbox", checked: !!form.includeProjectNames,
          disabled: busy || !form.enabled, onChange: e => update({ includeProjectNames: e.target.checked }) }), t("包含项目名称")),
        action(t("保存定时设置"), () => load("set"), !draft || !form.time || !!error || conflict, "primary"),
        draft && !error && !conflict && action(t("放弃定时设置修改"), () => { setDraft(null); void load(null, true); })),
      form && h("p", { className: "sub" }, t("看板服务保留最近 14 份，不随备份导出。勾选标题后每份最多保留 5 项，停用或取消勾选不删除已有标题。")),
      form && h("p", { className: "sub" }, t("最多列出 10 个有活动或待处理的分组。勾选任务标题后可另选项目名称，取消勾选不清除历史。")),
      draft?.enabled && h("p", { className: "sub" }, t("若今天已到生成时间，保存后立即补一份。当天已生成则从明天生效。")),
      !row && saved?.history && h("p", { className: "sub" }, t("暂无已保存的简报。")),
      row && h(React.Fragment, null,
        h("div", { className: "sk-brief-bar" },
          h("select", { className: "sk-select", "aria-label": t("简报历史"), value: row.day, disabled: busy,
            onChange: e => setSelected(e.target.value) },
          saved.history.map((item, i) => h("option", { key: item.day, value: item.day },
            item.day + (i < saved.unread ? " · " + t("未读") : "") + (item.late ? " · " + t("补生成") : "")))),
          saved.unread > 0 && action(t("全部标为已读"), () => load("seen"), !!draft || !!error)),
        h("pre", { className: "sk-scheduled-report" }, text),
        h("div", { className: "sk-brief-bar" },
          action(t("复制这份简报"), () => copyWithToast(text, t("每日简报"), pushToast)),
          !clear && action(t("清除简报历史"), () => setClear(true), !!draft || !!error, "ghost")),
        clear && h("div", { className: "sk-brief-bar", role: "alert" },
          h("span", null, t("清除全部 {0} 份本机简报？此操作无法撤销，不影响后续定时。", [saved.history.length])),
          action(t("取消"), () => setClear(false)), action(t("确认清除历史"), () => load("clear"), !!error, "danger")))));
}
