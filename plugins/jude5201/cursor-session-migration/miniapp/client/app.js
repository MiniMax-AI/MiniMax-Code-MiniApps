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
  regroupStatus: $('regroup-status'),
  regroupUndo: $('regroup-undo'),
  relocateStatus: $('relocate-status'),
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
};

const IDLE_HINT = '点「扫描本机 Cursor 会话」开始。打开这个界面不会自动导入任何会话，但会自动改写已导入会话和已失效的工作目录。';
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

/** 自动检查并修复已导入会话：只改标题与 sessionOrigin，不删行。 */
async function runAutoRepair() {
  if (repairing) return null;
  repairing = true;
  els.repairStatus.textContent = '正在自动检查已导入会话…';
  els.repairStatus.classList.remove('error');
  try {
    const result = await api('/api/repair', { method: 'POST', body: { apply: true } });
    if (result.skipped) {
      els.repairStatus.textContent =
        '保存的扫描目录已不存在，已跳过自动修复；在上面重新选择一个目录后会自动重试。';
      return null;
    }
    const changed = result.applied.titles + result.applied.origins;
    els.repairStatus.textContent = changed
      ? `已自动修复：${result.applied.titles} 条标题，${result.applied.origins} 条 sessionOrigin。完全退出并重新打开 MiniMax Code 后，任务列表显示新标题。`
      : `已自动检查 ${result.scanned} 条已导入会话，没有需要修复的内容。`;
    if (changed) setStatus('已自动修复已导入会话；完全退出并重新打开 MiniMax Code 后生效。');
    return result;
  } catch (error) {
    els.repairStatus.textContent = `自动修复失败：${describe(error)}`;
    els.repairStatus.classList.add('error');
    return null;
  } finally {
    repairing = false;
  }
}

async function runScan(options = {}) {
  if (scanning) return false;
  scanning = true;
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
    void runAutoRelocate();
    void runAutoRepair();
    void runAutoRegroup();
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
  // 写入或撤销后重新扫描当前目录（只读），再自动修复与分组。
  const ok = await runScan({ silent: true });
  if (!ok) {
    void runAutoRelocate();
    void runAutoRepair();
    void runAutoRegroup();
  }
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

/** 自动把本机已不存在的工作目录改到真实存在的等价目录；写入后保留一份回滚记录。 */
async function runAutoRelocate() {
  if (relocating) return null;
  relocating = true;
  els.relocateUndo.disabled = true;
  setRelocateStatus('正在自动检查失效的工作目录…');
  try {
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
    const kept = Array.isArray(result.keptFolders) ? result.keptFolders.length : 0;
    const tail = kept
      ? `另有 ${kept} 个失效目录的项目文件夹保留原样（所在卷没挂载、已置顶或附加数据读不出来）。`
      : '';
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
    setRelocateStatus(
      moved
        ? `已自动修复：${parts.join('，')}。完全退出并重新打开 MiniMax Code 后，任务列表不再显示已删除。${tail}`
        : `已自动检查 ${result.scanned} 条会话，没有需要改写的失效路径。${tail}`,
    );
    if (moved) setStatus('已自动修复失效的工作目录；完全退出并重新打开 MiniMax Code 后生效。');
    return result;
  } catch (error) {
    setRelocateStatus(`自动修复路径失败：${describe(error)}`, true);
    return null;
  } finally {
    relocating = false;
    els.relocateUndo.disabled = false;
  }
}

async function undoAutoRelocate() {
  if (relocating) return;
  relocating = true;
  els.relocateUndo.disabled = true;
  setRelocateStatus('正在撤销上次路径修复…');
  try {
    const result = await api('/api/relocate', { method: 'POST', body: { restore: true } });
    state.relocate = null;
    els.relocateUndo.hidden = true;
    const folders = [];
    if (result.foldersRestored) folders.push(`恢复 ${result.foldersRestored} 个被删除的空文件夹`);
    if (result.foldersShown) folders.push(`重新显示 ${result.foldersShown} 个被清除的文件夹`);
    const extra = folders.length ? `，并${folders.join('、')}` : '';
    setRelocateStatus(
      `已撤销上次路径修复：${result.restored} 条会话、${result.projectsRestored} 个项目文件夹放回原来的目录${extra}。完全退出并重新打开 MiniMax Code 后生效。`,
    );
  } catch (error) {
    setRelocateStatus(`撤销路径修复失败：${describe(error)}`, true);
  } finally {
    relocating = false;
    els.relocateUndo.disabled = false;
  }
}

function setRegroupStatus(text, isError = false) {
  els.regroupStatus.textContent = text;
  els.regroupStatus.classList.toggle('error', isError);
}

/** 自动按原工程分组：只改工作目录归属，不删行；写入后保留一份回滚记录。 */
async function runAutoRegroup() {
  if (regrouping) return null;
  regrouping = true;
  els.regroupUndo.disabled = true;
  setRegroupStatus('正在自动按原工程分组…');
  try {
    const result = await api('/api/regroup', { method: 'POST', body: { apply: true } });
    if (result.skipped) {
      setRegroupStatus(
        '保存的扫描目录已不存在，已跳过自动分组；在上面重新选择一个目录后会自动重试。',
      );
      return null;
    }
    const moved = result.applied.moved;
    if (result.rollback) state.regroup = { rollback: result.rollback };
    els.regroupUndo.hidden = !state.regroup;
    setRegroupStatus(
      moved
        ? `已自动分组：${moved} 条会话改到 ${result.groups.length} 个原工程目录。完全退出并重新打开 MiniMax Code 后，任务列表按工程分文件夹。`
        : `已自动检查 ${result.scanned} 条已导入会话，没有需要分组的内容。`,
    );
    if (moved) setStatus('已自动按原工程分组；完全退出并重新打开 MiniMax Code 后生效。');
    return result;
  } catch (error) {
    setRegroupStatus(`自动分组失败：${describe(error)}`, true);
    return null;
  } finally {
    regrouping = false;
    els.regroupUndo.disabled = false;
  }
}

async function undoAutoRegroup() {
  if (regrouping) return;
  regrouping = true;
  els.regroupUndo.disabled = true;
  setRegroupStatus('正在撤销上次分组…');
  try {
    const result = await api('/api/regroup', { method: 'POST', body: { restore: true } });
    state.regroup = null;
    const dropped = result.droppedProjects
      ? `，并移除了 ${result.droppedProjects} 个空的项目文件夹`
      : '';
    els.regroupUndo.hidden = true;
    setRegroupStatus(
      `已撤销上次分组：${result.restored} 条会话放回原来的目录${dropped}。完全退出并重新打开 MiniMax Code 后生效。`,
    );
  } catch (error) {
    setRegroupStatus(`撤销分组失败：${describe(error)}`, true);
  } finally {
    regrouping = false;
    els.regroupUndo.disabled = false;
  }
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
  await runAutoRelocate();
  await runAutoRepair();
  await runAutoRegroup();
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
els.regroupUndo.addEventListener('click', undoAutoRegroup);
els.relocateUndo.addEventListener('click', undoAutoRelocate);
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
