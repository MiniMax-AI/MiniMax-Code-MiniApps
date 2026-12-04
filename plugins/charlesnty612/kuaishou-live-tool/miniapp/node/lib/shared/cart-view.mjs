// 小黄车视图组装的纯映射：车上商品行、结算结果与文案。
// 从 services/cart.mjs 纯搬迁，无行为变更。本地库与「正在讲哪件」由调用方取好传入，
// 本模块不发请求、不碰任何状态，只把数据拼成界面要的形状。

/** 把手上的商品行与本地库对齐：库里有就带标题/价格，没有也要照实显示「不在库」。 */
export function buildCartItems({ ids = [], sales = {}, fixedIds, localRows = [] } = {}) {
  const localById = new Map((Array.isArray(localRows) ? localRows : []).map((x) => [String(x.relItemId), x]));
  const fixed = fixedIds instanceof Set ? fixedIds : new Set(fixedIds || []);
  return ids.map((cid) => {
    const row = localById.get(String(cid)) || null;
    return {
      relItemId: String(cid),
      title: row ? row.title : '',
      price: row ? row.price : '',
      inLibrary: Boolean(row),
      fixed: fixed.has(String(cid)),
      // 成交件数：读不到是 null（数据缺口），不是 0（确凿没成交）。
      sold: sales[cid] === undefined ? null : sales[cid],
    };
  });
}

/** 结算结果文案：豁免 / 成交读不到 / 下车未确认三种情况都必须说清楚。 */
export function settleMessage({ upgraded = 0, removed = 0, removeFailed = 0, removeUnknown = 0, exemptCount = 0, unknownCount = 0 } = {}) {
  return '结算完成：升级固定 ' + upgraded + ' 件，清下车 ' + removed + ' 件'
    + (exemptCount > 0 ? '、豁免 ' + exemptCount + ' 件（刚上车尚未讲解）' : '')
    + (unknownCount ? '；' + unknownCount + ' 件成交读不到已保留' : '')
    + (removeFailed ? '；下车失败 ' + removeFailed + ' 件（未重发）' : '')
    + (removeUnknown ? '；' + removeUnknown + ' 件下车结果未知（未重发）' : '');
}

/** 试运行（dryRun）的结果文案：只报「将做什么」，不做任何写。 */
export function settleDryRunMessage({ upgradeCount = 0, removeCount = 0, exemptCount = 0 } = {}) {
  return '试运行：将升级 ' + upgradeCount + ' 件、清下车 ' + removeCount + ' 件'
    + (exemptCount > 0 ? '、豁免 ' + exemptCount + ' 件（刚上车尚未讲解）' : '')
    + '（未做任何写操作）';
}
