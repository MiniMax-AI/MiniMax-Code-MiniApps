/* MiniMax-ide-tree：调用流方框点击预览工具
 * 纯浏览器端实现，不依赖第三方库：
 * - 判定方框上的指针手势是点击还是拖动（位移小于阈值视为点击）
 * - 说明文件为何不能在调用流下方直接预览文本内容
 * - 生成大文件截断提示
 * - 纯函数同时通过 module.exports 暴露，便于 Node 单元测试
 */
(function (global) {
  'use strict';

  const CLICK_TOLERANCE = 5;

  /**
   * 判断一次指针手势是否为点击而非拖动。
   * @param {number} startX 按下时的客户端 X 坐标
   * @param {number} startY 按下时的客户端 Y 坐标
   * @param {number} endX 抬起时的客户端 X 坐标
   * @param {number} endY 抬起时的客户端 Y 坐标
   * @param {number} [tolerance] 允许的最大位移（像素），默认 5
   * @returns {boolean} true 表示点击，false 表示拖动或参数无效
   */
  function isClickGesture(startX, startY, endX, endY, tolerance) {
    const coords = [startX, startY, endX, endY];
    if (!coords.every((value) => typeof value === 'number' && Number.isFinite(value))) return false;
    const limit =
      typeof tolerance === 'number' && Number.isFinite(tolerance) && tolerance > 0 ? tolerance : CLICK_TOLERANCE;
    const dx = endX - startX;
    const dy = endY - startY;
    return dx * dx + dy * dy < limit * limit;
  }

  /**
   * 说明某个文件为何不能在调用流下方直接预览文本内容。
   * @param {object} data /api/file 响应
   * @returns {string | null} 不可预览原因；可预览时返回 null
   */
  function previewUnavailableReason(data) {
    if (!data || typeof data !== 'object') return '文件内容为空。';
    if (data.binary) return '该文件不是文本内容，暂不支持预览。';
    if (data.image) return '该文件是图片，暂不支持在调用流中预览，可点「在主视图打开」查看。';
    if (data.document) return '该文件是文档，暂不支持在调用流中预览，可点「在主视图打开」查看。';
    return null;
  }

  /**
   * 生成大文件截断提示文本。
   * @param {object} data /api/file 响应
   * @param {number} [maxLines] 行数上限（用于展示提示），默认 4000
   * @returns {string | null} 提示文本；未截断或为二进制时返回 null
   */
  function previewTruncationNotice(data, maxLines) {
    if (!data || typeof data !== 'object' || data.binary || !data.truncated) return null;
    const parts = [];
    if (data.truncatedBytes) parts.push('仅显示前 256 KB');
    if (data.truncatedLines) {
      const limit = typeof maxLines === 'number' && Number.isFinite(maxLines) && maxLines > 0 ? maxLines : 4000;
      parts.push(`仅显示前 ${limit} 行`);
    }
    if (!parts.length) return null;
    return `文件较大，${parts.join('，')}。`;
  }

  const api = {
    CLICK_TOLERANCE,
    isClickGesture,
    previewUnavailableReason,
    previewTruncationNotice,
  };

  if (global) global.MinimaxCallFlowPreview = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
