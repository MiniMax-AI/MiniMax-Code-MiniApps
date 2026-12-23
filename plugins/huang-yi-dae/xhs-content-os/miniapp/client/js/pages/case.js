import { $, copilot, createEl, isAgentAvailableNow, makeButton, state } from '../core/state.js';
import { fetchWithRecovery, loadProjectSettings } from '../core/api.js';
import { setBreadcrumb, showToast } from '../core/ui.js';
import { renderMarkdown } from '../markdown/render.js';
import { joinMarkdownBlocks, splitMarkdownBlocks } from '../markdown/blocks.js';
import { navigate, showView } from '../core/router.js';
import { loadCases } from './cases.js';
import { loadCaseInterview, renderCaseInterview } from './case-interview.js';
import { sendCopilotMessage } from '../copilot/agent.js';
import { recordClientDiagnostic } from '../core/diagnostics.js';
import {
  EXPORT_SCALE,
  PAGE_H,
  PAGE_W,
  XHS_MAX_IMAGES,
  buildLayoutReport,
  buildLayoutTodoPrompt,
  paginateBlocks,
  parseMarkdownToCardModel,
} from '../cards/paginate.mjs';
import {
  measureCardBlocks,
  renderCardPreviewGrid,
  renderContentPageToPngBlob,
  renderCoverToPngBlob,
  syncCardViewportScales,
} from '../cards/renderer.js';

let saveTimer = null;
let caseSaveToken = 0;
let caseVideoSaveToken = 0;
let caseCardsExportToken = 0;

function isCurrentCase(caseId, routeToken) {
  return state.currentCase?.caseId === caseId && state.routeToken === routeToken;
}

window.addEventListener('xhs-case-article-applied', (event) => {
  const applied = event.detail;
  if (!applied || state.currentCase?.caseId !== applied.caseId) return;
  state.currentCase = applied.caseData;
  parseCaseDraft(applied.caseData.article || '');
  state.caseDirty = false;
  $('case-save-state').textContent = '所有更改已保存';
  renderCaseContent();
  void loadCaseHistory();
  if (state.currentCase.format === 'article') void refreshCaseCards(false);
});

function parseCaseDraft(content) {
  const parsed = splitMarkdownBlocks(String(content || ''));
  state.caseBlocks = parsed.blocks;
  state.caseLeadingNewlines = parsed.leadingNewlines;
  state.caseTrailingNewlines = parsed.trailingNewlines;
  state.caseDraft = String(content || '');
  state.caseEditingIndex = -1;
}

function pendingReviewForBlock(index) {
  return state.caseReviews.find((review) => review.status === 'pending' && review.target.blockIndex === index);
}

function renderCaseContent() {
  const caseId = state.currentCase?.caseId;
  const routeToken = state.routeToken;
  const container = $('case-content');
  container.replaceChildren();
  state.caseBlocks.forEach((block, index) => {
    const wrapper = createEl('section', 'article-block' + (state.caseEditingIndex === index ? ' active' : ''));
    if (state.caseEditingIndex === index) {
      const source = createEl('textarea', 'block-source');
      source.value = block.raw;
      source.spellcheck = false;
      source.setAttribute('aria-label', '编辑第 ' + (index + 1) + ' 块 Markdown 源码');
      source.addEventListener('input', () => {
        if (!isCurrentCase(caseId, routeToken)) return;
        block.raw = source.value;
        state.caseDraft = joinMarkdownBlocks(state.caseBlocks, state.caseLeadingNewlines, state.caseTrailingNewlines);
        state.caseDirty = true;
        $('case-save-state').textContent = '有未保存修改';
        window.clearTimeout(saveTimer);
        saveTimer = window.setTimeout(() => { void saveCaseDraft(); }, 800);
      });
      wrapper.appendChild(source);
      window.requestAnimationFrame(() => source.focus());
    } else {
      const rendered = createEl('div', 'block-rendered markdown-body');
      rendered.innerHTML = renderMarkdown(block.raw || '空白块');
      rendered.tabIndex = 0;
      rendered.setAttribute('role', 'button');
      rendered.setAttribute('aria-label', '编辑第 ' + (index + 1) + ' 块');
      const activate = () => {
        if (!isCurrentCase(caseId, routeToken)) return;
        state.caseEditingIndex = index;
        renderCaseContent();
      };
      rendered.addEventListener('click', activate);
      const reference = createEl('button', 'button quiet block-reference', '引用到对话');
      reference.type = 'button';
      reference.setAttribute('aria-label', '引用第 ' + (index + 1) + ' 块到对话');
      reference.addEventListener('click', (event) => {
        event.stopPropagation();
        if (!isCurrentCase(caseId, routeToken)) return;
        addCaseReference(index);
      });
      wrapper.appendChild(reference);
      rendered.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); activate(); } });
      wrapper.appendChild(rendered);
    }
    const review = pendingReviewForBlock(index);
    if (review && state.caseEditingIndex !== index) {
      const diff = createEl('div', 'review-diff');
      diff.append(createEl('div', 'before', review.before), createEl('div', 'after', review.after));
      wrapper.appendChild(diff);
    }
    container.appendChild(wrapper);
  });
}

export function addCaseReference(index) {
  const block = state.caseBlocks[index];
  if (!block || !state.currentCase) return;
  const excerpt = block.raw.trim();
  if (!excerpt) return;
  const id = 'ref-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
  state.caseReferences.push({
    id,
    blockId: 'block-' + index,
    blockIndex: index,
    revision: state.currentCase.revision,
    excerpt,
    before: index > 0 ? state.caseBlocks[index - 1].raw.slice(-200) : '',
    after: index + 1 < state.caseBlocks.length ? state.caseBlocks[index + 1].raw.slice(0, 200) : '',
  });
  renderCaseReferences();
}

export function removeCaseReference(id) {
  state.caseReferences = state.caseReferences.filter((entry) => entry.id !== id);
  renderCaseReferences();
}

export function renderCaseReferences() {
  const container = $('copilot-references');
  if (!container) return;
  container.replaceChildren(...state.caseReferences.map((entry) => {
    const chip = createEl('span', 'composition-chip');
    chip.dataset.referenceId = entry.id;
    chip.append(createEl('span', '', entry.blockId + ' · v' + entry.revision + ' · ' + entry.excerpt.slice(0, 40)));
    const remove = makeButton('移除', 'button quiet', {}, () => removeCaseReference(entry.id));
    remove.setAttribute('aria-label', '移除引用：' + entry.blockId);
    chip.appendChild(remove);
    return chip;
  }));
}

export async function loadCaseReviews() {
  if (!state.currentCase) return;
  const caseId = state.currentCase.caseId;
  const routeToken = state.routeToken;
  try {
    const response = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/reviews', { cache: 'no-store' });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    if (!isCurrentCase(caseId, routeToken)) return;
    state.caseReviews = Array.isArray(payload.reviews) ? payload.reviews : [];
    renderCaseReviewPanel();
    renderCaseContent();
  } catch (error) {
    if (isCurrentCase(caseId, routeToken)) showToast('审阅记录读取失败：' + (error.message || error), true);
  }
}

export function renderCaseReviewPanel() {
  const caseId = state.currentCase?.caseId;
  const routeToken = state.routeToken;
  const pending = state.caseReviews.find((review) => review.status === 'pending');
  $('case-review-section').hidden = !pending && !$('case-review-form').hidden;
  const panel = $('case-review-panel');
  if (!pending) { panel.replaceChildren(); return; }
  panel.replaceChildren();
  const card = createEl('div', 'review-diff');
  card.append(createEl('strong', '', pending.target.blockId + ' · 修订 ' + pending.baseRevision), createEl('div', 'before', pending.before), createEl('div', 'after', pending.after));
  if (pending.reason) card.appendChild(createEl('p', '', pending.reason));
  const actions = createEl('div', 'review-actions');
  const adopt = makeButton('采纳修改', 'button primary', {}, () => {
    if (!isCurrentCase(caseId, routeToken)) return;
    void decideCaseReview(pending.proposalId, 'adopt');
  });
  const keep = makeButton('保留原文', 'button', {}, () => {
    if (!isCurrentCase(caseId, routeToken)) return;
    void decideCaseReview(pending.proposalId, 'keep');
  });
  actions.append(adopt, keep);
  card.appendChild(actions);
  panel.appendChild(card);
}

export async function createCaseReview(event) {
  event.preventDefault();
  if (!state.currentCase) return;
  const caseId = state.currentCase.caseId;
  const routeToken = state.routeToken;
  const blockIndex = Number($('case-review-block').value);
  const block = state.caseBlocks[blockIndex];
  const after = $('case-review-after').value;
  const reason = $('case-review-reason').value;
  if (!block || !after.trim()) { showToast('请选择目标块并填写建议内容。', true); return; }
  try {
    const response = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/reviews', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ blockId: 'block-' + blockIndex, baseRevision: state.currentCase.revision, before: block.raw, after, reason }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    if (!isCurrentCase(caseId, routeToken)) return;
    $('case-review-form').hidden = true;
    $('case-review-after').value = '';
    $('case-review-reason').value = '';
    await loadCaseReviews();
    if (!isCurrentCase(caseId, routeToken)) return;
    showToast('修改建议已创建，等待确认');
  } catch (error) {
    if (isCurrentCase(caseId, routeToken)) showToast('建议创建失败：' + (error.message || error), true);
  }
}

export async function decideCaseReview(reviewId, decision) {
  if (!state.currentCase) return;
  const caseId = state.currentCase.caseId;
  const routeToken = state.routeToken;
  try {
    const response = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/reviews/' + encodeURIComponent(reviewId) + '/decision', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    if (!isCurrentCase(caseId, routeToken)) return;
    await refreshCaseAfterReview(caseId, routeToken);
    if (!isCurrentCase(caseId, routeToken)) return;
    showToast(decision === 'adopt' ? '已采纳修改' : '已保留原文');
  } catch (error) {
    if (!isCurrentCase(caseId, routeToken)) return;
    showToast('审阅处理失败：' + (error.message || error), true);
    await loadCaseReviews();
  }
}

async function refreshCaseAfterReview(caseId, routeToken) {
  const response = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId), { cache: 'no-store' });
  const payload = await response.json();
  if (!response.ok || !isCurrentCase(caseId, routeToken)) return;
  state.currentCase = payload.case;
  parseCaseDraft(payload.case.article);
  state.caseDirty = false;
  renderCaseContent();
  await loadCaseReviews();
  await loadCaseHistory();
}

export async function loadCaseHistory() {
  if (!state.currentCase) return;
  const caseId = state.currentCase.caseId;
  const routeToken = state.routeToken;
  try {
    const response = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/history', { cache: 'no-store' });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    if (!isCurrentCase(caseId, routeToken) || state.currentCase?.caseId !== payload.item.caseId) return;
    const list = $('case-history');
    list.replaceChildren(...payload.versions.map((snapshot) => {
      const row = createEl('li');
      row.append(createEl('strong', '', '第 ' + snapshot.revision + ' 版 · ' + String(snapshot.saved_at || '').slice(0, 19)));
      const restore = makeButton('恢复此版本', 'button quiet', {}, () => {
        if (!isCurrentCase(caseId, routeToken)) return;
        void restoreCaseVersion(snapshot.revision);
      });
      row.appendChild(restore);
      return row;
    }));
    $('case-history-empty').hidden = payload.versions.length > 0;
  } catch (error) {
    if (isCurrentCase(caseId, routeToken)) showToast('历史读取失败：' + (error.message || error), true);
  }
}

export async function saveCaseDraft() {
  window.clearTimeout(saveTimer);
  if (!state.currentCase || state.caseSaving || !state.caseDirty) return;
  const caseId = state.currentCase.caseId;
  const routeToken = state.routeToken;
  const content = state.caseDraft;
  const baseRevision = state.currentCase.revision;
  const saveToken = ++caseSaveToken;
  state.caseSaving = true;
  $('case-save-state').textContent = '正在保存…';
  try {
    const response = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/draft', {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content, baseRevision }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    if (!isCurrentCase(caseId, routeToken)) return;
    state.currentCase = payload.case;
    const draftUnchanged = state.caseDraft === content;
    state.caseDirty = !draftUnchanged;
    $('case-save-state').textContent = draftUnchanged ? '所有更改已保存' : '有未保存修改';
    state.caseSaving = false;
    if (!draftUnchanged) window.setTimeout(() => { void saveCaseDraft(); }, 0);
    await loadCaseHistory();
    if (!isCurrentCase(caseId, routeToken)) return;
    if (state.currentCase.format === 'article') void refreshCaseCards(false);
  } catch (error) {
    if (!isCurrentCase(caseId, routeToken)) return;
    $('case-save-state').textContent = '保存失败';
    showToast('正文保存失败：' + (error.message || error), true);
  } finally {
    if (saveToken === caseSaveToken && isCurrentCase(caseId, routeToken)) state.caseSaving = false;
  }
}

export async function restoreCaseVersion(version) {
  if (!state.currentCase) return;
  const caseId = state.currentCase.caseId;
  const routeToken = state.routeToken;
  try {
    const response = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/history/restore', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ version }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    if (!isCurrentCase(caseId, routeToken)) return;
    state.currentCase = payload.case;
    parseCaseDraft(payload.case.article);
    state.caseDirty = false;
    $('case-save-state').textContent = '已恢复为新版本';
    renderCaseContent();
    await loadCaseHistory();
    if (!isCurrentCase(caseId, routeToken)) return;
    showToast('已恢复为新版本');
  } catch (error) {
    if (isCurrentCase(caseId, routeToken)) showToast('恢复失败：' + (error.message || error), true);
  }
}

async function updateOpening(status, caseId, routeToken) {
  if (!isCurrentCase(caseId, routeToken)) return false;
  try {
    const response = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/opening', {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    if (!isCurrentCase(caseId, routeToken)) return false;
    state.currentCase.opening = payload.case.opening;
    $('case-opening-state').textContent = '开场：' + (payload.case.opening?.status || 'pending');
    return true;
  } catch (error) {
    if (isCurrentCase(caseId, routeToken)) recordClientDiagnostic({ level: 'warn', event: 'case.opening_save_failed', code: error && error.code ? error.code : 'OPENING_SAVE_FAILED', message: error && error.message ? error.message : String(error || ''), stage: 'case.opening', caseId });
    return false;
  }
}

