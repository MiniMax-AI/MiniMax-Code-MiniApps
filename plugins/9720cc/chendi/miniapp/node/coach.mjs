// 沉底 · 教练引擎
//
// 两条引擎：
//   clarify  —— 把一团浆糊拆成一句可以复述、可以行动、可以拿去说出口的命题
//   rehearse —— 预演一个即将到来的场面：开口第一句、对方三种反应、怎么接话
//
// 优先走 Host 的 Agent 产出结构化 JSON；Agent 不可用（未授权 / 被拒 / 报错）时
// 退回内置规则引擎，产品仍然可用，只是追问没那么锋利。

export const MAX_ROUNDS = 4;
export const MAX_EXCHANGES = 3;

const RULES = [
  '只输出一个 JSON 对象，不要输出任何解释文字，也不要用 markdown 代码块。',
  '所有内容必须使用用户自己的词。用户说“那个项目”，你就写“那个项目”，不要换成更正式的说法。',
  '候选答案必须从用户原话里长出来：要么是原话里的词重组，要么是把原话里某件事具体化。禁止编造用户没说过的经历、人物、数字。',
  '一次只推进一个变量，不要一次抛出一串问题。',
  '不要安慰、不要共情套话、不要总结陈词。',
  '全部用中文。',
].join('\n');

// ---------------------------------------------------------------- prompts

function clarifyQuestionPrompt(raw, round, history) {
  const answered = history.length
    ? '\n已经问过和答过的（不要重复问同一个变量）：\n' +
      history.map((h) => '问：' + h.question + '\n答：' + h.answer).join('\n')
    : '';
  return [
    RULES,
    '',
    '用户原话：',
    '"""' + raw + '"""',
    answered,
    '',
    '这是第 ' + round + ' 问。找出用户原话里最含糊的地方，只问一个变量。',
    '',
    '输出这个 JSON：',
    '{',
    '  "restatement": "把用户原话压成一句主干，不超过30字，只保留用户说过的信息",',
    '  "fuzzy": ["原话里最含糊的词或短语，最多3个"],',
    '  "axis": "本次切入的变量，只能是：具体化|情绪|归因|最坏情况|理想状态|底线|参照|第一句",',
    '  "question": "一个追问，只问一个变量，能用一句话回答",',
    '  "options": [',
    '    {"text": "候选答案1", "note": "为什么它可能成立，8字以内"},',
    '    {"text": "候选答案2", "note": "为什么它可能成立，8字以内"},',
    '    {"text": "候选答案3", "note": "为什么它可能成立，8字以内"},',
    '    {"text": "候选答案4", "note": "为什么它可能成立，8字以内"}',
    '  ]',
    '}',
    '',
    'options 给 3 到 4 个。每个都必须用用户原话里的词，或是对用户原话某句话的具体化。',
    '禁止写“你可能感到…”这类放之四海皆准的套话。',
  ].join('\n');
}

function clarifyConvergePrompt(raw, history) {
  const answered = history.length
    ? '\n对话记录：\n' +
      history.map((h) => '问：' + h.question + '\n答：' + h.answer).join('\n')
    : '\n用户没有回答任何追问，直接要结论。';
  return [
    RULES,
    '',
    '用户原话：',
    '"""' + raw + '"""',
    answered,
    '',
    '现在给出结论。命题必须用用户原话里的关键词，必须是用户能直接对别人复述的一句话。',
    '',
    '输出这个 JSON：',
    '{',
    '  "proposition": "一句话命题：用户到底在纠结什么。不超过40字，能直接复述",',
    '  "core": "真正卡住的是什么，一句话，25字内，点破模糊背后的那个具体东西",',
    '  "nextMove": "下一步具体做什么，动词开头，一句话，25字内",',
    '  "opening": "下一次我可以说的第一句话，能照着说出口的原话，不要客套",',
    '  "counterLine": "如果对方回“那你想怎样”，我会回："',
    '}',
  ].join('\n');
}

