import { PanoramaViewer } from './panorama.js';
import { blobFromUrl, createThumbnail, normalizePanorama } from './imaging.js';

const appEl = document.getElementById('app');
const toastRegion = document.getElementById('toast-region');

const OWNER_KEY_STORAGE = 'panorama.ownerKey';
const SHARE_BASE_STORAGE = 'panorama.shareBase';

const state = {
  library: { version: 1, albums: [] },
  route: parseRoute(),
  viewer: null,
  ui: { autoRotate: false, gyro: false, stripVisible: true, editing: false },
  readOnly: isViewMode(),
  session: { canWrite: false, locked: true, shareBase: '' },
  ownerKey: readOwnerKey(),
};

const importJobs = [];

/* -------------------------------------------------------------------------- */
/* 工具                                                                        */
/* -------------------------------------------------------------------------- */

const ICONS = {
  back: '<path d="M10 3.5 5.5 8l4.5 4.5"/>',
  plus: '<path d="M8 3.5v9M3.5 8h9"/>',
  share: '<path d="M11 5.6a1.9 1.9 0 1 0-3.8 0 1.9 1.9 0 0 0 3.8 0ZM4.9 10.4a1.9 1.9 0 1 0 0-3.8 1.9 1.9 0 0 0 0 3.8Zm6.2 0a1.9 1.9 0 1 0 0-3.8 1.9 1.9 0 0 0 0 3.8Z"/><path d="m6.6 7.6 2.7-1.7M6.6 8.4l2.7 1.7"/>',
  fullscreen: '<path d="M6 2.5H2.5V6M10 2.5h3.5V6M6 13.5H2.5V10M10 13.5h3.5V10"/>',
  rotate: '<path d="M13.2 8a5.2 5.2 0 1 1-1.7-3.9"/><path d="M13.4 2.6v3.2h-3.2"/>',
  gyro: '<circle cx="8" cy="8" r="5.4"/><ellipse cx="8" cy="8" rx="2.3" ry="5.4"/><path d="M2.6 8h10.8"/>',
  layers: '<path d="M8 2.6 14 6l-6 3.4L2 6l6-3.4Z"/><path d="m2.6 9.4 5.4 2.9 5.4-2.9"/>',
  pin: '<path d="M8 13.8s4.4-4.1 4.4-6.8a4.4 4.4 0 1 0-8.8 0c0 2.7 4.4 6.8 4.4 6.8Z"/><circle cx="8" cy="6.9" r="1.5"/>',
  trash: '<path d="M3.4 4.6h9.2M6.4 4.6V3h3.2v1.6M4.9 4.6l.6 8.4h5l.6-8.4"/>',
  edit: '<path d="M11.4 2.9 13.1 4.6 5.6 12.1 3 13l.9-2.6 7.5-7.5Z"/>',
  upload: '<path d="M8 11.2V3.4M5 6.4 8 3.4l3 3"/><path d="M2.8 11.4v1.2h10.4v-1.2"/>',
  link: '<path d="M6.6 9.4 9.4 6.6"/><path d="M7.4 4.6 9 3a2.9 2.9 0 0 1 4.1 4.1l-1.6 1.6M8.6 11.4 7 13a2.9 2.9 0 0 1-4.1-4.1l1.6-1.6"/>',
  image: '<rect x="2.6" y="3.4" width="10.8" height="9.2" rx="1.6"/><circle cx="6.2" cy="6.6" r="1.1"/><path d="m3.2 11.6 3-3 2.3 2.3 2-2 2.3 2.3"/>',
  close: '<path d="m4.4 4.4 7.2 7.2M11.6 4.4l-7.2 7.2"/>',
  check: '<path d="m3.6 8.4 3 3 5.8-6.8"/>',
  compass: '<circle cx="8" cy="8" r="5.4"/><path d="m10.6 5.4-1.5 3.7-3.7 1.5 1.5-3.7 3.7-1.5Z"/>',
};

/**
 * @param {string} name
 * @returns {string}
 */
