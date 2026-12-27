// Native DSH analysis may split an implicit primary over several automatic
// cards. Supporting, manual and explicitly bound sessions have one owner.
// Older native cards without primarySessionId used their first listed source.
const rows = task => Array.isArray(task?.sessions) ? task.sessions : [];
const isId = id => typeof id === "string" && id.length > 0;
export function implicitNativePrimary(task) {
  if (task?.origin !== "auto" && task?.origin !== "auto+edited") return null;
  const entries = rows(task), id = task.primarySessionId || entries[0]?.id;
  if (!isId(id)) return null;
  let present = false;
  for (const entry of entries) if (entry?.id === id) {
    if (entry.linkedByUser) return null;
    present = true;
  }
  return present ? id : null;
}
export function ownsNativeSession(task, id) {
  return task?.primarySessionId === id || rows(task).some(entry => entry?.id === id);
}
function nativeIds(task) {
  const ids = new Set();
  if (isId(task.primarySessionId)) ids.add(task.primarySessionId);
  for (const row of rows(task)) if (isId(row?.id)) ids.add(row.id);
  return ids;
}
// One pass over all claims for import. For a mutation, only overlaps with
// the changed card matter; unrelated older records stay editable.
export function nativeOwnershipConflict(tasks, changed, removed) {
  const owners = new Map();
  function visit(task, compareOnly) {
    const shareable = implicitNativePrimary(task);
    for (const id of nativeIds(task)) {
      if (owners.has(id)) {
        if (!owners.get(id) || shareable !== id) return true;
      } else if (!compareOnly) owners.set(id, shareable === id);
    }
    return false;
  }
  if (changed) visit(changed, false);
  return tasks.some(task => task !== removed && (!changed || task.id !== changed.id) && visit(task, Boolean(changed)));
}
