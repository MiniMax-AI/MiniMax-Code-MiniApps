/** Read DSH's optional SQLite v3 segment store without opening a host Session.
 * Host read-open can import JSONL or thaw archives. A board scan must do neither.
 * All SQLite work happens in the session read workers, in short read snapshots.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { decodeSessionFrame } from "./session-frame.mjs";
import { validSessionId } from "./http.mjs";

const APPLICATION_ID = 0x44535043;
const MAX_EVENTS = 500_000;
const MAX_HEADER = 64 * 1024;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const HEADER_KEYS = new Set(["id", "version", "createdAt", "isSeeded", "cwd", "parentSession", "origin", "delegationDepth", "agentPreset"]);
const HEADS = `SELECT h.session_id, h.head_segment_uuid, h.event_count, h.inherited_count,
  CASE WHEN octet_length(h.header) <= ${MAX_HEADER} THEN h.header END AS header,
  s.last_event_time, c.segment_id AS cold
  FROM session_heads h LEFT JOIN session_summary s USING (session_id)
  LEFT JOIN cold_segments c ON c.segment_id = h.head_segment_id`;

function invalid() { throw new Error("invalid-sqlite-session"); }
function snapshot(file, read) {
  let db;
  try {
    if (!fs.lstatSync(path.dirname(file)).isDirectory() || !fs.lstatSync(file).isFile()) invalid();
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    db = new DatabaseSync(file, { readOnly: true });
    db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=250; BEGIN");
    if (db.prepare("PRAGMA application_id").get().application_id !== APPLICATION_ID ||
        db.prepare("PRAGMA user_version").get().user_version !== 3) invalid();
    return read(db);
  } catch (error) {
    // Do not include DB paths, SQLite messages or payload fragments in diagnostics.
    if (error?.message === "session-log-too-large") throw error;
    throw Object.assign(new Error("sqlite-session-unavailable"), { retryableRead: true });
  } finally { db?.close(); }
}

export function segmentRoute(id) {
  return createHash("sha256").update(id).digest("hex") + ".json";
}

function decodeHead(file, row) {
  const id = row.session_id;
  if (!validSessionId(id) || !row.head_segment_uuid || row.cold !== null || !row.header ||
      !Number.isSafeInteger(row.event_count) || row.event_count < 0 ||
      !Number.isSafeInteger(row.inherited_count) || row.inherited_count < 0 || row.inherited_count > row.event_count) invalid();
  const header = JSON.parse(row.header);
  if (header?.id !== id || header.version !== 4 || typeof header.isSeeded !== "boolean" ||
      Object.keys(header).some(key => !HEADER_KEYS.has(key)) ||
      (header.agentPreset !== undefined && typeof header.agentPreset !== "string") ||
      (!header.isSeeded && row.inherited_count) ||
      !Number.isSafeInteger(header.createdAt) || header.createdAt < 0 ||
      (header.cwd !== undefined && (typeof header.cwd !== "string" || !path.isAbsolute(header.cwd))) ||
      (header.parentSession !== undefined && (typeof header.parentSession !== "string" || !header.parentSession)) ||
      (header.origin !== undefined && !["side", "rewind", "subagent"].includes(header.origin)) ||
      (header.delegationDepth !== undefined && (!Number.isSafeInteger(header.delegationDepth) || header.delegationDepth < 0))) invalid();
  // DSH decodeHeader defaults missing depths before determining branch ancestry.
  header.delegationDepth ??= 0;
  const marker = path.join(path.dirname(file), segmentRoute(id));
  const stat = fs.lstatSync(marker, { throwIfNoEntry: false });
  if (stat) {
    if (!stat.isFile() || stat.size > MAX_HEADER) invalid();
    const route = JSON.parse(fs.readFileSync(marker, "utf8"));
    if (route.id !== id || route.database !== file || Object.keys(route).length !== 2) invalid();
  }
  // A commit precedes marker publication. The database already owns the ID.
  // DSH segments are immutable and events are append-only. WAL writes to
  // *other* sessions must not invalidate this session's AI verdict.
  const sigKey = "sqlite:" + createHash("sha256").update(JSON.stringify([
    row.head_segment_uuid, row.header, row.inherited_count, row.event_count, row.last_event_time,
  ])).digest("hex");
  return { id, header, sigKey, sig: { mtimeMs: row.last_event_time ?? header.createdAt } };
}

/** Unreadable/cold rows still shadow any old JSONL copy with the same ID. */
export function sqliteCatalog(file, routed) {
  return snapshot(file, db => {
    const rows = [], claims = new Set();
    let partial = false;
    for (const row of db.prepare(HEADS).iterate()) {
      if (typeof row.session_id !== "string") { partial = true; continue; }
      claims.add(segmentRoute(row.session_id));
      try { rows.push(decodeHead(file, row)); }
      catch { partial = true; }
    }
    for (const name of routed) if (!claims.has(name)) partial = true;
    return { rows, claims, partial };
  });
}

