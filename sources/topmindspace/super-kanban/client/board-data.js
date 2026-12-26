/**
 * /state 内容指纹：同一份数据返回同一签名；变化时 useBoardData 才替换 data 触发重渲染。
 * v0.5.1 轻量化（审计 S5）：不再 stringify 完整 payload —— tasks[].evidence / keyFacts / sessions
 * 等大字段每轮可达数十 KB，4s（扫描中 1.2s）轮询会持续占用主线程。签名覆盖所有会驱动 UI 的字段：
 *  - tasks：顺序 + id / updatedAt / status / archived。按 Host 契约，任何任务字段更新（title、goal、
 *    priority、progress、ai、subtasks…）都会同时刷新 updatedAt，新增/删除任务会改变列表；
 *  - scan：整体 stringify（全部为标量，很小；state/message/aiCalls/aiBudget/aiPending/error… 都用于页头与播报）；
 *  - settings / usage / stats / activity / workspaces：对象较小，整体 stringify（含嵌套字段）。
 * 不覆盖：tasks 的大数组「内容」（evidence 等）——按契约不会脱离 updatedAt 单独变化；
 * generatedAt 每轮都变，和旧实现一样不参与比较。
 */
function stateSignature(payload) {
  if (!payload || typeof payload !== "object") return "";
  try {
    const tasks = Array.isArray(payload.tasks) ? payload.tasks : [];
    return JSON.stringify({
      tasks: tasks.map((task) => (task ? [task.id, task.updatedAt, task.status, task.archived === true, task.casualConversation === true] : null)),
      scan: payload.scan || null,
      lastManualScan: payload.lastManualScan || null,
      capabilities: payload.capabilities || null,
      storage: payload.storage || null,
      maintenance: payload.maintenance || null,
      writeOverlaps: payload.writeOverlaps || null,
      settings: payload.settings || null,
      aiRoute: payload.aiRoute || null,
      usage: payload.usage || null,
      stats: payload.stats || null,
      activity: payload.activity || null,
      workspaces: payload.workspaces || null,
      projects: payload.projects || null,
      ideas: payload.ideas || null,
      localSources: payload.localSources || null,
    });
  } catch {
    return "";
  }
}

let sharedStateRequest = null;
let previousBoardResponse = null;
let stateGeneration = 0;

function invalidateBoardState() {
  stateGeneration += 1;
  boardRefresh?.notify();
}

// Cancel the obsolete reader, not the other active surfaces sharing the current entry.
function abortBoardRequest() {
  const entry = sharedStateRequest;
  sharedStateRequest = null;
  entry?.abort();
}

function requestBoardState() {
  const language = activeLanguage();
  if (sharedStateRequest?.generation !== stateGeneration || sharedStateRequest.language !== language) {
    abortBoardRequest();
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, 12_000);
    const entry = { generation: stateGeneration, language, abort() { clearTimeout(timer); controller.abort(); } };
    const cached = previousBoardResponse?.language === language ? { ...previousBoardResponse } : { language };
    entry.promise = apiRequest("/state?maintenance=summary", { signal: controller.signal,
      ...(cached.etag ? { headers: { "If-None-Match": cached.etag } } : {}) }, cached)
      .then((payload) => {
        if (!Array.isArray(payload?.tasks)) throw new Error(t("未收到任务列表，请重试。"));
        entry.etag = cached.etag;
        entry.notModified = Boolean(cached.notModified);
        if (entry.generation === stateGeneration && entry.language === activeLanguage()) previousBoardResponse = cached;
        return payload;
      })
      .catch((error) => {
        if (timedOut || error?.name === "TimeoutError") throw new Error(t("看板连接超时，请重试"));
        if (error?.name === "TypeError") throw new Error(t("暂时无法连接看板，请重试。"));
        throw error;
      })
      .finally(() => {
        clearTimeout(timer);
        if (sharedStateRequest === entry) sharedStateRequest = null;
      });
    sharedStateRequest = entry;
  }
  return sharedStateRequest;
}

// Cordis owns the application lifetime; React independently owns each board surface.
// A host effect can be disposed before React releases the page, sidebar or floating view.
let boardLifetime = { active: true };
let boardRefresh = null;

function subscribePanelVisibility(notify) {
  document.addEventListener("visibilitychange", notify);
  return () => document.removeEventListener("visibilitychange", notify);
}
const panelVisible = () => !document.hidden;

function stopBoardRequests() {
  stateGeneration += 1;
  abortBoardRequest();
  previousBoardResponse = null;
  const controller = boardRefresh;
  boardRefresh = null;
  controller?.dispose();
}

function retireBoardLifetime(lifetime) {
  if (lifetime !== boardLifetime || !lifetime.active) return;
  lifetime.active = false;
  stopBoardRequests();
}

