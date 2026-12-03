// obstacle 服务：弹窗遮挡守卫（讲解录制引导）的生命周期管理。
// 纯搬迁——函数体逐字取自 domain.mjs，install 装回 domain 实例，所有 this.X 仍指向同一份状态。
// 依赖 ../obstacle.mjs 纯工具（createObstacleGuard / OBSTACLE_SELECTORS），服务之间零 import。
import { createObstacleGuard, OBSTACLE_SELECTORS } from '../obstacle.mjs';

  // ===== 弹窗遮挡守卫（讲解录制引导）=====
  // 只在「该会话有任务在跑」时轮询；无任务立即停，绝不在空闲页面乱点。
  function obstacleGuardFor(identity, accountId, page) {
    if (!page) return null;
    const key = this.sessionKey(identity, accountId);
    let g = this.obstacleGuards.get(key);
    // 页面被替换（重连换页 / 授权换标签）：先停旧守卫再按新页重建，
    // 绝不出现「旧守卫靠 getter 漂移 + 新建守卫」两个守卫同时点同一引导（P1-2）。
    if (g && g.boundPage !== page) {
      try { g.stop(); } catch {}
      g = null;
    }
    if (!g) {
      g = createObstacleGuard(page, [OBSTACLE_SELECTORS.RECORDING_GUIDE], {
        logger: {
          debug: (m) => this.logger.info?.(m),
          info: (m) => this.logger.info?.(m),
          warn: (m) => this.logger.warn?.(m),
        },
      });
      g.boundPage = page; // 守卫只轮询绑定那一刻的页；换页必须显式重建，不靠 getter 漂移
      this.obstacleGuards.set(key, g);
    }
    return g;
  }
  function refreshObstacle(identity, accountId) {
    const s = this.sessionOf(identity, accountId);
    if (!s || !s.page) return;
    const prefix = this.sessionKey(identity, accountId) + ':';
    const running = [...this.tasks.entries()].some(([k, t]) => k.startsWith(prefix) && t.isRunning());
    const g = this.obstacleGuardFor(identity, accountId, s.page);
    if (!g) return;
    // getter 固定返回守卫创建时绑定的那一页，不再漂移去读「会话当前页」
    if (running) g.startPolling(() => g.boundPage || null);
    else g.stop();
  }
  // 定向停某账号的遮挡守卫并从表移除（账号移除/换页兜底）；整表清由 stopAllObstacles 负责
  function stopObstacleFor(identity, accountId) {
    const key = this.sessionKey(identity, accountId);
    const g = this.obstacleGuards.get(key);
    if (!g) return;
    try { g.stop(); } catch {}
    this.obstacleGuards.delete(key);
  }
  function stopAllObstacles() {
    for (const g of this.obstacleGuards.values()) { try { g.stop(); } catch {} }
    this.obstacleGuards.clear();
  }


export function installObstacleService(domain) {
  Object.assign(domain, { obstacleGuardFor, refreshObstacle, stopObstacleFor, stopAllObstacles });
  return domain;
}
