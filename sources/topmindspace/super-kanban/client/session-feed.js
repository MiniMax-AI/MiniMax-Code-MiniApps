// Some desktop bridges cannot abort a list/get request. Discard late
// deliveries even then. A timed-out write is never retried automatically.
async function inboxRequest(operation, parent, timeout = 45000) {
  const req = new AbortController();
  const cancel = () => req.abort();
  const timer = setTimeout(cancel, timeout);
  parent?.addEventListener("abort", cancel, { once: true });
  try {
    if (parent?.aborted) throw { code: "CANCELLED" };
    const stopped = new Promise((_, reject) => req.signal.addEventListener("abort",
      () => reject({ code: parent?.aborted ? "CANCELLED" : "TIMEOUT" }), { once: true }));
    return await Promise.race([stopped, operation(req.signal)]);
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener("abort", cancel);
  }
}

async function captureFingerprint(id) {
  const bytes = new TextEncoder().encode("mm-session/v1:" + id);
  const hash = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

// Index lazily so an unopened inbox costs nothing. Preserve first-owner
// ordering if a legacy import has the same session on more than one card.
function sessionOwnerLookup(tasks, standalone) {
  let owners;
  const add = (id, task) => { if (id && !owners.has(id)) owners.set(id, task); };
  return row => {
    if (!owners) {
      owners = new Map();
      for (const task of tasks) {
        if (standalone) for (const link of captureLinks(task)) add(link.key, task);
        else {
          add(task.primarySessionId, task);
          for (const item of task.sessions || []) add(item.id, task);
        }
      }
    }
    return owners.get(standalone ? row.key : row.id);
  };
}

// A lost source invalidates the entire proposal, including its destination.
// Keep only edited fields and unapplied pasted text for explicit local copying.
function recoverSessionEdits(draft) {
  if (!draft?.dirty) return null;
  if (draft.recovery) return draft;
  const edits = ["title", "goal", "summary", "steps", "criteria"].map(key => {
    const original = draft.modelKeys?.includes(key) ? draft.model : draft.insight;
    const value = key === "steps" ? original.nextSteps.join("\n") : original[key];
    return draft[key] !== value ? draft[key] : "";
  });
  const recovery = [...edits, draft.earlierText].filter(Boolean).join("\n\n");
  return recovery ? { dirty: true, recovery } : null;
}

// Store metadata and bounded proposals in memory only. Serializing event
// reduction keeps a slow digest from reordering a fast start / reply / finish.
function useSessionFeed(host, tasks, active, expired = false) {
  const source = host.conversations;
  // Owned by this board instance, not by the transient dialog. Keep only one
  // reviewed source and destination. Never serialize replies or user edits.
  const [review, setReview] = React.useState(null);
  const [rows, setRows] = React.useState([]);
  const [watching, setWatching] = React.useState(null);
  const [notice, setNotice] = React.useState("");
  const [check, setCheck] = React.useState(null);
  const [listed, setListed] = React.useState(false);
  const lifecycle = React.useRef({ epoch: 0, stop: null, order: 0 });
  const state = lifecycle.current;
  const owner = React.useMemo(() => sessionOwnerLookup(tasks, host.standalone), [tasks, host.standalone]);
  state.owner = owner;
  state.rows = rows;
  state.tasks = tasks;
  const linked = React.useMemo(() => catchupScope(tasks, host.standalone).size, [tasks, host.standalone]);
  const pause = () => {
    state.epoch++;
    state.stop?.();
    state.stop = null;
    setWatching(null);
  };
  const reset = (recover = false) => {
    pause();
    setReview(recover ? recoverSessionEdits : null);
    setRows([]);
    setListed(false);
    setCheck(null);
    setNotice("");
  };
  React.useLayoutEffect(() => {
    if (expired || (state.source && state.source !== source)) reset(true);
    else if (!active) {
      pause();
      setReview(current => current && { ...current, recheck: true });
    }
    state.source = source;
    return () => { state.epoch++; state.stop?.(); state.stop = null; };
  }, [active, source, expired]);
  const denied = err => {
    if (err?.code !== "PERMISSION_DENIED" && err?.status !== 401 && err?.status !== 403) return false;
    if (state.source === source) {
      reset(true);
      if (err?.code !== "connection-expired") setNotice(host.chatHelp?.denied || t("无法读取会话，请检查权限后重试。"));
    }
    return true;
  };
  // A title-only read outside the inbox can also reveal a lost grant.
  React.useLayoutEffect(() => source?.onReadDenied?.(denied), [source]);
  const fail = (err, current = false) => {
    if (err?.code === "CANCELLED") return;
    if (err?.code === "TIMEOUT") { setNotice(t("看板连接超时，请重试")); return; }
    if (denied(err)) return;
    const missing = err?.code === "SESSION_NOT_FOUND" || err?.status === 404;
    setNotice(missing ? (current && host.chatHelp?.unbound) || t("会话已不可用，请刷新列表。") :
      t("无法读取会话，请检查权限后重试。"));
  };
  const meta = async row => ({
    id: row.id, title: row.title || "", workspaceTitle: row.workspaceTitle || "", status: row.status,
    version: host.standalone ? null : row.version,
    stamp: Number.isSafeInteger(row.updatedAt) && row.updatedAt >= 0 ? row.updatedAt : 0,
    key: host.standalone ? await captureFingerprint(row.id) : null,
  });
  const merge = (incoming, replace) => setRows(previous => mergeSessionRows(previous, incoming, replace));
  const list = async (signal, linkedOnly = false) => {
    const epoch = state.epoch, order = ++state.order;
    setNotice("");
    setCheck(null);
    try {
      const result = await inboxRequest(child => source.list(child), signal);
      const values = await Promise.all(result.slice(0, 50).map(meta));
      if (signal?.aborted || state.epoch !== epoch) return false;
      const report = linkedOnly && catchupReport(values, state.tasks, host.standalone, state.owner);
      const batch = linkedOnly ? report.matches : values;
      if (linkedOnly) {
        setCheck({ at: Date.now(), seen: batch.length, ids: report.ids, newer: report.newer,
          uncertain: report.uncertain, missing: report.missing });
      }
      merge(batch.map(item => ({ ...item, order })), !linkedOnly && !state.stop ? order : 0);
      setListed(true);
      return true;
    } catch (err) { if (state.epoch === epoch) fail(err); }
  };
  const read = async (id, signal) => {
    const epoch = state.epoch, order = ++state.order;
    setNotice("");
    try {
      const value = await inboxRequest(child => source.read(id, child), signal);
      if (!value?.id || (id !== undefined && value.id !== id)) throw { code: "SESSION_NOT_FOUND" };
      const row = { ...await meta(value), order };
      if (signal?.aborted || state.epoch !== epoch) return;
      const old = state.rows.find(item => item.id === row.id);
      if (!row.workspaceTitle && old?.workspaceTitle) row.workspaceTitle = old.workspaceTitle;
      const task = state.owner(row);
      if (old?.order > order || (row.stamp && old?.hostStamp > row.stamp) ||
          (host.standalone && sessionWatermark(task, row) > row.stamp)) {
        setNotice(t("会话已变化，请重新补查。"));
        return;
      }
      const insight = sessionInsight(value);
      const pending = isActiveSession(row.status) || row.status === "pending";
      const last = !pending && value.text ? replySnapshot(insight, row.stamp) : null;
      const previous = value.previous?.text ? replySnapshot(sessionInsight(value.previous), value.previous.updatedAt) : null;
      const prior = last && (previous || priorReply({ last }, old));
      merge([{ ...row, selected: true, proposal: insight, last, prior }]);
      const excerpt = sessionInsightText(value.text);
      return { row, insight, excerpt, input: JSON.stringify({ title: insight.title, reply: excerpt }),
        task, prior, priorFromHost: !!previous, requestId: newCreationIntentId() };
    } catch (err) { if (state.epoch === epoch) fail(err, id === undefined); }
  };
  function watch(id) {
    pause();
    setNotice("");
    const epoch = state.epoch;
    let queue = Promise.resolve();
    const committed = new Map();
    const end = err => {
      if (state.epoch !== epoch) return;
      // MiniMax resolves a running observer on revocation or source deletion.
      // A user pause already advanced epoch, so it never drops the preview.
      if (!err && host.standalone) {
        reset(true);
        setNotice(t("宿主已停止跟踪。请检查会话和读取权限后重新提取。"));
        return;
      }
      pause();
      if (err) fail(err);
      else setNotice(t("跟踪已停止，可重新开启。"));
    };
    try {
      state.stop = source.watch(id, (item, getText) => {
        const order = ++state.order;
        queue = queue.then(async () => {
          if (epoch !== state.epoch) return;
          const row = { ...await meta(item), order, event: true };
          if (epoch !== state.epoch) return;
          const linkedTask = state.owner(row);
          if (id === row.id || (linkedTask && !linkedTask.archived && linkedTask.status !== "done")) {
            if (item.status === "running") committed.delete(row.id);
            const text = item.status === "idle" ? getText() || committed.get(row.id) || ""
              : item.status === "committed" ? getText() || "" : "";
            if (item.status === "committed") {
              if (committed.size >= 50) committed.delete(committed.keys().next().value);
              committed.set(row.id, text.slice(0, 65537));
            } else committed.delete(row.id);
            row.proposal = sessionInsight({ ...row, text, status: item.status === "committed" ? "running" : item.status });
            if (text && item.status === "idle") row.last = replySnapshot(row.proposal, row.stamp);
          }
          merge([row]);
        }).catch(end);
      }, end);
      setWatching(id || "*");
    } catch (err) { end(err); }
  }
  function mark(row, hidden = false) {
    setRows(all => all.map(item => item.id === row.id && item.order <= row.order ?
      { ...item, hidden, seen: true } : item));
  }
  const items = rows.map(row => {
    const task = owner(row);
    const eligible = task && !task.archived && task.status !== "done";
    const unread = !row.seen && !row.hidden && (!task || (eligible && (row.event || row.stamp > sessionWatermark(task, row))));
    return { ...row, task, unread, catchup: eligible && !row.seen && (check?.ids.has(row.id) || (check && unread)) };
  });
  const tracking = watching === "*" ? t("正在自动发现") : watching ?
    t("跟踪中 · {0}", [items.find(item => item.id === watching)?.title || t("未命名会话")]) : "";
  return { items, tracking, check, linked, count: items.filter(item => item.unread).length, listed, watching, notice,
    pause, watch, list, read, mark, reset, denied, review, setReview };
}
