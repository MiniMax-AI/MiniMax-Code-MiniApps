import { $, copilot, createEl, draftKey, errorText, icon, readDraft, state, writeDraft } from '../core/state.js';
import { fetchWithRecovery } from '../core/api.js';
import { motionConfirm, motionFade, playMotion } from '../core/motion.js';
import { closeDrawers, setBreadcrumb, showToast, updateGlobalSaveState } from '../core/ui.js';
import { loadItems } from './home.js';
import { navigate, showView } from '../core/router.js';
import { renderCopilot, selectRightTab } from '../copilot/ui.js';

export async function updateContentFormat(itemId, contentFormat, token = null) {
  const response = await fetchWithRecovery(`/api/items/${encodeURIComponent(itemId)}/format`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ contentFormat }) });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
  if (token !== null && token !== state.routeToken) return null;
  if (state.currentItem?.item_id === itemId) state.currentItem.content_format = contentFormat;
  const listed = state.items.find((item) => item.item_id === itemId);
  if (listed) listed.content_format = contentFormat;
  return payload.item;
}

export async function switchVideoToArticle() {
  if (!state.currentItem || state.videoSaving || state.videoOpening) return;
  const itemId = state.currentItem.item_id;
  const routeToken = state.routeToken;
  try {
    if (state.videoDirty && !await saveVideoPlan()) return;
    if (state.currentItem?.item_id !== itemId || state.routeToken !== routeToken || state.videoSaving || state.videoOpening) return;
    state.videoSaving = true;
    await updateContentFormat(itemId, 'article', routeToken);
    if (state.currentItem?.item_id !== itemId || state.routeToken !== routeToken) return;
    navigate(`/items/${encodeURIComponent(itemId)}/workspace`);
  } catch (error) {
    if (state.currentItem?.item_id === itemId && state.routeToken === routeToken) showToast(`切换失败：${errorText(error)}`, true);
  } finally {
    state.videoSaving = false;
  }
}

export async function openVideo(itemId, pushHistory = true, token = null) {
  if (!itemId || state.videoSaving) return;
  const routeToken = token ?? state.routeToken;
  const openToken = ++state.videoOpenToken;
  const isCurrent = () => openToken === state.videoOpenToken && routeToken === state.routeToken;
  if (state.videoRendering && state.currentItem?.item_id !== itemId) cancelVideoRender();
  state.videoOpening = true;
  try {
    if (state.currentItem?.content_format !== 'video') await updateContentFormat(itemId, 'video', routeToken);
    if (!isCurrent()) return;
    if (state.currentItem?.item_id !== itemId) {
      const itemResponse = await fetchWithRecovery(`/api/items/${encodeURIComponent(itemId)}`, { cache: 'no-store' });
      const itemPayload = await itemResponse.json();
      if (!itemResponse.ok) throw new Error(itemPayload.error || `HTTP ${itemResponse.status}`);
      if (!isCurrent()) return;
      if (!itemPayload.item?.item_id) throw new Error('条目格式不正确');
      state.currentItem = itemPayload.item;
    }
    const response = await fetchWithRecovery(`/api/items/${encodeURIComponent(itemId)}/video`, { cache: 'no-store' });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
    if (!isCurrent()) return;
    if (!payload.plan || !Array.isArray(payload.plan.scenes)) throw new Error('视频脚本格式不正确');
    state.currentItem = state.items.find((item) => item.item_id === itemId) || state.currentItem;
    state.video = payload;
    const videoDraft = await readDraft(draftKey('video', itemId));
    if (videoDraft) {
      try {
        const parsedDraft = JSON.parse(videoDraft);
        if (parsedDraft.plan && Array.isArray(parsedDraft.plan.scenes) && typeof parsedDraft.code === 'string') {
          state.video = { ...payload, plan: parsedDraft.plan, code: parsedDraft.code };
          state.videoDirty = true;
        }
      } catch { writeDraft(draftKey('video', itemId), null); }
    } else {
      state.videoDirty = false;
    }
    state.videoStep = 'points';
    state.videoPane = 1;
    state.videoCodeDirty = false;
    $('video-title').textContent = state.video.plan.title || state.currentItem?.title || '视频脚本';
    $('video-width').value = state.video.plan.width;
    $('video-height').value = state.video.plan.height;
    $('video-fps').value = state.video.plan.fps;
    $('video-style').value = state.video.plan.style;
    $('video-render-code').value = state.video.code;
    $('video-render-status').textContent = payload.artifact_exists ? '已有生成结果。' : '尚未生成。';
    $('video-render-status').classList.remove('error');
    $('video-artifact').hidden = !payload.artifact_exists;
    if (payload.artifact_exists) $('video-artifact').src = `${payload.artifact_url}?t=${Date.now()}`;
    else $('video-artifact').removeAttribute('src');
    renderVideoPoints();
    renderVideoScenes();
    setVideoStep('points');
    setBreadcrumb(`${state.currentItem?.title || payload.plan.title} · 视频脚本`);
    if (pushHistory) history.pushState({}, '', `/items/${encodeURIComponent(itemId)}/video`);
    closeDrawers();
    showView('video');
    renderVideoPreview();
  } catch (error) {
    if (isCurrent()) showToast(`视频脚本打开失败：${errorText(error)}`, true);
  } finally {
    if (openToken === state.videoOpenToken) state.videoOpening = false;
  }
}

