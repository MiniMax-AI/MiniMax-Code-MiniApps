// 浏览器端 3:4 卡片离屏真实测高、实时预览渲染、裁切检查与高清 Canvas PNG 导出。
// 零第三方依赖，离线可跑；预览与导出共用同一套物理度量（1080×1440，默认 2x = 2160×2880）。

import { escapeHtml, safeMarkdownUrl } from '../markdown/render.js';
import {
  BODY_FONT_SIZE,
  BODY_LINE_HEIGHT,
  CONTENT_H,
  CONTENT_W,
  COVER_OCCLUSION_RATIO,
  EXPORT_SCALE,
  FOOT_H,
  HEAD_GAP,
  HEAD_H,
  HEAD_TOP,
  IMAGE_MAX_H,
  IMAGE_MAX_UPSCALE,
  MIN_FILL,
  PAD_BOTTOM,
  PAD_X,
  PAGE_H,
  PAGE_W,
  plainCardText,
} from './paginate.mjs';

export const CARD_THEMES = {
  warm: {
    id: 'warm',
    label: '浅暖纸感',
    bg: '#FFF9F5',
    surface: '#FFFFFF',
    surfaceSoft: '#F8EFE9',
    text: '#24201E',
    muted: '#6D645E',
    accent: '#D21934',
    accentSoft: '#FFE8EC',
    warn: '#B9640E',
    warnSoft: '#FFF3E4',
    line: '#EBDCD4',
    codeBg: '#231F1D',
    codeText: '#F4EDE8',
  },
  minimal: {
    id: 'minimal',
    label: '极简留白',
    bg: '#FFFFFF',
    surface: '#FAFAFA',
    surfaceSoft: '#F2F3F5',
    text: '#1A1C1E',
    muted: '#646A73',
    accent: '#1F2329',
    accentSoft: '#ECEEF2',
    warn: '#B9640E',
    warnSoft: '#FFF5E6',
    line: '#E3E5EA',
    codeBg: '#1D2129',
    codeText: '#F2F3F5',
  },
  dark: {
    id: 'dark',
    label: '深色代码',
    bg: '#161514',
    surface: '#211E1C',
    surfaceSoft: '#2A2523',
    text: '#F3EEEA',
    muted: '#B3A8A0',
    accent: '#FF6B81',
    accentSoft: '#3D2127',
    warn: '#F0AE68',
    warnSoft: '#3A2C1D',
    line: '#3A322E',
    codeBg: '#0E0D0C',
    codeText: '#EFEAE6',
  },
};

const FONT_UI = '"PingFang SC", "Microsoft YaHei", "Segoe UI", Inter, sans-serif';
const FONT_MONO = 'ui-monospace, SFMono-Regular, Consolas, monospace';

function themeOf(themeId) {
  return CARD_THEMES[themeId] || CARD_THEMES.warm;
}

