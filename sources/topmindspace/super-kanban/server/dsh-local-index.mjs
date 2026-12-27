// Index reads never replay DSH logs. The default covers only sessions
// registered to one active workspace. Ungrouped titles require a separate choice.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { SESSION_FILE_NAME, alternateSessionLog, sessionFileSignature } from "./sessions.mjs";
import { segmentRoute } from "./session-sqlite.mjs";
import { indexDirectory, SOURCE_LIMIT, folderBatchSize, validSourceId, matchesIndexFolder, matchesIndexTitle } from "./source-records.mjs";

const record = value => value && typeof value === "object" && !Array.isArray(value);
const safeId = id => validSourceId(id) && id !== "." && id !== ".." && !Object.hasOwn(Object.prototype, id);
const regular = stat => stat?.isFile() && stat.nlink === 1 && stat.size > 0;
const statOf = file => fs.lstatSync(file, { throwIfNoEntry: false });
function incompatible() { throw new Error("incompatible"); }

function folder(dir) {
  const stat = statOf(dir);
  if (!stat) throw new Error("missing");
  if (!stat.isDirectory()) incompatible();
  return dir;
}

// No directory from the registry is ever opened. Only fixed metadata files
// below DSH_HOME may be read. Refuse links and concurrent file replacement.
function metadata(file, limit) {
  const before = statOf(file);
  if (!before) throw new Error("missing");
  if (!regular(before) || before.size > limit) incompatible();
  const signature = sessionFileSignature(before);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    if (signature !== sessionFileSignature(fs.fstatSync(fd))) incompatible();
    const bytes = Buffer.alloc(before.size);
    if (fs.readSync(fd, bytes) !== bytes.length || signature !== sessionFileSignature(fs.fstatSync(fd))) incompatible();
    return { value: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)), signature, mtime: before.mtimeMs };
  } finally { fs.closeSync(fd); }
}

// DSH keeps archived IDs in sessionIds. Its normal discovery also infers
// workspaces by cwd and merges duplicates, neither is safe for external reads.
function registration(raw) {
  const { global, tables, unit } = raw || {};
  if (!record(global) || global.initialized === false || global.pendingMutation ||
      !Array.isArray(global.workspaceIds) ||
      (global.archivedSessionIds !== undefined && (!Array.isArray(global.archivedSessionIds) ||
        global.archivedSessionIds.some(id => typeof id !== "string"))) ||
      !record(tables?.workspaces) || (unit && (unit.name !== "workspace" || ![2, 3].includes(unit.version)))) incompatible();
  const archived = new Set(global.archivedSessionIds);
  const members = new Map(), directories = new Map();
  const allowUngrouped = unit?.name === "workspace" && global.initialized === true &&
    Array.isArray(global.archivedSessionIds) && Object.keys(tables.workspaces).length === global.workspaceIds.length &&
    new Set(global.workspaceIds).size === global.workspaceIds.length;
  for (const id of global.workspaceIds) {
    if (typeof id !== "string" || !Object.hasOwn(tables.workspaces, id)) incompatible();
    const workspace = tables.workspaces[id];
    if (!Array.isArray(workspace?.sessionIds)) incompatible();
    let roots = [indexDirectory(workspace.path)];
    if (Object.hasOwn(workspace, "defaultEnvironmentId")) {
      const env = workspace.defaultEnvironmentId;
      const resources = typeof env === "string" && env && record(tables.environments) &&
        Object.hasOwn(tables.environments, env) && tables.environments[env]?.resources;
      roots = Array.isArray(resources) ? resources.map(item => item?.kind === "dir" && indexDirectory(item.path)) : [];
    }
    // Alpha stores the primary root first. Other roots prove ownership but
    // never grant separate discovery access.
    const eligible = roots.length && roots.every(Boolean) && !workspace.archived && !workspace.deleted;
    for (const root of roots) {
      if (root) directories.set(root, eligible && root === roots[0] && !directories.has(root));
    }
    for (const sid of workspace.sessionIds) {
      if (safeId(sid)) members.set(sid, eligible && !members.has(sid) ? roots : null);
    }
  }
  return { members, archived, directories, allowUngrouped };
}

