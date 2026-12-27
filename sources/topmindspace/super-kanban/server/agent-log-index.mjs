// Worker-only metadata projection for user-selected pi and Grok Build indexes.
// Filenames and storage details never become board records or action tokens.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { indexDirectory, matchesIndexFolder, sourcePlaceholder } from "./source-records.mjs";
import { readTranscriptRow } from "./antigravity-transcript.mjs";

export const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const piName = /^(\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z)_([a-z\d](?:[\w.-]*[a-z\d])?)\.jsonl$/i;
const piGroup = dir => "--" + dir.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-") + "--";
const fail = reason => { throw new Error(reason); };
const stamp = s => [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs, s.nlink].join("/");
const positive = n => Number.isSafeInteger(n) && n > 0;
const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });
const title = value => typeof value === "string" ?
  value.replace(/[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, " ").trim().slice(0, 160) : "";
function sessionName(value, raw, directory) {
  const text = title(value);
  // The Mini App intentionally conceals both the original ID and path.
  // An upstream fallback label can equal either, not our scoped key.
  return text === raw.slice(0, 160) || text === directory.slice(0, 160) ? "" : text;
}
const cleanDir = value => {
  const dir = indexDirectory(value);
  return dir && !/[\x00-\x1f\x7f\ufffd]/.test(value) && dir === value ? dir : null;
};
const decoder = new TextDecoder("utf-8", { fatal: true });
function json(bytes) {
  try { return readTranscriptRow(decoder.decode(bytes)); } catch { return null; }
}
function utc(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(value)) return;
  const at = Date.parse(value);
  if (positive(at) && new Date(at).toISOString().slice(0, 19) === value.slice(0, 19)) return at;
}

// Both CLIs support caller-chosen session IDs. A directory is part of their
// identity, even when two paths map to the same lossy folder name. Include
// creation time for reused IDs. Both Grok formats use epoch milliseconds
// here so a migration that preserves the creation instant keeps its card.
function key(dir, id, created) {
  return id.slice(0, 135) + "." + createHash("sha256")
    .update(JSON.stringify([dir, id, created])).digest("hex").slice(0, 24);
}

export function logFolder(base, ...parts) {
  let folder = indexDirectory(base);
  if (!folder || folder === path.parse(folder).root) fail("unsupported");
  for (const part of ["", ...parts]) {
    folder = path.join(folder, part);
    const info = stat(folder);
    if (!info) return;
    if (!info.isDirectory() || info.isSymbolicLink()) fail("unsupported");
  }
  return folder;
}

// Reject hardlinks, pipes and redirects even if the file changed between
// opendir and open. A torn read can't become a previously completed turn.
function withLog(file, read) {
  const before = fs.lstatSync(file);
  if (!before.isFile() || before.nlink !== 1) fail("unsupported");
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    if (stamp(fs.fstatSync(fd)) !== stamp(before)) fail("changed");
    const result = read(before, (start, size) => {
      const bytes = Buffer.alloc(size);
      if (fs.readSync(fd, bytes, 0, size, start) !== size) fail("changed");
      return bytes;
    });
    if (stamp(fs.fstatSync(fd)) !== stamp(before) || stamp(fs.lstatSync(file)) !== stamp(before)) fail("changed");
    return result;
  } finally { fs.closeSync(fd); }
}

