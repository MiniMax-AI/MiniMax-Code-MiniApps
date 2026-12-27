// MiniMax Code desktop 3.1.29 and mcode share a local-runtime-v2 index.
// It has no account identifier. The caller must opt in to this data directory
// explicitly. Never look for a second profile, open config or migrate .mavis.
import fs from "node:fs";
import path from "node:path";
import { validDirectory } from "./source-records.mjs";

function indexFile(home, env) {
  const configured = env.MINIMAX_DATA_DIR?.trim() || env.MAVIS_DATA_DIR?.trim();
  if (!configured && (env.__MAVIS_RUNTIME_PROFILE || env.__MAVIS_RUNTIME_DATA_DIR || env.MAVIS_DEV_USE_GIT_PROFILE === "1"))
    throw new Error("incompatible");
  const root = configured || path.join(home, ".minimax");
  if (!validDirectory(root)) throw new Error("incompatible");
  const runtime = path.join(root, "v2"), sqlite = path.join(runtime, "sqlite");
  for (const dir of [root, runtime, sqlite]) {
    if (!fs.lstatSync(dir).isDirectory()) throw new Error("incompatible");
  }
  const file = path.join(sqlite, "runtime-state.sqlite");
  // MiniMax uses WAL. Keep the shared SQLite reader's locks and snapshot:
  // immutable=1 could miss an archive or deletion committed only to the WAL.
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    const sidecar = fs.lstatSync(file + suffix, { throwIfNoEntry: false });
    if (sidecar && !sidecar.isFile()) throw new Error("incompatible");
  }
  return file;
}

// A new account, deletion or visibility field can change which records are
// safe to show. Decline unknown layouts, including views and generated fields.
const sessionColumns = [
  "session_id", "updated_at_ms", "columnar_version", "agent_name", "runtime", "session_type",
  "status", "archived", "visibility", "session_kind", "purpose", "purpose_kind", "origin_cron_id",
  "parent_session_id", "workspace_dir", "project_workspace_dir", "is_default_workspace", "title",
  "created_at_ms", "extra_data_json", "project_id",
];
const projectColumns = ["project_id", "project_kind", "workspace_dir", "hidden", "extra_data_json"];

function checkTable(db, table, required, optional) {
  const kind = db.prepare("SELECT type FROM pragma_table_list WHERE schema='main' AND name=?").get(table);
  if (kind?.type !== "table") throw new Error("incompatible");
  const columns = db.prepare("SELECT name, type, pk, hidden FROM pragma_table_xinfo(?)").all(table);
  if (columns.some(c => /(?:^|_)(user|owner|account|tenant)(?:_|$)/i.test(c.name))) throw new Error("accounts");
  if (columns.some(c => c.hidden || c.pk !== Number(c.name === required[0]) ||
      (!required.includes(c.name) && !optional.includes(c.name)))) throw new Error("incompatible");
  for (const name of required) {
    const integer = ["project_id", "hidden", "created_at_ms", "updated_at_ms", "columnar_version", "archived", "is_default_workspace"].includes(name);
    if (columns.find(c => c.name === name)?.type !== (integer ? "INTEGER" : "TEXT")) throw new Error("incompatible");
  }
}

