// 自动采集服务：从 domain.mjs 纯搬迁，无行为变更。
// 只依赖 ports / store / jobs-runtime / 纯工具；共享助手以 deps 注入。
import { ok, fail, isOk, AppError } from '../result.mjs';
import { CATEGORIES } from '../catalog.mjs';
import { PRESET, PAGE_SIZE as COLLECT_PAGE_SIZE, COLLECTION_STATUS, COLLECTION_STOP, ZERO_DATA_MULTIPLIERS, EMPTY_BACKOFF_MS, dwellMsOf, buildGroups, trimToBudget, fullRoundRetryMs, createCollectionRun } from '../collection.mjs';
import { buildCollectionMeta } from '../shared/snapshot-meta.mjs';
import { collectOneGroup, mergeGroupCounts, describeGroup, GROUP_RESULT } from '../collection-service.mjs';
import { JOB_STATUS, JOB_PAUSE_REASON, JOB_KINDS, pauseVerdict } from '../jobs.mjs';
import { planCollectionResume, RESUME_ACTION } from '../job-reconcile.mjs';
import { pauseRelease, releaseInFinally } from '../shared/job-release.mjs';

export function createCollectionService(deps) {
  const { requireAccount, cookiesFor, log, emit, clientFactory, now, jobView, collectionEntry, collections, backlogView, stopCollectionOffline, notifier, catalog, collectionStore, jobs, jobsRuntime, collectionHours, collectionMaxEmptyRounds, collectionMaxErrors, collectionPagesPerGroup, collectionRhythm, collectionSleep } = deps;

  /** 按当前关键词库生成采集计划：每个词一份筛选组序列，按每词时长预算裁剪。 */
  function svc_collectionPlan(id, keywords, preset, hours) {
    const list = (Array.isArray(keywords) ? keywords : []).map((k) => String(k || '').trim()).filter(Boolean);
    if (!list.length) return [];
    const budgetMs = dwellMsOf(hours === undefined ? collectionHours : hours);
    const all = buildGroups({ preset, categories: CATEGORIES });
    const kept = trimToBudget({
      groups: all, budgetMs, rhythm: collectionRhythm, pagesPerGroup: collectionPagesPerGroup,
    }).groups;
    return list.map((keyword) => ({ keyword, groups: kept.map((gr) => ({ ...gr })) }));
  }

  /** 采集参数表：界面照画，不自己抄档位/节奏/上限（组装逻辑在 shared/snapshot-meta）。 */
  function svc_collectionMeta() {
    return buildCollectionMeta({
      rhythm: collectionRhythm,
      hours: collectionHours,
      maxErrors: collectionMaxErrors,
      maxEmptyRounds: collectionMaxEmptyRounds,
      pagesPerGroup: collectionPagesPerGroup,
    });
  }

  /** 某一账号的采集视图（界面唯一来源）：关键词、累计计数、运行态、台账、积压。 */
  function svc_collectionView(accountId) {
    const id = String(accountId ?? '');
    if (!id) return null;
    const store = collectionStore.snapshot(id);
    const entry = collectionEntry(id);
    const job = jobView(JOB_KINDS.collection.kind, id);
    const run = entry ? entry.run.view() : null;
    const status = run ? run.status : (job ? job.status : COLLECTION_STATUS.IDLE);
    const statusText = run
      ? (run.running ? '运行中' : (run.paused ? '已暂停' : '已停止'))
      : (job ? job.statusText : '未开始');
    return {
      accountId: id,
      keywords: store.keywords,
      keywordLimits: store.limits,
      totals: store.stats,
      lastAt: store.lastAt,
      run,
      job,
      status,
      statusText,
      pauseReasonText: job ? job.pauseReasonText : '',
      resumeHint: job ? job.resumeHint : '',
      waitMs: run ? run.waitMs : 0,
      hours: entry ? entry.meta.hours : collectionHours,
      preset: entry ? entry.meta.preset : PRESET.OFF,
      rhythm: { ...collectionRhythm },
      // 采集与补上架在同一屏上，界面要能同时看到「采进来的货」与「还有多少没上架」。
      backlog: backlogView(id),
    };
  }

  async function svc_listKeywords({ accountId } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    return ok(collectionStore.snapshot(id));
  }

  /**
   * 添加关键词：支持一次粘贴多行（换行/逗号/分号都当分隔符）。
   * 重复的按幂等跳过，空行忽略——重复添加不该产生第二行，否则同一词会被跑两遍。
   */
  async function svc_addKeywords({ accountId, text = '', keywords = null } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const list = Array.isArray(keywords)
      ? keywords
      : String(text ?? '').split(/[\r\n,，;；]+/).map((s) => s.trim()).filter(Boolean);
    if (!list.length) return fail(new AppError('BAD_REQUEST', '请填写至少一个关键词'));
    const out = await collectionStore.addKeywords(id, list);
    await log(id, 'info', 'collection_keywords_add',
      '关键词库新增 ' + out.added.length + ' 个' + (out.exists.length ? '（已有 ' + out.exists.length + ' 个重复已跳过）' : '')
      + (out.full ? '；已达上限，' + out.full + ' 个未加入' : ''),
      { added: out.added.length, exists: out.exists.length, full: out.full });
    const snap = collectionStore.snapshot(id);
    emit('collection', { accountId: id, view: svc_collectionView(id) });
    return ok({ added: out.added, exists: out.exists, full: out.full, empty: out.empty, ...snap });
  }

  async function svc_removeKeyword({ accountId, keyword = '' } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const text = String(keyword ?? '').trim();
    if (!text) return fail(new AppError('BAD_REQUEST', '缺少要删除的关键词'));
    const out = await collectionStore.removeKeyword(id, text);
    if (!out.removed) return fail(new AppError('KEYWORD_NOT_FOUND', '关键词「' + text + '」不在库里（可能已被删除）'));
    await log(id, 'info', 'collection_keywords_del', '关键词库删除：' + text);
    const snap = collectionStore.snapshot(id);
    emit('collection', { accountId: id, view: svc_collectionView(id) });
    return ok(snap);
  }

  /**
   * 开始采集。
   *
   * 三条前置必须都在：账号存在、本机有登录态、关键词库非空。
   * 少任何一条都直接失败并说清缺什么，而不是「先跑起来再说」——空跑会在日志里
   * 留下一条永远没有下一拍的「运行中」。
   */
  async function svc_startCollection({ accountId, hours = undefined, preset = PRESET.OFF } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const existing = collectionEntry(id);
    if (existing && existing.run.status === COLLECTION_STATUS.RUNNING) {
      return fail(new AppError('COLLECTION_RUNNING', '该账号的自动采集已经在跑：先「暂停」或「停止」再重新开始'));
    }
    if (existing && existing.run.status === COLLECTION_STATUS.PAUSED) {
      return fail(new AppError('COLLECTION_RUNNING', '该账号的自动采集在暂停中：点「继续」接着跑，或点「停止」结束'));
    }
    const keywords = collectionStore.listKeywords(id);
    if (!keywords.length) {
      return fail(new AppError('NO_KEYWORDS', '关键词库是空的：先在关键词库添加至少一个关键词，再开始采集'));
    }
    const cookies = await cookiesFor(id);
    if (!cookies) return fail(new AppError('NO_COOKIES', '该账号本机没有登录态，请先扫码授权'));
    const plan = svc_collectionPlan(id, keywords, preset, hours);
    if (!plan.length) return fail(new AppError('NO_KEYWORDS', '关键词库里没有可用关键词'));

    const claim = jobsRuntime.claim(id, '自动采集');
    if (claim.error) return fail(claim.error);
    try {
      const client = clientFactory({ accountId: id, cookies, signal: undefined });
      const run = createCollectionRun({
        now: now,
        rhythm: collectionRhythm,
        hours: hours === undefined ? collectionHours : hours,
        maxErrors: collectionMaxErrors,
        maxEmptyRounds: collectionMaxEmptyRounds,
        pagesPerGroup: collectionPagesPerGroup,
      });
      run.loadPlan(plan);
      run.start();
      const entry = {
        run, client, taskId: claim.taskId, record: claim.record,
        timer: null, hasTimer: false, scheduledAt: 0, busy: false, released: false,
        seen: new Set(), seenKeyword: run.keyword,
        passAccepted: 0,
        meta: { preset: String(preset || PRESET.OFF), hours: hours === undefined ? collectionHours : hours },
      };
      collections.set(id, entry);
      await log(id, 'info', 'collection_start',
        '开始自动采集：关键词 ' + plan.length + ' 个，每词上限 ' + entry.meta.hours + ' 小时，'
        + '每组最多 ' + collectionPagesPerGroup + ' 页（翻页间隔 ' + collectionRhythm.searchIntervalMs + 'ms）',
        { keywords: plan.length, hours: entry.meta.hours, preset: entry.meta.preset, groups: plan[0].groups.length });
      await jobsRuntime.sync(JOB_KINDS.collection.kind, id, {
        status: JOB_STATUS.RUNNING, pauseReason: '', message: '',
        windowBound: Boolean(JOB_KINDS.collection.windowBound),
      });
      jobsRuntime.schedule(entry, 0, () => svc_collectionTick({ accountId: id }));
      emit('collection', { accountId: id, view: svc_collectionView(id) });
      return ok(svc_collectionView(id));
    } catch (e) {
      jobsRuntime.clear(collectionEntry(id));
      jobsRuntime.release(claim, { accountId: id, status: 'failed', error: String(e?.message || e) });
      collections.delete(id);
      return fail(new AppError('COLLECTION_ERROR', '开始采集失败：' + String(e?.message || e)));
    }
  }

  /** 暂停：摘定时器 + 释放账号锁，让用户能去做别的写操作。 */
  async function svc_pauseCollection({ accountId, reason = '用户暂停采集', reasonCode = JOB_PAUSE_REASON.USER } = {}) {
    const id = String(accountId ?? '');
    const entry = collectionEntry(id);
    const view = jobView(JOB_KINDS.collection.kind, id);
    // 统一终态守卫：STOPPED 不可暂停（也不写台账），PAUSED 幂等，仅 RUNNING 推进。
    const verdict = pauseVerdict(entry && entry.run.status, view && view.status);
    if (verdict === 'reject') return fail(new AppError('COLLECTION_NOT_RUNNING', '当前没有在跑的自动采集'));
    if (verdict === 'idempotent') return ok(svc_collectionView(id));
    if (entry) {
      if (!entry.run.pause(reason)) {
        return fail(new AppError('COLLECTION_NOT_RUNNING',
          '当前采集状态是「' + entry.run.view().status + '」，不能暂停；只有运行中才能暂停'));
      }
      jobsRuntime.clear(entry);
      pauseRelease(entry, { jobsRuntime, id, error: '已暂停' });
    }
    await jobsRuntime.pause(JOB_KINDS.collection.kind, id, { reason: reasonCode, message: String(reason) });
    await log(id, 'info', 'collection_pause', '自动采集已暂停：' + String(reason), { reason: reasonCode });
    emit('collection', { accountId: id, view: svc_collectionView(id) });
    return ok(svc_collectionView(id));
  }

  /**
   * 继续：先只读对账（登录态可读 + 关键词库与上次是否一致），再决定继续 / 重建 / 不动。
   *
   * 采集只读平台，但「按旧关键词硬跑」会让用户以为在采他已经删掉的词，
   * 所以关键词库变了就按新库重建（尽量停在同一个词上），而不是照旧游标硬跑。
   */
  async function svc_resumeCollection({ accountId } = {}) {
    const id = String(accountId ?? '');
    const entry = collectionEntry(id);
    if (entry && entry.run.status === COLLECTION_STATUS.RUNNING) {
      return fail(new AppError('COLLECTION_RUNNING', '该账号的自动采集已经在跑，不需要「继续」'));
    }
    if (entry && entry.run.status === COLLECTION_STATUS.STOPPED) {
      return fail(new AppError('COLLECTION_NOT_RUNNING', '当前采集已停止（停止是终态）：要再跑请重新点「开始采集」'));
    }
    const saved = jobView(JOB_KINDS.collection.kind, id);
    const cursor = entry ? jobsRuntime.cursor(JOB_KINDS.collection.kind, id) : (saved && saved.cursor);
    const canRehydrate = !entry && saved && saved.status === JOB_STATUS.PAUSED
      && cursor && Array.isArray(cursor.plan) && cursor.plan.length > 0;
    if (!entry && !canRehydrate) {
      return fail(new AppError('COLLECTION_NOT_RUNNING', '当前没有可继续的自动采集：先「开始采集」'));
    }

    const cookies = await cookiesFor(id);
    if (!cookies) {
      await jobsRuntime.pause(JOB_KINDS.collection.kind, id, {
        reason: JOB_PAUSE_REASON.ACCOUNT_OFFLINE,
        message: '本机没有该账号的登录态，无法继续；请重新扫码授权',
        cursor: cursor || {},
      });
      return fail(new AppError('NO_COOKIES', '该账号本机没有登录态，请先扫码授权'));
    }

    const meta = entry
      ? { ...entry.meta }
      : { preset: cursor?.preset || PRESET.OFF, hours: cursor?.hours === undefined ? collectionHours : cursor.hours };
    const plan = svc_collectionPlan(id, collectionStore.listKeywords(id), meta.preset, meta.hours);

    const stateChanged = () => {
      const curAfter = collectionEntry(id);
      const curJobAfter = jobView(JOB_KINDS.collection.kind, id);
      return curAfter !== entry || curAfter?.run?.status === COLLECTION_STATUS.STOPPED || curAfter?.run?.status === COLLECTION_STATUS.RUNNING || curJobAfter?.status === JOB_STATUS.STOPPED;
    };

    let decision;
    try {
      const client = clientFactory({ accountId: id, cookies, signal: undefined });
      // 只读探测：一次登录态读，不碰商品池、不产生写。
      const probeRes = await client.sysInfo();
      const probe = {
        ok: isOk(probeRes),
        reason: isOk(probeRes) ? '' : String(probeRes.error?.message || '登录态读取失败'),
      };
      decision = planCollectionResume({ cursor: cursor || {}, platform: probe, plan });
    } catch (e) {
      if (stateChanged()) return fail(new AppError('JOB_STATE_CHANGED', '采集状态已变化，本次恢复已取消'));
      const message = '恢复前对账失败，未做任何写入：' + String(e?.message || e);
      await jobsRuntime.pause(JOB_KINDS.collection.kind, id, {
        reason: JOB_PAUSE_REASON.RECONCILE, message, cursor: cursor || {},
      });
      await log(id, 'warn', 'collection_resume_reconcile_error', message);
      return fail(new AppError('RECONCILE_BLOCKED', message));
    }

    if (stateChanged()) {
      return fail(new AppError('JOB_STATE_CHANGED', '采集状态已变化，本次恢复已取消'));
    }
    if (decision.action === RESUME_ACTION.BLOCK) {
      await jobsRuntime.pause(JOB_KINDS.collection.kind, id, {
        reason: JOB_PAUSE_REASON.RECONCILE, message: decision.message, cursor: cursor || {},
      });
      await log(id, 'warn', 'collection_resume_blocked', decision.message, { verdict: decision.verdict });
      emit('collection', { accountId: id, view: svc_collectionView(id) });
      return fail(new AppError('RECONCILE_BLOCKED', decision.message, { verdict: decision.verdict }));
    }
    if (decision.action === RESUME_ACTION.STOP) {
      if (entry) {
        entry.run.stop(COLLECTION_STOP.NO_KEYWORDS, decision.message);
        jobsRuntime.clear(entry);
        pauseRelease(entry, { jobsRuntime, id, error: decision.message });
      }
      await jobs.stop(JOB_KINDS.collection.kind, id, { message: decision.message });
      await log(id, 'warn', 'collection_resume_stopped', decision.message, { verdict: decision.verdict });
      emit('collection', { accountId: id, view: svc_collectionView(id) });
      return fail(new AppError('NO_KEYWORDS', decision.message));
    }

    const claim = jobsRuntime.claim(id, '自动采集');
    if (claim.error) return fail(claim.error);
    try {
      const client = clientFactory({ accountId: id, cookies, signal: undefined });
      const run = createCollectionRun({
        now: now,
        rhythm: collectionRhythm,
        hours: meta.hours,
        maxErrors: collectionMaxErrors,
        maxEmptyRounds: collectionMaxEmptyRounds,
        pagesPerGroup: collectionPagesPerGroup,
      });
      run.loadPlan(decision.plan);
      run.restore({
        ...(cursor || {}),
        plan: decision.plan,
        planIdx: decision.planIdx,
        groupIdx: decision.groupIdx,
      });
      run.start();
      jobsRuntime.clear(entry);
      const next = {
        run, client, taskId: claim.taskId, record: claim.record,
        timer: null, hasTimer: false, scheduledAt: 0, busy: false, released: false,
        seen: new Set(), seenKeyword: run.keyword, passAccepted: 0,
        meta,
      };
      collections.set(id, next);
      await jobsRuntime.sync(JOB_KINDS.collection.kind, id, {
        status: JOB_STATUS.RUNNING, pauseReason: '', message: decision.note || '',
        windowBound: Boolean(JOB_KINDS.collection.windowBound),
      });
      await log(id, decision.action === RESUME_ACTION.REBUILD ? 'warn' : 'info',
        decision.action === RESUME_ACTION.REBUILD ? 'collection_resume_rebuilt' : 'collection_resume',
        (decision.note || '自动采集已继续') + '（对账结论：' + decision.verdict + '）',
        { verdict: decision.verdict, keyword: run.keyword });
      jobsRuntime.schedule(next, 0, () => svc_collectionTick({ accountId: id }));
      emit('collection', { accountId: id, view: svc_collectionView(id) });
      return ok(svc_collectionView(id));
    } catch (e) {
      jobsRuntime.clear(collectionEntry(id));
      jobsRuntime.release(claim, { accountId: id, status: 'failed', error: String(e?.message || e) });
      if (entry) collections.set(id, entry); else collections.delete(id);
      return fail(new AppError('COLLECTION_ERROR', '恢复采集失败：' + String(e?.message || e)));
    }
  }

  async function svc_stopCollection({ accountId, reason = '用户停止采集' } = {}) {
    const id = String(accountId ?? '');
    const entry = collectionEntry(id);
    if (!entry) {
      const view = jobView(JOB_KINDS.collection.kind, id);
      if (!view || view.status === JOB_STATUS.STOPPED) {
        return fail(new AppError('COLLECTION_NOT_RUNNING', '当前没有在跑的自动采集'));
      }
      await jobs.stop(JOB_KINDS.collection.kind, id, { message: String(reason) });
      await log(id, 'warn', 'collection_stop', '自动采集已停止：' + String(reason));
      emit('collection', { accountId: id, view: svc_collectionView(id) });
      return ok(svc_collectionView(id));
    }
    if (!entry.run.stop(COLLECTION_STOP.MANUAL, String(reason))) {
      return fail(new AppError('COLLECTION_NOT_RUNNING', '当前采集状态不能停止'));
    }
    jobsRuntime.clear(entry);
    pauseRelease(entry, { jobsRuntime, id, error: String(reason) }); // 在途则延后到 tick finally
    await jobs.stop(JOB_KINDS.collection.kind, id, { message: String(reason) });
    await log(id, 'warn', 'collection_stop', '自动采集已停止：' + String(reason));
    emit('collection', { accountId: id, view: svc_collectionView(id) });
    return ok(svc_collectionView(id));
  }

  /**
   * 跑一拍采集：翻当前组 → 去重/入库 → 按结果决定「换组 / 换词 / 退避 / 停」。
   *
   * 顺序不能调换：先判「本词到点没有」（到点必换词，否则一个词会把整场占满），
   * 再跑一组，最后才按本组结果推进。反过来就会出现「刚换词又立刻被判超时」。
   */
  async function svc_collectionTick({ accountId } = {}) {
    const id = String(accountId ?? '');
    const entry = collectionEntry(id);
    if (!entry) return { action: 'idle', stop: false, waitMs: 0 };
    if (entry.busy) return { action: 'busy', stop: false, waitMs: 0 };
    entry.busy = true;
    try {
      const run = entry.run;
      if (run.status !== COLLECTION_STATUS.RUNNING) return { action: 'idle', stop: false, waitMs: 0 };
      // 收尾：await 之后用户可能已暂停/停止。此时只能沿用台账原状态（不传 status 即沿用），
      // 绝不写回 RUNNING、也不再排下一拍；否则界面显示在跑、磁盘也记 running，停止终态会被降级。
      const settleTail = async (waitMs) => {
        // P1-22：旧 tick 不再写台账/排拍（条目已被新任务替换时）。
        if (collectionEntry(id) !== entry) return;
        // 复读 entry.run（不闭包 tick 开头的 run）：暂停→继续会换新 run 对象，
        // 旧对象的状态已过期，用它判断会把「刚继续」误判成已停。
        const live = entry.run && entry.run.status === COLLECTION_STATUS.RUNNING;
        await jobsRuntime.sync(JOB_KINDS.collection.kind, id, live ? { status: JOB_STATUS.RUNNING } : {});
        if (live) jobsRuntime.schedule(entry, waitMs, () => svc_collectionTick({ accountId: id }));
      };

      // ---- 1) 本词到点：换词（不管有没有新品）----
      if (run.due(now())) {
        const before = run.keyword;
        const moved = run.advanceKeyword();
        entry.seen.clear();
        entry.seenKeyword = run.keyword;
        let wait = collectionRhythm.keywordSwitchMs;
        if (moved.wrapped) {
          const rounds = run.recordFullRound({ accepted: entry.passAccepted });
          entry.passAccepted = 0;
          if (rounds > 0) {
            wait = fullRoundRetryMs({ emptyFullRounds: rounds });
            await log(id, 'info', 'collection_full_round_empty',
              '关键词整轮跑完但没有采到新品（连续 ' + rounds + ' 轮），' + Math.round(wait / 1000) + ' 秒后重新开始',
              { rounds, waitMs: wait });
          }
        }
        await settleTail(wait);
        await log(id, 'info', 'collection_keyword_switch',
          '换词：' + (before ? '「' + before + '」' : '') + ' → 「' + run.keyword + '」', { waitMs: wait });
        emit('collection', { accountId: id, view: svc_collectionView(id) });
        return { action: 'switch_keyword', keyword: run.keyword, waitMs: wait };
      }

      // ---- 2) 跑当前组 ----
      const target = run.current();
      if (!target) {
        const message = '没有可用的采集组（关键词库可能被清空），采集已停止';
        run.stop(COLLECTION_STOP.NO_KEYWORDS, message);
        jobsRuntime.clear(entry);
        if (!entry.released) {
          jobsRuntime.release({ taskId: entry.taskId, record: entry.record }, { accountId: id, status: 'failed', error: message });
          entry.released = true;
        }
        await jobs.stop(JOB_KINDS.collection.kind, id, { message });
        await log(id, 'warn', 'collection_no_target', message);
        emit('collection', { accountId: id, view: svc_collectionView(id) });
        return { action: 'stopped', stop: true, message, waitMs: 0 };
      }
      if (entry.seenKeyword !== target.keyword) {
        entry.seen.clear();
        entry.seenKeyword = target.keyword;
      }

      const groupOut = await collectOneGroup({
        client: entry.client,
        keyword: target.keyword,
        spec: target.group.spec,
        existingIds: catalog.localIds(id),
        seen: entry.seen,
        sleep: collectionSleep || undefined,
        isStopped: () => run.status !== COLLECTION_STATUS.RUNNING,
        rhythm: collectionRhythm,
        maxPages: collectionPagesPerGroup,
        pageSize: COLLECT_PAGE_SIZE,
      });

      if (groupOut.status === GROUP_RESULT.STOPPED) {
        return { action: 'paused', stop: false, waitMs: 0 };
      }

      // ---- 3) 失败：分类 → 退避 / 停线 ----
      if (groupOut.status === GROUP_RESULT.ERROR) {
        const err = groupOut.error || { kind: 'unknown', detail: '未知错误' };
        const streak = run.recordError({ detail: err.detail, kind: err.kind });
        if (err.kind === 'session') {
          const message = '登录态已失效，自动采集已停线：' + String(err.detail || '');
          await stopCollectionOffline(id, message);
          notifier.notify(id);
          await log(id, 'error', 'collection_session_invalid', message);
          return { action: 'stopped', stop: true, message, waitMs: 0 };
        }
        if (run.errorsExhausted()) {
          if (collectionEntry(id) !== entry || run.status !== COLLECTION_STATUS.RUNNING) {
            return { action: 'stale', stop: true, waitMs: 0 };
          }
          const message = '连续 ' + streak + ' 次请求失败（最近：' + String(err.detail || '') + '），已暂停自动采集：'
            + '请检查网络或账号状态后再点「继续」';
          run.pause(message);
          jobsRuntime.clear(entry);
          if (!entry.released) {
            jobsRuntime.release({ taskId: entry.taskId, record: entry.record }, {
              accountId: id, status: 'failed', error: message,
            });
            entry.released = true;
          }
          await jobsRuntime.pause(JOB_KINDS.collection.kind, id, {
            reason: JOB_PAUSE_REASON.RATE_LIMIT, message, cursor: jobsRuntime.cursor(JOB_KINDS.collection.kind, id),
          });
          await log(id, 'warn', 'collection_pause_errors', message, { streak, kind: err.kind });
          emit('collection', { accountId: id, view: svc_collectionView(id) });
          return { action: 'paused', stop: true, message, waitMs: 0 };
        }
        const wait = run.nextWaitMs();
        await settleTail(wait);
        await log(id, 'warn', 'collection_error',
          '采集请求失败（第 ' + streak + ' 次连续失败，' + err.kind + '）：' + String(err.detail || '')
          + '；' + Math.round(wait / 1000) + ' 秒后重试', { streak, kind: err.kind, waitMs: wait });
        emit('collection', { accountId: id, view: svc_collectionView(id) });
        return { action: 'error', stop: false, waitMs: wait, kind: err.kind };
      }

      // ---- 4) 成功：入库 + 计数 ----
      const writeOut = groupOut.items.length
        ? await catalog.addLocalMany(id, groupOut.items, { addedFrom: 'auto:collection' })
        : { added: [], exists: [], zeroSales: [], invalid: [] };
      const counts = mergeGroupCounts(groupOut, writeOut);
      const zeroData = groupOut.status === GROUP_RESULT.ZERO_DATA;
      run.recordGroup({
        keyword: target.keyword, groupKey: target.group.key,
        fetched: counts.fetched, accepted: counts.accepted,
        duplicate: counts.duplicate, repeated: counts.repeated,
        belowMin: counts.belowMin, invalid: counts.invalid,
        zeroData, failed: false,
        note: describeGroup({
          status: groupOut.status, keyword: target.keyword, groupLabel: target.group.label, counts,
        }),
      });
      if (counts.accepted > 0) run.clearErrors();
      entry.passAccepted += counts.accepted;
      if (counts.fetched || counts.accepted) {
        await collectionStore.bumpStats(id, counts);
      }

      const level = counts.accepted > 0 ? 'info' : 'info';
      await log(id, level, counts.accepted ? 'collection_batch' : 'collection_group_done',
        describeGroup({ status: groupOut.status, keyword: target.keyword, groupLabel: target.group.label, counts }),
        {
          keyword: target.keyword, group: target.group.key, fetched: counts.fetched,
          accepted: counts.accepted, duplicate: counts.duplicate + counts.repeated,
          belowMin: counts.belowMin, invalid: counts.invalid, rounds: groupOut.pages,
        });

      // ---- 5) 决定下一步 ----
      let wait;
      let action = 'collected';
      if (run.zeroExhausted()) {
        const before = run.keyword;
        const moved = run.advanceKeyword();
        entry.seen.clear();
        entry.seenKeyword = run.keyword;
        wait = moved.wrapped ? fullRoundRetryMs({ emptyFullRounds: run.recordFullRound({ accepted: entry.passAccepted }) }) : collectionRhythm.keywordSwitchMs;
        if (moved.wrapped) entry.passAccepted = 0;
        action = 'switch_keyword_zero';
        await log(id, 'warn', 'collection_zero_data',
          '关键词「' + before + '」连续 ' + ZERO_DATA_MULTIPLIERS.length
          + ' 档退避仍无数据（平台可能在做频控），已换词继续；建议稍后检查该账号登录态',
          { keyword: before });
      } else if (run.emptyExhausted()) {
        const before = run.keyword;
        run.nextGroup();
        const moved = run.advanceKeyword();
        entry.seen.clear();
        entry.seenKeyword = run.keyword;
        wait = moved.wrapped ? fullRoundRetryMs({ emptyFullRounds: run.recordFullRound({ accepted: entry.passAccepted }) }) : EMPTY_BACKOFF_MS;
        if (moved.wrapped) entry.passAccepted = 0;
        action = 'switch_keyword_empty';
        await log(id, 'info', 'collection_empty_rounds',
          '关键词「' + before + '」连续 ' + collectionMaxEmptyRounds + ' 轮没有新品，'
          + Math.round(wait / 1000) + ' 秒后换到下一个词（新上架的商品下一轮会被捞到）',
          { keyword: before, waitMs: wait });
      } else {
        run.nextGroup();
        wait = run.nextWaitMs();
      }

      await settleTail(wait);
      emit('collection', { accountId: id, view: svc_collectionView(id) });
      return { action, stop: false, waitMs: wait, ...counts, status: groupOut.status };
    } catch (e) {
      const message = '采集执行出错，已停止：' + String(e?.message || e);
      if (collectionEntry(id) !== entry || entry.run.status !== COLLECTION_STATUS.RUNNING) {
        return { action: 'stale', stop: true, waitMs: 0, message };
      }
      entry.run.stop(COLLECTION_STOP.ERROR, message);
      jobsRuntime.clear(entry);
      if (!entry.released) {
        jobsRuntime.release({ taskId: entry.taskId, record: entry.record }, { accountId: id, status: 'failed', error: message });
        entry.released = true;
      }
      await jobs.stop(JOB_KINDS.collection.kind, id, { message });
      await log(id, 'error', 'collection_error_fatal', message);
      emit('collection', { accountId: id, view: svc_collectionView(id) });
      return { action: 'stopped', stop: true, waitMs: 0, message };
    } finally {
      releaseInFinally({ entry, current: collectionEntry(id), jobsRuntime });
      entry.busy = false;
    }
  }

  return {
    collectionMeta: svc_collectionMeta,
    collectionView: svc_collectionView,
    listKeywords: svc_listKeywords,
    addKeywords: svc_addKeywords,
    removeKeyword: svc_removeKeyword,
    startCollection: svc_startCollection,
    pauseCollection: svc_pauseCollection,
    resumeCollection: svc_resumeCollection,
    stopCollection: svc_stopCollection,
    collectionTick: svc_collectionTick,
  };
}
