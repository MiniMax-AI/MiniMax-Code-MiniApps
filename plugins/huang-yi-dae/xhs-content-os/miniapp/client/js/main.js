import { initModuleProbe } from './probe.js';
import { $, copilot, errorText, flushDrafts, state } from './core/state.js';
import { fetchWithRecovery, loadWorkspaceRoot, saveWorkspaceRoot } from './core/api.js';
import { createSearchController } from './core/search.js';
import { motionEnter } from './core/motion.js';
import { closeDialog, closeDrawers, openDialog, showToast } from './core/ui.js';
import { navigate, route, selectSidebarView } from './core/router.js';
import { adoptIdea, getFocusItem, loadItems, render, selectFocus } from './pages/home.js';
import {
  captureMaterial,
  clearMaterialFilters,
  describeCapture,
  loadMaterials,
  openMaterial,
  prefillMaterialIdeas,
  rememberIdeaPoint,
  renderMaterials,
  saveIdeaPoint,
  clipMaterialBody,
  copyMaterialSelection,
  dispatchCapture,
  hideMaterialSelectionTools,
  prefillSelectionIdea,
  prefillSelectionToCopilot,
  syncMaterialSelectionTools,
  downloadMaterialAssets,
  downloadMaterialMedia,
  saveMaterialBody,
  saveMaterialMeta,
  toggleMaterialArchived,
  toggleMaterialFavorite,
} from './pages/materials.js';
import {
  openDetail,
  saveDetailContent,
  setDetailEditing,
  toggleDetailFeatured,
  updateDetailStatus,
} from './pages/detail.js';
import { activateItem, makeItem, saveAllWorkspaceFiles, saveWorkspaceFile } from './pages/workspace.js';
import {
  cancelVideoRender,
  generateVideo,
  markVideoDirty,
  openVideo,
  prefillVideoSkillUpdate,
  renderVideoPoints,
  renderVideoPreview,
  saveVideoPlan,
  setVideoPane,
  setVideoStep,
  switchVideoToArticle,
  syncScenesFromPoints,
} from './pages/video.js';
import { loadSkills, persistCopilot } from './copilot/session.js';
import { selectRightTab, setCopilotMode, updateComposerState } from './copilot/ui.js';
import { newConversation, openCopilotChat, sendCopilotMessage, stopCopilot } from './copilot/agent.js';
import { initDragHandlers } from './drag/drag.js';
import { searchDiscoveries, toggleDiscoveryPanel } from './pages/discoveries.js';
import { addIdeaToComposition, loadComposition, queueSaveComposition } from './pages/composition.js';
import { addCaseVideoPoint, addCaseVideoScene, applyDiscussionMessage, checkCasePublication, copyCasePublication, createCaseReview, calibrateCaseNarration, cancelCasePreview, generateCasePreview, adoptSopSectionUi, cancelCaseRenderUi, generateCaseRender, loadAudioExperiences, loadSop, renderCaseAudio, saveCaseEffectCue, saveCaseMusicCue, selectCaseRenderUi, rollbackSopUi, saveCaseNarrationSegment, submitSopLesson, syncCaseNarrationSegmentInputs, viewSopRevisionUi, generateStyleComparison, generateStyleImage, approveSampleGroup, generateSampleImage, prepareSampleGroup, loadLibrarySources, prepareCasePublication, registerLibrarySource, saveCaseDraft, saveCasePublication, savePublicationRecord, startCase, toggleCaseProduction, toggleLibrarySource, saveCaseVideo, exportCaseCards, prefillCardsTodoToCopilot, refreshCaseCards, syncCaseCardsViewport } from './pages/case.js';
import { loadCases } from './pages/cases.js';
import { handleInterviewAction } from './pages/case-interview.js';

initModuleProbe();

const searchController = createSearchController({
  request: fetchWithRecovery,
  onStateChange(patch) {
    state.searchStatus = patch.status;
    state.searchResults = patch.results ?? state.searchResults;
    state.searchCount = patch.count ?? state.searchCount;
    state.searchIndex = patch.index ?? state.searchIndex;
    state.searchError = patch.error ?? state.searchError;
    render();
  },
});
state.searchRetry = () => searchController.schedule(state.query);

$('workspace-root-dialog').addEventListener('cancel', (event) => {
  event.preventDefault();
  closeDialog($('workspace-root-dialog'));
});

