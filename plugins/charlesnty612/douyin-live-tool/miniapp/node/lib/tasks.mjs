// 任务调度：定时循环、可中断重试、连续失败熔断、商品轮播计划
import { ok, fail, isOk, isFail, isAbort } from './result.mjs';

// 连续失败熔断（默认阈值 5）
export function createBreaker(threshold = 5) {
  let failures = 0;
  return {
    reset() { failures = 0; },
    success() { failures = 0; },
    failure() { failures++; return { tripped: failures >= threshold, failures }; },
    get count() { return failures; },
  };
}

// 可中断 sleep
export const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(new DOMException('已取消', 'AbortError'));
  const onAbort = () => { clearTimeout(timer); reject(new DOMException('已取消', 'AbortError')); };
  const timer = setTimeout(() => { signal?.removeEventListener?.('abort', onAbort); resolve(); }, ms);
  signal?.addEventListener?.('abort', onAbort, { once: true });
});

// runWithRetry：maxRetries 3、delay 1000，可中断
export async function runWithRetry(fn, { maxRetries = 3, retryDelay = 1000, signal, onRetryError, logger, shouldRetry } = {}) {
  let attempt = 0, last;
  while (attempt <= maxRetries) {
    if (signal?.aborted) return fail(new DOMException('已取消', 'AbortError'));
    try {
      const r = await fn(attempt);
      if (isOk(r)) return r;
      last = r;
    } catch (e) {
      last = fail(e);
    }
    if (isAbort(last.error)) return fail(new DOMException('已取消', 'AbortError'));
    // 调用方可声明「这类失败不许重试」：发送结果未确认就是这类——重试等于可能重复对外发言
    if (typeof shouldRetry === 'function' && !shouldRetry(last.error)) return last;
    if (attempt < maxRetries) {
      try { onRetryError?.(last.error, attempt); } catch {}
      logger?.warn?.(`第 ${attempt + 1} 次失败，${retryDelay}ms 后重试：${last.error?.message || last.error}`);
      try { await sleep(retryDelay, signal); } catch { return fail(new DOMException('已取消', 'AbortError')); }
    }
    attempt++;
  }
  return last;
}

// 商品轮播计划：把用户配置规范成可执行的队列项
export function buildQueue(config) {
  const ids = Array.isArray(config.goodsItems) && config.goodsItems.length > 0
    ? config.goodsItems.map(g => ({ id: g.id, name: g.name, displayMs: g.displayMs, gapMs: g.gapMs }))
    : (config.goodsSequences || []).map(id => ({ id, name: undefined, displayMs: config.displayMs, gapMs: config.gapMs }));
  return ids.filter(g => Number.isInteger(g.id) && g.id > 0).map(g => ({
    ...g,
    displayMs: Number.isFinite(g.displayMs) && g.displayMs > 0 ? g.displayMs : (Number.isFinite(config.displayMs) && config.displayMs > 0 ? config.displayMs : 3000),
    // 空档允许 0（界面明确写「空档可设 0」）：只有缺失/负数才回落 500
    gapMs: Number.isFinite(g.gapMs) && g.gapMs >= 0 ? g.gapMs : (Number.isFinite(config.gapMs) && config.gapMs >= 0 ? config.gapMs : 500),
  }));
}
export const FALLBACK_GAP_MS = 500;
export function selectNext(mode, queue, index) {
  if (!queue.length) return null;
  let i;
  if (mode === 'single') i = 0;
  else if (mode === 'random') i = Math.floor(Math.random() * queue.length);
  else i = (index + 1) % queue.length;
  return { index: i, item: queue[i] };
}

// 停止时等待在途执行的默认上限：超过就如实上报「在途未收尾」，绝不假装停干净
export const STOP_IDLE_TIMEOUT_MS = 15000;

