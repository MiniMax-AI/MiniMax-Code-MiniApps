'use strict';

const state = {
  roots: [],
  files: [],
  profiles: [],
  jobs: [],
  engine: null,
  settings: {},
  selected: new Set(),
  activeProfileId: null,
  search: '',
  collapsed: new Set(),
  compare: null,
};

const cmp = {
  images: {},
  offscreen: {},
  frames: {},
  metrics: {},
  ssim: {},
  target: null,
  ai: null,
  view: { zoom: 1, cx: 0.5, cy: 0.5, panX: 0, panY: 0 },
  roi: null,
  roiMode: false,
};

const $ = (id) => document.getElementById(id);
const VARIANTS = [
  { key: 'reference', canvas: 'cv-reference' },
  { key: 'sharp', canvas: 'cv-sharp' },
  { key: 'ai', canvas: 'cv-ai' },
];

// ------------------------------------------------------------------ api
async function api(path, options = {}) {
  const res = await fetch(path, {
    method: options.method || 'GET',
    headers: options.body ? { 'content-type': 'application/json' } : undefined,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { error: text }; }
  if (!res.ok) throw new Error((data && data.error) || ('HTTP ' + res.status));
  return data;
}

function toast(message, kind = '') {
  const host = $('toastHost');
  const node = document.createElement('div');
  node.className = 'toast ' + kind;
  node.textContent = message;
  host.appendChild(node);
  setTimeout(() => node.remove(), 5200);
}

// ------------------------------------------------------------- profiles
function activeProfile() {
  return state.profiles.find((p) => p.id === state.activeProfileId) || state.profiles[0] || null;
}

function profileFormValues() {
  return {
    target: document.querySelector('#targetSeg button[aria-checked="true"]')?.dataset.value || '1080p',
    channel: $('channel').value,
    aiModel: $('aiModel').value,
    aiScale: $('aiScale').value,
    fastAlgo: $('fastAlgo').value,
    sharpen: {
      radius: Number($('sharpenRadius').value) || 0,
      amount: Number($('sharpenAmount').value) || 0,
      threshold: 0,
    },
    container: $('container').value,
    videoCodec: $('videoCodec').value,
    crf: Number($('crf').value) || 18,
    preset: $('preset').value,
    outputRoot: $('outputRoot').value.trim(),
    autoFallback: $('autoFallback').checked,
    keep: {
      fps: true,
      audio: $('keepAudio').checked,
      metadata: $('keepMetadata').checked,
      subtitles: $('keepSubtitles').checked,
    },
  };
}

function fillProfileForm(profile) {
  if (!profile) return;
  $('profileName').value = profile.name || '';
  document.querySelectorAll('#targetSeg button').forEach((b) => {
    b.setAttribute('aria-checked', String(b.dataset.value === profile.target));
  });
  $('channel').value = profile.channel || 'both';
  $('aiModel').value = profile.aiModel || 'realesr-animevideov3';
  $('aiScale').value = String(profile.aiScale || 'auto');
  $('fastAlgo').value = profile.fastAlgo || 'lanczos';
  $('sharpenRadius').value = profile.sharpen?.radius ?? 5;
  $('sharpenAmount').value = profile.sharpen?.amount ?? 1;
  $('container').value = profile.container || 'mp4';
  $('videoCodec').value = profile.videoCodec || 'libx264';
  $('preset').value = profile.preset || 'medium';
  $('crf').value = profile.crf ?? 18;
  $('crfValue').textContent = String(profile.crf ?? 18);
  $('outputRoot').value = profile.outputRoot || '';
  $('autoFallback').checked = profile.autoFallback !== false;
  $('keepAudio').checked = profile.keep?.audio !== false;
  $('keepMetadata').checked = profile.keep?.metadata !== false;
  $('keepSubtitles').checked = profile.keep?.subtitles === true;
  renderAiModels();
}

function renderProfileSelect() {
  const select = $('profileSelect');
  select.innerHTML = '';
  for (const profile of state.profiles) {
    const option = document.createElement('option');
    option.value = profile.id;
    option.textContent = profile.name;
    select.appendChild(option);
  }
  if (state.activeProfileId) select.value = state.activeProfileId;
}

function renderAiModels() {
  const select = $('aiModel');
  const current = select.value;
  const available = state.engine?.models?.length ? state.engine.models : ['realesr-animevideov3'];
  select.innerHTML = '';
  for (const model of available) {
    const option = document.createElement('option');
    option.value = model;
    option.textContent = model;
    select.appendChild(option);
  }
  if (available.includes(current)) select.value = current;
  const hint = $('aiEngineHint');
  if (state.engine?.available) {
    hint.textContent = state.engine.source === 'external' ? '外部引擎目录' : '随应用内置';
  } else {
    hint.textContent = 'AI 引擎不可用，仅传统通道可执行';
  }
  const dirHint = $('engineDirHint');
  if (dirHint) {
    const source = state.engine?.source === 'external' ? '外部引擎目录' : '随应用内置';
    const models = (state.engine?.models || []).join('、') || '无';
    dirHint.textContent = state.engine?.available
      ? source + ' · 可用模型：' + models
      : 'AI 引擎不可用，仅传统通道可执行';
  }
}

// ------------------------------------------------------------ file tree
function visibleFiles() {
  const q = state.search.trim().toLowerCase();
  if (!q) return state.files;
  return state.files.filter((f) => f.name.toLowerCase().includes(q) || f.relPath.toLowerCase().includes(q));
}

function renderTree() {
  const host = $('fileTree');
  host.innerHTML = '';
  const files = visibleFiles();
  if (!files.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = state.files.length ? '没有匹配的文件' : '暂无素材，点右上角「重新扫描素材」。';
    host.appendChild(empty);
    updateSelectionUi();
    return;
  }

  for (const root of state.roots) {
    const rootFiles = files.filter((f) => f.rootId === root.id);
    if (!rootFiles.length) continue;
    const groups = new Map();
    for (const file of rootFiles) {
      const dir = file.relPath.includes('/') || file.relPath.includes('\\')
        ? file.relPath.slice(0, Math.max(file.relPath.lastIndexOf('/'), file.relPath.lastIndexOf('\\')))
        : '(根目录)';
      if (!groups.has(dir)) groups.set(dir, []);
      groups.get(dir).push(file);
    }

    const group = document.createElement('div');
    group.className = 'tree-group';
    const key = root.id + '::' + [...groups.keys()].sort().join('|');
    if (!state.collapsed.has(key)) group.classList.add('open');

    const head = document.createElement('div');
    head.className = 'tree-dir';
    head.setAttribute('role', 'treeitem');
    head.tabIndex = 0;
    head.innerHTML = '<svg class="caret" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M3 1.5 L7 5 L3 8.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    const title = document.createElement('span');
    title.textContent = root.label + ' / ' + ([...groups.keys()].length === 1 ? [...groups.keys()][0] : `${groups.size} 个目录`);
    head.appendChild(title);
    const count = document.createElement('span');
    count.className = 'count';
    count.textContent = String(rootFiles.length);
    head.appendChild(count);
    head.addEventListener('click', () => {
      if (state.collapsed.has(key)) state.collapsed.delete(key); else state.collapsed.add(key);
      renderTree();
    });
    group.appendChild(head);

    const list = document.createElement('div');
    list.className = 'tree-files';
    for (const [dir, dirFiles] of groups) {
      if (groups.size > 1) {
        const sub = document.createElement('div');
        sub.className = 'tree-dir';
        sub.textContent = dir;
        list.appendChild(sub);
      }
      for (const file of dirFiles) list.appendChild(renderFileRow(file));
    }
    group.appendChild(list);
    host.appendChild(group);
  }
  updateSelectionUi();
}

function renderFileRow(file) {
  const row = document.createElement('label');
  row.className = 'tree-file';
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.checked = state.selected.has(file.id);
  box.addEventListener('change', () => {
    if (box.checked) state.selected.add(file.id); else state.selected.delete(file.id);
    updateSelectionUi();
    renderCompareFileOptions();
  });
  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = file.name;
  name.title = file.path;
  row.appendChild(box);
  row.appendChild(name);
  const meta = document.createElement('span');
  meta.className = 'meta';
  const m = file.meta;
  meta.textContent = m && !m.error
    ? `${m.displayWidth}×${m.displayHeight} · ${Math.round(m.duration)}s`
    : `${(file.size / 1048576).toFixed(1)}MB`;
  row.appendChild(meta);
  return row;
}

function updateSelectionUi() {
  const count = state.selected.size;
  $('selCount').textContent = `已选 ${count} 个`;
  $('btnStart').disabled = count === 0;
}

function renderRoots() {
  const host = $('rootList');
  host.innerHTML = '';
  for (const root of state.roots) {
    const row = document.createElement('div');
    row.className = 'root-item';
    const icon = document.createElement('svg');
    icon.setAttribute('width', '14');
    icon.setAttribute('height', '14');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML = '<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4l2 2.5h9A1.5 1.5 0 0 1 21 9v8.5A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5z" fill="none" stroke="currentColor" stroke-width="1.6"/>';
    row.appendChild(icon);
    const text = document.createElement('div');
    const name = document.createElement('div');
    name.textContent = root.label;
    const path = document.createElement('div');
    path.className = 'path';
    path.textContent = root.path;
    path.title = root.path;
    text.appendChild(name);
    text.appendChild(path);
    row.appendChild(text);
    host.appendChild(row);
  }
}

// -------------------------------------------------------------- compare
function renderCompareFileOptions() {
  const select = $('cmpFile');
  const current = select.value;
  const selectedFiles = state.files.filter((f) => state.selected.has(f.id));
  const pool = selectedFiles.length ? selectedFiles : state.files;
  select.innerHTML = '';
  for (const file of pool.slice(0, 400)) {
    const option = document.createElement('option');
    option.value = file.id;
    option.textContent = file.relPath;
    select.appendChild(option);
  }
  if (current && pool.some((f) => f.id === current)) select.value = current;
  else if (pool.length) select.value = pool[0].id;
}

function drawAll() {
  for (const variant of VARIANTS) drawVariant(variant.key);
}

function drawVariant(key) {
  const entry = VARIANTS.find((item) => item.key === key);
  if (!entry) return;
  const canvas = $(entry.canvas);
  const wrap = canvas.parentElement;
  const ctx = canvas.getContext('2d');
  const rect = wrap.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(rect.width * dpr));
  const h = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  ctx.clearRect(0, 0, w, h);

  const img = cmp.images[key];
  if (!img) { wrap.classList.remove('filled'); return; }
  wrap.classList.add('filled');

  const fit = Math.min(w / img.width, h / img.height);
  const s = fit * cmp.view.zoom;
  const dw = img.width * s;
  const dh = img.height * s;
  const ox = w / 2 - cmp.view.cx * dw + cmp.view.panX * dpr;
  const oy = h / 2 - cmp.view.cy * dh + cmp.view.panY * dpr;

  ctx.imageSmoothingEnabled = cmp.view.zoom < 2.5;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, ox, oy, dw, dh);

  if (cmp.roi) {
    ctx.save();
    ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--mcode-accent').trim() || '#0094fc';
    ctx.lineWidth = 2 * dpr;
    ctx.setLineDash([6 * dpr, 4 * dpr]);
    ctx.strokeRect(ox + cmp.roi.x0 * s, oy + cmp.roi.y0 * s, (cmp.roi.x1 - cmp.roi.x0) * s, (cmp.roi.y1 - cmp.roi.y0) * s);
    ctx.restore();
  }
}

