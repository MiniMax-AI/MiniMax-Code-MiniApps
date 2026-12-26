// A single outbound stream per installation. Deltas carry an exact parent.
// Missing a file (including a cancelled download) requires a fresh full send.
// Inbound cursors advance only on confirmed imports, under the board lease.
import fs from "node:fs";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { badRequest, conflict } from "./http.mjs";
import { t } from "./i18n.mjs";
import { readSidecar, writeSidecar, unavailable } from "./private-sidecar.mjs";
import { changedSince, changeAuthors, planSync } from "./sync-plan.mjs";
import { taskId } from "./portable-state.mjs";
import { standaloneExport } from "./backup-file.mjs";

const file = (dir, channel) => join(dir, channel ? "paired-ledger.json" : "sync-ledger.json");
const limit = 64 * 1024 ** 2;
const uuid = id => typeof id === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id);
// Only the two participants need to associate a receipt with an origin.
const tag = (a, b) => createHash("sha256").update(a + b).digest("base64url");
const gap = () => conflict(t("缺少上一个同步包。请依次导入，或让来源端重新导出全量同步包。"));
const repeat = () => conflict(t("该同步包已导入或版本过旧，请使用更新的包。"));
const stale = () => Object.assign(new Error(t("同步记录已变化，请重新预览。")), { code: "revision-conflict" });

function ledger(dir, state, channel) {
  const data = readSidecar(file(dir, channel), limit);
  const epoch = channel ? state.pairEpoch : state.syncEpoch;
  if (!data || (channel && data.channel !== channel)) return { id: randomUUID(), sequence: 0, revision: "initial", peers: {}, epoch, channel };
  if (channel && data.epoch !== epoch) throw Object.assign(new Error("board-restored"), { code: "pair-reset" });
  if (!uuid(data.id) || !uuid(data.revision) || !Number.isSafeInteger(data.sequence) ||
      !data.peers || typeof data.peers !== "object" || Array.isArray(data.peers)) throw unavailable();
  if (data.epoch !== epoch) {
    // After rollback, retain replay fences but never rely on an older base.
    data.out = null;
    // Saving a new outgoing packet must not reattach the prior board's
    // confirmation to this epoch, even when a task has the same identity.
    delete data.lastReview;
    data.epoch = state.syncEpoch;
    for (const p of Object.values(data.peers)) { delete p.baseline; delete p.packet; }
  }
  return data;
}

function save(dir, data, channel) {
  data.revision = randomUUID();
  writeSidecar(file(dir, channel), data, limit);
}

export function outgoing(dir, state, files, reset, channel) {
  const data = ledger(dir, state, channel);
  const revision = data.revision;
  const out = reset ? null : data.out;
  const include = files.filter(row => out?.files[row.binding] !== row.sha256);
  // A received edit may later be reverted to an already exported value.
  // Resend the affected row once without changing the last sent snapshot.
  const baseline = out && { version: 1, rows: { ...out.baseline.rows } };
  for (const key of out?.touched || []) delete baseline.rows[key];
  const delta = changedSince({ state, baseline, includeBindings: include.map(row => row.binding) });
  const sync = { id: data.id, sequence: ++data.sequence, packet: randomUUID(), parent: out?.packet || null,
    authors: changeAuthors(state, delta.state),
    receipts: Object.entries(data.peers).filter(([, peer]) => peer.packet)
      .map(([id, peer]) => ({ tag: tag(data.id, id), packet: peer.packet })) };
  // Preserve tombstones across full resends, including when a received
  // edit was removed before this installation could send its next packet.
  for (const key of Object.keys(data.out?.baseline.rows || {})) {
    if (!Object.hasOwn(delta.nextBaseline.rows, key)) delta.nextBaseline.rows[key] = {};
  }
  data.out = { packet: sync.packet, baseline: delta.nextBaseline,
    files: Object.fromEntries(files.filter(r => delta.bindings.has(r.binding) || out?.files[r.binding] === r.sha256)
      .map(r => [r.binding, r.sha256])) };
  return { backup: standaloneExport(delta.state), bindings: delta.bindings, summary: delta.summary,
    sync, include, changed: delta.changed, publish() {
      // A large packet can be assembled after releasing the board lease.
      // Never overwrite a receipt or a concurrent sender's newer cursor.
      if ((readSidecar(file(dir, channel), limit)?.revision || "initial") !== revision) throw stale();
      save(dir, data, channel);
    } };
}

