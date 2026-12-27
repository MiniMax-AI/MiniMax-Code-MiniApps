const IDEA_TEXT_LIMIT = 1000; // server/store.mjs

// A slot belongs to one composer (or the one recovered edit). Equal text in
// two deliberate saves is not a duplicate; only a retry reuses this receipt.
async function saveIdeaDraft(slot, text, board) {
  const key = text.trim(), supported = board?.capabilities?.ideaCreateReceipts === true;
  const intent = slot.current?.key === key ? slot.current : (slot.current = {
    key, id: supported ? newCreationIntentId() : null, baseline: board?.storage?.savedAt ?? null,
  });
  if (intent.blocked || (intent.uncertain && !supported)) throw new Error(t("无法确认原便签，请先核对便签列表。"));
  try {
    const response = await command("idea.add", { text: key, ...(intent.id ? { requestId: intent.id } : {}),
      ...(intent.uncertain ? { ifMissingAt: intent.baseline } : {}) });
    const idea = response?.data;
    if (!idea || typeof idea.id !== "string" || !idea.id || typeof idea.text !== "string" ||
        typeof idea.done !== "boolean" || typeof idea.pinned !== "boolean") throw new Error();
    if (intent.id && idea.id !== intent.id) { intent.blocked = true; throw new Error(); }
    if (slot.current === intent) slot.current = null;
    return response;
  } catch (error) {
    if (["invalid-input", "busy", "storage-unavailable", "storage-conflict", "storage-busy"].includes(error?.code)) {
      // A failed retry does not prove the original request never committed.
      if (!intent.uncertain && slot.current === intent) slot.current = null;
      throw error;
    }
    intent.uncertain = true;
    if (!intent.id || error?.code === "revision-conflict") intent.blocked = true;
    throw new Error(intent.blocked ? t("无法确认原便签，请先核对便签列表。") : t("未收到便签保存确认。保留了原文，可重试同一次保存。"));
  }
}

