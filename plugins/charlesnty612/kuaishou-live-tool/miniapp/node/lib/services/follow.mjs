// 跟播服务：从 domain.mjs 纯搬迁，无行为变更。
// 关键词回复库 / 场控文案 / 手动回复 / 定时场控；共享助手以 deps 注入，
// 只依赖 ports / store / jobs-runtime / 纯工具，不 import 其它服务。
import { ok, fail, AppError, isOk } from '../result.mjs';
import {
  resolveMentionUser, buildMentionedReply, classifyManualReplyFailure,
} from '../reply.mjs';
import { createFieldController, normalizeFieldIntervalMs } from '../field-control.mjs';
import { JOB_STATUS, JOB_PAUSE_REASON, JOB_KINDS, createJob, canStopWithoutEntry } from '../jobs.mjs';
import { maskLiveStreamId } from '../cart.mjs';
import { buildFieldControlView, enabledFieldMsgCount } from '../shared/field-control-view.mjs';

export function createFollowService(deps) {
  const {
    requireAccount, cookiesFor, log, emit, clientFactory, now,
    jobView, jobs, jobsRuntime, replyStore, fieldControls, followSleep,
    selfProfile, followClient, commentSenderFor, ensureLiveId, followSchedule,
    danmakuEntry,
  } = deps;

  // ---------- F6：关键词回复库（落盘、去重、重启保留） ----------

  function svc_listKeywordReplies({ accountId } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    return ok(replyStore.listKeywordReplies(id));
  }

  async function svc_addKeywordReply({ accountId, keyword = '', replyContent = '' } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const out = await replyStore.addKeywordReply(id, keyword, replyContent);
    if (out.reason === 'empty') return fail(new AppError('BAD_REQUEST', '关键词和回复内容都不能为空'));
    await log(id, out.exists ? 'info' : 'info', 'reply_kw_add',
      out.exists ? '关键词「' + String(keyword) + '」已存在，未重复入库'
        : '关键词回复已新增：' + String(keyword));
    emit('reply', { accountId: id, kind: 'keywords' });
    return ok({ ...out, keywords: replyStore.listKeywordReplies(id) });
  }

  async function svc_importKeywordReplies({ accountId, text = '' } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const { parseReplyImportLines } = await import('../reply.mjs');
    const parsed = parseReplyImportLines(text);
    if (!parsed.pairs.length) {
      return fail(new AppError('BAD_REQUEST',
        '没有可导入的行（格式：关键词<Tab>回复；每行一条）' + (parsed.badLines.length ? '，格式错误 ' + parsed.badLines.length + ' 行' : '')));
    }
    const out = await replyStore.importKeywordReplies(id, parsed.pairs);
    // P1-32：store 收到的是已去重 pairs，它自己的 dups 恒为 0；输入内的重复在 parsed.dups 里。
    const dups = (parsed.dups || 0) + (out.dups || 0);
    await log(id, 'info', 'reply_kw_import',
      '批量导入关键词：新增 ' + out.added + '，库内重复 ' + out.exists + '，输入内重复 ' + dups
      + (parsed.badLines.length ? '，格式错误 ' + parsed.badLines.length + ' 行' : ''));
    emit('reply', { accountId: id, kind: 'keywords' });
    return ok({ ...out, dups, badLines: parsed.badLines, keywords: replyStore.listKeywordReplies(id) });
  }

  async function svc_updateKeywordReply({ accountId, id: kwId = '', keyword, replyContent, enabled } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const patch = {};
    if (keyword !== undefined) patch.keyword = keyword;
    if (replyContent !== undefined) patch.replyContent = replyContent;
    if (enabled !== undefined) patch.enabled = enabled;
    const out = await replyStore.updateKeywordReply(id, kwId, patch);
    if (!out.ok) {
      if (out.reason === 'not_found') return fail(new AppError('KEYWORD_NOT_FOUND', '关键词规则不存在（可能已被删除）'));
      if (out.reason === 'empty') return fail(new AppError('BAD_REQUEST', '关键词和回复内容都不能为空'));
      return fail(new AppError('KEYWORD_EXISTS', '关键词「' + String(patch.keyword ?? '') + '」已存在，不能重复'));
    }
    emit('reply', { accountId: id, kind: 'keywords' });
    return ok({ keywords: replyStore.listKeywordReplies(id) });
  }

  async function svc_deleteKeywordReply({ accountId, id: kwId = '' } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const removed = await replyStore.deleteKeywordReply(id, kwId);
    if (!removed) return fail(new AppError('KEYWORD_NOT_FOUND', '关键词规则不存在（可能已被删除）'));
    emit('reply', { accountId: id, kind: 'keywords' });
    return ok({ keywords: replyStore.listKeywordReplies(id) });
  }

  async function svc_toggleKeywordReply({ accountId, id: kwId = '', enabled = true } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const toggled = await replyStore.toggleKeywordReply(id, kwId, enabled);
    if (!toggled) return fail(new AppError('KEYWORD_NOT_FOUND', '关键词规则不存在（可能已被删除）'));
    emit('reply', { accountId: id, kind: 'keywords' });
    return ok({ keywords: replyStore.listKeywordReplies(id) });
  }

  // ---------- F4 文案：定时场控的文案表（落盘、按位置 diff） ----------

  function svc_listFieldMsgs({ accountId } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    return ok(replyStore.listFieldMsgs(id));
  }

  async function svc_saveFieldMsgs({ accountId, text = '' } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const msgs = await replyStore.saveFieldMsgs(id, text);
    await log(id, 'info', 'field_msgs_save', '场控文案已保存：' + msgs.filter((m) => Number(m.enabled) === 1).length + ' 条');
    emit('reply', { accountId: id, kind: 'fieldMsgs' });
    return ok({ fieldMsgs: msgs });
  }

  // ---------- F3：手动 @ 回复 ----------

  async function svc_sendManualReply({ accountId, commentId = '', content = '' } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const cid = String(commentId || '').trim();
    const body = String(content || '').trim();
    if (!cid) return fail(new AppError('BAD_REQUEST', '请先在弹幕列表选中一条弹幕'));
    if (!body) return fail(new AppError('BAD_REQUEST', '回复内容不能为空'));
    const entry = danmakuEntry(id);
    const selected = entry && entry.lastComments
      ? entry.lastComments.find((c) => String(c && c.commentId) === cid) : null;
    if (!selected) {
      return fail(new AppError('DANMAKU_NOT_FOUND', '这条弹幕已不在最近列表中，请重新选中后再回复'));
    }
    const cookies = await cookiesFor(id);
    if (!cookies) return fail(new AppError('NO_COOKIES', '该账号本机没有登录态，请先扫码授权'));
    const client = await followClient(id);
    if (!client) return fail(new AppError('NO_COOKIES', '该账号本机没有登录态，请先扫码授权'));
    const live = await ensureLiveId(id, client);
    if (!live.id) return fail(new AppError('NO_LIVE_STREAM', live.reason || '没有读到当前直播间，无法回复'));
    const user = resolveMentionUser(selected);
    const sentContent = buildMentionedReply(user, body);
    const sender = commentSenderFor(id);
    const out = await sender.send({ liveId: live.id, content: sentContent });
    const classified = classifyManualReplyFailure(out.message || '');
    await log(id, out.state === 'sent' ? 'info' : 'warn', 'manual_reply',
      '手动回复 ' + (out.state === 'sent' ? '成功' : out.state === 'needs_confirm' ? '结果未知待人工确认' : '失败')
      + '（commentId=' + cid + '，@' + user + '）：' + String(out.message || ''));
    return ok({ ...out, commentId: cid, mention: user, classified, content: sentContent });
  }

  // ---------- F4：定时场控（长驻任务，接公共层四态） ----------

  function svc_fieldControlView(accountId) {
    const id = String(accountId ?? '');
    return buildFieldControlView({
      id,
      entry: fieldControls.get(id),
      rec: jobs.view(JOB_KINDS.field_control.kind, id),
      enabledMsgCount: enabledFieldMsgCount(replyStore.listFieldMsgs(id)),
    });
  }

  async function svc_startFieldControl({ accountId, intervalMs = undefined } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    // 先校验再动任何状态：非法值不许悄悄夹到边界后照跑。
    const interval = normalizeFieldIntervalMs(intervalMs);
    if (!interval.ok) return fail(new AppError('BAD_REQUEST', interval.error, { field: 'intervalMs' }));
    const effectiveMs = interval.value;
    const existing = fieldControls.get(id);
    if (existing && existing.running) {
      return fail(new AppError('FIELD_CONTROL_RUNNING', '该账号的定时场控已在运行：先停止再重新开始'));
    }
    const msgs = replyStore.listFieldMsgs(id).filter((m) => Number(m.enabled) === 1 && String(m.content || '').trim());
    if (!msgs.length) {
      return fail(new AppError('NO_FIELD_MSGS', '没有启用场控文案，请先在「场控文案」里添加并保存至少一条'));
    }
    const cookies = await cookiesFor(id);
    if (!cookies) return fail(new AppError('NO_COOKIES', '该账号本机没有登录态，请先扫码授权'));
    const client = clientFactory({ accountId: id, cookies, signal: undefined });
    const live = await ensureLiveId(id, client);
    if (!live.id) return fail(new AppError('NO_LIVE_STREAM', live.reason || '没有读到当前直播间，请先开播并点「探测直播间」'));
    // 恢复优先用台账游标（暂停时记下的 idx/round），让「从上次位置继续」成立。
    const prior = jobs.view(JOB_KINDS.field_control.kind, id);
    const resumeCursor = prior && prior.status === JOB_STATUS.PAUSED ? prior.cursor : null;
    const claim = jobsRuntime.claim(id, '定时场控', 'f');
    if (claim.error) return fail(claim.error);
    let entry = null;
    try {
      const job = createJob({ kind: JOB_KINDS.field_control.kind, accountId: id, now: now });
      job.start();
      job.setCursor({
        idx: Number(resumeCursor && resumeCursor.idx) || 0,
        round: Number(resumeCursor && resumeCursor.round) || 0,
        sent: Number(resumeCursor && resumeCursor.sent) || 0,
        failed: Number(resumeCursor && resumeCursor.failed) || 0,
        lastState: '', liveStreamId: live.id, msgs: msgs.map((m) => m.content), intervalMs: effectiveMs,
      });
      const sender = commentSenderFor(id);
      const ctrl = createFieldController({
        liveId: live.id, accountId: id, job,
        getMsgs: () => replyStore.listFieldMsgs(id),
        send: async (p) => sender.send({ liveId: p.liveId, content: p.content }),
        onWarn: (m) => { void log(id, 'warn', 'field_warn', String(m)); },
        onLog: (m) => { void log(id, 'info', 'field_log', String(m)); },
        onSent: (e) => { emit('fieldControl', { accountId: id, kind: 'sent', ...e, view: svc_fieldControlView(id) }); },
        now: now, sleep: followSleep || undefined, intervalMs: effectiveMs,
      });
      // 把台账恢复的 cursor 灌回 controller，同时保留本次显式生效的 intervalMs。
      if (resumeCursor) ctrl.restoreCursor({ ...resumeCursor, intervalMs: effectiveMs });
      entry = {
        job, ctrl, client, taskId: claim.taskId, record: claim.record, released: false,
        running: true, timer: null, hasTimer: false, intervalMs: effectiveMs,
      };
      await jobs.upsert({
        kind: JOB_KINDS.field_control.kind, accountId: id, status: JOB_STATUS.RUNNING,
        windowBound: true, cursor: job.cursor,
      });
      // P1-30：台账落定后才写 Map；只删自己刚写的那条，不误伤恢复路径里的旧 entry。
      fieldControls.set(id, entry);
      const svc_loop = async () => {
        if (!entry.running || fieldControls.get(id) !== entry) return;
        await ctrl.tick();
        if (!entry.running || fieldControls.get(id) !== entry) return;
        try { await jobsRuntime.syncCursor(JOB_KINDS.field_control.kind, id, ctrl.cursor); } catch {}
        emit('fieldControl', { accountId: id, view: svc_fieldControlView(id) });
        if (entry.running && fieldControls.get(id) === entry) followSchedule(entry, svc_loop, entry.intervalMs);
      };
      followSchedule(entry, svc_loop, 0);
      await log(id, 'info', 'field_control_start', '定时场控已启动（直播间 ' + maskLiveStreamId(live.id)
        + '，' + msgs.length + ' 条文案，间隔 ' + Math.round(effectiveMs / 1000) + ' 秒）',
        { intervalMs: effectiveMs });
      emit('fieldControl', { accountId: id, view: svc_fieldControlView(id) });
      return ok(svc_fieldControlView(id));
    } catch (e) {
      if (entry && fieldControls.get(id) === entry) fieldControls.delete(id);
      jobsRuntime.release(claim, { accountId: id, status: 'failed', error: String(e?.message || e) });
      return fail(new AppError('FIELD_CONTROL_ERROR', '启动定时场控失败：' + String(e?.message || e)));
    }
  }

  async function svc_pauseFieldControl({ accountId, reason = '用户暂停', reasonCode = JOB_PAUSE_REASON.USER } = {}) {
    const id = String(accountId ?? '');
    const entry = fieldControls.get(id);
    if (!entry) {
      const view = jobView(JOB_KINDS.field_control.kind, id);
      if (view && view.status === JOB_STATUS.PAUSED) return ok(view);
      return fail(new AppError('FIELD_CONTROL_NOT_RUNNING', '当前没有在跑的定时场控'));
    }
    entry.running = false;
    jobsRuntime.clear(entry);
    entry.job.pause({ reason: reasonCode, message: String(reason) });
    if (!entry.released) {
      jobsRuntime.release({ taskId: entry.taskId, record: entry.record }, { status: 'done', error: '已暂停' });
      entry.released = true;
    }
    await jobsRuntime.pause(JOB_KINDS.field_control.kind, id, {
      reason: reasonCode, message: String(reason), cursor: entry.ctrl.cursor,
    });
    await log(id, 'info', 'field_control_pause', '定时场控已暂停：' + String(reason), { reason: reasonCode });
    emit('fieldControl', { accountId: id, view: svc_fieldControlView(id) });
    return ok(svc_fieldControlView(id));
  }

  async function svc_resumeFieldControl({ accountId } = {}) {
    const id = String(accountId ?? '');
    const view = jobView(JOB_KINDS.field_control.kind, id);
    if (!view || view.status !== JOB_STATUS.PAUSED) {
      return fail(new AppError('FIELD_CONTROL_NOT_PAUSED', '当前没有暂停中的定时场控，不能继续'));
    }
    const entry = fieldControls.get(id);
    // P1-29：间隔是用户配置，必须跟着暂停记录一起恢复，不能回落到默认 15 秒。
    const intervalMs = Number((entry && entry.intervalMs) || (view.cursor && view.cursor.intervalMs)) || undefined;
    // P1-30：旧 entry 留在 Map 里；只有新启动成功后才会被 set 覆盖，失败仍是暂停态。
    if (entry) { entry.running = false; jobsRuntime.clear(entry); }
    return svc_startFieldControl({ accountId: id, intervalMs });
  }

  async function svc_stopFieldControl({ accountId, reason = '用户停止' } = {}) {
    const id = String(accountId ?? '');
    const entry = fieldControls.get(id);
    const view = entry ? null : jobView(JOB_KINDS.field_control.kind, id);
    // P2-8 统一终态守卫：重启后内存无 entry，台账非 STOPPED（含 PAUSED）也要能收口成终态。
    if (!entry && !canStopWithoutEntry(view)) return fail(new AppError('FIELD_CONTROL_NOT_RUNNING', '当前没有在跑的定时场控'));
    if (entry) {
      entry.running = false;
      jobsRuntime.clear(entry);
      entry.job.stop({ message: String(reason) });
      if (!entry.released) {
        jobsRuntime.release({ taskId: entry.taskId, record: entry.record }, { status: 'done', error: String(reason) });
        entry.released = true;
      }
    }
    await jobs.stop(JOB_KINDS.field_control.kind, id, { message: String(reason), cursor: entry ? entry.ctrl.cursor : view.cursor });
    if (entry) fieldControls.delete(id);
    await log(id, 'info', 'field_control_stop', '定时场控已停止：' + String(reason));
    emit('fieldControl', { accountId: id, view: svc_fieldControlView(id) });
    return ok(svc_fieldControlView(id));
  }

  async function svc_fieldControlTick({ accountId } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const entry = fieldControls.get(id);
    if (!entry) return fail(new AppError('FIELD_CONTROL_NOT_RUNNING', '当前没有在跑的定时场控'));
    const out = await entry.ctrl.tick();
    try { await jobsRuntime.syncCursor(JOB_KINDS.field_control.kind, id, entry.ctrl.cursor); } catch {}
    emit('fieldControl', { accountId: id, view: svc_fieldControlView(id) });
    return ok({ ...out, view: svc_fieldControlView(id) });
  }

  return {
    listKeywordReplies: svc_listKeywordReplies,
    addKeywordReply: svc_addKeywordReply,
    importKeywordReplies: svc_importKeywordReplies,
    updateKeywordReply: svc_updateKeywordReply,
    deleteKeywordReply: svc_deleteKeywordReply,
    toggleKeywordReply: svc_toggleKeywordReply,
    listFieldMsgs: svc_listFieldMsgs,
    saveFieldMsgs: svc_saveFieldMsgs,
    sendManualReply: svc_sendManualReply,
    fieldControlView: svc_fieldControlView,
    startFieldControl: svc_startFieldControl,
    pauseFieldControl: svc_pauseFieldControl,
    resumeFieldControl: svc_resumeFieldControl,
    stopFieldControl: svc_stopFieldControl,
    fieldControlTick: svc_fieldControlTick,
  };
}
