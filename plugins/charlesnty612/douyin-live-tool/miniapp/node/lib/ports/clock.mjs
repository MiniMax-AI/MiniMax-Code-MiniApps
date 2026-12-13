// 时钟端口：把「现在几点」与「定时器句柄」收在一处。
// 长驻任务基座经它取时间与排定时器；生产用真实定时器，测试可注入假时钟逐拍驱动。
// 这里不引入任何新的调度语义：setTimer / clearTimer 与宿主 setTimeout/clearTimeout 一一对应。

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
