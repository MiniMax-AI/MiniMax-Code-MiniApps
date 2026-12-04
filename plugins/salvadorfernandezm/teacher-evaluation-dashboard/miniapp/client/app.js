/**
 * Sistema de análisis de la Evaluación Docente — cliente del Mini App.
 *
 * El servicio Node expone el conjunto de evaluaciones ya normalizado; este
 * módulo aplica los filtros cruzados y calcula cada corte en el navegador para
 * que la interacción sea inmediata.
 */

const SCALE_MIN = 0;
const SCALE_MAX = 10;
const VIEW_STATE_KEY = 'evaluacion-docente:view-state:v1';

const state = {
  dataset: null,
  filters: { term: 'all', specialty: 'all', teacher: 'all', item: 'all', text: '' },
  theme: 'auto',
  period: '',
  currentLabel: 'Promedio',
  periodTyped: '',
};

const elements = {
  sourceSummary: document.getElementById('source-summary'),
  periodInput: document.getElementById('period-input'),
  periodHint: document.getElementById('period-hint'),
  errorBanner: document.getElementById('error-banner'),
  errorMessage: document.getElementById('error-message'),
  retryButton: document.getElementById('retry-button'),
  loading: document.getElementById('loading'),
  dashboard: document.getElementById('dashboard'),
  dashboardContent: document.getElementById('dashboard-content'),
  emptyState: document.getElementById('empty-state'),
  filterTerm: document.getElementById('filter-term'),
  filterSpecialty: document.getElementById('filter-specialty'),
  filterTeacher: document.getElementById('filter-teacher'),
  filterItem: document.getElementById('filter-item'),
  filterText: document.getElementById('filter-text'),
  clearFilters: document.getElementById('clear-filters'),
  activeFilters: document.getElementById('active-filters'),
  kpiCurrent: document.getElementById('kpi-current'),
  kpiCurrentLabel: document.getElementById('kpi-current-label'),
  kpiCurrentDetail: document.getElementById('kpi-current-detail'),
  kpiDelta: document.getElementById('kpi-delta'),
  kpiDeltaDetail: document.getElementById('kpi-delta-detail'),
  kpiParticipation: document.getElementById('kpi-participation'),
  kpiParticipationDetail: document.getElementById('kpi-participation-detail'),
  kpiComments: document.getElementById('kpi-comments'),
  kpiCommentsDetail: document.getElementById('kpi-comments-detail'),
  chartTeachers: document.getElementById('chart-teachers'),
  chartTerms: document.getElementById('chart-terms'),
  chartSpecialties: document.getElementById('chart-specialties'),
  chartItems: document.getElementById('chart-items'),
  heatmap: document.getElementById('heatmap'),
  heatmapCaption: document.getElementById('heatmap-caption'),
  hintTeachers: document.getElementById('hint-teachers'),
  hintItems: document.getElementById('hint-items'),
  matrixScaleMin: document.getElementById('matrix-scale-min'),
  matrixScaleMax: document.getElementById('matrix-scale-max'),
  commentsList: document.getElementById('comments-list'),
  dataNotes: document.getElementById('data-notes'),
  methodNotes: document.getElementById('method-notes'),
  fileInput: document.getElementById('file-input'),
  downloadTemplate: document.getElementById('download-template'),
  resetData: document.getElementById('reset-data'),
  themeToggle: document.getElementById('theme-toggle'),
  dialog: document.getElementById('course-dialog'),
  dialogTitle: document.getElementById('dialog-title'),
  dialogSubtitle: document.getElementById('dialog-subtitle'),
  dialogBody: document.getElementById('dialog-body'),
  dialogClose: document.getElementById('dialog-close'),
  toast: document.getElementById('toast'),
};

/* ---------------------------------------------------------------- utilities */

const numberFormat = new Intl.NumberFormat('es-MX', { maximumFractionDigits: 2 });

/**
 * @param {number | null} value
 * @param {number} [digits]
 * @returns {string}
 */
function formatScore(value, digits = 2) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return value.toFixed(digits);
}

/**
 * @param {number | null} value
 * @returns {string}
 */
function formatDelta(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const sign = value > 0 ? '+' : '';
  return `${sign}${value.toFixed(2)}`;
}

/**
 * @param {number[]} values
 * @returns {number | null}
 */
function mean(values) {
  if (!values.length) return null;
  return values.reduce((total, value) => total + value, 0) / values.length;
}

/**
 * @param {string} text
 * @returns {string}
 */
function normalizeText(text) {
  return String(text ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/**
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

/**
 * @param {string} name
 * @param {Record<string, string | number> | null} attributes
 * @param {Element[]} [children]
 * @returns {SVGElement}
 */
function svgElement(name, attributes = null, children = []) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', name);
  if (attributes) {
    for (const [key, value] of Object.entries(attributes)) {
      node.setAttribute(key, String(value));
    }
  }
  for (const child of children) node.appendChild(child);
  return node;
}

/**
 * @param {string} value
 * @returns {number[]}
 */
function parseColor(value) {
  const hex = value.trim();
  if (hex.startsWith('#')) {
    const full = hex.length === 4
      ? hex
          .slice(1)
          .split('')
          .map((character) => character + character)
          .join('')
      : hex.slice(1);
    return [
      Number.parseInt(full.slice(0, 2), 16),
      Number.parseInt(full.slice(2, 4), 16),
      Number.parseInt(full.slice(4, 6), 16),
    ];
  }
  const match = hex.match(/rgba?\(([^)]+)\)/);
  if (match) {
    const parts = match[1].split(',').map((part) => Number.parseFloat(part.trim()));
    return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
  }
  return [0, 0, 0];
}

/**
 * @param {number[]} low
 * @param {number[]} high
 * @param {number} ratio
 * @returns {string}
 */
function mixColor(low, high, ratio) {
  const channel = (index) => Math.round(low[index] + (high[index] - low[index]) * ratio);
  return `rgb(${channel(0)}, ${channel(1)}, ${channel(2)})`;
}

/**
 * @param {string} color
 * @returns {string}
 */
function readableTextOn(color) {
  const [red, green, blue] = parseColor(color);
  const luminance = (0.299 * red + 0.587 * green + 0.114 * blue) / 255;
  return luminance > 0.6 ? '#171717' : '#ffffff';
}

/**
 * @param {string} message
 * @param {number} [duration]
 */
function showToast(message, duration = 4000) {
  elements.toast.textContent = message;
  elements.toast.hidden = false;
  window.clearTimeout(showToast.timer);
  showToast.timer = window.setTimeout(() => {
    elements.toast.hidden = true;
  }, duration);
}

