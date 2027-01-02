(function () {
  'use strict';
  var P = window.PROGRAM;
  var app = document.querySelector('.app');
  var state = { variant: 'test', week: 1, day: 1, age: 22, inputs: {} };
  var activePanel = 'program';
  var saveTimer = null;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmt(n, d) {
    if (n == null || !isFinite(n)) return '—';
    return new Intl.NumberFormat('ru-RU', { maximumFractionDigits: d == null ? 0 : d }).format(n);
  }
  function num(v) {
    if (v === '' || v == null) return null;
    var n = Number(v);
    return isFinite(n) ? n : null;
  }
  function ceilTo(x, step) {
    if (!isFinite(x) || !step) return null;
    var v = Math.ceil(x / step - 1e-9) * step;
    return Math.round(v * 1000) / 1000;
  }
  function variant() {
    for (var i = 0; i < P.variants.length; i++) if (P.variants[i].id === state.variant) return P.variants[i];
    return P.variants[0];
  }
  function phase(v, w) {
    if (v.id === 'heavy') {
      return { 4: 'Тест 1', 8: 'Тяжёлая 1', 12: 'Тяжёлая 2', 16: 'Итоговая' }[w] || 'Мезоцикл';
    }
    return { 1: 'Подготовка', 2: 'Подготовка', 3: 'Подготовка', 4: 'Тест 1', 5: 'Мезоцикл 1', 6: 'Мезоцикл 1', 7: 'Мезоцикл 1', 8: 'Тест 2', 9: 'Мезоцикл 2', 10: 'Мезоцикл 2', 11: 'Мезоцикл 2', 12: 'Тест 3', 13: 'Мезоцикл 3', 14: 'Мезоцикл 3', 15: 'Мезоцикл 3', 16: 'Тест 4' }[w] || '';
  }

  function evaluate(ex) {
    var inputs = state.inputs[ex.id] || {};
    var cells = {};
    var out = [];
    for (var i = 0; i < ex.weeks.length; i++) {
      var spec = ex.weeks[i];
      var item = { w: spec.w, weight: null, label: null, scheme: spec.scheme ? spec.scheme.text : '', part2: null, input: null, reps: null };
      if (spec.kind === 'mode') {
        item.label = spec.weight.label;
      } else if (spec.kind === 'input') {
        var rec = inputs['w' + spec.w] || {};
        var wt = num(rec.weight), rp = num(rec.reps);
        item.input = { weight: rec.weight == null ? '' : rec.weight, reps: rec.reps == null ? '' : rec.reps };
        if (wt != null) cells[spec.weightRef] = wt;
        if (rp != null) cells[spec.repsRef] = rp;
        item.weight = wt; item.reps = rp;
      } else if (spec.kind === 'calc') {
        var f = spec.weight;
        var base = cells[f.base], rp2 = cells[f.reps];
        var r = rp2 == null ? null : rp2 + (f.off || 0);
        var w = (base == null || r == null) ? null : ceilTo(100 * base / (101.3 - 2.67123 * r) * f.coef, f.step);
        if (w != null) cells[f.ref] = w;
        item.weight = w;
      } else if (spec.kind === 'plus') {
        var basePlus = cells[spec.weight.base];
        var plus = basePlus == null ? null : basePlus + spec.weight.add;
        if (plus != null) cells[spec.weight.ref] = plus;
        item.weight = plus;
      } else if (spec.kind === 'literal') {
        item.weight = spec.weight.value;
      }
      if (spec.part2) {
        var p2 = spec.part2;
        var p = { kind: p2.reps ? p2.reps.kind : 'calc', scheme: p2.scheme ? p2.scheme.text : '', weight: null, label: null, reps: null, input: null, repsLabel: null };
        if (p2.weight.kind === 'calc') {
          var f2 = p2.weight;
          var base2 = cells[f2.base], rp3 = cells[f2.reps];
          var r2 = rp3 == null ? null : rp3 + (f2.off || 0);
          var w2 = (base2 == null || r2 == null) ? null : ceilTo(100 * base2 / (101.3 - 2.67123 * r2) * f2.coef, f2.step);
          if (w2 != null) cells[f2.ref] = w2;
          p.weight = w2;
        } else if (p2.weight.kind === 'plus') {
          var baseP = cells[p2.weight.base];
          var wP = baseP == null ? null : baseP + p2.weight.add;
          if (wP != null) cells[p2.weight.ref] = wP;
          p.weight = wP;
        } else if (p2.weight.kind === 'mode') {
          p.label = p2.weight.label;
        }
        if (p2.reps.kind === 'input') {
          var rec2 = inputs['w' + spec.w] || {};
          var rp4 = num(rec2.reps);
          if (rp4 != null) cells[p2.repsRef] = rp4;
          p.input = { reps: rec2.reps == null ? '' : rec2.reps };
          p.reps = rp4;
        } else if (p2.reps.kind === 'mode') {
          p.repsLabel = p2.reps.label;
          if (!p.label) p.label = p2.reps.label;
        }
        item.part2 = p;
      }
      out.push(item);
    }
    var t4 = null;
    for (var j = 0; j < out.length; j++) if (out[j].w === 4) t4 = out[j];
    var oneRM = (t4 && t4.weight && t4.reps) ? 100 * t4.weight / (101.3 - 2.67123 * t4.reps) : null;
    var w12 = oneRM == null ? null : ceilTo(oneRM * (101.3 - 2.67123 * 12) / 100, 2.5);
    return { weeks: out, oneRM: oneRM, w12: w12 };
  }

  function save() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      fetch('/api/state', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(state) }).catch(function () {});
    }, 250);
  }

  function weightCell(item, res) {
    if (item.weight != null) return fmt(item.weight, item.weight % 1 ? 1 : 0) + ' кг';
    if (item.label) return esc(item.label);
    return '—';
  }

  function renderProgram() {
    var v = variant();
    var day = null;
    for (var i = 0; i < v.days.length; i++) if (v.days[i].n === state.day) day = v.days[i];
    if (!day) day = v.days[0];
    var chips = '';
    for (var w = 1; w <= 16; w++) {
      chips += '<button type="button" class="chip' + (w === state.week ? ' is-active' : '') + '" data-week="' + w + '"><span>' + w + '</span><span class="chip-sub">' + esc(phase(v, w)) + '</span></button>';
    }
    var segs = '';
    for (var d = 0; d < v.days.length; d++) {
      segs += '<button type="button" class="seg' + (v.days[d].n === state.day ? ' is-active' : '') + '" data-day="' + v.days[d].n + '">' + esc(v.days[d].title) + '</button>';
    }
    var html = '<div class="chips" role="group" aria-label="Неделя">' + chips + '</div><div class="segs" role="group" aria-label="День тренировки">' + segs + '</div>';
    html += '<div class="card" style="padding:12px 20px"><div class="kv"><span class="k">Неделя ' + state.week + ' — ' + esc(phase(v, state.week)) + '</span><span class="v small">' + esc(day.title) + '</span></div></div>';
    for (var e = 0; e < day.exercises.length; e++) {
      var ex = day.exercises[e];
      var res = evaluate(ex);
      var item = null;
      for (var k = 0; k < res.weeks.length; k++) if (res.weeks[k].w === state.week) item = res.weeks[k];
      if (!item) continue;
      var body = '<div class="kv-grid">';
      body += '<div class="kv"><span class="k">Рабочий вес</span><span class="v">' + weightCell(item, res) + '</span></div>';
      body += '<div class="kv"><span class="k">Подходы × повторения</span><span class="v small">' + (item.scheme || (item.input ? 'до отказа' : '—')) + '</span></div>';
      if (item.input) {
        body += '<div class="kv"><span class="k">Результат: вес, кг</span><span class="v"><input type="number" inputmode="decimal" step="0.5" min="0" placeholder="—" value="' + esc(item.input.weight) + '" data-ex="' + esc(ex.id) + '" data-w="' + item.w + '" data-field="weight" aria-label="Вес в тестовой неделе, ' + esc(ex.name) + '"></span></div>';
        body += '<div class="kv"><span class="k">Результат: повторения</span><span class="v"><input type="number" inputmode="numeric" step="1" min="0" placeholder="—" value="' + esc(item.input.reps) + '" data-ex="' + esc(ex.id) + '" data-w="' + item.w + '" data-field="reps" aria-label="Повторения в тестовой неделе, ' + esc(ex.name) + '"></span></div>';
      }
      if (item.part2) {
        if (item.part2.input) {
          body += '<div class="kv"><span class="k">Отказной подход: повторения</span><span class="v"><input type="number" inputmode="numeric" step="1" min="0" placeholder="—" value="' + esc(item.part2.input.reps) + '" data-ex="' + esc(ex.id) + '" data-w="' + item.w + '" data-field="reps" aria-label="Повторения в отказном подходе, ' + esc(ex.name) + '"></span></div>';
        }
        body += '<div class="kv"><span class="k">Отказной подход: вес</span><span class="v small">' + (item.part2.weight != null ? fmt(item.part2.weight, 1) + ' кг' : (item.part2.repsLabel || item.part2.label || '—')) + '</span></div>';
      }
      body += '</div>';
      var foot = '';
      if (res.oneRM != null) foot += '<p class="note">1ПМ ≈ ' + fmt(res.oneRM, 1) + ' кг · расчётный 12ПМ ≈ ' + fmt(res.w12, 1) + ' кг</p>';
      else if (item.input) foot += '<p class="note warn">Введите вес и повторения — рабочие веса посчитаются автоматически.</p>';
      html += '<article class="card"><div class="ex-head"><div><h3>' + esc(ex.name) + '</h3>' + (ex.alt ? '<p class="alt">Альтернатива: ' + esc(ex.alt) + '</p>' : '') + '</div>' + (item.part2 && item.part2.input ? '<span class="pill">ввод результата</span>' : '<span class="pill ok">рассчитано</span>') + '</div>' + body + foot + '</article>';
    }
    document.getElementById('panel-program').innerHTML = html;
  }

  function renderGrid() {
    var v = variant();
    var head = '<tr><th class="name">Упражнение</th>';
    for (var w = 1; w <= 16; w++) {
      head += '<th class="num week">' + w + '<span class="scheme">' + esc(phase(v, w)) + '</span></th>';
    }
    head += '</tr>';
    var body = '';
    for (var d = 0; d < v.days.length; d++) {
      var day = v.days[d];
      body += '<tr class="day-row"><td class="name" colspan="17">' + esc(day.title) + '</td></tr>';
      for (var e = 0; e < day.exercises.length; e++) {
        var ex = day.exercises[e];
        var res = evaluate(ex);
        body += '<tr><td class="name">' + esc(ex.name) + (ex.alt ? '<span class="scheme">' + esc(ex.alt) + '</span>' : '') + '</td>';
        for (var k = 0; k < res.weeks.length; k++) {
          var item = res.weeks[k];
          var txt = item.weight != null ? fmt(item.weight, item.weight % 1 ? 1 : 0) : (item.label || '—');
          var sub = item.scheme || '';
          if (item.part2) {
            if (item.part2.weight != null) sub = (sub ? sub + ' · ' : '') + 'отказ ' + fmt(item.part2.weight, 1);
            else if (item.part2.repsLabel || item.part2.label) sub = (sub ? sub + ' · ' : '') + (item.part2.repsLabel || item.part2.label);
          }
          body += '<td class="num week">' + txt + (sub ? '<span class="scheme">' + esc(sub) + '</span>' : '') + '</td>';
        }
        body += '</tr>';
      }
    }
    document.getElementById('panel-grid').innerHTML = '<div class="table-wrap"><table class="grid-table"><thead>' + head + '</thead><tbody>' + body + '</tbody></table></div>' +
      '<p class="note">Пустая ячейка — вес ещё не посчитан: внесите результат тестовой недели в разделе «Тестовые недели». Схема подхода указана под весом.</p>';
  }

  function renderResults() {
    var v = variant();
    var head = '<tr><th>Упражнение</th><th class="num">Тест 1: вес</th><th class="num">Тест 1: повторения</th><th class="num">1ПМ</th><th class="num">12ПМ</th><th class="num">Тест 2: повторения</th><th class="num">Тест 3: повторения</th><th class="num">Тест 4: повторения</th></tr>';
    var body = '';
    var part2Weeks = { 8: null, 12: null, 16: null };
    for (var d = 0; d < v.days.length; d++) {
      body += '<tr class="day-row"><td colspan="8">' + esc(v.days[d].title) + '</td></tr>';
      for (var e = 0; e < v.days[d].exercises.length; e++) {
        var ex = v.days[d].exercises[e];
        var res = evaluate(ex);
        var inp = state.inputs[ex.id] || {};
        var w4 = inp['w4'] || {};
        var t4 = null, p8 = null, p12 = null, p16 = null;
        for (var k = 0; k < res.weeks.length; k++) {
          if (res.weeks[k].w === 4) t4 = res.weeks[k];
          if (res.weeks[k].w === 8) p8 = res.weeks[k].part2;
          if (res.weeks[k].w === 12) p12 = res.weeks[k].part2;
          if (res.weeks[k].w === 16) p16 = res.weeks[k].part2;
        }
        function part2Input(p, week) {
          if (!p) return '<td class="num">—</td>';
          if (p.input) {
            var rec = inp['w' + week] || {};
            return '<td class="num"><input type="number" inputmode="numeric" step="1" min="0" placeholder="—" value="' + esc(rec.reps == null ? '' : rec.reps) + '" data-ex="' + esc(ex.id) + '" data-w="' + week + '" data-field="reps" aria-label="Повторения, ' + esc(ex.name) + ', неделя ' + week + '"></td>';
          }
          if (p.weight != null) return '<td class="num">' + fmt(p.weight, 1) + ' кг</td>';
          return '<td class="num">' + ((p.repsLabel || p.label) ? esc(p.repsLabel || p.label) : '—') + '</td>';
        }
        body += '<tr><td>' + esc(ex.name) + '</td>' +
          '<td class="num"><input type="number" inputmode="decimal" step="0.5" min="0" placeholder="—" value="' + esc(w4.weight == null ? '' : w4.weight) + '" data-ex="' + esc(ex.id) + '" data-w="4" data-field="weight" aria-label="Вес в тесте 1, ' + esc(ex.name) + '"></td>' +
          '<td class="num"><input type="number" inputmode="numeric" step="1" min="0" placeholder="—" value="' + esc(w4.reps == null ? '' : w4.reps) + '" data-ex="' + esc(ex.id) + '" data-w="4" data-field="reps" aria-label="Повторения в тесте 1, ' + esc(ex.name) + '"></td>' +
          '<td class="num">' + (res.oneRM != null ? fmt(res.oneRM, 1) : '—') + '</td>' +
          '<td class="num">' + (res.w12 != null ? fmt(res.w12, 1) : '—') + '</td>' +
          part2Input(p8, 8) + part2Input(p12, 12) + part2Input(p16, 16) + '</tr>';
      }
    }
    document.getElementById('panel-results').innerHTML =
      '<div class="card" style="padding:12px 20px"><p class="note" style="margin:0">Тест 1 (неделя 4) — ввод веса и повторений в отказном подходе. Дальше веса недель 5–16 считаются автоматически: 1ПМ = 100 × вес ÷ (101,3 − 2,67123 × повторения), рабочий вес = 1ПМ × коэффициент недели, округление вверх до 2,5 / 3 кг.</p></div>' +
      '<div class="table-wrap"><table><thead>' + head + '</thead><tbody>' + body + '</tbody></table></div>';
  }

  function renderCardio() {
    var maxHR = 220 - (num(state.age) || 22);
    var head = '<tr><th class="num">Неделя</th><th>Пульсовая зона</th><th class="num">ЧСС</th><th class="num">Тренировок в неделю</th><th class="num">Минут за тренировку</th><th class="num">Минут в неделю</th></tr>';
    var body = '';
    for (var i = 0; i < P.cardio.length; i++) {
      var c = P.cardio[i];
      var lo = Math.round(maxHR * parseFloat(c.zone.split('-')[0]) / 100);
      var hi = Math.round(maxHR * parseFloat(c.zone.split('-')[1]) / 100);
      body += '<tr><td class="num">' + c.week + '</td><td>' + esc(c.zone) + '</td><td class="num">' + lo + '–' + hi + '</td><td class="num">' + fmt(c.count) + '</td><td class="num">' + fmt(c.minutes) + '</td><td class="num">' + fmt(c.count * c.minutes) + '</td></tr>';
    }
    document.getElementById('panel-cardio').innerHTML =
      '<div class="card"><h2>Максимальная ЧСС</h2><div class="inputs" style="margin-top:8px"><label class="field"><span>Возраст</span><input type="number" id="age-input" min="10" max="90" step="1" value="' + esc(state.age) + '" aria-label="Возраст для расчёта ЧСС"></label><div class="kv"><span class="k">220 − возраст</span><span class="v">' + maxHR + ' уд/мин</span></div></div></div>' +
      '<div class="table-wrap"><table><thead>' + head + '</thead><tbody>' + body + '</tbody></table></div>' +
      '<p class="note">Пульсовые зоны считаются от максимальной ЧСС по формуле 220 − возраст. Ориентир активности: 8–12 000 шагов в день.</p>';
  }

  function renderRules() {
    var v = variant();
    var r = v.rules || {};
    function block(title, lines) {
      if (!lines || !lines.length) return '';
      var h = '<h2>' + esc(title) + '</h2>';
      for (var i = 0; i < lines.length; i++) h += '<p>' + esc(lines[i]) + '</p>';
      return h;
    }
    var html = '<div class="rules">' +
      block('Разминка перед тренировкой', r.warmup) +
      block('Подготовительный период (недели 1–3)', r.prep) +
      block('Тестовая неделя 4', r.test) +
      block('Тестовые недели 8, 12, 16', r.testWeeks) +
      block('Отдых и восстановление', r.recovery) +
      (r.steps ? '<h2>Активность</h2><p>' + esc(r.steps) + '</p>' : '') +
      '</div>';
    document.getElementById('panel-rules').innerHTML = html;
  }

  function render() {
    var sel = document.getElementById('variant');
    if (!sel.options.length) {
      for (var i = 0; i < P.variants.length; i++) {
        var o = document.createElement('option');
        o.value = P.variants[i].id;
        o.textContent = P.variants[i].label;
        sel.appendChild(o);
      }
    }
    sel.value = state.variant;
    var panels = { program: renderProgram, grid: renderGrid, results: renderResults, cardio: renderCardio, rules: renderRules };
    for (var key in panels) {
      var el = document.getElementById('panel-' + key);
      if (key === activePanel) { el.hidden = false; panels[key](); } else { el.hidden = true; }
    }
    var tabs = document.querySelectorAll('.tab');
    for (var t = 0; t < tabs.length; t++) tabs[t].setAttribute('aria-selected', String(tabs[t].dataset.panel === activePanel));
  }

  document.addEventListener('click', function (event) {
    var tab = event.target.closest('.tab');
    if (tab) { activePanel = tab.dataset.panel; render(); return; }
    var chip = event.target.closest('.chip');
    if (chip) { state.week = parseInt(chip.dataset.week, 10); render(); save(); return; }
    var seg = event.target.closest('.seg');
    if (seg) { state.day = parseInt(seg.dataset.day, 10); render(); save(); return; }
  });

  document.addEventListener('input', function (event) {
    var el = event.target;
    if (el.id === 'age-input') { state.age = num(el.value) || 22; renderCardio(); save(); return; }
    if (el.dataset && el.dataset.ex) {
      var id = el.dataset.ex, w = el.dataset.w, field = el.dataset.field;
      if (!state.inputs[id]) state.inputs[id] = {};
      if (!state.inputs[id]['w' + w]) state.inputs[id]['w' + w] = {};
      state.inputs[id]['w' + w][field] = el.value;
      render();
      save();
    }
  });

  document.getElementById('variant').addEventListener('change', function (event) {
    state.variant = event.target.value;
    render();
    save();
  });

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') {
      if (saveTimer) clearTimeout(saveTimer);
      fetch('/api/state', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(state) }).catch(function () {});
    }
  });

  fetch('/api/state').then(function (r) { return r.json(); }).then(function (data) {
    if (data && typeof data === 'object') {
      if (data.variant) state.variant = data.variant;
      if (data.week) state.week = data.week;
      if (data.day) state.day = data.day;
      if (data.age) state.age = data.age;
      if (data.inputs && typeof data.inputs === 'object') state.inputs = data.inputs;
    }
    render();
  }).catch(function () { render(); });
})();