export function incomingSync(dir, state, incoming, sync, choices, confirm, channel) {
  if (!uuid(sync?.id) || !uuid(sync.packet) || !(sync.parent === null || uuid(sync.parent)) ||
      !Number.isSafeInteger(sync.sequence) || sync.sequence < 1 ||
      !Array.isArray(sync.receipts) || sync.receipts.length > 32 || !sync.receipts.every(r =>
        uuid(r?.packet) && typeof r.tag === "string" && /^[\w-]{43}$/.test(r.tag))) throw gap();
  const data = ledger(dir, state, channel);
  if (sync.id === data.id) throw conflict(t("这是本机导出的同步包，请在另一端导入。"));
  const prior = data.peers[sync.id];
  if (prior && sync.sequence <= prior.sequence) throw repeat();
  if (sync.parent && (prior?.packet !== sync.parent || sync.sequence !== prior.sequence + 1)) throw gap();
  if (!prior && Object.keys(data.peers).length >= 32) throw conflict(t("同步来源已达 32 个上限。"));
  // A new receipt establishes the common snapshot for this turn. A repeated
  // receipt must never reset fields that have since arrived from this peer.
  const acknowledged = sync.receipts.find(r => r.tag === tag(sync.id, data.id))?.packet;
  const fresh = acknowledged && acknowledged !== prior?.ack;
  // Crossed packets can refer to an older send whose snapshot we no longer
  // have. Never silently compare those changes to an even older receive.
  const uncertain = !!(fresh && acknowledged !== data.out?.packet);
  // Keep evidence of previously received records that have since been
  // removed locally. Missing keys must never become new arrivals again.
  const base = fresh && data.out
    ? { version: 1, rows: { ...prior?.baseline?.rows, ...data.out.baseline.rows } }
    : prior?.baseline;
  const plan = planSync({ state, incoming, baseline: base, uncertain, choices: confirm ? choices : {}, authors: sync.authors });
  if (confirm && (Object.keys(choices).length !== plan.conflicts.length ||
      plan.conflicts.some(row => !["local", "incoming"].includes(choices[row.id]))))
    throw badRequest(t("请逐项解决同步冲突，再确认合并。"));
  const revision = data.revision;
  // If the host exits between publishing this sidecar and the board rename,
  // a mismatched epoch will force a new full snapshot on either stream.
  if (channel) plan.merged.pairEpoch = data.epoch = randomUUID();
  else plan.merged.syncEpoch = data.epoch = randomUUID();
  if (data.out) data.out.touched = [...new Set([...(data.out.touched || []), ...plan.touched])];
  data.peers[sync.id] = { sequence: sync.sequence, packet: sync.packet, ack: acknowledged, baseline: plan.nextBaseline };
  return { ...plan, revision, reviewed(addedFiles, skippedFiles) {
    if (!confirm) return;
    const kept = plan.conflicts.filter(row => choices[row.id] === "local");
    const retained = [...plan.retained, ...kept];
    // Persist counts and portable identities only. Never store preview text,
    // native identifiers, paths, file names, or a reusable confirmation ticket.
    const targets = new Map();
    for (const row of retained) {
      if (!row.taskId || !row.createdAt) continue;
      const id = taskId(row.taskId);
      if (!targets.has(id) || row.review) targets.set(id, { id, born: row.createdAt, review: !!row.review });
    }
    data.lastReview = { at: Date.now(), sequence: sync.sequence,
      adopted: plan.automatic.length + plan.conflicts.length - kept.length + addedFiles,
      retained: retained.length + skippedFiles, totalTasks: targets.size,
      tasks: [...targets.values()].sort((a, b) => Number(b.review) - Number(a.review)).slice(0, 100) };
  }, publish(unchanged = false) {
    if (unchanged) data.epoch = channel ? state.pairEpoch : state.syncEpoch;
    const before = readSidecar(file(dir, channel), limit);
    if ((channel && before?.channel !== channel ? "initial" : before?.revision || "initial") !== revision) throw stale();
    save(dir, data, channel);
    return () => before ? writeSidecar(file(dir, channel), before, limit) : fs.unlinkSync(file(dir, channel));
  } };
}

// Resolve labels against live records only. An old receipt must never open a
// replacement with the same ID or survive an unrelated full-board restore.
export function syncReceipts(dir, state) {
  let current;
  const result = [];
  for (const paired of [false, true]) {
    const data = readSidecar(file(dir, paired), limit);
    const row = data?.lastReview;
    if (!row || data.epoch !== (paired ? state.pairEpoch : state.syncEpoch)) continue;
    if (![row.at, row.sequence, row.adopted, row.retained, row.totalTasks].every(n => Number.isSafeInteger(n) && n >= 0) ||
        !Array.isArray(row.tasks) || row.tasks.length > 100) throw unavailable();
    current ??= new Map(state.tasks.map(task => [taskId(task.id), task]));
    const tasks = row.tasks.flatMap(ref => {
      const task = current.get(ref?.id);
      if (!task || task.createdAt !== ref.born) return [];
      return [{ taskId: task.id, createdAt: task.createdAt, title: task.title,
        review: ref.review === true && task.status !== "done" && !task.archived }];
    });
    result.push({ paired, at: row.at, sequence: row.sequence, adopted: row.adopted,
      retained: row.retained, totalTasks: row.totalTasks, tasks });
  }
  return result.sort((a, b) => b.at - a.at);
}

export function openPairedLedger(dir, state, channel) {
  save(dir, ledger(dir, state, channel), channel);
}

export function checkPairedLedger(dir, state, channel, lastSent) {
  const data = ledger(dir, state, channel);
  if (data.revision === "initial") throw Object.assign(new Error("missing-ledger"), { code: "pair-reset" });
  return (data.out?.packet || null) !== (lastSent || null);
}

export function pairedReceipt(dir, state, channel, packet) {
  const data = ledger(dir, state, channel);
  return Object.values(data.peers).some(peer => peer.packet === packet);
}