/* ------------------------------------------------------------ data loading */

async function requestJson(url, options = {}) {
  const response = await fetch(url, options);
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(
      payload?.message ?? `La solicitud falló con el estado ${response.status}.`,
    );
    error.details = payload?.details ?? [];
    throw error;
  }
  return payload;
}

async function loadDataset() {
  elements.loading.hidden = false;
  elements.dashboard.hidden = true;
  elements.errorBanner.hidden = true;
  try {
    const dataset = await requestJson('/api/dataset');
    state.dataset = dataset;
    elements.loading.hidden = true;
    elements.dashboard.hidden = false;
    syncPeriodInput(dataset);
    applyPeriodLabels(dataset);
    elements.sourceSummary.textContent = describeSource(dataset);
    populateFilters(dataset);
    render();
  } catch (error) {
    elements.loading.hidden = true;
    elements.dashboard.hidden = true;
    elements.errorMessage.textContent = `No se pudieron cargar las evaluaciones: ${error.message}`;
    elements.errorBanner.hidden = false;
  }
}

/**
 * @param {object} dataset
 * @returns {string}
 */
function describeSource(dataset) {
  const meta = dataset.meta;
  return [
    `Fuente: ${meta.sourceLabel ?? meta.sourceFile}`,
    `${meta.courses} cursos`,
    `${meta.teachers} docentes`,
    `${meta.records} evaluaciones (${meta.courses} × ${meta.items} reactivos)`,
    `${meta.comments} comentarios`,
    state.period ? `periodo ${state.period}` : 'periodo actual',
  ].join(' · ');
}

/**
 * Show the period of the loaded file wherever the interface mentions it.
 * @param {object} dataset
 */
function applyPeriodLabels(dataset) {
  const meta = dataset.meta ?? {};
  const period = meta.evaluationPeriod || state.periodTyped.trim();
  const label = period ? `Promedio ${period}` : meta.currentLabel || 'Promedio';
  elements.kpiCurrentLabel.textContent = label;
  elements.hintTeachers.textContent =
    `${label} de los reactivos evaluados; la marca indica el promedio histórico del docente ` +
    'y la cifra de la derecha, la participación de sus alumnos.';
  elements.hintItems.textContent =
    `Perfil del instrumento de ${meta.items ?? 17} reactivos: ${label} frente al histórico.`;
  elements.heatmapCaption.textContent = `${label} de cada reactivo en cada curso seleccionado`;
  state.period = period;
  state.currentLabel = label;
}

/**
 * Show the period of the loaded file, unless the user has renamed it.
 * @param {object} dataset
 */
function syncPeriodInput(dataset) {
  const meta = dataset.meta ?? {};
  const filePeriod = (meta.evaluationPeriod || '').trim();
  if (filePeriod) {
    elements.periodInput.value = filePeriod;
    elements.periodInput.disabled = true;
    if (elements.periodHint) {
      elements.periodHint.textContent = 'El archivo ya nombra el período';
    }
  } else {
    elements.periodInput.value = state.periodTyped;
    elements.periodInput.disabled = false;
    if (elements.periodHint) {
      elements.periodHint.textContent = 'Solo renombra las etiquetas del tablero';
    }
  }
  elements.periodInput.placeholder = 'sin período';
}

/**
 * Groups of the selection, counted per (curso, docente).
 *
 * A course can be split between several teachers, each one with their own
 * group of students, so participation is counted per group and not per course.
 *
 * @param {object[]} records
 * @returns {{ course: string, teacher: string, participants: number, convened: number, percent: number | null, declared: number | null }[]}
 */
function participationGroups(records) {
  const dataset = state.dataset;
  const groups = new Map();
  for (const record of records) {
    const key = `${record.course}\u0000${record.teacher}`;
    if (groups.has(key)) continue;
    const course = dataset.courses.find((entry) => entry.id === record.course);
    const group = course?.groups.find(
      (entry) => (entry.teacher || '(sin docente)') === (record.teacher || '(sin docente)'),
    );
    groups.set(key, {
      course: record.course,
      teacher: record.teacher,
      participants: group?.participants ?? record.participants,
      convened: group?.convened ?? record.convened,
      percent: group?.participationPercent ?? null,
      declared: group?.participationPercentDeclared ?? null,
    });
  }
  return [...groups.values()];
}

/**
 * Participation of a set of groups, weighted by the number of summoned students.
 * @param {{ participants: number, convened: number, percent: number | null }[]} groups
 * @returns {number | null}
 */
function weightedParticipation(groups) {
  const usable = groups.filter((group) => group.percent !== null && group.convened > 0);
  if (usable.length === 0) {
    const participants = groups.reduce((total, group) => total + group.participants, 0);
    const convened = groups.reduce((total, group) => total + group.convened, 0);
    return convened > 0 ? (participants / convened) * 100 : null;
  }
  const denominator = usable.reduce((total, group) => total + group.convened, 0);
  const numerator = usable.reduce((total, group) => total + group.percent * group.convened, 0);
  return denominator > 0 ? numerator / denominator : null;
}

/* ----------------------------------------------------------------- filters */

function populateFilters(dataset) {
  const terms = [...new Set(dataset.courses.map((course) => course.term))].sort((left, right) =>
    left.localeCompare(right, 'es'),
  );
  const specialties = [...new Set(dataset.courses.map((course) => course.specialty))].sort((left, right) =>
    left.localeCompare(right, 'es'),
  );

  fillSelect(elements.filterTerm, 'Todos los períodos', terms, (value) => value);
  fillSelect(elements.filterSpecialty, 'Todas las maestrías', specialties, (value) => value);
  fillSelect(
    elements.filterTeacher,
    'Todos los docentes',
    dataset.teachers,
    (value) => value,
  );
  fillSelect(
    elements.filterItem,
    'Los 17 reactivos',
    dataset.items.map((item) => ({ value: String(item.id), label: `${item.id}. ${item.text}` })),
    (option) => option.value,
  );
}

/**
 * @param {HTMLSelectElement} select
 * @param {string} allLabel
 * @param {Array<{ value: string, label: string } | string>} options
 * @param {(option: any) => string} valueOf
 */
