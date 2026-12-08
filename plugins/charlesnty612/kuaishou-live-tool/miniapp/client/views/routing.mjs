function render(data) {
  state.data = data;
  state.pulledAt = Date.now();
  renderBanner(data);
  renderAccounts(data);
  renderKpis(data);
  renderRunning(data);
  renderAuth(data);
  renderLogAccounts(data);
  renderLiveAccounts(data);
  renderLive(data);
  renderFollow(data);
  renderAI(data);
  renderCart();
  renderRotation();
  renderRebatch();
  renderStock();
  renderJobs(data);
  renderCollectAccounts(data);
  renderCollection(data);
  renderCatalogAccounts(data);
  buildCatalogControls();
  syncStatusBar(data);
}

async function loadState() {
  try {
    const data = await api('/api/state');
    render(data);
    setConn(true, '服务正常');
    if (!catalog.view) await loadCatalog();
  } catch (e) {
    setConn(false, '服务不可用');
    toast('无法连接本地服务：' + e.message, 'bad');
  }
}

async function loadLogs() {
  const account = $('log-account').value || '__system__';
  state.logAccount = account;
  try {
    const data = await api('/api/logs?account=' + encodeURIComponent(account) + '&limit=200');
    const stats = data.stats || {};
    $('log-meta').textContent = '共 ' + (stats.rows || 0) + ' 条 / 上限 ' + (stats.retentionRows || 20000)
      + (stats.prunedBefore ? ' · 已裁剪至 ' + fmtTime(stats.prunedBefore) : ' · 未裁剪');
    const rows = (data.rows || []).slice().reverse();
    $('log-rows').innerHTML = rows.length
      ? rows.map((r) => '<li><span class="t">' + fmtTime(r.ts) + '</span>'
        + '<span class="lv lv-' + escapeHtml(r.level) + '">' + escapeHtml(r.level.toUpperCase()) + '</span>'
        + '<span class="m">' + escapeHtml(r.msg || '') + (r.fields ? ' ' + escapeHtml(JSON.stringify(r.fields)) : '') + '</span></li>').join('')
      : '<li><span class="t">—</span><span class="lv">INFO</span><span class="m muted">暂无日志</span></li>';
  } catch (e) {
    toast('读取日志失败：' + e.message, 'bad');
  }
}