// Some hosts bind credentials to a single app run. Keep the UI and drafts
// mounted, but retire this page's readers and event stream on expiry.
function expireBoardConnection(lifetime) {
  if (lifetime !== boardLifetime || !lifetime.active || lifetime.connectionExpired) return;
  lifetime.connectionExpired = true;
  const tokens = [...(boardRefresh?.subscribers.values() || [])];
  stopBoardRequests();
  for (const token of tokens) token.onExpired?.(true);
}

function createBoardRefresh(lifetime) {
  const connectedPollMs = lifetime.transport?.connectedPollMs;
  const subscribers = new Map();
  // Patches live only for the duration of their write. An unchanged ETag is
  // authoritative again as soon as the write settles, including on failure.
  const pending = new Set();
  let retired = false, timer = null, eventTimer = null, stream = null, reconnectTimer = null, reconnectDelay = 3000;
  let receivingEvents = false, missedEvents = false, readFailed = false;
  const live = () => !retired && subscribers.size > 0;
  const refresh = () => {
    if (!live() || document.hidden) return;
    // A callback can synchronously release/re-register another surface while iterating.
    for (const [load, token] of [...subscribers]) if (subscribers.get(load) === token) {
      try { load(true)?.catch?.(error => console.warn("[super-kanban] board refresh failed", error)); }
      catch (error) { console.warn("[super-kanban] board refresh failed", error); }
    }
  };
  const schedule = () => {
    clearTimeout(timer);
    if (!live() || document.hidden) return;
    const idleDelay = connectedPollMs && receivingEvents && !readFailed ? connectedPollMs : POLL_MS;
    const delay = [...subscribers.values()].some(token => token.scanning) ? POLL_SCAN_MS : idleDelay;
    timer = setTimeout(() => { refresh(); schedule(); }, delay);
  };
  const notify = () => {
    if (!live() || document.hidden || eventTimer) return;
    eventTimer = setTimeout(() => { eventTimer = null; refresh(); }, 180);
  };
  const closeStream = () => {
    const old = stream; stream = null;
    receivingEvents = false;
    try { old?.close(); } catch { /* Already detached from this controller. */ }
  };
  const scheduleReconnect = () => {
    if (!live() || reconnectTimer || document.hidden) return;
    const delay = reconnectDelay;
    reconnectDelay = Math.min(reconnectDelay * 2, 30_000);
    reconnectTimer = setTimeout(() => { reconnectTimer = null; connectStream(); }, delay);
  };
  const connectStream = () => {
    if (!live() || document.hidden || typeof EventSource !== "function" || (stream && stream.readyState !== EventSource.CLOSED)) return;
    closeStream();
    try {
      const source = stream = new EventSource(new URL(`${API}/events`, document.baseURI));
      const current = () => live() && stream === source;
      source.addEventListener("open", () => {
        if (!current()) return;
        reconnectDelay = 3000;
        if (!connectedPollMs || receivingEvents) return;
        receivingEvents = true;
        // A reconnect can complete before the next fallback poll.
        if (missedEvents) notify();
        missedEvents = false;
        schedule();
      });
      source.addEventListener("changed", () => { if (current()) invalidateBoardState(); });
      source.addEventListener("scan", () => { if (current()) notify(); });
      source.addEventListener("error", () => {
        if (!current()) return;
        if (connectedPollMs) {
          missedEvents = true;
          if (receivingEvents) { receivingEvents = false; schedule(); }
        }
        if (source.readyState === EventSource.CLOSED) scheduleReconnect();
      });
    } catch { closeStream(); }
  };
  const visible = () => {
    if (!live()) return;
    if (!document.hidden) {
      reconnectDelay = 3000;
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
      connectStream();
    }
    refresh(); schedule();
  };
  return {
    subscribers, notify, schedule,
    patch(update, hold) {
      if (hold) pending.add(update);
      for (const token of subscribers.values()) token.patch?.(update);
      return () => pending.delete(update);
    },
    publish(entry, payload) {
      if (entry.published === this) return;
      entry.published = this;
      for (const apply of pending) payload = apply(payload);
      const stamp = pending.size ? "" : entry.language + ":" + (entry.etag || stateSignature(payload));
      for (const token of subscribers.values()) token.receive?.(payload, stamp);
    },
    setReadFailed(failed) {
      // SSE may still be healthy while /state is temporarily unavailable.
      if (!connectedPollMs || readFailed === failed) return;
      readFailed = failed;
      schedule();
    },
    start() { document.addEventListener("visibilitychange", visible); connectStream(); },
    dispose() {
      if (retired) return;
      retired = true;
      subscribers.clear(); // Retire tokens before any close / removal can dispatch a final event.
      pending.clear();
      clearTimeout(timer); clearTimeout(eventTimer); clearTimeout(reconnectTimer);
      closeStream();
      document.removeEventListener("visibilitychange", visible);
    },
  };
}

