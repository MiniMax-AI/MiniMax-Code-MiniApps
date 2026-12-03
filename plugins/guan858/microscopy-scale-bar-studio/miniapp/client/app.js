/**
 * Scale Bar Studio - Client.
 *
 * The page owns presentation and interaction only. Every filesystem read and
 * write goes through the Mini App Node service.
 */

const API_BASE = window.location.pathname.replace(/[^/]*$/, '');

const state = {
  folder: '',
  recursive: false,
  consent: { readMetadata: false, writeFiles: false, createPresentation: false },
  images: [],
  sampleName: '',
  sampleOverrideUmPerPx: null,
  bar: { lengthUm: 500, mode: 'fixed', corner: 'br', thicknessRatio: 0.0035, marginRatio: 0.03, outline: true },
  missingPolicy: 'inherit',
  output: { format: 'png', quality: 92 },
  pptx: { enabled: true, titlePage: true, pageNumber: true, fileName: '显微图像集.pptx' },
  exportDir: '',
  exportDirTouched: false,
  lastExportDir: '',
};

const el = (id) => document.getElementById(id);

/* ---------------------------------------------------------------- helpers */

async function api(path, options = {}) {
  const response = await fetch(`${API_BASE}api/${path}`, {
    method: options.method || 'GET',
    headers: options.body ? { 'content-type': 'application/json' } : undefined,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const type = response.headers.get('content-type') || '';
  if (!type.includes('application/json')) {
    if (!response.ok) throw new Error(`请求失败（${response.status}）`);
    return response;
  }
  const payload = await response.json();
  if (!response.ok || payload.ok === false) {
    throw new Error(payload.error || `请求失败（${response.status}）`);
  }
  return payload;
}

function setStatus(node, message, kind = '') {
  if (!node) return;
  node.textContent = message || '';
  node.classList.remove('status--error', 'status--ok');
  if (kind) node.classList.add(`status--${kind}`);
}

function num(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function formatUm(value) {
  if (value === null || value === undefined) return '—';
  const rounded = Math.round(value * 1000) / 1000;
  return String(rounded);
}

function formatBytes(bytes) {
  if (!bytes) return '—';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function niceLength(umPerPx, width, targetRatio = 0.2) {
  const maxUm = width * targetRatio * umPerPx;
  if (!Number.isFinite(maxUm) || maxUm <= 0) return null;
  const exponent = Math.floor(Math.log10(maxUm));
  const candidates = [];
  for (let e = exponent - 1; e <= exponent + 2; e += 1) {
    for (const mantissa of [1, 2, 5]) {
      const value = mantissa * Math.pow(10, e);
      if (value <= maxUm) candidates.push(value);
    }
  }
  candidates.sort((a, b) => b - a);
  return candidates[0] || maxUm;
}

function sampleImage() {
  return state.images.find((image) => image.name === state.sampleName) || null;
}

function sampleUmPerPx() {
  if (state.sampleOverrideUmPerPx !== null && state.sampleOverrideUmPerPx !== undefined) {
    return num(state.sampleOverrideUmPerPx);
  }
  const sample = sampleImage();
  return sample ? sample.umPerPx : null;
}

function effectiveUmPerPx(image) {
  if (image.use === 'manual') return num(image.manualUmPerPx);
  if (image.use === 'own') return image.umPerPx ?? null;
  return sampleUmPerPx();
}

function rowInfo(image) {
  const umPerPx = effectiveUmPerPx(image);
  const reference = sampleUmPerPx();
  let status = 'ok';
  let statusText = '与样本一致';
  let statusKind = 'badge--ok';

  if (!reference && image.use !== 'own' && image.use !== 'manual') {
    statusText = '待指定样本';
    statusKind = 'badge--muted';
  } else if (!image.hasMetadata || image.umPerPx === null) {
    if (image.use === 'own') {
      statusText = '无自身参数';
      statusKind = 'badge--danger';
    } else if (state.missingPolicy === 'manual' && image.use !== 'manual') {
      statusText = '待人工确认';
      statusKind = 'badge--danger';
    } else {
      statusText = '继承样本';
      statusKind = 'badge--muted';
    }
  } else if (reference && Math.abs(image.umPerPx - reference) / reference > 0.01) {
    statusText = image.use === 'own' ? '采用自身参数' : '与样本不一致';
    statusKind = 'badge--warn';
  }

  let barUm = null;
  let barPx = null;
  if (umPerPx && image.width) {
    if (state.bar.mode === 'auto') {
      barUm = niceLength(umPerPx, image.width);
      barPx = barUm ? Math.round(barUm / umPerPx) : null;
    } else {
      barUm = num(state.bar.lengthUm);
      barPx = barUm && umPerPx ? Math.round(barUm / umPerPx) : null;
    }
    const maxPx = Math.floor(image.width * 0.92);
    if (barPx && barPx > maxPx) {
      barPx = maxPx;
      barUm = Math.round(barPx * umPerPx * 100) / 100;
      statusText = `${statusText} · 已截断`;
      statusKind = 'badge--warn';
    }
  }
  return { umPerPx, barUm, barPx, statusText, statusKind };
}

/* ------------------------------------------------------------- persistence */

function collectState() {
  return {
    folder: state.folder,
    recursive: state.recursive,
    consent: state.consent,
    images: state.images,
    sampleName: state.sampleName,
    sampleOverrideUmPerPx: state.sampleOverrideUmPerPx,
    bar: state.bar,
    missingPolicy: state.missingPolicy,
    output: state.output,
    pptx: state.pptx,
    exportDir: state.exportDir,
    lastExportDir: state.lastExportDir,
  };
}

async function persist() {
  try {
    await api('state', { method: 'PUT', body: collectState() });
  } catch (error) {
    /* the board still works without persistence */
  }
  try {
    localStorage.setItem('scale-bar-studio:view', JSON.stringify(collectState()));
  } catch {
    /* storage may be unavailable */
  }
}

function applyState(saved) {
  if (!saved || typeof saved !== 'object') return;
  if (typeof saved.folder === 'string') state.folder = saved.folder;
  if (typeof saved.recursive === 'boolean') state.recursive = saved.recursive;
  if (saved.consent && typeof saved.consent === 'object') {
    state.consent = { ...state.consent, ...saved.consent };
  }
  if (typeof saved.sampleName === 'string') state.sampleName = saved.sampleName;
  if (Array.isArray(saved.images)) {
    state.images = saved.images.filter(
      (image) => image && typeof image.name === 'string' && typeof image.path === 'string',
    );
  }
  if (saved.sampleOverrideUmPerPx !== undefined) {
    state.sampleOverrideUmPerPx = saved.sampleOverrideUmPerPx;
  }
  if (saved.bar && typeof saved.bar === 'object') state.bar = { ...state.bar, ...saved.bar };
  if (typeof saved.missingPolicy === 'string') state.missingPolicy = saved.missingPolicy;
  if (saved.output && typeof saved.output === 'object') state.output = { ...state.output, ...saved.output };
  if (saved.pptx && typeof saved.pptx === 'object') state.pptx = { ...state.pptx, ...saved.pptx };
  if (typeof saved.exportDir === 'string' && saved.exportDir) {
    state.exportDir = saved.exportDir;
    state.exportDirTouched = true;
  }
  if (typeof saved.lastExportDir === 'string') state.lastExportDir = saved.lastExportDir;
}

/* ----------------------------------------------------------------- render */

function renderEnv(env) {
  const badge = el('env-badge');
  if (!env) {
    badge.textContent = '图像处理环境不可用';
    badge.className = 'badge badge--danger';
    return;
  }
  const parts = [`Python ${env.python}`];
  if (env.pillow) parts.push(`Pillow ${env.pillow}`);
  if (env.tifffile) parts.push(`tifffile ${env.tifffile}`);
  if (env.pythonPptx) parts.push(`python-pptx ${env.pythonPptx}`);
  badge.textContent = parts.join(' · ');
  badge.className = env.ok ? 'badge badge--ok' : 'badge badge--danger';
  if (!env.pythonPptx) {
    badge.textContent += ' · 缺少 python-pptx，将只导出图片';
  }
}

function parameterGroups() {
  const groups = new Map();
  for (const image of state.images) {
    if (!image.umPerPx) continue;
    const key = Math.round(image.umPerPx * 1000) / 1000;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(image);
  }
  return [...groups.entries()]
    .sort((a, b) => b[1].length - a[1].length)
    .map(([value, members]) => ({ umPerPx: value, members }));
}

function renderSample() {
  const panel = el('sample-panel');
  const sample = sampleImage();
  if (!sample) {
    const groups = parameterGroups();
    if (!groups.length) {
      panel.innerHTML =
        '<p class="empty">尚未指定样本图像。扫描后在此选择参数正确的一张作为基准。</p>';
      return;
    }
    const summary = groups
      .map(
        (group) =>
          `<li><strong class="num">${formatUm(group.umPerPx)} µm/px</strong> · ${group.members.length} 张 · ${
            group.members[0].name
          }${group.members.length > 1 ? ' 等' : ''}</li>`,
      )
      .join('');
    panel.innerHTML = `
      <p class="empty">尚未指定样本图像。扫描到 ${groups.length} 组不同的像素尺寸，请确认哪一组参数正确，并在下方清单中点击「设为样本」。</p>
      <ul class="sample-panel__groups">${summary}</ul>`;
    return;
  }
  const effective = state.sampleOverrideUmPerPx ?? sample.umPerPx;
  const rows = [
    ['文件名', sample.name],
    ['像素尺寸', sample.umPerPx ? `${formatUm(sample.umPerPx)} µm/px` : '无'],
    ['物镜倍率', sample.magnification ? `${sample.magnification}×` : '无'],
    ['有效倍率', sample.effectiveMagnification ? `${sample.effectiveMagnification}×` : '无'],
    ['数值孔径 NA', sample.na ?? '无'],
    ['工作距离', sample.workingDistanceUm ? `${formatUm(sample.workingDistanceUm)} µm` : '无'],
    ['探测器', sample.detector ? `${sample.camera || ''} ${sample.detector}` : '无'],
  ];
  const items = rows
    .map(
      ([label, value]) =>
        `<div class="sample-panel__item"><span class="sample-panel__label">${label}</span><span class="sample-panel__value">${value}</span></div>`,
    )
    .join('');
  panel.innerHTML = `
    <div class="sample-panel__grid">${items}</div>
    <div class="field-row field-row--tight">
      <label class="field" for="sample-override">
        <span class="field__label">手动指定样本像素尺寸（µm/px，留空则用文件记录值）</span>
        <input id="sample-override" type="number" step="0.0001" min="0" placeholder="${sample.umPerPx ? formatUm(sample.umPerPx) : ''}" />
      </label>
      <button id="sample-clear" type="button" class="button button--ghost">清除手动值</button>
    </div>
    <p class="hint" style="margin-top:8px">${
      sample.hasMetadata
        ? `元数据来源：${sample.source || '图像文件'}`
        : '该样本图像自身没有像素尺寸元数据，请手动指定。'
    }</p>`;
  const override = el('sample-override');
  if (override) {
    override.value = state.sampleOverrideUmPerPx ?? '';
    override.addEventListener('change', () => {
      const value = override.value.trim();
      state.sampleOverrideUmPerPx = value === '' ? null : num(value);
      renderSample();
      renderTable();
      persist();
    });
  }
  const clear = el('sample-clear');
  if (clear) {
    clear.addEventListener('click', () => {
      state.sampleOverrideUmPerPx = null;
      renderSample();
      renderTable();
      persist();
    });
  }
}

function statusBadge(info) {
  return `<span class="badge ${info.statusKind}">${info.statusText}</span>`;
}

function renderTable() {
  const body = el('image-body');
  const count = el('image-count');
  if (!state.images.length) {
    body.innerHTML =
      '<tr class="table-empty"><td colspan="9">扫描后在此列出每一张图像的元数据与标尺计算结果。</td></tr>';
    count.textContent = '尚未扫描';
    el('apply-sample-all').disabled = true;
    return;
  }
  const included = state.images.filter((image) => image.include).length;
  count.textContent = `共 ${state.images.length} 张，纳入 ${included} 张`;
  el('apply-sample-all').disabled = !state.sampleName;

  const rows = state.images
    .map((image) => {
      const info = rowInfo(image);
      const isSample = image.name === state.sampleName;
      const ownText = image.umPerPx ? `${formatUm(image.umPerPx)}` : '无';
      const useOptions = [
        `<option value="sample"${image.use === 'sample' ? ' selected' : ''}>样本参数</option>`,
        `<option value="own"${image.use === 'own' ? ' selected' : ''}>自身参数</option>`,
        `<option value="manual"${image.use === 'manual' ? ' selected' : ''}>手动</option>`,
      ].join('');
      const manualInput =
        image.use === 'manual'
          ? `<input type="number" step="0.0001" min="0" value="${image.manualUmPerPx ?? ''}" data-manual="${escapeAttr(image.name)}" aria-label="${escapeAttr(image.name)} 手动像素尺寸 µm/px" />`
          : '';
      const barText = info.barPx
        ? `${formatUm(info.barUm)} µm<br /><span class="num">${info.barPx} px</span>`
        : '—';
      return `<tr>
        <td><input type="checkbox" data-include="${escapeAttr(image.name)}" ${image.include ? 'checked' : ''} aria-label="纳入 ${escapeAttr(image.name)}" /></td>
        <td>
          <div class="cell-name">
            <button type="button" data-preview="${escapeAttr(image.name)}">${escapeHtml(image.name)}</button>
          </div>
        </td>
        <td class="num">${image.width || '?'}×${image.height || '?'}</td>
        <td class="num">${ownText}</td>
        <td class="num">${image.magnification ? `${image.magnification}×` : '—'}</td>
        <td>
          <div class="cell-source">
            <select data-use="${escapeAttr(image.name)}" aria-label="${escapeAttr(image.name)} 参数来源">${useOptions}</select>
            ${manualInput}
          </div>
        </td>
        <td class="num">${barText}</td>
        <td>${statusBadge(info)}</td>
        <td><button type="button" class="button button--ghost" data-sample="${escapeAttr(image.name)}" ${isSample ? 'disabled' : ''}>${isSample ? '当前样本' : '设为样本'}</button></td>
      </tr>`;
    })
    .join('');

  body.innerHTML = rows;

  body.querySelectorAll('[data-include]').forEach((node) => {
    node.addEventListener('change', () => {
      const image = state.images.find((item) => item.name === node.dataset.include);
      if (image) image.include = node.checked;
      renderTable();
      persist();
    });
  });
  body.querySelectorAll('[data-use]').forEach((node) => {
    node.addEventListener('change', () => {
      const image = state.images.find((item) => item.name === node.dataset.use);
      if (!image) return;
      image.use = node.value;
      if (image.use === 'manual' && !image.manualUmPerPx) image.manualUmPerPx = image.umPerPx || '';
      renderTable();
      persist();
    });
  });
  body.querySelectorAll('[data-manual]').forEach((node) => {
    node.addEventListener('change', () => {
      const image = state.images.find((item) => item.name === node.dataset.manual);
      if (!image) return;
      image.manualUmPerPx = node.value.trim() === '' ? null : num(node.value);
      renderTable();
      persist();
    });
  });
  body.querySelectorAll('[data-sample]').forEach((node) => {
    node.addEventListener('click', () => {
      state.sampleName = node.dataset.sample;
      state.sampleOverrideUmPerPx = null;
      state.images.forEach((image) => {
        image.use = 'sample';
      });
      renderSample();
      renderTable();
      persist();
    });
  });
  body.querySelectorAll('[data-preview]').forEach((node) => {
    node.addEventListener('click', () => showPreview(node.dataset.preview));
  });
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]);
}

function escapeAttr(value) {
  return escapeHtml(value);
}

/* ---------------------------------------------------------------- preview */

async function showPreview(name) {
  const image = state.images.find((item) => item.name === name);
  if (!image) return;
  const info = rowInfo(image);
  const panel = el('preview-panel');
  const img = el('preview-image');
  panel.hidden = false;
  el('preview-title').textContent = name;
  el('preview-caption').textContent = '正在生成预览…';
  img.removeAttribute('src');
  try {
    const response = await fetch(`${API_BASE}api/preview`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        path: image.path,
        barPx: info.barPx || 0,
        thicknessRatio: state.bar.thicknessRatio,
        marginRatio: state.bar.marginRatio,
        corner: state.bar.corner,
        outline: state.bar.outline,
      }),
    });
    if (!response.ok) throw new Error('预览生成失败');
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    img.src = objectUrl;
    const scale = image.umPerPx ? formatUm(image.umPerPx) : '—';
    el('preview-caption').textContent = info.barPx
      ? `采用 ${scale} µm/px，标尺 ${formatUm(info.barUm)} µm（${info.barPx} px，纯白无文字），位置：${cornerLabel(state.bar.corner)}`
      : `采用 ${scale} µm/px，尚无法计算标尺长度。`;
  } catch (error) {
    el('preview-caption').textContent = `预览失败：${error.message}`;
  }
}

