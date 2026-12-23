'use strict';

// ───────────────────────── utilidades ─────────────────────────
const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const numOrNull = (v) => (v === '' || v === null || v === undefined ? null : Number(v));
const todayLocal = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const fmt = (v, d = 1) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? '—' : Number(v).toLocaleString('es-AR', { maximumFractionDigits: d, minimumFractionDigits: 0 }));

function deltaHtml(v, d = 1, { goodWhenNegative = false, unit = '' } = {}) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '';
  const n = Number(v);
  if (Math.abs(n) < 1e-9) return `<span class="delta-neutral">sin cambio</span>`;
  const cls = goodWhenNegative ? (n < 0 ? 'delta-good' : 'delta-bad') : (n > 0 ? 'delta-good' : 'delta-bad');
  return `<span class="${cls}">${n > 0 ? '+' : ''}${fmt(n, d)}${unit}</span>`;
}

let app = null;
let currentTab = 'inicio';
let selectedAnthroId = null;
let selectedPerfId = null;
let selectedNutriId = null;
let selectedEvo = 'weightKg';
let agentBusy = false;
let toastTimer = null;

// ───────────────────────── API ─────────────────────────
async function api(path, options = {}) {
  const res = await fetch(path, { headers: { 'content-type': 'application/json' }, ...options });
  let data = null;
  try { data = await res.json(); } catch { /* respuesta no JSON */ }
  if (!res.ok || data?.ok === false) {
    const err = new Error(data?.error || `Error ${res.status}`);
    err.code = data?.code; err.status = res.status;
    throw err;
  }
  return data;
}

function showToast(msg, kind = 'ok') {
  const box = $('#globalStatus');
  box.innerHTML = `<div class="toast ${kind}" role="status">${esc(msg)}</div>`;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.innerHTML = ''; }, 7000);
}

// ───────────────────────── temas ─────────────────────────
function applyTheme(theme) { document.documentElement.dataset.theme = theme; }
function initTheme() {
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  applyTheme(mq.matches ? 'dark' : 'light');
  mq.addEventListener?.('change', (e) => applyTheme(e.matches ? 'dark' : 'light'));
  try {
    const hostUi = window.miniapp?.host?.ui;
    if (hostUi?.getState) hostUi.getState().then((s) => { if (s?.theme) applyTheme(s.theme); }).catch(() => {});
    if (hostUi?.subscribe) hostUi.subscribe((s) => { if (s?.theme) applyTheme(s.theme); }, () => {});
  } catch { /* fuera del Host: queda prefers-color-scheme */ }
}

// ───────────────────────── tabs ─────────────────────────
function setTab(name) {
  currentTab = name;
  try { sessionStorage.setItem('md_tab', name); } catch { /* sin storage */ }
  $$('.tab-btn').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === name)));
  $$('.tab-panel').forEach((p) => { p.hidden = p.dataset.panel !== name; });
  if (name === 'evolucion') renderEvo();
  if (name === 'agente') { const log = $('#chatLog'); if (log) log.querySelector('.msg:last-child')?.scrollIntoView({ block: 'nearest' }); }
}

// ───────────────────────── markdown seguro ─────────────────────────
function mdToHtml(md) {
  const lines = esc(String(md ?? '')).split(/\r?\n/);
  const inline = (s) => s
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
  let html = '';
  let list = null;
  let i = 0;
  const closeList = () => { if (list) { html += `</${list}>`; list = null; } };
  const parseRow = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
  while (i < lines.length) {
    const line = lines[i];
    if (/^```/.test(line)) {
      closeList(); i++;
      const buf = [];
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      i++;
      html += `<pre><code>${buf.join('\n')}</code></pre>`;
      continue;
    }
    if (/^\s*$/.test(line)) { closeList(); i++; continue; }
    if (/^\s*\|/.test(line) && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1])) {
      closeList();
      const head = parseRow(line); i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(parseRow(lines[i++]));
      html += '<div class="table-wrap"><table><thead><tr>' + head.map((h) => `<th>${inline(h)}</th>`).join('') + '</tr></thead><tbody>' + rows.map((r) => '<tr>' + r.map((c) => `<td>${inline(c)}</td>`).join('') + '</tr>').join('') + '</tbody></table></div>';
      continue;
    }
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) { closeList(); const lvl = Math.min(h[1].length + 1, 4); html += `<h${lvl}>${inline(h[2])}</h${lvl}>`; i++; continue; }
    if (/^\s*[-*•]\s+/.test(line)) {
      if (list !== 'ul') { closeList(); html += '<ul>'; list = 'ul'; }
      html += `<li>${inline(line.replace(/^\s*[-*•]\s+/, ''))}</li>`; i++; continue;
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      if (list !== 'ol') { closeList(); html += '<ol>'; list = 'ol'; }
      html += `<li>${inline(line.replace(/^\s*\d+[.)]\s+/, ''))}</li>`; i++; continue;
    }
    if (/^\s*>\s?/.test(line)) { closeList(); html += `<blockquote>${inline(line.replace(/^\s*>\s?/, ''))}</blockquote>`; i++; continue; }
    closeList();
    const buf = [line]; i++;
    while (i < lines.length && !/^\s*$/.test(lines[i]) && !/^(#{1,4})\s+/.test(lines[i]) && !/^\s*\|/.test(lines[i]) && !/^\s*[-*•]\s+/.test(lines[i]) && !/^\s*\d+[.)]\s+/.test(lines[i]) && !/^```/.test(lines[i])) buf.push(lines[i++]);
    html += `<p>${inline(buf.join(' '))}</p>`;
  }
  closeList();
  return html;
}

// ───────────────────────── perfil ─────────────────────────
function fillProfileForm() {
  const p = app?.profile || {};
  const set = (id, v) => { const el = document.getElementById(id); if (el && document.activeElement !== el) el.value = v ?? ''; };
  set('pName', p.name || 'Atleta');
  set('pBirth', p.birthDate || '');
  set('pSex', p.sex || '');
  set('pHeight', p.heightCm ?? '');
  set('pActivity', String(p.activityFactor ?? 1.55));
  set('pGoal', p.goal || 'recomp');
  set('pDays', p.daysPerWeek ?? '');
  set('pVolume', p.trainingVolume || 'moderate');
  set('pNotes', p.notes || '');
}

async function saveProfile(e) {
  e.preventDefault();
  const status = $('#profileStatus');
  try {
    status.textContent = 'Guardando…';
    const res = await api('/api/profile', { method: 'POST', body: JSON.stringify({
      name: $('#pName').value, birthDate: $('#pBirth').value, sex: $('#pSex').value,
      heightCm: numOrNull($('#pHeight').value), activityFactor: Number($('#pActivity').value), goal: $('#pGoal').value,
      daysPerWeek: numOrNull($('#pDays').value), trainingVolume: $('#pVolume').value, notes: $('#pNotes').value
    }) });
    app = res.state; fillProfileForm(); renderAll();
    status.textContent = 'Guardado.';
    showToast('Perfil guardado. Los cálculos ya usan estos datos.');
  } catch (err) { status.textContent = ''; showToast(err.message, 'error'); }
}

// ───────────────────────── inicio ─────────────────────────
const last = (arr) => (Array.isArray(arr) && arr.length ? arr[arr.length - 1] : null);

