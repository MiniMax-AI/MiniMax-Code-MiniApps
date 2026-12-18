// 供应商尽调评估 · Mini App Client
// 说明：所有业务数据来自同源 Node 服务；页面只负责展示与交互。

const VIEW_KEY = 'vendor-dd-view-v1';

const ui = loadView();
const runtime = {
  data: null,
  loading: true,
  loadError: null,
  modal: null,
  preview: null,
  fetching: new Set(),
  submitting: false,
  pendingFocus: null,
  focusId: null,
};

function loadView() {
  const base = { query: '', level: 'all', scenario: 'all', compareIds: [] };
  try {
    const raw = localStorage.getItem(VIEW_KEY);
    if (!raw) return base;
    const v = JSON.parse(raw);
    return {
      query: typeof v.query === 'string' ? v.query : '',
      level: typeof v.level === 'string' ? v.level : 'all',
      scenario: typeof v.scenario === 'string' ? v.scenario : 'all',
      compareIds: Array.isArray(v.compareIds) ? v.compareIds.filter(function (x) { return typeof x === 'string'; }).slice(0, 5) : [],
    };
  } catch (e) { return base; }
}

function saveView() {
  try {
    localStorage.setItem(VIEW_KEY, JSON.stringify({ query: ui.query, level: ui.level, scenario: ui.scenario, compareIds: ui.compareIds }));
  } catch (e) { /* 忽略浏览器存储不可用 */ }
}

document.addEventListener('visibilitychange', function () {
  if (document.visibilityState === 'hidden') saveView();
});

const ICONS = {
  plus: '<path d="M8 3v10M3 8h10"/>',
  search: '<circle cx="7" cy="7" r="4"/><path d="m10 10 3.5 3.5"/>',
  download: '<path d="M8 2v8m0 0 3-3m-3 3L5 7M3 13h10"/>',
  refresh: '<path d="M13 8a5 5 0 1 1-1.5-3.5M13 2.5V5h-2.5"/>',
  trash: '<path d="M3 4.5h10M6 4.5V3h4v1.5M5 4.5l.5 8.5h5l.5-8.5"/>',
  close: '<path d="M4 4l8 8M12 4l-8 8"/>',
  copy: '<rect x="5" y="5" width="8" height="8" rx="1.5"/><path d="M3 10V4.5A1.5 1.5 0 0 1 4.5 3H10"/>',
  building: '<path d="M2.5 13.5h11M4 13.5V3h6v10.5M10 6h2.5v7.5M6 6h2M6 8.5h2"/>',
  alert: '<path d="M8 2.5 14 13H2L8 2.5zM8 6.5v3M8 11.2v.3"/>',
  back: '<path d="M10 3 5 8l5 5"/>',
  edit: '<path d="M10.5 2.5 13.5 5.5 5 14H2v-3z"/>',
  scale: '<path d="M8 2v12M3.5 4.5h9M5 4.5 3 8.5h4L5 4.5zm6 0-2 4h4l-2-4z"/>',
  file: '<path d="M4 2h5l3 3v9H4zM9 2v3h3"/>',
};

function icon(name) {
  return '<svg class="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICONS[name] || '') + '</svg>';
}

function esc(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, function (ch) {
    return ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '"' ? '&quot;' : '&#39;';
  });
}

function pad2(n) { return String(n).padStart(2, '0'); }

function fmtDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

function money(wan) {
  if (wan == null || wan === '' || !isFinite(Number(wan))) return '—';
  return Number(wan).toLocaleString('zh-CN') + ' 万元';
}

function pct(v) {
  if (v == null || v === '' || !isFinite(Number(v))) return '—';
  return Number(v) + '%';
}

function dash(v) {
  const s = v == null ? '' : String(v).trim();
  return s || '—';
}

function toneOf(ev) {
  return ev && ev.evaluable ? ev.tone : 'none';
}

function levelText(ev) {
  return ev && ev.evaluable ? ev.level : '待评估';
}

function badgeHtml(ev, big) {
  return '<span class="badge' + (big ? ' badge-lg' : '') + ' tone-' + toneOf(ev) + '">' + esc(levelText(ev)) + '</span>';
}

function currentRoute() {
  const h = location.hash || '#/list';
  if (h.indexOf('#/company/') === 0) {
    let id = h.slice('#/company/'.length);
    try { id = decodeURIComponent(id); } catch (e) { /* 保留原值 */ }
    return { name: 'detail', id: id };
  }
  if (h === '#/compare') return { name: 'compare' };
  if (h === '#/rubric') return { name: 'rubric' };
  return { name: 'list' };
}

async function api(path, options) {
  const opts = options || {};
  let res;
  try {
    res = await fetch(path, {
      method: opts.method || 'GET',
      headers: opts.body ? { 'content-type': 'application/json' } : undefined,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      signal: opts.signal,
    });
  } catch (e) {
    if (e && e.name === 'AbortError') {
      const err = new Error('请求超时或已取消，请重试。');
      err.code = 'ABORTED';
      throw err;
    }
    const err = new Error('无法连接本地服务，请稍后重试。');
    err.code = 'NETWORK';
    throw err;
  }
  let payload = null;
  try { payload = await res.json(); } catch (e) { payload = null; }
  if (!res.ok) {
    const msg = (payload && payload.error && payload.error.message) || ('请求失败（' + res.status + '）');
    const err = new Error(msg);
    err.code = payload && payload.error ? payload.error.code : 'HTTP_' + res.status;
    throw err;
  }
  return payload;
}

function showToast(message, tone) {
  const region = document.getElementById('toast-region');
  if (!region) return;
  region.innerHTML = '';
  const div = document.createElement('div');
  div.className = 'toast' + (tone === 'error' ? ' toast-error' : '');
  div.textContent = message;
  region.appendChild(div);
  if (runtime.toastTimer) clearTimeout(runtime.toastTimer);
  runtime.toastTimer = setTimeout(function () {
    if (region.firstChild === div) region.innerHTML = '';
  }, tone === 'error' ? 6000 : 4200);
}

function findCompany(id) {
  if (!runtime.data) return null;
  return runtime.data.companies.find(function (c) { return c.id === id; }) || null;
}

// ---------------- 通用片段 ----------------

function kv(label, value, cls) {
  return '<div class="kv' + (cls ? ' ' + cls : '') + '"><div class="k">' + esc(label) + '</div><div class="v">' + esc(dash(value)) + '</div></div>';
}

function kvHtml(label, html, cls) {
  return '<div class="kv' + (cls ? ' ' + cls : '') + '"><div class="k">' + esc(label) + '</div><div class="v">' + html + '</div></div>';
}

function pageHeader() {
  return '<header class="page-header">' +
    '<div><h1 class="page-title">供应商尽调评估</h1>' +
    '<p class="page-desc">录入候选公司与合作场景，汇总工商、经营、司法、舆情风险要点，按统一口径给出风险等级、合作建议与独立报告。</p></div>' +
    '<div class="header-actions">' +
    '<button type="button" class="btn" data-action="open-batch">批量录入</button>' +
    '<button type="button" class="btn btn-primary" data-action="open-add">' + icon('plus') + '新增公司</button>' +
    '</div></header>';
}

function kpiStrip() {
  const cs = runtime.data.companies;
  const evs = cs.map(function (c) { return c.evaluation; });
  const evaluable = evs.filter(function (e) { return e.evaluable; });
  const good = evaluable.filter(function (e) { return e.level === '低' || e.level === '中低'; }).length;
  const watch = evaluable.filter(function (e) { return e.level === '中' || e.level === '中高'; }).length;
  const bad = evaluable.filter(function (e) { return e.level === '高'; }).length;
  const pending = cs.length - evaluable.length;
  const avg = evaluable.length ? (evaluable.reduce(function (s, e) { return s + e.score; }, 0) / evaluable.length).toFixed(1) : '—';
  return '<section class="kpi-grid" aria-label="评估概览">' +
    '<div class="kpi"><div class="kpi-label">候选公司</div><div class="kpi-value">' + cs.length + '</div><div class="kpi-sub">' + (pending > 0 ? '其中待评估 ' + pending + ' 家' : '全部已完成评估') + '</div></div>' +
    '<div class="kpi"><div class="kpi-label">建议合作（低 / 中低风险）</div><div class="kpi-value tone-good">' + good + '</div><div class="kpi-sub">按统一口径实时计算</div></div>' +
    '<div class="kpi"><div class="kpi-label">需控制敞口（中 / 中高风险）</div><div class="kpi-value tone-warn">' + watch + '</div><div class="kpi-sub">有条件合作 / 谨慎合作</div></div>' +
    '<div class="kpi"><div class="kpi-label">不建议合作（高风险）</div><div class="kpi-value tone-bad">' + bad + '</div><div class="kpi-sub">平均风险分 ' + avg + '</div></div>' +
    '</section>';
}

function tabs(route) {
  const total = runtime.data.companies.length;
  const sel = ui.compareIds.filter(function (id) { return !!findCompany(id); }).length;
  function tab(href, name, label, count) {
    return '<a class="tab" href="' + href + '"' + (route.name === name ? ' aria-current="page"' : '') + '>' + label + (count != null ? ' <span class="tab-count">' + count + '</span>' : '') + '</a>';
  }
  return '<nav class="tabs" aria-label="视图切换">' +
    tab('#/list', 'list', '公司列表', total) +
    tab('#/compare', 'compare', '横向对比', sel) +
    tab('#/rubric', 'rubric', '评估口径与数据源') +
    '</nav>';
}

function shell(mainHtml, route) {
  return '<div class="app-shell">' + pageHeader() + kpiStrip() + tabs(route) + '<main id="main">' + mainHtml + '</main>' + renderModal() + '</div>';
}

// ---------------- 公司列表 ----------------