async function maybeStartCaseOpening() {
  const currentCase = state.currentCase;
  if (!currentCase || state.caseInterview?.enabled) return;
  if (!isAgentAvailableNow() || !copilot.loaded || copilot.messages.length) return;
  if (currentCase.opening?.status === 'completed') return;
  const caseId = currentCase.caseId;
  const routeToken = state.routeToken;
  if (!await updateOpening('running', caseId, routeToken) || !isCurrentCase(caseId, routeToken)) return;
  const ideaTitles = currentCase.ideas.map((idea) => idea.title).join('、');
  $('copilot-input').value = '这是新案例「' + currentCase.title + '」。创作意图：' + (currentCase.intent || '留空') + '。选用灵感：' + ideaTitles + '。请结合这些真实内容，主动问一个具体、短小的问题，帮助我确定第一个创作动作。不要修改文件。';
  await sendCopilotMessage({ preventDefault() {} });
  if (!isCurrentCase(caseId, routeToken)) return;
  await updateOpening('completed', caseId, routeToken);
}

export async function loadLibrarySources() {
  const caseId = state.currentCase?.caseId;
  const routeToken = state.routeToken;
  try {
    const [sourcesResponse, examplesResponse] = await Promise.all([
      fetchWithRecovery('/api/library/sources', { cache: 'no-store' }),
      fetchWithRecovery('/api/library/style-examples?topic=' + encodeURIComponent(state.currentCase?.intent || ''), { cache: 'no-store' }),
    ]);
    const sourcesPayload = await sourcesResponse.json();
    const examplesPayload = await examplesResponse.json();
    if (!sourcesResponse.ok) throw new Error(sourcesPayload.error || 'HTTP ' + sourcesResponse.status);
    if (!examplesResponse.ok) throw new Error(examplesPayload.error || 'HTTP ' + examplesResponse.status);
    if (caseId && !isCurrentCase(caseId, routeToken)) return;
    $('case-library-sources').replaceChildren(...(sourcesPayload.sources || []).map((source) => {
      const row = document.createElement('li');
      const toggle = document.createElement('button');
      toggle.type = 'button'; toggle.className = 'button quiet block-reference';
      toggle.textContent = source.enabled ? '停用' : '启用';
      toggle.dataset.librarySourceId = source.id;
      row.append(document.createElement('strong'), document.createElement('span'));
      row.children[0].textContent = source.label + ' · ' + source.type + ' · ' + (source.readable ? '可读取' : '不可读取') + ' · ' + (source.version || '版本未记录');
      row.children[1].textContent = source.path;
      row.appendChild(toggle);
      return row;
    }));
    $('case-style-examples').replaceChildren(...(examplesPayload.examples || []).map((example) => {
      const row = document.createElement('li');
      row.append(document.createElement('strong'), document.createElement('span'), document.createElement('span'));
      row.children[0].textContent = example.title + ' · ' + example.origin;
      row.children[1].textContent = example.reason || '';
      row.children[2].textContent = example.sourcePath + (example.version ? ' · ' + example.version : '');
      return row;
    }));
  } catch (error) {
    if (!caseId || isCurrentCase(caseId, routeToken)) showToast('来源读取失败：' + (error.message || error), true);
  }
}

export async function registerLibrarySource(event) {
  event.preventDefault();
  const payload = { id: $('case-library-id').value.trim(), type: $('case-library-type').value, path: $('case-library-path').value.trim(), label: $('case-library-label').value.trim(), version: $('case-library-version').value.trim() };
  if (!payload.path) { showToast('请填写本地路径。', true); return; }
  try {
    const response = await fetchWithRecovery('/api/library/sources', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'HTTP ' + response.status);
    showToast(result.source.readable ? '来源已登记并可读取' : '来源已登记，但当前不可读取');
    await loadLibrarySources();
  } catch (error) {
    showToast('来源登记失败：' + (error.message || error), true);
  }
}

export async function toggleLibrarySource(sourceId) {
  const row = document.querySelector('[data-library-source-id="' + sourceId + '"]');
  const enabled = row?.textContent !== '停用';
  try {
    const response = await fetchWithRecovery('/api/library/sources/' + encodeURIComponent(sourceId), { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled }) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'HTTP ' + response.status);
    await loadLibrarySources();
  } catch (error) { showToast('来源状态更新失败：' + (error.message || error), true); }
}
let styleComparisonStyles = [];
let caseNarrationDefaults = null;

export async function loadStyleComparison() {
  const caseId = state.currentCase?.caseId;
  const routeToken = state.routeToken;
  try {
    const response = await fetchWithRecovery('/api/library/style-examples?topic=' + encodeURIComponent(state.currentCase?.intent || ''), { cache: 'no-store' });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    if (!caseId || !isCurrentCase(caseId, routeToken)) return;
    styleComparisonStyles = Array.isArray(payload.examples) ? payload.examples : [];
    renderStyleComparison();
    renderSampleGroup();
  } catch (error) {
    if (!caseId || isCurrentCase(caseId, routeToken)) showToast('风格示例读取失败：' + (error.message || error), true);
  }
}

function renderStyleComparison() {
  const caseId = state.currentCase?.caseId;
  const routeToken = state.routeToken;
  const sceneSelect = $('case-compare-scene');
  const plan = state.caseVideo?.plan;
  if (sceneSelect && plan) {
    const current = sceneSelect.value;
    sceneSelect.replaceChildren(...plan.scenes.map((scene) => {
      const option = document.createElement('option');
      option.value = scene.id; option.textContent = scene.id + ' · ' + (scene.onScreenText || scene.pointTitle || '');
      return option;
    }));
    if (current && plan.scenes.some((scene) => scene.id === current)) sceneSelect.value = current;
  }
  const stylesBox = $('case-compare-styles');
  if (stylesBox) stylesBox.replaceChildren(...styleComparisonStyles.map((style) => {
    const label = document.createElement('label'); label.className = 'case-compare-style';
    const input = document.createElement('input'); input.type = 'checkbox'; input.value = style.styleId; input.dataset.compareStyle = style.styleId;
    label.append(input, document.createTextNode(style.title + ' · ' + style.origin));
    return label;
  }));
  const comparison = plan?.styleComparison;
  const grid = $('case-compare-grid');
  if (grid) grid.replaceChildren(...(comparison?.baselines || []).map((baseline) => {
    const figure = document.createElement('figure');
    const caption = document.createElement('figcaption'); caption.textContent = baseline.styleId + ' · ' + baseline.status;
    figure.appendChild(caption);
    if (baseline.file) { const img = document.createElement('img'); img.src = baseline.file; img.alt = '比较图：' + baseline.styleId; figure.appendChild(img); }
    if (baseline.status !== 'ready') {
      const retry = makeButton('只重试这张', 'button quiet block-reference', {}, () => {
        if (!isCurrentCase(caseId, routeToken)) return;
        void generateStyleImage(baseline.styleId, true);
      });
      figure.appendChild(retry);
    }
    return figure;
  }));
}

async function loadCaseRenderModule(code) {
  const blobUrl = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
  try { return await import(blobUrl); } finally { URL.revokeObjectURL(blobUrl); }
}

async function renderComparisonCanvas(styleId, scene) {
  const plan = state.caseVideo.plan;
  const module = await loadCaseRenderModule($('case-video-code').value);
  const canvas = document.createElement('canvas');
  canvas.width = plan.width; canvas.height = plan.height;
  const context = canvas.getContext('2d');
  const styledPlan = JSON.parse(JSON.stringify(plan));
  styledPlan.style = styleId;
  module.drawFrame(context, styledPlan, scene.startSeconds + 0.01, canvas.width, canvas.height);
  return new Promise((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('画布出图失败')), 'image/png'));
}

export async function generateStyleImage(styleId, retry = false) {
  const caseId = state.currentCase?.caseId;
  const routeToken = state.routeToken;
  const plan = state.caseVideo?.plan;
  const sceneId = $('case-compare-scene').value;
  const scene = plan?.scenes.find((entry) => entry.id === sceneId);
  if (!plan || !scene) throw new Error('请先选择镜头');
  const blob = await renderComparisonCanvas(styleId, scene);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (!isCurrentCase(caseId, routeToken)) return null;
  const path = '/api/cases/' + encodeURIComponent(caseId) + '/video/comparisons/' + encodeURIComponent(styleId) + (retry ? '/retry' : '');
  const response = await fetchWithRecovery(path, { method: retry ? 'POST' : 'PUT', headers: { 'content-type': 'image/png' }, body: bytes });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
  if (!isCurrentCase(caseId, routeToken)) return null;
  state.caseVideo.plan = payload.plan;
  renderStyleComparison();
  return payload;
}

export async function generateStyleComparison() {
  const caseId = state.currentCase?.caseId;
  const routeToken = state.routeToken;
  const selected = [...document.querySelectorAll('[data-compare-style]:checked')].map((input) => input.value);
  if (selected.length !== 3) { showToast('请先选择 3 个不同风格。', true); return; }
  const sceneId = $('case-compare-scene').value;
  if (!sceneId) { showToast('请先选择镜头。', true); return; }
  try {
    const response = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/video/comparisons', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sceneId, styleIds: selected }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    if (!isCurrentCase(caseId, routeToken)) return;
    state.caseVideo.plan = payload.plan;
    for (const styleId of selected) {
      if (!isCurrentCase(caseId, routeToken)) return;
      try { await generateStyleImage(styleId); } catch (error) { recordClientDiagnostic({ level: 'warn', event: 'case.compare_image_failed', code: error && error.code ? error.code : 'COMPARE_IMAGE_FAILED', message: error && error.message ? error.message : String(error || ''), stage: 'case.video.compare', caseId }); }
      if (!isCurrentCase(caseId, routeToken)) return;
    }
    const refreshed = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/video', { cache: 'no-store' });
    const refreshedPayload = await refreshed.json();
    if (!refreshed.ok) throw new Error(refreshedPayload.error || 'HTTP ' + refreshed.status);
    if (!isCurrentCase(caseId, routeToken)) return;
    state.caseVideo = refreshedPayload;
    renderStyleComparison();
    showToast('三图比较已生成');
  } catch (error) {
    if (isCurrentCase(caseId, routeToken)) showToast('比较生成失败：' + (error.message || error), true);
  }
}
export function renderSampleGroup() {
  const caseId = state.currentCase?.caseId;
  const routeToken = state.routeToken;
  const plan = state.caseVideo?.plan;
  const chapterSelect = $('case-sample-chapter');
  const styleSelect = $('case-sample-style');
  if (chapterSelect && plan) {
    const current = chapterSelect.value;
    chapterSelect.replaceChildren(...plan.chapters.map((chapter) => {
      const option = document.createElement('option'); option.value = chapter.id; option.textContent = chapter.title; return option;
    }));
    if (current && plan.chapters.some((chapter) => chapter.id === current)) chapterSelect.value = current;
    else if (plan.sampleGroup?.chapterId) chapterSelect.value = plan.sampleGroup.chapterId;
  }
  if (styleSelect) {
    const current = styleSelect.value;
    styleSelect.replaceChildren(...styleComparisonStyles.map((style) => {
      const option = document.createElement('option'); option.value = style.styleId; option.textContent = style.title + ' · ' + style.origin; return option;
    }));
    const preferred = plan?.sampleGroup?.styleId || current;
    if (preferred && styleComparisonStyles.some((style) => style.styleId === preferred)) styleSelect.value = preferred;
  }
  const group = plan?.sampleGroup;
  $('case-sample-state').textContent = group ? ('样片组 ' + group.id + ' · 第 ' + group.revision + ' 版 · ' + group.status + ' · ' + group.nodes.filter((node) => node.status === 'ready').length + '/' + group.nodes.length + ' 已生成') : '尚未生成样片组。';
  $('case-sample-approve').disabled = !group || group.status !== 'ready';
  $('case-sample-grid').replaceChildren(...(group?.nodes || []).map((node) => {
    const figure = document.createElement('figure');
    const caption = document.createElement('figcaption'); caption.textContent = node.sceneId + ' · ' + node.status;
    figure.appendChild(caption);
    if (node.file) { const img = document.createElement('img'); img.src = node.file; img.alt = '章节样片：' + node.sceneId; figure.appendChild(img); }
    const redo = makeButton('只重做这张', 'button quiet block-reference', {}, () => {
      if (!isCurrentCase(caseId, routeToken)) return;
      void generateSampleImage(node.sceneId, true);
    });
    redo.dataset.sampleSceneId = node.sceneId; redo.dataset.sampleRedo = 'true';
    figure.appendChild(redo);
    return figure;
  }));
}

export async function prepareSampleGroup() {
  const caseId = state.currentCase?.caseId;
  const routeToken = state.routeToken;
  const styleId = $('case-sample-style').value;
  const chapterId = $('case-sample-chapter').value;
  if (!styleId || !chapterId) { showToast('请选择风格和章节。', true); return; }
  try {
    const response = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/video/samples', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ styleId, chapterId }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    if (!isCurrentCase(caseId, routeToken)) return;
    state.caseVideo.plan = payload.plan;
    renderSampleGroup();
    for (const node of payload.sampleGroup.nodes) {
      if (!isCurrentCase(caseId, routeToken)) return;
      try { await generateSampleImage(node.sceneId); } catch (error) { recordClientDiagnostic({ level: 'warn', event: 'case.sample_image_failed', code: error && error.code ? error.code : 'SAMPLE_IMAGE_FAILED', message: error && error.message ? error.message : String(error || ''), stage: 'case.video.samples', caseId }); }
      if (!isCurrentCase(caseId, routeToken)) return;
    }
    showToast('章节样片组已生成');
  } catch (error) { if (isCurrentCase(caseId, routeToken)) showToast('样片组生成失败：' + (error.message || error), true); }
}

