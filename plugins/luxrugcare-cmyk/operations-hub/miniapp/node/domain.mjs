// Operations Hub domain service. Every mutation (page API, MCP tools) goes through
// this module: validate -> apply -> persist atomically -> broadcast change.

export class DomainError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'DomainError';
    this.status = status;
  }
}

const PREFIX = {
  customer: 'CUS',
  message: 'MSG',
  booking: 'BKG',
  quote: 'QT',
  invoice: 'INV',
  ledger: 'LED',
  inventory: 'ITM',
  followup: 'FUP',
  activity: 'ACT',
};

export const CHANNELS = ['email', 'whatsapp', 'call', 'sms'];
const DIRECTIONS = ['inbound', 'outbound'];
const BOOKING_STATUSES = ['scheduled', 'confirmed', 'completed', 'cancelled'];
const QUOTE_STATUSES = ['draft', 'sent', 'accepted', 'declined'];
const INVOICE_STATUSES = ['draft', 'sent', 'paid'];
const PRIORITIES = ['low', 'medium', 'high'];
const ACTIVITY_LIMIT = 100;

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

function fail(message) {
  throw new DomainError(message);
}

function isBlank(v) {
  return v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
}

function text(v, label, options = {}) {
  const max = options.max ?? 2000;
  const required = options.required ?? false;
  if (isBlank(v)) {
    if (required) fail(label + ' is required.');
    return '';
  }
  if (typeof v !== 'string' && typeof v !== 'number') fail(label + ' must be text.');
  const s = String(v).trim();
  if (s.length > max) fail(label + ' must be at most ' + max + ' characters.');
  return s;
}

function optionalText(v, label, max = 40) {
  if (isBlank(v)) return null;
  return text(v, label, { max });
}

function num(v, label, options = {}) {
  const min = options.min ?? -Infinity;
  const max = options.max ?? Infinity;
  const required = options.required ?? true;
  if (isBlank(v)) {
    if (required) fail(label + ' is required.');
    return null;
  }
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) fail(label + ' must be a number.');
  if (n < min || n > max) fail(label + ' must be between ' + min + ' and ' + max + '.');
  return n;
}

function round(n, places = 2) {
  const f = 10 ** places;
  return Math.round((n + Number.EPSILON) * f) / f;
}

function money(v, label, options = {}) {
  const allowZero = options.allowZero ?? false;
  const required = options.required ?? true;
  if (isBlank(v)) {
    if (required) fail(label + ' is required.');
    return null;
  }
  const n = num(v, label, { min: allowZero ? 0 : 0.01, max: 1e12 });
  return round(n, 2);
}

function oneOf(v, allowed, label, options = {}) {
  if (isBlank(v)) {
    if (options.fallback !== undefined) return options.fallback;
    if (options.required === false) return null;
    fail(label + ' must be one of: ' + allowed.join(', ') + '.');
  }
  const s = String(v).trim().toLowerCase();
  if (!allowed.includes(s)) fail(label + ' must be one of: ' + allowed.join(', ') + '.');
  return s;
}

function bool(v, fallback) {
  if (v === undefined || v === null || v === '') return fallback;
  if (typeof v === 'boolean') return v;
  if (v === 'true') return true;
  if (v === 'false') return false;
  fail('Expected true or false.');
}

function emailOrEmpty(v, label = 'email') {
  if (isBlank(v)) return '';
  const s = String(v).trim();
  if (s.length > 120) fail(label + ' must be at most 120 characters.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) fail(label + ' must be a valid email address.');
  return s;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function dateStrOf(d = new Date()) {
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

function localStamp(d = new Date()) {
  return dateStrOf(d) + 'T' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

function isoNow() {
  return new Date().toISOString();
}

function dateOnly(v, label, options = {}) {
  const required = options.required ?? false;
  if (isBlank(v)) {
    if (required) fail(label + ' is required (YYYY-MM-DD).');
    return null;
  }
  if (typeof v !== 'string') fail(label + ' must be a date in YYYY-MM-DD format.');
  const s = v.trim().slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) fail(label + ' must be a date in YYYY-MM-DD format.');
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const da = Number(m[3]);
  const d = new Date(y, mo - 1, da);
  if (d.getFullYear() !== y || d.getMonth() !== mo - 1 || d.getDate() !== da) fail(label + ' is not a real calendar date.');
  return s;
}

function dateTimeLocal(v, label, options = {}) {
  const required = options.required ?? true;
  if (isBlank(v)) {
    if (required) fail(label + ' is required (YYYY-MM-DDTHH:mm).');
    return null;
  }
  if (typeof v !== 'string') fail(label + ' must be a date-time like 2026-12-18T10:00.');
  const raw = v.trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2})?)?$/.exec(raw);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const da = Number(m[3]);
    const hh = m[4] === undefined ? 9 : Number(m[4]);
    const mi = m[5] === undefined ? 0 : Number(m[5]);
    if (hh > 23 || mi > 59) fail(label + ' has an invalid time.');
    const d = new Date(y, mo - 1, da, hh, mi);
    if (d.getFullYear() !== y || d.getMonth() !== mo - 1 || d.getDate() !== da) fail(label + ' is not a real calendar date.');
    return localStamp(d);
  }
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) fail(label + ' must be a date-time like 2026-12-18T10:00.');
  return localStamp(parsed);
}

function parseLocalStamp(stamp) {
  const parts = String(stamp).split('T');
  const d = parts[0].split('-').map(Number);
  const t = (parts[1] || '00:00').split(':').map(Number);
  return new Date(d[0], d[1] - 1, d[2], t[0] || 0, t[1] || 0);
}

function addDays(dateString, days) {
  const p = dateString.split('-').map(Number);
  const d = new Date(p[0], p[1] - 1, p[2] + days);
  return dateStrOf(d);
}

function addMinutesLocal(stamp, minutes) {
  const d = parseLocalStamp(stamp);
  d.setMinutes(d.getMinutes() + minutes);
  return localStamp(d);
}

function diffMinutes(startStamp, endStamp) {
  const ms = parseLocalStamp(endStamp).getTime() - parseLocalStamp(startStamp).getTime();
  return Math.round(ms / 60000);
}

function isoFromInput(v, label) {
  if (isBlank(v)) return isoNow();
  const stamp = dateTimeLocal(v, label, { required: true });
  return parseLocalStamp(stamp).toISOString();
}

function fmtR(n) {
  const v = round(Number(n) || 0, 2);
  const frac = Math.abs(v % 1) > 0.0001;
  const body = Math.abs(v).toLocaleString('en-US', {
    minimumFractionDigits: frac ? 2 : 0,
    maximumFractionDigits: 2,
  });
  return (v < 0 ? '-R ' : 'R ') + body;
}

function limitOf(v, fallback = 50, max = 100) {
  if (isBlank(v)) return fallback;
  const n = Math.trunc(num(v, 'limit', { min: 1, max }));
  return Math.min(Math.max(n, 1), max);
}

function nextId(s, kind) {
  const base = kind === 'activity' ? 0 : 1000;
  const prev = Number.isFinite(s.counters[kind]) ? s.counters[kind] : base;
  const next = prev + 1;
  s.counters[kind] = next;
  return PREFIX[kind] + '-' + (kind === 'activity' ? String(next).padStart(4, '0') : String(next));
}

function findOrFail(list, id, label) {
  if (isBlank(id)) fail(label + ' id is required.');
  const key = String(id).trim().toUpperCase();
  const record = list.find((item) => item.id === key);
  if (!record) fail(label + ' ' + key + ' was not found. Use the list tools to get a valid ID.');
  return record;
}

function findCustomerByText(s, value) {
  if (isBlank(value)) return null;
  const lower = String(value).trim().toLowerCase();
  const digits = lower.replace(/\s+/g, '');
  return (
    s.customers.find((c) => {
      const candidates = [c.name, c.company, c.email, c.phone].filter(Boolean).map((x) => String(x).toLowerCase());
      if (candidates.includes(lower)) return true;
      return Boolean(c.phone) && String(c.phone).toLowerCase().replace(/\s+/g, '') === digits;
    }) || null
  );
}

function resolveCustomer(s, customerId, customerName) {
  const id = optionalText(customerId, 'customerId', 20);
  if (id) {
    return findOrFail(s.customers, id, 'Customer');
  }
  return findCustomerByText(s, customerName);
}

