// 自动补上架服务：从 domain.mjs 纯搬迁，无行为变更。
// 只依赖 ports / store / jobs-runtime / 纯工具；共享助手以 deps 注入。
import { ok, fail, isOk, AppError } from '../result.mjs';
import { applyShelfOne } from '../shelf-service.mjs';
import { BACKLOG_DEFAULTS, BACKLOG_KIND_TEXT, backlogBuckets, normalizeInterval } from '../backlog.mjs';
import { fillOneBacklog, BACKLOG_STEP } from '../backlog-service.mjs';
import { SHELF_OWNER, shelfOwnerText } from '../stock.mjs';
import { COLLECTION_STATUS, errorBackoffMs } from '../collection.mjs';
import { JOB_STATUS, JOB_PAUSE_REASON, JOB_KINDS, pauseVerdict } from '../jobs.mjs';
import { planBacklogResume, RESUME_ACTION } from '../job-reconcile.mjs';
import { applyResumeStop } from '../shared/resume-stop.mjs';
import { pauseRelease, releaseInFinally } from '../shared/job-release.mjs';
import { buildBacklogView } from '../shared/backlog-view.mjs';

export function createBacklogService(deps) {
  const { requireAccount, cookiesFor, log, emit, clientFactory, jobView, backlogEntry, backlogs, shelfOwner, stopBacklogOffline, notifier, catalog, jobs, jobsRuntime, backlogIdlePollMs, backlogIntervalMs, backlogMaxRetries, collectionMaxErrors, collectionRhythm } = deps;

  /** 补上架参数表。 */
  function svc_backlogMeta() {
    return {
      intervalMs: backlogIntervalMs,
      minIntervalMs: BACKLOG_DEFAULTS.minIntervalMs,
      idlePollMs: backlogIdlePollMs,
      maxRetries: backlogMaxRetries,
      kinds: Object.entries(BACKLOG_KIND_TEXT).map(([value, label]) => ({ value, label })),
    };
  }

  /** 某一账号的补上架视图：分桶计数 + 运行态 + 台账。 */
  function svc_backlogView(accountId) {
    const id = String(accountId ?? '');
    if (!id) return null;
    const buckets = backlogBuckets(catalog.listLocal(id), { maxRetries: backlogMaxRetries });
    const owner = shelfOwner(id);
    return buildBacklogView({
      id, buckets, owner, ownerText: shelfOwnerText(owner),
      entry: backlogEntry(id),
      job: jobView(JOB_KINDS.backlog.kind, id),
      intervalMs: backlogIntervalMs,
      idlePollMs: backlogIdlePollMs,
      maxRetries: backlogMaxRetries,
    });
  }

  /** 开始自动补上架：显式启动的后台任务（不学「默认开着一直跑」）。 */
  async function svc_startBacklog({ accountId, intervalMs = undefined } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const existing = backlogEntry(id);
    if (existing && existing.status === COLLECTION_STATUS.RUNNING) {
      return fail(new AppError('BACKLOG_RUNNING', '该账号的自动补上架已经在跑：先「暂停」或「停止」再重新开始'));
    }
    if (existing && existing.status === COLLECTION_STATUS.PAUSED) {
      return fail(new AppError('BACKLOG_RUNNING', '该账号的自动补上架在暂停中：点「继续」接着跑，或点「停止」结束'));
    }
    // 上架职责互斥：备货在跑时，补上架不去写同一批货架（同一条被两条线各写一次就是两次真实写入）。
    if (shelfOwner(id) === SHELF_OWNER.STOCK) {
      return fail(new AppError('SHELF_OWNER_BUSY', shelfOwnerText(SHELF_OWNER.STOCK)
        + '：先暂停或停止「备货」，再开始自动补上架'));
    }
    const cookies = await cookiesFor(id);
    if (!cookies) return fail(new AppError('NO_COOKIES', '该账号本机没有登录态，请先扫码授权'));
    const buckets = backlogBuckets(catalog.listLocal(id), { maxRetries: backlogMaxRetries });
    if (!buckets.pending) {
      return fail(new AppError('NO_BACKLOG', '当前没有待上架的积压（' + buckets.total + ' 件已全部处理或需人工），先采集或导入商品再试'));
    }
    const interval = normalizeInterval(intervalMs === undefined ? backlogIntervalMs : intervalMs);
    const claim = jobsRuntime.claim(id, '自动补上架');
    if (claim.error) return fail(claim.error);
    try {
      const client = clientFactory({ accountId: id, cookies, signal: undefined });
      const entry = {
        client, taskId: claim.taskId, record: claim.record,
        timer: null, hasTimer: false, scheduledAt: 0, busy: false, released: false,
        status: COLLECTION_STATUS.RUNNING, message: '',
        errorStreak: 0, idleLogged: false,
        counters: { done: 0, failed: 0, manual: 0, awaiting: 0, nonRetryable: 0 },
        intervalMs: interval,
      };
      backlogs.set(id, entry);
      await log(id, 'info', 'backlog_start',
        '开始自动补上架：待上架 ' + buckets.pending + ' 件，每条间隔 ' + Math.round(interval / 1000) + ' 秒',
        { pending: buckets.pending, intervalMs: interval });
      await jobsRuntime.sync(JOB_KINDS.backlog.kind, id, {
        status: JOB_STATUS.RUNNING, pauseReason: '', message: '',
        windowBound: Boolean(JOB_KINDS.backlog.windowBound),
      });
      jobsRuntime.schedule(entry, 0, () => svc_backlogTick({ accountId: id }));
      emit('backlog', { accountId: id, view: svc_backlogView(id) });
      return ok(svc_backlogView(id));
    } catch (e) {
      jobsRuntime.clear(backlogEntry(id));
      jobsRuntime.release(claim, { accountId: id, status: 'failed', error: String(e?.message || e) });
      backlogs.delete(id);
      return fail(new AppError('BACKLOG_ERROR', '开始自动补上架失败：' + String(e?.message || e)));
    }
  }

  async function svc_pauseBacklog({ accountId, reason = '用户暂停补上架', reasonCode = JOB_PAUSE_REASON.USER } = {}) {
    const id = String(accountId ?? '');
    const entry = backlogEntry(id);
    const view = jobView(JOB_KINDS.backlog.kind, id);
    // 统一终态守卫：STOPPED 不可暂停（也不写台账），PAUSED 幂等，仅 RUNNING 推进。
    const verdict = pauseVerdict(entry && entry.status, view && view.status);
    if (verdict === 'reject') return fail(new AppError('BACKLOG_NOT_RUNNING', '当前没有在跑的自动补上架'));
    if (verdict === 'idempotent') return ok(svc_backlogView(id));
    if (entry) {
      entry.status = COLLECTION_STATUS.PAUSED;
      entry.message = String(reason);
      jobsRuntime.clear(entry);
      pauseRelease(entry, { jobsRuntime, id, error: '已暂停' });
    }
    await jobsRuntime.pause(JOB_KINDS.backlog.kind, id, { reason: reasonCode, message: String(reason) });
    await log(id, 'info', 'backlog_pause', '自动补上架已暂停：' + String(reason), { reason: reasonCode });
    emit('backlog', { accountId: id, view: svc_backlogView(id) });
    return ok(svc_backlogView(id));
  }

  /** 继续补上架：先只读对账（登录态 + 当前积压件数），对不上就按现状重建或保持暂停。 */
  async function svc_resumeBacklog({ accountId } = {}) {
    const id = String(accountId ?? '');
    const entry = backlogEntry(id);
    if (entry && entry.status === COLLECTION_STATUS.RUNNING) {
      return fail(new AppError('BACKLOG_RUNNING', '该账号的自动补上架已经在跑，不需要「继续」'));
    }
    if (entry && entry.status === COLLECTION_STATUS.STOPPED) {
      return fail(new AppError('BACKLOG_NOT_RUNNING', '当前自动补上架已停止（停止是终态）：要再跑请重新点「开始补上架」'));
    }
    const saved = jobView(JOB_KINDS.backlog.kind, id);
    const cursor = saved ? saved.cursor : {};
    if (!entry && (!saved || saved.status !== JOB_STATUS.PAUSED)) {
      return fail(new AppError('BACKLOG_NOT_RUNNING', '当前没有可继续的自动补上架：先「开始补上架」'));
    }
    if (shelfOwner(id) === SHELF_OWNER.STOCK) {
      return fail(new AppError('SHELF_OWNER_BUSY', shelfOwnerText(SHELF_OWNER.STOCK)
        + '：先暂停或停止「备货」，再继续自动补上架'));
    }
    const cookies = await cookiesFor(id);
    if (!cookies) {
      await jobsRuntime.pause(JOB_KINDS.backlog.kind, id, {
        reason: JOB_PAUSE_REASON.ACCOUNT_OFFLINE,
        message: '本机没有该账号的登录态，无法继续；请重新扫码授权',
        cursor,
      });
      return fail(new AppError('NO_COOKIES', '该账号本机没有登录态，请先扫码授权'));
    }
    const buckets = backlogBuckets(catalog.listLocal(id), { maxRetries: backlogMaxRetries });

    const stateChanged = () => {
      const curAfter = backlogEntry(id);
      const curJobAfter = jobView(JOB_KINDS.backlog.kind, id);
      return curAfter !== entry || curAfter?.status === COLLECTION_STATUS.STOPPED || curAfter?.status === COLLECTION_STATUS.RUNNING || curJobAfter?.status === JOB_STATUS.STOPPED;
    };

    let decision;
    try {
      const client = clientFactory({ accountId: id, cookies, signal: undefined });
      const probeRes = await client.sysInfo();
      decision = planBacklogResume({
        cursor,
        platform: {
          ok: isOk(probeRes),
          reason: isOk(probeRes) ? '' : String(probeRes.error?.message || '登录态读取失败'),
          pending: buckets.pending,
        },
      });
    } catch (e) {
      if (stateChanged()) return fail(new AppError('JOB_STATE_CHANGED', '补上架状态已变化，本次恢复已取消'));
      const message = '恢复前对账失败，未做任何写入：' + String(e?.message || e);
      await jobsRuntime.pause(JOB_KINDS.backlog.kind, id, {
        reason: JOB_PAUSE_REASON.RECONCILE, message, cursor,
      });
      await log(id, 'warn', 'backlog_resume_reconcile_error', message);
      return fail(new AppError('RECONCILE_BLOCKED', message));
    }

    if (stateChanged()) {
      return fail(new AppError('JOB_STATE_CHANGED', '补上架状态已变化，本次恢复已取消'));
    }
    if (decision.action === RESUME_ACTION.BLOCK) {
      await jobsRuntime.pause(JOB_KINDS.backlog.kind, id, {
        reason: JOB_PAUSE_REASON.RECONCILE, message: decision.message, cursor,
      });
      await log(id, 'warn', 'backlog_resume_blocked', decision.message, { verdict: decision.verdict });
      emit('backlog', { accountId: id, view: svc_backlogView(id) });
      return fail(new AppError('RECONCILE_BLOCKED', decision.message, { verdict: decision.verdict }));
    }
    if (decision.action === RESUME_ACTION.STOP) {
      // P0-10：内存条目一并落终态，别让视图停在「已暂停」把重开挡死。
      await applyResumeStop(entry, id, decision, { jobs, jobsRuntime, log, emit, kind: JOB_KINDS.backlog.kind, channel: 'backlog', view: svc_backlogView, logKind: 'backlog_resume_stopped', stoppedStatus: COLLECTION_STATUS.STOPPED });
      return fail(new AppError('NO_BACKLOG', decision.message));
    }

    const claim = jobsRuntime.claim(id, '自动补上架');
    if (claim.error) return fail(claim.error);
    try {
      const client = clientFactory({ accountId: id, cookies, signal: undefined });
      const next = {
        client, taskId: claim.taskId, record: claim.record,
        timer: null, hasTimer: false, scheduledAt: 0, busy: false, released: false,
        status: COLLECTION_STATUS.RUNNING, message: '',
        errorStreak: 0, idleLogged: false,
        counters: entry ? { ...entry.counters } : { done: 0, failed: 0, manual: 0, awaiting: 0, nonRetryable: 0 },
        intervalMs: entry ? entry.intervalMs : backlogIntervalMs,
      };
      backlogs.set(id, next);
      await jobsRuntime.sync(JOB_KINDS.backlog.kind, id, {
        status: JOB_STATUS.RUNNING, pauseReason: '', message: decision.note || '',
        windowBound: Boolean(JOB_KINDS.backlog.windowBound),
      });
      await log(id, decision.action === RESUME_ACTION.REBUILD ? 'warn' : 'info',
        decision.action === RESUME_ACTION.REBUILD ? 'backlog_resume_rebuilt' : 'backlog_resume',
        (decision.note || '自动补上架已继续') + '（对账结论：' + decision.verdict + '）',
        { verdict: decision.verdict, pending: decision.pendingCount });
      jobsRuntime.schedule(next, 0, () => svc_backlogTick({ accountId: id }));
      emit('backlog', { accountId: id, view: svc_backlogView(id) });
      return ok(svc_backlogView(id));
    } catch (e) {
      jobsRuntime.release(claim, { accountId: id, status: 'failed', error: String(e?.message || e) });
      if (entry) backlogs.set(id, entry); else backlogs.delete(id); // P1-23：还原暂停条目
      return fail(new AppError('BACKLOG_ERROR', '恢复补上架失败：' + String(e?.message || e)));
    }
  }

  async function svc_stopBacklog({ accountId, reason = '用户停止补上架' } = {}) {
    const id = String(accountId ?? '');
    const entry = backlogEntry(id);
    if (!entry) {
      const view = jobView(JOB_KINDS.backlog.kind, id);
      if (!view || view.status === JOB_STATUS.STOPPED) {
        return fail(new AppError('BACKLOG_NOT_RUNNING', '当前没有在跑的自动补上架'));
      }
      await jobs.stop(JOB_KINDS.backlog.kind, id, { message: String(reason) });
      await log(id, 'warn', 'backlog_stop', '自动补上架已停止：' + String(reason));
      emit('backlog', { accountId: id, view: svc_backlogView(id) });
      return ok(svc_backlogView(id));
    }
    entry.status = COLLECTION_STATUS.STOPPED;
    entry.message = String(reason);
    jobsRuntime.clear(entry);
    pauseRelease(entry, { jobsRuntime, id, error: String(reason) }); // 在途则延后到 tick finally
    await jobs.stop(JOB_KINDS.backlog.kind, id, { message: String(reason) });
    await log(id, 'warn', 'backlog_stop', '自动补上架已停止：' + String(reason));
    emit('backlog', { accountId: id, view: svc_backlogView(id) });
    return ok(svc_backlogView(id));
  }

  /**
   * 跑一拍补上架：挑一条 → 加一次货架 → 按三态回写。
   *
   * 「不无限重试同一条」由三处保证：
   *   1) 结果未知（unknown）不再自动重发，标成「待确认」；
   *   2) 需人工授权的永久搁置；
   *   3) 明确拒绝累计到上限后移出自动队列。
   */
  async function svc_backlogTick({ accountId } = {}) {
    const id = String(accountId ?? '');
    const entry = backlogEntry(id);
    if (!entry) return { action: 'idle', stop: false, waitMs: 0 };
    if (entry.busy) return { action: 'busy', stop: false, waitMs: 0 };
    entry.busy = true;
    try {
      if (entry.status !== COLLECTION_STATUS.RUNNING) return { action: 'idle', stop: false, waitMs: 0 };
      // 收尾：await 之后用户可能已暂停/停止（两者都会把 entry.status 置成非 RUNNING）。
      // 此时只沿用台账原状态（不传 status），绝不写回 RUNNING、也不再排下一拍。
      const isCurrent = () => backlogEntry(id) === entry;
      const settleTail = async (waitMs) => {
        if (!isCurrent()) return;
        const live = entry.status === COLLECTION_STATUS.RUNNING;
        await jobsRuntime.sync(JOB_KINDS.backlog.kind, id, live ? { status: JOB_STATUS.RUNNING } : {});
        if (live) jobsRuntime.schedule(entry, waitMs, () => svc_backlogTick({ accountId: id }));
      };
      const rows = catalog.listLocal(id);
      const out = await fillOneBacklog({
        rows,
        maxRetries: backlogMaxRetries,
        applyShelf: (args) => applyShelfOne({ client: entry.client, ...args }),
        markResult: (rel, patch) => catalog.markShelfResult(id, rel, patch),
      });

      if (out.status === BACKLOG_STEP.SESSION_INVALID) {
        const message = '登录态已失效，自动补上架已停线：' + String(out.detail || '');
        await stopBacklogOffline(id, message);
        notifier.notify(id);
        await log(id, 'error', 'backlog_session_invalid', message);
        return { action: 'stopped', stop: true, message, waitMs: 0 };
      }

      if (out.status === BACKLOG_STEP.EMPTY) {
        if (!entry.idleLogged) {
          entry.idleLogged = true;
          await log(id, 'info', 'backlog_idle',
            '积压已清空，进入低速轮询（每 ' + Math.round(backlogIdlePollMs / 1000) + ' 秒检查一次新积压）');
        }
        await settleTail(backlogIdlePollMs);
        emit('backlog', { accountId: id, view: svc_backlogView(id) });
        return { action: 'empty', stop: false, waitMs: backlogIdlePollMs };
      }
      entry.idleLogged = false;

      if (!isCurrent()) return { action: 'stale', stop: false, waitMs: 0 };
      if (out.status === BACKLOG_STEP.ERROR) {
        if (entry.status !== COLLECTION_STATUS.RUNNING) {
          await settleTail(0);
          return { action: 'stale', stop: false, waitMs: 0 };
        }
        entry.errorStreak += 1;
        if (entry.errorStreak >= collectionMaxErrors) {
          const message = '连续 ' + entry.errorStreak + ' 次加货架异常（最近：' + String(out.detail || '') + '），'
            + '已暂停自动补上架：请检查网络后点「继续」';
          entry.status = COLLECTION_STATUS.PAUSED;
          entry.message = message;
          jobsRuntime.clear(entry);
          if (!entry.released) {
            jobsRuntime.release({ taskId: entry.taskId, record: entry.record }, { accountId: id, status: 'failed', error: message });
            entry.released = true;
          }
          await jobsRuntime.pause(JOB_KINDS.backlog.kind, id, {
            reason: JOB_PAUSE_REASON.RATE_LIMIT, message, cursor: jobsRuntime.cursor(JOB_KINDS.backlog.kind, id),
          });
          await log(id, 'warn', 'backlog_pause_errors', message);
          emit('backlog', { accountId: id, view: svc_backlogView(id) });
          return { action: 'paused', stop: true, message, waitMs: 0 };
        }
        const wait = errorBackoffMs({ streak: entry.errorStreak, baseMs: collectionRhythm.errorBackoffMs });
        await settleTail(wait);
        await log(id, 'warn', 'backlog_error',
          '加货架异常（第 ' + entry.errorStreak + ' 次连续失败）：' + String(out.detail || '')
          + '；' + Math.round(wait / 1000) + ' 秒后重试', { streak: entry.errorStreak, waitMs: wait });
        emit('backlog', { accountId: id, view: svc_backlogView(id) });
        return { action: 'error', stop: false, waitMs: wait };
      }

      // 处理掉一条（成功或已定性）：计数 + 日志 + 下一拍
      if (out.status === BACKLOG_STEP.SHELVED) {
        entry.counters.done += 1;
        entry.errorStreak = 0;
      } else if (out.status === BACKLOG_STEP.RETRYABLE) {
        entry.counters.failed += 1;
        entry.errorStreak += 1;
      } else if (out.status === BACKLOG_STEP.NON_RETRYABLE) {
        entry.counters.nonRetryable += 1;
        entry.errorStreak = 0;
      } else if (out.status === BACKLOG_STEP.MANUAL) {
        entry.counters.manual += 1;
        entry.errorStreak = 0;
      } else if (out.status === BACKLOG_STEP.AWAITING_CONFIRM) {
        entry.counters.awaiting += 1;
        entry.errorStreak = 0;
      }

      if (entry.errorStreak >= collectionMaxErrors) {
        if (entry.status !== COLLECTION_STATUS.RUNNING) {
          await settleTail(0);
          return { action: 'stale', stop: false, waitMs: 0 };
        }
        const message = '连续 ' + entry.errorStreak + ' 条商品都被平台拒绝，已暂停自动补上架：'
          + '请确认货架状态或稍后再继续（同一条不会被无限重试）';
        entry.status = COLLECTION_STATUS.PAUSED;
        entry.message = message;
        jobsRuntime.clear(entry);
        if (!entry.released) {
          jobsRuntime.release({ taskId: entry.taskId, record: entry.record }, { accountId: id, status: 'failed', error: message });
          entry.released = true;
        }
        await jobsRuntime.pause(JOB_KINDS.backlog.kind, id, {
          reason: JOB_PAUSE_REASON.RATE_LIMIT, message, cursor: jobsRuntime.cursor(JOB_KINDS.backlog.kind, id),
        });
        await log(id, 'warn', 'backlog_pause_rejected', message);
        emit('backlog', { accountId: id, view: svc_backlogView(id) });
        return { action: 'paused', stop: true, message, waitMs: 0 };
      }

      const buckets = backlogBuckets(catalog.listLocal(id), { maxRetries: backlogMaxRetries });
      await log(id, out.status === BACKLOG_STEP.SHELVED ? 'info' : 'warn', 'backlog_' + out.status,
        (BACKLOG_KIND_TEXT[out.kind] || String(out.status)) + '：' + String(out.title || out.relItemId || '').slice(0, 60)
        + (out.detail ? '（' + out.detail + '）' : '') + '；剩余待上架 ' + buckets.pending + ' 件',
        { item: out.relItemId, kind: out.kind, writes: out.writeCalls, pending: buckets.pending });
      await settleTail(entry.intervalMs);
      emit('backlog', { accountId: id, view: svc_backlogView(id) });
      return {
        action: out.status, stop: false, waitMs: entry.intervalMs,
        relItemId: out.relItemId, kind: out.kind, pending: buckets.pending,
      };
    } catch (e) {
      const message = '自动补上架执行出错，已暂停：' + String(e?.message || e);
      if (backlogEntry(id) !== entry || entry.status !== COLLECTION_STATUS.RUNNING) {
        return { action: 'stale', stop: true, message, waitMs: 0 };
      }
      entry.status = COLLECTION_STATUS.PAUSED;
      entry.message = message;
      jobsRuntime.clear(entry);
      if (!entry.released) {
        jobsRuntime.release({ taskId: entry.taskId, record: entry.record }, { accountId: id, status: 'failed', error: message });
        entry.released = true;
      }
      await jobsRuntime.pause(JOB_KINDS.backlog.kind, id, {
        reason: JOB_PAUSE_REASON.USER, message, cursor: jobsRuntime.cursor(JOB_KINDS.backlog.kind, id),
      });
      await log(id, 'error', 'backlog_error_fatal', message);
      emit('backlog', { accountId: id, view: svc_backlogView(id) });
      return { action: 'paused', stop: true, message, waitMs: 0 };
    } finally {
      releaseInFinally({ entry, current: backlogEntry(id), jobsRuntime });
      entry.busy = false;
    }
  }

  return {
    backlogMeta: svc_backlogMeta,
    backlogView: svc_backlogView,
    startBacklog: svc_startBacklog,
    pauseBacklog: svc_pauseBacklog,
    resumeBacklog: svc_resumeBacklog,
    stopBacklog: svc_stopBacklog,
    backlogTick: svc_backlogTick,
  };
}
