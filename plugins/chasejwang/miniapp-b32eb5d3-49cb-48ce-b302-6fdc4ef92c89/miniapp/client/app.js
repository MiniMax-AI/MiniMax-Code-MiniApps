// 定时任务指挥台 — Client (vanilla ES module, no dependencies).

const VIEW_KEY = 'cronDeck.view';
const THEME_KEY = 'cronDeck.theme';
const POLL_MS = 20000;

const TZ_OPTIONS = [
  'Asia/Shanghai', 'Asia/Hong_Kong', 'Asia/Tokyo', 'Asia/Singapore',
  'Europe/London', 'Europe/Berlin', 'America/New_York', 'America/Los_Angeles', 'UTC',
];
const PRESETS = [
  { label: '每天 09:00', expr: '0 9 * * *' },
  { label: '每天 18:00', expr: '0 18 * * *' },
  { label: '每天 04:00', expr: '0 4 * * *' },
  { label: '每个工作日 09:00', expr: '0 9 * * 1-5' },
  { label: '每周一 09:00', expr: '0 9 * * 1' },
  { label: '每月 1 日 09:00', expr: '0 9 1 * *' },
  { label: '每小时整点', expr: '0 * * * *' },
  { label: '每 30 分钟', expr: '*/30 * * * *' },
];

// ---------------------------------------------------------------- utilities

const pad2 = (n) => String(n).padStart(2, '0');

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));
}

