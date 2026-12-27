// The host and browser use this same predicate. A manually completed task
// has no approval receipt unless the owner actually used Accept.
export function currentAcceptanceReceipt(task) {
  if (task?.status !== "done" || task.completionBasis !== "user" || task.needsAcceptanceReview === true) return null;
  const stamp = v => typeof v === "string" && /^\d{4}-\d\d-\d\dT/.test(v) && Number.isFinite(Date.parse(v)) ? v : null;
  const saved = stamp(task.acceptedAt);
  const latest = Array.isArray(task.history) && task.history.findLast(entry => entry?.kind === "status");
  if (latest) {
    // A later manual Done supersedes an old acceptance even on mixed-version data.
    if (latest.by !== "user" || latest.to !== "done" || !(latest.action === "accept" ||
        (!latest.action && ["确认验收", "Accept"].includes(latest.note)))) return null;
    return { at: stamp(latest.at) || saved };
  }
  return saved ? { at: saved } : null;
}