function filteredCompanies() {
  const q = ui.query.trim().toLowerCase();
  return runtime.data.companies.filter(function (c) {
    if (ui.level !== 'all') {
      const lv = c.evaluation.evaluable ? c.evaluation.level : '待评估';
      if (lv !== ui.level) return false;
    }
    if (ui.scenario !== 'all' && c.scenario !== ui.scenario) return false;
    if (q) {
      const hay = (c.name + ' ' + (c.creditCode || '') + ' ' + (c.scenario || '')).toLowerCase();
      if (hay.indexOf(q) === -1) return false;
    }
    return true;
  });
}

function renderList() {
  const all = runtime.data.companies;
  const rubric = runtime.data.rubric;
  if (all.length === 0) {
    return '<section class="card"><div class="empty">' +
      '<div class="empty-icon">' + icon('building') + '</div>' +
      '<h3>还没有候选公司</h3>' +
      '<p>录入一批候选公司名称并选择合作场景（如我方付款采购、签约合作），即可查看每家公司的基础工商信息、经营与司法风险要点、风险等级与是否建议合作，支持横向对比并按公司分别导出独立风险报告。</p>' +
      '<div class="empty-actions">' +
      '<button type="button" class="btn btn-primary" data-action="open-add">' + icon('plus') + '新增公司</button>' +
      '<button type="button" class="btn" data-action="open-batch">批量录入</button>' +
      '</div>' +
      '<p class="hint" style="margin-top:16px">数据来源：企查查连接器（可实时拉取工商登记、风险扫描、关联风险、新闻舆情，以及股东/实控人/主要人员等扩展维度）与人工录入；导出格式：Markdown、JSON、CSV，每家公司一份独立报告文件。</p>' +
      '</div></section>';
  }

  const list = filteredCompanies();
  const levelOptions = ['all', '待评估', '低', '中低', '中', '中高', '高'];
  const levelLabels = { all: '全部风险等级', '待评估': '待评估', '低': '低风险', '中低': '中低风险', '中': '中风险', '中高': '中高风险', '高': '高风险' };
  let toolbar = '<div class="toolbar" role="search">' +
    '<div class="search-box">' + icon('search') + '<input id="search-input" type="search" placeholder="搜索公司名称、信用代码或场景" value="' + esc(ui.query) + '" aria-label="搜索候选公司" /></div>' +
    '<select id="level-filter" aria-label="按风险等级筛选">' + levelOptions.map(function (v) {
      return '<option value="' + esc(v) + '"' + (ui.level === v ? ' selected' : '') + '>' + esc(levelLabels[v] || v) + '</option>';
    }).join('') + '</select>' +
    '<select id="scenario-filter" aria-label="按合作场景筛选"><option value="all"' + (ui.scenario === 'all' ? ' selected' : '') + '>全部合作场景</option>' +
    rubric.scenarios.map(function (s) { return '<option value="' + esc(s) + '"' + (ui.scenario === s ? ' selected' : '') + '>' + esc(s) + '</option>'; }).join('') + '</select>' +
    '<span class="toolbar-spacer"></span>' +
    '<button type="button" class="btn btn-sm" data-action="clear-filters"' + ((ui.query || ui.level !== 'all' || ui.scenario !== 'all') ? '' : ' hidden') + '>清除筛选</button>' +
    '<a class="btn btn-sm" href="#/compare" aria-label="查看横向对比（已选 ' + ui.compareIds.length + ' 家）">' + icon('scale') + '横向对比（' + ui.compareIds.length + '/' + 5 + '）</a>' +
    '</div>';

  let tableHtml;
  if (list.length === 0) {
    tableHtml = '<div class="empty"><div class="empty-icon">' + icon('search') + '</div><h3>没有符合条件的公司</h3><p>请调整搜索关键词或筛选条件。</p>' +
      '<div class="empty-actions"><button type="button" class="btn" data-action="clear-filters">清除筛选</button></div></div>';
  } else {
    const rows = list.map(function (c) {
      const ev = c.evaluation;
      const checked = ui.compareIds.indexOf(c.id) !== -1;
      const coreOk = ev.completeness ? ev.completeness.coreOk : 0;
      const fetching = runtime.fetching.has(c.id);
      const srcChip = '<span class="chip ' + (coreOk === 4 ? 'chip-ok' : '') + '">核心数据 ' + coreOk + '/4</span>' +
        (c.manualRisks && c.manualRisks.length ? ' <span class="chip">附加项 ' + c.manualRisks.length + '</span>' : '');
      return '<tr>' +
        '<td class="cell-check"><input type="checkbox" data-action="toggle-compare" data-id="' + esc(c.id) + '" aria-label="选择 ' + esc(c.name) + ' 参与横向对比"' + (checked ? ' checked' : '') + ' /></td>' +
        '<td><a class="company-link" href="#/company/' + encodeURIComponent(c.id) + '">' + esc(c.name) + '</a>' +
        '<div class="sub">' + esc(c.creditCode || '统一社会信用代码待补充') + '</div></td>' +
        '<td>' + esc(c.scenario || '—') + '</td>' +
        '<td>' + badgeHtml(ev) + '</td>' +
        '<td>' + esc(ev.recommendation || '—') + '</td>' +
        '<td class="num">' + (ev.evaluable ? ev.score : '—') + '</td>' +
        '<td>' + srcChip + '</td>' +
        '<td class="cell-actions"><div class="row-actions">' +
        '<a class="btn btn-sm" href="#/company/' + encodeURIComponent(c.id) + '">详情</a>' +
        '<button type="button" class="btn btn-sm" data-action="open-fetch" data-id="' + esc(c.id) + '"' + (fetching ? ' disabled' : '') + '>' + (fetching ? '<span class="spinner"></span>拉取中' : icon('refresh') + '拉取') + '</button>' +
        '<button type="button" class="btn btn-sm" data-action="export" data-format="md" data-id="' + esc(c.id) + '">' + icon('download') + '报告</button>' +
        '</div></td>' +
        '</tr>';
    }).join('');
    tableHtml = '<div class="table-wrap"><table class="data" aria-label="候选公司列表">' +
      '<thead><tr><th class="cell-check"><span class="sr-only">选择对比</span></th><th>公司</th><th>合作场景</th><th>风险等级</th><th>合作建议</th><th>风险分</th><th>数据与附加项</th><th class="cell-actions">操作</th></tr></thead>' +
      '<tbody>' + rows + '</tbody></table></div>';
  }
  return toolbar + tableHtml;
}

// ---------------- 公司详情 ----------------

function statusChipClass(status) {
  if (status === 'ok') return 'chip-ok';
  if (status === 'not_fetched') return '';
  return 'chip-warn';
}

const QUICK_RISKS = [
  { title: '出口管制/制裁关注', dimension: '出海合规', severity: '重要', note: '需按目标国逐案评估出口管制与制裁风险' },
  { title: '国资/央企背景需审查', dimension: '出海合规', severity: '关注', note: '部分海外市场对国资背景设备有额外审查或申报要求' },
  { title: '渠道竞合需划边界', dimension: '出海合规', severity: '关注', note: '建议在协议中约定客户与区域边界' },
  { title: '原厂授权链待核实', dimension: '经营与股权', severity: '重要', note: '需索取原厂授权书或代理等级证明' },
  { title: '社保/年报数据待核实', dimension: '经营与股权', severity: '关注', note: '年报社保数据与登记口径不一致时需索取缴费证明' },
];

const SEVERITY_TONE = { '关注': 'tone-midlow', '重要': 'tone-mid', '严重': 'tone-high' };

