// @ts-check

/**
 * 悬浮球里的「可点问卷卡」——ask_user 的等效实现。
 *
 * ⚠️ **为什么要有这个文件**：宿主主对话里的 ask_user 卡片只渲染在**宿主聊天页**里，
 *   桌面浮窗（Mini App 通道）收不到**那张**卡（宿主建问卷时只扇出全局事件 + IM 渠道）。
 *   ⇒ 浮窗里这张是**另画的一张**（不是宿主主对话那张），只是数据形状一样。
 *   但 Mini App 侧本身有完整问卷能力：中继会话里调 ask_user 会走 legacy 协议，
 *   问卷出现在 run 结果的 `pendingQuestion` 里（不阻塞那一轮），
 *   再用 `context.agent.answer()` 把答案送回去。
 *   ⇒ 这份卡就是宿主那张卡的**等效可点版**：同一份 steps/options 数据，
 *     画在浮窗里，点一下就提交。
 *
 * 两种卡的来源：
 *   · host  —— 宿主问卷（中继会话里的 pendingQuestion）：答案走 context.agent.answer()。
 *   · local —— 小球自己发的卡（MCP bunny_ball_ask）：答案在本进程里解析。
 *
 * @module miniapp/node/questionnaire
 */

import { writeJsonAtomic, createWriteQueue } from './atomic-json.mjs';

/** 宿主问卷卡（答案走宿主那条链）。 */
export const CARD_KIND_HOST = 'host-question';

/**
 * 宿主待答问卷的**镜像卡**（2026-11-26 新增）。
 *
 * ⚠️ **和 CARD_KIND_HOST 的区别**：
 *   · host-question —— 宿主问的是**中继会话**（小球自己开的那条），
 *     答案回中继会话，再由中继转发给主对话；
 *   · host-pending —— 宿主问的是**主对话自己那条**（真·宿主卡），
 *     答案**直接写回宿主那条 pending 记录**（context.agent.answer 带宿主的
 *     sessionId + requestId）⇒ 宿主对话里那张卡会同步变成「已作答」；
 *     ⚠️ 但只有挂在**插件自己创建的会话**上才写得进去（宿主锁了 MiniApp Agent 的
 *     会话作用域）⇒ 宿主主对话那张走「转投主对话」这条路（见 server.mjs）。
 */
export const CARD_KIND_HOST_PENDING = 'host-pending';

/**
 * 宿主那张 pending 问卷的**只读镜像**（2026-11-26）。
 *
 * ⚠️ **什么时候用这张**：宿主那条 pending 挂在**宿主自己的会话**上
 *   （主对话那种）⇒ 宿主把 MiniApp Agent 的会话作用域锁在「插件自己创建的会话」上
 *   ⇒ 浮窗**代答不了**它（SESSION_NOT_FOUND）。
 *   ⇒ 这种卡只**显示**题目（免得用户为了读题去切窗口），**不给可点的选项**，
 *     并写清「这张要在主对话里作答」。
 */
export const CARD_KIND_HOST_READONLY = 'host-readonly';

/** 小球自己发的卡（答案在本进程里解析）。 */
export const CARD_KIND_LOCAL = 'local-question';

/** 卡片存档文件名（放在插件自己的数据目录里，不碰宿主状态）。 */
export const CARD_STORE_FILE = 'questionnaires.json';

/**
 * 把宿主 pendingQuestion 归一成一张卡。
 *
 * ⚠️ **载荷形状照抄宿主**（client-api.ts 的 MiniAppAgentQuestionnaire）：
 *   request.id / request.title / request.steps[] / steps[].options[] …
 *   宿主还多带几个字段（options[].recommended、steps[].required、
 *   steps[].otherPlaceholder、steps[].header），载荷里确实有 ⇒ 一并留着。
 *
 * @param {any} pending 宿主 run 结果里的 pendingQuestion
 * @param {{sessionId?: string, source?: string}} [extra]
 * @returns {any|null}
 */
