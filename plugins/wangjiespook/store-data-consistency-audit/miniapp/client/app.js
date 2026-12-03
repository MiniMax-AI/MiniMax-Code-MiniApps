const TABLE_ORDER = ['stores', 'members', 'identities', 'publications'];

const state = {
  dirty: false,
  tables: {},
  findings: [],
  summary: null,
  decisions: {},
  fields: {},
  categories: {},
  severities: {},
  busy: false
};

const view = {
  category: '',
  severity: '',
  status: '',
  keyword: ''
};

const el = {
  grid: document.getElementById('table-grid'),
  kpi: document.getElementById('kpi-row'),
  toolbar: document.getElementById('toolbar'),
  list: document.getElementById('issue-list'),
  count: document.getElementById('result-count'),
  desc: document.getElementById('result-desc'),
  toast: document.getElementById('toast'),
  filterCategory: document.getElementById('filter-category'),
  filterSeverity: document.getElementById('filter-severity'),
  filterStatus: document.getElementById('filter-status'),
  filterKeyword: document.getElementById('filter-keyword'),
  run: document.getElementById('btn-run')
};

let toastTimer = null;
function toast(message, kind) {
  el.toast.textContent = message;
  el.toast.dataset.kind = kind || 'info';
  el.toast.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(function () {
    el.toast.hidden = true;
  }, 3200);
}

async function api(path, options) {
  const response = await fetch(path, options);
  const type = response.headers.get('content-type') || '';
  if (type.indexOf('application/json') >= 0) {
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.message || payload.error || ('请求失败 ' + response.status));
    return payload;
  }
  if (!response.ok) throw new Error('请求失败 ' + response.status);
  return response.text();
}

function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function textToBase64(text) {
  const bytes = new TextEncoder().encode(text);
  return bytesToBase64(bytes);
}

function escapeHtml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function statusOf(id) {
  const decision = state.decisions[id];
  if (!decision || !decision.status || decision.status === 'pending') return 'pending';
  return decision.status;
}

const STATUS_LABEL = { pending: '待人工确认', accepted: '已确认需修正', ignored: '已确认无需处理' };

function renderCards() {
  el.grid.innerHTML = '';
  TABLE_ORDER.forEach(function (table) {
    const spec = state.fields[table] || { label: table, fields: {}, required: [] };
    const data = state.tables[table];
    const rows = data && data.rows ? data.rows.length : 0;
    const mapped = data && data.mapping ? Object.keys(data.mapping).length : 0;
    const card = document.createElement('section');
    card.className = 'card';
    card.setAttribute('aria-labelledby', 'card-' + table);

    const statePill = rows > 0
      ? '<span class="pill pill-ok">' + rows + ' 行 · ' + mapped + ' 列已识别</span>'
      : '<span class="pill">未导入</span>';

    const requiredLabels = (spec.required || []).map(function (field) {
      return spec.fields[field] ? spec.fields[field].label : field;
    });

    card.innerHTML =
      '<div class="card-head">' +
        '<h3 class="card-title" id="card-' + table + '">' + escapeHtml(spec.label) + '</h3>' +
        statePill +
      '</div>' +
      '<p class="card-desc">必填：' + escapeHtml(requiredLabels.join('、')) + '</p>' +
      '<div class="drop-wrap">' +
        '<input type="file" id="file-' + table + '" accept=".csv,.tsv,.txt,.xlsx,.xlsm" />' +
        '<label class="drop" for="file-' + table + '">' +
          '<span class="drop-title">点击选择 CSV / Excel 文件</span>' +
          '<span class="drop-hint">也可在下方粘贴表格内容（从表格软件复制即可）</span>' +
        '</label>' +
      '</div>' +
      '<textarea class="textarea" id="paste-' + table + '" placeholder="粘贴 ' + escapeHtml(spec.label) + ' 的表格内容（首行为表头）" aria-label="' + escapeHtml(spec.label) + '粘贴输入框"></textarea>' +
      '<div class="card-actions">' +
        '<button type="button" class="btn btn-small" data-action="paste" data-table="' + table + '">解析粘贴内容</button>' +
        '<button type="button" class="btn btn-small" data-action="clear" data-table="' + table + '">清空</button>' +
        '<button type="button" class="btn btn-small" data-action="template" data-table="' + table + '">下载表头模板</button>' +
      '</div>' +
      (rows > 0 ? '<details class="field-list"><summary>调整字段对应关系</summary><div data-mapping="' + table + '"></div></details>' : '');

    el.grid.appendChild(card);

    const fileInput = card.querySelector('#file-' + table);
    fileInput.addEventListener('change', function () {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      handleFile(table, file);
    });

    if (rows > 0) renderMapping(table);
  });
}