function renderDetail(id) {
  const c = findCompany(id);
  if (!c) {
    return '<div class="card"><div class="empty"><div class="empty-icon">' + icon('building') + '</div><h3>未找到该公司</h3><p>该公司可能已被删除，或链接已失效。</p><div class="empty-actions"><a class="btn btn-primary" href="#/list">返回公司列表</a></div></div></div>';
  }
  const ev = c.evaluation;
  const rubric = runtime.data.rubric;
  const fetching = runtime.fetching.has(id);
  const facts = c.facts || {};
  const paidRatio = (Number(facts.registeredCapital) > 0 && facts.paidInCapital != null) ? (Number(facts.paidInCapital) / Number(facts.registeredCapital) * 100).toFixed(1) + '%' : '—';
  const out = [];

  out.push('<a class="back-link" href="#/list">' + icon('back') + '返回公司列表</a>');
  out.push('<div class="detail-head"><div><div class="detail-title-row"><h1 class="detail-title">' + esc(c.name) + '</h1>' + badgeHtml(ev, true) + '</div>' +
    '<div class="detail-meta"><span>统一社会信用代码：' + esc(c.creditCode || '待补充') + '</span><span>合作场景：' + esc(c.scenario || '—') + '</span><span>更新时间：' + fmtDateTime(c.updatedAt) + '</span></div></div>' +
    '<div class="detail-actions">' +
    '<button type="button" class="btn btn-primary" data-action="open-fetch" data-id="' + esc(id) + '"' + (fetching ? ' disabled' : '') + '>' + (fetching ? '<span class="spinner"></span>正在拉取…' : icon('refresh') + '拉取企查查数据') + '</button>' +
    '<button type="button" class="btn" data-action="edit-company" data-id="' + esc(id) + '">' + icon('edit') + '编辑信息</button>' +
    '<button type="button" class="btn btn-danger" data-action="delete-company" data-id="' + esc(id) + '">' + icon('trash') + '删除</button>' +
    '</div></div>');
  out.push('<div class="export-row" style="margin-bottom:16px"><span class="hint">导出独立报告：</span>' +
    '<button type="button" class="btn btn-sm" data-action="export" data-format="md" data-id="' + esc(id) + '">' + icon('download') + 'Markdown 报告</button>' +
    '<button type="button" class="btn btn-sm" data-action="export" data-format="json" data-id="' + esc(id) + '">' + icon('download') + 'JSON 数据</button>' +
    '<button type="button" class="btn btn-sm" data-action="export" data-format="csv" data-id="' + esc(id) + '">' + icon('download') + 'CSV 表格</button>' +
    '<button type="button" class="btn btn-sm btn-ghost" data-action="open-preview" data-id="' + esc(id) + '">' + icon('file') + '预览 / 复制全文</button>' +
    '</div>');

  // 1. 评估结论
  const topRisks = ev.evaluable ? ev.items.filter(function (i) { return i.points > 0; }).sort(function (a, b) { return b.points - a.points; }).slice(0, 4) : [];
  let concl = '<div class="conclusion-top">' +
    '<div class="conclusion-block"><div class="label">综合风险等级</div><div class="conclusion-level">' + badgeHtml(ev, true) + '<span class="score-big">' + (ev.evaluable ? ev.score : '—') + '<small>/ 100 分</small></span></div></div>' +
    '<div class="conclusion-block"><div class="label">合作建议</div><div class="rec-text">' + esc(ev.recommendation) + '</div><div class="sub">' + esc(ev.evaluable ? ev.levelDesc : '尚无可用数据') + '</div></div>' +
    '<div class="conclusion-block"><div class="label">核心数据完整性</div><div class="rec-text">' + ev.completeness.coreOk + ' / ' + ev.completeness.coreTotal + ' 个核心维度</div><div class="sub">红线指标：' + (ev.evaluable ? (ev.redline.triggered ? '已触发' : '未触发') : '—') + '</div></div>' +
    '</div>';
  if (topRisks.length) {
    concl += '<div class="chips" aria-label="主要风险要点">' + topRisks.map(function (it) { return '<span class="chip chip-strong">' + esc(it.label) + ' +' + it.points + '</span>'; }).join('') + '</div>';
  }
  concl += '<div class="conclusion-notes">';
  if (ev.evaluable && ev.redline.triggered) {
    concl += '<div class="notice notice-danger">' + icon('alert') + '<strong>触发硬性风险指标：</strong>' + esc(ev.redline.factors.map(function (f) { return f.factor + ' ' + f.count + ' 条'; }).join('、')) + '。风险等级不低于「中高」。</div>';
  }
  concl += '<div class="notice notice-info"><strong>场景提示（' + esc(c.scenario) + '）：</strong>' + esc(ev.scenarioTip) + '</div>';
  if (ev.missing.length) {
    concl += '<div class="notice notice-warn">' + icon('alert') + '<strong>未取得的核心维度：</strong>' + esc(ev.missing.map(function (m) { return m.label + '（' + m.statusLabel + '）'; }).join('、')) + '。未取得不等同于无记录，请结合数据缺口阅读结论。</div>';
  }
  concl += '</div>';
  out.push('<section class="card"><div class="section-head"><div><h2 class="section-title">评估结论</h2><div class="section-sub">按评估口径 ' + esc(rubric.version) + ' 实时计算，全部公司共用同一口径</div></div>' + badgeHtml(ev) + '</div>' + concl + '</section>');

  // 2. 数据来源与完整性
  const sourceItems = rubric.sections.map(function (def) {
    const s = c.sources[def.key] || { status: 'not_fetched' };
    const st = s.status || 'not_fetched';
    let label = rubric.statusLabels[st] || st;
    if (s.lastError) label += '；最近一次失败：' + (rubric.statusLabels[s.lastError.status] || s.lastError.status);
    return '<div class="source-item"><div style="min-width:0"><div class="source-name">' + esc(def.label) + '<span class="chip">' + (def.core ? '核心' : '扩展') + '</span></div>' +
      '<div class="source-meta">' + (s.fetchedAt ? '更新于 ' + fmtDateTime(s.fetchedAt) : '尚未拉取') + '</div></div>' +
      '<span class="chip ' + statusChipClass(st) + '">' + esc(label) + '</span></div>';
  }).join('');
  let sourceBody = '';
  if (fetching) sourceBody += '<div class="notice notice-info" role="status"><span class="spinner"></span>正在从企查查拉取数据，请稍候…</div>';
  if (c.lastFetch && !c.lastFetch.ok) {
    sourceBody += '<div class="notice notice-warn">' + icon('alert') + '<strong>最近一次拉取（' + fmtDateTime(c.lastFetch.at) + '）：</strong>' + esc(c.lastFetch.message) + '</div>';
  } else if (c.lastFetch && c.lastFetch.ok) {
    sourceBody += '<div class="notice notice-ok">' + icon('check') + '<strong>最近一次拉取（' + fmtDateTime(c.lastFetch.at) + '）：</strong>' + esc(c.lastFetch.message) + '</div>';
  }
  sourceBody += '<div class="source-grid">' + sourceItems + '</div>' +
    '<p class="hint" style="margin-top:10px">核心维度已取得 ' + ev.completeness.coreOk + ' / ' + ev.completeness.coreTotal + '。企查查接口额度不足或调用失败时，对应维度标注为「未取得」，不等同于「无记录」；人工录入的信息按实际填写展示。</p>';
  out.push('<section class="card"><div class="section-head"><div><h2 class="section-title">数据来源与完整性</h2><div class="section-sub">企查查 Connector 实时接口 + 人工录入</div></div>' +
    '<button type="button" class="btn btn-sm" data-action="open-fetch" data-id="' + esc(id) + '"' + (fetching ? ' disabled' : '') + '>' + icon('refresh') + '拉取设置</button></div>' + sourceBody + '</section>');

  // 3. 工商登记信息
  const industry = facts.industry || facts.industryProfile || '';
  const hasReg = Object.keys(facts).some(function (k) { return facts[k] != null && facts[k] !== ''; });
  let regBody;
  if (!hasReg) {
    regBody = '<div class="notice notice-info">暂无工商信息。点击「拉取企查查数据」自动获取，或点击「编辑信息」人工录入。</div>';
  } else {
    regBody = '<div class="kv-grid">' +
      kv('法定代表人', facts.legalRep) + kv('登记状态', facts.status) + kv('成立日期', facts.establishedDate) +
      kv('注册资本', money(facts.registeredCapital)) + kv('实缴资本', money(facts.paidInCapital)) + kv('实缴率', paidRatio) +
      kv('参保人数', facts.socialInsuranceCount != null ? facts.socialInsuranceCount + ' 人' : '—') +
      kv('分支机构参保人数', facts.branchInsuranceCount != null ? facts.branchInsuranceCount + ' 人' : '—') +
      kv('企业类型', facts.enterpriseType) + kv('所属行业', industry) + kv('所属地区', facts.region) +
      kv('登记机关', facts.registrationAuthority) + kv('核准日期', facts.approvalDate) + kv('注册地址', facts.address, 'span-2') +
      '</div>';
  }
  out.push('<section class="card"><div class="section-head"><div><h2 class="section-title">工商基本信息</h2><div class="section-sub">主体身份、注册资本与人员规模</div></div></div>' + regBody + '</section>');

  // 4. 经营与股权
  const opKeys = ['actualController', 'shareholders', 'keyPersonnel', 'companySize', 'qualificationsSummary', 'taxpayerSummary', 'taxpayerQualification', 'revenue', 'netProfit', 'grossMargin', 'debtRatio', 'annualReportSummary', 'profileSummary'];
  const hasOp = opKeys.some(function (k) { return facts[k] != null && facts[k] !== ''; });
  let opBody;
  if (!hasOp) {
    opBody = '<div class="notice notice-info">暂无经营与股权信息。可在「拉取企查查数据」时勾选股东、实际控制人、主要人员等扩展维度，或通过「编辑信息」补充营收、毛利率、资产负债率等人工采集数据。</div>';
  } else {
    opBody = '<div class="kv-grid">' +
      kv('实际控制人', facts.actualController) + kv('企业规模', facts.companySize) + kv('纳税人资质', facts.taxpayerSummary || facts.taxpayerQualification) +
      kv('股东结构', facts.shareholders, 'span-3') + kv('主要人员', facts.keyPersonnel, 'span-3') + kv('资质摘要', facts.qualificationsSummary, 'span-3') +
      kv('年度营收', money(facts.revenue)) + kv('净利润', money(facts.netProfit)) + kv('毛利率', pct(facts.grossMargin)) +
      kv('资产负债率', pct(facts.debtRatio)) + kv('年报 / 经营摘要', facts.annualReportSummary, 'span-2') + kv('企业简介', facts.profileSummary, 'span-3') +
      '</div>';
  }
  out.push('<section class="card"><div class="section-head"><div><h2 class="section-title">经营与股权</h2><div class="section-sub">实际控制人、股东与经营规模</div></div></div>' + opBody + '</section>');

  // 5. 司法与经营风险要点
  let riskBody = '';
  const rs = c.riskScan;
  if (rs && Array.isArray(rs.factors) && rs.factors.length) {
    const pos = rs.factors.filter(function (f) { return f.count > 0; }).sort(function (a, b) { return b.count - a.count; });
    riskBody += '<p class="hint" style="margin-bottom:10px">扫描 ' + rs.factors.length + ' 项风险因子：' + pos.length + ' 项有记录、' + (rs.factors.length - pos.length) + ' 项无记录 · 拉取时间 ' + fmtDateTime(rs.fetchedAt) + '</p>';
    if (ev.redline.triggered) {
      riskBody += '<div class="notice notice-danger" style="margin-bottom:10px">' + icon('alert') + '<strong>硬性红线指标：</strong>' + esc(ev.redline.factors.map(function (f) { return f.factor + ' ' + f.count + ' 条'; }).join('、')) + '</div>';
    }
    if (pos.length) {
      const redSet = rubric.redLineFactors;
      riskBody += '<div class="table-wrap"><table class="data" aria-label="有记录的风险因子"><thead><tr><th>风险因子</th><th>条数</th><th>说明</th></tr></thead><tbody>' +
        pos.map(function (f) {
          const isRed = redSet.indexOf(f.factor) !== -1;
          return '<tr><td>' + esc(f.factor) + (isRed ? ' <span class="chip chip-danger">红线</span>' : '') + '</td><td class="num">' + f.count + '</td><td class="sub">' + (isRed ? '触发硬性红线指标' : '计入评分，明细以企查查原因为准') + '</td></tr>';
        }).join('') + '</tbody></table></div>';
    } else {
      riskBody += '<div class="notice notice-ok">' + icon('check') + '本次扫描未发现任何有记录的风险因子。</div>';
    }
  } else {
    riskBody += '<div class="notice notice-info">尚未取得自身风险扫描数据。未取得不等同于无记录，可点击「拉取企查查数据」获取 35 项风险因子扫描结果。</div>';
  }
  const rr = c.relatedRisk;
  riskBody += '<div class="related-block"><div class="sub-title">关联方风险</div>';
  if (rr) {
    riskBody += '<p style="font-size:13px;margin-bottom:6px">有风险关联方 <strong>' + rr.riskyCount + '</strong> 个 · 拉取时间 ' + fmtDateTime(rr.fetchedAt) + '</p>';
    const kc = Object.keys(rr.keyCounts || {}).filter(function (k) { return Number(rr.keyCounts[k]) > 0; });
    const redLike = ['失信被执行人', '被执行人', '严重违法', '破产重整', '税收违法', '经营异常', '惩戒名单', '限制高消费'];
    let chips = kc.map(function (k) {
      return '<span class="chip ' + (redLike.indexOf(k) !== -1 ? 'chip-danger' : 'chip-strong') + '">' + esc(k) + ' ' + rr.keyCounts[k] + ' 条</span>';
    });
    (rr.judicialTypes || []).forEach(function (x) { chips.push('<span class="chip">' + esc(x.type) + ' ' + x.count + ' 条</span>'); });
    (rr.otherRisks || []).forEach(function (x) { chips.push('<span class="chip">' + esc(x.type) + ' ' + x.count + ' 条</span>'); });
    riskBody += chips.length ? '<div class="chips">' + chips.join('') + '</div>' : '<p class="hint">未发现关联风险记录。</p>';
  } else {
    riskBody += '<p class="hint">尚未取得关联方风险扫描数据（未取得不等同于无记录）。</p>';
  }
  riskBody += '</div>';
  out.push('<section class="card"><div class="section-head"><div><h2 class="section-title">经营与司法风险要点</h2><div class="section-sub">自身风险扫描 + 关联方风险扫描</div></div></div>' + riskBody + '</section>');

  // 6. 舆情要点
  let newsBody = '';
  const nw = c.news;
  if (nw) {
    newsBody += '<p class="hint" style="margin-bottom:8px">新闻舆情共 ' + (nw.total != null ? nw.total : '—') + ' 条，本次返回样本 ' + (nw.returned != null ? nw.returned : (nw.items ? nw.items.length : 0)) + ' 条，其中消极 ' + (nw.negativeCount != null ? nw.negativeCount : 0) + ' 条 · 拉取时间 ' + fmtDateTime(nw.fetchedAt) + '</p>';
    const negs = (nw.items || []).filter(function (it) { return it.sentiment === '消极'; });
    if (negs.length) {
      newsBody += '<ul class="news-list">' + negs.map(function (it) {
        const title = it.url ? '<a class="news-title" href="' + esc(it.url) + '" target="_blank" rel="noopener noreferrer">' + esc(it.title) + '</a>' : '<span class="news-title">' + esc(it.title) + '</span>';
        return '<li>' + title + '<div class="news-meta">' + esc(it.date || '时间未知') + ' · ' + esc(it.source || '来源未知') + ' · 消极</div></li>';
      }).join('') + '</ul>';
    } else {
      newsBody += '<div class="notice notice-ok">' + icon('check') + '本次返回样本中未发现消极舆情。</div>';
    }
  } else {
    newsBody += '<div class="notice notice-info">尚未取得新闻舆情数据（未取得不等同于无记录），可点击「拉取企查查数据」获取。</div>';
  }
  out.push('<section class="card"><div class="section-head"><div><h2 class="section-title">舆情要点</h2><div class="section-sub">新闻舆情情感倾向与消极报道</div></div></div>' + newsBody + '</section>');

  // 7. 人工补充风险与合规附加项
  const risks = Array.isArray(c.manualRisks) ? c.manualRisks : [];
  let riskList = '';
  if (risks.length) {
    riskList = '<ul class="risk-list">' + risks.map(function (r) {
      return '<li class="risk-item"><div class="risk-main"><div class="risk-title">' + esc(r.title) +
        '<span class="badge ' + (SEVERITY_TONE[r.severity] || 'tone-midlow') + '">' + esc(r.severity) + '</span>' +
        '<span class="chip">' + esc(r.dimension) + '</span></div>' +
        (r.note ? '<div class="risk-note">' + esc(r.note) + '</div>' : '') + '</div>' +
        '<button type="button" class="btn btn-sm btn-ghost" data-action="remove-risk" data-id="' + esc(id) + '" data-risk="' + esc(r.id) + '" aria-label="移除风险项：' + esc(r.title) + '">' + icon('trash') + '移除</button></li>';
    }).join('') + '</ul>';
  } else {
    riskList = '<p class="hint" style="margin-bottom:10px">尚未录入人工补充风险或出海合规附加项。严重度「关注 / 重要 / 严重」分别计 +2 / +5 / +10 分，附加项合计上限 +20 分。</p>';
  }
  const quickBtns = QUICK_RISKS.map(function (q) {
    return '<button type="button" class="btn btn-sm" data-action="quick-risk" data-id="' + esc(id) + '" data-title="' + esc(q.title) + '" data-dimension="' + esc(q.dimension) + '" data-severity="' + esc(q.severity) + '" data-note="' + esc(q.note) + '">+ ' + esc(q.title) + '</button>';
  }).join('');
  const riskForm = '<form data-form="risk" data-id="' + esc(id) + '" class="inline-form" style="margin-top:12px" novalidate>' +
    '<input type="hidden" name="id" value="' + esc(id) + '" />' +
    '<div class="form-row"><label for="risk-dim">维度</label><select id="risk-dim" name="dimension">' + rubric.manualDimensions.map(function (d) { return '<option value="' + esc(d) + '">' + esc(d) + '</option>'; }).join('') + '</select></div>' +
    '<div class="form-row"><label for="risk-sev">严重度</label><select id="risk-sev" name="severity"><option value="关注">关注（+2）</option><option value="重要">重要（+5）</option><option value="严重">严重（+10）</option></select></div>' +
    '<div class="form-row" style="flex:2 1 200px"><label for="risk-title">风险项标题<span class="req">*</span></label><input id="risk-title" name="title" type="text" maxlength="80" placeholder="例如：实控人涉诉待核实" required /></div>' +
    '<div class="form-row" style="flex:1 1 220px"><label for="risk-note">说明</label><input id="risk-note" name="note" type="text" maxlength="500" placeholder="依据、来源或待核实事项" /></div>' +
    '<button type="submit" class="btn btn-primary">' + icon('plus') + '添加</button>' +
    '</form>';
  out.push('<section class="card"><div class="section-head"><div><h2 class="section-title">人工补充风险与合规附加项</h2><div class="section-sub">记录无法从接口取得的风险信号，如出口管制、竞合关系、数据待核实事项</div></div></div>' +
    riskList + '<div class="quick-risks" aria-label="快速添加常用风险项">' + quickBtns + '</div>' + riskForm + '</section>');

  // 8. 人工备注与复核事项
  out.push('<section class="card"><div class="section-head"><div><h2 class="section-title">人工备注与复核事项</h2><div class="section-sub">例如：需人工复核的失信通报原文、担保方向、注册资本口径差异等</div></div></div>' +
    '<form data-form="notes" data-id="' + esc(id) + '" novalidate>' +
    '<div class="form-row"><label for="notes-input">备注内容</label><textarea id="notes-input" name="notes" maxlength="2000" placeholder="记录人工复核进展、数据口径差异或后续跟进事项">' + esc(c.notes || '') + '</textarea></div>' +
    '<div class="form-actions"><button type="submit" class="btn btn-primary">保存备注</button></div></form></section>');

  // 9. 评分明细
  let scoreBody;
  if (!ev.evaluable) {
    scoreBody = '<div class="notice notice-info">暂无可用数据，未形成评分。请先拉取企查查数据或人工录入工商、风险信息。</div>';
  } else {
    scoreBody = '<div class="table-wrap"><table class="data" aria-label="评分明细"><thead><tr><th>维度</th><th>评分项</th><th>说明</th><th style="text-align:right">分值</th></tr></thead><tbody>' +
      ev.items.map(function (it) {
        return '<tr><td>' + esc(it.dimension) + '</td><td>' + esc(it.label) + '</td><td class="sub">' + esc(it.detail || '—') + '</td><td class="num" style="text-align:right">' + (it.points > 0 ? '+' : '') + it.points + '</td></tr>';
      }).join('') +
      '<tr><td colspan="3"><strong>合计</strong></td><td class="num" style="text-align:right"><strong>' + ev.score + '</strong></td></tr>' +
      '</tbody></table></div>';
    if (ev.unscoredFactors && ev.unscoredFactors.length) {
      scoreBody += '<p class="hint" style="margin-top:8px">未纳入评分的风险因子（仅提示）：' + esc(ev.unscoredFactors.map(function (f) { return f.factor + ' ' + f.count + ' 条'; }).join('、')) + '</p>';
    }
  }
  out.push('<section class="card"><div class="section-head"><div><h2 class="section-title">评分明细</h2><div class="section-sub">评估口径 ' + esc(rubric.version) + '（生效 ' + esc(rubric.effectiveDate) + '）· <a href="#/rubric">查看完整口径</a></div></div></div>' + scoreBody + '</section>');

  return out.join('');
}

