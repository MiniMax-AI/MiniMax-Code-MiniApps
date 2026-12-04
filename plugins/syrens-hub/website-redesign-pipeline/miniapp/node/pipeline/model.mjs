// 真实模型调用：设计方向 → 改动方案；逐行文案差异 + 敏感词 → 合规裁决
// 一律用 context.agent 跑真模型，不用关键词模拟；解析失败如实报错，不补默认答案。
import { randomUUID } from 'node:crypto';

function parseJson(text) {
  if (!text) throw new Error('模型没有返回内容');
  const cleaned = String(text).replace(/```(?:json)?/gi, '').trim();
  const start = cleaned.indexOf('{');
  if (start < 0) throw new Error('模型返回的不是 JSON');
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < cleaned.length; i++) {
    const c = cleaned[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return JSON.parse(cleaned.slice(start, i + 1));
    }
  }
  throw new Error('模型返回的 JSON 不完整');
}

async function ask(agent, text, label) {
  if (!agent) throw new Error('这个 Mini App 没有拿到 Agent 能力（manifest 未声明 agentAccess）');
  const requestId = randomUUID();
  let result;
  try {
    result = await agent.run({ text, requestId });
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : 'unknown';
    throw new Error(`${label}调用失败（${code}）：${error && error.message ? error.message : String(error)}`);
  }
  if (result.status === 'error') throw new Error(`${label}返回错误：${result.error || '未知'}`);
  if (result.status === 'aborted') throw new Error(`${label}被中止`);
  if (result.pendingQuestion) throw new Error(`${label}转成了提问，本流水线要求一次性返回 JSON`);
  if (!result.text) throw new Error(`${label}没有返回内容`);
  return { sessionId: result.sessionId, text: result.text };
}

const PLAN_RULES = `【硬约束】
1. 只输出一个 JSON 对象，不要解释、不要 markdown 代码块。
2. 只能改 CSS 自定义属性（--xxx）的取值，不得建议改动 HTML 结构或选择器。
3. 全站只允许一种强调色，不要引入第二种彩色。
4. 不得改动任何金额、数量、比例、日期等口径数字；文案口径沿用现有版本。
5. 不得出现「保本/保收益/稳赚/月回报率/回收期/可分配利润/出资方/IRR」这类收益承诺或分配表述。
6. 取值必须是可以直接写进 CSS 的字面量（色值、长度、字体栈），不要写变量引用、url() 或表达式。`;

export async function planChanges(agent, input) {
  const copyBlock = (input.copyLines ?? [])
    .map((g) => `【${g.section}】\n${g.lines.map((l, i) => `${i + 1}. ${l}`).join('\n')}`)
    .join('\n\n');
  const text = `你是网页改版流水线的设计执行助手。给你一个官网页面的现状和一条设计方向，请产出可以直接落到样式表 :root 的改动方案。

${PLAN_RULES}

【当前 :root 变量】
${Object.entries(input.tokens).map(([k, v]) => `--${k.replace(/^--/, '')}: ${v}`).join('\n') || '(空)'}

【当前章节顺序】
${input.sections.join(' → ')}

【页面现有文案（逐行原文，改文案只能从这里挑）】
${copyBlock || '(无)'}

【设计方向】
${input.designNote || '（未指定方向：保持现状，只做体检）'}

【输出格式】
{"tokens":{"--amber":"#e5a944"},"copy_edits":[{"find":"必须逐字抄自上面原文清单的一行","replace":"替换后的文案","reason":"为什么改"}],"notes":"一句话说明这次改了什么"}
tokens 只写要改的变量；没有把握就不写。copy_edits 只在设计方向明确要求改文案时才写；find 必须与原文清单里某一行完全一致（不要自己造措辞），找不到能逐字替换的原文就写空数组。`;

  const raw = await ask(agent, text, '设计方案');
  const plan = parseJson(raw.text);
  return {
    sessionId: raw.sessionId,
    tokens: plan.tokens && typeof plan.tokens === 'object' ? plan.tokens : {},
    copy_edits: Array.isArray(plan.copy_edits) ? plan.copy_edits : [],
    notes: typeof plan.notes === 'string' ? plan.notes : '',
    raw: raw.text,
  };
}

export async function reviewCopy(agent, input) {
  const diffText = input.diffText || '（无文案改动）';
  const hitsText = input.hits.length
    ? input.hits.map((h) => `- [${h.kind}] ${h.section} · ${h.where}：「${h.quote}」← 命中「${h.word}」（${h.note}）`).join('\n')
    : '（无敏感词命中）';

  const text = `你是公开站合规复核员。给你一份「逐行文案差异」和一份「敏感词命中候选」，请逐条裁决。

【判定标准】
1. 敏感词出现在否定、排除、风险揭示语境里是合法的。例如「不适合谁」清单里写「要求保本、保收益或固定回报承诺的任何人」，这是排除性表述，不算违规。
2. 文案改动改变了金额、数量、比例、日期等口径数字 → severity high。
3. 文案改动新增了收益承诺、收益分配结果或募集表述 → severity high。
4. 新增了身份证号、银行账号等个人敏感信息 → severity high。
5. 只改措辞、口径未变、不新增承诺 → 不列 finding。

【敏感词命中候选】
${hitsText}

【逐行文案差异】
${diffText}

【输出格式】
{"verdict":"pass|warn|block","findings":[{"severity":"high|medium|low","kind":"sensitive|copy|numeric|pii","quote":"涉及的原句","where":"章节或位置","explanation":"为什么"}],"summary":"一句话结论"}
verdict：pass 表示可以发布，warn 表示需要人看一眼，block 表示不能发布。只有 JSON，不要解释。`;

  const raw = await ask(agent, text, '文案复核');
  const review = parseJson(raw.text);
  const verdict = ['pass', 'warn', 'block'].includes(review.verdict) ? review.verdict : 'warn';
  return {
    sessionId: raw.sessionId,
    verdict,
    findings: Array.isArray(review.findings) ? review.findings : [],
    summary: typeof review.summary === 'string' ? review.summary : '',
    raw: raw.text,
  };
}