function renderMapping(table) {
  const holder = el.grid.querySelector('[data-mapping="' + table + '"]');
  if (!holder) return;
  const data = state.tables[table];
  const spec = state.fields[table];
  holder.innerHTML = '';
  Object.keys(spec.fields).forEach(function (field) {
    const meta = spec.fields[field];
    const row = document.createElement('div');
    row.className = 'field-row';
    const required = (spec.required || []).indexOf(field) >= 0;
    row.innerHTML =
      '<label for="map-' + table + '-' + field + '">' + escapeHtml(meta.label) + (required ? ' <span class="req" title="必填">*</span>' : '') + '</label>' +
      '<select id="map-' + table + '-' + field + '" data-field="' + field + '">';
    const select = row.querySelector('select');
    const blank = document.createElement('option');
    blank.value = '';
    blank.textContent = '— 不映射 —';
    select.appendChild(blank);
    data.columns.forEach(function (column) {
      const option = document.createElement('option');
      option.value = column;
      option.textContent = column;
      if ((data.mapping || {})[field] === column) option.selected = true;
      select.appendChild(option);
    });
    select.addEventListener('change', function () {
      const mapping = Object.assign({}, data.mapping || {});
      if (select.value) mapping[field] = select.value;
      else delete mapping[field];
      state.tables[table] = Object.assign({}, data, { mapping: mapping });
      renderCards();
    });
    holder.appendChild(row);
  });
}

async function handleFile(table, file) {
  try {
    const buffer = await file.arrayBuffer();
    const payload = await api('/api/parse', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ table: table, filename: file.name, contentBase64: bytesToBase64(new Uint8Array(buffer)) })
    });
    applyParsed(table, payload);
    toast(specLabel(table) + ' 已导入 ' + payload.rows.length + ' 行');
  } catch (error) {
    toast(specLabel(table) + ' 导入失败：' + error.message, 'error');
  }
}

function specLabel(table) {
  const spec = state.fields[table];
  return spec ? spec.label : table;
}

function applyParsed(table, payload) {
  state.dirty = true;
  state.tables[table] = {
    columns: payload.columns,
    rows: payload.rows,
    mapping: payload.mapping || {},
    sheetName: payload.sheetName,
    format: payload.format
  };
  renderCards();
}

async function handlePaste(table) {
  const area = document.getElementById('paste-' + table);
  const text = area ? area.value : '';
  if (!text.trim()) {
    toast('请先粘贴表格内容', 'error');
    return;
  }
  try {
    const payload = await api('/api/parse', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ table: table, filename: 'pasted.csv', contentBase64: textToBase64(text) })
    });
    applyParsed(table, payload);
    if (area) area.value = '';
    toast(specLabel(table) + ' 已解析 ' + payload.rows.length + ' 行');
  } catch (error) {
    toast(specLabel(table) + ' 解析失败：' + error.message, 'error');
  }
}