function renderHome() {
  const p = app.profile || {};
  const a = last(app.anthro); const pf = last(app.perf); const n = last(app.nutrition);
  const av = a?.computed?.values; const pv = pf?.computed?.values; const nv = n?.computed?.values;
  const age = av?.age ?? null;
  $('#headerSub').textContent = `${p.name || 'Atleta'}${age !== null ? ` · ${age} años` : ''}${p.heightCm ? ` · ${p.heightCm} cm` : ''} · datos locales de esta Mini App`;

  const kw = $('#kpiWeight'); kw.textContent = av?.weightKg ? `${fmt(av.weightKg, 1)} kg` : '—';
  $('#kpiWeightSub').textContent = a ? `${a.date}${av?.bmi ? ` · IMC ${fmt(av.bmi, 1)} (${av.bmiClass})` : ''}` : 'cargá una antropometría';
  $('#kpiBodyFat').textContent = av?.bodyFatPct !== null && av?.bodyFatPct !== undefined ? `${fmt(av.bodyFatPct, 1)} %` : '—';
  $('#kpiBodyFatSub').textContent = av?.primaryMethod ? `${av.primaryMethod}${av.bodyFatLabel ? ` · ${av.bodyFatLabel}` : ''}` : 'sin pliegues/perímetros suficientes';
  $('#kpiWaist').textContent = av?.waistCm ? `${fmt(av.waistCm, 1)} cm` : '—';
  $('#kpiWaistSub').textContent = av?.whtr ? `ICT ${fmt(av.whtr, 2)} ${av.whtr >= 0.5 ? '· ≥0,50' : '· <0,50'}` : 'cargá cintura y talla';
  $('#kpiVo2').textContent = pv?.vo2max !== null && pv?.vo2max !== undefined ? `${fmt(pv.vo2max, 1)}` : '—';
  $('#kpiVo2Sub').textContent = pv?.vo2max ? 'mL/kg/min · ' + (pv.vo2maxSource || '') : 'sin test aeróbico';
  $('#kpiTdee').textContent = nv?.tdee ? `${fmt(nv.tdee, 0)} kcal` : '—';
  $('#kpiTdeeSub').textContent = nv?.tdeeSource ? nv.tdeeSource : 'cargá una evaluación nutricional';
  $('#kpiKcal').textContent = nv?.kcalTarget ? `${fmt(nv.kcalTarget, 0)} kcal` : '—';
  $('#kpiKcalSub').textContent = nv?.kcalTarget ? `${nv.goalLabel} · ajuste ${fmt(nv.adjustPct, 0)}%` : 'según objetivo';

  const flags = [
    ...(app.screenerFlags || []).map((f) => ({ ...f, src: 'Tamizaje' })),
    ...(a?.computed?.flags || []).map((f) => ({ ...f, src: 'Antropometría' })),
    ...(n?.computed?.flags || []).map((f) => ({ ...f, src: 'Nutrición' }))
  ];
  $('#homeFlagsCard').hidden = flags.length === 0;
  $('#homeFlags').innerHTML = flags.map((f) => `<div class="flag ${esc(f.level)}"><strong>${esc(f.src)}:</strong> ${esc(f.text)}</div>`).join('');

  const items = [];
  items.push(a ? `<li class="list-item"><div class="list-main"><strong>Antropometría · ${esc(a.date)}</strong><div class="list-meta">${fmt(av.weightKg, 1)} kg · ${av.bodyFatPct !== null && av.bodyFatPct !== undefined ? fmt(av.bodyFatPct, 1) + ' % grasa' : 'sin % grasa'} · cintura ${av.waistCm ? fmt(av.waistCm, 1) + ' cm' : '—'}${av.primaryMethod ? ' · ' + esc(av.primaryMethod) : ''}</div></div><button class="btn small" type="button" data-goto="antropo">Ver</button></li>` : `<li class="list-item"><div class="list-main"><strong>Antropometría</strong><div class="list-meta">Sin mediciones cargadas.</div></div><button class="btn small" type="button" data-goto="antropo">Cargar</button></li>`);
  items.push(pf ? `<li class="list-item"><div class="list-main"><strong>Rendimiento · ${esc(pf.date)}</strong><div class="list-meta">${pv.vo2max ? 'VO2máx ' + fmt(pv.vo2max, 1) + ' mL/kg/min' : 'sin test aeróbico'}${pv.jumpCm ? ' · salto ' + fmt(pv.jumpCm, 1) + ' cm' : ''}${pv.plankS ? ' · plancha ' + fmt(pv.plankS, 0) + ' s' : ''}</div></div><button class="btn small" type="button" data-goto="rendimiento">Ver</button></li>` : `<li class="list-item"><div class="list-main"><strong>Rendimiento</strong><div class="list-meta">Sin evaluaciones cargadas.</div></div><button class="btn small" type="button" data-goto="rendimiento">Cargar</button></li>`);
  items.push(n ? `<li class="list-item"><div class="list-main"><strong>Nutrición · ${esc(n.date)}</strong><div class="list-meta">TDEE ${fmt(nv.tdee, 0)} kcal · objetivo ${fmt(nv.kcalTarget, 0)} kcal · P ${fmt(nv.proteinG, 0)} g · G ${fmt(nv.fatG, 0)} g · C ${fmt(nv.carbsG, 0)} g</div></div><button class="btn small" type="button" data-goto="nutricion">Ver</button></li>` : `<li class="list-item"><div class="list-main"><strong>Nutrición</strong><div class="list-meta">Sin evaluaciones cargadas.</div></div><button class="btn small" type="button" data-goto="nutricion">Cargar</button></li>`);
  const logs = app.intakeLogs || [];
  items.push(`<li class="list-item"><div class="list-main"><strong>Seguimiento diario</strong><div class="list-meta">${logs.length ? `${logs.length} registro(s) · último ${esc(logs[logs.length - 1].date)}` : 'Sin registros todavía.'}</div></div><button class="btn small" type="button" data-goto="nutricion">Ir</button></li>`);
  $('#homeLatest').innerHTML = `<ul class="list">${items.join('')}</ul>`;
}

// ───────────────────────── antropometría ─────────────────────────
function renderAnthroResult(rec) {
  const box = $('#anthroResult');
  if (!rec) { box.innerHTML = '<p class="empty">Guardá una medición o elegí una del historial para ver el cálculo.</p>'; return; }
  const c = rec.computed; const v = c.values;
  const flags = c.flags || [];
  const methods = Object.entries(c.methods || {});
  const somato = c.somatotype;
  box.innerHTML = `
    <p class="small muted">Fecha: <strong>${esc(rec.date)}</strong>${rec.note ? ' · ' + esc(rec.note) : ''}${rec.id === (last(app.anthro)?.id) ? ' · última medición' : ''}</p>
    <div class="grid">
      <div class="kpi"><div class="kpi-label">Peso</div><div class="kpi-value">${v.weightKg ? fmt(v.weightKg, 1) + ' kg' : '—'}</div><div class="kpi-sub">${c.deltas?.weightKg !== undefined ? 'Δ ' + deltaHtml(c.deltas.weightKg, 1, { unit: ' kg' }) : 'sin medición previa'}</div></div>
      <div class="kpi"><div class="kpi-label">IMC</div><div class="kpi-value">${v.bmi ? fmt(v.bmi, 1) : '—'}</div><div class="kpi-sub">${esc(v.bmiClass || '—')}</div></div>
      <div class="kpi"><div class="kpi-label">% de grasa</div><div class="kpi-value">${v.bodyFatPct !== null && v.bodyFatPct !== undefined ? fmt(v.bodyFatPct, 1) + ' %' : '—'}</div><div class="kpi-sub">${esc(v.bodyFatLabel || 'sin método')}</div></div>
      <div class="kpi"><div class="kpi-label">Masa grasa / magra</div><div class="kpi-value">${v.fatMassKg ? fmt(v.fatMassKg, 1) : '—'} / ${v.leanMassKg ? fmt(v.leanMassKg, 1) : '—'}</div><div class="kpi-sub">kg</div></div>
      <div class="kpi"><div class="kpi-label">Cintura</div><div class="kpi-value">${v.waistCm ? fmt(v.waistCm, 1) + ' cm' : '—'}</div><div class="kpi-sub">${c.deltas?.waistCm !== undefined ? 'Δ ' + deltaHtml(c.deltas.waistCm, 1, { unit: ' cm' }) : '—'}</div></div>
      <div class="kpi"><div class="kpi-label">ICT / ICC</div><div class="kpi-value">${v.whtr ? fmt(v.whtr, 2) : '—'} / ${v.whr ? fmt(v.whr, 2) : '—'}</div><div class="kpi-sub">ICT objetivo <0,50</div></div>
    </div>
    ${flags.map((f) => `<div class="flag ${esc(f.level)}">${esc(f.text)}</div>`).join('')}
    <h3>Métodos de % de grasa</h3>
    ${methods.length ? `<div class="table-wrap"><table><thead><tr><th>Método</th><th class="right">Suma (mm)</th><th class="right">Densidad</th><th class="right">% grasa</th><th>Nota</th></tr></thead><tbody>${methods.map(([k, m]) => `<tr><td>${esc(m.label)}${v.primaryKey === k ? ' <span class="badge ok">principal</span>' : ''}</td><td class="right">${m.sum !== undefined ? fmt(m.sum, 1) : '—'}</td><td class="right">${m.density ? fmt(m.density, 4) : '—'}</td><td class="right"><strong>${fmt(m.pct, 1)}</strong></td><td class="small muted">${esc(m.note || '')}</td></tr>`).join('')}</tbody></table></div>` : '<p class="empty">Cargá pliegues (los 4 de Durnin–Womersley) o cintura/cuello/talla para estimar el % de grasa.</p>'}
    ${methods.length ? `<p class="small muted mt-8">Método principal: <strong>${esc(v.primaryMethod || '—')}</strong>. Estimación con error de ±3–5 puntos porcentuales; comparar siempre contra el mismo método.</p>` : ''}
    ${somato ? `<h3>Somatotipo Heath–Carter</h3><p>Endo–Meso–Ecto: <strong>${fmt(somato.endomorphy, 1)} · ${somato.mesomorphy !== null ? fmt(somato.mesomorphy, 1) : '—'} · ${fmt(somato.ectomorphy, 1)}</strong> ${somato.complete ? '' : '<span class="small muted">(faltan diámetros o perímetros para mesomorfia)</span>'}</p>` : ''}
  `;
}

