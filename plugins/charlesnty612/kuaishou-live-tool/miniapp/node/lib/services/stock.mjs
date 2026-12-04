// 备货服务：从 domain.mjs 纯搬迁，无行为变更。
// 只依赖 ports / store / jobs-runtime / 纯工具；共享助手以 deps 注入。
import { ok, fail, isOk, AppError } from '../result.mjs';
import { SHELF_OWNER, STOCK_DEFAULTS, emptyStockCursor, normalizeStockConfig, shelfOwnerText, stockProgress } from '../stock.mjs';
import { backlogBuckets } from '../backlog.mjs';
import { COLLECTION_STATUS } from '../collection.mjs';
import { MIN_SOLD_DEFAULT } from '../catalog.mjs';
import { applyShelfOne } from '../shelf-service.mjs';
import { runStockStep } from '../stock-service.mjs';
import { JOB_STATUS, JOB_PAUSE_REASON, JOB_KINDS, pauseVerdict } from '../jobs.mjs';
import { planStockResume, RESUME_ACTION } from '../job-reconcile.mjs';
import { applyResumeStop } from '../shared/resume-stop.mjs';
import { pauseRelease, releaseInFinally } from '../shared/job-release.mjs';

export function createStockService(deps) {
  const { requireAccount, cookiesFor, log, emit, clientFactory, jobView, now, stockEntry, collectionEntry, shelfOwner, catalog, collectionStore, jobs, jobsRuntime, stocks, stockDefaults, stockPageSize, backlogMaxRetries, collectionSleep } = deps;

  function svc_stockLog(accountId, kind, message, fields) {
    const level = /(failed|unknown|error|session|idle|blocked|conflict)/.test(String(kind)) ? 'warn' : 'info';
    void log(accountId, level, kind, message, fields);
  }

  /** 备货用哪个关键词：显式参数 > 采集任务当前词 > 关键词库第一个 > 空（由调用方报错）。 */
  function svc_stockKeywordOf(id, explicit) {
    const given = String(explicit ?? '').trim();
    if (given) return given;
    const col = collectionEntry(id);
    if (col && col.run && col.run.keyword) return String(col.run.keyword);
    const list = collectionStore.listKeywords(id);
    return list.length ? String(list[0] || '').trim() : '';
  }

  /** 备货参数表。 */
  function svc_stockMeta() {
    return {
      need: stockDefaults.need,
      maxNeed: STOCK_DEFAULTS.maxNeed,
      intervalMs: stockDefaults.intervalMs,
      minIntervalMs: STOCK_DEFAULTS.minIntervalMs,
      pageIntervalMs: stockDefaults.pageIntervalMs,
      maxPages: STOCK_DEFAULTS.maxPages,
      idleThreshold: STOCK_DEFAULTS.idleThreshold,
    };
  }

  /** 备货视图：进度 + 上架职责归属（谁在管上架）。 */
  function svc_stockView(accountId) {
    const id = String(accountId ?? '');
    if (!id) return null;
    const entry = stockEntry(id);
    const job = jobView(JOB_KINDS.stock.kind, id);
    const cursor = entry ? entry.cursor : (job && job.cursor) || {};
    const progress = stockProgress(cursor || {});
    const owner = shelfOwner(id);
    const status = entry
      ? entry.status
      : (job ? job.status : JOB_STATUS.IDLE);
    const statusText = entry
      ? (entry.status === COLLECTION_STATUS.RUNNING ? '运行中'
        : (entry.status === COLLECTION_STATUS.PAUSED ? '已暂停' : '已停止'))
      : (job ? job.statusText : '未开始');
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
      need: progress.need,
      shelved: progress.shelved,
      skipped: progress.skipped,
      failedCount: progress.failed,
      remaining: progress.remaining,
      keyword: String(cursor.keyword || ''),
      pending: progress.pending,
      owner,
      ownerText: shelfOwnerText(owner),
      intervalMs: Number(cursor.intervalMs) || stockDefaults.intervalMs,
      job,
    };
  }

  async function svc_startStock({ accountId, keyword, need, intervalMs } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const existing = stockEntry(id);
    if (existing && existing.status === COLLECTION_STATUS.RUNNING) {
      return fail(new AppError('STOCK_RUNNING', '该账号的备货已经在跑：先「暂停」或「停止」再重新开始'));
    }
    if (existing && existing.status === COLLECTION_STATUS.PAUSED) {
      return fail(new AppError('STOCK_RUNNING', '该账号的备货在暂停中：点「继续」接着跑，或点「停止」结束'));
    }
    // 上架职责互斥：自动补上架在跑时不让备货也去写货架（同一条会被两条线各写一次）。
    const owner = shelfOwner(id);
    if (owner === SHELF_OWNER.BACKLOG) {
      return fail(new AppError('SHELF_OWNER_BUSY', shelfOwnerText(SHELF_OWNER.BACKLOG)
        + '：先暂停或停止「自动补上架」，再开始备货'));
    }
    const cookies = await cookiesFor(id);
    if (!cookies) return fail(new AppError('NO_COOKIES', '该账号本机没有登录态，请先扫码授权'));
    const kw = svc_stockKeywordOf(id, keyword);
    if (!kw) {
      return fail(new AppError('NO_KEYWORDS', '没有关键词：先在「关键词库」添加关键词，或在发起备货时填写关键词'));
    }
    const cfg = normalizeStockConfig({
      need: need === undefined ? stockDefaults.need : need,
      intervalMs: intervalMs === undefined ? stockDefaults.intervalMs : intervalMs,
      pageIntervalMs: stockDefaults.pageIntervalMs,
      maxPages: stockDefaults.maxPages,
    });
    const rows = catalog.listLocal(id);
    const pending = backlogBuckets(rows, { maxRetries: backlogMaxRetries }).pending;
    const claim = jobsRuntime.claim(id, '备货');
    if (claim.error) return fail(claim.error);
    try {
      const client = clientFactory({ accountId: id, cookies, signal: undefined });
      const cursor = emptyStockCursor({
        need: cfg.need, keyword: kw, intervalMs: cfg.intervalMs,
        pageIntervalMs: cfg.pageIntervalMs, maxPages: cfg.maxPages,
        pending, at: now(),
      });
      cursor.phase = 'search';
      const entry = {
        cursor, client, taskId: claim.taskId, record: claim.record,
        timer: null, hasTimer: false, scheduledAt: 0, busy: false, released: false,
        status: COLLECTION_STATUS.RUNNING, message: '', pageSize: stockPageSize,
      };
      stocks.set(id, entry);
      await log(id, 'info', 'stock_start',
        '开始备货：本批 ' + cfg.need + ' 件，关键词「' + kw + '」，加货架间隔 ' + cfg.intervalMs + 'ms'
        + '（积压 ' + pending + ' 件优先消化）',
        { need: cfg.need, keyword: kw, pending, intervalMs: cfg.intervalMs });
      await jobsRuntime.sync(JOB_KINDS.stock.kind, id, {
        status: JOB_STATUS.RUNNING, pauseReason: '', message: '',
        cursor, windowBound: Boolean(JOB_KINDS.stock.windowBound),
      });
      jobsRuntime.schedule(entry, 0, () => svc_stockTick({ accountId: id }));
      emit('stock', { accountId: id, view: svc_stockView(id) });
      return ok(svc_stockView(id));
    } catch (e) {
      jobsRuntime.clear(stockEntry(id));
      jobsRuntime.release(claim, { accountId: id, status: 'failed', error: String(e?.message || e) });
      stocks.delete(id);
      return fail(new AppError('STOCK_ERROR', '开始备货失败：' + String(e?.message || e)));
    }
  }

  async function svc_pauseStock({ accountId, reason = '用户暂停备货', reasonCode = JOB_PAUSE_REASON.USER } = {}) {
    const id = String(accountId ?? '');
    const entry = stockEntry(id);
    const view = jobView(JOB_KINDS.stock.kind, id);
    // 统一终态守卫：STOPPED 不可暂停（也不写台账），PAUSED 幂等，仅 RUNNING 推进。
    const verdict = pauseVerdict(entry && entry.status, view && view.status);
    if (verdict === 'reject') return fail(new AppError('STOCK_NOT_RUNNING', '当前没有在跑的备货'));
    if (verdict === 'idempotent') return ok(svc_stockView(id));
    if (entry) {
      entry.status = COLLECTION_STATUS.PAUSED;
      entry.message = String(reason);
      jobsRuntime.clear(entry);
      pauseRelease(entry, { jobsRuntime, id, error: '已暂停' });
    }
    await jobsRuntime.pause(JOB_KINDS.stock.kind, id, { reason: reasonCode, message: String(reason), cursor: entry ? entry.cursor : (view && view.cursor) });
    await log(id, 'info', 'stock_pause', '备货已暂停：' + String(reason), { reason: reasonCode });
    emit('stock', { accountId: id, view: svc_stockView(id) });
    return ok(svc_stockView(id));
  }

  /** 继续备货：先只读对账（登录态 + 当前积压 + 关键词），对不上就按现状重建或保持暂停。 */
  async function svc_resumeStock({ accountId, keyword } = {}) {
    const id = String(accountId ?? '');
    const entry = stockEntry(id);
    if (entry && entry.status === COLLECTION_STATUS.RUNNING) {
      return fail(new AppError('STOCK_RUNNING', '该账号的备货已经在跑，不需要「继续」'));
    }
    if (entry && entry.status === COLLECTION_STATUS.STOPPED) {
      return fail(new AppError('STOCK_NOT_RUNNING', '当前备货已停止（停止是终态）：要再备请重新点「开始备货」'));
    }
    const saved = jobView(JOB_KINDS.stock.kind, id);
    const cursor = entry ? entry.cursor : (saved && saved.cursor);
    if (!entry && (!saved || saved.status !== JOB_STATUS.PAUSED || !cursor)) {
      return fail(new AppError('STOCK_NOT_RUNNING', '当前没有可继续的备货：先「开始备货」'));
    }
    const cookies = await cookiesFor(id);
    if (!cookies) {
      await jobsRuntime.pause(JOB_KINDS.stock.kind, id, {
        reason: JOB_PAUSE_REASON.ACCOUNT_OFFLINE,
        message: '本机没有该账号的登录态，无法继续；请重新扫码授权',
        cursor: cursor || {},
      });
      return fail(new AppError('NO_COOKIES', '该账号本机没有登录态，请先扫码授权'));
    }
    const owner = shelfOwner(id);
    if (owner === SHELF_OWNER.BACKLOG) {
      return fail(new AppError('SHELF_OWNER_BUSY', shelfOwnerText(SHELF_OWNER.BACKLOG)
        + '：先暂停或停止「自动补上架」，再继续备货'));
    }
    const rows = catalog.listLocal(id);
    const pending = backlogBuckets(rows, { maxRetries: backlogMaxRetries }).pending;
    const kw = svc_stockKeywordOf(id, keyword === undefined ? (cursor && cursor.keyword) : keyword);

    const stateChanged = () => {
      const curAfter = stockEntry(id);
      const curJobAfter = jobView(JOB_KINDS.stock.kind, id);
      return curAfter !== entry || curAfter?.status === COLLECTION_STATUS.STOPPED || curAfter?.status === COLLECTION_STATUS.RUNNING || curJobAfter?.status === JOB_STATUS.STOPPED;
    };

    let decision;
    try {
      const client = clientFactory({ accountId: id, cookies, signal: undefined });
      const probeRes = await client.sysInfo();
      decision = planStockResume({
        cursor: cursor || {},
        platform: {
          ok: isOk(probeRes),
          reason: isOk(probeRes) ? '' : String(probeRes.error?.message || '登录态读取失败'),
          pending,
          keyword: kw,
        },
      });
    } catch (e) {
      if (stateChanged()) return fail(new AppError('JOB_STATE_CHANGED', '备货状态已变化，本次恢复已取消'));
      const message = '恢复前对账失败，未做任何写入：' + String(e?.message || e);
      await jobsRuntime.pause(JOB_KINDS.stock.kind, id, {
        reason: JOB_PAUSE_REASON.RECONCILE, message, cursor: cursor || {},
      });
      await log(id, 'warn', 'stock_resume_reconcile_error', message);
      return fail(new AppError('RECONCILE_BLOCKED', message));
    }
    if (stateChanged()) {
      return fail(new AppError('JOB_STATE_CHANGED', '备货状态已变化，本次恢复已取消'));
    }
    if (decision.action === RESUME_ACTION.BLOCK) {
      await jobsRuntime.pause(JOB_KINDS.stock.kind, id, {
        reason: JOB_PAUSE_REASON.RECONCILE, message: decision.message, cursor: cursor || {},
      });
      await log(id, 'warn', 'stock_resume_blocked', decision.message, { verdict: decision.verdict });
      emit('stock', { accountId: id, view: svc_stockView(id) });
      return fail(new AppError('RECONCILE_BLOCKED', decision.message, { verdict: decision.verdict }));
    }
    if (decision.action === RESUME_ACTION.STOP) {
      await applyResumeStop(entry, id, decision, { jobs, jobsRuntime, log, emit, kind: JOB_KINDS.stock.kind, channel: 'stock', view: svc_stockView, logKind: 'stock_resume_stopped', stoppedStatus: COLLECTION_STATUS.STOPPED });
      return fail(new AppError('STOCK_DONE', decision.message));
    }

    const claim = jobsRuntime.claim(id, '备货');
    if (claim.error) return fail(claim.error);
    try {
      const client = clientFactory({ accountId: id, cookies, signal: undefined });
      const rebuiltKw = decision.action === RESUME_ACTION.REBUILD || String(cursor?.keyword || '').trim() !== String(decision.keyword || '').trim();
      const nextCursor = {
        ...(cursor || {}),
        ...(rebuiltKw ? { pageItems: [], pageNo: 0, pcursor: 0, pageExhausted: false, pageNoNew: 0, idleRounds: 0, seen: [], consecutiveFailures: 0 } : {}),
        keyword: decision.keyword,
        pending,
        phase: 'search',
      };
      const next = {
        cursor: nextCursor, client, taskId: claim.taskId, record: claim.record,
        timer: null, hasTimer: false, scheduledAt: 0, busy: false, released: false,
        status: COLLECTION_STATUS.RUNNING, message: decision.note || '',
        pageSize: stockPageSize,
      };
      jobsRuntime.clear(entry);
      stocks.set(id, next);
      await jobsRuntime.sync(JOB_KINDS.stock.kind, id, {
        status: JOB_STATUS.RUNNING, pauseReason: '', message: decision.note || '',
        cursor: nextCursor, windowBound: Boolean(JOB_KINDS.stock.windowBound),
      });
      await log(id, decision.action === RESUME_ACTION.REBUILD ? 'warn' : 'info',
        decision.action === RESUME_ACTION.REBUILD ? 'stock_resume_rebuilt' : 'stock_resume',
        (decision.note || '备货已继续') + '（对账结论：' + decision.verdict + '）',
        { verdict: decision.verdict, pending, keyword: decision.keyword });
      jobsRuntime.schedule(next, 0, () => svc_stockTick({ accountId: id }));
      emit('stock', { accountId: id, view: svc_stockView(id) });
      return ok(svc_stockView(id));
    } catch (e) {
      jobsRuntime.clear(stockEntry(id));
      jobsRuntime.release(claim, { accountId: id, status: 'failed', error: String(e?.message || e) });
      if (entry) stocks.set(id, entry); else stocks.delete(id);
      return fail(new AppError('STOCK_ERROR', '恢复备货失败：' + String(e?.message || e)));
    }
  }

  async function svc_stopStock({ accountId, reason = '用户停止备货' } = {}) {
    const id = String(accountId ?? '');
    const entry = stockEntry(id);
    if (!entry) {
      const view = jobView(JOB_KINDS.stock.kind, id);
      if (!view || view.status === JOB_STATUS.STOPPED) {
        return fail(new AppError('STOCK_NOT_RUNNING', '当前没有在跑的备货'));
      }
      await jobs.stop(JOB_KINDS.stock.kind, id, { message: String(reason) });
      await log(id, 'warn', 'stock_stop', '备货已停止：' + String(reason));
      // P1-34：无内存 entry 时也返回完整视图（含 progress / owner / ownerText）。
      emit('stock', { accountId: id, view: svc_stockView(id) });
      return ok(svc_stockView(id));
    }
    entry.status = COLLECTION_STATUS.STOPPED;
    entry.message = String(reason);
    jobsRuntime.clear(entry);
    pauseRelease(entry, { jobsRuntime, id, error: String(reason) }); // 在途则延后到 tick finally
    const progress = stockProgress({ ...entry.cursor, phase: 'stopped', stopText: String(reason) });
    await jobs.stop(JOB_KINDS.stock.kind, id, { message: String(reason), cursor: entry.cursor });
    await log(id, 'warn', 'stock_stop', '备货已停止：' + String(reason) + '；' + progress.text, {
      shelved: progress.shelved, remaining: progress.remaining,
    });
    emit('stock', { accountId: id, view: svc_stockView(id) });
    return ok(svc_stockView(id));
  }

  /** 跑一步备货：一次加货架。 */
  async function svc_stockTick({ accountId } = {}) {
    const id = String(accountId ?? '');
    const entry = stockEntry(id);
    if (!entry) return { action: 'idle', stop: false, waitMs: 0 };
    if (entry.busy) return { action: 'busy', stop: false, waitMs: 0 };
    entry.busy = true;
    try {
      if (entry.status !== COLLECTION_STATUS.RUNNING) return { action: 'idle', stop: false, waitMs: 0 };
      const rows = catalog.listLocal(id);
      const out = await runStockStep({
        client: entry.client,
        cursor: entry.cursor,
        rows,
        minSold: MIN_SOLD_DEFAULT,
        pageSize: entry.pageSize || stockPageSize,
        maxRetries: backlogMaxRetries,
        sleep: collectionSleep || undefined,
        isStopped: () => entry.status !== COLLECTION_STATUS.RUNNING,
        deps: {
          applyShelf: (args) => applyShelfOne({ client: entry.client, ...args }),
          markResult: (rel, patch) => catalog.markShelfResult(id, rel, patch),
          ensureLocal: (item) => catalog.addLocal(id, item, { shelved: false, addedFrom: 'stock' }),
          localIds: Array.from(catalog.localIds(id)),
        },
      });
      // P1-22：旧 tick 收尾前校验句柄仍是当前条目，否则不写台账、不排下一拍。
      if (stockEntry(id) !== entry) return { action: 'stale', stop: false, waitMs: 0 };
      entry.cursor = out.cursor;
      entry.message = out.message;
      entry.cursor.pending = backlogBuckets(catalog.listLocal(id), { maxRetries: backlogMaxRetries }).pending;

      if (entry.status !== COLLECTION_STATUS.RUNNING) {
        await jobsRuntime.syncCursor(JOB_KINDS.stock.kind, id, entry.cursor, { message: entry.message });
        return { action: out.action, stop: false, waitMs: 0, message: out.message };
      }

      if (out.stop) {
        entry.status = COLLECTION_STATUS.STOPPED;
        jobsRuntime.clear(entry);
        if (!entry.released) {
          jobsRuntime.release({ taskId: entry.taskId, record: entry.record }, {
            accountId: id, status: out.stopReason ? 'failed' : 'done', error: String(out.message || ''),
          });
          entry.released = true;
        }
        await jobs.stop(JOB_KINDS.stock.kind, id, {
          message: String(out.message || ''), cursor: entry.cursor,
        });
        await log(id, out.stopReason ? 'warn' : 'info',
          out.stopReason ? 'stock_stopped' : 'stock_done', String(out.message || ''),
          { stopReason: out.stopReason, shelved: entry.cursor.shelved });
      } else {
        await jobsRuntime.sync(JOB_KINDS.stock.kind, id, { status: JOB_STATUS.RUNNING, cursor: entry.cursor, message: entry.message });
        jobsRuntime.schedule(entry, out.waitMs, () => svc_stockTick({ accountId: id }));
      }
      await log(id, out.action === 'failed' || out.action === 'error' || out.action === 'unknown' ? 'warn' : 'info',
        'stock_' + out.action, String(out.message || ''), {
          action: out.action, shelved: entry.cursor.shelved, need: entry.cursor.need, writes: out.writeCalls,
        });
      emit('stock', { accountId: id, view: svc_stockView(id) });
      return out;
    } catch (e) {
      const message = '备货执行出错，已暂停：' + String(e?.message || e);
      if (stockEntry(id) !== entry || entry.status !== COLLECTION_STATUS.RUNNING) {
        return { action: 'stale', stop: true, message, waitMs: 0 };
      }
      entry.status = COLLECTION_STATUS.PAUSED;
      entry.message = message;
      jobsRuntime.clear(entry);
      if (!entry.released) {
        jobsRuntime.release({ taskId: entry.taskId, record: entry.record }, { accountId: id, status: 'failed', error: message });
        entry.released = true;
      }
      await jobsRuntime.pause(JOB_KINDS.stock.kind, id, { reason: JOB_PAUSE_REASON.USER, message, cursor: entry.cursor });
      await log(id, 'error', 'stock_error_fatal', message);
      emit('stock', { accountId: id, view: svc_stockView(id) });
      return { action: 'paused', stop: true, message, waitMs: 0 };
    } finally {
      releaseInFinally({ entry, current: stockEntry(id), jobsRuntime });
      entry.busy = false;
    }
  }

  return {
    stockMeta: svc_stockMeta,
    stockView: svc_stockView,
    startStock: svc_startStock,
    pauseStock: svc_pauseStock,
    resumeStock: svc_resumeStock,
    stopStock: svc_stopStock,
    stockTick: svc_stockTick,
  };
}
