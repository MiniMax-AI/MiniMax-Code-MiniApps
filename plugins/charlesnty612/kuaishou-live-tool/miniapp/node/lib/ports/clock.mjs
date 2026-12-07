// 时钟端口：把「现在几点」与「定时器句柄」收在一处。
// 生产用真实定时器（与 domain 原来的 rotationTimers 同形），测试注入假时钟即可逐拍驱动。
// 这里不引入任何新的调度语义：setTimer / clearTimer 一一对应宿主的实现。

export function createClock({ now = () => Date.now(), timers = null } = {}) {
  const impl = timers && typeof timers.setTimeout === 'function'
    ? timers
    : {
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout: (handle) => clearTimeout(handle),
      };
  return {
    now,
    setTimer: (fn, ms) => impl.setTimeout(fn, ms),
    clearTimer: (handle) => impl.clearTimeout(handle),
  };
}
