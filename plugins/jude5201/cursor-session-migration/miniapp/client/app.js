import { badge, cell, formatTime, statusLabel } from './render.js';

const $ = (id) => document.getElementById(id);

const els = {
  scan: $('scan'),
  dirSelect: $('dir-select'),
  dirInput: $('dir-input'),
  dirUse: $('dir-use'),
  dirRefresh: $('dir-refresh'),
  dirStatus: $('dir-status'),
  dirCurrent: $('dir-current'),
  repairStatus: $('repair-status'),
  repairApply: $('repair-apply'),
  regroupStatus: $('regroup-status'),
  regroupApply: $('regroup-apply'),
  regroupUndo: $('regroup-undo'),
  relocateStatus: $('relocate-status'),
  relocateApply: $('relocate-apply'),
  relocateUndo: $('relocate-undo'),
  workspace: $('workspace'),
  datadir: $('datadir'),
  selectAll: $('select-all'),
  count: $('count'),
  search: $('search'),
  filter: $('filter'),
  rows: $('rows'),
  empty: $('empty'),
  previewMeta: $('preview-meta'),
  previewText: $('preview-text'),
  status: $('status'),
  import: $('import'),
  dialog: $('dialog'),
  dialogSummary: $('dialog-summary'),
  dialogWorkspace: $('dialog-workspace'),
  dialogMode: $('dialog-mode'),
  dialogProgress: $('dialog-progress'),
  dialogBar: $('dialog-bar'),
  dialogList: $('dialog-list'),
  dialogError: $('dialog-error'),
  dialogUndo: $('dialog-undo'),
  dialogCancel: $('dialog-cancel'),
  dialogGo: $('dialog-go'),
  fixDialog: $('fix-dialog'),
  fixTitle: $('fix-title'),
  fixSummary: $('fix-summary'),
  fixList: $('fix-list'),
  fixError: $('fix-error'),
  fixCancel: $('fix-cancel'),
  fixGo: $('fix-go'),
};

const state = {
  scan: null,
  scanDir: '',
  dirs: [],
  selected: new Set(),
  activePath: null,
  plan: null,
  timer: null,
  regroup: null,
  relocate: null,
  // 每一步检查出来的待写入内容；只有确认框里的按钮才会把它写进会话库。
  proposals: { repair: null, regroup: null, relocate: null },
  // 上一次真正写入或撤销后留下的说明，重新检查时仍显示在前面。
  written: { repair: '', regroup: '', relocate: '' },
  confirm: null,
};

const IDLE_HINT = '点「扫描本机 Cursor 会话」开始。打开这个界面不会导入任何会话，也不会改写会话库。';
const VIEW_KEY = 'cursor-session-migration:view';
const STALE_TITLE = /<timestamp>|<user_query>|<image_files>|<uploaded_documents>|\[Image\]/;
let repairing = false;
let regrouping = false;
let relocating = false;
let scanning = false;

function saveView() {
  try {
    sessionStorage.setItem(
      VIEW_KEY,
      JSON.stringify({
        selected: [...state.selected],
        activePath: state.activePath,
        search: els.search.value,
        filter: els.filter.value,
      }),
    );
  } catch {
    // 存不下就算了，不影响使用。
  }
}

function loadView() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(VIEW_KEY) || 'null');
    return saved && typeof saved === 'object' ? saved : null;
  } catch {
    return null;
  }
}

function applyView(view) {
  if (!view) return;
  if (typeof view.search === 'string') els.search.value = view.search;
  if (typeof view.filter === 'string') els.filter.value = view.filter;
  const fresh = new Set(
    entries()
      .filter((entry) => entry.status === 'new')
      .map((entry) => entry.sourcePath),
  );
  state.selected = new Set(
    (Array.isArray(view.selected) ? view.selected : []).filter((path) => fresh.has(path)),
  );
  if (entries().some((entry) => entry.sourcePath === view.activePath)) {
    state.activePath = view.activePath;
  }
  renderRows();
  renderPreview();
}

function setStatus(text, isError = false) {
  els.status.textContent = text;
  els.status.classList.toggle('error', isError);
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    method: options.method ?? 'GET',
    headers: options.body ? { 'content-type': 'application/json' } : undefined,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok) {
    const message =
      response.status === 401
        ? '页面凭证已失效，请刷新页面或重新打开这个 Mini App'
        : (data && data.error) || `请求失败（${response.status}）`;
    const error = new Error(message);
    error.detail = (data && data.detail) || '';
    error.refused = Boolean(data && data.refused);
    throw error;
  }
  return data;
}

function describe(error) {
  // The server's error is a short label; its detail is the specific reason.
  return error.detail || error.message;
}

function entries() {
  return (state.scan && state.scan.sessions) || [];
}

function visibleEntries() {
  const keyword = els.search.value.trim().toLowerCase();
  const filter = els.filter.value;
  return entries().filter((entry) => {
    if (filter !== 'all' && entry.status !== filter) return false;
    if (!keyword) return true;
    return (
      String(entry.title ?? '').toLowerCase().includes(keyword) ||
      String(entry.project ?? '').toLowerCase().includes(keyword)
    );
  });
}

