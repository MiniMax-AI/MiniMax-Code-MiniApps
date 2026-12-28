// Pure page-state helpers for history filtering, paging, the retention setting and the scan time
// label. They hold no DOM and no browser globals, so the request parameters and page bounds are
// covered by Node tests.

export const retentionOptions = Object.freeze([10, 30, 100]);
export const DEFAULT_RETENTION = 30;
// How long the undo button stays on screen. The server keeps a deleted report longer than this.
export const UNDO_VISIBLE_MS = 10_000;

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/u;

/** @param {unknown} value */
export function normalizeRetention(value) {
  const limit = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return retentionOptions.includes(limit) ? limit : DEFAULT_RETENTION;
}

// The first or last instant of a calendar day in the machine's time zone, or NaN when the text is
// not a real day. A rolled-over date such as 2026-02-30 is refused the way the server refuses it.
function dayBoundary(value, endOfDay) {
  const match = DAY.exec(value);
  if (match === null) return Number.NaN;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = endOfDay ? new Date(year, month - 1, day, 23, 59, 59, 999) : new Date(year, month - 1, day, 0, 0, 0, 0);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return Number.NaN;
  return date.getTime();
}

/**
 * @param {{ inputPath?: string, canonicalUrl?: string, root?: string, kind?: string, scannedAt?: string, favorite?: boolean }[]} entries
 * @param {{ q?: string, source?: string, favorite?: boolean, from?: string, to?: string }} [options]
 */
export function filterHistory(entries, { q = '', source = 'all', favorite = false, from = '', to = '' } = {}) {
  const query = q.trim().toLocaleLowerCase();
  const fromMs = from === '' ? undefined : dayBoundary(from, false);
  const toMs = to === '' ? undefined : dayBoundary(to, true);
  // The server answers a bad range with an error and no list, so nothing matches here either.
  if (Number.isNaN(fromMs) || Number.isNaN(toMs) || (fromMs !== undefined && toMs !== undefined && fromMs > toMs)) return [];
  return entries.filter((entry) => {
    if (source !== 'all' && entry.kind !== source) return false;
    if (favorite && entry.favorite !== true) return false;
    if (fromMs !== undefined || toMs !== undefined) {
      const at = Date.parse(entry.scannedAt);
      if (Number.isNaN(at)) return false;
      if (fromMs !== undefined && at < fromMs) return false;
      if (toMs !== undefined && at > toMs) return false;
    }
    if (query === '') return true;
    return [entry.inputPath, entry.canonicalUrl, entry.root]
      .filter((value) => typeof value === 'string')
      .some((value) => value.toLocaleLowerCase().includes(query));
  });
}

/**
 * @template T
 * @param {T[]} items
 * @param {number} [page]
 * @param {number} [pageSize]
 * @returns {{ entries: T[], total: number, page: number, pageSize: number, totalPages: number }}
 */
export function paginate(items, page = 1, pageSize = 10) {
  const size = Number.isInteger(pageSize) && pageSize > 0 ? pageSize : 10;
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / size));
  const current = Number.isInteger(page) && page > 0 ? Math.min(page, totalPages) : 1;
  const start = (current - 1) * size;
  return { entries: items.slice(start, start + size), total, page: current, pageSize: size, totalPages };
}

/**
 * A scan time in the machine's time zone: `MM-DD HH:mm`, with the year when it is not this year.
 *
 * @param {string} iso
 * @param {Date} [now]
 * @returns {string}
 */
export function formatScanTime(iso, now = new Date()) {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  const pad = (value) => String(value).padStart(2, '0');
  const date = `${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
  const time = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  return at.getFullYear() === now.getFullYear() ? `${date} ${time}` : `${at.getFullYear()}-${date} ${time}`;
}
