function renderSessionActions(sessions, openSession, label = t("待处理会话")) {
  if (!sessions.length) return null;
  return h("ul", { className: "sk-session-actions", "aria-label": label }, sessions.map(({ id, title, label }) =>
    h("li", { key: id }, h("span", null, `${label} · ${title}`),
      h("button", { className: "sk-btn", type: "button", "aria-label": t("打开会话：{0}（{1}）", [title, label]), onClick: () => openSession(id) }, t("打开会话")))));
}

const noDeadlineSubscription = () => () => {};
const noDeadline = () => null;

/**
 * Inline informed-approval card for one session's pending interaction.
 * Always shows tool name, reason, and live command/plan detail when available,
 * keeps "Open session" as a safe escape hatch, and settles through DSH's own carrier.
 */
function PendingInteractionCard({ item, openSession, pushToast, onSettled, compact = false, showContext = false, selectedForReview = false }) {
  const [busyAction, setBusyAction] = React.useState("");
  const [settled, setSettled] = React.useState(false);
  const [errorText, setErrorText] = React.useState("");
  const [openedPlan, setOpenedPlan] = React.useState(null);
  const [remembered, setRemembered] = React.useState(null);
  const autoRejectSeconds = React.useSyncExternalStore(
    item.subscribeAutoReject || noDeadlineSubscription, item.autoRejectSeconds || noDeadline,
  );
  // A user may start reading before the asynchronous countdown stream opens.
  // Remember that gesture for the first frame only, never for a replacement.
  const awaitingTimer = React.useRef(selectedForReview && autoRejectSeconds === null ? item.key : null);
  React.useEffect(() => {
    if (autoRejectSeconds === null || awaitingTimer.current !== item.key) return;
    awaitingTimer.current = null;
    item.holdAutoReject?.();
  }, [autoRejectSeconds, item.key, item.holdAutoReject]);
  const planOpen = Boolean(item.planMarkdown && openedPlan?.key === item.key && openedPlan.text === item.planMarkdown);
  const remember = Boolean(item.alwaysReject && remembered?.key === item.key && remembered.subject === item.subject?.name);
  const needsToolCall = item.kind === "approval";
  const detail = useToolCallDetail(item);
  React.useEffect(() => {
    setBusyAction("");
    setSettled(false);
    setErrorText("");
    setOpenedPlan(null);
    setRemembered(null);
  }, [item.key]);

  const toolCall = detail.toolCall;
  const commandText = toolCall?.command || toolCall?.argsPreview || "";
  const extraJustification = toolCall?.justification && toolCall.justification !== item.headline ? toolCall.justification : "";
  const extraDescription =
    toolCall?.description &&
    toolCall.description !== item.headline &&
    toolCall.description !== item.description &&
    toolCall.description !== extraJustification
      ? toolCall.description
      : "";
  const sandboxPerm = typeof toolCall?.sandboxPermissions === "string" ? toolCall.sandboxPermissions.trim() : "";
  const elevatedPerm = Boolean(sandboxPerm && /escalat|elevated|danger|full-access|unrestricted|unsafe/i.test(sandboxPerm));
  const liveAnswerable = Boolean(!settled && item.canAct && item.canAnswer?.());
  const hasToolContext = Boolean(detail.status === "ready" && toolCall?.callId === item.callId &&
    (!toolCall.name || !item.toolName || toolCall.name === item.toolName) &&
    (toolCall.hostId === undefined || interactionText(toolCall.hostId)) &&
    toolCall.approvalContextComplete === true && !toolCall.truncated);
  const canApprove = liveAnswerable && (!needsToolCall || hasToolContext) &&
    (item.kind !== "plan-review" || Boolean(item.planMarkdown?.trim() && planOpen)) &&
    (item.kind !== "cua-approval" || item.systemInput || Boolean(item.subject?.name));
  const notify = (text, tone) => {
    if (typeof pushToast === "function") pushToast(text, tone);
  };
  const holdAutoReject = () => {
    if (!liveAnswerable || !item.holdAutoReject) return;
    awaitingTimer.current = autoRejectSeconds === null ? item.key : null;
    item.holdAutoReject();
  };

  const act = async (action) => {
    if (busyAction || settled || (action !== "reject" && action !== "alwaysReject" && !canApprove)) return;
    setBusyAction(action);
    setErrorText("");
    const result = await settleInteraction(item, action);
    setBusyAction("");
    if (result.ok) {
      setSettled(true);
      notify(result.message, "info");
      onSettled?.(item, action);
      return;
    }
    setErrorText(result.message);
    notify(result.message, "error");
  };

  const copyCommand = () => copyWithToast(commandText, t("执行命令"), (text, tone) => notify(text, tone));
  const contextMeta = showContext ? [item.taskTitle, item.scope].filter(Boolean).join(" · ") : "";
  const openLabel = item.kind === "plan-review" ? t("去会话讨论") : t("打开会话");

  return h("div", {
    className: cx("sk-approval-card", !item.canAct && "is-passive", compact && "is-compact", settled && "is-settled"),
    "data-interaction-key": item.key,
    "aria-busy": Boolean(busyAction) || undefined,
    onMouseMove: holdAutoReject,
    onFocusCapture: holdAutoReject,
    onKeyDownCapture: holdAutoReject,
    onClickCapture: holdAutoReject,
  },
    h("div", { className: "sk-approval-head" },
      h("span", { className: "sk-approval-badge" },
        item.canAct ? h("span", { className: "sk-approval-dot", "aria-hidden": "true" }) : null,
        item.label),
      item.toolName ? h("span", { className: "sk-approval-tool" }, item.toolName) : null,
      sandboxPerm ? h("span", { className: cx("sk-approval-perm", elevatedPerm && "is-elevated"), title: t("权限级别：{0}", [sandboxPerm]) }, sandboxPerm) : null,
      h("span", { className: "sk-approval-session", title: contextMeta ? `${item.title} · ${contextMeta}` : item.title },
        contextMeta ? `${item.title} · ${contextMeta}` : item.title)),
    item.subject?.name ? h("div", { className: "sk-approval-subject" }, item.subject.name) : null,
    item.headline ? h("p", { className: "sk-approval-reason" }, item.headline) : null,
    item.description ? h("p", { className: "sk-approval-desc" }, item.description) : null,
    item.warning ? h("p", { className: "sk-approval-warn" }, item.warning) : null,
    elevatedPerm ? h("p", { className: "sk-approval-warn" }, t("高权限执行：{0}（将突破默认沙箱限制，请仔细核对命令）", [sandboxPerm])) : null,
    needsToolCall && detail.status === "loading"
      ? h("p", { className: "sk-approval-hint" }, h("span", { className: "sk-scan-spinner is-inline", "aria-hidden": "true" }), t("正在读取命令详情…"))
      : commandText
        ? h("div", { className: "sk-approval-cmd" },
            h("div", { className: "sk-approval-cmd-head" },
              h("span", null, toolCall?.command ? t("待执行命令") : t("调用参数")),
              h("button", { type: "button", className: "sk-text", onClick: copyCommand }, t("复制"))),
            h("pre", { tabIndex: 0 }, h("code", null, commandText)))
        : needsToolCall && detail.status === "missing"
          ? h("p", { className: "sk-approval-hint" },
              h("span", null, t("未读取到命令详情，建议打开会话核对后再决定。")),
              h("button", { type: "button", className: "sk-text sk-link-text", onClick: detail.reload }, t("重试读取")))
          : null,
    toolCall?.hostId ? h("div", { className: "sk-approval-cwd", title: toolCall.hostId }, t("执行主机：{0}", [toolCall.hostId])) : null,
    toolCall?.cwd ? h("div", { className: "sk-approval-cwd", title: toolCall.cwd }, t("工作目录：{0}", [toolCall.cwd])) : null,
    !commandText && toolCall?.path ? h("div", { className: "sk-approval-cwd", title: toolCall.path }, t("目标文件：{0}", [toolCall.path])) : null,
    extraDescription ? h("p", { className: "sk-approval-desc" }, extraDescription) : null,
    extraJustification ? h("p", { className: "sk-approval-desc" }, extraJustification) : null,
    toolCall?.command && toolCall.argsPreview ? h("div", { className: "sk-approval-cmd" },
      h("div", { className: "sk-approval-cmd-head" }, t("其他调用参数")),
      h("pre", { tabIndex: 0 }, h("code", null, toolCall.argsPreview))) : null,
    needsToolCall && detail.status !== "loading" && !hasToolContext
      ? h("p", { className: "sk-approval-warn" }, toolCall?.truncated
        ? t("预览内容已截断，请在原会话核对后批准。") : t("审批详情不完整，请在原会话核对后批准。")) : null,
    item.planMarkdown
      ? h(React.Fragment, null,
          h("div", null, h("button", { type: "button", className: "sk-text sk-link-text", "aria-expanded": planOpen, onClick: () => setOpenedPlan(planOpen ? null : { key: item.key, text: item.planMarkdown }) },
            planOpen ? t("收起方案正文") : t("展开完整方案"))),
          planOpen ? h("div", { className: "sk-approval-plan", tabIndex: 0 },
            h(MarkdownLite, { text: item.planMarkdown, onCopyCode: (code) => copyWithToast(code, t("代码"), (text, tone) => notify(text, tone)) })) : null)
      : item.kind === "plan-review" ? h("p", { className: "sk-approval-warn" }, t("审批详情不完整，请在原会话核对后批准。")) : null,
    settled ? h("p", { className: "sk-approval-hint", role: "status" }, t("已提交决定，等待会话同步…")) : null,
    errorText ? h("p", { className: "sk-approval-err", role: "alert" }, errorText) : null,
    h("div", { className: "sk-approval-actions" },
      h("button", {
        className: "sk-btn ghost sk-approval-open",
        type: "button",
        "aria-label": t("打开会话：{0}（{1}）", [item.title, item.label]),
        onClick: () => openSession(item.id),
      }, openLabel),
      item.canAct && item.alwaysReject
        ? h("label", { className: "sk-inline-actions" },
            h("input", { type: "checkbox", checked: remember, disabled: Boolean(busyAction) || !liveAnswerable,
              onChange: event => setRemembered(event.target.checked ? { key: item.key, subject: item.subject.name } : null) }),
            t("记住对此应用的选择"))
        : null,
      item.canAct && item.reject
        ? h("button", {
            className: "sk-btn",
            type: "button",
            disabled: Boolean(busyAction) || !liveAnswerable,
            onClick: () => act(remember ? "alwaysReject" : "reject"),
          }, busyAction === "reject" || busyAction === "alwaysReject" ? t("处理中…") : remember ? t("始终拒绝")
            : autoRejectSeconds === null ? item.rejectLabel || t("拒绝") : t("拒绝 ({0}s)", [autoRejectSeconds]))
        : null,
      item.canAct && item.always && !item.alwaysReject
        ? h("button", {
            className: "sk-btn",
            type: "button",
            disabled: Boolean(busyAction) || !canApprove,
            onClick: () => act("always"),
          }, busyAction === "always" ? t("处理中…") : item.alwaysLabel || t("始终允许"))
        : null,
      item.canAct && item.allow
        ? h("button", {
            className: remember ? "sk-btn" : "sk-btn primary",
            type: "button",
            disabled: Boolean(busyAction) || !canApprove,
            onClick: () => act(remember ? "always" : "allow"),
          }, busyAction === "allow" || (remember && busyAction === "always") ? t("处理中…") : remember ? item.alwaysLabel : item.allowLabel || t("允许一次"))
        : null));
}

