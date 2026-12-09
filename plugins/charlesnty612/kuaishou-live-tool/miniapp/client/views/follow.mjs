const follow = {
  account: '', selectedCommentId: '', tab: 'replies',
  // 场控文案的编辑状态按账号记：换了账号就别拿上一个账号的半成品去覆盖新账号的库。
  fieldMsgsTouched: false, fieldMsgsTouchedAccount: '',
};

function followAccount() { return follow.account || live.account || catalog.account || ''; }

function renderFollowAccounts(data) {
  const sel = $('follow-account');
  const accounts = data.accounts || [];
  const prev = sel.value || follow.account || '';
  sel.innerHTML = accounts.map((a) => '<option value="' + escapeHtml(a.id) + '">'
    + escapeHtml(a.nickname || a.label) + '</option>').join('')
    || '<option value="">（先扫码添加账号）</option>';
  const keep = accounts.some((a) => a.id === prev) ? prev : (accounts[0] ? accounts[0].id : '');
  sel.value = keep;
  // 被动切号（当前账号没了、落到第一个）也要清编辑标记：文案属于上一个账号。
  if (keep !== prev) { follow.fieldMsgsTouched = false; follow.fieldMsgsTouchedAccount = ''; }
  follow.account = keep;
}

function dmStatusPill(view) {
  const el = $('dm-state');
  const st = view && view.status;
  const text = st === 'running' ? '监听中' : st === 'paused' ? '已暂停' : st === 'stopped' ? '已停止' : '未开始';
  el.textContent = text;
  el.className = 'pill ' + (st === 'running' ? 'pill-ok' : st === 'paused' ? 'pill-wait' : '');
  const note = $('dm-note');
  if (view && view.paused && (view.pauseReasonText || view.message)) {
    note.textContent = (view.pauseReasonText || '') + (view.message ? '：' + view.message : '');
    note.classList.remove('hidden');
  } else if (view && view.resumeHint) {
    note.textContent = view.resumeHint;
    note.classList.remove('hidden');
  } else note.classList.add('hidden');
  $('dm-progress').textContent = view
    ? '已见 ' + (view.seenCount || 0) + ' 条 · 新 ' + (view.newCount || 0) + ' · 自身过滤 ' + (view.selfSkipped || 0)
    : '';
}

// 自动回复的结果四态（sent / needs_confirm / rejected / aborted）：标签必须按 state 如实显示，
// 「有记录」不等于「已发出」——把待确认与失败都标成已回复，会让人以为这条回过了。
function replyMark(r) {
  const st = r && r.state;
  if (st === 'sent') return { text: '已回复', cls: '' };
  if (st === 'needs_confirm') return { text: '待确认', cls: ' dm-reply-warn' };
  if (st === 'aborted') return { text: '回复中止', cls: ' dm-reply-warn' };
  return { text: '回复失败', cls: ' dm-reply-bad' };
}

function renderDanmaku(data) {
  const view = (data.danmaku || {})[followAccount()] || null;
  dmStatusPill(view);
  const list = $('danmaku-list');
  const comments = view && view.lastComments ? view.lastComments : [];
  const replies = view && view.autoReplies ? view.autoReplies : [];
  $('dm-count').textContent = (view ? view.seenCount : 0) + ' 条';
  if (!comments.length) {
    list.innerHTML = '<li class="muted">暂无弹幕。开启监听后这里会滚动显示。</li>';
  } else {
    list.innerHTML = comments.slice().reverse().map((c) => {
      const cid = String(c && c.commentId || '');
      const user = escapeHtml(c && c.fromUserName || c && c.fromUserId || '观众');
      const text = escapeHtml(c && c.commentContent || '');
      const reply = replies.find((r) => r && String(r.comment && r.comment.commentId) === cid) || null;
      const mark = reply ? replyMark(reply) : null;
      const cls = (cid === follow.selectedCommentId ? ' selected' : '') + (mark ? ' dm-reply' : '');
      return '<li class="' + cls + '" data-cid="' + escapeHtml(cid) + '"><span class="dm-user">@' + user
        + '</span><span class="dm-text">' + text + '</span>'
        + (mark ? '<span class="dm-reply' + mark.cls + '">' + mark.text + '</span>' : '') + '</li>';
    }).join('');
  }
}

