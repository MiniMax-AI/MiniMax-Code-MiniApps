// Injected unchanged in both client bundles. Count an accepted task once,
// independently of activity, moves to Done or a particular file version.
export function briefEvents(task, receipt, links, tools) {
  const events = [];
  function add(value, kind = "", status) {
    const at = typeof value === "string" ? Date.parse(value) : value;
    if (typeof at === "number" && at > 0 && at <= 8640000000000000) events.push({ at, kind, status });
  }
  if (receipt) add(receipt.at, "accepted");
  for (const series of task.deliverySeries || []) for (const version of series.versions || []) {
    add(version.at, "registered");
    if (version.decision === "accepted") add(version.reviewedAt, "passed");
    if (version.decision === "revise") add(version.reviewedAt, "revise");
  }
  const states = ["backlog", "in_progress", "blocked", "done"];
  const history = task.history || [];
  const last = history.findLast(entry => entry?.kind === "status");
  for (const entry of history) {
    // Imported histories can end at a different state. Do not turn that
    // stale transition, or an unknown source status, into a reported move.
    if (entry?.kind === "status" && entry.from !== entry.to && states.includes(entry.from) &&
        states.includes(entry.to) && (entry !== last || entry.to === task.status)) {
      add(entry.at, "moved", entry.to);
    } else if (entry?.by === "user") add(entry.at, entry.kind === "edit" ? "edited" : "");
  }
  add(task.createdAt, "created");
  // lastActivityAt is the maximum across sources. Retain separate days
  // for separate tools without claiming a metadata refresh finished work.
  const includeHost = !tools?.length || tools.includes("dsh");
  const refs = task.externalRefs || [];
  if (includeHost) {
    if (!tools?.length || !refs.some(ref => !tools.includes(ref.tool) && ref.at === task.lastActivityAt))
      add(task.lastActivityAt);
    for (const link of links) add(link.stamp, "chat");
    for (const link of task.sessions || []) add(link.inboxStamp, "chat");
  }
  for (const ref of refs) if (!tools?.length || tools.includes(ref.tool)) add(ref.at, "source");
  return events;
}

// The same reduction runs on the visible board and in the scheduler. One
// record per task per day, regardless of how many versions changed. The
// caller projects only counters (and explicitly allowed labels) to disk.
export function briefProjects(records) {
  const groups = new Map();
  for (const row of records) {
    const id = row.task.projectId || null;
    let group = groups.get(id);
    if (!group) {
      group = { id, active: 0, accepted: 0, passed: 0, revise: 0, attention: 0,
        rank: Infinity, at: 0, rows: [] };
      groups.set(id, group);
    }
    if (row.at) group.active++;
    for (const metric of ["accepted", "passed", "revise"]) group[metric] += row[metric] || 0;
    if (row.rank != null) {
      group.attention++;
      group.rank = Math.min(group.rank, row.rank);
    }
    group.at = Math.max(group.at, row.at || 0);
    group.rows.push(row);
  }
  // A board with no project assignments already has the exact same totals.
  if (groups.size === 1 && groups.has(null)) return [];
  return [...groups.values()].sort((a, b) => a.rank - b.rank || b.attention - a.attention ||
    b.active - a.active || b.at - a.at);
}