function icon(name) {
  return `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true">${ICONS[name] ?? ''}</svg>`;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * @param {number} timestamp
 * @returns {string}
 */
function formatDate(timestamp) {
  if (!timestamp) return '—';
  const date = new Date(timestamp);
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * @param {string} sceneId
 * @param {'image' | 'thumb'} [variant]
 * @returns {string}
 */
function mediaUrl(sceneId, variant = 'image') {
  const scene = findScene(sceneId);
  const stamp = scene?.updatedAt ?? 0;
  const suffix = variant === 'thumb' ? '/thumb' : '';
  return `/api/media/${sceneId}${suffix}?v=${stamp}`;
}

/**
 * @param {string} sceneId
 * @returns {any | null}
 */
function findScene(sceneId) {
  for (const album of state.library.albums) {
    const scene = album.scenes.find((item) => item.id === sceneId);
    if (scene) return scene;
  }
  return null;
}

/**
 * @param {string} sceneId
 * @returns {any | null}
 */
function albumOfScene(sceneId) {
  return state.library.albums.find((album) => album.scenes.some((scene) => scene.id === sceneId)) ?? null;
}

/**
 * @param {string} albumId
 * @returns {any | null}
 */
function findAlbum(albumId) {
  return state.library.albums.find((album) => album.id === albumId) ?? null;
}

/* -------------------------------------------------------------------------- */
/* 只读模式                                                                    */
/* -------------------------------------------------------------------------- */

const MANAGEMENT_ACTIONS = new Set([
  'create-album',
  'rename-album',
  'delete-album',
  'import-scenes',
  'edit-scene',
  'delete-scene',
  'toggle-hotspots',
  'move-scene-up',
  'move-scene-down',
  'edit-scene-index',
]);

/**
 * A shared link always carries `mode=view`, which turns the whole interface
 * into a read-only one. The server refuses the writes anyway, this flag only
 * decides what the browser offers.
 * @returns {boolean}
 */
function isViewMode() {
  try {
    return new URLSearchParams(location.search).get('mode') === 'view';
  } catch {
    return false;
  }
}

/**
 * @returns {string}
 */
function readOwnerKey() {
  try {
    return localStorage.getItem(OWNER_KEY_STORAGE) ?? '';
  } catch {
    return '';
  }
}

/**
 * @param {string} value
 */
function writeOwnerKey(value) {
  try {
    if (value) localStorage.setItem(OWNER_KEY_STORAGE, value);
    else localStorage.removeItem(OWNER_KEY_STORAGE);
  } catch {
    /* storage is unavailable, the session stays read-only */
  }
}

/**
 * The address the shared links point at.
 *
 * The owner can pin an address once, so colleagues inside the company network
 * reach the intranet instance without a proxy. A deployment that is published
 * under an address the recipients can open hands its own address to the
 * browser through the session endpoint, which is used when nothing is pinned.
 * @returns {string}
 */
function shareBaseUrl() {
  try {
    const stored = (localStorage.getItem(SHARE_BASE_STORAGE) ?? '').trim();
    if (stored) return stored.replace(/\/+$/, '');
  } catch {
    /* storage is unavailable, the current address is used */
  }
  const published = String(state.session?.shareBase ?? '').trim().replace(/\/+$/, '');
  if (published) return published;
  return location.origin;
}

/**
 * @param {string} value
 */
function writeShareBase(value) {
  try {
    if (value) localStorage.setItem(SHARE_BASE_STORAGE, value.trim());
    else localStorage.removeItem(SHARE_BASE_STORAGE);
  } catch {
    /* storage is unavailable */
  }
}

/**
 * The scene a shared album link opens: the first scene of that album, so the
 * recipient lands straight in the 720° viewer instead of a thumbnail grid.
 * @param {any} album
 * @returns {any | null}
 */
function albumEntryScene(album) {
  return album?.scenes?.[0] ?? null;
}

/**
 * The link that shares exactly the page that is on screen right now.
 * @returns {{ title: string, url: string, hint: string }}
 */
function currentShareTarget() {
  const base = shareBaseUrl();
  const route = state.route;
  const readonly = '链接为只读模式，可浏览与分享，不能编辑、删除或导入。';
  if (route.name === 'scene') {
    const scene = findScene(route.sceneId);
    return {
      title: `场景：${scene?.title ?? '当前场景'}`,
      url: `${base}/dashboard/scene/${route.sceneId}?mode=view`,
      hint: `打开链接即可直接进入该场景的 720° 环视。${readonly}`,
    };
  }
  if (route.name === 'album') {
    const album = findAlbum(route.albumId);
    const entry = albumEntryScene(album);
    if (entry) {
      return {
        title: `专辑：${album.title}`,
        url: `${base}/dashboard/scene/${entry.id}?mode=view`,
        hint: `打开链接直接进入「${album.title}」的「${entry.title}」场景。${readonly}`,
      };
    }
    return {
      title: `专辑：${album?.title ?? '当前专辑'}`,
      url: `${base}/dashboard/album/${route.albumId}?mode=view`,
      hint: `这个专辑还没有场景，打开链接即可查看相册内容。${readonly}`,
    };
  }
  return {
    title: '相册库',
    url: `${base}/dashboard?mode=view`,
    hint: `打开链接即可进入相册库，浏览全部 ${state.library.albums.length} 个专辑与场景。${readonly}`,
  };
}

/**
 * Management entries are only offered when the link is not a shared one and
 * the deployment accepted the owner key.
 * @returns {boolean}
 */
function canManage() {
  if (state.readOnly) return false;
  return !state.session.locked || state.session.canWrite;
}

/**
 * @returns {string}
 */
function unlockButtonHtml() {
  if (state.readOnly || !state.session.locked) return '';
  const label = state.session.canWrite ? '更换管理密钥' : '管理解锁';
  return `<button type="button" class="btn" data-action="unlock-manager">${icon('compass')}${label}</button>`;
}

/**
 * @returns {string}
 */
function shareBaseButtonHtml() {
  if (state.readOnly) return '';
  return `<button type="button" class="btn" data-action="edit-share-base">${icon('link')}分享地址</button>`;
}

/**
 * @returns {string}
 */
function readOnlyNoticeHtml() {
  return '<p class="field__hint">当前为只读分享模式，可浏览与分享，不能新建、编辑、删除或导入场景。</p>';
}

/* -------------------------------------------------------------------------- */
/* 接口                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * @param {string} path
 * @param {RequestInit} [options]
 * @returns {Promise<any>}
 */
async function api(path, options = {}) {
  const headers = { ...(options.headers ?? {}) };
  const body = options.body;
  if (body !== undefined && typeof body === 'string' && !headers['content-type']) {
    headers['content-type'] = 'application/json';
  }
  // A shared link never carries the owner key, so the server keeps refusing
  // the writes even for the owner who opens that link.
  if (!state.readOnly && state.ownerKey) headers['x-panorama-key'] = state.ownerKey;
  const response = await fetch(path, { ...options, headers });
  const text = await response.text();
  let payload = {};
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = {};
    }
  }
  if (!response.ok) {
    throw new Error(payload.message || `请求失败（${response.status}）`);
  }
  return payload;
}

/**
 * Ask the server whether this deployment expects an owner key and whether the
 * stored key is accepted.
 */
async function loadSession() {
  try {
    const data = await api('/api/session');
    state.session = {
      canWrite: data?.canWrite !== false,
      locked: data?.locked === true,
      shareBase: typeof data?.shareBase === 'string' ? data.shareBase : '',
    };
  } catch {
    // An older deployment without the session endpoint stays writable.
    state.session = { canWrite: true, locked: false, shareBase: '' };
  }
}

async function loadLibrary() {
  const data = await api('/api/library');
  state.library = data;
  // A deep link lands on a route whose page has not been rendered yet, so only
  // refresh in place when the page for that route is actually on screen.
  if (state.route.name === 'import' && document.getElementById('import-list')) {
    renderImportAlbumLabel();
    return;
  }
  if (state.route.name === 'scene' && document.getElementById('viewer-shell')) {
    refreshViewerChrome();
    return;
  }
  render();
}

/* -------------------------------------------------------------------------- */
/* 路由                                                                        */
/* -------------------------------------------------------------------------- */

function parseRoute() {
  const path = location.pathname.replace(/^\/dashboard/, '') || '/';
  const parts = path.split('/').filter(Boolean);
  const query = new URLSearchParams(location.search);
  if (parts[0] === 'album' && parts[1]) return { name: 'album', albumId: parts[1] };
  if (parts[0] === 'import' && parts[1]) return { name: 'import', albumId: parts[1] };
  if (parts[0] === 'scene' && parts[1]) {
    return { name: 'scene', sceneId: parts[1], albumId: query.get('album') ?? '' };
  }
  return { name: 'library' };
}

/**
 * @param {string} path
 * @param {{ replace?: boolean }} [options]
 */
function navigate(path, options = {}) {
  // A shared link keeps its read-only marker, so the address bar can be copied
  // again without losing the mode.
  const target = state.readOnly ? `${path}${path.includes('?') ? '&' : '?'}mode=view` : path;
  if (options.replace) history.replaceState({}, '', target);
  else history.pushState({}, '', target);
  state.route = parseRoute();
  render();
}

window.addEventListener('popstate', () => {
  state.route = parseRoute();
  render();
});

/* -------------------------------------------------------------------------- */
/* 渲染                                                                        */
/* -------------------------------------------------------------------------- */

function render() {
  const route = state.route;
  if (route.name === 'scene') {
    renderViewer();
    return;
  }
  destroyViewer();
  document.body.classList.remove('viewer-mode');
  if (route.name === 'album') {
    renderAlbum(route.albumId);
    return;
  }
  if (route.name === 'import') {
    // The import page is a management entry, so a shared link falls back to
    // the album itself instead of offering an upload form.
    if (!canManage()) {
      renderAlbum(route.albumId);
      return;
    }
    renderImport(route.albumId);
    return;
  }
  renderLibrary();
}

function renderLibrary() {
  const albums = state.library.albums;
  const manage = canManage();
  appEl.innerHTML = `
    <main id="main-content" class="page">
      <header class="page-header">
        <div class="page-header__text">
          <h1 class="page-title"><img class="page-title__logo" src="/assets/logo.png" alt="临创装饰" width="44" height="41" />临创VR全景平台</h1>
          <p class="page-description">导入 2:1 等距柱状投影全景图，组织成可导览、可分享的多场景专辑。</p>
        </div>
        <div class="page-actions">
          <button type="button" class="btn" data-action="share-current">${icon('share')}分享当前页面</button>
          ${shareBaseButtonHtml()}
          ${manage ? `<button type="button" class="btn btn--primary" data-action="create-album">${icon('plus')}新建专辑</button>` : ''}
          ${unlockButtonHtml()}
        </div>
      </header>
      <section class="section" aria-labelledby="album-heading">
        <div class="section__head">
          <h2 id="album-heading">我的专辑</h2>
          <span class="card__meta">${albums.length} 个专辑</span>
        </div>
        ${
          albums.length
            ? `<div class="grid">${albums.map(albumCard).join('')}</div>`
            : `<div class="empty">
                 <p class="empty__title">还没有任何专辑</p>
                 <p class="empty__text">新建一个专辑后即可导入本地全景图片，或从图片链接直接导入。</p>
                 ${
                   manage
                     ? `<button type="button" class="btn btn--primary" data-action="create-album">${icon('plus')}新建专辑</button>`
                     : readOnlyNoticeHtml()
                 }
               </div>`
        }
        ${manage ? '' : readOnlyNoticeHtml()}
      </section>
    </main>`;
}

