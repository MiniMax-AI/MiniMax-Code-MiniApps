/**
 * 夜蹬之王 · 面板逻辑。
 *
 * 只做三件事：把 /api/state 画出来、把表单写回 /api/*、把错误说人话。
 * 页面不持有任何业务状态：判定、锁、记账都在 Node 层，这里看到的一切都来自快照。
 * 所有来自服务端的文本都走 textContent，绝不拼 HTML。
 */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const pad = (n) => String(n).padStart(2, '0');

  // ── 小工具 ────────────────────────────────────────────────────────────

  function el(tag, props, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props ?? {})) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key === 'dataset') Object.assign(node.dataset, value);
      else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
      else if (value === true) node.setAttribute(key, '');
      else node.setAttribute(key, String(value));
    }
    for (const child of children.flat()) {
      if (child === null || child === undefined || child === false) continue;
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  function fmtClock(ms) {
    if (!ms) return '—';
    const d = new Date(ms);
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }

  function fmtDateTime(ms) {
    if (!ms) return '—';
    const d = new Date(ms);
    return (
      d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
    );
  }

  function fmtMinutes(seconds) {
    if (!seconds || seconds <= 0) return '已过';
    const minutes = Math.ceil(seconds / 60);
    if (minutes < 60) return minutes + ' 分钟';
    const hours = Math.floor(minutes / 60);
    return hours + ' 小时 ' + (minutes % 60) + ' 分';
  }

  function toLocalInput(ms) {
    if (ms === null || ms === undefined || ms === '') return '';
    const d = new Date(Number(ms));
    if (Number.isNaN(d.getTime())) return '';
    return (
      d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes())
    );
  }

  function fromLocalInput(text) {
    if (!text) return null;
    const ms = new Date(text).getTime();
    return Number.isFinite(ms) ? ms : null;
  }

  function numOrUndefined(text) {
    const trimmed = String(text ?? '').trim();
    if (trimmed === '') return undefined;
    const value = Number(trimmed);
    return Number.isFinite(value) ? value : undefined;
  }

  function meterLevel(window) {
    if (!window) return 'unknown';
    if (window.unlimited) return 'ok';
    if (window.exhausted) return 'bad';
    const remaining = window.remainingPercent;
    if (remaining === null || remaining === undefined) return 'unknown';
    if (remaining <= 0) return 'bad';
    if (remaining < 20) return 'warn';
    return 'ok';
  }

  /** 距离下一次窗口刷新还有多久：官方样式是「4 小时 42 分钟后重置」。 */
  function fmtUntil(ms) {
    if (!ms) return '没有刷新时间';
    const diff = Number(ms) - Date.now();
    if (diff <= 0) return '即将刷新';
    const minutes = Math.floor(diff / 60_000);
    if (minutes < 60) return minutes + ' 分钟后重置';
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return hours + ' 小时 ' + (minutes % 60) + ' 分钟后重置';
    const days = Math.floor(hours / 24);
    return days + ' 天 ' + (hours % 24) + ' 小时后重置';
  }

  // ── 与 Node 层说话 ────────────────────────────────────────────────────

  async function api(path, { method = 'GET', body } = {}) {
    let response;
    try {
      response = await fetch(path, {
        method,
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      const error = new Error('连不上应用进程（可能已停止），重新打开 Mini App 再试。');
      error.code = 'NETWORK';
      throw error;
    }
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (response.status === 401) {
      const error = new Error('页面凭据已过期（应用重启过）。请刷新本页面或重新打开 Mini App。');
      error.code = 'UNAUTHORIZED';
      throw error;
    }
    if (!response.ok || !payload || payload.ok !== true) {
      const error = new Error(payload?.error ?? '请求失败（HTTP ' + response.status + '）');
      error.code = payload?.code ?? 'HTTP_' + response.status;
      throw error;
    }
    return payload.data;
  }

  // ── 页面状态 ──────────────────────────────────────────────────────────

  let snapshot = null;
  let journalEntries = [];
  let journalFilter = 'default';
  let resumeDirty = false;
  let cardDirty = false;
  let approveArmedAt = 0;
  let approveTimer = null;
  let autoArmedAt = 0;
  let autoTimer = null;
  let upstreamCards = null;
  let upstreamCardsError = null;
  let refreshTimer = null;
  let countdownTimer = null;
  let grantHoursDirty = false;
  let busy = false;
  let editingTaskId = null;
  let editingTaskPrompt = '';

  function toast(message, kind = 'ok') {
    const node = el('div', { class: 'toast toast-' + kind, text: message });
    $('toasts').append(node);
    setTimeout(() => node.remove(), kind === 'error' ? 6000 : 4000);
  }

  function showAlert(message) {
    const node = $('alert');
    if (!message) {
      node.hidden = true;
      node.textContent = '';
      return;
    }
    node.textContent = message;
    node.hidden = false;
  }

  function setBusy(value) {
    busy = value;
    for (const id of ['btn-refresh', 'btn-approve', 'btn-dismiss', 'btn-sync-cards', 'btn-auto-on', 'btn-auto-off']) {
      const node = $(id);
      if (node) node.disabled = value;
    }
  }

  /** 统一的写操作入口：失败就把原因摆到页面上，不静默。 */
  async function act(label, run) {
    if (busy) return;
    setBusy(true);
    try {
      const result = await run();
      showAlert('');
      return result;
    } catch (error) {
      showAlert(label + '失败：' + error.message);
      toast(label + '失败', 'error');
      return null;
    } finally {
      setBusy(false);
    }
  }

  // ── 顶部与状态区 ──────────────────────────────────────────────────────

  function renderStatus() {
    const quota = snapshot.quota;
    const evaluation = snapshot.evaluation ?? { resume: { state: 'blocked', reason: '' }, headline: '' };
    const config = snapshot.config;
    const primary = quota && quota.ok ? quota.primary : null;

    $('banner-headline').textContent = evaluation.headline || '—';
    const detail = evaluation.resume?.reason ?? '';
    const detailNode = $('banner-detail');
    detailNode.textContent = detail;
    detailNode.hidden = !detail;

    const problems = collectProblems();
    let dotState = 'ok';
    if (!quota || !quota.ok || snapshot.stateError) dotState = 'bad';
    else if (snapshot.pendingReset || problems.length > 0 || evaluation.resume?.state === 'waiting') dotState = 'warn';
    $('status-dot').dataset.state = dotState;

    $('dryrun-note').hidden = config.dryRun !== true;

    renderQuotaRow('five', primary?.fiveHour ?? null);
    renderQuotaRow('weekly', primary?.weekly ?? null);

    $('quota-read-at').textContent =
      quota && quota.ok ? '读于 ' + fmtClock(quota.fetchedAtMs) : '读不到额度：' + (quota?.error ?? '未知原因');

    const ledger = snapshot.ledger;
    $('fact-cards').textContent = ledger
      ? ledger.usableCardCount + ' 张可用 / 共 ' + ledger.cards.length + ' 张'
      : snapshot.ledgerError
        ? '账本不可用'
        : '—';

    const state = snapshot.state ?? {};
    $('fact-daemon').textContent = state.lastSweepMs
      ? fmtClock(state.lastSweepMs) + '（' + (state.lastSweepSource ?? '未知来源') + '，共 ' + state.sweepCount + ' 轮）'
      : '尚未运行';

    const warnNode = $('warnings');
    warnNode.textContent = problems.join('\n');
    warnNode.hidden = problems.length === 0;
  }

  /** 官方订阅额度页的排法：名字 + 何时重置 + 已用进度条 + 总额度/已用。 */
  function renderQuotaRow(id, window) {
    const row = $('row-' + id);
    const fill = $(id + '-fill');
    const figure = $(id + '-figure');
    const reset = $(id + '-reset');
    row.dataset.level = meterLevel(window);
    if (!window) {
      fill.style.width = '0%';
      figure.textContent = '读不到';
      reset.textContent = '—';
      return;
    }
    if (window.unlimited) {
      fill.style.width = '100%';
      figure.textContent = '不限量';
      reset.textContent = '这个窗口不限量';
      return;
    }
    const remaining = typeof window.remainingPercent === 'number' ? window.remainingPercent : null;
    const used = remaining == null ? 0 : Math.max(0, Math.min(100, 100 - remaining));
    fill.style.width = used + '%';
    figure.textContent =
      remaining == null
        ? window.exhausted
          ? '已用尽'
          : '正常'
        : '总额度 100% · 已用 ' + Math.round(used) + '%';
    reset.textContent = window.endMs ? fmtUntil(window.endMs) : '没有刷新时间';
  }

  function collectProblems() {
    const out = [];
    for (const item of snapshot.configErrors ?? []) out.push('配置错误：' + item);
    if (snapshot.stateError) out.push('状态文件：' + snapshot.stateError);
    if (snapshot.ledgerError) out.push('账本：' + snapshot.ledgerError);
    for (const issue of snapshot.ledger?.issues ?? []) out.push('账本：' + issue);
    if (snapshot.tasksError) out.push('任务：' + snapshot.tasksError);
    for (const warning of snapshot.decision?.reset?.warnings ?? []) out.push(warning);
    return out;
  }

  // ── 待确认刷卡 ────────────────────────────────────────────────────────

  function renderPending() {
    const pending = snapshot.pendingReset;
    const card = $('pending-card');
    if (!pending) {
      card.hidden = true;
      resetApproveArm();
      return;
    }
    card.hidden = false;
    const windowName = pending.window === 'fiveHour' ? '5 小时额度' : '周额度';
    $('pending-text').textContent =
      windowName +
      '剩余 ' +
      Number(pending.remainingPercent).toFixed(2) +
      '% ≤ 阈值 ' +
      Number(pending.thresholdPercent).toFixed(2) +
      '%，建议核销' +
      cardDisplayName(pending) +
      '。';
    const hints = [];
    if (snapshot.config.dryRun) hints.push('演练模式开启：确认后不会真的核销，只写日志。');
    if (!snapshot.cards?.apiEnabled) hints.push('官方重置卡通道未开启，确认了也核销不了。');
    hints.push('确认时会重新读一次额度再判定；条件不再成立就自动作废，不会刷卡。');
    $('pending-hint').textContent = hints.join(' ');
  }

  function resetApproveArm() {
    approveArmedAt = 0;
    if (approveTimer) clearTimeout(approveTimer);
    approveTimer = null;
    $('btn-approve').textContent = '确认刷卡';
  }

  async function onApprove() {
    if (busy) return;
    const now = Date.now();
    if (now - approveArmedAt > 4000) {
      approveArmedAt = now;
      $('btn-approve').textContent = '再点一次确认（4 秒内）';
      if (approveTimer) clearTimeout(approveTimer);
      approveTimer = setTimeout(resetApproveArm, 4000);
      return;
    }
    resetApproveArm();
    const data = await act('确认刷卡', () => api('api/reset/approve', { method: 'POST' }));
    if (!data) return;
    applyState(data.state);
    const result = data.result ?? {};
    if (result.triggered && result.dryRun) toast('演练模式：未真的核销重置卡');
    else if (result.triggered && result.ok) toast('已核销重置卡');
    else if (result.triggered) toast('核销失败：' + (result.detail ?? result.code ?? '未知原因'), 'error');
    else toast(result.reason ?? '待确认的刷卡已作废');
    await refreshJournal();
  }

  async function onDismiss() {
    const state = await act('忽略刷卡', () => api('api/reset/dismiss', { method: 'POST' }));
    if (!state) return;
    applyState(state);
    toast('已忽略这张待确认刷卡');
    await refreshJournal();
  }

  // ── 官方重置卡与自动核销 ──────────────────────────────────────────────

  /**
   * 卡名：官方控制台里的「额度重置」用的就是完全重置，接口本身也只有完全重置这一种，
   * source_type 说的是卡从哪儿发（签到 / 全员），不是重置范围。界面上不显示卡号。
   */
  function cardDisplayName(card) {
    return '完全重置卡';
  }

  function fmtDay(ms) {
    const d = new Date(ms);
    return pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  /** 卡号不是给人看的：把 4 位以上的数字串抹掉，只留「卡」这个说法。 */
  function scrubCardIds(text) {
    return String(text ?? '')
      .replace(/(卡)\s*\d{4,}/g, '$1')
      .replace(/\b\d{4,}\b/g, '卡');
  }

  function resetAutoArm() {
    autoArmedAt = 0;
    if (autoTimer) clearTimeout(autoTimer);
    autoTimer = null;
    $('btn-auto-on').textContent = '打开自动核销';
  }

  function renderAutoCard() {
    const config = snapshot?.config ?? {};
    const auto = snapshot?.autoSpend ?? {};
    // 授权是人给的（面板按钮），演练模式是另一个开关，两个都过才算真的武装。
    const authorized = auto.authorized === true;
    const dryRun = config.dryRun === true;
    const armed = authorized && !dryRun;
    const pickedAuto = config.resetMode === 'auto';
    // 授权到期就失效：默认 8 小时、最长 24 小时，过了得重新点一次。
    const until = Number(auto.authorizedUntilMs);
    // 过期与否以服务端给的为准，本地只做兜底（快照最多滞后一个刷新周期）。
    const expired = auto.expired === true || (Number.isFinite(until) && until > 0 && until <= Date.now());
    const grantHours = Number(auto.grantHours) || Number(auto.nextGrantHours) || 8;
    const leftMs = authorized ? Math.max(0, until - Date.now()) : 0;
    const tag = $('auto-tag');
    tag.textContent = armed ? '已打开' : authorized ? '演练中' : expired ? '已过期' : '未打开';
    tag.className = armed ? 'tag tag-bad' : 'tag tag-warn';
    $('auto-desc').textContent = armed
      ? '自动核销已打开：额度跌破阈值时会直接用掉最早到期的那张重置卡，不再等你点确认。核销不可撤销。授权还有 ' +
        fmtLeft(leftMs) +
        '（有效期 ' +
        grantHours +
        ' 小时），到点自动失效。'
      : authorized
        ? '已授权自动核销，但演练模式开着：现在只会写日志，不会真的核销。要真的核销，请到「续跑队列」页底部的「开发选项」里关掉演练模式。授权还有 ' +
          fmtLeft(leftMs) +
          '。'
        : expired
          ? pickedAuto
            ? '授权已过期，自动核销已停下，不会再刷卡；下一轮巡检会把模式落回人工确认。想继续就再点一次按钮重新授权。'
            : '授权已过期，已自动落回人工确认，不会再刷卡。想继续就再点一次按钮重新授权。'
          : pickedAuto
            ? '配置里选了自动核销，但没有人在面板上授权过，所以不会核销，只会给人出建议。要真的自动核销，点下面的按钮（两步确认）。'
            : '打开后，额度跌破阈值就会自动用掉最早到期的那张重置卡，不再等你点确认。核销不可撤销。授权默认 ' +
              grantHours +
              ' 小时，到点自动失效。';
    $('btn-auto-on').hidden = authorized;
    // 过期了也留着「改回人工确认」：把配置里的 auto 落回 manual，状态才干净。
    $('btn-auto-off').hidden = !authorized && !expired && !pickedAuto;
    // 时长选择器：显示的是「下次授权」的时长（配置里的值），用户自己改过就别覆盖。
    const hoursSelect = $('cfg-grant-hours');
    if (hoursSelect && !grantHoursDirty) syncGrantHoursSelect(Number(auto.nextGrantHours) || grantHours);
    const warnTtl = $('auto-warn-ttl');
    if (warnTtl) {
      warnTtl.textContent = armed ? '授权还有 ' + fmtLeft(leftMs) + '（有效期 ' + grantHours + ' 小时），到点自动失效。' : '';
    }

    // 自动核销开着的时候，整个面板要看得出来：红色渐变底 + 标题后的黄色提醒
    document.body.classList.toggle('auto-armed', armed);
    const warn = $('auto-warn');
    if (warn) warn.hidden = !armed;
    renderCountdown();
  }

  /**
   * 标题右侧的倒计时：只在真的武装着的时候显示。
   * 授权过期、或者配置被改回人工确认，都不显示——否则标题上跑着一个
   * 「剩余 07:59:xx」，底下却写着「未打开」，两处自相矛盾。
   */
  function renderCountdown() {
    const node = $('grant-countdown');
    if (!node) return;
    const auto = snapshot?.autoSpend ?? {};
    const until = Number(auto.authorizedUntilMs);
    if (auto.authorized !== true || !Number.isFinite(until) || until <= 0) {
      node.hidden = true;
      node.textContent = '';
      return;
    }
    node.hidden = false;
    const left = until - Date.now();
    if (left <= 0) {
      node.textContent = '授权已过期';
      node.dataset.state = 'expired';
      return;
    }
    const total = Math.floor(left / 1000);
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    node.textContent = '自动核销剩余 ' + pad(hours) + ':' + pad(minutes) + ':' + pad(total % 60);
    node.dataset.state = 'active';
  }

  /** 剩余时间的人话：不到一小时就说分钟，免得出现「还有 0 小时」。 */
  function fmtLeft(ms) {
    const total = Math.max(0, Math.floor(Number(ms) / 60_000));
    const hours = Math.floor(total / 60);
    const minutes = total % 60;
    if (hours <= 0) return minutes + ' 分钟';
    return hours + ' 小时' + (minutes > 0 ? ' ' + minutes + ' 分' : '');
  }

  /** 面板上选的授权时长（小时）：夹在 1~24 之间。下拉框空着就按配置里的值算。 */
  function grantHoursChoice() {
    const raw = String($('cfg-grant-hours')?.value ?? '').trim();
    const value = Number(raw);
    if (raw === '' || !Number.isFinite(value)) return Number(snapshot?.autoSpend?.nextGrantHours) || 8;
    return Math.min(24, Math.max(1, Math.round(value)));
  }

  /**
   * 把下拉框对齐到配置里的时长。
   * 配置可能是手改的（比如 7 小时），下拉里没这一项：不补的话框会变空，
   * 而空框会被当成 1 小时，于是授权时长悄悄变成 1 小时。
   */
  function syncGrantHoursSelect(hours) {
    const select = $('cfg-grant-hours');
    if (!select) return;
    const value = String(hours);
    const known = Array.from(select.options).some((option) => option.value === value);
    if (!known) select.append(el('option', { value, text: value + ' 小时' }));
    select.value = value;
  }

  function renderUpstreamCards() {
    const body = $('cards-body');
    const note = $('cards-note');
    body.replaceChildren();
    const api = snapshot?.cards ?? {};
    if (!api.apiEnabled) {
      note.textContent = '宿主令牌通道未启用：到「重置卡与账本」页的「重置卡设置」里勾选「允许用宿主令牌通道读取并核销官方重置卡」。';
      note.hidden = false;
      return;
    }
    if (upstreamCardsError) {
      note.textContent = '读不到官方重置卡：' + upstreamCardsError;
      note.hidden = false;
      return;
    }
    if (!upstreamCards) {
      note.textContent = '还没读过官方重置卡。点「从官方拉取」读一次。';
      note.hidden = false;
      return;
    }
    note.hidden = true;
    if (upstreamCards.length === 0) {
      body.append(el('li', { class: 'row-item card-row' }, el('p', { class: 'row-why', text: '官方账号里没有可用重置卡。' })));
      return;
    }
    for (const card of upstreamCards) {
      const usable = card.usable === true;
      const head = el('div', { class: 'row-head' }, el('p', { class: 'row-title', text: cardDisplayName(card) }));
      if (card.expireTimeMs) {
        head.append(el('span', { class: 'pill', text: fmtDay(card.expireTimeMs) + ' 到期' }));
      }
      if (!usable) {
        const expired = Boolean(card.expireTimeMs) && card.expireTimeMs <= Date.now();
        head.append(el('span', { class: expired ? 'tag tag-bad' : 'tag', text: expired ? '已过期' : '不可用' }));
      }
      const main = el('div', { class: 'row-main' }, head);
      if (typeof card.label === 'string' && card.label !== '') {
        main.append(el('p', { class: 'row-note' }, el('span', { class: 'note-label', text: card.label })));
      }
      body.append(el('li', { class: 'row-item card-row', dataset: { usable: usable ? 'true' : 'false' } }, main));
    }
  }

  async function loadUpstreamCards() {
    try {
      const data = await api('api/cards');
      upstreamCards = data.cards ?? [];
      upstreamCardsError = null;
    } catch (error) {
      upstreamCards = null;
      upstreamCardsError = error.message;
    }
    renderUpstreamCards();
  }

  async function onSyncCards() {
    const data = await act('同步重置卡', () => api('api/cards/sync', { method: 'POST' }));
    if (!data) return;
    applyState(data.state);
    await loadUpstreamCards();
    toast('已从官方同步重置卡');
    await refreshJournal();
  }

  async function onAutoOn() {
    if (busy) return;
    const hours = grantHoursChoice();
    const now = Date.now();
    if (now - autoArmedAt > 4000) {
      autoArmedAt = now;
      $('btn-auto-on').textContent = '再点一次确认：' + hours + ' 小时（4 秒内）';
      if (autoTimer) clearTimeout(autoTimer);
      autoTimer = setTimeout(resetAutoArm, 4000);
      return;
    }
    resetAutoArm();
    const state = await act('打开自动核销', () => api('api/auto/arm', { method: 'POST', body: { hours } }));
    if (!state) return;
    applyState(state);
    toast('自动核销已打开：有效期 ' + hours + ' 小时，到点自动失效');
    await refreshJournal();
  }

  async function onAutoOff() {
    const state = await act('改回人工确认', () => api('api/auto/disarm', { method: 'POST' }));
    if (!state) return;
    applyState(state);
    toast('已改回人工确认');
    await refreshJournal();
  }

  // ── 分区标签 ──────────────────────────────────────────────────────────

  function selectTab(name) {
    for (const tab of document.querySelectorAll('.tab')) {
      const active = tab.dataset.tab === name;
      tab.setAttribute('aria-selected', active ? 'true' : 'false');
      tab.tabIndex = active ? 0 : -1;
    }
    for (const panel of document.querySelectorAll('.panel')) {
      panel.hidden = panel.id !== 'panel-' + name;
    }
    if (name === 'reset') {
      void loadUpstreamCards();
    }
  }

  // ── 续跑队列 ──────────────────────────────────────────────────────────

  const STATUS_TEXT = {
    pending: '待续跑',
    resumed: '已续跑',
    failed: '失败',
    cancelled: '已取消',
    unknown: '结果未知',
  };
  const STATUS_CLASS = {
    pending: 'tag',
    resumed: 'tag tag-ok',
    failed: 'tag tag-bad',
    cancelled: 'tag',
    unknown: 'tag tag-warn',
  };

  function taskWhy(task, evaluation, nowMs) {
    if (task.status === 'pending') {
      if (task.claimPid > 0 && nowMs - task.claimAtMs < 10 * 60 * 1000) return '正在续跑…';
      if (task.nextAttemptMs && task.nextAttemptMs > nowMs) return '将在 ' + fmtClock(task.nextAttemptMs) + ' 重试';
      if (evaluation?.resume?.state === 'waiting') return evaluation.resume.reason;
      if (evaluation?.resume?.state === 'blocked') return evaluation.resume.reason;
      if (snapshot.config.autoResume === false) return '自动续跑已关闭，只有点「续跑」才会发指令';
      return '等额度恢复后自动续跑';
    }
    if (task.status === 'resumed') return '已续跑于 ' + fmtDateTime(task.resumedAtMs);
    if (task.status === 'failed') return task.lastError ?? '续跑失败';
    if (task.status === 'unknown') return task.lastError ?? '续跑结果未知，未自动重试';
    return '已取消';
  }

  function renderTasks() {
    const tasks = snapshot.tasks ?? [];
    const body = $('tasks-body');
    body.replaceChildren();
    const nowMs = snapshot.tsMs ?? Date.now();
    const pendingCount = tasks.filter((task) => task.status === 'pending').length;
    $('count-queue').textContent = String(pendingCount);
    $('tasks-empty').hidden = tasks.length > 0;

    const summary = $('queue-summary');
    if (snapshot.config.autoResume === false) summary.textContent = '自动续跑已关闭：队列里的任务只在你点「续跑」时发指令。';
    else if (snapshot.config.dryRun) summary.textContent = '演练模式：额度恢复后只写日志，不会真的发续跑指令。';
    else summary.textContent = '额度恢复后，按顺序把续跑指令送进这些任务。';

    for (const task of tasks) {
      const actions = el('div', { class: 'row-actions-group' });
      if (task.status === 'pending' || task.status === 'failed') {
        actions.append(
          el('button', { class: 'btn btn-mini', type: 'button', text: '续跑', onclick: () => void onRunTask(task.taskId) }),
        );
        // 只有会话续跑才有「续跑指令」可改；执行器命令的老任务带的是 note，不是 prompt。
        if (task.kind === 'session') {
          actions.append(
            el('button', { class: 'btn btn-mini', type: 'button', text: '改指令', onclick: () => onStartTaskEdit(task) }),
          );
        }
        actions.append(
          el('button', { class: 'btn btn-mini', type: 'button', text: '取消', onclick: () => void onCancelTask(task.taskId) }),
        );
      }
      actions.append(
        el('button', {
          class: 'btn btn-mini btn-danger',
          type: 'button',
          text: '移除',
          onclick: () => void onRemoveTask(task.taskId),
        }),
      );

      const head = el('div', { class: 'row-head' }, el('p', { class: 'row-title', text: task.title }), [
        el('span', { class: 'tag', text: task.kind === 'session' ? '会话续跑' : '执行器命令' }),
        el('span', { class: STATUS_CLASS[task.status] ?? 'tag', text: STATUS_TEXT[task.status] ?? task.status }),
      ]);

      const main = el('div', { class: 'row-main' }, head);
      const detail = task.kind === 'session' ? task.prompt : task.note;
      if (detail) main.append(el('p', { class: 'row-prompt', text: detail }));
      main.append(el('p', { class: 'row-why', text: taskWhy(task, snapshot.evaluation, nowMs) }));

      const item = el('li', { class: 'row-item' }, main, actions);
      if (editingTaskId === task.taskId) item.append(taskEditPanel(task));
      body.append(item);
    }
  }

  /** 行内改续跑指令：同一时刻只展开一个编辑区。 */
  function onStartTaskEdit(task) {
    editingTaskId = task.taskId;
    editingTaskPrompt = task.prompt ?? '';
    renderTasks();
  }

  function closeTaskEdit() {
    editingTaskId = null;
    editingTaskPrompt = '';
    renderTasks();
  }

  function taskEditPanel(task) {
    const textarea = el('textarea', {
      class: 'task-edit-prompt',
      rows: '3',
      maxlength: '2000',
      oninput: (event) => {
        editingTaskPrompt = event.target.value;
      },
    });
    textarea.value = editingTaskPrompt;
    return el(
      'div',
      { class: 'task-edit' },
      textarea,
      el(
        'div',
        { class: 'form-actions' },
        el('button', {
          type: 'button',
          class: 'btn btn-primary btn-mini',
          dataset: { act: 'save' },
          text: '保存指令',
          onclick: () => void onSaveTaskPrompt(task.taskId),
        }),
        el('button', {
          type: 'button',
          class: 'btn btn-mini',
          dataset: { act: 'cancel' },
          text: '取消',
          onclick: () => closeTaskEdit(),
        }),
      ),
    );
  }

  async function onSaveTaskPrompt(taskId) {
    const prompt = editingTaskPrompt.trim();
    const state = await act('保存指令', () =>
      api('api/tasks/' + encodeURIComponent(taskId) + '/edit', { method: 'POST', body: { prompt } }),
    );
    if (!state) return;
    applyState(state);
    closeTaskEdit();
    toast('指令已更新');
    await refreshJournal();
  }

  async function onRunTask(taskId) {
    const data = await act('续跑', () => api('api/tasks/' + encodeURIComponent(taskId) + '/run', { method: 'POST' }));
    if (!data) return;
    applyState(data.state);
    const result = data.result ?? {};
    if (result.ok) toast('已向「' + (result.title ?? taskId) + '」发送续跑指令');
    else toast((result.detail ?? '续跑未成功') + (result.code ? '（' + result.code + '）' : ''), 'error');
    await refreshJournal();
  }

  async function onCancelTask(taskId) {
    const state = await act('取消任务', () => api('api/tasks/' + encodeURIComponent(taskId) + '/cancel', { method: 'POST' }));
    if (!state) return;
    applyState(state);
    toast('已取消');
    await refreshJournal();
  }

  async function onRemoveTask(taskId) {
    const state = await act('移除任务', () =>
      api('api/tasks/' + encodeURIComponent(taskId), { method: 'DELETE' }),
    );
    if (!state) return;
    applyState(state);
    toast('已移除');
    await refreshJournal();
  }

  function setComposer(open) {
    $('task-form').hidden = !open;
    $('panel-queue').dataset.composer = open ? 'open' : 'closed';
    $('btn-toggle-task-form').setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      void loadSessions();
      $('task-prompt').value = snapshot?.config?.resumePrompt ?? '';
    }
  }

  async function loadSessions() {
    const select = $('task-session');
    try {
      const data = await api('api/sessions');
      const sessions = data.sessions ?? [];
      select.replaceChildren();
      if (sessions.length === 0) {
        select.append(el('option', { value: '', text: '没有可选会话' }));
        return;
      }
      select.append(el('option', { value: '', text: '选择一个会话…' }));
      for (const session of sessions) {
        const label = (session.title ?? '未命名会话') + (session.status === 'running' ? '（运行中）' : '');
        select.append(el('option', { value: session.sessionId, text: label }));
      }
    } catch (error) {
      select.replaceChildren(el('option', { value: '', text: '读不到会话列表' }));
      toast(error.message, 'error');
    }
  }

  async function onSubmitTask(event) {
    event.preventDefault();
    const select = $('task-session');
    const sessionId = select.value;
    if (!sessionId) {
      toast('先选一个目标会话', 'error');
      return;
    }

    const option = select.selectedOptions?.[0];
    const label = option ? option.textContent : '';
    const title = label.endsWith('（运行中）') ? label.slice(0, label.length - '（运行中）'.length).trim() : label.trim();

    const body = { kind: 'session', sessionId };
    const prompt = $('task-prompt').value.trim();
    if (prompt) body.prompt = prompt;
    if (title) body.title = title;

    const state = await act('加入队列', () => api('api/tasks', { method: 'POST', body }));
    if (!state) return;
    applyState(state);
    $('task-prompt').value = '';
    setComposer(false);
    toast('已加入队列');
    await refreshJournal();
  }

  // ── 重置卡与账本 ──────────────────────────────────────────────────────

  function renderResetPanel() {
    const decision = snapshot.decision?.reset;
    const verdict = $('reset-verdict');
    if (!decision) {
      verdict.dataset.verdict = 'unknown';
      verdict.textContent = '—';
    } else if (decision.shouldReset === true && decision.card) {
      verdict.dataset.verdict = 'ok';
      verdict.textContent = '建议使用';
    } else {
      verdict.dataset.verdict = 'no';
      verdict.textContent = '不建议使用';
    }
    $('reset-reason').textContent = decision?.reason ?? '—';
    const list = $('reset-blockers');
    list.replaceChildren();
    for (const blocker of decision?.blockers ?? []) list.append(el('li', { text: blocker }));

    $('reset-cooldown').textContent = fmtMinutes(decision?.cooldownRemainingSeconds ?? 0);
    $('reset-backoff').textContent = fmtMinutes(decision?.backoffRemainingSeconds ?? 0);
    $('reset-natural').textContent =
      decision?.naturalResetInMinutes === null || decision?.naturalResetInMinutes === undefined
        ? '读不到'
        : decision.naturalResetInMinutes + ' 分钟后';
    $('reset-card').textContent = decision?.card
      ? cardDisplayName(decision.card) + (decision.card.expireTimeMs ? '（' + fmtDay(decision.card.expireTimeMs) + ' 到期）' : '')
      : '无可用卡';

    const state = snapshot.state ?? {};
    $('reset-last').textContent = state.lastResetMs ? fmtDateTime(state.lastResetMs) : '从未';
    const lastResult = state.lastResetResult ?? '—';
    $('reset-result').textContent = scrubCardIds(lastResult);
    $('reset-result').title = lastResult;
  }

  // ── 设置 ──────────────────────────────────────────────────────────────

  /** 滑块的分钟数 → 右侧说明文字。 */
  function updatePollLabel() {
    const node = $('cfg-poll-value');
    const slider = $('cfg-poll');
    if (!node || !slider) return;
    const minutes = Number(slider.value) || 0;
    node.textContent = minutes + ' 分钟';
  }

  function fillResumeConfig(config) {
    $('cfg-auto').checked = config.autoResume === true;
    $('cfg-prompt').value = config.resumePrompt ?? '';
    $('cfg-dispatch-model').value = config.dispatchModel ?? '';
    $('cfg-resume-threshold').value = String(config.resumeQuotaThresholdPercent ?? '');
    $('cfg-max-resume').value = String(config.maxResumeAttempts ?? '');
    $('cfg-night').checked = config.nightWindow?.enabled === true;
    $('cfg-night-start').value = config.nightWindow?.start ?? '23:00';
    $('cfg-night-end').value = config.nightWindow?.end ?? '07:00';
    const pollMinutes = Math.max(1, Math.min(60, Math.round((config.pollSeconds ?? 1800) / 60)));
    $('cfg-poll').value = String(pollMinutes);
    updatePollLabel();
    $('cfg-dry-run').checked = config.dryRun === true;
  }

  function fillCardConfig(config) {
    $('cfg-reset-enabled').checked = config.resetCardEnabled === true;
    $('cfg-card-api').checked = config.cardApiEnabled === true;
    $('cfg-reset-threshold').value = String(config.resetThresholdPercent ?? '');
    $('cfg-reset-window').value = config.resetWindow === 'fiveHour' ? 'fiveHour' : 'weekly';
    $('cfg-reset-cooldown').value = String(config.resetCooldownMinutes ?? '');
    $('cfg-skip-before').value = String(config.skipBeforeResetMinutes ?? '');
    $('cfg-ledger-age').value = String(config.maxLedgerAgeMinutes ?? '');
    $('cfg-max-reset').value = String(config.maxResetAttempts ?? '');
  }

  function renderSettings() {
    const executor = snapshot.executor ?? {};
    const cards = snapshot.cards ?? {};
    $('executor-note').textContent =
      '执行器命令只能手改配置文件，只服务续跑（Agent 建 command 任务时走它）：续跑 ' +
      (executor.resumeConfigured ? '已配置' : '未配置') +
      '。宿主令牌通道：' +
      (cards.apiEnabled ? '已允许' : '未允许') +
      (cards.apiAvailable ? '' : '（本进程没有这个接口）') +
      '。';
    const issues = [...(snapshot.configErrors ?? []), ...(snapshot.configNotices ?? [])];
    const node = $('config-issues');
    node.textContent = issues.join('\n');
    node.hidden = issues.length === 0;
    if (!resumeDirty) fillResumeConfig(snapshot.config);
    if (!cardDirty) fillCardConfig(snapshot.config);
  }

  function markResumeDirty() {
    resumeDirty = true;
    const node = $('config-dirty');
    if (node) node.hidden = false;
  }

  function markCardDirty() {
    cardDirty = true;
    const node = $('config-dirty-card');
    if (node) node.hidden = false;
  }

  async function onSubmitResumeConfig(event) {
    event.preventDefault();
    const pollMinutes = Number($('cfg-poll').value);
    const changes = {
      autoResume: $('cfg-auto').checked,
      resumePrompt: $('cfg-prompt').value.trim(),
      dispatchModel: $('cfg-dispatch-model').value.trim(),
      maxResumeAttempts: numOrUndefined($('cfg-max-resume').value),
      resumeQuotaThresholdPercent: numOrUndefined($('cfg-resume-threshold').value),
      nightWindow: {
        enabled: $('cfg-night').checked,
        start: $('cfg-night-start').value,
        end: $('cfg-night-end').value,
      },
      pollSeconds: Number.isFinite(pollMinutes) && pollMinutes > 0 ? Math.round(pollMinutes) * 60 : 1800,
      dryRun: $('cfg-dry-run').checked,
    };
    const state = await act('保存续跑设置', () => api('api/config', { method: 'POST', body: { config: changes } }));
    if (!state) return;
    resumeDirty = false;
    const dirty = $('config-dirty');
    if (dirty) dirty.hidden = true;
    applyState(state);
    toast('续跑设置已保存');
    await refreshJournal();
  }

  async function onSubmitCardConfig(event) {
    event.preventDefault();
    const changes = {
      resetCardEnabled: $('cfg-reset-enabled').checked,
      cardApiEnabled: $('cfg-card-api').checked,
      resetThresholdPercent: numOrUndefined($('cfg-reset-threshold').value),
      resetCooldownMinutes: numOrUndefined($('cfg-reset-cooldown').value),
      resetWindow: $('cfg-reset-window').value === 'fiveHour' ? 'fiveHour' : 'weekly',
      skipBeforeResetMinutes: numOrUndefined($('cfg-skip-before').value),
      maxLedgerAgeMinutes: numOrUndefined($('cfg-ledger-age').value),
      maxResetAttempts: numOrUndefined($('cfg-max-reset').value),
    };
    const state = await act('保存重置卡设置', () => api('api/config', { method: 'POST', body: { config: changes } }));
    if (!state) return;
    cardDirty = false;
    const dirty = $('config-dirty-card');
    if (dirty) dirty.hidden = true;
    applyState(state);
    toast('重置卡设置已保存');
    await refreshJournal();
  }

  // ── 记录 ──────────────────────────────────────────────────────────────

  const KIND_LABEL = {
    sweep: '判定',
    resume: '续跑',
    task: '任务',
    reset: '重置',
    dismiss: '重置',
    ledger: '账本',
    config: '设置',
    error: '问题',
    corrupt: '问题',
  };

  /** 重要记录只认字段，不认文案：续跑成功、重置卡真的核销了。 */
  function isImportantEntry(entry) {
    if (entry.kind === 'resume' && entry.ok === true) return true;
    if (entry.kind === 'reset' && entry.triggered === true && entry.result && entry.result.ok === true) return true;
    return false;
  }

  function kindLabel(entry) {
    if (entry.kind === 'resume' && entry.ok === true) return '续跑成功';
    if (entry.kind === 'reset' && entry.triggered === true && entry.result && entry.result.ok === true) return '重置卡使用';
    return KIND_LABEL[entry.kind] ?? entry.kind ?? '—';
  }

  function renderJournal() {
    const body = $('journal-body');
    body.replaceChildren();
    const onlyImportant = journalFilter !== 'all';
    const rows = journalEntries
      .filter((entry) => (onlyImportant ? isImportantEntry(entry) : true))
      .slice()
      .reverse();
    $('journal-empty').hidden = rows.length > 0;
    $('journal-summary').textContent = onlyImportant
      ? '默认只看续跑成功与重置卡使用，当前显示 ' + rows.length + ' 条。'
      : '最近 ' + journalEntries.length + ' 条判定与操作记录，新的在上。';
    for (const entry of rows) {
      body.append(
        el(
          'li',
          { class: 'journal-row' },
          el('span', { class: 'journal-time', text: entry.tsMs ? fmtDateTime(entry.tsMs) : '—' }),
          el('span', { class: 'journal-kind', text: kindLabel(entry) }),
          el('span', { class: 'journal-message', text: scrubCardIds(entry.message) }),
        ),
      );
    }
  }

  async function refreshJournal() {
    try {
      journalEntries = await api('api/journal?limit=80');
      renderJournal();
    } catch (error) {
      $('journal-summary').textContent = '读不到记录：' + error.message;
    }
  }

  // ── 快照 ──────────────────────────────────────────────────────────────

  function applyState(state) {
    if (!state) return;
    snapshot = state;
    renderStatus();
    renderPending();
    renderTasks();
    renderResetPanel();
    renderSettings();
    renderAutoCard();
    renderUpstreamCards();
  }

  async function refreshState() {
    try {
      const state = await api('api/state');
      showAlert('');
      applyState(state);
    } catch (error) {
      showAlert('读取状态失败：' + error.message);
    }
  }

  async function onSweep() {
    if (busy) return;
    setBusy(true);
    try {
      const data = await api('api/sweep', { method: 'POST' });
      showAlert('');
      applyState(data.state);
      if (snapshot?.cards?.apiEnabled) void loadUpstreamCards();
      const report = data.report ?? {};
      const parts = [report.evaluation?.headline ?? '已判定'];
      if (report.reset?.awaitingApproval) parts.push('生成待确认刷卡');
      else if (report.reset?.triggered && report.reset.dryRun) parts.push('演练模式：会核销一张重置卡（未执行）');
      else if (report.reset?.triggered) parts.push(report.reset.ok ? '已核销重置卡' : '核销失败：' + report.reset.code);
      if (report.resume?.dryRun && report.resume?.attempted === 0 && report.evaluation?.resume?.state === 'due') {
        parts.push('演练模式：未真的续跑');
      } else if (report.resume?.attempted) {
        parts.push('续跑 ' + report.resume.resumed + '/' + report.resume.attempted + ' 成功');
      }
      toast(parts.join(' · '), report.ok === false ? 'error' : 'ok');
      await refreshJournal();
    } catch (error) {
      showAlert('判定失败：' + error.message);
      toast('判定失败', 'error');
      await refreshState();
    } finally {
      setBusy(false);
    }
  }

  // ── 接线 ──────────────────────────────────────────────────────────────

  function wire() {
    $('btn-refresh').addEventListener('click', () => void onSweep());
    $('btn-approve').addEventListener('click', () => void onApprove());
    $('btn-dismiss').addEventListener('click', () => void onDismiss());
    $('btn-sync-cards').addEventListener('click', () => void onSyncCards());
    $('btn-auto-on').addEventListener('click', () => void onAutoOn());
    $('btn-auto-off').addEventListener('click', () => void onAutoOff());
    $('auto-warn-jump').addEventListener('click', () => selectTab('reset'));

    for (const tab of document.querySelectorAll('.tab')) {
      tab.addEventListener('click', () => selectTab(tab.dataset.tab));
      tab.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
        const tabs = [...document.querySelectorAll('.tab')];
        const index = tabs.indexOf(tab);
        const next = tabs[(index + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
        next.focus();
        selectTab(next.dataset.tab);
      });
    }

    $('btn-toggle-task-form').addEventListener('click', () => setComposer($('task-form').hidden));
    $('btn-empty-add').addEventListener('click', () => setComposer(true));
    $('btn-cancel-task-form').addEventListener('click', () => setComposer(false));
    $('btn-reload-sessions').addEventListener('click', () => void loadSessions());
    $('task-form').addEventListener('submit', (event) => void onSubmitTask(event));

    const resumeForm = $('config-resume');
    if (resumeForm) {
      resumeForm.addEventListener('input', markResumeDirty);
      resumeForm.addEventListener('change', markResumeDirty);
      resumeForm.addEventListener('submit', (event) => void onSubmitResumeConfig(event));
    }

    const cardForm = $('config-card');
    if (cardForm) {
      cardForm.addEventListener('input', markCardDirty);
      cardForm.addEventListener('change', markCardDirty);
      cardForm.addEventListener('submit', (event) => void onSubmitCardConfig(event));
    }

    const pollSlider = $('cfg-poll');
    if (pollSlider) pollSlider.addEventListener('input', updatePollLabel);

    const hoursSelect = $('cfg-grant-hours');
    if (hoursSelect) {
      hoursSelect.addEventListener('change', async () => {
        grantHoursDirty = true;
        const hours = grantHoursChoice();
        const state = await act(
          '保存授权时长',
          () => api('api/config', { method: 'POST', body: { config: { autoSpendGrantHours: hours } } }),
        );
        if (!state) return;
        grantHoursDirty = false;
        applyState(state);
        toast('授权有效期已改为 ' + hours + ' 小时（下次打开自动核销时生效）');
      });
    }

    for (const chip of document.querySelectorAll('#journal-filters .chip')) {
      chip.addEventListener('click', () => {
        journalFilter = chip.dataset.kind ?? 'default';
        for (const other of document.querySelectorAll('#journal-filters .chip')) {
          other.setAttribute('aria-pressed', other === chip ? 'true' : 'false');
        }
        renderJournal();
      });
    }

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        void refreshState();
        void refreshJournal();
      }
    });
  }

  async function main() {
    wire();
    selectTab('queue');
    setComposer(false);
    await refreshState();
    await refreshJournal();
    refreshTimer = setInterval(() => {
      if (document.visibilityState === 'visible' && !busy) void refreshState();
    }, 15000);
    countdownTimer = setInterval(renderCountdown, 1000);
    window.addEventListener('pagehide', () => {
      if (refreshTimer) clearInterval(refreshTimer);
      if (countdownTimer) clearInterval(countdownTimer);
    });
  }

  void main();
})();