async function renderSampleCanvas(sceneId) {
  const plan = state.caseVideo.plan;
  const scene = plan.scenes.find((entry) => entry.id === sceneId);
  if (!scene) throw new Error('镜头不存在');
  const module = await loadCaseRenderModule($('case-video-code').value);
  const canvas = document.createElement('canvas'); canvas.width = plan.width; canvas.height = plan.height;
  const styledPlan = JSON.parse(JSON.stringify(plan)); styledPlan.style = plan.sampleGroup?.styleId || plan.style || '';
  module.drawFrame(canvas.getContext('2d'), styledPlan, scene.startSeconds + 0.01, canvas.width, canvas.height);
  return new Promise((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('画布出图失败')), 'image/png'));
}

export async function generateSampleImage(sceneId, redo = false) {
  const caseId = state.currentCase?.caseId;
  const routeToken = state.routeToken;
  try {
    const blob = await renderSampleCanvas(sceneId);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (!isCurrentCase(caseId, routeToken)) return null;
    const path = '/api/cases/' + encodeURIComponent(caseId) + '/video/samples/' + encodeURIComponent(sceneId) + (redo ? '/redo' : '');
    const response = await fetchWithRecovery(path, { method: redo ? 'POST' : 'PUT', headers: { 'content-type': 'image/png' }, body: bytes });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    if (!isCurrentCase(caseId, routeToken)) return null;
    state.caseVideo.plan = payload.plan;
    renderSampleGroup();
    return payload;
  } catch (error) {
    if (isCurrentCase(caseId, routeToken)) showToast('样片生成失败：' + (error.message || error), true);
    throw error;
  }
}

export async function approveSampleGroup() {
  const caseId = state.currentCase?.caseId;
  const routeToken = state.routeToken;
  const group = state.caseVideo?.plan?.sampleGroup;
  if (!group) return;
  try {
    const response = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/video/samples/approve', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sampleGroupId: group.id }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    if (!isCurrentCase(caseId, routeToken)) return;
    state.caseVideo.plan = payload.plan;
    renderSampleGroup();
    showToast('样片组已批准');
  } catch (error) { if (isCurrentCase(caseId, routeToken)) showToast('批准失败：' + (error.message || error), true); }
}
export function renderCasePreview() {
  const plan = state.caseVideo?.plan;
  const group = plan?.sampleGroup;
  const approved = group?.status === 'approved' && group.approval;
  const chapterSelect = $('case-preview-chapter');
  if (chapterSelect && plan) {
    const current = chapterSelect.value;
    chapterSelect.replaceChildren(...plan.chapters.map((chapter) => {
      const option = document.createElement('option'); option.value = chapter.id;
      option.textContent = chapter.title + ' · ' + chapter.startSeconds + '-' + chapter.endSeconds + ' 秒';
      return option;
    }));
    if (plan.chapters.some((chapter) => chapter.id === current)) chapterSelect.value = current;
    const chapter = plan.chapters.find((entry) => entry.id === chapterSelect.value);
    if (chapter && !state.casePreviewRendering && !state.casePreviewMessage) { $('case-preview-start').value = chapter.startSeconds; $('case-preview-end').value = chapter.endSeconds; }
  }
  $('case-preview-generate').disabled = !approved || state.casePreviewRendering;
  $('case-preview-cancel').disabled = !state.casePreviewRendering;
  $('case-preview-state').textContent = state.casePreviewMessage || (approved ? '样片组已批准，可以生成区间预览。' : '需要先批准当前整组样片。');
  $('case-preview-list').replaceChildren(...(plan?.previews || []).map((preview) => {
    const row = document.createElement('li');
    row.textContent = preview.sourceRange.startSeconds + '-' + preview.sourceRange.endSeconds + ' 秒 → 输出 ' + preview.outputDurationSeconds + ' 秒 · ' + preview.status;
    return row;
  }));
}

export function cancelCasePreview() {
  if (!state.casePreviewRendering) return;
  state.casePreviewToken += 1;
  const cleanup = state.casePreviewCleanup;
  state.casePreviewCleanup = null;
  if (cleanup) cleanup();
  state.casePreviewRendering = false;
  state.casePreviewMessage = '预览生成已取消，可重新生成。';
  $('case-preview-state').textContent = state.casePreviewMessage;
  renderCasePreview();
}

export async function generateCasePreview(useChapter = false) {
  if (!state.currentCase || !state.caseVideo || state.casePreviewRendering) return;
  const caseId = state.currentCase.caseId;
  const routeToken = state.routeToken;
  const plan = state.caseVideo.plan;
  if (plan.sampleGroup?.status !== 'approved') { showToast('请先批准当前样片组。', true); return; }
  if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) { showToast('当前宿主浏览器不支持 Canvas 视频录制。', true); return; }
  const token = ++state.casePreviewToken;
  let startSeconds = Number($('case-preview-start').value);
  let endSeconds = Number($('case-preview-end').value);
  let chapterId = '';
  if (useChapter) {
    const chapter = plan.chapters.find((entry) => entry.id === $('case-preview-chapter').value);
    if (!chapter) { showToast('请选择章节。', true); return; }
    chapterId = chapter.id; startSeconds = chapter.startSeconds; endSeconds = chapter.endSeconds;
  }
  if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds) || startSeconds < 0 || endSeconds <= startSeconds || endSeconds > plan.durationSeconds) { showToast('预览区间无效，请检查全片起止秒。', true); return; }
  state.casePreviewRendering = true;
  renderCasePreview();
  state.casePreviewMessage = '正在准备区间预览…';
  $('case-preview-state').textContent = state.casePreviewMessage;
  let cleanup = null;
  try {
    const prepareResponse = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/video/previews', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ range: { startSeconds, endSeconds }, chapterId: chapterId || undefined }),
    });
    const prepared = await prepareResponse.json();
    if (!prepareResponse.ok) throw new Error(prepared.error || 'HTTP ' + prepareResponse.status);
    if (token !== state.casePreviewToken || !isCurrentCase(caseId, routeToken)) return;
    state.caseVideo.plan = prepared.plan;
    const preview = prepared.preview;
    const module = await loadCaseRenderModule($('case-video-code').value);
    if (token !== state.casePreviewToken || !isCurrentCase(caseId, routeToken)) return;
    const canvas = document.createElement('canvas');
    canvas.width = plan.width; canvas.height = plan.height;
    canvas.style.cssText = 'position:absolute;width:1px;height:1px;opacity:0;pointer-events:none;';
    document.getElementById('case-video-section')?.appendChild(canvas);
    const context = canvas.getContext('2d');
    module.drawFrame(context, plan, startSeconds, canvas.width, canvas.height);
    const stream = canvas.captureStream(plan.fps);
    const mimeType = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((value) => MediaRecorder.isTypeSupported(value));
    if (!mimeType) throw new Error('当前浏览器没有可用的 WebM 编码器');
    const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 6_000_000 });
    const chunks = [];
    recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
    const stopped = new Promise((resolveStopped, rejectStopped) => {
      recorder.onstop = resolveStopped;
      recorder.onerror = (event) => rejectStopped(event.error || new Error('视频录制失败'));
    });
    let frameRequest = 0; let frameTimer = 0; let cancelled = false;
    cleanup = () => { cancelled = true; window.clearInterval(frameTimer); if (recorder.state !== 'inactive') recorder.stop(); stream.getTracks().forEach((track) => track.stop()); };
    state.casePreviewCleanup = cleanup;
    module.drawFrame(context, plan, startSeconds, canvas.width, canvas.height);
    recorder.start(50);
    const startedAt = performance.now();
    const durationMs = preview.outputDurationSeconds * 1000;
    await new Promise((resolveFrames, rejectFrames) => {
      let frameIndex = 0;
      let settled = false;
      const finish = () => { if (!settled) { settled = true; window.clearInterval(frameTimer); resolveFrames(); } };
      const tick = () => {
        if (cancelled || token !== state.casePreviewToken || !isCurrentCase(caseId, routeToken)) { finish(); return; }
        try {
          const elapsedSeconds = Math.min(preview.outputDurationSeconds, frameIndex / plan.fps);
          const fullSeconds = startSeconds + elapsedSeconds;
          module.drawFrame(context, plan, fullSeconds, canvas.width, canvas.height);
          frameIndex += 1;
          state.casePreviewMessage = '正在生成 ' + elapsedSeconds.toFixed(1) + ' / ' + preview.outputDurationSeconds + ' 秒（全片 ' + fullSeconds.toFixed(1) + ' 秒）';
          $('case-preview-state').textContent = state.casePreviewMessage;
          if (elapsedSeconds >= preview.outputDurationSeconds) finish();
        } catch (error) { window.clearInterval(frameTimer); rejectFrames(error); }
      };
      tick();
      if (!settled) frameTimer = window.setInterval(tick, Math.max(16, Math.floor(1000 / Math.max(12, plan.fps))));
    });
    if (cancelled || token !== state.casePreviewToken || !isCurrentCase(caseId, routeToken)) return;
    try { recorder.requestData(); } catch { /* 停止时仍会触发最后数据块 */ }
    recorder.stop();
    await stopped;
    stream.getTracks().forEach((track) => track.stop());
    const blob = new Blob(chunks, { type: mimeType });
    if (!blob.size) throw new Error('录制结果为空');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (token !== state.casePreviewToken || !isCurrentCase(caseId, routeToken)) return;
    const recordResponse = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/video/previews/' + encodeURIComponent(preview.id), {
      method: 'PUT', headers: { 'content-type': 'image/webm' }, body: bytes,
    });
    const recorded = await recordResponse.json();
    if (!recordResponse.ok) throw new Error(recorded.error || 'HTTP ' + recordResponse.status);
    if (token !== state.casePreviewToken || !isCurrentCase(caseId, routeToken)) return;
    state.caseVideo.plan = recorded.plan;
    const video = $('case-preview-video');
    video.src = recorded.preview.file + '?t=' + Date.now();
    video.hidden = false;
    renderCasePreview();
    state.casePreviewMessage = '预览已生成：全片 ' + preview.sourceRange.startSeconds + '-' + preview.sourceRange.endSeconds + ' 秒，输出 ' + preview.outputDurationSeconds + ' 秒。';
    $('case-preview-state').textContent = state.casePreviewMessage;
  } catch (error) {
    if (token === state.casePreviewToken && isCurrentCase(caseId, routeToken)) { state.casePreviewMessage = '预览失败：' + (error.message || error); $('case-preview-state').textContent = state.casePreviewMessage; }
  } finally {
    if (cleanup) cleanup();
    if (token === state.casePreviewToken && isCurrentCase(caseId, routeToken)) { state.casePreviewCleanup = null; }
    if (token === state.casePreviewToken && isCurrentCase(caseId, routeToken)) { state.casePreviewRendering = false; renderCasePreview(); }
  }
}
async function loadCaseNarrationDefaults() {
  const caseId = state.currentCase?.caseId;
  const routeToken = state.routeToken;
  try {
    caseNarrationDefaults = await loadProjectSettings();
  } catch (error) {
    caseNarrationDefaults = null;
    const note = $('case-narration-default');
    if (note && (!caseId || isCurrentCase(caseId, routeToken))) note.textContent = '项目默认音色读取失败：' + (error.message || error);
    return;
  }
  if (!caseId || isCurrentCase(caseId, routeToken)) renderCaseNarration();
}

function effectiveNarrationVoice(segment, plan) {
  const caseVoice = plan.audio?.voice || {};
  const voiceId = segment?.voiceId || caseVoice.voiceId || caseNarrationDefaults?.narrationVoiceId || '宿主默认';
  const speed = segment?.speed ?? caseVoice.speed ?? caseNarrationDefaults?.narrationSpeed ?? 1;
  const emotion = segment?.emotion || caseVoice.emotion || caseNarrationDefaults?.narrationEmotion || 'neutral';
  return { voiceId, speed, emotion };
}

export function renderCaseNarration() {
  const plan = state.caseVideo?.plan;
  const defaultNote = $('case-narration-default');
  if (!plan || !defaultNote) return;
  defaultNote.textContent = caseNarrationDefaults
    ? '项目默认音色：' + (caseNarrationDefaults.narrationVoiceId || '（未设置，用宿主默认）') + ' · 默认语速 ' + (caseNarrationDefaults.narrationSpeed ?? 1) + ' · 默认情绪 ' + (caseNarrationDefaults.narrationEmotion || 'neutral')
    : '项目默认音色读取中…';
  const caseVoice = plan.audio?.voice || { voiceId: '', speed: null, emotion: '' };
  if (document.activeElement?.id !== 'case-voice-id') $('case-voice-id').value = caseVoice.voiceId || '';
  if (document.activeElement?.id !== 'case-voice-speed') $('case-voice-speed').value = caseVoice.speed ?? '';
  if (document.activeElement?.id !== 'case-voice-emotion') $('case-voice-emotion').value = caseVoice.emotion || '';
  const sceneSelect = $('case-narration-scene');
  const current = sceneSelect.value;
  const spoken = plan.scenes.filter((scene) => (scene.narration || '').trim() || (plan.audio?.narration || []).some((segment) => segment.sceneId === scene.id && (segment.text || '').trim()));
  sceneSelect.replaceChildren(...spoken.map((scene) => {
    const option = document.createElement('option');
    option.value = scene.id;
    option.textContent = scene.id + ' · ' + scene.startSeconds + '-' + scene.endSeconds + ' 秒 · ' + (scene.narration || '').slice(0, 30);
    return option;
  }));
  if (!spoken.length) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = '暂无口播镜头（纯视觉案例无需配音）';
    sceneSelect.appendChild(option);
  } else if (current && spoken.some((scene) => scene.id === current)) {
    sceneSelect.value = current;
  }
  syncCaseNarrationSegmentInputs();
  const list = $('case-narration-list');
  list.replaceChildren(...(plan.audio?.narration || []).map((segment) => {
    const effective = effectiveNarrationVoice(segment, plan);
    const row = document.createElement('li');
    let text = segment.sceneId + ' · ' + segment.status + ' · 实际使用音色 ' + effective.voiceId + ' · 语速 ' + effective.speed + ' · 情绪 ' + effective.emotion;
    if (segment.measuredSeconds !== null && segment.measuredSeconds !== undefined) {
      text += ' · 预估 ' + segment.estimatedSeconds + ' 秒 → 实际 ' + segment.measuredSeconds + ' 秒';
    }
    row.textContent = text;
    return row;
  }));
}

