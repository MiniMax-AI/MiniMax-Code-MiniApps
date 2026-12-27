import path from "node:path";

// The runtime is a host decision, never a browser parameter. Existing DSH
// callers (including minimal hosts without ctx) retain their default behavior.
export function standaloneDataDir(runtime) {
  if (runtime === undefined) return null;
  if (runtime?.kind !== "standalone") throw new TypeError("unknown-board-runtime");
  const dir = runtime.dataDir;
  if (typeof dir !== "string" || !path.isAbsolute(dir) || dir.includes("\0")) {
    throw new TypeError("standalone-data-directory-required");
  }
  const resolved = path.resolve(dir);
  if (resolved === path.parse(resolved).root) throw new TypeError("standalone-data-directory-required");
  // The shared store relies on an OS-released SQLite write lease. Never
  // silently fall back to unlocked JSON writes in another host.
  if (typeof process.getBuiltinModule?.("node:sqlite")?.DatabaseSync !== "function") {
    throw new Error("board-write-lock-unavailable");
  }
  return resolved;
}

// Owner UI only. New DSH endpoints and actions stay unavailable until
// reviewed here. This is not an agent/MCP permission set.
const READS = new Set(["/state", "/events", "/merge-candidates", "/export", "/brief-schedule"]);
const WRITES = new Set(["/paired-sync", "/backup-schedule", "/package/export", "/package/preview", "/package/restore", "/brief-schedule", "/delivery-files", "/command", "/backup", "/backup/preview", "/backup/restore"]);
const COMMANDS = new Set([
  "transcript.preview", "transcript.apply",
  "external.folders", "external.sessions", "external.create",
  "project.create", "project.retryCreate", "project.update", "project.applyPlan",
  "idea.add", "idea.update", "idea.delete", "idea.clearDone", "idea.promote",
  "task.create", "task.update", "task.confirmCompleted", "task.accept", "task.move", "task.archive",
  "task.delete", "task.restoreReviewed", "task.restoreBatchReviewed", "task.merge", "task.relate", "task.pin",
  "task.batch", "task.issue", "task.unlock", "task.continuePrompt", "task.delivery",
  "task.toggleSubtask", "task.addSubtask", "task.removeSubtask", "storage.retry",
]);

export function standaloneRoute(method, route) {
  return (method === "GET" && READS.has(route)) || (method === "POST" && WRITES.has(route));
}

export function standaloneCommand(op, payload, route = "/command") {
  // Uploaded bytes are parsed and hashed by the dedicated file handlers.
  // The JSON control route only lists or selects an existing local point.
  if (route === "/backup/preview") return op === "backup.preview";
  if (route === "/backup/restore") return op === "backup.restore";
  if (route === "/backup") {
    if (op === "backup.points") return payload == null || Object.keys(payload).length === 0;
    return (op === "backup.preview" || op === "backup.restore") &&
      typeof payload?.restorePointId === "string" && payload.restorePointId.length > 0 &&
      Object.keys(payload).every(key => ["restorePointId", "expectedSavedAt", "backupHash"].includes(key));
  }
  if (route !== "/command") return false;
  if (!COMMANDS.has(op)) return false;
  // The older DSH protocol treats omitted items as "clear every completed
  // idea". A standalone page may clear only the exact revisions it reviewed.
  if (op === "idea.clearDone") {
    const present = value => typeof value === "string" && value.length > 0;
    if (!Array.isArray(payload?.items) || !payload.items.length || !payload.items.every(item =>
      present(item?.id) && present(item.expectedCreatedAt) && present(item.expectedUpdatedAt))) return false;
  }
  // A seemingly manual create/promotion can also discover and bind a DSH
  // session. Empty source fields are normal in the shared task/project forms.
  const empty = value => value == null || value === "";
  for (const rows of [payload?.patch?.issues, payload?.patch?.milestones]) {
    if (Array.isArray(rows) && rows.some(row => !empty(row?.sessionId) || row?.seq != null)) return false;
  }
  return [payload, payload?.patch].every(input => empty(input?.sessionId) && empty(input?.workspaceId));
}

// Audited synchronous edits: only the addressed task (and board metadata/order)
// may change. New, relational, batch, scan and restore operations default to a full draft.
const SINGLE_TASK_EDITS = new Set([
  "task.update", "task.accept", "task.acknowledgeReview", "task.move", "task.archive", "task.pin",
  "task.issue", "task.unlock", "task.toggleSubtask", "task.addSubtask", "task.removeSubtask", "task.delivery",
]);

const DIRECT = new Set([
  "idea.add", "project.create", "project.retryCreate", "project.applyPlan", "source.activity",
  "source.matches", "source.suggest", "source.directories", "source.preview", "source.list",
  "task.continuePrompt", "backup.preview", "backup.points", "board.resetPreview",
]);
const SESSION_READS = new Set(["task.analyze", "task.importTodos", "task.nativeArchivePreview"]);
const TASK_CHANGES = new Set(["idea.promote", "source.apply", "source.attachFile", "source.removeFile",
  "source.unlink", "backup.restore", "board.reset"]);
const METADATA_EDITS = new Set(["project.update", "source.pause", "source.autoRefresh", "source.autoImport",
  "source.disconnect", "source.restoreIgnored", "source.connectSuggested", "session.unignore"]);

// Classify only after the host capability check and own-handler lookup.
// Async handlers own their commit; unknown edit shapes use a full transaction.
export function commandPlan(op, payload, standalone) {
  if (op === "source.apply") return { mode: "apply" };
  if (SESSION_READS.has(op)) return { mode: "session" };
  if (op === "task.polishPrompt" || op.startsWith("external.") || op.startsWith("transcript.")) return { mode: "cancellable" };
  if (op === "task.relink" || op === "task.captureSession" || (op === "task.linkSession" && payload.remove !== true) ||
      (!standalone && op === "task.update" && payload.patch &&
        (Object.hasOwn(payload.patch, "inboxStamp") || Object.hasOwn(payload.patch, "inboxVersion")))) return { mode: "bind" };
  if (op === "task.create" || op === "idea.promote") return { mode: "create" };
  if (DIRECT.has(op) || op.startsWith("scan.")) return { mode: "direct" };
  return {
    mode: "commit",
    reason: op.startsWith("task.") || TASK_CHANGES.has(op) ? "task" : op.startsWith("idea.") ? "idea" : "settings",
    options: {
      skipTaskTruncation: METADATA_EDITS.has(op) || op.startsWith("idea.") || op.startsWith("settings."),
      singleTaskId: SINGLE_TASK_EDITS.has(op) ? payload.id : undefined,
      restorePointReason: op === "backup.restore" ? "restore" : op === "board.reset" ? "reset" : undefined,
    },
  };
}
