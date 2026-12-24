/* 网页变更监控台 · 页面逻辑
   职责：按分类拉取状态、渲染变更流与前后快照对比、接收实时推送。 */

const state = {
  apiRoot: '',
  category: 'all',
  targets: [],
  changes: [],
  categories: [],
  extractModes: [],
  settings: { autoSummarize: false, desktopNotify: true, webhookUrl: '' },
  stats: {},
  openChangeId: null,
  detail: null,
  detailTab: 'diff',
  scanning: false,
  catButtons: new Map(),
};

const $ = (sel) => document.querySelector(sel);
const el = {
  pulse: $('#pulse'), brandSub: $('#brand-sub'), statChanges: $('#stat-changes'),
  cards: $('#cards'), empty: $('#empty'), streamTitle: $('#stream-title'), streamHint: $('#stream-hint'),
  targetList: $('#target-list'), cats: $('.cats'), addForm: $('#add-form'),
  detail: $('#detail'), detailBody: $('#detail-body'), detailPlaceholder: $('#detail-placeholder'),
  settingsPanel: $('#settings-panel'), toasts: $('#toasts'),
};

const CAT_CLASS = { price: '价格页', stock: '库存页', notice: '公告页', competitor: '竞品页', jobs: '招聘页' };

/* ---------------- API ---------------- */

async function resolveApiRoot() {
  const base = location.pathname.replace(/\/[^/]*$/, '');
  for (const root of [base, '']) {
    try {
      const response = await fetch(`${root}/api/state?hours=1`, { headers: { accept: 'application/json' } });
      if (response.ok) { state.apiRoot = root; return root; }
    } catch { /* 试下一个 */ }
  }
  state.apiRoot = '';
  return '';
}

function apiUrl(path) {
  return `${state.apiRoot}${path}`;
}

