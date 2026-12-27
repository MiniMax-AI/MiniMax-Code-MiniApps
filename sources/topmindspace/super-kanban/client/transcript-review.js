// This view replaces the contents of the existing picker. No transcript data
// enters board state, browser storage, chat, or AI while a user is reviewing.
function supportsTurnRead(tool) {
  return ["dsh", "minimax", "codex", "opencode", "claude", "workbuddy", "pi", "grok", "antigravity"].includes(tool);
}

// A simultaneous board event may supersede the first refresh. Retry the
// read only, never the write. A replacement card with the same ID is rejected.
async function reviewedTask(receipt, refresh, signal) {
  let board = await refresh();
  if (!board && !signal?.aborted) board = await refresh();
  return board?.tasks?.find(task => sameTaskChoice(receipt, task));
}

function useTurnPicker() {
  const [choice, setChoice] = React.useState(null);
  const exit = React.useRef(null);
  const trigger = React.useRef(null);
  function start(event, item) {
    // A rapid second activation must never rebind a draft to another ticket.
    if (choice) return;
    trigger.current = event.currentTarget;
    setChoice(current => current || item);
  }
  function back() {
    const node = trigger.current;
    setChoice(null);
    requestAnimationFrame(() => {
      if (node?.isConnected) node.focus();
    });
  }
  return { choice, start, back, exit, dismiss: () => exit.current?.() };
}

// Insert only the selected block. Rebuilding from the transcript would
// overwrite manual edits or silently bring back a deleted paragraph.
function progressAddition(draft, item) {
  const { timeline, start } = draft.insight;
  if (!item.summary || item.round < start || item.round >= timeline.length) return null;
  const body = draft.summary, bounded = "\n" + body + "\n";
  const position = text => bounded.indexOf("\n" + text + "\n");
  if (position(item.summary) >= 0) return null;
  let offset = 0;
  for (const prior of draft.addedRounds || []) {
    if (prior.round >= item.round) continue;
    const at = position(prior.summary);
    if (at !== -1) offset = Math.max(offset, at + prior.summary.length);
  }
  const head = body.slice(0, offset);
  const tail = offset ? body.slice(offset).replace(/^\n\n?/, "") : body;
  // Keep one paragraph per round so a subsequent import can skip a round
  // already saved on its own. Preserve line breaks within that round.
  const summary = [head, item.summary, tail].filter(Boolean).join("\n\n");
  const addedRounds = (draft.addedRounds || []).filter(row => row.round !== item.round);
  return { summary, addedRounds: [...addedRounds, { round: item.round, summary: item.summary }] };
}

// Match the scope on the selected connection. A workspace source can
// include cards in several projects, but each keeps its own project ID.
function turnInScope(task, projectId, scope, activeProjects) {
  if (task.projectId && activeProjects && !activeProjects.has(task.projectId)) return false;
  if (scope?.startsWith("ws:")) return !!task.workspaceId && scope === "ws:" + task.workspaceId;
  if (scope && scope !== "project:" + projectId) return false;
  return (task.projectId || "") === projectId && (!!projectId || !task.workspaceId);
}

function turnTargetReceipt(task) {
  return { id: task.id, createdAt: task.createdAt, updatedAt: task.updatedAt, projectId: task.projectId || "" };
}

// A later "continue" can follow the actual handoff. Stay inside the current
// goal and use only the last request with a single identifiable task.
function turnHandoff(insight) {
  if (insight?.ambiguousHandoff) return null;
  const timeline = insight?.timeline || [];
  const requests = [insight?.request, ...timeline.slice((insight?.start || 1) - 1, -1).reverse().map(row => row.request)];
  for (const request of requests) {
    if (!request) continue;
    const titles = [...request.matchAll(/^(?:任务|Task)[ \t]*[:：][ \t]*(.+)$/gim)];
    if (!titles.length) continue;
    if (titles.length !== 1) return null;
    const goals = [...request.matchAll(/^(?:目标|Goal)[ \t]*[:：][ \t]*(.+)$/gim)];
    return { title: titles[0][1], goal: goals.length === 1 ? goals[0][1] : "", request };
  }
  return null;
}

