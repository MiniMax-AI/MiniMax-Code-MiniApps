'use strict';

const RANGE_IDS = ['all', '30d', '7d', 'today'];
const STORAGE_KEY = 'token-usage-board.range';
const CHART_COLOR_COUNT = 6;
const MAX_TREND_LABELS = 12;
const MAX_SCENE_ROWS = 8;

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

function formatMonthShort(key) {
  return Number(String(key).slice(5, 7)) + '月';
}

function formatMonthFull(key) {
  return String(key).slice(0, 4) + ' 年 ' + Number(String(key).slice(5, 7)) + ' 月';
}

function formatTime(ms) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
}

function formatDateTime(ms) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

function formatPercentValue(value) {
  const n = Number(value);
  if (value === null || value === undefined || !Number.isFinite(n)) return '—';
  const rounded = Math.round(n * 10) / 10;
  return (Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)) + '%';
}

function formatDuration(ms) {
  if (!(ms > 0)) return '';
  const total = Math.floor(ms / 1000);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const parts = [];
  if (days > 0) parts.push(days + ' 天');
  if (hours > 0) parts.push(hours + ' 小时');
  if (minutes > 0 && days === 0) parts.push(minutes + ' 分');
  return parts.join(' ');
}

function colorClass(index) {
  const value = typeof index === 'number' && index >= 0 ? index : 0;
  return 'c' + (value % CHART_COLOR_COUNT);
}

function kindClass(kind) {
  if (kind === 'plan') return 'kind-plan';
  if (kind === 'api-key') return 'kind-apikey';
  return 'kind-unknown';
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
    nodes.push(renderSources(data));
  } else {
    nodes.push(renderEmptyState());
    nodes.push(renderSources(data));
  }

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
    h('h2', { text: '正在读取本机用量记录…' }),
    h('p', { text: '汇总 zcode 历史用量数据库与 MiniMax Code 会话记录，稍等片刻。' })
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
    h('p', { text: '看板会读取本机 zcode 的历史用量数据库和 MiniMax Code 的会话记录。用这两个工具完成对话后，点击刷新即可看到数据。' }),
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
  const nodes = [];

  if (data.stale) {
    nodes.push(
      h(
        'div',
        { class: 'banner banner-warn', role: 'status' },
        h('strong', { text: '读取异常：' }),
        h('span', { text: '当前显示的是最近一次保存的快照（' + formatDateTime(data.generatedAt) + '）。' })
      )
    );
  }

  nodes.push(renderKpiSection(data));
  nodes.push(renderQuotaPanel(data));
  nodes.push(
    h(
      'section',
      { class: 'panel-grid', 'aria-label': '计费方式与 DeepSeek 拆分' },
      renderBillingPanel(data),
      renderDeepSeekPanel(data)
    )
  );
  nodes.push(
    h(
      'section',
      { class: 'charts-grid', 'aria-label': '渠道占比与用量趋势' },
      renderChannelDonutPanel(data),
      renderTrendPanel(data)
    )
  );
  nodes.push(renderModelsSection(data));
  nodes.push(
    h(
      'section',
      { class: 'panel-grid', 'aria-label': '调用场景与数据来源' },
      renderScenesPanel(data),
      renderSources(data)
    )
  );
  return nodes;
}

function renderKpiSection(data) {
  const total = data.totals;
  const totalTokens = total.totalTokens || 0;
  const models = data.models || [];
  const channels = data.channels || [];
  const comp = [
    { label: '输入（非缓存）', value: total.input || 0, cls: 'comp-input' },
    { label: '缓存读取', value: total.cacheRead || 0, cls: 'comp-cache' },
    { label: '输出', value: total.output || 0, cls: 'comp-output' },
  ];
  const callParts = ['成功 ' + formatExact(total.completedCalls)];
  if (total.errorCalls > 0) callParts.push('失败 ' + formatExact(total.errorCalls));
  if (total.cancelledCalls > 0) callParts.push('取消 ' + formatExact(total.cancelledCalls));

  return h(
    'section',
    { class: 'kpi-grid', 'aria-label': '用量总览' },
    h(
      'article',
      { class: 'kpi kpi-main panel' },
      h('p', { class: 'kpi-label', text: '总 Token 用量' }),
      h(
        'p',
        { class: 'kpi-value', title: formatExact(totalTokens) + ' tokens' },
        formatTokens(totalTokens),
        h('span', { class: 'kpi-unit', text: 'tokens' })
      ),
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
      h('p', { class: 'kpi-sub', text: callParts.join(' · ') })
    ),
    h(
      'article',
      { class: 'kpi panel' },
      h('p', { class: 'kpi-label', text: '模型与渠道' }),
      h('p', { class: 'kpi-value' }, String(models.length), h('span', { class: 'kpi-unit', text: '个模型' })),
      h('p', { class: 'kpi-sub', text: '来自 ' + channels.length + ' 个计费渠道' })
    )
  );
}