function renderPendingInteractions(sessions, { openSession, pushToast, compact = false, label = t("待处理会话") } = {}) {
  if (!sessions?.length) return null;
  const rich = sessions.some((item) => item?.canAct || item?.headline || item?.toolName || item?.planMarkdown);
  if (!rich) return renderSessionActions(sessions, openSession, label);
  return h("ul", { className: "sk-approval-list", "aria-label": label }, sessions.map((item) =>
    h("li", { key: item.key || item.id },
      h(PendingInteractionCard, { item, openSession, pushToast, compact }))));
}

/** Focused queue modal for informed approval from board cards, banner, or floating launcher. */
function ApprovalModal({ items, initialKey, openSession, pushToast, returnFocus, onClose }) {
  const dialogRef = React.useRef(null);
  const titleId = React.useId();
  const [activeKey, setActiveKey] = React.useState(() => initialKey || items[0]?.key || "");
  const reviewedKey = React.useRef(activeKey);
  useDialogFocus(dialogRef, onClose, returnFocus);
  useBodyScrollLock(dialogRef);
  React.useEffect(() => {
    if (!items.length) {
      onClose();
      return;
    }
    if (!items.some((item) => item.key === activeKey)) {
      reviewedKey.current = null;
      setActiveKey(items[0].key);
    }
  }, [items, activeKey, onClose]);
  if (!items.length) return null;
  const currentIndex = Math.max(0, items.findIndex((item) => item.key === activeKey));
  const current = items[currentIndex] || items[0];
  const step = (delta) => {
    const next = items[(currentIndex + delta + items.length) % items.length];
    if (!next) return;
    // The pager keeps focus. A keyboard selection won't focus the new card.
    reviewedKey.current = next.key;
    next.holdAutoReject?.();
    setActiveKey(next.key);
  };
  return h("div", {
    className: "sk-modal-mask",
    "data-window-drag-exclude": "",
    onClick: (event) => { if (event.target === event.currentTarget) onClose(); },
  },
    h("div", {
      ref: dialogRef,
      className: "sk-modal sk-approval-modal",
      role: "dialog",
      "aria-modal": "true",
      "aria-labelledby": titleId,
      onMouseMove: () => current.holdAutoReject?.(),
      onFocusCapture: () => current.holdAutoReject?.(),
      onKeyDownCapture: () => current.holdAutoReject?.(),
    },
      h("div", { className: "sk-approval-modal-head" },
        h("h3", { id: titleId }, h(Icon, { name: "alert", size: 16 }), t("看板审批")),
        items.length > 1
          ? h("div", { className: "sk-approval-pager" },
              h("button", { type: "button", className: "sk-btn ghost", onClick: () => step(-1) }, t("上一项")),
              h("span", { "aria-live": "polite" }, `${currentIndex + 1} / ${items.length}`),
              h("button", { type: "button", className: "sk-btn ghost", onClick: () => step(1) }, t("下一项")))
          : null),
      h("div", { className: "sk-modal-body" },
        h(PendingInteractionCard, {
          key: current.key,
          item: current,
          selectedForReview: reviewedKey.current === current.key,
          openSession: async (sid) => {
            const origin = dialogRef.current, entry = origin?.querySelector(".sk-modal-body > *");
            const opened = await openSession(sid);
            if (opened && dialogRef.current === origin && origin?.querySelector(".sk-modal-body > *") === entry) onClose();
          },
          pushToast,
          showContext: true,
        })),
      h("div", { className: "sk-modal-foot" },
        h("span", { className: "sk-note-tiny", style: { marginInlineEnd: "auto" } }, t("按 Esc 仅关闭窗口，不会拒绝待审批请求")),
        h("button", { type: "button", className: "sk-btn", onClick: onClose }, t("关闭")))));
}

