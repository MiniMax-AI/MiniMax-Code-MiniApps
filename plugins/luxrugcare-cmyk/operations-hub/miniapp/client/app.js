import { SPEECH_AUDIO_FORMAT, startSpeechCapture } from './audio-capture.js';

const host = window.miniapp;
const $ = (id) => document.getElementById(id);

const LS_VIEW = 'opshub.view';
const LS_SPEAK = 'opshub.speak';
const SS_CHAT = 'opshub.chat.v1';

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DOW_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const CHANNEL_LABEL = { email: 'Email', whatsapp: 'WhatsApp', call: 'Call', sms: 'SMS' };
const BOOKING_STATUS_LABEL = { scheduled: 'Scheduled', confirmed: 'Confirmed', completed: 'Completed', cancelled: 'Cancelled' };

const SUGGESTIONS = [
  'What needs my attention today?',
  'Log an expense of R450 for fuel',
  'Log an email from Thabo asking for a quote on 20 units',
  'Add a follow-up to call Mrs Naidoo tomorrow',
];

const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'inbox', label: 'Inbox', badge: (snap) => snap.summary.kpis.needsReply, badgeLabel: 'need a reply' },
  { id: 'calendar', label: 'Calendar' },
  { id: 'customers', label: 'Customers' },
  { id: 'quotes', label: 'Quotes' },
  { id: 'invoices', label: 'Invoices', badge: (snap) => snap.summary.kpis.overdueCount, badgeLabel: 'overdue', tone: 'danger' },
  { id: 'books', label: 'Books' },
  { id: 'stock', label: 'Stock', badge: (snap) => snap.summary.kpis.lowStockCount, badgeLabel: 'low on stock' },
  { id: 'followups', label: 'Follow-ups', badge: (snap) => snap.summary.kpis.dueFollowups, badgeLabel: 'due' },
];

const QUICK_ENDPOINTS = { customer: 'customers', followup: 'followups', ledger: 'ledger', inventory: 'inventory' };
const QUICK_SUCCESS = {
  customer: 'Customer saved.',
  followup: 'Follow-up saved.',
  ledger: 'Bookkeeping entry saved.',
  inventory: 'Stock item saved.',
};

const TOOL_LABELS = {
  get_overview: 'Reading the dashboard',
  search_records: 'Searching records',
  list_customers: 'Checking customers',
  list_messages: 'Checking the inbox',
  list_bookings: 'Checking the calendar',
  list_quotes: 'Checking quotes',
  list_invoices: 'Checking invoices',
  list_ledger: 'Checking the books',
  list_inventory: 'Checking stock',
  list_followups: 'Checking follow-ups',
  save_customer: 'Saving the customer',
  log_message: 'Logging the message',
  update_message: 'Updating the message',
  save_booking: 'Saving the booking',
  set_booking_status: 'Updating the booking',
  save_quote: 'Saving the quote',
  set_quote_status: 'Updating the quote',
  save_invoice: 'Saving the invoice',
  set_invoice_status: 'Updating the invoice',
  record_ledger_entry: 'Recording the entry',
  save_inventory_item: 'Saving the stock item',
  adjust_stock: 'Adjusting stock',
  save_followup: 'Saving the follow-up',
  complete_followup: 'Updating the follow-up',
};

const ICON_PATHS = {
  check: '<path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  cross: '<path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  spin: '<circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-dasharray="20 14" stroke-linecap="round"/>',
  chevron: '<path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  shield: '<path d="M8 1.8l5 1.9v3.9c0 3.1-2 5.3-5 6.6-3-1.3-5-3.5-5-6.6V3.7l5-1.9z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>',
};

function icon(name, size = 12, extraClass = '') {
  const cls = 'icon' + (extraClass ? ' ' + extraClass : '');
  return '<svg class="' + cls + '" viewBox="0 0 16 16" width="' + size + '" height="' + size + '" aria-hidden="true">' + ICON_PATHS[name] + '</svg>';
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const state = {
  loading: true,
  snapshot: null,
  loadError: null,
  live: 'connecting',
  view: 'overview',
  inboxFilter: 'all',
  followupFilter: 'open',
  agentAvailable: false,
  speechAvailable: false,
  speakSupported: false,
  speakReplies: false,
  thread: [],
  rootSessionId: null,
  pending: null,
  agentBusy: false,
  activeRequestId: null,
  pendingSubmitting: false,
  speechPhase: 'idle',
  handsFree: false,
  voiceNotice: '',
  voiceNoticeKind: 'info',
  confirmingDelete: null,
};

let eventSource = null;
let idSeq = 0;
const nextLocalId = () => 'e' + Date.now().toString(36) + '-' + (idSeq += 1);
let toastTimer = null;

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ESC_MAP[ch]);

function readLocal(key) {
  try {
    return window.localStorage.getItem(key);
  } catch (error) {
    return null;
  }
}

function writeLocal(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch (error) {
    /* storage unavailable */
  }
}

function money(n) {
  const v = Number(n) || 0;
  const frac = Math.abs(v % 1) > 0.004;
  const body = Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: frac ? 2 : 0, maximumFractionDigits: 2 });
  return (v < 0 ? '-R ' : 'R ') + body;
}

function signedMoney(n) {
  const v = Number(n) || 0;
  const body = Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: Math.abs(v % 1) > 0.004 ? 2 : 0, maximumFractionDigits: 2 });
  return (v > 0 ? '+' : v < 0 ? '-' : '') + 'R ' + body;
}

function compactMoney(n) {
  const abs = Math.abs(Number(n) || 0);
  if (abs >= 1000000) return 'R ' + Math.round((abs / 1000000) * 10) / 10 + 'm';
  if (abs >= 1000) return 'R ' + Math.round((abs / 1000) * 10) / 10 + 'k';
  return 'R ' + Math.round(abs);
}

function parseDateOnly(ds) {
  const parts = String(ds || '').split('-').map(Number);
  return new Date(parts[0] || 1970, (parts[1] || 1) - 1, parts[2] || 1);
}

function dateStrOf(d) {
  const pad = (x) => String(x).padStart(2, '0');
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

function isValidDateStr(ds) {
  return typeof ds === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(ds);
}

function dayDiff(ds, today) {
  return Math.round((parseDateOnly(ds).getTime() - parseDateOnly(today).getTime()) / 86400000);
}

function fmtDayLabel(ds, today) {
  if (!ds) return '';
  if (ds === today) return 'Today';
  const diff = dayDiff(ds, today);
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  const d = parseDateOnly(ds);
  const sameYear = d.getFullYear() === parseDateOnly(today).getFullYear();
  return DOW_SHORT[d.getDay()] + ' ' + d.getDate() + ' ' + MONTHS_SHORT[d.getMonth()] + (sameYear ? '' : ' ' + d.getFullYear());
}

function fmtDayShort(ds, today) {
  if (!ds) return '';
  if (ds === today) return 'Today';
  const diff = dayDiff(ds, today);
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  const d = parseDateOnly(ds);
  return DOW_SHORT[d.getDay()] + ' ' + d.getDate();
}

function fmtDateShort(ds) {
  if (!isValidDateStr(ds)) return '';
  const d = parseDateOnly(ds);
  const todayYear = new Date().getFullYear();
  return d.getDate() + ' ' + MONTHS_SHORT[d.getMonth()] + (d.getFullYear() === todayYear ? '' : ' ' + d.getFullYear());
}

function fmtFullDate(ds) {
  if (!isValidDateStr(ds)) return '';
  const d = parseDateOnly(ds);
  return DOW_SHORT[d.getDay()] + ' ' + d.getDate() + ' ' + MONTHS_SHORT[d.getMonth()] + ' ' + d.getFullYear();
}

function stampDate(stamp) {
  return String(stamp || '').slice(0, 10);
}

function stampTime(stamp) {
  return String(stamp || '').slice(11, 16);
}

function timeRange(b) {
  const start = stampTime(b.startsAt);
  const end = b.endsAt && stampDate(b.endsAt) === stampDate(b.startsAt) ? stampTime(b.endsAt) : '';
  return end && end !== start ? start + '–' + end : start;
}

function isoDateLocal(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : dateStrOf(d);
}

function relTime(iso) {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const diff = Math.round((Date.now() - t) / 1000);
  if (diff < 45) return 'just now';
  if (diff < 3600) return Math.max(1, Math.round(diff / 60)) + ' min ago';
  if (diff < 86400) return Math.round(diff / 3600) + ' h ago';
  if (diff < 172800) return 'yesterday';
  const d = new Date(t);
  return d.getDate() + ' ' + MONTHS_SHORT[d.getMonth()];
}

function fmtQty(n) {
  const v = Number(n) || 0;
  return Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000);
}

function pill(label, tone) {
  return '<span class="pill"' + (tone ? ' data-tone="' + esc(tone) + '"' : '') + '>' + esc(label) + '</span>';
}

function signal(label, value) {
  return '<div class="signal"><span class="signal-label">' + esc(label) + '</span><span class="signal-value">' + esc(value) + '</span></div>';
}

function cardHead(title, meta) {
  return '<div class="card-head"><h2>' + esc(title) + '</h2>' + (meta ? '<span class="meta">' + esc(meta) + '</span>' : '') + '</div>';
}

function emptyState(title, hint) {
  return '<div class="empty"><strong>' + esc(title) + '</strong>' + (hint ? '<span>' + esc(hint) + '</span>' : '') + '</div>';
}

function field(id, label, control, opts = {}) {
  return '<div class="field' + (opts.full ? ' full' : '') + '"><label for="' + esc(id) + '">' + esc(label) + '</label>' + control + (opts.hint ? '<span class="field-hint">' + esc(opts.hint) + '</span>' : '') + '</div>';
}

function quickAdd(kind, summaryLabel, submitLabel, fieldsHtml) {
  return '<details class="quick-add"><summary>' + esc(summaryLabel) + '</summary><form class="form" data-form="' + esc(kind) + '" novalidate><p class="form-error" role="alert" hidden></p>' + fieldsHtml + '<div class="form-actions"><button type="submit" class="btn btn-primary btn-small">' + esc(submitLabel) + '</button><button type="reset" class="btn btn-secondary btn-small">Clear</button></div></form></details>';
}

const RESOURCE_BY_TYPE = { customer: 'customers', message: 'messages', booking: 'bookings', quote: 'quotes', invoice: 'invoices', ledger: 'ledger', inventory: 'inventory', followup: 'followups' };

function deleteControl(type, id, label) {
  const c = state.confirmingDelete;
  if (c && c.type === type && c.id === id) {
    return '<button type="button" class="btn btn-danger btn-small" data-action="delete-confirm" data-type="' + esc(type) + '" data-id="' + esc(id) + '" aria-label="Confirm deleting ' + esc(label) + '">Confirm delete</button><button type="button" class="btn btn-secondary btn-small" data-action="delete-cancel">Cancel</button>';
  }
  return '<button type="button" class="btn btn-quiet btn-small btn-danger-quiet" data-action="delete-ask" data-type="' + esc(type) + '" data-id="' + esc(id) + '" aria-label="Delete ' + esc(label) + '">Delete</button>';
}

function toolLabel(name) {
  const rawName = String(name || '');
  const base = rawName.includes('__') ? rawName.split('__').pop() : rawName;
  return TOOL_LABELS[base] || 'Using ' + base.replace(/_/g, ' ');
}

// ---------------------------------------------------------------------------
// Toasts
// ---------------------------------------------------------------------------

function showToast(message, kind = 'info') {
  const el = $('toast');
  if (!el) return;
  el.textContent = message;
  el.dataset.kind = kind;
  el.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, kind === 'error' ? 5200 : 3200);
}

// ---------------------------------------------------------------------------
// HTTP + snapshot sync
// ---------------------------------------------------------------------------

async function apiPost(path, body) {
  let res;
  try {
    res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
  } catch (error) {
    throw new Error('Could not reach the dashboard service. Check that the app is still running and try again.');
  }
  let data = null;
  try {
    data = await res.json();
  } catch (error) {
    data = null;
  }
  if (!res.ok) throw new Error((data && data.error) || 'The request failed (' + res.status + ').');
  return data;
}

let refreshInFlight = null;

async function refreshSnapshot() {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async () => {
    try {
      const res = await fetch('/api/snapshot', { headers: { accept: 'application/json' }, cache: 'no-store' });
      let data = null;
      try {
        data = await res.json();
      } catch (error) {
        data = null;
      }
      if (!res.ok) {
        state.loading = false;
        if (!state.snapshot) {
          state.loadError = (data && data.error) || 'The dashboard could not be loaded (' + res.status + ').';
          renderAll();
        } else {
          showToast('Refresh failed: ' + ((data && data.error) || 'the dashboard service did not respond.'), 'error');
        }
        return;
      }
      state.loading = false;
      applySnapshot(data);
    } catch (error) {
      if (!state.snapshot) {
        state.loading = false;
        state.loadError = 'Could not reach the dashboard service. Check that the app is still running, then try again.';
        renderAll();
      } else {
        setLive('reconnecting');
      }
    }
  })().finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}

