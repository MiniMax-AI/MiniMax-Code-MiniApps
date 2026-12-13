// 弹窗轮播 / 点名的互斥时序：抽成独立模块，domain 直接调用，测试可复刻生产关键时序。
// 不变量：
//  1) 点名或跳转即递增 epoch，使在飞轮播的“收尾取消讲解”作废；
//  2) 同一时刻只允许一个弹窗动作（单飞锁），不并发点 DOM；
//  3) 对“正在讲解的同一商品”点名时，绝不 cancel 自己。

export function createPopupGate() {
  let epoch = 0;
  let jumpEpoch = 0;
  let lock = Promise.resolve();

  return {
    get epoch() { return epoch; },
    get jumpEpoch() { return jumpEpoch; },
    // 抢占：轮播进入新一轮或被点名/跳转时调用
    bump() { epoch += 1; return epoch; },
    bumpJump() { jumpEpoch += 1; epoch += 1; return jumpEpoch; },
    // 单飞锁：保证弹窗动作串行
    async withLock(fn) {
      const prev = lock;
      let release;
      lock = new Promise(r => { release = r; });
      await prev;
      try { return await fn(); } finally { release(); }
    },
    // 收尾是否仍有效：代次未变且未被取消
    stillCurrent(epochAtStart, signal) { return !(signal?.aborted) && epochAtStart === epoch; },
  };
}

// 轮播一次执行所需的“收尾判定”：是否需要 cancel 当前商品
// 必须在显示期结束后、cancel 之前调用，避免抹掉点名结果。
export function shouldCancelAfterDisplay({ epochAtStart, gate, signal, item }) {
  if (!gate.stillCurrent(epochAtStart, signal)) return false;
  if (!item || item.gapMs <= 0) return false;
  return true;
}

// 点名入口的互斥判定：同商品不得 cancel；跳转已被新操作抢占则作废
export function jumpIsPreempted(myJumpEpoch, gate) { return myJumpEpoch !== gate.jumpEpoch; }
export function shouldCancelBeforeJump(prevItem, targetItem) {
  if (!prevItem || !targetItem) return false;
  return prevItem.id !== targetItem.id;
}
