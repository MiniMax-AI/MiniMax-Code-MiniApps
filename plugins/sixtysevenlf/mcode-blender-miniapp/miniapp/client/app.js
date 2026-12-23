const $ = (id) => document.getElementById(id);

function applyTheme() {
  const dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
}
applyTheme();
if (window.matchMedia) {
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
}

async function loadInfo() {
  const status = $('status-line');
  try {
    const res = await fetch('/api/info');
    const info = await res.json();
    $('upstream-version').textContent = info.upstreamVersion || '—';
    if (info.bootError) {
      status.textContent = '服务异常：' + String(info.bootError).split('\n')[0];
      status.className = 'status err';
      return;
    }
    status.textContent = '服务运行中 · ' + String((info.tools || []).length) + ' 个模型工具 · Gateway 端口 ' + String(info.gatewayPort || '—');
    status.className = 'status ok';
  } catch (e) {
    status.textContent = '无法连接服务：' + String(e && e.message || e);
    status.className = 'status err';
  }
}

loadInfo();