function fillSelect(select, allLabel, options, valueOf) {
  const previous = select.value;
  select.replaceChildren();
  const all = document.createElement('option');
  all.value = 'all';
  all.textContent = allLabel;
  select.appendChild(all);
  for (const option of options) {
    const element = document.createElement('option');
    element.value = valueOf(option);
    element.textContent = typeof option === 'string' ? option : option.label;
    select.appendChild(element);
  }
  select.value = [...select.options].some((option) => option.value === previous) ? previous : 'all';
}

/**
 * @returns {object[]}
 */
function filteredRecords() {
  const dataset = state.dataset;
  if (!dataset) return [];
  const text = normalizeText(state.filters.text);
  return dataset.records.filter((record) => {
    if (state.filters.term !== 'all' && record.term !== state.filters.term) return false;
    if (state.filters.item !== 'all' && String(record.item) !== state.filters.item) return false;
    const course = dataset.courses.find((entry) => entry.id === record.course);
    if (!course) return false;
    if (state.filters.specialty !== 'all' && course.specialty !== state.filters.specialty) return false;
    if (state.filters.teacher !== 'all' && record.teacher !== state.filters.teacher) return false;
    if (text) {
      const haystack = normalizeText(
        [
          record.teacher,
          record.course,
          course.subject,
          course.program,
          course.specialty,
          record.term,
          record.comments.join(' '),
        ].join(' '),
      );
      if (!haystack.includes(text)) return false;
    }
    return true;
  });
}

/* ------------------------------------------------------------- aggregation */

/**
 * @param {object[]} records
 * @returns {object}
 */
function summarize(records) {
  const withHistory = records.filter((record) => record.historical !== null);
  const historicalValues = withHistory.map((record) => record.historical);
  const currentWithHistory = withHistory.map((record) => record.current);
  return {
    count: records.length,
    current: mean(records.map((record) => record.current)),
    historical: mean(historicalValues),
    historicalCount: withHistory.length,
    delta:
      withHistory.length === 0
        ? null
        : mean(currentWithHistory) - mean(historicalValues),
  };
}

/**
 * @param {object[]} records
 * @param {(record: object) => string} keyOf
 * @returns {Map<string, object[]>}
 */
function groupBy(records, keyOf) {
  const groups = new Map();
  for (const record of records) {
    const key = keyOf(record);
    const list = groups.get(key);
    if (list) list.push(record);
    else groups.set(key, [record]);
  }
  return groups;
}

/* ------------------------------------------------------------------ render */

function render() {
  if (!state.dataset) return;
  const records = filteredRecords();
  renderChips();
  elements.dashboard.hidden = false;

  if (records.length === 0) {
    elements.dashboardContent.hidden = true;
    elements.emptyState.hidden = false;
    return;
  }

  elements.dashboardContent.hidden = false;
  elements.emptyState.hidden = true;

  renderKpis(records);
  renderTeacherChart(records);
  renderGroupChart(elements.chartTerms, groupBy(records, (record) => record.term), 'Período');
  renderGroupChart(
    elements.chartSpecialties,
    groupBy(records, (record) => courseOf(record.course).specialty),
    'Maestría',
  );
  renderItemChart(records);
  renderHeatmap(records);
  renderComments(records);
  renderNotes(records);
  renderMethod();
}

function renderChips() {
  const chips = [];
  const labels = {
    term: 'Período',
    specialty: 'Maestría',
    teacher: 'Docente',
    item: 'Reactivo',
  };
  for (const [key, label] of Object.entries(labels)) {
    if (state.filters[key] === 'all') continue;
    chips.push({ key, label, value: state.filters[key] });
  }
  if (state.filters.text.trim()) {
    chips.push({ key: 'text', label: 'Búsqueda', value: state.filters.text.trim() });
  }

  elements.activeFilters.replaceChildren();
  for (const chip of chips) {
    const element = document.createElement('span');
    element.className = 'chip';
    const text = document.createElement('span');
    text.textContent = `${chip.label}: ${chip.value}`;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.setAttribute('aria-label', `Quitar el filtro ${chip.label}`);
    remove.textContent = '×';
    remove.addEventListener('click', () => {
      state.filters[chip.key] = chip.key === 'text' ? '' : 'all';
      syncFilterControls();
      render();
      saveViewState();
    });
    element.append(text, remove);
    elements.activeFilters.appendChild(element);
  }
}

/**
 * @param {object[]} records
 */
function renderKpis(records) {
  const summary = summarize(records);
  elements.kpiCurrent.textContent = formatScore(summary.current);
  elements.kpiCurrentDetail.textContent =
    `Media de ${numberFormat.format(summary.count)} evaluaciones` +
    (state.period ? ` ${state.period}` : '');

  elements.kpiDelta.textContent = formatDelta(summary.delta);
  elements.kpiDelta.classList.toggle('kpi__value--up', summary.delta !== null && summary.delta > 0);
  elements.kpiDelta.classList.toggle('kpi__value--down', summary.delta !== null && summary.delta < 0);
  if (summary.historicalCount === 0) {
    elements.kpiDeltaDetail.textContent = 'Ningún registro de la selección tiene línea base histórica.';
  } else {
    elements.kpiDeltaDetail.textContent = `${formatScore(summary.current)} frente a ${formatScore(
      summary.historical,
    )} histórico en ${numberFormat.format(summary.historicalCount)} registros con base.`;
  }

  const courseIds = [...new Set(records.map((record) => record.course))];
  const courses = courseIds.map((courseId) => courseOf(courseId));
  const groups = participationGroups(records);
  const participants = groups.reduce((total, group) => total + group.participants, 0);
  const convened = groups.reduce((total, group) => total + group.convened, 0);
  const rate = weightedParticipation(groups);
  elements.kpiParticipation.textContent = rate === null ? '—' : `${rate.toFixed(1)} %`;
  const mixed = courses.filter((course) => !course.participationStable);
  const split = groups.length > courses.length;
  elements.kpiParticipationDetail.textContent =
    `${numberFormat.format(participants)} de ${numberFormat.format(convened)} convocados en ` +
    `${numberFormat.format(courses.length)} cursos` +
    (split ? ` · ${numberFormat.format(groups.length)} grupos de docente` : '') +
    (mixed.length > 0 ? ` · ${mixed.length} con participación mixta` : '');

  const comments = records.flatMap((record) => record.comments);
  elements.kpiComments.textContent = numberFormat.format(comments.length);
  const coursesWithComments = new Set(
    records.filter((record) => record.comments.length > 0).map((record) => record.course),
  );
  elements.kpiCommentsDetail.textContent =
    comments.length === 0
      ? 'Sin comentarios libres en la selección.'
      : `En ${numberFormat.format(coursesWithComments.size)} de ${numberFormat.format(
          courses.length,
        )} cursos de la selección.`;
}

