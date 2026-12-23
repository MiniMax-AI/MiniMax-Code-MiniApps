import { $, createEl, draftKey, errorText, makeButton, readDraftRecord, state, statusLabels, writeDraft, writeDraftRecord } from '../core/state.js';
import { askDraftConflict } from '../core/conflict-dialog.js';
import { fetchWithRecovery } from '../core/api.js';
import { motionConfirm } from '../core/motion.js';
import { closeDrawers, setBreadcrumb, showToast, updateGlobalSaveState } from '../core/ui.js';
import { renderMarkdown } from '../markdown/render.js';
import { joinMarkdownBlocks, splitMarkdownBlocks } from '../markdown/blocks.js';
import { loadItems, render } from './home.js';
import { navigate, showView } from '../core/router.js';
import { renderCopilotContext, renderMessages, renderSources } from '../copilot/ui.js';

function isCurrentDetail(itemId, routeToken) {
  return state.currentItem?.item_id === itemId && state.routeToken === routeToken;
}

export function openDetail(itemId) {
  if (!itemId) return;
  if (state.currentMaterial) {
    state.sidebarView = 'inspiration';
    state.currentMaterial = null;
  }
  state.focusItemId = itemId;
  navigate(`/items/${encodeURIComponent(itemId)}`);
}

export function sourceParts(source) {
  if (typeof source === 'string') return { title: source, detail: '' };
  if (!source || typeof source !== 'object') return { title: String(source ?? ''), detail: '' };
  return {
    title: source.title || source.name || source.url || source.path || source.source_ref || '未命名来源',
    detail: source.url || source.path || source.note || source.description || ''
  };
}

export function renderSourceList(container, sources, emptyText) {
  container.replaceChildren();
  const list = Array.isArray(sources) ? sources : [];
  if (!list.length) {
    container.appendChild(createEl('li', '', emptyText));
    return;
  }
  list.forEach((source) => {
    const parts = sourceParts(source);
    const item = createEl('li');
    item.appendChild(createEl('strong', '', parts.title));
    if (parts.detail) item.appendChild(createEl('span', '', parts.detail));
    container.appendChild(item);
  });
}

// 出处区：我的想法、原文摘录和素材引用分开显示。歧义和缺失只提示，不自动合并。
export function renderDetailProvenance(item) {
  const provenance = Array.isArray(item.provenance) ? item.provenance : [];
  const hasWords = item.source_type === 'material' || Boolean(item.excerpt);
  $('detail-provenance-section').hidden = provenance.length === 0 && !hasWords;
  const container = $('detail-provenance');
  container.replaceChildren();
  if (hasWords) {
    const words = createEl('div', 'provenance-words');
    const own = createEl('div', 'provenance-block');
    own.append(createEl('h3', '', '我的想法'), createEl('p', '', item.summary || '（没有记录）'));
    words.appendChild(own);
    if (item.excerpt) {
      const quote = createEl('div', 'provenance-block');
      quote.append(createEl('h3', '', '原文摘录'), createEl('blockquote', 'provenance-excerpt', item.excerpt));
      const resolved = provenance.find((entry) => entry.status === 'resolved');
      if (resolved) {
        const locate = makeButton('在素材中定位摘录', 'button quiet', { locateExcerpt: resolved.material_id });
        locate.dataset.excerpt = item.excerpt;
        locate.dataset.occurrence = String(Number.isInteger(item.excerpt_occurrence) ? item.excerpt_occurrence : 0);
        quote.appendChild(locate);
      }
      words.appendChild(quote);
    }
    container.appendChild(words);
  }
  if (!provenance.length) return;
  const list = createEl('ul', 'source-list provenance-list');
  for (const entry of provenance) {
    const row = createEl('li');
    if (entry.status === 'resolved') {
      const open = makeButton(entry.material_title || entry.material_id, 'provenance-material-title', { materialId: entry.material_id });
      open.setAttribute('aria-label', `打开出处素材：${entry.material_title || entry.material_id}`);
      row.append(open, createEl('span', '', `素材 ${entry.material_id}${entry.material_source ? ` · ${entry.material_source}` : ''}${entry.material_archived ? ' · 已归档' : ''}`));
      if (entry.material_url) {
        const link = createEl('a', 'provenance-link', entry.material_url);
        link.href = entry.material_url;
        link.target = '_blank';
        link.rel = 'noreferrer noopener';
        row.appendChild(link);
      }
    } else {
      row.append(createEl('strong', '', entry.ref || '（空引用）'), createEl('span', '', entry.message));
      if (entry.status === 'ambiguous' && entry.candidates.length) row.appendChild(createEl('span', '', `候选：${entry.candidates.join('、')}`));
    }
    list.appendChild(row);
  }
  container.appendChild(list);
  const related = Array.isArray(item.related_items) ? item.related_items : [];
  if (related.length) {
    const card = createEl('section', 'source-card');
    card.appendChild(createEl('h2', '', '相关灵感'));
    const relatedList = createEl('ul', 'source-list');
    for (const entry of related) {
      const row = createEl('li');
      const open = makeButton(entry.title, 'provenance-material-title', { detailId: entry.item_id });
      open.setAttribute('aria-label', '打开相关灵感：' + entry.title);
      row.append(open, createEl('span', '', entry.summary || ''));
      relatedList.appendChild(row);
    }
    card.appendChild(relatedList);
    container.appendChild(card);
  }
}

