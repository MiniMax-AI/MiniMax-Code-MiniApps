// @ts-check
// 「交给 Bunny」的三条路。
//
// 面板自己什么都不干，只负责把这句送到 Bunny 面前。能不能送到，取决于宿主给不给通道：
//
//   1. 有绑定的对话 → 把话放进对话输入框，人自己确认后发送（首选：人一直握着发送键）。
//   2. 这个窗口没绑定对话（宿主回 target_unavailable）→ 退一步，直接在面板里跑一轮 Agent；
//      Bunny 要用工具时由人在面板上点头，只放行这一次。
//   3. 宿主连 Agent 都不给 → 把这句话摆出来，让人复制到任意对话里发。
//
// 纯判断（路由、错误码翻译）不碰 DOM，可以直接测；碰 DOM 的部分集中在这个文件里。

/** 宿主错误码 → 人话。面板不把 target_unavailable 这种码原样弹给人。 */
const ERROR_TEXT = {
  TARGET_UNAVAILABLE: '这个窗口没有绑定对话',
  NOT_ALLOWED: '宿主界面不允许这个动作',
  NOT_PERMITTED: '这个插件还没拿到需要的权限',
  PERMISSION_DENIED: '你把这个动作关掉了',
  APPROVAL_REQUIRED: '刚才那次授权已经作废，再点一次',
  BUSY: 'Bunny 正在忙，等他做完再试',
  RESULT_UNKNOWN: '结果说不准，先看看对话里是不是已经做过了',
  USER_CANCELLED: '你取消了',
  RUNTIME_UNAVAILABLE: '宿主运行时停了，重新打开面板再试',
  HOST_UNAVAILABLE: '宿主那边没有这个能力',
  AGENT_UNAVAILABLE: '连不上 Bunny',
  AGENT_OUTCOME_UNKNOWN: '这次的结果说不准',
  REQUEST_CANCELLED: '这次被取消了',
  SESSION_NOT_FOUND: '那个会话已经不在了',
  TEXT_TOO_LARGE: '这段话太长了',
  INLINE_MODE: '内联模式下用不了这个动作',
  TURN_FAILED: '这一轮 Agent 没跑成（常见原因是模型限流或额度用完了）',
  USAGE_LIMIT: '模型这会儿被限流了，过一会儿再试',
  QUOTA_EXHAUSTED: '这个账号的模型额度用完了：Token Plan 用量已经到上限，要升级套餐或买积分',
};

/**
 * 「宿主没有目的地」这类错误：不是我们做错了，是这个窗口压根没接上对话，
 * 换条路就行，不该当成失败报给人。
 */
const NO_DESTINATION = new Set(['TARGET_UNAVAILABLE', 'NOT_ALLOWED', 'UNSUPPORTED_TARGET']);

/** 把宿主错误翻成人话；认不出来的就说认不出来，不把码甩给人。 */
export function describeHostError(error) {
  if (!error) return '宿主拒绝了这次操作';
  const code = error.code ? String(error.code) : '';
  if (code && ERROR_TEXT[code]) return ERROR_TEXT[code];
  const message = error.message ? String(error.message) : '';
  // 宿主只给一句英文兜底（如 "The Agent turn failed."）时，配一句人话一起说，
  // 别让人对着一句英文猜发生了什么。
  if (message && /the agent turn failed/i.test(message)) return ERROR_TEXT.TURN_FAILED;
  // 宿主把套餐额度那条原样带出来时（"已达到 Token Plan 用量上限… (2056)"），
  // 这不是「过一会儿再试」，是要去升级/买积分，得分开说。
  if (message && /token plan|用量上限|2056/i.test(message)) return ERROR_TEXT.QUOTA_EXHAUSTED;
  if (message && /usage.?limit|rate.?limit|429/i.test(message)) return ERROR_TEXT.USAGE_LIMIT;
  return message || '宿主拒绝了这次操作';
}