async function downloadTemplate(table) {
  const payload = await api('/api/template?table=' + encodeURIComponent(table));
  const blob = new Blob(['\uFEFF' + payload.csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = payload.table + '-表头模板.csv';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
}

function renderKpi() {
  const summary = state.summary;
  if (!summary) {
    el.kpi.hidden = true;
    return;
  }
  el.kpi.hidden = false;
  const accepted = Object.keys(state.decisions).filter(function (id) { return state.decisions[id].status === 'accepted'; }).length;
  const ignored = Object.keys(state.decisions).filter(function (id) { return state.decisions[id].status === 'ignored'; }).length;
  const pending = Math.max(summary.findings - accepted - ignored, 0);
  const cards = [
    { label: '发现问题总数', value: summary.findings, sub: '门店 ' + summary.stores + ' · 账号 ' + summary.accounts, cls: summary.findings > 0 ? 'kpi-danger' : '' },
    { label: '高优先级', value: summary.bySeverity.high, sub: '需优先人工确认', cls: summary.bySeverity.high > 0 ? 'kpi-danger' : '' },
    { label: '中 / 低优先级', value: summary.bySeverity.medium + ' / ' + summary.bySeverity.low, sub: '中 ' + summary.bySeverity.medium + ' · 低 ' + summary.bySeverity.low, cls: summary.bySeverity.medium > 0 ? 'kpi-warn' : '' },
    { label: '待人工确认', value: pending, sub: '已确认需修正 ' + accepted + ' · 无需处理 ' + ignored, cls: '' }
  ];
  el.kpi.innerHTML = cards.map(function (card) {
    return '<div class="kpi ' + card.cls + '"><div class="kpi-label">' + escapeHtml(card.label) + '</div><div class="kpi-value">' + escapeHtml(card.value) + '</div><div class="kpi-sub">' + escapeHtml(card.sub) + '</div></div>';
  }).join('');
}

function filteredFindings() {
  const keyword = view.keyword.trim().toLowerCase();
  return state.findings.filter(function (finding) {
    if (view.category && finding.category !== view.category) return false;
    if (view.severity && finding.severity !== view.severity) return false;
    if (view.status && statusOf(finding.id) !== view.status) return false;
    if (keyword) {
      const haystack = (finding.title + ' ' + finding.detail + ' ' + finding.suggestion + ' ' + finding.id).toLowerCase();
      if (haystack.indexOf(keyword) < 0) return false;
    }
    return true;
  });
}

function renderList() {
  const items = filteredFindings();
  el.list.innerHTML = '';
  el.count.textContent = '共 ' + items.length + ' 条' + (items.length === state.findings.length ? '' : '（全部 ' + state.findings.length + ' 条）');

  if (state.findings.length === 0) {
    el.list.innerHTML = '<div class="empty"><div class="empty-title">没有发现问题</div><p>四张表的口径一致：门店无重复、成员数与关系相符、身份无冲突、筛选与发布范围一致。</p></div>';
    return;
  }
  if (items.length === 0) {
    el.list.innerHTML = '<div class="empty"><div class="empty-title">当前筛选条件下没有问题</div><p>调整类别、严重度或确认状态后再看。</p></div>';
    return;
  }

  items.forEach(function (finding) {
    const status = statusOf(finding.id);
    const decision = state.decisions[finding.id] || {};
    const article = document.createElement('article');
    article.className = 'issue';
    article.innerHTML =
      '<div class="issue-head">' +
        '<div>' +
          '<p class="issue-id">' + escapeHtml(finding.id) + '</p>' +
          '<h3 class="issue-title">' + escapeHtml(finding.title) + '</h3>' +
        '</div>' +
        '<div class="issue-badges">' +
          '<span class="pill">' + escapeHtml(finding.categoryLabel) + '</span>' +
          '<span class="pill sev-' + escapeHtml(finding.severity) + '">严重度 ' + escapeHtml(finding.severityLabel) + '</span>' +
          '<span class="pill">' + escapeHtml(STATUS_LABEL[status]) + '</span>' +
        '</div>' +
      '</div>' +
      '<p class="issue-detail">' + escapeHtml(finding.detail) + '</p>' +
      '<div class="evidence"><div class="evidence-title">判定依据（来自你导入的表格）</div><ul>' +
        finding.evidence.map(function (item) {
          return '<li><strong>' + escapeHtml(item.table) + '</strong>：' + escapeHtml(item.text) + '</li>';
        }).join('') +
      '</ul></div>' +
      '<div class="suggestion"><strong>修正建议（待人工确认）：</strong>' + escapeHtml(finding.suggestion) + '</div>' +
      '<div class="issue-actions">' +
        '<button type="button" class="choice" data-action="accept" data-id="' + escapeHtml(finding.id) + '" data-state="' + (status === 'accepted' ? 'accepted' : '') + '">确认需修正</button>' +
        '<button type="button" class="choice" data-action="ignore" data-id="' + escapeHtml(finding.id) + '" data-state="' + (status === 'ignored' ? 'ignored' : '') + '">无需处理</button>' +
        '<input class="note" type="text" placeholder="确认备注（可选）" value="' + escapeHtml(decision.note || '') + '" data-note="' + escapeHtml(finding.id) + '" aria-label="' + escapeHtml(finding.id) + ' 确认备注" />' +
      '</div>';
    el.list.appendChild(article);
  });
}

async function saveDecision(id, status) {
  const noteInput = el.list.querySelector('[data-note="' + id + '"]');
  const note = noteInput ? noteInput.value : '';
  try {
    const payload = await api('/api/decision', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: id, status: status, note: note })
    });
    state.decisions = payload.decisions;
    renderKpi();
    renderList();
    toast(id + ' 已标记为「' + STATUS_LABEL[status] + '」');
  } catch (error) {
    toast('保存确认结论失败：' + error.message, 'error');
  }
}

