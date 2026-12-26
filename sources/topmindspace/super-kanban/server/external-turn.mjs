// Worker-only. The input row was selected from a short-lived server-side
// preview. Never take a file, session body or home directory from the page.
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { t, runWithLanguage } from "./i18n.mjs";
import { createSessionInsights } from "./session-insights.mjs";
import { readDshLocalIndex } from "./dsh-local-index.mjs";

export async function readExternalTurn({ row, input, dshHome, language, metadataOnly, history = false }, readLocalIndex, { home = homedir(), env = process.env } = {}) {
  async function check() {
    const page = row.tool === "dsh" ? readDshLocalIndex({ ...input, home: dshHome }) :
      await readLocalIndex(input, { home, env });
    const matches = page.rows.filter(item => item.tool === row.tool && item.directory === row.directory &&
      item.nativeId === row.nativeId && item.at === row.at && item.title === row.title &&
      !!item.titleFallback === !!row.titleFallback && item.incarnation === row.incarnation &&
      !!item.ungrouped === !!row.ungrouped);
    if (matches.length !== 1) throw new Error("changed");
    return matches[0];
  }
  const checked = await check();
  // Pasted answers stay in the browser. Verify only the selected metadata.
  if (metadataOnly) return { revision: "manual" };
  let result;
  switch (row.tool) {
    case "pi": case "grok": case "antigravity": {
      const { readAgentLog } = await import("./agent-log-transcript.mjs");
      result = readAgentLog(row, { home, env }, history);
      break;
    }
    case "workbuddy": {
      const { readWorkBuddyTranscript, readWorkBuddyHistory } = await import("./workbuddy-transcript.mjs");
      result = (history ? readWorkBuddyHistory : readWorkBuddyTranscript)(row, { home, env });
      break;
    }
    case "minimax": {
      const { readMiniMaxTranscript, readMiniMaxHistory } = await import("./minimax-transcript.mjs");
      result = await (history ? readMiniMaxHistory : readMiniMaxTranscript)(row, { home, env });
      break;
    }
    case "dsh": {
      const { readDshTranscript, readDshHistory } = await import("./dsh-transcript.mjs");
      result = await (history ? readDshHistory : readDshTranscript)(checked, { home: dshHome, env });
      break;
    }
    case "codex": case "opencode": case "claude": {
      const { readToolTranscript, readToolHistory } = await import("./tool-transcripts.mjs");
      result = await (history ? readToolHistory : readToolTranscript)(row, { home, env });
      break;
    }
    default: throw new Error("unsupported");
  }
  const turns = history ? result : [result];
  if (!Array.isArray(turns) || !turns.length) throw new Error("incomplete");
  if (turns.length > 100) throw new Error("oversize");
  let size = 0;
  const hash = createHash("sha256").update(history ? "history" : "latest");
  for (const turn of turns) {
    if (!turn || typeof turn.request !== "string" || typeof turn.reply !== "string" ||
        !turn.reply.trim() || !turn.request.trim()) throw new Error("incomplete");
    size += turn.request.length + turn.reply.length;
    if (turn.request.length > 65536 || turn.reply.length > 65536 || size > 512 * 1024) throw new Error("oversize");
    // Include every earlier request, even if the projection and last answer
    // have not changed. The digest never crosses the service/browser boundary.
    hash.update(JSON.stringify([turn.request, turn.reply]));
  }
  await check();
  const title = row.titleFallback || row.title === row.nativeId ? "" : row.title;
  const insight = runWithLanguage(language, () => {
    const rules = createSessionInsights(t);
    return history ? rules.historyInsight(turns, title) : rules.turnInsight({ ...turns[0], title });
  });
  if (!insight) throw new Error("incomplete");
  return { revision: hash.digest("hex"), insight };
}