/**
 * @param {string} courseId
 * @returns {object}
 */
function courseOf(courseId) {
  return state.dataset.courses.find((course) => course.id === courseId);
}

/**
 * @param {object[]} records
 */
function renderTeacherChart(records) {
  const groups = groupBy(records, (record) => record.teacher);
  const groupsByTeacher = new Map();
  for (const group of participationGroups(records)) {
    const list = groupsByTeacher.get(group.teacher) ?? [];
    list.push(group);
    groupsByTeacher.set(group.teacher, list);
  }
  const rows = [...groups.entries()]
    .map(([teacher, teacherRecords]) => ({
      label: teacher,
      summary: summarize(teacherRecords),
      participation: weightedParticipation(groupsByTeacher.get(teacher) ?? []),
    }))
    .sort((left, right) => (right.summary.current ?? 0) - (left.summary.current ?? 0));

  const container = elements.chartTeachers;
  container.replaceChildren();
  if (rows.length === 0) {
    container.appendChild(emptyBlock('Sin docentes en la selección.'));
    return;
  }

  const legend = document.createElement('div');
  legend.className = 'chart__legend';
  legend.append(
    legendItem(state.currentLabel, false),
    legendItem('Promedio histórico', true),
    legendItem('Participación de alumnos', null, true),
    legendItem('Eje ajustado al rango de los valores', null, true),
  );
  container.appendChild(legend);

  const width = 760;
  const labelWidth = 240;
  const valueWidth = 132;
  const rowHeight = 26;
  const height = rows.length * rowHeight + 34;
  const plotWidth = width - labelWidth - valueWidth;
  const values = rows.flatMap((row) => [row.summary.current, row.summary.historical]).filter(
    (value) => value !== null && Number.isFinite(value),
  );
  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const pad = Math.max((rawMax - rawMin) * 0.12, 0.05);
  const domainMin = clamp(rawMin - pad, SCALE_MIN, SCALE_MAX);
  const domainMax = clamp(rawMax + pad, domainMin + 0.1, SCALE_MAX);
  const scale = (value) =>
    labelWidth + ((value - domainMin) / (domainMax - domainMin)) * plotWidth;

  const svg = svgElement('svg', {
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': `Promedio por docente, ${rows.length} docentes`,
  });

  for (const tick of [domainMin, (domainMin + domainMax) / 2, domainMax]) {
    const x = scale(tick);
    svg.appendChild(
      svgElement('line', {
        class: 'chart__grid',
        x1: x,
        x2: x,
        y1: 0,
        y2: height - 24,
      }),
    );
    const label = svgElement('text', {
      class: 'chart__label',
      x,
      y: height - 8,
      'text-anchor': 'middle',
    });
    label.textContent = tick.toFixed(1);
    svg.appendChild(label);
  }

  rows.forEach((row, index) => {
    const y = index * rowHeight + 6;
    const barHeight = 12;

    const name = svgElement('text', {
      class: 'chart__label',
      x: labelWidth - 10,
      y: y + barHeight - 2,
      'text-anchor': 'end',
    });
    name.textContent = row.label.length > 34 ? `${row.label.slice(0, 33)}…` : row.label;
    const title = svgElement('title');
    title.textContent =
      `${row.label}: ${formatScore(row.summary.current)} (${row.summary.count} evaluaciones)` +
      (row.participation !== null ? ` · participación ${row.participation.toFixed(1)} %` : '');
    name.appendChild(title);
    svg.appendChild(name);

    const bar = svgElement('rect', {
      class: 'chart__bar chart__bar--interactive',
      x: labelWidth,
      y,
      width: Math.max(scale(row.summary.current) - labelWidth, 1),
      height: barHeight,
      rx: 3,
    });
    const barTitle = svgElement('title');
    barTitle.textContent = `${row.label}: ${state.currentLabel} ${formatScore(row.summary.current)}`;
    bar.appendChild(barTitle);
    bar.addEventListener('click', () => {
      state.filters.teacher = row.label;
      syncFilterControls();
      render();
      saveViewState();
    });
    svg.appendChild(bar);

    if (row.summary.historical !== null) {
      const markerX = scale(row.summary.historical);
      svg.appendChild(
        svgElement('line', {
          class: 'chart__marker',
          x1: markerX,
          x2: markerX,
          y1: y - 3,
          y2: y + barHeight + 3,
        }),
      );
      const markerTitle = svgElement('title');
      markerTitle.textContent = `Promedio histórico ${formatScore(row.summary.historical)}`;
      svg.appendChild(markerTitle);
    }

    if (row.participation !== null) {
      const participation = svgElement('text', {
        class: 'chart__meta',
        x: width - 76,
        y: y + barHeight - 2,
        'text-anchor': 'end',
      });
      participation.textContent = `${row.participation.toFixed(0)} %`;
      const participationTitle = svgElement('title');
      participationTitle.textContent = `Participación de alumnos: ${row.participation.toFixed(1)} %`;
      participation.appendChild(participationTitle);
      svg.appendChild(participation);
    }

    const value = svgElement('text', {
      class: 'chart__value',
      x: width - 8,
      y: y + barHeight - 2,
      'text-anchor': 'end',
    });
    value.textContent = formatScore(row.summary.current);
    svg.appendChild(value);
  });

  container.appendChild(svg);
}

/**
 * @param {object[]} records
 * @param {Map<string, object[]>} groups
 * @param {string} label
 */
