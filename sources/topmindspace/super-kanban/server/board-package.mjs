// .skpack v1: magic, two BE lengths, UTF-8 index and board, ordered raw
// snapshots, then a SHA-256 of all preceding bytes. No paths or extraction.
// Checksums detect damaged transfers, not the identity of a sender.
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { pipeline } from "node:stream/promises";
import { isDeepStrictEqual } from "node:util";
import { badRequest, conflict, isStorageFull, readBody } from "./http.mjs";
import { t, runWithLanguage, currentLanguage } from "./i18n.mjs";
import { readRelay, sealRelay } from "./paired-relay.mjs";
import { regular, unavailable } from "./private-sidecar.mjs";
import { BACKUP_FILE_LIMIT, encodeBackupFile, standaloneBackupState, standaloneExport } from "./backup-file.mjs";
import { ARCHIVE_LIMITS, deliveryBinding, installArchiveRows, validArchiveRow, withArchiveReader,
  stageFirstArchive, archiveStamp, flushNewArchive, stageArchiveAppend, undoArchiveRows } from "./delivery-files.mjs";
import { validDeliverySeries } from "./delivery-versions.mjs";
import { portableState, taskId } from "./portable-state.mjs";

import { incomingSync, outgoing } from "./sync-ledger.mjs";
import { LOCK_MAGIC, decryptPackage, encryptPackage, manualKey } from "./package-lock.mjs";

const MAGIC = "SKPACK1\n";
const INDEX_LIMIT = 8 * 1024 ** 2;
const WORKER_THRESHOLD = 2 * 1024 ** 2;
const { limitBytes, maxCount } = ARCHIVE_LIMITS;
const maxBytes = BACKUP_FILE_LIMIT + INDEX_LIMIT + limitBytes + 48;
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const invalid = () => badRequest(t("备份包不完整、格式不兼容或校验失败。请重新导出。"));
const stale = () => Object.assign(new Error(t("看板、归档或备份包已变化，请重新预览。")), { code: "revision-conflict" });
const oversized = () => Object.assign(new Error(t("备份包超过大小或文件数量限制。")), { code: "backup-too-large" });
const fileConflict = () => Object.assign(conflict(t("目标已有不同内容的同版副本。请先下载并核对，未覆盖任何文件。")), { fileConflict: true });
const hostName = standalone => standalone ? "minimax" : "dsh";

function temporary(work) {
  const dir = fs.mkdtempSync(join(tmpdir(), "sk-transfer-"));
  const file = join(dir, "payload");
  let fd, pending;
  try {
    fd = fs.openSync(file, "wx+", 0o600);
    // Also protects interrupted requests from leaving private transfer files.
    if (process.platform !== "win32") fs.unlinkSync(file);
    const result = work(fd);
    if (!result?.then) return result;
    pending = true;
    return result.finally(cleanup);
  } finally { if (!pending) cleanup(); }
  function cleanup() {
    if (fd !== undefined) fs.closeSync(fd);
    if (process.platform === "win32") fs.rmSync(file, { force: true });
    fs.rmdirSync(dir);
  }
}

function write(fd, bytes) {
  let offset = 0;
  while (offset < bytes.length) {
    const n = fs.writeSync(fd, bytes, offset, bytes.length - offset);
    if (!n) throw new Error("short-write");
    offset += n;
  }
}

// Await each partial write before requesting more input. A slow disk must
// neither block unrelated requests nor leave a queue of retained chunks.
async function uploadChunk(fd, bytes) {
  for (let offset = 0; offset < bytes.length;) {
    const n = await new Promise((resolve, reject) => fs.write(fd, bytes, offset, bytes.length - offset,
      (error, count) => error ? reject(error) : resolve(count)));
    if (!n) throw unavailable();
    offset += n;
  }
}

function read(fd, position, size, bytes = Buffer.allocUnsafe(size)) {
  for (let i = 0; i < size;) {
    const n = fs.readSync(fd, bytes, i, size - i, position + i);
    if (!n) throw invalid();
    i += n;
  }
  return bytes;
}

function parseJson(bytes) {
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { throw invalid(); }
}

function fullBoard(state, standalone) {
  if (standalone) return standaloneExport(state);
  // No cache of unrelated chat titles, transient scans or chat transcripts.
  const { version, tasks, projects, ideas, localSources, externalImportExclusions, settings,
    usage, ignoredSessions, suppressedSessions, deletedLog, recovery, workspaces, activity } = state;
  return { ok: true, generatedAt: new Date().toISOString(), state: { version, tasks, projects, ideas,
    localSources, externalImportExclusions, settings, usage, ignoredSessions, suppressedSessions,
    deletedLog, recovery, workspaces, activity } };
}

