// Mini App Client: presentation and interaction only. All data reads go through this Mini App's
// own Node routes; no credential, Host object or internal path is used or displayed here.
// No inline styles are used anywhere, so the strict `style-src 'self'` policy holds.

const VIEW_KEY = 'mcode-token-usage.view.v1';
const PAGE_SIZE = 15;

const UNKNOWN_MODEL = '__unknown__';

const SERIES = [
  { key: 'input', label: '输入' },
  { key: 'output', label: '输出' },
  { key: 'cacheRead', label: '缓存读取' },
  { key: 'cacheWrite', label: '缓存写入' },
];

const METRIC_LABELS = {
  total: '总 Token',
  input: '输入',
  output: '输出',
  cacheRead: '缓存读取',
  cacheWrite: '缓存写入',
};

/** Sort keys the session table offers, including the ones that are not token metrics. */
const SORT_LABELS = {
  ...METRIC_LABELS,
  calls: '调用',
  turns: '轮次',
  lastTs: '最近活动',
  firstTs: '最早活动',
  title: '标题',
};

const KIND_LABELS = {
  conversation: '会话',
  task: '子任务',
  cron: '定时任务',
  channel: '渠道',
  peek: '窥视',
};

const STATUS_LABELS = {
  idle: '空闲',
  started: '运行中',
  running: '运行中',
  aborted: '已中止',
  error: '出错',
};

/* ---------- formatting ---------- */

const exactFormatter = new Intl.NumberFormat('zh-CN');

function formatExact(value) {
  const n = Number(value);
  return Number.isFinite(n) ? exactFormatter.format(Math.round(n)) : '—';
}

function formatCompact(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return exactFormatter.format(Math.round(n));
}

function formatPercent(part, whole) {
  const p = Number(part);
  const w = Number(whole);
  if (!Number.isFinite(p) || !Number.isFinite(w) || w <= 0) return '—';
  const ratio = (p / w) * 100;
  if (ratio > 0 && ratio < 0.1) return '<0.1%';
  return `${ratio.toFixed(1)}%`;
}

function pad(n) {
  return String(n).padStart(2, '0');
}