function renderSummary() {
  const counts = (state.scan && state.scan.counts) || {};
  if (!state.scan) {
    els.count.textContent = '尚未扫描';
  } else {
    const parts = [
      `共 ${entries().length} 条`,
      `新的 ${counts.new ?? 0}`,
      `已导入 ${counts['already-imported'] ?? 0}`,
    ];
    if (counts.empty) parts.push(`无消息 ${counts.empty}`);
    if (counts.duplicate) parts.push(`同名重复 ${counts.duplicate}`);
    parts.push(`已选 ${state.selected.size}`);
    els.count.textContent = parts.join(' · ');
  }
  const selectable = visibleEntries().filter((entry) => entry.status === 'new');
  const chosen = selectable.filter((entry) => state.selected.has(entry.sourcePath)).length;
  els.selectAll.disabled = selectable.length === 0;
  els.selectAll.checked = selectable.length > 0 && chosen === selectable.length;
  els.selectAll.indeterminate = chosen > 0 && chosen < selectable.length;
  els.import.disabled = state.selected.size === 0;
}

function renderRows() {
  const rows = visibleEntries();
  els.rows.replaceChildren();
  for (const entry of rows) {
    const tr = document.createElement('tr');
    tr.dataset.path = entry.sourcePath;
    if (entry.sourcePath === state.activePath) tr.classList.add('active');

    const pick = document.createElement('td');
    pick.className = 'pick';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = state.selected.has(entry.sourcePath);
    box.disabled = entry.status !== 'new';
    box.setAttribute('aria-label', `选择「${entry.title || entry.sourceId}」`);
    box.addEventListener('click', (event) => event.stopPropagation());
    box.addEventListener('change', () => {
      if (box.checked) state.selected.add(entry.sourcePath);
      else state.selected.delete(entry.sourcePath);
      renderSummary();
      saveView();
    });
    pick.append(box);
    tr.append(pick);

    const title = cell(entry.title || entry.sourceId || '', 'title-cell');
    title.title = entry.title || '';
    tr.append(title);
    tr.append(cell(formatTime(entry.timeUpdated)));
    tr.append(cell(entry.project || '—'));
    const dir = cell(entry.targetWorkspace || '—', 'dir-cell');
    dir.title = entry.targetWorkspace || '';
    tr.append(dir);
    tr.append(cell(String(entry.messageCount ?? 0), 'num'));
    const status = document.createElement('td');
    status.append(badge(entry.status));
    tr.append(status);

    tr.addEventListener('click', () => {
      state.activePath = entry.sourcePath;
      for (const row of els.rows.children) {
        row.classList.toggle('active', row.dataset.path === state.activePath);
      }
      renderPreview();
      saveView();
    });
    els.rows.append(tr);
  }
  els.empty.hidden = rows.length > 0;
  els.empty.textContent = state.scan ? '没有符合筛选条件的会话。' : IDLE_HINT;
  renderSummary();
}

function renderPreview() {
  const entry = entries().find((item) => item.sourcePath === state.activePath);
  if (!entry) {
    els.previewMeta.textContent = '点列表里的一条会话查看。';
    els.previewText.textContent = '';
    return;
  }
  const facts = [
    entry.project || '未知工程',
    formatTime(entry.timeUpdated),
    `${entry.messageCount ?? 0} 条消息`,
    statusLabel(entry.status),
  ];
  els.previewMeta.textContent = `${facts.join(' · ')}\n写入目录：${entry.targetWorkspace || '—'}\n${entry.sourcePath}`;
  els.previewText.textContent = entry.preview || '（这条转录没有可见的用户原文）';
}

function setScan(result) {
  state.scan = result;
  state.selected.clear();
  const known = new Set(result.sessions.map((entry) => entry.sourcePath));
  if (!known.has(state.activePath)) state.activePath = null;
  els.workspace.textContent = result.workspace || '未找到';
  els.datadir.textContent = `${result.dataDir ?? ''} · agent ${result.agent ?? ''}`;
  renderRows();
  renderPreview();
}

function setDirStatus(text, isError = false) {
  els.dirStatus.textContent = text;
  els.dirStatus.classList.toggle('error', isError);
}

function dirLabel(dir) {
  if (dir.missing) return `${dir.path}（目录不存在）`;
  return `${dir.path}（${dir.projects ?? 0} 个工程 · ${dir.transcripts ?? 0} 条转录）`;
}

function renderDirs() {
  const dirs = state.dirs;
  els.dirSelect.replaceChildren();
  if (!dirs.length) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = '没有找到含转录的目录';
    els.dirSelect.append(option);
  } else {
    for (const dir of dirs) {
      const option = document.createElement('option');
      option.value = dir.path;
      option.textContent = dirLabel(dir);
      els.dirSelect.append(option);
    }
  }
  els.dirSelect.disabled = !dirs.length;
  if (state.scanDir && dirs.some((dir) => dir.path === state.scanDir)) {
    els.dirSelect.value = state.scanDir;
  }
  els.dirCurrent.textContent = state.scanDir || '默认目录';
}

