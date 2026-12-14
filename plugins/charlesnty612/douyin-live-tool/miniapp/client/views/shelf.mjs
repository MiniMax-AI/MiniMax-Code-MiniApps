// views/shelf.mjs：商品自动上车/下车（从 app.js 纯拆出）
  // ---- ⑤ 商品自动上车 ----
  // 车内商品展示必须同时给出「序号」与「商品 ID」：
  // 序号只用于界面/移出定位，商品 ID 才是回查与核对的身份（两者混用会移错商品）。
  function shelfItemText(it) {
    if (!it) return '';
    const seq = Number.isInteger(it.seq) ? it.seq : null;
    const pid = it.promotionId || it.id;
    return (seq ? '#' + seq + ' ' : '') + String(pid) + (it.name ? ' · ' + it.name : '');
  }
  window.shelfItemText = shelfItemText;
  $('btn-shelf-available').onclick = async () => {
    if (!requireActiveIdentity('shelf-error', 'shelf-status')) return;
    setError('shelf-error', ''); setStatus('shelf-status', '读取可加商品…');
    const d = await api('/api/shelf/available', { identity: ident(), accountId: accountId() });
    if (!d.ok) { setError('shelf-error', d.error); setStatus('shelf-status', ''); return; }
    renderList('shelf-list', d.data.items, shelfItemText);
    setStatus('shelf-status', `可加商品 ${d.data.items.length} 个`);
  };
  $('btn-shelf-live').onclick = async () => {
    if (!requireActiveIdentity('shelf-error', 'shelf-status')) return;
    setError('shelf-error', ''); setStatus('shelf-status', '读取车内商品…');
    const d = await api('/api/shelf/live', { identity: ident(), accountId: accountId() });
    if (!d.ok) { setError('shelf-error', d.error); setStatus('shelf-status', ''); return; }
    renderList('shelf-list', d.data.items, shelfItemText);
    setStatus('shelf-status', `车内商品 ${d.data.items.length} 个（列表同时给出序号与商品 ID）`);
  };
  $('btn-shelf-add').onclick = async () => {
    if (!requireActiveIdentity('shelf-error', 'shelf-status')) return;
    setError('shelf-error', ''); setStatus('shelf-status', '提交加车…');
    const d = await api('/api/shelf/add', { identity: ident(), accountId: accountId(), ids: lines($('shelf-ids').value) });
    if (!d.ok) { setError('shelf-error', d.error); setStatus('shelf-status', ''); return; }
    const rep = d.data;
    const el = $('shelf-report'); el.innerHTML = '';
    for (const it of (rep.items || [])) {
      const span = document.createElement('span');
      span.className = 'tag ' + (it.status === 'added' || it.status === 'already-present' ? 'ok' : it.status === 'failed' ? 'bad' : 'warn');
      span.textContent = `${it.id}:${it.status}${it.message ? '（' + it.message + '）' : ''}`;
      el.appendChild(span); el.appendChild(document.createTextNode(' '));
    }
    setStatus('shelf-status', '加车完成，请核对回执');
  };
  // shelf 事件：added/removed/failed 分别映射；以逐项回执为准，不把成功回执改写成失败
  // 纯映射（无 DOM 依赖）便于回归与页面核对；DOM 渲染由 renderShelfEvent 负责
  function shelfEventText(payload) {
    if (!payload) return '';
    const rep = payload.report || null;
    const items = (rep && rep.items) || [];
    const okCount = items.filter(i => i.status === 'added' || i.status === 'removed' || i.status === 'already-present').length;
    const badCount = items.filter(i => i.status === 'failed').length;
    const unknown = items.filter(i => i.status === 'unknown-needs-check').length;
    const removedCount = items.filter(i => i.status === 'removed').length;
    let text;
    if (payload.phase === 'added') text = `加车完成：成功 ${okCount} / 共 ${items.length}`;
    else if (payload.phase === 'removed') text = `移出完成：已确认移出 ${removedCount} / 共 ${items.length}`;
    else text = `商品操作：${payload.phase || '完成'}`;
    if (badCount) text += `，失败 ${badCount}`;
    if (unknown) text += `，待回查 ${unknown}`;
    return text;
  }
  window.shelfEventText = shelfEventText;
  function renderShelfEvent(payload) {
    if (!payload) return;
    if (payload.report) renderShelfReport(payload.report);
    setStatus('shelf-status', shelfEventText(payload));
  }
  function renderShelfReport(rep) {
    const el = $('shelf-report'); if (!el || !rep) return;
    el.innerHTML = '';
    for (const it of (rep.items || [])) {
      const span = document.createElement('span');
      const okStatus = it.status === 'added' || it.status === 'already-present' || it.status === 'removed';
      span.className = 'tag ' + (okStatus ? 'ok' : it.status === 'failed' ? 'bad' : 'warn');
      span.textContent = `${it.id}:${it.status}${it.message ? '（' + it.message + '）' : ''}`;
      el.appendChild(span); el.appendChild(document.createTextNode(' '));
    }
  }
  $('btn-shelf-remove').onclick = async () => {
    if (!requireActiveIdentity('shelf-error', 'shelf-status')) return;
    const ids = lines($('shelf-remove-ids').value);
    if (!ids.length) { setError('shelf-error', '请填写要移出的车内商品序号或商品 ID（可从「车内商品」列表复制）'); return; }
    const bad = ids.filter(id => !/^[0-9]+$/.test(id));
    if (bad.length) { setError('shelf-error', `移出只接受数字：序号（如 1）或商品 ID（长数字），以下不是数字：${bad.join('、')}`); return; }
    if (!confirm(`将移出 ${ids.length} 个商品（${ids.join('、')}）：短数字按车内序号定位，长数字按商品 ID 定位，都会先核对标题再点击。这会立即改变直播间购物车。确定继续？`)) return;
    setError('shelf-error', ''); setStatus('shelf-status', '提交移出…');
    const d = await api('/api/shelf/remove', { identity: ident(), accountId: accountId(), ids });
    if (!d.ok) { setError('shelf-error', d.error); setStatus('shelf-status', ''); return; }
    renderShelfReport(d.data);
    const removed = (d.data.items || []).filter(i => i.status === 'removed').length;
    setStatus('shelf-status', `移出回执：成功 ${removed} / 共 ${(d.data.items || []).length}，请核对`);
  };