const svg = (inner, cls = '') => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${cls ? ` class="${cls}"` : ''}>${inner}</svg>`;

const ICON = {
  clock: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  refresh: svg('<path d="M20 11a8 8 0 0 0-14.9-3M4 4v4h4M4 13a8 8 0 0 0 14.9 3M20 20v-4h-4"/>'),
  sun: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'),
  moon: svg('<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/>'),
  chevronRight: svg('<path d="M9 6l6 6-6 6"/>'),
  arrowLeft: svg('<path d="M15 6l-6 6 6 6"/>'),
  check: svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
  x: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
  alert: svg('<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17.2v.3"/>'),
  external: svg('<path d="M14 5h5v5M19 5l-8 8M11 6H7a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-4"/>'),
  calendar: svg('<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M8 3v4M16 3v4"/>'),
  info: svg('<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8v.4"/>'),
};

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function fmtDT(ms) {
  const d = new Date(ms);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function fmtDTSec(ms) {
  const d = new Date(ms);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function fmtDTFull(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function weekdayOf(ms) {
  return WEEKDAYS[new Date(ms).getDay()];
}

function relFutureText(ms, now) {
  const diff = ms - now;
  if (diff <= 0) return '即将开始';
  const s = Math.floor(diff / 1000);
  if (s < 60) return `${Math.max(1, s)} 秒后`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} 分钟后`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} 小时 ${m % 60} 分后`;
  const d = Math.floor(h / 24);
  return `${d} 天 ${h % 24} 小时后`;
}

function relPastText(ms, now) {
  const diff = now - ms;
  if (diff < 0) return relFutureText(ms, now);
  const s = Math.floor(diff / 1000);
  if (s < 45) return '刚刚';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} 分钟前`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} 小时前`;
  const d = Math.floor(h / 24);
  if (d < 8) return `${d} 天前`;
  return fmtDT(ms);
}

function countdownText(ms, now) {
  let diff = ms - now;
  if (diff <= 0) return '00:00:00';
  let s = Math.floor(diff / 1000);
  const d = Math.floor(s / 86400);
  s %= 86400;
  const h = Math.floor(s / 3600);
  s %= 3600;
  const m = Math.floor(s / 60);
  const ss = s % 60;
  return `${d ? `${d} 天 ` : ''}${pad2(h)}:${pad2(m)}:${pad2(ss)}`;
}

function fmtDur(ms) {
  if (ms == null) return null;
  if (ms < 1000) return `${ms} 毫秒`;
  if (ms < 60000) return `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} 秒`;
  const m = Math.floor(ms / 60000);
  const s = Math.round((ms % 60000) / 1000);
  return `${m} 分 ${s} 秒`;
}

function fmtNum(n) {
  return Number(n).toLocaleString('zh-CN');
}

function pct(x) {
  return `${Math.round(x * 100)}%`;
}

function toLocalInput(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function browserTimeZone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai'; } catch { return 'Asia/Shanghai'; }
}

const TASK_STATUS = {
  active: { label: '已启用', cls: 'pill-success' },
  paused: { label: '已暂停', cls: 'pill-neutral' },
  completed: { label: '已完成', cls: 'pill-accent' },
  expired: { label: '已过期', cls: 'pill-warning' },
  unknown: { label: '状态未知', cls: 'pill-neutral' },
};

function sessionModeLabel(task) {
  if (task.sessionTargetMode === 'sessionId') {
    return task.targetSessionId ? '复用指定对话' : '任务专用对话';
  }
  return '每次新建对话';
}

function outcomePill(kind) {
  switch (kind) {
    case 'ok': return { cls: 'pill-success', icon: ICON.check };
    case 'failed': return { cls: 'pill-danger', icon: ICON.x };
    case 'aborted': return { cls: 'pill-danger', icon: ICON.x };
    case 'running': return { cls: 'pill-accent', icon: '' };
    case 'queued': return { cls: 'pill-accent', icon: '' };
    case 'empty': return { cls: 'pill-neutral', icon: ICON.info };
    default: return { cls: 'pill-neutral', icon: ICON.info };
  }
}

// ---------------------------------------------------------------- app state

const state = {
  route: { name: 'list' },
  overview: null,
  overviewError: null,
  detail: null,
  detailError: null,
  detailLoading: false,
  form: null,
  busy: null,       // { action, id }
  banner: null,     // { kind: 'error'|'busy', message }
  modal: null,      // { kind: 'delete', taskId, name }
  expanded: new Set(),
  themePref: 'auto',
  hostTheme: null,
  resolvedTheme: 'light',
  refreshing: false,
};

let previewTimer = null;
let previewSeq = 0;

function canOpenSession() {
  const nav = window.miniapp?.host?.navigation;
  return !!(nav && typeof nav.open === 'function');
}

// ---------------------------------------------------------------- api

async function api(path, options = {}) {
  let res;
  try {
    res = await fetch(path, {
      headers: { 'content-type': 'application/json' },
      cache: 'no-store',
      ...options,
    });
  } catch {
    throw Object.assign(new Error('无法连接到本地服务，请重试'), { code: 'NETWORK' });
  }
  let data = null;
  try { data = await res.json(); } catch { /* handled below */ }
  if (!data || data.ok !== true) {
    const err = (data && data.error) || {};
    throw Object.assign(new Error(err.message || `请求失败（${res.status}）`), {
      code: err.code || 'ERROR',
      field: err.field || null,
      detail: err.detail || null,
    });
  }
  return data;
}

async function loadOverview() {
  try {
    const data = await api('/api/overview');
    state.overview = data;
    state.overviewError = null;
  } catch (error) {
    if (!state.overview) state.overviewError = error;
  }
}

async function loadDetail(id) {
  state.detailLoading = true;
  try {
    const data = await api(`/api/tasks/${encodeURIComponent(id)}`);
    state.detail = data;
    state.detailError = null;
  } catch (error) {
    if (error.code === 'NOT_FOUND' || !state.detail || state.detail.task.id !== id) {
      state.detail = null;
      state.detailError = error;
    }
  } finally {
    state.detailLoading = false;
  }
}

async function refreshCurrent(manual = false) {
  const r = state.route;
  if (!manual && (state.busy || (state.form && state.form.submitting))) return;
  if (r.name === 'list') {
    await loadOverview();
    render();
    return;
  }
  if (r.name === 'detail') {
    const before = JSON.stringify(state.detail?.task ?? null);
    await loadDetail(r.id);
    const after = JSON.stringify(state.detail?.task ?? null);
    if (manual || before !== after || state.detailError) render();
    else tick();
    return;
  }
  if (manual) {
    await loadOverview();
    pushToast('ok', '已刷新');
  }
}

// ---------------------------------------------------------------- toast & modal

function pushToast(kind, message) {
  const region = document.getElementById('toast-region');
  if (!region) return;
  const el = document.createElement('div');
  el.className = `toast${kind === 'error' ? ' error' : ''}`;
  el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  el.innerHTML = `${kind === 'error' ? ICON.alert : ICON.check}<span>${esc(message)}</span>`;
  region.innerHTML = '';
  region.appendChild(el);
  clearTimeout(pushToast._timer);
  pushToast._timer = setTimeout(() => { if (el.parentNode === region) region.innerHTML = ''; }, 4500);
}

let modalReturnFocus = null;

function openDeleteModal(task) {
  modalReturnFocus = document.activeElement;
  state.modal = { kind: 'delete', taskId: task.id, name: task.name };
  renderModal();
}

function closeModal() {
  state.modal = null;
  renderModal();
  if (modalReturnFocus && typeof modalReturnFocus.focus === 'function') {
    try { modalReturnFocus.focus(); } catch { /* ignore */ }
  }
  modalReturnFocus = null;
}

function renderModal() {
  const root = document.getElementById('modal-root');
  if (!root) return;
  const m = state.modal;
  if (!m) { root.innerHTML = ''; return; }
  const busy = state.busy != null;
  root.innerHTML = `
    <div class="modal-backdrop" data-action="modal-backdrop">
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title" tabindex="-1">
        <h3 id="modal-title">删除任务「${esc(m.name)}」？</h3>
        <p>删除后会停止后续运行，已有的运行历史和对话会被保留。此操作不可撤销。</p>
        <div class="modal-actions">
          <button type="button" class="btn" data-action="modal-cancel">取消</button>
          <button type="button" class="btn danger-solid" data-action="modal-confirm" ${busy ? 'disabled' : ''}>${busy ? '<span class="spinner" aria-hidden="true"></span>正在删除…' : '确认删除'}</button>
        </div>
      </div>
    </div>`;
  const cancel = root.querySelector('[data-action="modal-cancel"]');
  if (cancel) cancel.focus();
}

function trapFocus(event) {
  const root = document.getElementById('modal-root');
  const dialog = root?.querySelector('.modal');
  if (!dialog) return;
  const focusables = [...dialog.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
    .filter((el) => !el.disabled && el.offsetParent !== null);
  if (focusables.length === 0) { event.preventDefault(); dialog.focus(); return; }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
    event.preventDefault(); last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault(); first.focus();
  }
}

// ---------------------------------------------------------------- theme

function resolveTheme() {
  const pref = state.themePref;
  if (pref === 'light' || pref === 'dark') return pref;
  if (state.hostTheme === 'light' || state.hostTheme === 'dark') return state.hostTheme;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function applyTheme() {
  state.resolvedTheme = resolveTheme();
  document.documentElement.dataset.theme = state.resolvedTheme;
}

function initTheme() {
  try { state.themePref = localStorage.getItem(THEME_KEY) || 'auto'; } catch { state.themePref = 'auto'; }
  applyTheme();
  let sub = null;
  try {
    const ui = window.miniapp?.host?.ui;
    if (ui && typeof ui.subscribe === 'function') {
      sub = ui.subscribe(
        (snapshot) => {
          if (snapshot && (snapshot.theme === 'light' || snapshot.theme === 'dark')) {
            state.hostTheme = snapshot.theme;
            applyTheme();
            const btn = document.querySelector('[data-action="toggle-theme"]');
            if (btn) btn.innerHTML = state.resolvedTheme === 'dark' ? ICON.sun : ICON.moon;
          }
        },
        { onError: () => {} },
      );
    }
  } catch { /* host UI unavailable */ }
  window.addEventListener('pagehide', () => { try { sub?.dispose?.(); } catch { /* ignore */ } }, { once: true });
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
    if (state.themePref === 'auto' && !state.hostTheme) applyTheme();
  });
}

function toggleTheme() {
  const next = state.resolvedTheme === 'dark' ? 'light' : 'dark';
  state.themePref = next;
  try { localStorage.setItem(THEME_KEY, next); } catch { /* ignore */ }
  applyTheme();
  render();
}

// ---------------------------------------------------------------- header

function headerHtml() {
  return `
    <header class="topbar">
      <div class="topbar-brand">
        <span class="brand-mark" aria-hidden="true">${ICON.clock}</span>
        <div>
          <h1>定时任务指挥台</h1>
          <p class="subtitle">管理 MiniMax Code 定时任务：启停、产出、问题与未来排期</p>
        </div>
      </div>
      <div class="topbar-actions">
        <button class="icon-btn" type="button" data-action="toggle-theme" aria-label="切换明暗主题" title="切换明暗主题">${state.resolvedTheme === 'dark' ? ICON.sun : ICON.moon}</button>
        <button class="icon-btn" type="button" data-action="refresh" aria-label="刷新数据" title="刷新数据">${state.refreshing ? '<span class="spinner" aria-hidden="true"></span>' : ICON.refresh}</button>
        <a class="btn primary" href="#/new">${ICON.plus}<span>新建任务</span></a>
      </div>
    </header>`;
}

// ---------------------------------------------------------------- list view

function renderKpiBand(ov, now) {
  const s = ov.summary;
  const up = s.nextUp;
  const nextHtml = up
    ? `<p class="kpi-next-name" title="${esc(up.name)}">${esc(up.name)}</p>
       <div class="kpi-next-when"><span class="num">${fmtDTFull(up.atMs)} ${weekdayOf(up.atMs)}</span><span class="kpi-countdown">还有<span class="countdown" data-countdown="${up.atMs}">${countdownText(up.atMs, now)}</span></span></div>`
    : `<p class="kpi-next-name" style="color: var(--mcode-text-muted); font-weight: 500;">暂无计划运行</p>
       <div class="kpi-next-when">${s.total ? '当前没有已启用的任务' : '新建一个任务后，这里会显示最近一次即将开始的运行'}</div>`;
  const week = s.week;
  return `
    <section class="kpi-band" aria-label="总体概况">
      <article class="kpi">
        <h2 class="kpi-label">下一次运行</h2>
        ${nextHtml}
      </article>
      <article class="kpi">
        <h2 class="kpi-label">已启用</h2>
        <div class="kpi-value">${s.active}<span class="unit">/ ${s.total} 个任务</span></div>
        <p class="kpi-sub">已暂停 ${s.paused}${s.completed ? ` · 已完成 ${s.completed}` : ''}${s.other ? ` · 其他 ${s.other}` : ''}</p>
      </article>
      <article class="kpi">
        <h2 class="kpi-label">近 7 天运行</h2>
        <div class="kpi-value">${week.runs}<span class="unit">次</span></div>
        <p class="kpi-sub">${week.runs ? `成功率 ${pct(week.successRate)}（${week.ok}/${week.runs}）` : '暂无运行记录'}</p>
      </article>
      <article class="kpi">
        <h2 class="kpi-label">近 7 天问题</h2>
        <div class="kpi-value${week.failed ? ' danger' : ''}">${week.failed}<span class="unit">次失败</span></div>
        <p class="kpi-sub">${week.failed ? '进入任务详情查看错误原因' : '没有失败的运行'}</p>
      </article>
    </section>`;
}

function taskCardHtml(t, now) {
  const st = TASK_STATUS[t.status] || TASK_STATUS.unknown;
  const pill = `<span class="pill ${st.cls}"><span class="dot"></span>${st.label}</span>`;
  let nextText = '';
  if (t.status === 'active' && t.nextRunAtMs) {
    nextText = `下次 ${fmtDT(t.nextRunAtMs)} · <span data-rel-future="${t.nextRunAtMs}">${relFutureText(t.nextRunAtMs, now)}</span>`;
  } else if (t.status === 'paused') {
    nextText = t.upcoming?.[0] ? `恢复后预计 ${fmtDT(t.upcoming[0])}` : '已暂停';
  } else if (t.status === 'completed') {
    nextText = '所有计划运行已完成';
  } else if (t.status === 'expired') {
    nextText = '已过期，未执行';
  } else {
    nextText = '';
  }

  const chips = [];
  if (t.schedule.kind === 'cron') {
    chips.push(`<code class="chip mono">${esc(t.schedule.expression || '—')}</code>`);
    chips.push(`<span class="chip">${esc(t.schedule.description)}</span>`);
    if (t.schedule.timezone) chips.push(`<span class="chip">${esc(t.schedule.timezone)}</span>`);
  } else if (t.schedule.kind === 'once') {
    chips.push(`<span class="chip">一次性</span>`);
    if (t.schedule.runAtMs) chips.push(`<span class="chip num">${fmtDTFull(t.schedule.runAtMs)}</span>`);
  } else {
    chips.push('<span class="chip">排期未知</span>');
  }
  chips.push(`<span class="chip">${esc(sessionModeLabel(t))}</span>`);

  let lastHtml = '';
  const lr = t.lastRun;
  if (lr) {
    const op = outcomePill(lr.outcome.kind);
    const dur = fmtDur(lr.durationMs);
    const parts = [`<span>${fmtDTSec(lr.createdAtMs)}</span>`];
    if (dur) parts.push(`<span>用时 ${dur}</span>`);
    let snippet = '';
    if (lr.outcome.kind === 'failed' || lr.outcome.kind === 'aborted') {
      snippet = `<p class="task-last-snippet error">${esc(lr.outcome.message || lr.outcome.title)}</p>`;
    } else if (lr.output && lr.output.snippet) {
      snippet = `<p class="task-last-snippet">${esc(lr.output.snippet)}</p>`;
    } else if (lr.outcome.kind === 'running' || lr.outcome.kind === 'queued') {
      snippet = `<p class="task-last-snippet muted">${esc(lr.outcome.title)}</p>`;
    } else {
      snippet = `<p class="task-last-snippet muted">${esc(lr.outcome.title)}</p>`;
    }
    lastHtml = `
      <div class="task-last">
        <div class="task-last-line">
          <span class="pill sm ${op.cls}">${op.icon}<span>${esc(lr.outcome.label)}</span></span>
          <span>最近运行</span>
          ${parts.join('<span>·</span>')}
        </div>
        ${snippet}
      </div>`;
  } else {
    const note = t.status === 'active' && t.nextRunAtMs
      ? `尚未运行 · 首次运行预计 ${fmtDT(t.nextRunAtMs)}`
      : '尚未运行过';
    lastHtml = `
      <div class="task-last">
        <div class="task-last-line"><span class="pill sm pill-neutral">${ICON.info}<span>未运行</span></span><span>${esc(note)}</span></div>
      </div>`;
  }

  return `
    <li>
      <a class="task-card" data-status="${esc(t.status)}" href="#/task/${encodeURIComponent(t.id)}">
        <div class="task-card-top">
          ${pill}
          <h3 class="task-name">${esc(t.name)}</h3>
          <span class="task-next">${nextText}${ICON.chevronRight.replace('<svg ', '<svg class="chevron" ')}</span>
        </div>
        <div class="chips">${chips.join('')}</div>
        ${lastHtml}
      </a>
    </li>`;
}

function viewList() {
  const now = Date.now();
  if (state.overviewError && !state.overview) {
    return statePanelHtml('error', '无法读取任务数据', state.overviewError.message || '本地服务暂时不可用', '重试', 'retry');
  }
  if (!state.overview) {
    return '<div class="boot" role="status"><span class="spinner" aria-hidden="true"></span><span>正在读取定时任务…</span></div>';
  }
  const ov = state.overview;
  const tasks = ov.tasks || [];
  let body;
  if (tasks.length === 0) {
    body = `
      <section class="state-panel" aria-labelledby="empty-title">
        <div class="state-icon" aria-hidden="true">${ICON.calendar}</div>
        <h2 id="empty-title">还没有定时任务</h2>
        <p>定时任务由 MiniMax Code 的调度器按排期执行。创建后，你可以在这里控制启停，查看每次运行的产出、遇到的问题和接下来的运行排期。</p>
        <a class="btn primary" href="#/new">${ICON.plus}<span>新建第一个任务</span></a>
      </section>`;
  } else {
    const cards = tasks.map((t) => taskCardHtml(t, now)).join('');
    body = `
      <section class="tasks-section" aria-labelledby="tasks-title">
        <div class="section-head"><h2 id="tasks-title">任务</h2><span class="count">共 ${tasks.length} 个</span></div>
        <ul class="task-list">${cards}</ul>
      </section>`;
  }
  return `${renderKpiBand(ov, now)}${body}`;
}

function statePanelHtml(kind, title, message, actionLabel, action) {
  return `
    <section class="state-panel${kind === 'error' ? ' error' : ''}" role="${kind === 'error' ? 'alert' : 'status'}">
      <div class="state-icon" aria-hidden="true">${kind === 'error' ? ICON.alert : ICON.info}</div>
      <h2>${esc(title)}</h2>
      <p>${esc(message)}</p>
      ${actionLabel ? `<button type="button" class="btn" data-action="${esc(action)}">${esc(actionLabel)}</button>` : ''}
    </section>`;
}

// ---------------------------------------------------------------- detail view

function renderUpcoming(task, now) {
  if (!task.upcoming || task.upcoming.length === 0) return '';
  const items = task.upcoming.map((ts) => {
    const first = ts === task.upcoming[0];
    return `<li class="upcoming-item">
        <span class="u-date num">${fmtDTFull(ts)}</span>
        <span class="u-week">${weekdayOf(ts)}</span>
        ${first ? '<span class="chip accent">下一次</span>' : ''}
        <span class="u-rel" data-rel-future="${ts}">${relFutureText(ts, now)}</span>
      </li>`;
  }).join('');
  return `<ul class="upcoming-list" aria-label="接下来计划的运行时间">${items}</ul>`;
}

function planPanelHtml(task, now) {
  const st = TASK_STATUS[task.status] || TASK_STATUS.unknown;
  let top = '';
  const cron = task.schedule.kind === 'cron';
  const first = task.upcoming?.[0] ?? null;

  if (task.status === 'active' && task.nextRunAtMs) {
    top = `
      <div class="next-run-box">
        <p class="next-run-label">下次运行</p>
        <div class="next-run-time"><span>${fmtDTFull(task.nextRunAtMs)}</span><span class="weekday">${weekdayOf(task.nextRunAtMs)}</span></div>
        <p class="next-run-rel">还有 <span class="countdown num" data-countdown="${task.nextRunAtMs}">${countdownText(task.nextRunAtMs, now)}</span></p>
      </div>`;
  } else if (task.status === 'paused') {
    top = `
      <div class="next-run-box paused">
        <p class="next-run-label">已暂停</p>
        <div class="next-run-time"><span style="font-size: 16px; font-weight: 500;">${first ? `恢复后预计 ${fmtDTFull(first)}` : '恢复后按排期继续'}</span></div>
        ${first ? `<p class="next-run-rel">${weekdayOf(first)} · <span data-rel-future="${first}">${relFutureText(first, now)}</span></p>` : ''}
      </div>`;
  } else if (task.status === 'completed') {
    top = `<div class="next-run-box paused"><p class="next-run-label">已完成</p><div class="next-run-time"><span style="font-size: 16px; font-weight: 500;">这个一次性任务已执行完毕</span></div></div>`;
  } else if (task.status === 'expired') {
    top = `<div class="next-run-box paused"><p class="next-run-label">已过期</p><div class="next-run-time"><span style="font-size: 16px; font-weight: 500;">计划时间已过，任务没有执行</span></div></div>`;
  } else if (task.nextRunAtMs) {
    top = `<div class="next-run-box"><p class="next-run-label">下次运行</p><div class="next-run-time"><span>${fmtDTFull(task.nextRunAtMs)}</span></div></div>`;
  }

  const moreThanNext = task.upcoming && task.upcoming.length > 1;
  const upcomingTitle = task.status === 'paused' ? '恢复后的预计运行时间' : '接下来的运行计划';
  const upcomingHtml = moreThanNext ? `<p class="subhead">${upcomingTitle}</p>${renderUpcoming(task, now)}` : '';

  let noteHtml = '';
  if (cron && task.schedule.valid) {
    noteHtml += `<p class="note-line">${ICON.info}<span>按 <code class="mono">${esc(task.schedule.expression)}</code>（${esc(task.schedule.timezone || 'UTC')}）预测，实际触发以 MiniMax Code 调度器为准。</span></p>`;
  }
  if (task.upcomingNote) {
    noteHtml += `<p class="note-line warn">${ICON.alert}<span>${esc(task.upcomingNote)}</span></p>`;
  }
  if (task.schedule.kind === 'cron' && !task.schedule.valid) {
    noteHtml += `<p class="note-line warn">${ICON.alert}<span>排期表达式或时区无效，无法预测后续运行时间。</span></p>`;
  }

  const schedState = task.scheduler ? ({
    active: '已启用', cancelled: '已暂停', completed: '已完成', expired: '已过期',
  }[task.scheduler.state] || task.scheduler.state) : '无调度记录';

  return `
    <section class="panel" aria-labelledby="plan-title">
      <h3 id="plan-title">排期与未来计划</h3>
      ${top}
      ${upcomingHtml}
      ${noteHtml}
      <dl class="facts">
        <dt>调度状态</dt><dd>${esc(schedState)}</dd>
        <dt>本轮排期已触发</dt><dd>${task.scheduler ? `${task.scheduler.runCount} 次` : '—'}</dd>
        <dt>排期规则</dt><dd>${cron ? `<code class="mono">${esc(task.schedule.expression)}</code> · ${esc(task.schedule.timezone || '—')}` : task.schedule.runAtMs ? `${fmtDTFull(task.schedule.runAtMs)} 运行一次` : '—'}</dd>
        <dt>任务 ID</dt><dd><code class="mono">${esc(task.id)}</code></dd>
      </dl>
    </section>`;
}

function goalPanelHtml(task) {
  const sessionText = task.sessionTargetMode === 'sessionId'
    ? (task.targetSessionId ? `复用指定对话（${task.targetSessionId}）` : '任务专用对话（首次运行时创建）')
    : '每次新建对话（每次运行独立）';
  return `
    <section class="panel" aria-labelledby="goal-title">
      <h3 id="goal-title">任务目标</h3>
      <p class="prompt-text">${esc(task.prompt || '')}</p>
      <dl class="meta-list">
        <dt>会话模式</dt><dd>${esc(sessionText)}</dd>
        <dt>智能体</dt><dd>${esc(task.agentName)}</dd>
        <dt>模型</dt><dd>${task.model ? esc(task.model) : '<span style="color: var(--mcode-text-muted)">继承默认模型</span>'}</dd>
        <dt>项目目录</dt><dd>${task.project ? `<span class="mono">${esc(task.project)}</span>` : '<span style="color: var(--mcode-text-muted)">默认工作目录</span>'}</dd>
        <dt>创建时间</dt><dd class="num">${fmtDTFull(task.createdAtMs)}</dd>
        <dt>最近修改</dt><dd class="num">${fmtDTFull(task.updatedAtMs)}</dd>
      </dl>
    </section>`;
}

function runItemHtml(run, now) {
  const kind = run.outcome.kind;
  const op = outcomePill(kind);
  const headBits = [`<span class="run-time num">${fmtDTSec(run.createdAtMs)}</span>`, `<span>${run.triggerSource === 'manual' ? '手动触发' : '定时触发'}</span>`];
  const dur = fmtDur(run.durationMs);
  if (dur) headBits.push(`<span>用时 ${dur}</span>`);
  const canOpen = canOpenSession() && run.sessionId && run.status === 'delivered';
  const openBtn = canOpen
    ? `<button type="button" class="link-btn" data-action="open-session" data-session="${esc(run.sessionId)}">在对话中查看 ${ICON.external}</button>`
    : '';
  const pillHtml = `<span class="pill sm ${op.cls}">${op.icon}${kind === 'running' || kind === 'queued' ? '<span class="spinner" aria-hidden="true"></span>' : ''}<span>${esc(run.outcome.label)}</span></span>`;

  let body = '';
  if (kind === 'failed' || kind === 'aborted') {
    const title = run.outcome.message || run.outcome.title || '运行失败';
    const code = run.outcome.code;
    body = `<div class="run-body"><div class="run-error">${code ? `<span class="err-code mono">${esc(code)}</span>` : ''}${esc(title)}</div></div>`;
  } else if (kind === 'running' || kind === 'queued') {
    const note = kind === 'running'
      ? `已投递，正在执行${run.claimedAtMs ? ` · 开始于 ${fmtDTSec(run.claimedAtMs)}` : ''}`
      : '已进入队列，等待调度执行';
    body = `<div class="run-body"><p class="run-status-note"><span class="spinner" aria-hidden="true"></span><span>${esc(note)}</span></p></div>`;
  } else if (run.output && run.output.text) {
    const expanded = state.expanded.has(run.runId);
    const isLong = run.output.text.length > 240 || run.output.text.split('\n').length > 6;
    const clamped = isLong && !expanded ? ' clamped' : '';
    const metaBits = [];
    if (run.output.model) metaBits.push(`<span>模型 ${esc(run.output.model)}</span>`);
    if (run.output.tokens != null) metaBits.push(`<span>${fmtNum(run.output.tokens)} tokens</span>`);
    if (run.output.stopReason && !['stop', 'end_turn', 'endTurn', 'stop_sequence'].includes(run.output.stopReason)) {
      metaBits.push(`<span>结束原因 ${esc(run.output.stopReason)}</span>`);
    }
    body = `
      <div class="run-body">
        <p class="run-output${clamped}">${esc(run.output.text)}</p>
        ${(isLong || metaBits.length) ? `<div class="run-meta">${metaBits.join('')}${isLong ? `<button type="button" class="text-btn" data-action="toggle-output" data-run="${esc(run.runId)}">${expanded ? '收起' : '展开全文'}</button>` : ''}</div>` : ''}
      </div>`;
  } else if (kind === 'empty') {
    body = `<div class="run-body"><p class="run-output empty">已投递到对话，但没有文字产出。</p></div>`;
  } else {
    body = `<div class="run-body"><p class="run-output empty">等待产出…</p></div>`;
  }

  return `
    <li class="run-item" data-kind="${esc(kind)}" data-run-id="${esc(run.runId)}">
      <div class="run-head">
        ${pillHtml}
        ${headBits.join('<span>·</span>')}
        <span class="spacer"></span>
        ${openBtn}
      </div>
      ${body}
    </li>`;
}

function runsPanelHtml(task, now) {
  const runs = task.runs || [];
  const failedTotal = task.stats.failed;
  let issueHtml = '';
  if (failedTotal > 0) {
    const lastIssue = runs.find((r) => r.outcome.kind === 'failed' || r.outcome.kind === 'aborted');
    const detail = lastIssue
      ? `<p>最近一次：${esc(fmtDTFull(lastIssue.createdAtMs))}${lastIssue.outcome.code ? ` · ${esc(lastIssue.outcome.code)}` : ''} · ${esc(lastIssue.outcome.message || lastIssue.outcome.title)}</p>`
      : '<p>部分历史运行失败，展开下方记录查看详情。</p>';
    issueHtml = `<div class="issue-banner" role="alert">${ICON.alert}<div><strong>遇到问题：共 ${failedTotal} 次运行失败</strong>${detail}</div></div>`;
  }
  let listHtml;
  if (runs.length === 0) {
    listHtml = `<div class="state-panel" style="padding: 22px 16px; border-style: dashed; background: transparent;">
        <p style="margin: 0;">尚无运行记录。第一次运行后，产出、用时与用量会显示在这里。</p>
      </div>`;
  } else {
    listHtml = `<ol class="run-list">${runs.map((r) => runItemHtml(r, now)).join('')}</ol>`;
  }
  const countBits = [`共 ${task.stats.total} 次`];
  if (task.stats.failed) countBits.push(`失败 ${task.stats.failed} 次`);
  if (task.stats.total > runs.length) countBits.push(`显示最近 ${runs.length} 次`);
  return `
    <section class="panel" aria-labelledby="runs-title">
      <div class="panel-head"><h3 id="runs-title">运行历史与产出</h3><span class="count">${esc(countBits.join(' · '))}</span></div>
      ${issueHtml}
      ${listHtml}
    </section>`;
}

function detailHtml(task, now) {
  const st = TASK_STATUS[task.status] || TASK_STATUS.unknown;
  const busy = state.busy && state.busy.id === task.id ? state.busy.action : null;
  const chips = [];
  if (task.schedule.kind === 'cron') {
    chips.push(`<code class="chip mono">${esc(task.schedule.expression || '—')}</code>`);
    chips.push(`<span class="chip">${esc(task.schedule.description)}</span>`);
    if (task.schedule.timezone) chips.push(`<span class="chip">${esc(task.schedule.timezone)}</span>`);
  } else if (task.schedule.kind === 'once') {
    chips.push('<span class="chip">一次性</span>');
    if (task.schedule.runAtMs) chips.push(`<span class="chip num">${fmtDTFull(task.schedule.runAtMs)}</span>`);
  }
  chips.push(`<span class="chip">${esc(sessionModeLabel(task))}</span>`);

  const isActive = task.status === 'active';
  const toggleLabel = isActive ? '暂停' : '恢复';
  const toggleAction = isActive ? 'pause' : 'resume';
  const toggleDisabled = busy || (state.busy != null);
  const toggleBtn = (task.status === 'active' || task.status === 'paused')
    ? `<button type="button" class="btn" data-action="toggle-enabled" ${toggleDisabled ? 'disabled' : ''}>${busy === toggleAction ? '<span class="spinner" aria-hidden="true"></span>' : ''}<span>${busy === toggleAction ? (isActive ? '正在暂停…' : '正在恢复…') : toggleLabel}</span></button>`
    : '';

  let bannerHtml = '';
  if (state.banner) {
    if (state.banner.kind === 'busy') {
      bannerHtml = `<div class="write-banner" role="status"><span class="spinner" aria-hidden="true"></span><div class="banner-body">${esc(state.banner.message)}<div style="font-size:12px;color:var(--mcode-text-muted);">通过智能体调用定时任务工具，通常需要几秒。</div></div></div>`;
    } else {
      bannerHtml = `<div class="write-banner error" role="alert">${ICON.alert}<div class="banner-body">${esc(state.banner.message)}</div><button type="button" class="banner-close" data-action="banner-close" aria-label="关闭提示">${ICON.x}</button></div>`;
    }
  }

  return `
    <nav class="back-row" aria-label="返回"><a class="back-link" href="#/">${ICON.arrowLeft}<span>任务列表</span></a></nav>
    <header class="detail-head">
      <div class="detail-title">
        <div class="detail-title-row">
          <span class="pill ${st.cls}"><span class="dot"></span>${esc(st.label)}</span>
          <h2>${esc(task.name)}</h2>
        </div>
        <div class="chips">${chips.join('')}</div>
      </div>
      <div class="detail-actions">
        ${toggleBtn}
        <a class="btn" href="#/edit/${encodeURIComponent(task.id)}">编辑</a>
        <button type="button" class="btn danger" data-action="delete-task" ${state.busy != null ? 'disabled' : ''}>删除</button>
      </div>
    </header>
    ${bannerHtml}
    <div class="detail-grid">
      <aside class="detail-aside">
        ${planPanelHtml(task, now)}
        ${goalPanelHtml(task)}
      </aside>
      ${runsPanelHtml(task, now)}
    </div>`;
}

function viewDetail() {
  const r = state.route;
  if (state.detailError && !state.detail) {
    const notFound = state.detailError.code === 'NOT_FOUND';
    return `
      <nav class="back-row"><a class="back-link" href="#/">${ICON.arrowLeft}<span>任务列表</span></a></nav>
      ${statePanelHtml('error', notFound ? '找不到这个任务' : '无法读取任务详情', notFound ? '它可能已被删除，或从未存在。' : (state.detailError.message || '请稍后重试'), notFound ? '返回任务列表' : '重试', notFound ? 'go-list' : 'retry-detail')}`;
  }
  if (!state.detail || state.detail.task.id !== r.id) {
    return `
      <nav class="back-row"><a class="back-link" href="#/">${ICON.arrowLeft}<span>任务列表</span></a></nav>
      <div class="boot" role="status"><span class="spinner" aria-hidden="true"></span><span>正在读取任务详情…</span></div>`;
  }
  return detailHtml(state.detail.task, Date.now());
}

// ---------------------------------------------------------------- form view

function timezoneSelectOptions(selected) {
  const list = [...TZ_OPTIONS];
  const local = browserTimeZone();
  if (!list.includes(local)) list.unshift(local);
  if (selected && !list.includes(selected)) list.unshift(selected);
  return list.map((tz) => `<option value="${esc(tz)}"${tz === selected ? ' selected' : ''}>${esc(tz)}${tz === local ? '（本机）' : ''}</option>`).join('');
}

function initCreateForm() {
  const ov = state.overview;
  const agents = ov?.agents?.agents || [];
  const primary = agents.find((a) => a.primary) || agents[0] || null;
  const localTz = browserTimeZone();
  const tz = TZ_OPTIONS.includes(localTz) || localTz === 'UTC' ? localTz : 'Asia/Shanghai';
  const onceDefault = new Date(Date.now() + 10 * 60 * 1000);
  onceDefault.setSeconds(0, 0);
  state.form = {
    mode: 'create',
    taskId: null,
    canEditSchedule: true,
    original: null,
    values: {
      name: '',
      prompt: '',
      mode: 'cron',
      expression: '0 9 * * *',
      preset: '每天 09:00',
      timezone: tz,
      atLocal: toLocalInput(onceDefault.getTime()),
      sessionMode: 'new',
      agentName: primary ? primary.name : 'mavis',
      project: '',
      model: '',
      enabled: true,
    },
    errors: {},
    submitError: null,
    preview: { loading: true, valid: false, runs: [], description: null, error: null },
    submitting: false,
  };
  state.banner = null;
}

function initEditForm(task) {
  const expr = task.schedule.expression || '';
  const preset = PRESETS.find((p) => p.expr === expr)?.label || 'custom';
  state.form = {
    mode: 'edit',
    taskId: task.id,
    canEditSchedule: task.schedule.kind === 'cron',
    original: task,
    values: {
      name: task.name,
      prompt: task.prompt || '',
      mode: task.schedule.kind === 'once' ? 'once' : 'cron',
      expression: expr,
      preset,
      timezone: task.schedule.timezone || browserTimeZone(),
      atLocal: task.schedule.runAtMs ? toLocalInput(task.schedule.runAtMs) : '',
      sessionMode: task.sessionTargetMode === 'sessionId' ? 'dedicated' : 'new',
      agentName: task.agentName,
      project: task.project || '',
      model: task.model || '',
      enabled: task.status === 'active',
    },
    errors: {},
    submitError: null,
    preview: { loading: true, valid: false, runs: [], description: null, error: null },
    submitting: false,
  };
  state.banner = null;
}

function collectForm() {
  const f = state.form;
  if (!f) return;
  const val = (id) => {
    const el = document.getElementById(id);
    return el ? el.value : undefined;
  };
  const v = f.values;
  const name = val('f-name'); if (name !== undefined) v.name = name;
  const prompt = val('f-prompt'); if (prompt !== undefined) v.prompt = prompt;
  const expr = val('f-expression'); if (expr !== undefined) v.expression = expr;
  const tz = val('f-timezone'); if (tz !== undefined) v.timezone = tz;
  const at = val('f-once-at'); if (at !== undefined) v.atLocal = at;
  const agent = val('f-agent'); if (agent !== undefined) v.agentName = agent;
  const project = val('f-project'); if (project !== undefined) v.project = project;
  const model = val('f-model'); if (model !== undefined) v.model = model;
  const enabled = document.getElementById('f-enabled'); if (enabled) v.enabled = !!enabled.checked;
}

function previewHtml(p) {
  if (!p || p.loading) {
    return '<p class="preview-title">正在计算接下来的运行时间…</p>';
  }
  if (!p.valid) {
    return `<p class="preview-title">排期无效</p><span>${esc(p.error || '请检查排期设置')}</span>`;
  }
  if (!p.runs || p.runs.length === 0) {
    return '<p class="preview-title">没有可计算的未来运行时间</p><span>请检查排期表达式是否能在未来几年内匹配。</span>';
  }
  const now = Date.now();
  const title = p.runs.length === 1
    ? '计划运行时间'
    : `预计接下来 ${p.runs.length} 次运行${p.description ? ` · ${p.description}` : ''}`;
  const items = p.runs.map((ts) => `<li><span class="num">${fmtDTFull(ts)} ${weekdayOf(ts)}</span><span class="rel">${relFutureText(ts, now)}</span></li>`).join('');
  return `<p class="preview-title">${esc(title)}</p><ul>${items}</ul>`;
}

function renderPreviewDom() {
  const f = state.form;
  const box = document.getElementById('schedule-preview');
  if (!box || !f) return;
  const p = f.preview;
  box.className = `schedule-preview${p && !p.loading && !p.valid ? ' invalid' : ''}`;
  box.innerHTML = previewHtml(p);
}

async function runPreview() {
  const f = state.form;
  if (!f) return;
  if (f.mode === 'edit' && !f.canEditSchedule) return;
  const seq = ++previewSeq;
  const v = f.values;
  let body;
  if (v.mode === 'once') {
    const t = v.atLocal ? new Date(v.atLocal).getTime() : NaN;
    body = { kind: 'once', atMs: Number.isFinite(t) ? t : null };
  } else {
    body = { kind: 'cron', expression: v.expression, timezone: v.timezone };
  }
  f.preview = { loading: true, valid: false, runs: [], description: null, error: null };
  renderPreviewDom();
  try {
    const res = await api('/api/schedule/preview', { method: 'POST', body: JSON.stringify(body) });
    if (seq !== previewSeq || state.form !== f) return;
    f.preview = {
      loading: false, valid: !!res.valid, runs: res.runs || [],
      description: res.description || null, error: res.error || null,
    };
  } catch (error) {
    if (seq !== previewSeq || state.form !== f) return;
    f.preview = { loading: false, valid: false, runs: [], description: null, error: error.message || '预览失败' };
  }
  renderPreviewDom();
}

function schedulePreviewSoon() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => { runPreview(); }, 240);
}

function syncPresetSelect() {
  const f = state.form;
  if (!f) return;
  const match = PRESETS.find((p) => p.expr === f.values.expression.trim());
  f.values.preset = match ? match.label : 'custom';
  const sel = document.getElementById('f-preset');
  if (sel) sel.value = f.values.preset;
}

function fieldError(f, field) {
  return f.errors[field] ? `<p class="field-error" id="err-${field}">${esc(f.errors[field])}</p>` : '';
}

function viewForm() {
  const f = state.form;
  if (!f) {
    return '<div class="boot" role="status"><span class="spinner" aria-hidden="true"></span><span>正在准备表单…</span></div>';
  }
  const v = f.values;
  const isEdit = f.mode === 'edit';
  const disabled = f.submitting ? 'disabled' : '';
  const backHref = isEdit ? `#/task/${encodeURIComponent(f.taskId)}` : '#/';
  const title = isEdit ? '编辑任务' : '新建任务';
  const desc = isEdit
    ? '保存后，修改会通过本应用自带的智能体写入 MiniMax Code 的定时任务调度器；任务 ID、智能体和会话模式保持不变。'
    : '填写任务的目标与运行排期。创建后任务会交给 MiniMax Code 的调度器按排期执行。';
  const agents = state.overview?.agents?.agents || [];
  const invalidCls = (field) => (f.errors[field] ? ' invalid' : '');
  const aria = (field, extra = '') => `${f.errors[field] ? ` aria-invalid="true" aria-describedby="err-${field}"` : ''}${extra}`;

  const banner = f.submitError
    ? `<div class="write-banner error" role="alert">${ICON.alert}<div class="banner-body">${esc(f.submitError)}</div></div>`
    : '';
  const submittingBanner = f.submitting
    ? `<div class="write-banner" role="status"><span class="spinner" aria-hidden="true"></span><div class="banner-body">正在通过智能体执行，通常需要几秒，请稍候…</div></div>`
    : '';

  // --- basic fields
  const basicCard = `
    <section class="form-card" aria-labelledby="sec-basic">
      <h3 id="sec-basic">基本信息</h3>
      <div class="field${invalidCls('name')}">
        <label class="field-label" for="f-name">任务名称<span class="req" aria-hidden="true">*</span></label>
        <input class="input" id="f-name" name="name" type="text" maxlength="120" autocomplete="off" placeholder="例如：每日数据采集" value="${esc(v.name)}" ${disabled}${aria('name')} />
        ${fieldError(f, 'name')}
      </div>
      <div class="field${invalidCls('prompt')}">
        <label class="field-label" for="f-prompt">任务指令<span class="req" aria-hidden="true">*</span></label>
        <textarea class="textarea" id="f-prompt" name="prompt" rows="6" maxlength="8000" placeholder="写给一次全新运行的指令：说明期望的产出、数据范围和完成标准。" ${disabled}${aria('prompt')}>${esc(v.prompt)}</textarea>
        ${fieldError(f, 'prompt')}
        <p class="field-hint">每次运行都会按这段指令执行，它不会记得之前的对话，除非任务使用同一个专用对话。</p>
      </div>
    </section>`;

  // --- schedule card
  let scheduleBody = '';
  if (!isEdit) {
    scheduleBody += `
      <div class="field">
        <span class="field-label" id="lbl-mode">运行方式</span>
        <div class="segmented" role="group" aria-labelledby="lbl-mode">
          <button type="button" data-action="form-mode" data-value="cron" aria-pressed="${v.mode === 'cron' ? 'true' : 'false'}" ${disabled}>按周期重复</button>
          <button type="button" data-action="form-mode" data-value="once" aria-pressed="${v.mode === 'once' ? 'true' : 'false'}" ${disabled}>仅运行一次</button>
        </div>
      </div>`;
  }

  if (v.mode === 'cron') {
    const presetOpts = PRESETS.map((p) => `<option value="${esc(p.label)}"${v.preset === p.label ? ' selected' : ''}>${esc(p.label)}</option>`).join('');
    const canEditExpr = !isEdit || f.canEditSchedule;
    scheduleBody += `
      <div class="field-row">
        <div class="field">
          <label class="field-label" for="f-preset">常用排期</label>
          <select class="select" id="f-preset" ${canEditExpr && !f.submitting ? '' : 'disabled'}>
            <option value="custom"${v.preset === 'custom' ? ' selected' : ''}>自定义表达式</option>
            ${presetOpts}
          </select>
        </div>
        <div class="field${invalidCls('expression')}">
          <label class="field-label" for="f-expression">周期表达式<span class="req" aria-hidden="true">*</span></label>
          <input class="input mono" id="f-expression" type="text" spellcheck="false" autocomplete="off" placeholder="分 时 日 月 周，如 0 9 * * *" value="${esc(v.expression)}" ${canEditExpr ? disabled : 'disabled'}${aria('expression')} />
          ${fieldError(f, 'expression')}
        </div>
      </div>
      <div class="field${invalidCls('timezone')}">
        <label class="field-label" for="f-timezone">时区</label>
        <select class="select" id="f-timezone" ${canEditExpr ? disabled : 'disabled'}${aria('timezone')}>${timezoneSelectOptions(v.timezone)}</select>
        ${fieldError(f, 'timezone')}
        <p class="field-hint">五个字段依次是分、时、日、月、周。支持 <code class="mono">*</code>、列表 <code class="mono">1,15</code>、范围 <code class="mono">1-5</code> 和步长 <code class="mono">*/10</code>。</p>
      </div>
      <div class="schedule-preview" id="schedule-preview" aria-live="polite">${previewHtml(f.preview)}</div>`;
  } else if (isEdit) {
    const at = f.original?.schedule?.runAtMs || (v.atLocal ? new Date(v.atLocal).getTime() : null);
    scheduleBody += `
      <p class="field-hint" style="margin-top:0;">一次性任务只运行一次，计划时间创建后不可修改。${at ? `当前计划：<strong class="num">${fmtDTFull(at)}</strong>。` : ''}</p>`;
  } else {
    scheduleBody += `
      <div class="field${invalidCls('atMs')}">
        <label class="field-label" for="f-once-at">运行时间<span class="req" aria-hidden="true">*</span></label>
        <input class="input" id="f-once-at" type="datetime-local" value="${esc(v.atLocal)}" ${disabled}${aria('atMs')} />
        ${fieldError(f, 'atMs')}
        <p class="field-hint">按本机时区（${esc(browserTimeZone())}）解释。</p>
      </div>
      <div class="schedule-preview" id="schedule-preview" aria-live="polite">${previewHtml(f.preview)}</div>`;
  }

  const scheduleCard = `
    <section class="form-card" aria-labelledby="sec-schedule">
      <h3 id="sec-schedule">运行排期</h3>
      ${scheduleBody}
    </section>`;

  // --- execution card
  let execBody = '';
  if (!isEdit) {
    const sessionHint = v.sessionMode === 'dedicated'
      ? '首次运行时创建一个任务专用对话，之后的运行都在同一个对话里继续，适合连续跟踪同一件事。'
      : '每次运行都创建一个独立的新对话，适合提醒、日报这类互不依赖的任务。';
    execBody += `
      <div class="field">
        <span class="field-label" id="lbl-session">会话模式</span>
        <div class="segmented" role="group" aria-labelledby="lbl-session">
          <button type="button" data-action="form-session" data-value="new" aria-pressed="${v.sessionMode === 'new' ? 'true' : 'false'}" ${disabled}>每次新建对话</button>
          <button type="button" data-action="form-session" data-value="dedicated" aria-pressed="${v.sessionMode === 'dedicated' ? 'true' : 'false'}" ${disabled}>任务专用对话</button>
        </div>
        <p class="field-hint">${esc(sessionHint)}</p>
      </div>`;
  } else {
    execBody += `
      <div class="field">
        <span class="field-label">会话模式</span>
        <p class="field-hint" style="margin-top:0;">${esc(sessionModeLabel(f.original))} · 创建后不可更改</p>
      </div>`;
  }

  let agentField;
  if (!isEdit) {
    const agentOpts = agents.length > 0
      ? agents.map((a) => `<option value="${esc(a.name)}"${a.name === v.agentName ? ' selected' : ''}>${esc(a.displayName || a.name)}${a.primary ? '（默认）' : ''}</option>`).join('')
      : `<option value="${esc(v.agentName)}" selected>${esc(v.agentName)}</option>`;
    agentField = `
      <div class="field">
        <label class="field-label" for="f-agent">智能体</label>
        <select class="select" id="f-agent" ${disabled}>${agentOpts}</select>
        ${fieldError(f, 'agentName')}
      </div>`;
  } else {
    agentField = `
      <div class="field">
        <span class="field-label">智能体</span>
        <p class="field-hint" style="margin-top:0;">${esc(v.agentName)} · 创建后不可更改</p>
      </div>`;
  }

  execBody += `
    <div class="field-row">
      ${agentField}
      <div class="field">
        <label class="field-label" for="f-model">模型（可选）</label>
        <input class="input" id="f-model" type="text" autocomplete="off" spellcheck="false" placeholder="留空继承默认模型" value="${esc(v.model)}" ${disabled} />
      </div>
    </div>
    <div class="field${invalidCls('project')}">
      <label class="field-label" for="f-project">项目目录（可选）</label>
      <input class="input mono" id="f-project" type="text" autocomplete="off" spellcheck="false" placeholder="留空使用默认工作目录；填写绝对路径" value="${esc(v.project)}" ${disabled}${aria('project')} />
      ${fieldError(f, 'project')}
    </div>
    ${!isEdit ? `
    <div class="field">
      <label class="checkbox-row"><input type="checkbox" id="f-enabled" ${v.enabled ? 'checked' : ''} ${disabled} /><span>创建后立即启用（取消勾选则创建为暂停状态）</span></label>
    </div>` : ''}`;

  const execCard = `
    <section class="form-card" aria-labelledby="sec-exec">
      <h3 id="sec-exec">会话与执行</h3>
      ${execBody}
    </section>`;

  const submitLabel = isEdit ? '保存修改' : '创建任务';
  return `
    <nav class="back-row" aria-label="返回"><a class="back-link" href="${backHref}">${ICON.arrowLeft}<span>${isEdit ? '返回任务详情' : '返回任务列表'}</span></a></nav>
    <div class="form-shell">
      <div class="form-head">
        <h2>${title}</h2>
        <p>${esc(desc)}</p>
      </div>
      ${banner}
      ${submittingBanner}
      <form id="task-form" novalidate>
        ${basicCard}
        ${scheduleCard}
        ${execCard}
        <div class="form-actions">
          <span class="form-note">${f.submitting ? '<span class="spinner" aria-hidden="true"></span>正在执行…' : ''}</span>
          <a class="btn" href="${backHref}">取消</a>
          <button type="submit" class="btn primary" ${disabled}>${f.submitting ? '<span class="spinner" aria-hidden="true"></span><span>正在执行…</span>' : esc(submitLabel)}</button>
        </div>
      </form>
    </div>`;
}

