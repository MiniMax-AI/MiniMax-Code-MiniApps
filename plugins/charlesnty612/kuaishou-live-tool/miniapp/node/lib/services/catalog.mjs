// 选品服务：搜索/筛选/入库/固定区/授权标记
// 从 domain.mjs 纯搬迁，无行为变更。只依赖 ports / store / 纯工具，不 import 其它服务。
import { ok, fail, isOk, AppError } from '../result.mjs';
import { CatalogStore, FIXED_MAX, ADD_REASONS } from '../catalog-store.mjs';
import { paginateSearch, importByVerification, verifyOneById, normalizeRanges } from '../catalog-service.mjs';
import {
  channelIdFor, sortSpecFor, tagCodesFor, sameSearchQuery, parseFixedIdText, parseLinkOrIdText,
  filterItems, sortItems, MIN_SOLD_DEFAULT, MAX_PAGES, CATEGORIES, ITEM_TAGS, SORTS, LOCAL_SORTS,
} from '../catalog.mjs';
import { buildSearchView } from '../shared/catalog-view.mjs';

const SEARCH_NOTE_TEXT = Object.freeze({
  empty: '平台返回 0 条结果（这个关键词/筛选组合下确实没有可分销商品）',
  biz_error: '平台返回业务错误，未取到商品（不是"已经搜索到底"）',
  no_body: '平台没有返回内容（空响应/网络截断），请重试',
  malformed: '平台返回的结构无法识别，未取到商品',
});

