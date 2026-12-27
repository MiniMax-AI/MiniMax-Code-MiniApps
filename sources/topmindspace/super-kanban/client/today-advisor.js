// Deferring a suggestion is local to this board and browser day. Keep a
// bounded list of card identities, not titles, project names or model text.
const TODAY_LATER_LIMIT = 128;
function readTodayLater(raw, today) {
  const entries = new Map();
  if (!raw || raw.length > 131072) return entries;
  let data;
  try { data = JSON.parse(raw); } catch { return entries; }
  if (data?.day !== today || !Array.isArray(data.items) || data.items.length > TODAY_LATER_LIMIT) return entries;
  for (const item of data.items) {
    if (!item || typeof item.id !== "string" || !item.id || item.createdAt === undefined ||
        !Number.isFinite(item.at) || !["unblock", "followup", "review", "important", "quiet", "doing"].includes(item.lane)) continue;
    entries.set(item.id, { ...taskChoice(item), at: item.at, lane: item.lane,
      priority: PRIORITY_ORDER.includes(item.priority) ? item.priority : undefined });
  }
  return entries;
}

// Direct the user to the check that is needed, even when the reason the
// task ranks highly is its deadline. Opening a recommendation never sends.
function todaySuggestionAction(task, signal, tools, today) {
  if (signal && attentionSection(signal) === "reply") return { label: t("核对会话请求") };
  if (signal?.kind === "dependency") return { label: t("检查任务依赖") };
  if (signal?.kind === "issue") return { label: t("查看问题"), section: "issues" };
  if (signal && attentionSection(signal) === "unblock") return { label: t("先查明受阻原因") };
  if (!tools?.length && signal?.versions?.length) {
    const version = signal.versions.find(item => item.state === "revise") || signal.versions[0];
    return { label: deliveryActionLabel(version), section: "versions" };
  }
  if (boundedTodoProgress(task)?.historical) return { label: t("核对任务进展") };
  const remaining = unfinishedSubtasks(task);
  if (remaining) return { label: t("查看剩余 {0} 项子任务", [remaining]), section: "remaining" };
  if (signal?.kind === "review" || signal?.kind === "acceptance") {
    const action = !tools?.length && projectTaskAction(task, signal);
    return action?.section ? action : { label: t("核对结果") };
  }
  if (taskFollowUpDue(task, today)) return { label: t("核对进展，更新跟进日期") };
  return { label: task.nextSteps?.length && continuationWork(task).suggestions.length ? t("查看下一步") : t("核对任务进展") };
}

function todayCriticalIssue(task, signal) {
  return task.writeOverlap || signal?.kind === "failed" || task.issues?.some(issue => issue.severity === "high");
}

function todaySuggestionReason({ lane, task, signal }, today) {
  switch (lane) {
    case "reply": return t("等你回应");
    case "overdue": return t("已逾期");
    case "priority": return task.pinned ? t("已置顶") : priorityOption(task.priority);
    case "today": return t("今天到期");
    case "revise": return t("交付物需修改");
    case "critical":
    case "unblock": return signal?.label || t("问题与阻碍");
    case "followup": return task.followUpDate < today ? t("原定 {0} 跟进", [task.followUpDate]) : t("跟进提醒");
    case "review": return signal?.label || t("待核对的结果");
    case "important": return priorityOption(task.priority);
    case "quiet": return t("久未更新");
    case "doing": return t("进行中");
  }
}

// Keep the same candidates for local suggestions and optional ranking.
// Never borrow a card from a collapsed group, hidden tag or future preview.
function todaySuggestions(groups, today, now, signals, tools, deferred, limit) {
  const urgent = { reply: [], overdue: [], priority: [], today: [], revise: [], critical: [] };
  const lanes = { ...urgent, unblock: [], followup: [], review: [], important: [], quiet: [], doing: [] };
  const later = [];
  for (const { key, items } of groups) {
    for (const task of items) {
      if (task.archived || task.status === "done" ||
          (key !== "reply" && (taskRunningLabel(task) || hasPendingSessionTurn(task)))) continue;
      const signal = signals.get(task.id);
      const due = deadlineKind(task, today);
      const revise = signal?.versions?.some(v => v.state === "revise" && versionMatchesTools(v, tools));
      const lane = key === "reply" ? "reply" : due === "overdue" ? "overdue" :
        task.priority === "P0" || task.pinned ? "priority" : due === "today" ? "today" :
        revise ? "revise" : todayCriticalIssue(task, signal) ? "critical" : key === "unblock" ? "unblock" :
        taskFollowUpDue(task, today) ? "followup" : key === "review" ? "review" :
        task.priority === "P1" ? "important" : signal?.kind === "quiet" ? "quiet" : key === "doing" ? "doing" : null;
      if (!lane) continue;
      const protectedItem = Object.hasOwn(urgent, lane);
      if (!protectedItem) {
        if (reviewDate(task.followUpDate) > today) continue;
        const saved = deferred.get(task.id);
        if (sameTaskChoice(saved, task) && saved.lane === lane && (!saved.priority || saved.priority === task.priority) &&
            saved.at === taskActivityAt(task, now)) {
          later.push(task.id);
          continue;
        }
      }
      lanes[lane].push({ task, signal, lane, urgent: protectedItem });
    }
  }
  const candidates = [], projects = new Set();
  for (const lane of Object.values(lanes)) {
    while (lane.length && candidates.length < limit) {
      // For routine work tied on priority, surface a different project
      // before repeating the same one. Preserve all urgent ordering.
      const first = lane[0];
      const index = first.urgent ? 0 : lane.findIndex(({ task }) =>
        task.priority === first.task.priority && task.followUpDate === first.task.followUpDate &&
        !projects.has(task.projectId || ""));
      const [entry] = lane.splice(Math.max(0, index), 1);
      const { task, signal } = entry;
      projects.add(task.projectId || "");
      candidates.push({ ...entry, why: todaySuggestionReason(entry, today),
        action: todaySuggestionAction(task, signal, tools, today) });
    }
  }
  return { candidates, later };
}

