(() => {
  'use strict';

  const THEMES = [
    { id: 'deep-black', name: '深空黑', kind: '深色', bg: '#101214', accent: '#9aa7b4' },
    { id: 'cloud-white', name: '云白', kind: '浅色', bg: '#e8e5de', accent: '#8a7f68' },
    { id: 'stratosphere-blue', name: '同温层蓝', kind: '深色', bg: '#0f1720', accent: '#6ea3d8' },
    { id: 'southern-star', name: '南极星蓝', kind: '深色', bg: '#0d1220', accent: '#7b8fd8' },
    { id: 'midnight-ceramic', name: '子夜镜瓷蓝', kind: '深色', bg: '#0b1719', accent: '#5fb0b8' },
    { id: 'arctic-green', name: '极光绿', kind: '深色', bg: '#0c1712', accent: '#62b383' },
    { id: 'nebula-green', name: '星辰绿', kind: '深色', bg: '#0a1614', accent: '#4fae9a' },
    { id: 'sunbathe-yellow', name: '云初黄', kind: '深色', bg: '#16150c', accent: '#c9b24a' },
    { id: 'sunlight-gold', name: '曙光金', kind: '深色', bg: '#19120b', accent: '#d69a45' },
    { id: 'afterglow-orange', name: '霞光橙', kind: '深色', bg: '#1a110d', accent: '#d2774a' },
    { id: 'nebula-red', name: 'M42星云红', kind: '深色', bg: '#190d0f', accent: '#c96874' },
    { id: 'first-light-kiss', name: '镜空粉', kind: '深色', bg: '#191015', accent: '#d084a8' },
    { id: 'far-sky-violet', name: '远空紫', kind: '深色', bg: '#14101c', accent: '#9a82d6' },
    { id: 'moon-silver', name: '月辉银', kind: '深色', bg: '#131517', accent: '#aab4bf' },
  ];

  const VIEW_KEY = 'svn-admin.view.v1';
  const RANGE_LABELS = { 30: '近 30 天', 90: '近 90 天', 365: '近 1 年', all: '全部时间' };
  const RECENT_PREVIEW_COUNT = 15;

  const $ = (id) => document.getElementById(id);

  const state = {
    theme: 'deep-black',
    configured: false,
    connection: null,
    draft: null,
    overview: null,
    capacity: null,
    activity: null,
    range: '90',
    repo: 'all',
    search: '',
    expandedRecent: false,
    loading: { overview: false, capacity: false, activity: false },
    errors: { overview: null, capacity: null, activity: null },
    trustFingerprint: null,
    viewMode: 'loading',
  };

  /* ---------- persistence ---------- */

  function loadSavedView() {
    try {
      const raw = localStorage.getItem(VIEW_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (saved && typeof saved === 'object') {
        if (THEMES.some((t) => t.id === saved.theme)) state.theme = saved.theme;
        if (['30', '90', '365', 'all'].includes(String(saved.range))) state.range = String(saved.range);
        if (typeof saved.repo === 'string' && saved.repo) state.repo = saved.repo;
        if (typeof saved.search === 'string') state.search = saved.search;
      }
    } catch {
      /* ignore corrupt storage */
    }
    if (!localStorage.getItem(VIEW_KEY)) {
      const prefersLight = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches;
      state.theme = prefersLight ? 'cloud-white' : 'deep-black';
    }
  }

  function saveView() {
    try {
      localStorage.setItem(
        VIEW_KEY,
        JSON.stringify({ theme: state.theme, range: state.range, repo: state.repo, search: state.search }),
      );
    } catch {
      /* storage unavailable */
    }
  }

  /* ---------- DOM helpers ---------- */

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function show(node, visible) {
    node.hidden = !visible;
  }

  /* ---------- formatting ---------- */

  function formatBytes(bytes) {
    if (bytes === null || bytes === undefined || !Number.isFinite(Number(bytes))) return '—';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let value = Number(bytes);
    let idx = 0;
    while (value >= 1024 && idx < units.length - 1) {
      value /= 1024;
      idx += 1;
    }
    const text = idx === 0 || value >= 100 ? Math.round(value).toString() : value.toFixed(1);
    return `${text} ${units[idx]}`;
  }

  function formatNumber(n) {
    if (n === null || n === undefined || !Number.isFinite(Number(n))) return '—';
    return Number(n).toLocaleString('zh-CN');
  }

  function formatDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    const p = (v) => String(v).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function shanghaiToday() {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  }

  function addDays(ymd, delta) {
    const d = new Date(`${ymd}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + delta);
    return d.toISOString().slice(0, 10);
  }

  function addMonths(ym, delta) {
    const [y, m] = ym.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 7);
  }

  /* ---------- theme ---------- */

  function applyTheme(id, persist) {
    if (!THEMES.some((t) => t.id === id)) id = 'deep-black';
    state.theme = id;
    document.documentElement.setAttribute('data-theme', id);
    for (const btn of $('theme-grid').querySelectorAll('button[data-theme-id]')) {
      btn.setAttribute('aria-pressed', btn.dataset.themeId === id ? 'true' : 'false');
    }
    if (persist) saveView();
  }

  function renderThemeGrid() {
    const grid = $('theme-grid');
    clear(grid);
    for (const theme of THEMES) {
      const btn = el('button', 'theme-swatch');
      btn.type = 'button';
      btn.dataset.themeId = theme.id;
      btn.setAttribute('aria-pressed', theme.id === state.theme ? 'true' : 'false');
      const chip = el('span', 'swatch-chip');
      chip.style.setProperty('--sw-bg', theme.bg);
      chip.style.setProperty('--sw-accent', theme.accent);
      chip.appendChild(el('i'));
      const nameWrap = el('span', 'swatch-name');
      nameWrap.appendChild(el('span', '', theme.name));
      nameWrap.appendChild(el('small', '', theme.kind));
      btn.appendChild(chip);
      btn.appendChild(nameWrap);
      btn.addEventListener('click', () => applyTheme(theme.id, true));
      grid.appendChild(btn);
    }
  }

  function setThemePanel(open) {
    show($('theme-panel'), open);
    $('theme-btn').setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      const active = $('theme-grid').querySelector('button[aria-pressed="true"]');
      if (active) active.focus();
    }
  }

  /* ---------- status ---------- */

  let statusTimer = null;
  function showStatus(message, kind) {
    const node = $('global-status');
    node.textContent = message;
    node.className = `status-line${kind ? ` ${kind}` : ''}`;
    node.hidden = !message;
    if (statusTimer) clearTimeout(statusTimer);
    if (message) {
      statusTimer = setTimeout(() => {
        node.hidden = true;
      }, 4500);
    }
  }

  function setPill(node, text, kind) {
    node.textContent = text;
    node.className = `pill${kind ? ` ${kind}` : ''}`;
    node.hidden = !text;
  }

  /* ---------- network ---------- */

  async function api(path, options = {}) {
    const init = { method: options.method || 'GET', headers: {} };
    if (options.body !== undefined) {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }
    let response;
    try {
      response = await fetch(path, init);
    } catch {
      const err = new Error('无法连接本地服务');
      err.code = 'LOCAL_SERVICE_UNREACHABLE';
      throw err;
    }
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (!response.ok || (data && data.ok === false)) {
      const err = new Error((data && data.message) || `请求失败（${response.status}）`);
      err.code = (data && data.code) || `HTTP_${response.status}`;
      err.fingerprint = data && data.fingerprint;
      throw err;
    }
    return data;
  }

  /* ---------- view switching ---------- */

  function updateHeader() {
    const conn = state.connection;
    if (state.configured && conn) {
      $('subtitle').textContent = `${conn.username}@${conn.host}:${conn.port} · 只读模式`;
      show($('refresh-btn'), true);
      show($('settings-btn'), true);
      if (!state.loading.overview && !state.errors.overview) {
        setPill($('conn-pill'), '连接正常', 'ok');
      }
    } else {
      $('subtitle').textContent = '只读监控 · 尚未配置连接';
      show($('refresh-btn'), false);
      show($('settings-btn'), false);
      setPill($('conn-pill'), '未配置', 'warn');
    }
  }

  function showSetup(cancelable) {
    state.viewMode = 'setup';
    show($('setup-view'), true);
    show($('dashboard-view'), false);
    show($('setup-cancel'), Boolean(cancelable && state.configured));
    show($('form-error'), false);
    show($('trust-box'), false);
    state.trustFingerprint = null;
    const saved = state.draft || state.connection;
    if (saved) {
      $('conn-host').value = saved.host || '';
      $('conn-port').value = saved.port || '';
      $('conn-user').value = saved.username || '';
      $('conn-password').value = '';
      $('conn-password').placeholder = saved.hasPassword ? '••••••••（已保存，留空沿用）' : '输入 SSH 登录密码';
    } else {
      if (!$('conn-port').value) $('conn-port').value = '22';
    }
    updateHeader();
  }

  function showDashboard() {
    state.viewMode = 'dashboard';
    show($('setup-view'), false);
    show($('dashboard-view'), true);
    updateHeader();
  }

  /* ---------- connection form ---------- */

  function formConnectionPayload() {
    const port = Number($('conn-port').value);
    const payload = {
      host: $('conn-host').value.trim(),
      port: $('conn-port').value === '' ? '' : port,
      username: $('conn-user').value.trim(),
      password: $('conn-password').value,
    };
    return payload;
  }

  function validateForm(payload) {
    if (!payload.host) return '请填写主机地址';
    if (!Number.isInteger(payload.port) || payload.port < 1 || payload.port > 65535) return '端口需为 1–65535 的整数';
    if (!payload.username) return '请填写用户名';
    if (!payload.password) {
      const matchesSaved = (saved) =>
        Boolean(saved) &&
        saved.hasPassword &&
        saved.host === payload.host &&
        saved.port === payload.port &&
        saved.username === payload.username;
      if (!matchesSaved(state.connection) && !matchesSaved(state.draft)) return '请填写登录密码';
    }
    return null;
  }

  function setFormError(message) {
    const node = $('form-error');
    node.textContent = message || '';
    node.hidden = !message;
  }

  function showTrustPrompt(fingerprint) {
    if (!fingerprint) {
      setFormError('服务器未返回主机指纹，连接已中止');
      return;
    }
    state.trustFingerprint = fingerprint;
    $('trust-fingerprint').textContent = fingerprint;
    show($('trust-box'), true);
    const trustBtn = $('trust-confirm');
    trustBtn.disabled = false;
    trustBtn.focus();
  }

  function hostKeyMismatchMessage(error) {
    const message = error.message || '服务器返回的主机指纹与已保存的不一致，连接已中止';
    return `${message}${error.fingerprint ? `（服务器指纹：${error.fingerprint}）` : ''}。如果不是你更换了服务器，请先核对服务器身份。`;
  }

  async function submitConnection(trustFingerprint) {
    const payload = formConnectionPayload();
    const validationError = validateForm(payload);
    if (validationError) {
      setFormError(validationError);
      return;
    }
    setFormError('');
    show($('trust-box'), false);
    const saveBtn = $('save-connection');
    const trustBtn = $('trust-confirm');
    saveBtn.disabled = true;
    trustBtn.disabled = true;
    const oldLabel = saveBtn.textContent;
    saveBtn.textContent = '连接中…';
    try {
      const body = { ...payload };
      if (trustFingerprint) body.trustFingerprint = trustFingerprint;
      const result = await api('/api/connection', { method: 'POST', body });
      state.connection = result.connection;
      state.draft = result.connection;
      state.configured = true;
      state.trustFingerprint = null;
      $('conn-password').value = '';
      showStatus('连接已保存，正在读取仓库数据…', 'ok');
      showDashboard();
      await loadAll(false);
    } catch (error) {
      if (error.code === 'HOST_KEY_UNKNOWN') {
        showTrustPrompt(error.fingerprint);
        return;
      }
      if (error.code === 'HOST_KEY_MISMATCH') {
        setFormError(hostKeyMismatchMessage(error));
        return;
      }
      setFormError(error.message || '连接失败');
    } finally {
      saveBtn.disabled = false;
      trustBtn.disabled = false;
      saveBtn.textContent = oldLabel;
    }
  }

  /* ---------- overview ---------- */

  function renderKPIs() {
    const overview = state.overview;
    const activity = state.activity;
    if (!overview) {
      $('kpi-repos').textContent = '—';
      $('kpi-repos-sub').textContent = state.errors.overview ? '读取失败' : '等待加载';
      $('kpi-size').textContent = '—';
      $('kpi-size-sub').textContent = state.errors.overview ? '读取失败' : '等待加载';
      $('kpi-disk').textContent = '—';
      $('kpi-disk-sub').textContent = state.errors.overview ? '读取失败' : '等待加载';
      updateCommitKpi();
      return;
    }
    $('kpi-repos').textContent = formatNumber(overview.totals.repos);
    $('kpi-repos-sub').textContent = `累计 ${formatNumber(overview.totals.revisions)} 个版本`;
    $('kpi-size').textContent = formatBytes(overview.totals.sizeBytes);
    $('kpi-size-sub').textContent = `数据目录 ${overview.svnRoot || '/data/svncode'}`;
    if (overview.disk) {
      $('kpi-disk').textContent = formatBytes(overview.disk.availBytes);
      $('kpi-disk-sub').textContent = `共 ${formatBytes(overview.disk.totalBytes)} · 已用 ${overview.disk.usedPercent}%`;
    } else {
      $('kpi-disk').textContent = '—';
      $('kpi-disk-sub').textContent = '未获取到磁盘信息';
    }
    updateCommitKpi();
  }

  function updateCommitKpi() {
    $('kpi-commits-label').textContent = `${RANGE_LABELS[state.range]}提交`;
    const activity = state.activity;
    if (state.loading.activity && !activity) {
      $('kpi-commits').textContent = '—';
      $('kpi-commits-sub').textContent = '正在统计';
      return;
    }
    if (state.errors.activity && !activity) {
      $('kpi-commits').textContent = '—';
      $('kpi-commits-sub').textContent = '读取失败';
      return;
    }
    if (!activity) {
      $('kpi-commits').textContent = '—';
      $('kpi-commits-sub').textContent = '等待加载';
      return;
    }
    $('kpi-commits').textContent = formatNumber(activity.totalCommits);
    $('kpi-commits-sub').textContent = `${formatNumber(activity.authorCount)} 位作者 · ${formatNumber(activity.activeRepos)} 个仓库活跃`;
  }

  function renderService() {
    const overview = state.overview;
    const pill = $('service-state');
    if (!overview) {
      pill.textContent = state.errors.overview ? '读取失败' : '加载中';
      pill.className = `pill${state.errors.overview ? ' danger' : ''}`;
      $('service-meta').textContent = state.errors.overview ? '无法读取 svnserve 状态' : '正在读取服务状态…';
      $('service-port').textContent = '—';
      $('service-pid').textContent = '—';
      $('service-cmd').textContent = '—';
      $('service-conn').textContent = state.connection
        ? `${state.connection.host}:${state.connection.port}`
        : '—';
      return;
    }
    const svc = overview.service || {};
    if (svc.running && svc.listening) {
      pill.textContent = '运行中';
      pill.className = 'pill ok';
    } else if (svc.listening) {
      pill.textContent = '监听中';
      pill.className = 'pill warn';
    } else if (svc.running) {
      pill.textContent = '未监听 3690';
      pill.className = 'pill warn';
    } else {
      pill.textContent = '未运行';
      pill.className = 'pill danger';
    }
    $('service-meta').textContent = svc.running
      ? `最近采集 ${formatDateTime(overview.generatedAt)}${svc.startText ? ` · 进程时间 ${svc.startText}` : ''}`
      : `未发现 svnserve 进程 · 最近采集 ${formatDateTime(overview.generatedAt)}`;
    $('service-port').textContent = svc.listening ? '3690 已监听' : '3690 未监听';
    $('service-pid').textContent = svc.pid ? String(svc.pid) : '—';
    $('service-cmd').textContent = svc.command || '—';
    $('service-conn').textContent = `${overview.connection.username}@${overview.connection.host}:${overview.connection.port}`;
  }

  function renderRepos() {
    const overview = state.overview;
    const loadingNode = $('repos-loading');
    const errorNode = $('repos-error');
    const emptyNode = $('repos-empty');
    const tableWrap = $('repos-table-wrap');
    const body = $('repos-body');

    show(loadingNode, state.loading.overview && !overview);
    if (state.errors.overview) {
      renderStateError(errorNode, state.errors.overview.message || '读取仓库信息失败', () => loadOverview(true));
      show(errorNode, true);
    } else {
      show(errorNode, false);
    }
    if (!overview) {
      show(emptyNode, false);
      show(tableWrap, false);
      clear(body);
      $('repos-count').textContent = '0';
      return;
    }
    const repos = overview.repos || [];
    const needle = state.search.trim().toLowerCase();
    const filtered = needle ? repos.filter((r) => r.name.toLowerCase().includes(needle)) : repos;
    $('repos-count').textContent = needle ? `${filtered.length} / ${repos.length}` : String(repos.length);
    if (!filtered.length) {
      emptyNode.textContent = repos.length ? '没有匹配的仓库' : '服务器上还没有仓库';
      show(emptyNode, true);
      show(tableWrap, false);
      clear(body);
      return;
    }
    show(emptyNode, false);
    show(tableWrap, true);
    clear(body);
    for (const repo of filtered) {
      const tr = el('tr');
      const nameCell = el('td');
      nameCell.appendChild(el('span', 'repo-name', repo.name));
      if (repo.dbSizeBytes !== null && repo.dbSizeBytes !== undefined) {
        nameCell.appendChild(el('span', 'cell-sub', `db ${formatBytes(repo.dbSizeBytes)}`));
      }
      tr.appendChild(nameCell);

      const urlCell = el('td', 'url-cell mono', repo.url);
      tr.appendChild(urlCell);

      const revCell = el('td', 'num mono', repo.revision !== null ? `r${repo.revision}` : '—');
      tr.appendChild(revCell);

      const timeCell = el('td');
      const time = el('span', '', formatDateTime(repo.lastChangedAt));
      time.title = repo.lastChangedRaw || '';
      timeCell.appendChild(time);
      if (repo.lastChangedBy) timeCell.appendChild(el('span', 'cell-sub', `by ${repo.lastChangedBy}`));
      tr.appendChild(timeCell);

      tr.appendChild(el('td', 'num', formatBytes(repo.sizeBytes)));

      const actionCell = el('td');
      const btn = el('button', 'btn secondary link-btn', '查看提交');
      btn.type = 'button';
      btn.setAttribute('aria-label', `查看 ${repo.name} 的提交记录`);
      btn.addEventListener('click', () => {
        state.repo = repo.name;
        state.expandedRecent = false;
        const select = $('activity-repo');
        if (![...select.options].some((o) => o.value === repo.name)) {
          const opt = el('option', '', repo.name);
          opt.value = repo.name;
          select.appendChild(opt);
        }
        select.value = repo.name;
        saveView();
        loadActivity(false);
        const section = $('activity-title').closest('section');
        const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        section.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
      });
      actionCell.appendChild(btn);
      tr.appendChild(actionCell);
      body.appendChild(tr);
    }
  }

  function renderRepoOptions() {
    const select = $('activity-repo');
    const names = (state.overview?.repos || []).map((r) => r.name).sort((a, b) => a.localeCompare(b));
    const previous = state.repo;
    clear(select);
    const allOpt = el('option', '', '全部仓库');
    allOpt.value = 'all';
    select.appendChild(allOpt);
    for (const name of names) {
      const opt = el('option', '', name);
      opt.value = name;
      select.appendChild(opt);
    }
    if (previous !== 'all' && !names.includes(previous)) {
      state.repo = 'all';
      saveView();
    }
    select.value = state.repo;
  }

  function renderStateError(container, message, onRetry) {
    clear(container);
    container.appendChild(el('span', '', message));
    const retry = el('button', 'btn secondary link-btn', '重试');
    retry.type = 'button';
    retry.addEventListener('click', onRetry);
    container.appendChild(retry);
  }

  async function loadOverview(force) {
    state.loading.overview = true;
    state.errors.overview = null;
    renderKPIs();
    renderService();
    renderRepos();
    updateHeader();
    if (state.configured) setPill($('conn-pill'), '读取中', 'warn');
    try {
      const data = await api(`/api/overview${force ? '?refresh=1' : ''}`);
      state.overview = data;
      renderRepoOptions();
      renderKPIs();
      renderService();
      renderRepos();
      if (state.configured) setPill($('conn-pill'), '连接正常', 'ok');
      const generated = $('generated-at');
      if (generated) generated.textContent = `数据采集于 ${formatDateTime(data.generatedAt)}`;
    } catch (error) {
      state.overview = null;
      state.errors.overview = error;
      renderKPIs();
      renderService();
      renderRepos();
      if (state.configured) setPill($('conn-pill'), '连接失败', 'danger');
    } finally {
      state.loading.overview = false;
      show($('repos-loading'), false);
      renderKPIs();
      renderService();
      renderRepos();
      updateHeader();
      syncRefreshButton();
    }
  }

  /* ---------- capacity ---------- */

  function renderBars(container, items) {
    clear(container);
    const max = items.reduce((m, item) => Math.max(m, item.value), 0);
    for (const item of items) {
      const row = el('div', 'bar-row');
      row.title = item.title || item.label;
      if (item.ariaLabel) row.setAttribute('aria-label', item.ariaLabel);
      const label = el('span', 'bar-label', item.label);
      label.title = item.label;
      row.appendChild(label);
      const track = el('span', 'bar-track');
      const fill = el('i', 'bar-fill');
      fill.style.width = max > 0 ? `${Math.max((item.value / max) * 100, item.value > 0 ? 2 : 0)}%` : '0%';
      track.appendChild(fill);
      row.appendChild(track);
      row.appendChild(el('span', 'bar-value', item.valueText));
      container.appendChild(row);
    }
  }

  function renderCapacity() {
    const loadingNode = $('capacity-loading');
    const errorNode = $('capacity-error');
    const content = $('capacity-content');
    show(loadingNode, state.loading.capacity && !state.capacity);
    if (state.errors.capacity) {
      renderStateError(errorNode, state.errors.capacity.message || '读取容量信息失败', () => loadCapacity(true));
      show(errorNode, true);
    } else {
      show(errorNode, false);
    }
    const data = state.capacity;
    if (!data) {
      show(content, false);
      return;
    }
    show(content, true);
    const disk = data.disk;
    if (disk) {
      const pct = Math.max(0, Math.min(100, disk.usedPercent || 0));
      $('disk-text').textContent = `已用 ${pct}%`;
      $('disk-meter').setAttribute('aria-valuenow', String(Math.round(pct)));
      $('disk-meter-fill').style.width = `${pct}%`;
      $('disk-detail').textContent = `已用 ${formatBytes(disk.usedBytes)} / 共 ${formatBytes(disk.totalBytes)}，剩余 ${formatBytes(disk.availBytes)}（挂载点 ${disk.mount}）`;
    } else {
      $('disk-text').textContent = '未获取到磁盘信息';
      $('disk-meter').setAttribute('aria-valuenow', '0');
      $('disk-meter-fill').style.width = '0%';
      $('disk-detail').textContent = '—';
    }
    const total = data.totals.sizeBytes || 0;
    const repos = [...(data.repos || [])].sort((a, b) => (b.sizeBytes || 0) - (a.sizeBytes || 0));
    renderBars(
      $('size-bars'),
      repos.map((repo) => {
        const size = repo.sizeBytes || 0;
        const share = total > 0 ? Math.round((size / total) * 1000) / 10 : 0;
        return {
          label: repo.name,
          value: size,
          valueText: formatBytes(size),
          title: `${repo.name}：${formatBytes(size)}（占仓库总量 ${share}%）`,
          ariaLabel: `${repo.name} 占用 ${formatBytes(size)}，占 ${share}%`,
        };
      }),
    );
    const history = data.history || [];
    const note = $('capacity-history');
    if (history.length <= 1) {
      note.textContent = '已记录本次容量采样；之后每次打开看板会自动积累容量历史。';
    } else {
      const first = history[0];
      const last = history[history.length - 1];
      const repoDelta = (last.totalSizeBytes || 0) - (first.totalSizeBytes || 0);
      const diskDelta = (last.diskUsedBytes || 0) - (first.diskUsedBytes || 0);
      const sign = (v) => `${v >= 0 ? '+' : '-'}${formatBytes(Math.abs(v))}`;
      note.textContent = `容量采样 ${history.length} 次（${formatDateTime(first.at)} 起）：仓库占用 ${sign(repoDelta)}，磁盘已用 ${sign(diskDelta)}。`;
    }
  }

  async function loadCapacity(force) {
    state.loading.capacity = true;
    state.errors.capacity = null;
    show($('capacity-loading'), !state.capacity);
    show($('capacity-error'), false);
    try {
      state.capacity = await api(`/api/capacity${force ? '?refresh=1' : ''}`);
    } catch (error) {
      state.capacity = null;
      state.errors.capacity = error;
    } finally {
      state.loading.capacity = false;
      renderCapacity();
      syncRefreshButton();
    }
  }

  /* ---------- activity ---------- */

  function buildBuckets(daily, range) {
    const map = new Map(daily.map((d) => [d.date, d.count]));
    const today = shanghaiToday();
    const buckets = [];
    if (range === '30' || range === '90') {
      const days = Number(range);
      const start = addDays(today, -(days - 1));
      if (range === '30') {
        for (let i = 0; i < days; i += 1) {
          const date = addDays(start, i);
          buckets.push({ key: date, label: date.slice(5), count: map.get(date) || 0 });
        }
      } else {
        const total = new Map();
        for (let i = 0; i < days; i += 1) {
          const date = addDays(start, i);
          const idx = Math.floor(i / 7);
          total.set(idx, (total.get(idx) || 0) + (map.get(date) || 0));
          if (i % 7 === 0) buckets.push({ key: date, label: date.slice(5), count: 0, idx });
        }
        for (const b of buckets) b.count = total.get(b.idx) || 0;
      }
      return buckets;
    }
    let dates = daily.map((d) => d.date);
    let endMonth = today.slice(0, 7);
    let startMonth = addMonths(endMonth, -11);
    if (dates.length) {
      const earliest = dates.reduce((a, b) => (a < b ? a : b)).slice(0, 7);
      const latest = dates.reduce((a, b) => (a > b ? a : b)).slice(0, 7);
      if (latest > endMonth) endMonth = latest;
      if (range === 'all') startMonth = earliest;
      else if (earliest < startMonth) startMonth = earliest;
    }
    const monthTotals = new Map();
    for (const d of daily) {
      const m = d.date.slice(0, 7);
      monthTotals.set(m, (monthTotals.get(m) || 0) + d.count);
    }
    let cur = startMonth;
    let guard = 0;
    while (cur <= endMonth && guard < 180) {
      buckets.push({ key: cur, label: cur, count: monthTotals.get(cur) || 0 });
      cur = addMonths(cur, 1);
      guard += 1;
    }
    return buckets;
  }

  function renderCommitChart(activity) {
    const chart = $('commit-chart');
    const axis = $('chart-axis');
    clear(chart);
    clear(axis);
    const buckets = buildBuckets(activity.daily || [], state.range);
    chart.setAttribute('aria-label', `提交趋势柱状图，${RANGE_LABELS[state.range]}共 ${activity.totalCommits} 次提交`);
    if (!buckets.length) {
      $('chart-peak').textContent = '暂无趋势数据';
      $('chart-range-label').textContent = '';
      return;
    }
    const max = buckets.reduce((m, b) => Math.max(m, b.count), 0);
    const peak = buckets.find((b) => b.count === max && max > 0);
    for (const bucket of buckets) {
      const col = el('div', 'col');
      col.title = `${bucket.label}：${bucket.count} 次提交`;
      const fill = el('span', `col-fill${bucket.count === 0 ? ' zero' : ''}`);
      if (bucket.count > 0 && max > 0) {
        fill.style.height = `${Math.max((bucket.count / max) * 100, 4)}%`;
      }
      col.appendChild(fill);
      chart.appendChild(col);
    }
    const first = buckets[0];
    const last = buckets[buckets.length - 1];
    axis.appendChild(el('span', '', first.label));
    if (buckets.length > 2) axis.appendChild(el('span', '', buckets[Math.floor((buckets.length - 1) / 2)].label));
    axis.appendChild(el('span', '', last.label));
    $('chart-range-label').textContent =
      state.range === '30' || state.range === '90'
        ? `${first.key} → ${last.key}`
        : `${first.key} → ${last.key}（按月）`;
    $('chart-peak').textContent =
      max > 0
        ? `区间共 ${formatNumber(activity.totalCommits)} 次提交 · 峰值 ${max} 次（${peak.label}）`
        : `区间共 0 次提交`;

    const dailyWrap = $('daily-table');
    clear(dailyWrap);
    const daily = [...(activity.daily || [])].sort((a, b) => b.date.localeCompare(a.date));
    if (!daily.length) {
      dailyWrap.appendChild(el('p', 'muted small', '没有每日数据'));
    } else {
      const table = el('table', 'mini-table');
      const thead = el('thead');
      const hr = el('tr');
      const th1 = el('th', '', '日期');
      th1.scope = 'col';
      const th2 = el('th', '', '提交数');
      th2.scope = 'col';
      hr.appendChild(th1);
      hr.appendChild(th2);
      thead.appendChild(hr);
      table.appendChild(thead);
      const tbody = el('tbody');
      for (const d of daily) {
        const tr = el('tr');
        tr.appendChild(el('td', '', d.date));
        tr.appendChild(el('td', '', formatNumber(d.count)));
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      dailyWrap.appendChild(table);
    }
  }

  function renderRecent(activity) {
    const body = $('recent-body');
    const toggle = $('recent-toggle');
    clear(body);
    const recent = activity.recent || [];
    const visible = state.expandedRecent ? recent : recent.slice(0, RECENT_PREVIEW_COUNT);
    for (const commit of visible) {
      const tr = el('tr');
      tr.appendChild(el('td', 'num', formatDateTime(commit.date)));
      tr.appendChild(el('td', 'repo-name', commit.repo));
      tr.appendChild(el('td', 'num mono', `r${commit.revision}`));
      tr.appendChild(el('td', '', commit.author));
      const raw = commit.message || '（无提交说明）';
      const trimmed = raw.length > 140 ? `${raw.slice(0, 140)}…` : raw;
      const msg = el('td', 'msg-cell', trimmed);
      msg.title = raw;
      tr.appendChild(msg);
      body.appendChild(tr);
    }
    if (recent.length > RECENT_PREVIEW_COUNT) {
      show(toggle, true);
      toggle.textContent = state.expandedRecent ? '收起' : `显示全部（${recent.length}）`;
      toggle.setAttribute('aria-expanded', state.expandedRecent ? 'true' : 'false');
    } else {
      show(toggle, false);
    }
  }

  function renderActivity() {
    const loadingNode = $('activity-loading');
    const errorNode = $('activity-error');
    const emptyNode = $('activity-empty');
    const content = $('activity-content');

    show(loadingNode, state.loading.activity && !state.activity);
    if (state.errors.activity) {
      renderStateError(errorNode, state.errors.activity.message || '读取提交记录失败', () => loadActivity(true));
      show(errorNode, true);
    } else {
      show(errorNode, false);
    }
    updateCommitKpi();
    const data = state.activity;
    if (!data) {
      show(content, false);
      show(emptyNode, false);
      return;
    }
    if (!data.totalCommits) {
      show(content, false);
      show(emptyNode, true);
      emptyNode.textContent =
        state.repo === 'all' ? `${RANGE_LABELS[state.range]}内没有提交记录` : `仓库 ${state.repo} 在${RANGE_LABELS[state.range]}内没有提交记录`;
      return;
    }
    show(emptyNode, false);
    show(content, true);
    $('activity-total').textContent = formatNumber(data.totalCommits);
    $('activity-repos').textContent = formatNumber(data.activeRepos);
    $('activity-authors').textContent = formatNumber(data.authorCount);
    renderCommitChart(data);
    const authors = (data.byAuthor || []).slice(0, 10);
    const maxAuthor = authors.reduce((m, a) => Math.max(m, a.count), 0);
    renderBars(
      $('author-bars'),
      authors.map((a) => ({
        label: a.author,
        value: a.count,
        valueText: `${formatNumber(a.count)} 次`,
        title: `${a.author}：${a.count} 次提交`,
        ariaLabel: `${a.author} 提交 ${a.count} 次`,
      })),
    );
    if (!authors.length) clear($('author-bars'));
    void maxAuthor;
    renderRecent(data);
  }

  async function loadActivity(force) {
    state.loading.activity = true;
    state.errors.activity = null;
    show($('activity-loading'), !state.activity);
    show($('activity-error'), false);
    updateCommitKpi();
    syncRangeButtons();
    try {
      const params = new URLSearchParams({ days: state.range, repo: state.repo });
      if (force) params.set('refresh', '1');
      state.activity = await api(`/api/activity?${params.toString()}`);
      renderRecent(state.activity);
    } catch (error) {
      if (error.code === 'UNKNOWN_REPO' && state.repo !== 'all') {
        state.repo = 'all';
        $('activity-repo').value = 'all';
        saveView();
        state.loading.activity = false;
        return loadActivity(force);
      }
      state.activity = null;
      state.errors.activity = error;
    } finally {
      state.loading.activity = false;
      renderActivity();
      syncRefreshButton();
    }
  }

  function syncRangeButtons() {
    for (const btn of $('range-group').querySelectorAll('button[data-days]')) {
      btn.setAttribute('aria-pressed', btn.dataset.days === state.range ? 'true' : 'false');
    }
  }

  /* ---------- orchestration ---------- */

  async function loadAll(force) {
    syncRefreshButton();
    await Promise.all([loadOverview(force), loadCapacity(force), loadActivity(force)]);
    syncRefreshButton();
    if (force) showStatus('数据已刷新', 'ok');
  }

  function syncRefreshButton() {
    const btn = $('refresh-btn');
    const busy = state.loading.overview || state.loading.capacity || state.loading.activity;
    btn.disabled = busy;
    const label = btn.querySelector('span');
    if (label) label.textContent = busy ? '刷新中…' : '刷新';
  }

  async function init() {
    loadSavedView();
    applyTheme(state.theme, false);
    renderThemeGrid();
    $('repo-search').value = state.search;
    syncRangeButtons();

    try {
      const info = await api('/api/state');
      state.connection = info.connection;
      state.draft = info.draft || null;
      state.configured = Boolean(info.configured);
    } catch (error) {
      state.configured = false;
      showSetup(false);
      setFormError(`无法读取连接配置：${error.message}`);
      return;
    }

    if (state.configured) {
      showDashboard();
      await loadAll(false);
    } else {
      showSetup(false);
    }
  }

  /* ---------- event wiring ---------- */

  $('theme-btn').addEventListener('click', () => {
    setThemePanel($('theme-panel').hidden);
  });
  $('theme-close').addEventListener('click', () => {
    setThemePanel(false);
    $('theme-btn').focus();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !$('theme-panel').hidden) {
      setThemePanel(false);
      $('theme-btn').focus();
    }
  });

  $('connection-form').addEventListener('submit', (event) => {
    event.preventDefault();
    submitConnection(null);
  });
  $('trust-confirm').addEventListener('click', () => {
    if (state.trustFingerprint) submitConnection(state.trustFingerprint);
  });
  $('trust-cancel').addEventListener('click', () => {
    state.trustFingerprint = null;
    show($('trust-box'), false);
    $('conn-password').focus();
  });
  $('setup-cancel').addEventListener('click', () => {
    state.trustFingerprint = null;
    show($('trust-box'), false);
    setFormError('');
    showDashboard();
    if (!state.overview) loadAll(false);
  });
  $('settings-btn').addEventListener('click', () => {
    showSetup(true);
  });

  $('refresh-btn').addEventListener('click', () => {
    loadAll(true);
  });

  $('repo-search').addEventListener('input', (event) => {
    state.search = event.target.value;
    saveView();
    renderRepos();
  });

  $('range-group').addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-days]');
    if (!btn) return;
    const range = btn.dataset.days;
    if (range === state.range) return;
    state.range = range;
    state.expandedRecent = false;
    saveView();
    syncRangeButtons();
    loadActivity(false);
  });

  $('activity-repo').addEventListener('change', (event) => {
    state.repo = event.target.value;
    state.expandedRecent = false;
    saveView();
    loadActivity(false);
  });

  $('recent-toggle').addEventListener('click', () => {
    state.expandedRecent = !state.expandedRecent;
    if (state.activity) renderRecent(state.activity);
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveView();
  });

  init();
})();
