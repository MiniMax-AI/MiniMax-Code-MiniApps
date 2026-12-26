// Optional local scheduler entry. Reads committed state under the same lease
// as the live service. No HTTP, model, session read, or automatic installation.
import fs from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createStore } from "./store.mjs";
import { createBackupSchedule } from "./backup-schedule.mjs";
import { readSidecar, unavailable } from "./private-sidecar.mjs";

export async function runDueBackup(folder) {
  if (typeof folder !== "string" || !isAbsolute(folder) || basename(resolve(folder)) !== "super-kanban") throw unavailable();
  const dir = resolve(folder), dataDir = dirname(dir);
  if (![dir, dataDir].every(p => fs.lstatSync(p).isDirectory())) throw unavailable();
  // A live host may atomically replace the board between pinning its stamp
  // and entering either lease. Retry once from a new, independent snapshot.
  try { return await runPinned(dir, dataDir); }
  catch (error) {
    if (error.code !== "storage-conflict") throw error;
    return runPinned(dir, dataDir);
  }
}

async function runPinned(dir, dataDir) {
  const config = readSidecar(join(dir, "backup-schedule.json"), 16384);
  if (!config?.enabled) return "disabled";
  const store = createStore({ dataDir });
  let snapshot;
  const clock = createBackupSchedule({ store, standalone: config.standalone, current() {
    // withCurrentBoard rechecks the on-disk stamp on both calls. Never
    // invoke the ordinary load/repair path from a background backup.
    if (!snapshot) {
      snapshot = readSidecar(store.stateFile, 128 * 1024 ** 2);
      if (!snapshot) throw unavailable();
      store.readBackup(structuredClone(snapshot));
    }
    return snapshot;
  } });
  try {
    const before = clock.read().history[0]?.day;
    await clock.start();
    const after = clock.read();
    if (after.delayed) {
      store.assertStateCurrent();
      throw unavailable();
    }
    return after.history[0]?.day === before ? "current" : "generated";
  } finally { clock.stop(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 3 || process.argv[2] === "--help") {
    console.error("Usage: node backup-once.mjs /absolute/path/to/super-kanban");
    if (process.argv[2] !== "--help") process.exitCode = 2;
  } else {
    try { console.error(await runDueBackup(process.argv[2])); }
    catch { console.error("Scheduled backup unavailable. Check board storage."); process.exitCode = 1; }
  }
}
