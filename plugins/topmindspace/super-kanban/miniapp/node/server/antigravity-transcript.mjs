// Embedded in the local review UI. JSON.parse takes the final value for a
// duplicate key. Count delimiters outside strings against the actual keys,
// including nested fields and keys spelled with escapes.
export function readTranscriptRow(line) {
  let count = 0;
  const row = JSON.parse(line, (_, value) => {
    if (value && typeof value === "object" && !Array.isArray(value)) count += Object.keys(value).length;
    return value;
  });
  for (const [token] of line.matchAll(/"(?:\\.|[^"\\])*"|:/g)) if (token === ":") count--;
  return count === 0 && row && typeof row === "object" && !Array.isArray(row) ? row : null;
}

// This parser never resolves a path or session.
// DONE describes an individual step, not the outcome of a whole turn.
export function pastedAntigravity(text, selected) {
  if (typeof text !== "string" || text.length > (selected ? 16 * 1024 * 1024 : 512 * 1024) || !text.trim()) return null;
  const allowed = new Set(["step_index", "source", "type", "status", "created_at", "completed_at", "content"]);
  if (selected) allowed.add("truncated_fields");
  const modelFields = new Set(["model", "thinking", "tool_calls", "input_tokens", "cache_read_tokens",
    "output_tokens", "response_id"]);
  const pairs = [];
  let request = "", previous, previousTime = "", context = false, pendingTool = false, lastUser;
  // agy 1.6.4 embeds the clock, model settings and potentially workspace
  // context in USER_INPUT.content. Never use the whole envelope as a goal.
  function visible(row) {
    if (typeof row.content !== "string") return "";
    let body = row.content.trim().replace(/\r\n/g, "\n");
    if (row.source === "USER_EXPLICIT" && body.startsWith("<USER_REQUEST>\n")) {
      const parts = /^<USER_REQUEST>\n([\s\S]*?)\n<\/USER_REQUEST>([\s\S]*)$/.exec(body);
      if (!parts) return "";
      let rest = parts[2];
      for (const field of ["ADDITIONAL_METADATA", "USER_SETTINGS_CHANGE"]) {
        const open = "\n<" + field + ">\n", close = "\n</" + field + ">";
        if (!rest.startsWith(open)) continue;
        const end = rest.indexOf(close, open.length);
        if (end < 0 || /<\/?USER_REQUEST\b/i.test(rest.slice(open.length, end))) return "";
        rest = rest.slice(end + close.length);
      }
      if (rest) return "";
      body = parts[1].trim();
    }
    // After unwrapping, only plain text is supported. Reject even unknown,
    // escaped or incomplete markup rather than extracting its inner text.
    // Keep ordinary numeric comparisons such as “< 10” or “<= 5”.
    if (/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff\ufffd]/.test(body) ||
        /(?:<|&(?:lt|#0*60|#x0*3c);)\s*[^0-9=+.\s-]/i.test(body)) return "";
    return body;
  }
  // Date parsing can normalize a nonexistent day and loses sub-millisecond
  // precision. Round-trip whole UTC seconds, then compare padded fractions.
  function utcKey(value) {
    if (typeof value !== "string") return "";
    const match = /^((?!0000)\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?Z$/.exec(value);
    if (!match) return "";
    const second = new Date(match[1] + "Z");
    if (!Number.isFinite(second.getTime()) || second.toISOString() !== match[1] + ".000Z") return "";
    return match[1] + "." + (match[2] || "").padEnd(9, "0");
  }
  for (const line of text.trim().split(/\r?\n/)) {
    let row;
    try { row = readTranscriptRow(line); } catch { return null; }
    if (!row || row.status !== "DONE" || !Number.isSafeInteger(row.step_index) || row.step_index < 0 ||
        (previous !== undefined && row.step_index !== previous + 1)) return null;
    const keys = Object.keys(row);
    const planner = row.source === "MODEL" && row.type === "PLANNER_RESPONSE";
    if (keys.some(key => !allowed.has(key) && !(planner && modelFields.has(key))) ||
        keys.some(key => key.endsWith("_tokens") && (!Number.isSafeInteger(row[key]) || row[key] < 0)) ||
        (row.tool_calls !== undefined && !Array.isArray(row.tool_calls))) return null;
    // The desktop compact log can clip private reasoning or a tool result.
    // Neither field is projected. A clipped question, answer or call
    // descriptor still makes the turn unusable. Never open a second file.
    const clipped = row.truncated_fields;
    if (clipped !== undefined && (!Array.isArray(clipped) || clipped.length !== 1 ||
        !(clipped[0] === "thinking" && planner && typeof row.thinking === "string" ||
          clipped[0] === "content" && row.source === "MODEL" && row.type === "GENERIC" &&
          typeof row.content === "string"))) return null;
    for (const field of ["created_at", "completed_at"]) {
      if (row[field] === undefined) continue;
      const time = utcKey(row[field]);
      if (!time || time < previousTime) return null;
      previousTime = time;
    }
    if (selected && previous === undefined && row.step_index !== 0) return null;
    previous = row.step_index;
    if (selected && !selected.history && previous < selected.lastUser) continue;
    // The JSONL step format has no call id. Only accept an unambiguous
    // adjacent single call/result pair and require a later final response.
    // Neither the call's narration nor its arguments or output are projected.
    if (pendingTool) {
      if (row.source !== "MODEL" || row.type !== "GENERIC" || typeof row.content !== "string") return null;
      pendingTool = false;
      continue;
    }
    if (row.tool_calls?.length) {
      const [call] = row.tool_calls;
      if (!request || row.tool_calls.length !== 1 || typeof call?.name !== "string" || !call.name.trim() ||
          !call.args || typeof call.args !== "object" || Array.isArray(call.args) ||
          Object.keys(call).some(key => key !== "name" && key !== "args")) return null;
      pendingTool = true;
      continue;
    }
    if (request && !context && row.source === "SYSTEM" && ["CONVERSATION_HISTORY", "SYSTEM_MESSAGE"].includes(row.type)) {
      context = true;
      continue;
    }
    const content = visible(row);
    if (!content || content.length > 65536) return null;
    if (!request && row.source === "USER_EXPLICIT" && row.type === "USER_INPUT") {
      lastUser = previous;
      request = content;
      context = false;
    } else if (request && planner) {
      pairs.push({ request, reply: content });
      if (pairs.length > 100) return null;
      request = "";
    } else return null;
  }
  if (selected && (previous + 1 !== selected.count || lastUser !== selected.lastUser)) return null;
  return pairs.length && !request ? { pairs, excerpt: true } : null;
}
