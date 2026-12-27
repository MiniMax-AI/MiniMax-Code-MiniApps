function continuePurposes() {
  return {
    continue: [t("继续执行"), t("推进未完成项，验证变更并汇报结果。")],
    unblock: [t("排查阻塞"), t("定位首要阻塞并验证修复。需要用户决定时列出具体选择。")],
    verify: [t("验收产出"), t("按验收条件检查现有产物，逐项说明通过、失败或无法验证的依据。")],
    handoff: [t("整理交接"), t("整理已完成工作、约束、剩余事项和可复用产物，供下一会话接手。")],
  };
}

/** Host 未就绪时的本地模板（0 token），保证「继续任务」可用。 */
function localContinuePrompt(task, purpose, sessionId, issueFocus) {
  if (issueFocus) {
    return [t("任务：{0}", [issueFocus.title]), "", t("待处理问题："), issueFocus.issue.text, "",
      t("只处理上面这个问题。先说明怎么核实，再提出处理步骤和验证方法；缺少信息时先问我。")].join("\n");
  }
  const goal = goalInfoOf(task);
  const facts = keyFactsOf(task);
  const issues = Array.isArray(task.issues) ? task.issues : [];
  const work = continuationWork(task);
  const nextSteps = work.suggestions;
  const session = sessionContextOf(task);
  const subtasks = subtasksOf(task);
  const done = subtasks.filter((item) => item.done).length;
  const purposes = continuePurposes();
  const [, intro] = purposes[purpose] || purposes.continue;
  const lines = [intro, ""];
  lines.push(t("继续任务：") + (task.title || t("未命名任务")));
  lines.push(...continuationCaution(task, t));
  if (task.dueDate) lines.push(t("卡片到期日 · {0}", [task.dueDate]));
  if (goal && goal.text) lines.push(t("目标：") + goal.text);
  if (task.acceptanceCriteria) lines.push("", t("## 验收条件"), task.acceptanceCriteria);
  if (task.notes) {
    // Match the host draft when offline. Preserve the initial constraints
    // and the most recent progress appended from another conversation.
    const notes = task.notes.length <= 500 ? task.notes :
      task.notes.slice(0, 197).replace(/[\uD800-\uDBFF]$/, "") + "…\n" + task.notes.slice(-301).replace(/^[\uDC00-\uDFFF]/, "");
    lines.push("", t("## 备注"), notes);
  }
  if (subtasks.length && !hasPendingSessionTurn(task) && !boundedTodoProgress(task) && !task.lockedFields?.includes("progress")) {
    lines.push(t("当前进度：{0}/{1} 个子任务完成（{2}%）", [done, subtasks.length, progressOf(task)]));
  } else lines.push(t("当前进度：") + taskProgressLabel(task));
  if (facts.length) {
    lines.push(t("关键事实："));
    for (const fact of facts.slice(0, 5)) lines.push(`- ${fact.text}${fact.sessionId && fact.seq ? t("（会话 {0} #{1}）", [fact.sessionId, fact.seq]) : ""}`);
  }
  if (issues.length) {
    lines.push(t("待解决问题："));
    for (const issue of issues.slice(0, 3)) lines.push("- " + issue.text);
  }
  if (nextSteps.length) {
    lines.push(t("下一步："));
    for (const step of nextSteps.slice(0, 5)) lines.push("- " + step);
  }
  const pending = boundedTodoProgress(task)?.historical ? [] : subtasks.filter((item) => !item.done);
  if (pending.length) {
    lines.push("", t("## 未完成子任务（{0} 项）", [pending.length]), ...pending.slice(0, 8).map((item) => `- ${item.text}`));
  }
  const artifacts = artifactsOf(task);
  const main = primaryArtifactOf(artifacts);
  const related = [main, ...artifacts.filter((item) => item !== main)].filter((item) => item?.path).slice(0, 4);
  if (related.length) {
    lines.push("", t("## 交付物与修改记录"));
    for (const item of related) lines.push(`- ${item.path}${item.missing ? t("（当前不可用）") : ""}${item.sessionId ? t(" · 会话 {0}{1}", [item.sessionId, item.seq ? ` #${item.seq}` : ""]) : ""}`);
  }
  if (sessionId) lines.push(t("来源会话：{0}（{1}）", [task.sessions?.find((item) => item.id === sessionId)?.title || session.title, sessionId]));
  lines.push("", t("保留现有约束。完成后说明实际产出、验收结果和仍需处理的事项。"));
  return lines.join("\n");
}

// The row, menu or drawer can disappear independently of an edited continuation.
function continuationSource(snapshot, live) {
  const sameTask = live?.id === snapshot.id && (live.createdAt ?? null) === (snapshot.createdAt ?? null);
  return { task: sameTask && !live.archived ? live : snapshot, unavailable: !sameTask || Boolean(live.archived) };
}

/** 「继续此任务」弹窗：模板提示词可编辑 → 放入会话 / 新会话 / 复制。 */
function continuationOption(item, items, primary) {
  const label = item.title || item.id;
  if (!items.some(row => row.id !== item.id && (row.title || row.id) === label)) return label;
  if (item.id === primary) return label + " · " + t("主会话");
  const end = item.id.slice(-6);
  const suffix = items.some(row => row.id !== item.id && row.id.endsWith(end)) ? item.id : "…" + end;
  return label + " · " + suffix;
}

function ContinueTaskModal({ task, unavailable = false, initialTarget, initialPurpose, initialSessionId, issueFocus, ctxProps, workspaces, pushToast, feedback, returnFocus, onClose, onDone, expectedRoute = null, onRefreshRoute }) {
  const host = (ctxProps && ctxProps.host) || {};
  const standalone = host.standalone === true;
  const [placementResult, setPlacementResult] = React.useState("");
  const session = sessionContextOf(task);
  const workspaceOptions = (workspaces || []).filter((item) => !item.synthetic || item.id === task.workspaceId);
  const sessions = task.sessions?.length ? task.sessions : session.sessionId ? [{ id: session.sessionId, title: session.title }] : [];
  const [target, setTarget] = React.useState(initialTarget === "newSession" || !session.sessionId ? "newSession" : "session");
  const [purpose, setPurpose] = React.useState(initialPurpose || "continue");
  const [optionsExpanded, setOptionsExpanded] = React.useState(null);
  const [selectedId, setSelectedId] = React.useState(() => initialSessionId || session.sessionId || sessions[0]?.id || "");
  const [requestedWorkspace, setWorkspaceId] = React.useState(() => task.workspaceId || (workspaceOptions.length === 1 ? workspaceOptions[0].id : ""));
  const [lostSession, setLostSession] = React.useState(false);
  const [lostWorkspace, setLostWorkspace] = React.useState(false);
  const [prompt, setPrompt] = React.useState("");
  // The copy-only export has an independent editor. Switching between it
  // and the host draft never copies the user's private edits across.
  const [portable, setPortable] = React.useState(false);
  const [handoff, setHandoff] = React.useState(null);
  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState("");
  const [note, setNote] = React.useState("");
  const [suggestion, setSuggestion] = React.useState(null);
  const [undoDraft, setUndoDraft] = React.useState(null);
  const [templateRevision, setTemplateRevision] = React.useState(0);
  const draftRef = React.useRef(null);
  const suggestionRef = React.useRef(null);
  const polishAbortRef = React.useRef(null);
  const mountedRef = React.useRef(true);
  const [confirmClose, setConfirmClose] = React.useState(false);
  const keepButton = React.useRef(null);
  const returnToDraft = React.useRef(false);
  // Synchronous guards also cover a queued key/click before React repaints.
  const lifecycle = React.useRef({ confirming: false, placing: false, closed: false, unknown: false });
  const draftMemory = React.useRef({ text: "", template: "", undoEdited: false, proposal: false });
  const handoffEdited = handoff && handoff.text !== handoff.initial;
  const switchDraft = () => {
    if (busy || lifecycle.current.confirming || lifecycle.current.placing || lifecycle.current.closed) return;
    if (!portable && !handoffEdited) {
      const text = portableHandoff(task, t, insightSource);
      setHandoff({ text, initial: text, updatedAt: task.updatedAt });
    }
    lifecycle.current.portable = !portable;
    setPortable(!portable);
  };
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      polishAbortRef.current?.abort();
    };
  }, []);
  const chosenSession = sessions.find((item) => item.id === selectedId);
  const chosenWorkspace = workspaceOptions.find((item) => item.id === requestedWorkspace);
  const missingSession = lostSession || Boolean(selectedId && !chosenSession);
  const missingWorkspace = lostWorkspace || Boolean(requestedWorkspace && !chosenWorkspace);
  const destinationLost = target === "session" ? missingSession : missingWorkspace;
  const sessionId = missingSession ? undefined : chosenSession?.id;
  const workspaceId = missingWorkspace ? "" : chosenWorkspace?.id || "";
  const hasDestination = standalone ? !!host.appendDraft && placementResult !== "unknown" : target === "newSession" ? Boolean(workspaceId) : Boolean(sessionId);
  const destinationKey = hasDestination ? target + ":" + (target === "session" ? sessionId : workspaceId) : "";
  const currentDestination = React.useRef(destinationKey);
  React.useLayoutEffect(() => {
    currentDestination.current = destinationKey;
    if (!standalone) setPlacementResult("");
  }, [destinationKey, standalone]);
  React.useLayoutEffect(() => {
    if (selectedId && !chosenSession) setLostSession(true);
    if (requestedWorkspace && !chosenWorkspace) setLostWorkspace(true);
  }, [selectedId, Boolean(chosenSession), requestedWorkspace, Boolean(chosenWorkspace)]);
  React.useLayoutEffect(() => { if (destinationLost) setOptionsExpanded(true); }, [destinationLost]);
  const expanded = optionsExpanded ?? !hasDestination;
  const purposeOptions = continuePurposes();
  const destination = target === "newSession"
    ? [t("新会话"), workspaceId && continuationOption(chosenWorkspace, workspaceOptions)].filter(Boolean).join(" · ")
    : sessionId ? continuationOption(chosenSession, sessions, session.sessionId) : t("请选择目标会话");
  // Once the original source disappears, never silently retarget this open draft
  // to a restored/reused ID. A fresh opening can use the restored card.
  const lostSource = React.useRef(false);
  const [linkConflict, setLinkConflict] = React.useState(false);
  const [issueUnverified, setIssueUnverified] = React.useState(false);
  // A task revision is conservative on purpose: removing and re-adding an
  // identical manual issue must never redirect an already reviewed draft.
  const issueChanged = issueFocus && (task.createdAt !== issueFocus.createdAt || task.updatedAt !== issueFocus.updatedAt ||
    !task.issues?.some(issue => issue.text === issueFocus.issue.text));
  const copyOnly = unavailable || lostSource.current || linkConflict || issueUnverified || issueChanged;
  const blockIssue = () => { lostSource.current = true; setIssueUnverified(true); };
  const verifyIssue = async (signal) => {
    const { issue, createdAt, updatedAt } = issueFocus;
    const res = await command("task.continuePrompt", { id: task.id, target, sessionId, issueFocus: { issue, createdAt, updatedAt } }, signal);
    const proof = res?.data || res;
    // Older services ignore the selector and return a general task prompt. It
    // is never displayed or placed (including after the confirmation click).
    return proof?.verifiedIssue === issue.text && proof.taskId === task.id && proof.createdAt === createdAt &&
      proof.updatedAt === updatedAt && proof.target === target && (target !== "session" || (proof.sessionId && proof.sessionId === sessionId));
  };
  React.useLayoutEffect(() => {
    if (!unavailable && !issueChanged) return;
    lostSource.current = true;
    polishAbortRef.current?.abort();
    setBusy((value) => value === "polish" ? "" : value);
  }, [unavailable, issueChanged]);
  const dirtyRef = React.useRef(false);
  const promptKeyRef = React.useRef("");

  const writeTemplate = (text) => {
    draftMemory.current.text = draftMemory.current.template = text;
    setPrompt(text);
  };
  const writeEdit = (text) => {
    draftMemory.current.text = text;
    dirtyRef.current = text !== draftMemory.current.template;
    setPrompt(text);
  };
  const rememberForUndo = () => {
    draftMemory.current.undoEdited = dirtyRef.current;
    setUndoDraft(draftMemory.current.text);
  };
  const forgetUndo = () => { draftMemory.current.undoEdited = false; setUndoDraft(null); };
  const showSuggestion = (value) => { draftMemory.current.proposal = Boolean(value); setSuggestion(value); };
  const finishClose = () => {
    if (lifecycle.current.closed) return;
    lifecycle.current.closed = true;
    polishAbortRef.current?.abort();
    onClose();
  };

  React.useEffect(() => {
    if (copyOnly || destinationLost) {
      // Preserve the reviewed draft; do not generate a template for another destination.
      // A refresh can win the race against the very first template response.
      if (!dirtyRef.current && !draftMemory.current.text) writeTemplate(localContinuePrompt(task, purpose, sessionId, issueFocus));
      setLoading(false);
      setNote("");
      return undefined;
    }
    const key = `${task.id}:${task.updatedAt}:${target}:${purpose}:${sessionId}:${templateRevision}`;
    if (dirtyRef.current) {
      setLoading(false);
      setNote(t("已保留编辑。请核对草稿与当前用途和目标。"));
      return undefined;
    }
    if (promptKeyRef.current === key) return undefined;
    const controller = new AbortController();
    setLoading(true);
    setNote("");
    const request = inboxRequest(signal => issueFocus ? verifyIssue(signal) :
      command("task.continuePrompt", { id: task.id, target, purpose, sessionId, destinationInEditor: !standalone }, signal), controller.signal, 5000);
    request.then((res) => {
        if (controller.signal.aborted || lostSource.current) return;
        if (issueFocus) {
          if (res !== true) blockIssue();
          if (!dirtyRef.current) writeTemplate(localContinuePrompt(task, purpose, sessionId, issueFocus));
          promptKeyRef.current = key;
          return;
        }
        const data = (res && res.data) || res || {};
        const text = typeof data.prompt === "string" ? data.prompt : "";
        promptKeyRef.current = key;
        if (dirtyRef.current) return;
        // The board can know about a pending reply before the server has
        // scanned it. Never replace the user's own draft for a live update.
        const extra = task.pendingSessions?.length || task.runningSessions || data.isLive ?
          continuationCaution(task, t, data).filter(line => !text.includes(line)) : [];
        writeTemplate(text ? [text, ...extra].join("\n") : localContinuePrompt(task, purpose, sessionId));
        if (!text) setNote(t("已用当前任务内容生成草稿。"));
      })
      .catch(() => {
        if (controller.signal.aborted || lostSource.current || dirtyRef.current) return;
        promptKeyRef.current = key;
        writeTemplate(localContinuePrompt(task, purpose, sessionId, issueFocus));
        if (issueFocus) blockIssue();
        else setNote(t("已用当前任务内容生成草稿。"));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [target, purpose, task.id, task.updatedAt, sessionId, workspaceId, templateRevision, copyOnly, destinationLost, issueFocus]);

  const restoreTemplate = () => {
    if (lifecycle.current.confirming || lifecycle.current.placing) return;
    rememberForUndo();
    showSuggestion(null);
    dirtyRef.current = false;
    setTemplateRevision((value) => value + 1);
    draftRef.current?.focus();
  };
  const replaceDraft = (text) => {
    if (lifecycle.current.confirming || lifecycle.current.placing) return;
    writeEdit(text);
    setNote("");
    showSuggestion(null);
    draftRef.current?.focus();
  };

  const copy = async () => {
    if (!!lifecycle.current.portable !== portable || lifecycle.current.confirming || lifecycle.current.closed) return;
    const ok = await copyToClipboard(portable ? handoff.text : prompt);
    if (!ok) { draftRef.current?.focus(); draftRef.current?.select?.(); }
    pushToast(ok ? t("提示词已复制") : t("浏览器拦截了剪贴板，请手动选择文本复制"), ok ? "info" : "error");
    return ok;
  };
  const toastCopiedOrManual = async (text) => {
    const copied = await copyToClipboard(prompt);
    pushToast(copied ? text + t("，提示词已复制") : text + t("，请手动复制提示词"), copied ? "info" : "error");
    return copied;
  };

  const polish = async () => {
    if (issueFocus || lifecycle.current.portable || lostSource.current || lifecycle.current.confirming || lifecycle.current.placing || lifecycle.current.closed || !prompt.trim()) return;
    polishAbortRef.current?.abort();
    const controller = new AbortController();
    polishAbortRef.current = controller;
    setBusy("polish");
    setNote("");
    showSuggestion(null);
    try {
      const res = await command("task.polishPrompt", { id: task.id, prompt, expectedRoute }, controller.signal);
      if (controller.signal.aborted || !mountedRef.current) return;
      const data = (res && res.data) || res || {};
      const text = typeof data.prompt === "string" ? data.prompt : "";
      if (data.polished === true && text && text.trim() !== prompt.trim()) {
        showSuggestion({ text, base: prompt });
        setNote(t("润色稿已生成，可先查看。"));
      } else if (data.polished === true) {
        setNote(t("润色稿与原稿相同。"));
      } else {
        setNote(data.message || t("AI 未启用或不可用，已保留原文"));
      }
    } catch (cause) {
      if (controller.signal.aborted || !mountedRef.current) return;
      setNote(t("润色失败，保留原文：") + cause.message);
      if (cause.code === "route-changed") void onRefreshRoute?.();
    } finally {
      if (polishAbortRef.current === controller) polishAbortRef.current = null;
      if (mountedRef.current && !controller.signal.aborted) setBusy("");
    }
  };

  const place = async () => {
    if (lifecycle.current.portable || lifecycle.current.handoffEdited || destinationKey !== currentDestination.current || prompt !== draftMemory.current.text) return;
    if (copyOnly || lostSource.current || lifecycle.current.confirming || lifecycle.current.placing || lifecycle.current.closed || lifecycle.current.unknown || loading || busy || !hasDestination || !prompt.trim()) return;
    lifecycle.current.placing = true;
    setBusy("place");
    const stillSelected = () => !lostSource.current && currentDestination.current === destinationKey;
    try {
      // Re-read at the action boundary; the board can lag another window.
      if (issueFocus) {
        let verified = false;
        try { verified = await inboxRequest(verifyIssue, null, 5000); } catch { /* unavailable means copy only */ }
        if (!mountedRef.current || !stillSelected()) return;
        if (!verified) { blockIssue(); return; }
      }
      if (standalone) {
        const result = await appendReviewedDraft(host, prompt);
        if (!mountedRef.current) return;
        if (result === "applied") {
          pushToast(t("已追加到对话草稿，尚未发送。"), "info");
          finishClose();
          onDone?.();
        } else {
          lifecycle.current.unknown = result === "unknown";
          setPlacementResult(result);
        }
        return;
      }
      // DSH can mount the destination asynchronously. A post-navigation check
      // cannot undo a draft written to a session that the card no longer owns.
      // An accepted normal navigation may unmount its originating global page.
      const mayPlace = () => (!issueFocus || mountedRef.current) && lifecycle.current.placing &&
        !lifecycle.current.closed && !lifecycle.current.confirming && stillSelected();
      if (target === "newSession") {
        const placement = await host.prepareSession?.(workspaceId, prompt, mayPlace);
        if (placement?.reason === "superseded" || !stillSelected()) return;
        if (placement?.result === "preserved") {
          setPlacementResult("preserved");
          return;
        }
        if (!placement?.sessionId || placement.result !== "applied") {
          await toastCopiedOrManual(t("未能确认草稿放置"));
          return;
        }
        if (issueFocus) {
          // An issue draft is deliberately narrower than a task hand-off:
          // placing text must not change task ownership or audit history.
          pushToast(t("提示词已放入输入框，确认后发送"), "info");
          finishClose();
          onDone?.();
          return;
        }
        try {
          await command("task.linkSession", { id: task.id, sessionId: placement.sessionId, continuation: true, expectedUpdatedAt: task.updatedAt });
          if (!stillSelected()) return;
          pushToast(t("草稿已放入，续做会话已关联"), "info");
        } catch (cause) {
          if (!stillSelected()) return;
          if (cause.status === 404 || cause.status === 409) {
            // The host already has the draft, but the card changed before the SSE refresh.
            lostSource.current = true;
            setLinkConflict(true);
            return;
          }
          pendingHandoff = { id: task.id, title: task.title, targetId: placement.sessionId, expectedUpdatedAt: task.updatedAt, expires: Date.now() + 15 * 60_000 };
          pushToast(t("草稿已放入。打开新会话的看板可重试关联：") + cause.message, "error");
        }
        finishClose();
        onDone?.();
        return;
      }
      const result = host.placeDraft ? await host.placeDraft(sessionId, prompt, mayPlace) : { ok: false, reason: "missing" };
      if (result?.reason === "superseded") return; // do not copy or notify after another navigation
      if (!stillSelected()) return;
      if (result && result.ok) {
        const state = result.result;
        if (state === "applied") {
          pushToast(t("提示词已放入输入框，确认后发送"), "info");
          finishClose();
          onDone?.();
        } else if (state === "preserved") {
          await toastCopiedOrManual(t("输入框已有草稿，已保留原草稿"));
        } else {
          await toastCopiedOrManual(t("会话输入框未就绪"));
        }
        return;
      }
      await toastCopiedOrManual(t("会话联动不可用"));
    } catch (cause) {
      if (stillSelected()) pushToast(t("放入会话失败：") + cause.message, "error");
    } finally {
      lifecycle.current.placing = false;
      if (mountedRef.current && !lifecycle.current.closed) setBusy("");
    }
  };

  const copyPrimary = standalone && (copyOnly || preferCopyDraft(host, placementResult));
  const disabled = copyOnly || !!handoffEdited || loading || !!busy || !prompt.trim() || !hasDestination;
  const polishTooLong = prompt.trim().length > PROMPT_POLISH_LIMIT;
  const dialogRef = React.useRef(null);
  const titleId = React.useId();
  const keepEditing = () => {
    if (!lifecycle.current.confirming || lifecycle.current.closed) return;
    lifecycle.current.confirming = false;
    returnToDraft.current = true;
    setConfirmClose(false);
  };
  const close = () => {
    if (lifecycle.current.placing || lifecycle.current.closed || lifecycle.current.confirming) return;
    // Restoring the template can leave the only copy of an edit in Undo; an
    // unused AI proposal is also recoverable until the user explicitly exits.
    if (lifecycle.current.handoffEdited || dirtyRef.current || draftMemory.current.undoEdited || draftMemory.current.proposal) {
      lifecycle.current.confirming = true;
      setConfirmClose(true);
    } else finishClose();
  };
  React.useLayoutEffect(() => {
    if (confirmClose) keepButton.current?.focus({ preventScroll: true });
    else if (returnToDraft.current) {
      returnToDraft.current = false;
      draftRef.current?.focus({ preventScroll: true });
    }
  }, [confirmClose]);
  useDialogFocus(dialogRef, () => lifecycle.current.confirming ? keepEditing() : close(), returnFocus);
  useBodyScrollLock(dialogRef);

  return h(
    "div",
    { className: "sk-modal-mask", "data-window-drag-exclude": "", onMouseDown: (event) => {
      if (event.target !== event.currentTarget) return;
      // Do not let the browser steal focus from Keep editing after the prompt opens.
      event.preventDefault();
      close();
    } },
    h(
      "div",
      {
        className: "sk-modal sk-continue-modal",
        ref: dialogRef,
        role: "dialog",
        "aria-modal": "true",
        "aria-labelledby": titleId,
        "aria-describedby": confirmClose ? titleId + "-discard" : undefined,
      },
      h("h3", { id: titleId }, h(Icon, { name: "play", size: 15 }), issueFocus ? t("起草处理方案") : t("继续此任务")),
      h(
        "div",
        { className: "sk-modal-body", style: confirmClose ? { display: "none" } : undefined, inert: inertProp(confirmClose) },
        h("div", { className: "sk-continue-heading" },
          h("p", { className: "sk-continue-task-name" }, task.title),
          !issueFocus && (!copyOnly || portable || handoff) && h("button", { type: "button", className: "sk-text",
            onClick: switchDraft, disabled: !!busy }, portable ? t("返回原草稿") : t("换工具续做"))),
        portable ? h(React.Fragment, null,
          h("p", { className: "sub" }, t("只用这张卡片整理交接。请删去私密信息后复制，粘贴到其他工具。不会自动发送。")),
          (copyOnly || task.updatedAt !== handoff.updatedAt) && h("p", { className: "sk-note-tiny", role: "status" },
            t("任务已变化，保留了这份交接稿。复制前请核对最新进展。")),
          h("label", { className: "sk-field sk-continue-draft-field" },
            h("span", { className: "sk-field-label" }, t("交接草稿")),
            h("textarea", { className: "sk-continue-textarea", ref: draftRef, "aria-label": t("交接草稿"),
              value: handoff.text, spellCheck: false, rows: 12, onChange: event => {
                if (lifecycle.current.confirming || !lifecycle.current.portable || lifecycle.current.closed) return;
                lifecycle.current.handoffEdited = event.target.value !== handoff.initial;
                setHandoff({ ...handoff, text: event.target.value });
              } })),
          h("p", { className: "sub" }, t("收到回复后，可用“粘贴回复建卡”提取进展，再选择这张任务卡。"))) :
        h(React.Fragment, null,
        copyOnly
          ? h("p", { className: "sk-note-tiny", role: "status" }, linkConflict
            ? t("草稿已放入新会话，但原任务已变更，未自动关联。你仍可在这里复制草稿。")
            : issueFocus ? t("未能核实原问题或任务版本。草稿仍可复制；请重新打开任务，确认问题后再放入会话。")
            : t("原任务已归档或移除。草稿仍可编辑和复制；要放入会话，请从恢复后的任务重新打开。"))
          : standalone ? h("p", { className: "sub", role: "status" }, draftResultMessage(placementResult, host))
          : h("p", { className: "sub" }, t("草稿会放入会话输入框，由你检查后发送。")),
        !copyOnly && destinationLost ? h("p", { className: "sk-note-tiny", role: "status" }, t("原目标已不可用，请重新选择。")) : null,
        !copyOnly && handoffEdited && hasDestination && h("div", { className: "sk-turn-pick" },
          h("span", { role: "status" }, t("交接稿有编辑。放入会话将关闭窗口，请先返回核对或放弃交接稿。")),
          h("button", { type: "button", className: "sk-btn danger", disabled: !!busy, onClick: () => {
            if (lifecycle.current.portable || lifecycle.current.confirming || lifecycle.current.placing || lifecycle.current.closed) return;
            lifecycle.current.handoffEdited = false;
            setHandoff(null);
            draftRef.current?.focus();
          } }, t("确认放弃交接稿"))),
        !copyOnly && standalone ? !issueFocus && h(OptionPills, {
          label: t("工作目的"), value: purpose, disabled: !!busy, onChange: setPurpose,
          options: Object.entries(purposeOptions).map(([value, [label]]) => ({ value, label })),
        }) : !copyOnly ? h("details", { className: "sk-continue-options", open: expanded, onToggle: (event) => {
          if (event.currentTarget.open !== expanded) setOptionsExpanded(event.currentTarget.open);
        } },
          h("summary", null,
            h("span", null, issueFocus ? t("放入位置") : t("用途与位置")),
            issueFocus ? h("small", null, destination) : h("small", null, purposeOptions[purpose]?.[0] || purposeOptions.continue[0], " · ", destination)),
          h("div", { className: "sk-continue-options-fields" },
            !issueFocus ? h("div", { className: "sk-field" },
              h("span", { className: "sk-field-label" }, t("工作目的")),
              h(OptionPills, {
                label: t("工作目的"),
                value: purpose,
                disabled: !!busy,
                onChange: (value) => setPurpose(value),
                options: Object.entries(purposeOptions).map(([value, [label]]) => ({ value, label })),
              })) : null,
            h("div", { className: "sk-field" },
              h("span", { className: "sk-field-label" }, t("放入位置")),
              h(
                "div",
                { className: "sk-continue-target", role: "group", "aria-label": t("提示词放入位置") },
                h(
                  "button",
                  { type: "button", "aria-pressed": target === "session", disabled: !!busy || !sessions.length, className: target === "session" ? "is-on" : "", onClick: () => setTarget("session") },
                  t("关联会话"),
                  h("small", null, sessionId ? continuationOption(chosenSession, sessions, session.sessionId) : t("暂无关联会话")),
                ),
                h(
                  "button",
                  { type: "button", "aria-pressed": target === "newSession", disabled: !!busy, className: target === "newSession" ? "is-on" : "", onClick: () => setTarget("newSession") },
                  t("新会话"),
                  h("small", null, issueFocus ? t("仅放入草稿，不关联任务") : t("放入后关联此任务")),
                ),
              )),
            target === "newSession" && workspaceOptions.length > 0 ? h("label", { className: "sk-field" },
              h("span", { className: "sk-field-label" }, t("目标工作区")),
              h("select", { className: "sk-select", value: workspaceId, disabled: !!busy, onChange: (event) => { setLostWorkspace(false); setWorkspaceId(event.target.value); } },
                h("option", { value: "", disabled: true }, t("选择工作区")),
                workspaceOptions.map((item) => h("option", { key: item.id, value: item.id }, continuationOption(item, workspaceOptions))))) : null,
            target === "newSession" && !workspaceOptions.length
              ? h("p", { className: "sk-note-tiny" }, t("暂无可用工作区，可先复制草稿。")) : null,
            target === "session" && (sessions.length > 1 || (!sessionId && sessions.length > 0)) ? h("label", { className: "sk-field" },
                h("span", { className: "sk-field-label" }, t("目标会话")),
                h("select", { className: "sk-select", value: sessionId || "", disabled: !!busy, onChange: (event) => { setLostSession(false); setSelectedId(event.target.value); } },
                  !sessionId ? h("option", { value: "", disabled: true }, t("请选择目标会话")) : null,
                  sessions.map((item) => h("option", { key: item.id, value: item.id }, continuationOption(item, sessions, session.sessionId))))) : null)) : null,
        h("label", { className: cx("sk-field", "sk-continue-draft-field", busy === "polish" && "is-polishing", loading && "is-loading"), "aria-busy": loading || busy === "polish" },
          h("span", { className: "sk-field-label" }, t("续做草稿")),
          h("textarea", {
              ref: draftRef,
              "data-sk-initial-focus": hasDestination ? "" : undefined,
              className: "sk-continue-textarea",
              "aria-label": t("继续任务的提示词"),
              value: prompt,
              readOnly: loading || busy === "place",
              placeholder: loading ? t("正在生成提示词…") : undefined,
              spellCheck: false,
              onKeyDown: (event) => {
                if (!isComposingKey(event) && (event.metaKey || event.ctrlKey) && event.key === "Enter" && !disabled) {
                  event.preventDefault();
                  if (!event.repeat) place();
                }
              },
              onChange: (event) => {
                if (lifecycle.current.confirming || lifecycle.current.placing || lifecycle.current.closed) return;
                writeEdit(event.target.value);
                forgetUndo();
              },
            })),
        !loading && (dirtyRef.current || undoDraft !== null) ? h("div", { className: "sk-inline-actions sk-continue-draft-tools" },
          dirtyRef.current && !copyOnly ? h("button", { type: "button", className: "sk-text", onClick: restoreTemplate, disabled: !!busy }, t("恢复模板")) : null,
          undoDraft !== null ? h("button", { type: "button", className: "sk-text", disabled: !!busy, onClick: () => {
            replaceDraft(undoDraft);
            forgetUndo();
          } }, t("撤销替换")) : null) : null,
        note ? h("div", { className: "sk-note-tiny", role: "status", "aria-live": "polite" }, note) : null,
        suggestion ? h("section", { className: "sk-continue-suggestion", "aria-label": t("AI 润色稿") },
          h("label", { className: "sk-field" },
            h("span", { className: "sk-field-label sk-suggestion-label" }, h(Icon, { name: "spark", size: 12 }), t("AI 润色稿")),
            h("textarea", { className: "sk-continue-textarea", readOnly: true, ref: suggestionRef, value: suggestion.text })),
          prompt.trim() !== suggestion.base.trim() ? h("p", { className: "sk-note-tiny" }, t("原稿已有新编辑。请核对两版内容后再替换。")) : null,
          h("div", { className: "sk-inline-actions" },
            h("button", { type: "button", className: "sk-btn", disabled: !!busy, onClick: () => {
              rememberForUndo();
              replaceDraft(suggestion.text);
            } }, t("使用润色稿")),
            h("button", { type: "button", className: "sk-text", onClick: () => {
              showSuggestion(null);
              setNote("");
              draftRef.current?.focus();
            } }, t("保留原稿")))) : null,
        feedback ? h("div", { className: "sk-note-tiny", role: "status" }, feedback) : null,
        !standalone && !issueFocus && !copyOnly && !suggestion && !polishTooLong && expectedRoute ? h("div",
          { className: "sk-note-tiny", style: { overflowWrap: "anywhere" } },
          t("点击润色会将当前草稿发送给 {0}。", [modelLabel(expectedRoute.provider, expectedRoute.model)])) : null,
        !standalone && !issueFocus && polishTooLong && !copyOnly ? h("div", { className: "sk-note-tiny" }, t("超过 3000 字的草稿可直接放入会话。精简后可使用 AI 润色。")) : null),
      ),
      confirmClose ? h("div", { className: "sk-modal-body", id: titleId + "-discard" },
        h("p", { role: "status" }, handoffEdited ? t("关闭会丢失这次草稿编辑。") : t("续做草稿尚未放入会话，关闭会丢失这次编辑。"))) : null,
      confirmClose ? h("div", { className: "sk-modal-foot", role: "group", "aria-label": t("放弃草稿并关闭") },
        h("button", { ref: keepButton, type: "button", className: "sk-btn primary", onClick: keepEditing }, t("继续编辑")),
        h("button", { type: "button", className: "sk-btn danger", onClick: () => {
          if (lifecycle.current.confirming && !lifecycle.current.placing) finishClose();
        } }, t("确认放弃草稿"))) : portable ? h("div", { className: "sk-modal-foot" },
          h("button", { type: "button", className: "sk-btn ghost", onClick: close }, t("取消")),
          h("button", { type: "button", className: "sk-btn primary", onClick: copy, disabled: !handoff.text.trim() }, t("复制交接稿"))) : h(
        "div",
        { className: "sk-modal-foot" },
        !standalone && !copyOnly && placementResult === "preserved" && h("div", { className: "sk-preserved", role: "status" },
          t("新会话已有未发送的草稿。可复制本稿或改选会话。")),
        !standalone && !copyOnly && hasDestination && h("button", {
          type: "button", className: "sk-text sk-draft-to", disabled: !!busy, title: destination,
          onClick: () => {
            setOptionsExpanded(true);
            requestAnimationFrame(() => {
              const options = dialogRef.current?.querySelector(".sk-continue-options");
              const field = options?.querySelector("select") || options?.querySelector("summary");
              field?.focus();
              field?.scrollIntoView({ block: "center" });
            });
          },
        }, t("放入位置") + " · " + destination),
        h("button", { type: "button", className: "sk-btn ghost", onClick: close, disabled: busy === "place" }, t("取消")),
        h("button", { type: "button", className: copyPrimary ? "sk-btn primary" : "sk-btn", onClick: copy, disabled: loading || busy === "place" || !prompt.trim() }, t("复制草稿")),
        standalone || issueFocus ? null : suggestion ? h("button", { type: "button", className: "sk-btn", onClick: () => suggestionRef.current?.focus() }, t("查看润色稿")) : h(
          "button",
          { type: "button", className: "sk-btn", onClick: polish, disabled: copyOnly || loading || !!busy || !prompt.trim() || polishTooLong, title: t("消耗 1 次 AI 调用") },
          busy === "polish" ? t("润色中…") : t("AI 润色"),
        ),
        (!standalone || host.appendDraft) && h(
          "button",
          { type: "button", className: copyPrimary ? "sk-btn" : "sk-btn primary", onClick: place, disabled },
          busy === "place" ? t("放入中…") : standalone ? t("追加到对话") : target === "newSession" ? t("新建并放入") : t("放入会话"),
        ),
      ),
    ),
  );
}
