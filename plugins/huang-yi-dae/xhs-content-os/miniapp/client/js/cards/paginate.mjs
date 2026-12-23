// 3:4 小红书图文卡片纯算法模块（无 DOM 依赖，浏览器与 Node 单元测试共用同一份实现）。
// 物理度量与装箱分页思路借鉴 xhs-ai-creator，并按本地 Markdown 案例直白实现。

export const PAGE_W = 1080;
export const PAGE_H = 1440;
export const PAD_X = 72;
export const HEAD_TOP = 56;
export const HEAD_H = 40;
export const HEAD_GAP = 30;
export const FOOT_GAP = 24;
export const FOOT_H = 46;
export const PAD_BOTTOM = 44;

export const CONTENT_W = PAGE_W - PAD_X * 2; // 936
export const CONTENT_H = PAGE_H - HEAD_TOP - HEAD_H - HEAD_GAP - FOOT_GAP - FOOT_H - PAD_BOTTOM; // 1200
export const PACK_H = CONTENT_H - 16; // 1184，留 16px 吸收测量小数误差与底距

export const MIN_FILL = 0.76;
export const XHS_MAX_IMAGES = 18;
export const COVER_OCCLUSION_RATIO = 0.15;
export const EXPORT_SCALE = 2; // 2160 x 2880

export const BODY_FONT_SIZE = 34;
export const BODY_LINE_HEIGHT = 1.62;
export const IMAGE_MAX_H = 620;
export const IMAGE_MAX_UPSCALE = 1.6;

const SHRINK_MAX = 0.22;
const SHRINK_MAX_OVERSIZED = 0.36;
const TOO_THIN = (MIN_FILL * CONTENT_H) / PACK_H;
const NEARLY_EMPTY = 0.5;
const REBALANCE_TARGET = 0.86;
const REBALANCE_CEILING = 0.96;
const GROW_SLACK = 2;

const ATTACHES_UP = new Set(['image', 'code', 'ul', 'ol', 'quote', 'callout']);

export function plainCardText(text) {
  return String(text || '')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, '$1')
    .trim();
}