// Stat, never open, the two ordinary log encodings. A marker shadows an old
// JSONL copy even if the corresponding database or Session is now missing.
function ordinaryLogs(root, members, routes) {
  const logs = new Map();
  for (const project of fs.readdirSync(root, { withFileTypes: true })) {
    if (!project.isDirectory() || project.name === ".segments") continue;
    const base = path.join(root, project.name);
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
      const id = entry.name.replace(/~([0-9A-F]{4})/g, (_, code) => String.fromCharCode(parseInt(code, 16)));
      if (!members.get(id) || (routes && routes.has(segmentRoute(id)))) continue;
      if (logs.has(id) || !entry.isDirectory() || id !== entry.name) {
        logs.set(id, null);
        continue;
      }
      const file = path.join(base, entry.name, SESSION_FILE_NAME);
      const compressed = statOf(file), plain = statOf(alternateSessionLog(file));
      const log = compressed || plain;
      if (log) logs.set(id, (compressed && plain) || !regular(log) ? null :
        { file: compressed ? file : alternateSessionLog(file), stat: log });
    }
  }
  return logs;
}

// A normal readOnly SQLite connection may create -wal/-shm or change the
// shared-memory index. An immutable connection never does, but ignores WAL.
// Admit only a stable, checkpointed file and verify that again after reading.
function segmentStamp(folder, file) {
  const dir = statOf(folder);
  if (!dir) return "";
  if (!dir.isDirectory()) incompatible();
  if (["-wal", "-shm", "-journal"].some(suffix => statOf(file + suffix))) throw new Error("locked");
  const db = statOf(file);
  if (db && !regular(db)) incompatible();
  return sessionFileSignature(dir) + ":" + (db ? sessionFileSignature(db) : "");
}

function mainHeader(row, id) {
  if (row.session_id !== id || !row.header || row.inherited_count !== 0 || row.cold !== null ||
      !row.segment_uuid || row.parent_id !== null || row.base_seq !== 0 || row.shared) return;
  let header;
  try { header = JSON.parse(row.header); } catch { return; }
  if (header?.id !== id || header.version !== 4 || header.isSeeded !== false ||
      (header.delegationDepth !== undefined && header.delegationDepth !== 0) ||
      (header.agentPreset !== undefined && typeof header.agentPreset !== "string") ||
      Object.keys(header).some(key => !["version", "id", "isSeeded", "createdAt", "cwd", "delegationDepth", "agentPreset"].includes(key))) return;
  return header;
}

function segmentSnapshot(file, read) {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  const url = pathToFileURL(file);
  url.search = "?mode=ro&immutable=1";
  const db = new DatabaseSync(url.href, { readOnly: true });
  try {
    db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; BEGIN");
    if (db.prepare("PRAGMA application_id").get().application_id !== 0x44535043 ||
        db.prepare("PRAGMA user_version").get().user_version !== 3 ||
        db.prepare("SELECT count(*) AS n FROM pragma_table_list WHERE schema='main' AND type='table' AND strict=1 " +
          "AND name IN ('sessions','segments','cold_segments','segment_paths','events')").get().n !== 5) incompatible();
    return read(db);
  } finally { db.close(); }
}

function segmentLogs(file, routes, members, logs) {
  segmentSnapshot(file, db => {
    // Do not use DSH's session_heads or session_summary views. Both inspect
    // event rows. Only identity, root lineage and cold status are needed here.
    const lookup = db.prepare("SELECT s.session_id, s.inherited_count, s.head_segment_id, " +
      "CASE WHEN octet_length(s.header)<=65536 THEN s.header END AS header, " +
      "g.segment_uuid, g.parent_id, g.base_seq, c.segment_id AS cold, " +
      "EXISTS(SELECT 1 FROM sessions p WHERE p.head_segment_id=s.head_segment_id AND p.session_id<>s.session_id) AS shared " +
      "FROM sessions s LEFT JOIN segments g ON g.segment_id=s.head_segment_id " +
      "LEFT JOIN cold_segments c ON c.segment_id=s.head_segment_id WHERE s.session_id=? LIMIT 2");
    for (const [id, roots] of members) {
      if (!roots) continue;
      const matches = lookup.all(id);
      if (!matches.length) continue;
      // The database commit precedes route publication. Even malformed or
      // archived rows invalidate an old copy. Never choose between two
      // candidates until the durable routing record confirms the winner.
      const legacy = logs.delete(id);
      const header = matches.length === 1 && mainHeader(matches[0], id);
      if (!header || legacy) continue;
      const marker = segmentRoute(id);
      let route;
      if (routes.has(marker)) {
        try { route = metadata(path.join(path.dirname(file), marker), 65536); }
        catch { continue; }
        if (route.value?.id !== id || route.value.database !== file || Object.keys(route.value).length !== 2) continue;
      }
      logs.set(id, { header, segmentId: matches[0].head_segment_id, marker: route?.signature });
    }
  });
}