function applyCustomerRef(s, target, input) {
  const name = text(input.customerName, 'customerName', { max: 100 });
  const id = optionalText(input.customerId, 'customerId', 20);
  const customer = resolveCustomer(s, id, name);
  target.customerId = customer ? customer.id : null;
  target.customerName = customer ? customer.name : name;
}

function customerNameFor(s, rec) {
  if (rec.customerId) {
    const customer = s.customers.find((c) => c.id === rec.customerId);
    if (customer) return customer.name;
  }
  return rec.customerName || '';
}

function lowStockFlag(item) {
  return Number(item.quantity) <= Number(item.reorderLevel ?? 0);
}

// ---------------------------------------------------------------------------
// Presentation (derived fields are computed at read time)
// ---------------------------------------------------------------------------

function presentMessage(s, m) {
  const customer = m.customerId ? s.customers.find((c) => c.id === m.customerId) : null;
  return {
    ...m,
    customerDisplay: customer ? customer.name : m.contact,
    needsReply: m.direction === 'inbound' && m.status === 'new',
  };
}

function presentBooking(s, b) {
  return { ...b, customerDisplay: customerNameFor(s, b) };
}

function presentQuote(s, q, today) {
  return {
    ...q,
    customerDisplay: customerNameFor(s, q),
    expired: q.status === 'sent' && Boolean(q.validUntil) && q.validUntil < today,
  };
}

function presentInvoice(s, inv, today) {
  return {
    ...inv,
    customerDisplay: customerNameFor(s, inv),
    overdue: inv.status === 'sent' && Boolean(inv.dueAt) && inv.dueAt < today,
  };
}

function presentFollowup(s, f, today) {
  return {
    ...f,
    customerDisplay: customerNameFor(s, f),
    overdue: f.status === 'open' && Boolean(f.dueDate) && f.dueDate < today,
    dueToday: f.status === 'open' && f.dueDate === today,
  };
}

function publicInventory(item) {
  return { ...item, lowStock: lowStockFlag(item) };
}

function normalizeItems(raw, required) {
  if (raw === undefined || raw === null) {
    if (required) fail('items is required: a list of { description, quantity, unitPrice }.');
    return null;
  }
  if (!Array.isArray(raw) || raw.length === 0) fail('items must be a non-empty list.');
  if (raw.length > 50) fail('A document can have at most 50 line items.');
  return raw.map((it, i) => {
    if (!it || typeof it !== 'object' || Array.isArray(it)) fail('Line item ' + (i + 1) + ' is invalid.');
    const description = text(it.description, 'items[' + i + '].description', { required: true, max: 160 });
    const quantity = round(num(it.quantity === undefined ? 1 : it.quantity, 'items[' + i + '].quantity', { min: 0.001, max: 1000000 }), 3);
    const unitPrice = round(num(it.unitPrice, 'items[' + i + '].unitPrice', { min: 0, max: 1000000000 }), 2);
    return { description, quantity, unitPrice, lineTotal: round(quantity * unitPrice, 2) };
  });
}

function itemsTotal(items) {
  return round(items.reduce((sum, it) => sum + it.lineTotal, 0), 2);
}

// ---------------------------------------------------------------------------
// Summary / KPI computation
// ---------------------------------------------------------------------------

function buildSummary(s, today) {
  const currentMonth = today.slice(0, 7);
  const monthTotals = new Map();
  for (const e of s.ledger) {
    const key = typeof e.date === 'string' ? e.date.slice(0, 7) : '';
    if (!key) continue;
    const t = monthTotals.get(key) || { income: 0, expense: 0 };
    if (e.type === 'income') t.income += Number(e.amount) || 0;
    else t.expense += Number(e.amount) || 0;
    monthTotals.set(key, t);
  }
  const cm = monthTotals.get(currentMonth) || { income: 0, expense: 0 };
  const incomeMonth = round(cm.income, 2);
  const expenseMonth = round(cm.expense, 2);

  const cashflow = [];
  const y = Number(currentMonth.slice(0, 4));
  const mo = Number(currentMonth.slice(5, 7));
  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  for (let i = 5; i >= 0; i -= 1) {
    const d = new Date(y, mo - 1 - i, 1);
    const key = d.getFullYear() + '-' + pad2(d.getMonth() + 1);
    const t = monthTotals.get(key) || { income: 0, expense: 0 };
    cashflow.push({ month: key, label: monthNames[d.getMonth()], income: round(t.income, 2), expense: round(t.expense, 2) });
  }

  const unpaid = s.invoices.filter((inv) => inv.status === 'sent');
  const overdue = unpaid.filter((inv) => Boolean(inv.dueAt) && inv.dueAt < today);
  const unpaidTotal = round(unpaid.reduce((sum, inv) => sum + (Number(inv.total) || 0), 0), 2);
  const overdueTotal = round(overdue.reduce((sum, inv) => sum + (Number(inv.total) || 0), 0), 2);

  const newInbound = s.messages.filter((m) => m.direction === 'inbound' && m.status === 'new');
  const openFollowups = s.followups.filter((f) => f.status === 'open');
  const dueFollowups = openFollowups
    .filter((f) => Boolean(f.dueDate) && f.dueDate <= today)
    .sort((a, b) => {
      if (a.dueDate !== b.dueDate) return a.dueDate.localeCompare(b.dueDate);
      const rank = { high: 0, medium: 1, low: 2 };
      return (rank[a.priority] ?? 1) - (rank[b.priority] ?? 1);
    });
  const lowStock = s.inventory.filter(lowStockFlag).sort((a, b) => a.name.localeCompare(b.name));

  const nowStamp = localStamp();
  const todayBookings = s.bookings
    .filter((b) => b.status !== 'cancelled' && typeof b.startsAt === 'string' && b.startsAt.slice(0, 10) === today)
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const upcomingBookings = s.bookings
    .filter((b) => (b.status === 'scheduled' || b.status === 'confirmed') && b.startsAt >= nowStamp)
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt))
    .slice(0, 5);

  const openQuotes = s.quotes.filter((q) => q.status === 'sent');
  const openQuotesTotal = round(openQuotes.reduce((sum, q) => sum + (Number(q.total) || 0), 0), 2);

  const kpis = {
    incomeMonth,
    expenseMonth,
    netMonth: round(incomeMonth - expenseMonth, 2),
    unpaidTotal,
    unpaidCount: unpaid.length,
    overdueCount: overdue.length,
    overdueTotal,
    needsReply: newInbound.length,
    followupsDue: dueFollowups.length,
    openFollowups: openFollowups.length,
    lowStockCount: lowStock.length,
    bookingsToday: todayBookings.length,
    openQuotesCount: openQuotes.length,
    openQuotesTotal,
  };

  const attention = [];
  if (kpis.needsReply > 0) {
    attention.push({
      kind: 'inbox',
      view: 'inbox',
      severity: 'warning',
      title: kpis.needsReply + (kpis.needsReply === 1 ? ' message needs' : ' messages need') + ' a reply',
      detail: 'New inbound messages in the inbox.',
    });
  }
  if (kpis.overdueCount > 0) {
    attention.push({
      kind: 'invoices',
      view: 'invoices',
      severity: 'danger',
      title: kpis.overdueCount + (kpis.overdueCount === 1 ? ' overdue invoice' : ' overdue invoices'),
      detail: fmtR(overdueTotal) + ' is past its due date.',
    });
  }
  if (kpis.followupsDue > 0) {
    const late = dueFollowups.filter((f) => f.dueDate < today).length;
    attention.push({
      kind: 'followups',
      view: 'followups',
      severity: 'warning',
      title: kpis.followupsDue + (kpis.followupsDue === 1 ? ' follow-up is' : ' follow-ups are') + ' due',
      detail: late > 0 ? late + ' overdue, ' + (kpis.followupsDue - late) + ' due today.' : 'Due today.',
    });
  }
  if (kpis.lowStockCount > 0) {
    const names = lowStock.slice(0, 3).map((it) => it.name).join(', ');
    attention.push({
      kind: 'stock',
      view: 'stock',
      severity: 'warning',
      title: kpis.lowStockCount + (kpis.lowStockCount === 1 ? ' item is' : ' items are') + ' low on stock',
      detail: names + (lowStock.length > 3 ? '…' : '') + ' at or below reorder level.',
    });
  }

  return {
    kpis,
    cashflow,
    todayBookings: todayBookings.map((b) => presentBooking(s, b)),
    upcomingBookings: upcomingBookings.map((b) => presentBooking(s, b)),
    dueFollowups: dueFollowups.slice(0, 6).map((f) => presentFollowup(s, f, today)),
    attention,
  };
}

