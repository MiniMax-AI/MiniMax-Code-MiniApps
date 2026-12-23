import { $, createEl, makeButton, state } from '../core/state.js';
import { fetchWithRecovery } from '../core/api.js';
import { showToast } from '../core/ui.js';

let saveTimer = null;
let saveChain = Promise.resolve();

export async function loadComposition() {
  try {
    const response = await fetchWithRecovery('/api/composition', { cache: 'no-store' });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    state.composition = payload.composition || { ideaIds: [], intent: '', format: 'article', revision: 0 };
    renderComposition();
  } catch (error) {
    showToast('组合读取失败：' + (error.message || error), true);
  }
}

function ideaTitle(id) {
  return state.items.find((item) => item.item_id === id)?.title || id;
}

export function renderComposition() {
  const list = $('composition-list');
  if (!list) return;
  list.replaceChildren(...state.composition.ideaIds.map((id, index) => {
    const chip = createEl('span', 'composition-chip');
    chip.append(createEl('span', '', ideaTitle(id)));
    const up = makeButton('↑', 'button quiet', {}, () => moveCompositionIdea(id, -1));
    up.setAttribute('aria-label', '上移：' + ideaTitle(id));
    up.disabled = index === 0;
    const down = makeButton('↓', 'button quiet', {}, () => moveCompositionIdea(id, 1));
    down.setAttribute('aria-label', '下移：' + ideaTitle(id));
    down.disabled = index === state.composition.ideaIds.length - 1;
    const remove = makeButton('移出', 'button quiet', {}, () => removeIdeaFromComposition(id));
    remove.setAttribute('aria-label', '移出：' + ideaTitle(id));
    chip.append(up, down, remove);
    return chip;
  }));
  $('composition-empty').hidden = state.composition.ideaIds.length > 0;
  $('composition-intent').value = state.composition.intent;
  $('composition-format').value = state.composition.format;
  $('composition-count').textContent = state.composition.ideaIds.length + ' 条灵感';
  $('composition-state').textContent = '组合已保存';
  $('composition-start').disabled = state.composition.ideaIds.length === 0;
}

export function queueSaveComposition() {
  window.clearTimeout(saveTimer);
  $('composition-state').textContent = '正在保存组合…';
  saveTimer = window.setTimeout(() => { void saveCompositionNow(); }, 250);
}

export async function saveCompositionNow() {
  window.clearTimeout(saveTimer);
  const snapshot = { ...state.composition };
  saveChain = saveChain.then(async () => {
    try {
      const response = await fetchWithRecovery('/api/composition', {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ideaIds: snapshot.ideaIds, intent: snapshot.intent, format: snapshot.format, expectedRevision: snapshot.revision }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
      if (JSON.stringify(snapshot.ideaIds) === JSON.stringify(state.composition.ideaIds)
        && snapshot.intent === state.composition.intent && snapshot.format === state.composition.format) {
        state.composition = payload.composition;
        $('composition-state').textContent = '组合已保存';
      }
    } catch (error) {
      $('composition-state').textContent = '组合保存失败';
      showToast('组合保存失败：' + (error.message || error), true);
      if (error.message === 'composition_conflict') void loadComposition();
    }
  });
  return saveChain;
}

export function addIdeaToComposition(id) {
  if (!id) return;
  if (state.composition.ideaIds.includes(id)) {
    $('composition-dropzone').scrollIntoView({ block: 'center' });
    showToast('这条灵感已经在组合里');
    return;
  }
  state.composition.ideaIds.push(id);
  renderComposition();
  queueSaveComposition();
}

export function removeIdeaFromComposition(id) {
  state.composition.ideaIds = state.composition.ideaIds.filter((entry) => entry !== id);
  renderComposition();
  queueSaveComposition();
}

export function moveCompositionIdea(id, offset) {
  const index = state.composition.ideaIds.indexOf(id);
  const next = index + offset;
  if (index < 0 || next < 0 || next >= state.composition.ideaIds.length) return;
  const [moved] = state.composition.ideaIds.splice(index, 1);
  state.composition.ideaIds.splice(next, 0, moved);
  renderComposition();
  queueSaveComposition();
}