export function syncCaseNarrationSegmentInputs() {
  const plan = state.caseVideo?.plan;
  const sceneId = $('case-narration-scene')?.value || '';
  const segment = plan?.audio?.narration?.find((entry) => entry.sceneId === sceneId);
  if (document.activeElement?.id !== 'case-narration-voice') $('case-narration-voice').value = segment?.voiceId || '';
  if (document.activeElement?.id !== 'case-narration-speed') $('case-narration-speed').value = segment?.speed ?? '';
  if (document.activeElement?.id !== 'case-narration-emotion') $('case-narration-emotion').value = segment?.emotion || '';
}

export async function saveCaseNarrationSegment() {
  if (!state.currentCase || !state.caseVideo) return;
  const caseId = state.currentCase.caseId;
  const routeToken = state.routeToken;
  const sceneId = $('case-narration-scene').value;
  if (!sceneId) { showToast('请先选择有口播的镜头。', true); return; }
  const speedRaw = $('case-narration-speed').value.trim();
  const speed = speedRaw === '' ? null : Number(speedRaw);
  if (speed !== null && (!Number.isFinite(speed) || speed < 0.5 || speed > 2)) { showToast('语速请填 0.5 到 2 之间，留空表示沿用。', true); return; }
  const voiceId = $('case-narration-voice').value.trim();
  const emotion = $('case-narration-emotion').value;
  // 先保存分镜里的口播文本，再存这一段的音色覆盖，避免段文本停留在旧稿。
  if (!await saveCaseVideo() || !isCurrentCase(caseId, routeToken)) return;
  try {
    const response = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/video/audio/narration', {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sceneId, voiceId, speed, emotion }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    if (!isCurrentCase(caseId, routeToken)) return;
    state.caseVideo.plan = payload.plan;
    renderCaseNarration();
    $('case-narration-state').textContent = '已保存 ' + sceneId + ' 的配音设置；项目默认音色未改动。';
    showToast('本段配音设置已保存');
  } catch (error) {
    if (isCurrentCase(caseId, routeToken)) showToast('配音设置保存失败：' + (error.message || error), true);
  }
}

export async function calibrateCaseNarration() {
  if (!state.currentCase || !state.caseVideo) return;
  const caseId = state.currentCase.caseId;
  const routeToken = state.routeToken;
  const sceneId = $('case-narration-scene').value;
  if (!sceneId) { showToast('请先选择有口播的镜头。', true); return; }
  const measuredSeconds = Number($('case-narration-measured').value);
  if (!Number.isFinite(measuredSeconds) || measuredSeconds <= 0) { showToast('请填写大于 0 的实际配音秒数。', true); return; }
  // 校时按磁盘上的分镜重排，所以先把当前编辑保存，再按真实时长平移后续时间码。
  if (!await saveCaseVideo() || !isCurrentCase(caseId, routeToken)) return;
  try {
    const response = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/video/audio/timing', {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sceneId, measuredSeconds }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    if (!isCurrentCase(caseId, routeToken)) return;
    state.caseVideo.plan = payload.plan;
    renderCaseVideo();
    renderSampleGroup();
    renderCasePreview();
    renderCaseNarration();
    $('case-narration-state').textContent = '已按实际时长校准：' + sceneId + ' 预估 ' + payload.segment.estimatedSeconds + ' 秒 → 实际 ' + payload.segment.measuredSeconds + ' 秒，后续镜头已平移。';
    showToast('时长校准完成');
  } catch (error) {
    if (isCurrentCase(caseId, routeToken)) showToast('时长校准失败：' + (error.message || error), true);
  }
}

export function renderCaseAudio() {
  const plan = state.caseVideo?.plan;
  if (!plan) return;
  const musicScene = $('case-music-scene');
  const musicCurrent = musicScene.value;
  musicScene.replaceChildren();
  const all = document.createElement('option');
  all.value = '';
  all.textContent = '全片';
  musicScene.appendChild(all);
  for (const scene of plan.scenes) {
    const option = document.createElement('option');
    option.value = scene.id;
    option.textContent = scene.id + ' · ' + scene.startSeconds + '-' + scene.endSeconds + ' 秒';
    musicScene.appendChild(option);
  }
  if (musicCurrent && plan.scenes.some((scene) => scene.id === musicCurrent)) musicScene.value = musicCurrent;
  const effectScene = $('case-effect-scene');
  const effectCurrent = effectScene.value;
  effectScene.replaceChildren(...plan.scenes.map((scene) => {
    const option = document.createElement('option');
    option.value = scene.id;
    option.textContent = scene.id + ' · ' + scene.startSeconds + '-' + scene.endSeconds + ' 秒';
    return option;
  }));
  if (effectCurrent && plan.scenes.some((scene) => scene.id === effectCurrent)) effectScene.value = effectCurrent;
  $('case-music-list').replaceChildren(...(plan.audio?.music || []).map((cue) => {
    const row = document.createElement('li');
    row.textContent = cue.trackId + (cue.label ? '（' + cue.label + '）' : '') + ' · ' + (cue.enabled ? '启用' : '停用') + ' · ' + cue.action
      + (cue.context ? ' · 场景 ' + cue.context : '') + (cue.sceneId ? ' · 镜头 ' + cue.sceneId : ' · 全片')
      + (cue.startSeconds !== null && cue.startSeconds !== undefined ? ' · ' + cue.startSeconds + '-' + cue.endSeconds + ' 秒' : '')
      + ' · 音量 ' + cue.volume + ' · 原因：' + (cue.reason || '（未说明）');
    return row;
  }));
  $('case-effect-list').replaceChildren(...(plan.audio?.effects || []).map((cue) => {
    const row = document.createElement('li');
    row.textContent = cue.sceneId + ' · ' + cue.kind + ' · ' + (cue.enabled ? '启用' : '停用') + ' · 音量 ' + cue.volume + ' · 原因：' + (cue.reason || '（未说明）');
    return row;
  }));
}

export async function loadAudioExperiences() {
  const caseId = state.currentCase?.caseId;
  const routeToken = state.routeToken;
  try {
    const response = await fetchWithRecovery('/api/library/audio-experiences', { cache: 'no-store' });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    if (caseId && !isCurrentCase(caseId, routeToken)) return;
    $('case-audio-experiences').replaceChildren(...(payload.experiences || []).slice(0, 10).map((entry) => {
      const row = document.createElement('li');
      const name = entry.scope === 'effect' ? entry.effectKind : entry.trackId;
      row.textContent = entry.scope + ' · ' + (name || '（未命名）') + ' · ' + (entry.context || '未标场景') + ' · ' + entry.action
        + ' · 原因：' + (entry.reason || '（未说明）') + (entry.feedback ? ' · 反馈：' + entry.feedback : '')
        + ' · 来自案例 ' + (entry.caseId || '未知');
      return row;
    }));
  } catch (error) {
    if (!caseId || isCurrentCase(caseId, routeToken)) showToast('音频经验读取失败：' + (error.message || error), true);
  }
}

function optionalNumber(input) {
  const raw = input.value.trim();
  return raw === '' ? null : Number(raw);
}

export async function saveCaseMusicCue() {
  if (!state.currentCase || !state.caseVideo) return;
  const caseId = state.currentCase.caseId;
  const routeToken = state.routeToken;
  const trackId = $('case-music-track').value.trim();
  if (!trackId) { showToast('请填写曲目 ID。', true); return; }
  try {
    const response = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/video/audio/music', {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        trackId,
        label: $('case-music-label').value.trim(),
        context: $('case-music-context').value.trim(),
        sceneId: $('case-music-scene').value,
        startSeconds: optionalNumber($('case-music-start')),
        endSeconds: optionalNumber($('case-music-end')),
        volume: optionalNumber($('case-music-volume')),
        enabled: $('case-music-enabled').checked,
        action: $('case-music-action').value,
        reason: $('case-music-reason').value.trim(),
        feedback: $('case-music-feedback').value.trim(),
      }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    if (!isCurrentCase(caseId, routeToken)) return;
    state.caseVideo.plan = payload.plan;
    renderCaseAudio();
    void loadAudioExperiences();
    $('case-audio-state').textContent = '音乐配置已保存：' + trackId + (payload.experience ? '，已记入项目经验。' : '（未写原因或反馈，本次不记经验）');
    showToast('音乐配置已保存');
  } catch (error) {
    if (isCurrentCase(caseId, routeToken)) showToast('音乐配置保存失败：' + (error.message || error), true);
  }
}

export async function saveCaseEffectCue() {
  if (!state.currentCase || !state.caseVideo) return;
  const caseId = state.currentCase.caseId;
  const routeToken = state.routeToken;
  const sceneId = $('case-effect-scene').value;
  if (!sceneId) { showToast('请先选择镜头。', true); return; }
  try {
    const response = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/video/audio/effects', {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sceneId,
        kind: $('case-effect-kind').value,
        volume: optionalNumber($('case-effect-volume')),
        enabled: $('case-effect-enabled').checked,
        reason: $('case-effect-reason').value.trim(),
        feedback: $('case-effect-feedback').value.trim(),
      }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    if (!isCurrentCase(caseId, routeToken)) return;
    state.caseVideo.plan = payload.plan;
    renderCaseAudio();
    void loadAudioExperiences();
    $('case-audio-state').textContent = '音效配置已保存：' + sceneId + ' · ' + payload.cue.kind + ' · ' + (payload.cue.enabled ? '启用' : '停用') + (payload.experience ? '，已记入项目经验。' : '');
    showToast('音效配置已保存');
  } catch (error) {
    if (isCurrentCase(caseId, routeToken)) showToast('音效配置保存失败：' + (error.message || error), true);
  }
}

let caseRenderToken = 0;
let caseRenderCleanup = null;
let caseRenderInFlight = false;
let caseRenderMessage = '';
let caseRenderCurrentId = '';

const CASE_RENDER_LABELS = { silent: '①纯画面', background: '②背景音版', full: '③完整配音版' };

export function renderFullRenders() {
  const plan = state.caseVideo?.plan;
  if (!plan) return;
  const approved = plan.sampleGroup?.status === 'approved';
  for (const id of ['case-render-silent', 'case-render-background', 'case-render-full']) {
    const button = $(id);
    if (button) button.disabled = !approved || caseRenderInFlight;
  }
  const cancel = $('case-render-cancel');
  if (cancel) cancel.disabled = !caseRenderInFlight;
  const stateNote = $('case-render-state');
  if (stateNote) stateNote.textContent = caseRenderMessage || (approved ? '样片组已批准，可以渲染全片。' : '需要先批准当前样片组。');
  const list = $('case-render-list');
  if (!list) return;
  list.replaceChildren(...(plan.renders || []).map((render) => {
    const row = document.createElement('li');
    let text = (CASE_RENDER_LABELS[render.version] || render.version) + ' · ' + render.status + ' · 输出 ' + render.outputDurationSeconds + ' 秒';
    if (render.status === 'ready') {
      text += render.audioStatus === 'mixed' ? ' · 音频已混入' : (render.audioStatus === 'unavailable' ? ' · 无音频（仅画面）' : '');
      if (render.audioNote) text += ' · ' + render.audioNote;
    }
    if (render.error) text += ' · ' + render.error;
    row.appendChild(document.createTextNode(text));
    if (render.status === 'ready' && plan.selectedRenderId === render.id) {
      row.appendChild(document.createTextNode(' · 当前定稿'));
    } else if (render.status === 'ready') {
      const select = document.createElement('button');
      select.type = 'button';
      select.className = 'button quiet block-reference';
      select.textContent = '选为定稿';
      select.dataset.renderSelect = render.id;
      select.setAttribute('aria-label', '选择 ' + (CASE_RENDER_LABELS[render.version] || render.version) + ' 为定稿');
      row.appendChild(select);
    }
    return row;
  }));
}

function resolvableAudioUrl(url) {
  return typeof url === 'string' && (url.startsWith('http://') || url.startsWith('https://') || url.startsWith('/'));
}

// 浏览器端音频拉取的 SSRF 预检：相对路径（同源本地资源）放行；
// 绝对 http(s) URL 拒绝 localhost/.local/.internal、云元数据主机名与回环/私网 IP 字面量。
// 局限：浏览器无法按跳拦截重定向、也拿不到 DNS 解析结果，本预检只能拦「URL 字面量」层面的内网地址；
// 服务端剪藏/素材下载走 Node 守卫（lib/url-guard.mjs）做逐跳 + DNS 后校验，两层不互相替代。
function assertSafeAudioJobUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || (rawUrl.startsWith('/') && !rawUrl.startsWith('//'))) return;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('音频地址格式不正确，已跳过。');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('音频地址只支持 http(s)，已跳过。');
  if (parsed.username || parsed.password) throw new Error('音频地址不能带用户名或密码，已跳过。');
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host === 'metadata') {
    throw new Error('音频地址疑似本机或内网地址，已跳过。');
  }
  const v4 = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    const blocked = a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
    if (blocked) throw new Error('音频地址疑似本机或内网地址，已跳过。');
    return;
  }
  if (host.includes(':')) {
    const firstHextet = host === '::1' ? '1' : host.replace(/^::/, '0').split(':')[0];
    const blockedV6 = host === '::1'
      || ['fe8', 'fe9', 'fea', 'feb'].some((p) => firstHextet.startsWith(p))
      || firstHextet.startsWith('fc') || firstHextet.startsWith('fd') || firstHextet.startsWith('ff');
    if (blockedV6) throw new Error('音频地址疑似本机或内网地址，已跳过。');
  }
}

