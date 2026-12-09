// AI 自动回复引擎：弹幕 → 策略判定 → Host 内置 Agent 生成 → 受控发送 的真实闭环。
// 生成一律走 Host 内置 Agent（context.agent，MiniMax Code 当前订阅模型），无需外部 API Key。
// 可自定义的只有：模型选择（来自 agent.models() 的真实目录）、提示词、触发/排除关键词、限频。
import { ok, fail, isOk, AppError } from './result.mjs';

// AI 生成总预算：Host 不响应 signal 时必须自己兜底，否则 inflight 永久占用，
// maxConcurrent=1 下后续弹幕全部被跳过（表现是「AI 突然不再回复」）。
export const AI_GENERATE_BUDGET_MS = 15000;
export const DEDUPE_DEFAULT_MAX = 800;
export const DEDUPE_DEFAULT_TTL_MS = 10 * 60 * 1000;
// 待确认候选队列硬上限：满队列时拒绝新候选（不丢已有候选、不静默），
// 并通过事件 + 统计 + 快照让界面可见；绝不因为满了就悄悄把候选抹掉。
export const PENDING_MAX = 20;
// 同一 Agent 会话最多复用这么多回合：会话上下文随回合累积，超出后主动弃用 sessionId，
// 让下一条弹幕开新会话，既控住 token 增长又保持「单会话单并发」。
export const AI_SESSION_MAX_TURNS = 20;

export const DEFAULT_PROMPT =
  '你是一名快手直播间主播助理。根据观众评论生成一条简短、自然、口语化的中文回复，' +
  '不超过 35 字，不要包含链接、不要承诺优惠、不要透露任何账号或隐私信息。只输出回复文本本身。';

const readCommentText = (c) => String(c?.commentContent ?? c?.content ?? '').trim();
const readCommentNick = (c) => {
  if (!c || typeof c !== 'object') return '';
  for (const k of ['fromUserName', 'nick_name', 'nickName']) {
    const v = c[k];
    if (v === undefined || v === null) continue;
    const s = String(v).trim();
    if (s) return s;
  }
  return '';
};
const readCommentId = (c) => {
  if (!c || typeof c !== 'object') return '';
  for (const k of ['commentId', 'comment_id', 'msg_id', 'msgId', 'id']) {
    const v = c[k];
    if (v === undefined || v === null) continue;
    const s = String(v).trim();
    if (s) return s;
  }
  return '';
};

export const isSendUnconfirmed = (err) => Boolean(err && typeof err === 'object' && err.code === 'SEND_UNCONFIRMED');

export function buildPrompt(userPrompt, comment, extra) {
  const base = userPrompt && userPrompt.trim() ? userPrompt.trim() : DEFAULT_PROMPT;
  const parts = [base, '', `观众评论：${comment}`];
  // 只带昵称：多轮上下文由复用的 Agent 会话承载，这里不再重复拼接历史（避免无界增长）。
  const nick = typeof extra?.nickName === 'string' ? extra.nickName.trim() : '';
  if (nick) parts.push(`观众昵称：${nick}`);
  // 固定追加（自定义提示词同样生效）：Node 侧不传 onEvent，工具审批会被宿主直接拒绝，
  // 与其让模型试探工具再拿失败回合，不如在提示词里直接禁掉。
  parts.push('', '不要调用任何工具、不要读写文件或执行命令。', '只输出这一条回复文本。');
  return parts.join('\n');
}

