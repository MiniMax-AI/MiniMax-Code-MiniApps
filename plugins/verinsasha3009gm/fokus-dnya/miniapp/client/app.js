(function () {
  'use strict';

  var TIMER_START = 600;
  var state = null;
  var timer = { left: TIMER_START, running: false, id: null };
  var promoteIndex = null;
  var syncedDate = '';
  var editorMode = 'today';
  var activeTab = 'today';
  var cards = { data: null, deck: '', revealed: false, busy: false };
  var food = { data: null, date: '' };
  var workout = {
    data: null,
    date: '',
    rounds: 1,
    warmup: true,
    steps: [],
    index: 0,
    left: 0,
    running: false,
    started: false,
    finished: false,
    id: null
  };
  var beepContext = null;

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

  // Разметка карточек приходит из чужих файлов, поэтому она не вставляется как HTML.
  // Текст разбирается в отключённом документе, и из него заново собираются только разрешённые теги,
  // обычный текст и оформление из списка. Скрипты, обработчики событий и любые атрибуты отбрасываются.
  var SAFE_TAGS = {
    b: 1, strong: 1, i: 1, em: 1, u: 1, s: 1, br: 1, span: 1, div: 1, p: 1, ruby: 1, rt: 1, rp: 1,
    ul: 1, ol: 1, li: 1, code: 1, pre: 1, sup: 1, sub: 1, hr: 1, blockquote: 1,
    table: 1, thead: 1, tbody: 1, tr: 1, td: 1, th: 1, h1: 1, h2: 1, h3: 1, h4: 1
  };
  var BLOCKED_TAGS = {
    script: 1, style: 1, iframe: 1, object: 1, embed: 1, svg: 1, math: 1, form: 1, input: 1, button: 1
  };
  var SAFE_STYLES = {
    color: /^#[0-9a-f]{3,8}$|^rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)$|^(?:black|white|red|green|blue|yellow|orange|purple|pink|brown|gray|grey|cyan|magenta|navy|teal|olive|maroon|silver|gold|lime|aqua|fuchsia|indigo|violet|salmon|tomato|crimson|darkred|darkblue|darkgreen|darkgray|darkgrey|lightgray|lightgrey|dimgray|dimgrey|beige|tan|khaki|plum|orchid|turquoise|steelblue|skyblue|royalblue|forestgreen|seagreen|slategray|slategrey|whitesmoke|ivory|azure|lavender|coral|chocolate|peru|sienna|firebrick|hotpink|deeppink|mediumblue|midnightblue)$/i,
    'font-weight': /^(normal|bold|[1-9]00)$/i,
    'text-decoration': /^(none|underline|line-through)$/i,
    'border-bottom': /^\d{1,2}px\s(solid|dashed|dotted)\s#[0-9a-f]{3,8}$/i
  };

  function applySafeStyle(node, cssText) {
    String(cssText || '').split(';').forEach(function (part) {
      var cut = part.indexOf(':');
      if (cut === -1) return;
      var name = part.slice(0, cut).trim().toLowerCase();
      var value = part.slice(cut + 1).trim();
      var pattern = SAFE_STYLES[name];
      if (!pattern || !pattern.test(value)) return;
      node.style.setProperty(name, value);
    });
  }

  function appendSafeNodes(target, source) {
    for (var i = 0; i < source.childNodes.length; i += 1) {
      var node = source.childNodes[i];
      if (node.nodeType === 3) {
        target.appendChild(document.createTextNode(node.nodeValue));
        continue;
      }
      if (node.nodeType !== 1) continue;
      var name = node.tagName.toLowerCase();
      if (BLOCKED_TAGS[name]) continue;
      if (!SAFE_TAGS[name]) {
        appendSafeNodes(target, node);
        continue;
      }
      var clean = document.createElement(name);
      if (name === 'span') applySafeStyle(clean, node.getAttribute('style'));
      appendSafeNodes(clean, node);
      target.appendChild(clean);
    }
  }

  function renderSafeHtml(id, html) {
    var host = byId(id);
    host.textContent = '';
    var parsed = new DOMParser().parseFromString('<body>' + String(html || '') + '</body>', 'text/html');
    appendSafeNodes(host, parsed.body);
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
          if (!res.ok) {
            var failure = new Error(data.error || 'internal');
            failure.detail = data.message || '';
            throw failure;
          }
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
    var canMark = Boolean(state.focus.task) || Boolean(state.plan) || Boolean(row);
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

  function renderFields(dl, source, emphasizeMin) {
    dl.textContent = '';
    [
      ['Дело', source.task],
      ['Зачем', source.why],
      ['Первый шаг', source.step],
      ['Минимальная версия', source.min]
    ].forEach(function (pair) {
      if (!pair[1]) return;
      dl.appendChild(h('dt', { text: pair[0] }));
      var isMin = pair[0] === 'Минимальная версия' && emphasizeMin;
      dl.appendChild(h('dd', isMin ? { class: 'is-min', text: pair[1] } : { text: pair[1] }));
    });
  }

  function renderSlots(dl, plan) {
    dl.textContent = '';
    var filled = [
      ['Утро', plan.morning],
      ['День', plan.day],
      ['Вечер', plan.evening]
    ].filter(function (pair) {
      return Boolean(pair[1]);
    });
    dl.hidden = filled.length === 0;
    filled.forEach(function (pair) {
      dl.appendChild(h('dt', { text: pair[0] }));
      dl.appendChild(h('dd', { text: pair[1] }));
    });
  }

  function renderToday() {
    var source = state.plan || state.focus;
    var hasTask = Boolean(source.task);
    byId('today-date').textContent = formatDate(state.today);
    byId('today-empty').hidden = hasTask;
    byId('today-fields').hidden = !hasTask;
    byId('today-plan-note').hidden = Boolean(state.plan) || !hasTask;
    byId('shift-toggle').checked = Boolean(state.shift);
    byId('shift-note').hidden = !state.shift;
    byId('mark-done').textContent = state.shift ? 'Минимум сделан' : 'Сделано';

    renderFields(byId('today-fields'), source, state.shift);
    if (state.plan && !state.shift) renderSlots(byId('today-slots'), state.plan);
    else byId('today-slots').hidden = true;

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

  function renderTomorrow() {
    var plan = state.tomorrow;
    byId('tomorrow-date').textContent = formatDate(state.tomorrowDate);
    byId('tomorrow-edit').textContent = plan ? 'Изменить план' : 'Составить план';
    byId('tomorrow-empty').hidden = Boolean(plan);
    byId('tomorrow-fields').hidden = !plan;
    if (plan) {
      renderFields(byId('tomorrow-fields'), plan, false);
      renderSlots(byId('tomorrow-slots'), plan);
    } else {
      byId('tomorrow-slots').hidden = true;
    }
    byId('week-seed').textContent = state.focus.task
      ? 'Основа — дело недели: ' + state.focus.task
      : 'Дело недели не задано.';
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
        openEditor('tomorrow', text);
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
    renderTomorrow();
    renderStats();
    renderWeek();
    renderRules();
    renderPriorities();
    renderInbox();
    renderJournal();
  }

  // Карточки для повторения живут во вкладке «Карточки»: по одной карточке за раз.
  function setTab(name) {
    activeTab = name;
    ['today', 'cards', 'food', 'workout'].forEach(function (key) {
      var isActive = key === name;
      byId('panel-' + key).hidden = !isActive;
      byId('tab-' + key).setAttribute('aria-selected', String(isActive));
    });
    if (name === 'cards' && !cards.data) loadCards();
    if (name === 'food' && !food.data) loadFood();
    if (name === 'workout' && !workout.data) loadWorkout();
  }

  function cardsError(error) {
    showAlert(error.detail || ERROR_TEXT[error.message] || ERROR_TEXT.internal);
  }

  function loadCards() {
    return api('/api/cards?deck=' + encodeURIComponent(cards.deck)).then(function (data) {
      cards.data = data;
      cards.revealed = false;
      byId('cards-status').textContent = '';
      showAlert('');
      renderCards();
    }).catch(function (error) {
      byId('cards-summary').textContent = 'Не удалось загрузить карточки.';
      cardsError(error);
    });
  }

  function emptyCardsText(data) {
    if (!data.decks.length) return 'Карточек пока нет. Добавьте свою карточку или импортируйте колоду.';
    if (!data.counts.total) return 'В этой колоде нет карточек.';
    if (data.counts.fresh) {
      return 'На сегодня всё: повторений нет, новые карточки на сегодня закончились (осталось ' + data.counts.fresh + ').';
    }
    return 'На сегодня всё: карточек к повторению нет.';
  }

  function renderCards() {
    var data = cards.data;
    if (!data) return;
    var select = byId('cards-deck');
    var options = byId('cards-deck-list');
    select.textContent = '';
    options.textContent = '';
    select.appendChild(h('option', { value: '', text: 'Все колоды' }));
    data.decks.forEach(function (deck) {
      select.appendChild(h('option', {
        value: deck.name,
        text: deck.name + ' — повторить ' + deck.due + ', новых ' + deck.fresh
      }));
      options.appendChild(h('option', { value: deck.name }));
    });
    select.value = data.deck;

    var counts = data.counts;
    byId('cards-summary').textContent =
      'К повторению ' + counts.due + ' · новых сегодня ' + counts.newToday +
      ' (лимит ' + data.newPerDay + ') · всего ' + counts.total;
    byId('cards-new-per-day').value = String(data.newPerDay);

    var card = data.card;
    byId('flash').hidden = !card;
    byId('cards-empty').hidden = Boolean(card);
    if (!card) {
      byId('cards-empty').textContent = emptyCardsText(data);
      return;
    }
    byId('flash-deck').textContent = card.deck + (card.isNew ? ' · новая карточка' : '');
    renderSafeHtml('flash-front', card.front);
    renderSafeHtml('flash-back', card.back);
    byId('flash-back').hidden = !cards.revealed;
    byId('flash-actions').hidden = !cards.revealed;
    byId('flash-reveal').hidden = cards.revealed;
  }

  function revealCard() {
    if (!cards.data || !cards.data.card || cards.revealed) return;
    cards.revealed = true;
    renderCards();
    byId('flash-back').focus();
  }

  function rateCard(rating) {
    var card = cards.data && cards.data.card;
    if (!card || !cards.revealed || cards.busy) return;
    cards.busy = true;
    api('/api/cards/rate', { id: card.id, rating: rating, deck: cards.deck }).then(function (data) {
      cards.data = data;
      cards.revealed = false;
      cards.busy = false;
      byId('cards-status').textContent = '';
      showAlert('');
      renderCards();
    }).catch(function (error) {
      cards.busy = false;
      cardsError(error);
    });
  }

  // Калории живут во вкладке «Калории»: выбранный день, сумма, список записей и полоса за неделю.
  function foodError(error) {
    showAlert(error.detail || ERROR_TEXT[error.message] || ERROR_TEXT.internal);
  }

  function loadFood() {
    var query = food.date ? '?date=' + encodeURIComponent(food.date) : '';
    return api('/api/food' + query).then(function (data) {
      food.data = data;
      food.date = data.date;
      showAlert('');
      renderFood();
    }).catch(function (error) {
      byId('food-date-label').textContent = 'Не удалось загрузить записи.';
      foodError(error);
    });
  }

  function selectFoodDate(date) {
    food.date = date || '';
    loadFood();
  }

  function normNote(data) {
    if (!data.norm) return 'Норма не задана — только сумма за день.';
    if (data.left >= 0) return 'Из ' + data.norm + ' ккал осталось ' + data.left + '.';
    return 'Из ' + data.norm + ' ккал перебор на ' + Math.abs(data.left) + '.';
  }

  function renderFood() {
    var data = food.data;
    if (!data) return;
    var dateInput = byId('food-date');
    dateInput.max = data.today;
    dateInput.value = data.date;
    byId('food-date-label').textContent = formatDate(data.date) + (data.date === data.today ? ' · сегодня' : '');
    byId('food-total').textContent = String(data.total);
    byId('food-norm-note').textContent = normNote(data);
    byId('food-norm').value = String(data.norm);

    var week = byId('food-week');
    week.textContent = '';
    data.week.forEach(function (day) {
      var cls = 'day';
      if (day.date === data.date) cls += ' day--current';
      if (day.isFuture) cls += ' day--future';
      var button = h('button', {
        type: 'button',
        class: cls,
        'aria-label': formatDate(day.date) + ': ' + day.total + ' ккал'
      }, [
        h('span', { class: 'day__date', text: shortDate(day.date) }),
        h('span', { class: 'day__result', text: day.total ? day.total + ' ккал' : '—' })
      ]);
      button.addEventListener('click', function () {
        selectFoodDate(day.date);
      });
      week.appendChild(h('li', null, [button]));
    });

    var list = byId('food-list');
    list.textContent = '';
    byId('food-empty').hidden = data.items.length > 0;
    data.items.forEach(function (item) {
      var details = [];
      if (item.meal) details.push(item.meal);
      details.push((item.source === 'photo' ? '≈ ' : '') + item.kcal + ' ккал');
      var remove = h('button', {
        type: 'button',
        class: 'btn btn-secondary',
        text: 'Удалить',
        'aria-label': 'Удалить запись: ' + item.name
      });
      remove.addEventListener('click', function () {
        removeFood(item.id);
      });
      list.appendChild(h('li', null, [
        h('div', null, [
          h('p', { class: 'list__name', text: item.name }),
          h('p', { class: 'list__desc', text: details.join(' · ') })
        ]),
        h('div', { class: 'list__actions' }, [remove])
      ]));
    });
  }

  function removeFood(id) {
    api('/api/food/remove', { date: food.date, id: id }).then(function (data) {
      food.data = data;
      food.date = data.date;
      showAlert('');
      renderFood();
    }).catch(foodError);
  }

  // Тренировки живут во вкладке «Тренировки»: схема на день, таймер по шагам и журнал по дням.
  function workoutError(error) {
    showAlert(error.detail || ERROR_TEXT[error.message] || ERROR_TEXT.internal);
  }

  function loadWorkout() {
    var query = workout.date ? '?date=' + encodeURIComponent(workout.date) : '';
    return api('/api/workout' + query).then(function (data) {
      workout.data = data;
      workout.date = data.date;
      showAlert('');
      renderWorkout();
    }).catch(function (error) {
      byId('workout-date-label').textContent = 'Не удалось загрузить журнал.';
      workoutError(error);
    });
  }

  function selectWorkoutDate(date) {
    workout.date = date || '';
    loadWorkout();
  }

  function plural(count, one, few, many) {
    var mod100 = count % 100;
    var mod10 = count % 10;
    if (mod100 > 10 && mod100 < 20) return many;
    if (mod10 > 1 && mod10 < 5) return few;
    if (mod10 === 1) return one;
    return many;
  }

  function minutesOf(seconds) {
    return Math.round(seconds / 60);
  }

  function clock(seconds) {
    var minutes = Math.floor(seconds / 60);
    var rest = seconds % 60;
    return (minutes < 10 ? '0' : '') + minutes + ':' + (rest < 10 ? '0' : '') + rest;
  }

  function durationLabel(seconds) {
    return seconds >= 60 ? minutesOf(seconds) + ' мин' : seconds + ' с';
  }

  // Шаги идут подряд: разминка, затем круги по 12 упражнений с отдыхом между ними.
  function buildWorkoutSteps() {
    var program = workout.data && workout.data.program;
    if (!program) return [];
    var steps = [];
    if (workout.warmup) {
      program.warmup.forEach(function (item, index) {
        steps.push({
          kind: 'warmup',
          seconds: item.seconds,
          name: item.name,
          note: item.note,
          label: 'Разминка, движение ' + (index + 1) + ' из ' + program.warmup.length,
          itemId: ''
        });
      });
    }
    for (var round = 1; round <= workout.rounds; round += 1) {
      program.circuit.forEach(function (item, index) {
        steps.push({
          kind: 'work',
          seconds: program.workSeconds,
          name: item.name,
          note: item.note,
          label: 'Круг ' + round + ', упражнение ' + (index + 1) + ' из ' + program.circuit.length,
          itemId: item.id
        });
        if (index < program.circuit.length - 1) {
          steps.push({
            kind: 'rest',
            seconds: program.restSeconds,
            name: 'Отдых',
            note: 'Дальше: ' + program.circuit[index + 1].name,
            label: 'Круг ' + round + ', отдых',
            itemId: ''
          });
        }
      });
      if (round < workout.rounds) {
        steps.push({
          kind: 'rest',
          seconds: program.roundRestSeconds,
          name: 'Отдых между кругами',
          note: 'Восстановите дыхание, попейте воды.',
          label: 'Круг ' + round + ' закончен',
          itemId: ''
        });
      }
    }
    return steps;
  }

  function resetWorkoutTimer() {
    if (workout.id) clearInterval(workout.id);
    workout.id = null;
    workout.running = false;
    workout.started = false;
    workout.finished = false;
    workout.steps = buildWorkoutSteps();
    workout.index = 0;
    workout.left = workout.steps.length ? workout.steps[0].seconds : 0;
    byId('workout-status').textContent = '';
    renderWorkoutTimer();
  }

  function beep() {
    try {
      var Audio = window.AudioContext || window.webkitAudioContext;
      if (!Audio) return;
      if (!beepContext) beepContext = new Audio();
      var oscillator = beepContext.createOscillator();
      var gain = beepContext.createGain();
      oscillator.frequency.value = 880;
      gain.gain.value = 0.05;
      oscillator.connect(gain);
      gain.connect(beepContext.destination);
      oscillator.start();
      oscillator.stop(beepContext.currentTime + 0.15);
    } catch (error) {
      /* без звука таймер всё равно работает */
    }
  }

  function renderWorkoutTimer() {
    var step = workout.steps[workout.index];
    byId('workout-toggle').textContent = workout.running ? 'Пауза' : 'Старт';
    if (workout.finished || !step) {
      byId('workout-phase').textContent = 'Тренировка закончена';
      byId('workout-step-name').textContent = 'Отметьте тренировку или сбросьте таймер';
      byId('workout-step-note').textContent = '';
      byId('workout-time').textContent = '00:00';
      byId('workout-progress').textContent = '';
    } else {
      byId('workout-phase').textContent = step.kind === 'work' ? 'Работа' : step.kind === 'warmup' ? 'Разминка' : 'Отдых';
      byId('workout-step-name').textContent = step.name;
      byId('workout-step-note').textContent = step.note;
      byId('workout-time').textContent = clock(workout.left);
      byId('workout-progress').textContent = step.label + ' · шаг ' + (workout.index + 1) + ' из ' + workout.steps.length;
    }
    byId('workout-next').disabled = workout.finished || !step;
    var current = step && step.kind === 'work' && !workout.finished ? step.itemId : '';
    Array.prototype.forEach.call(document.querySelectorAll('#workout-circuit [data-id]'), function (item) {
      item.className = current && item.getAttribute('data-id') === current ? 'is-current' : '';
    });
  }

  function advanceWorkout() {
    if (workout.finished || !workout.steps.length) return;
    workout.index += 1;
    if (workout.index >= workout.steps.length) {
      workout.index = workout.steps.length - 1;
      workout.finished = true;
      workout.left = 0;
      if (workout.id) clearInterval(workout.id);
      workout.id = null;
      workout.running = false;
      byId('workout-status').textContent = 'Тренировка закончена. Нажмите «Отметить тренировку».';
    } else {
      workout.left = workout.steps[workout.index].seconds;
    }
    beep();
    renderWorkoutTimer();
  }

  function toggleWorkout() {
    if (workout.running) {
      if (workout.id) clearInterval(workout.id);
      workout.id = null;
      workout.running = false;
      renderWorkoutTimer();
      return;
    }
    if (workout.finished || !workout.steps.length) resetWorkoutTimer();
    if (!workout.steps.length) return;
    workout.running = true;
    workout.started = true;
    byId('workout-status').textContent = '';
    renderWorkoutTimer();
    workout.id = setInterval(function () {
      workout.left -= 1;
      if (workout.left <= 0) advanceWorkout();
      else renderWorkoutTimer();
    }, 1000);
  }

  function renderWorkout() {
    var data = workout.data;
    if (!data) return;
    var dateInput = byId('workout-date');
    dateInput.max = data.today;
    dateInput.value = data.date;
    byId('workout-date-label').textContent = formatDate(data.date) + (data.date === data.today ? ' · сегодня' : '');

    var entry = byId('workout-entry');
    if (data.entry) {
      entry.className = 'status status--done';
      entry.textContent = 'За ' + formatDate(data.date) + ' отмечено: ' + data.entry.rounds + ' ' +
        plural(data.entry.rounds, 'круг', 'круга', 'кругов') + ', ' + data.entry.minutes + ' мин' +
        (data.entry.warmup ? ', с разминкой' : '') + '.';
    } else {
      entry.className = 'status';
      entry.textContent = data.date === data.today
        ? 'Сегодня тренировки ещё не было.'
        : 'За ' + formatDate(data.date) + ' записи нет.';
    }
    byId('workout-remove').disabled = !data.entry;

    var week = byId('workout-week');
    week.textContent = '';
    data.week.forEach(function (day) {
      var cls = 'day';
      if (day.date === data.date) cls += ' day--current';
      if (day.seconds) cls += ' day--done';
      var button = h('button', {
        type: 'button',
        class: cls,
        'aria-label': formatDate(day.date) + ': ' + (day.seconds ? day.minutes + ' мин' : 'нет тренировки')
      }, [
        h('span', { class: 'day__date', text: shortDate(day.date) }),
        h('span', { class: 'day__result', text: day.seconds ? day.minutes + ' мин' : '—' })
      ]);
      button.addEventListener('click', function () {
        selectWorkoutDate(day.date);
      });
      week.appendChild(h('li', null, [button]));
    });

    byId('workout-stats').textContent =
      'За 7 дней: ' + data.stats.weekCount + ' ' + plural(data.stats.weekCount, 'тренировка', 'тренировки', 'тренировок') +
      ' · ' + data.stats.weekMinutes + ' мин. Всего: ' + data.stats.total + ' · ' + data.stats.totalMinutes + ' мин.';

    var select = byId('workout-rounds');
    select.textContent = '';
    data.program.plans.forEach(function (plan) {
      select.appendChild(h('option', {
        value: String(plan.rounds),
        text: plan.rounds + ' ' + plural(plan.rounds, 'круг', 'круга', 'кругов') + ' — ≈ ' + minutesOf(plan.seconds) + ' мин'
      }));
    });
    select.value = String(workout.rounds);
    byId('workout-warmup').checked = workout.warmup;

    var plan = data.program.plans[workout.rounds - 1];
    var total = workout.warmup ? plan.withWarmupSeconds : plan.seconds;
    byId('workout-plan-note').textContent = 'Сейчас: ' +
      (workout.warmup ? 'разминка ' + minutesOf(data.program.warmupSeconds) + ' мин + ' : '') +
      workout.rounds + ' ' + plural(workout.rounds, 'круг', 'круга', 'кругов') + ' по ' + minutesOf(data.program.circuitSeconds) + ' мин' +
      (workout.rounds > 1 ? ' + паузы между кругами' : '') + ' ≈ ' + minutesOf(total) + ' мин.';

    var circuit = byId('workout-circuit');
    circuit.textContent = '';
    data.program.circuit.forEach(function (item) {
      circuit.appendChild(h('li', { 'data-id': item.id }, [
        h('div', null, [
          h('p', { class: 'list__name', text: item.name }),
          h('p', { class: 'list__desc', text: item.note })
        ]),
        h('span', { class: 'pill', text: item.focus })
      ]));
    });

    var warmup = byId('workout-warmup-list');
    warmup.textContent = '';
    data.program.warmup.forEach(function (item) {
      warmup.appendChild(h('li', { 'data-id': item.id }, [
        h('div', null, [
          h('p', { class: 'list__name', text: item.name }),
          h('p', { class: 'list__desc', text: item.note })
        ]),
        h('span', { class: 'pill', text: durationLabel(item.seconds) })
      ]));
    });

    var body = byId('workout-journal-body');
    body.textContent = '';
    byId('workout-journal-empty').hidden = data.journal.length > 0;
    data.journal.forEach(function (row) {
      var open = h('button', {
        type: 'button',
        class: 'btn btn-secondary',
        text: 'Открыть',
        'aria-label': 'Открыть ' + formatDate(row.date)
      });
      open.addEventListener('click', function () {
        selectWorkoutDate(row.date);
      });
      body.appendChild(h('tr', null, [
        h('td', { text: row.date }),
        h('td', { text: row.rounds + ' ' + plural(row.rounds, 'круг', 'круга', 'кругов') }),
        h('td', { text: row.warmup ? 'да' : 'нет' }),
        h('td', { text: row.minutes + ' мин' }),
        h('td', null, [open])
      ]));
    });

    // Идущий таймер не сбрасывается при перерисовке журнала.
    if (workout.started) renderWorkoutTimer();
    else resetWorkoutTimer();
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

  // Редактор открывается для плана на сегодня, плана на завтра или дела недели.
  // С текстом — запись из свалки становится делом плана на завтра.
  function openEditor(mode, prefill) {
    if (!state) return;
    var empty = { task: '', why: '', step: '', min: '', morning: '', day: '', evening: '' };
    var plan = mode === 'today' ? state.plan : mode === 'tomorrow' ? state.tomorrow : null;
    var source = plan || state.focus || empty;
    var promote = prefill !== undefined;
    editorMode = mode;
    if (!promote) promoteIndex = null;

    byId('edit-title').textContent =
      mode === 'today' ? 'План на сегодня' : mode === 'tomorrow' ? 'План на завтра' : 'Дело недели';
    byId('edit-slots').hidden = mode === 'week';
    byId('edit-task').value = promote ? prefill : source.task || '';
    byId('edit-why').value = promote ? '' : source.why || '';
    byId('edit-step').value = promote ? '' : source.step || '';
    byId('edit-min').value = promote ? '' : source.min || '';
    byId('edit-morning').value = plan ? plan.morning || '' : '';
    byId('edit-day').value = plan ? plan.day || '' : '';
    byId('edit-evening').value = plan ? plan.evening || '' : '';

    byId('editor').hidden = false;
    byId('editor').scrollIntoView({ block: 'nearest' });
    byId('edit-task').focus();
  }

  function closeEditor() {
    promoteIndex = null;
    byId('editor').hidden = true;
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

    byId('reload').addEventListener('click', function () {
      load();
      if (activeTab === 'cards') loadCards();
      if (activeTab === 'food') loadFood();
      if (activeTab === 'workout') loadWorkout();
    });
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
      openEditor('today');
    });
    byId('empty-edit').addEventListener('click', function () {
      openEditor('week');
    });
    byId('tomorrow-edit').addEventListener('click', function () {
      openEditor('tomorrow');
    });
    byId('week-edit').addEventListener('click', function () {
      openEditor('week');
    });
    byId('edit-cancel').addEventListener('click', closeEditor);
    byId('edit-form').addEventListener('submit', function (event) {
      event.preventDefault();
      var body = {
        task: byId('edit-task').value,
        why: byId('edit-why').value,
        step: byId('edit-step').value,
        min: byId('edit-min').value
      };
      var path = '/api/focus';
      if (editorMode !== 'week') {
        path = '/api/plan';
        body.date = editorMode === 'today' ? state.today : state.tomorrowDate;
        body.morning = byId('edit-morning').value;
        body.day = byId('edit-day').value;
        body.evening = byId('edit-evening').value;
      }
      run(path, body).then(function (ok) {
        if (!ok) return;
        var index = promoteIndex;
        closeEditor();
        if (index !== null) run('/api/inbox/remove', { index: index });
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

    byId('tab-today').addEventListener('click', function () {
      setTab('today');
    });
    byId('tab-cards').addEventListener('click', function () {
      setTab('cards');
    });
    byId('tab-food').addEventListener('click', function () {
      setTab('food');
    });

    byId('food-date').addEventListener('change', function (event) {
      selectFoodDate(event.target.value);
    });
    byId('food-add-form').addEventListener('submit', function (event) {
      event.preventDefault();
      var body = {
        date: food.date,
        name: byId('food-name').value,
        kcal: Number(byId('food-kcal').value),
        meal: byId('food-meal').value,
        source: 'manual'
      };
      if (!body.name.trim()) return;
      api('/api/food/add', body).then(function (data) {
        food.data = data;
        food.date = data.date;
        byId('food-name').value = '';
        byId('food-kcal').value = '';
        showAlert('');
        renderFood();
      }).catch(foodError);
    });
    byId('food-norm-form').addEventListener('submit', function (event) {
      event.preventDefault();
      api('/api/food/norm', { norm: Number(byId('food-norm').value) }).then(function () {
        loadFood();
      }).catch(foodError);
    });

    byId('tab-workout').addEventListener('click', function () {
      setTab('workout');
    });

    byId('workout-date').addEventListener('change', function (event) {
      selectWorkoutDate(event.target.value);
    });
    byId('workout-rounds').addEventListener('change', function (event) {
      workout.rounds = Number(event.target.value) || 1;
      resetWorkoutTimer();
      renderWorkout();
    });
    byId('workout-warmup').addEventListener('change', function (event) {
      workout.warmup = event.target.checked;
      resetWorkoutTimer();
      renderWorkout();
    });
    byId('workout-toggle').addEventListener('click', toggleWorkout);
    byId('workout-next').addEventListener('click', advanceWorkout);
    byId('workout-reset').addEventListener('click', resetWorkoutTimer);
    byId('workout-complete').addEventListener('click', function () {
      api('/api/workout/complete', {
        date: workout.date,
        rounds: workout.rounds,
        warmup: workout.warmup
      }).then(function (data) {
        workout.data = data;
        workout.date = data.date;
        showAlert('');
        renderWorkout();
        byId('workout-status').textContent = 'Тренировка отмечена.';
      }).catch(workoutError);
    });
    byId('workout-remove').addEventListener('click', function () {
      api('/api/workout/remove', { date: workout.date }).then(function (data) {
        workout.data = data;
        workout.date = data.date;
        showAlert('');
        renderWorkout();
        byId('workout-status').textContent = 'Отметка снята.';
      }).catch(workoutError);
    });

    byId('cards-deck').addEventListener('change', function (event) {
      cards.deck = event.target.value;
      loadCards();
    });
    byId('flash-reveal').addEventListener('click', revealCard);
    Array.prototype.forEach.call(document.querySelectorAll('#flash-actions [data-rating]'), function (button) {
      button.addEventListener('click', function () {
        rateCard(button.getAttribute('data-rating'));
      });
    });

    byId('cards-add-form').addEventListener('submit', function (event) {
      event.preventDefault();
      var body = {
        deck: byId('add-deck').value,
        front: byId('add-front').value,
        back: byId('add-back').value
      };
      if (!body.front.trim()) return;
      api('/api/cards/add', body).then(function (data) {
        cards.data = data;
        cards.deck = '';
        cards.revealed = false;
        byId('add-deck').value = '';
        byId('add-front').value = '';
        byId('add-back').value = '';
        showAlert('');
        renderCards();
        byId('cards-status').textContent = 'Карточка добавлена.';
      }).catch(cardsError);
    });

    byId('cards-settings-form').addEventListener('submit', function (event) {
      event.preventDefault();
      var body = { newPerDay: Number(byId('cards-new-per-day').value), deck: cards.deck };
      api('/api/cards/settings', body).then(function (data) {
        cards.data = data;
        cards.revealed = false;
        showAlert('');
        renderCards();
        byId('cards-status').textContent = 'Лимит сохранён.';
      }).catch(cardsError);
    });

    // Пробел или Enter показывают ответ, цифры 1–3 ставят оценку.
    document.addEventListener('keydown', function (event) {
      if (activeTab !== 'cards' || !cards.data || !cards.data.card) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      var active = document.activeElement;
      var tag = active && active.tagName ? active.tagName : '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (event.key === ' ' || event.key === 'Enter') {
        if (tag === 'BUTTON' || tag === 'SUMMARY' || tag === 'A') return;
        event.preventDefault();
        revealCard();
        return;
      }
      var rating = { '1': 'again', '2': 'good', '3': 'easy' }[event.key];
      if (rating && cards.revealed) {
        event.preventDefault();
        rateCard(rating);
      }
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
