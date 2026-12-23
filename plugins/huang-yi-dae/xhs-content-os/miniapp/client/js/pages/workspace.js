import { $, createEl, draftKey, errorText, makeButton, readDraftRecord, stageLabels, state, statusLabels, workspaceLabels, workspaceOrder, writeDraft, writeDraftRecord } from '../core/state.js';
import { fetchWithRecovery } from '../core/api.js';
import { askDraftConflict } from '../core/conflict-dialog.js';
import { setAnimatedText } from '../core/motion.js';
import { setBreadcrumb, showToast, updateGlobalSaveState } from '../core/ui.js';
import { canSyncDashboardContext, loadItems, render, renderFocus } from './home.js';
import { openDetail } from './detail.js';
import { navigate, showView } from '../core/router.js';

export function workspaceFiles(payload) {
  const files = payload.files && typeof payload.files === 'object' ? payload.files : {};
  const names = [...workspaceOrder.filter((name) => Object.prototype.hasOwnProperty.call(files, name)), ...Object.keys(files).filter((name) => !workspaceOrder.includes(name)).sort()];
  return names.map((name) => [name, String(files[name] ?? '')]);
}

export function updateWorkspaceSaveState() {
  const count = state.dirtyFiles.size;
  const saving = state.savingFiles.size > 0;
  setAnimatedText($('workspace-save-state'), saving ? '正在保存…' : count ? `${count} 个文件有未保存修改` : '所有更改已保存', true);
  $('save-all').disabled = count === 0 || saving;
  $('save-all').textContent = saving ? '正在保存…' : '保存全部';
  updateGlobalSaveState();
}

function workspaceEditor(file) {
  return document.querySelector(`[data-editor-file="${CSS.escape(file)}"]`);
}

function isCurrentWorkspace(itemId, routeToken) {
  return state.currentItem?.item_id === itemId && state.routeToken === routeToken;
}

async function copyWorkspaceConflict(itemId, file, content, sourceHash) {
  const response = await fetchWithRecovery(`/api/items/${encodeURIComponent(itemId)}/conflict-copy`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind: 'workspace-file', file, content, sourceHash }),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
  return payload.copy;
}

function applyWorkspaceExternal(itemId, file, content, baseHash, routeToken) {
  if (!isCurrentWorkspace(itemId, routeToken)) return;
  const value = content === null ? '' : content;
  state.workspaceBaselines[file] = { exists: content !== null, hash: baseHash, size: value.length, mtimeMs: 0 };
  state.workspaceSavedContents[file] = value;
  if (state.workspace?.files) {
    if (content === null) delete state.workspace.files[file];
    else state.workspace.files[file] = value;
  }
  const editor = workspaceEditor(file);
  if (editor) {
    editor.value = value;
    editor.classList.remove('dirty');
  }
  state.dirtyFiles.delete(file);
  writeDraft(draftKey('workspace', itemId, file), null);
  updateWorkspaceSaveState();
  showToast(content === null ? '磁盘文件已不存在，已清除本地恢复稿' : '已采用磁盘最新内容');
}

async function resolveWorkspaceConflict(itemId, file, conflict, routeToken) {
  const choice = await askDraftConflict(conflict);
  if (!isCurrentWorkspace(itemId, routeToken)) return { done: true, stop: true };
  if (choice === 'cancel') return { done: true, stop: true };
  if (choice === 'use-external') {
    applyWorkspaceExternal(itemId, file, conflict.externalContent, conflict.externalHash, routeToken);
    return { done: true, stop: false };
  }
  if (choice === 'save-copy') {
    const copy = await copyWorkspaceConflict(itemId, file, conflict.localContent, conflict.baselineHash);
    if (!isCurrentWorkspace(itemId, routeToken)) return { done: true, stop: true };
    showToast(`本地稿已另存为 ${copy.path}`);
    return { done: true, stop: true };
  }
  return { retry: true, baseHash: conflict.externalHash, baseContent: conflict.externalContent || '' };
}

async function resolveRecoveredWorkspaceConflicts(itemId) {
  const routeToken = state.routeToken;
  const queue = state.workspaceRecoveredConflicts || [];
  while (queue.length && isCurrentWorkspace(itemId, routeToken)) {
    const entry = queue.shift();
    const result = await resolveWorkspaceConflict(itemId, entry.file, entry.conflict, routeToken);
    if (!isCurrentWorkspace(itemId, routeToken)) return;
    if (result.retry) {
      state.workspaceBaselines[entry.file] = { exists: entry.conflict.externalContent !== null, hash: entry.conflict.externalHash, size: 0, mtimeMs: 0 };
      state.workspaceSavedContents[entry.file] = entry.conflict.externalContent || '';
      writeDraftRecord(draftKey('workspace', itemId, entry.file), entry.conflict.localContent, entry.conflict.externalHash, entry.conflict.externalContent || '');
      showToast('已保留本地草稿，请点击保存写入');
    }
    if (result.stop) break;
  }
}