export function markVideoDirty() {
  if (!state.video || !state.currentItem) return;
  state.videoDirty = true;
  state.videoEditVersion += 1;
  writeDraft(draftKey('video', state.currentItem.item_id), JSON.stringify({ plan: state.video.plan, code: $('video-render-code').value }));
  updateGlobalSaveState();
}

export function setVideoStep(step) {
  const changed = state.videoStep !== step;
  state.videoStep = step;
  const steps = ['points', 'script', 'render'];
  steps.forEach((name, index) => {
    $(`video-step-${name}`).hidden = name !== step;
    const indicator = document.querySelector(`[data-video-step="${name}"]`);
    const done = index < steps.indexOf(step);
    indicator?.classList.toggle('active', name === step);
    indicator?.classList.toggle('done', done);
    if (name === step) indicator?.setAttribute('aria-current', 'step');
    else indicator?.removeAttribute('aria-current');
    const number = indicator?.querySelector('.video-step-index');
    if (number) {
      const nextText = done ? '✓' : String(index + 1);
      if (number.textContent !== nextText) {
        number.textContent = nextText;
        if (changed) motionConfirm(number);
      }
    }
  });
  if (changed) motionFade($(`video-step-${step}`));
}

export function renderVideoPoints() {
  if (!state.video) return;
  const build = (container) => {
    container.replaceChildren();
    state.video.plan.points.forEach((point, index) => {
      const row = createEl('div', 'video-point');
      const title = createEl('input', 'input');
      title.value = point.title;
      title.setAttribute('aria-label', `观点 ${index + 1} 标题`);
      const description = createEl('textarea', 'editor');
      description.value = point.description;
      description.setAttribute('aria-label', `观点 ${index + 1} 说明`);
      title.addEventListener('input', () => { point.title = title.value; state.videoPointsDirty = true; markVideoDirty(); });
      description.addEventListener('input', () => { point.description = description.value; state.videoPointsDirty = true; markVideoDirty(); });
      row.append(title, description);
      container.appendChild(row);
    });
  };
  build($('video-point-list'));
  build($('video-swipe-points'));
  state.videoPointsDirty = false;
}

export function buildVideoSceneCard(scene, index) {
  const card = createEl('article', 'scene-card');
  const time = createEl('div', 'scene-time');
  const start = createEl('input', 'input');
  start.type = 'number';
  start.min = '0';
  start.step = '0.1';
  start.value = scene.startSeconds;
  start.setAttribute('aria-label', `分镜 ${index + 1} 开始秒数`);
  const end = createEl('input', 'input');
  end.type = 'number';
  end.min = '0.1';
  end.step = '0.1';
  end.value = scene.endSeconds;
  end.setAttribute('aria-label', `分镜 ${index + 1} 结束秒数`);
  start.addEventListener('input', () => { scene.startSeconds = Number(start.value); markVideoDirty(); });
  end.addEventListener('input', () => { scene.endSeconds = Number(end.value); markVideoDirty(); });
  time.append(start, createEl('span', '', '秒 —'), end, createEl('span', '', '秒'));
  card.appendChild(time);
  const fields = [
    ['画面', 'visual', `分镜 ${index + 1} 画面`],
    ['旁白', 'narration', `分镜 ${index + 1} 旁白`],
    ['屏幕文字', 'onScreenText', `分镜 ${index + 1} 屏幕文字`],
  ];
  fields.forEach(([label, key, aria]) => {
    const wrapper = createEl('label', '', label);
    const input = createEl('textarea', 'editor');
    input.value = scene[key];
    input.setAttribute('aria-label', aria);
    input.addEventListener('input', () => { scene[key] = input.value; markVideoDirty(); });
    wrapper.appendChild(input);
    card.appendChild(wrapper);
  });
  return card;
}