/**
 * @param {any} album
 * @returns {string}
 */
function albumCard(album) {
  const cover = album.scenes[0];
  const manage = canManage();
  return `
    <article class="card">
      <button type="button" class="cover" data-action="open-album" data-id="${album.id}" aria-label="打开专辑 ${escapeHtml(album.title)}">
        ${
          cover
            ? `<img src="${mediaUrl(cover.id, 'thumb')}" alt="" loading="lazy" />`
            : `<span class="cover--empty">暂无场景</span>`
        }
      </button>
      <div class="card__body">
        <h3 class="card__title">${escapeHtml(album.title)}</h3>
        <p class="card__description">${escapeHtml(album.description || '未添加描述')}</p>
        <p class="card__meta">${album.scenes.length} 个场景 · 更新于 ${formatDate(album.updatedAt)}</p>
      </div>
      <div class="card__actions">
        <button type="button" class="btn btn--sm" data-action="open-album" data-id="${album.id}">打开</button>
        <button type="button" class="btn btn--sm" data-action="share-album" data-id="${album.id}">分享</button>
        ${
          manage
            ? `<button type="button" class="btn btn--sm" data-action="rename-album" data-id="${album.id}">重命名</button>
               <button type="button" class="btn btn--sm btn--danger" data-action="delete-album" data-id="${album.id}">删除</button>`
            : ''
        }
      </div>
    </article>`;
}

/**
 * @param {string} albumId
 */
function renderAlbum(albumId) {
  const album = findAlbum(albumId);
  if (!album) {
    appEl.innerHTML = notFoundView('专辑不存在或已被删除');
    return;
  }
  const manage = canManage();
  appEl.innerHTML = `
    <main id="main-content" class="page">
      <nav class="breadcrumb" aria-label="面包屑">
        <a href="/dashboard" data-action="go-library">专辑库</a>
        <span aria-hidden="true">/</span>
        <span>${escapeHtml(album.title)}</span>
      </nav>
      <header class="page-header">
        <div class="page-header__text">
          <h1>${escapeHtml(album.title)}</h1>
          <p class="page-description">${escapeHtml(album.description || '未添加描述')}</p>
        </div>
        <div class="page-actions">
          ${manage ? `<button type="button" class="btn btn--primary" data-action="import-scenes" data-id="${album.id}">${icon('upload')}导入场景</button>` : ''}
          <button type="button" class="btn" data-action="share-current" data-id="${album.id}">${icon('share')}分享当前页面</button>
          ${shareBaseButtonHtml()}
          ${manage ? `<button type="button" class="btn" data-action="rename-album" data-id="${album.id}">${icon('edit')}重命名</button>` : ''}
          ${manage ? `<button type="button" class="btn btn--danger" data-action="delete-album" data-id="${album.id}">${icon('trash')}删除专辑</button>` : ''}
          ${unlockButtonHtml()}
        </div>
      </header>
      <section class="section" aria-labelledby="scene-heading">
        <div class="section__head">
          <h2 id="scene-heading">场景</h2>
          <span class="card__meta">${album.scenes.length} 个场景</span>
        </div>
        ${
          album.scenes.length
            ? `<div class="grid" data-album-id="${album.id}"${manage ? ' data-sortable="true"' : ''}>${album.scenes.map(sceneCard).join('')}</div>`
            : `<div class="empty">
                 <p class="empty__title">这个专辑还没有场景</p>
                 <p class="empty__text">导入本地全景图片，或粘贴一张全景图的直链，系统会自动归一化为 2:1 等距柱状投影。</p>
                 ${
                   manage
                     ? `<button type="button" class="btn btn--primary" data-action="import-scenes" data-id="${album.id}">${icon('upload')}导入场景</button>`
                     : readOnlyNoticeHtml()
                 }
               </div>`
        }
      </section>
    </main>`;
  setupSceneSorting(album.id);
}

/**
 * @param {any} scene
 * @returns {string}
 */
function sceneCard(scene, index) {
  const hotspotCount = Array.isArray(scene.hotspots) ? scene.hotspots.length : 0;
  const size = scene.image?.width ? `${scene.image.width}×${scene.image.height}` : '未知尺寸';
  const manage = canManage();
  return `
    <article class="card${manage ? ' card--sortable' : ''}"${manage ? ` draggable="true" data-scene-id="${scene.id}"` : ''}>
      <button type="button" class="cover" data-action="open-scene" data-id="${scene.id}" aria-label="浏览场景 ${escapeHtml(scene.title)}">
        <img src="${mediaUrl(scene.id, 'thumb')}" alt="" loading="lazy" />
      </button>
      ${sceneIndexBadge(scene, index)}
      ${manage ? `<span class="card__handle" aria-hidden="true" title="拖动排序">⠿</span>` : ''}
      <div class="card__body">
        <h3 class="card__title">${escapeHtml(scene.title)}</h3>
        <p class="card__description">${escapeHtml(scene.description || '未添加描述')}</p>
        <p class="card__meta">
          <span class="badge">${escapeHtml(size)}</span>
          ${hotspotCount ? `<span class="badge badge--accent">${hotspotCount} 个热点</span>` : ''}
          ${scene.source?.kind === 'url' ? '<span class="badge badge--warning">链接导入</span>' : ''}
        </p>
      </div>
      <div class="card__actions">
        <button type="button" class="btn btn--sm" data-action="open-scene" data-id="${scene.id}">浏览</button>
        ${
          manage
            ? `<button type="button" class="btn btn--sm btn--icon" data-action="move-scene-up" data-id="${scene.id}" aria-label="把「${escapeHtml(scene.title)}」前移" title="前移">↑</button>
               <button type="button" class="btn btn--sm btn--icon" data-action="move-scene-down" data-id="${scene.id}" aria-label="把「${escapeHtml(scene.title)}」后移" title="后移">↓</button>`
            : ''
        }
        ${manage ? `<button type="button" class="btn btn--sm" data-action="edit-scene" data-id="${scene.id}">${icon('edit')}编辑</button>` : ''}
        ${manage ? `<button type="button" class="btn btn--sm btn--danger" data-action="delete-scene" data-id="${scene.id}">${icon('trash')}删除</button>` : ''}
      </div>
    </article>`;
}

/**
 * The number of a scene inside its album. In the management view the number
 * can be clicked and edited, so the order can also be changed by typing the
 * new position of a scene.
 * @param {any} scene
 * @param {number} index
 * @returns {string}
 */
function sceneIndexBadge(scene, index) {
  const position = index + 1;
  const label = `「${escapeHtml(scene.title)}」当前是第 ${position} 个场景`;
  if (!canManage()) {
    return `<span class="card__index card__index--static" title="${label}">${position}</span>`;
  }
  return `<button type="button" class="card__index" data-action="edit-scene-index" data-id="${scene.id}" title="${label}，点击可改序号" aria-label="${label}，点击可改序号">${position}</button>`;
}