// 历史版本只在保存过新版本后出现。读取失败不影响正文。
export async function renderDetailHistory(item) {
  const routeToken = state.routeToken;
  const section = $('detail-history-section');
  const version = Number.isInteger(item.version) ? item.version : 1;
  if (version < 2) {
    section.hidden = true;
    $('detail-history').replaceChildren();
    return;
  }
  try {
    const response = await fetchWithRecovery(`/api/items/${encodeURIComponent(item.item_id)}/history`, { cache: 'no-store' });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
    if (!isCurrentDetail(item.item_id, routeToken)) return;
    const versions = Array.isArray(payload.versions) ? payload.versions : [];
    $('detail-history').replaceChildren(...versions.map((snapshot) => {
      const row = createEl('li');
      row.append(createEl('strong', '', `第 ${snapshot.version} 版 · ${String(snapshot.saved_at || '').slice(0, 10)}`), createEl('p', 'provenance-own-words', snapshot.summary || '（没有记录）'));
      return row;
    }));
    section.hidden = versions.length === 0;
  } catch (error) {
    if (!isCurrentDetail(item.item_id, routeToken)) return;
    section.hidden = true;
    showToast(`历史版本读取失败：${errorText(error)}`, true);
  }
}

export function resetDetailEditor(preserveSaveLock = false) {
  state.detailEditing = false;
  state.detailDraft = '';
  state.detailBlocks = [];
  state.activeBlockIndex = 0;
  state.detailLeadingNewlines = '';
  state.detailTrailingNewlines = '';
  if (!preserveSaveLock) {
    state.detailSaving = false;
    state.detailSavingToken = null;
  }
  state.detailBaseHash = state.currentItem?.baseHash || null;
  state.detailBaseContent = String(state.currentItem?.content || '');
  $('detail-content').hidden = false;
  $('detail-content-edit').hidden = false;
  $('detail-content-edit').disabled = state.detailSaving;
  $('detail-content-save').hidden = true;
  $('detail-content-save').disabled = state.detailSaving;
  $('detail-content-cancel').hidden = true;
  $('detail-content-cancel').disabled = state.detailSaving;
  $('detail-content-mode').textContent = 'Markdown 预览';
}

export function renderDetailContent(content) {
  const itemId = state.currentItem?.item_id;
  const routeToken = state.routeToken;
  const markdown = String(content ?? '');
  const parsed = splitMarkdownBlocks(markdown);
  if (!state.detailEditing) {
    state.detailBlocks = parsed.blocks;
    state.detailLeadingNewlines = parsed.leadingNewlines;
    state.detailTrailingNewlines = parsed.trailingNewlines;
  }
  const container = $('detail-content');
  container.replaceChildren();
  state.detailBlocks.forEach((block, index) => {
    const wrapper = createEl('section', `article-block${state.detailEditing && index === state.activeBlockIndex ? ' active' : ''}`);
    wrapper.dataset.blockIndex = String(index);
    if (state.detailEditing && index === state.activeBlockIndex) {
      const source = createEl('textarea', 'block-source');
      source.value = block.raw;
      source.spellcheck = false;
      source.setAttribute('aria-label', `编辑第 ${index + 1} 块 Markdown 源码`);
      source.addEventListener('input', () => {
        if (!isCurrentDetail(itemId, routeToken)) return;
        block.raw = source.value;
        state.detailDraft = joinMarkdownBlocks(state.detailBlocks, state.detailLeadingNewlines, state.detailTrailingNewlines);
        writeDraftRecord(draftKey('detail', itemId), state.detailDraft, state.detailBaseHash, state.detailBaseContent);
        updateGlobalSaveState();
      });
      wrapper.appendChild(source);
      window.requestAnimationFrame(() => source.focus());
    } else {
      const rendered = createEl('div', 'block-rendered markdown-body');
      rendered.innerHTML = renderMarkdown(block.raw || '空白块');
      rendered.tabIndex = 0;
      rendered.setAttribute('role', 'button');
      rendered.setAttribute('aria-label', `编辑第 ${index + 1} 块`);
      const activate = () => {
        if (!isCurrentDetail(itemId, routeToken) || state.detailSaving) return;
        if (!state.detailEditing) {
          state.detailDraft = String(state.currentItem?.content || '');
          const fresh = splitMarkdownBlocks(state.detailDraft);
          state.detailBlocks = fresh.blocks;
          state.detailLeadingNewlines = fresh.leadingNewlines;
          state.detailTrailingNewlines = fresh.trailingNewlines;
        }
        state.detailEditing = true;
        state.activeBlockIndex = index;
        $('detail-content-edit').hidden = true;
        $('detail-content-save').hidden = false;
        $('detail-content-cancel').hidden = false;
        $('detail-content-mode').textContent = `正在编辑第 ${index + 1} 块 · 其他块保持预览`;
        updateGlobalSaveState();
        renderDetailContent(state.detailDraft);
      };
      rendered.addEventListener('click', activate);
      rendered.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          activate();
        }
      });
      wrapper.appendChild(rendered);
    }
    container.appendChild(wrapper);
  });
}

