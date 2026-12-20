export function completionRecord(raw) {
  const { sessionId, turnId, title, text, updatedAtMs, viewed } = raw ?? {};
  if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 256 ||
      typeof turnId !== 'string' || !turnId || turnId.length > 256 ||
      !Number.isSafeInteger(updatedAtMs) || updatedAtMs < 0) return null;
  const rawText = typeof text === 'string' ? text : '';
  return { sessionId, turnId, title: typeof title === 'string' ? title.slice(0, 350) : '',
    text: viewed !== true ? rawText.slice(0, 6000) : '', updatedAtMs, viewed: viewed === true,
    // Whether `text` is only the start of the reply, and the Host time last seen before this turn:
    // a Host read is this turn's only when it is newer, and only then may it extend a cut text.
    truncated: viewed !== true && (raw.truncated === true || rawText.length > 6000),
    // `text` is exactly the start of the Host's last reply (the whole of it unless truncated).
    exactPrefix: viewed !== true && raw.exactPrefix === true,
    afterHostUpdatedAtMs: Number.isSafeInteger(raw.afterHostUpdatedAtMs) && raw.afterHostUpdatedAtMs >= 0 ? raw.afterHostUpdatedAtMs : null };
}

const completionRank = (row) => !row?.text ? 0 : row.exactPrefix ? (row.truncated ? 2 : 3) : 1;

// Authoritative start-anchored or complete replies outrank provisional multi-message or tail-clipped
// stream snapshots even when shorter or equal in 6000-char cap; viewed records never resurrect.
export function canUpgradeSameTurn(current, next) {
  if (!current || !next || current.turnId !== next.turnId || current.viewed || next.viewed) return false;
  const currentRank = completionRank(current), nextRank = completionRank(next);
  return nextRank > currentRank || (nextRank === currentRank && next.text.length > current.text.length);
}

const MAX_VIEWED_RECORDS = 64;

export function pruneViewedRecords(map, maxViewed = MAX_VIEWED_RECORDS) {
  const viewed = [];
  for (const [id, row] of map) {
    if (row.viewed) viewed.push([id, row.updatedAtMs]);
  }
  if (viewed.length <= maxViewed) return map;
  viewed.sort((a, b) => a[1] - b[1]);
  const excess = viewed.length - maxViewed;
  for (let i = 0; i < excess; i++) map.delete(viewed[i][0]);
  return map;
}

export function createCompletionInbox({ onChange } = {}) {
  const latest = new Map();
  const unread = () => [...latest.values()].filter((row) => !row.viewed);
  return {
    complete(row, { viewed = false, upgrade = false } = {}) {
      const record = completionRecord({ ...row, viewed });
      if (!record) return;
      const current = latest.get(record.sessionId);
      if (current && (current.turnId === record.turnId
        ? (!upgrade || !canUpgradeSameTurn(current, record))
        : current.updatedAtMs > record.updatedAtMs)) return;
      latest.set(record.sessionId, record);
      pruneViewedRecords(latest);
      onChange?.({ action: 'complete', row: record });
    },
    view(sessionId, turnId) {
      const row = latest.get(sessionId);
      if (!row || row.viewed || turnId && row.turnId !== turnId) return undefined;
      latest.set(sessionId, { ...row, text: '', truncated: false, exactPrefix: false, viewed: true });
      pruneViewedRecords(latest);
      onChange?.({ action: 'view', sessionId, turnId: row.turnId });
      return row;
    },
    restore(records) {
      for (const raw of records) {
        const row = completionRecord(raw);
        if (!row) continue;
        const current = latest.get(row.sessionId);
        if (!current || current.updatedAtMs < row.updatedAtMs ||
            (current.turnId === row.turnId && row.viewed && !current.viewed)) latest.set(row.sessionId, row);
      }
      pruneViewedRecords(latest);
    },
    get count() { return unread().length; },
    get retainedCount() { return latest.size; },
    turnOf: (sessionId) => (typeof sessionId === 'string' && sessionId ? latest.get(sessionId)?.turnId ?? null : null),
    get rows() { return unread().sort((a, b) => b.updatedAtMs - a.updatedAtMs); },
    clear() { latest.clear(); },
  };
}