// Query only the eligibility flags from extra_data_json, in SQLite. The raw
// JSON, history, errors and any message bodies never enter the result set.
const visibleSession = `
  s.columnar_version = 3 AND s.runtime = 'pi-agent' AND s.agent_name IN ('mavis','main')
  AND s.session_type IN ('root','branch') AND s.session_kind = 'conversation'
  AND s.parent_session_id IS NULL AND s.origin_cron_id IS NULL AND s.purpose_kind = ''
  AND (s.purpose IS NULL OR s.purpose IN ('', 'context-mode:lightweight'))
  AND s.status IN ('idle','started','error','aborted','interrupted')
  AND s.archived = 0 AND s.visibility = 'visible' AND s.is_default_workspace = 0
  AND p.hidden = 0 AND p.project_kind = 'workspace'
  AND s.project_id > 0 AND typeof(s.created_at_ms) = 'integer' AND s.created_at_ms BETWEEN 1 AND s.updated_at_ms
  AND s.project_workspace_dir = p.workspace_dir COLLATE BINARY
  AND s.workspace_dir = p.workspace_dir COLLATE BINARY AND index_directory(s.workspace_dir) = p.workspace_dir COLLATE BINARY
  AND replace(lower(p.workspace_dir),char(92),'/') NOT GLOB '*/agents/*/workspace'
  AND replace(lower(p.workspace_dir),char(92),'/') NOT GLOB '*/sessions/*/workspace'
  AND CASE WHEN typeof(s.extra_data_json) = 'text' AND octet_length(s.extra_data_json) <= 65536
    AND json_valid(s.extra_data_json) THEN
      json_extract(s.extra_data_json,'$.origin') = 'user'
      AND json_extract(s.extra_data_json,'$.sessionOrigin') = 'local-runtime'
      AND (json_type(s.extra_data_json,'$.appMode') IS NULL OR json_extract(s.extra_data_json,'$.appMode') IN ('coding','work'))
      AND (json_type(s.extra_data_json,'$.projectWorkspaceDir') IS NULL
        OR json_extract(s.extra_data_json,'$.projectWorkspaceDir') = p.workspace_dir COLLATE BINARY)
      AND json_type(s.extra_data_json,'$.miniAppOrigin') IS NULL
      AND json_type(s.extra_data_json,'$.sideChatOrigin') IS NULL
      AND json_type(s.extra_data_json,'$.createdBySessionId') IS NULL
      AND json_type(s.extra_data_json,'$.staleEmptyHidden') IS NULL
      AND json_type(s.extra_data_json,'$.bunnyGreeting') IS NULL
      AND json_type(s.extra_data_json,'$.bunnyModelPlan') IS NULL
      AND (json_type(s.extra_data_json,'$.runLocation') IS NULL OR (
        json_extract(s.extra_data_json,'$.runLocation.mode') = 'current'
        AND json_extract(s.extra_data_json,'$.runLocation.resolvedDir') = p.workspace_dir COLLATE BINARY
        AND json_type(s.extra_data_json,'$.runLocation.parentRepoDir') IS NULL
        AND json_type(s.extra_data_json,'$.runLocation.cleanedAt') IS NULL))
    ELSE 0 END`;

// Re-adding a removed project does not restore its old sessions. Match
// shared/project-removal's same-millisecond boundary and explicit restores.
// A multi-root project cannot be granted by selecting just one of its folders.
const visibleProject = `
  CASE WHEN typeof(p.extra_data_json) = 'text' AND octet_length(p.extra_data_json) <= 65536
    AND json_valid(p.extra_data_json) THEN
      json_type(p.extra_data_json) = 'object'
      AND (json_type(p.extra_data_json,'$.workspaceRoots') IS NULL OR (
        json_array_length(p.extra_data_json,'$.workspaceRoots') = 1
        AND json_extract(p.extra_data_json,'$.workspaceRoots[0]') = p.workspace_dir COLLATE BINARY))
      AND (json_type(p.extra_data_json,'$.sidebarRemoval') IS NULL OR (
        json_type(p.extra_data_json,'$.sidebarRemoval.atMs') = 'integer'
        AND json_extract(p.extra_data_json,'$.sidebarRemoval.atMs') > 0
        AND json_type(p.extra_data_json,'$.sidebarRemoval.boundaryIds') = 'array'
        AND coalesce(json_type(p.extra_data_json,'$.sidebarRemoval.restoredIds'),'array') = 'array'
        AND (s.created_at_ms > json_extract(p.extra_data_json,'$.sidebarRemoval.atMs')
          OR (s.created_at_ms = json_extract(p.extra_data_json,'$.sidebarRemoval.atMs')
            AND s.session_id NOT IN (SELECT value FROM json_each(p.extra_data_json,'$.sidebarRemoval.boundaryIds')))
          OR s.session_id IN (SELECT value FROM json_each(p.extra_data_json,'$.sidebarRemoval.restoredIds')))))
    ELSE 0 END`;

export const minimaxAdapter = {
  file: indexFile,
  table: "local_runtime_sessions AS s JOIN local_runtime_projects AS p ON p.project_id = s.project_id",
  id: "s.session_id", title: "s.title", directory: "s.workspace_dir", time: "s.updated_at_ms",
  visible: `${visibleSession} AND ${visibleProject}`,
  schema(db) {
    checkTable(db, "local_runtime_sessions", sessionColumns, ["record_json", "error_message", "error_code", "history_relative_dir"]);
    checkTable(db, "local_runtime_projects", projectColumns, [
      "pinned", "order_index", "recent_at_ms", "latest_activity_at_ms", "session_count",
      "created_at_ms", "updated_at_ms", "display_name", "listed_at_ms",
    ]);
  },
};