function renderAnthro() {
  const list = app.anthro || [];
  const hist = $('#anthroHistory');
  if (!list.length) { hist.innerHTML = '<p class="empty">Sin mediciones todavía.</p>'; }
  else {
    hist.innerHTML = `<ul class="list">${[...list].reverse().map((r) => {
      const v = r.computed.values;
      return `<li class="list-item"><div class="list-main"><strong>${esc(r.date)}</strong><div class="list-meta">${v.weightKg ? fmt(v.weightKg, 1) + ' kg' : 'sin peso'} · ${v.bodyFatPct !== null && v.bodyFatPct !== undefined ? fmt(v.bodyFatPct, 1) + ' % grasa' : 'sin % grasa'} · cintura ${v.waistCm ? fmt(v.waistCm, 1) + ' cm' : '—'}</div></div><div class="row"><button class="btn small" type="button" data-anthro-view="${esc(r.id)}">Ver</button><button class="btn small danger" type="button" data-anthro-del="${esc(r.id)}" aria-label="Eliminar medición del ${esc(r.date)}">Eliminar</button></div></li>`;
    }).join('')}</ul>`;
  }
  const rec = (selectedAnthroId && list.find((r) => r.id === selectedAnthroId)) || last(list);
  renderAnthroResult(rec || null);
}

async function submitAnthro(e) {
  e.preventDefault();
  const status = $('#anthroFormStatus');
  const g = (id) => $('#' + id).value;
  const payload = {
    date: g('aDate'), weightKg: numOrNull(g('aWeight')), heightCm: numOrNull(g('aHeight')), note: g('aNote'),
    waistCm: numOrNull(g('aWaist')), hipCm: numOrNull(g('aHip')), neckCm: numOrNull(g('aNeck')), chestCm: numOrNull(g('aChest')),
    armRelaxedCm: numOrNull(g('aArmRelaxed')), armContractedCm: numOrNull(g('aArmContracted')), thighCm: numOrNull(g('aThigh')), calfCm: numOrNull(g('aCalf')),
    skinfolds: {
      biceps: numOrNull(g('sfBiceps')), triceps: numOrNull(g('sfTriceps')), subscapular: numOrNull(g('sfSubscapular')), iliacCrest: numOrNull(g('sfIliacCrest')),
      supraspinale: numOrNull(g('sfSupraspinale')), abdominal: numOrNull(g('sfAbdominal')), thigh: numOrNull(g('sfThigh')), medialCalf: numOrNull(g('sfMedialCalf')),
      chest: numOrNull(g('sfChest')), midaxillary: numOrNull(g('sfMidaxillary'))
    },
    breadths: { humerus: numOrNull(g('bdHumerus')), femur: numOrNull(g('bdFemur')) }
  };
  if (payload.weightKg === null && payload.waistCm === null && Object.values(payload.skinfolds).every((x) => x === null) && !payload.note) {
    showToast('Cargá al menos peso, cintura o algún pliegue.', 'error'); return;
  }
  try {
    status.textContent = 'Guardando…';
    const res = await api('/api/anthro', { method: 'POST', body: JSON.stringify(payload) });
    app = res.state; selectedAnthroId = res.id; status.textContent = '';
    renderAll(); showToast('Antropometría guardada y calculada.');
  } catch (err) { status.textContent = ''; showToast(err.message, 'error'); }
}

// ───────────────────────── rendimiento ─────────────────────────
function addOneRmRow(values = {}) {
  const tpl = $('#tplOneRm');
  const node = tpl.content.firstElementChild.cloneNode(true);
  node.querySelector('[data-ex]').value = values.exercise || '';
  node.querySelector('[data-w]').value = values.weightKg ?? '';
  node.querySelector('[data-r]').value = values.reps ?? '';
  node.querySelector('[data-remove-row]').addEventListener('click', () => node.remove());
  $('#oneRmRows').appendChild(node);
}

