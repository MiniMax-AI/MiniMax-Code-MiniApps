/** Limited README Markdown rendered as DOM nodes. */

const SAFE_PROTOCOL = /^https?:\/\//i;

function sanitizeUrl(raw: string): string {
  const value = String(raw || '').trim().replace(/^<|>$/g, '');
  if (!value) return '';
  if (!SAFE_PROTOCOL.test(value)) return '';
  if (/[\s"'<>]/.test(value)) return '';
  return value;
}

function appendInline(parent: HTMLElement, text: string) {
  const source = String(text || '');
  let index = 0;
  let buffer = '';

  const flush = () => {
    if (!buffer) return;
    parent.appendChild(document.createTextNode(buffer));
    buffer = '';
  };

  while (index < source.length) {
    const ch = source[index];

    if (ch === '`') {
      const end = source.indexOf('`', index + 1);
      if (end > index + 1) {
        flush();
        const code = document.createElement('code');
        code.className = 'md-inline-code';
        code.textContent = source.slice(index + 1, end);
        parent.appendChild(code);
        index = end + 1;
        continue;
      }
    }

    if (ch === '*' && source[index + 1] === '*') {
      const end = source.indexOf('**', index + 2);
      if (end > index + 2) {
        flush();
        const strong = document.createElement('strong');
        appendInline(strong, source.slice(index + 2, end));
        parent.appendChild(strong);
        index = end + 2;
        continue;
      }
    }

    if (ch === '_' && source[index + 1] === '_') {
      const end = source.indexOf('__', index + 2);
      if (end > index + 2) {
        flush();
        const strong = document.createElement('strong');
        appendInline(strong, source.slice(index + 2, end));
        parent.appendChild(strong);
        index = end + 2;
        continue;
      }
    }

    if (ch === '~' && source[index + 1] === '~') {
      const end = source.indexOf('~~', index + 2);
      if (end > index + 2) {
        flush();
        const strike = document.createElement('s');
        appendInline(strike, source.slice(index + 2, end));
        parent.appendChild(strike);
        index = end + 2;
        continue;
      }
    }

    if (ch === '*' || ch === '_') {
      const end = source.indexOf(ch, index + 1);
      const inner = end > index + 1 ? source.slice(index + 1, end) : '';
      const looksLikeEmphasis =
        end > index + 1 &&
        end - index < 160 &&
        inner.trim() === inner &&
        inner.length > 0 &&
        !inner.includes('\n');
      if (looksLikeEmphasis) {
        flush();
        const em = document.createElement('em');
        appendInline(em, inner);
        parent.appendChild(em);
        index = end + 1;
        continue;
      }
    }

    if (ch === '!' && source[index + 1] === '[') {
      const image = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/.exec(source.slice(index));
      if (image) {
        index += image[0].length;
        continue;
      }
    }

    if (ch === '[') {
      const link = /^\[([^\]\n]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/.exec(source.slice(index));
      if (link) {
        flush();
        const label = link[1] || link[2];
        const href = sanitizeUrl(link[2]);
        if (href) {
          const anchor = document.createElement('a');
          anchor.href = href;
          anchor.textContent = label;
          anchor.target = '_blank';
          anchor.rel = 'noreferrer noopener';
          parent.appendChild(anchor);
        } else {
          parent.appendChild(document.createTextNode(label));
        }
        index += link[0].length;
        continue;
      }
    }

    if (ch === '<') {
      const autolink = /^<((?:https?:\/\/)[^>\s]+)>/.exec(source.slice(index));
      if (autolink) {
        flush();
        const href = sanitizeUrl(autolink[1]);
        if (href) {
          const anchor = document.createElement('a');
          anchor.href = href;
          anchor.textContent = autolink[1];
          anchor.target = '_blank';
          anchor.rel = 'noreferrer noopener';
          parent.appendChild(anchor);
        } else {
          buffer += autolink[1];
        }
        index += autolink[0].length;
        continue;
      }
      const tag = /^<\/?[A-Za-z][^>]{0,300}>/.exec(source.slice(index));
      if (tag) {
        index += tag[0].length;
        continue;
      }
    }

    if (ch === '&') {
      const entity = /^&(#\d{1,7}|#x[0-9a-fA-F]{1,6}|[A-Za-z]{2,8});/.exec(source.slice(index));
      if (entity) {
        buffer += `&${entity[1]};`;
        index += entity[0].length;
        continue;
      }
    }

    if (ch === '\n') {
      flush();
      parent.appendChild(document.createElement('br'));
      index += 1;
      continue;
    }

    buffer += ch;
    index += 1;
  }

  flush();
}

function isTableDivider(line: string): boolean {
  const value = String(line || '').trim();
  if (!value || !value.includes('-')) return false;
  const cells = value.replace(/^\|/, '').replace(/\|$/, '').split('|');
  if (!cells.length) return false;
  return cells.every((cell) => /^\s*:?-{1,}:?\s*$/.test(cell));
}

function splitTableRow(line: string): string[] {
  const value = String(line || '')
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '');
  const cells = [];
  let current = '';
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === '\\' && value[i + 1] === '|') {
      current += '|';
      i += 1;
      continue;
    }
    if (ch === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function buildTable(lines: string[], start: number) {
  const header = splitTableRow(lines[start]);
  const dividers = splitTableRow(lines[start + 1]);
  const align = dividers.map((cell) => {
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    if (left) return 'left';
    return '';
  });

  const rows = [];
  let index = start + 2;
  while (index < lines.length) {
    const line = lines[index];
    const trimmed = line.trim();
    if (!trimmed || !trimmed.includes('|')) break;
    if (/^(#{1,6})\s/.test(trimmed)) break;
    rows.push(splitTableRow(trimmed));
    index += 1;
  }

  const tableNode = document.createElement('table');
  tableNode.className = 'md-table';

  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  header.forEach((cell, cellIndex) => {
    const th = document.createElement('th');
    if (align[cellIndex]) th.style.textAlign = align[cellIndex];
    appendInline(th, cell);
    headRow.appendChild(th);
  });
  thead.appendChild(headRow);
  tableNode.appendChild(thead);

  if (rows.length) {
    const tbody = document.createElement('tbody');
    for (const row of rows) {
      const tr = document.createElement('tr');
      for (let cellIndex = 0; cellIndex < header.length; cellIndex += 1) {
        const td = document.createElement('td');
        if (align[cellIndex]) td.style.textAlign = align[cellIndex];
        appendInline(td, row[cellIndex] || '');
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    tableNode.appendChild(tbody);
  }

  const wrapper = document.createElement('div');
  wrapper.className = 'md-table-wrap';
  wrapper.appendChild(tableNode);
  return { node: wrapper, next: index };
}

function buildList(lines: string[], start: number) {
  const items = [];
  let index = start;

  while (index < lines.length) {
    const line = lines[index];
    const match = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/.exec(line);
    if (match) {
      items.push({
        indent: match[1].replace(/\t/g, '    ').length,
        ordered: /\d/.test(match[2]),
        text: match[3],
      });
      index += 1;
      continue;
    }
    if (!line.trim()) {
      let next = index + 1;
      while (next < lines.length && !lines[next].trim()) next += 1;
      if (next < lines.length && /^(\s*)([-*+]|\d{1,9}[.)])\s+/.test(lines[next])) {
        index = next;
        continue;
      }
      break;
    }
    if (items.length && /^\s{2,}\S/.test(line)) {
      items[items.length - 1].text += ` ${line.trim()}`;
      index += 1;
      continue;
    }
    break;
  }

  const rootList = document.createElement(items[0]?.ordered ? 'ol' : 'ul');
  rootList.className = 'md-list';
  const stack = [{ indent: items.length ? items[0].indent : 0, list: rootList }];
  let lastItem: HTMLLIElement | null = null;

  for (const item of items) {
    while (stack.length > 1 && item.indent < stack[stack.length - 1].indent) stack.pop();
    const top = stack[stack.length - 1];
    if (item.indent > top.indent && lastItem) {
      const sublist = document.createElement(item.ordered ? 'ol' : 'ul');
      sublist.className = 'md-list';
      lastItem.appendChild(sublist);
      stack.push({ indent: item.indent, list: sublist });
    }
    const li = document.createElement('li');
    appendInline(li, item.text);
    stack[stack.length - 1].list.appendChild(li);
    lastItem = li;
  }

  return { node: rootList, next: index };
}

export function renderMarkdown(source: string): DocumentFragment {
  const fragment = document.createDocumentFragment();
  const text = String(source || '').replace(/\r\n?/g, '\n');
  if (!text.trim()) return fragment;

  const lines = text.split('\n');
  let index = 0;
  let paragraph: string[] = [];

  const flushParagraph = () => {
    if (!paragraph.length) return;
    const p = document.createElement('p');
    p.className = 'md-p';
    appendInline(p, paragraph.join('\n'));
    fragment.appendChild(p);
    paragraph = [];
  };

  while (index < lines.length) {
    const line = lines[index];
    const trimmed = line.trim();

    if (!trimmed) {
      flushParagraph();
      index += 1;
      continue;
    }

    const fence = /^\s{0,3}(`{3,}|~{3,})\s*([A-Za-z0-9+#._-]*)\s*$/.exec(line);
    if (fence) {
      flushParagraph();
      const marker = fence[1][0];
      const length = fence[1].length;
      const closePattern = new RegExp(`^\\s{0,3}${marker}{${length},}\\s*$`);
      const buffer = [];
      index += 1;
      while (index < lines.length) {
        if (closePattern.test(lines[index])) {
          index += 1;
          break;
        }
        buffer.push(lines[index]);
        index += 1;
      }
      const pre = document.createElement('pre');
      pre.className = 'md-pre';
      const code = document.createElement('code');
      code.textContent = buffer.join('\n');
      pre.appendChild(code);
      fragment.appendChild(pre);
      continue;
    }

    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(trimmed);
    if (heading) {
      flushParagraph();
      const level = Math.min(heading[1].length, 6);
      const node = document.createElement(`h${level}`);
      node.className = 'md-h';
      appendInline(node, heading[2]);
      fragment.appendChild(node);
      index += 1;
      continue;
    }

    if (/^([-*_])\s*(?:\1\s*){2,}$/.test(trimmed)) {
      flushParagraph();
      const hr = document.createElement('hr');
      hr.className = 'md-hr';
      fragment.appendChild(hr);
      index += 1;
      continue;
    }

    if (trimmed.includes('|') && index + 1 < lines.length && isTableDivider(lines[index + 1])) {
      flushParagraph();
      const table = buildTable(lines, index);
      fragment.appendChild(table.node);
      index = table.next;
      continue;
    }

    if (/^>\s?/.test(trimmed)) {
      flushParagraph();
      const buffer = [];
      while (index < lines.length && /^\s*>\s?/.test(lines[index])) {
        buffer.push(lines[index].replace(/^\s*>\s?/, ''));
        index += 1;
      }
      const quote = document.createElement('div');
      quote.className = 'md-quote';
      quote.appendChild(renderMarkdown(buffer.join('\n')));
      fragment.appendChild(quote);
      continue;
    }

    if (/^(\s*)([-*+]|\d{1,9}[.)])\s+/.test(line)) {
      flushParagraph();
      const list = buildList(lines, index);
      fragment.appendChild(list.node);
      index = list.next;
      continue;
    }

    paragraph.push(trimmed);
    index += 1;
  }

  flushParagraph();
  return fragment;
}

export function markdownNode(source: string, emptyText = ''): HTMLElement {
  if (!source.trim()) {
    const empty = document.createElement('p');
    empty.className = 'md-empty';
    empty.textContent = emptyText;
    return empty;
  }
  const container = document.createElement('div');
  container.className = 'markdown';
  container.appendChild(renderMarkdown(source));
  return container;
}
