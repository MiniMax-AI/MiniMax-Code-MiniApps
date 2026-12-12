const RARITY_COLORS = ['common', 'uncommon', 'rare', 'epic', 'legendary'];

const state = {
  world: null,
  filter: '',
  scope: 'all',
  selectedFolder: '',
  detail: null,
  tab: 'overview',
  composerOpen: false,
  createMode: false,
  images: [],
  scopeAddons: {},
  scopeFilter: '',
  runId: '',
  source: null,
  runStatus: '',
  lastSeq: 0,
  renderedKey: '',
  pollTimer: null,
  theme: 'system'
};

function $(id) {
  return document.getElementById(id);
}

function esc(value) {
  const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(value === null || value === undefined ? '' : value).replace(/[&<>"']/g, function (char) {
    return map[char];
  });
}

function cleanAgentText(value) {
  return String(value || '')
    .replace(/<deliver-assets>[\s\S]*?<\/deliver-assets>/gi, '')
    .replace(/<media\b[^>]*\/?>/gi, '')
    .trim();
}

function initialsOf(title) {
  const words = String(title || '').replace(/[^A-Za-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  if (words.length === 1) {
    const word = words[0];
    return word.slice(0, 2).toUpperCase();
  }
  return (words[0].charAt(0) + words[1].charAt(0)).toUpperCase();
}

function rarityOf(folder) {
  let hash = 0;
  const text = String(folder || '');
  for (let index = 0; index < text.length; index += 1) {
    hash = (hash * 31 + text.charCodeAt(index)) >>> 0;
  }
  return RARITY_COLORS[hash % RARITY_COLORS.length];
}

function iconMarkup(folder, title, hasIcon, sizeClass) {
  const initial = esc(initialsOf(title));
  const rarity = rarityOf(folder);
  const image = hasIcon
    ? '<img src="/api/icon/' + encodeURIComponent(folder) + '" alt="" data-icon="1" />'
    : '';
  return (
    '<span class="slot ' + (sizeClass || '') + ' rarity-' + rarity + '">' +
    '<span class="initial">' + initial + '</span>' + image +
    '</span>'
  );
}

function attachIconFallbacks(container) {
  container.querySelectorAll('img[data-icon]').forEach(function (image) {
    const drop = function () {
      if (image.parentNode) image.parentNode.removeChild(image);
    };
    image.addEventListener('error', drop);
    if (image.complete && image.naturalWidth === 0) drop();
  });
}

async function api(path, options) {
  const init = options || {};
  const config = { method: init.method || 'GET', headers: { 'content-type': 'application/json' } };
  if (init.body) config.body = init.body;
  const response = await fetch(path, config);
  const text = await response.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch (error) {
    data = {};
  }
  if (!response.ok) {
    const failure = new Error(data.error || 'request_failed');
    failure.status = response.status;
    failure.data = data;
    throw failure;
  }
  return data;
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return value + ' B';
  if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KB';
  return (value / (1024 * 1024)).toFixed(1) + ' MB';
}

function formatTime(ms) {
  if (!ms) return '';
  return new Date(Number(ms)).toLocaleString();
}

function applyTheme() {
  document.documentElement.setAttribute('data-theme', state.theme);
  try {
    localStorage.setItem('wow-addon-studio-theme', state.theme);
  } catch (error) {
    // storage is optional
  }
}

function initTheme() {
  let saved = 'system';
  try {
    saved = localStorage.getItem('wow-addon-studio-theme') || 'system';
  } catch (error) {
    saved = 'system';
  }
  state.theme = saved;
  applyTheme();
}

function filteredAddons() {
  if (!state.world) return [];
  const needle = state.filter.trim().toLowerCase();
  return state.world.addons.filter(function (addon) {
    if (state.scope === 'requests' && !addon.requestCount) return false;
    if (!needle) return true;
    return (
      addon.title.toLowerCase().indexOf(needle) !== -1 ||
      addon.folder.toLowerCase().indexOf(needle) !== -1 ||
      String(addon.version || '').toLowerCase().indexOf(needle) !== -1
    );
  });
}

function renderWorld() {
  const world = state.world;
  if (!world) return;
  const flavor = world.flavorLabel || 'No client';
  $('brandSub').textContent = world.root
    ? world.root + '  ·  ' + flavor + '  ·  interface ' + (world.clientInterface || 'unknown')
    : 'No World of Warcraft installation was found on this machine';
  const select = $('flavorSelect');
  select.innerHTML = '';
  if (!world.flavors.length) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = 'No client found';
    select.appendChild(option);
  }
  world.flavors.forEach(function (flavorItem) {
    const option = document.createElement('option');
    option.value = flavorItem.id;
    option.textContent = flavorItem.label;
    if (flavorItem.id === world.flavor) option.selected = true;
    select.appendChild(option);
  });
  $('gridSub').textContent = world.error
    ? 'Last scan failed: ' + world.error
    : world.addons.length
      ? world.addons.length + ' addons installed in ' + flavor + '. Select one to work on it.'
      : 'No addons found in ' + (world.addonsDir || 'the addons folder') + '.';
  renderAddonList();
}

function renderAddonList() {
  const list = $('addonList');
  const world = state.world;
  list.innerHTML = '';
  if (!world) return;
  const matches = filteredAddons();
  if (!matches.length) {
    const empty = document.createElement('li');
    empty.className = 'hint';
    empty.style.padding = '12px';
    empty.textContent = world.addons.length ? 'No addon matches this filter.' : 'No addons found.';
    list.appendChild(empty);
  }
  matches.forEach(function (addon) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'addon-row';
    button.dataset.folder = addon.folder;
    if (addon.folder === state.selectedFolder) button.setAttribute('aria-current', 'true');
    const sub = addon.version ? addon.version + (addon.requestCount ? ' · ' + addon.requestCount + ' req' : '') : addon.folder;
    button.innerHTML =
      iconMarkup(addon.folder, addon.title, addon.icon, 'slot-sm') +
      '<span><span class="name">' + esc(addon.title || addon.folder) + '</span><span class="sub">' + esc(sub) + '</span></span>';
    item.appendChild(button);
    list.appendChild(item);
  });
  attachIconFallbacks(list);
  const foot = [];
  foot.push(matches.length === world.addons.length ? world.addons.length + ' addons' : matches.length + ' of ' + world.addons.length + ' addons');
  if (world.hidden) foot.push(world.hidden + ' internal folders hidden');
  $('sidebarFoot').textContent = foot.join(' · ');
}

