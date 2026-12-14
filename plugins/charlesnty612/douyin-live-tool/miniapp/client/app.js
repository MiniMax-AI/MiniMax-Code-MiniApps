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