// SSE 事件分派：每条推送只动它该动的那一块，避免整页重拉把用户正在输入的框刷掉。
// 断线状态由调用方持有（sseBroken），这里只负责「收到一条消息时怎么处理」。
function handleEventMessage(ev) {
  let msg = null;
  try { msg = JSON.parse(ev.data); } catch { return; }
  if (!msg) return;
  if (msg.type === 'state' && msg.payload) render(msg.payload);
  if (msg.type === 'auth') {
    const p = msg.payload || {};
    if (p.phase === 'waiting_scan') {
      // P1-38：authorizer 每轮询都会推一次 waiting_scan，计时基准只能在「从非等待态进入」
      // 时初始化一次；每次都重置会把已等待秒数清零，看起来永远刚开始等。
      const prevAuth = (state.data && state.data.auth) || {};
      if (!state.authRunning) { state.authRunning = true; state.pulledAt = Date.now(); }
      state.data = state.data || {};
      state.data.auth = {
        ...prevAuth, running: true, phase: 'waiting_scan',
        hits: p.hits || 0, required: p.required || 3, elapsedSec: Number(prevAuth.elapsedSec) || 0,
      };
      $('auth-panel').classList.remove('hidden');
      $('auth-progress').textContent = (p.hits || 0) + '/' + (p.required || 3) + ' 个关键 cookie';
      const baseElapsed = Number(state.data.auth.elapsedSec) || 0;
      $('auth-elapsed').textContent = '已等待 ' + Math.max(0, baseElapsed + Math.round((Date.now() - state.pulledAt) / 1000)) + ' 秒';
      if ($('btn-scan')) $('btn-scan').disabled = true;
    }
    if (p.phase === 'authorized') $('auth-progress').textContent = '已读取登录态，正在保存…';
    if (p.phase === 'idle') {
      // P1-38：多标签页扫码结束会广播 idle。等待态要彻底复位，否则计时器继续空跳、面板挂着。
      state.authRunning = false;
      state.data = state.data || {};
      state.data.auth = { running: false };
      $('auth-progress').textContent = '';
      $('auth-elapsed').textContent = '';
      $('auth-panel').classList.add('hidden');
      $('btn-scan').disabled = false;
    }
  }
  if (msg.type === 'catalog-progress' && msg.payload) {
    $('import-status').textContent = msg.payload.message || '';
  }
  if (msg.type === 'session-invalid') {
    toast('账号登录态已失效，相关任务已停止', 'bad');
    void loadState();
  }
  if (msg.type === 'rotation' && msg.payload && msg.payload.accountId) {
    // 轮换每拍都会推一次：只更新那一格状态再重画，不整页拉 /api/state。
    if (state.data) {
      state.data.rotation = state.data.rotation || {};
      state.data.rotation[msg.payload.accountId] = msg.payload.view || null;
    }
    renderRotation();
  }
  if (msg.type === 'rebatch' && msg.payload && msg.payload.accountId) {
    // 换车每拍推一次（一拍 = 一对下车/上车）：只替换那一格，避免整页重拉。
    if (state.data) {
      state.data.rebatch = state.data.rebatch || {};
      state.data.rebatch[msg.payload.accountId] = msg.payload.view || null;
    }
    renderRebatch();
  }
  if (msg.type === 'stock' && msg.payload && msg.payload.accountId) {
    if (state.data) {
      state.data.stock = state.data.stock || {};
      state.data.stock[msg.payload.accountId] = msg.payload.view || null;
      state.data.shelfOwner = state.data.shelfOwner || {};
      const v = msg.payload.view;
      if (v) state.data.shelfOwner[msg.payload.accountId] = { accountId: msg.payload.accountId, owner: v.owner, text: v.ownerText };
    }
    renderStock();
    // P1-35：一侧的归属变化会改变另一侧按钮的禁用态，两块必须一起重画。
    renderCollection(state.data || {});
  }
  if (msg.type === 'collection' && msg.payload && msg.payload.accountId) {
    // 采集每拍推一次：只替换那一格，避免整页重拉（每拍都会发生，重拉会把输入框刷掉）。
    if (state.data) {
      state.data.collection = state.data.collection || {};
      state.data.collection[msg.payload.accountId] = msg.payload.view || null;
      if (msg.payload.view && msg.payload.view.backlog) {
        state.data.backlog = state.data.backlog || {};
        state.data.backlog[msg.payload.accountId] = msg.payload.view.backlog;
      }
    }
    renderCollection(state.data || {});
  }
  if (msg.type === 'backlog' && msg.payload && msg.payload.accountId) {
    if (state.data) {
      state.data.backlog = state.data.backlog || {};
      state.data.backlog[msg.payload.accountId] = msg.payload.view || null;
      // P1-35：补上架视图也带 owner/ownerText，和 stock 分支双向同步同一份互斥状态。
      state.data.shelfOwner = state.data.shelfOwner || {};
      const bv = msg.payload.view;
      if (bv) state.data.shelfOwner[msg.payload.accountId] = { accountId: msg.payload.accountId, owner: bv.owner, text: bv.ownerText };
    }
    renderCollection(state.data || {});
    renderStock();
  }
  if (msg.type === 'danmaku' && msg.payload && msg.payload.accountId) {
    // 弹幕/自动回复每拍都会推：只替换那一格，不整页重拉（重拉会把输入框刷掉）。
    if (state.data) {
      state.data.danmaku = state.data.danmaku || {};
      const p = msg.payload;
      if (p.view) state.data.danmaku[p.accountId] = p.view;
      else {
        // P0-15：无 view 的增量事件（历史或局部载荷）也要就地追加，否则列表一直停在旧数据。
        const cur = state.data.danmaku[p.accountId] || { seenCount: 0, newCount: 0, selfSkipped: 0, lastComments: [], autoReplies: [] };
        state.data.danmaku[p.accountId] = cur;
        if (p.kind === 'comment' && p.comment) {
          cur.lastComments = (cur.lastComments || []).concat([p.comment]).slice(-200);
        } else if (p.kind === 'autoReply' && p.comment) {
          cur.autoReplies = (cur.autoReplies || []).concat([p]).slice(-100);
        }
      }
    }
    renderDanmaku(state.data || {});
  }
  if (msg.type === 'fieldControl' && msg.payload && msg.payload.accountId) {
    if (state.data) {
      state.data.fieldControl = state.data.fieldControl || {};
      const v = msg.payload.view;
      if (v) state.data.fieldControl[msg.payload.accountId] = v;
    }
    renderFieldControl(state.data || {});
  }
  if (msg.type === 'reply' && msg.payload && msg.payload.accountId) {
    // 关键词/文案变更：重拉状态（数据小，且要保证表格与库一致）。
    void loadState();
  }
  if (msg.type === 'ai-config' && msg.payload && msg.payload.config) {
    if (state.data) state.data.ai = msg.payload.config;
    renderAI(state.data || { ai: msg.payload.config });
  }
  if (msg.type === 'ai') {
    refreshAiSoon();
  }
  if (msg.type === 'tasks' && Array.isArray(msg.payload)) {
    // P2-10：任务台账变了就重画 #running，不再等下一次整页 render。
    // tasks 记录只有 startedAt（没有 runningSec），这里按当前时刻补算，
    // 否则界面会出现「（undefined 秒）」。
    if (state.data) {
      state.data.tasks = msg.payload;
      const nowMs = Date.now();
      state.data.running = msg.payload
        .filter((t) => t && t.status === 'running')
        .map((t) => ({
          account: t.account || t.accountId || '',
          label: t.label || '',
          runningSec: Math.max(0, Math.round((nowMs - Number(t.startedAt || nowMs)) / 1000)),
        }));
    }
    renderRunning(state.data || { running: [] });
    syncStatusBar(state.data || {});
  }
  if (msg.type === 'jobs' && Array.isArray(msg.payload)) {
    // 长驻任务台账变了：只重画任务区，不整页重拉（会把输入框刷掉）。
    if (state.data) state.data.jobs = msg.payload;
    renderJobs(state.data || { jobs: msg.payload });
    syncStatusBar(state.data || {});
  }
  if (msg.type === 'accounts') void loadState();
}

// 建立事件流：首次连接不追平（不刷屏），断过之后的第一次重连补拉一次全页状态。
function startEventStream() {
  let sseBroken = false;
  try {
    const es = new EventSource('/api/events');
    es.onmessage = (ev) => handleEventMessage(ev);
    es.onerror = () => { sseBroken = true; setConn(false, '事件流中断'); };
    es.onopen = () => { setConn(true, '服务正常'); if (sseBroken) { sseBroken = false; void loadState(); } };
  } catch { /* 事件流不可用时仍可手动刷新 */ }
}
