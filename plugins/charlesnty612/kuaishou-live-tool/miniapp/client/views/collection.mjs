// ---------------------------------------------------------------------------
// 自动采集（D1–D5）与自动补上架（D6）
//
// 界面只做三件事：把服务端下发的参数画成控件、把计数原样显示、把「为什么停」
// 与「从哪继续」写在同屏。任何「预计还剩几件」「大概什么时候跑完」都不在这里算——
// 那种估算一旦和服务端口径漂移，用户看到的就是假进度。
// ---------------------------------------------------------------------------

const collect = { account: '', presetFilled: false };

function renderCollectAccounts(data) {
  const sel = $('col-account');
  if (!sel) return;
  const accounts = data.accounts || [];
  const prev = collect.account || sel.value || '';
  if (!accounts.length) {
    sel.innerHTML = '<option value="">（先扫码添加账号）</option>';
    sel.value = '';
    collect.account = '';
    return;
  }
  sel.innerHTML = accounts.map((a) => '<option value="' + escapeHtml(a.id) + '">'
    + escapeHtml(a.nickname || a.label) + (a.status === 'online' ? '' : '（' + escapeHtml(STATUS_TEXT[a.status] || a.status) + '）')
    + '</option>').join('');
  const pick = accounts.some((a) => a.id === prev) ? prev : accounts[0].id;
  sel.value = pick;
  collect.account = pick;
}

const FAIL_KIND_TEXT = {
  session: '登录失效', rate_limit: '限流', network: '网络', platform: '平台拒绝', unknown: '未知',
};

function failKindsText(kinds) {
  const entries = Object.entries(kinds || {}).filter(([, n]) => Number(n) > 0);
  if (!entries.length) return '—';
  return entries.map(([k, n]) => (FAIL_KIND_TEXT[k] || k) + ' ' + n).join(' · ');
}

function collectNote(text, bad = false) {
  const el = $('col-note');
  if (!el) return;
  if (!text) { el.textContent = ''; el.classList.add('hidden'); return; }
  el.textContent = text;
  el.classList.remove('hidden');
  el.className = 'note' + (bad ? ' note-bad' : '');
}

