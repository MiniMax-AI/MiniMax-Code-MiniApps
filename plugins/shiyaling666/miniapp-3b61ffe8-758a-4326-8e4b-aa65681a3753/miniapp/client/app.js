var mapZoom = 1;
var mapRefit = null;
var mapResizeHandler = null;

var state = {
  analysis: null, chapter: 0, selected: '', collapsed: {}, level: 'all',
  layers: {}, search: '', chainId: '', focusFiles: [], busy: false,
  presetPath: '', lastBackupId: '', lastExport: '',
  settings: { teachWriteEnabled: false, exportToDownloads: false },
  teachOptions: { includeHeader: true, includeTypes: true, includeMethods: true, includeFields: true, verbose: false }
};

var CHAPTERS = [
  { key: 'map', title: '一、整体思维脑图' },
  { key: 'layers', title: '二、层级是怎么咬合的' },
  { key: 'data', title: '三、关键数据结构与字段' },
  { key: 'chain', title: '四、一条数据走完全程的调用链' },
  { key: 'members', title: '五、成员速查表' },
  { key: 'route', title: '六、新手怎么读这个工程' },
  { key: 'concepts', title: '七、拿下的 8 个知识点' },
  { key: 'pitfalls', title: '八、四个最容易踩的坑' },
  { key: 'evidence', title: '九、代码现场：真实源码证据' },
  { key: 'quiz', title: '十、能回答这 8 个问题吗' }
];

