// 选品编排：分页搜索 + "按 ID 搜一遍再匹配" 的逐条验证导入。
//
// 两段都写成"注入依赖的纯编排"（client / 停止判定 / 进度回调 / 节流等待全由调用方给），
// 这样测试用进程内替身就能复现全部边界（满页续翻、空页到底、翻页上限、月销 0 跳过、
// 固定区满、单条异常不击穿整批），不需要真实账号，也不需要真的等节流。
//
// 停止语义用**返回 null** 表达，与既有任务链一致：配置了停止就不要 emit 任何结果，
// 免得旧回调把按钮状态/弹窗又刷回来。
import { ok, fail, appError, isOk } from './result.mjs';
import {
  PAGE_SIZE, MAX_PAGES, MIN_SOLD_DEFAULT,
  buildSearchPayload, extractItems, classifyResponse, summarizeResponse,
  filterItems, soldGate, rangeBound,
} from './catalog.mjs';

/**
 * 按页抓取搜索结果，抓完再做一次本地兜底过滤。
 *
 * hasMore 判定（三条必须同时满足，缺一条即到底）：
 *   - 本页原始条数必须满一页（不满即到底）；
 *   - 至少抓到了一页；
 *   - 撞上翻页上限不算到底：maxPages 只是单次上限，游标已推进，仍可续抓。
 *
 * 返回：
 *   ok({ items, fetchedPages, hasMore, nextCursor, emptyKind, emptyNote, rawCount })
 *   fail(error)  某一页请求失败（保留失败原因，不伪装成"到底"）
 *   null         被停止
 */
export async function paginateSearch({
  client, isStopped = () => false, keyword = '', channelId, orderType = 0, orderVal = 0,
  tagCodes = [], priceMin = null, priceMax = null, commissionMin = null, commissionMax = null,
  soldMin = null, soldMax = null, startCursor = 0, maxPages = MAX_PAGES, pageSize = PAGE_SIZE,
} = {}) {
  if (!client || typeof client.searchItems !== 'function') {
    return appError('BAD_REQUEST', '缺少可用的平台客户端');
  }
  const cap = Math.max(1, Math.trunc(Number(maxPages) || MAX_PAGES));
  const size = Math.max(1, Math.trunc(Number(pageSize) || PAGE_SIZE));
  const all = [];
  let cursor = Math.max(0, Math.trunc(Number(startCursor) || 0));
  let fetchedPages = 0;
  let lastPageCount = 0;
  let emptyKind = '';
  let emptyNote = '';

  for (let page = 0; page < cap; page += 1) {
    if (isStopped()) return null;
    const res = await client.searchItems(buildSearchPayload({
      keyword, channelId, orderType, orderVal, tagCodes,
      priceMin, priceMax, commissionMin, commissionMax, soldMin, soldMax,
      pcursor: cursor, pageSize: size,
    }));
    if (!isOk(res)) return res;

    const resp = res.value;
    const items = extractItems(resp);
    lastPageCount = items.length;
    if (!items.length) {
      // 只记第一次返空的诊断，后面的空页不再覆盖它（第一页最能说明问题）。
      if (!emptyKind) {
        const k = classifyResponse(resp);
        if (fetchedPages === 0 || k !== 'empty') {
          emptyKind = k;
          emptyNote = summarizeResponse(resp);
        }
      }
      break;
    }
    all.push(...items);
    fetchedPages += 1;
    if (items.length < size) break;
    cursor += items.length;
  }

  const filtered = filterItems(all, { priceMin, priceMax, commissionMin, commissionMax, soldMin, soldMax });
  const hasMore = lastPageCount >= size && fetchedPages >= 1;
  return ok({
    items: filtered,
    rawCount: all.length,
    fetchedPages,
    hasMore,
    nextCursor: cursor,
    emptyKind,
    emptyNote,
  });
}

/**
 * 逐条"用 ID 当关键词搜一次 → 匹配 relItemId → 落库"。
 *
 * 与关键词搜索的区别：这条链的输入是用户手里的链接/ID，平台必须确认这个 ID 真实存在
 * 且可分销，所以每条都要真的搜一次、真的匹配回来，不能"看起来像数字就入库"。
 *
 * 参数：
 *   target        'local' 进本地库 / 'fixed' 进固定区（固定区有"满"的概念）
 *   existingIds   已存在的 id 集合（调用方从对应库读出，避免重复入库）
 *   throttleMs    逐条之间的等待毫秒数（可中断：每片都查停止）
 *   sleep         等待实现（测试注入瞬时版本，生产用真实定时器）
 *   addLocal / addFixed 落库函数（返回 Result 或 { added, reason }）
 *
 * 返回 ok({ success, skipped, invalid, full, zeroSales, failures, total }) 或 null（被停止）。
 * full / zeroSales 只在非空时出现（保持旧调用方 result.full || [] 的兼容口径）。
 */
