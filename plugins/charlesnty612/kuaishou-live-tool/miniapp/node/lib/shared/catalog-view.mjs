// 选品搜索视图的纯映射：把内存里的搜索结果翻成界面要的行与计数。
// 从 services/catalog.mjs 纯搬迁，无行为变更。searchState / localIds 由调用方取好传入。
import { MIN_SOLD_DEFAULT } from '../catalog.mjs';

/** 搜索结果为空时的默认视图（界面按这个形状渲染，不需要额外判空）。 */
export const EMPTY_SEARCH_VIEW = Object.freeze({
  keyword: '', items: [], total: 0, fetchedPages: 0, hasMore: false,
  nextCursor: 0, emptyKind: '', emptyNote: '', at: 0, filters: null, sortBy: 'platform',
});

/** 搜索结果的界面视图；s 为空时给固定形状的空视图。 */
export function buildSearchView(s, localIds) {
  if (!s) return { ...EMPTY_SEARCH_VIEW, items: [] };
  const inLocal = localIds instanceof Set ? localIds : new Set(localIds || []);
  const items = (s.shown || s.items).map((it) => ({
    relItemId: it.relItemId,
    distributeItemId: it.distributeItemId,
    title: it.title,
    price: it.price,
    commissionRate: it.commissionRate,
    profitAmount: it.profitAmount,
    soldCount: it.soldCount,
    seller: it.seller,
    imgUrl: it.imgUrl,
    isAdded: Boolean(it.isAdded),
    inLibrary: inLocal.has(it.relItemId),
  }));
  return {
    keyword: s.keyword,
    items,
    total: s.items.length,
    shown: items.length,
    fetchedPages: s.fetchedPages,
    hasMore: s.hasMore,
    nextCursor: s.nextCursor,
    emptyKind: s.emptyKind,
    emptyNote: s.emptyNote,
    at: s.at,
    filters: s.filters || null,
    sortBy: s.sortBy || 'platform',
  };
}