// ---------------- 横向对比 ----------------

function factorCount(c, name) {
  if (!c.riskScan || !Array.isArray(c.riskScan.factors)) return null;
  const f = c.riskScan.factors.find(function (x) { return x.factor === name; });
  return f ? f.count : null;
}

function dangerCountCell(c, name) {
  const v = factorCount(c, name);
  if (v == null) return '<span class="sub">—</span>';
  if (v > 0) return '<span class="chip chip-danger">' + v + ' 条</span>';
  return '<span class="sub">0 条</span>';
}

function paidRatioText(c) {
  const f = c.facts || {};
  if (!(Number(f.registeredCapital) > 0) || f.paidInCapital == null) return '—';
  return (Number(f.paidInCapital) / Number(f.registeredCapital) * 100).toFixed(1) + '%';
}

function compareRows() {
  return [
    { label: '合作场景', render: function (c) { return esc(c.scenario || '—'); } },
    { label: '风险等级', render: function (c) { return badgeHtml(c.evaluation); } },
    { label: '综合风险分', render: function (c) { return c.evaluation.evaluable ? '<strong>' + c.evaluation.score + '</strong>' : '—'; } },
    { label: '合作建议', render: function (c) { return esc(c.evaluation.recommendation || '—'); } },
    { label: '红线指标', render: function (c) {
      if (!c.evaluation.evaluable) return '—';
      return c.evaluation.redline.triggered ? '<span class="chip chip-danger">已触发</span>' : '<span class="chip chip-ok">未触发</span>';
    } },
    { label: '核心数据完整性', render: function (c) { return c.evaluation.completeness.coreOk + ' / ' + c.evaluation.completeness.coreTotal; } },
    { label: '登记状态', render: function (c) { return esc(dash((c.facts || {}).status)); } },
    { label: '成立日期', render: function (c) { return esc(dash((c.facts || {}).establishedDate)); } },
    { label: '注册资本', render: function (c) { return esc(money((c.facts || {}).registeredCapital)); } },
    { label: '实缴资本', render: function (c) { return esc(money((c.facts || {}).paidInCapital)); } },
    { label: '实缴率', render: function (c) { return esc(paidRatioText(c)); } },
    { label: '参保人数', render: function (c) { const v = (c.facts || {}).socialInsuranceCount; return v != null ? esc(v + ' 人') : '—'; } },
    { label: '实际控制人', render: function (c) { return esc(dash((c.facts || {}).actualController)); } },
    { label: '失信信息', render: function (c) { return dangerCountCell(c, '失信信息'); } },
    { label: '被执行人', render: function (c) { return dangerCountCell(c, '被执行人'); } },
    { label: '经营异常', render: function (c) { return dangerCountCell(c, '经营异常'); } },
    { label: '行政处罚', render: function (c) { return dangerCountCell(c, '行政处罚'); } },
    { label: '裁判文书', render: function (c) { return dangerCountCell(c, '裁判文书'); } },
    { label: '开庭公告', render: function (c) { return dangerCountCell(c, '开庭公告'); } },
    { label: '担保信息', render: function (c) { return dangerCountCell(c, '担保信息'); } },
    { label: '消极舆情', render: function (c) { return c.news ? (c.news.negativeCount || 0) + ' 条' : '<span class="sub">—</span>'; } },
    { label: '有风险关联方', render: function (c) { return c.relatedRisk ? c.relatedRisk.riskyCount + ' 个' : '<span class="sub">—</span>'; } },
    { label: '附加风险项', render: function (c) { return (c.manualRisks || []).length + ' 项'; } },
  ];
}

