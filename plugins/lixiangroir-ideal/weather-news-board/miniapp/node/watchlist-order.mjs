// @ts-check

/**
 * 自选股排序的校验。
 *
 * 排序请求只能是对现有清单的一个排列：不能增删条目、不能重复、不能塞进
 * 清单之外的代码。这样这条接口既不能被拿来加内容，也不会把清单外的代码
 * 写进存储。
 */

/**
 * 校验排序参数，给出新的顺序；不合法时返回 null。
 * @param {unknown} next
 * @param {string[]} current
 * @returns {string[]|null}
 */
export function resolveReorder(next, current) {
  if (!Array.isArray(next)) return null;
  const codes = next.map((code) => String(code ?? ''));
  if (codes.length !== current.length) return null;
  if (new Set(codes).size !== codes.length) return null;
  const known = new Set(current);
  for (const code of codes) {
    if (!known.has(code)) return null;
  }
  return codes;
}