// A short lease captures the board and archive manifest. All source values
// are encoded before yielding, but reading BLOBs, hashing and encrypting happen
// without the board lease. A second lease checks every cursor before publish.
function prepare({ store, standalone, current }, mode, reset, channel) {
  const dir = store.dir;
  const { state, rows } = store.withCurrentBoard(() => ({
    state: current(), rows: withArchiveReader(dir, rows => rows),
  }));
  const savedAt = state.savedAt, revision = hash(JSON.stringify(rows));
  const portable = mode === "sync" ? outgoing(dir, state, rows, reset, channel) : mode === "migrate" ? portableState(state) : null;
  if (channel && !Object.values(portable.changed).some(Boolean)) return null;
  const board = Buffer.from(encodeBackupFile(portable?.backup || fullBoard(state, standalone), BACKUP_FILE_LIMIT, standalone).text);
  const sources = portable ? (portable.include || rows).filter(item => portable.bindings.has(item.binding)) : rows;
  const files = sources.map(row => ({ ...row, binding: portable ? portable.bindings.get(row.binding) : row.binding }));
  if (new Set(files.map(row => row.binding)).size !== files.length) throw fileConflict();
  const index = Buffer.from(JSON.stringify({ source: hostName(standalone), mode, files, sync: portable?.sync,
    skipped: rows.length - sources.length, detached: portable?.summary.detached || 0, converted: portable?.summary.converted || 0 }));
  if (index.length > INDEX_LIMIT) throw oversized();
  const transfer = portable?.sync && { packet: portable.sync.packet, sequence: portable.sync.sequence, full: !portable.sync.parent };
  return { payload: { dir, board, sources, index }, transfer, commit(install) {
    store.withCurrentBoard(() => {
      if (current().savedAt !== savedAt || withArchiveReader(dir, rows => hash(JSON.stringify(rows))) !== revision) throw stale();
      install?.();
      portable?.publish?.();
    });
  } };
}

function* encodedChunks({ index, board, sources }, get) {
  const header = Buffer.alloc(16);
  header.write(MAGIC);
  header.writeUInt32BE(index.length, 8);
  header.writeUInt32BE(board.length, 12);
  const digest = createHash("sha256");
  for (const data of [header, index, board]) {
    digest.update(data);
    yield data;
  }
  for (const row of sources) {
    const data = get(row);
    digest.update(data);
    yield data;
  }
  yield digest.digest();
}

function encode({ fd, payload, writer, manual, relay, packet }) {
  const stream = (_, get) => {
    const chunks = encodedChunks(payload, get);
    if (relay) sealRelay(fd, relay, packet, chunks);
    else if (writer || manual) encryptPackage({ writer, manual, chunks, put: bytes => write(fd, bytes) });
    else for (const bytes of chunks) write(fd, bytes);
  };
  if (payload.sources.length) withArchiveReader(payload.dir, stream, { detached: true });
  else stream();
  if (writer || relay) fs.fsyncSync(fd);
}

if (!isMainThread && workerData?.packageJob) {
  runWithLanguage(workerData.language, async () => {
    const { kind, job } = workerData.packageJob;
    try {
      const value = await ({ encode, inspect, prepareCopies, undoArchiveRows })[kind](job);
      parentPort.postMessage({ ok: true, value });
    } catch (error) {
      parentPort.postMessage({ code: isStorageFull(error) ? "ENOSPC" : error.code, message: ["busy", "invalid-input"].includes(error.code) ? error.message : undefined });
    } finally { job.manual?.key.fill(0); }
  });
}

// Small packets need no thread startup. The service bounds simultaneous
// requests; the clock and paired loop each allow one background job.
function assemble(job) {
  const { board, index, sources } = job.payload;
  if (board.length + index.length + sources.reduce((n, row) => n + row.size, 0) < WORKER_THRESHOLD)
    return encode(job);
  return background("encode", job);
}

