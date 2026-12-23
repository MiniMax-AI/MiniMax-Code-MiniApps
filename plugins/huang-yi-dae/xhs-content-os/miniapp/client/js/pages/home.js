import { $, createEl, errorText, icon, kindLabels, makeButton, sidebarViews, stageLabels, state, statusLabels } from '../core/state.js';
import { fetchWithRecovery } from '../core/api.js';
import { motionEnter, setAnimatedCount, setAnimatedText } from '../core/motion.js';
import { showToast } from '../core/ui.js';
import { renderComposition } from './composition.js';
import { renderCopilotContext, renderMessages, renderSources } from '../copilot/ui.js';

export function matches(item) {
  if (state.kind !== 'all' && item.kind !== state.kind) return false;
  const refs = Array.isArray(item.source_refs) ? item.source_refs.map((source) => typeof source === 'string' ? source : JSON.stringify(source)).join(' ') : '';
  const haystack = [item.title, item.summary, item.next_action, refs].join(' ').toLowerCase();
  return !state.query || haystack.includes(state.query);
}

const searchKindLabels = { item: '条目', workspace: '工作区', material: '素材' };
let itemsLoadToken = 0;

export function searchResultRow(result) {
  const row = makeButton('', 'search-result', { searchUrl: result.url });
  row.append(
    createEl('span', 'search-result-kind', searchKindLabels[result.kind] || result.kind),
    createEl('strong', 'search-result-title', result.title),
    createEl('span', 'search-result-path', result.path),
    createEl('p', 'search-result-snippet', result.snippet),
  );
  return row;
}

function renderSearchStatus() {
  const node = $('search-status');
  const searchMode = Boolean(state.query);
  if (!searchMode || state.searchStatus === 'success' || state.searchStatus === 'idle') {
    node.hidden = true;
    node.replaceChildren();
    return;
  }
  node.hidden = false;
  node.replaceChildren();
  if (state.searchStatus === 'error') {
    node.classList.add('error');
    node.appendChild(createEl('span', '', errorText(state.searchError)));
    const retry = makeButton('重试', 'button quiet', {}, () => state.searchRetry?.());
    node.appendChild(retry);
    return;
  }
  node.classList.remove('error');
  node.appendChild(createEl('span', '', state.searchStatus === 'waiting' ? '准备搜索…' : '正在更新索引并搜索…'));
}

export function matchesIdeaTab(item) {
  const origin = item.origin === 'discovery' ? 'discovery' : 'personal';
  return state.ideaTab === origin;
}

export function matchesSidebarView(item) {
  if (state.sidebarView === 'materials') return false;
  if (state.sidebarView === 'inspiration') return (item.status === 'inbox' || item.status === 'someday') && matchesIdeaTab(item);
  if (state.sidebarView === 'active') return item.status === 'active';
  if (state.sidebarView === 'featured') return item.featured === true;
  if (state.sidebarView === 'done') return item.status === 'done';
  if (state.sidebarView === 'archived') return item.status === 'archived';
  return false;
}

function showsFocusStage() {
  return !['featured', 'done', 'archived'].includes(state.sidebarView);
}

export function ideaRow(item) {
  const row = createEl('article', 'idea-row');
  row.dataset.itemId = item.item_id;
  if (item.kind === 'idea' && (item.status === 'inbox' || item.status === 'someday')) row.draggable = true;
  if (state.focusItemId === item.item_id) row.classList.add('current');
  const main = createEl('div', 'idea-main');
  const title = makeButton(item.title, 'idea-title', { focusId: item.item_id });
  title.setAttribute('aria-label', `设为今日焦点：${item.title}`);
  main.append(title, createEl('span', 'idea-kind', kindLabels[item.kind] || item.kind));
  const detail = makeButton('', 'idea-detail', { detailId: item.item_id });
  detail.setAttribute('aria-label', `查看详情：${item.title}`);
  detail.appendChild(icon('arrow-right', true));
  row.append(main, detail);
  const joined = state.composition.ideaIds.includes(item.item_id);
  const join = makeButton(joined ? '已加入' : '加入', 'button quiet', { joinId: item.item_id });
  join.setAttribute('aria-label', (joined ? '查看组合中的灵感：' : '加入组合：') + item.title);
  row.appendChild(join);
  if (item.origin === 'discovery') {
    const adopt = makeButton('采纳', 'button quiet', { adoptId: item.item_id });
    adopt.setAttribute('aria-label', `采纳灵感：${item.title}`);
    row.appendChild(adopt);
  }
  if (showsFocusStage() && state.sidebarView !== 'inspiration') {
    const focus = makeButton('聚焦', 'button quiet', { focusId: item.item_id });
    focus.setAttribute('aria-label', `聚焦条目：${item.title}`);
    row.appendChild(focus);
  }
  return row;
}

