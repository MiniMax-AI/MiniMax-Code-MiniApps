// Explicit, single-session reads in the source worker. Inputs are server-side
// index rows. Do not follow links supplied by chats, execute clients or accept
// a filename from the page. Failure never falls back to an older answer.
import fs from "node:fs";
import path from "node:path";
import { sqliteAdapters } from "./sqlite-adapters.mjs";
import { indexDirectory, validSourceId } from "./source-records.mjs";

const UUID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const WINDOW = 4 * 1024 * 1024;
const MAX_HISTORY_BYTES = 16 * 1024 * 1024;
const MAX_HISTORY_TEXT = 512 * 1024;
const MAX_TURNS = 100;
const MAX_TEXT = 65536;
const fail = (reason = "incomplete") => { throw new Error(reason); };
const record = value => value && typeof value === "object" && !Array.isArray(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
// Formats put visibility flags on different envelopes, messages and blocks.
// Check all applicable levels before considering any text in either mode.
const hidden = value => value && (value.hidden || value.isHidden || value.internal || value.isInternal ||
  value.synthetic || value.isSynthetic || value.isMeta || value.ignored || value.isIgnored ||
  value.visible === false || value.isVisible === false || value.display === false);
const different = (given, expected) => given != null && given !== expected;
function pair(request, reply) {
  if (![request, reply].every(v => typeof v === "string" && v.trim() && !v.includes("\0"))) fail();
  if (request.length > MAX_TEXT || reply.length > MAX_TEXT) fail("oversize");
  return { request: request.trim(), reply: reply.trim() };
}
function historyBuffer() {
  const turns = [];
  let length = 0, bytes = 0;
  return {
    turns,
    account(size) {
      if (!positive(size) || (bytes += size) > MAX_HISTORY_BYTES) fail("oversize");
    },
    add(turn) {
      length += turn.request.length + turn.reply.length;
      if (turns.length >= MAX_TURNS || length > MAX_HISTORY_TEXT) fail("oversize");
      turns.push(turn);
    },
  };
}

function folder(root, ...children) {
  let dir = indexDirectory(root);
  if (!dir || dir === path.parse(dir).root || !fs.lstatSync(dir).isDirectory()) fail("unsupported");
  for (const child of children) {
    dir = path.join(dir, child);
    if (!fs.lstatSync(dir).isDirectory()) fail("unsupported");
  }
  return dir;
}
function ordinary(stat) {
  if (!stat?.isFile() || stat.nlink !== 1) fail("unsupported");
  return stat;
}
const stamp = stat => [stat.dev, stat.ino, stat.size, stat.ctimeMs, stat.mtimeMs].join("/");
function readChunk(fd, start, end) {
  const bytes = Buffer.alloc(end - start);
  if (fs.readSync(fd, bytes, 0, bytes.length, start) !== bytes.length) fail("changed");
  return bytes;
}
function* records(bytes) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let offset = 0, count = 0;
  while (offset < bytes.length) {
    const end = bytes.indexOf(10, offset);
    if (end < 0) fail();
    if (++count > 30000) fail("oversize");
    if (end > offset) {
      let row;
      try { row = JSON.parse(decoder.decode(bytes.subarray(offset, end))); } catch { fail(); }
      if (!record(row) || typeof row.type !== "string") fail();
      yield row;
    }
    offset = end + 1;
  }
}

// Only a last-turn read may use the tail window. A history request either
// parses the entire file, including its identity prefix, or fails.
function log(file, row, origin, parse, history) {
  const stat = ordinary(fs.lstatSync(file));
  if (history && stat.size > MAX_HISTORY_BYTES) fail("oversize");
  if (row.tool === "claude" && Math.floor(stat.mtimeMs) !== row.at) fail("changed");
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    if (stamp(stat) !== stamp(fs.fstatSync(fd))) fail("changed");
    const head = readChunk(fd, 0, history ? stat.size : Math.min(WINDOW, stat.size));
    origin(records(head), row);
    let tail = head;
    if (stat.size > head.length) {
      const chunk = readChunk(fd, stat.size - WINDOW - 1, stat.size);
      const newline = chunk.indexOf(10);
      if (newline < 0) fail("oversize");
      tail = chunk.subarray(newline + 1);
    }
    const output = parse(records(tail), row, history);
    if (stamp(stat) !== stamp(fs.fstatSync(fd)) || stamp(stat) !== stamp(fs.lstatSync(file))) fail("changed");
    return output;
  } finally { fs.closeSync(fd); }
}

