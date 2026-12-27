// MiniMax local-runtime-v2 keeps display messages separate from model history.
// Only open its fixed SQLite index. In particular, raw messages.jsonl can
// contain injected context even inside what looks like the user's own prompt.
import fs from "node:fs";
import { minimaxAdapter } from "./minimax-source.mjs";
import { indexDirectory, validSourceId } from "./source-records.mjs";

const MAX_MESSAGE_BYTES = 512 * 1024;
const MAX_TEXT_BYTES = 128 * 1024;
const MAX_TURNS = 100;
const MAX_HISTORY_ROWS = 4096;
const MAX_HISTORY_BYTES = 32 * 1024 * 1024;
const MAX_MESSAGE_CHARS = 65536;
const MAX_HISTORY_CHARS = 512 * 1024;
const fail = reason => { throw new Error(reason); };

// Do not accept a view, computed fields, or a new account / visibility schema.
function verifyTable(db, table, primary, columns) {
  const info = db.prepare("SELECT type FROM pragma_table_list WHERE schema='main' AND name=?").get(table);
  if (info?.type !== "table") fail("unsupported");
  const allowed = new Set(columns.split(" "));
  for (const col of db.prepare("SELECT name, pk, hidden FROM pragma_table_xinfo(?)").all(table)) {
    if (col.hidden || col.pk !== Number(col.name === primary) || !allowed.has(col.name)) fail("unsupported");
  }
}

function verifySession(db, row) {
  minimaxAdapter.schema(db);
  db.function("index_directory", { deterministic: true }, indexDirectory);
  const session = db.prepare(`SELECT s.status, s.created_at_ms,
      CASE WHEN typeof(s.title)='text' THEN substr(s.title,1,160) END AS title
    FROM ${minimaxAdapter.table} WHERE s.session_id=? COLLATE BINARY AND s.workspace_dir=? COLLATE BINARY
    AND s.updated_at_ms=? AND ${minimaxAdapter.visible}`).get(row.nativeId, row.directory, row.at);
  if (!session || (session.title?.trim().slice(0, 160) || row.nativeId) !== row.title) fail("changed");
  if (session.status !== "idle") fail("incomplete");
  return session.created_at_ms;
}

// Never select "the most recent successful turn": an unfinished / failed
// admission may have no display rows yet. accepted_sequence is host order.
function selectedTurns(db, row, createdAt, history) {
  verifyTable(db, "local_runtime_turn_ingress", "turn_id",
    "turn_id session_id source client_request_id claim_id claim_source queue_item_ids_json input_json status " +
    "accepted_at_ms accepted_sequence completed_at_ms queue_acknowledged_at_ms input_digest input_metadata_json");
  const turns = db.prepare(`SELECT CASE WHEN octet_length(turn_id)<=160 THEN turn_id END AS turn_id,
      status='completed' AS completed, accepted_at_ms, completed_at_ms, accepted_sequence,
      CASE WHEN source='turn' AND (claim_source IS NULL OR claim_source='api')
        AND octet_length(input_metadata_json)<=65536 AND json_valid(input_metadata_json) THEN
        json_extract(input_metadata_json,'$.source')='api'
        AND json_type(input_metadata_json,'$.foreground')='true'
        AND json_type(input_metadata_json,'$.hasContent')='true' END AS interactive
    FROM local_runtime_turn_ingress WHERE session_id=? COLLATE BINARY
    ORDER BY accepted_sequence DESC NULLS FIRST LIMIT ?`).all(row.nativeId, history ? MAX_TURNS + 1 : 2);
  if (!turns[0]?.completed) fail("incomplete");
  if (turns.length > MAX_TURNS) fail("oversize");
  // The sequence is global to the database. Gaps between sessions are valid.
  const selected = history ? turns : turns.slice(0, 1);
  for (const [i, turn] of selected.entries()) {
    if (!turn.completed) fail("incomplete");
    if (!turn.interactive || !validSourceId(turn.turn_id) ||
        !Number.isSafeInteger(turn.accepted_sequence) || turn.accepted_sequence < 1 ||
        turn.accepted_sequence === turns[i + 1]?.accepted_sequence) fail("unsupported");
    if (!Number.isSafeInteger(turn.accepted_at_ms) || !Number.isSafeInteger(turn.completed_at_ms) ||
        turn.accepted_at_ms < createdAt || turn.accepted_at_ms > row.at ||
        turn.completed_at_ms < turn.accepted_at_ms ||
        (i && turn.completed_at_ms > turns[i - 1].accepted_at_ms)) fail("incomplete");
  }
  return selected.reverse();
}

