import { $, copilot, createEl, errorText, icon, makeButton, materialBodyLabels, materialTypeLabels, state } from '../core/state.js';
import { fetchWithRecovery } from '../core/api.js';
import { setAnimatedCount, setAnimatedText } from '../core/motion.js';
import { setBreadcrumb, showToast, updateGlobalSaveState } from '../core/ui.js';
import { renderMarkdown } from '../markdown/render.js';
import { loadItems, render } from './home.js';
import { openDetail } from './detail.js';
import { navigate, showView } from '../core/router.js';
import { renderCopilot, selectRightTab } from '../copilot/ui.js';
import { syncCopilotContext } from '../copilot/session.js';
import { splitShareText } from '../core/share-text.js';

let materialsLoadToken = 0;

export { extractUrls, splitShareText, stripShareText } from '../core/share-text.js';

function isCurrentMaterial(materialId, routeToken) {
  return state.currentMaterial?.item_id === materialId && state.routeToken === routeToken;
}

function isCurrentMaterialFeedback(materialId, routeToken) {
  return state.routeToken === routeToken && (!state.currentMaterial || state.currentMaterial.item_id === materialId);
}

export function rememberIdeaPoint() {
  const id = state.currentMaterial?.item_id;
  if (!id) return;
  const title = $('idea-point-title').value;
  const description = $('idea-point-description').value;
  const excerpt = $('idea-point-excerpt').value;
  if (title || description || excerpt) state.ideaPointDrafts.set(id, { title, description, excerpt });
  else state.ideaPointDrafts.delete(id);
  $('idea-point-hint').hidden = !state.ideaPointDrafts.has(id);
  updateGlobalSaveState();
}

// 列表、计数和翻页共用这一组筛选条件。归档只影响可见性，不改变文件。
export function materialMatches(material) {
  const archived = material.archived === true;
  if (state.materialTab === 'archived' ? !archived : archived) return false;
  if (state.materialTab === 'favorite' && material.favorite !== true) return false;
  if (state.materialSource && material.source !== state.materialSource) return false;
  if (state.materialType && material.content_type !== state.materialType) return false;
  const haystack = [material.title, material.source, material.source_name, material.content].join(' ').toLowerCase();
  return !state.materialQuery || haystack.includes(state.materialQuery);
}

export function visibleMaterials() {
  return state.materials.filter(materialMatches);
}

