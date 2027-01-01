/* MiniMax Mail 前端：单页 vanilla JS，所有请求走同源代理（由宿主注入后端 token）。 */
(() => {
  'use strict';

  // ---------- 基础工具 ----------
  const $ = (id) => document.getElementById(id);

  function escapeHtml(input) {
    return String(input ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function hashHue(text) {
    let h = 0;
    const s = String(text || '?');
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return h % 8;
  }

  function initialOf(text) {
    const s = String(text || '').trim();
    if (!s) return '?';
    const first = Array.from(s)[0];
    return /[a-z]/i.test(first) ? first.toUpperCase() : first;
  }

  function avatarHtml(name, cls = '') {
    return `<span class="avatar ${cls} av${hashHue(name)}" aria-hidden="true">${escapeHtml(initialOf(name))}</span>`;
  }

  function formatSize(n) {
    const num = Number(n) || 0;
    if (num < 1024) return `${num} B`;
    if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
    return `${(num / 1024 / 1024).toFixed(2)} MB`;
  }

  function toDate(ts) {
    // 后端 timestamp 为 Unix 秒。
    if (!ts) return null;
    const ms = ts > 1e12 ? ts : ts * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  function formatListDate(ts) {
    const d = toDate(ts);
    if (!d) return '';
    const now = new Date();
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    const pad = (x) => String(x).padStart(2, '0');
    if (sameDay) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    if (d.getFullYear() === now.getFullYear()) return `${pad(d.getMonth() + 1)}/${pad(d.getDate())}`;
    return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}`;
  }

  function formatFullDate(ts) {
    const d = toDate(ts);
    if (!d) return '';
    const pad = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function splitRecipients(raw) {
    return String(raw || '')
      .split(/[,;，；\n]/)
      .map((x) => x.trim())
      .filter(Boolean);
  }

  async function api(path, options = {}) {
    const { method = 'GET', body, raw = false } = options;
    const init = { method, headers: {} };
    if (body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    let resp;
    try {
      resp = await fetch(path, init);
    } catch (err) {
      throw new Error(`无法连接本地邮件服务：${err && err.message ? err.message : err}`);
    }
    if (raw) {
      if (!resp.ok) throw new Error(`请求失败（${resp.status}）`);
      return resp;
    }
    let data = null;
    const text = await resp.text();
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    if (!resp.ok) {
      const msg =
        (data && data.error && data.error.message) ||
        (data && data.message) ||
        `请求失败（HTTP ${resp.status}）`;
      const err = new Error(msg);
      err.status = resp.status;
      throw err;
    }
    return data;
  }

  // ---------- 状态 ----------
  const state = {
    version: '',
    accounts: [],
    presets: [],
    ai: { provider: 'auto', host_available: false, base_url: '', model: '', language: 'zh-CN', has_api_key: false },
    stats: { total: 0, unread: 0, flagged: 0, drafts: 0 },
    accountId: null, // null = 全部账户
    folder: 'inbox', // all | inbox | sent | drafts | trash
    searchQuery: '',
    aiSearchActive: false,
    filters: { unread: false, flagged: false, attach: false },
    messages: [],
    drafts: [],
    selectedId: null,
    detail: null,
    showHtml: false,
    remoteShown: false,
    folderNames: [],
    settingsTab: 'accounts',
    editingAccountId: null,
    compose: {
      open: false,
      draftId: null,
      inReplyTo: '',
      references: '',
      attachments: [],
      dirty: false,
    },
    totalMatched: 0,
    historyHasMore: {},
    loadingOlder: false,
    syncing: false,
    syncingAccountId: null,
    eyeCare: { enabled: false, palette: 'yunchuhuang' },
  };

  let bootstrapAi = { provider: 'auto', host_available: false, base_url: '', model: '', language: 'zh-CN', has_api_key: false };
  let aiLastRequest = null;
  let aiBusy = false;

  let toastTimer = null;
  function showToast(message, kind = '', ms = 3400) {
    const el = $('toast');
    if (!el) return;
    el.textContent = message;
    el.className = `toast ${kind}`.trim();
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.hidden = true;
    }, ms);
  }

  // ---------- 确认框 ----------
  let confirmResolver = null;
  function openConfirm({ title = '确认操作', message = '', okLabel = '确认', danger = true }) {
    $('confirm-title').textContent = title;
    $('confirm-message').textContent = message;
    const ok = $('confirm-ok');
    ok.textContent = okLabel;
    ok.className = `btn ${danger ? 'danger' : 'primary'}`;
    $('confirm-modal').hidden = false;
    ok.focus();
    return new Promise((resolve) => {
      confirmResolver = resolve;
    });
  }
  function resolveConfirm(value) {
    if (!confirmResolver) return;
    const fn = confirmResolver;
    confirmResolver = null;
    $('confirm-modal').hidden = true;
    fn(value);
  }

  // ---------- 主题 ----------
  function initTheme() {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      document.documentElement.dataset.theme = mq.matches ? 'dark' : 'light';
    };
    apply();
    if (mq.addEventListener) mq.addEventListener('change', apply);
  }

  // ---------- 护眼模式（蔚来车系配色） ----------
  const EYE_CARE_STORAGE_KEY = 'minimax-mail-eyecare-v1';
  // 色名取自蔚来车系车身颜色：云初黄、云白、星灰、同温层蓝、极光绿、深空黑。
  const EYE_CARE_PALETTES = [
    { id: 'yunchuhuang', name: '云初黄', desc: '暖纸黄底 · 经典低蓝光', swatch: ['#f6ecd4', '#e7d8b9', '#3a3223'] },
    { id: 'yunbai', name: '云白', desc: '柔和纸白 · 清爽低刺激', swatch: ['#f4f4ef', '#e5e5de', '#2e302c'] },
    { id: 'xinghui', name: '星灰', desc: '中性细灰 · 久读不刺眼', swatch: ['#e8e7e2', '#d9d8d1', '#32332e'] },
    { id: 'tongwencenglan', name: '同温层蓝', desc: '沉静蓝灰 · 低饱和护眼', swatch: ['#e4ecf0', '#d2dee5', '#2a3840'] },
    { id: 'jiguanglv', name: '极光绿', desc: '柔和草绿 · 舒缓视觉疲劳', swatch: ['#e7eee0', '#d6e2cc', '#2d3827'] },
    { id: 'shenkonghei', name: '深空黑', desc: '暖调暗色 · 夜间低眩光', swatch: ['#191c1f', '#30363c', '#e4e2dc'] },
  ];

  function eyeCarePalette(id) {
    return EYE_CARE_PALETTES.find((p) => p.id === id) || EYE_CARE_PALETTES[0];
  }

  function loadEyeCare() {
    try {
      const raw = window.localStorage.getItem(EYE_CARE_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        state.eyeCare.enabled = Boolean(parsed.enabled);
        if (EYE_CARE_PALETTES.some((p) => p.id === parsed.palette)) state.eyeCare.palette = parsed.palette;
      }
    } catch {
      /* 本地存储不可用时使用默认值 */
    }
  }

  function saveEyeCare() {
    try {
      window.localStorage.setItem(EYE_CARE_STORAGE_KEY, JSON.stringify(state.eyeCare));
    } catch {
      /* ignore */
    }
  }

  function applyEyeCare() {
    const root = document.documentElement;
    const palette = eyeCarePalette(state.eyeCare.palette);
    if (state.eyeCare.enabled) root.dataset.eyecare = palette.id;
    else delete root.dataset.eyecare;

    const btn = $('eyecare-btn');
    if (btn) {
      btn.classList.toggle('active', state.eyeCare.enabled);
      btn.setAttribute('aria-pressed', String(state.eyeCare.enabled));
      const tip = state.eyeCare.enabled
        ? `护眼模式已开启（当前配色：${palette.name}），点击关闭`
        : `开启护眼模式（当前配色：${palette.name}）`;
      btn.title = tip;
      btn.setAttribute('aria-label', tip);
    }
    const dot = $('eyecare-dot');
    if (dot) dot.style.background = palette.swatch[2];

    const toggle = $('eyecare-toggle');
    if (toggle) toggle.checked = state.eyeCare.enabled;

    const current = $('eyecare-current');
    if (current) {
      current.innerHTML = state.eyeCare.enabled
        ? `当前已开启：<strong>护眼模式 · ${escapeHtml(palette.name)}</strong>`
        : `当前未开启；点击下方任一蔚来车系配色即可开启（上次选择：<strong>${escapeHtml(palette.name)}</strong>）`;
    }
    document.querySelectorAll('[data-eyecare-palette]').forEach((card) => {
      const active = card.getAttribute('data-eyecare-palette') === palette.id;
      card.classList.toggle('active', active);
      card.setAttribute('aria-pressed', String(active));
    });
  }

  function renderEyeCarePalettes() {
    const wrap = $('eyecare-palettes');
    if (!wrap) return;
    wrap.innerHTML = EYE_CARE_PALETTES.map(
      (p) => `
      <button type="button" class="eyecare-card" data-eyecare-palette="${escapeHtml(p.id)}" aria-pressed="false" title="蔚来车系配色 · ${escapeHtml(p.name)}">
        <span class="eyecare-swatches" aria-hidden="true">${p.swatch.map((c) => `<span style="background:${c}"></span>`).join('')}</span>
        <span class="eyecare-card-name">蔚来 · ${escapeHtml(p.name)}</span>
        <span class="eyecare-card-desc">${escapeHtml(p.desc)}</span>
      </button>
    `,
    ).join('');
    wrap.querySelectorAll('[data-eyecare-palette]').forEach((card) => {
      card.addEventListener('click', () => {
        const id = card.getAttribute('data-eyecare-palette');
        if (!id) return;
        state.eyeCare.palette = id;
        state.eyeCare.enabled = true;
        saveEyeCare();
        applyEyeCare();
        showToast(`已开启护眼模式 · ${eyeCarePalette(id).name}`, 'success', 2200);
      });
    });
  }

  function setEyeCareEnabled(enabled) {
    state.eyeCare.enabled = Boolean(enabled);
    saveEyeCare();
    applyEyeCare();
    const palette = eyeCarePalette(state.eyeCare.palette);
    if (state.eyeCare.enabled) showToast(`护眼模式已开启 · ${palette.name}`, 'success', 2200);
    else showToast('护眼模式已关闭', '', 1800);
  }

  function initEyeCare() {
    loadEyeCare();
    renderEyeCarePalettes();
    applyEyeCare();
    const btn = $('eyecare-btn');
    if (btn) btn.addEventListener('click', () => setEyeCareEnabled(!state.eyeCare.enabled));
    const toggle = $('eyecare-toggle');
    if (toggle) toggle.addEventListener('change', () => setEyeCareEnabled(toggle.checked));
  }

  // ---------- 引导 ----------
  async function refreshBootstrap() {
    const data = await api('/api/bootstrap');
    state.version = data.version || '';
    state.accounts = data.accounts || [];
    state.presets = data.presets || [];
    bootstrapAi = data.ai || bootstrapAi;
    state.stats = data.stats || state.stats;
    if (state.accountId && !state.accounts.some((a) => a.id === state.accountId)) {
      state.accountId = null;
    }
    renderAccounts();
    renderFolders();
    renderStats();
    renderDemoButton();
    renderSettingsAccountList();
    if ($('settings-modal').hidden === false) fillAiForm(bootstrapAi);
    renderComposeAccounts();
    return data;
  }

  function currentAccount() {
    return state.accounts.find((a) => a.id === state.accountId) || null;
  }

  // ---------- 侧栏：账户 ----------
  function renderAccounts() {
    const wrap = $('account-list');
    if (!wrap) return;
    const totalUnread = state.accounts.reduce((sum, a) => sum + (a.unread_count || 0), 0);
    const rows = [];
    rows.push(`
      <div class="account-item ${state.accountId === null ? 'active' : ''}">
        <button class="account-main" type="button" data-account-id="">
          ${avatarHtml('全部', 'sm')}
          <span class="account-text">
            <span class="account-name">全部账户</span>
            <span class="account-email">${state.accounts.length} 个邮箱</span>
          </span>
          ${totalUnread > 0 ? `<span class="badge-count" title="未读邮件">${totalUnread > 99 ? '99+' : totalUnread}</span>` : ''}
        </button>
      </div>
    `);
    for (const acc of state.accounts) {
      const active = state.accountId === acc.id;
      const label = acc.name || acc.email;
      const busy = state.syncing || state.loadingOlder;
      const syncingThis = state.syncing && state.syncingAccountId === acc.id;
      rows.push(`
        <div class="account-item ${active ? 'active' : ''}">
          <button class="account-main" type="button" data-account-id="${escapeHtml(acc.id)}">
            ${avatarHtml(label, 'sm')}
            <span class="account-text">
              <span class="account-name">${escapeHtml(label)}${acc.demo ? '<span class="demo-tag">演示</span>' : ''}</span>
              <span class="account-email">${escapeHtml(acc.email || '')}</span>
            </span>
          </button>
          <button class="account-sync-btn ${syncingThis ? 'syncing' : ''}" type="button" data-sync-account-id="${escapeHtml(acc.id)}" title="${acc.demo ? '刷新演示邮件' : '同步该邮箱收件箱'}" aria-label="${acc.demo ? '刷新演示邮件' : `同步 ${escapeHtml(label)} 收件箱`}" ${busy ? 'disabled' : ''}>⟳</button>
          ${acc.unread_count > 0 ? `<span class="badge-count" title="未读邮件">${acc.unread_count > 99 ? '99+' : acc.unread_count}</span>` : ''}
        </div>
      `);
    }
    wrap.innerHTML = rows.join('');
    wrap.querySelectorAll('[data-account-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-account-id') || null;
        if (state.accountId === id) return;
        state.accountId = id;
        state.aiSearchActive = false;
        renderAccounts();
        renderFolders();
        updateListHeading();
        loadMessages();
      });
    });
    wrap.querySelectorAll('[data-sync-account-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-sync-account-id');
        if (id) syncAccount(id);
      });
    });
  }

  // ---------- 侧栏：文件夹 ----------
  const FOLDER_DEFS = [
    { key: 'all', label: '全部邮件', icon: '✉' },
    { key: 'inbox', label: '收件箱', icon: '▤' },
    { key: 'sent', label: '已发送', icon: '➤' },
    { key: 'drafts', label: '草稿箱', icon: '✎' },
    { key: 'trash', label: '回收站', icon: '🗑' },
  ];

  function folderMailboxName(role) {
    const acc = currentAccount();
    if (!acc) return '';
    if (role === 'inbox') return 'INBOX';
    if (role === 'sent') return acc.sent_folder || 'Sent';
    if (role === 'trash') return acc.trash_folder || 'Trash';
    return '';
  }

  function renderFolders() {
    const nav = $('folder-nav');
    if (!nav) return;
    const acc = currentAccount();
    const rows = [];
    for (const f of FOLDER_DEFS) {
      // 全部邮件在单账户下显示该账户全部；多账户下只保留角色筛选。
      const active = state.folder === f.key && !state.aiSearchActive;
      rows.push(`
        <button type="button" class="folder-item ${active ? 'active' : ''}" data-folder="${f.key}">
          <span class="folder-ico" aria-hidden="true">${f.icon}</span>
          <span>${f.label}</span>
        </button>
      `);
    }
    if (acc && state.folderNames.length > 0) {
      const roleKeys = new Set(['inbox', 'sent', 'trash']);
      const extras = state.folderNames.filter((name) => {
        const lower = name.toLowerCase();
        if (lower === 'inbox') return false;
        const sent = (acc.sent_folder || '').toLowerCase();
        const trash = (acc.trash_folder || '').toLowerCase();
        if (sent && lower === sent) return false;
        if (trash && lower === trash) return false;
        const known = ['sent', 'sent mail', 'sent messages', 'sent items', '已发送', '已发送邮件', '发件箱', 'trash', 'deleted', 'deleted messages', 'deleted items', 'bin', '已删除', '废件箱', '垃圾箱'];
        return !known.includes(lower);
      });
      for (const name of extras) {
        rows.push(`
          <button type="button" class="folder-item ${state.folder === `mailbox:${name}` && !state.aiSearchActive ? 'active' : ''}" data-folder="mailbox:${escapeHtml(name)}">
            <span class="folder-ico" aria-hidden="true">▸</span>
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(name)}</span>
          </button>
        `);
      }
    }
    nav.innerHTML = rows.join('');
    nav.querySelectorAll('[data-folder]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.folder = btn.getAttribute('data-folder') || 'inbox';
        state.aiSearchActive = false;
        state.searchQuery = '';
        $('search-input').value = '';
        $('search-clear').hidden = true;
        $('ai-search-banner').hidden = true;
        state.folderNames = [];
        renderFolders();
        updateListHeading();
        loadMessages();
      });
    });
  }

  function renderStats() {
    const el = $('storage-stats');
    if (!el) return;
    const s = state.stats || {};
    el.textContent = `共 ${s.total ?? 0} 封 · 未读 ${s.unread ?? 0} · 星标 ${s.flagged ?? 0} · 草稿 ${s.drafts ?? 0}`;
  }

  function renderDemoButton() {
    const btn = $('demo-btn');
    if (!btn) return;
    const hasDemo = state.accounts.some((a) => a.demo);
    btn.textContent = hasDemo ? '清除演示邮件' : '加载演示邮件';
  }

  // ---------- 邮件列表 ----------
  function updateListHeading() {
    const title = $('list-title');
    const sub = $('list-subtitle');
    if (!title || !sub) return;
    if (state.aiSearchActive) {
      title.textContent = 'AI 检索结果';
      sub.textContent = '';
      return;
    }
    const acc = currentAccount();
    const folderDef = FOLDER_DEFS.find((f) => f.key === state.folder);
    let name = folderDef ? folderDef.label : '邮件';
    if (state.folder.startsWith('mailbox:')) name = state.folder.slice('mailbox:'.length);
    title.textContent = name;
    const parts = [];
    if (acc) parts.push(acc.name || acc.email);
    else if (state.accounts.length > 0) parts.push('全部账户');
    if (state.searchQuery) parts.push(`搜索：${state.searchQuery}`);
    sub.textContent = parts.join(' · ');
  }

  function updateListSubtitleCount() {
    const sub = $('list-subtitle');
    if (!sub || state.aiSearchActive || state.searchQuery) return;
    const total = state.totalMatched || 0;
    const base = sub.textContent.replace(/(?: · )?共 \d+ 封$/, '');
    sub.textContent = `${base}${base ? ' · ' : ''}共 ${total} 封`;
  }

  function buildQueryParams(extra = {}) {
    const params = new URLSearchParams();
    if (state.searchQuery) params.set('q', state.searchQuery);
    if (state.accountId) params.set('account_id', state.accountId);
    if (state.folder === 'all') {
      // 不传 folder
    } else if (state.folder.startsWith('mailbox:')) {
      params.set('mailbox', state.folder.slice('mailbox:'.length));
    } else if (state.folder === 'inbox' || state.folder === 'sent' || state.folder === 'trash') {
      params.set('folder', state.folder);
    }
    if (state.filters.unread) params.set('unread', 'true');
    if (state.filters.flagged) params.set('flagged', 'true');
    if (state.filters.attach) params.set('has_attachment', 'true');
    params.set('limit', String(extra.limit ?? 100));
    if (extra.offset) params.set('offset', String(extra.offset));
    return params;
  }

  async function loadMessages() {
    updateListHeading();
    if (state.folder === 'drafts' && !state.aiSearchActive) {
      await loadDrafts();
      return;
    }
    const loading = $('list-loading');
    const empty = $('list-empty');
    loading.hidden = false;
    empty.hidden = true;
    try {
      const params = buildQueryParams();
      const resp = await api(`/api/messages?${params.toString()}`);
      state.messages = resp.items || [];
      state.totalMatched = resp.total ?? state.messages.length;
      renderMessageList();
      updateListSubtitleCount();
    } catch (err) {
      state.messages = [];
      state.totalMatched = 0;
      renderMessageList();
      showToast(err.message || '加载邮件失败', 'error');
    } finally {
      loading.hidden = true;
      updateListFooter();
    }
  }

  function messageRowHtml(m) {
    const unread = !m.seen;
    const active = state.selectedId === m.id;
    const pills = [];
    if (m.flagged) pills.push('<span class="pill accent" title="已星标">★ 星标</span>');
    if (m.has_attachments) pills.push('<span class="pill" title="含附件">📎 附件</span>');
    if (!state.accountId && m.account_name) pills.push(`<span class="pill">${escapeHtml(m.account_name)}</span>`);
    if (m.answered) pills.push('<span class="pill">已回复</span>');
    return `
      <li>
        <button type="button" class="msg-row ${unread ? 'unread' : ''} ${active ? 'active' : ''}" data-msg-id="${escapeHtml(m.id)}">
          ${avatarHtml(m.from_name || m.from_addr, 'sm')}
          <span class="msg-main">
            <span class="msg-top">
              <span class="msg-from">${escapeHtml(m.from_name || m.from_addr || '(未知发件人)')}</span>
              <span class="msg-date">${escapeHtml(formatListDate(m.timestamp))}</span>
            </span>
            <span class="msg-subject">${escapeHtml(m.subject)}</span>
            <span class="msg-snippet">${escapeHtml(m.snippet || '')}</span>
            <span class="msg-meta">
              ${unread ? '<span class="unread-dot" title="未读"></span>' : ''}
              ${pills.join('')}
            </span>
          </span>
        </button>
      </li>
    `;
  }

  function renderMessageList() {
    const list = $('message-list');
    const empty = $('list-empty');
    if (!list) return;
    if (!state.messages.length) {
      list.innerHTML = '';
      const isDrafts = state.folder === 'drafts' && !state.aiSearchActive;
      empty.innerHTML = `
        <strong>${state.searchQuery || state.aiSearchActive ? '没有找到匹配的邮件' : '这里还没有邮件'}</strong>
        <span>${state.searchQuery || state.aiSearchActive ? '试试更换关键词、清除筛选条件，或检查是否选择了正确的账户与文件夹。' : '如果还没有配置邮箱账户，可以点击左侧「＋ 添加」；也可以先加载演示邮件体验右键 AI 功能。'}</span>
        ${!state.accounts.length ? '<button type="button" class="btn secondary" id="empty-add-btn">添加邮箱账户</button>' : ''}
        ${state.accounts.length && !state.searchQuery && !state.aiSearchActive ? '<button type="button" class="btn secondary" id="empty-sync-btn">重新加载</button>' : ''}
      `;
      empty.hidden = false;
      const addBtn = $('empty-add-btn');
      if (addBtn) addBtn.addEventListener('click', openSettings);
      const syncBtn = $('empty-sync-btn');
      if (syncBtn) syncBtn.addEventListener('click', () => loadMessages());
      updateListFooter();
      return;
    }
    empty.hidden = true;
    list.innerHTML = state.messages.map(messageRowHtml).join('');
    list.querySelectorAll('[data-msg-id]').forEach((btn) => {
      btn.addEventListener('click', () => openMessage(btn.getAttribute('data-msg-id')));
    });
    const activeEl = list.querySelector('.msg-row.active');
    if (activeEl && currentSelectedMissing()) activeEl.scrollIntoView({ block: 'nearest' });
    updateListFooter();
  }

  function currentSelectedMissing() {
    return false;
  }

  // ---------- 分批加载历史邮件 ----------
  function remoteHistoryTarget() {
    if (state.aiSearchActive || state.searchQuery) return null;
    if (state.folder === 'drafts' || state.folder === 'all') return null;
    let acc = currentAccount();
    if (!acc) {
      const reals = state.accounts.filter((a) => !a.demo);
      if (reals.length === 1) acc = reals[0];
    }
    if (!acc || acc.demo) return null;
    let mailbox = '';
    if (state.folder === 'inbox') mailbox = 'INBOX';
    else if (state.folder === 'sent') mailbox = acc.sent_folder || 'Sent';
    else if (state.folder === 'trash') mailbox = acc.trash_folder || 'Trash';
    else if (state.folder.startsWith('mailbox:')) mailbox = state.folder.slice('mailbox:'.length);
    if (!mailbox) return null;
    return { accountId: acc.id, mailbox };
  }

  function historyKeyOf(target) {
    return `${target.accountId}|${target.mailbox}`;
  }

  function updateListFooter() {
    const wrap = $('list-more');
    if (!wrap) return;
    if (state.aiSearchActive || (state.folder === 'drafts' && !state.aiSearchActive)) {
      wrap.hidden = true;
      return;
    }
    const total = state.totalMatched || 0;
    const localMore = state.messages.length < total;
    const target = remoteHistoryTarget();
    const remoteMore = !!target && state.historyHasMore[historyKeyOf(target)] !== false;
    if (!localMore && !remoteMore) {
      wrap.hidden = true;
      return;
    }
    const btn = $('list-more-btn');
    if (!btn) return;
    btn.disabled = state.syncing || state.loadingOlder;
    if (state.loadingOlder) {
      btn.textContent = '正在加载更早的邮件…';
    } else if (localMore) {
      btn.textContent = `加载更多邮件（本地还有 ${total - state.messages.length} 封）`;
    } else if (total === 0) {
      btn.textContent = '从服务器加载最新邮件（30 封）';
    } else {
      btn.textContent = '加载更早的历史邮件（每批 30 封）';
    }
    wrap.hidden = false;
  }

  async function loadNextLocalPage(showError = true) {
    const params = buildQueryParams({ limit: 100, offset: state.messages.length });
    try {
      const resp = await api(`/api/messages?${params.toString()}`);
      const items = resp.items || [];
      const seen = new Set(state.messages.map((m) => m.id));
      for (const m of items) {
        if (!seen.has(m.id)) {
          state.messages.push(m);
          seen.add(m.id);
        }
      }
      state.totalMatched = resp.total ?? state.totalMatched;
      renderMessageList();
      updateListSubtitleCount();
      return true;
    } catch (err) {
      if (showError) showToast(err.message || '加载更多邮件失败', 'error');
      return false;
    }
  }

  async function reloadLocalWindow(minAdded = 0) {
    const want = Math.max(100, state.messages.length + Math.max(0, minAdded));
    const params = buildQueryParams({ limit: want, offset: 0 });
    try {
      const resp = await api(`/api/messages?${params.toString()}`);
      state.messages = resp.items || [];
      state.totalMatched = resp.total ?? state.messages.length;
      renderMessageList();
      updateListSubtitleCount();
      return true;
    } catch (err) {
      showToast(err.message || '刷新本地邮件失败', 'error');
      return false;
    }
  }

  async function loadOlderFromServer(target) {
    if (state.syncing || state.loadingOlder) return;
    const key = historyKeyOf(target);
    state.loadingOlder = true;
    updateListFooter();
    renderAccounts();
    showToast('正在向服务器加载更早的历史邮件…', '', 2400);
    try {
      const res = await api(`/api/accounts/${encodeURIComponent(target.accountId)}/sync`, {
        method: 'POST',
        body: { mailbox: target.mailbox, limit: 30, older: true },
      });
      if (typeof res.has_more === 'boolean') state.historyHasMore[key] = res.has_more;
      try {
        await refreshBootstrap();
      } catch {
        /* 忽略统计刷新失败 */
      }
      if ((res.created ?? 0) > 0) {
        await reloadLocalWindow(res.created ?? 0);
        const totalPart = res.remote_total ? `，服务器共 ${res.remote_total} 封` : '';
        const endPart = res.has_more === false ? '，已到最早一封' : '';
        showToast(`已加载更早的 ${res.created} 封邮件${totalPart}${endPart}`, 'success', 3600);
      } else if (res.has_more === false) {
        showToast('已经到底了，没有更早的邮件了', '', 2800);
      } else if ((res.updated ?? 0) > 0) {
        await reloadLocalWindow();
        showToast(`已更新 ${res.updated} 封邮件的状态`, 'success', 2600);
      } else {
        showToast('这一批没有新的邮件', '', 2400);
      }
    } catch (err) {
      showToast(err.message || '加载更早的历史邮件失败', 'error', 4600);
    } finally {
      state.loadingOlder = false;
      updateListFooter();
      renderAccounts();
    }
  }

  async function handleListMore() {
    if (state.syncing || state.loadingOlder) return;
    if (state.messages.length < (state.totalMatched || 0)) {
      await loadNextLocalPage();
      return;
    }
    const target = remoteHistoryTarget();
    if (!target) {
      showToast('当前视图没有可继续加载的历史邮件', '', 2400);
      return;
    }
    await loadOlderFromServer(target);
  }

  async function loadDrafts() {
    const loading = $('list-loading');
    const list = $('message-list');
    const empty = $('list-empty');
    loading.hidden = false;
    empty.hidden = true;
    try {
      const drafts = await api('/api/drafts');
      state.drafts = drafts || [];
      showDraftList();
      const sub = $('list-subtitle');
      sub.textContent = `草稿箱 · 共 ${state.drafts.length} 封`;
    } catch (err) {
      showToast(err.message || '加载草稿失败', 'error');
    } finally {
      loading.hidden = true;
      updateListFooter();
    }
  }

  function showDraftList() {
    const list = $('message-list');
    const empty = $('list-empty');
    if (!state.drafts.length) {
      list.innerHTML = '';
      empty.innerHTML = `
        <strong>草稿箱是空的</strong>
        <span>点击顶部「＋ 写邮件」，在写信窗口里可以保存草稿。</span>
      `;
      empty.hidden = false;
      return;
    }
    empty.hidden = true;
    list.innerHTML = state.drafts
      .map((d) => {
        const preview = (d.body || '').replace(/\s+/g, ' ').slice(0, 100);
        const target = d.to || '(未填写收件人)';
        return `
          <li>
            <div class="draft-row">
              <button type="button" class="draft-open" data-draft-id="${escapeHtml(d.id)}">
                <span class="subject">${escapeHtml(d.subject || '(无主题)')}</span>
                <span class="line2">收件人：${escapeHtml(target)}</span>
                <span class="line2">${escapeHtml(preview || '（空白正文）')}</span>
              </button>
              <button type="button" class="icon-btn draft-del" data-draft-del="${escapeHtml(d.id)}" aria-label="删除草稿" title="删除草稿">✕</button>
            </div>
          </li>
        `;
      })
      .join('');
    list.querySelectorAll('[data-draft-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const draft = state.drafts.find((d) => d.id === btn.getAttribute('data-draft-id'));
        if (draft) openComposeFromDraft(draft);
      });
    });
    list.querySelectorAll('[data-draft-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-draft-del');
        const ok = await openConfirm({
          title: '删除草稿',
          message: '确定要删除这份草稿吗？此操作不可撤销。',
          okLabel: '删除',
        });
        if (!ok) return;
        try {
          await api(`/api/drafts/${encodeURIComponent(id)}`, { method: 'DELETE' });
          await refreshBootstrap();
          await loadDrafts();
          showToast('草稿已删除', 'success');
        } catch (err) {
          showToast(err.message || '删除草稿失败', 'error');
        }
      });
    });
  }

  // ---------- 阅读面板 ----------
  function showWelcome(show) {
    $('welcome').hidden = !show;
    if (show) {
      $('reader-placeholder').hidden = true;
      $('reader').hidden = true;
    }
  }

  function showPlaceholder(text) {
    $('welcome').hidden = true;
    $('reader').hidden = true;
    $('reader-placeholder').hidden = false;
    $('reader-placeholder-text').textContent = text || '从中间列表选择一封邮件开始阅读。';
  }

  async function openMessage(id) {
    if (!id) return;
    state.selectedId = id;
    state.aiSearchActive = state.aiSearchActive; // no-op, 保留 AI 检索结果
    renderMessageList();
    $('reading-pane').classList.add('mobile-open');
    $('welcome').hidden = true;
    $('reader-placeholder').hidden = true;
    $('reader').hidden = false;
    hideContextMenu();
    closeAiPanel();
    try {
      const detail = await api(`/api/messages/${encodeURIComponent(id)}?remote=${state.remoteShown ? 1 : 0}`);
      state.detail = detail;
      renderDetail(detail);
      if (!detail.seen) {
        // 打开未读邮件后自动标记已读（静默执行）。
        markReadSilently(detail);
      }
    } catch (err) {
      showToast(err.message || '打开邮件失败', 'error');
      showPlaceholder('无法读取这封邮件。');
      return;
    }
    // 窄屏下自动滚动到阅读区域
  }

  async function markReadSilently(detail) {
    try {
      const resp = await api(`/api/messages/${encodeURIComponent(detail.id)}/flags`, {
        method: 'POST',
        body: { seen: true },
      });
      if (resp && resp.summary) {
        const item = state.messages.find((m) => m.id === detail.id);
        if (item) {
          item.seen = true;
          item.flagged = resp.summary.flagged;
          renderMessageList();
        }
        detail.seen = true;
        updateReaderButtons(detail);
        const acc = state.accounts.find((a) => a.id === detail.account_id);
        if (acc && acc.unread_count > 0) acc.unread_count -= 1;
        state.stats.unread = Math.max(0, (state.stats.unread || 0) - 1);
        renderAccounts();
        renderStats();
      }
    } catch {
      // 标记已读失败不打扰阅读
    }
  }

  function updateReaderButtons(detail) {
    const flagBtn = $('flag-btn');
    const unreadBtn = $('unread-btn');
    const delBtn = $('delete-btn');
    if (!detail) return;
    flagBtn.textContent = detail.flagged ? '★ 已星标' : '☆ 星标';
    flagBtn.setAttribute('aria-pressed', detail.flagged ? 'true' : 'false');
    const isTrash = detail.folder === 'trash';
    delBtn.textContent = isTrash ? '彻底删除' : '删除';
    unreadBtn.textContent = detail.seen ? '标为未读' : '标为已读';
  }

  function renderDetail(detail) {
    $('mail-subject').textContent = detail.subject || '(无主题)';
    const av = $('mail-avatar');
    const avName = detail.from_name || detail.from_addr || '?';
    av.className = `avatar av${hashHue(avName)}`;
    av.textContent = initialOf(avName);
    const fromEl = $('mail-from');
    const fromName = detail.from_name ? escapeHtml(detail.from_name) : '';
    fromEl.innerHTML = fromName
      ? `${fromName} <span class="addr">&lt;${escapeHtml(detail.from_addr || '')}&gt;</span>`
      : `<span class="addr">${escapeHtml(detail.from_addr || '(未知发件人)')}</span>`;
    const toList = detail.to && detail.to.length ? detail.to.map(escapeHtml).join(', ') : '';
    $('mail-to').textContent = toList ? `收件人：${detail.to.join(', ')}` : '';
    $('mail-date').textContent = formatFullDate(detail.timestamp);
    $('mail-date').setAttribute('datetime', detail.date || '');

    const hasHtml = Boolean(detail.body_html && detail.body_html.trim());
    const textTab = $('tab-text');
    const htmlTab = $('tab-html');
    htmlTab.disabled = !hasHtml;
    htmlTab.title = hasHtml ? '查看清洗后的 HTML 原文' : '这封邮件没有 HTML 正文';
    if (!hasHtml) state.showHtml = false;

    $('mail-text').textContent = detail.body_text || (hasHtml ? '（这封邮件没有纯文本正文，请切换到 HTML 原文查看）' : '（邮件正文为空）');
    const htmlEl = $('mail-html');
    if (hasHtml && state.showHtml) {
      htmlEl.innerHTML = detail.body_html;
    } else {
      htmlEl.innerHTML = '';
    }
    applyBodyView();
    renderAttachments(detail);
    updateReaderButtons(detail);
    $('reading-pane').scrollTop = 0;
  }

  function applyBodyView() {
    const hasHtml = Boolean(state.detail && state.detail.body_html && state.detail.body_html.trim());
    const tabText = $('tab-text');
    const tabHtml = $('tab-html');
    const useHtml = state.showHtml && hasHtml;
    tabText.classList.toggle('active', !useHtml);
    tabText.setAttribute('aria-selected', String(!useHtml));
    tabHtml.classList.toggle('active', useHtml);
    tabHtml.setAttribute('aria-selected', String(useHtml));
    $('mail-text').hidden = useHtml;
    $('mail-html').hidden = !useHtml;
    renderRemoteBar(useHtml && hasHtml);
  }

  function renderRemoteBar(show) {
    const existing = document.querySelector('.remote-bar');
    if (existing) existing.remove();
    if (!show || state.remoteShown) return;
    const detail = state.detail;
    if (!detail) return;
    const bar = document.createElement('div');
    bar.className = 'remote-bar';
    bar.innerHTML = `
      <span>为保护隐私，远程图片与追踪像素已被隐藏。${state.remoteShown ? '' : '需要时再加载。'}</span>
      <button type="button" class="btn secondary small" id="remote-images-btn">显示远程图片</button>
    `;
    $('reading-body').appendChild(bar);
    const btn = bar.querySelector('#remote-images-btn');
    if (btn) {
      btn.addEventListener('click', async () => {
        state.remoteShown = true;
        try {
          const fresh = await api(`/api/messages/${encodeURIComponent(detail.id)}?remote=1`);
          state.detail = fresh;
          renderDetail(fresh);
        } catch (err) {
          state.remoteShown = false;
          showToast(err.message || '加载远程图片失败', 'error');
        }
      });
    }
  }

  function renderAttachments(detail) {
    const wrap = $('attachments');
    const atts = detail.attachments || [];
    if (!atts.length) {
      wrap.hidden = true;
      wrap.innerHTML = '';
      return;
    }
    wrap.hidden = false;
    wrap.innerHTML = atts
      .map((a) => {
        const href = `/api/messages/${encodeURIComponent(detail.id)}/attachments/${encodeURIComponent(a.id)}`;
        return `
          <a class="attach-chip" href="${href}" download="${escapeHtml(a.filename || 'attachment')}" title="点击下载附件">
            <span class="attach-ico" aria-hidden="true">📎</span>
            <span class="att-name">${escapeHtml(a.filename || '未命名附件')}</span>
            <span class="att-size">${escapeHtml(formatSize(a.size))}</span>
          </a>
        `;
      })
      .join('');
  }

  // ---------- 右键菜单 ----------
  const ACTION_LABELS = {
    summarize: '总结邮件',
    'translate-zh': '翻译为中文',
    'translate-en': '翻译为英文',
    todos: '提取待办',
    reply: '生成回复草稿',
    custom: '自定义提问…',
  };

  function hideContextMenu() {
    const menu = $('context-menu');
    if (menu) menu.hidden = true;
  }

  function showContextMenu(x, y, selectionText) {
    const menu = $('context-menu');
    const header = $('context-menu-header');
    if (!menu || !header) return;
    if (!state.detail) {
      showToast('请先打开一封邮件', 'warning');
      return;
    }
    const sel = (selectionText || '').trim();
    header.textContent = sel
      ? `对选中的 ${sel.length} 个字符使用 AI`
      : `对当前邮件使用 AI`;
    menu.hidden = false;
    // 先显示以便测量尺寸，再限制在视口内。
    const rect = menu.getBoundingClientRect();
    const margin = 8;
    let left = x;
    let top = y;
    if (left + rect.width > window.innerWidth - margin) left = Math.max(margin, window.innerWidth - rect.width - margin);
    if (top + rect.height > window.innerHeight - margin) top = Math.max(margin, window.innerHeight - rect.height - margin);
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    const firstBtn = menu.querySelector('button[role="menuitem"]');
    if (firstBtn) firstBtn.focus({ preventScroll: true });
  }

  function handleContextMenuForBody(event, selectionText) {
    event.preventDefault();
    hideContextMenu();
    showContextMenu(event.clientX, event.clientY, selectionText);
  }

  function bindContextMenu() {
    const body = $('reading-body');
    body.addEventListener('contextmenu', (event) => {
      const sel = window.getSelection();
      let text = '';
      const anchor = sel && sel.anchorNode;
      if (sel && !sel.isCollapsed && anchor && body.contains(anchor.nodeType === 1 ? anchor : anchor.parentNode)) {
        text = sel.toString();
      }
      if (!state.detail) {
        // 仍阻止浏览器默认菜单并提示
        event.preventDefault();
        showToast('请先打开一封邮件', 'warning');
        return;
      }
      handleContextMenuForBody(event, text);
    });
    // 键盘右键快捷方式（菜单键）
    body.addEventListener('keydown', (event) => {
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        if (!state.detail) return;
        event.preventDefault();
        const sel = window.getSelection();
        const text = sel && !sel.isCollapsed ? sel.toString() : '';
        const rect = body.getBoundingClientRect();
        showContextMenu(rect.left + 24, rect.top + 24, text);
      }
    });

    const menu = $('context-menu');
    menu.addEventListener('click', (event) => {
      const btn = event.target.closest('button[data-action]');
      if (!btn) return;
      const action = btn.getAttribute('data-action');
      hideContextMenu();
      triggerContextAction(action);
    });
    menu.addEventListener('keydown', (event) => {
      const buttons = Array.from(menu.querySelectorAll('button[role="menuitem"]'));
      const idx = buttons.indexOf(document.activeElement);
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        buttons[(idx + 1 + buttons.length) % buttons.length].focus();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        buttons[(idx - 1 + buttons.length) % buttons.length].focus();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        hideContextMenu();
        $('reading-body').focus();
      } else if (event.key === 'Tab') {
        hideContextMenu();
      }
    });
    document.addEventListener('click', (event) => {
      if (!menu.hidden && !menu.contains(event.target)) hideContextMenu();
    });
    document.addEventListener('scroll', () => hideContextMenu(), true);
    window.addEventListener('resize', () => hideContextMenu());
  }

  function triggerContextAction(action) {
    if (!state.detail) return;
    const sel = window.getSelection();
    const body = $('reading-body');
    let selection = '';
    if (sel && !sel.isCollapsed && sel.anchorNode && body.contains(sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentNode)) {
      selection = sel.toString().trim();
    }
    if (action === 'custom') {
      openPromptModal(selection);
      return;
    }
    if (action === 'summarize') {
      runAnalysis({ action: 'summarize', selection: selection || undefined });
    } else if (action === 'translate-zh') {
      runAnalysis({ action: 'translate', target_lang: 'zh-CN', selection: selection || undefined });
    } else if (action === 'translate-en') {
      runAnalysis({ action: 'translate', target_lang: 'en', selection: selection || undefined });
    } else if (action === 'todos') {
      runAnalysis({ action: 'todos', selection: selection || undefined });
    } else if (action === 'reply') {
      runAnalysis({ action: 'reply', selection: selection || undefined });
    }
  }

  // ---------- 自定义提示词 ----------
  function openPromptModal(selection) {
    $('prompt-context').textContent = selection
      ? `将针对选中的 ${selection.length} 个字符进行分析：${selection.slice(0, 120)}${selection.length > 120 ? '…' : ''}`
      : '将针对当前整封邮件进行分析。';
    $('prompt-input').value = '';
    $('prompt-modal').hidden = false;
    $('prompt-input').focus();
  }

  // ---------- AI 分析面板 ----------
  function aiProvider() {
    const p = (bootstrapAi && bootstrapAi.provider) || 'auto';
    return p === 'host' || p === 'openai' ? p : 'auto';
  }

  function aiHasCustomConfig() {
    return Boolean(bootstrapAi && bootstrapAi.has_api_key && bootstrapAi.base_url && bootstrapAi.model);
  }

  function aiUsesHost() {
    const p = aiProvider();
    const hostOk = Boolean(bootstrapAi && bootstrapAi.host_available);
    if (p === 'host') return hostOk;
    if (p === 'openai') return false;
    return hostOk;
  }

  function aiReady() {
    const p = aiProvider();
    const hostOk = Boolean(bootstrapAi && bootstrapAi.host_available);
    if (p === 'host') return hostOk;
    if (p === 'openai') return aiHasCustomConfig();
    return hostOk || aiHasCustomConfig();
  }

  function aiNotReadyHint() {
    const p = aiProvider();
    const hostOk = Boolean(bootstrapAi && bootstrapAi.host_available);
    if (p === 'host' && !hostOk) {
      return '当前环境不支持宿主 AI：请在「设置 → AI 设置」中改用自定义 OpenAI 兼容接口。';
    }
    if (p === 'auto' && !hostOk) {
      return '尚未配置 AI：请先在「设置 → AI 设置」中填写接口地址、模型和 API Key。';
    }
    if (p === 'openai') {
      return '尚未配置 AI：请先在「设置 → AI 设置」中填写接口地址、模型和 API Key。';
    }
    return '尚未配置 AI：请在「设置 → AI 设置」中选择宿主 AI 并完成授权，或填写自定义接口地址、模型和 API Key。';
  }

  function openAiSettings() {
    openSettings('ai');
  }

  const AI_ACTION_META = {
    summarize: { title: '邮件总结', badge: '总结' },
    translate: { title: '邮件翻译', badge: '翻译' },
    todos: { title: '待办提取', badge: '待办' },
    reply: { title: '回复草稿', badge: '回复' },
    ask: { title: '自定义分析', badge: '提问' },
  };

  function closeAiPanel() {
    $('ai-panel').hidden = true;
    $('ai-panel').classList.remove('ai-panel-fit');
    $('ai-panel').style.removeProperty('--ai-panel-max');
    aiLastRequest = null;
    aiBusy = false;
  }

  function setAiPanelChrome(meta, contextText) {
    $('ai-panel').hidden = false;
    $('ai-panel-title').textContent = meta.title;
    $('ai-panel-badge').textContent = meta.badge;
    const ctx = $('ai-panel-context');
    if (contextText) {
      ctx.textContent = contextText;
      ctx.hidden = false;
    } else {
      ctx.hidden = true;
    }
  }

  function setAiLoading(meta, contextText) {
    setAiPanelChrome(meta, contextText);
    $('ai-panel').classList.remove('ai-panel-fit');
    $('ai-panel').style.removeProperty('--ai-panel-max');
    const loadingText = aiUsesHost()
      ? 'AI 正在分析，请稍候…（首次使用宿主 AI 时请在页面授权提示中点击“允许本次”或“始终允许”）'
      : 'AI 正在分析，请稍候…';
    $('ai-panel-body').innerHTML = `
      <div class="ai-loading"><span class="spinner" aria-hidden="true"></span><span>${escapeHtml(loadingText)}</span></div>
    `;
    $('ai-insert-btn').hidden = true;
    $('ai-copy-btn').disabled = true;
    $('ai-retry-btn').disabled = true;
  }

  function scrollAiPanelIntoView() {
    const panel = $('ai-panel');
    const pane = document.querySelector('.reading-pane');
    if (!panel || !pane || panel.hidden) return;
    const toolbar = panel.closest('.reader')?.querySelector('.reader-toolbar');
    const stickyOffset = toolbar ? toolbar.getBoundingClientRect().height : 0;
    const paneRect = pane.getBoundingClientRect();
    const toolbarRect = toolbar ? toolbar.getBoundingClientRect() : null;
    const gap = 10;
    if (toolbarRect) {
      panel.classList.add('ai-panel-fit');
      const available = Math.max(240, Math.floor(paneRect.bottom - toolbarRect.bottom - gap - gap));
      panel.style.setProperty('--ai-panel-max', `${available}px`);
    }
    const panelRect = panel.getBoundingClientRect();
    const top = pane.scrollTop + (panelRect.top - paneRect.top) - stickyOffset - gap;
    pane.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  }

  function setAiTranslateLoading(meta, contextText, segments, targetLang) {
    setAiPanelChrome(meta, contextText);
    $('ai-panel-body').innerHTML = renderBilingualRows(segments, null, targetLang, true);
    $('ai-insert-btn').hidden = true;
    $('ai-copy-btn').disabled = true;
    $('ai-retry-btn').disabled = true;
    scrollAiPanelIntoView();
  }

  function setAiError(message, contextText) {
    $('ai-panel').hidden = false;
    const ctx = $('ai-panel-context');
    if (contextText) {
      ctx.textContent = contextText;
      ctx.hidden = false;
    }
    $('ai-panel-body').innerHTML = `
      <div class="ai-error">
        <div>${escapeHtml(message || 'AI 分析失败')}</div>
        <button type="button" class="btn secondary small" id="ai-error-settings">检查 AI 设置</button>
      </div>
    `;
    const btn = $('ai-error-settings');
    if (btn) btn.addEventListener('click', () => openAiSettings());
    $('ai-copy-btn').disabled = true;
    $('ai-insert-btn').hidden = true;
    $('ai-retry-btn').disabled = false;
  }

  function splitTranslationSegments(text) {
    const normalized = String(text || '').replace(/\r\n?/g, '\n');
    const segments = [];
    for (const rawLine of normalized.split('\n')) {
      const trimmed = rawLine.replace(/[ \t]+$/g, '').trim();
      if (!trimmed) continue;
      if (/^([-*•]\s+|\d+[.)、]\s+)/.test(trimmed) || /^https?:\/\//i.test(trimmed) || /^[-_=—]{3,}$/.test(trimmed)) {
        segments.push(trimmed);
        continue;
      }
      const sentences = trimmed
        .split(/(?<=[.!?])\s+(?=[A-Z0-9"'(\[]|[\u4e00-\u9fff])/u)
        .map((s) => s.trim())
        .filter(Boolean);
      if (sentences.length <= 1) segments.push(trimmed);
      else segments.push(...sentences);
    }
    return segments;
  }

  function stripTranslationHeaderLines(text) {
    return String(text || '')
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .filter((line) => !/^\s*(主题|发件人|收件人|时间|日期|正文|Subject|From|To|Date)\s*[:：]/i.test(line))
      .join('\n')
      .trim();
  }

  function fallbackTranslationSegments(segments, rawContent) {
    const cleaned = stripTranslationHeaderLines(rawContent);
    if (!cleaned) return [];
    const lines = cleaned.split('\n').map((s) => s.trim()).filter(Boolean);
    if (lines.length === segments.length) return lines;
    const paragraphs = cleaned.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean);
    if (paragraphs.length === segments.length) return paragraphs;
    return [];
  }

  function renderBilingualRows(segments, translations, targetLang, loading = false) {
    const targetLabel = targetLang === 'en' ? '英文译文' : '中文译文';
    const hasCjk = /[\u4e00-\u9fff]/.test(segments.join(''));
    const sourceLabel = targetLang === 'en'
      ? (hasCjk ? '中文原文' : '原文')
      : (hasCjk ? '原文' : '英文原文');
    const rows = segments.map((seg, i) => {
      let targetHtml = '';
      if (loading) {
        targetHtml = i === 0
          ? '<span class="ai-seg-loading"><span class="spinner" aria-hidden="true"></span><span>翻译中…</span></span>'
          : '';
      } else {
        const text = translations && typeof translations[i] === 'string' ? translations[i] : '';
        targetHtml = text ? renderMarkdown(text) : '';
      }
      return `<div class="ai-bilingual-row">
        <div class="ai-bilingual-cell ai-bilingual-original">${escapeHtml(seg)}</div>
        <div class="ai-bilingual-cell ai-bilingual-translation" data-copy-primary>${targetHtml}</div>
      </div>`;
    }).join('');
    return `<div class="ai-bilingual">
      <div class="ai-bilingual-head">${sourceLabel}</div>
      <div class="ai-bilingual-head">${targetLabel}</div>
      ${rows}
    </div>`;
  }

  function renderAiContent(content, action, translateInfo) {
    const body = $('ai-panel-body');
    if (action === 'translate' && translateInfo && translateInfo.segments && translateInfo.segments.length) {
      const segments = translateInfo.segments;
      const translations = Array.isArray(translateInfo.translations) && translateInfo.translations.length === segments.length
        ? translateInfo.translations
        : fallbackTranslationSegments(segments, content);
      if (translations.length === segments.length) {
        body.innerHTML = renderBilingualRows(segments, translations, translateInfo.targetLang, false);
      } else {
        const cleaned = stripTranslationHeaderLines(content) || String(content || '').trim();
        body.innerHTML = renderBilingualRows([segments.join('\n')], [cleaned || '（AI 没有返回内容）'], translateInfo.targetLang, false);
      }
    } else {
      body.innerHTML = renderMarkdown(content || '（AI 没有返回内容）');
    }
    $('ai-copy-btn').disabled = false;
    $('ai-retry-btn').disabled = false;
    $('ai-insert-btn').hidden = action !== 'reply';
  }

  async function runAnalysis(req) {
    if (!state.detail) {
      showToast('请先打开一封邮件', 'warning');
      return;
    }
    if (!aiReady()) {
      showToast(aiNotReadyHint(), 'warning', 4200);
      openAiSettings();
      return;
    }
    const action = req.action || 'summarize';
    const meta = AI_ACTION_META[action] || AI_ACTION_META.ask;
    const contextText = req.selection
      ? `分析范围：选中片段（${req.selection.length} 字符）`
      : action === 'ask' && req.prompt
        ? `分析范围：整封邮件 · 提示词：${req.prompt.slice(0, 80)}`
        : '分析范围：当前整封邮件';
    const payload = {
      action,
      message_ids: [state.detail.id],
    };
    if (req.selection) payload.selection = req.selection;
    if (req.prompt) payload.prompt = req.prompt;
    if (req.target_lang) payload.target_lang = req.target_lang;
    const translateOriginal = action === 'translate'
      ? String(req.selection || (state.detail && state.detail.body_text) || '').trim()
      : '';
    const translateSegments = action === 'translate' ? splitTranslationSegments(translateOriginal) : [];
    if (translateSegments.length) payload.segments = translateSegments;

    aiLastRequest = { meta, contextText, payload };
    aiBusy = true;
    if (action === 'translate' && translateSegments.length) {
      setAiTranslateLoading(meta, contextText, translateSegments, payload.target_lang || 'zh-CN');
    } else {
      setAiLoading(meta, contextText);
    }
    try {
      const resp = await api('/api/ai/analyze', { method: 'POST', body: payload });
      aiBusy = false;
      const finalAction = resp.action || action;
      const translateInfo = finalAction === 'translate'
        ? {
            original: translateOriginal,
            segments: translateSegments,
            translations: Array.isArray(resp.translations) ? resp.translations : [],
            targetLang: payload.target_lang || 'zh-CN',
          }
        : null;
      renderAiContent(resp.content, finalAction, translateInfo);
    } catch (err) {
      aiBusy = false;
      setAiError(err.message || 'AI 分析失败', contextText);
    }
  }

  // 轻量 Markdown 渲染（先转义再处理，避免注入）
  function renderMarkdown(text) {
    const src = String(text || '').replace(/\r\n/g, '\n');
    const lines = src.split('\n');
    const out = [];
    let listType = null;
    let inCode = false;
    let codeLines = [];
    const inline = (s) =>
      escapeHtml(s)
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/`([^`]+)`/g, '<code>$1</code>');

    const closeList = () => {
      if (listType) {
        out.push(`</${listType}>`);
        listType = null;
      }
    };

    for (const line of lines) {
      if (/^```/.test(line.trim())) {
        closeList();
        if (inCode) {
          out.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
          codeLines = [];
          inCode = false;
        } else {
          inCode = true;
        }
        continue;
      }
      if (inCode) {
        codeLines.push(line);
        continue;
      }
      const trimmed = line.trim();
      if (!trimmed) {
        closeList();
        continue;
      }
      const heading = trimmed.match(/^#{1,6}\s+(.*)$/);
      if (heading) {
        closeList();
        out.push(`<h4>${inline(heading[1])}</h4>`);
        continue;
      }
      const ul = trimmed.match(/^[-*•]\s+(.*)$/);
      if (ul) {
        if (listType !== 'ul') {
          closeList();
          out.push('<ul>');
          listType = 'ul';
        }
        out.push(`<li>${inline(ul[1])}</li>`);
        continue;
      }
      const ol = trimmed.match(/^\d+[.)、]\s*(.*)$/);
      if (ol) {
        if (listType !== 'ol') {
          closeList();
          out.push('<ol>');
          listType = 'ol';
        }
        out.push(`<li>${inline(ol[1])}</li>`);
        continue;
      }
      closeList();
      out.push(`<p>${inline(trimmed)}</p>`);
    }
    closeList();
    if (inCode) out.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
    return out.join('');
  }

  function bindAiPanel() {
    $('ai-close-btn').addEventListener('click', () => closeAiPanel());
    $('ai-copy-btn').addEventListener('click', async () => {
      const targets = $('ai-panel-body').querySelectorAll('[data-copy-primary]');
      const text = (targets.length
        ? [...targets].map((el) => el.innerText.trim()).filter(Boolean).join('\n\n')
        : $('ai-panel-body').innerText.trim()
      ).trim();
      if (!text) return;
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text);
        } else {
          const ta = document.createElement('textarea');
          ta.value = text;
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          ta.remove();
        }
        showToast('已复制到剪贴板', 'success');
      } catch {
        showToast('复制失败，请手动选择文本复制', 'warning');
      }
    });
    $('ai-retry-btn').addEventListener('click', () => {
      if (aiBusy || !aiLastRequest) return;
      const { payload } = aiLastRequest;
      const req = { action: payload.action };
      if (payload.selection) req.selection = payload.selection;
      if (payload.prompt) req.prompt = payload.prompt;
      if (payload.target_lang) req.target_lang = payload.target_lang;
      runAnalysis(req);
    });
    $('ai-insert-btn').addEventListener('click', () => {
      const text = $('ai-panel-body').innerText.trim();
      if (!text || !state.detail) return;
      openReplyCompose(state.detail, text);
    });
  }

  // ---------- 邮件操作 ----------
  async function toggleFlag() {
    if (!state.detail) return;
    const target = !state.detail.flagged;
    try {
      const resp = await api(`/api/messages/${encodeURIComponent(state.detail.id)}/flags`, {
        method: 'POST',
        body: { flagged: target },
      });
      state.detail.flagged = resp.summary.flagged;
      const item = state.messages.find((m) => m.id === state.detail.id);
      if (item) item.flagged = resp.summary.flagged;
      renderDetailFlagsOnly();
      renderMessageList();
      if (resp.warning) showToast(resp.warning, 'warning');
      refreshBootstrapQuiet();
    } catch (err) {
      showToast(err.message || '更新星标失败', 'error');
    }
  }

  function renderDetailFlagsOnly() {
    if (state.detail) updateReaderButtons(state.detail);
  }

  async function toggleUnread() {
    if (!state.detail) return;
    const target = !state.detail.seen;
    try {
      const resp = await api(`/api/messages/${encodeURIComponent(state.detail.id)}/flags`, {
        method: 'POST',
        body: { seen: target },
      });
      state.detail.seen = target;
      const item = state.messages.find((m) => m.id === state.detail.id);
      if (item) item.seen = target;
      updateReaderButtons(state.detail);
      renderMessageList();
      if (resp && resp.warning) showToast(resp.warning, 'warning');
      refreshBootstrapQuiet();
    } catch (err) {
      showToast(err.message || '更新状态失败', 'error');
    }
  }

  async function deleteCurrentMessage() {
    if (!state.detail) return;
    const isTrash = state.detail.folder === 'trash';
    const ok = await openConfirm({
      title: isTrash ? '彻底删除邮件' : '删除邮件',
      message: isTrash
        ? '这封邮件位于回收站，彻底删除后无法恢复。'
        : '邮件会从当前文件夹移除；真实邮箱账户下会同步移动到回收站文件夹。',
      okLabel: isTrash ? '彻底删除' : '删除',
    });
    if (!ok) return;
    try {
      const resp = await api(`/api/messages/${encodeURIComponent(state.detail.id)}`, { method: 'DELETE' });
      state.messages = state.messages.filter((m) => m.id !== state.detail.id);
      state.totalMatched = Math.max(0, (state.totalMatched || 0) - 1);
      state.detail = null;
      state.selectedId = null;
      renderMessageList();
      showPlaceholder('邮件已删除。');
      $('reading-pane').classList.remove('mobile-open');
      if (resp && resp.warning) showToast(resp.warning, 'warning');
      else showToast(resp && resp.moved_to_trash ? '已移动到回收站' : '邮件已删除', 'success');
      await refreshBootstrap();
    } catch (err) {
      showToast(err.message || '删除邮件失败', 'error');
    }
  }

  let refreshTimer = null;
  function refreshBootstrapQuiet() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshBootstrap().catch(() => undefined);
    }, 500);
  }

  // ---------- 顶部操作 ----------
  async function syncAccount(accountId) {
    if (state.syncing || state.loadingOlder) return;
    const acc = state.accounts.find((a) => a.id === accountId);
    if (!acc) return;
    if (acc.demo) {
      try {
        await refreshBootstrap();
        await loadMessages();
        showToast('列表已刷新', '', 1600);
      } catch (err) {
        showToast(err.message || '刷新失败', 'error');
      }
      return;
    }
    state.syncing = true;
    state.syncingAccountId = acc.id;
    setSyncButtonState(true);
    updateListFooter();
    showToast(`正在同步「${acc.name || acc.email}」收件箱…`, '', 2200);
    try {
      const activeSent = state.accountId === acc.id && state.folder === 'sent';
      const mailbox = activeSent ? acc.sent_folder || 'Sent' : 'INBOX';
      const res = await api(`/api/accounts/${encodeURIComponent(acc.id)}/sync`, {
        method: 'POST',
        body: { mailbox, limit: 30 },
      });
      if (typeof res.has_more === 'boolean') {
        state.historyHasMore[`${acc.id}|${res.mailbox || mailbox}`] = res.has_more;
      }
      const parts = [`同步完成：新增 ${res.created ?? 0} 封，更新 ${res.updated ?? 0} 封`];
      if (res.remote_total) parts.push(`服务器共 ${res.remote_total} 封`);
      if (res.has_more) parts.push('可继续加载更早的历史邮件');
      if (res.warning) parts.push(res.warning);
      showToast(parts.join('；'), 'success', 4600);
    } catch (err) {
      showToast(err.message || '同步失败', 'error', 4600);
    } finally {
      state.syncing = false;
      state.syncingAccountId = null;
      setSyncButtonState(false);
      try {
        await refreshBootstrap();
      } catch {
        /* 忽略 */
      }
      await loadMessages();
    }
  }

  async function doRefresh() {
    if (state.syncing || state.loadingOlder) return;
    const acc = currentAccount();
    if (acc) {
      await syncAccount(acc.id);
      return;
    }
    try {
      await refreshBootstrap();
      await loadMessages();
      showToast('列表已刷新', '', 1600);
    } catch (err) {
      showToast(err.message || '刷新失败', 'error');
    }
  }

  function setSyncButtonState(syncing) {
    const btn = $('refresh-btn');
    if (btn) {
      btn.disabled = syncing;
      btn.textContent = syncing ? '⟳ 同步中…' : '⟳ 刷新';
    }
    renderAccounts();
  }

  function bindTopbar() {
    const input = $('search-input');
    const clear = $('search-clear');
    input.addEventListener('input', () => {
      clear.hidden = !input.value;
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        state.searchQuery = input.value.trim();
        state.aiSearchActive = false;
        $('ai-search-banner').hidden = true;
        updateListHeading();
        loadMessages();
      } else if (event.key === 'Escape') {
        input.value = '';
        clear.hidden = true;
      }
    });
    clear.addEventListener('click', () => {
      input.value = '';
      clear.hidden = true;
      state.searchQuery = '';
      state.aiSearchActive = false;
      $('ai-search-banner').hidden = true;
      updateListHeading();
      loadMessages();
      input.focus();
    });
    $('ai-search-btn').addEventListener('click', runAiSearch);
    $('refresh-btn').addEventListener('click', doRefresh);
    $('list-more-btn').addEventListener('click', handleListMore);
    $('compose-btn').addEventListener('click', () => openCompose({}));
    $('settings-btn').addEventListener('click', () => openSettings('accounts'));
    $('add-account-btn').addEventListener('click', () => {
      openSettings('accounts');
      startNewAccountForm();
    });
    $('welcome-add-btn').addEventListener('click', () => {
      openSettings('accounts');
      startNewAccountForm();
    });
    $('welcome-demo-btn').addEventListener('click', seedDemo);
    $('demo-btn').addEventListener('click', async () => {
      const hasDemo = state.accounts.some((a) => a.demo);
      if (hasDemo) {
        const ok = await openConfirm({
          title: '清除演示邮件',
          message: '将删除演示账户和全部演示邮件，你添加的真实邮箱账户不受影响。',
          okLabel: '清除',
        });
        if (!ok) return;
        try {
          await api('/api/demo/clear', { method: 'POST', body: {} });
          state.selectedId = null;
          state.detail = null;
          await refreshBootstrap();
          updateListHeading();
          await loadMessages();
          showPlaceholder('演示数据已清除。');
          showToast('演示数据已清除', 'success');
        } catch (err) {
          showToast(err.message || '清除演示数据失败', 'error');
        }
      } else {
        await seedDemo();
      }
    });

    ['filter-unread', 'filter-flagged', 'filter-attach'].forEach((id) => {
      $(id).addEventListener('change', () => {
        state.filters.unread = $('filter-unread').checked;
        state.filters.flagged = $('filter-flagged').checked;
        state.filters.attach = $('filter-attach').checked;
        loadMessages();
      });
    });
  }

  async function seedDemo() {
    try {
      await api('/api/demo/seed', { method: 'POST', body: {} });
      await refreshBootstrap();
      if (!state.accountId) {
        const demo = state.accounts.find((a) => a.demo);
        if (demo) state.accountId = demo.id;
      }
      state.folder = 'inbox';
      state.aiSearchActive = false;
      renderAccounts();
      renderFolders();
      updateListHeading();
      await loadMessages();
      showToast('演示邮件已加载，打开任意一封并在正文上右键试试 AI 功能', 'success', 4200);
    } catch (err) {
      showToast(err.message || '加载演示数据失败', 'error');
    }
  }

  // ---------- AI 检索 ----------
  function hideAiSearchBanner() {
    const banner = $('ai-search-banner');
    banner.hidden = true;
    banner.innerHTML = '';
  }

  function renderAiSearchBanner(resp, query) {
    const banner = $('ai-search-banner');
    const chips = [];
    const interp = resp.interpreted || {};
    if (Array.isArray(interp.keywords)) {
      for (const k of interp.keywords.filter(Boolean)) chips.push(`关键词：${k}`);
    }
    if (interp.from) chips.push(`发件人含：${interp.from}`);
    if (interp.subject) chips.push(`主题含：${interp.subject}`);
    if (interp.after) chips.push(`晚于：${interp.after}`);
    if (interp.before) chips.push(`早于：${interp.before}`);
    if (interp.unread_only) chips.push('仅未读');
    if (interp.has_attachment) chips.push('含附件');
    const explanation = resp.explanation || `AI 已根据「${query}」检索本地邮件`;
    banner.innerHTML = `
      <div class="ai-banner-main"><strong>✦ AI 检索：</strong>${escapeHtml(explanation)}</div>
      ${chips.length ? `<div class="ai-banner-chips">${chips.map((c) => `<span class="ai-chip">${escapeHtml(c)}</span>`).join('')}</div>` : ''}
      <button type="button" class="btn ghost small" id="ai-banner-clear">退出 AI 检索</button>
    `;
    banner.hidden = false;
    const clear = banner.querySelector('#ai-banner-clear');
    if (clear) {
      clear.addEventListener('click', () => {
        state.aiSearchActive = false;
        state.searchQuery = '';
        $('search-input').value = '';
        $('search-clear').hidden = true;
        hideAiSearchBanner();
        updateListHeading();
        loadMessages();
      });
    }
  }

  async function runAiSearch() {
    const input = $('search-input');
    const query = input.value.trim();
    if (!query) {
      showToast('请先在搜索框输入自然语言描述，例如「上周财务发的关于发票的未读邮件」', 'warning');
      input.focus();
      return;
    }
    if (!aiReady()) {
      showToast(aiNotReadyHint(), 'warning', 4200);
      openAiSettings();
      return;
    }
    const btn = $('ai-search-btn');
    const loading = $('list-loading');
    btn.disabled = true;
    btn.textContent = '✦ 解析中…';
    loading.hidden = false;
    try {
      const resp = await api('/api/ai/search', {
        method: 'POST',
        body: { query, limit: 50, account_id: state.accountId || undefined },
      });
      state.messages = resp.items || [];
      state.totalMatched = resp.total ?? state.messages.length;
      state.aiSearchActive = true;
      state.searchQuery = query;
      $('search-clear').hidden = false;
      renderMessageList();
      renderAiSearchBanner(resp, query);
      updateListHeading();
      const sub = $('list-subtitle');
      sub.textContent = `AI 检索 · 命中 ${resp.total ?? state.messages.length} 封`;
    } catch (err) {
      showToast(err.message || 'AI 检索失败', 'error', 4600);
    } finally {
      btn.disabled = false;
      btn.textContent = '✦ AI 检索';
      loading.hidden = true;
    }
  }

  // ---------- 设置：账户 ----------
  const SECURITY_OPTIONS = [
    ['tls', 'SSL/TLS（推荐）'],
    ['starttls', 'STARTTLS'],
    ['none', '不加密'],
  ];

  function fillSecuritySelect(select) {
    if (!select || select.options.length) return;
    select.innerHTML = SECURITY_OPTIONS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  }

  function openSettings(tab) {
    $('settings-modal').hidden = false;
    switchSettingsTab(tab || state.settingsTab || 'accounts');
    renderSettingsAccountList();
    fillAiForm(bootstrapAi);
    if (!state.editingAccountId) {
      const acc = currentAccount() || state.accounts[0];
      if (acc) loadAccountIntoForm(acc);
      else startNewAccountForm();
    }
  }

  function switchSettingsTab(tab) {
    const tabs = ['accounts', 'ai', 'eyecare'];
    state.settingsTab = tabs.includes(tab) ? tab : 'accounts';
    for (const name of tabs) {
      const isActive = state.settingsTab === name;
      const tabBtn = $(`settings-tab-${name}`);
      const pane = $(`settings-${name}`);
      if (tabBtn) {
        tabBtn.classList.toggle('active', isActive);
        tabBtn.setAttribute('aria-selected', String(isActive));
      }
      if (pane) pane.hidden = !isActive;
    }
    if (state.settingsTab === 'ai') fillAiForm(bootstrapAi);
    if (state.settingsTab === 'eyecare') applyEyeCare();
  }

  function renderSettingsAccountList() {
    const list = $('acc-side-list');
    if (!list) return;
    if (!state.accounts.length) {
      list.innerHTML = '<span class="muted small" style="padding:4px 2px">还没有邮箱账户</span>';
      return;
    }
    list.innerHTML = state.accounts
      .map(
        (a) => `
        <button type="button" class="acc-side-item ${state.editingAccountId === a.id ? 'active' : ''}" data-side-account="${escapeHtml(a.id)}">
          <span class="nm">${escapeHtml(a.name || a.email)}${a.demo ? ' <span class="demo-tag">演示</span>' : ''}</span>
          <span class="em">${escapeHtml(a.email || '(无地址)')}</span>
        </button>
      `,
      )
      .join('');
    list.querySelectorAll('[data-side-account]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const acc = state.accounts.find((a) => a.id === btn.getAttribute('data-side-account'));
        if (acc) loadAccountIntoForm(acc);
      });
    });
  }

  function populatePresets() {
    const select = $('acc-preset');
    if (!select) return;
    const current = select.value || 'custom';
    const opts = [`<option value="custom">自定义 / 其他</option>`];
    for (const p of state.presets || []) {
      opts.push(`<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`);
    }
    select.innerHTML = opts.join('');
    select.value = current;
  }

  function fillSecurityAndPresets() {
    ['acc-smtp-security', 'acc-imap-security', 'acc-pop3-security'].forEach((id) => fillSecuritySelect($(id)));
    populatePresets();
    const proto = $('acc-protocol');
    if (proto && !proto.dataset.bound) {
      proto.dataset.bound = '1';
      proto.addEventListener('change', () => {
        $('acc-note').textContent =
          proto.value === 'pop3'
            ? 'POP3 只会收取收件箱邮件，不保留服务器上的文件夹结构；如需多文件夹建议使用 IMAP。'
            : '';
      });
    }
    const preset = $('acc-preset');
    if (preset && !preset.dataset.bound) {
      preset.dataset.bound = '1';
      preset.addEventListener('change', () => {
        const p = (state.presets || []).find((x) => x.id === preset.value);
        if (!p) {
          $('acc-note').textContent = '请手动填写各服务器地址、端口和加密方式。';
          return;
        }
        $('acc-protocol').value = p.incoming_protocol || 'imap';
        $('acc-imap-host').value = p.imap_host || '';
        $('acc-imap-port').value = p.imap_port || 993;
        $('acc-imap-security').value = p.imap_security || 'tls';
        $('acc-pop3-host').value = p.pop3_host || '';
        $('acc-pop3-port').value = p.pop3_port || 995;
        $('acc-pop3-security').value = p.pop3_security || 'tls';
        $('acc-smtp-host').value = p.smtp_host || '';
        $('acc-smtp-port').value = p.smtp_port || 465;
        $('acc-smtp-security').value = p.smtp_security || 'tls';
        $('acc-sent-folder').value = p.sent_folder || '';
        $('acc-trash-folder').value = p.trash_folder || '';
        $('acc-note').textContent = p.note || '';
      });
    }
  }

  function clearAccountResult() {
    const el = $('acc-result');
    el.textContent = '';
    el.className = 'form-result';
  }

  function setAccountResult(text, ok) {
    const el = $('acc-result');
    el.textContent = text;
    el.className = `form-result ${ok ? 'ok' : 'err'}`;
  }

  function startNewAccountForm() {
    state.editingAccountId = null;
    $('acc-id').value = '';
    $('account-form').reset();
    $('acc-preset').value = 'custom';
    $('acc-protocol').value = 'imap';
    $('acc-imap-port').value = '993';
    $('acc-pop3-port').value = '995';
    $('acc-smtp-port').value = '465';
    $('acc-imap-security').value = 'tls';
    $('acc-pop3-security').value = 'tls';
    $('acc-smtp-security').value = 'tls';
    $('acc-password').placeholder = '填写邮箱授权码或应用专用密码';
    $('acc-note').textContent = '常见邮箱通常需要先在网页端开启 IMAP/POP3/SMTP 并生成「授权码」，而不是登录密码。';
    $('acc-delete-btn').disabled = true;
    $('acc-test-btn').disabled = true;
    $('acc-folders-btn').disabled = true;
    clearAccountResult();
    $('folder-options').innerHTML = '';
    renderSettingsAccountList();
    $('acc-name').focus();
  }

  function loadAccountIntoForm(acc) {
    state.editingAccountId = acc.id;
    $('acc-id').value = acc.id;
    $('acc-name').value = acc.name || '';
    $('acc-email').value = acc.email || '';
    $('acc-username').value = acc.username || '';
    $('acc-password').value = '';
    $('acc-password').placeholder = acc.has_password ? '已保存授权码（留空表示不修改）' : '填写邮箱授权码或应用专用密码';
    const presetExists = (state.presets || []).some((p) => p.id === acc.provider);
    $('acc-preset').value = presetExists ? acc.provider : 'custom';
    $('acc-protocol').value = acc.incoming_protocol || 'imap';
    $('acc-smtp-host').value = acc.smtp_host || '';
    $('acc-smtp-port').value = acc.smtp_port || 465;
    $('acc-smtp-security').value = acc.smtp_security || 'tls';
    $('acc-imap-host').value = acc.imap_host || '';
    $('acc-imap-port').value = acc.imap_port || 993;
    $('acc-imap-security').value = acc.imap_security || 'tls';
    $('acc-pop3-host').value = acc.pop3_host || '';
    $('acc-pop3-port').value = acc.pop3_port || 995;
    $('acc-pop3-security').value = acc.pop3_security || 'tls';
    $('acc-sent-folder').value = acc.sent_folder || '';
    $('acc-trash-folder').value = acc.trash_folder || '';
    const preset = (state.presets || []).find((p) => p.id === acc.provider);
    $('acc-note').textContent = acc.demo
      ? '这是演示账户，不能连接真实邮件服务器，也不能发送邮件。'
      : (preset && preset.note) || '';
    const readonly = Boolean(acc.demo);
    $('acc-delete-btn').disabled = false;
    $('acc-test-btn').disabled = readonly;
    $('acc-folders-btn').disabled = readonly;
    $('acc-save-btn').disabled = readonly;
    for (const id of ['acc-name', 'acc-email', 'acc-username', 'acc-password', 'acc-preset', 'acc-protocol', 'acc-smtp-host', 'acc-smtp-port', 'acc-smtp-security', 'acc-imap-host', 'acc-imap-port', 'acc-imap-security', 'acc-pop3-host', 'acc-pop3-port', 'acc-pop3-security', 'acc-sent-folder', 'acc-trash-folder']) {
      $(id).disabled = readonly;
    }
    clearAccountResult();
    $('folder-options').innerHTML = '';
    renderSettingsAccountList();
  }

  function readAccountForm() {
    const payload = {
      id: $('acc-id').value.trim() || undefined,
      name: $('acc-name').value.trim(),
      email: $('acc-email').value.trim(),
      provider: $('acc-preset').value || 'custom',
      incoming_protocol: $('acc-protocol').value || 'imap',
      imap_host: $('acc-imap-host').value.trim(),
      imap_port: Number($('acc-imap-port').value) || 993,
      imap_security: $('acc-imap-security').value || 'tls',
      pop3_host: $('acc-pop3-host').value.trim(),
      pop3_port: Number($('acc-pop3-port').value) || 995,
      pop3_security: $('acc-pop3-security').value || 'tls',
      smtp_host: $('acc-smtp-host').value.trim(),
      smtp_port: Number($('acc-smtp-port').value) || 465,
      smtp_security: $('acc-smtp-security').value || 'tls',
      username: $('acc-username').value.trim(),
      sent_folder: $('acc-sent-folder').value.trim(),
      trash_folder: $('acc-trash-folder').value.trim(),
    };
    const password = $('acc-password').value;
    if (password) payload.password = password;
    return payload;
  }

  async function saveAccountForm() {
    clearAccountResult();
    const payload = readAccountForm();
    if (!payload.email) {
      setAccountResult('请填写邮箱地址。', false);
      $('acc-email').focus();
      return false;
    }
    if (!payload.id && !payload.password) {
      setAccountResult('新建账户需要填写密码或授权码。', false);
      $('acc-password').focus();
      return false;
    }
    if (payload.incoming_protocol === 'imap' && !payload.imap_host) {
      setAccountResult('请填写 IMAP 收件服务器地址。', false);
      $('acc-imap-host').focus();
      return false;
    }
    if (payload.incoming_protocol === 'pop3' && !payload.pop3_host) {
      setAccountResult('请填写 POP3 收件服务器地址。', false);
      $('acc-pop3-host').focus();
      return false;
    }
    if (!payload.smtp_host) {
      setAccountResult('请填写发信服务器（SMTP）地址。', false);
      $('acc-smtp-host').focus();
      return false;
    }
    const btn = $('acc-save-btn');
    btn.disabled = true;
    try {
      const saved = await api('/api/accounts', { method: 'POST', body: payload });
      await refreshBootstrap();
      const acc = state.accounts.find((a) => a.id === saved.id);
      if (acc) loadAccountIntoForm(acc);
      setAccountResult(payload.id ? '账户已更新。' : '账户已保存，可以点击「测试连接」或「读取文件夹」验证配置。', true);
      showToast(payload.id ? '账户已更新' : '邮箱账户已添加', 'success');
      if (!state.accountId) {
        state.accountId = saved.id;
        renderAccounts();
        updateListHeading();
        await loadMessages();
      } else {
        renderAccounts();
      }
      return true;
    } catch (err) {
      setAccountResult(err.message || '保存账户失败', false);
      return false;
    } finally {
      btn.disabled = false;
    }
  }

  async function testAccountConnection() {
    const id = $('acc-id').value.trim();
    if (!id) {
      setAccountResult('请先保存账户，再测试连接。', false);
      return;
    }
    const btn = $('acc-test-btn');
    btn.disabled = true;
    const original = btn.textContent;
    btn.textContent = '测试中…';
    setAccountResult('正在连接服务器并验证登录…', true);
    try {
      const res = await api(`/api/accounts/${encodeURIComponent(id)}/test`, { method: 'POST', body: {} });
      setAccountResult(res.message || '连接成功', true);
      showToast(res.message || '连接测试成功', 'success');
    } catch (err) {
      setAccountResult(err.message || '连接测试失败', false);
      showToast(err.message || '连接测试失败', 'error', 4600);
    } finally {
      btn.disabled = false;
      btn.textContent = original;
    }
  }

  async function fetchAccountFolders() {
    const id = $('acc-id').value.trim();
    if (!id) {
      setAccountResult('请先保存账户，再读取文件夹。', false);
      return;
    }
    const btn = $('acc-folders-btn');
    btn.disabled = true;
    btn.textContent = '读取中…';
    try {
      const folders = await api(`/api/accounts/${encodeURIComponent(id)}/folders`);
      const names = Array.isArray(folders) ? folders.map((f) => f.name) : [];
      state.folderNames = names;
      $('folder-options').innerHTML = names.map((n) => `<option value="${escapeHtml(n)}"></option>`).join('');
      setAccountResult(`已读取 ${names.length} 个文件夹：${names.slice(0, 8).join('、')}${names.length > 8 ? ' 等' : ''}`, true);
      await refreshBootstrap();
      renderFolders();
    } catch (err) {
      setAccountResult(err.message || '读取文件夹失败', false);
      showToast(err.message || '读取文件夹失败', 'error', 4600);
    } finally {
      btn.disabled = false;
      btn.textContent = '读取文件夹';
    }
  }

  async function deleteEditingAccount() {
    const id = $('acc-id').value.trim();
    if (!id) return;
    const acc = state.accounts.find((a) => a.id === id);
    const ok = await openConfirm({
      title: '删除邮箱账户',
      message: `将删除账户「${(acc && (acc.name || acc.email)) || id}」及其在本地缓存的邮件与附件。服务器上的邮件不受影响。`,
      okLabel: '删除账户',
    });
    if (!ok) return;
    try {
      await api(`/api/accounts/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (state.accountId === id) {
        state.accountId = null;
        state.detail = null;
        state.selectedId = null;
      }
      state.editingAccountId = null;
      await refreshBootstrap();
      if (state.accounts.length) loadAccountIntoForm(state.accounts[0]);
      else startNewAccountForm();
      updateListHeading();
      await loadMessages();
      showPlaceholder('从中间列表选择一封邮件开始阅读。');
      showToast('账户已删除', 'success');
    } catch (err) {
      setAccountResult(err.message || '删除账户失败', false);
    }
  }

  function bindSettings() {
    document.querySelectorAll('[data-settings-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchSettingsTab(btn.getAttribute('data-settings-tab')));
    });
    $('acc-new-btn').addEventListener('click', startNewAccountForm);
    $('account-form').addEventListener('submit', (event) => {
      event.preventDefault();
      saveAccountForm();
    });
    $('acc-test-btn').addEventListener('click', testAccountConnection);
    $('acc-folders-btn').addEventListener('click', fetchAccountFolders);
    $('acc-delete-btn').addEventListener('click', deleteEditingAccount);

    // AI 设置
    $('ai-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      await saveAiSettingsForm();
    });
    const aiProviderSelect = $('ai-provider');
    if (aiProviderSelect) {
      aiProviderSelect.addEventListener('change', () => updateAiProviderUi());
    }
    $('ai-test-btn').addEventListener('click', async () => {
      const saved = await saveAiSettingsForm(true);
      if (!saved) return;
      const btn = $('ai-test-btn');
      const original = btn.textContent;
      btn.disabled = true;
      btn.textContent = '测试中…';
      setAiResult('正在请求 AI（首次使用宿主 AI 时请在页面提示中授权）…', true);
      try {
        const res = await api('/api/ai/test', { method: 'POST', body: {} });
        const parts = [res.message || 'AI 连接成功'];
        if (res.model) parts.push(`模型：${res.model}`);
        if (res.reply) parts.push(`回复：${String(res.reply).slice(0, 40)}`);
        setAiResult(parts.join('；'), true);
        showToast('AI 连接成功', 'success');
      } catch (err) {
        setAiResult(err.message || 'AI 连接测试失败', false);
        showToast(err.message || 'AI 连接测试失败', 'error', 4600);
      } finally {
        btn.disabled = false;
        btn.textContent = original;
      }
    });
    $('ai-clear-key-btn').addEventListener('click', async () => {
      const ok = await openConfirm({
        title: '清除 API Key',
        message: '将删除本地保存的 AI API Key，其他 AI 设置（接口地址、模型）会保留。',
        okLabel: '清除',
      });
      if (!ok) return;
      try {
        const data = await api('/api/settings/ai', { method: 'PUT', body: { clear_api_key: true } });
        bootstrapAi = data;
        fillAiForm(data);
        setAiResult('API Key 已清除。', true);
        refreshBootstrapQuiet();
      } catch (err) {
        setAiResult(err.message || '清除失败', false);
      }
    });
    document.querySelectorAll('[data-ai-preset]').forEach((chip) => {
      chip.addEventListener('click', () => {
        const id = chip.getAttribute('data-ai-preset');
        const map = {
          deepseek: { base_url: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
          openai: { base_url: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
          qwen: { base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
          moonshot: { base_url: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
        };
        const p = map[id];
        if (!p) return;
        $('ai-base-url').value = p.base_url;
        $('ai-model').value = p.model;
        if ($('ai-provider')) {
          $('ai-provider').value = 'openai';
          updateAiProviderUi();
        }
        showToast('已填入预设，请继续填写你的 API Key', '', 2200);
        $('ai-api-key').focus();
      });
    });
  }

  function setAiResult(text, ok) {
    const el = $('ai-result');
    el.textContent = text;
    el.className = `form-result ${ok ? 'ok' : 'err'}`;
  }

  function updateAiProviderUi() {
    const sel = $('ai-provider');
    if (!sel) return;
    const hostOk = Boolean(bootstrapAi && bootstrapAi.host_available);
    const hostOpt = sel.querySelector('option[value="host"]');
    if (hostOpt) {
      hostOpt.disabled = !hostOk;
      hostOpt.textContent = hostOk ? 'MiniMax Code 宿主 AI（无需 API Key）' : 'MiniMax Code 宿主 AI（当前环境不可用）';
    }
    const note = $('ai-provider-note');
    if (note) {
      note.textContent = hostOk
        ? '宿主 AI 会使用 MiniMax Code 当前账号可用的模型与额度，无需填写 API Key；首次调用时宿主会弹出一次授权（允许本次 / 始终允许）。下方自定义接口配置仅在改用 OpenAI 兼容接口时生效。'
        : '当前环境未检测到宿主 AI，请使用下方自定义 OpenAI 兼容接口并填写 API Key。';
    }
  }

  function fillAiForm(ai) {
    if (!ai) return;
    // 仅在用户没有正在编辑表单时覆盖，避免输入被刷新打断。
    const providerSel = $('ai-provider');
    if (providerSel) {
      let provider = ai.provider === 'host' || ai.provider === 'openai' ? ai.provider : 'auto';
      if (provider === 'host' && !ai.host_available) provider = 'auto';
      providerSel.value = provider;
    }
    updateAiProviderUi();
    $('ai-base-url').value = ai.base_url || '';
    $('ai-model').value = ai.model || '';
    $('ai-language').value = ai.language || 'zh-CN';
    $('ai-api-key').value = '';
    $('ai-api-key').placeholder = ai.has_api_key ? '已保存 API Key（留空表示不修改）' : 'sk-...';
    $('ai-key-note').textContent = ai.has_api_key
      ? 'API Key 已加密保存在本机；出于安全考虑不会再次显示，留空则保持不变。'
      : '尚未保存 API Key。支持 OpenAI Chat Completions 兼容接口。';
    $('ai-clear-key-btn').disabled = !ai.has_api_key;
  }

  async function saveAiSettingsForm(silent = false) {
    $('ai-result').className = 'form-result';
    if (!silent) $('ai-result').textContent = '';
    const provider = $('ai-provider') ? $('ai-provider').value || 'auto' : 'auto';
    const payload = {
      provider,
      base_url: $('ai-base-url').value.trim(),
      model: $('ai-model').value.trim(),
      language: $('ai-language').value || 'zh-CN',
    };
    const key = $('ai-api-key').value.trim();
    if (key) payload.api_key = key;
    const hostOk = Boolean(bootstrapAi && bootstrapAi.host_available);
    if (provider === 'host' && !hostOk) {
      setAiResult('当前环境不支持宿主 AI，请改用自定义 OpenAI 兼容接口。', false);
      return false;
    }
    const usesCustom = provider === 'openai' || (provider === 'auto' && !hostOk);
    if (usesCustom) {
      if (!payload.base_url || !payload.model) {
        setAiResult('请填写接口地址与模型名称。', false);
        return false;
      }
      if (!key && !(bootstrapAi && bootstrapAi.has_api_key)) {
        setAiResult('请填写 API Key。', false);
        return false;
      }
    }
    try {
      const data = await api('/api/settings/ai', { method: 'PUT', body: payload });
      bootstrapAi = data;
      fillAiForm(data);
      if (!silent) {
        setAiResult('AI 设置已保存。', true);
        showToast('AI 设置已保存', 'success');
      }
      refreshBootstrapQuiet();
      return true;
    } catch (err) {
      setAiResult(err.message || '保存 AI 设置失败', false);
      return false;
    }
  }

  // ---------- 写信 ----------
  function renderComposeAccounts(selectId) {
    const select = $('compose-account');
    if (!select) return;
    const current = selectId || select.value;
    if (!state.accounts.length) {
      select.innerHTML = '<option value="">（暂无邮箱账户）</option>';
      select.value = '';
      updateComposeAccountWarning();
      return;
    }
    select.innerHTML = state.accounts
      .map(
        (a) =>
          `<option value="${escapeHtml(a.id)}">${escapeHtml(a.name || a.email)}${a.demo ? '（演示）' : ''} <${escapeHtml(a.email || '')}></option>`,
      )
      .join('');
    if (current && state.accounts.some((a) => a.id === current)) {
      select.value = current;
    } else if (state.accountId && state.accounts.some((a) => a.id === state.accountId)) {
      select.value = state.accountId;
    } else {
      select.value = state.accounts[0].id;
    }
    updateComposeAccountWarning();
  }

  function updateComposeAccountWarning() {
    const id = $('compose-account').value;
    const acc = state.accounts.find((a) => a.id === id);
    const warn = $('compose-demo-warning');
    const sendBtn = $('compose-send-btn');
    if (!acc) {
      warn.textContent = '还没有可用的邮箱账户，请先在「设置 → 邮箱账户」中添加并配置真实邮箱账户。';
      warn.hidden = false;
      sendBtn.disabled = true;
      return;
    }
    if (acc.demo) {
      warn.textContent = '演示账户不能发送真实邮件，请先在「设置 → 邮箱账户」中添加并配置真实邮箱账户。';
      warn.hidden = false;
      sendBtn.disabled = true;
    } else {
      warn.hidden = true;
      sendBtn.disabled = false;
    }
  }

  function resetComposeState() {
    state.compose = {
      open: false,
      draftId: null,
      inReplyTo: '',
      references: '',
      attachments: [],
      dirty: false,
    };
    $('compose-form').reset();
    $('compose-attachments').innerHTML = '';
    $('compose-files').value = '';
    $('compose-draft-state').textContent = '';
    $('compose-title').textContent = '写邮件';
  }

  function openCompose({ accountId, to = '', cc = '', bcc = '', subject = '', body = '', draftId = null, inReplyTo = '', references = '' }) {
    resetComposeState();
    state.compose.open = true;
    state.compose.draftId = draftId;
    state.compose.inReplyTo = inReplyTo || '';
    state.compose.references = references || '';
    $('compose-modal').hidden = false;
    renderComposeAccounts(accountId || state.accountId || undefined);
    $('compose-to').value = to;
    $('compose-cc').value = cc;
    $('compose-bcc').value = bcc;
    $('compose-subject').value = subject;
    $('compose-body').value = body;
    $('compose-draft-state').textContent = draftId ? '已加载草稿' : '';
    $('compose-title').textContent = draftId ? '编辑草稿' : '写邮件';
    $('compose-to').focus();
  }

  function buildQuotedBody(detail, prefixHeader) {
    const lines = [];
    lines.push('');
    lines.push('');
    lines.push('------------------ 原始邮件 ------------------');
    if (prefixHeader) lines.push(prefixHeader);
    lines.push(`发件人：${detail.from_line || detail.from_addr || ''}`);
    lines.push(`发送时间：${formatFullDate(detail.timestamp)}`);
    lines.push(`主题：${detail.subject || ''}`);
    if (detail.to && detail.to.length) lines.push(`收件人：${detail.to.join(', ')}`);
    lines.push('');
    const bodyText = detail.body_text || '';
    for (const line of bodyText.split('\n')) {
      lines.push(line ? `> ${line}` : '>');
    }
    return lines.join('\n');
  }

  function openReplyCompose(detail, overrideBody) {
    if (!detail) return;
    const subject = /^re:/i.test(detail.subject || '') ? detail.subject : `Re: ${detail.subject || ''}`;
    const body = overrideBody !== undefined ? `${overrideBody}\n${buildQuotedBody(detail)}` : buildQuotedBody(detail);
    openCompose({
      accountId: detail.account_id,
      to: detail.from_addr || '',
      subject,
      body,
      inReplyTo: detail.message_id || '',
      references: detail.message_id || '',
    });
  }

  function openForwardCompose(detail) {
    if (!detail) return;
    const subject = /^fwd:/i.test(detail.subject || '') ? detail.subject : `Fwd: ${detail.subject || ''}`;
    const header = `转发的邮件：`;
    openCompose({
      accountId: detail.account_id,
      subject,
      body: buildQuotedBody(detail, header),
    });
  }

  function openComposeFromDraft(draft) {
    openCompose({
      accountId: draft.account_id || undefined,
      to: draft.to || '',
      cc: draft.cc || '',
      bcc: draft.bcc || '',
      subject: draft.subject || '',
      body: draft.body || '',
      draftId: draft.id,
      inReplyTo: draft.in_reply_to || '',
      references: draft.references || '',
    });
  }

  function readFileBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || '');
        const comma = result.indexOf(',');
        resolve(comma >= 0 ? result.slice(comma + 1) : result);
      };
      reader.onerror = () => reject(new Error('读取文件失败'));
      reader.readAsDataURL(file);
    });
  }

  function renderComposeAttachments() {
    const ul = $('compose-attachments');
    const atts = state.compose.attachments;
    if (!atts.length) {
      ul.innerHTML = '';
      return;
    }
    ul.innerHTML = atts
      .map(
        (a, idx) => `
        <li>
          <span class="attach-ico" aria-hidden="true">📎</span>
          <span class="att-name" title="${escapeHtml(a.filename)}">${escapeHtml(a.filename)}</span>
          <span class="att-size">${escapeHtml(formatSize(a.size))}</span>
          <button type="button" class="icon-btn" data-att-remove="${idx}" aria-label="移除附件 ${escapeHtml(a.filename)}">✕</button>
        </li>
      `,
      )
      .join('');
    ul.querySelectorAll('[data-att-remove]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-att-remove'));
        state.compose.attachments.splice(idx, 1);
        renderComposeAttachments();
        state.compose.dirty = true;
      });
    });
  }

  async function handleComposeFiles(fileList) {
    const files = Array.from(fileList || []);
    const MAX_ONE = 20 * 1024 * 1024;
    const MAX_TOTAL = 28 * 1024 * 1024;
    for (const file of files) {
      if (file.size > MAX_ONE) {
        showToast(`附件「${file.name}」超过 20MB，无法添加`, 'warning');
        continue;
      }
      const currentTotal = state.compose.attachments.reduce((s, a) => s + (a.rawSize || 0), 0);
      if (currentTotal + file.size > MAX_TOTAL) {
        showToast('附件总大小超过 28MB，无法继续添加', 'warning');
        break;
      }
      try {
        const data = await readFileBase64(file);
        state.compose.attachments.push({
          filename: file.name,
          mime: file.type || 'application/octet-stream',
          data_base64: data,
          size: data.length,
          rawSize: file.size,
        });
      } catch {
        showToast(`读取附件「${file.name}」失败`, 'error');
      }
    }
    $('compose-files').value = '';
    renderComposeAttachments();
    state.compose.dirty = true;
  }

  function composePayload() {
    const accountId = $('compose-account').value;
    const payload = {
      account_id: accountId,
      to: splitRecipients($('compose-to').value),
      cc: splitRecipients($('compose-cc').value),
      bcc: splitRecipients($('compose-bcc').value),
      subject: $('compose-subject').value.trim(),
      text_body: $('compose-body').value,
      attachments: state.compose.attachments.map((a) => ({
        filename: a.filename,
        mime: a.mime,
        data_base64: a.data_base64,
      })),
    };
    if (state.compose.inReplyTo) payload.in_reply_to = state.compose.inReplyTo;
    if (state.compose.references) payload.references = state.compose.references;
    if (state.compose.draftId) payload.draft_id = state.compose.draftId;
    return payload;
  }

  function composeIsEmpty() {
    return (
      !$('compose-to').value.trim() &&
      !$('compose-cc').value.trim() &&
      !$('compose-bcc').value.trim() &&
      !$('compose-subject').value.trim() &&
      !$('compose-body').value.trim() &&
      !state.compose.attachments.length
    );
  }

  async function saveComposeDraft(showFeedback = true) {
    if (!state.accounts.length) {
      if (showFeedback) showToast('请先添加邮箱账户，再保存草稿', 'warning');
      return null;
    }
    if (composeIsEmpty()) {
      if (showFeedback) showToast('邮件内容为空，无需保存草稿', 'warning');
      return null;
    }
    const accountId = $('compose-account').value || '';
    const draft = {
      id: state.compose.draftId || '',
      account_id: accountId,
      to: $('compose-to').value.trim(),
      cc: $('compose-cc').value.trim(),
      bcc: $('compose-bcc').value.trim(),
      subject: $('compose-subject').value.trim(),
      body: $('compose-body').value,
      in_reply_to: state.compose.inReplyTo || '',
      references: state.compose.references || '',
      updated_at: '',
    };
    try {
      const saved = await api('/api/drafts', { method: 'POST', body: draft });
      state.compose.draftId = saved.id;
      state.compose.dirty = false;
      $('compose-draft-state').textContent = '草稿已保存';
      $('compose-title').textContent = '编辑草稿';
      if (showFeedback) showToast('草稿已保存', 'success');
      refreshBootstrapQuiet();
      if (state.folder === 'drafts') loadDrafts().catch(() => undefined);
      return saved;
    } catch (err) {
      if (showFeedback) showToast(err.message || '保存草稿失败', 'error');
      return null;
    }
  }

  async function sendCompose() {
    const accountId = $('compose-account').value;
    const acc = state.accounts.find((a) => a.id === accountId);
    if (!acc) {
      showToast('请先选择发件账户', 'warning');
      return;
    }
    if (acc.demo) {
      showToast('演示账户不能发送真实邮件', 'warning');
      return;
    }
    const to = splitRecipients($('compose-to').value);
    if (!to.length) {
      showToast('请填写至少一个收件人地址', 'warning');
      $('compose-to').focus();
      return;
    }
    const payload = composePayload();
    const btn = $('compose-send-btn');
    const original = btn.textContent;
    btn.disabled = true;
    btn.textContent = '发送中…';
    try {
      const resp = await api('/api/send', { method: 'POST', body: payload });
      $('compose-modal').hidden = true;
      resetComposeState();
      if (resp.warning) showToast(`邮件已发送；${resp.warning}`, 'warning', 4600);
      else showToast('邮件已发送', 'success');
      await refreshBootstrap();
      if (state.folder === 'sent') await loadMessages();
      else if (state.folder === 'inbox' || state.folder === 'all') loadMessages().catch(() => undefined);
    } catch (err) {
      showToast(err.message || '发送邮件失败', 'error', 5200);
    } finally {
      btn.disabled = false;
      btn.textContent = original;
      updateComposeAccountWarning();
    }
  }

  async function closeCompose(force = false) {
    if (!state.compose.open) {
      $('compose-modal').hidden = true;
      return;
    }
    if (!force && state.compose.dirty && !composeIsEmpty()) {
      const ok = await openConfirm({
        title: '放弃未发送的邮件？',
        message: '当前邮件尚未保存为草稿或发送，关闭后内容会丢失。',
        okLabel: '放弃',
      });
      if (!ok) return;
    }
    $('compose-modal').hidden = true;
    resetComposeState();
  }

  function bindCompose() {
    $('compose-account').addEventListener('change', updateComposeAccountWarning);
    ['compose-to', 'compose-cc', 'compose-bcc', 'compose-subject', 'compose-body'].forEach((id) => {
      $(id).addEventListener('input', () => {
        state.compose.dirty = true;
        if (state.compose.draftId) $('compose-draft-state').textContent = '有未保存修改';
      });
    });
    $('compose-files').addEventListener('change', (event) => handleComposeFiles(event.target.files));
    $('compose-form').addEventListener('submit', (event) => {
      event.preventDefault();
      sendCompose();
    });
    $('compose-draft-btn').addEventListener('click', () => saveComposeDraft(true));
    document.querySelectorAll('.js-close-compose').forEach((btn) => {
      btn.addEventListener('click', () => closeCompose(false));
    });
  }

  // ---------- 全局键盘 / 弹窗 / 初始化 ----------
  function bindGlobal() {
    document.querySelectorAll('[data-close]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-close');
        if (id === 'settings-modal') {
          $('settings-modal').hidden = true;
          refreshBootstrap().catch(() => undefined);
        } else if (id === 'prompt-modal') {
          $('prompt-modal').hidden = true;
        }
      });
    });
    $('settings-modal').addEventListener('mousedown', (event) => {
      if (event.target === $('settings-modal')) {
        $('settings-modal').hidden = true;
        refreshBootstrap().catch(() => undefined);
      }
    });
    $('prompt-modal').addEventListener('mousedown', (event) => {
      if (event.target === $('prompt-modal')) $('prompt-modal').hidden = true;
    });
    $('prompt-form').addEventListener('submit', (event) => {
      event.preventDefault();
      const prompt = $('prompt-input').value.trim();
      if (!prompt) {
        showToast('请输入你的提示词', 'warning');
        $('prompt-input').focus();
        return;
      }
      $('prompt-modal').hidden = true;
      // 选中片段在右键时已丢失（模态框打开后），这里检查当前选择；否则按整封邮件处理。
      const sel = window.getSelection();
      const body = $('reading-body');
      let selection = '';
      if (sel && !sel.isCollapsed && sel.anchorNode && body.contains(sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentNode)) {
        selection = sel.toString().trim();
      }
      runAnalysis({ action: 'ask', prompt, selection: selection || undefined });
    });
    $('confirm-cancel').addEventListener('click', () => resolveConfirm(false));
    $('confirm-ok').addEventListener('click', () => resolveConfirm(true));
    $('confirm-modal').addEventListener('mousedown', (event) => {
      if (event.target === $('confirm-modal')) resolveConfirm(false);
    });

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        if (!$('confirm-modal').hidden) {
          resolveConfirm(false);
          return;
        }
        if (!$('context-menu').hidden) {
          hideContextMenu();
          return;
        }
        if (!$('prompt-modal').hidden) {
          $('prompt-modal').hidden = true;
          return;
        }
        if (!$('compose-modal').hidden) {
          closeCompose(false);
          return;
        }
        if (!$('settings-modal').hidden) {
          $('settings-modal').hidden = true;
          refreshBootstrap().catch(() => undefined);
          return;
        }
      }
    });

    // 阅读区操作按钮
    $('back-to-list-btn').addEventListener('click', () => {
      $('reading-pane').classList.remove('mobile-open');
    });
    $('reply-btn').addEventListener('click', () => {
      if (state.detail) openReplyCompose(state.detail);
    });
    $('forward-btn').addEventListener('click', () => {
      if (state.detail) openForwardCompose(state.detail);
    });
    $('flag-btn').addEventListener('click', toggleFlag);
    $('unread-btn').addEventListener('click', toggleUnread);
    $('delete-btn').addEventListener('click', deleteCurrentMessage);
    $('tab-text').addEventListener('click', () => {
      state.showHtml = false;
      applyBodyView();
    });
    $('tab-html').addEventListener('click', () => {
      if (!state.detail || !state.detail.body_html || !state.detail.body_html.trim()) {
        showToast('这封邮件没有 HTML 正文', 'warning');
        return;
      }
      state.showHtml = true;
      applyBodyView();
    });
  }

  async function init() {
    initTheme();
    initEyeCare();
    fillSecurityAndPresets();
    bindTopbar();
    bindContextMenu();
    bindAiPanel();
    bindSettings();
    bindCompose();
    bindGlobal();
    try {
      await refreshBootstrap();
      fillSecurityAndPresets();
      renderComposeAccounts();
      const demo = state.accounts.find((a) => a.demo);
      if (state.accounts.length > 0 && demo) {
        state.accountId = null;
      }
      state.folder = 'inbox';
      updateListHeading();
      if (state.accounts.length === 0) {
        showWelcome(true);
        renderMessageList();
        $('list-empty').hidden = false;
        $('list-empty').innerHTML = `
          <strong>还没有邮箱账户</strong>
          <span>点击「添加邮箱账户」配置你的第一个邮箱（支持 QQ、163、Gmail、Outlook 等预设），或者先加载演示邮件体验。</span>
          <button type="button" class="btn primary" id="empty-add-btn">添加邮箱账户</button>
          <button type="button" class="btn secondary" id="empty-demo-btn">加载演示邮件</button>
        `;
        $('empty-add-btn').addEventListener('click', () => {
          openSettings('accounts');
          startNewAccountForm();
        });
        $('empty-demo-btn').addEventListener('click', seedDemo);
      } else {
        showWelcome(false);
        showPlaceholder('从中间列表选择一封邮件开始阅读。');
        await loadMessages();
      }
    } catch (err) {
      showWelcome(true);
      showToast(`初始化失败：${err.message || err}`, 'error', 5200);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
