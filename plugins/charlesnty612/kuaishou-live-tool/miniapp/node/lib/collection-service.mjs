// 采集的执行层：跑一个筛选组 = 翻页 → 去重 → 交回「这一页可以入库的商品」。
//
// 分工：这里只做「读平台 + 判重」，写本地库由调用方做（本地库只有一个写入入口）。
// 这样「入库了多少、跳过多少」两边不会各算一套：本层给出 accept 列表与去重计数，
// 入库结果（新增/已存在/零销量/无效）由本地库写入层返回，调用方合并。
//
// 三条不能让步的口径：
//   1) 翻页节流从第 2 页才等（第 1 页不等），否则每次搜索都白等一个间隔；
//   2) 平台返空要分三类：no_body / biz_error 是**故障**（走退避重试），
//      empty / malformed 才是「这一组到底了」（可以换组），不能混成一个「搜完了」；
//   3) 连续若干页没有新品就提前结束本组，不空翻到页数上限——空翻只是在烧配额。
import { ok, isOk } from './result.mjs';
import {
  PAGE_SIZE, PAGES_PER_GROUP, MAX_CONSECUTIVE_NO_NEW,
  partitionPage, classifyCollectionError, normalizeRhythm, RHYTHM_DEFAULTS,
} from './collection.mjs';
import { buildSearchPayload, extractItems, classifyResponse, summarizeResponse, PAGE_SIZE as CATALOG_PAGE_SIZE } from './catalog.mjs';

/** 本组结束的原因（给日志与状态用，界面据此说人话）。 */
export const GROUP_RESULT = Object.freeze({
  OK: 'ok',              // 正常跑完（短页 / 到页数上限）
  NO_NEW: 'no_new',      // 连续多页没有新品（本组已饱和）
  EMPTY: 'empty',        // 平台正常应答但没有商品（本组到底）
  ZERO_DATA: 'zero_data',// 一页数据都没拿到（接口整体零数据）
  ERROR: 'error',        // 请求失败（已分类）
  STOPPED: 'stopped',    // 被停止打断
});

/**
 * 跑一个筛选组。
 *
 * 入参：
 *   client       平台客户端（只需 searchItems）
 *   keyword      关键词
 *   spec         组规格（channelId / 区间 / 标签 / 排序）
 *   existingIds  本地库已有 relItemId 集合
 *   seen         本词已见过的 relItemId（跨组共享，避免同一件货在两组各搜一次又各入一次）
 *   sleep        可中断等待（测试注入瞬时版本）
 *   isStopped    () => bool，每页与每片等待都查
 *   rhythm       节奏（毫秒）
 *
 * 返回 { status, items, fetched, duplicate, repeated, invalid, pages, emptyKind, emptyNote, error }。
 * status=error 时 error 里带 kind（session/rate_limit/network/platform/unknown）。
 */
export async function collectOneGroup({
  client, keyword = '', spec = {}, existingIds = new Set(), seen = new Set(),
  sleep = null, isStopped = () => false, rhythm = RHYTHM_DEFAULTS,
  maxPages = PAGES_PER_GROUP, pageSize = CATALOG_PAGE_SIZE || PAGE_SIZE,
} = {}) {
  const out = {
    status: GROUP_RESULT.OK, items: [], fetched: 0, duplicate: 0, repeated: 0, invalid: 0,
    pages: 0, emptyKind: '', emptyNote: '', error: null,
  };
  if (!client || typeof client.searchItems !== 'function') {
    out.status = GROUP_RESULT.ERROR;
    out.error = { kind: 'unknown', retryable: false, stop: false, detail: '缺少可用的平台客户端' };
    return out;
  }
  const r = normalizeRhythm(rhythm);
  const step = typeof sleep === 'function' ? sleep : ((ms) => new Promise((res) => { setTimeout(res, ms); }));
  const cap = Math.max(1, Math.trunc(Number(maxPages) || PAGES_PER_GROUP));
  const size = Math.max(1, Math.trunc(Number(pageSize) || PAGE_SIZE));
  const have = existingIds instanceof Set ? existingIds : new Set(existingIds || []);
  const seenSet = seen instanceof Set ? seen : new Set(seen || []);
  const accepted = [];
  let cursor = 0;
  let noNewStreak = 0;

  for (let page = 1; page <= cap; page += 1) {
    if (isStopped()) { out.status = GROUP_RESULT.STOPPED; break; }
    // 第 1 页不等：等待的目的是给平台喘口气，不是在每次搜索前白等。
    if (page > 1 && r.searchIntervalMs > 0) {
      if (!(await waitSlice(step, r.searchIntervalMs, isStopped))) { out.status = GROUP_RESULT.STOPPED; break; }
    }
    const res = await client.searchItems(buildSearchPayload({
      keyword,
      channelId: spec.channelId,
      orderType: spec.orderType,
      orderVal: spec.orderVal,
      tagCodes: spec.tagCodes,
      priceMin: spec.priceMin ?? null,
      priceMax: spec.priceMax ?? null,
      commissionMin: spec.commissionMin ?? null,
      commissionMax: spec.commissionMax ?? null,
      pcursor: cursor,
      pageSize: size,
    }));
    if (!isOk(res)) {
      out.status = GROUP_RESULT.ERROR;
      out.error = classifyCollectionError(res.error);
      break;
    }
    const items = extractItems(res.value);
    out.pages = page;
    if (!items.length) {
      const kind = classifyResponse(res.value);
      out.emptyKind = kind;
      out.emptyNote = summarizeResponse(res.value);
      // 平台拒绝 / 空响应体不是「搜完了」：走故障路径退避重试，且**不推进**组进度。
      if (kind === 'no_body' || kind === 'biz_error') {
        out.status = GROUP_RESULT.ERROR;
        out.error = { kind: kind === 'no_body' ? 'network' : 'platform', retryable: true, stop: false, detail: out.emptyNote };
      } else {
        out.status = page === 1 ? GROUP_RESULT.ZERO_DATA : GROUP_RESULT.EMPTY;
      }
      break;
    }
    out.fetched += items.length;
    const part = partitionPage(items, { existing: have, seen: seenSet });
    out.duplicate += part.duplicate.length;
    out.repeated += part.repeated.length;
    out.invalid += part.invalid.length;
    if (part.accept.length) accepted.push(...part.accept);
    noNewStreak = part.accept.length ? 0 : noNewStreak + 1;
    if (items.length < size) break;                       // 短页 = 到底
    if (noNewStreak >= MAX_CONSECUTIVE_NO_NEW) {          // 连续无新品 = 已饱和
      out.status = GROUP_RESULT.NO_NEW;
      break;
    }
    cursor += items.length;
  }

  out.items = accepted;
  if (out.status === GROUP_RESULT.OK && !out.fetched) out.status = GROUP_RESULT.ZERO_DATA;
  return out;
}