function quotaStatusInfo(win) {
  const status = win ? win.status : null;
  if (status === 1) return { dot: 'status-ok', text: win.statusText || '正常', fill: '' };
  if (status === 2) return { dot: 'status-danger', text: win.statusText || '已用尽', fill: 'is-exhausted' };
  if (status === 3) return { dot: 'status-muted', text: win.statusText || '无此限制', fill: 'is-muted' };
  return { dot: 'status-muted', text: (win && win.statusText) || '状态未知', fill: 'is-muted' };
}

function buildQuotaWindow(title, win) {
  const w = win || {};
  const status = quotaStatusInfo(w);
  const noLimit = w.status === 3;
  const remainingText = noLimit ? '不限' : formatPercentValue(w.remainingPercent);
  const usedText = formatPercentValue(w.usedPercent);
  const ariaLabel = title + (noLimit ? '：无此限制' : '：剩余 ' + remainingText + '，已用 ' + usedText);
  const bar = h('div', { class: 'quota-track', role: 'img', 'aria-label': ariaLabel });
  const fill = h('span', { class: 'quota-fill ' + status.fill });
  let fillPercent = 0;
  if (noLimit) fillPercent = 100;
  else if (w.remainingPercent !== null && w.remainingPercent !== undefined && Number.isFinite(Number(w.remainingPercent))) {
    fillPercent = Math.max(0, Math.min(100, Number(w.remainingPercent)));
  }
  fill.style.width = fillPercent + '%';
  bar.appendChild(fill);

  const metaParts = [];
  if (w.endTimeMs !== null && w.endTimeMs !== undefined && Number.isFinite(Number(w.endTimeMs))) {
    metaParts.push('重置 ' + formatDateTime(Number(w.endTimeMs)));
    const remainMs = Number(w.endTimeMs) - Date.now();
    if (remainMs > 0) metaParts.push('还有 ' + (formatDuration(remainMs) || '不到 1 分钟'));
    else metaParts.push('即将重置');
  }

  return h(
    'div',
    { class: 'quota-window' },
    h(
      'header',
      { class: 'quota-head' },
      h('h3', { class: 'quota-name', text: title }),
      h('span', { class: 'pill quota-pill' }, h('span', { class: 'dot ' + status.dot, 'aria-hidden': 'true' }), h('span', { text: status.text }))
    ),
    h(
      'p',
      { class: 'quota-value' },
      h('strong', { text: remainingText }),
      h('span', { class: 'quota-unit', text: noLimit ? '' : '剩余' }),
      h('span', { class: 'quota-used', text: '已用 ' + usedText })
    ),
    bar,
    metaParts.length ? h('p', { class: 'quota-meta', text: metaParts.join(' · ') }) : null
  );
}

function renderQuotaPanel(data) {
  const quota = data.quota;
  const subText = quota && quota.ok ? 'MiniMax M Plan · ' + quota.regionLabel + ' · 实时查询' : 'MiniMax M Plan';
  const section = h(
    'section',
    { class: 'panel vstack quota-panel', 'aria-labelledby': 'quota-title' },
    h('header', { class: 'panel-head' }, h('h2', { id: 'quota-title', text: '订阅套餐额度' }), h('span', { class: 'panel-sub', text: subText }))
  );
  if (!quota) {
    section.appendChild(h('p', { class: 'panel-empty', text: '暂无套餐额度数据。' }));
    return section;
  }
  if (!quota.ok) {
    section.appendChild(h('p', { class: 'panel-empty', text: (quota.message || '额度查询失败') + '。' }));
    return section;
  }
  const pools = quota.pools || [];
  if (pools.length === 0) {
    section.appendChild(h('p', { class: 'panel-empty', text: '额度接口未返回套餐信息。' }));
    return section;
  }
  for (const pool of pools) {
    if (pools.length > 1 || pool.name !== 'general') {
      section.appendChild(h('p', { class: 'quota-pool', text: '额度池：' + pool.name }));
    }
    section.appendChild(h('div', { class: 'quota-grid' }, buildQuotaWindow('5 小时窗口', pool.interval), buildQuotaWindow('周额度', pool.weekly)));
  }
  return section;
}