function renderCollection(data) {
  const meta = data.collectionMeta || {};
  const id = collectAccountId();
  const view = (data.collection || {})[id] || null;
  const bl = (data.backlog || {})[id] || (view && view.backlog) || null;

  // 拆分预设与每词时长只在服务端给表时填一次（不覆盖用户已选的值）。
  const preset = $('col-preset');
  if (preset && !collect.presetFilled && Array.isArray(meta.presets) && meta.presets.length) {
    preset.innerHTML = meta.presets.map((x) => '<option value="' + escapeHtml(x.value) + '">'
      + escapeHtml(x.label) + '</option>').join('');
    preset.value = 'off';
    collect.presetFilled = true;
  }
  const hours = $('col-hours');
  if (hours && meta.hours && !hours.dataset.touched) hours.value = String(meta.hours.default);

  const rhythm = meta.rhythm || {};
  $('col-rhythm').textContent = '翻页 ' + Math.round((rhythm.searchIntervalMs || 0) / 1000) + 's · 换词 '
    + Math.round((rhythm.keywordSwitchMs || 0) / 1000) + 's · 空返退避 '
    + Math.round((rhythm.zeroDataBackoffMs || 0) / 1000) + 's';

  // ---- 关键词库 ----
  const kws = (view && view.keywords) || [];
  const kwMax = (view && view.keywordLimits && view.keywordLimits.keywordsMax) || 200;
  $('col-kw-meta').textContent = kws.length + ' / ' + kwMax;
  $('col-kw-list').innerHTML = kws.length
    ? kws.map((k) => '<li class="kw-chip"><span>' + escapeHtml(k) + '</span>'
      + '<button class="btn tiny danger-ghost" type="button" data-kw="' + escapeHtml(k) + '">删除</button></li>').join('')
    : '<li class="muted small">关键词库为空：先添加关键词，采集才有东西可搜。</li>';

  // ---- 状态与断点 ----
  const run = view && view.run;
  const running = Boolean(view && view.status === 'running');
  const paused = Boolean(view && (view.status === 'paused' || (!run && view.pauseReasonText)));
  const stopped = Boolean(view && view.status === 'stopped');
  const pill = $('col-state');
  pill.textContent = view ? (view.statusText || '未开始') : '未开始';
  // P2-11：app.css 只定义了 pill-ok / pill-wait / pill-bad，pill-warn 会落到裸 .pill（没有告警色）。
  pill.className = 'pill ' + (running ? 'pill-ok' : (paused ? 'pill-wait' : (stopped ? 'pill-bad' : 'pill-wait')));
  $('btn-col-start').disabled = running || paused;
  $('btn-col-pause').disabled = !running;
  $('btn-col-resume').disabled = !paused;
  $('btn-col-stop').disabled = !running && !paused;

  const jobBits = [];
  if (view) {
    jobBits.push('状态：' + (view.statusText || '未开始'));
    if (view.pauseReasonText) jobBits.push('暂停原因：' + view.pauseReasonText);
    if (view.resumeHint) jobBits.push('恢复后从哪继续：' + view.resumeHint);
    if (run && run.keyword) {
      jobBits.push('当前：「' + run.keyword + '」第 ' + run.groupIndex + '/' + run.groupCount + ' 组'
        + (run.round ? '（第 ' + (run.round + 1) + ' 轮）' : ''));
    }
    if (run && run.status === 'running' && run.waitMs) jobBits.push('下一拍约 ' + Math.round(run.waitMs / 1000) + ' 秒后');
  }
  $('col-job').textContent = jobBits.length ? jobBits.join(' · ') : '状态：—';

  // ---- 计数：累计口径（跨运行，来自本地库文件），不是本次内存计数 ----
  const totals = (view && view.totals) || {};
  $('col-fetched').textContent = totals.fetched || 0;
  $('col-accepted').textContent = totals.accepted || 0;
  $('col-dup').textContent = totals.duplicate || 0;
  $('col-gate').textContent = totals.belowMin || 0;
  $('col-invalid').textContent = totals.invalid || 0;
  $('col-fail').textContent = totals.failed || 0;
  $('col-group').textContent = run && run.keyword
    ? ('「' + run.keyword + '」' + run.groupIndex + '/' + run.groupCount + ' 组 · 本轮已入库 '
      + ((run.stats && run.stats.accepted) || 0) + ' 条')
    : '—';
  $('col-fail-kinds').textContent = failKindsText(run && run.stats && run.stats.failKinds);

  // ---- 补上架 ----
  const buckets = (bl && bl.buckets) || { pending: 0, shelved: 0, awaitingConfirm: 0, manual: 0, exhausted: 0 };
  const counters = (bl && bl.counters) || {};
  $('bl-pending').textContent = buckets.pending || 0;
  $('bl-shelved').textContent = counters.done || 0;
  $('bl-awaiting').textContent = buckets.awaitingConfirm || 0;
  $('bl-manual').textContent = buckets.manual || 0;
  $('bl-exhausted').textContent = buckets.exhausted || 0;
  $('bl-kinds').textContent = buckets.total
    ? ('本地库共 ' + buckets.total + ' 件 · 上架成功 ' + (buckets.shelved || 0) + ' 件')
    : '本地库还没有商品';
  const blPill = $('bl-state');
  blPill.textContent = (bl && bl.statusText) || '未开始';
  blPill.className = 'pill ' + (bl && bl.running ? 'pill-ok' : (bl && bl.paused ? 'pill-wait' : 'pill-wait'));
  // P1-35：备货正在负责上架时，补上架的启动/继续必须禁用（两条线共用同一个非幂等写）。
  const blOwner = (data.shelfOwner || {})[id] || null;
  const ownerBusy = Boolean(blOwner && blOwner.owner === 'stock');
  $('btn-bl-start').disabled = ownerBusy || Boolean(bl && (bl.running || bl.paused));
  $('btn-bl-pause').disabled = !(bl && bl.running);
  $('btn-bl-resume').disabled = ownerBusy || !(bl && bl.paused);
  $('btn-bl-stop').disabled = !(bl && (bl.running || bl.paused));
  const blNote = $('bl-note');
  if (bl && (bl.pauseReasonText || bl.message)) {
    blNote.textContent = [bl.pauseReasonText, bl.message, bl.resumeHint].filter(Boolean).join(' · ');
    blNote.classList.remove('hidden');
  } else {
    blNote.classList.add('hidden');
    blNote.textContent = '';
  }
}