function rehearseOpeningsPrompt(scene) {
  return [
    RULES,
    '',
    '用户马上要面对的场面：',
    '"""' + scene + '"""',
    '',
    '给三个不同风格的开口第一句，再给三种对方的第一反应。',
    '台词必须用用户自己的词和这件事的具体细节，不要写“您好我想跟您沟通一下”这种谁都能用的通用话术。',
    '',
    '输出这个 JSON：',
    '{',
    '  "openings": [',
    '    {"tone": "直白", "text": "开口第一句，10到25字"},',
    '    {"tone": "温和", "text": "开口第一句，10到25字"},',
    '    {"tone": "带钩子", "text": "开口第一句，10到25字"}',
    '  ],',
    '  "reactions": [',
    '    {"tone": "对方质疑", "text": "对方可能说的第一句"},',
    '    {"tone": "对方冷淡", "text": "对方可能说的第一句"},',
    '    {"tone": "对方同意", "text": "对方可能说的第一句"}',
    '  ]',
    '}',
  ].join('\n');
}

function rehearseReplyPrompt(scene, reaction, opening) {
  return [
    RULES,
    '',
    '场面：',
    '"""' + scene + '"""',
    '',
    '我选的开场白是：',
    '"""' + opening + '"""',
    '',
    '对方是「' + reaction + '」这一路反应。',
    '',
    '输出这个 JSON：',
    '{',
    '  "theirLine": "对方的下一句，推进这个场面，不重复开场白",',
    '  "yourReply": "我的接话，一句话，用我自己的词",',
    '  "pitfall": "这句容易踩的坑，一句话，20字内"',
    '}',
  ].join('\n');
}

function rehearseClosePrompt(scene, exchanges) {
  const log = exchanges.length
    ? '\n演练记录：\n' + exchanges.map((e) => '对方：' + e.theirLine + '\n我：' + e.yourReply).join('\n')
    : '\n没有演练记录。';
  return [
    RULES,
    '',
    '场面：',
    '"""' + scene + '"""',
    log,
    '',
    '给出上场用的三句话和避坑清单。',
    '',
    '输出这个 JSON：',
    '{',
    '  "line1": "第一句：开口",',
    '  "line2": "第二句：被追问时",',
    '  "line3": "第三句：收尾",',
    '  "pitfalls": ["避坑1", "避坑2", "避坑3"],',
    '  "checklist": ["上场前要确认的事1", "上场前要确认的事2", "上场前要确认的事3"]',
    '}',
  ].join('\n');
}

// ------------------------------------------------------------ json parsing

function extractBalanced(text) {
  const start = text.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

export function parseJson(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const trimmed = text.trim();
  const fence = String.fromCharCode(96).repeat(3);
  const candidates = [];
  const fenceStart = trimmed.indexOf(fence);
  if (fenceStart >= 0) {
    const fenceEnd = trimmed.indexOf(fence, fenceStart + 3);
    if (fenceEnd > fenceStart) candidates.push(trimmed.slice(fenceStart + 3, fenceEnd));
  }
  candidates.push(trimmed);
  const balanced = extractBalanced(trimmed);
  if (balanced) candidates.push(balanced);
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate.trim());
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      /* try the next shape */
    }
  }
  return null;
}

// ------------------------------------------------------------- normalizers

function asText(value, limit) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed.length > limit ? trimmed.slice(0, limit) : trimmed;
}

