// 弹幕监听服务：从 domain.mjs 纯搬迁，无行为变更。
// 只依赖 ports / store / jobs-runtime / 纯工具；共享助手以 deps 注入。
import { ok, fail, AppError } from '../result.mjs';
import { maskLiveStreamId } from '../cart.mjs';
import { danmakuCursor } from '../danmaku.mjs';
import { JOB_STATUS, JOB_PAUSE_REASON, JOB_KINDS, createJob, canStopWithoutEntry } from '../jobs.mjs';
import { buildDanmakuView, buildDanmakuPoller, runDanmakuTick } from '../shared/danmaku-shared.mjs';

export function createDanmakuService(deps) {
  const {
    requireAccount, cookiesFor, clientFactory, ensureLiveId, selfProfile,
    commentSenderFor, followSleep, danmakuPollers, replyStore, emit, log,
    jobView, jobs, jobsRuntime, followSchedule, now, onUnmatchedComment = null,
  } = deps;

  function svc_danmakuView(accountId) {
    const id = String(accountId ?? '');
    return buildDanmakuView({
      id,
      entry: danmakuPollers.get(id),
      rec: jobs.view(JOB_KINDS.danmaku.kind, id),
    });
  }

  // 启动主体：全新启动(warmup=false) 与 重启恢复(warmup=true + 历史 recentIds) 共用。
  async function startInternal(id, { warmup = false, initialSeen = [] } = {}) {
    const cookies = await cookiesFor(id);
    if (!cookies) return fail(new AppError('NO_COOKIES', '该账号本机没有登录态，请先扫码授权'));
    const client = clientFactory({ accountId: id, cookies, signal: undefined });
    const live = await ensureLiveId(id, client);
    if (!live.id) return fail(new AppError('NO_LIVE_STREAM', live.reason || '没有读到当前直播间，请先开播并点「探测直播间」'));
    const profile = await selfProfile(id);
    const claim = jobsRuntime.claim(id, '弹幕监听', 'f');
    if (claim.error) return fail(claim.error);
    let entry = null;
    try {
      const job = createJob({ kind: JOB_KINDS.danmaku.kind, accountId: id, now: now });
      job.start();
      const startCursor = danmakuCursor(live.id, { recentIds: initialSeen });
      job.setCursor(startCursor);
      entry = {
        job, client, taskId: claim.taskId, record: claim.record, released: false,
        running: true, poller: null, newCount: 0, selfSkipped: 0, liveId: live.id,
        // P1-26：代次。暂停/恢复/停止各推一次，在途的一拍据它判断自己是否已过期。
        generation: 1,
        lastComments: [], autoReplies: [], timer: null, hasTimer: false, fetchOnce: null,
      };
      const sender = commentSenderFor(id);
      const poller = buildDanmakuPoller({
        liveId: live.id, accountId: id, profile, entry, replyStore, emit,
        log: (level, kind, message) => log(id, level, kind, message),
        sender, warmup, initialSeen, now: now, sleep: followSleep || undefined,
        onUnmatchedComment: onUnmatchedComment ? (c, meta) => onUnmatchedComment(id, c, meta?.liveId || live.id) : null,
      });
      entry.poller = poller;
      await jobs.upsert({
        kind: JOB_KINDS.danmaku.kind, accountId: id, status: JOB_STATUS.RUNNING,
        windowBound: true, cursor: startCursor,
      });
      // P1-30：先落台账再写 Map。台账失败时不能留下 running=true 的幽灵条目。
      danmakuPollers.set(id, entry);
      // 每轮拉取作为一拍：挂到 entry.fetchOnce 供同进程 resume 复用。
      const svc_fetchOnce = async () => {
        const gen = entry.generation;
        const stopNow = await runDanmakuTick({
          id, entry, poller, client: entry.client, liveId: live.id, jobsRuntime,
          isStale: () => entry.generation !== gen,
          log: (level, kind, message) => log(id, level, kind, message),
          // P1-27：poller 只记原因，停线在这里做——此时游标已经落盘。
          onShouldStop: (msg) => svc_pauseDanmaku({
            accountId: id, reason: msg || '直播间持续无弹幕或接口异常，可能已下播', reasonCode: JOB_PAUSE_REASON.RECONCILE,
          }),
        });
        if (stopNow || entry.generation !== gen) return;
        // P0-15：整拍结束发一次带 view 的快照；单条弹幕的增量事件只带 kind，界面本地追加。
        emit('danmaku', { accountId: id, view: svc_danmakuView(id) });
        if (entry.running && !poller.stopped) followSchedule(entry, svc_fetchOnce, 3000);
      };
      entry.fetchOnce = svc_fetchOnce;
      followSchedule(entry, svc_fetchOnce, 0);
      await log(id, 'info', 'danmaku_start', '弹幕监听已启动（直播间 ' + maskLiveStreamId(live.id) + '）');
      emit('danmaku', { accountId: id, view: svc_danmakuView(id) });
      return ok(svc_danmakuView(id));
    } catch (e) {
      if (entry && danmakuPollers.get(id) === entry) danmakuPollers.delete(id);
      jobsRuntime.release(claim, { accountId: id, status: 'failed', error: String(e?.message || e) });
      return fail(new AppError('DANMAKU_ERROR', '启动弹幕监听失败：' + String(e?.message || e)));
    }
  }

  async function svc_startDanmaku({ accountId } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const existing = danmakuPollers.get(id);
    if (existing && existing.running) {
      return fail(new AppError('DANMAKU_RUNNING', '该账号的弹幕监听已在运行：先停止再重新开始'));
    }
    // 全新启动默认 warmup=false：维持 T3（第 1 拍即对旧窗口发出回复）。
    return startInternal(id, { warmup: false, initialSeen: [] });
  }

  async function svc_pauseDanmaku({ accountId, reason = '用户暂停', reasonCode = JOB_PAUSE_REASON.USER } = {}) {
    const id = String(accountId ?? '');
    const entry = danmakuPollers.get(id);
    if (!entry) {
      const view = jobView(JOB_KINDS.danmaku.kind, id);
      if (view && view.status === JOB_STATUS.PAUSED) return ok(view);
      return fail(new AppError('DANMAKU_NOT_RUNNING', '当前没有在跑的弹幕监听'));
    }
    entry.running = false;
    entry.generation += 1;
    if (entry.poller) entry.poller.stop();
    jobsRuntime.clear(entry);
    entry.job.pause({ reason: reasonCode, message: String(reason) });
    if (!entry.released) {
      jobsRuntime.release({ taskId: entry.taskId, record: entry.record }, { status: 'done', error: '已暂停' });
      entry.released = true;
    }
    // 保留 entry 在 danmakuPollers 中：同进程 resume 要复用它的 poller + seen。
    await jobsRuntime.pause(JOB_KINDS.danmaku.kind, id, {
      reason: reasonCode, message: String(reason), cursor: entry.job.cursor,
    });
    await log(id, 'info', 'danmaku_pause', '弹幕监听已暂停：' + String(reason), { reason: reasonCode });
    emit('danmaku', { accountId: id, view: svc_danmakuView(id) });
    return ok(svc_danmakuView(id));
  }

  async function svc_resumeDanmaku({ accountId } = {}) {
    const id = String(accountId ?? '');
    const view = jobView(JOB_KINDS.danmaku.kind, id);
    if (!view || view.status !== JOB_STATUS.PAUSED) {
      return fail(new AppError('DANMAKU_NOT_PAUSED', '当前没有暂停中的弹幕监听，不能继续'));
    }
    const entry = danmakuPollers.get(id);
    if (entry && entry.poller && entry.liveId === (view.cursor && view.cursor.liveStreamId)) {
      // 同进程恢复：校验登录态与 liveId 未变，复用原 poller 与 seen，不预热、不重建。
      const cookies = await cookiesFor(id);
      if (!cookies) return fail(new AppError('NO_COOKIES', '该账号本机没有登录态，请先扫码授权'));
      const client = clientFactory({ accountId: id, cookies, signal: undefined });
      const live = await ensureLiveId(id, client);
      if (!live.id || live.id !== entry.liveId) {
        // 直播间换了：旧 seen 属于另一场，丢弃后走重启预热路径。
        entry.running = false; entry.poller.stop(); jobsRuntime.clear(entry); danmakuPollers.delete(id);
        return startInternal(id, { warmup: true, initialSeen: [] });
      }
      const claim = jobsRuntime.claim(id, '弹幕监听', 'f');
      if (claim.error) return fail(claim.error);
      // P1-30：台账先写成功，才把运行态装回 entry；失败就停在原来的暂停态。
      try {
        await jobs.upsert({
          kind: JOB_KINDS.danmaku.kind, accountId: id, status: JOB_STATUS.RUNNING,
          windowBound: true, cursor: entry.job.cursor,
        });
      } catch (err) {
        jobsRuntime.release(claim, { accountId: id, status: 'failed', error: String(err?.message || err) });
        return fail(new AppError('DANMAKU_ERROR', '恢复弹幕监听失败：' + String(err?.message || err)));
      }
      entry.client = client;
      entry.taskId = claim.taskId; entry.record = claim.record; entry.released = false;
      entry.running = true;
      entry.generation += 1;
      entry.poller.resume();
      entry.job.resume();
      followSchedule(entry, entry.fetchOnce, 0);
      await log(id, 'info', 'danmaku_resume', '弹幕监听已继续（直播间 ' + maskLiveStreamId(live.id) + '）');
      emit('danmaku', { accountId: id, view: svc_danmakuView(id) });
      return ok(svc_danmakuView(id));
    }
    // 重启后恢复（本进程无 entry）：用历史 recentIds 过滤 + 首拍预热，杜绝旧弹幕二次回复。
    if (entry) { entry.running = false; if (entry.poller) entry.poller.stop(); jobsRuntime.clear(entry); danmakuPollers.delete(id); }
    return startInternal(id, { warmup: true, initialSeen: (view.cursor && view.cursor.recentIds) || [] });
  }

  async function svc_stopDanmaku({ accountId, reason = '用户停止' } = {}) {
    const id = String(accountId ?? '');
    const entry = danmakuPollers.get(id);
    const view = entry ? null : jobView(JOB_KINDS.danmaku.kind, id);
    // P2-8 统一终态守卫：重启后内存无 entry，台账非 STOPPED（含 PAUSED）也要能收口成终态。
    if (!entry && !canStopWithoutEntry(view)) return fail(new AppError('DANMAKU_NOT_RUNNING', '当前没有在跑的弹幕监听'));
    if (entry) {
      entry.running = false;
      entry.generation += 1;
      if (entry.poller) entry.poller.stop();
      jobsRuntime.clear(entry);
      entry.job.stop({ message: String(reason) });
      if (!entry.released) {
        jobsRuntime.release({ taskId: entry.taskId, record: entry.record }, { status: 'done', error: String(reason) });
        entry.released = true;
      }
    }
    await jobs.stop(JOB_KINDS.danmaku.kind, id, { message: String(reason), cursor: entry ? entry.job.cursor : view.cursor });
    if (entry) danmakuPollers.delete(id);
    await log(id, 'info', 'danmaku_stop', '弹幕监听已停止：' + String(reason));
    emit('danmaku', { accountId: id, view: svc_danmakuView(id) });
    return ok(svc_danmakuView(id));
  }

  return {
    danmakuView: svc_danmakuView,
    startDanmaku: svc_startDanmaku,
    pauseDanmaku: svc_pauseDanmaku,
    resumeDanmaku: svc_resumeDanmaku,
    stopDanmaku: svc_stopDanmaku,
  };
}
