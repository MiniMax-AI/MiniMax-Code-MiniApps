// views/popup.mjs：商品讲解弹窗（从 app.js 纯拆出）
  // ---- ② 商品讲解弹窗 ----
  let goodsItems = [];
  $('btn-goods').onclick = async () => {
    if (!requireActiveIdentity('popup-error', 'popup-status')) return;
    setError('popup-error', ''); setStatus('popup-status', '正在读取商品列表…');
    const d = await api('/api/goods', { identity: ident(), accountId: accountId() });
    if (!d.ok) { setError('popup-error', d.error); setStatus('popup-status', ''); return; }
    goodsItems = d.data.items || [];
    renderList('goods-list', goodsItems, it => `#${it.id} ${it.name || ''}`);
    setStatus('popup-status', `已读取 ${goodsItems.length} 个商品` + (d.data.skipped ? `（${d.data.skipped} 个未识别已跳过）` : ''));
  };
  $('btn-popup-start').onclick = async () => {
    if (!requireActiveIdentity('popup-error', 'popup-status')) return;
    setError('popup-error', ''); setStatus('popup-status', '启动中…');
    const d = await api('/api/popup/start', {
      identity: ident(), accountId: accountId(),
      config: {
        loopMode: $('popup-mode').value,
        displayMs: Number($('popup-display').value) || 3000,
        gapMs: (() => { const raw = $('popup-gap').value; const n = Number(raw); return raw !== '' && Number.isFinite(n) && n >= 0 ? n : 500; })(),
        goodsItems: goodsItems.map(it => ({ id: it.id, name: it.name })),
        goodsSequences: goodsItems.map(it => it.id),
      },
    });
    if (!d.ok) {
      // 运行中改配置会被拒绝（409 TASK_RUNNING）：文案要说明「本次未保存」，不能只说失败
      setError('popup-error', d.error); setStatus('popup-status', ''); return;
    }
    clearDirty('popup');
    setStatus('popup-status', `已开始讲解（共 ${d.data?.total ?? goodsItems.length} 个商品）`);
  };
  $('btn-popup-stop').onclick = async () => {
    if (!requireActiveIdentity('popup-error', 'popup-status')) return;
    const d = await api('/api/task/stop', { identity: ident(), accountId: accountId(), type: 'popup' });
    setStatus('popup-status', d.ok ? '已停止讲解' : ''); if (!d.ok) setError('popup-error', d.error);
  };
  // 点名/讲解动作：按钮与页内热键共用同一条路径，错误文案与提示通道不另造一套。
  async function doPopupJump() {
    if (!requireActiveIdentity('popup-error', 'popup-status')) return;
    setError('popup-error', ''); setStatus('popup-status', '正在点名…');
    const d = await api('/api/popup/jump', { identity: ident(), accountId: accountId(), position: Number($('popup-jump').value) });
    if (!d.ok) { setError('popup-error', d.error); setStatus('popup-status', '点名未执行'); return; }
    const v = d.data || {};
    setStatus('popup-status', `已点名第 ${v.position}/${v.total} 个：${v.name || v.goodsId}`);
  }
  $('btn-popup-jump').onclick = doPopupJump;

  // ---- 页内讲解热键：Ctrl+Alt+J 触发点名/讲解 ----
  // 避开浏览器保留的 Ctrl+R/W/T/L/N/P；Mini App 无 Electron globalShortcut，只做页内局部热键。
  // 焦点守卫：输入框/下拉/可编辑区获焦时不拦截，用户正常打字不受影响。
  // 防抖：同一动作 1000ms 内只触发一次（trailing:false，窗口内的二次按键直接吞掉）。
  const POPUP_HOTKEY = { code: 'KeyJ', debounceMs: 1000 };
  let popupHotkeyLastAt = -Infinity;
  function popupTypingTarget(el) {
    if (!el) return false;
    const tag = String(el.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable === true) return true;
    return Boolean(el.closest && el.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]'));
  }
  function onPopupHotkey(ev) {
    if (!ev || ev.code !== POPUP_HOTKEY.code) return;
    if (ev.ctrlKey !== true || ev.altKey !== true || ev.shiftKey || ev.metaKey || ev.repeat) return;
    if (popupTypingTarget(document.activeElement)) return;
    if (typeof ev.preventDefault === 'function') ev.preventDefault();
    const now = Date.now();
    if (now - popupHotkeyLastAt < POPUP_HOTKEY.debounceMs) return;
    popupHotkeyLastAt = now;
    const panel = $('panel-popup');
    // 面板未打开：切回弹窗面板，让服务端返回的既有错误/状态落在可见处（不新造提示通道）。
    if (panel && panel.hidden && typeof showTab === 'function') showTab('popup');
    doPopupJump();
  }
  document.addEventListener('keydown', onPopupHotkey);

  // 可发现提示：按钮 title 与面板说明都写明键位，不做隐藏功能。
  for (const id of ['btn-popup-jump', 'btn-popup-start', 'btn-popup-stop']) {
    const b = $(id);
    if (b) b.title = '快捷键 Ctrl+Alt+J：按上方序号立即点名讲解（输入框获焦时不触发，1 秒内只触发一次）';
  }
