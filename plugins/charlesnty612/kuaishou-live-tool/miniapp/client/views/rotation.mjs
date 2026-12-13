// ---------------------------------------------------------------------------
// 讲解轮换（E1/E3/E4/E6）
//
// 界面只做两件事：把服务端的状态原样画出来，把按钮的可用性跟着状态走。
// 「看起来在跑其实停了」这类事故，根因几乎都是按钮可用性与真实状态脱钩——
// 所以这里的状态一律取自服务端下发的 view，不在本地猜。
// ---------------------------------------------------------------------------
const ROT_STATUS_LABEL = {
  idle: '未开始',
  running: '运行中',
  paused: '已暂停',
  stopped: '已停止',
};

function rotationOf() {
  const map = (state.data && state.data.rotation) || {};
  return map[liveAccount()] || null;
}

function idLabel(id, title) {
  if (!id) return '—';
  return String(id) + (title ? '（' + title + '）' : '');
}

function renderRotation() {
  const view = rotationOf();
  const pill = $('rot-state');
  const note = $('rot-note');
  const status = view ? view.status : 'idle';
  pill.textContent = ROT_STATUS_LABEL[status] || status;
  pill.className = 'pill ' + (status === 'running' ? 'pill-ok' : (status === 'paused' ? 'pill-wait' : (status === 'stopped' ? 'pill-bad' : 'pill-wait')));

  $('btn-rot-start').disabled = status === 'running' || status === 'paused' || state.busy;
  $('btn-rot-pause').disabled = status !== 'running' || state.busy;
  $('btn-rot-resume').disabled = status !== 'paused' || state.busy;
  $('btn-rot-stop').disabled = (status !== 'running' && status !== 'paused') || state.busy;

  if (!view) {
    $('rot-current').textContent = '—';
    $('rot-next').textContent = '—';
    $('rot-remaining').textContent = '0';
    $('rot-round').textContent = '—';
    $('rot-pace').textContent = '—';
    $('rot-pinned').textContent = '—';
    note.classList.add('hidden');
    return;
  }

  $('rot-current').textContent = idLabel(view.currentId, view.currentTitle);
  $('rot-next').textContent = idLabel(view.nextId, view.nextTitle);
  $('rot-remaining').textContent = String(view.remaining);
  $('rot-round').textContent = view.roundNo
    ? ('第 ' + view.roundNo + ' 轮 · 本轮已讲 ' + view.roundExplained + '/' + view.queueLength)
    : '—';
  const hold = Math.round((view.holdMs || 0) / 1000);
  $('rot-pace').textContent = view.tooFastStreak
    ? ('退避到 ' + Math.round((view.waitMs || 0) / 1000) + ' 秒（连续 ' + view.tooFastStreak + ' 次判过快，上限 '
      + Math.round((view.backoffMaxMs || 0) / 1000) + ' 秒）')
    : (hold ? ('每件约 ' + hold + ' 秒') : '—');
  $('rot-pinned').textContent = (view.pinned || []).length
    ? (view.pinned || []).map((id, i) => idLabel(id, (view.pinnedTitles || [])[i])).join('、')
    : '还没有出单升级的商品';

  if (view.reason) {
    note.textContent = view.reason;
    note.classList.remove('hidden');
  } else if (view.note) {
    note.textContent = view.note;
    note.classList.remove('hidden');
  } else {
    note.classList.add('hidden');
  }
}

// ---------------------------------------------------------------------------
// 长驻任务（S5）：暂停语义 / 游标 / 恢复前对账
//
// 这里只做「如实展示」：状态、暂停原因、恢复后从哪继续，全部取服务端下发的字段。
// 界面不推断「应该还在跑」——本应用的所有任务都比页面活得短，猜一定会猜错。
// ---------------------------------------------------------------------------
function jobPillClass(status) {
  if (status === 'running') return 'pill pill-ok';
  if (status === 'paused') return 'pill pill-wait';
  if (status === 'stopped') return 'pill pill-bad';
  return 'pill pill-wait';
}

function jobLine(label, value) {
  const k = document.createElement('span');
  k.className = 'job-k';
  k.textContent = label;
  const v = document.createElement('span');
  v.className = 'job-v';
  v.textContent = value || '—';
  return [k, v];
}