document.addEventListener('click', (event) => {
  const interviewAction = event.target.closest('[data-interview-action]');
  if (interviewAction) { void handleInterviewAction(interviewAction.dataset.interviewAction); return; }
  const searchResult = event.target.closest('[data-search-url]');
  if (searchResult) { navigate(searchResult.dataset.searchUrl); return; }
  const focus = event.target.closest('[data-focus-id]');
  if (focus) { selectFocus(focus.dataset.focusId); return; }
  const make = event.target.closest('[data-make-id]');
  if (make) { makeItem(make.dataset.makeId); return; }
  const join = event.target.closest('[data-join-id]');
  if (join) { addIdeaToComposition(join.dataset.joinId); return; }
  const adopt = event.target.closest('[data-adopt-id]');
  if (adopt) { adoptIdea(adopt.dataset.adoptId); return; }
  const detail = event.target.closest('[data-detail-id]');
  if (detail) { openDetail(detail.dataset.detailId); return; }
  const favoriteMaterial = event.target.closest('[data-favorite-material-id]');
  if (favoriteMaterial) { toggleMaterialFavorite(favoriteMaterial.dataset.favoriteMaterialId); return; }
  const archiveMaterial = event.target.closest('[data-archive-material-id]');
  if (archiveMaterial) { toggleMaterialArchived(archiveMaterial.dataset.archiveMaterialId); return; }
  const locate = event.target.closest('[data-locate-excerpt]');
  if (locate) {
    state.pendingExcerptHighlight = { materialId: locate.dataset.locateExcerpt, excerpt: locate.dataset.excerpt || '', occurrence: Number(locate.dataset.occurrence || 0) };
    openMaterial(locate.dataset.locateExcerpt);
    return;
  }
  const applyMessage = event.target.closest('[data-apply-message-id]');
  if (applyMessage) { applyDiscussionMessage(applyMessage.dataset.applyMessageId); return; }
  const caseLink = event.target.closest('[data-case-id]');
  if (caseLink) { navigate('/cases/' + encodeURIComponent(caseLink.dataset.caseId)); return; }
  const material = event.target.closest('[data-material-id]');
  if (material) { openMaterial(material.dataset.materialId); return; }
  const save = event.target.closest('[data-save-file]');
  if (save) { saveWorkspaceFile(save.dataset.saveFile); }
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && state.videoRendering) cancelVideoRender();
});