function renderReplies(data) {
  const rows = (data.replyKeywords || {})[followAccount()] || [];
  const body = $('reply-body');
  const empt = $('reply-empty');
  if (!rows.length) { body.innerHTML = ''; empt.classList.remove('hidden'); return; }
  empt.classList.add('hidden');
  body.innerHTML = rows.map((r) => '<tr data-kw-id="' + escapeHtml(r.id) + '">'
    + '<td><input type="checkbox" class="reply-pick" /></td>'
    + '<td>' + escapeHtml(r.keyword) + '</td>'
    + '<td>' + escapeHtml(r.replyContent !== undefined ? r.replyContent : r.reply_content) + '</td>'
    + '<td>' + (Number(r.enabled) === 1 ? '启用' : '停用') + '</td></tr>').join('');
}

function renderFieldMsgs(data) {
  const rows = (data.fieldMsgs || {})[followAccount()] || [];
  const el = $('field-msgs');
  // 只有「没编辑过」或「编辑的是当前账号」才刷新；编辑的是别的账号时保留用户手输的内容。
  if (!follow.fieldMsgsTouched || follow.fieldMsgsTouchedAccount !== followAccount()) {
    el.value = rows.filter((m) => Number(m.enabled) === 1)
      .sort((a, b) => Number(a.sort) - Number(b.sort))
      .map((m) => m.content).join('\n');
    follow.fieldMsgsTouched = false;
    follow.fieldMsgsTouchedAccount = '';
  }
  $('field-msgs-status').textContent = rows.filter((m) => Number(m.enabled) === 1).length + ' 条启用文案';
}

function fieldStatusPill(view) {
  const el = $('field-state');
  const st = view && view.status;
  const text = st === 'running' ? '场控中' : st === 'paused' ? '已暂停' : st === 'stopped' ? '已停止' : '未开始';
  el.textContent = text;
  el.className = 'pill ' + (st === 'running' ? 'pill-ok' : st === 'paused' ? 'pill-wait' : '');
  const note = $('field-note');
  if (view && view.paused && (view.pauseReasonText || view.message)) {
    note.textContent = (view.pauseReasonText || '') + (view.message ? '：' + view.message : '');
    note.classList.remove('hidden');
  } else if (view && view.resumeHint) {
    note.textContent = view.resumeHint;
    note.classList.remove('hidden');
  } else note.classList.add('hidden');
  $('field-idx').textContent = view && view.idx !== undefined ? (Number(view.idx) + 1) : '—';
  $('field-total').textContent = view && view.totalMsgs !== undefined ? view.totalMsgs : '—';
  $('field-round').textContent = view && view.round !== undefined ? view.round + 1 : '—';
  $('field-sent').textContent = view ? (view.sent || 0) + ' / ' + (view.failed || 0) : '—';
  $('field-resume').textContent = view && (view.resumeHint || view.pauseReasonText) ? (view.resumeHint || view.pauseReasonText) : '—';
}

function renderFieldControl(data) {
  fieldStatusPill((data.fieldControl || {})[followAccount()] || null);
}

function renderFollow(data) {
  renderFollowAccounts(data);
  renderDanmaku(data);
  renderReplies(data);
  renderFieldMsgs(data);
  renderFieldControl(data);
}

// P1-33：每个写入口对应的按钮。一批操作可能由多个按钮触发（例如「切换选中」「全部启用」
// 「全部停用」都打同一条 toggle 路径），这些都要一起置灰。
const FOLLOW_ACTION_BUTTONS = {
  '/api/follow/live/ensure': ['btn-follow-ensure'],
  '/api/follow/danmaku/start': ['btn-dm-start'],
  '/api/follow/danmaku/pause': ['btn-dm-pause'],
  '/api/follow/danmaku/resume': ['btn-dm-resume'],
  '/api/follow/danmaku/stop': ['btn-dm-stop'],
  '/api/follow/replies/add': ['btn-reply-add'],
  '/api/follow/replies/import': ['btn-reply-import-run'],
  '/api/follow/field-msgs/save': ['btn-field-save'],
  '/api/follow/field-control/start': ['btn-field-start'],
  '/api/follow/field-control/pause': ['btn-field-pause'],
  '/api/follow/field-control/resume': ['btn-field-resume'],
  '/api/follow/field-control/stop': ['btn-field-stop'],
};

