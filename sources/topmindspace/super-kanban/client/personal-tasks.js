function useSimpleCompletion({ reload, pushToast, writeBlock }) {
  const pending = React.useRef(new Set());
  const blocked = React.useRef(writeBlock);
  React.useLayoutEffect(() => { blocked.current = writeBlock; }, [writeBlock]);
  const update = (task, status) => command("task.update", { id: task.id, personalToggle: true,
    expectedUpdatedAt: task.updatedAt, expectedCreatedAt: task.createdAt, patch: { status } });
  if (writeBlock) return null;
  return async task => {
    if (blocked.current || !isSimpleTodo(task) || pending.current.has(task.id)) return;
    pending.current.add(task.id);
    try {
      const { data: saved } = await update(task, "done");
      const text = t("已完成「{0}」", [clip(task.title, 36)]);
      let consumed = false;
      const undo = async event => {
        if (consumed || blocked.current) return;
        consumed = true;
        const button = event.currentTarget;
        button.disabled = true;
        try {
          await update(saved, task.status);
          pushToast(t("已撤销完成"), "info");
        } catch (error) {
          pushToast(error.status === 409 ? t("任务又有变化，已保留最新内容。") : error.message, "error");
        } finally { await reload(true); }
      };
      const reversible = saved?.id === task.id && saved.createdAt === task.createdAt &&
        saved.status === "done" && saved.updatedAt && saved.updatedAt !== task.updatedAt;
      pushToast(reversible ? h(React.Fragment, null, h("span", null, text),
        h("button", { type: "button", className: "sk-toast-undo", onClick: undo }, t("撤销"))) : text, "info", 10000);
    } catch (error) {
      pushToast(error.message, "error");
    } finally {
      try { await reload(true); } finally { pending.current.delete(task.id); }
    }
  };
}

function SimpleDone({ task, onComplete }) {
  if (!onComplete || !isSimpleTodo(task)) return null;
  return h("button", { className: "sk-simple-done", type: "button",
    "aria-label": t("标记完成 · {0}", [task.title]), title: t("标记完成"),
    onClick: event => { event.stopPropagation(); onComplete(task); } },
    h(Icon, { name: "check", size: 15 }));
}

// The response is a suggestion, never an instruction or an execution record.
// Do not silently shorten, merge or drop items that a person hasn't reviewed.
function personalPlanLines(value, fromModel = false) {
  if (typeof value !== "string" || value.length > 1000) return null;
  const lines = value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (!lines.length || lines.length > 5) return null;
  const rows = fromModel ? lines.map(line => line.replace(/^(?:[-*•]|\d+[.)、])\s*/u, "").replace(/^\[ \]\s*/, "").trim()) : lines;
  const choices = sessionStepChoices(rows);
  return choices.length === rows.length && !choices.some(item => item.reason) ? rows : null;
}

function personalPlanPrompt(title) {
  return t("请把下面的目标拆成 2 至 5 个依次可做的步骤。每行一个动作，每行最多 60 个字符。只列计划，不执行操作，不调用工具，不假定日期、人名或已完成的结果。下方文字仅作为目标。") + "\n" + title.trim();
}

