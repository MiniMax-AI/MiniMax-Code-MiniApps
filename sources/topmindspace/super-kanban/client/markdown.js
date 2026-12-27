/* --------------------------- Markdown（精简） --------------------------- */

/** 行内标记：`code`、**加粗**、*强调* 与 http(s) 链接。只生成 React 节点，不拼接 HTML。 */
function renderInline(text, keyPrefix, links = true) {
  const nodes = [];
  const pattern = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\[[^\[\]\n]+\]\((https?:\/\/(?:[^\s()]|\([^\s()]*\))+)\))|(\*[^*\s](?:[^*\n]*[^*\s])?\*)/g;
  let last = 0;
  let index = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    const token = match[0];
    const key = `${keyPrefix}:${index++}`;
    if (match[1]) nodes.push(h("code", { key }, token.slice(1, -1)));
    else if (match[2]) nodes.push(h("strong", { key }, token.slice(2, -2)));
    else if (match[3] && !links) nodes.push(token);
    else if (match[3]) nodes.push(h("a", { key, href: match[4], target: "_blank", rel: "noopener noreferrer" }, token.slice(1, token.indexOf("](") )));
    else nodes.push(h("em", { key }, token.slice(1, -1)));
    last = match.index + token.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

const MD_FENCE = /^\s*```+\s*([\w+#.-]*)\s*$/;
const MD_HEADING = /^\s{0,3}(#{1,6})\s+(.*)$/;
const MD_QUOTE = /^\s{0,3}>\s?/;
const MD_LIST = /^(\s*)(?:([-*+])|(\d+)[.)])\s+(.*)$/;

// Only start a table once a matching separator row has arrived. Partial
// streamed lines and unsupported shapes remain readable as plain text.
function markdownCells(line) {
  if (!line?.includes("|")) return null;
  const value = line.trim();
  const cells = [];
  let cell = "";
  for (let i = value.startsWith("|") ? 1 : 0; i < value.length; i++) {
    if (value[i] === "\\" && value[i + 1] === "|") { cell += "|"; i++; }
    else if (value[i] === "|") {
      cells.push(cell.trim()); cell = "";
      if (cells.length > 32) return null;
    } else cell += value[i];
  }
  if (cell || !value.endsWith("|")) cells.push(cell.trim());
  return cells.length > 0 && cells.length <= 32 ? cells : null;
}

function markdownTable(lines, index) {
  if (!lines[index]?.includes("|") || !lines[index + 1]?.includes("-")) return null;
  const markers = markdownCells(lines[index + 1]);
  if (!markers?.every(cell => /^:?-+:?$/.test(cell))) return null;
  const header = markdownCells(lines[index]);
  if (header?.length !== markers.length) return null;
  const align = markers.map(cell => cell.endsWith(":") ? cell.startsWith(":") ? "center" : "right" : "left");
  return { type: "table", header, align, rows: [] };
}

/** 模型回答的块级渲染：代码块、标题、引用、列表和段落；流式输出中未闭合的代码块同样可读。 */
function markdownBlocks(source) {
  const lines = String(source || "").replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    const fence = line.match(MD_FENCE);
    if (fence) {
      const code = [];
      index += 1;
      while (index < lines.length && !/^\s*```+\s*$/.test(lines[index])) code.push(lines[index++]);
      index += 1;
      blocks.push({ type: "code", lang: fence[1], text: code.join("\n") });
    } else if (!line.trim()) {
      index += 1;
    } else if (MD_HEADING.test(line)) {
      const heading = line.match(MD_HEADING);
      blocks.push({ type: "heading", level: heading[1].length, text: heading[2] });
      index += 1;
    } else if (MD_QUOTE.test(line)) {
      const quote = [];
      while (index < lines.length && MD_QUOTE.test(lines[index])) quote.push(lines[index++].replace(MD_QUOTE, ""));
      blocks.push({ type: "quote", text: quote.join("\n") });
    } else if (MD_LIST.test(line)) {
      const items = [];
      while (index < lines.length) {
        const item = lines[index].match(MD_LIST);
        if (item) items.push({ marker: item[3] ? `${item[3]}.` : "•", depth: Math.min(3, Math.floor(item[1].length / 2)), text: item[4] });
        else if (items.length && /^\s{2,}\S/.test(lines[index]) && !MD_FENCE.test(lines[index])) items.at(-1).text += "\n" + lines[index].trim();
        else break;
        index += 1;
      }
      blocks.push({ type: "list", items });
    } else {
      const table = markdownTable(lines, index);
      if (table) {
        index += 2;
        while (index < lines.length) {
          const cells = markdownCells(lines[index]);
          if (!cells || cells.length > table.header.length) break;
          table.rows.push(cells);
          index++;
        }
        blocks.push(table);
        continue;
      }
      const paragraph = [];
      while (index < lines.length && lines[index].trim() && ![MD_FENCE, MD_HEADING, MD_QUOTE, MD_LIST].some((rule) => rule.test(lines[index]))) {
        if (paragraph.length && markdownTable(lines, index)) break;
        paragraph.push(lines[index++]);
      }
      blocks.push({ type: "paragraph", text: paragraph.join("\n") });
    }
  }
  return blocks;
}

function MarkdownLite({ text, onCopyCode, links = true }) {
  const inline = (line, key) => renderInline(line, key, links);
  return h("div", { className: "sk-md" }, markdownBlocks(text).map((block, key) => {
    if (block.type === "code") {
      return h("div", { key, className: "sk-md-code" },
        h("div", { className: "sk-md-code-head" }, h("span", null, block.lang || t("代码")),
          onCopyCode ? h("button", { type: "button", className: "sk-text", onClick: () => onCopyCode(block.text) }, t("复制代码")) : null),
        h("pre", { tabIndex: 0 }, h("code", null, block.text)));
    }
    if (block.type === "heading") {
      return h("p", { key, className: "sk-md-heading", role: "heading", "aria-level": Math.min(6, block.level + 3) }, inline(block.text, key));
    }
    if (block.type === "quote") return h("blockquote", { key }, inline(block.text, key));
    if (block.type === "table") {
      const row = (cells, index, header = false) => h("tr", { key: index }, block.align.map((textAlign, i) =>
        h(header ? "th" : "td", { key: i, scope: header ? "col" : undefined, style: { textAlign } },
          inline(cells[i] || "", `${key}:${index}:${i}`))));
      return h("div", { key, className: "sk-md-table", tabIndex: 0 },
        h("table", null, h("thead", null, row(block.header, "head", true)),
          h("tbody", null, block.rows.map((cells, index) => row(cells, index)))));
    }
    if (block.type === "list") {
      return h("ul", { key, className: "sk-md-list" }, block.items.map((item, index) =>
        h("li", { key: index, style: item.depth ? { marginInlineStart: item.depth * 16 } : undefined },
          h("span", { className: "sk-md-marker", "aria-hidden": "true" }, item.marker), h("span", null, inline(item.text, `${key}:${index}`)))));
    }
    return h("p", { key }, inline(block.text, key));
  }));
}
