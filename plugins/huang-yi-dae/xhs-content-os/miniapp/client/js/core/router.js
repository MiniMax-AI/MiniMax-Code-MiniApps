import { $, copilot, errorText, sidebarViews, state } from './state.js';
import { motionEnter } from './motion.js';
import { closeDrawers, setBreadcrumb, showToast } from './ui.js';
import { loadItems, render } from '../pages/home.js';
import { loadMaterial, loadMaterials } from '../pages/materials.js';
import { loadDetail } from '../pages/detail.js';
import { loadWorkspace } from '../pages/workspace.js';
import { openCase } from '../pages/case.js';
import { cancelVideoRender, openVideo } from '../pages/video.js';
import { syncCopilotContext } from '../copilot/session.js';
import { finishProgress, startProgress } from './progress.js';
import { describeFailure, recordClientDiagnostic } from './diagnostics.js';
import { renderCopilot, renderCopilotContext, renderMessages, renderSources } from '../copilot/ui.js';

let renderedView = '';

export function showView(name) {
  if (name !== 'video' && state.videoRendering) cancelVideoRender();
  const viewChanged = renderedView !== name;
  renderedView = name;
  state.view = name;
  if (name !== 'material') state.materialAiOpen = false;
  $('dashboard-view').hidden = name !== 'dashboard';
  $('materials-view').hidden = name !== 'materials';
  $('material-view').hidden = name !== 'material';
  $('case-view').hidden = name !== 'case';
  $('detail-view').hidden = name !== 'detail';
  $('workspace-view').hidden = name !== 'workspace';
  $('video-view').hidden = name !== 'video';
  const contextStatuses = ['active', 'done', 'archived'];
  const allowedPage = name === 'workspace' || name === 'video' || name === 'case' || (name === 'detail' && contextStatuses.includes(state.currentItem?.status)) || (name === 'material' && state.materialAiOpen);
  let hasContext = allowedPage && Boolean(state.currentItem);
  if (copilot.active && copilot.itemId !== state.currentItem?.item_id) hasContext = false;
  document.body.classList.toggle('no-context', !hasContext);
  $('mobile-ai-toggle').hidden = !hasContext;
  if (!hasContext) closeDrawers();
  $('content-scroll').scrollTop = 0;
  render();
  renderCopilotContext();
  renderMessages();
  renderSources();
  if (viewChanged) motionEnter($(`${name}-view`), 5);
  void syncCopilotContext();
}

export function selectSidebarView(view) {
  if (!sidebarViews[view]) return;
  state.sidebarView = view;
  state.focusItemId = '';
  state.currentItem = null;
  state.currentMaterial = null;
  setBreadcrumb(sidebarViews[view].title);
  navigate(view === 'materials' ? '/materials' : '/dashboard');
}

export function navigate(path) {
  history.pushState({}, '', path);
  closeDrawers();
  route();
}

export async function route() {
  const token = ++state.routeToken;
  startProgress('global-progress', '正在打开页面…', { delay: 350 });
  if (location.pathname === '/materials') {
    const fromReader = state.view === 'material';
    state.currentItem = null;
    state.currentMaterial = null;
    state.sidebarView = 'materials';
    setBreadcrumb('素材库');
    showView('materials');
    if (fromReader) $('content-scroll').scrollTop = state.materialListScrollTop;
    void loadItems();
    await loadMaterials();
    finishProgress('global-progress');
    return;
  }
  const materialMatch = location.pathname.match(/^\/materials\/([^/]+)$/);
  if (materialMatch) {
    void loadItems();
    try {
      await loadMaterial(decodeURIComponent(materialMatch[1]), token);
    } catch (error) {
      if (token !== state.routeToken) return;
      recordClientDiagnostic({ level: 'error', event: 'page.route_failed', code: error && error.code ? error.code : 'ROUTE_FAILED', message: errorText(error), stage: location.pathname });
      state.currentMaterial = null;
      state.currentItem = null;
      showView('materials');
      showToast('素材打开失败：' + describeFailure(error, '找不到这个素材，可能已移动或改名。'), true);
      await loadMaterials();
    } finally {
      if (token === state.routeToken) finishProgress('global-progress');
    }
    return;
  }
  const caseRouteMatch = location.pathname.match(/^\/cases\/([^/]+)$/);
  if (caseRouteMatch) {
    state.currentItem = null;
    state.currentMaterial = null;
    try { await openCase(decodeURIComponent(caseRouteMatch[1]), token); } catch (error) {
      if (token !== state.routeToken) return;
      recordClientDiagnostic({ level: 'error', event: 'page.route_failed', code: error && error.code ? error.code : 'ROUTE_FAILED', message: errorText(error), stage: location.pathname });
      showToast('案例打开失败：' + describeFailure(error, '没有找到这个案例，可能已被删除或移动。'), true);
    } finally {
      if (token === state.routeToken) finishProgress('global-progress');
    }
    return;
  }
  const videoRouteMatch = location.pathname.match(/^\/items\/([^/]+)\/video$/);
  if (videoRouteMatch) {
    state.currentMaterial = null;
    state.focusItemId = decodeURIComponent(videoRouteMatch[1]);
    void loadItems();
    try {
      await openVideo(decodeURIComponent(videoRouteMatch[1]), false, token);
    } catch (error) {
      if (token !== state.routeToken) return;
      recordClientDiagnostic({ level: 'error', event: 'page.route_failed', code: error && error.code ? error.code : 'ROUTE_FAILED', message: errorText(error), stage: location.pathname });
      showToast('视频脚本打开失败：' + describeFailure(error, '没有找到这个视频脚本，可能已被删除或移动。'), true);
    } finally {
      if (token === state.routeToken) finishProgress('global-progress');
    }
    return;
  }
  const match = location.pathname.match(/^\/items\/([^/]+)(\/workspace)?$/);
  if (!match) {
    state.currentItem = null;
    state.currentMaterial = null;
    setBreadcrumb('灵感库');
    showView('dashboard');
    await loadItems();
    finishProgress('global-progress');
    return;
  }
  state.currentMaterial = null;
  const itemId = decodeURIComponent(match[1]);
  state.focusItemId = itemId;
  void loadItems();
  try {
    if (match[2]) await loadWorkspace(itemId, token);
    else await loadDetail(itemId, token);
  } catch (error) {
    if (token !== state.routeToken) return;
    recordClientDiagnostic({ level: 'error', event: 'page.route_failed', code: error && error.code ? error.code : 'ROUTE_FAILED', message: errorText(error), stage: location.pathname });
    state.currentItem = null;
    showView('dashboard');
    showToast('打开失败：' + describeFailure(error, '找不到这个条目，可能已被移动或改名。'), true);
    await loadItems();
  } finally {
    if (token === state.routeToken) finishProgress('global-progress');
  }
}
