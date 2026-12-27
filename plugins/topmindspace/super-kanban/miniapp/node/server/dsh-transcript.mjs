// One explicit Mini App read. The title index decides which log is eligible.
// Never send event objects, model streams, source metadata or tool results to
// the caller. In particular, a failed final turn cannot expose a prior answer.
import fs from "node:fs";
import path from "node:path";
import { withDshTranscriptSource } from "./dsh-local-index.mjs";
import { compressedPayload } from "./session-sqlite.mjs";
import { alternateSessionLog, decompressSessionBuffer, sessionFileSignature } from "./sessions.mjs";

const MAX_BYTES = 16 * 1024 * 1024;
const MAX_EVENTS = 100_000;
const MAX_MESSAGE = 64 * 1024;
const MAX_HISTORY_CHARS = 512 * 1024;
const MAX_TURNS = 100;
const fail = (reason = "incomplete") => { throw new Error(reason); };
const record = value => !!value && typeof value === "object" && !Array.isArray(value);

// These v4 events do not supply either side of a user exchange. A future
// required event might change turn ownership or replace earlier messages.
// As in the DSH reader, do not claim a full history across an unknown event.
const AUXILIARY_EVENTS = new Set([
  "action-cards/decision", "agent-preset/selected", "approval/asked", "approval/decided", "approval/policy",
  "command/done", "command/run", "compaction/end", "compaction/prune", "compaction/start", "compaction/summary",
  "deliverables/presented", "developer/message", "feedback/message-delete", "feedback/message-put", "feedback/record",
  "goal/change", "hook/invoked", "hook/result", "image/offload", "job/registered", "job/settled", "model/selection",
  "permission/preset", "plan/mode", "request/context", "request/header", "sandbox/mode", "schedule/change",
  "session-log-deepseek/delivery-accepted", "session/title", "session/title-llm-request",
  "subagent/catalog", "subagent/model-selection-policy", "system/message", "team/member", "team/message/delivered",
  "team/message/queued", "team/mode", "team/task", "todo/write", "tool-workflow/agent-end", "tool-workflow/agent-start",
  "tool-workflow/run-end", "tool-workflow/run-start", "tool/ptc-dispatch", "tool/ptc-dispatch-start",
  "web/deepseek-search-llm-request", "workspace/changes",
]);

function readLog({ file, stat }) {
  if (stat.size > MAX_BYTES) fail("oversize");
  const expected = sessionFileSignature(stat);
  const check = current => {
    if (!current.isFile() || current.nlink !== 1 || expected !== sessionFileSignature(current)) fail("changed");
  };
  const parent = path.dirname(file);
  if (!fs.lstatSync(parent).isDirectory() || !fs.lstatSync(path.dirname(parent)).isDirectory()) fail("changed");
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    check(fs.fstatSync(fd));
    const bytes = Buffer.alloc(stat.size);
    if (fs.readSync(fd, bytes) !== bytes.length) fail("changed");
    check(fs.fstatSync(fd));
    check(fs.lstatSync(file));
    if (fs.lstatSync(alternateSessionLog(file), { throwIfNoEntry: false })) fail("changed");
    const text = file.endsWith(".zstd") ? decompressSessionBuffer(bytes, { complete: true }) :
      new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (text.length > MAX_BYTES || Buffer.byteLength(text) > MAX_BYTES) fail("oversize");
    if (!text.endsWith("\n") || text.includes("\ufffd")) fail();
    return text;
  } finally { fs.closeSync(fd); }
}

function* lines(text) {
  let start = 0;
  while (start < text.length) {
    const end = text.indexOf("\n", start);
    yield JSON.parse(text.slice(start, end));
    start = end + 1;
  }
}

