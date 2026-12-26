// The service verifies expiry and ownership. Only retain input readiness
// in React, not a second copy of the pasted invitation.
function pairingInput(value) {
  const text = value.trim();
  return !text ? "empty" : /^[\w-]{43}$/.test(text) ? "ready" : "incomplete";
}

function PairedSync({ busy, run, standalone, clearPreview, pushToast, syncAttention, onOpen, onReviewed, panelActive = true }) {
  // This component is only mounted after choosing sync or following its alert.
  const [open, setOpen] = React.useState(true);
  const [status, setStatus] = React.useState(null);
  const [preview, setPreview] = React.useState(null);
  const [choices, setChoices] = React.useState({});
  const [consent, setConsent] = React.useState(false);
  const [joining, setJoining] = React.useState(false);
  const [entry, setEntry] = React.useState("empty");
  const [visible, setVisible] = React.useState(false);
  const [code, setCode] = React.useState("");
  const [confirm, setConfirm] = React.useState(false);
  const [error, setError] = React.useState("");
  const [pollError, setPollError] = React.useState("");
  const generation = React.useRef(0);
  const reading = React.useRef(null);
  const resume = React.useRef(false);
  const input = React.useRef(null);
  const agree = React.useRef(null);
  const reviewPanel = React.useRef(null);
  const summary = React.useRef(null);
  const showingReview = Boolean(preview && !status?.paused && !status?.peerPaused);
  React.useEffect(() => {
    if (!showingReview || !panelActive) return;
    const panel = reviewPanel.current;
    if (!panel) return;
    // Focus the review, never a choice. The first choice can be below the
    // entire viewport on a narrow screen or after an expanded change list.
    panel.focus({ preventScroll: true });
    (panel.querySelector(".sk-sync-conflicts") || panel).scrollIntoView({ block: "center", inline: "nearest" });
  }, [showingReview, panelActive, preview]);
  const reset = () => { setPreview(null); setChoices({}); };
  const clearInput = () => {
    if (input.current) input.current.value = "";
    setEntry("empty");
  };
  const chooseJoin = next => {
    clearInput();
    setJoining(next);
    setError("");
  };
  React.useLayoutEffect(() => {
    if (joining) input.current?.focus();
  }, [joining]);
  const request = async (op, extra, polling = false) => {
    if (polling && reading.current) return;
    reading.current?.abort();
    const controller = op === "read" && !extra ? new AbortController() : null;
    reading.current = controller;
    const id = ++generation.current;
    try {
      const { data } = await packageRequest("/paired-sync", { op, revision: status?.revision, ...extra }, false, null, controller?.signal);
      if (id !== generation.current || controller?.signal.aborted) return;
      setPollError("");
      if (!polling) setError("");
      const { code: secret, preview: details, ...next } = data;
      if (op === "resolve" && preview) {
        onReviewed();
        summary.current?.focus();
        pushToast(syncActionLabel(preview, choices, true), "info");
      }
      if (next.state !== "invited") { setCode(""); setVisible(false); }
      if (next.state !== "off" || next.exchangeEnabled === false) { clearInput(); setJoining(false); }
      if (secret) setCode(secret);
      if (op !== "read" || next.exchangeEnabled !== status?.exchangeEnabled ||
          next.pending?.packet !== status?.pending?.packet || status?.revision !== next.revision) {
        // Pausing does not resolve a packet. Keep the draft choices only
        // for this exact packet; the server rechecks the board on confirm.
        if (!(preview && next.state === "active" && next.pending?.packet === status?.pending?.packet &&
            ["read", "pause", "resume"].includes(op))) reset();
        setConfirm(false);
        setConsent(false);
      }
      if (details) setPreview(details);
      setStatus(next);
    } catch (cause) {
      if (id !== generation.current || controller?.signal.aborted) return;
      if (op === "resolve") reset();
      if (polling) setPollError(cause.message);
      else setError(cause.message);
    } finally { if (reading.current === controller) reading.current = null; }
  };
  const call = (op, extra) => run(async () => {
    clearPreview();
    await request(op, extra);
  }, null, op === "resolve" || op === "run");
  const join = () => {
    if (busy || !joining || !input.current || status?.state !== "off") return;
    if (!consent) return agree.current?.focus();
    const value = input.current.value.trim();
    if (pairingInput(value) !== "ready") return;
    clearInput();
    call("join", { code: value, consent });
  };
  React.useEffect(() => {
    if (!open || !panelActive) {
      resume.current = true;
      reading.current?.abort();
      reading.current = null;
      return;
    }
    if (busy) return;
    if (!status || resume.current) void request("read");
    resume.current = false;
    const interval = setInterval(() => { if (!document.hidden) void request("read", undefined, true); }, 5000);
    return () => clearInterval(interval);
  }, [open, busy, status, panelActive]);
  React.useEffect(() => () => { generation.current++; reading.current?.abort(); }, []);
  const state = status?.state;
  const allowed = !standalone || status?.exchangeEnabled === true;
  const exchangeHint = standalone && t("开启后，轻应用可在 ~/.super-kanban-exchange/ 读写和清理交换文件。关闭会保留配对，重新开启后恢复。");
  const host = standalone ? "minimax" : "dsh";
  const peer = standalone ? "DSH" : "MiniMax Code";
  const app = standalone ? "MiniMax Code" : "DSH";
  const pending = status?.pending;
  const waiting = pending?.host === host;
  const paused = status?.paused || status?.peerPaused;
  const button = (label, click, primary, disabled) => h("button", { type: "button",
    className: "sk-btn" + (primary ? " primary" : ""), disabled: busy || !!disabled, onClick: click }, label);
  const problem = {
    reset: t("看板已回退或同步记录丢失。请两端断开，核对看板后重新配对。"),
    busy: t("当前正忙。后台将自动重试。"),
    file: t("目标已有不同内容的同版副本。请先下载并核对，未覆盖任何文件。"),
    failed: t("同步未完成。请检查剩余空间和两边的应用版本，再点「现在同步」。"),
  }[status?.issue];
  const label = state === "off" ? (standalone && allowed ? t("尚未连接") : t("未开启")) : state === "closed" ? t("另一端已断开")
    : state === "expired" ? t("配对码已过期") : state === "invited" ? t("等待另一端连接")
    : state === "error" ? t("无法打开同步文件夹") : status?.paused && status.peerPaused ? t("两个应用均已暂停")
    : paused ? t("{0} 已暂停", [status.paused ? app : peer])
    : problem ? t("同步未完成") : pending?.count ? (waiting ? t("等待另一端确认") : t("待核对 {0} 处", [pending.count]))
    : waiting ? t("等待另一端接收") : pending ? t("等待接收") : t("已连接 {0}", [peer]);
  const transfer = paused ? (status.peerPaused
    ? t("请先在 {0} 继续同步。两边都恢复后才会传送修改。", [peer])
    : t("继续同步后，暂停期间的修改也会传送。"))
    : pending ? (waiting
      ? pending.count ? t("请在 {0} 核对 {1} 处修改。确认后继续同步。", [peer, pending.count])
        : t("等待 {0} 接收修改。请保持两个应用运行。", [peer])
      : pending.count ? t("来自 {0} 的修改需要你确认。", [peer]) : t("等待接收 {0} 的修改。", [peer]))
    : status?.sent && status.peerReceived?.sequence === status.sent.sequence
      ? t("{0} 已处理本机的修改 · {1}", [peer, boardTime(status.peerReceived.at)])
      : t("两个应用运行时约每 10 秒检查一次。");
  return h("details", { className: "sk-pack-schedule sk-pair", open, onToggle: e => {
    const show = e.currentTarget.open;
    setOpen(show);
    if (!show) {
      generation.current++;
      chooseJoin(false);
      setConsent(false); setVisible(false); setCode(""); setConfirm(false); setPollError(""); reset(); setStatus(null);
    }
  } },
    h("summary", { ref: summary }, t("后台自动同步"), status ? " · " + label : syncAttention > 0 ? " · " + t("待核对 {0} 处", [syncAttention]) : ""),
    open && h(React.Fragment, null,
      standalone && status && h("div", { className: "sk-settings-row" },
        h("div", { className: "label" }, h("b", null, t("允许同机配对")), h("span", null, exchangeHint)),
        h("button", { type: "button", role: "switch", className: cx("sk-switch", allowed && "on"),
          "aria-label": t("允许同机配对"), "aria-checked": allowed, "aria-description": exchangeHint,
          disabled: busy, onClick: () => call("setExchange", { enabled: !allowed }) }, h("i"))),
      allowed && state === "off" && h(React.Fragment, null,
        h("p", { className: "sk-pair-guide" }, joining
          ? t("粘贴 {0} 在这台电脑同一用户下生成的配对码。", [peer])
          : t("在这里生成配对码，再到这台电脑同一用户下的 {0} 输入。", [peer])),
        h("p", null, t("首次发送整个看板的可迁移记录和关联副本，以后只传变化。遇到分歧时等你确认。不会同步删除、会话关联或设置。")),
        joining && h("label", { className: "sk-field" }, t("配对码"),
          h("input", { ref: input, type: "password", maxLength: 64, disabled: busy, autoComplete: "off", spellCheck: false,
            "aria-invalid": entry === "incomplete",
            onChange: e => { setEntry(pairingInput(e.target.value)); setError(""); },
            onKeyDown: e => {
              if (e.key !== "Enter" || e.nativeEvent?.isComposing || e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
              e.preventDefault();
              join();
            } })),
        joining && entry === "incomplete" && h("p", { className: "sub", role: "status" }, t("请复制并粘贴完整的配对码。")),
        h("label", { className: "sk-pack-toggle" },
          h("input", { ref: agree, type: "checkbox", checked: consent, disabled: busy, onChange: e => setConsent(e.target.checked) }),
          t("同意双向同步此看板，交换文件在本机加密保存")),
        h("div", { className: "sk-inline-actions sk-pair-setup" },
          joining ? button(t("连接 {0}", [peer]), join, true, !consent || entry !== "ready") :
            button(t("生成配对码"), () => call("invite", { consent }), true, !consent),
          h("button", { type: "button", className: "sk-text sk-link-text", disabled: busy, onClick: () => chooseJoin(!joining) },
            joining ? t("改为生成配对码") : t("已有配对码")))),
      state === "invited" && (code ? h(React.Fragment, null,
        h("p", null, t("在 {0} 打开「维护与备份 → 保持两边更新 → 已有配对码」。配对码 10 分钟有效，只显示这一次，请勿分享。", [peer])),
        h("input", { type: visible ? "text" : "password", autoComplete: "off", readOnly: true, value: code, "aria-label": t("配对码"), onFocus: e => e.target.select() }),
        h("div", { className: "sk-inline-actions" },
          button(t("复制配对码"), () => copyWithToast(code, t("配对码"), pushToast)),
          button(visible ? t("隐藏配对码") : t("显示配对码"), () => setVisible(!visible))))
        : h("p", null, t("如未保存配对码，请断开配对后重新生成。"))),
      state === "active" && h(React.Fragment, null,
        !problem && !pollError && h("p", { className: "sk-pair-transfer", role: "status" }, transfer,
          !paused && !pending && status.received && h(React.Fragment, null, h("br"),
            t("本机已处理 {0} 的修改 · {1}", [peer, boardTime(status.received.at)]))),
        problem && h("p", { role: "alert" }, problem),
        h("div", { className: "sk-inline-actions" },
          !paused && !preview && !!pending?.count && !waiting && button(t("查看待处理"), () => call("review", { packet: pending.packet }), true),
          !paused && !waiting && !pending?.count && button(t("现在同步"), () => call("run")),
          status.paused ? button(t("继续同步"), () => call("resume"))
            : button(status.peerPaused ? t("暂停 {0} 的同步", [app]) : t("暂停同步"), () => call("pause"))),
        showingReview && h("div", { ref: reviewPanel, className: "sk-pair-review", tabIndex: -1, role: "region", "aria-label": t("查看待处理") },
          h(PackageDetails, { preview, choices, setChoices, busy, onOpen, apps: { local: app, incoming: peer } }),
          h("div", { className: "sk-inline-actions" },
            button(syncActionLabel(preview, choices), () => call("resolve", { packet: pending.packet, choices,
              expectedSavedAt: preview.expectedSavedAt, backupHash: preview.backupHash }), true,
              preview.conflicts.length !== Object.keys(choices).length),
            button(t("取消"), () => { reset(); summary.current?.focus(); }))),
        h("details", { className: "sk-pair-history sk-sync-receipts" },
          h("summary", null, t("收发记录")),
          status.checked && h("p", null, t("最近检查 {0}", [boardTime(status.checked)])),
          status.sent && h("p", null, t("最近发送第 {0} 包 · {1}", [status.sent.sequence, boardTime(status.sent.at)])),
          status.peerReceived && h("p", null, t("{0} 已处理第 {1} 包 · {2}", [peer, status.peerReceived.sequence, boardTime(status.peerReceived.at)])),
          status.received && h("p", null, t("最近接收第 {0} 包 · {1}", [status.received.sequence, boardTime(status.received.at)])),
          h("p", { className: "sub" }, t("已处理的包可能有部分内容保留了接收方的选择。")))),
      (error || pollError) && h("p", { role: "alert", className: "sk-error-detail" }, error || pollError),
      (state !== "off" || error || pollError) && h("div", { className: "sk-inline-actions" },
        button(t("刷新状态"), () => call("read")),
        status && state !== "off" && !confirm && button(t("断开配对"), () => setConfirm(true))),
      confirm && h(React.Fragment, null,
        h("p", null, state === "error" ? t("仅移除本机连接，另一端仍需手动断开。") :
          t("两个应用都会停止同步，尚未接收的内容将丢弃。已写入的记录和文件会保留。")),
        h("div", { className: "sk-inline-actions" },
          button(t("确认断开"), () => call(state === "error" ? "forget" : "unlink")),
          button(t("取消"), () => setConfirm(false))))));
}
