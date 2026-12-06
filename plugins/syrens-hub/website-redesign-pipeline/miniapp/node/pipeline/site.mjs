// 站点定位、构建副本、改动落地：token / 章节顺序 / 占位
import fs from 'node:fs';
import path from 'node:path';

// 方向定义在 pipeline.config.json 里，改配置不改代码
import { DIRECTIONS } from './config.mjs';
export { DIRECTIONS };

// ── 站点定位 ───────────────────────────────────────────────────
// 顺序：dataDir/settings.json（页面上记住的）→ 包内默认路径 → 从插件目录/进程工作目录往上找
// 运行时插件被暂存在临时目录，所以包内默认值是唯一开箱可用的锚点
export function findSiteRoot(pluginRoot, dataDir, packageRoot) {
  const has = (root) => root && fs.existsSync(path.join(root, 'assets/css/site-c.css'));
  const settingsPath = path.join(dataDir, 'settings.json');
  if (fs.existsSync(settingsPath)) {
    try {
      const saved = JSON.parse(fs.readFileSync(settingsPath, 'utf8')).siteRoot;
      if (has(saved)) return saved;
    } catch { /* 设置损坏时退回下一项 */ }
  }
  const defaultPath = packageRoot ? path.join(packageRoot, 'site.default.json') : null;
  if (defaultPath && fs.existsSync(defaultPath)) {
    try {
      const fallback = JSON.parse(fs.readFileSync(defaultPath, 'utf8')).siteRoot;
      if (has(fallback)) return fallback;
    } catch { /* 默认文件损坏时退回下一项 */ }
  }
  for (const anchor of [pluginRoot, process.cwd()].filter(Boolean)) {
    let dir = path.resolve(anchor);
    for (let i = 0; i < 10; i++) {
      for (const candidate of [path.join(dir, 'website'), dir]) {
        if (has(candidate)) return candidate;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return null;
}

export function saveSiteRoot(dataDir, siteRoot) {
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ siteRoot }, null, 2));
}

// ── 构建副本 ───────────────────────────────────────────────────
const SKIP_DIRS = new Set(['artifacts', 'archive', 'runs', 'node_modules', '.git']);

export function copyTree(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (entry.name === '.DS_Store') continue;
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name) && from.endsWith('.design')) continue;
      copyTree(src, dst);
    } else {
      fs.copyFileSync(src, dst);
    }
  }
}

export function prepareBuild(siteRoot, runDir, direction) {
  const build = path.join(runDir, 'website');
  if (fs.existsSync(build)) fs.rmSync(build, { recursive: true, force: true });
  copyTree(siteRoot, build);
  const dir = DIRECTIONS[direction] || DIRECTIONS[Object.keys(DIRECTIONS)[0]];
  const entry = path.join(build, dir.entry);
  const home = path.join(build, 'index.html');
  if (dir.entry !== 'index.html') {
    if (!fs.existsSync(entry)) throw new Error(`站点里找不到 ${dir.entry}`);
    fs.copyFileSync(entry, home);
  }
  // 构建副本只留一个首页
  for (const name of ['index-c.html']) {
    const p = path.join(build, name);
    if (fs.existsSync(p)) fs.rmSync(p);
  }
  return { build, css: path.join(build, dir.css), home, direction: dir };
}

// ── CSS :root 读写 ────────────────────────────────────────────
function rootBlocks(css) {
  const blocks = [];
  const re = /:root\s*\{/g;
  let m;
  while ((m = re.exec(css))) {
    const brace = css.indexOf('{', m.index);
    let depth = 0;
    let end = css.length;
    for (let i = brace; i < css.length; i++) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}') {
        depth--;
        if (depth === 0) { end = i + 1; break; }
      }
    }
    blocks.push({ start: brace, end, content: css.slice(brace + 1, end - 1) });
  }
  return blocks;
}

export function readRootTokens(css) {
  const blocks = rootBlocks(css);
  const first = blocks[0];
  const tokens = {};
  if (!first) return tokens;
  for (const m of first.content.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)) tokens[m[1]] = m[2].trim();
  return tokens;
}

const declsOf = (content) => {
  const map = {};
  for (const m of content.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)) map[m[1]] = m[2].trim();
  return map;
};

