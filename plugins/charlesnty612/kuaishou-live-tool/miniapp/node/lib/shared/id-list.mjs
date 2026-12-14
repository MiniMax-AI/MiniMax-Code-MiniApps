// 标识列表归一化的纯助手：把「单个 id / id 数组」统一成去空、去重的数组。
// 从各服务里逐字相同的表达式抽出来，无行为变更；两个口径分开导出，
// 调用方按原表达式选，绝不把字符串口径与数字口径混用。

/** 字符串口径：trim 后丢掉空串（用于 relItemId / keyword 这类字符串标识）。 */
export function toStringIds(ids) {
  return (Array.isArray(ids) ? ids : [ids]).map((x) => String(x ?? '').trim()).filter(Boolean);
}

/** 字符串口径 + 去重（顺序按首次出现）。 */
export function toUniqueIds(ids) {
  return [...new Set(toStringIds(ids))];
}

/** 数字口径：只保留安全整数（用于车上商品 id）。 */
export function toIntIds(ids) {
  return (Array.isArray(ids) ? ids : [ids]).map((x) => Number(x)).filter(Number.isSafeInteger);
}