export function getFocusItem() {
  const visible = state.items.filter(matchesSidebarView);
  return visible.find((item) => item.item_id === state.focusItemId)
    || visible.find((item) => item.status === 'active')
    || visible[0] || null;
}

export function canSyncDashboardContext() {
  return state.view === 'dashboard' && (location.pathname === '/dashboard' || location.pathname === '/');
}

export function renderFocus(syncContext = canSyncDashboardContext()) {
  const item = getFocusItem();
  const hasItem = Boolean(item);
  $('focus-content').hidden = !hasItem;
  $('focus-empty').hidden = hasItem;
  if (hasItem) {
    state.focusItemId = item.item_id;
    $('focus-title').textContent = item.title;
    $('focus-summary').textContent = item.summary || '暂无摘要';
    $('focus-next').textContent = item.next_action || '暂无下一步行动';
    $('focus-status').textContent = `${statusLabels[item.status] || item.status}${item.stage ? ` — ${stageLabels[item.stage] || item.stage}` : ''}`;
    $('focus-status').dataset.status = item.status;
    $('focus-primary').textContent = state.activating ? '正在开始…' : item.kind !== 'idea' || ['done', 'archived', 'dropped'].includes(item.status) ? '查看详情' : item.status === 'active' ? '进入工作区' : '开始制作';
    $('focus-primary').disabled = state.activating;
    $('focus-detail').dataset.detailId = item.item_id;
    $('focus-detail').hidden = item.kind !== 'idea' || item.status === 'done' || $('focus-primary').textContent === '查看详情';
    if (syncContext) state.currentItem = item;
  } else {
    $('focus-status').textContent = '';
    $('focus-status').removeAttribute('data-status');
    $('focus-primary').textContent = '';
    $('focus-primary').disabled = true;
    delete $('focus-detail').dataset.detailId;
    if (syncContext) state.currentItem = null;
  }
  if (syncContext) {
    renderCopilotContext();
    renderMessages();
    renderSources();
  }
}

export function selectFocus(itemId) {
  const item = state.items.find((entry) => entry.item_id === itemId);
  if (!item) return;
  state.focusItemId = item.item_id;
  renderFocus();
  render();
}

function renderRecent() {
  const activeCases = state.cases.filter((item) => item.production !== 'done');
  $('continue-section').hidden = activeCases.length === 0;
  $('continue-list').replaceChildren(...activeCases.slice(0, 3).map((item) => {
    const button = makeButton(item.title, 'recent-card', { caseId: item.caseId });
    button.append(createEl('span', '', (item.format === 'video' ? '视频' : '文章') + ' · ' + (item.production === 'active' ? '正在进行' : '待完成')));
    return button;
  }));
  const recentIdeas = state.items.filter((item) => item.origin !== 'discovery').slice(0, 3);
  $('recent-ideas').replaceChildren(...recentIdeas.map((item) => {
    const button = makeButton(item.title, 'recent-card', { detailId: item.item_id });
    button.append(createEl('span', '', item.summary || ''));
    return button;
  }));
  const recentMaterials = state.materials.slice(0, 3);
  $('recent-materials').replaceChildren(...recentMaterials.map((item) => {
    const button = makeButton(item.title, 'recent-card', { materialId: item.item_id });
    button.append(createEl('span', '', item.source || ''));
    return button;
  }));
  const doneCases = state.cases.filter((item) => item.production === 'done');
  $('completed-cases-section').hidden = state.sidebarView !== 'done' || doneCases.length === 0;
  $('completed-cases-list').replaceChildren(...doneCases.map((item) => {
    const button = makeButton(item.title, 'recent-card', { caseId: item.caseId });
    button.append(createEl('span', '', item.publication?.marked ? '已标记发布' : '创作已完成'));
    return button;
  }));
}

