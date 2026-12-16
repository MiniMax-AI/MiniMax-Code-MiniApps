// 面板主控：视图栈（返回上一级）、数据拉取、事件、轮询。
import * as V from './views.js';
import { planPush, planTab } from './stack.js';
import { quoteTask, quoteSpace, quoteOrigin, markdownLink, formatLink } from './links.js';
import { askBunny, composerAppend, describeHostError, isNoDestination, showCard, hideCard } from './ask.js';

const TABS = [
  { id: 'home', label: '概览', icon: 'M4 11.5 12 4l8 7.5M6.5 10v9.5h11V10' },
  { id: 'conversations', label: '对话', icon: 'M4 5.5h16v11H9l-5 4v-15z' },
  { id: 'tasks', label: '交办', icon: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01' },
  { id: 'spaces', label: '事项', icon: 'M4 7.5 12 4l8 3.5-8 3.5-8-3.5ZM4 12.5 12 16l8-3.5M4 17l8 3.5 8-3.5' },
  { id: 'calendar', label: '日历', icon: 'M4.5 6.5h15v13h-15zM4.5 10.5h15M8.5 4v4M15.5 4v4' },
];

const TAB_OF = {
  home: 'home', needs: 'home',
  conversations: 'conversations',
  tasks: 'tasks', task: 'tasks', steps: 'tasks', turn: 'tasks', message: 'tasks',
  spaces: 'spaces', space: 'spaces',
  calendar: 'calendar', day: 'calendar',
  search: 'home', onboard: 'home', settings: null,
};

const DEFAULT_TITLE = {
  home: 'Bunny 空间站', needs: '需要你', conversations: '对话', tasks: '交办', task: '任务', steps: '步骤', turn: '轮次',
  message: '记录', spaces: '事项', space: '事项', calendar: '日历', day: '某一天', search: '搜索结果', onboard: '入驻引导', settings: '设置',
  file: '产物',
};

const main = document.getElementById('main');
const titleEl = document.getElementById('title');
const crumbEl = document.getElementById('crumb');
const tabsEl = document.getElementById('tabs');
const backBtn = document.getElementById('btn-back');
const bannerEl = document.getElementById('banner');
const liveEl = document.getElementById('live');
const toastEl = document.getElementById('toast');
const menuEl = document.getElementById('menu');
const topEl = document.querySelector('.top');

const state = { stack: [], prefs: {}, pulse: null, needs: 0, menu: null };

/* ── 取数 ───────────────────────────────────────── */
async function api(route, options) {
  const res = await fetch(route, options);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON */ }
  if (!res.ok) {
    const error = new Error((json && json.error && json.error.message) || `请求失败（${res.status}）`);
    error.code = json && json.error ? json.error.code : null;
    error.sources = json ? json.sources : null;
    throw error;
  }
  return json;
}

const post = (route, body) => api(route, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-station-request': '1' },
  body: JSON.stringify(body),
});

const fileQuery = (p) => `scope=${encodeURIComponent(p.scope || '')}&id=${encodeURIComponent(p.id || '')}&path=${encodeURIComponent(p.path || '')}`;

const LOADERS = {
  home: () => api('/api/home'),
  needs: () => api('/api/needs?limit=60'),
  conversations: () => api('/api/conversations?limit=60'),
  tasks: (p) => api(`/api/tasks?state=${encodeURIComponent(p.state || 'active')}&limit=80`),
  task: (p) => api(`/api/tasks/${encodeURIComponent(p.id)}`),
  steps: (p) => api(`/api/tasks/${encodeURIComponent(p.task)}/steps?from=${p.from || ''}&to=${p.to || ''}&limit=${p.limit || 60}&offset=0`),
  turn: (p) => api(`/api/tasks/${encodeURIComponent(p.task)}/turns/${encodeURIComponent(p.turn)}?limit=${p.limit || 120}&offset=0`),
  message: (p) => api(`/api/tasks/${encodeURIComponent(p.task)}/messages/${encodeURIComponent(p.row)}`),
  spaces: () => api('/api/spaces'),
  space: (p) => api(`/api/spaces/${encodeURIComponent(p.id)}`),
  calendar: (p) => api(`/api/calendar?year=${p.year}&month=${p.month}`),
  day: (p) => api(`/api/calendar/day?day=${encodeURIComponent(p.day)}`),
  file: (p) => api(`/api/file?${fileQuery(p)}`),
  search: async (p) => (p.query ? post('/api/search', { query: p.query }) : null),
  onboard: () => api('/api/station'),
  settings: async () => ({ ...(await api('/api/runtime')), station: await api('/api/station').catch(() => null) }),
};

function todayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function makeEntry(type, params = {}) {
  if (type === 'calendar' && !params.year) {
    const now = new Date();
    params = { year: now.getFullYear(), month: now.getMonth() + 1, day: todayKey(), today: todayKey(), ...params };
  }
  return { type, params, title: params.title || DEFAULT_TITLE[type] || '', el: null, data: null, scroll: 0 };
}

function top() {
  return state.stack[state.stack.length - 1];
}

/* ── 渲染 ───────────────────────────────────────── */
function renderByType(entry, data) {
  switch (entry.type) {
    case 'home': return V.homeView(data);
    case 'needs': return V.needsView(data);
    case 'conversations': return V.conversationsView(data);
    case 'tasks': return V.tasksView(entry, data);
    case 'task': return V.taskView(entry, data);
    case 'steps':
    case 'turn': return V.stepsView(entry, data);
    case 'message': return V.messageView(entry, data);
    case 'spaces': return V.spacesView(data);
    case 'space': return V.spaceView(entry, data);
    case 'calendar': return V.calendarView(entry, data, entry.dayData);
    case 'day': return V.dayPanel(data);
    case 'file': return V.fileView(entry, data);
    case 'search': return V.searchView(entry, data);
    case 'onboard': return V.onboardView(entry, data);
    case 'settings': return V.settingsView(entry, data, state.prefs);
    default: return '<div class="empty">未知视图</div>';
  }
}

/** 产物预览的字节是懒取的：文本直接给 srcdoc，图片和 PDF 走 blob。 */
async function hydrateFile(entry) {
  const root = entry.el;
  const data = entry.data;
  if (!root || !data) return;
  for (const frame of root.querySelectorAll('[data-file-srcdoc]')) frame.srcdoc = data.text || '';
  if (!root.querySelector('[data-file-raw]')) return;
  try {
    const res = await fetch(`/api/file/raw?${fileQuery(entry.params)}`);
    if (!res.ok) throw new Error('预览没取到');
    const url = URL.createObjectURL(await res.blob());
    if (entry.blob) URL.revokeObjectURL(entry.blob);
    entry.blob = url;
    if (top() !== entry) return;
    for (const node of root.querySelectorAll('[data-file-raw]')) node.src = url;
  } catch (error) {
    if (top() !== entry) return;
    const holder = root.querySelector('[data-file-raw]');
    if (holder) holder.replaceWith(Object.assign(document.createElement('div'), { className: 'empty', textContent: `预览没取到：${error.message}` }));
  }
}

async function load(entry, { silent = false } = {}) {
  if (!silent) {
    if (entry.type === 'search') { entry.params.busy = true; entry.el.innerHTML = V.searchView(entry, null); }
    else entry.el.innerHTML = V.skeletonView();
  }
  try {
    const data = await LOADERS[entry.type](entry.params);
    entry.data = data;
    if (entry.type === 'calendar' && entry.params.day && !entry.dayData) {
      entry.dayData = await api(`/api/calendar/day?day=${encodeURIComponent(entry.params.day)}`);
    }
    if (top() === entry) {
      const keep = main.scrollTop;
      entry.params.busy = false;
      entry.el.innerHTML = renderByType(entry, data);
      if (silent) main.scrollTop = keep;
      if (entry.type === 'file') hydrateFile(entry);
      if (entry.type === 'tasks') syncFilters();
    }
    hideBanner();
  } catch (error) {
    if (top() === entry) entry.el.innerHTML = V.errorView(error);
    if (error && error.code === 'SOURCE_UNAVAILABLE') showBanner(`Bunny 数据源暂时读不到：${error.message}`);
  }
  updateChrome();
}

function mount(entry, animate) {
  const prev = state.stack[state.stack.length - 2];
  if (prev && prev.el) {
    prev.scroll = main.scrollTop;
    prev.el.hidden = true;
  }
  entry.el = document.createElement('section');
  entry.el.className = animate ? 'view enter' : 'view';
  main.appendChild(entry.el);
  main.scrollTop = 0;
  updateChrome();
  return load(entry);
}

function dropEntry(entry) {
  if (entry.blob) {
    URL.revokeObjectURL(entry.blob);
    entry.blob = null;
  }
  if (entry.el) entry.el.remove();
}