export function cancelCaseRenderUi() {
  const caseId = state.currentCase?.caseId;
  const routeToken = state.routeToken;
  caseRenderToken += 1;
  const cleanup = caseRenderCleanup;
  caseRenderCleanup = null;
  if (cleanup) cleanup();
  caseRenderInFlight = false;
  caseRenderMessage = '全片渲染已取消，已上传分片已清理。';
  const renderId = caseRenderCurrentId;
  caseRenderCurrentId = '';
  if (caseId && renderId) {
    void (async () => {
      try {
        const response = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/video/renders/' + encodeURIComponent(renderId) + '/cancel', { method: 'POST' });
        const payload = await response.json();
        if (response.ok && isCurrentCase(caseId, routeToken)) state.caseVideo.plan = payload.plan;
      } catch { /* 服务端清理失败不影响页面状态，记录仍留在列表里可再点取消 */ }
      if (isCurrentCase(caseId, routeToken)) renderFullRenders();
    })();
  }
  renderFullRenders();
}

export async function selectCaseRenderUi(renderId) {
  if (!state.currentCase || !renderId) return;
  const caseId = state.currentCase.caseId;
  const routeToken = state.routeToken;
  try {
    const response = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/video/renders/' + encodeURIComponent(renderId) + '/select', { method: 'POST' });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    if (!isCurrentCase(caseId, routeToken)) return;
    state.caseVideo.plan = payload.plan;
    renderFullRenders();
    caseRenderMessage = '已选定稿：' + (CASE_RENDER_LABELS[payload.render.version] || payload.render.version) + '。重开案例后仍指向这一版。';
    $('case-render-state').textContent = caseRenderMessage;
    showToast('定稿已切换');
  } catch (error) {
    if (isCurrentCase(caseId, routeToken)) showToast('选择定稿失败：' + (error.message || error), true);
  }
}

export async function generateCaseRender(version) {
  if (!state.currentCase || !state.caseVideo || caseRenderInFlight) return;
  const caseId = state.currentCase.caseId;
  const routeToken = state.routeToken;
  const plan = state.caseVideo.plan;
  if (plan.sampleGroup?.status !== 'approved') { showToast('请先批准当前样片组。', true); return; }
  if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) { showToast('当前宿主浏览器不支持 Canvas 视频录制。', true); return; }
  const token = ++caseRenderToken;
  caseRenderInFlight = true;
  caseRenderMessage = '正在准备全片…';
  renderFullRenders();
  let renderId = '';
  let cancelled = false;
  let frameTimer = 0;
  let recorder = null;
  let stream = null;
  let audioContext = null;
  const audioSources = [];
  const cleanup = () => {
    cancelled = true;
    window.clearInterval(frameTimer);
    for (const entry of audioSources) { try { entry.stop(); } catch { /* already stopped */ } }
    if (audioContext) { void audioContext.close().catch(() => {}); audioContext = null; }
    if (recorder && recorder.state !== 'inactive') { try { recorder.stop(); } catch { /* ignore */ } }
    if (stream) stream.getTracks().forEach((track) => track.stop());
  };
  caseRenderCleanup = cleanup;
  try {
    const prepareResponse = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/video/renders', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ version }),
    });
    const prepared = await prepareResponse.json();
    if (!prepareResponse.ok) throw new Error(prepared.error || 'HTTP ' + prepareResponse.status);
    if (token !== caseRenderToken || !isCurrentCase(caseId, routeToken)) return;
    renderId = prepared.render.id;
    caseRenderCurrentId = renderId;
    state.caseVideo.plan = prepared.plan;
    const module = await loadCaseRenderModule($('case-video-code').value);
    if (token !== caseRenderToken || !isCurrentCase(caseId, routeToken)) return;
    const canvas = document.createElement('canvas');
    canvas.width = plan.width; canvas.height = plan.height;
    canvas.style.cssText = 'position:absolute;width:1px;height:1px;opacity:0;pointer-events:none;';
    document.getElementById('case-video-section')?.appendChild(canvas);
    const context = canvas.getContext('2d');
    module.drawFrame(context, plan, 0, canvas.width, canvas.height);
    stream = canvas.captureStream(plan.fps);
    // 声音只来自能取到的真实音频：音乐 cue 的 source 与配音段的 file。取不到就跳过并在清单里写明。
    let audioMixedCount = 0;
    let audioSkippedCount = 0;
    const audioJobs = [];
    if (version !== 'silent') {
      for (const cue of plan.audio?.music || []) {
        if (cue.enabled && resolvableAudioUrl(cue.source)) {
          audioJobs.push({ url: cue.source, startOffset: cue.startSeconds || 0, stopAt: cue.endSeconds, volume: cue.volume ?? 0.8, loop: true });
        } else if (cue.enabled) audioSkippedCount += 1;
      }
    }
    if (version === 'full') {
      for (const segment of plan.audio?.narration || []) {
        const scene = plan.scenes.find((entry) => entry.id === segment.sceneId);
        if (segment.file && resolvableAudioUrl(segment.file) && scene) {
          audioJobs.push({ url: segment.file, startOffset: scene.startSeconds, stopAt: null, volume: 1, loop: false });
        } else if ((segment.text || '').trim()) audioSkippedCount += 1;
      }
    }
    let combinedStream = stream;
    if (audioJobs.length) {
      try {
        audioContext = new AudioContext();
        const destination = audioContext.createMediaStreamDestination();
        for (const job of audioJobs) {
          try {
            assertSafeAudioJobUrl(job.url);
            const audioResponse = await fetch(job.url);
            if (!audioResponse.ok) throw new Error('HTTP ' + audioResponse.status);
            const audioBytes = await audioResponse.arrayBuffer();
            if (token !== caseRenderToken || !isCurrentCase(caseId, routeToken)) return;
            if (audioBytes.byteLength > 200_000_000) throw new Error('音频超过 200 MB，已跳过。');
            const buffer = await audioContext.decodeAudioData(audioBytes);
            if (token !== caseRenderToken || !isCurrentCase(caseId, routeToken)) return;
            const source = audioContext.createBufferSource();
            source.buffer = buffer; source.loop = job.loop;
            const gain = audioContext.createGain();
            gain.gain.value = Math.max(0, Math.min(1, job.volume));
            source.connect(gain); gain.connect(destination);
            audioSources.push({ source, startOffset: job.startOffset, stopAt: job.stopAt });
            audioMixedCount += 1;
          } catch { audioSkippedCount += 1; }
        }
        if (audioMixedCount) combinedStream = new MediaStream([...stream.getTracks(), ...destination.stream.getAudioTracks()]);
      } catch { audioSkippedCount += audioJobs.length; audioContext = null; }
    }
    const mimeType = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((value) => MediaRecorder.isTypeSupported(value));
    if (!mimeType) throw new Error('当前浏览器没有可用的 WebM 编码器');
    if (token !== caseRenderToken || !isCurrentCase(caseId, routeToken)) return;
    recorder = new MediaRecorder(combinedStream, { mimeType, videoBitsPerSecond: 6_000_000 });
    let chunkIndex = 0;
    const uploadErrors = [];
    let uploadChain = Promise.resolve();
    recorder.ondataavailable = (event) => {
      if (!event.data.size || cancelled || token !== caseRenderToken || !isCurrentCase(caseId, routeToken)) return;
      const index = chunkIndex;
      chunkIndex += 1;
      const blob = event.data;
      uploadChain = uploadChain.then(async () => {
        if (cancelled || token !== caseRenderToken || !isCurrentCase(caseId, routeToken)) return;
        const bytes = new Uint8Array(await blob.arrayBuffer());
        if (cancelled || token !== caseRenderToken || !isCurrentCase(caseId, routeToken)) return;
        const chunkResponse = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/video/renders/' + encodeURIComponent(renderId) + '/chunks?index=' + index, {
          method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: bytes,
        });
        const chunkPayload = await chunkResponse.json();
        if (!chunkResponse.ok) throw new Error(chunkPayload.error || 'HTTP ' + chunkResponse.status);
      }).catch((error) => { uploadErrors.push(error); });
    };
    const stopped = new Promise((resolveStopped, rejectStopped) => {
      recorder.onstop = resolveStopped;
      recorder.onerror = (event) => rejectStopped(event.error || new Error('视频录制失败'));
    });
    module.drawFrame(context, plan, 0, canvas.width, canvas.height);
    recorder.start(500);
    if (audioContext) {
      const startAt = audioContext.currentTime;
      for (const entry of audioSources) {
        try {
          entry.source.start(startAt + Math.max(0, entry.startOffset));
          if (entry.stopAt !== null && entry.stopAt !== undefined) entry.source.stop(startAt + entry.stopAt);
        } catch { /* source already used */ }
      }
    }
    const durationSeconds = plan.durationSeconds;
    await new Promise((resolveFrames, rejectFrames) => {
      let frameIndex = 0;
      let settled = false;
      const finish = () => { if (!settled) { settled = true; window.clearInterval(frameTimer); resolveFrames(); } };
      const tick = () => {
        if (cancelled || token !== caseRenderToken || !isCurrentCase(caseId, routeToken)) { finish(); return; }
        try {
          const elapsedSeconds = Math.min(durationSeconds, frameIndex / plan.fps);
          module.drawFrame(context, plan, elapsedSeconds, canvas.width, canvas.height);
          frameIndex += 1;
          caseRenderMessage = '正在渲染 ' + (CASE_RENDER_LABELS[version] || version) + '：' + elapsedSeconds.toFixed(1) + ' / ' + durationSeconds + ' 秒，已上传 ' + chunkIndex + ' 个分片';
          const note = $('case-render-state');
          if (note) note.textContent = caseRenderMessage;
          if (elapsedSeconds >= durationSeconds) finish();
        } catch (error) { window.clearInterval(frameTimer); rejectFrames(error); }
      };
      tick();
      if (!settled) frameTimer = window.setInterval(tick, Math.max(16, Math.floor(1000 / Math.max(12, plan.fps))));
    });
    if (cancelled || token !== caseRenderToken || !isCurrentCase(caseId, routeToken)) {
      if (renderId) void fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/video/renders/' + encodeURIComponent(renderId) + '/cancel', { method: 'POST' }).catch(() => {});
      return;
    }
    try { recorder.requestData(); } catch { /* stop still emits final chunk */ }
    recorder.stop();
    await stopped;
    await uploadChain;
    if (token !== caseRenderToken || !isCurrentCase(caseId, routeToken)) {
      if (renderId) void fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/video/renders/' + encodeURIComponent(renderId) + '/cancel', { method: 'POST' }).catch(() => {});
      return;
    }
    if (uploadErrors.length) throw uploadErrors[0];
    if (!chunkIndex) throw new Error('录制结果为空');
    for (const entry of audioSources) { try { entry.source.stop(); } catch { /* already stopped */ } }
    if (audioContext) { await audioContext.close().catch(() => {}); audioContext = null; }
    if (stream) stream.getTracks().forEach((track) => track.stop());
    if (token !== caseRenderToken || !isCurrentCase(caseId, routeToken) || cancelled) {
      if (renderId) void fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/video/renders/' + encodeURIComponent(renderId) + '/cancel', { method: 'POST' }).catch(() => {});
      return;
    }
    const audioNote = version === 'silent'
      ? '纯画面版，无声音轨'
      : (audioMixedCount ? '已混入 ' + audioMixedCount + ' 段音频' + (audioSkippedCount ? '，跳过 ' + audioSkippedCount + ' 段（无可用来源或解码失败）' : '') : '没有可混入的音频来源，仅画面');
    const finalizeResponse = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/video/renders/' + encodeURIComponent(renderId) + '/finalize', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ totalChunks: chunkIndex, audioMixed: version === 'silent' ? false : audioMixedCount > 0, audioNote }),
    });
    const finalized = await finalizeResponse.json();
    if (!finalizeResponse.ok) throw new Error(finalized.error || 'HTTP ' + finalizeResponse.status);
    if (token !== caseRenderToken || !isCurrentCase(caseId, routeToken)) return;
    state.caseVideo.plan = finalized.plan;
    const video = $('case-render-video');
    video.src = finalized.render.file + '?t=' + Date.now();
    video.hidden = false;
    caseRenderMessage = '全片已生成：' + (CASE_RENDER_LABELS[version] || version) + '，共 ' + chunkIndex + ' 个分片组装，' + audioNote + '。选择此版后重开仍是定稿。';
    renderFullRenders();
  } catch (error) {
    if (token === caseRenderToken && isCurrentCase(caseId, routeToken)) {
      caseRenderMessage = '渲染失败：' + (error.message || error);
      const note = $('case-render-state');
      if (note) note.textContent = caseRenderMessage;
      if (renderId && !cancelled) {
        void fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/video/renders/' + encodeURIComponent(renderId) + '/cancel', { method: 'POST' }).catch(() => {});
      }
    }
  } finally {
    window.clearInterval(frameTimer);
    cleanup();
    if (caseRenderCleanup === cleanup) caseRenderCleanup = null;
    if (token === caseRenderToken && isCurrentCase(caseId, routeToken)) { caseRenderInFlight = false; caseRenderCurrentId = ''; renderFullRenders(); }
  }
}