/**
 * @param {string} albumId
 */
function renderImport(albumId) {
  const album = findAlbum(albumId);
  appEl.innerHTML = `
    <main id="main-content" class="page">
      <nav class="breadcrumb" aria-label="面包屑">
        <a href="/dashboard" data-action="go-library">专辑库</a>
        <span aria-hidden="true">/</span>
        <a href="/dashboard/album/${albumId}" data-action="open-album" data-id="${albumId}">${escapeHtml(album?.title ?? '专辑')}</a>
        <span aria-hidden="true">/</span>
        <span>导入场景</span>
      </nav>
      <header class="page-header">
        <div class="page-header__text">
          <h1 id="import-album-title">导入到「${escapeHtml(album?.title ?? '未知专辑')}」</h1>
          <p class="page-description">上传本地全景图片，或粘贴全景图直链。图片会统一归一化为 2:1 等距柱状投影，保证 720° 环视不失真。</p>
        </div>
        <div class="page-actions">
          <button type="button" class="btn" data-action="open-album" data-id="${albumId}">返回专辑</button>
        </div>
      </header>
      <section class="section" aria-labelledby="drop-heading">
        <h2 id="drop-heading" class="section__head">本地文件</h2>
        <div class="dropzone" id="dropzone">
          <p class="dropzone__title">把全景图片拖到这里</p>
          <p class="card__meta">支持一次选择多张图片</p>
          <p style="margin-top:14px">
            <label class="btn btn--primary" for="file-input">${icon('upload')}选择文件</label>
            <input id="file-input" type="file" accept="image/*" multiple class="visually-hidden-input" />
          </p>
          <p class="dropzone__hint">支持 JPG / PNG / WebP，单张不超过 40MB。推荐使用 2:1 的等距柱状投影全景原图。</p>
        </div>
      </section>
      <section class="section" aria-labelledby="url-heading">
        <h2 id="url-heading" class="section__head">图片链接</h2>
        <form class="url-form" id="url-form">
          <div class="field">
            <label class="field__label" for="url-input">全景图片直链</label>
            <input class="input" id="url-input" type="url" inputmode="url" placeholder="https://example.com/panorama.jpg" />
          </div>
          <button class="btn btn--primary" type="submit">${icon('link')}导入链接</button>
        </form>
      </section>
      <section class="section" aria-labelledby="jobs-heading">
        <h2 id="jobs-heading" class="section__head">导入进度</h2>
        <ul class="import-list" id="import-list"></ul>
      </section>
    </main>`;

  const input = document.getElementById('file-input');
  input?.addEventListener('change', (event) => {
    const files = [...(event.target.files ?? [])];
    if (!files.length) return;
    // The selection is cleared only after the import settles, so the picked
    // files stay observable while the upload runs.
    startFileImport(files, albumId).finally(() => {
      input.value = '';
    });
  });

  const form = document.getElementById('url-form');
  form?.addEventListener('submit', (event) => {
    event.preventDefault();
    const value = document.getElementById('url-input')?.value?.trim() ?? '';
    if (!value) {
      toast('请填写图片链接', 'error');
      return;
    }
    startUrlImport(value, albumId);
  });

  setupDropzone(albumId);
  renderImportJobs();
}

function setupDropzone(albumId) {
  const zone = document.getElementById('dropzone');
  if (!zone) return;
  const stop = (event) => {
    event.preventDefault();
    event.stopPropagation();
  };
  zone.addEventListener('dragover', (event) => {
    stop(event);
    zone.classList.add('dropzone--active');
  });
  zone.addEventListener('dragleave', () => zone.classList.remove('dropzone--active'));
  zone.addEventListener('drop', (event) => {
    stop(event);
    zone.classList.remove('dropzone--active');
    const files = [...(event.dataTransfer?.files ?? [])].filter((file) => file.type.startsWith('image/'));
    if (!files.length) {
      toast('请拖入图片文件', 'error');
      return;
    }
    startFileImport(files, albumId);
  });
}

function renderImportAlbumLabel() {
  const element = document.getElementById('import-album-title');
  const album = findAlbum(state.route.albumId);
  if (element && album) element.textContent = `导入到「${album.title}」`;
}

function notFoundView(message) {
  return `
    <main id="main-content" class="page">
      <div class="empty">
        <p class="empty__title">${escapeHtml(message)}</p>
        <p class="empty__text">返回专辑库重新选择内容。</p>
        <button type="button" class="btn btn--primary" data-action="go-library">返回专辑库</button>
      </div>
    </main>`;
}

/* -------------------------------------------------------------------------- */
/* 查看器                                                                      */
/* -------------------------------------------------------------------------- */

function viewerShell() {
  return `
    <div class="viewer" id="viewer-shell">
      <div class="viewer-stage">
        <canvas id="panorama-canvas" class="viewer-canvas" tabindex="0" aria-label="720 度全景画面，拖动可环视"></canvas>
        <div class="hotspot-layer" id="hotspot-layer"></div>
        <div class="viewer-status" id="viewer-status" role="status" aria-live="polite"></div>
      </div>
      <header class="viewer-bar viewer-bar--top">
        ${
          state.readOnly
            ? ''
            : `<button type="button" class="btn btn--icon" data-action="viewer-back" aria-label="返回专辑">${icon('back')}</button>`
        }
        <div class="viewer-heading">
          <p class="viewer-heading__album" id="viewer-album"></p>
          <h1 class="viewer-heading__title" id="viewer-title"></h1>
        </div>
        <div class="viewer-actions" id="viewer-actions"></div>
      </header>
      <footer class="viewer-bar viewer-bar--bottom" id="viewer-strip"></footer>
    </div>`;
}

function renderViewer() {
  const scene = findScene(state.route.sceneId);
  if (!scene) {
    destroyViewer();
    document.body.classList.remove('viewer-mode');
    appEl.innerHTML = notFoundView('场景不存在或已被删除');
    return;
  }
  document.body.classList.add('viewer-mode');
  if (!document.getElementById('viewer-shell')) {
    appEl.innerHTML = viewerShell();
    setupViewer();
  }
  refreshViewerChrome();
  if (state.loadedSceneKey !== sceneKey(scene)) {
    state.loadedSceneKey = sceneKey(scene);
    loadSceneImage(scene);
  }
}

function setupViewer() {
  const canvas = document.getElementById('panorama-canvas');
  const layer = document.getElementById('hotspot-layer');
  try {
    state.viewer = new PanoramaViewer(canvas, {
      onHotspotClick: (hotspot) => {
        if (state.ui.editing) {
          removeHotspot(hotspot.id);
          return;
        }
        navigate(`/dashboard/scene/${hotspot.targetSceneId}`);
      },
      onSurfaceClick: (point) => {
        if (!state.ui.editing) return;
        openHotspotEditor(point);
      },
    });
  } catch (error) {
    const status = document.getElementById('viewer-status');
    if (status) status.textContent = error.message;
  }
}

