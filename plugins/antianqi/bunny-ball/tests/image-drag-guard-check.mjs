#!/usr/bin/env node
// @ts-check
/**
 * 图片禁拖自检（2026-12-20）
 *
 * 独立可跑（不依赖 tools/）：node tests/image-drag-guard-check.mjs
 *
 * 判据：
 *   1. 全局 img 规则自身带 -webkit-user-drag: none（#ball 的不继承，护不到子 img）；
 *   2. 页面里每一个字面 <img ...> 标签都带 draggable="false"（静态头像 + innerHTML 片段）；
 *   3. 每一个 document.createElement('img') 创建点都立刻设 draggable=false + setAttribute；
 *   4. document 捕获阶段注册 dragstart → blockImageDragStart；行为：图片/包着图片的节点命中
 *      preventDefault，输入框/普通文字/空目标不拦；面板 dragover / dragleave / drop 监听仍在。
 *   5. 负向注入 4 条（只跑与本轮改动直接相关的）：
 *      去掉全局 CSS 规则 / 去掉静态 img 属性 / 去掉动态创建处属性 / 去掉拦截 ⇒ 判据必须红。
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = join(here, '..');
const html = readFileSync(join(pluginRoot, 'miniapp/client/index.html'), 'utf8');

let passed = 0;
let failed = 0;
function check(name, ok, detail = '') {
  if (ok) { passed += 1; console.log('  ✓ ' + name + (detail ? ' — ' + detail : '')); }
  else { failed += 1; console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')); }
}

function extractStyle(src) {
  const s = src.indexOf('<style>');
  const e = src.indexOf('</style>');
  return (s >= 0 && e > s) ? src.slice(s + 7, e) : '';
}
function imgCssRule(src) {
  const style = extractStyle(src);
  const m = /(?:^|\n)\s*img\s*\{([^}]*)\}/.exec(style);
  return m ? m[1] : '';
}
function judgeCss(src) {
  const body = imgCssRule(src);
  return /-webkit-user-drag\s*:\s*none\s*;/.test(body);
}
function literalImgs(src) {
  return Array.from(src.matchAll(/<img\b[^>]*>/gi)).map((m) => m[0]);
}
function judgeLiteralImgs(src) {
  const tags = literalImgs(src);
  return tags.length >= 3 && tags.every((t) => /draggable\s*=\s*["']false["']/i.test(t));
}
function createImgSites(src) {
  const re = /var\s+(\w+)\s*=\s*document\.createElement\(\s*['"]img['"]\s*\)\s*;/g;
  const out = [];
  let m;
  while ((m = re.exec(src))) out.push({ name: m[1], at: m.index, block: src.slice(m.index, m.index + 280) });
  return out;
}
function judgeDynamicImgs(src) {
  const sites = createImgSites(src);
  if (!sites.length) return false;
  return sites.every((s) => new RegExp('\\b' + s.name + '\\.draggable\\s*=\\s*false\\s*;').test(s.block)
    && new RegExp('\\b' + s.name + '\\.setAttribute\\(\\s*[\'"]draggable[\'"]\\s*,\\s*[\'"]false[\'"]\\s*\\)\\s*;').test(s.block));
}
function extractFn(src, name) {
  const start = src.indexOf('function ' + name + '(');
  if (start < 0) return '';
  const open = src.indexOf('{', start);
  if (open < 0) return '';
  let depth = 0;
  let quote = '';
  for (let k = open; k < src.length; k += 1) {
    const ch = src[k];
    if (quote) {
      if (ch === '\\') { k += 1; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start, k + 1);
    }
  }
  return '';
}
function judgeHandlerSource(src) {
  return /document\.addEventListener\(\s*['"]dragstart['"]\s*,\s*blockImageDragStart\s*,\s*true\s*\)\s*;/.test(src)
    && /el\.panel\.addEventListener\(\s*['"]dragover['"]/.test(src)
    && /el\.panel\.addEventListener\(\s*['"]dragleave['"]/.test(src)
    && /el\.panel\.addEventListener\(\s*['"]drop['"]/.test(src);
}
function makeEvent(target) {
  const ev = { target, defaultPrevented: false, preventDefault() { ev.defaultPrevented = true; } };
  return ev;
}
function judgeHandlerBehavior(src) {
  const fnSrc = extractFn(src, 'blockImageDragStart');
  if (!fnSrc) return false;
  let fn;
  try { fn = new Function('return (' + fnSrc + ')')(); } catch (e) { return false; }
  const imgEv = makeEvent({ tagName: 'IMG', closest() { return {}; } });
  fn(imgEv);
  const wrapEv = makeEvent({ tagName: 'SPAN', closest(sel) { return sel === 'img' ? {} : null; } });
  fn(wrapEv);
  const textNodeEv = makeEvent({ nodeType: 3, parentElement: { tagName: 'IMG' } });
  fn(textNodeEv);
  const inputEv = makeEvent({ tagName: 'INPUT', closest() { return null; } });
  fn(inputEv);
  const spanEv = makeEvent({ tagName: 'SPAN', closest() { return null; } });
  fn(spanEv);
  let threw = false;
  const nullEv = { target: null, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
  try { fn(nullEv); fn({ target: null, preventDefault() {} }); } catch (e) { threw = true; }
  return imgEv.defaultPrevented === true && wrapEv.defaultPrevented === true
    && textNodeEv.defaultPrevented === true
    && inputEv.defaultPrevented === false && spanEv.defaultPrevented === false
    && !threw && nullEv.defaultPrevented === false;
}

// ------------------------------------------------------------------
// 1. 正向判据
// ------------------------------------------------------------------
console.log('\n[IMG-1] 图片禁拖判据');
const cssOk = judgeCss(html);
check('全局 img 样式自身带 -webkit-user-drag: none（#ball 的不继承，护不到子 img）',
  cssOk, imgCssRule(html).replace(/\s+/g, ' ').trim().slice(0, 120));
const tags = literalImgs(html);
const badTags = tags.filter((t) => !/draggable\s*=\s*["']false["']/i.test(t));
check('字面 <img> 标签全部带 draggable="false"（含 innerHTML 片段）',
  judgeLiteralImgs(html), 'tags=' + tags.length + ' bad=' + badTags.length);
check('两个静态 img（#thinAvatar / #sprite）都带 draggable="false"',
  /<img id="thinAvatar"[^>]*draggable="false"/.test(html) && /<img id="sprite"[^>]*draggable="false"/.test(html), '');
const sites = createImgSites(html);
check('动态 createElement("img") 全部在创建时设 draggable=false + setAttribute("draggable","false")',
  judgeDynamicImgs(html), 'sites=' + sites.length + ' names=' + sites.map((s) => s.name).join(','));
check('统一 dragstart 拦截挂在 document 捕获阶段，且面板 dragover / dragleave / drop 监听仍在',
  judgeHandlerSource(html), '');
check('行为：img / 包着 img 的节点 / 文本节点命中 ⇒ preventDefault；输入框、普通文字、空目标不拦',
  judgeHandlerBehavior(html), '');

// ------------------------------------------------------------------
// 2. 负向注入（4 条，必须都能判红）
// ------------------------------------------------------------------
console.log('\n[IMG-2] 负向注入（本轮改动直接相关 4 条）');
const cssNeedle = [
  '  img {',
  '    -webkit-user-drag: none;',
  '    user-drag: none;',
  '  }',
].join('\n');
const mutCss = html.replace(cssNeedle, ['  img {', '    user-drag: none;', '  }'].join('\n'));
check('负向注入：去掉全局 img 的 -webkit-user-drag ⇒ 判据判红',
  mutCss !== html && judgeCss(mutCss) === false, mutCss === html ? '注入没咬到' : '');

const staticNeedle = '<img id="thinAvatar" src="/assets/bunny-avatar-96.png" alt="Bunny" draggable="false" />';
const mutStatic = html.replace(staticNeedle, '<img id="thinAvatar" src="/assets/bunny-avatar-96.png" alt="Bunny" />');
check('负向注入：去掉静态 #thinAvatar 的 draggable="false" ⇒ 判据判红',
  mutStatic !== html && judgeLiteralImgs(mutStatic) === false, mutStatic === html ? '注入没咬到' : '');

const dynNeedle = [
  '      img.draggable = false;',
  "      img.setAttribute('draggable', 'false');",
  "      img.className = 'att-pill__img';",
].join('\n');
const mutDyn = html.replace(dynNeedle, "      img.className = 'att-pill__img';");
check('负向注入：去掉一个动态创建点的 draggable 赋值 ⇒ 判据判红',
  mutDyn !== html && judgeDynamicImgs(mutDyn) === false, mutDyn === html ? '注入没咬到' : '');

const handlerNeedle = [
  "    if (typeof event.preventDefault === 'function') event.preventDefault();",
  '  }',
  "  document.addEventListener('dragstart', blockImageDragStart, true);",
].join('\n');
const mutHandler = html.replace(handlerNeedle, [
  '    /* 负向注入：不拦图片拖拽 */',
  '  }',
  "  document.addEventListener('dragstart', blockImageDragStart, true);",
].join('\n'));
check('负向注入：去掉 dragstart 拦截里的 preventDefault ⇒ 行为判据判红',
  mutHandler !== html && judgeHandlerBehavior(mutHandler) === false, mutHandler === html ? '注入没咬到' : '');

const caught = [mutCss, mutStatic, mutDyn, mutHandler].filter((m) => m !== html).length;
check('4 条负向注入全部咬到（没有恒真）', caught === 4, caught + '/4');

console.log('\n结果：通过 ' + passed + ' 项，失败 ' + failed + ' 项');
process.exit(failed === 0 ? 0 : 1);