export { sqlite as readTranscriptDatabase };
function sqlite(file, tables, read) {
  const before = stamp(ordinary(fs.lstatSync(file)));
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    const stat = fs.lstatSync(file + suffix, { throwIfNoEntry: false });
    if (stat) ordinary(stat);
  }
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout=1000; PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; BEGIN");
    for (const name of tables) {
      if (db.prepare("SELECT type FROM pragma_table_list WHERE schema='main' AND name=?").get(name)?.type !== "table" ||
          db.prepare("SELECT 1 FROM pragma_table_xinfo(?) WHERE hidden<>0 LIMIT 1").get(name)) fail("unsupported");
    }
    const output = read(db);
    if (stamp(fs.lstatSync(file)) !== before) fail("changed");
    return output;
  } finally { db.close(); }
}

function codexOrigin(rows, { nativeId, directory }) {
  const first = rows.next().value;
  const p = first?.payload;
  if (first?.type !== "session_meta" || p?.id !== nativeId || indexDirectory(p.cwd) !== directory ||
      (p.session_id && p.session_id !== nativeId) || p.agent_role || p.attached_thread_parent_id ||
      p.parent_thread_id || p.forked_from_id ||
      (p.thread_source && p.thread_source !== "user") || (p.source && !["cli", "exec", "vscode", "appServer", "app_server"].includes(p.source))) fail("changed");
}
function onlyText(blocks, type) {
  if (!Array.isArray(blocks)) return "";
  return blocks.filter(x => x?.type === type && !hidden(x) && typeof x.text === "string")
    .map(x => x.text).join("\n");
}
function codexTurn(rows, { nativeId, directory }, history) {
  let turn, seenHeader = false, completed = 0;
  const seen = new Set();
  function complete() {
    if (!turn?.done || turn.invalid || turn.pending.size) fail();
    return pair(turn.request, turn.final);
  }
  for (const row of rows) {
    const p = row.payload;
    if (history && (row.type === "compacted" || p?.type === "context_compacted" || p?.type === "thread_rolled_back")) fail();
    if (row.type === "session_meta") {
      if (turn || seenHeader || p?.id !== nativeId) fail("changed");
      seenHeader = true;
    } else if (row.type === "event_msg" && p?.type === "task_started") {
      const attr = p.turn_attribution;
      if (history) {
        if (turn) history.add(complete());
        if (seen.has(p.turn_id) || (p.started_at != null && p.started_at < completed)) fail();
        seen.add(p.turn_id);
      }
      turn = { id: p.turn_id, started: p.started_at, pending: new Map(),
        invalid: !validSourceId(p.turn_id) || hidden(row) || hidden(p) || different(p.thread_id, nativeId) ||
          (p.started_at != null && !positive(p.started_at)) || different(p.root_turn_id, p.turn_id) ||
          !!attr?.parent_turn_id || !!attr?.initiating_agent_path || different(attr?.turn_id, p.turn_id) ||
          different(attr?.root_turn_id, p.turn_id) };
    } else if (!turn) {
      if (history) fail();
      continue;
    } else if (row.type === "turn_context") {
      if (turn.done || p?.turn_id !== turn.id || different(p.thread_id, nativeId) || indexDirectory(p.cwd) !== directory) turn.invalid = true;
    } else if (row.type === "response_item") {
      // Raw role=user includes environment, developer and injected context.
      // Only identity-bound user events below are suitable as a request.
      if (turn.done) turn.invalid = true;
      if (["function_call", "custom_tool_call"].includes(p?.type)) {
        if (!validSourceId(p.call_id) || turn.pending.has(p.call_id) || different(p.turn_id, turn.id) ||
            different(p.thread_id, nativeId)) turn.invalid = true;
        // A preamble with no phase is not the reply after the tool returns.
        turn.final = null;
        turn.pending.set(p.call_id, p.type + "_output");
      } else if (["function_call_output", "custom_tool_call_output"].includes(p?.type)) {
        if (turn.pending.get(p.call_id) !== p.type || different(p.turn_id, turn.id) ||
            different(p.thread_id, nativeId)) turn.invalid = true;
        turn.pending.delete(p.call_id);
      }
    } else if (row.type === "event_msg") {
      if (!p || typeof p.type !== "string" || different(p.thread_id, nativeId) || different(p.turn_id, turn.id) ||
          different(p.root_turn_id, turn.id) ||
          (turn.done && p.type !== "token_count") ||
          ["turn_aborted", "task_failed", "error", "thread_rolled_back"].includes(p.type)) {
        turn.invalid = true;
        continue;
      }
      const item = p.type === "item_completed" && p.item;
      if (item && (!p.thread_id || p.turn_id !== turn.id || different(item.thread_id, nativeId) ||
          different(item.turn_id, turn.id))) turn.invalid = true;
      if (p.type === "user_message" || item?.type === "UserMessage") {
        if (hidden(row) || hidden(p) || hidden(item)) turn.invalid = true;
        const text = item ? onlyText(item.content, "text") : p.message;
        if (typeof text !== "string" || !text.trim() || (turn.request && turn.request !== text) || turn.final) turn.invalid = true;
        turn.request = text;
      } else if (p.type === "agent_message" || item?.type === "AgentMessage") {
        const message = item || p;
        turn.final = hidden(row) || hidden(p) || hidden(item) || turn.pending.size || different(message.phase, "final_answer")
          ? null : item ? onlyText(item.content, "Text") : p.message;
      } else if (p.type === "task_complete") {
        if (p.completed_at != null) {
          if (!positive(p.completed_at) || p.completed_at < (turn.started ?? (history ? completed : 0))) turn.invalid = true;
          completed = p.completed_at;
        }
        if (p.turn_id !== turn.id || hidden(row) || hidden(p) || p.error || p.interrupted || different(p.status, "completed") ||
            !turn.final || turn.final !== p.last_agent_message) turn.invalid = true;
        turn.done = true;
      }
    } else if (turn.done && row.type !== "token_usage_record") turn.invalid = true;
  }
  const latest = complete();
  if (!history) return latest;
  history.add(latest);
  return history.turns;
}

