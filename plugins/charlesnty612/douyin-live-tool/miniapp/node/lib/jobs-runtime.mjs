// 长驻任务基座：把分散在 tasks.mjs / domain.mjs 的定时循环、可中断等待、
// 可中断重试、连续失败熔断与有界计时收在一处。纯搬迁：函数体逐字保留，
// 仅把计时助手的定时器句柄改走 clock 端口（默认真实定时器，行为不变）。
// 业务差异（队列、话术、页面动作）留在能力层，本基座不做业务判断。
import { ok, fail, isOk, isAbort, Abort } from './result.mjs';
import { createClock } from './ports/clock.mjs';
import { createEvents } from './ports/events.mjs';

const defaultClock = createClock();

// ---- 以下自 tasks.mjs 原样搬迁 ----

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

// ---- 以下自 domain.mjs 原样搬迁；计时走 clock 端口，默认真实定时器 ----

// 可中断等待：红包投放里的每个 1.5s 间隔都要能被「取消」打断，否则用户点取消后仍会继续点确定
export const abortableDelay = (ms, signal, clock = defaultClock) => new Promise((resolve) => {
  if (signal?.aborted) return resolve(fail(Abort()));
  const timer = clock.setTimer(() => resolve(ok(true)), ms);
  signal?.addEventListener?.('abort', () => { clock.clearTimer(timer); resolve(fail(Abort())); }, { once: true });
});

// 有界 Result：超时返回明确失败，而不是让「取消讲解」把停止流程拖住
export function withTimeoutResult(promise, ms, message, clock = defaultClock) {
  return new Promise((resolve) => {
    const timer = clock.setTimer(() => resolve(fail(new Error(message || '操作超时'))), ms);
    Promise.resolve(promise).then(
      (v) => { clock.clearTimer(timer); resolve(v); },
      (e) => { clock.clearTimer(timer); resolve(fail(e)); },
    );
  });
}

// 工厂：注入 clock/events 得到同一套基座（step 1 未注入，保持原行为）。
export function createJobsRuntime({ clock = defaultClock, events = createEvents(), logger } = {}) {
  return {
    clock, events, logger,
    createBreaker, sleep, runWithRetry, STOP_IDLE_TIMEOUT_MS, createIntervalTask,
    abortableDelay: (ms, signal) => abortableDelay(ms, signal, clock),
    withTimeoutResult: (p, ms, m) => withTimeoutResult(p, ms, m, clock),
  };
}