function renderPerfResult(rec) {
  const box = $('#perfResult');
  if (!rec) { box.innerHTML = '<p class="empty">Guardá una evaluación o elegí una del historial para ver el cálculo.</p>'; return; }
  const v = rec.computed.values; const d = rec.computed.deltas || {};
  const oneRm = v.oneRm || [];
  const zones = v.zones || [];
  box.innerHTML = `
    <p class="small muted">Fecha: <strong>${esc(rec.date)}</strong>${rec.note ? ' · ' + esc(rec.note) : ''}</p>
    <div class="grid">
      <div class="kpi"><div class="kpi-label">VO2máx</div><div class="kpi-value">${v.vo2max !== null && v.vo2max !== undefined ? fmt(v.vo2max, 1) : '—'}</div><div class="kpi-sub">${v.vo2maxSource ? esc(v.vo2maxSource) : 'sin test aeróbico'}</div>${d.vo2max !== undefined ? `<div class="kpi-delta">Δ ${deltaHtml(d.vo2max, 1)}</div>` : ''}</div>
      <div class="kpi"><div class="kpi-label">Salto vertical</div><div class="kpi-value">${v.jumpCm ? fmt(v.jumpCm, 1) + ' cm' : '—'}</div><div class="kpi-sub">${v.jumpPowerW ? 'Potencia pico ' + fmt(v.jumpPowerW, 0) + ' W · ' + fmt(v.jumpPowerRel, 1) + ' W/kg' : 'Sayers 1999 si hay salto + peso'}</div>${d.jumpCm !== undefined ? `<div class="kpi-delta">Δ ${deltaHtml(d.jumpCm, 1, { unit: ' cm' })}</div>` : ''}</div>
      <div class="kpi"><div class="kpi-label">Plancha abdominal</div><div class="kpi-value">${v.plankS ? fmt(v.plankS, 0) + ' s' : '—'}</div><div class="kpi-sub">${d.plankS !== undefined ? 'Δ ' + deltaHtml(d.plankS, 0, { unit: ' s' }) : 'sin medición previa'}</div></div>
      <div class="kpi"><div class="kpi-label">FC máx / zonas</div><div class="kpi-value">${v.hrMax ? fmt(v.hrMax, 0) + ' lpm' : '—'}</div><div class="kpi-sub">${v.hrMaxSource ? esc(v.hrMaxSource) : 'completá edad o FCmáx observada'}</div></div>
    </div>
    <h3>VO2máx por test</h3>
    ${(v.vo2Cooper !== null || v.vo2Navette !== null || v.vo2Yoyo !== null) ? `<div class="table-wrap"><table><thead><tr><th>Test</th><th class="right">VO2máx estimado (mL/kg/min)</th></tr></thead><tbody>${v.vo2Cooper !== null ? `<tr><td>Cooper 12 min</td><td class="right">${fmt(v.vo2Cooper, 1)}</td></tr>` : ''}${v.vo2Navette !== null ? `<tr><td>Navette 20 m (Léger–Ramsbottom)</td><td class="right">${fmt(v.vo2Navette, 1)}</td></tr>` : ''}${v.vo2Yoyo !== null ? `<tr><td>Yo-Yo IR1 (Bangsbo)</td><td class="right">${fmt(v.vo2Yoyo, 1)}</td></tr>` : ''}</tbody></table></div>` : '<p class="empty">Cargá Cooper, Navette o Yo-Yo IR1 para estimar el VO2máx.</p>'}
    <h3>1RM estimado</h3>
    ${oneRm.length ? `<div class="table-wrap"><table><thead><tr><th>Ejercicio</th><th class="right">Peso × reps</th><th class="right">Epley</th><th class="right">Brzycki</th><th class="right">Promedio</th><th>Δ vs anterior</th></tr></thead><tbody>${oneRm.map((e) => `<tr><td>${esc(e.exercise)}</td><td class="right">${fmt(e.weightKg, 1)} kg × ${fmt(e.reps, 0)}</td><td class="right">${e.epley !== null ? fmt(e.epley, 1) : '—'}</td><td class="right">${e.brzycki !== null ? fmt(e.brzycki, 1) : '—'}</td><td class="right"><strong>${e.avg !== null ? fmt(e.avg, 1) : '—'}</strong></td><td>${d['rm:' + e.exercise] !== undefined ? deltaHtml(d['rm:' + e.exercise], 1, { unit: ' kg' }) : '<span class="muted">—</span>'}</td></tr>${e.warning ? `<tr><td colspan="6" class="small" style="color: var(--mcode-warning)">${esc(e.warning)}</td></tr>` : ''}`).join('')}</tbody></table></div>` : '<p class="empty">Sin ejercicios cargados. Mejor usar 3–5 reps para estimar 1RM.</p>'}
    <h3>Velocidad, agilidad y flexibilidad</h3>
    <div class="table-wrap"><table><thead><tr><th>Test</th><th class="right">Valor</th><th>Δ vs anterior</th></tr></thead><tbody>
      ${v.sprint10s !== null ? `<tr><td>Sprint 10 m</td><td class="right">${fmt(v.sprint10s, 2)} s</td><td>—</td></tr>` : ''}
      ${v.sprint20s !== null ? `<tr><td>Sprint 20 m</td><td class="right">${fmt(v.sprint20s, 2)} s</td><td>${d.sprint20s !== undefined ? deltaHtml(d.sprint20s, 2, { goodWhenNegative: true, unit: ' s' }) : '—'}</td></tr>` : ''}
      ${v.sprint40s !== null ? `<tr><td>Sprint 40 m</td><td class="right">${fmt(v.sprint40s, 2)} s</td><td>—</td></tr>` : ''}
      ${v.agilityIllinoisS !== null ? `<tr><td>Illinois</td><td class="right">${fmt(v.agilityIllinoisS, 2)} s</td><td>—</td></tr>` : ''}
      ${v.sitReachCm !== null ? `<tr><td>Sit and reach</td><td class="right">${fmt(v.sitReachCm, 1)} cm</td><td>${d.sitReachCm !== undefined ? deltaHtml(d.sitReachCm, 1, { unit: ' cm' }) : '—'}</td></tr>` : ''}
      ${v.handgripKg !== null ? `<tr><td>Prensión manual</td><td class="right">${fmt(v.handgripKg, 1)} kg</td><td>${d.handgripKg !== undefined ? deltaHtml(d.handgripKg, 1, { unit: ' kg' }) : '—'}</td></tr>` : ''}
      ${v.restingHr !== null ? `<tr><td>FC en reposo</td><td class="right">${fmt(v.restingHr, 0)} lpm</td><td>—</td></tr>` : ''}
    </tbody></table></div>
    ${zones.length ? `<h3>Zonas de FC (Karvonen)</h3><div class="table-wrap"><table><thead><tr><th>Zona</th><th class="right">Rango (lpm)</th></tr></thead><tbody>${zones.map((z) => `<tr><td>${esc(z.name)}</td><td class="right">${z.lo}–${z.hi}</td></tr>`).join('')}</tbody></table></div>` : '<p class="small muted mt-8">Para zonas de FC cargá FC en reposo (y edad en el perfil o FCmáx observada).</p>'}
  `;
}

function renderPerf() {
  const list = app.perf || [];
  const hist = $('#perfHistory');
  if (!list.length) hist.innerHTML = '<p class="empty">Sin evaluaciones todavía.</p>';
  else {
    hist.innerHTML = `<ul class="list">${[...list].reverse().map((r) => {
      const v = r.computed.values;
      return `<li class="list-item"><div class="list-main"><strong>${esc(r.date)}</strong><div class="list-meta">${v.vo2max ? 'VO2máx ' + fmt(v.vo2max, 1) : 'sin VO2máx'}${v.jumpCm ? ' · salto ' + fmt(v.jumpCm, 1) + ' cm' : ''}${v.plankS ? ' · plancha ' + fmt(v.plankS, 0) + ' s' : ''}</div></div><div class="row"><button class="btn small" type="button" data-perf-view="${esc(r.id)}">Ver</button><button class="btn small danger" type="button" data-perf-del="${esc(r.id)}" aria-label="Eliminar evaluación del ${esc(r.date)}">Eliminar</button></div></li>`;
    }).join('')}</ul>`;
  }
  const rec = (selectedPerfId && list.find((r) => r.id === selectedPerfId)) || last(list);
  renderPerfResult(rec || null);
}

async function submitPerf(e) {
  e.preventDefault();
  const status = $('#perfFormStatus');
  const g = (id) => $('#' + id).value;
  const oneRm = $$('#oneRmRows [data-onerm-row]').map((row) => ({
    exercise: row.querySelector('[data-ex]').value.trim(),
    weightKg: numOrNull(row.querySelector('[data-w]').value),
    reps: numOrNull(row.querySelector('[data-r]').value)
  })).filter((x) => x.exercise && x.weightKg !== null && x.reps !== null);
  const payload = {
    date: g('pfDate'), note: g('pfNote'),
    cooperM: numOrNull(g('pfCooper')), navetteLevel: numOrNull(g('pfNavetteLevel')), navetteShuttles: numOrNull(g('pfNavetteShuttles')),
    yoyoM: numOrNull(g('pfYoyo')), labVo2max: numOrNull(g('pfLabVo2')), oneRm,
    handgripKg: numOrNull(g('pfHandgrip')), jumpCm: numOrNull(g('pfJump')),
    sprint10s: numOrNull(g('pfSprint10')), sprint20s: numOrNull(g('pfSprint20')), sprint40s: numOrNull(g('pfSprint40')),
    agilityIllinoisS: numOrNull(g('pfIllinois')), sitReachCm: numOrNull(g('pfSitReach')), plankS: numOrNull(g('pfPlank')),
    restingHr: numOrNull(g('pfRestingHr')), maxHrObs: numOrNull(g('pfMaxHr'))
  };
  const hasAny = oneRm.length || Object.entries(payload).some(([k, v]) => !['date', 'note'].includes(k) && (Array.isArray(v) ? v.length : v !== null));
  if (!hasAny) { showToast('Cargá al menos un test de rendimiento.', 'error'); return; }
  try {
    status.textContent = 'Guardando…';
    const res = await api('/api/perf', { method: 'POST', body: JSON.stringify(payload) });
    app = res.state; selectedPerfId = res.id; status.textContent = '';
    renderAll(); showToast('Evaluación de rendimiento guardada.');
  } catch (err) { status.textContent = ''; showToast(err.message, 'error'); }
}