export function renderVideoScenes() {
  const container = $('video-scene-list');
  const renderToken = ++state.videoSceneRenderToken;
  if (!state.video) {
    container.replaceChildren();
    container.classList.remove('bulk');
    return;
  }
  const scenes = state.video.plan.scenes;
  if (scenes.length <= 24) {
    container.classList.remove('bulk');
    const fragment = document.createDocumentFragment();
    scenes.forEach((scene, index) => fragment.appendChild(buildVideoSceneCard(scene, index)));
    container.replaceChildren(fragment);
    container.removeAttribute('aria-busy');
    return;
  }
  // 大量分镜按帧构建，避免一次创建数百个输入控件形成长任务。
  container.classList.add('bulk');
  container.setAttribute('aria-busy', 'true');
  const fragment = document.createDocumentFragment();
  let index = 0;
  const buildChunk = () => {
    if (renderToken !== state.videoSceneRenderToken) return;
    const end = Math.min(index + 12, scenes.length);
    for (; index < end; index += 1) fragment.appendChild(buildVideoSceneCard(scenes[index], index));
    if (index < scenes.length) {
      window.requestAnimationFrame(buildChunk);
      return;
    }
    container.replaceChildren(fragment);
    container.removeAttribute('aria-busy');
  };
  window.requestAnimationFrame(buildChunk);
}

export function syncScenesFromPoints() {
  if (!state.video) return;
  const points = state.video.plan.points;
  const scenes = points.map((point, index) => {
    const existing = state.video.plan.scenes[index];
    const startSeconds = existing?.startSeconds ?? index * 6;
    const endSeconds = existing?.endSeconds ?? startSeconds + 6;
    return {
      id: existing?.id || `scene-${index + 1}`,
      startSeconds,
      endSeconds,
      pointTitle: point.title,
      visual: existing?.visual || point.description || point.title,
      narration: existing?.narration || point.description || point.title,
      onScreenText: existing?.onScreenText || point.title,
    };
  });
  state.video.plan.scenes = scenes;
  state.video.plan.durationSeconds = scenes.length ? Math.max(...scenes.map((scene) => scene.endSeconds)) : 15;
  renderVideoScenes();
  state.videoPointsDirty = false;
}

export function setVideoPane(index) {
  state.videoPane = index;
  $('video-track').style.transform = `translateX(-${index * 100}%)`;
  document.querySelectorAll('[data-video-swipe]').forEach((button) => {
    const active = Number(button.dataset.videoSwipe) === index;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
}

export async function saveVideoPlan() {
  if (!state.video || !state.currentItem || state.videoSaving || state.videoOpening) return false;
  state.videoSaving = true;
  try {
    const plan = {
      ...state.video.plan,
      width: Number($('video-width').value),
      height: Number($('video-height').value),
      fps: Number($('video-fps').value),
      style: $('video-style').value,
      renderStatus: state.video.plan.renderStatus === 'rendering' ? 'idle' : state.video.plan.renderStatus,
    };
    const itemId = state.currentItem.item_id;
    const codeSnapshot = $('video-render-code').value;
    const planSnapshot = JSON.parse(JSON.stringify(plan));
    const response = await fetchWithRecovery(`/api/items/${encodeURIComponent(itemId)}/video`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ plan: planSnapshot, code: codeSnapshot }) });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
    if (state.currentItem?.item_id === itemId) {
      const currentPlan = {
        ...state.video.plan,
        width: Number($('video-width').value),
        height: Number($('video-height').value),
        fps: Number($('video-fps').value),
        style: $('video-style').value,
      };
      const planChanged = JSON.stringify(currentPlan) !== JSON.stringify(planSnapshot);
      const codeChanged = $('video-render-code').value !== codeSnapshot;
      if (!planChanged && !codeChanged) {
        state.video = payload;
        state.videoCodeDirty = false;
        state.videoDirty = false;
        writeDraft(draftKey('video', itemId), null);
      } else {
        showToast('已保存，随后修改尚未保存');
      }
    }
    updateGlobalSaveState();
    if (state.currentItem?.item_id === itemId) renderVideoPreview();
    return true;
  } catch (error) {
    showToast(`视频脚本保存失败：${errorText(error)}`, true);
    return false;
  } finally {
    state.videoSaving = false;
  }
}