// A complete history needs a one-to-one match between admissions and
// contiguous display groups. A fork may copy display rows without ingress.
// Inspect routing metadata only, never materialize intermediate messages.
function historyGroups(db, id, turns) {
  const rows = db.prepare(`SELECT id, created_at_ms, octet_length(data_json) AS bytes,
      CASE WHEN octet_length(turn_id)<=160 THEN turn_id END AS turn_id,
      CASE WHEN typeof(msg_id)='text' AND octet_length(msg_id)<=256 THEN msg_id END AS msg_id,
      CASE WHEN octet_length(data_json)<=? AND json_valid(data_json)
        AND source_context_json IS NULL AND (source IS NULL OR source='api')
        THEN CASE WHEN json_type(data_json,'$.forkOrigin') IS NULL
          AND json_type(data_json,'$.sourceContext') IS NULL AND json_type(data_json,'$.error') IS NULL
          AND coalesce(json_extract(data_json,'$.turnId'),turn_id)=turn_id
          AND coalesce(json_extract(data_json,'$.turn_id'),turn_id)=turn_id
          AND coalesce(json_extract(data_json,'$.finish_reason'),'') IN ('','stop','tool_calls','tool_use')
          AND json_extract(data_json,'$.role')=role THEN CASE
            WHEN role='user' THEN 'user'
            WHEN role='assistant' AND json_extract(data_json,'$.finish_reason')='stop' THEN 'final'
            WHEN role IN ('tool','tool_result','system') OR (role='assistant' AND
              (json_extract(data_json,'$.finish_reason') IN ('tool_calls','tool_use') OR
               json_type(data_json,'$.tool_calls')='array' OR json_extract(data_json,'$.msg_type')<>1))
              THEN 'internal'
          END END END AS kind
    FROM local_runtime_message_rows WHERE session_id=? COLLATE BINARY ORDER BY id LIMIT ?`)
    .iterate(MAX_MESSAGE_BYTES, id, MAX_HISTORY_ROWS + 1);
  const groups = [], seen = new Set();
  let group, lastTime = 0, bytes = 0;
  for (const msg of rows) {
    bytes += msg.bytes;
    if (seen.size >= MAX_HISTORY_ROWS || msg.bytes > MAX_MESSAGE_BYTES || bytes > MAX_HISTORY_BYTES) fail("oversize");
    if (!msg.kind || !msg.msg_id || seen.has(msg.msg_id) || !Number.isSafeInteger(msg.id) || msg.id < 1 ||
        !Number.isSafeInteger(msg.created_at_ms) || msg.created_at_ms < lastTime) fail("incomplete");
    seen.add(msg.msg_id);
    lastTime = msg.created_at_ms;
    if (msg.kind === "user") {
      if (group && !group.reply) fail("incomplete");
      group = { request: msg.id };
      groups.push(group);
    }
    const turn = turns[groups.length - 1];
    if (!turn || group.reply || msg.turn_id !== turn.turn_id ||
        lastTime < turn.accepted_at_ms || lastTime > turn.completed_at_ms) fail("incomplete");
    if (msg.kind === "final") group.reply = msg.id;
  }
  if (groups.length !== turns.length || !group?.reply) fail("incomplete");
  return groups;
}

// Single-turn reads only inspect the most recent user and last display
// record. History uses verified primary keys from the same SQLite snapshot.
function displayQuery(db, where) {
  return db.prepare(`WITH last AS (
      SELECT msg_id, role, turn_id, created_at_ms, source, source_context_json, data_json
      FROM local_runtime_message_rows WHERE session_id=? COLLATE BINARY ${where} ORDER BY id DESC LIMIT 1
    )
    SELECT created_at_ms, role, turn_id, octet_length(data_json) AS bytes,
      CASE WHEN octet_length(data_json)<=? AND json_valid(data_json)
        THEN json_extract(data_json,'$.query_key') END AS query_key,
      CASE WHEN role=? AND turn_id=? COLLATE BINARY AND source='api' AND source_context_json IS NULL
       AND typeof(data_json)='text' AND octet_length(data_json)<=? AND json_valid(data_json) THEN
        CASE WHEN json_extract(data_json,'$.role')=role AND json_extract(data_json,'$.source')='api'
          AND json_extract(data_json,'$.msg_id')=msg_id
          AND json_extract(data_json,'$.timestamp')=created_at_ms
          AND json_extract(data_json,'$.turnId')=turn_id
          AND coalesce(json_extract(data_json,'$.turn_id'),turn_id)=turn_id
          AND json_extract(data_json,'$.msg_type')=1 AND json_type(data_json,'$.msg_content')='text'
          AND json_type(data_json,'$.origin') IS NULL AND json_type(data_json,'$.sourceContext') IS NULL
          AND json_type(data_json,'$.forkOrigin') IS NULL AND json_type(data_json,'$.kind') IS NULL
          AND json_type(data_json,'$.displayKind') IS NULL AND json_type(data_json,'$.delivered_as') IS NULL
          AND instr(json_extract(data_json,'$.msg_content'),char(0))=0
          AND coalesce(json_extract(data_json,'$.hidden'),0)=0
          AND coalesce(json_extract(data_json,'$.display'),1)=1
          AND json_type(data_json,'$.tool_calls') IS NULL AND json_type(data_json,'$.error') IS NULL
          AND (role='user' OR json_extract(data_json,'$.finish_reason')='stop')
        THEN json_extract(data_json,'$.msg_content') END END AS text FROM last`);
}