function viewportFor(wrap) {
  const canvas = wrap.querySelector('canvas');
  const dpr = window.devicePixelRatio || 1;
  const rect = wrap.getBoundingClientRect();
  const w = canvas.width;
  const h = canvas.height;
  const img = cmp.images[wrap.dataset.variant];
  if (!img) return null;
  const fit = Math.min(w / img.width, h / img.height);
  const s = fit * cmp.view.zoom;
  return {
    dpr, w, h, s,
    ox: w / 2 - cmp.view.cx * img.width * s + cmp.view.panX * dpr,
    oy: h / 2 - cmp.view.cy * img.height * s + cmp.view.panY * dpr,
    rect,
  };
}

// Applies a zoom level, optionally keeping the image point under the cursor fixed.
function applyZoom(next, anchor) {
  const clamped = Math.min(16, Math.max(1, next));
  if (Math.abs(clamped - cmp.view.zoom) < 0.0001) return;
  if (anchor) {
    const { px, py, ix, iy, vp, image } = anchor;
    const fit = Math.min(vp.w / image.width, vp.h / image.height);
    const s2 = fit * clamped;
    const dw2 = image.width * s2;
    const dh2 = image.height * s2;
    cmp.view.cx = (vp.w / 2 + cmp.view.panX * vp.dpr - px + ix * s2) / dw2;
    cmp.view.cy = (vp.h / 2 + cmp.view.panY * vp.dpr - py + iy * s2) / dh2;
  }
  cmp.view.zoom = clamped;
  $('cmpZoom').value = String(clamped);
  $('cmpZoomValue').textContent = clamped.toFixed(1) + '×';
  drawAll();
}

