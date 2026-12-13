// ---------------------------------------------------------------------------
// 选品：账号选择、结果表、入库、导入、固定区、本地库
// ---------------------------------------------------------------------------

function renderCatalogAccounts(data) {
  const sel = $('cat-account');
  const localSel = $('local-account');
  const accounts = data.accounts || [];
  const prev = catalog.account || sel.value || '';
  if (!accounts.length) {
    const emptyOpt = '<option value="">（先扫码添加账号）</option>';
    sel.innerHTML = emptyOpt;
    sel.value = '';
    if (localSel) { localSel.innerHTML = emptyOpt; localSel.value = ''; }
    catalog.account = '';
    syncCrossPageUi();
    return;
  }
  const opts = accounts.map((a) => '<option value="' + escapeHtml(a.id) + '">'
    + escapeHtml(a.nickname || a.label) + (a.status === 'online' ? '' : '（' + escapeHtml(STATUS_TEXT[a.status] || a.status) + '）')
    + '</option>').join('');
  sel.innerHTML = opts;
  const pick = accounts.some((a) => a.id === prev) ? prev : accounts[0].id;
  sel.value = pick;
  if (localSel) { localSel.innerHTML = opts; localSel.value = pick; }
  catalog.account = pick;
  syncCrossPageUi();
}

const shelfOf = (row) => (Number(row.authBlocked) > 0 ? 'auth' : (Number(row.shelvedAt) > 0 ? 'on' : 'pending'));

function localRowsFiltered() {
  const rows = (catalog.view && catalog.view.local) || [];
  const tier = $('local-filter').value || 'all';
  const needle = $('local-keyword').value.trim().toLowerCase();
  return rows.filter((row) => {
    if (tier === 'pending' && shelfOf(row) !== 'pending') return false;
    if (tier === 'auth' && shelfOf(row) !== 'auth') return false;
    if (!needle) return true;
    return String(row.title || '').toLowerCase().includes(needle)
      || String(row.relItemId || '').includes(needle);
  });
}

function renderResults() {
  const body = $('cat-result-body');
  const table = $('cat-result-table');
  const empty = $('cat-result-empty');
  const rows = catalog.results || [];
  if (!rows.length) {
    table.classList.add('hidden');
    empty.classList.remove('hidden');
    body.innerHTML = '';
    $('cat-tip').textContent = '';
    return;
  }
  empty.classList.add('hidden');
  table.classList.remove('hidden');
  body.innerHTML = rows.map((it) => {
    const checked = catalog.picked.has(String(it.relItemId)) ? ' checked' : '';
    const status = it.inLibrary ? '<span class="tag tag-ok">已在库</span>'
      : (it.isAdded ? '<span class="tag">已加购</span>' : '<span class="tag tag-muted">可加购</span>');
    return '<tr>'
      + '<td><input type="checkbox" data-pick="result" value="' + escapeHtml(it.relItemId) + '"' + checked + ' /></td>'
      + '<td class="ellipsis" title="' + escapeHtml(it.title) + '">' + escapeHtml(it.title) + '</td>'
      + '<td class="mono">' + escapeHtml(it.price || '—') + '</td>'
      + '<td class="mono">' + escapeHtml(it.commissionRate || '—') + '</td>'
      + '<td class="mono">' + escapeHtml(it.soldCount || '—') + '</td>'
      + '<td class="ellipsis">' + escapeHtml(it.seller || '—') + '</td>'
      + '<td>' + status + '</td>'
      + '</tr>';
  }).join('');
  $('cat-tip').textContent = '共 ' + rows.length + ' 条，已勾选 ' + catalog.picked.size + ' 条';
}

