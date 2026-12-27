// Schema-specific metadata rules. Only these fixed expressions enter the
// shared read-only query in local-sources. No message tables are selected.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { indexDirectory } from "./source-records.mjs";
import { minimaxAdapter } from "./minimax-source.mjs";

// Non-local and qualified URIs must not collapse onto a granted folder.
// Encoded # and ? in an actual folder name remain valid.
export function localWorkspaceUri(value) {
  if (typeof value !== "string" || !/^file:\/\//i.test(value) || /[?#\x00-\x1f]/.test(value)) return null;
  try {
    const uri = new URL(value);
    return uri.hostname ? null : indexDirectory(fileURLToPath(uri));
  } catch { return null; }
}

// GORM can persist nanosecond timestamps with a space and a numeric zone.
// SQLite unixepoch(..., 'subsec') rounds into the next millisecond. A scan
// must never round activity up across an auto-import grant.
function summaryTime(value) {
  if (typeof value !== "string") return null;
  const parts = /^((?!0000)\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?(Z|[+-]\d\d:\d\d)?$/.exec(value);
  if (!parts) return null;
  const second = parts[1] + "T" + parts[2];
  const date = new Date(second + "Z");
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19) !== second) return null;
  const time = Date.parse(second + (parts[4] || "Z"));
  return Number.isFinite(time) ? time + Number((parts[3] || "").slice(0, 3).padEnd(3, "0")) : null;
}

// Do not mistake a stale v5 alongside a newer generation for the active
// index. Check only immediate file names; never open an unverified version.
function codexIndexFile(home, env) {
  const root = env.CODEX_HOME || path.join(home, ".codex");
  let v5 = false, older = false;
  const dir = fs.opendirSync(root);
  try {
    for (let entry; (entry = dir.readSync());) {
      const match = /^state_([1-9]\d*)\.sqlite$/.exec(entry.name);
      if (!match || !entry.isFile()) continue;
      if (match[1] === "5") v5 = true;
      else if (Number(match[1]) > 5) throw new Error("incompatible");
      else older = true;
    }
  } finally { dir.closeSync(); }
  if (older && !v5) throw new Error("incompatible");
  return path.join(root, "state_5.sqlite");
}

