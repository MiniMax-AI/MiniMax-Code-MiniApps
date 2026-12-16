// @ts-check

/**
 * 外观换装（配色 / 光晕主题）—— **纯外观层**。
 *
 * ⭐ 这一层只管**长什么样**：主题 id 的白名单 + 默认值 + 一个纯函数归一化。
 *   它**不碰**投递链路、会话互通、权限四档、状态轨道、形态判定 —— 那些一行都没动。
 *
 * ⭐ 颜色**不在这个文件里**：颜色只写在客户端 CSS（body[data-theme] / [data-skin]），
 *   服务端只认 id —— 这样「JS 不碰颜色」这条老规矩仍然成立。
 *
 * ⭐ 这张表和客户端 index.html 里的 SKIN_THEMES **必须一模一样**（自检 [64] 盯着）。
 *
 * @module miniapp/node/skin
 */

/** 主题 id（顺序 = 换装面板里的显示顺序）。 */
export const SKIN_THEMES = ['classic', 'mint', 'sakura', 'amber', 'violet'];

/**
 * 默认主题 = 经典灰蓝。
 * ⭐ 就是真源现值那套配色（idle #7d8794 / thinking #e5a83c / working #4aa3ff /
 *   celebrate #5fd08a）—— 老用户升级后外观一点不变。
 */
export const DEFAULT_SKIN = 'classic';

/** 主题的中文名（面板的悬浮提示用）。 */
export const SKIN_LABELS = {
  classic: '经典灰蓝',
  mint: '薄荷青',
  sakura: '樱粉',
  amber: '琥珀暖光',
  violet: '暮紫',
};

/**
 * 归一化主题 id：认这几种，其余一律回默认。
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeSkinTheme(value) {
  const id = String(value ?? '').trim();
  return SKIN_THEMES.includes(id) ? id : DEFAULT_SKIN;
}
