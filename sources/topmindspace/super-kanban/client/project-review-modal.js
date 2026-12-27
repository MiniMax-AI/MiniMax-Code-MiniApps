// Empty-state example goes through the same projection and transport, with
// no user data or board mutations. Keep dates stable for the whole local day.
function sampleProjectReview() {
  const now = Date.now(), date = new Date(now);
  date.setDate(date.getDate() - 1);
  const tasks = [
    { title: t("核对样稿尺寸"), status: "blocked", priority: "P1", dueDate: localDateKey(date) },
    { title: t("复核导出文件"), status: "in_progress", attention: "acceptance", reportedFiles: ["example.pdf"] },
    { title: t("整理设计要求"), status: "done" },
  ].map((item, index) => ({ ...item, id: "sample-" + index, projectId: "sample", lastActivityAt: date.getTime() }));
  return { ...projectReviewSnapshot({ scope: "project:sample", tasks, now }), sample: true };
}

async function runProjectReview(host, route, input, signal) {
  if (host.standalone) return host.reviewProject(input, signal);
  let text = "";
  // No attached task, conversation reference or quick-chat history.
  await readChatReply({ input, mode: "ask", expectedRoute: route, signal, onEvent(event) {
    if (event.type === "delta") text += event.text;
    if (text.length > 12000) throw new Error();
  } });
  return text;
}

// The adapter alone can confirm that a request never reached a turn.
// Local cancellation or a failed tool approval cannot establish that.
function modelFailurePhase(error) {
  // A typed DSH failure describes what to fix, not whether the turn ran.
  if (error?.code === "DSH_MODEL_FAILURE" && chatFailureAdvice(error.failureKind)) return "dsh-" + error.failureKind;
  if (error?.code !== "AGENT_NOT_STARTED") return "unknown";
  switch (error.reason) {
    case "PERMISSION_DENIED": return "denied";
    case "APPROVAL_REQUIRED": return "approval";
    case "CANCELLED": return "withdrawn";
    case "BUSY": return "busy";
    default: return "unavailable";
  }
}

function modelFailureNotice(phase, action) {
  if (phase.startsWith("dsh-")) {
    const advice = chatFailureAdvice(phase.slice(4));
    if (!advice) return null;
    if (action === "review") return t("{0} 请求可能已计费。可复制本机复盘提纲。", [advice]);
    if (action === "rank") return t("{0} 请求可能已计费。可继续用本机建议。", [advice]);
    return t("{0} 请求可能已计费。已保留原稿。", [advice]);
  }
  switch (phase) {
    case "denied": return t("未允许使用智能体，未发送给模型。可在轻应用详情中更改权限。");
    case "approval": return t("暂时无法确认授权，未发送给模型。请保持轻应用打开后再试。");
    case "withdrawn": return t("已取消，未发送给模型。");
    case "busy": return t("智能体正忙，未发送给模型。请稍后再试。");
    case "unavailable": return t("当前无法使用智能体，未发送给模型。请检查轻应用和客户端版本。");
    default: return null;
  }
}

// Reject a copied prompt or a runaway loop of identical headings/items.
// Do not retry paid requests. Local metrics and actions remain available.
function reviewEcho(text, input) {
  const lines = value => value.split(/\r?\n/).map(line => line.trim().replace(/\s+/g, " ")).filter(Boolean);
  const sent = new Set(lines(input));
  let last = "", repeats = 0, original = false;
  for (const line of lines(text)) {
    if (!sent.has(line)) original = true;
    repeats = line === last ? repeats + 1 : 1;
    if (repeats >= 4) return true;
    last = line;
  }
  return !original;
}

function ProjectModelNotice({ host, receiver, custom, planning }) {
  return h(React.Fragment, null,
    h("strong", null, t("即将发送给 {0}", [host.standalone ? "MiniMax" : modelLabel(receiver.provider, receiver.model)])),
    !host.standalone && isThirdPartyProvider(receiver.provider) &&
      h("small", null, t("第三方服务") + " · " + receiver.provider + " / " + receiver.model),
    h("p", { className: "sub" }, planning && custom ?
      t("可能消耗额度。只发送下方目标和勾选的背景。请核对记忆原文、任务标题和状态，不附加会话。") : planning ?
      t("可能消耗额度。只发送下面的文字。项目名称、现有任务和记忆不会自动附上。") : custom ?
      t("可能消耗额度。下方资料包含你选择的记忆文字，请核对后再发送。") :
      t("可能消耗额度。插件仅提交下方资料，不附带标题对照、路径、备注或聊天记录。")),
    host.standalone && h("p", { className: "sub" }, t("智能体可能使用工具和工作区权限。“本次允许”在轻应用本次运行期间有效。")));
}

