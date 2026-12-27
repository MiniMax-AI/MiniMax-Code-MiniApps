// A progress note is plain text on one existing card. No session, capture,
// status, field locks or subtasks are part of either request.
function taskProgressPlan(task, draft) {
  const before = task.notes || "", text = draft.trim();
  const { additions, skipped } = reviewAdditions(task, text, []);
  const addition = skipped ? additions.join("\n\n") : text;
  const notes = [before, addition].filter(Boolean).join("\n\n");
  const extra = notes.length - TEXT_LIMITS.notes;
  const warning = extra > 0 ? t("追加后超出备注上限 {0} 个字符，请精简进展。", [extra]) :
    text && !addition ? t("备注里已有这条进展。") :
    INSIGHT_SECRET.some(rule => rule.test(addition)) ? t("这段文字可能含有密码或令牌，请先移除。") : "";
  return { ...taskChoice(task), updatedAt: task.updatedAt, title: task.title, scope: taskScopeLabel(task),
    projectId: task.projectId, workspaceId: task.workspaceId, before, addition, notes, warning, skipped };
}

function taskProgressPayload(review, task) {
  if (!review?.addition || review.warning || review.undone || task?.archived || !sameTaskChoice(review, task) ||
      typeof review.updatedAt !== "string" || !review.updatedAt ||
      task.title !== review.title || taskScopeLabel(task) !== review.scope ||
      task.projectId !== review.projectId || task.workspaceId !== review.workspaceId) return null;
  const undo = !!review.savedAt;
  const expectedUpdatedAt = undo ? review.savedAt : review.updatedAt;
  if (task.updatedAt !== expectedUpdatedAt || (task.notes || "") !== (undo ? review.notes : review.before)) return null;
  return { id: review.id, expectedCreatedAt: review.createdAt, expectedUpdatedAt, patch: { notes: undo ? review.before : review.notes } };
}

// A literal change can prompt a check. It says nothing about the content
// of an attachment, or about whether the other task needs to change.
function relatedProgressMentions(task, tasks, addition, before) {
  if (!task.projectId || !before || !tasks.length || !addition || addition.length > TEXT_LIMITS.notes) return null;
  const changes = addition.split(/[\r\n，。；！？,;!?]/u).map(line => line.trim()).filter(Boolean)
    .map(line => line.match(/^(?:.{0,32}?(?:从|由))?「?([^「」]{2,36}?)」?\s*(?:改为|改到|换成|调整为|→|->)\s*「?([^「」]{1,48}?)」?$/u) ||
      line.match(/^(?:changed?\s+|moved?\s+)?from\s+(.{2,36}?)\s+to\s+(.{1,48}?)\.?$/iu)).filter(Boolean);
  if (changes.length !== 1) return null;
  const [, old, replacement] = changes[0].map(text => text.trim());
  // “场地改到南厅” names a field, not its old value. Never search for the field label.
  if (before.includes(old + "：") || before.includes(old + ":") ||
      /^(?:场地|地址|地点|时间|日期|人数|名称|标题|方案|计划|安排|会议室|截止日|截止日期|负责人)$/u.test(old)) return null;
  if (old.length < 2 || !replacement || old === replacement || !before.includes(old) ||
      !/\p{L}/u.test(old) || INSIGHT_SECRET.some(rule => rule.test(old))) return null;
  const titles = [];
  for (const item of tasks) {
    if (item.id === task.id || item.projectId !== task.projectId || item.archived ||
        statusOf(item) === "done" || !item.title) continue;
    if ([item.title, item.notes, item.goal?.text].some(value => typeof value === "string" && value.includes(old))) {
      titles.push(item.title);
      if (titles.length === 3) break;
    }
  }
  return titles.length ? { old, titles } : null;
}

function taskProgressHints(task, tasks, addition) {
  // A reply from an earlier conversation may repeat a checked step.
  const work = continuationWork({ ...task, nextSteps: sessionInsight({ text: addition }).nextSteps });
  const step = work.suggestions.find(text => addition.includes(text));
  const pending = statusOf(task) !== "done" && !hasPendingSessionTurn(task) && !boundedTodoProgress(task)?.historical &&
    subtasksOf(task).find(item => !item.done);
  const dependent = tasks.find(item => item.id !== task.id && !item.archived && statusOf(item) !== "done" &&
    item.relations?.some(link => link.type === "depends_on" && link.taskId === task.id));
  return { next: step ? t("消息中的下一步") : pending ? t("卡上还没完成的子任务") : "", text: step || pending?.text,
    dependent: dependent?.title };
}