function showEmptyState() {
  state.selectedFolder = '';
  state.detail = null;
  $('detail').hidden = true;
  $('emptyState').hidden = false;
  $('composer').hidden = true;
  state.composerOpen = false;
  $('main').scrollTop = 0;
  renderAddonList();
}

async function selectAddon(folder) {
  state.selectedFolder = folder;
  renderAddonList();
  $('emptyState').hidden = true;
  $('detail').hidden = false;
  $('composer').hidden = true;
  state.composerOpen = false;
  $('dTitle').textContent = folder;
  $('dMeta').textContent = 'Loading…';
  $('dPath').textContent = '';
  $('heroIcon').innerHTML = '';
  $('main').scrollTop = 0;
  try {
    const detail = await api('/api/addons/' + encodeURIComponent(folder));
    state.detail = detail;
    renderDetail();
    $('main').scrollTop = 0;
  } catch (error) {
    $('dMeta').textContent = 'Could not read this addon: ' + error.message;
  }
}

function renderDetail() {
  const detail = state.detail;
  if (!detail) return;
  const addon = detail.addon;
  const world = state.world || {};
  const listEntry = (world.addons || []).find(function (item) { return item.folder === addon.folder; });
  $('dTitle').textContent = addon.title || addon.folder;
  const parts = [];
  if (addon.version) parts.push('v' + addon.version);
  if (world.clientInterface) parts.push('interface ' + world.clientInterface);
  parts.push(detail.files.length + ' files');
  if (addon.author) parts.push('by ' + addon.author);
  $('dMeta').textContent = parts.join(' · ');
  $('dPath').textContent = addon.path;
  $('dNotes').textContent = addon.notes || '';
  $('dNotes').hidden = !addon.notes;
  $('heroIcon').innerHTML = iconMarkup(addon.folder, addon.title, listEntry ? listEntry.icon : false, 'slot-hero');
  attachIconFallbacks($('heroIcon'));
  renderOverview();
  renderRequests();
  renderFiles();
  switchTab(state.tab);
}

