// A revision records the owner's description and verdict. No file access,
// inferred version number, agent decision or task-level acceptance is involved.
import { randomUUID } from "node:crypto";
import { badRequest, conflict } from "./http.mjs";
import { t } from "./i18n.mjs";

export const DELIVERY_LIMIT = 64; // per task, across all series
const text = (s, limit) => typeof s === "string" && s.length <= limit && s === s.trim() &&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s);
const record = v => v && typeof v === "object" && !Array.isArray(v);
const stamp = value => typeof value === "string" && value.length === 24 &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const keys = (obj, allowed) => Object.keys(obj).every(key => allowed.includes(key));

// Use the same source and location tuple as artifactCatalog. A bare
// basename must never borrow a host file's verdict or preview capability.
export function deliveryEvidence(task) {
  const inventory = new Map();
  const canonical = (source, id) => JSON.stringify([source, id]);
  const absolute = path => /^(?:\/|[a-z]:[/\\]|\\\\)/i.test(path);
  for (const ref of task.reportedFiles || []) {
    if (typeof ref === "string" && ref.trim()) inventory.set(canonical("reported", ref), { name: ref, tool: null, observed: "" });
  }
  for (const item of task.artifacts || []) {
    if (!item) continue;
    const path = absolute(item.absPath) ? item.absPath : item.path || item.absPath || item.name;
    if (!path) continue;
    const session = item.sessionId || null;
    const key = canonical("host", [absolute(path) ? null : session, path]);
    const preferred = item.kind === "deliverable", time = Number(item.time) || 0;
    const previous = inventory.get(key);
    if (previous && (preferred !== previous.preferred ? !preferred : previous.time >= time)) continue;
    const seq = Number(item.seq);
    inventory.set(key, { name: item.path || item.name || path, tool: "dsh", preferred, time, missing: item.missing === true,
      observed: JSON.stringify([session, Number.isFinite(seq) && seq > 0 ? Math.floor(seq) : 0, time]) });
  }
  for (const file of task.localFiles || []) {
    const key = canonical("snapshot", [file.tool, file.id]);
    const time = typeof file.modified === "string" ? Date.parse(file.modified) || 0 : Number(file.modified) || 0;
    if (inventory.get(key)?.time >= time) continue;
    inventory.set(key, { name: file.name, tool: file.tool, time, observed: JSON.stringify(file.modified || null) });
  }
  for (const [key, item] of inventory) if (item.missing) inventory.delete(key);
  return inventory;
}

// Shared with the browser. A retired reference is history. A new revision
// supersedes older verdicts, even when the whole task was already accepted.
export function deliveryActions(task, includeAccepted = false) {
  if (!task?.deliverySeries?.length) return [];
  const inventory = deliveryEvidence(task);
  const rows = [];
  for (const series of task.deliverySeries) {
    const latest = series.versions?.at(-1);
    if (!latest || !series.key) continue;
    const source = inventory.get(series.key);
    if (!source) continue;
    const state = latest.observed !== source.observed ? "changed" : latest.decision || "pending";
    if (state === "accepted" && !includeAccepted) continue;
    rows.push({ key: series.key, state, tool: source.tool, name: source.name, number: series.versions.length, versionId: latest.id,
      ...(state === "revise" && latest.reviewNote ? { reviewNote: latest.reviewNote } : {}) });
  }
  const priority = { revise: 0, changed: 1, pending: 2, accepted: 3 };
  return rows.sort((a, b) => priority[a.state] - priority[b.state]);
}

export function assertDeliveryAcceptance(task, payload) {
  const pending = deliveryActions(task);
  const ids = payload.keepDeliveryVersionIds;
  if (!pending.length && ids === undefined) return;
  // A blanket flag must not cover a different version published since review.
  if (!pending.length || !Array.isArray(ids) || !task.updatedAt || payload.expectedUpdatedAt !== task.updatedAt ||
      (payload.expectedCreatedAt ?? null) !== (task.createdAt ?? null) || ids.length !== pending.length ||
      pending.some((row, index) => row.versionId !== ids[index])) {
    throw conflict(t("还有交付版本待核对，或版本已变化。请打开任务详情逐项确认。"));
  }
}

