'use strict';

const RANGE_IDS = ['all', '7d', 'today'];
const STORAGE_KEY = 'token-usage-board.range';
const CHART_COLOR_COUNT = 6;
const MAX_TREND_DAYS = 10;

const state = { range: 'all', data: null, loading: false, error: null, seq: 0 };

const refs = {
  refreshBtn: document.getElementById('refreshBtn'),
  refreshLabel: document.getElementById('refreshLabel'),
  updatedAt: document.getElementById('updatedAt'),
  rangeGroup: document.getElementById('rangeGroup'),
  coverage: document.getElementById('coverage'),
  main: document.getElementById('main'),
  toast: document.getElementById('toast'),
};

// ---------- DOM 辅助 ----------

function appendChildren(node, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) {
      appendChildren(node, child);
      continue;
    }
    node.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

function h(tag, attrs, ...children) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const key of Object.keys(attrs)) {
      const value = attrs[key];
      if (value === null || value === undefined || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key === 'dataset') Object.assign(node.dataset, value);
      else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
      else if (value === true) node.setAttribute(key, '');
      else node.setAttribute(key, String(value));
    }
  }
  appendChildren(node, children);
  return node;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function svg(tag, attrs, ...children) {
  const node = document.createElementNS(SVG_NS, tag);
  if (attrs) {
    for (const key of Object.keys(attrs)) {
      const value = attrs[key];
      if (value === null || value === undefined) continue;
      node.setAttribute(key, String(value));
    }
  }
  appendChildren(node, children);
  return node;
}

function stateIcon(paths) {
  const node = svg('svg', {
    viewBox: '0 0 24 24',
    class: 'state-icon',
    'aria-hidden': 'true',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '1.6',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  });
  for (const d of paths) node.appendChild(svg('path', { d: d }));
  return node;
}

// ---------- 格式化 ----------

function pad2(value) {
  return String(value).padStart(2, '0');
}

function formatTokens(value) {
  const n = Number(value) || 0;
  if (n >= 1e8) return (n / 1e8).toFixed(2).replace(/\.?0+$/, '') + ' 亿';
  if (n >= 1e6) return Math.round(n / 1e4).toLocaleString('zh-CN') + ' 万';
  if (n >= 1e4) return (n / 1e4).toFixed(1) + ' 万';
  return Math.round(n).toLocaleString('zh-CN');
}

function formatExact(value) {
  return Math.round(Number(value) || 0).toLocaleString('zh-CN');
}

function formatPercent(part, total) {
  const n = Number(part) || 0;
  const t = Number(total) || 0;
  if (!(t > 0) || !(n > 0)) return '0%';
  const p = (n / t) * 100;
  if (p >= 1) return p.toFixed(1) + '%';
  return p.toFixed(2) + '%';
}

function parseDayKey(key) {
  const parts = String(key || '').split('-').map(Number);
  return new Date(parts[0], (parts[1] || 1) - 1, parts[2] || 1);
}

function formatDayShort(key) {
  const d = parseDayKey(key);
  return (d.getMonth() + 1) + '-' + pad2(d.getDate());
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function formatDayFull(key) {
  const d = parseDayKey(key);
  return key + ' ' + WEEKDAYS[d.getDay()];
}

function formatTime(ms) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
}

// ---------- 偏好存取 ----------

function loadSavedRange() {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    return RANGE_IDS.indexOf(saved) >= 0 ? saved : 'all';
  } catch (err) {
    return 'all';
  }
}

function saveRange() {
  try {
    window.localStorage.setItem(STORAGE_KEY, state.range);
  } catch (err) {
    // 浏览器存储不可用时忽略，范围仅在本次页面内有效
  }
}

// ---------- 提示 ----------

let toastTimer = null;

function showToast(text) {
  if (!refs.toast) return;
  refs.toast.textContent = text;
  refs.toast.hidden = false;
  refs.toast.classList.add('is-visible');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(function () {
    refs.toast.classList.remove('is-visible');
    refs.toast.hidden = true;
  }, 2400);
}

// ---------- 数据获取 ----------