export function sqliteHasSession(file, id) {
  return snapshot(file, db => Boolean(db.prepare("SELECT 1 FROM sessions WHERE session_id=?").get(id)));
}

export function sqliteSignature(file, id) {
  return snapshot(file, db => decodeHead(file, db.prepare(HEADS + " WHERE h.session_id=?").get(id)).sigKey);
}

// The entire column must be one complete frame, even when two adjacent
// frames would concatenate into syntactically valid JSON.
export function compressedPayload(bytes, maxOutputLength) {
  const { buffer, end } = decodeSessionFrame(bytes, 0, maxOutputLength);
  if (end !== bytes.length) invalid();
  return utf8.decode(buffer);
}

export function readSqliteSession(file, id, maxStored, maxDecoded) {
  return snapshot(file, db => {
    const row = db.prepare(HEADS + " WHERE h.session_id=?").get(id);
    const head = decodeHead(file, row);
    if (row.event_count > MAX_EVENTS) throw new Error("session-log-too-large");
    // The view may need a temporary sort across shared segments. Bound
    // payload bytes before SQLite puts them in the sorter, in this snapshot.
    const size = db.prepare(`SELECT count(*) AS n, total(octet_length(type) + octet_length(data)
      + coalesce(octet_length(surface_op),0) + coalesce(octet_length(source_seqs),0)) AS bytes
      FROM session_events WHERE session_id=?`).get(id);
    if (size.n !== row.event_count) invalid();
    if (size.bytes > maxStored) throw new Error("session-log-too-large");
    const events = [{ type: "session", data: head.header }];
    let decoded = 0, cut;
    // session_events resolves shared parent prefixes and their exclusive cuts.
    const query = db.prepare("SELECT seq,type,time,codec,surface_op,source_seqs,data " +
      "FROM session_events WHERE session_id=? ORDER BY seq");
    for (const event of query.iterate(id)) {
      if (event.seq !== events.length - 1 || event.seq >= row.event_count ||
          !Number.isSafeInteger(event.time) || Math.abs(event.time) > 8.64e15 ||
          typeof event.type !== "string" || !event.type || event.type === "session") invalid();
      const bytes = event.data;
      if (!(event.codec === 0 && typeof bytes === "string") &&
          !(event.codec === 1 && bytes instanceof Uint8Array)) invalid();
      decoded += Buffer.byteLength(event.surface_op ?? "") + Buffer.byteLength(event.source_seqs ?? "") + Buffer.byteLength(event.type);
      if (decoded >= maxDecoded) throw new Error("session-log-too-large");
      const text = event.codec === 0 ? bytes : compressedPayload(bytes, maxDecoded - decoded);
      decoded += Buffer.byteLength(text);
      if (decoded > maxDecoded) throw new Error("session-log-too-large");
      const data = JSON.parse(text);
      if (event.type === "session/end-seed" && data?.inherited === true) cut = event.seq;
      const sourceEventSeqs = event.source_seqs === null ? undefined : JSON.parse(event.source_seqs);
      const surfaceOp = event.surface_op === null ? undefined :
        event.surface_op === "append" ? "append" : JSON.parse(event.surface_op);
      if (sourceEventSeqs !== undefined && (!Array.isArray(sourceEventSeqs) ||
          sourceEventSeqs.some(seq => !Number.isSafeInteger(seq) || seq < 0))) invalid();
      if (surfaceOp !== undefined && surfaceOp !== "append" &&
          (surfaceOp?.op !== "replace" || Object.keys(surfaceOp).length !== 3 || !Number.isSafeInteger(surfaceOp.startSeq) || surfaceOp.startSeq < 0 ||
           !Number.isSafeInteger(surfaceOp.endSeq) || surfaceOp.endSeq < surfaceOp.startSeq)) invalid();
      events.push({ type: event.type, seq: event.seq, time: event.time, data, sourceEventSeqs, surfaceOp });
    }
    if (events.length !== row.event_count + 1 || cut !== (head.header.isSeeded ? row.inherited_count : undefined)) invalid();
    return { ...head, events };
  });
}