const COLOR_RE = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const RGBA_RE = /^rgba?\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*(?:,\s*[\d.]+\s*)?\)$/;
const LENGTH_RE = /^-?\d+(?:\.\d+)?(?:px|em|rem|%|vh|vw|ch|pt)$/;
const FONT_RE = /^[\w\s"',-]+$/;

// 只放行可安全写进样式表的取值，挡掉 url()/expression()/javascript:
export function isSafeTokenValue(value) {
  const v = String(value).trim();
  if (!v || v.length > 120) return false;
  if (/url\s*\(|expression\s*\(|javascript:|@import|;|\{|\}|\\/i.test(v)) return false;
  if (COLOR_RE.test(v) || RGBA_RE.test(v) || LENGTH_RE.test(v)) return true;
  if (FONT_RE.test(v) && /["']/.test(v)) return true;
  return false;
}

function hexToRgb(hex) {
  const s = hex.replace('#', '');
  const full = s.length === 3 ? s.split('').map((c) => c + c).join('') : s.slice(0, 6);
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
}

function lum([r, g, b]) {
  const f = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

export function contrast(hexA, hexB) {
  const a = lum(hexToRgb(hexA));
  const b = lum(hexToRgb(hexB));
  const [hi, lo] = a > b ? [a, b] : [b, a];
  return (hi + 0.05) / (lo + 0.05);
}

function rgbToHsl([r, g, b]) {
  const rr = r / 255, gg = g / 255, bb = b / 255;
  const max = Math.max(rr, gg, bb), min = Math.min(rr, gg, bb);
  const l = (max + min) / 2;
  let h = 0, s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === rr) h = ((gg - bb) / d + (gg < bb ? 6 : 0)) * 60;
    else if (max === gg) h = ((bb - rr) / d + 2) * 60;
    else h = ((rr - gg) / d + 4) * 60;
  }
  return { h, s, l };
}

function hslToRgb({ h, s, l }) {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const seg = Math.floor(h / 60) % 6;
  const table = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]];
  const [r, g, b] = table[seg];
  return [r, g, b].map((v) => Math.round((v + m) * 255));
}

// 保持色相，向远离底色的方向调明度，直到对底色达到目标对比度
export function deriveReadable(value, bgHex, target = 4.6) {
  if (!COLOR_RE.test(value)) return null;
  const rgb = hexToRgb(value);
  const bg = hexToRgb(bgHex);
  const bgLum = lum(bg);
  const hsl = rgbToHsl(rgb);
  const darker = bgLum > 0.35;          // 浅底 → 压暗；深底 → 提亮
  for (let step = 0; step <= 100; step++) {
    const l = darker ? hsl.l - step / 100 : hsl.l + step / 100;
    if (l < 0 || l > 1) break;
    const candidate = hslToRgb({ h: hsl.h, s: hsl.s, l });
    const hex = '#' + candidate.map((v) => v.toString(16).padStart(2, '0')).join('');
    if (contrast(hex, bgHex) >= target) return hex;
  }
  return null;
}

const BG_TOKENS = new Set(['night', 'night-2', 'night-3', 'paper', 'paper-2', 'paper-3']);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function parseColor(value) {
  const v = String(value ?? '').trim();
  if (COLOR_RE.test(v)) {
    const s = v.replace('#', '');
    const full = s.length === 3 ? s.split('').map((c) => c + c).join('') : s.slice(0, 6);
    return { rgb: [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)), alpha: 1, hex: true };
  }
  const m = v.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i);
  if (!m) return null;
  return {
    rgb: [Number(m[1]), Number(m[2]), Number(m[3])],
    alpha: m[4] === undefined ? 1 : Number(m[4]),
    hex: false,
  };
}

const sameRgb = (a, b) => a.rgb.every((v, i) => Math.abs(v - b.rgb[i]) < 0.5);