// 模型选择项校验：Host 契约要求对象 { providerId, modelId, variant?, thinking? }。
// 字符串或形状不符一律拒绝——绝不把无效值透传给 agent.run（会被 Host 以 INVALID_ARGUMENTS 拒绝）。
export function normalizeModelSelection(raw) {
  if (raw === undefined || raw === null || raw === '') return { ok: true, value: null };
  if (typeof raw === 'string') return { ok: false, error: '模型必须从「读取可用模型」目录中选择，不接受字符串' };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: '模型选择项格式无效（应为对象）' };
  const providerId = typeof raw.providerId === 'string' ? raw.providerId.trim() : '';
  const modelId = typeof raw.modelId === 'string' ? raw.modelId.trim() : '';
  if (!providerId || !modelId) return { ok: false, error: '模型选择项缺少 providerId 或 modelId' };
  const sel = { providerId, modelId };
  if (typeof raw.variant === 'string') sel.variant = raw.variant;
  const effort = raw.thinking && typeof raw.thinking === 'object' ? raw.thinking.effort : undefined;
  if (typeof effort === 'string' && effort.trim()) sel.thinking = { effort: effort.trim() };
  return { ok: true, value: sel };
}

// 策略：关键词触发 / 排除词（全部为纯函数，可单测）。排除词优先于触发词。
export function shouldReply(config, comment) {
  const text = readCommentText(comment);
  if (!text) return { reply: false, reason: 'empty' };
  const exclude = config.excludeKeywords || [];
  if (exclude.some((k) => k && text.includes(k))) return { reply: false, reason: 'excluded' };
  const keywords = config.triggerKeywords || [];
  if (keywords.length && !keywords.some((k) => k && text.includes(k))) return { reply: false, reason: 'no-keyword-match' };
  return { reply: true, reason: 'matched' };
}

export function commentDedupeKey(comment) {
  const id = readCommentId(comment);
  if (id) return 'id:' + id;
  const who = readCommentNick(comment) || String(comment?.fromUserId ?? '').trim();
  return 'text:' + who + '|' + readCommentText(comment);
}

// 有界 LRU + TTL 去重：commentId 优先，没有 id 才退回「昵称+内容」。
export function makeDeduper({ max = DEDUPE_DEFAULT_MAX, ttlMs = DEDUPE_DEFAULT_TTL_MS, now = () => Date.now() } = {}) {
  const seen = new Map();
  const limit = Math.max(1, Math.trunc(max));
  const ttl = Math.max(1, Math.trunc(ttlMs));
  const prune = (t) => {
    for (const [k, at] of seen) if (t - at > ttl) seen.delete(k);
    while (seen.size > limit) {
      const first = seen.keys().next().value;
      if (first === undefined) break;
      seen.delete(first);
    }
  };
  return {
    keyOf: commentDedupeKey,
    accept(comment) {
      const key = commentDedupeKey(comment);
      const t = now();
      const at = seen.get(key);
      if (at !== undefined && t - at <= ttl) return false;
      seen.delete(key);
      seen.set(key, t);
      prune(t);
      return true;
    },
    isDuplicate(comment) { return !this.accept(comment); },
    get size() { return seen.size; },
  };
}

// 令牌桶限流（每分钟上限）
export function makeRateLimiter(perMinute = 6, now = () => Date.now()) {
  const cap = Math.min(30, Math.max(1, Math.floor(Number(perMinute) || 6)));
  let tokens = cap;
  let last = now();
  return {
    tryTake() {
      const t = now();
      tokens = Math.min(cap, tokens + ((t - last) / 60000) * cap);
      last = t;
      if (tokens < 1) return false;
      tokens -= 1;
      return true;
    },
    refund() { tokens = Math.min(cap, tokens + 1); },
  };
}

const isAbortLike = (e) => {
  if (!e) return false;
  if (e.name === 'AbortError') return true;
  const code = typeof e === 'object' && 'code' in e ? String(e.code) : '';
  return code === 'Abort' || code === 'ABORTED' || /cancel|abort|取消|中止/i.test(e.message || code);
};

const normalizeBind = (bind) => {
  if (!bind || !bind.accountId) return null;
  const out = { accountId: String(bind.accountId) };
  const lid = bind.liveId === undefined || bind.liveId === null ? '' : String(bind.liveId).trim();
  if (lid) out.liveId = lid;
  return out;
};