function applySnapshot(snap, force = false) {
  if (!snap || typeof snap !== 'object' || !snap.data || !snap.summary) return;
  if (!force && state.snapshot && state.snapshot.revision === snap.revision) return;
  state.snapshot = snap;
  state.loading = false;
  state.loadError = null;
  renderSync();
  renderTabs();
  renderView();
  updateComposer();
  const banner = $('storage-banner');
  if (banner) {
    banner.hidden = true;
    banner.textContent = '';
  }
}

function setLive(mode) {
  if (state.live === mode) return;
  state.live = mode;
  renderSync();
}

function renderSync() {
  const pillEl = $('sync-pill');
  const labelEl = $('sync-label');
  if (!pillEl || !labelEl) return;
  const labels = { connecting: 'Connecting…', live: 'Live', reconnecting: 'Reconnecting…', offline: 'Offline' };
  pillEl.dataset.state = state.live;
  labelEl.textContent = labels[state.live] || state.live;
}

function connectEvents() {
  if (!('EventSource' in window)) {
    setLive('offline');
    return;
  }
  try {
    eventSource = new EventSource('/api/events');
  } catch (error) {
    setLive('offline');
    return;
  }
  let debounce = null;
  const ping = () => {
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(() => {
      debounce = null;
      void refreshSnapshot();
    }, 120);
  };
  eventSource.addEventListener('hello', () => {
    setLive('live');
    ping();
  });
  eventSource.addEventListener('change', () => {
    setLive('live');
    ping();
  });
  eventSource.onopen = () => setLive('live');
  eventSource.onerror = () => setLive('reconnecting');
}

// ---------------------------------------------------------------------------
// Theme
// ---------------------------------------------------------------------------

function initTheme() {
  const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  let hostThemeActive = false;
  const apply = (theme) => {
    if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
  };
  if (mq) {
    apply(mq.matches ? 'dark' : 'light');
    const onChange = (event) => {
      if (!hostThemeActive) apply(event.matches ? 'dark' : 'light');
    };
    if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onChange);
    else if (typeof mq.addListener === 'function') mq.addListener(onChange);
  }
  try {
    const ui = host && host.host && host.host.ui;
    if (ui && typeof ui.subscribe === 'function') {
      const subscription = ui.subscribe(
        (prefs) => {
          if (prefs && (prefs.theme === 'light' || prefs.theme === 'dark')) {
            hostThemeActive = true;
            apply(prefs.theme);
          }
        },
        { onError: () => undefined },
      );
      window.addEventListener('pagehide', () => subscription && subscription.dispose && subscription.dispose(), { once: true });
    }
  } catch (error) {
    /* Host preferences unavailable: keep the media-query theme */
  }
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

function niceCeil(value) {
  if (value <= 0) return 1;
  const mag = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 2.5, 5, 10]) {
    if (mag * step >= value) return mag * step;
  }
  return mag * 10;
}

function chartHtml(cashflow) {
  const list = Array.isArray(cashflow) && cashflow.length ? cashflow : [];
  const maxVal = list.reduce((max, m) => Math.max(max, Number(m.income) || 0, Number(m.expense) || 0), 0);
  if (!list.length || maxVal <= 0) {
    return emptyState('No money recorded yet', 'Log income or an expense in the chat — for example “Log an expense of R450 for fuel” — and the last six months will chart here.');
  }
  const W = 560;
  const H = 190;
  const left = 44;
  const right = 8;
  const top = 12;
  const bottom = 26;
  const plotW = W - left - right;
  const plotH = H - top - bottom;
  const groupW = plotW / list.length;
  const barW = Math.max(8, Math.min(18, Math.round(groupW * 0.24)));
  let svg = '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Cash flow for the last six months: income and expenses in rand">';
  for (const frac of [0, 0.5, 1]) {
    const y = top + plotH - frac * plotH;
    svg += '<line x1="' + left + '" y1="' + y + '" x2="' + (W - right) + '" y2="' + y + '" stroke="var(--mcode-chart-grid)" stroke-width="1"/>';
    svg += '<text x="' + (left - 6) + '" y="' + (y + 3.5) + '" text-anchor="end" font-size="10" fill="var(--mcode-text-muted)">' + esc(compactMoney(niceMaxValue(niceCeil(maxVal)) * frac)) + '</text>';
  }
  list.forEach((m, index) => {
    const cx = left + groupW * index + groupW / 2;
    const incH = ((Number(m.income) || 0) / niceCeil(maxVal)) * plotH;
    const expH = ((Number(m.expense) || 0) / niceCeil(maxVal)) * plotH;
    if ((Number(m.income) || 0) > 0) {
      svg += '<rect x="' + (cx - barW - 1.5) + '" y="' + (top + plotH - incH) + '" width="' + barW + '" height="' + Math.max(2, incH) + '" rx="3" fill="var(--mcode-chart-1)"><title>' + esc(m.label + ' income: ' + money(m.income)) + '</title></rect>';
    }
    if ((Number(m.expense) || 0) > 0) {
      svg += '<rect x="' + (cx + 1.5) + '" y="' + (top + plotH - expH) + '" width="' + barW + '" height="' + Math.max(2, expH) + '" rx="3" fill="var(--mcode-chart-2)"><title>' + esc(m.label + ' expenses: ' + money(m.expense)) + '</title></rect>';
    }
    const isCurrent = index === list.length - 1;
    svg += '<text x="' + cx + '" y="' + (H - 7) + '" text-anchor="middle" font-size="11" fill="' + (isCurrent ? 'var(--mcode-text)' : 'var(--mcode-text-muted)') + '">' + esc(m.label) + '</text>';
  });
  svg += '</svg>';
  const legend = '<div class="chart-legend"><span><span class="legend-swatch swatch-income" aria-hidden="true"></span>Income</span><span><span class="legend-swatch swatch-expense" aria-hidden="true"></span>Expenses</span></div>';
  const cur = list[list.length - 1];
  const summary = '<div class="chart-summary"><span>This month: <strong>' + esc(money(cur.income)) + '</strong> in · <strong>' + esc(money(cur.expense)) + '</strong> out</span><span>Six-month total: <strong>' + esc(money(list.reduce((s, m) => s + (Number(m.income) || 0), 0))) + '</strong> in · <strong>' + esc(money(list.reduce((s, m) => s + (Number(m.expense) || 0), 0))) + '</strong> out</span></div>';
  const table = '<table class="sr-only"><caption>Cash flow, last six months</caption><thead><tr><th scope="col">Month</th><th scope="col">Income</th><th scope="col">Expenses</th></tr></thead><tbody>' + list.map((m) => '<tr><td>' + esc(m.month) + '</td><td>' + esc(money(m.income)) + '</td><td>' + esc(money(m.expense)) + '</td></tr>').join('') + '</tbody></table>';
  return svg + legend + summary + table;
}

function niceMaxValue(niceMax) {
  return niceMax;
}

function viewOverview(snap) {
  const sm = snap.summary;
  const k = sm.kpis;
  const today = snap.today;
  const kpiCards = [
    ['Net this month', money(k.netMonth), k.incomeMonth || k.expenseMonth ? money(k.incomeMonth) + ' in · ' + money(k.expenseMonth) + ' out' : 'No income or expenses yet', k.netMonth < 0 ? 'danger' : ''],
    ['Unpaid invoices', money(k.unpaidTotal), k.unpaidCount ? k.unpaidCount + (k.unpaidCount === 1 ? ' invoice' : ' invoices') + ' awaiting payment' + (k.overdueCount ? ' · ' + k.overdueCount + ' overdue' : '') : 'Nothing outstanding', k.overdueCount ? 'danger' : ''],
    ['Inbox to answer', String(k.needsReply), k.needsReply ? 'New inbound messages' : 'All caught up', ''],
    ['Follow-ups due', String(k.followupsDue), k.openFollowups ? k.openFollowups + ' open in total' : 'None open', k.followupsDue ? 'warning' : ''],
  ]
    .map(([label, value, sub, tone]) => '<article class="kpi"' + (tone ? ' data-tone="' + tone + '"' : '') + '><p class="kpi-label">' + esc(label) + '</p><p class="kpi-value">' + esc(value) + '</p><p class="kpi-sub">' + esc(sub) + '</p></article>')
    .join('');

  const signals = '<section class="signals" aria-label="At a glance">' + signal('Bookings today', String(k.bookingsToday)) + signal('Open quotes', k.openQuotesCount ? k.openQuotesCount + ' · ' + money(k.openQuotesTotal) : 'None') + signal('Low stock items', String(k.lowStockCount)) + '</section>';

  let todayHtml = '';
  if (sm.todayBookings.length) {
    todayHtml += '<p class="eyebrow">Bookings today</p><ul class="simple-list">' + sm.todayBookings.slice(0, 4).map((b) => {
      const sub = [b.customerDisplay, b.location].filter(Boolean).join(' · ');
      const tone = b.status === 'confirmed' ? 'success' : b.status === 'completed' ? '' : 'warning';
      return '<li><span class="time-col">' + esc(stampTime(b.startsAt)) + '</span><div class="item-main"><div class="item-title">' + esc(b.title) + '</div>' + (sub ? '<div class="small muted">' + esc(sub) + '</div>' : '') + '</div>' + pill(BOOKING_STATUS_LABEL[b.status] || b.status, tone) + '</li>';
    }).join('') + '</ul>';
  } else if (sm.upcomingBookings.length) {
    todayHtml += '<p class="eyebrow">Up next</p><ul class="simple-list">' + sm.upcomingBookings.slice(0, 3).map((b) => {
      const sub = [stampTime(b.startsAt), b.customerDisplay].filter(Boolean).join(' · ');
      return '<li><span class="time-col">' + esc(fmtDayShort(stampDate(b.startsAt), today)) + '</span><div class="item-main"><div class="item-title">' + esc(b.title) + '</div><div class="small muted">' + esc(sub) + '</div></div></li>';
    }).join('') + '</ul>';
  } else {
    todayHtml += '<p class="eyebrow">Bookings today</p><p class="muted small">No bookings today or coming up.</p>';
  }
  todayHtml += '<p class="eyebrow">Follow-ups due</p>';
  if (sm.dueFollowups.length) {
    todayHtml += '<ul class="simple-list">' + sm.dueFollowups.map((f) => {
      const sub = (f.overdue ? 'Overdue since ' + fmtDayShort(f.dueDate, today) : 'Due today') + (f.customerDisplay ? ' · ' + f.customerDisplay : '');
      return '<li><div class="due-row"><span class="due-title">' + esc(f.title) + '</span><span class="small muted">' + esc(sub) + '</span></div><button type="button" class="btn btn-secondary btn-small" data-action="followup-status" data-id="' + esc(f.id) + '" data-status="done" aria-label="Mark done: ' + esc(f.title) + '">Done</button></li>';
    }).join('') + '</ul>';
  } else {
    todayHtml += '<p class="muted small">Nothing due today.</p>';
  }

  let attentionHtml;
  if (sm.attention.length) {
    attentionHtml = '<ul class="attention">' + sm.attention.map((a) => '<li data-severity="' + esc(a.severity) + '"><button type="button" data-action="goto" data-view="' + esc(a.view) + '"><span class="marker" aria-hidden="true"></span><span class="att-text"><strong>' + esc(a.title) + '</strong><small>' + esc(a.detail) + '</small></span><span class="chev" aria-hidden="true">' + icon('chevron') + '</span></button></li>').join('') + '</ul>';
  } else {
    attentionHtml = '<div class="empty"><strong>You are all clear</strong><span>No messages waiting, overdue invoices, due follow-ups or low stock.</span></div>';
  }

  const activityHtml = snap.activity.length
    ? '<ol class="activity">' + snap.activity.slice(0, 6).map((a) => '<li><span class="act-text">' + esc(a.summary) + '</span><span class="when">' + esc((a.actor === 'assistant' ? 'Assistant' : a.actor === 'you' ? 'You' : 'System') + ' · ' + relTime(a.at)) + '</span></li>').join('') + '</ol>'
    : '<p class="muted small">Changes you or the assistant make will show up here.</p>';

  return [
    '<div class="view-head"><div><h2>Today at a glance</h2><p class="view-sub">' + esc(fmtFullDate(today)) + '</p></div></div>',
    '<section class="kpis" aria-label="Key numbers">' + kpiCards + '</section>',
    signals,
    '<div class="overview-grid">',
    '<section class="card span-all">' + cardHead('Cash flow', 'Last 6 months') + chartHtml(sm.cashflow) + '</section>',
    '<section class="card">' + cardHead('Today', fmtDateShort(today)) + todayHtml + '</section>',
    '<section class="card">' + cardHead('Needs attention', sm.attention.length ? sm.attention.length + (sm.attention.length === 1 ? ' item' : ' items') : '') + attentionHtml + '</section>',
    '<section class="card span-all">' + cardHead('Recent activity', '') + activityHtml + '</section>',
    '</div>',
  ].join('');
}