export function normalizeHostQuestion(pending, extra = {}) {
  const request = pending?.request || pending;
  if (!request || !Array.isArray(request.steps) || !request.steps.length) return null;
  const requestId = String(pending?.requestId ?? request.id ?? '');
  if (!requestId) return null;
  const steps = request.steps.map((step, index) => normalizeStep(step, index)).filter(Boolean);
  if (!steps.length) return null;
  return {
    cardId: 'host:' + requestId,
    kind: CARD_KIND_HOST,
    mode: String(pending?.mode ?? request.mode ?? 'questionnaire'),
    requestId,
    title: String(request.title ?? ''),
    steps,
    sessionId: String(extra.sessionId ?? ''),
    // ⚠️ **目标会话 id 也要带上**：答案回来以后要把主对话那边的回复收回来，
    //   收回来要按「目标会话 id」找（卡片自己的 sessionId 是**中继会话**）。
    targetSessionId: String(extra.targetSessionId ?? ''),
    source: String(extra.source ?? 'relay'),
    createdAt: Number(request.createdAt) || Date.now(),
    expiresAt: Number(request.expiresAt) || 0,
  };
}

/**
 * 把宿主**那条待答问卷**（从宿主 sqlite 只读读出来的那一行）归一成一张卡。
 *
 * ⚠️ **与 normalizeHostQuestion 的关键差别**：
 *   这里的 `sessionId` 是**宿主挂起这条问卷的那个会话**（主对话自己那条），
 *   不是中继会话。提交时直接用它去 `context.agent.answer({ sessionId, requestId })`
 *   ⇒ 宿主的问卷服务会认到「就是这个会话上的这条 pending」⇒ 直接写回。
 *
 * @param {any} record host-pending.mjs 的 toPendingRecord 产物
 * @param {{source?: string, readonly?: boolean}} [extra]
 * @returns {any|null}
 */
export function normalizeHostPendingQuestion(record, extra = {}) {
  const request = record?.request;
  if (!request || !Array.isArray(request.steps) || !request.steps.length) return null;
  const requestId = String(record?.requestId ?? request.id ?? '');
  if (!requestId) return null;
  const steps = request.steps.map((step, index) => normalizeStep(step, index)).filter(Boolean);
  if (!steps.length) return null;
  const sessionId = String(record?.sessionId ?? '');
  if (!sessionId) return null;
  // ⚠️ **能不能在浮窗里作答**（2026-11-26 改口径）：
  //   宿主主对话那张卡**也能点** —— 点完走「转投主对话」：答案作为一条消息回灌主对话，
  //   宿主那一轮真的继续跑（实测：消息进对话、宿主起了新 turn）。
  //   「能不能**直接写回宿主库**」（宿主把这行记成 answered）是**另一个维度**（hostWritable），
  //   它只决定走哪条路，**不决定这张卡能不能点**。
  //   ⇒ readonly 只在**真的无处可投**（连转投目标都没有）时为 true。
  const readonly = extra.readonly === true;
  // ⚠️ **能不能直接写回宿主库**：宿主 MiniApp Agent 网关把会话作用域锁在
  //   「插件自己创建的会话」上（宿主网关 宿主所有权校验 比对 会话记录里的插件归属字段），
  //   且宿主 getPending 只认「该会话最新那条」⇒ 这两条同时成立，宿主才会把这行记成 answered。
  const hostWritable = extra.hostWritable === true;
  return {
    cardId: (readonly ? 'host-readonly:' : 'host-pending:') + requestId,
    kind: readonly ? CARD_KIND_HOST_READONLY : CARD_KIND_HOST_PENDING,
    readonly,
    // ⚠️ **为什么这样**（页面文案按它分，才不会对着不同情况说同一句话）：
    //   host-conversation —— 挂在宿主自己的会话（主对话那种）⇒ 不能直写回，只能转投；
    //   not-latest        —— 同一会话里还有更新的一条 ⇒ 宿主只认最新那条 ⇒ 只能转投；
    //   no-target         —— 连转投目标都没有 ⇒ 真只读。
    readonlyReason: String(extra.readonlyReason || ''),
    // ⚠️ **能不能直接写回宿主库**（页面据此说清楚「答完宿主那张会不会变已作答」）。
    hostWritable,
    // ⚠️ **能不能在浮窗里作答**（页面据此决定画不画可点选项）。
    answerable: !readonly,
    // ⚠️ **这张卡所在对话的标题**（2026-11-27 兜底）：
    //   宿主主对话那张卡销不掉账 ⇒ 兜底要让用户知道「去哪条对话点它」
    //   ⇒ 标题由 host-pending.mjs 只读宿主库拿到（读不到就是空串，不影响作答）。
    sessionTitle: String(extra.sessionTitle ?? ''),
    mode: String(request.mode ?? 'questionnaire'),
    requestId,
    title: String(request.title ?? ''),
    steps,
    // ⚠️ **必须是宿主那条 pending 所在的会话** —— 提交时按它写回。
    sessionId,
    targetSessionId: sessionId,
    source: String(extra.source ?? 'host-pending'),
    // 卡片来源标记：页面上画一个「来自主对话」的角标（对话里那张卡也在，用户会看到两处）。
    origin: 'host-chat',
    createdAt: Number(record?.createdAt ?? request.createdAt) || Date.now(),
    expiresAt: Number(record?.expiresAt ?? request.expiresAt) || 0,
  };
}

