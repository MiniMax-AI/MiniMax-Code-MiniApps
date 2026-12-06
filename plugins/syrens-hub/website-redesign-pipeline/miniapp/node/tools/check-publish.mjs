// 上线前静态自检：node .design/check-publish.mjs
// 环境变量：SITE_DIR（被检查的站点根，默认本仓库）、ACTIVE_CSS（生效样式表相对路径）
// 四项：ICP 备案号占位 / og 卡字体 / 单一强调色 / 结构一致性（重复 id、死锚点、章节与导航一致）
// 规则与调参点全在 .design/publish-rules.json；不合格即退出码 1。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SITE = process.env.SITE_DIR ? path.resolve(process.env.SITE_DIR) : path.resolve(HERE, '..');
const ACTIVE_CSS = process.env.ACTIVE_CSS || 'assets/css/site-c.css';

// 规则文件：随包这份是默认值，站点 .design/ 里有同名文件则以站点的为准
const SITE_RULES = path.join(SITE, '.design/publish-rules.json');
const RULES_FILE = fs.existsSync(SITE_RULES) ? SITE_RULES : path.join(HERE, 'publish-rules.json');
const rules = JSON.parse(fs.readFileSync(RULES_FILE, 'utf8'));
const read = (rel) => fs.readFileSync(path.join(SITE, rel), 'utf8');