export function setDetailEditing(editing, blockIndex = 0) {
  if (!state.currentItem || state.detailSaving) return;
  if (editing && !state.detailEditing) {
    state.detailBaseHash = state.currentItem.baseHash || null;
    state.detailBaseContent = String(state.currentItem.content || '');
    state.detailDraft = String(state.currentItem.content || '');
    const parsed = splitMarkdownBlocks(state.detailDraft);
    state.detailBlocks = parsed.blocks;
    state.detailLeadingNewlines = parsed.leadingNewlines;
    state.detailTrailingNewlines = parsed.trailingNewlines;
    state.activeBlockIndex = Math.max(0, Math.min(blockIndex, state.detailBlocks.length - 1));
  }
  state.detailEditing = editing;
  if (!editing && state.currentItem) writeDraft(draftKey('detail', state.currentItem.item_id), null);
  $('detail-content-edit').hidden = editing;
  $('detail-content-save').hidden = !editing;
  $('detail-content-cancel').hidden = !editing;
  $('detail-content-mode').textContent = editing ? `正在编辑第 ${state.activeBlockIndex + 1} 块 · 其他块保持预览` : 'Markdown 预览';
  updateGlobalSaveState();
  renderDetailContent(editing ? state.detailDraft : state.currentItem.content);
}

async function copyDetailConflict(itemId, content, sourceHash) {
  const response = await fetchWithRecovery(`/api/items/${encodeURIComponent(itemId)}/conflict-copy`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind: 'item-content', content, sourceHash }),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
  return payload.copy;
}

function applyDetailExternal(item, content, baseHash, routeToken) {
  item.content = content;
  item.baseHash = baseHash;
  const listed = state.items.find((entry) => entry.item_id === item.item_id);
  if (listed) {
    listed.content = content;
    listed.baseHash = baseHash;
  }
  if (!isCurrentDetail(item.item_id, routeToken)) return;
  state.detailBaseHash = baseHash;
  state.detailBaseContent = content;
  writeDraft(draftKey('detail', item.item_id), null);
  resetDetailEditor(true);
  renderDetailContent(content);
  showToast('已采用磁盘最新内容');
}

async function resolveDetailConflict(item, conflict, routeToken) {
  if (!isCurrentDetail(item.item_id, routeToken)) return { done: true };
  const choice = await askDraftConflict(conflict);
  if (!isCurrentDetail(item.item_id, routeToken)) return { done: true };
  if (choice === 'cancel') return { done: true };
  if (choice === 'use-external') {
    applyDetailExternal(item, conflict.externalContent || '', conflict.externalHash, routeToken);
    return { done: true };
  }
  if (choice === 'save-copy') {
    const copy = await copyDetailConflict(item.item_id, conflict.localContent, conflict.baselineHash);
    if (!isCurrentDetail(item.item_id, routeToken)) return { done: true };
    showToast(`本地稿已另存为 ${copy.path}`);
    return { done: true };
  }
  return { retry: true, baseHash: conflict.externalHash, baseContent: conflict.externalContent || '' };
}

