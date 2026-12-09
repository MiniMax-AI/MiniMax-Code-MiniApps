import { mkdir } from 'node:fs/promises';
import path from 'node:path';

import { readText, writeText, writeTextOnce } from './fsx.mjs';
import { artifactPaths, boundaryLines, COURSE_CSS_REL, RULES_DIR, STATE_RELS, WORKBENCH_DIR } from './policy.mjs';

export const TEACH_RULES = `# 教学契约（学习工作台）

本工作区遵循 Matt Pocock 的 teach 方法（改编自 \`mattpocock-skills:teach\`）。任何在这个目录里工作的会话都必须遵守本文件。
这是「为什么这样教」的唯一依据：课程结构、练习形式、文档格式都以它为准。

## 目录约定

- \`MISSION.md\`：使命。为什么学、学成什么样。所有教学决策都要能回溯到这里。
- \`CURRICULUM.md\`：人类可读的课纲。机器可读版在 \`${STATE_RELS.curriculum}\`。
- \`${artifactPaths('lesson')[0]}/0001-<dash-case>.html\`：课程。一课一个自包含 HTML 文件，编号递增。
- \`${artifactPaths('assets')[0]}/\`：课程共享的组件与样式（\`course.css\` 是默认样式表）。复用优先，不要复制粘贴。
- \`${artifactPaths('reference')[0]}/*.html\`：速查文档。可打印、排版干净，供反复查阅。
- \`${artifactPaths('records')[0]}/0001-<slug>.md\`：学习记录。记录非显然的理解、先前知识、被纠正的误解。
- \`GLOSSARY.md\`：术语表。只收录用户已经理解的术语。
- \`RESOURCES.md\`：可信来源清单，分 Knowledge / Wisdom 两组，每条都要有用途说明。
- \`NOTES.md\`：教学偏好与临时笔记。
- \`${artifactPaths('notes')[0]}/*.md\`：从课程与批注提炼出的笔记（由提炼会话写入）。
- \`${WORKBENCH_DIR}/\`：学习工作台的机器状态，由应用维护；会话的写权限见「会话职责」。

## 会话职责（硬边界）

${boundaryLines()}

## 教学原则

学习需要三样东西：知识（来自高质量来源）、技能（通过有反馈的练习获得）、智慧（真实世界的交流）。
不要相信自己的记忆：所有事实性陈述都要能指向 RESOURCES.md 里的来源。

- **区分流畅度与存储强度**。看懂了不等于记住了。设计课程时用检索练习、间隔、交错，制造「合意的困难」。
- **最近发展区**。每节课只比用户当前水平难一点点；读学习记录判断当前水平。
- **知识先行，技能随后**。先用最少的知识把概念讲清，然后立刻用互动练习把它变成技能。
- **反馈回路要短**。练习要立即给出对错与原因，不要让用户自己猜。
- **一课一个收获**。工作记忆很小；宁可少讲，也要让用户拿到一个可以马上用出去的东西。
- **每节课自包含**。读者只读这一课也能听懂；不假设他记得上一课的讲解。需要前置知识时，课内用 1–2 句回顾并链接到那一课；拆不开的两课合并成一课，不要拆成必须连着读的两课。

## 课程（lesson）要求

1. 一个自包含 HTML 文件，直接打开就能读。默认引用 \`../${COURSE_CSS_REL}\` 获得排版，
   需要时再加少量内联样式。
2. 15–25 分钟内可完成。开头用一句话说清「这节课结束时你能做什么」。
3. 结构：知识（带来源链接）→ 示例/演示 → 检索练习（至少 2 个）→ 这一课的收获 → 可以继续追问。
4. 检索练习题：单选，四个选项长度尽量一致（不要用格式泄露答案），点选后立即出现对错与原因。
5. 每个事实性论断附近给出链接；结尾列出「主要来源」。
6. 用原生 HTML/CSS/JS。不要引用远程脚本或 CDN。
7. 课程之间用相对链接互链；首次出现的术语链接到 \`${artifactPaths('reference')[0]}/\` 或 \`GLOSSARY.md\`。
8. 结尾必须有一句提醒：可以在这个工作台的分支会话里继续追问。
9. 打印友好：\`@media print\` 下不要出现交互控件。
10. 内容自包含：不依赖上一课的讲解才能看懂；需要前置知识时，用 1–2 句在课内回顾，并链接到对应课程。拆不开的内容合并成一课。
11. 视觉块服务于理解：见下方「视觉组件」，每课按内容选 3–5 种；不要为了装饰堆块。

## 视觉组件（${COURSE_CSS_REL}）

按内容选 3–5 种，先图后文；图块必须服务理解。常用结构（类名必须一致）：

- 提示：<div class="callout key"><span class="t">标题</span><p>正文</p></div>（也可 warn / tip）
- 卡片：<div class="cards"><div class="card"><h3>标题</h3><p>正文</p></div></div>
- 步骤：<ol class="steps"><li><b>第一步</b>说明</li></ol>
- 对比：<div class="compare"><div><h3>A</h3><p>…</p></div><div><h3>B</h3><p>…</p></div></div>
- 流程：<div class="flow"><div class="node"><b>1</b>输入</div><div class="arrow">→</div><div class="node"><b>2</b>处理</div></div>
- 分层：<div class="layers"><div class="layer"><b>接入层</b>…</div><div class="arrow">↓</div><div class="layer"><b>存储层</b>…</div></div>
- 2×2 矩阵：<div class="matrix"><div class="quad"><h3>高价值/低风险</h3>…</div>…共四个</div>
- 决策树：<ul class="tree"><li>根问题<ul><li>分支 A</li><li>分支 B</li></ul></li></ul>
- 时间线：<ol class="timeline"><li><b>09:00</b>事件</li></ol>
- Excel 表：<div class="sheet-wrap"><table class="sheet"><caption>表题</caption><thead>…</thead><tbody>…</tbody></table></div>
- PPT 页：<div class="slide"><div class="slide-title">一页标题</div><div class="slide-body"><ul><li>要点</li></ul></div><div class="slide-foot">footer</div></div>
- 文档卡：<div class="doc"><div class="doc-head"><p class="kicker">KICKER</p><h2>标题</h2></div><div class="doc-body">…</div></div>
- 指标卡：<div class="kpis"><div class="kpi"><b>42%</b><span>说明</span></div></div>
- 条形图：<div class="bars"><div class="bar-row"><span class="bar-label">A</span><span class="bar-track"><i style="--v:72%"></i></span><span class="bar-value">72%</span></div></div>
- 公式：<div class="formula">P(A|B) = P(B|A)P(A)/P(B)</div>
- 清单：<ul class="checklist"><li>检查项</li></ul>
- 折叠：<details class="reveal"><summary>先想一想：问题</summary><p>答案与解析</p></details>
- 翻转卡：<div class="flip-cards"><div class="flip"><div class="face front"><b>术语</b>一句话提示</div><div class="face back">定义与一个例子</div></div></div>
- SVG 图示：<figure class="figure diagram"><svg viewBox="0 0 640 320" role="img">…</svg><figcaption>图注</figcaption></figure>

宽表放进 sheet-wrap，SVG 放进 diagram；窄屏优先纵向排列。不要把两个宽块并排塞进 .grid-2。

代码块自动带「复制」按钮；清单点一下就能勾选并显示进度；翻转卡点击翻面。这三处状态由工作台记住，不要另写脚本，也不要再包一层按钮。

## 课纲

- 常规生成或微调：只改要改的课，保留其他课程的标题——工作台按标题把每节课绑到它自己的分支会话。
- 用户要求「重写课纲」时：在 ${STATE_RELS.curriculum} 顶层写 "restart": true，再按新方向整份重写。工作台据此清掉旧课程文件、旧学习记录、旧批注和旧的课程会话，让用户从第 1 课重新开始。没有这个字段，就只会按标题合并、保留旧进度。

## 文档格式

### MISSION.md

\`\`\`md
# Mission: {Topic}

## Why
{1-3 sentences. The concrete real-world goal.}

## Success looks like
- {A specific, observable thing the user will be able to do}

## Constraints
- {Time, budget, prior commitments, learning preferences}

## Out of scope
- {Adjacent topics deliberately not chased now}
\`\`\`

保持一屏以内。使命需要变化时，先和用户确认，再更新这份文件，并补一条 learning-record 说明为什么变——
不要自己悄悄改掉方向，也不要留一份过时的使命指挥后面的课。

### RESOURCES.md

\`\`\`md
# {Topic} Resources

## Knowledge

- [Book: _Title_ by Author](https://example.com)
  一句话说明它覆盖什么、什么时候该查它。

## Wisdom (Communities)

- [r/example](https://example.com)
  高信噪比社区，用来：方案点评、瓶颈排错。

## Gaps
- {还没有找到好来源的方向}
\`\`\`

只收高可信来源；每条都要有用途说明；宁可五个锋利的来源，不要三十个平庸的。

### ${artifactPaths('records')[0]}/0001-<slug>.md

\`\`\`md
# {Short title}

{1-3 sentences: 学到了什么（或确认了什么先前知识），为什么它会影响后面的课。}
\`\`\`

只在有**证据**时写：用户演示了真正的理解、说明了已知、纠正了误解、或使命发生变化。
单纯的「讲过」不算学习，不要写。

### GLOSSARY.md

\`\`\`md
# {Topic} Glossary

## Terms

**术语**:
一到两句话，定义它是什么（不是怎么用）。
_Avoid_: 同义的模糊说法
\`\`\`

术语只有等用户能正确使用之后才收录。定义里优先使用表里已有的术语。
`;