function renderBillingPanel(data) {
  const items = data.billing || [];
  const totalTokens = data.totals.totalTokens || 0;
  const rows = items.map(function (item) {
    return h(
      'li',
      { class: 'kind-item' },
      h(
        'div',
        { class: 'kind-head' },
        h('span', { class: 'dot ' + kindClass(item.kind), 'aria-hidden': 'true' }),
        h('span', { class: 'kind-name', text: item.label }),
        h('span', { class: 'kind-share', text: formatPercent(item.totalTokens, totalTokens) })
      ),
      h(
        'p',
        { class: 'kind-value' },
        h('strong', { title: formatExact(item.totalTokens) + ' tokens', text: formatTokens(item.totalTokens) }),
        h('span', { text: ' tokens · ' + formatExact(item.calls) + ' 次调用' })
      ),
      h(
        'p',
        { class: 'kind-channels', text: (item.channels || []).map(function (c) { return c.label; }).join('、') }
      )
    );
  });

  return h(
    'article',
    { class: 'panel vstack' },
    h(
      'header',
      { class: 'panel-head' },
      h('h2', { text: '计费方式构成' }),
      h('span', { class: 'panel-sub', text: '套餐 vs 官方 API Key' })
    ),
    buildSplitBar(
      items.map(function (item) { return { kind: item.kind, label: item.label, totalTokens: item.totalTokens }; }),
      totalTokens,
      '按计费方式的 Token 占比'
    ),
    h('ul', { class: 'kind-list' }, rows)
  );
}

function renderDeepSeekPanel(data) {
  const ds = data.deepseek;
  const head = h(
    'header',
    { class: 'panel-head' },
    h('h2', { text: 'DeepSeek 用量拆分' }),
    h('span', { class: 'panel-sub', text: '同一模型按计费渠道区分' })
  );
  if (!ds) {
    return h('article', { class: 'panel vstack' }, head, h('p', { class: 'panel-empty', text: '当前时间范围内没有 DeepSeek 用量。' }));
  }

  const totalTokens = ds.totalTokens || 0;
  const groups = ds.groups || [];
  const kinds = ['plan', 'api-key'];
  if (groups.some(function (g) { return g.kind === 'unknown'; })) kinds.push('unknown');

  const tiles = kinds.map(function (kind) {
    let group = null;
    for (const g of groups) if (g.kind === kind) group = g;
    const label = group ? group.label : kind === 'plan' ? '通过套餐' : kind === 'api-key' ? '通过官方 API Key' : '通过其他渠道';
    const channels = group ? group.channels : [];
    const models = group ? group.models : [];
    const tokens = group ? group.totalTokens : 0;
    const calls = group ? group.calls : 0;
    return h(
      'div',
      { class: 'ds-group' },
      h(
        'div',
        { class: 'ds-group-head' },
        h('span', { class: 'dot ' + kindClass(kind), 'aria-hidden': 'true' }),
        h('span', { class: 'ds-group-name', text: label }),
        h('span', { class: 'ds-group-share', text: formatPercent(tokens, totalTokens) })
      ),
      h(
        'p',
        { class: 'ds-group-value' },
        h('strong', { title: formatExact(tokens) + ' tokens', text: formatTokens(tokens) }),
        h('span', { text: ' tokens · ' + formatExact(calls) + ' 次调用' })
      ),
      h('p', { class: 'ds-group-meta', text: channels.length ? '渠道：' + channels.join('、') : '渠道：—' }),
      h('p', { class: 'ds-group-meta', text: models.length ? '模型：' + models.join('、') : '模型：—' })
    );
  });

  return h(
    'article',
    { class: 'panel vstack' },
    head,
    h(
      'p',
      { class: 'ds-summary' },
      h('span', { class: 'ds-summary-label', text: 'DeepSeek 合计' }),
      h('strong', { class: 'ds-summary-value', title: formatExact(totalTokens) + ' tokens', text: formatTokens(totalTokens) }),
      h(
        'span',
        { class: 'ds-summary-meta', text: 'tokens · ' + formatExact(ds.calls) + ' 次调用 · 占全部 ' + formatPercent(totalTokens, data.totals.totalTokens || 0) }
      )
    ),
    buildSplitBar(
      groups.map(function (g) { return { kind: g.kind, label: g.label, totalTokens: g.totalTokens }; }),
      totalTokens,
      'DeepSeek 用量按计费渠道拆分'
    ),
    h('div', { class: 'ds-groups' }, tiles)
  );
}

