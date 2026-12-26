// A restore replaces board content. It cannot silently enable a reader,
// widen its scope or grant automated imports that the local owner stopped.
import { t } from "./i18n.mjs";
import { WORKSPACE_EXCLUSION_LIMIT } from "./store.mjs";
import { SOURCE_IGNORE_LIMIT, importStart, normalizeExternalExclusions, sameConnection } from "./source-records.mjs";

export function preserveRestoreConsent(current, restored) {
  const saved = restored.settings, local = current.settings;
  if (!local.autoScan) saved.autoScan = false;
  saved.jobReceipts = local.jobReceipts === true && saved.jobReceipts === true;
  if (!local.aiEnabled || saved.aiProvider !== local.aiProvider || saved.aiModel !== local.aiModel) saved.aiEnabled = false;
  // Restoring board content is not approval to spend more on the same route.
  // Automatic mode has no per-scan ceiling besides the daily allowance.
  saved.dailyAiCallLimit = Math.min(saved.dailyAiCallLimit, local.dailyAiCallLimit);
  if (local.aiBudgetMode === "fixed") {
    saved.maxAiCallsPerScan = saved.aiBudgetMode === "fixed"
      ? Math.min(saved.maxAiCallsPerScan, local.maxAiCallsPerScan) : local.maxAiCallsPerScan;
    saved.aiBudgetMode = "fixed";
  }
  const excluded = new Set([...saved.excludeWorkspaces, ...local.excludeWorkspaces]);
  if (excluded.size > WORKSPACE_EXCLUSION_LIMIT) throw new TypeError(t("最多可排除 100 个工作区"));
  saved.excludeWorkspaces = [...excluded];
  restored.workspaces = restored.workspaces.map(workspace => ({ ...workspace, included: !excluded.has(workspace.id) }));
  restored.ignoredSessions = [...new Set([...restored.ignoredSessions, ...current.ignoredSessions])];
  // A board predating a deleted automatic card cannot authorize recreating
  // that card on the next scan. A backup that actually brings its linked card
  // back can resume tracking, just like restoring the card from the recycle bin.
  const suppressed = new Set(current.suppressedSessions);
  if (suppressed.size) {
    for (const task of restored.tasks) {
      suppressed.delete(task.primarySessionId);
      for (const session of task.sessions || []) suppressed.delete(session?.id);
      if (!suppressed.size) break;
    }
    restored.suppressedSessions = [...new Set([...restored.suppressedSessions, ...suppressed])];
  }
  restored.externalImportExclusions = normalizeExternalExclusions([...current.externalImportExclusions, ...restored.externalImportExclusions]);
  const activeBefore = new Map(current.projects.map(p => [
    "project:" + p.id, !p.archived && !local.excludeWorkspaces.includes(p.workspaceId),
  ]));
  const activeAfter = new Set(restored.projects.filter(p => !p.archived && !excluded.has(p.workspaceId)).map(p => "project:" + p.id));
  for (const c of restored.localSources) {
    const live = current.localSources.find(row => sameConnection(row, c));
    if (!live?.autoRefresh) delete c.autoRefresh;
    if (importStart(live) && importStart(c)) c.autoImportSince = Math.max(importStart(live), importStart(c));
    else { delete c.autoImport; delete c.autoImportSince; }
    if (!live || live.paused || (activeBefore.get(c.scope) === false && activeAfter.has(c.scope))) c.paused = true;
    const ignored = new Set([...c.ignored, ...(live?.ignored || [])]);
    if (ignored.size > SOURCE_IGNORE_LIMIT) throw new TypeError(t("每个来源最多可忽略 500 个会话。请先核对忽略名单。"));
    c.ignored = [...ignored];
  }
}