function messageCard(m, today) {
  const needs = m.direction === 'inbound' && m.status === 'new';
  const statusPill = needs ? pill('Needs reply', 'warning') : m.status === 'replied' ? pill('Replied', 'success') : m.status === 'archived' ? pill('Archived', '') : m.direction === 'outbound' ? pill('Sent', 'accent') : pill('Logged', '');
  const dir = m.direction === 'inbound' ? 'Inbound' : 'Outbound';
  const when = relTime(m.createdAt);
  const extras = [];
  if (m.channel === 'call' && typeof m.durationMinutes === 'number') extras.push(m.durationMinutes + ' min');
  if (m.subject) extras.push(m.subject);
  let actions = '';
  if (needs) actions += '<button type="button" class="btn btn-primary btn-small" data-action="msg-reply" data-id="' + esc(m.id) + '" aria-label="Mark ' + esc(CHANNEL_LABEL[m.channel] || m.channel) + ' from ' + esc(m.contact) + ' as replied">Mark replied</button>';
  if (m.status === 'archived') actions += '<button type="button" class="btn btn-secondary btn-small" data-action="msg-reopen" data-id="' + esc(m.id) + '">Reopen</button>';
  else actions += '<button type="button" class="btn btn-secondary btn-small" data-action="msg-archive" data-id="' + esc(m.id) + '">Archive</button>';
  return (
    '<article class="record" aria-label="' + esc((CHANNEL_LABEL[m.channel] || m.channel) + ' ' + dir.toLowerCase() + ' with ' + m.contact) + '">' +
    '<div class="record-top">' + pill(CHANNEL_LABEL[m.channel] || m.channel, '') + pill(dir, '') + statusPill + '<span class="record-title">' + esc(m.contact) + '</span>' + '<span class="record-meta">' + esc(m.id) + ' · ' + esc(when) + '</span></div>' +
    (extras.length ? '<p class="record-line">' + esc(extras.join(' · ')) + '</p>' : '') +
    '<p class="record-body">' + esc(m.body) + '</p>' +
    (m.replyText ? '<div class="reply-block"><span class="reply-label">Reply recorded' + (m.repliedAt ? ' · ' + esc(relTime(m.repliedAt)) : '') + '</span>' + esc(m.replyText) + '</div>' : '') +
    '<div class="record-actions">' + actions + deleteControl('message', m.id, 'message from ' + m.contact) + '</div>' +
    '</article>'
  );
}

function viewInbox(snap) {
  const today = snap.today;
  const all = snap.data.messages.slice().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const counts = {
    all: all.length,
    needs: all.filter((m) => m.direction === 'inbound' && m.status === 'new').length,
    replied: all.filter((m) => m.status === 'replied').length,
    archived: all.filter((m) => m.status === 'archived').length,
  };
  const filter = ['all', 'needs', 'replied', 'archived'].includes(state.inboxFilter) ? state.inboxFilter : 'all';
  const visible = all.filter((m) => (filter === 'all' ? true : filter === 'needs' ? m.direction === 'inbound' && m.status === 'new' : filter === 'replied' ? m.status === 'replied' : m.status === 'archived'));
  const filters = [['all', 'All', counts.all], ['needs', 'Needs reply', counts.needs], ['replied', 'Replied', counts.replied], ['archived', 'Archived', counts.archived]]
    .map(([key, label, count]) => '<button type="button" class="filter-btn" data-action="inbox-filter" data-filter="' + key + '" aria-pressed="' + (filter === key ? 'true' : 'false') + '">' + esc(label) + ' <span class="count">' + count + '</span></button>')
    .join('');
  const head = '<div class="view-head"><div><h2>Inbox</h2><p class="view-sub">Emails, WhatsApp messages, SMS and calls — and the replies you record.</p></div></div>';
  let body;
  if (!visible.length) {
    if (filter === 'all') body = emptyState('No messages yet', 'Say “Log an email from Thabo asking for a quote on 20 units” — or dictate it with Hold to talk.');
    else if (filter === 'needs') body = emptyState('Inbox zero', 'Nothing is waiting for a reply.');
    else if (filter === 'replied') body = emptyState('No replied messages yet', 'Replies you mark as handled are kept here.');
    else body = emptyState('Nothing archived', 'Archived messages are kept here.');
  } else {
    body = '<div class="record-list">' + visible.map((m) => messageCard(m, today)).join('') + '</div>';
  }
  return head + '<div class="filters" role="group" aria-label="Filter messages">' + filters + '</div>' + body;
}

function bookingCard(b, today) {
  const d = parseDateOnly(stampDate(b.startsAt));
  const isToday = stampDate(b.startsAt) === today;
  const tone = { scheduled: 'warning', confirmed: 'success', completed: '', cancelled: 'danger' }[b.status] || '';
  const dateBlock = '<span class="date-block" data-today="' + (isToday ? 'true' : 'false') + '" aria-hidden="true"><span class="dow">' + esc(DOW_SHORT[d.getDay()]) + '</span><span class="day">' + d.getDate() + '</span><span class="mon">' + esc(MONTHS_SHORT[d.getMonth()]) + '</span></span>';
  const when = fmtDayLabel(stampDate(b.startsAt), today) + ' · ' + timeRange(b);
  const meta = [when, b.customerDisplay, b.location].filter(Boolean).join(' · ');
  const idAttr = ' data-id="' + esc(b.id) + '"';
  let actions = '';
  if (b.status === 'scheduled') {
    actions = '<button type="button" class="btn btn-primary btn-small" data-action="booking-status"' + idAttr + ' data-status="confirmed">Confirm</button><button type="button" class="btn btn-secondary btn-small" data-action="booking-status"' + idAttr + ' data-status="cancelled">Cancel</button>';
  } else if (b.status === 'confirmed') {
    actions = '<button type="button" class="btn btn-primary btn-small" data-action="booking-status"' + idAttr + ' data-status="completed">Mark completed</button><button type="button" class="btn btn-secondary btn-small" data-action="booking-status"' + idAttr + ' data-status="cancelled">Cancel</button>';
  } else if (b.status === 'cancelled') {
    actions = '<button type="button" class="btn btn-secondary btn-small" data-action="booking-status"' + idAttr + ' data-status="scheduled">Restore</button>';
  }
  return (
    '<article class="record" aria-label="Booking ' + esc(b.id) + '">' +
    '<div class="task">' + dateBlock + '<div class="task-main">' +
    '<div class="record-top"><span class="record-title">' + esc(b.title) + '</span>' + pill(BOOKING_STATUS_LABEL[b.status] || b.status, tone) + pill(b.id, '') + '</div>' +
    '<div class="small muted">' + esc(meta) + '</div>' +
    (b.notes ? '<p class="record-body">' + esc(b.notes) + '</p>' : '') +
    '</div></div>' +
    '<div class="record-actions">' + actions + deleteControl('booking', b.id, 'booking ' + b.title) + '</div>' +
    '</article>'
  );
}

function viewCalendar(snap) {
  const today = snap.today;
  const all = snap.data.bookings.slice();
  const head = '<div class="view-head"><div><h2>Calendar</h2><p class="view-sub">Bookings and site visits, soonest first.</p></div></div>';
  if (!all.length) return head + emptyState('No bookings yet', 'Try “Book a site visit for Mrs Naidoo on Friday at 10:00” — or just say it with Hold to talk.');
  const upcoming = all.filter((b) => b.status !== 'cancelled' && b.status !== 'completed' && b.endsAt >= snap.now).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const past = all.filter((b) => !upcoming.includes(b)).sort((a, b) => b.startsAt.localeCompare(a.startsAt));
  let html = head;
  html += '<section aria-label="Upcoming bookings"><p class="eyebrow">Upcoming (' + upcoming.length + ')</p>' + (upcoming.length ? '<div class="record-list">' + upcoming.map((b) => bookingCard(b, today)).join('') + '</div>' : '<p class="muted small">Nothing upcoming.</p>') + '</section>';
  if (past.length) {
    html += '<section aria-label="Earlier bookings"><p class="eyebrow">Earlier (' + past.length + ')</p><div class="record-list">' + past.slice(0, 20).map((b) => bookingCard(b, today)).join('') + '</div>' + (past.length > 20 ? '<p class="hint-line">Showing the 20 most recent of ' + past.length + '. Ask the assistant for older ones.</p>' : '') + '</section>';
  }
  return html;
}

function customerFormHtml() {
  return (
    field('c-name', 'Name', '<input class="input" id="c-name" name="name" type="text" maxlength="80" autocomplete="off" placeholder="e.g. Thabo Mokoena" />') +
    field('c-company', 'Company', '<input class="input" id="c-company" name="company" type="text" maxlength="80" autocomplete="off" />') +
    field('c-phone', 'Phone', '<input class="input" id="c-phone" name="phone" type="tel" maxlength="40" autocomplete="off" placeholder="e.g. 082 555 0101" />') +
    field('c-email', 'Email', '<input class="input" id="c-email" name="email" type="email" maxlength="120" autocomplete="off" />') +
    field('c-notes', 'Notes', '<input class="input" id="c-notes" name="notes" type="text" maxlength="1000" autocomplete="off" />', { full: true })
  );
}

function viewCustomers(snap) {
  const customers = snap.data.customers.slice().sort((a, b) => a.name.localeCompare(b.name));
  const head = '<div class="view-head"><div><h2>Customers</h2><p class="view-sub">People and businesses you deal with.</p></div><span class="muted small">' + customers.length + (customers.length === 1 ? ' customer' : ' customers') + '</span></div>';
  const form = quickAdd('customer', 'Add customer', 'Save customer', customerFormHtml());
  let list;
  if (!customers.length) {
    list = emptyState('No customers yet', 'Add one above, or tell the assistant “Add a customer: Thabo Mokoena, 082 555 0101.”');
  } else {
    list = '<div class="record-list">' + customers.map((c) => {
      const counts = [['messages', 'message'], ['quotes', 'quote'], ['invoices', 'invoice']]
        .map(([key, word]) => {
          const n = snap.data[key].filter((r) => r.customerId === c.id).length;
          return n ? n + ' ' + word + (n === 1 ? '' : 's') : null;
        })
        .filter(Boolean);
      const contactBits = [c.email, c.phone].filter(Boolean);
      return (
        '<article class="record"><div class="record-top"><span class="record-title">' + esc(c.name) + '</span>' + (c.company ? pill(c.company, '') : '') + '<span class="record-meta">' + esc(c.id) + '</span></div>' +
        (contactBits.length ? '<p class="record-line">' + esc(contactBits.join(' · ')) + '</p>' : '') +
        (c.notes ? '<p class="record-body">' + esc(c.notes) + '</p>' : '') +
        (counts.length ? '<p class="record-sub">' + esc(counts.join(' · ')) + '</p>' : '') +
        '<div class="record-actions">' + deleteControl('customer', c.id, 'customer ' + c.name) + '</div>' +
        '</article>'
      );
    }).join('') + '</div>';
  }
  return head + form + list;
}

function itemsTableHtml(items) {
  if (!Array.isArray(items) || items.length === 0) return '';
  return (
    '<div class="items-scroll"><table class="items-table"><caption class="sr-only">Line items</caption><thead><tr><th scope="col">Description</th><th scope="col" class="num">Qty</th><th scope="col" class="num">Unit price</th><th scope="col" class="num">Amount</th></tr></thead><tbody>' +
    items.map((it) => '<tr><td>' + esc(it.description) + '</td><td class="num">' + esc(fmtQty(it.quantity)) + '</td><td class="num">' + esc(money(it.unitPrice)) + '</td><td class="num">' + esc(money(it.lineTotal)) + '</td></tr>').join('') +
    '</tbody></table></div>'
  );
}

function viewQuotes(snap) {
  const quotes = snap.data.quotes.slice().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const head = '<div class="view-head"><div><h2>Quotes</h2><p class="view-sub">Quotations sent to customers and where they stand.</p></div><span class="muted small">' + quotes.length + (quotes.length === 1 ? ' quote' : ' quotes') + '</span></div>';
  if (!quotes.length) return head + emptyState('No quotes yet', 'Try “Quote Thabo R2,400 for 20 widgets and delivery” — the assistant builds the line items for you.');
  const cards = quotes.map((q) => {
    const tone = q.status === 'accepted' ? 'success' : q.status === 'declined' ? 'danger' : q.status === 'sent' ? 'accent' : '';
    const statusPill = q.expired ? pill('Expired', 'danger') : pill(q.status.charAt(0).toUpperCase() + q.status.slice(1), tone);
    const idAttr = ' data-id="' + esc(q.id) + '"';
    let actions = '';
    if (q.status === 'draft') {
      actions += '<button type="button" class="btn btn-primary btn-small" data-action="quote-status"' + idAttr + ' data-status="sent">Mark sent</button>';
      actions += '<button type="button" class="btn btn-secondary btn-small" data-action="quote-status"' + idAttr + ' data-status="accepted">Mark accepted</button>';
      actions += '<button type="button" class="btn btn-secondary btn-small" data-action="quote-status"' + idAttr + ' data-status="declined">Mark declined</button>';
    } else if (q.status === 'sent') {
      actions += '<button type="button" class="btn btn-primary btn-small" data-action="quote-status"' + idAttr + ' data-status="accepted">Mark accepted</button>';
      actions += '<button type="button" class="btn btn-secondary btn-small" data-action="quote-status"' + idAttr + ' data-status="declined">Mark declined</button>';
    } else if (q.status === 'accepted' || q.status === 'declined') {
      actions += '<button type="button" class="btn btn-secondary btn-small" data-action="quote-status"' + idAttr + ' data-status="sent">Reopen</button>';
    }
    const note = q.status === 'accepted' && !snap.data.invoices.some((inv) => inv.quoteId === q.id) ? '<p class="hint-line">Accepted — ask the assistant to “create an invoice from ' + esc(q.number) + '”.</p>' : '';
    return (
      '<article class="record" aria-label="Quote ' + esc(q.number) + '">' +
      '<div class="record-top"><span class="record-title">' + esc(q.number) + '</span>' + statusPill + '<span class="muted">' + esc(q.customerDisplay || 'No customer') + '</span><span class="record-meta">' + esc(relTime(q.createdAt)) + '</span></div>' +
      (q.title ? '<p class="record-line">' + esc(q.title) + '</p>' : '') +
      itemsTableHtml(q.items) +
      '<div class="totals-row"><span class="label">Total' + (q.validUntil ? ' · valid until ' + esc(fmtDateShort(q.validUntil)) : '') + '</span><span class="value">' + esc(money(q.total)) + '</span></div>' +
      (q.notes ? '<p class="record-sub">' + esc(q.notes) + '</p>' : '') +
      note +
      '<div class="record-actions">' + actions + deleteControl('quote', q.id, 'quote ' + q.number) + '</div>' +
      '</article>'
    );
  }).join('');
  return head + '<div class="record-list">' + cards + '</div>';
}