// Assign short labels locally. No title, project, host ID, issue, activity
// text, free-form reason or AI output is ever inserted into this request.
function dailyRankRequest(items, today, signals, tools) {
  const lines = [
    t("只做排序，不调用工具，不执行任务。根据匿名任务的期限、状态和待处理事项，挑选今天最值得优先处理的 1 至 3 项。"),
    t("每行只写一个给出的任务编号、空格和一句简短理由。不要写其他文字，不推测任务内容。"),
    t("今天是 {0}", [today]),
  ];
  const priorities = [];
  for (const { task } of items.slice(0, 12)) {
    const signal = signals.get(task.id);
    const section = signal && attentionSection(signal);
    const factors = [
      (task.pendingSessions?.length || section === "reply") && t("等你回应"),
      task.pinned && t("已置顶"),
      ["P0", "P1", "P2", "P3"].includes(task.priority) && task.priority,
      reviewDate(task.dueDate),
      taskFollowUpDue(task, today) && t("跟进提醒"),
      signal?.kind === "quiet" && t("久未更新"),
      STATUS_META[statusOf(task)].label,
      signal?.kind === "dependency" && t("等待依赖"),
      section === "unblock" && signal.kind !== "dependency" && t("问题与阻碍"),
      (signal?.kind === "acceptance" || signal?.kind === "review") && t("待核对的结果"),
      signal?.versions?.some(v => v.state === "revise" && versionMatchesTools(v, tools)) && t("交付物需修改"),
      taskRunningLabel(task) && t("运行中"),
    ].filter(Boolean);
    const label = "T" + (priorities.length + 1);
    lines.push(label + " · " + factors.join(" · "));
    priorities.push({ label, factors, title: task.title, id: task.id, project: task.projectDisplayName || task.projectName });
  }
  return { priorities, input: lines.join("\n") };
}

// A reason (or a portfolio action) needs words beyond the supplied facts.
// Compare normalized copies only. Preserve the original wording for review.
function hasModelRationale(text, factors = [], project) {
  if (/[\p{Cc}\p{Cf}]/u.test(text)) return false;
  const value = text.normalize("NFKC").toLowerCase();
  if (/(?:^|[^a-z0-9])t\d+(?![a-z0-9])|(?:https?|file|javascript):|www\.|^(?:n\/a|none|null|无|暂无)[。.!]?$/i.test(value)) return false;
  const labels = value.match(/(?:^|[^a-z0-9])p\d+(?![a-z0-9])/g) || [];
  if (project && labels.some(label => !label.endsWith(project.toLowerCase()))) return false;
  const words = s => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  let rest = " " + words(value.replace(/\bp\d+\b/g, " ")) + " ";
  for (const fact of factors.map(words).filter(Boolean).sort((a, b) => b.length - a.length)) {
    rest = rest.replaceAll(" " + fact + " ", " ");
  }
  return /\p{L}/u.test(rest);
}

// The answer may rank known choices. An ambiguous response never becomes
// a partial selection. Explanations remain plain text in this dialog only.
function dailyRankChoices(text, priorities) {
  if (typeof text !== "string" || text.length > 2000) return [];
  const lines = text.trim().split(/\r?\n/).filter(line => line.trim());
  if (lines.length > 3) return [];
  const choices = [];
  for (const line of lines) {
    const match = /^(?:[-*•]\s+|\d[.)、]\s*)?(?:\*\*)?(T[1-9]\d?)(?:\*\*)?[\s:：|·\-—、]+(\S.*)$/u.exec(line.trim());
    if (!match || match[2].length > 240) return [];
    const row = priorities.find(item => item.label === match[1]);
    if (!row || choices.some(entry => entry.id === row.id)) return [];
    // An echoed input row supplies no rationale, even with a valid ID.
    // Reject the whole ranking instead of silently adopting a partial order.
    const reason = match[2].trim();
    if (!hasModelRationale(reason, row.factors)) return [];
    choices.push({ ...row, reason });
  }
  return choices;
}