function renderOverview() {
  const detail = state.detail;
  if (!detail) return;
  const addon = detail.addon;
  const rows = [];
  rows.push('<dt>Folder</dt><dd>' + esc(addon.folder) + '</dd>');
  rows.push('<dt>Title</dt><dd>' + esc(addon.title || '—') + '</dd>');
  rows.push('<dt>Version</dt><dd>' + esc(addon.version || '—') + '</dd>');
  rows.push('<dt>Author</dt><dd>' + esc(addon.author || '—') + '</dd>');
  rows.push('<dt>Interface</dt><dd>' + esc(addon.interface || '—') + '</dd>');
  rows.push('<dt>Saved variables</dt><dd>' + esc(addon.savedVariables || 'none') + '</dd>');
  rows.push('<dt>Path</dt><dd class="mono">' + esc(addon.path) + '</dd>');
  const toc = detail.toc ? detail.toc.split(/\r\n|\r|\n/).slice(0, 80).join('\n') : 'No .toc file found.';
  $('panel-overview').innerHTML =
    '<div class="card"><h3>Addon details</h3><dl class="kv">' + rows.join('') + '</dl></div>' +
    '<div class="card"><h3>' + esc(addon.tocFile || 'addon.toc') + '</h3><pre class="code">' + esc(toc) + '</pre></div>';
}

function renderRequests() {
  const detail = state.detail;
  if (!detail) return;
  const requests = detail.requests || [];
  if (!requests.length) {
    $('panel-requests').innerHTML =
      '<div class="card"><h3>No requests yet</h3><p class="muted">Describe what you want changed and the Agent will edit the addon files. Every run is backed up first, so you can always revert.</p></div>';
    return;
  }
  const html = requests.map(function (request) {
    const changed = (request.changes || []).length;
    const files = (request.changes || [])
      .map(function (change) {
        return '<li><span class="badge badge-' + esc(change.status) + '">' + esc(change.status) + '</span> <code>' + esc(change.path) + '</code></li>';
      })
      .join('');
    const canRestore = request.mode === 'create' ? !request.restoredAt : Boolean(request.backupFiles) && !request.restoredAt;
    return (
      '<article class="request-card">' +
      '<div class="request-row"><strong>' + esc(request.title) + '</strong><span class="badge badge-' + esc(request.status) + '">' + esc(request.status) + '</span></div>' +
      '<p class="hint">' + esc(formatTime(request.createdAt)) + ' · ' + (changed ? changed + ' file(s) changed' : 'no file changes') + (request.scope && request.scope.length ? ' · scope: ' + esc(request.scope.join(', ')) : '') + '</p>' +
      (request.note ? '<p class="muted">' + esc(request.note) + '</p>' : '') +
      (request.resultText ? '<pre class="code">' + esc(cleanAgentText(request.resultText).slice(0, 4000)) + '</pre>' : '') +
      (files ? '<ul class="file-list">' + files + '</ul>' : '') +
      (request.restoredAt ? '<p class="hint">Restored to the backup on ' + esc(formatTime(request.restoredAt)) + '.</p>' : '') +
      (canRestore
        ? '<div class="reply-actions"><button type="button" class="btn btn-danger" data-restore="' + esc(request.id) + '">' +
          (request.mode === 'create' ? 'Delete created addon' : 'Restore backup') + '</button></div>'
        : '') +
      '</article>'
    );
  }).join('');
  $('panel-requests').innerHTML = html;
  $('panel-requests').querySelectorAll('[data-restore]').forEach(function (button) {
    button.addEventListener('click', async function () {
      button.disabled = true;
      await restoreRequest(button.getAttribute('data-restore'), button);
      button.disabled = false;
    });
  });
}

function renderFiles() {
  const detail = state.detail;
  if (!detail) return;
  const files = detail.files || [];
  const html = files
    .map(function (file) {
      return '<li><span class="mono">' + esc(file.path) + '</span><span>' + esc(formatBytes(file.size)) + '</span></li>';
    })
    .join('');
  $('panel-files').innerHTML =
    '<div class="card"><h3>' + files.length + ' files</h3><ul class="file-list">' + html + '</ul></div>';
}

function switchTab(tab) {
  state.tab = tab;
  ['overview', 'requests', 'files'].forEach(function (name) {
    const button = $('tab-' + name);
    const panel = $('panel-' + name);
    const active = name === tab;
    button.setAttribute('aria-selected', active ? 'true' : 'false');
    panel.hidden = !active;
  });
}