function focusFirstError(f) {
  const order = ['name', 'prompt', 'expression', 'timezone', 'atMs', 'project', 'agentName'];
  for (const field of order) {
    if (!f.errors[field]) continue;
    const map = { name: 'f-name', prompt: 'f-prompt', expression: 'f-expression', timezone: 'f-timezone', atMs: 'f-once-at', project: 'f-project', agentName: 'f-agent' };
    const el = document.getElementById(map[field]);
    if (el) { el.focus(); try { el.scrollIntoView({ block: 'center' }); } catch { /* ignore */ } return; }
  }
}

async function submitForm() {
  const f = state.form;
  if (!f || f.submitting) return;
  collectForm();
  f.errors = {};
  f.submitError = null;
  const v = f.values;
  if (!v.name.trim()) f.errors.name = '请填写任务名称';
  if (!v.prompt.trim()) f.errors.prompt = '请填写任务指令';
  if (f.mode === 'create') {
    if (!v.agentName) f.errors.agentName = '请选择智能体';
    if (v.mode === 'once' && !v.atLocal) f.errors.atMs = '请选择运行时间';
  }
  const cronEditable = f.mode === 'create' ? v.mode === 'cron' : f.canEditSchedule;
  if (cronEditable && f.preview && !f.preview.loading && !f.preview.valid) {
    f.errors.expression = f.preview.error || '排期无效';
  }
  if (Object.keys(f.errors).length > 0) {
    render();
    focusFirstError(f);
    return;
  }

  f.submitting = true;
  render();
  try {
    if (f.mode === 'create') {
      const body = {
        name: v.name, prompt: v.prompt, mode: v.mode, sessionMode: v.sessionMode,
        agentName: v.agentName, project: v.project, model: v.model, enabled: !!v.enabled,
      };
      if (v.mode === 'cron') { body.expression = v.expression; body.timezone = v.timezone; }
      else body.atMs = new Date(v.atLocal).getTime();
      const res = await api('/api/tasks', { method: 'POST', body: JSON.stringify(body) });
      f.submitting = false;
      pushToast('ok', '任务已创建');
      await loadOverview();
      navigate(`#/task/${encodeURIComponent(res.cronId)}`);
      return;
    }
    const body = { name: v.name, prompt: v.prompt, project: v.project, model: v.model };
    if (f.canEditSchedule) { body.expression = v.expression; body.timezone = v.timezone; }
    const res = await api(`/api/tasks/${encodeURIComponent(f.taskId)}`, { method: 'PATCH', body: JSON.stringify(body) });
    f.submitting = false;
    pushToast('ok', res.unchanged ? '没有需要保存的修改' : '修改已保存');
    await loadOverview();
    navigate(`#/task/${encodeURIComponent(f.taskId)}`);
  } catch (error) {
    f.submitting = false;
    if (error.field) {
      f.errors[error.field] = error.message;
      render();
      focusFirstError(f);
    } else {
      f.submitError = error.message || '操作失败，请重试';
      render();
      window.scrollTo(0, 0);
    }
  }
}