function cornerLabel(corner) {
  return { br: '右下角', bl: '左下角', tr: '右上角', tl: '左上角' }[corner] || corner;
}

/* ------------------------------------------------------------------ scan */

async function runScan() {
  const status = el('folder-status');
  const folder = el('folder-input').value.trim();
  if (!folder) {
    setStatus(status, '请先填写文件夹绝对路径。', 'error');
    return;
  }
  if (!state.consent.readMetadata) {
    setStatus(status, '请先在「操作授权」中勾选允许读取本地图像元数据。', 'error');
    return;
  }
  setStatus(status, '正在读取图像与元数据…');
  el('scan').disabled = true;
  try {
    const exclude = [];
    if (state.exportDir) exclude.push(state.exportDir);
    const payload = await api('scan', {
      method: 'POST',
      body: { folder, recursive: state.recursive, consent: state.consent, exclude },
    });
    const previous = new Map(state.images.map((image) => [image.name, image]));
    state.images = (payload.images || []).map((raw) => {
      const old = previous.get(raw.name);
      return {
        ...raw,
        include: old ? old.include : true,
        use: old ? old.use : 'sample',
        manualUmPerPx: old ? old.manualUmPerPx : null,
      };
    });
    if (!state.images.some((item) => item.name === state.sampleName)) {
      // The sample is the user's deliberate choice: never auto-select one.
      state.sampleName = '';
      state.sampleOverrideUmPerPx = null;
    }
    state.folder = folder;
    if (!state.exportDirTouched) {
      state.exportDir = `${folder.replace(/[\\/]+$/, '')}\\带标尺输出`;
      el('export-dir').value = state.exportDir;
    }
    const withMeta = state.images.filter((item) => item.hasMetadata).length;
    setStatus(
      status,
      `扫描完成：${state.images.length} 张图像，其中 ${withMeta} 张含像素尺寸元数据。`,
      'ok',
    );
    renderSample();
    renderTable();
    persist();
  } catch (error) {
    setStatus(status, `扫描失败：${error.message}`, 'error');
  } finally {
    el('scan').disabled = false;
  }
}