function openComposer(mode) {
  state.composerOpen = true;
  state.createMode = mode === 'create';
  state.images = [];
  state.scopeAddons = {};
  $('composer').hidden = false;
  $('createField').hidden = !state.createMode;
  $('reqTitle').value = '';
  $('reqNote').value = '';
  $('newFolder').value = '';
  $('formError').hidden = true;
  renderThumbs();
  renderScopeList();
  if (state.createMode) {
    $('dTitle').textContent = 'Create a new addon';
    $('dMeta').textContent = 'The Agent creates the folder, the .toc file and the Lua files for you.';
    $('dPath').textContent = (state.world && state.world.addonsDir) || '';
    $('dNotes').hidden = true;
    $('heroIcon').innerHTML = '<span class="slot slot-hero rarity-legendary"><span class="initial">NEW</span></span>';
    $('composerTitle').textContent = 'New addon';
  } else {
    $('composerTitle').textContent = 'New request';
  }
  $('reqNote').focus();
}

function closeComposer() {
  state.composerOpen = false;
  $('composer').hidden = true;
  state.images = [];
  renderThumbs();
}

function showFormError(message) {
  const box = $('formError');
  box.textContent = message;
  box.hidden = false;
}

function readFileAsDataUrl(file) {
  return new Promise(function (resolve, reject) {
    const reader = new FileReader();
    reader.onload = function () {
      resolve(String(reader.result));
    };
    reader.onerror = function () {
      reject(new Error('read_failed'));
    };
    reader.readAsDataURL(file);
  });
}

async function addImageFiles(files) {
  let added = 0;
  for (const file of files) {
    if (!file.type || file.type.indexOf('image/') !== 0) continue;
    if (state.images.length >= 8) {
      showFormError('Only 8 screenshots can be attached to one request.');
      break;
    }
    if (file.size > 8 * 1024 * 1024) {
      showFormError('One image is larger than 8 MB.');
      continue;
    }
    try {
      const dataUrl = await readFileAsDataUrl(file);
      state.images.push({ name: file.name || 'screenshot', dataUrl: dataUrl });
      added += 1;
    } catch (error) {
      showFormError('Could not read one of the images.');
    }
  }
  if (added) $('formError').hidden = true;
  renderThumbs();
}

function renderThumbs() {
  const list = $('thumbs');
  list.innerHTML = '';
  state.images.forEach(function (image, index) {
    const item = document.createElement('li');
    const img = document.createElement('img');
    img.src = image.dataUrl;
    img.alt = image.name;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '×';
    remove.setAttribute('aria-label', 'Remove ' + image.name);
    remove.addEventListener('click', function () {
      state.images.splice(index, 1);
      renderThumbs();
    });
    item.appendChild(img);
    item.appendChild(remove);
    list.appendChild(item);
  });
}

function renderScopeList() {
  const container = $('scopeList');
  container.innerHTML = '';
  if (!state.world) return;
  const needle = state.scopeFilter.trim().toLowerCase();
  state.world.addons.forEach(function (addon) {
    if (addon.folder === state.selectedFolder) return;
    if (needle && addon.title.toLowerCase().indexOf(needle) === -1 && addon.folder.toLowerCase().indexOf(needle) === -1) return;
    const label = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.value = addon.folder;
    box.checked = Boolean(state.scopeAddons[addon.folder]);
    box.addEventListener('change', function () {
      if (box.checked) state.scopeAddons[addon.folder] = true;
      else delete state.scopeAddons[addon.folder];
    });
    const text = document.createElement('span');
    text.textContent = addon.title || addon.folder;
    label.appendChild(box);
    label.appendChild(text);
    container.appendChild(label);
  });
  if (!container.children.length) {
    const empty = document.createElement('p');
    empty.className = 'hint';
    empty.textContent = 'No other addon matches.';
    container.appendChild(empty);
  }
}

async function submitRequest(event) {
  event.preventDefault();
  const note = $('reqNote').value.trim();
  const title = $('reqTitle').value.trim();
  let folder = state.selectedFolder;
  if (state.createMode) {
    folder = $('newFolder').value.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9 _.()&+'\-]{0,79}$/.test(folder)) {
      showFormError('Use a valid folder name, for example MyAddon.');
      return;
    }
  }
  if (!note && !state.images.length) {
    showFormError('Describe the change or attach a screenshot so the Agent knows what to do.');
    return;
  }
  const button = $('sendReq');
  button.disabled = true;
  try {
    const body = {
      folder: folder,
      mode: state.createMode ? 'create' : 'modify',
      title: title,
      note: note,
      images: state.images,
      scope: Object.keys(state.scopeAddons)
    };
    const result = await api('/api/requests', { method: 'POST', body: JSON.stringify(body) });
    closeComposer();
    openRun(result.id);
  } catch (error) {
    showFormError('Could not start the request: ' + (error.message || 'unknown error'));
  } finally {
    button.disabled = false;
  }
}