export class AIReplyEngine {
  constructor({ agent = null, logger = null, emit = () => {}, send = null, resolveSender = null, resolveLiveId = null, now = () => Date.now() } = {}) {
    this.agent = agent;
    this.logger = logger;
    this.emit = emit;
    this.send = send;
    this.resolveSender = resolveSender;
    this.resolveLiveId = resolveLiveId;
    this.now = now;
    // 本次运行绑定的账号：{ accountId, liveId? }。只允许处理同一账号的弹幕，避免串号。
    this.bind = null;
    this.config = {
      enabled: false, autoSend: false, model: null, prompt: '',
      triggerKeywords: [], excludeKeywords: [], perMinute: 6, maxConcurrent: 1,
    };
    this.sessionId = undefined;
    this.sessionTurns = 0;
    this.sessionLiveId = '';
    this.deduper = makeDeduper({ now });
    this.limiter = makeRateLimiter(6, now);
    // 在途请求用 token 集合计：inflight 恒等于集合大小，stop() 不手动清零避免变负数。
    this.active = new Set();
    this.inflight = 0;
    this.stats = { generated: 0, sent: 0, failed: 0, skipped: 0, pendingConfirm: 0, pendingOverflow: 0 };
    this.pending = [];
    this.stopped = true;
    this.budgetMs = AI_GENERATE_BUDGET_MS;
    this.controller = null;
    this.generation = 0;
    this.lastError = null;
  }

  liveMismatch(origin) {
    const target = origin && origin.liveId ? String(origin.liveId).trim() : '';
    const accountId = origin && origin.accountId ? String(origin.accountId) : '';
    if (this.resolveLiveId) {
      if (!target) return 'missing';
      const current = accountId ? String(this.resolveLiveId(accountId) || '').trim() : '';
      if (!current) return 'ended';
      if (current !== target) return 'changed';
      return null;
    }
    const bound = this.bind && this.bind.liveId ? String(this.bind.liveId).trim() : '';
    if (target && bound && target !== bound) return 'changed';
    return null;
  }

  start(bind = null) {
    const nextBind = normalizeBind(bind);
    if (this.controller && !this.stopped) {
      const same = !nextBind || (this.bind && this.bind.accountId === nextBind.accountId);
      if (same) {
        if (nextBind?.liveId && this.bind?.liveId !== nextBind.liveId) {
          this.bind = nextBind;
          this.sessionId = undefined;
          this.sessionTurns = 0;
          this.sessionLiveId = '';
        }
        return this.config;
      }
      throw new AppError('AI_RUNNING', 'AI 回复正在运行且已绑定另一账号：请先停止再切换账号');
    }
    if (nextBind) this.bind = nextBind;
    this.controller?.abort();
    this.controller = new AbortController();
    this.generation += 1;
    this.stopped = false;
    this.config = { ...this.config, enabled: true };
    this.emit?.('ai', { phase: 'started', generation: this.generation, bind: this.bind });
    return this.config;
  }

  stop() {
    this.stopped = true;
    this.generation += 1;
    try { this.controller?.abort(); } catch {}
    this.controller = null;
    this.config = { ...this.config, enabled: false };
    // 会话按账号/场次隔离：停止即失效，下次必须新建会话，避免串上下文。
    this.sessionId = undefined;
    this.sessionTurns = 0;
    this.sessionLiveId = '';
    this.emit?.('ai', { phase: 'stopped', generation: this.generation, bind: this.bind });
    return { stopped: true };
  }

  senderFor(bind) {
    if (!bind) return this.send || null;
    if (!this.resolveSender) return this.send || null;
    return this.resolveSender(bind) || null;
  }

  isBoundTo(bind) {
    if (!this.bind) return true;
    if (!bind || !bind.accountId) return false;
    return String(this.bind.accountId) === String(bind.accountId);
  }

