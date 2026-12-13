function renderBanner(data) {
  const el = $('banner');
  const list = data.sessionInvalid || [];
  if (!list.length) { el.classList.add('hidden'); el.innerHTML = ''; return; }
  const items = list.slice(0, 3).map((x) => {
    return '<div>账号 <span class="mono">' + escapeHtml(x.accountId) + '</span>：'
      + escapeHtml(x.reason || '登录态已失效') + '（' + agoText(x.at) + '）</div>';
  }).join('');
  el.innerHTML = '<strong>登录态已失效，相关任务已停止。</strong>'
    + '<div class="small" style="margin:6px 0 8px">请在账号列表点「重新授权」完成扫码；失效提示 5 分钟内不会重复触发。</div>'
    + items;
  el.classList.remove('hidden');
}

function renderAccounts(data) {
  const body = $('accounts-body');
  const table = $('accounts-table');
  const empty = $('accounts-empty');
  const list = data.accounts || [];
  if (!list.length) {
    table.classList.add('hidden');
    empty.classList.remove('hidden');
    body.innerHTML = '';
    return;
  }
  empty.classList.add('hidden');
  table.classList.remove('hidden');
  body.innerHTML = list.map((a) => {
    const st = STATUS_TEXT[a.status] || a.status;
    const stats = a.stats || {};
    return '<tr>'
      + '<td><div class="acct-name">' + escapeHtml(a.nickname || a.label) + '</div>'
      + '<div class="acct-sub">' + escapeHtml(a.id)
      + (a.hasCookies ? '' : ' · 本机无登录态') + '</div></td>'
      + '<td><span class="status status-' + escapeHtml(a.status) + '">' + escapeHtml(st) + '</span></td>'
      + '<td><div>' + agoText(a.lastCheckedAt) + '</div>'
      + '<div class="acct-sub">' + escapeHtml(a.lastMessage || '—') + '</div></td>'
      + '<td class="mono">' + (stats.roundCarted || 0) + ' / ' + (stats.totalCarted || 0) + '</td>'
      + '<td class="mono">' + (stats.explainedTotal || 0) + '</td>'
      + '<td><div class="row gap">'
      + '<button class="btn small" data-act="check" data-id="' + escapeHtml(a.id) + '">校验</button>'
      + '<button class="btn small" data-act="round" data-id="' + escapeHtml(a.id) + '">新一轮</button>'
      + '<button class="btn small" data-act="scan" data-id="' + escapeHtml(a.id) + '">重新授权</button>'
      + '<button class="btn small" data-act="cps" data-id="' + escapeHtml(a.id) + '">CPS 后台</button>'
      + '<button class="btn small" data-act="zs" data-id="' + escapeHtml(a.id) + '">ZS 后台</button>'
      + '<button class="btn small danger-ghost" data-act="remove" data-id="' + escapeHtml(a.id) + '">删除</button>'
      + '</div></td>'
      + '</tr>';
  }).join('');
}

function renderKpis(data) {
  const t = data.totals || {};
  $('kpi-round').textContent = t.roundCarted || 0;
  $('kpi-total').textContent = t.totalCarted || 0;
  $('kpi-explain').textContent = t.explainedTotal || 0;
  $('kpi-accounts').textContent = (data.accounts || []).length;
}

function renderRunning(data) {
  const el = $('running');
  const running = data.running || [];
  if (!running.length) { el.classList.add('hidden'); el.innerHTML = ''; return; }
  el.classList.remove('hidden');
  el.innerHTML = '<div class="muted small">正在执行</div>'
    + running.map((r) => '<div class="r-item">' + escapeHtml(r.account) + ' · ' + escapeHtml(r.label)
      + '（' + r.runningSec + ' 秒）</div>').join('');
}

function renderAuth(data) {
  const panel = $('auth-panel');
  const auth = data.auth || {};
  state.authRunning = Boolean(auth.running);
  if (!auth.running) {
    if (!state.busy) panel.classList.add('hidden');
    $('btn-scan').disabled = false;
    return;
  }
  panel.classList.remove('hidden');
  $('btn-scan').disabled = true;
  $('auth-progress').textContent = (auth.hits || 0) + '/' + (auth.required || 3) + ' 个关键 cookie';
  $('auth-elapsed').textContent = '已等待 ' + (auth.elapsedSec || 0) + ' 秒';
}

function renderLogAccounts(data) {
  const sel = $('log-account');
  const accounts = data.accounts || [];
  const entries = [{ id: '__system__', label: '系统' }].concat(accounts.map((a) => ({ id: a.id, label: a.nickname || a.label })));
  const prev = state.logAccount || sel.value || '';
  sel.innerHTML = entries.map((e) => '<option value="' + escapeHtml(e.id) + '">' + escapeHtml(e.label) + '</option>').join('');
  const pick = entries.some((e) => e.id === prev) ? prev : entries[0].id;
  sel.value = pick;
  state.logAccount = pick;
}

