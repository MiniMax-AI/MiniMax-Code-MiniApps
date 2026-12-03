// 遮挡守卫：只识别「讲解录制及分发」引导弹窗，命中才点一次确认。
//
// 只做两件事：
//   1. 判定某个模态是不是「讲解录制及分发」引导弹窗（AND 两步：关键词命中 + 安全确认按钮存在）；
//   2. 命中就点一次确认按钮，随后进入冷却，绝不重复点、绝不点危险按钮。
//
// 为什么不点别的：
//   - 未识别模态（发红包投放、作废确认、商品编辑、直播总结）一律不点——
//     那些模态的按钮是业务决策，替用户点等于替他做决定。
//   - 「取消 / 关闭 / 去开启 / 去设置 / 不确定 / 删除」属于危险或拒绝语义，
//     即使文案里含「确定」也绝不点（「不确定」包含「确定」，「确定删除」是破坏性操作）。
//   - 确认按钮用「整串相等」判定，不用 includes。

/** 抖音中控台「讲解录制及分发」引导模态的选择器 */
export const OBSTACLE_SELECTORS = Object.freeze({
  RECORDING_GUIDE: Object.freeze({
    key: 'recording-guide',
    container: 'div.auxo-modal-content',
    text: 'div.auxo-modal-title, div.auxo-modal-body',
    confirm: Object.freeze([
      '.auxo-modal-confirm-btns button.auxo-btn-primary',
      'button.auxo-btn-primary:has-text("确定")',
      'button.auxo-btn-primary:has-text("我知道了")',
    ]),
    titleIncludes: Object.freeze(['讲解录制', '录制及分发', '讲解录制及分发']),
  }),
});

/** 默认判定关键词 */
export const DEFAULT_OBSTACLE_KEYWORDS = Object.freeze({
  titleIncludes: Object.freeze(['讲解录制', '录制及分发', '讲解录制及分发']),
  confirmTexts: Object.freeze(['确定', '我知道了']),
  dangerTexts: Object.freeze(['取消', '关闭', 'danger', '去开启', '去设置', '不确定', '删除']),
});

/** 单轮清理最长等待：未命中立即返回，不因模态迟迟不出现卡住轮询 */
export const ROUND_TIMEOUT_MS = 1500;
/** 轮询间隔（由调用方驱动） */
export const OBSTACLE_POLL_INTERVAL_MS = 2000;
/** 同一模态关闭后的冷却：避免下一轮把同一次误判成新的一次而重复点击 */
export const RECENT_DISMISS_COOLDOWN_MS = 5000;

const normalize = (text) => (text ?? '').trim().toLocaleLowerCase();

function includesAny(text, phrases) {
  const t = normalize(text);
  return (phrases || []).some((phrase) => {
    const n = normalize(phrase);
    return n.length > 0 && t.includes(n);
  });
}

// 确认按钮必须整串相等：includes 会把「不确定」判成「确定」、「确定删除」判成「确定」
function equalsAny(text, phrases) {
  const n = normalize(text);
  if (n.length === 0) return false;
  return (phrases || []).some((phrase) => normalize(phrase) === n);
}

/**
 * 判定模态是否为目标引导弹窗，并给出唯一可点按钮文案。
 * @returns {{isTarget: boolean, button: string|null}}
 */
export function matchObstacle(title, body, buttonTexts, keywords = DEFAULT_OBSTACLE_KEYWORDS) {
  const isTarget =
    includesAny(title, keywords.titleIncludes) || includesAny(body, keywords.titleIncludes);
  // 身份未确认：一律不点，避免误伤红包投放 / 作废 / 商品编辑等业务弹窗
  if (!isTarget) return { isTarget: false, button: null };
  const safe = (buttonTexts || []).find((text) => {
    const n = normalize(text);
    if (includesAny(n, keywords.dangerTexts)) return false; // 黑名单优先
    return equalsAny(n, keywords.confirmTexts);
  });
  return { isTarget: true, button: safe ?? null };
}

const truncate = (text, max = 30) => (text.length > max ? text.slice(0, max) + '…' : text);

// 页面对象 -> guard：同一页面复用同一份去重状态
const guards = new WeakMap();

