// 账号停线收口：登录态失效（自动）与手动停止共用同一族停线动作。
//
// 两个入口只差「是否把账号标成 expired」，其余顺序必须完全一致：
//   中止在途请求 → 摘定时器 → 幂等释放锁 → 台账终态 → 推视图。
// 分开各写一份，就会出现两条看起来相同、实际不一致的停线路径
// （典型后果：手动停也把账号标成 expired、也弹「登录态已失效」）。
//
// 本模块不持有状态、不 import 任何服务：entry / jobs / jobsRuntime / emit / view
// 全部由调用方注入。七类长驻任务的「运行」判据各不相同，停线动作按同一顺序走。
import { STOP_REASON, ROTATION_STATUS } from '../rotation.mjs';
import { COLLECTION_STOP } from '../collection.mjs';
import { JOB_KINDS } from '../jobs.mjs';
import { pauseRelease } from './job-release.mjs';

/** 台账/界面文案：<原因>，<任务种类>已停止。 */
const LABELS = Object.freeze({
  [JOB_KINDS.rotation.kind]: '讲解轮换',
  [JOB_KINDS.collection.kind]: '自动采集',
  [JOB_KINDS.backlog.kind]: '自动补上架',
  [JOB_KINDS.rebatch.kind]: '整批换车',
  [JOB_KINDS.stock.kind]: '备货',
  [JOB_KINDS.danmaku.kind]: '弹幕监听',
  [JOB_KINDS.field_control.kind]: '定时场控',
});

export function haltText(stopJobReason, kind) {
  return String(stopJobReason || '') + (LABELS[kind] || '任务') + '已停止';
}

/** 台账终态收口：release 只改本次记录，长驻台账必须显式 stop；rotation tick 异常分支共用。 */
export async function haltStopLedger(jobs, logger, kind, id, text, cursor) {
  try { await jobs.stop(kind, id, { message: text, cursor }); } catch (e) {
    logger?.warn?.('job_stop_on_halt_failed', { kind, error: e?.message || String(e) });
  }
}

export function createHaltAccountJobs(deps) {
  const {
    now, aborts, rotationEntry, jobsRuntime, jobs, logger,
    stopCollectionOffline, stopBacklogOffline, stopRebatchOffline, stopStockOffline,
    danmakuPollers, fieldControls, danmakuView, fieldControlView, rotationView, emit,
  } = deps;

  // 释放占位：只放一次；在途 tick 未收尾则延后至 finally 放锁。
  function releaseOnce(entry, id, error) {
    pauseRelease(entry, { jobsRuntime, id, status: 'failed', error });
  }

  const stopLedger = (kind, id, text, cursor) => haltStopLedger(jobs, logger, kind, id, text, cursor);

  async function stopDanmaku(id, text) {
    const entry = danmakuPollers.get(id);
    if (!entry) return;
    // 先置位再停轮询：只看定时器的话，正在飞的一拍回来还会再排下一拍。
    entry.running = false;
    if (entry.poller) entry.poller.stop();
    jobsRuntime.clear(entry);
    releaseOnce(entry, id, text);
    await stopLedger(JOB_KINDS.danmaku.kind, id, text, entry.job ? entry.job.cursor : undefined);
    danmakuPollers.delete(id);
    emit('danmaku', { accountId: id, view: danmakuView(id) });
  }

  async function stopFieldControl(id, text) {
    const entry = fieldControls.get(id);
    if (!entry) return;
    entry.running = false;
    jobsRuntime.clear(entry);
    releaseOnce(entry, id, text);
    await stopLedger(JOB_KINDS.field_control.kind, id, text, entry.ctrl ? entry.ctrl.cursor : undefined);
    fieldControls.delete(id);
    emit('fieldControl', { accountId: id, view: fieldControlView(id) });
  }

  /**
   * 停掉该账号所有长驻任务。
   * markExpired=true 时先把账号标成失效（登录态真失效）；手动停不碰账号状态。
   * 返回的 Promise 永不 reject：单个分支出错只记 warn，不阻塞其它停线。
   */
  return async function haltAccountJobs(accountId, { reason, stopJobReason, markExpired = false } = {}) {
    const id = String(accountId);
    // expire 必须同步执行：调用方紧接着要读 sessionInvalid 发事件。
    if (markExpired) deps.expire(id, { at: now(), reason });
    // 先中止在途请求，让任务自己收尾（不在这里强删锁）。
    const stops = aborts.get(id);
    if (stops) for (const stop of [...stops]) { try { stop(); } catch { /* 单个中止失败不阻塞其它 */ } }
    const safely = async (label, fn) => {
      try { await fn(); } catch (e) { logger?.warn?.(label, { error: e?.message || String(e) }); }
    };
    const code = markExpired ? COLLECTION_STOP.SESSION_INVALID : COLLECTION_STOP.MANUAL;
    const stopReason = markExpired ? 'session' : 'user';
    const rot = rotationEntry(id);
    if (rot && rot.rotation.status !== ROTATION_STATUS.STOPPED) {
      const text = haltText(stopJobReason, JOB_KINDS.rotation.kind);
      // 轮换分支也必须走 safely：它抛错同样不能中断后面六类的停线，
      // 否则「永不 reject」这条契约只在部分分支上成立。
      await safely('rotation_stop_offline_failed', async () => {
        rot.rotation.stop(markExpired ? STOP_REASON.SESSION_INVALID : STOP_REASON.MANUAL, text);
        jobsRuntime.clear(rot);
        releaseOnce(rot, id, text);
        await stopLedger(JOB_KINDS.rotation.kind, id, text, rot.rotation.cursor());
        // 视图构造失败不该阻断其余 6 类的停线（它是广播，不是收口本身）。
        try { emit('rotation', { accountId: id, view: rotationView(id) }); } catch { /* 推送失败不影响停线 */ }
      });
    }
    // 采集 / 补上架 / 换车 / 备货：复用各自的停线助手（留游标、终态、写台账都在里面）。
    await safely('collection_stop_offline_failed', () => stopCollectionOffline(id, haltText(stopJobReason, JOB_KINDS.collection.kind), code));
    await safely('backlog_stop_offline_failed', () => stopBacklogOffline(id, haltText(stopJobReason, JOB_KINDS.backlog.kind), code));
    await safely('rebatch_stop_offline_failed', () => stopRebatchOffline(id, haltText(stopJobReason, JOB_KINDS.rebatch.kind), stopReason));
    await safely('stock_stop_offline_failed', () => stopStockOffline(id, haltText(stopJobReason, JOB_KINDS.stock.kind), stopReason));
    await safely('danmaku_stop_offline_failed', () => stopDanmaku(id, haltText(stopJobReason, JOB_KINDS.danmaku.kind)));
    await safely('field_control_stop_offline_failed', () => stopFieldControl(id, haltText(stopJobReason, JOB_KINDS.field_control.kind)));
  };
}
