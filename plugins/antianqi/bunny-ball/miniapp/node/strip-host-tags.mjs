// @ts-check

/**
 * 剥掉宿主专用的标记块 —— 主会话里它们渲染成卡片，小球里只会是裸标签。
 *
 * ## 为什么需要
 *
 * 主会话里助手发回复时，附件是用宿主专用标记声明的：
 *
 *   <deliver-assets>
 *   <media type="file" src="<本机文件路径>/95-报告.md" name="95-报告.md" caption="说明" />
 *   </deliver-assets>
 *
 * 宿主在主会话里把它渲染成**文件卡片**；但这份正文是**原样**进同步链路的
 * （send_to_user 的入参 → transcript → 探针 → 镜像）=>
 * 小球面板里就直接显示出一坨 deliver-assets、media 标签字符。
 *
 * ## 判断标准
 *
 * **「主会话里渲染成卡片/附件，小球里只会显示成裸标签」的宿主专用块**。
 * 实测线上镜像里出现过这些（按出现次数）：
 *
 * · system-reminder（58）  —— 系统提醒包裹层
 * · task-report（58）       —— 任务卡（任务：… / 任务链接：… / 状态：…）
 * · media（28）             —— 附件条目
 * · deliver-assets（20）    —— 附件卡片外壳
 * · questionnaire-response（4） —— 问卷/交互卡片
 * · cross-session-message   —— 跨会话包装（inbound.mjs 另有专门拆解）
 *
 * ⚠️ **不按标签名一刀切**：正文里用户/助手**真写的**尖括号（比如讲 HTML、
 *   讲代码）必须原样保留。所以只删**宿主专用**标签，普通标签（div / b / span…）
 *   一律不动。
 *
 * ## 剩下的空白怎么办
 *
 * 整块删掉后可能留下空行/多余空白 => 收尾统一压掉。
 * 如果正文本来**只有附件、没有一句话** => 清理后是空串 =>
 * 上层（mirror.append）会拒收（EMPTY_TEXT）=> 小球里不出现空白消息块。
 *
 * @module miniapp/node/strip-host-tags
 */

/**
 * 宿主专用的**成对块** —— 开标签、块内内容、闭标签一起删。
 *
 * ⚠️ **成对删除**：`<x>...</x>` 整段去掉。
 * @type {ReadonlySet<string>}
 */
export const HOST_BLOCK_TAGS = new Set([
  'deliver-assets',
  'task-report',
  'system-reminder',
  'questionnaire-response',
  'cross-session-message',
]);

/**
 * 宿主专用的**自闭合/独立**标签 —— 出现就连标签本身一起去掉。
 *
 * ⚠️ 这些标签没有闭合标签，只有 `<media ... />` 这种独立形态。
 * @type {ReadonlySet<string>}
 */
export const HOST_SELF_TAGS = new Set([
  'media',
]);

/**
 * 宿主专用块**内部**的结构化元数据标签。
 *
 * ⚠️ **为什么要单独列**：这些标签正常都躲在上面那些块里（整块删掉时一起没了），
 *   但万一宿主写出了半截（块没闭合、或者只发了元数据部分），
 *   它们就会变成裸标签留在正文里 ⇒ 一并清掉。
 *
 * ⚠️ **只列宿主专用名**：普通标签（div / b / span / p…）绝不能动 ——
 *   用户和助手在正文里真写的 HTML 必须原样保留。
 * @type {ReadonlySet<string>}
 */
export const HOST_META_TAGS = new Set([
  'requestId',
  'schemaVersion',
  'submittedAt',
  'mode',
  'answers',
  'answer',
  'stepId',
  'selectedOptions',
  'item',
]);

/**
 * 剥掉所有宿主专用标记。
 *
 * @param {string} text
 * @returns {string} 清理后的正文（可能为空串）
 */
export function stripHostTags(text) {
  let out = String(text ?? '');
  if (!out) return '';

  // ① 成对的块：<x ...>...</x> 整段去掉（同名嵌套也能正确配对）。
  for (const tag of HOST_BLOCK_TAGS) {
    out = removePairedBlocks(out, tag);
  }

  // ② 自闭合/独立标签：<media ... /> 整段去掉。
  for (const tag of HOST_SELF_TAGS) {
    out = removeSelfTags(out, tag);
  }

  // ③ 块内部的结构化元数据标签（万一有半截漏出来）。
  for (const tag of HOST_META_TAGS) {
    out = removeSelfTags(out, tag);
  }

  return tidyBlankLines(out);
}