export async function importByVerification({
  client, ids, target = 'local', existingIds = null, throttleMs = 1000, sleep = null,
  onProgress = () => {}, isStopped = () => false, addLocal = null, addFixed = null,
  minSold = MIN_SOLD_DEFAULT, isFull = null,
} = {}) {
  if (!client || typeof client.searchItems !== 'function') {
    return appError('BAD_REQUEST', '缺少可用的平台客户端');
  }
  const list = (Array.isArray(ids) ? ids : []).map((x) => String(x ?? '').trim()).filter(Boolean);
  const total = list.length;
  const existing = existingIds instanceof Set
    ? new Set([...existingIds].map((x) => String(x)))
    : new Set((Array.isArray(existingIds) ? existingIds : []).map((x) => String(x)));

  const success = [];
  const skipped = [];
  const invalid = [];
  const full = [];
  const zeroSales = [];
  const failures = [];

  const waitSlice = async (ms) => {
    let remain = Math.max(0, Math.trunc(Number(ms) || 0));
    const step = typeof sleep === 'function' ? sleep : ((n) => new Promise((r) => { setTimeout(r, n); }));
    while (remain > 0) {
      if (isStopped()) return false;
      const slice = Math.min(1000, remain);
      await step(slice);
      remain -= slice;
    }
    return true;
  };

  for (let i = 0; i < total; i += 1) {
    if (isStopped()) return null;
    const rid = list[i];
    onProgress('正在验证 ' + (i + 1) + '/' + total + '…');

    if (existing.has(rid)) {
      skipped.push(rid);
    } else {
      const res = await client.searchItems(buildSearchPayload({ keyword: rid, pageSize: PAGE_SIZE }));
      if (!isOk(res)) {
        // 单条失败不该击穿整批：记下可读原因，继续下一条。
        invalid.push(rid);
        failures.push({ id: rid, reason: '验证请求失败：' + (res.error?.message || '未知错误') });
      } else {
        const matched = extractItems(res.value).find((it) => String(it.relItemId) === rid) || null;
        if (!matched) {
          invalid.push(rid);
          failures.push({ id: rid, reason: '未找到该商品（可能已失效或不可分销）' });
        } else {
          const gate = soldGate(matched, minSold);
          if (!gate.ok) {
            zeroSales.push(rid);
            failures.push({ id: rid, reason: '月销量小于 ' + Math.max(1, Math.trunc(minSold)) + '，已跳过' });
          } else if (target === 'fixed') {
            const out = typeof addFixed === 'function' ? await addFixed(matched) : { ok: false, reason: 'unavailable' };
            if (out && out.reason === 'full') {
              full.push(rid);
              failures.push({ id: rid, reason: '固定商品区已满' });
            } else if (out && out.reason === 'exists') {
              skipped.push(rid);
            } else if (!out || out.added === false || out.ok === false) {
              // addFixed 无 ok 字段，旧写法恒假把 exists/invalid 都算成功，按真实语义收口。
              invalid.push(rid);
              failures.push({ id: rid, reason: '写入固定区失败：' + (out?.reason || '未知错误') });
            } else {
              existing.add(rid);
              success.push(rid);
            }
          } else {
            const out = typeof addLocal === 'function'
              ? await addLocal(matched)
              : { added: false, reason: 'unavailable' };
            if (out && out.reason === 'zero_sales') {
              zeroSales.push(rid);
              failures.push({ id: rid, reason: '月销量小于 ' + Math.max(1, Math.trunc(minSold)) + '，已跳过' });
            } else if (out && out.reason === 'exists') {
              skipped.push(rid);
            } else if (!out || out.added === false || out.ok === false) {
              invalid.push(rid);
              failures.push({ id: rid, reason: '写入本地库失败：' + String(out?.reason || 'unknown') });
            } else {
              existing.add(rid);
              success.push(rid);
            }
          }
        }
      }
    }

    if (isStopped()) return null;
    if (i < total - 1 && Number(throttleMs) > 0) {
      const finished = await waitSlice(throttleMs);
      if (!finished) return null;
    }
  }

  if (isStopped()) return null;
  const payload = {
    total, success, skipped, invalid, failures,
    // 固定区"满"与水位数无关地保留给调用方判断是否要提示用户清理
    fixedFull: Boolean(isFull && isFull()),
  };
  if (full.length) payload.full = full;
  if (zeroSales.length) payload.zeroSales = zeroSales;
  return ok(payload);
}

/** 逐条验证一个小工具：单条 ID 添加（固定区单条入口、链接导入单条重试用）。 */
export async function verifyOneById({ client, id, minSold = MIN_SOLD_DEFAULT } = {}) {
  if (!client || typeof client.searchItems !== 'function') {
    return appError('BAD_REQUEST', '缺少可用的平台客户端');
  }
  const rid = String(id ?? '').trim();
  if (!rid) return appError('BAD_REQUEST', '商品 ID 不能为空');
  const res = await client.searchItems(buildSearchPayload({ keyword: rid, pageSize: PAGE_SIZE }));
  if (!isOk(res)) return res;
  const matched = extractItems(res.value).find((it) => String(it.relItemId) === rid) || null;
  if (!matched) {
    return appError('ITEM_NOT_FOUND', '商品 ID ' + rid + ' 未找到（可能已失效或不可分销）');
  }
  const gate = soldGate(matched, minSold);
  if (!gate.ok) {
    return appError('SOLD_BELOW_MIN', '该商品月销量为 0，已跳过（不加入固定清单）');
  }
  return ok(matched);
}

/** 归一化区间入参（路由层用，避免把 "abc" 当成筛选条件发给平台）。 */
export function normalizeRanges(input = {}) {
  return {
    priceMin: rangeBound(input.priceMin),
    priceMax: rangeBound(input.priceMax),
    commissionMin: rangeBound(input.commissionMin),
    commissionMax: rangeBound(input.commissionMax),
    soldMin: rangeBound(input.soldMin),
    soldMax: rangeBound(input.soldMax),
  };
}

/** 结果集摘要（只给界面用的计数，不含平台原文）。 */
export function summarizeResults(result) {
  if (!result) return { total: 0, added: 0 };
  return {
    total: Number(result.total) || 0,
    success: (result.success || []).length,
    skipped: (result.skipped || []).length,
    invalid: (result.invalid || []).length,
    zeroSales: (result.zeroSales || []).length,
    full: (result.full || []).length,
  };
}

export { fail };