function renderSop(payload) {
  const pinned = $('case-sop-pinned');
  if (pinned) {
    const sopRevision = state.currentCase?.sopRevision;
    pinned.textContent = sopRevision === undefined
      ? '本案例开工时的 SOP 版本：旧案例未记录。'
      : '本案例开工时的 SOP 版本：v' + sopRevision + (sopRevision ? '（可到下方历史版本查看）' : '（开工时还没有正式版）');
  }
  const current = $('case-sop-current');
  if (current) current.textContent = payload.currentRevision ? '当前正式 SOP：v' + payload.currentRevision : '当前正式 SOP：尚无采纳版本（草稿不算正式版）';
  $('case-sop-sections').replaceChildren(...(payload.sections || []).map((section) => {
    const row = document.createElement('li');
    row.textContent = section.id + ' · ' + section.title + '：' + (section.body || '（未填写）');
    return row;
  }));
  const draft = payload.draft;
  $('case-sop-draft').replaceChildren(...Object.entries(draft?.sections || {}).map(([sectionId, proposal]) => {
    const row = document.createElement('li');
    row.appendChild(document.createTextNode(sectionId + ' · ' + proposal.title + '：' + proposal.body));
    const adopt = document.createElement('button');
    adopt.type = 'button';
    adopt.className = 'button quiet block-reference';
    adopt.textContent = '采纳本节';
    adopt.dataset.sopAdopt = sectionId;
    adopt.setAttribute('aria-label', '采纳草稿章节 ' + sectionId);
    row.appendChild(adopt);
    return row;
  }));
  const lessonRows = (draft?.lessons || []).map((lesson) => {
    const row = document.createElement('li');
    row.textContent = lesson.outcome + '/' + lesson.scope + ' · ' + lesson.sectionId + ' · ' + lesson.title + '：' + lesson.body + (lesson.reason ? ' · 说明：' + lesson.reason : '');
    return row;
  });
  for (const counterexample of draft?.counterexamples || []) {
    const row = document.createElement('li');
    row.textContent = '反例 · ' + counterexample.sectionId + ' · ' + counterexample.title + '：' + counterexample.body + (counterexample.reason ? ' · 否定说明：' + counterexample.reason : '');
    lessonRows.push(row);
  }
  $('case-sop-lessons').replaceChildren(...lessonRows);
  const supersedes = $('case-lesson-supersedes');
  const none = document.createElement('option');
  none.value = '';
  none.textContent = '（无）';
  supersedes.replaceChildren(none, ...(draft?.lessons || []).map((lesson) => {
    const option = document.createElement('option');
    option.value = lesson.id;
    option.textContent = lesson.title + '（' + lesson.sectionId + '）';
    return option;
  }));
  $('case-sop-revisions').replaceChildren(...(payload.revisions || []).map((revision) => {
    const row = document.createElement('li');
    row.appendChild(document.createTextNode('v' + revision.revision + ' · ' + (revision.note || '') + ' · 基于 v' + revision.basedOnRevision));
    const view = document.createElement('button');
    view.type = 'button';
    view.className = 'button quiet block-reference';
    view.textContent = '查看';
    view.dataset.sopView = String(revision.revision);
    view.setAttribute('aria-label', '查看 SOP v' + revision.revision);
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'button quiet block-reference';
    back.textContent = '回退到此版';
    back.dataset.sopRollback = String(revision.revision);
    back.setAttribute('aria-label', '回退到 SOP v' + revision.revision);
    row.append(view, back);
    return row;
  }));
}

export async function loadSop() {
  const caseId = state.currentCase?.caseId;
  const routeToken = state.routeToken;
  try {
    const response = await fetchWithRecovery('/api/library/sop', { cache: 'no-store' });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    if (!caseId || !isCurrentCase(caseId, routeToken)) return;
    renderSop(payload);
  } catch (error) {
    if (!caseId || isCurrentCase(caseId, routeToken)) showToast('SOP 读取失败：' + (error.message || error), true);
  }
}

export async function submitSopLesson(event) {
  event.preventDefault();
  if (!state.currentCase) return;
  const caseId = state.currentCase.caseId;
  const routeToken = state.routeToken;
  try {
    const response = await fetchWithRecovery('/api/library/lessons', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sectionId: $('case-lesson-section').value,
        title: $('case-lesson-title').value.trim(),
        body: $('case-lesson-body').value.trim(),
        scope: $('case-lesson-scope').value,
        outcome: $('case-lesson-outcome').value,
        supersedesLessonId: $('case-lesson-supersedes').value,
        reason: $('case-lesson-reason').value.trim(),
        caseId,
      }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    if (!isCurrentCase(caseId, routeToken)) return;
    await loadSop();
    if (!isCurrentCase(caseId, routeToken)) return;
    $('case-sop-state').textContent = payload.lesson.outcome === 'rejected'
      ? '已记为反例；被否定的草稿提案已撤回，正式版未变。'
      : (payload.lesson.scope === 'case-only' ? '已记录为本次例外，正式流程未变。' : '已存入草稿，正式版未变，点「采纳本节」才生效。');
    showToast('经验已存入草稿');
  } catch (error) {
    if (isCurrentCase(caseId, routeToken)) showToast('经验保存失败：' + (error.message || error), true);
  }
}

export async function adoptSopSectionUi(sectionId) {
  const caseId = state.currentCase?.caseId;
  const routeToken = state.routeToken;
  try {
    const response = await fetchWithRecovery('/api/library/sop/sections/' + encodeURIComponent(sectionId) + '/adopt', { method: 'POST' });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    if (!caseId || !isCurrentCase(caseId, routeToken)) return;
    await loadSop();
    if (!caseId || !isCurrentCase(caseId, routeToken)) return;
    $('case-sop-state').textContent = '已采纳「' + sectionId + '」为正式版 v' + payload.currentRevision + '；旧案例仍指向自己开工时的版本。';
    showToast('SOP 已采纳一节');
  } catch (error) {
    if (!caseId || isCurrentCase(caseId, routeToken)) showToast('采纳失败：' + (error.message || error), true);
  }
}

export async function rollbackSopUi(revision) {
  const caseId = state.currentCase?.caseId;
  const routeToken = state.routeToken;
  try {
    const response = await fetchWithRecovery('/api/library/sop/rollback', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ revision: Number(revision) }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    if (!caseId || !isCurrentCase(caseId, routeToken)) return;
    await loadSop();
    if (!caseId || !isCurrentCase(caseId, routeToken)) return;
    $('case-sop-state').textContent = '已回退：新正式版 v' + payload.currentRevision + ' 内容同 v' + revision + '，历史修订仍保留。';
    showToast('SOP 已回退');
  } catch (error) {
    if (!caseId || isCurrentCase(caseId, routeToken)) showToast('回退失败：' + (error.message || error), true);
  }
}

export async function viewSopRevisionUi(revision) {
  const caseId = state.currentCase?.caseId;
  const routeToken = state.routeToken;
  try {
    const response = await fetchWithRecovery('/api/library/sop/revisions/' + encodeURIComponent(revision), { cache: 'no-store' });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    if (!caseId || !isCurrentCase(caseId, routeToken)) return;
    $('case-sop-revision-detail').textContent = 'v' + payload.revision.revision + '（' + (payload.revision.note || '') + '）：' + payload.revision.sections.map((section) => section.id + '=' + (section.body || '（空）')).join('；');
  } catch (error) {
    if (!caseId || isCurrentCase(caseId, routeToken)) showToast('历史版本读取失败：' + (error.message || error), true);
  }
}

export async function loadCaseVideo() {
  if (!state.currentCase || state.currentCase.format !== 'video') return;
  const caseId = state.currentCase.caseId;
  const routeToken = state.routeToken;
  try {
    const response = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/video', { cache: 'no-store' });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    if (!isCurrentCase(caseId, routeToken)) return;
    state.caseVideo = payload;
    state.caseVideoDirty = false;
    $('case-video-width').value = payload.plan.width;
    $('case-video-height').value = payload.plan.height;
    $('case-video-fps').value = payload.plan.fps;
    $('case-video-code').value = payload.code || '';
    renderCaseVideo();
    renderSampleGroup();
    renderCasePreview();
    renderCaseNarration();
    renderCaseAudio();
    renderFullRenders();
    void loadSop();
    void loadAudioExperiences();
    void loadCaseNarrationDefaults();
    await loadLibrarySources();
    if (!isCurrentCase(caseId, routeToken)) return;
    await loadStyleComparison();
  } catch (error) {
    if (isCurrentCase(caseId, routeToken)) showToast('分镜读取失败：' + (error.message || error), true);
  }
}

function caseVideoSummary() {
  const plan = state.caseVideo?.plan;
  if (!plan) return { totalSeconds: 0, warnings: [] };
  const scenes = [...plan.scenes].sort((a, b) => a.startSeconds - b.startSeconds);
  const warnings = [];
  if (plan.durationSeconds > 300) warnings.push('全片超过 5 分钟建议，请检查可删减内容。');
  if (scenes.some((scene) => !(scene.visual || '').trim())) warnings.push('有镜头缺少画面描述，静音时可能看不懂。');
  return { totalSeconds: plan.durationSeconds || 0, warnings };
}

export function renderCaseVideo() {
  const section = $('case-video-section');
  if (!section) return;
  const isVideo = state.currentCase?.format === 'video';
  section.hidden = !isVideo || !state.caseVideo;
  if (!isVideo || !state.caseVideo) return;
  const plan = state.caseVideo.plan;
  const summary = caseVideoSummary();
  $('case-video-duration').textContent = '总时长 ' + summary.totalSeconds + ' 秒 · ' + plan.chapters.length + ' 章 · ' + plan.scenes.length + ' 镜头';
  $('case-video-warning').textContent = summary.warnings.join(' ');
  const container = $('case-video-chapters');
  container.replaceChildren();
  for (const chapter of plan.chapters) {
    const box = createEl('section', 'case-video-chapter');
    const duration = Math.round((chapter.endSeconds - chapter.startSeconds) * 1000) / 1000;
    box.appendChild(createEl('h3', '', chapter.title + ' · ' + chapter.startSeconds + '-' + chapter.endSeconds + ' 秒（' + duration + ' 秒）'));
    const scenes = plan.scenes.filter((scene) => scene.chapterId === chapter.id).sort((a, b) => a.startSeconds - b.startSeconds);
    for (const scene of scenes) {
      const card = createEl('article', 'case-video-scene');
      card.dataset.sceneId = scene.id;
      const point = plan.points.find((entry) => entry.id === scene.pointId);
      card.appendChild(createEl('strong', '', scene.id + ' · ' + scene.startSeconds + '-' + scene.endSeconds + ' 秒'));
      card.appendChild(createEl('p', '', '观点：' + (point?.title || scene.pointTitle || '')));
      const visualLabel = createEl('label', '', '画面');
      const visual = createEl('textarea', 'editor case-video-visual');
      visual.value = scene.visual || ''; visual.rows = 2;
      visual.dataset.sceneId = scene.id; visual.dataset.field = 'visual';
      visualLabel.appendChild(visual);
      const meaningLabel = createEl('label', '', '静音画面要表达什么');
      const meaning = createEl('textarea', 'editor case-video-meaning');
      meaning.value = scene.silentMeaning || scene.onScreenText || scene.pointTitle || ''; meaning.rows = 2;
      meaning.dataset.sceneId = scene.id; meaning.dataset.field = 'silentMeaning';
      meaningLabel.appendChild(meaning);
      const narrationLabel = createEl('label', '', '口播（可选）');
      const narration = createEl('textarea', 'editor case-video-narration');
      narration.value = scene.narration || ''; narration.rows = 2;
      narration.dataset.sceneId = scene.id; narration.dataset.field = 'narration';
      narrationLabel.appendChild(narration);
      const times = createEl('div', 'case-video-times');
      const startLabel = createEl('label', '', '开始秒');
      const start = createEl('input', 'input case-video-start'); start.type = 'number'; start.step = '0.1'; start.value = scene.startSeconds; start.dataset.sceneId = scene.id;
      startLabel.appendChild(start);
      const endLabel = createEl('label', '', '结束秒');
      const end = createEl('input', 'input case-video-end'); end.type = 'number'; end.step = '0.1'; end.value = scene.endSeconds; end.dataset.sceneId = scene.id;
      endLabel.appendChild(end);
      times.append(startLabel, endLabel);
      card.append(visualLabel, meaningLabel, narrationLabel, times);
      box.appendChild(card);
    }
    container.appendChild(box);
  }
}

function syncCaseVideoFromDom() {
  if (!state.caseVideo) return;
  const plan = state.caseVideo.plan;
  plan.width = Number($('case-video-width').value);
  plan.height = Number($('case-video-height').value);
  plan.fps = Number($('case-video-fps').value);
  document.querySelectorAll('#case-video-chapters textarea').forEach((input) => {
    const scene = plan.scenes.find((entry) => entry.id === input.dataset.sceneId);
    if (scene) scene[input.dataset.field] = input.value;
  });
  document.querySelectorAll('#case-video-chapters .case-video-start').forEach((input) => {
    const scene = plan.scenes.find((entry) => entry.id === input.dataset.sceneId);
    if (scene) scene.startSeconds = Number(input.value);
  });
  document.querySelectorAll('#case-video-chapters .case-video-end').forEach((input) => {
    const scene = plan.scenes.find((entry) => entry.id === input.dataset.sceneId);
    if (scene) scene.endSeconds = Number(input.value);
  });
  if (!plan.audio || typeof plan.audio !== 'object') plan.audio = { narration: [], music: [], effects: [] };
  const caseSpeedRaw = $('case-voice-speed').value.trim();
  plan.audio.voice = {
    voiceId: $('case-voice-id').value.trim(),
    speed: caseSpeedRaw === '' ? null : Number(caseSpeedRaw),
    emotion: $('case-voice-emotion').value,
  };
  plan.durationSeconds = plan.scenes.reduce((max, scene) => Math.max(max, Number(scene.endSeconds) || 0), 0);
}

export async function saveCaseVideo() {
  if (!state.currentCase || !state.caseVideo || state.caseVideoSaving) return false;
  const caseId = state.currentCase.caseId;
  const routeToken = state.routeToken;
  const saveToken = ++caseVideoSaveToken;
  syncCaseVideoFromDom();
  state.caseVideoSaving = true;
  const buttons = [$('case-video-save'), $('case-video-save-bottom')].filter(Boolean);
  buttons.forEach((button) => { button.disabled = true; });
  try {
    const response = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/video', {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ plan: state.caseVideo.plan, code: $('case-video-code').value }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    if (saveToken !== caseVideoSaveToken || !isCurrentCase(caseId, routeToken)) return false;
    state.caseVideo = payload;
    state.caseVideoDirty = false;
    renderCaseVideo();
    showToast('分镜已保存');
    return true;
  } catch (error) {
    if (saveToken === caseVideoSaveToken && isCurrentCase(caseId, routeToken)) showToast('分镜保存失败：' + (error.message || error), true);
    return false;
  } finally {
    if (saveToken === caseVideoSaveToken) {
      state.caseVideoSaving = false;
      buttons.forEach((button) => { button.disabled = false; });
    }
  }
}

