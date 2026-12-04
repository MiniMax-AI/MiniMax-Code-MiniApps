// 备货的执行层：一步 = 一次加货架（积压优先，其次搜索新品）。
//
// 分工（与 D6 自动补上架同源，但不由本层决定谁跑）：本层只管「这一步备哪一件、
// 结果算哪一类」，启动/暂停/恢复/停止与「谁负责上架」的互斥在长驻任务层。
//
// 三条口径与加货架服务层一致，这里不重复实现：
//   - 成功 → 记成功，计数 +1；
//   - 明确失败 → 计入失败次数（本地库的 shelfFails），到上限由库层移出队列；
//   - 没拿到确认（unknown）→ 不重发，记「待确认」，并让该行退出自动队列
//     （库里 shelfState=unknown，两条上架线都不会再挑它，等人工判断）。
//
// 为什么「一步只写一次」：加货架是真实写操作。一次备很多件、中间某件超时，
// 就没法说清「哪几件已经加上了」；一件一步，失败点永远是确定的。
import { soldGate, buildSearchPayload, extractItems, classifyResponse, summarizeResponse } from './catalog.mjs';
import { classifyBacklogOutcome } from './backlog.mjs';
import {
  STOCK_DEFAULTS, STOCK_STEP, idleBackoffMs, nextSearchItem, normalizeStockConfig,
  pickStockBacklogRow, stockProgress, autoStopPatch,
} from './stock.mjs';
import { waitSlice } from './collection-service.mjs';
import { backlogVerdictPatch } from './shared/stock-verdict.mjs';

const defaultSleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/** 登录态失效的停线收尾：两条分支（积压 / 搜索）原本各抄一份，表达式完全一致。 */
const sessionInvalidPatch = (detail) => ({
  action: 'failed', stop: true, phase: 'stopped', stopReason: 'session',
  stopText: '登录态已失效', lastStep: STOCK_STEP.FAILED, lastDetail: '登录态已失效',
  message: '登录态已失效，备货已停线：' + String(detail || ''),
});

/** 用户停止的统一收尾（三处调用点原本各抄一份，表达式完全一致）。 */
const userStopPatch = (cursor) => ({
  action: 'done', stop: true, phase: 'stopped', stopReason: 'user',
  stopText: '收到停止信号',
  message: stockProgress({ ...cursor, phase: 'stopped', stopText: '收到停止信号' }).text,
});

/**
 * 跑一步备货。
 *
 * 入参：
 *   client     平台客户端（需要 searchItems）
 *   cursor     当前游标
 *   rows       本地库当前行（挑积压用）
 *   deps       { applyShelf, markResult, ensureLocal } —— 全部由调用方注入，本层不碰库
 *   sleep      可中断等待
 *   isStopped  () => bool
 *   minSold    月销量门槛（缺数据显示为「放行」，与商品库同一口径）
 *
 * 返回 { action, stop, waitMs, cursor, message, writeCalls }
 *   action: backlog | search | skipped | failed | unknown | auth | page | idle | done | error
 */
