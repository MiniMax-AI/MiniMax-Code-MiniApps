// Optional one-shot entry for a user's own OS scheduler. There is no server,
// automatic installation, session lookup or agent involved in this process.
import { lstatSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createStore } from "./store.mjs";
import { createBriefSchedule } from "./brief-schedule.mjs";

export function runDueBrief(folder) {
  if (typeof folder !== "string" || !isAbsolute(folder) || basename(resolve(folder)) !== "super-kanban") {
    throw new TypeError("expected-board-directory");
  }
  const dir = resolve(folder);
  const dataDir = dirname(dir);
  if (![dataDir, dir].every(p => lstatSync(p).isDirectory())) throw new TypeError("expected-board-directory");
  const file = lstatSync(join(dir, "brief-schedule.json"), { throwIfNoEntry: false });
  if (!file) return "disabled";
  // Use the stricter directory checks for both hosts. The private folder
  // layout and SQLite lease are identical. Never load/repair the user's board.
  const schedule = createBriefSchedule(createStore({ dataDir }));
  try {
    const before = schedule.read(true);
    if (!before.enabled) return "disabled";
    schedule.start();
    const after = schedule.read(true);
    if (after.delayed) throw new Error("schedule-unavailable");
    return after.latest !== before.latest ? "generated" : "current";
  } finally { schedule.stop(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 3 || process.argv[2] === "--help") {
    console.error("Usage: node brief-once.mjs /absolute/path/to/super-kanban");
    if (process.argv[2] !== "--help") process.exitCode = 2;
  } else {
    try { console.error(runDueBrief(process.argv[2])); }
    catch {
      console.error("Unable to check the local brief. Check the board directory and retry.");
      process.exitCode = 1;
    }
  }
}