function codex(row, { home, env }, history) {
  if (!UUID.test(row.nativeId)) fail("unsupported");
  const root = folder(env.CODEX_HOME || path.join(home, ".codex"));
  const adapter = sqliteAdapters.codex;
  const file = sqlite(adapter.file(home, env), ["threads"], db => {
    const { time, visible } = adapter.schema(db);
    const matches = db.prepare(`SELECT cwd, rollout_path, ${time} AS at FROM threads WHERE id=? COLLATE BINARY AND ${visible} LIMIT 2`).all(row.nativeId);
    const thread = matches[0];
    if (matches.length !== 1 || thread.at !== row.at || indexDirectory(thread.cwd) !== row.directory) fail("changed");
    return thread.rollout_path;
  });
  if (typeof file !== "string" || !path.isAbsolute(file) || path.resolve(file) !== file) fail("unsupported");
  const parts = path.relative(root, file).split(path.sep);
  if (parts.length !== 5 || parts[0] !== "sessions" || !/^\d{4}$/.test(parts[1]) ||
      !/^\d{2}$/.test(parts[2]) || !/^\d{2}$/.test(parts[3]) ||
      !/^rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-/.test(parts[4]) ||
      parts[4].slice("rollout-YYYY-MM-DDTHH-MM-SS-".length) !== row.nativeId + ".jsonl") fail("unsupported");
  folder(root, ...parts.slice(0, 4));
  return log(file, row, codexOrigin, codexTurn, history);
}

