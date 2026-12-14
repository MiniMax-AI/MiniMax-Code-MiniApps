// comment 服务：自动发言 + 评论监听（含评论落库与手动回复）。
// 纯搬迁——函数体逐字取自 domain.mjs，install 装回 domain 实例，所有 this.X 仍指向同一份状态。
// 服务之间不互相 import；只依赖 ports / 纯工具（result / identity / tasks）。
import { ok, fail, isOk, isFail, isSendUnconfirmed } from '../result.mjs';
import { requireIdentityDef } from '../identity.mjs';
import { prepareMessages, nextIndex, renderMessage, RENDERED_MESSAGE_MAX } from '../tasks.mjs';

  // ===== 自动发言 =====
  async function startAutoComment(identity, accountId, config) {
    try { requireIdentityDef(identity); } catch (e) { return this.failResult(e?.message || '身份无效'); }
    const act = this.assertActive(identity);
    if (!act.ok) return this.failResult(act.message);
    const s = this.sessionOf(identity, accountId);
    if (!s) return this.failResult('请先连接/授权抖音账号');
    const prepared = prepareMessages(config);
    if (!isOk(prepared)) return this.failResult(prepared.error.message);
    const k = this.key(identity, accountId, 'comment');
    if (this.tasks.get(k)?.isRunning()) return ok({ already: true });
    // 执行期必须用「过滤后的」话术数组：旧实现只拿 prepared 做校验，
    // 执行仍按原始数组轮播，空白项会被当成一条真实话术去发（并触发重试/熔断）。
    const execConfig = { ...config, messages: prepared.value };
    let idx = -1;
    const task = this.jobs.createIntervalTask({
      taskName: '自动发言', logger: this.logger, getConfig: () => execConfig,
      execute: async (signal) => {
        if (!execConfig.messages.length) return ok(true);
        idx = nextIndex(execConfig, idx);
        const msg = execConfig.messages[idx];
        const content = renderMessage(msg.content, execConfig.extraSpaces);
        // 渲染后再校验长度：变体替换与随机空格会把 50 字撑到 56+，平台会截断/拒绝
        if (content.length > RENDERED_MESSAGE_MAX) {
          this.emit('warn', { message: `第 ${idx + 1} 条话术渲染后 ${content.length} 字，超过 ${RENDERED_MESSAGE_MAX} 字上限，已跳过` });
          return ok(true);
        }
        const r = await this.jobs.runWithRetry(
          () => this.deps.postComment(s.page, content, { pinTop: msg.pinTop, signal }),
          {
            signal, maxRetries: 3, retryDelay: 1000, logger: this.logger,
            // 未确认不重试（可能重复对外发言）；空话术也不重试（重试 4 次只会卡住整个轮播）
            shouldRetry: (e) => !isSendUnconfirmed(e) && e?.name !== 'EmptyCommentError',
          },
        );
        if (isOk(r)) this.emit('comment', { identity, accountId, content, index: idx + 1, total: execConfig.messages.length, pinned: r.value });
        if (isFail(r) && isSendUnconfirmed(r.error)) {
          // 结果未确认：立刻停掉本任务（不继续发），把这条标成待人工核查，绝不当成已发送
          this.setTaskState(identity, accountId, 'comment', 'stopped', { reason: 'unconfirmed', error: r.error.message });
          this.emit('comment', { identity, accountId, content, unconfirmed: true, message: r.error.message });
          // 不能在 execute 内 await stop()：stop 会等本轮 inFlight（正是自己）→ 15s 自锁。
          // 异步触发且 waitIdle=false，reason 保留 unconfirmed，不用 manual 覆盖告警态。
          try { void task.stop({ waitIdle: false, reason: 'unconfirmed', error: r.error.message }); } catch {}
          return ok({ unconfirmed: true });
        }
        return r;
      },
      onEvent: (e) => {
        if (e.type === 'running') this.setTaskState(identity, accountId, 'comment', 'running');
        if (e.type === 'stopped') {
          this.setTaskState(identity, accountId, 'comment', 'stopped', { reason: e.reason, error: e.error });
          // 熔断/异常停止后立即停遮挡轮询
          this.refreshObstacle(identity, accountId);
        }
      },
    });
    this.tasks.set(k, task); task.start(); this.refreshObstacle(identity, accountId); await this.publish();
    return ok({ started: true, identity, accountId });
  }
  // 带配置启动自动发言：与弹窗同一顺序（校验 → 保存 → 启动），空白话术在第 1 步就被拒，
  // 不会先把空配置写盘再报错。
  async function startCommentWithConfig(identity, accountId, config) {
    try { requireIdentityDef(identity); }
    catch (e) { return this.failResult(e?.message || '身份无效'); }
    const act = this.assertActive(identity);
    if (!act.ok) return this.failResult(act.message);
    if (!this.sessionOf(identity, accountId)) return this.failResult('请先连接/授权抖音账号');
    if (this.tasks.get(this.key(identity, accountId, 'comment'))?.isRunning()) {
      return this.failResult('自动发言正在运行：请先停止再修改配置（运行中的任务仍使用旧配置，本次未保存）', 'TASK_RUNNING');
    }
    const prepared = prepareMessages(config);
    if (!isOk(prepared)) return this.failResult(prepared.error.message + '（本次配置未保存）');
    const saved = await this.saveConfig(identity, accountId, { comment: config });
    if (!isOk(saved)) return saved;
    return this.startAutoComment(identity, accountId, config);
  }
  async function sendBatch(identity, accountId, messages, count = 1, { signal, delayMs = 500 } = {}) {
    try { requireIdentityDef(identity); } catch (e) { return this.failResult(e?.message || '身份无效'); }
    const act = this.assertActive(identity);
    if (!act.ok) return this.failResult(act.message);
    const s = this.sessionOf(identity, accountId);
    if (!s) return this.failResult('请先连接/授权抖音账号');
    // 严格入参：非数组会让 String(m) 变成 "undefined"/"[object Object]" 直接发出去；
    // 非字符串项一律拒收，绝不替用户猜内容。
    if (!Array.isArray(messages)) return this.failResult('messages 必须是字符串数组', 'BAD_MESSAGES');
    const list = [];
    for (const m of messages) {
      if (typeof m !== 'string') return this.failResult('messages 里每一项都必须是字符串', 'BAD_MESSAGES');
      const t = m.trim();
      if (t) list.push(t);
    }
    if (!list.length) return this.failResult('请提供要发送的内容');
    const n = Math.max(1, Math.min(100, Number(count) || 1));
    const gap = Number.isFinite(delayMs) && delayMs >= 0 ? delayMs : 500;
    let sent = 0;
    for (let i = 0; i < n; i++) {
      for (const m of list) {
        // 条间节流：连续上百条会在几秒内触发平台风控，也给「停止」留出生效窗口
        if (sent > 0 && gap > 0) {
          const waited = await this.jobs.abortableDelay(gap, signal);
          if (!isOk(waited)) return this.failResult(`已发送 ${sent} 条后取消，剩余未发送`, 'BATCH_CANCELLED');
        }
        if (signal?.aborted) return this.failResult(`已发送 ${sent} 条后取消，剩余未发送`, 'BATCH_CANCELLED');
        const r = await this.deps.postComment(s.page, m, { signal });
        if (isOk(r)) { sent++; continue; }
        if (isSendUnconfirmed(r.error)) {
          // 已确认发出去几条、这一条状态未知：如实分开报，且不再继续发后面的
          return this.sendUnconfirmed(
            `已确认发送 ${sent} 条；第 ${sent + 1} 条发送结果未确认（可能已发出，也可能未发出），` +
            '请到中控台核查后再继续，后续内容未发送',
          );
        }
        return this.failResult(r.error.message);
      }
    }
    this.emit('comment', { identity, accountId, content: `批量发送 ${sent} 条`, index: sent, total: sent });
    return ok({ sent, identity, accountId });
  }

  // ===== 评论监听 =====
  async function startListener(identity, accountId, config) {
    try { requireIdentityDef(identity); } catch (e) { return this.failResult(e?.message || '身份无效'); }
    const act = this.assertActive(identity);
    if (!act.ok) return this.failResult(act.message);
    const s = this.sessionOf(identity, accountId);
    if (!s) return this.failResult('请先连接/授权抖音账号');
    const k = this.key(identity, accountId, 'listener');
    if (this.tasks.get(k)?.isRunning()) return ok({ already: true });
    const source = config.source || 'control';
    const cleanupKey = `${k}:cleanup`;
    let stopFn;
    if (source === 'compass') {
      const r = await this.deps.startCompassListener(s.page, s.context, c => this.onComment(identity, accountId, c), (lvl, msg) => this.emit('warn', { message: msg }));
      if (!isOk(r)) return this.failResult(r.error.message);
      const handle = r.value;
      stopFn = () => { try { handle?.stop?.(); } catch {} };
    } else {
      // 中控台监听返回的是「解绑函数」本身，不是 { stop } 对象：
      // 旧代码统一按 .stop?.() 调用，导致 response 监听从未解绑（真实泄漏）。
      const ret = this.deps.startControlListener(s.page, c => this.onComment(identity, accountId, c), (lvl, msg) => this.emit('warn', { message: msg }));
      stopFn = typeof ret === 'function'
        ? () => { try { ret(); } catch {} }
        : () => { try { ret?.stop?.(); } catch {} };
    }
    this.stopFns.set(cleanupKey, stopFn);
    const task = this.jobs.createIntervalTask({
      taskName: '评论监听', logger: this.logger, getConfig: () => config,
      execute: async (signal) => {
        // 监听器在 response 事件上工作；这里保持任务态并检查页面存活
        if (!s.page || s.page.isClosed()) return fail(new Error('监听页面已关闭'));
        // 保活等待必须可中断：否则停止监听要卡顿最多 3 秒，期间页面还在收评论。
        // 与基座 sleep 同形（可中断 3s 等待），改由基座提供，行为不变。
        await this.jobs.sleep(3000, signal);
        return ok(true);
      },
      onEvent: (e) => {
        if (e.type === 'running') this.setTaskState(identity, accountId, 'listener', 'running', { source });
        if (e.type === 'stopped') {
          this.setTaskState(identity, accountId, 'listener', 'stopped', { reason: e.reason, error: e.error });
          // 监听异常停止同样收掉遮挡轮询
          this.refreshObstacle(identity, accountId);
        }
      },
      onStop: async () => { const fn = this.stopFns.get(cleanupKey); if (fn) { fn(); this.stopFns.delete(cleanupKey); } },
    });
    this.tasks.set(k, task); task.start(); this.refreshObstacle(identity, accountId); await this.publish();
    return ok({ started: true, source, identity, accountId });
  }
  function onComment(identity, accountId, comment) {
    // AI 闭环：评论带着「来源身份+账号」进入，AI 只处理绑定到同一路中控台的评论
    void this.ai?.onComment?.(comment, { identity, accountId })
      .catch?.(e => this.logger.warn('AI 回复流程异常：' + (e?.message || String(e))));
    const ls = this.state.listenerState ||= { recent: [] };
    const key = this.sessionKey(identity, accountId);
    // 评论流按「身份::账号」分区：换账号/清除后不能把上一路直播间的观众评论留在界面上
    ls.partitions = ls.partitions && typeof ls.partitions === 'object' ? ls.partitions : {};
    const part = Array.isArray(ls.partitions[key]) ? ls.partitions[key] : [];
    part.push({ ...comment, identity, accountId });
    ls.partitions[key] = part.slice(-50);
    // 旧的全局 recent 仍维护最近 50 条（诊断/老客户端兼容），但展示只读分区
    ls.recent = Array.isArray(ls.recent) ? ls.recent : [];
    ls.recent.push({ ...comment, identity, accountId });
    if (ls.recent.length > 50) ls.recent = ls.recent.slice(-50);
    this.emit('comment', { identity, accountId, ...comment });
    this.persist().catch(() => {});
  }
  // 当前活动账号的评论流（分区优先；旧状态没有分区时按来源字段过滤，绝不串号）
  function listenerRecent(identity, accountId) {
    if (!identity || !accountId) return [];
    const ls = this.state.listenerState || {};
    const key = this.sessionKey(identity, accountId);
    if (ls.partitions && Array.isArray(ls.partitions[key])) return ls.partitions[key].slice(-30);
    return (Array.isArray(ls.recent) ? ls.recent : [])
      .filter(c => c && c.identity === identity && c.accountId === accountId)
      .slice(-30);
  }
  // 手动回复：必须显式身份，绝不按 accountId 反推
  async function reply(identity, accountId, content) {
    return this.sendBatch(identity, accountId, [content], 1);
  }


export function installCommentService(domain) {
  Object.assign(domain, { startAutoComment, startCommentWithConfig, sendBatch, startListener, onComment, listenerRecent, reply });
  return domain;
}