async function resolveRecoveredDetailDraft(item, draft) {
  const routeToken = state.routeToken;
  try {
    const result = await resolveDetailConflict(item, {
      target: item.file_path || `10_Items/${item.item_id}`,
      baselineHash: draft.baseHash,
      externalHash: item.baseHash,
      baselineContent: draft.baseContent,
      localContent: draft.content,
      externalContent: String(item.content || ''),
    }, routeToken);
    if (result.retry && isCurrentDetail(item.item_id, routeToken)) {
      state.detailBaseHash = item.baseHash;
      state.detailBaseContent = String(item.content || '');
      writeDraftRecord(draftKey('detail', item.item_id), state.detailDraft, state.detailBaseHash, state.detailBaseContent);
      showToast('已保留本地草稿，请点击保存写入');
    }
  } catch (error) {
    if (isCurrentDetail(item.item_id, routeToken)) showToast(`草稿冲突处理失败：${errorText(error)}`, true);
  }
}

export async function saveDetailContent() {
  const item = state.currentItem;
  if (!item || !state.detailEditing || state.detailSaving) return;
  const itemId = item.item_id;
  const routeToken = state.routeToken;
  const content = joinMarkdownBlocks(state.detailBlocks, state.detailLeadingNewlines, state.detailTrailingNewlines);
  let baseHash = state.detailBaseHash;
  let baseContent = state.detailBaseContent;
  const saveToken = {};
  state.detailSaving = true;
  state.detailSavingToken = saveToken;
  $('detail-content-save').textContent = '正在保存…';
  $('detail-content-save').disabled = true;
  $('detail-content-cancel').disabled = true;
  $('detail-content-edit').disabled = true;
  try {
    let response = await fetchWithRecovery(`/api/items/${encodeURIComponent(itemId)}/content`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content, baseHash, baseContent }),
    });
    let payload = await response.json();
    if (response.status === 409 && payload.error === 'draft_conflict') {
      if (!isCurrentDetail(itemId, routeToken)) return;
      const resolved = await resolveDetailConflict(item, payload.conflict, routeToken);
      if (!isCurrentDetail(itemId, routeToken) || resolved.done) return;
      baseHash = resolved.baseHash;
      baseContent = resolved.baseContent;
      response = await fetchWithRecovery(`/api/items/${encodeURIComponent(itemId)}/content`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content, baseHash, baseContent }),
      });
      payload = await response.json();
    }
    if (!response.ok) {
      if (isCurrentDetail(itemId, routeToken)) throw new Error(payload.error || `HTTP ${response.status}`);
      return;
    }
    item.content = content;
    item.baseHash = payload.baseHash;
    const listed = state.items.find((entry) => entry.item_id === itemId);
    if (listed) {
      listed.content = content;
      listed.baseHash = payload.baseHash;
    }
    const latestDraft = await readDraftRecord(draftKey('detail', itemId));
    if (latestDraft && latestDraft.content !== content) {
      writeDraftRecord(draftKey('detail', itemId), latestDraft.content, payload.baseHash, content);
    } else {
      writeDraft(draftKey('detail', itemId), null);
    }
    if (isCurrentDetail(itemId, routeToken)) {
      state.detailBaseHash = payload.baseHash;
      state.detailBaseContent = content;
      if (state.detailDraft === content) {
        resetDetailEditor(true);
        renderDetailContent(content);
        showToast('正文已保存');
      } else {
        showToast('已保存，随后修改尚未保存');
      }
    }
  } catch (error) {
    if (isCurrentDetail(itemId, routeToken)) showToast(`正文保存失败：${errorText(error)}`, true);
  } finally {
    if (state.detailSavingToken === saveToken) {
      state.detailSaving = false;
      state.detailSavingToken = null;
    }
    if (isCurrentDetail(itemId, routeToken)) {
      $('detail-content-save').textContent = '保存';
      $('detail-content-save').disabled = false;
      $('detail-content-cancel').disabled = false;
      $('detail-content-edit').disabled = false;
    }
    updateGlobalSaveState();
  }
}

export async function updateDetailStatus(status) {
  const item = state.currentItem;
  const select = $('detail-status');
  if (!item || item.status === status || select.disabled) return;
  const itemId = item.item_id;
  const previous = item.status;
  const token = state.routeToken;
  select.disabled = true;
  item.status = status;
  try {
    const response = await fetchWithRecovery(`/api/items/${encodeURIComponent(itemId)}/status`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status }) });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
    await loadItems();
    if (!isCurrentDetail(itemId, token)) return;
    await loadDetail(itemId, token);
    if (isCurrentDetail(itemId, token)) showToast('状态已更新');
  } catch (error) {
    if (!isCurrentDetail(itemId, token)) return;
    item.status = previous;
    select.value = previous;
    showToast(`状态更新失败：${errorText(error)}`, true);
  } finally {
    if (isCurrentDetail(itemId, token)) select.disabled = false;
  }
}

