(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.MinimaxTabs = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /**
   * 清洗标签数组：去空、去重、去掉含 `..` 的路径，并截断到上限。
   * @param {unknown} list 输入
   * @param {number} limit 上限
   * @returns {string[]} 标签数组
   */
  function normalizeTabs(list, limit) {
    if (!Array.isArray(list)) return [];
    const max = Number.isInteger(limit) && limit > 0 ? limit : 12;
    const seen = new Set();
    const out = [];
    for (const item of list) {
      if (typeof item !== 'string') continue;
      const path = item.trim();
      if (!path || path.includes('..') || path.startsWith('/')) continue;
      if (seen.has(path)) continue;
      seen.add(path);
      out.push(path);
      if (out.length >= max) break;
    }
    return out;
  }

  /**
   * 打开一个标签：已存在则移到末尾，超出上限时丢弃最早的标签。
   * @param {string[]} list 当前标签
   * @param {string} path 文件路径
   * @param {number} limit 上限
   * @returns {string[]} 新标签数组
   */
  function openTab(list, path, limit) {
    const current = normalizeTabs(list, limit);
    const next = current.filter((item) => item !== path);
    next.push(path);
    const max = Number.isInteger(limit) && limit > 0 ? limit : 12;
    return next.length > max ? next.slice(next.length - max) : next;
  }

  /**
   * 关闭一个标签。
   * @param {string[]} list 当前标签
   * @param {string} path 文件路径
   * @returns {string[]} 新标签数组
   */
  function closeTab(list, path) {
    return normalizeTabs(list, Number.MAX_SAFE_INTEGER).filter((item) => item !== path);
  }

  /**
   * 计算关闭某个标签后应激活的标签。
   * @param {string[]} list 关闭前的标签
   * @param {string} path 被关闭的路径
   * @returns {string | null} 下一个激活标签
   */
  function activeAfterClose(list, path) {
    const tabs = normalizeTabs(list, Number.MAX_SAFE_INTEGER);
    const index = tabs.indexOf(path);
    if (index === -1) return tabs.length ? tabs[tabs.length - 1] : null;
    const remaining = tabs.filter((item) => item !== path);
    if (remaining.length === 0) return null;
    return remaining[Math.min(index, remaining.length - 1)];
  }

  /**
   * 记录最近打开的文件：最新在前、去重、截断到上限。
   * @param {string[]} list 当前最近文件
   * @param {string} path 文件路径
   * @param {number} limit 上限
   * @returns {string[]} 新数组
   */
  function pushRecent(list, path, limit) {
    const max = Number.isInteger(limit) && limit > 0 ? limit : 50;
    const current = normalizeTabs(list, max);
    const next = [path].concat(current.filter((item) => item !== path));
    return next.slice(0, max);
  }

  return { normalizeTabs, openTab, closeTab, activeAfterClose, pushRecent };
});