// 定时循环任务：setTimeout 链 + AbortController + 熔断
// 停止的真实结果（stopped / already-stopped / not-found / stop-failed）：
//   1) 先 abort 当前 signal；2) 有界等待在途 execute 真正结束（whenIdle）；
//   3) 再执行 onStop 清理（取消讲解等），保证清理与在途点击不并发操作同一页面；
//   4) 清理失败的 reason 记入 stopCleanupFailed 并随事件上报，不静默吞掉。
export function createIntervalTask({ execute, getConfig, taskName, onEvent, onStop, logger }) {
  const breaker = createBreaker();
  let running = false, timer = null, controller = null, lastError = null;
  let inFlight = null;              // 正在执行的 execute（Promise 或 null）
  let stopCleanupFailed = null;
  let suspended = false;            // 暂停（点名/跳转期间不启动新一轮，避免与抢占页面锁）
  let generation = 0;               // 代次：updateConfig/resume 起新轮前先作废在途调度
  const clear = () => { if (timer) { clearTimeout(timer); timer = null; } };

  // 有界等待在途执行收尾：true=确实空了，false=超时（调用方必须如实上报，不能当成已停）
  const whenIdle = async (timeoutMs = STOP_IDLE_TIMEOUT_MS) => {
    if (!inFlight) return true;
    const wait = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : STOP_IDLE_TIMEOUT_MS;
    let t = null;
    const timeout = new Promise((resolve) => { t = setTimeout(() => resolve(false), wait); t.unref?.(); });
    try {
      return await Promise.race([inFlight.then(() => true, () => true), timeout]);
    } finally { if (t) clearTimeout(t); }
  };

  // waitIdle=false 只用于「从本轮 tick 内部因熔断/未确认停止」：此时等待自己结束必然自锁，
  // 而本轮之外没有任何在途执行，清理可以立即进行。
  // 并发停机的重入防护：缓存本次 stopPromise，第二次调用等它结束而非提前返回。
  let stopPromise = null;
  const stopOnce = async ({ waitIdle = true, reason = 'manual', error = null } = {}) => {
    if (!running) return { stopped: false, alreadyStopped: true, idle: true, stopCleanupFailed };
    if (stopPromise) return stopPromise;
    running = false;
    suspended = false; // 停机后重启不假死（suspend 的残留不得带到下一轮）
    generation += 1;   // 作废在途调度
    clear();
    const aborted = controller;
    if (aborted) { try { aborted.abort(); } catch {} }
    stopPromise = (async () => {
      // 先等在途 tick 收尾（有界），再清理：避免 onStop 与在途点击并发操作同一页面
      const idle = waitIdle ? await whenIdle() : true;
      controller = null;
      stopCleanupFailed = null;
      try {
        await onStop?.();
      } catch (e) {
        stopCleanupFailed = e?.message || String(e);
        logger?.warn?.(taskName + ' 停止清理失败：' + stopCleanupFailed);
      }
      // 只在这里发一次 stopped，且 reason 由调用方决定（manual/error/unconfirmed）。
      onEvent?.({ type: 'stopped', taskName, reason, error, stopCleanupFailed });
      return { stopped: true, alreadyStopped: false, idle, stopCleanupFailed };
    })();
    try { return await stopPromise; } finally { stopPromise = null; }
  };
  const stop = (opts) => stopOnce({ waitIdle: true, ...(opts || {}) });
  const start = () => {
    if (running) return;
    running = true; breaker.reset(); lastError = null; stopCleanupFailed = null;
    suspended = false; stopPromise = null; generation += 1;
    onEvent?.({ type: 'running', taskName });
    tick();
  };
  const tick = async () => {
    if (!running || suspended) return;
    const myGeneration = generation;
    clear();
    if (controller) controller.abort();
    controller = new AbortController();
    const signal = controller.signal;
    const cfg = getConfig();
    const interval = Number.isFinite(cfg.scheduler?.interval) && cfg.scheduler.interval > 0 ? cfg.scheduler.interval : 1000;
    // inFlight 覆盖整轮（含收尾与下一次调度判断），stop() 的 whenIdle 才等到「这一轮真的结束」
    let finish;
    const round = new Promise((resolve) => { finish = resolve; });
    inFlight = round;
    try {
      const r = await execute(signal, cfg);
      if (isOk(r)) { breaker.success(); }
      else if (!signal.aborted && !isAbort(r.error)) {
        lastError = r.error?.message || String(r.error);
        const s = breaker.failure();
        if (s.tripped) {
          logger?.error?.(`${taskName} 连续失败 ${s.failures} 次，已熔断停机`);
          // stopOnce 已发唯一一次 stopped（reason=error），不再重复发射矛盾事件
          await stopOnce({ waitIdle: false, reason: 'error', error: lastError });
          return;
        }
      }
    } catch (e) {
      if (signal.aborted) return;
      lastError = e?.message || String(e);
      const s = breaker.failure();
      if (s.tripped) { await stopOnce({ waitIdle: false, reason: 'error', error: lastError }); return; }
    } finally {
      finish();
      if (inFlight === round) inFlight = null;
    }
    if (running && !signal.aborted && generation === myGeneration) timer = setTimeout(tick, interval);
  };
  // updateConfig/resume 起新轮前先作废在途调度并等旧 inFlight 结束，
  // 再核对代次才起新 tick——保证同一时刻最多一轮在途，stop 不会提前放行。
  const scheduleFreshTick = () => {
    generation += 1;
    const gen = generation;
    clear();
    controller?.abort?.();
    controller = null;
    whenIdle().then(() => { if (running && !suspended && generation === gen) tick(); });
  };
  const updateConfig = () => { if (running && !suspended) scheduleFreshTick(); };
  // 暂停/恢复：点名要在「轮播完全停下」之后再抢页面锁，
  // 否则 updateConfig 会立刻起一轮新 tick 和点名抢同一把锁，可能多点一次讲解。
  const suspend = () => {
    if (!running) return false;
    suspended = true;
    clear();
    if (controller) { try { controller.abort(); } catch {} }
    controller = null;
    return true;
  };
  const resume = () => {
    if (!running || !suspended) return;
    suspended = false;
    scheduleFreshTick();
  };
  return {
    start, stop, updateConfig, whenIdle, suspend, resume,
    isRunning: () => running,
    isSuspended: () => suspended,
    get lastError() { return lastError; },
    get failures() { return breaker.count; },
    get stopCleanupFailed() { return stopCleanupFailed; },
  };
}

