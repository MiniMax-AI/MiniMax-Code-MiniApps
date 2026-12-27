// Only files explicitly chosen in the owner UI cross this boundary. The
// reported path, host artifact and file name never participate in filesystem IO.
import { createHash, randomUUID } from "node:crypto";
import { closeSync, fsyncSync, linkSync, lstatSync, mkdtempSync, openSync, rmSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { badRequest, conflict, readBody } from "./http.mjs";
import { t } from "./i18n.mjs";

const maxFileBytes = 16 * 1024 ** 2;
const limitBytes = 512 * 1024 ** 2;
const maxCount = 4096;
const maxEncoded = Math.ceil(maxFileBytes / 3) * 4;
const maxBody = maxEncoded + 64 * 1024;
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
export const deliveryBinding = (key, version) => hash(JSON.stringify([
  key, version.id, version.at, version.note, version.observed,
]));
const validName = name => typeof name === "string" && name.length <= 255 && name.trim() &&
  !/[. ]$/.test(name) && !/[/\\:\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(name);
const stale = () => conflict(t("版本或副本已变化，请重新打开后核对。"));
const invalid = () => badRequest(t("归档请求无效，请重新选择文件或版本。"));
const tooLarge = () => Object.assign(new Error(t("单个归档文件不能超过 16 MiB。")), { code: "archive-too-large" });
const unavailable = () => Object.assign(new Error("archive-unavailable"), { code: "storage-unavailable" });

function archiveError(error) {
  // Extended SQLite codes retain the primary result in the low byte.
  if ([5, 6].includes(error?.errcode & 255))
    return Object.assign(new Error("archive-busy"), { code: "storage-busy" });
  return error;
}

function decode(body) {
  if (!validName(body.name) || typeof body.base64 !== "string") throw invalid();
  if (body.base64.length > maxEncoded) throw tooLarge();
  const bytes = Buffer.from(body.base64, "base64");
  if (bytes.length > maxFileBytes) throw tooLarge();
  if (bytes.toString("base64") !== body.base64) throw invalid();
  return bytes;
}

const database = dir => join(dir, "delivery-files.sqlite");
const sidecars = ["-journal", "-wal", "-shm"];
function privateDatabase(dir, create) {
  const path = database(dir);
  if (!lstatSync(dir).isDirectory()) throw unavailable();
  for (const suffix of ["", ...sidecars]) {
    const stat = lstatSync(path + suffix, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw unavailable();
  }
  if (!lstatSync(path, { throwIfNoEntry: false })) {
    if (!create) return null;
    closeSync(openSync(path, "wx", 0o600));
  }
  const Sqlite = process.getBuiltinModule("node:sqlite").DatabaseSync;
  let db;
  try {
    db = new Sqlite(path);
    // Synchronous database calls can block every request in the host.
    // Retry only briefly, then let the caller back off and try again.
    db.exec("PRAGMA busy_timeout=40; PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON;");
    if (create) db.exec(
      "CREATE TABLE IF NOT EXISTS snapshots (" +
      "binding TEXT PRIMARY KEY, archiveId TEXT UNIQUE NOT NULL, versionId TEXT NOT NULL," +
      "name TEXT NOT NULL, at TEXT NOT NULL, sha256 TEXT NOT NULL, size INTEGER NOT NULL," +
      "content BLOB NOT NULL CHECK (size = length(content) AND size BETWEEN 0 AND 16777216)) STRICT");
    return db;
  } catch (error) { db?.close(); throw archiveError(error); }
}

// Never swap an existing SQLite database (including an empty one), or move
// one away from its journal. Existing archives always use the transaction below.
export function archiveStamp(dir) {
  const path = database(dir);
  if (!lstatSync(dir).isDirectory() || sidecars.some(s => lstatSync(path + s, { throwIfNoEntry: false }))) return "busy";
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.nlink !== 1n) return "busy";
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs].join("/");
}

export function flushNewArchive(dir) {
  const stamp = archiveStamp(dir);
  if (!stamp || stamp === "busy") throw unavailable();
  const fd = openSync(database(dir), "r+");
  try { fsyncSync(fd); } finally { closeSync(fd); }
  return stamp;
}

// Build a first archive in a private sibling. The board lease is only needed
// for the exclusive link and for compensating a failed board/ledger commit.
export async function stageFirstArchive(dir, build, finish) {
  const scratch = mkdtempSync(join(dir, ".sk-import-"));
  try {
    const stamp = await build(scratch);
    if (!stamp || stamp === "busy") throw unavailable();
    return finish(fallback => {
      if (archiveStamp(dir) || archiveStamp(scratch) !== stamp) throw stale();
      const target = database(dir);
      // Unlike rename, this cannot overwrite a concurrently created archive.
      try { linkSync(database(scratch), target); }
      catch (error) {
        if (error.code === "EEXIST") throw stale();
        // Some removable volumes do not provide hard links. Keep the
        // ordinary SQLite transaction available on those filesystems.
        if (["ENOTSUP", "EOPNOTSUPP", "EPERM", "ENOSYS"].includes(error.code) && !archiveStamp(dir))
          return fallback();
        throw error;
      }
      try { unlinkSync(database(scratch)); }
      catch (error) { unlinkSync(target); throw error; }
      return () => {
        if (archiveStamp(dir) !== stamp) throw unavailable();
        unlinkSync(target);
      };
    });
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

const summary = "binding, archiveId, versionId, name, at, sha256, size";
function metadata(row) {
  if (!validName(row.name) || !Number.isSafeInteger(row.size) || row.size < 0 || row.size > maxFileBytes ||
      !/^[0-9a-f]{64}$/.test(row.sha256)) throw unavailable();
  const { archiveId, versionId, name, at, sha256, size } = row;
  return { archiveId, versionId, name, at, sha256, size };
}

// The immutable revision travels with a task merge and undo. A different
// revision with the same file name (or just a copied UUID) cannot claim it.
function activeBindings(tasks) {
  const owners = new Map();
  for (const task of tasks) for (const group of task.deliverySeries || []) {
    group.versions.forEach((v, index) => {
      const key = deliveryBinding(group.key, v);
      owners.set(key, owners.has(key) ? null : { title: task.title, version: index + 1 });
    });
  }
  return owners;
}

export function deliveryFiles(store, tasks, body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw invalid();
  const { action, key, versionId, archiveId } = body;
  const inventory = ["inventory", "recover", "discard"].includes(action);
  const read = action === "read" || action === "recover";
  const remove = action === "remove" || action === "discard";
  const attach = action === "attach";
  if (!inventory && !read && !remove && !attach && action !== "list") throw invalid();
  const allowed = new Set(["action"]);
  if (!inventory) for (const field of ["key", "id", "expectedCreatedAt", "expectedUpdatedAt", "versionId"]) allowed.add(field);
  if (read || remove) allowed.add("archiveId");
  if (attach) { allowed.add("base64"); allowed.add("name"); }
  if (Object.keys(body).some(k => !allowed.has(k))) throw invalid();
  if ((read || remove) && (typeof archiveId !== "string" || !/^[a-f0-9-]{36}$/.test(archiveId))) throw invalid();
  const bindings = new Map();
  let selected;
  if (!inventory) {
    if (![body.id, key, body.expectedCreatedAt, body.expectedUpdatedAt].every(v => typeof v === "string" && v)) throw invalid();
    const task = tasks.find(row => row.id === body.id);
    if (!task || task.createdAt !== body.expectedCreatedAt || task.updatedAt !== body.expectedUpdatedAt) throw stale();
    const group = task.deliverySeries?.find(row => row.key === key);
    if (!group || (attach && task.archived)) throw stale();
    for (const version of group.versions) {
      const binding = deliveryBinding(key, version);
      bindings.set(binding, version.id);
      if (version.id === versionId) selected = binding;
    }
    if (action !== "list" && !selected) throw stale();
  }
  const bytes = attach ? decode(body) : null;
  return store.withCurrentBoard(() => {
    const db = privateDatabase(store.dir, attach);
    const result = { files: [], usedBytes: 0, limitBytes, maxFileBytes };
    if (!db) {
      if (read || remove) throw stale();
      return result;
    }
    try {
      db.exec(attach || remove ? "BEGIN IMMEDIATE" : "BEGIN");
      const usage = db.prepare("SELECT count(*) AS n, coalesce(sum(size),0) AS used FROM snapshots").get();
      result.usedBytes = usage.used;
      if (attach) {
        if (usage.used + bytes.length > limitBytes || usage.n >= maxCount) {
          throw conflict(t("归档空间已满，请到「维护与备份」下载并移除不需要的副本。"));
        }
        if (db.prepare("SELECT 1 FROM snapshots WHERE binding=?").get(selected)) throw stale();
        db.prepare("INSERT INTO snapshots(binding,archiveId,versionId,name,at,sha256,size,content) VALUES(?,?,?,?,?,?,?,?)")
          .run(selected, randomUUID(), versionId, body.name, new Date().toISOString(), hash(bytes), bytes.length, bytes);
        result.usedBytes += bytes.length;
      }
      if (read || remove) {
        const target = db.prepare("SELECT " + summary + " FROM snapshots WHERE archiveId=?").get(archiveId);
        if (!target || (!inventory && selected !== target.binding)) throw stale();
        const file = metadata(target);
        if (read) {
          const row = db.prepare("SELECT content FROM snapshots WHERE archiveId=? AND length(content)=?").get(archiveId, file.size);
          if (!row || hash(row.content) !== file.sha256) {
            throw conflict(t("归档副本校验失败，已停止下载。请使用原始文件核对。"));
          }
          result.base64 = Buffer.from(row.content).toString("base64");
          result.files = [file];
        } else {
          db.prepare("DELETE FROM snapshots WHERE archiveId=?").run(archiveId);
          result.usedBytes -= file.size;
        }
      }
      if (!read && inventory) {
        const owners = activeBindings(tasks);
        const rows = db.prepare("SELECT " + summary + " FROM snapshots ORDER BY at DESC, archiveId").all();
        result.files = rows.map(row => ({ ...metadata(row), owner: owners.get(row.binding) || null }));
      } else if (!read) {
        const query = db.prepare("SELECT " + summary + " FROM snapshots WHERE binding=?");
        for (const binding of bindings.keys()) {
          const row = query.get(binding);
          if (row) result.files.push(metadata(row));
        }
      }
      db.exec("COMMIT");
      return result;
    } catch (error) { throw archiveError(error); }
    finally { db.close(); }
  });
}

export function makeDeliveryFileHandler(store, currentTasks) {
  // Bound the number of large JSON buffers held during concurrent owner uploads.
  let pendingBytes = 0, pending = 0;
  return async req => {
    const length = Number(req.headers?.["content-length"] ?? maxBody);
    if (!/^application\/json(?:\s*;|\s*$)/i.test(req.headers?.["content-type"] || "") ||
        !Number.isSafeInteger(length) || length < 1 || length > maxBody || pendingBytes + length > maxBody * 2 || pending >= 8) {
      req.resume?.();
      if (length > maxBody) throw tooLarge();
      if (pendingBytes + length > maxBody * 2 || pending >= 8) throw conflict(t("归档正在处理，请稍后再试。"));
      throw invalid();
    }
    pendingBytes += length;
    pending++;
    try {
      const body = await readBody(req, { limit: length, keepSocketOnLimit: true }).catch(error => {
        if (error.message === "request-too-large") throw tooLarge();
        throw invalid();
      });
      return deliveryFiles(store, currentTasks(), body);
    } finally { pending--; pendingBytes -= length; }
  };
}

// Transfer reads at most one BLOB at a time. Detached exports verify each
// exact row and recheck the whole manifest before publication. No shared
// SQLite read transaction is held while a large packet is being encoded.
export const ARCHIVE_LIMITS = { limitBytes, maxFileBytes, maxCount };
export function validArchiveRow(row) {
  const uuid = value => typeof value === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);
  return row && typeof row === "object" && Object.keys(row).length === 7 &&
    uuid(row.archiveId) && uuid(row.versionId) && validName(row.name) &&
    typeof row.binding === "string" && /^[0-9a-f]{64}$/.test(row.binding) &&
    typeof row.sha256 === "string" && /^[0-9a-f]{64}$/.test(row.sha256) &&
    Number.isSafeInteger(row.size) && row.size >= 0 && row.size <= maxFileBytes &&
    typeof row.at === "string" && Number.isFinite(Date.parse(row.at)) && new Date(row.at).toISOString() === row.at;
}

export function withArchiveReader(dir, work, { detached = false } = {}) {
  const db = privateDatabase(dir, false);
  if (!db) return work([], () => { throw unavailable(); });
  try {
    if (!detached) db.exec("BEGIN");
    const rows = db.prepare("SELECT " + summary + " FROM snapshots ORDER BY archiveId LIMIT ?").all(maxCount + 1);
    if (rows.length > maxCount || !rows.every(validArchiveRow) ||
        rows.reduce((sum, r) => sum + r.size, 0) > limitBytes) throw unavailable();
    const query = db.prepare("SELECT content FROM snapshots WHERE archiveId=? AND length(content)=?");
    return work(rows, row => {
      const data = query.get(row.archiveId, row.size)?.content;
      if (!data || hash(data) !== row.sha256) throw conflict(t("归档副本校验失败，已停止下载。请使用原始文件核对。"));
      return data;
    });
  } catch (error) { throw archiveError(error); }
  finally { db.close(); }
}

// Additive restores never discard existing files, including unlinked ones.
// A failed board rename compensates only the insertions from this commit.
function archiveWriter(db, read) {
  const insert = db.prepare("INSERT INTO snapshots(" + summary + ",content) VALUES(?,?,?,?,?,?,?,?)");
  return row => {
    const bytes = read(row);
    if (bytes.length !== row.size || hash(bytes) !== row.sha256) throw unavailable();
    insert.run(row.binding, row.archiveId, row.versionId, row.name, row.at, row.sha256, row.size, bytes);
  };
}

export function installArchiveRows(dir, rows, read) {
  if (!rows.length) return;
  const db = privateDatabase(dir, true);
  try {
    db.exec("BEGIN IMMEDIATE");
    const insert = archiveWriter(db, read);
    for (const row of rows) insert(row);
    db.exec("COMMIT");
  } catch (error) { throw archiveError(error); }
  finally { db.close(); }
  return () => undoArchiveRows({ dir, rows });
}

function archiveIdentity(dir) {
  const stat = lstatSync(database(dir), { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n) throw unavailable();
  return stat.dev + "/" + stat.ino;
}

export function undoArchiveRows({ dir, rows, identity, waitForReaders = false }) {
  if (identity && archiveIdentity(dir) !== identity) throw unavailable();
  const rollback = privateDatabase(dir, false);
  if (!rollback) throw unavailable();
  try {
    // A separate DELETE-journal reader may still have the newly committed
    // rows in its snapshot. Wait off-thread only, while retaining the board
    // lease. Interactive requests keep their short timeout.
    if (waitForReaders) rollback.exec("PRAGMA busy_timeout=3000");
    rollback.exec("BEGIN IMMEDIATE");
    const remove = rollback.prepare("DELETE FROM snapshots WHERE binding=? AND archiveId=? AND sha256=?");
    for (const row of rows) remove.run(row.binding, row.archiveId, row.sha256);
    rollback.exec("COMMIT");
  } catch (error) { throw archiveError(error); }
  finally { rollback.close(); }
}

// A WAL commit normally checkpoints large batches on the caller. Keep an
// idle connection in a worker so the *last close* can do this off-thread.
// No open read transaction, journal mode change or relaxed durability.
if (!isMainThread && workerData?.archiveCheckpoint) {
  const { dir, identity } = workerData.archiveCheckpoint;
  if (archiveIdentity(dir) !== identity) throw unavailable();
  const connection = privateDatabase(dir, false);
  connection.prepare("SELECT 1 FROM snapshots LIMIT 1").get();
  parentPort.once("message", () => connection.close());
  parentPort.postMessage("open");
}

function checkpointOnClose(dir, identity) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), {
      execArgv: [], workerData: { archiveCheckpoint: { dir, identity } },
    });
    let ready = false;
    const stopped = new Promise(done => worker.once("exit", () => {
      // A failure before readiness aborts staging. After readiness SQLite
      // simply checkpoints at the last remaining connection as usual.
      if (!ready) reject(unavailable());
      done();
    }));
    worker.once("error", () => reject(unavailable()));
    worker.once("message", () => {
      ready = true;
      resolve(() => {
        worker.postMessage("close");
        return stopped;
      });
    });
  });
}

