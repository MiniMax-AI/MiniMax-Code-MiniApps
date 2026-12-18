(function () {
  'use strict';

  var TIMER_START = 600;
  var state = null;
  var timer = { left: TIMER_START, running: false, id: null };

  var ERROR_TEXT = {
    not_configured: 'Не задана переменная окружения FOKUS_DNYA_DATA_DIR. Укажите папку с файлами ФОКУС.md и ЖУРНАЛ.md и перезапустите MiniMax Code.',
    files_unavailable: 'Не удалось прочитать ФОКУС.md и ЖУРНАЛ.md в папке из FOKUS_DNYA_DATA_DIR.',
    invalid: 'Проверьте введённые данные: дело не может быть пустым.',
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

  function run(path, body) {
    return api(path, body).then(apply).catch(function (error) {
      showAlert(ERROR_TEXT[error.message] || ERROR_TEXT.internal);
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

  function renderToday() {
    var focus = state.focus;
    var hasTask = Boolean(focus.task);
    byId('today-date').textContent = formatDate(state.today);
    byId('today-empty').hidden = hasTask;
    byId('today-fields').hidden = !hasTask;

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
      dl.appendChild(h('dd', { text: pair[1] }));
    });

    ['mark-done', 'mark-zero', 'mark-miss'].forEach(function (id) {
      byId(id).disabled = !hasTask;
    });

    var result = state.stats.todayResult;
    var status = byId('today-status');
    var cls = resultClass(result);
    status.className = 'status' + (cls ? ' status--' + cls : '');
    status.textContent = result ? 'Сегодня отмечено: ' + result : 'Сегодня ещё не отмечено.';
  }

  function renderStats() {
    byId('kpi-streak').textContent = String(state.stats.streak);
    byId('kpi-done').textContent = String(state.stats.done);
    byId('kpi-zero').textContent = String(state.stats.zero);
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
      var remove = h('button', {
        type: 'button',
        class: 'btn btn-secondary',
        text: 'Удалить',
        'aria-label': 'Удалить запись: ' + text
      });
      remove.addEventListener('click', function () {
        run('/api/inbox/remove', { index: index });
      });
      list.appendChild(h('li', null, [h('span', { text: text }), remove]));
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
      body.appendChild(
        h('tr', null, [
          h('td', { text: row.date }),
          h('td', { text: row.task || '—' }),
          resultCell,
          h('td', { text: row.note || '' })
        ])
      );
    });
  }

  function render() {
    byId('loading').hidden = true;
    renderToday();
    renderStats();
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

  function openEditor() {
    var focus = state ? state.focus : { task: '', why: '', step: '', min: '' };
    byId('edit-task').value = focus.task;
    byId('edit-why').value = focus.why;
    byId('edit-step').value = focus.step;
    byId('edit-min').value = focus.min;
    byId('edit-form').hidden = false;
    byId('edit-task').focus();
  }

  function mark(result) {
    var note = byId('mark-note').value;
    run('/api/journal', { result: result, note: note }).then(function () {
      byId('mark-note').value = '';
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

    byId('timer-toggle').addEventListener('click', toggleTimer);
    byId('timer-reset').addEventListener('click', function () {
      stopTimer();
      timer.left = TIMER_START;
      renderTimer();
    });

    byId('edit-toggle').addEventListener('click', openEditor);
    byId('empty-edit').addEventListener('click', openEditor);
    byId('edit-cancel').addEventListener('click', function () {
      byId('edit-form').hidden = true;
    });
    byId('edit-form').addEventListener('submit', function (event) {
      event.preventDefault();
      run('/api/focus', {
        task: byId('edit-task').value,
        why: byId('edit-why').value,
        step: byId('edit-step').value,
        min: byId('edit-min').value
      }).then(function () {
        byId('edit-form').hidden = true;
      });
    });

    byId('inbox-form').addEventListener('submit', function (event) {
      event.preventDefault();
      var input = byId('inbox-input');
      if (!input.value.trim()) return;
      run('/api/inbox', { text: input.value }).then(function () {
        input.value = '';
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
