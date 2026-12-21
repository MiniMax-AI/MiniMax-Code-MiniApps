'use strict';

/**
 * 页面逻辑。
 *
 * 分工：Node 侧持有全部数据与业务规则，页面只负责展示与交互；
 * 每次写操作都由服务端返回完整快照，页面直接用快照重渲染，避免两端状态漂移。
 * 条目数量是个人量级，筛选与排序放在页面本地做，交互零延迟。
 */

// ---------- 常量：与 Node 数据层的枚举保持一致 ----------
const TYPES = ['需求', '想法', '灵感', '欲望', '个人输出'];
const PRIORITIES = ['高', '中', '低'];
const ARCHIVES = ['思路沉淀', '创意灵感', '每日洞察', '深度思考', '不归档'];
const STATUSES = ['停放', '推进中', '已完成', '已砍掉'];
const ALL = '全部';

/** 优先级排序权重：高 > 中 > 低 */
const PRIORITY_RANK = { 高: 0, 中: 1, 低: 2 };

/** 排序选项 */
const SORT_OPTIONS = [
  { value: 'priority', label: '优先级优先' },
  { value: 'created-desc', label: '创建时间（新→旧）' },
  { value: 'created-asc', label: '创建时间（旧→新）' },
];

/** 视图状态（筛选、排序）保存在浏览器本地，刷新后仍然生效 */
const VIEW_STATE_KEY = 'requirement-board-view';

/** 页面状态 */
const state = {
  snapshot: { items: [], stats: null, focus: null },
  filterStatus: ALL,
  filterType: ALL,
  sort: 'priority',
  editingId: null,
  deletingId: null,
};

const dom = {
  focusBody: document.getElementById('focus-body'),
  form: document.getElementById('capture-form'),
  title: document.getElementById('capture-title-input'),
  note: document.getElementById('capture-note'),
  typeSet: document.getElementById('capture-type-set'),
  prioritySet: document.getElementById('capture-priority-set'),
  archive: document.getElementById('capture-archive'),
  error: document.getElementById('capture-error'),
  submit: document.getElementById('capture-submit'),
  filterStatusSet: document.getElementById('filter-status-set'),
  filterType: document.getElementById('filter-type'),
  filterSort: document.getElementById('filter-sort'),
  statGrid: document.getElementById('stat-grid'),
  importJson: document.getElementById('btn-import-json'),
  importFile: document.getElementById('import-file'),
  exportJson: document.getElementById('btn-export-json'),
  exportMd: document.getElementById('btn-export-md'),
  list: document.getElementById('item-list'),
  listEmpty: document.getElementById('list-empty'),
  toast: document.getElementById('toast'),
};

// ============================ 启动 ============================

loadViewState();

buildChipSet(dom.typeSet, 'type', TYPES, '想法');
buildChipSet(dom.prioritySet, 'priority', PRIORITIES, '中');
dom.archive.replaceChildren(
  ...ARCHIVES.map((value) => {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = value;
    // 记录当下通常还不知道将来归档到哪一类，默认「不归档」
    if (value === '不归档') option.selected = true;
    return option;
  }),
);

buildStatusFilter();
buildFilterType();
buildSortOptions();

dom.form.addEventListener('submit', onSubmit);
dom.filterType.addEventListener('change', onFilterTypeChange);
dom.filterSort.addEventListener('change', onSortChange);
dom.exportJson.addEventListener('click', () => void exportFile('json'));
dom.exportMd.addEventListener('click', () => void exportFile('md'));
dom.importJson.addEventListener('click', () => dom.importFile.click());
dom.importFile.addEventListener('change', () => void importData());
document.addEventListener('click', onDelegatedClick);
document.addEventListener('submit', onDelegatedSubmit);
document.addEventListener('visibilitychange', () => {
  // 页面被隐藏时保存视图状态；被回收后重新打开仍能恢复筛选与排序
  if (document.visibilityState === 'hidden') saveViewState();
});

load();

// ============================ 数据交互 ============================