export function normalizeOptions(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const options = [];
  for (const item of list) {
    if (typeof item === 'string') {
      const text = asText(item, 60);
      if (text) options.push({ text, note: '' });
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    const text = asText(item.text, 60);
    if (!text) continue;
    options.push({ text, note: asText(item.note, 24) });
  }
  return options.slice(0, 4);
}

const AXIS_NAMES = ['具体化', '情绪', '归因', '最坏情况', '理想状态', '底线', '参照', '第一句'];

export function normalizeClarifyQuestion(raw) {
  const parsed = parseJson(raw);
  if (!parsed) return null;
  const question = asText(parsed.question, 80);
  if (!question) return null;
  const options = normalizeOptions(parsed.options);
  if (options.length < 2) return null;
  const axis = AXIS_NAMES.indexOf(parsed.axis) >= 0 ? parsed.axis : AXIS_NAMES[0];
  const fuzzy = Array.isArray(parsed.fuzzy)
    ? parsed.fuzzy.map((f) => asText(f, 16)).filter(Boolean).slice(0, 3)
    : [];
  return {
    restatement: asText(parsed.restatement, 60),
    fuzzy,
    axis,
    question,
    options,
  };
}

export function normalizeClarifyResult(raw) {
  const parsed = parseJson(raw);
  if (!parsed) return null;
  const proposition = asText(parsed.proposition, 80);
  if (!proposition) return null;
  return {
    proposition,
    core: asText(parsed.core, 60),
    nextMove: asText(parsed.nextMove, 60),
    opening: asText(parsed.opening, 80),
    counterLine: asText(parsed.counterLine, 80),
  };
}

export function normalizeOpenings(raw) {
  const parsed = parseJson(raw);
  if (!parsed) return null;
  const openingTones = ['直白', '温和', '带钩子'];
  const reactionTones = ['对方质疑', '对方冷淡', '对方同意'];
  const openings = normalizeOptions(parsed.openings).map((o, i) => ({
    tone: openingTones[i] || '开场',
    text: o.text,
    note: o.note,
  }));
  const reactions = normalizeOptions(parsed.reactions).map((o, i) => ({
    tone: reactionTones[i] || '对方反应',
    text: o.text,
    note: o.note,
  }));
  if (openings.length < 2 || reactions.length < 2) return null;
  return { openings, reactions };
}

export function normalizeReply(raw) {
  const parsed = parseJson(raw);
  if (!parsed) return null;
  const theirLine = asText(parsed.theirLine, 80);
  const yourReply = asText(parsed.yourReply, 80);
  if (!theirLine || !yourReply) return null;
  return { theirLine, yourReply, pitfall: asText(parsed.pitfall, 60) };
}

export function normalizeClose(raw) {
  const parsed = parseJson(raw);
  if (!parsed) return null;
  const line1 = asText(parsed.line1, 80);
  if (!line1) return null;
  const list = (value, cap) =>
    Array.isArray(value)
      ? value.map((v) => asText(v, 60)).filter(Boolean).slice(0, cap)
      : [];
  return {
    line1,
    line2: asText(parsed.line2, 80),
    line3: asText(parsed.line3, 80),
    pitfalls: list(parsed.pitfalls, 4),
    checklist: list(parsed.checklist, 4),
  };
}

// -------------------------------------------------------- fallback engine

const AXES = [
  {
    key: '具体化',
    question: '你说的这件事，具体是指哪一件？把时间、谁、做了什么说清楚。',
    options: ['就是最近那件', '不是那件，是更早的', '是好几件混在一起了', '其实是一件小事'],
  },
  {
    key: '情绪',
    question: '此刻最强的那种感觉是哪一种？',
    options: ['委屈', '焦虑', '生气', '无力', '羞愧', '不甘'],
  },
  {
    key: '归因',
    question: '卡住的是事情本身难，还是因为对面那个人 / 那个场合？',
    options: [
      '事情本身就要我扛',
      '对面那个人让我没法开口',
      '场合不对，说了也白说',
      '我不确定自己有没有资格说',
    ],
  },
  {
    key: '最坏情况',
    question: '如果最坏的情况真的发生，具体会是什么样？',
    options: ['他觉得我在挑事', '事情黄了，我被边缘化', '被拒绝，很没面子', '关系变差，以后更难见面'],
  },
  {
    key: '理想状态',
    question: '如果这件事完全按你的意思走，具体是什么样子？',
    options: ['当场就说清楚了', '拿到了我要的东西', '对方理解了我的处境', '不用再拖了'],
  },
  {
    key: '底线',
    question: '哪一点是你无论如何都不肯让的？',
    options: ['钱', '面子', '被当回事', '不连累别人'],
  },
  {
    key: '参照',
    question: '有没有一次你处理类似的事是做得不错的？当时你第一句说了什么？',
    options: ['直接说了', '先问清楚再提', '写下来再发过去', '当场没说什么，之后再谈'],
  },
  {
    key: '第一句',
    question: '如果现在就必须开口，你的第一句会是什么？哪怕很难听。',
    options: [
      '我想跟你谈谈这件事',
      '我想先说说我为什么一直没提',
      '有件事我一直想问你',
      '如果方便的话，给我十分钟',
    ],
  },
];

export function fragments(text) {
  return String(text || '')
    .split(/[，。！？；、\n,.!?;]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 3 && s.length <= 18);
}

export function fallbackClarify(raw, round) {
  const axis = AXES[round % AXES.length];
  let options = axis.options.slice();
  if (axis.key === '具体化') {
    const frags = fragments(raw).slice(0, 3);
    if (frags.length) {
      options = frags.map((f) => '就是' + f + '那件事').concat(options).slice(0, 4);
    }
  }
  return {
    restatement: asText(raw, 60),
    fuzzy: fragments(raw).slice(0, 2),
    axis: axis.key,
    question: axis.question,
    options: options.map((text) => ({ text, note: '' })),
  };
}

export function fallbackConverge(raw, history) {
  const firstAnswer = history.length ? history[0].answer : '';
  return {
    proposition: asText(raw, 80) || '我还说不清这件事',
    core: firstAnswer ? asText(firstAnswer, 60) : '还没找到真正的卡点',
    nextMove: '把想说的那句话说出口，先不管好不好听',
    opening: '我想跟你聊一件事，说完只要五分钟。',
    counterLine: '我想要的是……（这句你自己填）',
  };
}

export function fallbackOpenings() {
  return {
    openings: [
      { tone: '直白', text: '我想跟你聊一下那件事，大概五分钟。', note: '' },
      { tone: '温和', text: '方便的话，能不能占用你五分钟，聊一件事？', note: '' },
      { tone: '带钩子', text: '有件事我想了两个月没敢开口，今天想说清楚。', note: '' },
    ],
    reactions: [
      { tone: '对方质疑', text: '什么事？你直接说吧。', note: '' },
      { tone: '对方冷淡', text: '我现在有点忙，晚点行吗？', note: '' },
      { tone: '对方同意', text: '行，你说。', note: '' },
    ],
  };
}

export function fallbackReply(reaction, opening) {
  const map = {
    对方质疑: { theirLine: '你这事到底想怎么样？', pitfall: '别急着解释动机，先给结论。' },
    对方冷淡: { theirLine: '嗯，然后呢？', pitfall: '别自己替对方把话说完。' },
    对方同意: { theirLine: '好，那你说说看。', pitfall: '别一同意就全盘倒出来。' },
  };
  const picked = map[reaction] || map['对方质疑'];
  return {
    theirLine: picked.theirLine,
    yourReply: '我想说的是' + asText(opening, 40),
    pitfall: picked.pitfall,
  };
}

export function fallbackClose(scene) {
  return {
    line1: asText(scene, 40) || '我想跟你聊一件事，五分钟。',
    line2: '我先说结论：……',
    line3: '这样安排你觉得行吗？',
    pitfalls: ['一开口就解释太多背景', '被问住就改口', '没有说出自己想要什么'],
    checklist: ['我要的是什么，说得出来', '第一句话能背下来', '最坏情况我也想过了'],
  };
}

// -------------------------------------------------------------- prompting

export const prompts = {
  clarifyQuestion: clarifyQuestionPrompt,
  clarifyConverge: clarifyConvergePrompt,
  rehearseOpenings: rehearseOpeningsPrompt,
  rehearseReply: rehearseReplyPrompt,
  rehearseClose: rehearseClosePrompt,
};
