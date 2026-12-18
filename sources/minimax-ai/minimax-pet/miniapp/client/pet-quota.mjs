import { t } from './i18n.mjs';

const label = (item) => t(`chat.quota.${item.id}`);
const percentage = (item) => item.unlimited ? '∞' : Math.round(item.remaining) + '%';
const color = (item) => `hsl(${Math.round(item.remaining * 1.16)} 62% 39%)`;

export function createPetQuota({ document: doc, ring, button }) {
  const make = (tag, className, text) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  };
  const panel = make('section', 'chat-quota');
  panel.tabIndex = -1;
  panel.hidden = true;
  let snapshot, enabled = false, active = false, pending, timer, updated = 0, disposed = false;

  function paint() {
    const windows = snapshot?.windows || [];
    // The shortcut ring is the 5-hour window only; the weekly balance stays in the panel.
    const main = windows.find((item) => item.id === 'interval') ?? null;
    const labelText = t('chat.quota.label');
    panel.setAttribute('aria-label', labelText);
    const heading = make('strong', 'chat-quota-title', snapshot?.tier ? 'MiniMax ' + snapshot.tier : 'MiniMax');
    panel.replaceChildren(heading);
    if (!windows.length || snapshot?.stale) {
      const status = enabled ? (snapshot?.stale ? 'stale' : snapshot?.status || 'loading') : 'disabled';
      panel.append(make('span', 'chat-quota-status', t(`chat.quota.${status}`)));
    }
    for (const item of windows) {
      const cell = make('div', 'chat-quota-cell');
      const meter = make('span', 'chat-quota-meter');
      const fill = make('i');
      fill.style.width = item.remaining + '%';
      fill.style.backgroundColor = color(item);
      meter.append(fill);
      const title = label(item) + ' ' + percentage(item);
      cell.append(make('span', '', label(item)), make('b', '', percentage(item)), meter);
      cell.title = item.resetAt ? title + ' · ' + t('chat.quota.reset', { date: new Date(item.resetAt).toLocaleString(doc.documentElement.lang) }) : title;
      panel.append(cell);
    }
    if (!ring || !button) return;
    ring.textContent = main ? percentage(main) : '—';
    ring.style.setProperty('--quota-progress', main ? main.remaining + '%' : '0%');
    ring.style.setProperty('--quota-color', main ? color(main) : 'transparent');
    const title = main ? labelText + ' · ' + label(main) + ' ' + percentage(main) : labelText;
    button.title = title;
    button.setAttribute('aria-label', title);
  }

  async function refresh() {
    if (!enabled || !active || pending || disposed) return;
    const request = pending = new AbortController();
    try {
      const response = await fetch('/api/minimax-quota', { cache: 'no-store', signal: request.signal });
      if (!response.ok) throw new Error('quota');
      const value = await response.json();
      if (!request.signal.aborted) snapshot = value;
    } catch {
      if (!request.signal.aborted) snapshot = snapshot?.windows?.length ? { ...snapshot, stale: true } : { status: 'error', windows: [] };
    } finally {
      if (pending === request) {
        pending = undefined;
        updated = Date.now();
        if (!disposed) { paint(); schedule(); }
      }
    }
  }

  function schedule() {
    clearTimeout(timer);
    if (!enabled || !active || disposed) return;
    const interval = snapshot?.stale || snapshot?.status === 'error' ? 15_000 : 60_000;
    const remaining = (updated + interval) - Date.now();
    if (!updated || remaining <= 0) void refresh();
    else timer = setTimeout(refresh, remaining);
  }

  paint();
  return {
    panel,
    translate: paint,
    setEnabled(value) {
      if (value === enabled) return;
      enabled = value;
      if (!enabled) {
        pending?.abort();
        pending = snapshot = undefined;
        updated = 0;
      }
      paint();
      schedule();
    },
    setActive(value) {
      if (value === active) return;
      active = value;
      schedule();
    },
    dispose() { disposed = true; clearTimeout(timer); pending?.abort(); panel.remove(); },
  };
}
