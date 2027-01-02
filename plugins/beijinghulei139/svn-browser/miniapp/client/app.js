/* SVN 仓库浏览器 — 客户端交互脚本。凭据仅保存在内存中，不落盘。 */
(() => {
  'use strict';

  const VIEW_KEY = 'svn-browser:view.v1';
  const THEME_KEY = 'svn-browser:theme.v1';
  const $ = (id) => document.getElementById(id);

  // 护眼模式：8 套配色（名称取自车漆颜色，色值按名称设计，非官方色值）。
  const THEMES = [
    { id: '', name: '跟随系统', desc: '随系统浅色 / 深色自动切换', swatch: null },
    { id: 'nio-black', name: '深空黑', desc: '深色护眼 · 柔和炭黑', swatch: ['#3a3f4a', '#101216'] },
    { id: 'nio-cloud', name: '云白', desc: '浅色护眼 · 柔白暖调', swatch: ['#ffffff', '#e4dfd2'] },
    { id: 'nio-star', name: '星灰', desc: '浅色护眼 · 中性灰调', swatch: ['#c3c8cd', '#787e86'] },
    { id: 'nio-blue', name: '同温层蓝', desc: '浅色护眼 · 静谧蓝调', swatch: ['#a9cfee', '#4b89c3'] },
    { id: 'nio-green', name: '极光绿', desc: '浅色护眼 · 清新绿调', swatch: ['#a6dcc0', '#38976c'] },
    { id: 'nio-gold', name: '曙光金', desc: '浅色护眼 · 暖金纸感', swatch: ['#e8d19c', '#b0863a'] },
    { id: 'nio-orange', name: '霞光橙', desc: '浅色护眼 · 杏橙暖调', swatch: ['#f6c29d', '#d4783a'] },
    { id: 'nio-purple', name: '银河紫', desc: '浅色护眼 · 柔紫淡调', swatch: ['#cab7e8', '#7a5cb0'] },
  ];

  const els = {
    urlInput: $('urlInput'),
    userInput: $('userInput'),
    passInput: $('passInput'),
    trustCertInput: $('trustCertInput'),
    togglePassBtn: $('togglePassBtn'),
    connectForm: $('connectForm'),
    connectBtn: $('connectBtn'),
    connectStatus: $('connectStatus'),
    connectError: $('connectError'),
    connectSection: $('connectSection'),
    savedList: $('savedList'),
    savedEmpty: $('savedEmpty'),
    savedCount: $('savedCount'),
    savedError: $('savedError'),
    connStatus: $('connStatus'),
    disconnectBtn: $('disconnectBtn'),
    themePicker: $('themePicker'),
    themeBtn: $('themeBtn'),
    themeLabel: $('themeLabel'),
    themeMenu: $('themeMenu'),
    themeOptions: $('themeOptions'),
    workspace: $('workspace'),
    repoRoot: $('repoRoot'),
    repoUrl: $('repoUrl'),
    repoRevision: $('repoRevision'),
    refreshBtn: $('refreshBtn'),
    upBtn: $('upBtn'),
    breadcrumb: $('breadcrumb'),
    dirFullUrl: $('dirFullUrl'),
    copyDirUrlBtn: $('copyDirUrlBtn'),
    fileTableBody: $('fileTableBody'),
    tableWrap: $('tableWrap'),
    listLoading: $('listLoading'),
    listEmpty: $('listEmpty'),
    listError: $('listError'),
    listCount: $('listCount'),
    previewMeta: $('previewMeta'),
    previewEmpty: $('previewEmpty'),
    previewLoading: $('previewLoading'),
    previewError: $('previewError'),
    previewBody: $('previewBody'),
    previewImage: $('previewImage'),
    previewText: $('previewText'),
    previewBinary: $('previewBinary'),
    previewBinaryHint: $('previewBinaryHint'),
    logList: $('logList'),
    logError: $('logError'),
    logEmpty: $('logEmpty'),
    logCount: $('logCount'),
    toast: $('toast'),
  };

  // conn 仅在连接期间存在于内存中，不写入 localStorage。
  let conn = null;
  let repo = null;
  let currentPath = [];
  let entries = [];
  let selectedName = null;
  let listSeq = 0;
  let previewSeq = 0;
  let logSeq = 0;
  let toastTimer = null;
  let savedConnections = [];
  let pendingDeleteId = null;
  let pendingDeleteTimer = null;

  const ICONS = {
    folder:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7Z"/></svg>',
    file:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z"/><path d="M14 3v5h5"/></svg>',
    image:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.5"/><path d="m21 16-5-5-9 9"/></svg>',
    lock:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>',
    trash:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>',
    check:
      '<svg class="theme-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
  };

  function iconSvg(name) {
    const holder = document.createElement('span');
    holder.innerHTML = ICONS[name] || ICONS.file;
    return holder.firstElementChild;
  }

  function isImageName(name) {
    return /\.(png|jpe?g|gif|webp|bmp|ico)$/i.test(name);
  }

  function formatBytes(bytes) {
    if (bytes === null || bytes === undefined || Number.isNaN(Number(bytes))) return '—';
    const n = Number(bytes);
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
    return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
  }

  function formatDate(iso) {
    if (!iso) return '—';
    const normalized = String(iso).replace(/(\.\d{3})\d+/, '$1');
    const d = new Date(normalized);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleString('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  }

  function showError(el, message) {
    el.textContent = message;
    el.hidden = false;
  }

  function clearError(el) {
    el.textContent = '';
    el.hidden = true;
  }

  function setStatus(state, text) {
    els.connStatus.dataset.state = state;
    els.connStatus.textContent = text;
  }

  function showToast(message) {
    els.toast.textContent = message;
    els.toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      els.toast.hidden = true;
      toastTimer = null;
    }, 2400);
  }

  /* ---------- 护眼模式 ---------- */

  function themeById(id) {
    return THEMES.find((theme) => theme.id === id) || THEMES[0];
  }

  function readTheme() {
    try {
      const saved = localStorage.getItem(THEME_KEY);
      if (saved && THEMES.some((theme) => theme.id === saved)) return saved;
    } catch {
      /* localStorage 不可用时回退到跟随系统 */
    }
    return '';
  }

  function applyTheme(id, persist) {
    const theme = themeById(id);
    if (theme.id) {
      document.documentElement.dataset.theme = theme.id;
    } else {
      delete document.documentElement.dataset.theme;
    }
    els.themeLabel.textContent = theme.name;
    els.themeBtn.title = theme.id ? `护眼模式：${theme.name}` : '切换护眼模式';
    els.themeBtn.setAttribute(
      'aria-label',
      theme.id ? `护眼模式：${theme.name}，点击切换` : '切换护眼模式',
    );
    for (const option of els.themeOptions.querySelectorAll('.theme-option')) {
      option.setAttribute('aria-selected', String(option.dataset.themeId === theme.id));
    }
    if (!persist) return;
    try {
      if (theme.id) localStorage.setItem(THEME_KEY, theme.id);
      else localStorage.removeItem(THEME_KEY);
    } catch {
      /* localStorage 不可用时忽略 */
    }
  }

  function renderThemeOptions() {
    els.themeOptions.textContent = '';
    THEMES.forEach((theme, index) => {
      if (index === 1) {
        const divider = document.createElement('div');
        divider.className = 'theme-divider';
        divider.setAttribute('role', 'presentation');
        els.themeOptions.appendChild(divider);
      }
      const option = document.createElement('button');
      option.type = 'button';
      option.className = 'theme-option';
      option.dataset.themeId = theme.id;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');

      const swatch = document.createElement('span');
      swatch.className = theme.swatch ? 'theme-swatch' : 'theme-swatch theme-swatch-auto';
      swatch.setAttribute('aria-hidden', 'true');
      if (theme.swatch) {
        swatch.style.setProperty('--swatch-a', theme.swatch[0]);
        swatch.style.setProperty('--swatch-b', theme.swatch[1]);
      }

      const text = document.createElement('span');
      text.className = 'theme-option-text';
      const name = document.createElement('span');
      name.className = 'theme-option-name';
      name.textContent = theme.name;
      const desc = document.createElement('span');
      desc.className = 'theme-option-desc';
      desc.textContent = theme.desc;
      text.append(name, desc);

      option.append(swatch, text, iconSvg('check'));
      option.addEventListener('click', () => {
        applyTheme(theme.id, true);
        closeThemeMenu(true);
        showToast(theme.id ? `已切换到「${theme.name}」护眼模式` : '已切换为跟随系统');
      });
      els.themeOptions.appendChild(option);
    });
  }

  function isThemeMenuOpen() {
    return !els.themeMenu.hidden;
  }

  function openThemeMenu() {
    els.themeMenu.hidden = false;
    els.themeBtn.setAttribute('aria-expanded', 'true');
    const selected =
      els.themeOptions.querySelector('.theme-option[aria-selected="true"]') ||
      els.themeOptions.querySelector('.theme-option');
    if (selected) selected.focus();
  }

  function closeThemeMenu(focusButton) {
    if (!isThemeMenuOpen()) return;
    els.themeMenu.hidden = true;
    els.themeBtn.setAttribute('aria-expanded', 'false');
    if (focusButton) els.themeBtn.focus();
  }

  async function api(path, payload) {
    let res;
    try {
      res = await fetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
    } catch {
      throw { code: 'NETWORK', message: '无法连接本地服务，请刷新页面后重试' };
    }
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok || !data || data.ok !== true) {
      const error = (data && data.error) || { code: 'UNKNOWN', message: `请求失败（HTTP ${res.status}）` };
      throw error;
    }
    return data;
  }

  async function apiGet(path) {
    let res;
    try {
      res = await fetch(path, { cache: 'no-store' });
    } catch {
      throw { code: 'NETWORK', message: '无法连接本地服务，请刷新页面后重试' };
    }
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok || !data || data.ok !== true) {
      const error = (data && data.error) || { code: 'UNKNOWN', message: `请求失败（HTTP ${res.status}）` };
      throw error;
    }
    return data;
  }

  /* ---------- 已保存的仓库 ---------- */

  function resetPendingDelete() {
    pendingDeleteId = null;
    if (pendingDeleteTimer) {
      clearTimeout(pendingDeleteTimer);
      pendingDeleteTimer = null;
    }
  }

  async function loadConnections() {
    clearError(els.savedError);
    try {
      const data = await apiGet('/api/connections');
      savedConnections = Array.isArray(data.connections) ? data.connections : [];
      renderSaved();
    } catch (error) {
      savedConnections = [];
      renderSaved();
      showError(els.savedError, `已保存的仓库读取失败：${(error && error.message) || '未知错误'}`);
    }
  }

  function renderSaved() {
    els.savedList.textContent = '';
    const count = savedConnections.length;
    els.savedCount.textContent = count ? `${count} 个` : '';
    els.savedEmpty.hidden = count > 0;
    els.savedList.hidden = count === 0;

    for (const item of savedConnections) {
      const li = document.createElement('li');
      li.className = 'saved-item';

      const connectBtn = document.createElement('button');
      connectBtn.type = 'button';
      connectBtn.className = 'saved-connect';
      connectBtn.setAttribute('aria-label', `连接已保存的仓库 ${item.name}（${item.url}）`);
      connectBtn.disabled = Boolean(conn);

      const nameRow = document.createElement('span');
      nameRow.className = 'saved-name';
      const label = document.createElement('span');
      label.className = 'saved-label';
      label.textContent = item.name;
      label.title = item.name;
      nameRow.appendChild(label);
      if (item.hasPassword) {
        const lock = document.createElement('span');
        lock.className = 'saved-lock';
        lock.title = '已保存密码（加密存储），点击即可直接连接';
        lock.appendChild(iconSvg('lock'));
        const lockText = document.createElement('span');
        lockText.textContent = '已保存密码';
        lock.appendChild(lockText);
        nameRow.appendChild(lock);
      }
      connectBtn.appendChild(nameRow);

      const meta = document.createElement('span');
      meta.className = 'saved-meta';
      meta.textContent = item.url;
      meta.title = item.url;
      connectBtn.appendChild(meta);

      const sub = document.createElement('span');
      sub.className = 'saved-sub';
      sub.textContent = item.username ? `用户名：${item.username}` : '未填写用户名（匿名访问）';
      connectBtn.appendChild(sub);

      connectBtn.addEventListener('click', () => {
        void connectSaved(item, connectBtn);
      });
      li.appendChild(connectBtn);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'icon-btn saved-delete';
      delBtn.appendChild(iconSvg('trash'));
      const confirming = pendingDeleteId === item.id;
      if (confirming) delBtn.classList.add('is-confirming');
      delBtn.setAttribute('aria-label', confirming ? `再次点击确认删除 ${item.name}` : `删除已保存的仓库 ${item.name}`);
      delBtn.title = confirming ? '再次点击确认删除' : '删除';
      delBtn.addEventListener('click', () => {
        void requestDelete(item, delBtn);
      });
      li.appendChild(delBtn);

      els.savedList.appendChild(li);
    }
  }

  async function connectSaved(item, button) {
    if (conn) return;
    clearError(els.connectError);
    clearError(els.savedError);
    resetPendingDelete();
    button.disabled = true;
    setStatus('busy', '连接中');
    try {
      const data = await api('/api/test', { profileId: item.id });
      conn = {
        profileId: item.id,
        url: item.url,
        username: item.username || '',
        trustCert: item.trustCert === true,
      };
      repo = data.repo;
      currentPath = [];
      selectedName = null;
      entries = [];
      showWorkspace();
      renderRepoBar();
      clearPreview();
      renderBreadcrumb();
      els.urlInput.value = item.url;
      els.userInput.value = item.username || '';
      els.trustCertInput.checked = item.trustCert === true;
      saveView();
      await Promise.all([loadList(), loadLog()]);
      setStatus('ok', '已连接');
      showToast('已连接已保存的仓库');
    } catch (error) {
      button.disabled = false;
      setStatus('error', '连接失败');
      const message = (error && error.message) || '连接失败，请检查地址和凭据';
      showError(els.connectError, message);
      if (error && error.code === 'PROFILE_NOT_FOUND') {
        void loadConnections();
      }
    }
  }

  async function requestDelete(item, button) {
    if (pendingDeleteId !== item.id) {
      resetPendingDelete();
      pendingDeleteId = item.id;
      button.classList.add('is-confirming');
      button.setAttribute('aria-label', `再次点击确认删除 ${item.name}`);
      button.title = '再次点击确认删除';
      showToast(`再次点击确认删除「${item.name}」`);
      pendingDeleteTimer = setTimeout(() => {
        resetPendingDelete();
        renderSaved();
      }, 3000);
      return;
    }
    resetPendingDelete();
    try {
      await api('/api/connections/delete', { id: item.id });
      showToast(`已删除「${item.name}」`);
      await loadConnections();
    } catch (error) {
      showError(els.savedError, `删除失败：${(error && error.message) || '未知错误'}`);
    }
  }

  /* ---------- 视图状态持久化（仅地址、用户名、证书选项） ---------- */

  function saveView() {
    try {
      localStorage.setItem(
        VIEW_KEY,
        JSON.stringify({
          url: els.urlInput.value.trim(),
          username: els.userInput.value.trim(),
          trustCert: els.trustCertInput.checked,
        }),
      );
    } catch {
      /* localStorage 不可用时忽略 */
    }
  }

  function restoreView() {
    try {
      const raw = localStorage.getItem(VIEW_KEY);
      if (!raw) return;
      const view = JSON.parse(raw);
      if (typeof view.url === 'string') els.urlInput.value = view.url;
      if (typeof view.username === 'string') els.userInput.value = view.username;
      els.trustCertInput.checked = view.trustCert === true;
    } catch {
      /* 忽略损坏的缓存 */
    }
  }

  /* ---------- 连接 ---------- */

  function setConnecting(busy, text) {
    els.connectBtn.disabled = busy;
    els.connectBtn.textContent = busy ? '连接中…' : '连接仓库';
    els.connectStatus.textContent = text || '';
    if (busy) setStatus('busy', '连接中');
  }

  async function doConnect() {
    clearError(els.connectError);
    const url = els.urlInput.value.trim();
    if (!url) {
      els.urlInput.setAttribute('aria-invalid', 'true');
      showError(els.connectError, '请输入 SVN 仓库地址');
      els.urlInput.focus();
      return;
    }
    els.urlInput.removeAttribute('aria-invalid');

    const candidate = {
      url,
      username: els.userInput.value.trim(),
      password: els.passInput.value,
      trustCert: els.trustCertInput.checked,
    };
    setConnecting(true, '正在验证地址与凭据…');
    try {
      const data = await api('/api/test', candidate);
      // 连接成功后服务端已加密保存该仓库，后续请求只带 profileId，页面不再保留密码
      conn =
        typeof data.profileId === 'string' && data.profileId
          ? {
              profileId: data.profileId,
              url: candidate.url,
              username: candidate.username,
              trustCert: candidate.trustCert,
            }
          : candidate;
      repo = data.repo;
      currentPath = [];
      selectedName = null;
      entries = [];
      setConnecting(false, '');
      showWorkspace();
      renderRepoBar();
      clearPreview();
      renderBreadcrumb();
      saveView();
      void loadConnections();
      await Promise.all([loadList(), loadLog()]);
      setStatus('ok', '已连接');
      showToast('已连接，仓库信息已保存');
    } catch (error) {
      setConnecting(false, '');
      setStatus('error', '连接失败');
      showError(els.connectError, (error && error.message) || '连接失败，请检查地址和凭据');
    }
  }

  function showWorkspace() {
    els.connectSection.hidden = true;
    els.workspace.hidden = false;
    els.disconnectBtn.hidden = false;
  }

  function disconnect() {
    conn = null;
    repo = null;
    entries = [];
    currentPath = [];
    selectedName = null;
    listSeq += 1;
    previewSeq += 1;
    logSeq += 1;
    resetPendingDelete();
    els.workspace.hidden = true;
    els.connectSection.hidden = false;
    els.disconnectBtn.hidden = true;
    els.passInput.value = '';
    els.passInput.type = 'password';
    els.togglePassBtn.setAttribute('aria-pressed', 'false');
    els.togglePassBtn.setAttribute('aria-label', '显示密码');
    setStatus('idle', '未连接');
    clearError(els.connectError);
    els.connectStatus.textContent = '';
    saveView();
    void loadConnections();
    (els.passInput.value ? els.passInput : els.urlInput).focus();
  }

  function renderRepoBar() {
    if (!repo) return;
    els.repoRoot.textContent = repo.root || repo.url || '—';
    els.repoRoot.title = repo.root || '';
    els.repoUrl.textContent = repo.url || '—';
    els.repoUrl.title = repo.url || '';
    els.repoRevision.textContent = repo.revision ? `HEAD r${repo.revision}` : 'HEAD';
  }

  /* ---------- 目录浏览 ---------- */

  function rootLabel() {
    if (!conn) return '仓库';
    try {
      const u = new URL(conn.url);
      const segments = u.pathname.split('/').filter(Boolean);
      if (segments.length) return decodeURIComponent(segments[segments.length - 1]);
      return u.hostname || '仓库';
    } catch {
      return '仓库';
    }
  }

  function fullDirUrl() {
    if (!conn) return '';
    const base = conn.url.replace(/\/+$/, '');
    if (!currentPath.length) return base;
    return `${base}/${currentPath.join('/')}`;
  }

  function renderDirUrl() {
    const text = fullDirUrl();
    els.dirFullUrl.textContent = text;
    els.dirFullUrl.title = text;
    // 地址较长时默认滚动到末尾，保证当前这一级目录可见
    els.dirFullUrl.scrollLeft = els.dirFullUrl.scrollWidth;
  }

  function renderBreadcrumb() {
    renderDirUrl();
    els.breadcrumb.textContent = '';
    const crumbs = [{ label: rootLabel(), parts: [] }];
    currentPath.forEach((segment, index) => {
      crumbs.push({ label: segment, parts: currentPath.slice(0, index + 1) });
    });
    crumbs.forEach((crumb, index) => {
      if (index > 0) {
        const sep = document.createElement('span');
        sep.className = 'crumb-sep';
        sep.textContent = '/';
        sep.setAttribute('aria-hidden', 'true');
        els.breadcrumb.appendChild(sep);
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'crumb';
      btn.textContent = crumb.label;
      btn.title = crumb.label;
      if (index === crumbs.length - 1) {
        btn.setAttribute('aria-current', 'page');
      } else {
        btn.addEventListener('click', () => navigateTo(crumb.parts));
      }
      els.breadcrumb.appendChild(btn);
    });
    els.upBtn.disabled = currentPath.length === 0;
  }

  function setListLoading(busy) {
    els.listLoading.hidden = !busy;
    if (busy) {
      els.listError.hidden = true;
      els.tableWrap.hidden = true;
      els.listEmpty.hidden = true;
      els.listCount.textContent = '';
    }
  }

  function renderTable(list) {
    els.fileTableBody.textContent = '';
    if (!list.length) {
      els.tableWrap.hidden = true;
      els.listEmpty.hidden = false;
      return;
    }
    els.listEmpty.hidden = true;
    els.tableWrap.hidden = false;

    for (const entry of list) {
      const tr = document.createElement('tr');
      tr.dataset.kind = entry.kind;

      const nameTd = document.createElement('td');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'entry-btn';
      const icon = entry.kind === 'dir' ? 'folder' : isImageName(entry.name) ? 'image' : 'file';
      btn.appendChild(iconSvg(icon));
      const nameSpan = document.createElement('span');
      nameSpan.className = 'entry-name';
      nameSpan.textContent = entry.name;
      nameSpan.title = entry.name;
      btn.appendChild(nameSpan);

      if (entry.kind === 'dir') {
        btn.setAttribute('aria-label', `${entry.name}，文件夹，进入目录`);
        btn.addEventListener('click', () => navigateTo([...currentPath, entry.name]));
      } else {
        btn.setAttribute('aria-label', `${entry.name}，文件，查看内容`);
        btn.addEventListener('click', () => selectFile(entry));
      }
      if (selectedName === entry.name && entry.kind === 'file') {
        tr.classList.add('is-selected');
        btn.setAttribute('aria-current', 'true');
      }
      nameTd.appendChild(btn);
      tr.appendChild(nameTd);

      const sizeTd = document.createElement('td');
      sizeTd.className = 'size';
      sizeTd.textContent = entry.kind === 'dir' ? '—' : formatBytes(entry.size);
      tr.appendChild(sizeTd);

      const dateTd = document.createElement('td');
      dateTd.className = 'date';
      dateTd.textContent = formatDate(entry.date);
      dateTd.title = entry.date || '';
      tr.appendChild(dateTd);

      const authorTd = document.createElement('td');
      authorTd.className = 'author';
      authorTd.textContent = entry.author || '—';
      authorTd.title = entry.author || '';
      tr.appendChild(authorTd);

      els.fileTableBody.appendChild(tr);
    }
  }

  async function loadList() {
    if (!conn) return;
    const seq = ++listSeq;
    setListLoading(true);
    try {
      const data = await api('/api/list', {
        ...conn,
        path: currentPath.join('/'),
        revision: 'HEAD',
      });
      if (seq !== listSeq) return;
      entries = data.entries;
      setListLoading(false);
      renderTable(entries);
      els.listCount.textContent = `${entries.length} 项`;
    } catch (error) {
      if (seq !== listSeq) return;
      setListLoading(false);
      entries = [];
      els.fileTableBody.textContent = '';
      els.tableWrap.hidden = true;
      els.listEmpty.hidden = true;
      showError(els.listError, `目录读取失败：${(error && error.message) || '未知错误'}`);
    }
  }

  function navigateTo(parts) {
    currentPath = parts;
    selectedName = null;
    clearPreview();
    renderBreadcrumb();
    loadList();
    loadLog();
  }

  /* ---------- 文件预览 ---------- */

  function clearPreview() {
    previewSeq += 1;
    els.previewMeta.textContent = '';
    els.previewError.hidden = true;
    els.previewLoading.hidden = true;
    els.previewBody.hidden = true;
    els.previewImage.hidden = true;
    els.previewImage.removeAttribute('src');
    els.previewText.hidden = true;
    els.previewText.textContent = '';
    els.previewBinary.hidden = true;
    els.previewEmpty.hidden = false;
  }

  function markSelected() {
    const rows = els.fileTableBody.querySelectorAll('tr');
    let index = 0;
    for (const entry of entries) {
      const row = rows[index];
      index += 1;
      if (!row) continue;
      const isSelected = entry.kind === 'file' && entry.name === selectedName;
      row.classList.toggle('is-selected', isSelected);
      const btn = row.querySelector('.entry-btn');
      if (btn) {
        if (isSelected) btn.setAttribute('aria-current', 'true');
        else btn.removeAttribute('aria-current');
      }
    }
  }

  function selectFile(entry) {
    selectedName = entry.name;
    markSelected();
    loadPreview(entry);
  }

  async function loadPreview(entry) {
    const seq = ++previewSeq;
    els.previewError.hidden = true;
    els.previewEmpty.hidden = true;
    els.previewBody.hidden = true;
    els.previewLoading.hidden = false;
    els.previewMeta.textContent = entry.name;
    const relativePath = [...currentPath, entry.name].join('/');
    try {
      const data = await api('/api/file', { ...conn, path: relativePath, revision: 'HEAD' });
      if (seq !== previewSeq) return;
      els.previewLoading.hidden = true;
      els.previewBody.hidden = false;
      els.previewImage.hidden = true;
      els.previewText.hidden = true;
      els.previewBinary.hidden = true;

      if (data.kind === 'text') {
        els.previewText.textContent = data.text;
        els.previewText.hidden = false;
        els.previewMeta.textContent = `${entry.name} · ${formatBytes(data.size)}${
          data.truncated ? ' · 已截断，仅显示前 4 MB' : ''
        }`;
      } else if (data.kind === 'image') {
        els.previewImage.src = data.dataUrl;
        els.previewImage.alt = `${entry.name} 图片预览`;
        els.previewImage.hidden = false;
        els.previewMeta.textContent = `${entry.name} · ${formatBytes(data.size)} · 图片`;
      } else {
        els.previewBinaryHint.textContent = `该文件为二进制内容（${formatBytes(data.size)}），暂不支持预览。`;
        els.previewBinary.hidden = false;
        els.previewMeta.textContent = `${entry.name} · ${formatBytes(data.size)} · 二进制文件`;
      }
    } catch (error) {
      if (seq !== previewSeq) return;
      els.previewLoading.hidden = true;
      els.previewEmpty.hidden = true;
      showError(els.previewError, `文件读取失败：${(error && error.message) || '未知错误'}`);
    }
  }

  /* ---------- 提交历史 ---------- */

  async function loadLog() {
    if (!conn) return;
    const seq = ++logSeq;
    els.logError.hidden = true;
    els.logList.textContent = '';
    els.logEmpty.hidden = true;
    els.logCount.textContent = '加载中…';
    try {
      const data = await api('/api/log', {
        ...conn,
        path: currentPath.join('/'),
        limit: 20,
      });
      if (seq !== logSeq) return;
      renderLog(data.entries);
    } catch (error) {
      if (seq !== logSeq) return;
      els.logCount.textContent = '';
      showError(els.logError, `提交历史读取失败：${(error && error.message) || '未知错误'}`);
    }
  }

  function renderLog(list) {
    els.logList.textContent = '';
    if (!list.length) {
      els.logCount.textContent = '';
      els.logEmpty.hidden = false;
      return;
    }
    els.logEmpty.hidden = true;
    els.logCount.textContent = `${list.length} 条`;
    for (const item of list) {
      const li = document.createElement('li');

      const top = document.createElement('div');
      top.className = 'log-top';

      const rev = document.createElement('span');
      rev.className = 'pill';
      rev.textContent = `r${item.revision}`;
      top.appendChild(rev);

      const author = document.createElement('span');
      author.className = 'log-author';
      author.textContent = item.author || '（未知作者）';
      top.appendChild(author);

      const date = document.createElement('span');
      date.textContent = formatDate(item.date);
      date.title = item.date || '';
      top.appendChild(date);

      li.appendChild(top);

      const msg = document.createElement('div');
      msg.className = 'log-msg';
      if (item.message) {
        msg.textContent = item.message;
      } else {
        msg.classList.add('is-empty');
        msg.textContent = '（无提交说明）';
      }
      li.appendChild(msg);
      els.logList.appendChild(li);
    }
  }

  /* ---------- 复制当前目录地址 ---------- */

  const COPY_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg>';
  const COPIED_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';
  let copyResetTimer = null;

  async function copyToClipboard(text) {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      /* 剪贴板接口不可用时回退到 execCommand */
    }
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand('copy');
      area.remove();
      return ok;
    } catch {
      return false;
    }
  }

  function flashCopied(copied) {
    if (copyResetTimer) clearTimeout(copyResetTimer);
    if (copied) {
      els.copyDirUrlBtn.classList.add('is-copied');
      els.copyDirUrlBtn.innerHTML = COPIED_ICON;
      els.copyDirUrlBtn.setAttribute('aria-label', '已复制当前目录地址');
      els.copyDirUrlBtn.title = '已复制';
      copyResetTimer = setTimeout(() => {
        els.copyDirUrlBtn.classList.remove('is-copied');
        els.copyDirUrlBtn.innerHTML = COPY_ICON;
        els.copyDirUrlBtn.setAttribute('aria-label', '复制当前目录地址');
        els.copyDirUrlBtn.title = '复制当前目录地址';
        copyResetTimer = null;
      }, 1500);
    }
  }

  /* ---------- 事件绑定 ---------- */

  els.copyDirUrlBtn.addEventListener('click', async () => {
    const text = fullDirUrl();
    if (!text) return;
    const ok = await copyToClipboard(text);
    if (ok) {
      flashCopied(true);
      showToast('已复制目录地址');
    } else {
      showToast('复制失败，请手动选中地址复制');
    }
  });

  els.connectForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void doConnect();
  });

  els.togglePassBtn.addEventListener('click', () => {
    const showing = els.passInput.type === 'text';
    els.passInput.type = showing ? 'password' : 'text';
    els.togglePassBtn.setAttribute('aria-pressed', String(!showing));
    els.togglePassBtn.setAttribute('aria-label', showing ? '显示密码' : '隐藏密码');
  });

  els.disconnectBtn.addEventListener('click', disconnect);

  els.themeBtn.addEventListener('click', () => {
    if (isThemeMenuOpen()) closeThemeMenu(true);
    else openThemeMenu();
  });

  els.themeBtn.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      openThemeMenu();
    }
  });

  els.themeMenu.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeThemeMenu(true);
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const options = [...els.themeOptions.querySelectorAll('.theme-option')];
    const current = options.indexOf(document.activeElement);
    if (current === -1) return;
    let next = current;
    if (event.key === 'ArrowDown') next = (current + 1) % options.length;
    else if (event.key === 'ArrowUp') next = (current - 1 + options.length) % options.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = options.length - 1;
    event.preventDefault();
    options[next].focus();
  });

  document.addEventListener('click', (event) => {
    if (!isThemeMenuOpen()) return;
    if (event.target instanceof Node && els.themePicker.contains(event.target)) return;
    closeThemeMenu(false);
  });

  els.refreshBtn.addEventListener('click', () => {
    if (!conn) return;
    void loadList();
    void loadLog();
    if (selectedName) {
      const entry = entries.find((item) => item.kind === 'file' && item.name === selectedName);
      if (entry) void loadPreview(entry);
    }
    showToast('已刷新');
  });

  els.upBtn.addEventListener('click', () => {
    if (!currentPath.length) return;
    navigateTo(currentPath.slice(0, -1));
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveView();
  });

  renderThemeOptions();
  applyTheme(readTheme(), false);
  restoreView();
  void loadConnections();
  if (els.urlInput.value && !els.userInput.value) {
    els.urlInput.focus();
  } else if (els.urlInput.value) {
    els.passInput.focus();
  } else {
    els.urlInput.focus();
  }
})();