function buildSplitBar(items, totalValue, label) {
  const ariaLabel =
    label +
    '：' +
    items
      .map(function (item) {
        return item.label + ' ' + formatPercent(item.totalTokens, totalValue);
      })
      .join('，');
  const bar = h('div', { class: 'split-bar', role: 'img', 'aria-label': ariaLabel });
  if (totalValue > 0) {
    for (const item of items) {
      if (!(item.totalTokens > 0)) continue;
      const seg = h('span', { class: 'split-seg ' + kindClass(item.kind) });
      seg.style.width = (item.totalTokens / totalValue) * 100 + '%';
      seg.title = item.label + ' ' + formatTokens(item.totalTokens) + '（' + formatPercent(item.totalTokens, totalValue) + '）';
      bar.appendChild(seg);
    }
  }
  return bar;
}

function renderChannelDonutPanel(data) {
  const channels = data.channels || [];
  const totalTokens = data.totals.totalTokens || 0;
  return h(
    'article',
    { class: 'panel chart-panel' },
    h(
      'header',
      { class: 'panel-head' },
      h('h2', { text: '渠道用量占比' }),
      h('span', { class: 'panel-sub', text: '按计费渠道 · Token 总量' })
    ),
    h('div', { class: 'donut-wrap' }, buildDonut(channels, totalTokens)),
    h(
      'ul',
      { class: 'legend' },
      channels.map(function (channel) {
        return h(
          'li',
          { class: 'legend-item' },
          h('span', { class: 'dot ' + colorClass(channel.colorIndex), 'aria-hidden': 'true' }),
          h('span', { class: 'legend-name', text: channel.label, title: channel.label }),
          h('span', { class: 'legend-value', text: formatTokens(channel.totalTokens), title: formatExact(channel.totalTokens) }),
          h('span', { class: 'legend-share', text: formatPercent(channel.totalTokens, totalTokens) })
        );
      })
    )
  );
}

function buildDonut(channels, totalTokens) {
  const size = 208;
  const center = size / 2;
  const radius = 76;
  const stroke = 26;
  const circumference = 2 * Math.PI * radius;
  const node = svg('svg', {
    viewBox: '0 0 ' + size + ' ' + size,
    class: 'donut',
    role: 'img',
    'aria-label': '各计费渠道 Token 用量占比环形图',
  });
  node.appendChild(svg('circle', { cx: center, cy: center, r: radius, fill: 'none', class: 'donut-track', 'stroke-width': stroke }));

  const visible = channels.filter(function (channel) {
    return channel.totalTokens > 0;
  });
  const gap = visible.length > 1 ? 3 : 0;
  let offset = 0;
  for (const channel of visible) {
    const fraction = channel.totalTokens / totalTokens;
    const length = fraction * circumference;
    const drawLength = Math.max(length - gap, 0.5);
    const circle = svg('circle', {
      cx: center,
      cy: center,
      r: radius,
      fill: 'none',
      'stroke-width': stroke,
      class: 'donut-seg ' + colorClass(channel.colorIndex),
      'stroke-dasharray': drawLength + ' ' + (circumference - drawLength),
      'stroke-dashoffset': String(-offset),
      transform: 'rotate(-90 ' + center + ' ' + center + ')',
    });
    circle.appendChild(
      svg('title', {}, channel.label + '：' + formatTokens(channel.totalTokens) + ' tokens（' + formatPercent(channel.totalTokens, totalTokens) + '）')
    );
    node.appendChild(circle);
    offset += length;
  }

  node.appendChild(svg('text', { x: center, y: center - 2, 'text-anchor': 'middle', class: 'donut-total' }, formatTokens(totalTokens)));
  node.appendChild(svg('text', { x: center, y: center + 18, 'text-anchor': 'middle', class: 'donut-caption' }, '总 Token'));
  return node;
}