function viewInvoices(snap) {
  const k = snap.summary.kpis;
  const invoices = snap.data.invoices.slice().sort((a, b) => String(b.issuedAt + b.createdAt).localeCompare(String(a.issuedAt + a.createdAt)));
  const head = '<div class="view-head"><div><h2>Invoices</h2><p class="view-sub">What customers owe you and what has been paid.</p></div><span class="muted small">' + invoices.length + (invoices.length === 1 ? ' invoice' : ' invoices') + '</span></div>';
  const strip = '<section class="signals" aria-label="Invoice totals">' + signal('Awaiting payment', k.unpaidCount ? money(k.unpaidTotal) + ' · ' + k.unpaidCount : 'None') + signal('Overdue', k.overdueCount ? money(k.overdueTotal) + ' · ' + k.overdueCount : 'None') + '</section>';
  if (!invoices.length) return head + strip + emptyState('No invoices yet', 'Ask the assistant “Create an invoice from QT-1001”, or “Invoice Thabo R2,660 due in 14 days.”');
  const cards = invoices.map((inv) => {
    const statusText = inv.overdue ? 'Overdue' : inv.status === 'paid' ? 'Paid' : inv.status === 'sent' ? 'Sent' : 'Draft';
    const tone = inv.overdue ? 'danger' : inv.status === 'paid' ? 'success' : inv.status === 'sent' ? 'accent' : '';
    const idAttr = ' data-id="' + esc(inv.id) + '"';
    let actions = '';
    if (inv.status === 'draft') {
      actions += '<button type="button" class="btn btn-secondary btn-small" data-action="invoice-status"' + idAttr + ' data-status="sent">Mark sent</button><button type="button" class="btn btn-primary btn-small" data-action="invoice-status"' + idAttr + ' data-status="paid">Mark paid</button>';
    } else if (inv.status === 'sent') {
      actions += '<button type="button" class="btn btn-primary btn-small" data-action="invoice-status"' + idAttr + ' data-status="paid">Mark paid</button>';
    } else if (inv.status === 'paid') {
      actions += '<button type="button" class="btn btn-secondary btn-small" data-action="invoice-status"' + idAttr + ' data-status="sent">Mark unpaid</button>';
    }
    const dueText = inv.status === 'paid' ? 'Paid ' + fmtDateShort(isoDateLocal(inv.paidAt)) : 'Due ' + fmtDateShort(inv.dueAt) + (inv.overdue ? ' (overdue)' : '');
    const facts = ['Issued ' + fmtDateShort(inv.issuedAt), dueText];
    if (inv.quoteId) facts.push('From quote ' + inv.quoteId);
    return (
      '<article class="record" aria-label="Invoice ' + esc(inv.number) + '">' +
      '<div class="record-top"><span class="record-title">' + esc(inv.number) + '</span>' + pill(statusText, tone) + '<span class="muted">' + esc(inv.customerDisplay || 'No customer') + '</span><span class="record-meta">' + esc(relTime(inv.createdAt)) + '</span></div>' +
      (inv.title ? '<p class="record-line">' + esc(inv.title) + '</p>' : '') +
      itemsTableHtml(inv.items) +
      '<div class="totals-row"><span class="label">Total</span><span class="value">' + esc(money(inv.total)) + '</span></div>' +
      '<div class="facts-line">' + facts.map((f) => '<span>' + esc(f) + '</span>').join('') + '</div>' +
      (inv.notes ? '<p class="record-sub">' + esc(inv.notes) + '</p>' : '') +
      '<div class="record-actions">' + actions + deleteControl('invoice', inv.id, 'invoice ' + inv.number) + '</div>' +
      '</article>'
    );
  }).join('');
  return head + strip + '<div class="record-list">' + cards + '</div>';
}

function viewBooks(snap) {
  const k = snap.summary.kpis;
  const today = snap.today;
  const entries = snap.data.ledger.slice().sort((a, b) => String(b.date + b.createdAt).localeCompare(String(a.date + a.createdAt)));
  const head = '<div class="view-head"><div><h2>Bookkeeping</h2><p class="view-sub">Money in and money out, in rand.</p></div></div>';
  const strip = '<section class="signals" aria-label="This month">' + signal('Income this month', money(k.incomeMonth)) + signal('Expenses this month', money(k.expenseMonth)) + signal('Net this month', money(k.netMonth)) + '</section>';
  const categories = ['Sales', 'Materials', 'Stock purchases', 'Fuel', 'Transport', 'Rent', 'Utilities', 'Wages', 'Marketing', 'Bank fees', 'Other'];
  const fieldsHtml =
    field('l-type', 'Type', '<select class="input" id="l-type" name="type"><option value="expense">Expense (money out)</option><option value="income">Income (money in)</option></select>') +
    field('l-amount', 'Amount (R)', '<input class="input" id="l-amount" name="amount" type="number" inputmode="decimal" min="0.01" step="0.01" placeholder="450" />') +
    field('l-date', 'Date', '<input class="input" id="l-date" name="date" type="date" value="' + esc(today) + '" />') +
    field('l-category', 'Category', '<input class="input" id="l-category" name="category" type="text" list="ledger-categories" maxlength="60" autocomplete="off" placeholder="e.g. Fuel" /><datalist id="ledger-categories">' + categories.map((c) => '<option value="' + esc(c) + '"></option>').join('') + '</datalist>') +
    field('l-description', 'Description', '<input class="input" id="l-description" name="description" type="text" maxlength="240" autocomplete="off" placeholder="e.g. Diesel for the bakkie" />', { full: true });
  const form = quickAdd('ledger', 'Add entry', 'Save entry', fieldsHtml);
  let list;
  if (!entries.length) {
    list = emptyState('No bookkeeping entries yet', 'Log one above, or tell the assistant “I received R3,500 for a cash sale today.”');
  } else {
    list =
      '<div class="table-wrap"><table class="data ledger-table"><caption class="sr-only">Bookkeeping entries</caption><thead><tr><th scope="col">Date</th><th scope="col">Description</th><th scope="col">Type</th><th scope="col" class="num">Amount</th><th scope="col" class="num"><span class="sr-only">Actions</span></th></tr></thead><tbody>' +
      entries.slice(0, 60).map((e) => {
        const sub = [e.category, e.reference].filter(Boolean).join(' · ');
        return '<tr><td>' + esc(fmtDateShort(e.date)) + '</td><td>' + esc(e.description) + (sub ? '<span class="cell-sub">' + esc(sub) + '</span>' : '') + '</td><td>' + pill(e.type === 'income' ? 'Income' : 'Expense', e.type === 'income' ? 'success' : '') + '</td><td class="num ' + (e.type === 'income' ? 'amount-income' : 'amount-expense') + '">' + esc(signedMoney(e.type === 'income' ? e.amount : -e.amount)) + '</td><td class="num">' + deleteControl('ledger', e.id, 'entry ' + e.description) + '</td></tr>';
      }).join('') +
      '</tbody></table></div>' +
      (entries.length > 60 ? '<p class="hint-line">Showing the latest 60 of ' + entries.length + ' entries. Ask the assistant for anything older.</p>' : '');
  }
  return head + strip + form + list;
}

function viewStock(snap) {
  const k = snap.summary.kpis;
  const items = snap.data.inventory.slice().sort((a, b) => Number(Boolean(b.lowStock)) - Number(Boolean(a.lowStock)) || a.name.localeCompare(b.name));
  const head = '<div class="view-head"><div><h2>Stock</h2><p class="view-sub">What is on hand and what needs reordering.</p></div><span class="muted small">' + items.length + (items.length === 1 ? ' item' : ' items') + '</span></div>';
  const fieldsHtml =
    field('i-name', 'Item name', '<input class="input" id="i-name" name="name" type="text" maxlength="100" autocomplete="off" placeholder="e.g. Widget A" />') +
    field('i-quantity', 'Quantity on hand', '<input class="input" id="i-quantity" name="quantity" type="number" inputmode="decimal" min="0" step="any" value="0" />') +
    field('i-unit', 'Unit', '<input class="input" id="i-unit" name="unit" type="text" maxlength="20" autocomplete="off" placeholder="pcs" />') +
    field('i-reorder', 'Reorder level', '<input class="input" id="i-reorder" name="reorderLevel" type="number" inputmode="decimal" min="0" step="any" value="0" />') +
    field('i-sku', 'SKU / code', '<input class="input" id="i-sku" name="sku" type="text" maxlength="40" autocomplete="off" />') +
    field('i-price', 'Selling price (R)', '<input class="input" id="i-price" name="sellPrice" type="number" inputmode="decimal" min="0" step="0.01" />');
  const form = quickAdd('inventory', 'Add stock item', 'Save item', fieldsHtml);
  const notice = k.lowStockCount ? '<div class="notice" role="status">' + k.lowStockCount + (k.lowStockCount === 1 ? ' item is' : ' items are') + ' at or below the reorder level.</div>' : '';
  let list;
  if (!items.length) {
    list = emptyState('No stock items yet', 'Add one above, or tell the assistant “We received 20 units of Widget A at R45 each.”');
  } else {
    list = '<div class="record-list">' + items.map((it) => {
      const meta = ['Reorder at ' + fmtQty(it.reorderLevel || 0) + ' ' + (it.unit || 'units')];
      if (it.sellPrice !== null && it.sellPrice !== undefined) meta.push('Sell ' + money(it.sellPrice));
      if (it.costPrice !== null && it.costPrice !== undefined) meta.push('Cost ' + money(it.costPrice));
      const sub = [it.category, it.sku].filter(Boolean).join(' · ');
      const unit = it.unit || 'units';
      return (
        '<article class="record" aria-label="Stock item ' + esc(it.name) + '">' +
        '<div class="task"><div class="task-main">' +
        '<div class="record-top"><span class="record-title">' + esc(it.name) + '</span>' + (it.lowStock ? pill('Low stock', 'danger') : '') + pill(it.id, '') + (it.category ? pill(it.category, '') : '') + '</div>' +
        '<div class="record-line"><span class="stock-qty">' + esc(fmtQty(it.quantity)) + '<small>' + esc(unit) + '</small></span></div>' +
        '<div class="record-sub">' + esc(meta.join(' · ')) + (sub ? ' — ' + esc(sub) : '') + '</div>' +
        '</div>' +
        '<div class="stepper" role="group" aria-label="Adjust stock for ' + esc(it.name) + '">' +
        '<button type="button" class="btn btn-secondary btn-small" data-action="stock-adjust" data-id="' + esc(it.id) + '" data-change="-1" aria-label="Remove 1 ' + esc(unit) + ' of ' + esc(it.name) + '">−</button>' +
        '<button type="button" class="btn btn-secondary btn-small" data-action="stock-adjust" data-id="' + esc(it.id) + '" data-change="1" aria-label="Add 1 ' + esc(unit) + ' of ' + esc(it.name) + '">+</button>' +
        '</div></div><div class="record-actions">' + deleteControl('inventory', it.id, 'stock item ' + it.name) + '</div></article>'
      );
    }).join('') + '</div>';
  }
  return head + notice + form + list;
}

