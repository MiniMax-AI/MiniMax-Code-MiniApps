// Client：所有业务请求走 Node 的 REST，状态经 SSE 推送；不在页面持有任何凭据
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  // 账号标识分成两个：服务端确认的「当前活动账号」（只读展示）与「授权/切换目标」（用户可填）。
  // 业务请求一律用活动账号，绝不回退成输入框里的默认值——
  // 否则页面重开后一次「清除登录数据 / 停止任务」就会打到 default，而真正在跑的账号安然无恙。
  let activeAccountId = null;
  let lastConfigKey = null; // 当前配置作用域（身份::账号），变化时重置表单 dirty
  let lastSeenError = '';        // 已记入日志的当前错误指纹
  let lastSeenErrorHistory = ''; // 已记入日志的历史错误指纹
  let lastSnap = null;           // 最近一次服务端快照（忙碌态结束后据此重算按钮可用性）
  const targetAccountId = () => (($('auth-account-input') && $('auth-account-input').value) || '').trim() || 'default';
  const accountId = () => activeAccountId || targetAccountId();

  // ---- 配置表单的 dirty 状态与回填 ----
  // 用户正在编辑的表单绝不被 SSE 回填覆盖（否则刚勾的选项会被服务端旧配置顶掉）；
  // 只有「没改过」的表单才跟随服务端快照回填。
  const FORM_DIRTY = { popup: false, comment: false, ai: false, live: false };
  const markDirty = (form) => { FORM_DIRTY[form] = true; };
  const clearDirty = (form) => { FORM_DIRTY[form] = false; };
  const clearAllDirty = () => { for (const k of Object.keys(FORM_DIRTY)) FORM_DIRTY[k] = false; };
  const FORM_FIELDS = {
    popup: ['popup-mode', 'popup-display', 'popup-gap'],
    comment: ['comment-messages', 'comment-random', 'comment-spaces', 'comment-interval'],
    ai: ['ai-auto', 'ai-rate', 'ai-prompt', 'ai-trigger', 'ai-exclude', 'ai-model'],
    live: ['live-enabled', 'live-automessage', 'live-autopopup', 'live-autoreply', 'live-reply-source'],
  };
  function wireDirtyTracking() {
    for (const [form, ids] of Object.entries(FORM_FIELDS)) {
      for (const id of ids) {
        const el = $(id);
        if (!el) continue;
        el.addEventListener('input', () => markDirty(form));
        el.addEventListener('change', () => markDirty(form));
      }
    }
  }
  // 统一回填入口：applyState 每次都会调；各 render 自己判断 dirty。
  // 暴露到 window 是为了让回归能直接驱动「服务端快照 → 表单」这条真实路径。
  function fillFormsFromState(snap) {
    if (!snap) return;
    const saved = savedConfigOf(snap);
    renderPopupConfig(saved.popup);
    renderCommentConfig(saved.comment);
    if (snap.ai) renderAI(snap.ai);
  }
  window.fillFormsFromState = fillFormsFromState;
  window.markFormDirty = markDirty;
  function currentConfigKey(snap) {
    const act = (snap && snap.active) || {};
    const identity = act.identity || activeIdentity;
    const acc = act.accountId || activeAccountId;
    if (!identity || !acc) return null;
    return identity + '::' + acc;
  }
  function savedConfigOf(snap) {
    const key = currentConfigKey(snap);
    if (!key) return {};
    return ((snap && snap.configs) || {})[key] || {};
  }
  // 商品讲解表单回填（未编辑时）
  function renderPopupConfig(cfg) {
    if (!cfg || FORM_DIRTY.popup) return;
    if (typeof cfg.loopMode === 'string' && ['sequential', 'single', 'random'].includes(cfg.loopMode)) $('popup-mode').value = cfg.loopMode;
    if (Number.isFinite(cfg.displayMs)) $('popup-display').value = cfg.displayMs;
    if (Number.isFinite(cfg.gapMs)) $('popup-gap').value = cfg.gapMs;
    // 已保存的商品队列一并恢复：重开页面后不必重新读取列表也能直接开始（序号只对同一场直播有效）
    if (Array.isArray(cfg.goodsItems) && cfg.goodsItems.length && goodsItems.length === 0) {
      const restored = cfg.goodsItems.filter((it) => it && Number.isInteger(it.id) && it.id > 0)
        .map((it) => (it.name ? { id: it.id, name: it.name } : { id: it.id }));
      if (restored.length) {
        goodsItems = restored;
        renderList('goods-list', goodsItems, (it) => `#${it.id} ${it.name || ''}`);
        const st = $('popup-status');
        if (st && !st.textContent) st.textContent = `已恢复上次保存的 ${restored.length} 个商品（序号仅对同一场直播有效，可重新读取列表核对）`;
      }
    }
  }
  // 自动发言表单回填：话术按「置顶 前缀」还原，避免保存一次就丢掉置顶标记
  function renderCommentConfig(cfg) {
    if (!cfg || FORM_DIRTY.comment) return;
    if (Array.isArray(cfg.messages)) {
      $('comment-messages').value = cfg.messages
        .filter((m) => m && typeof m.content === 'string')
        .map((m) => (m.pinTop ? '置顶 ' : '') + m.content)
        .join('\n');
    }
    if (typeof cfg.random === 'boolean') $('comment-random').checked = cfg.random;
    if (typeof cfg.extraSpaces === 'boolean') $('comment-spaces').checked = cfg.extraSpaces;
    const interval = cfg.scheduler && Number(cfg.scheduler.interval);
    if (Number.isFinite(interval) && interval > 0) $('comment-interval').value = interval;
  }
  // 活动账号回填规则（纯函数，同时暴露给回归直接核对，沿用 shelfEventText 的先例）：
  //   1) 服务端确认了账号 → 就是它；
  //   2) 只确认了身份、还没连接 → 保留用户填的目标（不清空，否则刚填的标识会被抹掉）；
  //   3) 什么都没有 → 清空（不能继续显示上一次的账号，那会让清除/停止打错对象）。
  function resolveActiveAccount(snap, current) {
    const act = (snap && snap.active) || null;
    if (act && act.accountId) return String(act.accountId);
    if (act && act.identity) return current || null;
    return null;
  }
  window.resolveActiveAccount = resolveActiveAccount;
  // 活动账号回填：只读展示 + 给用户一句“业务只作用于它”的明确说明
  function renderAccountDisplay() {
    const el = $('auth-account');
    if (el) el.value = activeAccountId || '—';
    const hint = $('auth-account-hint');
    if (hint) {
      hint.textContent = activeAccountId
        ? '当前活动账号：' + activeAccountId + '（清除/停止/任务只作用于它）'
        : '尚无活动账号：先填「授权/切换目标账号」再授权';
    }
  }
  const tabButtons = [...document.querySelectorAll('[data-tab]')];
  const panels = [...document.querySelectorAll('[data-panel]')];
  const navEl = document.querySelector('.side-nav');
  // 列表 → 筛选框 / 计数 / 独立空态：只在客户端过滤，不改业务数据，
  // 也不往列表里塞占位行（占位行会被当成一条真实记录，AI 作废计数会报假消息）
  const LIST_FILTERS = {
    'goods-list': { filter: 'goods-filter', count: 'goods-count', empty: 'goods-empty' },
    'shelf-list': { filter: 'shelf-filter', count: 'shelf-count', empty: 'shelf-empty' },
    'comment-stream': { filter: 'stream-filter', count: 'stream-count', empty: 'stream-empty' },
    'ai-pending': { filter: 'pending-filter', count: 'pending-count', empty: 'pending-empty' },
  };

  // ---- 页签切换（记忆到 localStorage，仅视图偏好，不含业务数据） ----
  let savedTab = 'auth';
  try { savedTab = localStorage.getItem('dylt.tab') || 'auth'; } catch {}
  function showTab(name) {
    tabButtons.forEach(b => {
      const on = b.dataset.tab === name;
      b.setAttribute('aria-selected', String(on));
      // 漫游 tabindex：Tab 键只停在当前入口，其余入口用方向键走
      b.setAttribute('tabindex', on ? '0' : '-1');
    });
    panels.forEach(p => { p.hidden = p.dataset.panel !== name; });
    // 面包屑跟着走，标题区不再依赖吸顶区
    const crumbEl = $('crumb');
    if (crumbEl) {
      const cur = tabButtons.find(b => b.dataset.tab === name);
      const label = cur && cur.querySelector('.side-item-name');
      crumbEl.textContent = '工作台 / ' + (label ? label.textContent : name);
    }
    resetMainScroll();
    try { localStorage.setItem('dylt.tab', name); } catch {}
  }
  // 切页必须回到顶部：否则上一页的滚动位置会留在新页面，标题被推到视口外
  function resetMainScroll() {
    const main = $('app');
    if (main) main.scrollTop = 0;
    try { window.scrollTo({ top: 0, left: 0 }); } catch { window.scrollTo(0, 0); }
  }
  tabButtons.forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));
  // 键盘导航：方向键在页签间移动并立即切换，Home/End 到首尾
  if (navEl) {
    navEl.addEventListener('keydown', (ev) => {
      const idx = tabButtons.indexOf(document.activeElement);
      if (idx < 0) return;
      let next = -1;
      if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') next = (idx + 1) % tabButtons.length;
      else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') next = (idx - 1 + tabButtons.length) % tabButtons.length;
      else if (ev.key === 'Home') next = 0;
      else if (ev.key === 'End') next = tabButtons.length - 1;
      if (next < 0) return;
      ev.preventDefault();
      tabButtons[next].focus();
      showTab(tabButtons[next].dataset.tab);
    });
  }
  showTab(tabButtons.some(b => b.dataset.tab === savedTab) ? savedTab : 'auth');

  // ---- 通用请求 ----
  async function api(path, body) {
    let resp;
    try {
      resp = await fetch(path, {
        method: body === undefined ? 'GET' : 'POST',
        // 固定自定义头：跨站简单请求无法携带它（服务端据此拒绝），同时触发浏览器预检
        headers: body === undefined ? undefined : { 'content-type': 'application/json', 'x-miniapp-request': '1' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (e) {
      // 运行时已停止/端口变化时 fetch 直接 reject：必须给出明确提示，
      // 否则事件处理器会永远停在「启动中…」。
      return { ok: false, status: 0, error: '请求未到达运行时（可能已停止或端口已变），请重新打开 Mini App：' + (e?.message || String(e)) };
    }
    let data = null;
    const text = await resp.text().catch(() => '');
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!data) {
      // 不吞真实原因：带上状态码，避免「响应解析失败」这种无信息量提示
      const hint = resp.status === 401 || resp.status === 403
        ? '页面与运行时的授权会话已失效，请重新打开 Mini App'
        : resp.status === 0 || !resp.status
          ? '请求未到达运行时（可能已停止或端口已变），请重新打开 Mini App'
          : '运行时返回了非 JSON 响应';
      return { ok: false, error: `HTTP ${resp.status || '—'}：${hint}`, status: resp.status };
    }
    if (!resp.ok && data.ok !== false) data.ok = false;
    if (!resp.ok && !data.error) data.error = `HTTP ${resp.status}`;
    return data;
  }
  function setStatus(id, text, tone) {
    const el = $(id); if (!el) return;
    const t = text || '';
    el.textContent = t;
    // tone 只影响配色，不改变文案：成功/待人工核查/技术错误必须在文字上也分得开
    if (tone) el.dataset.tone = tone; else delete el.dataset.tone;
    logLine(t, tone || 'info');
  }
  function setError(id, text) {
    const el = $(id); if (!el) return;
    if (!text) { el.hidden = true; el.textContent = ''; return; }
    el.hidden = false; el.textContent = text;
    logLine(text, 'err');
  }
  // ---- 底部运行日志：只把真实经过 setStatus/setError 的状态与错误写进去 ----
  // 不编造事件：没有发生的事不会出现在这里；连续重复的同一条只记一次，避免刷屏
  const LOG_MAX = 200;
  let logLast = '';
  function logLine(text, tone) {
    const list = $('runlog-list'); if (!list) return;
    const t = String(text || '').trim(); if (!t || t === logLast) return;
    logLast = t;
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const li = document.createElement('li');
    if (tone && tone !== 'info') li.dataset.tone = tone;
    const time = document.createElement('span');
    time.className = 't';
    time.textContent = pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
    const msg = document.createElement('span');
    msg.className = 'm';
    msg.textContent = t;
    li.appendChild(time); li.appendChild(msg);
    list.appendChild(li);
    while (list.children.length > LOG_MAX) list.removeChild(list.firstChild);
    const c = $('runlog-count');
    if (c) c.textContent = list.children.length + ' 条记录';
    const e = $('runlog-empty'); if (e) e.hidden = true;
    list.scrollTop = list.scrollHeight;
  }
  const runlogBtn = $('btn-runlog');
  if (runlogBtn) {
    runlogBtn.onclick = () => {
      const body = $('runlog-body');
      if (!body) return;
      const open = body.hidden;
      body.hidden = !open;
      runlogBtn.setAttribute('aria-expanded', String(open));
      const caret = runlogBtn.querySelector('.runlog-caret');
      if (caret) caret.textContent = open ? '收起' : '展开';
    };
  }
  const runlogClear = $('btn-runlog-clear');
  if (runlogClear) {
    runlogClear.onclick = () => {
      const list = $('runlog-list');
      if (list) list.innerHTML = '';
      logLast = '';
      const c = $('runlog-count'); if (c) c.textContent = '暂无记录';
      const e = $('runlog-empty'); if (e) e.hidden = false;
    };
  }
  function renderList(id, items, fmt) {
    const el = $(id); if (!el) return;
    el.innerHTML = '';
    for (const it of (items || [])) { const li = document.createElement('li'); li.textContent = fmt(it); el.appendChild(li); }
    refreshCount(id);
  }
  // 列表计数与筛选：只做隐藏与计数，绝不改动已渲染的文本（回执原文一字不改）
  function refreshCount(listId) {
    const map = LIST_FILTERS[listId]; if (!map) return;
    const ul = $(listId), input = $(map.filter), out = $(map.count), empty = $(map.empty);
    if (!ul) return;
    const q = String((input && input.value) || '').trim().toLowerCase();
    let total = 0, shown = 0;
    for (const li of ul.children) {
      total++;
      const hit = !q || (li.textContent || '').toLowerCase().includes(q);
      li.hidden = !hit;
      if (hit) shown++;
    }
    // 空态是列表之外的独立节点：不进列表，就不会被当成一条数据，也不会进 AI 作废计数
    if (empty) empty.hidden = total > 0;
    if (out) out.textContent = total ? (q ? '筛选 ' + shown + ' / ' + total : '共 ' + total + ' 条') : '无内容';
  }
  function wireFilters() {
    for (const [listId, map] of Object.entries(LIST_FILTERS)) {
      const input = $(map.filter);
      if (input) input.addEventListener('input', () => refreshCount(listId));
      refreshCount(listId);
    }
  }

  // ---- ① 授权登录（达人与抖店商家两个独立入口）----
  // 身份只由用户点哪个按钮决定；普通用户不需要填任何 URL 或技术 ID
  const IDENTITY_META = {
    talent: { label: '达人', fullLabel: '达人（巨量百应）' },
    merchant: { label: '抖店商家', fullLabel: '抖店商家' },
  };
  let activeIdentity = null;     // 服务端确认的身份：所有业务请求只用它
  let pendingIdentity = null;    // 正在扫码授权的身份：只用于「取消授权」
  let pendingAccountId = null;   // 正在扫码授权的账号：取消授权必须打这一条，而非当前活动账号
  let currentAuthorizeUrl = null;

  // 业务请求一律带「已确认」的身份，绝不回退到刚点的按钮：
  // 用户点了另一身份但没完成授权时，回退会把业务打到错误的中控台。
  function ident() { return activeIdentity || undefined; }
  // 业务动作必须先有「服务端确认的活动身份」。没有就当场提示，
  // 不要发一个注定被拒的请求——那样用户只会看到「未知身份：undefined」这种技术错误，
  // 既不知道原因也不知道下一步该做什么。
  function requireActiveIdentity(errorId, statusId) {
    if (ident()) return true;
    setError(errorId, '请先在「① 授权登录」完成达人（巨量百应）或抖店商家的授权，并连接中控台');
    if (statusId) setStatus(statusId, '');
    return false;
  }
  function requireIdentity() {
    if (activeIdentity) return activeIdentity;
    setError('auth-error', '请先完成授权并连接中控台：达人（巨量百应）或抖店商家');
    return null;
  }
  function identityLabel(k) {
    return (IDENTITY_META[k] && IDENTITY_META[k].fullLabel) || '未选择身份';
  }
  function renderIdentityState() {
    const el = $('auth-identity-state');
    if (!el) return;
    const parts = [];
    parts.push('当前活动身份：' + identityLabel(activeIdentity) + '（同一时间只运行一个身份）');
    if (pendingIdentity && pendingIdentity !== activeIdentity) parts.push('（正在授权：' + identityLabel(pendingIdentity) + '）');
    if (currentAuthorizeUrl) parts.push('授权地址：' + currentAuthorizeUrl);
    el.textContent = parts.join(' ');
  }
  // 两条账号记录必须同时可见：同一 accountId 在达人/商家下是两条独立记录。
  // P0-13：渲染为可点击项——「全部断开」后 activeIdentity 为空，用户点已授权账号
  // 即可恢复活动身份/账号（复用本地登录态），再点「连接中控台」，无需重新扫码。
  function renderAccounts(snap) {
    const el = $('auth-accounts');
    if (!el) return;
    const list = (snap && snap.accounts) || [];
    if (!list.length) { el.textContent = '本机尚无已授权账号记录'; return; }
    el.textContent = '';
    const label = document.createElement('span');
    label.textContent = '本机账号记录（点击选中为活动账号，再点「连接中控台」复用本地登录态）：';
    el.appendChild(label);
    for (const a of list) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn-ghost';
      btn.textContent = identityLabel(a.identity) + '/' + a.id + (a.name ? '（' + a.name + '）' : '') + (a.active ? '【当前活动】' : '');
      btn.onclick = async () => {
        const d = await api('/api/identity/switch', { identity: a.identity, accountId: a.id });
        if (!d.ok) { setError('auth-error', d.error); return; }
        activeIdentity = a.identity;
        activeAccountId = d.data?.accountId || a.id;
        renderAccountDisplay(); renderIdentityState();
        setStatus('auth-status', '已选中 ' + identityLabel(a.identity) + '/' + activeAccountId + '，请点「连接中控台」', 'ok');
        const s = await api('/api/state'); if (s.ok) applyState(s.data);
      };
      el.appendChild(btn);
    }
  }
  // ---- 常驻状态条：身份 / 连接 / 运行中任务 / 不可逆标记，任何页签都看得见 ----
  // 只读展示，不参与业务判断；数据全部来自服务端快照，不做本地推测
  function runningTaskCount(runtime) {
    const tasks = (runtime && runtime.tasks) || {};
    return Object.values(tasks).filter(v => v === 'running').length;
  }
  function renderIrrevChip(flag) {
    const btn = $('sb-irrev');
    const rpItem = tabButtons.find(b => b.dataset.tab === 'redpacket');
    if (rpItem) rpItem.dataset.running = flag ? '1' : '';
    if (!btn) return;
    if (!flag) { btn.hidden = true; btn.textContent = ''; return; }
    btn.hidden = false;
    btn.textContent = '不可逆操作待人工核查' + (flag.identity ? '（' + identityLabel(flag.identity) + '）' : '') + ' · 去核查';
  }

  // ---- 主任务按钮：开始/停止同一位置随状态切换；前置条件不满足时禁用并说明原因 ----
  // 禁用只是界面层的提示，真正的拦截仍在各处理器的 requireActiveIdentity 与 domain.assertActive
  const TASK_TOGGLES = [
    { type: 'popup', start: 'btn-popup-start', stop: 'btn-popup-stop', reason: 'popup-reason' },
    { type: 'comment', start: 'btn-comment-start', stop: 'btn-comment-stop', reason: 'comment-reason' },
    { type: 'ai', start: 'btn-ai-start', stop: 'btn-ai-stop', reason: 'ai-reason' },
    { type: 'live', start: 'btn-live-start', stop: 'btn-live-stop', reason: 'live-reason' },
  ];
  function taskRunning(snap, type) {
    const r = (snap && snap.runtime) || {};
    if (type === 'ai') return Boolean(snap && snap.ai && snap.ai.enabled);
    if (type === 'live') return Boolean(snap && snap.live && snap.live.watching);
    const tasks = r.tasks || {};
    return Object.keys(tasks).some(k => k.endsWith(':' + type) && tasks[k] === 'running');
  }
  function listenerRunning(snap) {
    const tasks = ((snap && snap.runtime) || {}).tasks || {};
    return Object.keys(tasks).some(k => k.endsWith(':listener') && tasks[k] === 'running');
  }
  function blockedReason(snap) {
    const r = (snap && snap.runtime) || {};
    const act = (snap && snap.active) || {};
    if (!(act.identity || r.identity)) return '请先在「打开中控台」完成达人（巨量百应）或抖店商家的授权';
    if (!r.connected) return '中控台尚未连接：先到「打开中控台」点「连接中控台」';
    return '';
  }
  function syncTaskUi(snap) {
    for (const t of TASK_TOGGLES) {
      const on = taskRunning(snap, t.type);
      const start = $(t.start), stop = $(t.stop), reason = $(t.reason);
      const why = on ? '' : blockedReason(snap);
      if (start) {
        start.hidden = on;
        // 忙碌态（点击请求期间）优先于 blockedReason：绝不能被 syncTaskUi 覆写回可点。
        start.disabled = Boolean(why) || start.dataset.busy === '1';
        if (why) start.setAttribute('aria-describedby', t.reason);
        else start.removeAttribute('aria-describedby');
      }
      if (stop) stop.hidden = !on;
      if (reason) { reason.hidden = !why; reason.textContent = why; }
    }
    for (const tab of ['popup', 'comment', 'ai', 'live']) {
      const item = tabButtons.find(b => b.dataset.tab === tab);
      if (!item) continue;
      const on = tab === 'ai' ? (taskRunning(snap, 'ai') || listenerRunning(snap)) : taskRunning(snap, tab);
      item.dataset.running = on ? '1' : '';
    }
  }
  function renderStatusBar(snap) {
    const r = (snap && snap.runtime) || {};
    const act = (snap && snap.active) || {};
    const idn = act.identity || ((r.connected || r.authorized) ? r.identity : null);
    const idEl = $('sb-identity');
    if (idEl) {
      const acc = act.accountId || r.accountId || '';
      idEl.textContent = idn ? identityLabel(idn) + (acc ? ' · ' + acc : '') : '未选择身份';
      idEl.dataset.tone = idn ? 'ok' : 'warn';
    }
    const connEl = $('sb-conn');
    if (connEl) {
      connEl.textContent = r.connected ? '已连接中控台' : r.authorized ? '已授权未连接' : '未授权';
      connEl.dataset.tone = r.connected ? 'ok' : r.authorized ? 'warn' : 'muted';
    }
    const taskEl = $('sb-tasks');
    if (taskEl) {
      const bits = [];
      const n = runningTaskCount(r);
      if (n) bits.push('任务 ' + n);
      if (snap && snap.ai && snap.ai.enabled) bits.push('AI 回复');
      if (snap && snap.live && snap.live.watching) bits.push('开播探测');
      taskEl.textContent = bits.length ? '运行中：' + bits.join(' / ') : '无运行任务';
      taskEl.dataset.tone = bits.length ? 'ok' : 'muted';
    }
    // 平台不支持时首屏就说清楚：不要等用户点了授权才抛「未找到浏览器」
    const pb = $('platform-banner');
    if (pb) {
      if (r.platformBlocked) { pb.hidden = false; pb.textContent = r.platformBlocked; }
      else { pb.hidden = true; pb.textContent = ''; }
    }
    renderIrrevChip(snap && snap.redPacket && snap.redPacket.irreversible);
    syncTaskUi(snap);
  }
  $('sb-irrev').onclick = () => showTab('redpacket');

  // 切换活动身份：有任务/授权时先提示，用户确认后才停旧身份再切
  async function switchTo(identity) {
    const cur = activeIdentity;
    const target = targetAccountId();
    if (!cur || cur === identity) return true;
    const d = await api('/api/identity/switch', { identity, accountId: target });
    if (d.ok) {
      activeAccountId = d.data?.accountId || target;
      renderAccountDisplay();
      const n = d.data?.discardedPending || 0;
      if (n) setStatus('auth-status', `已切换并作废 ${n} 条待确认 AI 回复`);
      return true;
    }
    if (d.status === 409 || d.code === 'NEED_STOP') {
      const stopped = (d.blockers || []).map(b => b.kind === 'task'
        ? ({ popup: '商品讲解', comment: '自动发言', listener: '评论监听' }[b.type] || b.type)
        : '扫码授权').join('、');
      const ok2 = confirm(`当前活动身份是${identityLabel(cur)}，还有未结束的操作：${stopped || '（见提示）'}。\n是否停止它们并切换到${identityLabel(identity)}？`);
      if (!ok2) return false;
      const forced = await api('/api/identity/switch', { identity, accountId: target, force: true });
      if (!forced.ok) { setError('auth-error', forced.error); return false; }
      activeAccountId = forced.data?.accountId || target;
      renderAccountDisplay();
      const dp = forced.data?.discardedPending || 0;
      setStatus('auth-status', `已停止${identityLabel(cur)}的未结束操作并切换到${identityLabel(identity)}` + (dp ? `，作废 ${dp} 条待确认 AI 回复` : ''));
      return true;
    }
    setError('auth-error', d.error);
    return false;
  }
  async function startAuthorize(identity) {
    setError('auth-error', '');
    if (!await switchTo(identity)) return;
    const target = targetAccountId();
    pendingIdentity = identity;
    pendingAccountId = target;
    renderIdentityState();
    setError('auth-error', '');
    setStatus('auth-status', `正在启动${identityLabel(identity)}授权窗口（账号 ${target}），请在窗口内扫码…`);
    // 失败/超时/异常都必须清掉 pendingIdentity，否则界面一直显示「正在授权」，
    // 而服务端其实早就没有在途授权了（再点「取消授权」只会得到「没有进行中的授权」）。
    try {
      let d = await api('/api/authorize', { identity, accountId: target });
      // 重新授权会关闭当前中控台页面：有任务在跑时服务端拒绝，用户确认后才以 force 重试
      if (!d.ok && d.code === 'NEED_STOP') {
        if (!confirm(d.error + '\n\n是否停止这些任务并继续授权？')) {
          setStatus('auth-status', '已取消授权：任务继续运行');
          return;
        }
        setStatus('auth-status', '正在停止任务并重新打开授权窗口…');
        d = await api('/api/authorize', { identity, accountId: target, force: true });
      }
      if (!d.ok) {
        setError('auth-error', d.error);
        setStatus('auth-status', `${identityLabel(identity)}授权未完成`);
        return;
      }
      activeIdentity = d.data?.identity || identity;
      activeAccountId = d.data?.accountId || target;
      currentAuthorizeUrl = d.data?.authorizeUrl || null;
      setStatus('auth-status', `${identityLabel(activeIdentity)}授权成功：${d.data?.name || '抖音账号'}（账号 ${activeAccountId}）。请点「连接中控台」`);
    } finally {
      pendingIdentity = null;
      pendingAccountId = null;
      renderAccountDisplay();
      renderIdentityState();
    }
  }
  // 显式切换账号：同身份下只允许一个活动账号，切换后旧账号的任务/候选必须已经收干净
  $('btn-account-switch').onclick = async () => {
    const identity = requireIdentity();
    if (!identity) return;
    const next = targetAccountId();
    setError('auth-error', '');
    if (activeAccountId === next) { setStatus('auth-status', `当前已是账号 ${next}`); return; }
    const d = await api('/api/identity/switch', { identity, accountId: next });
    if (!d.ok) {
      setError('auth-error', d.error);
      if (d.status === 409 || d.code === 'NEED_STOP') setStatus('auth-status', '还有未结束的操作，请先停止后再切换账号');
      return;
    }
    activeAccountId = d.data?.accountId || next;
    renderAccountDisplay();
    const n = d.data?.discardedPending || 0;
    setStatus('auth-status', `已切换到账号 ${activeAccountId}` + (n ? `，作废 ${n} 条待确认 AI 回复` : '') + '（需要重新点「连接中控台」）');
  };
  $('btn-authorize-talent').onclick = () => startAuthorize('talent');
  $('btn-authorize-merchant').onclick = () => startAuthorize('merchant');
  $('btn-authorize-cancel').onclick = async () => {
    setError('auth-error', '');
    const target = pendingIdentity || activeIdentity;
    // 打「正在授权的那条账号」：同身份为另一账号授权时，活动账号还是旧的，
    // 用 accountId() 会取消失败（服务端按 身份::账号 定位在途授权）。
    const d = await api('/api/authorize/cancel', { identity: target || undefined, accountId: pendingAccountId || accountId() });
    setStatus('auth-status', d.ok ? `已取消${identityLabel(target)}授权` : '');
    if (!d.ok) setError('auth-error', d.error);
  };
  // 连接：目标账号有在跑的任务时，服务端返回 409 NEED_STOP（不悄悄刷新页面打断任务）。
  // 用户确认后才以 force 重试——「停止任务并连接」是一个显式的二次决定。
  async function requestConnect(identity, target, force) {
    return api('/api/connect', { identity, accountId: target, headless: $('auth-headless').checked, force: force === true });
  }
  $('btn-connect').onclick = async () => {
    const identity = requireIdentity();
    if (!identity) return;
    if (!await switchTo(identity)) return;
    const target = targetAccountId();
    setError('auth-error', ''); setStatus('auth-status', `正在连接${identityLabel(identity)}中控台（账号 ${target}）…`);
    let d = await requestConnect(identity, target, false);
    if (!d.ok && d.code === 'NEED_STOP') {
      if (!confirm(d.error + '\n\n是否停止这些任务并继续连接？')) {
        setStatus('auth-status', '已取消连接：任务继续运行');
        return;
      }
      setStatus('auth-status', '正在停止任务并重新连接…');
      d = await requestConnect(identity, target, true);
    }
    if (!d.ok) {
      // 连接失败要用服务端真实状态刷新界面：绝不能继续显示「已连接」
      activeAccountId = null;
      renderAccountDisplay();
      setError('auth-error', d.error);
      setStatus('auth-status', `${identityLabel(identity)}连接失败`);
      const fresh = await api('/api/state');
      if (fresh.ok) applyState(fresh.data);
      return;
    }
    activeIdentity = d.data?.identity || identity;
    activeAccountId = d.data?.accountId || target;
    renderAccountDisplay();
    renderIdentityState();
    setStatus('auth-status', (d.data?.already ? '已连接（无需重复连接）' : '已连接') +
      `${identityLabel(activeIdentity)}：${d.data?.name || '抖音账号'}（账号 ${activeAccountId}）`, 'ok');
  };
  $('btn-disconnect').onclick = async () => {
    setError('auth-error', '');
    if (!confirm('「全部断开」会停止两个身份的所有任务并关闭浏览器窗口，不删除登录数据。确定继续？')) return;
    const d = await api('/api/disconnect', {});
    if (d.ok) { activeIdentity = null; pendingIdentity = null; currentAuthorizeUrl = null; activeAccountId = null; renderAccountDisplay(); }
    setStatus('auth-status', d.ok ? '已全部断开' : ''); if (!d.ok) setError('auth-error', d.error);
    renderIdentityState();
  };
  // 清除本身份：只影响当前身份这一条账号记录，另一身份完全不动
  $('btn-purge').onclick = async () => {
    const identity = requireIdentity();
    if (!identity) return;
    if (!confirm(`将只清除 ${identityLabel(identity)}/${accountId()} 在本机的登录数据（cookie/登录态），清除后必须重新扫码授权，不可恢复；另一身份不受影响。确定继续？`)) return;
    setError('auth-error', '');
    const d = await api('/api/purge', { identity, accountId: accountId() });
    if (d.ok) {
      if (activeIdentity === identity) { activeIdentity = null; currentAuthorizeUrl = null; }
      activeAccountId = null;
      renderAccountDisplay();
    }
    setStatus('auth-status', d.ok ? `已清除${identityLabel(identity)}本机登录数据` : ''); if (!d.ok) setError('auth-error', d.error);
    renderIdentityState();
  };
  // 清除全部：必须显式点这个按钮才会连另一个身份一起清
  $('btn-purge-all').onclick = async () => {
    if (!confirm('将清除达人（巨量百应）与抖店商家两个身份在本机的全部登录数据，并停止所有任务。清除后两个身份都必须重新扫码授权，不可恢复。确定继续？')) return;
    setError('auth-error', '');
    const d = await api('/api/purge', { scope: 'all' });
    if (d.ok) { activeIdentity = null; pendingIdentity = null; currentAuthorizeUrl = null; activeAccountId = null; renderAccountDisplay(); }
    setStatus('auth-status', d.ok ? '已清除全部身份的本机登录数据' : ''); if (!d.ok) setError('auth-error', d.error);
    renderIdentityState();
  };

  // ---- ② 商品讲解弹窗 ----
  let goodsItems = [];
  $('btn-goods').onclick = async () => {
    if (!requireActiveIdentity('popup-error', 'popup-status')) return;
    setError('popup-error', ''); setStatus('popup-status', '正在读取商品列表…');
    const d = await api('/api/goods', { identity: ident(), accountId: accountId() });
    if (!d.ok) { setError('popup-error', d.error); setStatus('popup-status', ''); return; }
    goodsItems = d.data.items || [];
    renderList('goods-list', goodsItems, it => `#${it.id} ${it.name || ''}`);
    setStatus('popup-status', `已读取 ${goodsItems.length} 个商品` + (d.data.skipped ? `（${d.data.skipped} 个未识别已跳过）` : ''));
  };
  $('btn-popup-start').onclick = async () => {
    if (!requireActiveIdentity('popup-error', 'popup-status')) return;
    setError('popup-error', ''); setStatus('popup-status', '启动中…');
    const d = await api('/api/popup/start', {
      identity: ident(), accountId: accountId(),
      config: {
        loopMode: $('popup-mode').value,
        displayMs: Number($('popup-display').value) || 3000,
        gapMs: (() => { const raw = $('popup-gap').value; const n = Number(raw); return raw !== '' && Number.isFinite(n) && n >= 0 ? n : 500; })(),
        goodsItems: goodsItems.map(it => ({ id: it.id, name: it.name })),
        goodsSequences: goodsItems.map(it => it.id),
      },
    });
    if (!d.ok) {
      // 运行中改配置会被拒绝（409 TASK_RUNNING）：文案要说明「本次未保存」，不能只说失败
      setError('popup-error', d.error); setStatus('popup-status', ''); return;
    }
    clearDirty('popup');
    setStatus('popup-status', `已开始讲解（共 ${d.data?.total ?? goodsItems.length} 个商品）`);
  };
  $('btn-popup-stop').onclick = async () => {
    if (!requireActiveIdentity('popup-error', 'popup-status')) return;
    const d = await api('/api/task/stop', { identity: ident(), accountId: accountId(), type: 'popup' });
    setStatus('popup-status', d.ok ? '已停止讲解' : ''); if (!d.ok) setError('popup-error', d.error);
  };
  $('btn-popup-jump').onclick = async () => {
    if (!requireActiveIdentity('popup-error', 'popup-status')) return;
    setError('popup-error', ''); setStatus('popup-status', '正在点名…');
    const d = await api('/api/popup/jump', { identity: ident(), accountId: accountId(), position: Number($('popup-jump').value) });
    if (!d.ok) { setError('popup-error', d.error); setStatus('popup-status', '点名未执行'); return; }
    const v = d.data || {};
    setStatus('popup-status', `已点名第 ${v.position}/${v.total} 个：${v.name || v.goodsId}`);
  };

  // ---- ③ 自动发言 ----
  const lines = (v) => v.split('\n').map(s => s.trim()).filter(Boolean);
  $('btn-comment-start').onclick = async () => {
    if (!requireActiveIdentity('comment-error', 'comment-status')) return;
    setError('comment-error', ''); setStatus('comment-status', '启动中…');
    // 只写「置顶」而没有内容的行直接丢弃：绝不把「置顶」两个字当成一条真实发言发出去
    const rawLines = lines($('comment-messages').value).filter(s => !/^置顶[\s\u3000]*$/.test(s));
    if (!rawLines.length) {
      setError('comment-error', '请至少填写一条有内容的话术（只有「置顶」没有内容的行会被丢弃）');
      setStatus('comment-status', '');
      return;
    }
    const d = await api('/api/comment/start', {
      identity: ident(),
      accountId: accountId(),
      config: {
        // 逐条置顶：行首写「置顶 」即该条置顶，前缀在发送前剥掉（只有带前缀的行生效）
        messages: rawLines.map(s => {
          const m = s.match(/^置顶\s+(.*)$/);
          return m && m[1].trim() ? { content: m[1].trim(), pinTop: true } : { content: s };
        }),
        random: $('comment-random').checked,
        extraSpaces: $('comment-spaces').checked,
        scheduler: { interval: Number($('comment-interval').value) || 5000 },
      },
    });
    if (!d.ok) { setError('comment-error', d.error); setStatus('comment-status', ''); return; }
    clearDirty('comment');
    setStatus('comment-status', '自动发言已启动', 'ok');
  };
  $('btn-comment-stop').onclick = async () => {
    if (!requireActiveIdentity('comment-error', 'comment-status')) return;
    const d = await api('/api/task/stop', { identity: ident(), accountId: accountId(), type: 'comment' });
    setStatus('comment-status', d.ok ? '已停止自动发言' : ''); if (!d.ok) setError('comment-error', d.error);
  };
  $('btn-batch-send').onclick = async () => {
    if (!requireActiveIdentity('comment-error', 'comment-status')) return;
    const batchLines = lines($('batch-messages').value);
    if (!batchLines.length) { setError('comment-error', '请先填写要发送的内容（每行一条）'); return; }
    setError('comment-error', ''); setStatus('comment-status', '批量发送中…');
    const d = await api('/api/comment/send', { identity: ident(), accountId: accountId(), messages: batchLines, count: Number($('batch-count').value) || 1 });
    if (!d.ok) {
      // 未确认 ≠ 失败也 ≠ 已发送：必须显示成待人工核查
      if (d.code === 'SEND_UNCONFIRMED' || /未确认/.test(d.error || '')) {
        setError('comment-error', '待人工核查：' + d.error);
        setStatus('comment-status', '发送结果未确认，请到中控台核对', 'warn');
        return;
      }
      setError('comment-error', d.error); setStatus('comment-status', ''); return;
    }
    setStatus('comment-status', `已发送 ${d.data?.sent ?? 0} 条`, 'ok');
  };

  // ---- ④ 评论监听 ----
  $('btn-listener-start').onclick = async () => {
    if (!requireActiveIdentity('listener-error', 'listener-status')) return;
    setError('listener-error', ''); setStatus('listener-status', '启动中…');
    const d = await api('/api/listener/start', { identity: ident(), accountId: accountId(), config: { source: $('listener-source').value } });
    if (!d.ok) { setError('listener-error', d.error); setStatus('listener-status', ''); return; }
    setStatus('listener-status', `监听已启动（${d.data?.source}）`, 'ok');
  };
  $('btn-listener-stop').onclick = async () => {
    if (!requireActiveIdentity('listener-error', 'listener-status')) return;
    const d = await api('/api/task/stop', { identity: ident(), accountId: accountId(), type: 'listener' });
    setStatus('listener-status', d.ok ? '监听已停止' : ''); if (!d.ok) setError('listener-error', d.error);
  };
  $('btn-listener-reply').onclick = async () => {
    const content = ($('listener-reply').value || '').trim();
    if (!content) return;
    if (!requireActiveIdentity('listener-error', 'listener-status')) return;
    setError('listener-error', '');
    const d = await api('/api/listener/reply', { identity: ident(), accountId: accountId(), content });
    if (!d.ok) {
      if (d.code === 'SEND_UNCONFIRMED' || /未确认/.test(d.error || '')) {
        setError('listener-error', '待人工核查：' + d.error);
        setStatus('listener-status', '回复结果未确认，请到中控台核对', 'warn');
        return;
      }
      setError('listener-error', d.error);
      setStatus('listener-status', '');
      return;
    }
    setStatus('listener-status', '回复已发送', 'ok');
  };

  // ---- ⑤ 商品自动上车 ----
  // 车内商品展示必须同时给出「序号」与「商品 ID」：
  // 序号只用于界面/移出定位，商品 ID 才是回查与核对的身份（两者混用会移错商品）。
  function shelfItemText(it) {
    if (!it) return '';
    const seq = Number.isInteger(it.seq) ? it.seq : null;
    const pid = it.promotionId || it.id;
    return (seq ? '#' + seq + ' ' : '') + String(pid) + (it.name ? ' · ' + it.name : '');
  }
  window.shelfItemText = shelfItemText;
  $('btn-shelf-available').onclick = async () => {
    if (!requireActiveIdentity('shelf-error', 'shelf-status')) return;
    setError('shelf-error', ''); setStatus('shelf-status', '读取可加商品…');
    const d = await api('/api/shelf/available', { identity: ident(), accountId: accountId() });
    if (!d.ok) { setError('shelf-error', d.error); setStatus('shelf-status', ''); return; }
    renderList('shelf-list', d.data.items, shelfItemText);
    setStatus('shelf-status', `可加商品 ${d.data.items.length} 个`);
  };
  $('btn-shelf-live').onclick = async () => {
    if (!requireActiveIdentity('shelf-error', 'shelf-status')) return;
    setError('shelf-error', ''); setStatus('shelf-status', '读取车内商品…');
    const d = await api('/api/shelf/live', { identity: ident(), accountId: accountId() });
    if (!d.ok) { setError('shelf-error', d.error); setStatus('shelf-status', ''); return; }
    renderList('shelf-list', d.data.items, shelfItemText);
    setStatus('shelf-status', `车内商品 ${d.data.items.length} 个（列表同时给出序号与商品 ID）`);
  };
  $('btn-shelf-add').onclick = async () => {
    if (!requireActiveIdentity('shelf-error', 'shelf-status')) return;
    setError('shelf-error', ''); setStatus('shelf-status', '提交加车…');
    const d = await api('/api/shelf/add', { identity: ident(), accountId: accountId(), ids: lines($('shelf-ids').value) });
    if (!d.ok) { setError('shelf-error', d.error); setStatus('shelf-status', ''); return; }
    const rep = d.data;
    const el = $('shelf-report'); el.innerHTML = '';
    for (const it of (rep.items || [])) {
      const span = document.createElement('span');
      span.className = 'tag ' + (it.status === 'added' || it.status === 'already-present' ? 'ok' : it.status === 'failed' ? 'bad' : 'warn');
      span.textContent = `${it.id}:${it.status}${it.message ? '（' + it.message + '）' : ''}`;
      el.appendChild(span); el.appendChild(document.createTextNode(' '));
    }
    setStatus('shelf-status', '加车完成，请核对回执');
  };
  // shelf 事件：added/removed/failed 分别映射；以逐项回执为准，不把成功回执改写成失败
  // 纯映射（无 DOM 依赖）便于回归与页面核对；DOM 渲染由 renderShelfEvent 负责
  function shelfEventText(payload) {
    if (!payload) return '';
    const rep = payload.report || null;
    const items = (rep && rep.items) || [];
    const okCount = items.filter(i => i.status === 'added' || i.status === 'removed' || i.status === 'already-present').length;
    const badCount = items.filter(i => i.status === 'failed').length;
    const unknown = items.filter(i => i.status === 'unknown-needs-check').length;
    const removedCount = items.filter(i => i.status === 'removed').length;
    let text;
    if (payload.phase === 'added') text = `加车完成：成功 ${okCount} / 共 ${items.length}`;
    else if (payload.phase === 'removed') text = `移出完成：已确认移出 ${removedCount} / 共 ${items.length}`;
    else text = `商品操作：${payload.phase || '完成'}`;
    if (badCount) text += `，失败 ${badCount}`;
    if (unknown) text += `，待回查 ${unknown}`;
    return text;
  }
  window.shelfEventText = shelfEventText;
  function renderShelfEvent(payload) {
    if (!payload) return;
    if (payload.report) renderShelfReport(payload.report);
    setStatus('shelf-status', shelfEventText(payload));
  }
  function renderShelfReport(rep) {
    const el = $('shelf-report'); if (!el || !rep) return;
    el.innerHTML = '';
    for (const it of (rep.items || [])) {
      const span = document.createElement('span');
      const okStatus = it.status === 'added' || it.status === 'already-present' || it.status === 'removed';
      span.className = 'tag ' + (okStatus ? 'ok' : it.status === 'failed' ? 'bad' : 'warn');
      span.textContent = `${it.id}:${it.status}${it.message ? '（' + it.message + '）' : ''}`;
      el.appendChild(span); el.appendChild(document.createTextNode(' '));
    }
  }
  $('btn-shelf-remove').onclick = async () => {
    if (!requireActiveIdentity('shelf-error', 'shelf-status')) return;
    const ids = lines($('shelf-remove-ids').value);
    if (!ids.length) { setError('shelf-error', '请填写要移出的车内商品序号或商品 ID（可从「车内商品」列表复制）'); return; }
    const bad = ids.filter(id => !/^[0-9]+$/.test(id));
    if (bad.length) { setError('shelf-error', `移出只接受数字：序号（如 1）或商品 ID（长数字），以下不是数字：${bad.join('、')}`); return; }
    if (!confirm(`将移出 ${ids.length} 个商品（${ids.join('、')}）：短数字按车内序号定位，长数字按商品 ID 定位，都会先核对标题再点击。这会立即改变直播间购物车。确定继续？`)) return;
    setError('shelf-error', ''); setStatus('shelf-status', '提交移出…');
    const d = await api('/api/shelf/remove', { identity: ident(), accountId: accountId(), ids });
    if (!d.ok) { setError('shelf-error', d.error); setStatus('shelf-status', ''); return; }
    renderShelfReport(d.data);
    const removed = (d.data.items || []).filter(i => i.status === 'removed').length;
    setStatus('shelf-status', `移出回执：成功 ${removed} / 共 ${(d.data.items || []).length}，请核对`);
  };

  // ---- ⑥ AI 自动回复 ----
  // Host 契约：model 必须是选择项对象 { providerId, modelId }，不接受字符串
  // （miniapp-creator references/client-api.md：construct { providerId, modelId }）
  let aiModelCatalog = [];
  function modelLabel(sel) {
    if (!sel || !sel.providerId || !sel.modelId) return 'Host 默认';
    const hit = aiModelCatalog.find(m => m.providerId === sel.providerId && m.modelId === sel.modelId);
    return (hit && (hit.displayName || hit.modelId)) || (sel.providerId + '/' + sel.modelId);
  }
  // 模型选项值用「providerId::modelId」这类稳定键，而不是数组下标：
  // 下标依赖「本次页面是否点过读取模型」，重开页面后下标必错，保存时会静默清空已选模型。
  const modelKey = (m) => (m && m.providerId && m.modelId ? m.providerId + '::' + m.modelId : '');
  function selectedModel() {
    const v = String($('ai-model').value || '');
    const idx = v.indexOf('::');
    if (idx <= 0) return null;
    return { providerId: v.slice(0, idx), modelId: v.slice(idx + 2) };
  }
  // 保证「服务端已保存的模型」始终有一个可选项：即使本次没点过「读取可用模型」
  function ensureModelOption(model, { apply = true } = {}) {
    const sel = $('ai-model');
    if (!sel) return;
    const want = modelKey(model);
    // 服务端回到 Host 默认（model=null）：apply 时必须把选择框清空，否则无法切回。
    if (!want) { if (apply && [...sel.options].some(o => o.value === '')) sel.value = ''; return; }
    const keys = [...sel.options].map((o) => o.value);
    if (!keys.includes(want)) {
      const opt = document.createElement('option');
      opt.value = want;
      opt.textContent = modelLabel(model) + '（已保存）';
      sel.appendChild(opt);
    }
    if (apply) sel.value = want;
  }
  function aiConfig() {
    return {
      autoSend: $('ai-auto').checked,
      perMinute: Number($('ai-rate').value) || 6,
      prompt: $('ai-prompt').value.trim(),
      triggerKeywords: $('ai-trigger').value.split(',').map(s => s.trim()).filter(Boolean),
      excludeKeywords: $('ai-exclude').value.split(',').map(s => s.trim()).filter(Boolean),
      model: selectedModel(),
    };
  }
  $('btn-ai-save').onclick = async () => {
    setError('ai-error', ''); setStatus('ai-status', '保存中…');
    const d = await api('/api/ai/config', { config: aiConfig() });
    if (!d.ok) { setError('ai-error', d.error); setStatus('ai-status', ''); return; }
    clearDirty('ai');
    setStatus('ai-status', '配置已保存');
    renderAI(d.data);
  };
  $('btn-ai-start').onclick = async () => {
    // 缺身份的错误写 AI 自己的面板，不能跑到中控台授权告警框（P2-16）。
    const identity = activeIdentity;
    if (!identity) { setError('ai-error', '请先完成授权并连接中控台，再启用 AI 回复'); return; }
    setError('ai-error', ''); setStatus('ai-status', '启动中…');
    // AI 绑定到明确的中控台：只处理该身份+账号的评论
    const d = await api('/api/ai/start', { identity, accountId: accountId() });
    if (!d.ok) { setError('ai-error', d.error); setStatus('ai-status', ''); return; }
    renderAI(d.data);
    setStatus('ai-status', `AI 回复已启动（${identityLabel(identity)}）`, 'ok');
  };
  $('btn-ai-stop').onclick = async () => {
    setError('ai-error', '');
    const d = await api('/api/ai/stop', {});
    if (!d.ok) { setError('ai-error', d.error); return; }
    renderAI(d.data);
    setStatus('ai-status', 'AI 回复已停止（在途生成不会继续发送）');
  };
  $('btn-ai-models').onclick = async () => {
    setError('ai-error', ''); setStatus('ai-status', '读取模型目录…');
    const d = await api('/api/ai/models');
    if (!d.ok) { setError('ai-error', d.error); setStatus('ai-status', ''); return; }
    aiModelCatalog = Array.isArray(d.data.models) ? d.data.models : [];
    const sel = $('ai-model');
    const keep = sel.value;
    sel.innerHTML = '<option value="">Host 默认</option>';
    const seen = new Map();
    aiModelCatalog.forEach((m) => {
      const label = m.displayName || m.modelId || m.providerId;
      const n = (seen.get(label) || 0) + 1; seen.set(label, n);
      const opt = document.createElement('option');
      opt.value = modelKey(m);
      opt.textContent = n > 1 ? label + ' · ' + m.providerId : label;
      sel.appendChild(opt);
    });
    // 保持当前选择（用户可能正在编辑），没有则交给 renderAI 回填已保存模型
    const keys = [...sel.options].map((o) => o.value);
    if (keep && keys.includes(keep)) sel.value = keep;
    setStatus('ai-status', `已读取 ${aiModelCatalog.length} 个模型（默认 ${modelLabel(d.data.default)}）`);
  };
  // 切换身份作废待确认回复：文案与列表清空各自独立，便于页面直接核对
  // （与 window.shelfEventText 同一用意：纯映射/纯 DOM 操作，不依赖真实账号）
  function aiDiscardNotice(count) {
    const n = Number(count) || 0;
    if (n <= 0) return '';
    return `切换身份：已作废 ${n} 条待确认回复`;
  }
  function clearAiPending() {
    const ul = $('ai-pending');
    if (!ul) return 0;
    // 只数真实候选：任何空态/占位行都不算一条待确认回复，否则会报「已作废 1 条」的假消息
    const n = [...ul.children].filter(li => li.dataset.empty !== '1').length;
    ul.innerHTML = '';
    refreshCount('ai-pending');
    return n;
  }
  window.aiDiscardNotice = aiDiscardNotice;
  window.clearAiPending = clearAiPending;

  function renderAI(snap) {
    if (!snap) return;
    // 表单回填：未编辑时跟随服务端快照；正在编辑时只补「已保存模型」这一个选项，
    // 绝不覆盖用户已输入/已勾选的内容（P1-03 / P1-18）。
    if (!FORM_DIRTY.ai) {
      $('ai-auto').checked = snap.autoSend === true;
      const rate = Number(snap.perMinute);
      $('ai-rate').value = Number.isFinite(rate) && rate > 0 ? rate : 6;
      $('ai-prompt').value = typeof snap.prompt === 'string' ? snap.prompt : '';
      $('ai-trigger').value = Array.isArray(snap.triggerKeywords) ? snap.triggerKeywords.join(',') : '';
      $('ai-exclude').value = Array.isArray(snap.excludeKeywords) ? snap.excludeKeywords.join(',') : '';
      ensureModelOption(snap.model || null, { apply: true });
    } else {
      ensureModelOption(snap.model || null, { apply: false });
    }
    const bind = snap.bind || null;
    const bindEl = $('ai-bind-state');
    if (bindEl) bindEl.textContent = bind
      ? `AI 绑定中控台：${identityLabel(bind.identity)} / ${bind.accountId}${snap.enabled ? '' : '（已停止）'}`
      : 'AI 未绑定中控台：请先完成授权与连接，再点上面的「开始自动回复」';
    $('ai-model-state').textContent = '当前生效模型：' + modelLabel(snap.model);
    const st = snap.stats || {};
    // 「待确认」必须是当前列表长度（st.pendingConfirm 只增不减，会出现「待确认 12」但列表 2 条），
    // 累计值单独标注，避免用户以为丢了候选。
    const pendingNow = Array.isArray(snap.pending) ? snap.pending.length : 0;
    $('ai-stats').textContent = `生成 ${st.generated||0} · 已发 ${st.sent||0} · 失败 ${st.failed||0} · 跳过 ${st.skipped||0} · 待确认 ${pendingNow}（累计 ${st.pendingConfirm||0}）`;
    const ul = $('ai-pending'); ul.innerHTML = '';
    for (const p of (snap.pending || [])) {
      const li = document.createElement('li');
      // 候选回复标明来源中控台：确认时只会回到这一路，不跟随当前选择
      // 候选必须标明来源「身份/账号」：同一身份多店铺时，用户要能确认「发送」会落到哪一路
      const origin = p.bind ? identityLabel(p.bind.identity) + '/' + (p.bind.accountId || '未知账号') + ' · ' : '';
      li.textContent = `${p.unconfirmed ? '［待核查］' : ''}${origin}${p.nick || '观众'}：${p.comment} → ${p.reply} `;
      const noBtn = document.createElement('button'); noBtn.textContent = '忽略';
      noBtn.onclick = async () => {
        // 请求期间禁用，杜绝重复忽略；返回后刷新列表（含服务端最终状态）。
        noBtn.disabled = true;
        try { await api('/api/ai/reject', { id: p.id }); } finally { refreshStateSoon(); }
      };
      if (p.unconfirmed) {
        // 未确认的候选绝不允许再点「发送」：再发一次可能重复对外发言，只提示去中控台核查
        const hint = document.createElement('span');
        hint.className = 'tag warn';
        hint.textContent = p.message || '发送结果未确认：请到中控台核查';
        li.appendChild(hint); li.appendChild(document.createTextNode(' '));
        li.appendChild(noBtn);
      } else {
        const okBtn = document.createElement('button'); okBtn.textContent = '发送'; okBtn.className = 'primary';
        // AI 已停止时候选不可点：点了只会被服务端拒绝，界面先说清楚
        okBtn.disabled = !snap.enabled;
        if (!snap.enabled) okBtn.title = 'AI 回复已停止：重新启用后才能发送候选';
        okBtn.onclick = async () => {
          // 待确认发送不可逆：点击后立即禁用两个按钮，返回后按服务端状态重绘。
          okBtn.disabled = true; noBtn.disabled = true;
          const d = await api('/api/ai/confirm', { id: p.id });
          refreshStateSoon();
          if (!d.ok) {
            if (d.code === 'SEND_UNCONFIRMED' || /未确认/.test(d.error || '')) {
              setError('ai-error', '待人工核查：' + d.error);
              setStatus('ai-status', '发送结果未确认，请到中控台核对', 'warn');
              return;
            }
            setError('ai-error', d.error);
            return;
          }
          setStatus('ai-status', '已发送候选回复', 'ok');
        };
        li.appendChild(okBtn); li.appendChild(document.createTextNode(' '));
        li.appendChild(noBtn);
      }
      ul.appendChild(li);
    }
    refreshCount('ai-pending');
  }

  // ---- SSE：真实状态推送 ----
  // AI 候选变化服务端只发事件不带快照：关键阶段主动拉取快照刷新列表（防抖），
  // 否则关闭自动发送后新候选不显示、确认后不重绘为待核查/禁用态。
  let refreshTimer = null;
  function refreshStateSoon() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(async () => { const d = await api('/api/state'); if (d.ok) applyState(d.data); }, 60);
  }
  let es = null;
  function connectSSE() {
    try { es?.close(); } catch {}
    es = new EventSource('/api/events');
    es.onopen = () => { $('sse-state').textContent = '事件流已连接'; };
    es.onerror = () => {
      $('sse-state').textContent = '事件流断开（尝试重连）';
      // EventSource 进入 CLOSED 终态后原生不会重连：显式重建，避免界面永久卡在「尝试重连」。
      if (es && es.readyState === 2) { try { es.close(); } catch {} connectSSE(); }
    };
    es.onmessage = (ev) => {
      let msg; try { msg = JSON.parse(ev.data); } catch { return; }
      const { type, payload } = msg;
      if (type === 'state') { applyState(payload); return; }
      if (type === 'task') {
        const t = payload.type, s = payload.status;
        setStatus(t === 'popup' ? 'popup-status' : t === 'comment' ? 'comment-status' : 'listener-status',
          `${t} → ${s}` + (payload.error ? `（${payload.error}）` : ''));
        return;
      }
      if (type === 'comment') {
        const ul = $('comment-stream');
        if (payload.nick_name || payload.msg_type === 'comment') {
          const li = document.createElement('li');
          li.textContent = `${payload.nick_name || '观众'}：${payload.content || ''}`;
          ul.appendChild(li);
          while (ul.children.length > 60) ul.removeChild(ul.firstChild);
          refreshCount('comment-stream');
        }
        return;
      }
      if (type === 'ai') {
        if (payload.phase === 'discarded-pending') {
          // 列表必须当场清空：留着一批点不动的候选会被误当成仍可发送
          clearAiPending();
          setStatus('ai-status', aiDiscardNotice(payload.count));
          return;
        }
        setStatus('ai-status', `AI ${payload.phase}` + (payload.error ? `（${payload.error}）` : ''));
        // 候选新增/确认/忽略/待核查/发送结果都要重绘列表，避免界面与服务端脱节。
        if (['generated', 'pending-confirm', 'unconfirmed', 'sent', 'rejected', 'failed'].includes(payload.phase)) refreshStateSoon();
        return;
      }
      if (type === 'ai-config') { renderAI(payload.config); return; }
      if (type === 'shelf') { renderShelfEvent(payload); return; }
      if (type === 'live') {
        if (payload.edge) setStatus('live-status', payload.action?.text?.text || ('开播状态：' + payload.edge));
        return;
      }
      if (type === 'red-packet') {
        if (payload.irreversible) {
          setStatus('rp-status', '已发生不可逆操作：请到中控台人工核查红包状态', 'err');
          renderIrrevChip({ identity: payload.identity });
        }
        return;
      }
      // 全站错误不挂到中控台授权告警框：只记运行日志，避免误导为授权失败。
      if (type === 'error') { logLine('服务端错误：' + payload.message, 'warn'); return; }
      if (type === 'auth') {
        // 完整状态映射：cancelled/failed/purged 各自文案，绝不都报「已断开」。
        const authText = {
          awaiting_scan: '等待扫码授权…',
          authorized: '授权成功：' + (payload.name || ''),
          cancelled: '授权已取消',
          failed: '授权失败：' + (payload.message || ''),
          purged: '本机登录数据已清除，请重新授权',
          disconnected: '已断开',
        };
        setStatus('auth-status', authText[payload.status] || ('授权状态：' + (payload.status || '未知')));
      }
    };
  }
  function applyState(snap) {
    if (!snap) return;
    lastSnap = snap;
    const r = snap.runtime || {};
    const c = $('conn-state');
    c.dataset.state = r.connected ? 'connected' : 'disconnected';
    c.textContent = r.connected
      ? `已连接：${identityLabel(r.identity)} ${r.accountName || r.accountId || ''}`
      : '未连接';
    // 重开页面后从服务端恢复身份：已授权或已连接都足以确定「当前身份」
    // 活动身份以服务端为准：运行时只有一个，绝不按本地点击记录推断
    const act = (snap && snap.active) || null;
    const serverActive = (act && act.identity) || (r.connected || r.authorized ? r.identity : null);
    if (serverActive) {
      // 必须先更新活动身份再渲染：否则界面显示的是上一次的身份（永久滞后一拍）。
      const changed = activeIdentity !== serverActive;
      activeIdentity = serverActive;
      if (changed) renderIdentityState();
    } else if (activeIdentity) {
      activeIdentity = null;
      renderIdentityState();
    }
    // 活动账号同样以服务端为准：页面重开后必须回填，否则清除/停止会打到 default
    const nextAccount = resolveActiveAccount(snap, activeAccountId);
    if (nextAccount !== activeAccountId) activeAccountId = nextAccount;
    renderAccountDisplay();
    renderAccounts(snap);
    // 配置作用域（身份::账号）变化 = 换了一套配置：清 dirty 并按新作用域回填，
    // 否则旧账号的编辑内容会被当成新账号的配置提交（跨账号串配置）。
    const cfgKey = currentConfigKey(snap);
    if (cfgKey !== lastConfigKey) {
      lastConfigKey = cfgKey;
      clearAllDirty();
      // 换作用域 = 换了一套商品/预览：必须清空，否则新账号会串到旧账号的商品与红包 token。
      goodsItems = [];
      const gl = $('goods-list'); if (gl) gl.innerHTML = '';
      rpToken = null;
      const rpPrev = $('rp-preview'); if (rpPrev) rpPrev.textContent = '';
      const rpSend = $('btn-rp-send'); if (rpSend) rpSend.disabled = true;
    }
    fillFormsFromState(snap);
    // 业务错误只留在它自己的操作页与运行日志里，不再长期挂在中控台的红色告警上
    // （历史错误也只作日志说明，不伪装成本次连接的告警）
    // 同一个错误只记一次：SSE 每次推送都会带 lastError/lastErrorHistory，
    // 不去重会让两条错误交替刷满运行日志（而且没有任何新信息）。
    if (r.lastErrorHistory && r.lastErrorHistory !== lastSeenErrorHistory) {
      lastSeenErrorHistory = r.lastErrorHistory;
      logLine('上次会话提示：' + r.lastErrorHistory, 'warn');
    }
    if (r.lastError && r.lastError !== lastSeenError) {
      lastSeenError = r.lastError;
      logLine(r.lastError, 'err');
    }
    if (!r.lastError) lastSeenError = '';
    if (snap.live) renderLive(snap.live);
    if (snap.redPacket) renderRedPacket(snap.redPacket);
    // 评论流按快照重建：服务端给空数组时也要清空，
    // 否则切换/清除账号后界面还挂着上一路直播间的评论（看起来像本场观众）。
    if (snap.listener && Array.isArray(snap.listener.recent)) {
      const ul = $('comment-stream');
      if (ul) {
        ul.innerHTML = '';
        for (const it of snap.listener.recent) {
          const li = document.createElement('li');
          li.textContent = `${it.nick_name || '观众'}：${it.content || ''}`;
          ul.appendChild(li);
        }
        refreshCount('comment-stream');
      }
    }
    renderStatusBar(snap);
  }

  // ---- ⑦ 开播自动启停 ----
  // 配置项与服务端同一套命名；未勾选的任务不会被编排
  function liveConfigFromForm() {
    return {
      enabled: $('live-enabled').checked,
      autoMessage: $('live-automessage').checked,
      autoPopup: $('live-autopopup').checked,
      autoReply: $('live-autoreply').checked,
      replySource: $('live-reply-source').value === 'compass' ? 'compass' : 'control',
    };
  }
  function renderLiveConfig(cfg) {
    if (!cfg || FORM_DIRTY.live) return;
    $('live-enabled').checked = cfg.enabled === true;
    $('live-automessage').checked = cfg.autoMessage === true;
    $('live-autopopup').checked = cfg.autoPopup === true;
    $('live-autoreply').checked = cfg.autoReply === true;
    $('live-reply-source').value = cfg.replySource === 'compass' ? 'compass' : 'control';
  }
  function renderLive(live) {
    if (!live) return;
    renderLiveConfig(live.config);
    const el = $('live-state'); if (!el) return;
    const confirmed = live.confirmed === null || live.confirmed === undefined
      ? '尚未确认'
      : live.confirmed ? '直播中' : '未直播';
    el.innerHTML = '';
    const rows = [
      ['探测', live.watching ? '运行中（每 30 秒一次，连续 3 次一致才翻转；首次直播中会立即启动已保存配置）' : '未开启'],
      ['已确认状态', confirmed],
      ['冷却剩余', live.cooldownRemainingMs > 0 ? Math.ceil(live.cooldownRemainingMs / 1000) + ' 秒' : '无'],
    ];
    for (const [k, v] of rows) {
      const d = document.createElement('div');
      d.textContent = k + '：' + v;
      el.appendChild(d);
    }
    const last = $('live-last'); if (!last) return;
    if (!live.lastAction) { last.textContent = '（本次会话还没有自动启停记录）'; return; }
    const a = live.lastAction;
    last.textContent = (a.text?.text || (a.live ? '已开播' : '已下播')) +
      '（' + a.taskTypes.map(t => ({ popup: '商品讲解', comment: '自动发言', listener: '评论监听' }[t] || t)).join('、') + '）' +
      (a.baseline ? ' · 首次基线' : '');
  }
  $('btn-live-save').onclick = async () => {
    if (!requireActiveIdentity('live-error', 'live-status')) return;
    setError('live-error', ''); setStatus('live-status', '保存中…');
    const d = await api('/api/live/config', { identity: ident(), accountId: accountId(), config: liveConfigFromForm() });
    if (!d.ok) { setError('live-error', d.error); setStatus('live-status', ''); return; }
    clearDirty('live');
    setStatus('live-status', '编排配置已保存');
  };
  $('btn-live-start').onclick = async () => {
    if (!requireActiveIdentity('live-error', 'live-status')) return;
    setError('live-error', ''); setStatus('live-status', '启动中…');
    const d = await api('/api/live/watch', { identity: ident(), accountId: accountId(), enabled: true, config: liveConfigFromForm() });
    if (!d.ok) { setError('live-error', d.error); setStatus('live-status', ''); return; }
    // 开播启动已把当前表单值提交：清 dirty，避免后续快照回填被误判为「用户正在编辑」。
    clearDirty('live');
    setStatus('live-status', '已开始探测：首次检测到「直播中」会立即按已保存配置启动勾选的任务；首次检测到「未直播」只建立基线', 'ok');
  };
  $('btn-live-stop').onclick = async () => {
    if (!requireActiveIdentity('live-error', 'live-status')) return;
    setError('live-error', ''); setStatus('live-status', '停止中…');
    const d = await api('/api/live/watch', { identity: ident(), accountId: accountId(), enabled: false });
    if (!d.ok) { setError('live-error', d.error); setStatus('live-status', ''); return; }
    setStatus('live-status', '已停止探测');
  };

  // ---- ⑧ 红包投放（不可撤回）----
  // 预览拿到一次性 token；投放必须带这个 token + 显式确认，二者缺一不可
  let rpToken = null;
  function renderRedPacket(rp) {
    const box = $('rp-preview');
    if (!rp) {
      // 没有预览态必须清空旧预览：否则切号后仍显示上一账号的金额/份数。
      if (box) box.textContent = '';
      rpToken = null;
      const send = $('btn-rp-send'); if (send) send.disabled = true;
      return;
    }
    if (rp.irreversible) {
      const el = $('rp-irreversible'); if (el) {
        el.hidden = false;
        el.textContent = '上次红包操作已发生不可逆动作（作废或投放已提交）：请到中控台人工核查当前红包状态，确认无误后点「我已核查」清除标记，再重新预览。';
      }
      $('btn-rp-send').disabled = true;
    } else {
      const el = $('rp-irreversible'); if (el) { el.hidden = true; el.textContent = ''; }
    }
    renderIrrevChip(rp.irreversible);
    if (box && rp.pending && rp.pending.length) {
      const it = rp.pending[rp.pending.length - 1];
      const e = it.expectation || {};
      box.textContent = '待确认：' + (e.identity || '（无身份）') + ' · ¥' + e.amount + ' × ' + (e.count ?? '?') + ' 份';
    }
  }
  $('btn-rp-preview').onclick = async () => {
    if (!requireActiveIdentity('rp-error', 'rp-status')) return;
    setError('rp-error', ''); setStatus('rp-status', '正在打开红包面板（只读）…');
    $('btn-rp-send').disabled = true; rpToken = null;
    const d = await api('/api/redpacket/preview', { identity: ident(), accountId: accountId() });
    if (!d.ok) {
      $('rp-preview').textContent = '';
      setError('rp-error', d.error); setStatus('rp-status', ''); return;
    }
    rpToken = d.data.token;
    $('rp-preview').textContent = '预览结果：' + (d.data.identity || '（无身份）') + ' · ¥' + d.data.amount + ' × ' + (d.data.count ?? '?') + ' 份。核对无误后选时长再点「确认投放」';
    // 金额必须可读才允许确认：服务端已拒绝 null 金额，这里再兜一层
    $('btn-rp-send').disabled = !(typeof d.data.amount === 'number' && d.data.amount > 0);
    setStatus('rp-status', '预览完成（尚未投放）：请核对金额与份数后再投放', 'warn');
  };
  $('btn-rp-send').onclick = async () => {
    if (!requireActiveIdentity('rp-error', 'rp-status')) return;
    if (!rpToken) { setError('rp-error', '请先预览，再确认投放'); return; }
    if (!confirm('确认投放红包？会先作废唯一一条「生效中」红包（多条无法唯一判定时会停止并交人工核对，不会全部撤掉），再投放预览的这一行。此操作不可撤回。')) return;
    // 第二次确认：作废与投放都即时提交且不可逆，只点一次不足以表达后果
    if (!confirm('再次确认：作废与投放一经提交都无法撤回，只能到中控台人工核查。现在真正提交投放？')) return;
    setError('rp-error', ''); setStatus('rp-status', '投放中…');
    // 不可逆操作：发请求前立即消耗 token 并禁用按钮，杜绝请求期间的二次点击/重复投放。
    const token = rpToken;
    rpToken = null;
    $('btn-rp-send').disabled = true;
    const d = await api('/api/redpacket/send', {
      identity: ident(), accountId: accountId(), token, duration: $('rp-duration').value, confirm: true,
    });
    if (!d.ok) { setError('rp-error', d.error); setStatus('rp-status', '投放未确认成功，请以中控台实际状态为准'); return; }
    setStatus('rp-status', '投放已提交流程完成：请到中控台核对红包状态' + (d.data?.irreversible ? '（本次包含不可逆操作）' : ''));
  };
  $('btn-rp-clear').onclick = async () => {
    setError('rp-error', ''); setStatus('rp-status', '清除中…');
    // 带身份：不可逆标记只属于某个身份，跨身份清除等于抹掉别人的警告
    const d = await api('/api/redpacket/clear-irreversible', { identity: ident(), accountId: accountId() });
    if (!d.ok) { setError('rp-error', d.error); setStatus('rp-status', ''); return; }
    setStatus('rp-status', '已清除不可逆标记', 'ok');
  };

  $('btn-refresh').onclick = async () => {
    const d = await api('/api/state');
    if (d.ok) applyState(d.data);
  };
  // ---- 长任务的忙碌态：请求期间禁用入口按钮并标记 aria-busy，避免重复提交 ----
  // 投放按钮由业务状态独占管理（预览成功才可点），一律不交给这里托管
  // 忙碌态只标记 data-busy，不在结束时恢复「旧的 disabled 值」：
  // 请求期间状态可能已经变了（任务已开始），恢复旧值会让按钮短暂重新可点。
  const BUSY_IDS = [];
  const TASK_START_IDS = new Set(['btn-popup-start', 'btn-comment-start', 'btn-ai-start', 'btn-live-start']);
  function recomputeDisabled() {
    for (const id of BUSY_IDS) {
      const b = $(id);
      if (!b) continue;
      if (b.dataset.busy === '1') { b.disabled = true; continue; }
      if (TASK_START_IDS.has(id)) continue; // 由 syncTaskUi 统一决定
      b.disabled = false;
    }
    if (lastSnap) syncTaskUi(lastSnap);
  }
  function busyify(id) {
    const btn = $(id);
    if (!btn || typeof btn.onclick !== 'function') return;
    BUSY_IDS.push(id);
    const run = btn.onclick;
    btn.onclick = async (ev) => {
      const panel = btn.closest('[data-panel]');
      btn.dataset.busy = '1';
      btn.setAttribute('aria-busy', 'true');
      if (panel) panel.setAttribute('aria-busy', 'true');
      recomputeDisabled();
      try { return await run.call(btn, ev); }
      finally {
        delete btn.dataset.busy;
        btn.removeAttribute('aria-busy');
        if (panel) panel.removeAttribute('aria-busy');
        recomputeDisabled();
      }
    };
  }
  [
    'btn-authorize-talent', 'btn-authorize-merchant', 'btn-authorize-cancel', 'btn-account-switch', 'btn-connect', 'btn-disconnect', 'btn-purge', 'btn-purge-all',
    'btn-goods', 'btn-popup-start', 'btn-popup-stop', 'btn-popup-jump',
    'btn-comment-start', 'btn-comment-stop', 'btn-batch-send',
    'btn-listener-start', 'btn-listener-stop', 'btn-listener-reply',
    'btn-shelf-available', 'btn-shelf-live', 'btn-shelf-add', 'btn-shelf-remove',
    'btn-ai-save', 'btn-ai-start', 'btn-ai-stop', 'btn-ai-models',
    'btn-live-save', 'btn-live-start', 'btn-live-stop',
    'btn-rp-preview', 'btn-rp-clear', 'btn-refresh',
  ].forEach(busyify);

  wireFilters();
  wireDirtyTracking();
  renderStatusBar(null);
  connectSSE();
  // 首屏必须明确「当前没有活动身份、请二选一」，不能留空行让人以为漏了状态
  renderIdentityState();
  renderAccountDisplay();
  renderAccounts(null);
  api('/api/state').then(d => { if (d.ok) applyState(d.data); }).catch(() => {});

  // 页面隐藏时仅保存视图偏好（不保存业务数据）
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      try { localStorage.setItem('dylt.tab', tabButtons.find(b => b.getAttribute('aria-selected') === 'true')?.dataset.tab || 'auth'); } catch {}
    }
  });
})();