$('runtime-reload').addEventListener('click', () => window.location.reload());
$('workspace-root-button').addEventListener('click', async () => {
  await loadWorkspaceRoot();
  openDialog($('workspace-root-dialog'));
  $('workspace-root-input').focus();
});
$('workspace-root-cancel').addEventListener('click', () => closeDialog($('workspace-root-dialog')));
$('workspace-root-form').addEventListener('submit', saveWorkspaceRoot);
$('detail-video').addEventListener('click', () => { if (state.currentItem) openVideo(state.currentItem.item_id); });
$('workspace-video').addEventListener('click', () => { if (state.currentItem) openVideo(state.currentItem.item_id); });
$('video-back').addEventListener('click', () => { if (state.currentItem) navigate(`/items/${encodeURIComponent(state.currentItem.item_id)}/workspace`); });
$('video-format-switch').addEventListener('click', switchVideoToArticle);
$('video-add-point').addEventListener('click', () => {
  if (!state.video) return;
  state.video.plan.points.push({ title: '新观点', description: '' });
  renderVideoPoints();
  state.videoPointsDirty = true;
  markVideoDirty();
});
$('video-to-script').addEventListener('click', () => { if (state.videoPointsDirty) syncScenesFromPoints(); setVideoStep('script'); setVideoPane(1); });
$('video-back-points').addEventListener('click', () => setVideoStep('points'));
$('video-save-script').addEventListener('click', async () => { if (await saveVideoPlan()) showToast('分镜脚本已保存'); });
$('video-to-render').addEventListener('click', async () => {
  if (!await saveVideoPlan()) return;
  setVideoStep('render');
  await renderVideoPreview();
});
$('video-back-script').addEventListener('click', () => setVideoStep('script'));
$('video-save-render').addEventListener('click', async () => { if (await saveVideoPlan()) showToast('渲染代码已保存'); });
$('video-generate').addEventListener('click', generateVideo);
$('video-skill-update').addEventListener('click', prefillVideoSkillUpdate);
$('video-render-code').addEventListener('input', () => { state.videoCodeDirty = true; markVideoDirty(); });
['video-width', 'video-height', 'video-fps', 'video-style'].forEach((id) => $(id).addEventListener('change', () => { markVideoDirty(); renderVideoPreview(); }));
document.querySelectorAll('[data-video-swipe]').forEach((button) => button.addEventListener('click', () => setVideoPane(Number(button.dataset.videoSwipe))));
let swipeStartX = null;
let swipeStartY = null;
let swipeStartPane = 0;
let swipeDragging = false;
$('video-swiper').addEventListener('pointerdown', (event) => {
  if (!event.isPrimary || event.button !== 0) return;
  swipeStartX = event.clientX;
  swipeStartY = event.clientY;
  swipeStartPane = state.videoPane;
  swipeDragging = false;
});
$('video-swiper').addEventListener('pointermove', (event) => {
  if (swipeStartX === null || swipeStartY === null) return;
  const deltaX = event.clientX - swipeStartX;
  const deltaY = event.clientY - swipeStartY;
  if (!swipeDragging && Math.abs(deltaY) > Math.abs(deltaX) && Math.abs(deltaY) > 8) {
    swipeStartX = null;
    swipeStartY = null;
    return;
  }
  if (!swipeDragging && Math.abs(deltaX) < 6) return;
  swipeDragging = true;
  $('video-swiper').setPointerCapture(event.pointerId);
  $('video-track').classList.add('dragging');
  const width = $('video-swiper').clientWidth;
  let nextOffset = -swipeStartPane * width + deltaX;
  if ((swipeStartPane === 0 && nextOffset > 0) || (swipeStartPane === 1 && nextOffset < -width)) nextOffset *= .22;
  $('video-track').style.transform = `translateX(${nextOffset}px)`;
});
$('video-swiper').addEventListener('pointerup', (event) => {
  if (swipeStartX === null) return;
  const delta = event.clientX - swipeStartX;
  const width = $('video-swiper').clientWidth;
  const nextPane = Math.abs(delta) > Math.max(45, width * .15) ? (delta < 0 ? 1 : 0) : swipeStartPane;
  swipeStartX = null;
  swipeStartY = null;
  swipeDragging = false;
  $('video-track').classList.remove('dragging');
  setVideoPane(nextPane);
});
$('video-swiper').addEventListener('pointercancel', () => {
  swipeStartX = null;
  swipeStartY = null;
  swipeDragging = false;
  $('video-track').classList.remove('dragging');
  setVideoPane(state.videoPane);
});