/**
 * 把一小步归一成统一形状。
 * @param {any} step
 * @param {number} index
 * @returns {any|null}
 */
function normalizeStep(step, index) {
  const question = String(step?.question ?? '');
  if (!question) return null;
  const options = (Array.isArray(step?.options) ? step.options : [])
    .map((option, optionIndex) => ({
      id: String(option?.id ?? String.fromCharCode(97 + optionIndex)),
      label: String(option?.label ?? ''),
      description: String(option?.description ?? ''),
      recommended: option?.recommended === true,
    }))
    .filter((option) => option.label);
  return {
    id: String(step?.id ?? ('step' + (index + 1))),
    header: String(step?.header ?? ''),
    question,
    description: String(step?.description ?? ''),
    selectionMode: step?.selectionMode === 'multiple' ? 'multiple' : 'single',
    options,
    allowOther: step?.allowOther !== false,
    otherPlaceholder: String(step?.otherPlaceholder ?? '其他…'),
    required: step?.required !== false,
  };
}

/**
 * 把 MCP 传进来的参数归一成一张卡（走本进程那条链）。
 *
 * @param {{question?: string, title?: string, options?: any[], timeoutMs?: number}} input
 * @param {{source?: string}} [extra]
 * @returns {any|null}
 */
export function normalizeLocalQuestion(input, extra = {}) {
  const question = String(input?.question ?? '').trim();
  if (!question) return null;
  const options = (Array.isArray(input?.options) ? input.options : [])
    .map((option, index) => {
      if (typeof option === 'string') {
        return { id: String.fromCharCode(97 + index), label: option, description: '', recommended: false };
      }
      return {
        id: String(option?.id ?? String.fromCharCode(97 + index)),
        label: String(option?.label ?? ''),
        description: String(option?.description ?? ''),
        recommended: option?.recommended === true,
      };
    })
    .filter((option) => option.label);
  if (!options.length) return null;
  const cardId = 'local:' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  return {
    cardId,
    kind: CARD_KIND_LOCAL,
    mode: 'questionnaire',
    requestId: '',
    title: String(input?.title ?? ''),
    steps: [
      {
        id: 'step1',
        header: '',
        question,
        description: '',
        selectionMode: 'single',
        options,
        allowOther: true,
        otherPlaceholder: '其他…',
        required: true,
      },
    ],
    sessionId: '',
    source: String(extra.source ?? 'mcp'),
    timeoutMs: Number(input?.timeoutMs) || 0,
    createdAt: Date.now(),
    // ⚠️ **过期时间**（2026-11-26 加）：发卡即返回之后没人再「等着」这张卡，
    //   得有个硬上界，否则过期卡会永远挂在浮窗上。
    expiresAt: Number(input?.timeoutMs) > 0 ? Date.now() + Number(input.timeoutMs) : 0,
    // ⚠️ **答案要回到哪儿**（2026-11-26 加）：发卡即返回 ⇒ 答案不再跟着
    //   MCP 调用的返回值走 ⇒ 必须把「发起这次调用的会话」记在卡上，
    //   用户点完提交时才知道往哪儿送。
    originSessionId: String(extra?.originSessionId ?? ''),
    originSource: String(extra?.originSource ?? ''),
    // ⚠️ **等待方式**：submit ⇒ 独立回灌（不依赖那次 MCP 调用还在不在）。
    waitMode: 'deliver-on-submit',
  };
}