// ---------------------------------------------------------------- mutations on detail

async function toggleEnabled(task) {
  if (state.busy) return;
  const action = task.status === 'active' ? 'pause' : 'resume';
  state.busy = { action, id: task.id };
  state.banner = { kind: 'busy', message: action === 'pause' ? '正在暂停任务…' : '正在恢复任务…' };
  render();
  try {
    await api(`/api/tasks/${encodeURIComponent(task.id)}/${action}`, { method: 'POST' });
    await Promise.all([loadDetail(task.id), loadOverview()]);
    state.banner = null;
    pushToast('ok', action === 'pause' ? '任务已暂停，后续排期不再触发' : '任务已恢复，将按排期继续运行');
  } catch (error) {
    state.banner = { kind: 'error', message: error.message || '操作失败，请重试' };
  } finally {
    state.busy = null;
    render();
  }
}

async function confirmDelete() {
  const m = state.modal;
  if (!m || state.busy) return;
  state.busy = { action: 'delete', id: m.taskId };
  renderModal();
  try {
    await api(`/api/tasks/${encodeURIComponent(m.taskId)}`, { method: 'DELETE' });
    state.modal = null;
    state.busy = null;
    renderModal();
    pushToast('ok', '任务已删除');
    await loadOverview();
    navigate('#/');
  } catch (error) {
    state.busy = null;
    state.modal = null;
    renderModal();
    state.banner = { kind: 'error', message: error.message || '删除失败，请重试' };
    render();
  }
}