function ProjectReviewMemories({ project, snapshot, tasks, picked, onPick }) {
  const kinds = projectMemoryKinds();
  const locale = displayLocale(), today = localDateKey(Date.now());
  const matches = React.useMemo(() => projectMemoryRecommendations(project, tasks, snapshot.priorities, today),
    [project, tasks, snapshot, locale, today]);
  const reasons = new Map(matches.map(({ row, reason }) => [row.id, reason]));
  const ordered = [...matches.map(item => item.row), ...project.memories.filter(row => !reasons.has(row.id) &&
    projectMemoryStatus(row, project.id, tasks, today) === "active")];
  const excluded = project.memories.length - ordered.length;
  const selected = picked?.items || [];
  return h("details", { className: "sk-retro-memories" },
    h("summary", null, t("引用项目记忆（已选 {0}）", [selected.length]),
      matches.length > 0 && h("span", { className: "sk-memory-count" }, t("推荐 {0} 条", [matches.length]))),
    h("p", { className: "sub" }, t("仅勾选的文字会加入提纲与发送预览，确认前不发送。")),
    excluded > 0 && h("p", { className: "sub" }, t("已排除 {0} 条不可引用的记忆，可在项目记忆中核对。", [excluded])),
    ordered.map(row => {
      const checked = selected.some(item => item.id === row.id);
      const items = checked ? selected.filter(item => item.id !== row.id) : [...selected, { ...row }];
      const next = items.length ? { id: project.id, revision: project.updatedAt, items } : null;
      const unsafe = !safeMemoryText(row.text);
      const tooLong = !checked && !unsafe && !projectReviewInput(snapshot, project, next, tasks);
      return h("label", { key: row.id },
        h("input", { type: "checkbox", disabled: unsafe || tooLong, checked, onChange: () => onPick(next) }),
        h("span", null, reasons.has(row.id) && h("small", { className: "sk-memory-reason" }, reasons.get(row.id)),
          h("strong", null, kinds[row.kind]), " · ", row.text,
          unsafe || tooLong ? h("small", { className: "sub" }, unsafe ? t("仅限本机") : t("超出复盘字数限制")) : null));
    }));
}