export async function runStockStep({
  client, cursor = {}, rows = [], deps = {}, sleep = defaultSleep, isStopped = () => false,
  minSold = 0, pageSize = 20, maxRetries = 3,
} = {}) {
  const applyShelf = typeof deps.applyShelf === 'function' ? deps.applyShelf : null;
  const markResult = typeof deps.markResult === 'function' ? deps.markResult : null;
  const ensureLocal = typeof deps.ensureLocal === 'function' ? deps.ensureLocal : null;
  const cfg = normalizeStockConfig(cursor);
  const next = {
    ...cursor,
    ...cfg,
    seen: [...(cursor.seen || [])],
    tried: [...(cursor.tried || [])],
    pageItems: [...(cursor.pageItems || [])],
    pageExhausted: Boolean(cursor.pageExhausted),
    shelved: num(cursor.shelved),
    skipped: num(cursor.skipped),
    failed: num(cursor.failed),
    backlogPicked: num(cursor.backlogPicked),
    idleRounds: num(cursor.idleRounds),
    consecutiveFailures: num(cursor.consecutiveFailures),
  };
  let writeCalls = 0;

  const finish = (patch = {}) => {
    const out = { ...next, ...patch };
    const autoStop = patch.stop ? false : autoStopPatch(out);
    out.progress = stockProgress(out);
    return {
      action: String(patch.action || 'idle'),
      stop: Boolean(patch.stop) || autoStop,
      stopReason: String(patch.stopReason || (autoStop ? 'failures' : '')),
      waitMs: Math.max(0, num(patch.waitMs)),
      cursor: out,
      message: String((autoStop ? '' : patch.message) || out.progress.text),
      writeCalls,
    };
  };

  // 已经备够 -> 停（不空转、不白打搜索接口）。
  if (next.need > 0 && next.shelved >= next.need) {
    return finish({ action: 'done', stop: true, phase: 'done', message: stockProgress({ ...next, phase: 'done' }).text });
  }
  if (isStopped()) return finish(userStopPatch(next));
  if (!applyShelf) {
    return finish({
      action: 'error', stop: true, phase: 'stopped', stopReason: 'no_deps',
      stopText: '缺少加货架的执行依赖', message: '缺少加货架的执行依赖，未执行任何写入',
    });
  }

  // ---- 1) 积压优先：本地库「已入库未上架」的商品先消化一条 ----
  const row = pickStockBacklogRow(rows, { exclude: next.tried, maxRetries });
  if (row) {
    const rel = String(row.relItemId || '').trim();
    const dist = String(row.distributeItemId || '').trim();
    next.tried.push(rel);
    if (!dist) {
      // 缺分销商品 ID：拿空串去请求等于把货架关系写错，直接记失败并移出队列。
      const verdict = classifyBacklogOutcome({ state: 'failure', hasDistributeId: false, shelfFails: row.shelfFails, maxRetries });
      next.failed += 1;
      next.consecutiveFailures += 1;
      if (markResult) await markResult(rel, { state: 'failure', authRequired: false, detail: verdict.reason, fatal: true });
      return finish({
        action: 'failed', phase: next.phase, stop: false, waitMs: cfg.intervalMs,
        lastStep: STOCK_STEP.FAILED, lastDetail: verdict.reason,
        message: '积压「' + rel + '」缺少分销商品 ID，已移出自动队列（重试也不可能成功）',
      });
    }
    const gate = soldGate(row, minSold);
    if (!gate.ok) {
      // 零销量不上货架：把该行记一次失败移出队列，否则每一步都会重新挑到它。
      next.skipped += 1;
      if (markResult) await markResult(rel, { state: 'failure', authRequired: false, detail: '月销量低于门槛', fatal: true });
      return finish({
        action: 'skipped', phase: next.phase, stop: false, waitMs: cfg.intervalMs,
        lastStep: STOCK_STEP.SKIPPED, lastDetail: '月销量低于门槛',
        message: '积压「' + rel + '」月销量低于门槛（' + String(row.soldCount || '缺数据') + '），跳过并移出自动队列',
      });
    }
    let out;
    try {
      out = await applyShelf({
        relItemId: rel, distributeItemId: dist,
        commissionId: row.bestCommissionId || null, sellerName: row.seller || '',
      });
    } catch (e) {
      next.tried = next.tried.filter((x) => x !== rel);
      return finish({
        action: 'error', phase: next.phase, stop: false, waitMs: idleBackoffMs({ idleRounds: next.idleRounds, baseMs: cfg.intervalMs }),
        lastStep: STOCK_STEP.ERROR, lastDetail: String(e?.message || e),
        message: '积压加货架请求异常：' + String(e?.message || e).slice(0, 120) + '（不算失败次数，下一拍再试）',
      });
    }
    writeCalls += num(out && out.writeCalls);
    if (out && out.sessionInvalid) {
      return finish(sessionInvalidPatch(out.detail));
    }
    const decided = classifyBacklogOutcome({
      state: out && out.state ? out.state : 'unknown',
      authRequired: Boolean(out && out.authRequired),
      hasDistributeId: true,
      shelfFails: row.shelfFails,
      maxRetries,
    });
    if (markResult) {
      await markResult(rel, {
        state: out && out.state ? out.state : 'unknown',
        authRequired: Boolean(out && out.authRequired),
        detail: String((out && out.detail) || decided.reason || '').slice(0, 200),
        fatal: Boolean(decided.fatal && decided.kind !== 'shelved'),
      });
    }
    const patch = {
      action: 'backlog', phase: next.phase, waitMs: cfg.intervalMs,
      lastDetail: String((out && out.detail) || decided.reason || ''),
    };
    // 五类结论各自的「推进计数 + 步骤标记 + 文案」是纯映射，见 backlogVerdictPatch。
    Object.assign(patch, backlogVerdictPatch({ kind: decided.kind, rel, detail: patch.lastDetail, reason: decided.reason, next }));
    return finish(patch);
  }

  // ---- 2) 搜索备货：按关键词翻页，取一件没见过的去加货架 ----
  let picked = null;
  let pagesFetched = 0;
  while (!picked) {
    if (isStopped()) {
      return finish(userStopPatch(next));
    }
    const found = nextSearchItem(next.pageItems, { seen: next.seen, localIds: Array.isArray(deps.localIds) ? deps.localIds : [] });
    next.seen = [...new Set(next.seen.concat(found.seenIds))];
    if (found.item) { picked = found.item; break; }
    // 本页用尽：清空缓冲，翻下一页（翻页前节流；第 1 页不等）。
    next.pageItems = [];
    // 短页到底：上一页已是最后一页且页内商品已消费完毕，直接 idle 重置，别从第 1 页空打。
    if (next.pageExhausted) {
      next.pageNo = 0;
      next.pcursor = 0;
      next.pageExhausted = false;
      next.idleRounds += 1;
      const wait = idleBackoffMs({ idleRounds: next.idleRounds, baseMs: cfg.intervalMs });
      return finish({
        action: 'idle', phase: next.phase, stop: false, waitMs: wait,
        lastStep: STOCK_STEP.EMPTY,
        lastDetail: '关键词「' + next.keyword + '」短页商品已看完，本词搜到底',
        message: '关键词「' + next.keyword + '」搜到底，' + Math.round(wait / 1000) + ' 秒后重搜（连续空转 ' + next.idleRounds + ' 次）',
      });
    }
    if (next.pageNo >= cfg.maxPages) {
      const reachedPage = next.pageNo;
      next.pageNoNew += 1;
      next.idleRounds += 1;
      next.pageNo = 0;
      next.pcursor = 0;
      next.pageExhausted = false;
      const wait = idleBackoffMs({ idleRounds: next.idleRounds, baseMs: cfg.intervalMs });
      return finish({
        action: 'idle', phase: next.phase, stop: false, waitMs: wait,
        lastStep: STOCK_STEP.EMPTY,
        lastDetail: '关键词「' + next.keyword + '」翻到第 ' + reachedPage + ' 页（上限 ' + cfg.maxPages + '）仍没有可上架的新品',
        message: '关键词「' + next.keyword + '」已翻到页数上限仍没有可上架的新品，' + Math.round(wait / 1000) + ' 秒后重搜（连续空转 ' + next.idleRounds + ' 次）',
      });
    }
    if (next.pageNo > 0 && cfg.pageIntervalMs > 0) {
      const okWait = await waitSlice(sleep, cfg.pageIntervalMs, isStopped);
      if (!okWait) {
        return finish(userStopPatch(next));
      }
    }
    let res;
    try {
      res = await client.searchItems(buildSearchPayload({
        keyword: next.keyword, pcursor: next.pcursor, pageSize,
      }));
    } catch (e) {
      return finish({
        action: 'error', phase: next.phase, stop: false, waitMs: cfg.intervalMs,
        lastStep: STOCK_STEP.ERROR, lastDetail: String(e?.message || e),
        message: '搜索请求异常：' + String(e?.message || e).slice(0, 120) + '（下一拍再试）',
      });
    }
    pagesFetched += 1;
    if (!res || res.ok !== true) {
      return finish({
        action: 'error', phase: next.phase, stop: false, waitMs: cfg.intervalMs,
        lastStep: STOCK_STEP.ERROR,
        lastDetail: String((res && res.error && res.error.message) || '搜索失败'),
        message: '搜索失败：' + String((res && res.error && res.error.message) || '接口未成功') + '（下一拍再试）',
      });
    }
    const items = extractItems(res.value);
    next.pageNo += 1;
    if (!items.length) {
      // 平台正常应答但本页空：本词到底，下一拍从第 1 页重来（并累加空转计数）。
      const kind = classifyResponse(res.value);
      next.pageNo = 0;
      next.pcursor = 0;
      next.pageExhausted = false;
      next.pageItems = [];
      next.idleRounds += 1;
      const wait = idleBackoffMs({ idleRounds: next.idleRounds, baseMs: cfg.intervalMs });
      return finish({
        action: 'idle', phase: next.phase, stop: false, waitMs: wait,
        lastStep: STOCK_STEP.EMPTY,
        lastDetail: '关键词「' + next.keyword + '」本页没有商品（' + summarizeResponse(res.value) + '）',
        message: '关键词「' + next.keyword + '」搜到底（' + (kind === 'empty' ? '平台正常应答无商品' : summarizeResponse(res.value)) + '），'
          + Math.round(wait / 1000) + ' 秒后重搜（连续空转 ' + next.idleRounds + ' 次）',
      });
    }
    next.pageItems = items;
    if (items.length < pageSize) {
      // 短页 = 最后一页；本页挑完后直接 idle，不再从第 1 页空打。
      next.pcursor = 0;
      next.pageExhausted = true;
    } else {
      next.pcursor += items.length;
      next.pageExhausted = false;
    }
  }
  if (pagesFetched) next.idleRounds = 0;

  const rel = String(picked.relItemId || '').trim();
  const dist = String(picked.distributeItemId || '').trim();
  next.pageItems = next.pageItems.filter((x) => String((x && x.relItemId) || '') !== rel);
  next.tried.push(rel);
  const gate = soldGate(picked, minSold);
  if (!gate.ok) {
    next.skipped += 1;
    return finish({
      action: 'skipped', phase: next.phase, stop: false, waitMs: cfg.intervalMs,
      lastStep: STOCK_STEP.SKIPPED, lastDetail: '月销量低于门槛',
      message: '搜索到的「' + rel + '」月销量低于门槛（' + String(picked.soldCount || '缺数据') + '），跳过',
    });
  }
  let out;
  try {
    out = await applyShelf({
      relItemId: rel, distributeItemId: dist,
      commissionId: picked.bestCommissionId || null, sellerName: picked.seller || '',
    });
  } catch (e) {
    next.tried = next.tried.filter((x) => x !== rel);
    next.seen = next.seen.filter((x) => x !== rel);
    next.pageItems = [picked, ...next.pageItems];
    return finish({
      action: 'error', phase: next.phase, stop: false, waitMs: cfg.intervalMs,
      lastStep: STOCK_STEP.ERROR, lastDetail: String(e?.message || e),
      message: '加货架请求异常：' + String(e?.message || e).slice(0, 120) + '（不算失败次数，下一拍再试）',
    });
  }
  writeCalls += num(out && out.writeCalls);
  if (out && out.sessionInvalid) {
    return finish(sessionInvalidPatch(out.detail));
  }
  const state = out && out.state ? out.state : 'unknown';
  const detail = String((out && out.detail) || '').slice(0, 200);
  if (ensureLocal) await ensureLocal(picked); // 先建行：markShelfResult 对缺行是空操作
  if (state === 'success') {
    next.shelved += 1;
    next.consecutiveFailures = 0;
    if (markResult) await markResult(rel, { state: 'success', authRequired: false, detail: '', fatal: false });
    return finish({
      action: 'search', phase: next.phase, stop: false, waitMs: cfg.intervalMs,
      lastStep: STOCK_STEP.SEARCH, lastDetail: '',
      message: '备货加货架：' + rel + (picked.title ? '（' + picked.title + '）' : '') + '，本批已上货架 ' + next.shelved + '/' + next.need,
    });
  }
  next.consecutiveFailures += 1;
  if (state === 'unknown') {
    if (markResult) await markResult(rel, { state: 'unknown', authRequired: false, detail, fatal: true });
    return finish({
      action: 'unknown', phase: next.phase, stop: false, waitMs: cfg.intervalMs,
      lastStep: STOCK_STEP.UNKNOWN, lastDetail: detail,
      message: '「' + rel + '」结果未知，未重发写请求，已标「待确认」：' + detail,
    });
  }
  if (out && out.authRequired) {
    next.skipped += 1;
    if (markResult) await markResult(rel, { state: 'failure', authRequired: true, detail, fatal: true });
    return finish({
      action: 'auth', phase: next.phase, stop: false, waitMs: cfg.intervalMs,
      lastStep: STOCK_STEP.AUTH, lastDetail: detail,
      message: '「' + rel + '」需要你到快手侧手动上架一次完成授权（已永久跳过）',
    });
  }
  next.failed += 1;
  if (markResult) await markResult(rel, { state: 'failure', authRequired: false, detail, fatal: false });
  return finish({
    action: 'failed', phase: next.phase, stop: false, waitMs: cfg.intervalMs,
    lastStep: STOCK_STEP.FAILED, lastDetail: detail,
    message: '备货失败：' + rel + ' ' + detail,
  });
}

export { STOCK_DEFAULTS, STOCK_STEP };
