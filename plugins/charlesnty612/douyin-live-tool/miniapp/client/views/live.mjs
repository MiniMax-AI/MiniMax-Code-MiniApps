// views/live.mjs：开播自动启停（从 app.js 纯拆出）
  // ---- ⑦ 开播自动启停 ----
  // 配置项与服务端同一套命名；未勾选的任务不会被编排
  function liveConfigFromForm() {
    return {
      enabled: $('live-enabled').checked,
      autoMessage: $('live-automessage').checked,
      autoPopup: $('live-autopopup').checked,
      autoReply: $('live-autoreply').checked,
      replySource: $('live-reply-source').value === 'compass' ? 'compass' : 'control',
    };
  }
  function renderLiveConfig(cfg) {
    if (!cfg || FORM_DIRTY.live) return;
    $('live-enabled').checked = cfg.enabled === true;
    $('live-automessage').checked = cfg.autoMessage === true;
    $('live-autopopup').checked = cfg.autoPopup === true;
    $('live-autoreply').checked = cfg.autoReply === true;
    $('live-reply-source').value = cfg.replySource === 'compass' ? 'compass' : 'control';
  }
  function renderLive(live) {
    if (!live) return;
    renderLiveConfig(live.config);
    const el = $('live-state'); if (!el) return;
    const confirmed = live.confirmed === null || live.confirmed === undefined
      ? '尚未确认'
      : live.confirmed ? '直播中' : '未直播';
    el.innerHTML = '';
    const rows = [
      ['探测', live.watching ? '运行中（每 30 秒一次，连续 3 次一致才翻转；首次直播中会立即启动已保存配置）' : '未开启'],
      ['已确认状态', confirmed],
      ['冷却剩余', live.cooldownRemainingMs > 0 ? Math.ceil(live.cooldownRemainingMs / 1000) + ' 秒' : '无'],
    ];
    for (const [k, v] of rows) {
      const d = document.createElement('div');
      d.textContent = k + '：' + v;
      el.appendChild(d);
    }
    const last = $('live-last'); if (!last) return;
    if (!live.lastAction) { last.textContent = '（本次会话还没有自动启停记录）'; return; }
    const a = live.lastAction;
    last.textContent = (a.text?.text || (a.live ? '已开播' : '已下播')) +
      '（' + a.taskTypes.map(t => ({ popup: '商品讲解', comment: '自动发言', listener: '评论监听' }[t] || t)).join('、') + '）' +
      (a.baseline ? ' · 首次基线' : '');
  }
  $('btn-live-save').onclick = async () => {
    if (!requireActiveIdentity('live-error', 'live-status')) return;
    setError('live-error', ''); setStatus('live-status', '保存中…');
    const d = await api('/api/live/config', { identity: ident(), accountId: accountId(), config: liveConfigFromForm() });
    if (!d.ok) { setError('live-error', d.error); setStatus('live-status', ''); return; }
    clearDirty('live');
    setStatus('live-status', '编排配置已保存');
  };
  $('btn-live-start').onclick = async () => {
    if (!requireActiveIdentity('live-error', 'live-status')) return;
    setError('live-error', ''); setStatus('live-status', '启动中…');
    const d = await api('/api/live/watch', { identity: ident(), accountId: accountId(), enabled: true, config: liveConfigFromForm() });
    if (!d.ok) { setError('live-error', d.error); setStatus('live-status', ''); return; }
    // 开播启动已把当前表单值提交：清 dirty，避免后续快照回填被误判为「用户正在编辑」。
    clearDirty('live');
    setStatus('live-status', '已开始探测：首次检测到「直播中」会立即按已保存配置启动勾选的任务；首次检测到「未直播」只建立基线', 'ok');
  };
  $('btn-live-stop').onclick = async () => {
    if (!requireActiveIdentity('live-error', 'live-status')) return;
    setError('live-error', ''); setStatus('live-status', '停止中…');
    const d = await api('/api/live/watch', { identity: ident(), accountId: accountId(), enabled: false });
    if (!d.ok) { setError('live-error', d.error); setStatus('live-status', ''); return; }
    setStatus('live-status', '已停止探测');
  };

