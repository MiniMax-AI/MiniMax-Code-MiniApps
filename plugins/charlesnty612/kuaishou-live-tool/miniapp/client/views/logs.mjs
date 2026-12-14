// ---------- A2：导入 cookie ----------

function openCookieImport() {
  $('cookie-import-panel').classList.remove('hidden');
  $('cookie-import-status').textContent = '';
}

function closeCookieImport() {
  $('cookie-import-panel').classList.add('hidden');
  $('cookie-text').value = '';
  $('cookie-file').value = '';
  $('cookie-file-name').textContent = '';
  $('cookie-import-status').textContent = '';
}

async function importCookieFromText() {
  const text = $('cookie-text').value.trim();
  if (!text) {
    $('cookie-import-status').textContent = '内容为空。请选择 cookie JSON 文件或粘贴 JSON 内容；也可以点上方「扫码添加账号」。';
    toast('请先选择文件或粘贴 cookie JSON', 'bad');
    return;
  }
  // P1-33：导入 cookie 是非幂等写，连点必须只发一次；按钮同时置灰给出反馈。
  return withBusy(async () => {
    const btn = $('btn-cookie-import-run');
    if (btn) btn.disabled = true;
    $('cookie-import-status').textContent = '正在导入并校验登录态…';
    try {
      const data = await api('/api/account/import-cookie', { method: 'POST', body: { text } });
      const msg = data.check && data.check.message ? '；' + data.check.message : '';
      $('cookie-import-status').textContent = '导入成功，账号 ' + data.accountId + ' 已可用' + msg;
      toast('导入成功，已保存登录态' + msg, 'ok');
      closeCookieImport();
      await loadState();
      await loadLogs();
    } catch (e) {
      // 服务端每条失败原因都写成了可执行的下一步；这里原样展示，不只弹一行错误码。
      $('cookie-import-status').textContent = e.message;
      toast('导入失败：' + e.message, 'bad');
    } finally {
      if (btn) btn.disabled = false;
    }
  });
}

// ---------- I2：导出日志 ----------

async function exportLogFile() {
  const account = $('log-account').value || '__system__';
  try {
    const data = await api('/api/logs/export?account=' + encodeURIComponent(account));
    // text 已带 BOM，Blob 直接编码即可，不要再补一个 BOM。
    const blob = new Blob([data.text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = data.filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('已导出 ' + data.filename + '（' + data.rows + ' 条，已脱敏）', 'ok');
  } catch (e) {
    toast('导出失败：' + e.message, 'bad');
  }
}

async function viewLogFile() {
  const account = $('log-account').value || '__system__';
  try {
    const data = await api('/api/logs/export?account=' + encodeURIComponent(account));
    $('log-view-text').textContent = data.text.replace(/^\uFEFF/, '');
    $('log-view-title').textContent = data.filename + '（' + data.rows + ' 条，已脱敏）';
    $('log-view-panel').classList.remove('hidden');
  } catch (e) {
    toast('打开查看失败：' + e.message, 'bad');
  }
}

function closeLogView() {
  $('log-view-panel').classList.add('hidden');
}