/** 只读：列出本机含转录的 Cursor 目录，并记住当前扫描目录。 */
async function loadDirs() {
  try {
    const result = await api('/api/dirs');
    state.dirs = Array.isArray(result.dirs) ? result.dirs : [];
    state.scanDir = result.scanDir || state.scanDir;
    renderDirs();
    const usable = state.dirs.filter((dir) => !dir.missing && dir.transcripts > 0).length;
    if (result.scanDirMissing) {
      setDirStatus(
        `保存的扫描目录已不存在：${result.scanDir}。请在下面选一个目录，或手动填入路径。`,
        true,
      );
      return result;
    }
    setDirStatus(
      usable
        ? `在本机找到 ${usable} 个含转录的 Cursor 目录。选一个目录，或手动填入路径。`
        : '没有找到含转录的 Cursor 目录，可以手动填入一个目录。',
    );
    return result;
  } catch (error) {
    setDirStatus(`查找目录失败：${describe(error)}`, true);
    return null;
  }
}

/** 换一个目录扫描（只读）；服务端不接受这个目录时保持原目录不变。 */
async function useDir(path) {
  const wanted = String(path || '').trim();
  if (!wanted) {
    setDirStatus('请先选一个目录，或手动填入目录路径。', true);
    return;
  }
  const changed = wanted !== state.scanDir;
  const ok = await runScan({ scanDir: wanted });
  if (!ok) {
    renderDirs();
    setDirStatus('没有改用这个目录，请看页面底部的提示。', true);
    return;
  }
  els.dirInput.value = '';
  if (changed) {
    setDirStatus(`已改用这个目录：${state.scanDir}`);
    void loadDirs();
  }
}

function hasStaleTitles() {
  return entries().some((entry) => STALE_TITLE.test(String(entry.title ?? '')));
}

function setRepairStatus(text, isError = false) {
  els.repairStatus.textContent = text;
  els.repairStatus.classList.toggle('error', isError);
}

function renderFixList(items) {
  els.fixList.replaceChildren();
  for (const item of items) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = item.text;
    name.title = item.text;
    li.append(name);
    if (item.note) {
      const note = document.createElement('span');
      note.className = 'muted';
      note.textContent = item.note;
      li.append(note);
    }
    els.fixList.append(li);
  }
}

/**
 * 写入会话库前的最后一道门：run() 只会在这个确认框的按钮里被调用。
 * 打开界面、扫描、换目录和迁入确认框都不会写入会话库。
 */
function openConfirm({ title, summary, items, goLabel, run }) {
  state.confirm = { run, busy: false };
  els.fixTitle.textContent = title;
  els.fixSummary.textContent = summary;
  els.fixError.hidden = true;
  els.fixGo.textContent = goLabel;
  els.fixGo.disabled = false;
  els.fixCancel.disabled = false;
  renderFixList(items);
  if (!els.fixDialog.open) els.fixDialog.showModal();
}

async function confirmGo() {
  const job = state.confirm;
  if (!job || job.busy) return;
  job.busy = true;
  els.fixGo.disabled = true;
  els.fixCancel.disabled = true;
  els.fixError.hidden = true;
  try {
    await job.run();
    els.fixDialog.close();
    // 写完再只读地检查一遍：没写进去的行会重新列出来。
    void refreshProposals();
  } catch (error) {
    els.fixError.hidden = false;
    els.fixError.textContent = describe(error);
    els.fixGo.disabled = false;
    els.fixCancel.disabled = false;
  } finally {
    job.busy = false;
  }
}

/** 打开界面、扫描、换目录、迁入之后：只读地列出三类待写入内容，不写会话库。 */
async function refreshProposals() {
  await Promise.all([checkRepair(), checkRegroup(), checkRelocate()]);
}

function repairPending(proposal) {
  return proposal.titleChanged + proposal.originChanged;
}

function repairItems(proposal) {
  const items = [];
  for (const change of proposal.examples || []) {
    if (change.title !== null && change.title !== undefined) {
      items.push({ text: `${change.oldTitle ?? ''} → ${change.title}`, note: '标题' });
    }
    if (change.origin) {
      const from = change.oldOrigin ?? '（空）';
      items.push({ text: change.sessionId, note: `sessionOrigin：${from} → ${change.origin}` });
    }
  }
  const total = repairPending(proposal);
  if (total > items.length) {
    items.push({ text: `共 ${total} 处改动`, note: '只逐条列出前 20 条会话' });
  }
  return items;
}

function showRepair(proposal) {
  const pending = repairPending(proposal);
  els.repairApply.hidden = pending === 0;
  const head = state.written.repair;
  setRepairStatus(
    pending
      ? `${head}已检查 ${proposal.scanned} 条本插件导入的会话：${proposal.titleChanged} 条标题、${proposal.originChanged} 条 sessionOrigin 需要修复。点「应用标题修复」，在确认框里确认后才会写入。`
      : `${head}已检查 ${proposal.scanned} 条本插件导入的会话，没有需要修复的内容。`,
  );
}