async function runDiagnosis() {
  const missing = TABLE_ORDER.filter(function (table) {
    return !state.tables[table] || !state.tables[table].rows || state.tables[table].rows.length === 0;
  });
  if (missing.length === TABLE_ORDER.length) {
    toast('请先导入至少一张表', 'error');
    return;
  }
  el.run.disabled = true;
  const original = el.run.textContent;
  el.run.innerHTML = '<span class="spinner"></span> 诊断中';
  try {
    const payload = await api('/api/diagnose', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tables: state.tables })
    });
    state.findings = payload.findings;
    state.summary = payload.summary;
    el.toolbar.hidden = false;
    el.desc.textContent = missing.length
      ? '已导入 ' + (TABLE_ORDER.length - missing.length) + ' / 4 张表，结论仅覆盖已导入的数据。'
      : '基于四张表的完整诊断结论。每条问题都需人工确认后才会被记入报告。';
    renderKpi();
    renderList();
    toast('诊断完成：发现 ' + payload.summary.findings + ' 个问题');
  } catch (error) {
    toast('诊断失败：' + error.message, 'error');
  } finally {
    el.run.disabled = false;
    el.run.textContent = original;
  }
}

async function loadSample() {
  try {
    const payload = await api('/api/sample');
    state.tables = payload.tables;
    state.dirty = true;
    renderCards();
    toast('已载入示例数据，可直接点「开始诊断」查看效果');
  } catch (error) {
    toast('载入示例数据失败：' + error.message, 'error');
  }
}

async function exportReport(format) {
  if (state.findings.length === 0) {
    toast('还没有诊断结果可导出', 'error');
    return;
  }
  window.location.href = '/api/report?format=' + format;
}

function restoreViewState() {
  try {
    const raw = window.localStorage.getItem('cbd-audit-view');
    if (!raw) return;
    const saved = JSON.parse(raw);
    view.category = saved.category || '';
    view.severity = saved.severity || '';
    view.status = saved.status || '';
    view.keyword = saved.keyword || '';
    el.filterCategory.value = view.category;
    el.filterSeverity.value = view.severity;
    el.filterStatus.value = view.status;
    el.filterKeyword.value = view.keyword;
  } catch (error) {
    void error;
  }
}

function saveViewState() {
  try {
    window.localStorage.setItem('cbd-audit-view', JSON.stringify(view));
  } catch (error) {
    void error;
  }
}

document.addEventListener('visibilitychange', function () {
  if (document.visibilityState === 'hidden') saveViewState();
});

el.grid.addEventListener('click', function (event) {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const action = button.getAttribute('data-action');
  const table = button.getAttribute('data-table');
  if (action === 'paste') handlePaste(table);
  else if (action === 'clear') {
    delete state.tables[table];
    renderCards();
  } else if (action === 'template') downloadTemplate(table);
});

el.list.addEventListener('click', function (event) {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const id = button.getAttribute('data-id');
  if (button.getAttribute('data-action') === 'accept') saveDecision(id, 'accepted');
  else if (button.getAttribute('data-action') === 'ignore') saveDecision(id, 'ignored');
});

el.list.addEventListener('change', function (event) {
  const input = event.target.closest('input[data-note]');
  if (!input) return;
  const id = input.getAttribute('data-note');
  const current = state.decisions[id] || {};
  saveDecision(id, current.status === 'accepted' || current.status === 'ignored' ? current.status : 'pending');
});

[['filterCategory', 'category'], ['filterSeverity', 'severity'], ['filterStatus', 'status']].forEach(function (pair) {
  el[pair[0]].addEventListener('change', function () {
    view[pair[1]] = el[pair[0]].value;
    saveViewState();
    renderList();
  });
});

el.filterKeyword.addEventListener('input', function () {
  view.keyword = el.filterKeyword.value;
  saveViewState();
  renderList();
});

el.run.addEventListener('click', runDiagnosis);
document.getElementById('btn-sample').addEventListener('click', loadSample);
document.getElementById('btn-export-csv').addEventListener('click', function () { exportReport('csv'); });
document.getElementById('btn-export-md').addEventListener('click', function () { exportReport('markdown'); });

async function bootstrap() {
  try {
    const payload = await api('/api/bootstrap');
    state.fields = payload.tableFields;
    state.categories = payload.categories;
    state.severities = payload.severities;
    if (!state.dirty) state.tables = payload.tables || {};
    state.decisions = payload.decisions || {};
    state.findings = payload.findings || [];
    state.summary = payload.summary;
    Object.keys(state.categories).forEach(function (key) {
      const option = document.createElement('option');
      option.value = key;
      option.textContent = state.categories[key].label;
      el.filterCategory.appendChild(option);
    });
    restoreViewState();
    renderCards();
    if (state.summary) {
      el.toolbar.hidden = false;
      el.desc.textContent = '基于四张表的完整诊断结论。每条问题都需人工确认后才会被记入报告。';
      renderKpi();
      renderList();
    }
  } catch (error) {
    toast('初始化失败：' + error.message, 'error');
  }
}

bootstrap();
