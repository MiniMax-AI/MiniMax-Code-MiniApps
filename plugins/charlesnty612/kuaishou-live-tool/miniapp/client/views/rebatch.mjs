// ---------------------------------------------------------------------------
// 整批换车（E2）与备货（E5）
//
// 与桌面版「自动更换商品」页同构：讲解轮换、整批换车、备货是同一页上的三段，
// 所以这里紧挨着轮换区放。术语也照它：下车 / 上车 / 换批 / 备货。
//
// 信息层级（用户开播时第一眼要看的）：
//   车上商品、本批计划、已下车、已上车、剩余、失败 —— 放在状态格里；
//   游标值（下车走到第几个、上车走到第几个）与内部状态码属于次要细节，
//   留在服务端台账（「长驻任务」那一段的「恢复后从哪继续」），不往主视图平铺。
// 状态词沿用既有四档（未开始 / 运行中 / 已暂停 / 已停止），不另发明一套。
// ---------------------------------------------------------------------------
const JOB_STATUS_LABEL = {
  idle: '未开始',
  running: '运行中',
  paused: '已暂停',
  stopped: '已停止',
};

function statusPillClass(status) {
  if (status === 'running') return 'pill pill-ok';
  if (status === 'paused') return 'pill pill-wait';
  if (status === 'stopped') return 'pill pill-bad';
  return 'pill pill-wait';
}

function rebatchOf() {
  const map = (state.data && state.data.rebatch) || {};
  return map[liveAccount()] || null;
}

function stockOf() {
  const map = (state.data && state.data.stock) || {};
  return map[liveAccount()] || null;
}

function ownerOf() {
  const map = (state.data && state.data.shelfOwner) || {};
  return map[liveAccount()] || null;
}

function renderRebatch() {
  const view = rebatchOf();
  const status = view ? view.status : 'idle';
  const pill = $('rb-state');
  pill.textContent = JOB_STATUS_LABEL[status] || status;
  pill.className = statusPillClass(status);

  $('btn-rb-start').disabled = status === 'running' || status === 'paused' || state.busy;
  $('btn-rb-pause').disabled = status !== 'running' || state.busy;
  $('btn-rb-resume').disabled = status !== 'paused' || state.busy;
  $('btn-rb-stop').disabled = (status !== 'running' && status !== 'paused') || state.busy;

  const note = $('rb-note');
  if (!view) {
    $('rb-oncar').textContent = '—';
    $('rb-planned').textContent = '—';
    $('rb-evicted').textContent = '0';
    $('rb-added').textContent = '0';
    $('rb-remaining').textContent = '0';
    $('rb-failed').textContent = '0';
    $('rb-plan-hint').textContent = '';
    note.classList.add('hidden');
    return;
  }
  const p = view.progress || {};
  $('rb-oncar').textContent = String(view.onCar || 0) + ' 件';
  $('rb-planned').textContent = (p.evictTotal || 0) + ' / ' + (p.addTotal || 0) + ' 件';
  $('rb-evicted').textContent = String(p.evicted || 0) + ' 件';
  $('rb-added').textContent = String(p.added || 0) + ' 件';
  $('rb-remaining').textContent = String(p.remaining || 0) + ' 件';
  $('rb-failed').textContent = String(p.failed || 0) + ' 件';
  const pace = Math.round((view.batchIntervalMs || 0) / 1000);
  $('rb-plan-hint').textContent = '每批最多 ' + (view.batchSize || 0) + ' 件 · 批间隔 ' + pace + ' 秒';

  // 状态说明：优先说「停在哪、为什么停」，其次说进度本身。
  const bits = [];
  if (view.message) bits.push(view.message);
  if (p.text && p.text !== view.message) bits.push(p.text);
  if (view.pauseReasonText) bits.push('暂停原因：' + view.pauseReasonText);
  if (view.resumeHint) bits.push('恢复后从哪继续：' + view.resumeHint);
  if (Array.isArray(view.failures) && view.failures.length) {
    const last = view.failures[view.failures.length - 1];
    if (last && last.detail) bits.push('最近一次失败（' + (last.phase === 'evict' ? '下车' : '上车') + '）：' + last.detail);
  }
  if (bits.length) {
    note.textContent = bits.join('；');
    note.classList.remove('hidden');
  } else {
    note.classList.add('hidden');
  }
}