function zoomBy(factor) {
  const wrap = document.querySelector('.canvas-wrap[data-variant="reference"]');
  const vp = wrap ? viewportFor(wrap) : null;
  if (!vp) { applyZoom(cmp.view.zoom * factor); return; }
  const image = cmp.images.reference;
  const px = vp.w / 2;
  const py = vp.h / 2;
  applyZoom(cmp.view.zoom * factor, {
    px, py,
    ix: (px - vp.ox) / vp.s,
    iy: (py - vp.oy) / vp.s,
    vp, image,
  });
}

function setupCanvasInteraction() {
  for (const variant of VARIANTS) {
    const wrap = document.querySelector(`.canvas-wrap[data-variant="${variant.key}"]`);
    const canvas = $(variant.canvas);
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    let roiStart = null;

    wrap.addEventListener('wheel', (event) => {
      const vp = viewportFor(wrap);
      if (!vp) return;
      event.preventDefault();
      const px = (event.clientX - vp.rect.left) * vp.dpr;
      const py = (event.clientY - vp.rect.top) * vp.dpr;
      const ix = (px - vp.ox) / vp.s;
      const iy = (py - vp.oy) / vp.s;
      const factor = Math.exp(-event.deltaY * 0.002);
      applyZoom(cmp.view.zoom * factor, {
        px, py, ix, iy, vp, image: cmp.images[variant.key],
      });
    }, { passive: false });

    canvas.addEventListener('pointerdown', (event) => {
      const vp = viewportFor(wrap);
      if (!vp) return;
      // Start the gesture before capturing the pointer: setPointerCapture can
      // throw on a synthetic pointer event, which would abort the handler.
      if (cmp.roiMode) {
        roiStart = {
          x: (event.clientX - vp.rect.left) * vp.dpr,
          y: (event.clientY - vp.rect.top) * vp.dpr,
        };
      } else {
        dragging = true;
        wrap.classList.add('dragging');
        lastX = event.clientX;
        lastY = event.clientY;
      }
      try { canvas.setPointerCapture(event.pointerId); } catch { /* capture is optional */ }
    });

    canvas.addEventListener('pointermove', (event) => {
      const vp = viewportFor(wrap);
      if (!vp) return;
      if (roiStart) {
        const x = (event.clientX - vp.rect.left) * vp.dpr;
        const y = (event.clientY - vp.rect.top) * vp.dpr;
        const x0 = Math.min(roiStart.x, x);
        const y0 = Math.min(roiStart.y, y);
        const x1 = Math.max(roiStart.x, x);
        const y1 = Math.max(roiStart.y, y);
        cmp.roi = {
          x0: Math.max(0, (x0 - vp.ox) / vp.s),
          y0: Math.max(0, (y0 - vp.oy) / vp.s),
          x1: Math.min(cmp.images[variant.key].width, (x1 - vp.ox) / vp.s),
          y1: Math.min(cmp.images[variant.key].height, (y1 - vp.oy) / vp.s),
        };
        drawAll();
      } else if (dragging) {
        cmp.view.panX += event.clientX - lastX;
        cmp.view.panY += event.clientY - lastY;
        lastX = event.clientX;
        lastY = event.clientY;
        drawAll();
      }
    });

    const endPointer = () => {
      dragging = false;
      roiStart = null;
      wrap.classList.remove('dragging');
      if (cmp.roi) { computeRoiMetrics(); }
    };
    canvas.addEventListener('pointerup', endPointer);
    canvas.addEventListener('pointercancel', endPointer);
  }
}