function refreshViewerChrome() {
  const scene = findScene(state.route.sceneId);
  if (!scene || !state.viewer) return;
  const album = albumOfScene(scene.id);
  const albumLabel = document.getElementById('viewer-album');
  const titleLabel = document.getElementById('viewer-title');
  if (albumLabel) albumLabel.textContent = album?.title ?? '';
  if (titleLabel) titleLabel.textContent = scene.title;

  const actions = document.getElementById('viewer-actions');
  if (actions) {
    const manage = canManage();
    actions.innerHTML = `
      <button type="button" class="btn btn--sm" data-action="toggle-autorotate" aria-pressed="${state.ui.autoRotate}" aria-label="自动旋转">${icon('rotate')}自动旋转</button>
      <button type="button" class="btn btn--sm" data-action="toggle-gyro" aria-pressed="${state.ui.gyro}" aria-label="陀螺仪视角">${icon('gyro')}陀螺仪</button>
      <button type="button" class="btn btn--sm" data-action="toggle-strip" aria-pressed="${state.ui.stripVisible}" aria-label="场景列表">${icon('layers')}场景</button>
      ${manage ? `<button type="button" class="btn btn--sm" data-action="toggle-hotspots" aria-pressed="${state.ui.editing}" aria-label="编辑热点">${icon('pin')}热点</button>` : ''}
      <button type="button" class="btn btn--sm" data-action="share-current" data-id="${scene.id}">${icon('share')}分享</button>
      <button type="button" class="btn btn--sm" data-action="toggle-fullscreen" aria-label="全屏">${icon('fullscreen')}全屏</button>`;
  }

  const strip = document.getElementById('viewer-strip');
  if (strip) {
    strip.hidden = !state.ui.stripVisible;
    const scenes = album?.scenes ?? [];
    strip.innerHTML = `<div class="strip">${scenes
      .map(
        (item) => `
          <button type="button" class="strip__item" data-action="open-scene" data-id="${item.id}" aria-current="${item.id === scene.id}" aria-label="切换到场景 ${escapeHtml(item.title)}">
            <img src="${mediaUrl(item.id, 'thumb')}" alt="" loading="lazy" />
            <span class="strip__label">${escapeHtml(item.title)}</span>
          </button>`,
      )
      .join('')}</div>`;
  }

  const shell = document.getElementById('viewer-shell');
  if (shell) shell.classList.toggle('viewer--editing', state.ui.editing);
  // A shared link is a one-way door: the scene view has no way back up.
  const backButton = shell?.querySelector('[data-action="viewer-back"]');
  if (backButton) backButton.hidden = state.readOnly;
  if (!canManage() && state.ui.editing) {
    state.ui.editing = false;
    if (shell) shell.classList.remove('viewer--editing');
  }
  state.viewer?.setHotspots(scene.hotspots ?? [], document.getElementById('hotspot-layer'));
}

/**
 * @param {any} scene
 * @returns {string}
 */
function sceneKey(scene) {
  return `${scene.id}:${scene.updatedAt ?? 0}`;
}

/**
 * @param {any} scene
 */
async function loadSceneImage(scene) {
  const status = document.getElementById('viewer-status');
  if (!status || !state.viewer) return;
  status.hidden = false;
  status.innerHTML = '<div class="viewer-status__inner"><div class="spinner"></div><span>正在加载全景…</span></div>';
  try {
    await state.viewer.setImage(mediaUrl(scene.id, 'image'));
    state.viewer.setView({ yaw: scene.initialYaw ?? 0, pitch: scene.initialPitch ?? 0 });
    state.viewer.setHotspots(scene.hotspots ?? [], document.getElementById('hotspot-layer'));
    status.hidden = true;
  } catch (error) {
    status.innerHTML = `<div class="viewer-status__inner"><p>${escapeHtml(error.message)}</p><button type="button" class="btn" data-action="reload-scene">重试</button></div>`;
  }
}

function destroyViewer() {
  if (state.viewer) {
    state.viewer.destroy();
    state.viewer = null;
  }
  state.ui.autoRotate = false;
  state.ui.gyro = false;
  state.ui.editing = false;
  document.getElementById('hotspot-layer')?.replaceChildren();
}

/* -------------------------------------------------------------------------- */
/* 导入                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * @param {string} name
 * @param {string} text
 * @param {'pending' | 'done' | 'error'} [kind]
 */
function addImportJob(name, text, kind = 'pending') {
  importJobs.push({ name, text, kind, id: `job-${Date.now()}-${importJobs.length}` });
  renderImportJobs();
}

/**
 * @param {string} name
 * @param {string} text
 * @param {'pending' | 'done' | 'error'} [kind]
 */
function updateImportJob(name, text, kind = 'pending') {
  const job = [...importJobs].reverse().find((item) => item.name === name && item.kind === 'pending');
  if (!job) {
    addImportJob(name, text, kind);
    return;
  }
  job.text = text;
  job.kind = kind;
  renderImportJobs();
}

function renderImportJobs() {
  const list = document.getElementById('import-list');
  if (!list) return;
  if (!importJobs.length) {
    list.innerHTML = '<li class="card__meta">暂无导入任务</li>';
    return;
  }
  list.innerHTML = importJobs
    .map(
      (job) => `
        <li class="import-item ${job.kind === 'error' ? 'import-item--error' : ''} ${job.kind === 'done' ? 'import-item--done' : ''}">
          ${icon('image')}
          <span class="import-item__name">${escapeHtml(job.name)}</span>
          <span class="import-item__state">${escapeHtml(job.text)}</span>
        </li>`,
    )
    .join('');
}

/**
 * @param {File[]} files
 * @param {string} albumId
 */
async function startFileImport(files, albumId) {
  for (const file of files) {
    const name = file.name;
    addImportJob(name, '处理中');
    try {
      const normalized = await normalizePanorama(file);
      const title = file.name.replace(/\.[a-z0-9]+$/i, '');
      const params = new URLSearchParams({
        title,
        description: '',
        w: String(normalized.width),
        h: String(normalized.height),
      });
      const created = await api(`/api/albums/${albumId}/scenes?${params.toString()}`, {
        method: 'POST',
        body: normalized.blob,
        headers: { 'content-type': 'image/jpeg' },
      });
      const sceneId = created.scene.id;
      const thumbnail = await createThumbnail(file);
      await api(`/api/scenes/${sceneId}/thumb?w=${thumbnail.width}&h=${thumbnail.height}`, {
        method: 'PUT',
        body: thumbnail.blob,
        headers: { 'content-type': 'image/jpeg' },
      });
      updateImportJob(name, '已完成', 'done');
    } catch (error) {
      updateImportJob(name, error.message || '导入失败', 'error');
    }
  }
  await loadLibrary();
  toast('导入处理完成', 'success');
}

/**
 * @param {string} url
 * @param {string} albumId
 */
async function startUrlImport(url, albumId) {
  const name = url.split('/').pop() || url;
  addImportJob(name, '下载中');
  try {
    const created = await api('/api/scenes/import', {
      method: 'POST',
      body: JSON.stringify({ albumId, url }),
    });
    const sceneId = created.scene.id;
    updateImportJob(name, '归一化中');
    const source = await blobFromUrl(mediaUrl(sceneId, 'image'));
    const normalized = await normalizePanorama(source);
    await api(
      `/api/scenes/${sceneId}/image?w=${normalized.width}&h=${normalized.height}`,
      { method: 'PUT', body: normalized.blob, headers: { 'content-type': 'image/jpeg' } },
    );
    const thumbnail = await createThumbnail(source);
    await api(`/api/scenes/${sceneId}/thumb?w=${thumbnail.width}&h=${thumbnail.height}`, {
      method: 'PUT',
      body: thumbnail.blob,
      headers: { 'content-type': 'image/jpeg' },
    });
    updateImportJob(name, '已完成', 'done');
    await loadLibrary();
    toast('链接导入完成', 'success');
  } catch (error) {
    updateImportJob(name, error.message || '导入失败', 'error');
    toast(error.message || '链接导入失败', 'error');
  }
}