function materialSummary(material) {
  const text = String(material.content || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .split('\n')
    .filter((line) => !/^https?:\/\/\S+$/.test(line.trim()))
    .join(' ')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_`>#]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > 140 ? `${text.slice(0, 140)}…` : text || '暂无正文';
}

function findMaterialInState(materialId) {
  return state.materials.find((row) => row.item_id === materialId)
    || (state.currentMaterial?.item_id === materialId ? state.currentMaterial : null);
}

function renderMaterialPager(visible = visibleMaterials()) {
  if (!state.currentMaterial) return;
  const index = visible.findIndex((row) => row.item_id === state.currentMaterial.item_id);
  $('material-position').textContent = index < 0 ? '素材' : `${index + 1} / ${visible.length}`;
  // 深链打开时，列表与详情可能先后返回。找不到当前 ID 时两边都不能翻。
  for (const [button, offset] of [[$('material-prev'), -1], [$('material-next'), 1]]) {
    const neighbor = index < 0 ? null : visible[index + offset];
    button.disabled = !neighbor || state.materialSaving;
    if (neighbor) button.dataset.materialId = neighbor.item_id;
    else delete button.dataset.materialId;
  }
}

function selectOption(value, label) {
  const option = createEl('option', '', label);
  option.value = value;
  return option;
}

function renderMaterialFilters() {
  const counts = {
    all: state.materials.filter((material) => material.archived !== true).length,
    favorite: state.materials.filter((material) => material.archived !== true && material.favorite === true).length,
    archived: state.materials.filter((material) => material.archived === true).length,
  };
  document.querySelectorAll('[data-material-tab]').forEach((button) => {
    const tab = button.dataset.materialTab;
    button.classList.toggle('active', state.materialTab === tab);
    button.setAttribute('aria-pressed', String(state.materialTab === tab));
    button.querySelector('.material-tab-count').textContent = String(counts[tab]);
  });
  // 来源和类型只列出库里实际存在的值。手改后如果原筛选值已不存在，回到全部。
  const sources = [...new Set(state.materials.map((material) => material.source).filter(Boolean))]
    .sort((left, right) => left.localeCompare(right, 'zh-Hans-CN'));
  if (state.materialSource && !sources.includes(state.materialSource)) state.materialSource = '';
  const sourceSelect = $('material-source-filter');
  sourceSelect.replaceChildren(selectOption('', '全部来源'), ...sources.map((source) => selectOption(source, source)));
  sourceSelect.value = state.materialSource;
  const types = [...new Set(state.materials.map((material) => material.content_type).filter(Boolean))];
  if (state.materialType && !types.includes(state.materialType)) state.materialType = '';
  const typeSelect = $('material-type-filter');
  typeSelect.replaceChildren(selectOption('', '全部类型'), ...types.map((type) => selectOption(type, materialTypeLabels[type] || type)));
  typeSelect.value = state.materialType;
}

function renderMaterialRow(material) {
  const row = createEl('article', 'material-row');
  const main = createEl('div', 'material-row-main');
  const title = makeButton(material.title, 'material-row-title', { materialId: material.item_id });
  const summary = createEl('span', 'material-row-summary', materialSummary(material));
  const meta = createEl('span', 'material-row-meta', `${material.source || '未标来源'} · ${materialTypeLabels[material.content_type] || '其他'} · ${materialBodyLabels[material.body_status] || ''} · ${material.updated || material.created || ''}`);
  main.append(title, summary, meta);
  const pending = state.materialPending.has(material.item_id);
  const favorite = makeButton(material.favorite ? '取消收藏' : '收藏', 'button quiet material-row-action', { favoriteMaterialId: material.item_id });
  favorite.setAttribute('aria-pressed', String(material.favorite === true));
  favorite.setAttribute('aria-label', `${material.favorite ? '取消收藏' : '收藏'}素材：${material.title}`);
  favorite.disabled = pending;
  const archive = makeButton(material.archived ? '恢复' : '归档', 'button quiet material-row-action', { archiveMaterialId: material.item_id });
  archive.setAttribute('aria-label', `${material.archived ? '恢复' : '归档'}素材：${material.title}`);
  archive.disabled = pending;
  const open = makeButton('', 'idea-detail', { materialId: material.item_id });
  open.setAttribute('aria-label', `查看素材：${material.title}`);
  open.appendChild(icon('arrow-right', true));
  row.append(main, favorite, archive, open);
  return row;
}

export function renderMaterials() {
  renderMaterialFilters();
  const visible = visibleMaterials();
  const list = $('material-list');
  list.replaceChildren(...visible.map(renderMaterialRow));
  const hasFilters = Boolean(state.materialQuery || state.materialSource || state.materialType || state.materialTab !== 'all');
  $('material-empty').hidden = visible.length > 0;
  $('material-empty-title').textContent = state.materials.length ? '没有匹配的素材' : '暂无素材';
  $('material-empty-detail').textContent = state.materials.length ? '调整搜索、来源或类型后再看。' : '拖入文件或链接，或点「添加链接」保存第一份素材。';
  $('material-clear-filters').hidden = !hasFilters || !state.materials.length;
  renderMaterialPager(visible);
  setAnimatedCount($('nav-materials-count'), state.materials.filter((material) => material.archived !== true).length);
}

export function clearMaterialFilters() {
  state.materialQuery = '';
  state.materialSource = '';
  state.materialType = '';
  state.materialTab = 'all';
  $('material-search').value = '';
  renderMaterials();
}

export async function loadMaterials() {
  const requestToken = ++materialsLoadToken;
  try {
    const response = await fetchWithRecovery('/api/materials', { cache: 'no-store' });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
    if (!Array.isArray(payload.items)) throw new Error('返回格式不正确');
    if (requestToken !== materialsLoadToken) return;
    state.materials = payload.items;
    renderMaterials();
  } catch (error) {
    if (requestToken !== materialsLoadToken) return;
    showToast(`素材库读取失败：${errorText(error)}`, true);
  }
}

export function openMaterial(materialId) {
  if (!materialId || state.materialSaving) return;
  if (state.view === 'materials') state.materialListScrollTop = $('content-scroll').scrollTop;
  navigate(`/materials/${encodeURIComponent(materialId)}`);
}

// 素材一侧的反向引用：只列出能唯一对应到这条素材的灵感。
function renderMaterialIdeaRefs(refs) {
  const entries = Array.isArray(refs) ? refs : [];
  $('material-idea-refs').replaceChildren(...entries.map((ref) => {
    const row = createEl('li');
    const open = makeButton(ref.title, 'idea-ref-title', { detailId: ref.idea_id });
    open.setAttribute('aria-label', `打开灵感：${ref.title}`);
    row.append(open, createEl('span', '', ref.created ? `创建于 ${ref.created}` : ''));
    if (ref.own_words) row.appendChild(createEl('p', 'provenance-own-words', ref.own_words));
    if (ref.excerpt) row.appendChild(createEl('blockquote', 'provenance-excerpt', ref.excerpt));
    return row;
  }));
  $('material-idea-empty').hidden = entries.length > 0;
}

function renderMaterialMeta(material) {
  const pending = state.materialPending.has(material.item_id);
  $('material-source').value = material.source || '';
  const typeSelect = $('material-type');
  typeSelect.replaceChildren(...Object.entries(materialTypeLabels).map(([value, label]) => selectOption(value, label)));
  typeSelect.value = material.content_type;
  $('material-meta-save').disabled = pending;
  const favorite = $('material-favorite');
  favorite.textContent = material.favorite ? '取消收藏' : '收藏';
  favorite.setAttribute('aria-pressed', String(material.favorite === true));
  favorite.disabled = pending;
  const archive = $('material-archive');
  archive.textContent = material.archived ? '恢复到素材库' : '归档';
  archive.disabled = pending;
  $('material-archived-note').hidden = !material.archived;
  renderMaterialBodyStatus(material);
  renderMaterialMedia(material);
}

function renderMaterialMedia(material) {
  const cover = $('material-cover');
  cover.hidden = !material.cover_asset;
  if (material.cover_asset) cover.src = material.cover_asset;
  else cover.removeAttribute('src');
  const hasMedia = material.media_kind === 'video' || material.media_kind === 'pdf';
  $('material-media-section').hidden = !hasMedia;
  if (!hasMedia) return;
  const local = Boolean(material.media_asset);
  const video = $('material-media-video');
  const isVideo = material.media_kind === 'video' && local;
  video.hidden = !isVideo;
  if (isVideo) {
    if (video.dataset.asset !== material.media_asset) {
      video.src = material.media_asset;
      video.dataset.asset = material.media_asset;
    }
  } else {
    video.removeAttribute('src');
    delete video.dataset.asset;
  }
  const pdfRow = $('material-media-pdf-row');
  const isPdf = material.media_kind === 'pdf' && local;
  pdfRow.hidden = !isPdf;
  if (isPdf) $('material-media-link').href = material.media_asset;
  const button = $('material-media-download');
  button.hidden = local;
  button.disabled = state.materialPending.has(material.item_id);
  button.textContent = material.media_kind === 'pdf' ? '下载 PDF 到本地' : '下载视频到本地';
  $('material-media-status').textContent = local
    ? '媒体已下载到本地。'
    : material.media_status === 'failed' ? '媒体获取失败，可重试。' : '未下载，只保留远程地址。';
}


function renderMaterialBodyStatus(material) {
  const node = $('material-body-status');
  node.textContent = materialBodyLabels[material.body_status] || material.body_status || '';
  node.dataset.status = material.body_status || '';
  const hasBody = material.body_status === 'local';
  $('material-body-replace-row').hidden = !hasBody;
  $('material-body-replace').checked = false;
  const clipButton = $('material-clip-button');
  clipButton.hidden = hasBody || material.source_type !== 'link';
  clipButton.disabled = state.materialPending.has(material.item_id);
  const hasRemoteImages = /!\[[^\]]*\]\(https?:\/\//.test(material.content || '');
  const assetsButton = $('material-assets-button');
  assetsButton.hidden = !hasRemoteImages && !(material.cover_url && !material.cover_asset);
  assetsButton.disabled = state.materialPending.has(material.item_id);
  $('material-body-note').textContent = hasBody
    ? '已有正文。勾选「覆盖已有正文」才会替换，不勾选时导入会被拒绝。配图保持原文写法，本版不下载。'
    : '可以从原链接剪藏正文到本地，也可以粘贴已剪藏的 Markdown 正文。配图保持原文写法，本版不下载。';
}

export async function loadMaterial(materialId, token = null) {
  const response = await fetchWithRecovery(`/api/materials/${encodeURIComponent(materialId)}`, { cache: 'no-store' });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
  if (token !== null && token !== state.routeToken) return false;
  const material = payload.item;
  if (!material || !material.item_id) throw new Error('返回格式不正确');
  const ideaRefs = payload.idea_refs;
  if (state.currentMaterial?.item_id !== material.item_id) state.materialAiOpen = false;
  state.currentMaterial = material;
  state.currentItem = material;
  state.selectionExcerpt = null;
  state.materialSelection = null;
  hideMaterialSelectionTools();
  state.sidebarView = 'materials';
  $('material-title').textContent = material.title;
  $('material-content').innerHTML = renderMarkdown(material.content || '暂无正文');
  const draft = state.ideaPointDrafts.get(material.item_id);
  $('idea-point-hint').hidden = !draft;
  $('idea-point-title').value = draft?.title ?? '';
  $('idea-point-description').value = draft?.description ?? '';
  $('idea-point-excerpt').value = draft?.excerpt ?? '';
  $('material-body-input').value = '';
  renderMaterialMeta(material);
  renderMaterialIdeaRefs(ideaRefs);
  renderMaterialPager();
  setBreadcrumb(material.title);
  showView('material');
  applyPendingExcerptHighlight();
}

// 服务端返回的完整素材覆盖本地副本。详情页和列表都按 ID 定位，不依赖请求发出时的视图。
function applyMaterialPatch(item) {
  if (!item || !item.item_id) return;
  const index = state.materials.findIndex((row) => row.item_id === item.item_id);
  if (index >= 0) state.materials[index] = item;
  else state.materials.push(item);
  if (state.currentMaterial?.item_id === item.item_id) state.currentMaterial = item;
  if (state.currentItem?.item_id === item.item_id) state.currentItem = item;
}

function refreshMaterialViews(materialId) {
  renderMaterials();
  if (state.currentMaterial?.item_id === materialId) renderMaterialMeta(state.currentMaterial);
}

// 未收到服务端确认前不改本地状态：请求期间只禁用该素材的按钮。
async function patchMaterial(materialId, path, body, successMessage) {
  if (state.materialPending.has(materialId)) return;
  const routeToken = state.routeToken;
  state.materialPending.add(materialId);
  refreshMaterialViews(materialId);
  try {
    const response = await fetchWithRecovery(`/api/materials/${encodeURIComponent(materialId)}${path}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
    applyMaterialPatch(payload.item);
    if (isCurrentMaterialFeedback(materialId, routeToken)) showToast(successMessage(payload.item));
  } catch (error) {
    if (isCurrentMaterialFeedback(materialId, routeToken)) showToast(`素材更新失败：${errorText(error)}`, true);
  } finally {
    state.materialPending.delete(materialId);
    refreshMaterialViews(materialId);
  }
}

