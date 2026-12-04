// 定时场控状态机：按 sort 轮发文案 + 四态（运行/暂停/异常退出/停止）+ 断点续发。
//
// 生命周期交给公共层 createJob（唯一口径）：暂停必须带原因，异常退出转
// 「已暂停 + process_exit」且不自动恢复，用户显式点「继续」才从 idx 接着发。
// 发送本身由注入的 send 完成（domain 层接 comment-service），这里不重发。
export const FIELD_CONTROL_DEFAULTS = Object.freeze({
  intervalMs: 15000,
  minIntervalMs: 3000,
});
// 桌面版间隔输入是 5~3600 秒；Mini App 保留原风控下限 3 秒，上限照桌面版 1 小时。
export const FIELD_INTERVAL_LIMITS = Object.freeze({
  minMs: FIELD_CONTROL_DEFAULTS.minIntervalMs,
  maxMs: 3600000,
});

/**
 * 校验并归一化用户填入的场控间隔（毫秒）。
 * 返回 { ok, value, error }：非法值必须明确拒绝，不能悄悄夹到边界后照跑，
 * 否则用户填了 1 秒却按 3 秒发，会以为"填了没生效"。
 */
export function normalizeFieldIntervalMs(value) {
  if (value === undefined || value === null || value === '') {
    return { ok: true, value: FIELD_CONTROL_DEFAULTS.intervalMs };
  }
  const n = Number(value);
  if (!Number.isFinite(n)) {
    return { ok: false, error: '场控间隔必须是数字（接口单位：毫秒，有效范围 3000 到 3600000 毫秒，即 3 到 3600 秒）。' };
  }
  if (n < FIELD_INTERVAL_LIMITS.minMs || n > FIELD_INTERVAL_LIMITS.maxMs) {
    return { ok: false, error: '场控间隔需在 3 到 3600 秒之间（即 3000 到 3600000 毫秒，当前传入 ' + n + ' 毫秒）。' };
  }
  return { ok: true, value: Math.round(n) };
}

export function createFieldController({
  liveId = '', accountId = '', job = null,
  getMsgs = () => [],
  send = async () => ({ state: 'skipped', message: '未配置发送器' }),
  onWarn = () => {}, onLog = () => {}, onSent = () => {},
  now = () => Date.now(), sleep = (ms) => new Promise((r) => { setTimeout(r, ms); }),
  intervalMs = FIELD_CONTROL_DEFAULTS.intervalMs,
} = {}) {
  if (!job) throw new Error('FieldController 需要公共层 job 实例');
  let gap = Math.max(FIELD_CONTROL_DEFAULTS.minIntervalMs, Number(intervalMs) || 0);
  // P1-29：间隔是用户配置，跟着游标一起落盘，暂停/重启后才有得恢复。
  let cursor = { msgs: [], idx: 0, round: 0, sent: 0, failed: 0, lastState: '', liveStreamId: String(liveId), intervalMs: gap };

  const sync = () => { job.setCursor({ ...cursor }); };

  const refreshMsgs = () => {
    let rows = [];
    try { rows = getMsgs(); } catch { rows = []; }
    cursor.msgs = (Array.isArray(rows) ? rows : [])
      .filter((m) => m && Number(m.enabled) === 1 && String(m.content || '').trim())
      .sort((a, b) => Number(a.sort) - Number(b.sort))
      .map((m) => String(m.content).trim());
  };

  /** 发一拍：只发一条文案，光标推进到下一个位置；暂停/停止/异常退出态一律不发。 */
  async function tick() {
    if (job.status !== 'running') return { sent: false, reason: job.status };
    refreshMsgs();
    const total = cursor.msgs.length;
    if (!total) {
      onWarn('当前账号无启用场控文案，等待重新加载');
      sync();
      return { sent: false, reason: 'empty' };
    }
    if (cursor.idx >= total) cursor.idx = 0;
    const content = cursor.msgs[cursor.idx];
    let out;
    try { out = await send({ liveId, accountId, content }); }
    catch (e) { out = { state: 'needs_confirm', message: String(e?.message || e) }; }
    cursor.lastState = (out && out.state) || 'unknown';
    if (cursor.lastState === 'sent') cursor.sent += 1;
    else cursor.failed += 1;
    cursor.idx += 1;
    if (cursor.idx >= total) { cursor.idx = 0; cursor.round += 1; }
    sync();
    onSent({ content, out, idx: cursor.idx, round: cursor.round });
    if (cursor.lastState === 'needs_confirm') onLog('[场控] 一条结果未知，未重发：' + (out && out.message));
    return { sent: true, out };
  }

  /** 连续运行：每发一条后等 gap，随 stop/pause 中止。 */
  async function run() {
    if (!String(liveId || '').trim()) { onWarn('直播间 ID 为空，场控未启动'); return; }
    onLog('[场控轮发] 启动（直播间 ' + liveId + '，间隔 ' + Math.round(gap / 1000) + 's）');
    while (job.status === 'running') {
      const out = await tick();
      if (!out.sent) { await sleep(5000); continue; }
      await sleep(gap);
    }
  }

  function view() {
    const v = job.view();
    return {
      ...v,
      idx: cursor.idx,
      round: cursor.round,
      sent: cursor.sent,
      failed: cursor.failed,
      lastState: cursor.lastState,
      totalMsgs: cursor.msgs.length,
      liveStreamId: cursor.liveStreamId,
    };
  }

  return {
    tick, run, view,
    restoreCursor(c) {
      if (!c || typeof c !== 'object') return;
      if (Number.isFinite(Number(c.idx))) cursor.idx = Number(c.idx);
      if (Number.isFinite(Number(c.round))) cursor.round = Number(c.round);
      if (Number.isFinite(Number(c.sent))) cursor.sent = Number(c.sent);
      if (Number.isFinite(Number(c.failed))) cursor.failed = Number(c.failed);
      cursor.lastState = String(c.lastState || '');
      if (Array.isArray(c.msgs)) cursor.msgs = c.msgs.slice();
      if (Number(c.intervalMs) > 0) gap = Math.max(FIELD_CONTROL_DEFAULTS.minIntervalMs, Number(c.intervalMs));
      cursor.intervalMs = gap;
      sync();
    },
    markExited() { return job.markExited({ message: '进程已退出，场控已暂停；从上次位置继续' }); },
    get cursor() { return { ...cursor }; },
  };
}
