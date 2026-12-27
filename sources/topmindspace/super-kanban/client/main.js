/**
 * Super Kanban — DSH browser entry.
 *
 * DSH client plugin: a full-page "task command deck" that
 * turns workspace sessions into a maintainable kanban. Talks to the host half
 * through /super-kanban/api/* and DSH's native client services. The distributable client.js is assembled from client/ with no runtime dependencies.
 */
window.__ModuleLoader__.load({
  id: "dsh-super-kanban",
  factory: (require) => {
    const React = require("react");
    /* board:start */
    /* client:build */
    /* include:locale */
    /* include:acceptance */
    /* include:todo-progress */
    /* include:session-steps */
    const h = React.createElement;

    const PANEL_ID = "super-kanban";
    const NS = "superKanban";
    const API = "super-kanban/api";
    const POLL_MS = 4000;
    const POLL_SCAN_MS = 1200;

    const SIDE_KIND = "super-kanban";
    const SIDE_ID = "dsh-super-kanban/panel";
    const PREFS_KEY = "dsh-super-kanban:prefs";
    // 同一块看板的三种形态，任一时刻只显示其中一种。
    const SURFACES = { get page() { return t("全局看板"); }, get side() { return t("右侧看板"); }, get float() { return t("悬浮看板"); } };
    const SURFACE_ICONS = { page: "surfacePage", side: "panelRight", float: "surfaceFloat" };
    const SURFACE_HINTS = {
      get page() { return t("占满主区域，适合规划、整理与回顾"); },
      get side() { return t("停靠在会话右侧，边执行边跟进"); },
      get float() { return t("悬浮在会话之上，随手查看、验收与快聊"); },
    };
    const FLOAT_STYLES = { get badge() { return t("圆形图标"); }, get pill() { return t("紧凑胶囊"); }, get bar() { return t("状态条"); } };
    const FLOAT_SUMMARIES = { get acceptance() { return t("待验收"); }, get attention() { return t("待处理"); }, get running() { return t("运行中"); } };
    const FLOAT_TABS = { get acceptance() { return FLOAT_SUMMARIES.acceptance; }, get attention() { return FLOAT_SUMMARIES.attention; }, get running() { return FLOAT_SUMMARIES.running; }, get recent() { return t("最近"); } };
    // 悬浮入口上方的待审批条：只收刚结束、还没点头的会话。
    const REVIEW_STRIP_LIMIT = 3;
    // 文件夹圆标的固定调色板：按工作区 id 稳定取色，超出后循环。
    const FOLDER_COLORS = ["#2563EB", "#7C3AED", "#0F766E", "#B45309", "#BE123C", "#A21CAF", "#A16207", "#15803D"];

    function folderGlyph(name) {
      const first = Array.from(String(name || "").trim())[0];
      return first ? first.toUpperCase() : t("任");
    }

    function folderColor(seed) {
      // FNV-1a + 终混：短 id、相似前缀也能落到不同色位。
      let hash = 0x811c9dc5;
      for (const char of String(seed || "")) {
        hash ^= char.codePointAt(0);
        hash = Math.imul(hash, 0x01000193) >>> 0;
      }
      hash ^= hash >>> 16;
      hash = Math.imul(hash, 0x85ebca6b);
      hash ^= hash >>> 13;
      hash = Math.imul(hash, 0xc2b2ae35);
      hash ^= hash >>> 16;
      return FOLDER_COLORS[(hash >>> 0) % FOLDER_COLORS.length];
    }
    const ACTIVITY_RANGES = { get recent() { return t("近期"); }, get history() { return t("历史"); }, get all() { return t("全部时间"); } };
    const PREFS_VERSION = 2;
    const DEFAULT_PREFS = Object.freeze({
      version: PREFS_VERSION, surface: "side", floatEnabled: true, floatStyle: "badge", floatPosition: "right", floatOffset: 0,
      floatSummaries: ["acceptance", "attention", "running"], floatHideEmpty: false, floatSize: "normal", floatPinned: false,
    });

    /* ---------------------- v0.5：AI 模型 / 预算常量 ---------------------- */

    // 与 Host 契约对齐（docs/CONTRACT.md「GET /ai/models」与 settings.aiBudgetMode）。
    const AI_CATALOG_TIMEOUT_MS = 15_000; // 客户端 15s；Host 侧 12s 先返回
    const AI_CATALOG_TTL_MS = 30_000; // 模块级内存缓存，不写 localStorage
    const AI_BUDGET_MODE_DEFAULT = "auto"; // "auto" | "fixed"，缺省按 auto
    const AI_MAX_CALLS_DEFAULT = 40; // 纯数字，仅 fixed 生效；Host 钳 5–150
    const AI_MAX_CALLS_MIN = 5;
    const AI_MAX_CALLS_MAX = 150;
    const MAX_AI_CALL_OPTIONS = [20, 40, 80, 150]; // 固定档；下拉首项另加「自动」
    const DAILY_AI_CALL_OPTIONS = [50, 150, 300, 500];
    const PROMPT_POLISH_LIMIT = 3000;

    /* ============================== constants ============================== */

    const STATUS_META = {
      backlog: { get label() { return t("待办"); }, tone: "var(--dsw-alias-label-tertiary)", get desc() { return t("未开始或等待排期"); } },
      in_progress: { get label() { return t("进行中"); }, tone: "var(--dsw-alias-brand-primary)", get desc() { return t("AI 判断正在推进"); } },
      blocked: { get label() { return t("受阻"); }, tone: "var(--dsw-alias-state-warn-primary)", get desc() { return t("有未解决的问题"); } },
      done: { get label() { return t("已完成"); }, tone: "var(--dsw-alias-state-success-primary)", get desc() { return t("已交付或已闭环"); } },
    };
    const STATUS_ORDER = ["backlog", "in_progress", "blocked", "done"];
    const COLUMN_PAGE_SIZE = 30;
    const TASK_DRAG_TYPE = "application/x-dsh-super-kanban-task";
    const VIEW_MODES = { get today() { return t("今日"); }, get attention() { return t("等我处理"); }, get board() { return t("看板"); }, get projects() { return displayLocale() === "zh-CN" ? t("项目") : t("项目总览"); }, get timeline() { return t("时间线"); }, get schedule() { return t("日程"); }, get list() { return t("列表"); }, get hierarchy() { return t("层级"); }, get artifacts() { return t("交付文件"); }, get maintenance() { return t("维护"); } };
    /* include:board-navigation.js */
    /* include:workbench-scope.js */
    const LIST_GROUP_LABELS = { get flat() { return t("平铺"); }, get project() { return t("按项目"); }, get hierarchy() { return t("按工作区"); }, get schedule() { return t("按到期日"); } };
    const RELATION_LABELS = { get parent() { return t("父任务"); }, get depends_on() { return t("依赖任务"); }, get related() { return t("相关任务"); } };
    const ATTENTION_LABELS = { get waiting_user() { return t("待你确认"); }, get review() { return t("待确认进度"); }, get acceptance() { return t("待验收"); }, get interrupted() { return t("执行中断"); } };
    const INTERACTION_LABELS = { get approval() { return t("待审批"); }, get question() { return t("待回答"); }, get "plan-review"() { return t("待审阅方案"); } };
    const DEFAULT_INITIAL_DAYS = 7;
    const COMPLETION_LABELS = { get session_goal() { return t("DSH 目标完成"); }, get session_todos() { return t("本轮待办已完成"); }, get history_completed() { return t("历史会话已完成"); } };
    let pendingHandoff = null;

    function localDateKey(now) {
      const date = new Date(now);
      return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
    }

    function boardTime(value, timeZone) {
      if (value == null || value === "") return "—";
      const date = new Date(value);
      if (!Number.isFinite(date.getTime())) return "—";
      const options = { year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", second: "2-digit", timeZoneName: "shortOffset" };
      try { return date.toLocaleString(displayLocale(), { ...options, timeZone }); }
      catch { return date.toLocaleString(displayLocale(), { ...options, timeZone: "UTC", timeZoneName: "short" }); }
    }

    function scheduleTimeLabel(clock) {
      if (!clock?.zone) return t("按看板服务所在设备的时间运行。");
      const zone = t("服务时区 {0}", [clock.zone]);
      if (clock.dueNow) return zone + " · " + t("已到时间，等待服务补执行");
      return clock.nextAt ? zone + " · " + t("下次计划 {0}", [boardTime(clock.nextAt, clock.zone)]) : zone;
    }

    function deadlineKind(task, today) {
      if (!task.dueDate || task.status === "done" || task.archived) return "";
      return task.dueDate < today ? "overdue" : task.dueDate === today ? "today" : "";
    }

    function dueLabel(task, today = localDateKey(Date.now())) {
      if (!task.dueDate) return "";
      const kind = deadlineKind(task, today);
      if (kind === "overdue") return t("已逾期 · {0}", [task.dueDate]);
      return kind === "today" ? t("今天到期") : t("到期 {0}", [task.dueDate]);
    }

    function taskSchedule(tasks, now, dueOnly = false) {
      const today = localDateKey(now);
      const boundary = new Date(now);
      boundary.setDate(boundary.getDate() + 7);
      const nextWeek = localDateKey(boundary);
      const groups = dueOnly ? { overdue: [], today: [] } : { overdue: [], today: [], week: [], later: [], undated: [] };
      for (const task of tasks) {
        if (task.archived || task.status === "done") continue;
        const due = task.dueDate;
        const deadline = deadlineKind(task, today);
        if (dueOnly && !deadline) continue;
        const group = deadline || (!due ? "undated" : due <= nextWeek ? "week" : "later");
        groups[group].push(task);
      }
      for (const list of Object.values(groups)) {
        list.sort((a, b) => (a.dueDate || "").localeCompare(b.dueDate || "") || compareTasks(a, b));
      }
      return groups;
    }

    /* include:approvals-data.js */

    function withSessionStatus(task, statuses, now) {
      if (typeof statuses?.get !== "function") {
        const session = task.sessionContext;
        return session?.isLive
          ? { ...task, sessionContext: { ...session, isLive: now - session.lastActivityAt < 30 * 60_000, estimated: true } }
          : task;
      }
      const sessions = new Map((task.sessions || []).filter((session) => session?.id).map((session) => [session.id, session.title]));
      const primaryId = task.primarySessionId || task.sessionContext?.sessionId || sessions.keys().next().value;
      const context = task.sessionContext?.sessionId && task.sessionContext.sessionId !== primaryId ? null : task.sessionContext;
      if (primaryId && !sessions.has(primaryId)) sessions.set(primaryId, context?.title);
      const primary = primaryId ? statuses.get(primaryId) : null;
      const pendingSessions = [];
      const runningSessionIds = [];
      const idleSessionIds = [];
      const failedSessionIds = [];
      const scope = taskScopeLabel(task);
      for (const [id, title] of sessions) {
        const native = statuses.get(id);
        const pending = native?.pendingInteraction;
        if (pending) {
          pendingSessions.push(describePendingInteraction(pending, id, title || t("来源会话"), {
            taskId: task.id,
            taskTitle: task.title,
            scope,
          }));
        } else if (native?.running === true) {
          runningSessionIds.push(id);
        } else {
          // DSH leaves running undefined until it has a baseline. An unread
          // mark can be manual; only completionFailed is evidence of a result.
          if (native?.running === false) idleSessionIds.push(id);
          if (native?.completionFailed === true) failedSessionIds.push(id);
        }
      }
      return {
        ...task,
        pendingSessions,
        runningSessions: runningSessionIds.length,
        runningSessionIds,
        idleSessionIds,
        failedSessionIds,
        sessionContext: primaryId
          ? { ...context, sessionId: primaryId, title: context?.title || sessions.get(primaryId), estimated: false,
              isLive: primary?.running === true && !primary?.pendingInteraction }
          : task.sessionContext,
      };
    }

    /* include:task-signal.js */

    function hasPendingSessionTurn(task) {
      return task.status !== "done" && seqOf(task.sessionContext?.pendingUserSeq) !== null;
    }

    function awaitsFreshSessionProgress(task) {
      return hasPendingSessionTurn(task) && pct(task.progress) === null;
    }

    function taskProgressLabel(task) {
      if (task.lockedFields?.includes("progress") && pct(task.progress) !== null) return t("手动 {0}%", [pct(task.progress)]);
      const bounded = boundedTodoProgress(task);
      if (bounded?.value === null) return task.sessionContext?.verificationPending ? t("待验证") : t("进度未知");
      if (bounded) return t("会话待办 {0}/{1}", [bounded.done, bounded.total]);
      if (!hasPendingSessionTurn(task)) {
        const items = subtasksOf(task);
        if (items.length) return t("{0}/{1} 项", [items.filter((item) => item.done).length, items.length]);
      }
      if (task.status === "done") return task.needsAcceptanceReview === true ? t("待重新验收") :
        manualCompletionInfo(task)?.label || COMPLETION_LABELS[task.completionBasis] || t("已完成");
      const value = pct(task.progress);
      return value === null ? t("进度未知") : task.ai?.engine === "llm" ? t("估计 {0}%", [value]) : `${value}%`;
    }

    function taskRunningLabel(task) {
      if (task.sessionContext?.isLive && task.sessionContext.estimated) return t("可能运行中");
      const running = task.runningSessions ?? (task.sessionContext?.isLive ? 1 : 0);
      return running > 1 ? t("{0} 个会话运行中", [running]) : running ? t("会话运行中") : "";
    }

    function isAccepted(task) {
      return Boolean(currentAcceptanceReceipt(task));
    }

    function acceptanceActionLabel(task) {
      return task.needsAcceptanceReview === true ? t("重新验收") : t("确认验收");
    }

    // Disambiguate workspace and project links across the board. Preserve raw
    // names for editing, matching and outgoing model requests.
    function labeledWorkspaces(workspaces, projects) {
      const names = new Set(projects.flatMap(p => [p.name, p.displayName || p.name]));
      const labels = briefProjectLabels(workspaces.map(ws => ({ id: ws.id, name: ws.title })));
      return workspaces.map((ws, i) => {
        const displayTitle = names.has(ws.title) || names.has(labels[i])
          ? t("工作区：{0}", [labels[i]]) : labels[i];
        return displayTitle === ws.title ? ws : { ...ws, displayTitle };
      });
    }

    function labeledProjects(projects) {
      const labels = briefProjectLabels(projects);
      return projects.map((project, i) => labels[i] === project.name ? project :
        { ...project, displayName: labels[i] });
    }

    /** 任务归属：工作区 › 自建项目。两者都有时一起显示，避免只见项目、不见工作区。 */
    function taskScopeLabel(task, context) {
      // Only omit a dimension already named by this board. Same names, unbound
      // tasks, and workspaces inside a cross-workspace project remain distinct.
      return [context?.workspace && task.workspaceId === context.workspace ? "" : task.workspaceTitle,
        context?.project && task.projectId === context.project ? "" : task.projectDisplayName || task.projectName].filter(Boolean).join(" › ");
    }

    function canAcceptTask(task, artifact = primaryArtifactOf(artifactsOf(task))) {
      return !task.archived && (isAccepted(task) || (!task.pendingSessions?.length && !taskRunningLabel(task) &&
        Boolean((task.captureKey && task.attention === "acceptance") || task.needsAcceptanceReview === true || task.acceptanceCriteria || artifact?.kind === "deliverable" || task.status === "done" || task.review?.sessionId)));
    }

    function awaitsAcceptance(task, signal, artifact) {
      return signal?.kind === "acceptance" && !signal.versions?.length && !signal.hasHiddenVersions && !isAccepted(task) && canAcceptTask(task, artifact);
    }

    function unfinishedSubtasks(task) {
      return (task.subtasks || []).filter((item) => !item.done).length;
    }

    /**
     * Guard for the review-strip check. Visibility is keyed on review.sessionId,
     * so acceptance must be too: a supporting session that is running or
     * waiting must not make the green check a no-op. The drawer and the
     * floating panel's "确认验收" button keep the task-wide canAcceptTask.
     */
    function canAcceptReview(task) {
      if (!task || task.archived) return false;
      const reviewSession = task.review?.sessionId;
      if (!reviewSession) return canAcceptTask(task);
      if (isAccepted(task)) return true;
      return !(task.pendingSessions || []).some((item) => item.id === reviewSession);
    }

    // Hidden windows may sleep across midnight. Re-evaluate both views on
    // return, without changing settings or running a scan or a model call.
    function watchBoardTime(update, interval) {
      let timer;
      const tick = () => {
        clearTimeout(timer);
        if (typeof document !== "undefined" && document.hidden) return;
        const now = Date.now(), next = new Date(now);
        next.setHours(24, 0, 0, 0);
        update(now);
        timer = setTimeout(tick, Math.max(1, Math.min(interval, next.getTime() - now)));
      };
      const doc = typeof document === "undefined" ? null : document;
      const win = typeof window === "undefined" ? null : window;
      doc?.addEventListener?.("visibilitychange", tick);
      win?.addEventListener?.("focus", tick);
      win?.addEventListener?.("pageshow", tick);
      tick();
      return () => {
        clearTimeout(timer);
        doc?.removeEventListener?.("visibilitychange", tick);
        win?.removeEventListener?.("focus", tick);
        win?.removeEventListener?.("pageshow", tick);
      };
    }

    function useBoardTime(tasks, interval, active = true) {
      const [tick, setTick] = React.useState(Date.now);
      React.useEffect(() => active ? watchBoardTime(setTick, interval) : undefined, [active, interval]);
      // An update between ticks is already valid. Compare it to receipt time,
      // so it won't look like a future event until the next periodic refresh.
      return React.useMemo(() => Date.now(), [tick, tasks]);
    }

    function taskActivityAt(task, now = Date.now()) {
      // A passive scan can change updatedAt. Only actual activity keeps a
      // quiet task recent. A bad timestamp must not hide the last valid one.
      let at = 0;
      const include = value => {
        const stamp = timeValue(value);
        if (stamp > at && stamp <= now) at = stamp;
      };
      include(task.lastActivityAt);
      // A scan may discover an older conversation for the first time.
      // Its local card creation time is only a fallback.
      if (!at) include(task.createdAt);
      include(task.captureStamp);
      for (const link of task.captureLinks || []) include(link.stamp);
      for (const ref of task.externalRefs || []) include(ref.at);
      for (const link of task.sessions || []) include(link.inboxStamp);
      for (const entry of task.history || []) if (entry?.by === "user") include(entry.at);
      return at;
    }

    function activityCutoff(days, now = Date.now()) {
      return now - (Number(days) || DEFAULT_INITIAL_DAYS) * 86_400_000;
    }

    function isHistoricalTask(task, cutoff, now = Date.now()) {
      const at = taskActivityAt(task, now);
      return at > 0 && at < cutoff && task.origin !== "manual" && !task.pinned &&
        !((task.dueDate || task.followUpDate) && task.status !== "done" && !task.archived) &&
        !(task.deliverySeries?.length && !task.archived && deliveryActions(task).length) &&
        !taskRunningLabel(task) && !task.pendingSessions?.length;
    }
    /** 用户可锁定、避免被 AI 研判覆盖的任务字段（与 Host task.update 的 lockFields 对齐）。 */
    const EDITABLE_FIELDS = Object.freeze(["title", "goal", "status", "priority", "progress", "tags"]);
    /**
     * 持久化文本上限，镜像 Host `server/store.mjs` 的 `TEXT_LIMITS`（导出常量，不在 client.js import）。
     * Host 已按这些上限截断；客户端表单 maxLength 必须一致，避免「输入被静默截断」。
     * title 80 / goal 280 / tag 12×4 / subtask 60 / issue·nextStep 160 / milestone 120 / keyFact 60
     * / evidence text 200 · quote 160。
     */
    const TEXT_LIMITS = Object.freeze({
      title: 80,
      goal: 280,
      acceptanceCriteria: 600,
      notes: 4000,
      projectName: 60,
      tagText: 12,
      tags: 4,
      subtaskText: 60,
      issueText: 160,
      nextStepText: 160,
      milestoneText: 120,
      keyFactText: 60,
      evidenceText: 200,
      evidenceQuote: 160,
    });

    const PRIORITY_META = {
      P0: { label: "P0", tone: "var(--dsw-alias-state-error-primary)" },
      P1: { label: "P1", tone: "var(--dsw-alias-state-warn-primary)" },
      P2: { label: "P2", tone: "var(--dsw-alias-brand-primary)" },
      P3: { label: "P3", tone: "var(--dsw-alias-label-tertiary)" },
    };
    const PRIORITY_ORDER = ["P0", "P1", "P2", "P3"];
    const priorityName = value => ({ P0: t("紧急"), P1: t("高"), P2: t("普通"), P3: t("低") })[value];
    const priorityOption = value => priorityName(value) + " " + value;

    const KIND_META = {
      user: { get label() { return t("用户"); }, icon: "user" },
      assistant: { get label() { return t("助手"); }, icon: "bot" },
      todo: { get label() { return t("待办"); }, icon: "check" },
      tool: { get label() { return t("工具"); }, icon: "tool" },
      artifact: { get label() { return t("产物"); }, icon: "file" },
      error: { get label() { return t("错误"); }, icon: "alert" },
      deliverable: { get label() { return t("交付"); }, icon: "send" },
    };

    /* ============================== helpers ================================ */

    function cx(...names) {
      return names.filter(Boolean).join(" ");
    }

    /** 输入法正在组词时的按键。React 合成事件不带 isComposing，要读原生事件；keyCode 229 兜底。 */
    function isComposingKey(event) {
      return Boolean(event.isComposing || event.nativeEvent?.isComposing || event.keyCode === 229);
    }

    function localeHeaders(extra) {
      const language = activeLanguage();
      return language ? { "x-super-kanban-locale": language, ...(extra || {}) } : { ...(extra || {}) };
    }

    async function apiRequest(path, options = {}, cached = null) {
      const lifetime = boardLifetime;
      const expired = () => Object.assign(new Error(lifetime.transport.expiredMessage()), { status: 401, code: "connection-expired" });
      if (lifetime.connectionExpired) throw expired();
      const url = new URL(`${API}${path}`, document.baseURI);
      const { responseType, onSyncExport, ...requestOptions } = options;
      const response = await fetch(url, {
        credentials: "same-origin",
        ...requestOptions,
        headers: localeHeaders(options.headers),
      });
      if (response.status === 401 && lifetime.transport?.expiredMessage) {
        expireBoardConnection(lifetime);
        throw expired();
      }
      if (response.ok && responseType === "package") {
        if (response.status === 200 && response.headers.get("content-type") === "application/octet-stream") {
          const blob = await response.blob();
          if (blob.size >= 48 && ["SKPACK1\n", "SKLOCK1\n"].includes(await blob.slice(0, 8).text())) {
            onSyncExport?.(response.headers.get("x-super-kanban-sync"));
            return blob;
          }
        }
        throw new Error(t("未收到有效的看板备份，未下载文件。请刷新看板后重试。"));
      }
      if (response.ok && responseType === "backup") {
        // An unmatched plugin route may serve the host HTML shell with HTTP 200.
        // Check the response and a bounded prefix; never parse a whole export on the UI thread.
        const mime = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
        if (response.status === 200 && mime === "application/json") {
          const blob = await response.blob();
          // All shipped export routes put these short envelope fields ahead of the potentially large state.
          const head = blob.size ? await blob.slice(0, 512).text() : "";
          if (/^\s*\{\s*"ok"\s*:\s*true\s*,\s*"generatedAt"\s*:\s*"[^"\\]+"\s*,\s*"state"\s*:\s*\{/.test(head)) return blob;
        }
        throw new Error(t("未收到有效的看板备份，未下载文件。请刷新看板后重试。"));
      }
      if (response.status === 304 && cached?.payload) {
        cached.notModified = true;
        return cached.payload;
      }
      let payload = null;
      try {
        payload = await response.json();
      } catch {
        if (options.signal?.aborted) throw options.signal.reason;
        payload = null;
      }
      if (!response.ok || !payload || payload.ok === false) {
        const message =
          (payload && (payload.message || payload.error)) || t("请求失败（HTTP {0}）", [response.status]);
        const error = new Error(message);
        // Keep the HTTP status on the error so callers can distinguish an old
        // Host that lacks an endpoint (404 → graceful "unavailable") from a
        // genuine read failure.
        error.status = response.status;
        error.code = payload?.error;
        throw error;
      }
      if (cached) {
        cached.etag = response.headers?.get?.("etag") || null;
        cached.payload = payload;
        cached.notModified = false;
      }
      return payload;
    }

    async function command(op, payload, signal) {
      try {
        // Authentication failures belong to apiRequest, even if the last
        // response was also read-only. It stops locally with the host's 401.
        if (!boardLifetime.connectionExpired && previousBoardResponse && writesBoardRecords(op)) {
          const reason = boardWriteBlock(previousBoardResponse.payload);
          if (reason) throw Object.assign(new Error(reason), { code: "storage-unavailable", status: 503 });
        }
        const result = await apiRequest(op.startsWith("backup.") ? "/backup" : "/command", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ op, payload: payload || {} }),
          signal,
        });
        if (!["backup.preview", "backup.points", "board.resetPreview", "scan.history", "scan.details", "source.activity", "source.list", "source.matches", "source.suggest", "source.directories", "external.folders", "external.sessions", "transcript.preview", "task.continuePrompt", "task.nativeArchivePreview"].includes(op)) invalidateBoardState();
        return result;
      } catch (error) {
        if (error.code === "revision-conflict") invalidateBoardState();
        throw error;
      }
    }

    function draftChanges(base, draft, latest) {
      const patch = {};
      const conflicts = [];
      for (const [field, value] of Object.entries(draft)) {
        if (Object.is(base[field], value) || Object.is(latest[field], value)) continue;
        patch[field] = value;
        if (!Object.is(base[field], latest[field])) conflicts.push(field);
      }
      return { patch, conflicts };
    }

    const EDIT_FIELD_LABELS = {
      get name() { return t("项目名称"); }, get title() { return t("标题"); }, get goal() { return t("目标"); }, get goalObject() { return t("目标"); }, get acceptanceCriteria() { return t("验收条件"); },
      get projectId() { return t("项目"); }, get notes() { return t("备注"); }, get dueDate() { return t("到期日"); }, get status() { return t("状态"); }, get priority() { return t("优先级"); },
      get progress() { return t("进度"); }, get archived() { return t("归档"); }, get workspaceId() { return t("自动归入的工作区"); },
      get tags() { return t("标签"); }, get artifacts() { return t("交付物"); }, get subtasks() { return t("子任务列表"); }, get issues() { return t("问题列表"); },
    };

    const lockedFieldLabel = (field) => EDIT_FIELD_LABELS[field] || String(field || "");
    const listSeparator = () => (displayLocale() === "zh-CN" ? "、" : ", ");
    const inertProp = (flag) => (flag ? "" : undefined);
    const toolNameOf = (tool) => (Object.hasOwn(TOOL_NAMES, tool) ? TOOL_NAMES[tool] : String(tool || ""));

    function useTopLayerPopover(ref, active = true) {
      const topLayer = typeof HTMLElement !== "undefined" && typeof HTMLElement.prototype.showPopover === "function";
      React.useLayoutEffect(() => {
        const node = ref.current;
        if (!topLayer || !active || !node) return undefined;
        try {
          if (!node.matches?.(":popover-open")) node.showPopover();
        } catch { /* popover already open or unsupported in host webview */ }
        return () => {
          try {
            if (node.matches?.(":popover-open")) node.hidePopover();
          } catch { /* already detached */ }
        };
      }, [ref, active, topLayer]);
      return topLayer;
    }

    function DraftConflict({ fields, onResolve }) {
      return h("div", { className: "sk-edit-conflict", role: "status" },
        h("span", null, t("这些字段在编辑期间也有更新：{0}", [fields.map((field) => EDIT_FIELD_LABELS[field] || field).join(listSeparator())])),
        h("div", { className: "sk-inline-actions" },
          h("button", { type: "button", className: "sk-btn", onClick: () => onResolve(true) }, t("保留我的修改")),
          h("button", { type: "button", className: "sk-btn", onClick: () => onResolve(false) }, t("采用这些字段的最新值"))));
    }

    /** 下载 /export 的 JSON（设置弹窗与页头菜单共用；失败由调用方 toast）。 */
    async function downloadExport() {
      const blob = await apiRequest("/export", { responseType: "backup" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `super-kanban-${localDateKey(Date.now())}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    }

    function relTime(ms) {
      if (!ms) return "—";
      const delta = Date.now() - Number(ms);
      if (!Number.isFinite(delta)) return "—";
      if (delta < 60_000) return t("刚刚");
      if (delta < 3_600_000) return t("{0} 分钟前", [Math.floor(delta / 60_000)]);
      if (delta < 86_400_000) return t("{0} 小时前", [Math.floor(delta / 3_600_000)]);
      if (delta < 30 * 86_400_000) return t("{0} 天前", [Math.floor(delta / 86_400_000)]);
      return new Date(Number(ms)).toLocaleDateString(displayLocale(), { month: "numeric", day: "numeric" });
    }

    /** 时间字段兼容 ISO 字符串 / epoch ms（Host 的 task.history[].at 是 ISO）；非法值交给 relTime 显示「—」。 */
    function timeValue(value) {
      if (typeof value === "number") return Math.abs(value) <= 8640000000000000 ? value : 0;
      return typeof value === "string" ? Date.parse(value) || 0 : 0;
    }

    function relTimeValue(value) {
      return relTime(timeValue(value));
    }

    function shortTime(ms) {
      const at = timeValue(typeof ms === "string" && /^\d+$/.test(ms) ? Number(ms) : ms);
      if (!at) return "";
      const date = new Date(at);
      const today = new Date();
      const sameDay =
        date.getFullYear() === today.getFullYear() &&
        date.getMonth() === today.getMonth() &&
        date.getDate() === today.getDate();
      if (sameDay) {
        return date.toLocaleTimeString(displayLocale(), { hour: "2-digit", minute: "2-digit" });
      }
      return date.toLocaleDateString(displayLocale(), { month: "numeric", day: "numeric" });
    }

    function clip(text, max) {
      const value = String(text || "");
      if (value.length <= max) return value;
      return `${value.slice(0, max)}…`;
    }

    /** Host v2：无法在时间线上定位引用时 seq 为 null（永不为 0）。0/null 一律视为「无引用序号」。 */
    function seqOf(value) {
      if (value === null || value === undefined) return null;
      const number = Number(value);
      return Number.isFinite(number) && number > 0 ? Math.floor(number) : null;
    }

    function pct(value) {
      if (value === null || value === undefined || !Number.isFinite(Number(value))) return null;
      return Math.max(0, Math.min(100, Math.round(Number(value))));
    }

    function progressOf(task) {
      if (task.lockedFields?.includes("progress") && pct(task.progress) !== null) return pct(task.progress);
      const bounded = boundedTodoProgress(task);
      if (bounded) return bounded.value ?? 0;
      if (hasPendingSessionTurn(task)) return pct(task.progress) ?? 0;
      const subtasks = subtasksOf(task);
      if (subtasks.length) return Math.round((subtasks.filter((item) => item.done).length / subtasks.length) * 100);
      const value = pct(task.progress);
      if (value !== null) return value;
      if (task.status === "done") return 100;
      return 0;
    }

    /* ------------------------- v2 防御性字段访问 ------------------------- */

    const FACT_KINDS = {
      issue: { get label() { return t("问题"); }, icon: "alert", tone: "var(--sk-red)", weight: 0 },
      decision: { get label() { return t("决策"); }, icon: "check", tone: "var(--sk-accent)", weight: 1 },
      progress: { get label() { return t("进展"); }, icon: "arrow", tone: "var(--sk-blue)", weight: 2 },
      status: { get label() { return t("状态"); }, icon: "board", tone: "var(--sk-ink-3)", weight: 3 },
      artifact: { get label() { return t("产物"); }, icon: "file", tone: "var(--sk-green)", weight: 4 },
      goal: { get label() { return t("目标"); }, icon: "target", tone: "var(--sk-ink-3)", weight: 5 },
    };

    function factMeta(kind) {
      return FACT_KINDS[kind] || FACT_KINDS.status;
    }

    /** 关键事实：Host v2 keyFacts（≤6）；v1 缺省时为空，卡片回退到 goal 一行。 */
    function keyFactsOf(task) {
      const raw = Array.isArray(task.keyFacts) ? task.keyFacts : [];
      return raw
        .filter((item) => item && typeof item.text === "string" && item.text.trim())
        .slice(0, 6)
        .map((item, index) => ({
          id: item.id || `kf_${index}`,
          text: clip(item.text.trim(), TEXT_LIMITS.keyFactText),
          kind: FACT_KINDS[item.kind] ? item.kind : "status",
          sessionId: item.sessionId || "",
          seq: seqOf(item.seq),
        }));
    }

    /** 子任务：Host v2 subtasks；v1 数据用 milestones 兜底。 */
    function subtasksOf(task) {
      const raw = Array.isArray(task.subtasks) ? task.subtasks : null;
      if (raw) {
        return raw
          .filter((item) => item && typeof item.text === "string" && item.text.trim())
          .map((item, index) => ({
            id: item.id || `st_${index}`,
            text: clip(item.text.trim(), TEXT_LIMITS.subtaskText),
            done: item.done === true,
            source: ["ai", "todo", "manual"].includes(item.source) ? item.source : "manual",
            seq: seqOf(item.seq),
          }));
      }
      return (Array.isArray(task.milestones) ? task.milestones : [])
        .filter((item) => item && typeof item.text === "string" && item.text.trim())
        .slice(0, 12)
        .map((item, index) => ({
          id: item.id || `st_${index}`,
          text: clip(item.text.trim(), TEXT_LIMITS.milestoneText),
          done: item.done === true,
          source: "ai",
          seq: seqOf(item.seq),
        }));
    }

    function artifactsOf(task) {
      return (Array.isArray(task.artifacts) ? task.artifacts : [])
        .filter((item) => item && (item.name || item.path || item.absPath))
        .map((item, index) => ({
          id: item.id || `af_${index}`,
          name: String(item.name || fileNameOf(item.path || item.absPath) || t("产物")),
          path: String(item.path || item.absPath || ""),
          absPath: String(item.absPath || ""),
          sessionId: String(item.sessionId || ""),
          seq: seqOf(item.seq),
          time: Number(item.time) || 0,
          kind: item.kind || "file",
          missing: item.missing === true,
        }));
    }

    function isHostAbsolutePath(value) {
      return /^(?:\/|[a-z]:[/\\]|\\\\)/i.test(value);
    }

    // Keep the file that was delivered even if its session later changes root.
    function artifactHostPath(artifact) {
      return isHostAbsolutePath(artifact.absPath) ? artifact.absPath : artifact.path;
    }

    function fileNameOf(path) {
      const value = String(path || "");
      return value.split(value.startsWith("/") ? "/" : /[/\\]/).pop();
    }

    function artifactExtension(artifact) {
      const name = fileNameOf(artifact.absPath || artifact.path || artifact.name);
      const dot = name.lastIndexOf(".");
      return dot > 0 && dot < name.length - 1 ? name.slice(dot).toLowerCase() : "";
    }

    function primaryArtifactOf(artifacts) {
      return artifacts.filter((item) => item.path && !item.missing).sort((left, right) =>
        Number(right.kind === "deliverable") - Number(left.kind === "deliverable") || right.time - left.time,
      )[0];
    }

    function goalInfoOf(task) {
      if (task.goal && typeof task.goal === "object") {
        return {
          text: String(task.goal.text || "").trim(),
          status: ["active", "done", "none"].includes(task.goal.status) ? task.goal.status : "active",
          source: task.goal.source === "session" ? "session" : "task",
        };
      }
      const text = String(task.goal || "").trim();
      if (!text) return null;
      return { text, status: task.status === "done" ? "done" : "active", source: "task" };
    }

    /** task.ai 的防御性归一化：引擎、模型 / 提供方、置信度（0-100）、研判时间与理由。 */
    function aiInfoOf(task) {
      const raw = task && task.ai && typeof task.ai === "object" ? task.ai : null;
      if (!raw) return null;
      const analyzedAt = raw.analyzedAt ? Date.parse(raw.analyzedAt) : NaN;
      return {
        engine: ["llm", "rules"].includes(raw.engine) ? raw.engine : null,
        model: String(raw.model || "").trim(),
        // 旧任务没有 provider（老数据），保持空串即可，UI 降级为只显示 model。
        provider: String(raw.provider || "").trim(),
        confidence: ((typeof raw.confidence === "number" || (typeof raw.confidence === "string" && raw.confidence.trim())) && Number.isFinite(Number(raw.confidence))) ? Math.round(Math.max(0, Math.min(1, Number(raw.confidence))) * 100) : null,
        analyzedAt: Number.isFinite(analyzedAt) ? analyzedAt : null,
        reason: String(raw.reason || "").trim(),
      };
    }

    function sessionContextOf(task) {
      const ctx = task.sessionContext && typeof task.sessionContext === "object" ? task.sessionContext : null;
      const sessions = Array.isArray(task.sessions) ? task.sessions : [];
      const first = sessions.find((item) => item.id === task.primarySessionId) || sessions[0] || {};
      const base = {
        sessionId: String(task.primarySessionId || (ctx && ctx.sessionId) || first.id || ""),
        title: String((ctx && ctx.title) || first.title || t("来源会话")),
        isLive: !!(ctx && ctx.isLive),
        turnCount: Number(ctx && ctx.turnCount) || 0,
        lastTurnEnd: (ctx && ctx.lastTurnEnd) || null,
        lastActivityAt: Number((ctx && ctx.lastActivityAt) || task.lastActivityAt || 0),
        todoTotal: Number(ctx && ctx.todoTotal) || 0,
        todoDone: Number(ctx && ctx.todoDone) || 0,
      };
      return base;
    }

    function usageOf(data) {
      const raw = data && data.usage;
      if (!raw || typeof raw !== "object") return null;
      const last = raw.lastScan && typeof raw.lastScan === "object" ? raw.lastScan : {};
      return {
        date: String(raw.date || ""),
        calls: Number(raw.calls) || 0,
        attempts: Math.max(Number(raw.attempts) || 0, Number(raw.calls) || 0),
        budgetUsed: Math.max(Number(raw.budgetUsed) || 0, Number(raw.calls) || 0),
        tokens: Number(raw.tokens) || 0,
        lastScan: {
          calls: Number(last.calls) || 0,
          tokens: Number(last.tokens) || 0,
          durationMs: Number(last.durationMs) || 0,
        },
      };
    }

    function fmtTokens(value) {
      const number = Number(value) || 0;
      if (number >= 10000) return (number / 1000).toFixed(1) + "k";
      return String(number);
    }

    function fmtDuration(ms) {
      const value = Number(ms) || 0;
      if (!value) return "—";
      if (value < 1000) return value + "ms";
      return (value / 1000).toFixed(1) + "s";
    }

    /* include:ai-catalog.js */

    function statusOf(task) {
      return STATUS_META[task.status] ? task.status : "backlog";
    }

    function compareTasks(a, b) {
      const pinned = Number(b.pinned === true) - Number(a.pinned === true);
      if (pinned) return pinned;
      const pa = PRIORITY_ORDER.indexOf(a.priority || "P3");
      const pb = PRIORITY_ORDER.indexOf(b.priority || "P3");
      const p = (pa < 0 ? 9 : pa) - (pb < 0 ? 9 : pb);
      if (p !== 0) return p;
      return Number(b.lastActivityAt || 0) - Number(a.lastActivityAt || 0);
    }

    const WS_COLORS = ["#4176e6", "#22c55e", "#f59e0b", "#ec1313", "#8b5cf6", "#06b6d4", "#64748b"];

    /** 工作区识别色：同一 id 永远得到同一颜色。 */
    function workspaceColor(id) {
      const text = String(id || "");
      let hash = 0;
      for (let index = 0; index < text.length; index += 1) hash = (hash * 31 + text.charCodeAt(index)) >>> 0;
      return WS_COLORS[hash % WS_COLORS.length];
    }

    function normalizePrefs(value = {}) {
      // 0.9 及更早的偏好没有 version：悬浮入口改为默认常驻；只有主动开启过的用户保留其样式与摘要选择。
      const legacy = value.version !== PREFS_VERSION;
      const configured = !legacy || value.floatEnabled === true;
      const selected = Array.isArray(value.floatSummaries) ? value.floatSummaries : [];
      const floatSummaries = Object.keys(FLOAT_SUMMARIES).filter((id) => selected.includes(id));
      const offset = Number(value.floatOffset);
      return {
        version: PREFS_VERSION,
        surface: Object.hasOwn(SURFACES, value.surface) ? value.surface : value.sideEntry === false ? "page" : DEFAULT_PREFS.surface,
        floatEnabled: legacy ? true : value.floatEnabled !== false,
        floatStyle: configured && Object.hasOwn(FLOAT_STYLES, value.floatStyle) ? value.floatStyle : DEFAULT_PREFS.floatStyle,
        floatPosition: value.floatPosition === "left" ? "left" : "right",
        floatOffset: Number.isFinite(offset) ? Math.max(0, Math.min(4000, Math.round(offset))) : 0,
        floatSummaries: configured && floatSummaries.length ? floatSummaries : [...DEFAULT_PREFS.floatSummaries],
        floatHideEmpty: !legacy && value.floatHideEmpty === true,
        floatSize: value.floatSize === "large" ? "large" : "normal",
        floatPinned: value.floatPinned === true,
      };
    }

    /** 极小的外部状态容器：跨形态（全局 / 右侧 / 悬浮）共享的界面状态都放在这里。 */
    function createStore(initial) {
      let value = initial;
      const listeners = new Set();
      return {
        get: () => value,
        set(next) {
          const resolved = typeof next === "function" ? next(value) : next;
          if (resolved === value) return;
          value = resolved;
          for (const listener of [...listeners]) listener(value);
        },
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      };
    }

    function useStore(store) {
      const [value, setValue] = React.useState(() => store.get());
      React.useEffect(() => {
        setValue(store.get());
        return store.subscribe(setValue);
      }, [store]);
      return value;
    }

    function readPrefs() {
      try {
        return normalizePrefs(JSON.parse(localStorage.getItem(PREFS_KEY)) || {});
      } catch {
        return { ...DEFAULT_PREFS };
      }
    }

    const prefsStore = createStore(readPrefs());
    /** 悬浮看板面板是否展开（悬浮入口本身由偏好 floatEnabled 控制）。 */
    const floatStore = createStore(false);
    /** 由浮层承载的快聊：null 为关闭；对象为打开，可带 { reference, mode, input }。 */
    const overlayChatStore = createStore(null);
    /** 悬浮入口被隐藏后的一次性提示（带撤销）。 */
    const floatNoticeStore = createStore(null);
    /** 已挂载的浮层快聊宿主数量；为 0 说明当前 DSH 没有提供 shell.overlay 插槽。 */
    let overlayHosts = 0;
    /** 当前打开的看板对话框数量：有对话框时悬浮入口让位，避免盖住底部按钮。 */
    const dialogCountStore = createStore(0);
    /** 已挂载的右侧看板登记自己的关闭动作；切到悬浮形态时逐个调用，保证两种形态不同时出现。 */
    const sideClosers = new Set();
    const sideCountStore = createStore(0);
    const pageTaskListeners = new Set();
    let requestedPageTask = null;

    function updatePrefs(patch) {
      const next = normalizePrefs({ ...prefsStore.get(), ...patch });
      try {
        localStorage.setItem(PREFS_KEY, JSON.stringify(next));
      } catch {
        /* localStorage may be unavailable */
      }
      prefsStore.set(next);
    }

    function useUiPrefs() {
      return useStore(prefsStore);
    }

    function setFloatingOpen(open) {
      floatStore.set(Boolean(open));
    }

    /* include:board.css */
    /* include:ui-primitives.js */

    /* include:board-data.js */
    /* include:task-create.js */
    /* include:personal-tasks.js */

    /* include:board-columns.js */

    /* ============================== drawer v2 ============================= */

    async function copyToClipboard(text) {
      const value = String(text || "");
      if (!value) return false;
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(value);
          return true;
        }
      } catch {
        /* fall through */
      }
      let area;
      const previous = document.activeElement;
      try {
        area = document.createElement("textarea");
        area.value = value;
        area.tabIndex = -1;
        area.style.position = "fixed";
        area.style.opacity = "0";
        (previous?.closest?.('[role="dialog"]') || document.body).appendChild(area);
        area.select();
        return document.execCommand("copy");
      } catch {
        return false;
      } finally {
        area?.remove();
        previous?.focus?.({ preventScroll: true });
      }
    }

    /* include:continuation.js */

    function TaskIssues({ task, text, change, submit, busy, clear, inputRef, openSourceSession, onDraft, panelRef }) {
      const severity = { high: 0, medium: 1, low: 2 };
      const issues = [...(task.issues || [])].sort((a, b) => (severity[a.severity] ?? 9) - (severity[b.severity] ?? 9));
      const hasIssues = issues.length > 0;
      const [showAll, setShowAll] = React.useState(false);
      // Native disclosure remains under the reader's control across same-task refreshes.
      React.useLayoutEffect(() => { if (hasIssues && panelRef.current) panelRef.current.open = true; }, [hasIssues, panelRef]);
      return h("details", { className: cx("sk-drawer-sec sk-relation-editor sk-work-issues", hasIssues && "has-issues"), ref: panelRef },
        h("summary", null, issues.length ? t("问题 · {0} 待处理", [issues.length]) : t("记录问题")),
        (showAll ? issues : issues.slice(0, 3)).map((issue, index) => h("div", { className: "sk-management-row", key: issue.id || index },
          h("span", null, issue.text),
          issue.sessionId ? h("button", { className: "sk-text", type: "button", onClick: () => openSourceSession(issue.sessionId) },
            issue.seq ? t("来源 #{0}", [issue.seq]) : t("打开来源")) : null,
          onDraft ? h("button", { type: "button", className: "sk-text", disabled: busy, onClick: () => onDraft(issue),
            "aria-label": t("起草处理方案：{0}", [issue.text]) }, t("起草处理方案")) : null,
          h("button", { type: "button", className: "sk-btn", disabled: busy, onClick: () => submit(issue.text, true) }, t("标记解决")))),
        issues.length > 3 ? h("button", { type: "button", className: "sk-text sk-issues-more", "aria-expanded": showAll,
          onClick: () => setShowAll(value => !value) }, showAll ? t("收起") : t("展开全部 {0} 项", [issues.length])) : null,
        h("form", { className: "sk-issue-add", onSubmit: (event) => { event.preventDefault(); submit(text, false); } },
          h("input", { ref: inputRef, className: "sk-input", "aria-label": t("新增问题"), placeholder: t("记录需要处理的问题"), maxLength: TEXT_LIMITS.issueText,
            value: text, onChange: (event) => change(event.target.value) }),
          h("button", { type: "submit", className: "sk-btn", disabled: Boolean(busy) || !text.trim() }, t("添加")),
          text.trim() ? h("button", { type: "button", className: "sk-text", disabled: busy === "add", "aria-label": t("清空问题输入"), onClick: clear }, t("清空")) : null),
        task.resolvedIssues?.length ? h("details", null, h("summary", null, t("已解决 {0} 项", [task.resolvedIssues.length])),
          h("ul", null, task.resolvedIssues.map((issue) => h("li", { key: issue }, issue)))) : null);
    }

    function taskPickerOptions(tasks, currentId, query, selected) {
      const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
      const options = [];
      let more = false;
      for (const item of tasks) {
        if (item.id === currentId) continue;
        if (terms.length) {
          const fields = [item.id, item.title, item.workspaceTitle, item.projectName,
            ...(item.sessions || []).flatMap((entry) => [entry.title, entry.id])];
          if (!terms.every((term) => fields.some((value) => value?.toLowerCase().includes(term)))) continue;
        }
        if (options.length === 50) { more = true; break; }
        options.push(item);
      }
      const empty = !options.length;
      if (selected && !options.includes(selected)) options.unshift(selected);
      return { options, empty, more };
    }

    function TaskLinks(props) {
      const [opened, setOpened] = React.useState(false);
      return h("details", { className: "sk-drawer-sec sk-relation-editor", ref: props.panelRef,
        onToggle: (event) => { if (event.currentTarget.open) setOpened(true); } },
        h("summary", null, props.host?.standalone ? t("任务关系") : t("会话与任务关系")),
        opened ? h(TaskLinksBody, { ...props, key: props.task.id }) : null);
    }

    function mergeReceipt(target, source) {
      if (!target?.id || !source?.id || target.id === source.id ||
          ![target.updatedAt, source.updatedAt].every(rev => typeof rev === "string" && rev.trim())) return null;
      return { id: target.id, sourceId: source.id, expectedUpdatedAt: target.updatedAt, expectedSourceUpdatedAt: source.updatedAt };
    }

    function sameMergeReceipt(a, b) {
      return Boolean(a && b && a.id === b.id && a.sourceId === b.sourceId &&
        a.expectedUpdatedAt === b.expectedUpdatedAt && a.expectedSourceUpdatedAt === b.expectedSourceUpdatedAt);
    }

    function mergePreviewRow(card, label) {
      return h("details", { className: "sk-relation-editor", key: card.id },
        h("summary", null, label + ": " + card.title),
        h("small", null, [card.id, taskScopeLabel(card), STATUS_META[statusOf(card)].label].filter(Boolean).join(" · ")),
        card.acceptanceCriteria ? h("p", { className: "sk-preserve-lines" }, t("验收条件"), ": ", card.acceptanceCriteria) : null,
        card.notes ? h("p", { className: "sk-preserve-lines" }, t("备注"), ": ", card.notes) : null);
    }

    function TaskLinksBody({ task, tasks, host, run, onOpenTask, beforeOpenSession, reviewArchivedSession, pushToast }) {
      const [type, setType] = React.useState("parent");
      const [other, setOther] = React.useState("");
      const [relationQuery, setRelationQuery] = React.useState("");
      const [query, setQuery] = React.useState("");
      const [catalog, setCatalog] = React.useState(null);
      const [candidates, setCandidates] = React.useState(null);
      const [mergeId, setMergeId] = React.useState("");
      const [mergeQuery, setMergeQuery] = React.useState("");
      const [busy, setBusy] = React.useState(false);
      const [reviewedMerge, setReviewedMerge] = React.useState(null);
      const mergeSelect = React.useRef(null);
      const mergeAction = React.useRef(null);
      const returnToMergePicker = React.useRef(false);
      const mergeGate = React.useRef({ armed: null, live: null, pending: false });
      const mountedRef = React.useRef(true);
      const lookupAbort = React.useRef(null);
      const lookupSeq = React.useRef(0);
      const suggestAbort = React.useRef(null);
      const suggestSeq = React.useRef(0);
      React.useEffect(() => {
        mountedRef.current = true;
        return () => {
          mountedRef.current = false;
          lookupAbort.current?.abort();
          suggestAbort.current?.abort();
        };
      }, []);
      const index = React.useMemo(() => new Map(tasks.map((item) => [item.id, item])), [tasks]);
      const sessionOwners = React.useMemo(() => {
        const owners = new Map();
        for (const item of tasks) {
          if (item.id === task.id) continue;
          for (const { id } of item.sessions || []) {
            const previous = owners.get(id);
            if (!previous || (previous.archived && !item.archived)) owners.set(id, item);
          }
        }
        return owners;
      }, [tasks, task.id]);
      const mergeSource = index.get(mergeId);
      const liveMerge = mergeReceipt(task, mergeSource);
      const mergeReady = sameMergeReceipt(reviewedMerge, liveMerge);
      React.useLayoutEffect(() => {
        mergeGate.current.live = liveMerge;
        // Changing either side consumes the old review; later ID reuse must not rearm it.
        if (reviewedMerge && !mergeReady) {
          mergeGate.current.armed = null;
          setReviewedMerge(null);
        }
      }, [task.id, task.updatedAt, mergeId, mergeSource?.updatedAt, reviewedMerge, mergeReady]);
      React.useLayoutEffect(() => {
        if (!returnToMergePicker.current || busy || mergeId) return;
        returnToMergePicker.current = false;
        const picker = mergeSelect.current, doc = picker?.ownerDocument;
        if (doc && doc.activeElement === doc.body) picker.focus({ preventScroll: true });
      }, [busy, mergeId]);
      const relationOptions = React.useMemo(() => taskPickerOptions(tasks, task.id, relationQuery, index.get(other)),
        [tasks, task.id, relationQuery, index, other]);
      const mergeOptions = React.useMemo(() => taskPickerOptions(tasks, task.id, mergeQuery, mergeSource),
        [tasks, task.id, mergeQuery, mergeSource]);
      const incoming = React.useMemo(() => tasks.flatMap((item) => (item.relations || [])
        .filter((link) => link.taskId === task.id)
        .map((link) => ({ taskId: item.id, type: link.type }))), [tasks, task.id]);
      const chooseMergeSource = (id, focusPicker = true) => {
        if (busy || mergeGate.current.pending) return;
        const receipt = mergeReceipt(task, index.get(id));
        mergeGate.current.armed = receipt;
        setReviewedMerge(receipt);
        setMergeId(id);
        if (focusPicker) mergeSelect.current?.focus();
      };
      const confirmMerge = async () => {
        const gate = mergeGate.current;
        if (busy || gate.pending || !mergeReady || gate.armed !== reviewedMerge ||
            !sameMergeReceipt(reviewedMerge, gate.live)) return;
        gate.pending = true;
        setBusy(true);
        try {
          await run(t("合并到当前任务"), async () => {
            await command("task.merge", reviewedMerge);
            if (mountedRef.current) {
              returnToMergePicker.current = Boolean(mergeAction.current && mergeAction.current.ownerDocument?.activeElement === mergeAction.current);
              setMergeId("");
            }
          }, t("已合并，可在维护中撤销"));
        } finally {
          gate.armed = null;
          gate.pending = false;
          if (mountedRef.current) { setReviewedMerge(null); setBusy(false); }
        }
      };
      const call = async (op, payload, message, onSuccess) => {
        if (busy) return;
        setBusy(true);
        try {
          await run(t("更新关系"), async () => {
            await command(op, { id: task.id, ...payload });
            onSuccess?.();
          }, message);
        } finally { if (mountedRef.current) setBusy(false); }
      };
      const lookup = async (filter) => {
        lookupAbort.current?.abort();
        const controller = new AbortController();
        lookupAbort.current = controller;
        const seq = ++lookupSeq.current;
        setBusy(true);
        try {
          const result = await apiRequest("/sessions?q=" + encodeURIComponent(filter), { signal: controller.signal });
          if (mountedRef.current && seq === lookupSeq.current) setCatalog(result);
        } catch (cause) {
          if (mountedRef.current && seq === lookupSeq.current && !controller.signal.aborted) pushToast(cause.message, "error");
        } finally {
          if (lookupAbort.current === controller) lookupAbort.current = null;
          if (mountedRef.current && seq === lookupSeq.current) setBusy(false);
        }
      };
      const suggest = async () => {
        suggestAbort.current?.abort();
        const controller = new AbortController();
        suggestAbort.current = controller;
        const seq = ++suggestSeq.current;
        setBusy(true);
        try {
          const result = await apiRequest("/merge-candidates?id=" + encodeURIComponent(task.id), { signal: controller.signal });
          if (mountedRef.current && seq === suggestSeq.current) setCandidates(result.candidates);
        } catch (cause) {
          if (mountedRef.current && seq === suggestSeq.current && !controller.signal.aborted) pushToast(cause.message, "error");
        } finally {
          if (suggestAbort.current === controller) suggestAbort.current = null;
          if (mountedRef.current && seq === suggestSeq.current) setBusy(false);
        }
      };
      return h(React.Fragment, null,
        (task.sessions || []).map((entry) => h("div", { className: "sk-management-row", key: entry.id },
          h("span", { className: "sk-management-session" },
            SessionStateBadge({ state: sessionLiveState(task, host, { sessionId: entry.id }) }),
            h("span", null, entry.title || entry.id, entry.id === task.primarySessionId ? t(" · 主会话") : "", entry.continuedAt ? t(" · 续做") : "")),
          archiveSessionState(host, entry.id) === "archived" && reviewArchivedSession ?
            h("span", { className:"sk-inline-actions" }, h("small", null, t("DSH 会话已归档")),
              h("button", { className:"sk-btn", type:"button", onClick:() => reviewArchivedSession("restore", entry.id) }, t("恢复并打开 DSH 会话"))) :
            h("button", { className: "sk-btn", type: "button", onClick: async () => {
              if (beforeOpenSession && !beforeOpenSession()) return;
              if (archiveSessionState(host, entry.id) === "archived" && reviewArchivedSession) return reviewArchivedSession("restore", entry.id);
              const opened = await host.openSession?.(entry.id);
              if (!opened && opened !== null && mountedRef.current) pushToast(t("当前无法打开会话"), "error");
            } }, t("打开")),
          entry.id !== task.primarySessionId ? h("button", { className: "sk-btn", type: "button", disabled: busy,
            onClick: () => call("task.linkSession", { sessionId: entry.id, primary: true, expectedUpdatedAt: task.updatedAt }, t("主会话已更新")) }, t("设为主会话")) : null,
          h("button", { className: "sk-btn", type: "button", disabled: busy,
            onClick: () => call("task.linkSession", { sessionId: entry.id, remove: true, expectedUpdatedAt: task.updatedAt }, t("已解除关联")) }, t("解绑")))),
        !host?.standalone && h("form", { className: "sk-batchbar", onSubmit: (event) => { event.preventDefault(); lookup(query); } },
          h("input", { className: "sk-input", value: query, placeholder: t("搜索会话名称、工作区或 ID"), maxLength: 100,
            "aria-label": t("搜索会话"), onChange: (event) => setQuery(event.target.value) }),
          h("button", { className: "sk-btn", type: "submit", disabled: busy }, t("查找会话")),
          task.primarySessionId ? h("button", { className: "sk-btn", type: "button", disabled: busy, onClick: () => lookup(task.primarySessionId) }, t("查看子代理")) : null),
        catalog ? h("div", { className: "sk-management-card" },
          h("p", null, catalog.total ? t("显示 {0} / {1} 个会话", [catalog.sessions.length, catalog.total]) : t("没有匹配的会话")),
          catalog.sessions.map((entry) => {
            const linked = task.sessions?.some((item) => item.id === entry.id);
            const owner = !linked && sessionOwners.get(entry.id);
            return h("div", { className: "sk-management-row", key: entry.id },
              h("span", null, entry.title || entry.id, entry.parentId ? t(" · 子代理") : "", entry.isLive ? t(" · 运行中") : entry.lastTurnEnd === "error" ? t(" · 出错") : "",
                owner ? h("small", null, " · ", t("所属任务：{0}", [owner.title])) : null),
              owner ? h("button", { className: "sk-btn", type: "button", disabled: busy,
                onClick: () => chooseMergeSource(owner.id) }, t("选为合并来源"))
                : h("button", { className: "sk-btn", type: "button", disabled: busy || linked,
                  onClick: () => call("task.linkSession", { sessionId: entry.id, expectedUpdatedAt: task.updatedAt }, t("已关联会话")) }, t("关联")),
              h("button", { className: "sk-btn", type: "button", disabled: busy || entry.ignored, onClick: async () => {
                await call("session.ignore", { sessionId: entry.id }, t("此会话将跳过自动建卡"));
                await lookup(query);
              } }, entry.ignored ? t("已忽略") : t("忽略扫描")));
          })) : null,
        (task.relations || []).map((link) => h("div", { className: "sk-management-row", key: link.type + link.taskId },
          h("span", null, RELATION_LABELS[link.type]),
          h("button", { className: "sk-text", type: "button", disabled: !index.has(link.taskId),
            onClick: () => onOpenTask(link.taskId) }, index.get(link.taskId)?.title || t("关联任务不可用")),
          h("button", { className: "sk-btn", type: "button", disabled: busy,
            onClick: () => call("task.relate", { ...link, remove: true, expectedUpdatedAt: task.updatedAt }, t("已移除任务关系")) }, t("移除")))),
        incoming.map((link) => h("div", { className: "sk-management-row", key: "in:" + link.type + link.taskId },
          h("span", null, link.type === "parent" ? t("子任务卡") : link.type === "depends_on" ? t("依赖此任务") : t("相关任务")),
          h("button", { className: "sk-text", type: "button", onClick: () => onOpenTask(link.taskId) }, index.get(link.taskId)?.title))),
        h("div", { className: "sk-batchbar" },
          h("select", { className: "sk-select", "aria-label": t("任务关系类型"), value: type, onChange: (event) => setType(event.target.value) },
            Object.entries(RELATION_LABELS).map(([value, label]) => h("option", { key: value, value }, label))),
          h("input", { className: "sk-input", value: relationQuery, maxLength: 100, "aria-label": t("搜索关系目标"),
            placeholder: host?.standalone ? t("搜索任务") : t("搜索任务、会话或工作区"), onChange: (event) => setRelationQuery(event.target.value) }),
          h("select", { className: "sk-select", "aria-label": t("关系目标任务"), value: other, onChange: (event) => setOther(event.target.value) },
            h("option", { value: "" }, t("选择任务")),
            relationOptions.options.map((item) => h("option", { key: item.id, value: item.id }, item.title))),
          h("button", { className: "sk-btn", type: "button", disabled: busy || !other,
            onClick: () => call("task.relate", { taskId: other, type, expectedUpdatedAt: task.updatedAt }, t("已更新任务关系"), () => { setOther(""); setRelationQuery(""); }) }, t("添加关系"))),
        relationOptions.more ? h("p", { className: "sk-note-tiny" }, t("显示前 50 项，输入关键词可缩小范围")) : null,
        relationQuery.trim() && relationOptions.empty ? h("p", { className: "sk-note-tiny" }, t("没有匹配的任务")) : null,
        h("section", { className: "sk-management-card", "aria-label": t("合并到当前任务") },
          h("h3", null, t("合并到当前任务")),
          h("div", { className: "sk-batchbar" },
            h("input", { className: "sk-input", value: mergeQuery, maxLength: 100,
              "aria-label": t("搜索合并来源"), placeholder: host?.standalone ? t("搜索任务") : t("搜索任务、会话或工作区"),
              onChange: (event) => setMergeQuery(event.target.value) }),
            h("button", { className: "sk-btn", type: "button", disabled: busy, onClick: suggest }, t("查找相似任务"))),
          h("label", { className: "sk-field" }, t("合并来源"),
            h("select", { className: "sk-select", ref: mergeSelect, value: mergeSource?.id || "", disabled: busy,
              onChange: (event) => chooseMergeSource(event.target.value, false) },
              h("option", { value: "" }, t("选择任务")),
              mergeOptions.options.map((item) => h("option", { key: item.id, value: item.id },
                [item.title, taskScopeLabel(item), item.archived ? t("已归档") : ""].filter(Boolean).join(" · "))))),
          mergeOptions.more ? h("p", { className: "sk-note-tiny" }, t("显示前 50 项，输入关键词可缩小范围")) : null,
          mergeQuery.trim() && mergeOptions.empty ? h("p", { className: "sk-note-tiny" }, t("没有匹配的任务")) : null,
          mergeId ? h("div", null,
            mergeSource ? h(React.Fragment, null,
              h("p", null, t("将「{0}」及其来源会话归入当前任务", [mergeSource.title])),
              mergePreviewRow(task, t("保留的任务")), mergePreviewRow(mergeSource, t("来源任务"))) : null,
            !mergeReady ? h("p", { role: "status" }, !mergeSource ? t("来源任务已移出看板，请重新选择。") :
              !liveMerge ? t("缺少可核对的任务版本。请刷新后再合并。") : t("合并预览已变化。请核对两张任务后再确认。")) : null,
            h("div", { className: "sk-batchbar" },
              h("button", { key: "review-merge", type: "button", className: "sk-btn", ref: mergeAction,
                "aria-disabled": busy || undefined, "aria-busy": mergeGate.current.pending || undefined,
                onClick: mergeReady ? confirmMerge : liveMerge ? () => chooseMergeSource(mergeId, false) : () => chooseMergeSource("") },
                mergeReady ? t("确认合并到此任务") : liveMerge ? t("重新核对合并") : t("选择任务")),
              h("button", { type: "button", className: "sk-text", disabled: busy, onClick: () => chooseMergeSource("") }, t("取消")))) : null,
          candidates ? candidates.length ? candidates.map((candidate) => h("div", { className: "sk-management-row", key: candidate.id },
            h("span", null, candidate.title),
            h("button", { className: "sk-btn", type: "button", disabled: busy, onClick: () => chooseMergeSource(candidate.id) }, t("选为合并来源"))))
            : h("p", { className: "sk-note-tiny" }, t("没有发现相似任务")) : null));
    }

    /* include:approvals-ui.js */

    function parseTaskTags(value) {
      const tags = [...new Set(value.split(/\r?\n/).map(tag => tag.trim()).filter(Boolean))];
      return { tags, invalid: tags.length > TEXT_LIMITS.tags || tags.some(tag => tag.length > TEXT_LIMITS.tagText) };
    }

    function TaskTagField({ value, onChange, invalid }) {
      const hint = React.useId();
      return h("label", { className: "sk-field" }, t("标签"),
        h("textarea", { className: "sk-textarea", "aria-label": t("标签"), rows: 2, value,
          "aria-invalid": invalid, "aria-describedby": hint, placeholder: t("例如：挂起、长期任务（每行一个）"),
          onChange: event => onChange(event.target.value) }),
        h("span", { id: hint, className: invalid ? "sk-error-detail" : "sk-note-tiny", role: invalid ? "alert" : undefined },
          t("每行一个标签，最多 {0} 个，每个不超过 {1} 个字符", [TEXT_LIMITS.tags, TEXT_LIMITS.tagText])));
    }

    function TaskPlanningFields({ values, update, projects, datesOnly = false }) {
      const showProject = !datesOnly || !!values.projectId || projects.some(project => !project.archived);
      return h(React.Fragment, null,
        h("div", { className: cx("sk-planning-fields", !showProject && "is-date-only") },
          showProject && h("label", { className: "sk-field" }, t("项目"),
            h("select", { className: "sk-select", "aria-label": t("项目"), value: values.projectId, onChange: (event) => update({ projectId: event.target.value }) },
              h("option", { value: "" }, t("未归属")),
              values.projectId && !projects.some((project) => project.id === values.projectId)
                ? h("option", { value: values.projectId, disabled: true }, t("原项目（不可用）")) : null,
              projects.filter((project) => !project.archived || project.id === values.projectId)
                .map((project) => h("option", { key: project.id, value: project.id }, (project.displayName || project.name) + (project.archived ? t("（已归档）") : ""))))),
          h("div", { className: "sk-field" },
            h("label", { className: "sk-field" }, t("到期日"),
              h("input", { type: "date", className: "sk-input", "data-planning-field": "dueDate", value: values.dueDate, onChange: (event) => update({ dueDate: event.target.value }) })),
            h("div", { className: "sk-date-shortcuts", role: "group", "aria-label": t("快捷设置到期日") },
              h("button", { type: "button", className: "sk-text", "aria-pressed": values.dueDate === relativeDueDate(0), onClick: () => update({ dueDate: relativeDueDate(0) }) }, t("今天")),
              h("button", { type: "button", className: "sk-text", "aria-pressed": values.dueDate === relativeDueDate(1), onClick: () => update({ dueDate: relativeDueDate(1) }) }, t("明天")),
              values.dueDate && h("button", { type: "button", className: "sk-text", onClick: () => update({ dueDate: "" }) }, t("清除日期"))))),
        !datesOnly && taskNotesField(values.notes, update));
    }

    function taskNotesField(notes, update) {
      return h("label", { className: "sk-field" }, t("备注"),
        h("textarea", { className: "sk-textarea", "data-planning-field": "notes", rows: 3, maxLength: TEXT_LIMITS.notes, value: notes,
          placeholder: t("记录决策、背景或提醒"), onChange: (event) => update({ notes: event.target.value }) }));

    }

    function analyzeErrorToast(cause) {
      const raw = cause && typeof cause === "object" && "message" in cause ? cause.message : cause;
      const message = String(raw ?? "").trim();
      if (cause?.code === "busy") return message || t("扫描进行中，暂时无法重新研判");
      if (/扫描|scan is running/i.test(message)) return t("扫描进行中，暂时无法重新研判");
      return t("重新研判失败：{0}", [message]);
    }

    function FileSnapshot({ file, onRemove }) {
      return h("details", { className: "sk-file-snapshot" },
        h("summary", null, h("strong", null, file.name), h("small", null, file.excerpt ? t("文件信息和摘录") : t("仅文件信息"), " · ", toolNameOf(file.tool), " · ", t("{0} 字节", [file.size]))),
        h("small", null, file.sessionTitle, " · ", file.nativeId),
        file.excerpt ? h("pre", null, file.excerpt) : h("p", { className: "sub" }, t("仅保存文件信息")),
        onRemove ? h("button", { type: "button", className: "sk-text", onClick: onRemove }, t("移除文件信息")) : null);
    }

    function AttachLocalFile({ task, source, onChanged, pushToast }) {
      const [file, setFile] = React.useState(null);
      const [excerpt, setExcerpt] = React.useState("");
      const [include, setInclude] = React.useState(false);
      const [busy, setBusy] = React.useState(false);
      const sequence = React.useRef(0);
      const choose = async (event) => {
        const next = event.target.files?.[0];
        if (!next) return;
        event.target.value = "";
        const seq = ++sequence.current;
        setFile(next); setExcerpt(""); setInclude(false);
        if (/\.(txt|md|csv|tsv|json|log|ya?ml)$/i.test(next.name)) {
          try {
            const bytes = await next.slice(0, 4800).arrayBuffer();
            const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: next.size > bytes.byteLength });
            if (seq === sequence.current && !text.includes("\0")) setExcerpt(text.slice(0,1200));
          } catch { /* Binary or unreadable text can still be recorded as file metadata. */ }
        }
      };
      const save = async () => {
        if (!file || busy) return;
        setBusy(true);
        try {
          await command("source.attachFile", { id: task.id, tool: source.tool, nativeId: source.nativeId,
            name: file.name, size: file.size, modified: file.lastModified, excerpt: include ? excerpt : "", expectedUpdatedAt: task.updatedAt });
          setFile(null); await onChanged(); pushToast(t("已保存文件信息"), "info");
        } catch (cause) { pushToast(cause.message, "error"); if (cause.status === 409) await onChanged(); }
        finally { setBusy(false); }
      };
      return h("details", { className: "sk-source-attach" }, h("summary", null, t("添加文件信息")),
        h("p", { className: "sub" }, t("只记录名称和大小，不保存文件副本。可另选一段文字摘录。")),
        h("input", { type: "file", "aria-label": t("选择交付文件"), disabled: busy, onChange: choose }),
        file ? h("div", { className: "sk-file-draft" }, h("strong", null, file.name), h("small", null, t("{0} 字节", [file.size])),
          excerpt ? h("label", null, h("input", { type: "checkbox", checked: include, disabled: busy,
            onChange: (e) => setInclude(e.target.checked) }), t("保存开头摘录（最多 1200 字符）")) : null,
          include ? h("pre", null, excerpt) : null,
          h("div", { className: "sk-inline-actions" }, h("button", { type: "button", className: "sk-btn primary", disabled: busy, onClick: save }, t("保存文件信息")),
            h("button", { type: "button", className: "sk-text", disabled: busy, onClick: () => { sequence.current++; setFile(null); } }, t("取消")))) : null);
    }

    /* include:native-session-review.js */
    /* include:progress-update.js */
    /* include:task-drawer.js */

    /* ============================== overlays ============================== */

    /* include:idea-pad.js */

    /* include:new-task.js */

    /* include:settings-modal.js */

    /* ================================ page ================================ */

    const FILTERS_KEY = "dsh-super-kanban:filters";
    const EMPTY_FILTERS = { workspace: "", project: "", activity: "recent", running: false, priority: "", source: "", tools: [], tag: "", hiddenTags: [], query: "", showArchived: false };

    function filterKey(surface) {
      return surface === "web" ? "super-kanban:web:filters" : surface === "side" ? FILTERS_KEY + ":side" : FILTERS_KEY;
    }
    function readFilters(surface) {
      try {
        const raw = localStorage.getItem(filterKey(surface));
        if (!raw) return { ...EMPTY_FILTERS };
        const parsed = JSON.parse(raw);
        return {
          workspace: surface === "web" ? "" : String(parsed.workspace || ""),
          project: String(parsed.project || ""),
          activity: Object.hasOwn(ACTIVITY_RANGES, parsed.activity) ? parsed.activity : "recent",
          running: surface !== "web" && parsed.running === true,
          priority: ["P0", "P1", "P2", "P3"].includes(parsed.priority) ? parsed.priority : "",
          tools: surface === "web" ? [] : Object.keys(TOOL_NAMES).filter((id) => (Array.isArray(parsed.tools) ? parsed.tools : [parsed.tool]).includes(id)),
          source: surface !== "web" && ["ai", "manual"].includes(parsed.source) ? parsed.source : "",
          tag: String(parsed.tag || ""),
          hiddenTags: Array.isArray(parsed.hiddenTags)
            ? [...new Set(parsed.hiddenTags.filter(tag => typeof tag === "string" && tag && tag !== parsed.tag))] : [],
          query: String(parsed.query || ""),
          showArchived: parsed.showArchived === true,
          onlyArchived: parsed.showArchived === true && parsed.onlyArchived === true,
        };
      } catch {
        return { ...EMPTY_FILTERS };
      }
    }

    // The side pane has its own filters. Peeking at hidden cards on the full
    // board must not turn their reminders back on or persist across reloads.
    function writeFilters({ onlyHidden, ...filters }, surface) {
      if (surface === "page") floatingHiddenTags.set(filters.hiddenTags);
      try {
        localStorage.setItem(filterKey(surface), JSON.stringify(filters));
      } catch {
        /* storage unavailable */
      }
    }

    function quickMenuAnchor(event, kind, trigger = event.currentTarget) {
      event.preventDefault();
      event.stopPropagation();
      const rect = trigger.getBoundingClientRect();
      return kind === "context" && (event.clientX || event.clientY)
        ? { trigger, x: event.clientX, y: event.clientY, right: event.clientX, above: event.clientY }
        : { trigger, x: rect.left, y: rect.bottom + 4, right: rect.right, above: rect.top - 4 };
    }

    function quickMenuHandlers(open, findTrigger) {
      return {
        onContextMenu: (event) => open(quickMenuAnchor(event, "context", findTrigger(event))),
        onKeyDown: (event) => {
          if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
            open(quickMenuAnchor(event, "keyboard", findTrigger(event)));
          }
        },
      };
    }

    function QuickMenuButton({ label, expanded, onOpen }) {
      return h("button", {
        type: "button", className: "sk-iconbtn-v3 sk-quick-trigger", "data-sk-tip": label, "aria-label": label,
        "aria-haspopup": "menu", "aria-expanded": expanded,
        onClick: (event) => {
          if (expanded) {
            event.stopPropagation();
            onOpen(null);
          } else onOpen(quickMenuAnchor(event, "button"));
        },
      }, h(Icon, { name: "more", size: 15 }));
    }

    function QuickMenu({ anchor, items, label, onClose }) {
      const menuRef = React.useRef(null), placedAt = React.useRef(null);
      const reviewDescription = React.useId();
      const review = items.find(item => item?.review);
      const reviewId = review?.id;
      const previousReview = React.useRef(null);
      // Reuse the original target for Cancel. Confirmation is a distinct
      // control so a repeated activation cannot turn into a second decision.
      const actions = review ? items.flatMap(item => item !== review ? [item] : [
        { id: item.id, label: t("取消删除"), keepOpen: true, run: item.review.cancel, cancel: true },
        { ...item, id: item.id + "-confirm" },
      ]) : items;
      const dismiss = (returnFocus = false) => {
        if (returnFocus && anchor.trigger.isConnected) anchor.trigger.focus({ preventScroll: true });
        onClose();
      };
      React.useLayoutEffect(() => {
        const node = menuRef.current;
        if (!node) return undefined;
        try {
          if (typeof node.showPopover === "function" && !node.matches?.(":popover-open")) node.showPopover();
        } catch { /* popover unsupported or already open */ }
        const trigger = anchor.trigger, pane = trigger.closest(".sk-page.is-side");
        const origin = trigger.getBoundingClientRect();
        const place = () => {
          if (!trigger.isConnected) return;
          const box = visibleOverlayBox(pane);
          if (pane) {
            node.style.setProperty("--sk-menu-width", Math.max(1, box.right - box.left - 16) + "px");
            node.style.setProperty("--sk-menu-height", Math.max(1, box.bottom - box.top - 16) + "px");
          }
          const width = node.offsetWidth, height = node.offsetHeight;
          const scope = trigger.closest(".sk-drawer,.sk-page")?.getBoundingClientRect();
          const minX = Math.max(box.left, scope?.left ?? 0) + 8;
          const maxX = Math.min(box.right, scope?.right ?? box.right) - width - 8;
          const minY = box.top + 8, maxY = box.bottom - height - 8;
          const rect = trigger.getBoundingClientRect(), dx = rect.left - origin.left, dy = rect.top - origin.top;
          placedAt.current = rect;
          const x = anchor.x + dx, y = anchor.y + dy;
          const left = x > maxX ? Math.min(anchor.right + dx - width, maxX) : x;
          const top = y > maxY ? Math.min(anchor.above + dy - height, maxY) : y;
          node.style.left = Math.max(maxX >= minX ? minX : box.left + 8, left) + "px";
          node.style.setProperty("--sk-menu-top", Math.max(minY, top) + "px");
        };
        place();
        const observer = pane && typeof ResizeObserver === "function" ? new ResizeObserver(place) : null;
        if (observer) observer.observe(pane);
        const target = node.querySelector("[data-sk-cancel]") ||
          (previousReview.current && node.querySelector("[data-sk-review-trigger]")) ||
          node.querySelector("button:not([disabled])");
        target?.focus({ preventScroll: true });
        if (reviewId || previousReview.current) node.scrollTop = node.scrollHeight;
        previousReview.current = reviewId;
        return () => {
          observer?.disconnect();
          try {
            if (typeof node.hidePopover === "function" && node.matches?.(":popover-open")) node.hidePopover();
          } catch { /* already closed */ }
        };
      }, [anchor, reviewId]);
      React.useEffect(() => {
        const outside = (event) => {
          if (!menuRef.current?.contains(event.target) && !anchor.trigger.contains(event.target)) dismiss();
        };
        const scroll = (event) => {
          // Wheel/keyboard scrolling a sibling (including a drawer body beneath its fixed
          // header), or a delayed scroll already accounted for at open, does not move the menu.
          const trigger = anchor.trigger, target = event.target;
          if (trigger.isConnected && target !== window && !target?.contains?.(trigger)) return;
          const rect = trigger.isConnected && trigger.getBoundingClientRect(), previous = placedAt.current;
          if (!rect || !previous || Math.abs(rect.left - previous.left) > 0.5 || Math.abs(rect.top - previous.top) > 0.5)
            dismiss(menuRef.current?.contains(document.activeElement));
        };
        document.addEventListener("pointerdown", outside, true);
        window.addEventListener("scroll", scroll, true);
        const resize = () => dismiss(menuRef.current?.contains(document.activeElement));
        window.addEventListener("resize", resize);
        return () => {
          document.removeEventListener("pointerdown", outside, true);
          window.removeEventListener("scroll", scroll, true);
          window.removeEventListener("resize", resize);
        };
      }, [anchor, onClose]);

      const onKeyDown = (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          dismiss(true);
          return;
        }
        if (event.key === "Tab") {
          event.stopPropagation();
          const dialog = anchor.trigger.closest('[role="dialog"]');
          if (!dialog) {
            dismiss(true);
            return;
          }
          event.preventDefault();
          const items = focusableIn(dialog);
          const index = items.indexOf(anchor.trigger);
          const direction = event.shiftKey ? -1 : 1;
          items[(index + direction + items.length) % items.length]?.focus();
          dismiss();
          return;
        }
        const buttons = [...menuRef.current.querySelectorAll("button:not([disabled])")];
        const current = buttons.indexOf(event.target);
        const target = {
          ArrowDown: (current + 1) % buttons.length,
          ArrowUp: (current + buttons.length - 1) % buttons.length,
          Home: 0,
          End: buttons.length - 1,
        }[event.key];
        if (target === undefined) return;
        event.preventDefault();
        buttons[target]?.focus();
      };

      return h("div", { ref: menuRef, popover: "manual", className: "sk-menu sk-quick-menu", "data-window-drag-exclude": "",
        role: "menu", "aria-label": label, onKeyDown,
        onContextMenu: (event) => { event.preventDefault(); event.stopPropagation(); } },
        actions.filter(Boolean).map((item, index) => item === "divider"
          ? h("div", { key: `divider${index}`, className: "sk-menu-sep", role: "separator" })
          : h("button", { key: item.id || item.label, type: "button", role: "menuitem", tabIndex: -1, disabled: item.disabled,
              "data-sk-review-trigger": item.review !== undefined ? item.id : undefined,
              "data-sk-cancel": item.cancel ? "" : undefined,
              "aria-label": item.review ? item.label : undefined,
              "aria-describedby": item.review || item.cancel ? reviewDescription : undefined,
              onKeyDown: event => {
                if (item.danger && event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
              },
              className: cx("sk-menu-item", item.danger && "is-danger", item.review && "sk-menu-confirm"), onClick: event => {
                if ((item.danger || item.cancel) && event.detail > 1) return;
                if (!item.keepOpen) dismiss(true);
                item.run();
              } },
              item.icon ? h(Icon, { name: item.icon, size: 14 }) : null, item.review
                ? h("span", null, h("small", { id: reviewDescription, title: item.review.title }, item.review.title), item.label) : item.label)));
    }

    /* include:native-schedules.js */
    /* include:task-views.js */

    // readFilters needs the tool catalog initialized by task-views.
    const floatingHiddenTags = createStore(readFilters("page").hiddenTags);

    /* include:review-facts.js */
    /* include:project-review.js */
    /* include:project-review-modal.js */
    /* include:project-planner.js */
    /* include:memory-candidates.js */
    /* include:project-memory.js */
    /* include:project-match.js */
    /* include:projects.js */

    /* include:timeline.js */

    function acceptanceEvidenceAt({ task, artifact }) {
      const deliveredAt = artifact?.kind === "deliverable" ? timeValue(artifact.time) : 0;
      return deliveredAt || timeValue(task.lastActivityAt) || timeValue(task.sessionContext?.lastActivityAt);
    }

    function floatingSummary(tasks, statuses, days, now = Date.now(), hiddenTags) {
      const projected = tasks.filter((task) => !task.archived).map((task) => withSessionStatus(task, statuses, now));
      const index = new Map(projected.map((task) => [task.id, task]));
      const cutoff = activityCutoff(days, now);
      // Dependencies need the complete index. Live requests stay in Attention
      // even while ordinary updates and review pins are muted.
      const rows = projected.filter(task => !isHistoricalTask(task, cutoff, now) &&
        (task.pendingSessions?.length || !taskHasHiddenTag(task, hiddenTags))).map((task) => ({
        task, signal: taskSignal(task, index, now), artifact: primaryArtifactOf(artifactsOf(task)),
      }));
      rows.sort((a, b) => taskActivityAt(b.task, now) - taskActivityAt(a.task, now) || a.task.id.localeCompare(b.task.id));
      const recent = hiddenTags?.size ? rows.filter(({ task }) => !taskHasHiddenTag(task, hiddenTags)) : rows;
      return {
        acceptance: recent.filter(({ task, signal, artifact }) =>
          signal?.kind === "acceptance" && !isAccepted(task) && canAcceptTask(task, artifact))
          .sort((a, b) => acceptanceEvidenceAt(b) - acceptanceEvidenceAt(a)),
        attention: rows.filter(({ signal }) => signal),
        running: recent.filter(({ task }) => taskRunningLabel(task)),
        recent,
      };
    }

    /**
     * 悬浮入口上方的待审批条。只收「刚结束、还没点头」的会话：该会话正在跑、
     * 正在等你回答、或者就是你当前打开的那条，都先让位，切走或闲下来再回来。
     * 同一任务上其他关联会话的活动不会把它藏起来。
     */
    function floatingReview(tasks, statuses, now = Date.now(), currentSessionId = "", hiddenTags) {
      const rows = [];
      for (const task of tasks || []) {
        if (!task || task.archived || taskHasHiddenTag(task, hiddenTags)) continue;
        const review = task.review;
        if (!review?.sessionId) continue;
        if (currentSessionId && review.sessionId === currentSessionId) continue;
        const projected = withSessionStatus(task, statuses, now);
        // Only the review's own session hides the card. A supporting session
        // that is running or waiting must not tuck away the finished primary turn.
        const reviewSession = review.sessionId;
        const runningThis = (projected.runningSessionIds || []).includes(reviewSession) ||
          Boolean(projected.sessionContext?.isLive &&
            (projected.sessionContext.sessionId || task.primarySessionId) === reviewSession);
        const pendingThis = (projected.pendingSessions || []).some((item) => item.id === reviewSession);
        if (runningThis || pendingThis) continue;
        const folder = projected.workspaceTitle || projected.projectName || "";
        rows.push({ kind: "review", task: projected, scope: taskScopeLabel(projected), folder,
          folderSeed: projected.workspaceId || folder || projected.id,
          sessionId: review.sessionId, at: Number(review.at) || taskActivityAt(projected) });
      }
      rows.sort((a, b) => b.at - a.at || a.task.id.localeCompare(b.task.id));
      return rows;
    }

    /** 待审批条：一行一张卡，悬停出现对号；点卡片本体打开对应会话。 */
    function ReviewStrip({ rows, busyId, error, expanded, message, onOpen, onAccept, onExpand }) {
      const stack = React.useRef(null);
      // 标题只在真的放不下时才跑马灯：量一次内层宽度，把位移和时长写到 DOM 上。
      React.useEffect(() => {
        const root = stack.current;
        if (!root?.querySelectorAll) return undefined;
        const measure = () => {
          for (const box of root.querySelectorAll("[data-marquee]")) {
            const label = box.firstElementChild;
            if (!label) continue;
            const shift = Math.ceil(label.scrollWidth - box.clientWidth);
            box.classList.toggle("is-overflow", shift > 1);
            box.style.setProperty("--sk-marquee-shift", shift > 1 ? `-${shift}px` : "0px");
            box.style.setProperty("--sk-marquee-duration", `${Math.min(6, Math.max(1.8, shift / 34)).toFixed(2)}s`);
          }
        };
        measure();
        if (typeof ResizeObserver === "undefined") return undefined;
        const observer = new ResizeObserver(measure);
        observer.observe(root);
        return () => observer.disconnect();
      }, [rows]);
      const visible = expanded ? rows : rows.slice(0, REVIEW_STRIP_LIMIT);
      const hidden = rows.length - visible.length;
      return h("div", { ref: stack, className: "sk-pin-stack", "data-window-drag-exclude": "", role: "group", "aria-label": t("待查看的会话结果") },
        visible.map((row) => {
          const busy = busyId === row.task.id;
          return h("article", { key: row.task.id, className: "sk-pin-card is-review" },
            h("span", { className: "sk-pin-avatar", style: { "--sk-folder": folderColor(row.folderSeed) },
              "aria-hidden": "true" }, folderGlyph(row.folder)),
            h("button", { type: "button", className: "sk-pin-open", title: row.title || t("打开会话"),
              "aria-label": t("打开会话：{0}", [row.title]), onClick: () => onOpen(row) },
              h("span", { className: "sk-pin-marquee", "data-marquee": "" },
                h("span", { className: "sk-pin-title" }, row.title)),
              h("span", { className: "sk-pin-meta" }, [row.scope, relTime(row.at)].filter(Boolean).join(" · "))),
            h("button", { type: "button", className: "sk-pin-check", disabled: Boolean(busyId || error),
              title: t("标记本轮已查看"), "aria-label": t("标记本轮已查看：{0}", [row.task.title]),
              onClick: (event) => { event.stopPropagation(); onAccept(row.task); } },
              busy ? h("span", { className: "sk-pin-spin" }) : h(Icon, { name: "check", size: 13 })));
        }),
        hidden > 0 || expanded
          ? h("button", { type: "button", className: "sk-pin-more", onClick: onExpand },
              hidden > 0 ? t("还有 {0} 项", [hidden]) : t("收起"))
          : null,
        message ? h("p", { className: "sk-pin-status", role: "status" }, message) : null);
    }

    /** 当前选中的 DSH 全局面板；用于在全局看板显示时隐藏悬浮入口。 */
    function useActivePanel(host) {
      const [panel, setPanel] = React.useState(() => host.activePanel?.());
      React.useEffect(() => {
        const read = () => setPanel(host.activePanel?.());
        read();
        return host.watchPanel?.(read);
      }, [host]);
      return panel;
    }

    const FLOAT_PAGE_SIZE = 8;

    /** 随手记的任务归到当前会话所在的工作区，但不绑定会话：随手记下的事项不一定属于这次对话。 */
    function quickCapturePayload(title, tasks, sessionId) {
      const owner = sessionId && tasks.find((task) => task.workspaceId &&
        (task.primarySessionId === sessionId || task.sessions?.some((item) => item.id === sessionId)));
      return { title, status: "backlog", ...(owner ? { workspaceId: owner.workspaceId } : {}) };
    }

    /**
     * 悬浮看板：常驻的悬浮入口 + 展开后的面板。
     * 入口可拖动、可右键隐藏；面板集中处理待验收、待处理、运行中与最近任务，并提供快聊和随手记。
     */
    /* include:floating-panel.js */

    /** 会话页头入口：左键按默认形态打开看板，右侧小箭头选择形态、快聊与悬浮入口开关。 */
    function HeaderEntry({ host, sessionId }) {
      const prefs = useUiPrefs();
      const [anchor, setAnchor] = React.useState(false);
      const open = async (surface) => {
        const opened = await host.openSurface(surface, sessionId);
        if (opened === false) floatNoticeStore.set({ text: surface === "side"
          ? t("无法打开右侧看板。请先打开一个会话，再重试。") : t("当前环境无法打开此看板形态。") });
        return opened;
      };
      const choose = async (surface) => {
        if (await open(surface)) updatePrefs({ surface });
      };
      const items = [
        ...Object.entries(SURFACES).map(([id, label]) => ({
          id, label: prefs.surface === id ? t("{0}（默认）", [label]) : label, icon: SURFACE_ICONS[id], run: () => choose(id),
        })),
        "divider",
        { id: "chat", label: t("快聊"), icon: "chat", run: () => host.openChat({ sessionId }) },
        { id: "entry", label: prefs.floatEnabled ? t("隐藏悬浮入口") : t("显示悬浮入口"), icon: prefs.floatEnabled ? "eyeOff" : "eye",
          run: () => updatePrefs({ floatEnabled: !prefs.floatEnabled }) },
      ];
      return h("div", { className: "sk-host-header", "data-window-drag-exclude": "" },
        h("button", { type: "button", className: "sk-header-btn", "data-sk-tip": t("打开{0}", [SURFACES[prefs.surface]]),
          "aria-label": t("打开{0}", [SURFACES[prefs.surface]]), onClick: () => open(prefs.surface) },
          h(Icon, { name: "board", size: 16 })),
        h("button", { type: "button", className: "sk-header-btn sk-header-caret", "data-sk-tip": t("切换看板形态"), "aria-label": t("切换看板形态"),
          "aria-haspopup": "menu", "aria-expanded": Boolean(anchor),
          onClick: (event) => setAnchor(anchor ? false : quickMenuAnchor(event, "button")) },
          h(Icon, { name: "chevronDown", size: 12 })),
        anchor ? h(QuickMenu, { anchor, items, label: t("看板形态与快捷操作"), onClose: () => setAnchor(false) }) : null);
    }

    function newCreationIntentId() {
      if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
      // randomUUID is secure-context-only; getRandomValues also supports a LAN HTTP host.
      if (!globalThis.crypto?.getRandomValues) throw new Error(t("无法生成安全的创建标识，请更换浏览器后再试。"));
      const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
      bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
      const hex = Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
      return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
    }

    function ProjectModal({ standalone, project: liveProject, editingId = liveProject?.id, workspaces, supportsCreateReceipt = false, guardedCreateAt, onClose, onSave, onChanged }) {
      // A restore may remove an open editor's target, or later reuse its ID.
      // Keep the human draft, but never turn that editor into Create or silently reattach it.
      const lastKnown = React.useRef(liveProject);
      const [lostTarget, setLostTarget] = React.useState(false);
      const missing = Boolean(editingId && (lostTarget || !liveProject));
      React.useLayoutEffect(() => {
        if (!editingId || lostTarget) return;
        if (!liveProject) setLostTarget(true);
        else lastKnown.current = liveProject;
      }, [editingId, liveProject, lostTarget]);
      const project = missing ? lastKnown.current : liveProject;
      const values = {
        name: project?.name || "", notes: project?.notes || "", dueDate: project?.dueDate || "",
        workspaceId: project?.workspaceId || "", archived: project?.archived === true,
      };
      const base = React.useRef({ values, revision: project?.updatedAt });
      const [draft, setDraft] = React.useState(values);
      const [error, setError] = React.useState("");
      const [busy, setBusy] = React.useState(false);
      const [outcome, setOutcome] = React.useState(null);
      const intent = React.useRef(null), pending = React.useRef(false), committed = React.useRef(false);
      const outcomeRef = React.useRef(null), outcomeNote = React.useRef(null);
      const dialogRef = React.useRef(null);
      const titleId = React.useId();
      const [confirmDiscard, setConfirmDiscard] = React.useState(false);
      const confirming = React.useRef(false), keepButton = React.useRef(null), lastField = React.useRef(null), restoreFocus = React.useRef(false);
      const changes = draftChanges(base.current.values, draft, values);
      const keepEditing = () => {
        if (!confirming.current) return;
        confirming.current = false; restoreFocus.current = true; setConfirmDiscard(false);
      };
      React.useLayoutEffect(() => {
        if (confirmDiscard) keepButton.current?.focus({ preventScroll: true });
        else if (restoreFocus.current) {
          restoreFocus.current = false;
          const field = lastField.current;
          (field?.isConnected && field.getClientRects().length ? field : dialogRef.current?.querySelector("input"))?.focus({ preventScroll: true });
        }
      }, [confirmDiscard]);
      const closeModal = () => {
        if (pending.current || confirming.current) return;
        if (outcomeRef.current) { outcomeNote.current?.focus(); return; }
        if (Object.keys(changes.patch).length) { confirming.current = true; setConfirmDiscard(true); return; }
        onClose();
      };
      const leaveUnconfirmed = () => {
        if (pending.current) return;
        onClose();
        void onChanged?.();
      };
      React.useLayoutEffect(() => { if (outcome && !busy) outcomeNote.current?.focus(); }, [outcome, busy]);
      useDialogFocus(dialogRef, () => confirming.current ? keepEditing() : closeModal());
      useBodyScrollLock(dialogRef);
      const change = (key, value) => {
        if (!pending.current && !outcomeRef.current && !confirming.current) setDraft((prev) => ({ ...prev, [key]: value }));
      };
      const set = (key) => (event) => change(key, event.target.value);
      const reconcile = (preserveConflicts) => {
        const patch = Object.fromEntries(Object.entries(changes.patch)
          .filter(([field]) => preserveConflicts || !changes.conflicts.includes(field)));
        base.current = { values, revision: project?.updatedAt };
        setDraft({ ...values, ...patch });
        setError("");
      };
      React.useEffect(() => {
        if (project && !missing && !busy && base.current.revision !== project.updatedAt && !changes.conflicts.length) reconcile(true);
      }, [project?.updatedAt, draft, busy, missing]);
      const save = async (event) => {
        event.preventDefault();
        if (missing || pending.current || confirming.current || committed.current || outcomeRef.current === "collision" || changes.conflicts.length || !draft.name.trim()) return;
        pending.current = true; setBusy(true); setError("");
        try {
          let saved = project;
          if (!project) {
            intent.current ||= { payload: { ...draft, ...(supportsCreateReceipt ? { requestId: newCreationIntentId() } : {}) },
              baseline: guardedCreateAt };
            const { payload, baseline } = intent.current;
            const retry = outcomeRef.current === "uncertain";
            if (retry && !guardedCreateAt) { outcomeRef.current = "collision"; setOutcome("collision"); return; }
            const { data } = retry ? await command("project.retryCreate", { ...payload, ifMissingAt: baseline }) :
              await command("project.create", payload);
            if (!data?.id) throw new Error(t("未能确认项目创建结果。"));
            if (payload.requestId && data.id !== "p_" + payload.requestId) {
              // A host without this receipt contract may already have written
              // the project. Do not send it another create.
              outcomeRef.current = "collision"; setOutcome("collision");
              return;
            }
            saved = data;
          } else if (Object.keys(changes.patch).length) {
            const { data } = await command("project.update", {
              id: project.id, patch: changes.patch, expectedUpdatedAt: project.updatedAt,
            });
            saved = data;
          }
          committed.current = true;
          await onSave({ id: saved.id, revision: saved.updatedAt });
        } catch (cause) {
          if (!project && intent.current && !committed.current) {
            const rejected = ["invalid-input", "storage-conflict", "storage-busy"].includes(cause.code) || (cause.status === 409 && cause.code === "busy");
            if (rejected && !outcomeRef.current) intent.current = null; // Definitive failure: allow corrections.
            else {
              const retryable = intent.current.payload.requestId && intent.current.baseline && guardedCreateAt &&
                !["revision-conflict", "unknown-op"].includes(cause.code);
              const next = retryable ? "uncertain" : "collision";
              outcomeRef.current = next; setOutcome(next);
            }
          }
          setError(cause.message);
          if (editingId && cause.code === "not-found") setLostTarget(true);
          if (project && cause.code === "revision-conflict") await onChanged();
        } finally { pending.current = false; setBusy(false); }
      };
      return h("div", { className: "sk-modal-mask", "data-window-drag-exclude": "", onMouseDown: (event) => {
        if (event.target === event.currentTarget) { event.preventDefault(); closeModal(); }
      } },
        h("form", { className: "sk-modal", ref: dialogRef, role: "dialog", "aria-modal": "true", "aria-labelledby": titleId, onSubmit: save },
          h("h3", { id: titleId }, editingId ? t("编辑项目") : t("新建项目")),
          h("div", { className: "sk-modal-body", hidden: confirmDiscard, style: confirmDiscard ? { display: "none" } : undefined }, h("fieldset", {
            disabled: busy || Boolean(outcome) || confirmDiscard, "aria-busy": busy || undefined,
            onFocusCapture: event => { lastField.current = event.target; },
            style: { border: 0, minWidth: 0, margin: 0, padding: 0, display: "flex", flex: "none", flexDirection: "column", gap: "inherit" } },
            h("label", { className: "sk-field" }, t("项目名称"), h("input", { className: "sk-input", required: true,
              value: draft.name, maxLength: TEXT_LIMITS.projectName, onChange: set("name") })),
            h("label", { className: "sk-field" }, t("到期日"), h("input", { className: "sk-input", type: "date", value: draft.dueDate, onChange: set("dueDate") })),
            standalone ? null : workspaces.length > 0 && workspaces.length <= 5 && (!draft.workspaceId || workspaces.some((workspace) => workspace.id === draft.workspaceId))
              ? h("div", { className: "sk-field" }, h("span", null, t("自动归入来源（可选）")),
                  h(OptionPills, {
                    label: t("自动归入来源（可选）"),
                    value: draft.workspaceId,
                    compact: true,
                    onChange: (value) => change("workspaceId", value),
                    options: [
                      { value: "", label: t("不自动归入") },
                      ...workspaces.map((workspace) => ({ value: workspace.id, label: workspace.title })),
                    ],
                  }))
              : h("label", { className: "sk-field" }, t("自动归入来源（可选）"),
                  h("select", { className: "sk-select", value: draft.workspaceId, onChange: set("workspaceId") },
                    h("option", { value: "" }, t("不自动归入")),
                    draft.workspaceId && !workspaces.some((workspace) => workspace.id === draft.workspaceId)
                      ? h("option", { value: draft.workspaceId }, t("原工作区（不可用）")) : null,
                    workspaces.map((workspace) => h("option", { key: workspace.id, value: workspace.id }, workspace.title)))),
            !standalone && h("p", { className: "sub" }, t("自建项目可以组织不同工作区的任务。选定来源后，该工作区未来自动建卡时也会归入此项目。")),
            h("label", { className: "sk-field" }, t("项目备注"), h("textarea", { className: "sk-textarea", "aria-label": t("项目备注"), rows: 4,
              maxLength: TEXT_LIMITS.notes, value: draft.notes, onChange: set("notes") })),
            project ? h("label", { className: "sk-inline-actions" }, h("input", { type: "checkbox", checked: draft.archived,
              onChange: (event) => change("archived", event.target.checked) }), t("归档项目（保留任务）")) : null,
            !missing && changes.conflicts.length ? h(DraftConflict, { fields: changes.conflicts, onResolve: reconcile }) : null),
            missing ? h("p", { role: "alert", className: "sk-error-detail" },
              t("原项目已不存在。草稿仍可复制，不能保存；请关闭后重新选择项目。")) :
            outcome ? h("p", { role: "alert", tabIndex: -1, ref: outcomeNote, className: "sk-error-detail" },
              outcome === "collision" ? t("无法核对这次创建，不会再次提交。请返回项目列表检查。")
                : t("项目可能已经创建。重试会核对原请求，尚未创建才会补建。离开会结束这份草稿，请先在项目列表检查。")) :
              error ? h("p", { role: "alert", className: "sk-error-detail" }, error) : null),
          // Distinct DOM subtrees: Keep editing must never morph into a submit button during its click.
          confirmDiscard ? h("div", { key: "discard", className: "sk-modal-foot", style: { flexWrap: "wrap" }, role: "group", "aria-label": t("放弃草稿并关闭") },
            h("span", { className: "sk-note-tiny", role: "status" }, t("项目更改尚未保存，放弃后将丢失。")),
            h("button", { ref: keepButton, className: "sk-btn primary", type: "button", onClick: event => { event.preventDefault(); keepEditing(); } }, t("继续编辑")),
            h("button", { className: "sk-btn danger", type: "button", onClick: () => {
              if (confirming.current && !pending.current && !outcomeRef.current) { confirming.current = false; onClose(); }
            } }, t("确认放弃草稿"))) :
          h("div", { key: "actions", className: "sk-modal-foot", style: { flexWrap: "wrap" } },
            h("button", { className: "sk-btn ghost", type: "button", disabled: busy, onClick: outcome ? leaveUnconfirmed : closeModal },
              outcome ? t("返回项目列表核对") : t("取消")),
            outcome === "collision" ? null : h("button", { className: "sk-btn primary", type: "submit",
              disabled: missing || busy || changes.conflicts.length > 0 || !draft.name.trim() },
              busy ? t("保存中…") : outcome ? t("核对并重试创建") : t("保存项目")))));
    }

    /* include:markdown.js */
    /* include:quick-chat.js */

    function ArtifactEntry({ artifact, task, host, desktopFiles, pushToast, beforePreview, onPreview, details }) {
      const [anchor, setAnchor] = React.useState(null);
      const triggerRef = React.useRef(null);
      const location = artifactHostPath(artifact);
      const fullPath = isHostAbsolutePath(location) ? location : "";
      const primarySession = sessionContextOf(task).sessionId;
      const sessionId = artifact.sessionId || primarySession;
      const canPreview = !artifact.missing && Boolean(location && sessionId);
      const fileName = fileNameOf(location) || artifact.name;
      const source = artifact.sessionId && artifact.sessionId !== primarySession
        ? task.sessions?.find((session) => session.id === artifact.sessionId)?.title : task.workspaceTitle;
      const tooltip = [source, location || fileName, artifact.missing ? t("文件不可用") : ""].filter(Boolean).join("\n");
      const copy = (value, label) => () => copyWithToast(value, label, pushToast);
      const preview = async () => {
        if (beforePreview && !beforePreview()) return;
        if (await host.openResource?.(sessionId, location)) onPreview?.();
        else pushToast(t("当前环境无法打开文件预览"), "error");
      };
      const native = async (action) => {
        if (!(await host.openNativeFile?.(location, action, sessionId))) {
          pushToast(action === "reveal" ? t("无法在文件管理器中定位该文件") : t("无法用默认应用打开该文件"), "error");
        }
      };
      const showNative = anchor && desktopFiles && (fullPath || canPreview) &&
        (!sessionId || host?.isLocalFileTarget?.(sessionId, location) !== false);
      const items = [
        { label: t("在 DSH 中预览"), icon: "file", disabled: !canPreview, run: preview },
        showNative && { label: t("用默认应用打开"), icon: "arrow", disabled: artifact.missing, run: () => native("open") },
        showNative && { label: t("在文件管理器中显示"), icon: "folder", disabled: artifact.missing, run: () => native("reveal") },
        "divider",
        { label: t("复制文件名"), icon: "copy", run: copy(fileName, t("文件名")) },
        location && { label: fullPath ? t("复制完整路径") : t("复制相对路径"), icon: "copy", run: copy(location, t("路径")) },
      ];
      const pathLabel = artifact.path !== fileName ? artifact.path : "";
      const type = artifact.kind === "deliverable" ? t("来源文件") : artifact.kind === "modified" ? t("修改文件") : t("文件");
      return h("div", { className: "sk-artifact-entry", title: tooltip,
        ...quickMenuHandlers(setAnchor, (event) => event.target.closest?.("button:not([disabled])") || triggerRef.current.querySelector(".sk-quick-trigger")),
        ref: triggerRef },
        h("button", { type: "button", className: "sk-artifact", disabled: !canPreview, onClick: preview },
          h(Icon, { name: "file", size: 15, className: "sk-artifact-icon" }),
          h("span", { className: "sk-artifact-text" },
            h("span", { className: "sk-artifact-name" }, artifact.name),
            h("span", { className: "sk-artifact-path" }, [artifact.missing ? t("文件不可用") : details ? type : "", pathLabel,
              details && artifact.time ? relTime(artifact.time) : ""].filter(Boolean).join(" · ")))),
        h(QuickMenuButton, { label: t("文件操作：{0}", [artifact.name]), expanded: Boolean(anchor), onOpen: setAnchor }),
        anchor ? h(QuickMenu, { anchor, items, label: t("文件操作：{0}", [artifact.name]), onClose: () => setAnchor(null) }) : null);
    }

    /* include:delivery-archive.js */
    /* include:deliveries.js */

    function scanProgressInfo(scan, usage, settings) {
      if (scan.cancelling) return { label: t("正在取消扫描…") };
      if (scan.phase === "discover") return { label: t("正在发现会话…") };
      if (scan.phase === "ai") {
        const value = scan.aiBudgetUsed || 0;
        const total = scan.aiBudget || 0;
        const dailyLimit = Number(scan.aiDailyLimit) || Number(settings?.dailyAiCallLimit) || 0;
        const dailyUsed = Number(scan.aiDailyLimit) > 0 && Number.isFinite(Number(scan.aiDailyUsed))
          ? Number(scan.aiDailyUsed)
          : Number.isFinite(Number(usage?.budgetUsed))
            ? Number(usage.budgetUsed)
            : null;
        const label = dailyLimit > 0 && dailyUsed !== null
          ? t("AI 研判 {0}/{1}（今日预算 {2}/{3}）", [value, total, dailyUsed, dailyLimit])
          : t("AI 研判 {0}/{1}", [value, total]);
        return { value, total, label };
      }
      if (scan.phase === "apply") {
        const value = scan.applyProcessed || 0;
        const total = scan.applyTotal || 0;
        return { value, total, label: total ? t("更新看板 {0}/{1}", [value, total]) : t("正在更新看板…") };
      }
      const value = scan.processed || 0;
      const total = scan.total || 0;
      return { value, total, label: total ? t("读取会话 {0}/{1}", [value, total]) : scan.message || t("正在发现会话…") };
    }

    function scanTriggerLabel(scan) {
      if (scan?.retryOf) return t("手动重试");
      if (scan?.trigger === "manual" || scan?.manual === true) return t("手动扫描");
      // Older storage fills a missing manual flag with false. That is not proof of automation.
      if (scan?.trigger === "automatic") return t("自动扫描");
      return "";
    }
    function scanModelReceipt(scan) {
      if (!scan) return "";
      const { aiCalls: results, aiAttempts: requests } = scan;
      if (Number.isSafeInteger(results) && results > 0) return t("收到 {0} 次模型研判", [results]);
      if (results === 0 && Number.isSafeInteger(requests) && requests > 0) return t("模型已尝试 {0} 次，未返回研判", [requests]);
      // Older logs had absent counters normalized to zero; interrupted scans may be missing final accounting.
      if (results === 0 && requests === 0 && ["automatic","manual"].includes(scan.trigger) &&
        scan.state === "done" && !scan.cancelled) return t("未调用模型");
      return "";
    }
    function scanAiIssue(scan, background = false) {
      if (scan?.state !== "done" || scan.cancelled) return false;
      if (scan.aiFailures > 0) return true;
      if (!(scan.aiDue > 0 || scan.aiPending > 0 || scan.aiBudgetUsed > 0)) return false;
      return Boolean(scan.aiFallbackReason || (background ? ["daily","storage"].includes(scan.aiDeferredReason) : scan.aiDeferredReason));
    }

    function ScanDetails({ startedAt, tasks, busy, onClose, onRetry, onRescanSources, onAiSettings, onTask, onList, openSession }) {
      const dialog = React.useRef(null);
      const titleId = React.useId();
      const [detail, setDetail] = React.useState(null);
      const [error, setError] = React.useState("");
      const [limit, setLimit] = React.useState(30);
      useDialogFocus(dialog, onClose);
      useBodyScrollLock(dialog);
      React.useEffect(() => {
        let active = true;
        command("scan.details", { startedAt }).then(({ data }) => { if (active) setDetail(data); },
          (cause) => { if (active) setError(cause.message); });
        return () => { active = false; };
      }, [startedAt]);
      const ids = detail ? [...new Set([...detail.createdIds, ...detail.updatedIds])] : [];
      const selected = ids.map((id) => tasks.get(id)).filter(Boolean);
      const reasons = { "session-changed": t("会话日志已更新，请重新扫描"),
        "session-identity-mismatch": t("日志与会话 ID 不一致，请检查日志是否放错目录后重试"),
        "session-log-too-large": t("日志超出读取大小上限"), "empty-session-log": t("日志中没有可读取的会话事件"),
        "invalid-session-file": t("会话日志格式无效"), "zstd-decompress-failed": t("会话日志解压失败"),
        "split-subject-unmatched": t("研判结果无法对应到具体卡片，原卡未改。可从任务详情单独重判。"),
        unreadable: t("暂时无法读取会话日志"), "apply-failed": t("任务更新未应用") };
      const sourceIssues = detail?.scan.externalSourceIssues || [];
      const sourceReasons = {
        missing: t("未找到此工具的本机会话索引"), accounts: t("此索引含多个账号，无法确认当前账号的会话范围"),
        permission: t("无法读取索引，请检查 DSH 对工具数据目录的读取权限"), locked: t("工具正在写入索引，请稍后刷新"),
        timeout: t("读取超过 8 秒，请重试或直接选择项目目录"), unreadable: t("无法读取此版本的本地索引，请检查版本或访问权限"),
        "update-failed": t("任务更新未应用"), busy: t("正在读取本地会话，请稍后重试"),
        "intake-limit": t("本轮最多自动建 10 张卡，后续扫描会继续。"),
        "entry-permission": t("部分已关联会话无法读取，其余会话仍按原设置处理。"),
        changed: t("来源设置已变化，请重新扫描"), unavailable: t("本次未能刷新，请稍后重试"),
      };
      return h("div", { className: "sk-modal-mask", "data-window-drag-exclude": "", onMouseDown: (event) => event.target === event.currentTarget && onClose() },
        h("section", { className: "sk-modal sk-scan-details", role: "dialog", "aria-modal": "true", "aria-labelledby": titleId, ref: dialog },
          h("h3", { id: titleId }, t("扫描明细")),
          h("div", { className: "sk-modal-body" }, error ? h("p", { role: "alert" }, error) : detail ? h(React.Fragment, null,
            h("p", { className:"sk-scan-detail-scope" }, [scanTriggerLabel(detail.scan) || t("触发方式未记录"),
              detail.scan.workspaceTitle || t("全部工作区"), scanModelReceipt(detail.scan)].filter(Boolean).join(" · ")),
            h("p", null, detail.scan.message),
            scanAiIssue(detail.scan) && onAiSettings ? h("button", {type:"button", className:"sk-text",
              onClick:onAiSettings}, t("查看分析设置")) : null,
            detail.failures.length ? h("section", null, h("h4", null, t("{0} 个失败会话", [detail.failures.length])),
              detail.failures.slice(0, limit).map((failure) => h("div", { className: "sk-management-row", key: failure.id },
                h("span", null, failure.title, h("small", { className: "sk-note-tiny" }, " · ", reasons[failure.reason] || reasons.unreadable)),
                h("button", { type: "button", className: "sk-text", onClick: () => openSession(failure.id) }, t("打开会话")),
                h("button", { type: "button", className: "sk-btn", disabled: busy, onClick: () => onRetry(startedAt, failure.id) }, t("重试"))))) : null,
            sourceIssues.length ? h("section", null, h("h4", null, t("未刷新的外部来源")),
              sourceIssues.slice(0, limit).map(({ tool, status, reason, count }) => {
                const name = Object.hasOwn(TOOL_NAMES, tool) ? toolNameOf(tool) : t("外部来源");
                return h("div", { className: "sk-management-row", key: [tool, status, reason].join(":") },
                  h("span", null, reason === "entry-permission" ? t("{0} · {1} 个连接仅部分刷新", [name, count]) :
                    status === "failed" ? t("{0} · {1} 个连接刷新失败", [name, count]) :
                    t("{0} · {1} 个连接待重试", [name, count])),
                  h("small", { className: "sk-note-tiny" }, sourceReasons[reason] || sourceReasons.unavailable));
              }),
              h("p", { className: "sk-note-tiny" }, t("重新检查此范围内的 DSH 会话和已连接的外部来源。")),
              h("button", { type: "button", className: "sk-btn", disabled: busy,
                onClick: () => onRescanSources(detail.scan.workspaceId) }, t("重新扫描此范围"))) : null,
            ids.length ? h("section", null, h("h4", null, t("本轮变更的任务")), selected.slice(0, limit).map((task) =>
              h("div", { className: "sk-management-row", key: task.id },
                h("button", { type: "button", className: "sk-text sk-link-text", onClick: () => onTask(task.id) }, task.title),
                h("small", null, detail.createdIds.includes(task.id) ? t("本轮新增") : t("本轮更新")))),
              ids.length > selected.length ? h("p", { className: "sk-note-tiny" }, t("有 {0} 项任务已从看板移除", [ids.length - selected.length])) : null) : null,
            Math.max(detail.failures.length, sourceIssues.length, selected.length) > limit ? h("button", { className: "sk-btn", type: "button", onClick: () => setLimit(limit + 30) }, t("显示更多")) : null)
            : h("p", { role: "status" }, t("正在读取扫描明细…"))),
          h("div", { className: "sk-modal-foot" },
            detail?.failures.length > 1 ? h("button", { className: "sk-btn", type: "button", disabled: busy, onClick: () => onRetry(startedAt) }, t("重试全部失败会话")) : null,
            selected.length ? h("button", { className: "sk-btn primary", type: "button", onClick: () => onList(selected.map((task) => task.id)) }, t("在列表中整理")) : null,
            h("button", { className: "sk-btn", type: "button", onClick: onClose }, t("关闭")))));
    }

    /* include:backup-agent.js */
    /* include:paired-sync.js */
    /* include:board-package.js */
    /* include:maintenance.js */

    /* include:task-search.js */
    /* include:portfolio-review.js */
    /* include:daily-brief.js */
    /* include:today-advisor.js */
    /* include:today.js */
    /* include:personal-workspace.js */
    /* include:session-insights.js */
    /* include:session-history.js */
    /* include:session-feed.js */
    /* include:session-review.js */
    /* include:transcript-review.js */
    /* include:session-inbox.js */
    /* include:board-page.js */

    /* include:board-boundary.js */
    /* board:end */
    /* include:host-bridge.js */

    return { apply, inject: [
      "slots", "locale", "layout", "sessions", "conversation", "uiWorkspace",
    ] };
  },
});
