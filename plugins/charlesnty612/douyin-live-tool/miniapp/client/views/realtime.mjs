// views/realtime.mjs：SSE 实时状态推送与 applyState（从 app.js 纯拆出）
  let refreshTimer = null;
  function refreshStateSoon() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(async () => { const d = await api('/api/state'); if (d.ok) applyState(d.data); }, 60);
  }
  let es = null;
  function connectSSE() {
    try { es?.close(); } catch {}
    es = new EventSource('/api/events');
    es.onopen = () => { $('sse-state').textContent = '事件流已连接'; };
    es.onerror = () => {
      $('sse-state').textContent = '事件流断开（尝试重连）';
      // EventSource 进入 CLOSED 终态后原生不会重连：显式重建，避免界面永久卡在「尝试重连」。
      if (es && es.readyState === 2) { try { es.close(); } catch {} connectSSE(); }
    };
    es.onmessage = (ev) => {
      let msg; try { msg = JSON.parse(ev.data); } catch { return; }
      const { type, payload } = msg;
      if (type === 'state') { applyState(payload); return; }
      if (type === 'task') {
        const t = payload.type, s = payload.status;
        setStatus(t === 'popup' ? 'popup-status' : t === 'comment' ? 'comment-status' : 'listener-status',
          `${t} → ${s}` + (payload.error ? `（${payload.error}）` : ''));
        return;
      }
      if (type === 'comment') {
        const ul = $('comment-stream');
        if (payload.nick_name || payload.msg_type === 'comment') {
          const li = document.createElement('li');
          li.textContent = `${payload.nick_name || '观众'}：${payload.content || ''}`;
          ul.appendChild(li);
          while (ul.children.length > 60) ul.removeChild(ul.firstChild);
          refreshCount('comment-stream');
        }
        return;
      }
      if (type === 'ai') {
        if (payload.phase === 'discarded-pending') {
          // 列表必须当场清空：留着一批点不动的候选会被误当成仍可发送
          clearAiPending();
          setStatus('ai-status', aiDiscardNotice(payload.count));
          return;
        }
        setStatus('ai-status', `AI ${payload.phase}` + (payload.error ? `（${payload.error}）` : ''));
        // 候选新增/确认/忽略/待核查/发送结果都要重绘列表，避免界面与服务端脱节。
        if (['generated', 'pending-confirm', 'unconfirmed', 'sent', 'rejected', 'failed'].includes(payload.phase)) refreshStateSoon();
        return;
      }
      if (type === 'ai-config') { renderAI(payload.config); return; }
      if (type === 'shelf') { renderShelfEvent(payload); return; }
      if (type === 'live') {
        if (payload.edge) setStatus('live-status', payload.action?.text?.text || ('开播状态：' + payload.edge));
        return;
      }
      if (type === 'red-packet') {
        if (payload.irreversible) {
          setStatus('rp-status', '已发生不可逆操作：请到中控台人工核查红包状态', 'err');
          renderIrrevChip({ identity: payload.identity });
        }
        return;
      }
      // 全站错误不挂到中控台授权告警框：只记运行日志，避免误导为授权失败。
      if (type === 'error') { logLine('服务端错误：' + payload.message, 'warn'); return; }
      if (type === 'auth') {
        // 完整状态映射：cancelled/failed/purged 各自文案，绝不都报「已断开」。
        const authText = {
          awaiting_scan: '等待扫码授权…',
          authorized: '授权成功：' + (payload.name || ''),
          cancelled: '授权已取消',
          failed: '授权失败：' + (payload.message || ''),
          purged: '本机登录数据已清除，请重新授权',
          disconnected: '已断开',
        };
        setStatus('auth-status', authText[payload.status] || ('授权状态：' + (payload.status || '未知')));
      }
    };
  }
  function applyState(snap) {
    if (!snap) return;
    lastSnap = snap;
    const r = snap.runtime || {};
    const c = $('conn-state');
    c.dataset.state = r.connected ? 'connected' : 'disconnected';
    c.textContent = r.connected
      ? `已连接：${identityLabel(r.identity)} ${r.accountName || r.accountId || ''}`
      : '未连接';
    // 重开页面后从服务端恢复身份：已授权或已连接都足以确定「当前身份」
    // 活动身份以服务端为准：运行时只有一个，绝不按本地点击记录推断
    const act = (snap && snap.active) || null;
    const serverActive = (act && act.identity) || (r.connected || r.authorized ? r.identity : null);
    if (serverActive) {
      // 必须先更新活动身份再渲染：否则界面显示的是上一次的身份（永久滞后一拍）。
      const changed = activeIdentity !== serverActive;
      activeIdentity = serverActive;
      if (changed) renderIdentityState();
    } else if (activeIdentity) {
      activeIdentity = null;
      renderIdentityState();
    }
    // 活动账号同样以服务端为准：页面重开后必须回填，否则清除/停止会打到 default
    const nextAccount = resolveActiveAccount(snap, activeAccountId);
    if (nextAccount !== activeAccountId) activeAccountId = nextAccount;
    renderAccountDisplay();
    renderAccounts(snap);
    // 配置作用域（身份::账号）变化 = 换了一套配置：清 dirty 并按新作用域回填，
    // 否则旧账号的编辑内容会被当成新账号的配置提交（跨账号串配置）。
    const cfgKey = currentConfigKey(snap);
    if (cfgKey !== lastConfigKey) {
      lastConfigKey = cfgKey;
      clearAllDirty();
      // 换作用域 = 换了一套商品/预览：必须清空，否则新账号会串到旧账号的商品与红包 token。
      goodsItems = [];
      const gl = $('goods-list'); if (gl) gl.innerHTML = '';
      rpToken = null;
      const rpPrev = $('rp-preview'); if (rpPrev) rpPrev.textContent = '';
      const rpSend = $('btn-rp-send'); if (rpSend) rpSend.disabled = true;
    }
    fillFormsFromState(snap);
    // 业务错误只留在它自己的操作页与运行日志里，不再长期挂在中控台的红色告警上
    // （历史错误也只作日志说明，不伪装成本次连接的告警）
    // 同一个错误只记一次：SSE 每次推送都会带 lastError/lastErrorHistory，
    // 不去重会让两条错误交替刷满运行日志（而且没有任何新信息）。
    if (r.lastErrorHistory && r.lastErrorHistory !== lastSeenErrorHistory) {
      lastSeenErrorHistory = r.lastErrorHistory;
      logLine('上次会话提示：' + r.lastErrorHistory, 'warn');
    }
    if (r.lastError && r.lastError !== lastSeenError) {
      lastSeenError = r.lastError;
      logLine(r.lastError, 'err');
    }
    if (!r.lastError) lastSeenError = '';
    if (snap.live) renderLive(snap.live);
    if (snap.redPacket) renderRedPacket(snap.redPacket);
    // 评论流按快照重建：服务端给空数组时也要清空，
    // 否则切换/清除账号后界面还挂着上一路直播间的评论（看起来像本场观众）。
    if (snap.listener && Array.isArray(snap.listener.recent)) {
      const ul = $('comment-stream');
      if (ul) {
        ul.innerHTML = '';
        for (const it of snap.listener.recent) {
          const li = document.createElement('li');
          li.textContent = `${it.nick_name || '观众'}：${it.content || ''}`;
          ul.appendChild(li);
        }
        refreshCount('comment-stream');
      }
    }
    renderStatusBar(snap);
  }

