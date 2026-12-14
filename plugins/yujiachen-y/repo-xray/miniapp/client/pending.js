/**
 * The queue of repositories whose removal is waiting out its undo window.
 *
 * The page can be reloaded at any time - the language switch reloads it, and
 * the Host may reload it on its own - so the queue is kept in sessionStorage
 * as well. Without it, a reload would drop the timer and the queued DELETE,
 * and the repository would come back with its cached clone still in place.
 */

/** Where the queue is kept, for the length of the browser session. */
export const PENDING_KEY = 'rr-pending-removals';

/** How long a queued removal can still be undone. */
export const UNDO_MS = 8000;

/** The queue as it is written to storage: a list of { id, until }. */
export function encodePending(queue) {
  return JSON.stringify([...queue].map(([id, entry]) => ({ id, until: entry.until })));
}

/** The queue as it is read back from storage; anything unreadable is dropped. */
export function decodePending(raw) {
  let list;
  try {
    list = JSON.parse(raw || '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  return list
    .filter((item) => item && typeof item.id === 'string' && item.id)
    .map((item) => ({ id: item.id, until: Number(item.until) || 0 }));
}

/** How much of the undo window is left, in milliseconds. */
export function pendingLeft(until, now = Date.now()) {
  return Math.max(0, until - now);
}