function TodayRankModal({ snapshot, route, host, active, onClose }) {
  const { input, priorities, guard } = snapshot;
  const panel = React.useRef(null), request = React.useRef(null), retired = React.useRef(false);
  const submitted = React.useRef(false);
  const [phase, setPhase] = React.useState("preview");
  const [choices, setChoices] = React.useState([]);
  const [stale, setStale] = React.useState(false);
  const receiver = !host.standalone && route?.ok ? chatRouteSnapshot(route) : null;
  const [target] = React.useState(receiver);
  const enabled = active && (host.standalone ? !!host.reviewProject : sameChatRoute(target, receiver));
  const invalidate = () => {
    if (retired.current) return;
    retired.current = true;
    request.current?.abort();
    setStale(true);
  };
  const current = () => {
    if (!retired.current && enabled && guard.current()) return true;
    invalidate();
    return false;
  };
  React.useLayoutEffect(() => {
    if (current()) return guard.watch(current);
  }, [guard, enabled]);
  React.useLayoutEffect(() => () => request.current?.abort(), []);
  const obsolete = stale || !enabled;
  const busy = phase === "sending";
  const close = () => {
    if (request.current && !obsolete) { request.current.abort(); return; }
    retired.current = true;
    onClose();
  };
  useDialogFocus(panel, close);
  useBodyScrollLock(panel);
  React.useLayoutEffect(() => {
    const body = panel.current?.querySelector(".sk-modal-body");
    if (body && phase !== "preview") { body.scrollTop = 0; body.focus({ preventScroll: true }); }
  }, [phase, stale]);
  const submit = async () => {
    if (phase !== "preview" || submitted.current || !current()) return;
    submitted.current = true;
    const run = request.current = new AbortController();
    setPhase("sending");
    try {
      const text = await inboxRequest(signal => runProjectReview(host, target, input, signal), run.signal, 90000);
      run.signal.throwIfAborted();
      if (!current()) return;
      const matches = dailyRankChoices(text, priorities);
      setChoices(matches);
      setPhase(matches.length ? "result" : "unmatched");
    } catch (error) {
      if (!retired.current) setPhase(modelFailurePhase(error));
    } finally { request.current = null; }
  };
  const title = t("AI 帮我排序");
  return h("div", { className: "sk-modal-mask", "data-window-drag-exclude": "" },
    h("section", { className: "sk-modal sk-retro sk-today-rank", role: "dialog", "aria-label": title, "aria-modal": "true", ref: panel },
      h("h3", null, title),
      h("div", { className: "sk-modal-body", tabIndex: -1 },
        obsolete ? h("p", { role: "alert" }, t("任务、日期或接收模型有变化，请重新打开排序。")) :
        phase === "preview" ? h(React.Fragment, null,
          h("strong", null, t("从当前 {0} 项候选中选出最多三项，只给建议。", [priorities.length])),
          h("p", { className: "sub" }, t("只发送编号、日期和排序因素。任务标题和项目名留在本机。")),
          h("details", { className: "sk-retro-index" },
            h("summary", null, t("任务编号对照 · 仅本机（{0}/{1}）", [priorities.length, priorities.length])),
            h("ul", { className: "sk-retro-key" }, priorities.map(item => h("li", { key: item.label },
              h("span", null, item.label), h("strong", null, item.title), h("span", null, item.project),
              h("span", { className: "sk-rank-facts" }, item.factors.join(" · ")))))),
          h(ProjectModelNotice, { host, receiver: target }),
          h("details", { className: "sk-rank-input" },
            h("summary", null, t("查看将发送的完整内容")), h("pre", { className: "sk-retro-prompt" }, input))) :
        busy ? h("p", { role: "status" }, t("正在排序，可停止请求。")) :
        phase === "result" ? h(React.Fragment, null,
          h("strong", null, t("AI 建议 · 请核对")),
          h("ol", { className: "sk-rank-choices" }, choices.map(item => h("li", { key: item.label },
            h("strong", null, item.title), item.project && h("small", null, item.project), h("p", null, item.reason)))),
          h("p", { className: "sub" }, t("只调整今日重点，不改任务，也不发送计划。"))) :
        h("p", { role: "alert" }, phase === "unmatched" ? t("无法核对 AI 的编号或理由，已保留本机建议。") :
          modelFailureNotice(phase, "rank") || t("未收到完整排序，可能已计费。可继续用本机建议。"))),
      h("div", { className: "sk-modal-foot" },
        h("button", { type: "button", className: "sk-btn", onClick: close }, busy && !obsolete ? t("停止") : t("关闭")),
        !obsolete && phase === "preview" && h("button", { type: "button", className: "sk-btn primary", onClick: submit },
          t("确认发送并排序")),
        !obsolete && phase === "result" && h("button", { type: "button", className: "sk-btn primary",
          onClick: () => { if (current() && snapshot.adopt(choices.map(item => item.id))) close(); } },
          t("设为今日重点")))));
}
