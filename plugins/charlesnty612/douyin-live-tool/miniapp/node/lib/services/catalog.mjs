// catalog 服务：选品与货架编排（商品讲解弹窗 / 点名 / 商品抓取 / 上下架）。
// 纯搬迁——函数体逐字取自 domain.mjs，调用方零改动；install 把方法装回 domain 实例，
// 所有 this.X 仍指向同一份状态。服务之间不互相 import；只依赖 ports / 纯工具。
import { ok, fail, isOk, isFail, Abort, isAbort } from '../result.mjs';
import { requireIdentityDef } from '../identity.mjs';
import { buildQueue, selectNext, FALLBACK_GAP_MS } from '../tasks.mjs';
import { createPopupGate, shouldCancelAfterDisplay, jumpIsPreempted } from '../popup-schedule.mjs';
import { performJump } from '../popup-jump.mjs';

  // ===== 商品讲解弹窗（与自动弹窗同一功能） =====
  async function startPopup(identity, accountId, config) {
    try { requireIdentityDef(identity); } catch (e) { return this.failResult(e?.message || '身份无效'); }
    const act = this.assertActive(identity);
    if (!act.ok) return this.failResult(act.message);
    const s = this.sessionOf(identity, accountId);
    if (!s) return this.failResult('请先连接/授权抖音账号');
    const queue = buildQueue(config);
    if (!queue.length) return this.failResult('请至少选择一个商品');
    const k = this.key(identity, accountId, 'popup');
    if (this.tasks.get(k)?.isRunning()) return ok({ already: true });
    let index = -1, round = 0;
    // 点名并发/代次：jumpDepth 保证只有全部点名结束才恢复轮播；activeJumpEpoch 标记最新代次（P2-1）
    let jumpDepth = 0, activeJumpEpoch = 0;
    const jumpControllers = new Set(); // 在途点名的 controller，供 stop 中止（P2-1）
    // 记录「当前真正在讲解的商品」：只由 performPopup 成功置位、收尾/被取消后清空。
    // 停止时按它取消，绝不用 index 猜（index=-1 时旧实现会去取消 queue[0]，误杀用户手动开的讲解）。
    let activeItem = null;
    // 互斥/时序统一交给 popup-schedule（代次 + 单飞锁），domain 不再各自维护副本
    const gate = createPopupGate();
    const withPageLock = (fn) => gate.withLock(fn);
    const task = this.jobs.createIntervalTask({
      taskName: '商品讲解弹窗',
      logger: this.logger,
      // 「空档」必须真的进入调度间隔：旧实现让 gapMs 只影响「要不要取消」，
      // 实际两轮之间恒为 1 秒（createIntervalTask 的默认值），用户设 5000ms 也无效。
      getConfig: () => {
        // 单品空档优先（P2-1）：sequential 下预知下一轮将选中的商品，用它的 gapMs；
        // 否则退回全局 config.gapMs，再兜底 FALLBACK_GAP_MS；最小 1ms 保护不突破全局下限。
        const loopMode = config.loopMode || 'sequential';
        let g;
        if (loopMode === 'sequential' && queue.length) {
          const next = queue[(index + 1) % queue.length];
          if (next && Number.isFinite(next.gapMs) && next.gapMs >= 0) g = next.gapMs;
        }
        if (g === undefined) g = Number.isFinite(config?.gapMs) && config.gapMs >= 0 ? config.gapMs : FALLBACK_GAP_MS;
        return { ...config, scheduler: { interval: Math.max(1, g) } };
      },
      execute: async (signal, cfg) => {
        // 越过过去的执行一律跳过（点名/跳转已接手页面）
        if (signal?.aborted) return fail(Abort());
        const epochAtStart = gate.epoch;
        const sel = selectNext(cfg.loopMode || 'sequential', queue, index);
        if (!sel) return fail(new Error('商品队列为空'));
        if (!gate.stillCurrent(epochAtStart, signal)) return ok(true); // 被点名抢占，本轮不启动
        index = sel.index;
        const item = sel.item;
        const r = await this.jobs.runWithRetry(
          () => withPageLock(() => this.deps.performPopup(s.page, item.id, signal)),
          {
            signal, maxRetries: 3, retryDelay: 1000, logger: this.logger,
            // 讲解是 toggle 语义：只有「元素没找到/不可用」这类没产生副作用的失败才可重试。
            // 把 ContentMismatch 也重试，会在「已切到取消讲解」时再点一次，把取消当成开启。
            shouldRetry: (e) => e?.name === 'ElementNotFoundError' || e?.name === 'ElementDisabledError',
            onRetryError: (e) => this.emit('warn', { message: `讲解失败，重试中：${e.message}` }),
          },
        );
        if (!isOk(r)) return r;
        activeItem = item;
        this.emit('popup', { identity, accountId, goodsId: item.id, goodsName: item.name, index: index + 1, total: queue.length, round, phase: 'displaying' });
        if (item.displayMs > 0) {
          try { await this.jobs.sleep(item.displayMs, signal); } catch { return fail(Abort()); }
          // 收尾前必须复查：点名/跳转已接手时，绝不 cancel 正在讲解的目标
          if (shouldCancelAfterDisplay({ epochAtStart, gate, signal, item })) {
            await withPageLock(async () => {
              if (!shouldCancelAfterDisplay({ epochAtStart, gate, signal, item })) return;
              const c = await this.deps.cancelPopup(s.page, item.id, signal);
              if (isFail(c)) this.logger.warn(`取消讲解失败：${c.error.message}`);
              else activeItem = null;
            });
          }
        }
        if (!gate.stillCurrent(epochAtStart, signal)) return ok(true); // 收尾被抢占，不再推进轮次
        round++;
        if (round % queue.length === 0) round = 0;
        this.emit('popup', { identity, accountId, index: index + 1, total: queue.length, round, phase: 'gap' });
        return ok(true);
      },
      onEvent: (e) => {
        if (e.type === 'running') this.setTaskState(identity, accountId, 'popup', 'running');
        if (e.type === 'stopped') {
          this.setTaskState(identity, accountId, 'popup', 'stopped', { reason: e.reason, error: e.error });
          // 熔断/异常停止与手动停止同等对待——没有任务就不许继续遮挡轮询
          this.refreshObstacle(identity, accountId);
        }
      },
      // 停止清理：只取消「确实在讲解」的那一件，并且走页面锁 + 5 秒上限。
      // 失败要抛出（由 createIntervalTask 记录 stopCleanupFailed），不能悄悄当作已停干净。
      onStop: async () => {
        // 停止必须中止在途点名：否则用户点停止后，点名仍会跑完 90s 并继续点击（P2-1）
        for (const c of jumpControllers) { try { c.abort(); } catch {} }
        const target = activeItem;
        activeItem = null;
        if (!target) return;
        const c = await this.jobs.withTimeoutResult(
          withPageLock(() => this.deps.cancelPopup(s.page, target.id, undefined)),
          5000,
          `取消讲解「${target.name || target.id}」超时`,
        );
        if (!isOk(c)) throw new Error(`停止时取消当前讲解失败：${c.error.message}`);
      },
    });
    // 点名：定位用户选中序号 → 取消当前讲解（若不同）→ 对目标执行真实 performPopup
    task.jump = async (position) => {
      // 抢占当前轮播：递增代次使在飞轮播的收尾作废，并「暂停」而不是立刻起新一轮——
      // 旧实现用 updateConfig()，新 tick 会立刻和点名抢同一把页面锁，可能先讲一次别的商品。
      const myEpoch = gate.bumpJump();
      activeJumpEpoch = myEpoch; // 最新点名代次：只有它结束时才恢复轮播（P2-1）
      jumpDepth += 1;
      task.suspend();
      const controller = new AbortController();
      jumpControllers.add(controller); // 登记：stop 时一并中止（P2-1）
      const timer = this.clock.setTimer(() => controller.abort(), 90000);
      try {
        const r = await withPageLock(() => performJump({
          queue, position, currentIndex: index, page: s.page, signal: controller.signal,
          performPopup: this.deps.performPopup, cancelPopup: this.deps.cancelPopup,
          emit: this.emit, identity, accountId, logger: this.logger,
        }));
        // 被 stop 中止：立即以 Abort 收尾，不再执行后续点击、不写回结果（P2-1）
        if (controller.signal.aborted || (r && r.error && isAbort(r.error))) return fail(Abort());
        if (jumpIsPreempted(myEpoch, gate)) return fail(new Error('点名被新的操作抢占，已作废'));
        if (isOk(r)) {
          index = r.value.position - 1;
          round = 0;
          activeItem = queue[index] || null;
          await this.publish();
        }
        return r;
      } finally {
        this.clock.clearTimer(timer);
        jumpControllers.delete(controller);
        jumpDepth -= 1;
        // 只有全部点名都结束、且本次代次未被更新的点名抢占时才恢复轮播（P2-1）：
        // 旧实现每次 finally 无条件 resume，导致并发点名时先完成的那个提前恢复轮播。
        if (jumpDepth === 0 && myEpoch === activeJumpEpoch) task.resume();
      }
    };
    this.tasks.set(k, task);
    task.start();
    // 商品讲解是遮挡弹窗最常出现的场景（「讲解录制及分发」引导就是讲着讲着弹出来的）：
    // 它必须和其它任务一样在同一条遮挡生命周期里，否则只跑讲解时守卫永远不轮询。
    this.refreshObstacle(identity, accountId);
    await this.publish();
    return ok({ started: true, total: queue.length, identity, accountId });
  }
  // 带配置启动（供 /api/popup/start 使用）：先校验，再保存，最后启动。
  // 顺序铁律（P2-25/P2-30）：
  //   1) 身份/会话/配置不合法 → 直接失败，绝不先写盘（旧实现先 save 再校验，坏配置会覆盖好的）；
  //   2) 任务已在运行 → 拒绝覆盖（运行中的任务用的是旧配置，写盘只会「下次重启突然生效」）；
  //   3) 保存失败 → 不启动（否则任务用内存配置跑起来，重启即丢）。
  async function startPopupWithConfig(identity, accountId, config) {
    try { requireIdentityDef(identity); }
    catch (e) { return this.failResult(e?.message || '身份无效'); }
    const act = this.assertActive(identity);
    if (!act.ok) return this.failResult(act.message);
    if (!this.sessionOf(identity, accountId)) return this.failResult('请先连接/授权抖音账号');
    if (this.tasks.get(this.key(identity, accountId, 'popup'))?.isRunning()) {
      return this.failResult('商品讲解正在运行：请先停止再修改配置（运行中的任务仍使用旧配置，本次未保存）', 'TASK_RUNNING');
    }
    const queue = buildQueue(config);
    if (!queue.length) return this.failResult('请至少选择一个商品（本次配置未保存）');
    const saved = await this.saveConfig(identity, accountId, { popup: config });
    if (!isOk(saved)) return saved;
    return this.startPopup(identity, accountId, config);
  }
  // 点名：必须真正定位到用户选中的队列商品并执行真实讲解，不能只发事件改文字
  async function jumpTo(identity, accountId, position) {
    try { requireIdentityDef(identity); } catch (e) { return this.failResult(e?.message || '身份无效'); }
    const act = this.assertActive(identity);
    if (!act.ok) return this.failResult(act.message);
    const task = this.tasks.get(this.key(identity, accountId, 'popup'));
    if (!task?.isRunning()) return this.failResult('弹窗任务未运行，请先点「开始讲解」');
    if (typeof task.jump !== 'function') return this.failResult('当前弹窗任务不支持点名');
    const pos = Number(position);
    if (!Number.isInteger(pos) || pos < 1) return this.failResult('点名序号必须是正整数');
    const r = await task.jump(pos);
    if (!isOk(r)) return this.failResult(r.error.message);
    this.emit('popup', { identity, accountId, phase: 'jump', ...r.value });
    return ok(r.value);
  }
  async function fetchGoods(identity, accountId) {
    try { requireIdentityDef(identity); } catch (e) { return this.failResult(e?.message || '身份无效'); }
    const act = this.assertActive(identity);
    if (!act.ok) return this.failResult(act.message);
    const s = this.sessionOf(identity, accountId);
    if (!s) return this.failResult('请先连接/授权抖音账号');
    const r = await this.deps.fetchGoodsList(s.page);
    return isOk(r) ? ok(r.value) : this.failResult(r.error.message);
  }

  // ===== 商品自动上车/上下架（与商品讲解弹窗分开）=====
  async function shelfListAvailable(identity, accountId) {
    try { requireIdentityDef(identity); } catch (e) { return this.failResult(e?.message || '身份无效'); }
    const act = this.assertActive(identity);
    if (!act.ok) return this.failResult(act.message);
    const s = this.sessionOf(identity, accountId);
    if (!s) return this.failResult('请先连接/授权抖音账号');
    const r = await this.deps.listAvailable(s.page);
    return isOk(r) ? ok({ items: r.value }) : this.failResult(r.error.message);
  }
  async function shelfListLive(identity, accountId) {
    try { requireIdentityDef(identity); } catch (e) { return this.failResult(e?.message || '身份无效'); }
    const act = this.assertActive(identity);
    if (!act.ok) return this.failResult(act.message);
    const s = this.sessionOf(identity, accountId);
    if (!s) return this.failResult('请先连接/授权抖音账号');
    const r = await this.deps.listLive(s.page);
    return isOk(r) ? ok({ items: r.value }) : this.failResult(r.error.message);
  }
  async function shelfAdd(identity, accountId, ids) {
    try { requireIdentityDef(identity); } catch (e) { return this.failResult(e?.message || '身份无效'); }
    const act = this.assertActive(identity);
    if (!act.ok) return this.failResult(act.message);
    const s = this.sessionOf(identity, accountId);
    if (!s) return this.failResult('请先连接/授权抖音账号');
    if (!Array.isArray(ids) || ids.length === 0) return this.failResult('请提供要加车的商品链接或款号');
    const r = await this.deps.addGoods(s.page, ids.map(String));
    if (!isOk(r)) return this.failResult(r.error.message);
    this.state.runtime.lastShelfReport = r.value;
    await this.publish();
    this.emit('shelf', { identity, accountId, phase: 'added', report: r.value });
    return ok(r.value);
  }
  async function shelfRemove(identity, accountId, ids) {
    try { requireIdentityDef(identity); } catch (e) { return this.failResult(e?.message || '身份无效'); }
    const act = this.assertActive(identity);
    if (!act.ok) return this.failResult(act.message);
    const s = this.sessionOf(identity, accountId);
    if (!s) return this.failResult('请先连接/授权抖音账号');
    if (!Array.isArray(ids) || ids.length === 0) return this.failResult('请提供要移出的商品序号或商品 ID');
    // 仅由 Client 二次确认后显式调用一次；点击后一律回查车内商品
    const r = await this.deps.removeGoods(s.page, ids, { logger: this.logger });
    if (!isOk(r)) return this.failResult(r.error.message);
    this.state.runtime.lastShelfReport = r.value;
    await this.publish();
    this.emit('shelf', { identity, accountId, phase: 'removed', report: r.value });
    return ok(r.value);
  }


export function installCatalogService(domain) {
  Object.assign(domain, { startPopup, startPopupWithConfig, jumpTo, fetchGoods, shelfListAvailable, shelfListLive, shelfAdd, shelfRemove });
  return domain;
}