export async function loadWorkspace(itemId, token = null) {
  const response = await fetchWithRecovery(`/api/items/${encodeURIComponent(itemId)}/workspace`, { cache: 'no-store' });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
  const item = state.items.find((entry) => entry.item_id === itemId) || (await (await fetchWithRecovery(`/api/items/${encodeURIComponent(itemId)}`, { cache: 'no-store' })).json()).item;
  if (token !== null && token !== state.routeToken) return false;
  if (!item) throw new Error('未找到条目');
  state.currentItem = item;
  state.workspace = payload;
  state.workspaceBaselines = { ...(payload.baselines || {}) };
  state.workspaceSavedContents = {};
  state.workspaceRecoveredConflicts = [];
  state.dirtyFiles.clear();
  state.savingFiles.clear();
  $('workspace-title').textContent = item.title;
  $('workspace-status').textContent = `${statusLabels[item.status] || item.status}${item.stage ? ` — ${stageLabels[item.stage] || item.stage}` : ''}`;
  $('workspace-video').textContent = item.content_format === 'video' ? '进入视频脚本' : '转为视频脚本';
  const grid = $('workspace-grid');
  grid.replaceChildren();
  const entries = workspaceFiles(payload);
  for (const file of workspaceOrder) {
    if (!entries.some(([name]) => name === file) && (await readDraftRecord(draftKey('workspace', itemId, file))) !== null) {
      entries.push([file, '']);
    }
  }
  for (const [file, savedContent] of entries) {
    state.workspaceSavedContents[file] = savedContent;
    const baseline = payload.baselines?.[file] || { exists: true, hash: null, size: savedContent.length, mtimeMs: 0 };
    const draft = await readDraftRecord(draftKey('workspace', itemId, file));
    const content = draft !== null ? draft.content : savedContent;
    if (draft !== null && draft.content !== savedContent) {
      state.dirtyFiles.add(file);
      if (draft.legacy || draft.baseHash !== baseline.hash) {
        state.workspaceRecoveredConflicts.push({
          file,
          conflict: {
            target: `20_Projects/${itemId}/${file}`,
            baselineHash: draft.baseHash,
            externalHash: baseline.hash,
            baselineContent: draft.baseContent,
            localContent: draft.content,
            externalContent: baseline.exists ? savedContent : null,
          },
        });
      }
    }
    const panel = createEl('section', 'workspace-panel');
    const head = createEl('div', 'workspace-panel-head');
    head.appendChild(createEl('h2', '', workspaceLabels[file] || file));
    head.appendChild(createEl('span', '', file));
    const save = makeButton('保存', 'button', { saveFile: file });
    head.appendChild(save);
    const editor = createEl('textarea', 'editor');
    editor.dataset.editorFile = file;
    editor.value = content;
    editor.classList.toggle('dirty', state.dirtyFiles.has(file));
    editor.setAttribute('aria-label', `${workspaceLabels[file] || file}编辑器`);
    editor.addEventListener('input', () => {
      if (!isCurrentWorkspace(itemId, state.routeToken)) return;
      const currentSaved = state.workspaceSavedContents[file] ?? '';
      if (editor.value === currentSaved) {
        state.dirtyFiles.delete(file);
        writeDraft(draftKey('workspace', itemId, file), null);
      } else {
        state.dirtyFiles.add(file);
        writeDraftRecord(draftKey('workspace', itemId, file), editor.value, state.workspaceBaselines[file]?.hash || null, currentSaved);
      }
      editor.classList.toggle('dirty', state.dirtyFiles.has(file));
      updateWorkspaceSaveState();
    });
    panel.append(head, editor);
    grid.appendChild(panel);
  }
  updateWorkspaceSaveState();
  setBreadcrumb(item.title);
  showView('workspace');
  const params = new URLSearchParams(window.location.search);
  const requestedFile = params.get('file');
  const requestedLine = Math.max(1, Number(params.get('line')) || 1);
  if (requestedFile) {
    const target = workspaceEditor(requestedFile);
    if (target) {
      target.focus();
      const lines = target.value.split('\n');
      const offset = lines.slice(0, requestedLine - 1).join('\n').length + (requestedLine > 1 ? 1 : 0);
      target.setSelectionRange(offset, offset);
      target.scrollIntoView({ block: 'center' });
    }
  }
  if (state.workspaceRecoveredConflicts.length) void resolveRecoveredWorkspaceConflicts(itemId);
}