/** 只读检查：列出待修复的标题与 sessionOrigin，不写会话库。 */
async function checkRepair() {
  if (repairing) return;
  repairing = true;
  els.repairApply.hidden = true;
  setRepairStatus('正在检查已导入会话…');
  try {
    const result = await api('/api/repair', { method: 'POST', body: {} });
    if (result.skipped) {
      state.proposals.repair = null;
      setRepairStatus('保存的扫描目录已不存在，已跳过检查；在上面重新选择一个目录后会自动重试。');
      return;
    }
    state.proposals.repair = result;
    showRepair(result);
  } catch (error) {
    state.proposals.repair = null;
    setRepairStatus(`检查失败：${describe(error)}`, true);
  } finally {
    repairing = false;
  }
}

/** 唯一的写入入口：只在确认框的按钮里被调用。只改标题与 sessionOrigin，不删行。 */
async function applyRepair() {
  const result = await api('/api/repair', { method: 'POST', body: { apply: true } });
  const titles = result.applied.titles;
  const origins = result.applied.origins;
  state.written.repair = `已写入：${titles} 条标题、${origins} 条 sessionOrigin。`;
  setRepairStatus(
    `${state.written.repair}完全退出并重新打开 MiniMax Code 后，任务列表显示新标题。`,
  );
  setStatus('已写入会话库；完全退出并重新打开 MiniMax Code 后生效。');
}

function askRepair() {
  const proposal = state.proposals.repair;
  if (!proposal || repairing || repairPending(proposal) === 0) return;
  openConfirm({
    title: '确认修复已导入会话',
    summary: `将改写 ${proposal.titleChanged} 条会话的标题、${proposal.originChanged} 条会话的 sessionOrigin。只改这两处，不删行，不改消息内容。`,
    items: repairItems(proposal),
    goLabel: '确认写入',
    run: applyRepair,
  });
}

async function runScan(options = {}) {
  if (scanning) return false;
  scanning = true;
  state.written = { repair: '', regroup: '', relocate: '' };
  const wanted = options.scanDir ?? state.scanDir;
  els.scan.disabled = true;
  els.dirUse.disabled = true;
  els.dirRefresh.disabled = true;
  els.dirSelect.disabled = true;
  if (!options.silent) setStatus('正在扫描本机 Cursor 转录…');
  try {
    const result = await api('/api/scan', { method: 'POST', body: { scanDir: wanted } });
    state.scanDir = result.scanDir || wanted || state.scanDir;
    setScan(result);
    saveView();
    if (!options.silent) {
      setStatus(
        result.total
          ? `扫描完成：共 ${result.total} 条，可迁入 ${(result.counts && result.counts.new) || 0} 条。`
          : `这个目录里没有找到转录：${state.scanDir}`,
      );
    }
    void refreshProposals();
    return true;
  } catch (error) {
    setStatus(`扫描失败：${describe(error)}`, true);
    return false;
  } finally {
    scanning = false;
    els.scan.disabled = false;
    els.dirUse.disabled = false;
    els.dirRefresh.disabled = false;
    els.dirSelect.disabled = !state.dirs.length;
  }
}

async function refreshAfterChange() {
  // 迁入或撤销之后重新扫描当前目录（只读），并刷新待写入内容；不写会话库。
  const ok = await runScan({ silent: true });
  if (!ok) void refreshProposals();
}

function renderDialogList(sessions) {
  els.dialogList.replaceChildren();
  for (const entry of sessions) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = entry.title || entry.sourceId || entry.sourcePath || '';
    name.title = entry.sourcePath || '';
    li.append(name);
    if (entry.error) {
      const note = document.createElement('span');
      note.className = 'muted';
      note.textContent = entry.error;
      li.append(note);
    }
    li.append(badge(entry.status));
    els.dialogList.append(li);
  }
}

function showDialogError(error) {
  els.dialogError.hidden = false;
  els.dialogError.textContent = describe(error);
}

function showDialog() {
  const plan = state.plan;
  const ready = plan.sessions.filter((entry) => entry.status === 'ready').length;
  const skipped = plan.sessions.length - ready;
  els.dialogSummary.textContent = ready
    ? `将迁入 ${ready} 条会话到 MiniMax Code。${skipped ? `另有 ${skipped} 条不会写入。` : ''}`
    : '选中的会话都已导入或不可迁入，没有可写入的内容。';
  els.dialogWorkspace.textContent = plan.workspace || (state.scan && state.scan.workspace) || '';
  els.dialogMode.textContent =
    '每条会话写入它原来的工程目录；原目录已不在磁盘上的写入它最深的现存上级目录；都找不到的才写入上面的目录。只写入 MiniMax Code 数据目录，每批 10 条，每批保留一份撤销记录。';
  els.dialogError.hidden = true;
  els.dialogProgress.hidden = true;
  els.dialogBar.style.width = '0%';
  els.dialogUndo.hidden = true;
  els.dialogUndo.disabled = false;
  els.dialogUndo.dataset.force = '';
  els.dialogUndo.textContent = '撤销本次导入';
  els.dialogGo.hidden = false;
  els.dialogGo.disabled = ready === 0;
  els.dialogGo.textContent = '确认迁入';
  els.dialogCancel.textContent = '取消';
  els.dialogCancel.disabled = false;
  renderDialogList(plan.sessions);
  if (!els.dialog.open) els.dialog.showModal();
}