function viewFollowups(snap) {
  const today = snap.today;
  const all = snap.data.followups.slice();
  const open = all.filter((f) => f.status === 'open');
  const due = open.filter((f) => f.dueDate && f.dueDate <= today);
  const done = all.filter((f) => f.status === 'done').sort((a, b) => String(b.completedAt || '').localeCompare(String(a.completedAt || '')));
  const filter = ['open', 'due', 'done'].includes(state.followupFilter) ? state.followupFilter : 'open';
  const rank = { high: 0, medium: 1, low: 2 };
  const openSorted = open.slice().sort((a, b) => {
    const ad = a.dueDate || '9999-99-99';
    const bd = b.dueDate || '9999-99-99';
    if (ad !== bd) return ad.localeCompare(bd);
    return (rank[a.priority] ?? 1) - (rank[b.priority] ?? 1);
  });
  const dueSorted = due.slice().sort((a, b) => a.dueDate.localeCompare(b.dueDate) || (rank[a.priority] ?? 1) - (rank[b.priority] ?? 1));
  const visible = filter === 'open' ? openSorted : filter === 'due' ? dueSorted : done;
  const filters = [['open', 'Open', open.length], ['due', 'Due', due.length], ['done', 'Done', done.length]]
    .map(([key, label, count]) => '<button type="button" class="filter-btn" data-action="followup-filter" data-filter="' + key + '" aria-pressed="' + (filter === key ? 'true' : 'false') + '">' + esc(label) + ' <span class="count">' + count + '</span></button>')
    .join('');
  const head = '<div class="view-head"><div><h2>Follow-ups</h2><p class="view-sub">Things you promised to come back to.</p></div></div>';
  const fieldsHtml =
    field('f-title', 'What needs doing', '<input class="input" id="f-title" name="title" type="text" maxlength="140" autocomplete="off" placeholder="e.g. Call Thabo about the quote" />', { full: true }) +
    field('f-due', 'Due date', '<input class="input" id="f-due" name="dueDate" type="date" />') +
    field('f-priority', 'Priority', '<select class="input" id="f-priority" name="priority"><option value="medium">Medium</option><option value="high">High</option><option value="low">Low</option></select>') +
    field('f-customer', 'Customer (optional)', '<input class="input" id="f-customer" name="customerName" type="text" maxlength="100" autocomplete="off" placeholder="Link to an existing customer" />');
  const form = quickAdd('followup', 'Add follow-up', 'Save follow-up', fieldsHtml);
  let list;
  if (!visible.length) {
    list = filter === 'open'
      ? emptyState('No open follow-ups', 'Say “Remind me to call Thabo about the quote on Friday” — or add one above.')
      : filter === 'due'
        ? emptyState('Nothing due', 'Follow-ups due today or overdue will appear here.')
        : emptyState('Nothing completed yet', 'Completed follow-ups are kept here.');
  } else {
    list = '<div class="record-list">' + visible.map((f) => {
      const dueLabel = f.dueDate ? (f.overdue ? 'Overdue · ' + fmtDayShort(f.dueDate, today) : f.dueDate === today ? 'Due today' : 'Due ' + fmtDayShort(f.dueDate, today)) : '';
      const extra = [];
      if (f.customerDisplay) extra.push(f.customerDisplay);
      if (f.status === 'done' && f.completedAt) extra.push('Completed ' + relTime(f.completedAt));
      const toggle = f.status === 'open'
        ? '<button type="button" class="btn btn-secondary btn-small" data-action="followup-status" data-id="' + esc(f.id) + '" data-status="done" aria-label="Mark done: ' + esc(f.title) + '">Mark done</button>'
        : '<button type="button" class="btn btn-secondary btn-small" data-action="followup-status" data-id="' + esc(f.id) + '" data-status="open" aria-label="Reopen: ' + esc(f.title) + '">Reopen</button>';
      const duePill = f.status === 'open' && dueLabel ? pill(dueLabel, f.overdue ? 'danger' : f.dueDate === today ? 'warning' : '') : '';
      const priorityLabel = f.priority ? f.priority.charAt(0).toUpperCase() + f.priority.slice(1) : 'Medium';
      return (
        '<article class="record"><div class="task"><div class="task-main">' +
        '<div class="task-title' + (f.status === 'done' ? ' is-done' : '') + '">' + esc(f.title) + '</div>' +
        '<div class="task-meta">' + duePill + pill(priorityLabel, f.priority === 'high' ? 'danger' : '') + '<span>' + esc([f.id].concat(extra).join(' · ')) + '</span></div>' +
        (f.notes ? '<p class="record-body">' + esc(f.notes) + '</p>' : '') +
        '</div>' + toggle + '</div><div class="record-actions">' + deleteControl('followup', f.id, 'follow-up ' + f.title) + '</div></article>'
      );
    }).join('') + '</div>';
  }
  return head + '<div class="filters" role="group" aria-label="Filter follow-ups">' + filters + '</div>' + form + list;
}

const VIEWS = {
  overview: viewOverview,
  inbox: viewInbox,
  calendar: viewCalendar,
  customers: viewCustomers,
  quotes: viewQuotes,
  invoices: viewInvoices,
  books: viewBooks,
  stock: viewStock,
  followups: viewFollowups,
};

// ---------------------------------------------------------------------------
// Dashboard rendering
// ---------------------------------------------------------------------------

function renderTabs() {
  const tabsEl = $('tabs');
  if (!tabsEl) return;
  const snap = state.snapshot;
  const activeView = TABS.some((t) => t.id === state.view) ? state.view : 'overview';
  tabsEl.innerHTML = TABS.map((t) => {
    const active = t.id === activeView;
    let badge = '';
    if (snap && t.badge) {
      const n = Number(t.badge(snap)) || 0;
      if (n > 0) badge = '<span class="badge"' + (t.tone ? ' data-tone="' + t.tone + '"' : '') + ' aria-label="' + n + ' ' + esc(t.badgeLabel || '') + '">' + n + '</span>';
    }
    return '<button type="button" role="tab" id="tab-' + t.id + '" class="tab" data-action="tab" data-view="' + t.id + '" aria-selected="' + (active ? 'true' : 'false') + '" aria-controls="view" tabindex="' + (active ? '0' : '-1') + '">' + esc(t.label) + badge + '</button>';
  }).join('');
  const viewEl = $('view');
  if (viewEl) viewEl.setAttribute('aria-labelledby', 'tab-' + activeView);
}

function renderView() {
  const viewEl = $('view');
  if (!viewEl) return;
  if (state.loading) {
    viewEl.innerHTML = '<div class="card"><div class="skeleton-grid" role="status" aria-label="Loading dashboard"><span class="sr-only">Loading dashboard…</span><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton sk-line"></div><div class="skeleton sk-line"></div></div></div>';
    return;
  }
  if (!state.snapshot) {
    viewEl.innerHTML = '<div class="card"><div class="empty"><strong>The dashboard could not be loaded</strong><span>' + esc(state.loadError || 'Something went wrong while loading your data.') + '</span><button type="button" class="btn btn-primary btn-small" data-action="refresh">Try again</button></div></div>';
    return;
  }
  const activeView = VIEWS[state.view] ? state.view : 'overview';
  viewEl.innerHTML = VIEWS[activeView](state.snapshot);
}

