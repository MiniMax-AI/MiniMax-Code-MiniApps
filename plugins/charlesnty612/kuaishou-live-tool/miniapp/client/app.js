function bind() {
  $('btn-refresh').addEventListener('click', async () => { await loadState(); await loadCatalog(); await loadLogs(); });
  $('btn-scan').addEventListener('click', () => { void startAuthorize(''); });
  $('btn-auth-cancel').addEventListener('click', () => { void cancelAuthorize(); });
  $('btn-check-all').addEventListener('click', () => { void checkAll(); });
  $('btn-log-refresh').addEventListener('click', () => { void loadLogs(); });
  $('btn-log-export').addEventListener('click', () => { void exportLogFile(); });
  $('btn-log-view').addEventListener('click', () => { void viewLogFile(); });
  $('btn-log-view-close').addEventListener('click', () => { closeLogView(); });
  $('log-account').addEventListener('change', () => { void loadLogs(); });
  $('btn-cookie-import').addEventListener('click', () => { openCookieImport(); });
  $('btn-cookie-import-cancel').addEventListener('click', () => { closeCookieImport(); });
  $('btn-cookie-import-run').addEventListener('click', () => { void importCookieFromText(); });
  $('cookie-file').addEventListener('change', async (ev) => {
    const file = ev.target.files && ev.target.files[0];
    if (!file) return;
    $('cookie-file-name').textContent = file.name;
    $('cookie-text').value = await file.text();
    $('cookie-import-status').textContent = '已读取文件，请点「确认导入」。';
  });

  $('accounts-body').addEventListener('click', (ev) => {
    const btn = ev.target.closest('button[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    const id = btn.dataset.id;
    if (act === 'check') void checkAccount(id);
    else if (act === 'round') void startRound(id);
    else if (act === 'scan') void startAuthorize(id);
    else if (act === 'cps') void openBackend(id, 'cps');
    else if (act === 'zs') void openBackend(id, 'zs');
    else if (act === 'remove') void removeAccount(id);
  });

  // 选品
  $('cat-account').addEventListener('change', () => { switchCatalogAccount($('cat-account').value); });
  $('local-account').addEventListener('change', () => { switchCatalogAccount($('local-account').value); });
  $('btn-cat-search').addEventListener('click', () => { void doSearch({}); });
  $('btn-cat-more').addEventListener('click', () => { void doSearch({ more: true }); });
  $('btn-cat-refine').addEventListener('click', () => { void doRefine(); });
  $('btn-cat-add').addEventListener('click', () => { void addSelectedToLocal(); });
  $('cat-select-all').addEventListener('change', (ev) => {
    const on = ev.target.checked;
    catalog.picked.clear();
    for (const it of catalog.results) {
      if (on) catalog.picked.add(String(it.relItemId));
      else catalog.picked.delete(String(it.relItemId));
    }
    renderResults();
  });
  $('cat-result-body').addEventListener('change', onPickChange);
  $('cat-keyword').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') void doSearch({}); });

  $('btn-import-local').addEventListener('click', () => { void importText('local'); });
  $('btn-import-fixed').addEventListener('click', () => { void importText('fixed'); });

  $('btn-fixed-add').addEventListener('click', () => { void addFixedOne(); });
  $('btn-fixed-del').addEventListener('click', () => { void deleteFixedSelected(); });
  $('fixed-body').addEventListener('change', onPickChange);

  $('local-filter').addEventListener('change', () => { renderLocal(); });
  $('local-keyword').addEventListener('input', () => { renderLocal(); });
  $('local-body').addEventListener('change', onPickChange);
  $('btn-local-del').addEventListener('click', () => { void deleteLocalSelected(); });
  $('btn-local-retry').addEventListener('click', () => { void retryAuth(); });
  $('btn-local-mark').addEventListener('click', () => { void markAuth(); });
  $('btn-local-clear').addEventListener('click', () => { void clearLocal(); });

  // 直播中控（C8–C12）
  $('live-account').addEventListener('change', () => {
    live.account = $('live-account').value;
    live.cart = null;
    live.cartPicked.clear();
    live.shelfRows = [];
    renderShelfRows();
    $('shelf-summary').textContent = '未操作';
    $('cart-note').classList.add('hidden');
    renderCart();
    renderRotation();
    renderLivePanels();
    renderLive(state.data || {});
  });
  $('btn-live-probe').addEventListener('click', () => { void probeLive(); });
  $('btn-live-clear').addEventListener('click', () => { void clearLive(); });
  $('btn-shelf-add').addEventListener('click', () => { void shelveSelected(); });
  $('btn-cart-read').addEventListener('click', () => { void readCartNow(); });
  $('btn-cart-add').addEventListener('click', () => { void addPickToCart(); });
  $('btn-cart-remove').addEventListener('click', () => { void removePickFromCart(); });
  $('btn-cart-explain').addEventListener('click', () => { void explainPick(); });
  $('btn-cart-explaining').addEventListener('click', () => { void readExplaining(); });
  $('btn-cart-settle').addEventListener('click', () => { void settleCart(true); });
  $('btn-cart-settle-run').addEventListener('click', () => { void settleCart(false); });
  $('btn-rot-start').addEventListener('click', () => { void startRotation(); });
  $('btn-rot-pause').addEventListener('click', () => { void pauseRotation(); });
  $('btn-rot-resume').addEventListener('click', () => { void resumeRotation(); });
  $('btn-rot-stop').addEventListener('click', () => { void stopRotation(); });

  // 整批换车与备货（与轮换同一区，按钮位置跟着服务端状态走）
  $('btn-rb-start').addEventListener('click', () => { void startRebatch(); });
  $('btn-rb-pause').addEventListener('click', () => { void pauseRebatch(); });
  $('btn-rb-resume').addEventListener('click', () => { void resumeRebatch(); });
  $('btn-rb-stop').addEventListener('click', () => { void stopRebatch(); });
  $('btn-st-start').addEventListener('click', () => { void startStock(); });
  $('btn-st-pause').addEventListener('click', () => { void pauseStock(); });
  $('btn-st-resume').addEventListener('click', () => { void resumeStock(); });
  $('btn-st-stop').addEventListener('click', () => { void stopStock(); });

  // 自动采集与补上架
  $('col-account').addEventListener('change', () => {
    collect.account = $('col-account').value;
    collectNote('');
    renderCollection(state.data || {});
  });
  $('btn-col-kw-add').addEventListener('click', () => { void addKeywords(); });
  $('col-kw-text').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') void addKeywords(); });
  $('col-kw-list').addEventListener('click', (ev) => {
    const btn = ev.target.closest('button[data-kw]');
    if (!btn) return;
    void removeKeyword(btn.dataset.kw);
  });
  $('col-hours').addEventListener('input', () => { $('col-hours').dataset.touched = '1'; });
  $('btn-col-start').addEventListener('click', () => { void startCollection(); });
  $('btn-col-pause').addEventListener('click', () => { void pauseCollection(); });
  $('btn-col-resume').addEventListener('click', () => { void resumeCollection(); });
  $('btn-col-stop').addEventListener('click', () => { void stopCollection(); });
  $('btn-bl-start').addEventListener('click', () => { void startBacklog(); });
  $('btn-bl-pause').addEventListener('click', () => { void pauseBacklog(); });
  $('btn-bl-resume').addEventListener('click', () => { void resumeBacklog(); });
  $('btn-bl-stop').addEventListener('click', () => { void stopBacklog(); });
  $('cart-body').addEventListener('change', (ev) => {
    const box = ev.target.closest('input[data-cart-pick]');
    if (!box) return;
    const id = String(box.dataset.cartPick);
    if (box.checked) live.cartPicked.add(id); else live.cartPicked.delete(id);
  });

  bindFollow();
  bindAI();
  bindNav();

  window.addEventListener('pagehide', suspendJobsOnLeave);
  window.addEventListener('pageshow', () => { suspendSent = false; });

  startEventStream();
}

bind();
void loadState().then(() => loadLogs());

// 计时器：让"已等待 N 秒"在长等待里持续变化（不额外请求后端）。
setInterval(() => {
  if (!state.authRunning) return;
  const d = state.data && state.data.auth;
  if (!d || !d.running) return;
  const base = state.pulledAt || Date.now();
  const sec = d.elapsedSec + Math.round((Date.now() - base) / 1000);
  $('auth-elapsed').textContent = '已等待 ' + sec + ' 秒';
}, 1000);
