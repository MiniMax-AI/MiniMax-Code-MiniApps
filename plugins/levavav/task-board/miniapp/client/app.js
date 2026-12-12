(() => {
  'use strict';

  const BASE = new URL('.', window.location.href).pathname.replace(/\/+$/, '');
  const api = (path) => `${BASE}/api${path}`;
  const i18n = window.TaskBoardI18n;
  const t = (key, params) => i18n.t(key, params);

  const PRIORITY_ORDER = { high: 0, medium: 1, low: 2 };
  const VIEW_KEY = 'task-board:view';
  const THEME_KEY = 'task-board:theme';
  const DISPLAY_KEY = 'task-board:display';
  const QUICK_VALUES = ['none', 'overdue', 'today', 'week'];
  const STATUS_FILTERS = ['all', 'todo', 'in_progress', 'done'];
  const THEME_MODES = ['auto', 'light', 'dark'];
  const ACTIVITY_DAYS = 14;
  const REPEAT_RULES = ['daily', 'weekdays', 'weekly', 'monthly', 'yearly'];

  const state = {
    tasks: [],
    loading: true,
    error: '',
    editingId: null,
    deletingId: null,
    /** @type {Set<string>} */
    selected: new Set(),
    /** @type {string | null} */
    dragId: null,
    view: {
      q: '',
      status: 'all',
      priority: 'all',
      sort: 'due',
      hideDone: false,
      quick: 'none',
      tag: '',
      archived: 'active',
      group: 'off',
    },
  };

  // Display preferences only change how the board looks, never what it holds.
  const display = { compact: false, wide: false };

  /** @type {{ id: string, title: string, done: boolean }[]} */
  let draftSubtasks = [];

  // The recovery note is shown once per page, not on every reload.
  let recoveryNoticeShown = false;

  // The task that was just created gets a short entrance animation.
  let freshTaskId = '';

  const el = {
    overview: document.getElementById('overview'),
    list: document.getElementById('task-list'),
    listTitle: document.getElementById('list-title'),
    listCount: document.getElementById('list-count'),
    selectAll: document.getElementById('select-all'),
    archiveToggle: document.getElementById('archive-toggle'),
    archiveCount: document.getElementById('archive-count'),
    skeleton: document.getElementById('skeleton'),
    empty: document.getElementById('empty'),
    emptyTitle: document.getElementById('empty-title'),
    emptyText: document.getElementById('empty-text'),
    emptyAction: document.getElementById('empty-action'),
    errorBanner: document.getElementById('error-banner'),
    errorText: document.getElementById('error-text'),
    retry: document.getElementById('retry'),
    refresh: document.getElementById('refresh'),
    undo: document.getElementById('undo'),
    help: document.getElementById('help'),
    search: document.getElementById('search'),
    priority: document.getElementById('priority'),
    sort: document.getElementById('sort'),
    hideDone: document.getElementById('hide-done'),
    statusFilter: document.getElementById('status-filter'),
    quickFilter: document.getElementById('quick-filter'),
    tagBlock: document.getElementById('tag-block'),
    tagFilter: document.getElementById('tag-filter'),
    activityBars: document.getElementById('activity-bars'),
    activityStamp: document.getElementById('activity-stamp'),
    kpiTotal: document.getElementById('kpi-total'),
    kpiOverdue: document.getElementById('kpi-overdue'),
    kpiActive: document.getElementById('kpi-active'),
    kpiTodo: document.getElementById('kpi-todo'),
    kpiDone: document.getElementById('kpi-done'),
    kpiDoneHint: document.getElementById('kpi-done-hint'),
    donutTotal: document.getElementById('donut-total'),
    donutPercent: document.getElementById('donut-percent'),
    donutTodo: document.getElementById('donut-todo'),
    donutActive: document.getElementById('donut-active'),
    donutDone: document.getElementById('donut-done'),
    legendTodo: document.getElementById('legend-todo'),
    legendActive: document.getElementById('legend-active'),
    legendDone: document.getElementById('legend-done'),
    legendOverdue: document.getElementById('legend-overdue'),
    taskDialog: document.getElementById('task-dialog'),
    taskForm: document.getElementById('task-form'),
    taskDialogTitle: document.getElementById('task-dialog-title'),
    taskTitle: document.getElementById('task-title'),
    taskNote: document.getElementById('task-note'),
    taskStatus: document.getElementById('task-status'),
    taskPriority: document.getElementById('task-priority'),
    taskDue: document.getElementById('task-due'),
    taskTags: document.getElementById('task-tags'),
    taskRepeat: document.getElementById('task-repeat'),
    repeatHint: document.getElementById('repeat-hint'),
    tagOptions: document.getElementById('tag-options'),
    taskSubmit: document.getElementById('task-submit'),
    taskTitleError: document.getElementById('task-title-error'),
    dueHint: document.getElementById('due-hint'),
    formError: document.getElementById('form-error'),
    subtaskEditor: document.getElementById('subtask-editor'),
    subtaskInput: document.getElementById('subtask-input'),
    subtaskAdd: document.getElementById('subtask-add'),
    deleteDialog: document.getElementById('delete-dialog'),
    deleteText: document.getElementById('delete-text'),
    deleteConfirm: document.getElementById('delete-confirm'),
    keysDialog: document.getElementById('keys-dialog'),
    paletteDialog: document.getElementById('palette-dialog'),
    paletteInput: document.getElementById('palette-input'),
    paletteList: document.getElementById('palette-list'),
    addTask: document.getElementById('add-task'),
    themeToggle: document.getElementById('theme-toggle'),
    themeLabel: document.getElementById('theme-label'),
    langToggle: document.getElementById('lang-toggle'),
    langLabel: document.getElementById('lang-label'),
    popOut: document.getElementById('pop-out'),
    popOutLabel: document.getElementById('pop-out-label'),
    bulkBar: document.getElementById('bulk-bar'),
    bulkCount: document.getElementById('bulk-count'),
    bulkClear: document.getElementById('bulk-clear'),
    bulkActive: document.getElementById('bulk-active'),
    bulkDone: document.getElementById('bulk-done'),
    bulkTodo: document.getElementById('bulk-todo'),
    bulkHigh: document.getElementById('bulk-high'),
    bulkDelete: document.getElementById('bulk-delete'),
    toast: document.getElementById('toast'),
    toastText: document.getElementById('toast-text'),
    toastAction: document.getElementById('toast-action'),
  };

  /* ---------------- Storage helpers ---------------- */

  function readStore(key) {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  function writeStore(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      /* view state is optional */
    }
  }

  function saveView() {
    writeStore(VIEW_KEY, JSON.stringify(state.view));
  }

  function applyDisplay() {
    const root = document.documentElement;
    if (display.compact) root.setAttribute('data-density', 'compact');
    else root.removeAttribute('data-density');
    if (display.wide) root.setAttribute('data-layout', 'wide');
    else root.removeAttribute('data-layout');
    writeStore(DISPLAY_KEY, JSON.stringify(display));
  }

  function restoreView() {
    const raw = readStore(VIEW_KEY);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          state.view = {
            q: typeof parsed.q === 'string' ? parsed.q : '',
            status: STATUS_FILTERS.includes(parsed.status) ? parsed.status : 'all',
            priority: ['all', 'high', 'medium', 'low'].includes(parsed.priority) ? parsed.priority : 'all',
            sort: ['due', 'priority', 'created', 'title', 'manual'].includes(parsed.sort) ? parsed.sort : 'due',
            hideDone: Boolean(parsed.hideDone),
            quick: QUICK_VALUES.includes(parsed.quick) ? parsed.quick : 'none',
            tag: typeof parsed.tag === 'string' ? parsed.tag : '',
            archived: parsed.archived === 'archived' ? 'archived' : 'active',
            group: parsed.group === 'due' ? 'due' : 'off',
          };
        }
      } catch {
        /* ignore a broken view state */
      }
    }
    const displayRaw = readStore(DISPLAY_KEY);
    if (displayRaw) {
      try {
        const parsed = JSON.parse(displayRaw);
        if (parsed && typeof parsed === 'object') {
          display.compact = Boolean(parsed.compact);
          display.wide = Boolean(parsed.wide);
        }
      } catch {
        /* ignore a broken display state */
      }
    }
    applyDisplay();
    el.search.value = state.view.q;
    el.priority.value = state.view.priority;
    el.sort.value = state.view.sort;
    el.hideDone.checked = state.view.hideDone;
    for (const button of el.statusFilter.querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button.dataset.value === state.view.status));
    }
    for (const chip of el.quickFilter.querySelectorAll('button')) {
      chip.setAttribute('aria-pressed', String(chip.dataset.quick === state.view.quick));
    }
  }

  /* ---------------- Translations ---------------- */

  function applyTranslations() {
    document.title = t('app.title');
    for (const node of document.querySelectorAll('[data-i18n]')) {
      node.textContent = t(node.dataset.i18n);
    }
    for (const node of document.querySelectorAll('[data-i18n-placeholder]')) {
      node.setAttribute('placeholder', t(node.dataset.i18nPlaceholder));
    }
    for (const node of document.querySelectorAll('[data-i18n-aria]')) {
      node.setAttribute('aria-label', t(node.dataset.i18nAria));
    }
    renderThemeLabel();
    renderLangLabel();
    renderPopOutLabel();
  }

  /* ---------------- Theme ---------------- */

  function themeMode() {
    const stored = readStore(THEME_KEY);
    return THEME_MODES.includes(stored) ? stored : 'auto';
  }

  function renderThemeLabel() {
    const mode = themeMode();
    el.themeLabel.textContent = t('btn.theme', { mode: t(`btn.theme.${mode}`) });
    el.themeToggle.setAttribute('aria-label', t('btn.theme.aria', { mode: t(`btn.theme.${mode}`) }));
  }

  function applyTheme(mode) {
    if (mode === 'auto') {
      document.documentElement.removeAttribute('data-theme');
    } else {
      document.documentElement.setAttribute('data-theme', mode);
    }
    writeStore(THEME_KEY, mode);
    renderThemeLabel();
  }

  function cycleTheme() {
    const current = themeMode();
    applyTheme(THEME_MODES[(THEME_MODES.indexOf(current) + 1) % THEME_MODES.length]);
  }

  /* ---------------- Language ---------------- */

  function renderLangLabel() {
    const current = i18n.getLocale();
    el.langLabel.textContent = current === 'ru' ? 'EN' : 'RU';
    el.langToggle.setAttribute('aria-label', t('btn.lang.aria', { name: i18n.getLocaleName() }));
  }

  function toggleLocale() {
    i18n.setLocale(i18n.nextLocale());
  }

  /* ---------------- Detached window ---------------- */

  let windowMode = 'inline';

  function renderPopOutLabel() {
    const inWindow = windowMode === 'window';
    el.popOutLabel.textContent = inWindow ? t('btn.popBack') : t('btn.popOut');
    el.popOut.setAttribute('aria-label', inWindow ? t('btn.popBack.aria') : t('btn.popOut.aria'));
    el.popOut.setAttribute('title', inWindow ? t('btn.popBack.aria') : t('btn.popOut.aria'));
  }

  // The Host can pop the page out of the File Panel into a real OS window.
  // Such a window is a normal Windows window, so it can be pinned to the taskbar.
  function initWindow() {
    const handle = window.miniapp?.window;
    if (!handle || typeof handle.update !== 'function') return;

    el.popOut.hidden = false;

    const sync = (next) => {
      if (next && typeof next.mode === 'string') windowMode = next.mode;
      renderPopOutLabel();
    };

    if (typeof handle.getState === 'function') {
      Promise.resolve(handle.getState()).then(sync).catch(() => {});
    }
    if (typeof handle.onDidChangeState === 'function') {
      const subscription = handle.onDidChangeState(sync);
      window.addEventListener('pagehide', () => subscription?.dispose?.(), { once: true });
    }

    el.popOut.addEventListener('click', () => {
      const next = windowMode === 'window' ? 'inline' : 'window';
      // The mode change has to reach the Host inside the click handler (user gesture).
      Promise.resolve(handle.update({ mode: next, skipTaskbar: false }))
        .then(sync)
        .catch((error) => {
          const code = error && typeof error.code === 'string' ? error.code : '';
          if (code === 'INLINE_MODE') toast(t('toast.window.inline'));
          else if (code === 'NOT_PERMITTED') toast(t('toast.window.denied'));
          else toast(t('toast.window.failed'));
        });
    });
  }

  /* ---------------- Data access ---------------- */

  async function request(path, options) {
    const response = await fetch(api(path), {
      headers: { 'content-type': 'application/json' },
      ...options,
    });
    let payload = {};
    try {
      payload = await response.json();
    } catch {
      payload = {};
    }
    if (!response.ok) {
      throw new Error(payload.message || t('error.generic'));
    }
    return payload;
  }

  async function loadTasks() {
    state.loading = true;
    state.error = '';
    render();
    try {
      const payload = await request('/tasks');
      state.tasks = Array.isArray(payload.tasks) ? payload.tasks : [];
      state.error = '';
      el.activityStamp.textContent = i18n.formatTime(new Date());
      if (!recoveryNoticeShown && payload.notice) {
        recoveryNoticeShown = true;
        if (payload.notice.kind === 'backup') toast(t('toast.recoveredBackup'));
        else if (payload.notice.kind === 'empty') toast(t('toast.recoveredEmpty'));
      }
    } catch (error) {
      state.error = error instanceof Error ? error.message : t('error.load');
    } finally {
      state.loading = false;
      render();
    }
  }

  /* ---------------- Live updates ---------------- */

  // The board follows the Agent: the service pushes every change, so a task
  // that was edited in a chat shows up on the open page right away.
  /** @type {EventSource | null} */
  let liveSource = null;

  function applyLiveTasks(tasks) {
    const previous = new Map(state.tasks.map((task) => [task.id, task.updatedAt]));
    const changed = tasks.filter((task) => {
      const stamp = previous.get(task.id);
      return stamp !== undefined && stamp !== task.updatedAt;
    });

    // A task the Agent removed must not stay in the selection.
    for (const id of [...state.selected]) {
      if (!tasks.some((task) => task.id === id)) state.selected.delete(id);
    }

    state.tasks = tasks;
    state.error = '';

    if (changed.length) {
      // The changed card gets the short entrance animation, so the eye catches it.
      freshTaskId = changed[0].id;
      window.setTimeout(() => {
        if (freshTaskId === changed[0].id) freshTaskId = '';
      }, 700);
    }
    render();
  }

  function openLiveUpdates() {
    if (typeof EventSource === 'undefined') return;
    if (liveSource) return;
    try {
      liveSource = new EventSource(`${BASE}/api/events`);
    } catch {
      liveSource = null;
      return;
    }
    liveSource.addEventListener('tasks', (event) => {
      try {
        const payload = JSON.parse(event.data);
        if (!payload || !Array.isArray(payload.tasks)) return;
        applyLiveTasks(payload.tasks);
      } catch {
        /* a broken event must not break the board */
      }
    });
  }

  function closeLiveUpdates() {
    if (!liveSource) return;
    try {
      liveSource.close();
    } catch {
      /* already closed */
    }
    liveSource = null;
  }

  /* ---------------- Dates ---------------- */

  function today() {
    const date = new Date();
    const offset = date.getTimezoneOffset();
    return new Date(date.getTime() - offset * 60000).toISOString().slice(0, 10);
  }

  function addDays(value, days) {
    const date = new Date(`${value}T00:00:00`);
    date.setDate(date.getDate() + days);
    const offset = date.getTimezoneOffset();
    return new Date(date.getTime() - offset * 60000).toISOString().slice(0, 10);
  }

  function daysBetween(from, to) {
    const start = new Date(`${from}T00:00:00`).getTime();
    const end = new Date(`${to}T00:00:00`).getTime();
    return Math.round((end - start) / 86400000);
  }

  function localDateKey(value) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const offset = date.getTimezoneOffset();
    return new Date(date.getTime() - offset * 60000).toISOString().slice(0, 10);
  }

  function isOverdue(task) {
    if (!task.due || task.status === 'done') return false;
    return task.due < today();
  }

  function matchesQuick(task, quick) {
    if (quick === 'overdue') return isOverdue(task);
    if (quick === 'today') return Boolean(task.due) && task.due === today();
    if (quick === 'week') {
      if (!task.due) return false;
      return task.due <= addDays(today(), 7);
    }
    return true;
  }

  function formatDue(value) {
    return i18n.formatDate(value);
  }

  function dueBadge(task) {
    if (!task.due) return null;
    const overdue = isOverdue(task);
    const days = daysBetween(today(), task.due);
    let text;
    if (overdue) {
      text = t('task.due.overdue', { count: Math.abs(days), unit: t('unit.plural', { count: Math.abs(days) }) });
    } else if (days === 0) {
      text = t('task.due.today');
    } else if (days === 1) {
      text = t('task.due.tomorrow');
    } else {
      text = t('task.due', { date: formatDue(task.due) });
    }
    return { text, overdue };
  }

  /* ---------------- Natural language dates ---------------- */

  const WEEKDAYS = [
    { ru: 'понедельник', en: 'monday', index: 1 },
    { ru: 'вторник', en: 'tuesday', index: 2 },
    { ru: 'среда', en: 'wednesday', index: 3 },
    { ru: 'четверг', en: 'thursday', index: 4 },
    { ru: 'пятница', en: 'friday', index: 5 },
    { ru: 'суббота', en: 'saturday', index: 6 },
    { ru: 'воскресенье', en: 'sunday', index: 0 },
  ];

  /**
   * Reads a due date out of free text: "завтра", "через 3 дня", "в пятницу", "12.03", "2026-03-12".
   * @param {string} text
   * @returns {string}
   */
  function parseDue(text) {
    const lower = String(text || '').toLowerCase();

    const iso = lower.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/);
    if (iso) {
      const value = `${iso[1]}-${String(iso[2]).padStart(2, '0')}-${String(iso[3]).padStart(2, '0')}`;
      if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
    }

    const dotted = lower.match(/\b(\d{1,2})\.(\d{1,2})(?:\.(\d{2,4}))?\b/);
    if (dotted) {
      const day = Number(dotted[1]);
      const month = Number(dotted[2]);
      let year = dotted[3] ? Number(dotted[3]) : new Date().getFullYear();
      if (year < 100) year += 2000;
      if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
        const value = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        if (!dotted[3] && value < today()) {
          const next = new Date(`${value}T00:00:00`);
          next.setFullYear(next.getFullYear() + 1);
          return next.toISOString().slice(0, 10);
        }
        return value;
      }
    }

    if (/\bпослезавтра\b|\bday after tomorrow\b/.test(lower)) return addDays(today(), 2);
    if (/\bзавтра\b|\btomorrow\b/.test(lower)) return addDays(today(), 1);
    if (/\bсегодня\b|\btoday\b/.test(lower)) return today();

    const through = lower.match(/\bчерез\s+(\d+)\s*(дн|дней|дня|день|day|days|недел|недели|неделю|week|weeks)\b/);
    if (through) {
      const amount = Number(through[1]);
      const unit = through[2];
      if (/недел|week/.test(unit)) return addDays(today(), amount * 7);
      return addDays(today(), amount);
    }

    for (const day of WEEKDAYS) {
      if (lower.includes(day.ru) || lower.includes(day.en)) {
        const current = new Date(`${today()}T00:00:00`).getDay();
        const delta = (day.index - current + 7) % 7 || 7;
        return addDays(today(), delta);
      }
    }

    return '';
  }

  /* ---------------- Filtering and sorting ---------------- */

  function visibleTasks() {
    const query = state.view.q.trim().toLowerCase();
    const archivedView = state.view.archived === 'archived';
    const list = state.tasks.filter((task) => {
      // The archive has its own view; everything else stays on the board.
      if (archivedView ? !task.archived : task.archived) return false;
      if (state.view.hideDone && task.status === 'done') return false;
      if (state.view.status !== 'all' && task.status !== state.view.status) return false;
      if (state.view.priority !== 'all' && task.priority !== state.view.priority) return false;
      if (state.view.tag && !task.tags.some((tag) => tag.toLowerCase() === state.view.tag.toLowerCase())) return false;
      if (!matchesQuick(task, state.view.quick)) return false;
      if (query) {
        const steps = (task.subtasks || []).map((item) => item.title).join(' ');
        const haystack = `${task.title} ${task.note} ${task.tags.join(' ')} ${steps}`.toLowerCase();
        if (!haystack.includes(query)) return false;
      }
      return true;
    });

    const sort = state.view.sort;
    const byTitle = (a, b) => a.title.localeCompare(b.title, i18n.getLocale() === 'ru' ? 'ru' : 'en');
    const pinnedFirst = (a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));

    return [...list].sort((a, b) => {
      if (sort === 'manual') {
        const diff = (a.order ?? 0) - (b.order ?? 0);
        if (diff !== 0) return diff;
        return byTitle(a, b);
      }
      if (sort === 'priority') {
        const diff = PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority];
        if (diff !== 0) return diff;
        return byTitle(a, b);
      }
      if (sort === 'created') {
        const diff = String(b.createdAt).localeCompare(String(a.createdAt));
        if (diff !== 0) return diff;
        return byTitle(a, b);
      }
      if (sort === 'title') return byTitle(a, b);
      const pinned = pinnedFirst(a, b);
      if (pinned !== 0) return pinned;
      if (!a.due && !b.due) return byTitle(a, b);
      if (!a.due) return 1;
      if (!b.due) return -1;
      if (a.due !== b.due) return a.due < b.due ? -1 : 1;
      return byTitle(a, b);
    });
  }

  function allTags() {
    /** @type {Map<string, { label: string, count: number }>} */
    const map = new Map();
    for (const task of state.tasks) {
      for (const tag of task.tags || []) {
        const key = tag.toLowerCase();
        const entry = map.get(key) || { label: tag, count: 0 };
        entry.count += 1;
        map.set(key, entry);
      }
    }
    return [...map.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  }

  /* ---------------- Icons ---------------- */

  function icon(paths) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    svg.classList.add('icon', 'icon--sm');
    for (const d of paths) {
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', d);
      svg.append(path);
    }
    return svg;
  }

  /* ---------------- Rendering ---------------- */

  function render() {
    el.skeleton.hidden = !state.loading;
    el.errorBanner.hidden = !state.error;
    if (state.error) el.errorText.textContent = state.error;

    renderKpis();
    renderDonut();
    renderActivity();
    renderTags();
    renderList();
    renderBulkBar();
  }

  function activeTasks() {
    return state.tasks.filter((task) => !task.archived);
  }

  function renderKpis() {
    const tasks = activeTasks();
    const done = tasks.filter((task) => task.status === 'done').length;
    const active = tasks.filter((task) => task.status === 'in_progress').length;
    const todo = tasks.filter((task) => task.status === 'todo').length;
    const overdue = tasks.filter(isOverdue).length;

    el.kpiTotal.textContent = String(tasks.length);
    el.kpiActive.textContent = String(active);
    el.kpiTodo.textContent = String(todo);
    el.kpiDone.textContent = String(done);
    el.kpiOverdue.textContent = overdue ? t('kpi.overdue', { count: overdue }) : t('kpi.overdue.none');
    el.kpiDoneHint.textContent = tasks.length
      ? t('kpi.share', { percent: Math.round((done / tasks.length) * 100) })
      : t('kpi.share.empty');
  }

  function renderDonut() {
    const tasks = activeTasks();
    const total = tasks.length;
    const todo = tasks.filter((task) => task.status === 'todo').length;
    const active = tasks.filter((task) => task.status === 'in_progress').length;
    const done = tasks.filter((task) => task.status === 'done').length;
    const overdue = tasks.filter(isOverdue).length;

    const percent = (value) => (total ? (value / total) * 100 : 0);
    const segment = (node, value, start) => {
      node.style.strokeDasharray = `${percent(value)} 100`;
      node.style.strokeDashoffset = String(-start);
    };

    segment(el.donutTodo, todo, 0);
    segment(el.donutActive, active, percent(todo));
    segment(el.donutDone, done, percent(todo) + percent(active));

    el.donutTotal.textContent = String(total);
    el.donutPercent.textContent = total ? `${Math.round(percent(done))}%` : '—';
    el.donutPercent.title = t('kpi.share', { percent: Math.round(percent(done)) });
    el.legendTodo.textContent = String(todo);
    el.legendActive.textContent = String(active);
    el.legendDone.textContent = String(done);
    el.legendOverdue.textContent = String(overdue);
    el.donutTodo.setAttribute('aria-label', t('summary.status', { status: t('status.todo'), count: todo }));
    el.donutActive.setAttribute('aria-label', t('summary.status', { status: t('status.in_progress'), count: active }));
    el.donutDone.setAttribute('aria-label', t('summary.status', { status: t('status.done'), count: done }));
  }

  function renderActivity() {
    /** @type {Map<string, { todo: number, active: number, done: number }>} */
    const buckets = new Map();
    const days = [];
    for (let offset = ACTIVITY_DAYS - 1; offset >= 0; offset -= 1) {
      const key = addDays(today(), -offset);
      days.push(key);
      buckets.set(key, { todo: 0, active: 0, done: 0 });
    }
    for (const task of activeTasks()) {
      const key = localDateKey(task.updatedAt);
      const bucket = buckets.get(key);
      if (!bucket) continue;
      if (task.status === 'done') bucket.done += 1;
      else if (task.status === 'in_progress') bucket.active += 1;
      else bucket.todo += 1;
    }

    const max = Math.max(
      1,
      ...[...buckets.values()].map((bucket) => bucket.todo + bucket.active + bucket.done),
    );

    el.activityBars.replaceChildren();
    for (const key of days) {
      const bucket = buckets.get(key);
      const total = bucket.todo + bucket.active + bucket.done;
      const column = document.createElement('div');
      column.className = 'activity__day';
      column.title = `${i18n.formatDate(key)} — ${t('chart.day', { count: total })}`;

      const stack = document.createElement('div');
      stack.className = 'activity__stack';
      for (const [key2, count] of [
        ['todo', bucket.todo],
        ['active', bucket.active],
        ['done', bucket.done],
      ]) {
        if (!count) continue;
        const part = document.createElement('span');
        part.className = `activity__part activity__part--${key2}`;
        part.style.height = `${(count / max) * 100}%`;
        stack.append(part);
      }
      column.append(stack);

      const dayLabel = document.createElement('span');
      dayLabel.className = 'activity__label';
      dayLabel.textContent = key.slice(8);
      column.append(dayLabel);

      el.activityBars.append(column);
    }
  }

  function renderTags() {
    const tags = allTags();
    el.tagBlock.hidden = tags.length === 0;
    el.tagFilter.replaceChildren();
    el.tagOptions.replaceChildren();
    for (const tag of tags) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'chip chip--tag';
      chip.setAttribute('aria-pressed', String(state.view.tag.toLowerCase() === tag.label.toLowerCase()));
      chip.textContent = `${tag.label} · ${tag.count}`;
      chip.addEventListener('click', () => {
        state.view.tag = state.view.tag.toLowerCase() === tag.label.toLowerCase() ? '' : tag.label;
        saveView();
        render();
      });
      el.tagFilter.append(chip);

      // The same tags are offered as suggestions while typing.
      const option = document.createElement('option');
      option.value = tag.label;
      el.tagOptions.append(option);
    }
  }

  function renderList() {
    const list = visibleTasks();
    el.list.replaceChildren();
    el.list.setAttribute('aria-busy', String(state.loading));

    if (state.view.group === 'due') {
      // The list can be grouped by due date: overdue, today, tomorrow, this week, later, no date.
      /** @type {Map<string, Task[]>} */
      const buckets = new Map();
      for (const task of list) {
        const key = dueGroup(task);
        const bucket = buckets.get(key) || [];
        bucket.push(task);
        buckets.set(key, bucket);
      }
      for (const key of GROUP_ORDER) {
        const bucket = buckets.get(key);
        if (!bucket || !bucket.length) continue;
        el.list.append(buildGroupHeader(key, bucket.length));
        for (const task of bucket) {
          el.list.append(buildRow(task));
        }
      }
    } else {
      for (const task of list) {
        el.list.append(buildRow(task));
      }
    }

    const archivedCount = state.tasks.filter((task) => task.archived).length;
    const archivedView = state.view.archived === 'archived';
    el.archiveCount.textContent = archivedCount ? ` (${archivedCount})` : '';
    el.archiveToggle.setAttribute('aria-pressed', String(archivedView));
    el.listTitle.textContent = archivedView ? t('view.archived') : t('list.title');

    if (!state.loading && !state.error) {
      if (archivedView && archivedCount === 0) {
        showEmpty('empty.archive.title', 'empty.archive.text', 'view.active', 'back');
      } else if (archivedView) {
        el.empty.hidden = true;
      } else if (state.tasks.length === 0) {
        showEmpty('empty.noTasks.title', 'empty.noTasks.text', 'empty.noTasks.action', 'create');
      } else if (list.length === 0) {
        showEmpty('empty.noMatch.title', 'empty.noMatch.text', 'empty.noMatch.action', 'reset');
      } else {
        el.empty.hidden = true;
      }
    } else {
      el.empty.hidden = true;
    }

    const total = archivedView ? archivedCount : state.tasks.length - archivedCount;
    el.listCount.textContent = state.loading ? t('list.loading') : t('list.count', { shown: list.length, total });
    syncSummaryTriggers();
  }

  /* ---------------- Groups ---------------- */

  const GROUP_ORDER = ['overdue', 'today', 'tomorrow', 'week', 'later', 'none', 'done'];

  /**
   * @param {Task} task
   * @returns {string}
   */
  function dueGroup(task) {
    if (task.status === 'done') return 'done';
    if (!task.due) return 'none';
    const days = daysBetween(today(), task.due);
    if (days < 0) return 'overdue';
    if (days === 0) return 'today';
    if (days === 1) return 'tomorrow';
    if (days <= 7) return 'week';
    return 'later';
  }

  /**
   * @param {string} key
   * @param {number} count
   * @returns {HTMLLIElement}
   */
  function buildGroupHeader(key, count) {
    const item = document.createElement('li');
    item.className = 'task-group';
    const title = document.createElement('h3');
    title.className = 'task-group__title';
    title.textContent = t(`group.${key}`);
    const counter = document.createElement('span');
    counter.className = 'task-group__count';
    counter.textContent = String(count);
    item.append(title, counter);
    return item;
  }

  function showEmpty(titleKey, textKey, actionKey, mode) {
    el.emptyTitle.textContent = t(titleKey);
    el.emptyText.textContent = t(textKey);
    el.emptyAction.textContent = t(actionKey);
    el.emptyAction.dataset.mode = mode;
    el.empty.hidden = false;
  }

  function buildRow(task) {
    const item = document.createElement('li');
    item.className = 'task';
    item.dataset.id = task.id;
    item.draggable = true;
    if (task.status === 'done') item.classList.add('task--done');
    if (task.pinned) item.classList.add('task--pinned');
    if (task.priority) item.classList.add(`task--${task.priority}`);
    if (state.selected.has(task.id)) item.classList.add('task--selected');
    if (freshTaskId && freshTaskId === task.id) item.classList.add('task--fresh');

    const check = document.createElement('input');
    check.type = 'checkbox';
    check.className = 'task__check';
    check.checked = task.status === 'done';
    check.setAttribute(
      'aria-label',
      task.status === 'done'
        ? `${t('bulk.todo.label')}: ${task.title}`
        : `${t('bulk.done.label')}: ${task.title}`,
    );
    check.addEventListener('click', (event) => event.stopPropagation());
    check.addEventListener('change', () => {
      void toggleDone(task, check.checked);
    });

    const body = document.createElement('div');
    body.className = 'task__body';

    const title = document.createElement('p');
    title.className = 'task__title';
    title.textContent = task.title;
    title.dataset.edit = 'title';
    title.tabIndex = 0;
    title.setAttribute('role', 'button');
    title.addEventListener('click', (event) => {
      // Ctrl+click selects the task instead of opening the inline editor.
      if (event.ctrlKey || event.metaKey) return;
      startInlineEdit(task, 'title', title);
    });
    title.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        startInlineEdit(task, 'title', title);
      }
    });

    const meta = document.createElement('div');
    meta.className = 'task__meta';

    const priority = document.createElement('span');
    priority.className = `pill pill--${task.priority}`;
    priority.textContent = t('task.priority', { priority: t(`priority.${task.priority}`) });
    meta.append(priority);

    const status = document.createElement('span');
    status.className = `pill pill--${task.status === 'done' ? 'done' : task.status === 'in_progress' ? 'active' : 'low'}`;
    status.textContent = t(`status.${task.status}`);
    meta.append(status);

    if (task.repeat) {
      const repeat = document.createElement('span');
      repeat.className = 'pill pill--repeat';
      repeat.textContent = t(`repeat.${task.repeat}`);
      repeat.title = t('task.repeat', { rule: t(`repeat.${task.repeat}`) });
      meta.append(repeat);
    }

    const badge = dueBadge(task);
    if (badge) {
      const due = document.createElement('span');
      due.className = badge.overdue ? 'task__due task__due--overdue' : 'task__due';
      due.textContent = badge.text;
      due.dataset.edit = 'due';
      due.tabIndex = 0;
      due.setAttribute('role', 'button');
      due.addEventListener('click', (event) => {
        if (event.ctrlKey || event.metaKey) return;
        startInlineEdit(task, 'due', due);
      });
      meta.append(due);
    }

    for (const tag of task.tags || []) {
      const chip = document.createElement('span');
      chip.className = 'pill pill--tag';
      chip.textContent = tag;
      meta.append(chip);
    }

    body.append(title);

    if (task.note) {
      const note = document.createElement('p');
      note.className = 'task__note';
      note.textContent = task.note;
      note.dataset.edit = 'note';
      note.tabIndex = 0;
      note.setAttribute('role', 'button');
      note.addEventListener('click', (event) => {
        if (event.ctrlKey || event.metaKey) return;
        startInlineEdit(task, 'note', note);
      });
      body.append(note);
    }

    if (task.subtasks && task.subtasks.length) {
      const done = task.subtasks.filter((subtask) => subtask.done).length;
      const wrapper = document.createElement('div');
      wrapper.className = 'task__subtasks';

      const list = document.createElement('ul');
      for (const subtask of task.subtasks) {
        const item2 = document.createElement('li');
        const label = document.createElement('label');
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = subtask.done;
        box.addEventListener('change', () => {
          void toggleSubtask(task, subtask.id, box.checked);
        });
        const text = document.createElement('span');
        text.textContent = subtask.title;
        if (subtask.done) text.classList.add('is-done');
        label.append(box, text);
        item2.append(label);
        list.append(item2);
      }
      wrapper.append(list);

      const meter = document.createElement('div');
      meter.className = 'task__meter';
      const track = document.createElement('span');
      track.className = 'task__meter-track';
      const fill = document.createElement('span');
      fill.className = 'task__meter-fill';
      fill.style.width = `${Math.round((done / task.subtasks.length) * 100)}%`;
      track.append(fill);
      const counter = document.createElement('span');
      counter.className = 'task__meter-label';
      counter.textContent = `${done}/${task.subtasks.length}`;
      meter.append(track, counter);
      wrapper.append(meter);

      body.append(wrapper);
    }

    body.append(meta);

    const actions = document.createElement('div');
    actions.className = 'task__actions';

    const pin = document.createElement('button');
    pin.type = 'button';
    pin.className = 'btn btn--link btn--icon-only';
    pin.append(icon(['M9 3h6v8l-3 4-3-4V3z', 'M12 15v6']));
    pin.setAttribute('aria-label', task.pinned ? t('task.unpin') : t('task.pin'));
    pin.setAttribute('title', task.pinned ? t('task.unpin') : t('task.pin'));
    pin.addEventListener('click', () => {
      void togglePinned(task);
    });

    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'btn btn--link';
    edit.append(icon(['M4 20h4l10-10-4-4L4 16v4z', 'M13.5 6.5l4 4']));
    edit.append(document.createTextNode(t('task.edit')));
    edit.setAttribute('aria-label', `${t('task.edit')}: ${task.title}`);
    edit.addEventListener('click', () => openTaskDialog(task));

    const archive = document.createElement('button');
    archive.type = 'button';
    archive.className = 'btn btn--link btn--icon-only';
    archive.append(
      icon(
        task.archived
          ? ['M12 20V9', 'M8 13l4-4 4 4', 'M5 6h14']
          : ['M12 4v11', 'M8 8l4 4 4-4', 'M5 18h14'],
      ),
    );
    archive.setAttribute('aria-label', task.archived ? t('task.restore') : t('task.archive'));
    archive.setAttribute('title', task.archived ? t('task.restore') : t('task.archive'));
    archive.addEventListener('click', () => {
      void toggleArchived(task);
    });

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'btn btn--link btn--link--danger';
    remove.append(icon(['M4 7h16', 'M9 7V5h6v2', 'M6 7l1 13h10l1-13', 'M10 11v6', 'M14 11v6']));
    remove.append(document.createTextNode(t('task.delete')));
    remove.setAttribute('aria-label', `${t('task.delete')}: ${task.title}`);
    remove.addEventListener('click', () => openDeleteDialog(task));

    actions.append(pin, edit, archive, remove);
    item.append(check, body, actions);

    item.addEventListener('click', (event) => {
      if (!event.ctrlKey && !event.metaKey) return;
      // A click on a control inside the card keeps its own meaning.
      if (event.target.closest('button, input, a, label')) return;
      event.preventDefault();
      toggleSelection(task.id);
    });

    return item;
  }

  function renderBulkBar() {
    const count = state.selected.size;
    el.bulkBar.hidden = count === 0;
    if (count) el.bulkCount.textContent = t('bulk.title', { count });
  }

  /* ---------------- Inline editing ---------------- */

  function startInlineEdit(task, field, element) {
    if (document.querySelector('.task__edit')) return;

    const current = field === 'due' ? task.due || '' : task[field] || '';
    const input = document.createElement(field === 'note' ? 'textarea' : 'input');
    input.className = 'input task__edit';
    if (field === 'due') input.type = 'date';
    else if (field === 'note') input.rows = 2;
    input.value = current;

    element.replaceWith(input);
    input.focus();
    if (input.select && field !== 'date') input.select();

    let finished = false;
    const finish = async (commit) => {
      if (finished) return;
      finished = true;
      const value = input.value.trim();
      input.replaceWith(element);
      if (!commit || value === String(current).trim()) return;
      try {
        await patchTask(task.id, { [field]: value });
      } catch (error) {
        toast(error instanceof Error ? error.message : t('toast.error'));
      }
    };

    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && field !== 'note') {
        event.preventDefault();
        void finish(true);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        void finish(false);
      }
    });
    input.addEventListener('blur', () => {
      void finish(true);
    });
  }

  /* ---------------- Drag and drop ---------------- */

  function initDragAndDrop() {
    el.list.addEventListener('dragstart', (event) => {
      const row = event.target.closest('.task');
      if (!row) return;
      state.dragId = row.dataset.id || null;
      row.classList.add('task--dragging');
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', state.dragId || '');
      }
    });

    el.list.addEventListener('dragover', (event) => {
      if (!state.dragId) return;
      const row = event.target.closest('.task');
      if (!row || row.dataset.id === state.dragId) return;
      event.preventDefault();
      clearDropMarks();
      const box = row.getBoundingClientRect();
      const after = event.clientY > box.top + box.height / 2;
      row.classList.add(after ? 'task--drop-after' : 'task--drop-before');
    });

    el.list.addEventListener('drop', (event) => {
      if (!state.dragId) return;
      const row = event.target.closest('.task');
      if (!row || row.dataset.id === state.dragId) return;
      event.preventDefault();
      const box = row.getBoundingClientRect();
      const after = event.clientY > box.top + box.height / 2;
      void applyMove(state.dragId, row.dataset.id, after);
    });

    el.list.addEventListener('dragend', () => {
      state.dragId = null;
      clearDropMarks();
      for (const node of el.list.querySelectorAll('.task--dragging')) node.classList.remove('task--dragging');
    });
  }

  function clearDropMarks() {
    for (const node of el.list.querySelectorAll('.task--drop-before, .task--drop-after')) {
      node.classList.remove('task--drop-before', 'task--drop-after');
    }
  }

  /**
   * Moves a task inside the visible list and writes the whole board order back to the service.
   * @param {string} dragId
   * @param {string} targetId
   * @param {boolean} after
   */
  async function applyMove(dragId, targetId, after) {
    const visible = visibleTasks().map((task) => task.id);
    const from = visible.indexOf(dragId);
    if (from === -1) return;
    visible.splice(from, 1);
    const targetIndex = visible.indexOf(targetId);
    if (targetIndex === -1) return;
    visible.splice(targetIndex + (after ? 1 : 0), 0, dragId);

    const globalIds = state.tasks.map((task) => task.id);
    const visibleSet = new Set(visible);
    const slots = visible.map((id) => globalIds.indexOf(id)).sort((a, b) => a - b);
    const rest = globalIds.filter((id) => !visibleSet.has(id));
    /** @type {string[]} */
    const merged = [];
    let visibleIndex = 0;
    let restIndex = 0;
    for (let index = 0; index < globalIds.length; index += 1) {
      if (slots.includes(index)) merged.push(visible[visibleIndex++]);
      else merged.push(rest[restIndex++]);
    }

    state.view.sort = 'manual';
    el.sort.value = 'manual';
    saveView();

    try {
      await request('/tasks/reorder', { method: 'POST', body: JSON.stringify({ ids: merged }) });
      await loadTasks();
      toast(t('toast.reordered'));
    } catch (error) {
      toast(error instanceof Error ? error.message : t('toast.error'));
    }
  }

  /* ---------------- Selection ---------------- */

  function toggleSelection(id) {
    if (state.selected.has(id)) state.selected.delete(id);
    else state.selected.add(id);
    render();
  }

  function toggleSelectAll() {
    const ids = visibleTasks().map((task) => task.id);
    if (!ids.length) return;
    const allSelected = ids.every((id) => state.selected.has(id));
    state.selected = allSelected ? new Set() : new Set(ids);
    render();
  }

  function clearSelection() {
    if (!state.selected.size) return;
    state.selected.clear();
    render();
  }

  /* ---------------- Mutations ---------------- */

  async function patchTask(id, patch) {
    const payload = await request(`/tasks/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    await loadTasks();
    return payload;
  }

  async function toggleDone(task, done) {
    try {
      const payload = await patchTask(task.id, { status: done ? 'done' : 'todo' });
      const repeated = Boolean(payload && payload.spawned);
      toast(repeated ? t('toast.repeated') : done ? t('toast.done') : t('toast.undone'), {
        label: t('toast.undo'),
        onClick: () => void undo(),
      });
    } catch (error) {
      toast(error instanceof Error ? error.message : t('toast.error'));
      await loadTasks();
    }
  }

  async function toggleArchived(task) {
    try {
      await patchTask(task.id, { archived: !task.archived });
      toast(task.archived ? t('toast.unarchived') : t('toast.archived'), {
        label: t('toast.undo'),
        onClick: () => void undo(),
      });
    } catch (error) {
      toast(error instanceof Error ? error.message : t('toast.error'));
    }
  }

  async function togglePinned(task) {
    try {
      await patchTask(task.id, { pinned: !task.pinned });
      toast(task.pinned ? t('toast.unpinned') : t('toast.pinned'), {
        label: t('toast.undo'),
        onClick: () => void undo(),
      });
    } catch (error) {
      toast(error instanceof Error ? error.message : t('toast.error'));
    }
  }

  async function toggleSubtask(task, subtaskId, done) {
    try {
      await patchTask(task.id, { subtask_id: subtaskId, subtask_done: done });
    } catch (error) {
      toast(error instanceof Error ? error.message : t('toast.error'));
      await loadTasks();
    }
  }

  async function submitTask(payload) {
    const editing = Boolean(state.editingId);
    const path = editing ? `/tasks/${encodeURIComponent(state.editingId)}` : '/tasks';
    const answer = await request(path, { method: editing ? 'PATCH' : 'POST', body: JSON.stringify(payload) });
    freshTaskId = answer && answer.task && answer.task.id ? answer.task.id : '';
    await loadTasks();
    window.setTimeout(() => {
      freshTaskId = '';
    }, 400);
    toast(editing ? t('toast.updated') : t('toast.created'), {
      label: t('toast.undo'),
      onClick: () => void undo(),
    });
  }

  async function deleteTask(id) {
    const index = state.tasks.findIndex((item) => item.id === id);
    const removed = index === -1 ? null : state.tasks[index];
    await request(`/tasks/${encodeURIComponent(id)}`, { method: 'DELETE' });
    state.selected.delete(id);
    await loadTasks();
    toast(t('toast.deleted'), { label: t('toast.undo'), onClick: () => void undo() });
    return removed;
  }

  async function bulkUpdate(patch) {
    const ids = [...state.selected];
    if (!ids.length) return;
    try {
      await request('/tasks/bulk', { method: 'POST', body: JSON.stringify({ ids, patch }) });
      state.selected.clear();
      await loadTasks();
      toast(t('toast.bulk', { count: ids.length }), { label: t('toast.undo'), onClick: () => void undo() });
    } catch (error) {
      toast(error instanceof Error ? error.message : t('toast.error'));
    }
  }

  async function bulkDelete() {
    const ids = [...state.selected];
    if (!ids.length) return;
    try {
      await request('/tasks/bulk-delete', { method: 'POST', body: JSON.stringify({ ids }) });
      state.selected.clear();
      await loadTasks();
      toast(t('toast.bulkDeleted', { count: ids.length }), {
        label: t('toast.undo'),
        onClick: () => void undo(),
      });
    } catch (error) {
      toast(error instanceof Error ? error.message : t('toast.error'));
    }
  }

  async function undo() {
    try {
      const payload = await request('/undo', { method: 'POST' });
      state.tasks = Array.isArray(payload.tasks) ? payload.tasks : [];
      state.selected.clear();
      render();
      toast(t('toast.undoDone'));
    } catch {
      toast(t('toast.undoNothing'));
    }
  }

  /* ---------------- Dialogs ---------------- */

  let dueTouched = false;

  function openTaskDialog(task) {
    state.editingId = task ? task.id : null;
    dueTouched = Boolean(task && task.due);
    el.taskDialogTitle.textContent = task ? t('dialog.edit.title') : t('dialog.new.title');
    el.taskSubmit.textContent = task ? t('btn.save') : t('btn.create');
    el.taskTitle.value = task ? task.title : '';
    el.taskNote.value = task ? task.note : '';
    el.taskStatus.value = task ? task.status : 'todo';
    el.taskPriority.value = task ? task.priority : 'medium';
    el.taskDue.value = task ? task.due : '';
    el.taskTags.value = task && task.tags ? task.tags.join(', ') : '';
    el.taskRepeat.value = task && task.repeat ? task.repeat : '';
    draftSubtasks = task && task.subtasks ? task.subtasks.map((item) => ({ ...item })) : [];
    renderSubtaskEditor();
    hideTitleError();
    hideFormError();
    hideDueHint();
    updateRepeatHint();
    el.taskDialog.showModal();
    el.taskTitle.focus();
  }

  /**
   * The due date of the next occurrence of a repeating task.
   *
   * @param {string} due
   * @param {string} rule
   * @returns {string}
   */
  function nextDue(due, rule) {
    const base = new Date(`${due}T00:00:00`);
    if (Number.isNaN(base.getTime())) return '';
    const next = new Date(base.getTime());
    if (rule === 'daily') {
      next.setDate(next.getDate() + 1);
    } else if (rule === 'weekdays') {
      do {
        next.setDate(next.getDate() + 1);
      } while (next.getDay() === 0 || next.getDay() === 6);
    } else if (rule === 'weekly') {
      next.setDate(next.getDate() + 7);
    } else if (rule === 'monthly' || rule === 'yearly') {
      const day = next.getDate();
      next.setDate(1);
      if (rule === 'monthly') next.setMonth(next.getMonth() + 1);
      else next.setFullYear(next.getFullYear() + 1);
      const lastDay = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate();
      next.setDate(Math.min(day, lastDay));
    }
    const offset = next.getTimezoneOffset();
    return new Date(next.getTime() - offset * 60000).toISOString().slice(0, 10);
  }

  function updateRepeatHint() {
    const rule = el.taskRepeat.value;
    const due = el.taskDue.value;
    if (!rule || !due) {
      el.repeatHint.hidden = true;
      el.repeatHint.textContent = '';
      return;
    }
    const next = nextDue(due, rule);
    el.repeatHint.hidden = false;
    el.repeatHint.textContent = t('repeat.hint', { date: next ? formatDue(next) : '—' });
  }

  function renderSubtaskEditor() {
    el.subtaskEditor.replaceChildren();
    for (const subtask of draftSubtasks) {
      const item = document.createElement('li');
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = subtask.done;
      box.addEventListener('change', () => {
        subtask.done = box.checked;
      });
      const text = document.createElement('span');
      text.textContent = subtask.title;
      label.append(box, text);
      item.append(label);

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn btn--link btn--link--danger';
      remove.textContent = '×';
      remove.setAttribute('aria-label', subtask.title);
      remove.addEventListener('click', () => {
        draftSubtasks = draftSubtasks.filter((entry) => entry.id !== subtask.id);
        renderSubtaskEditor();
      });
      item.append(remove);
      el.subtaskEditor.append(item);
    }
  }

  function addDraftSubtask() {
    const value = el.subtaskInput.value.trim();
    if (!value) return;
    draftSubtasks = [...draftSubtasks, { id: `draft-${Date.now()}-${draftSubtasks.length}`, title: value, done: false }];
    el.subtaskInput.value = '';
    renderSubtaskEditor();
    el.subtaskInput.focus();
  }

  function openDeleteDialog(task) {
    state.deletingId = task.id;
    el.deleteText.textContent = t('dialog.delete.text', { title: task.title });
    el.deleteDialog.showModal();
    el.deleteConfirm.focus();
  }

  function hideTitleError() {
    el.taskTitleError.hidden = true;
    el.taskTitleError.textContent = '';
    el.taskTitle.removeAttribute('aria-invalid');
  }

  function showTitleError(message) {
    el.taskTitleError.hidden = false;
    el.taskTitleError.textContent = message;
    el.taskTitle.setAttribute('aria-invalid', 'true');
  }

  function hideFormError() {
    el.formError.hidden = true;
    el.formError.textContent = '';
  }

  function showFormError(message) {
    el.formError.hidden = false;
    el.formError.textContent = message;
  }

  function hideDueHint() {
    el.dueHint.hidden = true;
    el.dueHint.textContent = '';
  }

  function showDueHint(date) {
    el.dueHint.hidden = false;
    el.dueHint.textContent = t('dialog.due.hint', { date: formatDue(date) });
  }

  /* ---------------- Toast ---------------- */

  let toastTimer = null;

  /**
   * @param {string} message
   * @param {{ label: string, onClick: () => void } | undefined} action
   */
  function toast(message, action) {
    el.toastText.textContent = message;
    el.toast.hidden = false;
    if (action) {
      el.toastAction.textContent = action.label;
      el.toastAction.hidden = false;
      el.toastAction.onclick = () => {
        el.toastAction.hidden = true;
        el.toast.hidden = true;
        action.onClick();
      };
    } else {
      el.toastAction.hidden = true;
      el.toastAction.onclick = null;
    }
    if (toastTimer) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      el.toast.hidden = true;
      el.toastAction.hidden = true;
    }, action ? 10000 : 3200);
  }

  /* ---------------- Command palette ---------------- */

  /** @type {{ group: string, label: string, hint?: string, run: () => void }[]} */
  let paletteItems = [];
  let paletteIndex = 0;

  function paletteCommands() {
    const commands = [
      { group: 'palette.group.actions', label: t('btn.newTask'), hint: 'N', run: () => openTaskDialog(null) },
      { group: 'palette.group.actions', label: t('btn.undo'), hint: 'Ctrl+Z', run: () => void undo() },
      { group: 'palette.group.actions', label: t('btn.refresh'), run: () => void loadTasks() },
      { group: 'palette.group.actions', label: t('palette.theme'), run: () => cycleTheme() },
      { group: 'palette.group.actions', label: t('palette.locale'), run: () => toggleLocale() },
      { group: 'palette.group.view', label: t('view.active'), run: () => setArchivedView('active') },
      { group: 'palette.group.view', label: t('view.archived'), run: () => setArchivedView('archived') },
      { group: 'palette.group.view', label: t('palette.compact'), run: () => toggleDisplay('compact') },
      { group: 'palette.group.view', label: t('palette.wide'), run: () => toggleDisplay('wide') },
      { group: 'palette.group.view', label: t('palette.groupBy'), run: () => toggleGrouping() },
    ];
    for (const value of STATUS_FILTERS) {
      commands.push({
        group: 'palette.group.filter',
        label: `${t('field.status')}: ${t(value === 'all' ? 'status.all' : `status.${value}`)}`,
        run: () => setStatusFilter(value),
      });
    }
    for (const value of QUICK_VALUES) {
      commands.push({
        group: 'palette.group.filter',
        label: t(value === 'none' ? 'quick.none' : `quick.${value}`),
        run: () => setQuickFilter(value),
      });
    }
    for (const value of ['due', 'priority', 'created', 'title', 'manual']) {
      commands.push({ group: 'palette.group.sort', label: t(`sort.${value}`), run: () => setSort(value) });
    }
    return commands;
  }

  function renderPalette() {
    const query = el.paletteInput.value.trim().toLowerCase();
    const all = paletteCommands();
    paletteItems = query ? all.filter((item) => item.label.toLowerCase().includes(query)) : all;
    paletteIndex = 0;
    el.paletteList.replaceChildren();

    if (!paletteItems.length) {
      const empty = document.createElement('li');
      empty.className = 'palette__empty';
      empty.textContent = t('palette.empty');
      el.paletteList.append(empty);
      return;
    }

    let group = '';
    paletteItems.forEach((item, index) => {
      if (item.group !== group) {
        group = item.group;
        const head = document.createElement('li');
        head.className = 'palette__group';
        head.setAttribute('role', 'presentation');
        head.textContent = t(group);
        el.paletteList.append(head);
      }
      const entry = document.createElement('li');
      entry.className = 'palette__item';
      entry.setAttribute('role', 'option');
      entry.id = `palette-item-${index}`;
      const label = document.createElement('span');
      label.className = 'palette__label';
      label.textContent = item.label;
      entry.append(label);
      if (item.hint) {
        const hint = document.createElement('kbd');
        hint.className = 'palette__key';
        hint.textContent = item.hint;
        entry.append(hint);
      }
      entry.addEventListener('click', () => runPalette(index));
      entry.addEventListener('mouseenter', () => {
        paletteIndex = index;
        syncPaletteSelection();
      });
      el.paletteList.append(entry);
    });
    syncPaletteSelection();
  }

  function syncPaletteSelection() {
    const entries = el.paletteList.querySelectorAll('.palette__item');
    entries.forEach((entry, index) => {
      const active = index === paletteIndex;
      entry.classList.toggle('is-active', active);
      entry.setAttribute('aria-selected', String(active));
      if (active && typeof entry.scrollIntoView === 'function') {
        entry.scrollIntoView({ block: 'nearest' });
      }
    });
  }

  function openPalette() {
    el.paletteInput.value = '';
    renderPalette();
    if (!el.paletteDialog.open) el.paletteDialog.showModal();
    el.paletteInput.focus();
  }

  function runPalette(index) {
    const item = paletteItems[index];
    if (el.paletteDialog.open) el.paletteDialog.close();
    if (item) item.run();
  }

  /* ---------------- Filters ---------------- */

  function resetFilters() {
    state.view = {
      q: '',
      status: 'all',
      priority: 'all',
      sort: state.view.sort,
      hideDone: false,
      quick: 'none',
      tag: '',
      archived: state.view.archived,
      group: state.view.group,
    };
    el.search.value = '';
    el.priority.value = 'all';
    el.hideDone.checked = false;
    for (const button of el.statusFilter.querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button.dataset.value === 'all'));
    }
    for (const chip of el.quickFilter.querySelectorAll('button')) {
      chip.setAttribute('aria-pressed', String(chip.dataset.quick === 'none'));
    }
    saveView();
    render();
  }

  function setStatusFilter(value) {
    state.view.status = value;
    for (const item of el.statusFilter.querySelectorAll('button')) {
      item.setAttribute('aria-pressed', String(item.dataset.value === value));
    }
    saveView();
    renderList();
  }

  function setQuickFilter(value) {
    state.view.quick = value;
    for (const chip of el.quickFilter.querySelectorAll('button')) {
      chip.setAttribute('aria-pressed', String(chip.dataset.quick === value));
    }
    saveView();
    renderList();
  }

  function setSort(value) {
    state.view.sort = value;
    el.sort.value = value;
    saveView();
    renderList();
  }

  function setArchivedView(value) {
    state.view.archived = value === 'archived' ? 'archived' : 'active';
    state.selected.clear();
    saveView();
    render();
  }

  function toggleDisplay(key) {
    display[key] = !display[key];
    applyDisplay();
    render();
  }

  function toggleGrouping() {
    state.view.group = state.view.group === 'due' ? 'off' : 'due';
    saveView();
    renderList();
  }

  /* ---------------- Summary as a filter ---------------- */

  // The summary above the list works as a filter: a click on a number shows
  // exactly those tasks, and a second click on the same number clears it again.
  function summaryFilterTitle(kind, value) {
    if (kind === 'status') return t('summary.filter', { name: t(`status.${value}`) });
    if (kind === 'quick' && value === 'overdue') return t('summary.filter.overdue');
    return '';
  }

  function syncSummaryTriggers() {
    for (const trigger of el.overview.querySelectorAll('[data-filter]')) {
      const [kind, value] = String(trigger.dataset.filter || '').split(':');
      const active = kind === 'status' ? state.view.status === value : state.view.quick === value;
      trigger.setAttribute('aria-pressed', String(active));
      const title = summaryFilterTitle(kind, value);
      if (title) trigger.setAttribute('title', title);
    }
  }

  function applySummaryFilter(kind, value) {
    if (kind === 'status') {
      setStatusFilter(state.view.status === value ? 'all' : value);
      return;
    }
    if (kind === 'quick') {
      setQuickFilter(state.view.quick === value ? 'none' : value);
    }
  }

  /* ---------------- Keyboard ---------------- */

  function initKeyboard() {
    document.addEventListener('keydown', (event) => {
      const target = event.target;
      const typing =
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

      if (event.key === 'Escape') {
        if (el.keysDialog.open) {
          el.keysDialog.close();
          return;
        }
        if (el.taskDialog.open) {
          el.taskDialog.close();
          return;
        }
        if (el.deleteDialog.open) {
          el.deleteDialog.close();
          return;
        }
        if (typing) {
          target.blur();
          return;
        }
        clearSelection();
        return;
      }

      if (typing) return;

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        openPalette();
        return;
      }

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        void undo();
        return;
      }

      if (event.key === '/') {
        event.preventDefault();
        el.search.focus();
        el.search.select();
        return;
      }

      if (event.key === '?') {
        event.preventDefault();
        el.keysDialog.showModal();
        return;
      }

      const key = event.key.toLowerCase();
      if (key === 'n') {
        event.preventDefault();
        openTaskDialog(null);
        return;
      }
      if (key === 't') {
        event.preventDefault();
        cycleTheme();
        return;
      }
      if (event.key >= '1' && event.key <= '4') {
        event.preventDefault();
        setStatusFilter(STATUS_FILTERS[Number(event.key) - 1]);
      }
    });
  }

  /* ---------------- Events ---------------- */

  function initEvents() {
    el.addTask.addEventListener('click', () => openTaskDialog(null));
    el.refresh.addEventListener('click', () => {
      void loadTasks();
    });
    el.retry.addEventListener('click', () => {
      void loadTasks();
    });
    el.undo.addEventListener('click', () => {
      void undo();
    });
    el.help.addEventListener('click', () => {
      el.keysDialog.showModal();
    });
    el.langToggle.addEventListener('click', () => {
      toggleLocale();
    });
    el.themeToggle.addEventListener('click', () => {
      cycleTheme();
    });

    el.emptyAction.addEventListener('click', () => {
      if (el.emptyAction.dataset.mode === 'reset') {
        resetFilters();
        return;
      }
      if (el.emptyAction.dataset.mode === 'back') {
        setArchivedView('active');
        return;
      }
      openTaskDialog(null);
    });

    el.archiveToggle.addEventListener('click', () => {
      setArchivedView(state.view.archived === 'archived' ? 'active' : 'archived');
    });

    el.paletteInput.addEventListener('input', renderPalette);
    el.paletteInput.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        paletteIndex = Math.min(paletteIndex + 1, paletteItems.length - 1);
        syncPaletteSelection();
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        paletteIndex = Math.max(paletteIndex - 1, 0);
        syncPaletteSelection();
        return;
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        runPalette(paletteIndex);
      }
    });

    el.search.addEventListener('input', () => {
      state.view.q = el.search.value;
      saveView();
      renderList();
    });

    el.priority.addEventListener('change', () => {
      state.view.priority = el.priority.value;
      saveView();
      renderList();
    });

    el.sort.addEventListener('change', () => {
      setSort(el.sort.value);
    });

    el.hideDone.addEventListener('change', () => {
      state.view.hideDone = el.hideDone.checked;
      saveView();
      renderList();
    });

    el.statusFilter.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-value]');
      if (!button) return;
      setStatusFilter(button.dataset.value);
    });

    el.quickFilter.addEventListener('click', (event) => {
      const chip = event.target.closest('button[data-quick]');
      if (!chip) return;
      setQuickFilter(chip.dataset.quick);
    });

    // The summary acts as a filter. Buttons handle the keyboard on their own,
    // so only the chart segments need a key handler here.
    el.overview.addEventListener('click', (event) => {
      const trigger = event.target.closest('[data-filter]');
      if (!trigger) return;
      const [kind, value] = String(trigger.dataset.filter || '').split(':');
      if (!kind || !value) return;
      applySummaryFilter(kind, value);
    });

    el.overview.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const target = event.target;
      if (target instanceof HTMLElement && target.tagName === 'BUTTON') return;
      const trigger = target.closest('[data-filter]');
      if (!trigger) return;
      event.preventDefault();
      const [kind, value] = String(trigger.dataset.filter || '').split(':');
      if (!kind || !value) return;
      applySummaryFilter(kind, value);
    });

    el.taskTitle.addEventListener('input', () => {
      if (dueTouched) return;
      const value = el.taskTitle.value;
      const parsed = parseDue(value);
      if (!parsed) {
        hideDueHint();
        return;
      }
      el.taskDue.value = parsed;
      showDueHint(parsed);
      updateRepeatHint();
    });

    el.taskDue.addEventListener('input', () => {
      dueTouched = Boolean(el.taskDue.value);
      if (dueTouched) hideDueHint();
      updateRepeatHint();
    });

    el.taskRepeat.addEventListener('change', updateRepeatHint);

    el.subtaskAdd.addEventListener('click', () => {
      addDraftSubtask();
    });
    el.subtaskInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        addDraftSubtask();
      }
    });

    el.taskForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const title = el.taskTitle.value.trim();
      hideFormError();
      if (!title) {
        showTitleError(t('error.title.required'));
        el.taskTitle.focus();
        return;
      }
      hideTitleError();
      const payload = {
        title,
        note: el.taskNote.value.trim(),
        status: el.taskStatus.value,
        priority: el.taskPriority.value,
        due: el.taskDue.value,
        tags: el.taskTags.value
          .split(',')
          .map((tag) => tag.trim())
          .filter(Boolean),
        subtasks: draftSubtasks.map((subtask) => ({ title: subtask.title, done: subtask.done })),
        repeat: el.taskRepeat.value,
      };
      el.taskSubmit.disabled = true;
      submitTask(payload)
        .then(() => {
          el.taskDialog.close();
        })
        .catch((error) => {
          showFormError(error instanceof Error ? error.message : t('toast.error'));
        })
        .finally(() => {
          el.taskSubmit.disabled = false;
        });
    });

    el.taskDialog.addEventListener('close', () => {
      state.editingId = null;
      draftSubtasks = [];
    });

    el.deleteConfirm.addEventListener('click', () => {
      const id = state.deletingId;
      if (!id) return;
      el.deleteConfirm.disabled = true;
      deleteTask(id)
        .then(() => {
          el.deleteDialog.close();
        })
        .catch((error) => {
          toast(error instanceof Error ? error.message : t('toast.error'));
        })
        .finally(() => {
          el.deleteConfirm.disabled = false;
          state.deletingId = null;
        });
    });

    el.bulkClear.addEventListener('click', () => {
      clearSelection();
    });
    el.selectAll.addEventListener('click', () => {
      toggleSelectAll();
    });
    el.bulkActive.addEventListener('click', () => {
      void bulkUpdate({ status: 'in_progress' });
    });
    el.bulkDone.addEventListener('click', () => {
      void bulkUpdate({ status: 'done' });
    });
    el.bulkTodo.addEventListener('click', () => {
      void bulkUpdate({ status: 'todo' });
    });
    el.bulkHigh.addEventListener('click', () => {
      void bulkUpdate({ priority: 'high' });
    });
    el.bulkDelete.addEventListener('click', () => {
      void bulkDelete();
    });

    for (const button of document.querySelectorAll('[data-close]')) {
      button.addEventListener('click', () => {
        const dialog = document.getElementById(button.dataset.close);
        if (dialog && dialog.open) dialog.close();
      });
    }

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        saveView();
        // No need to keep the connection open while nobody looks at the board.
        closeLiveUpdates();
        return;
      }
      openLiveUpdates();
      // The board may have changed from the Agent in the meantime: refresh when the tab comes back.
      void loadTasks();
    });
  }

  /* ---------------- Boot ---------------- */

  function boot() {
    i18n.setLocale(i18n.detect());
    applyTranslations();
    applyTheme(themeMode());
    initWindow();
    restoreView();
    initEvents();
    initDragAndDrop();
    initKeyboard();
    openLiveUpdates();
    i18n.onChange(() => {
      applyTranslations();
      render();
    });
    void loadTasks();
  }

  boot();
})();
