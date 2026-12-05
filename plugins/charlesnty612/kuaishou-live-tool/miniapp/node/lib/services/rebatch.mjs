// 整批换车服务：从 domain.mjs 纯搬迁，无行为变更。
// 只依赖 ports / store / jobs-runtime / 纯工具；共享助手以 deps 注入。
import { ok, fail, isOk, AppError } from '../result.mjs';
import { REBATCH_BATCH_SIZE, REBATCH_MIN_INTERVAL_MS, REBATCH_REASON, REBATCH_REASON_TEXT, buildRebatchPlan, emptyRebatchCursor, normalizeRebatchConfig, rebatchProgress, withRebatchPlan } from '../rebatch.mjs';
import { readCartForRebatch, runRebatchStep } from '../rebatch-service.mjs';
import { detectLiveStreamId } from '../cart-service.mjs';
import { maskLiveStreamId } from '../cart.mjs';
import { JOB_STATUS, JOB_PAUSE_REASON, JOB_KINDS } from '../jobs.mjs';
import { planRebatchResume, RESUME_ACTION } from '../job-reconcile.mjs';
import { pauseRelease, releaseInFinally } from '../shared/job-release.mjs';

export function createRebatchService(deps) {
  const { requireAccount, cookiesFor, ensureLiveId, log, emit, clientFactory, jobView, now, rebatchEntry, rebatches, catalog, jobs, jobsRuntime, logger, explainSleep, rebatchBatchIntervalMs, rebatchBatchSize, rebatchMaxCount } = deps;

  function svc_rebatchLog(accountId, kind, message, fields) {
    const level = /(failed|stopped|unknown|blocked|no_live|unreadable|error|capacity|not_on_shelf)/.test(String(kind))
      ? 'warn' : 'info';
    void log(accountId, level, kind, message, fields);
  }

  /** 换车参数表：界面照画，不自己抄批大小与节流下限。 */
  function svc_rebatchMeta() {
    return {
      batchSize: rebatchBatchSize,
      maxBatchSize: REBATCH_BATCH_SIZE,
      batchIntervalMs: rebatchBatchIntervalMs,
      minBatchIntervalMs: REBATCH_MIN_INTERVAL_MS,
      maxCount: rebatchMaxCount,
      reasons: Object.entries(REBATCH_REASON_TEXT)
        .filter(([value]) => value !== REBATCH_REASON.OK)
        .map(([value, label]) => ({ value, label })),
    };
  }

  /** 换车视图：界面唯一来源。没有运行态时返回台账里的记录视图（可能为空）。 */
  function svc_rebatchView(accountId) {
    const id = String(accountId ?? '');
    if (!id) return null;
    const entry = rebatchEntry(id);
    const job = jobView(JOB_KINDS.rebatch.kind, id);
    const cursor = entry ? entry.cursor : (job && job.cursor) || {};
    const progress = rebatchProgress(cursor || {});
    const status = entry
      ? (entry.done ? JOB_STATUS.STOPPED : (entry.paused ? JOB_STATUS.PAUSED : JOB_STATUS.RUNNING))
      : (job ? job.status : JOB_STATUS.IDLE);
    const statusText = entry
      ? (entry.done ? '已停止' : (entry.paused ? '已暂停' : '运行中'))
      : (job ? job.statusText : '未开始');
    const titles = {};
    for (const row of catalog.listLocal(id)) titles[String(row.relItemId)] = row.title;
    const detail = (ids) => (Array.isArray(ids) ? ids : []).map((raw) => {
      const cid = Number(raw);
      return { id: cid, title: titles[String(cid)] || '' };
    });
    return {
      accountId: id,
      status,
      statusText,
      running: status === JOB_STATUS.RUNNING,
      paused: status === JOB_STATUS.PAUSED,
      pauseReasonText: job ? job.pauseReasonText : '',
      resumeHint: job ? job.resumeHint : '',
      message: entry ? String(entry.message || '') : (job ? job.message : ''),
      progress,
      planned: progress.planned,
      evicted: progress.evicted,
      added: progress.added,
      failed: progress.failed,
      remaining: progress.remaining,
      stoppedAt: progress.stoppedAt,
      intermediate: progress.intermediate,
      evictCursor: Math.max(0, Number(cursor.evictCursor) || 0),
      addCursor: Math.max(0, Number(cursor.addCursor) || 0),
      // 第一眼看的是「车上现在有几件 / 本批换了几件」；游标值只是次要细节。
      onCar: Array.isArray(cursor.cur) ? cursor.cur.length : 0,
      planEvict: detail(cursor.plan && cursor.plan.evict),
      planAdd: detail(cursor.plan && cursor.plan.add),
      failures: Array.isArray(cursor.failed) ? cursor.failed.slice(-5) : [],
      liveStreamIdMasked: cursor.liveStreamId ? maskLiveStreamId(cursor.liveStreamId) : '—',
      batchSize: Number(cursor.batchSize) || rebatchBatchSize,
      batchIntervalMs: Number(cursor.batchIntervalMs) || rebatchBatchIntervalMs,
      job,
    };
  }

  /**
   * 发起整批换车。
   *
   * 前置三件都要有：账号、登录态、**能读到车**。读不到车的换车是最糟的一种开始方式：
   * 不知道车上有什么，任何「下车」都是盲写。
   */
  async function svc_startRebatch({ accountId, batchSize, batchIntervalMs, maxCount } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const existing = rebatchEntry(id);
    if (existing && !existing.done && !existing.paused) {
      return fail(new AppError('REBATCH_RUNNING', '该账号的整批换车已经在跑：先「暂停」或「停止」再重新发起'));
    }
    if (existing && existing.paused) {
      return fail(new AppError('REBATCH_RUNNING', '该账号的整批换车在暂停中：点「继续」接着跑，或点「停止」结束'));
    }
    const cookies = await cookiesFor(id);
    if (!cookies) return fail(new AppError('NO_COOKIES', '该账号本机没有登录态，请先扫码授权'));
    const claim = jobsRuntime.claim(id, '整批换车');
    if (claim.error) return fail(claim.error);
    try {
      const client = clientFactory({ accountId: id, cookies, signal: undefined });
      const live = await ensureLiveId(id, client);
      if (!live.id) {
        jobsRuntime.release(claim, { accountId: id, status: 'failed', error: '没有直播间' });
        await log(id, 'warn', 'rebatch_no_live', live.reason || '没有直播间 ID，未开始换车');
        return fail(new AppError('NO_LIVE_STREAM', live.reason || '没有读到当前直播间：请先开播并点「探测直播间」'));
      }
      const fresh = await readCartForRebatch(client);
      if (!fresh.ok) {
        jobsRuntime.release(claim, { accountId: id, status: 'failed', error: fresh.reason });
        await log(id, 'warn', 'rebatch_cart_unreadable', '读小黄车失败，未开始换车：' + String(fresh.reason || ''));
        return fail(new AppError('CART_UNREADABLE',
          '读不到小黄车，不能开始换车（读不到车就不知道车上有什么）：' + String(fresh.reason || '')));
      }
      const cfg = normalizeRebatchConfig({
        batchSize: batchSize === undefined ? rebatchBatchSize : batchSize,
        batchIntervalMs: batchIntervalMs === undefined ? rebatchBatchIntervalMs : batchIntervalMs,
        maxCount: maxCount === undefined ? rebatchMaxCount : maxCount,
      });
      const fixed = Array.from(catalog.fixedIds(id));
      const plan = buildRebatchPlan({
        curIds: fresh.ids, fixedIds: fixed, rows: catalog.listLocal(id),
        batchSize: cfg.batchSize, maxCount: cfg.maxCount,
      });
      if (plan.reason !== REBATCH_REASON.OK) {
        jobsRuntime.release(claim, { accountId: id, status: 'failed', error: plan.reason });
        await log(id, 'warn', 'rebatch_no_plan', plan.note || REBATCH_REASON_TEXT[plan.reason] || '没有可换的商品',
          { reason: plan.reason, onCar: fresh.ids.length, evictable: plan.evictableCount, addable: plan.addableCount });
        const code = plan.reason === REBATCH_REASON.NO_ADDABLE ? 'NO_ADDABLE'
          : (plan.reason === REBATCH_REASON.NO_EVICTABLE ? 'NO_EVICTABLE' : 'NO_PLAN');
        return fail(new AppError(code, plan.note || REBATCH_REASON_TEXT[plan.reason] || '没有可换的商品', {
          onCar: fresh.ids.length, evictable: plan.evictableCount, addable: plan.addableCount,
        }));
      }
      const base = emptyRebatchCursor({
        liveStreamId: live.id, batchSize: cfg.batchSize,
        batchIntervalMs: cfg.batchIntervalMs, maxCount: cfg.maxCount,
      });
      base.cur = fresh.ids;
      base.fixedIds = fixed;
      const cursor = withRebatchPlan(base, plan, { at: now() });
      cursor.phase = 'evict';
      const entry = {
        cursor, client, taskId: claim.taskId, record: claim.record,
        timer: null, hasTimer: false, scheduledAt: 0, busy: false, released: false,
        paused: false, done: false, stopRequested: false, message: '',
      };
      rebatches.set(id, entry);
      await log(id, 'info', 'rebatch_start',
        '开始整批换车：本批 ' + plan.planned + ' 件（下车 ' + plan.evict.length + ' / 上车 ' + plan.add.length
        + '），车上 ' + fresh.ids.length + ' 件，每批最多 ' + cfg.batchSize + ' 件、批间隔 ' + cfg.batchIntervalMs + 'ms',
        { planned: plan.planned, onCar: fresh.ids.length, live: maskLiveStreamId(live.id) });
      await jobsRuntime.sync(JOB_KINDS.rebatch.kind, id, {
        status: JOB_STATUS.RUNNING, pauseReason: '', message: '',
        cursor, windowBound: Boolean(JOB_KINDS.rebatch.windowBound),
      });
      jobsRuntime.schedule(entry, 0, () => svc_rebatchTick({ accountId: id }));
      emit('rebatch', { accountId: id, view: svc_rebatchView(id) });
      return ok(svc_rebatchView(id));
    } catch (e) {
      jobsRuntime.clear(rebatchEntry(id));
      rebatches.delete(id);
      jobsRuntime.release(claim, { accountId: id, status: 'failed', error: String(e?.message || e) });
      return fail(new AppError('REBATCH_ERROR', '发起整批换车失败：' + String(e?.message || e)));
    }
  }

  /** 暂停换车：摘定时器 + 释放账号锁，并让正在飞的那一拍在下一个边界停下（当前这一对仍会配对完成）。 */
  async function svc_pauseRebatch({ accountId, reason = '用户暂停换车', reasonCode = JOB_PAUSE_REASON.USER } = {}) {
    const id = String(accountId ?? '');
    const entry = rebatchEntry(id);
    if (!entry) {
      const view = jobView(JOB_KINDS.rebatch.kind, id);
      if (view && view.status === JOB_STATUS.PAUSED) return ok(svc_rebatchView(id));
      return fail(new AppError('REBATCH_NOT_RUNNING', '当前没有在跑的整批换车'));
    }
    if (entry.done || entry.paused) {
      return fail(new AppError('REBATCH_NOT_RUNNING', '当前换车已经不在运行中，无需暂停'));
    }
    entry.stopRequested = true;
    entry.paused = true;
    entry.message = String(reason);
    jobsRuntime.clear(entry);
    pauseRelease(entry, { jobsRuntime, id, error: '已暂停' });
    await jobsRuntime.sync(JOB_KINDS.rebatch.kind, id, {
      status: JOB_STATUS.PAUSED, pauseReason: reasonCode, message: String(reason),
      cursor: entry.cursor,
    });
    await log(id, 'info', 'rebatch_pause', '整批换车已暂停：' + String(reason), { reason: reasonCode });
    emit('rebatch', { accountId: id, view: svc_rebatchView(id) });
    return ok(svc_rebatchView(id));
  }

  /**
   * 继续换车：先只读对账（读直播间 + 读车），再决定继续 / 按平台重建 / 原地不动。
   *
   * 为什么重建必须在这里做：暂停期间用户可能手动上过车、下过车；上一拍也可能
   * 撞了「结果未知」（写请求可能已经生效）。按旧计划硬写会重复挂车，或者把用户
   * 手动上的货再挂一次 —— 这是这一条链路里最贵的一种错。
   */
  async function svc_resumeRebatch({ accountId } = {}) {
    const id = String(accountId ?? '');
    const entry = rebatchEntry(id);
    if (entry && !entry.done && !entry.paused) {
      return fail(new AppError('REBATCH_RUNNING', '该账号的整批换车已经在跑，不需要「继续」'));
    }
    const saved = jobView(JOB_KINDS.rebatch.kind, id);
    const cursor = entry ? entry.cursor : (saved && saved.cursor);
    const canRehydrate = !entry && saved && saved.status === JOB_STATUS.PAUSED && cursor
      && cursor.plan && (Array.isArray(cursor.plan.evict) || Array.isArray(cursor.plan.add));
    if (!entry && !canRehydrate) {
      return fail(new AppError('REBATCH_NOT_RUNNING', '当前没有可继续的整批换车：先「发起整批换车」'));
    }
    if (entry && entry.done) {
      return fail(new AppError('REBATCH_NOT_RUNNING', '当前这批换车已经结束（停止是终态）：要再换一批请重新发起'));
    }
    const cookies = await cookiesFor(id);
    if (!cookies) {
      await jobsRuntime.pause(JOB_KINDS.rebatch.kind, id, {
        reason: JOB_PAUSE_REASON.ACCOUNT_OFFLINE,
        message: '本机没有该账号的登录态，无法继续；请重新扫码授权',
        cursor: cursor || {},
      });
      return fail(new AppError('NO_COOKIES', '该账号本机没有登录态，请先扫码授权'));
    }

    const stateChanged = () => {
      const c = rebatchEntry(id);
      const j = jobView(JOB_KINDS.rebatch.kind, id);
      return c !== entry || Boolean(c?.done) || Boolean(c && !c.paused) || j?.status === JOB_STATUS.STOPPED;
    };

    let decision;
    let client;
    let currentFixed = []; // P1-11：实时固定区，对账与落盘共用
    try {
      client = clientFactory({ accountId: id, cookies, signal: undefined });
      const live = await detectLiveStreamId(client);
      const fresh = await readCartForRebatch(client);
      // P1-11：暂停期间用户可能改过固定区。对账必须按实时固定区，
      // 不能用旧游标里的快照（否则已固定的商品仍会被排进下车计划）。
      currentFixed = Array.from(catalog.fixedIds(id));
      decision = planRebatchResume({
        cursor: { ...(cursor || {}), fixedIds: currentFixed },
        platform: {
          ok: fresh.ok,
          ids: fresh.ids,
          liveStreamId: live.id,
          reason: fresh.ok ? live.reason : (fresh.reason || live.reason),
        },
      });
    } catch (e) {
      if (stateChanged()) return fail(new AppError('JOB_STATE_CHANGED', '换车状态已变化，本次恢复已取消'));
      const message = '恢复前对账失败，未做任何写入：' + String(e?.message || e);
      await jobsRuntime.pause(JOB_KINDS.rebatch.kind, id, {
        reason: JOB_PAUSE_REASON.RECONCILE, message, cursor: cursor || {},
      });
      await log(id, 'warn', 'rebatch_resume_reconcile_error', message);
      return fail(new AppError('RECONCILE_BLOCKED', message));
    }

    if (stateChanged()) {
      return fail(new AppError('JOB_STATE_CHANGED', '换车状态已变化，本次恢复已取消'));
    }

    if (decision.action === RESUME_ACTION.BLOCK) {
      await jobsRuntime.pause(JOB_KINDS.rebatch.kind, id, {
        reason: JOB_PAUSE_REASON.RECONCILE, message: decision.message, cursor: cursor || {},
      });
      await log(id, 'warn', 'rebatch_resume_blocked', decision.message, { verdict: decision.verdict });
      emit('rebatch', { accountId: id, view: svc_rebatchView(id) });
      return fail(new AppError('RECONCILE_BLOCKED', decision.message, { verdict: decision.verdict }));
    }
    if (decision.action === RESUME_ACTION.STOP) {
      if (entry) {
        entry.done = true;
        entry.paused = false;
        entry.stopRequested = true;
        entry.message = decision.message;
        jobsRuntime.clear(entry);
        pauseRelease(entry, { jobsRuntime, id, status: 'done', error: decision.message });
      }
      await jobs.stop(JOB_KINDS.rebatch.kind, id, { message: decision.message });
      await log(id, 'warn', 'rebatch_resume_stopped', decision.message, { verdict: decision.verdict });
      emit('rebatch', { accountId: id, view: svc_rebatchView(id) });
      return fail(new AppError('REBATCH_DONE', decision.message, { verdict: decision.verdict }));
    }

    const claim = jobsRuntime.claim(id, '整批换车');
    if (claim.error) return fail(claim.error);
    try {
      const rebuilt = withRebatchPlan({
        ...(cursor || {}),
        // 计划被重建：两个游标归零，历史计数保留（进度是累计的，不该被对账清零）。
        evicted: Array.isArray(cursor && cursor.evicted) ? cursor.evicted : [],
        added: Array.isArray(cursor && cursor.added) ? cursor.added : [],
        failed: Array.isArray(cursor && cursor.failed) ? cursor.failed : [],
      }, decision.plan, { at: now() });
      rebuilt.cur = Array.isArray(decision.cart) ? decision.cart : (cursor && cursor.cur) || [];
      rebuilt.fixedIds = currentFixed; // P1-11：落盘也用实时固定区
      rebuilt.liveStreamId = decision.liveStreamId;
      rebuilt.phase = 'evict';
      const next = {
        cursor: rebuilt, client, taskId: claim.taskId, record: claim.record,
        timer: null, hasTimer: false, scheduledAt: 0, busy: false, released: false,
        paused: false, done: false, stopRequested: false, message: decision.note || '',
      };
      jobsRuntime.clear(entry);
      rebatches.set(id, next);
      await jobsRuntime.sync(JOB_KINDS.rebatch.kind, id, {
        status: JOB_STATUS.RUNNING, pauseReason: '', message: decision.note || '',
        cursor: rebuilt, windowBound: Boolean(JOB_KINDS.rebatch.windowBound),
      });
      await log(id, decision.action === RESUME_ACTION.REBUILD ? 'warn' : 'info',
        decision.action === RESUME_ACTION.REBUILD ? 'rebatch_resume_rebuilt' : 'rebatch_resume',
        (decision.note || '整批换车已继续') + '（对账结论：' + decision.verdict + '）',
        { verdict: decision.verdict, evict: rebuilt.plan.evict.length, add: rebuilt.plan.add.length });
      jobsRuntime.schedule(next, 0, () => svc_rebatchTick({ accountId: id }));
      emit('rebatch', { accountId: id, view: svc_rebatchView(id) });
      return ok(svc_rebatchView(id));
    } catch (e) {
      jobsRuntime.clear(rebatchEntry(id));
      if (entry) rebatches.set(id, entry); else rebatches.delete(id);
      jobsRuntime.release(claim, { accountId: id, status: 'failed', error: String(e?.message || e) });
      return fail(new AppError('REBATCH_ERROR', '恢复换车失败：' + String(e?.message || e)));
    }
  }

  async function svc_stopRebatch({ accountId, reason = '用户停止换车' } = {}) {
    const id = String(accountId ?? '');
    const entry = rebatchEntry(id);
    if (!entry) {
      const view = jobView(JOB_KINDS.rebatch.kind, id);
      if (!view || view.status === JOB_STATUS.STOPPED) {
        return fail(new AppError('REBATCH_NOT_RUNNING', '当前没有在跑的整批换车'));
      }
      await jobs.stop(JOB_KINDS.rebatch.kind, id, { message: String(reason) });
      await log(id, 'warn', 'rebatch_stop', '整批换车已停止：' + String(reason));
      // P1-34：无内存 entry 时也返回完整视图（svc_rebatchView 能按台账游标算进度）。
      emit('rebatch', { accountId: id, view: svc_rebatchView(id) });
      return ok(svc_rebatchView(id));
    }
    entry.done = true;
    entry.paused = false; // P0-5：终态优先，清掉暂停位，解除 start/resume 三向死锁
    entry.stopRequested = true;
    entry.message = String(reason);
    jobsRuntime.clear(entry);
    pauseRelease(entry, { jobsRuntime, id, error: String(reason) });
    const progress = rebatchProgress(entry.cursor);
    await jobs.stop(JOB_KINDS.rebatch.kind, id, {
      message: String(reason) + '（' + progress.text + '）',
      cursor: entry.cursor,
    });
    await log(id, 'warn', 'rebatch_stop', '整批换车已停止：' + String(reason) + '；' + progress.text, {
      evicted: progress.evicted, added: progress.added, remaining: progress.remaining,
    });
    emit('rebatch', { accountId: id, view: svc_rebatchView(id) });
    return ok(svc_rebatchView(id));
  }

  /** 跑一「对」：REMOVE 一批 + 配对 ADD 一批。由定时器驱动，也允许测试逐拍驱动。 */
  async function svc_rebatchTick({ accountId } = {}) {
    const id = String(accountId ?? '');
    const entry = rebatchEntry(id);
    if (!entry) return { action: 'idle', stop: false, waitMs: 0 };
    if (entry.busy) return { action: 'busy', stop: false, waitMs: 0 };
    entry.busy = true;
    const isCurrent = () => rebatchEntry(id) === entry;
    try {
      if (entry.done || entry.paused) return { action: 'idle', stop: false, waitMs: 0 };
      const out = await runRebatchStep({
        client: entry.client,
        liveStreamId: entry.cursor.liveStreamId,
        cursor: entry.cursor,
        sleep: explainSleep || undefined,
        isStopped: () => Boolean(entry.stopRequested),
        log: (kind, message, fields) => svc_rebatchLog(id, kind, message, fields),
      });
      entry.cursor = out.cursor;
      entry.message = out.message;
      // 上车成功要写回本地库的「首次上车」标记：这是「从未上过车」候选的唯一来源，
      // 漏写会让同一件货在下一批又被选中（反复上下车）。
      if (out.addedIds && out.addedIds.length) {
        try { await catalog.markCartAdded(id, out.addedIds); } catch (e) {
          logger?.warn?.('rebatch_mark_cart_added_failed', { error: e?.message || String(e) });
        }
      }
      // 平台报「不在架」的商品：淘汰出本地候选（清已上架标记 + 累计失败），
      // 否则下一批还会挑到它，每次都白撞一次写。
      if (out.notOnShelfIds && out.notOnShelfIds.length) {
        try { await catalog.markNotOnShelf(id, out.notOnShelfIds); } catch (e) {
          logger?.warn?.('rebatch_mark_not_on_shelf_failed', { error: e?.message || String(e) });
        }
      }

      if (!isCurrent()) return { action: 'stale', stop: false, waitMs: 0, message: out.message };
      if (entry.paused || entry.done) {
        await jobsRuntime.syncCursor(JOB_KINDS.rebatch.kind, id, entry.cursor, { message: entry.message });
        return { action: out.action, stop: false, waitMs: 0, message: out.message };
      }

      if (out.stop) {
        entry.done = true;
        jobsRuntime.clear(entry);
        if (!entry.released) {
          const failed = Boolean(out.stopReason);
          jobsRuntime.release({ taskId: entry.taskId, record: entry.record }, {
            accountId: id, status: failed ? 'failed' : 'done', error: String(out.message || ''),
          });
          entry.released = true;
        }
        await jobs.stop(JOB_KINDS.rebatch.kind, id, {
          message: String(out.message || ''), cursor: entry.cursor,
        });
        await log(id, out.stopReason ? 'warn' : 'info',
          out.stopReason ? 'rebatch_stopped' : 'rebatch_done', String(out.message || ''),
          { stopReason: out.stopReason, evicted: out.cursor.evicted.length, added: out.cursor.added.length });
      } else {
        await jobsRuntime.sync(JOB_KINDS.rebatch.kind, id, {
          status: JOB_STATUS.RUNNING, cursor: entry.cursor, message: entry.message,
        });
        jobsRuntime.schedule(entry, out.waitMs, () => svc_rebatchTick({ accountId: id }));
      }
      emit('rebatch', { accountId: id, view: svc_rebatchView(id) });
      return out;
    } catch (e) {
      const message = '整批换车执行出错，已停止：' + String(e?.message || e);
      entry.done = true;
      jobsRuntime.clear(entry);
      svc_rebatchLog(id, 'rebatch_error', message, {});
      if (!entry.released) {
        jobsRuntime.release({ taskId: entry.taskId, record: entry.record }, { accountId: id, status: 'failed', error: message });
        entry.released = true;
      }
      entry.cursor = { ...entry.cursor, phase: 'stopped', stopReason: 'error', stopText: message };
      if (isCurrent()) {
        await jobs.stop(JOB_KINDS.rebatch.kind, id, { message, cursor: entry.cursor });
        emit('rebatch', { accountId: id, view: svc_rebatchView(id) });
      }
      return { action: 'stopped', stop: true, waitMs: 0, stopReason: 'error', message };
    } finally {
      entry.busy = false;
      releaseInFinally({ entry, current: rebatchEntry(id), jobsRuntime });
    }
  }

  return {
    rebatchMeta: svc_rebatchMeta,
    rebatchView: svc_rebatchView,
    startRebatch: svc_startRebatch,
    pauseRebatch: svc_pauseRebatch,
    resumeRebatch: svc_resumeRebatch,
    stopRebatch: svc_stopRebatch,
    rebatchTick: svc_rebatchTick,
  };
}