/* --------------------------------------------------------------- picking */

async function pickFolder() {
  const status = el('folder-status');
  el('pick-folder').disabled = true;
  setStatus(status, '正在等待系统文件夹选择器…');
  try {
    const started = await api('pick-folder', { method: 'POST' });
    const requestId = started.requestId;
    for (let attempt = 0; attempt < 600; attempt += 1) {
      const state_ = await api(`pick-folder?requestId=${encodeURIComponent(requestId)}`);
      if (state_.status === 'done') {
        el('folder-input').value = state_.path;
        setStatus(status, '已选择文件夹，点击「扫描图像」读取元数据。', 'ok');
        return;
      }
      if (state_.status === 'cancelled') {
        setStatus(status, '已取消选择。');
        return;
      }
      if (state_.status === 'error') {
        setStatus(status, `选择器失败：${state_.error || '未知错误'}`, 'error');
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 800));
    }
    setStatus(status, '选择器等待超时，请直接填写绝对路径。', 'error');
  } catch (error) {
    setStatus(status, `无法打开选择器：${error.message}`, 'error');
  } finally {
    el('pick-folder').disabled = false;
  }
}

/* ---------------------------------------------------------------- export */

function buildPlan() {
  const images = state.images.map((image) => {
    const info = rowInfo(image);
    return {
      name: image.name,
      path: image.path,
      umPerPx: info.umPerPx,
      barPx: info.barPx || 0,
      include: Boolean(image.include) && Boolean(info.umPerPx),
      reason: !image.include ? '未纳入' : info.umPerPx ? '' : '缺少可用的 µm/px',
    };
  });
  const sample = sampleImage();
  const included = images.filter((item) => item.include);
  const lengths = [...new Set(included.map((item) => Math.round((item.barPx || 0) * (item.umPerPx || 0))))];
  const reference = sampleUmPerPx();
  const titleLines = [
    sample
      ? `元数据样本：${sample.name}（${reference ? `${formatUm(reference)} µm/px` : '手动指定'}）`
      : '未指定样本图像',
    `标尺：纯白、无文字，${
      state.bar.mode === 'auto' ? `自动取整（${lengths.join(' / ')} µm）` : `${state.bar.lengthUm} µm`
    }`,
    `共 ${included.length} 张图像，按文件名排序`,
  ];
  return {
    folder: state.folder,
    exportDir: state.exportDir,
    deckTitle: state.folder ? state.folder.replace(/[\\/]+$/, '').split(/[\\/]/).pop() : '显微图像集',
    titleLines,
    images,
    bar: {
      lengthUm: num(state.bar.lengthUm),
      thicknessRatio: state.bar.thicknessRatio,
      marginRatio: state.bar.marginRatio,
      corner: state.bar.corner,
      outline: state.bar.outline,
      outlineRatio: 0.0008,
    },
    output: state.output,
    pptx: {
      enabled: state.pptx.enabled,
      titlePage: state.pptx.titlePage,
      pageNumber: state.pptx.pageNumber,
      imageFormat: 'jpeg',
      fileName: state.pptx.fileName,
    },
  };
}