const checks = [];
const record = (name, ok, detail, extra = {}) => {
  checks.push({ name, ok, detail, ...extra });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`);
};

// ── 大括号配对的块提取 ─────────────────────────────────────────
function blockAt(text, braceIndex) {
  let depth = 0;
  for (let i = braceIndex; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') {
      depth--;
      if (depth === 0) return { content: text.slice(braceIndex + 1, i), start: braceIndex, end: i + 1 };
    }
  }
  return { content: text.slice(braceIndex + 1), start: braceIndex, end: text.length };
}

function blockAfter(text, index) {
  const brace = text.indexOf('{', index);
  return brace < 0 ? null : blockAt(text, brace);
}

function decls(content) {
  const map = {};
  for (const m of content.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)) map[m[1]] = m[2].trim();
  return map;
}

// ── 颜色 ───────────────────────────────────────────────────────
function hexToRgb(value) {
  const s = value.trim().replace('#', '');
  if (s.length === 3) return [0, 1, 2].map((i) => parseInt(s[i] + s[i], 16));
  if (s.length < 6) return null;
  return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16));
}

function hsl(rgb) {
  const [r, g, b] = rgb.map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    else if (max === g) h = ((b - r) / d + 2) * 60;
    else h = ((r - g) / d + 4) * 60;
  }
  return { h, s, l, c: (1 - Math.abs(2 * l - 1)) * s };
}

function colorValues(css) {
  const out = [];
  for (const m of css.matchAll(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/g)) {
    const raw = m[0];
    if (raw.startsWith('#')) {
      const rgb = hexToRgb(raw);
      if (rgb) out.push({ raw, rgb });
    } else {
      const p = raw.slice(raw.indexOf('(') + 1, -1).split(',').map((v) => parseFloat(v.trim()));
      if (p.length >= 3 && p.slice(0, 3).every((v) => Number.isFinite(v))) {
        out.push({ raw, rgb: p.slice(0, 3), alpha: p.length > 3 ? p[3] : 1 });
      }
    }
  }
  return out;
}

const hueGap = (a, b) => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};

// ── 1. ICP 备案号 ─────────────────────────────────────────────
const html = read('index.html');
{
  const icp = rules.icp;
  const hasPlaceholder = html.includes(icp.placeholderMarker);
  const matched = html.match(new RegExp(icp.pattern));
  const ok = icp.required ? !hasPlaceholder && !!matched : true;
  record(
    icp.label,
    ok,
    ok
      ? `已填写（${matched ? matched[0] : '未要求'}）`
      : hasPlaceholder
        ? '页脚仍是待确认占位块，发布前不得留空'
        : `未找到符合 ${icp.pattern} 的备案号`,
    { hint: icp.hint },
  );
}

// ── 2. og 卡字体 ──────────────────────────────────────────────
{
  const og = rules.og;
  const cardPath = path.join(SITE, og.card);
  const okCard = fs.existsSync(cardPath);
  const card = okCard ? fs.readFileSync(cardPath, 'utf8') : '';
  const hasFontRule = !!og.fontFamily;
  const declares = !hasFontRule || card.includes(og.fontFamily);
  const dirs = (og.fontDirs ?? []).map((d) => (d.startsWith('~') ? path.join(os.homedir(), d.slice(1)) : d));
  const installed = !hasFontRule || dirs.some((dir) => {
    if (!fs.existsSync(dir)) return false;
    return fs.readdirSync(dir).some((f) => f.includes(og.fontFamily) || f === og.fontFile);
  });
  const coverPath = path.join(SITE, og.cover);
  const coverExists = fs.existsSync(coverPath);
  const stale = coverExists && okCard ? fs.statSync(coverPath).mtimeMs < fs.statSync(cardPath).mtimeMs : true;
  const ok = declares && installed && coverExists && !stale;
  const parts = [];
  if (hasFontRule && !declares) parts.push(`og-card.html 未声明「${og.fontFamily}」`);
  if (hasFontRule && !installed) parts.push(`系统里找不到「${og.fontFile}」，渲染会静默回退成别的字形`);
  if (!coverExists) parts.push('分享卡图片不存在');
  else if (stale) parts.push('分享卡比模板旧，改完 og-card.html 要重出图');
  record('og 卡字体', ok, ok
    ? (hasFontRule ? `已按约定使用「${og.fontFamily}」，分享卡与模板同步` : '分享卡与模板同步（未约定字体）')
    : parts.join('；'), { hint: og.hint });
}

// ── 3. 单一强调色 ─────────────────────────────────────────────
{
  const cfg = rules.accent;
  const css = read(ACTIVE_CSS);
  const printIdx = css.indexOf('@media print');
  const screen = printIdx < 0 ? css : css.slice(0, printIdx);
  const rootBlocks = [];
  const re = /:root\s*\{/g;
  let m;
  while ((m = re.exec(screen))) {
    const b = blockAfter(screen, m.index);
    if (b) rootBlocks.push({ decls: decls(b.content), start: b.start, end: b.end });
  }
  let outside = '';
  let cursor = 0;
  for (const b of rootBlocks) {
    outside += screen.slice(cursor, b.start);
    cursor = b.end;
  }
  outside += screen.slice(cursor);

  const candidates = [];
  for (const b of rootBlocks) {
    for (const [name, value] of Object.entries(b.decls)) {
      for (const c of colorValues(value)) candidates.push({ ...c, where: `--${name}` });
    }
  }
  for (const c of colorValues(outside)) candidates.push({ ...c, where: '样式表字面量' });

  const chromatic = candidates
    .map((c) => ({ ...c, hsl: hsl(c.rgb) }))
    .filter((c) => c.hsl.c >= cfg.minChroma);
  const hues = chromatic.map((c) => c.hsl.h);
  let spread = 0;
  for (let i = 0; i < hues.length; i++) {
    for (let j = i + 1; j < hues.length; j++) spread = Math.max(spread, hueGap(hues[i], hues[j]));
  }
  const ok = spread <= cfg.maxHueSpread;
  record(
    cfg.label,
    ok,
    ok
      ? `强调色 1 系（色相跨度 ${spread.toFixed(1)}° ≤ ${cfg.maxHueSpread}°，彩色 ${chromatic.length} 处）`
      : `出现第二种彩色：色相跨度 ${spread.toFixed(1)}° > ${cfg.maxHueSpread}°`,
    {
      hint: cfg.hint,
      chromatic: chromatic.map((c) => ({ where: c.where, value: c.raw, hue: +c.hsl.h.toFixed(1) })),
    },
  );
}

// ── 4. 结构一致性 ─────────────────────────────────────────────
{
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  const dup = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
  const anchors = [...html.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
  const dead = [...new Set(anchors.filter((a) => !ids.includes(a)))];
  const sections = [...html.matchAll(/<section[^>]*\bid="([^"]+)"/g)].map((m) => m[1]);
  // 只看导航条里的链接顺序：首屏按钮也是锚点，但它们不构成目录
  const navMatch = html.match(/<nav\b[^>]*>([\s\S]*?)<\/nav>/i);
  const navLinks = navMatch ? [...navMatch[1].matchAll(/href="#([^"]+)"/g)].map((m) => m[1]) : [];
  const problems = [];
  if (dup.length) problems.push(`重复 id：${dup.join('、')}`);
  if (dead.length) problems.push(`死锚点：${dead.join('、')}`);
  // 导航不必覆盖每一章（可以有精选子集），但它出现的顺序必须跟正文顺序一致，否则改版后导航会指错位
  const docOrder = sections.filter((s) => navLinks.includes(s));
  if (docOrder.join('|') !== navLinks.join('|')) {
    problems.push(`导航顺序与正文顺序不一致（正文 ${docOrder.join('→')}，导航 ${navLinks.join('→')}）`);
  }
  record(
    '结构一致性',
    problems.length === 0,
    problems.length
      ? problems.join('；')
      : `id ${ids.length} 个无重复、锚点 ${anchors.length} 个无死链、导航 ${navLinks.length} 项与正文顺序一致`,
  );
}

const failed = checks.filter((c) => !c.ok).length;
console.log(`\n上线前静态自检：${checks.length} 项检查，${failed} 项不达标`);
console.log(`RESULT ${JSON.stringify({ check: 'publish', total: checks.length, failed, checks, exit: failed ? 1 : 0 })}`);
process.exit(failed ? 1 : 0);