// The index checks that this is a stable, non-cold, unshared root segment.
// Use its actual table and selected segment ID only. Do not follow host views
// into other sessions, parent segments or offloaded event payloads.
function* segmentEvents({ segmentId, header }, db) {
  if (!Number.isSafeInteger(segmentId)) fail("unsupported");
  const paths = db.prepare("SELECT member_id, end_seq FROM segment_paths WHERE segment_id=? LIMIT 2").all(segmentId);
  if (paths.length !== 1 || paths[0].member_id !== segmentId || paths[0].end_seq !== Number.MAX_SAFE_INTEGER) fail("unsupported");
  const size = db.prepare("SELECT count(*) AS n, total(octet_length(type) + octet_length(data) + " +
    "coalesce(octet_length(surface_op),0)) AS bytes FROM events WHERE segment_id=?").get(segmentId);
  if (size.n > MAX_EVENTS || size.bytes > MAX_BYTES) fail("oversize");
  yield { ...header, type: "session" };
  let left = MAX_BYTES;
  const query = db.prepare("SELECT seq,type,time,surface_op,codec,data FROM events WHERE segment_id=? ORDER BY seq");
  for (const { seq, type, time, surface_op, codec, data } of query.iterate(segmentId)) {
    if (left <= 0) fail("oversize");
    if (!(codec === 0 && typeof data === "string") && !(codec === 1 && data instanceof Uint8Array)) fail("unsupported");
    const json = codec === 0 ? data : compressedPayload(data, left);
    left -= Buffer.byteLength(json);
    if (left < 0) fail("oversize");
    yield { seq, type, time, surfaceOp: surface_op ?? undefined, data: JSON.parse(json) };
  }
}