/**
 * 分片等待：每片最多 1 秒，片间检查停止标志。
 * 直接把 30 秒 sleep 一段过完，停止请求要等半分钟才生效——用户会以为「点了没反应」。
 */
export async function waitSlice(sleep, ms, isStopped = () => false) {
  let remain = Math.max(0, Math.trunc(Number(ms) || 0));
  if (!remain) return !isStopped();
  const step = typeof sleep === 'function' ? sleep : ((n) => new Promise((res) => { setTimeout(res, n); }));
  while (remain > 0) {
    if (isStopped()) return false;
    const slice = Math.min(1000, remain);
    await step(slice);
    remain -= slice;
  }
  return !isStopped();
}

/** 采集结果的合并口径：把「本组读到的」与「本地库写入返回的」合成一份计数。 */
export function mergeGroupCounts(groupOut = {}, addOut = null) {
  const added = addOut && Array.isArray(addOut.added) ? addOut.added.length : 0;
  const exists = addOut && Array.isArray(addOut.exists) ? addOut.exists.length : 0;
  const zero = addOut && Array.isArray(addOut.zeroSales) ? addOut.zeroSales.length : 0;
  const invalid = (addOut && Array.isArray(addOut.invalid) ? addOut.invalid.length : 0) + (Number(groupOut.invalid) || 0);
  return {
    fetched: Number(groupOut.fetched) || 0,
    accepted: added,
    duplicate: (Number(groupOut.duplicate) || 0) + exists,
    repeated: Number(groupOut.repeated) || 0,
    belowMin: zero,
    invalid,
  };
}

/** 组结果的日志措辞（一处定义，界面与日志不各写一份）。 */
export function describeGroup({ status, keyword = '', groupLabel = '', counts = {} } = {}) {
  const head = '「' + keyword + '」' + (groupLabel ? '·' + groupLabel : '');
  if (status === GROUP_RESULT.ZERO_DATA) return head + '：平台一条数据都没返回（接口可能被限制，按退避档等待）';
  if (status === GROUP_RESULT.EMPTY) return head + '：本组已搜到底（平台正常应答，没有更多商品）';
  if (status === GROUP_RESULT.NO_NEW) {
    return head + '：连续 ' + MAX_CONSECUTIVE_NO_NEW + ' 页无新品，本组已饱和（读到 ' + (counts.fetched || 0)
      + ' 条，入库 ' + (counts.accepted || 0) + ' 条）';
  }
  if (status === GROUP_RESULT.ERROR) return head + '：请求失败';
  if (status === GROUP_RESULT.STOPPED) return head + '：已中断';
  return head + '：读到 ' + (counts.fetched || 0) + ' 条，入库 ' + (counts.accepted || 0)
    + ' 条，跳过 ' + ((counts.duplicate || 0) + (counts.repeated || 0) + (counts.belowMin || 0) + (counts.invalid || 0)) + ' 条';
}

export { ok };
