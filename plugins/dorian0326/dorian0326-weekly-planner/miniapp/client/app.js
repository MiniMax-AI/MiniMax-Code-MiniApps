/* 周计划 — 客户端：手动录入、按天查看、标记完成、跟踪本周进度 */
(function () {
  'use strict';

  var PRIORITY_LABEL = { high: '高', medium: '中', low: '低' };
  var PRIORITY_ORDER = { high: 0, medium: 1, low: 2 };
  var WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
  var VIEW_KEY = 'weekly-planner:view';
  var THEME_KEY = 'weekly-planner:theme';

  var ICON_SUN = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"></circle><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"></path></svg>';
  var ICON_MOON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"></path></svg>';
  var ICON_CALENDAR = '<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"></rect><path d="M8 3v4M16 3v4M3 10h18"></path></svg>';
  var ICON_CHECK = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 13 4 4L19 7"></path></svg>';
  var ICON_PENCIL = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"></path></svg>';
  var ICON_TRASH = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"></path></svg>';

  var state = {
    tasks: [],
    loading: true,
    error: null,
    mode: 'day',
    weekOffset: 0,
    selectedDate: null,
    editingId: null,
    pendingDeleteId: null,
    theme: 'auto'
  };

  var dom = {};
  var loadedOnce = false;

  /* ---------- helpers ---------- */

  function escapeHtml(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function pad2(value) {
    return value < 10 ? '0' + value : String(value);
  }

  function toIso(date) {
    return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
  }

  function parseIso(iso) {
    var parts = String(iso).split('-');
    return new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  }

  function addDays(date, count) {
    var copy = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    copy.setDate(copy.getDate() + count);
    return copy;
  }

  function today() {
    var now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  }

  function startOfWeek(date) {
    var copy = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    copy.setDate(copy.getDate() - ((copy.getDay() + 6) % 7));
    return copy;
  }

  function weekDays(offset) {
    var start = addDays(startOfWeek(today()), offset * 7);
    var days = [];
    for (var i = 0; i < 7; i += 1) days.push(addDays(start, i));
    return days;
  }

  function weekdayIndex(date) {
    return (date.getDay() + 6) % 7;
  }

  function formatMonthDay(date) {
    return (date.getMonth() + 1) + '月' + date.getDate() + '日';
  }

  function relativeLabel(offset) {
    if (offset === 0) return '本周';
    if (offset === -1) return '上周';
    if (offset === 1) return '下周';
    return Math.abs(offset) + (offset < 0 ? ' 周前' : ' 周后');
  }

  function selectedDateIso() {
    var days = weekDays(state.weekOffset);
    if (state.selectedDate) {
      for (var i = 0; i < days.length; i += 1) {
        if (toIso(days[i]) === state.selectedDate) return state.selectedDate;
      }
    }
    if (state.weekOffset === 0) return toIso(today());
    return toIso(days[0]);
  }

  function tasksOn(iso) {
    return state.tasks.filter(function (task) {
      return task.date === iso;
    });
  }

  function sortTasks(list) {
    return list.slice().sort(function (a, b) {
      if (a.done !== b.done) return a.done ? 1 : -1;
      var delta = (PRIORITY_ORDER[a.priority] || 0) - (PRIORITY_ORDER[b.priority] || 0);
      if (delta !== 0) return delta;
      return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
    });
  }

  function findTask(id) {
    for (var i = 0; i < state.tasks.length; i += 1) {
      if (state.tasks[i].id === id) return state.tasks[i];
    }
    return null;
  }

  /* ---------- view state persistence ---------- */

  function readViewState() {
    try {
      var raw = window.localStorage.getItem(VIEW_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (error) {
      return null;
    }
  }

  function saveViewState() {
    try {
      window.localStorage.setItem(
        VIEW_KEY,
        JSON.stringify({
          mode: state.mode,
          weekOffset: state.weekOffset,
          selectedDate: state.selectedDate
        })
      );
    } catch (error) {
      /* view state is best effort */
    }
  }

  /* ---------- theme ---------- */

  function readTheme() {
    try {
      return window.localStorage.getItem(THEME_KEY);
    } catch (error) {
      return null;
    }
  }

  function saveTheme(theme) {
    try {
      window.localStorage.setItem(THEME_KEY, theme);
    } catch (error) {
      /* theme is best effort */
    }
  }

  function systemTheme() {
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
    return 'light';
  }

  function effectiveTheme() {
    return state.theme === 'light' || state.theme === 'dark' ? state.theme : systemTheme();
  }

  function applyTheme() {
    var theme = effectiveTheme();
    if (state.theme === 'light' || state.theme === 'dark') {
      document.documentElement.setAttribute('data-theme', state.theme);
    } else {
      document.documentElement.removeAttribute('data-theme');
    }
    if (dom.themeToggle) {
      dom.themeToggle.innerHTML = theme === 'dark' ? ICON_SUN : ICON_MOON;
      dom.themeToggle.setAttribute('aria-label', theme === 'dark' ? '切换到浅色模式' : '切换到深色模式');
      dom.themeToggle.setAttribute('title', theme === 'dark' ? '切换到浅色模式' : '切换到深色模式');
    }
  }

  /* ---------- api ---------- */

  async function request(url, options) {
    var response = await fetch(url, options);
    var payload = null;
    try {
      payload = await response.json();
    } catch (error) {
      payload = null;
    }
    if (!response.ok) {
      var detail = payload && payload.error ? payload.error : null;
      var failure = new Error(detail && detail.message ? detail.message : '请求失败，请稍后重试');
      failure.code = detail && detail.code ? detail.code : 'http_' + response.status;
      throw failure;
    }
    return payload;
  }

  var api = {
    load: function () {
      return request('/api/state');
    },
    create: function (payload) {
      return request('/api/tasks', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload)
      });
    },
    update: function (id, payload) {
      return request('/api/tasks/' + encodeURIComponent(id), {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload)
      });
    },
    remove: function (id) {
      return request('/api/tasks/' + encodeURIComponent(id), { method: 'DELETE' });
    }
  };

  /* ---------- rendering ---------- */

  function renderHeader() {
    var days = weekDays(state.weekOffset);
    dom.weekRange.textContent =
      relativeLabel(state.weekOffset) + ' · ' + formatMonthDay(days[0]) + ' – ' + formatMonthDay(days[6]);
  }

  function renderProgress() {
    var days = weekDays(state.weekOffset);
    var weekTasks = [];
    for (var i = 0; i < days.length; i += 1) {
      weekTasks = weekTasks.concat(tasksOn(toIso(days[i])));
    }
    var total = weekTasks.length;
    var done = 0;
    for (var j = 0; j < weekTasks.length; j += 1) {
      if (weekTasks[j].done) done += 1;
    }
    var rate = total ? Math.round((done / total) * 100) : 0;

    dom.progressHeading.textContent = relativeLabel(state.weekOffset) + '进度';
    dom.progressSummary.textContent = total
      ? '已完成 ' + done + ' / ' + total + ' 个任务'
      : '这一周还没有任务';
    dom.kpiDone.textContent = String(done);
    dom.kpiTotal.textContent = String(total);
    dom.kpiRate.textContent = rate + '%';
    dom.progressFill.style.width = rate + '%';
    dom.progressTrack.setAttribute('aria-valuenow', String(rate));
    dom.progressTrack.setAttribute(
      'aria-valuetext',
      '完成率 ' + rate + '%，已完成 ' + done + ' 个，共 ' + total + ' 个任务'
    );

    var bars = [];
    for (var k = 0; k < days.length; k += 1) {
      var list = tasksOn(toIso(days[k]));
      var dayDone = 0;
      for (var m = 0; m < list.length; m += 1) {
        if (list[m].done) dayDone += 1;
      }
      var ratio = list.length ? dayDone / list.length : 0;
      var label = WEEKDAYS[k] + '：已完成 ' + dayDone + ' / 共 ' + list.length + ' 个任务';
      bars.push(
        '<div class="chart-item" role="img" aria-label="' + escapeHtml(label) + '">' +
          '<span class="chart-item__value">' +
            (list.length ? dayDone + '/' + list.length : '—') +
          '</span>' +
          '<div class="chart-item__track" aria-hidden="true">' +
            '<div class="chart-item__fill" style="height:' + Math.round(ratio * 100) + '%"></div>' +
          '</div>' +
          '<span class="chart-item__label">' + WEEKDAYS[k] + '</span>' +
        '</div>'
      );
    }
    dom.weekChart.innerHTML = bars.join('');
  }

  function renderToolbar() {
    dom.currentWeek.disabled = state.weekOffset === 0;
    for (var i = 0; i < dom.modeButtons.length; i += 1) {
      var button = dom.modeButtons[i];
      var active = button.getAttribute('data-mode') === state.mode;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  }

  function renderDayStrip() {
    var days = weekDays(state.weekOffset);
    var selected = selectedDateIso();
    var todayIso = toIso(today());
    var chips = [];
    for (var i = 0; i < days.length; i += 1) {
      var day = days[i];
      var iso = toIso(day);
      var list = tasksOn(iso);
      var dayDone = 0;
      for (var j = 0; j < list.length; j += 1) {
        if (list[j].done) dayDone += 1;
      }
      var isSelected = iso === selected;
      var isToday = iso === todayIso;
      var label = WEEKDAYS[i] + ' ' + formatMonthDay(day) + '，' + list.length + ' 个任务，已完成 ' + dayDone + ' 个';
      chips.push(
        '<button type="button" class="day-chip' +
          (isSelected ? ' is-selected' : '') +
          (isToday ? ' is-today' : '') +
          '" data-action="select-day" data-date="' + iso + '"' +
          ' aria-pressed="' + (isSelected ? 'true' : 'false') + '"' +
          ' aria-label="' + escapeHtml(label) + '">' +
          '<span class="day-chip__weekday">' + WEEKDAYS[i] + '</span>' +
          '<span class="day-chip__date">' + day.getDate() + '</span>' +
          '<span class="day-chip__count">' + list.length + ' 个任务</span>' +
        '</button>'
      );
    }
    dom.dayStrip.innerHTML = chips.join('');
  }

  function taskItemHtml(task, compact) {
    var title = escapeHtml(task.title);
    var classes = ['task'];
    if (task.done) classes.push('is-done');
    if (compact) classes.push('task--compact', 'pri-' + task.priority);

    var checkLabel =
      (task.done ? '标记为未完成：' : '标记为完成：') + task.title + '，优先级' + PRIORITY_LABEL[task.priority];
    var html = '<li class="' + classes.join(' ') + '">';
    html +=
      '<label class="task__check">' +
      '<input type="checkbox" data-task-id="' + escapeHtml(task.id) + '"' + (task.done ? ' checked' : '') +
      ' aria-label="' + escapeHtml(checkLabel) + '" />' +
      '<span class="task__check-box" aria-hidden="true">' + ICON_CHECK + '</span>' +
      '</label>';
    html += '<div class="task__body"><span class="task__title"' + (compact ? ' title="' + escapeHtml(task.title) + '"' : '') + '>' + title + '</span>';
    if (!compact && task.note) html += '<span class="task__note">' + escapeHtml(task.note) + '</span>';
    html += '</div>';
    html += '<span class="pill pill--' + task.priority + (compact ? ' pill--compact' : '') + '">' + PRIORITY_LABEL[task.priority] + '</span>';
    html +=
      '<div class="task__actions">' +
      '<button type="button" class="icon-button icon-button--sm" data-action="edit" data-id="' + escapeHtml(task.id) +
      '" aria-label="编辑任务：' + title + '">' + ICON_PENCIL + '</button>' +
      '<button type="button" class="icon-button icon-button--sm icon-button--danger" data-action="remove" data-id="' + escapeHtml(task.id) +
      '" aria-label="删除任务：' + title + '">' + ICON_TRASH + '</button>' +
      '</div>';
    html += '</li>';
    return html;
  }

  function renderDayContent() {
    var iso = selectedDateIso();
    var date = parseIso(iso);
    var list = sortTasks(tasksOn(iso));
    var done = 0;
    for (var i = 0; i < list.length; i += 1) {
      if (list[i].done) done += 1;
    }
    if (!list.length) {
      dom.dayContent.innerHTML =
        '<div class="empty-state">' + ICON_CALENDAR +
        '<p class="empty-state__title">这一天还没有任务</p>' +
        '<p class="empty-state__hint">' +
          escapeHtml(formatMonthDay(date) + ' ' + WEEKDAYS[weekdayIndex(date)]) +
          '，点击「新建任务」安排一件事</p>' +
        '<button type="button" class="button button--secondary" data-action="new-task">新建任务</button>' +
        '</div>';
      return;
    }
    dom.dayContent.innerHTML =
      '<div class="day-heading"><h3>' +
        escapeHtml(formatMonthDay(date) + ' ' + WEEKDAYS[weekdayIndex(date)]) +
      '</h3><span class="muted-text">' + done + ' / ' + list.length + ' 已完成</span></div>' +
      '<ul class="task-list">' +
        list.map(function (task) {
          return taskItemHtml(task, false);
        }).join('') +
      '</ul>';
  }

  function renderWeekContent() {
    var days = weekDays(state.weekOffset);
    var todayIso = toIso(today());
    var columns = [];
    for (var i = 0; i < days.length; i += 1) {
      var day = days[i];
      var iso = toIso(day);
      var list = sortTasks(tasksOn(iso));
      var body = list.length
        ? '<ul class="task-list task-list--compact">' +
            list.map(function (task) {
              return taskItemHtml(task, true);
            }).join('') +
          '</ul>'
        : '<p class="day-column__empty">暂无任务</p>';
      columns.push(
        '<section class="day-column' + (iso === todayIso ? ' is-today' : '') + '" aria-label="' +
          escapeHtml(WEEKDAYS[i] + ' ' + formatMonthDay(day)) + '">' +
          '<header class="day-column__head">' +
            '<h3>' + WEEKDAYS[i] +
              '<span class="day-column__date">' + (day.getMonth() + 1) + '/' + day.getDate() + '</span>' +
            '</h3>' +
            '<span class="day-column__count">' + list.length + '</span>' +
          '</header>' + body +
        '</section>'
      );
    }
    dom.weekContent.innerHTML = '<div class="week-grid">' + columns.join('') + '</div>';
  }

  function renderStatus() {
    if (state.loading) {
      dom.status.innerHTML =
        '<div class="panel" aria-busy="true">' +
          '<div class="skeleton" style="width:38%;height:16px"></div>' +
          '<div class="skeleton" style="width:72%;margin-top:14px"></div>' +
          '<div class="skeleton" style="width:56%;margin-top:10px"></div>' +
        '</div>';
      return;
    }
    if (state.error) {
      dom.status.innerHTML =
        '<div class="banner" role="alert">' +
          '<span>' + escapeHtml(state.error) + '</span>' +
          '<button type="button" class="button button--secondary" data-action="retry">重试</button>' +
        '</div>';
      return;
    }
    dom.status.innerHTML = '';
  }

  function render() {
    renderHeader();
    renderStatus();
    renderProgress();
    renderToolbar();
    if (state.loading || state.error) {
      dom.dayStrip.innerHTML = '';
      dom.dayContent.innerHTML = '';
      dom.weekContent.innerHTML = '';
    } else {
      renderDayStrip();
      renderDayContent();
      renderWeekContent();
    }
    dom.dayPanel.hidden = state.mode !== 'day';
    dom.weekPanel.hidden = state.mode !== 'week';
  }

  /* ---------- data flow ---------- */

  async function refresh(showLoading) {
    if (showLoading) {
      state.loading = true;
      render();
    }
    try {
      var payload = await api.load();
      state.tasks = payload && Array.isArray(payload.tasks) ? payload.tasks : [];
      state.error = null;
      loadedOnce = true;
    } catch (error) {
      state.error = error.message || '无法读取本机保存的计划数据';
    } finally {
      state.loading = false;
      render();
    }
  }

  async function toggleTask(id, done) {
    var index = -1;
    for (var i = 0; i < state.tasks.length; i += 1) {
      if (state.tasks[i].id === id) index = i;
    }
    if (index === -1) return;
    var previous = state.tasks[index];
    var optimistic = Object.assign({}, previous, {
      done: done,
      completedAt: done ? new Date().toISOString() : null
    });
    state.tasks[index] = optimistic;
    render();
    try {
      var payload = await api.update(id, { done: done });
      if (payload && payload.task) {
        var current = -1;
        for (var j = 0; j < state.tasks.length; j += 1) {
          if (state.tasks[j].id === id) current = j;
        }
        if (current !== -1) state.tasks[current] = payload.task;
      }
      render();
    } catch (error) {
      var back = -1;
      for (var k = 0; k < state.tasks.length; k += 1) {
        if (state.tasks[k].id === id) back = k;
      }
      if (back !== -1) state.tasks[back] = previous;
      render();
      showToast(error.message || '更新失败', 'error');
    }
  }

  /* ---------- editor dialog ---------- */

  function defaultNewDate() {
    return state.mode === 'day' ? selectedDateIso() : toIso(today());
  }

  function clearFieldError(input, errorNode) {
    input.removeAttribute('aria-invalid');
    errorNode.textContent = '';
    errorNode.hidden = true;
  }

  function showFieldError(input, errorNode, message) {
    input.setAttribute('aria-invalid', 'true');
    errorNode.textContent = message;
    errorNode.hidden = false;
  }

  function openEditor(task) {
    state.editingId = task ? task.id : null;
    dom.taskDialogTitle.textContent = task ? '编辑任务' : '新建任务';
    dom.taskTitleInput.value = task ? task.title : '';
    dom.taskDateInput.value = task ? task.date : defaultNewDate();
    dom.taskNoteInput.value = task && task.note ? task.note : '';
    var priority = task ? task.priority : 'medium';
    var radio = dom.taskForm.querySelector('input[name="priority"][value="' + priority + '"]');
    if (radio) radio.checked = true;
    clearFieldError(dom.taskTitleInput, dom.taskTitleError);
    clearFieldError(dom.taskDateInput, dom.taskDateError);
    dom.taskFormError.textContent = '';
    dom.taskFormError.hidden = true;
    if (!dom.taskDialog.open) dom.taskDialog.showModal();
    dom.taskTitleInput.focus();
  }

  function setEditorBusy(busy) {
    dom.taskSubmit.disabled = busy;
    dom.taskSubmit.textContent = busy ? '保存中…' : '保存';
    dom.taskCancel.disabled = busy;
  }

  async function handleSubmit(event) {
    event.preventDefault();
    var title = dom.taskTitleInput.value.trim();
    var date = dom.taskDateInput.value;
    var note = dom.taskNoteInput.value.trim();
    var checked = dom.taskForm.querySelector('input[name="priority"]:checked');
    var priority = checked ? checked.value : 'medium';

    clearFieldError(dom.taskTitleInput, dom.taskTitleError);
    clearFieldError(dom.taskDateInput, dom.taskDateError);
    dom.taskFormError.textContent = '';
    dom.taskFormError.hidden = true;

    var valid = true;
    if (!title) {
      showFieldError(dom.taskTitleInput, dom.taskTitleError, '请填写任务名称');
      valid = false;
    } else if (title.length > 120) {
      showFieldError(dom.taskTitleInput, dom.taskTitleError, '任务名称不能超过 120 个字');
      valid = false;
    }
    if (!date) {
      showFieldError(dom.taskDateInput, dom.taskDateError, '请选择日期');
      valid = false;
    }
    if (!valid) {
      dom.taskTitleInput.focus();
      return;
    }

    setEditorBusy(true);
    try {
      if (state.editingId) {
        await api.update(state.editingId, {
          title: title,
          date: date,
          priority: priority,
          note: note
        });
        showToast('任务已更新', 'success');
      } else {
        await api.create({
          title: title,
          date: date,
          priority: priority,
          note: note
        });
        showToast('任务已添加', 'success');
      }
      dom.taskDialog.close();
      await refresh(false);
    } catch (error) {
      dom.taskFormError.textContent = error.message || '保存失败，请重试';
      dom.taskFormError.hidden = false;
    } finally {
      setEditorBusy(false);
    }
  }

  /* ---------- remove dialog ---------- */

  function openRemove(task) {
    state.pendingDeleteId = task.id;
    dom.deleteTaskTitle.textContent = task.title;
    if (!dom.deleteDialog.open) dom.deleteDialog.showModal();
    dom.deleteConfirm.focus();
  }

  async function confirmRemove() {
    var id = state.pendingDeleteId;
    if (!id) return;
    dom.deleteConfirm.disabled = true;
    dom.deleteConfirm.textContent = '删除中…';
    try {
      await api.remove(id);
      dom.deleteDialog.close();
      state.pendingDeleteId = null;
      showToast('任务已删除', 'success');
      await refresh(false);
    } catch (error) {
      showToast(error.message || '删除失败，请重试', 'error');
    } finally {
      dom.deleteConfirm.disabled = false;
      dom.deleteConfirm.textContent = '删除';
    }
  }

  /* ---------- toast ---------- */

  function showToast(message, tone) {
    var node = document.createElement('div');
    node.className = 'toast toast--' + (tone || 'info');
    node.textContent = message;
    dom.toastRegion.appendChild(node);
    window.setTimeout(function () {
      node.classList.add('is-leaving');
      window.setTimeout(function () {
        if (node.parentNode) node.parentNode.removeChild(node);
      }, 220);
    }, 2600);
  }

  /* ---------- events ---------- */

  function bindEvents() {
    dom.newTaskButton.addEventListener('click', function () {
      openEditor(null);
    });

    dom.themeToggle.addEventListener('click', function () {
      state.theme = effectiveTheme() === 'dark' ? 'light' : 'dark';
      saveTheme(state.theme);
      applyTheme();
    });

    dom.prevWeek.addEventListener('click', function () {
      state.weekOffset -= 1;
      state.selectedDate = null;
      saveViewState();
      render();
    });

    dom.nextWeek.addEventListener('click', function () {
      state.weekOffset += 1;
      state.selectedDate = null;
      saveViewState();
      render();
    });

    dom.currentWeek.addEventListener('click', function () {
      state.weekOffset = 0;
      state.selectedDate = null;
      saveViewState();
      render();
    });

    for (var i = 0; i < dom.modeButtons.length; i += 1) {
      dom.modeButtons[i].addEventListener('click', function (event) {
        state.mode = event.currentTarget.getAttribute('data-mode');
        saveViewState();
        render();
      });
    }

    dom.taskCancel.addEventListener('click', function () {
      dom.taskDialog.close();
    });

    dom.taskForm.addEventListener('submit', handleSubmit);

    dom.deleteCancel.addEventListener('click', function () {
      dom.deleteDialog.close();
    });

    dom.deleteConfirm.addEventListener('click', confirmRemove);

    dom.taskDialog.addEventListener('close', function () {
      state.editingId = null;
    });

    document.addEventListener('click', function (event) {
      var target = event.target;
      if (!target || typeof target.closest !== 'function') return;
      var trigger = target.closest('[data-action]');
      if (!trigger) return;
      var action = trigger.getAttribute('data-action');
      if (action === 'new-task') {
        event.preventDefault();
        openEditor(null);
        return;
      }
      if (action === 'retry') {
        event.preventDefault();
        refresh(true);
        return;
      }
      if (action === 'select-day') {
        event.preventDefault();
        state.selectedDate = trigger.getAttribute('data-date');
        saveViewState();
        render();
        return;
      }
      if (action === 'edit') {
        event.preventDefault();
        var task = findTask(trigger.getAttribute('data-id'));
        if (task) openEditor(task);
        return;
      }
      if (action === 'remove') {
        event.preventDefault();
        var victim = findTask(trigger.getAttribute('data-id'));
        if (victim) openRemove(victim);
      }
    });

    document.addEventListener('change', function (event) {
      var input = event.target;
      if (!input || input.tagName !== 'INPUT' || input.type !== 'checkbox') return;
      var id = input.getAttribute('data-task-id');
      if (!id) return;
      toggleTask(id, input.checked);
    });

    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') {
        saveViewState();
        return;
      }
      if (loadedOnce) refresh(false);
    });

    window.addEventListener('focus', function () {
      if (loadedOnce) refresh(false);
    });
  }

  /* ---------- boot ---------- */

  function collectDom() {
    dom.weekRange = document.getElementById('week-range');
    dom.themeToggle = document.getElementById('theme-toggle');
    dom.newTaskButton = document.getElementById('new-task-button');
    dom.status = document.getElementById('app-status');
    dom.progressHeading = document.getElementById('progress-heading');
    dom.progressSummary = document.getElementById('progress-summary');
    dom.kpiDone = document.getElementById('kpi-done');
    dom.kpiTotal = document.getElementById('kpi-total');
    dom.kpiRate = document.getElementById('kpi-rate');
    dom.progressTrack = document.getElementById('progress-track');
    dom.progressFill = document.getElementById('progress-fill');
    dom.weekChart = document.getElementById('week-chart');
    dom.prevWeek = document.getElementById('prev-week');
    dom.currentWeek = document.getElementById('current-week');
    dom.nextWeek = document.getElementById('next-week');
    dom.modeButtons = document.querySelectorAll('.segmented__item');
    dom.dayPanel = document.getElementById('day-panel');
    dom.dayStrip = document.getElementById('day-strip');
    dom.dayContent = document.getElementById('day-content');
    dom.weekPanel = document.getElementById('week-panel');
    dom.weekContent = document.getElementById('week-content');
    dom.taskDialog = document.getElementById('task-dialog');
    dom.taskDialogTitle = document.getElementById('task-dialog-title');
    dom.taskForm = document.getElementById('task-form');
    dom.taskTitleInput = document.getElementById('task-title');
    dom.taskTitleError = document.getElementById('task-title-error');
    dom.taskDateInput = document.getElementById('task-date');
    dom.taskDateError = document.getElementById('task-date-error');
    dom.taskNoteInput = document.getElementById('task-note');
    dom.taskCancel = document.getElementById('task-cancel');
    dom.taskSubmit = document.getElementById('task-submit');
    dom.taskFormError = document.getElementById('task-form-error');
    dom.deleteDialog = document.getElementById('delete-dialog');
    dom.deleteTaskTitle = document.getElementById('delete-task-title');
    dom.deleteCancel = document.getElementById('delete-cancel');
    dom.deleteConfirm = document.getElementById('delete-confirm');
    dom.toastRegion = document.getElementById('toast-region');
  }

  function boot() {
    collectDom();

    var saved = readViewState();
    if (saved) {
      if (saved.mode === 'day' || saved.mode === 'week') state.mode = saved.mode;
      if (typeof saved.weekOffset === 'number' && isFinite(saved.weekOffset)) {
        state.weekOffset = saved.weekOffset;
      }
      if (typeof saved.selectedDate === 'string') state.selectedDate = saved.selectedDate;
    }
    var storedTheme = readTheme();
    state.theme = storedTheme === 'light' || storedTheme === 'dark' ? storedTheme : 'auto';

    applyTheme();
    bindEvents();
    render();
    refresh(true);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