/* -------------------------------------------------------------------------- */
/* 弹窗                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * @param {{ title: string, description?: string, contentHtml?: string, fields?: any[], submitLabel?: string, danger?: boolean, onSubmit?: (values: Record<string, string>) => void | Promise<void> }} options
 */
function openModal(options) {
  closeModal();
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  const fieldsHtml = (options.fields ?? [])
    .map((field) => {
      if (field.type === 'select') {
        const optionsHtml = field.options
          .map(
            (option) =>
              `<option value="${escapeHtml(option.value)}" ${option.value === field.value ? 'selected' : ''}>${escapeHtml(option.label)}</option>`,
          )
          .join('');
        return `<div class="field"><label class="field__label" for="modal-${escapeHtml(field.name)}">${escapeHtml(field.label)}</label><select class="select" id="modal-${escapeHtml(field.name)}" name="${escapeHtml(field.name)}">${optionsHtml}</select></div>`;
      }
      if (field.type === 'textarea') {
        return `<div class="field"><label class="field__label" for="modal-${escapeHtml(field.name)}">${escapeHtml(field.label)}</label><textarea class="textarea" id="modal-${escapeHtml(field.name)}" name="${escapeHtml(field.name)}" placeholder="${escapeHtml(field.placeholder ?? '')}">${escapeHtml(field.value ?? '')}</textarea></div>`;
      }
      return `<div class="field"><label class="field__label" for="modal-${escapeHtml(field.name)}">${escapeHtml(field.label)}</label><input class="input" id="modal-${escapeHtml(field.name)}" name="${escapeHtml(field.name)}" type="${escapeHtml(field.type ?? 'text')}" value="${escapeHtml(field.value ?? '')}" placeholder="${escapeHtml(field.placeholder ?? '')}" /></div>`;
    })
    .join('');

  backdrop.innerHTML = `
    <div class="modal" role="dialog" aria-modal="true" aria-label="${escapeHtml(options.title)}">
      <h2 class="modal__title">${escapeHtml(options.title)}</h2>
      ${options.description ? `<p class="field__hint">${escapeHtml(options.description)}</p>` : ''}
      ${options.contentHtml ?? ''}
      ${fieldsHtml}
      <div class="modal__actions">
        <button type="button" class="btn" data-modal-close>取消</button>
        ${
          options.submitLabel
            ? `<button type="button" class="btn ${options.danger ? 'btn--danger' : 'btn--primary'}" data-modal-submit>${escapeHtml(options.submitLabel)}</button>`
            : ''
        }
      </div>
    </div>`;

  document.body.append(backdrop);
  state.modalBackdrop = backdrop;

  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) closeModal();
  });
  backdrop.querySelector('[data-modal-close]')?.addEventListener('click', () => closeModal());
  const submitButton = backdrop.querySelector('[data-modal-submit]');
  submitButton?.addEventListener('click', async () => {
    const values = {};
    for (const field of options.fields ?? []) {
      const input = backdrop.querySelector(`[name="${field.name}"]`);
      if (input) values[field.name] = input.value.trim();
    }
    submitButton.disabled = true;
    try {
      await options.onSubmit?.(values);
      closeModal();
    } catch (error) {
      toast(error.message || '操作失败', 'error');
      submitButton.disabled = false;
    }
  });

  const firstInput = backdrop.querySelector('input, textarea, select');
  firstInput?.focus();
  backdrop.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeModal();
  });
  document.addEventListener('keydown', onModalEscape);
}

function onModalEscape(event) {
  if (event.key === 'Escape') closeModal();
}

function closeModal() {
  if (state.modalBackdrop) {
    state.modalBackdrop.remove();
    state.modalBackdrop = null;
  }
  document.removeEventListener('keydown', onModalEscape);
}

/**
 * @param {string} message
 * @param {'info' | 'success' | 'error'} [kind]
 */
function toast(message, kind = 'info') {
  const element = document.createElement('div');
  element.className = `toast toast--${kind}`;
  element.textContent = message;
  toastRegion.append(element);
  setTimeout(() => element.remove(), 4200);
}

/* -------------------------------------------------------------------------- */
/* 交互                                                                        */
/* -------------------------------------------------------------------------- */

/* -------------------------------------------------------------------------- */
/* 场景排序                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Send the new scene order of an album to the server and refresh the page.
 * A rejected order is reloaded from the server, so the grid never keeps a
 * order the server did not accept.
 * @param {string} albumId
 * @param {string[]} sceneIds
 */
async function saveSceneOrder(albumId, sceneIds) {
  try {
    await api(`/api/albums/${albumId}/scenes/order`, {
      method: 'PUT',
      body: JSON.stringify({ sceneIds }),
    });
    await loadLibrary();
    toast('场景顺序已保存', 'success');
  } catch (error) {
    await loadLibrary();
    toast(`顺序保存失败：${error.message}`, 'error');
  }
}

/**
 * Move one scene one step up or down in its album.
 * @param {string} albumId
 * @param {string} sceneId
 * @param {number} offset
 */
async function shiftScene(albumId, sceneId, offset) {
  const album = findAlbum(albumId);
  if (!album) return;
  const sceneIds = album.scenes.map((scene) => scene.id);
  const index = sceneIds.indexOf(sceneId);
  const target = index + offset;
  if (index < 0 || target < 0 || target >= sceneIds.length) return;
  sceneIds.splice(target, 0, sceneIds.splice(index, 1)[0]);
  await saveSceneOrder(albumId, sceneIds);
}

/**
 * Store the new position of a scene inside its album. The position is counted
 * from 1, so the first scene of the album is position 1.
 * @param {string} albumId
 * @param {string} sceneId
 * @param {number} position
 */
async function saveScenePosition(albumId, sceneId, position) {
  try {
    await api(`/api/albums/${albumId}/scenes/order`, {
      method: 'PUT',
      body: JSON.stringify({ sceneId, position }),
    });
    await loadLibrary();
    toast(`已移动到第 ${position} 位`, 'success');
  } catch (error) {
    await loadLibrary();
    toast(`序号修改失败：${error.message}`, 'error');
  }
}

/**
 * Let the user type the new position of a scene. The number on the card turns
 * into an input field, and the new order is stored when the input is
 * confirmed or left. An empty or out of range value keeps the old order.
 * @param {string} albumId
 * @param {string} sceneId
 */
function beginSceneIndexEdit(albumId, sceneId) {
  const card = document.querySelector(`.card[data-scene-id="${sceneId}"]`);
  if (!card) return;
  const badge = card.querySelector('.card__index');
  if (!badge || badge.tagName !== 'BUTTON') return;
  const album = findAlbum(albumId);
  const total = album?.scenes.length ?? 0;
  const current = (album?.scenes.findIndex((scene) => scene.id === sceneId) ?? -1) + 1;
  if (!total || current < 1) return;

  const input = document.createElement('input');
  input.type = 'number';
  input.className = 'card__index-input';
  input.min = '1';
  input.max = String(total);
  input.value = String(current);
  input.setAttribute('aria-label', '新的场景序号');
  badge.replaceWith(input);
  // Typing inside a draggable card would start a drag, so the card is locked
  // while its number is edited.
  card.setAttribute('draggable', 'false');
  input.focus();
  input.select();

  let settled = false;
  const restore = () => {
    card.setAttribute('draggable', 'true');
    if (input.isConnected) input.replaceWith(badge);
  };
  const commit = async (apply) => {
    if (settled) return;
    settled = true;
    const value = Number.parseInt(input.value, 10);
    if (!apply || !Number.isInteger(value) || value < 1 || value > total) {
      restore();
      return;
    }
    restore();
    if (value === current) return;
    await saveScenePosition(albumId, sceneId, value);
  };

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void commit(true);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      void commit(false);
    }
  });
  input.addEventListener('blur', () => {
    void commit(true);
  });
}

