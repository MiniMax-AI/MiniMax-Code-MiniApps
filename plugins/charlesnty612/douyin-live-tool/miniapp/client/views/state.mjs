// views/state.mjs：共享状态/表单回填/页签（从 app.js 纯拆出；server 按序拼回单一 /app.js）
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

