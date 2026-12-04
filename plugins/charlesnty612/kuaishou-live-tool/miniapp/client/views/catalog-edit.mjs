async function addSelectedToLocal() {
  const reqAccount = catalog.account;
  if (state.busy) { toast('上一个操作还没结束，请稍候'); return; }
  const ids = [...catalog.picked];
  if (!ids.length) { toast('请先勾选要加入本地库的商品', 'bad'); return; }
  state.busy = true;
  $('btn-cat-add').disabled = true;
  try {
    const data = await api('/api/catalog/add-local', { method: 'POST', body: { accountId: reqAccount, ids } });
    const parts = ['已加入本地库 ' + data.added + ' 件'];
    if (data.skipped.length) parts.push('已在库跳过 ' + data.skipped.length + ' 件');
    if (data.zeroSales.length) parts.push('月销量为 0 跳过 ' + data.zeroSales.length + ' 件');
    if (data.missing.length) parts.push('不在本次结果中 ' + data.missing.length + ' 件');
    toast(parts.join('；'), data.added ? 'ok' : '');
    if (reqAccount !== catalog.account) return;
    catalog.picked.clear();
    $('cat-select-all').checked = false;
    catalog.view = data.catalog;
    catalog.results = data.search.items || catalog.results;
    renderCatalog();
  } catch (e) {
    toast(e.message, 'bad');
  } finally {
    state.busy = false;
    $('btn-cat-add').disabled = false;
  }
}

function renderImportResult(data) {
  const el = $('import-result');
  const lines = [];
  if (data.success && data.success.length) {
    lines.push('<li class="ok">成功 ' + data.success.length + ' 个：' + data.success.map(escapeHtml).join('、') + '</li>');
  }
  if (data.skipped && data.skipped.length) {
    lines.push('<li>已存在跳过 ' + data.skipped.length + ' 个：' + data.skipped.map(escapeHtml).join('、') + '</li>');
  }
  for (const f of data.failures || []) {
    lines.push('<li class="bad">' + escapeHtml(f.id) + '：' + escapeHtml(f.reason) + '</li>');
  }
  if (!lines.length) lines.push('<li class="muted">没有可导入的商品</li>');
  el.innerHTML = lines.join('');
  el.classList.remove('hidden');
}

async function importText(target) {
  const reqAccount = catalog.account;
  if (state.busy) { toast('上一个操作还没结束，请稍候'); return; }
  if (!catalog.account) { toast('请先扫码添加并选择一个账号', 'bad'); return; }
  const text = $('import-text').value.trim();
  if (!text) { toast('请先粘贴商品链接或 ID', 'bad'); return; }
  state.busy = true;
  const btn = target === 'fixed' ? $('btn-import-fixed') : $('btn-import-local');
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = '验证中…';
  $('import-status').textContent = '正在逐条验证（每条都要问一次平台，请稍候）…';
  try {
    const data = await api('/api/catalog/import', {
      method: 'POST', body: { accountId: reqAccount, text, target },
    });
    if (reqAccount !== catalog.account) return;
    if (data.stopped) { $('import-status').textContent = data.message || '已停止'; return; }
    $('import-status').textContent = data.summary;
    renderImportResult(data);
    catalog.view = data.catalog;
    renderCatalog();
    if (target === 'fixed' && data.full && data.full.length) {
      toast('固定区已满：' + data.full.length + ' 个未能写入，请先删除一些再导入', 'bad');
    }
  } catch (e) {
    if (reqAccount === catalog.account) $('import-status').textContent = '';
    toast(e.message, 'bad');
  } finally {
    state.busy = false;
    btn.disabled = false;
    btn.textContent = label;
  }
}

async function addFixedOne() {
  const reqAccount = catalog.account;
  if (state.busy) { toast('上一个操作还没结束，请稍候'); return; }
  const rid = $('fixed-id').value.trim();
  if (!rid) { toast('请输入商品 ID', 'bad'); return; }
  state.busy = true;
  $('btn-fixed-add').disabled = true;
  $('btn-fixed-add').textContent = '验证中…';
  try {
    const data = await api('/api/catalog/fixed/add', { method: 'POST', body: { accountId: reqAccount, relItemId: rid } });
    // P1-36：服务端「已停止」分支只回 { stopped, message }，没有 catalog。先判中止并提前返回：
    // 既不把整块商品库清空，也不清掉用户刚输入的 ID（下次重试还要用）。
    if (data.stopped) { toast(data.message || '已中止'); return; }
    toast(data.message, data.added ? 'ok' : '');
    if (reqAccount !== catalog.account) return;
    $('fixed-id').value = '';
    // 任何 ok 但缺 catalog 的形态都不许把现有视图抹成 undefined。
    if (data.catalog) catalog.view = data.catalog;
    renderCatalog();
  } catch (e) {
    toast(e.message, 'bad');
  } finally {
    state.busy = false;
    $('btn-fixed-add').disabled = false;
    $('btn-fixed-add').textContent = '添加固定商品';
  }
}

async function deleteFixedSelected() {
  const reqAccount = catalog.account;
  if (state.busy) { toast('上一个操作还没结束，请稍候'); return; }
  const ids = [...catalog.fixedPicked];
  if (!ids.length) { toast('请先勾选要删除的固定商品', 'bad'); return; }
  if (!window.confirm('从固定区删除 ' + ids.length + ' 个商品？\n\n只影响本机固定清单，不会改动线上小黄车。')) return;
  state.busy = true;
  try {
    const data = await api('/api/catalog/fixed/delete', { method: 'POST', body: { accountId: reqAccount, ids } });
    toast('已从固定区删除 ' + data.removed + ' 个');
    if (reqAccount !== catalog.account) return;
    catalog.fixedPicked.clear();
    catalog.view = data.catalog;
    renderCatalog();
  } catch (e) {
    toast(e.message, 'bad');
  } finally {
    state.busy = false;
  }
}