function noteChildren(rows, children) {
  for (let chunk = rows.subagentCatalog?.val?.head; chunk; chunk = chunk.previous) {
    if (!Array.isArray(chunk.values)) break;
    for (const child of chunk.values) if (safeId(child?.childId)) children.add(child.childId);
  }
  const members = rows.agentTeam?.val?.members;
  if (Array.isArray(members)) for (const member of members) if (safeId(member?.id)) children.add(member.id);
}

function project(cache, id, roots, log, children) {
  const { identity, rows } = cache.value?.record || {};
  if (!record(rows)) return;
  noteChildren(rows, children);
  // A projection written before the log was created may belong to a deleted
  // session that used the same ID. Never use file mtime as user activity.
  if (!log || log.stat?.birthtimeMs > cache.mtime || !record(identity) ||
      (log.header && (identity.formatVersion !== log.header.version || identity.createdAt !== log.header.createdAt ||
        identity.cwd !== log.header.cwd)) ||
      (identity.isSeeded !== undefined && identity.isSeeded !== false) ||
      (identity.inheritedEventCount !== undefined && identity.inheritedEventCount !== 0) ||
      identity.origin || identity.parentSession || identity.delegationDepth || rows.subagent?.val?.identity ||
      rows.subagentTiming?.val?.descriptorSeen || rows.sessionListMetadata?.val?.blank ||
      (identity.formatVersion !== undefined && identity.formatVersion !== 4) ||
      (cache.value.version !== undefined && cache.value.version !== 7) ||
      (rows.title?.ver !== undefined && rows.title.ver !== 1) ||
      [identity.id, identity.sessionId, rows.agentTeam?.val?.id].some(value => value !== undefined && value !== id) ||
      !roots?.includes(indexDirectory(identity.cwd))) return;
  const title = rows.title?.val;
  if (typeof title !== "string" || !title.trim() || title.includes("\0")) return;
  const times = [identity.createdAt, rows.sessionListMetadata?.val?.lastPromptAt ?? 0, rows.timeContext?.val?.lastMessageTime ?? 0];
  if (times[0] <= 0 || times.some(value => !Number.isSafeInteger(value) || value < 0)) return;
  return { tool: "dsh", nativeId: id, directory: roots[0], title: title.trim().slice(0, 160),
    at: Math.max(...times), incarnation: identity.createdAt };
}

// DSH headless sessions may appear under Ungrouped even inside an existing
// workspace. Require a complete, current projection and an unambiguous primary
// folder. Never infer an attachment, search a removed project or revive one
// of the registry's excluded/ambiguous IDs.
function ungroupedRoot(cache, id, directories) {
  const { identity, rows } = cache.value?.record || {};
  const meta = rows?.sessionListMetadata?.val;
  const cwd = identity?.cwd;
  if (cache.value?.version !== 7 || identity?.formatVersion !== 4 ||
      identity.isSeeded !== false || identity.inheritedEventCount !== 0 ||
      !directories.get(cwd) || rows?.agentTeam?.val?.id !== id || rows.title?.ver !== 1 ||
      meta?.blank !== false || !Number.isSafeInteger(meta.lastPromptAt) || meta.lastPromptAt <= 0) return;
  return [cwd];
}

export function readDshLocalIndex(input) {
  return inspectIndex(input);
}

// The worker just checked a complete page. Keep its file identities privately
// for one use, avoiding a third full scan. Cloning a row (including crossing a
// thread boundary) drops this hint. No path or handle is attached to the row.
const sources = new WeakMap();
export function withDshTranscriptSource(row, home, read) {
  if (row?.tool !== "dsh" || !safeId(row.nativeId) || !indexDirectory(row.directory)) incompatible();
  const source = sources.get(row) ?? inspectIndex({ home, directory: row.directory, includeUngrouped: row.ungrouped === true,
    page: { allTime: true } }, row.nativeId);
  sources.delete(row);
  if (!source || source.home !== indexDirectory(home) || Object.keys(source.row).some(key => row[key] !== source.row[key]) ||
      row.ungrouped !== source.row.ungrouped) throw new Error("changed");
  const { log, workspace, segments, fileDb, cacheFile, registrySignature, segmentSignature } = source;
  function verify() {
    if (registrySignature !== sessionFileSignature(fs.lstatSync(workspace)) ||
        segmentSignature !== segmentStamp(segments, fileDb) ||
        log.cacheSignature !== sessionFileSignature(fs.lstatSync(cacheFile))) throw new Error("changed");
    if (log.header) {
      const route = statOf(path.join(segments, segmentRoute(row.nativeId)));
      if ((route && sessionFileSignature(route)) !== log.marker) throw new Error("changed");
    } else if (sessionFileSignature(fs.lstatSync(log.file)) !== sessionFileSignature(log.stat) ||
               statOf(alternateSessionLog(log.file))) throw new Error("changed");
  }
  verify();
  const cache = metadata(cacheFile, 4 * 1024 * 1024);
  if (cache.signature !== log.cacheSignature) throw new Error("changed");
  const result = log.header ? segmentSnapshot(fileDb, db => read(log, cache.value.record, db)) : read(log, cache.value.record);
  verify();
  return result;
}