export async function loadRenderModule(code) {
  const blobUrl = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
  try {
    const module = await import(blobUrl);
    if (typeof module.drawFrame !== 'function') throw new Error('渲染代码必须导出 drawFrame(ctx, plan, seconds, width, height)');
    return module;
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

export async function renderVideoPreview() {
  if (!state.video || state.view !== 'video') return;
  try {
    const module = await loadRenderModule(state.video.code);
    const canvas = $('video-preview');
    canvas.width = state.video.plan.width;
    canvas.height = state.video.plan.height;
    const context = canvas.getContext('2d');
    module.drawFrame(context, state.video.plan, 0, canvas.width, canvas.height);
  } catch (error) {
    $('video-render-status').textContent = `预览失败：${errorText(error)}`;
    $('video-render-status').classList.add('error');
  }
}

export function cancelVideoRender() {
  if (!state.videoRendering) return;
  state.videoGenerationToken += 1;
  const cleanup = state.videoRenderCleanup;
  state.videoRenderCleanup = null;
  if (cleanup) cleanup();
  state.videoRendering = false;
  $('video-generate').disabled = false;
  $('video-generate').textContent = '生成视频';
  $('video-render-status').textContent = '生成已停止，可重新生成。';
}

export async function generateVideo() {
  if (!state.video || !state.currentItem || state.videoRendering) return;
  if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) {
    showToast('当前宿主浏览器不支持 Canvas 视频录制，请更新 MiniMax Code 后重试。', true);
    return;
  }
  const renderItemId = state.currentItem.item_id;
  const generation = ++state.videoGenerationToken;
  let cancelled = false;
  const renderPlan = {
    ...JSON.parse(JSON.stringify(state.video.plan)),
    width: Number($('video-width').value),
    height: Number($('video-height').value),
    fps: Number($('video-fps').value),
    style: $('video-style').value,
  };
  const renderCode = $('video-render-code').value;
  const renderEditVersion = state.videoEditVersion;
  if (!await saveVideoPlan()) return;
  if (state.currentItem?.item_id !== renderItemId || state.view !== 'video' || document.visibilityState === 'hidden') return;
  const renderCanvas = $('video-preview');
  const isCurrentVideo = () => generation === state.videoGenerationToken && state.currentItem?.item_id === renderItemId && state.view === 'video';
  state.videoRendering = true;
  $('video-generate').disabled = true;
  $('video-generate').textContent = '正在生成…';
  $('video-render-status').classList.remove('error');
  $('video-render-status').textContent = '正在逐帧生成并录制…';
  let recorder;
  let frameRequest = 0;
  let stream = null;
  let stopFrameLoop = null;
  state.videoRenderCleanup = () => {
    cancelled = true;
    window.cancelAnimationFrame(frameRequest);
    if (stopFrameLoop) stopFrameLoop();
    if (recorder && recorder.state !== 'inactive') recorder.stop();
    if (stream) stream.getTracks().forEach((track) => track.stop());
  };
  try {
    const module = await loadRenderModule(renderCode);
    if (cancelled || generation !== state.videoGenerationToken) return;
    const context = renderCanvas.getContext('2d');
    stream = renderCanvas.captureStream(renderPlan.fps);
    const mimeType = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((value) => MediaRecorder.isTypeSupported(value));
    if (!mimeType) throw new Error('当前浏览器没有可用的 WebM 编码器');
    recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 6_000_000 });
    const chunks = [];
    recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
    const stopped = new Promise((resolveStopped, rejectStopped) => {
      recorder.onstop = resolveStopped;
      recorder.onerror = (event) => rejectStopped(event.error || new Error('视频录制失败'));
    });
    recorder.start(500);
    const startedAt = performance.now();
    const durationMs = renderPlan.durationSeconds * 1000;
    await new Promise((resolveFrames, rejectFrames) => {
      stopFrameLoop = resolveFrames;
      const draw = (now) => {
        if (cancelled || generation !== state.videoGenerationToken) { resolveFrames(); return; }
        try {
          const elapsed = Math.min(durationMs, now - startedAt);
          const seconds = elapsed / 1000;
          module.drawFrame(context, renderPlan, seconds, renderCanvas.width, renderCanvas.height);
          if (elapsed < durationMs) {
            if (isCurrentVideo() && Math.floor(elapsed / 500) !== Math.floor((elapsed - 16) / 500)) $('video-render-status').textContent = `正在生成 ${seconds.toFixed(1)} / ${renderPlan.durationSeconds} 秒`;
            frameRequest = window.requestAnimationFrame(draw);
          } else {
            resolveFrames();
          }
        } catch (error) {
          rejectFrames(error);
        }
      };
      frameRequest = window.requestAnimationFrame(draw);
    });
    recorder.stop();
    await stopped;
    stream.getTracks().forEach((track) => track.stop());
    if (cancelled || generation !== state.videoGenerationToken) return;
    const blob = new Blob(chunks, { type: mimeType });
    if (!blob.size) throw new Error('录制结果为空');
    if (isCurrentVideo()) $('video-render-status').textContent = '正在保存视频到案例工作区…';
    const response = await fetchWithRecovery(`/api/items/${encodeURIComponent(renderItemId)}/video/artifact`, { method: 'PUT', headers: { 'content-type': 'application/webm' }, body: blob });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
    const readyPlan = { ...renderPlan, renderStatus: 'ready', artifactPath: payload.artifact_url };
    const planResponse = await fetchWithRecovery(`/api/items/${encodeURIComponent(renderItemId)}/video/status`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ renderStatus: 'ready', artifactPath: payload.artifact_url }) });
    if (!planResponse.ok) throw new Error('视频已生成，但计划状态保存失败');
    if (isCurrentVideo()) {
      const hasNewEdits = state.videoEditVersion !== renderEditVersion;
      state.video.artifact_exists = true;
      state.video.artifact_url = payload.artifact_url;
      $('video-artifact').src = `${payload.artifact_url}?t=${Date.now()}`;
      $('video-artifact').hidden = false;
      if (!hasNewEdits) {
        state.video.plan = readyPlan;
        state.videoDirty = false;
        writeDraft(draftKey('video', renderItemId), null);
        $('video-render-status').textContent = `生成完成，大小 ${(blob.size / 1024 / 1024).toFixed(2)} MB。`;
      } else {
        $('video-render-status').textContent = '视频已生成；生成期间的新修改仍保留为未保存草稿。';
      }
      updateGlobalSaveState();
    }
  } catch (error) {
    if (recorder && recorder.state !== 'inactive') recorder.stop();
    if (stream) stream.getTracks().forEach((track) => track.stop());
    if (!cancelled && isCurrentVideo()) {
      $('video-render-status').textContent = `生成失败：${errorText(error)}`;
      $('video-render-status').classList.add('error');
    }
  } finally {
    window.cancelAnimationFrame(frameRequest);
    if (stream) stream.getTracks().forEach((track) => track.stop());
    if (generation === state.videoGenerationToken) {
      state.videoRendering = false;
      state.videoRenderCleanup = null;
      if (isCurrentVideo()) {
        $('video-generate').disabled = false;
        $('video-generate').textContent = '生成视频';
      }
    }
  }
}

export function prefillVideoSkillUpdate() {
  if (!state.video || copilot.active) return;
  copilot.mode = 'task';
  $('copilot-input').value = `请根据当前案例「${state.currentItem.title}」本次视频生成结果，复盘并更新工作区 .minimax/skills/go-to-video/SKILL.md。只沉淀可复用的渲染经验、失败原因和修正方法，不要写入本案例私有内容。案例渲染代码：\n\n${state.video.code.slice(0, 12000)}`;
  renderCopilot();
  $('copilot-input').focus();
  if (window.matchMedia('(max-width: 980px)').matches) document.body.classList.add('ai-open');
}