// Client-side pixel metrics, mirroring the Node implementation.
function analyzeRegion(ctx, width, height, roi) {
  const x0 = Math.max(0, Math.min(width - 2, Math.floor(roi?.x0 ?? 0)));
  const y0 = Math.max(0, Math.min(height - 2, Math.floor(roi?.y0 ?? 0)));
  const x1 = Math.max(x0 + 2, Math.min(width, Math.floor(roi?.x1 ?? width)));
  const y1 = Math.max(y0 + 2, Math.min(height, Math.floor(roi?.y1 ?? height)));
  const w = x1 - x0;
  const h = y1 - y0;
  if (w <= 1 || h <= 1) return null;

  const data = ctx.getImageData(x0, y0, w, h).data;
  const luma = new Float32Array(w * h);
  let sum = 0;
  let clipped = 0;
  for (let i = 0, p = 0; i < data.length; i += 4, p += 1) {
    const yv = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    luma[p] = yv;
    sum += yv;
    if (yv <= 1 || yv >= 254) clipped += 1;
  }

  let lapSum = 0;
  let detailSum = 0;
  let ringing = 0;
  const gradients = [];
  for (let y = 1; y < h - 1; y += 1) {
    for (let x = 1; x < w - 1; x += 1) {
      const i = y * w + x;
      const lap = 4 * luma[i] - luma[i - 1] - luma[i + 1] - luma[i - w] - luma[i + w];
      lapSum += Math.abs(lap);
      gradients.push(Math.abs(luma[i + 1] - luma[i - 1]) + Math.abs(luma[i + w] - luma[i - w]));
      const blur = (luma[i] * 4 + luma[i - 1] + luma[i + 1] + luma[i - w] + luma[i + w]
        + luma[i - 1 - w] + luma[i - 1 + w] + luma[i + 1 - w] + luma[i + 1 + w]) / 12;
      detailSum += Math.abs(luma[i] - blur);
      let min = Infinity;
      let max = -Infinity;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (dx === 0 && dy === 0) continue;
          const v = luma[(y + dy) * w + (x + dx)];
          if (v < min) min = v;
          if (v > max) max = v;
        }
      }
      if (max - min < 8) {
        const over = Math.max(luma[i] - max, min - luma[i]);
        if (over > 2) ringing += 1;
      }
    }
  }
  const samples = Math.max(1, (w - 2) * (h - 2));
  const edgeStrength = topGradientMean(gradients);
  const meanLuma = sum / (w * h);

  return {
    sharpness: lapSum / samples,
    detailRatio: detailSum / samples / (meanLuma + 1),
    ringingRatio: (ringing / samples) * 100,
    clippingRatio: (clipped / (w * h)) * 100,
    edgeStrength,
    meanLuma,
  };
}

const METRIC_ROWS = [
  { key: 'sharpness', label: '锐度（拉普拉斯能量）', better: 'higher', hint: '越高表示边缘越锐利' },
  { key: 'detailRatio', label: '高频细节占比', better: 'higher', hint: '真实纹理的能量占比，锐化通常拉高的是噪声' },
  { key: 'edgeStrength', label: '边缘强度（最强 10% 梯度）', better: 'higher', hint: '结构化边缘的强度' },
  { key: 'ringingRatio', label: '振铃 / 过冲率 %', better: 'lower', hint: '单纯锐化在字幕与轮廓周围产生的白边光晕' },
  { key: 'clippingRatio', label: '高光剪切率 %', better: 'lower', hint: '字幕笔画被推到纯白/纯黑导致的细节丢失' },
];