// ───────────────────────── nutrición ─────────────────────────
function renderNutriResult(rec) {
  const box = $('#nutriResult');
  if (!rec) { box.innerHTML = '<p class="empty">Guardá una evaluación para ver TDEE, macros y banderas.</p>'; return; }
  const c = rec.computed; const v = c.values; const flags = c.flags || [];
  box.innerHTML = `
    <p class="small muted">Fecha: <strong>${esc(rec.date)}</strong> · Objetivo: <strong>${esc(v.goalLabel)}</strong> · Ajuste ${fmt(v.adjustPct, 0)}% · Actividad: ${esc(v.activityLabel)}</p>
    <div class="grid">
      <div class="kpi"><div class="kpi-label">TDEE estimado</div><div class="kpi-value">${v.tdee ? fmt(v.tdee, 0) + ' kcal' : '—'}</div><div class="kpi-sub">${esc(v.tdeeSource || 'faltan datos')}</div></div>
      <div class="kpi"><div class="kpi-label">Kcal objetivo</div><div class="kpi-value">${v.kcalTarget ? fmt(v.kcalTarget, 0) + ' kcal' : '—'}</div><div class="kpi-sub">${esc(v.goalLabel)} · ${v.goal === 'surplus' ? '+' : v.goal === 'maintenance' ? '±' : '−'}${fmt(v.adjustPct, 0)}%</div></div>
      <div class="kpi"><div class="kpi-label">BMR</div><div class="kpi-value">${v.bmrMifflin ? fmt(v.bmrMifflin, 0) : '—'}</div><div class="kpi-sub">Mifflin${v.bmrKatch ? ' · Katch ' + fmt(v.bmrKatch, 0) : ''} kcal</div></div>
      <div class="kpi"><div class="kpi-label">Energía disponible</div><div class="kpi-value">${v.ea !== null && v.ea !== undefined ? fmt(v.ea, 1) : '—'}</div><div class="kpi-sub">kcal/kg MLG/día · alerta <30</div></div>
    </div>
    ${flags.map((f) => `<div class="flag ${esc(f.level)}">${esc(f.text)}</div>`).join('')}
    <h3>TDEE — detalle</h3>
    <div class="table-wrap"><table><thead><tr><th>Método</th><th class="right">kcal/día</th><th>Nota</th></tr></thead><tbody>
      <tr><td>Mifflin-St Jeor × ${fmt(v.activityFactor, 3)}</td><td class="right">${v.tdeeMifflin ? fmt(v.tdeeMifflin, 0) : '—'}</td><td class="small muted">preferida en adultos</td></tr>
      <tr><td>Katch-McArdle × ${fmt(v.activityFactor, 3)}</td><td class="right">${v.tdeeKatch ? fmt(v.tdeeKatch, 0) : '—'}</td><td class="small muted">${v.bmrKatch ? 'requiere masa magra (disponible)' : 'requiere % de grasa medido'}</td></tr>
      <tr><td>Calibrado con ingesta y peso</td><td class="right">${v.tdeeCalibrated ? fmt(v.tdeeCalibrated, 0) : '—'}</td><td class="small muted">ingesta − (Δkg × 7700 / días)</td></tr>
      <tr><td><strong>Elegido</strong></td><td class="right"><strong>${v.tdee ? fmt(v.tdee, 0) : '—'}</strong></td><td class="small muted">${esc(v.tdeeSource || '')}</td></tr>
    </tbody></table></div>
    <h3>Macros diarios</h3>
    <div class="table-wrap"><table><thead><tr><th>Nutriente</th><th class="right">g/día</th><th class="right">g/kg</th><th class="right">% kcal</th><th>Referencia</th></tr></thead><tbody>
      <tr><td>Proteína</td><td class="right"><strong>${v.proteinG ? fmt(v.proteinG, 0) : '—'}</strong></td><td class="right">${fmt(v.proteinGkg, 2)}</td><td class="right">${v.proteinPctKcal ? fmt(v.proteinPctKcal, 0) + '%' : '—'}</td><td class="small muted">${v.proteinRange ? v.proteinRange[0] + '–' + v.proteinRange[1] + ' g/kg' : ''} (ISSN 2017 · Nutrients 2021)</td></tr>
      <tr><td>Grasa</td><td class="right"><strong>${v.fatG ? fmt(v.fatG, 0) : '—'}</strong></td><td class="right">${fmt(v.fatGkg, 2)}</td><td class="right">${v.fatPctKcal ? fmt(v.fatPctKcal, 0) + '%' : '—'}</td><td class="small muted">${v.fatRange ? v.fatRange[0] + '–' + v.fatRange[1] + ' g/kg' : ''} · 20–35% kcal (ACSM 2016)</td></tr>
      <tr><td>Carbohidratos</td><td class="right"><strong>${v.carbsG !== null && v.carbsG !== undefined ? fmt(v.carbsG, 0) : '—'}</strong></td><td class="right">${v.carbsGkg !== null && v.carbsGkg !== undefined ? fmt(v.carbsGkg, 2) : '—'}</td><td class="right">${(v.carbsG !== null && v.carbsG !== undefined && v.kcalTarget) ? fmt((v.carbsG * 4 * 100) / v.kcalTarget, 0) + '%' : '—'}</td><td class="small muted">${v.carbRange ? 'volumen ' + esc(v.carbRangeLabel || '') + ': ' + v.carbRange[0] + '–' + v.carbRange[1] + ' g/kg' : ''}</td></tr>
      <tr><td>Fibra</td><td class="right">${fmt(v.fiberG, 0)}</td><td class="right">—</td><td class="right">—</td><td class="small muted">25–40 g/día</td></tr>
      <tr><td>Agua</td><td class="right">${v.waterMl ? fmt(v.waterMl, 0) + ' mL' : '—'}</td><td class="right">—</td><td class="right">—</td><td class="small muted">${esc(v.waterNote || '')}</td></tr>
    </tbody></table></div>
    ${v.bodyFatPct !== null && v.bodyFatPct !== undefined ? `<p class="small muted mt-8">Peso de referencia: ${fmt(v.weightKg, 1)} kg · % grasa ${fmt(v.bodyFatPct, 1)}% · masa magra ${v.leanMassKg ? fmt(v.leanMassKg, 1) + ' kg' : '—'}.</p>` : ''}
  `;
}