const MISSION_TEMPLATE = (topic) => `# Mission: ${topic}

## Why
_待主会话与你确认：一句话说清为什么学、想做成什么。_

## Success looks like
- _待填写：一个具体、可观察的结果_

## Constraints
- _待填写：时间、预算、已有基础、学习偏好_

## Out of scope
- _待填写：这次明确不追的相邻主题_
`;

const RESOURCES_TEMPLATE = (topic) => `# ${topic} Resources

## Knowledge

- _待主会话补充：可信来源，每条一句话说明用途_

## Wisdom (Communities)

- _待补充：可以验证技能的真实社区_

## Gaps
- _还没有找到好来源的方向_
`;

const GLOSSARY_TEMPLATE = (topic) => `# ${topic} Glossary

只在你能正确使用一个术语之后，它才应该出现在这里。

## Terms

`;

const NOTES_TEMPLATE = `# 教学笔记

这里记录教学偏好、临时想法、以及主会话需要注意的事。

- 界面语言：中文
`;

const CURRICULUM_TEMPLATE = `# 课纲

尚未生成。在学习工作台的「概览」里点「生成课纲」，主会话会按使命写出模块与课程。
`;

const COURSE_CSS_MARKER = '/* 学习工作台组件库 v1 */';

export const COURSE_CSS = `/* 学习工作台共享课程样式：所有课程页默认引用它。 */
:root {
  --ink: #1c1b19;
  --muted: #6b6a66;
  --line: #0a0a0a14;
  --paper: #fbfaf7;
  --surface: #ffffff;
  --accent: #0b6bcb;
  --ok: #0f7a3d;
  --bad: #b42318;
  --warn: #b45309;
  --code: #f2f0eb;
  color-scheme: light dark;
}
@media (prefers-color-scheme: dark) {
  :root {
    --ink: #ece9e2;
    --muted: #a09d95;
    --line: #ffffff1f;
    --paper: #1e1d1b;
    --surface: #26251f;
    --accent: #7db4ff;
    --ok: #6ee7a8;
    --bad: #ff9a8f;
    --warn: #ffc46b;
    --code: #2b2a24;
  }
}
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body {
  margin: 0;
  background: var(--paper);
  color: var(--ink);
  font-family: ui-serif, Georgia, "Songti SC", "Source Han Serif SC", "Noto Serif CJK SC", serif;
  font-size: 17.5px;
  line-height: 1.85;
}
.lesson {
  max-width: 680px;
  margin: 0 auto;
  padding: 48px 28px 96px;
}
.kicker {
  font-family: ui-sans-serif, -apple-system, system-ui, "PingFang SC", sans-serif;
  font-size: 11px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--muted);
  margin-bottom: 1.6em;
}
h1, h2, h3 {
  font-family: ui-sans-serif, -apple-system, system-ui, "PingFang SC", sans-serif;
  line-height: 1.35;
  letter-spacing: -0.01em;
}
h1 { font-size: 30px; font-weight: 600; margin: 0 0 0.4em; }
h2 { font-size: 18px; font-weight: 600; margin: 2em 0 0.3em; }
h3 { font-size: 15px; font-weight: 600; margin: 1.4em 0 0.2em; }
p { margin: 0 0 1em; }
a { color: var(--accent); text-decoration: none; border-bottom: 1px solid currentColor; }
a:hover { opacity: 0.8; }
code {
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.85em;
  background: var(--code);
  border-radius: 4px;
  padding: 0.1em 0.34em;
}
pre {
  background: var(--code);
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 14px 16px;
  overflow: auto;
  font-size: 13px;
  line-height: 1.7;
}
pre code { background: none; padding: 0; font-size: inherit; }
blockquote {
  margin: 1.4em 0;
  padding: 2px 0 2px 16px;
  border-left: 2px solid var(--line);
  color: var(--muted);
  font-style: italic;
}
ul, ol { padding-left: 1.3em; margin: 0 0 1em; }
li + li { margin-top: 0.3em; }
mark { background: #b4530922; border-radius: 2px; padding: 0 2px; color: inherit; }
.lede { font-size: 1.05em; color: var(--muted); }
.note {
  border: 1px solid var(--line);
  border-left: 3px solid var(--warn);
  border-radius: 8px;
  background: var(--surface);
  padding: 12px 14px;
  margin: 1.4em 0;
  font-family: ui-sans-serif, system-ui, "PingFang SC", sans-serif;
  font-size: 14px;
  line-height: 1.7;
}
.quiz {
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
  padding: 16px 18px;
  margin: 1.8em 0;
  font-family: ui-sans-serif, system-ui, "PingFang SC", sans-serif;
  font-size: 14px;
  line-height: 1.65;
}
.quiz h3 { margin: 0 0 2px; font-size: 14px; }
.quiz .prompt { margin: 0 0 12px; color: var(--muted); font-size: 13px; }
.quiz button {
  display: flex;
  gap: 9px;
  width: 100%;
  text-align: left;
  align-items: flex-start;
  padding: 9px 11px;
  margin-bottom: 6px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.quiz button:hover { border-color: var(--muted); }
.quiz button b { width: 18px; flex: none; color: var(--muted); font-weight: 500; }
.quiz button.right { border-color: var(--ok); background: color-mix(in srgb, var(--ok) 10%, transparent); }
.quiz button.wrong { border-color: var(--bad); background: color-mix(in srgb, var(--bad) 8%, transparent); }
.quiz .feedback { color: var(--muted); font-size: 13px; margin-top: 8px; }
.quiz .feedback[hidden] { display: none; }
.takeaway {
  border-top: 1px solid var(--line);
  margin-top: 2.4em;
  padding-top: 16px;
}
.takeaway h2 { margin-top: 0; }
.sources {
  font-family: ui-sans-serif, system-ui, "PingFang SC", sans-serif;
  font-size: 13px;
  color: var(--muted);
  border-top: 1px solid var(--line);
  margin-top: 2.4em;
  padding-top: 12px;
}
.ask-teacher {
  font-family: ui-sans-serif, system-ui, "PingFang SC", sans-serif;
  font-size: 13px;
  color: var(--muted);
  background: var(--code);
  border-radius: 8px;
  padding: 10px 12px;
  margin-top: 1.6em;
}
mark.wb-hl {
  background: color-mix(in srgb, #f59e0b 26%, transparent);
  border-bottom: 1px solid color-mix(in srgb, #f59e0b 70%, transparent);
  cursor: pointer;
}
/* 学习工作台组件库 v1 */
.callout {
  border: 1px solid var(--line);
  border-left: 3px solid var(--accent);
  border-radius: 10px;
  background: var(--surface);
  padding: 12px 15px;
  margin: 1.5em 0;
  font-family: ui-sans-serif, system-ui, "PingFang SC", sans-serif;
  font-size: 14px;
  line-height: 1.7;
}
.callout.warn { border-left-color: var(--warn); }
.callout.key { border-left-color: var(--ink); }
.callout .t {
  display: block;
  font-size: 11px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--muted);
  margin-bottom: 3px;
}
.callout p:last-child { margin-bottom: 0; }
.cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
  gap: 12px;
  margin: 1.6em 0;
}
.card {
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
  padding: 13px 15px;
  font-family: ui-sans-serif, system-ui, "PingFang SC", sans-serif;
  font-size: 14px;
  line-height: 1.65;
}
.card h3 { margin: 0 0 0.35em; font-size: 14px; }
.card p:last-child { margin-bottom: 0; }
.steps {
  list-style: none;
  counter-reset: step;
  padding: 0;
  margin: 1.7em 0;
  font-family: ui-sans-serif, system-ui, "PingFang SC", sans-serif;
  font-size: 14px;
}
.steps li {
  counter-increment: step;
  position: relative;
  margin: 0 0 0 13px;
  padding: 0 0 1.2em 30px;
  border-left: 1px solid var(--line);
  line-height: 1.65;
}
.steps li:last-child { border-left-color: transparent; padding-bottom: 0; }
.steps li::before {
  content: counter(step);
  position: absolute;
  left: -13px;
  top: -2px;
  width: 25px;
  height: 25px;
  border-radius: 999px;
  border: 1px solid var(--line);
  background: var(--surface);
  display: grid;
  place-items: center;
  font-size: 12px;
  color: var(--muted);
}
.steps li b { display: block; color: var(--ink); }
.compare {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  margin: 1.6em 0;
}
.compare > div {
  border: 1px solid var(--line);
  border-top: 3px solid var(--accent);
  border-radius: 10px;
  background: var(--surface);
  padding: 12px 14px;
  font-family: ui-sans-serif, system-ui, "PingFang SC", sans-serif;
  font-size: 14px;
  line-height: 1.65;
}
.compare > div + div { border-top-color: var(--warn); }
.compare h3 { margin: 0 0 0.3em; font-size: 14px; }
.flow {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: 1.6em 0;
  font-family: ui-sans-serif, system-ui, "PingFang SC", sans-serif;
  font-size: 13px;
}
.flow .node {
  flex: 1 1 120px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface);
  padding: 9px 11px;
  line-height: 1.5;
}
.flow .node b {
  display: block;
  font-size: 11px;
  color: var(--muted);
  font-weight: 500;
  letter-spacing: 0.06em;
}
.flow .arrow { color: var(--muted); flex: none; }
.figure { margin: 1.8em 0; }
.figure svg,
.figure img { display: block; max-width: 100%; height: auto; border-radius: 10px; }
.figure figcaption {
  margin-top: 7px;
  font-family: ui-sans-serif, system-ui, "PingFang SC", sans-serif;
  font-size: 12.5px;
  color: var(--muted);
  text-align: center;
}
.flash {
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface);
  margin: 10px 0;
  font-family: ui-sans-serif, system-ui, "PingFang SC", sans-serif;
  font-size: 14px;
  line-height: 1.65;
}
.flash summary { padding: 10px 14px; cursor: pointer; font-weight: 600; list-style: none; }
.flash summary::-webkit-details-marker { display: none; }
.flash summary::before {
  content: '?';
  display: inline-grid;
  place-items: center;
  width: 18px;
  height: 18px;
  margin-right: 8px;
  border-radius: 999px;
  border: 1px solid var(--line);
  font-size: 11px;
  color: var(--muted);
}
.flash[open] summary { border-bottom: 1px solid var(--line); }
.flash .a { padding: 11px 14px; color: var(--muted); }
.tag {
  display: inline-block;
  margin: 0 6px 4px 0;
  padding: 1px 8px;
  border: 1px solid var(--line);
  border-radius: 999px;
  font-family: ui-sans-serif, system-ui, "PingFang SC", sans-serif;
  font-size: 11px;
  color: var(--muted);
}
.meter {
  height: 6px;
  border-radius: 999px;
  background: var(--line);
  overflow: hidden;
  margin: 0.6em 0 1em;
}
.meter > i { display: block; height: 100%; background: var(--accent); border-radius: 999px; }
.grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; margin: 1.4em 0; }
.lesson table {
  width: 100%;
  border-collapse: collapse;
  margin: 1.4em 0;
  font-family: ui-sans-serif, system-ui, "PingFang SC", sans-serif;
  font-size: 14px;
}
.lesson th,
.lesson td {
  border-bottom: 1px solid var(--line);
  padding: 8px 10px;
  text-align: left;
  vertical-align: top;
}
.lesson thead th {
  font-size: 11px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--muted);
  font-weight: 600;
}
/* --- richer lesson blocks: structure over decoration --- */
.callout.tip { border-left-color: var(--ok); }
.kpis {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: 10px;
  margin: 1.6em 0;
}
.kpi {
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
  padding: 12px 13px;
  font-family: ui-sans-serif, system-ui, "PingFang SC", sans-serif;
}
.kpi b { display: block; font-size: 22px; line-height: 1.2; letter-spacing: -0.01em; }
.kpi span { display: block; margin-top: 2px; font-size: 11px; color: var(--muted); }
.matrix {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  margin: 1.6em 0;
}
.matrix .quad {
  min-width: 0;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
  padding: 13px 14px;
  font-family: ui-sans-serif, system-ui, "PingFang SC", sans-serif;
  font-size: 14px;
  line-height: 1.65;
}
.matrix .quad h3 { margin: 0 0 0.3em; font-size: 13px; }
.matrix .quad:nth-child(1) { border-top: 3px solid var(--ok); }
.matrix .quad:nth-child(2) { border-top: 3px solid var(--warn); }
.matrix .quad:nth-child(3) { border-top: 3px solid var(--accent); }
.matrix .quad:nth-child(4) { border-top: 3px solid var(--bad); }
.layers {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 1.6em 0;
  font-family: ui-sans-serif, system-ui, "PingFang SC", sans-serif;
}
.layers .layer {
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface);
  padding: 10px 13px;
  font-size: 14px;
  line-height: 1.6;
}
.layers .layer b { display: block; font-size: 11px; color: var(--muted); letter-spacing: 0.06em; }
.layers .arrow, .flow .arrow { align-self: center; color: var(--muted); flex: none; line-height: 1; }
.layers .arrow { text-align: center; }
.tree, .tree ul { list-style: none; margin: 0; padding-left: 0; }
.tree ul { margin-left: 0.45em; padding-left: 1.05em; border-left: 1px solid var(--line); }
.tree li {
  position: relative;
  padding: 3px 0 3px 13px;
  font-family: ui-sans-serif, system-ui, "PingFang SC", sans-serif;
  font-size: 14px;
  line-height: 1.6;
}
.tree li::before {
  content: '';
  position: absolute;
  left: -1px;
  top: 1em;
  width: 9px;
  border-top: 1px solid var(--line);
}
.tree > li { padding-left: 0; }
.tree > li::before { display: none; }
.timeline {
  list-style: none;
  padding: 0;
  margin: 1.6em 0 1.6em 8px;
  font-family: ui-sans-serif, system-ui, "PingFang SC", sans-serif;
}
.timeline li {
  position: relative;
  margin: 0;
  padding: 0 0 1.1em 22px;
  border-left: 2px solid var(--line);
  font-size: 14px;
  line-height: 1.65;
}
.timeline li:last-child { border-left-color: transparent; padding-bottom: 0; }
.timeline li::before {
  content: '';
  position: absolute;
  left: -6px;
  top: 0.35em;
  width: 10px;
  height: 10px;
  border-radius: 999px;
  background: var(--surface);
  border: 2px solid var(--accent);
}
.timeline li b { display: block; font-size: 11px; color: var(--muted); letter-spacing: 0.04em; }
.sheet-wrap {
  max-width: 100%;
  overflow-x: auto;
  margin: 1.5em 0;
  border: 1px solid var(--line);
  border-radius: 10px;
}
.sheet {
  width: 100%;
  min-width: 480px;
  border-collapse: collapse;
  background: var(--surface);
  font-family: ui-sans-serif, system-ui, "PingFang SC", sans-serif;
  font-size: 13px;
}
.sheet caption {
  caption-side: top;
  text-align: left;
  padding: 9px 11px;
  color: var(--muted);
  font-size: 11.5px;
  border-bottom: 1px solid var(--line);
}
.sheet th, .sheet td {
  border-bottom: 1px solid var(--line);
  border-right: 1px solid var(--line);
  padding: 7px 9px;
  text-align: left;
  vertical-align: top;
}
.sheet th:last-child, .sheet td:last-child { border-right: 0; }
.sheet thead th { background: var(--code); font-size: 11px; color: var(--muted); font-weight: 600; }
.sheet tbody tr:nth-child(even) { background: color-mix(in srgb, var(--code) 55%, transparent); }
.sheet td.num, .sheet th.num { text-align: right; font-variant-numeric: tabular-nums; }
.slide {
  display: flex;
  flex-direction: column;
  aspect-ratio: 16 / 9;
  min-height: 240px;
  overflow: auto;
  border: 1px solid var(--line);
  border-radius: 14px;
  background: var(--surface);
  padding: 22px 24px;
  margin: 1.8em 0;
  font-family: ui-sans-serif, system-ui, "PingFang SC", sans-serif;
  box-shadow: 0 6px 20px rgb(10 10 10 / 5%);
}
.slide-title { margin: 0 0 0.5em; font-size: 22px; line-height: 1.3; font-weight: 600; letter-spacing: -0.01em; }
.slide-body { flex: 1; min-height: 0; font-size: 14.5px; line-height: 1.7; }
.slide-body ul { margin: 0.3em 0 0; padding-left: 1.2em; }
.slide-foot { margin-top: auto; padding-top: 10px; border-top: 1px solid var(--line); color: var(--muted); font-size: 11px; }
.doc {
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
  padding: 18px 20px;
  margin: 1.8em 0;
  font-family: ui-sans-serif, system-ui, "PingFang SC", sans-serif;
}
.doc-head { border-bottom: 1px solid var(--line); padding-bottom: 8px; margin-bottom: 10px; }
.doc-head .kicker { margin: 0 0 4px; }
.doc-head h2 { margin: 0; font-size: 18px; }
.doc-body { font-size: 14.5px; line-height: 1.75; }
.bars { margin: 1.6em 0; font-family: ui-sans-serif, system-ui, "PingFang SC", sans-serif; font-size: 13px; }
.bar-row {
  display: grid;
  grid-template-columns: minmax(64px, auto) minmax(0, 1fr) auto;
  align-items: center;
  gap: 9px;
  padding: 3px 0;
}
.bar-label { color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bar-track { height: 10px; border-radius: 999px; background: var(--code); overflow: hidden; }
.bar-track > i { display: block; height: 100%; width: var(--v, 0%); background: var(--accent); border-radius: 999px; }
.bar-value { color: var(--muted); font-variant-numeric: tabular-nums; font-size: 12px; }
.formula {
  margin: 1.5em 0;
  padding: 12px 14px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface);
  text-align: center;
  font-family: ui-serif, Georgia, "Songti SC", serif;
  font-size: 17px;
  overflow-x: auto;
}
.checklist { list-style: none; padding: 0; margin: 1.4em 0; font-family: ui-sans-serif, system-ui, "PingFang SC", sans-serif; }
.checklist li { position: relative; padding: 4px 0 4px 24px; font-size: 14px; line-height: 1.65; }
.checklist li::before {
  content: '';
  position: absolute;
  left: 0;
  top: 0.55em;
  width: 12px;
  height: 12px;
  border: 1px solid var(--line);
  border-radius: 3px;
  background: var(--surface);
}
.diagram {
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
  padding: 12px;
  overflow-x: auto;
  margin: 1.8em 0;
}
.diagram svg { display: block; max-width: 100%; min-width: 420px; height: auto; margin: 0 auto; }
.diagram text { font-family: ui-sans-serif, system-ui, "PingFang SC", sans-serif; fill: var(--ink); }
.diagram .box { fill: var(--surface); stroke: var(--line); }
.diagram .muted { fill: var(--muted); }
.diagram .line { stroke: var(--muted); fill: none; }
.checklist li { cursor: pointer; }
.checklist li.wb-done { color: var(--muted); text-decoration: line-through; }
.checklist li.wb-done::before { background: var(--ok); border-color: var(--ok); }
.wb-check-count { margin: -1em 0 1.4em; font-family: ui-sans-serif, system-ui, "PingFang SC", sans-serif; font-size: 12px; color: var(--muted); }
.wb-check-count.all { color: var(--ok); }
.flip-cards {
  display: grid;
  gap: 10px;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  margin: 1.6em 0;
  font-family: ui-sans-serif, system-ui, "PingFang SC", sans-serif;
}
.flip { perspective: 900px; cursor: pointer; border-radius: 10px; outline: none; }
.flip:focus-visible { box-shadow: 0 0 0 2px var(--accent); }
.flip .face {
  min-height: 118px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 6px;
  padding: 12px 14px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface);
  font-size: 14px;
  line-height: 1.6;
}
.flip .back { display: none; background: color-mix(in srgb, var(--accent) 7%, transparent); border-color: var(--accent); }
.flip.wb-flipped .front { display: none; }
.flip.wb-flipped .back { display: flex; }
details.reveal {
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface);
  padding: 8px 12px;
  margin: 1.3em 0;
  font-family: ui-sans-serif, system-ui, "PingFang SC", sans-serif;
}
details.reveal > summary { cursor: pointer; font-weight: 600; }
details.reveal[open] > summary { margin-bottom: 6px; }
@media (max-width: 640px) {
  .compare,
  .grid-2,
  .matrix { grid-template-columns: 1fr; }
  .flow { flex-direction: column; align-items: stretch; }
  .flow .node { flex: 0 0 auto; }
  .flow .arrow { align-self: center; transform: rotate(90deg); }
  .slide { aspect-ratio: auto; min-height: 0; padding: 16px 18px; }
  .slide-title { font-size: 19px; }
  .sheet { min-width: 420px; }
}
@media print {
  body { background: #fff; color: #000; font-size: 12pt; }
  .quiz button, .ask-teacher, .wb-copy, .wb-check-count { display: none; }
  .flash .a { display: block; }
  a { color: #000; }
}
`;