function visibleText(message, role, kind) {
  if (message?.role !== role || message.source?.kind !== kind || message.isError || message.error ||
      message.hidden || message.isHidden || message.internal || message.isInternal) return "";
  const content = message.content;
  if (!Array.isArray(content) || content.some(block => !record(block) || block.type === "tool-call" ||
      (block.type === "text" && (typeof block.text !== "string" || block.hidden || block.internal)))) return "";
  const text = content.filter(block => block?.type === "text" && typeof block.text === "string")
    .map(block => block.text).join("\n").trim();
  if (/<\/?(?:system-reminder|think|thinking|analysis|reasoning|tool[_-](?:call|result))(?:\s|>)/i.test(text) ||
      /^\[dsh-[\w-]+:delegated\s/i.test(text) || /[\0\ufffd]/.test(text)) return "";
  return text;
}

function exchanges(events, projection, row, history) {
  const { identity, rows } = projection;
  const metadata = rows.sessionListMetadata;
  const boundary = rows.turnBoundary?.val;
  if (boundary?.openTurnStartSeq != null || metadata?.val?.blank !== false ||
      !Number.isSafeInteger(metadata.val.lastPromptAt)) fail();
  const header = events.next().value;
  if (header?.type !== "session" || header.version !== 4 || header.isSeeded !== false ||
      header.origin !== undefined || header.parentSession !== undefined || (header.delegationDepth ?? 0) !== 0) fail("unsupported");
  if (header.id !== row.nativeId || header.createdAt !== row.incarnation || header.cwd !== identity.cwd) fail("changed");

  // DSH updates the inbox before opening a turn. Do not certify an old answer
  // while a new prompt is queued, including a next-step injection.
  const queues = { "next-turn": 0, "next-step": 0 };
  const pairs = [];
  let chars = 0, previousTime = 0;
  let seq = 0, turn = 0, open = false, step = 0, request = "", reply = "", promptAt, completed = false;
  for (const event of events) {
    if (seq >= MAX_EVENTS) fail("oversize");
    if (!record(event) || event.seq !== seq++ || typeof event.type !== "string" || event.type === "session" ||
        !Number.isSafeInteger(event.time) || event.time < 0) fail();
    const { type, data } = event;
    if (history && event.surfaceOp !== undefined && event.surfaceOp !== "append") fail("unsupported");
    if (history && ["turn/start", "user/message", "assistant/message", "turn/end"].includes(type)) {
      if (event.time < previousTime) fail();
      previousTime = event.time;
    }
    switch (type) {
      case "session/end-seed":
        // An ordinary resume inserts {} between closed turns. A fork marks
        // its inherited prefix explicitly and may append synthetic closers.
        if (open || !record(data) || Object.keys(data).length) fail("unsupported");
        break;
      case "subagent/descriptor":
        fail("unsupported");
        break;
      case "working-directory/change":
      case "workspace-root/change":
        if (data?.host !== undefined || data?.cwd !== header.cwd) fail("changed");
        break;
      case "agent/inbox/spliced": {
        const { target, start, inserted, removedCount = 0 } = data;
        if (!Object.hasOwn(queues, target) || !Number.isSafeInteger(start) || !Number.isSafeInteger(removedCount) ||
            start < 0 || removedCount < 0 || start + removedCount > queues[target] || !Array.isArray(inserted)) fail();
        queues[target] += inserted.length - removedCount;
        if (!open || inserted.length) completed = false;
        break;
      }
      case "turn/start":
        if (open || !Number.isSafeInteger(data?.turn) || data.turn <= turn) fail();
        if (history && data.turn !== turn + 1) fail();
        if (history && pairs.length >= MAX_TURNS) fail("oversize");
        turn = data.turn;
        open = true;
        completed = false;
        request = reply = "";
        promptAt = undefined;
        step = 0;
        break;
      case "step/start":
        if (!open || step || data?.turn !== turn || !Number.isSafeInteger(data.step) || data.step < 1) fail();
        step = data.step;
        reply = "";
        break;
      case "step/end":
        if (!open || !step || data?.turn !== turn || data.step !== step) fail();
        step = 0;
        break;
      case "user/message":
        if (!open) fail();
        reply = "";
        if (data?.source?.kind === "user") {
          if (history && promptAt !== undefined) fail();
          request = event.surfaceOp === "append" ? visibleText(data, "user", "user") : "";
          promptAt = event.time;
        } else if (history && data?.source?.kind !== "runtime-context") fail("unsupported");
        else if (["schedule", "goal"].includes(data?.source?.kind)) request = "";
        break;
      case "assistant/message":
        if (!open || data?.turn !== turn || (step && data.step !== step)) fail();
        if (history && (promptAt === undefined || reply)) fail();
        reply = event.surfaceOp === "append" ? visibleText(data.message, "assistant", "model") : "";
        break;
      case "assistant/attempt":
      case "tool/call":
      case "tool/result":
      case "llm/retry":
      case "llm/retry-started":
        if (history && !open) fail();
        reply = "";
        break;
      case "turn/end":
        if (!open || data?.turn !== turn) fail();
        completed = !step && data.reason?.kind === "completed";
        if (history) {
          if (!completed || !request || !reply) fail();
          chars += request.length + reply.length;
          if (request.length > MAX_MESSAGE || reply.length > MAX_MESSAGE || chars > MAX_HISTORY_CHARS) fail("oversize");
          pairs.push({ request, reply });
        }
        open = false;
        step = 0;
        break;
      default:
        if (history && !AUXILIARY_EVENTS.has(type) && event.ignorable !== true) fail("unsupported");
    }
  }
  if (!completed || !request || !reply || queues["next-turn"] || queues["next-step"]) fail();
  if (metadata.val.lastPromptAt !== promptAt || (metadata.seq !== undefined && metadata.seq !== seq - 1) ||
      (history && rows.turnBoundary?.seq !== undefined && rows.turnBoundary.seq !== seq - 1) ||
      (boundary?.lastTurn !== undefined && boundary.lastTurn !== turn)) fail("changed");
  if (request.length > MAX_MESSAGE || reply.length > MAX_MESSAGE) fail("oversize");
  return history ? pairs : { request, reply };
}

function read(row, { home }, history) {
  try {
    return withDshTranscriptSource(row, home, (log, projection, db) =>
      exchanges(db ? segmentEvents(log, db) : lines(readLog(log)), projection, row, history));
  } catch (error) {
    if (error.code === "ENOENT" || error.message === "missing") fail("missing");
    if (error.code === "ERR_BUFFER_TOO_LARGE" || ["oversize", "session-log-too-large"].includes(error.message)) fail("oversize");
    if (["locked", "changed"].includes(error.message)) fail("changed");
    if (["unsupported", "incompatible"].includes(error.message)) fail("unsupported");
    fail();
  }
}

export function readDshTranscript(row, options) {
  return read(row, options, false);
}

export function readDshHistory(row, options) {
  return read(row, options, true);
}