// One writer transaction protects the checked manifest while we yield between
// BLOBs. No board or relay lease (and no in-memory board draft) crosses a yield.
// A cancellation or a failed stale check closes the uncommitted transaction.
export async function stageArchiveAppend({ dir, rows, read, check, publish, compensate }) {
  const identity = archiveIdentity(dir);
  const db = privateDatabase(dir, false);
  if (!db) throw unavailable();
  let pending, release;
  const sameFile = () => { if (archiveIdentity(dir) !== identity) throw stale(); };
  try {
    if (db.prepare("PRAGMA journal_mode").get().journal_mode === "wal") {
      release = await checkpointOnClose(dir, identity);
      db.exec("PRAGMA wal_autocheckpoint=0");
    }
    db.exec("BEGIN IMMEDIATE");
    // Before spilling dirty pages we can still read via the original reader.
    check();
    const insert = archiveWriter(db, read);
    let bytes = 0, count = 0;
    for (const row of rows) {
      insert(row);
      bytes += row.size;
      if (++count >= 32 || bytes >= 2 * 1024 ** 2) {
        await yieldTurn();
        bytes = count = 0;
      }
    }
    // The normal synchronous publication path rechecks the board and pair
    // under their leases. Never try to read a spilled transaction via a
    // second connection. SQLite retains the writer lock until this COMMIT.
    return publish((_, hold) => {
      db.exec("COMMIT");
      return () => {
        pending = compensate({ dir, rows, identity });
        hold(pending);
      };
    }, sameFile);
  } catch (error) { throw archiveError(error); }
  finally {
    try { db.close(); }
    finally {
      try { if (pending) await pending; }
      finally { if (release) await release(); }
    }
  }
}