async function withTimeout(task, timeoutMs, onTimeout) {
  let timer;
  try {
    return await Promise.race([
      task,
      new Promise((resolve) => {
        timer = setTimeout(() => { onTimeout(); resolve('none'); }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * 创建（或复用）页面对应的遮罩守卫。
 *
 * 去重三件套：
 *   - 单飞（inFlight）：上一轮真正结束前不放新一轮进来，超时只标记取消、不清标记；
 *   - 冷却（recentDismissed）：同一 key 关闭后 5 秒内不再点；
 *   - forceDismiss 与轮询共用同一入口，因此两者之间也互相去重。
 */
export function createObstacleGuard(page, handlers, options = {}) {
  const existing = guards.get(page);
  if (existing) return existing;

  const roundTimeoutMs = options.roundTimeoutMs ?? ROUND_TIMEOUT_MS;
  const logger = options.logger || { debug() {}, warn() {}, info() {} };
  let inFlight = false;
  const recentDismissed = new Map();
  let pollTimer;
  let lastUnknownText = '';
  let lastUnknownAt = 0;

  const isDead = (target) => !target || (typeof target.isClosed === 'function' && target.isClosed());

  async function dismissOne(target, descriptor, token) {
    // token.cancelled 由超时置位，signal 让底层 Playwright 调用真正中止
    const aborted = () => token.cancelled || Boolean(token.signal && token.signal.aborted);
    if (aborted() || isDead(target)) return 'none';

    const containers = await target.$$(descriptor.container).catch(() => []);
    if (aborted() || isDead(target)) return 'none';
    if (!containers || containers.length === 0) return 'none';

    for (const container of containers) {
      // 身份确认：只读容器内标题/正文
      const textNodes = await container.$$(descriptor.text).catch(() => []);
      let modalText = '';
      for (const node of textNodes) {
        const text = (await node.textContent().catch(() => ''))?.trim();
        if (text) modalText = modalText ? modalText + ' ' + text : text;
      }
      // 超时悬挂时可能在读文本期间才返回：此后任何异步边界都不许继续点击
      if (aborted() || isDead(target)) return 'none';

      const keywords = {
        titleIncludes: descriptor.titleIncludes,
        confirmTexts: DEFAULT_OBSTACLE_KEYWORDS.confirmTexts,
        dangerTexts: DEFAULT_OBSTACLE_KEYWORDS.dangerTexts,
      };
      if (!matchObstacle(modalText, '', [], keywords).isTarget) {
        // 非目标模态常驻时每轮都会命中：同文本 5 分钟内只 warn 一次，其余降为 debug
        const now = Date.now();
        if (modalText !== lastUnknownText || now - lastUnknownAt > 5 * 60 * 1000) {
          lastUnknownText = modalText;
          lastUnknownAt = now;
          logger.warn('[遮罩拦截] 未识别的模态，不点击：' + truncate(modalText));
        } else {
          logger.debug('[遮罩拦截] 未识别的模态，不点击：' + truncate(modalText));
        }
        continue;
      }

      // 在已确认的目标容器内收集候选按钮
      const handles = [];
      const texts = [];
      for (const selector of descriptor.confirm) {
        const handle = await container.$(selector).catch(() => null);
        if (handle) {
          handles.push(handle);
          texts.push(((await handle.textContent().catch(() => '')) || '').trim());
        }
      }
      const button = matchObstacle(modalText, '', texts, keywords).button;
      if (!button) {
        logger.warn('[遮罩拦截] 目标模态无安全确认按钮，不点击：' + truncate(modalText));
        continue;
      }

      const index = texts.findIndex((text) => text.trim() === button.trim());
      const handle = handles[index];
      const visible = handle && (typeof handle.isVisible !== 'function' ? true : await handle.isVisible().catch(() => false));
      if (!handle || !visible) {
        logger.warn('[遮罩拦截] 确认按钮不可见，跳过：' + truncate(modalText));
        continue;
      }
      // 点击前最后一次校验：超时取消或页面已关，绝不发迟到点击
      if (aborted() || isDead(target)) return 'none';

      // 点击前先写冷却：慢点击触发超时并提前释放 inFlight 时，防止下一轮重入对同一弹窗重复点击
      recentDismissed.set(descriptor.key, Date.now());
      await handle.dispatchEvent('click');
      logger.info('[遮罩拦截] 已关闭 ' + truncate(modalText || descriptor.key));
      return 'dismissed';
    }
    return 'none';
  }

  async function dismiss(target, descriptor) {
    // 上一轮（含已超时但仍悬挂的轮次）没真正结束前，新调用直接 none
    if (inFlight) return 'none';
    inFlight = true;
    const controller = new AbortController();
    const token = { cancelled: false, signal: controller.signal };
    const list = descriptor ? [descriptor] : handlers;

    const runRound = async () => {
      for (const item of list) {
        if (token.cancelled || controller.signal.aborted || isDead(target)) return 'none';
        const lastAt = recentDismissed.get(item.key);
        if (lastAt !== undefined && Date.now() - lastAt < RECENT_DISMISS_COOLDOWN_MS) continue;
        const result = await dismissOne(target, item, token);
        if (result === 'dismissed') return result;
      }
      return 'none';
    };

    const task = runRound();
    const release = () => { inFlight = false; };
    let timedOut = false;
    try {
      const result = await withTimeout(task, roundTimeoutMs, () => {
        timedOut = true;
        token.cancelled = true;
        // 真正中止底层操作：只放弃等待会让悬挂任务继续在页面上点，
        // 而 inFlight 一直被占着，后续轮询全部跳过（遮挡守卫「假死」）。
        try { controller.abort(); } catch {}
      });
      release();
      if (timedOut) {
        // 迟到的结果不再触发点击（dismissOne 每个异步边界都检查过 aborted）
        task.then(() => {}, () => {});
      }
      return result;
    } catch (e) {
      release();
      throw e;
    }
  }

  const guard = {
    dismiss,
    // forceDismiss 与轮询共用入口：冷却期内或正在处理时同样拿到 none，绝不重复点击
    forceDismiss: dismiss,
    reset() { recentDismissed.clear(); },
    stop() {
      if (pollTimer) { clearInterval(pollTimer); pollTimer = undefined; }
    },
    // 只读探测：供回归断言"有任务时真在轮询、无任务时真已停"
    isPolling() { return Boolean(pollTimer); },
    startPolling(getPage) {
      if (pollTimer) return; // 重复调用不叠加定时器
      pollTimer = setInterval(() => {
        const target = getPage();
        if (target && !isDead(target)) {
          void dismiss(target).catch((e) => logger.warn('遮罩轮询异常：' + (e?.message || String(e))));
        }
      }, OBSTACLE_POLL_INTERVAL_MS);
      pollTimer.unref?.();
    },
  };
  guards.set(page, guard);
  return guard;
}

/** 仅供回归：清掉某页面的 guard 缓存，模拟页面重建 */
export function forgetObstacleGuard(page) { guards.delete(page); }