function computeRoiMetrics() {
  const body = $('metricBody');
  body.innerHTML = '';
  const width = cmp.target?.width || 0;
  const height = cmp.target?.height || 0;
  if (!width) return;

  const values = {};
  for (const variant of VARIANTS) {
    const off = cmp.offscreen[variant.key];
    if (!off) continue;
    values[variant.key] = analyzeRegion(off.ctx, width, height, cmp.roi);
  }

  for (const row of METRIC_ROWS) {
    const tr = document.createElement('tr');
    const th = document.createElement('th');
    th.scope = 'row';
    th.textContent = row.label;
    tr.appendChild(th);
    const nums = [];
    for (const variant of VARIANTS) {
      const td = document.createElement('td');
      td.className = 'num';
      const metric = values[variant.key];
      if (!metric) {
        td.textContent = '—';
      } else {
        const v = metric[row.key];
        td.textContent = row.key === 'ringingRatio' || row.key === 'clippingRatio'
          ? v.toFixed(3) + '%'
          : v.toFixed(3);
        nums.push({ key: variant.key, v });
      }
      tr.appendChild(td);
    }
    if (nums.length === 3) {
      const sorted = [...nums].sort((a, b) => (row.better === 'higher' ? b.v - a.v : a.v - b.v));
      const best = sorted[0].key;
      const worst = sorted[2].key;
      tr.children[1 + VARIANTS.findIndex((v) => v.key === best)].classList.add('best');
      tr.children[1 + VARIANTS.findIndex((v) => v.key === worst)].classList.add('worst');
    }
    const hint = document.createElement('td');
    hint.className = 'muted small';
    hint.textContent = row.hint;
    tr.appendChild(hint);
    body.appendChild(tr);
  }

  const ssimRow = document.createElement('tr');
  const ssimHead = document.createElement('th');
  ssimHead.scope = 'row';
  ssimHead.textContent = '与原始一致性 SSIM';
  ssimRow.appendChild(ssimHead);
  for (const variant of VARIANTS) {
    const td = document.createElement('td');
    td.className = 'num';
    const value = cmp.ssim[variant.key];
    td.textContent = value === null || value === undefined ? '—' : value.toFixed(4);
    ssimRow.appendChild(td);
  }
  const ssimHint = document.createElement('td');
  ssimHint.className = 'muted small';
  ssimHint.textContent = '越接近 1 越贴近原片；AI 超分偏离更大属正常（它是重建而非还原）';
  ssimRow.appendChild(ssimHint);
  body.appendChild(ssimRow);

  $('roiHint').textContent = cmp.roi
    ? `区域 ${Math.round(cmp.roi.x1 - cmp.roi.x0)}×${Math.round(cmp.roi.y1 - cmp.roi.y0)} 像素`
    : '整幅画面';
}

async function loadCompareImages(result) {
  cmp.target = result.target;
  cmp.frames = result.frames;
  cmp.ssim = result.ssim || {};
  cmp.ai = result.ai;
  cmp.roi = null;
  cmp.images = {};
  cmp.offscreen = {};

  for (const variant of VARIANTS) {
    const frame = result.frames[variant.key];
    if (!frame) continue;
    const img = new Image();
    img.src = '/api/frame/' + frame.key;
    await img.decode().catch(() => {});
    cmp.images[variant.key] = img;
    const off = document.createElement('canvas');
    off.width = result.target.width;
    off.height = result.target.height;
    const octx = off.getContext('2d', { willReadFrequently: true });
    octx.drawImage(img, 0, 0);
    cmp.offscreen[variant.key] = { canvas: off, ctx: octx };
  }

  document.querySelector('.cmp-grid').style.setProperty(
    '--cmp-aspect', result.target.width + ' / ' + result.target.height,
  );
  $('cmpRefMeta').textContent = `${result.target.width}×${result.target.height}`;
  $('cmpSharpMeta').textContent = `${result.target.width}×${result.target.height}`;
  $('cmpAiMeta').textContent = result.ai?.available
    ? `${result.target.width}×${result.target.height} · ${result.ai.model} ${result.ai.scale}x`
    : '不可用';

  const verify = result.ai?.verification;
  const hint = $('verifyHint');
  if (result.ai?.available) {
    if (verify?.ok) {
      hint.textContent = `AI 输出已通过完整性校验（SSIM ${verify.ssim?.toFixed(4)}，块差 ${verify.blockDiff}），与插值参考逐块对齐。`;
    } else {
      hint.textContent = `⚠ AI 输出未通过完整性校验（SSIM ${verify?.ssim ?? 'n/a'}，块差 ${verify?.blockDiff ?? 'n/a'}），该模型在当前显卡驱动下可能产生错位色块，批处理时会被拦截并回退。`;
    }
  } else {
    hint.textContent = `⚠ AI 通道不可用：${verify?.reason || '未知原因'}。仅传统通道可用。`;
  }

  cmp.view = { zoom: 1, cx: 0.5, cy: 0.5, panX: 0, panY: 0 };
  $('cmpZoom').value = '1';
  $('cmpZoomValue').textContent = '1.0×';
  drawAll();
  computeRoiMetrics();
}