function piInfo(file, raw, created, group, directory, budget, intake) {
  return withLog(file, (info, read) => {
    const { size, mtimeMs } = info;
    const window = 64 * 1024;
    const first = read(0, budget(Math.min(window, size)));
    const end = first.indexOf(10);
    if (end < 0) return;
    const h = json(first.subarray(0, end));
    const dir = cleanDir(h?.cwd);
    if (!dir || (group && piGroup(dir) !== group) || (directory && dir !== directory) ||
        h.type !== "session" || h.version !== 3 || h.id !== raw || h.parentSession != null ||
        !utc(h.timestamp) || h.timestamp.replace(/[:.]/g, "-") !== created ||
        Object.keys(h).some(k => !["type", "id", "version", "timestamp", "cwd", "parentSession"].includes(k))) return;
    let name = "", activity, last;
    function scan(bytes, start) {
      for (let cursor = start; cursor < bytes.length;) {
        const next = bytes.indexOf(10, cursor);
        if (next < 0) break;
        const line = bytes.subarray(cursor, next);
        cursor = next + 1;
        if (!line.includes('"session_info"') && !line.includes('"message"')) continue;
        const item = json(line);
        if (item?.type === "session_info" && typeof item.id === "string" &&
            Object.keys(item).every(k => ["type", "name", "id", "parentId", "timestamp"].includes(k))) name = sessionName(item.name, raw, dir);
        const message = item?.message;
        if (item?.type === "message" && ["user", "assistant"].includes(message?.role) &&
            (typeof message.content === "string" || Array.isArray(message.content)) &&
            ![item, message, item._meta, message._meta].some(notMain)) {
          const at = message.timestamp ?? utc(item.timestamp);
          if (positive(at)) activity = Math.max(activity || 0, at);
        }
      }
    }
    if (size <= window * 2) {
      // A single message can cross both window boundaries. Read the
      // overlap once and parse the complete record, including split UTF-8.
      const bytes = size <= window ? first : Buffer.concat([first, read(window, budget(size - window))]);
      last = bytes.at(-1);
      scan(bytes, end + 1);
    } else {
      scan(first, end + 1);
      // Start only at a real line boundary. Do not use an older head clock
      // to admit a copied file or an activity outside the consent window.
      const tail = read(size - window - 1, budget(window + 1));
      last = tail.at(-1);
      const newline = tail.indexOf(10);
      activity = undefined;
      if (newline >= 0) scan(tail, newline + 1);
    }
    if (intake && (!activity || last !== 10)) return;
    if (!activity && size <= window * 2) return;
    return { directory: dir, id: key(dir, raw, created), at: activity || Math.floor(mtimeMs), title: name,
      log: { source: "pi", raw, file, timestamp: h.timestamp, stamp: stamp(info) } };
  });
}

function metadata(file, budget) {
  return withLog(file, ({ size }, read) => {
    if (size > 256 * 1024) fail("oversize");
    return json(read(0, budget(size)));
  });
}

// Grok Build stores an oversized encoded cwd in a .cwd sidecar beside
// the sessions. It must agree with summary.info.cwd. The contents are
// only an identity for comparison, never a path to open or traverse.
function longGrokDirectory(folder, budget) {
  return withLog(path.join(folder, ".cwd"), ({ size }, read) => {
    if (!size || size > 16 * 1024) return;
    let text;
    const bytes = read(0, budget(size));
    try { text = decoder.decode(bytes); } catch { return; }
    const dir = cleanDir(text.replace(/\r?\n$/, ""));
    if (dir && encodeURIComponent(dir).length > 255) return dir;
  });
}

// A child/hidden flag on either the outer descriptor or its contents must
// not create activity for intake, even if the transcript would later fail.
function notMain(item) {
  return item != null && (typeof item !== "object" || Array.isArray(item) ||
    item.parent_session_id != null || item.parentSessionId != null || item.session_kind != null || item.sessionKind != null ||
    item.forked_at != null || item.fork_context_source != null || item.fork_parent_prompt_id != null || item.inherited_prefix_len ||
    item.subagentId || item.subagent_id || item.subagent_depth || item.parentToolCallId || item.parent_tool_call_id ||
    item.hidden || item.isHidden || item.is_hidden || item.internal || item.isInternal || item.is_internal ||
    item.isSidechain || item.is_sidechain || item.hideFromScrollback || item.hide_from_scrollback ||
    item.synthetic || item.isSynthetic || item.is_synthetic || item.syntheticPrompt || item.synthetic_prompt ||
    item.isMeta || item.is_meta || item.ignored || item.isIgnored || item.is_ignored ||
    item.visible === false || item.isVisible === false || item.is_visible === false ||
    item.is_archived || item.isArchived || item.archived || item.deleted || item.is_deleted ||
    item.isDeleted || item.is_background || item.isBackground);
}