function renderIntake() {
  const logs = app.intakeLogs || [];
  const sumBox = $('#intakeSummary'); const hist = $('#intakeHistory');
  if (!logs.length) { sumBox.innerHTML = '<p class="empty">Sin registros de seguimiento. Cargá peso y comida de un día para empezar.</p>'; hist.innerHTML = ''; return; }
  const recent = logs.slice(-14);
  const avg = (arr, k) => { const xs = arr.map((r) => r[k]).filter((x) => typeof x === 'number' && Number.isFinite(x)); return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null; };
  const aWeight = avg(recent, 'weightKg'), aKcal = avg(recent, 'kcal'), aP = avg(recent, 'proteinG'), aC = avg(recent, 'carbsG'), aG = avg(recent, 'fatG'), aW = avg(recent, 'waterMl'), aAdh = avg(recent, 'adherencePct');
  const withW = recent.filter((r) => typeof r.weightKg === 'number');
  let calSug = null;
  if (withW.length >= 2 && aKcal) {
    const first = withW[0], lastW = withW[withW.length - 1];
    const days = Math.round((new Date(lastW.date + 'T00:00:00') - new Date(first.date + 'T00:00:00')) / 86400000);
    if (days >= 7) calSug = aKcal - ((lastW.weightKg - first.weightKg) * 7700) / days;
  }
  sumBox.innerHTML = `<h3>Últimos ${recent.length} registro(s) · promedios</h3>
    <div class="grid">
      <div class="kpi"><div class="kpi-label">Peso promedio</div><div class="kpi-value">${aWeight !== null ? fmt(aWeight, 1) + ' kg' : '—'}</div><div class="kpi-sub">${withW.length} pesaje(s)</div></div>
      <div class="kpi"><div class="kpi-label">Ingesta promedio</div><div class="kpi-value">${aKcal !== null ? fmt(aKcal, 0) + ' kcal' : '—'}</div><div class="kpi-sub">P ${fmt(aP, 0)} g · C ${fmt(aC, 0)} g · G ${fmt(aG, 0)} g</div></div>
      <div class="kpi"><div class="kpi-label">Adherencia</div><div class="kpi-value">${aAdh !== null ? fmt(aAdh, 0) + ' %' : '—'}</div><div class="kpi-sub">agua ${aW !== null ? fmt(aW, 0) + ' mL' : '—'}</div></div>
      <div class="kpi"><div class="kpi-label">TDEE calibrado sugerido</div><div class="kpi-value">${calSug !== null && calSug > 800 ? fmt(calSug, 0) + ' kcal' : '—'}</div><div class="kpi-sub">${calSug !== null && calSug > 800 ? 'cargalo en la próxima evaluación' : 'necesita ≥7 días con peso'}</div></div>
    </div>`;
  hist.innerHTML = `<div class="table-wrap"><table><thead><tr><th>Fecha</th><th class="right">Peso</th><th class="right">kcal</th><th class="right">P / C / G (g)</th><th class="right">Agua</th><th class="right">Adherencia</th><th></th></tr></thead><tbody>${[...logs].slice(-10).reverse().map((r) => `<tr><td>${esc(r.date)}</td><td class="right">${r.weightKg ? fmt(r.weightKg, 1) : '—'}</td><td class="right">${r.kcal ? fmt(r.kcal, 0) : '—'}</td><td class="right">${fmt(r.proteinG, 0)} / ${fmt(r.carbsG, 0)} / ${fmt(r.fatG, 0)}</td><td class="right">${r.waterMl ? fmt(r.waterMl, 0) : '—'}</td><td class="right">${r.adherencePct !== null && r.adherencePct !== undefined ? fmt(r.adherencePct, 0) + '%' : '—'}</td><td><button class="btn small danger" type="button" data-intake-del="${esc(r.id)}" aria-label="Eliminar registro del ${esc(r.date)}">Eliminar</button></td></tr>`).join('')}</tbody></table></div>`;
}

function renderNutri() {
  const list = app.nutrition || [];
  const hist = $('#nutriHistory');
  if (!list.length) hist.innerHTML = '<p class="empty">Sin evaluaciones todavía.</p>';
  else {
    hist.innerHTML = `<ul class="list">${[...list].reverse().map((r) => {
      const v = r.computed.values;
      return `<li class="list-item"><div class="list-main"><strong>${esc(r.date)}</strong><div class="list-meta">${esc(v.goalLabel)} · TDEE ${fmt(v.tdee, 0)} kcal · objetivo ${fmt(v.kcalTarget, 0)} kcal · P ${fmt(v.proteinG, 0)} / C ${fmt(v.carbsG, 0)} / G ${fmt(v.fatG, 0)} g</div></div><div class="row"><button class="btn small" type="button" data-nutri-view="${esc(r.id)}">Ver</button><button class="btn small danger" type="button" data-nutri-del="${esc(r.id)}" aria-label="Eliminar evaluación del ${esc(r.date)}">Eliminar</button></div></li>`;
    }).join('')}</ul>`;
  }
  const rec = (selectedNutriId && list.find((r) => r.id === selectedNutriId)) || last(list);
  renderNutriResult(rec || null);
  renderIntake();
}

async function submitNutrition(e) {
  e.preventDefault();
  const status = $('#nutriFormStatus');
  const g = (id) => $('#' + id).value;
  const payload = {
    date: g('nDate'), goal: g('nGoal'), adjustPct: numOrNull(g('nAdjust')), activityFactor: Number(g('nActivity')), trainingVolume: g('nVolume'),
    intakeKcal: numOrNull(g('nIntake')), weightChangeKg: numOrNull(g('nChangeKg')), weightChangeDays: numOrNull(g('nChangeDays')),
    exerciseKcal: numOrNull(g('nExerciseKcal')), proteinGkg: numOrNull(g('nProteinGkg')), fatGkg: numOrNull(g('nFatGkg')), fiberG: numOrNull(g('nFiberG')), note: g('nNote')
  };
  try {
    status.textContent = 'Calculando…';
    const res = await api('/api/nutrition', { method: 'POST', body: JSON.stringify(payload) });
    app = res.state; selectedNutriId = res.id; status.textContent = '';
    renderAll(); showToast('Evaluación nutricional guardada.');
  } catch (err) { status.textContent = ''; showToast(err.message, 'error'); }
}

async function submitIntake(e) {
  e.preventDefault();
  const status = $('#intakeFormStatus');
  const g = (id) => $('#' + id).value;
  const payload = { date: g('iDate'), weightKg: numOrNull(g('iWeight')), kcal: numOrNull(g('iKcal')), proteinG: numOrNull(g('iProtein')), carbsG: numOrNull(g('iCarbs')), fatG: numOrNull(g('iFat')), waterMl: numOrNull(g('iWater')), adherencePct: numOrNull(g('iAdherence')) };
  if (Object.entries(payload).every(([k, v]) => k === 'date' || v === null)) { showToast('Cargá al menos un dato del día.', 'error'); return; }
  try {
    status.textContent = 'Guardando…';
    const res = await api('/api/intake', { method: 'POST', body: JSON.stringify(payload) });
    app = res.state; status.textContent = '';
    renderAll(); showToast('Registro de seguimiento guardado.');
  } catch (err) { status.textContent = ''; showToast(err.message, 'error'); }
}

// ───────────────────────── tamizaje ─────────────────────────
const PARQ = [
  '¿Algún médico le dijo que tiene una enfermedad del corazón o presión arterial alta?',
  '¿Siente dolor en el pecho en reposo, en actividades diarias o con actividad física?',
  '¿Pierde el equilibrio por mareos o perdió el conocimiento en los últimos 12 meses?',
  '¿Fue diagnosticado de otra condición médica crónica (más allá de corazón o hipertensión)?',
  '¿Toma medicación prescripta para una condición médica crónica?',
  '¿Tiene actualmente (o tuvo en los últimos 12 meses) un problema de hueso, articulación o tejido blando que podría empeorar con la actividad física?',
  '¿Algún médico le dijo que solo debería hacer actividad física bajo supervisión médica?'
];
const REDS = [
  ['amenorrea', 'Amenorrea o ciclo menstrual irregular'],
  ['libido', 'Caída de libido o disfunción eréctil'],
  ['insomnio', 'Insomnio persistente o sueño no reparador'],
  ['frio', 'Frío constante en manos y pies'],
  ['fcReposo', 'Frecuencia cardíaca en reposo +8 lpm sobre la línea de base'],
  ['lesiones', 'Lesiones repetidas o tendinopatías que no curan'],
  ['animo', 'Cambios de ánimo marcados, apatía o pensamiento obsesivo con la comida'],
  ['atracones', 'Atracones o ciclo restricción–atracón'],
  ['rendimiento', 'Caída sostenida del rendimiento y de la fuerza en básicos'],
  ['mareos', 'Mareos o hipotensión ortostática']
];