function renderGroupChart(container, groups, label) {
  container.replaceChildren();
  const rows = [...groups.entries()]
    .map(([name, groupRecords]) => ({ name, summary: summarize(groupRecords) }))
    .sort((left, right) => (right.summary.current ?? 0) - (left.summary.current ?? 0));

  if (rows.length === 0) {
    container.appendChild(emptyBlock(`Sin ${label.toLowerCase()} en la selección.`));
    return;
  }

  const legend = document.createElement('div');
  legend.className = 'chart__legend';
  legend.append(legendItem(state.currentLabel, false), legendItem('Promedio histórico', true));
  container.appendChild(legend);

  const width = 760;
  const height = 250;
  const padding = { top: 16, right: 16, bottom: 52, left: 46 };
  const plotWidth = width - padding.left - padding.right;
  const plotHeight = height - padding.top - padding.bottom;

  const values = rows
    .flatMap((row) => [row.summary.current, row.summary.historical])
    .filter((value) => value !== null && Number.isFinite(value));
  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const pad = Math.max((rawMax - rawMin) * 0.2, 0.1);
  const domainMin = clamp(rawMin - pad, SCALE_MIN, SCALE_MAX);
  const domainMax = clamp(rawMax + pad, domainMin + 0.2, SCALE_MAX);
  const yScale = (value) =>
    padding.top + plotHeight - ((value - domainMin) / (domainMax - domainMin)) * plotHeight;

  const svg = svgElement('svg', {
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': `Comparación por ${label.toLowerCase()}`,
  });

  for (const tick of [domainMin, (domainMin + domainMax) / 2, domainMax]) {
    const y = yScale(tick);
    svg.appendChild(
      svgElement('line', { class: 'chart__grid', x1: padding.left, x2: width - padding.right, y1: y, y2: y }),
    );
    const labelNode = svgElement('text', {
      class: 'chart__label',
      x: padding.left - 8,
      y: y + 4,
      'text-anchor': 'end',
    });
    labelNode.textContent = tick.toFixed(1);
    svg.appendChild(labelNode);
  }

  const groupWidth = plotWidth / rows.length;
  const barWidth = Math.min(34, groupWidth / 3);

  rows.forEach((row, index) => {
    const center = padding.left + groupWidth * index + groupWidth / 2;
    const currentX = center - barWidth - 3;
    const historicalX = center + 3;

    const currentBar = svgElement('rect', {
      class: 'chart__bar',
      x: currentX,
      y: yScale(row.summary.current),
      width: barWidth,
      height: Math.max(padding.top + plotHeight - yScale(row.summary.current), 1),
      rx: 3,
    });
    const title = svgElement('title');
    title.textContent = `${row.name}: ${state.currentLabel} ${formatScore(row.summary.current)} (${row.summary.count} evaluaciones)`;
    currentBar.appendChild(title);
    svg.appendChild(currentBar);

    if (row.summary.historical !== null) {
      const historicalBar = svgElement('rect', {
        class: 'chart__bar chart__bar--historical',
        x: historicalX,
        y: yScale(row.summary.historical),
        width: barWidth,
        height: Math.max(padding.top + plotHeight - yScale(row.summary.historical), 1),
        rx: 3,
      });
      const historicalTitle = svgElement('title');
      historicalTitle.textContent = `${row.name}: histórico ${formatScore(row.summary.historical)}`;
      historicalBar.appendChild(historicalTitle);
      svg.appendChild(historicalBar);
    }

    const currentValue = svgElement('text', {
      class: 'chart__value',
      x: currentX + barWidth / 2,
      y: yScale(row.summary.current) - 6,
      'text-anchor': 'middle',
    });
    currentValue.textContent = formatScore(row.summary.current, 1);
    svg.appendChild(currentValue);

    const name = svgElement('text', {
      class: 'chart__label',
      x: center,
      y: height - 30,
      'text-anchor': 'middle',
    });
    name.textContent = row.name.length > 22 ? `${row.name.slice(0, 21)}…` : row.name;
    const nameTitle = svgElement('title');
    nameTitle.textContent = row.name;
    name.appendChild(nameTitle);
    svg.appendChild(name);

    const count = svgElement('text', {
      class: 'chart__label',
      x: center,
      y: height - 14,
      'text-anchor': 'middle',
    });
    count.textContent = `${row.summary.count} eval.`;
    svg.appendChild(count);
  });

  svg.appendChild(
    svgElement('line', {
      class: 'chart__axis',
      x1: padding.left,
      x2: width - padding.right,
      y1: padding.top + plotHeight,
      y2: padding.top + plotHeight,
    }),
  );

  container.appendChild(svg);
}

/**
 * @param {object[]} records
 */
function renderItemChart(records) {
  const container = elements.chartItems;
  container.replaceChildren();
  const groups = groupBy(records, (record) => String(record.item));
  const rows = [...groups.entries()]
    .map(([item, itemRecords]) => ({ item: Number(item), summary: summarize(itemRecords) }))
    .sort((left, right) => left.item - right.item);

  if (rows.length === 0) {
    container.appendChild(emptyBlock('Sin reactivos en la selección.'));
    return;
  }

  const legend = document.createElement('div');
  legend.className = 'chart__legend';
  legend.append(legendItem(state.currentLabel, false), legendItem('Promedio histórico', true));
  container.appendChild(legend);

  const width = 900;
  const height = 300;
  const padding = { top: 18, right: 16, bottom: 56, left: 46 };
  const plotWidth = width - padding.left - padding.right;
  const plotHeight = height - padding.top - padding.bottom;

  const values = rows
    .flatMap((row) => [row.summary.current, row.summary.historical])
    .filter((value) => value !== null && Number.isFinite(value));
  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const pad = Math.max((rawMax - rawMin) * 0.25, 0.15);
  const domainMin = clamp(rawMin - pad, SCALE_MIN, SCALE_MAX);
  const domainMax = clamp(rawMax + pad, domainMin + 0.25, SCALE_MAX);
  const yScale = (value) =>
    padding.top + plotHeight - ((value - domainMin) / (domainMax - domainMin)) * plotHeight;

  const svg = svgElement('svg', {
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': 'Promedio por reactivo del instrumento',
  });

  for (const tick of [domainMin, (domainMin + domainMax) / 2, domainMax]) {
    const y = yScale(tick);
    svg.appendChild(
      svgElement('line', { class: 'chart__grid', x1: padding.left, x2: width - padding.right, y1: y, y2: y }),
    );
    const labelNode = svgElement('text', {
      class: 'chart__label',
      x: padding.left - 8,
      y: y + 4,
      'text-anchor': 'end',
    });
    labelNode.textContent = tick.toFixed(1);
    svg.appendChild(labelNode);
  }

  const groupWidth = plotWidth / rows.length;
  const barWidth = Math.max(Math.min(groupWidth / 3.2, 26), 5);

  rows.forEach((row, index) => {
    const center = padding.left + groupWidth * index + groupWidth / 2;
    const currentX = center - barWidth - 1.5;
    const historicalX = center + 1.5;
    const itemText = state.dataset.items.find((item) => item.id === row.item)?.text ?? '';

    const currentBar = svgElement('rect', {
      class: 'chart__bar',
      x: currentX,
      y: yScale(row.summary.current),
      width: barWidth,
      height: Math.max(padding.top + plotHeight - yScale(row.summary.current), 1),
      rx: 2,
    });
    const title = svgElement('title');
    title.textContent = `Reactivo ${row.item}: ${itemText} — ${state.currentLabel} ${formatScore(row.summary.current)}`;
    currentBar.appendChild(title);
    svg.appendChild(currentBar);

    if (row.summary.historical !== null) {
      const historicalBar = svgElement('rect', {
        class: 'chart__bar chart__bar--historical',
        x: historicalX,
        y: yScale(row.summary.historical),
        width: barWidth,
        height: Math.max(padding.top + plotHeight - yScale(row.summary.historical), 1),
        rx: 2,
      });
      const historicalTitle = svgElement('title');
      historicalTitle.textContent = `Reactivo ${row.item}: histórico ${formatScore(row.summary.historical)}`;
      historicalBar.appendChild(historicalTitle);
      svg.appendChild(historicalBar);
    }

    const labelNode = svgElement('text', {
      class: 'chart__label',
      x: center,
      y: height - 34,
      'text-anchor': 'middle',
    });
    labelNode.textContent = String(row.item);
    svg.appendChild(labelNode);

    const labelTitle = svgElement('title');
    labelTitle.textContent = `${row.item}. ${itemText}`;
    labelNode.appendChild(labelTitle);
  });

  svg.appendChild(
    svgElement('line', {
      class: 'chart__axis',
      x1: padding.left,
      x2: width - padding.right,
      y1: padding.top + plotHeight,
      y2: padding.top + plotHeight,
    }),
  );

  container.appendChild(svg);
}

