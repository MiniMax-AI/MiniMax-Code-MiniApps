'use strict';

/**
 * 周计划 Mini App — 页面逻辑。
 * 页面只负责展示与交互；所有数据读写都走 Node 领域服务（/api/*）。
 */

const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const PRIORITY_LABEL = { high: '高优先级', medium: '中优先级', low: '低优先级' };
const FILTER_LABEL = { all: '全部任务', todo: '未完成', done: '已完成' };
const VIEW_STORAGE_KEY = 'weekly-planner:view';

/* ---------------------------------------------------------------- 工具函数 */

function $(id) {
  return document.getElementById(id);
}

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2).toLowerCase(), value);
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of [].concat(children)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

function toDateKey(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function fromDateKey(key) {
  const [year, month, day] = key.split('-').map(Number);
  return new Date(year, month - 1, day);
}

function isDateKey(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function startOfWeek(date) {
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const weekday = day.getDay();
  day.setDate(day.getDate() + (weekday === 0 ? -6 : 1 - weekday));
  return day;
}

function addDays(date, count) {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  next.setDate(next.getDate() + count);
  return next;
}

function dayDiff(later, earlier) {
  const a = Date.UTC(later.getFullYear(), later.getMonth(), later.getDate());
  const b = Date.UTC(earlier.getFullYear(), earlier.getMonth(), earlier.getDate());
  return Math.round((a - b) / 86400000);
}

function todayKey() {
  return toDateKey(new Date());
}

function formatDateKey(key) {
  const date = fromDateKey(key);
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

function formatFullDate(key) {
  const date = fromDateKey(key);
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

/* ------------------------------------------------------------------- 状态 */

const state = {
  tasks: [],
  warning: null,
  view: 'day',
  filter: 'all',
  weekStart: startOfWeek(new Date()),
  selectedDate: todayKey(),
  editingId: null,
  loading: true,
};

let pendingDeleteId = null;
let toastTimer = null;
let focusTaskId = null;
let focusTabDate = null;

/* --------------------------------------------------------------- DOM 引用 */

const dom = {
  addTaskButton: $('add-task-button'),
  prevWeekButton: $('prev-week-button'),
  nextWeekButton: $('next-week-button'),
  thisWeekButton: $('this-week-button'),
  weekRange: $('week-range'),
  viewTabs: Array.from(document.querySelectorAll('[data-view]')),
  filterButtons: Array.from(document.querySelectorAll('[data-filter]')),
  dayPanel: $('day-panel'),
  weekPanel: $('week-panel'),
  dayTabs: $('day-tabs'),
  dayTitle: $('day-title'),
  dayMeta: $('day-meta'),
  taskList: $('task-list'),
  dayEmpty: $('day-empty'),
  emptyTitle: $('empty-title'),
  emptyText: $('empty-text'),
  loadingState: $('loading-state'),
  weekGroups: $('week-groups'),
  weekMeta: $('week-meta'),
  progressSummary: $('progress-summary'),
  progressBar: $('progress-bar'),
  progressFill: $('progress-fill'),
  kpiTotal: $('kpi-total'),
  kpiDone: $('kpi-done'),
  kpiRate: $('kpi-rate'),
  dayDistribution: $('day-distribution'),
  errorBanner: $('error-banner'),
  errorText: $('error-text'),
  retryButton: $('retry-button'),
  toast: $('toast'),
  scrim: $('dialog-scrim'),
  dialog: $('task-dialog'),
  dialogTitle: $('task-dialog-title'),
  dialogSubtitle: $('task-dialog-subtitle'),
  form: $('task-form'),
  titleInput: $('task-title'),
  dateInput: $('task-date'),
  noteInput: $('task-note'),
  dialogError: $('dialog-error'),
  submitButton: $('task-submit-button'),
  cancelButton: $('task-cancel-button'),
  confirmDialog: $('confirm-dialog'),
  confirmText: $('confirm-text'),
  confirmOk: $('confirm-ok-button'),
  confirmCancel: $('confirm-cancel-button'),
};

const noticeBanner = el('p', { class: 'banner banner--notice', role: 'status' });
noticeBanner.hidden = true;
dom.errorBanner.parentNode.insertBefore(noticeBanner, dom.errorBanner);

/* ------------------------------------------------------------- 数据访问层 */

async function apiRequest(method, path, body) {
  const options = { method, headers: { accept: 'application/json' } };
  if (body !== undefined) {
    options.headers['content-type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  const response = await fetch(path, options);
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    throw new Error(
      payload && typeof payload.message === 'string' ? payload.message : '操作失败，请稍后重试。',
    );
  }
  return payload;
}

function applySnapshot(snapshot) {
  if (!snapshot) return;
  if (Array.isArray(snapshot.tasks)) state.tasks = snapshot.tasks;
  state.warning = typeof snapshot.warning === 'string' ? snapshot.warning : null;
}

async function loadTasks() {
  state.loading = true;
  render();
  try {
    const snapshot = await apiRequest('GET', '/api/state');
    applySnapshot(snapshot);
    hideError();
  } catch (error) {
    showError(error.message);
  } finally {
    state.loading = false;
    render();
  }
}

/* ---------------------------------------------------------------- 渲染层 */

function weekTasks() {
  const start = toDateKey(state.weekStart);
  const end = toDateKey(addDays(state.weekStart, 6));
  return state.tasks.filter((task) => task.date >= start && task.date <= end);
}

function applyFilter(tasks) {
  if (state.filter === 'todo') return tasks.filter((task) => !task.done);
  if (state.filter === 'done') return tasks.filter((task) => task.done);
  return tasks;
}

function render() {
  renderWeekLabel();
  renderProgress();
  renderDayTabs();
  renderDayView();
  renderWeekView();
  renderViewMode();
  renderNotice();
  applyFocus();
}

function renderWeekLabel() {
  const end = addDays(state.weekStart, 6);
  dom.weekRange.textContent = `${formatDateKey(toDateKey(state.weekStart))} - ${formatDateKey(toDateKey(end))}`;
}

function renderProgress() {
  const tasks = weekTasks();
  const done = tasks.filter((task) => task.done).length;
  const total = tasks.length;
  const rate = total === 0 ? 0 : Math.round((done / total) * 100);

  dom.kpiTotal.textContent = String(total);
  dom.kpiDone.textContent = String(done);
  dom.kpiRate.textContent = `${rate}%`;

  dom.progressFill.style.width = `${rate}%`;
  dom.progressFill.classList.toggle('is-complete', total > 0 && done === total);
  dom.progressBar.setAttribute('aria-valuenow', String(rate));
  dom.progressBar.setAttribute(
    'aria-valuetext',
    total === 0 ? '本周暂无任务' : `本周 ${total} 项任务，已完成 ${done} 项，完成率 ${rate}%`,
  );
  dom.progressSummary.textContent =
    total === 0
      ? '本周还没有安排任务'
      : `${formatDateKey(toDateKey(state.weekStart))} 起 · 已完成 ${done} / ${total} 项`;

  dom.dayDistribution.replaceChildren(
    ...Array.from({ length: 7 }, (_, index) => {
      const date = addDays(state.weekStart, index);
      const key = toDateKey(date);
      const dayTasks = state.tasks.filter((task) => task.date === key);
      const dayDone = dayTasks.filter((task) => task.done).length;
      const ratio = dayTasks.length === 0 ? 0 : Math.round((dayDone / dayTasks.length) * 100);
      const fill = el('span', { class: 'dist-item__fill' });
      fill.style.width = `${ratio}%`;
      return el(
        'li',
        {
          class: 'dist-item',
          title: `${WEEKDAYS[index]} ${formatDateKey(key)}：${dayDone}/${dayTasks.length} 完成`,
        },
        [
          el('span', { class: 'dist-item__label', text: WEEKDAYS[index] }),
          el('span', { class: 'dist-item__bar' }, [fill]),
          el('span', {
            class: 'dist-item__value',
            text: dayTasks.length === 0 ? '—' : `${dayDone}/${dayTasks.length}`,
          }),
        ],
      );
    }),
  );
}

function renderDayTabs() {
  const today = todayKey();
  dom.dayTabs.replaceChildren(
    ...Array.from({ length: 7 }, (_, index) => {
      const date = addDays(state.weekStart, index);
      const key = toDateKey(date);
      const dayTasks = state.tasks.filter((task) => task.date === key);
      const selected = key === state.selectedDate;
      const tab = el(
        'button',
        {
          type: 'button',
          class: 'day-tab',
          id: `day-tab-${key}`,
          role: 'tab',
          'aria-selected': selected ? 'true' : 'false',
          'aria-controls': 'day-panel',
          'aria-label': `${WEEKDAYS[index]} ${formatDateKey(key)}，${dayTasks.length} 项任务`,
          tabindex: selected ? '0' : '-1',
          'data-date': key,
        },
        [
          el('span', { class: 'day-tab__weekday', text: WEEKDAYS[index] }),
          el('span', { class: 'day-tab__date', text: `${date.getMonth() + 1}/${date.getDate()}` }),
          key === today ? el('span', { class: 'day-tab__today', text: '今天' }) : null,
          el('span', { class: 'day-tab__count', text: `${dayTasks.length} 项` }),
        ],
      );
      return tab;
    }),
  );
}

function renderDayView() {
  const key = state.selectedDate;
  const dayTasks = state.tasks.filter((task) => task.date === key);
  const visible = applyFilter(dayTasks);

  dom.dayTitle.textContent = `${formatFullDate(key)} ${WEEKDAYS[(dayDiff(fromDateKey(key), state.weekStart) + 7) % 7]}`;
  dom.dayMeta.textContent =
    state.filter === 'all'
      ? `共 ${dayTasks.length} 项任务`
      : `${FILTER_LABEL[state.filter]} · ${visible.length} / ${dayTasks.length} 项`;

  dom.taskList.replaceChildren(...visible.map(renderTaskItem));

  dom.dayEmpty.hidden = visible.length > 0 || state.loading;
  if (dayTasks.length === 0) {
    dom.emptyTitle.textContent = '这一天还没有任务';
    dom.emptyText.textContent = '点击右上角“新建任务”，把要做的事情添加进来。';
  } else {
    dom.emptyTitle.textContent =
      state.filter === 'done' ? '这一天没有已完成的任务' : '这一天没有未完成的任务';
    dom.emptyText.textContent = '换个筛选条件，或切回“全部”查看这一天的安排。';
  }
  dom.loadingState.hidden = !state.loading;
}

function renderWeekView() {
  const tasks = weekTasks();
  const visible = applyFilter(tasks);
  dom.weekMeta.textContent =
    state.filter === 'all'
      ? `共 ${tasks.length} 项任务`
      : `${FILTER_LABEL[state.filter]} · ${visible.length} / ${tasks.length} 项`;

  const groups = Array.from({ length: 7 }, (_, index) => {
    const date = addDays(state.weekStart, index);
    const key = toDateKey(date);
    const dayTasks = visible.filter((task) => task.date === key);
    const done = dayTasks.filter((task) => task.done).length;

    const head = el('div', { class: 'week-group__head' }, [
      el('h3', { class: 'week-group__title', text: `${WEEKDAYS[index]} · ${formatDateKey(key)}` }),
      el('span', {
        class: 'week-group__meta',
        text: dayTasks.length === 0 ? '无任务' : `${done} / ${dayTasks.length} 完成`,
      }),
    ]);

    const body =
      dayTasks.length === 0
        ? [el('p', { class: 'week-group__empty', text: '这一天没有安排任务。' })]
        : [el('ul', { class: 'task-list' }, dayTasks.map(renderTaskItem))];

    return el('section', { class: 'week-group' }, [head, ...body]);
  });

  dom.weekGroups.replaceChildren(...groups);
}

function renderViewMode() {
  const isDay = state.view === 'day';
  dom.dayPanel.hidden = !isDay;
  dom.weekPanel.hidden = isDay;
  for (const tab of dom.viewTabs) {
    const active = tab.dataset.view === state.view;
    tab.setAttribute('aria-selected', active ? 'true' : 'false');
    tab.tabIndex = active ? 0 : -1;
  }
  for (const button of dom.filterButtons) {
    button.setAttribute('aria-pressed', button.dataset.filter === state.filter ? 'true' : 'false');
  }
}

function renderNotice() {
  if (!state.warning) {
    noticeBanner.hidden = true;
    noticeBanner.textContent = '';
    return;
  }
  noticeBanner.textContent = state.warning;
  noticeBanner.hidden = false;
}

function applyFocus() {
  if (focusTabDate) {
    const tab = dom.dayTabs.querySelector(`[data-date="${focusTabDate}"]`);
    focusTabDate = null;
    if (tab) {
      tab.focus();
      return;
    }
  }
  if (focusTaskId) {
    const panel = state.view === 'day' ? dom.dayPanel : dom.weekPanel;
    const input = panel.querySelector(`input[data-task-id="${focusTaskId}"]`);
    focusTaskId = null;
    if (input) input.focus();
  }
}

function renderTaskItem(task) {
  const item = el('li', { class: task.done ? 'task-item is-done' : 'task-item' });

  const checkbox = el('input', {
    type: 'checkbox',
    'data-task-id': task.id,
    'aria-label': `${task.done ? '标记未完成' : '标记完成'}：${task.title}`,
  });
  checkbox.checked = task.done;

  const meta = el('div', { class: 'task-meta' }, [
    el('span', { class: `pill pill--${task.priority}`, text: PRIORITY_LABEL[task.priority] }),
    el('time', { datetime: task.date, text: formatDateKey(task.date) }),
    task.done ? el('span', { class: 'pill pill--done', text: '已完成' }) : null,
    task.note ? el('span', { class: 'task-note', text: task.note }) : null,
  ]);

  const body = el('div', { class: 'task-body' }, [
    el('p', { class: 'task-title', text: task.title }),
    meta,
  ]);

  const actions = el('div', { class: 'task-actions' }, [
    iconButton('edit', '编辑任务', 'edit', task.id),
    iconButton('trash', '删除任务', 'delete', task.id),
  ]);

  item.append(el('label', { class: 'task-check' }, [checkbox]), body, actions);
  return item;
}

const ICON_PATHS = {
  edit: ['M12 20h9', 'M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z'],
  trash: ['M3 6h18', 'M8 6V4h8v2', 'M19 6l-1 14H6L5 6', 'M10 11v6', 'M14 11v6'],
};

function iconButton(name, label, action, taskId) {
  const button = el('button', {
    type: 'button',
    class: action === 'delete' ? 'icon-action icon-action--danger' : 'icon-action',
    'aria-label': label,
    title: label,
    'data-action': action,
    'data-task-id': taskId,
  });
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  for (const d of ICON_PATHS[name] ?? []) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  button.append(svg);
  return button;
}

/* ----------------------------------------------------------------- 交互 */

/**
 * 打开对话框。
 * 文档不可见时（窗口在后台）浏览器会拒绝 showModal()，此时降级为非模态打开，
 * 保证新建、编辑、删除在任何窗口状态下都可用。
 */
function showDialog(dialog) {
  let modal = false;
  if (typeof dialog.showModal === 'function') {
    try {
      dialog.showModal();
      modal = true;
    } catch {
      modal = false;
    }
  }
  if (!modal) {
    dialog.setAttribute('open', '');
    dom.scrim.hidden = false;
  }
  return modal;
}

function hideDialog(dialog) {
  if (dialog.open) {
    try {
      dialog.close();
    } catch {
      dialog.removeAttribute('open');
    }
  }
  dom.scrim.hidden = true;
}

function selectDate(key) {
  if (!isDateKey(key)) return;
  state.selectedDate = key;
  saveViewState();
  render();
}

function shiftWeek(delta) {
  const offset = dayDiff(fromDateKey(state.selectedDate), state.weekStart);
  state.weekStart = addDays(state.weekStart, delta * 7);
  const clamped = Math.min(Math.max(offset, 0), 6);
  state.selectedDate = toDateKey(addDays(state.weekStart, clamped));
  saveViewState();
  render();
}

function goToThisWeek() {
  state.weekStart = startOfWeek(new Date());
  state.selectedDate = todayKey();
  saveViewState();
  render();
}

async function toggleTask(task, done) {
  focusTaskId = task.id;
  try {
    const snapshot = await apiRequest('PATCH', `/api/tasks/${encodeURIComponent(task.id)}`, { done });
    applySnapshot(snapshot);
  } catch (error) {
    showError(error.message);
  }
  render();
}

function openTaskDialog(task) {
  state.editingId = task ? task.id : null;
  dom.dialogTitle.textContent = task ? '编辑任务' : '新建任务';
  dom.dialogSubtitle.textContent = task
    ? '可以修改标题、日期、优先级或备注。'
    : '记录一件本周要做的事。';
  dom.titleInput.value = task ? task.title : '';
  dom.dateInput.value = task
    ? task.date
    : state.view === 'day'
      ? state.selectedDate
      : todayKey();
  dom.noteInput.value = task ? task.note : '';
  const radio = dom.form.querySelector(`input[name="priority"][value="${task ? task.priority : 'medium'}"]`);
  if (radio) radio.checked = true;
  dom.dialogError.hidden = true;
  dom.submitButton.textContent = task ? '保存修改' : '保存任务';
  showDialog(dom.dialog);
  dom.titleInput.focus();
}

function openConfirmDialog(task) {
  pendingDeleteId = task.id;
  dom.confirmText.textContent = `「${task.title}」将被永久删除，此操作无法撤销。`;
  showDialog(dom.confirmDialog);
  dom.confirmCancel.focus();
}

function showDialogError(message) {
  dom.dialogError.textContent = message;
  dom.dialogError.hidden = false;
}

function showError(message) {
  dom.errorText.textContent = message;
  dom.errorBanner.hidden = false;
}

function hideError() {
  dom.errorBanner.hidden = true;
  dom.errorText.textContent = '';
}

function showToast(message) {
  dom.toast.textContent = message;
  dom.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    dom.toast.hidden = true;
  }, 2600);
}

/* ------------------------------------------------------- 视图状态（本地） */

function saveViewState() {
  try {
    localStorage.setItem(
      VIEW_STORAGE_KEY,
      JSON.stringify({
        view: state.view,
        filter: state.filter,
        weekStart: toDateKey(state.weekStart),
        selectedDate: state.selectedDate,
      }),
    );
  } catch {
    /* 视图状态持久化失败不影响主流程 */
  }
}

function loadViewState() {
  try {
    const raw = localStorage.getItem(VIEW_STORAGE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved.view === 'day' || saved.view === 'week') state.view = saved.view;
    if (['all', 'todo', 'done'].includes(saved.filter)) state.filter = saved.filter;
    if (isDateKey(saved.weekStart)) state.weekStart = startOfWeek(fromDateKey(saved.weekStart));
    if (isDateKey(saved.selectedDate)) state.selectedDate = saved.selectedDate;
    const start = toDateKey(state.weekStart);
    const end = toDateKey(addDays(state.weekStart, 6));
    if (state.selectedDate < start || state.selectedDate > end) {
      state.selectedDate = start;
    }
  } catch {
    /* 忽略损坏的视图状态 */
  }
}

/* --------------------------------------------------------------- 事件绑定 */

/**
 * 任务行与日期标签每次渲染都会被重建，因此事件统一委托在稳定的 document 上，
 * 避免重绘正好发生在按下与抬起之间时丢失点击。
 */
let pointerActionHandled = false;

function runTaskAction(element) {
  const task = state.tasks.find((item) => item.id === element.dataset.taskId);
  if (!task) return false;
  if (element.dataset.action === 'edit') {
    openTaskDialog(task);
    return true;
  }
  if (element.dataset.action === 'delete') {
    openConfirmDialog(task);
    return true;
  }
  return false;
}

document.addEventListener('pointerdown', (event) => {
  const element =
    event.target instanceof Element ? event.target.closest('[data-action]') : null;
  pointerActionHandled = element ? runTaskAction(element) : false;
});

document.addEventListener('click', (event) => {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;

  const actionElement = target.closest('[data-action]');
  if (actionElement) {
    if (pointerActionHandled) {
      pointerActionHandled = false;
      return;
    }
    runTaskAction(actionElement);
    return;
  }

  const dayTab = target.closest('.day-tab');
  if (dayTab && dayTab.dataset.date) selectDate(dayTab.dataset.date);
});

document.addEventListener('change', (event) => {
  const target = event.target;
  if (!(target instanceof HTMLInputElement)) return;
  if (!target.matches('input[data-task-id]')) return;
  const task = state.tasks.find((item) => item.id === target.dataset.taskId);
  if (!task) return;
  void toggleTask(task, target.checked);
});

dom.addTaskButton.addEventListener('click', () => openTaskDialog(null));
dom.prevWeekButton.addEventListener('click', () => shiftWeek(-1));
dom.nextWeekButton.addEventListener('click', () => shiftWeek(1));
dom.thisWeekButton.addEventListener('click', goToThisWeek);
dom.retryButton.addEventListener('click', () => void loadTasks());

for (const tab of dom.viewTabs) {
  tab.addEventListener('click', () => {
    state.view = tab.dataset.view === 'week' ? 'week' : 'day';
    saveViewState();
    render();
  });
  tab.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const next = state.view === 'day' ? 'week' : 'day';
    state.view = next;
    saveViewState();
    render();
    const target = dom.viewTabs.find((item) => item.dataset.view === next);
    if (target) target.focus();
  });
}

for (const button of dom.filterButtons) {
  button.addEventListener('click', () => {
    state.filter = button.dataset.filter;
    saveViewState();
    render();
  });
}

dom.dayTabs.addEventListener('keydown', (event) => {
  if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
  event.preventDefault();
  const delta = event.key === 'ArrowRight' ? 1 : -1;
  const index = (dayDiff(fromDateKey(state.selectedDate), state.weekStart) + delta + 7) % 7;
  const key = toDateKey(addDays(state.weekStart, index));
  state.selectedDate = key;
  focusTabDate = key;
  saveViewState();
  render();
});

dom.form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const title = dom.titleInput.value.trim();
  if (!title) {
    showDialogError('请填写任务标题。');
    dom.titleInput.focus();
    return;
  }
  const date = dom.dateInput.value;
  if (!isDateKey(date)) {
    showDialogError('请选择有效日期。');
    dom.dateInput.focus();
    return;
  }
  const checked = dom.form.querySelector('input[name="priority"]:checked');
  const priority = checked ? checked.value : 'medium';
  const note = dom.noteInput.value.trim();

  dom.submitButton.disabled = true;
  try {
    if (state.editingId) {
      const snapshot = await apiRequest('PATCH', `/api/tasks/${encodeURIComponent(state.editingId)}`, {
        title,
        date,
        priority,
        note,
      });
      applySnapshot(snapshot);
      hideDialog(dom.dialog);
      showToast('任务已更新');
    } else {
      const snapshot = await apiRequest('POST', '/api/tasks', { title, date, priority, note });
      applySnapshot(snapshot);
      // 新任务可能落在别的周：把视图切到它所在的日期，避免“任务不见了”。
      state.weekStart = startOfWeek(fromDateKey(date));
      state.selectedDate = date;
      saveViewState();
      hideDialog(dom.dialog);
      showToast('任务已添加');
    }
    hideError();
    render();
  } catch (error) {
    showDialogError(error.message);
  } finally {
    dom.submitButton.disabled = false;
  }
});