function displayText(query, id, role, turn, position) {
  const row = query.get(id, ...(position ? [position] : []), MAX_MESSAGE_BYTES, role, turn.turn_id, MAX_MESSAGE_BYTES);
  if (row?.bytes > MAX_MESSAGE_BYTES) fail("oversize");
  if (!row || row.role !== role || row.turn_id !== turn.turn_id || !Number.isSafeInteger(row.created_at_ms) ||
      row.created_at_ms < turn.accepted_at_ms || row.created_at_ms > turn.completed_at_ms ||
      typeof row.text !== "string" || !row.text.trim()) fail("incomplete");
  if (position ? row.text.length > MAX_MESSAGE_CHARS : Buffer.byteLength(row.text) > MAX_TEXT_BYTES) fail("oversize");
  if (/<\/?(?:think(?:ing)?|reasoning|tool_call|tool_result|system-reminder)\b/i.test(row.text)) fail("unsupported");
  if (row.text.trimStart().startsWith("{")) {
    let body;
    try { body = JSON.parse(row.text); } catch { /* prose */ }
    if (body?.eventType) fail("unsupported");
  }
  return { text: row.text.trim(), at: row.created_at_ms, query: row.query_key };
}

function readPairs(db, row, history) {
  const turns = selectedTurns(db, row, verifySession(db, row), history);
  verifyTable(db, "local_runtime_message_rows", "id",
    "id session_id msg_id role turn_id source source_context_json created_at_ms data_json");
  const groups = history ? historyGroups(db, row.nativeId, turns) : [];
  if (!history) {
    const users = db.prepare(`SELECT id FROM local_runtime_message_rows WHERE session_id=? COLLATE BINARY
      AND turn_id=? COLLATE BINARY AND role='user' LIMIT 2`).all(row.nativeId, turns[0].turn_id);
    if (users.length !== 1) fail("incomplete");
  }
  const byPosition = history && displayQuery(db, "AND id=?");
  const lastResponse = byPosition || displayQuery(db, "");
  const lastRequest = byPosition || displayQuery(db, "AND role='user'");
  let total = 0;
  return turns.map((turn, i) => {
    const reply = displayText(lastResponse, row.nativeId, "assistant", turn, groups[i]?.reply);
    const request = displayText(lastRequest, row.nativeId, "user", turn, groups[i]?.request);
    if (request.at > reply.at || request.query !== reply.query) fail("incomplete");
    total += request.text.length + reply.text.length;
    if (total > MAX_HISTORY_CHARS) fail("oversize");
    return { request: request.text, reply: reply.text };
  });
}

function readSnapshot(row, { home, env }, history) {
  if (row?.tool !== "minimax" || !validSourceId(row.nativeId) || !indexDirectory(row.directory) ||
      !Number.isSafeInteger(row.at) || row.at <= 0) fail("changed");
  try {
    const file = minimaxAdapter.file(home, env);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1) fail("unsupported");
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      db.exec("PRAGMA busy_timeout=1500; PRAGMA query_only=ON; PRAGMA trusted_schema=OFF");
      const revision = db.prepare("PRAGMA data_version");
      const before = revision.get().data_version;
      db.exec("BEGIN");
      const pairs = readPairs(db, row, history);
      db.exec("COMMIT");
      if (before !== revision.get().data_version) fail("changed");
      const after = fs.lstatSync(file);
      if (stat.ino !== after.ino || stat.dev !== after.dev || !after.isFile()) fail("changed");
      return pairs;
    } finally { db.close(); }
  } catch (error) {
    if (error.code === "ENOENT") fail("missing");
    if (["changed", "incomplete", "oversize"].includes(error.message)) throw error;
    fail("unsupported");
  }
}

export function readMiniMaxTranscript(row, options) {
  return readSnapshot(row, options, false)[0];
}

export function readMiniMaxHistory(row, options) {
  return readSnapshot(row, options, true);
}