async function runExport() {
  const progress = el('export-progress');
  const result = el('export-result');
  if (!state.images.length) {
    setStatus(progress, '请先扫描图像。', 'error');
    return;
  }
  if (!state.consent.readMetadata || !state.consent.writeFiles || !state.consent.createPresentation) {
    setStatus(progress, '请先完成三项操作授权。', 'error');
    return;
  }
  if (!state.exportDir) {
    setStatus(progress, '请填写导出目录。', 'error');
    return;
  }
  if (!state.sampleName && !state.images.some((image) => image.use === 'own' || image.use === 'manual')) {
    setStatus(progress, '请先在「元数据样本」中指定一张参数正确的图像。', 'error');
    return;
  }
  const pending = state.images.filter((image) => {
    const info = rowInfo(image);
    return image.include && !info.umPerPx;
  });
  if (pending.length) {
    setStatus(
      progress,
      `还有 ${pending.length} 张图像没有可用的 µm/px：${pending.map((i) => i.name).join('、')}。请手动填写或取消纳入。`,
      'error',
    );
    return;
  }
  const plan = buildPlan();
  el('export').disabled = true;
  result.hidden = true;
  setStatus(progress, '正在渲染比例尺并生成演示文稿，请勿关闭…');
  try {
    const payload = await api('export', {
      method: 'POST',
      body: { plan, consent: state.consent },
    });
    const list = el('export-list');
    const items = (payload.results || []).map((item) => {
      if (!item.included) return `<li>${escapeHtml(item.name)}：${escapeHtml(item.reason || '已跳过')}</li>`;
      const where = item.outPath ? item.outPath.split(/[\\/]/).pop() : '';
      return `<li>${escapeHtml(item.name)} → ${escapeHtml(where)}（标尺 ${item.barPx} px ≈ ${formatUm(item.barUm)} µm，${formatBytes(item.bytes)}）</li>`;
    });
    if (payload.pptxPath) {
      items.push(
        `<li>演示文稿：${escapeHtml(payload.pptxPath.split(/[\\/]/).pop())}（${payload.slideCount} 页）</li>`,
      );
    }
    if (payload.pptxError) {
      items.push(`<li>演示文稿生成失败：${escapeHtml(payload.pptxError)}</li>`);
    }
    list.innerHTML = items.join('');
    result.hidden = false;
    state.lastExportDir = payload.exportDir;
    el('open-export').disabled = false;
    setStatus(progress, `处理完成，产物已写入导出目录。`, 'ok');
    persist();
  } catch (error) {
    setStatus(progress, `处理失败：${error.message}`, 'error');
  } finally {
    el('export').disabled = false;
  }
}

