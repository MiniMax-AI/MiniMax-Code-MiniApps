import { t } from "./i18n.mjs";
import { badRequest, notFound } from "./http.mjs";

export const RELATION_TYPES = ["parent", "depends_on", "related"];
export const RELATION_LIMIT = 32;

export function normalizeRelations(value, taskId) {
  if (!Array.isArray(value)) return [];
  const result = [];
  for (const link of value) {
    if (!RELATION_TYPES.includes(link?.type) || typeof link.taskId !== "string" || !link.taskId ||
        link.taskId.length > 200 || link.taskId === taskId) continue;
    if (result.some((item) => item.type === link.type && (item.taskId === link.taskId || link.type === "parent"))) continue;
    result.push({ type: link.type, taskId: link.taskId });
    if (result.length === RELATION_LIMIT) break;
  }
  return result;
}

export function editRelation(tasks, task, { type, taskId, remove }, taskIndex) {
  if (!RELATION_TYPES.includes(type) || typeof taskId !== "string" || taskId === task.id) throw badRequest(t("无效的任务关系"));
  const links = normalizeRelations(task.relations, task.id);
  const existing = links.some((link) => link.type === type && link.taskId === taskId);
  if (remove !== undefined && typeof remove !== "boolean") throw badRequest(t("无效的任务关系"));
  if ((remove && !existing) || (!remove && existing)) return task.relations;
  const remaining = links.filter((link) => !(link.type === type && (link.taskId === taskId || (!remove && type === "parent"))));
  if (remove) return remaining;
  const index = taskIndex ?? new Map(tasks.map((item) => [item.id, item]));
  if (!index.has(taskId)) throw notFound(t("关联任务不存在"));
  if (remaining.length >= RELATION_LIMIT) throw badRequest(t("任务关系数量已达上限"));
  if (type !== "related") {
    const pending = [taskId];
    const seen = new Set();
    while (pending.length) {
      const id = pending.pop();
      if (id === task.id) throw badRequest(t("该关系会形成循环"));
      if (seen.has(id)) continue;
      seen.add(id);
      for (const link of index.get(id)?.relations || []) {
        if (link.type === type) pending.push(link.taskId);
      }
    }
  }
  return [...remaining, { type, taskId }];
}

/**
 * Find detached links an explicit relationship edit supersedes. An actual
 * reparent edits a single slot, even if the new parent is later cleared.
 * An explicit remove can also cancel one still-detached edge by its exact ID.
 * Only the recovery snapshot is marked; unrelated edits never invalidate it.
 */
export function detachedLinksForEdit(recovery, sourceId, { type, taskId, remove }, changed) {
  const replacesParent = type === "parent" && changed;
  if (!replacesParent && !remove) return [];
  const superseded = [];
  for (const entry of recovery) {
    if (!Array.isArray(entry.removedRelations) || (!replacesParent && entry.task.id !== taskId)) continue;
    for (const group of entry.removedRelations) {
      if (group?.taskId !== sourceId || !Array.isArray(group.links)) continue;
      for (const link of group.links) {
        if (link?.type === type && link.taskId === entry.task.id && !link.superseded) superseded.push(link);
      }
    }
  }
  return superseded;
}

// A batch can be restored a card at a time, including after a restart. Keep a
// not-yet-applicable edge on its still-deleted endpoint, in the same shapes as
// task.delete. In particular, a live child's pending parent stays inspectable
// by detachedLinksForEdit, so changing or explicitly clearing it still wins.
function holdBatchLink(peer, sourceId, link) {
  if (!peer) return false;
  const edge = { type: link.type, taskId: link.taskId };
  if (sourceId === peer.task.id) {
    const links = Array.isArray(peer.task.relations) ? peer.task.relations : [];
    if (links.some(row => row.type === edge.type && row.taskId === edge.taskId)) return true;
    if (links.length >= RELATION_LIMIT || (edge.type === "parent" && links.some(row => row.type === "parent"))) return false;
    peer.task.relations = [...links, edge];
  } else {
    if (edge.taskId !== peer.task.id) return false;
    const groups = Array.isArray(peer.removedRelations) ? peer.removedRelations : [];
    let group = groups.find(row => row?.taskId === sourceId && Array.isArray(row.links));
    const existing = group?.links.find(row => row?.type === edge.type && row.taskId === edge.taskId);
    if (existing) return !existing.superseded;
    if (!group) {
      group = { taskId: sourceId, links: [] };
      peer.removedRelations = [...groups, group];
    }
    group.links.push(edge);
  }
  return true;
}

function markWaitingBatchPeers(peers, restoredId) {
  let count = 0;
  for (const peer of peers.values()) {
    if (!peer) continue;
    // Edges can already be on this peer's receipt, depending on delete order.
    const outgoing = new Set((peer.task.relations || []).filter(link => link?.taskId === restoredId &&
      !link.superseded && RELATION_TYPES.includes(link.type)).map(link => link.type));
    const incoming = new Set();
    for (const group of Array.isArray(peer.removedRelations) ? peer.removedRelations : []) {
      if (group?.taskId !== restoredId || !Array.isArray(group.links)) continue;
      for (const link of group.links) if (link?.taskId === peer.task.id && !link.superseded &&
        RELATION_TYPES.includes(link.type)) incoming.add(link.type);
    }
    if (!outgoing.size && !incoming.size) continue;
    const pending = Array.isArray(peer.pendingBatchPeers) ? peer.pendingBatchPeers : [];
    if (!pending.includes(restoredId)) peer.pendingBatchPeers = [...pending, restoredId];
    count += outgoing.size + incoming.size;
  }
  return count;
}