async function fetchUsage(options) {
  const opts = options || {};
  const seq = ++state.seq;
  state.loading = true;
  state.error = null;
  render();

  const params = new URLSearchParams();
  params.set('range', state.range);
  if (opts.fresh) params.set('refresh', '1');

  try {
    const response = await fetch('/api/usage?' + params.toString(), {
      headers: { accept: 'application/json' },
      cache: 'no-store',
    });
    let payload = null;
    try {
      payload = await response.json();
    } catch (err) {
      payload = null;
    }
    if (!response.ok || !payload || payload.ok !== true) {
      const message =
        payload && payload.error && typeof payload.error.message === 'string'
          ? payload.error.message
          : '读取用量数据失败，请稍后重试。';
      throw new Error(message);
    }
    if (seq !== state.seq) return;
    state.data = payload;
    state.loading = false;
    render();
    if (opts.announce) {
      if (payload.stale) showToast('已刷新 · 当前显示最近一次保存的快照');
      else showToast('已刷新 · ' + formatExact(payload.totals.calls) + ' 次调用');
    }
  } catch (err) {
    if (seq !== state.seq) return;
    state.loading = false;
    state.error = err && err.message ? err.message : '读取用量数据失败，请稍后重试。';
    render();
  }
}

// ---------- 页面状态 ----------