function ProjectReviewModal({ snapshot, current, project, tasks = [], route, host, pushToast, onOpen, onClose, onPlan, board, refresh }) {
  const title = snapshot.portfolio ? t("跨项目复盘") : t("项目复盘");
  const panel = React.useRef(null), request = React.useRef(null), invalid = React.useRef(false);
  const boardId = React.useRef(board?.storage?.boardId).current;
  const [phase, setPhase] = React.useState("local");
  const [answer, setAnswer] = React.useState("");
  const [target, setTarget] = React.useState(null);
  const [picked, setPicked] = React.useState(null);
  const [approved, setApproved] = React.useState(null);
  const [editing, setEditing] = React.useState(null);
  const [createdAction, setCreatedAction] = React.useState(null);
  const [expired, setExpired] = React.useState(false);
  const savedAction = createdAction && board?.tasks?.find(task => task.id === createdAction.id);
  const actionLock = React.useRef(false);
  const canDraft = board?.capabilities?.portfolioActions && board.capabilities.taskCreateReceipts &&
    board.storage?.writable !== false;
  const input = projectReviewInput(snapshot, project, picked, tasks);
  const receiver = !host.standalone && route?.ok ? chatRouteSnapshot(route) : null;
  const enabled = host.standalone ? !!host.reviewProject : !!receiver;
  const consent = phase === "confirm", busy = phase === "sending";
  const stale = expired || invalid.current || !input || current?.version !== snapshot.version ||
    (!snapshot.sample && boardId !== board?.storage?.boardId) ||
    ((consent || busy) && approved !== input) ||
    ((consent || busy) && !host.standalone && !sameChatRoute(target, receiver));
  // A suspended webview can deliver a model reply before its midnight
  // timer or next board poll. Recheck the day at every handoff as well.
  const valid = () => {
    if (stale || invalid.current) return false;
    if (localDateKey(Date.now()) === snapshot.today) return true;
    invalid.current = true;
    request.current?.abort();
    setExpired(true);
    return false;
  };
  React.useLayoutEffect(() => {
    if (!valid()) return;
    const midnight = new Date(Date.now());
    midnight.setHours(24, 0, 0, 0);
    const timer = setTimeout(valid, Math.max(1, midnight.getTime() - Date.now() + 1));
    return () => clearTimeout(timer);
  }, [snapshot.today, stale]);
  const close = () => {
    if (actionLock.current) return;
    if (editing) { setEditing(null); return; }
    if (stale) { onClose(); return; }
    if (busy) { request.current?.abort(); return; }
    if (consent) { setPhase("local"); return; }
    onClose();
  };
  useDialogFocus(panel, close);
  useBodyScrollLock(panel);
  React.useLayoutEffect(() => {
    if (stale) { invalid.current = true; request.current?.abort(); }
  }, [stale]);
  React.useEffect(() => () => request.current?.abort(), []);
  React.useLayoutEffect(() => {
    const body = panel.current?.querySelector(".sk-modal-body");
    if (body) {
      body.scrollTop = 0;
      if (!panel.current.contains(body.ownerDocument.activeElement) && phase !== "local") body.focus({ preventScroll: true });
    }
  }, [phase, editing, stale]);
  const verifySelection = async signal => {
    if (!picked) return;
    const board = await inboxRequest(child => apiRequest("/state?maintenance=summary", { signal: child }), signal, 10000);
    const live = board.projects.find(item => item.id === picked.id);
    if (!boardId || board.storage?.boardId !== boardId || projectReviewInput(snapshot, live, picked, board.tasks) !== input)
      throw new Error();
  };
  const copyOutline = async () => {
    if (!valid()) return;
    try {
      await verifySelection();
      if (panel.current && valid()) await copyWithToast(input, title, pushToast);
    } catch { pushToast(t("无法核对最新记忆，未复制。请刷新后重试。"), "error"); }
  };
  const submit = async () => {
    if (request.current || !consent || !enabled || !valid()) return;
    const run = new AbortController();
    request.current = run;
    setPhase("sending");
    let dispatched = false;
    try {
      await verifySelection(run.signal);
      if (run.signal.aborted || !valid()) throw new Error();
      dispatched = true;
      const text = await inboxRequest(signal => runProjectReview(host, target, approved, signal), run.signal, 90000);
      if (run.signal.aborted || !valid() || typeof text !== "string" || !text.trim() || text.length > 12000) throw new Error();
      if (reviewEcho(text, approved)) { setPhase("echo"); return; }
      if (picked) {
        try { await verifySelection(run.signal); }
        catch { invalid.current = true; setPhase("stale"); return; }
        if (run.signal.aborted || !valid()) throw new Error();
      }
      setAnswer(text.trim());
      setPhase("result");
    } catch (err) {
      const refused = !host.standalone && ["route-changed", "chat-unavailable", "busy", "stopped"].includes(err?.code);
      if (!dispatched) invalid.current = true;
      setPhase(!dispatched ? "stale" : refused ? "refused" : modelFailurePhase(err));
    }
  };
  const button = (label, click, primary = false) => h("button", { type: "button",
    className: cx("sk-btn", primary && "primary"), onClick: click }, label);
  const notice = modelFailureNotice(phase, "review");
  const keyTitle = t("任务编号对照 · 仅本机（{0}/{1}）", [snapshot.count, snapshot.total]);
  const taskKey = !snapshot.portfolio && h("ul", { className: "sk-retro-key" }, snapshot.priorities.map(item => h("li", { key: item.id },
    h("span", null, item.label),
    !snapshot.sample && onOpen ? h("button", { type: "button", className: "sk-retro-open", disabled: stale,
      "aria-haspopup": "dialog", onClick: () => {
        if (valid()) onOpen(item.id);
      } }, item.title, h(Icon, { name: "chevron", size: 12 })) : h("strong", null, item.title),
    h("span", null, item.reason, item.checklist && " · " + item.checklist))));
  const stats = [[t("近 7 天有活动"), snapshot.activeWeek], [t("近 7 天已验收"), snapshot.acceptedWeek],
    [t("有阻碍"), snapshot.blocked], [t("已逾期"), snapshot.overdue]];
  return h("div", { className: "sk-modal-mask", "data-window-drag-exclude": "" },
    h("section", { className: "sk-modal sk-retro", role: "dialog", "aria-label": title, "aria-modal": "true", ref: panel },
      h("h3", null, editing ? t("确认复盘行动") : snapshot.sample ? t("示例项目复盘") : title),
      editing ? h(PortfolioActionEditor, { item: editing, today: snapshot.today, board, stale, lock: actionLock,
        refresh, onBack: close, onSaved: task => {
          setCreatedAction({ id: task.id, createdAt: task.createdAt, title: task.title,
            destination: editing.name || board.projects?.find(row => row.id === task.projectId)?.name || task.projectName });
          setEditing(null);
        } }) : h(React.Fragment, null,
      h("div", { className: "sk-modal-body", tabIndex: -1 },
        createdAction && h("div", { className: "sk-board-notice sk-review-receipt" },
          h("span", { role: "status" }, t("已添加到「{0}」", [createdAction.destination]), " · ", clip(createdAction.title, 48)),
          !stale && (savedAction && savedAction.createdAt === createdAction.createdAt
            ? h("button", { type: "button", className: "sk-btn", onClick: () => { if (valid()) onOpen(savedAction.id); } }, t("打开任务"))
            : h("button", { type: "button", className: "sk-btn", onClick: refresh }, t("刷新看板")))),
        snapshot.sample && h("p", { className: "sub" }, t("仅使用三项虚构任务，不读写看板。")),
        stale && h("p", { role: "alert" }, expired ? t("日期已变化，请重新打开复盘。") :
          picked ? t("无法核对记忆、项目或模型。请重新打开复盘。") :
          t("任务、范围或接收模型已变化，请重新打开复盘。")),
        !stale && h(React.Fragment, null,
          busy && h("p", { role: "status" }, t("正在复盘，可停止请求。")),
          notice && h("p", { role: "alert" }, notice),
          phase === "refused" && h("p", { role: "alert" }, t("模型已变更或服务暂不可用。未发送给模型，请稍后重新打开复盘。")),
          phase === "unknown" && h("p", { role: "alert" }, t("没有收到完整复盘。请求可能已计费，请勿重复提交。")),
          phase === "echo" && h("p", { role: "alert" }, t("AI 回复重复，已保留本机复盘。请求可能已计费。")),
          answer && !snapshot.portfolio && h("details", { className: "sk-retro-index" }, h("summary", null, keyTitle), taskKey),
          answer && !snapshot.portfolio && h("section", { className: "sk-retro-answer" }, h("strong", null, t("AI 建议 · 请核对")),
            h(MarkdownLite, { text: answer, links: false })),
          consent || busy ? h(React.Fragment, null,
            h(ProjectModelNotice, { host, receiver: target, custom: !!picked }),
            h("pre", { className: "sk-retro-prompt" }, approved)) :
            snapshot.portfolio ? h(PortfolioReviewBody, { snapshot, answer, stale, board, tasks,
              onOpen: id => { if (valid()) onOpen(id); },
              onDraft: canDraft ? item => { if (valid()) setEditing(item); } : null }) :
            h(React.Fragment, null,
              h("p", { className: "sub" }, t("当前范围 {0} 项 · 完成 {1} · 已验收 {2}", [snapshot.total, snapshot.done, snapshot.accepted])),
              h("dl", { className: "sk-retro-stats" }, stats.map(([name, n]) =>
                h("div", { key: name }, h("dt", null, name), h("dd", null, n)))),
              h(ReviewDays, { days: snapshot.days }),
              h("p", null, t("待核对 {0} 项 · 含交付物 {1} 项 · 含未核验引用 {2} 项", [snapshot.review, snapshot.delivered, snapshot.reported])),
              snapshot.stepSummary && h("p", { className: "sub sk-retro-steps" }, snapshot.stepSummary),
              (snapshot.versions.pending || snapshot.versions.accepted || snapshot.versions.revise || snapshot.versions.changed) > 0 &&
                h("p", { className: "sub" }, versionReviewLine(snapshot.versions)),
              !answer && h(React.Fragment, null, h("strong", null, keyTitle), taskKey),
              phase === "local" && !snapshot.sample && snapshot.projectId === project?.id &&
                !project?.archived && project?.memories?.length > 0 &&
                h(ProjectReviewMemories, { project, snapshot, tasks, picked, onPick: setPicked })),
          !enabled && !picked && h("p", { className: "sub" }, t("当前没有可用模型，可复制匿名复盘提纲。")))),
      h("div", { className: "sk-modal-foot" },
        button(stale ? t("关闭") : busy ? t("停止复盘") : consent ? t("返回") : t("关闭"), close),
        !busy && !consent && !stale && button(answer ? t("复制复盘") : t("复制提纲"),
          answer ? () => { if (valid()) copyWithToast(answer, title, pushToast); } : copyOutline),
        !busy && !consent && !stale && onPlan && !snapshot.sample && snapshot.projectId &&
          snapshot.projectId === project?.id && !project.archived &&
          button(t("拆分项目"), () => { if (valid()) onPlan(project); }),
        !stale && enabled && phase === "local" && button(t("预览 AI 复盘"), () => {
          if (!valid()) return;
          setApproved(input); setTarget(receiver); setPhase("confirm");
        }, true),
        !stale && consent && button(t("确认发送并复盘"), submit, true)))));
}
