// AI 自动回复编排服务：配置落盘 / 启停 / 候选确认与忽略 / 模型目录读取。
// 依赖 Host 内置 Agent（context.agent，MiniMax Code 当前订阅模型），不 import 其他服务。
import { ok, fail, isOk, AppError } from '../result.mjs';
import { AIReplyEngine } from '../ai-reply.mjs';
import { buildMentionedReply } from '../reply.mjs';
import { SYSTEM_ACCOUNT_ID } from '../privacy.mjs';

export function createAiService(deps) {
  const {
    agent = null, logger = null, emit = () => {}, now = () => Date.now(),
    getState, persist, log, requireAccount, cookiesFor, clientFactory,
    ensureLiveId, commentSenderFor, liveSessions, danmakuPollers,
  } = deps;

  function resolveLiveId(accountId) {
    const id = String(accountId || '');
    const live = liveSessions?.get(id);
    if (live && live.id) return String(live.id);
    const poller = danmakuPollers?.get(id);
    if (poller && poller.running !== false && poller.liveId) return String(poller.liveId);
    return '';
  }

  function resolveSender(bind) {
    const accountId = bind && bind.accountId ? String(bind.accountId) : '';
    const expectedLiveId = bind && bind.liveId ? String(bind.liveId).trim() : '';
    if (!accountId || !expectedLiveId) return null;
    const currentLiveId = resolveLiveId(accountId);
    if (!currentLiveId || currentLiveId !== expectedLiveId) return null;
    const sender = commentSenderFor(accountId);
    return async (candidate, { signal } = {}) => {
      const candLiveId = String(candidate?.liveId || candidate?.bind?.liveId || expectedLiveId).trim();
      const latestLiveId = resolveLiveId(accountId);
      if (!candLiveId || !latestLiveId || latestLiveId !== candLiveId) {
        return fail(new AppError('AI_LIVE_MISMATCH', '直播场次已切换或已结束，该旧场次候选已过期，未发送'));
      }
      const text = candidate && candidate.nick
        ? buildMentionedReply(candidate.nick, candidate.reply)
        : String(candidate?.reply || candidate || '');
      const out = await sender.send({ liveId: candLiveId, content: text, abortSignal: signal });
      if (out && out.state === 'sent') return ok(out);
      if (out && out.state === 'needs_confirm') {
        return fail(new AppError('SEND_UNCONFIRMED', out.message || '发送结果未确认，请到直播间核查'));
      }
      if (out && out.state === 'aborted') {
        return fail(Object.assign(new Error(out.message || '评论发送已中止'), { name: 'AbortError', code: 'ABORTED' }));
      }
      return fail(new AppError((out && out.code) || 'SEND_FAILED', (out && out.message) || '发送失败'));
    };
  }

  const engine = new AIReplyEngine({ agent, logger, emit, resolveSender, resolveLiveId, now });

  async function persistAi() {
    const snap = engine.snapshot();
    const st = getState();
    st.aiConfig = {
      autoSend: snap.autoSend,
      model: snap.model,
      prompt: snap.prompt,
      triggerKeywords: snap.triggerKeywords,
      excludeKeywords: snap.excludeKeywords,
      perMinute: snap.perMinute,
      maxConcurrent: snap.maxConcurrent,
    };
    await persist();
    emit('ai-config', { config: snap });
  }

  function aiSnapshot() {
    return engine.snapshot();
  }

  async function aiSetConfig(patch) {
    const safe = { ...(patch && typeof patch === 'object' ? patch : {}) };
    delete safe.enabled;
    try { engine.setConfig(safe); }
    catch (e) { return fail(e instanceof AppError ? e : new AppError('BAD_AI_CONFIG', e?.message || 'AI 配置无效')); }
    await persistAi();
    return ok(engine.snapshot());
  }

  async function aiStart({ accountId } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const cookies = await cookiesFor(id);
    if (!cookies) return fail(new AppError('NO_COOKIES', '该账号本机没有登录态，请先扫码授权'));
    let liveId = resolveLiveId(id);
    if (!liveId) {
      const client = clientFactory({ accountId: id, cookies, signal: undefined });
      const live = await ensureLiveId(id, client);
      liveId = live && live.id ? String(live.id) : '';
    }
    if (!liveId) {
      return fail(new AppError('NO_LIVE_STREAM', '没有读到当前直播间，请先开播并点「探测直播间」或开启弹幕监听'));
    }
    const prevBind = engine.bind ? { ...engine.bind } : null;
    try { engine.start({ accountId: id, liveId }); }
    catch (e) { return fail(e instanceof AppError ? e : new AppError('AI_RUNNING', e?.message || 'AI 回复正在运行，请先停止')); }
    if (prevBind && prevBind.accountId && prevBind.accountId !== id) engine.discardPending('account-switched');
    else if (prevBind && prevBind.liveId && prevBind.liveId !== liveId) engine.discardPending('live-switched');
    await persistAi();
    await log(id, 'info', 'ai_start', 'AI 自动回复已启动');
    return ok(engine.snapshot());
  }

  async function aiStop({ reason = '用户停止' } = {}) {
    const id = engine.bind?.accountId || SYSTEM_ACCOUNT_ID;
    engine.stop();
    await persistAi();
    await log(id, 'info', 'ai_stop', 'AI 自动回复已停止：' + String(reason));
    return ok(engine.snapshot());
  }

  async function aiConfirm(id) {
    const r = await engine.confirm(String(id || ''));
    if (isOk(r)) {
      await log(r.value?.bind?.accountId || SYSTEM_ACCOUNT_ID, 'info', 'ai_confirm', '已确认发送 AI 候选回复');
      return ok(r.value);
    }
    return fail(r.error instanceof AppError ? r.error : new AppError(r.error?.code || 'AI_CONFIRM_FAILED', r.error?.message || '发送失败'));
  }

  async function aiReject(id) {
    engine.reject(String(id || ''));
    return ok(true);
  }

  async function aiModels() {
    if (!agent || typeof agent.models !== 'function') {
      return fail(new AppError('AGENT_UNAVAILABLE', '当前 Host 未提供模型目录'));
    }
    try { return ok(await agent.models()); }
    catch (e) { return fail(new AppError('AGENT_MODELS_FAILED', e?.message || '读取模型目录失败')); }
  }

  return {
    service: { aiSnapshot, aiSetConfig, aiStart, aiStop, aiConfirm, aiReject, aiModels },
    engine,
    // 弹幕回调是 fire-and-forget（调用方不等也不 catch）：必须自己收口异常，
    // 否则未处理拒绝会按 Node 默认行为终止进程。收口只留痕、不重试，避免重复回复。
    onComment: (accountId, comment, liveId = '') => {
      const id = String(accountId || '');
      const srcLiveId = String(liveId || resolveLiveId(id) || '').trim();
      void Promise.resolve(engine.onComment(comment, { accountId: id, ...(srcLiveId ? { liveId: srcLiveId } : {}) }))
        .catch((e) => { engine.reportInternalError(e); });
    },
    applyPersisted: (saved) => engine.applyPersisted(saved),
    stopForAccount: (accountId, reason = '账号停线') => {
      if (engine.bind && engine.bind.accountId === String(accountId || '')) {
        engine.stop();
        engine.discardPending(reason);
      }
    },
    dispose: () => { engine.stop(); },
  };
}