// ---------------------------------------------------------------------------
// Domain factory
// ---------------------------------------------------------------------------

export function createDomain({ store, onChange }) {
  let mutationChain = Promise.resolve();

  function requireState() {
    if (store.loadError) {
      throw new DomainError(
        'The saved operations data could not be read, so the dashboard is read-only right now. The data file was left untouched; repair or move it, then restart.',
        503,
      );
    }
    return store.state;
  }

  function logActivity(s, entry) {
    s.activity.unshift({
      id: nextId(s, 'activity'),
      at: isoNow(),
      actor: entry.actor,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId ?? null,
      summary: entry.summary,
    });
    if (s.activity.length > ACTIVITY_LIMIT) s.activity.length = ACTIVITY_LIMIT;
  }

  function mutate(actor, fn) {
    const run = mutationChain.then(async () => {
      const s = requireState();
      const outcome = fn(s, actor);
      s.revision = (Number(s.revision) || 0) + 1;
      try {
        await store.save();
      } catch (error) {
        throw new DomainError('The change could not be saved to disk, so it was not kept. Check that the data folder is writable and try again.', 503);
      }
      try {
        onChange?.({ revision: s.revision, entity: outcome.entityType, action: outcome.action });
      } catch {
        /* A broadcast failure never rolls back committed state. */
      }
      return outcome.result;
    });
    mutationChain = run.catch(() => undefined);
    return run;
  }

  // -------------------------------------------------------------------------
  // Reads
  // -------------------------------------------------------------------------

  function snapshot() {
    const s = requireState();
    const now = new Date();
    const today = dateStrOf(now);
    const summary = buildSummary(s, today);
    return {
      revision: s.revision,
      generatedAt: now.toISOString(),
      today,
      now: localStamp(now),
      data: {
        customers: s.customers.map((c) => ({ ...c })),
        messages: s.messages.map((m) => presentMessage(s, m)),
        bookings: s.bookings.map((b) => presentBooking(s, b)),
        quotes: s.quotes.map((q) => presentQuote(s, q, today)),
        invoices: s.invoices.map((inv) => presentInvoice(s, inv, today)),
        ledger: s.ledger.map((e) => ({ ...e })),
        inventory: s.inventory.map(publicInventory),
        followups: s.followups.map((f) => presentFollowup(s, f, today)),
      },
      summary,
      activity: s.activity.slice(0, 30),
    };
  }

  function overview() {
    const s = requireState();
    const now = new Date();
    const today = dateStrOf(now);
    const summary = buildSummary(s, today);
    return {
      today,
      now: now.toISOString(),
      localTime: localStamp(now),
      timezone: 'local (Africa/Johannesburg)',
      currency: 'ZAR (South African rand, shown as R)',
      kpis: summary.kpis,
      cashflow: summary.cashflow,
      attention: summary.attention,
      todayBookings: summary.todayBookings,
      upcomingBookings: summary.upcomingBookings,
      dueFollowups: summary.dueFollowups,
      recentActivity: s.activity.slice(0, 8),
      counts: {
        customers: s.customers.length,
        messages: s.messages.length,
        bookings: s.bookings.length,
        quotes: s.quotes.length,
        invoices: s.invoices.length,
        ledger: s.ledger.length,
        inventory: s.inventory.length,
        followups: s.followups.length,
      },
    };
  }

  function search(input = {}) {
    const s = requireState();
    const today = dateStrOf();
    const q = text(input.query, 'query', { required: true, max: 200 }).toLowerCase();
    const lim = limitOf(input.limit, 20, 50);
    const wanted = Array.isArray(input.types) && input.types.length
      ? new Set(input.types.map((t) => String(t).trim().toLowerCase().replace(/s$/, '')))
      : null;
    const results = [];
    const has = (type) => results.length < lim && (wanted === null || wanted.has(type));
    const hit = (...parts) => parts.some((p) => typeof p === 'string' && p.toLowerCase().includes(q));
    const snippet = (parts) => {
      for (const p of parts) {
        if (typeof p !== 'string' || !p) continue;
        const idx = p.toLowerCase().indexOf(q);
        if (idx >= 0) {
          const start = Math.max(0, idx - 40);
          const piece = p.slice(start, start + 150).replace(/\s+/g, ' ').trim();
          return (start > 0 ? '…' : '') + piece + (start + 150 < p.length ? '…' : '');
        }
      }
      const first = parts.find((p) => typeof p === 'string' && p.trim());
      return first ? first.replace(/\s+/g, ' ').trim().slice(0, 150) : '';
    };

    if (has('customer')) {
      for (const c of s.customers) {
        if (!has('customer')) break;
        const parts = [c.name, c.company, c.email, c.phone, c.notes];
        if (hit(...parts)) results.push({ type: 'customer', id: c.id, title: c.name + (c.company ? ' (' + c.company + ')' : ''), snippet: snippet(parts) });
      }
    }
    if (has('message')) {
      for (const m of s.messages) {
        if (!has('message')) break;
        if (hit(m.contact, m.subject, m.body, m.replyText)) {
          results.push({ type: 'message', id: m.id, title: m.channel + ' ' + m.direction + ' · ' + m.contact + (m.subject ? ' — ' + m.subject : ''), snippet: snippet([m.subject, m.body, m.replyText]) });
        }
      }
    }
    if (has('booking')) {
      for (const b of s.bookings) {
        if (!has('booking')) break;
        const display = customerNameFor(s, b);
        if (hit(b.title, display, b.location, b.notes, b.customerName)) {
          results.push({ type: 'booking', id: b.id, title: b.title + ' · ' + b.startsAt.replace('T', ' '), snippet: snippet([b.notes, b.location, display]) });
        }
      }
    }
    if (has('quote')) {
      for (const qt of s.quotes) {
        if (!has('quote')) break;
        const display = customerNameFor(s, qt);
        const desc = (qt.items || []).map((it) => it.description).join(' ');
        if (hit(qt.number, display, qt.title, qt.notes, desc, qt.customerName)) {
          results.push({ type: 'quote', id: qt.id, title: qt.number + ' · ' + display + ' · ' + fmtR(qt.total) + ' · ' + qt.status, snippet: snippet([qt.title, qt.notes, desc]) });
        }
      }
    }
    if (has('invoice')) {
      for (const inv of s.invoices) {
        if (!has('invoice')) break;
        const display = customerNameFor(s, inv);
        const desc = (inv.items || []).map((it) => it.description).join(' ');
        if (hit(inv.number, display, inv.title, inv.notes, desc, inv.customerName)) {
          results.push({ type: 'invoice', id: inv.id, title: inv.number + ' · ' + display + ' · ' + fmtR(inv.total) + ' · ' + (presentInvoice(s, inv, today).overdue ? 'overdue' : inv.status), snippet: snippet([inv.title, inv.notes, desc]) });
        }
      }
    }
    if (has('ledger')) {
      for (const e of s.ledger) {
        if (!has('ledger')) break;
        if (hit(e.category, e.description, e.reference)) {
          results.push({ type: 'ledger', id: e.id, title: e.date + ' · ' + e.type + ' · ' + fmtR(e.amount) + ' · ' + (e.description || e.category), snippet: snippet([e.description, e.category, e.reference]) });
        }
      }
    }
    if (has('inventory')) {
      for (const it of s.inventory) {
        if (!has('inventory')) break;
        if (hit(it.name, it.sku, it.category)) {
          results.push({ type: 'inventory', id: it.id, title: it.name + (it.sku ? ' (' + it.sku + ')' : ''), snippet: it.quantity + ' ' + it.unit + ' on hand' + (lowStockFlag(it) ? ' · low stock' : '') });
        }
      }
    }
    if (has('followup')) {
      for (const f of s.followups) {
        if (!has('followup')) break;
        const display = customerNameFor(s, f);
        if (hit(f.title, display, f.notes, f.customerName)) {
          results.push({ type: 'followup', id: f.id, title: f.title + (f.dueDate ? ' · due ' + f.dueDate : '') + ' · ' + f.status, snippet: snippet([f.notes, display]) });
        }
      }
    }
    return { results, count: results.length, truncated: results.length >= lim };
  }

  function listCustomers(input = {}) {
    const s = requireState();
    const q = text(input.query, 'query', { max: 120 }).toLowerCase();
    let items = s.customers.slice();
    if (q) items = items.filter((c) => [c.name, c.company, c.email, c.phone, c.notes].some((v) => String(v || '').toLowerCase().includes(q)));
    items.sort((a, b) => a.name.localeCompare(b.name));
    return { customers: items.map((c) => ({ ...c })), total: items.length };
  }

  function listMessages(input = {}) {
    const s = requireState();
    const filter = oneOf(input.filter, ['all', 'needs_reply', 'replied', 'archived'], 'filter', { fallback: 'all' });
    const channel = isBlank(input.channel) ? null : oneOf(input.channel, CHANNELS, 'channel');
    const contact = text(input.contact, 'contact', { max: 120 }).toLowerCase();
    const lim = limitOf(input.limit, 25, 100);
    let items = s.messages.slice();
    if (filter === 'needs_reply') items = items.filter((m) => m.direction === 'inbound' && m.status === 'new');
    else if (filter === 'replied') items = items.filter((m) => m.status === 'replied');
    else if (filter === 'archived') items = items.filter((m) => m.status === 'archived');
    if (channel) items = items.filter((m) => m.channel === channel);
    if (contact) items = items.filter((m) => [m.contact, m.subject, m.body, m.replyText].some((v) => String(v || '').toLowerCase().includes(contact)));
    items.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const counts = {
      needsReply: s.messages.filter((m) => m.direction === 'inbound' && m.status === 'new').length,
      total: s.messages.length,
    };
    return { messages: items.slice(0, lim).map((m) => presentMessage(s, m)), counts, matching: items.length };
  }

  function listBookings(input = {}) {
    const s = requireState();
    const from = dateOnly(input.from, 'from');
    const to = dateOnly(input.to, 'to');
    const status = isBlank(input.status) ? null : oneOf(input.status, BOOKING_STATUSES, 'status');
    const upcomingOnly = bool(input.upcomingOnly, false);
    const cust = text(input.customerName, 'customerName', { max: 100 }).toLowerCase();
    const nowStamp = localStamp();
    let items = s.bookings.slice();
    if (from) items = items.filter((b) => b.startsAt.slice(0, 10) >= from);
    if (to) items = items.filter((b) => b.startsAt.slice(0, 10) <= to);
    if (status) items = items.filter((b) => b.status === status);
    if (upcomingOnly) items = items.filter((b) => b.status !== 'cancelled' && b.status !== 'completed' && b.endsAt >= nowStamp);
    if (cust) items = items.filter((b) => customerNameFor(s, b).toLowerCase().includes(cust) || String(b.title).toLowerCase().includes(cust));
    items.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
    return { bookings: items.slice(0, limitOf(input.limit, 50, 100)).map((b) => presentBooking(s, b)), matching: items.length };
  }

  function listQuotes(input = {}) {
    const s = requireState();
    const today = dateStrOf();
    const status = isBlank(input.status) ? null : oneOf(input.status, ['draft', 'sent', 'accepted', 'declined', 'expired'], 'status');
    const cust = text(input.customerName, 'customerName', { max: 100 }).toLowerCase();
    let items = s.quotes.slice();
    if (status === 'expired') items = items.filter((q) => q.status === 'sent' && q.validUntil && q.validUntil < today);
    else if (status) items = items.filter((q) => q.status === status);
    if (cust) items = items.filter((q) => presentQuote(s, q, today).customerDisplay.toLowerCase().includes(cust) || String(q.title).toLowerCase().includes(cust));
    items.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    return { quotes: items.slice(0, limitOf(input.limit, 25, 100)).map((q) => presentQuote(s, q, today)), matching: items.length };
  }

  function listInvoices(input = {}) {
    const s = requireState();
    const today = dateStrOf();
    const status = isBlank(input.status) ? null : oneOf(input.status, ['draft', 'sent', 'unpaid', 'overdue', 'paid'], 'status');
    const cust = text(input.customerName, 'customerName', { max: 100 }).toLowerCase();
    const isOverdue = (inv) => inv.status === 'sent' && Boolean(inv.dueAt) && inv.dueAt < today;
    let items = s.invoices.slice();
    if (status === 'overdue') items = items.filter(isOverdue);
    else if (status === 'unpaid') items = items.filter((inv) => inv.status === 'sent');
    else if (status) items = items.filter((inv) => inv.status === status);
    if (cust) items = items.filter((inv) => presentInvoice(s, inv, today).customerDisplay.toLowerCase().includes(cust) || String(inv.title).toLowerCase().includes(cust));
    items.sort((a, b) => String(b.issuedAt + b.createdAt).localeCompare(String(a.issuedAt + a.createdAt)));
    const unpaid = s.invoices.filter((inv) => inv.status === 'sent');
    return {
      invoices: items.slice(0, limitOf(input.limit, 25, 100)).map((inv) => presentInvoice(s, inv, today)),
      matching: items.length,
      totals: {
        unpaidTotal: round(unpaid.reduce((sum, inv) => sum + (Number(inv.total) || 0), 0), 2),
        unpaidCount: unpaid.length,
        overdueCount: unpaid.filter(isOverdue).length,
      },
    };
  }

  function listLedger(input = {}) {
    const s = requireState();
    const from = dateOnly(input.from, 'from');
    const to = dateOnly(input.to, 'to');
    const type = isBlank(input.type) ? null : oneOf(input.type, ['income', 'expense'], 'type');
    let items = s.ledger.slice();
    if (from) items = items.filter((e) => e.date >= from);
    if (to) items = items.filter((e) => e.date <= to);
    if (type) items = items.filter((e) => e.type === type);
    let income = 0;
    let expense = 0;
    for (const e of items) {
      if (e.type === 'income') income += Number(e.amount) || 0;
      else expense += Number(e.amount) || 0;
    }
    items.sort((a, b) => String(b.date + b.createdAt).localeCompare(String(a.date + a.createdAt)));
    return {
      entries: items.slice(0, limitOf(input.limit, 50, 200)).map((e) => ({ ...e })),
      matching: items.length,
      totals: { income: round(income, 2), expense: round(expense, 2), net: round(income - expense, 2) },
    };
  }

  function listInventory(input = {}) {
    const s = requireState();
    const lowOnly = bool(input.lowStockOnly, false);
    const q = text(input.query, 'query', { max: 120 }).toLowerCase();
    let items = s.inventory.slice();
    if (lowOnly) items = items.filter(lowStockFlag);
    if (q) items = items.filter((it) => [it.name, it.sku, it.category].some((v) => String(v || '').toLowerCase().includes(q)));
    items.sort((a, b) => a.name.localeCompare(b.name));
    return {
      items: items.map(publicInventory),
      matching: items.length,
      lowStockCount: s.inventory.filter(lowStockFlag).length,
    };
  }

  function listFollowups(input = {}) {
    const s = requireState();
    const today = dateStrOf();
    const filter = oneOf(input.filter, ['open', 'due', 'overdue', 'done', 'all'], 'filter', { fallback: 'open' });
    const cust = text(input.customerName, 'customerName', { max: 100 }).toLowerCase();
    let items = s.followups.slice();
    if (filter === 'open') items = items.filter((f) => f.status === 'open');
    else if (filter === 'due') items = items.filter((f) => f.status === 'open' && f.dueDate && f.dueDate <= today);
    else if (filter === 'overdue') items = items.filter((f) => f.status === 'open' && f.dueDate && f.dueDate < today);
    else if (filter === 'done') items = items.filter((f) => f.status === 'done');
    if (cust) items = items.filter((f) => presentFollowup(s, f, today).customerDisplay.toLowerCase().includes(cust) || String(f.title).toLowerCase().includes(cust));
    const rank = { high: 0, medium: 1, low: 2 };
    items.sort((a, b) => {
      if (a.status !== b.status) return a.status === 'open' ? -1 : 1;
      if (a.status === 'done') return String(b.completedAt || '').localeCompare(String(a.completedAt || ''));
      const ad = a.dueDate || '9999-99-99';
      const bd = b.dueDate || '9999-99-99';
      if (ad !== bd) return ad.localeCompare(bd);
      return (rank[a.priority] ?? 1) - (rank[b.priority] ?? 1);
    });
    return {
      followups: items.slice(0, limitOf(input.limit, 50, 100)).map((f) => presentFollowup(s, f, today)),
      matching: items.length,
    };
  }

  // -------------------------------------------------------------------------
  // Writes
  // -------------------------------------------------------------------------

  function saveCustomer(actor, input = {}) {
    return mutate(actor, (s) => {
      const id = optionalText(input.id, 'id', 20);
      if (id) {
        const c = findOrFail(s.customers, id, 'Customer');
        if (input.name !== undefined) c.name = text(input.name, 'name', { required: true, max: 80 });
        if (input.company !== undefined) c.company = text(input.company, 'company', { max: 80 });
        if (input.email !== undefined) c.email = emailOrEmpty(input.email);
        if (input.phone !== undefined) c.phone = text(input.phone, 'phone', { max: 40 });
        if (input.notes !== undefined) c.notes = text(input.notes, 'notes', { max: 1000 });
        c.updatedAt = isoNow();
        logActivity(s, { actor, action: 'customer.update', entityType: 'customer', entityId: c.id, summary: 'Updated customer ' + c.id + ' — ' + c.name });
        return { result: { customer: { ...c }, created: false }, entityType: 'customer', action: 'update' };
      }
      const name = text(input.name, 'name', { required: true, max: 80 });
      const company = text(input.company, 'company', { max: 80 });
      const email = emailOrEmpty(input.email);
      const phone = text(input.phone, 'phone', { max: 40 });
      const notes = text(input.notes, 'notes', { max: 1000 });
      const c = { id: nextId(s, 'customer'), name, company, email, phone, notes, createdAt: isoNow(), updatedAt: isoNow() };
      s.customers.push(c);
      logActivity(s, { actor, action: 'customer.create', entityType: 'customer', entityId: c.id, summary: 'Added customer ' + c.id + ' — ' + c.name });
      return { result: { customer: { ...c }, created: true }, entityType: 'customer', action: 'create' };
    });
  }

  function logMessage(actor, input = {}) {
    return mutate(actor, (s) => {
      const channel = oneOf(input.channel, CHANNELS, 'channel');
      const direction = oneOf(input.direction, DIRECTIONS, 'direction');
      const contact = text(input.contact ?? input.customerName, 'contact', { required: true, max: 120 });
      const body = text(input.body, 'body', { required: true, max: 4000 });
      const defaultSubject =
        channel === 'call'
          ? direction === 'inbound' ? 'Inbound call' : 'Outbound call'
          : channel === 'whatsapp' ? 'WhatsApp message' : channel === 'sms' ? 'SMS' : '';
      const subject = text(input.subject, 'subject', { max: 160 }) || defaultSubject;
      const needsReply = bool(input.needsReply, direction === 'inbound');
      const status = direction === 'outbound' ? 'sent' : needsReply ? 'new' : 'logged';
      let durationMinutes = null;
      if (!isBlank(input.durationMinutes)) {
        durationMinutes = round(num(input.durationMinutes, 'durationMinutes', { min: 0, max: 1440 }), 1);
      }
      const customer = findCustomerByText(s, input.customerName) || findCustomerByText(s, contact);
      const createdAt = isoFromInput(input.occurredAt, 'occurredAt');
      const m = {
        id: nextId(s, 'message'),
        channel,
        direction,
        customerId: customer ? customer.id : null,
        contact,
        subject,
        body,
        status,
        replyText: '',
        repliedAt: null,
        durationMinutes,
        createdAt,
        updatedAt: isoNow(),
      };
      s.messages.push(m);
      const label = channel === 'call' ? (direction === 'inbound' ? 'inbound call' : 'outbound call') : channel + ' ' + direction;
      logActivity(s, { actor, action: 'message.create', entityType: 'message', entityId: m.id, summary: 'Logged ' + label + (contact ? ' with ' + contact : '') + ' (' + m.id + ')' });
      return { result: { message: presentMessage(s, m) }, entityType: 'message', action: 'create' };
    });
  }

  function updateMessage(actor, input = {}) {
    return mutate(actor, (s) => {
      const id = text(input.id, 'id', { required: true, max: 20 });
      const m = findOrFail(s.messages, id, 'Message');
      const action = oneOf(input.action, ['reply', 'archive', 'reopen'], 'action');
      if (action === 'reply') {
        if (m.direction !== 'inbound') fail('Only inbound messages can be marked as replied. Log an outbound message instead.');
        m.status = 'replied';
        const reply = text(input.replyText, 'replyText', { max: 4000 });
        if (reply) m.replyText = reply;
        m.repliedAt = isoNow();
        logActivity(s, { actor, action: 'message.reply', entityType: 'message', entityId: m.id, summary: 'Marked ' + m.channel + ' from ' + m.contact + ' as replied (' + m.id + ')' });
      } else if (action === 'archive') {
        m.status = 'archived';
        logActivity(s, { actor, action: 'message.archive', entityType: 'message', entityId: m.id, summary: 'Archived ' + m.channel + ' with ' + m.contact + ' (' + m.id + ')' });
      } else {
        m.status = m.direction === 'inbound' ? 'new' : 'sent';
        m.repliedAt = null;
        logActivity(s, { actor, action: 'message.reopen', entityType: 'message', entityId: m.id, summary: 'Reopened ' + m.channel + ' with ' + m.contact + ' (' + m.id + ')' });
      }
      m.updatedAt = isoNow();
      return { result: { message: presentMessage(s, m) }, entityType: 'message', action };
    });
  }

  function saveBooking(actor, input = {}) {
    return mutate(actor, (s) => {
      const id = optionalText(input.id, 'id', 20);
      if (id) {
        const b = findOrFail(s.bookings, id, 'Booking');
        if (input.title !== undefined) b.title = text(input.title, 'title', { required: true, max: 120 });
        if (input.customerName !== undefined || input.customerId !== undefined) applyCustomerRef(s, b, input);
        if (input.startsAt !== undefined) {
          const next = dateTimeLocal(input.startsAt, 'startsAt');
          const duration = Math.max(15, diffMinutes(b.startsAt, b.endsAt));
          b.startsAt = next;
          if (input.endsAt === undefined) b.endsAt = addMinutesLocal(next, duration);
        }
        if (input.endsAt !== undefined) {
          const nextEnd = dateTimeLocal(input.endsAt, 'endsAt');
          if (nextEnd <= b.startsAt) fail('endsAt must be after startsAt.');
          b.endsAt = nextEnd;
        }
        if (input.location !== undefined) b.location = text(input.location, 'location', { max: 120 });
        if (input.notes !== undefined) b.notes = text(input.notes, 'notes', { max: 1000 });
        if (input.status !== undefined) b.status = oneOf(input.status, BOOKING_STATUSES, 'status');
        b.updatedAt = isoNow();
        logActivity(s, { actor, action: 'booking.update', entityType: 'booking', entityId: b.id, summary: 'Updated booking ' + b.id + ' — ' + b.title + ' (' + b.startsAt.replace('T', ' ') + ')' });
        return { result: { booking: presentBooking(s, b) }, entityType: 'booking', action: 'update' };
      }
      const title = text(input.title, 'title', { required: true, max: 120 });
      const startsAt = dateTimeLocal(input.startsAt, 'startsAt');
      let endsAt;
      if (isBlank(input.endsAt)) endsAt = addMinutesLocal(startsAt, 60);
      else {
        endsAt = dateTimeLocal(input.endsAt, 'endsAt');
        if (endsAt <= startsAt) fail('endsAt must be after startsAt.');
      }
      const location = text(input.location, 'location', { max: 120 });
      const notes = text(input.notes, 'notes', { max: 1000 });
      const status = oneOf(input.status, BOOKING_STATUSES, 'status', { fallback: 'scheduled' });
      const ref = { customerId: null, customerName: '' };
      applyCustomerRef(s, ref, input);
      const b = { id: nextId(s, 'booking'), title, customerId: ref.customerId, customerName: ref.customerName, startsAt, endsAt, location, notes, status, createdAt: isoNow(), updatedAt: isoNow() };
      s.bookings.push(b);
      logActivity(s, { actor, action: 'booking.create', entityType: 'booking', entityId: b.id, summary: 'Booked ' + b.title + ' on ' + b.startsAt.replace('T', ' ') + ' (' + b.id + ')' });
      return { result: { booking: presentBooking(s, b) }, entityType: 'booking', action: 'create' };
    });
  }

  function setBookingStatus(actor, input = {}) {
    return mutate(actor, (s) => {
      const id = text(input.id, 'id', { required: true, max: 20 });
      const b = findOrFail(s.bookings, id, 'Booking');
      const status = oneOf(input.status, BOOKING_STATUSES, 'status');
      b.status = status;
      b.updatedAt = isoNow();
      logActivity(s, { actor, action: 'booking.status', entityType: 'booking', entityId: b.id, summary: 'Booking ' + b.id + ' — ' + b.title + ' marked ' + status });
      return { result: { booking: presentBooking(s, b) }, entityType: 'booking', action: status };
    });
  }

  function saveQuote(actor, input = {}) {
    return mutate(actor, (s) => {
      const id = optionalText(input.id, 'id', 20);
      if (id) {
        const q = findOrFail(s.quotes, id, 'Quote');
        if (input.customerName !== undefined || input.customerId !== undefined) applyCustomerRef(s, q, input);
        if (input.title !== undefined) q.title = text(input.title, 'title', { max: 160 });
        if (input.items !== undefined) {
          q.items = normalizeItems(input.items, true);
          q.total = itemsTotal(q.items);
        }
        if (input.status !== undefined) q.status = oneOf(input.status, QUOTE_STATUSES, 'status');
        if (input.validUntil !== undefined) q.validUntil = dateOnly(input.validUntil, 'validUntil');
        if (input.notes !== undefined) q.notes = text(input.notes, 'notes', { max: 2000 });
        q.updatedAt = isoNow();
        const display = customerNameFor(s, q);
        logActivity(s, { actor, action: 'quote.update', entityType: 'quote', entityId: q.id, summary: 'Updated quote ' + q.number + ' for ' + display + ' (' + fmtR(q.total) + ')' });
        return { result: { quote: presentQuote(s, q, dateStrOf()) }, entityType: 'quote', action: 'update' };
      }
      const display = text(input.customerName, 'customerName', { max: 100 });
      const explicitId = optionalText(input.customerId, 'customerId', 20);
      const customer = resolveCustomer(s, explicitId, display);
      if (!customer && !display && !explicitId) fail('customerName is required when creating a quote.');
      const items = normalizeItems(input.items, true);
      const title = text(input.title, 'title', { max: 160 });
      const status = oneOf(input.status, QUOTE_STATUSES, 'status', { fallback: 'draft' });
      const validUntil = dateOnly(input.validUntil, 'validUntil');
      const notes = text(input.notes, 'notes', { max: 2000 });
      const number = nextId(s, 'quote');
      const q = { id: number, number, customerId: customer ? customer.id : null, customerName: customer ? customer.name : display, title, items, total: itemsTotal(items), status, validUntil, notes, createdAt: isoNow(), updatedAt: isoNow() };
      s.quotes.push(q);
      logActivity(s, { actor, action: 'quote.create', entityType: 'quote', entityId: q.id, summary: 'Created quote ' + q.number + ' for ' + q.customerName + ' (' + fmtR(q.total) + ')' });
      return { result: { quote: presentQuote(s, q, dateStrOf()) }, entityType: 'quote', action: 'create' };
    });
  }

  function setQuoteStatus(actor, input = {}) {
    return mutate(actor, (s) => {
      const id = text(input.id, 'id', { required: true, max: 20 });
      const q = findOrFail(s.quotes, id, 'Quote');
      const status = oneOf(input.status, QUOTE_STATUSES, 'status');
      q.status = status;
      q.updatedAt = isoNow();
      logActivity(s, { actor, action: 'quote.status', entityType: 'quote', entityId: q.id, summary: 'Quote ' + q.number + ' for ' + customerNameFor(s, q) + ' marked ' + status });
      return { result: { quote: presentQuote(s, q, dateStrOf()) }, entityType: 'quote', action: status };
    });
  }

  function saveInvoice(actor, input = {}) {
    return mutate(actor, (s) => {
      const id = optionalText(input.id, 'id', 20);
      if (id) {
        const inv = findOrFail(s.invoices, id, 'Invoice');
        if (!isBlank(input.status)) fail('Use set_invoice_status to change an invoice status.');
        const changesCommercial = input.items !== undefined || input.title !== undefined || input.customerName !== undefined || input.customerId !== undefined;
        if (inv.status === 'paid' && changesCommercial) {
          fail('Invoice ' + inv.number + ' is paid. Set its status back to "sent" with set_invoice_status before changing its customer, title or items.');
        }
        if (input.customerName !== undefined || input.customerId !== undefined) applyCustomerRef(s, inv, input);
        if (input.title !== undefined) inv.title = text(input.title, 'title', { max: 160 });
        if (input.items !== undefined) {
          inv.items = normalizeItems(input.items, true);
          inv.total = itemsTotal(inv.items);
        }
        if (input.issuedAt !== undefined) inv.issuedAt = dateOnly(input.issuedAt, 'issuedAt', { required: true });
        if (input.dueAt !== undefined) inv.dueAt = dateOnly(input.dueAt, 'dueAt', { required: true });
        if (inv.dueAt < inv.issuedAt) fail('dueAt cannot be before issuedAt.');
        if (input.notes !== undefined) inv.notes = text(input.notes, 'notes', { max: 2000 });
        inv.updatedAt = isoNow();
        logActivity(s, { actor, action: 'invoice.update', entityType: 'invoice', entityId: inv.id, summary: 'Updated invoice ' + inv.number + ' for ' + customerNameFor(s, inv) + ' (' + fmtR(inv.total) + ')' });
        return { result: { invoice: presentInvoice(s, inv, dateStrOf()) }, entityType: 'invoice', action: 'update' };
      }
      const quoteId = optionalText(input.quoteId, 'quoteId', 20);
      const quote = quoteId ? findOrFail(s.quotes, quoteId, 'Quote') : null;
      const display = text(input.customerName, 'customerName', { max: 100 });
      const explicitCustomer = optionalText(input.customerId, 'customerId', 20);
      let customer = null;
      if (!isBlank(input.customerName) || explicitCustomer) customer = resolveCustomer(s, explicitCustomer, display);
      if (!customer && quote && quote.customerId) customer = s.customers.find((c) => c.id === quote.customerId) || null;
      const customerName = customer ? customer.name : display || (quote ? quote.customerName : '');
      if (!customerName) fail('customerName is required when creating an invoice (or pass quoteId).');
      let items;
      if (input.items !== undefined && input.items !== null) items = normalizeItems(input.items, true);
      else if (quote) items = normalizeItems(quote.items, true);
      else fail('items is required when creating an invoice (or pass quoteId).');
      const today = dateStrOf();
      const issuedAt = dateOnly(input.issuedAt, 'issuedAt') || today;
      const dueAt = dateOnly(input.dueAt, 'dueAt') || addDays(issuedAt, 14);
      if (dueAt < issuedAt) fail('dueAt cannot be before issuedAt.');
      const title = text(input.title, 'title', { max: 160 }) || (quote ? quote.title : '');
      const notes = text(input.notes, 'notes', { max: 2000 });
      const number = nextId(s, 'invoice');
      const inv = { id: number, number, customerId: customer ? customer.id : null, customerName, title, items, total: itemsTotal(items), status: 'draft', issuedAt, dueAt, paidAt: null, quoteId: quote ? quote.id : null, ledgerEntryId: null, notes, createdAt: isoNow(), updatedAt: isoNow() };
      s.invoices.push(inv);
      logActivity(s, { actor, action: 'invoice.create', entityType: 'invoice', entityId: inv.id, summary: 'Created invoice ' + inv.number + ' for ' + inv.customerName + ' (' + fmtR(inv.total) + ', due ' + inv.dueAt + ')' });
      return { result: { invoice: presentInvoice(s, inv, today) }, entityType: 'invoice', action: 'create' };
    });
  }

  function setInvoiceStatus(actor, input = {}) {
    return mutate(actor, (s) => {
      const id = text(input.id, 'id', { required: true, max: 20 });
      const inv = findOrFail(s.invoices, id, 'Invoice');
      const status = oneOf(input.status, INVOICE_STATUSES, 'status');
      const today = dateStrOf();
      if (status === inv.status) {
        return { result: { invoice: presentInvoice(s, inv, today), ledgerEntry: null, changed: false }, entityType: 'invoice', action: 'noop' };
      }
      const display = customerNameFor(s, inv) || 'Customer';
      let ledgerEntry = null;
      if (status === 'paid') {
        inv.status = 'paid';
        inv.paidAt = isoNow();
        ledgerEntry = s.ledger.find((e) => e.invoiceId === inv.id) || null;
        if (!ledgerEntry) {
          ledgerEntry = {
            id: nextId(s, 'ledger'),
            date: today,
            type: 'income',
            category: 'Sales',
            description: 'Invoice ' + inv.number + ' — ' + display,
            amount: inv.total,
            reference: inv.number,
            invoiceId: inv.id,
            createdAt: isoNow(),
            updatedAt: isoNow(),
          };
          s.ledger.push(ledgerEntry);
        }
        inv.ledgerEntryId = ledgerEntry.id;
        logActivity(s, { actor, action: 'invoice.paid', entityType: 'invoice', entityId: inv.id, summary: 'Marked invoice ' + inv.number + ' paid (' + fmtR(inv.total) + ') and recorded the income' });
      } else {
        if (inv.status === 'paid') {
          const before = s.ledger.length;
          s.ledger = s.ledger.filter((e) => e.invoiceId !== inv.id);
          ledgerEntry = null;
          inv.paidAt = null;
          inv.ledgerEntryId = null;
          if (s.ledger.length !== before) s.counters.ledger = Number.isFinite(s.counters.ledger) ? s.counters.ledger : 1000;
        }
        inv.status = status;
        logActivity(s, { actor, action: 'invoice.status', entityType: 'invoice', entityId: inv.id, summary: 'Invoice ' + inv.number + ' for ' + display + ' marked ' + status });
      }
      inv.updatedAt = isoNow();
      return {
        result: { invoice: presentInvoice(s, inv, today), ledgerEntry: ledgerEntry ? { ...ledgerEntry } : null, changed: true },
        entityType: 'invoice',
        action: status,
      };
    });
  }

  function recordLedgerEntry(actor, input = {}) {
    return mutate(actor, (s) => {
      const id = optionalText(input.id, 'id', 20);
      if (id) {
        const e = findOrFail(s.ledger, id, 'Ledger entry');
        if (input.type !== undefined) e.type = oneOf(input.type, ['income', 'expense'], 'type');
        if (input.category !== undefined) e.category = text(input.category, 'category', { max: 60 }) || 'General';
        if (input.description !== undefined) e.description = text(input.description, 'description', { required: true, max: 240 });
        if (input.amount !== undefined) e.amount = money(input.amount, 'amount');
        if (input.date !== undefined) e.date = dateOnly(input.date, 'date', { required: true });
        if (input.reference !== undefined) e.reference = text(input.reference, 'reference', { max: 80 });
        e.updatedAt = isoNow();
        if (e.invoiceId) {
          const inv = s.invoices.find((i) => i.id === e.invoiceId);
          if (inv) {
            logActivity(s, { actor, action: 'ledger.update', entityType: 'ledger', entityId: e.id, summary: 'Updated the bookkeeping entry linked to invoice ' + inv.number + ' (' + fmtR(e.amount) + ')' });
            return { result: { entry: { ...e } }, entityType: 'ledger', action: 'update' };
          }
        }
        logActivity(s, { actor, action: 'ledger.update', entityType: 'ledger', entityId: e.id, summary: 'Updated ledger entry ' + e.id + ' — ' + e.description + ' (' + fmtR(e.amount) + ')' });
        return { result: { entry: { ...e } }, entityType: 'ledger', action: 'update' };
      }
      const type = oneOf(input.type, ['income', 'expense'], 'type');
      const e = {
        id: nextId(s, 'ledger'),
        date: dateOnly(input.date, 'date') || dateStrOf(),
        type,
        category: text(input.category, 'category', { max: 60 }) || 'General',
        description: text(input.description, 'description', { required: true, max: 240 }),
        amount: money(input.amount, 'amount'),
        reference: text(input.reference, 'reference', { max: 80 }),
        invoiceId: null,
        createdAt: isoNow(),
        updatedAt: isoNow(),
      };
      s.ledger.push(e);
      logActivity(s, { actor, action: 'ledger.create', entityType: 'ledger', entityId: e.id, summary: 'Recorded ' + e.type + ' ' + fmtR(e.amount) + ' — ' + e.description + ' (' + e.id + ')' });
      return { result: { entry: { ...e } }, entityType: 'ledger', action: 'create' };
    });
  }

  function saveInventoryItem(actor, input = {}) {
    return mutate(actor, (s) => {
      const id = optionalText(input.id, 'id', 20);
      if (id) {
        const it = findOrFail(s.inventory, id, 'Inventory item');
        if (input.name !== undefined) it.name = text(input.name, 'name', { required: true, max: 100 });
        if (input.sku !== undefined) it.sku = text(input.sku, 'sku', { max: 40 });
        if (input.category !== undefined) it.category = text(input.category, 'category', { max: 60 });
        if (input.quantity !== undefined) it.quantity = round(num(input.quantity, 'quantity', { min: 0, max: 1e9 }), 3);
        if (input.unit !== undefined) it.unit = text(input.unit, 'unit', { max: 20 }) || 'units';
        if (input.reorderLevel !== undefined) it.reorderLevel = round(num(input.reorderLevel, 'reorderLevel', { min: 0, max: 1e9 }), 3);
        if (input.costPrice !== undefined) it.costPrice = money(input.costPrice, 'costPrice', { allowZero: true, required: false });
        if (input.sellPrice !== undefined) it.sellPrice = money(input.sellPrice, 'sellPrice', { allowZero: true, required: false });
        it.updatedAt = isoNow();
        logActivity(s, { actor, action: 'inventory.update', entityType: 'inventory', entityId: it.id, summary: 'Updated stock item ' + it.id + ' — ' + it.name + ' (' + it.quantity + ' ' + it.unit + ')' });
        return { result: { item: publicInventory(it) }, entityType: 'inventory', action: 'update' };
      }
      const name = text(input.name, 'name', { required: true, max: 100 });
      const sku = text(input.sku, 'sku', { max: 40 });
      const category = text(input.category, 'category', { max: 60 });
      const quantity = round(num(input.quantity === undefined || input.quantity === '' ? 0 : input.quantity, 'quantity', { min: 0, max: 1e9 }), 3);
      const unit = text(input.unit, 'unit', { max: 20 }) || 'units';
      const reorderLevel = round(num(input.reorderLevel === undefined || input.reorderLevel === '' ? 0 : input.reorderLevel, 'reorderLevel', { min: 0, max: 1e9 }), 3);
      const costPrice = money(input.costPrice, 'costPrice', { allowZero: true, required: false });
      const sellPrice = money(input.sellPrice, 'sellPrice', { allowZero: true, required: false });
      const it = { id: nextId(s, 'inventory'), sku, name, category, quantity, unit, reorderLevel, costPrice, sellPrice, createdAt: isoNow(), updatedAt: isoNow() };
      s.inventory.push(it);
      logActivity(s, { actor, action: 'inventory.create', entityType: 'inventory', entityId: it.id, summary: 'Added stock item ' + it.id + ' — ' + it.name + ' (' + it.quantity + ' ' + it.unit + ')' });
      return { result: { item: publicInventory(it) }, entityType: 'inventory', action: 'create' };
    });
  }

  function adjustStock(actor, input = {}) {
    return mutate(actor, (s) => {
      const id = optionalText(input.id, 'id', 20);
      const name = text(input.name, 'name', { max: 100 });
      let it = null;
      if (id) it = findOrFail(s.inventory, id, 'Inventory item');
      else if (name) {
        const lower = name.toLowerCase();
        it = s.inventory.find((x) => x.name.toLowerCase() === lower) || null;
        if (!it) fail('No stock item named "' + name + '" was found. Use list_inventory to see item names and IDs.');
      } else fail('Pass the item id or name to adjust stock.');
      const change = round(num(input.change, 'change', { min: -1e9, max: 1e9 }), 3);
      if (change === 0) fail('change must not be zero.');
      const next = round(Number(it.quantity) + change, 3);
      if (next < 0) fail('Stock for ' + it.name + ' would become negative (' + next + '). It has ' + it.quantity + ' ' + it.unit + ' on hand.');
      it.quantity = next;
      it.updatedAt = isoNow();
      const reason = text(input.reason, 'reason', { max: 160 });
      logActivity(s, { actor, action: 'inventory.adjust', entityType: 'inventory', entityId: it.id, summary: 'Stock ' + (change > 0 ? '+' : '') + change + ' ' + it.unit + ' for ' + it.name + (reason ? ' (' + reason + ')' : '') + ' → ' + next + ' on hand' });
      return { result: { item: publicInventory(it) }, entityType: 'inventory', action: 'adjust' };
    });
  }

  function saveFollowup(actor, input = {}) {
    return mutate(actor, (s) => {
      const id = optionalText(input.id, 'id', 20);
      if (id) {
        const f = findOrFail(s.followups, id, 'Follow-up');
        if (input.title !== undefined) f.title = text(input.title, 'title', { required: true, max: 140 });
        if (input.customerName !== undefined || input.customerId !== undefined) applyCustomerRef(s, f, input);
        if (input.dueDate !== undefined) f.dueDate = dateOnly(input.dueDate, 'dueDate');
        if (input.priority !== undefined) f.priority = oneOf(input.priority, PRIORITIES, 'priority');
        if (input.notes !== undefined) f.notes = text(input.notes, 'notes', { max: 1000 });
        f.updatedAt = isoNow();
        const today = dateStrOf();
        logActivity(s, { actor, action: 'followup.update', entityType: 'followup', entityId: f.id, summary: 'Updated follow-up ' + f.id + ' — ' + f.title + (f.dueDate ? ' (due ' + f.dueDate + ')' : '') });
        return { result: { followup: presentFollowup(s, f, today) }, entityType: 'followup', action: 'update' };
      }
      const title = text(input.title, 'title', { required: true, max: 140 });
      const dueDate = dateOnly(input.dueDate, 'dueDate');
      const priority = oneOf(input.priority, PRIORITIES, 'priority', { fallback: 'medium' });
      const notes = text(input.notes, 'notes', { max: 1000 });
      const ref = { customerId: null, customerName: '' };
      applyCustomerRef(s, ref, input);
      const f = { id: nextId(s, 'followup'), title, customerId: ref.customerId, customerName: ref.customerName, dueDate, priority, status: 'open', notes, createdAt: isoNow(), updatedAt: isoNow(), completedAt: null };
      s.followups.push(f);
      const today = dateStrOf();
      logActivity(s, { actor, action: 'followup.create', entityType: 'followup', entityId: f.id, summary: 'Added follow-up ' + f.id + ' — ' + f.title + (f.dueDate ? ' (due ' + f.dueDate + ')' : '') });
      return { result: { followup: presentFollowup(s, f, today) }, entityType: 'followup', action: 'create' };
    });
  }

  function completeFollowup(actor, input = {}) {
    return mutate(actor, (s) => {
      const id = text(input.id, 'id', { required: true, max: 20 });
      const f = findOrFail(s.followups, id, 'Follow-up');
      const done = bool(input.done, true);
      const nextStatus = done ? 'done' : 'open';
      if (f.status !== nextStatus) {
        f.status = nextStatus;
        f.completedAt = done ? isoNow() : null;
        f.updatedAt = isoNow();
        logActivity(s, { actor, action: done ? 'followup.done' : 'followup.reopen', entityType: 'followup', entityId: f.id, summary: (done ? 'Completed' : 'Reopened') + ' follow-up ' + f.id + ' — ' + f.title });
      }
      return { result: { followup: presentFollowup(s, f, dateStrOf()) }, entityType: 'followup', action: nextStatus };
    });
  }

  function deleteRecord(actor, input = {}) {
    return mutate(actor, (s) => {
      const type = oneOf(input.type, ['customer', 'message', 'booking', 'quote', 'invoice', 'ledger', 'inventory', 'followup'], 'type');
      const id = text(input.id, 'id', { required: true, max: 20 });
      let summary = '';
      if (type === 'customer') {
        const c = findOrFail(s.customers, id, 'Customer');
        for (const list of [s.messages, s.quotes, s.invoices, s.bookings, s.followups]) {
          for (const r of list) if (r.customerId === c.id) r.customerId = null;
        }
        s.customers = s.customers.filter((x) => x.id !== c.id);
        summary = 'Deleted customer ' + c.id + ' — ' + c.name;
      } else if (type === 'message') {
        const m = findOrFail(s.messages, id, 'Message');
        s.messages = s.messages.filter((x) => x.id !== m.id);
        summary = 'Deleted ' + m.channel + ' ' + m.direction + ' with ' + m.contact + ' (' + m.id + ')';
      } else if (type === 'booking') {
        const b = findOrFail(s.bookings, id, 'Booking');
        s.bookings = s.bookings.filter((x) => x.id !== b.id);
        summary = 'Deleted booking ' + b.id + ' — ' + b.title;
      } else if (type === 'quote') {
        const q = findOrFail(s.quotes, id, 'Quote');
        for (const inv of s.invoices) if (inv.quoteId === q.id) inv.quoteId = null;
        s.quotes = s.quotes.filter((x) => x.id !== q.id);
        summary = 'Deleted quote ' + q.number + ' for ' + (customerNameFor(s, q) || 'customer');
      } else if (type === 'invoice') {
        const inv = findOrFail(s.invoices, id, 'Invoice');
        const hadLedger = s.ledger.some((e) => e.invoiceId === inv.id);
        s.ledger = s.ledger.filter((e) => e.invoiceId !== inv.id);
        s.invoices = s.invoices.filter((x) => x.id !== inv.id);
        summary = 'Deleted invoice ' + inv.number + ' for ' + (customerNameFor(s, inv) || 'customer') + (hadLedger ? ' and its bookkeeping entry' : '');
      } else if (type === 'ledger') {
        const e = findOrFail(s.ledger, id, 'Ledger entry');
        if (e.invoiceId) {
          const inv = s.invoices.find((i) => i.id === e.invoiceId);
          if (inv) inv.ledgerEntryId = null;
        }
        s.ledger = s.ledger.filter((x) => x.id !== e.id);
        summary = 'Deleted ledger entry ' + e.id + ' — ' + e.description + ' (' + fmtR(e.amount) + ')';
      } else if (type === 'inventory') {
        const it = findOrFail(s.inventory, id, 'Inventory item');
        s.inventory = s.inventory.filter((x) => x.id !== it.id);
        summary = 'Deleted stock item ' + it.id + ' — ' + it.name;
      } else {
        const f = findOrFail(s.followups, id, 'Follow-up');
        s.followups = s.followups.filter((x) => x.id !== f.id);
        summary = 'Deleted follow-up ' + f.id + ' — ' + f.title;
      }
      logActivity(s, { actor, action: 'record.delete', entityType: type, entityId: id, summary });
      return { result: { deleted: { type, id } }, entityType: type, action: 'delete' };
    });
  }

  return {
    // reads
    snapshot,
    overview,
    search,
    listCustomers,
    listMessages,
    listBookings,
    listQuotes,
    listInvoices,
    listLedger,
    listInventory,
    listFollowups,
    // writes
    saveCustomer,
    logMessage,
    updateMessage,
    saveBooking,
    setBookingStatus,
    saveQuote,
    setQuoteStatus,
    saveInvoice,
    setInvoiceStatus,
    recordLedgerEntry,
    saveInventoryItem,
    adjustStock,
    saveFollowup,
    completeFollowup,
    deleteRecord,
  };
}
