/* ================================ apply =============================== */

let retireHost = null;
function apply(ctx) {
  // DSH may reapply this factory before running the previous effect's destructor.
  retireHost?.();
  const lifetime = boardLifetime = { active: true };
  let releaseHints;
  ctx.effect(() => {
    releaseHints = installActionHints(lifetime);
    return () => releaseHints?.();
  }, "super-kanban: action hints");
  localeService = ctx.get("locale");
  ctx.effect(() => {
    const tag = ensureStyle(), ownerKey = Symbol.for("dsh-super-kanban/style-owner");
    tag[ownerKey] = lifetime;
    return () => { if (tag[ownerKey] === lifetime) { delete tag[ownerKey]; tag.remove(); } };
  }, "super-kanban: styles");
  ctx.effect(() => {
    const sync = (event) => {
      if (event.key !== PREFS_KEY && event.key !== null) return;
      prefsStore.set(readPrefs());
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, "super-kanban: preferences");

  let resourceRequest = 0;
  // A sidebar belongs to one mounted conversation, not to the global layout.
  let sideHandoff = null, openAttempt = 0;
  const cancelSide = () => { ++openAttempt; const old = sideHandoff; sideHandoff = null; old?.wake?.(); };
  const mountedSession = (sidebar) => typeof sidebar?.mounted?.getSnapshot === "function"
    ? sidebar.mounted.getSnapshot() : sidebar?.screen?.()?.sessionId;
  const selectedSession = () => {
    const state = ctx.get("sessions")?.list?.getSnapshot?.();
    return Object.values(state?.byId || {}).find(s => s?.retainedBy?.mainView > 0)?.id;
  };
  const foregroundWatchers = new Map();
  const refreshForegroundStores = () => {
    // Cordis may notify about an optional provider before ctx.get has switched.
    Promise.resolve().then(() => {
      if (lifetime.active) for (const rebind of [...foregroundWatchers.values()]) rebind();
    });
  };
  const cleanup = () => {
    if (retireHost !== cleanup) return;
    retireHost = null;
    for (const stop of foregroundWatchers.keys()) stop();
    releaseHints?.(); releaseHints = null;
    retireBoardLifetime(lifetime);
    clearHostChats();
    cancelSide();
    resourceRequest += 1;
    pendingHandoff = null;
    aiCatalogCache = null;
    aiCatalogProviders = [];
    retireToolCallDetails();
    retireModalLayers(lifetime);
  };
  retireHost = cleanup;
  ctx.effect(() => cleanup, "super-kanban: cleanup");
  ctx.inject?.(["sidebarRight"], (scope) => {
    refreshForegroundStores();
    scope.effect(() => refreshForegroundStores, "super-kanban: watch optional session mount");
  });
  // Desktop file RPCs and the right-sidebar plugin are optional. A Cordis
  // child, not the whole board, follows their service appearance/removal.
  const fileListeners = new Set();
  const filesChanged = () => { for (const listener of fileListeners) listener(); };
  // Subscribe to actual Cordis namespaces. A Remote proxy may synthesize a
  // function for an unknown method, so property probing alone is insufficient.
  const fileRoutes = new Map();
  const activeFiles = () => lifetime.active && (fileRoutes.get("desktopFiles") || fileRoutes.get("session"));
  for (const namespace of ["desktopFiles", "session"]) {
    ctx.inject?.(["remote", "remote." + namespace, "remote.workspaceFiles"], (scope) => {
      const route = { scope, namespace };
      fileRoutes.set(namespace, route);
      filesChanged();
      scope.effect(() => () => {
        if (fileRoutes.get(namespace) !== route) return;
        fileRoutes.delete(namespace);
        filesChanged();
      }, "super-kanban: optional desktop files");
    });
  }
  function nativeFiles() {
    const route = activeFiles();
    if (!route) return null;
    const remote = route.scope.get("remote");
    const api = remote?.[route.namespace];
    const [check, open] = route.namespace === "desktopFiles" ? ["canOpen", "open"] : ["canOpenWorkspacePath", "openWorkspacePath"];
    if (typeof api?.[check] !== "function" || typeof api[open] !== "function") return null;
    return { route, files: remote.workspaceFiles, check: () => api[check](), open: (request, signal) => api[open](request, signal) };
  }
  // DSH 0.4.0-alpha.2 changed stat's second argument from a string to
  // WorkspaceLocation. Read the mounted RPC signature before any request.
  // Never retry a refused call with another signature or execution host.
  function workspaceFileTarget(id, path) {
    const stat = ctx.get("typert")?.remotes?.get?.("workspaceFiles/stat");
    if (stat?.parameters?.[1]?.name !== "location") return path;
    const sessions = ctx.get("sessions"), session = sessions?.binding?.(id)?.session;
    // Only retained sessions expose the execution host. DSH checks the
    // requested local or remote root against the source session on every RPC.
    const host = session?.projections?.faceOf?.("workingDirectoryHost")?.getSnapshot?.();
    if (host != null && (typeof host.id !== "string" || !host.id || host.id.includes("\0"))) return null;
    if (!isHostAbsolutePath(path)) {
      const rows = sessions?.list?.getSnapshot?.()?.byId;
      const row = rows && Object.hasOwn(rows, id) ? rows[id] : null;
      const root = host ? host.cwd : session?.workingDirectory?.() ?? row?.projectionValues?.workingDirectory ?? row?.cwd;
      if (typeof root !== "string" || !isHostAbsolutePath(root) || root.includes("\0")) return null;
      const sep = root.startsWith("/") || !root.includes("\\") ? "/" : "\\";
      path = root.replace(/[/\\]+$/, "") + sep + path.replace(/^(?:\.?[/\\])+/, "");
    }
    return host ? { path, hostId: host.id } : { path };
  }
  // Native DSH archives are global to the host profile, separate from card
  // archives. Never infer them from a card, a filtered session list or a disk file.
  const changingArchive = new Set();
  const archiveOutcome = (ok, reason) => ({ ok, reason });
  const validSessionId = id => typeof id === "string" && !!id && id.trim() === id;
  function nativeArchiveIds() {
    if (!lifetime.active) return null;
    try {
      const snapshot = ctx.get("workspaces")?.list?.getSnapshot?.();
      const ids = snapshot?.archivedSessionIds;
      if (snapshot?.phase !== "ready" || snapshot.state !== "idle" || !Array.isArray(ids)) return null;
      return ids;
    } catch { return null; }
  }
  function nativeArchiveState(id) {
    if (!validSessionId(id)) return "unknown";
    const ids = nativeArchiveIds();
    if (!ids) return "unknown";
    return ids.includes(id) ? "archived" : "active"; // "active" means not archived; not a claim about running work.
  }
  let previousArchiveIds = [], archiveRevision = "ready:";
  function nativeArchiveRevision() {
    const ids = nativeArchiveIds();
    if (!ids) return "unknown";
    // Compare values against our own copy. A host can mutate one list in
    // place, or allocate fresh equivalent arrays on unrelated workspace ticks.
    if (ids.length !== previousArchiveIds.length || previousArchiveIds.some((id, index) => id !== ids[index])) {
      previousArchiveIds = [...ids];
      archiveRevision = "ready:" + (ids.length ? JSON.stringify([...new Set(ids)].sort()) : "");
    }
    return archiveRevision;
  }
  function archiveError(error) {
    // The archive error carries rpcError; rc.5 wraps an unarchive refusal in
    // a plain Error with this exact prefix. Never leak host messages or paths.
    const code = error?.rpcError?.code || error?.code ||
      /^workspace session unarchive failed: ([a-z0-9/-]+):/u.exec(error?.message || "")?.[1];
    const reason = code === "workspace/session-active" ? "active-work"
      : code === "remote-access/denied" ? "denied" : code === "session/not-found" ? "not-found" : "failed";
    return archiveOutcome(false, reason);
  }
  // rc.5 sidebar commands are normally synchronous. Compatible adapters may
  // instead return an explicit refusal or a delayed receipt; bounded by the
  // original navigation budget, never interpret the Promise object as success.
  function sidebarReceipt(value, deadline) {
    const accepted = result => result !== false && result?.ok !== false;
    if (typeof value?.then !== "function") return accepted(value);
    return new Promise(resolve => {
      const timer = setTimeout(() => resolve(false), Math.max(0, deadline - Date.now()));
      Promise.resolve(value).then(result => { clearTimeout(timer); resolve(accepted(result)); },
        () => { clearTimeout(timer); resolve(false); });
    });
  }
  // DSH may keep an old Session binding and sidebar alive behind a global panel.
  // Resolve a *current* surface on each check. null is superseded, false is unavailable;
  // the action returns undefined only when its selected surface is not ready yet.
  async function withSourceSession(id, readSurface, action, timeout = 2000) {
    const request = ++resourceRequest;
    try {
      if (!lifetime.active) return null;
      const initial = readSurface(), initialPanel = hostApi.activePanel();
      if (!initial) return false;
      let navigation, waiting = false, refused = false, seen = false;
      if (initial.id !== id || initialPanel != null) {
        const ui = ctx.get("uiWorkspace");
        if (typeof ui?.openSession !== "function") return false;
        cancelSide();
        const result = ui.openSession(id); // public rc.5 is synchronous; never reselect after a user's navigation
        if (result === false || result?.ok === false) return false;
        if (typeof result?.then === "function") {
          waiting = true;
          Promise.resolve(result).then(value => { waiting = false; refused = value === false || value?.ok === false; },
            () => { waiting = false; refused = true; });
        }
      }
      // A navigation lease is needed even when the right session was already
      // selected: the binding or the sidebar action can still arrive later.
      navigation = ctx.get("layout")?.beginNavigation?.();
      const deadline = Date.now() + timeout;
      do {
        if (!lifetime.active || request !== resourceRequest || navigation?.aborted) return null;
        if (refused) return false;
        const surface = readSurface(), panel = hostApi.activePanel();
        if (!surface) return false;
        if ((panel != null && (seen || panel !== initialPanel)) ||
            (surface.id != null && surface.id !== id && (seen || surface.id !== initial.id))) return null;
        if (!waiting && panel == null && surface.id === id) {
          seen = true;
          try {
            const value = action(surface, deadline);
            if (value !== undefined) {
              if (typeof value?.then !== "function") return value;
              const receipt = await value;
              if (!lifetime.active || request !== resourceRequest || navigation?.aborted ||
                  hostApi.activePanel() != null || readSurface()?.id !== id) return null;
              return receipt;
            }
          } catch (error) {
            if (!/no session surface is mounted/i.test(String(error?.message))) return false;
          }
        }
        await new Promise(resolve => setTimeout(resolve, 50));
      } while (Date.now() < deadline);
    } catch { /* an unavailable host service must not strand the board */ }
    return false;
  }

  function sidebarSurface(method) {
    const sidebar = ctx.get("sidebarRight");
    if (typeof sidebar?.[method] !== "function" || typeof sidebar.mounted?.getSnapshot !== "function") return null;
    return { id: sidebar.mounted.getSnapshot(), sidebar };
  }
  const hostApi = {
    conversations: dshConversations(),
    nativeArchiveState,
    nativeArchiveRevision,
    watchNativeArchive(listener) {
      if (typeof listener !== "function" || !lifetime.active) return () => {};
      try {
        const stop = ctx.get("workspaces")?.list?.subscribe?.(listener);
        return typeof stop === "function" ? stop : () => {};
      } catch { return () => {}; }
    },
    async changeNativeArchive(id, archived) {
      if (!validSessionId(id) || typeof archived !== "boolean") return archiveOutcome(false, "unavailable");
      if (changingArchive.has(id)) return archiveOutcome(false, "busy");
      const want = archived ? "archived" : "active";
      let started = false;
      try {
        const ui = ctx.get("uiWorkspace");
        const method = archived ? "archiveSession" : "unarchiveSession";
        const before = nativeArchiveState(id);
        if (before === "unknown" || typeof ui?.[method] !== "function") return archiveOutcome(false, "unavailable");
        if (before === want) return archiveOutcome(true, "unchanged");
        changingArchive.add(id); started = true;
        const result = await ui[method](id); // no stopActivity, retry, creation or alternative endpoint
        if (result === false || result?.ok === false) return archiveError(result?.error);
        if (nativeArchiveState(id) !== want) return archiveOutcome(false, "unconfirmed");
        return archiveOutcome(true, "changed");
      } catch (error) { return archiveError(error); }
      finally { if (started) changingArchive.delete(id); }
    },
    async openNativeArchiveSession(id) {
      if (changingArchive.has(id)) return archiveOutcome(false, "busy");
      try {
        const state = nativeArchiveState(id), ui = ctx.get("uiWorkspace");
        if (state === "archived") return archiveOutcome(false, "archived");
        if (state !== "active" || typeof ui?.openSession !== "function") return archiveOutcome(false, "unavailable");
        cancelSide();
        const result = await ui.openSession(id); // public rc.5 returns void after selecting; also await async adapters
        if (result === false || result?.ok === false) return archiveError(result?.error);
        // Cordis returns traced proxies; compare ids/snapshots, never service object identity.
        const selected = () => {
          const panel = hostApi.activePanel();
          // A global panel can cover a retained mainView or a not-yet-unmounted sidebar.
          if (panel != null) return false;
          const mounted = ctx.get("sidebarRight")?.mounted;
          if (typeof mounted?.getSnapshot === "function") return mounted.getSnapshot() === id;
          // The sidebar is optional. In that case both the conversation foreground
          // and a single retained mainView must agree; a void open is not evidence.
          const sessions = ctx.get("sessions")?.list?.getSnapshot?.();
          if (panel !== null || sessions?.phase !== "ready" || !sessions.byId) return null;
          if (!(sessions.byId[id]?.retainedBy?.mainView > 0)) return false;
          return !Object.entries(sessions.byId).some(([other, row]) => other !== id && row?.retainedBy?.mainView > 0);
        };
        let seen = selected();
        for (let i = 0; seen === false && i < 12 && lifetime.active; i++) {
          await new Promise(resolve => setTimeout(resolve, 25)); // the next host render may publish its mounted identity
          seen = selected();
        }
        if (nativeArchiveState(id) !== "active" || seen !== true) return archiveOutcome(false, "unconfirmed");
        return archiveOutcome(true, "opened");
      } catch (error) { return archiveError(error); }
    },
    openSession(sessionId) {
      if (!lifetime.active || !validSessionId(sessionId)) return false;
      cancelSide();
      const attempt = openAttempt;
      try {
        const workspace = ctx.get("uiWorkspace");
        if (typeof workspace?.openSession !== "function") return false;
        const panel = hostApi.activePanel(), before = hostApi.currentSession();
        const accepted = value => value !== false && value?.ok !== false;
        const result = workspace.openSession(sessionId);
        // rc.5 returns void synchronously. Other adapters may refuse or reject
        // later. Never report a late receipt into a newer navigation or lifetime.
        if (typeof result?.then !== "function") return accepted(result);
        const finish = ok => {
          if (!lifetime.active || attempt !== openAttempt) return null;
          const now = hostApi.activePanel(), current = hostApi.currentSession();
          if ((now != null && now !== panel) || (current && current !== before && current !== sessionId)) return null;
          return ok;
        };
        return Promise.resolve(result).then(value => finish(accepted(value)), () => finish(false));
      } catch { return false; }
    },
    // true = openTab accepted, false = not available, null = superseded by a later choice.
    async openSide(sessionId, from) {
      cancelSide();
      const request = {};
      sideHandoff = request;
      let layout, previous, left = false, signal, offMounted, timer;
      const stale = () => sideHandoff !== request || signal?.aborted || (left && hostApi.activePanel() !== null);
      try {
        const sidebar = ctx.get("sidebarRight");
        if (typeof sidebar?.openTab !== "function") return false;
        layout = ctx.get("layout");
        previous = hostApi.activePanel();
        const selected = selectedSession();
        const target = sessionId || mountedSession(sidebar) || selected;
        // Never dismiss a global board without a known conversation we can actually return to.
        if (!target && (previous || from === "page" || typeof sidebar.mounted?.getSnapshot === "function")) return false;
        if (target && selected && selected !== target) return false;
        if (previous) {
          if (typeof layout?.selectPanel !== "function") return false;
          layout.selectPanel(null);
          left = true;
          signal = layout.beginNavigation?.();
        }
        const deadline = Date.now() + 2000;
        const wake = () => request.wake?.();
        offMounted = sidebar.mounted?.subscribe?.(wake);
        signal?.addEventListener("abort", wake);
        try {
          for (;;) {
            if (stale() || (selected && selectedSession() !== selected)) return null;
            const mounted = mountedSession(sidebar);
            if (mounted && target && mounted !== target) return null;
            if (mounted || typeof sidebar.mounted?.getSnapshot !== "function") {
              try {
                const receipt = sidebarReceipt(sidebar.openTab(SIDE_KIND, target ? { params: { sessionId: target } } : undefined), deadline);
                const accepted = typeof receipt === "boolean" ? receipt : await receipt;
                if (stale() || (selected && selectedSession() !== selected) ||
                    (mounted && mountedSession(ctx.get("sidebarRight")) !== mounted)) return null;
                if (accepted) { setFloatingOpen(false); return true; }
                break;
              } catch (error) {
                // DSH may publish its session before the sidebar actions have mounted.
                if (!target || !/no session surface is mounted/i.test(String(error?.message))) break;
              }
            }
            const remaining = deadline - Date.now();
            if (remaining <= 0) break;
            await new Promise(resolve => { request.wake = resolve; timer = setTimeout(resolve, Math.min(100, remaining)); });
            clearTimeout(timer);
            request.wake = null;
          }
        } finally {
          signal?.removeEventListener("abort", wake);
        }
      } catch {
        /* A missing/incompatible host service must not strand the user. */
      } finally {
        if (typeof offMounted === "function") offMounted();
        if (sideHandoff === request) request.wake = null;
      }
      if (stale()) return null;
      if (left) {
        try { layout.selectPanel(previous); } catch { /* host is being disposed */ }
      }
      return false;
    },
    openPage() {
      cancelSide();
      try {
        const layout = ctx.get("layout");
        if (layout && typeof layout.selectPanel === "function") {
          layout.selectPanel(PANEL_ID);
          return true;
        }
      } catch {
        /* layout service unavailable */
      }
      return false;
    },
    openTask(id, section = null, receipt = null) {
      if (!hostApi.openPage()) return false;
      setFloatingOpen(false);
      requestedPageTask = { id, section, receipt };
      for (const listener of pageTaskListeners) listener();
      return true;
    },
    /** 当前选中的全局面板 id；会话视图为 null。旧版 DSH 读不到时返回 undefined。 */
    activePanel() {
      try {
        const info = ctx.get("layout")?.panelInfo;
        return typeof info?.getSnapshot === "function" ? info.getSnapshot()?.activePanelId : undefined;
      } catch {
        return undefined;
      }
    },
    watchPanel(listener) {
      try {
        const info = ctx.get("layout")?.panelInfo;
        if (typeof info?.subscribe === "function") return info.subscribe(listener);
      } catch {
        /* layout service unavailable */
      }
      return () => {};
    },
    /** 会话在侧栏里显示的标题（session-titles 等生成后以会话列表为准）。 */
    sessionTitle(sessionId) {
      try {
        const state = ctx.get("sessions")?.list?.getSnapshot?.();
        const title = state?.byId?.[sessionId]?.title;
        return typeof title === "string" ? title.trim() : "";
      } catch {
        return "";
      }
    },
    /** 当前在前台的会话 id（悬浮形态用它决定「放入会话」的目标）。 */
    currentSession() {
      try {
        const panel = hostApi.activePanel();
        if (!lifetime.active || panel != null) return null; // a global panel can cover a retained conversation
        const sidebar = ctx.get("sidebarRight");
        if (typeof sidebar?.mounted?.getSnapshot === "function" || typeof sidebar?.screen === "function") {
          return mountedSession(sidebar) || null;
        }
        // A missing optional sidebar is fine, but a retained session alone
        // cannot prove that the conversation is in front on an unknown layout.
        const list = panel === null ? ctx.get("sessions")?.list?.getSnapshot?.() : null;
        if (list?.phase !== "ready" || !list.byId) return null;
        const main = Object.keys(list.byId).filter(id => list.byId[id]?.retainedBy?.mainView > 0);
        return main.length === 1 ? main[0] : null;
      } catch {
        return null;
      }
    },
    // Coverage means both the global layout and our authoritative session
    // store are observable. Old hosts may expose a screen() read only.
    watchCurrentSession(listener, onCoverage) {
      if (!lifetime.active || typeof listener !== "function") return null;
      let release = [], active = true;
      const notify = () => { if (active && lifetime.active) listener(); };
      const clear = () => {
        for (const off of release.splice(0)) { try { off(); } catch { /* retired host */ } }
      };
      const observe = (store) => {
        if (typeof store?.getSnapshot !== "function" || typeof store?.subscribe !== "function") return false;
        try {
          const off = store.subscribe(notify);
          if (typeof off !== "function") return false;
          release.push(off);
          return true;
        } catch { return false; }
      };
      const rebind = () => {
        if (!active || !lifetime.active) return;
        clear();
        let covered = false;
        try {
          const sidebar = ctx.get("sidebarRight");
          const panelObserved = observe(ctx.get("layout")?.panelInfo);
          const viewObserved = typeof sidebar?.mounted?.getSnapshot === "function" ? observe(sidebar.mounted) :
            typeof sidebar?.screen !== "function" && observe(ctx.get("sessions")?.list);
          covered = panelObserved && viewObserved;
        } catch { /* an incomplete old host retains a visible-only fallback */ }
        onCoverage?.(covered);
        notify();
      };
      const stop = () => {
        if (!active) return;
        active = false;
        foregroundWatchers.delete(stop);
        clear();
      };
      foregroundWatchers.set(stop, rebind);
      rebind();
      return stop;
    },
    /** 关闭正在显示的右侧看板标签页；其他标签页不受影响。 */
    closeSide() {
      let closed = false;
      for (const close of [...sideClosers]) {
        try {
          if (close()) closed = true;
        } catch {
          /* tab already gone */
        }
      }
      if (closed) return true;
      try {
        const sidebarRight = ctx.get("sidebarRight");
        const tab = sidebarRight?.active?.();
        const shown = typeof sidebarRight?.isExpanded !== "function" || sidebarRight.isExpanded();
        if (shown && tab?.kind === SIDE_KIND && typeof sidebarRight.close === "function") {
          sidebarRight.close(tab.id);
          return true;
        }
      } catch {
        /* sidebar service unavailable */
      }
      return false;
    },
    /**
     * 三种形态互斥：打开全局或右侧看板时收起悬浮面板；
     * 打开悬浮看板时回到会话并关闭右侧看板标签页。
     */
    openSurface(surface, sessionId, from) {
      if (surface === "page") {
        if (!hostApi.openPage()) return false;
        setFloatingOpen(false);
        return true;
      }
      if (surface === "side") return hostApi.openSide(sessionId, from);
      cancelSide();
      if (surface !== "float") return false;
      if (from === "page" || hostApi.activePanel() === PANEL_ID) {
        try {
          ctx.get("layout").selectPanel(null);
        } catch {
          /* layout service unavailable */
        }
      }
      hostApi.closeSide();
      setFloatingOpen(true);
      return true;
    },
    openChat(seed) {
      overlayChatStore.set({ ...(seed || {}), token: Date.now() });
      return true;
    },
    async prepareSession(workspaceId, prompt, mayPlace) {
      const superseded = { reason: "superseded" };
      if (!lifetime.active) return superseded;
      const ui = ctx.get("uiWorkspace");
      const sessions = ctx.get("sessions");
      const input = ctx.get("conversation")?.input;
      if (!workspaceId || typeof ui?.openWorkspace !== "function" || typeof sessions?.binding !== "function" ||
          typeof input?.requestDraftInitialization !== "function") return null;
      cancelSide();
      const attempt = openAttempt, current = () => lifetime.active && attempt === openAttempt && (!mayPlace || mayPlace());
      let placement = null;
      const occupied = new Error("preserved workspace draft");
      try {
        const receipt = await ui.openWorkspace(workspaceId, (sessionId) => {
          // rc.5 releases its temporary reference if this callback throws before selection.
          if (!current()) throw new Error("superseded workspace navigation");
          const binding = sessions.binding(sessionId);
          if (!binding) throw new Error(t("新会话输入框尚未就绪"));
          const result = input.requestDraftInitialization(binding, { prompt, whenDraftExists: "keep" });
          // DSH may reuse a blank conversation with an unsent draft. Abort
          // before selection so both the old text and this review stay visible.
          if (result === "preserved") {
            placement = { sessionId, result };
            throw occupied;
          }
          if (result !== "applied") throw new Error(t("新会话输入框暂不可写"));
          placement = { sessionId, result };
        });
        if (!current()) return superseded;
        if (receipt === false || receipt?.ok === false) return null;
        // rc.5 resolves without calling beforeOpen when another navigation wins.
        return placement || superseded;
      } catch (error) {
        if (!current()) return superseded;
        if (error === occupied) return placement;
        throw error;
      }
    },
    canOpenResource() {
      return Boolean(sidebarSurface("openResource"));
    },
    async openResource(sessionId, path) {
      if (!validSessionId(sessionId) || typeof path !== "string" || path.includes("\0")) return false;
      const raw = path.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
      if (!raw.replace(/^\/+/, "") || raw.split("/").includes("..")) return false;
      // Match DSH sessionFileAddress. Reject invalid UTF-16 before navigation.
      const encode = segment => encodeURIComponent(segment).replace(/%3A/gi, ":");
      let prefix;
      try { prefix = "dsh-resource://file/session/" + encode(sessionId) + "/"; encodeURIComponent(raw); }
      catch { return false; }
      return (await withSourceSession(sessionId, () => sidebarSurface("openResource"),
        ({ sidebar }, deadline) => {
          // Resolve after navigation so the source's execution host is available.
          const target = workspaceFileTarget(sessionId, raw);
          if (!target) return false;
          const normalized = (target.path || raw).replace(/\\/g, "/");
          const query = target.hostId ? "?host=" + encodeURIComponent(target.hostId) : "";
          return sidebarReceipt(sidebar.openResource(prefix + normalized.split("/").map(encode).join("/") + query), deadline);
        })) === true;
    },
    watchNativeFiles(listener) {
      fileListeners.add(listener);
      return () => fileListeners.delete(listener);
    },
    isLocalFileTarget(sessionId, path) {
      try {
        const target = workspaceFileTarget(sessionId, path);
        return Boolean(target && !target.hostId);
      } catch { return false; }
    },
    async canOpenNativeFile() {
      try {
        const handled = nativeFiles();
        if (!handled) return false;
        const result = await handled.check();
        return handled.route === activeFiles() && result?.ok === true && result.value === true;
      } catch {
        return false;
      }
    },
    async openNativeFile(path, action, sessionId) {
      if (typeof path !== "string" || !path || path.includes("\0") || path.split(/[/\\]/).includes("..") ||
          !["open", "reveal"].includes(action)) return false;
      try {
        const handled = nativeFiles();
        if (!handled || (sessionId && typeof handled.files?.stat !== "function")) return false;
        return await inboxRequest(async signal => {
          // DSH requires the canonical Host path. Resolve symlink aliases using the exact source Session.
          let resolved = path;
          if (sessionId) {
            const target = workspaceFileTarget(sessionId, path);
            if (!target || target.hostId) return false;
            const file = await handled.files.stat(sessionId, target, signal);
            if (!file?.ok) return false;
            if (typeof target === "object") {
              const current = workspaceFileTarget(sessionId, path);
              if (current?.hostId || current?.path !== target.path) return false;
            }
            resolved = file.value?.absolutePath;
          }
          if (!isHostAbsolutePath(resolved) || handled.route !== activeFiles() || signal.aborted) return false;
          const request = action === "reveal" ? { path: resolved, action } : { path: resolved };
          const result = await handled.open(request, signal);
          return result?.ok === true && result.value?.opened === true;
        }, null, 10_000);
      } catch {
        return false;
      }
    },
    async openTerminal(sessionId) {
      if (typeof sessionId !== "string" || !sessionId) return false;
      return withSourceSession(sessionId, () => ctx.get("sidebarRightTabs")?.get?.("terminal") ? sidebarSurface("openTab") : null,
        ({ sidebar }, deadline) => sidebarReceipt(sidebar.openTab("terminal", { params: {} }), deadline)); // show a tab; never run a command
    },
    async placeDraft(sessionId, prompt, mayPlace) {
      const sid = String(sessionId || "");
      if (!sid) return { ok: false, reason: "missing-session" };
      const readSurface = () => {
        const sessions = ctx.get("sessions"), input = ctx.get("conversation")?.input;
        // No proof of a foreground conversation (including older hosts): leave the copy fallback available.
        if (hostApi.activePanel() === undefined || typeof sessions?.binding !== "function" ||
            typeof input?.requestDraftInitialization !== "function") return null;
        const mounted = ctx.get("sidebarRight")?.mounted;
        if (typeof mounted?.getSnapshot === "function") return { id: mounted.getSnapshot(), sessions, input };
        const list = sessions.list?.getSnapshot?.();
        if (list?.phase !== "ready" || !list.byId) return null;
        const main = Object.entries(list.byId).filter(([, row]) => row?.retainedBy?.mainView > 0);
        return { id: main.length === 1 ? main[0][0] : undefined, sessions, input };
      };
      const outcome = await withSourceSession(sid, readSurface, ({ sessions, input }) => {
        if (mayPlace && !mayPlace()) return { ok: false, reason: "superseded" };
        const binding = sessions.binding(sid);
        if (binding) return { ok: true, result: input.requestDraftInitialization(binding, {
          prompt: String(prompt || ""), whenDraftExists: "keep",
        }) };
      }, 3000);
      return outcome || { ok: false, reason: outcome === null ? "superseded" : "unavailable" };
    },
  };

  const baseProps = Object.freeze({
    host: hostApi,
    openSession: (sessionId) => hostApi.openSession(sessionId),
  });
  // S3：任何 render 异常都被错误边界接住，只坏插件面板。
  const WithSessionStatus = (props) => {
    const active = props.surface !== "side" || props.visible !== false;
    const lastVisible = React.useRef(null);
    // Host status updates can arrive for every session in the app. A hidden
    // board keeps its last selection instead of reprojecting all its cards.
    const select = React.useCallback((snapshot) => active ? snapshot : lastVisible.current, [active]);
    const sessionStatuses = useQuestionUpdates(props.useSessionStatus(select), active);
    React.useLayoutEffect(() => { if (active) lastVisible.current = sessionStatuses; }, [active, sessionStatuses]);
    return h(BoardPage, { ...props, sessionStatuses });
  };
  const board = (props) => h(LocaleBoundary, { render: () => h(BoardErrorBoundary, null,
    h(typeof props.useSessionStatus === "function" ? WithSessionStatus : BoardPage, props)) });

  const PageKanbanBody = (slotProps) => board({ ...(slotProps || {}), ...baseProps, surface: "page" });
  const SideKanbanBody = (slotProps) => {
    const info = slotProps?.useTabInfo?.();
    const sessionId = slotProps?.sessionId || info?.tab?.navigation?.params?.sessionId || null;
    return board({ ...(slotProps || {}), ...baseProps, sessionId, surface: "side", closeTab: info?.tab?.actions?.close,
      visible: info?.tab?.visible !== false });
  };

  function KanbanSidebarIcon({ size }) {
    return h(Icon, { name: "board", size: size || 18 });
  }

  const HeaderKanbanButton = (slotProps) => h(LocaleBoundary, { render: () => h(HeaderEntry, { host: hostApi, sessionId: slotProps?.sessionId }) });

  {
    ctx.slots.inject("main", function* () {
      yield ctx.slots.register({ name: "main", key: PANEL_ID, locale: NS }, PageKanbanBody);
    });
    ctx.slots.inject("sidebar.panellist", () =>
      ctx.slots.register(
        {
          name: "sidebar.panellist",
          id: PANEL_ID,
          order: 2,
          label: () => t("任务看板"),
          locale: NS,
        },
        KanbanSidebarIcon,
      ),
    );
  }

  {
    ctx.inject?.(["sidebarRightTabs", "sidebarRight"], (sideCtx) => {
      sideCtx.effect(
        () => sideCtx.sidebarRightTabs.register({
          id: SIDE_ID,
          kind: SIDE_KIND,
          priority: "extension",
          title: () => t("任务看板"),
          guide: [
            {
              id: "kanban",
              order: 20,
              title: () => t("任务看板"),
              description: () => t("各工作区会话的智能任务看板"),
            },
          ],
        }),
        "super-kanban: side tab type",
      );
    });
    ctx.slots.inject("sidebar.right.pane.tab", () =>
      ctx.slots.register({ name: "sidebar.right.pane.tab", key: SIDE_ID }, SideKanbanBody),
    );
    ctx.slots.inject("conversation.session.header.utilities", () =>
      ctx.slots.register(
        { name: "conversation.session.header.utilities", id: "super-kanban-open", order: -4 },
        HeaderKanbanButton,
      ),
    );
  }
  ctx.slots.inject("shell.overlay", () =>
    ctx.slots.register({ name: "shell.overlay", id: "super-kanban-summary" },
      (props) => h(LocaleBoundary, { render: () => h(React.Fragment, null,
        h(BoardErrorBoundary, { quiet: true }, h(FloatingEntry, { ...props, host: hostApi })),
        h(BoardErrorBoundary, { quiet: true }, h(OverlayChat, { host: hostApi }))) })));
}

// The DSH scanner owns background indexing. The inbox takes one bounded snapshot
// from that index on demand, without launching a second scanner or AI route.
function dshConversations() {
  function turnText(events, range) {
    if (!range) return "";
    const rows = events.filter(event => event.seq > range.after && event.seq < range.before);
    const last = kind => rows.findLast(event => event.kind === kind)?.text;
    return [last("assistant"), last("todo"), ...rows.filter(event => event.kind === "deliverable").map(event => event.text)]
      .filter(Boolean).join("\n");
  }
  async function lookup(query, signal) {
    const { sessions } = await apiRequest("/sessions?q=" + encodeURIComponent(query), { signal });
    return sessions.filter(item => !item.ignored && !item.parentId).map(item => ({
      id: item.id, title: item.title, status: item.isLive ? "running" : item.lastTurnEnd,
      workspaceTitle: item.workspaceTitle, updatedAt: item.lastActivityAt,
    }));
  }
  return {
    list: signal => lookup("", signal),
    searchMetadata: lookup,
    async read(id, signal) {
      const { session, events } = await apiRequest("/session/" + encodeURIComponent(id) + "?limit=180", { signal });
      if (!session?.id || session.id !== id || session.parentSession || session.delegationDepth > 0 || session.reviewTurns?.unavailable) {
        throw { code: "SESSION_NOT_FOUND" };
      }
      const { current, previous } = session.reviewTurns || {};
      // An older service can supply a single completed reply. It cannot
      // disambiguate multiple turns, so don't guess at a preceding checklist.
      const legacy = !session.reviewTurns && session.turns === 1 && session.status === "completed";
      const last = legacy && events.findLast(event => event.kind === "assistant" || event.kind === "user");
      const body = legacy ? (last?.kind === "assistant" ? last.text : "") : turnText(events, current);
      const status = session.isLive ? "running" : current?.status || (legacy ? "completed" : "pending");
      const priorText = turnText(events, previous);
      return { id, title: session.title, workspaceTitle: session.workspaceTitle, updatedAt: session.lastActivityAt, version: session.reviewVersion,
        status: !body && status === "completed" ? "pending" : status,
        text: !body || session.isLive ? "" : [session.goalText && t("目标：") + session.goalText, body].filter(Boolean).join("\n"),
        ...(priorText && { previous: { status: previous.status, updatedAt: previous.updatedAt, text: priorText } }) };
    },
  };
}