  // 从持久化状态回灌：只恢复配置，绝不自动开始对外业务。
  applyPersisted(saved) {
    if (!saved || typeof saved !== 'object') return this.config;
    const patch = {};
    if (typeof saved.prompt === 'string') patch.prompt = saved.prompt;
    if (Array.isArray(saved.triggerKeywords)) patch.triggerKeywords = saved.triggerKeywords.filter((k) => typeof k === 'string');
    if (Array.isArray(saved.excludeKeywords)) patch.excludeKeywords = saved.excludeKeywords.filter((k) => typeof k === 'string');
    if (typeof saved.autoSend === 'boolean') patch.autoSend = saved.autoSend;
    if (Number.isFinite(saved.perMinute) && saved.perMinute > 0) patch.perMinute = Math.min(30, Math.max(1, Math.floor(saved.perMinute)));
    // maxConcurrent 不再回灌：Agent 会话同一时间只允许一个回合，持久化里的旧值一律忽略。
    if ('model' in saved) {
      const checked = normalizeModelSelection(saved.model);
      if (checked.ok) patch.model = checked.value;
      else this.logger?.warn?.('ai_persisted_model_invalid', { error: checked.error });
    }
    this.config = { ...this.config, ...patch, enabled: false };
    if (patch.perMinute) this.limiter = makeRateLimiter(patch.perMinute, this.now);
    this.stopped = true;
    this.generation += 1;
    return this.config;
  }

  setConfig(patch = {}) {
    const next = { ...this.config };
    if (typeof patch.autoSend === 'boolean') next.autoSend = patch.autoSend;
    if (typeof patch.prompt === 'string') next.prompt = patch.prompt;
    if (Array.isArray(patch.triggerKeywords)) {
      next.triggerKeywords = patch.triggerKeywords.map((s) => String(s || '').trim()).filter(Boolean);
    }
    if (Array.isArray(patch.excludeKeywords)) {
      next.excludeKeywords = patch.excludeKeywords.map((s) => String(s || '').trim()).filter(Boolean);
    }
    if (patch.perMinute !== undefined) {
      const n = Number(patch.perMinute);
      if (!Number.isFinite(n) || n < 1 || n > 30) throw new AppError('BAD_AI_CONFIG', '每分钟上限需在 1–30 之间');
      next.perMinute = Math.floor(n);
    }
    if (patch.maxConcurrent !== undefined && Number(patch.maxConcurrent) !== 1) {
      // 复用同一 sessionId 时并发只会互相 BUSY 拒绝（未传 whenBusy），且首次并发会各建新会话导致上下文分裂，
      // 故固定单并发：传 1 视为幂等，其它值显式拒绝而不是静默改写。
      throw new AppError('BAD_AI_CONFIG', 'AI 回复固定单并发（Agent 会话同一时间只允许一个回合），不接受 maxConcurrent 配置');
    }
    if ('model' in patch) {
      const checked = normalizeModelSelection(patch.model);
      if (!checked.ok) throw new AppError('BAD_AI_MODEL', checked.error);
      next.model = checked.value;
    }
    this.config = next;
    if (patch.perMinute !== undefined) this.limiter = makeRateLimiter(next.perMinute, this.now);
    return this.config;
  }

  snapshot() {
    return {
      enabled: this.config.enabled,
      running: !this.stopped,
      bind: this.bind ? { ...this.bind } : null,
      autoSend: this.config.autoSend,
      model: this.config.model ? { ...this.config.model } : null,
      prompt: this.config.prompt,
      triggerKeywords: [...this.config.triggerKeywords],
      excludeKeywords: [...this.config.excludeKeywords],
      perMinute: this.config.perMinute,
      maxConcurrent: this.config.maxConcurrent,
      generation: this.generation,
      lastError: this.lastError ? { ...this.lastError } : null,
      stats: { ...this.stats },
      // 队列由 enqueuePending 保证 ≤PENDING_MAX，这里整份下发，
      // 界面不会因为「只取一端」而漏看候选。
      pending: this.pending.slice(),
      pendingCapacity: PENDING_MAX,
    };
  }