function renderTrendPanel(data) {
  const channels = data.channels || [];
  const monthly = data.range === 'all';
  const buckets = buildTrendBuckets(data, monthly);
  const subText = monthly ? '按月 · 堆叠为各渠道' : '按天 · 堆叠为各渠道';
  return h(
    'article',
    { class: 'panel chart-panel' },
    h(
      'header',
      { class: 'panel-head' },
      h('h2', { text: '用量趋势' }),
      h('span', { class: 'panel-sub', text: subText })
    ),
    buildTrendChart(buckets, channels),
    h(
      'ul',
      { class: 'legend legend-inline' },
      channels.map(function (channel) {
        return h(
          'li',
          { class: 'legend-item' },
          h('span', { class: 'dot ' + colorClass(channel.colorIndex), 'aria-hidden': 'true' }),
          h('span', { class: 'legend-name', text: channel.label })
        );
      })
    )
  );
}

function buildTrendBuckets(data, monthly) {
  const buckets = [];
  if (monthly) {
    const map = new Map();
    for (const day of data.days || []) {
      const key = day.date.slice(0, 7);
      let bucket = map.get(key);
      if (!bucket) {
        bucket = { key: key, label: formatMonthShort(key), full: formatMonthFull(key), totalTokens: 0, calls: 0, channels: {} };
        map.set(key, bucket);
      }
      bucket.totalTokens += day.totalTokens || 0;
      bucket.calls += day.calls || 0;
      const chs = day.channels || {};
      for (const ck of Object.keys(chs)) bucket.channels[ck] = (bucket.channels[ck] || 0) + chs[ck].totalTokens;
    }
    const list = Array.from(map.values()).sort(function (a, b) {
      return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    });
    for (const item of list) buckets.push(item);
  } else {
    const byDate = new Map();
    for (const day of data.days || []) byDate.set(day.date, day);
    const keys = [];
    const win = data.windows;
    if (win && win.from && win.to) {
      const cursor = parseDayKey(win.from);
      const end = parseDayKey(win.to);
      let guard = 0;
      while (cursor.getTime() <= end.getTime() && guard < 400) {
        keys.push(cursor.getFullYear() + '-' + pad2(cursor.getMonth() + 1) + '-' + pad2(cursor.getDate()));
        cursor.setDate(cursor.getDate() + 1);
        guard += 1;
      }
    } else {
      for (const day of data.days || []) keys.push(day.date);
    }
    for (const key of keys) {
      const day = byDate.get(key);
      const channels = {};
      if (day) {
        const chs = day.channels || {};
        for (const ck of Object.keys(chs)) channels[ck] = chs[ck].totalTokens;
      }
      buckets.push({
        key: key,
        label: key === data.today ? '今天' : formatDayShort(key),
        full: formatDayFull(key),
        totalTokens: day ? day.totalTokens || 0 : 0,
        calls: day ? day.calls || 0 : 0,
        channels: channels,
      });
    }
  }
  return buckets;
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

function buildTrendChart(buckets, channels) {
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
    'aria-label': '用量趋势堆叠柱状图',
  });

  let maxValue = 0;
  for (const bucket of buckets) if (bucket.totalTokens > maxValue) maxValue = bucket.totalTokens;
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
    node.appendChild(svg('text', { x: left - 8, y: y + 4, 'text-anchor': 'end', class: 'trend-tick' }, formatTokens(niceMax * ratio)));
  }

  const count = buckets.length;
  if (count > 0) {
    const band = plotWidth / count;
    const barWidth = Math.min(46, band * 0.55);
    const labelEvery = count <= 8 ? 1 : Math.ceil(count / 6);
    const showTopLabels = count <= MAX_TREND_LABELS;

    buckets.forEach(function (bucket, index) {
      const centerX = left + band * index + band / 2;
      const x = centerX - barWidth / 2;
      let cumulated = 0;
      channels.forEach(function (channel) {
        const value = bucket.channels[channel.key] || 0;
        if (!(value > 0)) return;
        const pixelHeight = (value / niceMax) * plotHeight;
        const y = baseY - cumulated - pixelHeight;
        const rect = svg('rect', {
          x: x,
          y: y,
          width: barWidth,
          height: Math.max(pixelHeight, 0.5),
          rx: 2,
          class: 'bar-seg ' + colorClass(channel.colorIndex),
        });
        rect.appendChild(
          svg('title', {}, bucket.full + ' · ' + channel.label + '：' + formatTokens(value) + ' tokens（' + formatExact(value) + '）')
        );
        node.appendChild(rect);
        cumulated += pixelHeight;
      });

      if (showTopLabels) {
        node.appendChild(
          svg('text', { x: centerX, y: baseY - cumulated - 8, 'text-anchor': 'middle', class: 'trend-total' }, formatTokens(bucket.totalTokens))
        );
      }

      const showX =
        labelEvery === 1 ||
        index === 0 ||
        index === count - 1 ||
        (index % labelEvery === 0 && count - 1 - index >= Math.ceil(labelEvery / 2));
      if (showX) {
        node.appendChild(svg('text', { x: centerX, y: baseY + 20, 'text-anchor': 'middle', class: 'trend-xlabel' }, bucket.label));
      }
    });
  }

  return node;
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