/** 这个失败是不是「没接上对话」这种可以换条路的。 */
export function isNoDestination(error) {
  const code = error && error.code ? String(error.code) : '';
  return NO_DESTINATION.has(code);
}

/**
 * 走哪条路。
 * composerError 为空表示对话输入框这条路还没试过（或者成功了）。
 */
export function pickRoute(state) {
  const composerError = state && state.composerError ? state.composerError : null;
  if (!composerError && state && state.hasComposer) return 'composer';
  // 别的失败（用户取消、话太长）不是「没接上」，换路也解决不了，就此打住。
  if (composerError && !isNoDestination(composerError)) return 'stop';
  if (state && state.hasAgent) return 'agent';
  return 'copy';
}

/* ── 模型：为什么必须自己挑 ───────────────────────── */

/**
 * 面板里跑一轮 Agent 时用哪个模型，是有讲究的。
 *
 * 宿主在「没有绑定对话」的窗口里只能用运行时的默认模型；同一个模型名可能挂在两条
 * provider 上，一条是套餐额度（会 429「用量上限」），一条是自带 key 的。默认落到
 * 套餐那条时，这一轮永远跑不起来 —— 跟面板代码无关，是路由选错了。
 *
 * 所以按「已经证明能用」→「这个对话在用的」→「运行时默认」→「目录里其它」的顺序排，
 * 前面的跑挂了就换下一个，跑通一次就把那个模型记下来。
 */
export function modelCandidates(models, remembered) {
  const list = [];
  const seen = new Set();
  const push = (sel, why) => {
    if (!sel || typeof sel !== 'object') return;
    const providerId = typeof sel.providerId === 'string' ? sel.providerId : '';
    const modelId = typeof sel.modelId === 'string' ? sel.modelId : '';
    if (!providerId || !modelId) return;
    const variant = typeof sel.variant === 'string' ? sel.variant : null;
    const key = `${providerId}|${modelId}|${variant === null ? '~' : variant}`;
    if (seen.has(key)) return;
    seen.add(key);
    const entry = { providerId, modelId, why };
    // variant 的 '' 是「关掉思考」，和「没传」不是一回事，得原样带上。
    if (variant !== null) entry.variant = variant;
    if (sel.thinking && typeof sel.thinking.effort === 'string') entry.thinking = { effort: sel.thinking.effort };
    list.push(entry);
  };

  push(remembered, '上次跑通的');
  push(models && models.host, '这个对话正在用');
  push(models && models.default, '运行时默认');
  const catalog = models && Array.isArray(models.models) ? models.models : [];
  for (const item of catalog) push(item, '模型目录');
  // 最多试 4 个：再多就变成拿人的时间去撞运气了。
  return list.slice(0, 4);
}

/**
 * 把候选条目还原成宿主认的形状：`why` 是面板自己用的注解，绝不能原样发给宿主 ——
 * 宿主要求这个对象就是「它能列出的一次模型选择」，多带字段有可能被判无效参数。
 */
export function selectionOf(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const out = { providerId: entry.providerId, modelId: entry.modelId };
  if (typeof entry.variant === 'string') out.variant = entry.variant;
  if (entry.thinking && typeof entry.thinking.effort === 'string') out.thinking = { effort: entry.thinking.effort };
  return out;
}

/** 模型名给人看：目录里有中文名就用它，没有就退回模型 ID。 */
export function labelOf(sel, models) {
  if (!sel) return '默认模型';
  const catalog = models && Array.isArray(models.models) ? models.models : [];
  const hit = catalog.find((item) => item.providerId === sel.providerId && item.modelId === sel.modelId);
  if (hit && hit.displayName) return hit.displayName;
  return sel.modelId || sel.providerId || '默认模型';
}

/* ── 宿主通道 ─────────────────────────────────────── */

function hostApi() {
  return typeof window !== 'undefined' && window.miniapp ? window.miniapp : null;
}