function renderInlineHtml(text) {
  const tokens = [];
  let html = escapeHtml(text || '').replace(/`([^`\n]+)`/g, (_, code) => {
    const idx = tokens.length;
    tokens.push(`<code>${code}</code>`);
    return `\u0000${idx}\u0000`;
  });
  html = html
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_\n]+)__/g, '<strong>$1</strong>')
    .replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
  return html.replace(/\u0000(\d+)\u0000/g, (_, idx) => tokens[Number(idx)] || '');
}

function buildBlockDom(block, imageScale = 1) {
  const wrap = document.createElement('div');
  wrap.className = 'xhs-cb xhs-cb-' + block.kind;
  wrap.dataset.cardBlockId = block.id;

  if (block.kind === 'h2') {
    const el = document.createElement('h2');
    el.innerHTML = renderInlineHtml(block.text);
    wrap.appendChild(el);
  } else if (block.kind === 'h3') {
    const el = document.createElement('h3');
    el.innerHTML = renderInlineHtml(block.text);
    wrap.appendChild(el);
  } else if (block.kind === 'p') {
    const el = document.createElement('p');
    el.innerHTML = renderInlineHtml(block.text);
    wrap.appendChild(el);
  } else if (block.kind === 'ul' || block.kind === 'ol') {
    const list = document.createElement(block.kind);
    for (const item of block.items || []) {
      const li = document.createElement('li');
      li.innerHTML = renderInlineHtml(item);
      list.appendChild(li);
    }
    wrap.appendChild(list);
  } else if (block.kind === 'quote') {
    const el = document.createElement('blockquote');
    el.innerHTML = renderInlineHtml(block.text);
    wrap.appendChild(el);
  } else if (block.kind === 'callout') {
    const box = document.createElement('div');
    box.className = 'xhs-callout' + (block.tone === 'warn' ? ' is-warn' : '');
    if (block.label) {
      const label = document.createElement('div');
      label.className = 'xhs-callout-label';
      label.textContent = block.label;
      box.appendChild(label);
    }
    const body = document.createElement('p');
    body.innerHTML = renderInlineHtml(block.text);
    box.appendChild(body);
    wrap.appendChild(box);
  } else if (block.kind === 'code') {
    const pre = document.createElement('pre');
    const code = document.createElement('code');
    code.textContent = block.code || '';
    pre.appendChild(code);
    wrap.appendChild(pre);
  } else if (block.kind === 'image') {
    const figure = document.createElement('figure');
    const url = safeMarkdownUrl(block.src);
    if (url) {
      const img = document.createElement('img');
      img.src = url;
      img.alt = block.text || '配图';
      const maxH = Math.round(IMAGE_MAX_H * (imageScale || 1));
      img.style.maxHeight = maxH + 'px';
      figure.appendChild(img);
    }
    if (block.text) {
      const cap = document.createElement('figcaption');
      cap.textContent = block.text;
      figure.appendChild(cap);
    }
    wrap.appendChild(figure);
  }
  return wrap;
}

function applyCardThemeVars(node, theme) {
  node.style.setProperty('--card-bg', theme.bg);
  node.style.setProperty('--card-surface', theme.surface);
  node.style.setProperty('--card-surface-soft', theme.surfaceSoft);
  node.style.setProperty('--card-text', theme.text);
  node.style.setProperty('--card-muted', theme.muted);
  node.style.setProperty('--card-accent', theme.accent);
  node.style.setProperty('--card-accent-soft', theme.accentSoft);
  node.style.setProperty('--card-warn', theme.warn);
  node.style.setProperty('--card-warn-soft', theme.warnSoft);
  node.style.setProperty('--card-line', theme.line);
  node.style.setProperty('--card-code-bg', theme.codeBg);
  node.style.setProperty('--card-code-text', theme.codeText);
}

function waitImages(container, timeoutMs = 4000) {
  const imgs = Array.from(container.querySelectorAll('img')).filter((im) => !im.complete || im.naturalWidth === 0);
  if (!imgs.length) return Promise.resolve();
  return new Promise((resolve) => {
    let left = imgs.length;
    const timer = window.setTimeout(resolve, timeoutMs);
    const done = () => {
      left -= 1;
      if (left <= 0) {
        window.clearTimeout(timer);
        resolve();
      }
    };
    imgs.forEach((im) => {
      im.addEventListener('load', done, { once: true });
      im.addEventListener('error', done, { once: true });
    });
  });
}

// 离屏真实测高：在与成图完全一致的 936px 内容宽度下挂载全部块，等待图片加载后用 getBoundingClientRect 量出真实高度。
export async function measureCardBlocks(blocks, themeId = 'warm') {
  const theme = themeOf(themeId);
  let host = document.getElementById('xhs-card-measurer');
  if (!host) {
    host = document.createElement('div');
    host.id = 'xhs-card-measurer';
    host.className = 'xhs-card-measurer';
    host.setAttribute('aria-hidden', 'true');
    document.body.appendChild(host);
  }
  applyCardThemeVars(host, theme);
  host.style.width = CONTENT_W + 'px';
  host.replaceChildren(...(blocks || []).map((block) => buildBlockDom(block, 1)));

  await waitImages(host);
  await new Promise((resolve) => window.requestAnimationFrame(() => resolve()));

  const heights = {};
  const tails = {};
  const pictures = {};
  const grows = {};

  host.querySelectorAll('[data-card-block-id]').forEach((el) => {
    const id = el.dataset.cardBlockId;
    if (!id) return;
    heights[id] = el.getBoundingClientRect().height;
    const first = el.firstElementChild;
    tails[id] = first ? parseFloat(getComputedStyle(first).marginBottom) || 0 : 0;
    const img = el.querySelector('img');
    if (img) {
      const box = img.getBoundingClientRect();
      pictures[id] = box.height;
      if (box.width > 0 && img.naturalWidth > 0) {
        const grow = Math.min(CONTENT_W, img.naturalWidth * IMAGE_MAX_UPSCALE) / box.width;
        if (grow > 1.02) grows[id] = grow;
      }
    }
  });

  return { heights, tails, pictures, grows };
}

function buildCoverCanvasDom(cover, totalCards, theme, showOcclusionGuide) {
  const card = document.createElement('div');
  card.className = 'xhs-card-canvas is-cover';
  applyCardThemeVars(card, theme);

  const head = document.createElement('div');
  head.className = 'xhs-card-head';
  const badge = document.createElement('span');
  badge.className = 'xhs-card-topic';
  badge.textContent = cover.topic || '干货笔记';
  const count = document.createElement('span');
  count.className = 'xhs-card-count';
  count.textContent = `全 ${totalCards} 图`;
  head.append(badge, count);

  const body = document.createElement('div');
  body.className = 'xhs-card-body is-cover-body';
  const h1 = document.createElement('h1');
  h1.className = 'xhs-cover-title';
  h1.textContent = cover.title || '未命名笔记';
  body.appendChild(h1);

  if (cover.subtitle) {
    const lead = document.createElement('p');
    lead.className = 'xhs-cover-lead';
    lead.textContent = cover.subtitle;
    body.appendChild(lead);
  }

  if (Array.isArray(cover.points) && cover.points.length) {
    const ul = document.createElement('ul');
    ul.className = 'xhs-cover-points';
    cover.points.slice(0, 6).forEach((point, idx) => {
      const li = document.createElement('li');
      const num = document.createElement('span');
      num.className = 'xhs-cover-point-no';
      num.textContent = String(idx + 1).padStart(2, '0');
      const text = document.createElement('span');
      text.textContent = point;
      li.append(num, text);
      ul.appendChild(li);
    });
    body.appendChild(ul);
  }

  const foot = document.createElement('div');
  foot.className = 'xhs-card-foot';
  const left = document.createElement('span');
  left.textContent = '向左滑动查看完整内容';
  const right = document.createElement('span');
  right.textContent = `01 / ${String(totalCards).padStart(2, '0')}`;
  foot.append(left, right);

  card.append(head, body, foot);

  if (showOcclusionGuide) {
    const guide = document.createElement('div');
    guide.className = 'xhs-cover-occlusion';
    guide.textContent = '底部 15% 信息流遮挡参考区（导出图不含此线）';
    card.appendChild(guide);
  }
  return card;
}

function buildContentCanvasDom(page, byId, cover, totalCards, theme) {
  const card = document.createElement('div');
  card.className = 'xhs-card-canvas';
  applyCardThemeVars(card, theme);

  const head = document.createElement('div');
  head.className = 'xhs-card-head';
  const section = document.createElement('span');
  section.className = 'xhs-card-topic';
  const chapterTag = page.section
    ? `${page.section}${page.continued ? ' · 续' : ''}`
    : (cover.topic || '正文');
  section.textContent = chapterTag;
  const topicRight = document.createElement('span');
  topicRight.className = 'xhs-card-count';
  topicRight.textContent = cover.topic || cover.title.slice(0, 14);
  head.append(section, topicRight);

  const body = document.createElement('div');
  body.className = 'xhs-card-body';
  for (const id of page.blockIds) {
    const block = byId.get(id);
    if (!block) continue;
    body.appendChild(buildBlockDom(block, page.imageScales?.[id] || 1));
  }

  const foot = document.createElement('div');
  foot.className = 'xhs-card-foot';
  const left = document.createElement('span');
  left.textContent = cover.title.slice(0, 22);
  const right = document.createElement('span');
  right.textContent = `${String(page.index + 2).padStart(2, '0')} / ${String(totalCards).padStart(2, '0')}`;
  foot.append(left, right);

  card.append(head, body, foot);
  return card;
}

// 渲染响应式 3:4 预览网格，并用 scrollHeight > clientHeight + 2 实测裁切风险。
export function renderCardPreviewGrid(container, { cover, blocks, pages, themeId, showOcclusionGuide, breakHints, onToggleBreak, onCiteBlock }) {
  const theme = themeOf(themeId);
  const byId = new Map((blocks || []).map((block) => [block.id, block]));
  const totalCards = (pages?.length || 0) + 1;
  container.replaceChildren();

  const buildSlot = (cardNumber, label, status, statusText, canvasDom, actions = []) => {
    const slot = document.createElement('article');
    slot.className = 'xhs-card-slot';
    slot.dataset.cardName = `${String(cardNumber).padStart(2, '0')}-${cardNumber === 1 ? 'cover' : 'page'}`;

    const meta = document.createElement('div');
    meta.className = 'xhs-card-slot-head';
    const title = document.createElement('span');
    title.className = 'xhs-card-slot-title';
    title.textContent = label;
    const badge = document.createElement('span');
    badge.className = 'xhs-card-slot-badge';
    badge.dataset.status = status;
    badge.textContent = statusText;
    meta.append(title, badge);

    const viewport = document.createElement('div');
    viewport.className = 'xhs-card-viewport';
    viewport.appendChild(canvasDom);

    slot.append(meta, viewport);

    if (actions.length) {
      const bar = document.createElement('div');
      bar.className = 'xhs-card-slot-actions';
      for (const act of actions) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'button quiet';
        btn.textContent = act.label;
        btn.setAttribute('aria-label', act.ariaLabel || act.label);
        btn.addEventListener('click', act.onClick);
        bar.appendChild(btn);
      }
      slot.appendChild(bar);
    }
    return slot;
  };

  // 第 1 张：封面
  const coverDom = buildCoverCanvasDom(cover, totalCards, theme, showOcclusionGuide);
  container.appendChild(buildSlot(1, '第 1 张 · 封面', 'done', '3:4 封面', coverDom));

  // 第 2..N 张：正文卡片
  for (const page of pages || []) {
    const cardNumber = page.index + 2;
    const fillPct = Math.round(page.fill * 100);
    const status = page.overflow ? 'error' : page.fill < MIN_FILL ? 'warning' : 'done';
    const statusText = page.overflow ? `溢出 ${fillPct}%` : page.fill < MIN_FILL ? `偏空 ${fillPct}%` : `填充 ${fillPct}%`;
    const dom = buildContentCanvasDom(page, byId, cover, totalCards, theme);
    const firstBlock = byId.get(page.blockIds[0]);
    const actions = [];

    if (firstBlock && page.index > 0 && firstBlock.kind === 'h2') {
      const joined = breakHints?.[firstBlock.id] === 'join';
      actions.push({
        label: joined ? '恢复独立开页' : '尝试并入上页',
        ariaLabel: `调整第 ${cardNumber} 张的分页方式`,
        onClick: () => onToggleBreak?.(firstBlock.id, joined ? '' : 'join'),
      });
    }
    if (firstBlock && firstBlock.sourceBlockIndex >= 0) {
      actions.push({
        label: '引用到对话',
        ariaLabel: `引用第 ${cardNumber} 张对应正文块到对话`,
        onClick: () => onCiteBlock?.(firstBlock.sourceBlockIndex),
      });
    }
    container.appendChild(buildSlot(cardNumber, `第 ${cardNumber} 张`, status, statusText, dom, actions));
  }

  // 按每个预览槽真实宽度计算 1080px 缩放比例，确保任意视口（1440 / 375）均无横向溢出
  syncCardViewportScales(container);

  // 裁切检查：利用未缩放前的原始 scrollHeight vs clientHeight 查出悄悄溢出的页
  const clippingIssues = [];
  container.querySelectorAll('.xhs-card-slot').forEach((slot) => {
    const body = slot.querySelector('.xhs-card-body');
    if (!body) return;
    const over = Math.round(body.scrollHeight - body.clientHeight);
    if (over > 2) {
      clippingIssues.push(`${slot.dataset.cardName} 正文区溢出 ${over}px`);
    }
  });
  return clippingIssues;
}

export function syncCardViewportScales(container) {
  if (!container) return;
  container.querySelectorAll('.xhs-card-viewport').forEach((vp) => {
    const width = vp.clientWidth;
    const canvas = vp.querySelector('.xhs-card-canvas');
    if (!canvas || width <= 0) return;
    const scale = width / PAGE_W;
    canvas.style.transform = `scale(${scale.toFixed(4)})`;
    vp.style.height = Math.round(PAGE_H * scale) + 'px';
  });
}

// ---------- 纯 2D Canvas 高清 PNG 导出（2160x2880 @2x，零第三方依赖，绝无跨域污染） ----------

function loadImageElement(src) {
  return new Promise((resolve) => {
    if (!src) { resolve(null); return; }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const timer = window.setTimeout(() => resolve(null), 5000);
    img.onload = () => { window.clearTimeout(timer); resolve(img); };
    img.onerror = () => { window.clearTimeout(timer); resolve(null); };
    img.src = src;
  });
}

function wrapCanvasLines(ctx, text, maxWidth) {
  const paragraphs = String(text || '').split('\n');
  const lines = [];
  for (const para of paragraphs) {
    if (!para) { lines.push(''); continue; }
    let line = '';
    for (const ch of para) {
      const test = line + ch;
      if (ctx.measureText(test).width > maxWidth && line) {
        lines.push(line);
        line = ch;
      } else {
        line = test;
      }
    }
    if (line) lines.push(line);
  }
  return lines;
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawChrome(ctx, theme, leftHead, rightHead, leftFoot, rightFoot) {
  ctx.fillStyle = theme.bg;
  ctx.fillRect(0, 0, PAGE_W, PAGE_H);

  // 页眉
  ctx.fillStyle = theme.accent;
  ctx.font = `600 24px ${FONT_UI}`;
  ctx.textBaseline = 'middle';
  const headMid = HEAD_TOP + HEAD_H / 2;
  ctx.textAlign = 'left';
  ctx.fillText(String(leftHead || '').slice(0, 20), PAD_X, headMid);

  ctx.fillStyle = theme.muted;
  ctx.font = `500 22px ${FONT_UI}`;
  ctx.textAlign = 'right';
  ctx.fillText(String(rightHead || '').slice(0, 22), PAGE_W - PAD_X, headMid);

  ctx.strokeStyle = theme.line;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(PAD_X, HEAD_TOP + HEAD_H + 10);
  ctx.lineTo(PAGE_W - PAD_X, HEAD_TOP + HEAD_H + 10);
  ctx.stroke();

  // 页脚
  const footTop = PAGE_H - PAD_BOTTOM - FOOT_H;
  ctx.beginPath();
  ctx.moveTo(PAD_X, footTop - 8);
  ctx.lineTo(PAGE_W - PAD_X, footTop - 8);
  ctx.stroke();

  const footMid = footTop + FOOT_H / 2;
  ctx.fillStyle = theme.muted;
  ctx.font = `500 22px ${FONT_UI}`;
  ctx.textAlign = 'left';
  ctx.fillText(String(leftFoot || '').slice(0, 26), PAD_X, footMid);
  ctx.textAlign = 'right';
  ctx.fillText(String(rightFoot || ''), PAGE_W - PAD_X, footMid);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
}

export async function renderCoverToPngBlob(cover, totalCards, themeId = 'warm', scale = EXPORT_SCALE) {
  const theme = themeOf(themeId);
  const canvas = document.createElement('canvas');
  canvas.width = PAGE_W * scale;
  canvas.height = PAGE_H * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);

  drawChrome(ctx, theme, cover.topic || '干货笔记', `全 ${totalCards} 图`, '向左滑动查看完整内容', `01 / ${String(totalCards).padStart(2, '0')}`);

  let y = HEAD_TOP + HEAD_H + HEAD_GAP + 48;
  // 强调条
  ctx.fillStyle = theme.accent;
  drawRoundedRect(ctx, PAD_X, y, 76, 10, 5);
  ctx.fill();
  y += 42;

  // 封面大标题
  ctx.fillStyle = theme.text;
  ctx.font = `700 72px ${FONT_UI}`;
  const titleLines = wrapCanvasLines(ctx, cover.title || '未命名笔记', CONTENT_W).slice(0, 4);
  for (const line of titleLines) {
    ctx.fillText(line, PAD_X, y);
    y += 96;
  }
  y += 18;

  // 导语
  if (cover.subtitle) {
    ctx.fillStyle = theme.muted;
    ctx.font = `400 34px ${FONT_UI}`;
    const subLines = wrapCanvasLines(ctx, cover.subtitle, CONTENT_W).slice(0, 3);
    for (const line of subLines) {
      ctx.fillText(line, PAD_X, y);
      y += 54;
    }
    y += 28;
  }

  // 章节要点卡（避开底部 15% 遮挡区）
  const safeBottom = Math.round(PAGE_H * (1 - COVER_OCCLUSION_RATIO)) - 24;
  const points = Array.isArray(cover.points) ? cover.points.slice(0, 6) : [];
  if (points.length && y < safeBottom - 100) {
    const boxH = Math.min(safeBottom - y, 36 + points.length * 64 + 24);
    ctx.fillStyle = theme.surface;
    ctx.strokeStyle = theme.line;
    ctx.lineWidth = 2;
    drawRoundedRect(ctx, PAD_X, y, CONTENT_W, boxH, 20);
    ctx.fill();
    ctx.stroke();

    let py = y + 32;
    points.forEach((pt, idx) => {
      if (py + 52 > y + boxH) return;
      ctx.fillStyle = theme.accentSoft;
      drawRoundedRect(ctx, PAD_X + 28, py + 4, 48, 36, 10);
      ctx.fill();
      ctx.fillStyle = theme.accent;
      ctx.font = `700 22px ${FONT_UI}`;
      ctx.textAlign = 'center';
      ctx.fillText(String(idx + 1).padStart(2, '0'), PAD_X + 52, py + 10);
      ctx.textAlign = 'left';
      ctx.fillStyle = theme.text;
      ctx.font = `500 30px ${FONT_UI}`;
      ctx.fillText(String(pt).slice(0, 26), PAD_X + 94, py + 6);
      py += 62;
    });
  }

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('canvas_png_failed'))), 'image/png');
  });
}

export async function renderContentPageToPngBlob(page, byId, cover, totalCards, themeId = 'warm', scale = EXPORT_SCALE) {
  const theme = themeOf(themeId);
  const canvas = document.createElement('canvas');
  canvas.width = PAGE_W * scale;
  canvas.height = PAGE_H * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);

  const chapterTag = page.section
    ? `${page.section}${page.continued ? ' · 续' : ''}`
    : (cover.topic || '正文');
  drawChrome(
    ctx,
    theme,
    chapterTag,
    cover.topic || cover.title.slice(0, 14),
    cover.title.slice(0, 22),
    `${String(page.index + 2).padStart(2, '0')} / ${String(totalCards).padStart(2, '0')}`,
  );

  const maxY = HEAD_TOP + HEAD_H + HEAD_GAP + CONTENT_H;
  let y = HEAD_TOP + HEAD_H + HEAD_GAP + 8;

  for (const id of page.blockIds) {
    const block = byId.get(id);
    if (!block || y >= maxY - 12) continue;

    if (block.kind === 'h2') {
      ctx.fillStyle = theme.text;
      ctx.font = `700 48px ${FONT_UI}`;
      for (const line of wrapCanvasLines(ctx, plainCardText(block.text), CONTENT_W)) {
        if (y + 62 > maxY) break;
        ctx.fillText(line, PAD_X, y);
        y += 64;
      }
      ctx.fillStyle = theme.accent;
      ctx.fillRect(PAD_X, y + 2, 56, 5);
      y += 28;
    } else if (block.kind === 'h3') {
      ctx.fillStyle = theme.text;
      ctx.font = `600 38px ${FONT_UI}`;
      for (const line of wrapCanvasLines(ctx, plainCardText(block.text), CONTENT_W)) {
        if (y + 52 > maxY) break;
        ctx.fillText(line, PAD_X, y);
        y += 52;
      }
      y += 14;
    } else if (block.kind === 'p') {
      ctx.fillStyle = theme.text;
      ctx.font = `400 ${BODY_FONT_SIZE}px ${FONT_UI}`;
      const lh = Math.round(BODY_FONT_SIZE * BODY_LINE_HEIGHT);
      for (const line of wrapCanvasLines(ctx, plainCardText(block.text), CONTENT_W)) {
        if (y + lh > maxY) break;
        ctx.fillText(line, PAD_X, y);
        y += lh;
      }
      y += 22;
    } else if (block.kind === 'ul' || block.kind === 'ol') {
      ctx.font = `400 32px ${FONT_UI}`;
      const lh = 50;
      (block.items || []).forEach((item, idx) => {
        if (y + lh > maxY) return;
        const prefix = block.kind === 'ol' ? `${idx + 1}. ` : '• ';
        const wrapped = wrapCanvasLines(ctx, plainCardText(item), CONTENT_W - 44);
        ctx.fillStyle = theme.accent;
        ctx.font = `600 32px ${FONT_UI}`;
        ctx.fillText(prefix, PAD_X + 6, y);
        ctx.fillStyle = theme.text;
        ctx.font = `400 32px ${FONT_UI}`;
        wrapped.forEach((line) => {
          if (y + lh > maxY) return;
          ctx.fillText(line, PAD_X + 44, y);
          y += lh;
        });
        y += 8;
      });
      y += 16;
    } else if (block.kind === 'quote' || block.kind === 'callout') {
      const isWarn = block.kind === 'callout' && block.tone === 'warn';
      ctx.font = `400 31px ${FONT_UI}`;
      const lines = wrapCanvasLines(ctx, plainCardText(block.text), CONTENT_W - 60);
      const labelH = block.kind === 'callout' && block.label ? 40 : 0;
      const boxH = Math.min(maxY - y, 36 + labelH + lines.length * 48);
      if (boxH > 40) {
        ctx.fillStyle = isWarn ? theme.warnSoft : theme.surfaceSoft;
        drawRoundedRect(ctx, PAD_X, y, CONTENT_W, boxH, 14);
        ctx.fill();
        ctx.fillStyle = isWarn ? theme.warn : theme.accent;
        ctx.fillRect(PAD_X, y, 8, boxH);
        let ty = y + 20;
        if (labelH) {
          ctx.fillStyle = isWarn ? theme.warn : theme.accent;
          ctx.font = `700 24px ${FONT_UI}`;
          ctx.fillText(block.label, PAD_X + 28, ty);
          ty += labelH;
        }
        ctx.fillStyle = theme.text;
        ctx.font = `400 31px ${FONT_UI}`;
        for (const line of lines) {
          if (ty + 44 > y + boxH) break;
          ctx.fillText(line, PAD_X + 28, ty);
          ty += 48;
        }
        y += boxH + 22;
      }
    } else if (block.kind === 'code') {
      ctx.font = `400 25px ${FONT_MONO}`;
      const codeLines = wrapCanvasLines(ctx, block.code || '', CONTENT_W - 48);
      const boxH = Math.min(maxY - y, 36 + codeLines.length * 38);
      if (boxH > 40) {
        ctx.fillStyle = theme.codeBg;
        drawRoundedRect(ctx, PAD_X, y, CONTENT_W, boxH, 14);
        ctx.fill();
        ctx.fillStyle = theme.codeText;
        let cy = y + 20;
        for (const line of codeLines) {
          if (cy + 34 > y + boxH) break;
          ctx.fillText(line, PAD_X + 24, cy);
          cy += 38;
        }
        y += boxH + 22;
      }
    } else if (block.kind === 'image') {
      const url = safeMarkdownUrl(block.src);
      const img = await loadImageElement(url);
      const scaleFactor = page.imageScales?.[block.id] || 1;
      const capH = block.text ? 42 : 0;
      const availH = Math.min(Math.round(IMAGE_MAX_H * scaleFactor), maxY - y - capH - 16);
      if (img && img.naturalWidth > 0 && img.naturalHeight > 0 && availH > 60) {
        const ratio = Math.min(CONTENT_W / img.naturalWidth, availH / img.naturalHeight, IMAGE_MAX_UPSCALE);
        const drawW = Math.round(img.naturalWidth * ratio);
        const drawH = Math.round(img.naturalHeight * ratio);
        const drawX = PAD_X + Math.round((CONTENT_W - drawW) / 2);
        ctx.save();
        drawRoundedRect(ctx, drawX, y, drawW, drawH, 12);
        ctx.clip();
        ctx.drawImage(img, drawX, y, drawW, drawH);
        ctx.restore();
        y += drawH + 12;
      }
      if (block.text && y + 36 <= maxY) {
        ctx.fillStyle = theme.muted;
        ctx.font = `400 24px ${FONT_UI}`;
        ctx.textAlign = 'center';
        ctx.fillText(block.text.slice(0, 44), PAGE_W / 2, y);
        ctx.textAlign = 'left';
        y += 38;
      }
      y += 14;
    }
  }

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('canvas_png_failed'))), 'image/png');
  });
}
