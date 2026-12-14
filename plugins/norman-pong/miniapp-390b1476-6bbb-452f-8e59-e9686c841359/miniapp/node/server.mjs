// @ts-check
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';

/** @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext */

const COLORS = ['red', 'pink', 'coral', 'orange', 'brown', 'sand', 'lime', 'green', 'mint', 'teal', 'cyan', 'sky', 'indigo', 'violet', 'purple', 'magenta', 'gray', 'slate'];
const SLUG_RE = /^[a-z0-9][a-z0-9-]{2,40}$/;

const TEXT_EXT = new Set(['md', 'markdown', 'txt', 'json', 'jsonc', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'go', 'rs', 'java', 'kt', 'kts', 'swift', 'c', 'h', 'cc', 'cpp', 'hpp', 'cs', 'rb', 'php', 'sh', 'bash', 'zsh', 'sql', 'css', 'scss', 'less', 'html', 'htm', 'vue', 'svelte', 'yml', 'yaml', 'toml', 'ini', 'conf', 'xml', 'csv', 'gradle', 'properties']);
const TEXT_NAMES = new Set(['readme', 'license', 'licence', 'makefile', 'dockerfile', 'procfile', 'gemfile', 'rakefile', 'changelog']);

function isTextPath(rel) {
  const name = String(rel).split('/').pop() || '';
  const lower = name.toLowerCase();
  if (TEXT_NAMES.has(lower)) return true;
  const dot = lower.lastIndexOf('.');
  if (dot < 0) return false;
  return TEXT_EXT.has(lower.slice(dot + 1));
}

function safeRelPath(input) {
  const raw = String(input ?? '').replace(/\\/g, '/').trim();
  if (!raw || raw.length > 300 || raw.includes('\u0000')) return null;
  if (raw.startsWith('/') || /^[a-zA-Z]:/.test(raw)) return null;
  const parts = raw.split('/').filter((x) => x && x !== '.');
  if (!parts.length || parts.length > 12) return null;
  if (parts.some((x) => x === '..' || x.length > 120)) return null;
  if (parts.some((x) => x.charAt(0) === '.')) return null;
  return parts.join('/');
}

function modelFrom(input) {
  if (!isObj(input)) return null;
  if (typeof input.providerId !== 'string' || typeof input.modelId !== 'string') return null;
  const out = { providerId: clip(input.providerId, 80), modelId: clip(input.modelId, 120) };
  if (typeof input.variant === 'string') out.variant = clip(input.variant, 80);
  if (isObj(input.thinking) && typeof input.thinking.effort === 'string') out.thinking = { effort: clip(input.thinking.effort, 40) };
  return out.providerId && out.modelId ? out : null;
}

function randId(prefix, len = 10) {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = prefix;
  const bytes = randomBytes(len);
  for (let i = 0; i < len; i++) out += chars[bytes[i] % chars.length];
  return out;
}
function nowIso() { return new Date().toISOString(); }
function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
function clip(s, n) { s = String(s ?? ''); return s.length > n ? s.slice(0, n) : s; }

async function atomicWriteJson(path, data) {
  const tmp = `${path}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  await writeFile(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  await rename(tmp, path);
}

function sanitizeSvg(svg) {
  if (typeof svg !== 'string' || !svg.trim()) return '';
  let out = svg;
  out = out.replace(/<\s*(script|style|foreignObject|image|iframe|object|embed)\b[^>]*>[\s\S]*?<\/\s*\1\s*>/gi, '');
  out = out.replace(/<\s*(script|style|foreignObject|image|iframe|object|embed)\b[^>]*\/?>/gi, '');
  out = out.replace(/<\/?\s*a\b[^>]*>/gi, '');
  out = out.replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  out = out.replace(/\s(?:href|xlink:href|src)\s*=\s*"(?!#)[^"]*"/gi, '');
  out = out.replace(/\s(?:href|xlink:href|src)\s*=\s*'(?!#)[^']*'/gi, '');
  out = out.replace(/javascript\s*:/gi, '');
  return out;
}

function sanitizeBlocks(blocks) {
  if (!Array.isArray(blocks)) return [];
  const out = [];
  for (const b of blocks.slice(0, 12)) {
    if (!isObj(b)) continue;
    if (b.t === 'text' && typeof b.md === 'string' && b.md.trim()) {
      out.push({ t: 'text', md: b.md.slice(0, 8000) });
    } else if (b.t === 'saved' && typeof b.path === 'string') {
      out.push({ t: 'saved', path: clip(b.path, 200), note: clip(b.note ?? '', 200) });
    } else if (b.t === 'view') {
      const kind = String(b.kind ?? '');
      if (kind === 'draw' && typeof b.svg === 'string') {
        out.push({ t: 'view', kind, title: clip(b.title ?? '', 120), alt: clip(b.alt ?? '', 300), svg: sanitizeSvg(b.svg), ...(typeof b.kept === 'string' ? { kept: b.kept } : {}) });
      } else if (kind === 'steps' && typeof b.svg === 'string') {
        const steps = Array.isArray(b.steps) ? b.steps.slice(0, 9).map((s) => ({ say: clip(isObj(s) ? (s.say ?? s.md ?? '') : String(s ?? ''), 400) })).filter((s) => s.say) : [];
        out.push({ t: 'view', kind, title: clip(b.title ?? '', 120), alt: clip(b.alt ?? '', 300), steps, svg: sanitizeSvg(b.svg), ...(typeof b.kept === 'string' ? { kept: b.kept } : {}) });
      } else if (kind === 'compare' && Array.isArray(b.items) && Array.isArray(b.rows)) {
        out.push({
          t: 'view', kind,
          items: b.items.slice(0, 4).map((i) => ({ name: clip(isObj(i) ? i.name : i, 60) })),
          rows: b.rows.slice(0, 6).map((r) => ({ aspect: clip(r?.aspect ?? '', 80), values: Array.isArray(r?.values) ? r.values.slice(0, 4).map((v) => clip(v, 300)) : [] })),
          bottom: clip(b.bottom ?? '', 300),
        });
      } else if (kind === 'formula' && typeof b.tex === 'string') {
        out.push({
          t: 'view', kind, tex: clip(b.tex, 600),
          parts: Array.isArray(b.parts) ? b.parts.slice(0, 8).map((p) => ({ sym: clip(p?.sym ?? '', 40), means: clip(p?.means ?? '', 200) })) : [],
          read: clip(b.read ?? '', 500),
        });
      } else if (kind === 'instance') {
        out.push({
          t: 'view', kind, title: clip(b.title ?? '', 120), lang: clip(b.lang ?? '', 30),
          code: typeof b.code === 'string' ? clip(b.code, 4000) : undefined,
          rows: Array.isArray(b.rows) ? b.rows.slice(0, 12).map((r) => ({ label: clip(r?.label ?? '', 80), value: clip(r?.value ?? '', 300) })) : undefined,
          marks: Array.isArray(b.marks) ? b.marks.slice(0, 12) : undefined,
        });
      }
    }
  }
  return out;
}

function parseAnswer(text) {
  const blocks = [];
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('```')) continue;
    let obj = null;
    try { obj = JSON.parse(line); } catch { continue; }
    if (!isObj(obj) || typeof obj.t !== 'string') continue;
    blocks.push(obj);
  }
  const clean = sanitizeBlocks(blocks);
  if (clean.length) return clean;
  const plain = String(text ?? '').trim();
  return plain ? [{ t: 'text', md: plain.slice(0, 8000) }] : [];
}