/**
 * 由卡片 + 用户的点选，造出宿主那份 answer 载荷。
 *
 * ⚠️ **形状照抄 SDK**（MiniAppAgentQuestionAnswer）：
 *   { stepId, selectedOptionIds, selectedOther, otherText }
 *   每一步都要有一条（宿主按步数校验）。
 *
 * @param {any} card
 * @param {Record<string, {optionIds?: string[], other?: boolean, otherText?: string}>} selection
 * @returns {any[]}
 */
export function buildAnswers(card, selection) {
  const steps = Array.isArray(card?.steps) ? card.steps : [];
  return steps.map((step) => {
    const picked = selection?.[step.id] || {};
    const optionIds = (Array.isArray(picked.optionIds) ? picked.optionIds : [])
      .map((id) => String(id))
      .filter((id) => step.options.some((option) => option.id === id));
    const selectedOther = picked.other === true;
    const otherText = String(picked.otherText ?? '').trim();
    /** @type {any} */
    const answer = {
      stepId: step.id,
      selectedOptionIds: optionIds,
      selectedOther,
    };
    if (selectedOther && otherText) answer.otherText = otherText;
    if (!optionIds.length && !selectedOther) answer.skipped = true;
    return answer;
  });
}

/**
 * 把答案说成人话（回灌给主会话 / 显示在时间线上）。
 *
 * @param {any} card
 * @param {any[]} answers
 * @returns {string}
 */
export function describeAnswers(card, answers) {
  const steps = Array.isArray(card?.steps) ? card.steps : [];
  const parts = [];
  for (const answer of Array.isArray(answers) ? answers : []) {
    const step = steps.find((item) => item.id === answer?.stepId);
    if (!step) continue;
    const labels = (answer.selectedOptionIds || [])
      .map((id) => step.options.find((option) => option.id === id)?.label || id)
      .filter(Boolean);
    if (answer.selectedOther) {
      const text = String(answer.otherText ?? '').trim();
      labels.push(text ? '其他：' + text : '其他');
    }
    if (!labels.length) continue;
    parts.push(labels.join('、'));
  }
  return parts.join('；');
}

/**
 * 待答卡的存储。
 *
 * ⚠️ **落盘是必须的**：浮窗页面随时可能被宿主回收重建，
 *   用户点回来时那张卡还得在。
 * ⚠️ **不写宿主任何状态**：只写插件自己的数据目录。
 */
export class QuestionnaireStore {
  /**
   * @param {string} dataDir 插件数据目录
   * @param {{info?: Function, warn?: Function}} [logger]
   */
  constructor(dataDir, logger = {}) {
    this.file = dataDir + '/' + CARD_STORE_FILE;
    this.logger = logger;
    this.queue = createWriteQueue();
    /** @type {Map<string, any>} */
    this.cards = new Map();
    /** @type {Map<string, {resolve: Function, reject: Function, timer: any}>} */
    this.waiters = new Map();
  }

  /**
   * 读回上次留下的卡。
   * @returns {Promise<void>}
   */
  async load() {
    try {
      const { readFile } = await import('node:fs/promises');
      const raw = await readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed?.cards) ? parsed.cards : [];
      this.cards.clear();
      const now = Date.now();
      for (const card of list) {
        if (!card?.cardId) continue;
        // ⚠️ **过期卡不再挂上来**（2026-11-26 加）：现在没人「等」这张卡了，
        //   过期只能靠这个上界收掉，不然过期卡永远留在浮窗上。
        const expiresAt = Number(card.expiresAt) || 0;
        if (expiresAt > 0 && expiresAt < now) continue;
        this.cards.set(String(card.cardId), card);
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown';
      if (reason !== 'ENOENT') {
        this.logger.warn?.('bunny_ball.questionnaire.load_failed', { reason });
      }
    }
  }