function grokInfo(folder, raw, directory, budget) {
  const row = metadata(path.join(folder, "summary.json"), budget);
  if (!row || row.info?.id !== raw || cleanDir(row.info.cwd) !== directory ||
      [row, row.info, row._meta, row.info._meta].some(notMain) ||
      (row.chat_format_version != null && row.chat_format_version !== 1) || !positive(row.num_messages)) return;
  const created = utc(row.created_at), updated = utc(row.updated_at);
  const at = row.last_active_at == null ? updated : utc(row.last_active_at);
  if (!created || !updated || !at || at < created || updated < created) return;
  const file = path.join(folder, "updates.jsonl");
  const info = stat(file);
  if (!info?.isFile() || !info.size || info.nlink !== 1) return;
  return { directory, id: key(directory, raw, created), at, title: sessionName(row.generated_title, raw, directory),
    log: { source: "grok", raw, file, stamp: stamp(info), count: row.num_messages } };
}

// Grok 2.x root mirrors can retain a rewound answer and omit end markers.
// Only project verified metadata. Never read usage, SQLite blobs or mirrors.
function hostInfo(host, folder, raw, budget) {
  const row = metadata(path.join(folder, "meta.json"), budget);
  if (!row || row.schemaVersion !== 1 || row.sessionId !== raw || row.origin !== "host-native" ||
      row.isArchived !== false || [row, row._meta].some(notMain) ||
      !Array.isArray(row.workspacePaths) || row.workspacePaths.length !== 1 ||
      !positive(row.createdAtMs) || !positive(row.updatedAtMs) || row.updatedAtMs < row.createdAtMs) return;
  const directory = cleanDir(row.workspacePaths[0]);
  if (!directory || !title(row.title) || ["grok-headless", "grok-trust-headless", "grok-fork",
    "grok-fork-created-at", "grok-side-question", "grok-unopened-fork"].some(name => stat(path.join(folder, name)))) return;
  const depths = logFolder(host, "grok-task-depths");
  if (depths && stat(path.join(depths, raw))) return;
  return { directory, id: key(directory, raw, row.createdAtMs), at: row.updatedAtMs, title: sessionName(row.title, raw, directory) };
}