/**
 * 去掉成对块。
 *
 * ⚠️ **整段跳过**：开标签、块内所有内容、闭合标签，一起去掉。
 *   块里的内容（哪怕看着像正文，比如任务卡里的「任务：…」）也是宿主卡片的一部分，
 *   不能留下 —— 小球里看到的是裸标签，留半截更糟。
 *
 * ⚠️ **没有配对的闭合标签**时，只删开标签本身（内容保留）——
 *   宁可漏一点，也不能把用户真写的正文删掉。
 *
 * @param {string} text
 * @param {string} tag
 * @returns {string}
 */
function removePairedBlocks(text, tag) {
  const openRe = new RegExp('<' + tag + '(?:\\s[^>]*)?>', 'gi');
  const tokenRe = new RegExp('<' + tag + '(?:\\s[^>]*)?>|</' + tag + '>', 'gi');
  const src = String(text ?? '');
  let out = '';
  let cursor = 0;
  for (;;) {
    openRe.lastIndex = cursor;
    const open = openRe.exec(src);
    if (!open) break;
    const afterOpen = open.index + open[0].length;
    const close = findMatchingClose(src, afterOpen, tokenRe);
    out += src.slice(cursor, open.index);
    if (!close) {
      // 没有配对的闭合标签 => 只去掉这个开标签，后面的内容留着。
      cursor = afterOpen;
      continue;
    }
    cursor = close.end;
  }
  out += src.slice(cursor);
  return out;
}

/**
 * 从 from 起找「与最外层开标签配对」的那个闭合标签。
 *
 * ⚠️ **按 token 出现顺序扫描**（开标签和闭标签一起扫），数深度：
 *   同名嵌套时最内层的闭合标签属于内层那个开标签，不能提前收尾。
 *
 * @param {string} text
 * @param {number} from 开标签之后的位置
 * @param {RegExp} tokenRe 匹配「开标签或闭标签」的正则
 * @returns {{start: number, end: number}|null}
 */
function findMatchingClose(text, from, tokenRe) {
  const re = new RegExp(tokenRe.source, tokenRe.flags);
  re.lastIndex = from;
  let depth = 1;
  for (;;) {
    const m = re.exec(text);
    if (!m) return null;
    if (m[0].charAt(1) === '/') {
      depth -= 1;
      if (depth === 0) return { start: m.index, end: m.index + m[0].length };
    } else {
      depth += 1;
    }
  }
}

/**
 * 去掉独立/自闭合标签（连标签本身）。
 *
 * ⚠️ **只去标签，不动标签之间的文字**。
 *
 * @param {string} text
 * @param {string} tag
 * @returns {string}
 */
function removeSelfTags(text, tag) {
  const re = new RegExp('<' + tag + '(?:\\s[^>]*?)?/?>', 'gi');
  return String(text ?? '').replace(re, '');
}

/**
 * 收拾空白：
 * · 去掉整块标记后残留的**行尾空白**；
 * · 去掉**连续三条以上**换行（块删掉后常出现大段空行）；
 * · 去掉首尾空白。
 *
 * ⚠️ **不动正常的段落换行**（两个换行 = 一个空行，是正常的）。
 *
 * @param {string} text
 * @returns {string}
 */
export function tidyBlankLines(text) {
  let out = String(text ?? '');
  out = out.replace(/[ \t]+$/gm, '');        // 行尾空白
  out = out.replace(/\n{3,}/g, '\n\n');       // 连续空行压成一个
  out = out.replace(/\n{3,}/g, '\n\n');       // 再压一次（嵌套块可能留下更多）
  out = out.trim();
  return out;
}

/**
 * 这段正文里还有没有宿主专用的裸标签？
 *
 * ⚠️ **用来做「最终守卫」**：过滤跑完还有 => 说明有漏网的。
 *   线上镜像里不该再出现这些标签。
 *
 * @param {string} text
 * @returns {boolean}
 */
export function hasHostTags(text) {
  const raw = String(text ?? '');
  if (!raw) return false;
  for (const tag of HOST_BLOCK_TAGS) {
    if (new RegExp('<' + tag + '(?:\\s|>)', 'i').test(raw)) return true;
  }
  for (const tag of HOST_SELF_TAGS) {
    if (new RegExp('<' + tag + '(?:\\s|/|>)', 'i').test(raw)) return true;
  }
  for (const tag of HOST_META_TAGS) {
    if (new RegExp('<' + tag + '(?:\\s|/|>)', 'i').test(raw)) return true;
  }
  return false;
}