export function toggleMaterialFavorite(materialId) {
  const material = findMaterialInState(materialId);
  if (!material) return;
  return patchMaterial(materialId, '/flags', { favorite: material.favorite !== true }, (item) => (item.favorite ? '已收藏' : '已取消收藏'));
}

export function toggleMaterialArchived(materialId) {
  const material = findMaterialInState(materialId);
  if (!material) return;
  return patchMaterial(materialId, '/flags', { archived: material.archived !== true }, (item) => (item.archived ? '已归档，可在「已归档」里恢复' : '已恢复到素材库'));
}

export async function saveMaterialMeta(event) {
  event.preventDefault();
  const material = state.currentMaterial;
  if (!material || state.materialPending.has(material.item_id)) return;
  const source = $('material-source').value.trim();
  const contentType = $('material-type').value;
  if (!source) {
    showToast('来源不能为空。', true);
    return;
  }
  await patchMaterial(material.item_id, '/meta', { source, content_type: contentType }, () => '来源与类型已保存');
}

function newRequestId() {
  try { return crypto.randomUUID(); } catch { return `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`; }
}

// 收集入口的返回：{ item, duplicate, idea, ideaAction, requestId }。同一 requestId 的重放由服务端识别。
// 导入本地剪藏的 Markdown 正文。只改当前素材；已有正文时必须勾选覆盖。
export async function saveMaterialBody(event) {
  event.preventDefault();
  const material = state.currentMaterial;
  if (!material || state.materialPending.has(material.item_id)) return;
  const routeToken = state.routeToken;
  const content = $('material-body-input').value;
  const replace = $('material-body-replace').checked;
  if (!content.trim()) {
    showToast('请先粘贴 Markdown 正文。', true);
    return;
  }
  state.materialPending.add(material.item_id);
  refreshMaterialViews(material.item_id);
  $('material-body-save').textContent = '正在保存…';
  try {
    const response = await fetchWithRecovery(`/api/materials/${encodeURIComponent(material.item_id)}/body`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ format: 'markdown', content, replace }) });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
    applyMaterialPatch(payload.item);
    if (isCurrentMaterial(material.item_id, routeToken)) {
      $('material-body-input').value = '';
      $('material-content').innerHTML = renderMarkdown(payload.item.content || '暂无正文');
      showToast('正文已保存到本地');
    }
  } catch (error) {
    if (isCurrentMaterial(material.item_id, routeToken)) showToast(`正文导入失败：${errorText(error)}`, true);
  } finally {
    state.materialPending.delete(material.item_id);
    if (isCurrentMaterial(material.item_id, routeToken)) $('material-body-save').textContent = '保存正文';
    refreshMaterialViews(material.item_id);
  }
}

