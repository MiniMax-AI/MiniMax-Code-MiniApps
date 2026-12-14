// views/auth.mjs：授权登录/连接/账号切换/清除（从 app.js 纯拆出）

  // ---- ① 授权登录（达人与抖店商家两个独立入口）----
  // 身份只由用户点哪个按钮决定；普通用户不需要填任何 URL 或技术 ID
  const IDENTITY_META = {
    talent: { label: '达人', fullLabel: '达人（巨量百应）' },
    merchant: { label: '抖店商家', fullLabel: '抖店商家' },
  };
  let activeIdentity = null;     // 服务端确认的身份：所有业务请求只用它
  let pendingIdentity = null;    // 正在扫码授权的身份：只用于「取消授权」
  let pendingAccountId = null;   // 正在扫码授权的账号：取消授权必须打这一条，而非当前活动账号
  let currentAuthorizeUrl = null;

  // 业务请求一律带「已确认」的身份，绝不回退到刚点的按钮：
  // 用户点了另一身份但没完成授权时，回退会把业务打到错误的中控台。
  function ident() { return activeIdentity || undefined; }
  // 业务动作必须先有「服务端确认的活动身份」。没有就当场提示，
  // 不要发一个注定被拒的请求——那样用户只会看到「未知身份：undefined」这种技术错误，
  // 既不知道原因也不知道下一步该做什么。
  function requireActiveIdentity(errorId, statusId) {
    if (ident()) return true;
    setError(errorId, '请先在「① 授权登录」完成达人（巨量百应）或抖店商家的授权，并连接中控台');
    if (statusId) setStatus(statusId, '');
    return false;
  }
  function requireIdentity() {
    if (activeIdentity) return activeIdentity;
    setError('auth-error', '请先完成授权并连接中控台：达人（巨量百应）或抖店商家');
    return null;
  }
  // 落盘回执提示：登录态没写进本机时，必须说清「重启后要重新扫码 + 原因 + 怎么办」。
  // 只报一句「连接失败」会让用户以为下次还能自动恢复，实际只能再扫一次码。
  function persistWarning(data) {
    const dir = (data && data.persistDir) || '本机登录态目录';
    const reason = (data && data.persistReason) || '未知原因';
    return '登录态没能写入本机：' + reason + '。重启或重新打开 Mini App 后需要重新扫码授权。' +
      '处理：检查 ' + dir + ' 的写权限与磁盘空间，关闭可能锁定该目录的杀毒/同步软件后重新连接；' +
      '仍不行就在「授权登录」点「清除本机登录数据」后重新授权。';
  }
  function identityLabel(k) {
    return (IDENTITY_META[k] && IDENTITY_META[k].fullLabel) || '未选择身份';
  }
  function renderIdentityState() {
    const el = $('auth-identity-state');
    if (!el) return;
    const parts = [];
    parts.push('当前活动身份：' + identityLabel(activeIdentity) + '（同一时间只运行一个身份）');
    if (pendingIdentity && pendingIdentity !== activeIdentity) parts.push('（正在授权：' + identityLabel(pendingIdentity) + '）');
    if (currentAuthorizeUrl) parts.push('授权地址：' + currentAuthorizeUrl);
    el.textContent = parts.join(' ');
  }
  // 两条账号记录必须同时可见：同一 accountId 在达人/商家下是两条独立记录。
  // 渲染为可点击项——「全部断开」后 activeIdentity 为空，用户点已授权账号
  // 即可恢复活动身份/账号（复用本地登录态），再点「连接中控台」，无需重新扫码。
  function renderAccounts(snap) {
    const el = $('auth-accounts');
    if (!el) return;
    const list = (snap && snap.accounts) || [];
    if (!list.length) { el.textContent = '本机尚无已授权账号记录'; return; }
    el.textContent = '';
    const label = document.createElement('span');
    label.textContent = '本机账号记录（点击选中为活动账号，再点「连接中控台」复用本地登录态）：';
    el.appendChild(label);
    for (const a of list) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn-ghost';
      btn.textContent = identityLabel(a.identity) + '/' + a.id + (a.name ? '（' + a.name + '）' : '') + (a.active ? '【当前活动】' : '');
      btn.onclick = async () => {
        const d = await api('/api/identity/switch', { identity: a.identity, accountId: a.id });
        if (!d.ok) { setError('auth-error', d.error); return; }
        activeIdentity = a.identity;
        activeAccountId = d.data?.accountId || a.id;
        renderAccountDisplay(); renderIdentityState();
        setStatus('auth-status', '已选中 ' + identityLabel(a.identity) + '/' + activeAccountId + '，请点「连接中控台」', 'ok');
        const s = await api('/api/state'); if (s.ok) applyState(s.data);
      };
      el.appendChild(btn);
    }
  }
  // ---- 常驻状态条：身份 / 连接 / 运行中任务 / 不可逆标记，任何页签都看得见 ----
  // 只读展示，不参与业务判断；数据全部来自服务端快照，不做本地推测
  function runningTaskCount(runtime) {
    const tasks = (runtime && runtime.tasks) || {};
    return Object.values(tasks).filter(v => v === 'running').length;
  }
  function renderIrrevChip(flag) {
    const btn = $('sb-irrev');
    const rpItem = tabButtons.find(b => b.dataset.tab === 'redpacket');
    if (rpItem) rpItem.dataset.running = flag ? '1' : '';
    if (!btn) return;
    if (!flag) { btn.hidden = true; btn.textContent = ''; return; }
    btn.hidden = false;
    btn.textContent = '不可逆操作待人工核查' + (flag.identity ? '（' + identityLabel(flag.identity) + '）' : '') + ' · 去核查';
  }

  // ---- 主任务按钮：开始/停止同一位置随状态切换；前置条件不满足时禁用并说明原因 ----
  // 禁用只是界面层的提示，真正的拦截仍在各处理器的 requireActiveIdentity 与 domain.assertActive
  const TASK_TOGGLES = [
    { type: 'popup', start: 'btn-popup-start', stop: 'btn-popup-stop', reason: 'popup-reason' },
    { type: 'comment', start: 'btn-comment-start', stop: 'btn-comment-stop', reason: 'comment-reason' },
    { type: 'ai', start: 'btn-ai-start', stop: 'btn-ai-stop', reason: 'ai-reason' },
    { type: 'live', start: 'btn-live-start', stop: 'btn-live-stop', reason: 'live-reason' },
  ];
  function taskRunning(snap, type) {
    const r = (snap && snap.runtime) || {};
    if (type === 'ai') return Boolean(snap && snap.ai && snap.ai.enabled);
    if (type === 'live') return Boolean(snap && snap.live && snap.live.watching);
    const tasks = r.tasks || {};
    return Object.keys(tasks).some(k => k.endsWith(':' + type) && tasks[k] === 'running');
  }
  function listenerRunning(snap) {
    const tasks = ((snap && snap.runtime) || {}).tasks || {};
    return Object.keys(tasks).some(k => k.endsWith(':listener') && tasks[k] === 'running');
  }
  function blockedReason(snap) {
    const r = (snap && snap.runtime) || {};
    const act = (snap && snap.active) || {};
    if (!(act.identity || r.identity)) return '请先在「打开中控台」完成达人（巨量百应）或抖店商家的授权';
    if (!r.connected) return '中控台尚未连接：先到「打开中控台」点「连接中控台」';
    return '';
  }
  function syncTaskUi(snap) {
    for (const t of TASK_TOGGLES) {
      const on = taskRunning(snap, t.type);
      const start = $(t.start), stop = $(t.stop), reason = $(t.reason);
      const why = on ? '' : blockedReason(snap);
      if (start) {
        start.hidden = on;
        // 忙碌态（点击请求期间）优先于 blockedReason：绝不能被 syncTaskUi 覆写回可点。
        start.disabled = Boolean(why) || start.dataset.busy === '1';
        if (why) start.setAttribute('aria-describedby', t.reason);
        else start.removeAttribute('aria-describedby');
      }
      if (stop) stop.hidden = !on;
      if (reason) { reason.hidden = !why; reason.textContent = why; }
    }
    for (const tab of ['popup', 'comment', 'ai', 'live']) {
      const item = tabButtons.find(b => b.dataset.tab === tab);
      if (!item) continue;
      const on = tab === 'ai' ? (taskRunning(snap, 'ai') || listenerRunning(snap)) : taskRunning(snap, tab);
      item.dataset.running = on ? '1' : '';
    }
  }
  function renderStatusBar(snap) {
    const r = (snap && snap.runtime) || {};
    const act = (snap && snap.active) || {};
    const idn = act.identity || ((r.connected || r.authorized) ? r.identity : null);
    const idEl = $('sb-identity');
    if (idEl) {
      const acc = act.accountId || r.accountId || '';
      idEl.textContent = idn ? identityLabel(idn) + (acc ? ' · ' + acc : '') : '未选择身份';
      idEl.dataset.tone = idn ? 'ok' : 'warn';
    }
    const connEl = $('sb-conn');
    if (connEl) {
      connEl.textContent = r.connected ? '已连接中控台' : r.authorized ? '已授权未连接' : '未授权';
      connEl.dataset.tone = r.connected ? 'ok' : r.authorized ? 'warn' : 'muted';
    }
    const taskEl = $('sb-tasks');
    if (taskEl) {
      const bits = [];
      const n = runningTaskCount(r);
      if (n) bits.push('任务 ' + n);
      if (snap && snap.ai && snap.ai.enabled) bits.push('AI 回复');
      if (snap && snap.live && snap.live.watching) bits.push('开播探测');
      taskEl.textContent = bits.length ? '运行中：' + bits.join(' / ') : '无运行任务';
      taskEl.dataset.tone = bits.length ? 'ok' : 'muted';
    }
    // 平台不支持时首屏就说清楚：不要等用户点了授权才抛「未找到浏览器」
    const pb = $('platform-banner');
    if (pb) {
      if (r.platformBlocked) { pb.hidden = false; pb.textContent = r.platformBlocked; }
      else { pb.hidden = true; pb.textContent = ''; }
    }
    renderIrrevChip(snap && snap.redPacket && snap.redPacket.irreversible);
    syncTaskUi(snap);
  }
  $('sb-irrev').onclick = () => showTab('redpacket');

  // 切换活动身份：有任务/授权时先提示，用户确认后才停旧身份再切
  async function switchTo(identity) {
    const cur = activeIdentity;
    const target = targetAccountId();
    if (!cur || cur === identity) return true;
    const d = await api('/api/identity/switch', { identity, accountId: target });
    if (d.ok) {
      activeAccountId = d.data?.accountId || target;
      renderAccountDisplay();
      const n = d.data?.discardedPending || 0;
      if (n) setStatus('auth-status', `已切换并作废 ${n} 条待确认 AI 回复`);
      return true;
    }
    if (d.status === 409 || d.code === 'NEED_STOP') {
      const stopped = (d.blockers || []).map(b => b.kind === 'task'
        ? ({ popup: '商品讲解', comment: '自动发言', listener: '评论监听' }[b.type] || b.type)
        : '扫码授权').join('、');
      const ok2 = confirm(`当前活动身份是${identityLabel(cur)}，还有未结束的操作：${stopped || '（见提示）'}。\n是否停止它们并切换到${identityLabel(identity)}？`);
      if (!ok2) return false;
      const forced = await api('/api/identity/switch', { identity, accountId: target, force: true });
      if (!forced.ok) { setError('auth-error', forced.error); return false; }
      activeAccountId = forced.data?.accountId || target;
      renderAccountDisplay();
      const dp = forced.data?.discardedPending || 0;
      setStatus('auth-status', `已停止${identityLabel(cur)}的未结束操作并切换到${identityLabel(identity)}` + (dp ? `，作废 ${dp} 条待确认 AI 回复` : ''));
      return true;
    }
    setError('auth-error', d.error);
    return false;
  }
  async function startAuthorize(identity) {
    setError('auth-error', '');
    if (!await switchTo(identity)) return;
    const target = targetAccountId();
    pendingIdentity = identity;
    pendingAccountId = target;
    renderIdentityState();
    setError('auth-error', '');
    setStatus('auth-status', `正在启动${identityLabel(identity)}授权窗口（账号 ${target}），请在窗口内扫码…`);
    // 失败/超时/异常都必须清掉 pendingIdentity，否则界面一直显示「正在授权」，
    // 而服务端其实早就没有在途授权了（再点「取消授权」只会得到「没有进行中的授权」）。
    try {
      let d = await api('/api/authorize', { identity, accountId: target });
      // 重新授权会关闭当前中控台页面：有任务在跑时服务端拒绝，用户确认后才以 force 重试
      if (!d.ok && d.code === 'NEED_STOP') {
        if (!confirm(d.error + '\n\n是否停止这些任务并继续授权？')) {
          setStatus('auth-status', '已取消授权：任务继续运行');
          return;
        }
        setStatus('auth-status', '正在停止任务并重新打开授权窗口…');
        d = await api('/api/authorize', { identity, accountId: target, force: true });
      }
      if (!d.ok) {
        setError('auth-error', d.error);
        setStatus('auth-status', `${identityLabel(identity)}授权未完成`);
        return;
      }
      activeIdentity = d.data?.identity || identity;
      activeAccountId = d.data?.accountId || target;
      currentAuthorizeUrl = d.data?.authorizeUrl || null;
      setStatus('auth-status', `${identityLabel(activeIdentity)}授权成功：${d.data?.name || '抖音账号'}（账号 ${activeAccountId}）。请点「连接中控台」`);
      // 授权正是写 cookie 的时刻：这里没落盘就等于下次必须重扫，当场说清
      if (d.data && d.data.persisted === false) setError('auth-error', persistWarning(d.data));
    } finally {
      pendingIdentity = null;
      pendingAccountId = null;
      renderAccountDisplay();
      renderIdentityState();
    }
  }
  // 显式切换账号：同身份下只允许一个活动账号，切换后旧账号的任务/候选必须已经收干净
  $('btn-account-switch').onclick = async () => {
    const identity = requireIdentity();
    if (!identity) return;
    const next = targetAccountId();
    setError('auth-error', '');
    if (activeAccountId === next) { setStatus('auth-status', `当前已是账号 ${next}`); return; }
    const d = await api('/api/identity/switch', { identity, accountId: next });
    if (!d.ok) {
      setError('auth-error', d.error);
      if (d.status === 409 || d.code === 'NEED_STOP') setStatus('auth-status', '还有未结束的操作，请先停止后再切换账号');
      return;
    }
    activeAccountId = d.data?.accountId || next;
    renderAccountDisplay();
    const n = d.data?.discardedPending || 0;
    setStatus('auth-status', `已切换到账号 ${activeAccountId}` + (n ? `，作废 ${n} 条待确认 AI 回复` : '') + '（需要重新点「连接中控台」）');
  };
  $('btn-authorize-talent').onclick = () => startAuthorize('talent');
  $('btn-authorize-merchant').onclick = () => startAuthorize('merchant');
  $('btn-authorize-cancel').onclick = async () => {
    setError('auth-error', '');
    const target = pendingIdentity || activeIdentity;
    // 打「正在授权的那条账号」：同身份为另一账号授权时，活动账号还是旧的，
    // 用 accountId() 会取消失败（服务端按 身份::账号 定位在途授权）。
    const d = await api('/api/authorize/cancel', { identity: target || undefined, accountId: pendingAccountId || accountId() });
    setStatus('auth-status', d.ok ? `已取消${identityLabel(target)}授权` : '');
    if (!d.ok) setError('auth-error', d.error);
  };
  // 连接：目标账号有在跑的任务时，服务端返回 409 NEED_STOP（不悄悄刷新页面打断任务）。
  // 用户确认后才以 force 重试——「停止任务并连接」是一个显式的二次决定。
  async function requestConnect(identity, target, force) {
    return api('/api/connect', { identity, accountId: target, headless: $('auth-headless').checked, force: force === true });
  }
  $('btn-connect').onclick = async () => {
    const identity = requireIdentity();
    if (!identity) return;
    if (!await switchTo(identity)) return;
    const target = targetAccountId();
    setError('auth-error', ''); setStatus('auth-status', `正在连接${identityLabel(identity)}中控台（账号 ${target}）…`);
    let d = await requestConnect(identity, target, false);
    if (!d.ok && d.code === 'NEED_STOP') {
      if (!confirm(d.error + '\n\n是否停止这些任务并继续连接？')) {
        setStatus('auth-status', '已取消连接：任务继续运行');
        return;
      }
      setStatus('auth-status', '正在停止任务并重新连接…');
      d = await requestConnect(identity, target, true);
    }
    if (!d.ok) {
      // 连接失败要用服务端真实状态刷新界面：绝不能继续显示「已连接」
      activeAccountId = null;
      renderAccountDisplay();
      setError('auth-error', d.error);
      setStatus('auth-status', `${identityLabel(identity)}连接失败`);
      const fresh = await api('/api/state');
      if (fresh.ok) applyState(fresh.data);
      return;
    }
    activeIdentity = d.data?.identity || identity;
    activeAccountId = d.data?.accountId || target;
    renderAccountDisplay();
    renderIdentityState();
    setStatus('auth-status', (d.data?.already ? '已连接（无需重复连接）' : '已连接') +
      `${identityLabel(activeIdentity)}：${d.data?.name || '抖音账号'}（账号 ${activeAccountId}）`, 'ok');
    // 连上了但没存住：会话仍可用，但必须当场告诉用户重启后要重扫，并给出处置办法
    if (d.data && d.data.persisted === false) {
      setError('auth-error', persistWarning(d.data));
      setStatus('auth-status', '已连接，但登录态没能写入本机：重启后需要重新扫码授权', 'warn');
    }
  };
  $('btn-disconnect').onclick = async () => {
    setError('auth-error', '');
    if (!confirm('「全部断开」会停止两个身份的所有任务并关闭浏览器窗口，不删除登录数据。确定继续？')) return;
    const d = await api('/api/disconnect', {});
    if (d.ok) { activeIdentity = null; pendingIdentity = null; currentAuthorizeUrl = null; activeAccountId = null; renderAccountDisplay(); }
    setStatus('auth-status', d.ok ? '已全部断开' : ''); if (!d.ok) setError('auth-error', d.error);
    renderIdentityState();
  };
  // 清除本身份：只影响当前身份这一条账号记录，另一身份完全不动
  $('btn-purge').onclick = async () => {
    const identity = requireIdentity();
    if (!identity) return;
    if (!confirm(`将只清除 ${identityLabel(identity)}/${accountId()} 在本机的登录数据（cookie/登录态），清除后必须重新扫码授权，不可恢复；另一身份不受影响。确定继续？`)) return;
    setError('auth-error', '');
    const d = await api('/api/purge', { identity, accountId: accountId() });
    if (d.ok) {
      if (activeIdentity === identity) { activeIdentity = null; currentAuthorizeUrl = null; }
      activeAccountId = null;
      renderAccountDisplay();
    }
    setStatus('auth-status', d.ok ? `已清除${identityLabel(identity)}本机登录数据` : ''); if (!d.ok) setError('auth-error', d.error);
    renderIdentityState();
  };
  // 清除全部：必须显式点这个按钮才会连另一个身份一起清
  $('btn-purge-all').onclick = async () => {
    if (!confirm('将清除达人（巨量百应）与抖店商家两个身份在本机的全部登录数据，并停止所有任务。清除后两个身份都必须重新扫码授权，不可恢复。确定继续？')) return;
    setError('auth-error', '');
    const d = await api('/api/purge', { scope: 'all' });
    if (d.ok) { activeIdentity = null; pendingIdentity = null; currentAuthorizeUrl = null; activeAccountId = null; renderAccountDisplay(); }
    setStatus('auth-status', d.ok ? '已清除全部身份的本机登录数据' : ''); if (!d.ok) setError('auth-error', d.error);
    renderIdentityState();
  };


  // ---- ④ 配置备份：导出 / 导入（不含登录态、凭据与运行态）----
  // 字段白名单、校验与版本号只有服务端一份（miniapp/node/lib/config-backup.mjs）：
  // 页面不复制任何字段清单，只负责选文件、展示服务端返回的「将覆盖哪些配置」，确认后再整包提交。
  let pendingBackup = null; // 已通过服务端预检的备份原文：确认后原样提交，不在页面里改字段
  function backupFileName(date) {
    const d = date || new Date();
    const p = (n) => String(n).padStart(2, '0');
    return 'douyin-live-config-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) +
      '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + '.json';
  }
  // 下载：内容就是服务端返回的信封，不在这里增删字段
  function downloadJson(name, obj) {
    const text = JSON.stringify(obj, null, 2);
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch {} }, 1000);
  }
  function backupSummaryLines(data) {
    const scopes = (data && Array.isArray(data.scopes)) ? data.scopes : [];
    if (!scopes.length) return ['备份里没有可导入的配置'];
    return scopes.map((s) => {
      const detail = (s.items || []).map((i) => i.label + ' ' + i.count + ' ' + (i.unit || '项')).join('、');
      return (s.label || s.scope) + '：' + (s.fields || 0) + ' 项' + (detail ? '（' + detail + '）' : '');
    });
  }
  function renderBackupPreview(data) {
    const box = $('cfg-import-preview');
    if (!box) return;
    box.textContent = '';
    const head = document.createElement('div');
    head.textContent = '将覆盖以下配置（合计 ' + ((data && data.totalFields) || 0) + ' 项）：';
    box.appendChild(head);
    for (const line of backupSummaryLines(data)) {
      const row = document.createElement('div');
      row.textContent = '· ' + line;
      box.appendChild(row);
    }
    const ignored = (data && Array.isArray(data.ignored)) ? data.ignored : [];
    if (ignored.length) {
      const warn = document.createElement('div');
      warn.textContent = '已忽略 ' + ignored.length + ' 处不在备份范围内的内容：' + ignored.join('；');
      box.appendChild(warn);
    }
    const apply = $('btn-cfg-import-apply');
    if (apply) apply.disabled = !(data && data.totalFields > 0);
  }
  function resetBackupUi() {
    pendingBackup = null;
    const preview = $('cfg-import-preview'); if (preview) preview.textContent = '';
    const apply = $('btn-cfg-import-apply'); if (apply) apply.disabled = true;
    const file = $('cfg-import-file'); if (file) file.value = '';
  }
  function backupErrorText(data) {
    const list = (data && Array.isArray(data.errors)) ? data.errors : [];
    if (!list.length) return (data && data.error) || '导入失败';
    return ((data && data.error) || '导入失败') + '；' + list.join('；');
  }
  $('btn-cfg-export').onclick = async () => {
    setError('cfg-error', '');
    setStatus('cfg-status', '正在生成备份…');
    // 导出同样显式声明身份：本应用的业务请求都由用户选择的身份发起；没有活动身份时也允许导出
    const d = await api('/api/config/export', { identity: ident() });
    if (!d.ok) { setError('cfg-error', d.error); setStatus('cfg-status', ''); return; }
    const name = backupFileName();
    downloadJson(name, d.data);
    const scopes = (d.data && d.data.data && d.data.data.configs) ? Object.keys(d.data.data.configs).length : 0;
    setStatus('cfg-status', '已导出 ' + name + '（AI 配置 + ' + scopes + ' 个账号的配置；不含登录态与运行态）', 'ok');
  };
  const cfgFile = $('cfg-import-file');
  if (cfgFile) {
    cfgFile.addEventListener('change', async () => {
      const file = cfgFile.files && cfgFile.files[0];
      if (!file) return;
      // 立即清空 value：校验失败后用户修改同一路径文件并重选时，浏览器才会再次触发 change
      cfgFile.value = '';
      pendingBackup = null;
      const apply = $('btn-cfg-import-apply'); if (apply) apply.disabled = true;
      const preview = $('cfg-import-preview'); if (preview) preview.textContent = '';
      setError('cfg-error', '');
      setStatus('cfg-status', '正在校验备份文件…');
      let text = '';
      try { text = await file.text(); }
      catch (e) { setError('cfg-error', '读取文件失败：' + (e && e.message ? e.message : e)); setStatus('cfg-status', ''); return; }
      let parsed = null;
      try { parsed = JSON.parse(text); }
      catch (e) { setError('cfg-error', '不是合法 JSON 文件：' + (e && e.message ? e.message : e)); setStatus('cfg-status', ''); return; }
      // 预检（dryRun）：服务端整包校验后返回「将覆盖哪些配置」，此时不写任何状态
      const d = await api('/api/config/import', { identity: ident(), backup: parsed, dryRun: true });
      if (!d.ok) {
        setError('cfg-error', backupErrorText(d));
        setStatus('cfg-status', '校验未通过，未写入任何配置');
        return;
      }
      pendingBackup = parsed;
      renderBackupPreview(d.data);
      setStatus('cfg-status', d.data && d.data.totalFields
        ? '校验通过：确认后会覆盖上面列出的配置'
        : '校验通过，但备份里没有可导入的配置');
    });
  }
  $('btn-cfg-import-apply').onclick = async () => {
    if (!pendingBackup) { setError('cfg-error', '请先选择备份文件'); return; }
    const apply = $('btn-cfg-import-apply'); if (apply) apply.disabled = true;
    setError('cfg-error', '');
    setStatus('cfg-status', '正在导入…');
    const d = await api('/api/config/import', { identity: ident(), backup: pendingBackup, dryRun: false });
    if (!d.ok) {
      setError('cfg-error', backupErrorText(d));
      setStatus('cfg-status', '导入失败，未写入任何配置');
      if (apply) apply.disabled = false;
      return;
    }
    // 导入会改写配置：清掉表单 dirty，让回填跟随服务端新值（否则用户看到的是旧编辑态）
    clearAllDirty();
    const ignored = (d.data && d.data.ignored) ? d.data.ignored.length : 0;
    resetBackupUi();
    setStatus('cfg-status', '导入完成：已覆盖 ' + ((d.data && d.data.totalFields) || 0) + ' 项配置' +
      (ignored ? '，忽略 ' + ignored + ' 处不在备份范围内的内容' : ''), 'ok');
    refreshStateSoon();
  };