function openRun(id) {
  state.runId = id;
  state.lastSeq = 0;
  state.renderedKey = '';
  startPolling();
  $('runPanel').hidden = false;
  $('runTitle').textContent = 'Agent run';
  $('runStatus').textContent = 'Queued';
  $('runStatus').className = 'badge badge-queued';
  $('runLog').innerHTML = '';
  $('replyBox').hidden = true;
  $('replyBox').innerHTML = '';
  $('resultBox').hidden = true;
  $('resultBox').innerHTML = '';
  $('runScope').textContent = '';
  if (state.source) {
    state.source.close();
    state.source = null;
  }
  const source = new EventSource('/api/requests/' + encodeURIComponent(id) + '/events');
  state.source = source;
  source.onmessage = function (event) {
    let payload = null;
    try {
      payload = JSON.parse(event.data);
    } catch (error) {
      return;
    }
    handleStream(payload);
  };
  source.onerror = function () {
    if (state.runStatus !== 'Finished') setRunStatus('Reconnecting', 'badge-running');
  };
}

function setRunStatus(label, className) {
  state.runStatus = label;
  const badge = $('runStatus');
  badge.textContent = label;
  badge.className = 'badge ' + (className || 'badge-running');
}

function appendLog(kind, text) {
  const list = $('runLog');
  const item = document.createElement('li');
  const label = document.createElement('span');
  label.className = 'log-kind';
  label.textContent = kind;
  const body = document.createElement('span');
  body.textContent = text;
  item.appendChild(label);
  item.appendChild(body);
  list.appendChild(item);
  list.scrollTop = list.scrollHeight;
}

function applyEvents(events) {
  for (const event of events || []) {
    const seq = event.seq || 0;
    if (seq && seq <= state.lastSeq) continue;
    if (seq) state.lastSeq = seq;
    handleAgentEvent(event);
  }
}

function startPolling() {
  if (state.pollTimer) return;
  state.pollTimer = setInterval(pollRun, 4000);
}

function stopPolling() {
  if (!state.pollTimer) return;
  clearInterval(state.pollTimer);
  state.pollTimer = null;
}

async function pollRun() {
  if (!state.runId) return;
  try {
    const body = await api('/api/requests/' + encodeURIComponent(state.runId));
    applyEvents(body.events);
    if (!body.record) return;
    applyRecord(body.record);
    if (body.record.status !== 'running' && body.record.status !== 'queued') {
      showResult(body.record);
      refreshDetail();
      stopPolling();
    }
  } catch (error) {
    // the stream may recover on its own; keep polling quietly
  }
}

function handleStream(payload) {
  if (payload.type === 'snapshot') {
    if (payload.record) applyRecord(payload.record);
    applyEvents(payload.events);
    return;
  }
  if (payload.type === 'agent') {
    applyEvents([payload.event]);
    if (state.runStatus === 'Reconnecting') setRunStatus('Working', 'badge-running');
    return;
  }
  if (payload.type === 'status') {
    setRunStatus(payload.message || payload.status, 'badge-running');
    appendLog('status', payload.message || payload.status);
    return;
  }
  if (payload.type === 'permission') {
    renderPermission(payload.permission);
    return;
  }
  if (payload.type === 'question') {
    renderQuestion(payload.question);
    return;
  }
  if (payload.type === 'permission_resolved') {
    $('replyBox').hidden = true;
    $('replyBox').innerHTML = '';
    appendLog('permission', payload.decision === 'deny' ? 'You denied that request.' : 'You allowed that request.');
    return;
  }
  if (payload.type === 'done') {
    applyRecord(payload.record);
    if (payload.error) {
      appendLog('error', payload.error);
      setRunStatus('Failed', 'badge-error');
    }
    showResult(payload.record);
    refreshDetail();
    stopPolling();
  }
}