function renderCompare() {
  const all = runtime.data.companies;
  const out = [];
  out.push('<section class="card"><div class="section-head"><div><h2 class="section-title">横向对比</h2><div class="section-sub">选择 2–5 家公司，按同一评估口径并排比较关键事实、风险要点与结论</div></div>' +
    (ui.compareIds.length ? '<button type="button" class="btn btn-sm" data-action="compare-clear">清空所选</button>' : '') + '</div>');
  if (all.length === 0) {
    out.push('<div class="empty"><div class="empty-icon">' + icon('scale') + '</div><h3>还没有可对比的公司</h3><p>请先在公司列表录入候选公司，再回到这里选择对比。</p><div class="empty-actions"><a class="btn btn-primary" href="#/list">去录入公司</a></div></div></section>');
    return out.join('');
  }
  out.push('<div class="compare-selector" aria-label="选择参与对比的公司">' + all.map(function (c) {
    const checked = ui.compareIds.indexOf(c.id) !== -1;
    return '<label class="compare-chip' + (checked ? ' checked' : '') + '"><input type="checkbox" id="cmp-' + esc(c.id) + '" data-action="toggle-compare" data-id="' + esc(c.id) + '"' + (checked ? ' checked' : '') + ' />' + esc(c.name) + '</label>';
  }).join('') + '</div>');
  out.push('<p class="hint" style="margin-top:10px">已选 ' + ui.compareIds.length + ' / 5 家。勾选变化会即时更新下方对比结果。</p></section>');

  const selected = ui.compareIds.map(findCompany).filter(Boolean);
  if (selected.length < 2) {
    out.push('<section class="card"><div class="empty"><div class="empty-icon">' + icon('scale') + '</div><h3>' + (selected.length === 1 ? '再选择至少一家公司' : '请选择至少两家公司') + '</h3><p>在上方勾选候选公司后，这里会展示并排对比表与各家结论摘要。</p></div></section>');
    return out.join('');
  }

  const rows = compareRows();
  let table = '<div class="table-wrap"><table class="data" aria-label="候选公司横向对比"><thead><tr><th class="sticky-col">对比指标</th>' +
    selected.map(function (c) { return '<th><a href="#/company/' + encodeURIComponent(c.id) + '">' + esc(c.name) + '</a></th>'; }).join('') + '</tr></thead><tbody>';
  rows.forEach(function (row) {
    table += '<tr><td class="sticky-col">' + esc(row.label) + '</td>' + selected.map(function (c) { return '<td>' + row.render(c) + '</td>'; }).join('') + '</tr>';
  });
  table += '</tbody></table></div>';
  out.push('<section class="card"><div class="section-head"><div><h2 class="section-title">对比表</h2><div class="section-sub">数值与结论随各公司数据与统一口径实时计算</div></div></div>' + table + '</section>');

  out.push('<section class="card"><div class="section-head"><div><h2 class="section-title">结论摘要</h2><div class="section-sub">各公司风险等级、主要风险要点与数据缺口</div></div></div><div class="compare-summary">' +
    selected.map(function (c) {
      const ev = c.evaluation;
      const top = ev.evaluable ? ev.items.filter(function (i) { return i.points > 0; }).sort(function (a, b) { return b.points - a.points; }).slice(0, 3) : [];
      let s = '<div class="compare-summary-card"><h4>' + esc(c.name) + '</h4>' +
        '<div class="detail-title-row" style="gap:6px">' + badgeHtml(ev) + '<span class="sub">' + esc(ev.recommendation) + '</span></div>' +
        '<p style="font-size:13px;margin-top:8px">' + esc(ev.levelDesc) + '</p>';
      if (top.length) s += '<div class="chips">' + top.map(function (it) { return '<span class="chip chip-strong">' + esc(it.label) + ' +' + it.points + '</span>'; }).join('') + '</div>';
      if (ev.evaluable && !top.length) s += '<p class="hint" style="margin-top:6px">未发现计分风险项。</p>';
      if (ev.missing.length) s += '<p class="hint" style="margin-top:8px">未取得核心维度：' + esc(ev.missing.map(function (m) { return m.label; }).join('、')) + '</p>';
      s += '<div style="margin-top:10px"><a class="btn btn-sm" href="#/company/' + encodeURIComponent(c.id) + '">查看详情</a></div></div>';
      return s;
    }).join('') + '</div></section>');
  return out.join('');
}

// ---------------- 评估口径与数据源 ----------------

