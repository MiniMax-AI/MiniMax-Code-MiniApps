// Generic contrast assertions, derived from the site's own :root tokens.
// node check-contrast.mjs   (env: SITE_DIR = site root, ACTIVE_CSS = sheet to check)
// No design-system names are hardcoded: the assertion list is computed from the
// tokens the site actually declares, so it works on any site that keeps its
// palette in :root. Exits 1 when any assertion fails.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SITE = process.env.SITE_DIR ? path.resolve(process.env.SITE_DIR) : process.cwd();
const ACTIVE_CSS = process.env.ACTIVE_CSS || 'assets/css/site.css';

const cssPath = path.join(SITE, ACTIVE_CSS);
if (!fs.existsSync(cssPath)) {
  console.error(`找不到样式表：${cssPath}`);
  process.exit(1);
}
const css = fs.readFileSync(cssPath, 'utf8');

// ── CSS 解析 ───────────────────────────────────────────────────
function blockAt(text, brace) {
  let depth = 0;
  for (let i = brace; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') {
      depth--;
      if (depth === 0) return { content: text.slice(brace + 1, i), start: brace, end: i + 1 };
    }
  }
  return { content: text.slice(brace + 1), start: brace, end: text.length };
}

function rootBlocks(text) {
  const blocks = [];
  const re = /:root\s*\{/g;
  let m;
  while ((m = re.exec(text))) {
    const brace = text.indexOf('{', m.index);
    if (brace < 0) break;
    const b = blockAt(text, brace);
    blocks.push(b);
    re.lastIndex = b.end;
  }
  return blocks;
}

function decls(content) {
  const map = {};
  for (const m of content.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)) map[m[1]] = m[2].trim();
  return map;
}

function printScope(text) {
  const idx = text.indexOf('@media print');
  if (idx < 0) return null;
  const brace = text.indexOf('{', idx);
  if (brace < 0) return null;
  const b = blockAt(text, brace);
  const root = b.content.match(/:root\s*\{([^}]*)\}/);
  return root ? decls(root[1]) : null;
}

// ── 颜色 ───────────────────────────────────────────────────────
function hexToRgb(value) {
  const s = String(value).trim().replace('#', '');
  if (!/^[0-9a-fA-F]{3,8}$/.test(s)) return null;
  const full = s.length === 3 ? s.split('').map((c) => c + c).join('') : s.slice(0, 6);
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
}

function parseColor(value) {
  const v = String(value).trim();
  if (v.startsWith('#')) {
    const rgb = hexToRgb(v);
    return rgb ? { rgb, alpha: 1, opaque: true } : null;
  }
  const m = v.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i);
  if (!m) return null;
  const alpha = m[4] === undefined ? 1 : Number(m[4]);
  return { rgb: [Number(m[1]), Number(m[2]), Number(m[3])], alpha, opaque: alpha >= 0.95 };
}

const blend = (fg, bg, alpha) => fg.map((c, i) => Math.round(c * alpha + bg[i] * (1 - alpha)));

function lum([r, g, b]) {
  const f = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function ratio(a, b) {
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}

// 半透明前景叠到底色上，得到实际呈现色
const effective = (fg, bg) => (fg.alpha >= 0.999 ? fg.rgb : blend(fg.rgb, bg, fg.alpha));

// ── token 角色（按名字猜，不写死任何具体设计系统） ─────────────
const ROLES = [
  ['hair', /(hair|rule|border|line|divider|stroke|grid)/i],
  ['text', /^(lamp|ink|text|fg|body|muted|subtle|copy|caption|lead)/i],
  // 带 -soft / -tint 后缀的是「同色的淡底」，不是强调色本身
  ['bg', /^(night|paper|bg|base|background|surface|panel|card|canvas)/i],
  ['accent', /^(accent|brand|amber|seal|indigo|cyan|teal|gold|highlight|primary|key)/i],
];

const roleOf = (name) => {
  if (/-(soft|tint|wash|dim)$/i.test(name)) return 'bg';
  for (const [role, re] of ROLES) if (re.test(name)) return role;
  return 'other';
};

function classify(tokens) {
  const groups = { text: [], accent: [], hair: [], bg: [], other: [] };
  for (const [name, value] of Object.entries(tokens)) {
    const color = parseColor(value);
    if (!color) continue;
    groups[roleOf(name)].push({ name, value, color });
  }
  // 底色：优先带 night/paper/bg/base 名字的，其余（surface/panel/card）算面板色
  const baseIndex = groups.bg.findIndex((b) => /^(night|paper|bg|base|background|canvas)$/i.test(b.name));
  const base = baseIndex >= 0 ? groups.bg.splice(baseIndex, 1)[0] : groups.bg.shift();
  return { base, panels: groups.bg, text: groups.text, accent: groups.accent, hair: groups.hair, other: groups.other };
}

// ── 断言 ───────────────────────────────────────────────────────
const cases = [];
const add = (name, fg, bg, min, note) => {
  if (!fg || !bg) return;
  cases.push({ name, fg, bg, min, note });
};

function assertScope(label, scope) {
  if (!scope.base) return;
  const bg = scope.base.color.rgb;
  for (const t of scope.text) {
    add(`${label} · ${t.name} · 底色`, effective(t.color, bg), bg, 4.5, '正文与注解文字');
  }
  for (const a of scope.accent) {
    if (!a.color.opaque) continue;
    add(`${label} · ${a.name} · 底色`, a.color.rgb, bg, 4.5, '强调色当文字用');
  }
  // 线条：同一族（rule / rule-strong）只断言最显眼的那条，淡的那条是装饰
  const hairFamilies = new Map();
  for (const h of scope.hair) {
    const family = h.name.replace(/-(strong|soft|dim)$/i, '');
    const current = hairFamilies.get(family);
    const strength = ratio(effective(h.color, bg), bg);
    if (!current || strength > current.strength) hairFamilies.set(family, { ...h, strength });
  }
  for (const h of hairFamilies.values()) {
    add(`${label} · ${h.name} · 底色`, effective(h.color, bg), bg, 1.4, '1px 图形线（非文字）');
  }
  // 面板色：只有与底色明度接近的（同一套文字色仍要可读）才断言
  for (const p of scope.panels) {
    if (Math.abs(lum(p.color.rgb) - lum(bg)) > 0.2) continue;
    for (const t of scope.text.slice(0, 2)) {
      add(`${label} · ${t.name} · ${p.name}`, effective(t.color, p.color.rgb), p.color.rgb, 4.5, '面板底上的文字');
    }
  }
}

assertScope('屏幕', classify(decls(rootBlocks(css)[0]?.content ?? '')));

const printTokens = printScope(css);
if (printTokens) assertScope('打印稿', classify(printTokens));

if (!cases.length) {
  console.log('样式表里没有找到可用于断言的 :root 颜色 token（文字/强调色/线条/底色）');
  console.log(`RESULT ${JSON.stringify({ check: 'contrast', total: 0, failed: 0, exit: 0 })}`);
  process.exit(0);
}

let failed = 0;
for (const c of cases) {
  const r = ratio(c.fg, c.bg);
  const ok = r >= c.min;
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${r.toFixed(2).padStart(5)}:1  (需 ${c.min})  ${c.name}  — ${c.note}`);
}

console.log(`\n共 ${cases.length} 项断言：${cases.length - failed} 通过，${failed} 不达标`);
console.log(`RESULT ${JSON.stringify({ check: 'contrast', total: cases.length, failed, exit: failed ? 1 : 0 })}`);
process.exit(failed ? 1 : 0);
