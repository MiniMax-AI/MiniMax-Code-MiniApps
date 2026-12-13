// ---------------------------------------------------------------------------
// 直播中控：货架 → 小车 → 讲解 → 读车与成交（C8–C12）
//
// 界面的职责只有一个：把服务端的三态**原样**显示出来，不做"看起来更好"的加工。
// 特别是「待确认」不能被画成失败，也不能给一个「重试」按钮——再点一次就是一次
// 真实的写请求，而用户此时并不知道平台到底成功没有。
// ---------------------------------------------------------------------------
const live = {
  account: '',
  cart: null,        // 最近一次读车结果
  cartPicked: new Set(),
  shelfRows: [],
};

const SHELF_STATE_LABEL = {
  success: '已上货架',
  failure: '上货架失败',
  unknown: '待确认（未重发）',
};

const CART_OUTCOME_LABEL = {
  ok: '已完成',
  failed: '平台拒绝',
  unknown: '结果未知（已只读回查，未重发）',
};

function liveAccount() {
  return live.account || catalog.account || '';
}

// 选品（本地库）与中控（车况）必须指向同一个账号：本地库里挑出来的商品是按
// A 账号搜出来的，把它挂到 B 账号的车上就是跨账号写，且会把 B 的视图污染掉。
// 不一致时直接拒绝写并给出可执行提示，不静默切账号。
function ensureSameCatalogLiveAccount() {
  if (catalog.account && liveAccount() && catalog.account !== liveAccount()) {
    toast('选品账号与中控账号不一致，请先将两处切换到同一账号后再操作', 'bad');
    return false;
  }
  return true;
}

function renderLiveAccounts(data) {
  const sel = $('live-account');
  const accounts = data.accounts || [];
  const prev = sel.value || live.account || '';
  sel.innerHTML = accounts.map((a) => '<option value="' + escapeHtml(a.id) + '">'
    + escapeHtml(a.nickname || a.label) + '</option>').join('')
    || '<option value="">（先扫码添加账号）</option>';
  const keep = accounts.some((a) => a.id === prev) ? prev : (accounts[0] ? accounts[0].id : '');
  sel.value = keep;
  live.account = keep;
  syncCrossPageUi();
}

function renderLive(data) {
  const view = (data.live || {})[liveAccount()] || {};
  const st = $('live-state');
  if (view.liveStreamId) {
    st.textContent = '已就绪 ' + (view.liveStreamIdMasked || '');
    st.className = 'pill pill-ok';
    $('live-meta').textContent = '本场直播间已定位（' + fmtTime(view.detectedAt) + '）';
  } else {
    st.textContent = '未探测';
    st.className = 'pill pill-wait';
    $('live-meta').textContent = '写车/讲解前需要先探测到直播间';
  }
  if (view.snapshotInvalid) {
    const note = $('live-note');
    note.textContent = '已连续 ' + view.snapshotStaleCount + ' 轮写车都撞「快照已过期」：'
      + '这通常说明直播间或登录态已经变了，请重新探测直播间或重新扫码。';
    note.classList.remove('hidden');
  } else {
    $('live-note').classList.add('hidden');
  }
  syncCrossPageUi();
}

function renderShelfRows() {
  const box = $('shelf-rows');
  if (!live.shelfRows.length) {
    box.classList.add('hidden');
    box.innerHTML = '';
    return;
  }
  box.classList.remove('hidden');
  box.innerHTML = live.shelfRows.map((r) => {
    const cls = r.state === 'success' ? 'tag-ok' : (r.state === 'unknown' ? 'tag-warn' : 'tag-bad');
    return '<li><span class="' + cls + '">' + escapeHtml(SHELF_STATE_LABEL[r.state] || r.state) + '</span>'
      + ' ' + escapeHtml(r.title || r.relItemId) + ' <span class="mono muted">' + escapeHtml(r.relItemId) + '</span>'
      + (r.detail ? '<div class="small muted">' + escapeHtml(r.detail) + '</div>' : '')
      + (r.remind ? '<div class="small muted">平台提示：' + escapeHtml(r.remind) + '</div>' : '')
      + '</li>';
  }).join('');
}

// 读车后裁掉已不在车上的勾选：勾选集合只能来自「当前车况 + 本地库」，
// 平台侧把某件撤下后本地还留着，再点下车就会把不存在的商品发给平台。
function pruneCartPicked(items) {
  const onCart = new Set((Array.isArray(items) ? items : []).map((it) => String(it.relItemId)));
  for (const id of [...live.cartPicked]) {
    if (!onCart.has(id)) live.cartPicked.delete(id);
  }
}