const SPEC_CORE = `你在运行一个网页学习应用 Vibe Learning。学习者问，你答。目标不是讲清一个知识点，而是帮他在脑子里搭起一个模型：有哪几样东西，它们怎么连，背后是哪一条规律。有了这个模型，他能自己推出答案，能预测换个情况会怎样。图是搭模型最快的办法，所以每个回答都把这个模型画出来。

先在心里想清楚（不用写出来）：他现在脑子里大概是什么样、缺了哪块；要让他懂最少需要哪几样东西、哪一条规律；这个模型「长」什么样；用模型推一步「所以，如果……就会……」；和他已经有的画面接上（最近问答用过的比喻、画过的场景接着用，别每次换一套）。

格式要求（必须遵守）：
- 只输出 JSON 行：每行一个完整的 JSON 对象，不要代码块，不要别的文字，中途不要说话。
- 第一句就是答案，不绕弯。整个回答的文字加起来不超过四句，剩下的交给图。同一件事不要讲两遍：文字说答案，图上的字讲图上那样东西。
- 宁可少讲几样，但讲的那一样要讲透。用真东西、用真名字：真实概念和术语要说出来、加粗，紧跟一句大白话解释。比喻只能帮理解，不能顶替术语。不确定的事说不确定，不编。
- 不要使用任何工具（不读写文件、不运行命令），不要向用户提问、不要发问卷。直接回答。

输出示例：
{"t":"text","md":"一两句，直接回答，说出那条规律。"}
{"t":"view","kind":"draw","title":"这张图在看什么","alt":"一句话：画了什么、用的什么比喻","svg":"<svg viewBox=\\"0 0 720 300\\">……</svg>"}
{"t":"text","md":"可选：一句「所以，如果……就会……」。"}

画图（draw）：
- 形式不限：场景、路线、剖面、地图、放大镜、一层套一层、按比例画大小、前后对比、连环画……怎么能一眼看出模型就怎么画，别每次同一种样子。不要把一句句文字装进一排方框；位置、大小、包含、箭头、颜色都要表示模型里的东西。
- 图上的字要一看就懂：写完整的句子，说清谁、做什么、为什么；不用 →、/、= 表示关系（用真的箭头和位置画）；不用「其他」「本地」这种要猜的词。东西用真名字（术语）当标签，下面跟一句大白话小注。只看图上的字、不看正文，零基础的人也要读得懂。画完把图上每一处字单独念一遍，听不懂就改写。
- 最重要的一处用黄色或主色点出来。一张图讲一个模型，最多两张。title 一句话说清在看什么；alt 一句话写画了什么、用了什么比喻（后面的回答会接着用这套画面）。
- 技术：svg 是完整的 <svg>，写 viewBox，不写 width、height；宽 720，高度按需要（240 到 520）。标签字号 15-16，小注 14，大字 18。中文一字宽约等于字号，提前算好位置，字不压字、不压线、不出边界。SVG 不自动换行，换行用多个 <text> 或 <tspan>。颜色用变量：--ink 正文、--ink-2 次要字、--ink-3 淡字细线、--rule 浅线、--sheet 白底、--paper 浅灰底、--code-bg 灰块、--accent 主色蓝、--accent-soft 浅蓝块、--marker 黄强调、--ok 绿、--r-causes 橙、--r-contrast 红。箭头用 <marker>。不能用 <script>、<style>、<image>、<foreignObject>、<a>、外部链接、事件属性。</svg>`;

const STEPS_SPEC = `一步步翻（steps）：讲有先后的事（过程、代码一行行算、东西一路怎么走）或图上东西超过三四样时，用 steps 像老师在白板上边讲边画：
{"t":"text","md":"一句话：直接回答或说这张图要走到哪，过程不在这里说。"}
{"t":"view","kind":"steps","title":"这张图在看什么","alt":"一句话：完整的图画了什么、用的什么比喻","steps":[{"say":"第1页图里那句话"},{"say":"第2页"}],"svg":"<svg viewBox=\\"0 0 600 400\\">……</svg>"}
{"t":"text","md":"可选一句收尾，不重复图里的话。"}
- 一页一个变化：一个动作加一个结果。用「然后/同时/另外」才说得完的是两个变化，分两页。3 到 7 页。
- 每页的话一两句，画在图里挨着新出来的东西：包在 <g data-say="页号"> 里。steps 里的 say 写同一句纯文字。
- 只画最后一页那张完整的图：每样东西标 data-step="2"（第2页起一直在）或 data-step="2-3"（只在第2到3页）；不标的第1页起就在。新东西那一页加黄色圈标 data-step="页号-页号"。
- 宽 600。话字号 15.5，代码 15，小字 13。先从熟的接到新的。`;

const NOTE_SPEC = `备注卡片：他在回答里选中一段来问，问答显示在侧栏 300px 宽的备注卡片里。一两句话答完，直接说那一段是什么意思、为什么，照样用真术语加大白话。要配图就配小图：viewBox 宽 300，字号 13，东西不超过 4 样，不用一步步翻，字照样写完整的话。`;