function handleAgentEvent(event) {
  if (!event || !event.type) return;
  if (event.type === 'turn.started') {
    setRunStatus('Working', 'badge-running');
  } else if (event.type === 'tool.started') {
    appendLog('tool', '→ ' + event.name);
  } else if (event.type === 'tool.finished') {
    appendLog('tool', (event.ok ? '✓ ' : '✗ ') + event.name);
  } else if (event.type === 'message.committed') {
    appendLog('reply', (event.text || '').slice(0, 400));
  } else if (event.type === 'turn.finished') {
    if (event.status === 'finished') setRunStatus('Finished', 'badge-finished');
    else if (event.status === 'error') setRunStatus('Failed', 'badge-error');
    else setRunStatus('Stopped', 'badge-aborted');
  }
}

function applyRecord(record) {
  if (!record) return;
  $('runTitle').textContent = record.title || 'Agent run';
  const scope = record.scope && record.scope.length ? record.scope.join(', ') : 'no other addon';
  $('runScope').textContent = 'Allowed to edit: ' + record.folder + ' · also allowed: ' + scope;
  if (record.status && record.status !== 'running' && record.status !== 'queued') {
    setRunStatus(record.status.charAt(0).toUpperCase() + record.status.slice(1), 'badge-' + record.status);
  }
}

function renderPermission(permission) {
  const box = $('replyBox');
  box.hidden = false;
  box.innerHTML = '';
  const title = document.createElement('h4');
  title.textContent = 'The Agent needs permission: ' + (permission.toolName || 'tool');
  const reason = document.createElement('p');
  reason.className = 'muted';
  reason.textContent = permission.reason || '';
  const actions = document.createElement('div');
  actions.className = 'reply-actions';
  const allow = document.createElement('button');
  allow.type = 'button';
  allow.className = 'btn btn-primary';
  allow.textContent = 'Allow once';
  allow.addEventListener('click', function () {
    sendPermission(permission.requestId, 'allowOnce');
  });
  const deny = document.createElement('button');
  deny.type = 'button';
  deny.className = 'btn';
  deny.textContent = 'Deny';
  deny.addEventListener('click', function () {
    sendPermission(permission.requestId, 'deny');
  });
  actions.appendChild(deny);
  actions.appendChild(allow);
  box.appendChild(title);
  box.appendChild(reason);
  box.appendChild(actions);
  box.scrollIntoView({ block: 'nearest' });
}

async function sendPermission(requestId, decision) {
  try {
    await api('/api/requests/' + encodeURIComponent(state.runId) + '/permission', {
      method: 'POST',
      body: JSON.stringify({ requestId: requestId, decision: decision })
    });
  } catch (error) {
    appendLog('error', 'Could not answer the permission request: ' + error.message);
  }
}

function renderQuestion(question) {
  const box = $('replyBox');
  box.hidden = false;
  box.innerHTML = '';
  const request = question.request || {};
  const title = document.createElement('h4');
  title.textContent = request.title || 'The Agent has a question';
  box.appendChild(title);
  const form = document.createElement('div');
  form.className = 'step-host';
  const steps = request.steps || [];
  steps.forEach(function (step) {
    const wrapper = document.createElement('div');
    wrapper.className = 'step';
    const questionText = document.createElement('p');
    questionText.textContent = step.question || '';
    wrapper.appendChild(questionText);
    if (step.description) {
      const description = document.createElement('p');
      description.className = 'hint';
      description.textContent = step.description;
      wrapper.appendChild(description);
    }
    (step.options || []).forEach(function (option) {
      const label = document.createElement('label');
      label.className = 'checkline';
      const box2 = document.createElement('input');
      box2.type = step.selectionMode === 'multiple' ? 'checkbox' : 'radio';
      box2.name = 'step-' + step.id;
      box2.value = option.id;
      const text = document.createElement('span');
      text.textContent = option.label + (option.description ? ' — ' + option.description : '');
      label.appendChild(box2);
      label.appendChild(text);
      wrapper.appendChild(label);
    });
    form.appendChild(wrapper);
    wrapper.dataset.stepId = step.id;
  });
  const actions = document.createElement('div');
  actions.className = 'reply-actions';
  const submit = document.createElement('button');
  submit.type = 'button';
  submit.className = 'btn btn-primary';
  submit.textContent = 'Send answer';
  submit.addEventListener('click', function () {
    const answers = [];
    form.querySelectorAll('.step').forEach(function (stepNode) {
      const selected = [];
      stepNode.querySelectorAll('input').forEach(function (input) {
        if (input.checked) selected.push(input.value);
      });
      answers.push({
        stepId: stepNode.dataset.stepId,
        selectedOptionIds: selected,
        selectedOther: false,
        otherText: ''
      });
    });
    sendAnswer(question.requestId, answers);
  });
  actions.appendChild(submit);
  box.appendChild(form);
  box.appendChild(actions);
  box.scrollIntoView({ block: 'nearest' });
}