function renderScreenerStatic() {
  $('#parqList').innerHTML = PARQ.map((q, i) => `<div class="parq-row"><p class="parq-q"><strong>${i + 1}.</strong> ${esc(q)}</p><select data-parq="${i}" aria-label="PAR-Q+ pregunta ${i + 1}"><option value="">Sin responder</option><option value="no">No</option><option value="si">Sí</option></select></div>`).join('');
  $('#redsList').innerHTML = REDS.map(([k, label]) => `<label class="check-item"><input type="checkbox" data-reds="${k}" /><span>${esc(label)}</span></label>`).join('');
}

function renderScreener() {
  const s = app.screener || {};
  const parq = Array.isArray(s.parq) ? s.parq : Array(7).fill(null);
  $$('[data-parq]').forEach((sel) => { const v = parq[Number(sel.dataset.parq)]; sel.value = v === true ? 'si' : v === false ? 'no' : ''; });
  const reds = s.reds || {};
  $$('[data-reds]').forEach((cb) => { cb.checked = reds[cb.dataset.reds] === true; });
  $('#scPainLevel').value = s.pain?.level ?? '';
  $('#scPainNote').value = s.pain?.note || '';
  const flags = app.screenerFlags || [];
  $('#screenerFlags').innerHTML = flags.length ? flags.map((f) => `<div class="flag ${esc(f.level)}">${esc(f.text)}</div>`).join('') : '<div class="flag ok">Sin banderas rojas marcadas en el tamizaje.</div>';
}

async function saveScreener() {
  const status = $('#screenerStatus');
  const parq = $$('[data-parq]').map((sel) => (sel.value === 'si' ? true : sel.value === 'no' ? false : null));
  const reds = {};
  $$('[data-reds]').forEach((cb) => { if (cb.checked) reds[cb.dataset.reds] = true; });
  const levelRaw = $('#scPainLevel').value;
  const payload = { parq, reds, pain: { level: levelRaw === '' ? null : Number(levelRaw), note: $('#scPainNote').value } };
  try {
    status.textContent = 'Guardando…';
    const res = await api('/api/screener', { method: 'POST', body: JSON.stringify(payload) });
    app = res.state; status.textContent = ''; renderAll();
    showToast('Tamizaje guardado.');
  } catch (err) { status.textContent = ''; showToast(err.message, 'error'); }
}

// ───────────────────────── evolución ─────────────────────────
const EVO_METRICS = {
  weightKg: { label: 'Peso', unit: 'kg', d: 1, from: 'anthro', get: (r) => r.computed?.values?.weightKg },
  bodyFatPct: { label: '% de grasa', unit: '%', d: 1, from: 'anthro', get: (r) => r.computed?.values?.bodyFatPct },
  waistCm: { label: 'Cintura', unit: 'cm', d: 1, from: 'anthro', get: (r) => r.computed?.values?.waistCm },
  leanMassKg: { label: 'Masa magra', unit: 'kg', d: 1, from: 'anthro', get: (r) => r.computed?.values?.leanMassKg },
  vo2max: { label: 'VO2máx', unit: '', d: 1, from: 'perf', get: (r) => r.computed?.values?.vo2max },
  jumpCm: { label: 'Salto vertical', unit: 'cm', d: 1, from: 'perf', get: (r) => r.computed?.values?.jumpCm },
  tdee: { label: 'TDEE', unit: 'kcal', d: 0, from: 'nutrition', get: (r) => r.computed?.values?.tdee },
  kcalTarget: { label: 'Kcal objetivo', unit: 'kcal', d: 0, from: 'nutrition', get: (r) => r.computed?.values?.kcalTarget }
};