/**
 * @param {object[]} records
 */
function renderHeatmap(records) {
  const dataset = state.dataset;
  const table = elements.heatmap;
  table.replaceChildren();

  const courses = [...new Set(records.map((record) => record.course))]
    .map((courseId) => courseOf(courseId))
    .sort((left, right) => left.id.localeCompare(right.id));
  const items = dataset.items;
  const values = records.map((record) => record.current);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const styles = getComputedStyle(document.documentElement);
  const low = parseColor(styles.getPropertyValue('--chart-scale-low'));
  const high = parseColor(styles.getPropertyValue('--chart-scale-high'));

  const head = document.createElement('thead');
  const headRow = document.createElement('tr');
  const corner = document.createElement('th');
  corner.scope = 'col';
  corner.textContent = 'Curso';
  headRow.appendChild(corner);
  for (const item of items) {
    const cell = document.createElement('th');
    cell.scope = 'col';
    cell.textContent = String(item.id);
    const title = document.createElement('span');
    title.className = 'visually-hidden';
    title.textContent = item.text;
    cell.appendChild(title);
    headRow.appendChild(cell);
  }
  head.appendChild(headRow);
  table.appendChild(head);

  const body = document.createElement('tbody');
  for (const course of courses) {
    const row = document.createElement('tr');
    const rowHeader = document.createElement('th');
    rowHeader.scope = 'row';
    rowHeader.textContent = `${course.id} · ${course.teacher}`;
    rowHeader.title = `${course.id} · ${course.subject}`;
    row.appendChild(rowHeader);

    for (const item of items) {
      const record = records.find(
        (entry) => entry.course === course.id && entry.item === item.id,
      );
      const cell = document.createElement('td');
      if (!record) {
        cell.textContent = '·';
        cell.setAttribute('aria-label', `${course.id}, reactivo ${item.id}: sin datos`);
      } else {
        const ratio = max === min ? 0.5 : (record.current - min) / (max - min);
        const background = mixColor(low, high, ratio);
        cell.style.background = background;
        cell.style.color = readableTextOn(background);
        cell.textContent = record.current.toFixed(1);
        const label = document.createElement('span');
        label.className = 'visually-hidden';
        label.textContent = `Promedio ${record.current.toFixed(2)}`;
        cell.appendChild(label);
        cell.setAttribute(
          'aria-label',
          `${course.id}, reactivo ${item.id}: promedio ${record.current.toFixed(2)}`,
        );
        cell.tabIndex = 0;
        cell.addEventListener('click', () => openCourseDetail(course.id));
        cell.addEventListener('keydown', (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            openCourseDetail(course.id);
          }
        });
      }
      row.appendChild(cell);
    }
    body.appendChild(row);
  }
  table.appendChild(body);

  elements.matrixScaleMin.textContent = formatScore(min, 1);
  elements.matrixScaleMax.textContent = formatScore(max, 1);
}

/**
 * @param {object[]} records
 */
function renderComments(records) {
  const container = elements.commentsList;
  container.replaceChildren();
  const comments = records.flatMap((record) =>
    record.comments.map((text) => ({ text, record })),
  );

  if (comments.length === 0) {
    container.appendChild(emptyBlock('No hay comentarios libres en la selección actual.'));
    return;
  }

  for (const comment of comments) {
    const course = courseOf(comment.record.course);
    const element = document.createElement('article');
    element.className = 'comment';

    const meta = document.createElement('div');
    meta.className = 'comment__meta';
    const tag = document.createElement('span');
    tag.className = 'comment__tag';
    tag.textContent = comment.record.course;
    const teacher = document.createElement('span');
    teacher.textContent = course?.teacher ?? comment.record.teacher;
    const item = document.createElement('span');
    item.textContent = `Reactivo ${comment.record.item}`;
    const term = document.createElement('span');
    term.textContent = course?.term ?? '';
    meta.append(tag, teacher, item, term);

    const text = document.createElement('p');
    text.className = 'comment__text';
    text.textContent = comment.text;

    element.append(meta, text);
    container.appendChild(element);
  }
}

/**
 * @param {object[]} records
 */
function renderNotes(records) {
  const dataset = state.dataset;
  const list = elements.dataNotes;
  list.replaceChildren();

  const notes = [...dataset.notes];
  const courseIds = [...new Set(records.map((record) => record.course))];
  const withoutHistory = courseIds.filter((courseId) => !courseOf(courseId).historicalAvailable);
  if (withoutHistory.length > 0 && courseIds.length < dataset.courses.length) {
    notes.push({
      id: 'seleccion-sin-historico',
      tone: 'neutral',
      text: `En la selección actual, ${withoutHistory.length} de ${courseIds.length} cursos no tienen línea base histórica (${withoutHistory.join(
        ', ',
      )}).`,
    });
  }

  for (const note of notes) {
    const item = document.createElement('li');
    item.className = note.tone === 'warning' ? 'note note--warning' : 'note';
    const badge = document.createElement('span');
    badge.className = 'note__badge';
    badge.textContent = note.tone === 'warning' ? 'Revisar' : 'Dato';
    const text = document.createElement('span');
    text.textContent = note.text;
    item.append(badge, text);
    list.appendChild(item);
  }
}