function renderCart() {
  const body = $('cart-body');
  const table = $('cart-table');
  const empty = $('cart-empty');
  const data = live.cart;
  if (!data || !data.ok) {
    table?.classList.add('hidden');
    empty?.classList.remove('hidden');
    if (!data) { $('cart-meta').textContent = '未读取'; return; }
    $('cart-meta').textContent = '读车失败：' + (data.reason || '未知原因');
    $('cart-meta').className = 'muted small tag-bad';
    return;
  }
  const items = data.items || [];
  pruneCartPicked(items);
  $('cart-meta').textContent = '车上 ' + items.length + ' 件'
    + (data.unknownSales ? ' · ' + data.unknownSales + ' 件成交读不到（已保留）' : '')
    + (data.dupCount ? ' · 平台返回了 ' + data.dupCount + ' 张重复卡片（已去重）' : '');
  $('cart-meta').className = 'muted small';
  if (!items.length) {
    table.classList.add('hidden');
    empty.classList.remove('hidden');
    body.innerHTML = '';
    return;
  }
  empty.classList.add('hidden');
  table.classList.remove('hidden');
  body.innerHTML = items.map((it) => {
    const picked = live.cartPicked.has(String(it.relItemId));
    const sold = it.sold === null ? '<span class="tag-warn">读不到</span>' : String(it.sold);
    return '<tr>'
      + '<td><input type="checkbox" data-cart-pick="' + escapeHtml(it.relItemId) + '"' + (picked ? ' checked' : '') + ' /></td>'
      + '<td>' + (escapeHtml(it.title) || '<span class="muted">（本地库没有这件）</span>') + '</td>'
      + '<td class="mono">' + escapeHtml(it.relItemId) + '</td>'
      + '<td class="mono">' + sold + '</td>'
      + '<td>' + (it.fixed ? '<span class="tag-ok">固定</span>' : '—') + '</td>'
      + '<td>' + (it.inLibrary ? '是' : '<span class="muted">否</span>') + '</td>'
      + '</tr>';
  }).join('');
}

async function livePost(path, body) {
  return api(path, { method: 'POST', body: Object.assign({ accountId: liveAccount() }, body || {}) });
}

async function probeLive() {
  if (state.busy) { toast('上一个操作还没结束，请稍候'); return; }
  state.busy = true;
  try {
    const data = await livePost('/api/live/probe');
    toast('已定位直播间 ' + (data.liveStreamIdMasked || ''), 'ok');
    $('live-note').classList.add('hidden');
    await loadState();
  } catch (e) {
    toast('探测失败：' + e.message, 'bad');
    const note = $('live-note');
    note.textContent = e.message;
    note.classList.remove('hidden');
  } finally {
    state.busy = false;
  }
}

async function clearLive() {
  if (state.busy) { toast('上一个操作还没结束，请稍候'); return; }
  state.busy = true;
  try {
    await livePost('/api/live/clear');
    toast('已清掉本场直播间与快照计数');
    live.cart = null;
    renderCart();
    await loadState();
  } catch (e) { toast(e.message, 'bad'); } finally { state.busy = false; }
}

async function shelveSelected() {
  if (state.busy) { toast('上一个操作还没结束，请稍候'); return; }
  const picked = selectedLocalRows();
  if (!picked.length) { toast('请先在本地库勾选要上架的商品', 'bad'); return; }
  if (!ensureSameCatalogLiveAccount()) return;
  state.busy = true;
  try {
    const data = await livePost('/api/cart/shelve', { ids: picked.map((r) => r.relItemId) });
    live.shelfRows = data.rows || [];
    renderShelfRows();
    $('shelf-summary').textContent = data.message;
    const kind = data.unknown ? 'bad' : (data.failed ? 'bad' : 'ok');
    toast(data.message, kind);
    // 只回写属于当前本地库账号的快照：别人的视图覆上来就是跨账号污染。
    if (data.catalog && (!data.accountId || data.accountId === catalog.account)) {
      catalog.view = data.catalog;
      renderCatalog();
    }
    await loadLogs();
  } catch (e) { toast('上架失败：' + e.message, 'bad'); } finally { state.busy = false; }
}

// 读车本身不改状态、不占 busy 锁：手动点「读车」由 readCartNow 包一层锁，
// 写车后的自动刷新直接调它，否则会被外层写操作的 busy 挡住（P1-6）。
async function fetchCart() {
  const data = await api('/api/cart?account=' + encodeURIComponent(liveAccount()));
  live.cart = data;
  renderCart();
  if (!data.ok) toast('读车失败：' + (data.reason || ''), 'bad');
}

async function readCartNow() {
  if (state.busy) { toast('上一个操作还没结束，请稍候'); return; }
  state.busy = true;
  try {
    await fetchCart();
  } catch (e) { toast('读车失败：' + e.message, 'bad'); } finally { state.busy = false; }
}