// 话术准备：变量替换 + 随机空格 + 50 字校验
// 只接受「对象 + 字符串 content」：null / 数字 / 对象都会在发送时变成 "null"、"[object Object]"，
// 必须在入口就过滤掉，而不是让它们跑到执行期再炸。
export function prepareMessages(config) {
  const raw = Array.isArray(config?.messages) ? config.messages : [];
  const messages = raw.filter(m => m && typeof m === 'object' && typeof m.content === 'string' && m.content.trim());
  if (!messages.length) return fail(new Error('必须提供至少一条消息'));
  if (!config.unlimitedLength) {
    const bad = messages.findIndex(m => maxLen(m.content) > 50);
    if (bad >= 0) return fail(new Error(`第 ${bad + 1} 条消息字数超出 50 字`));
  }
  return ok(messages);
}
function maxLen(msg) {
  const s = typeof msg === 'string' ? msg : String(msg ?? '');
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '{') {
      const j = s.indexOf('}', i + 1);
      if (j < 0) { n += s.length - i; break; }
      // 变体里最长的那个才算真实长度（渲染后可能取到它）
      n += Math.max(...s.slice(i + 1, j).split('/').map(v => v.length));
      i = j;
    } else n++;
  }
  return n;
}
export function renderMessage(content, extraSpaces) {
  let out = String(content ?? '').replace(/\{([^{}]+)\}/g, (_, alt) => { const arr = alt.split('/'); return arr[Math.floor(Math.random() * arr.length)]; });
  // Array.from 按 Unicode 码点拆分，split('') 会劈断 Emoji 代理对导致乱码。
  if (extraSpaces) out = Array.from(out).map(c => c + (Math.random() < 0.25 ? ' ' : '')).join('');
  return out;
}
// 发言长度硬上限：渲染后（变体替换 + 随机空格）超过它就跳过，不发出去被平台截断/拒绝
export const RENDERED_MESSAGE_MAX = 55;
export function nextIndex(config, prev) {
  const msgs = Array.isArray(config?.messages) ? config.messages : [];
  if (!msgs.length) return 0;
  if (!config.random) return (prev + 1) % msgs.length;
  if (msgs.length <= 1) return 0;
  // 首次（prev=-1）必须能随机到第 0 条：旧实现返回值恒为 1..n-1
  if (!Number.isInteger(prev) || prev < 0) return Math.floor(Math.random() * msgs.length);
  let i = Math.floor(Math.random() * (msgs.length - 1));
  return i < prev ? i : i + 1;
}