function renderMethod() {
  const list = elements.methodNotes;
  list.replaceChildren();
  const entries = [
    [
      state.currentLabel,
      'Media aritmética de los promedios de cada reactivo (uno por curso y reactivo), sin ponderar por número de respuestas.',
    ],
    [
      'Diferencia vs. histórico',
      `Se calcula solo sobre los registros que tienen línea base histórica: ${state.currentLabel} menos el promedio histórico de ese mismo subconjunto.`,
    ],
    [
      'Participación',
      'Se cuenta por grupo de (curso, docente), de modo que un curso dividido entre varios docentes conserva los grupos de alumnos de cada uno; se toma el valor del primer reactivo de cada grupo. Si el archivo trae una columna de participación por docente, ese valor se usa en lugar del calculado.',
    ],
    [
      'Filtros cruzados',
      'Período, maestría, docente, reactivo y búsqueda de texto se aplican a la vez y recalculan todos los cortes.',
    ],
    [
      'Escala',
      'La evaluación usa una escala de 0 a 10; los ejes de las gráficas se ajustan al rango de los valores mostrados.',
    ],
  ];
  for (const [term, description] of entries) {
    const dt = document.createElement('dt');
    dt.textContent = term;
    const dd = document.createElement('dd');
    dd.textContent = description;
    list.append(dt, dd);
  }
}

/**
 * @param {string} text
 * @param {boolean} [historical]
 * @param {boolean} [plain]
 * @returns {HTMLElement}
 */
function legendItem(text, historical = false, plain = false) {
  const item = document.createElement('span');
  item.className = 'chart__legend-item';
  if (!plain) {
    const swatch = document.createElement('span');
    swatch.className = historical ? 'chart__swatch chart__swatch--historical' : 'chart__swatch';
    item.appendChild(swatch);
  }
  const label = document.createElement('span');
  label.textContent = text;
  item.appendChild(label);
  return item;
}

/**
 * @param {string} text
 * @returns {HTMLElement}
 */
function emptyBlock(text) {
  const block = document.createElement('p');
  block.className = 'chart__empty';
  block.textContent = text;
  return block;
}

/* ------------------------------------------------------------ course detail */

function openCourseDetail(courseId) {
  const dataset = state.dataset;
  const course = courseOf(courseId);
  if (!course) return;
  const records = dataset.records.filter((record) => record.course === courseId);

  elements.dialogTitle.textContent = `${course.id} · ${course.subject || 'Curso sin materia'}`;
  elements.dialogSubtitle.textContent = [
    course.teacher,
    course.specialty,
    course.term,
    course.program,
  ]
    .filter(Boolean)
    .join(' · ');

  const body = elements.dialogBody;
  body.replaceChildren();

  const facts = document.createElement('div');
  facts.className = 'detail__facts';
  const factEntries = [
    ['Docente', course.teachers.join(' + ')],
    [
      'Participación',
      course.groups.length > 1
        ? course.groups
            .map(
              (group) =>
                `${group.teacherLabel}: ${group.participants} de ${group.convened}` +
                (group.participationPercent !== null ? ` (${group.participationPercent} %)` : ''),
            )
            .join(' · ')
        : `${course.participants} de ${course.convened} convocados` +
          (course.participationPercent !== null ? ` (${course.participationPercent} %)` : ''),
    ],
    ['Línea base histórica', course.historicalAvailable ? 'Disponible' : 'No disponible'],
    ['Comentarios', numberFormat.format(course.commentCount)],
  ];
  if (!course.participationStable) {
    factEntries.push([
      'Participación por reactivo',
      course.participationVariants
        .map((variant) => `${variant.participants}/${variant.convened} en ${variant.items} reactivos`)
        .join(' · '),
    ]);
  }
  for (const [label, value] of factEntries) {
    const fact = document.createElement('div');
    fact.className = 'fact';
    const factLabel = document.createElement('p');
    factLabel.className = 'fact__label';
    factLabel.textContent = label;
    const factValue = document.createElement('p');
    factValue.className = 'fact__value';
    factValue.textContent = value;
    fact.append(factLabel, factValue);
    facts.appendChild(fact);
  }
  body.appendChild(facts);

  const table = document.createElement('table');
  const caption = document.createElement('caption');
  caption.className = 'visually-hidden';
  caption.textContent = `Detalle de los 17 reactivos del curso ${course.id}`;
  const head = document.createElement('thead');
  const headRow = document.createElement('tr');
  for (const [label, numeric] of [
    ['Reactivo', false],
    ['Texto del reactivo', false],
    [state.period || 'Promedio', true],
    [dataset.meta.historicalLabel ?? 'Histórico', true],
    ['Δ', true],
  ]) {
    const cell = document.createElement('th');
    cell.scope = 'col';
    if (numeric) cell.className = 'numeric';
    cell.textContent = label;
    headRow.appendChild(cell);
  }
  head.appendChild(headRow);
  table.appendChild(head);

  const tbody = document.createElement('tbody');
  for (const record of records.sort((left, right) => left.item - right.item)) {
    const item = dataset.items.find((entry) => entry.id === record.item);
    const row = document.createElement('tr');
    const number = document.createElement('td');
    number.textContent = String(record.item);
    const text = document.createElement('td');
    text.textContent = item?.text ?? '';
    const current = document.createElement('td');
    current.className = 'numeric';
    current.textContent = formatScore(record.current);
    const historical = document.createElement('td');
    historical.className = 'numeric';
    historical.textContent = record.historical === null ? '—' : formatScore(record.historical);
    const delta = document.createElement('td');
    delta.className = 'numeric';
    if (record.historical === null) {
      delta.textContent = '—';
    } else {
      const value = record.current - record.historical;
      delta.textContent = formatDelta(value);
      if (value > 0) delta.classList.add('delta--up');
      else if (value < 0) delta.classList.add('delta--down');
    }
    row.append(number, text, current, historical, delta);
    tbody.appendChild(row);
  }
  table.appendChild(tbody);
  body.appendChild(table);

  const courseComments = records.flatMap((record) =>
    record.comments.map((text) => ({ text, item: record.item })),
  );
  if (courseComments.length > 0) {
    const title = document.createElement('h3');
    title.className = 'detail__section-title';
    title.textContent = `Comentarios (${courseComments.length})`;
    body.appendChild(title);
    const list = document.createElement('div');
    list.className = 'comments';
    for (const comment of courseComments) {
      const element = document.createElement('article');
      element.className = 'comment';
      const meta = document.createElement('div');
      meta.className = 'comment__meta';
      const tag = document.createElement('span');
      tag.className = 'comment__tag';
      tag.textContent = `Reactivo ${comment.item}`;
      meta.appendChild(tag);
      const text = document.createElement('p');
      text.className = 'comment__text';
      text.textContent = comment.text;
      element.append(meta, text);
      list.appendChild(element);
    }
    body.appendChild(list);
  }

  if (typeof elements.dialog.showModal === 'function') {
    elements.dialog.showModal();
  } else {
    elements.dialog.setAttribute('open', '');
  }
}