// ----------------------------------------------------------------- jobs
function renderJobs() {
  const host = $('jobList');
  host.innerHTML = '';
  if (!state.jobs.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = '还没有任务。在左侧勾选素材后点右上角「开始批处理」。';
    host.appendChild(empty);
    return;
  }
  for (const job of state.jobs) {
    const wrap = document.createElement('div');
    wrap.className = 'job';
    const head = document.createElement('div');
    head.className = 'job-head';
    const title = document.createElement('div');
    title.innerHTML = `<strong>${job.name}</strong> <span class="muted small">${new Date(job.createdAt).toLocaleString('zh-CN')}</span>`;
    const right = document.createElement('div');
    right.className = 'row-actions';
    const stateTag = document.createElement('span');
    stateTag.className = 'state state-' + job.status;
    stateTag.textContent = ({ queued: '排队中', running: '处理中', done: '已完成', failed: '有失败', cancelled: '已取消' })[job.status] || job.status;
    right.appendChild(stateTag);
    if (job.status === 'running' || job.status === 'queued') {
      const cancel = document.createElement('button');
      cancel.className = 'btn btn-sm btn-danger-ghost';
      cancel.textContent = '取消';
      cancel.addEventListener('click', async () => {
        try { await api('/api/jobs/' + job.id + '/cancel', { method: 'POST' }); } catch (e) { toast(e.message, 'err'); }
      });
      right.appendChild(cancel);
    }
    head.appendChild(title);
    head.appendChild(right);
    wrap.appendChild(head);

    const items = document.createElement('div');
    items.className = 'job-items';
    for (const item of job.items) {
      const row = document.createElement('div');
      row.className = 'job-item';
      const name = document.createElement('span');
      name.className = 'fname';
      name.textContent = item.name + (item.note ? ' · ' + item.note : '');
      name.title = item.outputs?.join('\n') || item.error || '';
      const bar = document.createElement('div');
      bar.className = 'bar';
      const fill = document.createElement('i');
      const progress = item.progress;
      const ratio = progress && progress.total ? progress.done / progress.total : (item.status === 'done' ? 1 : 0);
      fill.style.width = Math.round(Math.min(1, ratio) * 100) + '%';
      bar.appendChild(fill);
      const tag = document.createElement('span');
      tag.className = 'state state-' + (item.status === 'done' ? 'done' : item.status);
      tag.textContent = item.status === 'running'
        ? (progress?.phase === 'super' ? `超分 ${progress.done}/${progress.total}` : '处理中')
        : ({ queued: '排队', running: '处理中', done: '完成', failed: '失败', skipped: '跳过', cancelled: '取消' })[item.status] || item.status;
      row.appendChild(name);
      row.appendChild(bar);
      row.appendChild(tag);
      items.appendChild(row);
      if (item.error) {
        const err = document.createElement('div');
        err.className = 'muted small';
        err.textContent = item.error;
        items.appendChild(err);
      }
    }
    wrap.appendChild(items);
    host.appendChild(wrap);
  }
}

// -------------------------------------------------------------- history
async function renderHistory() {
  try {
    const data = await api('/api/history');
    const body = $('historyBody');
    body.innerHTML = '';
    const rows = (data.history || []).slice().reverse();
    $('historyEmpty').hidden = rows.length > 0;
    for (const record of rows) {
      const tr = document.createElement('tr');
      const cells = [
        new Date(record.createdAt).toLocaleString('zh-CN'),
        record.name,
        record.profile?.target || '—',
        record.profile?.channel || '—',
        `${record.profile?.aiModel || '—'}${record.profile?.aiScale && record.profile.aiScale !== 'auto' ? ' ' + record.profile.aiScale + 'x' : ''}`,
        String(record.items?.length || 0),
        record.status,
      ];
      cells.forEach((value, index) => {
        const td = document.createElement('td');
        td.textContent = value;
        if (index === 0 || index === 5) td.className = 'muted small';
        tr.appendChild(td);
      });
      tr.title = JSON.stringify(record.profile, null, 2);
      body.appendChild(tr);
    }
  } catch (error) {
    toast('读取处理记录失败：' + error.message, 'err');
  }
}

// ---------------------------------------------------------------- wiring
// Inserts or replaces a job exactly once. The SSE event for a new job can
// arrive before the POST response, so both paths must go through the same
// upsert or the job would be listed twice with a stale status.
function upsertJob(job) {
  const index = state.jobs.findIndex((item) => item.id === job.id);
  if (index < 0) {
    state.jobs.unshift(job);
    return;
  }
  state.jobs[index] = job;
  for (let i = state.jobs.length - 1; i >= 0; i -= 1) {
    if (i !== index && state.jobs[i].id === job.id) state.jobs.splice(i, 1);
  }
}

function switchTab(name) {
  document.querySelectorAll('.tab').forEach((tab) => {
    tab.setAttribute('aria-selected', String(tab.dataset.tab === name));
  });
  for (const key of ['plan', 'compare', 'jobs', 'history']) {
    $('panel-' + key).classList.toggle('hidden', key !== name);
  }
  if (name === 'compare') { renderCompareFileOptions(); drawAll(); }
  if (name === 'history') { void renderHistory(); }
}

async function loadBootstrap() {
  const data = await api('/api/bootstrap');
  state.roots = data.roots || [];
  state.files = data.files || [];
  state.profiles = data.profiles || [];
  state.jobs = data.jobs || [];
  state.engine = data.engine;
  state.settings = data.settings || {};
  const engineDirInput = $('externalEngineDir');
  if (engineDirInput) engineDirInput.value = state.settings.externalEngineDir || '';
  if (!state.activeProfileId && state.profiles.length) state.activeProfileId = state.profiles[0].id;
  renderRoots();
  renderProfileSelect();
  fillProfileForm(activeProfile());
  renderTree();
  renderJobs();
  renderCompareFileOptions();
  updateEngineChip();
  updateSelectionUi();
}