// A single-turn fallback can contain the entire handoff request. Keep
// edited goals and normal questions intact, including a plain "Task: …".
function turnGoal(insight, handoff, value) {
  if (!handoff || insight.namedGoal || value !== handoff.request.slice(0, 280).trim()) return value || "";
  if (handoff.goal) return handoff.goal.slice(0, 280).replace(/[\uD800-\uDBFF]$/, "");
  return /^(?:请接手这项任务。|Please take over this task\.)/.test(handoff.request) ? "" : value;
}

// An import can cover several already-saved rounds. Keep paragraph
// boundaries intact so one line inside a different note is not a match.
function turnProgressMatch(summary) {
  const blocks = value => (value || "").split(/\r?\n\s*\r?\n/).map(stepKey).filter(Boolean);
  const incoming = blocks(summary);
  const long = incoming.join(" ").length >= 16;
  return (task, sameGoal) => {
    if (!incoming.length || (!long && !sameGoal)) return false;
    const notes = new Set(blocks(task.notes));
    return incoming.every(item => notes.has(item));
  };
}

// A named goal travels with the result, including after a plain "continue".
// Never replace a missing or closed destination with a different card based
// on its title or a repeated progress paragraph alone.
function turnIdentity(draft) {
  const handoff = turnHandoff(draft.insight);
  const goal = stepKey(turnGoal(draft.insight, handoff, draft.goal));
  const original = stepKey(handoff?.goal || "");
  const required = original || ((draft.insight?.explicitGoal || draft.insight?.namedGoal) && goal);
  const conflict = draft.insight?.ambiguousHandoff || (original && goal && original !== goal);
  return { goal, title: stepKey(handoff?.title || ""), matches: taskGoal => !conflict && (!required || required === taskGoal) };
}

// A similar goal or title can explain a suggestion. Only an explicit choice
// carries a revision into the save.
function turnDestinations(tasks, draft, projectId, scope, activeProjects) {
  const { goal, title: handedOff, matches } = turnIdentity(draft);
  const title = stepKey(draft.title || "");
  const progressMatches = turnProgressMatch(draft.summary);
  const choices = [];
  for (const task of tasks) {
    if (task.archived || task.status === "done" || !task.createdAt || !task.updatedAt ||
        !turnInScope(task, projectId, scope, activeProjects)) continue;
    // Keep every manual choice, but neither half of a contradictory handoff
    // can identify the destination, even if just one card is in scope.
    const taskGoal = stepKey(goalInfoOf(task)?.text || "");
    if (!matches(taskGoal)) {
      choices.push({ task, reason: "", rank: 0 });
      continue;
    }
    const key = stepKey(task.title || "");
    const sameTitle = key && key === title;
    const fromHandoff = key && handedOff === key;
    const sameGoal = goal.length >= (sameTitle || fromHandoff ? 2 : 4) && goal === taskGoal;
    const sameNote = progressMatches(task, sameGoal);
    const reason = [sameTitle && t("同名"), fromHandoff && t("交接标题相同"), sameGoal && t("目标相同"),
      sameNote && t("进展相同")].filter(Boolean).join(" · ");
    choices.push({ task, reason, rank: (sameTitle ? 1 : 0) + (sameGoal ? 4 : 0) +
      (sameNote ? 2 : 0) + (fromHandoff ? 3 : 0) });
  }
  return choices.sort((a, b) => b.rank - a.rank);
}

function suggestedTurnDestination([first, second]) {
  return first?.reason && first.rank > (second?.rank || 0) ? first.task : null;
}

function turnChanges(draft, task) {
  const { additions, steps } = reviewAdditions(task, draft.summary, draft.steps.split("\n"), draft.retire);
  const files = draft.files.filter(ref => !task?.reportedFiles?.includes(ref));
  const progress = draft.progress === "" ? null : Number(draft.progress);
  const changed = !task || additions.length || files.length || steps.length || draft.retire.length ||
    task.status !== draft.status || (task.progress ?? null) !== progress;
  return { additions, steps, files, progress, changed: !!changed };
}