/** Live approval alerts pinned above the floating launcher when background sessions are blocked. */
function ApprovalStrip({ items, onApprove }) {
  if (!items.length) return null;
  const visible = items.slice(0, REVIEW_STRIP_LIMIT);
  const hidden = items.length - visible.length;
  return h("div", { className: "sk-pin-stack", "data-window-drag-exclude": "", role: "group", "aria-label": t("待审批权限请求") },
    visible.map((item) => h("article", {
      key: item.key,
      className: "sk-pin-card is-approval",
      title: [item.title, item.toolName || item.subject?.name, item.headline].filter(Boolean).join(" · "),
    },
      h("span", { className: "sk-approval-dot", "aria-hidden": "true" }),
      h("button", {
        type: "button",
        className: "sk-pin-open",
        "aria-label": t("处理待审批：{0}", [item.title]),
        onClick: () => onApprove(item.key),
      },
        h("span", { className: "sk-pin-title" }, item.title),
        h("span", { className: "sk-pin-meta" }, [item.label, item.toolName || item.subject?.name, item.headline].filter(Boolean).join(" · "))),
      h("button", {
        type: "button",
        className: "sk-pin-approval-badge",
        onClick: () => onApprove(item.key),
      }, t("审批")))),
    hidden > 0
      ? h("button", { type: "button", className: "sk-pin-more", onClick: () => onApprove(items[0].key) },
          t("还有 {0} 项待审批", [hidden]))
      : null);
}