/** 同一层不叠第二遍：已经在顶层就回顶，在下面就跳回去，都不在才压新的一层。 */
function push(type, params) {
  closeMenu();
  const entry = makeEntry(type, params);
  const plan = planPush(state.stack, entry.type, entry.params);
  if (plan.action === 'noop') {
    main.scrollTo({ top: 0, behavior: 'smooth' });
    return Promise.resolve();
  }
  if (plan.action === 'jump') {
    jumpTo(plan.index);
    return Promise.resolve();
  }
  state.stack.push(entry);
  return mount(entry, true);
}

function back() {
  if (state.stack.length <= 1) return;
  closeMenu();
  const leaving = state.stack.pop();
  if (leaving.el) {
    leaving.el.classList.remove('enter');
    leaving.el.classList.add('leave');
    setTimeout(() => dropEntry(leaving), 210);
  } else {
    dropEntry(leaving);
  }
  const now = top();
  if (now.el) now.el.hidden = false;
  main.scrollTop = now.scroll || 0;
  updateChrome();
}

function jumpTo(index) {
  closeMenu();
  while (state.stack.length > index + 1) dropEntry(state.stack.pop());
  const now = top();
  if (now.el) now.el.hidden = false;
  main.scrollTop = now.scroll || 0;
  updateChrome();
}

function goTab(id) {
  closeMenu();
  if (planTab(state.stack, id, TAB_OF).action === 'noop') {
    main.scrollTo({ top: 0, behavior: 'smooth' });
    return Promise.resolve();
  }
  const root = id === 'tasks' ? makeEntry('tasks', { state: 'active', title: '交办' })
    : id === 'calendar' ? makeEntry('calendar')
      : makeEntry(id);
  while (state.stack.length) dropEntry(state.stack.pop());
  state.stack = [root];
  return mount(root, false);
}

function updateChrome() {
  const entry = top();
  if (!entry) return;
  titleEl.textContent = entry.title || DEFAULT_TITLE[entry.type] || 'Bunny 空间站';
  backBtn.hidden = state.stack.length <= 1;
  const trail = state.stack.map((item, index) => {
    const label = V.clip(item.title || DEFAULT_TITLE[item.type] || '', 18);
    return index === state.stack.length - 1
      ? `<span class="here">${V.esc(label)}</span>`
      : `<button type="button" data-act="crumb" data-index="${index}">${V.esc(label)}</button>`;
  });
  crumbEl.innerHTML = trail.join('<span class="sep">›</span>');
  const tabId = entry.type === 'file' ? (entry.params.tab || null) : TAB_OF[entry.type];
  for (const button of tabsEl.querySelectorAll('.tab')) {
    button.classList.toggle('on', button.dataset.tab === tabId);
  }
  const badge = tabsEl.querySelector('.tab[data-tab="home"] .cnt');
  if (badge) {
    badge.textContent = state.needs > 99 ? '99+' : String(state.needs);
    badge.hidden = !state.needs;
  }
}

function buildTabs() {
  tabsEl.innerHTML = TABS.map((tab) => `<button type="button" class="tab" data-act="tab" data-tab="${tab.id}">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="${tab.icon}" /></svg>
    <span>${tab.label}</span>
    ${tab.id === 'home' ? '<i class="cnt" hidden></i>' : ''}
  </button>`).join('');
}

function showBanner(text) {
  bannerEl.textContent = text;
  bannerEl.hidden = false;
}

function hideBanner() {
  bannerEl.hidden = true;
}

let toastTimer = 0;
function toast(text) {
  toastEl.textContent = text;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.hidden = true; }, 2800);
}

function setLive(kind, text) {
  liveEl.className = `live ${kind}`;
  liveEl.querySelector('em').textContent = text;
}

/* ── 交互 ───────────────────────────────────────── */
function paramsOf(dataset) {
  const params = {};
  for (const key of ['id', 'title', 'state', 'task', 'turn', 'row', 'from', 'to', 'day', 'sub', 'scope', 'path', 'name', 'tab']) {
    if (dataset[key] !== undefined && dataset[key] !== '') params[key] = dataset[key];
  }
  return params;
}

async function openSession(sessionId, hint) {
  if (!sessionId) { toast('这条记录没有关联会话'); return; }
  const host = window.miniapp && window.miniapp.host;
  const open = host && host.navigation && typeof host.navigation.open === 'function'
    ? host.navigation.open.bind(host.navigation)
    : null;
  if (!open) { toast('当前环境不支持跳到 Bunny 会话'); return; }
  try {
    const result = await open({ id: 'session', sessionId, source: 'local' });
    if (result && result.status === 'cancelled') { toast('这次没有跳过去（被取消或被新的跳转顶掉）'); return false; }
    if (hint) toast(hint);
    return true;
  } catch (error) {
    toast(`跳不过去：${error && error.message ? error.message : '宿主拒绝了这次跳转'}`);
    return false;
  }
}