async function openPlan() {
  if (!state.selected.size) return;
  els.import.disabled = true;
  setStatus('正在生成预览…');
  try {
    const plan = await api('/api/plan', { method: 'POST', body: { paths: [...state.selected] } });
    state.plan = {
      planId: plan.planId,
      workspace: plan.workspace,
      sessions: plan.sessions,
      phase: 'planned',
    };
    showDialog();
    setStatus('');
  } catch (error) {
    setStatus(`预览失败：${describe(error)}`, true);
  } finally {
    els.import.disabled = state.selected.size === 0;
  }
}

function finishDialog(progress) {
  const plan = state.plan;
  els.dialogProgress.hidden = false;
  els.dialogCancel.disabled = false;
  els.dialogCancel.textContent = '关闭';
  els.dialogGo.hidden = true;
  if (progress.status === 'planned') {
    els.dialogGo.hidden = false;
    els.dialogGo.disabled = false;
    plan.phase = 'planned';
    showDialogError(new Error('写入没有开始，请重试'));
    return;
  }
  if (progress.status === 'failed') {
    showDialogError(new Error(progress.error || '写入失败'));
    return;
  }
  const imported = plan.sessions.filter((entry) => entry.status === 'imported').length;
  const failed = plan.sessions.filter(
    (entry) => entry.status === 'failed' || entry.status === 'incompatible',
  ).length;
  if (progress.status === 'undone') {
    els.dialogSummary.textContent = '已撤销本次导入。';
    els.dialogUndo.hidden = true;
    setStatus('已撤销本次导入。');
  } else {
    els.dialogSummary.textContent = `写入完成：成功 ${imported} 条${failed ? `，未写入 ${failed} 条` : ''}。`;
    els.dialogUndo.hidden = imported === 0;
    setStatus('写入完成，可以到任务列表里查看。');
  }
  void refreshAfterChange();
}

function poll() {
  clearTimeout(state.timer);
  state.timer = setTimeout(async () => {
    if (!state.plan) return;
    try {
      const progress = await api('/api/progress?planId=' + encodeURIComponent(state.plan.planId));
      if (!state.plan) return;
      if (Array.isArray(progress.sessions) && progress.sessions.length) {
        state.plan.sessions = progress.sessions;
        renderDialogList(progress.sessions);
      }
      const total = progress.total || state.plan.sessions.length || 1;
      const done = Math.min(progress.done ?? 0, total);
      els.dialogBar.style.width = Math.round((done / total) * 100) + '%';
      if (progress.status === 'running') {
        els.dialogSummary.textContent = `正在写入：${done} / ${total}`;
        poll();
        return;
      }
      state.plan.phase = 'finished';
      finishDialog(progress);
    } catch (error) {
      showDialogError(error);
    }
  }, 1000);
}

async function startApply() {
  const plan = state.plan;
  if (!plan || plan.phase !== 'planned') return;
  els.dialogGo.disabled = true;
  els.dialogCancel.disabled = true;
  els.dialogError.hidden = true;
  els.dialogProgress.hidden = false;
  els.dialogBar.style.width = '0%';
  try {
    await api('/api/apply', { method: 'POST', body: { planId: plan.planId } });
    plan.phase = 'running';
    els.dialogSummary.textContent = '正在写入…';
    poll();
  } catch (error) {
    showDialogError(error);
    els.dialogGo.disabled = false;
    els.dialogCancel.disabled = false;
  }
}

async function undoImport(force) {
  const plan = state.plan;
  if (!plan) return;
  els.dialogUndo.disabled = true;
  try {
    await api('/api/undo', { method: 'POST', body: { planId: plan.planId, force } });
    els.dialogUndo.hidden = true;
    els.dialogSummary.textContent = '已撤销本次导入。';
    els.dialogError.hidden = true;
    setStatus('已撤销本次导入。');
    void refreshAfterChange();
  } catch (error) {
    if (error.refused && !force) {
      els.dialogUndo.dataset.force = 'force';
      els.dialogUndo.textContent = '仍然撤销';
    }
    showDialogError(error);
  } finally {
    els.dialogUndo.disabled = false;
  }
}

function setRelocateStatus(text, isError = false) {
  els.relocateStatus.textContent = text;
  els.relocateStatus.classList.toggle('error', isError);
}

const KEPT_REASON = {
  unmounted: '所在卷没挂载',
  pinned: '已置顶',
  'extra-data': '附加数据读不出来',
};

function keptTail(folders) {
  const kept = Array.isArray(folders) ? folders.length : 0;
  return kept
    ? `另有 ${kept} 个失效目录的项目文件夹保持原样（所在卷没挂载、已置顶或附加数据读不出来）。`
    : '';
}