export function render() {
  const searchMode = Boolean(state.query);
  const filtered = searchMode ? [] : state.items.filter(matches);
  const visible = filtered.filter(matchesSidebarView);
  const active = state.items.filter((item) => item.status === 'active');
  const activeCases = state.cases.filter((item) => item.production !== 'done');
  const initialFocus = !searchMode && showsFocusStage() ? getFocusItem() : null;
  if (initialFocus) state.focusItemId = initialFocus.item_id;
  else if (!showsFocusStage()) state.focusItemId = '';
  const sideList = $('sidebar-active-list');
  $('inspiration-list').replaceChildren(...(searchMode ? state.searchResults.map(searchResultRow) : visible.map(ideaRow)));
  sideList.replaceChildren(...activeCases.map((item) => {
    const button = makeButton('', 'side-item', { caseId: item.caseId });
    button.append(createEl('span', 'project-dot'), createEl('span', 'project-name', item.title));
    return button;
  }), ...active.map((item) => {
    const button = makeButton('', 'side-item', { detailId: item.item_id });
    button.draggable = true;
    button.dataset.itemId = item.item_id;
    button.title = '拖到工作区，或点击查看详情';
    if (state.focusItemId === item.item_id) button.classList.add('current');
    button.append(createEl('span', 'project-dot'), createEl('span', 'project-name', item.title));
    return button;
  }));
  const searchEmpty = searchMode && state.searchStatus !== 'loading' && state.searchStatus !== 'waiting' && state.searchResults.length === 0;
  $('inspiration-empty').hidden = searchMode ? !searchEmpty : visible.length > 0;
  const hasAnyInView = state.items.some(matchesSidebarView);
  $('inspiration-empty-title').textContent = searchMode
    ? (state.searchStatus === 'error' ? '搜索失败' : '没有找到匹配内容')
    : (hasAnyInView ? '没有匹配的条目' : '这里还没有条目');
  $('inspiration-empty-detail').textContent = searchMode
    ? (state.searchStatus === 'error' ? '索引或本地服务暂时不可用，请重试。' : '试试更短的关键词，或搜索条目、工作区草稿和素材。')
    : (hasAnyInView ? '试试更短的关键词，或清除筛选条件。' : '把文件或链接拖到今日焦点，即可创建第一条灵感。');
  $('clear-filters').hidden = searchMode ? false : !hasAnyInView;
  $('sidebar-active-empty').hidden = activeCases.length + active.length > 0;
  $('inspiration-title').textContent = searchMode ? '搜索结果' : sidebarViews[state.sidebarView].title;
  document.querySelectorAll('[data-idea-tab]').forEach((button) => {
    const tab = button.dataset.ideaTab;
    button.classList.toggle('active', state.ideaTab === tab);
    button.setAttribute('aria-pressed', String(state.ideaTab === tab));
  });
  $('idea-refresh').hidden = state.ideaTab !== 'discovery';
  setAnimatedCount($('idea-tab-discovery-count'), state.items.filter((item) => item.origin === 'discovery' && (item.status === 'inbox' || item.status === 'someday')).length);
  setAnimatedCount($('idea-tab-personal-count'), state.items.filter((item) => item.origin !== 'discovery' && (item.status === 'inbox' || item.status === 'someday')).length);
  const searchCountText = state.searchStatus === 'waiting' || state.searchStatus === 'loading'
    ? '正在搜索…'
    : state.searchStatus === 'error' ? '搜索失败' : `${state.searchCount} 个结果`;
  setAnimatedText($('inspiration-count'), searchMode ? searchCountText : `${visible.length} 个条目`, true);
  const searchLabel = searchMode ? '搜索全部内容' : state.sidebarView === 'inspiration' ? '搜索灵感' : '搜索条目';
  $('search-input').placeholder = searchMode ? '搜索条目、工作区草稿或素材' : searchLabel;
  $('search-input').setAttribute('aria-label', searchMode ? '搜索条目、工作区草稿或素材' : state.sidebarView === 'inspiration' ? '搜索标题、摘要、来源或下一步' : '搜索当前列表中的标题、摘要、来源或下一步');
  $('global-search').setAttribute('aria-label', searchLabel);
  $('global-search').querySelector('span').textContent = searchMode ? '搜索条目、工作区草稿或素材' : state.sidebarView === 'inspiration' ? '搜索灵感、来源或下一步' : '搜索当前条目、来源或下一步';
  setAnimatedCount($('nav-inspiration-count'), state.items.filter((item) => item.status === 'inbox' || item.status === 'someday').length);
  setAnimatedCount($('nav-materials-count'), state.materials.filter((material) => material.archived !== true).length);
  setAnimatedCount($('nav-active-count'), activeCases.length + active.length);
  setAnimatedCount($('nav-featured-count'), state.items.filter((item) => item.featured === true).length);
  setAnimatedCount($('nav-done-count'), state.items.filter((item) => item.status === 'done').length);
  setAnimatedCount($('nav-archived-count'), state.items.filter((item) => item.status === 'archived').length);
  Object.entries(sidebarViews).forEach(([view, config]) => {
    if (!config.navId) return;
    $(config.navId).classList.toggle('active', state.view === 'dashboard' && state.sidebarView === view);
  });
  $('capture-section').hidden = searchMode;
  $('recent-section').hidden = searchMode;
  $('continue-section').hidden = searchMode || activeCases.length === 0;
  $('completed-cases-section').hidden = searchMode || state.sidebarView !== 'done' || state.cases.filter((item) => item.production === 'done').length === 0;
  $('composition-dropzone').hidden = searchMode;
  $('focus-section').hidden = searchMode || !showsFocusStage();
  // 启动中的案例/详情加载会触发 render()；只有真实首页路由才能同步焦点上下文，
  // 否则首页聚合接口的迟到回包会把刚打开的案例 currentItem 清空。
  if (!searchMode && showsFocusStage()) renderFocus(canSyncDashboardContext());
  $('idea-tab-discovery-count').closest('.material-tabs').hidden = searchMode;
  $('kind-filter').hidden = searchMode;
  renderSearchStatus();
  renderComposition();
  renderRecent();
}