export function agentLogRows({ tool, home, env, directory, matchDirectories, since, until, linkedIds, includeId,
  matchesText, page, matchOnly, partial, intake, limit }) {
  const pi = tool === "pi";
  // pi's explicit session directory is flat, without an encoded cwd
  // subdirectory. It replaces the default store, even when empty.
  const flat = pi && env.PI_CODING_AGENT_SESSION_DIR;
  const conf = flat || (pi ? env.PI_CODING_AGENT_DIR : env.GROK_HOME);
  const base = conf ? logFolder(conf) : logFolder(home, ...(pi ? [".pi", "agent"] : [".grok"]));
  if (!base) fail("missing");
  const sessions = flat ? base : logFolder(base, "sessions");
  const host = !pi && logFolder(base, "agent-host", "sessions");
  if (!sessions && !host) fail("missing");
  const targets = matchDirectories && new Set(matchDirectories);
  const wanted = directory ? [directory] : matchDirectories;
  const groups = pi && wanted && new Set(wanted.map(piGroup));
  const checkLong = !pi && (!wanted || wanted.some(dir => encodeURIComponent(dir).length > 255));
  const wantedDir = dir => dir && (!directory || directory === dir) && (!targets || targets.has(dir));
  const rows = [], dirs = new Map(), seen = new Set();
  let entries = 0, bytes = 0;
  const budget = size => {
    if ((bytes += size) > 128 * 1024 * 1024) fail("oversize");
    return size;
  };
  const accept = id => (!linkedIds || linkedIds.has(id)) && includeId(id);
  // Grok stores the clock inside the metadata file. Use the directory UUID
  // only to avoid opening unrelated records, then verify the complete key.
  const linkedGrokIds = !pi && linkedIds && new Set([...linkedIds].map(id => id.replace(/\.[a-f0-9]{24}$/, "")));
  const keep = record => {
    if (!record || !accept(record.id)) return;
    const dir = record.directory;
    if (!wantedDir(dir)) return;
    if (seen.has(record.id)) fail("incompatible");
    seen.add(record.id);
    if (record.at < since || record.at > until) return;
    if (directory) {
      const fallback = !record.title;
      if (fallback) record.title = sourcePlaceholder(tool, record.id);
      if (matchesText(record.id, record.title, fallback)) rows.push({ ...record, titleFallback: fallback });
    } else if (matchesIndexFolder(page, String(page?.query || "").toLowerCase(), dir)) {
      dirs.set(dir, Math.max(dirs.get(dir) || 0, record.at));
    }
  };
  function inspect(isGroup, visit, entry) {
    if (++entries > 50000) fail("oversize");
    try { visit(entry); }
    catch (error) {
      if (["ENOENT", "ELOOP"].includes(error.code) || error.message === "unsupported") return;
      if (!partial || (isGroup && !partial.folders) || !["EACCES", "EPERM"].includes(error.code)) throw error;
      partial.denied = true;
    }
  }
  function walk(folder, isGroup, visit) {
    const handle = fs.opendirSync(folder);
    try {
      for (let item; (item = handle.readSync());) {
        inspect(isGroup, visit, item);
        if ((matchOnly && rows.length) || (targets && dirs.size === targets.size)) break;
      }
    } finally { handle.closeSync(); }
  }
  function piFile(folder, group, entry) {
    if (!entry.isFile()) return;
    const match = piName.exec(entry.name);
    if (!match || (directory && !accept(key(directory, match[2], match[1])))) return;
    keep(piInfo(path.join(folder, entry.name), match[2], match[1], group, directory, budget, intake));
  }
  function grokSessions(parent, cwd) {
    function visit(raw) {
      if (!uuid.test(raw)) return;
      // A newer host record, including an archived one, shadows its legacy
      // copy. Do not fall back to stale ACP content after a migration.
      if (cwd && host && stat(path.join(host, raw))) return;
      const folder = logFolder(parent, raw);
      if (folder) keep(cwd ? grokInfo(folder, raw, cwd, budget) : hostInfo(path.dirname(host), folder, raw, budget));
    }
    // A linked refresh knows the exact UUIDs. Avoid enumerating every
    // sibling session, even when a project has years of unlinked history.
    if (linkedGrokIds) {
      for (const raw of linkedGrokIds) inspect(false, visit, raw);
    } else walk(parent, false, entry => { if (entry.isDirectory()) visit(entry.name); });
  }
  if (host) grokSessions(host);
  if (flat) walk(sessions, false, item => piFile(sessions, null, item));
  else if (sessions && !(matchOnly && rows.length)) walk(sessions, true, item => {
    if (!item.isDirectory()) return;
    const group = item.name;
    let cwd;
    if (pi) {
      if (!group.startsWith("--") || !group.endsWith("--") || (groups && !groups.has(group))) return;
    } else {
      try { cwd = cleanDir(decodeURIComponent(group)); } catch { return; }
      if (cwd ? !wantedDir(cwd) : !checkLong) return;
    }
    const folder = logFolder(sessions, group);
    if (!folder) return;
    if (!pi && !cwd) {
      cwd = longGrokDirectory(folder, budget);
      if (!wantedDir(cwd)) return;
    }
    if (pi) walk(folder, false, entry => piFile(folder, group, entry));
    else grokSessions(folder, cwd);
  });
  const items = directory ? rows : [...dirs].map(([directory, at]) => ({ directory, at }));
  const offset = page?.offset || 0;
  return items.sort((a, b) => b.at - a.at || (a.id || a.directory).localeCompare(b.id || b.directory))
    .slice(offset, linkedIds ? undefined : offset + limit + 1);
}

export function selectedLog(row, { home, env }) {
  const rows = agentLogRows({ home, env, tool: row.tool, directory: row.directory,
    since: row.at, until: row.at, linkedIds: new Set([row.nativeId]), includeId: () => true, matchesText: () => true });
  if (rows.length !== 1 || rows[0].title !== row.title) fail("changed");
  if (!rows[0].log) fail("unsupported");
  return rows[0].log;
}
export function readLogText({ file, stamp: expected }) {
  return withLog(file, (info, read) => {
    if (expected && stamp(info) !== expected) fail("changed");
    if (info.size > 16 * 1024 * 1024) fail("oversize");
    const bytes = read(0, info.size);
    if (bytes.at(-1) !== 10) fail("incomplete");
    let count = 0;
    for (const byte of bytes) if (byte === 10 && ++count > 30000) fail("oversize");
    let text;
    try { text = decoder.decode(bytes); } catch { fail("incomplete"); }
    if (text.slice(0, -1).split(/\r?\n/).some(line => !line.trim())) fail("incomplete");
    return text;
  });
}