function renderModelsSection(data) {
  const models = data.models || [];
  const totalTokens = data.totals.totalTokens || 0;
  const headRow = h(
    'tr',
    null,
    h('th', { scope: 'col', text: '模型' }),
    h('th', { scope: 'col', text: '渠道' }),
    h('th', { scope: 'col', class: 'num', text: '合计 Token' }),
    h('th', { scope: 'col', class: 'num', text: '占比' }),
    h('th', { scope: 'col', class: 'num', text: '调用次数' }),
    h('th', { scope: 'col', class: 'num', text: '输入（非缓存）' }),
    h('th', { scope: 'col', class: 'num', text: '缓存读取' }),
    h('th', { scope: 'col', class: 'num', text: '输出' })
  );

  const rows = models.map(function (model) {
    const failParts = [];
    if (model.errorCalls > 0) failParts.push('失败 ' + formatExact(model.errorCalls));
    if (model.cancelledCalls > 0) failParts.push('取消 ' + formatExact(model.cancelledCalls));
    const shareNum = totalTokens > 0 ? (model.totalTokens / totalTokens) * 100 : 0;
    const shareFill = h('span', { class: 'share-fill ' + colorClass(model.colorIndex) });
    shareFill.style.width = Math.max(0, Math.min(100, shareNum)) + '%';
    return h(
      'tr',
      null,
      h(
        'th',
        { scope: 'row', class: 'model-cell' },
        h(
          'span',
          { class: 'model-cell-inner' },
          h('span', { class: 'dot ' + colorClass(model.colorIndex), 'aria-hidden': 'true' }),
          h('span', { class: 'model-cell-name', text: model.name, title: model.name })
        )
      ),
      h('td', { class: 'channel-cell', text: model.channelLabel }),
      h('td', { class: 'num' }, h('strong', { title: formatExact(model.totalTokens) + ' tokens', text: formatTokens(model.totalTokens) })),
      h(
        'td',
        { class: 'num' },
        h(
          'span',
          { class: 'share-cell' },
          h('span', { text: formatPercent(model.totalTokens, totalTokens) }),
          h('span', { class: 'share-track' }, shareFill)
        )
      ),
      h('td', { class: 'num' }, formatExact(model.calls), failParts.length ? h('span', { class: 'cell-sub', text: failParts.join(' · ') }) : null),
      h('td', { class: 'num', title: formatExact(model.input) + ' tokens' }, formatTokens(model.input)),
      h(
        'td',
        { class: 'num' },
        formatTokens(model.cacheRead),
        h('span', { class: 'cell-sub', text: model.cacheHitRate === null || model.cacheHitRate === undefined ? '命中 —' : '命中 ' + Number(model.cacheHitRate).toFixed(1) + '%' })
      ),
      h('td', { class: 'num', title: formatExact(model.output) + ' tokens' }, formatTokens(model.output))
    );
  });

  return h(
    'section',
    { class: 'panel vstack', 'aria-labelledby': 'models-title' },
    h(
      'div',
      { class: 'section-head' },
      h('h2', { id: 'models-title', text: '模型用量明细' }),
      h('span', { class: 'panel-sub', text: '共 ' + models.length + ' 个模型 · 按 Token 总量排序' })
    ),
    h(
      'div',
      { class: 'table-wrap' },
      h('table', { class: 'data-table', 'aria-label': '模型用量明细' }, h('thead', null, headRow), h('tbody', null, rows))
    )
  );
}