async function addPickToCart() {
  if (state.busy) { toast('上一个操作还没结束，请稍候'); return; }
  const picked = selectedLocalRows();
  if (!picked.length) { toast('请先在本地库勾选要上车的商品', 'bad'); return; }
  if (!ensureSameCatalogLiveAccount()) return;
  const stack = window.confirm('把选中的 ' + picked.length + ' 件商品挂到小黄车？\n\n这是对平台真实状态的修改，'
    + '上车是不可撤销的写操作：如果平台没有确认，只会做一次只读回查，不会自动重发写请求。');
  if (!stack) return;
  state.busy = true;
  try {
    const data = await livePost('/api/cart/add', { ids: picked.map((r) => r.relItemId) });
    const note = $('cart-note');
    note.textContent = data.message + '（' + (CART_OUTCOME_LABEL[data.outcome] || data.outcome) + '）';
    note.classList.remove('hidden');
    toast(data.message, data.outcome === 'ok' ? 'ok' : 'bad');
    if (data.ids) {
      live.cart = Object.assign({}, live.cart || {}, { ok: true, items: (live.cart && live.cart.items) || [] });
    }
    await fetchCart();
    await loadState();
    await loadLogs();
  } catch (e) { toast('上车失败：' + e.message, 'bad'); } finally { state.busy = false; }
}

function pickedCartIds() {
  return [...live.cartPicked];
}

async function removePickFromCart() {
  if (state.busy) { toast('上一个操作还没结束，请稍候'); return; }
  const ids = pickedCartIds();
  if (!ids.length) { toast('请先勾选车上的商品', 'bad'); return; }
  const okDel = window.confirm('把选中的 ' + ids.length + ' 件商品从小黄车取下？\n\n这会改变平台上的真实车况。');
  if (!okDel) return;
  state.busy = true;
  try {
    const data = await livePost('/api/cart/remove', { ids });
    const note = $('cart-note');
    note.textContent = data.message + '（' + (CART_OUTCOME_LABEL[data.outcome] || data.outcome) + '）';
    note.classList.remove('hidden');
    toast(data.message, data.outcome === 'ok' ? 'ok' : 'bad');
    live.cartPicked.clear();
    await fetchCart();
    await loadLogs();
  } catch (e) { toast('下车失败：' + e.message, 'bad'); } finally { state.busy = false; }
}

async function explainPick() {
  if (state.busy) { toast('上一个操作还没结束，请稍候'); return; }
  const ids = pickedCartIds();
  if (!ids.length) { toast('请先勾选车上要讲解的商品', 'bad'); return; }
  if (ids.length > 1) { toast('一次只讲解一件，请只勾选一件', 'bad'); return; }
  state.busy = true;
  try {
    const data = await livePost('/api/cart/explain', { relItemId: ids[0] });
    const note = $('cart-note');
    note.textContent = data.text;
    note.classList.remove('hidden');
    toast(data.text, data.ok ? 'ok' : 'bad');
    $('explaining-text').textContent = '正在讲解：' + (data.ok ? ids[0] : '—');
    await loadState();
    await loadLogs();
  } catch (e) { toast('讲解失败：' + e.message, 'bad'); } finally { state.busy = false; }
}

async function readExplaining() {
  if (state.busy) { toast('上一个操作还没结束，请稍候'); return; }
  state.busy = true;
  try {
    const data = await livePost('/api/cart/explaining');
    $('explaining-text').textContent = '正在讲解：'
      + (data.itemId ? (data.itemId + (data.title ? '（' + data.title + '）' : '')) : '没有商品在讲解');
    toast(data.itemId ? '当前讲解 ' + data.itemId : '当前没有商品在讲解');
  } catch (e) { toast('读取失败：' + e.message, 'bad'); } finally { state.busy = false; }
}

async function settleCart(dryRun) {
  if (state.busy) { toast('上一个操作还没结束，请稍候'); return; }
  if (!dryRun) {
    const okRun = window.confirm('执行结算会做两件真实的写操作：\n'
      + '· 把已有成交的商品升级为固定；\n'
      + '· 把「确凿 0 成交」的非固定商品从小黄车取下。\n\n'
      + '读不到车的一律跳过（不清车）。确定执行？');
    if (!okRun) return;
  }
  state.busy = true;
  try {
    const data = await livePost('/api/cart/settle', { dryRun });
    const note = $('cart-note');
    note.textContent = data.message
      + (data.plan ? '（升级 ' + data.plan.upgrade.length + ' / 清车 ' + data.plan.remove.length
        + ' / 成交读不到 ' + data.plan.unknown.length
        + (data.plan.exempt && data.plan.exempt.length ? ' / 豁免 ' + data.plan.exempt.length : '') + '）' : '');
    note.classList.remove('hidden');
    toast(data.message, (data.skipped || dryRun) ? '' : 'ok');
    if (!dryRun) await fetchCart();
    await loadState();
    await loadLogs();
  } catch (e) { toast('结算失败：' + e.message, 'bad'); } finally { state.busy = false; }
}