function renderStock() {
  const view = stockOf();
  const owner = ownerOf();
  const status = view ? view.status : 'idle';
  const pill = $('st-state');
  pill.textContent = JOB_STATUS_LABEL[status] || status;
  pill.className = statusPillClass(status);

  const ownedByBacklog = owner && owner.owner === 'backlog';
  $('btn-st-start').disabled = status === 'running' || status === 'paused' || state.busy || Boolean(ownedByBacklog);
  $('btn-st-pause').disabled = status !== 'running' || state.busy;
  $('btn-st-resume').disabled = status !== 'paused' || state.busy || Boolean(ownedByBacklog);
  $('btn-st-stop').disabled = (status !== 'running' && status !== 'paused') || state.busy;

  // 「谁在负责上架」是服务端判定的互斥结果：界面照画，不自己猜；没有归属时复位，
  // 否则切到无归属的账号会一直挂着上一个账号的文案（P0-17）。
  $('st-owner').textContent = owner && owner.text ? owner.text : '—';

  const note = $('st-note');
  if (!view) {
    $('st-shelved').textContent = '0';
    $('st-need-view').textContent = '—';
    $('st-remaining').textContent = '0';
    $('st-skipped').textContent = '0';
    $('st-failed').textContent = '0';
    $('st-pending').textContent = '0';
    note.classList.add('hidden');
    return;
  }
  const p = view.progress || {};
  $('st-shelved').textContent = String(p.shelved || 0) + ' 件';
  $('st-need-view').textContent = String(p.need || 0) + ' 件';
  $('st-remaining').textContent = String(p.remaining || 0) + ' 件';
  $('st-skipped').textContent = String(p.skipped || 0) + ' 件';
  $('st-failed').textContent = String(p.failed || 0) + ' 件';
  $('st-pending').textContent = String(view.pending || 0) + ' 件';

  const bits = [];
  if (view.message) bits.push(view.message);
  if (p.text && p.text !== view.message) bits.push(p.text);
  if (view.keyword) bits.push('关键词「' + view.keyword + '」');
  if (view.pauseReasonText) bits.push('暂停原因：' + view.pauseReasonText);
  if (view.resumeHint) bits.push('恢复后从哪继续：' + view.resumeHint);
  if (bits.length) {
    note.textContent = bits.join('；');
    note.classList.remove('hidden');
  } else {
    note.classList.add('hidden');
  }
}

// P0-17：中控切号后要一次刷新「换车 / 备货 / 讲解」三块，不能只刷一半。
// 讲解文案是上一场留下的现场值，切号后先复位成「—」，再由新账号的状态覆写。
function renderLivePanels() {
  renderRebatch();
  renderStock();
  $('explaining-text').textContent = '正在讲解：—';
}

async function rebatchAction(path, okText, confirmText) {
  if (state.busy) { toast('上一个操作还没结束，请稍候'); return; }
  if (confirmText && !window.confirm(confirmText)) return;
  state.busy = true;
  renderRebatch();
  const reqAccount = liveAccount();
  try {
    const data = await livePost(path);
    if (state.data) {
      state.data.rebatch = state.data.rebatch || {};
      state.data.rebatch[reqAccount] = data;
    }
    if (reqAccount === liveAccount()) renderRebatch();
    toast(okText, 'ok');
    await loadLogs();
    void loadState(); // SSE 不可用时的兜底：任务卡片也能追平
  } catch (e) {
    toast(e.message, 'bad');
    if (reqAccount === liveAccount()) {
      const note = $('rb-note');
      note.textContent = e.message;
      note.classList.remove('hidden');
    }
  } finally {
    state.busy = false;
    renderRebatch();
  }
}

function startRebatch() {
  return rebatchAction('/api/rebatch/start', '整批换车已发起',
    '发起整批换车？\n\n它会先下车一批、再上等量的一批（都是真实的平台写操作，非幂等）。\n'
    + '固定商品不会下车；中途失败会停在真实中间态，不会自动补写。');
}

function pauseRebatch() { return rebatchAction('/api/rebatch/pause', '整批换车已暂停'); }
function resumeRebatch() { return rebatchAction('/api/rebatch/resume', '整批换车已继续'); }
function stopRebatch() { return rebatchAction('/api/rebatch/stop', '整批换车已停止'); }

async function stockAction(path, okText, confirmText) {
  if (state.busy) { toast('上一个操作还没结束，请稍候'); return; }
  if (confirmText && !window.confirm(confirmText)) return;
  state.busy = true;
  renderStock();
  const body = {};
  if (path.endsWith('/start') || path.endsWith('/resume')) {
    const kw = String($('st-keyword').value || '').trim();
    if (kw) body.keyword = kw;
    const need = Number($('st-need').value);
    if (Number.isFinite(need) && need > 0) body.need = need;
  }
  const reqAccount = liveAccount();
  try {
    const data = await livePost(path, body);
    if (state.data) {
      state.data.stock = state.data.stock || {};
      state.data.stock[reqAccount] = data;
      state.data.shelfOwner = state.data.shelfOwner || {};
      state.data.shelfOwner[reqAccount] = { accountId: reqAccount, owner: data.owner, text: data.ownerText };
    }
    if (reqAccount === liveAccount()) renderStock();
    toast(okText, 'ok');
    await loadLogs();
    void loadState(); // SSE 不可用时的兜底：任务卡片也能追平
  } catch (e) {
    toast(e.message, 'bad');
    if (reqAccount === liveAccount()) {
      const note = $('st-note');
      note.textContent = e.message;
      note.classList.remove('hidden');
    }
  } finally {
    state.busy = false;
    renderStock();
  }
}

function startStock() {
  return stockAction('/api/stock/start', '备货已开始',
    '开始备货？\n\n它会按关键词搜索新品并逐件加进推广货架（每件都是一次真实的平台写操作）。\n'
    + '与「自动补上架」互斥：它在跑时不能同时开自动补上架。');
}
function pauseStock() { return stockAction('/api/stock/pause', '备货已暂停'); }
function resumeStock() { return stockAction('/api/stock/resume', '备货已继续'); }
function stopStock() { return stockAction('/api/stock/stop', '备货已停止'); }