function renderScenesPanel(data) {
  const scenes = (data.scenes || []).slice(0, MAX_SCENE_ROWS);
  const head = h(
    'header',
    { class: 'panel-head' },
    h('h2', { text: '调用场景' }),
    h('span', { class: 'panel-sub', text: 'zcode · 按请求类型' })
  );
  if (scenes.length === 0) {
    return h('article', { class: 'panel vstack' }, head, h('p', { class: 'panel-empty', text: '当前时间范围内没有带调用场景的 zcode 记录。' }));
  }
  const maxCalls = scenes[0].calls || 1;
  const rows = scenes.map(function (scene) {
    const bar = h('span', { class: 'hbar' });
    bar.style.width = Math.max(2, Math.round((scene.calls / maxCalls) * 100)) + '%';
    return h(
      'li',
      { class: 'scene-row' },
      h('span', { class: 'scene-name', text: scene.label, title: scene.label }),
      h('span', { class: 'hbar-track' }, bar),
      h('span', { class: 'scene-meta', title: formatExact(scene.totalTokens) + ' tokens', text: formatExact(scene.calls) + ' 次 · ' + formatTokens(scene.totalTokens) })
    );
  });
  return h(
    'article',
    { class: 'panel vstack' },
    head,
    h('ul', { class: 'scene-list' }, rows),
    h('p', { class: 'note', text: '统计 zcode 数据库中的请求类型；MiniMax Code 的会话记录不含该字段。' })
  );
}

function sourceStatus(source) {
  if (source.missing) return { dot: 'status-muted', text: '未找到' };
  if (source.error) return { dot: 'status-danger', text: '读取失败' };
  if (source.fileErrors > 0) return { dot: 'status-warn', text: '部分失败' };
  if (!(source.records > 0)) return { dot: 'status-muted', text: '暂无记录' };
  return { dot: 'status-ok', text: '已读取' };
}

function sourceMeta(source) {
  if (source.missing) return '未找到记录';
  if (source.error === 'list_failed') return '无法读取记录目录';
  if (source.error === 'read_failed') return '无法读取用量数据';
  const units = Number(source.units) || 0;
  const unitLabel = source.unitLabel || '个文件';
  if (!(source.records > 0)) {
    return units > 0 ? formatExact(units) + ' ' + unitLabel + ' · 暂无用量记录' : '暂无用量记录';
  }
  let meta = formatExact(units) + ' ' + unitLabel + ' · ' + formatExact(source.records) + ' 次调用';
  if (source.sessions > 0 && source.id !== 'mcode') meta += ' · ' + formatExact(source.sessions) + ' 个会话';
  if (source.duplicates > 0) meta += ' · 跳过 ' + formatExact(source.duplicates) + ' 条重复';
  if (source.fileErrors > 0) meta += ' · ' + formatExact(source.fileErrors) + ' 个文件读取失败';
  return meta;
}

function renderSources(data) {
  const rows = (data.sources || []).map(function (source) {
    const status = sourceStatus(source);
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
        h('span', { class: 'source-meta', text: sourceMeta(source) }),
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
      text: '看板读取 zcode 的历史用量数据库与 MiniMax Code 的会话记录，按计费渠道与模型汇总 token 用量；套餐额度通过 MiniMax 官方接口查询。刷新会重新扫描并更新额度，不会修改原始记录。',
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