async function copyText(text) {
  if (!text) return;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      toast('已复制');
      return;
    }
  } catch { /* 退回选中复制 */ }
  const area = document.createElement('textarea');
  area.value = text;
  area.readOnly = true;
  area.style.cssText = 'position:fixed;left:-999px;top:0;opacity:0';
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  area.remove();
  toast(ok ? '已复制' : '复制不了，请手动选中');
}

function applyTheme(theme) {
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
}

async function savePrefs(patch) {
  state.prefs = { ...state.prefs, ...patch };
  try {
    state.prefs = await post('/api/prefs', patch);
  } catch {
    toast('偏好没存上，只在这次有效');
  }
  if (patch.theme) applyTheme(state.prefs.theme);
  if (top().type === 'settings') load(top(), { silent: true });
}

/**
 * 「交给 Bunny」的公共参数。
 * remembered：上次跑通的那个模型 —— 直接从那开始，别每次都先撞一遍套餐限流。
 * remember：这一轮跑通了就把它记下来。
 */
function askOptions() {
  const saved = state.prefs.bunny_model;
  return {
    toast,
    copy: copyText,
    remembered: saved && typeof saved === 'object' && saved.providerId && saved.modelId ? saved : null,
    remember: (model) => { savePrefs({ bunny_model: model }); },
  };
}

/* ── 引用 / 定位 / 引导 ─────────────────────────── */
/**
 * 把话放进对话输入框。
 * 这个窗口没绑定对话时（宿主回 target_unavailable），引用没法自动落地，
 * 就复制到剪贴板，让人贴到任意对话里 —— 面板不假装放进去了。
 */
async function quoteToComposer(d) {
  const text = quoteText(d);
  const append = composerAppend();
  if (!append) { await copyText(text); toast('这个窗口不能放进对话框，引用已经复制，贴到对话里即可'); return; }
  try {
    await append(text);
    toast('引用已经放进输入框，确认后发送');
  } catch (error) {
    const code = error && error.code ? error.code : '';
    if (code === 'USER_CANCELLED') { toast('你取消了这次引用'); return; }
    if (isNoDestination(error)) { await copyText(text); toast('这个窗口没有绑定对话，引用已经复制，贴到对话里即可'); return; }
    toast('没放进去：' + describeHostError(error));
  }
}

/**
 * 引用文案：任务与事项都走 Bunny 原生链接，发出去就是 Bunny 自己认的卡片，
 * 点一下能跳到那个任务、或跳到「我的事项」里的那个事项。
 */
function quoteText(d) {
  if (d.kind === 'space') {
    return quoteSpace({ name: d.title, id: d.id, goal: d.goal });
  }
  if (d.kind === 'origin') {
    return quoteOrigin({
      content: d.content,
      turnId: d.turn,
      msgId: d.msg,
      atText: d.at,
      taskTitle: d.taskTitle,
      taskSessionId: d.session,
      spaceName: d.space,
      spaceId: d.spaceId,
    });
  }
  return quoteTask({
    title: d.title,
    sessionId: d.session,
    spaceName: d.space,
    spaceId: d.spaceId,
    goal: d.goal,
  });
}

/** 复制原生链接：贴到任何对话里都能变成可点的卡片。 */
async function copyNativeLink(d) {
  const href = d.kind === 'space' ? formatLink('space', d.id) : formatLink('task', d.session);
  if (!href) { toast('这条没有可复制的原生链接'); return; }
  await copyText(markdownLink(d.title, d.kind === 'space' ? 'space' : 'task', d.kind === 'space' ? d.id : d.session));
}

/** 工作空间：只看现状，怎么建、怎么归纳一律交给 Bunny 在对话里做。 */
async function workspaceCheck(target) {
  const box = document.getElementById('workspace-status');
  if (!box) return;
  const wanted = String(target || '').trim();
  if (!wanted) { box.innerHTML = ''; return; }
  box.innerHTML = '<div class="note">正在看这个目录…</div>';
  try {
    const check = await api('/api/workspace/check?path=' + encodeURIComponent(wanted));
    box.innerHTML = V.workspaceStatus(check);
  } catch (error) {
    box.innerHTML = V.workspaceStatus({ verdict: 'unreadable', path: wanted, reason: error && error.message ? error.message : '没查成' });
  }
}