function $(id) { return document.getElementById(id); }
function esc(value) {
  return String(value === null || value === undefined ? '' : value).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
function el(tag, attrs, html) {
  var node = document.createElement(tag);
  if (attrs) for (var key in attrs) {
    if (key === 'class') node.className = attrs[key];
    else if (key === 'text') node.textContent = attrs[key];
    else if (attrs[key] !== null && attrs[key] !== undefined) node.setAttribute(key, attrs[key]);
  }
  if (html !== undefined && html !== null) node.innerHTML = html;
  return node;
}
function setStatus(text, busy) {
  var node = $('status');
  node.textContent = text;
  node.className = busy ? 'status busy' : 'status';
}
function toast(message, isError) {
  var old = document.querySelector('.toast');
  if (old) old.remove();
  var node = el('div', { class: 'toast' + (isError ? ' error' : ''), role: 'status' }, esc(message));
  document.body.appendChild(node);
  setTimeout(function () { if (node.parentNode) node.remove(); }, 5200);
}
function api(path, body) {
  var options = { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' } };
  if (body) options.body = JSON.stringify(body);
  return fetch(path, options).then(function (response) {
    return response.text().then(function (text) {
      var data = null;
      try { data = JSON.parse(text); } catch (error) { data = null; }
      if (!response.ok) {
        var message = (data && data.error) ? data.error : ('请求失败（' + response.status + '）');
        var failure = new Error(message);
        failure.code = (data && data.code) ? data.code : '';
        throw failure;
      }
      return data;
    });
  });
}
function layerColor(index) {
  var palette = ['var(--mcode-layer-1)', 'var(--mcode-layer-2)', 'var(--mcode-layer-3)', 'var(--mcode-layer-4)', 'var(--mcode-layer-5)'];
  return palette[index % palette.length];
}

var booted = false;
function boot() {
  if (booted) return;
  booted = true;
  wireEvents();
  buildTabs();
  renderPanels();
  api('/api/state').then(function (data) {
    state.presetPath = data.presetPath || '';
    $('input-path').value = data.lastProject || '';
    renderRecent(data.recentProjects || []);
    loadSettings();
    if (!data.presetExists) { var presetBtn = $('btn-preset'); if (presetBtn) presetBtn.hidden = true; }
    if (data.lastProject) analyze(data.lastProject, true);
    else renderEmpty();
  }).catch(function (error) {
    setStatus('初始化失败', false);
    toast(error.message, true);
  });
}

function wireEvents() {
  $('btn-analyze').addEventListener('click', function () { analyze($('input-path').value, false); });
  $('btn-preset').addEventListener('click', function () {
    $('input-path').value = state.presetPath;
    analyze(state.presetPath, false);
  });
  $('btn-browse').addEventListener('click', openBrowser);
  $('input-search').addEventListener('input', function (event) {
    state.search = event.target.value.trim();
    renderChapter();
  });
  $('chain-select').addEventListener('change', function (event) {
    state.chainId = event.target.value;
    renderChapter();
  });
  $('btn-export').addEventListener('click', openExportMenu);
  $('btn-teach-preview').addEventListener('click', previewTeaching);
  renderTeachOptions();
}

function renderTeachOptions() {
  var box = $('teach-opts');
  box.innerHTML = '';
  var items = [
    { key: 'includeHeader', label: '文件头' },
    { key: 'includeTypes', label: '类' },
    { key: 'includeMethods', label: '方法' },
    { key: 'includeFields', label: '关键字段' },
    { key: 'verbose', label: '详细' }
  ];
  for (var i = 0; i < items.length; i++) {
    (function (item) {
      var chip = el('button', { type: 'button', class: 'chip', 'aria-pressed': String(Boolean(state.teachOptions[item.key])), 'data-key': item.key }, esc(item.label));
      chip.addEventListener('click', function (event) {
        var key = event.target.getAttribute('data-key');
        state.teachOptions[key] = !state.teachOptions[key];
        event.target.setAttribute('aria-pressed', String(state.teachOptions[key]));
      });
      box.appendChild(chip);
    })(items[i]);
  }
}

function renderRecent(list) {
  var box = $('recent-box');
  box.innerHTML = '';
  if (!list.length) return;
  box.appendChild(el('div', { class: 'status', text: '最近分析：' }));
  for (var i = 0; i < list.length; i++) {
    (function (path) {
      var link = el('button', { type: 'button', class: 'btn small', style: 'margin:4px 4px 0 0', text: path.split(/[\\/]/).pop() });
      link.title = path;
      link.addEventListener('click', function () { $('input-path').value = path; analyze(path, false); });
      box.appendChild(link);
    })(list[i]);
  }
}

function analyze(path, silent) {
  var target = String(path || '').trim();
  if (!target) { toast('请先填写工程目录', true); return; }
  state.busy = true;
  setStatus('正在读取源码…', true);
  $('btn-analyze').disabled = true;
  var payload = { path: target, focusFiles: state.focusFiles, flow: $('input-flow').value.trim() };
  api('/api/analyze', payload).then(function (data) {
    state.analysis = data;
    state.busy = false;
    $('btn-analyze').disabled = false;
    setStatus('已分析 ' + data.project.fileCount + ' 个文件', false);
    state.collapsed = {};
    state.selected = '';
    prepareView();
    renderAll();
    toast('脑图已生成：' + data.project.name + '（' + data.model.types.length + ' 个类型 / ' + data.model.methods.length + ' 个方法）');
  }).catch(function (error) {
    state.busy = false;
    $('btn-analyze').disabled = false;
    setStatus('分析失败', false);
    toast(error.message, true);
    if (!silent) renderEmpty(error.message);
  });
}

function prepareView() {
  var layers = state.analysis.model.layers;
  state.layers = {};
  for (var i = 0; i < layers.length; i++) state.layers[layers[i].name] = true;
  renderToolbar();
  renderFocusFiles();
}

function renderAll() {
  renderToolbar();
  renderChapter();
  renderDetail();
}
function buildTabs() {
  var tabs = $('tabs');
  var panels = $('panels');
  tabs.innerHTML = '';
  panels.innerHTML = '';
  for (var i = 0; i < CHAPTERS.length; i++) {
    (function (index) {
      var button = el('button', {
        class: 'tab', type: 'button', role: 'tab', id: 'tab-' + index,
        'aria-selected': 'false', 'aria-controls': 'panel-' + index, text: CHAPTERS[index].title
      });
      button.addEventListener('click', function () { state.chapter = index; renderChapter(); });
      tabs.appendChild(button);
      var panel = el('section', { class: 'panel', role: 'tabpanel', id: 'panel-' + index, 'aria-labelledby': 'tab-' + index, tabindex: '0' });
      panel.hidden = index !== 0;
      panels.appendChild(panel);
    })(i);
  }
}

function renderPanels() {
  var tabs = document.querySelectorAll('#tabs .tab');
  for (var i = 0; i < tabs.length; i++) tabs[i].setAttribute('aria-selected', i === state.chapter ? 'true' : 'false');
  var panels = document.querySelectorAll('#panels .panel');
  for (var j = 0; j < panels.length; j++) panels[j].hidden = j !== state.chapter;
}

function renderToolbar() {
  var levelBox = $('level-filter');
  levelBox.innerHTML = '';
  var levels = [{ key: 'all', label: '全部' }, { key: 'type', label: '只看类' }, { key: 'method', label: '只看方法' }];
  for (var i = 0; i < levels.length; i++) {
    (function (item) {
      var chip = el('button', { type: 'button', class: 'chip', 'aria-pressed': String(state.level === item.key), text: item.label });
      chip.addEventListener('click', function () { state.level = item.key; renderToolbar(); renderChapter(); });
      levelBox.appendChild(chip);
    })(levels[i]);
  }
  var layerBox = $('layer-chips');
  layerBox.innerHTML = '';
  var layers = state.analysis ? state.analysis.model.layers : [];
  for (var k = 0; k < layers.length; k++) {
    (function (layer, index) {
      var chip = el('button', { type: 'button', class: 'chip', 'aria-pressed': String(state.layers[layer.name] !== false), title: layer.purpose || '' },
        '<span class="dot" style="background:' + layerColor(index) + '"></span>' + esc(layer.name));
      chip.addEventListener('click', function () {
        state.layers[layer.name] = state.layers[layer.name] === false;
        chip.setAttribute('aria-pressed', String(state.layers[layer.name] !== false));
        renderChapter();
      });
      layerBox.appendChild(chip);
    })(layers[k], k);
  }
  var select = $('chain-select');
  var current = select.value;
  select.innerHTML = '';
  select.appendChild(el('option', { value: '', text: '调用链：完整视图' }));
  if (state.analysis) {
    var methods = state.analysis.model.methods;
    for (var m = 0; m < methods.length; m++) {
      if (!methods[m].callers || !methods[m].callers.length) continue;
      select.appendChild(el('option', { value: methods[m].id, text: '调用链：' + methods[m].ownerName + '.' + methods[m].name + '()' }));
    }
    select.value = current;
  }
  var stats = $('map-stats');
  if (state.analysis) {
    stats.textContent = state.analysis.model.types.length + ' 类 · ' + state.analysis.model.methods.length + ' 方法 · ' + state.analysis.model.layers.length + ' 层 · ' + state.analysis.model.edges.length + ' 条关系';
  } else stats.textContent = '';
}

function renderFocusFiles() {
  var box = $('focus-files');
  box.innerHTML = '';
  if (!state.analysis) return;
  var files = state.analysis.model.files;
  if (!files.length) { box.appendChild(el('p', { class: 'status', text: '没有可分析的源文件' })); return; }
  for (var i = 0; i < files.length; i++) {
    (function (file) {
      var input = el('input', { type: 'checkbox', value: file.rel });
      input.checked = state.focusFiles.indexOf(file.rel) >= 0;
      input.addEventListener('change', function () {
        var index = state.focusFiles.indexOf(file.rel);
        if (input.checked && index < 0) state.focusFiles.push(file.rel);
        if (!input.checked && index >= 0) state.focusFiles.splice(index, 1);
      });
      var label = el('label');
      label.appendChild(input);
      label.appendChild(el('span', { text: file.rel + '（' + file.lines + ' 行）' }));
      box.appendChild(label);
    })(files[i]);
  }
}

function renderEmpty(message) {
  var panel = $('panel-0');
  panel.innerHTML = '';
  var box = el('div', { class: 'empty-state' });
  box.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M4 5h16v14H4z"/><path d="M4 10h16"/><path d="M9 14h6"/></svg>';
  box.appendChild(el('p', { text: message || '先在左边填写工程目录，然后点「生成脑图」。' }));
  box.appendChild(el('p', { class: 'status', text: '目录只会被读取，不会被修改；只有教学注释功能在你确认后才会写入。' }));
  panel.appendChild(box);
}

function openModal(title, bodyNode, actions) {
  closeModal();
  var back = el('div', { class: 'modal-back', role: 'dialog', 'aria-modal': 'true', 'aria-label': title });
  var modal = el('div', { class: 'modal' });
  modal.appendChild(el('h2', { text: title }));
  modal.appendChild(bodyNode);
  if (actions && actions.length) {
    var row = el('div', { class: 'modal-actions' });
    for (var i = 0; i < actions.length; i++) {
      (function (action) {
        var button = el('button', { type: 'button', class: 'btn' + (action.primary ? ' primary' : ''), text: action.label });
        button.addEventListener('click', function () { if (action.onClick) action.onClick(); });
        row.appendChild(button);
      })(actions[i]);
    }
    modal.appendChild(row);
  }
  back.appendChild(modal);
  back.addEventListener('click', function (event) { if (event.target === back) closeModal(); });
  document.body.appendChild(back);
  var focusable = modal.querySelector('button, input, select, textarea');
  if (focusable) focusable.focus();
  return modal;
}

function closeModal() {
  var old = document.querySelector('.modal-back');
  if (old) old.remove();
}

document.addEventListener('keydown', function (event) {
  if (event.key === 'Escape') closeModal();
});

function openBrowser() {
  var current = $('input-path').value.trim();
  var body = el('div');
  var pathBox = el('input', { type: 'text', value: current, 'aria-label': '要浏览的目录' });
  body.appendChild(el('p', { class: 'status', text: '输入绝对路径，或从下面选择子目录。' }));
  body.appendChild(pathBox);
  var list = el('div', { style: 'max-height:320px;overflow:auto;margin-top:10px' });
  body.appendChild(list);
  var status = el('p', { class: 'status', role: 'status' });
  body.appendChild(status);
  var modal = openModal('浏览工程目录', body, [
    { label: '取消', onClick: closeModal },
    { label: '分析这个目录', primary: true, onClick: function () {
      var path = pathBox.value.trim();
      closeModal();
      if (path) { $('input-path').value = path; analyze(path, false); }
    } }
  ]);
  function load(path) {
    if (!path) return;
    status.textContent = '读取中…';
    api('/api/browse?path=' + encodeURIComponent(path)).then(function (data) {
      pathBox.value = data.path;
      status.textContent = '';
      list.innerHTML = '';
      if (data.parent) {
        var up = el('button', { type: 'button', class: 'btn small', text: '↑ 上一级' });
        up.addEventListener('click', function () { load(data.parent); });
        list.appendChild(up);
      }
      for (var i = 0; i < data.dirs.length; i++) {
        (function (dir) {
          var button = el('button', { type: 'button', class: 'btn small', text: dir.name, style: 'margin:4px 4px 0 0' });
          button.addEventListener('click', function () { load(dir.path); });
          list.appendChild(button);
        })(data.dirs[i]);
      }
      if (!data.dirs.length && !data.parent) list.appendChild(el('p', { class: 'status', text: '这个目录下没有子目录。' }));
    }).catch(function (error) { status.textContent = error.message; });
  }
  if (current) load(current);
  return modal;
}
function buildMapTree() {
  var analysis = state.analysis;
  var model = analysis.model;
  var root = {
    id: 'root', kind: 'root', label: analysis.project.name,
    sub: analysis.project.path, height: 40, children: []
  };
  var layers = model.layers;
  for (var i = 0; i < layers.length; i++) {
    var layer = layers[i];
    if (state.layers[layer.name] === false) continue;
    var layerNode = {
      id: 'layer:' + layer.name, kind: 'layer', label: layer.name,
      sub: layer.purpose || (layer.files.length + ' 个文件'), layer: layer.name,
      height: 34, children: []
    };
    var types = model.types.filter(function (t) { return layer.typeIds.indexOf(t.id) >= 0; });
    for (var t = 0; t < types.length; t++) {
      var type = types[t];
      var typeNode = {
        id: type.id, kind: 'type', label: type.name,
        sub: type.kind + ' · ' + type.file + ':' + type.line, layer: layer.name,
        height: 34, children: []
      };
      var methods = type.methods || [];
      for (var m = 0; m < methods.length; m++) {
        var method = methods[m];
        typeNode.children.push({
          id: method.id, kind: 'method', label: method.name + '()',
          sub: method.signature ? method.signature.slice(0, 44) : (method.returnType || 'void'),
          layer: layer.name, height: 30, children: []
        });
      }
      if (state.level === 'method') {
        for (var c = 0; c < typeNode.children.length; c++) layerNode.children.push(typeNode.children[c]);
      } else layerNode.children.push(typeNode);
    }
    var fileFns = model.methods.filter(function (x) { return !x.owner && layer.methodIds.indexOf(x.id) >= 0; });
    for (var f = 0; f < fileFns.length; f++) {
      layerNode.children.push({
        id: fileFns[f].id, kind: 'method', label: fileFns[f].name + '()',
        sub: fileFns[f].file + ':' + fileFns[f].line, layer: layer.name, height: 30, children: []
      });
    }
    root.children.push(layerNode);
  }
  return root;
}

function nodeWidth(node) {
  var width = Math.max(node.label.length * 8 + 34, (node.sub ? node.sub.length : 0) * 6 + 28);
  if (width > 250) width = 250;
  if (width < 130) width = 130;
  return width;
}

function layoutTree(root) {
  var gapY = 8;
  var maxY = 0;
  function assign(node, depth, top) {
    node.depth = depth;
    node.w = nodeWidth(node);
    if (!node.children.length || state.collapsed[node.id]) {
      node.y = top + node.height / 2;
      maxY = Math.max(maxY, top + node.height);
      return top + node.height + gapY;
    }
    var first = node.children[0];
    var last = node.children[node.children.length - 1];
    for (var i = 0; i < node.children.length; i++) {
      top = assign(node.children[i], depth + 1, top);
    }
    node.y = (first.y + last.y) / 2;
    return top;
  }
  assign(root, 0, 12);
  var depthMax = 0;
  (function walk(node) {
    if (node.depth > depthMax) depthMax = node.depth;
    for (var i = 0; i < node.children.length; i++) {
      if (state.collapsed[node.id]) continue;
      walk(node.children[i]);
    }
  })(root);
  var column = 280;
  var width = depthMax * column + 300;
  var height = Math.max(maxY + 20, 120);
  (function place(node) {
    node.x = 16 + node.depth * column;
    for (var i = 0; i < node.children.length; i++) {
      if (state.collapsed[node.id]) continue;
      place(node.children[i]);
    }
  })(root);
  return { width: width, height: height };
}

function matchesSearch(node) {
  if (!state.search) return true;
  var needle = state.search.toLowerCase();
  return node.label.toLowerCase().indexOf(needle) >= 0 || (node.sub || '').toLowerCase().indexOf(needle) >= 0;
}

function sizeMapSvg(container) {
  var svg = container && container.querySelector ? container.querySelector('svg.map') : null;
  if (!svg) return;
  var naturalW = Number(svg.getAttribute('width')) || 0;
  var naturalH = Number(svg.getAttribute('height')) || 0;
  if (!naturalW || !naturalH) return;
  var available = (container.clientWidth || 0) - 20;
  var fit = available > 0 ? available / naturalW : 1;
  if (fit > 2) fit = 2;
  if (fit < 0.3) fit = 0.3;
  var factor = fit * mapZoom;
  svg.style.width = Math.max(1, Math.round(naturalW * factor)) + 'px';
  svg.style.height = Math.max(1, Math.round(naturalH * factor)) + 'px';
}

function renderMindMap(container) {
  var root = buildMapTree();
  var size = layoutTree(root);
  var hot = hotChainIds();
  var parts = [];
  parts.push('<svg class="map" width="' + size.width + '" height="' + size.height + '" viewBox="0 0 ' + size.width + ' ' + size.height + '" role="img" aria-label="工程职责思维脑图">');
  parts.push('<g class="edges">');
  (function drawEdges(node) {
    for (var i = 0; i < node.children.length; i++) {
      var child = node.children[i];
      if (state.collapsed[node.id]) continue;
      var x1 = node.x + node.w;
      var y1 = node.y + node.height / 2;
      var x2 = child.x;
      var y2 = child.y + child.height / 2;
      var mid = (x1 + x2) / 2;
      var cls = 'edge';
      if (hot.length && (hot.indexOf(node.id) >= 0 || hot.indexOf(child.id) >= 0)) cls += ' hot';
      parts.push('<path class="' + cls + '" d="M' + x1 + ' ' + y1 + ' C' + mid + ' ' + y1 + ' ' + mid + ' ' + y2 + ' ' + x2 + ' ' + y2 + '"/>');
      drawEdges(child);
    }
  })(root);
  parts.push('</g><g class="nodes">');
  (function drawNodes(node) {
    var dim = state.search && !matchesSearch(node) ? ' dim' : '';
    var sel = state.selected === node.id ? ' sel' : '';
    parts.push('<g class="node' + dim + sel + '" data-id="' + esc(node.id) + '" role="button" tabindex="0" aria-label="' + esc(node.label) + '">');
    parts.push('<rect x="' + node.x + '" y="' + node.y + '" width="' + node.w + '" height="' + node.height + '" rx="8"/>');
    parts.push('<text class="label" x="' + (node.x + 12) + '" y="' + (node.y + (node.sub ? 15 : 20)) + '">' + esc(node.label) + '</text>');
    if (node.sub) parts.push('<text class="sub" x="' + (node.x + 12) + '" y="' + (node.y + 28) + '">' + esc(node.sub) + '</text>');
    if (node.children.length && node.kind !== 'root') {
      var collapsed = Boolean(state.collapsed[node.id]);
      var cx = node.x + node.w + 14;
      var cy = node.y + node.height / 2;
      parts.push('<g class="toggle" data-toggle="' + esc(node.id) + '" role="button" tabindex="0" aria-label="' + (collapsed ? '展开' : '折叠') + ' ' + esc(node.label) + '">');
      parts.push('<circle cx="' + cx + '" cy="' + cy + '" r="8"/>');
      parts.push('<text x="' + cx + '" y="' + (cy + 3.5) + '">' + (collapsed ? '+' : '-') + '</text>');
      parts.push('</g>');
    }
    parts.push('</g>');
    for (var i = 0; i < node.children.length; i++) {
      if (state.collapsed[node.id]) continue;
      drawNodes(node.children[i]);
    }
  })(root);
  parts.push('</g></svg>');
  container.innerHTML = parts.join('');
  bindMapEvents(container);
  sizeMapSvg(container);
}

function hotChainIds() {
  if (!state.chainId || !state.analysis) return [];
  var model = state.analysis.model;
  var ids = [];
  var current = state.chainId;
  var guard = 0;
  while (current && guard < 20) {
    ids.push(current);
    var method = model.methods.find(function (m) { return m.id === current; });
    if (!method || !method.callers || !method.callers.length) break;
    current = method.callers[0];
    guard += 1;
  }
  return ids;
}

function bindMapEvents(container) {
  var nodes = container.querySelectorAll('.node');
  for (var i = 0; i < nodes.length; i++) {
    (function (node) {
      var id = node.getAttribute('data-id');
      node.addEventListener('click', function () {
        state.selected = id;
        renderChapter();
        renderDetail();
      });
      node.addEventListener('keydown', function (event) {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          state.selected = id;
          renderChapter();
          renderDetail();
        }
      });
    })(nodes[i]);
  }
  var toggles = container.querySelectorAll('.toggle');
  for (var t = 0; t < toggles.length; t++) {
    (function (toggle) {
      toggle.addEventListener('click', function (event) {
        event.stopPropagation();
        var id = toggle.getAttribute('data-toggle');
        state.collapsed[id] = !state.collapsed[id];
        renderChapter();
      });
    })(toggles[t]);
  }
}
function callerList(method) {
  var model = state.analysis.model;
  return (method.callers || []).map(function (id) {
    var caller = model.methods.find(function (m) { return m.id === id; });
    if (!caller) return id;
    return caller.ownerName + '.' + caller.name + '()  ·  ' + caller.file + ' 第 ' + caller.line + ' 行';
  });
}

function calleeList(method) {
  var model = state.analysis.model;
  return (method.callees || []).map(function (id) {
    var callee = model.methods.find(function (m) { return m.id === id; });
    if (!callee) return id;
    return callee.ownerName + '.' + callee.name + '()  ·  ' + callee.file + ' 第 ' + callee.line + ' 行';
  });
}

function threadLabelsFor(method) {
  var hits = state.analysis.threading.hits.filter(function (h) { return h.method.id === method.id; });
  if (!hits.length) return [];
  return hits[0].labels;
}

function addSection(box, key, value) {
  box.appendChild(el('div', { class: 'k', text: key }));
  if (Array.isArray(value)) {
    if (!value.length) { box.appendChild(el('div', { class: 'v', text: '暂无' })); return; }
    var list = el('ul');
    for (var i = 0; i < value.length; i++) list.appendChild(el('li', { text: value[i] }));
    box.appendChild(list);
    return;
  }
  box.appendChild(el('div', { class: 'v', text: value || '暂无' }));
}

function renderDetail() {
  var box = $('detail');
  var layout = document.querySelector('.layout');
  function setDetailMode(on) {
    if (layout) layout.classList.toggle('with-detail', on);
    if (mapRefit) mapRefit();
  }
  if (!state.analysis || !state.selected) { box.hidden = true; box.innerHTML = ''; setDetailMode(false); return; }
  var model = state.analysis.model;
  var method = model.methods.find(function (m) { return m.id === state.selected; });
  var type = model.types.find(function (t) { return t.id === state.selected; });
  var layer = model.layers.find(function (l) { return 'layer:' + l.name === state.selected; });
  box.innerHTML = '';
  box.hidden = false;
  setDetailMode(true);
  var head = el('div', { class: 'detail-head' });
  head.appendChild(el('span', { class: 'status', text: '节点详情' }));
  var closeBtn = el('button', { type: 'button', class: 'btn small', text: '关闭', 'aria-label': '关闭节点详情面板' });
  closeBtn.addEventListener('click', function () {
    state.selected = '';
    renderChapter();
    renderDetail();
  });
  head.appendChild(closeBtn);
  box.appendChild(head);
  if (method) renderMethodDetail(box, method);
  else if (type) renderTypeDetail(box, type);
  else if (layer) renderLayerDetail(box, layer);
  else { box.hidden = true; setDetailMode(false); }
}

function renderMethodDetail(box, method) {
  box.appendChild(el('h2', { text: method.ownerName + '.' + method.name + '()' }));
  box.appendChild(el('div', { class: 'status', text: method.file + ' 第 ' + method.line + ' 行 · ' + (method.layer || '未分层') + ' · ' + (method.isStatic ? 'static' : '实例方法') }));
  addSection(box, '做什么', method.summary || '（源码里没有写注释，按下面的调用关系推断它的作用）');
  addSection(box, '为何存在', method.callers && method.callers.length
    ? '它是 ' + method.callers.length + ' 处调用的目标；' + (method.layer ? '属于「' + method.layer + '」' : '') + '，把它去掉，调用方就会断链。'
    : '目前没有其它地方调用它——它可能是对外入口，也可能是还没接上的代码。');
  addSection(box, '由谁调用', callerList(method));
  addSection(box, '下一步读哪里', nextReadHint(method));
  addSection(box, '怎么委托的', calleeList(method).length ? calleeList(method) : '它不委托给其它方法，全部自己处理完。');
  addSection(box, '怎么调用的', '参数：' + (method.params && method.params.length ? method.params.map(function (p) { return (p.type ? p.type + ' ' : '') + p.name; }).join('、') : '无') +
    '；返回：' + (method.returnType || 'void') + '；' + (method.isStatic ? 'static 方法，调用方式是「类名.方法名()」。' : '实例方法，要先 new 对象再用「对象.方法名()」调用。'));
  var labels = threadLabelsFor(method);
  addSection(box, '线程是怎么用的', labels.length
    ? '本方法涉及：' + labels.join('、') + '。' + (method.isAsync ? '它是 async 方法，调用方需要 await 它。' : '注意它可能在别的线程上被触发。')
    : '本方法没有 async / await / lock 等并发写法：纯同步调用，可以在任意线程上安全调用。');
  if (method.signature) addSection(box, '源码签名', method.signature);
}

function nextReadHint(method) {
  var callees = calleeList(method);
  if (callees.length) return '接着看 ' + callees[0] + '——它是这一步最核心的下一步。';
  if (state.analysis.model.entry && state.analysis.model.entry.id !== method.id) {
    return '回到入口 ' + state.analysis.model.entry.ownerName + '.' + state.analysis.model.entry.name + '()，看它在哪一步调用到这里。';
  }
  if (state.analysis.model.core && state.analysis.model.core.id !== method.id) {
    return '接着读核心方法 ' + state.analysis.model.core.ownerName + '.' + state.analysis.model.core.name + '()。';
  }
  return '把这一层读完，再看「新手阅读路线」的下一步。';
}

function renderTypeDetail(box, type) {
  box.appendChild(el('h2', { text: type.name + '（' + type.kind + '）' }));
  box.appendChild(el('div', { class: 'status', text: type.file + ' 第 ' + type.line + ' 行 · ' + (type.layer || '未分层') }));
  addSection(box, '做什么', type.summary || '（源码里没有写注释，按成员与调用关系推断）');
  addSection(box, '关键字段', type.fields.map(function (f) { return f.name + ' : ' + (f.type || '?') + (f.summary ? '（' + f.summary + '）' : ''); }));
  addSection(box, '主要方法', type.methods.map(function (m) { return m.name + '()  ·  ' + m.file + ' 第 ' + m.line + ' 行'; }));
  var callers = [];
  for (var i = 0; i < type.methods.length; i++) callers = callers.concat(callerList(type.methods[i]));
  addSection(box, '由谁调用', callers);
  addSection(box, '下一步读哪里', type.methods.length ? ('先读 ' + type.methods[0].name + '()，再读 ' + (type.methods[1] ? type.methods[1].name + '()' : '剩下的方法') + '。') : '这个类没有方法，重点看它的字段被哪里使用。');
  var layer = state.analysis.model.layers.find(function (l) { return l.name === type.layer; });
  addSection(box, '怎么委托的', layer && layer.dependsOn.length ? ('本层把活交给：' + layer.dependsOn.join('、') + '。') : '它不委托给别的层。');
  addSection(box, '怎么调用的', '类里 ' + type.methods.length + ' 个方法；' + (type.methods.filter(function (m) { return m.isStatic; }).length ? '其中有 static 方法，调用时不依赖实例状态。' : '全部是实例方法，说明这个类需要保存状态。'));
  var labels = [];
  for (var k = 0; k < type.methods.length; k++) labels = labels.concat(threadLabelsFor(type.methods[k]));
  labels = labels.filter(function (v, i, arr) { return arr.indexOf(v) === i; });
  addSection(box, '线程是怎么用的', labels.length ? ('这个类里有涉及 ' + labels.join('、') + ' 的方法。') : '整个类没有并发写法，可以按普通同步代码来读。');
}

function renderLayerDetail(box, layer) {
  box.appendChild(el('h2', { text: '第 ' + (layer.order + 1) + ' 层：' + layer.name }));
  box.appendChild(el('div', { class: 'status', text: layer.files.join('、') }));
  addSection(box, '做什么', layer.purpose || '（按文件头注释与调用关系推断）');
  addSection(box, '包含的类型', state.analysis.model.types.filter(function (t) { return layer.typeIds.indexOf(t.id) >= 0; })
    .map(function (t) { return t.name + '（' + t.methods.length + ' 个方法 / ' + t.fields.length + ' 个字段）'; }));
  addSection(box, '怎么委托的', layer.dependsOn.length ? ('本层调用下层：' + layer.dependsOn.join('、') + '。') : '本层没有再往下调用别的层。');
  addSection(box, '由谁调用', layer.dependedBy.length ? layer.dependedBy : '没有上层调用它——它是最底层或对外入口。');
  addSection(box, '下一步读哪里', layer.dependsOn.length ? ('顺着往下读「' + layer.dependsOn[0] + '」，再回头看本层怎么把活交下去。') : '这一层是底座，先把它的字段与常量弄清楚。');
}

function renderChapter() {
  renderPanels();
  var panel = $('panel-' + state.chapter);
  panel.innerHTML = '';
  if (!state.analysis) { renderEmpty(); return; }
  var key = CHAPTERS[state.chapter].key;
  if (key === 'map') renderMapChapter(panel);
  else if (key === 'layers') renderLayersChapter(panel);
  else if (key === 'data') renderDataChapter(panel);
  else if (key === 'chain') renderChainChapter(panel);
  else if (key === 'members') renderMembersChapter(panel);
  else if (key === 'route') renderRouteChapter(panel);
  else if (key === 'concepts') renderConceptsChapter(panel);
  else if (key === 'pitfalls') renderPitfallsChapter(panel);
  else if (key === 'evidence') renderEvidenceChapter(panel);
  else if (key === 'quiz') renderQuizChapter(panel);
}

function renderMapChapter(panel) {
  var analysis = state.analysis;
  panel.appendChild(el('h2', { class: 'sec', text: '一、整体思维脑图' }));
  panel.appendChild(el('p', { class: 'lead', text: '按职责层级展开：工程 → 层 → 类 → 方法。点节点看细节，点节点右侧圆圈折叠/展开；上方色块可单独显示某一层。' }));
  var wrap = el('div', { class: 'map-wrap' });
  var legend = el('div', { class: 'map-legend' });
  var legendItems = el('div', { class: 'legend-items' });
  analysis.model.layers.forEach(function (layer, index) {
    legendItems.appendChild(el('span', { class: 'status' },
      '<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:' + layerColor(index) + ';margin-right:6px"></span>' + esc(layer.name)));
  });
  legend.appendChild(legendItems);
  wrap.appendChild(legend);
  var tools = el('div', { class: 'map-tools' });
  var zoomOut = el('button', { type: 'button', class: 'btn small', text: '缩小', 'aria-label': '缩小脑图' });
  var zoomIn = el('button', { type: 'button', class: 'btn small', text: '放大', 'aria-label': '放大脑图' });
  var fit = el('button', { type: 'button', class: 'btn small', text: '适配', 'aria-label': '脑图适配窗口宽度' });
  tools.appendChild(zoomOut); tools.appendChild(zoomIn); tools.appendChild(fit);
  legend.appendChild(tools);
  var scroll = el('div', { class: 'map-scroll' });
  wrap.appendChild(scroll);
  panel.appendChild(wrap);
  renderMindMap(scroll);
  function applyScale() { sizeMapSvg(scroll); }
  zoomIn.addEventListener('click', function () { mapZoom = Math.min(2.5, mapZoom + 0.15); applyScale(); });
  zoomOut.addEventListener('click', function () { mapZoom = Math.max(0.4, mapZoom - 0.15); applyScale(); });
  fit.addEventListener('click', function () { mapZoom = 1; applyScale(); });
  applyScale();
  mapRefit = applyScale;
  if (mapResizeHandler) window.removeEventListener('resize', mapResizeHandler);
  mapResizeHandler = function () { if (scroll.isConnected) applyScale(); };
  window.addEventListener('resize', mapResizeHandler);
  panel.appendChild(el('p', { class: 'status', style: 'margin-top:10px', text: '提示：节点右侧的 ＋ / － 可折叠子树；上方搜索框会淡化不匹配的节点。' }));
}

function renderLayersChapter(panel) {
  var layers = state.analysis.model.layers;
  panel.appendChild(el('h2', { class: 'sec', text: '二、层级是怎么咬合的' }));
  panel.appendChild(el('p', { class: 'lead', text: '分层按"职责"划分，调用方向永远是上层调下层，下层绝不回头调上层。' }));
  var wrap = el('div', { class: 'table-wrap' });
  var table = el('table');
  table.innerHTML = '<thead><tr><th>层</th><th>职责</th><th>文件</th><th>类型</th><th>它调用下层</th><th>上层谁在用它</th></tr></thead>';
  var tbody = el('tbody');
  for (var i = 0; i < layers.length; i++) {
    (function (layer, index) {
      var row = el('tr');
      var cell = el('td');
      cell.appendChild(el('span', { class: 'chip', style: 'cursor:default' },
        '<span class="dot" style="background:' + layerColor(index) + '"></span>' + esc(layer.name)));
      row.appendChild(cell);
      row.appendChild(el('td', { text: layer.purpose || '（见文件头注释）' }));
      row.appendChild(el('td', { text: layer.files.join('、') }));
      row.appendChild(el('td', { text: state.analysis.model.types.filter(function (t) { return layer.typeIds.indexOf(t.id) >= 0; }).map(function (t) { return t.name; }).join('、') }));
      row.appendChild(el('td', { text: layer.dependsOn.join('、') || '—' }));
      row.appendChild(el('td', { text: layer.dependedBy.join('、') || '—' }));
      tbody.appendChild(row);
    })(layers[i], i);
  }
  table.appendChild(tbody);
  wrap.appendChild(table);
  panel.appendChild(wrap);
  panel.appendChild(el('p', { class: 'status', style: 'margin-top:10px', text: '咬合点通常是一个方法：上层拿一个下层对象，调它的某个方法，把结果再交给更上层。' }));
}

function renderDataChapter(panel) {
  var types = state.analysis.model.types.filter(function (t) { return t.fields.length; });
  panel.appendChild(el('h2', { class: 'sec', text: '三、关键数据结构与字段' }));
  panel.appendChild(el('p', { class: 'lead', text: '这些类负责"装数据"，是各层之间传递信息的载体。' }));
  var grid = el('div', { class: 'grid2' });
  for (var i = 0; i < types.length; i++) {
    (function (type) {
      var card = el('div', { class: 'card' });
      var title = el('h3', { text: type.name + '（' + type.kind + '）' });
      title.style.cursor = 'pointer';
      title.addEventListener('click', function () { state.selected = type.id; renderChapter(); renderDetail(); });
      card.appendChild(title);
      card.appendChild(el('p', { text: type.summary || (type.file + ' 第 ' + type.line + ' 行') }));
      var list = el('ul');
      for (var f = 0; f < type.fields.length; f++) {
        list.appendChild(el('li', { text: type.fields[f].name + ' : ' + (type.fields[f].type || '?') + (type.fields[f].kind === 'const' ? '（常量）' : '') }));
      }
      card.appendChild(list);
      grid.appendChild(card);
    })(types[i]);
  }
  panel.appendChild(grid);
}

function renderChainChapter(panel) {
  var analysis = state.analysis;
  panel.appendChild(el('h2', { class: 'sec', text: '四、一条数据走完全程的调用链' }));
  panel.appendChild(el('p', { class: 'lead', text: '从程序入口到核心处理方法，主线只有一条；记住它，80% 的代码你就知道在哪了。' }));
  var steps = el('div', { class: 'step' });
  var chain = analysis.model.chain;
  for (var i = 0; i < chain.length; i++) {
    (function (method, index) {
      var head = el('h3', { text: method.ownerName + '.' + method.name + '()' });
      head.style.cursor = 'pointer';
      head.addEventListener('click', function () { state.selected = method.id; renderChapter(); renderDetail(); });
      steps.appendChild(head);
      steps.appendChild(el('div', { class: 'sub', text: method.file + ' 第 ' + method.line + ' 行 · ' + (method.summary || method.signature || '') }));
      if (index < chain.length - 1) steps.appendChild(el('div', { class: 'status', text: '↓ 调用' }));
    })(chain[i], i);
  }
  panel.appendChild(steps);
  if (analysis.focus && analysis.focus.matches.length) {
    panel.appendChild(el('h2', { class: 'sec', style: 'margin-top:20px', text: '与你描述的流程最相关的方法' }));
    var list = el('div', { class: 'grid2' });
    for (var m = 0; m < analysis.focus.matches.length; m++) {
      (function (match) {
        var card = el('div', { class: 'card' });
        var title = el('h3', { text: match.label });
        title.style.cursor = 'pointer';
        title.addEventListener('click', function () { state.selected = match.id; renderChapter(); renderDetail(); });
        card.appendChild(title);
        card.appendChild(el('p', { text: match.file + ' 第 ' + match.line + ' 行' }));
        list.appendChild(card);
      })(analysis.focus.matches[m]);
    }
    panel.appendChild(list);
  }
  panel.appendChild(el('h2', { class: 'sec', style: 'margin-top:20px', text: '全部跨文件调用关系' }));
  var wrap = el('div', { class: 'table-wrap' });
  var table = el('table');
  table.innerHTML = '<thead><tr><th>调用方</th><th>被调用</th><th>关系</th><th>位置</th></tr></thead>';
  var tbody = el('tbody');
  var edges = analysis.model.edges;
  for (var e = 0; e < edges.length; e++) {
    var edge = edges[e];
    if (edge.kind === 'inherit') continue;
    var row = el('tr');
    row.appendChild(el('td', { text: edge.fromName }));
    row.appendChild(el('td', { text: edge.toName || '（外部 API）' }));
    var kindCell = el('td');
    kindCell.appendChild(el('span', { class: 'badge ' + (edge.kind === 'external' ? 'warn' : edge.kind === 'field' ? '' : 'ok'), text: edge.kind === 'call' ? '方法调用' : edge.kind === 'new' ? '创建对象' : edge.kind === 'field' ? '读写字段' : '外部调用' }));
    row.appendChild(kindCell);
    row.appendChild(el('td', { text: edge.file + ' 第 ' + edge.line + ' 行' }));
    tbody.appendChild(row);
  }
  table.appendChild(tbody);
  wrap.appendChild(table);
  panel.appendChild(wrap);
}
function renderMembersChapter(panel) {
  var model = state.analysis.model;
  panel.appendChild(el('h2', { class: 'sec', text: '五、成员速查表' }));
  panel.appendChild(el('p', { class: 'lead', text: '这个工程里所有类与方法的清单，可按名称搜索。' }));
  var wrap = el('div', { class: 'table-wrap' });
  var table = el('table');
  table.innerHTML = '<thead><tr><th>名称</th><th>种类</th><th>所在层</th><th>签名 / 说明</th><th>位置</th></tr></thead>';
  var tbody = el('tbody');
  var needle = state.search.toLowerCase();
  function addRow(name, kind, layer, text, file, line, id) {
    if (needle && (name + ' ' + text).toLowerCase().indexOf(needle) < 0) return;
    var row = el('tr');
    var nameCell = el('td');
    var link = el('a', { href: '#', text: name });
    link.style.color = 'var(--mcode-accent)';
    link.addEventListener('click', function (event) {
      event.preventDefault();
      state.selected = id;
      renderChapter();
      renderDetail();
    });
    nameCell.appendChild(link);
    row.appendChild(nameCell);
    row.appendChild(el('td', { text: kind }));
    row.appendChild(el('td', { text: layer || '—' }));
    row.appendChild(el('td', { text: text || '' }));
    row.appendChild(el('td', { text: file + ':' + line }));
    tbody.appendChild(row);
  }
  for (var t = 0; t < model.types.length; t++) {
    var type = model.types[t];
    addRow(type.name, type.kind, type.layer, type.summary, type.file, type.line, type.id);
    for (var m = 0; m < type.methods.length; m++) {
      var method = type.methods[m];
      addRow(type.name + '.' + method.name + '()', '方法', method.layer, method.summary || method.signature, method.file, method.line, method.id);
    }
  }
  table.appendChild(tbody);
  wrap.appendChild(table);
  panel.appendChild(wrap);
}

function renderRouteChapter(panel) {
  var route = state.analysis.route;
  panel.appendChild(el('h2', { class: 'sec', text: '六、新手怎么读这个工程' }));
  panel.appendChild(el('p', { class: 'lead', text: '别通读。按下面 5 步走，每一步都有验收标准——做不到就别往下走。' }));
  for (var i = 0; i < route.length; i++) {
    (function (step) {
      var box = el('div', { class: 'step' });
      box.appendChild(el('h3', { text: '第 ' + step.step + ' 步 · ' + step.title }));
      box.appendChild(el('div', { class: 'sub', text: step.subtitle + (step.file ? '　|　' + step.file : '') }));
      box.appendChild(el('p', { text: step.goal }));
      var list = el('ul');
      for (var s = 0; s < step.steps.length; s++) list.appendChild(el('li', { text: step.steps[s] }));
      box.appendChild(list);
      box.appendChild(el('div', { class: 'accept', text: '验收标准：' + step.acceptance }));
      panel.appendChild(box);
    })(route[i]);
  }
}

function renderConceptsChapter(panel) {
  var concepts = state.analysis.concepts;
  panel.appendChild(el('h2', { class: 'sec', text: '七、读懂这个工程要拿下的 8 个知识点' }));
  panel.appendChild(el('p', { class: 'lead', text: '这些点散落在源码里，我在这里汇总成卡片，方便你对照着自查。带「本工程实例」的都是在真实代码里定位到的。' }));
  var grid = el('div', { class: 'grid2' });
  for (var i = 0; i < concepts.length; i++) {
    (function (concept) {
      var card = el('div', { class: 'card' });
      var head = el('h3');
      head.appendChild(document.createTextNode(concept.title));
      if (concept.detected) head.appendChild(el('span', { class: 'badge ok', text: '本工程实例', style: 'margin-left:8px' }));
      card.appendChild(head);
      card.appendChild(el('p', { text: concept.body }));
      if (concept.evidence.length) {
        card.appendChild(el('pre', { class: 'code' }, '<span class="meta">' + esc(concept.evidence[0].file) + ' 第 ' + concept.evidence[0].line + ' 行</span>\n' + esc(concept.evidence[0].text)));
      }
      grid.appendChild(card);
    })(concepts[i]);
  }
  panel.appendChild(grid);
}

function renderPitfallsChapter(panel) {
  var pitfalls = state.analysis.pitfalls;
  panel.appendChild(el('h2', { class: 'sec', text: '八、四个最容易踩的坑' }));
  panel.appendChild(el('p', { class: 'lead', text: '这些坑的共同点：不报错，只是结果不对——所以只能靠主动验证。' }));
  for (var i = 0; i < pitfalls.length; i++) {
    (function (pitfall, index) {
      var card = el('div', { class: 'card' });
      card.appendChild(el('h3', { text: '坑 ' + (index + 1) + ' · ' + pitfall.title }));
      card.appendChild(el('p', { text: pitfall.body }));
      card.appendChild(el('p', { text: '正确做法：' + pitfall.fix }));
      if (pitfall.evidence.length) {
        card.appendChild(el('pre', { class: 'code' }, '<span class="meta">' + esc(pitfall.evidence[0].file) + ' 第 ' + pitfall.evidence[0].line + ' 行</span>\n' + esc(pitfall.evidence[0].text)));
      }
      panel.appendChild(card);
    })(pitfalls[i], i);
  }
}

function renderEvidenceChapter(panel) {
  var evidence = state.analysis.evidence;
  panel.appendChild(el('h2', { class: 'sec', text: '九、代码现场：真实源码证据' }));
  panel.appendChild(el('p', { class: 'lead', text: '下面每一段都来自这个工程的真实源码，可以直接对照着看。' }));
  if (!evidence.length) {
    panel.appendChild(el('p', { class: 'status', text: '没有取到可展示的代码片段。' }));
    return;
  }
  for (var i = 0; i < evidence.length; i++) {
    (function (item) {
      var card = el('div', { class: 'card' });
      card.appendChild(el('h3', { text: item.title }));
      card.appendChild(el('p', { text: item.file + ' 第 ' + item.line + ' 行' }));
      card.appendChild(el('pre', { class: 'code' }, esc(item.snippet)));
      panel.appendChild(card);
    })(evidence[i]);
  }
}

function renderQuizChapter(panel) {
  var quiz = state.analysis.quiz;
  panel.appendChild(el('h2', { class: 'sec', text: '十、读完这张图，你能回答这 8 个问题吗' }));
  panel.appendChild(el('p', { class: 'lead', text: '点开每一题看答案；答不上来的，回到对应章节再看一遍。' }));
  for (var i = 0; i < quiz.length; i++) {
    (function (item, index) {
      var details = el('details', { class: 'quiz-item' });
      details.appendChild(el('summary', { text: (index + 1) + '. ' + item.q }));
      var answer = el('div', { class: 'answer' });
      answer.appendChild(el('div', { text: '答案：' + item.a }));
      answer.appendChild(el('div', { style: 'margin-top:6px;color:var(--mcode-text-subtle)', text: '提示：' + item.hint }));
      details.appendChild(answer);
      panel.appendChild(details);
    })(quiz[i], i);
  }
}

function buildMermaid() {
  var analysis = state.analysis;
  var lines = ['mindmap', '  root((' + analysis.project.name + '))'];
  for (var i = 0; i < analysis.model.layers.length; i++) {
    var layer = analysis.model.layers[i];
    if (state.layers[layer.name] === false) continue;
    lines.push('    ' + layer.name);
    var types = analysis.model.types.filter(function (t) { return layer.typeIds.indexOf(t.id) >= 0; });
    for (var t = 0; t < types.length; t++) {
      lines.push('      ' + types[t].name);
      for (var m = 0; m < types[t].methods.length; m++) lines.push('        ' + types[t].methods[m].name + '()');
    }
  }
  return lines.join('\n');
}

function buildMindMapHtml() {
  var analysis = state.analysis;
  var savedCollapsed = state.collapsed;
  var savedSearch = state.search;
  var savedLayers = state.layers;
  var savedLevel = state.level;
  var savedSelected = state.selected;
  state.collapsed = {};
  state.search = '';
  state.level = 'all';
  state.selected = '';
  var allLayers = {};
  for (var li = 0; li < analysis.model.layers.length; li++) allLayers[analysis.model.layers[li].name] = true;
  state.layers = allLayers;
  var tmp = document.createElement('div');
  renderMindMap(tmp);
  var svgNode = tmp.querySelector('svg.map');
  if (svgNode) svgNode.removeAttribute('style');
  var svg = tmp.innerHTML;
  state.collapsed = savedCollapsed;
  state.search = savedSearch;
  state.layers = savedLayers;
  state.level = savedLevel;
  state.selected = savedSelected;
  var palette = ['#0094fc', '#04b54b', '#f56811', '#8b5cf6', '#e0559b'];
  var out = [];
  out.push('<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8" />');
  out.push('<meta name="viewport" content="width=device-width, initial-scale=1" />');
  out.push('<title>' + esc(analysis.project.name) + ' · 思维脑图</title>');
  out.push('<style>body{margin:0;font-family:ui-sans-serif,system-ui,"Segoe UI",Helvetica,Arial,sans-serif;color:#171717;background:#fff;line-height:1.6}main{max-width:1180px;margin:0 auto;padding:32px 24px 64px}h1{font-size:24px;margin:0 0 6px}h2{font-size:18px;margin:32px 0 8px;padding-bottom:6px;border-bottom:1px solid #e6e6e6}.lead{color:#666;margin:0 0 16px;font-size:13px}.legend{display:flex;gap:14px;flex-wrap:wrap;margin:0 0 14px;font-size:12px;color:#666}.legend .dot,.tdot{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:6px}.map-wrap{border:1px solid #e6e6e6;border-radius:12px;padding:12px;overflow:auto;background:#fff}svg.map{display:block;width:100%;height:auto;min-width:680px}svg.map text{font-family:inherit;font-size:12px;fill:#171717}svg.map .edge{fill:none;stroke:#0a0a0a;stroke-width:1.2;opacity:.32}svg.map .edge.hot{stroke:#0094fc;stroke-width:2;opacity:1}svg.map .node rect{fill:#fff;stroke:#ddd}svg.map .node.root rect{fill:#f6f6f6}svg.map .node .label{font-weight:500}svg.map .node .sub{fill:#666;font-size:11px}svg.map .toggle circle{fill:#fff;stroke:#bbb}svg.map .toggle text{font-size:10px;fill:#666;text-anchor:middle}table{width:100%;border-collapse:collapse;font-size:13px}th,td{text-align:left;padding:8px 10px;border-bottom:1px solid #eee;vertical-align:top}th{background:#fafafa;color:#666;font-weight:500;font-size:12px}pre{background:#fafafa;border:1px solid #eee;border-radius:8px;padding:12px;overflow:auto;font-size:12px;line-height:1.5}.meta{color:#999;font-size:12px;margin:0 0 8px}</style></head><body><main>');
  out.push('<h1>' + esc(analysis.project.name) + '：思维脑图</h1>');
  out.push('<p class="lead">工程目录：' + esc(analysis.project.path) + '　|　文件 ' + analysis.project.fileCount + ' 个　|　类型 ' + analysis.model.types.length + ' 个　|　方法 ' + analysis.model.methods.length + ' 个　|　生成于 ' + esc(analysis.project.generatedAt) + '</p>');
  out.push('<div class="legend">');
  for (var i = 0; i < analysis.model.layers.length; i++) {
    out.push('<span><span class="dot" style="background:' + palette[i % palette.length] + '"></span>' + esc(analysis.model.layers[i].name) + '</span>');
  }
  out.push('</div>');
  out.push('<h2>一、整体思维脑图</h2>');
  out.push('<div class="map-wrap">' + svg + '</div>');
  out.push('<h2>二、层级是怎么咬合的</h2><table><thead><tr><th>层</th><th>职责</th><th>文件</th><th>类型</th><th>调用下层</th></tr></thead><tbody>');
  for (var l = 0; l < analysis.model.layers.length; l++) {
    var layer = analysis.model.layers[l];
    var typeNames = analysis.model.types.filter(function (t) { return layer.typeIds.indexOf(t.id) >= 0; }).map(function (t) { return t.name; }).join('、');
    out.push('<tr><td><span class="tdot" style="background:' + palette[l % palette.length] + '"></span>' + esc(layer.name) + '</td><td>' + esc(layer.purpose || '') + '</td><td>' + esc(layer.files.join('、')) + '</td><td>' + esc(typeNames) + '</td><td>' + esc(layer.dependsOn.join('、') || '—') + '</td></tr>');
  }
  out.push('</tbody></table>');
  out.push('<h2>三、Mermaid 源码</h2>');
  out.push('<p class="meta">可整段复制到 GitHub / VS Code / 语雀，得到可折叠的交互版脑图。</p>');
  out.push('<pre><code>' + esc(buildMermaid()) + '</code></pre>');
  out.push('</main></body></html>');
  return out.join('\n');
}

function buildReadingList() {
  var analysis = state.analysis;
  var out = [];
  out.push('# ' + analysis.project.name + ' · 新手阅读清单');
  out.push('');
  out.push('- 工程目录：' + analysis.project.path);
  out.push('- 生成时间：' + analysis.project.generatedAt);
  out.push('- 文件数：' + analysis.project.fileCount + '　类型：' + analysis.model.types.length + '　方法：' + analysis.model.methods.length);
  out.push('');
  out.push('## 一、层级');
  for (var i = 0; i < analysis.model.layers.length; i++) {
    var layer = analysis.model.layers[i];
    out.push('1. **' + layer.name + '**　' + (layer.purpose || '') + '　—　' + layer.files.join('、'));
  }
  out.push('');
  out.push('## 二、新手阅读路线');
  for (var r = 0; r < analysis.route.length; r++) {
    var step = analysis.route[r];
    out.push('### 第 ' + step.step + ' 步 · ' + step.title);
    out.push(step.goal);
    for (var s = 0; s < step.steps.length; s++) out.push('- ' + step.steps[s]);
    out.push('> 验收标准：' + step.acceptance);
    out.push('');
  }
  out.push('## 三、8 个知识点');
  for (var c = 0; c < analysis.concepts.length; c++) out.push('- **' + analysis.concepts[c].title + '**：' + analysis.concepts[c].body);
  out.push('');
  out.push('## 四、4 个坑');
  for (var p = 0; p < analysis.pitfalls.length; p++) out.push('- **' + analysis.pitfalls[p].title + '**：' + analysis.pitfalls[p].body + ' 正确做法：' + analysis.pitfalls[p].fix);
  out.push('');
  out.push('## 五、8 个自查题');
  for (var q = 0; q < analysis.quiz.length; q++) {
    out.push((q + 1) + '. ' + analysis.quiz[q].q);
    out.push('   - 答案：' + analysis.quiz[q].a);
  }
  out.push('');
  return out.join('\n');
}

function openExportMenu() {
  if (!state.analysis) { toast('请先生成脑图', true); return; }
  var body = el('div');
  body.appendChild(el('p', { class: 'status', text: '导出文件会写入 Mini App 数据目录，并通过浏览器下载保存；默认不会直接写进系统「下载」文件夹，也不会写入工程目录。' }));
  if (state.lastExport) {
    body.appendChild(el('p', { class: 'status', style: 'margin:0 0 10px', text: '上次已保存：' + state.lastExport + '（双击即可打开）' }));
  }
  var rows = [
    { label: '导出思维脑图（HTML 网页）', desc: '双击即开：脑图 + 层级表 + Mermaid 源码', kind: 'mindmap', filename: '思维脑图.html', build: buildMindMapHtml, preview: true },
    { label: '导出阅读清单（Markdown）', desc: '阅读路线 + 知识点 + 坑 + 自查题', kind: 'reading', filename: '阅读清单.md', build: buildReadingList, preview: false },
    { label: '导出完整报告（HTML）', desc: '10 个章节的独立网页，可直接双击打开', kind: 'report', filename: '工程脑图报告.html', build: buildReportHtml, preview: true }
  ];
  for (var i = 0; i < rows.length; i++) {
    (function (row) {
      var button = el('button', { type: 'button', class: 'btn block', text: row.label, style: 'margin-bottom:4px;text-align:left' });
      button.addEventListener('click', function () { doExport(row.filename, row.build(), row.kind); });
      var wrap = el('div', { style: 'margin-bottom:10px' });
      wrap.appendChild(button);
      if (row.preview) {
        var openBtn = el('button', { type: 'button', class: 'btn small', text: '在应用内预览（不写盘）', style: 'margin-bottom:4px' });
        openBtn.addEventListener('click', function () { openPreview(row); });
        wrap.appendChild(openBtn);
      }
      wrap.appendChild(el('p', { class: 'status', style: 'margin:4px 0 0 2px', text: row.desc }));
      body.appendChild(wrap);
    })(rows[i]);
  }
  openModal('导出', body, [{ label: '关闭', onClick: closeModal }]);
}

function openPreview(row) {
  var body = el('div');
  body.appendChild(el('p', { class: 'status', text: '下面是导出文件在应用内的预览，不写盘。确认没问题点「下载文件」即可存成 ' + row.filename + '。' }));
  var frame = el('iframe', { class: 'preview-frame', title: row.label, sandbox: 'allow-same-origin' });
  body.appendChild(frame);
  frame.srcdoc = row.build();
  openModal('预览：' + row.label, body, [
    { label: '下载文件', primary: true, onClick: function () { doExport(row.filename, row.build(), row.kind); } },
    { label: '关闭', onClick: closeModal }
  ]);
}

function doExport(filename, content, kind) {
  api('/api/export', { filename: filename, content: content, kind: kind }).then(function (data) {
    var link = document.createElement('a');
    link.href = data.downloadUrl;
    link.download = data.downloadName || data.file;
    document.body.appendChild(link);
    link.click();
    link.remove();
    state.lastExport = data.dataPath || '';
    var message = '已导出 ' + (data.downloadName || data.file);
    if (data.savedPath) message += '，已保存到 ' + data.savedPath;
    message += '；应用数据目录副本：' + (data.dataPath || '');
    toast(message);
    closeModal();
    openExportMenu();
  }).catch(function (error) { toast(error.message, true); });
}
function buildReportHtml() {
  var analysis = state.analysis;
  var tmp = document.createElement('div');
  renderMindMap(tmp);
  var svgNode = tmp.querySelector('svg.map');
  if (svgNode) svgNode.removeAttribute('style');
  var svg = tmp.innerHTML;
  var out = [];
  out.push('<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8" />');
  out.push('<title>' + esc(analysis.project.name) + ' · 工程思维脑图</title>');
  out.push('<style>body{margin:0;font-family:ui-sans-serif,system-ui,"Segoe UI",Helvetica,Arial,sans-serif;color:#171717;background:#fff;line-height:1.6}main{max-width:1080px;margin:0 auto;padding:32px 24px 64px}h1{font-size:24px;margin:0 0 6px}h2{font-size:18px;margin:32px 0 8px;padding-bottom:6px;border-bottom:1px solid #e6e6e6}h3{font-size:15px;margin:0 0 6px}.lead{color:#666;margin:0 0 16px}.card{border:1px solid #e6e6e6;border-radius:12px;padding:16px;margin:0 0 12px}.card p{margin:0 0 6px;color:#444;font-size:14px}table{width:100%;border-collapse:collapse;font-size:13px}th,td{text-align:left;padding:8px 10px;border-bottom:1px solid #eee;vertical-align:top}th{background:#fafafa;color:#666;font-weight:500;font-size:12px}.tw{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:12px}pre{background:#fafafa;border:1px solid #eee;border-radius:8px;padding:10px 12px;overflow:auto;font-size:12px}.step{border-left:2px solid #e6e6e6;padding:0 0 14px 16px;margin-left:8px}.step h3{margin:0}.accept{background:#fafafa;border-radius:8px;padding:8px 10px;font-size:12px;color:#666}svg.map{max-width:100%;height:auto;border:1px solid #e6e6e6;border-radius:12px}svg.map text{font-family:inherit;font-size:12px;fill:#171717}svg.map .edge{fill:none;stroke:#bbb;stroke-width:1.2}svg.map .node rect{fill:#fff;stroke:#ddd;rx:8}svg.map .node .sub{fill:#666;font-size:11px}svg.map .node .label{font-weight:500}.meta{color:#999}</style></head><body><main>');
  out.push('<h1>' + esc(analysis.project.name) + '：一张脑图看懂这个工程怎么咬合</h1>');
  out.push('<p class="lead">工程目录：' + esc(analysis.project.path) + '　|　文件 ' + analysis.project.fileCount + ' 个　|　类型 ' + analysis.model.types.length + ' 个　|　方法 ' + analysis.model.methods.length + ' 个　|　生成于 ' + esc(analysis.project.generatedAt) + '</p>');
  out.push('<h2>一、整体思维脑图</h2>' + svg);
  out.push('<h2>二、层级是怎么咬合的</h2><table><thead><tr><th>层</th><th>职责</th><th>文件</th><th>类型</th><th>调用下层</th></tr></thead><tbody>');
  for (var i = 0; i < analysis.model.layers.length; i++) {
    var layer = analysis.model.layers[i];
    out.push('<tr><td>' + esc(layer.name) + '</td><td>' + esc(layer.purpose || '') + '</td><td>' + esc(layer.files.join('、')) + '</td><td>' +
      esc(analysis.model.types.filter(function (t) { return layer.typeIds.indexOf(t.id) >= 0; }).map(function (t) { return t.name; }).join('、')) +
      '</td><td>' + esc(layer.dependsOn.join('、') || '—') + '</td></tr>');
  }
  out.push('</tbody></table>');
  out.push('<h2>三、关键数据结构与字段</h2><div class="tw">');
  var types = analysis.model.types.filter(function (t) { return t.fields.length; });
  for (var t = 0; t < types.length; t++) {
    out.push('<div class="card"><h3>' + esc(types[t].name) + '（' + esc(types[t].kind) + '）</h3><p>' + esc(types[t].summary || '') + '</p><p class="meta">' + esc(types[t].file) + ' 第 ' + types[t].line + ' 行</p><pre>' +
      esc(types[t].fields.map(function (f) { return f.name + ' : ' + (f.type || '?'); }).join('\n')) + '</pre></div>');
  }
  out.push('</div>');
  out.push('<h2>四、一条数据走完全程的调用链</h2>');
  for (var c = 0; c < analysis.model.chain.length; c++) {
    out.push('<div class="step"><h3>' + esc(analysis.model.chain[c].ownerName + '.' + analysis.model.chain[c].name + '()') + '</h3>' +
      '<p class="meta">' + esc(analysis.model.chain[c].file + ' 第 ' + analysis.model.chain[c].line + ' 行') + '</p>' +
      '<p>' + esc(analysis.model.chain[c].summary || '') + '</p></div>');
  }
  out.push('<h2>五、成员速查表</h2><table><thead><tr><th>名称</th><th>种类</th><th>层</th><th>位置</th></tr></thead><tbody>');
  for (var mt = 0; mt < analysis.model.types.length; mt++) {
    out.push('<tr><td>' + esc(analysis.model.types[mt].name) + '</td><td>' + esc(analysis.model.types[mt].kind) + '</td><td>' + esc(analysis.model.types[mt].layer || '') + '</td><td>' + esc(analysis.model.types[mt].file + ':' + analysis.model.types[mt].line) + '</td></tr>');
    for (var mm = 0; mm < analysis.model.types[mt].methods.length; mm++) {
      var method = analysis.model.types[mt].methods[mm];
      out.push('<tr><td>' + esc(analysis.model.types[mt].name + '.' + method.name + '()') + '</td><td>方法</td><td>' + esc(method.layer || '') + '</td><td>' + esc(method.file + ':' + method.line) + '</td></tr>');
    }
  }
  out.push('</tbody></table>');
  out.push('<h2>六、新手怎么读这个工程</h2>');
  for (var r = 0; r < analysis.route.length; r++) {
    var step = analysis.route[r];
    out.push('<div class="step"><h3>第 ' + step.step + ' 步 · ' + esc(step.title) + '</h3><p>' + esc(step.goal) + '</p><ul>');
    for (var s = 0; s < step.steps.length; s++) out.push('<li>' + esc(step.steps[s]) + '</li>');
    out.push('</ul><div class="accept">验收标准：' + esc(step.acceptance) + '</div></div>');
  }
  out.push('<h2>七、读懂这个工程要拿下的 8 个知识点</h2><div class="tw">');
  for (var k = 0; k < analysis.concepts.length; k++) {
    out.push('<div class="card"><h3>' + esc(analysis.concepts[k].title) + '</h3><p>' + esc(analysis.concepts[k].body) + '</p>' +
      (analysis.concepts[k].evidence.length ? '<pre><span class="meta">' + esc(analysis.concepts[k].evidence[0].file + ' 第 ' + analysis.concepts[k].evidence[0].line + ' 行') + '</span>\n' + esc(analysis.concepts[k].evidence[0].text) + '</pre>' : '') + '</div>');
  }
  out.push('</div>');
  out.push('<h2>八、四个最容易踩的坑</h2>');
  for (var p = 0; p < analysis.pitfalls.length; p++) {
    out.push('<div class="card"><h3>坑 ' + (p + 1) + ' · ' + esc(analysis.pitfalls[p].title) + '</h3><p>' + esc(analysis.pitfalls[p].body) + '</p><p>正确做法：' + esc(analysis.pitfalls[p].fix) + '</p></div>');
  }
  out.push('<h2>九、代码现场：真实源码证据</h2>');
  for (var e = 0; e < analysis.evidence.length; e++) {
    out.push('<div class="card"><h3>' + esc(analysis.evidence[e].title) + '</h3><p class="meta">' + esc(analysis.evidence[e].file + ' 第 ' + analysis.evidence[e].line + ' 行') + '</p><pre>' + esc(analysis.evidence[e].snippet) + '</pre></div>');
  }
  out.push('<h2>十、读完这张图，你能回答这 8 个问题吗</h2><ol>');
  for (var q = 0; q < analysis.quiz.length; q++) {
    out.push('<li><strong>' + esc(analysis.quiz[q].q) + '</strong><div class="accept">答案：' + esc(analysis.quiz[q].a) + '</div></li>');
  }
  out.push('</ol></main></body></html>');
  return out.join('\n');
}

function loadSettings() {
  return api('/api/settings').then(function (data) {
    state.settings = {
      teachWriteEnabled: Boolean(data.teachWriteEnabled),
      exportToDownloads: Boolean(data.exportToDownloads)
    };
    renderTeachNotice();
    return state.settings;
  }).catch(function () { return state.settings; });
}

function setTeachSwitch(enabled) {
  return api('/api/settings', { teachWriteEnabled: enabled }).then(function (data) {
    state.settings.teachWriteEnabled = Boolean(data.teachWriteEnabled);
    state.settings.exportToDownloads = Boolean(data.exportToDownloads);
    renderTeachNotice();
    toast(enabled ? '已开启写回源文件' : '已关闭写回源文件');
  }).catch(function (error) { toast(error.message, true); });
}

function renderTeachNotice() {
  var box = $('teach-write-box');
  if (!box) return;
  box.innerHTML = '';
  if (state.settings.teachWriteEnabled) {
    box.appendChild(el('p', { style: 'margin:0 0 6px', text: '写回源文件已开启：确认预览后会直接修改工程里的源文件，写入前自动备份，可一键回滚。' }));
    var off = el('button', { type: 'button', class: 'btn small', text: '关闭写回' });
    off.addEventListener('click', function () { setTeachSwitch(false); });
    box.appendChild(off);
  } else {
    box.appendChild(el('p', { style: 'margin:0 0 6px', text: '写回源文件默认关闭。开启后才会修改你工程里的源文件；也可设置环境变量 MINDMAP_TEACH_WRITE=1 后重启客户端。' }));
    var on = el('button', { type: 'button', class: 'btn small', text: '开启写回' });
    on.addEventListener('click', function () { setTeachSwitch(true); });
    box.appendChild(on);
  }
}

function previewTeaching() {
  var path = $('input-path').value.trim();
  if (!path) { toast('请先填写工程目录', true); return; }
  setStatus('正在生成教学注释…', true);
  api('/api/teach/preview', { path: path, options: state.teachOptions }).then(function (data) {
    setStatus('已生成预览', false);
    var body = el('div');
    body.appendChild(el('p', { class: 'status', text: '将写入 ' + data.totals.files + ' 个文件，共 ' + data.totals.blocks + ' 段注释、约 ' + data.totals.addedLines + ' 行。写入前会自动把原文件备份到 Mini App 数据目录，可一键回滚。' }));
    for (var i = 0; i < data.files.length; i++) {
      (function (file) {
        var card = el('div', { class: 'card' });
        card.appendChild(el('h3', { text: file.file + '（' + file.blocks + ' 段 / +' + file.addedLines + ' 行）' }));
        if (file.header && file.header.length) card.appendChild(el('pre', { class: 'code' }, esc(file.header.join('\n'))));
        for (var s = 0; s < file.samples.length; s++) {
          card.appendChild(el('div', { class: 'status', text: '插入到第 ' + file.samples[s].line + ' 行上方 —— ' + file.samples[s].label }));
          card.appendChild(el('pre', { class: 'code' }, esc(file.samples[s].lines.join('\n'))));
        }
        body.appendChild(card);
      })(data.files[i]);
    }
    var actions = [{ label: '取消', onClick: closeModal }];
    if (data.totals.blocks) {
      actions.push({ label: '确认写入源文件', primary: true, onClick: function () { closeModal(); applyTeaching(path); } });
    }
    openModal('教学注释预览', body, actions);
  }).catch(function (error) {
    setStatus('预览失败', false);
    toast(error.message, true);
  });
}

function applyTeaching(path) {
  setStatus('正在写入教学注释…', true);
  api('/api/teach/apply', { path: path, options: state.teachOptions, confirm: true }).then(function (data) {
    setStatus('写入完成', false);
    state.lastBackupId = data.backupId || '';
    var message = '已写入 ' + data.changed.length + ' 个文件';
    if (state.lastBackupId) message += '（备份编号 ' + state.lastBackupId + '）';
    toast(message);
    var body = el('div');
    body.appendChild(el('p', { text: message }));
    var list = el('ul');
    for (var i = 0; i < data.changed.length; i++) {
      list.appendChild(el('li', { text: data.changed[i].file + '：新增 ' + data.changed[i].addedLines + ' 段注释，文件现在 ' + data.changed[i].lines + ' 行' }));
    }
    body.appendChild(list);
    var actions = [{ label: '重新生成脑图', onClick: function () { closeModal(); analyze(path, true); } }];
    if (state.lastBackupId) actions.push({ label: '回滚这次修改', primary: true, onClick: function () { closeModal(); undoTeaching(path); } });
    openModal('教学注释已写入', body, actions);
  }).catch(function (error) {
    setStatus('写入失败', false);
    if (error.code === 'TEACH_WRITE_DISABLED') { renderTeachNotice(); }
    toast(error.message, true);
  });
}

function undoTeaching(path) {
  if (!state.lastBackupId) { toast('没有可回滚的记录', true); return; }
  api('/api/teach/undo', { backupId: state.lastBackupId }).then(function (data) {
    toast('已回滚 ' + data.restored.length + ' 个文件');
    analyze(path, true);
  }).catch(function (error) { toast(error.message, true); });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