function formatDateTime(ms) {
  if (ms == null || !Number.isFinite(Number(ms))) return '—';
  const d = new Date(Number(ms));
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
    d.getHours(),
  )}:${pad(d.getMinutes())}`;
}

function formatDate(ms) {
  if (ms == null || !Number.isFinite(Number(ms))) return '—';
  const d = new Date(Number(ms));
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function shortBucketLabel(bucket) {
  if (typeof bucket !== 'string') return '';
  if (bucket.length >= 16) return `${bucket.slice(5, 10)} ${bucket.slice(11, 16)}`;
  return bucket.slice(5);
}

function modelShort(model) {
  if (model === UNKNOWN_MODEL || typeof model !== 'string' || model === '') return '未记录模型';
  const slash = model.lastIndexOf('/');
  return slash >= 0 ? model.slice(slash + 1) : model;
}

function modelFull(model) {
  return model === UNKNOWN_MODEL || !model ? '未记录模型' : model;
}

/* ---------- state ---------- */

const defaultState = {
  preset: '30d',
  from: '',
  to: '',
  model: '',
  agent: '',
  includeTasks: true,
  rollupTasks: false,
  includeArchived: true,
  includeHidden: false,
  metric: 'total',
  showTable: false,
  sort: 'total',
  dir: 'desc',
  page: 0,
  q: '',
  selectedSessionId: null,
  theme: 'system',
};

const state = { ...defaultState };

function loadView() {
  try {
    const raw = localStorage.getItem(VIEW_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved === null || typeof saved !== 'object') return;
    for (const key of Object.keys(defaultState)) {
      if (!Object.prototype.hasOwnProperty.call(saved, key)) continue;
      const value = saved[key];
      const fallback = defaultState[key];
      if (fallback === null) {
        // A nullable default carries no type of its own, so accept null or the type its real
        // values use; anything else would silently drop the restored selection.
        if (value === null || typeof value === 'string') state[key] = value;
      } else if (typeof value === typeof fallback) {
        state[key] = value;
      }
    }
    if (!['today', '7d', '30d', 'all', 'custom'].includes(state.preset)) state.preset = '30d';
    if (!Object.prototype.hasOwnProperty.call(METRIC_LABELS, state.metric)) state.metric = 'total';
    if (!['system', 'light', 'dark'].includes(state.theme)) state.theme = 'system';
    if (!Number.isInteger(state.page) || state.page < 0) state.page = 0;
  } catch {
    /* storage unavailable or corrupt: fall back to defaults */
  }
}

function saveView() {
  try {
    localStorage.setItem(VIEW_KEY, JSON.stringify(state));
  } catch {
    /* view preferences are best-effort */
  }
}

/* ---------- date presets ---------- */

function applyPreset(preset) {
  state.preset = preset;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  if (preset === 'today') {
    state.from = formatDate(today.getTime());
    state.to = formatDate(today.getTime());
  } else if (preset === '7d') {
    state.from = formatDate(today.getTime() - 6 * 86400000);
    state.to = formatDate(today.getTime());
  } else if (preset === '30d') {
    state.from = formatDate(today.getTime() - 29 * 86400000);
    state.to = formatDate(today.getTime());
  } else if (preset === 'all') {
    state.from = '';
    state.to = '';
  }
  // 'custom' keeps whatever the date inputs already hold.
}

/* ---------- api ---------- */

async function fetchJson(path, params, signal) {
  const url = new URL(path, window.location.origin);
  for (const [key, value] of Object.entries(params)) {
    if (value === null || value === undefined || value === '') continue;
    url.searchParams.set(key, String(value));
  }
  const response = await fetch(url, { signal: signal ?? null, headers: { accept: 'application/json' } });
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const message =
      payload && payload.error && typeof payload.error.message === 'string'
        ? payload.error.message
        : `请求失败（HTTP ${response.status}）。`;
    const error = new Error(message);
    error.code = payload && payload.error ? payload.error.code : 'HTTP_ERROR';
    error.status = response.status;
    throw error;
  }
  if (payload === null) {
    const error = new Error('服务返回了无法解析的数据。');
    error.code = 'PARSE_ERROR';
    throw error;
  }
  return payload;
}

function scopeParams() {
  return {
    from: state.preset === 'all' ? '' : state.from,
    to: state.preset === 'all' ? '' : state.to,
    model: state.model,
    agent: state.agent,
    includeTasks: state.includeTasks ? '1' : '0',
    rollupTasks: state.rollupTasks ? '1' : '0',
    includeArchived: state.includeArchived ? '1' : '0',
    includeHidden: state.includeHidden ? '1' : '0',
  };
}

/* ---------- dom helpers ---------- */

const SVG_NS = 'http://www.w3.org/2000/svg';

function $(id) {
  return document.getElementById(id);
}

function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = String(value);
    else if (key === 'dataset') {
      for (const [dk, dv] of Object.entries(value)) node.dataset[dk] = String(dv);
    } else node.setAttribute(key, String(value));
  }
  for (const child of children) {
    if (child === null || child === undefined) continue;
    node.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

function svgEl(tag, attrs = {}, children = []) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined) continue;
    node.setAttribute(key, String(value));
  }
  for (const child of children) {
    if (child === null || child === undefined) continue;
    node.append(child);
  }
  return node;
}

/* ---------- chart ---------- */

function niceTicks(max, count = 4) {
  if (!Number.isFinite(max) || max <= 0) return [0, 1];
  const raw = max / count;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const normalized = raw / magnitude;
  const step = (normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10) * magnitude;
  const top = Math.ceil(max / step) * step;
  const ticks = [];
  for (let value = 0; value <= top + step / 2; value += step) ticks.push(value);
  return ticks;
}

/**
 * Stacked bar chart as SVG at the container's real pixel width, so axis labels stay crisp.
 * @param {HTMLElement} container
 * @param {{
 *   buckets: Array<{ bucket: string, calls: number, tokens: Record<string, number> }>,
 *   series: Array<{ key: string, label: string }>,
 *   height?: number,
 *   label: string,
 * }} options
 */
function renderBarChart(container, options) {
  const { buckets, series, height = 260, label } = options;
  clear(container);

  if (!Array.isArray(buckets) || buckets.length === 0) {
    container.append(el('p', { class: 'placeholder', text: '所选范围内没有用量记录。' }));
    return;
  }

  const width = Math.max(320, Math.floor(container.clientWidth || 720));
  const padLeft = 56;
  const padRight = 12;
  const padTop = 12;
  const padBottom = 26;
  const plotWidth = Math.max(40, width - padLeft - padRight);
  const plotHeight = Math.max(40, height - padTop - padBottom);

  const totals = buckets.map((bucket) =>
    series.reduce((sum, item) => sum + Math.max(0, Number(bucket.tokens?.[item.key]) || 0), 0),
  );
  const maxTotal = Math.max(0, ...totals);
  const ticks = niceTicks(maxTotal, 4);
  const yTop = ticks[ticks.length - 1] || 1;
  const yScale = (value) => padTop + plotHeight - (Math.max(0, value) / yTop) * plotHeight;

  const slot = plotWidth / buckets.length;
  const gap = slot > 6 ? Math.min(2, slot * 0.2) : 0;
  const barWidth = Math.max(1, slot - gap);

  const svg = svgEl('svg', {
    viewBox: `0 0 ${width} ${height}`,
    width,
    height,
    role: 'img',
    'aria-label': label,
  });
  svg.append(svgEl('title', {}, [document.createTextNode(label)]));

  for (const tick of ticks) {
    const y = yScale(tick);
    svg.append(
      svgEl('line', { class: 'chart__grid', x1: padLeft, x2: width - padRight, y1: y, y2: y }),
    );
    const text = svgEl('text', {
      class: 'chart__axis-text',
      x: padLeft - 8,
      y: y + 4,
      'text-anchor': 'end',
    });
    text.textContent = formatCompact(tick);
    svg.append(text);
  }

  const group = svgEl('g');
  buckets.forEach((bucket, index) => {
    const x = padLeft + index * slot + gap / 2;
    let cursor = padTop + plotHeight;
    const barGroup = svgEl('g');

    for (const item of series) {
      const value = Math.max(0, Number(bucket.tokens?.[item.key]) || 0);
      if (value <= 0) continue;
      const h = (value / yTop) * plotHeight;
      cursor -= h;
      barGroup.append(
        svgEl('rect', {
          class: `chart__bar chart__bar--${item.key}`,
          x,
          y: cursor,
          width: barWidth,
          height: Math.max(0.5, h),
        }),
      );
    }

    const parts = series
      .map((item) => `${item.label} ${formatExact(bucket.tokens?.[item.key] ?? 0)}`)
      .join('，');
    const titleText = `${bucket.bucket}：合计 ${formatExact(totals[index])}，调用 ${
      bucket.calls
    } 次（${parts}）`;

    // A full-height transparent rect keeps even a one-pixel bar easy to hover.
    barGroup.append(
      svgEl(
        'rect',
        { class: 'chart__hit', x, y: padTop, width: Math.max(1, barWidth), height: plotHeight },
        [svgEl('title', {}, [document.createTextNode(titleText)])],
      ),
    );
    group.append(barGroup);
  });
  svg.append(group);

  const maxLabels = Math.max(2, Math.min(8, Math.floor(plotWidth / 90)));
  const step = Math.max(1, Math.ceil((buckets.length - 1) / (maxLabels - 1)));
  for (let index = 0; index < buckets.length; index += step) {
    const x = padLeft + index * slot + slot / 2;
    const text = svgEl('text', {
      class: 'chart__axis-text',
      x: Math.min(x, width - padRight - 20),
      y: height - 8,
      'text-anchor': 'middle',
    });
    text.textContent = shortBucketLabel(buckets[index].bucket);
    svg.append(text);
  }

  container.append(svg);
}

/* ---------- renderers ---------- */

function setStatus(text) {
  const node = $('status');
  if (node) node.textContent = text;
}

function showError(message) {
  const box = $('error');
  const text = $('error-message');
  if (!box || !text) return;
  text.textContent = message;
  box.hidden = false;
}

function hideError() {
  const box = $('error');
  if (box) box.hidden = true;
}

function renderKpis(summary) {
  const tokens = summary.tokens ?? {};
  const total = Number(tokens.total) || 0;

  $('kpi-total').textContent = formatCompact(total);
  $('kpi-total-meta').textContent = `精确值 ${formatExact(total)} · 输入 ${formatCompact(
    tokens.input,
  )} · 输出 ${formatCompact(tokens.output)}`;

  $('kpi-calls').textContent = formatExact(summary.calls);
  $('kpi-calls-meta').textContent = `共 ${formatExact(summary.turns)} 个轮次`;

  $('kpi-sessions').textContent = formatExact(summary.sessions);
  $('kpi-sessions-meta').textContent =
    summary.firstTs != null
      ? `${formatDate(summary.firstTs)} 至 ${formatDate(summary.lastTs)}`
      : '所选范围内没有记录';

  $('kpi-cache').textContent = formatPercent(tokens.cacheRead, total);
  $('kpi-cache-meta').textContent = `缓存读取 ${formatCompact(
    tokens.cacheRead,
  )} · 缓存写入 ${formatCompact(tokens.cacheWrite)}`;
}

function renderLegend(metric) {
  const list = $('trend-legend');
  clear(list);
  const items = metric === 'total' ? SERIES : SERIES.filter((item) => item.key === metric);
  for (const item of items) {
    list.append(
      el('li', { class: 'legend__item' }, [
        el('span', { class: `legend__swatch legend__swatch--${item.key}` }),
        el('span', { text: item.label }),
      ]),
    );
  }
}

function renderTrendTable(buckets) {
  const body = $('trend-table-body');
  clear(body);
  for (const bucket of buckets) {
    const t = bucket.tokens ?? {};
    body.append(
      el('tr', {}, [
        el('td', { text: bucket.bucket }),
        el('td', { class: 'num', text: formatExact(bucket.calls) }),
        el('td', { class: 'num', text: formatExact(t.total) }),
        el('td', { class: 'num', text: formatExact(t.input) }),
        el('td', { class: 'num', text: formatExact(t.output) }),
        el('td', { class: 'num', text: formatExact(t.cacheRead) }),
        el('td', { class: 'num', text: formatExact(t.cacheWrite) }),
      ]),
    );
  }
}

function renderTrend(timeseries) {
  const buckets = timeseries.buckets ?? [];
  const metric = state.metric;
  const series = metric === 'total' ? SERIES : SERIES.filter((item) => item.key === metric);
  const granularity = timeseries.bucket === 'hour' ? '按小时' : '按天';
  const total = buckets.reduce((sum, bucket) => sum + (Number(bucket.tokens?.[metric]) || 0), 0);

  let peak = null;
  for (const bucket of buckets) {
    const value = Number(bucket.tokens?.[metric]) || 0;
    if (peak === null || value > peak.value) peak = { bucket: bucket.bucket, value };
  }
  const active = buckets.filter((bucket) => (Number(bucket.tokens?.[metric]) || 0) > 0);
  const average = active.length > 0 ? total / active.length : 0;

  $('trend-summary').textContent =
    buckets.length === 0
      ? `${granularity} · 暂无数据`
      : `${granularity} · 合计 ${formatCompact(total)} · 峰值 ${
          peak && peak.value > 0 ? `${peak.bucket}（${formatCompact(peak.value)}）` : '—'
        } · 有用量时段均值 ${formatCompact(average)}`;

  const chart = $('trend-chart');
  renderBarChart(chart, {
    buckets,
    series,
    height: 260,
    label: `用量趋势，${granularity}，指标：${METRIC_LABELS[metric]}`,
  });
  chart.setAttribute('aria-busy', 'false');
  renderLegend(metric);
  renderTrendTable(buckets);
}

function renderShareBar(share) {
  const width = Math.max(0, Math.min(1, share)) * 100;
  const svg = svgEl('svg', {
    class: 'share__svg',
    viewBox: '0 0 100 6',
    preserveAspectRatio: 'none',
    role: 'img',
    'aria-label': `占比 ${(share * 100).toFixed(1)}%`,
  });
  svg.append(svgEl('rect', { class: 'share__track', x: 0, y: 0, width: 100, height: 6, rx: 3 }));
  if (width > 0) {
    svg.append(svgEl('rect', { class: 'share__fill', x: 0, y: 0, width, height: 6, rx: 3 }));
  }
  return el('span', { class: 'share' }, [
    svg,
    el('span', { class: 'share__value', text: `${(share * 100).toFixed(1)}%` }),
  ]);
}

/**
 * @param {string} bodyId
 * @param {Array<{ calls: number, tokens: { total: number }, model?: string, agent?: string }>} rows
 * @param {'model' | 'agent'} keyName
 */
function renderDistribution(bodyId, rows, keyName) {
  const body = $(bodyId);
  if (!body) return;
  clear(body);
  if (rows.length === 0) {
    body.append(
      el('tr', {}, [
        el('td', { colspan: 4, class: 'placeholder', text: '所选范围内没有用量记录。' }),
      ]),
    );
    return;
  }
  const grand = rows.reduce((sum, row) => sum + (Number(row.tokens?.total) || 0), 0);
  for (const row of rows) {
    const total = Number(row.tokens?.total) || 0;
    const full = keyName === 'model' ? modelFull(row.model) : String(row.agent ?? '—');
    const short = keyName === 'model' ? modelShort(row.model) : full;
    body.append(
      el('tr', {}, [
        el('td', { title: full, text: short }),
        el('td', { class: 'num', text: formatExact(row.calls) }),
        el('td', { class: 'num', title: formatExact(total), text: formatCompact(total) }),
        el('td', { class: 'col-share' }, [renderShareBar(grand > 0 ? total / grand : 0)]),
      ]),
    );
  }
}

function sessionMetaLine(session) {
  const parts = [];
  if (session.agent) parts.push(session.agent);
  if (session.kind) parts.push(KIND_LABELS[session.kind] ?? session.kind);
  if (session.status) parts.push(STATUS_LABELS[session.status] ?? session.status);
  return parts.join(' · ');
}

function updateSelectionHighlight() {
  for (const row of document.querySelectorAll('#sessions-body .session-row')) {
    const button = row.querySelector('.session-cell__button');
    const selected = button?.dataset.sessionId === state.selectedSessionId;
    row.dataset.selected = selected ? 'true' : 'false';
    button?.setAttribute('aria-pressed', selected ? 'true' : 'false');
  }
}

function renderSessions(page) {
  const body = $('sessions-body');
  clear(body);
  const sessions = page.sessions ?? [];

  $('sessions-summary').textContent =
    page.total > 0
      ? `共 ${formatExact(page.total)} 个会话，按${
          SORT_LABELS[page.sort] ?? '总 Token'
        }${page.dir === 'asc' ? '升序' : '降序'}排列`
      : '没有匹配的会话';

  if (sessions.length === 0) {
    body.append(
      el('tr', {}, [
        el('td', { colspan: 7, class: 'placeholder' }, [
          el('span', {
            text: state.q ? '没有匹配搜索条件的会话。' : '所选范围内没有用量记录。',
          }),
        ]),
      ]),
    );
  }

  for (const session of sessions) {
    const selected = session.sessionId === state.selectedSessionId;
    const title = session.title ?? '（无标题会话）';
    const tags = [];
    if (session.archived) tags.push(el('span', { class: 'tag', text: '已归档' }));
    if (session.hidden) tags.push(el('span', { class: 'tag', text: '隐藏' }));

    const button = el(
      'button',
      {
        class: 'session-cell__button',
        type: 'button',
        dataset: { sessionId: session.sessionId },
        'aria-pressed': selected ? 'true' : 'false',
        'aria-label': `查看会话「${title}」的明细`,
      },
      [
        el('span', { class: 'session-cell__title', title, text: title }),
        el('span', { class: 'session-cell__meta' }, [
          ...tags,
          document.createTextNode(`${sessionMetaLine(session)} · ${formatDateTime(session.lastTs)}`),
        ]),
      ],
    );
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      selectSession(session.sessionId);
    });

    const row = el(
      'tr',
      { class: 'session-row', dataset: { selected: selected ? 'true' : 'false' } },
      [
        el('td', {}, [button]),
        el('td', { class: 'num', text: formatExact(session.calls) }),
        el('td', {
          class: 'num',
          title: formatExact(session.tokens.total),
          text: formatCompact(session.tokens.total),
        }),
        el('td', {
          class: 'num col-optional',
          title: formatExact(session.tokens.input),
          text: formatCompact(session.tokens.input),
        }),
        el('td', {
          class: 'num col-optional',
          title: formatExact(session.tokens.output),
          text: formatCompact(session.tokens.output),
        }),
        el('td', {
          class: 'num',
          title: formatExact(session.tokens.cacheRead),
          text: formatCompact(session.tokens.cacheRead),
        }),
        el('td', { class: 'num', text: formatDate(session.lastTs) }),
      ],
    );
    row.addEventListener('click', () => selectSession(session.sessionId));
    body.append(row);
  }

  for (const header of document.querySelectorAll('#sessions-table .sort')) {
    const active = header.dataset.sort === page.sort;
    header.dataset.active = active ? 'true' : 'false';
    const cell = header.closest('th');
    if (cell) {
      cell.setAttribute(
        'aria-sort',
        active ? (page.dir === 'asc' ? 'ascending' : 'descending') : 'none',
      );
    }
  }

  const start = page.total === 0 ? 0 : page.offset + 1;
  const end = page.offset + sessions.length;
  $('page-info').textContent =
    page.total === 0
      ? '没有会话'
      : `第 ${formatExact(start)}–${formatExact(end)} 条，共 ${formatExact(page.total)} 个会话`;
  $('page-prev').disabled = page.offset <= 0;
  $('page-next').disabled = page.offset + page.limit >= page.total;
}

function detailStat(label, value, title) {
  return el('div', {}, [
    el('p', { class: 'detail__stat-label', text: label }),
    el('p', { class: 'detail__stat-value', title: title ?? null, text: value }),
  ]);
}

function distributionTable(title, bodyId, keyName, rows) {
  return el('div', {}, [
    el('p', { class: 'detail__block-title', text: title }),
    el('div', { class: 'table-scroll' }, [
      el('table', { class: 'table table--compact' }, [
        el('thead', {}, [
          el('tr', {}, [
            el('th', { scope: 'col', text: keyName === 'model' ? '模型' : 'Agent' }),
            el('th', { scope: 'col', class: 'num', text: '调用' }),
            el('th', { scope: 'col', class: 'num', text: '总 Token' }),
            el('th', { scope: 'col', class: 'col-share', text: '占比' }),
          ]),
        ]),
        el('tbody', { id: bodyId }),
      ]),
    ]),
  ]);
}

function renderDetail(detail) {
  const body = $('detail-body');

  if (!detail) {
    closeModal();
    return;
  }

  clear(body);
  // Open before drawing: the chart measures its container, and a hidden panel has no width.
  openModal();

  const session = detail.session;
  const title = session?.title ?? '（无标题会话）';
  $('detail-sub').textContent = `${formatExact(detail.calls)} 次调用 · ${formatExact(
    detail.turns,
  )} 个轮次`;

  const metaParts = [];
  if (session?.agent) metaParts.push(session.agent);
  if (session?.kind) metaParts.push(KIND_LABELS[session.kind] ?? session.kind);
  if (session?.status) metaParts.push(STATUS_LABELS[session.status] ?? session.status);
  if (session?.archived) metaParts.push('已归档');
  if (session?.hidden) metaParts.push('隐藏');
  metaParts.push(`会话 ID ${detail.sessionId}`);

  body.append(
    el('div', {}, [
      el('p', { class: 'detail__title', text: title }),
      el('p', { class: 'detail__meta', text: metaParts.join(' · ') }),
      detail.parent
        ? el('p', {
            class: 'detail__meta',
            text: `父会话：${detail.parent.title ?? detail.parent.sessionId}`,
          })
        : null,
    ]),
  );

  body.append(
    el('div', { class: 'detail__stats' }, [
      detailStat('总 Token', formatCompact(detail.tokens.total), formatExact(detail.tokens.total)),
      detailStat('调用', formatExact(detail.calls)),
      detailStat('轮次', formatExact(detail.turns)),
      detailStat('缓存读取占比', formatPercent(detail.tokens.cacheRead, detail.tokens.total)),
    ]),
  );

  body.append(
    el('div', {}, [
      el('p', {
        class: 'detail__block-title',
        text: `时间分布（${detail.bucket === 'hour' ? '按小时' : '按天'}）`,
      }),
      el('div', { class: 'detail__chart', id: 'detail-chart' }),
    ]),
  );

  body.append(distributionTable('模型构成', 'detail-model-body', 'model', detail.byModel ?? []));
  renderDistribution('detail-model-body', detail.byModel ?? [], 'model');

  if ((detail.byAgent ?? []).length > 1) {
    body.append(distributionTable('Agent 构成', 'detail-agent-body', 'agent', detail.byAgent ?? []));
    renderDistribution('detail-agent-body', detail.byAgent ?? [], 'agent');
  }

  const turns = detail.topTurns ?? [];
  body.append(
    el('div', {}, [
      el('p', { class: 'detail__block-title', text: '最耗 Token 的轮次（最多 20 个）' }),
      el('div', { class: 'table-scroll' }, [
        el('table', { class: 'table table--compact' }, [
          el('thead', {}, [
            el('tr', {}, [
              el('th', { scope: 'col', text: '开始时间' }),
              el('th', { scope: 'col', class: 'num', text: '调用' }),
              el('th', { scope: 'col', class: 'num', text: '总 Token' }),
            ]),
          ]),
          el(
            'tbody',
            {},
            turns.length === 0
              ? [
                  el('tr', {}, [
                    el('td', { colspan: 3, class: 'placeholder', text: '没有轮次记录。' }),
                  ]),
                ]
              : turns.map((turn) =>
                  el('tr', {}, [
                    el('td', { text: formatDateTime(turn.firstTs) }),
                    el('td', { class: 'num', text: formatExact(turn.calls) }),
                    el('td', {
                      class: 'num',
                      title: formatExact(turn.tokens.total),
                      text: formatCompact(turn.tokens.total),
                    }),
                  ]),
                ),
          ),
        ]),
      ]),
    ]),
  );

  const chart = $('detail-chart');
  if (chart) {
    renderBarChart(chart, {
      buckets: detail.buckets ?? [],
      series: SERIES,
      height: 170,
      label: `会话「${title}」的时间分布`,
    });
  }
}

/* ---------- modal ---------- */

let lastFocusedBeforeModal = null;

/** Elements that can hold focus inside the modal, in tab order. */
function modalFocusables() {
  const panel = $('detail-panel');
  if (!panel) return [];
  return [...panel.querySelectorAll('button, [href], input, select, textarea, [tabindex]')].filter(
    (node) => !node.hasAttribute('disabled') && node.getAttribute('tabindex') !== '-1',
  );
}

function openModal() {
  const modal = $('detail-modal');
  if (!modal) return;
  if (modal.hidden) {
    lastFocusedBeforeModal = document.activeElement;
  }
  modal.hidden = false;
  // A class, not an inline style: the page runs under a strict `style-src 'self'` policy.
  document.body.classList.add('modal-open');
  const panel = $('detail-panel');
  if (panel) panel.focus();
}

function closeModal() {
  const modal = $('detail-modal');
  const body = $('detail-body');
  if (body) clear(body);
  if (!modal || modal.hidden) return;
  modal.hidden = true;
  document.body.classList.remove('modal-open');
  const target = lastFocusedBeforeModal;
  lastFocusedBeforeModal = null;
  if (target && typeof target.focus === 'function' && document.contains(target)) {
    target.focus();
  }
}

/* ---------- loading ---------- */

let inflight = null;
let detailInflight = null;
let lastDetail = null;
let lastTrend = null;
let metaLoaded = false;
let metaScopeKey = '';

/**
 * The visibility filters that change what the inventory contains. The model and agent lists and
 * the footer totals follow the same rules as the tables, so the inventory is re-read whenever one
 * of them changes.
 */
function metaScopeKeyFor() {
  return [state.includeTasks, state.includeArchived, state.includeHidden, state.rollupTasks].join(
    '|',
  );
}

async function loadMeta() {
  const meta = await fetchJson('/api/meta', scopeParams());
  const modelSelect = $('filter-model');
  const agentSelect = $('filter-agent');

  clear(modelSelect);
  modelSelect.append(el('option', { value: '', text: '全部模型' }));
  for (const item of meta.models ?? []) {
    modelSelect.append(
      el('option', {
        value: item.model,
        text: `${modelShort(item.model)}（${formatExact(item.calls)} 次）`,
      }),
    );
  }
  const hasModel = (meta.models ?? []).some((item) => item.model === state.model);
  modelSelect.value = hasModel ? state.model : '';
  state.model = modelSelect.value;

  clear(agentSelect);
  agentSelect.append(el('option', { value: '', text: '全部 Agent' }));
  for (const item of meta.agents ?? []) {
    agentSelect.append(
      el('option', { value: item.agent, text: `${item.agent}（${formatExact(item.calls)} 次）` }),
    );
  }
  const hasAgent = (meta.agents ?? []).some((item) => item.agent === state.agent);
  agentSelect.value = hasAgent ? state.agent : '';
  state.agent = agentSelect.value;

  $('footer-source').textContent = `数据来源：本机 MiniMax Code 运行时用量记录（只读），共 ${formatExact(
    meta.rowCount,
  )} 条调用记录、${formatExact(meta.sessionCount)} 个会话。`;
  metaLoaded = true;
  metaScopeKey = metaScopeKeyFor();
}

async function loadDetail(sessionId, signal) {
  if (detailInflight) detailInflight.abort();
  const controller = new AbortController();
  detailInflight = controller;
  try {
    const detail = await fetchJson(
      `/api/sessions/${encodeURIComponent(sessionId)}`,
      scopeParams(),
      signal ?? controller.signal,
    );
    if (controller.signal.aborted) return;
    lastDetail = detail;
    renderDetail(detail);
  } catch (error) {
    if (controller.signal.aborted) return;
    if (error && error.name === 'AbortError') return;
    lastDetail = null;
    renderDetail(null);
    showError(error instanceof Error ? error.message : '读取会话明细失败。');
  } finally {
    if (detailInflight === controller) detailInflight = null;
  }
}

async function loadAll() {
  if (inflight) inflight.abort();
  const controller = new AbortController();
  inflight = controller;

  hideError();
  setStatus('正在读取用量数据…');
  const refreshButton = $('refresh');
  refreshButton.disabled = true;

  try {
    if (!metaLoaded || metaScopeKey !== metaScopeKeyFor()) await loadMeta();

    const params = scopeParams();
    const [summary, timeseries, sessions] = await Promise.all([
      fetchJson('/api/summary', params, controller.signal),
      fetchJson('/api/timeseries', params, controller.signal),
      fetchJson(
        '/api/sessions',
        {
          ...params,
          sort: state.sort,
          dir: state.dir,
          limit: PAGE_SIZE,
          offset: state.page * PAGE_SIZE,
          q: state.q,
        },
        controller.signal,
      ),
    ]);

    if (controller.signal.aborted) return;

    renderKpis(summary);
    lastTrend = timeseries;
    renderTrend(timeseries);
    renderSessions(sessions);
    renderDistribution('model-body', summary.byModel ?? [], 'model');
    renderDistribution('agent-body', summary.byAgent ?? [], 'agent');

    if (state.selectedSessionId) {
      await loadDetail(state.selectedSessionId, controller.signal);
    } else {
      lastDetail = null;
      renderDetail(null);
    }

    if (controller.signal.aborted) return;
    $('footer-read').textContent = `最近读取：${formatDateTime(Date.now())}`;
    setStatus(
      summary.calls === 0
        ? '所选范围内没有用量记录。'
        : `已加载 ${formatExact(summary.calls)} 次调用、${formatExact(summary.sessions)} 个会话。`,
    );
  } catch (error) {
    if (controller.signal.aborted) return;
    if (error && error.name === 'AbortError') return;
    showError(error instanceof Error ? error.message : '读取用量数据失败。');
    setStatus('读取失败。');
  } finally {
    if (inflight === controller) {
      inflight = null;
      refreshButton.disabled = false;
    }
  }
}

function selectSession(sessionId) {
  if (state.selectedSessionId === sessionId) return;
  state.selectedSessionId = sessionId;
  saveView();
  updateSelectionHighlight();
  void loadDetail(sessionId, null);
}

function clearSelection() {
  state.selectedSessionId = null;
  saveView();
  updateSelectionHighlight();
  lastDetail = null;
  renderDetail(null);
}

/** Escape closes the modal; Tab stays inside it. */
function wireModalKeys() {
  document.addEventListener('keydown', (event) => {
    const modal = $('detail-modal');
    if (!modal || modal.hidden) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      clearSelection();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusables = modalFocusables();
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !modal.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  });
}

/* ---------- controls ---------- */

function hasActiveFilters() {
  return (
    state.model !== '' ||
    state.agent !== '' ||
    state.q !== '' ||
    !state.includeTasks ||
    !state.includeArchived ||
    state.includeHidden ||
    state.rollupTasks ||
    state.preset !== '30d'
  );
}

function syncControls() {
  for (const button of document.querySelectorAll('#preset-group .segmented__item')) {
    button.setAttribute('aria-pressed', button.dataset.preset === state.preset ? 'true' : 'false');
  }
  for (const button of document.querySelectorAll('#metric-group .segmented__item')) {
    button.setAttribute('aria-pressed', button.dataset.metric === state.metric ? 'true' : 'false');
  }

  $('date-from').value = state.from;
  $('date-to').value = state.to;
  $('filter-model').value = state.model;
  $('filter-agent').value = state.agent;
  $('flag-tasks').checked = state.includeTasks;
  $('flag-rollup').checked = state.rollupTasks;
  $('flag-archived').checked = state.includeArchived;
  $('flag-hidden').checked = state.includeHidden;
  $('session-search').value = state.q;

  const toggle = $('toggle-table');
  toggle.setAttribute('aria-expanded', state.showTable ? 'true' : 'false');
  toggle.textContent = state.showTable ? '隐藏数据表' : '显示数据表';
  $('trend-table-wrap').hidden = !state.showTable;

  $('reset-filters').disabled = !hasActiveFilters();
}

function applyTheme() {
  let resolved = state.theme;
  if (resolved === 'system') {
    resolved = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  document.documentElement.dataset.theme = resolved;
  const labels = { system: '跟随系统', light: '浅色', dark: '深色' };
  $('theme-toggle').textContent = `主题：${labels[state.theme] ?? '跟随系统'}`;
}

function resetFilters() {
  const theme = state.theme;
  Object.assign(state, defaultState, { theme });
  applyPreset('30d');
  saveView();
  syncControls();
  void loadAll();
}

function wire() {
  $('refresh').addEventListener('click', () => void loadAll());

  $('theme-toggle').addEventListener('click', () => {
    const order = ['system', 'light', 'dark'];
    state.theme = order[(order.indexOf(state.theme) + 1) % order.length];
    applyTheme();
    saveView();
  });

  for (const button of document.querySelectorAll('#preset-group .segmented__item')) {
    button.addEventListener('click', () => {
      applyPreset(button.dataset.preset ?? '30d');
      state.page = 0;
      saveView();
      syncControls();
      void loadAll();
    });
  }

  for (const id of ['date-from', 'date-to']) {
    $(id).addEventListener('change', () => {
      state.from = $('date-from').value;
      state.to = $('date-to').value;
      state.preset = 'custom';
      state.page = 0;
      saveView();
      syncControls();
      void loadAll();
    });
  }

  $('filter-model').addEventListener('change', (event) => {
    state.model = event.target.value;
    state.page = 0;
    saveView();
    syncControls();
    void loadAll();
  });

  $('filter-agent').addEventListener('change', (event) => {
    state.agent = event.target.value;
    state.page = 0;
    saveView();
    syncControls();
    void loadAll();
  });

  for (const [id, key] of [
    ['flag-tasks', 'includeTasks'],
    ['flag-rollup', 'rollupTasks'],
    ['flag-archived', 'includeArchived'],
    ['flag-hidden', 'includeHidden'],
  ]) {
    $(id).addEventListener('change', (event) => {
      state[key] = event.target.checked;
      state.page = 0;
      saveView();
      syncControls();
      void loadAll();
    });
  }

  for (const button of document.querySelectorAll('#metric-group .segmented__item')) {
    button.addEventListener('click', () => {
      state.metric = button.dataset.metric ?? 'total';
      saveView();
      syncControls();
      if (lastTrend) renderTrend(lastTrend);
    });
  }

  $('toggle-table').addEventListener('click', () => {
    state.showTable = !state.showTable;
    saveView();
    syncControls();
  });

  for (const header of document.querySelectorAll('#sessions-table .sort')) {
    header.addEventListener('click', () => {
      const key = header.dataset.sort ?? 'total';
      if (state.sort === key) state.dir = state.dir === 'desc' ? 'asc' : 'desc';
      else {
        state.sort = key;
        state.dir = 'desc';
      }
      state.page = 0;
      saveView();
      void loadAll();
    });
  }

  let searchTimer = null;
  $('session-search').addEventListener('input', (event) => {
    const value = event.target.value;
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      state.q = value.trim();
      state.page = 0;
      saveView();
      syncControls();
      void loadAll();
    }, 300);
  });

  $('page-prev').addEventListener('click', () => {
    if (state.page > 0) {
      state.page -= 1;
      saveView();
      void loadAll();
    }
  });

  $('page-next').addEventListener('click', () => {
    state.page += 1;
    saveView();
    void loadAll();
  });

  $('detail-close').addEventListener('click', clearSelection);
  $('detail-backdrop').addEventListener('click', clearSelection);
  $('reset-filters').addEventListener('click', resetFilters);
  $('error-retry').addEventListener('click', () => void loadAll());

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      saveView();
      return;
    }
    // The Host may have destroyed and reloaded this page, and new usage may have been recorded
    // while it was away: re-read instead of trusting anything held in memory.
    void loadAll();
  });

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      if (lastTrend) renderTrend(lastTrend);
      if (lastDetail) renderDetail(lastDetail);
    }, 200);
  });

  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (state.theme === 'system') applyTheme();
  });
}

/* ---------- boot ---------- */

loadView();
if (state.preset !== 'custom') applyPreset(state.preset);
applyTheme();
syncControls();
wire();
wireModalKeys();
void loadAll();