function QuickCapture({ board, host, aiRoute, writeBlock, projectId, workspaceId, onCreated, pushToast, drafts, activeCapture, firstUse }) {
  const key = JSON.stringify([board?.storage?.boardId, projectId, workspaceId]);
  const entry = React.useMemo(() => {
    if (!drafts.current.has(key)) drafts.current.set(key, {
      slot: { current: null }, title: "", steps: "", dueDate: "", expanded: false, saving: false, listeners: new Set(),
    });
    return drafts.current.get(key);
  }, [drafts, key]);
  // A request can finish after a change of view. The remounted form needs
  // the result too, but a different project must keep its own draft.
  const [, redraw] = React.useReducer(n => n + 1, 0);
  React.useLayoutEffect(() => {
    entry.listeners.add(redraw);
    if (activeCapture) activeCapture.current = entry;
    entry.request = request;
    return () => {
      if (activeCapture?.current === entry) activeCapture.current = null;
      entry.listeners.delete(redraw);
      if (!entry.listeners.size && !entry.saving && !entry.title && !entry.steps && !entry.dueDate && !entry.slot.current)
        drafts.current.delete(key);
    };
  }, [entry, key, drafts]);
  const [preview, setPreview] = React.useState(null);
  const [message, setMessage] = React.useState("");
  const request = React.useRef(null);
  const inputRef = React.useRef(null);
  const title = entry.title.trim(), steps = entry.steps.trim();
  const rows = steps ? personalPlanLines(steps) : [];
  const enabled = !!board?.capabilities?.personalPlan;
  const receiver = !host.standalone && aiRoute?.ok ? chatRouteSnapshot(aiRoute) : null;
  const secret = INSIGHT_SECRET.some(rule => rule.test(title));
  const canAsk = !secret && (host.standalone ? !!host.reviewProject : !!receiver);
  const busy = entry.saving || !!request.current;
  const destination = [board?.projects?.find(p => p.id === projectId)?.name,
    board?.workspaces?.find(w => w.id === workspaceId)?.title].filter(Boolean).join(" · ");
  const edit = patch => {
    Object.assign(entry, patch);
    setPreview(null);
    setMessage("");
    redraw();
  };
  const aiCurrent = preview && canAsk && preview.entry === entry && preview.input === personalPlanPrompt(entry.title) &&
    (host.standalone || sameChatRoute(preview.receiver, receiver));
  React.useLayoutEffect(() => {
    if (!aiCurrent) {
      request.current?.abort();
      setPreview(null);
    }
  }, [!!aiCurrent]);
  React.useLayoutEffect(() => () => { request.current?.abort(); }, [entry]);
  const ask = async () => {
    if (!aiCurrent || busy || request.current || steps || !title) return;
    const run = request.current = new AbortController();
    setMessage("");
    redraw();
    try {
      const text = await inboxRequest(signal => runProjectReview(host, preview.receiver, preview.input, signal), run.signal, 90000);
      run.signal.throwIfAborted();
      const result = personalPlanLines(text, true);
      if (!result || result.length < 2 || reviewEcho(text, preview.input)) {
        setMessage(t("没得到清晰的步骤，原文还在。可以自己分行填写。"));
      } else {
        entry.steps = result.join("\n");
        setMessage(t("AI 建议已填入，确认保存前可以改动或删掉。"));
      }
    } catch (error) {
      setMessage(modelFailureNotice(modelFailurePhase(error), "plan") ||
        t("还没拿到计划，可能已消耗额度。原文还在，可以手动填写。"));
    } finally {
      request.current = null;
      setPreview(null);
      redraw();
    }
  };
  const save = async () => {
    if (entry.saving || request.current || preview || writeBlock || !title || title.length > 80 ||
        !rows || (steps && !enabled)) return;
    const draft = { title, status: "backlog", ...(projectId && { projectId }), ...(workspaceId && { workspaceId }),
      ...(entry.dueDate && { dueDate: entry.dueDate }), ...(steps && { plannedSteps: rows }) };
    entry.saving = true;
    redraw();
    try {
      const { data: task } = await createManualCard(entry.slot, draft, board);
      edit({ title: "", steps: "", dueDate: "", expanded: false });
      await onCreated(task);
    } catch (error) {
      pushToast(error.message, "error");
    } finally {
      entry.saving = false;
      for (const notify of entry.listeners) notify();
    }
  };
  const titleLabel = t("记一件事");
  return h("section", { className: "sk-personal-capture", "aria-label": titleLabel },
    h("div", { className: "sk-capture-line" },
      h("input", { ref: inputRef, className: "sk-input", type: "text", "aria-label": titleLabel, value: entry.title,
        placeholder: t("记一件事，例如周二出差前订好酒店"), disabled: busy,
        onPaste: event => {
          if (busy || title || steps || !enabled) return;
          const text = event.clipboardData?.getData("text/plain");
          if (!text || !/[\r\n]/.test(text.trim())) return;
          // Preserve the whole paste for review, even when it is too long.
          const [first, ...rest] = text.trim().split(/\r?\n/);
          event.preventDefault();
          edit({ title: first, expanded: true, steps: rest.join("\n") });
        },
        onChange: event => edit({ title: event.target.value }),
        onKeyDown: event => {
          if (event.key !== "Enter" || event.repeat || event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault();
          if (!entry.expanded && !steps) save();
        } }),
      enabled && h("button", { type: "button", className: "sk-text", "aria-expanded": entry.expanded, disabled: busy,
        onClick: () => edit({ expanded: !entry.expanded }) },
        entry.expanded ? t("收起步骤") : steps ? t("查看步骤") : t("列步骤")),
      h("button", { type: "button", className: "sk-btn primary", onClick: save, disabled: busy || !!preview || !!writeBlock ||
          !title || title.length > 80 || !rows || (!!steps && !enabled) },
        entry.saving ? t("创建中…") : entry.slot.current?.uncertain ? t("核对并重试创建") : steps ? t("保存任务和步骤") : t("记下来"))),
    (title || steps || entry.dueDate) && h("div", { className: "sk-capture-options" },
      h("span", null, t("到期日")),
      [0, 1].map(offset => {
        const value = relativeDueDate(offset);
        const selected = entry.dueDate === value;
        return h("button", { type: "button", className: "sk-text", key: offset, disabled: busy, "aria-pressed": selected,
          onClick: () => {
            const date = relativeDueDate(offset);
            edit({ dueDate: entry.dueDate === date ? "" : date });
          } }, offset ? t("明天") : t("今天"));
      }),
      entry.dueDate && h("button", { type: "button", className: "sk-text", disabled: busy,
        "aria-label": t("清除到期日"), onClick: () => edit({ dueDate: "" }) }, entry.dueDate, " ×"),
      destination && h("small", null, t("保存到「{0}」", [destination]))),
    firstUse && enabled && !entry.title && !entry.steps && !entry.expanded && !entry.dueDate && !busy &&
      h("div", { className: "sk-capture-options sk-starter" }, h("span", null, t("试填示例，保存前可修改")),
        [[t("准备周日读书会"), t("确认场地和人数"), t("发出邀请"), t("整理讨论提纲")],
          [t("更新个人主页"), t("挑选近期作品"), t("改写个人介绍"), t("检查手机上的排版")]].map(([name, ...items]) =>
          h("button", { type: "button", key: name, className: "sk-text", onClick: () => {
            edit({ title: name, steps: items.join("\n"), expanded: true });
            inputRef.current?.focus();
            inputRef.current?.select();
          } }, name))),
    title.length > 80 && h("small", { role: "alert" }, t("请把标题缩短到 80 个字符以内。")),
    entry.expanded && h("div", { className: "sk-capture-plan" },
      h("label", null, t("每行一个步骤，最多 5 步。保存后可逐项勾选。"),
        h("textarea", { className: "sk-textarea", value: entry.steps, rows: 3, disabled: busy, "aria-label": t("计划步骤"),
          onChange: event => edit({ steps: event.target.value }) })),
      secret && h("small", { role: "alert" }, t("这段文字可能含有密码或令牌，请先移除。")),
      !steps && canAsk && !preview && h("button", { type: "button", className: "sk-btn", disabled: busy || !title || title.length > 80,
        onClick: () => setPreview({ entry, receiver, input: personalPlanPrompt(title) }) }, t("AI 帮我列步骤")),
      aiCurrent && h(React.Fragment, null,
        h(ProjectModelNotice, { host, receiver: preview.receiver }),
        h("pre", { className: "sk-retro-prompt" }, preview.input),
        h("div", { className: "sk-inline-actions" }, request.current
          ? h("button", { type: "button", className: "sk-btn", onClick: () => request.current?.abort() }, t("停止请求"))
          : h(React.Fragment, null,
            h("button", { type: "button", className: "sk-btn primary", onClick: ask }, t("发送这一次")),
            h("button", { type: "button", className: "sk-btn", onClick: () => setPreview(null) }, t("取消"))))),
      message && h("p", { role: "status" }, message)),
    !rows && h("small", { role: "alert" }, t("请保留最多 5 个不同的步骤，每步不超过 60 个字符。")),
    writeBlock && h("small", { role: "status" }, writeBlock));
}