function renderJobs(data) {
  const list = $('jobs-list');
  const pill = $('jobs-state');
  const note = $('jobs-note');
  if (!list) return;
  const jobs = Array.isArray(data && data.jobs) ? data.jobs : [];

  const running = jobs.filter((j) => j.status === 'running').length;
  const paused = jobs.filter((j) => j.status === 'paused').length;
  if (pill) {
    pill.textContent = jobs.length
      ? (running + ' 个在跑 · ' + paused + ' 个暂停 · 共 ' + jobs.length + ' 个')
      : '还没有任务';
    pill.className = jobPillClass(running ? 'running' : (paused ? 'paused' : 'stopped'));
  }

  list.textContent = '';
  if (!jobs.length) {
    const li = document.createElement('li');
    li.className = 'job-row muted';
    li.textContent = '还没有长驻任务记录。开始讲解轮换后，这里会显示它的状态与断点。';
    list.appendChild(li);
    if (note) note.classList.add('hidden');
    return;
  }

  let resumedFrom = '';
  for (const job of jobs) {
    const li = document.createElement('li');
    li.className = 'job-row';
    const head = document.createElement('div');
    head.className = 'job-head';
    const name = document.createElement('strong');
    name.textContent = job.kindLabel || job.kind || '任务';
    const status = document.createElement('span');
    status.className = jobPillClass(job.status);
    status.textContent = job.statusText || job.status || '—';
    const who = document.createElement('span');
    who.className = 'muted small';
    who.textContent = job.account || job.accountId || '';
    head.appendChild(name);
    head.appendChild(status);
    head.appendChild(who);
    li.appendChild(head);

    const reason = job.pauseReasonText || (job.status === 'running' ? '没有暂停' : '—');
    for (const node of jobLine('暂停原因', reason)) li.appendChild(node);
    const hint = job.resumeHint || job.cursorSummary || (job.status === 'running' ? '按队列继续推进' : '—');
    for (const node of jobLine('恢复后从哪继续', hint)) li.appendChild(node);
    for (const node of jobLine('随窗口暂停', job.windowBound ? '是（窗口关闭时暂停）' : '否')) li.appendChild(node);
    if (job.status === 'paused' && !resumedFrom && job.resumeHint) resumedFrom = job.resumeHint;
    list.appendChild(li);
  }

  if (note) {
    if (paused) {
      note.textContent = '有任务处于暂停：' + resumedFrom;
      note.classList.remove('hidden');
    } else {
      note.classList.add('hidden');
    }
  }
}

/**
 * 窗口关闭前的尽力暂停。
 *
 * keepalive 让请求在页面卸载后仍有短暂机会发出；发不出去也没关系——下次启动的
 * 「owner 不一致 -> process_exit」对账会把残留的运行中收口，不依赖这一次请求成功。
 */
let suspendSent = false;
function suspendJobsOnLeave() {
  if (suspendSent) return;
  const jobs = (state.data && state.data.jobs) || [];
  if (!jobs.some((j) => j.status === 'running' && j.windowBound)) return;
  suspendSent = true;
  try {
    fetch('/api/jobs/suspend', {
      method: 'POST',
      keepalive: true,
      headers: { 'content-type': 'application/json', 'x-miniapp-request': '1' },
      body: JSON.stringify({ reason: 'window_closed' }),
    });
  } catch { /* 卸载阶段的失败无从展示，交给启动对账 */ }
}

async function rotationAction(path, okText, confirmText) {
  if (state.busy) { toast('上一个操作还没结束，请稍候'); return; }
  if (confirmText && !window.confirm(confirmText)) return;
  state.busy = true;
  renderRotation();
  const reqAccount = liveAccount();
  try {
    const data = await livePost(path);
    if (state.data) {
      state.data.rotation = state.data.rotation || {};
      state.data.rotation[reqAccount] = data;
    }
    if (reqAccount === liveAccount()) renderRotation();
    toast(okText, 'ok');
    await loadLogs();
    void loadState(); // SSE 不可用时的兜底：任务卡片也能追平
  } catch (e) {
    toast(e.message, 'bad');
    if (reqAccount === liveAccount()) {
      const note = $('rot-note');
      note.textContent = e.message;
      note.classList.remove('hidden');
    }
  } finally {
    state.busy = false;
    renderRotation();
  }
}

function startRotation() {
  return rotationAction('/api/rotation/start', '轮换已开始',
    '开始讲解轮换？\n\n它会按队列自动切换讲解商品（覆盖语义，没有「结束讲解」这一步）。\n'
    + '每次切换都是一次真实的平台写操作；直播流消失或平台判过快时会自动停下。');
}

function pauseRotation() {
  return rotationAction('/api/rotation/pause', '轮换已暂停');
}

function resumeRotation() {
  return rotationAction('/api/rotation/resume', '轮换已继续');
}

function stopRotation() {
  return rotationAction('/api/rotation/stop', '轮换已停止');
}