/**
 * Wire the drag and drop of the scene grid. The scenes of an album can be
 * dragged into another order, and the new order is stored on the server.
 * @param {string} albumId
 */
function setupSceneSorting(albumId) {
  const grid = document.querySelector('.grid[data-album-id]');
  if (!grid || grid.dataset.sortable !== 'true') return;
  let draggingId = '';

  const clearMarks = () => {
    grid.querySelectorAll('.card--drop-before, .card--drop-after').forEach((card) => {
      card.classList.remove('card--drop-before', 'card--drop-after');
    });
  };

  const clearDragging = () => {
    grid.querySelectorAll('.card--dragging').forEach((card) => card.classList.remove('card--dragging'));
  };

  // The grid fills row by row, so the horizontal middle of the card under the
  // pointer decides whether the scene lands before or after it.
  const dropsAfter = (card, x) => {
    const rect = card.getBoundingClientRect();
    return x > rect.left + rect.width / 2;
  };

  grid.addEventListener('dragstart', (event) => {
    const card = event.target.closest('[data-scene-id]');
    if (!card) return;
    // The number on the card is used to type a new position, so a drag must
    // not start there.
    if (event.target.closest('.card__index')) {
      event.preventDefault();
      return;
    }
    draggingId = card.dataset.sceneId;
    card.classList.add('card--dragging');
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', draggingId);
    }
  });

  grid.addEventListener('dragover', (event) => {
    if (!draggingId) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    clearMarks();
    const card = event.target.closest('[data-scene-id]');
    if (!card || card.dataset.sceneId === draggingId) return;
    card.classList.add(dropsAfter(card, event.clientX) ? 'card--drop-after' : 'card--drop-before');
  });

  grid.addEventListener('drop', async (event) => {
    if (!draggingId) return;
    event.preventDefault();
    const dragged = grid.querySelector(`[data-scene-id="${draggingId}"]`);
    const card = event.target.closest('[data-scene-id]');
    clearMarks();
    clearDragging();
    if (!dragged) {
      draggingId = '';
      return;
    }
    if (card && card.dataset.sceneId !== draggingId) {
      if (dropsAfter(card, event.clientX)) card.after(dragged);
      else card.before(dragged);
    } else if (!card) {
      // Dropped on the empty space of the grid: the scene goes to the end.
      grid.append(dragged);
    }
    const sceneIds = [...grid.querySelectorAll('[data-scene-id]')].map((node) => node.dataset.sceneId);
    draggingId = '';
    await saveSceneOrder(albumId, sceneIds);
  });

  grid.addEventListener('dragend', () => {
    draggingId = '';
    clearMarks();
    clearDragging();
  });
}

document.addEventListener('click', async (event) => {
  const trigger = event.target.closest('[data-action]');
  if (!trigger) return;
  const action = trigger.dataset.action;
  const id = trigger.dataset.id ?? '';
  event.preventDefault();

  // Management entries are blocked in the browser as well, so a shared link
  // never shows a button that the server would reject anyway.
  if (MANAGEMENT_ACTIONS.has(action) && !canManage()) {
    toast('当前为只读分享模式，无法修改内容', 'error');
    return;
  }

  switch (action) {
    case 'go-library':
      navigate('/dashboard');
      break;
    case 'open-album':
      navigate(`/dashboard/album/${id}`);
      break;
    case 'open-scene':
      navigate(`/dashboard/scene/${id}`);
      break;
    case 'import-scenes':
      navigate(`/dashboard/import/${id}`);
      break;
    case 'create-album':
      openModal({
        title: '新建专辑',
        description: '专辑用于组织一组全景场景，可以单独分享。',
        fields: [
          { name: 'title', label: '专辑名称', type: 'text', placeholder: '例如：样板间看房' },
          { name: 'description', label: '专辑描述', type: 'textarea', placeholder: '可选' },
        ],
        submitLabel: '创建',
        onSubmit: async (values) => {
          await api('/api/albums', { method: 'POST', body: JSON.stringify(values) });
          await loadLibrary();
          toast('专辑已创建', 'success');
        },
      });
      break;
    case 'rename-album': {
      const album = findAlbum(id);
      if (!album) return;
      openModal({
        title: '重命名专辑',
        fields: [
          { name: 'title', label: '专辑名称', type: 'text', value: album.title },
          { name: 'description', label: '专辑描述', type: 'textarea', value: album.description ?? '' },
        ],
        submitLabel: '保存',
        onSubmit: async (values) => {
          await api(`/api/albums/${id}`, { method: 'PATCH', body: JSON.stringify(values) });
          await loadLibrary();
          toast('已保存', 'success');
        },
      });
      break;
    }
    case 'delete-album': {
      const album = findAlbum(id);
      if (!album) return;
      openModal({
        title: '删除专辑',
        description: `将永久删除「${album.title}」及其 ${album.scenes.length} 个场景与全景图片，此操作不可撤销。`,
        submitLabel: '确认删除',
        danger: true,
        onSubmit: async () => {
          await api(`/api/albums/${id}`, { method: 'DELETE' });
          await loadLibrary();
          toast('专辑已删除', 'success');
        },
      });
      break;
    }
    case 'move-scene-up':
    case 'move-scene-down': {
      const albumId = state.route.albumId ?? '';
      await shiftScene(albumId, id, action === 'move-scene-up' ? -1 : 1);
      break;
    }
    case 'edit-scene-index': {
      const albumId = state.route.albumId ?? '';
      beginSceneIndexEdit(albumId, id);
      break;
    }
    case 'edit-scene': {
      const scene = findScene(id);
      if (!scene) return;
      openModal({
        title: '编辑场景',
        fields: [
          { name: 'title', label: '场景名称', type: 'text', value: scene.title },
          { name: 'description', label: '场景描述', type: 'textarea', value: scene.description ?? '' },
        ],
        submitLabel: '保存',
        onSubmit: async (values) => {
          await api(`/api/scenes/${id}`, { method: 'PATCH', body: JSON.stringify(values) });
          await loadLibrary();
          toast('已保存', 'success');
        },
      });
      break;
    }
    case 'delete-scene': {
      const scene = findScene(id);
      if (!scene) return;
      openModal({
        title: '删除场景',
        description: `将永久删除场景「${scene.title}」及其全景图片，此操作不可撤销。`,
        submitLabel: '确认删除',
        danger: true,
        onSubmit: async () => {
          await api(`/api/scenes/${id}`, { method: 'DELETE' });
          await loadLibrary();
          toast('场景已删除', 'success');
        },
      });
      break;
    }
    case 'share-album': {
      const album = findAlbum(id);
      if (!album) return;
      const entry = albumEntryScene(album);
      // A shared album opens straight in the panorama of its first scene.
      const url = entry
        ? `${shareBaseUrl()}/dashboard/scene/${entry.id}?mode=view`
        : `${shareBaseUrl()}/dashboard/album/${album.id}?mode=view`;
      const hint = entry
        ? `打开链接直接进入「${album.title}」的「${entry.title}」场景。链接为只读模式，可浏览与分享，不能编辑、删除或导入。`
        : `打开链接即可查看「${album.title}」的内容。链接为只读模式，可浏览与分享，不能编辑、删除或导入。`;
      openShareDialog(`专辑：${album.title}`, url, hint);
      break;
    }
    case 'share-current': {
      const target = currentShareTarget();
      openShareDialog(target.title, target.url, target.hint);
      break;
    }
    case 'edit-share-base': {
      openModal({
        title: '分享地址',
        description:
          '分享链接使用这个地址作为开头。留空则使用部署方公布的地址；内网同事无法直接访问公网域名时，填内网地址即可免代理打开。',
        fields: [
          { name: 'base', label: '分享地址', type: 'text', value: shareBaseUrl(), placeholder: 'http://192.168.50.142:8899' },
        ],
        submitLabel: '保存',
        onSubmit: async (values) => {
          const base = String(values.base ?? '').trim().replace(/\/+$/, '');
          if (base && !/^https?:\/\//i.test(base)) throw new Error('地址需要以 http:// 或 https:// 开头');
          writeShareBase(base);
          toast(base ? '分享地址已更新' : '已恢复为当前地址', 'success');
        },
      });
      break;
    }
    case 'unlock-manager': {
      openModal({
        title: '管理解锁',
        description: '输入管理密钥后即可新建、编辑和删除内容。分享出去的链接始终是只读的。',
        fields: [
          { name: 'key', label: '管理密钥', type: 'password', value: state.ownerKey },
        ],
        submitLabel: '解锁',
        onSubmit: async (values) => {
          const key = String(values.key ?? '').trim();
          if (!key) throw new Error('请输入管理密钥');
          writeOwnerKey(key);
          state.ownerKey = key;
          await loadSession();
          if (!state.session.canWrite) {
            writeOwnerKey('');
            state.ownerKey = '';
            await loadSession();
            throw new Error('管理密钥不正确');
          }
          await loadLibrary();
          toast('已解锁管理权限', 'success');
        },
      });
      break;
    }
    case 'viewer-back': {
      const scene = findScene(state.route.sceneId);
      const album = scene ? albumOfScene(scene.id) : null;
      if (album) navigate(`/dashboard/album/${album.id}`);
      else navigate('/dashboard');
      break;
    }
    case 'toggle-autorotate':
      state.ui.autoRotate = !state.ui.autoRotate;
      state.viewer?.setAutoRotate(state.ui.autoRotate);
      refreshViewerChrome();
      break;
    case 'toggle-gyro': {
      if (state.ui.gyro) {
        state.viewer?.disableGyro();
        state.ui.gyro = false;
        refreshViewerChrome();
        break;
      }
      const result = await state.viewer?.enableGyro();
      if (result?.ok) {
        state.ui.gyro = true;
      } else {
        toast(result?.message ?? '无法启用陀螺仪', 'error');
      }
      refreshViewerChrome();
      break;
    }
    case 'toggle-strip':
      state.ui.stripVisible = !state.ui.stripVisible;
      refreshViewerChrome();
      break;
    case 'toggle-hotspots':
      state.ui.editing = !state.ui.editing;
      refreshViewerChrome();
      break;
    case 'toggle-fullscreen':
      toggleFullscreen();
      break;
    case 'reload-scene': {
      const scene = findScene(state.route.sceneId);
      if (scene) loadSceneImage(scene);
      break;
    }
    case 'copy-share-link':
      await copyToClipboard(document.getElementById('share-url')?.value ?? '');
      break;
    default:
      break;
  }
});

/**
 * @param {string} title
 * @param {string} url
 * @param {string} hint
 */
function openShareDialog(title, url, hint) {
  openModal({
    title,
    contentHtml: `
      <div class="share-field">
        <input class="input" id="share-url" readonly value="${escapeHtml(url)}" aria-label="分享链接" />
        <button type="button" class="btn btn--primary" data-action="copy-share-link">复制</button>
      </div>
      <p class="field__hint">${escapeHtml(hint)}</p>
      <p class="field__hint">该链接是只读分享模式：对方只能浏览与分享，服务端会拒绝所有写入请求。</p>
      <p class="field__hint">链接地址：${escapeHtml(shareBaseUrl())}。若同事在内网打不开，请点「分享地址」改成内网地址。</p>`,
  });
}

/**
 * @param {string} text
 */
async function copyToClipboard(text) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    toast('链接已复制', 'success');
    return;
  } catch {
    /* fall back to a selection based copy */
  }
  const field = document.getElementById('share-url');
  if (field) {
    field.focus();
    field.select();
    try {
      document.execCommand('copy');
      toast('链接已复制', 'success');
      return;
    } catch {
      /* ignore */
    }
  }
  toast('复制失败，请手动选择链接', 'error');
}