function background(kind, job) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { execArgv: [],
      workerData: { packageJob: { kind, job }, language: currentLanguage() } });
    let result;
    worker.once("message", value => { result = value; });
    worker.once("error", () => { result = null; });
    // Wait until all writes have stopped before closing or reusing the fd.
    worker.once("exit", code => {
      if (code === 0 && result?.ok) return resolve(result.value);
      if (result?.code === "busy") return reject(conflict(result.message));
      if (result?.code === "invalid-input") return reject(badRequest(result.message));
      if (result?.code === "backup-too-large") return reject(oversized());
      if (result?.code === "storage-busy" || result?.code === "ENOSPC") return reject(Object.assign(unavailable(), { code: result.code }));
      reject(unavailable());
    });
  });
}

// Scheduled and relay files are encrypted directly into an unpublished
// sibling. A successful commit only renames it; no second large copy.
function stage(dir, job, finish) {
  const file = join(dir, "." + randomUUID() + ".tmp");
  let fd = fs.openSync(file, "wx", 0o600), installed = false;
  const clean = () => {
    if (fd !== undefined) fs.closeSync(fd);
    if (!installed) fs.rmSync(file, { force: true });
  };
  function done() {
    const source = fs.fstatSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    return finish(target => {
      const stat = regular(file, 600 * 1024 ** 2);
      if (!stat || source.dev !== stat.dev || source.ino !== stat.ino || source.size !== stat.size) throw unavailable();
      fs.renameSync(file, target);
      installed = true;
    });
  }
  let pending;
  try {
    pending = assemble({ ...job, fd });
    return pending ? pending.then(done).finally(clean) : done();
  } finally { if (!pending) clean(); }
}

async function* streamChunks(fd) {
  const size = fs.fstatSync(fd).size;
  for (let offset = 0; offset < size;) {
    const chunk = Buffer.allocUnsafe(Math.min(size - offset, 262144));
    const n = await new Promise((resolve, reject) => fs.read(fd, chunk, 0, chunk.length, offset,
      (err, count) => err ? reject(err) : resolve(count)));
    if (!n) throw invalid();
    offset += n;
    yield chunk.subarray(0, n);
  }
}

export async function streamPackage(fd, res, mode, transfer) {
  res.writeHead(200, {
    "Content-Type": "application/octet-stream", "Content-Length": String(fs.fstatSync(fd).size),
    "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    ...(transfer && { "X-Super-Kanban-Sync": (transfer.full ? "full-" : "delta-") + transfer.sequence }),
    "Content-Disposition": "attachment; filename=super-kanban-" + mode + ".skpack",
  });
  await pipeline(streamChunks(fd), res);
}

export function scheduledPackage(options, writer, publish) {
  const plan = prepare(options, "full");
  return stage(options.store.dir, { payload: plan.payload, writer },
    install => plan.commit(() => publish(install)));
}

export async function sendBoardPackage(req, res, { store, standalone, current }) {
  if (!/^application\/json(?:\s*;|\s*$)/i.test(req.headers["content-type"] || "")) throw invalid();
  const input = await readBody(req, { limit: 2048 });
  if (!["full", "migrate", "sync"].includes(input?.mode) ||
      Object.keys(input).some(k => !["mode", "password", "reset"].includes(k)) ||
      (input.reset !== undefined && (input.mode !== "sync" || typeof input.reset !== "boolean"))) throw invalid();
  const manual = input.password === undefined ? null : await manualKey(input.password);
  try {
    return await temporary(async fd => {
      const plan = prepare({ store, standalone, current }, input.mode, input.reset);
      await assemble({ fd, payload: plan.payload, manual });
      manual?.key.fill(0);
      plan.commit();
      return streamPackage(fd, res, input.mode, plan.transfer);
    });
  } finally { manual?.key.fill(0); }
}