async function openExportFolder() {
  const progress = el('export-progress');
  try {
    await api('open-folder', { method: 'POST', body: { path: state.lastExportDir } });
    setStatus(progress, '已在文件资源管理器中打开导出目录。', 'ok');
  } catch (error) {
    setStatus(progress, `打开失败：${error.message}`, 'error');
  }
}

/* ------------------------------------------------------------------ wire */

function syncControls() {
  el('folder-input').value = state.folder;
  el('recursive').checked = state.recursive;
  el('consent-read').checked = state.consent.readMetadata;
  el('consent-write').checked = state.consent.writeFiles;
  el('consent-pptx').checked = state.consent.createPresentation;
  el('bar-length').value = state.bar.lengthUm;
  el('bar-mode').value = state.bar.mode;
  el('bar-corner').value = state.bar.corner;
  el('bar-thickness').value = (state.bar.thicknessRatio * 100).toFixed(2);
  el('bar-margin').value = (state.bar.marginRatio * 100).toFixed(1);
  el('output-format').value = state.output.format;
  el('missing-policy').value = state.missingPolicy;
  el('export-dir').value = state.exportDir;
  el('pptx-enabled').checked = state.pptx.enabled;
  el('pptx-title').checked = state.pptx.titlePage;
  el('pptx-pagenum').checked = state.pptx.pageNumber;
  el('bar-outline').checked = state.bar.outline;
  el('open-export').disabled = !state.lastExportDir;
}