async function api(path, options = {}) {
  const response = await fetch(apiUrl(path), {
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    ...options,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  if (!response.ok) {
    let detail = '';
    try { detail = (await response.json()).error ?? ''; } catch { /* ignore */ }
    throw new Error(`${response.status}${detail ? ` ${detail}` : ''}`);
  }
  return await response.json();
}

/* ---------------- 渲染 ---------------- */

function ensureCategoryButtons() {
  if (state.catButtons.size) return;
  const ordered = [{ key: 'all', label: '全部' }, ...state.categories.map((c) => ({ key: c.key, label: c.label }))];
  for (const cat of ordered) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'cat';
    button.dataset.cat = cat.key;
    button.innerHTML = `${cat.label}<span class="cat-count"></span>`;
    button.addEventListener('click', () => {
      state.category = cat.key;
      updateCategories();
      renderTargets();
      renderStream();
    });
    state.catButtons.set(cat.key, button);
    el.cats.appendChild(button);
  }
}

function updateCategories() {
  ensureCategoryButtons();
  for (const [key, button] of state.catButtons) {
    const count = key === 'all'
      ? state.changes.length
      : state.changes.filter((c) => c.category === key).length;
    button.querySelector('.cat-count').textContent = String(count);
    button.classList.toggle('is-active', state.category === key);
  }
}

function renderTargets() {
  el.targetList.innerHTML = '';
  const targets = state.category === 'all'
    ? state.targets
    : state.targets.filter((t) => t.category === state.category);

  if (!targets.length) {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = '这个分类下还没有监控目标。';
    el.targetList.appendChild(li);
    return;
  }

  for (const target of targets) {
    const li = document.createElement('li');
    li.className = 'target';
    li.dataset.id = target.id;

    const statusClass = target.lastStatus === 'ok' ? 'ok'
      : target.lastStatus === 'error' || target.lastStatus === 'http_error' ? 'error'
      : target.lastStatus === 'pending' ? 'pending' : '';

    const top = document.createElement('div');
    top.className = 'target-top';
    top.innerHTML = '<span class="dot"></span><span class="target-name"></span>';
    top.querySelector('.dot').className = `dot ${statusClass}`;
    top.querySelector('.target-name').textContent = target.name;

    const meta = document.createElement('div');
    meta.className = 'target-meta';
    const cat = document.createElement('span');
    cat.className = 'chip';
    cat.textContent = target.categoryLabel;
    const seen = document.createElement('span');
    seen.textContent = target.lastCheckedAt ? `上次 ${fmtTime(target.lastCheckedAt)}` : '未检查';
    const count = document.createElement('span');
    count.textContent = `${target.changeCount ?? 0} 次变更`;
    meta.append(cat, seen, count);

    const nextIn = nextCheckIn(target);
    if (nextIn !== null) {
      const next = document.createElement('span');
      next.textContent = `下次 ${Math.ceil(nextIn / 1000)}s`;
      meta.appendChild(next);
    }
    if (target.fixture) {
      const fixture = document.createElement('span');
      fixture.className = 'chip fixture';
      fixture.textContent = '示例';
      meta.appendChild(fixture);
    }
    if (target.lastError) {
      const err = document.createElement('span');
      err.className = 'tag-error';
      err.textContent = target.lastError;
      meta.appendChild(err);
    }

    const actions = document.createElement('div');
    actions.className = 'target-actions';
    actions.append(
      button('立即检查', async (event) => { event.stopPropagation(); await checkNow(target.id); }),
      button(target.enabled ? '暂停' : '启用', async (event) => { event.stopPropagation(); await toggleTarget(target); }),
      button('删除', async (event) => { event.stopPropagation(); await removeTarget(target); }),
    );
    if (target.fixture) {
      actions.appendChild(button('制造一次变更', async (event) => {
        event.stopPropagation();
        await advanceFixture(target);
      }));
    }

    li.append(top, meta, actions);
    li.addEventListener('click', () => {
      state.category = target.category;
      updateCategories();
      renderTargets();
      renderStream();
    });
    el.targetList.appendChild(li);
  }
}

function button(label, handler) {
  const node = document.createElement('button');
  node.type = 'button';
  node.className = 'btn btn-tiny';
  node.textContent = label;
  node.addEventListener('click', handler);
  return node;
}

function nextCheckIn(target) {
  if (!target.enabled || !target.lastCheckedAt) return null;
  const due = Date.parse(target.lastCheckedAt) + (target.intervalSec ?? 60) * 1000;
  return Math.max(0, due - Date.now());
}

function filteredChanges() {
  return state.category === 'all'
    ? state.changes
    : state.changes.filter((c) => c.category === state.category);
}

function renderStream() {
  const label = state.category === 'all' ? '全部变更' : (CAT_CLASS[state.category] ?? state.category);
  el.streamTitle.textContent = label;
  const items = filteredChanges();
  el.streamHint.textContent = `按检测时间倒序 · ${items.length} 条`;

  el.cards.innerHTML = '';
  el.empty.hidden = items.length > 0;

  let lastDay = '';
  for (const change of items) {
    const day = dayKey(change.detectedAt);
    if (day !== lastDay) {
      lastDay = day;
      const sep = document.createElement('div');
      sep.className = 'day-sep';
      sep.textContent = day;
      el.cards.appendChild(sep);
    }

    const card = document.createElement('article');
    card.className = `card${state.openChangeId === change.id ? ' is-open' : ''}`;
    card.dataset.id = change.id;
    card.setAttribute('role', 'article');

    const head = document.createElement('div');
    head.className = 'card-head';
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.dataset.cat = change.category;
    badge.textContent = change.categoryLabel ?? CAT_CLASS[change.category] ?? change.category;
    const title = document.createElement('h3');
    title.textContent = change.targetName;
    const time = document.createElement('time');
    time.dateTime = change.detectedAt;
    time.textContent = fmtTime(change.detectedAt);
    head.append(badge, title, time);

    const meta = document.createElement('p');
    meta.className = 'card-meta';
    meta.textContent = `${change.diffSummary} · ${change.headline}`;

    const foot = document.createElement('div');
    foot.className = 'card-foot';
    const counts = document.createElement('span');
    counts.textContent = `+${change.added} / -${change.removed}`;
    const url = document.createElement('span');
    url.textContent = change.url;
    foot.append(counts, url);

    card.append(head, meta, foot);
    card.addEventListener('click', () => void openDetail(change.id));
    el.cards.appendChild(card);
  }
}

function renderDetail() {
  const detail = state.detail;
  if (!detail) {
    el.detailBody.hidden = true;
    el.detailPlaceholder.hidden = false;
    return;
  }
  el.detailPlaceholder.hidden = true;
  el.detailBody.hidden = false;
  const change = detail.change;
  el.detailBody.innerHTML = '';

  const title = document.createElement('h2');
  title.textContent = change.targetName;
  const sub = document.createElement('div');
  sub.className = 'sub';
  sub.textContent = `${change.categoryLabel} · ${fmtTime(change.detectedAt, true)} · ${change.diffSummary}`;
  const summary = document.createElement('p');
  summary.className = 'card-meta';
  summary.textContent = `关注点：${change.headline}`;
  el.detailBody.append(title, sub, summary);

  const actions = document.createElement('div');
  actions.className = 'detail-actions';
  actions.append(
    button('复制差异', () => void copyDiff()),
    button('交给 Agent', () => void handToAgent()),
  );
  actions.lastChild.className = 'btn btn-primary';
  el.detailBody.appendChild(actions);

  const tabs = document.createElement('div');
  tabs.className = 'tabs';
  for (const [key, label] of [['diff', '逐行差异'], ['before', '变更前快照'], ['after', '变更后快照']]) {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = `tab${state.detailTab === key ? ' is-active' : ''}`;
    tab.textContent = label;
    tab.addEventListener('click', () => { state.detailTab = key; renderDetail(); });
    tabs.appendChild(tab);
  }
  el.detailBody.appendChild(tabs);

  if (state.detailTab === 'diff') {
    const diff = document.createElement('div');
    diff.className = 'diff';
    const ops = detail.diff ?? [];
    for (const op of ops) {
      const line = document.createElement('div');
      line.className = `diff-line ${op.type}`;
      if (op.type === 'gap') {
        line.innerHTML = '<span class="ln"></span><span class="sign">⋯</span><span></span>';
        line.querySelector('span:last-child').textContent = `省略 ${op.count} 行未变化内容`;
      } else {
        const sign = op.type === 'add' ? '+' : op.type === 'del' ? '-' : ' ';
        const ln = op.type === 'add' ? op.b : op.a;
        line.innerHTML = `<span class="ln">${ln ?? ''}</span><span class="sign">${sign}</span><span></span>`;
        line.querySelector('span:last-child').textContent = op.text;
      }
      diff.appendChild(line);
    }
    if (!ops.length) {
      const line = document.createElement('div');
      line.className = 'diff-line';
      line.textContent = '（没有可展示的逐行差异）';
      diff.appendChild(line);
    }
    el.detailBody.appendChild(diff);
  } else {
    const box = document.createElement('div');
    box.className = 'snapshot';
    box.textContent = detail[state.detailTab]?.text || '（快照正文为空）';
    el.detailBody.appendChild(box);
  }
}

/* ---------------- 数据 ---------------- */

async function loadState() {
  // 始终取全部分类的变更，分类筛选在前端做，计数才不会随筛选漂移。
  const data = await api('/api/state?category=all&hours=168');
  state.targets = data.targets ?? [];
  state.changes = data.changes ?? [];
  state.categories = data.categories ?? [];
  state.extractModes = data.extractModes ?? [];
  state.settings = data.settings ?? state.settings;
  state.stats = data.stats ?? {};
  el.statChanges.textContent = `${state.changes.length} 条变更`;
  el.brandSub.textContent = `${state.targets.filter((t) => t.enabled).length} 个目标在盯`;
  updateCategories();
  renderTargets();
  renderStream();
  renderDetail();
  populateFormOptions();
}

function populateFormOptions() {
  const categorySelect = $('#add-category');
  if (categorySelect && !categorySelect.options.length) {
    categorySelect.innerHTML = state.categories
      .map((c) => `<option value="${c.key}">${c.label} · ${c.hint ?? ''}</option>`)
      .join('');
  }
  const extractSelect = $('#add-extract');
  if (extractSelect && !extractSelect.options.length) {
    extractSelect.innerHTML = state.extractModes
      .map((m) => `<option value="${m.key}">${m.label}</option>`)
      .join('');
  }
}

async function openDetail(changeId) {
  state.openChangeId = changeId;
  try {
    state.detail = await api(`/api/changes/${encodeURIComponent(changeId)}`);
  } catch (error) {
    toast(`读取变更详情失败：${error.message}`, 'bad');
    return;
  }
  state.detailTab = 'diff';
  renderDetail();
  renderStream();
}

async function checkNow(targetId) {
  try {
    await api(`/api/targets/${encodeURIComponent(targetId)}/check`, { method: 'POST' });
    await loadState();
    toast('检查完成', 'good');
  } catch (error) {
    toast(`检查失败：${error.message}`, 'bad');
  }
}

async function toggleTarget(target) {
  try {
    await api(`/api/targets/${encodeURIComponent(target.id)}`, { method: 'PATCH', body: { enabled: !target.enabled } });
    await loadState();
  } catch (error) {
    toast(`操作失败：${error.message}`, 'bad');
  }
}

async function removeTarget(target) {
  if (!confirm(`删除监控目标「${target.name}」？\n已记录的变更与快照会保留在数据目录里。`)) return;
  try {
    await api(`/api/targets/${encodeURIComponent(target.id)}`, { method: 'DELETE' });
    await loadState();
    toast('已删除', 'good');
  } catch (error) {
    toast(`删除失败：${error.message}`, 'bad');
  }
}

async function advanceFixture(target) {
  try {
    const kind = String(target.url).replace('fixture://', '').split('?')[0];
    await api(`/api/fixtures/${encodeURIComponent(kind)}/advance`, { method: 'POST' });
    await checkNow(target.id);
  } catch (error) {
    toast(`制造变更失败：${error.message}`, 'bad');
  }
}

async function scanAll() {
  if (state.scanning) return;
  state.scanning = true;
  const scan = $('#btn-scan');
  scan.disabled = true;
  scan.textContent = '扫描中…';
  el.pulse.className = 'pulse busy';
  try {
    const result = await api('/api/scan', { method: 'POST' });
    await loadState();
    toast(`扫描完成：检查 ${result.checked} 个目标，${result.changed} 个有变化`, 'good');
  } catch (error) {
    toast(`扫描失败：${error.message}`, 'bad');
  } finally {
    state.scanning = false;
    scan.disabled = false;
    scan.textContent = '立即扫描';
    el.pulse.className = 'pulse live';
  }
}

async function requestSummary() {
  const btn = $('#btn-summary');
  btn.disabled = true;
  btn.textContent = '总结中…';
  try {
    const result = await api('/api/summary', { method: 'POST', body: { category: state.category, hours: 24 } });
    showSummary(result);
    toast(result.ok ? 'Agent 已给出今天的变更摘要' : `Agent 摘要不可用，已展示结构化记录（${result.error ?? 'unknown'}）`, result.ok ? 'good' : 'bad');
  } catch (error) {
    toast(`总结失败：${error.message}`, 'bad');
  } finally {
    btn.disabled = false;
    btn.textContent = '让 Agent 总结今天';
  }
}

function showSummary(result) {
  el.detailBody.innerHTML = '';
  el.detailPlaceholder.hidden = true;
  el.detailBody.hidden = false;
  const title = document.createElement('h2');
  title.textContent = '今天的变更摘要';
  const sub = document.createElement('div');
  sub.className = 'sub';
  sub.textContent = `${result.count ?? 0} 条变更 · 来源：${result.source ?? 'agent'} · ${fmtTime(result.at ?? new Date().toISOString(), true)}`;
  const actions = document.createElement('div');
  actions.className = 'detail-actions';
  const agentBtn = document.createElement('button');
  agentBtn.type = 'button';
  agentBtn.className = 'btn btn-primary';
  agentBtn.textContent = '交给 Agent 继续处理';
  agentBtn.addEventListener('click', () => void handToAgent(result.text));
  actions.appendChild(agentBtn);
  const body = document.createElement('div');
  body.className = 'snapshot';
  body.style.maxHeight = 'calc(100vh - 220px)';
  body.textContent = result.text ?? '';
  el.detailBody.append(title, sub, actions, body);
}

async function copyDiff() {
  const detail = state.detail;
  if (!detail) return;
  const text = (detail.diff ?? [])
    .map((op) => (op.type === 'gap' ? `⋯ 省略 ${op.count} 行` : `${op.type === 'add' ? '+' : op.type === 'del' ? '-' : ' '} ${op.text}`))
    .join('\n');
  try {
    await navigator.clipboard.writeText(text);
    toast('差异已复制到剪贴板', 'good');
  } catch {
    toast('复制失败，可手动选择文本', 'bad');
  }
}

async function handToAgent(text) {
  const composer = window.miniapp?.host?.composer;
  const payload = text ?? buildAgentPrompt();
  if (!composer?.append) {
    toast('当前宿主不支持把内容交给输入框', 'bad');
    return;
  }
  try {
    await composer.append(payload);
    toast('已放进输入框，确认后请自己按发送', 'good');
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : '';
    if (code === 'USER_CANCELLED') toast('已取消，没有添加任何内容');
    else if (code === 'RESULT_UNKNOWN') toast('内容可能已经加进去了，先看一下输入框');
    else toast('没能添加，检查会话后再试', 'bad');
  }
}

function buildAgentPrompt() {
  const lines = filteredChanges().slice(0, 30).map((change) => {
    return `- [${change.categoryLabel}] ${change.targetName}（${fmtTime(change.detectedAt)}）：${change.diffSummary}；${change.headline}`;
  });
  return [
    '网页变更监控台报告：以下页面发生了变化，请帮我判断哪些需要跟进。',
    ...lines,
  ].join('\n');
}

/* ---------------- 设置 ---------------- */

function openSettings() {
  $('#set-webhook').value = state.settings.webhookUrl ?? '';
  $('#set-autosummary').checked = Boolean(state.settings.autoSummarize);
  $('#set-notify').checked = state.settings.desktopNotify !== false;
  el.settingsPanel.hidden = false;
  const hint = $('#settings-hint');
  hint.textContent = window.miniapp?.capabilities?.has?.('host.composer.append')
    ? ''
    : '当前宿主未提供「交给输入框」能力，摘要仍可在页面内查看。';
}

async function saveSettings() {
  const payload = {
    webhookUrl: $('#set-webhook').value,
    autoSummarize: $('#set-autosummary').checked,
    desktopNotify: $('#set-notify').checked,
  };
  try {
    await api('/api/settings', { method: 'POST', body: payload });
    state.settings = { ...state.settings, ...payload };
    el.settingsPanel.hidden = true;
    toast('设置已保存', 'good');
  } catch (error) {
    toast(`保存失败：${error.message}`, 'bad');
  }
}

/* ---------------- 实时推送 ---------------- */

function connectEvents() {
  if (!window.EventSource) return;
  const source = new EventSource(apiUrl('/api/events'));
  source.addEventListener('hello', () => { el.pulse.className = 'pulse live'; });
  source.addEventListener('change', (event) => {
    let payload = {};
    try { payload = JSON.parse(event.data); } catch { /* ignore */ }
    const change = payload.change;
    if (!change) return;
    if (state.category === 'all' || state.category === change.category) {
      state.changes.unshift(change);
      renderStream();
    }
    updateCategories();
    el.statChanges.textContent = `${state.changes.length} 条变更`;
    toast(`新变更：${change.targetName} · ${change.diffSummary}`, 'good');
    notifyDesktop(change);
  });
  source.addEventListener('summary', () => { void loadState(); });
  source.onerror = () => { el.pulse.className = 'pulse down'; };
}

function notifyDesktop(change) {
  if (state.settings.desktopNotify === false) return;
  if (!('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;
  try {
    new Notification('网页变更监控台', {
      body: `${change.targetName}：${change.diffSummary}（${change.categoryLabel}）`,
    });
  } catch { /* ignore */ }
}

/* ---------------- 工具 ---------------- */

function toast(message, kind = 'info') {
  const node = document.createElement('div');
  node.className = `toast ${kind}`;
  node.textContent = message;
  el.toasts.appendChild(node);
  setTimeout(() => node.remove(), 5200);
}

function fmtTime(iso, withDate = false) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  if (!withDate) return time;
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${time}`;
}

function dayKey(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '未知时间';
  const pad = (n) => String(n).padStart(2, '0');
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return '今天';
  const yesterday = new Date(today.getTime() - 86400000);
  if (date.toDateString() === yesterday.toDateString()) return '昨天';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/* ---------------- 启动 ---------------- */

async function init() {
  await resolveApiRoot();
  try {
    await loadState();
    el.pulse.className = 'pulse live';
  } catch (error) {
    el.pulse.className = 'pulse down';
    el.brandSub.textContent = `无法连接监控服务：${error.message}`;
    return;
  }
  connectEvents();

  $('#btn-scan').addEventListener('click', () => void scanAll());
  $('#btn-summary').addEventListener('click', () => void requestSummary());
  $('#btn-settings').addEventListener('click', openSettings);
  $('#btn-settings-save').addEventListener('click', () => void saveSettings());
  $('#btn-settings-cancel').addEventListener('click', () => { el.settingsPanel.hidden = true; });
  $('#btn-add').addEventListener('click', () => { el.addForm.hidden = !el.addForm.hidden; });
  $('#btn-add-cancel').addEventListener('click', () => { el.addForm.hidden = true; });

  el.addForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(el.addForm).entries());
    try {
      await api('/api/targets', {
        method: 'POST',
        body: {
          name: data.name,
          category: data.category,
          url: data.url,
          intervalSec: Number(data.intervalSec) || 60,
          extract: data.extract,
        },
      });
      el.addForm.reset();
      el.addForm.hidden = true;
      await loadState();
      toast('已开始盯这个页面', 'good');
    } catch (error) {
      toast(`添加失败：${error.message}`, 'bad');
    }
  });

  if ('Notification' in window && Notification.permission === 'default') {
    const hint = document.createElement('button');
    hint.type = 'button';
    hint.className = 'btn btn-tiny';
    hint.textContent = '开启桌面通知';
    hint.addEventListener('click', async () => {
      try { await Notification.requestPermission(); } catch { /* ignore */ }
      hint.remove();
    });
    $('#set-notify').closest('.field').appendChild(hint);
  }

  // 主题跟随宿主
  const host = window.miniapp?.host;
  if (host?.ui?.subscribe) {
    const preferences = host.ui.subscribe(
      ({ theme }) => { document.documentElement.dataset.theme = theme === 'light' ? 'light' : 'dark'; },
      { onError: () => {} },
    );
    addEventListener('pagehide', () => preferences?.dispose(), { once: true });
  }
}

void init();
