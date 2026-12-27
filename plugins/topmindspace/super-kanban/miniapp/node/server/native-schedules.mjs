/**
 * Lazy, owner-only projection of DSH's optional schedule service. Never inspect its
 * storage or infer a run from a session title. A receipt acknowledges inbox delivery,
 * not completion. Do not copy prompts, target paths, or mutable rules into the board.
 */
import { badRequest } from "./http.mjs";

const PAGE_SIZE = 20, HISTORY_SIZE = 10;
const statuses = new Set(["active", "paused", "ended"]);
function opaque(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 200 &&
    !/[\x00-\x20\x7f/\\]/.test(value) ? value : null;
}
function instant(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value) && Number.isFinite(Date.parse(value)) ? value : null;
}
const unreadable = () => ({ ok:true, availability:"unavailable" });
const failed = () => ({ ok:true, availability:"error" });

function nextDelivery(row) {
  // Paused/ended records retain a stored timestamp. It is not a future promise.
  const plan = instant(row.scheduledAt), floor = instant(row.deliveryFloorEndsAt);
  if (row.status !== "active" || !plan) return null;
  return floor && Date.parse(floor) > Date.parse(plan) ? floor : plan;
}

function receipt(row) {
  const messageId = opaque(row?.messageId), sessionId = opaque(row?.targetSessionId);
  const deliveredAt = instant(row?.deliveredAt);
  return messageId && sessionId && deliveredAt ? { messageId, sessionId, deliveredAt } : null;
}
function summary(row) {
  if (!opaque(row?.id) || !statuses.has(row.status) || typeof row.title !== "string" || !row.title.trim()) return null;
  return { id:row.id, title:row.title.slice(0,120), status:row.status,
    repeat:row.kind === "rrule" && typeof row.rrule === "string" ? !/(?:^|[;:])COUNT=1(?:;|$)/m.test(row.rrule)
      : ["every","daily","weekly","cron"].includes(row.kind) ? true : ["at","after"].includes(row.kind) ? false : null,
    // This is a host-reported occupied session slot, not a per-run verdict.
    // New-session targets and hosts without this signal do not report it.
    ...(row.executionActive === true ? { sessionBusy:true } : {}),
    nextAt:nextDelivery(row), lastAt:instant(row.lastDelivery?.deliveredAt) };
}

/** Read at most one bounded page per user gesture; missing optional providers are normal. */
export async function readNativeSchedules(ctx, params = new URLSearchParams()) {
  const series = params.get("id");
  const rawPage = params.get("page") ?? "1";
  if (series !== null && !opaque(series)) throw badRequest("invalid schedule id");
  if (!/^[1-9]\d{0,6}$/.test(rawPage)) throw badRequest("invalid schedule page");
  const page = Number(rawPage);
  let provider;
  try { provider = ctx?.get?.("schedule"); } catch { return unreadable(); }
  if (!provider) return unreadable();
  try {
    if (series !== null) {
      if (typeof provider.history !== "function") return unreadable();
      const result = await provider.history({ id:series, limit:HISTORY_SIZE });
      if (result?.id !== series) return failed();
      if (result.code === "schedule_not_found") return {ok:true,availability:"missing"};
      if (!Array.isArray(result.records)) return failed();
      const keys = new Set(), records = [];
      for (const item of result.records.slice(0,HISTORY_SIZE)) {
        const r = receipt(item);
        if (!r) return failed(); // malformed history is not an empty history
        if (!keys.has(r.messageId)) { keys.add(r.messageId); records.push(r); }
      }
      return { ok:true,availability:"ready", records,
        limited:Boolean(result.nextBefore || result.earlierRecordsUnavailable || result.earlierRecordsPruned) };
    }
    if (typeof provider.list !== "function") return unreadable();
    const offset = (page - 1) * PAGE_SIZE, result = await provider.list({ offset, limit:PAGE_SIZE });
    if (!Array.isArray(result?.items) || !Number.isSafeInteger(result.total) || result.total < 0) return failed();
    const entries = result.items.slice(0,PAGE_SIZE).map(summary);
    // Never guess titles, canonical task identity, or state after an API format change.
    if (entries.some(row => !row) || new Set(entries.map(row=>row.id)).size !== entries.length) return failed();
    return { ok:true, availability:"ready", entries, page, hasNext:offset + PAGE_SIZE < result.total };
  } catch { return failed(); } // vendor messages can include prompts or private paths
}