export function addCaseVideoPoint() {
  if (!state.caseVideo) return;
  const plan = state.caseVideo.plan;
  const point = { id: 'point-' + Date.now().toString(36), title: '新观点', description: '' };
  plan.points.push(point);
  if (!plan.chapters.length) plan.chapters.push({ id: 'chapter-1', title: '第一章', pointIds: [], startSeconds: 0, endSeconds: 0 });
  plan.chapters[0].pointIds.push(point.id);
  state.caseVideoDirty = true;
  renderCaseVideo();
  void saveCaseVideo();
}

export function addCaseVideoScene() {
  if (!state.caseVideo) return;
  const plan = state.caseVideo.plan;
  const chapter = plan.chapters[plan.chapters.length - 1];
  const end = plan.scenes.reduce((max, scene) => Math.max(max, Number(scene.endSeconds) || 0), 0);
  plan.scenes.push({ id: 'scene-' + Date.now().toString(36), pointId: chapter.pointIds[0], chapterId: chapter.id, startSeconds: end, endSeconds: end + 6, pointTitle: '', visual: '', narration: '', onScreenText: '', silentMeaning: '' });
  chapter.endSeconds = end + 6;
  plan.durationSeconds = end + 6;
  state.caseVideoDirty = true;
  renderCaseVideo();
  void saveCaseVideo();
}

export async function openCase(caseId, token = null) {
  caseVideoSaveToken += 1;
  state.caseVideoSaving = false;
  for (const id of ['case-video-save', 'case-video-save-bottom']) {
    const button = $(id);
    if (button) button.disabled = false;
  }
  if (state.casePreviewRendering) cancelCasePreview();
  state.casePreviewToken += 1;
  state.casePreviewCleanup = null;
  state.casePreviewRendering = false;
  state.casePreviewMessage = '';
  cancelCaseRenderUi();
  caseRenderMessage = '';
  caseRenderInFlight = false;
  caseRenderCurrentId = '';
  state.caseVideo = null;
  state.caseVideoDirty = false;
  $('case-video-section').hidden = true;
  const previewVideo = $('case-preview-video');
  if (previewVideo) { try { previewVideo.pause(); } catch { /* 尚未播放 */ } previewVideo.removeAttribute('src'); previewVideo.hidden = true; }
  const renderVideo = $('case-render-video');
  if (renderVideo) { try { renderVideo.pause(); } catch { /* 尚未播放 */ } renderVideo.removeAttribute('src'); renderVideo.hidden = true; }
  const response = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId), { cache: 'no-store' });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
  if (token !== null && token !== state.routeToken) return false;
  const item = payload.case;
  if (!item || !item.caseId) throw new Error('返回格式不正确');
  const routeToken = token ?? state.routeToken;
  state.currentCase = item;
  caseCardsExportToken += 1;
  state.caseCardsExporting = false;
  state.caseCards = null;
  state.caseCardsLayout = null;
  $('case-cards-theme').value = 'warm';
  $('case-cards-occlusion').checked = true;
  $('case-cards-cover-title').value = '';
  $('case-cards-cover-topic').value = '';
  $('case-cards-cover-subtitle').value = '';
  $('case-cards-grid').replaceChildren();
  $('case-cards-issues').replaceChildren();
  $('case-cards-report').textContent = '正在加载卡片…';
  $('case-cards-section').hidden = item.format !== 'article';
  $('case-video-section').hidden = true;
  renderCaseCardsExportedManifest(null);
  $('case-cards-refresh').disabled = true;
  const cardsExportButton = $('case-cards-export');
  if (cardsExportButton) {
    cardsExportButton.disabled = true;
    cardsExportButton.textContent = '导出高清 PNG';
  }
  state.caseReferences = [];
  state.caseReviews = [];
  renderCaseReferences();
  $('case-review-form').hidden = true;
  state.currentItem = { item_id: item.caseId, kind: 'case', title: item.title, intent: item.intent || '', ideas: item.ideas, content_format: item.format, file_path: '20_Projects/' + item.caseId + '/article.md', workspace_path: '20_Projects/' + item.caseId + '/', source_refs: item.ideas.map((idea) => idea.ideaId), summary: item.intent || '', content: item.article || '' };
  state.caseDirty = false;
  state.caseSaving = false;
  $('case-title').textContent = item.title;
  $('case-format').textContent = item.format === 'video' ? '视频' : '文章';
  $('case-intent').textContent = item.intent || '（留空）';
  $('case-ideas').replaceChildren(...item.ideas.map((idea) => createEl('li', '', idea.title + ' · 版本 ' + idea.revision)));
  parseCaseDraft(item.article || '# ' + item.title + '\n\n');
  renderCaseContent();
  await loadCaseInterview(item.caseId, token);
  if (!isCurrentCase(caseId, routeToken)) return false;
  $('case-save-state').textContent = '所有更改已保存';
  $('case-opening-state').textContent = '开场：' + (item.opening?.status || 'pending');
  renderPublication();
  setBreadcrumb(item.title);
  showView('case');
  renderCaseInterview();
  await loadCaseHistory();
  if (!isCurrentCase(caseId, routeToken)) return false;
  await loadCaseReviews();
  if (!isCurrentCase(caseId, routeToken)) return false;
  if (item.format === 'video') {
    state.caseCards = null;
    state.caseCardsLayout = null;
    $('case-cards-section').hidden = true;
    await loadCaseVideo();
  } else {
    state.caseVideo = null;
    $('case-video-section').hidden = true;
    $('case-cards-section').hidden = false;
    await loadCaseCards();
  }
  if (!isCurrentCase(caseId, routeToken)) return false;
  window.setTimeout(() => { void maybeStartCaseOpening(); }, 600);
}

export async function applyDiscussionMessage(messageId) {
  const message = copilot.messages.find((entry) => entry.id === messageId);
  if (!message || !state.currentCase) return;
  const caseId = state.currentCase.caseId;
  const routeToken = state.routeToken;
  try {
    const response = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/discussion/apply', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messageId, content: message.content }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    if (!isCurrentCase(caseId, routeToken)) return;
    state.currentCase = payload.case;
    parseCaseDraft(payload.case.article);
    state.caseDirty = false;
    renderCaseContent();
    showToast('已整理进正文');
  } catch (error) {
    if (isCurrentCase(caseId, routeToken)) showToast('整理失败：' + (error.message || error), true);
  }
}

function prefillCopilotDraft(promptText, toastText) {
  const input = $('copilot-input');
  if (!input) return;
  input.value = promptText;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.focus();
  if (toastText) showToast(toastText);
}

function renderPublication() {
  const caseId = state.currentCase?.caseId;
  const routeToken = state.routeToken;
  const preparation = state.currentCase?.publication?.preparation;
  $('case-publication-title-input').value = preparation?.title || '';
  $('case-publication-body-input').value = preparation?.body || '';
  $('case-publication-tags-input').value = Array.isArray(preparation?.tags) ? preparation.tags.join(', ') : '';
  $('case-publication-checks').replaceChildren(...(Array.isArray(preparation?.checks) ? preparation.checks : []).map((check) => {
    const row = document.createElement('li');
    row.className = 'pub-check-item';
    const textWrap = createEl('span', 'pub-check-text');
    const badge = createEl('span', 'pub-check-status', check.status === 'passed' ? '通过' : '需处理');
    badge.dataset.status = check.status === 'passed' ? 'done' : 'error';
    const labelText = document.createTextNode(check.label + '：' + (check.status === 'passed' ? '通过' : '需处理') + ' — ' + check.detail);
    textWrap.append(badge, labelText);
    row.appendChild(textWrap);

    const actions = createEl('span', 'pub-check-actions');
    const blockIssues = Array.isArray(check.issues)
      ? check.issues.filter((issue) => Number.isInteger(issue?.blockIndex) && issue.blockIndex >= 0 && issue.blockIndex < state.caseBlocks.length)
      : [];
    const seenBlocks = new Set();
    for (const issue of blockIssues) {
      if (seenBlocks.has(issue.blockIndex) || seenBlocks.size >= 3) continue;
      seenBlocks.add(issue.blockIndex);
      const btn = makeButton('引用第 ' + (issue.blockIndex + 1) + ' 块', 'button quiet', {}, () => {
        if (!isCurrentCase(caseId, routeToken)) return;
        addCaseReference(issue.blockIndex);
        $('copilot-input')?.focus();
        showToast('已引用第 ' + (issue.blockIndex + 1) + ' 块到对话');
      });
      btn.setAttribute('aria-label', '引用第 ' + (issue.blockIndex + 1) + ' 块到对话处理' + check.label);
      actions.appendChild(btn);
    }
    if (check.id === 'source_coverage' && Array.isArray(check.missingUnits) && check.missingUnits.length) {
      const btn = makeButton('补写漏章提示', 'button quiet', {}, () => {
        if (!isCurrentCase(caseId, routeToken)) return;
        const list = check.missingUnits.map((unit) => `- ${unit.title}（原素材约 ${unit.chars} 字）`).join('\n');
        prefillCopilotDraft('下面这些原素材核心章节在当前稿件里还没覆盖，请结合原素材帮我逐节给出可补充的要点（不编造事实）：\n' + list, '已把漏写章节清单填入对话输入框');
      });
      btn.setAttribute('aria-label', '把漏写章节清单填入对话输入框');
      actions.appendChild(btn);
    }
    if (actions.childElementCount) row.appendChild(actions);
    return row;
  }));
  const cardNote = Array.isArray(preparation?.cards) && preparation.cards.length
    ? ' 已关联导出卡片 ' + preparation.cards.length + ' 张（封面：' + (preparation.cover || preparation.cards[0]) + '）。'
    : '';
  $('case-publication-state').textContent = preparation
    ? '已按修订 ' + preparation.source_revision + ' 生成。手改内容不会被重新生成覆盖。' + cardNote
    : '尚未生成发布材料。';
  $('case-production-toggle').textContent = state.currentCase?.production === 'done' ? '恢复为进行中' : '完成作品';
  $('case-publication-marked').checked = Boolean(state.currentCase?.publication?.marked);
  $('case-publication-url').value = state.currentCase?.publication?.url || '';
}

function readCaseCardsCoverFromInputs(defaults) {
  const titleInput = $('case-cards-cover-title').value.trim();
  const topicInput = $('case-cards-cover-topic').value.trim();
  const subtitleInput = $('case-cards-cover-subtitle').value.trim();
  return {
    title: titleInput || defaults.title,
    topic: topicInput || defaults.topic,
    subtitle: subtitleInput,
    points: defaults.points || [],
  };
}

function renderCaseCardsExportedManifest(exported) {
  const wrap = $('case-cards-exported-wrap');
  const stateEl = $('case-cards-exported-state');
  const listEl = $('case-cards-exported-list');
  if (!exported || !Array.isArray(exported.files) || !exported.files.length) {
    wrap.hidden = true;
    listEl.replaceChildren();
    stateEl.textContent = '';
    return;
  }
  wrap.hidden = false;
  const totalKb = Math.max(1, Math.round((exported.totalBytes || 0) / 1024));
  stateEl.textContent = `已落盘 ${exported.count} 张（${exported.width}×${exported.height} PNG，共 ${totalKb} KB），目录：${exported.directory}`;
  listEl.replaceChildren(...exported.files.map((entry) => {
    const li = document.createElement('li');
    const link = document.createElement('a');
    link.href = entry.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = `${entry.file}（${Math.max(1, Math.round((entry.bytes || 0) / 1024))} KB）`;
    li.appendChild(link);
    return li;
  }));
}

function renderCaseCardsReport(report) {
  const caseId = state.currentCase?.caseId;
  const routeToken = state.routeToken;
  const summaryEl = $('case-cards-report');
  const issuesEl = $('case-cards-issues');
  const avgPct = Math.round((report.avgFill || 0) * 100);
  const parts = [
    `共 ${report.totalCards} 张（含封面，上限 ${XHS_MAX_IMAGES}）`,
    `平均填充 ${avgPct}%`,
    report.overflowPages.length ? `溢出 ${report.overflowPages.length} 页` : '无溢出页',
    report.thinPages.length ? `偏空 ${report.thinPages.length} 页` : '无偏空页',
    `扣分 ${report.score}`,
  ];
  if (report.exceedsPlatformLimit) parts.push('超出 18 张上限');
  if (report.clippingIssues.length) parts.push(`裁切预警 ${report.clippingIssues.length} 处`);
  summaryEl.textContent = parts.join(' · ');

  const items = [];
  if (report.exceedsPlatformLimit) {
    items.push(createEl('li', '', `当前共 ${report.totalCards} 张，超过小红书单帖 ${XHS_MAX_IMAGES} 张限制，请合并次要章节或删减内容。`));
  }
  for (const entry of report.adviceList || []) {
    const li = createEl('li', 'pub-check-item');
    li.appendChild(createEl('span', 'pub-check-text', entry.advice));
    if (Number.isInteger(entry.sourceBlockIndex) && entry.sourceBlockIndex >= 0 && entry.sourceBlockIndex < state.caseBlocks.length) {
      const btn = makeButton('引用到对话', 'button quiet', {}, () => {
        if (!isCurrentCase(caseId, routeToken)) return;
        addCaseReference(entry.sourceBlockIndex);
        $('copilot-input')?.focus();
        showToast('已引用第 ' + entry.cardNumber + ' 张对应正文块');
      });
      btn.setAttribute('aria-label', '引用第 ' + entry.cardNumber + ' 张对应正文块到对话');
      li.appendChild(btn);
    }
    items.push(li);
  }
  for (const clip of report.clippingIssues || []) {
    items.push(createEl('li', '', '裁切检查：' + clip));
  }
  issuesEl.replaceChildren(...items);
}

