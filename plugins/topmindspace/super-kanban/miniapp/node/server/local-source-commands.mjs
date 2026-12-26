import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { t } from "./i18n.mjs";
import { badRequest, clipText, conflict, notFound } from "./http.mjs";
import { TEXT_LIMITS } from "./store.mjs";
import {
  SOURCE_LIMIT, SOURCE_IGNORE_LIMIT, sameConnection, directoryCatalog, indexDirectory,
  LOCAL_TOOLS, SUGGESTED_TOOLS, FILE_INDEX_TOOLS,
  validDirectory,
  validSourceId,
  normalizeRefs, importStart, importGrant, suppressExternalRefs,
  sourceKey,
  REF_LIMIT,
  FILE_LIMIT,
  localFileRecord,
  normalizeSourceScanIssues,
} from "./source-records.mjs";

const PROJECT_NAME_LIMIT = TEXT_LIMITS.projectName;

// Metadata from an auxiliary session must not rename a card. Only upgrade
// the originating session's own placeholder while the card still uses it.
function ownsSourcePlaceholder(task, ref) {
  if (task.hasDshSource || task.primarySessionId || task.sessions?.length || task.externalRefs[0] !== ref ||
      task.title !== clipText(ref.title, TEXT_LIMITS.title)) return false;
  if (ref.titleFallback !== undefined) return ref.titleFallback === true && task.sourceTitleKey === sourceKey(ref);
  // Compatibility with Claude cards created before placeholder provenance was
  // recorded. Other adapters historically used a raw native ID, not proof.
  return ref.tool === "claude" && ref.title === "Claude Code · " + ref.nativeId.slice(0, 8);
}

export { sameConnection } from "./source-records.mjs";

export function connectionId(key) {
  return JSON.stringify([key.scope, key.tool, key.directory]);
}

/**
 * Own local-tool source connections, discovery, preview/pagination caches,
 * background auto-refresh and the `source.*` command handlers.
 */