function inspectIndex({ directory, discover = false, now = Date.now(), page, home, includeUngrouped = false }, wantedId) {
  directory = indexDirectory(directory);
  home = indexDirectory(home);
  const offset = page?.offset ?? 0;
  if (!home || (!discover && !directory) || !Number.isSafeInteger(offset) || offset < 0) throw new Error("invalid");
  const since = page?.allTime ? 1 : Math.max(1, now - 7 * 86400000);
  const query = String(page?.query || "").toLowerCase();
  const storage = folder(path.join(folder(home), "storages"));
  const file = path.join(storage, "workspace.json");
  const registry = metadata(file, 16 * 1024 * 1024);
  const { members, archived, directories: rootsByPath, allowUngrouped } = registration(registry.value);
  const ungrouped = new Set();
  const root = folder(path.join(home, "sessions"));
  const segments = path.join(root, ".segments"), fileDb = path.join(segments, "sessions.sqlite");
  const stamp = segmentStamp(segments, fileDb);
  const routes = stamp ? new Set(fs.readdirSync(segments)) : null;
  const cacheDir = folder(path.join(folder(path.join(storage, "session_projcache")), "sessions"));
  const cacheFiles = new Set(fs.readdirSync(cacheDir));
  if (includeUngrouped === true && allowUngrouped) {
    for (const name of cacheFiles) {
      if (!/^session-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.json$/.test(name)) continue;
      const id = name.slice(0, -5);
      if (members.has(id)) continue;
      ungrouped.add(id);
      members.set(id, []);
    }
  }
  for (const [id, roots] of members) {
    if (!roots || (!discover && roots.length && roots[0] !== directory)) members.delete(id);
  }
  const logs = ordinaryLogs(root, members, routes);
  if (stamp && statOf(fileDb)) {
    try { segmentLogs(fileDb, routes, members, logs); }
    catch (error) { throw Object.assign(new Error("incompatible"), { errcode: error.errcode }); }
  }
  const children = new Set(), candidates = [], directories = new Map();
  for (const [id, roots] of members) {
    if (!cacheFiles.has(id + ".json")) continue;
    let cache;
    try { cache = metadata(path.join(cacheDir, id + ".json"), 4 * 1024 * 1024); }
    catch (error) {
      if (["EACCES", "EPERM"].includes(error.code)) throw error;
      continue;
    }
    const unassigned = ungrouped.has(id);
    const resolved = unassigned ? ungroupedRoot(cache, id, rootsByPath) : roots;
    const row = project(cache, id, resolved, logs.get(id), children);
    if (!row || archived.has(id) || row.at < since || row.at > now + 300000) continue;
    if (!discover && (row.directory !== directory || !matchesIndexTitle(page, query, id, row.title))) continue;
    if (unassigned) row.ungrouped = true;
    if (!discover) logs.get(id).cacheSignature = cache.signature;
    candidates.push(row);
  }
  if (registry.signature !== sessionFileSignature(fs.lstatSync(file)) ||
      stamp !== segmentStamp(segments, fileDb)) throw new Error("locked");
  const rows = candidates.filter(row => !children.has(row.nativeId));
  const sourceFor = row => ({ home, row: { ...row }, log: logs.get(row.nativeId), workspace: file, segments, fileDb,
    cacheFile: path.join(cacheDir, row.nativeId + ".json"), registrySignature: registry.signature, segmentSignature: stamp });
  if (wantedId) {
    const found = rows.find(row => row.nativeId === wantedId);
    return found && sourceFor(found);
  }
  if (discover) {
    for (const { directory, at } of rows) {
      if (matchesIndexFolder(page, query, directory)) directories.set(directory, Math.max(directories.get(directory) || 0, at));
    }
  }
  const items = discover ? Array.from(directories, ([directory, at]) => ({ directory, at })) : rows;
  items.sort((a, b) => b.at - a.at || (a.nativeId ?? a.directory).localeCompare(b.nativeId ?? b.directory));
  const limit = discover ? folderBatchSize(page) : SOURCE_LIMIT;
  const visible = items.slice(offset, offset + limit);
  if (!discover) for (const row of visible) sources.set(row, sourceFor(row));
  return { [discover ? "directories" : "rows"]: visible, more: items.length > offset + limit };
}