// Optional BE length + JSON controls + original file, all in the request body.
// Do not send credentials in URLs, headers, error messages or preview tickets.
async function receive(req, fd, clear) {
  const length = Number(req.headers["content-length"]);
  const framed = req.headers["content-type"] === "application/x-super-kanban-package";
  const controlLimit = 4 * 1024 ** 2;
  const cap = maxBytes + 16384 + (framed ? controlLimit + 4 : 0);
  if (length > cap) { req.resume?.(); throw oversized(); }
  if ((!framed && !/^application\/octet-stream$/i.test(req.headers["content-type"] || "")) ||
      (Number.isFinite(length) && length < 48)) { req.resume?.(); throw invalid(); }
  // Consume controls in memory, even when the four-byte prefix is split
  // across packets. Only the package itself may reach the temporary file.
  let size = 0, total = 0, offset = 0, controls = {};
  let prefix = framed ? Buffer.alloc(4) : null;
  const timeout = setTimeout(() => req.destroy(), 300_000);
  timeout.unref?.();
  try {
    for await (let bytes of req) {
      total += bytes.length;
      if (total > cap) throw oversized();
      while (prefix && bytes.length) {
        const n = Math.min(prefix.length - offset, bytes.length);
        bytes.copy(prefix, offset, 0, n);
        bytes = bytes.subarray(n);
        offset += n;
        if (offset < prefix.length) continue;
        if (total - bytes.length === 4) {
          const length = prefix.readUInt32BE();
          if (length < 2 || length > controlLimit) throw invalid();
          prefix = Buffer.alloc(length);
          offset = 0;
        } else {
          controls = parseJson(prefix);
          if (!controls || typeof controls !== "object" || Array.isArray(controls)) throw invalid();
          prefix.fill(0);
          prefix = null;
        }
      }
      size += bytes.length;
      if (size > maxBytes + 16384) throw oversized();
      await uploadChunk(fd, bytes);
    }
  } finally { clearTimeout(timeout); prefix?.fill(0); }
  if (prefix || size < 48 || (Number.isFinite(length) && total !== length)) throw invalid();
  const choices = controls.choices ?? {};
  if (typeof choices !== "object" || Array.isArray(choices)) throw invalid();
  const encrypted = read(fd, 0, 8).toString() === LOCK_MAGIC;
  const job = { fd, size, clear, encrypted, password: encrypted ? controls.password : undefined };
  const parsed = await (size < WORKER_THRESHOLD ? inspect(job) : background("inspect", job));
  return { ...parsed, fd: encrypted ? clear : fd, choices, encrypted };
}

function inspect({ fd, size, clear, encrypted, password, relay }) {
  if (relay) readRelay(relay, bytes => write(fd, bytes));
  if (encrypted) return decryptPackage({ password, size, read: (pos, count) => read(fd, pos, count),
    put: data => write(clear, data) }).then(() => parsePackage(clear));
  return parsePackage(fd);
}

function parsePackage(fd) {
  const size = fs.fstatSync(fd).size;
  if (size > maxBytes) throw oversized();
  const bytes = (pos, count) => read(fd, pos, count);
  const header = bytes(0, 16);
  const a = header.readUInt32BE(8), b = header.readUInt32BE(12);
  if (header.toString("utf8", 0, 8) !== MAGIC || a > INDEX_LIMIT || b > BACKUP_FILE_LIMIT ||
      size < 48 + a + b || size - (48 + a + b) > limitBytes) throw invalid();
  const digest = createHash("sha256").update(header);
  const index = bytes(16, a), board = bytes(16 + a, b);
  digest.update(index).update(board);
  const meta = parseJson(index);
  if (!meta || !["dsh", "minimax"].includes(meta.source) || !["full", "migrate", "sync"].includes(meta.mode) ||
      !Array.isArray(meta.files) || meta.files.length > maxCount || !meta.files.every(validArchiveRow) ||
      ![meta.skipped, meta.detached, meta.converted].every(n => Number.isSafeInteger(n) && n >= 0)) throw invalid();
  const positions = new Map(), bindings = new Set();
  const chunk = Buffer.allocUnsafe(Math.min(262144, size));
  let cursor = 16 + a + b;
  for (const row of meta.files) {
    if (positions.has(row.archiveId) || bindings.has(row.binding) || cursor + row.size > size - 32) throw invalid();
    positions.set(row.archiveId, cursor);
    bindings.add(row.binding);
    const file = createHash("sha256"), end = cursor + row.size;
    while (cursor < end) {
      const data = chunk.subarray(0, end - cursor);
      read(fd, cursor, data.length, data);
      file.update(data);
      digest.update(data);
      cursor += data.length;
    }
    if (file.digest("hex") !== row.sha256) throw invalid();
  }
  const checksum = digest.digest("hex");
  if (cursor !== size - 32 || bytes(cursor, 32).toString("hex") !== checksum) throw invalid();
  return { meta, checksum, backup: parseJson(board), positions };
}

function versionMap(tasks) {
  const map = new Map();
  for (const task of tasks) for (const group of task.deliverySeries || []) for (const version of group.versions) {
    const key = deliveryBinding(group.key, version);
    if (map.has(key)) throw fileConflict();
    map.set(key, version.id);
  }
  return map;
}