async function workspacePick() {
  const input = document.getElementById('workspace-path');
  try {
    const res = await post('/api/workspace/pick', {});
    if (!res || res.cancelled) { toast('你没选目录'); return; }
    if (input) input.value = res.path;
    await workspaceCheck(res.path);
  } catch (error) {
    toast('弹不出目录选择框：' + (error && error.message ? error.message : '未知原因'));
  }
}

function workspaceAskText(kind, target) {
  if (kind === 'create') return `请在 ${target} 建立 Bunny 空间站的工作空间结构并完成入驻（记录区放在这个目录下的 .空间站）。动手前先告诉我你要建哪些目录。`;
  if (kind === 'organize') return `${target} 里已经有我的东西，但还不是空间站结构。请先盘点这个目录，给我一份归纳方案（哪些原样保留、哪些归到空间站的哪个分区），我确认后再动手；不要移动或删除我的原始文件。`;
  if (kind === 'keep') return `${target} 是我重要的目录，我不想改动它。请在它旁边另建一个新的工作空间目录（名字你建议），建好空间站结构并完成入驻，之后空间站只往新目录里写。`;
  if (kind === 'switch') return `请把 Bunny 空间站的工作空间换到 ${target}（那里已经有记录区），并确认绑定成功。`;
  return '';
}

/**
 * 入驻：先走确定性那条路。
 *
 * 面板的 Node 运行时能直接调插件自带 MCP 的 station_setup —— 那本来就是记账通道
 * 实现入驻的那段代码。它不经过模型，所以不排队、不吃额度、不会被限流。
 * 宿主第一次会弹一次自己的确认框（「Always allow」只发给本面板）。
 *
 * 只有这条走不通（宿主不给工具、调用被拒、工具报错）才退回「交给 Bunny」那三条路。
 */
async function stationSetup(target) {
  const workspace = String(target || '').trim();
  if (!workspace) { toast('先填工作空间目录'); return false; }
  showCard({
    title: '正在入驻',
    body: `<p class="ask-note">正在请宿主的记账通道直接入驻 ${V.esc(workspace)}…</p><p class="ask-note">如果宿主弹出确认框，允许这一次就行。</p>`,
    actions: [],
  });
  try {
    const res = await post('/api/station/setup', { workspace });
    if (res && res.ok) {
      hideCard();
      toast(`入驻完成：${workspace}`);
      const entry = top();
      if (entry && (entry.type === 'onboard' || entry.type === 'settings')) load(entry);
      return true;
    }
    const reason = res && res.station && res.station.onboarding && res.station.onboarding.reason
      ? res.station.onboarding.reason
      : '通道说做完了，但绑定没读回来';
    hideCard();
    toast('入驻没成：' + reason);
    return false;
  } catch (error) {
    const code = error && error.code ? String(error.code) : '';
    hideCard();
    if (code === 'USER_CANCELLED') { toast('你取消了这次入驻'); return false; }
    // 宿主没给工具 / 调用被拒：不是用户操作错，退回交给 Bunny。
    const fallback = ['HOST_TOOL_UNAVAILABLE', 'STATION_TOOL_MISSING', 'PERMISSION_DENIED', 'TOOL_APPROVAL_REQUIRED', 'NOT_PERMITTED'];
    if (!fallback.includes(code)) toast('直接入驻没成：' + (error && error.message ? error.message : '未知原因'));
    return { fallback: true, error };
  }
}

async function workspaceAsk(kind, target) {
  // 「建结构」和「换绑定」是同一件事的两种起点，都可以直接入驻。
  if (kind === 'create' || kind === 'switch') {
    const direct = await stationSetup(target);
    if (direct === true) return;
  }
  const text = workspaceAskText(kind, target);
  if (!text) return;
  await askBunny(text, {
    ...askOptions(),
    onDone: () => { const entry = top(); if (entry && entry.type === 'settings') load(entry, { silent: true }); },
  });
}

async function onboardAsk() {
  const input = document.getElementById('onboard-workspace');
  const dir = input ? input.value.trim() : '';
  if (!dir) { toast('先填工作空间目录'); return; }
  const direct = await stationSetup(dir);
  if (direct === true) return;
  await askBunny(`入驻 Bunny 空间站，工作空间目录是 ${dir}`, {
    ...askOptions(),
    title: 'Bunny 正在入驻',
    onDone: () => { const entry = top(); if (entry && entry.type === 'onboard') load(entry); },
  });
}

