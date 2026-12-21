import { $, errorText, state, statusLabels } from '../core/state.js';
import { showToast } from '../core/ui.js';
import { navigate } from '../core/router.js';
import { activateItem } from '../pages/workspace.js';
import { captureExternalDrop } from '../pages/materials.js';
import { addIdeaToComposition } from '../pages/composition.js';

export function canDropOn(itemId, target) {
  const item = state.items.find((entry) => entry.item_id === itemId);
  if (!item || item.kind !== 'idea') return false;
  if (target === 'active') return item.status === 'inbox' || item.status === 'someday';
  if (target === 'workspace') return item.status === 'active' || item.status === 'inbox' || item.status === 'someday';
  if (target === 'composition') return item.status === 'inbox' || item.status === 'someday';
  return false;
}

export function invalidDragReason(itemId, target) {
  const item = state.items.find((entry) => entry.item_id === itemId);
  if (!item) return '未找到拖拽条目，请刷新后重试。';
  if (item.kind !== 'idea') return '只有选题可以拖拽，参考和案例请使用详情页。';
  if (item.status === 'archived') return '已归档条目不能拖拽激活；可查看详情，或先在详情页改为其他状态。';
  if (item.status === 'done' || item.status === 'dropped') return `${statusLabels[item.status] || item.status}的条目不能拖拽，状态未修改。`;
  if (target === 'active' && item.status === 'active') return '该条目已经在正在做中，可拖到工作区继续编辑。';
  return '该条目当前不能移入此目标，状态未修改。';
}

export function showDragStatus(item, target) {
  const action = target === 'active' ? '松开移入正在做' : '松开进入工作区';
  $('drag-status-text').textContent = `${item.title} — ${action}`;
  $('drag-status').hidden = false;
  document.body.classList.add('is-dragging');
}

export function clearDragUi() {
  $('drag-status').hidden = true;
  $('drag-status-text').textContent = '';
  document.body.classList.remove('is-dragging');
  document.querySelectorAll('.dragging, .drag-over').forEach((node) => node.classList.remove('dragging', 'drag-over'));
  state.dragItemId = '';
  state.dragNode = null;
}

export async function dropItem(itemId, target, sourceNode) {
  const item = state.items.find((entry) => entry.item_id === itemId);
  if (!canDropOn(itemId, target)) {
    showToast(invalidDragReason(itemId, target), true);
    return;
  }
  if (state.activating && target === 'active') {
    showToast('正在处理另一个条目，请稍后再试。', true);
    return;
  }
  let ok = true;
  state.focusItemId = itemId;
  if (target === 'active') ok = await activateItem(itemId, false);
  else if (target === 'composition') { addIdeaToComposition(itemId); return; }
  else if (item.status === 'active') navigate(`/items/${encodeURIComponent(itemId)}/workspace`);
  else ok = await activateItem(itemId, true);
  if (!ok && sourceNode) {
    sourceNode.classList.remove('drag-failed');
    void sourceNode.offsetWidth;
    sourceNode.classList.add('drag-failed');
    window.setTimeout(() => sourceNode.classList.remove('drag-failed'), 500);
  }
}

// 外部拖入包括文件、链接和一段普通文字。内部灵感拖动只带条目 ID，靠 state.dragItemId 区分。
export function isExternalDrag(event) {
  if (state.dragItemId) return false;
  const types = Array.from(event.dataTransfer?.types || []);
  return types.includes('Files') || types.includes('text/uri-list') || types.includes('text/plain');
}

export function clearExternalDragUi() {
  $('material-dropzone').classList.remove('drag-over');
  $('active-dropzone').classList.remove('drag-over');
  if (!state.dragItemId) {
    $('drag-status').hidden = true;
    $('drag-status-text').textContent = '';
    document.body.classList.remove('is-dragging');
  }
}

export function bindDropzone(node, target) {
  node.addEventListener('dragover', (event) => {
    if (isExternalDrag(event)) return;
    const itemId = state.dragItemId || event.dataTransfer.getData('text/plain');
    if (!canDropOn(itemId, target)) return;
    event.stopPropagation();
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    $('active-dropzone').classList.toggle('drag-over', target === 'active');
    $('workspace-dropzone').classList.toggle('drag-over', target === 'workspace');
    const item = state.items.find((entry) => entry.item_id === itemId);
    if (item) showDragStatus(item, target);
  });
  node.addEventListener('dragleave', (event) => {
    event.stopPropagation();
    if (node.contains(event.relatedTarget)) return;
    node.classList.remove('drag-over');
    if (!document.querySelector('.drag-over')) {
      $('drag-status').hidden = true;
      document.body.classList.remove('is-dragging');
    }
  });
  node.addEventListener('drop', (event) => {
    if (isExternalDrag(event)) return;
    event.stopPropagation();
    const itemId = state.dragItemId || event.dataTransfer.getData('text/plain');
    event.preventDefault();
    const sourceNode = state.dragNode;
    clearDragUi();
    void dropItem(itemId, target, sourceNode);
  });
}

export function initDragHandlers() {
  bindDropzone($('active-dropzone'), 'active');
  bindDropzone($('workspace-dropzone'), 'workspace');
  bindDropzone($('composition-dropzone'), 'composition');

  document.addEventListener('dragstart', (event) => {
    const card = event.target.closest('[data-item-id][draggable="true"]');
    if (!card) return;
    const item = state.items.find((entry) => entry.item_id === card.dataset.itemId);
    if (!canDropOn(card.dataset.itemId, 'workspace')) {
      showToast(invalidDragReason(card.dataset.itemId, 'workspace'), true);
      event.preventDefault();
      return;
    }
    clearDragUi();
    state.dragItemId = card.dataset.itemId;
    state.dragNode = card;
    event.dataTransfer.setData('text/plain', card.dataset.itemId);
    event.dataTransfer.effectAllowed = 'move';
    card.classList.add('dragging');
    if (item) document.body.classList.add('is-dragging');
  });
  document.addEventListener('dragend', () => { clearDragUi(); clearExternalDragUi(); });

  document.addEventListener('dragover', (event) => {
    if (!isExternalDrag(event)) return;
    const dropzone = event.target.closest('#active-dropzone, #material-dropzone');
    if (!dropzone) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    dropzone.classList.add('drag-over');
    $('drag-status-text').textContent = dropzone.id === 'active-dropzone' ? '松开：想法存入灵感库，链接或文件存入素材库' : '松开存入素材库';
    $('drag-status').hidden = false;
    document.body.classList.add('is-dragging');
  });
  document.addEventListener('dragleave', (event) => {
    if (!isExternalDrag(event) || event.relatedTarget) return;
    clearExternalDragUi();
  });
  document.addEventListener('drop', (event) => {
    if (!isExternalDrag(event)) return;
    const dropzone = event.target.closest('#active-dropzone, #material-dropzone');
    if (!dropzone || state.externalDropSaving) return;
    event.preventDefault();
    clearExternalDragUi();
    state.externalDropSaving = true;
    void captureExternalDrop(event.dataTransfer)
      .catch((error) => showToast(`保存失败：${errorText(error)}`, true))
      .finally(() => { state.externalDropSaving = false; });
  });
}