async function openSession(sessionId) {
  const nav = window.miniapp?.host?.navigation;
  if (!nav || typeof nav.open !== 'function') { pushToast('error', '当前环境不支持跳转到对话'); return; }
  try {
    await nav.open({ id: 'session', sessionId, source: 'local' });
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : '';
    pushToast('error', code === 'TARGET_UNAVAILABLE' ? '无法打开该对话，它可能已被删除' : '打开对话失败，请稍后重试');
  }
}

// ---------------------------------------------------------------- routing & render

function parseRoute() {
  const h = location.hash || '';
  let m;
  if ((m = h.match(/^#\/task\/([A-Za-z0-9_-]{8,80})$/))) return { name: 'detail', id: m[1] };
  if (h === '#/new') return { name: 'new' };
  if ((m = h.match(/^#\/edit\/([A-Za-z0-9_-]{8,80})$/))) return { name: 'edit', id: m[1] };
  return { name: 'list' };
}

function navigate(hash) {
  if (location.hash === hash) { handleRoute(true); } else { location.hash = hash; }
}

function render() {
  const app = document.getElementById('app');
  if (!app) return;
  const y = window.scrollY;
  const r = state.route;
  let body = '';
  if (r.name === 'list') body = viewList();
  else if (r.name === 'detail') body = viewDetail();
  else body = viewForm();
  app.innerHTML = `${headerHtml()}${body}`;
  if (window.scrollY !== y) window.scrollTo(0, y);
  tick();
}

function tick() {
  const now = Date.now();
  document.querySelectorAll('[data-countdown]').forEach((el) => {
    const ts = Number(el.dataset.countdown);
    if (Number.isFinite(ts)) el.textContent = countdownText(ts, now);
  });
  document.querySelectorAll('[data-rel-future]').forEach((el) => {
    const ts = Number(el.dataset.relFuture);
    if (Number.isFinite(ts)) el.textContent = relFutureText(ts, now);
  });
  document.querySelectorAll('[data-rel-past]').forEach((el) => {
    const ts = Number(el.dataset.relPast);
    if (Number.isFinite(ts)) el.textContent = relPastText(ts, now);
  });
}

async function handleRoute(resetScroll = true) {
  state.route = parseRoute();
  if (state.modal) { state.modal = null; renderModal(); }
  state.banner = null;
  try { localStorage.setItem(VIEW_KEY, location.hash || '#/'); } catch { /* ignore */ }
  const r = state.route;
  clearTimeout(previewTimer);
  if (r.name === 'list') {
    state.form = null;
    render();
    if (resetScroll) window.scrollTo(0, 0);
    await loadOverview();
    if (state.route.name === 'list') render();
    return;
  }
  if (r.name === 'detail') {
    state.form = null;
    if (!state.detail || state.detail.task.id !== r.id) { state.detail = null; state.detailError = null; }
    render();
    if (resetScroll) window.scrollTo(0, 0);
    await loadDetail(r.id);
    if (state.route.name === 'detail' && state.route.id === r.id) render();
    return;
  }
  if (r.name === 'new') {
    state.detail = null;
    if (!state.overview) {
      render();
      await loadOverview();
      if (state.route.name !== 'new') return;
    }
    initCreateForm();
    render();
    if (resetScroll) window.scrollTo(0, 0);
    runPreview();
    return;
  }
  // edit
  state.form = null;
  render();
  let task = state.detail && state.detail.task.id === r.id ? state.detail.task : null;
  if (!task) {
    state.detail = null;
    await loadDetail(r.id);
    if (state.route.name !== 'edit' || state.route.id !== r.id) return;
    task = state.detail && state.detail.task.id === r.id ? state.detail.task : null;
  }
  if (!task) { render(); return; }
  initEditForm(task);
  render();
  if (resetScroll) window.scrollTo(0, 0);
  if (task.schedule.kind === 'cron') runPreview();
}

// ---------------------------------------------------------------- events

document.addEventListener('click', (event) => {
  const target = event.target instanceof Element ? event.target.closest('[data-action]') : null;
  if (!target) return;
  const action = target.dataset.action;

  if (action === 'toggle-theme') { event.preventDefault(); toggleTheme(); return; }
  if (action === 'refresh') {
    event.preventDefault();
    if (state.refreshing) return;
    state.refreshing = true;
    render();
    Promise.resolve(refreshCurrent(true)).finally(() => {
      state.refreshing = false;
      const btn = document.querySelector('[data-action="refresh"]');
      if (btn) btn.innerHTML = ICON.refresh;
      if (state.route.name !== 'list' && state.route.name !== 'detail') render();
    });
    return;
  }
  if (action === 'retry') { loadOverview().then(() => render()); return; }
  if (action === 'retry-detail') { if (state.route.name === 'detail') loadDetail(state.route.id).then(() => render()); return; }
  if (action === 'go-list') { navigate('#/'); return; }
  if (action === 'banner-close') { state.banner = null; render(); return; }

  if (action === 'modal-backdrop') {
    if (event.target === target) closeModal();
    return;
  }
  if (action === 'modal-cancel') { closeModal(); return; }
  if (action === 'modal-confirm') { confirmDelete(); return; }

  if (action === 'delete-task') {
    const task = state.detail?.task;
    if (task && !state.busy) openDeleteModal(task);
    return;
  }
  if (action === 'toggle-enabled') {
    const task = state.detail?.task;
    if (task && !state.busy) toggleEnabled(task);
    return;
  }
  if (action === 'toggle-output') {
    const runId = target.dataset.run;
    if (!runId) return;
    if (state.expanded.has(runId)) state.expanded.delete(runId); else state.expanded.add(runId);
    render();
    return;
  }
  if (action === 'open-session') {
    const sessionId = target.dataset.session;
    if (sessionId) openSession(sessionId);
    return;
  }

  // form segmented controls
  if (action === 'form-mode' || action === 'form-session') {
    const f = state.form;
    if (!f || f.submitting) return;
    collectForm();
    const value = target.dataset.value;
    if (action === 'form-mode' && (value === 'cron' || value === 'once')) {
      if (f.values.mode === value) return;
      f.values.mode = value;
      syncPresetSelect();
      render();
      runPreview();
    } else if (action === 'form-session' && (value === 'new' || value === 'dedicated')) {
      if (f.values.sessionMode === value) return;
      f.values.sessionMode = value;
      render();
    }
    return;
  }
});

document.addEventListener('input', (event) => {
  const el = event.target;
  if (!(el instanceof HTMLElement)) return;
  const f = state.form;
  if (!f) return;
  if (el.id === 'f-expression') {
    f.values.expression = el.value;
    syncPresetSelect();
    schedulePreviewSoon();
  } else if (el.id === 'f-name') {
    f.values.name = el.value;
  } else if (el.id === 'f-prompt') {
    f.values.prompt = el.value;
  } else if (el.id === 'f-project') {
    f.values.project = el.value;
  } else if (el.id === 'f-model') {
    f.values.model = el.value;
  }
});

document.addEventListener('change', (event) => {
  const el = event.target;
  if (!(el instanceof HTMLElement)) return;
  const f = state.form;
  if (!f) return;
  if (el.id === 'f-preset') {
    const preset = PRESETS.find((p) => p.label === el.value);
    if (preset) {
      f.values.preset = preset.label;
      f.values.expression = preset.expr;
      const exprInput = document.getElementById('f-expression');
      if (exprInput) exprInput.value = preset.expr;
      runPreview();
    } else {
      f.values.preset = 'custom';
    }
  } else if (el.id === 'f-timezone') {
    f.values.timezone = el.value;
    schedulePreviewSoon();
  } else if (el.id === 'f-once-at') {
    f.values.atLocal = el.value;
    schedulePreviewSoon();
  } else if (el.id === 'f-agent') {
    f.values.agentName = el.value;
  } else if (el.id === 'f-enabled') {
    f.values.enabled = !!el.checked;
  }
});

document.addEventListener('submit', (event) => {
  if (event.target instanceof HTMLElement && event.target.id === 'task-form') {
    event.preventDefault();
    submitForm();
  }
});

document.addEventListener('keydown', (event) => {
  if (!state.modal) return;
  if (event.key === 'Escape') { event.preventDefault(); if (!state.busy) closeModal(); }
  else if (event.key === 'Tab') trapFocus(event);
});

// ---------------------------------------------------------------- lifecycle

async function boot() {
  initTheme();
  try {
    const stored = localStorage.getItem(VIEW_KEY);
    if (!location.hash && stored && stored.startsWith('#/')) {
      history.replaceState(null, '', stored);
    }
  } catch { /* ignore */ }
  state.route = parseRoute();
  window.addEventListener('hashchange', () => { handleRoute(true); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      try { localStorage.setItem(VIEW_KEY, location.hash || '#/'); } catch { /* ignore */ }
    } else {
      refreshCurrent(false);
    }
  });
  await handleRoute(true);
  setInterval(() => { if (document.visibilityState === 'visible') refreshCurrent(false); }, POLL_MS);
  setInterval(tick, 1000);
}

boot();