$('retry-button').addEventListener('click', loadItems);
$('search-input').addEventListener('input', (event) => {
  state.query = event.target.value.trim();
  searchController.schedule(state.query);
});
$('kind-filter').addEventListener('change', (event) => { state.kind = event.target.value; render(); });
document.querySelectorAll('[data-idea-tab]').forEach((button) => button.addEventListener('click', () => { state.ideaTab = button.dataset.ideaTab; render(); }));
$('composition-intent').addEventListener('input', (event) => { state.composition.intent = event.target.value; queueSaveComposition(); });
$('composition-format').addEventListener('change', (event) => { state.composition.format = event.target.value; queueSaveComposition(); });
$('composition-start').addEventListener('click', startCase);
$('case-back').addEventListener('click', () => navigate('/dashboard'));
$('case-save').addEventListener('click', saveCaseDraft);
$('case-video-save').addEventListener('click', saveCaseVideo);
$('case-video-save-bottom').addEventListener('click', saveCaseVideo);
$('case-video-add-point').addEventListener('click', addCaseVideoPoint);
$('case-library-form').addEventListener('submit', registerLibrarySource);
$('case-library-refresh').addEventListener('click', () => { void loadLibrarySources(); });
$('case-library-sources').addEventListener('click', (event) => { const button = event.target.closest('[data-library-source-id]'); if (button) void toggleLibrarySource(button.dataset.librarySourceId); });
$('case-video-add-scene').addEventListener('click', addCaseVideoScene);
$('case-compare-generate').addEventListener('click', generateStyleComparison);
$('case-sample-prepare').addEventListener('click', prepareSampleGroup);
$('case-sample-approve').addEventListener('click', approveSampleGroup);
$('case-preview-generate').addEventListener('click', () => { void generateCasePreview(false); });
$('case-preview-chapter').addEventListener('change', () => { void generateCasePreview(true); });
$('case-preview-cancel').addEventListener('click', cancelCasePreview);
$('case-narration-scene').addEventListener('change', syncCaseNarrationSegmentInputs);
$('case-narration-save').addEventListener('click', () => { void saveCaseNarrationSegment(); });
$('case-narration-calibrate').addEventListener('click', () => { void calibrateCaseNarration(); });
$('case-music-save').addEventListener('click', () => { void saveCaseMusicCue(); });
$('case-effect-save').addEventListener('click', () => { void saveCaseEffectCue(); });
$('case-render-silent').addEventListener('click', () => { void generateCaseRender('silent'); });
$('case-render-background').addEventListener('click', () => { void generateCaseRender('background'); });
$('case-render-full').addEventListener('click', () => { void generateCaseRender('full'); });
$('case-render-cancel').addEventListener('click', cancelCaseRenderUi);
$('case-render-list').addEventListener('click', (event) => { const button = event.target.closest('[data-render-select]'); if (button) void selectCaseRenderUi(button.dataset.renderSelect); });
$('case-lesson-form').addEventListener('submit', (event) => { void submitSopLesson(event); });
$('case-sop-draft').addEventListener('click', (event) => { const button = event.target.closest('[data-sop-adopt]'); if (button) void adoptSopSectionUi(button.dataset.sopAdopt); });
$('case-sop-revisions').addEventListener('click', (event) => { const view = event.target.closest('[data-sop-view]'); const back = event.target.closest('[data-sop-rollback]'); if (view) void viewSopRevisionUi(view.dataset.sopView); else if (back) void rollbackSopUi(back.dataset.sopRollback); });
$('case-compare-grid').addEventListener('click', (event) => { const button = event.target.closest('button'); if (button) { event.preventDefault(); } });
$('case-video-chapters').addEventListener('input', () => { state.caseVideoDirty = true; });
$('case-video-code').addEventListener('input', () => { state.caseVideoDirty = true; });
['case-video-width', 'case-video-height', 'case-video-fps'].forEach((id) => $(id).addEventListener('change', () => { state.caseVideoDirty = true; }));
$('case-publication-prepare').addEventListener('click', prepareCasePublication);
$('case-publication-save').addEventListener('click', saveCasePublication);
$('case-publication-copy').addEventListener('click', copyCasePublication);
$('case-publication-check').addEventListener('click', checkCasePublication);
$('case-cards-refresh').addEventListener('click', () => { void refreshCaseCards(true); });
$('case-cards-ai-fix').addEventListener('click', prefillCardsTodoToCopilot);
$('case-cards-export').addEventListener('click', () => { void exportCaseCards(); });
$('case-cards-theme').addEventListener('change', () => { void refreshCaseCards(true); });
$('case-cards-occlusion').addEventListener('change', () => { void refreshCaseCards(true); });
['case-cards-cover-title', 'case-cards-cover-topic', 'case-cards-cover-subtitle'].forEach((id) => {
  $(id).addEventListener('change', () => { void refreshCaseCards(true); });
});
window.addEventListener('resize', () => syncCaseCardsViewport());
$('case-production-toggle').addEventListener('click', toggleCaseProduction);
$('case-publication-record-save').addEventListener('click', savePublicationRecord);
$('case-review-toggle').addEventListener('click', () => {
  const form = $('case-review-form');
  form.hidden = !form.hidden;
  $('case-review-section').hidden = form.hidden && !state.caseReviews.some((review) => review.status === 'pending');
  if (!form.hidden) {
    $('case-review-block').replaceChildren(...state.caseBlocks.map((block, index) => {
      const option = document.createElement('option');
      option.value = String(index);
      option.textContent = 'block-' + index + ' · ' + block.raw.slice(0, 40);
      return option;
    }));
  }
});
$('case-review-form').addEventListener('submit', createCaseReview);
window.addEventListener('pagehide', () => { if (state.caseDirty) void saveCaseDraft(); });
$('idea-refresh').addEventListener('click', async () => {
  const button = $('idea-refresh');
  button.disabled = true;
  try {
    const response = await fetchWithRecovery('/api/discoveries/refresh', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    showToast(payload.message || '已有列表保持不变', true);
    await loadItems();
  } catch (error) {
    showToast('换一批失败：' + errorText(error), true);
  } finally {
    button.disabled = false;
  }
});
$('clear-filters').addEventListener('click', () => {
  state.query = '';
  searchController.schedule('');
  state.kind = 'all';
  $('search-input').value = '';
  $('kind-filter').value = 'all';
  render();
});
$('detail-back').addEventListener('click', () => navigate('/dashboard'));
$('workspace-back').addEventListener('click', () => { if (state.currentItem) navigate(`/items/${encodeURIComponent(state.currentItem.item_id)}`); });
$('detail-activate').addEventListener('click', () => { if (state.currentItem) makeItem(state.currentItem.item_id); });
$('detail-featured').addEventListener('click', toggleDetailFeatured);
$('detail-status').addEventListener('change', (event) => updateDetailStatus(event.target.value));
$('detail-content-edit').addEventListener('click', () => setDetailEditing(true));
$('detail-content-cancel').addEventListener('click', () => setDetailEditing(false));
$('detail-content-save').addEventListener('click', saveDetailContent);
$('focus-primary').addEventListener('click', () => {
  const item = getFocusItem();
  if (!item || state.activating) return;
  if (item.kind !== 'idea' || ['done', 'archived', 'dropped'].includes(item.status)) openDetail(item.item_id);
  else if (item.status === 'active') makeItem(item.item_id);
  else activateItem(item.item_id, true);
});
$('save-all').addEventListener('click', saveAllWorkspaceFiles);
$('brand-home').addEventListener('click', () => selectSidebarView('inspiration'));
$('nav-inspiration').addEventListener('click', () => selectSidebarView('inspiration'));
$('nav-materials').addEventListener('click', () => selectSidebarView('materials'));
$('nav-active').addEventListener('click', () => selectSidebarView('active'));
$('nav-featured').addEventListener('click', () => selectSidebarView('featured'));
$('nav-done').addEventListener('click', () => selectSidebarView('done'));
$('nav-archived').addEventListener('click', () => selectSidebarView('archived'));
$('global-search').addEventListener('click', () => {
  if (location.pathname !== '/dashboard') navigate('/dashboard');
  closeDrawers();
  window.setTimeout(() => $('search-input').focus(), 30);
});
$('mobile-nav-toggle').addEventListener('click', () => {
  const open = document.body.classList.toggle('nav-open');
  document.body.classList.remove('ai-open');
  $('mobile-nav-toggle').setAttribute('aria-expanded', String(open));
  $('mobile-ai-toggle').setAttribute('aria-expanded', 'false');
});
$('mobile-ai-toggle').addEventListener('click', () => {
  const open = document.body.classList.toggle('ai-open');
  document.body.classList.remove('nav-open');
  $('mobile-ai-toggle').setAttribute('aria-expanded', String(open));
  $('mobile-nav-toggle').setAttribute('aria-expanded', 'false');
});
$('right-close').addEventListener('click', closeDrawers);
$('drawer-scrim').addEventListener('click', closeDrawers);
$('tab-copilot').addEventListener('click', () => selectRightTab('copilot'));
$('tab-sources').addEventListener('click', () => selectRightTab('sources'));
$('view-current-item').addEventListener('click', () => {
  if (state.currentMaterial) openMaterial(state.currentMaterial.item_id);
  else if (state.currentItem) openDetail(state.currentItem.item_id);
});
$('copilot-form').addEventListener('submit', sendCopilotMessage);
$('copilot-input').addEventListener('input', updateComposerState);
$('copilot-input').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); $('copilot-form').requestSubmit(); }
});
$('copilot-stop').addEventListener('click', stopCopilot);
$('copilot-new').addEventListener('click', newConversation);
$('copilot-open-chat').addEventListener('click', openCopilotChat);
$('copilot-skill').addEventListener('change', (event) => { copilot.skillId = event.target.value; });
$('copilot-local-only').addEventListener('change', (event) => { copilot.localOnly = event.target.checked; });
$('mode-chat').addEventListener('click', () => setCopilotMode('chat'));
$('mode-task').addEventListener('click', () => setCopilotMode('task'));
$('mode-interview').addEventListener('click', () => setCopilotMode('interview'));
$('material-search').addEventListener('input', (event) => { state.materialQuery = event.target.value.trim().toLowerCase(); renderMaterials(); });
document.querySelectorAll('[data-material-tab]').forEach((button) => button.addEventListener('click', () => { state.materialTab = button.dataset.materialTab; renderMaterials(); }));
$('material-source-filter').addEventListener('change', (event) => { state.materialSource = event.target.value; renderMaterials(); });
$('material-type-filter').addEventListener('change', (event) => { state.materialType = event.target.value; renderMaterials(); });
$('material-clear-filters').addEventListener('click', clearMaterialFilters);
$('material-meta-form').addEventListener('submit', saveMaterialMeta);
$('material-body-form').addEventListener('submit', saveMaterialBody);
$('material-clip-button').addEventListener('click', clipMaterialBody);
$('capture-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const input = $('capture-input');
  const text = input.value.trim();
  if (!text) { showToast('先写点什么，或把文件、链接拖下来。', true); return; }
  const submit = event.submitter || $('capture-submit');
  submit.disabled = true;
  const idle = submit.textContent;
  submit.textContent = '正在收集…';
  try {
    const outcome = await dispatchCapture({ text });
    if (outcome.ok) input.value = '';
  } catch (error) {
    showToast(`收集失败：${errorText(error)}`, true);
  } finally {
    submit.disabled = false;
    submit.textContent = idle;
  }
});
$('material-content').addEventListener('mouseup', syncMaterialSelectionTools);
document.addEventListener('selectionchange', () => {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed) hideMaterialSelectionTools();
  else syncMaterialSelectionTools();
});
$('content-scroll').addEventListener('scroll', syncMaterialSelectionTools, { passive: true });
$('material-selection-tools').addEventListener('mousedown', (event) => event.preventDefault());
$('material-selection-save').addEventListener('click', prefillSelectionIdea);
$('material-selection-copy').addEventListener('click', copyMaterialSelection);
$('material-selection-ai').addEventListener('click', prefillSelectionToCopilot);
$('material-assets-button').addEventListener('click', downloadMaterialAssets);
$('material-media-download').addEventListener('click', downloadMaterialMedia);
$('material-favorite').addEventListener('click', () => { if (state.currentMaterial) toggleMaterialFavorite(state.currentMaterial.item_id); });
$('material-archive').addEventListener('click', () => { if (state.currentMaterial) toggleMaterialArchived(state.currentMaterial.item_id); });
$('material-back').addEventListener('click', () => navigate('/materials'));
$('material-ai').addEventListener('click', prefillMaterialIdeas);
$('idea-point-form').addEventListener('input', rememberIdeaPoint);
$('idea-point-form').addEventListener('submit', saveIdeaPoint);
$('discovery-toggle').addEventListener('click', toggleDiscoveryPanel);
$('discovery-form').addEventListener('submit', searchDiscoveries);
$('add-link').addEventListener('click', () => {
  const form = $('link-form');
  form.hidden = !form.hidden;
  $('add-link').setAttribute('aria-expanded', String(!form.hidden));
  if (!form.hidden) {
    motionEnter(form, 5);
    $('link-url').focus();
  }
});
$('link-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const url = $('link-url').value.trim();
  const note = $('link-note').value.trim();
  const ideaText = $('link-idea').value.trim();
  const clip = $('link-clip').checked;
  if (!/^https?:\/\//i.test(url)) { showToast('请输入 http(s) 链接。', true); return; }
  const submit = event.submitter;
  if (submit) {
    submit.dataset.idleLabel = submit.textContent;
    submit.textContent = '正在保存…';
    submit.disabled = true;
  }
  try {
    const saved = await captureMaterial({ source_type: 'link', url, content: note, clip, ...(ideaText ? { idea: { content: ideaText } } : {}) });
    $('link-form').hidden = true;
    $('add-link').setAttribute('aria-expanded', 'false');
    $('link-url').value = '';
    $('link-note').value = '';
    $('link-idea').value = '';
    $('link-clip').checked = true;
    showToast(describeCapture(saved), false, saved.duplicate ? () => openMaterial(saved.item.item_id) : null, '查看已有素材');
    if (!saved.duplicate) navigate('/materials');
  } catch (error) {
    showToast(`链接保存失败：${errorText(error)}`, true);
  } finally {
    if (submit) {
      submit.textContent = submit.dataset.idleLabel || '添加链接';
      submit.disabled = false;
    }
  }
});

initDragHandlers();

document.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    $('global-search').click();
  }
  if (event.key === 'Escape') closeDrawers();
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    if (state.videoDirty) markVideoDirty();
    persistCopilot(true);
    void flushDrafts().then((result) => {
      if (result.failed) showToast('部分草稿未能写入本地草稿库，请保持页面打开并重试保存。', true);
    });
  }
});
window.addEventListener('pagehide', () => {
  if (state.videoDirty) markVideoDirty();
  persistCopilot(true);
  void flushDrafts();
});
window.addEventListener('popstate', route);

route();
void loadComposition();
void loadCases();
void loadSkills();
void loadMaterials();
