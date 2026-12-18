(function () {
  'use strict';

  var TIMER_START = 600;
  var state = null;
  var timer = { left: TIMER_START, running: false, id: null };
  var promoteIndex = null;
  var syncedDate = '';

  var ERROR_TEXT = {
    files_unavailable: 'Не удалось прочитать ФОКУС.md и ЖУРНАЛ.md в папке системы.',
    not_configured: 'Не задана папка с файлами системы (FOKUS_DNYA_DATA_DIR).',
    invalid: 'Проверьте введённые данные: дело не может быть пустым, дата — не в будущем.',
    internal: 'Не удалось сохранить. Попробуйте ещё раз.',
    unauthorized: 'Приложение перезапустилось. Нажмите «Обновить».',
    network: 'Нет связи с приложением. Нажмите «Обновить».'
  };

  function byId(id) {
    return document.getElementById(id);
  }

  function h(tag, props, kids) {
    var node = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (key) {
        if (key === 'class') node.className = props[key];
        else if (key === 'text') node.textContent = props[key];
        else node.setAttribute(key, props[key]);
      });
    }
    (kids || []).forEach(function (kid) {
      node.appendChild(kid);
    });
    return node;
  }

  function formatDate(iso) {
    var date = new Date(iso + 'T00:00:00');
    if (isNaN(date.getTime())) return iso;
    return date.toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' });
  }

  function shortDate(iso) {
    var date = new Date(iso + 'T00:00:00');
    if (isNaN(date.getTime())) return iso;
    return date.toLocaleDateString('ru-RU', { weekday: 'short', day: 'numeric' });
  }

  function showAlert(text) {
    var el = byId('alert');
    el.textContent = text || '';
    el.hidden = !text;
  }

  function api(path, body) {
    var options = body
      ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      : undefined;
    return fetch(path, options).then(
      function (res) {
        if (res.status === 401) throw new Error('unauthorized');
        return res.json().catch(function () {
          return {};
        }).then(function (data) {
          if (!res.ok) throw new Error(data.error || 'internal');
          return data;
        });
      },
      function () {
        throw new Error('network');
      }
    );
  }

  function apply(next) {
    state = next;
    showAlert('');
    render();
  }

  // Возвращает true, когда запрос удался, чтобы вызывающий код очищал поля только после успеха.
  function run(path, body) {
    return api(path, body).then(function (data) {
      apply(data);
      return true;
    }).catch(function (error) {
      showAlert(ERROR_TEXT[error.message] || ERROR_TEXT.internal);
      return false;
    });
  }

  function load() {
    return api('/api/state').then(apply).catch(function (error) {
      byId('loading').hidden = true;
      showAlert(ERROR_TEXT[error.message] || ERROR_TEXT.internal);
    });
  }

  function resultClass(result) {
    if (result === 'сделано') return 'done';
    if (result === 'нулевой день') return 'zero';
    if (result === 'нет') return 'miss';
    return '';
  }

  function rowFor(date) {
    var rows = state.journal.filter(function (row) {
      return row.date === date;
    });
    return rows.length ? rows[0] : null;
  }

  function markDate() {
    return byId('mark-date').value || state.today;
  }

  function syncMarkForm() {
    var date = markDate();
    var row = rowFor(date);
    var canMark = Boolean(state.focus.task) || Boolean(row);
    ['mark-done', 'mark-zero', 'mark-miss'].forEach(function (id) {
      byId(id).disabled = !canMark;
    });

    var status = byId('today-status');
    var cls = resultClass(row ? row.result : '');
    status.className = 'status' + (cls ? ' status--' + cls : '');
    if (row && row.result) status.textContent = 'За ' + formatDate(date) + ' отмечено: ' + row.result;
    else if (row) status.textContent = 'За ' + formatDate(date) + ' запись есть, итог не отмечен.';
    else if (date === state.today) status.textContent = 'Сегодня ещё не отмечено.';
    else status.textContent = 'За ' + formatDate(date) + ' записи нет — дело подставится текущее.';
  }

  function selectDate(date, scroll) {
    var input = byId('mark-date');
    input.value = date;
    var row = rowFor(date);
    byId('mark-note').value = row ? row.note : '';
    syncedDate = date;
    syncMarkForm();
    if (scroll) {
      input.scrollIntoView({ block: 'center' });
      byId('mark-note').focus();
    }
  }

  function renderToday() {
    var focus = state.focus;
    var hasTask = Boolean(focus.task);
    byId('today-date').textContent = formatDate(state.today);
    byId('today-empty').hidden = hasTask;
    byId('today-fields').hidden = !hasTask;
    byId('shift-toggle').checked = Boolean(state.shift);
    byId('shift-note').hidden = !state.shift;
    byId('mark-done').textContent = state.shift ? 'Минимум сделан' : 'Сделано';

    var dl = byId('today-fields');
    dl.textContent = '';
    [
      ['Дело', focus.task],
      ['Зачем', focus.why],
      ['Первый шаг', focus.step],
      ['Минимальная версия', focus.min]
    ].forEach(function (pair) {
      if (!pair[1]) return;
      dl.appendChild(h('dt', { text: pair[0] }));
      var isMin = pair[0] === 'Минимальная версия' && state.shift;
      dl.appendChild(h('dd', isMin ? { class: 'is-min', text: pair[1] } : { text: pair[1] }));
    });

    var dateInput = byId('mark-date');
    dateInput.max = state.today;
    if (!dateInput.value || dateInput.value > state.today) dateInput.value = state.today;
    if (syncedDate !== dateInput.value) {
      var row = rowFor(dateInput.value);
      byId('mark-note').value = row ? row.note : '';
      syncedDate = dateInput.value;
    }
    syncMarkForm();
  }

  function renderStats() {
    byId('kpi-streak').textContent = String(state.stats.streak);
    byId('kpi-done').textContent = String(state.stats.done);
    byId('kpi-zero').textContent = String(state.stats.zero);
  }

  function renderWeek() {
    var week = state.week;
    byId('week-summary').textContent =
      'Сделано ' + week.done + ' · нулевых ' + week.zero + ' · пропусков ' + week.missed + ' · без записи ' + week.unmarked;

    var list = byId('week-days');
    list.textContent = '';
    week.days.forEach(function (day) {
      var cls = resultClass(day.result);
      var button = h('button', {
        type: 'button',
        class: 'day' + (cls ? ' day--' + cls : ''),
        'aria-label': 'Отметить ' + formatDate(day.date) + ': ' + (day.result || 'нет записи')
      }, [
        h('span', { class: 'day__date', text: shortDate(day.date) }),
        h('span', { class: 'day__result', text: day.result || 'нет записи' })
      ]);
      button.addEventListener('click', function () {
        selectDate(day.date, true);
      });
      list.appendChild(h('li', null, [button]));
    });
  }

  function renderRules() {
    var block = byId('rules');
    var body = byId('rules-body');
    body.textContent = '';
    block.hidden = !state.rules.length;
    state.rules.forEach(function (group) {
      body.appendChild(h('h3', { text: group.title }));
      var list = h(group.title.toLowerCase().indexOf('правила') === 0 ? 'ol' : 'ul');
      group.items.forEach(function (item) {
        list.appendChild(h('li', { text: item }));
      });
      body.appendChild(list);
    });
  }

  function renderPriorities() {
    var list = byId('priorities');
    list.textContent = '';
    state.priorities.forEach(function (item) {
      var text = h('div', null, [h('p', { class: 'list__name', text: item.name })]);
      if (item.description) {
        text.appendChild(h('p', { class: 'list__desc', text: item.description }));
      }
      var action = item.current
        ? h('span', { class: 'list__current', text: 'В фокусе' })
        : h('button', { type: 'button', class: 'btn btn-secondary', text: 'Сделать фокусом' });
      if (!item.current) {
        action.addEventListener('click', function () {
          run('/api/priority', { index: item.index });
        });
      }
      list.appendChild(h('li', null, [text, action]));
    });
  }

  function renderInbox() {
    var list = byId('inbox-list');
    list.textContent = '';
    byId('inbox-empty').hidden = state.inbox.length > 0;
    state.inbox.forEach(function (text, index) {
      var promote = h('button', {
        type: 'button',
        class: 'btn btn-secondary',
        text: 'В фокус',
        'aria-label': 'Взять в фокус: ' + text
      });
      promote.addEventListener('click', function () {
        promoteIndex = index;
        openEditor(text);
      });

      var remove = h('button', {
        type: 'button',
        class: 'btn btn-secondary',
        text: 'Удалить',
        'aria-label': 'Удалить запись: ' + text
      });
      remove.addEventListener('click', function () {
        run('/api/inbox/remove', { index: index });
      });

      var actions = h('div', { class: 'list__actions' }, [promote, remove]);
      list.appendChild(h('li', null, [h('span', { text: text }), actions]));
    });
  }

  function renderJournal() {
    var body = byId('journal-body');
    body.textContent = '';
    byId('journal-empty').hidden = state.journal.length > 0;
    state.journal.slice().reverse().forEach(function (row) {
      var cls = resultClass(row.result);
      var resultCell = h('td', null, [
        h('span', { class: 'pill' + (cls ? ' pill--' + cls : ''), text: row.result || '—' })
      ]);
      var edit = h('button', {
        type: 'button',
        class: 'btn btn-secondary',
        text: 'Править',
        'aria-label': 'Править запись за ' + row.date
      });
      edit.addEventListener('click', function () {
        selectDate(row.date, true);
      });
      body.appendChild(
        h('tr', null, [
          h('td', { text: row.date }),
          h('td', { text: row.task || '—' }),
          resultCell,
          h('td', { text: row.note || '' }),
          h('td', null, [edit])
        ])
      );
    });
  }

  function render() {
    byId('loading').hidden = true;
    renderToday();
    renderStats();
    renderWeek();
    renderRules();
    renderPriorities();
    renderInbox();
    renderJournal();
  }

  function renderTimer() {
    var minutes = Math.floor(timer.left / 60);
    var seconds = timer.left % 60;
    byId('timer-value').textContent =
      (minutes < 10 ? '0' : '') + minutes + ':' + (seconds < 10 ? '0' : '') + seconds;
    byId('timer-toggle').textContent = timer.running ? 'Пауза' : 'Старт';
  }

  function stopTimer() {
    if (timer.id) clearInterval(timer.id);
    timer.id = null;
    timer.running = false;
    renderTimer();
  }

  function toggleTimer() {
    if (timer.running) {
      stopTimer();
      return;
    }
    if (timer.left === 0) timer.left = TIMER_START;
    timer.running = true;
    renderTimer();
    timer.id = setInterval(function () {
      timer.left -= 1;
      if (timer.left <= 0) {
        timer.left = 0;
        stopTimer();
        byId('today-status').textContent = '10 минут вышли. Сделайте паузу и отметьте итог.';
      } else {
        renderTimer();
      }
    }, 1000);
  }

  // Без аргумента открывает редактор текущего дела, с текстом — берёт запись из свалки в фокус.
  function openEditor(prefill) {
    var focus = state ? state.focus : { task: '', why: '', step: '', min: '' };
    var promote = prefill !== undefined;
    if (!promote) promoteIndex = null;
    byId('edit-task').value = promote ? prefill : focus.task;
    byId('edit-why').value = promote ? '' : focus.why;
    byId('edit-step').value = promote ? '' : focus.step;
    byId('edit-min').value = promote ? '' : focus.min;
    byId('edit-form').hidden = false;
    byId('edit-task').focus();
  }

  function mark(result) {
    var date = markDate();
    var note = byId('mark-note').value;
    if (state.shift && date === state.today && !note.trim()) note = 'смена';
    run('/api/journal', { result: result, note: note, date: date }).then(function (ok) {
      if (ok) byId('mark-note').value = '';
    });
  }

  function initTheme() {
    var saved = null;
    try {
      saved = localStorage.getItem('fokus-theme');
    } catch (error) {
      saved = null;
    }
    if (saved === 'dark' || saved === 'light') {
      document.documentElement.setAttribute('data-theme', saved);
    }
    byId('theme-toggle').addEventListener('click', function () {
      var current = document.documentElement.getAttribute('data-theme');
      var isDark = current
        ? current === 'dark'
        : window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
      var next = isDark ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      try {
        localStorage.setItem('fokus-theme', next);
      } catch (error) {
        /* тема останется только до перезагрузки */
      }
    });
  }

  function init() {
    initTheme();
    renderTimer();

    byId('reload').addEventListener('click', load);
    byId('theme-toggle').setAttribute('aria-label', 'Переключить тему');

    byId('mark-done').addEventListener('click', function () {
      mark('сделано');
    });
    byId('mark-zero').addEventListener('click', function () {
      mark('нулевой день');
    });
    byId('mark-miss').addEventListener('click', function () {
      mark('нет');
    });

    byId('mark-date').addEventListener('change', function () {
      var date = markDate();
      var row = rowFor(date);
      byId('mark-note').value = row ? row.note : '';
      syncedDate = date;
      syncMarkForm();
    });

    byId('shift-toggle').addEventListener('change', function (event) {
      run('/api/shift', { on: event.target.checked }).then(function (ok) {
        if (!ok && state) render();
      });
    });

    byId('timer-toggle').addEventListener('click', toggleTimer);
    byId('timer-reset').addEventListener('click', function () {
      stopTimer();
      timer.left = TIMER_START;
      renderTimer();
    });

    byId('edit-toggle').addEventListener('click', function () {
      openEditor();
    });
    byId('empty-edit').addEventListener('click', function () {
      openEditor();
    });
    byId('edit-cancel').addEventListener('click', function () {
      promoteIndex = null;
      byId('edit-form').hidden = true;
    });
    byId('edit-form').addEventListener('submit', function (event) {
      event.preventDefault();
      run('/api/focus', {
        task: byId('edit-task').value,
        why: byId('edit-why').value,
        step: byId('edit-step').value,
        min: byId('edit-min').value
      }).then(function (ok) {
        if (!ok) return;
        byId('edit-form').hidden = true;
        if (promoteIndex !== null) {
          var index = promoteIndex;
          promoteIndex = null;
          run('/api/inbox/remove', { index: index });
        }
      });
    });

    byId('inbox-form').addEventListener('submit', function (event) {
      event.preventDefault();
      var input = byId('inbox-input');
      if (!input.value.trim()) return;
      run('/api/inbox', { text: input.value }).then(function (ok) {
        if (ok) input.value = '';
      });
    });

    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && state) load();
    });

    load();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