function flashOrigin() {
  const card = document.getElementById('origin-card');
  if (!card) return;
  card.scrollIntoView({ block: 'center', behavior: 'smooth' });
  if (typeof card.animate === 'function') {
    card.animate([
      { boxShadow: '0 0 0 0 rgba(91,140,255,0)' },
      { boxShadow: '0 0 0 6px rgba(91,140,255,.38)' },
      { boxShadow: '0 0 0 0 rgba(91,140,255,0)' },
    ], { duration: 1400, easing: 'ease-out' });
  }
}

/* ── 筛选区：窄屏横向滚动 ───────────────────────── */
function updateFilterEdges(wrap) {
  const box = wrap.querySelector('.filters');
  if (!box) return;
  const max = box.scrollWidth - box.clientWidth;
  const left = box.scrollLeft;
  const edges = [];
  if (left > 4) edges.push('left');
  if (max - left > 4) edges.push('right');
  wrap.dataset.edge = edges.length ? edges.join(' ') : 'none';
  const prev = wrap.querySelector('.filters-nav.prev');
  const next = wrap.querySelector('.filters-nav.next');
  if (prev) prev.hidden = !(left > 4);
  if (next) next.hidden = !(max - left > 4);
}

function syncFilters() {
  const wrap = main.querySelector('.filters-wrap');
  if (!wrap) return;
  const box = wrap.querySelector('.filters');
  if (!box) return;
  if (!box.dataset.bound) {
    box.dataset.bound = '1';
    box.addEventListener('scroll', () => updateFilterEdges(wrap), { passive: true });
  }
  updateFilterEdges(wrap);
}

function scrollFilters(dir) {
  const box = main.querySelector('.filters');
  if (!box) return;
  box.scrollBy({ left: dir * Math.max(120, Math.round(box.clientWidth * 0.6)), behavior: 'smooth' });
}

function focusFilter() {
  const box = main.querySelector('.filters');
  const on = box ? box.querySelector('.filter.on') : null;
  if (on && typeof on.scrollIntoView === 'function') on.scrollIntoView({ block: 'nearest', inline: 'center' });
}

main.addEventListener('wheel', (event) => {
  const box = event.target && event.target.closest ? event.target.closest('.filters') : null;
  if (!box) return;
  if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
  if (box.scrollWidth - box.clientWidth <= 0) return;
  box.scrollLeft += event.deltaY;
  event.preventDefault();
}, { passive: false });

/* ── 产物菜单：给的是「拿这个文件怎么办」，不是跳到任务子会话 ── */
function closeMenu() {
  if (!state.menu) return;
  state.menu = null;
  menuEl.hidden = true;
  menuEl.innerHTML = '';
}

function placeMenu(anchor) {
  const rect = anchor.getBoundingClientRect();
  const box = menuEl.getBoundingClientRect();
  const gap = 6;
  let top = rect.bottom + gap;
  if (top + box.height > window.innerHeight - 8) top = rect.top - gap - box.height;
  top = Math.min(Math.max(8, top), Math.max(8, window.innerHeight - box.height - 8));
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - box.width - 8));
  menuEl.style.top = `${Math.round(top)}px`;
  menuEl.style.left = `${Math.round(left)}px`;
}

async function openFileMenu(anchor) {
  if (state.menu && state.menu.anchor === anchor) { closeMenu(); return; }
  const d = anchor.dataset;
  const token = Date.now() + Math.random();
  state.menu = { anchor, token };
  const attrs = `data-scope="${V.esc(d.scope)}" data-id="${V.esc(d.id)}" data-path="${V.esc(d.path)}"`;
  menuEl.innerHTML = `
    <div class="menu-head">
      <div class="menu-title">${V.esc(d.name || '产物')}</div>
      <div class="menu-sub" data-menu-sub>正在看这个文件…</div>
    </div>
    <button type="button" class="menu-item" data-act="file-preview" ${attrs} data-name="${V.esc(d.name || '')}" data-tab="${V.esc(d.tab || '')}">在面板里预览</button>
    <button type="button" class="menu-item" data-act="file-panel" ${attrs}>在右侧面板打开</button>
    <div class="menu-sep"></div>
    <button type="button" class="menu-item" data-act="file-reveal" ${attrs}>在文件夹中显示</button>
    <button type="button" class="menu-item" data-act="file-open" ${attrs}>用系统默认程序打开</button>
    <div class="menu-sep"></div>
    <button type="button" class="menu-item" data-act="copy" data-copy="${V.esc(d.path)}">复制完整路径</button>
    ${d.task ? `<button type="button" class="menu-item" data-act="go" data-type="task" data-id="${V.esc(d.task)}" data-title="${V.esc(d.taskTitle || '任务')}">看是哪个任务</button>` : ''}`;
  menuEl.hidden = false;
  placeMenu(anchor);
  try {
    const info = await api(`/api/file?${fileQuery({ scope: d.scope, id: d.id, path: d.path })}`);
    if (!state.menu || state.menu.token !== token) return;
    const sub = menuEl.querySelector('[data-menu-sub]');
    if (sub) sub.textContent = info.exists ? `${V.FILE_KIND_LABEL[info.kind] || '文件'} · ${V.sizeOf(info.size)}` : (info.reason || '文件已经不在原位置');
    const preview = menuEl.querySelector('[data-act="file-preview"]');
    if (preview && !info.previewable) {
      preview.disabled = true;
      preview.textContent = info.exists ? '面板不预览这种格式' : (info.reason || '文件已经不在原位置');
    }
    if (!info.exists) {
      for (const name of ['file-open', 'file-reveal', 'file-panel']) {
        const button = menuEl.querySelector(`[data-act="${name}"]`);
        if (button) button.disabled = true;
      }
    }
    placeMenu(anchor);
  } catch (error) {
    if (!state.menu || state.menu.token !== token) return;
    const sub = menuEl.querySelector('[data-menu-sub]');
    if (sub) sub.textContent = error.message;
  }
}