function planFiles(dir, incoming, files, portable, mapping) {
  const bindings = versionMap(incoming.tasks);
  return withArchiveReader(dir, local => {
    const byKey = new Map(local.map(item => [item.binding, item]));
    const ids = new Set(local.map(item => item.archiveId));
    let bytes = local.reduce((n, item) => n + item.size, 0);
    const added = [], reuse = [];
    for (let row of files) {
      if ((portable || bindings.has(row.binding)) && bindings.get(row.binding) !== row.versionId) throw invalid();
      if (mapping) {
        if (!mapping.has(row.binding)) continue;
        row = { ...row, binding: mapping.get(row.binding) };
      }
      const old = byKey.get(row.binding);
      if (old) {
        if (old.sha256 !== row.sha256 || old.versionId !== row.versionId || old.name !== row.name ||
            old.size !== row.size || old.at !== row.at) throw fileConflict();
        reuse.push(old);
      } else {
        if (ids.has(row.archiveId)) throw fileConflict();
        added.push(row);
        bytes += row.size;
      }
    }
    if (bytes > limitBytes || local.length + added.length > maxCount)
      throw conflict(t("归档空间已满，请到「维护与备份」下载并移除不需要的副本。"));
    return { added, reuse, revision: hash(JSON.stringify(local)) };
  });
}

// Compare the returning rows in the same portable ID space used on export.
// Only project this package's rows so unrelated local records stay untouched.
function migrationRows(state, imported, portable) {
  const collision = () => conflict(t("同一项目、任务或便签在目标看板有不同记录。迁移已停止，未覆盖已有数据。"));
  const priorTasks = new Map(state.tasks.map(row => [taskId(row.id), row]));
  if (priorTasks.size !== state.tasks.length) throw collision();
  const retired = new Set(state.recovery.map(entry => taskId(entry.task.id)));
  // Older backups can retain only the deletion log. A user restore also
  // leaves that log intact, so compare live tasks normally in that case.
  for (const { id } of state.deletedLog) {
    if (typeof id !== "string" || !id) continue;
    const portableId = taskId(id);
    if (!priorTasks.has(portableId)) retired.add(portableId);
  }
  const original = id => priorTasks.get(id)?.id || id;
  const merged = { ...state }, incoming = { version: state.version };
  let duplicates = 0;
  for (const key of ["projects", "tasks", "ideas"]) {
    const prior = key === "tasks" ? priorTasks : new Map(state[key].map(row => [row.id, row]));
    merged[key] = state[key].slice();
    incoming[key] = imported[key].map(row => {
      if (key === "tasks" && retired.has(row.id)) throw collision();
      const old = prior.get(row.id);
      if (old) {
        duplicates++;
        return old;
      }
      // Incoming rows are freshly decoded. Resolve links on additions only.
      if (key === "tasks") for (const edge of row.relations || []) edge.taskId = original(edge.taskId);
      if (key === "projects") for (const memory of row.memories || []) {
        if (memory.source) memory.source.taskId = original(memory.source.taskId);
      }
      merged[key].push(row);
      return row;
    });
  }
  if (!duplicates) return { merged, duplicates };
  let projected;
  try { projected = portableState(incoming); } catch { throw collision(); }
  if (!isDeepStrictEqual(projected.backup.state, portable)) throw collision();
  // A native file key can differ from the detached name sent by the peer.
  const bindings = new Map(Array.from(projected.bindings, ([native, key]) => [key, native]));
  return { merged, duplicates, bindings };
}

// A portable package is a set of additions. Existing owner settings, sources,
// recovery history and permissions are not imported, normalized or replaced.
function additions(store, state, backup, standalone, sync, choices, confirm, channel) {
  const input = standaloneBackupState(backup);
  // Do not accept capture fingerprints or host capabilities even in a
  // hand-edited package carrying a fresh checksum.
  // readBackup normalizes decoded records in place. Keep the independent
  // export projection for the later comparison with the original owner.
  const portable = portableState(input).backup.state;
  if (!isDeepStrictEqual(portable, backup.state)) throw invalid();
  const imported = store.readBackup(input);
  const exchange = sync ? incomingSync(store.dir, state, imported, sync, choices, confirm, channel) : null;
  const { merged, duplicates = 0, bindings } = exchange || migrationRows(state, imported, portable);
  // Verify capacity and references as a whole. Never normalize the live state.
  store.readBackup(structuredClone(merged));
  encodeBackupFile(fullBoard(merged, standalone), BACKUP_FILE_LIMIT, standalone);
  versionMap(merged.tasks);
  return { merged, imported, duplicates, exchange, bindings };
}

