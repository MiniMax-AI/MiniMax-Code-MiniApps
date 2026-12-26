// Worker-only, after a live preview selection. Never accept a file name from
// the browser, a linked project, or any field inside a conversation.
import path from "node:path";
import { indexDirectory } from "./source-records.mjs";
import { logFolder, readLogText, selectedLog, uuid } from "./agent-log-index.mjs";
import { localWorkspaceUri, sqliteAdapters } from "./sqlite-adapters.mjs";
import { readTranscriptDatabase } from "./tool-transcripts.mjs";
import { pastedToolLog } from "./manual-transcript.mjs";
import { pastedAntigravity } from "./antigravity-transcript.mjs";

const fail = reason => { throw new Error(reason); };

// A DONE step alone does not show that the conversation stopped. Require an
// idle, unforked root in exactly the selected workspace and check its last
// user step and total step count against the fixed, complete desktop log.
function desktop(row, { home }, history) {
  if (!uuid.test(row.nativeId)) fail("unsupported");
  const root = logFolder(home, ".gemini", "antigravity");
  if (!root) fail("unsupported");
  const adapter = sqliteAdapters.antigravity;
  function checkpoint() {
    return readTranscriptDatabase(adapter.file(home), ["conversation_summaries"], db => {
      const { root: visible } = adapter.schema(db, home);
      const records = db.prepare(`SELECT workspace_uris, ${adapter.time} AS at, (${visible}) AS eligible,
        status, not_fully_idle, killed, step_count, last_user_input_step_index
        FROM conversation_summaries WHERE conversation_id = ? LIMIT 2`).all(row.nativeId);
      const entry = records[0];
      if (records.length !== 1 || entry.at !== row.at || entry.eligible !== 1) fail("changed");
      if (typeof entry.workspace_uris !== "string" || entry.workspace_uris.length > 65536) fail("unsupported");
      const dirs = JSON.parse(entry.workspace_uris);
      if (!Array.isArray(dirs) || !dirs.length || !dirs.every(uri => localWorkspaceUri(uri) === row.directory)) fail("unsupported");
      const { step_count: count, last_user_input_step_index: lastUser } = entry;
      if (!["CASCADE_RUN_STATUS_IDLE", "IDLE"].includes(entry.status) || entry.killed !== 0 ||
          entry.not_fully_idle !== 0 || !Number.isSafeInteger(count) || !Number.isSafeInteger(lastUser) ||
          lastUser < 0 || lastUser + 1 >= count) fail("incomplete");
      if (count > 30000) fail("oversize");
      return { count, lastUser, history };
    });
  }
  const selected = checkpoint();
  const folder = logFolder(root, "brain", row.nativeId, ".system_generated", "logs");
  if (!folder) fail("unsupported");
  const result = pastedAntigravity(readLogText({ file: path.join(folder, "transcript.jsonl") }), selected);
  const current = checkpoint();
  if (current.count !== selected.count || current.lastUser !== selected.lastUser) fail("changed");
  return result;
}

export function readAgentLog(row, options, history = false) {
  if (!["pi", "grok", "antigravity"].includes(row?.tool) || !row.directory ||
      indexDirectory(row.directory) !== row.directory || typeof row.nativeId !== "string" ||
      !Number.isSafeInteger(row.at) || row.at <= 0) fail("unsupported");
  try {
    let result;
    if (row.tool === "antigravity") result = desktop(row, options, history);
    else {
      const selected = selectedLog(row, options);
      result = pastedToolLog(readLogText(selected), { ...selected, directory: row.directory, history });
    }
    if (!result?.pairs?.length) fail("incomplete");
    return history ? result.pairs : result.pairs.at(-1);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ELOOP" || error instanceof SyntaxError) fail("unsupported");
    throw error;
  }
}
