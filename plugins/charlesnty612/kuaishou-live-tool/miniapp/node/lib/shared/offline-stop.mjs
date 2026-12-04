// 失效停线纯助手：把「摘定时器 / 幂等释放 / 台账收口 / 发事件」参数化。
// entry / jobsRuntime / jobs / emit / view 全部由调用方注入，本模块不持有状态。
import { JOB_KINDS, JOB_STATUS } from '../jobs.mjs';
import { COLLECTION_STOP, COLLECTION_STATUS } from '../collection.mjs';
import { SHELF_OWNER } from '../stock.mjs';
import { pauseRelease } from './job-release.mjs';

/** 按账号从运行态 Map 取 entry（没有返回 null）。 */
export function entryFor(map, accountId) {
  return map.get(String(accountId)) || null;
}

/** 货架归属：备货 > 补上架 > 无人。 */
export function shelfOwner({ stocks, backlogs }, id) {
  const st = entryFor(stocks, id);
  if (st && st.status === COLLECTION_STATUS.RUNNING) return SHELF_OWNER.STOCK;
  const bl = entryFor(backlogs, id);
  if (bl && bl.status === COLLECTION_STATUS.RUNNING) return SHELF_OWNER.BACKLOG;
  return SHELF_OWNER.NONE;
}

/** 采集停线。emit 是注入的「推事件」回调，事件名由调用方定；code 由入口给（失效 / 手动）。 */
export async function stopCollectionOffline({ entry, jobsRuntime, jobs, emit, view }, id, message, code = COLLECTION_STOP.SESSION_INVALID) {
  if (!entry || entry.run.status === COLLECTION_STATUS.STOPPED) return;
  entry.run.stop(code, message);
  jobsRuntime.clear(entry);
  pauseRelease(entry, { jobsRuntime, id, status: 'failed', error: message });
  await jobs.stop(JOB_KINDS.collection.kind, id, { message });
  emit(id, view(id));
}

/** 换车失效停线：留游标、收终态。 */
export async function stopRebatchOffline({ entry, jobView, jobsRuntime, jobs, emit, view }, id, message, stopReason = 'session') {
  if (!entry) {
    const v = jobView(JOB_KINDS.rebatch.kind, id);
    if (v && v.status === JOB_STATUS.RUNNING) {
      await jobs.stop(JOB_KINDS.rebatch.kind, id, { message });
    }
    return;
  }
  if (entry.done && !entry.paused) return;
  entry.done = true;
  entry.paused = false; // N-2：与 P0-5 同型，失效停线也要清暂停位
  entry.stopRequested = true;
  entry.message = String(message);
  jobsRuntime.clear(entry);
  pauseRelease(entry, { jobsRuntime, id, status: 'failed', error: message });
  entry.cursor = { ...entry.cursor, phase: 'stopped', stopReason, stopText: String(message) };
  await jobs.stop(JOB_KINDS.rebatch.kind, id, { message, cursor: entry.cursor });
  emit('rebatch', { accountId: id, view: view(id) });
}

/** 备货停线：终态，不能靠「继续」恢复。 */
export async function stopStockOffline({ entry, jobView, jobsRuntime, jobs, emit, view }, id, message, stopReason = 'session') {
  if (!entry) {
    const v = jobView(JOB_KINDS.stock.kind, id);
    if (v && v.status === JOB_STATUS.RUNNING) {
      await jobs.stop(JOB_KINDS.stock.kind, id, { message });
    }
    return;
  }
  if (entry.status === COLLECTION_STATUS.STOPPED) return;
  entry.status = COLLECTION_STATUS.STOPPED;
  entry.message = String(message);
  jobsRuntime.clear(entry);
  pauseRelease(entry, { jobsRuntime, id, status: 'failed', error: message });
  entry.cursor = { ...entry.cursor, phase: 'stopped', stopReason, stopText: String(message) };
  await jobs.stop(JOB_KINDS.stock.kind, id, { message, cursor: entry.cursor });
  emit('stock', { accountId: id, view: view(id) });
}

/** 补上架失效停线。emit 是注入的「推事件」回调，事件名由调用方定。 */
export async function stopBacklogOffline({ entry, jobsRuntime, jobs, emit, view }, id, message) {
  if (!entry || entry.status === COLLECTION_STATUS.STOPPED) return;
  entry.status = COLLECTION_STATUS.STOPPED;
  entry.message = message;
  jobsRuntime.clear(entry);
  pauseRelease(entry, { jobsRuntime, id, status: 'failed', error: message });
  await jobs.stop(JOB_KINDS.backlog.kind, id, { message });
  emit(id, view(id));
}