/** 待写入的内容，一项一句；没有待写入的内容时是空数组。 */
function relocateParts(proposal) {
  const parts = [];
  if (proposal.movable) parts.push(`${proposal.movable} 条会话要改到真实存在的目录`);
  if (proposal.projects) parts.push(`${proposal.projects} 个项目文件夹要改到真实存在的目录`);
  if (proposal.folds) parts.push(`${proposal.folds} 组站在同一个目录上的项目文件夹要合成一个`);
  if (proposal.removable) parts.push(`${proposal.removable} 个空的项目文件夹要删除`);
  if (proposal.clearable) parts.push(`${proposal.clearable} 个失效目录的项目文件夹要移出任务列表`);
  return parts;
}

function relocateSummary(proposal) {
  const parts = [];
  if (proposal.movable) parts.push(`改写 ${proposal.movable} 条会话的工作目录`);
  if (proposal.projects) parts.push(`改写 ${proposal.projects} 个项目文件夹的工作目录`);
  if (proposal.folds) parts.push(`把 ${proposal.folds} 组站在同一个目录上的项目文件夹合成一个`);
  if (proposal.removable) parts.push(`删除 ${proposal.removable} 个空的项目文件夹`);
  if (proposal.clearable) parts.push(`把 ${proposal.clearable} 个失效目录的项目文件夹移出任务列表`);
  return `将${parts.join('，')}。这些改动只针对本插件自己导入的会话和自己创建的项目文件夹；不删会话行，不改消息内容。`;
}

function relocateItems(proposal) {
  const items = [];
  const examples = proposal.examples || [];
  for (const entry of examples) {
    const from = entry.oldProjectWorkspace || entry.oldWorkspace;
    const to = entry.projectWorkspace || entry.workspace;
    items.push({ text: `${from} → ${to}`, note: '会话' });
  }
  if ((proposal.movable || 0) > examples.length) {
    items.push({ text: `共 ${proposal.movable} 条会话`, note: '只逐条列出前 20 条' });
  }
  for (const change of proposal.projectExamples || []) {
    items.push({ text: `${change.oldWorkspace} → ${change.workspace}`, note: '项目文件夹' });
  }
  for (const fold of proposal.foldExamples || []) {
    items.push({ text: fold.workspace, note: `保留，合并 ${fold.dropped.length} 个文件夹` });
  }
  for (const item of proposal.removeExamples || []) {
    items.push({ text: item.workspace, note: '删除空的项目文件夹' });
  }
  for (const item of proposal.clearExamples || []) {
    const note = item.ambiguous ? '移出任务列表（多个卷上都有同名目录）' : '移出任务列表';
    items.push({ text: item.workspace, note });
  }
  for (const item of proposal.keptFolders || []) {
    const reason = KEPT_REASON[item.reason] || item.reason;
    items.push({ text: item.workspace, note: `保持原样：${reason}` });
  }
  for (const note of proposal.unresolved || []) {
    // 这个路径上的文件夹已经在上面写明会怎么处理；这里只报留在原处的会话。
    if (!note.sessions) continue;
    const why = note.ambiguous ? '在多个卷上都有同名目录' : '找不到等价目录';
    items.push({ text: note.path, note: `保持原样：${note.sessions} 条会话${why}` });
  }
  return items;
}

function showRelocate(proposal) {
  const parts = relocateParts(proposal);
  els.relocateApply.hidden = parts.length === 0;
  const head = state.written.relocate;
  const tail = keptTail(proposal.keptFolders);
  setRelocateStatus(
    parts.length
      ? `${head}已检查 ${proposal.scanned} 条会话：${parts.join('，')}。点「应用路径修复」，在确认框里确认后才会写入。${tail}`
      : `${head}已检查 ${proposal.scanned} 条会话，没有需要改写的失效路径。${tail}`,
  );
}

/** 只读检查：列出待改写的失效路径与待处理的项目文件夹，不写会话库。 */
async function checkRelocate() {
  if (relocating) return;
  relocating = true;
  els.relocateApply.hidden = true;
  setRelocateStatus('正在检查失效的工作目录…');
  try {
    const result = await api('/api/relocate', { method: 'POST', body: {} });
    state.proposals.relocate = result;
    showRelocate(result);
  } catch (error) {
    state.proposals.relocate = null;
    setRelocateStatus(`检查失败：${describe(error)}`, true);
  } finally {
    relocating = false;
  }
}

