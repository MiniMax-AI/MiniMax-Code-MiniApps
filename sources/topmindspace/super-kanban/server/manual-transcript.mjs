import { pastedAntigravity, readTranscriptRow } from "./antigravity-transcript.mjs";
export { readTranscriptRow };

// Shared, pure parser. The browser always uses the smaller detached limits.
// A worker may bind the log to a verified local identity; no paths, IDs,
// thinking or tool fields leave this function in either mode.
export function pastedToolLog(text, selected) {
  const limit = selected ? 30000 : 4096;
  if (typeof text !== "string" || text.length > (selected ? 16 * 1024 * 1024 : 524288) || !text.trim()) return null;
  const lines = text.trim().split(/\r?\n/, limit + 1);
  if (lines.length > limit) return null;
  const id = value => typeof value === "string" && value.length <= 512 && /^[^\s\x00-\x1f\x7f]+$/.test(value);
  const only = (obj, keys) => !!obj && typeof obj === "object" && !Array.isArray(obj) &&
    Object.keys(obj).every(key => keys.includes(key));
  // ACP can attach provenance to the event, the update or an individual
  // content block. Reject unsupported nested metadata instead of flattening
  // it into a visible parent. Never take a host or subagent prompt as a user.
  const hidden = x => x.hidden || x.isHidden || x.is_hidden || x.internal || x.isInternal || x.is_internal ||
    x.synthetic || x.isSynthetic || x.is_synthetic || x.syntheticPrompt || x.synthetic_prompt ||
    x.isMeta || x.is_meta || x.ignored || x.isIgnored || x.is_ignored ||
    x.visible === false || x.isVisible === false || x.is_visible === false || x.display === false ||
    x.hideFromScrollback || x.hide_from_scrollback || x.hostTurn || x.host_turn || x.interjection ||
    x.parentToolCallId || x.parent_tool_call_id || x.parentSessionId || x.parent_session_id ||
    x.subagentId || x.subagent_id || x.subAgentId || x.sub_agent_id || x.isSidechain || x.is_sidechain;
  const unsafeMeta = x => x != null && (typeof x !== "object" || Array.isArray(x) || hidden(x) || "_meta" in x);
  const pairs = [];
  function plain(value) {
    if (typeof value !== "string" || value.length > 65536) return "";
    const body = value.replace(/\r\n/g, "\n").trim();
    if (/[\x00-\x08\x0b-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff\ufffd]/.test(body) ||
        /(?:<|&(?:lt|#0*60|#x0*3c);)\s*[^0-9=+.\s-]/i.test(body)) return "";
    return body;
  }
  function add(request, reply) {
    request = plain(request);
    reply = plain(reply);
    if (selected && !selected.history) pairs.length = 0;
    if (!request || !reply || pairs.length >= 100) return false;
    pairs.push({ request, reply });
    return true;
  }

  function pi(rows) {
    const [header, ...entries] = rows;
    if (selected && (header.id !== selected.raw || header.cwd !== selected.directory ||
        header.timestamp !== selected.timestamp || header.parentSession != null)) return false;
    if (header.version !== 3 || !id(header.id) || typeof header.cwd !== "string" || !header.cwd.trim() ||
        !only(header, ["type", "version", "id", "timestamp", "cwd", "parentSession"])) return false;
    const index = new Map();
    // Requiring already-written parents detects missing links, forward
    // references and cycles without recursive traversal. A header's
    // parentSession is a filename, never an instruction to open a file.
    for (const row of entries) {
      if (!id(row.id) || index.has(row.id) || row.type === "session" ||
          (row.parentId !== null && !index.has(row.parentId))) return false;
      index.set(row.id, row);
    }
    const branch = [];
    for (let row = entries.at(-1); row; row = index.get(row.parentId)) {
      branch.push(row);
      if (selected && !selected.history && row.type === "message" && row.message?.role === "user") break;
    }
    const pending = new Map();
    let request = "";
    for (const row of branch.reverse()) {
      if (["model_change", "thinking_level_change", "session_info", "label", "usage", "custom",
        "compaction", "branch_summary"].includes(row.type)) continue;
      if (row.type !== "message" || !only(row, ["type", "id", "parentId", "timestamp", "message"])) return false;
      const m = row.message;
      if (m?.role === "system") continue;
      if (m?.role === "toolResult") {
        if (m.isError !== false || !pending.has(m.toolCallId) || pending.get(m.toolCallId) !== m.toolName) return false;
        pending.delete(m.toolCallId);
        continue;
      }
      if (pending.size) return false;
      if (m?.role === "user") {
        if (request || !only(m, ["role", "content", "timestamp"])) return false;
        const blocks = m.content;
        if (typeof blocks === "string") request = plain(blocks);
        else if (Array.isArray(blocks) && blocks.every(block => only(block, ["type", "text"]) &&
            block.type === "text" && typeof block.text === "string")) request = plain(blocks.map(b => b.text).join("\n"));
        if (!request) return false;
        continue;
      }
      if (!request || m?.role !== "assistant" || !Array.isArray(m.content) ||
          !only(m, ["role", "content", "timestamp", "stopReason", "api", "provider", "model", "usage",
            "thinkingLevel", "responseId", "responseModel", "diagnostics", "rawStopReason", "endTurn"])) return false;
      const parts = [];
      let phased = false, final = false;
      for (const block of m.content) {
        if (block?.type === "thinking") continue;
        if (block?.type === "toolCall" && id(block.id) && id(block.name) && !pending.has(block.id)) {
          pending.set(block.id, block.name);
        } else if (block?.type === "text" && typeof block.text === "string" &&
            only(block, ["type", "text", "textSignature"])) {
          // pi-ai Responses stores the phase as a JSON string. Other
          // providers use opaque signatures. Never merge a progress
          // announcement into the final answer or import it on its own.
          const signature = block.textSignature;
          if (signature !== undefined && typeof signature !== "string") return false;
          let phase;
          if (signature?.trimStart().startsWith("{")) {
            const data = readTranscriptRow(signature);
            if (!only(data, ["v", "id", "phase"]) || data.v !== 1 || !id(data.id)) return false;
            phase = data.phase;
          }
          if (phase !== undefined) {
            if (!phased && parts.length) return false;
            phased = true;
            if (phase === "commentary" && !final) continue;
            if (phase !== "final_answer") return false;
            final = true;
          } else if (phased) return false;
          parts.push(block.text);
        } else return false;
      }
      if (pending.size && m.stopReason === "toolUse") continue;
      if (pending.size || m.stopReason !== "stop" || m.endTurn === false || !add(request, parts.join("\n"))) return false;
      request = "";
    }
    return !request && pairs.length > 0;
  }

  // Grok's updates.jsonl is an ACP stream. It can contain narration before
  // tools. Retain only agent text after the last tool and a clean end_turn.
  function grok(rows) {
    const session = rows[0].params?.sessionId;
    if (!id(session) || (selected && (session !== selected.raw || rows.length !== selected.count))) return false;
    const prompts = new Set(), events = new Set(), tools = new Set();
    let prompt, request = "", reply = "", time = 0;
    for (const row of rows) {
      const { params, method, timestamp } = row;
      if (!only(row, ["method", "params", "timestamp", "jsonrpc"]) ||
          !only(params, ["sessionId", "update", "_meta"]) || params.sessionId !== session ||
          !["session/update", "_x.ai/session/update"].includes(method)) return false;
      if (timestamp !== undefined) {
        if (!Number.isFinite(timestamp) || timestamp < time) return false;
        time = timestamp;
      }
      const { update: u, _meta: meta } = params;
      if (!u || u.error || u.error_kind || hidden(u) || [meta, u._meta, u.content?._meta].some(unsafeMeta)) return false;
      if (meta?.eventId !== undefined) {
        if (!id(meta.eventId) || events.has(meta.eventId)) return false;
        events.add(meta.eventId);
      }
      const kind = u.sessionUpdate;
      if (["hook_execution", "session_summary_generated", "available_commands_update", "model_changed", "background_tasks",
        "current_mode_update", "config_option_update", "session_info_update", "usage_update",
        "memory_dream_started", "memory_dream_finished", "memory_dream_completed"].includes(kind)) continue;
      if (meta?.promptId !== undefined) {
        if (!id(meta.promptId) || (prompt && meta.promptId !== prompt)) return false;
        prompt = meta.promptId;
      }
      if (kind === "turn_completed") {
        if (method !== "_x.ai/session/update" || !id(u.prompt_id) || (prompt && u.prompt_id !== prompt) ||
            prompts.has(u.prompt_id) || tools.size || u.stop_reason !== "end_turn" || !add(request, reply)) return false;
        prompts.add(u.prompt_id);
        prompt = undefined;
        request = reply = "";
        continue;
      }
      if (method !== "session/update") return false;
      if (kind === "user_message_chunk" || kind === "agent_message_chunk") {
        if (!only(u, ["sessionUpdate", "content", "_meta", "messageId"]) ||
            !only(u.content, ["type", "text", "_meta"]) || u.content.type !== "text" || typeof u.content.text !== "string") return false;
        if (kind === "user_message_chunk") {
          if (request || !u.content.text.trim()) return false;
          request = u.content.text;
        } else {
          if (!request || tools.size) return false;
          reply += u.content.text;
        }
        continue;
      }
      if (!request) return false;
      if (kind === "agent_thought_chunk" || kind === "plan") continue;
      if (!["tool_call", "tool_call_update"].includes(kind) || !id(u.toolCallId)) return false;
      if (kind === "tool_call") {
        if (tools.has(u.toolCallId)) return false;
        tools.add(u.toolCallId);
        reply = "";
      } else if (!tools.has(u.toolCallId)) return false;
      if (u.status === "completed") tools.delete(u.toolCallId);
      else if (u.status !== undefined && !["pending", "in_progress"].includes(u.status)) return false;
    }
    return !request && !prompt && pairs.length > 0;
  }

  // Cursor CLI rewrites this mirror and older turns can lose their end
  // markers. Use only the last explicitly successful turn. Never join it
  // with old Grok history, infer a stable id or include a tool narration.
  function cursor(rows) {
    const last = rows.at(-1);
    if (!only(last, ["type", "status"]) || last.type !== "turn_ended" || last.status !== "success") return false;
    let request = "", reply = "", turns = 0;
    for (const row of rows.slice(0, -1)) {
      if (row === rows[0] && row.type === "metadata" && only(row, ["type", "metadata"])) continue;
      if (row.type === "turn_ended") {
        if (!only(row, ["type", "status"]) || row.status !== "success" || !reply) return false;
        request = reply = "";
        continue;
      }
      if (!only(row, ["role", "message"]) || !only(row.message, ["content"])) return false;
      const blocks = row.message.content;
      if (!Array.isArray(blocks) || !blocks.length) return false;
      if (row.role === "user") {
        if (++turns > 100 || (request && !reply) || blocks.length !== 1 || blocks[0]?.type !== "text" ||
            !only(blocks[0], ["type", "text"]) || typeof blocks[0].text !== "string") return false;
        const match = /^<user_query>([\s\S]*?)<\/user_query>$/.exec(blocks[0].text.trim());
        if (!match || !(request = plain(match[1]))) return false;
        reply = "";
      } else if (row.role === "assistant" && request && !reply) {
        let tool = false, answer = "";
        for (const block of blocks) {
          if (block?.type === "tool_use" && id(block.name) && only(block, ["type", "name", "input"])) tool = true;
          else if (block?.type === "text" && !answer && typeof block.text === "string" && only(block, ["type", "text"])) answer = block.text;
          else return false;
        }
        if (!tool && !(reply = answer.trim())) return false;
      } else return false;
    }
    // This writer can append thinking to text separated by a blank line.
    // Prefer asking for a copied answer over guessing the boundary.
    return !/\[REDACTED\]|\[Image\]|\[File[:\]]|\n\s*\n/i.test(reply) && add(request, reply);
  }

  try {
    const first = readTranscriptRow(lines[0]);
    if (!first) return null;
    if (selected && !(selected.source === "pi" ? first.type === "session" :
        selected.source === "grok" && first.method && !first.type)) return null;
    if (first.type === "USER_INPUT") {
      const result = pastedAntigravity(text);
      return result && { ...result, source: "antigravity" };
    }
    const rows = [first, ...lines.slice(1).map(readTranscriptRow)];
    if (rows.includes(null)) return null;
    const source = first.type === "session" ? "pi" : first.method ? "grok" : "cursor";
    if (!(source === "pi" ? pi(rows) : source === "grok" ? grok(rows) : cursor(rows))) return null;
    return { pairs, source, excerpt: true };
  } catch { return null; }
}
