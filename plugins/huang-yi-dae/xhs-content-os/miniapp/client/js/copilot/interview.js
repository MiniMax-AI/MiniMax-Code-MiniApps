export const INTERVIEW_STAGE_LABELS = {
  disabled: '未启用',
  interview: '采访',
  outline: '大纲',
  rephrase: '复述',
  draft: '成稿',
  done: '已采用',
};

export function interviewDisplayText(rawText) {
  const source = String(rawText || '');
  const marker = source.match(/^【阶段动作：([^】]+)】\n?([\s\S]*)$/);
  if (!marker) return source;
  if (marker[1] === 'interview') return '开始访谈';
  if (marker[1] === 'outline') return '结束采访，生成大纲';
  if (marker[1] === 'reference') return '生成参考说法';
  if (marker[1] === 'draft') return '根据底稿成稿';
  if (marker[1] === 'revise-draft') {
    const requirement = marker[2].split('我的修改要求：')[1]?.trim();
    return requirement ? '让 AI 修改候选稿：' + requirement : '让 AI 修改候选稿';
  }
  return source;
}

export function interviewCommand(action) {
  if (action === 'outline') {
    return '【阶段动作：outline】\n采访暂时到这里。请只基于下方底稿整理一页大纲，严格按“# 主心骨 / # 大纲 / # 不写什么”三个一级标题输出；不要写正文，不要补造作者没说过的观点、例子或数字。';
  }
  if (action === 'reference') {
    return '【阶段动作：reference】\n请按已确认大纲找出底稿缺少作者原话的地方。每节列 3–6 条参考说法，只列要讲的事实、例子、数字和问题，不写可以直接粘贴的成品句子；严格使用“# 参考说法”作为一级标题。';
  }
  if (action === 'draft') {
    return '【阶段动作：draft】\n请根据已确认主心骨、大纲和完整底稿写一篇 Markdown 文章。只使用作者原话，可删口头重复、改错字和语病；关键开头、结尾或核心观点缺失时用 [待作者补充：……] 标出，不要编造。只输出正文 Markdown，不要解释写作过程。';
  }
  if (action === 'revise-draft') {
    return '【阶段动作：revise-draft】\n请在我的修改要求基础上修改当前候选稿，只改我指出的地方和必须连带修改的地方；不要新增未经底稿支持的观点。只输出修改后的完整 Markdown 正文。';
  }
  return '';
}

function formatTurns(turns) {
  return (turns || []).map((turn, index) => {
    const role = turn.role === 'author' ? '作者原话' : 'AI 问题/说明';
    const kind = turn.kind === 'correction' ? '（勘误）' : turn.kind === 'reference' ? '（复述）' : '';
    return '【R' + (index + 1) + ' · ' + role + kind + '】\n' + turn.content;
  }).join('\n\n');
}

export function buildInterviewPrompt({ userText, interview, caseData }) {
  const state = interview || {};
  const directive = [
    '你正在执行采访式写作。作者的事实和观点只来自作者原话；缺例子、缺原因就问，不替作者编，也不编读者的痛点和误区。',
    '采访阶段每轮只问 1–2 个问题，顺着作者上一轮回答追问，站在读者位置问具体步骤、成本、卡点、判断标准和边界。作者说“差不多、大概、有时候”时追问真实例子或数字。',
    '作者原话必须逐字保留，只追加不改写。不要自动进入下一阶段；阶段由作者点击按钮决定。',
    '大纲阶段只输出一句话主心骨、按读者问题顺序排列的叙事线、篇幅比例、开头先放什么和不写什么。',
    '参考说法阶段只列事实、例子、数字和问题，不写成成品句子；作者复述后才进入正文。',
    '成稿阶段只用底稿原话，允许删口头重复、改错字和语病；缺失关键内容用 [待作者补充：……] 标出，不擅自补观点。',
    '不要调用外部插件，不要修改文件，不要发布。文件写入只由作者点击“采用为正文”触发。',
  ].join('\n');
  const context = [
    '案例标题：' + (caseData?.title || ''),
    '创作意图：' + (caseData?.intent || '留空'),
    '选用灵感：' + ((caseData?.ideas || []).map((idea) => idea.title).join('；') || '无'),
    '当前阶段：' + (INTERVIEW_STAGE_LABELS[state.status] || state.status || '采访'),
    '想写什么：' + (state.topic || '留空'),
    '写给谁：' + (state.audience || '留空'),
    '为什么现在写：' + (state.goal || '留空'),
    '已确认主心骨：' + (state.thesis || '尚未确认'),
    '已确认大纲：\n' + (state.outline || '尚未确认'),
    '不写什么：\n' + ((state.omissions || []).join('\n') || '无'),
    '参考说法：\n' + ((state.referencePoints || []).join('\n') || '无'),
    '当前候选稿：\n' + (state.draft || '尚无候选稿'),
  ].join('\n');
  return context + '\n\n' + directive + '\n\n完整底稿：\n' + (formatTurns(state.turns) || '（尚无作者原话）') + '\n\n作者本轮输入：\n' + userText;
}

export function parseOutlineResponse(text) {
  const source = String(text || '').replace(/\r\n?/g, '\n');
  const sections = { thesis: '', outline: '', omissions: [] };
  let current = '';
  for (const line of source.split('\n')) {
    const heading = line.match(/^#{1,6}\s*(主心骨|大纲|不写什么)\s*#*\s*$/);
    if (heading) {
      current = heading[1];
      continue;
    }
    if (current === '主心骨') sections.thesis += line + '\n';
    else if (current === '大纲') sections.outline += line + '\n';
    else if (current === '不写什么') {
      const cleaned = line.replace(/^\s*[-*]\s+/, '').trim();
      if (cleaned) sections.omissions.push(cleaned);
    }
  }
  sections.thesis = sections.thesis.trim();
  sections.outline = sections.outline.trim();
  if (!sections.thesis && !sections.outline) sections.outline = source.trim();
  return sections;
}

export function parseReferencePoints(text) {
  return String(text || '').replace(/\r\n?/g, '\n').split('\n')
    .map((line) => line.replace(/^\s*[-*]\s+/, '').trim())
    .filter((line) => line && !/^#{1,6}\s+/.test(line));
}