  async generate(comment, { signal, generation, origin } = {}) {
    const content = readCommentText(comment);
    const nickName = readCommentNick(comment);
    const prompt = buildPrompt(this.config.prompt, content, { nickName });
    if (!this.agent || typeof this.agent.run !== 'function') {
      return fail(new AppError('AGENT_UNAVAILABLE', '当前 Host 未提供 Agent 能力，无法生成回复'));
    }
    const input = { text: prompt };
    if (this.sessionId) input.sessionId = this.sessionId;
    if (this.config.model) input.model = { ...this.config.model };
    const budget = Number.isFinite(this.budgetMs) && this.budgetMs > 0 ? this.budgetMs : AI_GENERATE_BUDGET_MS;
    let timer = null;
    const local = new AbortController();
    const outer = signal ?? this.controller?.signal;
    const relay = () => { try { local.abort(); } catch {} };
    outer?.addEventListener?.('abort', relay, { once: true });
    if (outer?.aborted) relay();
    try {
      const guarded = Promise.resolve(this.agent.run(input, { signal: local.signal }))
        .then((v) => ({ value: v }), (e) => ({ error: e }));
      const result = await Promise.race([
        guarded,
        new Promise((resolve) => {
          timer = setTimeout(() => { try { local.abort(); } catch {} resolve({ __budgetExceeded: true }); }, budget);
        }),
      ]);
      if (result && result.__budgetExceeded) {
        return fail(new AppError('AI_TIMEOUT', `AI 生成超时（${Math.round(budget / 1000)} 秒未返回）：本条已放弃，不会自动重试`));
      }
      if (result && result.error) throw result.error;
      const r = result?.value || {};
      // 回合停在问卷上：契约要求先渲染问卷再 agent.answer 续跑，此时的 text 不是完整回复，
      // 绝不能当成功候选（自动发送会把它直接发进直播间）。
      if (r.pendingQuestion) {
        return fail(new AppError('AI_PENDING_QUESTION', 'AI 回合停在问卷上，未拿到完整回复：本条已放弃，不会发送'));
      }
      // status 是契约的一等公民（finished | error | aborted | steered），而 text「不保证存在」：
      // 失败回合仍可能带文本，只认 finished 才不会把半截内容发出去。
      const status = String(r.status || '');
      if (status !== 'finished') {
        if (status === 'aborted' && (this.stopped || outer?.aborted)) {
          return fail(Object.assign(new Error('AI 生成已中止'), { name: 'AbortError', code: 'ABORTED' }));
        }
        if (status === 'aborted') {
          return fail(new AppError('AI_TURN_ABORTED', 'AI 回合被宿主中止、未取得回复：若未手动停止，请到「插件详情 → 权限」确认 agent:run 开关仍开启'));
        }
        return fail(new AppError('AI_TURN_NOT_FINISHED', `AI 回合未成功（status=${status || '缺失'}）：本条已放弃，不会发送`));
      }
      const text = String(r.text || '').trim();
      if (!text) return fail(new AppError('AI_EMPTY', `AI 未返回可用文本（status=${r.status}）`));
      if (r.sessionId && (generation === undefined || generation === this.generation) && !this.liveMismatch(origin)) {
        this.sessionId = r.sessionId;
        this.sessionLiveId = origin?.liveId ? String(origin.liveId) : '';
      }
      // 会话回合计数：每成功一条就 +1；到达上限就弃用 sessionId，下一条开新会话，
      // 避免同一场直播里同一会话无界累积上下文/token。仍保持单会话单并发（并发由 maxConcurrent=1 守住）。
      if (this.sessionId) {
        this.sessionTurns += 1;
        if (this.sessionTurns >= AI_SESSION_MAX_TURNS) {
          this.sessionId = undefined;
          this.sessionTurns = 0;
          this.sessionLiveId = '';
        }
      }
      return ok(text);
    } catch (e) {
      const code = e && typeof e === 'object' && 'code' in e ? String(e.code) : 'AGENT_CALL_FAILED';
      // 权限类拒绝必须先于 abort 正则判定：这些 message 由宿主生成，
      // 一旦含「取消/中止」就会被误当成我方中止，记成「跳过」而看不出是权限问题。
      if (code === 'NOT_PERMITTED' || code === 'PERMISSION_DENIED') {
        return fail(new AppError(code, code === 'NOT_PERMITTED'
          ? '未声明 agent:run 权限：请在 miniapp.json 声明 permissions.agent=["run"] 并重新发布'
          : 'AI 回复权限已关闭：请到「插件详情 → 权限」重新开启 agent:run 后再试'));
      }
      if (isAbortLike(e)) return fail(Object.assign(new Error(e?.message || 'AI 生成已中止'), { name: 'AbortError', code: 'ABORTED' }));
      return fail(new AppError(code, `AI 调用失败[${code}]：${e?.message || String(e)}`));
    } finally {
      outer?.removeEventListener?.('abort', relay);
      if (timer) clearTimeout(timer);
    }
  }