function TurnReview({ picker, headingId, onRefresh, onOpen, expired, standalone, projects = [], tasks = [] }) {
  const { choice, back, exit } = picker;
  const [manual, setManual] = React.useState(!!choice.pasteOnly || !supportsTurnRead(choice.tool));
  const [history, setHistory] = React.useState(false);
  const detached = !!choice.key.detached;
  const connecting = !standalone && !detached;
  const [projectId, setProject] = React.useState(choice.scope?.startsWith("project:") ? choice.scope.slice(8) : choice.projectId || "");
  const [search, setSearch] = React.useState("");
  const [limit, setLimit] = React.useState(50);
  const [pasted, paste] = React.useState("");
  const [readingLog, setReadingLog] = React.useState(false);
  const logInput = React.useRef(null), returnToLog = React.useRef(false);
  const [preview, setPreview] = React.useState(null);
  const [draft, setDraft] = React.useState(null);
  const [error, setError] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [saved, setSaved] = React.useState(null);
  const [discard, setDiscard] = React.useState(false);
  const pending = React.useRef(false), body = React.useRef(null);
  const owner = preview?.owner || draft?.append;
  const latest = owner && tasks.find(task => sameTaskChoice(owner, task));
  const activeProjects = React.useMemo(() => {
    const names = reviewNameMap(projects);
    for (const project of projects) if (project.archived) names.delete(project.id);
    return names;
  }, [projects]);
  const titles = React.useMemo(() => reviewNameMap(tasks, item => item.title), [tasks]);
  const scopeLabel = task => taskScopeLabel({ ...task, projectName: activeProjects.get(task.projectId) || task.projectName });
  const conflict = owner && !saved && (!latest || latest.updatedAt !== owner.updatedAt || latest.archived || latest.status === "done" ||
    draft?.append && !turnInScope(latest, projectId, choice.scope, activeProjects));
  const destinations = React.useMemo(() => draft && !owner && (!connecting || choice.scope)
    ? turnDestinations(tasks, draft, projectId, choice.scope, activeProjects) : [],
    [tasks, owner, draft?.title, draft?.goal, draft?.summary, draft?.insight, projectId, connecting, choice.scope, activeProjects]);
  const change = draft && turnChanges(draft, draft.append || latest);
  const disabled = saving || !!saved || expired;
  const update = patch => setDraft(current => ({ ...current, ...patch, dirty: true }));
  function propose(insight, current) {
    if (!insight) return setError(t("未找到可提取的文字，请粘贴完整的最终回复。"));
    const steps = insight.nextSteps.filter(step => !current?.nextSteps?.some(s => stepKey(s) === stepKey(step)));
    const handoff = turnHandoff(insight);
    const title = handoff && !insight.namedTitle && handoff.request.startsWith(insight.title) ?
      prefillTaskTitle(handoff.title) : insight.title;
    setDraft({ insight, retire: [], title: choice.editedTitle || title || prefillTaskTitle(choice.title),
      goal: turnGoal(insight, handoff, insight.goal), criteria: insight.criteria, summary: insight.summary, steps: steps.join("\n"),
      status: current?.status || insight.status, files: [], progress: (current ? current.progress : insight.progress) ?? "" });
    setError("");
  }
  React.useEffect(() => {
    const controller = new AbortController(), { signal } = controller;
    setPreview(null);
    setError("");
    inboxRequest(child => command("transcript.preview", { ...choice.key, manual, ...(!manual && history && { history: true }) }, child), signal, 20000)
      .then(({ data }) => {
        if (signal.aborted) return;
        if (choice.owner ? !sameTaskChoice(choice.owner, data.owner) : !!data.owner) {
          setError(t("会话或任务已变化，请返回列表重新核对。"));
          return;
        }
        setPreview(data);
        if (!manual) propose(data.insight, data.owner);
      }).catch(e => { if (!signal.aborted) setError(e.message || t("读取超时，请稍后重试。")); });
    return () => controller.abort();
  }, [choice, manual, history]);
  React.useLayoutEffect(() => {
    const node = body.current;
    if (node) node.scrollTop = 0;
    if (returnToLog.current && logInput.current) {
      returnToLog.current = false;
      const details = logInput.current.closest("details");
      details.open = true;
      details.querySelector("button")?.focus();
      return;
    }
    node?.querySelector("[data-sk-initial-focus]")?.focus({ preventScroll: true });
  }, [!!draft, !!preview, discard, !!saved]);
  const close = () => {
    if (saving) return;
    if (discard) setDiscard(false);
    else if (!saved && (draft?.dirty || pasted.trim())) setDiscard(true);
    else back();
  };
  React.useLayoutEffect(() => {
    exit.current = close;
    return () => { exit.current = null; };
  });
  const steps = draft?.steps.split("\n").map(line => line.trim()).filter(Boolean) || [];
  // Pasted replies have no verified identity. A Cursor chat resumed in
  // Grok may have a different title. Warn on matching content, never merge.
  const titleKey = !owner && draft?.title && stepKey(draft.title);
  const sameTitle = titleKey && tasks.some(task =>
    turnInScope(task, projectId, choice.scope, activeProjects) && stepKey(task.title) === titleKey);
  const duplicate = sameTitle || (!owner && detached && draft && matchingLogTask(tasks, projectId, draft));
  const invalid = conflict ? t("会话或任务已变化，请返回列表重新核对。") :
    projectId && !preview?.owner && !projects.some(project => !project.archived && project.id === projectId)
    ? t("原项目已不可用。请选择其他项目，或选择“未归属”。") :
    pasted.length > 65536 ? t("粘贴内容过长，请精简到 65536 字以内。") :
    draft?.files.length > 8 ? t("一次最多勾选 8 条交付引用。") :
    (change?.steps.length || 0) + (owner?.nextSteps?.length || 0) - (draft?.retire.length || 0) > 5 || steps.some(step => step.length > 160)
    ? t("下一步合计最多 5 条，每条最多 160 字。") :
    draft && draft.progress !== "" && draft.progress !== owner?.progress && !/^\d{1,2}$/.test(String(draft.progress)) ? t("进度请填 0 到 99，完成后请在任务中验收。") : "";
  async function save() {
    if (pending.current || invalid || expired) return;
    pending.current = true;
    setSaving(true);
    setError("");
    let receipt = saved;
    try {
      if (!receipt) {
        const { title, goal, criteria, summary, status, append } = draft;
        const fields = { ...(!owner && { title: title.trim(), goal, criteria }), summary, status,
          progress: change.progress, files: change.files, steps: change.steps, ...(draft.retire.length && { retire: draft.retire }) };
        const result = await command("transcript.apply", { ticket: preview.ticket, fields,
          ...(append && { appendTo: turnTargetReceipt(append) }),
          ...((standalone || detached) && !owner && projectId && { projectId }) });
        receipt = result.data;
        setSaved(receipt);
      }
      const task = await reviewedTask(receipt, onRefresh);
      if (task) onOpen(task);
      else setError(t("已保存，请刷新看板后核对。"));
    } catch (e) {
      setError(receipt ? t("已保存，请刷新看板后核对。") :
        !e.status || e.status >= 500 ? t("未能确认保存，请刷新看板后核对。") : e.message);
    } finally { setSaving(false); pending.current = false; }
  }
  const button = (name, click, primary = false, blocked = false) => h("button", {
    type: "button", className: cx("sk-btn", primary && "primary"), onClick: click, disabled: blocked,
  }, name);
  const field = (label, key, maxLength, rows) => h("label", { className: "sk-field" }, label,
    h(rows ? "textarea" : "input", { className: "sk-input", value: draft[key], maxLength, rows,
      disabled, "aria-label": label, onChange: e => update({ [key]: e.target.value }) }));
  const note = text => h("p", { className: "sub" }, text);
  const heading = owner ? t("核对任务进展") : manual ? t("粘贴回复提取") : t("从正文提取");
  const insight = draft?.insight;
  const link = connecting && draft?.append;
  const unchanged = draft && owner && !change.changed && !link;
  const choose = task => {
    setError("");
    setSearch("");
    setLimit(50);
    update(task ? { append: task, newStatus: draft.status, newProgress: draft.progress,
      status: task.status, progress: task.progress ?? "" } :
      { append: null, status: draft.newStatus, progress: draft.newProgress, retire: [] });
  };
  const pickTask = () => {
    if (owner) {
      const card = draft.append || latest;
      return h("div", { className: "sk-turn-pick" },
        h("strong", null, t("追加到「{0}」", [titles.get(owner.id) || owner.title])),
        card && note([scopeLabel(card), goalInfoOf(card)?.text, card.updatedAt && boardTime(card.updatedAt)].filter(Boolean).join(" · ")),
        !manual && choice.at > 0 && choice.at < timeValue(card?.updatedAt) &&
          h("p", { role: "status" }, t("这条会话早于卡片的最近更新。请先对照原备注和下一步，以免恢复旧安排。")),
        card?.notes && h("details", null, h("summary", null, t("原备注")), h("p", null, card.notes)),
        !!card?.nextSteps?.length && note(t("已有下一步：{0}", [card.nextSteps.join(" · ")])),
        draft.append && h(React.Fragment, null, note(link ?
          t("保存时关联这条来源会话。原任务的标题、目标和验收条件保持不变。") :
          t("只追加核对后的内容，不关联会话。原任务的标题、目标和验收条件保持不变。")),
          button(t("改选任务或新建"), () => choose(null), false, disabled)));
    }
    if (!destinations.length) return null;
    const term = stepKey(search);
    const visible = term ? destinations.filter(({ task }) =>
      stepKey([titles.get(task.id), goalInfoOf(task)?.text, scopeLabel(task)].filter(Boolean).join(" ")).includes(term)) : destinations;
    const first = visible[0];
    const unique = suggestedTurnDestination(visible);
    return h("div", { className: "sk-turn-pick" },
      h("strong", null, t("追加到已有任务")),
      unique && h("div", { className: "sk-suggested-target", key: JSON.stringify(turnTargetReceipt(first.task)) },
        note(t("可能相关：{0}（{1}）", [[titles.get(first.task.id), scopeLabel(first.task),
          clip(goalInfoOf(first.task)?.text || "", 35)].filter(Boolean).join(" · "), first.reason])),
        button(t("核对这张卡"), () => choose(first.task), false, disabled)),
      first?.reason && !unique && note(t("有多张卡片可能相关。请选择要追加的任务。")),
      (destinations.length > 24 || search) && h("input", { type: "search", className: "sk-input", disabled,
        value: search, maxLength: 100, placeholder: t("搜索任务标题或目标"), "aria-label": t("搜索任务标题或目标"),
        onChange: e => { setSearch(e.target.value); setLimit(50); } }),
      h("select", { className: "sk-select", disabled, "aria-label": t("选择已有任务"), value: "",
        onChange: event => {
          const item = visible.find(({ task }) => task.id === event.target.value);
          if (item) choose(item.task);
        } }, h("option", { value: "" }, visible.length ? t("新建任务（可改选已有任务）") : t("无匹配任务")),
        visible.slice(0, limit).map(({ task, reason }) => h("option", { key: task.id, value: task.id },
          [titles.get(task.id), reason, scopeLabel(task), STATUS_META[task.status].label,
            clip(goalInfoOf(task)?.text || "", 35), boardTime(task.updatedAt)].filter(Boolean).join(" · ")))),
      visible.length > limit && button(t("查看更多"), () => setLimit(limit + 50), false, disabled));
  };
  const changesPanel = () => {
    if (!owner || conflict) return null;
    const labels = [link && t("关联会话"),
      change.additions.length && t("新增备注 {0} 段", [change.additions.length]),
      change.steps.length && t("新增下一步 {0} 项", [change.steps.length]),
      draft.retire.length && t("移除下一步 {0} 项", [draft.retire.length]),
      change.files.length && t("新增引用 {0} 条", [change.files.length]),
      draft.status !== owner.status && STATUS_META[owner.status].label + " → " + STATUS_META[draft.status].label,
      change.progress !== (owner.progress ?? null) && t("进度（%）") + " " +
        (owner.progress ?? t("未设置")) + " → " + (change.progress ?? t("未设置"))].filter(Boolean);
    return h("div", { className: "sk-turn-pick" },
      h("strong", { role: "status" }, labels.join(" · ") || t("没有新的任务内容")),
      change.additions.length > 0 && h("p", null, change.additions.join("\n\n")),
      change.steps.length > 0 && h("p", null, change.steps.join("\n")),
      note(t("相同的备注段落、下一步和引用会跳过。")));
  };
  const toggleHistory = () => {
    setDraft(null);
    setPreview(null);
    setError("");
    setHistory(!history);
  };
  // The selected file and its raw text never enter the draft, server or
  // persistence. Ignore a late read after closing or changing the picker.
  const parseLog = text => detached ? pastedToolLog(text) : pastedAntigravity(text);
  const invalidLog = t("无法核对这段日志。请改粘贴最终回复，或用“用户：”“助手：”分行粘贴完整问答。");
  const readLog = async event => {
    const control = event.currentTarget;
    const file = control.files?.[0];
    control.value = "";
    if (!file || readingLog || disabled || pasted.trim()) return;
    if (!/\.jsonl$/i.test(file.name) || !file.size) return setError(invalidLog);
    const tooLong = t("日志过长。请选择不超过 524288 字符的 JSONL 文件，或粘贴最终回复。");
    if (file.size > 3 * 524288) return setError(tooLong);
    setReadingLog(true);
    setError("");
    try {
      const bytes = await file.arrayBuffer();
      if (logInput.current !== control) return;
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      if (text.length > 524288) return setError(tooLong);
      const input = parseLog(text);
      const result = input && historyInsight(input.pairs, choice.title);
      if (!result) return setError(invalidLog);
      propose({ ...result, excerpt: true, fromFile: true, logSource: input.source }, owner);
    } catch {
      if (logInput.current === control) setError(invalidLog);
    } finally {
      if (logInput.current === control) setReadingLog(false);
    }
  };
  const extractPaste = () => {
    const log = looksLikeLog(pasted);
    const input = log && detached ? parseLog(pasted) : parsePasted(pasted);
    if (!input) return setError(log ? invalidLog
      : t("请按“用户：… / 助手：…”分行粘贴完整问答，或只粘贴最终回复。"));
    const result = input.pairs ? historyInsight(input.pairs, choice.title) :
      turnInsight({ reply: input.reply, title: choice.title });
    propose(input.excerpt && result ? { ...result, excerpt: true, logSource: input.source } : result, owner);
  };
  const historyPanel = () => {
    const { timeline, start, earlierSteps, resolvedSteps } = insight;
    if (!timeline) return null;
    const addProgress = item => {
      const patch = progressAddition(draft, item);
      if (!patch) return null;
      return patch.summary.length > 600 ? note(t("摘要放不下这条进展，请先精简至合计 600 字以内。")) :
        button(t("补入这条进展"), () => update(patch), false, disabled);
    };
    const older = earlierSteps.filter(item => !owner?.nextSteps?.some(step => stepKey(step) === stepKey(item.text)));
    const retired = owner?.nextSteps?.filter(step => resolvedSteps.some(text => stepKey(text) === stepKey(step))) || [];
    return h("div", { className: "sk-turn-history" },
      insight.excerpt && note(insight.logSource === "pi" ? t("pi 只整理最后写入的分支。请核对目标和最后一轮。") :
        insight.logSource === "grok" ? t("已整理 Grok Build 的完整问答。若从 Cursor 迁移，请先核对是否已有任务。") :
        insight.logSource === "cursor" ? t("仅整理旧版 Cursor 最后一轮。文字可能包含推理内容，请核对并删去私密信息。") :
        t("仅根据所选的 Antigravity 记录整理。请确认来源和最后一轮是否结束。")),
      start > 1 && note(t("第 {0} 轮起目标有变化。请核对是否仍是同一任务。", [start])),
      h("details", null, h("summary", null, t("查看任务演变（{0} 轮）", [timeline.length])),
        timeline.map(item => h("section", { key: item.round },
          h("b", null, [t("第 {0} 轮", [item.round]), item.changed && t("目标变化"),
            STATUS_META[item.status].label, item.progress !== null && item.progress + "%"].filter(Boolean).join(" · ")),
          item.request && h("p", null, item.request),
          h("p", null, item.reply || item.title),
          item.files.length > 0 && note(t("该轮提及的文件") + " · " + item.files.join(" · ")),
          item.withdrawn.length > 0 && note(t("已撤回的引用") + " · " + item.withdrawn.join(" · ")),
          item.finished.length > 0 && note(t("已处理或取消") + " · " + item.finished.join(" · ")),
          item.clipped && note(t("仅显示部分内容。")),
          addProgress(item)))),
      older.length > 0 && h("details", null, h("summary", null, t("早期可能未完成的事项（{0}）", [older.length])),
        note(t("旧事项默认不加入，确认仍需处理再勾选。")),
        older.map(({ text, round }) => {
          const match = line => stepKey(line) === stepKey(text);
          return h("label", { className: "sk-inbox-check", key: stepKey(text) },
            h("input", { type: "checkbox", disabled, checked: steps.some(match),
              onChange: e => update({ steps: (e.target.checked ? [...steps, text] : steps.filter(s => !match(s))).join("\n") }) }),
            t("第 {0} 轮", [round]) + " · " + text);
        })),
      retired.length > 0 && !manual && h("details", null,
        h("summary", null, t("核对原卡上已处理的事项（{0}）", [retired.length])),
        note(t("只从原卡的下一步中移除勾选项。")),
        retired.map(step => h("label", { className: "sk-inbox-check", key: step },
          h("input", { type: "checkbox", checked: draft.retire.includes(step), disabled,
            onChange: e => update({ retire: e.target.checked ? [...draft.retire, step] : draft.retire.filter(x => x !== step) }) }), step))));
  };
  const edit = () => h(React.Fragment, null,
    !manual && !draft.dirty && button(history ? t("只看最近一轮") : t("梳理全部轮次"), toggleHistory, false, disabled),
    manual && !draft.dirty && button(insight.fromFile ? t("重新选择日志") : t("修改粘贴内容"), () => {
      returnToLog.current = !!insight.fromFile;
      setError("");
      setDraft(null);
    }, false, disabled),
    historyPanel(),
    !owner && field(t("任务标题"), "title", 80),
    !owner && (standalone || detached) && (projects.length > 0 || !!projectId) &&
      h("label", { className: "sk-field" }, t("项目"),
        h("select", { className: "sk-select", value: projectId, disabled,
          onChange: e => { setProject(e.target.value); setSearch(""); setLimit(50); update({}); } },
          h("option", { value: "" }, t("未归属")),
          projectId && !projects.some(p => p.id === projectId && !p.archived) &&
            h("option", { value: projectId, disabled: true }, t("原项目（不可用）")),
          projects.filter(p => !p.archived).map(p => h("option", { key: p.id, value: p.id }, activeProjects.get(p.id))))),
    duplicate && h("p", { role: "status" }, sameTitle ?
      t("这个位置已有同名任务。请核对标题，继续创建会保留两张卡。") :
      t("这里已有相同进展的任务「{0}」。继续创建会保留两张卡。", [titles.get(duplicate.id) || duplicate.title])),
    pickTask(),
    note(insight.reason),
    h("div", { className: "sk-turn-status" },
      h("label", { className: "sk-field" }, t("状态"),
        h("select", { className: "sk-select", value: draft.status, disabled, onChange: e => update({ status: e.target.value }) },
          ["backlog", "in_progress", "blocked"].map(key => h("option", { key, value: key }, STATUS_META[key].label)))),
      h("label", { className: "sk-field" }, t("进度（%）"),
        h("input", { className: "sk-input", inputMode: "numeric", placeholder: t("未设置"), value: draft.progress,
          maxLength: 3, disabled, onChange: e => update({ progress: e.target.value }) }))),
    owner && note(t("已保留卡片原状态和已有进度。建议状态：{0}", [STATUS_META[insight.status].label +
      (insight.progress === null ? "" : " · " + insight.progress + "%")])),
    owner && (insight.status !== draft.status || (insight.progress !== null && insight.progress !== draft.progress)) &&
      button(t("采用建议状态和进度"), () => update({ status: insight.status, progress: insight.progress ?? draft.progress }), false, disabled),
    !owner && field(t("目标"), "goal", 280, 2),
    field(owner ? t("追加进展") : t("进展摘要"), "summary", 600, 3),
    field(t("下一步（每行一条）"), "steps", 804, 2),
    !owner && field(t("验收条件"), "criteria", 600, 2),
    insight.artifacts.length > 0 && h("fieldset", { className: "sk-turn-files" },
      h("legend", null, t("交付引用（未核实）")),
      note(t("只保存勾选的文字引用，不打开文件。")),
      insight.moreFiles && note(t("仅列出最近 24 条可选引用，其他引用可在各轮中核对。")),
      insight.artifacts.map(({ ref, round }) => {
        const exists = owner?.reportedFiles?.includes(ref);
        return h("label", { key: ref, className: "sk-inbox-check" }, h("input", { type: "checkbox",
          checked: !!exists || draft.files.includes(ref), disabled: disabled || !!exists,
          onChange: e => update({ files: e.target.checked ? [...draft.files, ref] : draft.files.filter(x => x !== ref) }) }), ref, round && h("small", null, t("第 {0} 轮", [round])));
      })),
    changesPanel(),
    h("details", null, h("summary", null, manual && !insight.timeline ? t("核对粘贴内容") : t("核对最近一轮（已过滤）")),
      insight.request && h("p", null, t("用户请求"), h("br"), insight.request),
      h("p", null, t("最终回复"), h("br"), insight.reply),
      insight.clipped && note(t("仅显示部分内容。"))),
    note(t("仅保存上方核对过的任务字段。续做时可在任务中复制草稿。")));
  return h(React.Fragment, null,
    h("h3", { id: headingId }, heading),
    h("div", { ref: body, className: "sk-modal-body sk-turn-body" },
      h("div", { tabIndex: -1, "data-sk-initial-focus": true, className: "sub" },
        detached ? t("可新建任务或追加进展，不读取或关联任何会话。") : [TOOL_NAMES[choice.tool], choice.title, boardTime(choice.at)].filter(Boolean).join(" · ")),
      !preview && error && choice.tool === "grok" && !manual && note(t("部分 Grok Build 版本无法确认回复是否结束，可改用粘贴。")),
      discard ? t("放弃尚未保存的编辑？") : draft ? edit() : !preview ? (!error && note(t("读取中…"))) :
        h(React.Fragment, null, note(t("请粘贴最近一次最终回复。原文只在当前页面处理。")),
          note(t("也可粘贴多轮。每条消息另起一行，以“用户：”或“助手：”开头。")),
          (detached || choice.tool === "antigravity") && h("details", { className: "sk-turn-log" },
            h("summary", null, detached ? t("导入日志（pi、Grok Build、Cursor、Antigravity）") : t("使用 Antigravity")),
            note(detached ? t("可选 pi v3 会话、Grok Build 的 updates.jsonl、旧版 Cursor 的 agent-transcripts 日志或 Antigravity 的 transcript.jsonl。") :
              t("可用 /copy 复制回复。也可粘贴 transcript.jsonl 中连续的纯文本问答行。请勿粘贴密钥或私密内容。")),
            h("input", { type: "file", ref: logInput, accept: ".jsonl", hidden: true,
              disabled: disabled || readingLog || !!pasted.trim(), onChange: readLog }),
            button(readingLog ? t("读取中…") : t("选择日志文件"), () => logInput.current?.click(),
              false, disabled || readingLog || !!pasted.trim()),
            note(pasted.trim() ? t("选择文件前请清空粘贴内容。") : t("仅读取所选文件，在本页提取，不上传日志。"))),
          h("textarea", { className: "sk-input", value: pasted, disabled: disabled || readingLog, rows: 7, "aria-label": t("最终回复"),
            onChange: e => paste(e.target.value) }))),
    !discard && (error || invalid) && h("div", { role: "alert", className: "sk-inbox-note" }, error || invalid),
    h("div", { className: "sk-modal-foot" },
      discard ? h(React.Fragment, null, button(t("继续编辑"), close), button(t("放弃编辑"), back)) :
      h(React.Fragment, null, button(t("返回"), close, false, saving),
        !preview && error && history && !manual && button(t("只看最近一轮"), toggleHistory, false, disabled),
        !preview && error && !manual && button(t("粘贴回复提取"), () => { setHistory(false); setManual(true); }, false, disabled),
        !draft && manual && preview && button(t("本地提取"), extractPaste,
          true, disabled || !pasted.trim() || pasted.length > 65536),
        draft && button(saved || unchanged ? t("打开任务") : saving ? t("保存中…") : link ? t("关联并保存进展") : owner ? t("保存进展") : duplicate ? t("仍要新建") : t("创建任务"),
          unchanged && !saved ? () => { if (!invalid && latest) onOpen(latest); } : save, !duplicate || !!owner,
          saving || expired || !!invalid || (!owner && !draft.title.trim())))));
}

function matchingLogTask(tasks, projectId, draft) {
  if (!draft.insight?.logSource && !draft.insight?.reply) return null;
  const progressMatches = turnProgressMatch(draft.summary);
  const { goal, matches } = turnIdentity(draft);
  let found;
  for (const task of tasks) {
    if (!turnInScope(task, projectId)) continue;
    const taskGoal = stepKey(goalInfoOf(task)?.text || "");
    if (!matches(taskGoal) || !progressMatches(task, goal && taskGoal === goal)) continue;
    if (found) return undefined;
    found = task;
  }
  return found;
}