function TaskProgressDialog({ task, tasks, draft, setDraft, writable, trigger, onClose, onChanged }) {
  const [review, setReview] = React.useState(null);
  const [discard, setDiscard] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [failure, setFailure] = React.useState("");
  const dialog = React.useRef(null), focus = React.useRef(null), pending = React.useRef(null), armed = React.useRef(null);
  const titleId = React.useId(), targetId = React.useId();
  const plan = review || taskProgressPlan(task, draft);
  const saved = !!review?.savedAt, undone = !!review?.undone;
  const payload = taskProgressPayload(review, task);
  const warning = !writable ? t("暂时无法核对看板，请刷新后再保存。") :
    task.archived ? t("请先恢复归档任务再补充进展。") :
    !review ? plan.warning : !undone && !payload ? saved ? t("任务版本不匹配，无法安全撤销。") : t("任务已更新，请返回修改并重新预览。") : "";
  const hints = review && !undone && payload && taskProgressHints(task, tasks, review.addition);

  const related = React.useMemo(() => review && !undone && !warning && !failure
    ? relatedProgressMentions(task, tasks, review.addition, review.before) : null,
    [review, task, tasks, undone, warning, failure]);

  React.useLayoutEffect(() => {
    armed.current = !busy && !warning && !failure && payload ? review : null;
    return () => { armed.current = null; };
  });
  React.useLayoutEffect(() => () => { pending.current = null; }, []);
  React.useLayoutEffect(() => {
    if (!busy) focus.current?.focus();
  }, [review, discard, busy]);

  const back = () => {
    if (pending.current) return;
    if (discard) setDiscard(false);
    else if (saved || !draft.trim()) onClose();
    else if (review) { setReview(null); setFailure(""); }
    else setDiscard(true);
  };
  useDialogFocus(dialog, back, trigger);
  useBodyScrollLock(dialog);

  const submit = async event => {
    if (event.detail > 1 || !payload || armed.current !== review || pending.current) return;
    // Consume the exact preview synchronously, including before React disables
    // its button. A changed card or failed write always needs another review.
    armed.current = null;
    pending.current = review;
    setBusy(true);
    try {
      const { data } = await command("task.update", payload);
      if (pending.current !== review) return;
      if (!sameTaskChoice(review, data) || typeof data.updatedAt !== "string" || !data.updatedAt ||
          data.updatedAt === payload.expectedUpdatedAt || data.notes !== payload.patch.notes) throw new Error();
      setReview(saved ? { ...review, undone: true } : { ...review, savedAt: data.updatedAt });
      if (!saved) setDraft("");
    } catch (cause) {
      if (pending.current !== review) return;
      setFailure(cause.status === 409 ? saved ? t("任务版本不匹配，无法安全撤销。") :
        t("任务已更新，请返回修改并重新预览。") : t("未能确认操作结果，请刷新任务核对。"));
    } finally {
      try { await onChanged(); } finally {
        if (pending.current === review) { pending.current = null; setBusy(false); }
      }
    }
  };

  const button = (text, onClick, primary = false, disabled = false, ref) => h("button", {
    type: "button", className: cx("sk-btn", primary && "primary"), disabled: busy || disabled, onClick, ref,
  }, text);
  return h("div", { className: "sk-modal-mask", "data-window-drag-exclude": "",
    onMouseDown: event => { if (event.target === event.currentTarget && !discard) back(); } },
    h("section", { ref: dialog, className: "sk-modal sk-progress-dialog", role: "dialog", "aria-modal": "true",
      "aria-labelledby": titleId, "aria-describedby": targetId },
      h("h3", { id: titleId, tabIndex: -1, ref: review ? focus : null }, undone ? t("已撤销本次追加") :
        saved ? t("进展已追加到备注") : review ? t("预览进展") : t("补充进展")),
      h("div", { className: "sk-modal-body" },
        h("div", { id: targetId, className: "sk-progress-target" },
          plan.scope && h("small", null, plan.scope), h("strong", null, plan.title)),
        !undone && (review ? h("div", { className: "sk-progress-addition" },
          h("strong", null, saved ? t("本次追加") : t("将追加到备注末尾")),
          h("p", { className: "sk-preserve-lines" }, plan.addition)) :
          h("label", { className: "sk-field" }, t("进展内容"),
            h("textarea", { ref: !discard ? focus : null, className: "sk-textarea", value: draft,
              "data-sk-initial-focus": true, disabled: discard, placeholder: t("粘贴一条消息，或写下刚完成的事和下一步。"),
              onChange: event => setDraft(event.target.value) }))),
        !saved && plan.before && h("details", { className: "sk-progress-before" },
          h("summary", null, t("保留原有备注")), h("p", { className: "sk-preserve-lines" }, plan.before)),
        !saved && plan.skipped > 0 && plan.addition && h("p", { className: "sub" }, t("已跳过 {0} 段重复进展。", [plan.skipped])),
        !saved && h("p", { className: "sub" }, t("只追加到这张卡的备注。状态、进度和子任务不变，不新建任务，也不发送消息。")),
        hints?.text && h("div", null, h("strong", null, hints.next), h("p", null, hints.text)),
        hints?.dependent && h("div", null, h("strong", null, t("依赖这项工作的任务")), h("p", null, hints.dependent)),
        related && h("div", { className: "sk-progress-related" },
          h("strong", null, t("同项目还有任务提到「{0}」，可以顺手核对", [related.old])),
          h("ul", null, related.titles.map((title, index) => h("li", { key: index }, title))),
          h("p", { className: "sub" }, t("只核对了当前列表中的标题、目标和备注。未读取文件，也未修改其他任务。"))),
        discard && h("strong", { role: "alert" }, t("放弃未保存的进展？")),
        !busy && !undone && (failure || warning) && h("div", { role: "status" }, failure || warning, " ",
          (failure || !writable || review) && h("button", { type: "button", className: "sk-text", onClick: onChanged }, t("刷新看板")))),
      h("div", { className: "sk-modal-foot" },
        discard ? h(React.Fragment, null, button(t("继续编辑"), back, false, false, focus), button(t("确认放弃草稿"), onClose)) :
        saved ? h(React.Fragment, null,
          !undone && button(t("撤销本次追加"), submit, false, !payload || !!warning || !!failure),
          button(t("返回任务卡"), back, true)) :
        review ? h(React.Fragment, null, button(t("返回修改"), back),
          button(busy ? t("保存中…") : t("确认追加进展"), submit, true, !payload || !!warning || !!failure)) :
        h(React.Fragment, null, button(t("取消"), back), button(t("预览进展"), () => setReview(plan), true,
          !plan.addition || !!warning)))));
}