dom.cancelButton.addEventListener('click', () => hideDialog(dom.dialog));
dom.confirmCancel.addEventListener('click', () => {
  pendingDeleteId = null;
  hideDialog(dom.confirmDialog);
});
dom.scrim.addEventListener('click', () => {
  if (dom.confirmDialog.open) {
    pendingDeleteId = null;
    hideDialog(dom.confirmDialog);
  } else if (dom.dialog.open) {
    hideDialog(dom.dialog);
  }
});
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  if (dom.confirmDialog.open) {
    pendingDeleteId = null;
    hideDialog(dom.confirmDialog);
  } else if (dom.dialog.open) {
    hideDialog(dom.dialog);
  }
});

dom.confirmOk.addEventListener('click', async () => {
  const id = pendingDeleteId;
  pendingDeleteId = null;
  hideDialog(dom.confirmDialog);
  if (!id) return;
  try {
    const snapshot = await apiRequest('DELETE', `/api/tasks/${encodeURIComponent(id)}`);
    applySnapshot(snapshot);
    hideError();
    render();
    showToast('任务已删除');
  } catch (error) {
    showError(error.message);
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    saveViewState();
    return;
  }
  void loadTasks();
});

/* ------------------------------------------------------------------ 启动 */

loadViewState();
render();
void loadTasks();
