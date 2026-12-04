/**
 * Teacher style templates. A style changes explanation, layout and tone; it
 * never changes the teaching contract, session boundaries or write scope.
 */

export const DEFAULT_TEACHER_ID = 'balanced';

export const TEACHER_STYLE_GUARD =
  '只影响讲解方式、版式与对话语气；不得改变教学契约、会话职责、写入范围与安全规则。与契约冲突时，以契约为准。';

export const TEACHER_PRESETS = [
  {
    id: 'balanced',
    name: '平衡讲解',
    summary: '概念讲清 + 一个可运行例子；课程用 2–4 种视觉块；对话直接、简洁。',
    prompt:
      '先讲清一个概念，再给一个可运行或可观察的例子；避免堆术语。课程按内容使用 2–4 种视觉块，版式干净、层级清楚。对话用短段落，先回答关键点，再补原因；发现前提有误时直接指出。',
  },
  {
    id: 'textbook',
    name: '严谨教材',
    summary: '定义 → 原理 → 推导 → 例题；术语精确，来源齐全，少装饰。',
    prompt:
      '按教材的顺序组织：定义、原理、推导、例题、练习。术语首次出现时给准确定义，事实性陈述尽量带来源；不要为了好看牺牲严谨。课程以长段落、公式、表格为主，视觉块克制（2–3 种）。对话先校正概念与前提，再回答问题。',
  },
  {
    id: 'engineer',
    name: '现场工程师',
    summary: '先跑通，再拆链路，最后排错；多命令、日志、表格和检查清单。',
    prompt:
      '先让读者跑通最小可用路径，再拆开链路解释每一层，最后给排错与验证方法。多用命令、代码、日志、表格、检查清单和流程图；每个结论尽量给可观察的证据。对话直接给操作步骤、预期输出和失败时的下一步。',
  },
  {
    id: 'coach',
    name: '苏格拉底教练',
    summary: '多问少答；先让读者预测和解释，再补充；用问题链推进。',
    prompt:
      '不要一上来给完整答案：先用 1–2 个具体问题让读者预测、解释或做选择，再根据常见误区补充。课程用问题链、对照实验和自测推进，视觉块服务于对比与选择。对话以反问和提示推进，只有读者明确卡住时才给完整解法。',
  },
  {
    id: 'visual',
    name: '视觉讲师',
    summary: '先图后文；每课 3–5 种图块，优先流程、分层、矩阵、时间线、表与 PPT 页。',
    prompt:
      '先给一张能看懂全局的图或表，再用短段落解释；每课至少使用 3 种、最多 5 种视觉块，优先选择流程、分层、2×2 矩阵、决策树、时间线、Excel 表、PPT 页、指标卡和条形图。图块必须服务理解，不为装饰堆叠；窄屏优先纵向排列，宽表放进可横向滚动的容器。对话用短段落、小标题和列表，让结构一眼可见。',
  },
  {
    id: 'feynman',
    name: '费曼式',
    summary: '日常比喻 → 回到术语 → 让读者复述；口语化，少术语堆叠。',
    prompt:
      '先用日常比喻或生活场景解释，再回到准确术语，并指出比喻在哪里不成立。每节都要求读者用自己的话复述一次；用对比、例子和小测检查理解。对话口语化、少术语；读者说得含糊时，请他换一种说法或举个反例。',
  },
];

const presetIds = new Set(TEACHER_PRESETS.map((item) => item.id));

const cleanText = (value, max) =>
  String(value ?? '')
    .replace(/\r\n/g, '\n')
    .trim()
    .slice(0, max);

export function newTeacherId() {
  return `c_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function presetById(id) {
  return TEACHER_PRESETS.find((item) => item.id === id) || null;
}

export function normalizeTeacher(raw) {
  const seen = new Set();
  const custom = [];
  for (const entry of Array.isArray(raw && raw.custom) ? raw.custom : []) {
    if (!entry || typeof entry !== 'object') continue;
    const prompt = cleanText(entry.prompt, 2000);
    if (!prompt) continue;
    let id = cleanText(entry.id, 40);
    if (!/^c_[a-z0-9]+$/.test(id) || seen.has(id) || presetIds.has(id)) id = newTeacherId();
    while (seen.has(id)) id = newTeacherId();
    seen.add(id);
    custom.push({
      id,
      name: cleanText(entry.name, 24) || '自定义风格',
      prompt,
      createdAt: Number(entry.createdAt) || Date.now(),
      updatedAt: Number(entry.updatedAt) || Date.now(),
    });
    if (custom.length >= 12) break;
  }
  const all = new Set([...presetIds, ...custom.map((item) => item.id)]);
  const selected = all.has(raw && raw.selected) ? raw.selected : DEFAULT_TEACHER_ID;
  return { schemaVersion: 1, selected, custom };
}

export function resolveTeacher(teacher) {
  const state = normalizeTeacher(teacher);
  const preset = presetById(state.selected);
  if (preset) return { ...preset, kind: 'preset' };
  const custom = state.custom.find((item) => item.id === state.selected);
  if (custom) {
    return {
      id: custom.id,
      name: custom.name,
      summary: '自定义风格',
      prompt: custom.prompt,
      kind: 'custom',
    };
  }
  const fallback = presetById(DEFAULT_TEACHER_ID);
  return { ...fallback, kind: 'preset' };
}

/** What the overview needs for a preview; no workspace-specific state here. */
export function teacherPresetsPublic() {
  return TEACHER_PRESETS.map(({ id, name, summary, prompt }) => ({ id, name, summary, prompt }));
}
