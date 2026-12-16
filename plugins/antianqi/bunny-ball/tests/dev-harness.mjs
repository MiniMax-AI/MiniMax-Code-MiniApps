/**
 * 开发期判据台（tools/）的加载垫片。
 *
 * 公开包**不包含** tools/：那里面是开发期的判据台、录屏与注入脚本，
 * 其中一部分引用宿主内部片段，不能随包分发。
 *
 * 本文件让 tests/ 里的自检在**没有 tools/** 时依然能被加载（不出现悬空 import）：
 *   · 源码仓库里（tests/ 旁边有 tools/）→ 加载真模块，自检照常全量跑；
 *   · 公开包里（没有 tools/）→ 返回「不可用」标记；调用它的那条断言会明确报
 *     「开发期判据台未随包分发」，不会假绿。
 *
 * @module tests/dev-harness
 */

/** 抛「判据台未随包分发」。 */
function unavailable(name) {
  throw new Error('DEV_HARNESS_NOT_SHIPPED: ' + name + '（开发期判据台 tools/ 未随公开包分发）');
}

/**
 * 动态加载一个开发期判据台模块。
 * @param {string} name tools/ 下的文件名
 * @returns {Promise<Record<string, unknown>>}
 */
export async function importDevHarness(name) {
  try {
    return await import(new URL('../tools/' + name, import.meta.url).href);
  } catch {
    return new Proxy({}, {
      get(_target, prop) {
        return () => unavailable(name + '#' + String(prop));
      },
    });
  }
}

export const judgeLiveWindow = () => unavailable('live-float-window-check.mjs#judgeLiveWindow');
export const judgeLiveFrame = () => unavailable('live-float-window-check.mjs#judgeLiveFrame');
export const classifyIdle = () => unavailable('idle-repaint-judge.mjs#classifyIdle');
export const judgeIdleRepaint = () => unavailable('idle-repaint-judge.mjs#judgeIdleRepaint');
export const webpIsAnimated = () => unavailable('idle-repaint-judge.mjs#webpIsAnimated');
/** 阈值常量：公开包里没有真值，置 undefined（任何比较都会失败，不会假绿）。 */
export const DEFAULT_IDLE_THRESHOLD = undefined;