async function fileAction(route, dataset, okText) {
  closeMenu();
  try {
    await post(route, { scope: dataset.scope, id: dataset.id, path: dataset.path });
    toast(okText);
  } catch (error) {
    toast(error.message);
  }
}

document.addEventListener('pointerdown', (event) => {
  if (!state.menu) return;
  if (menuEl.contains(event.target)) return;
  if (state.menu.anchor && state.menu.anchor.contains(event.target)) return;
  closeMenu();
});

window.addEventListener('resize', closeMenu);

document.addEventListener('click', (event) => {
  const el = event.target.closest('[data-act]');
  if (!el) return;
  if (state.menu && menuEl.contains(el)) closeMenu();
  const act = el.dataset.act;
  const entry = top();
  if (act === 'back') { back(); return; }
  if (act === 'crumb') { jumpTo(Number(el.dataset.index)); return; }
  if (act === 'tab') { goTab(el.dataset.tab); return; }
  if (act === 'refresh') { load(entry); return; }
  if (act === 'go') { push(el.dataset.type, paramsOf(el.dataset)); return; }
  if (act === 'open-session') { openSession(el.dataset.session); return; }
  if (act === 'locate') {
    openSession(el.dataset.session, '已打开 Bunny 主对话；这条任务的原回复在下面的卡片里').then((ok) => { if (ok) flashOrigin(); });
    return;
  }
  if (act === 'quote') { quoteToComposer(el.dataset); return; }
  if (act === 'quote-origin') { quoteToComposer({ ...el.dataset, kind: 'origin' }); return; }
  if (act === 'copy-link') { copyNativeLink(el.dataset); return; }
  if (act === 'filters-scroll') { scrollFilters(Number(el.dataset.dir)); return; }
  if (act === 'onboard-ask') { onboardAsk(); return; }
  if (act === 'onboard-refresh') { load(entry); return; }
  if (act === 'workspace-pick') { workspacePick(); return; }
  if (act === 'workspace-check') { const input = document.getElementById('workspace-path'); workspaceCheck(input ? input.value : ''); return; }
  if (act === 'workspace-ask') { workspaceAsk(el.dataset.kind, el.dataset.path); return; }
  if (act === 'copy') { closeMenu(); copyText(el.dataset.copy); return; }
  if (act === 'file-menu') { openFileMenu(el); return; }
  if (act === 'file-preview') {
    push('file', {
      scope: el.dataset.scope, id: el.dataset.id, path: el.dataset.path,
      name: el.dataset.name, tab: el.dataset.tab, title: el.dataset.name || '产物',
    });
    return;
  }
  if (act === 'file-open') { fileAction('/api/file/open', el.dataset, '已经交给系统默认程序打开'); return; }
  if (act === 'file-reveal') { fileAction('/api/file/reveal', el.dataset, '已经在文件夹里选中它'); return; }
  if (act === 'file-panel') { fileAction('/api/file/panel', el.dataset, '已请 Bunny 在右侧面板打开'); return; }
  if (act === 'filter' && entry.type === 'tasks') {
    entry.params.state = el.dataset.state;
    entry.title = el.textContent.replace(/\d+$/, '').trim() || entry.title;
    load(entry).then(() => focusFilter());
    return;
  }
  if (act === 'more-steps' && (entry.type === 'steps' || entry.type === 'turn')) {
    entry.params.limit = (Number(entry.params.limit) || 60) + 60;
    load(entry, { silent: true });
    return;
  }
  if (act === 'cal-day' && entry.type === 'calendar') {
    entry.params.day = el.dataset.day;
    api(`/api/calendar/day?day=${encodeURIComponent(el.dataset.day)}`)
      .then((data) => { entry.dayData = data; entry.el.innerHTML = renderByType(entry, entry.data); })
      .catch((error) => toast(error.message));
    return;
  }
  if ((act === 'cal-prev' || act === 'cal-next' || act === 'cal-today') && entry.type === 'calendar') {
    let { year, month } = entry.params;
    if (act === 'cal-today') {
      const now = new Date();
      year = now.getFullYear();
      month = now.getMonth() + 1;
      entry.params.day = todayKey();
    } else {
      month += act === 'cal-prev' ? -1 : 1;
      if (month < 1) { month = 12; year -= 1; }
      if (month > 12) { month = 1; year += 1; }
    }
    entry.params.year = year;
    entry.params.month = month;
    entry.dayData = null;
    load(entry);
    return;
  }
  if (act === 'theme') { savePrefs({ theme: el.dataset.value }); return; }
  if (act === 'default-tab') { savePrefs({ default_tab: el.dataset.value }); return; }
});

