/**
 * Built-in note templates. The template changes the note's structure and
 * layout; the note session still only reads the scoped lessons and writes one
 * note file.
 */

export const DEFAULT_NOTE_TEMPLATE = 'essence';

export const NOTE_TEMPLATES = [
  {
    id: 'essence',
    name: '精华索引',
    summary: '一句话 + 6–8 条必记 + ≤3 条易错 + 批注；适合快速回忆。',
    prompt:
      '全文 400–600 字（不含来源），一眼能扫完。结构固定，不要加别的章节：\n## 必记\n- 6–8 条；每条以 **2–6 字标签** 开头，后面只放一个事实或动作，不超过 45 字。\n## 易错\n- 0–3 条；每条写「会怎么错 → 正确做法」，不超过 45 字。\n## 我的批注\n- 用户原话或要点，按课次标注；没有批注就写「（本范围没有批注）」。\n## 来源\n- 一行：课程编号 + 文件名。',
  },
  {
    id: 'cornell',
    name: '康奈尔笔记',
    summary: '线索问题 / 笔记答案两栏表 + 总结；适合复习和自问自答。',
    prompt:
      '全文 350–600 字。结构：\n## 线索\n- 3–5 个只写问题、不写答案的问题。\n## 笔记\n| 线索 | 笔记 |\n| --- | --- |\n| 问题 | 1–2 句答案，保留术语与数字 |\n（每个问题一行，共 3–5 行）\n## 总结\n- 不超过 3 条，压成能背诵的句子。\n## 我的批注\n- 用户原话；没有就写「（本范围没有批注）」。\n## 来源\n- 一行：课程编号 + 文件名。',
  },
  {
    id: 'flashcards',
    name: '问答卡',
    summary: '问题 / 答案两列表 + 易错；适合遮住答案自测。',
    prompt:
      '全文 350–550 字。结构：\n## 问答卡\n| 问题 | 答案 |\n| --- | --- |\n| 具体问题 | 不超过 40 字的答案 |\n（6–8 行，答案不要放提示词）\n## 易错\n- 不超过 3 条，每条「会怎么错 → 正确做法」。\n## 我的批注\n- 用户原话；没有就写「（本范围没有批注）」。\n## 来源\n- 一行：课程编号 + 文件名。',
  },
  {
    id: 'compare',
    name: '对比表',
    summary: '按维度对比两个概念/方案 + 结论；适合易混点和选型。',
    prompt:
      '全文 350–600 字。先找出课程里最容易混淆的两个概念或两种方案（没有明显两个对象时，选两个相邻概念）。结构：\n## 对比\n| 维度 | 对象 A | 对象 B |\n| --- | --- | --- |\n| 3–5 个真正能区分它们的维度 | ... | ... |\n## 结论\n- 3 条以内：什么时候用 A / B，以及最常见的误用。\n## 我的批注\n- 用户原话；没有就写「（本范围没有批注）」。\n## 来源\n- 一行：课程编号 + 文件名。',
  },
  {
    id: 'checklist',
    name: '考点清单',
    summary: '必会动作 + 易错 + 自测问题；适合考试/上手前检查。',
    prompt:
      '全文 350–550 字。结构：\n## 必会\n- 6–8 条，动词开头，每条一个可检查的动作。\n## 易错\n- 不超过 3 条，每条「会怎么错 → 正确做法」。\n## 自测\n- 3 个问题，只问不答；问题要能在一分钟内回答。\n## 我的批注\n- 用户原话；没有就写「（本范围没有批注）」。\n## 来源\n- 一行：课程编号 + 文件名。',
  },
  {
    id: 'story',
    name: '主线故事',
    summary: '6–8 步主线 + 转折 + 记忆锚点；适合流程和多阶段内容。',
    prompt:
      '全文 350–600 字。结构：\n## 主线\n1. 6–8 步，每步不超过 30 字，按真实发生顺序写。\n## 转折\n- 2–3 条：哪一步最容易误判，为什么。\n## 记忆锚点\n- 3 条：一句口诀、一个数字或一个反例。\n## 我的批注\n- 用户原话；没有就写「（本范围没有批注）」。\n## 来源\n- 一行：课程编号 + 文件名。',
  },
];

export function noteTemplateById(id) {
  return NOTE_TEMPLATES.find((item) => item.id === id) || NOTE_TEMPLATES[0];
}

export function noteTemplatesPublic() {
  return NOTE_TEMPLATES.map(({ id, name, summary }) => ({ id, name, summary }));
}