// Re-deleting a restored endpoint ends that lifecycle. Do not bring its old
// connections back if it is independently restored before the old batch peer.
export function retirePendingBatchPeer(recovery, id) {
  for (const peer of recovery) {
    if (peer.kind !== "delete" || !peer.batchId || !Array.isArray(peer.pendingBatchPeers) ||
        !peer.pendingBatchPeers.includes(id)) continue;
    peer.pendingBatchPeers = peer.pendingBatchPeers.filter(item => item !== id);
    if (!peer.pendingBatchPeers.length) delete peer.pendingBatchPeers;
    if (Array.isArray(peer.task.relations)) peer.task.relations = peer.task.relations.filter(link => link?.taskId !== id);
    if (Array.isArray(peer.removedRelations)) peer.removedRelations = peer.removedRelations.filter(group => group?.taskId !== id);
  }
}

/** Rebuild both directions against today's graph; never place dangling edges on a live card. */
export function recoverTaskRelations(tasks, entry, recovery, touchTask) {
  const { task, removedRelations } = entry;
  const outgoing = Array.isArray(task.relations) ? task.relations : [];
  const incoming = Array.isArray(removedRelations) ? removedRelations : [];
  const peers = new Map();
  // batchId is a UUID assigned by task.batch and checked by the store on load.
  if (entry.kind === "delete" && entry.batchId) {
    for (const peer of recovery) {
      if (peer === entry || peer.kind !== "delete" || peer.batchId !== entry.batchId || peer.task.id === task.id) continue;
      peers.set(peer.task.id, peers.has(peer.task.id) ? null : peer); // ambiguous receipt: never hand off
    }
  }
  task.relations = [];
  if (!outgoing.length && !incoming.length) return { skipped: 0, deferred: markWaitingBatchPeers(peers, task.id) };
  const index = new Map(tasks.map((item) => [item.id, item]));
  const touched = new Set();
  let skipped = 0;

  function attach(sourceId, link) {
    const source = index.get(sourceId);
    if (!RELATION_TYPES.includes(link?.type) || typeof link.taskId !== "string" ||
        !link.taskId || link.taskId.length > 200 || link.taskId === sourceId || link.superseded ||
        (link.type === "parent" && source?.relations?.some((row) => row.type === "parent" && row.taskId !== link.taskId))) {
      skipped++;
      return;
    }
    if (!source || !index.has(link.taskId)) {
      if (!holdBatchLink(peers.get(source ? link.taskId : sourceId), sourceId, link)) skipped++;
      return;
    }
    try {
      const next = editRelation(tasks, source, { type: link.type, taskId: link.taskId }, index);
      if (next !== source.relations) {
        source.relations = next;
        if (source !== task) touched.add(source);
      }
    } catch (error) {
      // Only ordinary graph rejections (missing target, cycle, self-link,
      // relation limit) are partial successes. Unexpected errors roll back.
      if (!["invalid-input", "not-found"].includes(error.code)) throw error;
      skipped++;
    }
  }

  for (const link of outgoing) attach(task.id, link);
  for (const group of incoming) {
    if (!Array.isArray(group?.links)) continue;
    for (const link of group.links) {
      if (link?.taskId === task.id) attach(group.taskId, link);
      else skipped++; // Malformed reverse snapshot: never create an unrelated edge.
    }
  }
  for (const source of touched) touchTask(source);
  return { skipped, deferred: markWaitingBatchPeers(peers, task.id) };
}

// Kahn's algorithm visits a typed graph once, regardless of how many cards
// share a dependency chain. Isolated cards and unrestricted "related" edges
// do not need degree entries. Never mix parent and dependency paths.
function hasRelationCycle(index, type) {
  const indegree = new Map();
  for (const [id, links] of index) {
    for (const link of links) {
      if (link.type !== type) continue;
      if (!indegree.has(id)) indegree.set(id, 0);
      indegree.set(link.taskId, (indegree.get(link.taskId) ?? 0) + 1);
    }
  }
  const ready = [];
  for (const [id, count] of indegree) if (count === 0) ready.push(id);
  let visited = 0;
  while (ready.length) {
    const id = ready.pop();
    visited++;
    for (const link of index.get(id)) {
      if (link.type !== type) continue;
      const count = indegree.get(link.taskId) - 1;
      indegree.set(link.taskId, count);
      if (count === 0) ready.push(link.taskId);
    }
  }
  return visited !== indegree.size;
}

export function validateRelationGraph(tasks) {
  const taskIds = new Set(tasks.map((task) => task.id));
  const index = new Map();
  for (const task of tasks) {
    if (task.relations !== undefined && !Array.isArray(task.relations)) {
      return { ok: false, error: t("无效的任务关系") };
    }
    const rawLinks = Array.isArray(task.relations) ? task.relations : [];
    for (const link of rawLinks) {
      if (!RELATION_TYPES.includes(link?.type) || typeof link.taskId !== "string" || !link.taskId ||
          link.taskId.length > 200 || link.taskId === task.id || !taskIds.has(link.taskId)) {
        return { ok: false, error: t("无效的任务关系") };
      }
    }
    index.set(task.id, normalizeRelations(rawLinks, task.id));
  }
  if (hasRelationCycle(index, "parent") || hasRelationCycle(index, "depends_on")) {
    return { ok: false, error: t("该关系会形成循环") };
  }
  return { ok: true };
}

export function issueKey(issue) {
  return String(issue?.text || "").trim().replace(/\s+/g, " ");
}