export async function adoptIdea(itemId) {
  const routeToken = state.routeToken;
  try {
    const response = await fetchWithRecovery('/api/items/' + encodeURIComponent(itemId) + '/adopt', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    await loadItems();
    if (state.routeToken === routeToken) showToast('已采纳到我的灵感');
  } catch (error) {
    if (state.routeToken === routeToken) showToast('采纳失败：' + errorText(error), true);
  }
}

export async function loadItems() {
  const requestToken = ++itemsLoadToken;
  $('loading-state').hidden = false;
  $('error-state').hidden = true;
  $('dashboard-content').hidden = true;
  try {
    const response = await fetchWithRecovery('/api/items', { cache: 'no-store' });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
    if (!Array.isArray(payload.items)) throw new Error('返回格式不正确');
    if (requestToken !== itemsLoadToken) return;
    state.items = payload.items;
    if (canSyncDashboardContext() && state.currentItem) {
      const fresh = state.items.find((item) => item.item_id === state.currentItem.item_id);
      if (fresh) state.currentItem = fresh;
    }
    render();
    $('loading-state').hidden = true;
    $('dashboard-content').hidden = false;
    motionEnter($('dashboard-content'), 5);
  } catch (error) {
    if (requestToken !== itemsLoadToken) return;
    $('loading-state').hidden = true;
    $('error-state').hidden = false;
    $('error-message').textContent = errorText(error);
    motionEnter($('error-state'), 4);
  }
}
