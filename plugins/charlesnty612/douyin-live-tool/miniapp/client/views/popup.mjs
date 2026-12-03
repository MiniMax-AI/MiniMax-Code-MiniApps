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
  $('btn-popup-jump').onclick = async () => {
    if (!requireActiveIdentity('popup-error', 'popup-status')) return;
    setError('popup-error', ''); setStatus('popup-status', '正在点名…');
    const d = await api('/api/popup/jump', { identity: ident(), accountId: accountId(), position: Number($('popup-jump').value) });
    if (!d.ok) { setError('popup-error', d.error); setStatus('popup-status', '点名未执行'); return; }
    const v = d.data || {};
    setStatus('popup-status', `已点名第 ${v.position}/${v.total} 个：${v.name || v.goodsId}`);
  };