function wireEvents() {
  el('folder-input').addEventListener('input', (event) => {
    const next = event.target.value.trim();
    if (next !== state.folder && state.images.length) {
      // A different folder invalidates the scanned rows and the chosen sample.
      state.images = [];
      state.sampleName = '';
      state.sampleOverrideUmPerPx = null;
      renderSample();
      renderTable();
    }
    state.folder = next;
    persist();
  });
  el('recursive').addEventListener('change', (event) => {
    state.recursive = event.target.checked;
    persist();
  });
  el('scan').addEventListener('click', runScan);
  el('pick-folder').addEventListener('click', pickFolder);

  el('consent-read').addEventListener('change', (event) => {
    state.consent.readMetadata = event.target.checked;
    persist();
  });
  el('consent-write').addEventListener('change', (event) => {
    state.consent.writeFiles = event.target.checked;
    persist();
  });
  el('consent-pptx').addEventListener('change', (event) => {
    state.consent.createPresentation = event.target.checked;
    persist();
  });

  el('bar-length').addEventListener('change', (event) => {
    state.bar.lengthUm = num(event.target.value) || 0;
    renderTable();
    persist();
  });
  el('bar-mode').addEventListener('change', (event) => {
    state.bar.mode = event.target.value;
    renderTable();
    persist();
  });
  el('bar-corner').addEventListener('change', (event) => {
    state.bar.corner = event.target.value;
    persist();
  });
  el('bar-thickness').addEventListener('change', (event) => {
    state.bar.thicknessRatio = (num(event.target.value) || 0.35) / 100;
    persist();
  });
  el('bar-margin').addEventListener('change', (event) => {
    state.bar.marginRatio = (num(event.target.value) || 3) / 100;
    persist();
  });
  el('bar-outline').addEventListener('change', (event) => {
    state.bar.outline = event.target.checked;
    persist();
  });
  el('output-format').addEventListener('change', (event) => {
    state.output.format = event.target.value;
    persist();
  });
  el('missing-policy').addEventListener('change', (event) => {
    state.missingPolicy = event.target.value;
    renderTable();
    persist();
  });
  el('export-dir').addEventListener('input', (event) => {
    state.exportDir = event.target.value.trim();
    state.exportDirTouched = true;
    persist();
  });
  el('pptx-enabled').addEventListener('change', (event) => {
    state.pptx.enabled = event.target.checked;
    persist();
  });
  el('pptx-title').addEventListener('change', (event) => {
    state.pptx.titlePage = event.target.checked;
    persist();
  });
  el('pptx-pagenum').addEventListener('change', (event) => {
    state.pptx.pageNumber = event.target.checked;
    persist();
  });

  el('apply-sample-all').addEventListener('click', () => {
    state.images.forEach((image) => {
      image.use = 'sample';
    });
    renderTable();
    persist();
  });
  el('preview-close').addEventListener('click', () => {
    el('preview-panel').hidden = true;
    const img = el('preview-image');
    if (img.src.startsWith('blob:')) URL.revokeObjectURL(img.src);
    img.removeAttribute('src');
  });
  el('export').addEventListener('click', runExport);
  el('open-export').addEventListener('click', openExportFolder);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      persist();
    }
  });
}

async function boot() {
  wireEvents();
  try {
    const saved = JSON.parse(localStorage.getItem('scale-bar-studio:view') || 'null');
    if (saved) applyState(saved);
  } catch {
    /* ignore malformed cache */
  }
  try {
    const payload = await api('state');
    applyState(payload.state);
  } catch {
    /* state is optional */
  }
  syncControls();
  renderSample();
  renderTable();
  try {
    const payload = await api('env');
    renderEnv(payload.env);
  } catch (error) {
    renderEnv(null);
    setStatus(el('folder-status'), `环境检测失败：${error.message}`, 'error');
  }
}

boot();
