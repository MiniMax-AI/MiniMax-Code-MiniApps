/* SVN 仓库浏览器 — 客户端交互脚本。凭据仅保存在内存中，不落盘。 */
(() => {
  'use strict';

  const VIEW_KEY = 'svn-browser:view.v1';
  const $ = (id) => document.getElementById(id);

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
    connStatus: $('connStatus'),
    disconnectBtn: $('disconnectBtn'),
    workspace: $('workspace'),
    repoRoot: $('repoRoot'),
    repoUrl: $('repoUrl'),
    repoRevision: $('repoRevision'),
    refreshBtn: $('refreshBtn'),
    upBtn: $('upBtn'),
    breadcrumb: $('breadcrumb'),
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

  const ICONS = {
    folder:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7Z"/></svg>',
    file:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z"/><path d="M14 3v5h5"/></svg>',
    image:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.5"/><path d="m21 16-5-5-9 9"/></svg>',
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
      conn = candidate;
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
      await Promise.all([loadList(), loadLog()]);
      setStatus('ok', '已连接');
      showToast('已连接到仓库');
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

  function renderBreadcrumb() {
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

  /* ---------- 事件绑定 ---------- */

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

  restoreView();
  if (els.urlInput.value && !els.userInput.value) {
    els.urlInput.focus();
  } else if (els.urlInput.value) {
    els.passInput.focus();
  } else {
    els.urlInput.focus();
  }
})();