function renderFixed() {
  const rows = (catalog.view && catalog.view.fixed) || [];
  const body = $('fixed-body');
  const table = $('fixed-table');
  const empty = $('fixed-empty');
  const limits = (catalog.view && catalog.view.limits) || { fixedMax: 150 };
  $('fixed-meta').textContent = rows.length + ' / ' + limits.fixedMax + '（上限）';
  if (!rows.length) {
    table.classList.add('hidden');
    empty.classList.remove('hidden');
    body.innerHTML = '';
    return;
  }
  empty.classList.add('hidden');
  table.classList.remove('hidden');
  body.innerHTML = rows.map((it) => {
    const checked = catalog.fixedPicked.has(String(it.relItemId)) ? ' checked' : '';
    return '<tr>'
      + '<td><input type="checkbox" data-pick="fixed" value="' + escapeHtml(it.relItemId) + '"' + checked + ' /></td>'
      + '<td class="ellipsis">' + escapeHtml(it.title || '—') + '</td>'
      + '<td class="mono">' + escapeHtml(it.price || '—') + '</td>'
      + '<td class="mono">' + escapeHtml(it.relItemId) + '</td>'
      + '</tr>';
  }).join('');
}

// 货架状态展示：在旧三档（待上货架 / 已上货架 / 待手动授权）之上补一档「待确认」。
// 这一档不是"新增状态"，而是把「平台没给明确结果」如实显示出来——以前它会被
// 混进"待上货架"，用户会以为是自己没点过，于是再点一次，而那就是一次多余的写。
function shelfLabel(it) {
  if (it.shelfState === 'unknown') return '待确认（未重发）';
  if (it.shelfState === 'failure' && Number(it.shelfFails) >= 3) return '多次失败';
  return SHELF_TEXT[shelfOf(it)];
}

function shelfTagClass(it) {
  if (it.shelfState === 'unknown') return 'tag-warn';
  if (it.shelfState === 'failure') return 'tag-bad';
  const s = shelfOf(it);
  return s === 'auth' ? 'tag-warn' : (s === 'on' ? 'tag-ok' : 'tag-muted');
}

function renderLocal() {
  const view = catalog.view;
  const rows = localRowsFiltered();
  const body = $('local-body');
  const table = $('local-table');
  const empty = $('local-empty');
  const counts = (view && view.counts) || { local: 0, authBlocked: 0 };
  $('local-meta').textContent = '共 ' + counts.local + ' 件 · 待手动授权 ' + counts.authBlocked + ' 件'
    + (rows.length !== counts.local ? ' · 当前显示 ' + rows.length + ' 件' : '');
  if (!rows.length) {
    table.classList.add('hidden');
    empty.classList.remove('hidden');
    body.innerHTML = '';
    syncRetryButton();
    return;
  }
  empty.classList.add('hidden');
  table.classList.remove('hidden');
  body.innerHTML = rows.map((it) => {
    const checked = catalog.localPicked.has(String(it.relItemId)) ? ' checked' : '';
    const shelf = shelfOf(it);
    return '<tr>'
      + '<td><input type="checkbox" data-pick="local" value="' + escapeHtml(it.relItemId) + '"' + checked + ' /></td>'
      + '<td class="ellipsis" title="' + escapeHtml(it.title) + '">' + escapeHtml(it.title || '—') + '</td>'
      + '<td class="mono">' + escapeHtml(it.price || '—') + '</td>'
      + '<td class="mono">' + escapeHtml(it.commissionRate || '—') + '</td>'
      + '<td class="mono">' + escapeHtml(it.soldCount || '—') + '</td>'
      + '<td>' + escapeHtml(it.addedFrom === 'link' ? '链接导入' : (it.addedFrom === 'fixed' ? '固定区' : '搜索入库')) + '</td>'
      + '<td><span class="tag ' + shelfTagClass(it) + '">' + shelfLabel(it) + '</span></td>'
      + '<td>' + (Number(it.cartAddedAt) > 0
        ? '<span class="tag tag-ok" title="' + escapeHtml(fmtTime(it.cartAddedAt)) + '">已上过车</span>'
        : '<span class="muted">—</span>') + '</td>'
      + '<td class="mono">' + escapeHtml(it.relItemId) + '</td>'
      + '</tr>';
  }).join('');
  syncRetryButton();
}