  /**
   * 原子写盘。
   * @returns {Promise<void>}
   */
  async persist() {
    const cards = [...this.cards.values()];
    await this.queue(() => writeJsonAtomic(this.file, { version: 1, cards }));
  }

  /**
   * 现在挂着几张卡。
   * @returns {any[]}
   */
  list() {
    return [...this.cards.values()];
  }

  /**
   * 取一张卡。
   * @param {string} cardId
   * @returns {any|undefined}
   */
  get(cardId) {
    return this.cards.get(String(cardId || ''));
  }

  /**
   * 挂一张新卡。
   * @param {any} card
   * @returns {Promise<any>}
   */
  async add(card) {
    if (!card?.cardId) return null;
    this.cards.set(String(card.cardId), card);
    await this.persist();
    return card;
  }

  /**
   * 关掉一张卡（答完了 / 过期了）。
   * @param {string} cardId
   * @returns {Promise<any|undefined>}
   */
  async close(cardId) {
    const id = String(cardId || '');
    const card = this.cards.get(id);
    this.cards.delete(id);
    await this.persist();
    return card;
  }

  /**
   * 等这张卡被答掉（只有本地卡会等；宿主卡由宿主那条链收尾）。
   *
   * @param {string} cardId
   * @param {number} timeoutMs
   * @returns {Promise<{ok: boolean, answers?: any[], reason?: string}>}
   */
  waitFor(cardId, timeoutMs) {
    const id = String(cardId || '');
    const existing = this.waiters.get(id);
    if (existing) {
      clearTimeout(existing.timer);
      this.waiters.delete(id);
      existing.resolve({ ok: true, answers: existing.answers });
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiters.delete(id);
        resolve({ ok: false, reason: 'timeout' });
      }, Math.max(1000, Number(timeoutMs) || 60000));
      this.waiters.set(id, {
        resolve: (value) => resolve(value),
        reject: (error) => resolve({ ok: false, reason: String(error?.message ?? error) }),
        timer,
        answers: undefined,
      });
    });
  }

  /**
   * 用户点完了 ⇒ 把结果交给等着的人。
   *
   * @param {string} cardId
   * @param {any[]} answers
   * @returns {boolean} 有没有人真的在等
   */
  resolve(cardId, answers) {
    const id = String(cardId || '');
    const waiter = this.waiters.get(id);
    if (!waiter) return false;
    clearTimeout(waiter.timer);
    this.waiters.delete(id);
    waiter.answers = answers;
    waiter.resolve({ ok: true, answers });
    return true;
  }

  /**
   * 关掉所有等着的（进程要退的时候用）。
   * @returns {void}
   */
  cancelAll() {
    for (const [id, waiter] of this.waiters) {
      clearTimeout(waiter.timer);
      this.waiters.delete(id);
      waiter.resolve({ ok: false, reason: 'closed' });
    }
  }
}

/**
 * 「已提交 / 已撤」的问卷卡账本 —— **持久化在插件自己的数据目录**。
 *
 * ⚠️ **为什么必须有它**（2026-11-27 · 老板拍板）：
 *   宿主主对话那张 pending 卡在插件侧**永远销不掉账**（宿主只在 reply() 里落库，
 *   Mini App 侧够不着）⇒ 宿主那一行的 status 一直是 'pending'。
 *   ⇒ 旧口径「卡不撤，等宿主那条被答掉/过期后镜像腿自动撤」⇒ **这张卡永远挂在待答区**
 *   ⇒ 用户明明已经答过，浮窗还在等他再答一次（实机：两张 11-26 的老卡）。
 *   ⇒ 现在：**提交即撤**（方案 A）+ 把 requestId 记进这个账本
 *     ⇒ 重开 miniapp / 运行时重启，镜像腿按 requestId 命中账本就**跳过** ⇒ 不再冒出来。
 *
 * ⚠️ **只写插件自己的数据目录**（和 questionnaires.json 并排），**绝不写宿主库**。
 *
 * ⚠️ **失败要能重投**：投递失败时把这条从账本里摘掉（unmark）
 *   ⇒ 镜像腿下一轮会把卡还回来 ⇒ 用户还能再答一次。
 */
