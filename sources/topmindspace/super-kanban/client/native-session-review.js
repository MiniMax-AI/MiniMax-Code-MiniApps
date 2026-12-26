// Native DSH session lifecycle is independent of a board card. No menu, batch command or ordinary Open
// mutates it. A positive server preview is advisory, so repeat it on the final archive activation.
function archiveSessionState(host, id) {
  if (!id) return "unknown";
  try { const state = host?.nativeArchiveState?.(id); return ["active", "archived"].includes(state) ? state : "unknown"; }
  catch { return "unknown"; }
}
// Subscribe to DSH workspace archive updates while deduplicating unrelated
// workspace list ticks when the host provides nativeArchiveRevision().
function useNativeArchiveWatch(host, active = true) {
  const read = () => {
    try { return typeof host?.nativeArchiveRevision === "function" ? host.nativeArchiveRevision() : null; }
    catch { return null; }
  };
  // Sorting the archive registry on every card edit or timer tick is costly.
  // Only read its revision on mount, activation and actual workspace events.
  const last = React.useRef();
  if (last.current === undefined) last.current = active ? read() : null;
  const [, bump] = React.useState(0);
  React.useEffect(() => {
    if (!active || typeof host?.watchNativeArchive !== "function") return;
    const sync = (force = false) => {
      const next = read();
      if (next === null) {
        if (force) bump((n) => n + 1);
        return;
      }
      if (next !== last.current) {
        last.current = next;
        bump((n) => n + 1);
      }
    };
    const stop = host.watchNativeArchive(() => sync(true));
    sync(false);
    return stop;
  }, [active, host?.watchNativeArchive, host?.nativeArchiveRevision]);
}
function reviewedNativeLink(task, id) {
  return Boolean(id && (task.primarySessionId === id || task.sessions?.some(item => item?.id === id)));
}
function canOfferLinkedArchive(task, host) {
  return Boolean(task.primarySessionId && task.sessions?.some(item => item?.id === task.primarySessionId) &&
    !task.externalRefs?.length && !task.localFiles?.length && typeof host.changeNativeArchive === "function" &&
    archiveSessionState(host, task.primarySessionId) === "active");
}
function nativeArchiveReason(reason) {
  switch (reason) {
    case "shared": return t("其他任务也关联了这个会话，不会在此归档。");
    case "external": return t("外部工具的会话请在原工具中管理。");
    case "not-primary": case "subordinate": return t("只能归档此卡明确关联的 DSH 主会话。");
    case "active": case "active-work": return t("会话仍在运行或等待处理，未归档。");
    case "task-not-archived": return t("先单独归档任务卡，再核对主会话。");
    case "busy": return t("这条会话正在处理其他操作，请稍后重新核对。");
    case "denied": return t("DSH 未允许这次操作，请在 DSH 中核对。");
    case "not-found": return t("DSH 找不到这个会话，请手动核对。");
    case "changed": return t("任务或关联已变化。请关闭并重新核对。");
    default: return t("无法核实 DSH 会话状态，请在 DSH 中核对。");
  }
}
function NativeSessionReview({ receipt, task, host, guarded, returnFocus, onClose, onOpened, onCardChanged }) {
  const { sessionId, mode } = receipt, withTask = mode === "archive-task", archiving = mode !== "restore";
  const dialog = React.useRef(null), alive = React.useRef(true), latest = React.useRef(null);
  const flight = React.useRef(null), invalidated = React.useRef(false);
  const [stage, setStage] = React.useState(archiving ? "loading" : "review");
  const [reason, setReason] = React.useState(""), [restored, setRestored] = React.useState(false);
  const [cardArchived, setCardArchived] = React.useState(false);
  const titleId = React.useId(), noteId = React.useId();
  const sameLink = !guarded && task.id === receipt.id && task.createdAt === receipt.createdAt && reviewedNativeLink(task, sessionId);
  const matches = Boolean(sameLink && task.updatedAt === receipt.expectedUpdatedAt &&
    (!archiving || (Boolean(task.archived) !== withTask && task.primarySessionId === sessionId)));
  const valid = matches && !invalidated.current;
  React.useLayoutEffect(() => {
    if (!matches) invalidated.current = true;
    latest.current = { valid, sameLink, revision: task.updatedAt };
  }, [matches, valid, sameLink, task.updatedAt]);
  React.useLayoutEffect(() => {
    alive.current = true;
    return () => { alive.current = false; flight.current?.check.abort(); flight.current = null; };
  }, []);
  const attached = token => alive.current && flight.current === token;
  const live = token => latest.current?.valid && (token ? attached(token) : alive.current);
  const close = () => {
    // We cannot cancel a dispatched host request. Detach the review synchronously so a late
    // restore cannot start navigation or write into a newly reopened dialog.
    const dispatched = flight.current?.hostSent ? "session" : flight.current?.cardSent ? "task" : null;
    flight.current?.check.abort();
    flight.current = null;
    onClose(dispatched);
  };
  useDialogFocus(dialog, close, returnFocus); useBodyScrollLock(dialog);
  const preview = async (signal, expectedUpdatedAt = receipt.expectedUpdatedAt, plan = withTask) => {
    const result = await command("task.nativeArchivePreview", { id: receipt.id, sessionId, expectedUpdatedAt, ...(plan ? { withTask: true } : {}) }, signal);
    const row = result?.data;
    return row?.sessionId === sessionId && row.eligible === true ? "" : row?.reason || "unverified";
  };
  React.useEffect(() => {
    if (!archiving || !valid) return;
    const cancel = new AbortController();
    (async () => {
      try {
        const denied = await preview(cancel.signal);
        if (cancel.signal.aborted || !live()) return;
        setReason(denied); setStage(denied ? "blocked" : "review");
      } catch (error) {
        if (cancel.signal.aborted || !live()) return;
        setReason(error.status === 409 ? "changed" : "unverified"); setStage("blocked");
      }
    })();
    return () => cancel.abort();
  }, [valid, receipt]);
  const confirm = async () => {
    if (flight.current || !live() || (stage !== "review" && stage !== "open-failed")) return;
    const token = flight.current = { check: new AbortController() };
    const wantsOpenOnly = stage === "open-failed";
    const expected = archiving || wantsOpenOnly ? "active" : "archived";
    try {
      if ((!wantsOpenOnly && typeof host.changeNativeArchive !== "function") ||
          (!archiving && typeof host.openNativeArchiveSession !== "function") ||
          archiveSessionState(host, sessionId) !== expected) {
        setReason("unverified"); setStage(wantsOpenOnly ? "open-failed" : "blocked"); return;
      }
      if (archiving) {
        setStage("checking");
        const denied = await preview(token.check.signal);
        if (!live(token)) return;
        if (denied || archiveSessionState(host, sessionId) !== expected) {
          setReason(denied || "unverified"); setStage("blocked"); return;
        }
      }
      if (!wantsOpenOnly) {
        if (!live(token)) return;
        if (withTask) {
          token.cardSent = true;
          setStage("writing-task");
          const result = await command("task.archive", { id: receipt.id, archived: true, expectedUpdatedAt: receipt.expectedUpdatedAt });
          void onCardChanged();
          if (!attached(token)) return;
          const saved = result?.data;
          if (saved?.id !== receipt.id || saved.createdAt !== receipt.createdAt || saved.archived !== true || !saved.updatedAt) {
            setReason("task-write-unconfirmed"); setStage("blocked"); return;
          }
          token.cardConfirmed = true;
          setCardArchived(true);
          const denied = await preview(token.check.signal, saved.updatedAt, false);
          if (!attached(token)) return;
          // A board refresh may still display the pre-write revision or the exact receipt we just confirmed.
          const current = latest.current;
          if (denied || !current?.sameLink || ![receipt.expectedUpdatedAt, saved.updatedAt].includes(current.revision) ||
              archiveSessionState(host, sessionId) !== expected) {
            setReason(denied || "changed"); setStage("blocked"); return;
          }
        }
        token.hostSent = true; setStage("writing");
        const outcome = await host.changeNativeArchive(sessionId, archiving);
        if (flight.current !== token || !alive.current) return;
        if (!outcome?.ok) { setReason(outcome?.reason || "unverified"); setStage("blocked"); return; }
        if (archiving) { setStage("archived"); return; }
        token.restoreConfirmed = true; setRestored(true);
      }
      // Restore can succeed while navigation becomes stale or fails. Never undo it or repeat it to retry Open.
      if (!live(token)) { if (alive.current && flight.current === token) setStage("open-failed"); return; }
      token.hostSent = true; setStage("opening");
      const opened = await host.openNativeArchiveSession(sessionId);
      if (!alive.current || flight.current !== token) return;
      if (opened?.ok && live(token)) { onOpened(); return; }
      setReason(opened?.reason || "unverified"); setStage("open-failed");
    } catch (error) {
      if (!alive.current || flight.current !== token) return;
      if (token.cardSent) void onCardChanged();
      setReason(error?.status === 409 ? "changed" : token.cardSent && !token.cardConfirmed ? "task-write-unconfirmed" : "unverified");
      setStage(token.restoreConfirmed || wantsOpenOnly ? "open-failed" : "blocked");
    } finally { if (flight.current === token) flight.current = null; }
  };
  const current = archiveSessionState(host, sessionId), openOnly = stage === "open-failed";
  const supported = (openOnly || typeof host.changeNativeArchive === "function") && (archiving || typeof host.openNativeArchiveSession === "function");
  const confirmable = valid && supported && (stage === "review" || openOnly) &&
    current === (archiving || openOnly ? "active" : "archived");
  const waiting = stage === "writing-task" || stage === "writing" || stage === "opening";
  const message = stage === "archived" ? withTask ? t("任务和 DSH 主会话已归档。") : t("已归档 DSH 主会话，任务卡未改动。") :
    stage === "writing-task" ? cardArchived ? t("任务已归档，正在再次核对主会话…") : t("正在归档任务…") :
    waiting ? t("请求已发给 DSH。你可以返回任务卡，已发送的请求不会撤回。") :
    cardArchived ? t("任务已归档，DSH 主会话归档未确认。{0}", [nativeArchiveReason(reason)]) :
    reason === "task-write-unconfirmed" ? t("未能确认任务已归档。请刷新看板核对，尚未请求归档会话。") :
    restored && (!valid || openOnly) ? t("会话已恢复，但未能打开。任务卡未改动。") :
    !valid ? nativeArchiveReason("changed") : stage === "blocked" || openOnly ? nativeArchiveReason(reason) :
    stage === "loading" || stage === "checking" ? t("正在核对任务关联…") :
    !supported ? t("当前 DSH 版本未提供此操作，请在 DSH 的已归档会话列表中核对。") :
    !confirmable ? nativeArchiveReason("unverified") :
    withTask ? t("先归档任务，再核对并归档下方的 DSH 主会话。主会话归档失败时，任务仍保留在归档中。") :
    archiving ? t("确认后只归档下面这个 DSH 会话，不改其他会话或任务。") :
      t("确认后先恢复这个 DSH 会话，再尝试打开；不会恢复或修改任务卡。");
  return h("div", { className:"sk-modal-mask", "data-window-drag-exclude":"", onMouseDown:e => { if(e.target === e.currentTarget) close(); } },
    h("section", {ref:dialog,className:"sk-modal sk-native-review",role:"dialog","aria-modal":"true","aria-labelledby":titleId,"aria-describedby":noteId},
      h("h3",{id:titleId},withTask ? t("归档任务和主会话") : archiving ? t("核对主会话归档") : t("恢复并打开 DSH 会话")),
      h("div", {className:"sk-modal-body"},
        h("dl", {className:"sk-native-targets"},
          withTask ? h(React.Fragment,null,h("dt",null,t("任务")),h("dd",null,receipt.taskTitle)) : null,
          h("dt",null,archiving ? t("DSH 主会话") : t("DSH 会话")),
          h("dd",null,receipt.title || sessionId, receipt.title && receipt.title !== sessionId ? h("span",{className:"sk-note-tiny"},sessionId) : null)),
        h("p",{id:noteId,role:"status"},message)),
      h("div", {className:"sk-modal-foot"},
        h("button",{type:"button",className:"sk-btn ghost","data-sk-initial-focus":true,onClick:close},
          waiting ? t("返回任务卡") : stage === "archived" || stage === "blocked" || openOnly ? t("关闭") : t("取消")),
        confirmable ? h("button",{type:"button",className:cx("sk-btn",archiving ? "danger" : "primary"),onClick:confirm},
          withTask ? t("确认归档任务和主会话") : archiving ? t("确认归档主会话") : openOnly ? t("只重试打开") : t("确认恢复并打开")) : null)));
}