function selectedLocalRows() {
  const rows = (catalog.view && catalog.view.local) || [];
  return rows.filter((it) => catalog.localPicked.has(String(it.relItemId)));
}

function syncRetryButton() {
  const btn = $('btn-local-retry');
  const picked = selectedLocalRows();
  const authCount = picked.filter((it) => shelfOf(it) === 'auth').length;
  btn.disabled = authCount === 0;
  btn.title = authCount
    ? '把选中的 ' + authCount + ' 个「待手动授权」商品放回待上架队列（不会上架）'
    : '先勾选「待手动授权」的商品行';
  $('btn-local-del').disabled = picked.length === 0;
  syncCrossPageUi();
}

function switchCatalogAccount(nextAccount) {
  catalog.account = nextAccount;
  if ($('cat-account')) $('cat-account').value = nextAccount;
  if ($('local-account')) $('local-account').value = nextAccount;
  catalog.picked.clear();
  catalog.localPicked.clear();
  catalog.fixedPicked.clear();
  catalog.params = null;
  catalog.results = [];
  catalog.searchedKeyword = '';
  $('cat-status').textContent = '';
  $('cat-keyword').value = '';
  $('cat-tip').textContent = '';
  resetCatalogSwitch();
  syncCrossPageUi();
  void loadCatalog();
}

function renderCatalog() {
  renderResults();
  renderFixed();
  renderLocal();
}

// P1-37：切号时把上一个账号留在页面上的残留一起清掉——全选框、导入结果、重试提示。
// 只清「属于上一个账号的操作现场」，不动关键词与筛选条件（那是全局输入）。
function resetCatalogSwitch() {
  $('cat-select-all').checked = false;
  $('import-status').textContent = '';
  $('import-result').innerHTML = '';
  $('import-result').classList.add('hidden');
  $('retry-note').textContent = '';
  $('retry-note').classList.add('hidden');
}

async function loadCatalog() {
  if (!catalog.account) {
    catalog.view = null;
    catalog.results = [];
    renderCatalog();
    return;
  }
  // P1-37：记下发起请求时的账号；切号后到得晚的响应直接丢弃，不许覆盖新账号的视图。
  const reqAccount = catalog.account;
  try {
    const data = await api('/api/catalog?account=' + encodeURIComponent(reqAccount));
    if (reqAccount !== catalog.account) return;
    catalog.view = data;
    const search = data.search || {};
    catalog.results = search.items || [];
    catalog.hasMore = Boolean(search.hasMore);
    catalog.cursor = Number(search.nextCursor) || 0;
    if (search.keyword) {
      $('cat-keyword').value = search.keyword;
      catalog.searchedKeyword = search.keyword;
      // 只在状态行还空着时补一句"上次搜索"，否则会把搜索刚写下的
      // 「已抓 N 页 / 还有更多 / 平台返回分类」这些信息覆盖掉——那几句是判断
      // "到底了还是接口异常"的唯一线索。
      if (!$('cat-status').textContent.trim()) {
        $('cat-status').textContent = '上次搜索「' + search.keyword + '」：' + (search.total || 0) + ' 条'
          + (search.hasMore ? '（还有更多）' : '（已到底）');
      }
    }
    $('btn-cat-more').disabled = !catalog.hasMore;
    renderCatalog();
  } catch (e) {
    toast('读取本地库失败：' + e.message, 'bad');
  }
}

function readSearchParams() {
  const tags = [...document.querySelectorAll('#cat-tags input[type=checkbox]:checked')].map((el) => el.value);
  const num = (id) => {
    const v = $(id).value.trim();
    return v === '' ? null : Number(v);
  };
  return {
    accountId: catalog.account,
    keyword: $('cat-keyword').value.trim(),
    category: $('cat-category').value,
    sort: $('cat-sort').value,
    tags,
    priceMin: num('cat-price-min'), priceMax: num('cat-price-max'),
    commissionMin: num('cat-comm-min'), commissionMax: num('cat-comm-max'),
    soldMin: num('cat-sold-min'),
  };
}