function updateEngineChip() {
  const chip = $('engineChip');
  const engine = state.engine;
  if (!engine) { chip.textContent = '引擎检测中…'; return; }
  if (engine.available) {
    chip.className = 'chip ok';
    chip.textContent = 'AI 引擎就绪 · ' + engine.models.length + ' 个模型';
  } else {
    chip.className = 'chip bad';
    chip.textContent = 'AI 引擎不可用';
  }
  renderAiModels();
}

function bind() {
  document.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('click', () => switchTab(tab.dataset.tab));
  });

  $('searchInput').addEventListener('input', (event) => {
    state.search = event.target.value;
    renderTree();
  });

  $('btnClear').addEventListener('click', () => {
    state.selected.clear();
    renderTree();
    renderCompareFileOptions();
  });

  $('btnScan').addEventListener('click', async () => {
    const button = $('btnScan');
    button.disabled = true;
    button.textContent = '扫描中…';
    $('scanState').textContent = '扫描中…';
    try {
      const data = await api('/api/scan', { method: 'POST' });
      state.files = data.files || [];
      $('scanState').textContent = `${state.files.length} 个视频`;
      renderTree();
      renderCompareFileOptions();
      toast(`扫描完成，发现 ${state.files.length} 个视频文件`, 'ok');
    } catch (error) {
      toast('扫描失败：' + error.message, 'err');
    } finally {
      button.disabled = false;
      button.textContent = '重新扫描素材';
      if ($('scanState').textContent === '扫描中…') $('scanState').textContent = '未扫描';
    }
  });

  $('btnApplyEngine').addEventListener('click', async () => {
    const button = $('btnApplyEngine');
    button.disabled = true;
    try {
      const dir = $('externalEngineDir').value.trim();
      const data = await api('/api/settings', { method: 'POST', body: { externalEngineDir: dir } });
      state.engine = data.engine;
      state.settings = data.settings || state.settings;
      updateEngineChip();
      const models = (data.engine?.models || []).join('、');
      toast(data.engine?.available
        ? '已应用：' + models
        : '该目录不可用，继续使用内置引擎', data.engine?.available ? '' : 'err');
    } catch (error) {
      toast('应用失败：' + error.message, 'err');
    } finally {
      button.disabled = false;
    }
  });

  $('profileSelect').addEventListener('change', (event) => {
    state.activeProfileId = event.target.value;
    fillProfileForm(activeProfile());
  });

  $('btnProfileSave').addEventListener('click', async () => {
    const profile = activeProfile() || {};
    const values = profileFormValues();
    const merged = {
      ...profile,
      ...values,
      id: profile.id,
      name: $('profileName').value.trim() || profile.name || '未命名方案',
    };
    try {
      const saved = await api('/api/profiles', { method: 'POST', body: { profile: merged } });
      state.activeProfileId = saved.profile.id;
      const index = state.profiles.findIndex((p) => p.id === saved.profile.id);
      if (index >= 0) state.profiles[index] = saved.profile; else state.profiles.push(saved.profile);
      renderProfileSelect();
      fillProfileForm(saved.profile);
      toast('方案已保存', 'ok');
    } catch (error) {
      toast('保存失败：' + error.message, 'err');
    }
  });

  $('btnProfileNew').addEventListener('click', async () => {
    const name = '新方案 ' + (state.profiles.length + 1);
    const created = await api('/api/profiles', { method: 'POST', body: { profile: { ...profileFormValues(), name } } });
    state.profiles.push(created.profile);
    state.activeProfileId = created.profile.id;
    renderProfileSelect();
    fillProfileForm(created.profile);
  });

  $('btnProfileDup').addEventListener('click', async () => {
    const current = activeProfile();
    if (!current) return;
    const created = await api('/api/profiles', {
      method: 'POST',
      body: { profile: { ...profileFormValues(), name: current.name + ' 副本', id: undefined } },
    });
    state.profiles.push(created.profile);
    state.activeProfileId = created.profile.id;
    renderProfileSelect();
    fillProfileForm(created.profile);
  });

  $('btnProfileDel').addEventListener('click', async () => {
    const current = activeProfile();
    if (!current) return;
    if (state.profiles.length <= 1) { toast('至少保留一个方案', 'err'); return; }
    await api('/api/profiles/' + current.id, { method: 'DELETE' });
    state.profiles = state.profiles.filter((p) => p.id !== current.id);
    state.activeProfileId = state.profiles[0].id;
    renderProfileSelect();
    fillProfileForm(activeProfile());
  });

  document.querySelectorAll('#targetSeg button').forEach((button) => {
    button.addEventListener('click', () => {
      document.querySelectorAll('#targetSeg button').forEach((b) => b.setAttribute('aria-checked', 'false'));
      button.setAttribute('aria-checked', 'true');
    });
  });

  $('crf').addEventListener('input', (event) => { $('crfValue').textContent = event.target.value; });

  $('btnStart').addEventListener('click', async () => {
    if (state.submitting) return;
    const fileIds = Array.from(state.selected);
    if (!fileIds.length) { toast('请先勾选要处理的视频', 'err'); return; }
    state.submitting = true;
    $('btnStart').disabled = true;
    const profile = { ...activeProfile(), ...profileFormValues(), name: $('profileName').value.trim() || activeProfile()?.name };
    try {
      const data = await api('/api/jobs', {
        method: 'POST',
        body: { fileIds, profile, outputRoot: $('outputRoot').value.trim() },
      });
      upsertJob(data.job);
      renderJobs();
      switchTab('jobs');
      toast(`已提交 ${fileIds.length} 个文件`, 'ok');
    } catch (error) {
      toast('提交失败：' + error.message, 'err');
    } finally {
      state.submitting = false;
      $('btnStart').disabled = state.selected.size === 0;
    }
  });

  $('btnCompare').addEventListener('click', async () => {
    const fileId = $('cmpFile').value;
    if (!fileId) { toast('没有可对比的视频', 'err'); return; }
    const button = $('btnCompare');
    button.disabled = true;
    button.textContent = '生成中…';
    $('cmpStatus').textContent = '正在提取同帧并跑两条通道，AI 超分需要一点时间…';
    try {
      const result = await api('/api/compare', {
        method: 'POST',
        body: { fileId, t: Number($('cmpTime').value) || 0, profile: profileFormValues() },
      });
      await loadCompareImages(result);
      $('cmpStatus').textContent = `${result.file.name} · 第 ${result.timestamp.toFixed(2)} 秒 · 目标 ${result.target.width}×${result.target.height}`;
    } catch (error) {
      $('cmpStatus').textContent = '对比失败：' + error.message;
      toast('对比失败：' + error.message, 'err');
    } finally {
      button.disabled = false;
      button.textContent = '生成对比';
    }
  });

  $('cmpZoom').addEventListener('input', (event) => {
    cmp.view.zoom = Number(event.target.value);
    $('cmpZoomValue').textContent = cmp.view.zoom.toFixed(1) + '×';
    drawAll();
  });

  $('btnZoomIn').addEventListener('click', () => zoomBy(1.5));
  $('btnZoomOut').addEventListener('click', () => zoomBy(1 / 1.5));
  $('btnZoomFit').addEventListener('click', () => {
    cmp.view.zoom = 1;
    cmp.view.cx = 0.5;
    cmp.view.cy = 0.5;
    cmp.view.panX = 0;
    cmp.view.panY = 0;
    $('cmpZoom').value = '1';
    $('cmpZoomValue').textContent = '1.0×';
    drawAll();
  });

  $('btnRoi').addEventListener('click', () => {
    cmp.roiMode = !cmp.roiMode;
    $('btnRoi').setAttribute('aria-pressed', String(cmp.roiMode));
    document.querySelectorAll('.canvas-wrap').forEach((wrap) => wrap.classList.toggle('roi-mode', cmp.roiMode));
  });

  $('btnRoiReset').addEventListener('click', () => {
    cmp.roi = null;
    drawAll();
    computeRoiMetrics();
  });

  $('btnExport').addEventListener('click', async () => {
    const data = await api('/api/history');
    const blob = new Blob([JSON.stringify(data.history || [], null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = '超分处理记录-' + new Date().toISOString().slice(0, 10) + '.json';
    link.click();
    URL.revokeObjectURL(url);
  });

  window.addEventListener('resize', () => drawAll());
}

function connectEvents() {
  const source = new EventSource('/api/events');
  source.addEventListener('update', (event) => {
    let payload;
    try { payload = JSON.parse(event.data); } catch { return; }
    if (payload.type === 'job') {
      upsertJob(payload.job);
      renderJobs();
    }
    if (payload.type === 'files' || payload.type === 'scan') {
      api('/api/files').then((data) => {
        state.files = data.files || [];
        $('scanState').textContent = `${state.files.length} 个视频`;
        renderTree();
      }).catch(() => {});
    }
    if (payload.type === 'probe' && payload.meta) {
      const file = state.files.find((f) => f.id === payload.id);
      if (file) { file.meta = payload.meta; renderTree(); }
    }
    if (payload.type === 'history') { void renderHistory(); }
  });
  source.onerror = () => { /* the host may restart the board; reconnect is automatic */ };
}

bind();
setupCanvasInteraction();
loadBootstrap().then(() => {
  $('scanState').textContent = state.files.length ? `${state.files.length} 个视频` : '未扫描';
}).catch((error) => {
  toast('初始化失败：' + error.message, 'err');
});
connectEvents();

// Histogram estimate of the mean gradient over the strongest 10% of pixels.
function topGradientMean(gradients) {
  const bins = new Uint32Array(512);
  let count = 0;
  for (let i = 0; i < gradients.length; i += 1) {
    const value = gradients[i];
    if (value <= 0) continue;
    bins[Math.min(511, Math.round(value))] += 1;
    count += 1;
  }
  if (!count) return 0;
  const topCount = Math.max(1, Math.floor(count * 0.1));
  let acc = 0;
  let threshold = 0;
  for (let b = bins.length - 1; b >= 0; b -= 1) {
    acc += bins[b];
    if (acc >= topCount) { threshold = b; break; }
  }
  let sum = 0;
  let picked = 0;
  for (let b = threshold; b < bins.length; b += 1) {
    sum += b * bins[b];
    picked += bins[b];
  }
  return picked ? sum / picked : 0;
}