export async function activateItem(itemId, goWorkspace = true) {
  if (!itemId || state.activating) return false;
  const item = state.items.find((entry) => entry.item_id === itemId);
  if (item?.status === 'archived') {
    showToast('已归档条目不能激活，可先改回其他状态再制作。', true);
    return false;
  }
  state.focusItemId = itemId;
  state.activating = true;
  if (canSyncDashboardContext()) renderFocus();
  try {
    const response = await fetchWithRecovery(`/api/items/${encodeURIComponent(itemId)}/activate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
    await loadItems();
    if (goWorkspace) navigate(`/items/${encodeURIComponent(itemId)}/workspace`);
    else showToast('已移入正在做 — research');
    return true;
  } catch (error) {
    showToast(`操作失败：${errorText(error)}`, true);
    return false;
  } finally {
    state.activating = false;
    if (canSyncDashboardContext()) renderFocus();
  }
}

export async function makeItem(itemId) {
  const item = state.items.find((entry) => entry.item_id === itemId) || state.currentItem;
  if (!item || item.status === 'archived') return;
  state.focusItemId = itemId;
  if (item.kind === 'idea' && ['inbox', 'someday'].includes(item.status)) await activateItem(itemId, true);
  else if (item.status === 'active') navigate(`/items/${encodeURIComponent(itemId)}/workspace`);
  else navigate(`/items/${encodeURIComponent(itemId)}`);
}

export async function saveWorkspaceFile(file) {
  if (!state.currentItem) return false;
  const itemId = state.currentItem.item_id;
  const routeToken = state.routeToken;
  const saveKey = itemId + ':' + file;
  if (state.savingFiles.has(saveKey)) return false;
  const editor = workspaceEditor(file);
  if (!editor) return false;
  const contentSnapshot = editor.value;
  const baseline = state.workspaceBaselines?.[file];
  if (!baseline) {
    showToast('保存基线缺失，请刷新工作区后重试。', true);
    return false;
  }
  let baseHash = baseline.hash;
  let baseContent = state.workspaceSavedContents?.[file] ?? '';
  const saveToken = {};
  state.savingFiles.set(saveKey, saveToken);
  updateWorkspaceSaveState();
  try {
    let response = await fetchWithRecovery(`/api/items/${encodeURIComponent(itemId)}/workspace/${encodeURIComponent(file)}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: contentSnapshot, baseHash, baseContent }),
    });
    let payload = await response.json();
    if (response.status === 409 && payload.error === 'draft_conflict') {
      const resolved = await resolveWorkspaceConflict(itemId, file, payload.conflict, routeToken);
      if (!isCurrentWorkspace(itemId, routeToken)) return true;
      if (resolved.done) return !resolved.stop;
      baseHash = resolved.baseHash;
      baseContent = resolved.baseContent;
      response = await fetchWithRecovery(`/api/items/${encodeURIComponent(itemId)}/workspace/${encodeURIComponent(file)}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: contentSnapshot, baseHash, baseContent }),
      });
      payload = await response.json();
    }
    if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
    if (!isCurrentWorkspace(itemId, routeToken)) return true;
    state.workspaceBaselines[file] = { exists: true, hash: payload.baseHash, size: contentSnapshot.length, mtimeMs: 0 };
    state.workspaceSavedContents[file] = contentSnapshot;
    if (state.workspace?.files) state.workspace.files[file] = contentSnapshot;
    if (state.currentItem?.item_id === itemId && editor.value === contentSnapshot) {
      state.dirtyFiles.delete(file);
      writeDraft(draftKey('workspace', itemId, file), null);
      editor.classList.remove('dirty');
    } else if (state.currentItem?.item_id === itemId) {
      writeDraftRecord(draftKey('workspace', itemId, file), editor.value, payload.baseHash, contentSnapshot);
    }
    if (isCurrentWorkspace(itemId, routeToken)) showToast(`已保存 ${workspaceLabels[file] || file}`);
    return true;
  } catch (error) {
    if (isCurrentWorkspace(itemId, routeToken)) showToast(`保存失败：${errorText(error)}`, true);
    return false;
  } finally {
    if (state.savingFiles.get(saveKey) === saveToken) state.savingFiles.delete(saveKey);
    updateWorkspaceSaveState();
  }
}

export async function saveAllWorkspaceFiles() {
  const itemId = state.currentItem?.item_id;
  const routeToken = state.routeToken;
  const files = [...state.dirtyFiles];
  for (const file of files) {
    if (!isCurrentWorkspace(itemId, routeToken)) break;
    const ok = await saveWorkspaceFile(file);
    if (!ok) break;
  }
}