// 请求在途把触发按钮置灰：只挡重复写而没有视觉反馈，用户会以为点了没反应。
// 结束后恢复「原来的值」，不用一律置 false——否则会覆盖按状态算出的禁用态。
async function withButtonsDisabled(ids, fn) {
  const btns = (Array.isArray(ids) ? ids : []).map((id) => $(id)).filter((el) => el && 'disabled' in el);
  const prev = btns.map((el) => el.disabled);
  for (const el of btns) el.disabled = true;
  try { return await fn(); } finally { btns.forEach((el, i) => { el.disabled = prev[i]; }); }
}

// P1-33：跟播区的写操作一律单飞。连点会重复 POST 非幂等接口（开始/停止/删除…），
// 第一次还没返回时第二次必须被挡住，而不是再发一遍。
async function followAction(path, body, okMsg) {
  return withBusy(() => withButtonsDisabled(FOLLOW_ACTION_BUTTONS[path], async () => {
    try {
      const data = await api(path, { method: 'POST', body: Object.assign({ accountId: followAccount() }, body || {}) });
      if (okMsg) toast(okMsg);
      await loadState();
      return data;
    } catch (e) { toast(e.message, 'bad'); return null; }
  }));
}

function ensureLiveId() {
  const raw = $('follow-live-id').value.trim();
  if (raw && !/^\d+$/.test(raw)) { toast('直播间 ID 必须是纯数字（不含字母、空格或符号）', 'bad'); return Promise.resolve(null); }
  return followAction('/api/follow/live/ensure', { liveId: raw }, '直播间 ID 已校验');
}
function dmStart() { return followAction('/api/follow/danmaku/start', {}, '弹幕监听已开启'); }
function dmPause() { return followAction('/api/follow/danmaku/pause', {}, '弹幕监听已暂停'); }
function dmResume() { return followAction('/api/follow/danmaku/resume', {}, '弹幕监听已继续'); }
function dmStop() { return followAction('/api/follow/danmaku/stop', {}, '弹幕监听已停止'); }

function pickedReplyIds() {
  return Array.from(document.querySelectorAll('#reply-body tr')).filter((tr) => {
    const box = tr.querySelector('.reply-pick'); return box && box.checked;
  }).map((tr) => tr.getAttribute('data-kw-id')).filter(Boolean);
}

function addReply() {
  const keyword = $('reply-keyword').value.trim();
  const replyContent = $('reply-content').value.trim();
  if (!keyword || !replyContent) { toast('关键字和回复内容都要填', 'bad'); return Promise.resolve(null); }
  return followAction('/api/follow/replies/add', { keyword, replyContent }, '关键词回复已添加').then((r) => {
    if (r) { $('reply-keyword').value = ''; $('reply-content').value = ''; }
    return r;
  });
}
// P1-33：批量规则操作改成顺序串行 + 一次汇总提示。
// 原来 Promise.all 并发发 N 条、每条 followAction 都 await loadState()（2N 次 /api/state），
// 且单条失败被 catch 吞成 null，末尾照样弹「已删除」——全失败也报成功。
async function runReplyBatch(path, bodies, okText, failText, buttonIds) {
  const accountId = followAccount();
  return withBusy(() => withButtonsDisabled(buttonIds, async () => {
    let ok = 0;
    let fail = 0;
    let firstErr = '';
    for (const body of bodies) {
      try {
        await api(path, { method: 'POST', body: Object.assign({ accountId }, body) });
        ok += 1;
      } catch (e) {
        fail += 1;
        if (!firstErr) firstErr = String(e && e.message ? e.message : e);
      }
    }
    if (fail === 0) toast(okText + '（' + ok + ' 条）', 'ok');
    else if (ok === 0) toast(failText + '：' + firstErr, 'bad');
    else toast(failText + '：成功 ' + ok + ' 条，失败 ' + fail + ' 条（' + firstErr + '）', 'bad');
    await loadState();
    return { ok, fail, firstErr };
  }));
}