async function deleteLocalSelected() {
  const reqAccount = catalog.account;
  if (state.busy) { toast('上一个操作还没结束，请稍候'); return; }
  const rows = selectedLocalRows();
  if (!rows.length) { toast('请先勾选要删除的商品', 'bad'); return; }
  const preview = rows.slice(0, 3).map((r) => String(r.title || r.relItemId).slice(0, 20)).join('、');
  if (!window.confirm('从本地库删除选中的 ' + rows.length + ' 件商品？\n包含：' + preview + (rows.length > 3 ? ' 等' : '')
    + '\n\n此操作不可撤销。')) return;
  state.busy = true;
  try {
    const data = await api('/api/catalog/local/delete', {
      method: 'POST', body: { accountId: reqAccount, ids: rows.map((r) => r.relItemId) },
    });
    toast('已删除 ' + data.removed + ' 件');
    if (reqAccount !== catalog.account) return;
    catalog.localPicked.clear();
    catalog.view = data.catalog;
    renderCatalog();
  } catch (e) {
    toast(e.message, 'bad');
  } finally {
    state.busy = false;
  }
}

async function clearLocal() {
  const reqAccount = catalog.account;
  if (state.busy) { toast('上一个操作还没结束，请稍候'); return; }
  const total = (catalog.view && catalog.view.counts && catalog.view.counts.local) || 0;
  if (!total) { toast('本地库已为空'); return; }
  // 二次确认：先问一次总量，再要求明确输入确认，避免"手滑双击"清空几百件商品。
  if (!window.confirm('清空本地库会删除全部 ' + total + ' 件商品。\n\n此操作不可撤销，确定继续？')) return;
  if (!window.confirm('再确认一次：真的要清空这 ' + total + ' 件本地商品吗？')) return;
  state.busy = true;
  try {
    const data = await api('/api/catalog/local/clear', {
      method: 'POST', body: { accountId: reqAccount, confirm: true },
    });
    toast('已清空本地库 ' + data.removed + ' 件', 'ok');
    if (reqAccount !== catalog.account) return;
    catalog.localPicked.clear();
    catalog.view = data.catalog;
    renderCatalog();
    await loadCatalog();
  } catch (e) {
    toast(e.message, 'bad');
  } finally {
    state.busy = false;
  }
}

async function retryAuth() {
  const reqAccount = catalog.account;
  if (state.busy) { toast('上一个操作还没结束，请稍候'); return; }
  const picked = selectedLocalRows().filter((it) => shelfOf(it) === 'auth');
  if (!picked.length) { toast('请先勾选「待手动授权」的商品行', 'bad'); return; }
  state.busy = true;
  try {
    const data = await api('/api/catalog/retry-auth', {
      method: 'POST', body: { accountId: reqAccount, ids: picked.map((r) => r.relItemId) },
    });
    if (reqAccount !== catalog.account) return;
    catalog.view = data.catalog;
    catalog.localPicked.clear();
    renderCatalog();
    const note = $('retry-note');
    note.textContent = data.message;
    note.classList.remove('hidden');
  } catch (e) {
    toast(e.message, 'bad');
  } finally {
    state.busy = false;
  }
}

async function markAuth() {
  const reqAccount = catalog.account;
  if (state.busy) { toast('上一个操作还没结束，请稍候'); return; }
  const picked = selectedLocalRows();
  if (!picked.length) { toast('请先勾选商品', 'bad'); return; }
  state.busy = true;
  try {
    const data = await api('/api/catalog/mark-auth', {
      method: 'POST', body: { accountId: reqAccount, ids: picked.map((r) => r.relItemId) },
    });
    toast(data.message, 'ok');
    if (reqAccount !== catalog.account) return;
    catalog.view = data.catalog;
    catalog.localPicked.clear();
    renderCatalog();
  } catch (e) {
    toast(e.message, 'bad');
  } finally {
    state.busy = false;
  }
}

function fillSelect(el, items, { valueKey, labelKey, selected }) {
  el.innerHTML = items.map((it) => '<option value="' + escapeHtml(it[valueKey]) + '">'
    + escapeHtml(it[labelKey]) + '</option>').join('');
  if (selected !== undefined) el.value = selected;
}

function buildCatalogControls() {
  // 类目/排序/本地排序/属性都由服务端常量下发（页面不自己抄一份，避免与协议漂移）。
  //
  // 只建一次：这些下拉的值是用户选的条件，而状态推送（账号校验、任务起停）会反复
  // 触发重渲染；每次都重建会把用户刚选的类目/排序打回第一项，看起来像"选了没用"。
  const meta = state.data && state.data.catalogMeta;
  if (!meta) return;
  const box = $('cat-tags');
  if (box.dataset.filled) return;
  fillSelect($('cat-category'), meta.categories || [], { valueKey: 'name', labelKey: 'name' });
  fillSelect($('cat-sort'), meta.sorts || [], { valueKey: 'label', labelKey: 'label' });
  fillSelect($('cat-local-sort'), meta.localSorts || [], { valueKey: 'value', labelKey: 'label' });
  box.innerHTML = (meta.tags || []).map((t) => '<label class="chk"><input type="checkbox" value="'
    + escapeHtml(t.name) + '" /> ' + escapeHtml(t.name) + '</label>').join('');
  box.dataset.filled = '1';
  $('cat-sold-min').value = String(meta.minSold || 1);
}
