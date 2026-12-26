// WorkBuddy 5.13.2 ships a CLI that writes a plaintext JSONL chain alongside
// the desktop index. Accept only verified text and closed read-only tool steps.
// There is no account discovery, directory search, agent launch or API call.
import fs from "node:fs";
import path from "node:path";
import { indexDirectory } from "./source-records.mjs";
import { sqliteAdapters } from "./sqlite-adapters.mjs";

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const HEX_ID = /^[a-f0-9]{32}$/i;
const uuid = id => typeof id === "string" && UUID.test(id);
const hexId = id => typeof id === "string" && HEX_ID.test(id);
const MAX_BYTES = 16 * 1024 * 1024;
const fail = (reason = "incomplete") => { throw new Error(reason); };
const record = value => !!value && typeof value === "object" && !Array.isArray(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const stamp = s => [s.dev, s.ino, s.size, s.ctimeMs, s.mtimeMs].join(":");
const adapter = sqliteAdapters.workbuddy;

function ordinary(stat) {
  if (!stat.isFile() || stat.nlink !== 1) fail("unsupported");
  return stamp(stat);
}

function projectKey(directory) {
  // The bundled CLI normalizes separators and repeated hyphens. Longer
  // keys and alternate workspace mappings are not searched by session ID.
  const key = directory.replace(/[/\\:]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  if (!key || key === "." || key === ".." || Buffer.byteLength(key) > 255 || path.basename(key) !== key) fail("unsupported");
  return key;
}

function verifySession(db, row) {
  for (const name of ["sessions", "session_turn_interruptions"]) {
    if (db.prepare("SELECT type FROM pragma_table_list WHERE schema='main' AND name=?").get(name)?.type !== "table" ||
        db.prepare("SELECT 1 FROM pragma_table_xinfo(?) WHERE hidden<>0 LIMIT 1").get(name)) fail("unsupported");
  }
  // The transcript has no account field. Never mix owners or adopt the
  // ownerless rows that the desktop index recovery path may reconstruct.
  const owners = db.prepare("SELECT DISTINCT user_id COLLATE BINARY AS id FROM sessions LIMIT 2").all();
  if (owners.length !== 1 || typeof owners[0].id !== "string" || !owners[0].id.trim()) fail("unsupported");
  const spec = adapter.schema(db);
  const matches = db.prepare(`SELECT cwd,created_at,status,${spec.time} AS at,substr(${adapter.title},1,160) AS title
    FROM sessions WHERE id=? COLLATE BINARY AND ${spec.visible}
      AND is_playground=0 AND transport='local' LIMIT 2`).all(row.nativeId);
  const session = matches[0];
  const milliseconds = n => n >= 1e9 && n < 1e10 ? n * 1000 : n;
  if (matches.length !== 1 || indexDirectory(session.cwd) !== row.directory ||
      (session.title?.trim().slice(0, 160) || row.nativeId) !== row.title ||
      !positive(session.created_at) || milliseconds(session.at) !== row.at) fail("changed");
  // A restored session may say Completed even when its last reply failed.
  // Check both the interruption ledger and the messages themselves.
  if (session.status !== "Completed" ||
      db.prepare("SELECT 1 FROM session_turn_interruptions WHERE session_id=? COLLATE BINARY LIMIT 1").get(row.nativeId)) fail();
  return { owner: owners[0].id, start: milliseconds(session.created_at), end: row.at + (session.at === row.at ? 0 : 999) };
}

const envelope = ["type", "id", "parentId", "sessionId", "cwd", "timestamp", "providerData", "_meta"];
const messageFields = new Set([...envelope, "role", "content", "status", "message", "__codebuddyLocal"]);
const userFields = new Set(["conversationRequestId", "agent"]);
const stepFields = [...userFields, "messageId", "stepSeq", "model", "requestModelId", "requestModelName", "traceId"];
const assistantFields = new Set([...stepFields, "rawUsage", "codebuddy.ai/toolMode", "usage"]);
const callFields = new Set([...envelope, "name", "callId", "arguments", "message"]);
const resultFields = new Set([...envelope, "name", "callId", "output", "status"]);
const callProvider = new Set([...assistantFields, "argumentsDisplayText"]);
const resultProvider = new Set([...stepFields, "toolResult"]);
const resultData = new Set(["title", "content", "context", "rawResponse", "renderer"]);
const outputFields = new Set(["type", "text"]);
const tools = new Set(["Read", "Glob", "Grep"]);
const known = (value, fields) => record(value) && Object.keys(value).every(k => fields.has(k));

// The CLI also marks intermediate assistant commentary "completed". Only the
// last item in a model step carries its finish reason. In particular, a
// length-limited reply can report success without being the final answer.
function finish(pd, reason) {
  const calls = pd.rawUsage?.model_calls;
  if (!Array.isArray(calls) || calls.length !== 1 || calls[0]?.attempt_no !== 1 ||
      calls[0].result !== "success" || calls[0].error || calls[0].finish_reason !== reason) fail();
}

// Calls in one model step share a message ID. The last call closes the
// batch before any results are appended. Check every result against its
// own call, even when concurrent file reads finish in a different order.
function toolEntry(entry, batch, seen) {
  const { providerData: pd, name, callId } = entry;
  if (!tools.has(name) || typeof callId !== "string" || !/^[\w.-]{1,160}$/.test(callId)) fail("unsupported");
  if (entry.type === "function_call") {
    if (!known(entry, callFields) || !known(pd, callProvider) ||
        typeof entry.arguments !== "string" || entry.arguments.length > 65536) fail("unsupported");
    // Validate structure only. No argument or returned path is resolved.
    const args = JSON.parse(entry.arguments);
    const input = name === "Read" ? args?.file_path : args?.pattern;
    if (!record(args) || typeof input !== "string" || !input.trim()) fail("unsupported");
    if (batch.closed || seen.has(callId)) fail();
    if (pd.rawUsage !== undefined) {
      finish(pd, "tool_calls");
      batch.closed = true;
    }
    seen.add(callId);
    batch.calls.set(callId, { name, time: entry.timestamp });
    return batch;
  }
  const call = batch.calls.get(callId);
  if (!batch.closed || call?.name !== name || entry.timestamp < call.time || entry.status !== "completed") fail();
  const result = pd.toolResult;
  if (!known(entry, resultFields) || !known(pd, resultProvider) || !known(result, resultData) ||
      !known(entry.output, outputFields) || entry.output.type !== "text" || typeof entry.output.text !== "string" ||
      typeof result.title !== "string" || (!Array.isArray(result.content) && typeof result.content !== "string") ||
      (result.rawResponse !== undefined && (!record(result.rawResponse) ||
        Object.keys(result.rawResponse).some(k => k !== "file")))) fail("unsupported");
  batch.calls.delete(callId);
  return batch.calls.size ? batch : undefined;
}

function visibleText(entry, user) {
  const { providerData, content } = entry;
  if (!user && (entry.status !== "completed" || providerData.error || providerData.skipRun)) fail();
  if (!known(entry, messageFields) || !known(providerData, user ? userFields : assistantFields) ||
      (entry.__codebuddyLocal !== undefined && (!record(entry.__codebuddyLocal) ||
        entry.__codebuddyLocal.sensitiveUserInputReviewed !== true ||
        Object.keys(entry.__codebuddyLocal).some(k => k !== "sensitiveUserInputReviewed"))) ||
      (user && entry.status !== undefined)) fail("unsupported");
  if (!Array.isArray(content) || content.length !== 1) fail("unsupported");
  const block = content[0];
  if (block?.type !== (user ? "input_text" : "output_text") || typeof block.text !== "string" ||
      Object.keys(block).some(k => !["type", "text", "providerData"].includes(k)) ||
      (block.providerData !== undefined && (!record(block.providerData) ||
        Object.keys(block.providerData).some(k => k !== "annotations")))) fail("unsupported");
  if (block.text.length > 65536) fail("oversize");
  // Do not try to unwrap injected context, XML tool output or model reasoning.
  if (!block.text.trim() || /[\0\ufffd]|<\/?[a-z_][\w:.-]*(?:[\s/>]|$)/i.test(block.text)) fail("unsupported");
  return block.text.trim();
}

function parse(text, row, range, history) {
  if (!text.endsWith("\n")) fail();
  const messages = new Set(), requests = new Set(), calls = new Set(), pairs = [];
  let pending, batch, last, lastTime = range.start, chars = 0, lines = 0, step = 0;
  for (let start = 0; start < text.length;) {
    if (++lines > 100000) fail("oversize");
    const end = text.indexOf("\n", start);
    const entry = JSON.parse(text.slice(start, end));
    start = end + 1;
    if (!record(entry) || (entry.sessionId !== undefined && entry.sessionId !== row.nativeId) ||
        (entry.cwd !== undefined && indexDirectory(entry.cwd) !== row.directory)) fail("changed");
    if (entry.type === "file-history-snapshot" && pending && entry.messageId === last && entry.snapshot?.messageId === last) continue;
    if (entry.type === "session-meta" && entry.sessionId === row.nativeId && record(entry.contextWindow) &&
        Object.keys(entry).every(k => ["type", "id", "sessionId", "timestamp", "contextWindow"].includes(k))) continue;
    if (["ai-title", "custom-title", "topic"].includes(entry.type)) continue;
    const tool = entry.type === "function_call" || entry.type === "function_call_result";
    if (!tool && (entry.type !== "message" || !["user", "assistant"].includes(entry.role))) fail("unsupported");
    if (entry.sessionId !== row.nativeId || indexDirectory(entry.cwd) !== row.directory) fail("changed");
    const pd = entry.providerData;
    if (!record(pd) || !uuid(entry.id) || messages.has(entry.id) || entry.parentId !== last ||
        !hexId(pd.conversationRequestId) || !positive(entry.timestamp) ||
        (entry.type !== "function_call_result" && entry.timestamp < lastTime) || entry.timestamp > range.end) fail();
    if (pd.agent !== "cli" || (pd["codebuddy.ai/toolMode"] !== undefined && pd["codebuddy.ai/toolMode"] !== "cli") ||
        (entry._meta !== undefined && (!record(entry._meta) || Object.keys(entry._meta).some(k => k !== "baggage"))) ||
        (entry.message !== undefined && (!record(entry.message) || Object.keys(entry.message).some(k => k !== "usage")))) fail("unsupported");
    last = entry.id;
    lastTime = Math.max(entry.timestamp, lastTime);
    messages.add(last);
    if (!tool && entry.role === "user") {
      if (pending || requests.has(pd.conversationRequestId)) fail();
      requests.add(pd.conversationRequestId);
      if (history && requests.size > 100) fail("oversize");
      pending = { request: visibleText(entry, true), id: pd.conversationRequestId };
      continue;
    }
    if (!pending || pd.conversationRequestId !== pending.id || !hexId(pd.messageId)) fail();
    if (batch) {
      if (!tool || pd.messageId !== batch.id || pd.stepSeq !== step) fail();
    } else {
      if (messages.has(pd.messageId) || pd.stepSeq !== ++step || entry.type === "function_call_result") fail();
      messages.add(pd.messageId);
    }
    if (tool) {
      batch = toolEntry(entry, batch ?? { id: pd.messageId, calls: new Map() }, calls);
    } else {
      const reply = visibleText(entry, false);
      if (pd.rawUsage === undefined) {
        // Never expose the pre-tool explanation, including on a truncated log.
        batch = { id: pd.messageId, calls: new Map() };
        continue;
      }
      finish(pd, "stop");
      chars += pending.request.length + reply.length;
      if (history && chars > 512 * 1024) fail("oversize");
      if (!history) pairs.length = 0;
      pairs.push({ request: pending.request, reply });
      pending = undefined;
    }
  }
  if (pending || !pairs.length) fail();
  return history ? pairs : pairs[0];
}

function read(row, { home }, history) {
  if (row?.tool !== "workbuddy" || !uuid(row.nativeId) || !positive(row.at) ||
      !indexDirectory(home) || !row.directory || indexDirectory(row.directory) !== row.directory) fail("unsupported");
  let located = false;
  try {
    const file = adapter.file(home), root = path.dirname(file);
    const projects = path.join(root, "projects"), dir = path.join(projects, projectKey(row.directory));
    const log = path.join(dir, row.nativeId + ".jsonl");
    const identity = () => [home, root, projects, dir].map(folder => {
      const stat = fs.lstatSync(folder);
      if (!stat.isDirectory()) fail("unsupported");
      return [stat.dev, stat.ino].join(":");
    }).join("/") + "/" + databaseIdentity();
    function databaseIdentity() {
      const stat = fs.lstatSync(file);
      ordinary(stat);
      return [stat.dev, stat.ino].join(":");
    }
    const before = identity();
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      db.exec("PRAGMA busy_timeout=1500; PRAGMA query_only=ON; PRAGMA trusted_schema=OFF");
      // Short independent snapshots avoid holding a WAL reader while
      // decoding up to 16 MiB of JSONL. An unrelated row may change freely.
      const snapshot = () => {
        db.exec("BEGIN");
        const result = verifySession(db, row);
        db.exec("COMMIT");
        return result;
      };
      const range = snapshot();
      const stat = fs.lstatSync(log), expected = ordinary(stat);
      located = true;
      if (stat.size > MAX_BYTES) fail("oversize");
      const fd = fs.openSync(log, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      try {
        if (ordinary(fs.fstatSync(fd)) !== expected || identity() !== before) fail("changed");
        const bytes = Buffer.alloc(stat.size);
        if (fs.readSync(fd, bytes) !== bytes.length) fail("changed");
        const result = parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes), row, range, history);
        const after = snapshot();
        if (range.owner !== after.owner || range.start !== after.start || range.end !== after.end ||
            ordinary(fs.fstatSync(fd)) !== expected ||
            ordinary(fs.lstatSync(log)) !== expected || identity() !== before) fail("changed");
        return result;
      } finally { fs.closeSync(fd); }
    } finally { db.close(); }
  } catch (error) {
    if (["unsupported", "incomplete", "changed", "oversize"].includes(error.message)) throw error;
    // An indexed title with no matching local format can still be used for
    // pasted text. Disappearance during the actual read is a stale choice.
    if (error.code === "ENOENT") fail(located ? "changed" : "unsupported");
    if (["EACCES", "EPERM"].includes(error.code)) fail("permission");
    if ([5, 6].includes(error.errcode & 255)) fail("locked");
    fail("unsupported");
  }
}

export function readWorkBuddyTranscript(row, options) {
  return read(row, options, false);
}

export function readWorkBuddyHistory(row, options) {
  return read(row, options, true);
}
