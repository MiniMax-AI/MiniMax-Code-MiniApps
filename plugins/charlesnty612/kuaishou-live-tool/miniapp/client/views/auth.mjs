async function withBusy(fn) {
  if (state.busy) return;
  state.busy = true;
  try { return await fn(); } finally { state.busy = false; }
}

async function startAuthorize(label) {
  return withBusy(async () => {
    $('auth-panel').classList.remove('hidden');
    $('auth-progress').textContent = '正在启动浏览器…';
    $('btn-scan').disabled = true;
    try {
      const data = await api('/api/authorize', { method: 'POST', body: { label: label || '' } });
      const msg = data.check && data.check.message ? '；' + data.check.message : '';
      toast('授权成功，已保存登录态' + msg, 'ok');
    } catch (e) {
      if (e.code === 'AUTH_CANCELLED') toast('已取消扫码授权');
      else toast(e.message, 'bad');
    } finally {
      $('auth-panel').classList.add('hidden');
      $('btn-scan').disabled = false;
      await loadState();
      await loadCatalog();
      await loadLogs();
    }
  });
}

async function cancelAuthorize() {
  try {
    await api('/api/authorize/cancel', { method: 'POST', body: {} });
    toast('已请求取消扫码');
  } catch (e) { toast(e.message, 'bad'); }
}

async function checkAccount(accountId) {
  return withBusy(async () => {
    try {
      const data = await api('/api/check', { method: 'POST', body: { accountId } });
      toast('校验结果：' + data.message, data.status === 'online' ? 'ok' : 'bad');
    } catch (e) { toast(e.message, 'bad'); }
    await loadState();
    await loadLogs();
  });
}

async function checkAll() {
  return withBusy(async () => {
    try {
      const data = await api('/api/check-all', { method: 'POST', body: {} });
      const bad = (data.results || []).filter((r) => !r.ok).length;
      toast('已校验 ' + (data.results || []).length + ' 个账号' + (bad ? '，其中 ' + bad + ' 个失败' : ''), bad ? 'bad' : 'ok');
    } catch (e) { toast(e.message, 'bad'); }
    await loadState();
    await loadLogs();
  });
}

async function startRound(accountId) {
  return withBusy(async () => {
    try {
      await api('/api/stats/start-round', { method: 'POST', body: { accountId } });
      toast('已开始新一轮：本轮计数清零，累计保留', 'ok');
    } catch (e) { toast(e.message, 'bad'); }
    await loadState();
    await loadLogs();
  });
}

async function removeAccount(accountId) {
  const ok = window.confirm('删除账号「' + accountId + '」？\n\n这会删除本机保存的登录态与统计，且不可恢复。');
  if (!ok) return;
  return withBusy(async () => {
    try {
      await api('/api/account/remove', { method: 'POST', body: { accountId, confirm: true } });
      toast('已删除账号与本机登录态', 'ok');
    } catch (e) { toast(e.message, 'bad'); }
    await loadState();
    await loadLogs();
  });
}

