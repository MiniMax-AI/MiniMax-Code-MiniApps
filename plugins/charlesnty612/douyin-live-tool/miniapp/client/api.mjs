// api.mjs：所有 fetch 与错误归一（api / setStatus / setError / logLine / 运行日志），从 app.js 纯拆出
  // ---- 通用请求 ----
  async function api(path, body) {
    let resp;
    try {
      resp = await fetch(path, {
        method: body === undefined ? 'GET' : 'POST',
        // 固定自定义头：跨站简单请求无法携带它（服务端据此拒绝），同时触发浏览器预检
        headers: body === undefined ? undefined : { 'content-type': 'application/json', 'x-miniapp-request': '1' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (e) {
      // 运行时已停止/端口变化时 fetch 直接 reject：必须给出明确提示，
      // 否则事件处理器会永远停在「启动中…」。
      return { ok: false, status: 0, error: '请求未到达运行时（可能已停止或端口已变），请重新打开 Mini App：' + (e?.message || String(e)) };
    }
    let data = null;
    const text = await resp.text().catch(() => '');
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!data) {
      // 不吞真实原因：带上状态码，避免「响应解析失败」这种无信息量提示
      const hint = resp.status === 401 || resp.status === 403
        ? '页面与运行时的授权会话已失效，请重新打开 Mini App'
        : resp.status === 0 || !resp.status
          ? '请求未到达运行时（可能已停止或端口已变），请重新打开 Mini App'
          : '运行时返回了非 JSON 响应';
      return { ok: false, error: `HTTP ${resp.status || '—'}：${hint}`, status: resp.status };
    }
    if (!resp.ok && data.ok !== false) data.ok = false;
    if (!resp.ok && !data.error) data.error = `HTTP ${resp.status}`;
    return data;
  }
  function setStatus(id, text, tone) {
    const el = $(id); if (!el) return;
    const t = text || '';
    el.textContent = t;
    // tone 只影响配色，不改变文案：成功/待人工核查/技术错误必须在文字上也分得开
    if (tone) el.dataset.tone = tone; else delete el.dataset.tone;
    logLine(t, tone || 'info');
  }
  function setError(id, text) {
    const el = $(id); if (!el) return;
    if (!text) { el.hidden = true; el.textContent = ''; return; }
    el.hidden = false; el.textContent = text;
    logLine(text, 'err');
  }
  // ---- 底部运行日志：只把真实经过 setStatus/setError 的状态与错误写进去 ----
  // 不编造事件：没有发生的事不会出现在这里；连续重复的同一条只记一次，避免刷屏
  const LOG_MAX = 200;
  let logLast = '';
  function logLine(text, tone) {
    const list = $('runlog-list'); if (!list) return;
    const t = String(text || '').trim(); if (!t || t === logLast) return;
    logLast = t;
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const li = document.createElement('li');
    if (tone && tone !== 'info') li.dataset.tone = tone;
    const time = document.createElement('span');
    time.className = 't';
    time.textContent = pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
    const msg = document.createElement('span');
    msg.className = 'm';
    msg.textContent = t;
    li.appendChild(time); li.appendChild(msg);
    list.appendChild(li);
    while (list.children.length > LOG_MAX) list.removeChild(list.firstChild);
    const c = $('runlog-count');
    if (c) c.textContent = list.children.length + ' 条记录';
    const e = $('runlog-empty'); if (e) e.hidden = true;
    list.scrollTop = list.scrollHeight;
  }
  const runlogBtn = $('btn-runlog');
  if (runlogBtn) {
    runlogBtn.onclick = () => {
      const body = $('runlog-body');
      if (!body) return;
      const open = body.hidden;
      body.hidden = !open;
      runlogBtn.setAttribute('aria-expanded', String(open));
      const caret = runlogBtn.querySelector('.runlog-caret');
      if (caret) caret.textContent = open ? '收起' : '展开';
    };
  }
  const runlogClear = $('btn-runlog-clear');
  if (runlogClear) {
    runlogClear.onclick = () => {
      const list = $('runlog-list');
      if (list) list.innerHTML = '';
      logLast = '';
      const c = $('runlog-count'); if (c) c.textContent = '暂无记录';
      const e = $('runlog-empty'); if (e) e.hidden = false;
    };
  }