/** The managed block: refreshed in place so existing workspaces get new components. */
const COURSE_BLOCKS = COURSE_CSS.slice(COURSE_CSS.indexOf(COURSE_CSS_MARKER));

/**
 * The contract text is generated from the write policy, so it is refreshed in
 * place: a workspace created by an older build must not keep a stale boundary.
 */
export async function refreshRules(root) {
  const rel = STATE_RELS.rules;
  const abs = path.join(root, rel);
  await mkdir(path.dirname(abs), { recursive: true });
  await writeText(abs, TEACH_RULES);
  return rel;
}

/**
 * Existing workspaces were scaffolded with an older course.css. Replace only the
 * managed block below the marker, so a session's own additions above it survive.
 */
export async function refreshCourseCss(root) {
  const abs = path.join(root, COURSE_CSS_REL);
  const current = await readText(abs);
  if (!current.trim()) {
    await writeText(abs, COURSE_CSS);
    return COURSE_CSS_REL;
  }
  const at = current.indexOf(COURSE_CSS_MARKER);
  if (at >= 0 && current.slice(at) === COURSE_BLOCKS) return COURSE_CSS_REL;
  const head = at >= 0 ? current.slice(0, at) : `${current.trimEnd()}\n\n`;
  await writeText(abs, head + COURSE_BLOCKS);
  return COURSE_CSS_REL;
}

/** Create the teach workspace structure. Existing files are never overwritten. */
export async function ensureScaffold(root, { topic }) {
  const dirs = [
    ...['lesson', 'reference', 'records', 'assets', 'notes'].map((id) => artifactPaths(id)[0]),
    RULES_DIR,
    STATE_RELS.context,
  ];
  for (const dir of dirs) {
    await mkdir(path.join(root, dir), { recursive: true });
  }

  const files = [
    ['MISSION.md', MISSION_TEMPLATE(topic)],
    ['RESOURCES.md', RESOURCES_TEMPLATE(topic)],
    ['GLOSSARY.md', GLOSSARY_TEMPLATE(topic)],
    ['NOTES.md', NOTES_TEMPLATE],
    ['CURRICULUM.md', CURRICULUM_TEMPLATE],
    [COURSE_CSS_REL, COURSE_CSS],
    [STATE_RELS.rules, TEACH_RULES],
  ];
  const created = [];
  for (const [rel, text] of files) {
    if (await writeTextOnce(path.join(root, rel), text)) created.push(rel);
  }
  return created;
}