/** 唯一的写入入口：只在确认框的按钮里被调用；写入后保留一份回滚记录。 */
async function applyRelocate() {
  const result = await api('/api/relocate', { method: 'POST', body: { apply: true } });
  const applied = result.applied || {};
  const moved =
    (applied.sessions || 0) +
    (applied.projects || 0) +
    (applied.removedProjects || 0) +
    (applied.hiddenProjects || 0);
  // 只在真的改动了行时才换回滚记录，和服务端保持一致。
  if (moved > 0 && result.rollback) state.relocate = { rollback: result.rollback };
  els.relocateUndo.hidden = !state.relocate;
  const parts = [];
  if (applied.sessions) parts.push(`${applied.sessions} 条会话改到真实存在的目录`);
  if (applied.projects) parts.push(`${applied.projects} 个项目文件夹改到真实存在的目录`);
  if (applied.removedProjects) parts.push(`删除 ${applied.removedProjects} 个空的项目文件夹`);
  if (applied.hiddenProjects) {
    const ambiguous = applied.hiddenAmbiguous
      ? `（其中 ${applied.hiddenAmbiguous} 个在多个卷上都有同名目录）`
      : '';
    parts.push(`清除 ${applied.hiddenProjects} 个失效目录的项目文件夹${ambiguous}`);
  }
  state.written.relocate = moved ? `已写入：${parts.join('，')}。` : '已写入：没有任何行被改动。';
  setRelocateStatus(
    `${state.written.relocate}完全退出并重新打开 MiniMax Code 后，任务列表不再显示已删除。${keptTail(result.keptFolders)}`,
  );
  if (moved) setStatus('已写入会话库；完全退出并重新打开 MiniMax Code 后生效。');
}

function askRelocate() {
  const proposal = state.proposals.relocate;
  if (!proposal || relocating || relocateParts(proposal).length === 0) return;
  openConfirm({
    title: '确认修复失效的工作目录',
    summary: relocateSummary(proposal),
    items: relocateItems(proposal),
    goLabel: '确认写入',
    run: applyRelocate,
  });
}

async function undoRelocate() {
  const result = await api('/api/relocate', { method: 'POST', body: { restore: true } });
  state.relocate = null;
  els.relocateUndo.hidden = true;
  const folders = [];
  if (result.foldersRestored) folders.push(`恢复 ${result.foldersRestored} 个被删除的空文件夹`);
  if (result.foldersShown) folders.push(`重新显示 ${result.foldersShown} 个被清除的文件夹`);
  const extra = folders.length ? `，并${folders.join('、')}` : '';
  state.written.relocate = `已撤销上次路径修复：${result.restored} 条会话、${result.projectsRestored} 个项目文件夹放回原来的目录${extra}。`;
  setRelocateStatus(`${state.written.relocate}完全退出并重新打开 MiniMax Code 后生效。`);
  setStatus('已撤销上次路径修复；完全退出并重新打开 MiniMax Code 后生效。');
}

function askUndoRelocate() {
  if (relocating) return;
  openConfirm({
    title: '确认撤销上次路径修复',
    summary:
      '将按回滚记录把上次路径修复改动的会话与项目文件夹放回原样：被删除的空文件夹会恢复，被移出任务列表的文件夹会重新显示。不删会话行。',
    items: [{ text: '按回滚记录还原', note: '撤销' }],
    goLabel: '确认撤销',
    run: undoRelocate,
  });
}

function setRegroupStatus(text, isError = false) {
  els.regroupStatus.textContent = text;
  els.regroupStatus.classList.toggle('error', isError);
}

function regroupItems(proposal) {
  const items = (proposal.groups || []).map((group) => ({
    text: group.workspace,
    note: `${group.count} 条会话`,
  }));
  if (proposal.unresolved) {
    items.push({
      text: `${proposal.unresolved} 条会话找不到唯一确定的原工程目录`,
      note: '保持原样',
    });
  }
  return items;
}

function showRegroup(proposal) {
  els.regroupApply.hidden = proposal.movable === 0;
  const head = state.written.regroup;
  setRegroupStatus(
    proposal.movable
      ? `${head}已检查 ${proposal.scanned} 条本插件导入的会话：${proposal.movable} 条可以改到它们原来的工程目录（${proposal.groups.length} 个目录）。点「应用分组」，在确认框里确认后才会写入。`
      : `${head}已检查 ${proposal.scanned} 条本插件导入的会话，没有需要分组的内容。`,
  );
}

/** 只读检查：列出可以改到原工程目录的已导入会话，不写会话库。 */
async function checkRegroup() {
  if (regrouping) return;
  regrouping = true;
  els.regroupApply.hidden = true;
  setRegroupStatus('正在检查已导入会话的工程目录…');
  try {
    const result = await api('/api/regroup', { method: 'POST', body: {} });
    if (result.skipped) {
      state.proposals.regroup = null;
      setRegroupStatus('保存的扫描目录已不存在，已跳过检查；在上面重新选择一个目录后会自动重试。');
      return;
    }
    state.proposals.regroup = result;
    showRegroup(result);
  } catch (error) {
    state.proposals.regroup = null;
    setRegroupStatus(`检查失败：${describe(error)}`, true);
  } finally {
    regrouping = false;
  }
}

/** 唯一的写入入口：只在确认框的按钮里被调用；写入后保留一份回滚记录。 */
async function applyRegroup() {
  const result = await api('/api/regroup', { method: 'POST', body: { apply: true } });
  const moved = result.applied.moved;
  // 只在真的改动了行时才换回滚记录，和服务端保持一致。
  if (moved > 0 && result.rollback) state.regroup = { rollback: result.rollback };
  els.regroupUndo.hidden = !state.regroup;
  state.written.regroup = `已写入：${moved} 条会话改到 ${result.groups.length} 个原工程目录。`;
  setRegroupStatus(
    `${state.written.regroup}完全退出并重新打开 MiniMax Code 后，任务列表按工程分文件夹。`,
  );
  if (moved) setStatus('已写入会话库；完全退出并重新打开 MiniMax Code 后生效。');
}

