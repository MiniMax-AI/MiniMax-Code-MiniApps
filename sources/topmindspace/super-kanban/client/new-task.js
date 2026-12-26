function NewTaskModal({ board, host, writeBlock, onRetryWrite, createSlot, defaultStatus, defaultTitle = "", defaultSteps = "", defaultDue = "", workspaces, projects, defaultProjectId, defaultWorkspaceId, fromProjectCard, sessionId, sessionTitle, onClose, onCreate, pushToast, idea, latestIdea = idea, onIdeaRefresh }) {
  const [title, setTitle] = React.useState(() => idea ? prefillTaskTitle(idea.text) : defaultTitle);
  const [steps, setSteps] = React.useState(defaultSteps);
  const planned = steps.trim() ? personalPlanLines(steps) : [];
  const invalidTitle = title.trim().length > TEXT_LIMITS.title;
  const [goal, setGoal] = React.useState("");
  const [acceptanceCriteria, setAcceptanceCriteria] = React.useState("");
  const [tagText, setTagText] = React.useState("");
  const { tags, invalid: invalidTags } = parseTaskTags(tagText);
  const [status, setStatus] = React.useState(defaultStatus || "backlog");
  const closedPlan = !!planned?.length && status === "done";
  const invalidPlan = !planned || closedPlan || (!!planned.length && !board?.capabilities?.personalPlan);
  const [priority, setPriority] = React.useState("P2");
  // Keep the suggestion tied to the selected project, never to a previous
  // board filter. A deliberate workspace choice (including none) takes priority.
  const projectWorkspace = id => {
    const project = id && projects.find(item => item.id === id && !item.archived);
    return workspaces?.find(item => item.id === project?.workspaceId && item.included !== false)?.id || "";
  };
  const [workspace, setWorkspace] = React.useState(() => ({
    id: fromProjectCard ? projectWorkspace(defaultProjectId) : defaultWorkspaceId, manual: false,
  }));
  const workspaceId = workspace.id;
  const setWorkspaceId = id => setWorkspace({ id, manual: true });
  const updatePlanning = patch => {
    if (fromProjectCard && patch.projectId !== undefined && !workspace.manual)
      setWorkspace({ id: projectWorkspace(patch.projectId), manual: false });
    setPlanning(value => ({ ...value, ...patch }));
  };
  const [planning, setPlanning] = React.useState({ projectId: defaultProjectId, dueDate: defaultDue, notes: idea?.text || "" });
  // DSH can reuse the right pane when switching conversations. This form owns its opening source.
  const source = React.useRef({ id:sessionId || "", label:sessionTitle || sessionId || "" }).current;
  const [linkSource, setLinkSource] = React.useState(Boolean(source.id));
  const draftSessionId = linkSource ? source.id : "";
  const linkedCard = React.useMemo(() => source.id && board?.tasks?.some(task => reviewedNativeLink(task, source.id)),
    [board?.tasks, source]);
  const [saving, setSaving] = React.useState(false);
  const [reviewedText, setReviewedText] = React.useState(() => idea?.text || "");
  const [blocked, setBlocked] = React.useState(null);
  const [refreshing, setRefreshing] = React.useState(false);
  const [confirmDiscard, setConfirmDiscard] = React.useState(false);
  // Compare with what actually opened (column, quick-capture title, project, idea),
  // not empty defaults. Reverting every edit should restore normal one-step dismissal.
  const draftFields = [title, steps, goal, acceptanceCriteria, tagText, status, priority, workspaceId,
    planning.projectId, planning.dueDate, planning.notes, linkSource];
  const openingFields = React.useRef(draftFields);
  const dirty = draftFields.some((value, index) => value !== openingFields.current[index]);
  const confirming = React.useRef(false);
  const keepButton = React.useRef(null);
  const lastField = React.useRef(null);
  const restoreFocus = React.useRef(false);
  const checking = React.useRef(false);
  const confirmedWrite = React.useRef(false);
  const formSlot = React.useRef(null);
  const createIntent = createSlot || formSlot;
  const liveRef = React.useRef(latestIdea);
  const inheritedText = React.useRef(idea?.text || "");
  const recoveryRef = React.useRef(null);
  React.useLayoutEffect(() => { liveRef.current = latestIdea; }, [latestIdea]);
  const unavailable = Boolean(idea && (!latestIdea || latestIdea.done ||
    (idea.createdAt && latestIdea.createdAt && idea.createdAt !== latestIdea.createdAt) ||
    (blocked?.missing && blocked.revision === latestIdea.updatedAt)));
  const stale = Boolean(idea && !unavailable && blocked && blocked.revision === latestIdea?.updatedAt);
  // Pin changes advance the revision without changing the reviewed content. A revert to
  // the opening text, on the other hand, is a real edit after a different version was accepted.
  const needsReview = Boolean(idea && !unavailable && latestIdea.text !== reviewedText);
  const cannotPromote = unavailable || stale || needsReview;
  const review = (adopt) => {
    if (!needsReview || stale || savingRef.current || liveRef.current !== latestIdea) return;
    if (adopt) {
      const previous = inheritedText.current, text = latestIdea.text;
      setTitle((value) => value === prefillTaskTitle(previous) ? prefillTaskTitle(text) : value);
      setPlanning((value) => value.notes === previous ? { ...value, notes: text } : value);
      inheritedText.current = text;
    }
    setReviewedText(latestIdea.text);
  };
  const refreshIdea = async () => {
    if (!onIdeaRefresh || checking.current) return;
    checking.current = true; setRefreshing(true);
    try { await onIdeaRefresh(); }
    catch (cause) { pushToast(cause.message, "error"); }
    finally { checking.current = false; setRefreshing(false); }
  };
  const fullDraft = unavailable || writeBlock ? taskDraftText({ title, goal, acceptanceCriteria, tags: tagText, status, priority, workspaceId,
    ...planning, ...(steps && { [t("计划步骤")]: steps }), ...(draftSessionId ? { [t("来源会话")]: draftSessionId } : {}) }) : "";
  const copy = async () => {
    const ok = await copyToClipboard(fullDraft);
    if (!ok) { recoveryRef.current?.focus(); recoveryRef.current?.select(); }
    pushToast(ok ? t("{0}已复制", [t("未保存的任务草稿")]) : t("浏览器拦截了剪贴板，请手动复制"), ok ? "info" : "error");
  };
  const inputRef = React.useRef(null);
  const dialogRef = React.useRef(null);
  const savingRef = React.useRef(false);
  const idPrefix = React.useId();
  const titleId = `${idPrefix}-title`;
  const titleInputId = `${idPrefix}-title-input`;
  const goalInputId = `${idPrefix}-goal-input`;
  const criteriaInputId = `${idPrefix}-criteria-input`;
  const statusLabelId = `${idPrefix}-status-label`;
  const priorityLabelId = `${idPrefix}-priority-label`;
  const workspaceInputId = `${idPrefix}-workspace`;
  const missingWorkspace = Boolean(workspaceId && !(workspaces || []).some((item) => item.id === workspaceId));
  const missingProject = Boolean(planning.projectId && !(projects || []).some((item) => item.id === planning.projectId && !item.archived));
  const useWorkspacePills = !missingWorkspace && (workspaces || []).length > 0 && workspaces.length <= 6;
  const askToDiscard = () => {
    if (savingRef.current || confirming.current) return;
    confirming.current = true;
    setConfirmDiscard(true);
  };
  const keepEditing = () => {
    if (!confirming.current) return;
    confirming.current = false;
    restoreFocus.current = true;
    setConfirmDiscard(false);
  };
  React.useLayoutEffect(() => {
    if (confirmDiscard) keepButton.current?.focus();
    else if (restoreFocus.current) {
      restoreFocus.current = false;
      const field = lastField.current;
      (unavailable ? recoveryRef.current :
        field?.isConnected && field.getClientRects().length ? field : inputRef.current)?.focus({ preventScroll: true });
    }
  }, [confirmDiscard, unavailable]);
  const close = () => {
    if (savingRef.current) return;
    if (confirming.current) { keepEditing(); return; }
    if (unavailable) { recoveryRef.current?.focus(); return; }
    if (dirty) { askToDiscard(); return; }
    onClose();
  };
  useDialogFocus(dialogRef, close);
  useBodyScrollLock(dialogRef);

  const manualDraft = { title: title.trim(), goal: goal.trim(), acceptanceCriteria: acceptanceCriteria.trim(), status, priority,
    workspaceId: workspaceId || undefined, sessionId: draftSessionId || undefined, ...(tags.length ? { tags } : {}), ...(planned?.length ? { plannedSteps: planned } : {}), ...planning };
  const receipt = !idea && createIntent.current?.key === manualCardKey(manualDraft) ? createIntent.current : null;
  // A task already written after a lost response must still be allowed to replay its exact receipt.
  const sourceTaken = linkSource && linkedCard && !receipt?.uncertain;
  const invalidDestination = !receipt?.uncertain && (missingWorkspace || missingProject);
  const create = async () => {
    if (writeBlock || invalidTags || receipt?.blocked || sourceTaken || invalidPlan || invalidTitle || invalidDestination || !title.trim() || savingRef.current || confirmedWrite.current || confirming.current || cannotPromote ||
      (idea && liveRef.current !== latestIdea)) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const { data: task } = idea
        ? await command("idea.promote", { ...manualDraft, id: idea.id, expectedUpdatedAt: latestIdea.updatedAt, expectedCreatedAt: idea.createdAt })
        : await createManualCard(createIntent, manualDraft, board);
      confirmedWrite.current = true;
      await onCreate(task);
    } catch (cause) {
      if (confirmedWrite.current) { pushToast(cause.message, "error"); }
      else if (idea && (cause.status === 409 || cause.status === 404)) {
        const missing = cause.code === "not-found" && cause.message === t("找不到该灵感便签");
        const done = cause.code === "busy" && cause.message === t("请先将便签标为未完成");
        // A temporarily busy service is retryable even if the idea's revision hasn't changed.
        if (missing || done || cause.code === "revision-conflict") {
          setBlocked({ revision: latestIdea.updatedAt, missing: missing || done });
        } else { pushToast(t("创建失败：{0}", [cause.message]), "error"); }
        await refreshIdea(); // Never repeat the write automatically.
      } else { pushToast(t("创建失败：{0}", [cause.message]), "error"); }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return h(
    "div",
    { className: "sk-modal-mask", "data-window-drag-exclude": "", onMouseDown: (event) => {
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      if (!confirming.current) close();
    } },
    h(
      "div",
      {
        className: "sk-modal sk-task-form",
        ref: dialogRef,
        role: "dialog",
        "aria-modal": "true",
        "aria-labelledby": titleId,
        onKeyDown: (event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !isComposingKey(event)) {
            event.preventDefault();
            create();
          }
        },
      },
      h("h3", { id: titleId }, h(Icon, { name: "plus", size: 15 }), idea ? t("将灵感转为任务") : t("新建任务")),
      !confirmDiscard && writeBlock ? h(WriteNotice, { reason: writeBlock, retry: onRetryWrite },
        !unavailable && h("button", { type: "button", className: "sk-text", onClick: copy }, t("复制完整草稿"))) : null,
      // A fieldset's anonymous content box is not a reliable scrollport in Chromium.
      // Let a normal element scroll while the fieldset still natively locks every control.
      h("div", { className: "sk-modal-body", style: confirmDiscard ? { display: "none" } : undefined }, h(
        "fieldset",
        { disabled: saving || confirmDiscard, "aria-busy": saving || undefined,
          inert: inertProp(confirmDiscard), onFocusCapture: (event) => { lastField.current = event.target; },
          style: { border: 0, minWidth: 0, margin: 0, padding: 0, display: "flex", flex: "none", flexDirection: "column", gap: "inherit" } },
        host?.standalone ? !idea && h(CaptureTitle, { capture: host.captureCurrent, help: host.chatHelp, disabled: !!title || saving || !!receipt?.uncertain,
          onFill: (value) => setTitle((current) => current || value) }) :
        source.id && h("p", { className: "sub" }, linkSource ? t("关联后，扫描可补充会话待办和交付物；验收由你确认。") : t("独立任务不会随 DSH 会话自动更新。")),
        source.id ? h("div", { className: "sk-field" },
          h("label", { className: "sk-inline-actions", title: source.id },
            h("input", { type:"checkbox", checked:linkSource, disabled:saving || Boolean(receipt?.uncertain), "aria-describedby":idPrefix+"-source",
              onChange:event => setLinkSource(event.target.checked) }),
            t("关联会话：{0}", [source.label])),
          h("span", { id:idPrefix+"-source", className:"sk-note-tiny" },
            sourceTaken ? t("这条会话已有任务卡。取消勾选即可把这份草稿建为独立任务。") :
              !linkSource ? t("这张卡不会关联任何会话。") :
              source.id !== sessionId ? t("当前会话已切换，草稿仍关联上面这条会话。") :
              t("取消勾选可创建独立任务。"))) : null,
        receipt?.uncertain ? h("p", { role: "alert", className: "sk-error-detail" }, receipt.blocked
          ? t("无法确认原创建请求，请先返回看板核对。") : t("未收到创建确认。请用原草稿重试，不会重复建卡。")) : null,
        unavailable ? h("div", { className: "sk-edit-conflict" },
          h("p", { role: "alert" }, t("原便签已删除或已完成。草稿仍在，不会再创建任务。")),
          h("textarea", { className: "sk-textarea", ref: recoveryRef, readOnly: true, rows: 4,
            "aria-label": t("未保存的任务草稿"), value: fullDraft }),
          h("button", { type: "button", className: "sk-btn", onClick: copy }, t("复制完整草稿"))) :
        stale ? h("div", { className: "sk-edit-conflict" },
          h("p", { role: "alert" }, t("便签版本已变化，请刷新后再创建任务。")),
          h("button", { type: "button", className: "sk-btn", disabled: refreshing, onClick: refreshIdea }, t("刷新便签"))) :
        needsReview ? h("div", { className: "sk-edit-conflict" },
          h("p", { role: "alert" }, t("便签正文已更新，请核对新版后再创建任务。")),
          h("blockquote", null, latestIdea.text),
          h("div", { className: "sk-inline-actions" },
            h("button", { type: "button", className: "sk-btn", onClick: () => review(true) }, t("采用新版便签")),
            h("button", { type: "button", className: "sk-btn ghost", onClick: () => review(false) }, t("保留当前任务草稿")))) : null,
        h(
          "div",
          { className: "sk-field" },
          h("label", { htmlFor: titleInputId }, t("标题")),
          h("input", { ref: inputRef, id: titleInputId, className: "sk-input", "data-sk-initial-focus": true,
            value: title, maxLength: TEXT_LIMITS.title, placeholder: t("要做什么？"), onChange: (event) => setTitle(event.target.value),
            onKeyDown: (event) => event.key === "Enter" && !event.metaKey && !event.ctrlKey && !isComposingKey(event) && create() }),
        ),
        invalidTitle && h("small", { role: "alert" }, t("请把标题缩短到 80 个字符以内。")),
        defaultSteps && h("label", { className: "sk-field" }, t("计划步骤"),
          h("textarea", { rows: 3, className: "sk-textarea", value: steps, onChange: event => setSteps(event.target.value) }),
          invalidPlan && h("small", { role: "alert" }, closedPlan ?
            t("清单还有未完成的步骤，请选择其他状态，或先清空步骤。") : t("请保留最多 5 个不同的步骤，每步不超过 60 个字符。"))),
        invalidDestination && missingProject ? h("p", { role: "alert", className: "sk-error-detail" },
          t("原项目已不可用。请选择其他项目，或选择“未归属”。")) : null,
        h(TaskPlanningFields, { values: planning, update: updatePlanning, projects, datesOnly: true }),
        h("details", { className: "sk-new-planning", open: Boolean(idea) || undefined },
          h("summary", null, t("备注、目标与验收条件")),
          taskNotesField(planning.notes, updatePlanning),
          h(
            "div",
            { className: "sk-field" },
            h("label", { htmlFor: goalInputId }, t("目标 / 说明（可选）")),
            h("textarea", { id: goalInputId, className: "sk-textarea", value: goal, maxLength: TEXT_LIMITS.goal, rows: 2, placeholder: t("这项任务要实现什么？"), onChange: (event) => setGoal(event.target.value) }),
          ),
          h("div", { className: "sk-field" },
            h("label", { htmlFor: criteriaInputId }, t("验收条件（可选）")),
            h("textarea", { id: criteriaInputId, className: "sk-textarea", value: acceptanceCriteria, maxLength: TEXT_LIMITS.acceptanceCriteria, rows: 2,
              placeholder: t("写下可检查的结果或验证步骤"), onChange: (event) => setAcceptanceCriteria(event.target.value) }))),
        h("details", { className: "sk-new-planning sk-new-extras", open: (invalidTags || missingWorkspace) || undefined },
          h("summary", null, t("更多信息"),
            h("span", { className: "sk-note-tiny" }, [STATUS_META[status].label, priorityName(priority),
              workspaces?.find(w => w.id === workspaceId)?.title, tagText.trim()].filter(Boolean).join(" · "))),
          h(
            "div",
            { className: "sk-field" },
            h("span", { className: "sk-field-label", id: statusLabelId }, t("状态")),
            h(
              "div",
              { className: "sk-seg", role: "group", "aria-labelledby": statusLabelId },
              STATUS_ORDER.map((item) =>
                h(
                  "button",
                  { key: item, type: "button", "aria-pressed": status === item, className: status === item ? "on" : "", style: { "--tone": STATUS_META[item].tone }, onClick: () => setStatus(item) },
                  STATUS_META[item].label,
                ),
              ),
            ),
          ),
          h(
            "div",
            { className: "sk-row2" },
            h(
              "div",
              { className: "sk-field" },
              h("span", { className: "sk-field-label", id: priorityLabelId }, t("优先级")),
              h(
                "div",
                { className: "sk-seg", role: "group", "aria-labelledby": priorityLabelId },
                PRIORITY_ORDER.map((item) =>
                  h(
                    "button",
                    { key: item, type: "button", "aria-pressed": priority === item, className: priority === item ? "on" : "", style: { "--tone": PRIORITY_META[item].tone }, onClick: () => setPriority(item) },
                    priorityOption(item),
                  ),
                ),
              ),
            ),
            !host?.standalone && h(
              "div",
              { className: "sk-field" },
              useWorkspacePills
                ? h("span", { className: "sk-field-label" }, t("工作区（可选）"))
                : h("label", { htmlFor: workspaceInputId }, t("工作区（可选）")),
              useWorkspacePills
                ? h(OptionPills, {
                    label: t("工作区（可选）"),
                    value: workspaceId,
                    compact: true,
                    onChange: setWorkspaceId,
                    options: [
                      { value: "", label: t("不指定") },
                      ...(workspaces || []).map((workspace) => ({ value: workspace.id, label: workspace.title })),
                    ],
                  })
                : h(
                    "select",
                    { id: workspaceInputId, className: "sk-select sk-select-full", value: workspaceId, onChange: (event) => setWorkspaceId(event.target.value) },
                    h("option", { value: "" }, t("不指定")),
                    missingWorkspace ? h("option", { value: workspaceId, disabled: true }, t("原工作区（不可用）")) : null,
                    (workspaces || []).map((workspace) => h("option", { key: workspace.id, value: workspace.id }, workspace.title)),
                  ),
              invalidDestination && missingWorkspace ? h("span", { role: "alert", className: "sk-error-detail" },
                t("原工作区已不可用。请选择其他工作区，或选择“不指定”。")) : null,
            ),
          ),
          h(TaskTagField, { value: tagText, invalid: invalidTags, onChange: setTagText }),
        ),
      )),
      h(
        "div",
        { className: "sk-modal-foot" },
        confirmDiscard ? h("div", { className: "sk-inline-actions", role: "group", "aria-label": t("放弃草稿并关闭") },
          h("span", { className: "sk-note-tiny", role: "status" }, t("未保存的任务草稿")),
          h("button", { ref: keepButton, type: "button", className: "sk-btn primary", onClick: keepEditing }, t("继续编辑")),
          h("button", { type: "button", className: "sk-btn danger", onClick: () => {
            if (!confirming.current || savingRef.current) return;
            confirming.current = false; onClose();
          } }, t("确认放弃草稿"))) : h(React.Fragment, null,
          unavailable ? h("button", { type: "button", className: "sk-btn ghost", onClick: askToDiscard }, t("放弃草稿并关闭"))
            : h("button", { type: "button", className: "sk-btn ghost", onClick: close, disabled: saving }, t("取消")),
          h("button", { type: "button", className: "sk-btn primary", onClick: create,
            disabled: !!writeBlock || invalidPlan || invalidTitle || !title.trim() || invalidTags || receipt?.blocked || sourceTaken || invalidDestination || saving || confirmedWrite.current || cannotPromote }, saving ? t("创建中…") : receipt?.uncertain && !receipt.blocked ? t("核对并重试创建") : t("创建任务"))),
      ),
    ),
  );
}