function claudeOrigin(rows, { nativeId, directory }) {
  for (const entry of rows) {
    if (entry.isSidechain || entry.sessionId !== nativeId || !entry.cwd) continue;
    if (indexDirectory(entry.cwd) !== directory) fail("changed");
    return;
  }
  fail("unsupported");
}

// Older logs can omit IDs for a single tool exchange. More than one call
// needs an explicit, unique result per call, even in the latest-turn view.
function matchedResults(calls, results) {
  if (!calls?.length || results.length !== calls.length || results.some(b => b?.type !== "tool_result")) return false;
  if (calls.length === 1 && calls[0].id == null && results[0].tool_use_id == null) return true;
  const pending = new Set(calls.map(call => call.id));
  return pending.size === calls.length && calls.every(call => validSourceId(call.id)) &&
    results.every(result => pending.delete(result.tool_use_id));
}

function claudeTurn(rows, { nativeId, directory }, history) {
  let turn, queue, lastTime = 0;
  const seen = new Set();
  function complete() {
    if (!turn || turn.invalid || turn.calls?.length) fail();
    return pair(turn.request, turn.reply);
  }
  function interrupt() {
    if (history) fail();
    turn = undefined;
  }
  for (const row of rows) {
    if (row.sessionId && row.sessionId !== nativeId) fail("changed");
    if (row.isSidechain === true) continue;
    if (row.isSidechain) fail();
    if (!["user", "assistant"].includes(row.type)) {
      if (history && row.type === "queue-operation") {
        // Queued text is not a user message. A new request must follow both
        // queue markers and explicitly continue the previous answer.
        if ((turn && !turn.reply) || queue === "dequeue" || row.operation !== (queue ? "dequeue" : "enqueue")) fail();
        queue = row.operation;
        continue;
      }
      if (row.type === "last-prompt" && turn && row.leafUuid && row.leafUuid !== turn.leaf) turn.invalid = true;
      if (row.type === "queue-operation" || (row.type === "system" && row.subtype !== "turn_duration") ||
          ((history || turn?.reply) && !["last-prompt", "mode", "custom-title", "ai-title", "file-history-snapshot", "system"].includes(row.type))) {
        interrupt();
      }
      continue;
    }
    if (row.sessionId !== nativeId || indexDirectory(row.cwd) !== directory || !validSourceId(row.uuid) ||
        row.type !== row.message?.role || hidden(row) || hidden(row.message) || row.isApiErrorMessage || row.error ||
        different(row.message.sessionId, nativeId) || different(row.message.parentUuid, row.parentUuid) ||
        (row.userType && row.userType !== "external") || row.message.error || row.message.model === "<synthetic>") {
      interrupt();
      continue;
    }
    if (history) {
      if (seen.has(row.uuid) || (queue && (row.type !== "user" || queue !== "dequeue"))) fail();
      if (row.timestamp != null) {
        const current = Date.parse(row.timestamp);
        if (!positive(current) || current < lastTime) fail();
        lastTime = current;
      }
      seen.add(row.uuid);
      queue = undefined;
    }
    const { content, stop_reason: reason } = row.message;
    if (row.type === "user") {
      // During tool execution Claude writes role=user tool_result blocks.
      // These establish parentage, never a new human request.
      if (Array.isArray(content) && content.some(b => b?.type === "tool_result")) {
        if (!turn || row.parentUuid !== turn.leaf || !matchedResults(turn.calls, content)) interrupt();
        else { turn.leaf = row.uuid; turn.calls = undefined; }
        continue;
      }
      const request = typeof content === "string" ? content : onlyText(content, "text");
      if (history) {
        if (turn ? row.parentUuid !== turn.leaf : row.parentUuid !== null) fail();
        if (turn) history.add(complete());
      }
      if (!request.trim() || row.isCompactSummary || row.toolUseResult ||
          /^\s*(?:<|\[Request interrupted by user)/.test(request)) interrupt();
      else turn = { request, leaf: row.uuid };
    } else if (turn) {
      if (row.parentUuid !== turn.leaf || turn.reply || !Array.isArray(content) || turn.calls?.length) {
        interrupt();
        continue;
      }
      turn.leaf = row.uuid;
      turn.calls = content.filter(b => b?.type === "tool_use");
      if (reason === "end_turn" && !turn.calls.length) turn.reply = onlyText(content, "text");
      else if (reason == null && onlyText(content, "text")) turn.invalid = true;
      else if (reason != null && !(reason === "tool_use" && turn.calls.length)) turn.invalid = true;
    } else if (history) fail();
  }
  if (queue) fail();
  const latest = complete();
  if (!history) return latest;
  history.add(latest);
  return history.turns;
}

function claude(row, { home, env }, history) {
  if (!UUID.test(row.nativeId)) fail("unsupported");
  const slug = row.directory.replace(/[^a-zA-Z0-9]/g, "-");
  const dir = folder(env.CLAUDE_CONFIG_DIR || path.join(home, ".claude"), "projects", slug);
  return log(path.join(dir, row.nativeId + ".jsonl"), row, claudeOrigin, claudeTurn, history);
}

function messageData(row) {
  if (!row.data) fail("oversize");
  const data = JSON.parse(row.data);
  if (!record(data) || different(data.id, row.id) || different(data.sessionID, row.session_id) ||
      !positive(row.time_created) || data.time?.created !== row.time_created || data.error || data.summary === true ||
      hidden(data) || data.aborted || data.cancelled) fail();
  return data;
}

function openCodeText(db, session, id, budget, tools = false) {
  // Keep tool inputs, outputs, file contents and reasoning out of the result
  // set. Stop if an oversized or malformed part could hide a later answer.
  const parts = db.prepare(`SELECT id, octet_length(data) AS size,
      CASE WHEN typeof(data)='text' AND octet_length(data)<=1048576 AND json_valid(data) THEN
        CASE WHEN json_extract(data,'$.type')='text' AND ?=0 THEN data
          WHEN json_extract(data,'$.type')='tool' THEN json_object('tool',1,
            'sessionID',json_extract(data,'$.sessionID'),'messageID',json_extract(data,'$.messageID'),
            'id',json_extract(data,'$.id'),'complete',CASE
              WHEN json_type(data,'$.state') IS NULL THEN json_type(data,'$.output')='text'
              ELSE json_extract(data,'$.state.status') IN ('completed','error') END)
          WHEN json_extract(data,'$.type')='compaction' THEN '{"compaction":true}'
          WHEN json_extract(data,'$.type')='step-finish' AND json_extract(data,'$.reason') IS NOT ? THEN '{"badFinish":true}'
          ELSE '{}' END END AS body
      FROM part WHERE session_id=? COLLATE BINARY AND message_id=? COLLATE BINARY ORDER BY id LIMIT 257`);
  const texts = [];
  let size = 0, count = 0, completedTools = 0;
  for (const part of parts.iterate(+tools, tools ? "tool-calls" : "stop", session, id)) {
    if (++count > 256 || !part.body || (size += part.body.length) > WINDOW) fail("oversize");
    budget.account(part.size);
    const data = JSON.parse(part.body);
    if (data.badFinish || data.compaction) fail();
    if (different(data.id, part.id) || different(data.sessionID, session) || different(data.messageID, id)) fail("changed");
    if (data.tool) {
      if (!tools || !data.complete) fail();
      completedTools++;
      continue;
    }
    if (data.type !== "text" || hidden(data)) continue;
    if (typeof data.text !== "string") fail("changed");
    texts.push(data.text);
  }
  if (tools && !completedTools) fail();
  return texts.join("\n");
}

function openCode(row, { home, env }, history) {
  const root = env.XDG_DATA_HOME ? folder(env.XDG_DATA_HOME) : folder(home, ".local", "share");
  const file = path.join(folder(root, "opencode"), "opencode.db");
  return sqlite(file, ["session", "message", "part"], db => {
    const cols = db.prepare("PRAGMA table_info(session)").all().map(r => r.name);
    if (cols.some(c => /(?:^|_)(account|owner|user|tenant|hidden|visibility|deleted)(?:_|$)/i.test(c))) fail("unsupported");
    const extra = ["revert", "time_compacting"].filter(k => cols.includes(k)).map(k => " AND " + k + " IS NULL").join("");
    const sessions = db.prepare(`SELECT directory,time_updated FROM session WHERE id=? COLLATE BINARY
      AND ${sqliteAdapters.opencode.visible}${extra} LIMIT 2`).all(row.nativeId);
    const updated = sessions[0]?.time_updated;
    const at = updated >= 1e9 && updated < 1e10 ? updated * 1000 : updated;
    if (sessions.length !== 1 || at !== row.at || indexDirectory(sessions[0].directory) !== row.directory) fail("changed");
    // The last assistant may follow intermediate tool calls. Verify every
    // intervening message up to the referenced user, without an older fallback.
    const messages = db.prepare(`SELECT id,session_id,time_created,octet_length(data) AS size,
      CASE WHEN typeof(data)='text' AND octet_length(data)<=262144 THEN data END AS data
      FROM message WHERE session_id=? COLLATE BINARY ORDER BY time_created DESC, id DESC LIMIT ?`);
    let assistant, parent, count = 0, size = 0, newer = Infinity;
    const budget = history || historyBuffer();
    const seen = new Set();
    for (const message of messages.iterate(row.nativeId, history ? 1025 : 129)) {
      if (!validSourceId(message.id)) fail("changed");
      if (++count > 128 || (size += message.data?.length || 0) > WINDOW) fail("oversize");
      if (seen.size >= 1024) fail("oversize");
      if (seen.has(message.id)) fail();
      seen.add(message.id);
      budget.account(message.size);
      const data = messageData(message);
      if (!assistant) {
        if (data.role !== "assistant" || data.finish !== "stop" || !positive(data.time.completed) ||
            data.time.completed < data.time.created || data.time.completed > newer || indexDirectory(data.path?.cwd) !== row.directory ||
            !validSourceId(data.parentID)) fail();
        assistant = message.id;
        parent = data.parentID;
      } else if (message.id === parent) {
        if (data.role !== "user" || data.parentID != null) fail();
        const turn = pair(openCodeText(db, row.nativeId, parent, budget), openCodeText(db, row.nativeId, assistant, budget));
        if (!history) return turn;
        history.add(turn);
        newer = data.time.created;
        assistant = parent = undefined;
        count = size = 0;
      } else {
        if (data.role !== "assistant" || data.parentID !== parent || data.finish !== "tool-calls" ||
            (data.path && indexDirectory(data.path.cwd) !== row.directory)) fail();
        openCodeText(db, row.nativeId, message.id, budget, true);
      }
    }
    if (!history || assistant || !history.turns.length) fail();
    return history.turns.reverse();
  });
}

function readTool(row, { home, env = {} }, history) {
  if (!validSourceId(row?.nativeId) || !row.directory || indexDirectory(row.directory) !== row.directory || !positive(row.at)) fail("unsupported");
  try {
    if (row.tool === "codex") return codex(row, { home, env }, history);
    if (row.tool === "claude") return claude(row, { home, env }, history);
    if (row.tool === "opencode") return openCode(row, { home, env }, history);
    fail("unsupported");
  } catch (error) {
    if (["unsupported", "changed", "incomplete", "oversize"].includes(error.message)) throw error;
    if (error.code === "ENOENT") fail("missing");
    if (["EACCES", "EPERM"].includes(error.code) || [3, 8, 14, 23].includes(error.errcode & 255)) fail("permission");
    if ([5, 6].includes(error.errcode & 255)) fail("locked");
    fail("unsupported");
  }
}

export function readToolTranscript(row, options) {
  return readTool(row, options);
}

export function readToolHistory(row, options) {
  return readTool(row, options, historyBuffer());
}