export const sqliteAdapters = {
  minimax: minimaxAdapter,
  codex: {
    file: codexIndexFile,
    table: "threads", id: "id", directory: "cwd",
    schema(db) {
      const columns = new Set(db.prepare("PRAGMA table_info(threads)").all().map((row) => row.name));
      const visibility = ["archived = 0"];
      if (!["agent_role", "source", "thread_source"].some((name) => columns.has(name))) throw new Error("incompatible");
      if (columns.has("agent_role")) visibility.push("agent_role IS NULL");
      // Mirrors Codex list queries. Attached threads may have a normal
      // user source and no agent role. Exclude them before paging or intake.
      if (columns.has("attached_thread_parent_id")) visibility.push("attached_thread_parent_id IS NULL");
      for (const column of ["thread_source", "source"]) {
        if (!columns.has(column)) continue;
        const json = `CASE WHEN json_valid(${column}) THEN ${column} ELSE '{}' END`;
        for (const kind of ["subagent", "guardian_review"]) {
          visibility.push(`coalesce(${column}, '') <> '${kind}'`, `coalesce(json_extract(${json}, '$'), '') <> '${kind}'`,
            `json_type(${json}, '$.${kind}') IS NULL`);
        }
      }
      for (const field of ["creator_user_id", "creator_account_id"]) {
        if (columns.has(field) && db.prepare(`SELECT DISTINCT ${field} FROM threads WHERE ${field} IS NOT NULL LIMIT 2`).all().length > 1)
          throw new Error("accounts");
      }
      const timestamps = ["recency_at_ms", "recency_at", "updated_at_ms", "updated_at"]
        .filter((name) => columns.has(name))
        // Never coerce text or fractional seconds into an eligible numeric timestamp.
        // Only missing/zero fields fall through to the older clock.
        .map(name => name.endsWith("_ms") ? `nullif(${name},0)` :
          `CASE WHEN ${name} IS NULL OR ${name}=0 THEN NULL
            WHEN typeof(${name}) IN ('integer','real') AND cast(${name} AS INTEGER)=${name} THEN ${name}*1000 ELSE -1 END`);
      if (!timestamps.length) throw new Error("incompatible");
      return { visible: visibility.join(" AND "),
        title: columns.has("name") ? "coalesce(nullif(trim(name), ''), title)" : "title",
        time: `coalesce(${timestamps.join(",")},NULL)` };
    },
  },
  opencode: {
    file: (home, env) => path.join(env.XDG_DATA_HOME || path.join(home, ".local/share"), "opencode", "opencode.db"),
    table: "session", id: "id", directory: "directory", time: "time_updated", mixedEpoch: true, visible: "parent_id IS NULL AND time_archived IS NULL",
  },
  workbuddy: {
    file: (home) => path.join(home, ".workbuddy", "workbuddy.db"),
    table: "sessions", id: "id", directory: "cwd", time: "updated_at", mixedEpoch: true,
    title: "coalesce(nullif(trim(custom_title),''), title)",
    schema(db) {
      const columns = new Set(db.prepare("PRAGMA table_info(sessions)").all().map((row) => row.name));
      return { time: columns.has("last_activity_at") ? "coalesce(nullif(last_activity_at,0),updated_at)" : "updated_at",
        visible: this.visible + (columns.has("is_playground") ? " AND coalesce(is_playground,0) = 0" : "") };
    },
    visible: "deleted_at IS NULL AND coalesce(is_background_automation,0) = 0 AND coalesce(visibility,'') = ''",
  },
  antigravity: {
    file(home) {
      const base = path.join(home, ".gemini"), root = path.join(base, "antigravity");
      if (!fs.lstatSync(base).isDirectory() || !fs.lstatSync(root).isDirectory()) throw new Error("unsupported");
      return path.join(root, "conversation_summaries.db");
    },
    table: `conversation_summaries, json_each(CASE WHEN typeof(workspace_uris) = 'text'
      AND octet_length(workspace_uris) <= 65536 AND json_valid(workspace_uris)
      THEN CASE WHEN json_type(workspace_uris) = 'array' THEN workspace_uris END END) AS dirs`,
    id: "conversation_id", directory: "local_directory(dirs.value)", time: "summary_time(last_modified_time)",
    schema(db, home) {
      if (db.prepare("SELECT type FROM pragma_table_list WHERE schema='main' AND name='conversation_summaries'").get()?.type !== "table")
        throw new Error("unsupported");
      const fields = db.prepare("PRAGMA table_xinfo(conversation_summaries)").all();
      if (fields.some(field => field.hidden)) throw new Error("unsupported");
      const cols = new Set(fields.map(field => field.name));
      const clauses = ["nesting_depth = 0", "coalesce(parent_conversation_id,'') = ''"];
      for (const flag of ["archived", "is_archived"]) if (cols.has(flag)) clauses.push(`coalesce(${flag},0) = 0`);
      for (const parent of ["fork_parent_conversation_id", "battle_id", "winning_conversation_id"]) {
        if (cols.has(parent)) clauses.push(`coalesce(${parent},'') = ''`);
      }
      // Never follow a data directory supplied by a summary. In a shared
      // index only use roots belonging to this fixed local desktop store.
      if (cols.has("app_data_dir")) {
        const expected = path.resolve(home, ".gemini", "antigravity");
        db.function("desktop_store", { deterministic: true }, value => Number(indexDirectory(value) === expected));
        clauses.push("(coalesce(app_data_dir,'') = '' OR desktop_store(app_data_dir) = 1)");
      }
      db.function("summary_time", { deterministic: true }, summaryTime);
      const root = clauses.join(" AND ");
      return { root, visible: root + " AND dirs.type = 'text'" };
    },
  },
};
