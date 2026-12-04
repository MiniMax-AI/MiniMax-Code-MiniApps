// 讲解轮换服务：从 domain.mjs 纯搬迁，无行为变更。
// 只依赖 ports / store / jobs-runtime / 纯工具；共享助手以 deps 注入。
import { ok, fail, AppError } from '../result.mjs';
import { readCart, detectLiveStreamId } from '../cart-service.mjs';
import { maskLiveStreamId } from '../cart.mjs';
import { createRotation, ROTATION_STATUS, STOP_REASON } from '../rotation.mjs';
import { rotationStep } from '../rotation-service.mjs';
import { JOB_STATUS, JOB_PAUSE_REASON, JOB_KINDS } from '../jobs.mjs';
import { planRotationResume, RESUME_ACTION } from '../job-reconcile.mjs';
import { rotationLogLevel, rotationStatusText as statusTextShared, buildRotationView, withRotationRemaining } from '../shared/rotation-view.mjs';
import { pauseRelease, releaseInFinally } from '../shared/job-release.mjs';
import { haltStopLedger } from '../shared/halt-jobs.mjs';

export function createRotationService(deps) {
  const { requireAccount, cookiesFor, ensureLiveId, explainThrottleFor, log, jobView, emit, clientFactory, now, rotationEntry, catalog, jobs, jobsRuntime, rotations, explainHoldMs, explainBackoffMaxMs, explainTooFastLimit } = deps;

  function svc_rotationSchedule(accountId, waitMs) {
    const entry = rotationEntry(accountId);
    if (!entry) return false;
    // 业务差异：只有 RUNNING 才排下一拍；旧定时器已在基座内先摘掉。
    return jobsRuntime.schedule(entry, waitMs, () => svc_rotationTick({ accountId }), {
      isAllowed: () => entry.rotation.status === ROTATION_STATUS.RUNNING,
    });
  }

  /** 轮换日志：级别与中文说法都在 shared/rotation-view.mjs，这里只负责发出。 */
  function svc_rotationLog(accountId, kind, message, fields) {
    void log(accountId, rotationLogLevel(kind), kind, message, fields);
  }

  /** 轮换状态视图（界面唯一来源）。没有轮换对象时返回 null，界面据此显示"未开始"。 */
  function svc_rotationView(accountId) {
    const id = String(accountId ?? '');
    const entry = rotationEntry(id);
    if (!entry) return null;
    return buildRotationView({
      id, rotation: entry.rotation, localRows: catalog.listLocal(id),
      holdMs: explainHoldMs, backoffMaxMs: explainBackoffMaxMs,
    });
  }

  /** E1/E3：开始轮换。队列与游标由状态机按「本地顺序 + 锚点续讲」算，不采信平台车序。 */
  async function svc_startRotation({ accountId } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const existing = rotationEntry(id);
    if (existing && existing.rotation.status === ROTATION_STATUS.RUNNING) {
      return fail(new AppError('ROTATION_RUNNING', '该账号的讲解轮换已经在跑：先「停止」再重新开始'));
    }
    if (existing && existing.rotation.status === ROTATION_STATUS.PAUSED) {
      return fail(new AppError('ROTATION_RUNNING', '该账号的讲解轮换在暂停中：点「继续」接着跑，或点「停止」结束'));
    }
    const cookies = await cookiesFor(id);
    if (!cookies) return fail(new AppError('NO_COOKIES', '该账号本机没有登录态，请先扫码授权'));
    const claim = jobsRuntime.claim(id, '讲解轮换');
    if (claim.error) return fail(claim.error);
    try {
      const client = clientFactory({ accountId: id, cookies, signal: undefined });
      const live = await ensureLiveId(id, client);
      if (!live.id) {
        jobsRuntime.release(claim, { accountId: id, status: 'failed', error: '没有直播间' });
        await log(id, 'warn', 'rotation_no_live', live.reason || '没有直播间 ID，未开始轮换');
        return fail(new AppError('NO_LIVE_STREAM', live.reason || '没有读到当前直播间：请先开播并点「探测直播间」'));
      }
      const fresh = await readCart(client);
      if (!fresh.ok) {
        jobsRuntime.release(claim, { accountId: id, status: 'failed', error: fresh.reason });
        await log(id, 'warn', 'rotation_start_read_failed', '读小黄车失败，未开始轮换：' + String(fresh.reason || ''));
        return fail(new AppError('CART_UNREADABLE',
          '读不到小黄车，不能开始轮换（读不到车就不知道车上有什么）：' + String(fresh.reason || '')));
      }
      const rotation = createRotation({
        now: now, holdMs: explainHoldMs, capMs: explainBackoffMaxMs, tooFastLimit: explainTooFastLimit,
      });
      rotation.attachLive(live.id);
      const built = rotation.beginRound({ curIds: fresh.ids });
      if (built.reason === 'empty') {
        jobsRuntime.release(claim, { accountId: id, status: 'failed', error: '车上没有商品' });
        await log(id, 'warn', 'rotation_empty_cart', '车上没有可讲解的商品，未开始轮换');
        return fail(new AppError('EMPTY_CART', '车上没有可讲解的商品：先「上车」再开始轮换'));
      }
      rotation.start(live.id);
      rotations.set(id, {
        rotation, client, taskId: claim.taskId, record: claim.record,
        timer: null, hasTimer: false, scheduledAt: 0, busy: false, released: false,
      });
      await log(id, 'info', 'rotation_start',
        '开始讲解轮换：队列 ' + built.queue.length + ' 个，从第 ' + (built.idx + 1) + ' 个开始',
        { queue: built.queue.length, idx: built.idx, live: maskLiveStreamId(live.id) });
      // 台账写入必须发生在排下一拍之前：否则「已开始」只存在于内存，进程一退就丢了。
      await jobsRuntime.sync(JOB_KINDS.rotation.kind, id, {
        status: JOB_STATUS.RUNNING,
        pauseReason: '',
        message: '',
        windowBound: Boolean(JOB_KINDS.rotation.windowBound),
      });
      svc_rotationSchedule(id, 0);
      emit('rotation', { accountId: id, view: svc_rotationView(id) });
      return ok(svc_rotationView(id));
    } catch (e) {
      jobsRuntime.clear(rotationEntry(id));
      rotations.delete(id);
      jobsRuntime.release(claim, { accountId: id, status: 'failed', error: String(e?.message || e) });
      return fail(new AppError('ROTATION_ERROR', '开始轮换失败：' + String(e?.message || e)));
    }
  }

  /** 暂停：摘下定时器并释放账号锁，让用户能去做别的写操作。 */
  async function svc_pauseRotation({ accountId, reason = '用户暂停', reasonCode = JOB_PAUSE_REASON.USER } = {}) {
    const id = String(accountId ?? '');
    const entry = rotationEntry(id);
    if (!entry) {
      // 重启后内存里没有状态机，但台账里可能已经是暂停：按「已经暂停」如实回答，
      // 而不是报一个会让界面误以为任务还在跑的错误。
      const view = jobView(JOB_KINDS.rotation.kind, id);
      if (view && view.status === JOB_STATUS.PAUSED) return ok(view);
      return fail(new AppError('ROTATION_NOT_RUNNING', '当前没有在跑的讲解轮换'));
    }
    if (!entry.rotation.pause(reason)) {
      return fail(new AppError('ROTATION_NOT_RUNNING',
        '当前轮换状态是「' + statusTextShared(entry.rotation.status) + '」，不能暂停；只有运行中才能暂停'));
    }
    jobsRuntime.clear(entry);
    pauseRelease(entry, { jobsRuntime, id, error: '已暂停' });
    // 台账先落盘再回话：界面看到「已暂停」时，磁盘上也必须已经是暂停，
    // 否则进程恰好在这一瞬间退出，重开就会变成「运行中」（幽灵）。
    await jobsRuntime.sync(JOB_KINDS.rotation.kind, id, {
      status: JOB_STATUS.PAUSED, pauseReason: reasonCode, message: String(reason),
    });
    await log(id, 'info', 'rotation_pause', '讲解轮换已暂停：' + String(reason),
      { reason: reasonCode });
    emit('rotation', { accountId: id, view: svc_rotationView(id) });
    return ok(svc_rotationView(id));
  }

  /**
   * 继续：先做**只读对账**，再决定继续 / 重建队列 / 原地不动。
   *
   * 顺序不能省：恢复时按旧记录直接写，是这一层最危险的失败方式——本地记着「车上 1、2、3」，
   * 平台实际已经不是这批了，接着讲就是把货讲错、把账算错。所以这里先只读地读两样东西
   * （当前直播间、车上商品），比对之后才允许写。
   *
   * 三种结论：
   *   continue  本地与平台一致 -> 从游标原位置继续
   *   rebuild   集合变了      -> 按本地顺序重建队列、锚点续讲（不从头再来）
   *   block     读不到 / 换场 -> 保持暂停并说明原因，**不发任何写请求**
   *
   * 进程重启后内存里没有状态机：从台账的游标重建，这就是「重开能接着跑」。
   */
  async function svc_resumeRotation({ accountId } = {}) {
    const id = String(accountId ?? '');
    const entry = rotationEntry(id);
    if (entry && entry.rotation.status === ROTATION_STATUS.RUNNING) {
      return fail(new AppError('ROTATION_RUNNING', '该账号的讲解轮换已经在跑，不需要「继续」'));
    }
    if (entry && entry.rotation.status === ROTATION_STATUS.STOPPED) {
      return fail(new AppError('ROTATION_NOT_RUNNING',
        '当前轮换已停止（停止是终态）：要再跑请重新点「开始轮换」'));
    }
    const saved = jobView(JOB_KINDS.rotation.kind, id);
    const cursor = entry ? entry.rotation.cursor() : (saved && saved.cursor);
    const canRehydrate = !entry && saved && saved.status === JOB_STATUS.PAUSED
      && cursor && Array.isArray(cursor.queue) && cursor.queue.length > 0;
    if (!entry && !canRehydrate) {
      return fail(new AppError('ROTATION_NOT_RUNNING', '当前没有可继续的讲解轮换：先「开始轮换」'));
    }

    const cookies = await cookiesFor(id);
    if (!cookies) {
      await jobsRuntime.pause(JOB_KINDS.rotation.kind, id, {
        reason: JOB_PAUSE_REASON.ACCOUNT_OFFLINE,
        message: '本机没有该账号的登录态，无法继续；请重新扫码授权',
        cursor: cursor || {},
      });
      return fail(new AppError('NO_COOKIES', '该账号本机没有登录态，请先扫码授权'));
    }

    const stateChanged = () => {
      const c = rotationEntry(id);
      const j = jobView(JOB_KINDS.rotation.kind, id);
      return c !== entry || c?.rotation?.status === ROTATION_STATUS.STOPPED || c?.rotation?.status === ROTATION_STATUS.RUNNING || j?.status === JOB_STATUS.STOPPED;
    };

    let plan;
    let client;
    try {
      client = clientFactory({ accountId: id, cookies, signal: undefined });
      // 只读：探测直播间 + 读车。两步都不改平台状态。
      const live = await detectLiveStreamId(client);
      const fresh = await readCart(client);
      plan = planRotationResume({
        cursor,
        platform: {
          ok: fresh.ok, ids: fresh.ids, liveStreamId: live.id,
          reason: fresh.ok ? live.reason : (fresh.reason || live.reason),
        },
      });
    } catch (e) {
      if (stateChanged()) return fail(new AppError('JOB_STATE_CHANGED', '轮换状态已变化，本次恢复已取消'));
      const message = '恢复前对账失败，未做任何写入：' + String(e?.message || e);
      await jobsRuntime.pause(JOB_KINDS.rotation.kind, id, {
        reason: JOB_PAUSE_REASON.RECONCILE, message, cursor: cursor || {},
      });
      await log(id, 'warn', 'rotation_resume_reconcile_error', message);
      return fail(new AppError('RECONCILE_BLOCKED', message));
    }

    if (stateChanged()) {
      return fail(new AppError('JOB_STATE_CHANGED', '轮换状态已变化，本次恢复已取消'));
    }

    if (plan.action === RESUME_ACTION.BLOCK) {
      await jobsRuntime.pause(JOB_KINDS.rotation.kind, id, {
        reason: JOB_PAUSE_REASON.RECONCILE, message: plan.message, cursor: cursor || {},
      });
      await log(id, 'warn', 'rotation_resume_blocked', plan.message, { verdict: plan.verdict });
      emit('rotation', { accountId: id, view: svc_rotationView(id) });
      return fail(new AppError('RECONCILE_BLOCKED', plan.message, { verdict: plan.verdict }));
    }

    if (plan.action === RESUME_ACTION.STOP) {
      if (entry) {
        entry.rotation.stop(STOP_REASON.EMPTY_CART, plan.message);
        jobsRuntime.clear(entry);
        pauseRelease(entry, { jobsRuntime, id, status: 'failed', error: plan.message });
      }
      await jobs.stop(JOB_KINDS.rotation.kind, id, { message: plan.message });
      await log(id, 'warn', 'rotation_resume_stopped', plan.message, { verdict: plan.verdict });
      emit('rotation', { accountId: id, view: svc_rotationView(id) });
      return fail(new AppError('EMPTY_CART', plan.message));
    }

    const claim = jobsRuntime.claim(id, '讲解轮换');
    if (claim.error) return fail(claim.error);
    try {
      // 用对账后的队列/游标新建一份状态机：旧的（若有）可能带着上一场的计数，
      // 直接改它的内部字段比新建更容易留下「半旧半新」的状态。
      const rotation = createRotation({
        now: now, holdMs: explainHoldMs, capMs: explainBackoffMaxMs, tooFastLimit: explainTooFastLimit,
      });
      rotation.attachLive(plan.liveStreamId);
      rotation.restore({
        queue: plan.queue,
        idx: plan.idx,
        lastItemId: cursor.lastItemId,
        round: cursor.round,
        explained: cursor.explained,
        failed: cursor.failed,
      });
      rotation.start(plan.liveStreamId);
      jobsRuntime.clear(entry);
      rotations.set(id, {
        rotation, client, taskId: claim.taskId, record: claim.record,
        timer: null, hasTimer: false, scheduledAt: 0, busy: false, released: false,
      });
      await jobsRuntime.sync(JOB_KINDS.rotation.kind, id, {
        status: JOB_STATUS.RUNNING, pauseReason: '', message: plan.note || '',
        cursor: rotation.cursor(), windowBound: Boolean(JOB_KINDS.rotation.windowBound),
      });
      await log(id, plan.action === RESUME_ACTION.REBUILD ? 'warn' : 'info',
        plan.action === RESUME_ACTION.REBUILD ? 'rotation_resume_rebuilt' : 'rotation_resume',
        (plan.note || '讲解轮换已继续') + '（对账结论：' + plan.verdict + '）',
        { verdict: plan.verdict, queue: plan.queue.length, idx: plan.idx });
      svc_rotationSchedule(id, 0);
      emit('rotation', { accountId: id, view: svc_rotationView(id) });
      return ok(svc_rotationView(id));
    } catch (e) {
      jobsRuntime.clear(rotationEntry(id));
      if (entry) rotations.set(id, entry); else rotations.delete(id);
      jobsRuntime.release(claim, { accountId: id, status: 'failed', error: String(e?.message || e) });
      return fail(new AppError('ROTATION_ERROR', '恢复轮换失败：' + String(e?.message || e)));
    }
  }

  /** 停止：状态机置 stopped、摘定时器、释放锁。这三件事必须一起做，缺一个就是"假停"。 */
  async function svc_stopRotation({ accountId, reason = '用户停止' } = {}) {
    const id = String(accountId ?? '');
    const entry = rotationEntry(id);
    if (!entry) {
      // 重启后没有内存状态机，但台账里仍有暂停中的任务：停止要能把它收口成终态，
      // 否则界面上会永远留一条「可恢复」的记录，用户无法真正结束它。
      const view = jobView(JOB_KINDS.rotation.kind, id);
      if (!view || view.status === JOB_STATUS.STOPPED) {
        return fail(new AppError('ROTATION_NOT_RUNNING', '当前没有在跑的讲解轮换'));
      }
      await jobs.stop(JOB_KINDS.rotation.kind, id, { message: String(reason) });
      await log(id, 'warn', 'rotation_stop', '讲解轮换已停止：' + String(reason));
      // P1-34：重启后没有状态机，只能给台账视图；补上 remaining/progress，与正常路径同形。
      const stoppedView = withRotationRemaining(jobView(JOB_KINDS.rotation.kind, id));
      emit('rotation', { accountId: id, view: stoppedView });
      return ok(stoppedView);
    }
    entry.rotation.stop(STOP_REASON.MANUAL, reason);
    jobsRuntime.clear(entry);
    pauseRelease(entry, { jobsRuntime, id, error: String(reason) });
    await jobs.stop(JOB_KINDS.rotation.kind, id, { message: String(reason) });
    await log(id, 'warn', 'rotation_stop', '讲解轮换已停止：' + String(reason));
    emit('rotation', { accountId: id, view: svc_rotationView(id) });
    return ok(svc_rotationView(id));
  }

  /**
   * 跑一拍。由定时器驱动，也允许被测试直接驱动（同一段逻辑，不另设测试入口）。
   * 返回本拍结论 + 下一拍的等待时长；stop=true 表示这一拍已经把轮换停下。
   */
  async function svc_rotationTick({ accountId } = {}) {
    const id = String(accountId ?? '');
    const entry = rotationEntry(id);
    if (!entry) return { action: 'idle', stop: false, waitMs: 0 };
    if (entry.busy) return { action: 'busy', stop: false, waitMs: 0 };
    entry.busy = true;
    // P0-6 句柄校验：每个 await 之后若 Map 里已不是本 entry，
    // 就不再写台账 / 排下一拍 / 推视图，避免旧 tick 覆盖新任务状态。
    const isCurrent = () => rotationEntry(id) === entry;
    try {
      const out = await rotationStep({
        rotation: entry.rotation,
        client: entry.client,
        throttle: explainThrottleFor(id),
        upgrade: ({ ids, sales }) => catalog.upgradeToFixed(id, { ids, sales }),
        fixedIds: () => Array.from(catalog.fixedIds(id)),
        log: (kind, message, fields) => svc_rotationLog(id, kind, message, fields),
      });
      // 讲解成功的商品打上讲解时间，供结算默认豁免判定「已讲过一轮」。
      if (out.action === 'explained' && out.ok && out.itemId) await catalog.markExplained(id, String(out.itemId));
      if (out.stop) {
        jobsRuntime.clear(entry);
        if (!entry.released) {
          const failed = entry.rotation.status === ROTATION_STATUS.STOPPED;
          jobsRuntime.release({ taskId: entry.taskId, record: entry.record }, {
            status: failed ? 'failed' : 'done', error: String(out.message || ''),
          });
          entry.released = true;
        }
        // 每拍停下都要把「为什么停」写进台账：限频是暂停（可恢复），
        // 流消失/读不到车是停止（不可恢复），两者在界面上必须长得不一样。
        const stopped = entry.rotation.status === ROTATION_STATUS.STOPPED;
        if (isCurrent()) {
          await jobsRuntime.sync(JOB_KINDS.rotation.kind, id, {
            status: stopped ? JOB_STATUS.STOPPED : JOB_STATUS.PAUSED,
            pauseReason: stopped ? '' : JOB_PAUSE_REASON.RATE_LIMIT,
            message: String(out.message || ''),
          });
        }
      } else {
        // 在飞时用户可能已暂停/停止：只补游标（不传 status 即沿用原值），绝不写回运行中、
        // 也不再排下一拍。否则界面显示在跑、磁盘也记 running，实际已经停了。
        const live = isCurrent() && entry.rotation.status === ROTATION_STATUS.RUNNING;
        const cursor = entry.rotation.cursor();
        if (isCurrent()) {
          await jobsRuntime.sync(JOB_KINDS.rotation.kind, id, live ? { status: JOB_STATUS.RUNNING, cursor } : { cursor });
          if (live) svc_rotationSchedule(id, out.waitMs);
        }
      }
      if (isCurrent()) emit('rotation', { accountId: id, view: svc_rotationView(id) });
      return out;
    } catch (e) {
      const message = '轮换执行出错，已停止：' + String(e?.message || e);
      entry.rotation.stop(STOP_REASON.ERROR, message);
      jobsRuntime.clear(entry);
      svc_rotationLog(id, 'rotation_error', message, {});
      if (!entry.released) {
        jobsRuntime.release({ taskId: entry.taskId, record: entry.record }, { status: 'failed', error: message });
        entry.released = true;
      }
      // P1-9：异常分支必须写台账终态，否则磁盘一直残留 running，
      // 重启后界面显示「还在跑」却没有任何定时器。与 haltAccountJobs 共用收口助手。
      if (isCurrent()) {
        await haltStopLedger(jobs, null, JOB_KINDS.rotation.kind, id, message, entry.rotation.cursor());
        emit('rotation', { accountId: id, view: svc_rotationView(id) });
      }
      return { action: 'stopped', stop: true, waitMs: 0, stopKind: STOP_REASON.ERROR, message };
    } finally {
      entry.busy = false;
      releaseInFinally({ entry, current: rotationEntry(id), jobsRuntime });
    }
  }

  return {
    rotationView: svc_rotationView,
    startRotation: svc_startRotation,
    pauseRotation: svc_pauseRotation,
    resumeRotation: svc_resumeRotation,
    stopRotation: svc_stopRotation,
    rotationTick: svc_rotationTick,
  };
}