function renderEvo() {
  if (!app) return;
  const cfg = EVO_METRICS[selectedEvo] || EVO_METRICS.weightKg;
  const points = (app[cfg.from] || []).map((r) => ({ date: r.date, value: cfg.get(r) })).filter((p) => typeof p.value === 'number' && Number.isFinite(p.value));
  const chartBox = $('#evoChart'); const tableBox = $('#evoTable');
  if (!points.length) {
    chartBox.innerHTML = `<p class="empty">Todavía no hay datos de ${esc(cfg.label)} para graficar.</p>`;
    tableBox.innerHTML = ''; return;
  }
  const W = 640, H = 230, padL = 48, padR = 18, padT = 16, padB = 30;
  const vals = points.map((p) => p.value);
  let min = Math.min(...vals), max = Math.max(...vals);
  if (min === max) { min -= Math.abs(min) * 0.05 || 1; max += Math.abs(max) * 0.05 || 1; }
  const x = (i) => (points.length === 1 ? (padL + (W - padR)) / 2 : padL + (i / (points.length - 1)) * (W - padL - padR));
  const y = (v) => padT + (1 - (v - min) / (max - min)) * (H - padT - padB);
  const coords = points.map((p, i) => `${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ');
  const xLabelEvery = Math.max(1, Math.ceil(points.length / 6));
  let svg = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Evolución de ${esc(cfg.label)}: ${points.length} medición(es), de ${fmt(points[0].value, cfg.d)} a ${fmt(points[points.length - 1].value, cfg.d)} ${esc(cfg.unit)}">`;
  svg += `<line class="axis" x1="${padL}" y1="${padT}" x2="${padL}" y2="${H - padB}" /><line class="axis" x1="${padL}" y1="${H - padB}" x2="${W - padR}" y2="${H - padB}" />`;
  svg += `<text x="${padL - 8}" y="${padT + 4}" text-anchor="end">${esc(fmt(max, cfg.d))}</text><text x="${padL - 8}" y="${H - padB + 4}" text-anchor="end">${esc(fmt(min, cfg.d))}</text>`;
  if (points.length > 1) svg += `<polyline class="line" points="${coords}" />`;
  points.forEach((p, i) => {
    svg += `<circle class="point" cx="${x(i).toFixed(1)}" cy="${y(p.value).toFixed(1)}" r="3.5"><title>${esc(p.date)}: ${esc(fmt(p.value, cfg.d))} ${esc(cfg.unit)}</title></circle>`;
    if (i % xLabelEvery === 0 || i === points.length - 1) svg += `<text x="${x(i).toFixed(1)}" y="${H - 10}" text-anchor="middle">${esc(String(p.date).slice(5))}</text>`;
  });
  svg += '</svg>';
  chartBox.innerHTML = svg;
  const rows = [...points].reverse().map((p, idx) => {
    const prev = points[points.length - idx - 2];
    const dv = prev ? p.value - prev.value : null;
    return `<tr><td>${esc(p.date)}</td><td class="right">${esc(fmt(p.value, cfg.d))} ${esc(cfg.unit)}</td><td class="right">${dv === null ? '—' : deltaHtml(dv, cfg.d, { goodWhenNegative: selectedEvo === 'weightKg' || selectedEvo === 'bodyFatPct' || selectedEvo === 'waistCm', unit: ' ' + cfg.unit })}</td></tr>`;
  }).join('');
  tableBox.innerHTML = `<div class="table-wrap"><table><thead><tr><th>Fecha</th><th class="right">${esc(cfg.label)}</th><th class="right">Δ vs anterior</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

// ───────────────────────── agente ─────────────────────────
function renderChat() {
  const chat = app?.chat || { messages: [] };
  const log = $('#chatLog');
  const msgs = chat.messages || [];
  if (!msgs.length) {
    log.innerHTML = '<p class="empty">Todavía no hay conversación. Tocá «Analizar mis mediciones» y el agente va a interpretar tus últimos datos.</p>';
    return;
  }
  log.innerHTML = msgs.map((m) => {
    const who = m.role === 'user' ? 'Vos' : 'Agente';
    const time = m.at ? new Date(m.at).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
    const body = m.role === 'user' ? `<p>${esc(m.text)}</p>` : mdToHtml(m.text);
    return `<article class="msg ${esc(m.role)}" aria-label="Mensaje de ${esc(who)}"><div class="msg-role">${esc(who)}${time ? ` · ${esc(time)}` : ''}${m.status && m.status !== 'finished' ? ` · estado: ${esc(m.status)}` : ''}</div><div class="msg-body">${body}</div></article>`;
  }).join('');
  if (!agentBusy) log.querySelector('.msg:last-child')?.scrollIntoView({ block: 'nearest' });
}

function refreshAgentControls() {
  const busy = agentBusy;
  ['#btnAnalyzeTop', '#btnAnalyzeAgent', '#btnSendChat', '#btnResetChat'].forEach((s) => { const el = $(s); if (el) el.disabled = busy; });
  const st = $('#agentStatus');
  if (st) st.innerHTML = busy ? '<span class="spinner" aria-hidden="true"></span> El agente está trabajando… puede tardar unos segundos.' : '';
  const badge = $('#agentBadge');
  if (badge) badge.textContent = busy ? 'Agente trabajando…' : 'Agente';
}

async function runAnalysis() {
  if (agentBusy) return;
  agentBusy = true; refreshAgentControls();
  try {
    const res = await api('/api/agent/analyze', { method: 'POST' });
    app = res.state; setTab('agente'); renderAll();
    showToast('El agente terminó el análisis.');
  } catch (err) {
    showToast(err.message, 'error');
    setTab('agente');
    const st = $('#agentStatus'); if (st) st.textContent = `No se pudo obtener el análisis: ${err.message}`;
  } finally {
    agentBusy = false; refreshAgentControls(); renderChat();
  }
}

async function sendChat(e) {
  e.preventDefault();
  if (agentBusy) return;
  const input = $('#chatInput');
  const text = input.value.trim();
  if (!text) { showToast('Escribí una pregunta para el agente.', 'error'); return; }
  agentBusy = true; refreshAgentControls();
  try {
    const res = await api('/api/agent/chat', { method: 'POST', body: JSON.stringify({ text }) });
    app = res.state; input.value = ''; renderAll();
  } catch (err) {
    showToast(err.message, 'error');
    const st = $('#agentStatus'); if (st) st.textContent = `No se pudo enviar: ${err.message}`;
  } finally {
    agentBusy = false; refreshAgentControls();
  }
}

async function resetChat() {
  if (agentBusy) return;
  try {
    const res = await api('/api/agent/reset', { method: 'POST' });
    app = res.state; renderAll(); showToast('Conversación nueva.');
  } catch (err) { showToast(err.message, 'error'); }
}

// ───────────────────────── render global ─────────────────────────
function renderAll() {
  if (!app) return;
  renderHome();
  renderAnthro();
  renderPerf();
  renderNutri();
  renderScreener();
  renderEvo();
  renderChat();
  refreshAgentControls();
}

function setDefaultDates() {
  const t = todayLocal();
  ['aDate', 'pfDate', 'nDate', 'iDate'].forEach((id) => { const el = document.getElementById(id); if (el && !el.value) el.value = t; });
}

// ───────────────────────── eventos ─────────────────────────
function wireEvents() {
  $$('.tab-btn').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
  document.addEventListener('click', async (e) => {
    const goto = e.target.closest('[data-goto]');
    if (goto) { setTab(goto.dataset.goto); return; }
    const viewA = e.target.closest('[data-anthro-view]');
    if (viewA) { selectedAnthroId = viewA.dataset.anthroView; renderAnthro(); window.scrollTo?.({ top: 0 }); $('#anthroResult')?.scrollIntoView?.({ block: 'start' }); return; }
    const viewP = e.target.closest('[data-perf-view]');
    if (viewP) { selectedPerfId = viewP.dataset.perfView; renderPerf(); $('#perfResult')?.scrollIntoView?.({ block: 'start' }); return; }
    const viewN = e.target.closest('[data-nutri-view]');
    if (viewN) { selectedNutriId = viewN.dataset.nutriView; renderNutri(); $('#nutriResult')?.scrollIntoView?.({ block: 'start' }); return; }
    const del = (attr, label) => {
      const btn = e.target.closest(`[${attr}]`);
      if (!btn) return null;
      if (!window.confirm(`¿Eliminar ${label}?`)) return undefined;
      return btn.getAttribute(attr);
    };
    let id = del('data-anthro-del', 'esta medición antropométrica');
    if (id) { try { const res = await api(`/api/anthro/${id}`, { method: 'DELETE' }); app = res.state; if (selectedAnthroId === id) selectedAnthroId = null; renderAll(); showToast('Medición eliminada.'); } catch (err) { showToast(err.message, 'error'); } return; }
    id = del('data-perf-del', 'esta evaluación de rendimiento');
    if (id) { try { const res = await api(`/api/perf/${id}`, { method: 'DELETE' }); app = res.state; if (selectedPerfId === id) selectedPerfId = null; renderAll(); showToast('Evaluación eliminada.'); } catch (err) { showToast(err.message, 'error'); } return; }
    id = del('data-nutri-del', 'esta evaluación nutricional');
    if (id) { try { const res = await api(`/api/nutrition/${id}`, { method: 'DELETE' }); app = res.state; if (selectedNutriId === id) selectedNutriId = null; renderAll(); showToast('Evaluación eliminada.'); } catch (err) { showToast(err.message, 'error'); } return; }
    id = del('data-intake-del', 'este registro de seguimiento');
    if (id) { try { const res = await api(`/api/intake/${id}`, { method: 'DELETE' }); app = res.state; renderAll(); showToast('Registro eliminado.'); } catch (err) { showToast(err.message, 'error'); } return; }
  });

  $('#formProfile').addEventListener('submit', saveProfile);
  $('#formAnthro').addEventListener('submit', submitAnthro);
  $('#formPerf').addEventListener('submit', submitPerf);
  $('#btnAddOneRm').addEventListener('click', () => addOneRmRow());
  $('#formNutrition').addEventListener('submit', submitNutrition);
  $('#formIntake').addEventListener('submit', submitIntake);
  $('#btnSaveScreener').addEventListener('click', saveScreener);
  $('#btnAnalyzeTop').addEventListener('click', runAnalysis);
  $('#btnAnalyzeAgent').addEventListener('click', runAnalysis);
  $('#formChat').addEventListener('submit', sendChat);
  $('#btnResetChat').addEventListener('click', resetChat);
  $('#evoMetric').addEventListener('change', (e) => { selectedEvo = e.target.value; try { sessionStorage.setItem('md_evo', selectedEvo); } catch { /* noop */ } renderEvo(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      try { sessionStorage.setItem('md_tab', currentTab); sessionStorage.setItem('md_evo', selectedEvo); } catch { /* noop */ }
    }
  });
  // UX: auto-set de ajuste sugerido al cambiar objetivo en el form de nutrición
  $('#nGoal').addEventListener('change', () => {
    const map = { recomp: 5, deficit: 20, maintenance: 0, surplus: 10 };
    if ($('#nAdjust').value === '') $('#nAdjust').placeholder = `Por defecto: ${map[$('#nGoal').value]}%`;
  });
}

// ───────────────────────── init ─────────────────────────
async function init() {
  initTheme();
  wireEvents();
  renderScreenerStatic();
  addOneRmRow();
  setDefaultDates();
  try {
    const res = await api('/api/state');
    app = res.state;
  } catch (err) {
    showToast('No se pudieron cargar los datos: ' + err.message, 'error');
    app = { profile: {}, screener: {}, anthro: [], perf: [], nutrition: [], intakeLogs: [], chat: { messages: [] }, screenerFlags: [] };
  }
  fillProfileForm();
  const savedTab = (() => { try { return sessionStorage.getItem('md_tab'); } catch { return null; } })();
  const savedEvo = (() => { try { return sessionStorage.getItem('md_evo'); } catch { return null; } })();
  if (savedEvo && EVO_METRICS[savedEvo]) { selectedEvo = savedEvo; $('#evoMetric').value = savedEvo; }
  renderAll();
  setTab(savedTab && document.querySelector(`.tab-btn[data-tab="${savedTab}"]`) ? savedTab : 'inicio');
}

window.addEventListener('DOMContentLoaded', init);