// 将案例 article.md 解析为封面默认值 + 结构化卡片内容块，保留 sourceBlockIndex 方便定位回原稿。
export function parseMarkdownToCardModel(markdown, fallbackTitle = '', fallbackIntent = '', breakHints = {}) {
  const normalized = String(markdown || '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const rawBlocks = [];
  let current = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  for (const line of lines) {
    const openMatch = !inFence && line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (openMatch) {
      inFence = true;
      fenceChar = openMatch[1][0];
      fenceLen = openMatch[1].length;
      current.push(line);
      continue;
    }
    if (inFence) {
      current.push(line);
      if (new RegExp('^ {0,3}' + fenceChar + '{' + fenceLen + ',}\\s*$').test(line)) {
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
      }
      continue;
    }
    if (!line.trim()) {
      if (current.length) {
        rawBlocks.push(current.join('\n'));
        current = [];
      }
    } else {
      current.push(line);
    }
  }
  if (current.length) rawBlocks.push(current.join('\n'));

  let coverTitle = String(fallbackTitle || '').replace(/\s*·\s*文章$/, '').trim();
  let coverSubtitle = String(fallbackIntent || '').trim();
  const h2Titles = [];
  const blocks = [];
  let seq = 0;
  let consumedFirstH1 = false;

  const pushBlock = (block) => {
    const id = 'cb-' + seq++;
    const hint = breakHints[id] || block.breakHint || '';
    const finalBlock = { ...block, id };
    if (hint === 'break' || hint === 'join') finalBlock.breakHint = hint;
    else delete finalBlock.breakHint;
    blocks.push(finalBlock);
  };

  rawBlocks.forEach((raw, sourceBlockIndex) => {
    const trimmed = raw.trim();
    if (!trimmed) return;

    // 1. H1 标题默认作为封面标题，不重复印成正文第一块
    const h1 = trimmed.match(/^ {0,3}#\s+(.+?)\s*#*\s*$/);
    if (h1 && !consumedFirstH1) {
      consumedFirstH1 = true;
      coverTitle = plainCardText(h1[1]) || coverTitle;
      return;
    }

    // 2. 创作意图引导引用（新建案例默认第一行 `> 创作意图：...`）收作封面导语
    const intentQuote = trimmed.match(/^>\s*创作意图[:：]\s*(.+)$/);
    if (intentQuote && !blocks.length) {
      if (!coverSubtitle) coverSubtitle = plainCardText(intentQuote[1]);
      return;
    }

    // 3. 代码块
    const fence = trimmed.match(/^ {0,3}(`{3,}|~{3,})([^\n]*)\n([\s\S]*?)\n {0,3}\1\s*$/);
    if (fence) {
      pushBlock({
        kind: 'code',
        lang: fence[2].trim(),
        code: fence[3],
        sourceBlockIndex,
      });
      return;
    }

    // 4. 二级 / 三级标题
    const h2 = trimmed.match(/^ {0,3}##\s+(.+?)\s*#*\s*$/);
    if (h2) {
      const text = h2[1].trim();
      h2Titles.push(plainCardText(text));
      pushBlock({ kind: 'h2', text, section: plainCardText(text).slice(0, 8), sourceBlockIndex });
      return;
    }
    const h3 = trimmed.match(/^ {0,3}#{3,6}\s+(.+?)\s*#*\s*$/);
    if (h3) {
      pushBlock({ kind: 'h3', text: h3[1].trim(), sourceBlockIndex });
      return;
    }

    // 5. 独立图片行（或多张连续图片行拆分，便于分页独立测高）
    const blockLines = trimmed.split('\n');
    const allImages = blockLines.every((line) => /^!\[([^\]\n]*)\]\(([^)\s]+)\)$/.test(line.trim()));
    if (allImages) {
      for (const line of blockLines) {
        const img = line.trim().match(/^!\[([^\]\n]*)\]\(([^)\s]+)\)$/);
        if (img) {
          pushBlock({ kind: 'image', text: img[1].trim(), src: img[2].trim(), sourceBlockIndex });
        }
      }
      return;
    }

    // 6. 引用 / Callout 提示框
    if (blockLines.every((line) => /^ {0,3}>/.test(line))) {
      const inner = blockLines.map((line) => line.replace(/^ {0,3}>\s?/, '')).join('\n').trim();
      const alert = inner.match(/^\[!(TIP|NOTE|IMPORTANT|WARNING|CAUTION)\]\s*([\s\S]*)$/i);
      if (alert) {
        const tag = alert[1].toUpperCase();
        const tone = tag === 'WARNING' || tag === 'CAUTION' ? 'warn' : 'accent';
        const labelMap = { TIP: '实用提示', NOTE: '补充说明', IMPORTANT: '重点结论', WARNING: '注意边界', CAUTION: '风险提醒' };
        pushBlock({
          kind: 'callout',
          tone,
          label: labelMap[tag] || '重点提示',
          text: alert[2].trim(),
          sourceBlockIndex,
        });
      } else {
        pushBlock({ kind: 'quote', text: inner, sourceBlockIndex });
      }
      return;
    }

    // 7. 无序 / 有序列表
    if (blockLines.every((line) => /^\s*[-+*]\s+/.test(line))) {
      const items = blockLines.map((line) => line.replace(/^\s*[-+*]\s+/, '').trim()).filter(Boolean);
      if (items.length) pushBlock({ kind: 'ul', items, sourceBlockIndex });
      return;
    }
    if (blockLines.every((line) => /^\s*\d+[.)]\s+/.test(line))) {
      const items = blockLines.map((line) => line.replace(/^\s*\d+[.)]\s+/, '').trim()).filter(Boolean);
      if (items.length) pushBlock({ kind: 'ol', items, sourceBlockIndex });
      return;
    }

    // 8. 段落中夹带独立图片行时拆开，避免图片埋在文字段里无法单独测高和缩放
    let textBuf = [];
    const flushParagraph = () => {
      const joined = textBuf.join(' ').trim();
      if (joined) pushBlock({ kind: 'p', text: joined, sourceBlockIndex });
      textBuf = [];
    };
    for (const line of blockLines) {
      const img = line.trim().match(/^!\[([^\]\n]*)\]\(([^)\s]+)\)$/);
      if (img) {
        flushParagraph();
        pushBlock({ kind: 'image', text: img[1].trim(), src: img[2].trim(), sourceBlockIndex });
      } else {
        textBuf.push(line.trim());
      }
    }
    flushParagraph();
  });

  return {
    coverDefaults: {
      title: coverTitle || '未命名笔记',
      subtitle: coverSubtitle,
      topic: h2Titles[0] ? h2Titles[0].slice(0, 12) : '',
      points: h2Titles.slice(0, 6),
    },
    blocks,
  };
}

function netHeight(items) {
  if (!items.length) return 0;
  return items.reduce((sum, item) => sum + item.height, 0) - (items[items.length - 1]?.tail ?? 0);
}

function isHeading(block) {
  return block?.kind === 'h2' || block?.kind === 'h3';
}

function headingOnly(group) {
  return Boolean(group?.blocks?.length && group.blocks.every((block) => isHeading(block)));
}

function opensChapter(block) {
  return block?.kind === 'h2' && block.breakHint !== 'join';
}

function startsChapter(page) {
  return opensChapter(page?.[0]?.blocks?.[0]);
}

function isThin(page) {
  return netHeight(page) / PACK_H < TOO_THIN;
}

function hasImage(page) {
  return page.some((placed) => placed.blocks.some((block) => block.kind === 'image'));
}

// 切分不可拆分的原子组：标题带正文、说明段带紧跟的图片/列表/代码/引用
function buildGroups(blocks, m) {
  const groups = [];
  const open = (block, forceBreak = false, preferBreak = forceBreak) => {
    groups.push({
      blocks: [block],
      height: m.heights[block.id] ?? 0,
      tail: m.tails[block.id] ?? 0,
      forceBreak,
      preferBreak,
    });
  };
  const join = (group, block) => {
    group.blocks.push(block);
    group.height += m.heights[block.id] ?? 0;
    group.tail = m.tails[block.id] ?? 0;
  };

  for (const block of blocks) {
    const last = groups[groups.length - 1];
    const lastKind = last?.blocks[last.blocks.length - 1]?.kind;

    if (block.kind === 'h2') {
      open(block, opensChapter(block));
      continue;
    }

    const afterHeading = lastKind === 'h2' || lastKind === 'h3';
    if (block.breakHint === 'break' && block.kind !== 'image' && !afterHeading) {
      open(block, false, true);
      continue;
    }

    if (block.breakHint === 'join' && last) {
      join(last, block);
      continue;
    }

    if (block.kind === 'h3') {
      if (last && last.blocks.every((x) => isHeading(x))) join(last, block);
      else open(block, false, true);
      continue;
    }

    if (last && isHeading(last.blocks[0]) && last.blocks.length < 4 && !isHeading(block)) {
      join(last, block);
      continue;
    }

    if (last && afterHeading) {
      join(last, block);
      continue;
    }

    if (ATTACHES_UP.has(block.kind) && last && lastKind === 'p') {
      join(last, block);
      continue;
    }

    open(block);
  }
  return groups;
}

function shrinkPair(a, b, pictures, scales, limit) {
  const items = [...a, ...b];
  const pictureOf = (placed) =>
    placed.blocks.reduce((sum, x) => sum + (x.kind === 'image' ? (pictures[x.id] ?? 0) * (scales[x.id] ?? 1) : 0), 0);
  const imgH = items.reduce((sum, placed) => sum + pictureOf(placed), 0);
  const need = netHeight(items) - PACK_H;
  if (imgH <= 0 || need <= 0 || need / imgH > limit) return false;

  const k = 1 - need / imgH;
  for (const placed of items) {
    placed.height -= pictureOf(placed) * (1 - k);
    for (const x of placed.blocks) {
      if (x.kind === 'image') scales[x.id] = (scales[x.id] ?? 1) * k;
    }
  }
  return true;
}

function compactPages(pages, overflowPages, pictures, scales) {
  const out = [];
  const overflow = new Set();

  for (let i = 0; i < pages.length; i += 1) {
    const page = pages[i];
    const last = out[out.length - 1];
    const lastOverflow = last !== undefined && overflow.has(out.length - 1);
    const thisOverflow = overflowPages.has(i);
    const orphanOnMerge = last && last.length > 0 && headingOnly(page[0]) && page.length === 1;

    if (last && !lastOverflow && !thisOverflow && !orphanOnMerge) {
      const combined = netHeight([...last, ...page]);
      if (startsChapter(page)) {
        if (isThin(last) && isThin(page) && combined <= PACK_H) {
          last.push(...page);
          continue;
        }
      } else {
        if (combined <= PACK_H) {
          last.push(...page);
          continue;
        }
        const limit = hasImage(last) && hasImage(page) ? SHRINK_MAX : SHRINK_MAX_OVERSIZED;
        if (combined <= PACK_H * 1.1 && shrinkPair(last, page, pictures, scales, limit)) {
          last.push(...page);
          continue;
        }
      }
    }

    if (thisOverflow) overflow.add(out.length);
    out.push(page);
  }
  return { pages: out, overflow };
}

function rebalancePages(pages) {
  const ratio = (items) => netHeight(items) / PACK_H;
  const fits = (items) => ratio(items) <= REBALANCE_CEILING;

  for (let i = pages.length - 1; i >= 0; i -= 1) {
    const page = pages[i];
    if (ratio(page) >= TOO_THIN) continue;

    const prev = startsChapter(page) ? undefined : pages[i - 1];
    while (prev && prev.length > 1 && ratio(page) < REBALANCE_TARGET) {
      const last = prev[prev.length - 1];
      if (!fits([last, ...page])) break;
      if (ratio(page) >= NEARLY_EMPTY && ratio(prev.slice(0, -1)) < TOO_THIN) break;
      prev.pop();
      page.unshift(last);
    }

    const next = pages[i + 1];
    while (next && next.length > 1 && ratio(page) < TOO_THIN) {
      const first = next[0];
      if (headingOnly(first) || first.blocks[0]?.kind === 'h2' || !fits([...page, first])) break;
      if (ratio(next.slice(1)) < TOO_THIN) break;
      next.shift();
      page.push(first);
    }
  }
}

function liftTrailingHeadings(pages) {
  for (let i = 0; i < pages.length; i += 1) {
    const page = pages[i];
    while (page.length > 1 && headingOnly(page[page.length - 1])) {
      const last = page.pop();
      const next = pages[i + 1];
      if (next) next.unshift(last);
      else pages.push([last]);
    }
  }
}

function growImages(pages, overflow, m, scales) {
  pages.forEach((page, index) => {
    if (overflow.has(index)) return;
    let spare = PACK_H - netHeight(page) - GROW_SLACK;

    for (const placed of page) {
      for (const block of placed.blocks) {
        const picture = m.pictures?.[block.id];
        if (spare <= 0) return;
        if (block.kind !== 'image' || !picture) continue;
        const now = scales[block.id] ?? 1;
        const maxScale = Math.max(1, m.grows?.[block.id] ?? 1);
        const add = Math.min(spare, picture * (maxScale - now));
        if (add <= 0) continue;
        scales[block.id] = now + add / picture;
        placed.height += add;
        spare -= add;
      }
    }
  });
}

// 核心装箱分页：输入块列表与真实测量结果 { heights, tails, pictures, grows }
export function paginateBlocks(blocks, measurements) {
  if (!Array.isArray(blocks) || !blocks.length) return [];
  const m = {
    heights: measurements?.heights || {},
    tails: measurements?.tails || {},
    pictures: measurements?.pictures || {},
    grows: measurements?.grows || {},
  };

  const groups = buildGroups(blocks, m);
  const pages = [];
  const scales = {};
  const overflowPages = new Set();

  let current = [];
  let currentH = 0;
  let overflow = false;

  const flush = () => {
    if (!current.length) return;
    if (overflow) overflowPages.add(pages.length);
    pages.push(current);
    current = [];
    currentH = 0;
    overflow = false;
  };

  const place = (bs, height, tail) => {
    current.push({ blocks: bs, height, tail });
    currentH += height;
  };

  const shrinkToFit = (group, available, limit) => {
    const imgs = group.blocks.filter((b) => b.kind === 'image');
    const imgH = imgs.reduce((sum, b) => sum + (m.pictures[b.id] ?? 0), 0);
    const need = netHeight([group]) - available;
    if (imgH <= 0 || need / imgH > limit) return undefined;
    const k = 1 - need / imgH;
    imgs.forEach((b) => { scales[b.id] = k; });
    return group.height - need;
  };

  for (const group of groups) {
    const net = netHeight([group]);
    if (current.length) {
      const remain = PACK_H - currentH;
      const orphanHeading = headingOnly(group);
      const mustBreak = group.forceBreak || group.preferBreak || net > remain || orphanHeading;

      if (mustBreak && !group.forceBreak && !group.preferBreak && !orphanHeading && remain > PACK_H * 0.28) {
        const shrunk = shrinkToFit(group, remain, SHRINK_MAX);
        if (shrunk !== undefined) {
          place(group.blocks, shrunk, group.tail);
          continue;
        }
      }
      if (mustBreak) flush();
    }

    if (net > PACK_H) {
      const shrunk = shrinkToFit(group, PACK_H, SHRINK_MAX_OVERSIZED);
      if (shrunk !== undefined) {
        flush();
        place(group.blocks, shrunk, group.tail);
        flush();
        continue;
      }

      for (let i = 0; i < group.blocks.length; i += 1) {
        const block = group.blocks[i];
        const bh = m.heights[block.id] ?? 0;
        const bt = m.tails[block.id] ?? 0;
        const restH = group.blocks.slice(i).reduce((sum, x) => sum + (m.heights[x.id] ?? 0), 0);
        if (current.length && isHeading(block) && currentH + Math.min(restH, PACK_H) > PACK_H) flush();
        else if (current.length && currentH + bh - bt > PACK_H) flush();
        place([block], bh, bt);
        if (currentH - bt > PACK_H) {
          overflow = currentH - bt > CONTENT_H;
          flush();
        }
      }
      continue;
    }

    place(group.blocks, group.height, group.tail);
  }
  flush();

  let packed = compactPages(pages, overflowPages, m.pictures, scales);
  rebalancePages(packed.pages);
  liftTrailingHeadings(packed.pages);
  packed = compactPages(packed.pages, packed.overflow, m.pictures, scales);
  liftTrailingHeadings(packed.pages);
  growImages(packed.pages, packed.overflow, m, scales);

  let chapter = '';
  let chapterNo = 0;
  return packed.pages.map((placed, index) => {
    const pageBlocks = placed.flatMap((entry) => entry.blocks);
    const first = pageBlocks[0];
    const pageScales = {};
    for (const block of pageBlocks) {
      const s = scales[block.id];
      if (s !== undefined && Math.abs(s - 1) > 0.005) pageScales[block.id] = Number(s.toFixed(3));
    }

    const opens = first?.kind === 'h2';
    const section = (opens ? first.section || plainCardText(first.text).slice(0, 8) : '') || chapter || '';
    const pageChapter = opens ? chapterNo + 1 : chapterNo;
    for (const block of pageBlocks) {
      if (block.kind !== 'h2') continue;
      chapter = block.section || plainCardText(block.text).slice(0, 8) || chapter;
      chapterNo += 1;
    }

    return {
      index,
      blockIds: pageBlocks.map((b) => b.id),
      section,
      chapter: pageChapter > 0 ? pageChapter : undefined,
      continued: first?.kind !== 'h2' && first?.kind !== 'h3',
      fill: Number((netHeight(placed) / CONTENT_H).toFixed(3)),
      overflow: packed.overflow.has(index),
      imageScales: pageScales,
    };
  });
}

// 综合惩罚分（越小越好，0 表示完全健康）
export function layoutScore(report) {
  const thinDeficit = (report.thinPages || []).reduce(
    (sum, pageIndex) => sum + Math.max(0, MIN_FILL - (report.fills?.[pageIndex] ?? 0)),
    0,
  );
  return Number((
    (report.overflowPages?.length || 0) * 10 +
    (report.thinPages?.length || 0) * 2 +
    thinDeficit * 10 +
    (report.exceedsPlatformLimit ? 8 : 0) +
    (report.clippingIssues?.length || 0) * 10
  ).toFixed(2));
}

function thinAdviceForPage(page, byId) {
  const fillGoal = MIN_FILL + 0.08;
  const linePx = BODY_FONT_SIZE * BODY_LINE_HEIGHT;
  const charsPerLine = Math.floor(CONTENT_W / BODY_FONT_SIZE);
  const firstBlock = byId.get(page.blockIds[0]);

  if (page.overflow) {
    return `第 ${page.index + 2} 张内容超出单页高度，建议精简本页段落或将长代码块/列表拆到下一页。`;
  }
  if (page.fill >= MIN_FILL) return '';

  if (page.continued && page.chapter) {
    const spillLines = Math.max(1, Math.ceil((page.fill * CONTENT_H) / linePx));
    return `第 ${page.index + 2} 张是第 ${page.chapter} 章挤出来的续页（约 ${spillLines} 行），建议把上一页精简约 ${spillLines} 行收为一页，或补充本节细节写满。`;
  }
  const needLines = Math.max(1, Math.ceil(((fillGoal - page.fill) * CONTENT_H) / linePx));
  const needChars = needLines * charsPerLine;
  const mergeHint = firstBlock?.kind === 'h2' ? '，或点击「并入上一页」与上一页合并' : '';
  return `第 ${page.index + 2} 张填充率 ${Math.round(page.fill * 100)}% 偏空，还差约 ${needLines} 行（约 ${needChars} 字），可补充实操细节/配图${mergeHint}。`;
}

export function buildLayoutReport(pages, blocks, clippingIssues = []) {
  const byId = new Map((blocks || []).map((block) => [block.id, block]));
  const fills = pages.map((page) => Number(page.fill.toFixed(3)));
  const totalCards = pages.length + 1; // 封面算第 1 张
  const overflowPages = pages.filter((page) => page.overflow).map((page) => page.index);
  const thinPages = pages.filter((page) => !page.overflow && page.fill < MIN_FILL).map((page) => page.index);
  const avgFill = fills.length ? Number((fills.reduce((a, b) => a + b, 0) / fills.length).toFixed(3)) : 0;
  const exceedsPlatformLimit = totalCards > XHS_MAX_IMAGES;

  const adviceList = [];
  for (const page of pages) {
    const advice = thinAdviceForPage(page, byId);
    if (advice) {
      const firstBlock = byId.get(page.blockIds[0]);
      adviceList.push({
        pageIndex: page.index,
        cardNumber: page.index + 2,
        kind: page.overflow ? 'overflow' : 'thin',
        fill: page.fill,
        advice,
        firstBlockId: page.blockIds[0] || '',
        sourceBlockIndex: firstBlock ? firstBlock.sourceBlockIndex : -1,
      });
    }
  }

  const base = {
    totalCards,
    contentPages: pages.length,
    overflowPages,
    thinPages,
    avgFill,
    fills,
    exceedsPlatformLimit,
    clippingIssues: Array.isArray(clippingIssues) ? clippingIssues : [],
    adviceList,
  };
  const score = layoutScore(base);
  const healthy =
    overflowPages.length === 0 &&
    thinPages.length === 0 &&
    !exceedsPlatformLimit &&
    base.clippingIssues.length === 0;

  return { ...base, score, healthy };
}

// 生成给右栏 Copilot 的精修提示词（仅预填输入框，不自动发送）。
export function buildLayoutTodoPrompt(report, pages, blocks) {
  const byId = new Map((blocks || []).map((b) => [b.id, b]));
  const lines = [
    `当前 3:4 图文卡片真实测高体检：共 ${report.totalCards} 张（含封面），平均填充 ${Math.round(report.avgFill * 100)}%，综合扣分 ${report.score}。`,
  ];
  if (report.exceedsPlatformLimit) {
    lines.push(`- 超过小红书单帖 ${XHS_MAX_IMAGES} 张上限，需要合并或删减 ${report.totalCards - XHS_MAX_IMAGES} 页。`);
  }
  for (const item of report.adviceList || []) {
    const page = pages[item.pageIndex];
    const sample = page ? page.blockIds.slice(0, 2).map((id) => plainCardText(byId.get(id)?.text || byId.get(id)?.items?.[0] || id).slice(0, 24)).join(' / ') : '';
    lines.push(`- ${item.advice}${sample ? `（涉及：${sample}）` : ''}`);
  }
  for (const clip of report.clippingIssues || []) {
    lines.push(`- 裁切预警：${clip}`);
  }
  if (lines.length === 1) {
    lines.push('当前排版已全部达标，如需润色封面标题或金句可直接提出具体要求。');
  } else {
    lines.push('请先针对上面列出的 1–2 个最严重问题给出逐块改写建议（只用原素材里的事实，不要编造数据），我确认后再改稿。');
  }
  return lines.join('\n');
}