document.addEventListener('submit', (event) => {
  const form = event.target.closest('[data-act="search-form"]');
  if (!form) return;
  event.preventDefault();
  const input = form.querySelector('#q');
  const query = input ? input.value.trim() : '';
  if (!query) { toast('先写一句你记得的事'); return; }
  const entry = top();
  if (entry.type === 'search') { entry.params.query = query; load(entry); return; }
  push('search', { query, title: '搜索结果' });
});

document.addEventListener('keydown', (event) => {
  const tag = event.target && event.target.tagName ? event.target.tagName.toLowerCase() : '';
  if (tag === 'input' || tag === 'textarea') {
    if (event.key === 'Escape') event.target.blur();
    return;
  }
  if (event.key === 'Escape') {
    if (state.menu) { closeMenu(); return; }
    back();
    return;
  }
  if (event.key === 'h' || event.key === 'H') { goTab('home'); return; }
  if (event.key === '/') {
    event.preventDefault();
    const here = top();
    const box = here && here.el ? here.el.querySelector('#q') : null;
    if (box) { box.focus(); return; }
    goTab('home').then(() => { const input = main.querySelector('#q'); if (input) input.focus(); });
    return;
  }
  const index = Number(event.key) - 1;
  if (index >= 0 && index < TABS.length) goTab(TABS[index].id);
});

main.addEventListener('scroll', () => {
  topEl.classList.toggle('scrolled', main.scrollTop > 4);
  if (state.menu) closeMenu();
}, { passive: true });

/* ── 轮询：有新动作才刷新 ───────────────────────── */
const SOFT = new Set(['home', 'needs', 'tasks', 'spaces', 'calendar']);
async function poll() {
  try {
    const pulse = await api('/api/pulse');
    const changed = state.pulse && pulse.version !== state.pulse.version;
    state.pulse = pulse;
    state.needs = Number(pulse.needs) || 0;
    setLive('ok', `${state.needs} 条待答`);
    if (changed) {
      liveEl.classList.add('pulse');
      setTimeout(() => liveEl.classList.remove('pulse'), 900);
      const entry = top();
      if (entry && SOFT.has(entry.type) && !entry.params.busy) load(entry, { silent: true });
    }
    updateChrome();
  } catch {
    setLive('bad', '读不到');
  }
}

/* ── 启动 ───────────────────────────────────────── */
async function boot() {
  buildTabs();
  try {
    state.prefs = (await api('/api/prefs')) || {};
  } catch {
    state.prefs = {};
  }
  applyTheme(state.prefs.theme);
  const startTab = ['home', 'tasks', 'calendar'].includes(state.prefs.default_tab) ? state.prefs.default_tab : 'home';
  await goTab(startTab);
  // 入驻引导只在「还没入驻」时自动出现；入驻过就只在设置里能手动打开，不会每次打开都弹。
  try {
    const station = await api('/api/station');
    if (station && station.onboarding && station.onboarding.needed) await push('onboard', { title: '入驻引导' });
  } catch { /* 老宿主没有这个接口就不弹 */ }
  poll();
  setInterval(poll, 5000);
}

boot();