function IdeaPad({ ideas, draft, setDraft, createSlot, board, writeBlock, onRetryWrite, returnFocus, reload, onPromote, onClose, pushToast, blocked = false }) {
  const [showDone, setShowDone] = React.useState(false);
  const [editing, setEditing] = React.useState(null);
  const [discardTarget, setDiscardTarget] = React.useState(null);
  const [confirmClear, setConfirmClear] = React.useState(null);
  const [deleteReview, setDeleteReview] = React.useState(null);
  const [deleteChanged, setDeleteChanged] = React.useState(false);
  const armedDelete = React.useRef(null);
  const armedClear = React.useRef(null), clearTrigger = React.useRef(null);
  const cancelBulk = (restore = true) => {
    armedClear.current = null;
    setConfirmClear(null);
    if (restore) (clearTrigger.current?.isConnected ? clearTrigger.current : inputRef.current)?.focus({ preventScroll: true });
  };
  const returnAfterDelete = React.useRef(null);
  const [freshIdeaId, setFreshIdeaId] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const pending = React.useRef(false);
  const recoveredEditSlot = React.useRef(null);
  const freshTimer = React.useRef(null);
  const dialogRef = React.useRef(null);
  const inputRef = React.useRef(null);
  const editInput = React.useRef(null);
  const labelId = React.useId();
  React.useEffect(() => () => { if (freshTimer.current) clearTimeout(freshTimer.current); }, []);
  const markFreshIdea = (id) => {
    if (!id) return;
    setFreshIdeaId(id);
    if (freshTimer.current) clearTimeout(freshTimer.current);
    freshTimer.current = setTimeout(() => setFreshIdeaId(""), 1400);
  };
  const finishEdit = () => {
    recoveredEditSlot.current = null;
    setEditing(null);
    inputRef.current?.focus();
  };
  const leave = (target) => {
    if (pending.current || blocked || discardTarget) return;
    if (editing && (editing.text !== editing.originalText || !ideas.some((idea) => idea.id === editing.id && idea.createdAt === editing.createdAt))) {
      setDiscardTarget(target);
    } else if (target === "pad") onClose();
    else finishEdit();
  };
  const close = () => leave("pad");
  const clearDelete = (restoreFocus = false) => {
    const trigger = armedDelete.current?.trigger;
    armedDelete.current = null;
    setDeleteReview(null);
    if (restoreFocus && (document.activeElement === document.body || trigger?.parentElement?.contains(document.activeElement))) {
      (trigger?.isConnected ? trigger : inputRef.current)?.focus({ preventScroll: true });
    }
  };
  const reviewedIdea = deleteReview && ideas.find((idea) => idea.id === deleteReview.id);
  const reviewCurrent = Boolean(reviewedIdea && reviewedIdea.updatedAt === deleteReview.expectedUpdatedAt &&
    reviewedIdea.createdAt === deleteReview.expectedCreatedAt);
  React.useLayoutEffect(() => {
    if (!deleteReview || reviewCurrent) return;
    clearDelete(true);
    setDeleteChanged(true);
  }, [deleteReview, reviewCurrent]);
  React.useLayoutEffect(() => {
    const trigger = returnAfterDelete.current;
    if (busy || !trigger) return;
    returnAfterDelete.current = null;
    if (document.activeElement === document.body) {
      (trigger.isConnected ? trigger : inputRef.current)?.focus({ preventScroll: true });
    }
  }, [busy]);
  useDialogFocus(dialogRef, () => {
    if (pending.current || blocked) return;
    if (discardTarget) { setDiscardTarget(null); return; }
    if (deleteReview) { clearDelete(true); return; }
    if (armedClear.current) { cancelBulk(); return; }
    leave(editing ? "editor" : "pad");
  }, returnFocus);
  useBodyScrollLock(dialogRef);
  const active = ideas.filter((idea) => !idea.done).sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)));
  const completed = ideas.filter((idea) => idea.done).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  // Later completions were never reviewed; keep them. If one reviewed idea changes, re-arm from scratch.
  const clearCurrent = Boolean(confirmClear && confirmClear.every(item => completed.some(idea =>
    idea.id === item.id && idea.createdAt === item.createdAt && idea.updatedAt === item.expectedUpdatedAt)));
  React.useLayoutEffect(() => {
    if (confirmClear && !clearCurrent) { cancelBulk(); setDeleteChanged(true); }
  }, [confirmClear, clearCurrent]);
  const mutate = async (op, payload, onSuccess) => {
    if (pending.current || writeBlock) return;
    pending.current = true;
    setBusy(true);
    try {
      const response = op === "idea.add" ? await saveIdeaDraft(payload.slot, payload.text, board) : await command(op, payload);
      onSuccess?.(response);
      await reload(true);
    } catch (cause) {
      if ((op === "idea.delete" || op === "idea.clearDone") && (cause.code === "revision-conflict" || cause.code === "not-found")) setDeleteChanged(true);
      pushToast(cause.message, "error");
      if (cause.code === "revision-conflict" || cause.code === "not-found") await reload(true);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const add = (event) => {
    event.preventDefault();
    if (draft.trim()) void mutate("idea.add", { text: draft, slot: createSlot }, (res) => {
      markFreshIdea(res?.data?.id || "");
      setDraft("");
      inputRef.current?.focus();
    });
  };
  const submitOnEnter = (event) => {
    if (event.key !== "Enter" || event.shiftKey || isComposingKey(event)) return;
    event.preventDefault();
    event.currentTarget.form?.requestSubmit();
  };
  const action = (label, icon, onClick, props = {}) => h("button", {
    type: "button", className: "sk-iconbtn-v3", title: label, "aria-label": label, disabled: busy, onClick, ...props,
  }, icon && h(Icon, { name: icon, size: 14 }));
  const currentEdit = editing && ideas.find((idea) => idea.id === editing.id && idea.createdAt === editing.createdAt);
  const editConflict = currentEdit && currentEdit.text !== editing.originalText && currentEdit.text !== editing.text.trim();
  const resolveEdit = (keep) => {
    setEditing({ ...editing, originalText: currentEdit.text, text: keep ? editing.text : currentEdit.text });
    editInput.current?.focus();
  };
  const editor = editing ? h("form", { key: editing.id, className: "sk-idea-editor", onSubmit: (event) => {
      event.preventDefault();
      const text = editing.text.trim();
      if (!text || editConflict) return;
      if (!currentEdit) void mutate("idea.add", { text, slot: recoveredEditSlot }, finishEdit);
      else if (text === currentEdit.text) finishEdit();
      else void mutate("idea.update", { id: currentEdit.id, expectedUpdatedAt: currentEdit.updatedAt, expectedCreatedAt: editing.createdAt, text }, finishEdit);
    } },
    h("label", { className: "sk-field" }, t("编辑灵感"),
      h("textarea", { ref: editInput, className: "sk-textarea", autoFocus: true, readOnly: busy, rows: 3,
        maxLength: IDEA_TEXT_LIMIT, value: editing.text, onKeyDown: submitOnEnter,
        onChange: (event) => setEditing({ ...editing, text: event.target.value }) })),
    editConflict ? h("div", { className: "sk-edit-conflict" },
      h("span", { role: "status" }, t("此便签已在其他窗口修改。请核对最新内容。")),
      h("blockquote", null, currentEdit.text),
      h("div", { className: "sk-inline-actions" },
        h("button", { className: "sk-btn", type: "button", disabled: busy,
          onClick: () => resolveEdit(true) }, t("保留我的修改")),
        h("button", { className: "sk-btn", type: "button", disabled: busy,
          onClick: () => resolveEdit(false) }, t("采用最新文本"))))
      : !currentEdit ? h("p", { className: "sub", role: "status" }, t("原便签已删除。可以把草稿存为新便签。")) : null,
    h("div", { className: "sk-inline-actions" },
      h("button", { className: "sk-btn primary", type: "submit", disabled: !!writeBlock || busy || Boolean(editConflict) || !editing.text.trim() },
        currentEdit ? t("保存") : t("存为新便签")),
      h("button", { className: "sk-btn ghost", type: "button", disabled: busy, onClick: () => leave("editor") }, t("取消")))) : null;
  const renderRow = (idea) => {
    if (editing?.id === idea.id && editing.createdAt === idea.createdAt) return null;
    const revision = { id: idea.id, expectedUpdatedAt: idea.updatedAt, expectedCreatedAt: idea.createdAt };
    const update = (patch, onSuccess) => mutate("idea.update", { ...revision, ...patch }, onSuccess);
    const checkLabel = idea.done ? t("标为未完成") : t("勾选为已完成");
    const confirmingDelete = reviewCurrent && deleteReview.id === idea.id;
    const deleteLabel = confirmingDelete ? t("确认删除") : t("删除灵感");
    const reviewOrDelete = (event) => {
      if (pending.current || !idea.updatedAt) return;
      if (!confirmingDelete) {
        const review = revision;
        armedDelete.current = { review, trigger: event.currentTarget };
        cancelBulk(false);
        setDeleteChanged(false);
        setDeleteReview(review);
        return;
      }
      if (armedDelete.current?.review !== deleteReview || event.detail > 1) return;
      returnAfterDelete.current = event.currentTarget;
      clearDelete();
      // Submit the reviewed snapshot; never borrow a later render's revision.
      void mutate("idea.delete", deleteReview, () => inputRef.current?.focus());
    };
    return h("div", { key: idea.id, className: cx("sk-idea-row", idea.done && "is-done", idea.pinned && !idea.done && "is-pinned", freshIdeaId === idea.id && "is-fresh-idea") },
      h("button", { type: "button", className: "sk-iconbtn-v3", disabled: !!writeBlock || busy || Boolean(editing), "aria-pressed": idea.done,
        title: checkLabel, "aria-label": checkLabel, onClick: () => { clearDelete(); void update({ done: !idea.done }); } },
      h("span", { className: "sk-idea-check-mark", "aria-hidden": "true" }, idea.done && h(Icon, { name: "check", size: 11 }))),
      h("div", { className: "sk-idea-content" },
        h("button", { type: "button", className: "sk-idea-text", title: t("编辑灵感"), disabled: busy || Boolean(editing), onClick: () => {
          cancelBulk(false);
          clearDelete();
          setEditing({ id: idea.id, createdAt: idea.createdAt, text: idea.text, originalText: idea.text });
        } }, idea.text)),
      !editing && !confirmingDelete && !idea.done ? action(idea.pinned ? t("取消置顶") : t("置顶灵感"), "pin",
        () => update({ pinned: !idea.pinned }), { "aria-pressed": idea.pinned, disabled: busy || !!writeBlock }) : null,
      !editing && !confirmingDelete && !idea.done && onPromote ? action(t("将灵感转为任务"), "plus", () => { clearDelete(); onPromote(idea); }) : null,
      !editing ? h("span", { className: "sk-inline-actions sk-idea-delete-confirm" },
        // The same button keeps keyboard focus when its label changes in either direction.
        h("button", { type: "button", className: confirmingDelete ? "sk-btn danger" : "sk-iconbtn-v3",
          disabled: !!writeBlock || busy || !idea.updatedAt, title: deleteLabel, "aria-label": deleteLabel,
          onKeyDown: (event) => {
            if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
          }, onClick: reviewOrDelete },
          confirmingDelete ? deleteLabel : h(Icon, { name: "trash", size: 14 })),
        confirmingDelete ? h("button", { type: "button", className: "sk-text", disabled: busy,
          onClick: () => clearDelete(true) }, t("取消")) : null) : null);
  };

  return h("div", { className: "sk-modal-mask sk-idea-mask", "data-window-drag-exclude": "", inert: inertProp(blocked), onMouseDown: (event) => !blocked && event.target === event.currentTarget && close() },
    h("section", { ref: dialogRef, className: "sk-modal sk-idea-pad", role: "dialog", "aria-modal": blocked ? undefined : "true", "aria-labelledby": labelId },
      discardTarget ? h(React.Fragment, null,
        h("h3", { id: labelId }, t("放弃这次便签修改？")),
        h("div", { className: "sk-inline-actions" },
          h("button", { className: "sk-btn primary", type: "button", autoFocus: true, onClick: () => setDiscardTarget(null) }, t("继续编辑")),
          h("button", { className: "sk-btn danger", type: "button", onClick: () => {
            if (discardTarget === "pad") onClose();
            else { setDiscardTarget(null); finishEdit(); }
          } }, t("确认放弃草稿")))) : h(React.Fragment, null,
      h("div", { className: "sk-idea-head" },
        h("h3", { id: labelId }, h(Icon, { name: "bulb", size: 16 }), t("灵感便签")),
        h("span", { className: "sk-note-tiny" }, t("{0} 条待处理", [active.length])),
        action(t("关闭"), "close", close)),
      writeBlock ? h(WriteNotice, { reason: writeBlock, retry: onRetryWrite }) : null,
      deleteChanged ? h("p", { className: "sk-note-tiny", role: "status" },
        t("便签已变化，删除确认已取消。请核对最新内容。")) : null,
      h("form", { className: "sk-idea-compose", onSubmit: add },
        h("textarea", { ref: inputRef, className: "sk-textarea", "data-sk-initial-focus": true, autoFocus: !editing, "aria-label": t("记一条灵感"),
          placeholder: t("记下灵感，回车保存…"), rows: 1, maxLength: IDEA_TEXT_LIMIT, value: draft, readOnly: busy,
          onKeyDown: submitOnEnter, onChange: (event) => setDraft(event.target.value) }),
        h("button", { type: "submit", className: "sk-btn primary", disabled: !!writeBlock || busy || !draft.trim() }, t("记下"))),
      h("div", { className: "sk-idea-list" },
        editor,
        active.length ? active.map(renderRow) : h("p", { className: "sk-idea-empty" }, t("还没有待处理的灵感")),
        showDone && completed.length > 0 ? h(React.Fragment, null,
          h("span", { className: "sk-note-tiny" }, t("已完成（{0}）", [completed.length])), completed.map(renderRow)) : null),
      completed.length > 0 ? h("div", { className: "sk-idea-foot" },
        h("button", { type: "button", className: "sk-btn ghost", "aria-expanded": showDone, disabled: Boolean(editing), onClick: () => {
          setShowDone(!showDone);
          cancelBulk(false);
          clearDelete();
        } }, showDone ? t("隐藏已完成") : t("查看已完成（{0}）", [completed.length])),
        showDone ? h("button", { type: "button", ref: clearTrigger, className: cx("sk-btn", clearCurrent && "danger"), disabled: !!writeBlock || busy || Boolean(editing),
          onKeyDown: event => { if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault(); },
          onClick: event => {
            if (pending.current || event.detail > 1) return;
            if (!confirmClear) {
              const reviewed = completed.map(({ id, createdAt, updatedAt }) => ({ id, createdAt, expectedUpdatedAt: updatedAt }));
              clearDelete(); setDeleteChanged(false);
              armedClear.current = reviewed; setConfirmClear(reviewed);
            } else if (clearCurrent && armedClear.current === confirmClear) {
              cancelBulk(false);
              void mutate("idea.clearDone", { items: confirmClear.map(({ id, createdAt, expectedUpdatedAt }) => ({ id, expectedCreatedAt: createdAt, expectedUpdatedAt })) }, () => inputRef.current?.focus());
            }
          } }, clearCurrent ? t("确认清理（{0}）", [confirmClear.length]) : t("清空已完成灵感")) : null,
        showDone && clearCurrent ? h("button", { type: "button", className: "sk-btn ghost", disabled: busy,
          onClick: () => cancelBulk() }, t("取消")) : null) : null)));
}