function validSource(group, standalone) {
  if (!text(group.key, 4608) || !text(group.name, 512) || !group.name) return false;
  let tuple;
  try { tuple = JSON.parse(group.key); } catch { return false; }
  if (!Array.isArray(tuple) || tuple.length !== 2 || JSON.stringify(tuple) !== group.key) return false;
  const [source, id] = tuple;
  if (source === "reported") return id === group.name;
  return !standalone && (source === "snapshot" || source === "host") && Array.isArray(id) &&
    id.length === 2 && (id[0] === null || typeof id[0] === "string") && typeof id[1] === "string";
}

export function validDeliverySeries(series, standalone = false) {
  if (!Array.isArray(series) || series.length > DELIVERY_LIMIT) return false;
  const groups = new Set(), ids = new Set();
  for (const row of series) {
    if (!record(row) || !keys(row, ["key", "name", "versions"]) || !validSource(row, standalone) ||
        groups.has(row.key) || !Array.isArray(row.versions) || !row.versions.length ||
        ids.size + row.versions.length > DELIVERY_LIMIT) return false;
    groups.add(row.key);
    let previous = "";
    for (const v of row.versions) {
      if (!record(v) || !keys(v, ["id", "at", "note", "observed", "decision", "reviewedAt", "reviewNote"]) ||
          !text(v.id, 36) || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(v.id) || ids.has(v.id) ||
          !stamp(v.at) || v.at < previous || !text(v.note, 280) || !v.note ||
          !text(v.observed, 1024) || (standalone && v.observed)) return false;
      ids.add(v.id);
      previous = v.at;
      if (Object.hasOwn(v, "decision")) {
        if (!["accepted", "revise"].includes(v.decision) || !stamp(v.reviewedAt) || v.reviewedAt < v.at ||
            !text(v.reviewNote, 280) || (v.decision === "revise" && !v.reviewNote)) return false;
      } else if (Object.hasOwn(v, "reviewedAt") || Object.hasOwn(v, "reviewNote")) return false;
    }
  }
  return true;
}

// Imports can retain a retired reference as history. It never becomes a
// usable path. Every new write instead resolves the current task's inventory.
export function applyDelivery(task, payload, standalone = false) {
  const { key, action, versionId } = payload;
  const note = typeof payload.note === "string" ? payload.note.trim() : null;
  if (task.archived) throw conflict(t("请先恢复归档任务再登记或验收版本。"));
  if (!["register", "accepted", "revise"].includes(action) || !text(note, 280) ||
      (!note && action !== "accepted") || !text(key, 4608)) throw badRequest("invalid-delivery");
  const current = deliveryEvidence(task).get(key);
  if (!current) throw conflict(t("来源已变化，请重新查看交付文件。"));
  const series = task.deliverySeries || [];
  const group = series.find(row => row.key === key);
  const versions = group?.versions || [], last = versions.at(-1);
  if ((last?.id || null) !== versionId) throw conflict(t("版本已变化，请重新查看交付文件。"));
  const now = new Date(Math.max(Date.now(), (Date.parse(last?.at) || 0) + 1)).toISOString();
  let next;
  if (action === "register") {
    if (series.reduce((sum, entry) => sum + entry.versions.length, 0) >= DELIVERY_LIMIT) {
      throw conflict(t("每项任务最多登记 {0} 个交付版本。", [DELIVERY_LIMIT]));
    }
    const version = { id: randomUUID(), at: now, note, observed: current.observed };
    next = [...versions, version];
  } else {
    if (!last || last.decision) throw conflict(t("此版本已处理或已被替代。"));
    if (last.observed !== current.observed) throw conflict(t("来源已有变化，请登记新版本。"));
    next = [...versions.slice(0, -1), { ...last, decision: action, reviewedAt: now, reviewNote: note }];
  }
  const changed = { key, name: current.name.trim().slice(0, 512).trim(), versions: next };
  const result = group ? series.map(item => item === group ? changed : item) : [...series, changed];
  if (!validDeliverySeries(result, standalone)) throw badRequest("invalid-delivery");
  task.deliverySeries = result;
}

export function mergedDeliveries(a, b) {
  if (!b?.length) return a;
  const result = structuredClone(a || []);
  for (const row of b) {
    const old = result.find(item => item.key === row.key);
    if (!old) result.push(structuredClone(row));
    else old.versions = [...old.versions, ...structuredClone(row.versions)].sort((x, y) => x.at.localeCompare(y.at));
  }
  if (!validDeliverySeries(result)) throw conflict(t("无法完整保留交付版本，请分别管理这两项任务。"));
  return result;
}