function formatColor(color, alpha, keepHex) {
  const rgb = color.rgb.map((v) => Math.round(v));
  if (keepHex && alpha === 1) return `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  return `rgba(${rgb.join(', ')}, ${alpha})`;
}

// @media print 块的范围（大括号配对）
function printRange(css) {
  const idx = css.indexOf('@media print');
  if (idx < 0) return null;
  const brace = css.indexOf('{', idx);
  if (brace < 0) return null;
  let depth = 0;
  for (let i = brace; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}') {
      depth--;
      if (depth === 0) return { start: brace, end: i + 1 };
    }
  }
  return null;
}

// 把 token 写进顶部 :root（唯一调参点）与 @media print 里的同名 token（纸面版本跟着走）
export function applyTokens(cssPath, tokenMap) {
  const file = path.join(cssPath);
  let css = fs.readFileSync(file, 'utf8');
  const oldTokens = readRootTokens(css);
  const applied = [];
  const rejected = [];
  const changes = [];

  for (const [rawName, rawValue] of Object.entries(tokenMap)) {
    const name = rawName.startsWith('--') ? rawName : `--${rawName}`;
    const value = String(rawValue).trim();
    if (!isSafeTokenValue(value)) {
      rejected.push({ token: name, value, reason: '取值不安全或不在允许范围' });
      continue;
    }
    // 每改一个 token 都重新定位块，替换会让偏移量漂移
    const pr = printRange(css);
    const blocks = rootBlocks(css);
    const printRoot = pr ? blocks.find((b) => b.start > pr.start && b.end < pr.end) : null;
    const printTokens = printRoot ? declsOf(printRoot.content) : {};
    const bgHex = printTokens.night || printTokens.paper || '#ffffff';

    let printValue = value;
    if (printRoot && !BG_TOKENS.has(name) && COLOR_RE.test(value) && contrast(value, bgHex) < 4.5) {
      const derived = deriveReadable(value, bgHex);
      if (derived) printValue = derived;
    }

    let screenHits = 0;
    let printHits = 0;
    css = css.replace(new RegExp(`(${escapeRe(name)}\\s*:\\s*)[^;]+;`, 'g'), (full, prefix, offset) => {
      const inPrint = printRoot && offset > printRoot.start && offset < printRoot.end;
      if (inPrint) {
        if (BG_TOKENS.has(name)) return full;   // 打印稿固定白底，背景色不跟着走
        printHits++;
        return `${prefix}${printValue};`;
      }
      screenHits++;
      return `${prefix}${value};`;
    });

    if (!screenHits && !printHits) {
      rejected.push({ token: name, value, reason: `样式表里找不到 ${name}` });
      continue;
    }
    applied.push({
      token: name,
      value,
      printValue: printHits && printValue !== value ? printValue : null,
      screenHits,
      printHits,
    });
    if (screenHits) changes.push({ name, oldValue: oldTokens[name.replace(/^--/, '')], newValue: value });
  }

  // 同色兄弟 token 跟着换色：--amber-soft 这类同 rgb 的变体保留透明度，不能留旧色系
  const derived = [];
  for (const change of changes) {
    const oldColor = parseColor(change.oldValue);
    const newColor = parseColor(change.newValue);
    if (!oldColor || !newColor) continue;
    for (const [sibling, oldSiblingValue] of Object.entries(oldTokens)) {
      if (sibling === change.name.replace(/^--/, '')) continue;
      if (tokenMap[`--${sibling}`] !== undefined) continue;      // 显式改过的听用户的
      const siblingColor = parseColor(oldSiblingValue);
      if (!siblingColor || !sameRgb(siblingColor, oldColor)) continue;
      const next = formatColor(newColor, siblingColor.alpha, siblingColor.hex);
      const re = new RegExp(`(${escapeRe(`--${sibling}`)}\\s*:\\s*)[^;]+;`);
      if (!re.test(css)) continue;
      css = css.replace(re, `$1${next};`);
      derived.push({ token: `--${sibling}`, from: oldSiblingValue, to: next });
    }
  }

  fs.writeFileSync(file, css);
  return { applied, rejected, derived };
}

// ── 章节顺序 ───────────────────────────────────────────────────
function sectionSpans(html) {
  const spans = [];
  const re = /<section\b[^>]*\bid="([^"]+)"[^>]*>/g;
  let m;
  while ((m = re.exec(html))) {
    const open = m.index;
    let depth = 0;
    let end = html.length;
    for (let i = open; i < html.length; i++) {
      if (html[i] === '<' && html.startsWith('<section', i)) depth++;
      else if (html.startsWith('</section>', i)) {
        depth--;
        if (depth === 0) { end = i + '</section>'.length; break; }
      }
    }
    spans.push({ id: m[1], start: open, end, raw: html.slice(open, end) });
    re.lastIndex = end;
  }
  return spans;
}

// 页脚不在 section 里，但 ICP 备案号、公司信息都在那儿，逐行 diff 与敏感词扫描必须覆盖它
function textBlocks(html) {
  const blocks = sectionSpans(html).map((s) => ({ id: s.id, raw: s.raw }));
  const foot = html.match(/<footer\b[^>]*>([\s\S]*?)<\/footer>/i);
  if (foot) {
    const id = foot[0].match(/\bid="([^"]+)"/)?.[1] ?? foot[0].match(/data-region="([^"]+)"/)?.[1] ?? 'foot';
    blocks.push({ id, raw: foot[0] });
  }
  return blocks;
}

export function readSectionOrder(html) {
  return sectionSpans(html).map((s) => s.id);
}

// 章节中文名取自该章自己的标题，改版换了标题这里跟着变
export function readSectionOutline(html) {
  return sectionSpans(html).map((s) => {
    const heading = s.raw.match(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i);
    const title = heading ? textLines(heading[1]).join(' ') : '';
    return { id: s.id, title };
  });
}

// 重排章节并重排导航；hero（首屏）固定在最前
export function applySectionOrder(html, order) {
  const spans = sectionSpans(html);
  if (!spans.length) return { html, changed: false, note: '页面里没有可重排的 section' };
  const ids = spans.map((s) => s.id);
  const hero = ids.filter((id) => id === 'hero');
  const rest = ids.filter((id) => id !== 'hero');
  const wanted = (order || []).filter((id) => rest.includes(id));
  const missing = rest.filter((id) => !wanted.includes(id));
  const finalOrder = [...hero, ...wanted, ...missing];
  if (finalOrder.join('|') === ids.join('|')) return { html, changed: false, order: ids };

  // 每段连同其后到下一段之前的空白一起搬走
  const blocks = spans.map((s, i) => ({
    id: s.id,
    raw: html.slice(s.start, i + 1 < spans.length ? spans[i + 1].start : s.end),
  }));
  const byId = new Map(blocks.map((b) => [b.id, b.raw]));
  const prefix = html.slice(0, spans[0].start);
  const last = spans[spans.length - 1];
  const suffix = html.slice(last.end);
  const body = finalOrder.map((id) => byId.get(id) ?? '').join('');

  let out = prefix + body + suffix;

  // 章序号重排：按新顺序给非 hero 章节从 01 开始编号
  let idx = 0;
  out = out.replace(/(<section\b[^>]*\bid="([^"]+)"[^>]*>[\s\S]{0,400}?<span class="node" data-idx=")(\d+)(")/g, (full, pre, id, num, tail) => {
    if (id === 'hero') return full;
    idx++;
    return `${pre}${String(idx).padStart(2, '0')}${tail}`;
  });

  // 导航顺序跟着正文走（导航里没出现的章节不动）
  out = out.replace(/(<nav\b[^>]*>)([\s\S]*?)(<\/nav>)/, (full, open, inner, close) => {
    const links = [...inner.matchAll(/<a\b[^>]*href="#([^"]+)"[^>]*>[\s\S]*?<\/a>/g)].map((m) => m[0]);
    if (!links.length) return full;
    const ordered = finalOrder.map((id) => links.find((l) => l.includes(`href="#${id}"`))).filter(Boolean);
    const rest2 = links.filter((l) => !ordered.includes(l));
    const indent = inner.match(/^\s*/)?.[0] ?? '';
    const sep = inner.includes('\n') ? '\n' : '';
    return `${open}${indent}${ordered.concat(rest2).join(sep)}${sep.trim() ? '' : ''}${close}`;
  });

  return { html: out, changed: true, order: finalOrder };
}

// ── 占位替换 ───────────────────────────────────────────────────
export function applyPlaceholder(html, kind, value) {
  if (!value || !String(value).trim()) return { html, replaced: false };
  const val = String(value).trim();
  const patterns = {
    icp: {
      re: /<p class="todo">[\s\S]*?ICP[\s\S]*?<\/p>/i,
      to: `<p class="icp">ICP 备案号：<span class="num">${val}</span></p>`,
    },
  };
  const p = patterns[kind];
  if (!p) return { html, replaced: false };
  if (!p.re.test(html)) return { html, replaced: false };
  return { html: html.replace(p.re, p.to), replaced: true };
}

// ── 正文文本（按章节切） ───────────────────────────────────────
export function sectionTexts(html) {
  const out = {};
  for (const b of textBlocks(html)) out[b.id] = textLines(b.raw);
  return out;
}

export function textLines(fragment) {
  return fragment
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '\n')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .split('\n')
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

// 逐行差分（LCS），返回变更行
export function diffLines(before, after) {
  const n = before.length;
  const m = after.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = before[i] === after[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (before[i] === after[j]) { out.push({ type: 'ctx', text: before[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ type: 'del', text: before[i] }); i++; }
    else { out.push({ type: 'add', text: after[j] }); j++; }
  }
  while (i < n) { out.push({ type: 'del', text: before[i] }); i++; }
  while (j < m) { out.push({ type: 'add', text: after[j] }); j++; }
  return out;
}

export function readComplianceWords(siteRoot, toolsDir) {
  const candidates = [
    siteRoot ? path.join(siteRoot, '.design/compliance-words.txt') : null,
    toolsDir ? path.join(toolsDir, 'compliance-words.txt') : null,
  ].filter(Boolean);
  const file = candidates.find((f) => fs.existsSync(f));
  if (!file) return [];
  return fs.readFileSync(file, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => {
      const [word, kind = '', note = ''] = line.split('|').map((p) => p.trim());
      return { word, kind, note };
    })
    .filter((w) => w.word);
}