export function syncCaseCardsViewport() {
  if (!state.currentCase || state.currentCase.format !== 'article') return;
  syncCardViewportScales($('case-cards-grid'));
}

export async function loadCaseCards() {
  if (!state.currentCase || state.currentCase.format !== 'article') return;
  const caseId = state.currentCase.caseId;
  const routeToken = state.routeToken;
  try {
    const response = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/cards', { cache: 'no-store' });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    if (!isCurrentCase(caseId, routeToken)) return;
    state.caseCards = payload.cards;
    $('case-cards-theme').value = payload.cards.theme || 'warm';
    $('case-cards-occlusion').checked = payload.cards.showOcclusionGuide !== false;
    $('case-cards-cover-title').value = payload.cards.cover?.title || '';
    $('case-cards-cover-topic').value = payload.cards.cover?.topic || '';
    $('case-cards-cover-subtitle').value = payload.cards.cover?.subtitle || '';
    renderCaseCardsExportedManifest(payload.cards.exported);
    const layout = await refreshCaseCards(false);
    if (!isCurrentCase(caseId, routeToken)) return;
    $('case-cards-refresh').disabled = false;
    $('case-cards-export').disabled = !layout;
  } catch (error) {
    if (isCurrentCase(caseId, routeToken)) {
      $('case-cards-report').textContent = '卡片配置读取失败：' + (error.message || error);
      $('case-cards-refresh').disabled = false;
      $('case-cards-export').disabled = true;
    }
  }
}

export async function refreshCaseCards(persist = true) {
  if (!state.currentCase || state.currentCase.format !== 'article') return null;
  const caseId = state.currentCase.caseId;
  const routeToken = state.routeToken;
  const cfg = state.caseCards || { theme: 'warm', showOcclusionGuide: true, breakHints: {}, cover: {} };
  const themeId = $('case-cards-theme').value || cfg.theme || 'warm';
  const showOcclusionGuide = $('case-cards-occlusion').checked;
  const breakHints = { ...(cfg.breakHints || {}) };

  const parsed = parseMarkdownToCardModel(
    state.caseDraft || state.currentCase.article || '',
    state.currentCase.title || '',
    state.currentCase.intent || '',
    breakHints,
  );
  if (!$('case-cards-cover-title').value.trim()) $('case-cards-cover-title').value = parsed.coverDefaults.title;
  if (!$('case-cards-cover-topic').value.trim() && parsed.coverDefaults.topic) $('case-cards-cover-topic').value = parsed.coverDefaults.topic;
  const cover = readCaseCardsCoverFromInputs(parsed.coverDefaults);

  const measurements = await measureCardBlocks(parsed.blocks, themeId);
  if (!isCurrentCase(caseId, routeToken)) return null;
  const pages = paginateBlocks(parsed.blocks, measurements);
  const clippingIssues = renderCardPreviewGrid($('case-cards-grid'), {
    cover,
    blocks: parsed.blocks,
    pages,
    themeId,
    showOcclusionGuide,
    breakHints,
    onToggleBreak: (blockId, nextHint) => {
      if (!isCurrentCase(caseId, routeToken) || !state.caseCards) return;
      const updatedHints = { ...(state.caseCards.breakHints || {}) };
      if (nextHint) updatedHints[blockId] = nextHint;
      else delete updatedHints[blockId];
      state.caseCards = { ...state.caseCards, breakHints: updatedHints };
      void refreshCaseCards(true);
    },
    onCiteBlock: (sourceBlockIndex) => {
      if (!isCurrentCase(caseId, routeToken)) return;
      if (sourceBlockIndex >= 0 && sourceBlockIndex < state.caseBlocks.length) {
        addCaseReference(sourceBlockIndex);
        $('copilot-input')?.focus();
        showToast('已引用该页对应正文块到对话');
      }
    },
  });
  const report = buildLayoutReport(pages, parsed.blocks, clippingIssues);
  state.caseCardsLayout = { cover, blocks: parsed.blocks, pages, report, themeId, showOcclusionGuide, breakHints };
  renderCaseCardsReport(report);

  if (persist) {
    try {
      const response = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/cards', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          theme: themeId,
          showOcclusionGuide,
          cover,
          breakHints,
          lastReport: {
            totalCards: report.totalCards,
            contentPages: report.contentPages,
            overflowPages: report.overflowPages,
            thinPages: report.thinPages,
            avgFill: report.avgFill,
            score: report.score,
            exceedsPlatformLimit: report.exceedsPlatformLimit,
            healthy: report.healthy,
            clippingIssues: report.clippingIssues,
          },
        }),
      });
      const payload = await response.json();
      if (!isCurrentCase(caseId, routeToken)) return null;
      if (response.ok && payload.cards) {
        state.caseCards = payload.cards;
        renderCaseCardsExportedManifest(payload.cards.exported);
      }
    } catch (error) {
      if (isCurrentCase(caseId, routeToken)) showToast('卡片配置保存失败：' + (error.message || error), true);
    }
  }
  return isCurrentCase(caseId, routeToken) ? state.caseCardsLayout : null;
}

export function prefillCardsTodoToCopilot() {
  if (!state.caseCardsLayout) {
    showToast('请先点击「刷新测高」生成分页体检。', true);
    return;
  }
  const { report, pages, blocks } = state.caseCardsLayout;
  const prompt = buildLayoutTodoPrompt(report, pages, blocks);
  prefillCopilotDraft(prompt, '已把排版体检单填入对话输入框，确认后再发送');
}

export async function exportCaseCards() {
  if (!state.currentCase || state.currentCase.format !== 'article' || state.caseCardsExporting || $('case-cards-export')?.disabled) return;
  const caseId = state.currentCase.caseId;
  const routeToken = state.routeToken;
  const exportToken = ++caseCardsExportToken;
  const isCurrent = () => exportToken === caseCardsExportToken && isCurrentCase(caseId, routeToken);
  const button = $('case-cards-export');
  const idleLabel = button.textContent;
  state.caseCardsExporting = true;
  button.disabled = true;
  button.textContent = '正在导出 PNG…';
  try {
    const layout = await refreshCaseCards(true);
    if (!layout || !isCurrent()) return;
    const { cover, blocks, pages, report, themeId } = layout;
    const byId = new Map(blocks.map((block) => [block.id, block]));
    const totalCards = pages.length + 1;
    const uploadedFiles = [];

    // 1. 导出第 1 张封面 PNG
    const coverFile = '01-cover.png';
    const coverBlob = await renderCoverToPngBlob(cover, totalCards, themeId, EXPORT_SCALE);
    if (!isCurrent()) return;
    const coverRes = await fetchWithRecovery(
      '/api/cases/' + encodeURIComponent(caseId) + '/cards/images/' + encodeURIComponent(coverFile),
      { method: 'PUT', headers: { 'content-type': 'image/png' }, body: coverBlob },
    );
    const coverPayload = await coverRes.json();
    if (!coverRes.ok) throw new Error(coverPayload.error || 'HTTP ' + coverRes.status);
    if (!isCurrent()) return;
    uploadedFiles.push(coverFile);

    // 2. 导出正文各页 PNG
    for (let i = 0; i < pages.length; i += 1) {
      const fileName = String(i + 2).padStart(2, '0') + '-page.png';
      const blob = await renderContentPageToPngBlob(pages[i], byId, cover, totalCards, themeId, EXPORT_SCALE);
      if (!isCurrent()) return;
      const res = await fetchWithRecovery(
        '/api/cases/' + encodeURIComponent(caseId) + '/cards/images/' + encodeURIComponent(fileName),
        { method: 'PUT', headers: { 'content-type': 'image/png' }, body: blob },
      );
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || 'HTTP ' + res.status);
      if (!isCurrent()) return;
      uploadedFiles.push(fileName);
    }

    // 3. 确认落盘并同步案例清单
    const finRes = await fetchWithRecovery(
      '/api/cases/' + encodeURIComponent(caseId) + '/cards/export/finalize',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          files: uploadedFiles,
          theme: themeId,
          width: PAGE_W * EXPORT_SCALE,
          height: PAGE_H * EXPORT_SCALE,
          report: {
            totalCards: report.totalCards,
            contentPages: report.contentPages,
            overflowPages: report.overflowPages,
            thinPages: report.thinPages,
            avgFill: report.avgFill,
            score: report.score,
            exceedsPlatformLimit: report.exceedsPlatformLimit,
            healthy: report.healthy,
            clippingIssues: report.clippingIssues,
          },
        }),
      },
    );
    const finPayload = await finRes.json();
    if (!finRes.ok) throw new Error(finPayload.error || 'HTTP ' + finRes.status);
    if (!isCurrent()) return;
    state.caseCards = finPayload.cards;
    renderCaseCardsExportedManifest(finPayload.exported);

    // 若发布准备区已打开，刷新案例数据让封面路径同步显示
    const refreshed = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId), { cache: 'no-store' });
    if (!isCurrent()) return;
    if (refreshed.ok) {
      const refreshedPayload = await refreshed.json();
      if (!isCurrent()) return;
      if (refreshedPayload.case) {
        state.currentCase = refreshedPayload.case;
        renderPublication();
      }
    }
    showToast(
      report.clippingIssues.length
        ? `已导出 ${uploadedFiles.length} 张 PNG（注意：仍有 ${report.clippingIssues.length} 处裁切预警）`
        : `已导出 ${uploadedFiles.length} 张高清 PNG 到案例目录`,
      report.clippingIssues.length > 0,
    );
  } catch (error) {
    if (isCurrent()) showToast('卡片导出失败：' + (error.message || error), true);
  } finally {
    if (exportToken === caseCardsExportToken) {
      state.caseCardsExporting = false;
      button.disabled = false;
      button.textContent = idleLabel;
    }
  }
}

export async function prepareCasePublication() {
  if (!state.currentCase) return;
  const caseId = state.currentCase.caseId;
  const routeToken = state.routeToken;
  const finalRevision = state.currentCase.revision;
  try {
    const response = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/publication/prepare', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ finalRevision }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    if (!isCurrentCase(caseId, routeToken)) return;
    state.currentCase = payload.case;
    renderPublication();
    showToast('发布材料已生成');
  } catch (error) {
    if (isCurrentCase(caseId, routeToken)) showToast('生成失败：' + (error.message || error), true);
  }
}

export async function saveCasePublication() {
  if (!state.currentCase) return;
  const caseId = state.currentCase.caseId;
  const routeToken = state.routeToken;
  const title = $('case-publication-title-input').value;
  const body = $('case-publication-body-input').value;
  const tags = $('case-publication-tags-input').value.split(/[,，]/).map((tag) => tag.trim()).filter(Boolean);
  try {
    const response = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/publication', {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title, body, tags }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    if (!isCurrentCase(caseId, routeToken)) return;
    state.currentCase = payload.case;
    renderPublication();
    showToast('发布材料已保存');
  } catch (error) {
    if (isCurrentCase(caseId, routeToken)) showToast('保存失败：' + (error.message || error), true);
  }
}

export async function checkCasePublication() {
  if (!state.currentCase) return;
  const caseId = state.currentCase.caseId;
  const routeToken = state.routeToken;
  try {
    const response = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/publication/check', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    if (!isCurrentCase(caseId, routeToken)) return;
    state.currentCase = payload.case;
    renderPublication();
    showToast('发布前检查已完成');
  } catch (error) {
    if (isCurrentCase(caseId, routeToken)) showToast('检查失败：' + (error.message || error), true);
  }
}

export async function toggleCaseProduction() {
  if (!state.currentCase) return;
  const caseId = state.currentCase.caseId;
  const routeToken = state.routeToken;
  const production = state.currentCase.production === 'done' ? 'active' : 'done';
  try {
    const response = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/production', {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ production }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    if (!isCurrentCase(caseId, routeToken)) return;
    state.currentCase = payload.case;
    renderPublication();
    void loadCases();
    showToast(production === 'done' ? '作品已完成' : '已恢复为进行中');
  } catch (error) {
    if (isCurrentCase(caseId, routeToken)) showToast('状态更新失败：' + (error.message || error), true);
  }
}

export async function savePublicationRecord() {
  if (!state.currentCase) return;
  const caseId = state.currentCase.caseId;
  const routeToken = state.routeToken;
  const marked = $('case-publication-marked').checked;
  const url = $('case-publication-url').value.trim() || null;
  try {
    const response = await fetchWithRecovery('/api/cases/' + encodeURIComponent(caseId) + '/publication', {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ marked, url }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    if (!isCurrentCase(caseId, routeToken)) return;
    state.currentCase = payload.case;
    renderPublication();
    showToast('发布记录已保存');
  } catch (error) {
    if (isCurrentCase(caseId, routeToken)) showToast('发布记录保存失败：' + (error.message || error), true);
  }
}

export async function copyCasePublication() {
  const title = $('case-publication-title-input').value;
  const body = $('case-publication-body-input').value;
  if (!title && !body) { showToast('还没有可复制的发布材料。', true); return; }
  try {
    await navigator.clipboard.writeText(title + '\n\n' + body);
    showToast('已复制发布材料');
  } catch {
    showToast('复制失败，请手动选择文本。', true);
  }
}

export async function startCase() {
  if (state.caseCreating || !state.composition.ideaIds.length) return;
  state.caseCreating = true;
  const button = $('composition-start');
  button.disabled = true;
  button.textContent = '正在创建…';
  try {
    const response = await fetchWithRecovery('/api/cases', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ requestId: 'case-' + Date.now().toString(36), compositionRevision: state.composition.revision,
        ideaIds: state.composition.ideaIds, format: state.composition.format, intent: state.composition.intent }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    state.composition = { ideaIds: [], intent: '', format: state.composition.format, revision: payload.compositionRevision };
    showToast(payload.duplicate ? '已返回上次创建的案例' : '案例已创建');
    void loadCases();
    navigate('/cases/' + encodeURIComponent(payload.case.caseId));
  } catch (error) {
    showToast('创建失败：' + (error.message || error), true);
  } finally {
    state.caseCreating = false;
    button.disabled = false;
    button.textContent = '开始制作';
  }
}
