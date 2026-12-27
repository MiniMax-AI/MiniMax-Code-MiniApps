// Native DSH ignore/delete decisions belong to the owner, not a rotating log.
// Keep the on-disk/backup arrays backward-compatible and stable in insertion order.
export function normalizeSessionExclusions(list) {
  return [...new Set((Array.isArray(list) ? list : []).filter(id => typeof id === "string" && id.length > 0))];
}

// Additions use remember(); lifting a decision replaces the array. Transactions
// clone the arrays, so failed saves and backup restores never reuse a stale index.
export function createSessionExclusionIndex() {
  const indexed = new WeakMap();
  function entries(list) {
    let ids = indexed.get(list);
    if (!ids) { ids = new Set(list); indexed.set(list, ids); }
    return ids;
  }
  function remember(list, additions) {
    if (!additions.length) return;
    const ids = entries(list);
    for (const id of additions) {
      if (ids.has(id)) continue;
      ids.add(id);
      list.push(id);
    }
  }
  return { entries, remember };
}

// Newest exclusions first. The unfiltered path only materializes the requested
// page. A text search counts all matches but retains at most two 50-row windows.
export function pageSessionExclusions(ids, titleFor, query = "", requested = 1) {
  const size = 50;
  const term = String(query || "").slice(0, 200).trim().toLowerCase();
  const n = Number(requested), wanted = Number.isSafeInteger(n) && n > 0 ? n : 1;
  const display = id => { const title = titleFor(id); return typeof title === "string" && title ? title : id; };
  const row = id => ({ id, title: display(id) });
  if (!term) {
    const total = ids.length, page = Math.min(wanted, Math.max(1, Math.ceil(total / size)));
    const end = total - (page - 1) * size;
    return { page, pageSize: size, total, sessions: ids.slice(Math.max(0, end - size), end).reverse().map(row) };
  }
  let total = 0, last = [];
  const requestedRows = [];
  for (let i = ids.length - 1; i >= 0; i--) {
    const id = ids[i], title = display(id);
    if (!id.toLowerCase().includes(term) && !title.toLowerCase().includes(term)) continue;
    if (total % size === 0) last = [];
    const item = { id, title };
    if (Math.floor(total / size) + 1 === wanted) requestedRows.push(item);
    last.push(item);
    total++;
  }
  const page = Math.min(wanted, Math.max(1, Math.ceil(total / size)));
  return { page, pageSize: size, total, sessions: page === wanted ? requestedRows : last };
}