function collectAccountId() {
  const sel = $('col-account');
  return (sel && sel.value) || collect.account || '';
}

async function collectionAction(path, body, okText, confirmText) {
  if (confirmText && !window.confirm(confirmText)) return;
  return withBusy(async () => {
    try {
      await api(path, { method: 'POST', body: Object.assign({ accountId: collectAccountId() }, body || {}) });
      if (okText) toast(okText, 'ok');
      collectNote('');
    } catch (e) {
      collectNote(e.message, true);
      toast(e.message, 'bad');
    }
    await loadState();
    await loadLogs();
  });
}

async function addKeywords() {
  const raw = $('col-kw-text').value.trim();
  if (!raw) { collectNote('请先填写关键词', true); return; }
  return withBusy(async () => {
    try {
      const out = await api('/api/collection/keywords/add', {
        method: 'POST', body: { accountId: collectAccountId(), text: raw },
      });
      $('col-kw-text').value = '';
      const dup = (out.exists || []).length;
      toast('已添加 ' + (out.added || []).length + ' 个关键词' + (dup ? '（' + dup + ' 个重复已跳过）' : ''), 'ok');
      collectNote('');
    } catch (e) {
      collectNote(e.message, true);
      toast(e.message, 'bad');
    }
    await loadState();
  });
}

async function removeKeyword(keyword) {
  return withBusy(async () => {
    try {
      await api('/api/collection/keywords/remove', {
        method: 'POST', body: { accountId: collectAccountId(), keyword },
      });
      toast('已删除关键词：' + keyword, 'ok');
    } catch (e) {
      collectNote(e.message, true);
    }
    await loadState();
  });
}

function startCollection() {
  const hours = Number($('col-hours').value) || undefined;
  const preset = $('col-preset').value || 'off';
  return collectionAction('/api/collection/start', { hours, preset }, '采集已开始',
    '开始自动采集？\n\n它会按关键词循环搜索平台商品池，去重后写入本地库（只读平台，不写平台）。\n'
    + '同一账号同时只允许一条任务链，若讲解轮换在跑会被拒绝。');
}

function pauseCollection() { return collectionAction('/api/collection/pause', {}, '采集已暂停'); }
function resumeCollection() { return collectionAction('/api/collection/resume', {}, '采集已继续'); }
function stopCollection() {
  return collectionAction('/api/collection/stop', {}, '采集已停止', '停止自动采集？\n\n停止是终态，之后要从头「开始采集」（已入库的商品不会丢）。');
}

function startBacklog() {
  return collectionAction('/api/backlog/start', {}, '补上架已开始',
    '开始自动补上架？\n\n它会对本地库里「已入库未上架」的商品逐条发起真实的加货架写请求（每条约 12 秒）。\n'
    + '结果未知时不会自动重发；明确失败累计到上限后不再自动重试。');
}
function pauseBacklog() { return collectionAction('/api/backlog/pause', {}, '补上架已暂停'); }
function resumeBacklog() { return collectionAction('/api/backlog/resume', {}, '补上架已继续'); }
function stopBacklog() { return collectionAction('/api/backlog/stop', {}, '补上架已停止'); }

// ================= 跟播互动（F 组）=================
// 状态一律以服务端为准：弹幕/回复/场控视图从 /api/state 读，界面不自己推导。