async function sendAnswer(requestId, answers) {
  try {
    await api('/api/requests/' + encodeURIComponent(state.runId) + '/answer', {
      method: 'POST',
      body: JSON.stringify({ requestId: requestId, answers: answers })
    });
    $('replyBox').hidden = true;
    $('replyBox').innerHTML = '';
    appendLog('answer', 'Answer sent to the Agent.');
  } catch (error) {
    appendLog('error', 'Could not send the answer: ' + error.message);
  }
}

function renderChanges(changes) {
  if (!changes || !changes.length) {
    return '<p class="muted">No file changes were detected.</p>';
  }
  return changes
    .map(function (change) {
      const hunks = (change.hunks || [])
        .map(function (hunk) {
          if (hunk.type === 'gap') return '<div class="diff-gap">…</div>';
          const sign = hunk.type === 'add' ? '+' : hunk.type === 'del' ? '-' : ' ';
          return '<div class="diff-line diff-' + esc(hunk.type) + '">' + esc(sign + ' ' + hunk.text) + '</div>';
        })
        .join('');
      return (
        '<details class="diff-file"><summary><span class="badge badge-' + esc(change.status) + '">' + esc(change.status) +
        '</span> <code>' + esc(change.path) + '</code> <span class="delta">+' + change.added + ' −' + change.removed + '</span></summary>' +
        (hunks || '<p class="hint">Binary or unchanged content.</p>') +
        '</details>'
      );
    })
    .join('');
}

function showResult(record) {
  const key = record.id + ':' + (record.finishedAt || 0) + ':' + (record.changedCount || 0);
  if (state.renderedKey === key) return;
  state.renderedKey = key;
  const box = $('resultBox');
  box.hidden = false;
  const changed = (record.changes || []).length;
  const parts = [];
  parts.push('<h3>Result</h3>');
  if (record.resultText) parts.push('<div class="result-text">' + esc(cleanAgentText(record.resultText)) + '</div>');
  if (record.error) parts.push('<p class="form-error">' + esc(record.error) + '</p>');
  parts.push('<h3>Files changed (' + changed + ')</h3>');
  parts.push(renderChanges(record.changes));
  if (record.mode === 'create') {
    parts.push('<p class="hint">This request created the addon folder. Reverting removes the files it created and deletes the folder again.</p>');
    parts.push('<div class="reply-actions"><button type="button" class="btn btn-danger" id="restoreBtn">Delete created addon</button></div>');
  } else if (record.backupFiles) {
    parts.push('<p class="hint">A backup of ' + record.backupFiles + ' file(s) was saved before this run, so you can revert it.</p>');
    parts.push('<div class="reply-actions"><button type="button" class="btn btn-danger" id="restoreBtn">Restore backup</button></div>');
  }
  box.innerHTML = parts.join('');
  const restore = $('restoreBtn');
  if (restore) {
    restore.addEventListener('click', restoreBackup);
  }
}

async function restoreRequest(requestId, label) {
  try {
    const result = await api('/api/requests/' + encodeURIComponent(requestId) + '/restore', { method: 'POST' });
    const message = 'Restored ' + result.restored + ' file(s) and removed ' + result.removed + ' new file(s).';
    if (label) label.textContent = 'Restored';
    if (!$('runPanel').hidden) appendLog('restore', message);
    await refreshDetail();
    return result;
  } catch (error) {
    if (!$('runPanel').hidden) appendLog('error', 'Restore failed: ' + error.message);
    return null;
  }
}

async function restoreBackup() {
  const button = $('restoreBtn');
  if (button) button.disabled = true;
  await restoreRequest(state.runId, button);
  if (button) button.disabled = false;
}

async function refreshDetail() {
  if (!state.selectedFolder) return;
  try {
    const detail = await api('/api/addons/' + encodeURIComponent(state.selectedFolder));
    state.detail = detail;
    renderDetail();
  } catch (error) {
    // keep the current view
  }
  if (state.world) {
    try {
      state.world = await api('/api/state');
      renderAddonList();
    } catch (error) {
      // ignore
    }
  }
}