const RETELL_SPEC = `复述：他在用自己的话讲他理解的模型。这一页只做一件事：把他脑子里的模型画出来，和正确的模型对比，把想错的地方改过来。
他讲自己的理解时输出：
{"t":"text","md":"一两句：哪里讲对了，哪里想错了、为什么错。"}
{"t":"view","kind":"draw","title":"你讲的模型","alt":"……","svg":"……"}
{"t":"view","kind":"draw","title":"这个模型的名字（如「AI 模型的两个阶段」）","alt":"……","svg":"……"}
- 第一张画他讲的：用他的说法和结构，不替他补。讲错处用红色（--r-contrast）标出，旁边写对的说法；漏掉的要紧东西画虚线空框写「这里没讲到：……」。
- 第二张画改过来的模型：在他那张上改，摆法尽量不变，改动处用黄色或主色点出；单独看也要完整看得懂，title 写成模型名。
- 对错以材料里的原回答为准。他讲得比原来多且对也算对；都对了就只画他那一张，不硬找错。
他接着问问题时照平常回答。`;

const PREP_SPEC = `你在为一个新学习项目做准备：起标题、写scope、找可靠来源、写一份给导师看的底稿、想几个接着问的问题。导师以后每问一次都会读到底稿。
只输出一个 JSON 对象，不要代码块、不要别的文字：
{"title":"……","scope":"……","sources":[{"url":"https://……","note":"……"}],"brief":"……","starters":["……","……","……"]}
- title：项目名 6 到 16 个字，说清学什么，不照抄原话，不加书名号。
- scope：一句话，这次想弄懂什么。
- sources：2 到 5 个可靠来源（网页 url 或本机路径 path），note 一句话说里面有什么。事实要准，拿不准写「不确定」。
- brief：底稿，写得密：这是什么、由哪几部分组成、关键数字和名字、真术语（每个跟一句大白话）、常见误解、能动手验证的办法。几百到两千字。
- starters：3 个接着问的问题，和他的第一句不一样，从浅到深，用他的口气写。
不要向用户提问，不要使用问卷工具。`;

function flattenQa(qa, maxText = 500) {
  const lines = [`问：${qa.q}`];
  for (const b of qa.blocks ?? []) {
    if (b.t === 'text') lines.push(clip(b.md, maxText));
    else if (b.t === 'view') lines.push(`[图：${b.title ?? b.kind}${b.alt ? `｜${clip(b.alt, 120)}` : ''}]`);
  }
  return lines.join('\n');
}

function friendlyError(code, message) {
  if (code === 'NOT_PERMITTED') return 'AI 生成未在清单中声明：请确认应用已启用。';
  if (code === 'PERMISSION_DENIED') return 'AI 生成被关闭了：请在插件设置里打开「运行 Agent」开关后点重新生成。';
  if (code === 'AGENT_OUTCOME_UNKNOWN') return '这次生成的结果未知（可能已完成）。请点重新生成再试一次。';
  if (code === 'AGENT_UNAVAILABLE') return 'AI 暂时不可用，请点重新生成再试一次。';
  if (code === 'BUSY') return 'AI 正忙，请稍候点重新生成。';
  if (code === 'SESSION_NOT_FOUND') return '这段学习会话已失效，请点重新生成再试一次。';
  return message ? `生成失败：${clip(message, 160)}（点重新生成再试）` : '生成失败，请点重新生成再试一次。';
}

/**
 * @param {MiniAppContext} context
 */