function updateChrome() {
  refs.refreshBtn.disabled = state.loading;
  refs.refreshBtn.classList.toggle('is-loading', state.loading);
  refs.refreshLabel.textContent = state.loading ? '刷新中…' : '刷新';
  refs.main.setAttribute('aria-busy', state.loading ? 'true' : 'false');
  const buttons = refs.rangeGroup.querySelectorAll('button[data-range]');
  for (const button of buttons) {
    const active = button.dataset.range === state.range;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
}

function render() {
  updateChrome();
  const data = state.data;

  if (!data) {
    refs.updatedAt.textContent = '';
    refs.coverage.textContent = '';
    if (state.loading) {
      refs.main.replaceChildren(renderLoadingState());
    } else if (state.error) {
      refs.main.replaceChildren(renderErrorState(state.error));
    } else {
      refs.main.replaceChildren();
    }
    return;
  }

  refs.updatedAt.textContent = data.stale
    ? '缓存快照 · ' + formatTime(data.generatedAt)
    : '更新于 ' + formatTime(data.generatedAt);

  if (data.stale) {
    refs.coverage.textContent = '显示最近一次保存的快照';
  } else if (data.windows) {
    refs.coverage.textContent =
      data.windows.from === data.windows.to
        ? '范围 ' + data.windows.from
        : '范围 ' + data.windows.from + ' 至 ' + data.windows.to;
  } else if (data.coverage && data.coverage.firstDate) {
    refs.coverage.textContent = '记录覆盖 ' + data.coverage.firstDate + ' 至 ' + data.coverage.lastDate;
  } else {
    refs.coverage.textContent = '';
  }

  const nodes = [];
  if (state.error) nodes.push(renderStaleBanner(state.error));

  if (data.totals && data.totals.calls > 0) {
    appendNodes(nodes, renderDashboard(data));
  } else if (data.coverage && data.coverage.scannedRecords > 0 && data.range !== 'all') {
    nodes.push(renderRangeEmpty());
  } else {
    nodes.push(renderEmptyState());
  }

  nodes.push(renderSources(data));
  refs.main.replaceChildren(...nodes);
}

function appendNodes(target, nodes) {
  for (const node of nodes) if (node) target.push(node);
}

function renderLoadingState() {
  return h(
    'section',
    { class: 'state-card', role: 'status', 'aria-live': 'polite' },
    h('span', { class: 'spinner', 'aria-hidden': 'true' }),
    h('h2', { text: '正在读取本机使用记录…' }),
    h('p', { text: '扫描 MiniMax Code 与 zcode 的本地用量记录，稍等片刻。' })
  );
}

function renderErrorState(message) {
  return h(
    'section',
    { class: 'state-card', role: 'alert' },
    stateIcon(['M12 3.5 21.5 20h-19L12 3.5Z', 'M12 9.5v4.5', 'M12 17.2v.3']),
    h('h2', { text: '读取用量数据失败' }),
    h('p', { text: message || '请稍后重试。' }),
    h(
      'button',
      {
        class: 'btn btn-primary',
        type: 'button',
        onclick: function () {
          fetchUsage({ fresh: true });
        },
      },
      '重试'
    )
  );
}

function renderEmptyState() {
  return h(
    'section',
    { class: 'state-card' },
    stateIcon(['M4 13.5h4l1.5 2.5h5L16 13.5h4', 'M4 13.5 6.5 5h11L20 13.5V18a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18v-4.5Z']),
    h('h2', { text: '还没有找到用量记录' }),
    h('p', { text: '看板会读取本机 MiniMax Code 的会话记录和 zcode 的模型调用日志。用这两个工具完成对话后，点击刷新即可看到数据。' }),
    h(
      'button',
      {
        class: 'btn btn-primary',
        type: 'button',
        onclick: function () {
          fetchUsage({ fresh: true, announce: true });
        },
      },
      '重新扫描'
    )
  );
}

function renderRangeEmpty() {
  return h(
    'section',
    { class: 'state-card' },
    stateIcon(['M4 6h16', 'M4 12h16', 'M4 18h10', 'M17 16l2 2 3-3']),
    h('h2', { text: '所选时间范围内没有用量记录' }),
    h('p', { text: '可以切换到“全部”查看已记录的所有用量。' }),
    h(
      'button',
      {
        class: 'btn btn-primary',
        type: 'button',
        onclick: function () {
          setRange('all');
        },
      },
      '查看全部'
    )
  );
}

function renderStaleBanner(message) {
  return h(
    'div',
    { class: 'banner banner-error', role: 'alert' },
    h('strong', { text: '刷新失败：' }),
    h('span', { text: (message || '请稍后重试') + '，当前显示的是上一次的数据。' })
  );
}

// ---------- 看板内容 ----------

function renderDashboard(data) {
  const total = data.totals;
  const models = data.models || [];
  const totalTokens = total.totalTokens || 0;
  const nodes = [];

  if (data.stale) {
    nodes.push(
      h(
        'div',
        { class: 'banner banner-warn', role: 'status' },
        h('strong', { text: '读取异常：' }),
        h('span', { text: '当前显示的是最近一次保存的快照（' + formatDayFull(data.today || '') + ' 生成）。' })
      )
    );
  }

  // KPI
  const comp = [
    { label: '输入（非缓存）', value: total.input || 0, cls: 'comp-input' },
    { label: '缓存读取', value: total.cacheRead || 0, cls: 'comp-cache' },
    { label: '输出', value: total.output || 0, cls: 'comp-output' },
  ];
  const activeSources = (data.sources || []).filter(function (s) {
    return s.records > 0;
  }).length;
  const modelNames = models.map(function (m) {
    return m.name;
  });

  const kpiSection = h(
    'section',
    { class: 'kpi-grid', 'aria-label': '用量总览' },
    h(
      'article',
      { class: 'kpi kpi-main panel' },
      h('p', { class: 'kpi-label', text: '总 Token 用量' }),
      h('p', { class: 'kpi-value', title: formatExact(totalTokens) + ' tokens' }, formatTokens(totalTokens), h('span', { class: 'kpi-unit', text: 'tokens' })),
      buildCompositionBar(comp, totalTokens, '总 Token 构成'),
      h(
        'ul',
        { class: 'comp-legend' },
        comp.map(function (item) {
          return h(
            'li',
            null,
            h('span', { class: 'dot ' + item.cls, 'aria-hidden': 'true' }),
            h('span', { text: item.label }),
            h('span', { class: 'comp-value', text: formatTokens(item.value), title: formatExact(item.value) })
          );
        })
      )
    ),
    h(
      'article',
      { class: 'kpi panel' },
      h('p', { class: 'kpi-label', text: '调用次数' }),
      h('p', { class: 'kpi-value', title: formatExact(total.calls) + ' 次' }, formatExact(total.calls)),
      h('p', { class: 'kpi-sub', text: '来自 ' + activeSources + ' 个工具的本地记录' })
    ),
    h(
      'article',
      { class: 'kpi panel' },
      h('p', { class: 'kpi-label', text: '使用模型' }),
      h('p', { class: 'kpi-value' }, String(models.length), h('span', { class: 'kpi-unit', text: '个' })),
      h('p', { class: 'kpi-sub', title: modelNames.join('、'), text: modelNames.join('、') })
    )
  );

  // 图表
  const chartsGrid = h(
    'section',
    { class: 'charts-grid', 'aria-label': '用量图表' },
    renderDonutPanel(models, totalTokens),
    renderTrendPanel(data, models, data.today)
  );

  // 模型明细
  const modelCards = models.map(function (model, index) {
    const modelComp = [
      { label: '输入（非缓存）', value: model.input || 0, cls: 'comp-input' },
      { label: '缓存读取', value: model.cacheRead || 0, cls: 'comp-cache' },
      { label: '输出', value: model.output || 0, cls: 'comp-output' },
    ];
    const toolTexts = (model.tools || []).map(function (tool) {
      return tool.label + ' ' + formatExact(tool.calls) + ' 次';
    });
    const toolDetail = (model.tools || [])
      .map(function (tool) {
        const providers = (tool.providers || [])
          .map(function (p) {
            return p.label + ' ' + formatExact(p.calls) + ' 次';
          })
          .join('、');
        return tool.label + '：' + providers;
      })
      .join('；');

    return h(
      'article',
      { class: 'model-card panel' },
      h(
        'header',
        { class: 'model-head' },
        h('span', { class: 'dot c' + modelColorIndex(model, index), 'aria-hidden': 'true' }),
        h('h3', { class: 'model-name', text: model.name, title: model.name }),
        h('span', { class: 'model-share', text: formatPercent(model.totalTokens, totalTokens) })
      ),
      h(
        'p',
        { class: 'model-total', title: formatExact(model.totalTokens) + ' tokens' },
        h('strong', { text: formatTokens(model.totalTokens) }),
        h('span', { class: 'model-total-unit', text: 'tokens' })
      ),
      buildCompositionBar(modelComp, model.totalTokens || 0, model.name + ' 的 Token 构成'),
      h(
        'dl',
        { class: 'model-stats' },
        modelComp.map(function (item) {
          return h(
            'div',
            { class: 'model-stat' },
            h('dt', { text: item.label, title: item.label }),
            h('dd', { text: formatTokens(item.value), title: formatExact(item.value) })
          );
        })
      ),
      h(
        'p',
        { class: 'model-meta', title: toolDetail },
        h('span', { text: '调用 ' + formatExact(model.calls) + ' 次' }),
        h('span', { class: 'model-meta-sep', 'aria-hidden': 'true', text: '·' }),
        h('span', { class: 'model-sources', text: '来源：' + toolTexts.join(' · ') })
      )
    );
  });

  const modelsSection = h(
    'section',
    { class: 'models-section', 'aria-labelledby': 'models-title' },
    h(
      'div',
      { class: 'section-head' },
      h('h2', { id: 'models-title', text: '模型用量明细' }),
      h('span', { class: 'panel-sub', text: '共 ' + models.length + ' 个模型 · 按 Token 总量排序' })
    ),
    h('div', { class: 'model-grid' }, modelCards)
  );

  nodes.push(kpiSection, chartsGrid, modelsSection);
  return nodes;
}

function modelColorIndex(model, fallbackIndex) {
  const value = model && typeof model.colorIndex === 'number' && model.colorIndex >= 0 ? model.colorIndex : fallbackIndex;
  return value % CHART_COLOR_COUNT;
}

function buildCompositionBar(segments, totalValue, label) {
  const ariaLabel =
    label +
    '：' +
    segments
      .map(function (item) {
        return item.label + ' ' + formatPercent(item.value, totalValue);
      })
      .join('，');
  const bar = h('div', { class: 'stack', role: 'img', 'aria-label': ariaLabel });
  if (totalValue > 0) {
    for (const item of segments) {
      if (!(item.value > 0)) continue;
      const seg = h('span', { class: 'stack-seg ' + item.cls });
      seg.style.width = (item.value / totalValue) * 100 + '%';
      seg.title = item.label + ' ' + formatExact(item.value) + '（' + formatPercent(item.value, totalValue) + '）';
      bar.appendChild(seg);
    }
  }
  return bar;
}

function renderDonutPanel(models, totalTokens) {
  return h(
    'article',
    { class: 'panel chart-panel' },
    h(
      'header',
      { class: 'panel-head' },
      h('h2', { text: '模型用量占比' }),
      h('span', { class: 'panel-sub', text: '按 Token 总量' })
    ),
    h('div', { class: 'donut-wrap' }, buildDonut(models, totalTokens)),
    h(
      'ul',
      { class: 'legend' },
      models.map(function (model, index) {
        return h(
          'li',
          { class: 'legend-item' },
          h('span', { class: 'dot c' + modelColorIndex(model, index), 'aria-hidden': 'true' }),
          h('span', { class: 'legend-name', text: model.name, title: model.name }),
          h('span', { class: 'legend-value', text: formatTokens(model.totalTokens), title: formatExact(model.totalTokens) }),
          h('span', { class: 'legend-share', text: formatPercent(model.totalTokens, totalTokens) })
        );
      })
    )
  );
}

function buildDonut(models, totalTokens) {
  const size = 208;
  const center = size / 2;
  const radius = 76;
  const stroke = 26;
  const circumference = 2 * Math.PI * radius;
  const node = svg('svg', {
    viewBox: '0 0 ' + size + ' ' + size,
    class: 'donut',
    role: 'img',
    'aria-label': '各模型 Token 用量占比环形图',
  });
  node.appendChild(svg('circle', { cx: center, cy: center, r: radius, fill: 'none', class: 'donut-track', 'stroke-width': stroke }));

  const visible = models.filter(function (model) {
    return model.totalTokens > 0;
  });
  const gap = visible.length > 1 ? 3 : 0;
  let offset = 0;
  for (const model of visible) {
    const fraction = model.totalTokens / totalTokens;
    const length = fraction * circumference;
    const drawLength = Math.max(length - gap, 0.5);
    const colorIndex = modelColorIndex(model, models.indexOf(model));
    const circle = svg('circle', {
      cx: center,
      cy: center,
      r: radius,
      fill: 'none',
      'stroke-width': stroke,
      class: 'donut-seg c' + colorIndex,
      'stroke-dasharray': drawLength + ' ' + (circumference - drawLength),
      'stroke-dashoffset': String(-offset),
      transform: 'rotate(-90 ' + center + ' ' + center + ')',
    });
    circle.appendChild(
      svg('title', {}, model.name + '：' + formatTokens(model.totalTokens) + ' tokens（' + formatPercent(model.totalTokens, totalTokens) + '）')
    );
    node.appendChild(circle);
    offset += length;
  }

  node.appendChild(svg('text', { x: center, y: center - 2, 'text-anchor': 'middle', class: 'donut-total' }, formatTokens(totalTokens)));
  node.appendChild(svg('text', { x: center, y: center + 18, 'text-anchor': 'middle', class: 'donut-caption' }, '总 Token'));
  return node;
}

function renderTrendPanel(data, models, todayKey) {
  const allDays = data.days || [];
  const days = allDays.length > MAX_TREND_DAYS ? allDays.slice(-MAX_TREND_DAYS) : allDays;
  const subText = allDays.length > MAX_TREND_DAYS ? '按本地日期 · 显示最近 ' + MAX_TREND_DAYS + ' 天' : '按本地日期 · 堆叠为各模型';
  return h(
    'article',
    { class: 'panel chart-panel' },
    h(
      'header',
      { class: 'panel-head' },
      h('h2', { text: '每日 Token 用量' }),
      h('span', { class: 'panel-sub', text: subText })
    ),
    buildTrendChart(days, models, todayKey),
    h(
      'ul',
      { class: 'legend legend-inline' },
      models.map(function (model, index) {
        return h(
          'li',
          { class: 'legend-item' },
          h('span', { class: 'dot c' + modelColorIndex(model, index), 'aria-hidden': 'true' }),
          h('span', { class: 'legend-name', text: model.name })
        );
      })
    )
  );
}

function niceCeil(value) {
  if (!(value > 0)) return 1;
  const exponent = Math.floor(Math.log10(value));
  const base = Math.pow(10, exponent);
  const fraction = value / base;
  let step;
  if (fraction <= 1) step = 1;
  else if (fraction <= 2) step = 2;
  else if (fraction <= 2.5) step = 2.5;
  else if (fraction <= 5) step = 5;
  else step = 10;
  return step * base;
}

function buildTrendChart(days, models, todayKey) {
  const width = 600;
  const height = 264;
  const left = 72;
  const right = 14;
  const top = 30;
  const bottom = 34;
  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;
  const baseY = top + plotHeight;

  const node = svg('svg', {
    viewBox: '0 0 ' + width + ' ' + height,
    class: 'trend',
    role: 'img',
    'aria-label': '每日 Token 用量堆叠柱状图',
  });

  let maxValue = 0;
  for (const day of days) if (day.totalTokens > maxValue) maxValue = day.totalTokens;
  const niceMax = niceCeil(maxValue > 0 ? maxValue : 1);

  const ticks = 4;
  for (let i = 0; i <= ticks; i++) {
    const ratio = i / ticks;
    const y = baseY - plotHeight * ratio;
    node.appendChild(
      svg('line', {
        x1: left,
        x2: left + plotWidth,
        y1: y,
        y2: y,
        class: i === 0 ? 'trend-axis' : 'trend-grid',
      })
    );
    node.appendChild(
      svg('text', { x: left - 8, y: y + 4, 'text-anchor': 'end', class: 'trend-tick' }, formatTokens(niceMax * ratio))
    );
  }

  if (days.length > 0) {
    const band = plotWidth / days.length;
    const barWidth = Math.min(46, band * 0.5);
    days.forEach(function (day, dayIndex) {
      const centerX = left + band * dayIndex + band / 2;
      const x = centerX - barWidth / 2;
      let cumulated = 0;
      models.forEach(function (model, modelIndex) {
        const entry = day.models ? day.models[model.key] : null;
        const value = entry ? entry.totalTokens : 0;
        if (!(value > 0)) return;
        const pixelHeight = (value / niceMax) * plotHeight;
        const y = baseY - cumulated - pixelHeight;
        const rect = svg('rect', {
          x: x,
          y: y,
          width: barWidth,
          height: Math.max(pixelHeight, 0.5),
          rx: 2,
          class: 'bar-seg c' + modelColorIndex(model, modelIndex),
        });
        rect.appendChild(
          svg('title', {}, formatDayFull(day.date) + ' · ' + model.name + '：' + formatTokens(value) + ' tokens（' + formatExact(value) + '）')
        );
        node.appendChild(rect);
        cumulated += pixelHeight;
      });
      node.appendChild(
        svg('text', { x: centerX, y: baseY - cumulated - 8, 'text-anchor': 'middle', class: 'trend-total' }, formatTokens(day.totalTokens))
      );
      node.appendChild(
        svg(
          'text',
          { x: centerX, y: baseY + 20, 'text-anchor': 'middle', class: 'trend-xlabel' },
          day.date === todayKey ? '今天' : formatDayShort(day.date)
        )
      );
    });
  }

  return node;
}

function sourceStatus(source) {
  if (source.missing) return { dot: 'status-muted', text: '未找到' };
  if (source.error) return { dot: 'status-danger', text: '读取失败' };
  if (source.fileErrors > 0) return { dot: 'status-warn', text: '部分文件失败' };
  if (!(source.records > 0)) return { dot: 'status-muted', text: '暂无记录' };
  return { dot: 'status-ok', text: '已读取' };
}

function renderSources(data) {
  const rows = (data.sources || []).map(function (source) {
    const status = sourceStatus(source);
    let meta;
    if (source.missing) meta = '未找到记录目录';
    else if (source.error === 'list_failed') meta = '无法读取记录目录';
    else if (!(source.records > 0)) meta = formatExact(source.files) + ' 个文件 · 暂无用量记录';
    else {
      meta = formatExact(source.files) + ' 个文件 · ' + formatExact(source.records) + ' 次调用';
      if (source.duplicates > 0) meta += ' · 跳过 ' + formatExact(source.duplicates) + ' 条重复';
    }
    return h(
      'li',
      { class: 'source-row' },
      h(
        'div',
        { class: 'source-main' },
        h('span', { class: 'source-name', text: source.label }),
        h('span', { class: 'source-desc', text: source.description })
      ),
      h(
        'div',
        { class: 'source-side' },
        h('span', { class: 'source-meta', text: meta }),
        h(
          'span',
          { class: 'pill' },
          h('span', { class: 'dot ' + status.dot, 'aria-hidden': 'true' }),
          h('span', { text: status.text })
        )
      )
    );
  });

  return h(
    'section',
    { class: 'panel sources', 'aria-labelledby': 'sources-title' },
    h('h2', { id: 'sources-title', text: '数据来源' }),
    h('ul', { class: 'source-list' }, rows),
    h('p', {
      class: 'note',
      text: '看板只读取 MiniMax Code 的会话记录和 zcode 的模型调用日志，汇总其中的 token 用量；刷新会重新扫描本地文件，不会修改原始记录。',
    })
  );
}

// ---------- 交互 ----------

function setRange(range) {
  if (RANGE_IDS.indexOf(range) < 0 || range === state.range) return;
  state.range = range;
  saveRange();
  fetchUsage({ fresh: false });
}

refs.refreshBtn.addEventListener('click', function () {
  fetchUsage({ fresh: true, announce: true });
});

refs.rangeGroup.addEventListener('click', function (event) {
  const target = event.target instanceof Element ? event.target.closest('button[data-range]') : null;
  if (!target) return;
  setRange(target.dataset.range || 'all');
});

document.addEventListener('visibilitychange', function () {
  if (document.visibilityState === 'hidden') saveRange();
});

function init() {
  state.range = loadSavedRange();
  updateChrome();
  fetchUsage({ fresh: false });
}

init();