/** 把话放进对话输入框的通道；宿主没这个接口就返回 null。 */
export function composerAppend() {
  const host = hostApi() ? hostApi().host : null;
  return host && host.composer && typeof host.composer.append === 'function'
    ? host.composer.append.bind(host.composer)
    : null;
}

/** 面板自己跑一轮 Agent 的通道；宿主没给 agent:run 就返回 null。 */
export function agentApi() {
  const agent = hostApi() ? hostApi().agent : null;
  return agent && typeof agent.run === 'function' ? agent : null;
}

/* ── 浮动卡片 ─────────────────────────────────────── */

function esc(text) {
  return String(text === null || text === undefined ? '' : text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

let cardState = null;

function cardEl() {
  if (typeof document === 'undefined') return null;
  let el = document.getElementById('ask');
  if (!el) {
    el = document.createElement('div');
    el.id = 'ask';
    el.className = 'ask';
    el.hidden = true;
    document.body.appendChild(el);
  }
  return el;
}

function installCardListener() {
  if (typeof document === 'undefined') return;
  if (document.__stationAskListener) return;
  document.__stationAskListener = true;
  document.addEventListener('click', async (event) => {
    const el = cardEl();
    if (!el || el.hidden || !cardState) return;
    const btn = event.target && event.target.closest ? event.target.closest('[data-ask-action], [data-ask-close]') : null;
    if (!btn || !el.contains(btn)) return;
    if (btn.hasAttribute('data-ask-close')) { hideCard(); return; }
    // 先把状态抓住：收起卡片会把 cardState 清掉，授权动作就再也发不出去了。
    const state = cardState;
    const index = Number(btn.dataset.askAction);
    const action = state.actions[index];
    if (!action) return;
    // keep 的动作自己决定何时收起（授权卡片要等决定发出去再换内容）。
    if (!action.keep) hideCard();
    if (state.onAction) {
      try { await state.onAction(action.value, action); } catch { /* 动作失败也不该把面板带崩 */ }
    }
  });
}

/** 弹出一张卡片：标题 + 正文 + 最多两个动作。 */
export function showCard(options) {
  const opts = options || {};
  const el = cardEl();
  if (!el) return;
  installCardListener();
  cardState = {
    actions: opts.actions || [],
    onAction: opts.onAction || null,
  };
  el.hidden = false;
  el.className = `ask ${opts.tone || ''}`.trim();
  renderCard(opts.title || 'Bunny', opts.body || '', cardState.actions);
}

/** 只换卡片内容，不换动作。 */
export function updateCard(options) {
  const opts = options || {};
  const el = cardEl();
  if (!el || !cardState) return;
  // 用 in 判断，这样「显式传 null」也能把旧动作清掉。
  if ('actions' in opts) cardState.actions = opts.actions || [];
  if ('onAction' in opts) cardState.onAction = opts.onAction || null;
  renderCard(opts.title || 'Bunny', opts.body === undefined ? '' : opts.body, cardState.actions);
}

function renderCard(title, body, actions) {
  const el = cardEl();
  if (!el) return;
  const buttons = (actions || []).map((action, index) => (
    `<button type="button" class="act-btn" data-ask-action="${index}">${esc(action.label)}</button>`
  )).join('');
  el.innerHTML = `
    <div class="ask-head"><b>${esc(title)}</b><button type="button" class="ask-x" data-ask-close aria-label="关闭">×</button></div>
    <div class="ask-body">${body}</div>
    ${buttons ? `<div class="ask-actions">${buttons}</div>` : ''}
  `;
}

/** 收起卡片。 */
export function hideCard() {
  const el = cardEl();
  if (el) el.hidden = true;
  cardState = null;
}

/* ── 三条路 ───────────────────────────────────────── */

/**
 * 把一句话交给 Bunny。
 * 返回 { mode }：composer（放进输入框）/ agent（面板里跑了一轮）/ copy（摆出来让人复制）/ stopped / failed。
 */
export async function askBunny(text, options) {
  const opts = options || {};
  const toast = typeof opts.toast === 'function' ? opts.toast : null;
  const copy = typeof opts.copy === 'function' ? opts.copy : null;
  const onDone = typeof opts.onDone === 'function' ? opts.onDone : null;
  const source = String(text || '').trim();
  if (!source) return { mode: 'stopped' };

  const append = composerAppend();
  let composerError = null;
  if (append) {
    try {
      await append(source);
      if (toast) toast('已经放进对话框，你确认后发给 Bunny');
      return { mode: 'composer' };
    } catch (error) {
      if (error && error.code === 'USER_CANCELLED') {
        if (toast) toast('你取消了');
        return { mode: 'stopped' };
      }
      composerError = error;
    }
  }

  const agent = agentApi();
  const route = pickRoute({ hasComposer: Boolean(append), hasAgent: Boolean(agent), composerError });
  if (route === 'stop') {
    if (toast) toast('没放进去：' + describeHostError(composerError));
    return { mode: 'failed', error: composerError };
  }
  if (route === 'agent') {
    return runAgent(agent, source, { toast, copy, onDone, title: opts.title || 'Bunny 正在处理' });
  }
  // 最后一条路：把话摆出来，让人自己复制。
  showCopyCard(source, composerError ? describeHostError(composerError) : '宿主没有把对话接上', copy);
  if (toast) toast('这句话得你自己发给 Bunny，指令已经摆出来了');
  return { mode: 'copy' };
}

/** 摆出这句话，附带一个复制按钮。 */
export function showCopyCard(text, reason, copy) {
  const body = `<p class="ask-note">${esc(reason || '')}</p><pre class="ask-reply">${esc(text)}</pre>`;
  showCard({
    title: '这句话请你自己发给 Bunny',
    body,
    actions: [{ label: '复制这句话', value: 'copy' }],
    onAction: async () => { if (copy) await copy(text); },
  });
}

/**
 * 面板里直接跑一轮 Agent。
 * Bunny 要用工具时弹出授权卡片，人点「允许这一次」才放行；只放行这一次，不改人的规则。
 */
async function runAgent(agent, text, options) {
  const opts = options || {};
  const toast = typeof opts.toast === 'function' ? opts.toast : null;
  const copy = typeof opts.copy === 'function' ? opts.copy : null;
  const onDone = typeof opts.onDone === 'function' ? opts.onDone : null;
  const title = opts.title || 'Bunny 正在处理';
  // 状态、回复、按钮都在这一个对象里：每次重画都从它渲染，
  // 免得后到的文本把「允许这一次」按钮冲掉。
  const view = { status: '正在挑一个可用的模型…', reply: '', actions: [], onAction: null };

  /**
   * Agent 这条路走不通（模型限流、会话起不来、轮次失败）时，不能把人晾在这儿：
   * 立刻退到下一条路 —— 把话摆出来，让人自己发。面板的承诺是「总能送到」，
   * 不是「总能自己送到」。
   */
  const fallBackToCopy = (reason, error) => {
    showCopyCard(text, `Bunny 没跑成：${reason}`, copy);
    if (toast) toast('Bunny 没跑成，这句话已经摆出来了，复制到任意对话里发');
    return { mode: 'copy', error: error || null, reason };
  };

  const paint = () => {
    const body = [
      view.status ? `<p class="ask-note">${esc(view.status)}</p>` : '',
      view.reply ? `<pre class="ask-reply">${esc(view.reply)}</pre>` : '',
    ].join('');
    updateCard({ title, body, actions: view.actions, onAction: view.onAction });
  };

  showCard({ title, body: `<p class="ask-note">${esc(view.status)}</p>` });

  const askPermission = (event) => {
    view.status = `Bunny 要调用 ${event.toolName || '一个工具'}${event.reason ? '：' + event.reason : ''}`;
    view.reply = '';
    view.actions = [
      { label: '允许这一次', value: 'allow', keep: true },
      { label: '拒绝', value: 'deny', keep: true },
    ];
    view.onAction = async (value) => {
      try {
        await agent.reply({
          sessionId: event.sessionId,
          requestId: event.requestId,
          decision: value === 'allow' ? 'allowOnce' : 'deny',
        });
      } catch { /* 这次请求已经不在了，轮次自己会往下走 */ }
      view.status = value === 'allow' ? '已经放行，Bunny 继续…' : '拒绝了这次调用，Bunny 会绕开它';
      view.actions = [];
      view.onAction = null;
      paint();
    };
    paint();
  };

  // 模型目录拿不到不算失败：退化成「不指定模型」，宿主用它的默认值。
  let models = null;
  try {
    if (typeof agent.models === 'function') models = await agent.models();
  } catch { models = null; }

  const planned = modelCandidates(models, opts.remembered);
  const attempts = planned.length ? planned : [null];
  let lastResult = null;

  for (let index = 0; index < attempts.length; index += 1) {
    const model = attempts[index];
    // 换一个模型就是新的一轮：把上一轮残留的文本和按钮清干净，别让两轮混在一起。
    view.reply = '';
    view.actions = [];
    view.onAction = null;
    view.status = attempts.length > 1
      ? `第 ${index + 1}/${attempts.length} 个模型（${labelOf(model, models)}）正在跑…`
      : '已经把这句交给 Bunny，他正在处理…';
    paint();

    let result;
    try {
      const selection = selectionOf(model);
      result = await agent.run(selection ? { text, model: selection } : { text }, {
        onEvent: (event) => {
          if (!event || !event.type) return;
          if (event.type === 'text.delta') {
            view.reply += event.text || '';
            paint();
            return;
          }
          if (event.type === 'tool.started') {
            view.status = `Bunny 正在用 ${event.name || '一个工具'}…`;
            paint();
            return;
          }
          if (event.type === 'permission.requested') askPermission(event);
        },
      });
    } catch (error) {
      // 宿主明确拒绝了这一轮（没权限、太忙、取消）：换模型解决不了，直接退。
      return fallBackToCopy(describeHostError(error), error);
    }

    if (result && result.pendingQuestion) {
      view.status = 'Bunny 有问题要问你，面板答不了；请到对话里回答它。';
      view.reply = '';
      view.actions = [];
      paint();
      if (toast) toast('Bunny 有问题要问你，请到对话里回答');
      return { mode: 'agent', status: 'pending_question', sessionId: result.sessionId };
    }

    // 这一轮没跑成：多半是这条 provider 没有额度了，换下一个模型再试。
    if (result && result.status === 'error') {
      lastResult = result;
      continue;
    }

    if (model && typeof opts.remember === 'function') {
      try { opts.remember(selectionOf(model)); } catch { /* 记不住也不影响这一次 */ }
    }

    view.status = 'Bunny 处理完了：';
    view.reply = (result && result.text) || view.reply;
    const sessionId = result && result.sessionId;
    const canOpen = Boolean(sessionId) && typeof agent.open === 'function';
    view.actions = canOpen
      ? [{ label: '在侧栏打开这次对话', value: 'open' }, { label: '知道了', value: 'ok' }]
      : [{ label: '知道了', value: 'ok' }];
    view.onAction = canOpen
      ? async (value) => {
        if (value !== 'open') return;
        try { await agent.open(sessionId); } catch (error) { if (toast) toast('打不开这次对话：' + describeHostError(error)); }
      }
      : null;
    paint();
    if (toast) toast('Bunny 处理完了');
    if (onDone) onDone(result);
    return { mode: 'agent', status: (result && result.status) || 'done', sessionId, text: view.reply, model: model || null };
  }

  const reason = attempts.length > 1
    ? `${describeHostError(lastResult && lastResult.error)}（换了 ${attempts.length} 个模型都不行）`
    : describeHostError(lastResult && lastResult.error);
  return fallBackToCopy(reason, (lastResult && lastResult.error) || null);
}
