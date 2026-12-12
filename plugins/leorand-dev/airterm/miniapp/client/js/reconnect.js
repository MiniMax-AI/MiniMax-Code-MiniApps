/**
 * Exponential-backoff reconnect controller.
 *
 * One instance per session. A dropped SSH/RDP session waits, retries, and
 * reports every state change so the UI can show "重连中（第 n 次，x 秒后）" and
 * offer a cancel button. Each instance only touches its own session, so a
 * reconnect never disturbs the other tabs.
 */

const DEFAULTS = {
  // 1s, 2s, 4s, 8s, 16s, then 30s cap.
  baseDelayMs: 1000,
  factor: 2,
  maxDelayMs: 30_000,
  maxAttempts: 6,
  // A session that stayed up this long resets the attempt counter.
  stableAfterMs: 10_000,
};

export function createReconnectController({ attempt, onState, options = {} }) {
  const config = { ...DEFAULTS, ...options };
  let timer = null;
  let attempts = 0;
  let cancelled = false;
  let running = false;
  let connectedAt = 0;

  function clear() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function emit(state, extra = {}) {
    onState?.({ state, attempts, ...extra });
  }

  function schedule() {
    if (cancelled) return;
    if (attempts >= config.maxAttempts) {
      running = false;
      emit('gaveup', { message: '自动重连已停止（尝试 ' + attempts + ' 次仍失败）' });
      return;
    }
    attempts += 1;
    const delay = Math.min(config.maxDelayMs, config.baseDelayMs * Math.pow(config.factor, attempts - 1));
    emit('waiting', { delay, nextAttemptInMs: delay });
    timer = setTimeout(async () => {
      timer = null;
      if (cancelled) return;
      emit('connecting');
      try {
        await attempt({ attempt: attempts });
        connectedAt = Date.now();
      } catch (error) {
        if (cancelled) return;
        // Report the failure, then back off again.
        emit('failed', { message: error?.message ?? String(error) });
        schedule();
      }
    }, delay);
  }

  return {
    /** Start retrying after an unexpected disconnect. */
    start() {
      if (running) return;
      cancelled = false;
      running = true;
      attempts = 0;
      schedule();
    },

    /** The tunnel came back: stop retrying. */
    connected() {
      running = false;
      clear();
      const stable = connectedAt > 0;
      connectedAt = 0;
      if (stable) attempts = 0;
      emit('connected');
    },

    /** The session was deliberately closed: stop and stay silent. */
    cancel(reason = '已取消自动重连') {
      cancelled = true;
      running = false;
      clear();
      emit('cancelled', { message: reason });
    },

    get isRunning() {
      return running;
    },

    get attemptCount() {
      return attempts;
    },
  };
}

export { DEFAULTS as RECONNECT_DEFAULTS };