function renderRubric() {
  const r = runtime.data.rubric;
  const conn = runtime.data.connector || {};
  const out = [];

  out.push('<section class="card"><div class="section-head"><div><h2 class="section-title">评估口径 ' + esc(r.version) + '</h2><div class="section-sub">生效日期 ' + esc(r.effectiveDate) + ' · 适用全部候选公司（含后续追加）</div></div><span class="badge tone-midlow">统一口径</span></div>' +
    '<div class="notice notice-info">评分在每次读取时按同一口径实时计算：后续追加的新公司与既有公司使用同一套规则、权重与阈值，界面不提供修改口径的入口，以保证反复评估结果可比。</div></section>');

  // 数据源
  let connNotice;
  if (conn.available) {
    connNotice = '<div class="notice notice-ok">' + icon('check') + '<strong>企查查 Connector 已接入：</strong>' + esc(conn.message || '') + ' · 检查时间 ' + fmtDateTime(conn.checkedAt) + '</div>';
  } else {
    connNotice = '<div class="notice notice-warn">' + icon('alert') + '<strong>未检测到可用的企查查数据通道：</strong>' + esc(conn.message || '连接器不可用') + '。仍可通过「编辑信息」与「人工补充风险」完成评估。</div>';
  }
  const coreDefs = r.sections.filter(function (s) { return s.core; });
  const optDefs = r.sections.filter(function (s) { return !s.core; });
  out.push('<section class="card"><div class="section-head"><div><h2 class="section-title">可接入的数据来源</h2><div class="section-sub">工商 · 经营与股权 · 司法风险 · 舆情</div></div></div>' +
    connNotice +
    '<div class="source-grid" style="margin-top:10px">' +
    coreDefs.map(function (s) { return '<div class="source-item"><div class="source-name">' + esc(s.label) + '<span class="chip">核心自动拉取</span></div></div>'; }).join('') +
    optDefs.map(function (s) { return '<div class="source-item"><div class="source-name">' + esc(s.label) + '<span class="chip">扩展可选拉取</span></div></div>'; }).join('') +
    '</div>' +
    '<ul style="margin:12px 0 0;padding-left:18px;font-size:13px;line-height:1.8">' +
    '<li><strong>工商与经营：</strong>企查查连接器的工商登记、企业画像、股东、实际控制人、主要人员、资质证书、纳税人资质；</li>' +
    '<li><strong>司法与经营风险：</strong>企查查 35 项自身风险因子扫描（失信、被执行、限高、裁判文书、立案、开庭、行政处罚、经营异常、担保等）与关联方风险扫描；</li>' +
    '<li><strong>舆情：</strong>企查查新闻舆情（含积极/中立/消极情感类型与来源）；</li>' +
    '<li><strong>人工录入：</strong>营收、净利润、毛利率、资产负债率、年报摘要、人工补充风险与出海合规附加项、复核备注。</li>' +
    '</ul>' +
    '<p class="hint" style="margin-top:10px">目前仅接入企查查连接器这一类工商/司法/舆情数据源，未接入其他独立司法或舆情专源。企查查接口额度不足或调用失败时，对应维度标注为「未取得」，不等同于「无记录」；可在「编辑信息」或「人工补充风险」中补录并标明依据。</p></section>');

  // 评分规则
  out.push('<section class="card"><div class="section-head"><div><h2 class="section-title">评分规则</h2><div class="section-sub">基础分 0，按命中项累加；总分 100 封顶；任一硬性红线指标命中时风险分下限 35、等级不低于「中高」</div></div></div>' +
    r.factorRules.map(function (g) {
      return '<h3 class="sub-title" style="margin-top:12px">' + esc(g.group) + '</h3><div class="table-wrap"><table class="data rubric-table"><thead><tr><th>规则 / 因子</th><th>分值</th></tr></thead><tbody>' +
        g.items.map(function (it) { return '<tr><td>' + esc(it[0]) + '</td><td>' + esc(it[1]) + '</td></tr>'; }).join('') + '</tbody></table></div>';
    }).join('') + '</section>');

  // 等级阈值与合作建议
  out.push('<section class="card"><div class="section-head"><div><h2 class="section-title">风险等级、合作建议与阈值</h2><div class="section-sub">结构化结论由综合风险分唯一映射，另附数据完整性与红线提示</div></div></div>' +
    '<div class="table-wrap"><table class="data"><thead><tr><th>风险等级</th><th>分数区间</th><th>合作建议</th><th>说明</th></tr></thead><tbody>' +
    r.levels.map(function (l) {
      const range = l.max == null ? l.min + ' 分及以上' : l.min + '–' + l.max + ' 分';
      return '<tr><td><span class="badge tone-' + esc(l.tone) + '">' + esc(l.level) + '</span></td><td class="num">' + range + '</td><td>' + esc(l.recommendation) + '</td><td class="sub">' + esc(l.desc) + '</td></tr>';
    }).join('') +
    '<tr><td><span class="badge tone-none">待评估</span></td><td>—</td><td>待补充数据后评估</td><td class="sub">尚未取得工商、风险或人工录入信息，不给出合作建议。</td></tr>' +
    '</tbody></table></div>' +
    '<h3 class="sub-title" style="margin-top:14px">合作场景提示</h3><div class="table-wrap"><table class="data"><thead><tr><th>合作场景</th><th>合同与风控提示</th></tr></thead><tbody>' +
    r.scenarios.map(function (s) { return '<tr><td>' + esc(s) + '</td><td>' + esc(r.scenarioTips[s] || '') + '</td></tr>'; }).join('') + '</tbody></table></div></section>');

  // 导出格式
  out.push('<section class="card"><div class="section-head"><div><h2 class="section-title">导出格式要求</h2><div class="section-sub">按公司维度分别导出独立的风险报告文件</div></div></div>' +
    '<div class="table-wrap"><table class="data"><thead><tr><th>格式</th><th>扩展名</th><th>用途</th></tr></thead><tbody>' +
    r.exportFormats.map(function (f) { return '<tr><td>' + esc(f.label) + '</td><td class="num">' + esc(f.ext) + '</td><td>' + esc(f.desc) + '</td></tr>'; }).join('') + '</tbody></table></div>' +
    '<p class="hint" style="margin-top:10px">文件名：<code>&lt;公司名称&gt;_供应商风险报告.&lt;扩展名&gt;</code>。每份报告包含结论速览、评分明细、工商基本信息、经营与股权、司法与经营风险要点、舆情要点、人工补充风险与合规附加项、人工备注与复核事项、数据来源与未取得项。CSV 采用 UTF-8 带 BOM，便于 Excel 直接打开。</p></section>');

  return out.join('');
}

// ---------------- 弹窗 ----------------

function renderModal() {
  const m = runtime.modal;
  if (!m) return '';
  let inner = '';
  if (m.type === 'add') inner = modalAdd();
  else if (m.type === 'batch') inner = modalBatch();
  else if (m.type === 'fetch') inner = modalFetch(m.id);
  else if (m.type === 'edit') inner = modalEdit(m.id);
  else if (m.type === 'delete') inner = modalDelete(m.id);
  else if (m.type === 'preview') inner = modalPreview();
  else return '';
  return '<div class="modal-backdrop" data-action="backdrop"><div class="modal' + (m.type === 'delete' ? ' modal-narrow' : '') + '" role="dialog" aria-modal="true" aria-labelledby="modal-title">' + inner + '</div></div>';
}

function modalHead(title) {
  return '<div class="modal-head"><h2 class="modal-title" id="modal-title">' + esc(title) + '</h2><button type="button" class="modal-close" data-action="close-modal" aria-label="关闭弹窗">' + icon('close') + '</button></div>';
}

function scenarioOptions(selected) {
  return runtime.data.rubric.scenarios.map(function (s) {
    return '<option value="' + esc(s) + '"' + (s === selected ? ' selected' : '') + '>' + esc(s) + '</option>';
  }).join('');
}

function modalAdd() {
  return modalHead('新增候选公司') +
    '<p class="modal-desc">录入公司名称与合作场景；工商、司法、舆情数据可在创建后从企查查拉取，或人工补充。</p>' +
    '<form data-form="add" novalidate>' +
    '<div class="form-grid">' +
    '<div class="form-row full"><label for="add-name">公司名称<span class="req">*</span></label><input id="add-name" data-autofocus name="name" type="text" maxlength="120" placeholder="请输入完整工商注册名称" required /></div>' +
    '<div class="form-row"><label for="add-scenario">合作场景</label><select id="add-scenario" name="scenario">' + scenarioOptions('我方付款采购') + '</select></div>' +
    '<div class="form-row"><label for="add-credit">统一社会信用代码（选填）</label><input id="add-credit" name="creditCode" type="text" maxlength="32" placeholder="拉取企查查数据时将自动补全" /></div>' +
    '<div class="form-row full"><label for="add-notes">备注（选填）</label><textarea id="add-notes" name="notes" maxlength="2000" placeholder="录入批次、背景或复核事项"></textarea></div>' +
    '</div>' +
    '<div class="form-actions"><button type="button" class="btn" data-action="close-modal">取消</button><button type="submit" class="btn btn-primary">创建并查看</button></div>' +
    '</form>';
}

function modalBatch() {
  return modalHead('批量录入候选公司') +
    '<p class="modal-desc">每行输入一个公司名称，所有公司沿用同一合作场景与同一评估口径；重复或已存在的名称会自动跳过。</p>' +
    '<form data-form="batch" novalidate>' +
    '<div class="form-grid">' +
    '<div class="form-row full"><label for="batch-names">公司名称列表<span class="req">*</span></label><textarea id="batch-names" data-autofocus name="names" rows="8" placeholder="每行一个公司名称，例如：&#10;翰林汇信息产业股份有限公司&#10;北京鑫宇兴业科技有限公司&#10;中电长城科技有限公司"></textarea></div>' +
    '<div class="form-row"><label for="batch-scenario">合作场景</label><select id="batch-scenario" name="scenario">' + scenarioOptions('我方付款采购') + '</select></div>' +
    '<div class="form-row"><label for="batch-notes">备注（选填）</label><input id="batch-notes" name="notes" type="text" maxlength="2000" placeholder="例如：2026-12 供应商准入批次" /></div>' +
    '</div>' +
    '<div class="form-actions"><button type="button" class="btn" data-action="close-modal">取消</button><button type="submit" class="btn btn-primary">添加公司</button></div>' +
    '</form>';
}

function modalFetch(id) {
  const c = findCompany(id);
  if (!c) return modalHead('拉取企查查数据') + '<p class="modal-desc">未找到该公司。</p>';
  const r = runtime.data.rubric;
  const core = r.sections.filter(function (s) { return s.core; });
  const opt = r.sections.filter(function (s) { return !s.core; });
  return modalHead('从企查查拉取数据') +
    '<p class="modal-desc">公司：<strong>' + esc(c.name) + '</strong>。先做企业名称精确匹配，再按统一社会信用代码拉取下列维度；每项调用都会消耗企查查接口额度，额度不足或失败的维度会标注为「未取得」。</p>' +
    '<form data-form="fetch" data-id="' + esc(id) + '" novalidate>' +
    '<div class="form-group-title">核心维度（默认拉取）</div>' +
    '<div class="check-grid">' + core.map(function (s) { return '<div class="check-item"><span class="chip chip-ok">必选</span><span>' + esc(s.label) + '</span></div>'; }).join('') + '</div>' +
    '<div class="form-group-title">扩展维度（可选）</div>' +
    '<div class="check-grid">' + opt.map(function (s) {
      return '<label class="check-item"><input type="checkbox" name="optional" value="' + esc(s.key) + '" /><span>' + esc(s.label) + '</span></label>';
    }).join('') + '</div>' +
    '<div class="form-actions"><button type="button" class="btn" data-action="close-modal">取消</button><button type="submit" data-autofocus class="btn btn-primary">' + icon('refresh') + '开始拉取</button></div>' +
    '</form>';
}