function setView(id) {
  if (!TABS.some((t) => t.id === id) || state.view === id) return;
  state.confirmingDelete = null;
  state.view = id;
  writeLocal(LS_VIEW, id);
  renderTabs();
  renderView();
  const tabsEl = $('tabs');
  const active = tabsEl && tabsEl.querySelector('[aria-selected="true"]');
  if (active && typeof active.scrollIntoView === 'function') active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function renderAll() {
  renderSync();
  renderTabs();
  renderView();
  renderThread();
  updateComposer();
  renderVoiceStatus();
  const banner = $('storage-banner');
  if (banner) {
    if (state.loadError && state.snapshot) {
      banner.hidden = false;
      banner.textContent = state.loadError;
    } else {
      banner.hidden = true;
      banner.textContent = '';
    }
  }
}

// ---------------------------------------------------------------------------
// Chat thread rendering
// ---------------------------------------------------------------------------

function persistThread() {
  try {
    const payload = { thread: state.thread.slice(-50), rootSessionId: state.rootSessionId || null, pending: state.pending || null };
    window.sessionStorage.setItem(SS_CHAT, JSON.stringify(payload));
  } catch (error) {
    /* session storage unavailable */
  }
}

function restoreThread() {
  try {
    const raw = window.sessionStorage.getItem(SS_CHAT);
    if (!raw) return;
    const data = JSON.parse(raw);
    if (Array.isArray(data.thread)) {
      for (const entry of data.thread) {
        if (!entry || typeof entry !== 'object') continue;
        if (entry.role === 'assistant') {
          if (!Array.isArray(entry.tools)) entry.tools = [];
          if (!Array.isArray(entry.permissions)) entry.permissions = [];
          if (entry.status === 'streaming') {
            entry.status = 'error';
            entry.errorText = 'The page reloaded before this answer finished. Check the dashboard, then ask again.';
          }
          for (const p of entry.permissions) {
            if (p && p.state === 'pending') p.state = 'gone';
          }
        }
        state.thread.push(entry);
      }
    }
    if (typeof data.rootSessionId === 'string' && data.rootSessionId) state.rootSessionId = data.rootSessionId;
    if (data.pending && typeof data.pending === 'object' && data.pending.requestId && data.pending.request) state.pending = data.pending;
  } catch (error) {
    /* ignore corrupt session state */
  }
}

function trimThread() {
  if (state.thread.length > 60) state.thread.splice(0, state.thread.length - 60);
}

function renderPermission(p) {
  const inputLine = p.toolInput ? '<pre class="perm-input">' + esc(String(p.toolInput).slice(0, 400)) + '</pre>' : '';
  let footer;
  if (p.state === 'pending') {
    footer = '<div class="perm-actions"><button type="button" class="btn btn-primary btn-small" data-action="perm" data-decision="allowOnce" data-entry="' + esc(p.entryId) + '" data-req="' + esc(p.requestId) + '" data-session="' + esc(p.sessionId) + '">Allow once</button><button type="button" class="btn btn-secondary btn-small" data-action="perm" data-decision="deny" data-entry="' + esc(p.entryId) + '" data-req="' + esc(p.requestId) + '" data-session="' + esc(p.sessionId) + '">Deny</button></div>';
  } else {
    const label = p.state === 'allowed' ? 'Allowed once' : p.state === 'denied' ? 'Denied' : p.state === 'gone' ? 'No longer pending' : p.state === 'error' ? p.error || 'Could not send the decision' : '';
    footer = '<p class="perm-state">' + esc(label) + '</p>';
  }
  return '<div class="perm" role="group" aria-label="Permission request"><p class="perm-title">' + icon('shield', 13) + 'Allow this tool once?</p><p class="perm-reason"><strong>' + esc(p.toolName) + '</strong>' + (p.reason ? ' — ' + esc(p.reason) : '') + '</p>' + inputLine + footer + '</div>';
}

function renderAssistantEntry(entry) {
  const parts = [];
  if (entry.text) parts.push('<p class="msg-text">' + esc(entry.text) + '</p>');
  if (entry.note) parts.push('<p class="bubble-note">' + esc(entry.note) + '</p>');
  if (entry.status === 'streaming' && !entry.text && !entry.note) parts.push('<p class="typing" aria-label="Assistant is thinking"><span></span><span></span><span></span></p>');
  if (entry.tools && entry.tools.length) {
    parts.push('<ul class="tool-list" aria-label="Actions taken">' + entry.tools.map((t) => {
      const iconHtml = t.ok === null ? icon('spin', 12, 'spin') : t.ok ? icon('check', 12) : icon('cross', 12);
      const cls = t.ok === null ? 'running' : t.ok ? 'ok' : 'fail';
      const sr = t.ok === null ? ' (working)' : t.ok ? ' (done)' : ' (failed)';
      return '<li class="tool-chip' + (t.ok === false ? ' is-fail' : '') + '"><span class="tool-icon ' + cls + '">' + iconHtml + '</span><span>' + esc(t.label) + '<span class="sr-only">' + sr + '</span></span></li>';
    }).join('') + '</ul>');
  }
  if (entry.permissions && entry.permissions.length) {
    for (const p of entry.permissions) parts.push(renderPermission(p));
  }
  if (entry.status === 'error' && entry.errorText) parts.push('<p class="bubble-error" role="alert">' + esc(entry.errorText) + '</p>');
  if (entry.status === 'aborted' && !entry.text) parts.push('<p class="bubble-note">Stopped.</p>');
  const isEmptyError = entry.status === 'error' && !entry.text && !entry.tools.length;
  return '<div class="msg assistant' + (isEmptyError ? ' is-error' : '') + '" data-entry="' + esc(entry.id) + '">' + parts.join('') + '</div>';
}

function renderQuestionnaire(pending) {
  const request = pending.request || {};
  const steps = Array.isArray(request.steps) ? request.steps : [];
  const busy = state.pendingSubmitting || state.agentBusy;
  const disabled = busy ? ' disabled' : '';
  let html = '<article class="q-card" aria-label="Question from the assistant"><h3>' + esc(request.title || 'Before I continue') + '</h3><form data-form="question" data-question="' + esc(pending.requestId) + '">';
  for (const step of steps) {
    const multi = step.selectionMode === 'multiple';
    const type = multi ? 'checkbox' : 'radio';
    const name = 'step-' + step.id;
    html += '<fieldset class="q-step"><legend>' + esc(step.question || '') + '</legend>';
    if (step.description) html += '<p class="q-desc">' + esc(step.description) + '</p>';
    for (const opt of Array.isArray(step.options) ? step.options : []) {
      html += '<label class="q-option"><input type="' + type + '" name="' + esc(name) + '" value="' + esc(opt.id) + '"' + disabled + ' /><span><strong>' + esc(opt.label) + '</strong>' + (opt.description ? '<small>' + esc(opt.description) + '</small>' : '') + '</span></label>';
    }
    html += '<label class="q-option q-other"><input type="' + type + '" name="' + esc(name) + '" value="__other__"' + disabled + ' /><span>Other</span></label>';
    html += '<label class="sr-only" for="other-' + esc(step.id) + '">Other answer: ' + esc(step.question || '') + '</label><input class="input q-other-input" id="other-' + esc(step.id) + '" type="text" name="other-' + esc(step.id) + '" placeholder="Type another answer (optional)"' + disabled + ' />';
    html += '</fieldset>';
  }
  html += '<div class="q-actions"><button type="submit" class="btn btn-primary btn-small"' + disabled + '>' + (busy ? 'Sending…' : 'Send answer') + '</button><span class="q-hint">Or tap New chat to start over.</span></div></form></article>';
  return html;
}

function renderThread() {
  const el = $('thread');
  if (!el) return;
  if (!state.agentAvailable && state.thread.length === 0 && !state.pending) {
    el.innerHTML = '<div class="empty thread-empty"><strong>The assistant is not available here</strong><span>Open Operations Hub inside MiniMax Code to run it by chat or voice. The dashboard and its quick actions still work.</span></div>';
    return;
  }
  let html = '';
  if (state.thread.length === 0 && !state.pending) {
    html += '<div class="thread-intro"><strong>What can I update for you?</strong><p>Tell me in your own words — log a message, book a customer, record a payment or ask what needs attention. I change the dashboard as we talk.</p></div>';
  }
  for (const entry of state.thread) {
    if (!entry || typeof entry !== 'object') continue;
    if (entry.role === 'user') {
      html += '<div class="msg user"><p class="msg-text">' + esc(entry.text) + '</p>' + (entry.via === 'voice' ? '<p class="msg-meta">Spoken</p>' : '') + '</div>';
    } else if (entry.role === 'system') {
      html += '<div class="msg system' + (entry.kind === 'error' ? ' is-error' : '') + '" role="' + (entry.kind === 'error' ? 'alert' : 'status') + '">' + esc(entry.text) + '</div>';
    } else if (entry.role === 'assistant') {
      html += renderAssistantEntry(entry);
    }
  }
  if (state.pending) html += renderQuestionnaire(state.pending);
  el.innerHTML = html;
  el.scrollTop = el.scrollHeight;
}

// ---------------------------------------------------------------------------
// Agent conversation
// ---------------------------------------------------------------------------

function buildPrompt(text) {
  const today = state.snapshot && state.snapshot.today ? state.snapshot.today : '';
  return [
    'You are the operations assistant for the owner of a small business, working inside the "Operations Hub" dashboard. You read and change the business records only through the opsdesk tools (get_overview, search_records, list_*, save_*, set_*_status, update_message, complete_followup, adjust_stock). Dashboard changes appear live for the owner.',
    '',
    'Rules:',
    '- Read before you write or answer: call get_overview for status questions and today\'s date, and use search_records or the relevant list_* tools for anything specific. Never invent records, IDs, balances or totals — use the tool results.',
    '- Carry out every create or update the owner asks for with the right tool, then reply with a short plain-text summary of what changed: include record IDs (for example FUP-1001, INV-1001), names and rand amounts like R 1,250.',
    '- When the owner asks you to reply to a message, record the reply text with update_message action "reply". You cannot send real email, WhatsApp messages or phone calls from here: say so briefly if asked, and record or draft it in the inbox instead.',
    '- If important details are missing or ambiguous (amount, customer, date, quantity), ask one short clarifying question instead of guessing.',
    '- Amounts are South African rand (ZAR). Use local dates and times (Africa/Johannesburg) in the formats the tools expect.',
    '- Do not use any tools other than the opsdesk tools, and do not create files, run commands or browse the web.',
    '- If the owner denies a tool request or a tool returns an error, say briefly what could not be done and do not claim it succeeded.',
    '- Reply in the same language as the owner\'s message, as short plain text (no Markdown tables or headings).',
    '',
    today ? 'Today is ' + today + '.' : '',
    'Owner\'s request:',
    text,
  ].join('\n');
}

function handleAgentFailure(error, assistant) {
  const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
  const map = {
    NOT_PERMITTED: 'The assistant cannot run from this page. Open Operations Hub inside MiniMax Code and try again.',
    PERMISSION_DENIED: 'The assistant is turned off for Operations Hub. Turn on the assistant permission in this Mini App\'s plugin details to use chat and voice.',
    APPROVAL_REQUIRED: 'MiniMax Code could not ask for permission because the page was not open. Try again while the page is visible.',
    RUNTIME_UNAVAILABLE: 'The assistant runtime is not available right now. Nothing was changed — try again in a moment.',
    BUSY: 'The assistant is busy right now. Nothing was changed — try again in a moment.',
    RESULT_UNKNOWN: 'No clear result came back. The request may or may not have run — check the dashboard before sending it again.',
    CANCELLED: 'Stopped before it started.',
    SESSION_NOT_FOUND: 'That conversation expired. A new conversation will start next time — send your message again.',
    INVALID_ARGUMENTS: 'That request could not be sent. A new conversation will start next time — send your message again.',
    TEXT_TOO_LARGE: 'That message is too long. Keep it shorter and try again.',
  };
  if (code === 'SESSION_NOT_FOUND' || code === 'INVALID_ARGUMENTS') {
    state.rootSessionId = null;
    state.pending = null;
  }
  assistant.status = 'error';
  assistant.errorText = map[code] || 'Something went wrong' + (code ? ' (' + code + ')' : '') + '. Check the dashboard before trying again.';
}

async function runTurn(kind, payload) {
  const agent = host && host.agent;
  if (!agent || typeof agent.run !== 'function') {
    state.thread.push({ id: nextLocalId(), role: 'system', kind: 'error', text: 'The assistant is not available in this Host.', at: Date.now() });
    renderThread();
    return;
  }
  if (state.speechPhase === 'listening' || state.speechPhase === 'starting') {
    void finishCapture({ cancel: true });
  }
  stopSpeaking();
  const requestId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : 'req-' + Date.now() + '-' + Math.random().toString(36).slice(2);
  const assistant = { id: nextLocalId(), role: 'assistant', text: '', at: Date.now(), status: 'streaming', tools: [], permissions: [] };
  state.thread.push(assistant);
  trimThread();
  state.agentBusy = true;
  state.activeRequestId = requestId;
  renderThread();
  updateComposer();
  persistThread();

  let streamed = '';
  let renderTimer = null;
  const scheduleRender = () => {
    if (renderTimer) return;
    renderTimer = setTimeout(() => {
      renderTimer = null;
      renderThread();
    }, 60);
  };
  const cancelTimer = () => {
    if (renderTimer) {
      clearTimeout(renderTimer);
      renderTimer = null;
    }
  };
  const onEvent = (event) => {
    if (!event || typeof event !== 'object') return;
    switch (event.type) {
      case 'run.queued':
        assistant.note = 'Waiting for a free slot…';
        scheduleRender();
        break;
      case 'turn.started':
        if (event.sessionId) {
          state.rootSessionId = event.sessionId;
          updateComposer();
        }
        break;
      case 'text.delta':
        if (typeof event.text === 'string') {
          streamed += event.text;
          assistant.text = streamed;
          assistant.note = '';
          scheduleRender();
        }
        break;
      case 'message.committed':
        if (typeof event.text === 'string') {
          streamed = event.text;
          assistant.text = streamed;
          assistant.note = '';
          scheduleRender();
        }
        break;
      case 'tool.started':
        assistant.tools.push({ name: event.name, label: toolLabel(event.name), ok: null });
        assistant.note = '';
        scheduleRender();
        break;
      case 'tool.finished': {
        for (let i = assistant.tools.length - 1; i >= 0; i -= 1) {
          const t = assistant.tools[i];
          if (t.name === event.name && t.ok === null) {
            t.ok = event.ok !== false;
            break;
          }
        }
        scheduleRender();
        break;
      }
      case 'permission.requested':
        assistant.permissions.push({
          entryId: assistant.id,
          requestId: event.requestId,
          sessionId: event.sessionId,
          toolName: event.toolName,
          reason: event.reason || '',
          toolInput: typeof event.toolInput === 'string' ? event.toolInput : event.toolInput ? JSON.stringify(event.toolInput) : '',
          state: 'pending',
        });
        scheduleRender();
        break;
      case 'message.pending':
        assistant.note = 'Waiting to be read by the current step…';
        scheduleRender();
        break;
      default:
        break;
    }
  };

  try {
    let result;
    if (kind === 'run') {
      const input = { text: buildPrompt(payload.text), requestId };
      if (state.rootSessionId) {
        input.sessionId = state.rootSessionId;
        input.whenBusy = 'queue';
      }
      result = await agent.run(input, { onEvent });
    } else {
      const input = { sessionId: state.rootSessionId, questionId: payload.questionId, answers: payload.answers, requestId };
      result = await agent.answer(input, { onEvent });
    }
    cancelTimer();
    if (result && result.sessionId) state.rootSessionId = result.sessionId;
    assistant.note = '';
    if (result && typeof result.text === 'string' && result.text) assistant.text = result.text;
    const rawStatus = result && result.status ? result.status : 'error';
    assistant.status = rawStatus === 'finished' || rawStatus === 'steered' ? 'done' : rawStatus;
    if (assistant.status === 'done' && !assistant.text) assistant.text = rawStatus === 'steered' ? 'Sent to the current task.' : 'Done.';
    if (assistant.status === 'error') {
      assistant.errorText = result && result.error && result.error.message ? 'The assistant could not finish: ' + result.error.message : 'The assistant could not finish this request. Check the dashboard before trying again.';
    }
    state.pending = result && result.pendingQuestion ? result.pendingQuestion : null;
  } catch (error) {
    cancelTimer();
    handleAgentFailure(error, assistant);
  } finally {
    cancelTimer();
    state.agentBusy = false;
    state.activeRequestId = null;
    renderThread();
    updateComposer();
    persistThread();
    void refreshSnapshot();
    if (assistant.status === 'done' && assistant.text) speakReply(assistant.text);
    maybeResumeHandsFree();
  }
}

function sendMessage(rawText, options = {}) {
  const text = String(rawText || '').trim();
  if (!text) return false;
  if (!state.agentAvailable) {
    showToast('The assistant is not available in this Host. Use the quick actions on the dashboard.', 'error');
    return false;
  }
  if (state.agentBusy) {
    showToast('The assistant is still answering. Wait for it to finish, or press Stop.');
    return false;
  }
  if (state.pending) {
    showToast('Answer the question in the chat first, or tap New chat.');
    return false;
  }
  stopSpeaking();
  state.thread.push({ id: nextLocalId(), role: 'user', text, at: Date.now(), ...(options.via === 'voice' ? { via: 'voice' } : {}) });
  trimThread();
  const input = $('chat-input');
  if (input) {
    input.value = '';
    autoGrow();
  }
  renderThread();
  persistThread();
  void runTurn('run', { text });
  return true;
}

function newChat() {
  if (state.agentBusy) {
    showToast('Stop the current answer first.');
    return;
  }
  stopSpeaking();
  state.rootSessionId = null;
  state.pending = null;
  state.pendingSubmitting = false;
  state.thread = [];
  persistThread();
  renderThread();
  updateComposer();
  const input = $('chat-input');
  if (input) {
    input.value = '';
    autoGrow();
    if (!input.disabled) input.focus();
  }
}

async function openTranscript() {
  const agent = host && host.agent;
  if (!agent || typeof agent.open !== 'function' || !state.rootSessionId) return;
  try {
    await agent.open(state.rootSessionId);
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
    showToast(code === 'NOT_PERMITTED' ? 'Open Operations Hub from a chat to see the transcript in the side panel.' : code === 'SESSION_NOT_FOUND' ? 'This conversation is no longer available.' : 'Could not open the transcript right now.', 'error');
  }
}

function cancelActive() {
  if (!state.agentBusy || !state.activeRequestId) return;
  const agent = host && host.agent;
  if (!agent || typeof agent.cancel !== 'function') return;
  try {
    agent.cancel(state.activeRequestId);
  } catch (error) {
    /* ignore */
  }
  stopSpeaking();
}

async function decidePermission(button) {
  const entry = state.thread.find((e) => e && e.id === button.dataset.entry);
  const perm = entry && entry.permissions ? entry.permissions.find((p) => p.requestId === button.dataset.req) : null;
  if (!perm || perm.state !== 'pending') return;
  const agent = host && host.agent;
  if (!agent || typeof agent.reply !== 'function') return;
  const decision = button.dataset.decision === 'allowOnce' ? 'allowOnce' : 'deny';
  const card = button.closest('.perm');
  if (card) card.querySelectorAll('button').forEach((b) => (b.disabled = true));
  try {
    await agent.reply({ sessionId: perm.sessionId, requestId: perm.requestId, decision });
    perm.state = decision === 'allowOnce' ? 'allowed' : 'denied';
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
    if (code === 'REQUEST_NOT_FOUND') perm.state = 'gone';
    else if (code === 'PERMISSION_DENIED') {
      perm.state = 'error';
      perm.error = 'The assistant is switched off for this Mini App.';
    } else {
      showToast('Could not send that decision. Try again.', 'error');
    }
  }
  renderThread();
  persistThread();
}

async function submitQuestion(form) {
  const pending = state.pending;
  if (!pending || state.agentBusy || state.pendingSubmitting) return;
  const request = pending.request || {};
  const steps = Array.isArray(request.steps) ? request.steps : [];
  const fd = new FormData(form);
  const answers = [];
  const summaryBits = [];
  for (const step of steps) {
    const picked = fd.getAll('step-' + step.id).map(String);
    const other = String(fd.get('other-' + step.id) || '').trim();
    const selectedOptionIds = picked.filter((v) => v !== '__other__');
    const selectedOther = picked.includes('__other__') || other.length > 0;
    const answer = { stepId: step.id, selectedOptionIds, selectedOther };
    if (selectedOther && other) answer.otherText = other;
    const nothing = selectedOptionIds.length === 0 && !selectedOther;
    if (nothing) answer.skipped = true;
    answers.push(answer);
    const chosenLabels = selectedOptionIds.map((id) => {
      const opt = (step.options || []).find((o) => o.id === id);
      return opt ? opt.label : id;
    });
    if (other) chosenLabels.push(other);
    if (chosenLabels.length) summaryBits.push(chosenLabels.join(', '));
  }
  const questionId = pending.requestId;
  state.pending = null;
  state.thread.push({ id: nextLocalId(), role: 'user', text: 'Answer: ' + (summaryBits.join(' · ') || 'Skipped'), at: Date.now() });
  state.pendingSubmitting = true;
  renderThread();
  updateComposer();
  persistThread();
  await runTurn('answer', { questionId, answers });
  state.pendingSubmitting = false;
  renderThread();
  updateComposer();
  persistThread();
}

// ---------------------------------------------------------------------------
// Voice input + spoken replies
// ---------------------------------------------------------------------------

let capture = null;
let captureMode = null;
let stopRequested = false;
let cancelRequested = false;
let holding = false;
let monitorTimer = null;
let noiseFloor = 0.02;
let heardSpeech = false;
let speechStartAt = 0;
let lastVoiceAt = 0;

function autoGrow() {
  const ta = $('chat-input');
  if (!ta) return;
  ta.style.height = 'auto';
  ta.style.height = Math.min(Math.max(ta.scrollHeight, 40), 132) + 'px';
}

function setVoiceNotice(text, kind = 'info') {
  state.voiceNotice = text || '';
  state.voiceNoticeKind = kind;
  renderVoiceStatus();
}

function stopMonitor() {
  if (monitorTimer) {
    clearInterval(monitorTimer);
    monitorTimer = null;
  }
  const fill = $('voice-meter');
  if (fill) fill.style.width = '0%';
}

function renderVoiceStatus() {
  const el = $('voice-status');
  const stateEl = $('voice-state');
  const meterWrap = $('voice-meter-wrap');
  const meterFill = $('voice-meter');
  if (!el || !stateEl) return;
  const phase = state.speechPhase;
  const mode = captureMode;
  let text = '';
  let showMeter = false;
  let tone = 'info';
  if (phase === 'starting') {
    text = mode === 'hold' ? 'Opening the microphone…' : 'Starting hands-free listening…';
  } else if (phase === 'listening') {
    text = mode === 'hold' ? 'Recording — release to send' : 'Listening — speak, then pause to send';
    showMeter = true;
  } else if (phase === 'transcribing') {
    text = 'Transcribing…';
  } else if (state.voiceNotice) {
    text = state.voiceNotice;
    tone = state.voiceNoticeKind || 'info';
  } else if (state.handsFree) {
    text = state.agentBusy ? 'Hands-free is on — listening resumes when the assistant finishes' : state.pending ? 'Hands-free is on — answer the question first' : 'Hands-free is on';
  }
  if (!text) {
    el.classList.add('is-empty');
    el.dataset.phase = 'idle';
    stateEl.textContent = '';
    if (meterWrap) meterWrap.hidden = true;
    if (meterFill) meterFill.style.width = '0%';
    return;
  }
  el.classList.remove('is-empty');
  el.dataset.phase = phase !== 'idle' ? phase : tone;
  stateEl.textContent = text;
  if (meterWrap) meterWrap.hidden = !showMeter;
  if (meterFill && !showMeter) meterFill.style.width = '0%';
}

function startMonitor() {
  stopMonitor();
  monitorTimer = setInterval(() => {
    if (state.speechPhase !== 'listening' || !capture) return;
    const level = typeof capture.level === 'number' ? capture.level : 0;
    const fill = $('voice-meter');
    if (fill) fill.style.width = Math.min(100, Math.round(level * 100)) + '%';
    if (captureMode !== 'hands-free') return;
    const now = Date.now();
    const threshold = Math.max(0.08, Math.min(0.32, noiseFloor * 2.2 + 0.05));
    if (level >= threshold) {
      if (!heardSpeech) {
        heardSpeech = true;
        speechStartAt = now;
      }
      lastVoiceAt = now;
    } else if (!heardSpeech) {
      noiseFloor = noiseFloor * 0.94 + level * 0.06;
    } else if (now - lastVoiceAt > 1100) {
      void finishCapture();
      return;
    }
    if (heardSpeech && now - speechStartAt > 40000) void finishCapture();
  }, 80);
}

async function beginCapture(mode) {
  if (state.speechPhase !== 'idle') return;
  const speech = host && host.speech;
  if (!speech || typeof speech.transcribe !== 'function') {
    state.handsFree = false;
    setVoiceNotice('Speech recognition is not available in this Host — type your message instead.', 'error');
    updateComposer();
    return;
  }
  state.speechPhase = 'starting';
  captureMode = mode;
  stopRequested = false;
  cancelRequested = false;
  heardSpeech = false;
  noiseFloor = 0.02;
  lastVoiceAt = 0;
  state.voiceNotice = '';
  updateComposer();
  renderVoiceStatus();
  let cap;
  try {
    cap = await startSpeechCapture();
  } catch (error) {
    state.speechPhase = 'idle';
    captureMode = null;
    if (mode === 'hands-free') state.handsFree = false;
    const name = error && error.name ? error.name : '';
    const message = name === 'NotAllowedError'
      ? 'Microphone is off for Operations Hub. Turn on “Use the microphone” in the plugin details, then try again.'
      : name === 'NotFoundError'
        ? 'No microphone was found on this device.'
        : 'The microphone could not be opened.';
    setVoiceNotice(message, 'error');
    updateComposer();
    return;
  }
  if (stopRequested) {
    stopRequested = false;
    if (cancelRequested) {
      cancelRequested = false;
      cap.cancel();
      state.speechPhase = 'idle';
      captureMode = null;
      updateComposer();
      renderVoiceStatus();
      maybeResumeHandsFree();
      return;
    }
    captureMode = null;
    const audio = cap.stop();
    if (audio && audio.length >= 800) {
      await transcribeAudio(audio);
    } else {
      state.speechPhase = 'idle';
      updateComposer();
      renderVoiceStatus();
      maybeResumeHandsFree();
    }
    return;
  }
  capture = cap;
  state.speechPhase = 'listening';
  startMonitor();
  updateComposer();
  renderVoiceStatus();
}

async function finishCapture(options = {}) {
  const cancel = Boolean(options.cancel);
  if (state.speechPhase === 'starting') {
    stopRequested = true;
    cancelRequested = cancel;
    return;
  }
  if (state.speechPhase !== 'listening' || !capture) return;
  stopMonitor();
  const cap = capture;
  capture = null;
  captureMode = null;
  let audio = null;
  if (cancel) cap.cancel();
  else audio = cap.stop();
  if (cancel || !audio || audio.length < 800) {
    state.speechPhase = 'idle';
    updateComposer();
    renderVoiceStatus();
    maybeResumeHandsFree();
    return;
  }
  await transcribeAudio(audio);
}

async function transcribeAudio(audio) {
  const speech = host && host.speech;
  state.speechPhase = 'transcribing';
  updateComposer();
  renderVoiceStatus();
  try {
    if (!speech || typeof speech.transcribe !== 'function') {
      const error = new Error('speech unavailable');
      error.code = 'RUNTIME_UNAVAILABLE';
      throw error;
    }
    const result = await speech.transcribe({ audio, format: SPEECH_AUDIO_FORMAT });
    const text = result && typeof result.text === 'string' ? result.text.trim() : '';
    state.speechPhase = 'idle';
    updateComposer();
    renderVoiceStatus();
    if (!text) {
      setVoiceNotice('I did not catch any words — try again or type instead.', 'info');
      maybeResumeHandsFree();
      return;
    }
    submitVoiceText(text);
  } catch (error) {
    state.speechPhase = 'idle';
    if (state.handsFree) state.handsFree = false;
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
    const message = code === 'PERMISSION_DENIED'
      ? 'Microphone access is turned off for Operations Hub.'
      : code === 'RUNTIME_UNAVAILABLE'
        ? 'Speech recognition is unavailable right now (it may be turned off or you may be signed out). Type your message instead.'
        : code === 'TRANSCRIPTION_FAILED' || code === 'RESULT_UNKNOWN'
          ? 'That recording could not be transcribed. Try again or type your message.'
          : code === 'BUSY'
            ? 'Speech recognition is busy — wait a moment and try again.'
            : code === 'AUDIO_TOO_LARGE'
              ? 'That recording was too long. Try a shorter sentence.'
              : 'Voice input failed. Type your message instead.';
    setVoiceNotice(message, 'error');
    updateComposer();
  }
}

function submitVoiceText(text) {
  state.voiceNotice = '';
  if (state.agentBusy || state.pending) {
    const input = $('chat-input');
    if (input) {
      input.value = (input.value ? input.value + ' ' : '') + text;
      autoGrow();
    }
    state.handsFree = false;
    setVoiceNotice(state.pending ? 'Added your words to the box — answer the question above first.' : 'Added your words to the box — the assistant is still working.', 'info');
    updateComposer();
    return;
  }
  const sent = sendMessage(text, { via: 'voice' });
  if (!sent) {
    const input = $('chat-input');
    if (input) {
      input.value = text;
      autoGrow();
    }
  }
}

function maybeResumeHandsFree() {
  if (!state.handsFree) {
    renderVoiceStatus();
    return;
  }
  if (state.agentBusy || state.pending || state.speechPhase !== 'idle' || document.visibilityState === 'hidden') {
    renderVoiceStatus();
    return;
  }
  void beginCapture('hands-free');
}

function setHandsFree(on) {
  if (on && (!state.agentAvailable || !state.speechAvailable)) {
    showToast('Voice input is not available here.', 'error');
    return;
  }
  if (on && state.speechPhase !== 'idle' && captureMode !== 'hands-free') return;
  state.handsFree = Boolean(on);
  state.voiceNotice = '';
  updateComposer();
  if (state.handsFree) {
    if (!state.agentBusy && !state.pending && state.speechPhase === 'idle') void beginCapture('hands-free');
    else renderVoiceStatus();
  } else if (captureMode === 'hands-free') {
    void finishCapture({ cancel: true });
  } else {
    renderVoiceStatus();
  }
}

function stopSpeaking() {
  try {
    if (window.speechSynthesis && typeof window.speechSynthesis.cancel === 'function') window.speechSynthesis.cancel();
  } catch (error) {
    /* ignore */
  }
}

function speakReply(text) {
  if (!state.speakReplies) return;
  const synth = window.speechSynthesis;
  if (!synth || typeof window.SpeechSynthesisUtterance !== 'function') return;
  stopSpeaking();
  try {
    const clean = String(text || '').replace(/[*_#\u0060>]/g, '').replace(/\s+/g, ' ').trim();
    if (!clean) return;
    const utterance = new window.SpeechSynthesisUtterance(clean.slice(0, 1200));
    utterance.lang = document.documentElement.lang || 'en-ZA';
    utterance.rate = 1.02;
    synth.speak(utterance);
  } catch (error) {
    /* speech output is optional */
  }
}

function setupVoice() {
  const hold = $('hold-mic');
  const endHold = () => {
    if (!holding) return;
    holding = false;
    void finishCapture();
  };
  const cancelHold = () => {
    if (!holding) return;
    holding = false;
    void finishCapture({ cancel: true });
  };
  // Releasing anywhere on the page ends a hold, even if the pointer left the button.
  window.addEventListener('pointerup', endHold);
  window.addEventListener('pointercancel', cancelHold);
  window.addEventListener('blur', endHold);
  if (hold) {
    hold.addEventListener('pointerdown', (event) => {
      if (typeof event.button === 'number' && event.button !== 0) return;
      if (holding || !state.agentAvailable || !state.speechAvailable || state.agentBusy || state.pending || state.speechPhase !== 'idle' || state.handsFree) return;
      event.preventDefault();
      try {
        hold.setPointerCapture(event.pointerId);
      } catch (error) {
        /* pointer capture is best effort */
      }
      holding = true;
      void beginCapture('hold');
    });
    hold.addEventListener('lostpointercapture', endHold);
    hold.addEventListener('keydown', (event) => {
      if (event.key !== ' ' && event.key !== 'Enter') return;
      event.preventDefault();
      if (event.repeat || holding) return;
      if (!state.agentAvailable || !state.speechAvailable || state.agentBusy || state.pending || state.speechPhase !== 'idle' || state.handsFree) return;
      holding = true;
      void beginCapture('hold');
    });
    hold.addEventListener('keyup', (event) => {
      if (event.key !== ' ' && event.key !== 'Enter') return;
      event.preventDefault();
      endHold();
    });
    hold.addEventListener('contextmenu', (event) => event.preventDefault());
  }
  const hands = $('handsfree-btn');
  if (hands) hands.addEventListener('click', () => setHandsFree(!state.handsFree));
  const speak = $('speak-btn');
  if (speak) {
    speak.addEventListener('click', () => {
      state.speakReplies = !state.speakReplies;
      writeLocal(LS_SPEAK, state.speakReplies ? '1' : '0');
      if (!state.speakReplies) stopSpeaking();
      updateComposer();
    });
  }
}

// ---------------------------------------------------------------------------
// Composer state
// ---------------------------------------------------------------------------

function updateComposer() {
  const busy = state.agentBusy;
  const pending = Boolean(state.pending);
  const input = $('chat-input');
  const send = $('send-btn');
  const stop = $('stop-btn');
  if (input) {
    input.disabled = !state.agentAvailable || busy || pending;
    input.placeholder = !state.agentAvailable
      ? 'The assistant runs inside MiniMax Code'
      : pending
        ? 'Answer the question above to continue…'
        : busy
          ? 'Assistant is working — press Stop to interrupt'
          : 'e.g. Log an expense of R450 for fuel';
  }
  if (send) send.disabled = !state.agentAvailable || busy || pending;
  if (stop) {
    stop.hidden = !busy;
    stop.disabled = !busy;
  }
  const newBtn = $('new-chat-btn');
  if (newBtn) newBtn.disabled = busy;
  const openBtn = $('open-transcript-btn');
  if (openBtn) openBtn.hidden = !state.rootSessionId;
  const hold = $('hold-mic');
  const hands = $('handsfree-btn');
  const speak = $('speak-btn');
  const voiceOk = state.agentAvailable && state.speechAvailable;
  const holdActive = captureMode === 'hold' && (state.speechPhase === 'starting' || state.speechPhase === 'listening');
  if (hold) {
    hold.disabled = !voiceOk || busy || pending || (state.speechPhase !== 'idle' && !holdActive);
    hold.classList.toggle('is-recording', holdActive);
    hold.setAttribute('aria-pressed', holdActive ? 'true' : 'false');
    hold.title = voiceOk ? 'Hold to talk, release to send' : 'Voice input is not available here';
  }
  if (hands) {
    hands.disabled = !voiceOk || holdActive || state.speechPhase === 'transcribing';
    hands.setAttribute('aria-pressed', state.handsFree ? 'true' : 'false');
    hands.title = voiceOk ? 'Hands-free: keep listening and send each sentence when you pause' : 'Voice input is not available here';
  }
  if (speak) {
    speak.hidden = !state.speakSupported;
    speak.disabled = !state.speakSupported;
    speak.setAttribute('aria-pressed', state.speakReplies ? 'true' : 'false');
  }
  const sug = $('suggestions');
  if (sug) {
    const show = state.thread.length === 0 && !pending;
    sug.hidden = !show;
    if (show) {
      sug.innerHTML = SUGGESTIONS.map((s) => '<button type="button" class="chip" data-action="suggest" data-text="' + esc(s) + '"' + (state.agentAvailable && !busy ? '' : ' disabled') + '>' + esc(s) + '</button>').join('');
    } else {
      sug.innerHTML = '';
    }
  }
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

async function runMutation(button, request, successMessage) {
  if (button) button.disabled = true;
  try {
    const data = await request();
    if (data && data.snapshot) applySnapshot(data.snapshot, true);
    if (successMessage) showToast(successMessage);
    return data;
  } catch (error) {
    showToast(error && error.message ? error.message : 'That did not work. Please try again.', 'error');
    if (button && button.isConnected) button.disabled = false;
    return null;
  }
}

function handleActionClick(target) {
  const action = target.dataset.action;
  const id = target.dataset.id || '';
  const enc = encodeURIComponent(id);
  switch (action) {
    case 'tab':
    case 'goto':
      setView(target.dataset.view);
      return;
    case 'refresh': {
      if (!state.snapshot) {
        state.loading = true;
        state.loadError = null;
        renderView();
      }
      void refreshSnapshot();
      return;
    }
    case 'inbox-filter':
      state.inboxFilter = target.dataset.filter || 'all';
      renderView();
      return;
    case 'followup-filter':
      state.followupFilter = target.dataset.filter || 'open';
      renderView();
      return;
    case 'msg-reply':
      void runMutation(target, () => apiPost('/api/messages/' + enc + '/action', { action: 'reply' }), 'Marked as replied.');
      return;
    case 'msg-archive':
      void runMutation(target, () => apiPost('/api/messages/' + enc + '/action', { action: 'archive' }), 'Message archived.');
      return;
    case 'msg-reopen':
      void runMutation(target, () => apiPost('/api/messages/' + enc + '/action', { action: 'reopen' }), 'Message reopened.');
      return;
    case 'booking-status': {
      const status = target.dataset.status || '';
      const labels = { confirmed: 'Booking confirmed.', completed: 'Booking completed.', cancelled: 'Booking cancelled.', scheduled: 'Booking restored.' };
      void runMutation(target, () => apiPost('/api/bookings/' + enc + '/status', { status }), labels[status] || 'Booking updated.');
      return;
    }
    case 'quote-status': {
      const status = target.dataset.status || '';
      const labels = { sent: 'Quote marked as sent.', accepted: 'Quote marked as accepted.', declined: 'Quote marked as declined.', draft: 'Quote moved back to draft.' };
      void runMutation(target, () => apiPost('/api/quotes/' + enc + '/status', { status }), labels[status] || 'Quote updated.');
      return;
    }
    case 'invoice-status': {
      const status = target.dataset.status || '';
      const labels = { sent: 'Invoice updated.', paid: 'Invoice marked paid — income recorded.', draft: 'Invoice moved back to draft.' };
      void runMutation(target, () => apiPost('/api/invoices/' + enc + '/status', { status }), labels[status] || 'Invoice updated.');
      return;
    }
    case 'followup-status': {
      const status = target.dataset.status === 'open' ? 'open' : 'done';
      void runMutation(target, () => apiPost('/api/followups/' + enc + '/status', { status }), status === 'done' ? 'Follow-up completed.' : 'Follow-up reopened.');
      return;
    }
    case 'stock-adjust': {
      const change = Number(target.dataset.change) || 0;
      void runMutation(target, () => apiPost('/api/inventory/' + enc + '/adjust', { change, reason: 'Quick adjustment on the dashboard' }), change > 0 ? 'Stock increased by ' + change + '.' : 'Stock reduced by ' + Math.abs(change) + '.');
      return;
    }
    case 'suggest':
      sendMessage(target.dataset.text || '');
      return;
    case 'perm':
      void decidePermission(target);
      return;
    case 'delete-ask':
      state.confirmingDelete = { type: target.dataset.type || '', id: target.dataset.id || '' };
      renderView();
      return;
    case 'delete-cancel':
      state.confirmingDelete = null;
      renderView();
      return;
    case 'delete-confirm': {
      const type = target.dataset.type || '';
      const resource = RESOURCE_BY_TYPE[type];
      if (!resource) return;
      void runMutation(target, () => apiPost('/api/' + resource + '/' + enc + '/delete', {}), 'Deleted.').then(() => {
        state.confirmingDelete = null;
        renderView();
      });
      return;
    }
    default:
      break;
  }
}

function formError(errorEl, message) {
  if (errorEl) {
    errorEl.hidden = false;
    errorEl.textContent = message;
  }
}

function labelFor(key) {
  const labels = { amount: 'Amount', quantity: 'Quantity', reorderLevel: 'Reorder level', sellPrice: 'Selling price', costPrice: 'Cost price' };
  return labels[key] || key;
}

async function submitQuickForm(form, kind) {
  const errorEl = form.querySelector('.form-error');
  if (errorEl) {
    errorEl.hidden = true;
    errorEl.textContent = '';
  }
  const submit = form.querySelector('button[type="submit"]');
  const fd = new FormData(form);
  const data = {};
  for (const [key, value] of fd.entries()) {
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (trimmed !== '') data[key] = trimmed;
  }
  const numericFields = new Set(['amount', 'quantity', 'reorderLevel', 'sellPrice', 'costPrice']);
  for (const key of Object.keys(data)) {
    if (numericFields.has(key)) {
      let n = Number(data[key]);
      if (key === 'amount' && !Number.isFinite(n)) n = Number(String(data[key]).replace(/[^0-9.]/g, ''));
      if (!Number.isFinite(n)) {
        formError(errorEl, labelFor(key) + ' must be a number.');
        return;
      }
      data[key] = n;
    }
  }
  if (kind === 'customer' && !data.name) return formError(errorEl, 'Enter the customer name.');
  if (kind === 'followup' && !data.title) return formError(errorEl, 'Describe what needs doing.');
  if (kind === 'ledger') {
    if (!data.description) return formError(errorEl, 'Add a short description.');
    if (!(Number(data.amount) > 0)) return formError(errorEl, 'Enter an amount greater than zero.');
  }
  if (kind === 'inventory' && !data.name) return formError(errorEl, 'Enter the item name.');
  const endpoint = QUICK_ENDPOINTS[kind];
  if (!endpoint) return;
  if (submit) submit.disabled = true;
  try {
    const result = await apiPost('/api/' + endpoint, data);
    if (result && result.snapshot) applySnapshot(result.snapshot, true);
    showToast(QUICK_SUCCESS[kind] || 'Saved.');
    void refreshSnapshot();
  } catch (error) {
    formError(errorEl, error && error.message ? error.message : 'That could not be saved.');
    if (submit && submit.isConnected) submit.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

function bindEvents() {
  const tabsEl = $('tabs');
  if (tabsEl) {
    tabsEl.addEventListener('keydown', (event) => {
      if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const idx = Math.max(0, TABS.findIndex((t) => t.id === state.view));
      let next = idx;
      if (event.key === 'ArrowRight') next = (idx + 1) % TABS.length;
      else if (event.key === 'ArrowLeft') next = (idx - 1 + TABS.length) % TABS.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = TABS.length - 1;
      setView(TABS[next].id);
      const tab = tabsEl.querySelector('[data-view="' + TABS[next].id + '"]');
      if (tab) tab.focus();
    });
  }

  document.addEventListener('click', (event) => {
    const target = event.target && typeof event.target.closest === 'function' ? event.target.closest('[data-action]') : null;
    if (!target || target.disabled) return;
    handleActionClick(target);
  });

  document.addEventListener('submit', (event) => {
    const form = event.target && typeof event.target.closest === 'function' ? event.target.closest('form[data-form]') : null;
    if (!form) return;
    event.preventDefault();
    const kind = form.dataset.form;
    if (kind === 'question') void submitQuestion(form);
    else void submitQuickForm(form, kind);
  });

  const input = $('chat-input');
  const send = $('send-btn');
  const stop = $('stop-btn');
  const newBtn = $('new-chat-btn');
  const openBtn = $('open-transcript-btn');
  if (input) {
    input.addEventListener('input', autoGrow);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        sendMessage(input.value);
      }
    });
  }
  if (send) send.addEventListener('click', () => sendMessage(input ? input.value : ''));
  if (stop) stop.addEventListener('click', cancelActive);
  if (newBtn) newBtn.addEventListener('click', newChat);
  if (openBtn) openBtn.addEventListener('click', () => void openTranscript());

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      state.handsFree = false;
      if (state.speechPhase === 'listening' || state.speechPhase === 'starting') {
        holding = false;
        void finishCapture({ cancel: true });
      }
      stopSpeaking();
      persistThread();
      updateComposer();
      renderVoiceStatus();
    } else {
      void refreshSnapshot();
    }
  });
  window.addEventListener('pagehide', () => {
    persistThread();
    stopSpeaking();
    if (state.speechPhase === 'listening' || state.speechPhase === 'starting') {
      holding = false;
      void finishCapture({ cancel: true });
    }
  });
}

function init() {
  state.agentAvailable = Boolean(host && host.agent && typeof host.agent.run === 'function');
  state.speechAvailable = Boolean(host && host.speech && typeof host.speech.transcribe === 'function');
  state.speakSupported = typeof window.speechSynthesis !== 'undefined' && typeof window.SpeechSynthesisUtterance === 'function';
  state.speakReplies = readLocal(LS_SPEAK) === '1' && state.speakSupported;
  const savedView = readLocal(LS_VIEW);
  if (savedView && TABS.some((t) => t.id === savedView)) state.view = savedView;
  restoreThread();
  initTheme();
  bindEvents();
  setupVoice();
  renderAll();
  connectEvents();
  void refreshSnapshot();
}

init();