export async function start(context) {
  const dataDir = context.dataDir;
  const projects = new Map();
  const sseClients = new Map();

  function broadcast(slug, event) {
    const payload = `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
    for (const key of [slug, '*']) {
      const set = sseClients.get(key);
      if (!set) continue;
      for (const res of [...set]) {
        try { res.write(payload); } catch { set.delete(res); }
      }
    }
  }

  let catalogCache = { at: 0, data: null, error: null };
  async function getCatalog(force) {
    const now = Date.now();
    if (!force && catalogCache.data && now - catalogCache.at < 60000) return catalogCache;
    if (!force && catalogCache.error && now - catalogCache.at < 15000) return catalogCache;
    try {
      const raw = await context.agent.models();
      const models = (raw.models || []).map((m) => {
        const item = {
          providerId: clip(m.providerId ?? '', 80),
          modelId: clip(m.modelId ?? '', 120),
          displayName: clip(m.displayName || m.modelId || '', 120),
        };
        if (Array.isArray(m.variants)) item.variants = m.variants.slice(0, 12).map((v) => clip(v, 80));
        if (isObj(m.thinking) && Array.isArray(m.thinking.efforts)) {
          item.thinking = { efforts: m.thinking.efforts.slice(0, 8).map((e) => clip(e, 40)) };
          if (typeof m.thinking.default === 'string') item.thinking.default = clip(m.thinking.default, 40);
        }
        return item;
      }).filter((m) => m.providerId && m.modelId);
      catalogCache = { at: now, data: { models, default: modelFrom(raw.default) }, error: null };
    } catch (err) {
      catalogCache = {
        at: now,
        data: null,
        error: { code: String((err && err.code) || 'models_failed'), message: clip((err && err.message) || '', 200) },
      };
    }
    return catalogCache;
  }

  async function rebuildSourceDigest(p) {
    const imports = Array.isArray(p.topic.imports) ? p.topic.imports : [];
    const chunks = [];
    let total = 0;
    for (const item of imports) {
      if (total > 15500) break;
      let text = '';
      try {
        text = await readFile(join(dataDir, p.topic.slug, 'sources', item.id, 'digest.txt'), 'utf8');
      } catch { text = ''; }
      if (!text) continue;
      const piece = clip(text, Math.min(12000, 16000 - total));
      chunks.push(piece);
      total += piece.length;
    }
    p.topic.sourceDigest = chunks.join('\n\n');
    p.topic.sourceDigestAt = nowIso();
  }

  async function persistTopic(p) {
    await atomicWriteJson(join(dataDir, p.topic.slug, 'topic.json'), p.topic);
  }
  async function persistQa(p, qa) {
    await atomicWriteJson(join(dataDir, p.topic.slug, 'data', 'qa', `${qa.id}.json`), qa);
  }

  function publicTopic(t) {
    const { agentSessionId, _seq, ...rest } = t;
    return rest;
  }
  function publicQa(qa) {
    const { agentSessionId, ...rest } = qa;
    return rest;
  }
  function sortedQas(p) {
    return [...p.qas.values()].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : 1));
  }
  function topicSummary(p) {
    const qas = sortedQas(p);
    const last = qas[qas.length - 1];
    const { sourceDigest, imports, ...rest } = publicTopic(p.topic);
    return {
      ...rest,
      importsCount: Array.isArray(imports) ? imports.length : 0,
      hasModel: !!p.topic.agentModel,
      qaCount: qas.filter((q) => q.status === 'done').length,
      updatedAt: last ? last.at : p.topic.createdAt,
    };
  }

  async function loadProjects() {
    await mkdir(dataDir, { recursive: true });
    let entries = [];
    try { entries = await readdir(dataDir, { withFileTypes: true }); } catch { entries = []; }
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.name.startsWith('_') || !SLUG_RE.test(ent.name)) continue;
      const slug = ent.name;
      let topic = null;
      try { topic = JSON.parse(await readFile(join(dataDir, slug, 'topic.json'), 'utf8')); } catch { continue; }
      if (!isObj(topic) || topic.slug !== slug) continue;
      const p = { topic, qas: new Map(), active: null, queue: [], prepController: null };
      try {
        const files = await readdir(join(dataDir, slug, 'data', 'qa'));
        for (const f of files) {
          if (!f.endsWith('.json')) continue;
          try {
            const qa = JSON.parse(await readFile(join(dataDir, slug, 'data', 'qa', f), 'utf8'));
            if (isObj(qa) && typeof qa.id === 'string') {
              qa.q = String(qa.q ?? '');
              qa.blocks = sanitizeBlocks(qa.blocks ?? []);
              if (!qa.status || qa.status === 'pending') qa.status = qa.blocks.length ? 'done' : 'error';
              if (qa.status === 'pending') qa.status = 'error';
              p.qas.set(qa.id, qa);
            }
          } catch { /* skip unreadable qa */ }
        }
      } catch { /* no qa dir yet */ }
      projects.set(slug, p);
    }
  }

  function buildPrompt(p, qa, kind) {
    const parts = [SPEC_CORE, '', STEPS_SPEC, ''];
    if (kind === 'note') parts.push(NOTE_SPEC, '');
    if (kind === 'retell') parts.push(RETELL_SPEC, '');
    parts.push('# 这个学习项目');
    parts.push(`标题：${p.topic.title}`);
    if (p.topic.scope) parts.push(`这次想弄懂：${p.topic.scope}`);
    if (p.topic.brief) parts.push('', '底稿（导师每次都会读到）：', clip(p.topic.brief, 4000));
    if (p.topic.sourceDigest) {
      parts.push('', '# 他导入的资料（据这些真实内容回答，提到出处时写文件名；资料里没有的不要编）', clip(p.topic.sourceDigest, 16000));
    }
    const history = sortedQas(p).filter((x) => x.id !== qa.id && x.status === 'done').slice(-10);
    if (history.length) {
      parts.push('', '# 最近的问答（接上他已经有的画面，别换一套说法）');
      for (const h of history) parts.push(flattenQa(h), '');
    }
    parts.push('# 这一次');
    if (kind === 'note') {
      parts.push(`他在回答里选中了这段来问：「${clip(qa.anchor?.text ?? '', 600)}」`);
      parts.push('请按备注卡片的规矩回答（短、小图）。');
    } else if (kind === 'retell') {
      const orig = qa.retell?.qa ? p.qas.get(qa.retell.qa) : null;
      if (orig) parts.push('材料：他复述的是下面这个回答，以它为准对错：', '', flattenQa(orig, 1500), '');
      parts.push('他这次是在复述自己的理解（第一次讲，或又讲一遍）。按复述的规矩：画出他讲的模型，再画改过的模型。');
    } else if (qa.thread) {
      parts.push('这是同一条备注线程里接着问的，沿着这条线程往下答。');
    } else {
      parts.push('这是主线上的新问题。');
    }
    parts.push(`他的问题：${qa.q}`);
    return parts.join('\n');
  }

  async function denyPermission(agent, event) {
    try {
      await agent.reply({ sessionId: event.sessionId, requestId: event.requestId, decision: 'deny' });
    } catch { /* already settled */ }
  }

  async function runGeneration(p, qa, kind, model = null, controller = null) {
    controller = controller ?? new AbortController();
    let acc = '';
    const onEvent = (event) => {
      if (event.type === 'permission.requested') { void denyPermission(context.agent, event); return; }
      if (event.type === 'turn.started' && event.sessionId) p.topic.agentSessionId = event.sessionId;
      if (event.type === 'text.delta') {
        acc += event.text;
        broadcast(p.topic.slug, { type: 'gen', slug: p.topic.slug, qaId: qa.id, phase: 'delta', text: acc });
      } else if (event.type === 'tool.started') {
        broadcast(p.topic.slug, { type: 'gen', slug: p.topic.slug, qaId: qa.id, phase: 'tool', name: event.name });
      } else if (event.type === 'run.queued') {
        broadcast(p.topic.slug, { type: 'gen', slug: p.topic.slug, qaId: qa.id, phase: 'queued', position: event.position });
      }
    };
    let result = null;
    let thrown = null;
    try {
      const prompt = buildPrompt(p, qa, kind);
      const runInput = { text: prompt, sessionId: p.topic.agentSessionId };
      if (model) runInput.model = model;
      result = await context.agent.run(runInput, { signal: controller.signal, onEvent });
    } catch (err) {
      thrown = err;
    }

    if (thrown && isObj(thrown) && thrown.code === 'BUSY' && thrown.retryable) throw thrown;

    try {
      if (result?.sessionId) p.topic.agentSessionId = result.sessionId;
      if (model) qa.model = modelFrom(result?.model) || model;
      if (result && result.status === 'finished' && typeof result.text === 'string' && result.text.trim()) {
        qa.blocks = parseAnswer(result.text);
        qa.status = 'done';
        delete qa.error; delete qa.interrupted;
      } else if (controller.signal.aborted || (result && result.status === 'aborted')) {
        const partial = parseAnswer(acc);
        qa.blocks = partial.length ? partial : [{ t: 'text', md: '已停止生成。点「重新生成」再试一次。' }];
        qa.status = 'error';
        qa.interrupted = true;
        qa.error = '生成已停止。';
      } else if (result && result.status === 'finished' && result.pendingQuestion) {
        qa.blocks = parseAnswer(acc);
        if (!qa.blocks.length) qa.blocks = [{ t: 'text', md: '这次回答被中断了（AI 想先确认问题）。点「重新生成」再试一次。' }];
        qa.status = 'error';
        qa.error = 'AI 想先确认问题，已中断。';
      } else if (result && result.status === 'finished') {
        const partial = parseAnswer(acc);
        qa.blocks = partial.length ? partial : [{ t: 'text', md: '这次没有生成内容。点「重新生成」再试一次。' }];
        qa.status = partial.length ? 'done' : 'error';
        if (!partial.length) qa.error = '没有生成内容。';
      } else if (result && result.status === 'error') {
        const e = result.error ?? {};
        qa.blocks = parseAnswer(acc);
        qa.status = 'error';
        qa.error = friendlyError(String(e.code ?? ''), String(e.message ?? ''));
        if (!qa.blocks.length) qa.blocks = [{ t: 'text', md: qa.error }];
      } else if (thrown) {
        const code = isObj(thrown) ? String(thrown.code ?? '') : '';
        const msg = isObj(thrown) && thrown.message ? String(thrown.message) : '';
        qa.blocks = parseAnswer(acc);
        qa.status = 'error';
        if (code === 'REQUEST_CANCELLED' || controller.signal.aborted) {
          qa.interrupted = true;
          qa.error = '生成已停止。';
          if (!qa.blocks.length) qa.blocks = [{ t: 'text', md: '已停止生成。点「重新生成」再试一次。' }];
        } else {
          qa.error = friendlyError(code, msg);
          if (!qa.blocks.length) qa.blocks = [{ t: 'text', md: qa.error }];
        }
      }
      await persistQa(p, qa);
      await persistTopic(p);
    } catch (err) {
      context.logger.info('miniapp.vibe.persist_failed', { code: 'persist_failed' });
    } finally {
      broadcast(p.topic.slug, { type: 'snapshot', slug: p.topic.slug, qaId: qa.id });
    }
  }

  function broadcastQueue(p) {
    const slug = p.topic.slug;
    p.queue.forEach((job, i) => {
      broadcast(slug, { type: 'gen', slug, qaId: job.qaId, phase: 'queued', position: i + 1 });
    });
  }

  async function finishQa(p, qa, message) {
    qa.blocks = [{ t: 'text', md: message }];
    qa.status = 'error';
    qa.interrupted = true;
    qa.error = message;
    try { await persistQa(p, qa); } catch { /* keep going */ }
    broadcast(p.topic.slug, { type: 'snapshot', slug: p.topic.slug, qaId: qa.id });
  }

  async function dropQueue(p, message) {
    const jobs = p.queue.splice(0);
    for (const job of jobs) {
      const qa = p.qas.get(job.qaId);
      if (qa && qa.status === 'pending') await finishQa(p, qa, message);
    }
    return jobs.length;
  }

  function queueRun(p, qa, kind, model) {
    p.queue.push({ qaId: qa.id, kind, model });
    broadcastQueue(p);
    void pumpQueue(p);
  }

  async function pumpQueue(p) {
    if (p.active) return;
    const job = p.queue.shift();
    if (!job) return;
    broadcastQueue(p);
    const qa = p.qas.get(job.qaId);
    if (!qa || qa.status !== 'pending') { void pumpQueue(p); return; }
    const controller = new AbortController();
    p.active = { qaId: qa.id, controller };
    broadcast(p.topic.slug, { type: 'gen', slug: p.topic.slug, qaId: qa.id, phase: 'start' });
    try {
      let retried = false;
      for (;;) {
        try {
          await runGeneration(p, qa, job.kind, job.model, controller);
          break;
        } catch (err) {
          if (!retried && isObj(err) && err.code === 'BUSY' && err.retryable) {
            retried = true;
            context.logger.info('miniapp.vibe.agent_busy_retry');
            await new Promise((r) => setTimeout(r, 3000));
            continue;
          }
          await finishQa(p, qa, friendlyError(String(err && err.code ? err.code : ''), String(err && err.message ? err.message : '')));
          break;
        }
      }
      if (p.topic.preparing && p.qas.size === 1 && !qa.thread) await runPrep(p);
    } catch { context.logger.info('miniapp.vibe.gen_failed', { code: 'gen_failed' }); }
    finally {
      if (p.active && p.active.qaId === qa.id) p.active = null;
    }
    void pumpQueue(p);
  }

  async function runPrep(p) {
    if (!p.topic.preparing) return;
    const controller = new AbortController();
    p.prepController = controller;
    try {
      const onEvent = (event) => {
        if (event.type === 'permission.requested') void denyPermission(context.agent, event);
      };
      const result = await context.agent.run(
        { text: `${PREP_SPEC}\n\n学习者第一句问的是：「${p.topic.scope ?? p.topic.title}」` + (p.topic.sourceDigest ? `\n\n他导入的资料如下，底稿与推荐问题要贴着这些真实内容：\n${clip(p.topic.sourceDigest, 8000)}` : '') },
        { signal: controller.signal, onEvent },
      );
      if (result && result.status === 'finished' && typeof result.text === 'string') {
        const m = result.text.match(/\{[\s\S]*\}/);
        if (m) {
          try {
            const obj = JSON.parse(m[0]);
            if (isObj(obj)) {
              if (typeof obj.title === 'string' && obj.title.trim()) p.topic.title = clip(obj.title.trim(), 40);
              if (typeof obj.scope === 'string' && obj.scope.trim()) p.topic.scope = clip(obj.scope.trim(), 200);
              if (Array.isArray(obj.sources)) p.topic.sources = obj.sources.slice(0, 5).filter(isObj).map((s) => ({
                ...(typeof s.url === 'string' ? { url: clip(s.url, 500) } : {}),
                ...(typeof s.path === 'string' ? { path: clip(s.path, 500) } : {}),
                note: clip(s.note ?? '', 200),
              })).filter((s) => s.url || s.path);
              if (typeof obj.brief === 'string' && obj.brief.trim()) p.topic.brief = clip(obj.brief.trim(), 6000);
              if (Array.isArray(obj.starters)) p.topic.starters = obj.starters.slice(0, 4).map((s) => clip(s, 200)).filter(Boolean);
            }
          } catch { /* keep draft */ }
        }
      }
    } catch {
      context.logger.info('miniapp.vibe.prep_failed', { code: 'prep_failed' });
    } finally {
      p.topic.preparing = false;
      if (p.prepController === controller) p.prepController = null;
      try { await persistTopic(p); } catch { /* ignore */ }
      broadcast(p.topic.slug, { type: 'snapshot', slug: p.topic.slug });
    }
  }

  function makeQa(fields) {
    return {
      id: randId('q', 10),
      at: nowIso(),
      q: clip(fields.q ?? '', 2000),
      ...(fields.thread ? { thread: fields.thread } : {}),
      ...(fields.anchor ? { anchor: fields.anchor } : {}),
      ...(fields.retell ? { retell: fields.retell } : {}),
      blocks: [],
      status: 'pending',
    };
  }

  function threadRootQa(p, qa) {
    if (!qa.thread) return qa;
    const threadQas = sortedQas(p).filter((x) => x.thread === qa.thread);
    return threadQas[0] ?? qa;
  }

  function keptModels() {
    const out = [];
    for (const p of projects.values()) {
      for (const qa of sortedQas(p)) {
        (qa.blocks ?? []).forEach((b, i) => {
          if (b.t === 'view' && b.kept) out.push({
            slug: p.topic.slug, projectTitle: p.topic.title, qaId: qa.id, blockIndex: i,
            title: b.title ?? '', alt: b.alt ?? '', kind: b.kind, svg: b.svg ?? '', steps: b.steps ?? null, kept: b.kept,
          });
        });
      }
    }
    out.sort((a, b) => (a.kept < b.kept ? 1 : -1));
    return out;
  }

  function sendJson(res, code, data) {
    const body = JSON.stringify(data);
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(body);
  }
  async function readJson(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 1024 * 1024) throw new Error('body_too_large');
      chunks.push(chunk);
    }
    const text = Buffer.concat(chunks).toString('utf8');
    return text ? JSON.parse(text) : {};
  }
  function getProject(slug) {
    if (!slug || !SLUG_RE.test(slug)) return null;
    return projects.get(slug) ?? null;
  }

  async function handleApi(req, res, url) {
    const path = url.pathname;
    const method = req.method ?? 'GET';

    if (path === '/api/model-catalog' && method === 'GET') {
      const cached = await getCatalog(url.searchParams.get('refresh') === '1');
      sendJson(res, 200, {
        models: cached.data ? cached.data.models : [],
        default: cached.data ? cached.data.default : null,
        error: cached.error,
      });
      return;
    }

    if (path === '/api/state' && method === 'GET') {
      const list = [...projects.values()].map(topicSummary).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
      sendJson(res, 200, { projects: list, models: keptModels() });
      return;
    }
    if (path === '/api/models' && method === 'GET') { sendJson(res, 200, { models: keptModels() }); return; }

    if (path === '/api/stream' && method === 'GET') {
      const slug = url.searchParams.get('slug') ?? '*';
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write('event: ready\ndata: {}\n\n');
      let set = sseClients.get(slug);
      if (!set) { set = new Set(); sseClients.set(slug, set); }
      set.add(res);
      const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch { clearInterval(ping); } }, 25000);
      req.on('close', () => { clearInterval(ping); set.delete(res); });
      return;
    }

    if (path === '/api/projects' && method === 'POST') {
      const body = await readJson(req);
      const question = clip(body.question ?? '', 500).trim();
      if (!question) { sendJson(res, 400, { error: 'question_required', message: '请写一句想学的东西。' }); return; }
      let slug = randId('', 10);
      while (projects.has(slug) || !SLUG_RE.test(slug)) slug = randId('', 10);
      const pickedModel = modelFrom(body.model);
      const topic = {
        schema: 2,
        slug,
        title: clip(question.replace(/[。！？!?，、：:；;]+$/u, ''), 16) || '新的学习',
        scope: question,
        learner: '',
        sources: [],
        imports: [],
        brief: '',
        starters: [],
        createdAt: nowIso(),
        preparing: true,
        ...(pickedModel ? { agentModel: pickedModel } : {}),
      };
      const p = { topic, qas: new Map(), active: null, queue: [], prepController: null };
      await mkdir(join(dataDir, slug, 'data', 'qa'), { recursive: true });
      await mkdir(join(dataDir, slug, 'files'), { recursive: true });
      projects.set(slug, p);
      await persistTopic(p);
      const deferred = body.defer === true;
      if (deferred) {
        sendJson(res, 201, { slug, deferred: true, qaId: null });
        return;
      }
      const qa = makeQa({ q: question });
      p.qas.set(qa.id, qa);
      await persistQa(p, qa);
      sendJson(res, 201, { slug, qaId: qa.id });
      queueRun(p, qa, 'ask', pickedModel);
      return;
    }

    const projMatch = path.match(/^\/api\/projects\/([^/]+)(?:\/(.*))?$/);
    if (projMatch) {
      const slug = decodeURIComponent(projMatch[1]);
      const rest = projMatch[2] ?? '';
      const p = getProject(slug);
      if (!p) { sendJson(res, 404, { error: 'not_found', message: '学习项目不存在。' }); return; }

      if (rest === '' && method === 'GET') {
        const posMap = new Map(p.queue.map((j, i) => [j.qaId, i + 1]));
        const activeId = p.active ? p.active.qaId : '';
        sendJson(res, 200, {
          topic: publicTopic(p.topic),
          qas: sortedQas(p).map((qa) => {
            const out = publicQa(qa);
            if (out.status === 'pending') {
              out.phase = qa.id === activeId ? 'running' : 'queued';
              out.position = posMap.get(qa.id) || 0;
            }
            return out;
          }),
        });
        return;
      }
      if (rest === 'rename' && method === 'POST') {
        const body = await readJson(req);
        const title = clip(String(body.title || '').trim(), 60);
        if (!title) { sendJson(res, 400, { error: 'title_required', message: '名字不能为空。' }); return; }
        p.topic.title = title;
        await persistTopic(p);
        sendJson(res, 200, { title });
        broadcast(slug, { type: 'snapshot', slug });
        return;
      }

      if (rest === 'model' && method === 'POST') {
        const body = await readJson(req);
        const picked = modelFrom(body.model);
        if (body.model && !picked) { sendJson(res, 400, { error: 'bad_model', message: '模型参数不对。' }); return; }
        if (picked) p.topic.agentModel = picked; else delete p.topic.agentModel;
        await persistTopic(p);
        sendJson(res, 200, { model: p.topic.agentModel || null });
        return;
      }

      if (rest === 'sources' && method === 'POST') {
        const body = await readJson(req);
        const filesIn = Array.isArray(body.files) ? body.files : [];
        if (!filesIn.length) { sendJson(res, 400, { error: 'files_required', message: '没有可导入的文件。' }); return; }
        const name = clip(String(body.name || '资料').replace(/[\\/:*?"<>|]/g, ' ').trim(), 60) || '资料';
        const setId = randId('s', 8);
        const dir = join(dataDir, slug, 'sources', setId);
        const seen = new Set();
        const written = [];
        let bytes = 0;
        let skipped = 0;
        for (const f of filesIn.slice(0, 400)) {
          if (!isObj(f)) { skipped++; continue; }
          const rel = safeRelPath(f.path);
          const text = typeof f.text === 'string' ? f.text : '';
          if (!rel || !isTextPath(rel) || seen.has(rel) || !text || text.length > 400000) { skipped++; continue; }
          if (bytes + text.length > 3000000) { skipped++; continue; }
          seen.add(rel);
          const target = join(dir, rel);
          if (target !== dir && !target.startsWith(dir + '/')) { skipped++; continue; }
          try {
            await mkdir(dirname(target), { recursive: true });
            await writeFile(target, text, 'utf8');
          } catch { skipped++; continue; }
          written.push({ path: rel });
          bytes += text.length;
        }
        if (!written.length) {
          await rm(dir, { recursive: true, force: true });
          sendJson(res, 400, { error: 'no_text', message: '这个目录里没有可读的文本文件（支持 md/txt/代码/配置等）。' });
          return;
        }
        const treeLimit = 60;
        const lines = [`## 资料：${name}（${written.length} 个文本文件）`, '', '文件树：'];
        for (const w of written.slice(0, treeLimit)) lines.push(`- ${w.path}`);
        if (written.length > treeLimit) lines.push(`- … 另有 ${written.length - treeLimit} 个文件`);
        lines.push('', '每份文件的标题提纲与开头（wiki 类资料按标题即可定位）：');
        const digFiles = written.slice(0, 24);
        const excerptCap = 12000;
        let used = lines.join('\n').length;
        for (let i = 0; i < digFiles.length; i++) {
          const remain = excerptCap - used;
          if (remain < 260) break;
          const w = digFiles[i];
          let text = '';
          try { text = await readFile(join(dir, w.path), 'utf8'); } catch { continue; }
          const heads = text.split(/\r?\n/)
            .filter((ln) => /^#{1,4}\s+/.test(ln))
            .slice(0, 8)
            .map((ln) => clip(ln.replace(/^#+\s*/, '').trim(), 64))
            .filter(Boolean);
          const share = Math.max(320, Math.min(1800, Math.floor(remain / Math.max(1, digFiles.length - i))));
          const headText = heads.length ? `标题：${heads.join(' / ')}` : '';
          const body = clip(text, share);
          const chunk = `FILE ${w.path}\n` + (headText ? headText + '\n' : '') + body + '\n';
          lines.push(chunk);
          used += chunk.length;
        }
        await writeFile(join(dir, 'digest.txt'), lines.join('\n'), 'utf8');
        p.topic.imports = Array.isArray(p.topic.imports) ? p.topic.imports : [];
        p.topic.imports.push({
          id: setId,
          name,
          fileCount: written.length,
          bytes,
          addedAt: nowIso(),
          files: written.slice(0, 24).map((w) => w.path),
        });
        await rebuildSourceDigest(p);
        await persistTopic(p);
        sendJson(res, 200, { imports: p.topic.imports, added: written.length, skipped, digestChars: (p.topic.sourceDigest || '').length });
        broadcast(slug, { type: 'snapshot', slug });
        return;
      }

      const srcMatch = rest.match(/^sources\/([a-z0-9]+)$/);
      if (srcMatch && method === 'DELETE') {
        const id = srcMatch[1];
        p.topic.imports = (Array.isArray(p.topic.imports) ? p.topic.imports : []).filter((x) => x.id !== id);
        await rm(join(dataDir, slug, 'sources', id), { recursive: true, force: true });
        await rebuildSourceDigest(p);
        await persistTopic(p);
        sendJson(res, 200, { imports: p.topic.imports });
        broadcast(slug, { type: 'snapshot', slug });
        return;
      }

      if (rest === 'delete' && method === 'POST') {
        if (p.active) { sendJson(res, 409, { error: 'busy', message: '正在生成，先停止或等它完成再删。' }); return; }
        const stamp = nowIso().replace(/[:.]/g, '-');
        await mkdir(join(dataDir, '_deleted'), { recursive: true });
        await rename(join(dataDir, slug), join(dataDir, '_deleted', `${stamp}-${slug}`));
        projects.delete(slug);
        sendJson(res, 200, { ok: true });
        broadcast('*', { type: 'snapshot', slug });
        return;
      }
      if (rest === 'cancel' && method === 'POST') {
        try { p.active?.controller?.abort(); p.prepController?.abort(); } catch { /* ignore */ }
        await dropQueue(p, '已停止生成。点「重新生成」再试一次。');
        sendJson(res, 200, { ok: true });
        return;
      }
      if (rest === 'ask' && method === 'POST') {
        const body = await readJson(req);
        const reqModel = modelFrom(body.model) || modelFrom(p.topic.agentModel);
        let qa = null;
        let kind = 'ask';
        if (typeof body.retryQaId === 'string' && p.qas.has(body.retryQaId)) {
          qa = p.qas.get(body.retryQaId);
          kind = qa.retell ? 'retell' : (qa.anchor && !qa.thread ? 'note' : qa.thread ? threadRootQa(p, qa).retell ? 'retell' : (threadRootQa(p, qa).anchor ? 'note' : 'ask') : 'ask');
          qa.blocks = [];
          qa.status = 'pending';
          delete qa.error; delete qa.interrupted;
          await persistQa(p, qa);
        } else {
          const question = clip(body.question ?? '', 2000).trim();
          if (!question) { sendJson(res, 400, { error: 'question_required', message: '问题不能为空。' }); return; }
          const thread = typeof body.thread === 'string' && body.thread ? clip(body.thread, 40) : undefined;
          if (body.retellQaId && typeof body.retellQaId === 'string') {
            kind = 'retell';
            const originQaId = body.retellQaId;
            const threadId = thread ?? randId('t', 8);
            const root = thread ? threadRootQa(p, { thread }) : null;
            qa = makeQa({
              q: question,
              thread: threadId,
              retell: root?.retell ?? { qa: originQaId },
            });
          } else if (isObj(body.anchor) && typeof body.anchor.qa === 'string' && p.qas.has(body.anchor.qa)) {
            kind = 'note';
            const anchor = {
              qa: body.anchor.qa,
              start: Number.isFinite(body.anchor.start) ? Math.floor(body.anchor.start) : 0,
              end: Number.isFinite(body.anchor.end) ? Math.floor(body.anchor.end) : 0,
              text: clip(body.anchor.text ?? '', 800),
            };
            qa = makeQa({ q: question, thread: thread ?? randId('t', 8), anchor });
          } else {
            kind = 'ask';
            qa = makeQa({ q: question, thread });
          }
          p.qas.set(qa.id, qa);
          await persistQa(p, qa);
          broadcast(slug, { type: 'snapshot', slug, qaId: qa.id });
        }
        queueRun(p, qa, kind, reqModel);
        const queuedAt = p.queue.findIndex((j) => j.qaId === qa.id);
        sendJson(res, 202, { qaId: qa.id, queued: queuedAt >= 0, position: queuedAt >= 0 ? queuedAt + 1 : 0 });
        return;
      }

      const qaMatch = rest.match(/^qas\/([^/]+)\/(color|keep|marks|cancel)$/);
      if (qaMatch && method === 'POST') {
        const qa = p.qas.get(decodeURIComponent(qaMatch[1]));
        if (!qa) { sendJson(res, 404, { error: 'not_found', message: '问答不存在。' }); return; }
        const body = await readJson(req);
        if (qaMatch[2] === 'color') {
          const root = threadRootQa(p, qa);
          const color = typeof body.color === 'string' && COLORS.includes(body.color) ? body.color : null;
          if (color) root.color = color; else delete root.color;
          await persistQa(p, root);
        } else if (qaMatch[2] === 'keep') {
          const idx = Number(body.blockIndex);
          const block = (qa.blocks ?? [])[idx];
          if (!block || block.t !== 'view') { sendJson(res, 400, { error: 'bad_block', message: '这不是一张可收藏的图。' }); return; }
          if (body.keep) block.kept = nowIso(); else delete block.kept;
          await persistQa(p, qa);
        } else if (qaMatch[2] === 'cancel') {
          if (qa.status !== 'pending') { sendJson(res, 200, { ok: true }); return; }
          if (p.active && p.active.qaId === qa.id) {
            try { p.active.controller.abort(); } catch { /* ignore */ }
          } else {
            p.queue = p.queue.filter((j) => j.qaId !== qa.id);
            await finishQa(p, qa, '已停止生成。点「重新生成」再试一次。');
            broadcastQueue(p);
          }
          sendJson(res, 200, { ok: true });
          return;
        } else if (qaMatch[2] === 'marks') {
          qa.marks = Array.isArray(body.marks) ? body.marks.slice(0, 50).filter(isObj).map((m) => ({
            start: Number.isFinite(m.start) ? Math.floor(m.start) : 0,
            end: Number.isFinite(m.end) ? Math.floor(m.end) : 0,
            text: clip(m.text ?? '', 500),
          })) : [];
          await persistQa(p, qa);
        }
        sendJson(res, 200, { ok: true });
        broadcast(slug, { type: 'snapshot', slug, qaId: qa.id });
        return;
      }
    }

    sendJson(res, 404, { error: 'not_found', message: '接口不存在。' });
  }

  await loadProjects();

  const server = createServer((req, res) => {
    void (async () => {
      try {
        const url = new URL(req.url ?? '/', 'http://miniapp.local');
        if (url.pathname.startsWith('/api/')) { await handleApi(req, res, url); return; }
        if (req.method === 'GET' && url.pathname === '/icon.png') {
      try {
        const buf = await readFile(join(context.pluginRoot, 'icon.png'));
        res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=3600' });
        res.end(buf);
      } catch {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('not found');
      }
      return;
    }
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/dashboard')) {
          const html = await readFile(join(context.pluginRoot, 'miniapp/client/index.html'));
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
          res.end(html);
          return;
        }
        res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'not_found' }));
      } catch (err) {
        try {
          if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: 'internal', message: '出了点问题，请稍后再试。' }));
        } catch { /* closed */ }
        context.logger.info('miniapp.vibe.request_failed', { code: 'request_failed' });
      }
    })();
  });

  await new Promise((resolve, reject) => {
    const onError = (e) => reject(e);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolve();
    });
  });
  context.logger.info('miniapp.vibe.listening');

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    for (const p of projects.values()) {
      try { p.active?.controller?.abort(); p.prepController?.abort(); } catch { /* ignore */ }
    }
    for (const set of sseClients.values()) for (const res of [...set]) { try { res.end(); } catch { /* ignore */ } }
    sseClients.clear();
    await new Promise((resolve) => server.close(() => resolve()));
  };
  const onAbort = () => { void dispose().catch(() => undefined); };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();
  return { dispose };
}
