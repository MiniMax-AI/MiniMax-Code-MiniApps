function toast(message, kind = '') {
  const el = $('toast');
  el.textContent = message;
  el.className = 'toast ' + (kind || '');
  el.classList.remove('hidden');
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => el.classList.add('hidden'), 5200);
}

const fmtTime = (ts) => {
  if (!ts) return '—';
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
};

const agoText = (ts) => {
  if (!ts) return '—';
  const sec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (sec < 60) return sec + ' 秒前';
  if (sec < 3600) return Math.round(sec / 60) + ' 分钟前';
  if (sec < 86400) return Math.round(sec / 3600) + ' 小时前';
  return Math.round(sec / 86400) + ' 天前';
};

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function setConn(ok, text) {
  const el = $('conn');
  el.textContent = text;
  el.className = 'pill ' + (ok ? 'pill-ok' : 'pill-bad');
}

const NAV_STORAGE_KEY = 'ks_live_active_page';
const PAGE_TITLES = {
  accounts: '直播账号管理',
  search: '搜索商品管理',
  local: '本地商品管理',
  'auto-add': '自动添加商品',
  'auto-replace': '自动更换商品',
  follow: '自动跟播助手',
  logs: '运行日志',
};

function switchPage(pageId, { persist = true } = {}) {
  const target = Object.prototype.hasOwnProperty.call(PAGE_TITLES, pageId) ? pageId : 'accounts';
  document.querySelectorAll('.page[data-page]').forEach((el) => {
    el.classList.toggle('hidden', el.getAttribute('data-page') !== target);
  });
  document.querySelectorAll('.nav-item[data-nav]').forEach((btn) => {
    const active = btn.getAttribute('data-nav') === target;
    btn.classList.toggle('active', active);
    if (active) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });
  const titleEl = $('topbar-title');
  if (titleEl) titleEl.textContent = PAGE_TITLES[target];
  if (persist && typeof localStorage !== 'undefined') {
    try { localStorage.setItem(NAV_STORAGE_KEY, target); } catch { /* ignore storage errors */ }
  }
}

function bindNav() {
  document.querySelectorAll('.nav-item[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      switchPage(btn.getAttribute('data-nav'));
    });
  });
  document.querySelectorAll('[data-goto]').forEach((btn) => {
    btn.addEventListener('click', () => {
      switchPage(btn.getAttribute('data-goto'));
    });
  });
  let saved = 'accounts';
  if (typeof localStorage !== 'undefined') {
    try { saved = localStorage.getItem(NAV_STORAGE_KEY) || 'accounts'; } catch { saved = 'accounts'; }
  }
  switchPage(saved, { persist: false });
}

function syncCrossPageUi() {
  const hint = $('live-local-pick-hint');
  if (!hint) return;
  const picked = typeof selectedLocalRows === 'function' ? selectedLocalRows().length : 0;
  const catAcc = typeof catalog !== 'undefined' ? catalog.account : '';
  const liveAcc = typeof liveAccount === 'function' ? liveAccount() : '';
  if (catAcc && liveAcc && catAcc !== liveAcc) {
    hint.textContent = '当前本地库账号与中控账号不一致（请先切到同一账号再加货架或上车）';
    hint.className = 'small tag-bad';
    return;
  }
  if (picked > 0) {
    hint.textContent = '已在本地库勾选 ' + picked + ' 件，可直接点左侧「加进推广货架」或下方「上车」';
    hint.className = 'small tag-ok';
    return;
  }
  hint.textContent = '本地库当前勾选 0 件（请先到「本地商品管理」勾选）';
  hint.className = 'muted small';
}

function syncStatusBar(data) {
  const el = $('sbar-status');
  if (!el) return;
  const accounts = (data && Array.isArray(data.accounts)) ? data.accounts.length : 0;
  const jobs = (data && Array.isArray(data.jobs)) ? data.jobs : [];
  const running = jobs.filter((j) => j && j.status === 'running').length;
  const paused = jobs.filter((j) => j && j.status === 'paused').length;
  const parts = ['就绪', '账号 ' + accounts];
  if (running) parts.push('运行中 ' + running);
  if (paused) parts.push('暂停 ' + paused);
  el.textContent = parts.join(' · ');
}

