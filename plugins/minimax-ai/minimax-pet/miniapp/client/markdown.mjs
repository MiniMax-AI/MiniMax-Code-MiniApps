// MiniMax Pet — render an Agent reply as DOM. Parsing is delegated to the vendored
// unified + remark parser; this module decides which nodes reach the page and how.
// Nothing here builds an HTML string: every node is created with createElement or
// createTextNode, so model output can never inject markup.
import { parseMarkdown } from './vendor/markdown.mjs';
import { t } from './i18n.mjs';

// A reply is at most a few thousand characters in practice. Keep a ceiling so one
// pathological response cannot stall the page, and bound the parse cache.
const MAX_SOURCE = 200_000;
const MAX_CACHE = 8;
const truncatedNote = () => `\n${t('markdown.truncated')}`;
const HEADING_LEVEL_BASE = 2;

const parses = new Map();
const flats = new Map();

// A reply can be 200k characters; keep a short identity for the DOM marker instead
// of copying the whole text into an attribute.
function sourceKey(text) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${text.length}:${(hash >>> 0).toString(36)}`;
}

function remember(map, key, value) {
  if (map.size >= MAX_CACHE) map.delete(map.keys().next().value);
  map.set(key, value);
  return value;
}

const OPEN_DELIVERY_TAG = /^\s*<deliver-assets>\s*$/iu;
const CLOSE_DELIVERY_TAG = /^\s*<\/deliver-assets>\s*$/iu;
const LEADING_DELIVERY_BLOCK = /^\s*(<deliver-assets>\s*[\s\S]*?<\/deliver-assets>)[ \t]*(?:\r?\n([\s\S]*))?$/iu;
const LITERAL_OPEN_HTML = /^<\s*(pre|code|textarea|script|style)\b/iu;
const LITERAL_CLOSE_HTML = /^<\s*\/\s*(pre|code|textarea|script|style)\s*>/iu;

// CommonMark parses `<deliver-assets>` right after a line of text (or on one line) as inline
// `html` children of that paragraph, and parses a block-level `<deliver-assets>` without a
// trailing blank line together with any immediately following lines in one `html` node.
// Code fences (including inside blockquotes/lists), inline code spans, HTML comments, `<pre>`
// containers, and backslash-escaped `\<deliver-assets>` stay untouched.
function splitDeliveryParagraph(paragraph) {
  const kids = paragraph.children;
  if (!Array.isArray(kids) || !kids.some((child) => child.type === 'html' && /deliver-assets/iu.test(child.value))) {
    return [paragraph];
  }
  const out = [];
  let buffer = [], literalDepth = 0;
  const flush = () => {
    if (!buffer.length) return;
    while (buffer[0]?.type === 'break') buffer.shift();
    while (buffer.at(-1)?.type === 'break') buffer.pop();
    const trimmed = buffer.map((node, index) => {
      if (node.type !== 'text') return node;
      let value = node.value;
      if (index === 0) value = value.replace(/^\n+/u, '');
      if (index === buffer.length - 1) value = value.replace(/\n+$/u, '');
      return { ...node, value };
    }).filter((node) => node.type !== 'text' || node.value.length > 0);
    if (trimmed.length) out.push({ type: 'paragraph', children: trimmed });
    buffer = [];
  };
  for (let index = 0; index < kids.length; index++) {
    const child = kids[index];
    if (child.type === 'html') {
      if (LITERAL_OPEN_HTML.test(child.value) && !LITERAL_CLOSE_HTML.test(child.value) && !/\/\s*>$/u.test(child.value)) {
        literalDepth++;
      } else if (LITERAL_CLOSE_HTML.test(child.value) && literalDepth > 0) {
        literalDepth--;
      } else if (literalDepth === 0 && deliveryItems(child.value).length) {
        flush();
        out.push({ type: 'html', value: child.value });
        continue;
      } else if (literalDepth === 0 && OPEN_DELIVERY_TAG.test(child.value)) {
        let close = -1;
        for (let cursor = index + 1; cursor < kids.length; cursor++) {
          const current = kids[cursor];
          if (current.type === 'html' && CLOSE_DELIVERY_TAG.test(current.value)) { close = cursor; break; }
          if (current.type !== 'html' && current.type !== 'break' && (current.type !== 'text' || current.value.trim())) break;
        }
        if (close !== -1) {
          const combined = kids.slice(index, close + 1).map((node) => node.type === 'break' ? '\n' : node.value).join('');
          if (deliveryItems(combined).length) {
            flush();
            out.push({ type: 'html', value: combined });
            index = close;
            continue;
          }
        }
      }
    }
    buffer.push(child);
  }
  flush();
  return out.length ? out : [paragraph];
}

function splitDeliveryHtmlBlock(node) {
  const value = typeof node.value === 'string' ? node.value : '';
  if (!/<deliver-assets>/iu.test(value) || deliveryItems(value).length) return [node];
  const leading = LEADING_DELIVERY_BLOCK.exec(value);
  if (!leading || !deliveryItems(leading[1]).length) return [node];
  const out = [{ type: 'html', value: leading[1] }];
  const rest = leading[2] ?? '';
  if (rest.trim()) out.push(...promoteDeliverAssets(parseMarkdown(rest)).children);
  return out;
}

function promoteDeliverAssets(parent) {
  if (!Array.isArray(parent?.children)) return parent;
  parent.children = parent.children.flatMap((child) => {
    if (child.type === 'paragraph') return splitDeliveryParagraph(child);
    if (child.type === 'html') return splitDeliveryHtmlBlock(child);
    promoteDeliverAssets(child);
    return [child];
  });
  return parent;
}

function tree(text) {
  const source = text.length > MAX_SOURCE ? text.slice(0, MAX_SOURCE) + truncatedNote() : text;
  const hit = parses.get(source);
  if (hit) return hit;
  let parsed;
  try {
    parsed = promoteDeliverAssets(parseMarkdown(source));
  } catch (error) {
    console.warn('[pet] markdown_parse_failed:', error?.message ?? error);
    parsed = { type: 'root', children: [{ type: 'paragraph', children: [{ type: 'text', value: source }] }] };
  }
  return remember(parses, source, parsed);
}

// ---------------------------------------------------------------------------
// Inline nodes
// ---------------------------------------------------------------------------

function inlineNode(doc, node) {
  switch (node.type) {
    case 'text':
      return doc.createTextNode(typeof node.value === 'string' ? node.value : '');
    case 'break':
      return doc.createElement('br');
    case 'inlineCode': {
      const code = doc.createElement('code');
      code.className = 'md-code-inline';
      code.textContent = typeof node.value === 'string' ? node.value : '';
      return code;
    }
    case 'inlineMath':
    case 'math': {
      const span = doc.createElement('span');
      span.className = 'md-formula';
      span.textContent = typeof node.value === 'string' ? node.value : '';
      return span;
    }
    case 'inlineHtml':
      // Inline HTML tags are dropped: their text stays, the tag never renders.
      return doc.createTextNode('');
    case 'html':
      // A single-line HTML block cannot be laid out as a block; keep it as text.
      return doc.createTextNode(typeof node.value === 'string' ? node.value : '');
    case 'image': {
      // Images are not fetched; the alt text keeps the meaning without a network
      // request. Rendering the URL would expose remote hosts to the reply.
      const span = doc.createElement('span');
      span.className = 'md-image';
      span.textContent = t('markdown.image', { alt: node.alt ? t('markdown.imageAlt', { alt: node.alt }) : '' });
      return span;
    }
    case 'link': {
      // The page cannot open external URLs; keep the label and show the target on hover.
      // Only sane web targets are exposed, so a reply cannot hang a javascript: URL on
      // a hover label where a reader might copy it.
      const span = doc.createElement('span');
      span.className = 'md-link';
      const url = typeof node.url === 'string' ? node.url : '';
      if (/^(?:https?:|mailto:)/iu.test(url)) span.title = url;
      else if (url) span.classList.add('md-link-blocked');
      appendInline(doc, span, node.children);
      return span;
    }
    case 'strong':
    case 'emphasis':
    case 'delete': {
      const tag = node.type === 'strong' ? 'strong' : node.type === 'emphasis' ? 'em' : 'del';
      const el = doc.createElement(tag);
      appendInline(doc, el, node.children);
      return el;
    }
    default: {
      const span = doc.createElement('span');
      appendInline(doc, span, node.children);
      return span;
    }
  }
}

function appendInline(doc, parent, children) {
  for (const child of Array.isArray(children) ? children : []) parent.append(inlineNode(doc, child));
}

// ---------------------------------------------------------------------------
// Block nodes
// ---------------------------------------------------------------------------

function deliveryItems(value) {
  const block = /^\s*<deliver-assets>\s*([\s\S]*?)<\/deliver-assets>\s*$/iu.exec(value);
  if (!block || /<\/?deliver-assets\b/iu.test(block[1])) return [];
  const items = [];
  for (const [, attributes] of block[1].matchAll(/<media\b((?:[^"'<>]|"[^"]*"|'[^']*')*)\/>/giu)) {
    const fields = new Map();
    for (const [, name, double, single] of attributes.matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)) {
      fields.set(name.toLowerCase(), double ?? single);
    }
    const path = fields.get('src') || '';
    const name = path.split(/[/\\]/u).at(-1) || '';
    const caption = (fields.get('caption') || '').trim();
    const image = fields.get('type')?.toLowerCase() === 'image' || /\.(?:png|jpe?g|webp|gif|svg)$/iu.test(path);
    items.push({ name, caption, image });
  }
  return items;
}

function imageLabel(caption) {
  return t('markdown.image', { alt: caption ? t('markdown.imageAlt', { alt: caption }) : '' });
}

// Deliverables live in the Host workspace. The pet never fetches or serves them;
// a card opens the conversation in the Host, where the deliverable is shown.
function renderDeliveries(doc, items, { sessionId, onOpenSession } = {}) {
  const group = doc.createElement('div');
  group.className = 'md-delivery';
  const clickable = Boolean(sessionId && typeof onOpenSession === 'function');
  for (const { name, caption, image } of items) {
    const title = caption || name || (image ? imageLabel('') : t('delivery.file'));
    const file = doc.createElement(clickable ? 'button' : 'div');
    file.className = 'md-delivery-file';
    if (clickable) {
      file.type = 'button';
      file.addEventListener('click', () => onOpenSession());
    }
    const label = doc.createElement('span');
    label.textContent = title;
    file.append(label);
    if (name && name !== title) {
      const filename = doc.createElement('small');
      filename.textContent = name;
      file.append(filename);
    }
    group.append(file);
  }
  return group;
}

function blockNode(doc, node, context) {
  switch (node.type) {
    case 'paragraph': {
      const p = doc.createElement('p');
      p.className = 'md-p';
      appendInline(doc, p, node.children);
      return p;
    }
    case 'heading': {
      // A reply sits inside a page that already owns its h1/h2, so keep the visual
      // levels without adding competing document headings.
      const div = doc.createElement('div');
      div.className = 'md-heading';
      div.dataset.depth = String(Math.min(Math.max(Number(node.depth) || 1, 1), 6));
      div.setAttribute('role', 'heading');
      div.setAttribute('aria-level', String(Math.min((Number(node.depth) || 1) + HEADING_LEVEL_BASE, 6)));
      appendInline(doc, div, node.children);
      return div;
    }
    case 'list': {
      const list = doc.createElement(node.ordered ? 'ol' : 'ul');
      list.className = 'md-list';
      if (node.ordered && Number.isInteger(node.start) && node.start !== 1) list.start = node.start;
      for (const item of Array.isArray(node.children) ? node.children : []) {
        if (item.type !== 'listItem') continue;
        const li = doc.createElement('li');
        li.className = 'md-li';
        if (item.checked === true || item.checked === false) {
          li.classList.add('md-task');
          li.dataset.checked = String(item.checked);
        }
        appendBlocks(doc, li, item.children, { tight: !item.spread, context });
        list.append(li);
      }
      return list;
    }
    case 'code': {
      const pre = doc.createElement('pre');
      pre.className = 'md-pre';
      const code = doc.createElement('code');
      if (typeof node.lang === 'string' && node.lang) pre.dataset.lang = node.lang;
      code.textContent = typeof node.value === 'string' ? node.value : '';
      pre.append(code);
      return pre;
    }
    case 'blockquote': {
      const quote = doc.createElement('blockquote');
      quote.className = 'md-quote';
      appendBlocks(doc, quote, node.children, { context });
      return quote;
    }
    case 'thematicBreak': {
      const rule = doc.createElement('hr');
      rule.className = 'md-rule';
      return rule;
    }
    case 'table': {
      const wrap = doc.createElement('div');
      wrap.className = 'md-table';
      // Wide tables scroll inside the card instead of widening the page.
      wrap.tabIndex = 0;
      wrap.setAttribute('role', 'region');
      wrap.setAttribute('aria-label', t('desk.tableAria'));
      const table = doc.createElement('table');
      const rows = Array.isArray(node.children) ? node.children : [];
      const align = Array.isArray(node.align) ? node.align : [];
      const header = rows.find((row) => row.type === 'tableRow');
      if (header) {
        const thead = doc.createElement('thead');
        thead.append(tableRow(doc, header, 'th', align));
        table.append(thead);
      }
      const body = rows.filter((row) => row.type === 'tableRow' && row !== header);
      if (body.length) {
        const tbody = doc.createElement('tbody');
        for (const row of body) tbody.append(tableRow(doc, row, 'td', align));
        table.append(tbody);
      }
      wrap.append(table);
      return wrap;
    }
    case 'html': {
      const items = deliveryItems(node.value);
      if (items.length) return renderDeliveries(doc, items, context);
      // Other HTML stays literal text.
      const p = doc.createElement('p');
      p.className = 'md-p md-raw';
      p.textContent = typeof node.value === 'string' ? node.value : '';
      return p;
    }
    case 'tableRow':
    case 'tableCell':
      // Only reachable through a table; a stray cell keeps its inline content.
      return textParagraph(doc, inlineText(node));
    default: {
      // Unknown block types (footnote definitions, definition lists, math blocks)
      // degrade to their text rather than disappearing.
      const container = doc.createElement('div');
      container.className = 'md-block';
      appendBlocks(doc, container, node.children, { context });
      if (!container.childNodes.length) container.textContent = inlineText(node);
      return container;
    }
  }
}

function textParagraph(doc, text) {
  const p = doc.createElement('p');
  p.className = 'md-p';
  p.textContent = text;
  return p;
}

function tableRow(doc, row, cellTag, align = []) {
  const tr = doc.createElement('tr');
  const cells = Array.isArray(row.children) ? row.children.filter((cell) => cell.type === 'tableCell') : [];
  for (const [index, cell] of cells.entries()) {
    const td = doc.createElement(cellTag);
    if (cellTag === 'th') td.scope = 'col';
    // remark-gfm records alignment once per column on the table, not on each cell.
    const column = align[index];
    if (column === 'left' || column === 'center' || column === 'right') td.dataset.align = column;
    appendInline(doc, td, cell.children);
    tr.append(td);
  }
  return tr;
}

function appendBlocks(doc, parent, children, { tight = false, context } = {}) {
  for (const child of Array.isArray(children) ? children : []) {
    if (!child || child.type === 'footnoteDefinition') continue;
    const node = blockNode(doc, child, context);
    // A list item that holds only paragraphs becomes plain inline content when the
    // list is tight, matching how markdown renders without paragraph spacing.
    if (tight && child.type === 'paragraph' && node.classList?.contains('md-p')) {
      const fragment = doc.createDocumentFragment();
      appendInline(doc, fragment, child.children);
      parent.append(fragment);
    } else if (node) {
      parent.append(node);
    }
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Renders markdown into `target`, replacing its content only when the text changed.
 * A reply that is still streaming changes on every poll, so the reader's scroll
 * position is captured and restored around the replace.
 */
export function renderMarkdown(target, text, context = {}) {
  const source = typeof text === 'string' ? text : '';
  // Whether deliverable cards are clickable is part of the rendered DOM.
  const key = `${context.sessionId || ''}:${typeof context.onOpenSession === 'function' ? 'open' : ''}:${sourceKey(source)}`;
  if (target.dataset.mdSource === key) return false;
  const doc = target.ownerDocument;
  const fragment = doc.createDocumentFragment();
  for (const child of tree(source).children) {
    if (!child || child.type === 'footnoteDefinition') continue;
    const node = blockNode(doc, child, context);
    if (node) fragment.append(node);
  }
  const keepTop = target.scrollTop;
  target.replaceChildren(fragment);
  if (keepTop > 0) target.scrollTop = keepTop;
  target.dataset.mdSource = key;
  target.classList.add('md');
  return true;
}

/** Drops the cached render so the next call repaints (used when the target is reused). */
export function resetMarkdown(target) {
  delete target.dataset.mdSource;
}

// ---------------------------------------------------------------------------
// Plain text, for the five-line previews
// ---------------------------------------------------------------------------

function inlineText(node) {
  switch (node.type) {
    case 'text':
    case 'inlineCode':
      return typeof node.value === 'string' ? node.value : '';
    case 'inlineMath':
    case 'math':
      return typeof node.value === 'string' ? `$${node.value}$` : '';
    case 'break':
      return ' ';
    case 'html':
    case 'inlineHtml':
      return typeof node.value === 'string' ? node.value : '';
    case 'image':
      return t('markdown.image', { alt: node.alt ? t('markdown.imageAlt', { alt: node.alt }) : '' });
    case 'link':
    case 'strong':
    case 'emphasis':
    case 'delete':
    default:
      return (Array.isArray(node.children) ? node.children : []).map(inlineText).join('');
  }
}

function blockText(node, depth = 0) {
  switch (node.type) {
    case 'paragraph':
    case 'heading':
      return inlineText(node);
    case 'code':
      return typeof node.value === 'string' ? node.value : '';
    case 'thematicBreak':
      return '—';
    case 'html': {
      const items = deliveryItems(node.value);
      return items.length ? items.map(({ image, caption, name }) => image
        ? imageLabel(caption || name) : caption || name || t('delivery.file')).join(' · ') : typeof node.value === 'string' ? node.value : '';
    }
    case 'list': {
      const items = Array.isArray(node.children) ? node.children : [];
      return items.map((item, index) => {
        const marker = item.checked === true ? '[x] ' : item.checked === false ? '[ ] '
          : node.ordered ? `${(Number.isInteger(node.start) ? node.start : 1) + index}. ` : '• ';
        // A nested list carries no depth of its own, so collect the item's blocks
        // here and indent every continuation line under the marker text.
        const body = (Array.isArray(item.children) ? item.children : []).map((child) => blockText(child, depth)).join('\n');
        const indent = `${'  '.repeat(depth)}${' '.repeat(marker.length)}`;
        const indented = body.split('\n').filter((line, lineIndex) => lineIndex === 0 || line).join(`\n${indent}`);
        return `${'  '.repeat(depth)}${marker}${indented}`;
      }).join('\n');
    }
    case 'table': {
      const rows = Array.isArray(node.children) ? node.children : [];
      return rows.map((row) => (Array.isArray(row.children) ? row.children : []).map((cell) => (Array.isArray(cell.children) ? cell.children : []).map(inlineText).join('')).join('\t')).join('\n');
    }
    case 'blockquote':
      return (Array.isArray(node.children) ? node.children : []).map((child) => blockText(child, depth)).join('\n');
    default:
      return (Array.isArray(node.children) ? node.children : []).map((child) => blockText(child, depth)).join('\n');
  }
}

/** Flattens markdown to text for previews, which only ever show a few lines. */
export function markdownToPlainText(text) {
  const source = typeof text === 'string' ? text : '';
  if (!source.trim()) return '';
  const hit = flats.get(source);
  if (hit !== undefined) return hit;
  const flat = tree(source).children
    .filter((child) => child && child.type !== 'footnoteDefinition')
    .map((child) => blockText(child))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return remember(flats, source, flat);
}