/** 拉取完整快照 */
async function load() {
  try {
    const response = await fetch('/api/snapshot', { headers: { accept: 'application/json' } });
    if (!response.ok) throw new Error('读取失败');
    applySnapshot(await response.json());
  } catch {
    dom.focusBody.replaceChildren(el('p', 'placeholder', '没能连上本地数据库，请刷新页面重试。'));
    dom.list.replaceChildren();
    dom.listEmpty.hidden = false;
    dom.listEmpty.textContent = '数据读取失败，刷新页面再试一次。';
  }
}

/**
 * 统一的写操作入口：服务端提交成功后返回完整快照。
 * @param {string} url
 * @param {{ method?: string, body?: object }} options
 */
async function mutate(url, options = {}) {
  const response = await fetch(url, {
    method: options.method ?? 'POST',
    headers: { 'content-type': 'application/json' },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.message || '操作失败，请重试。');
  applySnapshot(payload);
  return payload;
}

/** 用服务端快照刷新页面 */
function applySnapshot(snapshot) {
  state.snapshot = snapshot;
  renderKeepingView(() => {
    renderFocus();
    renderStats();
    renderList();
  });
}

/**
 * 重建页面片段时保住滚动位置与键盘焦点。
 * 实测列表整块重建时，已聚焦的按钮被移出 DOM 会让页面突然跳到上方；
 * 这里在渲染前后记下并还原滚动位置与同一个操作控件。
 * @param {() => void} render
 */
function renderKeepingView(render) {
  const scrollTop = window.scrollY;
  const focused = activeControlKey();
  render();
  if (window.scrollY !== scrollTop) window.scrollTo(0, scrollTop);
  if (focused) {
    const next = findControl(focused.action, focused.id);
    if (next) next.focus({ preventScroll: true });
  }
}

/** 当前聚焦的操作按钮定位信息（action + 条目 id） */
function activeControlKey() {
  const active = document.activeElement;
  if (!active || !active.dataset || !active.dataset.action || active.dataset.id === undefined) return null;
  return { action: active.dataset.action, id: active.dataset.id };
}

/** 在焦点区与列表里找回同一个操作按钮 */
function findControl(action, id) {
  for (const node of document.querySelectorAll('#focus-body [data-action], #item-list [data-action]')) {
    if (node.dataset.action === action && node.dataset.id === id) return node;
  }
  return null;
}

// ============================ 渲染 ============================

/** 统计卡片：停放、推进中、本周新增、本周砍掉 */
function renderStats() {
  const stats = state.snapshot.stats;
  dom.statGrid.replaceChildren();
  if (!stats) return;

  const tiles = [
    { label: '停放', value: stats.parked, tone: '' },
    { label: '推进中', value: stats.active, tone: 'stat-active' },
    { label: '本周新增', value: stats.createdThisWeek, tone: '' },
    { label: '本周砍掉', value: stats.killedThisWeek, tone: '' },
  ];

  for (const tile of tiles) {
    const box = el('div', `stat ${tile.tone}`.trim());
    box.append(el('p', 'stat-value', tile.value));
    box.append(el('p', 'stat-label', tile.label));
    dom.statGrid.append(box);
  }
}

/** 首页焦点区：正在推进的那一件，或停放区里优先级最高的一件 */
function renderFocus() {
  const focus = state.snapshot.focus;
  const box = dom.focusBody;
  box.replaceChildren();

  if (!focus || !focus.current) {
    box.append(el('p', 'placeholder', '还没有可推进的条目，先在上面记一条想法。'));
    return;
  }

  const item = focus.current;
  box.append(el('p', 'focus-kicker', focus.kind === 'active' ? '正在推进' : '建议先推进这一件'));
  box.append(el('h3', 'focus-item-title', item.title));
  if (item.note) box.append(el('p', 'focus-item-note', item.note));

  const meta = el('div', 'focus-meta');
  meta.append(el('span', 'tag', item.type));
  meta.append(el('span', `tag ${priorityClass(item.priority)}`, `优先级 ${item.priority}`));
  meta.append(el('span', `tag ${statusClass(item.status)}`, item.status));
  meta.append(el('span', 'tag', `归档：${item.archive}`));
  box.append(meta);

  const actions = el('div', 'focus-actions');
  if (item.status === '推进中') {
    actions.append(button('标记完成', 'complete', item.id));
    actions.append(button('砍掉', 'kill', item.id));
    actions.append(button('放回停放', 'restore', item.id));
  } else {
    actions.append(button('开始推进', 'start', item.id));
    actions.append(button('砍掉', 'kill', item.id));
  }
  box.append(actions);

  // 推进中超过一件：温和提醒，不做硬拦截
  if (focus.extra && focus.extra.length > 0) {
    const names = focus.extra.map((extra) => extra.title).join('、');
    const notice = el(
      'p',
      'focus-notice',
      `另有 ${focus.extra.length} 件也在推进中：${names}。一次只推进一件事——要不要先把它们收尾？`,
    );
    notice.setAttribute('role', 'status');
    box.append(notice);
  }
}

/** 条目列表：先按状态与类型筛选，再按当前排序方式排列 */
function renderList() {
  const items = visibleItems();
  dom.list.replaceChildren();

  const total = state.snapshot.items.length;
  dom.listEmpty.hidden = items.length > 0;
  if (items.length === 0) {
    dom.listEmpty.textContent = total === 0 ? '这里还没有条目，先在上面记一条。' : '当前筛选条件下没有条目。';
  }

  for (const item of items) {
    if (state.editingId === item.id) {
      dom.list.append(renderEditRow(item));
    } else if (state.deletingId === item.id) {
      dom.list.append(renderDeleteRow(item));
    } else {
      dom.list.append(renderItemRow(item));
    }
  }
}

/** 列表重渲染的统一入口：保住滚动位置与焦点，避免页面跳走 */
function refreshList() {
  renderKeepingView(renderList);
}

/** 普通条目行 */
function renderItemRow(item) {
  const card = el('li', 'item');
  card.append(el('h3', 'item-title', item.title));
  if (item.note) card.append(el('p', 'item-note', item.note));

  const meta = el('div', 'item-meta');
  meta.append(el('span', 'tag', item.type));
  meta.append(el('span', `tag ${priorityClass(item.priority)}`, `优先级 ${item.priority}`));
  meta.append(el('span', `tag ${statusClass(item.status)}`, item.status));
  meta.append(el('span', 'tag', item.archive));

  const time = el('span', 'item-time', formatDate(item.createdAt));
  time.dateTime = new Date(item.createdAt).toISOString();
  meta.append(time);
  card.append(meta);

  const actions = el('div', 'item-actions');
  if (item.status === '停放') actions.append(smallButton('开始推进', 'start', item.id));
  if (item.status === '推进中') {
    actions.append(smallButton('标记完成', 'complete', item.id));
    // 推进中的条目也要能放回停放区
    actions.append(smallButton('放回停放', 'restore', item.id));
  }
  if (item.status === '已完成' || item.status === '已砍掉') actions.append(smallButton('恢复', 'restore', item.id));
  // 只有还没做的才谈得上「砍掉」
  if (item.status === '停放' || item.status === '推进中') actions.append(smallButton('砍掉', 'kill', item.id));
  actions.append(smallButton('编辑', 'edit', item.id));
  actions.append(smallButton('删除', 'delete', item.id, 'danger'));
  card.append(actions);

  return card;
}

/** 行内编辑：直接在条目位置展开表单，避免弹窗打断 */
function renderEditRow(item) {
  const card = el('li', 'item item-editing');
  const form = el('form', 'edit-form');
  form.dataset.id = item.id;

  const titleInput = textInput('title', item.title, 120, '标题');
  const noteInput = textInput('note', item.note ?? '', 500, '说明');
  form.append(field('标题', titleInput), field('说明', noteInput));

  const grid = el('div', 'edit-grid');
  grid.append(
    field('类型', selectInput('type', TYPES, item.type)),
    field('优先级', selectInput('priority', PRIORITIES, item.priority)),
    field('归档去向', selectInput('archive', ARCHIVES, item.archive)),
  );
  form.append(grid);

  const actions = el('div', 'item-actions');
  // 保存按钮必须是真正的 submit 按钮，这样在标题框里按回车也能保存
  const saveButton = el('button', 'btn btn-sm btn-primary', '保存修改');
  saveButton.type = 'submit';
  actions.append(saveButton);
  actions.append(smallButton('取消', 'cancel-edit', item.id));
  form.append(actions);

  card.append(form);
  return card;
}

/** 删除二次确认：把行切换成确认态，取消在左、确认在右 */
function renderDeleteRow(item) {
  const card = el('li', 'item item-confirm');
  card.append(el('h3', 'item-title', `确认删除「${item.title}」？`));
  card.append(el('p', 'item-note', '删除后无法恢复。'));

  const actions = el('div', 'item-actions');
  actions.append(smallButton('取消', 'cancel-delete', item.id));
  actions.append(smallButton('确认删除', 'confirm-delete', item.id, 'danger-solid'));
  card.append(actions);

  return card;
}

// ============================ 交互 ============================

/** 快速记录提交 */
async function onSubmit(event) {
  event.preventDefault();
  const title = dom.title.value.trim();
  if (!title) {
    showFormError('先写个标题吧。');
    dom.title.focus();
    return;
  }

  dom.submit.disabled = true;
  try {
    await mutate('/api/items', {
      method: 'POST',
      body: {
        title,
        note: dom.note.value.trim(),
        type: selectedValue(dom.typeSet),
        priority: selectedValue(dom.prioritySet),
        archive: dom.archive.value,
      },
    });
    dom.title.value = '';
    dom.note.value = '';
    showFormError('');
    showToast('已记下，先停放着。');
    dom.title.focus();
  } catch (error) {
    showFormError(error.message);
  } finally {
    dom.submit.disabled = false;
  }
}

/** 行内编辑表单的提交（与快速记录表单区分开） */
function onDelegatedSubmit(event) {
  const form = event.target;
  if (!form.classList.contains('edit-form')) return;
  event.preventDefault();
  void saveEdit(form);
}

/** 事件委托：焦点区与列表共用一套操作按钮 */
function onDelegatedClick(event) {
  const target = event.target.closest('[data-action]');
  if (!target) return;
  const { action, id } = target.dataset;

  if (action === 'start') changeStatus(id, '推进中');
  else if (action === 'complete') changeStatus(id, '已完成');
  else if (action === 'kill') changeStatus(id, '已砍掉');
  else if (action === 'restore') changeStatus(id, '停放');
  else if (action === 'edit') {
    state.editingId = id;
    state.deletingId = null;
    refreshList();
    // 编辑按钮被表单替换，焦点移到标题输入框，方便直接改
    const titleInput = dom.list.querySelector('.edit-form input[name="title"]');
    if (titleInput) titleInput.focus({ preventScroll: true });
  } else if (action === 'cancel-edit') {
    state.editingId = null;
    refreshList();
    const editButton = findControl('edit', id);
    if (editButton) editButton.focus({ preventScroll: true });
  } else if (action === 'delete') {
    state.deletingId = id;
    state.editingId = null;
    refreshList();
    // 删除按钮被确认行替换后焦点会落到 body，移到「取消」上，回车不会误删
    const cancelButton = findControl('cancel-delete', id);
    if (cancelButton) cancelButton.focus({ preventScroll: true });
  } else if (action === 'cancel-delete') {
    state.deletingId = null;
    refreshList();
    const deleteButton = findControl('delete', id);
    if (deleteButton) deleteButton.focus({ preventScroll: true });
  } else if (action === 'confirm-delete') {
    void deleteItem(id);
  }
}

/** 状态流转 */
async function changeStatus(id, status) {
  try {
    await mutate(`/api/items/${encodeURIComponent(id)}/status`, { method: 'POST', body: { status } });
    showToast(`已标记为「${status}」`);
  } catch (error) {
    showToast(error.message);
  }
}

/** 保存行内编辑 */
async function saveEdit(form) {
  const id = form.dataset.id;
  const data = new FormData(form);
  try {
    await mutate(`/api/items/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: {
        title: String(data.get('title') ?? ''),
        note: String(data.get('note') ?? ''),
        type: String(data.get('type') ?? ''),
        priority: String(data.get('priority') ?? ''),
        archive: String(data.get('archive') ?? ''),
      },
    });
    state.editingId = null;
    showToast('已保存。');
    refreshList();
  } catch (error) {
    showToast(error.message);
  }
}

/** 删除条目（页面已做过二次确认） */
async function deleteItem(id) {
  try {
    await mutate(`/api/items/${encodeURIComponent(id)}`, { method: 'DELETE' });
    state.deletingId = null;
    showToast('已删除。');
  } catch (error) {
    showToast(error.message);
  }
}

/** 类型筛选变化 */
function onFilterTypeChange() {
  state.filterType = dom.filterType.value;
  saveViewState();
  refreshList();
}

/** 排序变化 */
function onSortChange() {
  state.sort = dom.filterSort.value;
  saveViewState();
  refreshList();
}

/**
 * 导出文件：先取回内容，再用 Blob 触发下载。
 * 走 fetch 而不是直接 <a download>，是为了拿到统一的错误提示与「已导出」反馈。
 */
async function exportFile(format) {
  try {
    const response = await fetch(`/api/export.${format}`);
    if (!response.ok) throw new Error('导出失败，请重试。');
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `需求管理面板-${new Date().toISOString().slice(0, 10)}.${format}`;
    document.body.append(link);
    link.click();
    link.remove();
    // 立即 revoke 会打断下载，延后释放
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    showToast('已导出。');
  } catch (error) {
    showToast(error.message);
  }
}

/**
 * 导入 JSON：读回导出的文件，按 id 合并（同 id 更新、新 id 追加），现有其他条目保留。
 * 服务端整批校验并在事务里提交，失败时不会写入半截数据。
 */
async function importData() {
  const file = dom.importFile.files?.[0];
  if (!file) return;
  // 清空选择，之后还能再次选同一个文件
  dom.importFile.value = '';
  try {
    let parsed;
    try {
      parsed = JSON.parse(await file.text());
    } catch {
      throw new Error('文件不是有效的 JSON。');
    }
    if (!parsed || !Array.isArray(parsed.items)) {
      throw new Error('导入文件格式不对：缺少 items 列表。');
    }
    const response = await fetch('/api/import', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ items: parsed.items }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.message || '导入失败，请重试。');
    state.editingId = null;
    state.deletingId = null;
    applySnapshot(payload.snapshot);
    const { added, updated } = payload.result;
    showToast(added + updated === 0 ? '导入文件里没有条目。' : `已导入：新增 ${added} 条，更新 ${updated} 条。`);
  } catch (error) {
    showToast(error.message);
  }
}

// ============================ 筛选与排序 ============================

/** 当前筛选条件下应该显示的条目 */
function visibleItems() {
  const filtered = state.snapshot.items.filter(
    (item) =>
      (state.filterStatus === ALL || item.status === state.filterStatus) &&
      (state.filterType === ALL || item.type === state.filterType),
  );
  return sortItems(filtered);
}

/** 排序：优先级优先 / 创建时间新到旧 / 创建时间旧到新 */
function sortItems(items) {
  const copy = [...items];
  if (state.sort === 'created-desc') {
    copy.sort((a, b) => b.createdAt - a.createdAt);
  } else if (state.sort === 'created-asc') {
    copy.sort((a, b) => a.createdAt - b.createdAt);
  } else {
    copy.sort(
      (a, b) => (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9) || b.createdAt - a.createdAt,
    );
  }
  return copy;
}

/** 构造状态筛选的胶囊组 */
function buildStatusFilter() {
  const options = [ALL, ...STATUSES];
  dom.filterStatusSet.replaceChildren();
  for (const option of options) {
    const label = el('label', 'chip');
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'filter-status';
    input.value = option;
    if (option === state.filterStatus) input.checked = true;
    input.addEventListener('change', () => {
      if (!input.checked) return;
      state.filterStatus = option;
      saveViewState();
      refreshList();
    });
    label.append(input, el('span', null, option));
    dom.filterStatusSet.append(label);
  }
}

/** 构造类型筛选下拉 */
function buildFilterType() {
  dom.filterType.replaceChildren(
    ...[ALL, ...TYPES].map((value) => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = value;
      if (value === state.filterType) option.selected = true;
      return option;
    }),
  );
}

/** 构造排序下拉 */
function buildSortOptions() {
  dom.filterSort.replaceChildren(
    ...SORT_OPTIONS.map((option) => {
      const node = document.createElement('option');
      node.value = option.value;
      node.textContent = option.label;
      if (option.value === state.sort) node.selected = true;
      return node;
    }),
  );
}

/** 保存视图状态（筛选与排序） */
function saveViewState() {
  try {
    localStorage.setItem(
      VIEW_STATE_KEY,
      JSON.stringify({
        filterStatus: state.filterStatus,
        filterType: state.filterType,
        sort: state.sort,
      }),
    );
  } catch {
    // 隐私模式下 localStorage 可能不可用，忽略即可
  }
}

/** 恢复视图状态 */
function loadViewState() {
  try {
    const raw = localStorage.getItem(VIEW_STATE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved.filterStatus === ALL || STATUSES.includes(saved.filterStatus)) {
      state.filterStatus = saved.filterStatus;
    }
    if (saved.filterType === ALL || TYPES.includes(saved.filterType)) {
      state.filterType = saved.filterType;
    }
    if (SORT_OPTIONS.some((option) => option.value === saved.sort)) {
      state.sort = saved.sort;
    }
  } catch {
    // 读不出来就用默认值
  }
}

// ============================ 工具 ============================

/** 创建一个按钮，并挂上操作标识供事件委托使用 */
function button(label, action, id, variant) {
  const node = el('button', variant ? `btn btn-${variant}` : 'btn', label);
  node.type = 'button';
  node.dataset.action = action;
  node.dataset.id = id;
  return node;
}

/** 条目行里的小号按钮 */
function smallButton(label, action, id, variant) {
  const node = el('button', variant ? `btn btn-sm btn-${variant}` : 'btn btn-sm', label);
  node.type = 'button';
  node.dataset.action = action;
  node.dataset.id = id;
  return node;
}

/** 创建元素 */
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

/** 带标签的输入控件 */
function field(label, control) {
  const wrap = el('div', 'field');
  const labelNode = el('label', 'field-label', label);
  const id = `edit-${label}-${control.tagName.toLowerCase()}`;
  labelNode.setAttribute('for', id);
  control.id = id;
  wrap.append(labelNode, control);
  return wrap;
}

/** 文本输入 */
function textInput(name, value, maxLength, ariaLabel) {
  const node = document.createElement('input');
  node.className = 'input';
  node.type = 'text';
  node.name = name;
  node.value = value;
  node.maxLength = maxLength;
  node.setAttribute('aria-label', ariaLabel);
  return node;
}

/** 下拉选择 */
function selectInput(name, options, selected) {
  const node = document.createElement('select');
  node.className = 'input select';
  node.name = name;
  node.replaceChildren(
    ...options.map((value) => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = value;
      if (value === selected) option.selected = true;
      return option;
    }),
  );
  return node;
}

/** 用真实 radio 构造分段选项组，保证键盘可达与表单语义 */
function buildChipSet(container, name, options, checkedValue) {
  container.replaceChildren();
  for (const option of options) {
    const label = el('label', 'chip');
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = name;
    input.value = option;
    if (option === checkedValue) input.checked = true;
    label.append(input, el('span', null, option));
    container.append(label);
  }
}

/** 读取当前选中的分段选项 */
function selectedValue(container) {
  const checked = container.querySelector('input:checked');
  return checked ? checked.value : '';
}

function priorityClass(priority) {
  if (priority === '高') return 'tag-priority-high';
  if (priority === '中') return 'tag-priority-mid';
  return 'tag-priority-low';
}

function statusClass(status) {
  if (status === '推进中') return 'tag-status-active';
  if (status === '已完成') return 'tag-status-done';
  if (status === '已砍掉') return 'tag-status-killed';
  return '';
}

/** 2026-12-17 */
function formatDate(timestamp) {
  const date = new Date(timestamp);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function showFormError(message) {
  dom.error.textContent = message;
  dom.error.hidden = !message;
}

let toastTimer = null;
function showToast(message) {
  dom.toast.textContent = message;
  dom.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    dom.toast.hidden = true;
  }, 2600);
}