export async function receiveBoardPackage(req, confirm, options) {
  return temporary(fd => temporary(async clear =>
    applyPackage(await receive(req, fd, clear), options, confirm, {
      expectedSavedAt: req.headers["x-super-kanban-expected-saved-at"],
      backupHash: req.headers["x-super-kanban-backup-hash"],
    })));
}

// Background and manual transfers must pass the very same validation, file
// binding checks, board transaction and rollback paths. No synthetic HTTP.
export function sendPairedPackage(options, channel, reset, writer, finish) {
  const plan = prepare(options, "sync", reset, channel);
  if (!plan) return null;
  const job = { payload: plan.payload, relay: writer.key, packet: plan.transfer.packet };
  return stage(writer.dir, job, install =>
    finish(plan.transfer, publish => plan.commit(() => publish(install))));
}

export function receivePairedPackage(options, channel, pending, relay, ticket, finish) {
  return temporary(fd => {
    const apply = data => {
      if (data.meta.mode !== "sync" || data.meta.source !== pending.host ||
          data.meta.sync?.packet !== pending.packet || data.meta.sync.sequence !== pending.sequence) throw invalid();
      return applyPackage({ ...data, fd, encrypted: true, choices: ticket?.choices || {} },
        options, !!ticket && !ticket.previewOnly, ticket, channel, finish);
    };
    const job = { fd, relay };
    return relay.size < WORKER_THRESHOLD ? apply(inspect(job)) : background("inspect", job).then(apply);
  });
}

function copyRows(dir, { fd, positions, added }) {
  return installArchiveRows(dir, added, row => read(fd, positions.get(row.archiveId), row.size));
}

function prepareCopies({ dir, reuse, scratch, ...source }) {
  if (reuse.length) withArchiveReader(dir, (_, get) => {
    for (const row of reuse) get(row);
  }, { detached: true });
  if (scratch) {
    copyRows(scratch, source);
    return flushNewArchive(scratch);
  }
}