export function createLocalSourceController({
  getState,
  isStopped,
  isStateWriteBlocked,
  localPreview,
  boardWorkspaces,
  workspaceFromPayload,
  projectAssignment,
  defaultProjectForWorkspace,
  updateProject,
  requireTask,
  checkRevision,
  touchTask,
  commitState,
  createTask,
}) {
  const previews = new Map();
  // Revoking a body read does not revoke unrelated projects or title previews.
  const bodyReads = new WeakMap();
  function revokeBodyReads(key, nativeId) {
    for (const preview of previews.values()) {
      if (!sameConnection(preview, key)) continue;
      for (const row of preview.rows) {
        if (nativeId && row.nativeId !== nativeId) continue;
        bodyReads.get(row)?.abort();
        bodyReads.delete(row);
      }
    }
  }
  const activityTokens = new Map();
  let sourceGeneration = 0;
  let pendingManualSource = null;
  let pendingAutoSource = null;
  const refreshStatus = new Map();
  // Revisions belong to this controller only. A stop/pause/reconnect while a
  // job is queued must not lend the new binding's authority to the old read.
  const bindingEpoch = new Map(), refreshEpoch = new Map(), importEpoch = new Map();
  const epoch = (map, key) => map.get(connectionId(key)) || 0;
  const advance = (map, key) => map.set(connectionId(key), epoch(map, key) + 1);
  const cancelSourceJob = job => {
    if (!job) return;
    job.cancelled = true;
    job.abort.abort();
  };
  function startManualRead(keys) {
    if (pendingManualSource) throw conflict(t("正在读取本地会话，请稍后重试"));
    return pendingManualSource = { keys, cancelled: false, abort: new AbortController() };
  }
  function finishManualRead(job) {
    if (pendingManualSource === job) pendingManualSource = null;
  }
  function retireManualRead() {
    const old = pendingManualSource;
    pendingManualSource = null;
    cancelSourceJob(old);
  }
  const intakeLimit = 10, intakeWindow = 7 * 86400000;
  let backgroundBusy = false;
  const suggestions = new Map();
  const pendingSuggestions = new Map();
  const matchCache = new Map();
  const pendingMatches = new Map();
  const activityIndex = new Map();
  const activityJobs = new Map();
  // All subscribers await the same *validated* result. Removing an owner
  // aborts the real worker; its eventual settlement cannot remove a successor.
  function trackedRead(registry, id, context, run) {
    const job = { ...context, abort: new AbortController() };
    registry.set(id, job);
    job.promise = run(job).finally(() => {
      if (registry.get(id) === job) registry.delete(id);
    });
    return job.promise;
  }
  function retireRead(registry, id) {
    const job = registry.get(id);
    if (!job) return;
    registry.delete(id);
    job.abort.abort();
  }
  function retireReads(registry, affects = () => true) {
    for (const [id, job] of registry) if (affects(job)) retireRead(registry, id);
  }

  function validateSourceDirectory(scope, input) {
    if (!validDirectory(input)) throw badRequest(t("请选择工具并填写绝对目录"));
    const directory = path.resolve(input);
    if (typeof scope !== "string") throw badRequest(t("请选择可用项目"));
    if (scope.startsWith("project:") && scope.length > 8) projectAssignment(scope.slice(8));
    else {
      const workspace = scope.startsWith("ws:") && workspaceFromPayload({ workspaceId: scope.slice(3) });
      if (!workspace || workspace.included === false || !validDirectory(workspace.path) || path.resolve(workspace.path) !== directory) {
        throw badRequest(t("目录与工作区不匹配"));
      }
    }
    return directory;
  }

  function localScope({ scope, tool, directory }) {
    if (!LOCAL_TOOLS.includes(tool)) throw badRequest(t("请选择工具并填写绝对目录"));
    return { scope, tool, directory: validateSourceDirectory(scope, directory) };
  }

  // An exact saved connection can always be paused or have a grant revoked,
  // even if the host cannot currently verify a workspace for new reads.
  function settingKey(payload, enabling) {
    if (enabling) return localScope(payload);
    const { scope, tool, directory } = payload;
    return { scope, tool, directory: validDirectory(directory) ? path.resolve(directory) : directory };
  }

  function withinScope(task, scope) {
    return scope.startsWith("ws:") ? task.workspaceId === scope.slice(3) : task.projectId === scope.slice(8);
  }

  function getConnection(key) {
    const connection = getState().localSources.find((c) => sameConnection(c, key));
    if (!connection) throw conflict(t("来源连接已断开"));
    return connection;
  }

  const sourceReadReasons = new WeakMap();
  function sourceError(error) {
    let reason = error?.message;
    let safe;
    switch (reason) {
      case "missing": safe = notFound(t("未找到此工具的本机会话索引")); break;
      case "accounts": safe = badRequest(t("此索引含多个账号，无法确认当前账号的会话范围")); break;
      case "entry-permission": safe = badRequest(t("部分已关联会话无法读取，其余会话仍按原设置处理。")); break;
      case "permission": safe = badRequest(t("无法读取索引，请检查 DSH 对工具数据目录的读取权限")); break;
      case "locked": safe = conflict(t("工具正在写入索引，请稍后刷新")); break;
      case "timeout": safe = conflict(t("读取超过 8 秒，请重试或直接选择项目目录")); break;
      default: reason = "unreadable"; safe = badRequest(t("无法读取此版本的本地索引，请检查版本或访问权限"));
    }
    sourceReadReasons.set(safe, reason);
    return safe;
  }

  const discoveryWarning = result => result?.warning === "permission" ?
    t("部分索引条目无读取权限，仅显示已确认的目录。") : "";

  async function readSource(input, signal) {
    try {
      const result = await localPreview(input, { signal });
      if (input.matchOnly || input.discover || input.matchDirectories) return result;
      if (!Array.isArray(result?.rows)) throw new Error("incompatible");
      // The public preview, action token and saved ref share this projection.
      // Unrecognized adapter fields and rows outside this read never reach callers.
      const ids = input.ids && new Set(input.ids);
      const rows = normalizeRefs(result.rows.filter(r => r?.tool === input.tool &&
        r.directory === input.directory && (!ids || ids.has(r.nativeId))));
      const hints = input.tool === "grok" && Array.isArray(result.pasteOnly) ? new Set(result.pasteOnly) : null;
      const pasteOnly = hints ? rows.filter(row => hints.has(row.nativeId)).map(row => row.nativeId) : [];
      return { rows, ...(pasteOnly.length && { pasteOnly }),
        more: result.more === true, ...(result.warning === "permission" ? { warning: "permission" } : {}) };
    } catch (error) {
      if (signal?.aborted) throw conflict(t("连接未生效，请重新预览"));
      throw sourceError(error);
    }
  }

  function sourceUpdates(key, rows) {
    const byId = new Map(rows.filter(row => row.tool === key.tool && row.directory === key.directory).map((row) => [sourceKey(row), row]));
    const updates = new Map();
    for (const task of getState().tasks) {
      if (task.archived || !withinScope(task, key.scope)) continue;
      for (const ref of task.externalRefs || []) {
        let next = byId.get(sourceKey(ref));
        if (ref.directory !== key.directory || !next || next.at < ref.at) continue;
        // A temporary loss of the index label is not a rename. Keep the last
        // known text (including a genuine ID-shaped name) and take newer activity.
        if (next.titleFallback === true && ref.titleFallback !== true) {
          next = { ...ref, at: next.at };
        }
        if (ref.title === next.title && ref.titleFallback === next.titleFallback && ref.at === next.at) continue;
        if (!updates.has(task.id)) updates.set(task.id, new Map());
        updates.get(task.id).set(sourceKey(ref), next);
      }
    }
    return updates;
  }

  function applySourceUpdates(updates) {
    for (const task of getState().tasks) {
      const changes = updates.get(task.id);
      if (!changes) continue;
      const lockedTitle = Array.isArray(task.lockedFields) && task.lockedFields.includes("title");
      for (const ref of task.externalRefs) {
        const next = changes.get(sourceKey(ref));
        if (!next) continue;
        const rename = !lockedTitle && !next.titleFallback && next.title && next.title !== ref.title && ownsSourcePlaceholder(task, ref);
        ref.title = next.title;
        if (next.titleFallback !== undefined) ref.titleFallback = next.titleFallback;
        else delete ref.titleFallback;
        ref.at = next.at;
        task.lastActivityAt = Math.max(task.lastActivityAt || 0, next.at);
        if (rename) task.title = clipText(next.title, TEXT_LIMITS.title);
        if (!next.titleFallback && task.sourceTitleKey === sourceKey(ref)) delete task.sourceTitleKey;
      }
      touchTask(task);
    }
  }

  // Take one registry snapshot per decision, even with 100 connections. A new
  // check after I/O gets a fresh snapshot, including exclusions and ownership.
  function scopeLookup() {
    const state = getState(), excluded = new Set(state.settings?.excludeWorkspaces || []);
    const projects = new Map(state.projects.map(p => ["project:" + p.id, p]));
    let workspaces;
    return (key, reserveUnknown = false) => {
      if (key.scope.startsWith("project:")) {
        const project = projects.get(key.scope);
        return Boolean(project && !project.archived && !excluded.has(project.workspaceId));
      }
      const id = key.scope.slice(3);
      if (excluded.has(id)) return false;
      if (boardWorkspaces && workspaces === undefined) {
        const snapshot = boardWorkspaces();
        workspaces = snapshot && new Map(snapshot.map(w => [w.id, w]));
      }
      // An unavailable registry cannot let a second grant silently win a
      // contested intake directory. Reserve it without authorizing a read.
      if (workspaces === null) return reserveUnknown;
      const ws = workspaces ? workspaces.get(id) : workspaceFromPayload?.({ workspaceId: id });
      return ws?.included !== false && validDirectory(ws?.path) && path.resolve(ws.path) === key.directory;
    };
  }
  const activeScope = key => scopeLookup()(key);

  // Different connections may name the same index directory. Intake is
  // board-wide by native identity; never resolve two destinations by array order.
  const importTarget = key => JSON.stringify([key.tool, key.directory]);
  function conflictingTargets(active = scopeLookup()) {
    const seen = new Set(), conflicts = new Set();
    for (const c of getState().localSources) if (importStart(c) && !c.paused && active(c, true)) {
      const id = importTarget(c);
      if (seen.has(id)) conflicts.add(id);
      seen.add(id);
    }
    return conflicts;
  }
  const importConflict = key => conflictingTargets().has(importTarget(key));

  const nextRefreshAt = key => refreshStatus.get(connectionId(key))?.next || 0;
  const dueForAutoRefresh = (c, now = Date.now()) =>
    (c?.autoRefresh === true || importStart(c)) && !c.paused && nextRefreshAt(c) <= now;
  const readPlan = key => ({ key, binding: epoch(bindingEpoch, key), refresh: epoch(refreshEpoch, key),
    intake: epoch(importEpoch, key), grant: importStart(key), linked: key.autoRefresh === true });

  function excludedForIntake(key) {
    const state = getState();
    const ids = new Set((state.externalImportExclusions || []).filter(k => k.startsWith(key.tool + ":")).map(k => k.slice(key.tool.length + 1)));
    for (const task of state.tasks) {
      for (const ref of task.externalRefs || []) if (ref.tool === key.tool) ids.add(ref.nativeId);
    }
    // Also protect a pre-intake deletion still retained for undo. Older states
    // did not have a durable external-intake suppression record.
    for (const item of state.recovery || []) if (item.kind === "delete") {
      for (const ref of item.task?.externalRefs || []) if (ref.tool === key.tool) ids.add(ref.nativeId);
    }
    for (const c of state.localSources) if (c.tool === key.tool && c.directory === key.directory) {
      for (const id of c.ignored || []) ids.add(id);
    }
    return ids;
  }

  function externalTask(key, ref, fromSource = false, reviewedTitle) {
    const project = getState().projects.find(p => "project:" + p.id === key.scope);
    const bound = project?.workspaceId && workspaceFromPayload({ workspaceId: project.workspaceId });
    const workspaceId = key.scope.startsWith("ws:") ? key.scope.slice(3) :
      bound?.included !== false && validDirectory(bound?.path) && path.resolve(bound.path) === ref.directory ? bound.id : null;
    // Explicit manual actions keep their normal default project. A standing
    // workspace grant does not grant automatic intake to a later bound project.
    const projectId = key.scope.startsWith("project:") ? key.scope.slice(8) :
      fromSource ? null : defaultProjectForWorkspace(workspaceId)?.id;
    const task = createTask({ title: reviewedTitle || ref.title, workspaceId, projectId }, { fromSource });
    // Several tools may use the same native ID. Removing the first reference
    // must not give an auxiliary session authority to rename this card.
    if (!reviewedTitle && ref.titleFallback === true) task.sourceTitleKey = sourceKey(ref);
    task.lastActivityAt = ref.at;
    return task;
  }

  // The scan and the timer share the same lane. Explicit scans may refresh
  // existing refs, but only an exact, still-current intake grant can add cards.
  async function refreshConnection(plan, { generation, signal, automatic, remaining }) {
    const { key } = plan, id = connectionId(key);
    const job = pendingAutoSource = { key, automatic, cancelled: false, abort: new AbortController() };
    const readSignal = signal ? AbortSignal.any([signal, job.abort.signal]) : job.abort.signal;
    const current = () => getState().localSources.find(c => sameConnection(c, key));
    const hasGrant = () => plan.grant && epoch(importEpoch, key) === plan.intake &&
      importStart(current()) === plan.grant && !importConflict(key);
    const mayImport = () => remaining > 0 && hasGrant();
    const mayRefresh = () => !automatic || (plan.linked && current()?.autoRefresh === true && epoch(refreshEpoch, key) === plan.refresh);
    const halt = () => {
      const c = current();
      if (automatic && !dueForAutoRefresh(c)) return { status: "skipped", updated: [] };
      if (isStopped() || isStateWriteBlocked() || signal?.aborted) return { status: "deferred", reason: "unavailable", updated: [] };
      if (job.cancelled || generation !== sourceGeneration || epoch(bindingEpoch, key) !== plan.binding || !c || c.paused || !activeScope(c))
        return { status: "deferred", reason: "changed", updated: [] };
      return null;
    };
    const fail = (error, updated = []) => {
      const reason = sourceReadReasons.get(error);
      refreshStatus.set(id, { at: refreshStatus.get(id)?.at, error: reason ? error.message : t("任务更新未应用"),
        next: Date.now() + 900000 });
      return { status: "failed", reason: reason || "update-failed", updated };
    };
    try {
      let halted = halt();
      if (halted) return halted;
      localScope(key);
      const ids = new Set();
      if (mayRefresh()) for (const task of getState().tasks) {
        if (task.archived || !withinScope(task, key.scope)) continue;
        for (const ref of task.externalRefs || []) if (ref.tool === key.tool && ref.directory === key.directory) ids.add(ref.nativeId);
      }
      const linked = ids.size ? await readSource({ tool: key.tool, directory: key.directory,
        ids: [...ids], ...(FILE_INDEX_TOOLS.includes(key.tool) ? {partialLinked:true} : {}) }, readSignal) : { rows:[] };
      halted = halt();
      if (halted) return halted;
      let candidates = [], intakeError, moreIntake = false;
      if (mayImport()) {
        const owned = [...excludedForIntake(key)];
        try {
          const result = await readSource({ tool: key.tool, directory: key.directory, importSince: plan.grant, page: { filter: "new", owned } }, readSignal);
          moreIntake = result.more === true;
          const now = Date.now(), floor = Math.max(plan.grant, now - intakeWindow);
          candidates = normalizeRefs(result.rows).filter(r => r.tool === key.tool && r.directory === key.directory &&
            r.at >= floor && r.at <= now).slice(0, SOURCE_LIMIT);
        } catch (e) { intakeError = e; }
      }
      halted = halt();
      if (halted) return halted;
      localScope(key);
      const updates = mayRefresh() ? sourceUpdates(key, linked.rows.filter(r => ids.has(r.nativeId))) : new Map();
      // Re-evaluate consent, ownership, ignored/deleted IDs and directory on
      // the post-I/O board; no await separates these checks and the transaction.
      const granted = hasGrant();
      const excluded = granted && candidates.length ? excludedForIntake(key) : null;
      candidates = excluded ? candidates.filter(r => !excluded.has(r.nativeId)) : [];
      // Hitting exactly ten is fine. Report a deferral only if the cap hid
      // known candidates, or prevented this still-authorized read altogether.
      const limited = granted && (remaining === 0 || candidates.length > remaining ||
        (moreIntake && candidates.length === remaining));
      candidates = candidates.slice(0, remaining);
      const created = [];
      if (updates.size || candidates.length) commitState(() => {
        applySourceUpdates(updates);
        for (const ref of candidates) {
          const task = externalTask(key, ref, true);
          task.externalRefs = [ref];
          created.push(task.id);
        }
      }, "task");
      const failure = (intakeError && mayImport() ? intakeError : null) ||
        (mayRefresh() && linked.warning === "permission" ? sourceError(new Error("entry-permission")) : null);
      if (failure) return { ...fail(failure, [...updates.keys()]), created };
      // Do not claim to have serviced intake deferred by the shared cap or a
      // changed grant. The timer or next board scan can pick it up immediately.
      if (!importStart(current()) || importConflict(key) || (remaining && importStart(current()) === plan.grant && epoch(importEpoch, key) === plan.intake))
        refreshStatus.set(id, { at: Date.now(), next: Date.now() + 300000 });
      else refreshStatus.delete(id);
      return { ...(limited ? { status: "deferred", reason: "intake-limit" } : { status: "complete" }),
        updated: [...updates.keys()], created };
    } catch (error) {
      return halt() || fail(error);
    } finally { pendingAutoSource = null; }
  }

  async function refreshConnectedForScan(workspaceId = null, signal, { automatic = false } = {}) {
    matchCache.clear();
    const state = getState();
    const projects = new Set(state.projects.filter((p) => !p.archived && (!workspaceId || p.workspaceId === workspaceId))
      .map((p) => "project:" + p.id));
    const now = Date.now();
    const active = scopeLookup();
    const targets = state.localSources.filter((c) => (automatic ? dueForAutoRefresh(c, now) : !c.paused) &&
      (c.scope.startsWith("project:") ? projects.has(c.scope) : !workspaceId || c.scope === "ws:" + workspaceId) && active(c));
    if (!targets.length) return { updated: [], issues: [] };
    for (const key of targets) invalidateActivity(key);
    const unavailable = isStopped() || isStateWriteBlocked() || signal?.aborted;
    if (unavailable || backgroundBusy || pendingManualSource) {
      const reason = unavailable ? "unavailable" : "busy";
      return { updated: [], issues: normalizeSourceScanIssues(targets.map(({ tool }) => ({ tool, status: "deferred", reason }))) };
    }
    const generation = sourceGeneration;
    const updated = new Set(), created = new Set(), issues = [];
    // Capture every grant before any I/O, not when a queued operation starts.
    const plans = (targets.some(c => importStart(c)) ? targets.sort((a, b) => nextRefreshAt(a) - nextRefreshAt(b)) : targets).map(readPlan);
    backgroundBusy = true;
    try {
      for (const plan of plans) {
        const result = await refreshConnection(plan, { generation, signal, automatic, remaining: intakeLimit - created.size });
        for (const id of result.updated) updated.add(id);
        for (const id of result.created || []) created.add(id);
        if (result.status === "failed" || result.status === "deferred") {
          issues.push({ tool: plan.key.tool, status: result.status, reason: result.reason });
        }
      }
    } finally { backgroundBusy = false; }
    return { updated: [...updated], ...(created.size ? { created: [...created] } : {}), issues: normalizeSourceScanIssues(issues) };
  }

  async function refreshNextSource() {
    if (backgroundBusy || pendingManualSource || isStopped() || isStateWriteBlocked()) return;
    const now = Date.now();
    const active = scopeLookup();
    const eligible = getState().localSources.filter((c) => dueForAutoRefresh(c, now) && active(c));
    const key = eligible.sort((a, b) => nextRefreshAt(a) - nextRefreshAt(b))[0];
    if (!key) return;
    backgroundBusy = true;
    try { await refreshConnection(readPlan(key), { generation: sourceGeneration, automatic: true, remaining: intakeLimit }); }
    finally { backgroundBusy = false; }
  }

  function verifyProjectDirectory(scope, directory) {
    const projectDirectory = validateSourceDirectory(scope, directory);
    if (scope.startsWith("project:")) {
      const state = getState();
      const project = state.projects.find((item) => "project:" + item.id === scope);
      const workspace = project.workspaceId && workspaceFromPayload({ workspaceId: project.workspaceId });
      const bound = workspace?.included !== false && validDirectory(workspace?.path) && path.resolve(workspace.path) === projectDirectory;
      if (!bound && !state.localSources.some((c) => c.scope === scope && c.directory === projectDirectory)) {
        throw badRequest(t("目录与工作区不匹配"));
      }
    }
    return projectDirectory;
  }

  async function suggestSources(scope, directory, job) {
    const allowed = job.includeMiniMax ? [...SUGGESTED_TOOLS, "minimax"] : SUGGESTED_TOOLS;
    const candidates = allowed.filter((tool) => !getState().localSources.some((c) => sameConnection(c, { scope, tool, directory })));
    const results = await Promise.all(candidates.map(async (tool) => {
      try {
        const result = await localPreview({ tool, directory, matchOnly: true }, { signal: job.abort.signal });
        return { tool, matched: result.matched === true };
      } catch (error) {
        return { tool, error: error.message === "missing" ? null : sourceError(error).message };
      }
    }));
    if (isStopped() || job.abort.signal.aborted) throw conflict(t("项目已变化，请重新选择目标"));
    verifyProjectDirectory(scope, directory);
    const tools = results.filter((r) => r.matched).map((r) => r.tool);
    const errors = results.filter((r) => r.error);
    const token = randomUUID();
    const record = { scope, directory, tools, errors, token, expires: Date.now() + 300000,
      ...(job.includeMiniMax && { includeMiniMax: true }) };
    if (suggestions.size >= 64) suggestions.delete(suggestions.keys().next().value);
    suggestions.set(token, record);
    return record;
  }

  async function matchDirectories(directories, refresh = false) {
    const key = JSON.stringify(directories);
    if (refresh) matchCache.delete(key);
    const cached = matchCache.get(key);
    if (cached?.expires > Date.now()) return cached.results;
    if (pendingMatches.has(key)) return pendingMatches.get(key).promise;
    if (pendingMatches.size >= 2) throw conflict(t("正在读取本地会话，请稍后重试"));
    const generation = sourceGeneration;
    return trackedRead(pendingMatches, key, {}, async job => {
      const results = await Promise.all(SUGGESTED_TOOLS.map(async (tool) => {
        try {
          const result = await localPreview({ tool, matchDirectories: directories }, { signal: job.abort.signal });
          return { tool, directories: new Set(result.directories), error: discoveryWarning(result) };
        } catch (error) {
          return { tool, error: error.message === "missing" ? null : sourceError(error).message };
        }
      }));
      if (generation !== sourceGeneration || isStopped()) throw conflict(t("项目已变化，请重新选择目标"));
      if (matchCache.size >= 16) matchCache.delete(matchCache.keys().next().value);
      matchCache.set(key, { results, expires: Date.now() + 300000 });
      return results;
    });
  }

  function requestedTools(payload) {
    const tools = payload.tools === undefined ? [payload.tool] : payload.tools;
    if (!Array.isArray(tools) || !tools.length || tools.length > LOCAL_TOOLS.length ||
        !tools.every((tool) => LOCAL_TOOLS.includes(tool))) throw badRequest(t("请选择工具并填写绝对目录"));
    return [...new Set(tools)];
  }

  function storeSourcePreview(key, rows, activity = false) {
    const token = randomUUID();
    const now = Date.now();
    const pool = activity ? activityTokens : previews;
    for (const [id, entry] of pool) if (entry.expires <= now) pool.delete(id);
    if (pool.size >= 64) pool.delete(pool.keys().next().value);
    pool.set(token, { ...key, expires: now + 10 * 60000, rows, activity });
    return token;
  }

  function invalidateActivity(key) {
    const id = connectionId(key);
    activityIndex.delete(id);
    retireRead(activityJobs, id);
  }

  function recentSourceActivity(key, force) {
    const id = connectionId(key);
    // Simultaneous explicit refreshes join one fresh read rather than
    // repeatedly aborting each other's workers across open board windows.
    if (force && !activityJobs.get(id)?.forced) invalidateActivity(key);
    const cached = activityIndex.get(id);
    if (cached?.until > Date.now()) return cached.result;
    if (activityJobs.has(id)) return activityJobs.get(id).promise;
    if (activityJobs.size >= 10) return { error: t("正在读取本地会话，请稍后重试") };
    const generation = sourceGeneration;
    const { ignored } = getConnection(key);
    const input = ignored.length ? { ...key, page: { filter: "all", offset: 0, ignored } } : key;
    return trackedRead(activityJobs, id, { forced: force }, async job => {
      const current = () => !job.abort.signal.aborted && !isStopped() && generation === sourceGeneration;
      let result;
      try {
        const { rows, more } = await readSource(input, job.abort.signal);
        result = { rows, more };
      } catch (error) {
        return current() ? { error: error.message } : { cancelled: true };
      }
      if (!current()) return { cancelled: true };
      try { localScope(key); } catch { return { cancelled: true }; }
      if (!activityIndex.has(id) && activityIndex.size >= 100) activityIndex.delete(activityIndex.keys().next().value);
      activityIndex.set(id, { result, until: Date.now() + 60000 });
      return result;
    });
  }

  const commands = {
    async "source.activity"({ scope, refresh, joinableOnly }) {
      if (typeof scope !== "string") throw badRequest(t("请选择可用项目"));
      if (scope.startsWith("project:") && scope.length > 8) projectAssignment(scope.slice(8));
      else if (!scope.startsWith("ws:") || scope.length <= 3 || !boardWorkspaces()?.some((w) => w.id === scope.slice(3) && w.included !== false)) {
        throw badRequest(t("请选择可用项目"));
      }
      const connections = getState().localSources.filter((c) => c.scope === scope && !c.paused);
      const generation = sourceGeneration;
      const keys = connections.slice(0, 10).map(({ tool, directory }) => ({ scope, tool, directory }));
      const results = await Promise.all(keys.map(async (key) => {
        const binding = epoch(bindingEpoch, key);
        try { return { key, binding, result: await recentSourceActivity(localScope(key), refresh === true) }; }
        catch (error) { return { key, binding, result: { error: error.message } }; }
      }));
      if (isStopped() || generation !== sourceGeneration) throw conflict(t("项目已变化，请重新选择目标"));

      const rows = new Map();
      const errors = [];
      let read = 0;
      let truncated = connections.length > keys.length;
      for (const { key, binding, result } of results) {
        const current = getState().localSources.find((c) => sameConnection(c, key));
        // A fast source can finish before its peer. Recheck ownership again
        // at delivery, before issuing any reusable action token for its rows.
        if (!current || current.paused || result.cancelled || binding !== epoch(bindingEpoch, key)) continue;
        if (result.rows && activityIndex.get(connectionId(key))?.result !== result) continue;
        if (result.error) { errors.push({ tool: key.tool, directory: key.directory, error: result.error }); continue; }
        try { localScope(current); } catch { invalidateActivity(current); continue; }
        read++;
        const ignored = new Set(current.ignored);
        for (const row of result.rows) {
          if (ignored.has(row.nativeId)) continue;
          const id = sourceKey(row);
          if (!rows.has(id) || rows.get(id).row.at < row.at) rows.set(id, { key, row });
        }
        truncated ||= result.more;
      }
      // The overview is for sessions not already on any board. Filter before
      // its six-row cutoff, using current ownership (including archived tasks).
      // The ordinary activity API keeps its original linked + unlinked feed.
      if (joinableOnly === true) {
        for (const task of getState().tasks) for (const ref of task.externalRefs || []) rows.delete(sourceKey(ref));
      }
      const ordered = [...rows.values()].sort((a, b) => b.row.at - a.row.at || sourceKey(a.row).localeCompare(sourceKey(b.row)));
      const visible = ordered.slice(0, 6);
      const tokens = new Map();
      for (const key of new Set(visible.map((entry) => entry.key))) {
        tokens.set(key, storeSourcePreview(key, visible.filter((r) => r.key === key).map((r) => r.row), true));
      }
      return {
        ...(joinableOnly === true ? { joinableOnly: true } : {}),
        rows: visible.map(({ key, row }) => ({ ...row, token: tokens.get(key) })),
        more: truncated || ordered.length > visible.length,
        coverage: { read, total: getState().localSources.filter((c) => c.scope === scope && !c.paused).length },
        errors,
      };
    },

    async "source.matches"({ targets, refresh }) {
      if (!Array.isArray(targets) || !targets.length || targets.length > SOURCE_LIMIT) {
        throw badRequest(t("请选择可用项目"));
      }
      const entries = targets.map((item) => ({
        scope: item?.scope,
        directory: verifyProjectDirectory(item?.scope, item?.directory),
      }));
      const generation = sourceGeneration;
      const results = await matchDirectories([...new Set(entries.map((item) => item.directory))].sort(), refresh === true);
      if (generation !== sourceGeneration || isStopped()) throw conflict(t("项目已变化，请重新选择目标"));
      const matches = [];
      for (const { scope, directory } of entries) {
        verifyProjectDirectory(scope, directory);
        const tools = results.filter((r) => r.directories?.has(directory) &&
          !getState().localSources.some((c) => sameConnection(c, { scope, directory, tool: r.tool }))).map((r) => r.tool);
        if (tools.length) matches.push({ scope, directory, tools });
      }
      return { matches, errors: results.filter(r => r.error).map(({tool, error}) => ({tool, error})) };
    },

    async "source.suggest"(payload) {
      const scope = payload.scope;
      const directory = verifyProjectDirectory(scope, payload.directory);
      // The MiniMax index cannot prove the current account. Only an explicit
      // lookup may consult it. Never share its token or in-flight read with
      // automatic suggestions for the same directory.
      if (payload.includeMiniMax !== undefined && typeof payload.includeMiniMax !== "boolean") throw badRequest(t("请选择有效操作"));
      const includeMiniMax = payload.includeMiniMax === true;
      const key = JSON.stringify([scope, directory, includeMiniMax]);
      const cached = [...suggestions.values()].findLast((r) => r.scope === scope && r.directory === directory &&
        !!r.includeMiniMax === includeMiniMax && r.expires > Date.now());
      if (cached && !payload.refresh) {
        const available = cached.tools.filter((tool) => !getState().localSources.some((c) => sameConnection(c, { scope, directory, tool })));
        return { ...cached, tools: available };
      }
      if (pendingSuggestions.has(key)) return pendingSuggestions.get(key).promise;
      if (pendingSuggestions.size >= 2) throw conflict(t("正在读取本地会话，请稍后重试"));
      return trackedRead(pendingSuggestions, key, { scope, directory, includeMiniMax }, job => suggestSources(scope, directory, job));
    },

    "source.connectSuggested"(payload) {
      const state = getState();
      const record = suggestions.get(payload.token);
      if (!record || record.expires <= Date.now()) throw conflict(t("预览已过期，请刷新来源"));
      const { scope, directory } = record;
      verifyProjectDirectory(scope, directory);
      if (!Array.isArray(payload.tools) || !payload.tools.length || payload.tools.length > LOCAL_TOOLS.length ||
          !payload.tools.every((tool) => record.tools.includes(tool))) throw badRequest(t("请选择有效操作"));
      const selected = [...new Set(payload.tools)].map((tool) => ({ scope, tool, directory }));
      const added = selected.filter((key) => !state.localSources.some((c) => sameConnection(c, key)));
      if (state.localSources.length + added.length > 100) throw badRequest(t("本地来源连接已达上限"));
      const enableAuto = payload.autoRefresh === true;
      for (const key of added) state.localSources.push({ ...key, ignored: [], ...(enableAuto ? { autoRefresh: true } : {}), ...importGrant(payload.autoImport) });
      return { scope, directory, tools: selected.map((c) => c.tool) };
    },

    async "source.directories"(payload) {
      const tools = requestedTools(payload);
      const { offset = 0, query = "" } = payload;
      if (payload.tools && (!Number.isSafeInteger(offset) || offset < 0 || offset > 1_000_000 ||
          offset % SOURCE_LIMIT || typeof query !== "string" || query.length > 160)) throw badRequest(t("本地会话筛选无效"));
      // This explicit chooser may list directories beyond the board; unlike
      // a preview it belongs to no connection, but still belongs to this service.
      const job = startManualRead([]);
      try {
        if (!payload.tools) {
          const { warning, ...result } = await readSource({ tool: tools[0], discover: true }, job.abort.signal);
          if (isStopped() || job.cancelled) throw conflict(t("项目已变化，请重新选择目标"));
          const error = discoveryWarning({warning});
          return { ...result, ...(error ? { errors:[{tool:tools[0], error}] } : {}) };
        }
        const merged = directoryCatalog(tools, { filter: "all", query: query.trim() }, item => {
          const directory = indexDirectory(item?.directory);
          if (directory && Number.isSafeInteger(item.at)) return { directory, at: item.at };
        });
        const issues = new Map();
        let partial = false;
        await Promise.all(tools.map(tool => merged.collect(tool, async page => {
          if (isStopped() || job.cancelled) return;
          let result;
          try { result = await readSource({ tool, discover: true, page }, job.abort.signal); }
          catch (error) { issues.set(tool, error.message); return; }
          const warning = discoveryWarning(result);
          if (warning) issues.set(tool, warning);
          // Older adapters can signal truncation without a full page to
          // advance from. Keep their hint without requesting it repeatedly.
          if (result.more && result.directories.length < SOURCE_LIMIT) {
            partial = true;
            return { ...result, more: false };
          }
          return result;
        })));
        if (isStopped() || job.cancelled) throw conflict(t("项目已变化，请重新选择目标"));
        const rows = merged.sorted();
        const errors = tools.filter(tool => issues.has(tool)).map(tool => ({ tool, error: issues.get(tool) }));
        return { directories: rows.slice(offset, offset + SOURCE_LIMIT), more: partial || rows.length > offset + SOURCE_LIMIT, errors };
      } finally { finishManualRead(job); }
    },

    async "source.preview"(payload) {
      const tools = requestedTools(payload);
      payload = { ...payload, tool: tools[0] };
      const importing = payload.scope === "new";
      let key;
      if (importing) {
        if (!validDirectory(payload.directory) ||
            typeof payload.requestId !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(payload.requestId) ||
            typeof payload.name !== "string" || !payload.name.trim() || payload.name.trim().length > PROJECT_NAME_LIMIT) {
          throw badRequest(t("请填写有效的项目名称和绝对目录"));
        }
        key = { scope: "project:p_" + payload.requestId.toLowerCase(), tool: payload.tool, directory: path.resolve(payload.directory) };
      } else key = localScope(payload);
      const keys = tools.map((tool) => ({ ...key, tool }));
      if (payload.existingOnly === true) keys.forEach(getConnection);
      const generation = sourceGeneration;
      const job = startManualRead(keys);
      const startedBinding = epoch(bindingEpoch, key);
      try {
        const ignoredFor = () => getState().localSources.find((item) => sameConnection(item, key))?.ignored || [];
        const ignored = ignoredFor();
        const firstPage = ignored.length ? { ...key, page: { filter: "all", ignored } } : key;
        const reads = await Promise.allSettled(keys.map((item, index) =>
          readSource(index === 0 ? firstPage : { ...item, matchOnly: true }, job.abort.signal)));
        for (const [index, read] of reads.entries()) {
          if (read.status === "rejected") {
            if (keys.length > 1) read.reason.message = keys[index].tool + " · " + read.reason.message;
            throw read.reason;
          }
        }
        const result = reads[0].value;
        if (isStopped() || job.cancelled || generation !== sourceGeneration) throw conflict(t("连接未生效，请重新预览"));
        if (JSON.stringify(ignored) !== JSON.stringify(ignoredFor())) throw conflict(t("会话列表已变化，请重新查看此页"));
        const state = getState();
        const added = keys.filter((item) => !state.localSources.some((c) => sameConnection(c, item)));
        const project = importing && state.projects.find((p) => key.scope === "project:" + p.id);
        if (!importing || project) localScope(key);
        if (project && added.length) throw conflict(t("项目已变化，请重新选择目标"));
        if (state.localSources.length + added.length > 100) throw badRequest(t("本地来源连接已达上限"));
        // A paused connection can be browsed explicitly, without updating cards.
        // A pause/resume during the read cannot lend the new binding to the old result.
        const current = state.localSources.find(c => sameConnection(c, key));
        const updates = !current?.paused && startedBinding === epoch(bindingEpoch, key)
          ? sourceUpdates(key, result.rows) : new Map();
        const enableAuto = payload.autoRefresh === true;
        if (added.length || updates.size) commitState(() => {
          const currentState = getState();
          if (importing && !project) {
            currentState.projects.push(updateProject({
              id: key.scope.slice(8), name: "", notes: "", dueDate: null,
              workspaceId: null, archived: false,
            }, { name: payload.name.trim() }));
          }
          for (const item of added) currentState.localSources.push({ ...item, ignored: [], ...(enableAuto ? { autoRefresh: true } : {}), ...importGrant(payload.autoImport) });
          applySourceUpdates(updates);
        }, updates.size ? "task" : "settings");
        // Browsing one recent page (or simply matching a sibling tool) does
        // not service all linked IDs, clear errors, or reset the sync clock.
        if (updates.size && pendingAutoSource && sameConnection(pendingAutoSource.key, key)) cancelSourceJob(pendingAutoSource);
        for (const item of keys) invalidateActivity(item);
        const token = storeSourcePreview(key, result.rows);
        return { ...result, tools, scope: key.scope, directory: key.directory, token };
      } finally { finishManualRead(job); }
    },

    async "source.list"(payload) {
      const key = localScope(payload);
      const { ignored } = getConnection(key);
      const { filter = "all", allTime = false, offset = 0, query = "" } = payload;
      if (!["all", "new", "linked", "ignored"].includes(filter) || typeof allTime !== "boolean" ||
          !Number.isSafeInteger(offset) || offset < 0 || offset > 10_000 || offset % SOURCE_LIMIT !== 0 || typeof query !== "string" || query.length > 160) {
        throw badRequest(t("本地会话筛选无效"));
      }
      const ownedIds = () => filter === "linked" || filter === "new"
        ? [...new Set(getState().tasks.flatMap((task) => (task.externalRefs || []).filter((ref) => ref.tool === key.tool).map((ref) => ref.nativeId)))].sort()
        : [];
      const generation = sourceGeneration;
      const job = startManualRead([key]);
      try {
        const owned = ownedIds();
        let result;
        if (filter === "ignored") {
          // Restoring an ignored ID only needs the saved list. Distinguish an unreadable
          // index from a successful lookup that no longer contains that ID.
          let warning = "";
          const found = ignored.length ? await readSource({ ...key, ids: ignored }, job.abort.signal).catch((error) => {
            warning = error.message; // already normalized by readSource
            return { rows: [] };
          }) : { rows: [] };
          const byId = new Map(found.rows.map((row) => [row.nativeId, row]));
          const term = query.trim().toLowerCase();
          const rows = ignored.slice().reverse().map((nativeId) => byId.get(nativeId) || { nativeId });
          const matching = rows.filter((row) => `${row.title || ""} ${row.nativeId}`.toLowerCase().includes(term));
          result = { rows: matching.slice(offset, offset + SOURCE_LIMIT), more: matching.length > offset + SOURCE_LIMIT,
            ...(warning ? { indexWarning: warning } : {}) };
        } else {
          result = await readSource({ ...key, page: { allTime, offset, query: query.trim(), filter, owned, ignored } }, job.abort.signal);
        }
        if (isStopped() || job.cancelled || generation !== sourceGeneration) throw conflict(t("连接未生效，请重新预览"));
        // DSH can switch a workspace's default environment outside our
        // command queue. Recheck the live scope before returning any titles
        // (including ignored rows) or issuing a reusable preview token.
        localScope(key);
        if (JSON.stringify(ignored) !== JSON.stringify(getConnection(key).ignored) ||
            JSON.stringify(owned) !== JSON.stringify(ownedIds())) {
          throw conflict(t("会话列表已变化，请重新查看此页"));
        }
        return { ...result, offset, filter, token: filter === "ignored" ? null : storeSourcePreview(key, result.rows) };
      } finally { finishManualRead(job); }
    },

    "source.restoreIgnored"(payload) {
      const connection = getConnection(localScope(payload));
      connection.ignored = connection.ignored.filter((id) => id !== payload.nativeId);
      invalidateActivity(connection);
      return { ignored: false };
    },

    "source.pause"(payload) {
      if (typeof payload.paused !== "boolean") throw badRequest(t("请选择有效操作"));
      const key = settingKey(payload, !payload.paused);
      const connection = getConnection(key);
      if (payload.paused) connection.paused = true;
      else delete connection.paused;
      return { paused: connection.paused === true, _key: key };
    },

    "source.autoRefresh"(payload) {
      if (typeof payload.enabled !== "boolean") throw badRequest(t("请选择有效操作"));
      const key = settingKey(payload, payload.enabled);
      const connection = getConnection(key);
      if (payload.enabled) connection.autoRefresh = true;
      else delete connection.autoRefresh;
      return { enabled: connection.autoRefresh === true, _key: key };
    },

    "source.autoImport"(payload) {
      if (typeof payload.enabled !== "boolean") throw badRequest(t("请选择有效操作"));
      const key = settingKey(payload, payload.enabled);
      const connection = getConnection(key);
      const wasEnabled = Boolean(importStart(connection));
      if (payload.enabled && !wasEnabled) Object.assign(connection, importGrant(true));
      if (!payload.enabled) { delete connection.autoImport; delete connection.autoImportSince; }
      return { enabled: Boolean(importStart(connection)), _key: { ...key, changed: wasEnabled !== payload.enabled } };
    },

    "source.disconnect"(payload) {
      const connection = getConnection(settingKey(payload, false));
      if (Object.hasOwn(payload, "expectedIgnored")) {
        const seen = payload.expectedIgnored, current = connection.ignored;
        if (!Array.isArray(seen) || seen.length > 500 || !seen.every(validSourceId)) {
          throw badRequest(t("忽略记录无效，请重新核对。"));
        }
        if (seen.length !== current.length || seen.some((id, index) => id !== current[index])) {
          throw Object.assign(new Error(t("此连接的忽略记录已变化，尚未断开。请重新核对。")), { code: "revision-conflict" });
        }
      }
      const state = getState();
      state.localSources = state.localSources.filter((c) => c !== connection);
      return { disconnected: true, _key: { scope: connection.scope, tool: connection.tool, directory: connection.directory } };
    },

    "source.apply"(payload, reviewedTitle) {
      const state = getState();
      const preview = previews.get(payload.token) || activityTokens.get(payload.token);
      if (!preview || preview.expires < Date.now()) throw conflict(t("预览已过期，请刷新来源"));
      localScope(preview);
      const connection = getConnection(preview);
      const ref = preview.rows.find((row) => row.nativeId === payload.nativeId);
      if (!ref) throw badRequest(t("请选择预览中的会话"));
      const linked = state.tasks.find((task) => task.externalRefs?.some((r) => sourceKey(r) === sourceKey(ref)));
      if (payload.action === "ignore" || payload.action === "unignore") {
        if (linked && payload.action === "ignore") throw conflict(t("该会话已关联任务，请刷新来源"));
        if (payload.action === "ignore" && !connection.ignored.includes(ref.nativeId) && connection.ignored.length >= SOURCE_IGNORE_LIMIT) {
          throw badRequest(t("每个来源最多可忽略 500 个会话。请先核对忽略名单。"));
        }
        connection.ignored = connection.ignored.filter((id) => id !== ref.nativeId);
        if (payload.action === "ignore") connection.ignored.push(ref.nativeId);
        invalidateActivity(connection);
        return { ignored: payload.action === "ignore", _key: localScope(preview) };
      }
      if (!["create", "link"].includes(payload.action)) throw badRequest(t("请选择有效操作"));
      if ((preview.activity && connection.paused) || connection.ignored.includes(ref.nativeId)) {
        throw conflict(t("来源已变化，请刷新来源"));
      }
      if (linked) {
        if (linked.archived) throw conflict(t("该会话已关联归档任务「{0}」，请先恢复或解除关联", [linked.title]));
        if ((payload.action === "create" || payload.id === linked.id) && withinScope(linked, preview.scope)) return linked;
        throw conflict(t("该会话已关联其他任务"));
      }
      let task;
      if (payload.action === "link") {
        task = requireTask(payload);
        checkRevision(task, payload.expectedUpdatedAt);
        if (task.archived || !withinScope(task, preview.scope)) throw badRequest(t("请选择当前项目的活动任务"));
      } else {
        task = externalTask(preview, ref, false, reviewedTitle);
      }
      if (payload.action === "link" && !task.externalRefs?.length && !task.localFiles?.length) task.hasDshSource = true;
      if ((task.externalRefs?.length || 0) >= REF_LIMIT) throw badRequest(t("此任务的本地会话已达上限"));
      task.externalRefs = [...(task.externalRefs || []), ref];
      if (task.origin === "auto") task.origin = "auto+edited";
      task.lastActivityAt = Math.max(task.lastActivityAt || 0, ref.at);
      connection.ignored = connection.ignored.filter((id) => id !== ref.nativeId);
      touchTask(task);
      return task;
    },

    "source.attachFile"(payload) {
      const task = requireTask(payload);
      const ref = task.externalRefs?.find((r) => r.nativeId === payload.nativeId && r.tool === payload.tool);
      if (!ref || task.archived) throw badRequest(t("请先关联此会话并恢复任务"));
      const file = localFileRecord({
        id: "file", tool: ref.tool, nativeId: ref.nativeId, sessionTitle: ref.title,
        name: payload.name, size: payload.size, modified: payload.modified, excerpt: payload.excerpt,
      });
      if (!file) throw badRequest(t("文件信息无效或重复"));
      file.id = "lf_" + createHash("sha256").update(JSON.stringify([ref.tool, ref.nativeId, file.name, file.size, file.modified, file.excerpt])).digest("hex").slice(0, 32);
      if (task.localFiles?.some((f) => f.id === file.id)) return { id: file.id };
      checkRevision(task, payload.expectedUpdatedAt);
      if ((task.localFiles?.length || 0) >= FILE_LIMIT) throw badRequest(t("每项任务最多保存 12 份文件信息"));
      task.localFiles = [...(task.localFiles || []), file];
      touchTask(task);
      return { id: file.id };
    },

    "source.removeFile"(payload) {
      const task = requireTask(payload);
      if (task.localFiles?.some((f) => f.id === payload.fileId)) {
        checkRevision(task, payload.expectedUpdatedAt);
        task.localFiles = task.localFiles.filter((f) => f.id !== payload.fileId);
        touchTask(task);
      }
      return { removed: true };
    },

    "source.unlink"(payload) {
      const task = requireTask(payload);
      const refs = (task.externalRefs || []).filter((ref) => ref.tool !== payload.tool || ref.nativeId !== payload.nativeId);
      if (refs.length === (task.externalRefs?.length || 0)) return task;
      checkRevision(task, payload.expectedUpdatedAt);
      suppressExternalRefs(getState(), (task.externalRefs || []).filter(ref => ref.tool === payload.tool && ref.nativeId === payload.nativeId));
      task.externalRefs = refs;
      if (task.sourceTitleKey === sourceKey(payload)) delete task.sourceTitleKey;
      touchTask(task);
      return task;
    },
  };

  // The browser can only select a row it was just shown. A persistent
  // connection, an activity badge or a saved task alone grants no body read.
  function transcriptSelection({ token, nativeId }) {
    const preview = previews.get(token);
    const row = preview?.rows.find(r => r.nativeId === nativeId);
    if (!row) throw conflict(t("预览已过期，请刷新来源"));
    const key = localScope(preview);
    const owner = () => {
      if (previews.get(token) !== preview || preview.expires <= Date.now() || isStopped()) {
        throw conflict(t("预览已过期，请刷新来源"));
      }
      localScope(preview);
      const connection = getConnection(key);
      if (connection.paused || connection.ignored.includes(nativeId)) throw conflict(t("请先启用连接并恢复此会话。"));
      const state = getState();
      const linked = task => task?.externalRefs?.some(ref => sourceKey(ref) === sourceKey(row));
      const task = state.tasks.find(linked);
      if (task && (!withinScope(task, preview.scope) || !task.externalRefs.some(ref =>
          sourceKey(ref) === sourceKey(row) && ref.directory === row.directory)) ||
          !task && state.recovery.some(entry => linked(entry.task))) throw conflict(t("任务或关联已变化。请关闭并重新核对。"));
      return task;
    };
    if (!bodyReads.has(row)) bodyReads.set(row, new AbortController());
    return { row, input: { ...key, ids: [nativeId] }, owner, signal: bodyReads.get(row).signal,
      link: task => commands["source.apply"]({ token, nativeId, action: "link", id: task.id, expectedUpdatedAt: task.updatedAt }),
      create: title => commands["source.apply"]({ token, nativeId, action: "create" }, title) };
  }

  // A local session can have been archived, hidden, moved, migrated to
  // another log format or replaced since the user opened this page. Check only
  // this ID before creating or linking. No asynchronous work inside a write.
  async function applyPreview(payload, signal) {
    const preview = previews.get(payload.token) || activityTokens.get(payload.token);
    if (["minimax", "pi", "grok"].includes(preview?.tool) && ["create", "link"].includes(payload.action)) {
      const ref = preview.rows.find(row => row.nativeId === payload.nativeId);
      if (!ref || preview.expires <= Date.now()) throw conflict(t("预览已过期，请刷新来源"));
      const key = localScope(preview);
      getConnection(key);
      const job = startManualRead([key]);
      try {
        const { rows } = await readSource({ ...key, ids: [ref.nativeId] }, AbortSignal.any([signal, job.abort.signal]));
        if (isStopped() || job.cancelled || signal.aborted || rows.length !== 1 ||
            rows[0].title !== ref.title || rows[0].at !== ref.at || rows[0].titleFallback !== ref.titleFallback) {
          throw conflict(t("来源已变化，请刷新来源"));
        }
      } finally { finishManualRead(job); }
    }
    // The regular command rechecks the token, connection, scope, ignored IDs
    // and destination revision against the state actually being committed.
    return commitState(() => commands["source.apply"](payload), "task");
  }

  function onCommandSettled(op, payload, connKey) {
    if (op === "source.apply" && payload.action === "ignore") revokeBodyReads(connKey, payload.nativeId);
    if (op === "source.disconnect" || (op === "source.pause" && payload.paused)) revokeBodyReads(connKey);
    if (op === "source.autoImport" && connKey.changed) {
      advance(importEpoch, connKey);
      refreshStatus.delete(connectionId(connKey));
    }
    if (op === "source.autoRefresh" || op === "source.pause" || op === "source.disconnect") {
      advance(op === "source.autoRefresh" ? refreshEpoch : bindingEpoch, connKey);
      if (pendingAutoSource && sameConnection(pendingAutoSource.key, connKey) &&
          (op !== "source.autoRefresh" || pendingAutoSource.automatic)) cancelSourceJob(pendingAutoSource);
      refreshStatus.delete(connectionId(connKey));
    }
    if (op === "source.pause") {
      invalidateActivity(connKey);
      if (payload.paused) {
        for (const [token, preview] of activityTokens) {
          if (sameConnection(preview, connKey)) activityTokens.delete(token);
        }
      }
    }
    if (op === "source.disconnect" || op === "board.reset" || op === "backup.restore") {
      const affects = (record) => op !== "source.disconnect" || (record.scope === connKey.scope && record.directory === connKey.directory);
      for (const [token, record] of suggestions) if (affects(record)) suggestions.delete(token);
      retireReads(pendingSuggestions, affects);
      if (op === "source.disconnect") {
        if (pendingManualSource && pendingManualSource.keys.some((key) => sameConnection(key, connKey))) retireManualRead();
        invalidateActivity(connKey);
      } else {
        sourceGeneration++;
        cancelSourceJob(pendingAutoSource);
        retireManualRead();
        retireReads(pendingMatches);
        matchCache.clear();
        refreshStatus.clear();
        activityIndex.clear();
        retireReads(activityJobs);
      }
      for (const [token, key] of previews) {
        if (op !== "source.disconnect" || sameConnection(key, connKey)) previews.delete(token);
      }
      for (const [token, key] of activityTokens) {
        if (op !== "source.disconnect" || sameConnection(key, connKey)) activityTokens.delete(token);
      }
    }
  }

  function clearCaches() {
    sourceGeneration++;
    retireReads(pendingMatches);
    previews.clear();
    activityTokens.clear();
    suggestions.clear();
    matchCache.clear();
    refreshStatus.clear();
    activityIndex.clear();
    retireReads(activityJobs);
    retireManualRead();
    cancelSourceJob(pendingAutoSource);
    retireReads(pendingSuggestions);
  }

  function metadataSources() {
    const active = scopeLookup(), conflicts = conflictingTargets(active);
    return getState().localSources.map((c) => ({ ...c,
      ...(importStart(c) && !c.paused && conflicts.has(importTarget(c)) && active(c) ? { importConflict: true } : {}),
      sync: refreshStatus.get(connectionId(c)) || null }));
  }

  return {
    commands,
    applyPreview,
    transcriptSelection,
    refreshNextSource,
    refreshConnectedForScan,
    onCommandSettled,
    clearCaches,
    metadataSources,
  };
}
