export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

export function safeMarkdownUrl(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  // 先拒绝已经被 HTML 转义的引号/尖括号实体，防止在 renderMarkdownInline 里借实体绕过属性边界。
  if (/&(?:quot|#39|#x27|#34|#x22|lt|gt|#60|#62);/i.test(raw)) return '';
  const url = raw.replace(/&amp;/gi, '&');
  if (!url || /[\u0000-\u0020\u007f\\"'<>]/.test(url) || url.startsWith('//')) return '';
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return /^https?:\/\//i.test(url) ? url : '';
  return url;
}

export function renderMarkdownInline(text) {
  const tokens = [];
  let html = escapeHtml(text).replace(/`([^`\n]+)`/g, (_, code) => {
    const token = `\u0000${tokens.length}\u0000`;
    tokens.push(`<code>${code}</code>`);
    return token;
  });
  html = html.replace(/!\[([^\]\n]*)\]\(([^)\s]+)\)/g, (_, label, src) => {
    const url = safeMarkdownUrl(src);
    if (!url) return label;
    const token = '\u0000' + tokens.length + '\u0000';
    tokens.push('<img src="' + escapeHtml(url) + '" alt="' + label + '" loading="lazy">');
    return token;
  });
  html = html.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (_, label, href) => {
    const url = safeMarkdownUrl(href);
    if (!url) return label;
    const token = `\u0000${tokens.length}\u0000`;
    tokens.push(`<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${renderMarkdownInline(label)}</a>`);
    return token;
  });
  html = html
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_\n]+)__/g, '<strong>$1</strong>')
    .replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
    .replace(/_([^_\n]+)_/g, '<em>$1</em>');
  return html.replace(/\u0000(\d+)\u0000/g, (_, index) => tokens[Number(index)] || '');
}

export function markdownTableRow(line) {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
}

export function isMarkdownTable(lines, index) {
  return index + 1 < lines.length && lines[index].includes('|') && /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(lines[index + 1]);
}

export function isMarkdownBlockStart(lines, index) {
  const line = lines[index] || '';
  return /^\s*$/.test(line) || /^ {0,3}(```|~~~)/.test(line) || /^ {0,3}#{1,6}\s+/.test(line)
    || /^ {0,3}>/.test(line) || /^ {0,3}([-+*]|\d+[.)])\s+/.test(line)
    || /^ {0,3}((\*\s*){3,}|(-\s*){3,}|(_\s*){3,})$/.test(line) || isMarkdownTable(lines, index);
}

export function renderMarkdown(markdown) {
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n');
  const html = [];
  for (let index = 0; index < lines.length;) {
    const line = lines[index];
    if (!line.trim()) { index += 1; continue; }
    const fence = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fence) {
      const code = [];
      index += 1;
      while (index < lines.length && !new RegExp(`^ {0,3}${fence[1][0]}{${fence[1].length},}\\s*$`).test(lines[index])) code.push(lines[index++]);
      if (index < lines.length) index += 1;
      html.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`);
      continue;
    }
    const heading = line.match(/^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      const level = heading[1].length;
      html.push(`<h${level}>${renderMarkdownInline(heading[2])}</h${level}>`);
      index += 1;
      continue;
    }
    if (/^ {0,3}((\*\s*){3,}|(-\s*){3,}|(_\s*){3,})$/.test(line)) {
      html.push('<hr>');
      index += 1;
      continue;
    }
    if (/^ {0,3}>/.test(line)) {
      const quote = [];
      while (index < lines.length && /^ {0,3}>/.test(lines[index])) quote.push(lines[index++].replace(/^ {0,3}> ?/, ''));
      html.push(`<blockquote>${renderMarkdown(quote.join('\n'))}</blockquote>`);
      continue;
    }
    if (isMarkdownTable(lines, index)) {
      const headers = markdownTableRow(line);
      index += 2;
      const rows = [];
      while (index < lines.length && lines[index].includes('|') && lines[index].trim()) rows.push(markdownTableRow(lines[index++]));
      html.push(`<div class="table-wrap"><table><thead><tr>${headers.map((cell) => `<th>${renderMarkdownInline(cell)}</th>`).join('')}</tr></thead><tbody>${rows.map((row) => `<tr>${headers.map((_, cellIndex) => `<td>${renderMarkdownInline(row[cellIndex] || '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    const list = line.match(/^(\s*)([-+*]|\d+[.)])\s+(.+)$/);
    if (list) {
      const ordered = /^\d/.test(list[2]);
      const items = [];
      while (index < lines.length) {
        const entry = lines[index].match(/^(\s*)([-+*]|\d+[.)])\s+(.+)$/);
        if (!entry || /^\d/.test(entry[2]) !== ordered) break;
        const task = entry[3].match(/^\[([ xX])\]\s+([\s\S]+)$/);
        const content = renderMarkdownInline(task ? task[2] : entry[3]);
        const prefix = task ? `<input type="checkbox" disabled${task[1].toLowerCase() === 'x' ? ' checked' : ''}> ` : '';
        items.push(`<li${task ? ' class="task-list-item"' : ''}>${prefix}${content}</li>`);
        index += 1;
      }
      const tag = ordered ? 'ol' : 'ul';
      const className = items.some((item) => item.includes('task-list-item')) ? ' class="task-list"' : '';
      html.push(`<${tag}${className}>${items.join('')}</${tag}>`);
      continue;
    }
    const paragraph = [line];
    index += 1;
    while (index < lines.length && !isMarkdownBlockStart(lines, index)) paragraph.push(lines[index++]);
    html.push(`<p>${renderMarkdownInline(paragraph.join(' '))}</p>`);
  }
  return html.join('\n');
}