  async deliver(candidate, origin = candidate.bind || null, generation) {
    const mismatch = this.liveMismatch(origin);
    if (mismatch) {
      this.stats.skipped += 1;
      this.emit?.('ai', { phase: 'discarded', reason: 'live-' + mismatch, candidate });
      return;
    }
    if (!this.config.autoSend) {
      // 关闭自动发送：候选只入待确认队列。满队列由 enqueuePending 统一拒绝并留痕，不静默丢。
      if (this.enqueuePending(candidate)) {
        this.stats.pendingConfirm += 1;
        this.emit?.('ai', { phase: 'pending-confirm', candidate });
      }
      return;
    }
    const sender = this.senderFor(origin);
    if (!sender) {
      this.stats.failed += 1;
      this.emit?.('ai', { phase: 'failed', error: '候选回复所属账号未就绪，未发送', candidate });
      return;
    }
    const sent = await sender(candidate, { signal: this.controller?.signal });
    if (isOk(sent)) {
      this.stats.sent += 1;
      this.emit?.('ai', { phase: 'sent', candidate });
      return;
    }
    if (isSendUnconfirmed(sent.error)) {
      // 发送结果未知：记一次失败（发送未确认），并把候选标成「待核查」留在队列里。
      // 即使此刻已停止/代际已变，也必须留痕——unconfirmed 候选永远不会被重发，
      // 留着只是供人工核查，不能因为停止就把它连同「可能已发出」的事实一起抹掉。
      this.stats.failed += 1;
      const item = { ...candidate, unconfirmed: true, message: sent.error.message };
      if (this.enqueuePending(item)) {
        this.stats.pendingConfirm += 1;
        this.emit?.('ai', { phase: 'unconfirmed', candidate: item });
      }
      return;
    }
    if (isAbortLike(sent.error)) {
      this.stats.skipped += 1;
      this.emit?.('ai', { phase: 'discarded', reason: 'aborted', candidate });
      return;
    }
    if (sent.error?.code === 'AI_LIVE_MISMATCH') {
      this.stats.skipped += 1;
      this.emit?.('ai', { phase: 'discarded', reason: 'live-changed', candidate });
      return;
    }
    this.stats.failed += 1;
    this.emit?.('ai', { phase: 'failed', error: sent.error?.message || '发送失败', candidate });
  }