function toggleFullscreen() {
  const shell = document.getElementById('viewer-shell');
  if (!shell) return;
  if (document.fullscreenElement) {
    document.exitFullscreen?.();
    return;
  }
  shell.requestFullscreen?.().catch(() => {
    toast('当前环境不支持全屏', 'error');
  });
}

/**
 * @param {{ yaw: number, pitch: number }} point
 */
function openHotspotEditor(point) {
  const scene = findScene(state.route.sceneId);
  if (!scene) return;
  const album = albumOfScene(scene.id);
  const targets = (album?.scenes ?? []).filter((item) => item.id !== scene.id);
  if (!targets.length) {
    toast('请先在该专辑中添加第二个场景，再设置跳转热点', 'error');
    return;
  }
  const heading = Math.round((point.yaw * 180) / Math.PI);
  const pitch = Math.round((point.pitch * 180) / Math.PI);
  openModal({
    title: '添加跳转热点',
    description: `位置：方位 ${heading}°，俯仰 ${pitch}°。点击目标场景即可从热点直接跳转。`,
    fields: [
      { name: 'label', label: '热点名称', type: 'text', placeholder: '例如：阳台' },
      {
        name: 'targetSceneId',
        label: '跳转到',
        type: 'select',
        value: targets[0].id,
        options: targets.map((item) => ({ value: item.id, label: item.title })),
      },
    ],
    submitLabel: '添加热点',
    onSubmit: async (values) => {
      if (!values.label) throw new Error('请填写热点名称');
      const hotspots = [...(scene.hotspots ?? []), {
        label: values.label,
        yaw: point.yaw,
        pitch: point.pitch,
        targetSceneId: values.targetSceneId,
      }];
      await api(`/api/scenes/${scene.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ hotspots }),
      });
      await loadLibrary();
      toast('热点已添加', 'success');
    },
  });
}

/**
 * @param {string} hotspotId
 */
async function removeHotspot(hotspotId) {
  const scene = findScene(state.route.sceneId);
  if (!scene) return;
  const hotspots = (scene.hotspots ?? []).filter((item) => item.id !== hotspotId);
  try {
    await api(`/api/scenes/${scene.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ hotspots }),
    });
    await loadLibrary();
    toast('热点已删除', 'success');
  } catch (error) {
    toast(error.message || '删除失败', 'error');
  }
}

/* -------------------------------------------------------------------------- */
/* 启动                                                                        */
/* -------------------------------------------------------------------------- */

function connectEvents() {
  if (!('EventSource' in window)) return;
  const source = new EventSource('/api/events');
  source.addEventListener('message', (event) => {
    try {
      const payload = JSON.parse(event.data);
      if (payload?.type === 'library.updated') loadLibrary().catch(() => undefined);
    } catch {
      /* ignore malformed frames */
    }
  });
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') return;
  loadLibrary().catch(() => undefined);
});

loadSession()
  .then(loadLibrary)
  .then(() => connectEvents())
  .catch((error) => {
    appEl.innerHTML = notFoundView(`加载失败：${error.message}`);
  });