function wire() {
  $('searchInput').addEventListener('input', function (event) {
    state.filter = event.target.value;
    renderAddonList();
  });

  document.querySelectorAll('.chip').forEach(function (chip) {
    chip.addEventListener('click', function () {
      state.scope = chip.dataset.scope;
      document.querySelectorAll('.chip').forEach(function (other) {
        const active = other === chip;
        other.classList.toggle('is-active', active);
        other.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      renderAddonList();
    });
  });

  $('addonList').addEventListener('click', function (event) {
    const button = event.target.closest('.addon-row');
    if (!button) return;
    selectAddon(button.dataset.folder);
  });

  $('flavorSelect').addEventListener('change', async function (event) {
    try {
      state.world = await api('/api/settings', {
        method: 'POST',
        body: JSON.stringify({ flavor: event.target.value })
      });
      showEmptyState();
      renderWorld();
    } catch (error) {
      appendLog('error', 'Could not switch client: ' + error.message);
    }
  });

  $('rescanBtn').addEventListener('click', async function () {
    const button = $('rescanBtn');
    button.disabled = true;
    try {
      state.world = await api('/api/rescan', { method: 'POST' });
      renderWorld();
      if (state.selectedFolder) await refreshDetail();
    } catch (error) {
      appendLog('error', 'Rescan failed: ' + error.message);
    } finally {
      button.disabled = false;
    }
  });

  $('themeBtn').addEventListener('click', function () {
    state.theme = state.theme === 'system' ? 'light' : state.theme === 'light' ? 'dark' : 'system';
    applyTheme();
  });

  $('askBtn').addEventListener('click', function () {
    if (!state.selectedFolder) return;
    openComposer('modify');
  });

  $('newAddonBtn').addEventListener('click', function () {
    state.selectedFolder = '';
    state.detail = null;
    renderAddonList();
    $('emptyState').hidden = true;
    $('detail').hidden = false;
    openComposer('create');
  });

  $('cancelReq').addEventListener('click', closeComposer);

  $('requestForm').addEventListener('submit', submitRequest);

  document.querySelectorAll('.tab').forEach(function (tab) {
    tab.addEventListener('click', function () {
      switchTab(tab.dataset.tab);
    });
  });

  $('scopeToggle').addEventListener('change', function (event) {
    $('scopePicker').hidden = !event.target.checked;
    if (event.target.checked) renderScopeList();
  });

  $('scopeSearch').addEventListener('input', function (event) {
    state.scopeFilter = event.target.value;
    renderScopeList();
  });

  $('browseBtn').addEventListener('click', function (event) {
    event.preventDefault();
    event.stopPropagation();
    $('fileInput').click();
  });

  $('fileInput').addEventListener('change', function (event) {
    const files = Array.prototype.slice.call(event.target.files || []);
    void addImageFiles(files);
    event.target.value = '';
  });

  const dropzone = $('dropzone');
  dropzone.addEventListener('click', function () {
    $('fileInput').click();
  });
  dropzone.addEventListener('keydown', function (event) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      $('fileInput').click();
    }
  });
  dropzone.addEventListener('dragover', function (event) {
    event.preventDefault();
    dropzone.classList.add('is-over');
  });
  dropzone.addEventListener('dragleave', function () {
    dropzone.classList.remove('is-over');
  });
  dropzone.addEventListener('drop', function (event) {
    event.preventDefault();
    dropzone.classList.remove('is-over');
    const files = Array.prototype.slice.call(event.dataTransfer.files || []);
    void addImageFiles(files);
  });

  document.addEventListener('paste', function (event) {
    if (!state.composerOpen) return;
    const items = event.clipboardData ? event.clipboardData.items : null;
    if (!items) return;
    const files = [];
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      if (item.type && item.type.indexOf('image/') === 0) {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
    if (files.length) {
      event.preventDefault();
      void addImageFiles(files);
    }
  });

  $('cancelRun').addEventListener('click', async function () {
    try {
      await api('/api/requests/' + encodeURIComponent(state.runId) + '/cancel', { method: 'POST' });
      appendLog('status', 'Cancellation requested.');
    } catch (error) {
      appendLog('error', 'Could not cancel: ' + error.message);
    }
  });
}

async function boot() {
  initTheme();
  wire();
  try {
    state.world = await api('/api/state');
  } catch (error) {
    $('brandSub').textContent = 'Could not reach the addon service.';
    $('gridSub').textContent = String(error.message || error);
    return;
  }
  renderWorld();
}

void boot();