// 从原链接重新剪藏正文。已有正文时服务端不会再次请求，失败只更新状态和提示。
export async function clipMaterialBody() {
  const material = state.currentMaterial;
  if (!material || state.materialPending.has(material.item_id)) return;
  const routeToken = state.routeToken;
  state.materialPending.add(material.item_id);
  refreshMaterialViews(material.item_id);
  $('material-clip-button').textContent = '正在剪藏…';
  try {
    const response = await fetchWithRecovery(`/api/materials/${encodeURIComponent(material.item_id)}/clip`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
    applyMaterialPatch(payload.item);
    if (isCurrentMaterial(material.item_id, routeToken)) {
      $('material-content').innerHTML = renderMarkdown(payload.item.content || '暂无正文');
      if (payload.clip?.ok) showToast('正文已剪藏到本地');
      else showToast(`剪藏失败：${payload.clip?.message || '未知原因'}`, true);
    }
  } catch (error) {
    if (isCurrentMaterial(material.item_id, routeToken)) showToast(`剪藏失败：${errorText(error)}`, true);
  } finally {
    state.materialPending.delete(material.item_id);
    if (isCurrentMaterial(material.item_id, routeToken)) $('material-clip-button').textContent = '从链接剪藏正文';
    refreshMaterialViews(material.item_id);
  }
}

// 把正文里的远程配图补齐到本地。失败的图片保持远程地址并在提示里说明数量。
export async function downloadMaterialAssets() {
  const material = state.currentMaterial;
  if (!material || state.materialPending.has(material.item_id)) return;
  const routeToken = state.routeToken;
  state.materialPending.add(material.item_id);
  refreshMaterialViews(material.item_id);
  $('material-assets-button').textContent = '正在补齐…';
  try {
    const response = await fetchWithRecovery('/api/materials/' + encodeURIComponent(material.item_id) + '/assets', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    applyMaterialPatch(payload.item);
    if (isCurrentMaterial(material.item_id, routeToken)) {
      $('material-content').innerHTML = renderMarkdown(payload.item.content || '暂无正文');
      showToast(payload.failed
        ? '配图补齐完成：本次下载 ' + payload.downloaded + ' 张，仍有 ' + payload.failed + ' 张无法获取。'
        : '配图已齐全（本次下载 ' + payload.downloaded + ' 张）。');
    }
  } catch (error) {
    if (isCurrentMaterial(material.item_id, routeToken)) showToast('配图补齐失败：' + errorText(error), true);
  } finally {
    state.materialPending.delete(material.item_id);
    if (isCurrentMaterial(material.item_id, routeToken)) $('material-assets-button').textContent = '补齐配图';
    refreshMaterialViews(material.item_id);
  }
}

// 按需下载视频或 PDF。未下载前只保留远程地址。
export async function downloadMaterialMedia() {
  const material = state.currentMaterial;
  if (!material || state.materialPending.has(material.item_id)) return;
  const routeToken = state.routeToken;
  state.materialPending.add(material.item_id);
  refreshMaterialViews(material.item_id);
  $('material-media-download').textContent = '正在下载…';
  try {
    const response = await fetchWithRecovery('/api/materials/' + encodeURIComponent(material.item_id) + '/media', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    applyMaterialPatch(payload.item);
    if (isCurrentMaterial(material.item_id, routeToken)) {
      if (payload.media && payload.media.ok) showToast('媒体已下载到本地');
      else showToast('媒体下载失败：' + ((payload.media && payload.media.message) || '未知原因'), true);
    }
  } catch (error) {
    if (isCurrentMaterial(material.item_id, routeToken)) showToast('媒体下载失败：' + errorText(error), true);
  } finally {
    state.materialPending.delete(material.item_id);
    if (isCurrentMaterial(material.item_id, routeToken)) $('material-media-download').textContent = '下载到本地';
    refreshMaterialViews(material.item_id);
  }
}

export async function captureMaterial(payload) {
  const response = await fetchWithRecovery('/api/materials', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...payload, requestId: payload.requestId || newRequestId() }) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
  await loadMaterials();
  await loadItems();
  return result;
}

export function describeCapture(result) {
  let text;
  if (result.ideaAction === 'replayed') text = '这次提交已经保存过，没有重复记录。';
  else if (result.ideaAction === 'versioned') text = '该素材已收集，已为关联想法保存新版本。';
  else if (result.ideaAction === 'created') text = result.duplicate ? '该素材已收集，已新增一条关联想法。' : '已存入素材库，并保存了 1 条想法。';
  else text = result.duplicate ? '该素材已收集 · 查看已有素材' : '已存入素材库';
  if (!result.duplicate && result.clip?.ok) text += '正文已剪藏到本地。';
  else if (!result.duplicate && result.clip && !result.clip.ok) text += '正文剪藏失败，已保留链接，可在阅读页重试。';
  return text;
}

export async function captureInspiration(payload) {
  const response = await fetchWithRecovery('/api/items', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
  await loadItems();
  return result;
}

// 分享文本的拆分与清洗在 core/share-text.js，供首页收集框和外部拖放共用，也便于独立验证。
// 首页收集框和素材库拖放的同一收集逻辑：一句想法进我的灵感，文件或链接进素材库，
// 链接加个人想法时两者都保存并保留关联。多来源整次不保存。
export async function dispatchCapture({ text = '', files = [] } = {}) {
  const { urls, ownWords } = splitShareText(text);
  const list = Array.from(files || []);
  if (list.length + urls.length > 1) {
    showToast('一次只能添加一个文件或一条链接，请分次添加。', true);
    return { ok: false, reason: 'multiple' };
  }
  if (list.length === 1) {
    const file = list[0];
    if (!/\.(md|txt)$/i.test(file.name) && file.type !== 'text/plain') {
      showToast('支持 .md、.txt 文件或 http(s) 链接。', true);
      return { ok: false, reason: 'unsupported' };
    }
    if (file.size > 1_000_000) {
      showToast('文件超过 1 MB，请先拆分后再存入。', true);
      return { ok: false, reason: 'too_large' };
    }
    const content = await file.text();
    const saved = await captureMaterial({ source_type: 'file', source_name: file.name, content });
    showToast(describeCapture(saved), false, () => openMaterial(saved.item.item_id), '查看');
    return { ok: true, target: 'material', duplicate: saved.duplicate, item: saved.item };
  }
  if (urls.length === 1) {
    const payload = { source_type: 'link', url: urls[0] };
    if (ownWords) payload.idea = { content: ownWords };
    const saved = await captureMaterial(payload);
    showToast(describeCapture(saved), false, () => openMaterial(saved.item.item_id), '查看');
    return { ok: true, target: 'material', duplicate: saved.duplicate, item: saved.item, idea: saved.idea };
  }
  if (!ownWords) {
    showToast('没有识别到可保存的内容。', true);
    return { ok: false, reason: 'empty' };
  }
  const result = await captureInspiration({ source_type: 'text', content: ownWords });
  state.focusItemId = result.item.item_id;
  state.sidebarView = 'inspiration';
  render();
  showToast(result.duplicate ? '灵感已存在，已聚焦原条目' : '已存入我的灵感');
  return { ok: true, target: 'inspiration', duplicate: Boolean(result.duplicate), item: result.item };
}

// 外部拖放复用同一分流。uri-list 里以井号开头的行是注释，文件附带的本地路径不重复计数。
export async function captureExternalDrop(dataTransfer) {
  const files = Array.from(dataTransfer.files || []);
  const plain = String(dataTransfer.getData('text/plain') || '');
  const uriList = String(dataTransfer.getData('text/uri-list') || '');
  let text = plain;
  if (!text && uriList) text = uriList.split(/\r?\n/).filter((line) => !line.trim().startsWith('#')).join('\n');
  if (!files.length && !splitShareText(text).text) {
    showToast('没有识别到可保存的内容。', true);
    return;
  }
  await dispatchCapture({ text, files });
}

// 划选工具条：只响应素材正文里的选区。引用不自动发送，保存摘录时停留在阅读页原位置。
function currentMaterialSelection() {
  const selection = window.getSelection();
  const content = $('material-content');
  if (!selection || selection.isCollapsed || !selection.rangeCount || !content) return null;
  const text = selection.toString();
  if (!text.trim()) return null;
  const range = selection.getRangeAt(0);
  let ancestor = range.startContainer.nodeType === Node.ELEMENT_NODE ? range.startContainer : range.startContainer.parentElement;
  while (ancestor && ancestor.id !== 'material-content') ancestor = ancestor.parentElement;
  if (!ancestor) return null;
  const beforeRange = range.cloneRange();
  beforeRange.selectNodeContents(content);
  beforeRange.setEnd(range.startContainer, range.startOffset);
  const fullText = content.textContent || '';
  const offset = beforeRange.toString().length;
  let occurrence = 0;
  let searchFrom = 0;
  while (true) {
    const hit = fullText.indexOf(text, searchFrom);
    if (hit < 0 || hit >= offset) break;
    occurrence += 1;
    searchFrom = hit + Math.max(1, text.length);
  }
  return {
    text,
    rect: range.getBoundingClientRect(),
    meta: {
      excerpt_occurrence: occurrence,
      excerpt_before: fullText.slice(Math.max(0, offset - 80), offset),
      excerpt_after: fullText.slice(offset + text.length, offset + text.length + 80),
    },
  };
}

export function syncMaterialSelectionTools() {
  const tools = $('material-selection-tools');
  const found = currentMaterialSelection();
  if (!found) {
    tools.hidden = true;
    state.materialSelection = null;
    return;
  }
  state.materialSelection = found;
  tools.hidden = false;
  const rect = found.rect;
  tools.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - 300)) + 'px';
  tools.style.top = Math.max(8, rect.top - 54) + 'px';
}

export function hideMaterialSelectionTools() {
  $('material-selection-tools').hidden = true;
}

export async function copyMaterialSelection() {
  const found = state.materialSelection || currentMaterialSelection();
  if (!found) return;
  try {
    await navigator.clipboard.writeText(found.text);
  } catch {
    const area = document.createElement('textarea');
    area.value = found.text;
    document.body.appendChild(area);
    area.select();
    document.execCommand('copy');
    area.remove();
  }
  showToast('已复制摘录');
  syncMaterialSelectionTools();
}

export function prefillSelectionIdea() {
  const found = state.materialSelection || currentMaterialSelection();
  if (!found || !state.currentMaterial) return;
  $('idea-point-excerpt').value = found.text;
  state.selectionExcerpt = { text: found.text, meta: found.meta };
  rememberIdeaPoint();
  hideMaterialSelectionTools();
  $('idea-point-title').focus({ preventScroll: true });
}

export async function prefillSelectionToCopilot() {
  const found = state.materialSelection || currentMaterialSelection();
  if (!found || !state.currentMaterial || copilot.active) return;
  const materialId = state.currentMaterial.item_id;
  const routeToken = state.routeToken;
  copilot.mode = 'chat';
  state.materialAiOpen = true;
  showView('material');
  // 打开素材上下文时会重置对话并清空输入框，所以等同步完成后才预填。
  await syncCopilotContext();
  if (!isCurrentMaterial(materialId, routeToken) || copilot.active) return;
  const snippet = found.text.length > 500 ? found.text.slice(0, 500) + '…' : found.text;
  $('copilot-input').value = '请阅读当前素材「' + state.currentMaterial.title + '」中这段原文：「' + snippet + '」。围绕它拓展一个可以独立写作的灵感点，给出标题和说明，不要修改任何文件。';
  renderCopilot();
  $('copilot-input').focus();
  if (window.matchMedia('(max-width: 980px)').matches) document.body.classList.add('ai-open');
}

// 按摘录次序在正文里定位到对应段落并高亮。同名文字第二次出现也能定位到第二次。
export function applyPendingExcerptHighlight() {
  const pending = state.pendingExcerptHighlight;
  if (!pending || state.currentMaterial?.item_id !== pending.materialId) return;
  state.pendingExcerptHighlight = null;
  if (!pending.excerpt) return;
  const occurrence = Number.isInteger(pending.occurrence) ? pending.occurrence : 0;
  const blocks = [...$('material-content').querySelectorAll('p, li, h1, h2, h3, h4, h5, h6, blockquote, pre, td')];
  let seen = 0;
  for (const block of blocks) {
    const text = block.textContent || '';
    let from = 0;
    while (true) {
      const hit = text.indexOf(pending.excerpt, from);
      if (hit < 0) break;
      if (seen === occurrence) {
        block.classList.add('excerpt-highlight');
        block.scrollIntoView({ block: 'center' });
        return;
      }
      seen += 1;
      from = hit + Math.max(1, pending.excerpt.length);
    }
  }
}

export async function saveIdeaPoint(event) {
  event.preventDefault();
  const material = state.currentMaterial;
  if (!material || state.materialSaving) return;
  const title = $('idea-point-title').value.trim();
  const description = $('idea-point-description').value.trim();
  const excerpt = $('idea-point-excerpt').value.trim();
  const selectionMeta = state.selectionExcerpt && state.selectionExcerpt.text.trim() === excerpt ? state.selectionExcerpt.meta : null;
  const readingScrollTop = selectionMeta ? $('content-scroll').scrollTop : null;
  if (!title || !description) {
    showToast('请填写灵感点标题和我的想法。', true);
    return;
  }
  state.materialSaving = true;
  const token = state.routeToken;
  const submittedDraft = state.ideaPointDrafts.get(material.item_id);
  updateGlobalSaveState();
  renderMaterialPager();
  $('idea-point-save').textContent = '正在保存…';
  $('idea-point-save').disabled = true;
  try {
    const response = await fetchWithRecovery(`/api/materials/${encodeURIComponent(material.item_id)}/idea-points`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title, description, excerpt, ...(selectionMeta ? { excerpt_occurrence: selectionMeta.excerpt_occurrence, excerpt_before: selectionMeta.excerpt_before, excerpt_after: selectionMeta.excerpt_after } : {}) }) });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
    if (state.ideaPointDrafts.get(material.item_id) === submittedDraft) {
      state.ideaPointDrafts.delete(material.item_id);
      if (state.currentMaterial?.item_id === material.item_id) {
        $('idea-point-title').value = '';
        $('idea-point-description').value = '';
        $('idea-point-excerpt').value = '';
        $('idea-point-hint').hidden = true;
        state.selectionExcerpt = null;
      }
    }
    await loadItems();
    if (isCurrentMaterial(material.item_id, token)) {
      showToast('灵感点已保存为独立选题');
      if (selectionMeta) showToast('灵感已保存，仍停留在阅读位置。');
      else openDetail(payload.item.item_id);
    }
  } catch (error) {
    if (isCurrentMaterial(material.item_id, token)) showToast(`灵感点保存失败：${errorText(error)}`, true);
  } finally {
    state.materialSaving = false;
    updateGlobalSaveState();
    renderMaterialPager();
    if (selectionMeta && state.currentMaterial?.item_id === material.item_id) {
      const targetTop = readingScrollTop;
      $('content-scroll').scrollTop = targetTop;
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
        if (state.currentMaterial?.item_id === material.item_id) $('content-scroll').scrollTop = targetTop;
      }));
    }
    if (isCurrentMaterial(material.item_id, token)) {
      $('idea-point-save').textContent = '保存为独立选题';
      $('idea-point-save').disabled = false;
    }
  }
}

export async function prefillMaterialIdeas() {
  if (!state.currentMaterial || copilot.active) return;
  const materialId = state.currentMaterial.item_id;
  const routeToken = state.routeToken;
  copilot.mode = 'chat';
  state.materialAiOpen = true;
  showView('material');
  // 打开素材上下文时会重置对话并清空输入框，所以等同步完成后才预填。
  await syncCopilotContext();
  if (!isCurrentMaterial(materialId, routeToken) || copilot.active) return;
  $('copilot-input').value = '请阅读当前素材「' + state.currentMaterial.title + '」，提炼 3 个可以独立写作的灵感点。每个灵感点给出标题和说明，不要修改任何文件。';
  renderCopilot();
  $('copilot-input').focus();
  if (window.matchMedia('(max-width: 980px)').matches) document.body.classList.add('ai-open');
}