function delReply() {
  const ids = pickedReplyIds();
  if (!ids.length) { toast('先勾选要删除的规则', 'bad'); return Promise.resolve(null); }
  return runReplyBatch('/api/follow/replies/delete', ids.map((id) => ({ id })), '已删除选中规则', '删除失败', ['btn-reply-del']);
}
function toggleReply() {
  const ids = pickedReplyIds();
  if (!ids.length) { toast('先勾选要切换的规则', 'bad'); return Promise.resolve(null); }
  const rows = (state.data && state.data.replyKeywords || {})[followAccount()] || [];
  const bodies = ids.map((id) => {
    const row = rows.find((r) => String(r.id) === String(id));
    return { id, enabled: !(row && Number(row.enabled) === 1) };
  });
  // 三个按钮都能触发同一条 toggle 路径：一起置灰。
  return runReplyBatch('/api/follow/replies/toggle', bodies, '已切换选中规则', '切换失败',
    ['btn-reply-toggle', 'btn-reply-enable-all', 'btn-reply-disable-all']);
}
function setAllReplies(enabled) {
  const rows = (state.data && state.data.replyKeywords || {})[followAccount()] || [];
  if (!rows.length) { toast('没有可操作的规则', 'bad'); return Promise.resolve(null); }
  return runReplyBatch('/api/follow/replies/toggle', rows.map((r) => ({ id: r.id, enabled })),
    enabled ? '已全部启用' : '已全部停用', enabled ? '批量启用失败' : '批量停用失败',
    ['btn-reply-toggle', 'btn-reply-enable-all', 'btn-reply-disable-all']);
}
function importReplies() {
  const text = $('reply-import-text').value;
  if (!text.trim()) { toast('先粘贴要导入的内容', 'bad'); return Promise.resolve(null); }
  return followAction('/api/follow/replies/import', { text }, '关键词已导入').then((r) => {
    if (r) { $('reply-import-text').value = ''; $('reply-import-text').classList.add('hidden'); $('reply-import-actions').classList.add('hidden'); }
    return r;
  });
}
function saveFieldMsgs() {
  // 编辑的是另一个账号的文案：拒绝写，避免把上一个账号的半成品存进当前账号。
  if (follow.fieldMsgsTouched && follow.fieldMsgsTouchedAccount && follow.fieldMsgsTouchedAccount !== followAccount()) {
    toast('场控文案与当前账号不一致，请切回编辑时的账号后再保存', 'bad');
    return Promise.resolve(null);
  }
  const text = $('field-msgs').value;
  return followAction('/api/follow/field-msgs/save', { text }, '场控文案已保存').then((r) => {
    if (r) { follow.fieldMsgsTouched = false; follow.fieldMsgsTouchedAccount = ''; }
    return r;
  });
}
function fieldStart() {
  const raw = $('field-interval').value.trim();
  if (raw === '') {
    toast('请填写场控间隔（3–3600 秒）', 'bad');
    return Promise.resolve(null);
  }
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds < 3 || seconds > 3600) {
    toast('场控间隔需在 3 到 3600 秒之间（当前：' + raw + '）', 'bad');
    return Promise.resolve(null);
  }
  // 界面填秒，接口收毫秒；服务端仍做同一口径校验，双重保险。
  return followAction('/api/follow/field-control/start', { intervalMs: seconds * 1000 }, '定时场控已开启');
}
function fieldPause() { return followAction('/api/follow/field-control/pause', {}, '定时场控已暂停'); }
function fieldResume() { return followAction('/api/follow/field-control/resume', {}, '定时场控已继续'); }
function fieldStop() { return followAction('/api/follow/field-control/stop', {}, '定时场控已停止'); }