function askRegroup() {
  const proposal = state.proposals.regroup;
  if (!proposal || regrouping || proposal.movable === 0) return;
  openConfirm({
    title: '确认按原工程分组',
    summary: `将把 ${proposal.movable} 条本插件导入的会话改到 ${proposal.groups.length} 个原工程目录。只改工作目录归属，不删行，不改消息内容。`,
    items: regroupItems(proposal),
    goLabel: '确认写入',
    run: applyRegroup,
  });
}

async function undoRegroup() {
  const result = await api('/api/regroup', { method: 'POST', body: { restore: true } });
  state.regroup = null;
  els.regroupUndo.hidden = true;
  const dropped = result.droppedProjects
    ? `，并移除了 ${result.droppedProjects} 个空的项目文件夹`
    : '';
  state.written.regroup = `已撤销上次分组：${result.restored} 条会话放回原来的目录${dropped}。`;
  setRegroupStatus(`${state.written.regroup}完全退出并重新打开 MiniMax Code 后生效。`);
  setStatus('已撤销上次分组；完全退出并重新打开 MiniMax Code 后生效。');
}

function askUndoRegroup() {
  if (regrouping) return;
  openConfirm({
    title: '确认撤销上次分组',
    summary:
      '将按回滚记录把上次分组改动的会话放回原来的工作目录，并移除因此留下的空项目文件夹。不删会话行。',
    items: [{ text: '按回滚记录还原', note: '撤销' }],
    goLabel: '确认撤销',
    run: undoRegroup,
  });
}

async function restore() {
  const dirs = await loadDirs();
  try {
    const info = await api('/api/state');
    if (!state.scanDir && info.scanDir) state.scanDir = info.scanDir;
    els.workspace.textContent = (dirs && dirs.workspace) || info.workspace || '扫描后显示';
    state.regroup = info.regroup ?? null;
    state.relocate = info.relocate ?? null;
    els.regroupUndo.hidden = !state.regroup;
    els.relocateUndo.hidden = !state.relocate;
    renderDirs();
    if (info.scan && (!info.scan.scanDir || info.scan.scanDir === state.scanDir)) {
      setScan(info.scan);
      applyView(loadView());
      setStatus('显示的是上次扫描结果；点「扫描本机 Cursor 会话」刷新。');
    } else if (info.scan) {
      setStatus('上次的扫描结果来自另一个目录，请重新扫描。');
    }
  } catch {
    // 没有可恢复的状态。
  }
  await refreshProposals();
  if (hasStaleTitles()) {
    // 上次扫描是旧版本留下的，标题还带标记：重新扫描一次（只读）。
    await runScan();
  }
}

els.scan.addEventListener('click', () => {
  void runScan();
});
els.dirSelect.addEventListener('change', () => {
  void useDir(els.dirSelect.value);
});
els.dirUse.addEventListener('click', () => {
  void useDir(els.dirInput.value);
});
els.dirInput.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  void useDir(els.dirInput.value);
});
els.dirRefresh.addEventListener('click', () => {
  void loadDirs();
});
els.selectAll.addEventListener('change', () => {
  const selectable = visibleEntries().filter((entry) => entry.status === 'new');
  for (const entry of selectable) {
    if (els.selectAll.checked) state.selected.add(entry.sourcePath);
    else state.selected.delete(entry.sourcePath);
  }
  renderRows();
  saveView();
});
els.search.addEventListener('input', () => {
  renderRows();
  saveView();
});
els.filter.addEventListener('change', () => {
  renderRows();
  saveView();
});
els.import.addEventListener('click', openPlan);
els.repairApply.addEventListener('click', askRepair);
els.regroupApply.addEventListener('click', askRegroup);
els.relocateApply.addEventListener('click', askRelocate);
els.regroupUndo.addEventListener('click', askUndoRegroup);
els.relocateUndo.addEventListener('click', askUndoRelocate);
els.fixGo.addEventListener('click', () => {
  void confirmGo();
});
els.fixCancel.addEventListener('click', () => {
  els.fixDialog.close();
});
els.fixDialog.addEventListener('cancel', (event) => {
  if (state.confirm && state.confirm.busy) event.preventDefault();
});
els.fixDialog.addEventListener('close', () => {
  state.confirm = null;
});
els.dialogGo.addEventListener('click', startApply);
els.dialogUndo.addEventListener('click', () => {
  undoImport(els.dialogUndo.dataset.force === 'force');
});
els.dialogCancel.addEventListener('click', () => {
  if (state.plan && state.plan.phase === 'running') return;
  els.dialog.close();
});
els.dialog.addEventListener('cancel', (event) => {
  if (state.plan && state.plan.phase === 'running') event.preventDefault();
});
els.dialog.addEventListener('close', () => {
  clearTimeout(state.timer);
  state.plan = null;
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') saveView();
});

restore();