/* ------------------------------------------------------------------ import */

async function importWorkbook(file) {
  elements.fileInput.disabled = true;
  elements.resetData.disabled = true;
  try {
    const buffer = await file.arrayBuffer();
    const dataset = await requestJson('/api/import', {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: buffer,
    });
    state.dataset = dataset;
    state.filters = { term: 'all', specialty: 'all', teacher: 'all', item: 'all', text: '' };
    syncFilterControls();
    syncPeriodInput(dataset);
    applyPeriodLabels(dataset);
    elements.sourceSummary.textContent = describeSource(dataset);
    populateFilters(dataset);
    render();
    showToast(
      `Se cargó "${file.name}": ${dataset.meta.courses} cursos, ${dataset.meta.records} evaluaciones.`,
    );
  } catch (error) {
    const details = Array.isArray(error.details) && error.details.length ? ` ${error.details.join(' ')}` : '';
    showToast(`No se pudo importar el archivo: ${error.message}${details}`, 7000);
  } finally {
    elements.fileInput.value = '';
    elements.fileInput.disabled = false;
    elements.resetData.disabled = false;
  }
}

async function resetWorkbook() {
  elements.resetData.disabled = true;
  try {
    const dataset = await requestJson('/api/reset', { method: 'POST' });
    state.dataset = dataset;
    syncPeriodInput(dataset);
    applyPeriodLabels(dataset);
    elements.sourceSummary.textContent = describeSource(dataset);
    populateFilters(dataset);
    render();
    showToast('Se restauró el archivo de evaluaciones original.');
  } catch (error) {
    showToast(`No se pudieron restaurar los datos: ${error.message}`, 6000);
  } finally {
    elements.resetData.disabled = false;
  }
}

/* -------------------------------------------------------------- view state */

function saveViewState() {
  try {
    window.localStorage.setItem(
      VIEW_STATE_KEY,
      JSON.stringify({
        filters: state.filters,
        theme: state.theme,
        period: state.periodTyped,
      }),
    );
  } catch {
    // Private mode or storage disabled: filters simply will not be restored.
  }
}

function loadViewState() {
  try {
    const raw = window.localStorage.getItem(VIEW_STATE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved.filters && typeof saved.filters === 'object') {
      state.filters = { ...state.filters, ...saved.filters };
    }
    if (typeof saved.theme === 'string') state.theme = saved.theme;
    if (typeof saved.period === 'string') {
      state.periodTyped = saved.period;
    }
  } catch {
    // Ignore malformed state.
  }
}

function syncFilterControls() {
  elements.filterTerm.value = state.filters.term;
  elements.filterSpecialty.value = state.filters.specialty;
  elements.filterTeacher.value = state.filters.teacher;
  elements.filterItem.value = state.filters.item;
  elements.filterText.value = state.filters.text;
}

function applyTheme() {
  const root = document.documentElement;
  if (state.theme === 'auto') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', state.theme);
  elements.themeToggle.setAttribute(
    'aria-label',
    `Cambiar tema de la interfaz (actual: ${themeLabel()})`,
  );
}

function themeLabel() {
  if (state.theme === 'auto') return 'automático';
  return state.theme === 'dark' ? 'oscuro' : 'claro';
}

/* ------------------------------------------------------------------ events */

elements.filterTerm.addEventListener('change', (event) => {
  state.filters.term = event.target.value;
  render();
  saveViewState();
});

elements.filterSpecialty.addEventListener('change', (event) => {
  state.filters.specialty = event.target.value;
  render();
  saveViewState();
});

elements.filterTeacher.addEventListener('change', (event) => {
  state.filters.teacher = event.target.value;
  render();
  saveViewState();
});

elements.filterItem.addEventListener('change', (event) => {
  state.filters.item = event.target.value;
  render();
  saveViewState();
});

let searchTimer = 0;
elements.filterText.addEventListener('input', (event) => {
  state.filters.text = event.target.value;
  window.clearTimeout(searchTimer);
  searchTimer = window.setTimeout(() => {
    render();
    saveViewState();
  }, 180);
});

elements.clearFilters.addEventListener('click', () => {
  state.filters = { term: 'all', specialty: 'all', teacher: 'all', item: 'all', text: '' };
  syncFilterControls();
  render();
  saveViewState();
});

elements.periodInput.addEventListener('input', () => {
  state.periodTyped = elements.periodInput.value;
  if (state.dataset) {
    applyPeriodLabels(state.dataset);
    elements.sourceSummary.textContent = describeSource(state.dataset);
    render();
  }
  saveViewState();
});

elements.retryButton.addEventListener('click', () => {
  loadDataset();
});

elements.fileInput.addEventListener('change', (event) => {
  const file = event.target.files?.[0];
  if (file) importWorkbook(file);
});

elements.resetData.addEventListener('click', () => {
  resetWorkbook();
});

elements.downloadTemplate.addEventListener('click', () => {
  const period = String(state.dataset?.meta?.evaluationPeriod ?? 'periodo')
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/^-|-$/g, '');
  const link = document.createElement('a');
  link.href = '/api/template';
  link.download = `plantilla-evaluacion-${period || 'periodo'}.xlsx`;
  document.body.appendChild(link);
  link.click();
  link.remove();
});

elements.themeToggle.addEventListener('click', () => {
  state.theme = state.theme === 'auto' ? 'light' : state.theme === 'light' ? 'dark' : 'auto';
  applyTheme();
  saveViewState();
  if (state.dataset) render();
});

elements.dialogClose.addEventListener('click', () => {
  elements.dialog.close();
});

elements.dialog.addEventListener('click', (event) => {
  if (event.target === elements.dialog) elements.dialog.close();
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') saveViewState();
});

/* -------------------------------------------------------------------- boot */

loadViewState();
applyTheme();
syncFilterControls();
loadDataset();
