function onPickChange(ev) {
  const box = ev.target.closest('input[data-pick]');
  if (!box) return;
  const kind = box.dataset.pick;
  const store = kind === 'result' ? catalog.picked : (kind === 'fixed' ? catalog.fixedPicked : catalog.localPicked);
  const id = String(box.value);
  if (box.checked) store.add(id); else store.delete(id);
  if (kind === 'result') {
    $('cat-tip').textContent = '共 ' + catalog.results.length + ' 条，已勾选 ' + catalog.picked.size + ' 条';
  }
  if (kind === 'local') syncRetryButton();
}

// A5：用该账号扫码保存的登录态，在本工具自带浏览器里打开中控后台。
// 服务端 domain.openBackend 从 secrets 读该账号 cookie，注入到账号专属的 playwright
// 持久化 profile（launchPersistentContext，headless=false 可见窗口），再打开后台页。
// URL 只写在服务端（backend.mjs），前端不硬编码外域地址。
function openBackend(accountId, which) {
  return withBusy(async () => {
    try {
      const data = await api('/api/backend/open', {
        method: 'POST', body: { accountId, which },
      });
      const label = which === 'zs' ? '商家小店后台' : '创作服务平台后台';
      if (data.atLogin) {
        toast(label + '：登录态已失效，跳到了登录页，请点「重新授权」', 'bad');
      } else {
        toast('已在浏览器窗口打开' + label + '（复用该账号登录态）', 'ok');
      }
    } catch (e) { toast('打开后台失败：' + e.message, 'bad'); }
  });
}