async function doSearch({ more = false } = {}) {
  if (state.busy) { toast('上一个操作还没结束，请稍候'); return; }
  if (!catalog.account) { toast('请先扫码添加并选择一个账号', 'bad'); return; }
  const params = more && catalog.params ? catalog.params : readSearchParams();
  if (!params.keyword) { toast('请输入搜索关键词', 'bad'); return; }
  // P1-37：搜索结果同样绑定发起时的账号，切号后旧响应只能丢。
  const reqAccount = params.accountId;
  state.busy = true;
  $('btn-cat-search').disabled = true;
  $('btn-cat-search').textContent = more ? '加载中…' : '搜索中…';
  $('cat-status').textContent = more ? '正在从上次位置继续抓取…' : '正在搜索…（最多翻 5 页）';
  try {
    const data = await api('/api/catalog/search', {
      method: 'POST',
      body: { ...params, pcursor: more ? catalog.cursor : 0 },
    });
    if (data.stopped) {
      // P2-12：中止不是「完成」，状态行必须换掉「正在搜索…」，否则会一直挂着。
      $('cat-status').textContent = data.message || '已停止搜索';
      toast(data.message || '已停止搜索');
      return;
    }
    if (reqAccount !== catalog.account) return;
    catalog.params = params;
    catalog.searchedKeyword = params.keyword;
    catalog.results = data.items || [];
    catalog.hasMore = Boolean(data.hasMore);
    catalog.cursor = Number(data.nextCursor) || 0;
    catalog.picked.clear();
    $('cat-select-all').checked = false;
    $('btn-cat-more').disabled = !catalog.hasMore;
    const pages = data.fetchedPages || 0;
    const note = data.note ? '（' + data.note + '）' : '';
    $('cat-status').textContent = '搜索完成：' + catalog.results.length + ' 条 · 已抓 ' + pages + ' 页'
      + (data.hasMore ? ' · 还有更多可加载' : ' · 已到底') + note;
    renderResults();
    await loadCatalog();
  } catch (e) {
    $('cat-status').textContent = '';
    toast(e.message, 'bad');
  } finally {
    state.busy = false;
    $('btn-cat-search').disabled = false;
    $('btn-cat-search').textContent = '搜索';
  }
}

async function doRefine() {
  if (state.busy) { toast('上一个操作还没结束，请稍候'); return; }
  if (!catalog.account) { toast('请先选择账号', 'bad'); return; }
  if (!catalog.searchedKeyword) { toast('还没有搜索结果，请先搜索', 'bad'); return; }
  const p = readSearchParams();
  // P1-37：本地筛选也用同一道账号闸，避免切号后把旧账号的筛选结果写进新账号。
  const reqAccount = catalog.account;
  state.busy = true;
  try {
    const data = await api('/api/catalog/refine', {
      method: 'POST',
      body: {
        accountId: catalog.account, sortBy: $('cat-local-sort').value,
        filters: {
          priceMin: p.priceMin, priceMax: p.priceMax,
          commissionMin: p.commissionMin, commissionMax: p.commissionMax,
          soldMin: p.soldMin,
        },
      },
    });
    if (reqAccount !== catalog.account) return;
    catalog.results = Array.isArray(data.items) ? data.items : [];
    catalog.picked.clear();
    catalog.cursor = 0;
    catalog.hasMore = false;
    catalog.params = null;
    $('cat-select-all').checked = false;
    $('btn-cat-more').disabled = true;
    renderResults();
    $('cat-status').textContent = '本地筛选：' + (data.shown || 0) + '/' + (data.total || 0)
      + ' 条符合条件（基于已抓取结果，如需按新条件向平台重新搜索请点「搜索」）';
  } catch (e) {
    toast(e.message, 'bad');
  } finally {
    state.busy = false;
  }
}