export function createCatalogService(deps) {
  const { catalogStore, clientFactory, cookiesFor, emit, importSleep, importThrottleMs, log, now, registerAbort, requireAccount, runExclusive, searchStates } = deps;

  function svc_searchView(id) {
    return buildSearchView(searchStates.get(id), catalogStore.localIds(id));
  }

  /** C1：关键词搜索（按页累加，可从上次游标继续抓）。 */
  async function svc_searchCatalog(params = {}) {
    const { id, error } = requireAccount(params.accountId);
    if (error) return fail(error);
    const keyword = String(params.keyword ?? '').trim();
    if (!keyword) return fail(new AppError('BAD_REQUEST', '请输入搜索关键词'));
    const cookies = await cookiesFor(id);
    if (!cookies) {
      return fail(new AppError('NO_COOKIES', '该账号本机没有登录态，请先扫码授权后再搜索'));
    }
    const ranges = normalizeRanges(params);
    const sortSpec = sortSpecFor(params.sort);
    const channelId = channelIdFor(params.category);
    const tagCodes = tagCodesFor(params.tags);
    const startCursor = Math.max(0, Math.trunc(Number(params.pcursor) || 0));
    const maxPages = Math.max(1, Math.min(MAX_PAGES, Math.trunc(Number(params.maxPages) || MAX_PAGES)));
    // P3-4：换关键词/换筛选后旧 pcursor 属于另一查询，必须归零，避免跨查询混拼结果。
    const curQuery = { keyword, channelId, orderType: sortSpec.orderType, orderVal: sortSpec.orderVal, tagCodes, ranges };
    const prev = searchStates.get(id);
    const effectiveCursor = startCursor > 0 && (!prev || !sameSearchQuery(prev, curQuery)) ? 0 : startCursor;

    return runExclusive(id, { label: '选品搜索' }, async () => {
      let stopped = false;
      const off = registerAbort(id, () => { stopped = true; });
      try {
        const client = clientFactory({ accountId: id, cookies, signal: undefined });
        const res = await paginateSearch({
          client, isStopped: () => stopped, keyword, channelId,
          orderType: sortSpec.orderType, orderVal: sortSpec.orderVal, tagCodes,
          priceMin: ranges.priceMin, priceMax: ranges.priceMax,
          commissionMin: ranges.commissionMin, commissionMax: ranges.commissionMax,
          soldMin: ranges.soldMin, soldMax: ranges.soldMax,
          startCursor: effectiveCursor, maxPages,
        });
        if (!res) return ok({ stopped: true, message: '已停止搜索' });
        if (!isOk(res)) {
          await log(id, 'warn', 'catalog_search_failed', '选品搜索失败：' + res.error.message);
          return res;
        }
        const v = res.value;
        const items = effectiveCursor > 0 && prev ? prev.items.concat(v.items) : v.items.slice();
        const state = {
          keyword, channelId, tagCodes, ranges,
          sort: params.sort || '', orderType: sortSpec.orderType, orderVal: sortSpec.orderVal,
          items, shown: null, filters: null, sortBy: 'platform',
          fetchedPages: v.fetchedPages, hasMore: v.hasMore, nextCursor: v.nextCursor,
          emptyKind: v.emptyKind, emptyNote: v.emptyNote, at: now(),
        };
        searchStates.set(id, state);
        const note = v.emptyKind ? (SEARCH_NOTE_TEXT[v.emptyKind] || '') : '';
        await log(id, v.items.length ? 'info' : 'warn', 'catalog_search',
          '选品搜索「' + keyword + '」：' + items.length + ' 个商品'
          + (v.hasMore ? '（还有更多）' : '（已到底）') + (note ? '；' + note : ''),
          { pages: v.fetchedPages, count: items.length, emptyKind: v.emptyKind || '' });
        return ok({ ...svc_searchView(id), note });
      } finally {
        off();
      }
    });
  }

  /** C2：本地筛选与本地排序（纯本地计算，不请求平台）。 */
  async function svc_refineCatalog({ accountId, filters = {}, sortBy = 'platform' } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const s = searchStates.get(id);
    if (!s || !s.items.length) {
      return fail(new AppError('EMPTY_SEARCH', '还没有搜索结果，请先搜索再筛选'));
    }
    const ranges = normalizeRanges(filters || {});
    let items;
    try {
      items = filterItems(s.items, ranges);
    } catch (e) {
      return fail(new AppError('BAD_ITEMS', '筛选失败：' + (e?.message || String(e))));
    }
    const sorted = sortItems(items, sortBy);
    s.shown = sorted;
    s.filters = ranges;
    s.sortBy = sortBy;
    await log(id, 'info', 'catalog_refine',
      '本地筛选：' + sorted.length + '/' + s.items.length + ' 个商品符合条件（未请求平台）',
      { shown: sorted.length, total: s.items.length });
    return ok(svc_searchView(id));
  }

  /** C3：把搜索结果里的商品加入本地库（幂等：已在库的直接跳过）。 */
  async function svc_addToLocal({ accountId, ids = [] } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const wanted = [...new Set((Array.isArray(ids) ? ids : [ids]).map((x) => String(x ?? '').trim()).filter(Boolean))];
    if (!wanted.length) return fail(new AppError('BAD_REQUEST', '请先勾选要加入本地库的商品'));
    const s = searchStates.get(id);
    const byId = new Map((s ? s.items : []).map((it) => [String(it.relItemId), it]));
    const picked = [];
    const missing = [];
    for (const rid of wanted) {
      const it = byId.get(rid);
      if (it) picked.push(it); else missing.push(rid);
    }
    const out = await catalogStore.addLocalMany(id, picked, { addedFrom: 'search' });
    const failures = [
      ...missing.map((rid) => ({ id: rid, reason: '不在本次搜索结果中（请重新搜索后再入库）' })),
      ...out.zeroSales.map((rid) => ({ id: rid, reason: '月销量小于 ' + MIN_SOLD_DEFAULT + '，已跳过' })),
    ];
    await log(id, 'info', 'catalog_add_local',
      '加入本地库：新增 ' + out.added.length + ' 件，已在库跳过 ' + out.exists.length + ' 件'
      + (out.zeroSales.length ? '，月销为 0 跳过 ' + out.zeroSales.length + ' 件' : ''),
      { added: out.added.length, exists: out.exists.length, zeroSales: out.zeroSales.length });
    return ok({
      added: out.added.length,
      addedIds: out.added,
      skipped: out.exists,
      zeroSales: out.zeroSales,
      missing,
      failures,
      search: svc_searchView(id),
      catalog: catalogStore.snapshot(id),
    });
  }

  /**
   * C4 / C5：粘贴文本导入。
   * mode='link' 走"链接或 ID"（每个 token 里抽 6 位以上数字），target='fixed' 只认纯数字。
   * 每条都真的搜一次并匹配 relItemId，月销量 < 1 的跳过。
   */
  async function svc_importIds({ accountId, text = '', target = 'local', mode = 'link', throttleMs = null } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const asFixed = target === 'fixed';
    const raw = String(text ?? '');
    const useStrict = asFixed || mode === 'plain';
    const ids = useStrict ? parseFixedIdText(raw) : parseLinkOrIdText(raw);
    if (!ids.length) {
      return fail(new AppError('BAD_REQUEST', useStrict
        ? '没有识别出商品 ID：固定商品区只接受纯数字 ID（每行一个或逗号分隔）'
        : '没有识别出商品 ID：请粘贴商品链接或商品 ID（需含 6 位以上数字）'));
    }
    if (ids.length > 300) {
      return fail(new AppError('BAD_REQUEST', '一次最多导入 300 个商品 ID，请分批粘贴（当前 ' + ids.length + ' 个）'));
    }
    const cookies = await cookiesFor(id);
    if (!cookies) {
      return fail(new AppError('NO_COOKIES', '该账号本机没有登录态，请先扫码授权后再导入'));
    }
    const existing = asFixed ? catalogStore.fixedIds(id) : catalogStore.localIds(id);

    return runExclusive(id, { label: asFixed ? '批量导入固定商品' : '按链接/ID 导入本地库' }, async () => {
      let stopped = false;
      const off = registerAbort(id, () => { stopped = true; });
      try {
        const client = clientFactory({ accountId: id, cookies, signal: undefined });
        const throttle = throttleMs === null ? importThrottleMs : Math.max(0, Number(throttleMs) || 0);
        const sleep = importSleep || ((ms) => new Promise((r) => { setTimeout(r, ms); }));
        const res = await importByVerification({
          client, ids, target: asFixed ? 'fixed' : 'local', existingIds: existing,
          throttleMs: throttle, sleep, isStopped: () => stopped,
          onProgress: (message) => emit('catalog-progress', { accountId: id, message }),
          addLocal: (item) => catalogStore.addLocal(id, item, { addedFrom: 'link' }),
          addFixed: (item) => catalogStore.addFixed(id, {
            relItemId: item.relItemId, title: item.title, price: item.price,
          }),
          minSold: MIN_SOLD_DEFAULT,
          isFull: () => catalogStore.fixedCount(id) >= FIXED_MAX,
        });
        if (!res) return ok({ stopped: true, message: '已停止导入' });
        if (!isOk(res)) return res;
        const v = res.value;
        const summary = '新增 ' + v.success.length + ' 个，已存在 ' + v.skipped.length + ' 个'
          + (v.invalid.length ? '，无效 ' + v.invalid.length + ' 个' : '')
          + (v.zeroSales && v.zeroSales.length ? '，月销为 0 跳过 ' + v.zeroSales.length + ' 个' : '')
          + ((v.full && v.full.length) ? '，固定区已满 ' + v.full.length + ' 个' : '');
        await log(id, 'info', asFixed ? 'catalog_import_fixed' : 'catalog_import_local',
          (asFixed ? '批量导入固定商品' : '按链接/ID 导入本地库') + '：' + summary,
          { total: v.total, success: v.success.length, invalid: v.invalid.length });
        return ok({
          target: asFixed ? 'fixed' : 'local',
          total: v.total,
          success: v.success,
          skipped: v.skipped,
          invalid: v.invalid,
          zeroSales: v.zeroSales || [],
          full: v.full || [],
          failures: v.failures || [],
          summary,
          catalog: catalogStore.snapshot(id),
        });
      } finally {
        off();
      }
    });
  }

  /** C5：固定区单条添加（同样先按 ID 验证、同样过月销门槛）。 */
  async function svc_addFixedOne({ accountId, relItemId = '' } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const rid = String(relItemId ?? '').trim();
    if (!rid) return fail(new AppError('BAD_REQUEST', '请输入商品 ID'));
    if (!/^\d+$/.test(rid)) return fail(new AppError('BAD_REQUEST', '商品 ID 必须是纯数字'));
    const cookies = await cookiesFor(id);
    if (!cookies) return fail(new AppError('NO_COOKIES', '该账号本机没有登录态，请先扫码授权后再添加'));

    return runExclusive(id, { label: '添加固定商品' }, async () => {
      let stopped = false;
      const off = registerAbort(id, () => { stopped = true; });
      try {
        if (catalogStore.fixedIds(id).has(rid)) {
          return ok({ added: false, exists: true, message: '该商品已在固定商品区（未重复添加）', catalog: catalogStore.snapshot(id) });
        }
        const client = clientFactory({ accountId: id, cookies, signal: undefined });
        const verified = await verifyOneById({ client, id: rid, minSold: MIN_SOLD_DEFAULT });
        if (stopped) return ok({ stopped: true, message: '已停止' });
        if (!isOk(verified)) {
          await log(id, 'warn', 'catalog_fixed_verify_failed', verified.error.message);
          return verified;
        }
        const item = verified.value;
        const written = await catalogStore.addFixed(id, { relItemId: rid, title: item.title, price: item.price });
        if (written.reason === ADD_REASONS.FULL) {
          return fail(new AppError('FIXED_FULL',
            '固定商品区最多 ' + FIXED_MAX + ' 个，请先在下方固定清单里删除一些再添加'));
        }
        await log(id, 'info', 'catalog_fixed_add', '固定商品添加成功：' + String(item.title || rid).slice(0, 40));
        return ok({
          added: written.added,
          exists: written.reason === ADD_REASONS.EXISTS,
          item: { relItemId: rid, title: item.title, price: item.price },
          message: written.added ? '已加入固定商品区' : '该商品已在固定商品区（未重复添加）',
          catalog: catalogStore.snapshot(id),
        });
      } finally {
        off();
      }
    });
  }

  /** C6：本地库视图（表格数据 + 计数 + 上限）。 */
  async function svc_listCatalog({ accountId } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const view = catalogStore.snapshot(id);
    return ok({
      ...view,
      accountId: id,
      search: svc_searchView(id),
      minSold: MIN_SOLD_DEFAULT,
      maxPages: MAX_PAGES,
      throttleMs: importThrottleMs,
    });
  }

  /** C6：删除本地商品（单条与批量共用）。 */
  async function svc_deleteLocal({ accountId, ids = [] } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const list = (Array.isArray(ids) ? ids : [ids]).map((x) => String(x ?? '').trim()).filter(Boolean);
    if (!list.length) return fail(new AppError('BAD_REQUEST', '请先勾选要删除的商品'));
    const out = await catalogStore.deleteLocal(id, list);
    await log(id, 'warn', 'catalog_local_delete', '已删除本地商品 ' + out.removed + ' 件', { requested: list.length });
    return ok({ removed: out.removed, catalog: catalogStore.snapshot(id) });
  }

  /** C6：清空本地库（不可逆，必须显式确认）。 */
  async function svc_clearLocal({ accountId, confirm = false } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const count = catalogStore.listLocal(id).length;
    if (confirm !== true) {
      return fail(new AppError('CONFIRM_REQUIRED',
        '清空会删除该账号本地库的全部 ' + count + ' 件商品，且不可撤销，请确认后再执行'));
    }
    if (!count) return ok({ removed: 0, message: '本地库已为空', catalog: catalogStore.snapshot(id) });
    const out = await catalogStore.clearLocal(id);
    // 清空后放弃该账号的搜索游标：否则用户重新搜同一个词会"接着以前的进度抓"，
    // 表现为清空之后加载更多拿不到最前面的商品。
    const s = searchStates.get(id);
    if (s) { s.nextCursor = 0; s.hasMore = false; }
    await log(id, 'warn', 'catalog_local_clear', '已清空本地库 ' + out.removed + ' 件，并重置本次搜索进度', { removed: out.removed });
    return ok({ removed: out.removed, catalog: catalogStore.snapshot(id) });
  }

  /** C5：删除固定商品（单条与批量共用）。 */
  async function svc_deleteFixed({ accountId, ids = [] } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const list = (Array.isArray(ids) ? ids : [ids]).map((x) => String(x ?? '').trim()).filter(Boolean);
    if (!list.length) return fail(new AppError('BAD_REQUEST', '请先勾选要删除的固定商品'));
    const out = await catalogStore.deleteFixed(id, list);
    await log(id, 'warn', 'catalog_fixed_delete', '已删除固定商品 ' + out.removed + ' 个');
    return ok({ removed: out.removed, catalog: catalogStore.snapshot(id) });
  }

  /**
   * C7：把"待手动授权"的商品放回待上架队列。
   *
   * 文案必须如实：放回队列只是让它重新排队，**并没有上架**；本阶段没有上架流水线，
   * 商品会停在"待上货架"，直到用户到快手侧手动完成上架/授权。
   */
  async function svc_retryAuth({ accountId, ids = [] } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const list = (Array.isArray(ids) ? ids : [ids]).map((x) => String(x ?? '').trim()).filter(Boolean);
    if (!list.length) return fail(new AppError('BAD_REQUEST', '请先勾选「待手动授权」的商品行'));
    const out = await catalogStore.clearAuthBlock(id, list);
    const message = out.updated
      ? '已放回待上架队列 ' + out.updated + ' 个商品。注意：放回队列只是让它重新排队，并没有上架；'
        + '本阶段没有自动上架流程，它们会停在「待上货架」，需要你到快手侧手动上架一次完成授权。'
        + (out.missing.length ? ' 另有 ' + out.missing.length + ' 个没找到（可能已被删除），请刷新后重试。' : '')
      : '没有可放回队列的商品（选中的行可能已被删除），请刷新后重试。';
    await log(id, 'info', 'catalog_retry_auth',
      '待手动授权放回队列：' + out.updated + ' 个（未上架）', { updated: out.updated, missing: out.missing.length });
    return ok({ updated: out.updated, missing: out.missing, message, catalog: catalogStore.snapshot(id) });
  }

  /**
   * 把商品标记为"待手动授权"。
   *
   * 说明：平台上"需要授权"这个状态是**上货架时**平台拒绝产生的；本阶段还没有上架
   * 流水线，所以提供这个手动入口，让用户在快手侧真的遇到"需要授权"时能把状态记下来，
   * 后续 C7 的"放回队列"才有对象可操作。
   */
  async function svc_markAuthBlocked({ accountId, ids = [] } = {}) {
    const { id, error } = requireAccount(accountId);
    if (error) return fail(error);
    const list = (Array.isArray(ids) ? ids : [ids]).map((x) => String(x ?? '').trim()).filter(Boolean);
    if (!list.length) return fail(new AppError('BAD_REQUEST', '请先勾选商品'));
    const out = await catalogStore.markAuthBlocked(id, list);
    const message = out.updated
      ? '已标记 ' + out.updated + ' 个商品为「待手动授权」。请先在快手侧手动上架一次完成授权，再点「放回队列」重新尝试。'
      : '没有可标记的商品（选中的行可能已被删除），请刷新后重试。';
    await log(id, 'warn', 'catalog_mark_auth', '标记待手动授权：' + out.updated + ' 个', { updated: out.updated });
    return ok({ updated: out.updated, missing: out.missing, message, catalog: catalogStore.snapshot(id) });
  }

  return { searchCatalog: svc_searchCatalog, refineCatalog: svc_refineCatalog, addToLocal: svc_addToLocal, importIds: svc_importIds, addFixedOne: svc_addFixedOne, listCatalog: svc_listCatalog, deleteLocal: svc_deleteLocal, clearLocal: svc_clearLocal, deleteFixed: svc_deleteFixed, retryAuth: svc_retryAuth, markAuthBlocked: svc_markAuthBlocked };
}