function factField(label, key, type, value, extra) {
  const v = value == null ? '' : String(value);
  return '<div class="form-row' + (extra && extra.full ? ' full' : '') + '"><label for="f-' + esc(key) + '">' + esc(label) + '</label>' +
    '<input id="f-' + esc(key) + '" data-fact="' + esc(key) + '" type="' + (type || 'text') + '"' + (type === 'number' ? ' step="any" min="0"' : '') + ' value="' + esc(v) + '" /></div>';
}

function factTextarea(label, key, value) {
  return '<div class="form-row full"><label for="f-' + esc(key) + '">' + esc(label) + '</label><textarea id="f-' + esc(key) + '" data-fact="' + esc(key) + '" rows="2">' + esc(value || '') + '</textarea></div>';
}

function modalEdit(id) {
  const c = findCompany(id);
  if (!c) return modalHead('编辑信息') + '<p class="modal-desc">未找到该公司。</p>';
  const f = c.facts || {};
  return modalHead('编辑公司信息') +
    '<p class="modal-desc">人工录入或修正工商、经营与股权信息；保存后立即按统一口径重新评分。留空表示该项暂无数据。</p>' +
    '<form data-form="edit" data-id="' + esc(id) + '" novalidate>' +
    '<div class="form-grid">' +
    '<div class="form-row full"><label for="edit-name">公司名称<span class="req">*</span></label><input id="edit-name" data-autofocus name="name" type="text" maxlength="120" value="' + esc(c.name) + '" required /></div>' +
    '<div class="form-row"><label for="e-scenario">合作场景</label><select id="e-scenario" name="scenario">' + scenarioOptions(c.scenario) + '</select></div>' +
    '<div class="form-row"><label for="e-credit">统一社会信用代码</label><input id="e-credit" name="creditCode" type="text" maxlength="32" value="' + esc(c.creditCode || '') + '" /></div>' +
    '</div>' +
    '<div class="form-group-title">工商登记</div>' +
    '<div class="form-grid three">' +
    factField('法定代表人', 'legalRep', 'text', f.legalRep) +
    factField('登记状态', 'status', 'text', f.status) +
    factField('成立日期（YYYY-MM-DD）', 'establishedDate', 'text', f.establishedDate) +
    factField('注册资本（万元）', 'registeredCapital', 'number', f.registeredCapital) +
    factField('实缴资本（万元）', 'paidInCapital', 'number', f.paidInCapital) +
    factField('参保人数', 'socialInsuranceCount', 'number', f.socialInsuranceCount) +
    factField('分支机构参保人数', 'branchInsuranceCount', 'number', f.branchInsuranceCount) +
    factField('企业类型', 'enterpriseType', 'text', f.enterpriseType) +
    factField('核准日期（YYYY-MM-DD）', 'approvalDate', 'text', f.approvalDate) +
    factField('所属行业', 'industry', 'text', f.industry) +
    factField('所属地区', 'region', 'text', f.region) +
    factField('登记机关', 'registrationAuthority', 'text', f.registrationAuthority) +
    factField('注册地址', 'address', 'text', f.address, { full: true }) +
    '</div>' +
    '<div class="form-group-title">经营与股权</div>' +
    '<div class="form-grid three">' +
    factField('实际控制人', 'actualController', 'text', f.actualController, { full: true }) +
    factField('企业规模', 'companySize', 'text', f.companySize) +
    factField('纳税人资质', 'taxpayerSummary', 'text', f.taxpayerSummary || f.taxpayerQualification) +
    factField('年度营收（万元）', 'revenue', 'number', f.revenue) +
    factField('净利润（万元）', 'netProfit', 'number', f.netProfit) +
    factField('毛利率（%）', 'grossMargin', 'number', f.grossMargin) +
    factField('资产负债率（%）', 'debtRatio', 'number', f.debtRatio) +
    factField('资质摘要', 'qualificationsSummary', 'text', f.qualificationsSummary, { full: true }) +
    factTextarea('股东结构', 'shareholders', f.shareholders) +
    factTextarea('主要人员', 'keyPersonnel', f.keyPersonnel) +
    factTextarea('年报 / 经营摘要', 'annualReportSummary', f.annualReportSummary) +
    factTextarea('企业简介', 'profileSummary', f.profileSummary) +
    '</div>' +
    '<div class="form-actions"><button type="button" class="btn" data-action="close-modal">取消</button><button type="submit" class="btn btn-primary">保存并重新评估</button></div>' +
    '</form>';
}

function modalDelete(id) {
  const c = findCompany(id);
  if (!c) return modalHead('删除公司') + '<p class="modal-desc">未找到该公司。</p>';
  return modalHead('确认删除') +
    '<p class="modal-desc">确定删除「<strong>' + esc(c.name) + '</strong>」吗？该公司的工商与风险数据、人工附加项与备注将一并从本地删除，且无法恢复。</p>' +
    '<form data-form="delete" data-id="' + esc(id) + '">' +
    '<div class="form-actions"><button type="button" class="btn" data-action="close-modal">取消</button><button type="submit" data-autofocus class="btn btn-danger-solid">确认删除</button></div>' +
    '</form>';
}

function modalPreview() {
  const p = runtime.preview;
  if (!p) return '';
  return modalHead('风险报告预览') +
    '<p class="modal-desc">' + esc(p.filename) + ' · 以下为 Markdown 全文。可复制到任意文档工具保存，也可用导出按钮直接下载文件。</p>' +
    '<pre class="preview-pre" tabindex="0">' + esc(p.content) + '</pre>' +
    '<div class="form-actions"><button type="button" class="btn" data-action="close-modal">关闭</button><button type="button" class="btn btn-primary" data-action="copy-preview">' + icon('copy') + '复制全文</button></div>';
}

// ---------------- 操作与事件 ----------------

function openModal(modal, focusId) {
  runtime.modal = modal;
  runtime.pendingFocus = focusId || 'modal-autofocus';
  render();
}

function closeModal() {
  runtime.modal = null;
  runtime.preview = null;
  runtime.pendingFocus = null;
  render();
}

async function patchCompany(id, patch) {
  const res = await api('/api/companies/' + encodeURIComponent(id), { method: 'PATCH', body: patch });
  runtime.data = res.state;
  return res;
}

async function doExport(id, format) {
  const c = findCompany(id);
  try {
    const res = await fetch('/api/companies/' + encodeURIComponent(id) + '/export?format=' + encodeURIComponent(format));
    if (!res.ok) {
      let msg = '导出失败（' + res.status + '）';
      try { const j = await res.json(); if (j && j.error && j.error.message) msg = j.error.message; } catch (e) { /* 保留默认 */ }
      throw new Error(msg);
    }
    const blob = await res.blob();
    const safeName = ((c && c.name) || 'company').replace(/[<>:"|?*]/g, '_');
    const ext = format === 'md' ? 'md' : format;
    const name = safeName + '_供应商风险报告.' + ext;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 8000);
    showToast('已生成 ' + name + '。若窗口未自动保存文件，可使用「预览 / 复制全文」。');
  } catch (e) {
    showToast((e && e.message) || '导出失败，请重试。', 'error');
  }
}

async function openPreview(id) {
  try {
    const res = await api('/api/companies/' + encodeURIComponent(id) + '/report');
    runtime.preview = { id: id, filename: res.filename, content: res.content };
    openModal({ type: 'preview' }, null);
  } catch (e) {
    showToast((e && e.message) || '预览失败，请重试。', 'error');
  }
}

async function copyPreview() {
  const p = runtime.preview;
  if (!p) return;
  try {
    await navigator.clipboard.writeText(p.content);
    showToast('报告全文已复制到剪贴板。');
  } catch (e) {
    showToast('复制失败，请手动选中预览文本后复制。', 'error');
  }
}

async function removeRisk(id, riskId) {
  await patchCompany(id, { removeManualRiskId: riskId });
  showToast('已移除风险项。');
  render();
}

async function addQuickRisk(id, el) {
  const c = findCompany(id);
  if (!c) return;
  const title = el.getAttribute('data-title') || '';
  if ((c.manualRisks || []).some(function (r) { return r.title === title; })) {
    showToast('该风险项已存在。');
    return;
  }
  await patchCompany(id, { manualRisk: {
    title: title,
    dimension: el.getAttribute('data-dimension') || '其他',
    severity: el.getAttribute('data-severity') || '关注',
    note: el.getAttribute('data-note') || '',
  } });
  showToast('已添加风险项：' + title);
  render();
}

async function submitAdd(form) {
  const name = String((form.querySelector('[name="name"]') || {}).value || '').trim();
  if (!name) throw new Error('请填写公司名称。');
  const res = await api('/api/companies', { method: 'POST', body: {
    name: name,
    scenario: String((form.querySelector('[name="scenario"]') || {}).value || ''),
    creditCode: String((form.querySelector('[name="creditCode"]') || {}).value || ''),
    notes: String((form.querySelector('[name="notes"]') || {}).value || ''),
  } });
  runtime.data = res.state;
  runtime.modal = null;
  runtime.pendingFocus = null;
  if (res.added && res.added.length) {
    showToast('已添加：' + res.added[0].name);
    location.hash = '#/company/' + encodeURIComponent(res.added[0].id);
    render();
  } else {
    showToast('公司已存在，未重复添加。');
    render();
  }
}

async function submitBatch(form) {
  const raw = String((form.querySelector('[name="names"]') || {}).value || '');
  const names = raw.split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean);
  if (names.length === 0) throw new Error('请至少输入一个公司名称（每行一个）。');
  const res = await api('/api/companies', { method: 'POST', body: {
    names: names,
    scenario: String((form.querySelector('[name="scenario"]') || {}).value || ''),
    notes: String((form.querySelector('[name="notes"]') || {}).value || ''),
  } });
  runtime.data = res.state;
  runtime.modal = null;
  runtime.pendingFocus = null;
  const skipped = res.skipped || [];
  let msg = '已添加 ' + (res.added ? res.added.length : 0) + ' 家公司';
  if (skipped.length) {
    msg += '，跳过 ' + skipped.length + ' 家（' + skipped.slice(0, 3).map(function (s) { return s.name + '：' + s.reason; }).join('；') + (skipped.length > 3 ? ' 等' : '') + '）';
  }
  showToast(msg);
  if (currentRoute().name !== 'list') location.hash = '#/list';
  render();
}

