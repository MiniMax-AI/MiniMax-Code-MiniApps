// AI 自动回复：评论 → 策略判定 → Agent 生成 → 受控发送 的真实闭环
// 生成一律走 Host 内置 Agent（context.agent，MiniMax Code 当前订阅模型），无需外部 API Key。
// 可自定义的只有：模型选择（来自 agent.models() 的真实目录）、提示词、触发/排除关键词、限频。
import { ok, fail, isOk, isSendUnconfirmed } from './result.mjs';
import { createMessageDeduper } from './dedupe.mjs';
import { normalizeKeywordReply, matchKeywordReply, keywordReplyLimits } from './keyword-reply.mjs';

// AI 生成总预算：Host 不响应 signal 时必须自己兜底，否则 inflight 永久占用，
// maxConcurrent=1 下后续评论全部被跳过（表现是「AI 突然不再回复」）。
export const AI_GENERATE_BUDGET_MS = 15000;

export const DEFAULT_PROMPT =
  '你是一名抖音直播间主播助理。根据观众评论生成一条简短、自然、口语化的中文回复，' +
  '不超过 40 字，不要包含链接、不要承诺优惠、不要透露任何账号或隐私信息。只输出回复文本本身。';

export function buildPrompt(userPrompt, comment, extra) {
  const base = userPrompt && userPrompt.trim() ? userPrompt : DEFAULT_PROMPT;
  const parts = [base, '', `观众评论：${comment}`];
  if (extra && extra.nickName) parts.push(`观众昵称：${extra.nickName}`);
  if (extra && extra.recent && extra.recent.length) parts.push(`最近的对话：${extra.recent.join(' / ')}`);
  parts.push('', '只输出这一条回复文本。');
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

// 策略：关键词触发 / 排除词 / 去重 / 频率与并发限制（全部为纯函数，可单测）
export function shouldReply(config, comment) {
  const text = (comment.content || '').trim();
  if (!text) return { reply: false, reason: 'empty' };
  const exclude = config.excludeKeywords || [];
  if (exclude.some(k => k && text.includes(k))) return { reply: false, reason: 'excluded' };
  const keywords = config.triggerKeywords || [];
  if (keywords.length && !keywords.some(k => k && text.includes(k))) return { reply: false, reason: 'no-keyword-match' };
  return { reply: true, reason: 'matched' };
}

// 去重：msg_id（comment_id）优先，没有 id 才退回「昵称+内容」。
// 只用昵称+内容会把「同一观众不同时间说同一句话」误判成重复而漏回，
// 也会让「不同观众相同文本」被合并；有 id 才能区分这两件事。
export function makeDeduper(windowMs = 10 * 60 * 1000) {
  return createMessageDeduper({ ttlMs: windowMs });
}

// 令牌桶限流（频率限制）
export function makeRateLimiter(perMinute = 6) {
  let tokens = perMinute, last = Date.now();
  return {
    tryTake() {
      const now = Date.now();
      tokens = Math.min(perMinute, tokens + ((now - last) / 60000) * perMinute);
      last = now;
      if (tokens < 1) return false;
      tokens -= 1;
      return true;
    },
    // 校验失败（如重复评论）时归还令牌，避免误扣额度。
    refund() { tokens = Math.min(perMinute, tokens + 1); },
  };
}

const isAbortLike = (e) => {
  if (!e) return false;
  if (e.name === 'AbortError') return true;
  const code = typeof e === 'object' && 'code' in e ? String(e.code) : '';
  return code === 'Abort' || /cancel|abort|取消/i.test(e.message || code);
};

export class AIReplyEngine {
  constructor({ agent, logger, emit, send, resolveSender }) {
    this.agent = agent;           // context.agent（Host 内置订阅模型）
    this.logger = logger;
    this.emit = emit;
    this.send = send;             // (content) => Promise<Result>，固定发送端（单测用）
    this.resolveSender = resolveSender; // (bind) => sender|null，生产按身份+账号解析会话
    // 本次运行绑定的中控台：{ identity, accountId }。只允许处理同一路评论，
    // 避免「后一次启动改了绑定」把回复发到另一身份的直播间。
    this.bind = null;
    this.config = { enabled: false, autoSend: false, model: null, prompt: '', triggerKeywords: [], excludeKeywords: [], keywordReply: [], perMinute: 6, maxConcurrent: 1 };
    this.sessionId = undefined;
    this.deduper = makeDeduper();
    this.limiter = makeRateLimiter(6);
    // 在途请求用 token 集合计：inflight 恒等于集合大小，
    // stop() 不再手动清零（旧实现清零后，在途请求的 finally 再减一次就变负数，
    // 之后 maxConcurrent 形同失效）。
    this.active = new Set();
    this.inflight = 0;
    this.stats = { generated: 0, sent: 0, failed: 0, skipped: 0, pendingConfirm: 0 };
    this.pending = []; // 待人工确认的候选回复
    this.stopped = false;
    this.budgetMs = AI_GENERATE_BUDGET_MS; // 单条生成的总预算（Host 不响应 signal 时的兜底）
    this.controller = null;  // 本次运行的 AbortController：停止时取消在途 agent.run
    this.generation = 0;     // 代次：停止即递增，旧代次的在途结果一律作废
    this.seq = 0;            // 固定话术候选的本地序号：只为 id 唯一，不参与任何统计
  }

  // 独立启动：建立新的取消域与代次，并绑定身份+账号。
  // 已在运行时改绑会被拒绝：旧候选/在途生成仍指向旧中控台，静默改绑会串号。
  // 要换绑定必须先 stop()（domain 侧会先停并按需作废候选）。
  start(bind = null) {
    if (this.controller && !this.stopped) {
      const same = !bind || (this.bind && this.bind.identity === bind.identity && this.bind.accountId === bind.accountId);
      if (same) return this.config;
      throw new Error('AI 回复正在运行且已绑定另一路中控台：请先停止再切换绑定');
    }
    if (bind) this.bind = { identity: bind.identity, accountId: bind.accountId };
    this.controller?.abort();
    this.controller = new AbortController();
    this.generation += 1;
    this.stopped = false;
    this.config = { ...this.config, enabled: true };
    this.emit?.('ai', { phase: 'started', generation: this.generation });
    return this.config;
  }

  // 独立停止：置标志 + 取消在途调用 + 递增代次（旧结果不会再被发送）
  stop() {
    this.stopped = true;
    this.generation += 1;
    try { this.controller?.abort(); } catch {}
    this.controller = null;
    this.config = { ...this.config, enabled: false };
    // 会话按账号/场次隔离：停止即失效，下次（可能换账号）必须新建会话，
    // 否则 Host 侧会带着上一路直播间的对话上下文回答新账号的观众。
    this.sessionId = undefined;
    this.emit?.('ai', { phase: 'stopped', generation: this.generation });
    return { stopped: true };
  }

  // 发送端解析：候选回复自带的 bind 优先；解析不到就返回 null（调用方必须明确失败），
  // 绝不回退到「当前绑定」或全局指针——那正是跨身份发错中控台的根因。
  senderFor(bind) {
    if (!bind) return this.send || null;
    if (!this.resolveSender) return this.send || null;
    return this.resolveSender(bind) || null;
  }
  // 评论是否属于本次绑定的中控台
  isBoundTo(bind) {
    if (!this.bind) return true;      // 未绑定（单测/纯生成）不做限制
    if (!bind) return false;          // 已绑定但评论来源未知：拒绝，不猜
    return this.bind.identity === bind.identity && this.bind.accountId === bind.accountId;
  }

  // 从持久化状态回灌：只恢复配置，绝不自动开始对外业务
  applyPersisted(saved) {
    if (!saved || typeof saved !== 'object') return this.config;
    const patch = {};
    if (typeof saved.prompt === 'string') patch.prompt = saved.prompt;
    if (Array.isArray(saved.triggerKeywords)) patch.triggerKeywords = saved.triggerKeywords.filter(k => typeof k === 'string');
    if (Array.isArray(saved.excludeKeywords)) patch.excludeKeywords = saved.excludeKeywords.filter(k => typeof k === 'string');
    // 用户偏好要恢复（否则重开后自动发送偏好静默丢失），但它只是「是否需人工确认」的开关，
    // 不构成启动授权：enabled 恒为 false、stopped 恒为 true，重开绝不自动执行外部业务。
    if (typeof saved.autoSend === 'boolean') patch.autoSend = saved.autoSend;
    if (Number.isFinite(saved.perMinute) && saved.perMinute > 0) patch.perMinute = saved.perMinute;
    if (Number.isFinite(saved.maxConcurrent) && saved.maxConcurrent > 0) patch.maxConcurrent = saved.maxConcurrent;
    // 固定话术：坏数据只丢弃并留痕，绝不让状态文件里的一条脏配置阻塞启动
    if ('keywordReply' in saved) {
      const kw = normalizeKeywordReply(saved.keywordReply);
      if (kw.ok) patch.keywordReply = kw.value;
      else this.logger?.warn?.( `已保存的关键词固定话术无效，已忽略：${kw.error}` );
    }
    if ('model' in saved) {
      const checked = normalizeModelSelection(saved.model);
      if (checked.ok) patch.model = checked.value;
      else this.logger?.warn?.( `已保存的模型选择无效，回退到 Host 默认：${checked.error}` );
    }
    this.config = { ...this.config, ...patch, enabled: false };
    if (Number.isFinite(patch.perMinute) && patch.perMinute > 0) this.limiter = makeRateLimiter(Math.min(30, Math.max(1, Math.floor(patch.perMinute))));
    this.stopped = true;
    this.generation += 1;
    return this.config;
  }
  setConfig(patch = {}) {
    const prev = this.config;
    const next = { ...prev, ...patch };
    if ('model' in patch) {
      const checked = normalizeModelSelection(patch.model);
      if (!checked.ok) throw new Error(checked.error);
      next.model = checked.value;
    }
    // 固定话术与模型同一个口径：校验失败即抛错，坏配置绝不落盘
    if ('keywordReply' in patch) {
      const kw = normalizeKeywordReply(patch.keywordReply);
      if (!kw.ok) throw new Error(kw.error);
      next.keywordReply = kw.value;
    }
    this.config = next;
    if (Number.isFinite(patch.perMinute) && patch.perMinute > 0) this.limiter = makeRateLimiter(Math.min(30, Math.max(1, Math.floor(patch.perMinute))));
    // 启停只能由 start()/stop() 改变，避免「保存配置」把已停止的任务重新拉起
    if (patch.enabled === true) this.start();
    else if (patch.enabled === false) this.stop();
    return this.config;
  }
  snapshot() {
    return { enabled: this.config.enabled, running: !this.stopped, bind: this.bind, autoSend: this.config.autoSend, model: this.config.model, prompt: this.config.prompt, triggerKeywords: this.config.triggerKeywords, excludeKeywords: this.config.excludeKeywords, keywordReply: this.config.keywordReply.map(it => ({ ...it })), keywordLimits: keywordReplyLimits(), perMinute: this.config.perMinute, maxConcurrent: this.config.maxConcurrent, generation: this.generation, stats: { ...this.stats }, pending: this.pending.slice(0, 20) };
  }
  // 生成回复：优先内置 Agent；自定义模式若未提供可用凭据则明确失败（不回退到假文案）
  async generate(comment, { signal, generation } = {}) {
    const prompt = buildPrompt(this.config.prompt, comment.content, { nickName: comment.nick_name });
    if (!this.agent) return fail(new Error('当前 Host 未提供 Agent 能力，无法生成回复'));
    const input = { text: prompt };
    if (this.sessionId) input.sessionId = this.sessionId;
    if (this.config.model) input.model = { ...this.config.model };
    const budget = Number.isFinite(this.budgetMs) && this.budgetMs > 0 ? this.budgetMs : AI_GENERATE_BUDGET_MS;
    let timer = null;
    // 单次生成本地控制器：超时时真正中止在途推理，而不只是放弃等待。
    const local = new AbortController();
    const outer = signal ?? this.controller?.signal;
    const relay = () => { try { local.abort(); } catch {} };
    outer?.addEventListener?.('abort', relay, { once: true });
    if (outer?.aborted) relay();
    try {
      // 延迟 rejection 必须有监听者：超时后 agent.run 才 reject 时不至于变成未捕获异常打崩进程。
      const guarded = Promise.resolve(this.agent.run(input, { signal: local.signal }))
        .then(v => ({ value: v }), e => ({ error: e }));
      const result = await Promise.race([
        guarded,
        new Promise((resolve) => {
          timer = setTimeout(() => { try { local.abort(); } catch {} resolve({ __budgetExceeded: true }); }, budget);
        }),
      ]);
      if (result && result.__budgetExceeded) {
        return fail(new Error(`AI 生成超时（${Math.round(budget / 1000)} 秒未返回）：本条已放弃，不会自动重试`));
      }
      if (result && result.error) throw result.error;
      const r = result?.value || {};
      const text = (r.text || '').trim();
      if (!text) return fail(new Error(`AI 未返回可用文本（status=${r.status}）`));
      // 写回 sessionId 供下一轮复用；传入 generation 时先核对代次，
      // 切号/停止导致的旧代次结果不得污染新账号。
      if (r.sessionId && (generation === undefined || generation === this.generation)) {
        this.sessionId = r.sessionId;
      }
      return ok(text);
    } catch (e) {
      const code = e && typeof e === 'object' && 'code' in e ? String(e.code) : 'agent_call_failed';
      return fail(new Error(`AI 调用失败[${code}]：${e?.message || String(e)}`));
    } finally {
      outer?.removeEventListener?.('abort', relay);
      if (timer) clearTimeout(timer);
    }
  }
  // 交付候选：自动发送 / 待确认这两条既有出口，AI 生成与关键词固定话术共用。
  // 失败与「未确认」的分类、统计口径、提示文案全部沿用原实现，不另开一条重试链。
  async deliver(candidate, origin = candidate.bind || null, generation) {
    if (!this.config.autoSend) {
      // 未开启自动发送：固定话术与 AI 候选一样只进待确认，绝不越过用户的确认偏好
      this.pending.push(candidate);
      if (this.pending.length > 20) this.pending = this.pending.slice(-20);
      this.stats.pendingConfirm++;
      this.emit('ai', { phase: 'pending-confirm', candidate });
      return;
    }
    const sender = this.senderFor(origin);
    if (!sender) { this.stats.failed++; this.emit('ai', { phase: 'failed', error: '候选回复所属账号已断开，未发送', candidate }); return; }
    // 把本次运行的 signal 传进发送端：点「停止 AI」后，尚未发出的那条会被真正取消
    const sent = await sender(candidate.reply, { signal: this.controller?.signal });
    if (isOk(sent)) { this.stats.sent++; this.emit('ai', { phase: 'sent', candidate }); return; }
    if (isSendUnconfirmed(sent.error)) {
      // 未确认：不算已发、也不自动重试（重试可能重复发言）；交给人工核查后决定
      this.stats.failed++;
      // 代次已变（stop/切号）或已停止：旧代次的候选不得回插 pending，否则污染新会话的待确认列表
      if (this.stopped || (generation !== undefined && generation !== this.generation)) return;
      const item = { ...candidate, unconfirmed: true, message: sent.error.message };
      this.pending.push(item);
      if (this.pending.length > 20) this.pending = this.pending.slice(-20);
      this.stats.pendingConfirm++;
      this.emit('ai', { phase: 'unconfirmed', candidate: item });
      return;
    }
    this.stats.failed++;
    this.emit('ai', { phase: 'failed', error: sent.error.message, candidate });
  }
  // 评论入口：由 listener 回调触发，必须带「评论来源身份+账号」
  async onComment(comment, bind = null) {
    if (!this.config.enabled || this.stopped) return;
    // 只处理绑定中控台上的评论：别的身份即使同时开着监听也不参与生成
    if (!this.isBoundTo(bind)) {
      this.stats.skipped++;
      this.emit?.('ai', { phase: 'skipped', reason: 'not-bound-console', comment: { nick: comment.nick_name, content: comment.content } });
      return;
    }
    if (this.resolveSender && bind && !this.resolveSender(bind)) {
      this.stats.skipped++;
      this.emit?.('ai', { phase: 'skipped', reason: 'no-session' });
      return;
    }
    // 两套回复共用同一道前置闸：空内容与排除词先挡掉。排除词是用户显式设的安全阀，
    // 固定话术同样不得绕过它；触发词只决定「要不要走 AI」，不拦固定话术。
    const baseGate = shouldReply({ excludeKeywords: this.config.excludeKeywords }, comment);
    if (!baseGate.reply) { this.stats.skipped++; return; }
    // 关键词固定话术：命中即短路 AI 生成。判定放在去重之前不影响同评论只回一次（去重仍在下方），
    // 放在限频/并发之后的位置不变——两类回复共用同一份额度。
    const keywordHit = matchKeywordReply(this.config.keywordReply, comment.content);
    if (!keywordHit) {
      const gate = shouldReply(this.config, comment);
      if (!gate.reply) { this.stats.skipped++; return; }
    }
    // 先做并发/限频校验再写去重表：被限流跳过的评论不该占用 10 分钟去重名额，
    // 否则同一条稍后重试会被误判为重复而永久不回。
    if (this.inflight >= (this.config.maxConcurrent || 1)) { this.stats.skipped++; this.emit('ai', { phase: 'skipped', reason: 'concurrency' }); return; }
    if (!this.limiter.tryTake()) { this.stats.skipped++; this.emit('ai', { phase: 'skipped', reason: 'rate-limited' }); return; }
    if (this.deduper.isDuplicate(comment)) { this.stats.skipped++; this.emit('ai', { phase: 'skipped', reason: 'duplicate' }); this.limiter.refund?.(); return; }
    // token 集合是唯一的计数来源：stop() 不清零，finally 只删自己这一枚，永不出现负数
    const token = Symbol('ai-inflight');
    this.active.add(token);
    this.inflight = this.active.size;
    const generation = this.generation;
    try {
      // 候选回复记住自己的来源中控台：确认发送时只回这一路
      const origin = bind ? { identity: bind.identity, accountId: bind.accountId } : null;
      if (keywordHit) {
        // 命中固定话术：直接发预设文本，不进入 AI 生成（agent 一次都不调用）。
        // 发送/失败/未确认/待确认全部复用 deliver，与 AI 候选同一条通道与同一套提示。
        const kwCandidate = {
          id: `kw-${Date.now()}-${++this.seq}`,
          nick: comment.nick_name, comment: comment.content,
          reply: keywordHit.text, at: Date.now(), bind: origin, keyword: keywordHit.keyword,
        };
        await this.deliver(kwCandidate, origin, generation);
        return;
      }
      this.emit('ai', { phase: 'generating', comment: { nick: comment.nick_name, content: comment.content } });
      const gen = await this.generate(comment, { generation });
      // 停止/重启会递增代次：旧代次的在途结果一律作废，绝不继续发送
      if (this.stopped || generation !== this.generation) {
        this.stats.skipped++;
        this.emit('ai', { phase: 'discarded', reason: 'stopped', generation });
        return;
      }
      if (!isOk(gen)) {
        if (isAbortLike(gen.error)) { this.stats.skipped++; this.emit('ai', { phase: 'discarded', reason: 'aborted' }); return; }
        this.stats.failed++; this.emit('ai', { phase: 'failed', error: gen.error.message }); return;
      }
      this.stats.generated++;
      const candidate = { id: `${Date.now()}-${this.stats.generated}`, nick: comment.nick_name, comment: comment.content, reply: gen.value, at: Date.now(), bind: origin };
      this.emit('ai', { phase: 'generated', candidate });
      await this.deliver(candidate, origin, generation);
    } finally {
      this.active.delete(token);
      this.inflight = this.active.size;
    }
  }
  // 人工确认发送 / 拒绝
  async confirm(id) {
    // 先判候选是否存在：被切换作废的候选应如实报「不存在」，
    // 而不是用「AI 已停止」掩盖它其实已经被丢弃这件事。
    const idx = this.pending.findIndex(p => p.id === id);
    if (idx < 0) return fail(new Error('候选回复不存在或已处理'));
    if (this.stopped) return fail(new Error('AI 回复已停止，请先重新启用再发送'));
    const [item] = this.pending.splice(idx, 1);
    // 用候选回复自己的 bind，而不是「当前绑定」：换绑后确认旧候选也不会串身份
    const sender = this.senderFor(item.bind || null);
    if (!sender) { this.stats.failed++; return fail(new Error('候选回复所属账号已断开，无法发送')); }
    // 透传取消信号：点「停止 AI」后，尚未发出的确认回复也能被中断。
    const sent = await sender(item.reply, { signal: this.controller?.signal });
    if (isOk(sent)) { this.stats.sent++; this.emit('ai', { phase: 'sent', candidate: item }); return ok(item); }
    if (isSendUnconfirmed(sent.error)) {
      // 人工确认的这条结果未知：放回列表并标记待核查，绝不报「已发送」
      this.stats.failed++;
      const back = { ...item, unconfirmed: true, message: sent.error.message };
      this.pending.push(back);
      this.emit('ai', { phase: 'unconfirmed', candidate: back });
      return fail(sent.error);
    }
    this.stats.failed++; return fail(sent.error);
  }
  reject(id) { this.pending = this.pending.filter(p => p.id !== id); this.emit('ai', { phase: 'rejected', id }); return ok(true); }
  // 作废并清空待确认回复：仅用于「切换活动身份」这类会改变发送目标的动作。
  // 先 stop()（generation++）再调用，保证在途生成的结果不会再落回 pending。
  discardPending(reason = 'identity-switched') {
    const count = this.pending.length;
    this.pending = [];
    if (count) this.emit?.('ai', { phase: 'discarded-pending', reason, count });
    return count;
  }
}