  async onComment(comment, bind = null) {
    if (!this.config.enabled || this.stopped) return;
    const origin = normalizeBind(bind);
    if (!this.isBoundTo(origin)) {
      this.stats.skipped += 1;
      this.emit?.('ai', { phase: 'skipped', reason: 'not-bound-account', comment: { nick: readCommentNick(comment), content: readCommentText(comment) } });
      return;
    }
    const preMismatch = this.liveMismatch(origin);
    if (preMismatch) {
      this.stats.skipped += 1;
      this.emit?.('ai', { phase: 'skipped', reason: preMismatch === 'changed' ? 'live-changed' : 'no-session' });
      return;
    }
    if (this.resolveSender && origin && !this.resolveSender(origin)) {
      this.stats.skipped += 1;
      this.emit?.('ai', { phase: 'skipped', reason: 'no-session' });
      return;
    }
    const gate = shouldReply(this.config, comment);
    if (!gate.reply) { this.stats.skipped += 1; return; }
    if (this.inflight >= (this.config.maxConcurrent || 1)) {
      this.stats.skipped += 1;
      this.emit?.('ai', { phase: 'skipped', reason: 'concurrency' });
      return;
    }
    if (!this.limiter.tryTake()) {
      this.stats.skipped += 1;
      this.emit?.('ai', { phase: 'skipped', reason: 'rate-limited' });
      return;
    }
    if (this.deduper.isDuplicate(comment)) {
      this.stats.skipped += 1;
      this.emit?.('ai', { phase: 'skipped', reason: 'duplicate' });
      this.limiter.refund?.();
      return;
    }
    const token = Symbol('ai-inflight');
    this.active.add(token);
    this.inflight = this.active.size;
    const generation = this.generation;
    const nick = readCommentNick(comment) || '观众';
    const content = readCommentText(comment);
    try {
      if (origin?.liveId && this.sessionLiveId && origin.liveId !== this.sessionLiveId) {
        this.sessionId = undefined;
        this.sessionTurns = 0;
        this.sessionLiveId = '';
      }
      this.emit?.('ai', { phase: 'generating', comment: { nick, content } });
      const gen = await this.generate(comment, { generation, origin });
      if (this.stopped || generation !== this.generation) {
        this.stats.skipped += 1;
        this.emit?.('ai', { phase: 'discarded', reason: 'stopped', generation });
        return;
      }
      const postMismatch = this.liveMismatch(origin);
      if (postMismatch) {
        this.sessionId = undefined;
        this.sessionTurns = 0;
        this.sessionLiveId = '';
        this.stats.skipped += 1;
        this.emit?.('ai', { phase: 'discarded', reason: 'live-' + postMismatch, liveId: origin?.liveId || '' });
        return;
      }
      if (!isOk(gen)) {
        // 只有「我方主动中止」才记跳过；宿主侧中止（权限开关被关、回合被取消）必须记失败，
        // 否则界面只看得到「跳过 +1」，查不出是权限问题——abort 正则会误伤 message 里的「中止」字样。
        const genCode = String(gen.error?.code || '');
        if (genCode === 'ABORTED' || (genCode !== 'AI_TURN_ABORTED' && isAbortLike(gen.error))) {
          this.stats.skipped += 1;
          this.emit?.('ai', { phase: 'discarded', reason: 'aborted' });
          return;
        }
        this.stats.failed += 1;
        // 失败原因留痕到快照：权限被拒、超时、回合未完成这类「用户需要知道」的错误，
        // 不能只体现在统计数字里（否则界面上只看到「失败 +1」，不知道该去开权限）。
        this.lastError = {
          code: String(gen.error?.code || 'AI_FAILED'),
          message: gen.error?.message || 'AI 生成失败',
          at: this.now(),
        };
        this.emit?.('ai', { phase: 'failed', error: this.lastError.message, code: this.lastError.code });
        return;
      }
      this.stats.generated += 1;
      this.lastError = null;
      const candidate = {
        id: `${this.now()}-${this.stats.generated}`,
        commentId: readCommentId(comment),
        nick,
        comment: content,
        reply: gen.value,
        at: this.now(),
        liveId: origin?.liveId || '',
        bind: origin,
      };
      this.emit?.('ai', { phase: 'generated', candidate });
      await this.deliver(candidate, origin, generation);
    } finally {
      this.active.delete(token);
      this.inflight = this.active.size;
    }
  }

