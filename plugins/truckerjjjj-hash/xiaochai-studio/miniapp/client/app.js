(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const els = {
    balancePill: $('balancePill'), balanceText: $('balanceText'),
    openSettingsBtn: $('openSettingsBtn'), bannerKeyBtn: $('bannerKeyBtn'), keyBanner: $('keyBanner'),
    tabs: Array.from(document.querySelectorAll('[role="tab"]')),
    panels: { image: $('panel-image'), video: $('panel-video'), tasks: $('panel-tasks') },
    taskCount: $('taskCount'),
    imageForm: $('imageForm'), imageModel: $('imageModel'), imageModelMeta: $('imageModelMeta'), imageModelsRetry: $('imageModelsRetry'),
    imagePrompt: $('imagePrompt'), imageSize: $('imageSize'), imageN: $('imageN'), imageRefs: $('imageRefs'), imageRefsPreview: $('imageRefsPreview'),
    imageError: $('imageError'), imageCost: $('imageCost'), imageSubmit: $('imageSubmit'), imageRecent: $('imageRecent'),
    videoForm: $('videoForm'), videoModel: $('videoModel'), videoModelMeta: $('videoModelMeta'), videoModelsRetry: $('videoModelsRetry'),
    videoPrompt: $('videoPrompt'), videoSeconds: $('videoSeconds'), videoAspect: $('videoAspect'), videoResolution: $('videoResolution'),
    videoRefs: $('videoRefs'), videoRefsPreview: $('videoRefsPreview'), videoError: $('videoError'), videoCost: $('videoCost'), videoSubmit: $('videoSubmit'), videoRecent: $('videoRecent'),
    refreshTasksBtn: $('refreshTasksBtn'), tasksError: $('tasksError'), taskList: $('taskList'),
    settingsDialog: $('settingsDialog'), settingsCloseBtn: $('settingsCloseBtn'), keyForm: $('keyForm'), apiKeyInput: $('apiKeyInput'), keyError: $('keyError'),
    keySaveBtn: $('keySaveBtn'), keyCancelBtn: $('keyCancelBtn'), keyInfo: $('keyInfo'), keyHintText: $('keyHintText'), balanceValue: $('balanceValue'),
    availableValue: $('availableValue'), quotaRow: $('quotaRow'), quotaValue: $('quotaValue'), dgxRow: $('dgxRow'), dgxValue: $('dgxValue'),
    keyStatusNote: $('keyStatusNote'), keyError2: $('keyError2'), keyRemoveBtn: $('keyRemoveBtn'), keyCloseBtn: $('keyCloseBtn'),
    confirmDialog: $('confirmDialog'), confirmTitle: $('confirmTitle'), confirmMessage: $('confirmMessage'), confirmOkBtn: $('confirmOkBtn'), confirmCancelBtn: $('confirmCancelBtn'),
    toast: $('toast')
  };

  const state = {
    status: null,
    models: { image: [], video: [] },
    modelsWarning: null,
    tasks: [],
    tab: 'image',
    refs: { image: [], video: [] },
    submitting: { image: false, video: false },
    draft: { image: {}, video: {} },
    pollTimer: null,
    tasksLoading: false,
    pendingConfirm: null,
    ready: false
  };

  // ---------- generic helpers ----------

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  async function api(path, options) {
    const init = Object.assign({}, options || {});
    if (init.body && !init.headers) init.headers = { 'content-type': 'application/json' };
    let res;
    try {
      res = await fetch(path, init);
    } catch (error) {
      const err = new Error('无法连接本地服务，请稍后重试。');
      err.cause = error;
      throw err;
    }
    let data = null;
    try { data = await res.json(); } catch (error) { data = null; }
    if (!res.ok) {
      const message = data && data.error && data.error.message ? data.error.message : '请求失败（' + res.status + '）';
      const err = new Error(message);
      err.status = res.status;
      err.code = data && data.error ? data.error.code : '';
      throw err;
    }
    return data;
  }

  function fmtPrice(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return '';
    if (value >= 100) return '¥' + value.toFixed(0);
    if (value >= 1) return '¥' + value.toFixed(2).replace(/0$/, '');
    return '¥' + String(Number(value.toFixed(4)));
  }

  function fmtCny(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
    return '¥' + value.toFixed(2);
  }

  function fmtTime(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '—';
    const pad = (n) => String(n).padStart(2, '0');
    const sameYear = date.getFullYear() === new Date().getFullYear();
    const base = pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes());
    return sameYear ? base : date.getFullYear() + '-' + base;
  }

  function fmtEta(seconds) {
    const n = Number(seconds);
    if (!Number.isFinite(n) || n <= 0) return '';
    if (n < 60) return Math.round(n) + ' 秒';
    return Math.round(n / 60) + ' 分钟';
  }

  function unitLabel(unit) {
    if (unit === 'image') return '张';
    if (unit === 'second') return '秒';
    if (unit === 'video' || unit === 'request' || unit === 'task') return '条';
    return '';
  }

  function showToast(message) {
    els.toast.textContent = message;
    els.toast.classList.add('show');
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => els.toast.classList.remove('show'), 3200);
  }

  function setFormError(kind, message) {
    const target = kind === 'image' ? els.imageError : els.videoError;
    target.textContent = message;
    target.hidden = false;
  }

  function clearFormError(kind) {
    const target = kind === 'image' ? els.imageError : els.videoError;
    target.textContent = '';
    target.hidden = true;
  }

  // ---------- tabs ----------

  function switchTab(tab) {
    if (!['image', 'video', 'tasks'].includes(tab)) tab = 'image';
    state.tab = tab;
    els.tabs.forEach((button) => {
      const active = button.id === 'tab-' + tab;
      button.setAttribute('aria-selected', active ? 'true' : 'false');
      button.tabIndex = active ? 0 : -1;
    });
    Object.keys(els.panels).forEach((key) => {
      els.panels[key].hidden = key !== tab;
    });
    try { localStorage.setItem('xiaochai-studio:tab', tab); } catch (error) { /* ignore */ }
  }

  // ---------- status / balance ----------

  function renderStatus() {
    const status = state.status;
    const hasKey = !!(status && status.hasKey);
    els.keyBanner.hidden = hasKey;
    els.openSettingsBtn.textContent = hasKey ? 'API 设置' : '配置 API Key';
    els.balancePill.classList.remove('warn');
    if (!hasKey) {
      els.balanceText.textContent = '未配置 API Key';
      return;
    }
    if (status.balanceError) {
      els.balanceText.textContent = '余额查询失败';
      els.balancePill.classList.add('warn');
      return;
    }
    const balance = status.balance;
    if (balance) {
      const available = typeof balance.availableCny === 'number' ? balance.availableCny : balance.balanceCny;
      els.balanceText.textContent = '可用 ' + fmtCny(available) + ' · 余额 ' + fmtCny(balance.balanceCny);
      if (typeof available === 'number' && available <= 0) els.balancePill.classList.add('warn');
    } else {
      els.balanceText.textContent = '已配置 API Key';
    }
  }

  async function refreshStatus() {
    try {
      state.status = await api('/api/status');
    } catch (error) {
      if (!state.status) state.status = { hasKey: false, balance: null, balanceError: null };
    }
    renderStatus();
    renderSettings();
  }

  // ---------- models ----------

  function getSelectedModel(kind) {
    const select = kind === 'image' ? els.imageModel : els.videoModel;
    const id = select.value;
    return state.models[kind].find((model) => model.id === id) || null;
  }

  function modelLabel(model) {
    const unit = unitLabel(model.unit);
    const price = typeof model.price_cny === 'number' ? ' · ' + fmtPrice(model.price_cny) + (unit ? '/' + unit : '') : '';
    const suffix = model.available === false ? '（暂不可用）' : '';
    return (model.name || model.id) + price + suffix;
  }

  function sortedForMenu(list) {
    return list.slice().sort((a, b) => Number(b.available !== false) - Number(a.available !== false));
  }

  function pickModelId(list, savedId, preferred) {
    const usable = list.filter((model) => model.available !== false);
    const pool = usable.length ? usable : list;
    if (savedId && pool.some((model) => model.id === savedId)) return savedId;
    for (const id of preferred) {
      if (pool.some((model) => model.id === id)) return id;
    }
    return pool.length ? pool[0].id : '';
  }

  function setSelectOptions(select, pairs, preferred) {
    select.innerHTML = pairs.map((pair) => '<option value="' + esc(pair[0]) + '">' + esc(pair[1]) + '</option>').join('');
    const values = pairs.map((pair) => pair[0]);
    let chosen = '';
    for (const candidate of preferred) {
      if (candidate !== undefined && candidate !== null && candidate !== '' && values.includes(String(candidate))) {
        chosen = String(candidate);
        break;
      }
    }
    if (!chosen && values.length) chosen = values[0];
    if (chosen) select.value = chosen;
  }

  function populateImageModels() {
    const list = sortedForMenu(state.models.image);
    const draft = state.draft.image || {};
    if (!list.length) {
      els.imageModel.innerHTML = '<option value="">暂无可选模型</option>';
      updateImageMeta();
      return;
    }
    els.imageModel.innerHTML = list.map((model) => {
      const disabled = model.available === false ? ' disabled' : '';
      return '<option value="' + esc(model.id) + '"' + disabled + ' title="' + esc(model.description || '') + '">' + esc(modelLabel(model)) + '</option>';
    }).join('');
    els.imageModel.value = pickModelId(list, draft.model, ['gpt-image-2.5-lite', 'gpt-image-2.5', 'gpt-image-2.6-lite', 'qwen-image-2.1-fast']);
    updateImageMeta();
  }

  function populateVideoModels() {
    const list = sortedForMenu(state.models.video);
    const draft = state.draft.video || {};
    if (!list.length) {
      els.videoModel.innerHTML = '<option value="">暂无可选模型</option>';
      updateVideoMeta();
      return;
    }
    els.videoModel.innerHTML = list.map((model) => {
      const disabled = model.available === false ? ' disabled' : '';
      return '<option value="' + esc(model.id) + '"' + disabled + ' title="' + esc(model.description || '') + '">' + esc(modelLabel(model)) + '</option>';
    }).join('');
    els.videoModel.value = pickModelId(list, draft.model, ['muse-720p', 'seedance-2.6-flash-720p', 'kling-image-4.0']);
    rebuildVideoParams();
    updateVideoMeta();
  }

  function rebuildVideoParams() {
    const model = getSelectedModel('video') || {};
    const draft = state.draft.video || {};
    const seconds = Array.isArray(model.seconds) && model.seconds.length ? model.seconds.map(String) : ['5'];
    const aspects = Array.isArray(model.aspect_ratios) && model.aspect_ratios.length ? model.aspect_ratios : ['16:9'];
    const resolutions = Array.isArray(model.resolutions) && model.resolutions.length ? model.resolutions : ['720p'];
    setSelectOptions(els.videoSeconds, seconds.map((value) => [value, value + ' 秒']), [draft.seconds, model.default_seconds]);
    setSelectOptions(els.videoAspect, aspects.map((value) => [value, value]), [draft.aspectRatio, model.default_aspect_ratio]);
    setSelectOptions(els.videoResolution, resolutions.map((value) => [value, String(value).toUpperCase()]), [draft.resolution, model.default_resolution]);
  }

  function updateImageMeta() {
    const model = getSelectedModel('image');
    if (!model) {
      els.imageModelMeta.textContent = state.modelsWarning || '没有可用的图片模型。';
      els.imageCost.textContent = '';
      return;
    }
    const parts = [];
    if (model.description) parts.push(model.description);
    if (model.tag) parts.push(model.tag);
    if (model.available === false) parts.push('当前暂不可用');
    if (model.eta_seconds) parts.push('预计约 ' + fmtEta(model.eta_seconds));
    let meta = parts.join(' · ') || '—';
    if (state.modelsWarning) meta += '（' + state.modelsWarning + '）';
    els.imageModelMeta.textContent = meta;
    const count = Number(els.imageN.value) || 1;
    if (typeof model.price_cny === 'number') {
      els.imageCost.textContent = '预计约 ' + fmtPrice(model.price_cny * count) + '（' + count + ' 张，实际以接口为准）';
    } else {
      els.imageCost.textContent = '';
    }
  }

  function updateVideoMeta() {
    const model = getSelectedModel('video');
    if (!model) {
      els.videoModelMeta.textContent = state.modelsWarning || '没有可用的视频模型。';
      els.videoCost.textContent = '';
      return;
    }
    const parts = [];
    if (model.description) parts.push(model.description);
    if (model.tag) parts.push(model.tag);
    if (model.available === false) parts.push('当前暂不可用');
    if (model.eta_seconds) parts.push('预计约 ' + fmtEta(model.eta_seconds));
    let meta = parts.join(' · ') || '—';
    if (state.modelsWarning) meta += '（' + state.modelsWarning + '）';
    els.videoModelMeta.textContent = meta;
    const seconds = Number(els.videoSeconds.value) || 0;
    if (typeof model.price_cny === 'number') {
      const total = model.unit === 'second' ? model.price_cny * seconds : model.price_cny;
      const basis = model.unit === 'second' ? seconds + ' 秒' : '每条';
      els.videoCost.textContent = '预计约 ' + fmtPrice(total) + '（' + basis + '，实际以接口为准）';
    } else {
      els.videoCost.textContent = '';
    }
  }

  function applyModels(payload) {
    const all = Array.isArray(payload.models) ? payload.models : [];
    state.models.image = all.filter((model) => model.type === 'image');
    state.models.video = all.filter((model) => model.type === 'video');
    state.modelsWarning = payload.warning || null;
    els.imageModelsRetry.hidden = true;
    els.videoModelsRetry.hidden = true;
    clearFormError('image');
    clearFormError('video');
    populateImageModels();
    populateVideoModels();
  }

  function showModelsFailure(message) {
    const text = '模型列表加载失败：' + message;
    if (!state.models.image.length) {
      els.imageModel.innerHTML = '<option value="">暂无可选模型</option>';
      els.imageModelMeta.textContent = text;
    } else {
      els.imageModelMeta.textContent = state.modelsWarning || text;
    }
    if (!state.models.video.length) {
      els.videoModel.innerHTML = '<option value="">暂无可选模型</option>';
      els.videoModelMeta.textContent = text;
    } else {
      els.videoModelMeta.textContent = state.modelsWarning || text;
    }
    els.imageModelsRetry.hidden = false;
    els.videoModelsRetry.hidden = false;
  }

  async function loadModels(force) {
    els.imageModelsRetry.hidden = true;
    els.videoModelsRetry.hidden = true;
    try {
      const payload = await api('/api/models' + (force ? '?refresh=1' : ''));
      applyModels(payload);
      if (force) showToast('模型列表已刷新');
    } catch (error) {
      showModelsFailure(error.message);
    }
  }

  // ---------- reference images ----------

  function renderRefs(kind) {
    const container = kind === 'image' ? els.imageRefsPreview : els.videoRefsPreview;
    const items = state.refs[kind];
    container.innerHTML = items.map((item, index) => (
      '<div class="ref-thumb">' +
        '<img src="' + esc(item.url) + '" alt="参考图 ' + (index + 1) + '" />' +
        '<button type="button" data-ref-kind="' + kind + '" data-ref-index="' + index + '" aria-label="移除参考图 ' + (index + 1) + ' ' + esc(item.file.name) + '">' +
          '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>' +
        '</button>' +
      '</div>'
    )).join('');
  }

  function clearRefs(kind) {
    state.refs[kind].forEach((item) => { try { URL.revokeObjectURL(item.url); } catch (error) { /* ignore */ } });
    state.refs[kind] = [];
    renderRefs(kind);
  }

  function onRefsChange(kind, input) {
    const files = Array.from(input.files || []);
    input.value = '';
    if (!files.length) return;
    clearFormError(kind);
    const current = state.refs[kind];
    for (const file of files) {
      if (current.length >= 4) {
        setFormError(kind, '参考图最多 4 张，多余的文件已忽略。');
        break;
      }
      if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
        setFormError(kind, '「' + file.name + '」不是支持的图片格式（PNG、JPEG、WebP 或 GIF）。');
        continue;
      }
      if (file.size > 10 * 1024 * 1024) {
        setFormError(kind, '「' + file.name + '」超过 10 MB，请压缩后再添加。');
        continue;
      }
      current.push({ file, url: URL.createObjectURL(file) });
    }
    renderRefs(kind);
  }

  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('读取图片「' + file.name + '」失败。'));
      reader.readAsDataURL(file);
    });
  }

  // ---------- tasks rendering ----------

  function statusMeta(status) {
    if (status === 'succeeded') return { text: '已完成', cls: 'succeeded', spinner: false };
    if (status === 'failed') return { text: '失败', cls: 'failed', spinner: false };
    return { text: '生成中', cls: 'running', spinner: true };
  }

  function emptyState(kind) {
    const labels = {
      image: '还没有图片结果。在左侧填写提示词，生成第一张图片。',
      video: '还没有视频结果。在左侧填写提示词，提交第一个视频任务。',
      tasks: '还没有生成记录。提交图片或视频任务后，进度会显示在这里。'
    };
    const icons = {
      image: '<rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="8.5" cy="9.5" r="1.5" /><path d="M21 15l-5-5L5 20" />',
      video: '<rect x="3" y="5" width="18" height="14" rx="2" /><path d="M10 9l5 3-5 3z" />',
      tasks: '<path d="M4 6h16M4 12h16M4 18h10" />'
    };
    return '<div class="empty">' +
      '<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + icons[kind] + '</svg>' +
      '<p>' + labels[kind] + '</p>' +
    '</div>';
  }

  function renderMedia(task) {
    const files = Array.isArray(task.files) ? task.files : [];
    if (!files.length) return '';
    const altText = '生成结果：' + String(task.prompt || '').slice(0, 60);
    if (task.kind === 'video') {
      return '<video controls preload="metadata" playsinline src="' + esc(files[0].url) + '"></video>';
    }
    if (files.length === 1) {
      return '<a href="' + esc(files[0].url) + '" target="_blank" rel="noopener"><img src="' + esc(files[0].url) + '" alt="' + esc(altText) + '" loading="lazy" /></a>';
    }
    return '<div class="media-grid">' + files.map((file, index) => (
      '<a href="' + esc(file.url) + '" target="_blank" rel="noopener"><img src="' + esc(file.url) + '" alt="' + esc(altText + '（第 ' + (index + 1) + ' 张）') + '" loading="lazy" /></a>'
    )).join('') + '</div>';
  }

  function renderResultCard(task) {
    const files = Array.isArray(task.files) ? task.files : [];
    const price = typeof task.priceCny === 'number' ? '<span>' + fmtPrice(task.priceCny) + '</span>' : '';
    const download = files.length
      ? '<a href="' + esc(files[0].url) + '" download>下载' + (task.kind === 'video' ? '视频' : '图片') + '</a>'
      : '';
    return '<article class="result-card">' +
      '<div class="result-media">' + renderMedia(task) + '</div>' +
      '<div class="result-body">' +
        '<p class="result-prompt">' + esc(task.prompt) + '</p>' +
        '<p class="result-meta"><span>' + esc(task.modelName || task.model) + '</span><span>' + fmtTime(task.createdAt) + '</span>' + price + download + '</p>' +
      '</div>' +
    '</article>';
  }

  function renderRecent(kind) {
    const container = kind === 'image' ? els.imageRecent : els.videoRecent;
    const list = state.tasks.filter((task) => task.kind === kind);
    const running = list.find((task) => task.status === 'running');
    const done = list.filter((task) => task.status === 'succeeded' && task.files && task.files.length).slice(0, 4);
    const html = [];
    if (running) {
      html.push(
        '<div class="pending-card" role="status">' +
          '<span class="spinner" aria-hidden="true"></span>' +
          '<div><p class="pending-title">' + (kind === 'video' ? '视频生成中…' : '图片生成中…') + '</p>' +
          '<p class="hint">' + esc(running.prompt) + '</p></div>' +
        '</div>'
      );
    }
    done.forEach((task) => html.push(renderResultCard(task)));
    container.innerHTML = html.length ? html.join('') : emptyState(kind);
  }

  function renderRecentAll() {
    renderRecent('image');
    renderRecent('video');
  }

  function taskParams(task) {
    const params = task.params || {};
    const parts = [];
    if (task.kind === 'image') {
      if (params.size) parts.push(params.size);
      if (params.n) parts.push(params.n + ' 张');
      if (params.refs) parts.push('参考图 ' + params.refs + ' 张');
    } else {
      if (params.seconds) parts.push(params.seconds + ' 秒');
      if (params.aspectRatio) parts.push(params.aspectRatio);
      if (params.resolution) parts.push(String(params.resolution).toUpperCase());
      if (params.refs) parts.push('参考图 ' + params.refs + ' 张');
    }
    return parts;
  }

  function renderTaskList() {
    els.taskCount.textContent = String(state.tasks.length);
    if (!state.tasks.length) {
      els.taskList.innerHTML = emptyState('tasks');
      return;
    }
    els.taskList.innerHTML = state.tasks.map((task) => {
      const meta = statusMeta(task.status);
      const params = taskParams(task);
      const info = [];
      if (params.length) info.push(params.join(' · '));
      if (typeof task.priceCny === 'number') info.push(fmtPrice(task.priceCny));
      if (task.providerId) info.push('任务编号 ' + task.providerId);
      const media = task.status === 'succeeded' && task.files && task.files.length
        ? '<div class="task-media">' + renderMedia(task) + '</div>'
        : '';
      const error = task.status === 'failed'
        ? '<p class="task-error" role="alert">' + esc(task.error || '生成失败。') + '</p>'
        : '';
      return '<article class="task-card" data-task-id="' + esc(task.id) + '">' +
        '<div class="task-head">' +
          '<span class="badge ' + meta.cls + '">' + (meta.spinner ? '<span class="spinner" aria-hidden="true"></span>' : '') + meta.text + '</span>' +
          '<span class="task-kind">' + (task.kind === 'image' ? '图片' : '视频') + '</span>' +
          '<span class="task-model">' + esc(task.modelName || task.model) + '</span>' +
          '<time class="task-time" datetime="' + esc(task.createdAt) + '">' + fmtTime(task.createdAt) + '</time>' +
        '</div>' +
        '<p class="task-prompt">' + esc(task.prompt) + '</p>' +
        (info.length ? '<p class="task-meta">' + esc(info.join(' · ')) + '</p>' : '') +
        error + media +
        '<div class="task-actions">' +
          '<button class="btn small secondary" type="button" data-action="reuse" data-id="' + esc(task.id) + '">再次使用</button>' +
          '<button class="btn small secondary" type="button" data-action="copy" data-id="' + esc(task.id) + '">复制提示词</button>' +
          '<button class="btn small danger" type="button" data-action="delete" data-id="' + esc(task.id) + '">删除</button>' +
        '</div>' +
      '</article>';
    }).join('');
  }

  function renderTasksView() {
    renderTaskList();
    renderRecentAll();
  }

  function schedulePoll() {
    clearTimeout(state.pollTimer);
    const running = state.tasks.some((task) => task.status === 'running');
    if (running) {
      state.pollTimer = setTimeout(() => { void refreshTasks(true); }, 4000);
    }
  }

  async function refreshTasks(refresh) {
    if (state.tasksLoading) return;
    state.tasksLoading = true;
    try {
      const data = await api('/api/tasks' + (refresh ? '?refresh=1' : ''));
      state.tasks = Array.isArray(data.tasks) ? data.tasks : [];
      els.tasksError.hidden = true;
      els.tasksError.textContent = '';
    } catch (error) {
      els.tasksError.textContent = '记录加载失败：' + error.message;
      els.tasksError.hidden = false;
    } finally {
      state.tasksLoading = false;
      renderTasksView();
      schedulePoll();
    }
  }

  // ---------- task actions ----------

  function reuseTask(id) {
    const task = state.tasks.find((item) => item.id === id);
    if (!task) return;
    const params = task.params || {};
    switchTab(task.kind);
    if (task.kind === 'image') {
      if (Array.from(els.imageModel.options).some((option) => option.value === task.model && !option.disabled)) {
        els.imageModel.value = task.model;
      }
      els.imagePrompt.value = task.prompt || '';
      if (params.size) els.imageSize.value = params.size;
      els.imageN.value = String(params.n || 1);
      updateImageMeta();
      els.imagePrompt.focus();
    } else {
      if (Array.from(els.videoModel.options).some((option) => option.value === task.model && !option.disabled)) {
        els.videoModel.value = task.model;
        rebuildVideoParams();
      }
      els.videoPrompt.value = task.prompt || '';
      if (params.seconds && Array.from(els.videoSeconds.options).some((option) => option.value === String(params.seconds))) els.videoSeconds.value = String(params.seconds);
      if (params.aspectRatio && Array.from(els.videoAspect.options).some((option) => option.value === params.aspectRatio)) els.videoAspect.value = params.aspectRatio;
      if (params.resolution && Array.from(els.videoResolution.options).some((option) => option.value === params.resolution)) els.videoResolution.value = params.resolution;
      updateVideoMeta();
      els.videoPrompt.focus();
    }
    saveDraftSoon();
    showToast('已填入表单，确认后即可再次生成');
  }

  async function copyPrompt(id) {
    const task = state.tasks.find((item) => item.id === id);
    if (!task) return;
    try {
      await navigator.clipboard.writeText(task.prompt || '');
      showToast('已复制提示词');
    } catch (error) {
      showToast('复制失败，请到记录里手动选择文本复制');
    }
  }

  function deleteTask(id) {
    askConfirm('删除这条记录和保存在本机的结果文件？此操作不可撤销。', '删除', async () => {
      try {
        await api('/api/tasks/' + encodeURIComponent(id), { method: 'DELETE' });
        showToast('已删除记录');
        await refreshTasks(false);
      } catch (error) {
        showToast('删除失败：' + error.message);
      }
    });
  }

  // ---------- dialogs ----------

  function askConfirm(message, okText, onConfirm) {
    els.confirmMessage.textContent = message;
    els.confirmOkBtn.textContent = okText || '确认';
    state.pendingConfirm = onConfirm;
    if (!els.confirmDialog.open) els.confirmDialog.showModal();
    els.confirmCancelBtn.focus();
  }

  function clearKeyErrors() {
    els.keyError.hidden = true;
    els.keyError.textContent = '';
    els.keyError2.hidden = true;
    els.keyError2.textContent = '';
  }

  function renderSettings() {
    const status = state.status;
    const hasKey = !!(status && status.hasKey);
    els.keyForm.hidden = hasKey;
    els.keyInfo.hidden = !hasKey;
    if (!hasKey) {
      els.apiKeyInput.value = '';
      return;
    }
    els.keyHintText.textContent = status.keyHint || '已保存';
    const balance = status.balance;
    els.balanceValue.textContent = balance ? fmtCny(balance.balanceCny) : '—';
    els.availableValue.textContent = balance ? fmtCny(balance.availableCny) : '—';
    if (balance && typeof balance.keyQuotaCny === 'number') {
      els.quotaRow.hidden = false;
      els.quotaValue.textContent = '已用 ' + fmtCny(balance.keySpentCny || 0) + ' / 上限 ' + fmtCny(balance.keyQuotaCny);
    } else {
      els.quotaRow.hidden = true;
    }
    if (balance && typeof balance.dgxOnlyCny === 'number' && balance.dgxOnlyCny > 0) {
      els.dgxRow.hidden = false;
      els.dgxValue.textContent = fmtCny(balance.dgxOnlyCny);
    } else {
      els.dgxRow.hidden = true;
    }
    els.keyStatusNote.textContent = status.balanceError ? '余额查询失败：' + status.balanceError : '';
  }

  function openSettings() {
    clearKeyErrors();
    renderSettings();
    if (!els.settingsDialog.open) els.settingsDialog.showModal();
    if (state.status && state.status.hasKey) els.keyCloseBtn.focus();
    else els.apiKeyInput.focus();
  }

  async function saveKey(event) {
    event.preventDefault();
    clearKeyErrors();
    const value = els.apiKeyInput.value.trim();
    if (!value) {
      els.keyError.textContent = '请填写 API Key。';
      els.keyError.hidden = false;
      els.apiKeyInput.focus();
      return;
    }
    els.keySaveBtn.disabled = true;
    els.keySaveBtn.textContent = '验证中…';
    try {
      state.status = await api('/api/key', { method: 'POST', body: JSON.stringify({ apiKey: value }) });
      els.apiKeyInput.value = '';
      renderStatus();
      renderSettings();
      showToast('API Key 已保存并通过余额校验');
      els.keyCloseBtn.focus();
    } catch (error) {
      els.keyError.textContent = error.message;
      els.keyError.hidden = false;
      els.apiKeyInput.focus();
    } finally {
      els.keySaveBtn.disabled = false;
      els.keySaveBtn.textContent = '保存并验证';
    }
  }

  function removeKey() {
    askConfirm('移除已保存的小柴 API Key？移除后需要重新填写才能生成。', '移除', async () => {
      try {
        state.status = await api('/api/key', { method: 'DELETE' });
        renderStatus();
        renderSettings();
        clearKeyErrors();
        showToast('已移除 API Key');
        els.apiKeyInput.focus();
      } catch (error) {
        els.keyError2.textContent = '移除失败：' + error.message;
        els.keyError2.hidden = false;
      }
    });
  }

  // ---------- drafts ----------

  function collectDraft() {
    const draft = {
      image: {
        model: els.imageModel.value || undefined,
        prompt: els.imagePrompt.value,
        size: els.imageSize.value,
        n: Number(els.imageN.value) || 1
      },
      video: {
        model: els.videoModel.value || undefined,
        prompt: els.videoPrompt.value,
        seconds: els.videoSeconds.value ? Number(els.videoSeconds.value) : undefined,
        aspectRatio: els.videoAspect.value || undefined,
        resolution: els.videoResolution.value || undefined
      }
    };
    return draft;
  }

  function saveDraftSoon() {
    clearTimeout(saveDraftSoon.timer);
    saveDraftSoon.timer = setTimeout(() => { void pushDraft(); }, 450);
  }

  async function pushDraft() {
    if (!state.ready) return;
    try {
      await api('/api/draft', { method: 'PUT', body: JSON.stringify(collectDraft()) });
    } catch (error) { /* draft persistence is best-effort */ }
  }

  function applyStaticDraft() {
    const draft = state.draft || {};
    const imageDraft = draft.image || {};
    const videoDraft = draft.video || {};
    if (typeof imageDraft.prompt === 'string') els.imagePrompt.value = imageDraft.prompt;
    if (typeof imageDraft.size === 'string' && imageDraft.size) els.imageSize.value = imageDraft.size;
    if (imageDraft.n) {
      const count = Number(imageDraft.n);
      if (Number.isInteger(count) && count >= 1 && count <= 4) els.imageN.value = String(count);
    }
    if (typeof videoDraft.prompt === 'string') els.videoPrompt.value = videoDraft.prompt;
  }

  // ---------- submit ----------

  function setSubmitting(kind, busy) {
    state.submitting[kind] = busy;
    if (kind === 'image') {
      els.imageSubmit.disabled = busy || !state.models.image.length;
      els.imageSubmit.textContent = busy ? '提交中…' : '生成图片';
    } else {
      els.videoSubmit.disabled = busy || !state.models.video.length;
      els.videoSubmit.textContent = busy ? '提交中…' : '生成视频';
    }
  }

  async function ensureKey() {
    if (state.status && state.status.hasKey) return true;
    showToast('请先配置 API Key');
    openSettings();
    return false;
  }

  async function submitImage(event) {
    event.preventDefault();
    if (state.submitting.image) return;
    clearFormError('image');
    if (!(await ensureKey())) return;
    const model = els.imageModel.value;
    const prompt = els.imagePrompt.value.trim();
    const size = els.imageSize.value.trim();
    let count = Number(els.imageN.value) || 1;
    if (!model) { setFormError('image', '请选择图片模型。'); return; }
    if (!prompt) { setFormError('image', '请填写提示词。'); els.imagePrompt.focus(); return; }
    if (size && !/^\d{2,5}x\d{2,5}$/.test(size)) { setFormError('image', '尺寸格式应为「宽x高」，例如 1024x1024。'); els.imageSize.focus(); return; }
    if (count < 1 || count > 4) count = 1;
    setSubmitting('image', true);
    try {
      const refs = await Promise.all(state.refs.image.map(async (item) => ({ name: item.file.name, dataUrl: await fileToDataUrl(item.file) })));
      await api('/api/images', { method: 'POST', body: JSON.stringify({ model, prompt, size: size || undefined, n: count, refs }) });
      els.imageRefs.value = '';
      clearRefs('image');
      showToast('已提交，正在生成图片…');
      await refreshTasks(true);
    } catch (error) {
      setFormError('image', error.message);
    } finally {
      setSubmitting('image', false);
    }
  }

  async function submitVideo(event) {
    event.preventDefault();
    if (state.submitting.video) return;
    clearFormError('video');
    if (!(await ensureKey())) return;
    const model = getSelectedModel('video');
    const modelId = els.videoModel.value;
    const prompt = els.videoPrompt.value.trim();
    if (!modelId || !model) { setFormError('video', '请选择视频模型。'); return; }
    if (!prompt) { setFormError('video', '请填写提示词。'); els.videoPrompt.focus(); return; }
    if (typeof model.max_images === 'number' && state.refs.video.length > model.max_images) {
      setFormError('video', '所选模型最多支持 ' + model.max_images + ' 张参考图。');
      return;
    }
    const seconds = Number(els.videoSeconds.value) || undefined;
    const aspectRatio = els.videoAspect.value || undefined;
    const resolution = els.videoResolution.value || undefined;
    setSubmitting('video', true);
    try {
      const images = await Promise.all(state.refs.video.map((item) => fileToDataUrl(item.file)));
      await api('/api/videos', { method: 'POST', body: JSON.stringify({ model: modelId, prompt, seconds, aspectRatio, resolution, images }) });
      els.videoRefs.value = '';
      clearRefs('video');
      showToast('视频任务已提交，生成通常需要 2–10 分钟');
      await refreshTasks(true);
    } catch (error) {
      setFormError('video', error.message);
    } finally {
      setSubmitting('video', false);
    }
  }

  // ---------- events ----------

  function bindEvents() {
    els.tabs.forEach((button, index) => {
      button.addEventListener('click', () => switchTab(button.id.replace('tab-', '')));
      button.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
        event.preventDefault();
        const nextIndex = (index + (event.key === 'ArrowRight' ? 1 : els.tabs.length - 1)) % els.tabs.length;
        const next = els.tabs[nextIndex];
        next.focus();
        switchTab(next.id.replace('tab-', ''));
      });
    });

    els.openSettingsBtn.addEventListener('click', openSettings);
    els.bannerKeyBtn.addEventListener('click', openSettings);
    els.settingsCloseBtn.addEventListener('click', () => els.settingsDialog.close());
    els.keyCancelBtn.addEventListener('click', () => els.settingsDialog.close());
    els.keyCloseBtn.addEventListener('click', () => els.settingsDialog.close());
    els.keyForm.addEventListener('submit', saveKey);
    els.keyRemoveBtn.addEventListener('click', removeKey);
    els.settingsDialog.addEventListener('close', () => {
      els.apiKeyInput.value = '';
      clearKeyErrors();
    });

    els.confirmCancelBtn.addEventListener('click', () => { state.pendingConfirm = null; els.confirmDialog.close(); });
    els.confirmOkBtn.addEventListener('click', () => {
      const action = state.pendingConfirm;
      state.pendingConfirm = null;
      els.confirmDialog.close();
      if (action) action();
    });
    els.confirmDialog.addEventListener('close', () => { state.pendingConfirm = null; });

    els.imageModel.addEventListener('change', () => { updateImageMeta(); saveDraftSoon(); });
    els.imageN.addEventListener('change', () => { updateImageMeta(); saveDraftSoon(); });
    els.videoModel.addEventListener('change', () => { rebuildVideoParams(); updateVideoMeta(); saveDraftSoon(); });
    els.videoSeconds.addEventListener('change', () => { updateVideoMeta(); saveDraftSoon(); });
    els.videoAspect.addEventListener('change', saveDraftSoon);
    els.videoResolution.addEventListener('change', saveDraftSoon);
    els.imagePrompt.addEventListener('input', saveDraftSoon);
    els.imageSize.addEventListener('input', saveDraftSoon);
    els.videoPrompt.addEventListener('input', saveDraftSoon);

    els.imageRefs.addEventListener('change', () => onRefsChange('image', els.imageRefs));
    els.videoRefs.addEventListener('change', () => onRefsChange('video', els.videoRefs));
    [els.imageRefsPreview, els.videoRefsPreview].forEach((container) => {
      container.addEventListener('click', (event) => {
        const button = event.target.closest('button[data-ref-kind]');
        if (!button) return;
        const kind = button.getAttribute('data-ref-kind');
        const index = Number(button.getAttribute('data-ref-index'));
        const item = state.refs[kind][index];
        if (!item) return;
        try { URL.revokeObjectURL(item.url); } catch (error) { /* ignore */ }
        state.refs[kind].splice(index, 1);
        renderRefs(kind);
      });
    });

    els.imageForm.addEventListener('submit', submitImage);
    els.videoForm.addEventListener('submit', submitVideo);
    els.imageModelsRetry.addEventListener('click', () => { void loadModels(true); });
    els.videoModelsRetry.addEventListener('click', () => { void loadModels(true); });
    els.refreshTasksBtn.addEventListener('click', () => { void refreshTasks(true); });

    els.taskList.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-action]');
      if (!button) return;
      const id = button.getAttribute('data-id');
      const action = button.getAttribute('data-action');
      if (action === 'reuse') reuseTask(id);
      else if (action === 'copy') void copyPrompt(id);
      else if (action === 'delete') deleteTask(id);
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        void pushDraft();
      } else {
        void refreshTasks(true);
      }
    });
  }

  function restoreTab() {
    let tab = 'image';
    try {
      const saved = localStorage.getItem('xiaochai-studio:tab');
      if (saved && ['image', 'video', 'tasks'].includes(saved)) tab = saved;
    } catch (error) { /* ignore */ }
    switchTab(tab);
  }

  async function init() {
    restoreTab();
    bindEvents();
    setSubmitting('image', true);
    setSubmitting('video', true);

    const results = await Promise.allSettled([
      api('/api/status'),
      api('/api/models'),
      api('/api/tasks'),
      api('/api/draft')
    ]);

    if (results[3].status === 'fulfilled' && results[3].value && results[3].value.draft) {
      state.draft = results[3].value.draft;
    }
    applyStaticDraft();

    if (results[0].status === 'fulfilled') {
      state.status = results[0].value;
    } else {
      state.status = { hasKey: false, balance: null, balanceError: null };
    }
    renderStatus();
    renderSettings();

    if (results[1].status === 'fulfilled') applyModels(results[1].value);
    else showModelsFailure(results[1].reason && results[1].reason.message ? results[1].reason.message : '模型列表加载失败');

    if (results[2].status === 'fulfilled') {
      state.tasks = Array.isArray(results[2].value.tasks) ? results[2].value.tasks : [];
    } else {
      els.tasksError.textContent = '记录加载失败：' + (results[2].reason ? results[2].reason.message : '未知错误');
      els.tasksError.hidden = false;
    }

    setSubmitting('image', false);
    setSubmitting('video', false);
    state.ready = true;
    renderTasksView();
    schedulePoll();
  }

  void init();
})();