function applyPackage({ meta, checksum, backup, fd, positions, choices, encrypted },
    { store, current, standalone, decode, commit }, confirm, ticket, channel, finish = apply => apply()) {
  const state = current();
  // A new local revision may have changed the set of conflict IDs. Prompt for
  // a fresh preview before interpreting choices made against the old one.
  if (confirm && state.savedAt !== ticket.expectedSavedAt) throw stale();
  const sync = meta.mode === "sync";
  if (sync !== Boolean(meta.sync)) throw invalid();
  const portable = meta.mode !== "full";
  if (!portable && meta.source !== hostName(standalone)) {
    throw badRequest(t("完整备份仅用于原宿主。请在来源端导出跨宿主迁移包。"));
  }
  let next, incoming, exchange, bindings, duplicates = 0;
  try {
    if (portable) {
      ({ merged: next, imported: incoming, duplicates, exchange, bindings } = additions(store, state, backup, standalone, meta.sync, choices, confirm, channel));
    } else {
      if (!backup?.ok || (standalone ? backup.format !== "super-kanban/minimax-v1" : backup.format !== undefined)) throw invalid();
      const raw = backup.state;
      if (!Array.isArray(raw?.tasks) || !Array.isArray(raw?.recovery) || !Array.isArray(raw?.ideas)) throw invalid();
      const tasks = raw.tasks.concat(raw.recovery.flatMap(row => row.beforeTarget ? [row.task, row.beforeTarget] : [row.task]));
      if (tasks.some(task => task.deliverySeries !== undefined && !validDeliverySeries(task.deliverySeries, standalone))) throw invalid();
      incoming = next = decode(backup);
      if (incoming.recovery.length !== raw.recovery.length) throw invalid();
    }
  } catch (error) {
    if (error.code === "pair-reset" || error.code === "storage-unavailable" || error.code === "busy" || error.code === "invalid-input" || error.code === "backup-too-large") throw error;
    throw invalid();
  }
  const plan = store.withCurrentBoard(() => planFiles(store.dir, incoming, meta.files, portable, bindings));
  const expectedSavedAt = state.savedAt;
  const backupHash = hash(JSON.stringify([checksum, expectedSavedAt, plan.revision, exchange?.revision]));
  const { mode, source, files, skipped, detached, converted } = meta;
  const preview = {
    mode, source, encrypted, expectedSavedAt, backupHash, duplicates, skipped, detached, converted,
    ...(typeof backup.generatedAt === "string" && Number.isFinite(Date.parse(backup.generatedAt)) &&
      { generatedAt: Date.parse(backup.generatedAt) }),
    ...(exchange && { sequence: meta.sync.sequence, delta: !!meta.sync.parent, summary: exchange.summary,
      automatic: exchange.automatic, retained: exchange.retained,
      addedFileNames: plan.added.map(row => row.name),
      skippedFileNames: files.filter(row => !exchange.bindings.has(row.binding)).map(row => row.name),
      skippedFiles: files.filter(row => !exchange.bindings.has(row.binding)).length, conflicts: exchange.conflicts }),
    current: state.tasks.length, incoming: next.tasks.length,
    currentProjects: state.projects.length, incomingProjects: next.projects.length,
    currentIdeas: state.ideas.length, incomingIdeas: next.ideas.length,
    currentRecovery: state.recovery.length, incomingRecovery: next.recovery.length,
    files: files.length, newFiles: plan.added.length, bytes: files.reduce((n, row) => n + row.size, 0),
    memories: incoming.projects.reduce((n, p) => n + (p.memories?.length || 0), 0),
    names: incoming.projects.slice(0, 5).map(p => p.name),
  };
  const previewOnly = !confirm && (!channel || ticket?.previewOnly || preview.conflicts.length || preview.summary.skipped ||
      preview.summary.partial || preview.summary.parallelActions || preview.skippedFiles);
  if (confirm && (expectedSavedAt !== ticket.expectedSavedAt || backupHash !== ticket.backupHash)) throw stale();
  const { added, reuse } = plan, dir = store.dir;
  const job = { dir, fd, positions, added, reuse };
  const publish = (install, verify = checkArchive) => finish(() => {
    if (current().savedAt !== expectedSavedAt) throw stale();
    if (previewOnly) {
      if (reuse.length) store.withCurrentBoard(checkArchive);
      return { ...preview, pending: !!channel };
    }
    return persist(install, verify);
  });
  const large = !previewOnly && added.reduce((n, row) => n + row.size, 0) >= WORKER_THRESHOLD;
  if (large && !archiveStamp(dir))
    return stageFirstArchive(dir, scratch => background("prepareCopies", { ...job, scratch }), publish);
  const apply = () => large ? stageArchiveAppend({
    dir, rows: added, read: row => read(fd, positions.get(row.archiveId), row.size),
    check: checkArchive, publish,
    // Keep the original lease through compensation. The exact deletes are
    // idempotent, including if a worker exits after COMMIT but before reply.
    compensate: undo => background("undoArchiveRows", { ...undo, waitForReaders: true }).catch(() => undoArchiveRows(undo)),
  }) : publish();
  if (reuse.reduce((n, row) => n + row.size, 0) >= WORKER_THRESHOLD)
    return background("prepareCopies", job).then(apply);
  prepareCopies(job);
  return apply();

  function checkArchive() {
    const revision = withArchiveReader(store.dir, rows => hash(JSON.stringify(rows)));
    if (revision !== plan.revision) throw stale();
  }
  function persist(install, verify) {
    if (confirm && exchange) exchange.reviewed(plan.added.length, preview.skippedFiles);
    if (exchange && !plan.added.length && !preview.summary.added && !preview.summary.updated) {
      // Local-only choices still need replay protection and a review receipt,
      // but do not change the board or consume an undo slot on either stream.
      store.withCurrentBoard(() => {
        checkArchive();
        exchange.publish(true);
      });
      return { ...preview, unchanged: true };
    }
    if (!sync && portable && !plan.added.length && ["tasks", "projects", "ideas"].every(key => state[key].length === next[key].length))
      return { ...preview, unchanged: true };
    commit(next, portable, hold => {
      // This callback runs inside writeChecked's exclusive board lease.
      verify();
      const undoFiles = install ? install(() => copyRows(dir, job), hold) : copyRows(dir, job);
      let undoLedger;
      try { undoLedger = exchange?.publish(); }
      catch (error) { undoFiles?.(); throw error; }
      return () => { try { undoLedger?.(); } finally { undoFiles?.(); } };
    }, channel && !confirm ? "sync" : portable ? "merge" : "restore");
    return preview;
  }
}