  async confirm(id) {
    const idx = this.pending.findIndex((p) => p.id === id);
    if (idx < 0) return fail(new AppError('AI_CANDIDATE_NOT_FOUND', '候选回复不存在或已处理'));
    if (this.stopped) return fail(new AppError('AI_STOPPED', 'AI 回复已停止，请先重新启用再发送'));
    // 结果未知的候选绝不重发：项目铁律是「未知只做只读回查、不重放」，重发会在直播间刷出两条。
    if (this.pending[idx].unconfirmed) {
      return fail(new AppError('AI_CANDIDATE_UNCONFIRMED', '该候选上次发送结果未知、可能已发出：按不重发纪律只能忽略，或人工到直播间核查'));
    }
    const mismatch = this.liveMismatch(this.pending[idx].bind || null);
    if (mismatch === 'changed' || mismatch === 'missing') {
      const [expired] = this.pending.splice(idx, 1);
      this.stats.skipped += 1;
      this.emit?.('ai', { phase: 'discarded', reason: 'live-' + mismatch, candidate: expired });
      return fail(new AppError('AI_LIVE_MISMATCH', '直播场次已切换，该旧场次候选已过期，未发送'));
    }
    if (mismatch === 'ended') {
      this.stats.failed += 1;
      return fail(new AppError('NO_LIVE_STREAM', '候选回复所属直播间已断开或未就绪，无法发送'));
    }
    const [item] = this.pending.splice(idx, 1);
    const sender = this.senderFor(item.bind || null);
    if (!sender) {
      // 账号/直播间没就绪：候选没发出去，必须回插队列，不能无声消失。
      this.stats.failed += 1;
      this.enqueuePending(item);
      return fail(new AppError('NO_LIVE_STREAM', '候选回复所属账号未就绪或直播间已断开，无法发送'));
    }
    const sent = await sender(item, { signal: this.controller?.signal });
    if (isOk(sent)) {
      this.stats.sent += 1;
      this.emit?.('ai', { phase: 'sent', candidate: item });
      return ok(item);
    }
    if (isSendUnconfirmed(sent.error)) {
      this.stats.failed += 1;
      const back = { ...item, unconfirmed: true, message: sent.error.message };
      this.enqueuePending(back);
      this.emit?.('ai', { phase: 'unconfirmed', candidate: back });
      return fail(sent.error);
    }
    if (sent.error?.code === 'AI_LIVE_MISMATCH') {
      this.stats.skipped += 1;
      this.emit?.('ai', { phase: 'discarded', reason: 'live-changed', candidate: item });
      return fail(sent.error);
    }
    // 明确失败或中止：这条确实没发出去，回插队列并带原因，用户可改词/重连后再手动发。
    // 明确失败不等于结果未知，所以回插的是普通候选（仍可再次手动确认），不会造成重复发送。
    this.stats.failed += 1;
    const backFail = { ...item, message: sent.error?.message || '发送失败' };
    this.enqueuePending(backFail);
    this.emit?.('ai', { phase: 'failed', error: backFail.message, candidate: backFail });
    return fail(sent.error);
  }

  // 统一的入队收口：deliver / unconfirmed 回插 / confirm 回插全部走这里，
  // 容量与顺序语义只有一份实现。满队列时拒绝「新」候选而非丢弃已有候选，
  // 并留下事件 + 统计 + 快照，界面据此提示；绝不静默丢失。
  enqueuePending(item) {
    if (this.pending.length >= PENDING_MAX) {
      this.stats.pendingOverflow += 1;
      this.emit?.('ai', { phase: 'pending-overflow', capacity: PENDING_MAX, candidate: item });
      return false;
    }
    this.pending.push(item);
    return true;
  }

  // fire-and-forget 调用（弹幕回调）的异常收口：留痕 + 计数 + 事件，绝不重试。
  // 失败原因写进 snapshot.lastError，界面才看得到；这里只收口，不吞错成静默。
  reportInternalError(e) {
    const code = String((e && typeof e === 'object' && 'code' in e) ? e.code : 'AI_INTERNAL');
    this.stats.failed += 1;
    this.lastError = {
      code,
      message: (e && e.message) || String(e) || 'AI 回复内部异常',
      at: this.now(),
    };
    this.emit?.('ai', { phase: 'failed', error: this.lastError.message, code: this.lastError.code });
    return this.lastError;
  }

  reject(id) {
    this.pending = this.pending.filter((p) => p.id !== id);
    this.emit?.('ai', { phase: 'rejected', id });
    return ok(true);
  }

  discardPending(reason = 'account-changed') {
    const count = this.pending.length;
    this.pending = [];
    if (count) this.emit?.('ai', { phase: 'discarded-pending', reason, count });
    return count;
  }
}