function subscribeBoardRefresh(load, lifetime = boardLifetime, onExpired, patch, receive) {
  if (!lifetime.active || lifetime !== boardLifetime) return () => {};
  if (lifetime.connectionExpired) { onExpired?.(true); return () => {}; }
  const first = !boardRefresh;
  const controller = boardRefresh ||= createBoardRefresh(lifetime);
  const token = { scanning: false, onExpired, patch, receive };
  controller.subscribers.set(load, token);
  if (first) controller.start();
  controller.schedule();
  const owns = () => boardRefresh === controller && controller.subscribers.get(load) === token;
  const release = () => {
    if (!owns()) return;
    controller.subscribers.delete(load);
    if (controller.subscribers.size) return controller.schedule();
    boardRefresh = null;
    // A hidden/detached surface must catch up, without invalidating a newer controller's reads.
    if (sharedStateRequest) { stateGeneration += 1; abortBoardRequest(); }
    controller.dispose();
  };
  release.setScanning = scanning => {
    if (owns()) { token.scanning = scanning; controller.schedule(); }
  };
  return release;
}

function useBoardData(active = true) {
  const language = useActiveLanguage();
  const [data, setData] = React.useState(null);
  const [error, setError] = React.useState(null);
  const [loading, setLoading] = React.useState(true);
  const [connectionExpired, setConnectionExpired] = React.useState(() => Boolean(boardLifetime.connectionExpired));
  const inflight = React.useRef(null);
  const mounted = React.useRef(true);
  const signature = React.useRef("");
  const participating = React.useRef(active);
  const lifetime = React.useRef(boardLifetime).current;
  const subscription = React.useRef(null);

  // Stay mounted to preserve local drafts. Retire this surface's interest
  // before passive effects run, even if a previous request resolves late.
  React.useLayoutEffect(() => {
    participating.current = active;
    return () => { participating.current = false; inflight.current = null; };
  }, [active]);

  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const receive = React.useCallback((payload, stamp) => {
    if (!participating.current || !mounted.current || !lifetime.active) return;
    if (!stamp || stamp !== signature.current) {
      signature.current = stamp;
      setData(payload);
    }
  }, [lifetime]);

  const load = React.useCallback(async (silent) => {
    if (!lifetime.active || lifetime.connectionExpired || !participating.current) return null;
    const entry = requestBoardState();
    if (inflight.current?.entry === entry) return inflight.current.task;
    if (!silent) setLoading(true);
    const isCurrent = () => lifetime.active && mounted.current && participating.current && inflight.current?.entry === entry &&
      entry.generation === stateGeneration && entry.language === activeLanguage();
    const task = entry.promise
      .then((payload) => {
        if (!isCurrent()) return null;
        boardRefresh?.setReadFailed(false);
        // Reconcile every visible reader, even when only one requested a
        // refresh. A newly mounted surface can load before its subscription.
        if (boardRefresh?.subscribers.has(load)) boardRefresh.publish(entry, payload);
        else receive(payload, entry.language + ":" + (entry.etag || stateSignature(payload)));
        setError(null);
        setLoading(false);
        return payload;
      })
      .catch((cause) => {
        if (!isCurrent()) return null;
        boardRefresh?.setReadFailed(true);
        setError(String(cause?.message || cause));
        setLoading(false);
        return null;
      })
      .finally(() => {
        if (inflight.current?.entry === entry) inflight.current = null;
      });
    inflight.current = { entry, task };
    return task;
  }, []);

  React.useEffect(() => {
    if (active && !document.hidden) void load(true);
  }, [active, load, language]);

  const scanning = data?.scan?.state === "running";
  React.useEffect(() => {
    if (!active) return;
    const release = subscription.current = subscribeBoardRefresh(load, lifetime, setConnectionExpired,
      update => receive(update, ""), receive);
    return () => {
      if (subscription.current === release) subscription.current = null;
      release();
    };
  }, [active, load, lifetime, receive]);
  React.useEffect(() => { if (active) subscription.current?.setScanning?.(scanning); }, [active, load, scanning]);

  const applyLocalState = React.useCallback((update, hold = false) => {
    if (!lifetime.active || lifetime !== boardLifetime || lifetime.connectionExpired) return () => {};
    if (boardRefresh) return boardRefresh.patch(update, hold);
    receive(update, "");
    return () => {};
  }, [lifetime, receive]);
  return { data, error: connectionExpired ? lifetime.transport.expiredMessage() : error,
    loading: loading && !connectionExpired, connectionExpired, reload: load, setData: applyLocalState };
}