async function submitFetch(form) {
  const id = form.getAttribute('data-id');
  const optional = Array.prototype.slice.call(form.querySelectorAll('input[name="optional"]:checked')).map(function (x) { return x.value; });
  runtime.modal = null;
  runtime.pendingFocus = null;
  runtime.fetching.add(id);
  render();
  const ctrl = new AbortController();
  const timer = setTimeout(function () { ctrl.abort(); }, 120000);
  try {
    const res = await api('/api/companies/' + encodeURIComponent(id) + '/fetch', { method: 'POST', body: { optional: optional }, signal: ctrl.signal });
    runtime.data = res.state;
    const f = res.fetch || {};
    showToast(f.message || '拉取完成。', f.anchorOk ? 'info' : 'error');
  } finally {
    clearTimeout(timer);
    runtime.fetching.delete(id);
    render();
  }
}

async function submitEdit(form) {
  const id = form.getAttribute('data-id');
  const facts = {};
  Array.prototype.forEach.call(form.querySelectorAll('[data-fact]'), function (inp) {
    facts[inp.getAttribute('data-fact')] = inp.value;
  });
  const name = String((form.querySelector('[name="name"]') || {}).value || '').trim();
  if (!name) throw new Error('公司名称不能为空。');
  const res = await api('/api/companies/' + encodeURIComponent(id), { method: 'PATCH', body: {
    name: name,
    scenario: String((form.querySelector('[name="scenario"]') || {}).value || ''),
    creditCode: String((form.querySelector('[name="creditCode"]') || {}).value || ''),
    facts: facts,
  } });
  runtime.data = res.state;
  runtime.modal = null;
  runtime.pendingFocus = null;
  showToast('已保存公司信息并重新评估。');
  render();
}

async function submitDelete(form) {
  const id = form.getAttribute('data-id');
  const res = await api('/api/companies/' + encodeURIComponent(id), { method: 'DELETE' });
  runtime.data = res.state;
  runtime.modal = null;
  runtime.pendingFocus = null;
  ui.compareIds = ui.compareIds.filter(function (x) { return x !== id; });
  saveView();
  showToast('已删除：' + ((res.removed && res.removed.name) || '该公司'));
  if (currentRoute().name === 'detail') {
    location.hash = '#/list';
  }
  render();
}

async function submitRisk(form) {
  const id = form.getAttribute('data-id');
  const title = String((form.querySelector('[name="title"]') || {}).value || '').trim();
  if (!title) throw new Error('请填写风险项标题。');
  await patchCompany(id, { manualRisk: {
    dimension: String((form.querySelector('[name="dimension"]') || {}).value || '其他'),
    severity: String((form.querySelector('[name="severity"]') || {}).value || '关注'),
    title: title,
    note: String((form.querySelector('[name="note"]') || {}).value || ''),
  } });
  showToast('已添加风险项：' + title);
  render();
}

async function submitNotes(form) {
  const id = form.getAttribute('data-id');
  const notes = String((form.querySelector('[name="notes"]') || {}).value || '');
  await patchCompany(id, { notes: notes });
  showToast('备注已保存。');
  render();
}

document.addEventListener('click', function (e) {
  const el = e.target && e.target.closest ? e.target.closest('[data-action]') : null;
  if (!el) return;
  const action = el.getAttribute('data-action');
  if (action === 'toggle-compare') return;
  if (action === 'backdrop') {
    if (e.target === el) closeModal();
    return;
  }
  const id = el.getAttribute('data-id');
  const run = function (fn) { Promise.resolve().then(fn).catch(function (err) { showToast((err && err.message) || '操作失败，请重试。', 'error'); }); };
  if (action === 'open-add') { openModal({ type: 'add' }); return; }
  if (action === 'open-batch') { openModal({ type: 'batch' }); return; }
  if (action === 'close-modal') { closeModal(); return; }
  if (action === 'open-fetch') { if (id) openModal({ type: 'fetch', id: id }); return; }
  if (action === 'edit-company') { if (id) openModal({ type: 'edit', id: id }); return; }
  if (action === 'delete-company') { if (id) openModal({ type: 'delete', id: id }); return; }
  if (action === 'export') { if (id) run(function () { return doExport(id, el.getAttribute('data-format') || 'md'); }); return; }
  if (action === 'open-preview') { if (id) run(function () { return openPreview(id); }); return; }
  if (action === 'copy-preview') { run(copyPreview); return; }
  if (action === 'remove-risk') { if (id) run(function () { return removeRisk(id, el.getAttribute('data-risk')); }); return; }
  if (action === 'quick-risk') { if (id) run(function () { return addQuickRisk(id, el); }); return; }
  if (action === 'clear-filters') { ui.query = ''; ui.level = 'all'; ui.scenario = 'all'; saveView(); render(); return; }
  if (action === 'compare-clear') { ui.compareIds = []; saveView(); render(); return; }
  if (action === 'reload') { runtime.loading = true; runtime.loadError = null; render(); run(init); return; }
});

document.addEventListener('input', function (e) {
  const t = e.target;
  if (t && t.id === 'search-input') {
    ui.query = t.value;
    ui.focusId = 'search-input';
    saveView();
    render();
  }
});

document.addEventListener('change', function (e) {
  const t = e.target;
  if (!t) return;
  if (t.getAttribute && t.getAttribute('data-action') === 'toggle-compare') {
    const id = t.getAttribute('data-id');
    const idx = ui.compareIds.indexOf(id);
    if (t.checked) {
      if (idx === -1) {
        if (ui.compareIds.length >= 5) {
          t.checked = false;
          showToast('最多同时对比 5 家公司，请先取消其他选择。');
          return;
        }
        ui.compareIds.push(id);
      }
    } else if (idx !== -1) {
      ui.compareIds.splice(idx, 1);
    }
    saveView();
    ui.focusId = 'cmp-' + id;
    render();
    return;
  }
  if (t.id === 'level-filter') { ui.level = t.value; ui.focusId = 'level-filter'; saveView(); render(); return; }
  if (t.id === 'scenario-filter') { ui.scenario = t.value; ui.focusId = 'scenario-filter'; saveView(); render(); return; }
});

document.addEventListener('submit', function (e) {
  const form = e.target && e.target.closest ? e.target.closest('form[data-form]') : null;
  if (!form) return;
  e.preventDefault();
  if (runtime.submitting) return;
  runtime.submitting = true;
  const type = form.getAttribute('data-form');
  let p;
  if (type === 'add') p = submitAdd(form);
  else if (type === 'batch') p = submitBatch(form);
  else if (type === 'fetch') p = submitFetch(form);
  else if (type === 'edit') p = submitEdit(form);
  else if (type === 'delete') p = submitDelete(form);
  else if (type === 'risk') p = submitRisk(form);
  else if (type === 'notes') p = submitNotes(form);
  else p = Promise.resolve();
  Promise.resolve(p).catch(function (err) {
    showToast((err && err.message) || '操作失败，请重试。', 'error');
  }).then(function () {
    runtime.submitting = false;
  });
});

document.addEventListener('keydown', function (e) {
  if (e.key === 'Escape' && runtime.modal) {
    if (runtime.fetching.size > 0 && runtime.modal && runtime.modal.type === 'preview') { runtime.modal = null; runtime.preview = null; render(); return; }
    closeModal();
  }
});

window.addEventListener('hashchange', function () {
  runtime.pendingFocus = null;
  runtime.focusId = null;
  render();
});

// ---------------- 渲染与启动 ----------------

function afterRender() {
  let target = null;
  if (runtime.pendingFocus) {
    if (runtime.pendingFocus === 'modal-autofocus') {
      target = document.querySelector('[role="dialog"] [data-autofocus]') || document.querySelector('[role="dialog"] button');
    } else {
      target = document.getElementById(runtime.pendingFocus);
    }
    runtime.pendingFocus = null;
  } else if (runtime.focusId) {
    target = document.getElementById(runtime.focusId);
  }
  runtime.focusId = null;
  if (target && typeof target.focus === 'function') {
    try {
      target.focus({ preventScroll: true });
      const tag = target.tagName;
      if ((tag === 'INPUT' || tag === 'TEXTAREA') && target.type !== 'checkbox' && typeof target.setSelectionRange === 'function') {
        const len = (target.value || '').length;
        target.setSelectionRange(len, len);
      }
    } catch (e) { /* 忽略聚焦失败 */ }
  }
}

function render() {
  const app = document.getElementById('app');
  if (!app) return;
  if (runtime.loading) {
    app.innerHTML = '<div class="app-shell"><div class="boot" role="status"><span class="spinner"></span>正在载入供应商尽调评估…</div></div>';
    return;
  }
  if (runtime.loadError) {
    app.innerHTML = '<div class="app-shell"><main><div class="card"><div class="empty" role="alert"><div class="empty-icon">' + icon('alert') + '</div><h3>数据载入失败</h3><p>' + esc(runtime.loadError) + '</p><div class="empty-actions"><button type="button" class="btn btn-primary" data-action="reload">重新载入</button></div></div></div></main></div>';
    return;
  }
  const route = currentRoute();
  let body;
  if (route.name === 'detail') body = renderDetail(route.id);
  else if (route.name === 'compare') body = renderCompare();
  else if (route.name === 'rubric') body = renderRubric();
  else body = renderList();
  app.innerHTML = shell(body, route);
  afterRender();
}

async function init() {
  try {
    const data = await api('/api/state');
    runtime.data = data;
    runtime.loadError = null;
  } catch (e) {
    runtime.loadError = (e && e.message) || '无法载入数据，请稍后重试。';
  } finally {
    runtime.loading = false;
    render();
  }
}

init();