export const WITHDRAWN_STORE_FILE = 'questionnaire-withdrawn.json';

/** 账本最多留多少条（防止无限长）。 */
export const WITHDRAWN_LEDGER_MAX = 500;

/** 账本条目多久算过期（毫秒）——宿主问卷 TTL 是 24 小时，这里放宽到 7 天。 */
export const WITHDRAWN_LEDGER_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export class WithdrawnLedger {
  /**
   * @param {string} dataDir 插件数据目录
   * @param {{info?: Function, warn?: Function}} [logger]
   */
  constructor(dataDir, logger = {}) {
    this.file = String(dataDir || '') + '/' + WITHDRAWN_STORE_FILE;
    this.logger = logger;
    this.queue = createWriteQueue();
    /** @type {Map<string, any>} */
    this.entries = new Map();
  }

  /**
   * 读回上次留下的账本。
   * @returns {Promise<void>}
   */
  async load() {
    try {
      const { readFile } = await import('node:fs/promises');
      const raw = await readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      const entries = (parsed && typeof parsed === 'object' && parsed.entries && typeof parsed.entries === 'object')
        ? parsed.entries
        : {};
      this.entries.clear();
      const now = Date.now();
      for (const [requestId, meta] of Object.entries(entries)) {
        const id = String(requestId || '').trim();
        if (!id) continue;
        const at = Number(meta?.at || 0) || 0;
        // ⚠️ **过期条目不认**（别让一条陈年记录永久挡住一张新卡）。
        if (at > 0 && (now - at) > WITHDRAWN_LEDGER_TTL_MS) continue;
        this.entries.set(id, { ...(meta || {}), at: at || now });
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown';
      if (reason !== 'ENOENT') {
        this.logger.warn?.('bunny_ball.questionnaire.withdrawn_load_failed', { reason });
      }
    }
  }

  /**
   * 原子写盘。
   * @returns {Promise<void>}
   */
  async persist() {
    const entries = {};
    for (const [id, meta] of this.entries) entries[id] = meta;
    await this.queue(() => writeJsonAtomic(this.file, { version: 1, entries }));
  }

  /**
   * 这个 requestId 是不是已经答过/撤过了。
   * @param {string} requestId
   * @returns {boolean}
   */
  has(requestId) {
    const id = String(requestId || '').trim();
    if (!id) return false;
    return this.entries.has(id);
  }

  /**
   * 记一条「已提交 / 已撤」。
   * @param {string} requestId
   * @param {any} [meta]
   * @returns {Promise<boolean>}
   */
  async mark(requestId, meta = {}) {
    const id = String(requestId || '').trim();
    if (!id) return false;
    this.entries.set(id, { ...(meta || {}), at: Number(meta?.at || 0) || Date.now() });
    // ⚠️ **只留最新的若干条**（按写入顺序裁掉最老的）。
    while (this.entries.size > WITHDRAWN_LEDGER_MAX) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      this.entries.delete(oldest.value);
    }
    await this.persist();
    return true;
  }

  /**
   * 摘掉一条（投递失败 ⇒ 让卡能回来重投）。
   * @param {string} requestId
   * @returns {Promise<boolean>}
   */
  async unmark(requestId) {
    const id = String(requestId || '').trim();
    if (!id) return false;
    const had = this.entries.delete(id);
    if (had) await this.persist();
    return had;
  }

  /**
   * 账本里都有什么（诊断用）。
   * @returns {any[]}
   */
  list() {
    return [...this.entries.entries()].map(([requestId, meta]) => ({ requestId, ...(meta || {}) }));
  }
}