function manualReply() {
  const commentId = follow.selectedCommentId;
  const content = $('manual-reply-text').value.trim();
  if (!commentId) { toast('先选中一条弹幕', 'bad'); return Promise.resolve(null); }
  if (!content) { toast('回复内容不能为空', 'bad'); return Promise.resolve(null); }
  // P0-16：手动回复是非幂等写，必须按四态如实展示；只有确认发出才清空输入，失败保留原文便于改词重试。
  // P1-33：这条入口不走 followAction，按钮置灰要在这里自己套（同一个助手，结束后恢复原值）。
  return withButtonsDisabled(['btn-manual-reply'], async () => {
    const note = $('manual-note');
    try {
      const r = await api('/api/follow/reply/manual', { method: 'POST', body: { accountId: followAccount(), commentId, content } });
      if (r.state === 'sent') {
        toast('手动回复已发送', 'ok');
        $('manual-reply-text').value = '';
        note.textContent = '已发送';
      } else if (r.state === 'needs_confirm') {
        toast('结果未知，待人工确认（未重发）', 'bad');
        note.textContent = '结果未知：这条可能已发出，请先到直播间核对，不要直接重发';
      } else if (r.state === 'aborted') {
        toast('回复已中止：' + String(r.message || '未发出'), 'bad');
        note.textContent = '未发出：' + String(r.message || '已中止');
      } else {
        toast('回复失败：' + String(r.message || '平台拒绝'), 'bad');
        note.textContent = '回复失败：' + String(r.message || '平台拒绝');
      }
      await loadState();
      return r;
    } catch (e) {
      toast(e.message, 'bad');
      note.textContent = '回复失败：' + e.message;
      return null;
    }
  });
}

function bindFollow() {
  $('follow-account').addEventListener('change', () => {
    follow.account = $('follow-account').value;
    follow.selectedCommentId = '';
    follow.fieldMsgsTouched = false;
    follow.fieldMsgsTouchedAccount = '';
    renderFollow(state.data || {});
  });
  $('btn-follow-ensure').addEventListener('click', () => { void ensureLiveId(); });
  $('btn-dm-start').addEventListener('click', () => { void dmStart(); });
  $('btn-dm-pause').addEventListener('click', () => { void dmPause(); });
  $('btn-dm-resume').addEventListener('click', () => { void dmResume(); });
  $('btn-dm-stop').addEventListener('click', () => { void dmStop(); });
  $('danmaku-list').addEventListener('click', (ev) => {
    const li = ev.target.closest('li[data-cid]');
    if (!li) return;
    follow.selectedCommentId = li.getAttribute('data-cid');
    $('manual-note').textContent = '已选中一条弹幕，输入内容后点「手动 @ 回复」';
    renderDanmaku(state.data || {});
  });
  $('btn-manual-reply').addEventListener('click', () => { void manualReply(); });
  $('btn-reply-add').addEventListener('click', () => { void addReply(); });
  $('btn-reply-del').addEventListener('click', () => { void delReply(); });
  $('btn-reply-toggle').addEventListener('click', () => { void toggleReply(); });
  $('btn-reply-enable-all').addEventListener('click', () => { void setAllReplies(true); });
  $('btn-reply-disable-all').addEventListener('click', () => { void setAllReplies(false); });
  $('btn-reply-import').addEventListener('click', () => {
    $('reply-import-text').classList.remove('hidden');
    $('reply-import-actions').classList.remove('hidden');
    $('reply-import-text').focus();
  });
  $('btn-reply-import-run').addEventListener('click', () => { void importReplies(); });
  $('btn-reply-import-cancel').addEventListener('click', () => {
    $('reply-import-text').classList.add('hidden');
    $('reply-import-actions').classList.add('hidden');
    $('reply-import-text').value = '';
  });
  document.querySelectorAll('.follow-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      follow.tab = tab.getAttribute('data-tab');
      document.querySelectorAll('.follow-tab').forEach((t) => t.classList.toggle('active', t === tab));
      $('follow-tab-replies').classList.toggle('hidden', follow.tab !== 'replies');
      $('follow-tab-field').classList.toggle('hidden', follow.tab !== 'field');
      if ($('follow-tab-ai')) $('follow-tab-ai').classList.toggle('hidden', follow.tab !== 'ai');
    });
  });
  $('field-msgs').addEventListener('input', () => {
    follow.fieldMsgsTouched = true;
    follow.fieldMsgsTouchedAccount = followAccount();
  });
  $('btn-field-save').addEventListener('click', () => { void saveFieldMsgs(); });
  $('btn-field-start').addEventListener('click', () => { void fieldStart(); });
  $('btn-field-pause').addEventListener('click', () => { void fieldPause(); });
  $('btn-field-resume').addEventListener('click', () => { void fieldResume(); });
  $('btn-field-stop').addEventListener('click', () => { void fieldStop(); });
}