export function renderDetailFeatured(item) {
  const button = $('detail-featured');
  const featured = item.featured === true;
  button.hidden = false;
  button.disabled = state.featuredSaving;
  button.textContent = state.featuredSaving ? '处理中…' : featured ? '取消收藏' : '收藏';
  button.classList.toggle('primary', featured);
  button.setAttribute('aria-pressed', String(featured));
}

export async function toggleDetailFeatured() {
  const item = state.currentItem;
  if (!item || state.featuredSaving) return;
  const itemId = item.item_id;
  const previous = item.featured === true;
  const token = state.routeToken;
  const featured = !previous;
  state.featuredSaving = true;
  item.featured = featured;
  renderDetailFeatured(item);
  try {
    const response = await fetchWithRecovery(`/api/items/${encodeURIComponent(itemId)}/featured`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ featured }) });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
    await loadItems();
    if (!isCurrentDetail(itemId, token)) return;
    await loadDetail(itemId, token);
    if (isCurrentDetail(itemId, token)) showToast(featured ? '已收藏' : '已取消收藏');
  } catch (error) {
    if (!isCurrentDetail(itemId, token)) return;
    item.featured = previous;
    renderDetailFeatured(item);
    showToast(`收藏更新失败：${errorText(error)}`, true);
  } finally {
    state.featuredSaving = false;
    if (state.view === 'detail' && state.currentItem) renderDetailFeatured(state.currentItem);
  }
}

export async function loadDetail(itemId, token = null) {
  const response = await fetchWithRecovery(`/api/items/${encodeURIComponent(itemId)}`, { cache: 'no-store' });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
  if (token !== null && token !== state.routeToken) return false;
  const item = payload.item;
  if (!item || !item.item_id) throw new Error('返回格式不正确');
  const preserveSaveLock = state.currentItem?.item_id === itemId && (token === null || token === state.routeToken);
  state.currentItem = item;
  resetDetailEditor(preserveSaveLock);
  $('detail-title').textContent = item.title;
  const statusSelect = $('detail-status');
  statusSelect.replaceChildren(...Object.entries(statusLabels).map(([value, label]) => {
    const option = createEl('option', '', label);
    option.value = value;
    return option;
  }));
  statusSelect.value = statusLabels[item.status] ? item.status : 'inbox';
  statusSelect.disabled = false;
  $('detail-next').textContent = item.next_action || '暂无下一步行动';
  renderDetailContent(item.content);
  const detailDraft = await readDraftRecord(draftKey('detail', itemId));
  if (detailDraft !== null && detailDraft.content !== String(item.content || '')) {
    state.detailEditing = true;
    state.detailDraft = detailDraft.content;
    state.detailBaseHash = detailDraft.baseHash;
    state.detailBaseContent = detailDraft.baseContent;
    const parsed = splitMarkdownBlocks(detailDraft.content);
    state.detailBlocks = parsed.blocks;
    state.detailLeadingNewlines = parsed.leadingNewlines;
    state.detailTrailingNewlines = parsed.trailingNewlines;
    state.activeBlockIndex = 0;
    $('detail-content-edit').hidden = true;
    $('detail-content-save').hidden = false;
    $('detail-content-cancel').hidden = false;
    $('detail-content-mode').textContent = '已恢复未保存草稿';
    renderDetailContent(detailDraft.content);
  }
  renderDetailProvenance(item);
  void renderDetailHistory(item);
  renderDetailFeatured(item);
  $('detail-activate').hidden = item.kind !== 'idea' || item.status === 'archived';
  $('detail-activate').textContent = item.status === 'active' ? '进入工作区' : '制作';
  $('detail-video').hidden = item.kind !== 'idea' || !(item.status === 'active' || item.content_format === 'video');
  $('detail-video').textContent = item.content_format === 'video' ? '进入视频脚本' : '视频脚本';
  updateGlobalSaveState();
  setBreadcrumb(item.title);
  showView('detail');
  if (detailDraft !== null && detailDraft.content !== String(item.content || '') && (detailDraft.legacy || detailDraft.baseHash !== item.baseHash)) {
    void resolveRecoveredDetailDraft(item, detailDraft);
  }
}
