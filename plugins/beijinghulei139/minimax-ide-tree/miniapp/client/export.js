/* MiniMax-ide-tree：Markdown 导出为 PDF / Word（.docx）
 * 纯浏览器端实现，不依赖第三方库：
 * - Word：生成最小 OOXML 文档并用 store 方式打包 ZIP（.docx）
 * - PDF：用 canvas 按 A4 排版并绘制页面，页面以 JPEG 图像嵌入 PDF
 */
(function (global) {
  'use strict';

  // ---------- 通用工具 ----------

  const CJK_RE = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef\u3000-\u303f]/;

  function escapeRegExp(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function decodeEntities(text) {
    return String(text)
      .replace(/&nbsp;/gi, ' ')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#0*39;|&apos;/gi, "'")
      .replace(/&#x0*27;/gi, "'")
      .replace(/&amp;/gi, '&');
  }

  function isCjkChar(ch) {
    return !!ch && CJK_RE.test(ch);
  }

  // ---------- Markdown 解析 ----------

  /**
   * 解析行内 Markdown（加粗、斜体、删除线、行内代码、链接、图片、HTML 标签剥离）。
   * @param {string} text 行内文本
   * @param {object} [base] 继承样式
   * @returns {Array<object>} 片段列表
   */
  function parseInline(text, base) {
    const baseStyle = base || {};
    const runs = [];
    if (!text) return runs;
    let buf = '';
    const flush = () => {
      if (!buf) return;
      runs.push({ ...baseStyle, text: decodeEntities(buf) });
      buf = '';
    };

    const findClosing = (from, marker) => {
      let pos = text.indexOf(marker, from);
      while (pos !== -1) {
        if (pos > from) return pos;
        pos = text.indexOf(marker, pos + marker.length);
      }
      return -1;
    };

    let i = 0;
    while (i < text.length) {
      const ch = text[i];

      // 反斜杠转义
      if (ch === '\\' && i + 1 < text.length && /[\\`*_{}\[\]()#+\-.!~|>]/.test(text[i + 1])) {
        buf += text[i + 1];
        i += 2;
        continue;
      }

      // 行内代码
      if (ch === '`') {
        let ticks = 1;
        while (text[i + ticks] === '`') ticks += 1;
        const fence = '`'.repeat(ticks);
        const close = text.indexOf(fence, i + ticks);
        if (close > i) {
          flush();
          let code = text.slice(i + ticks, close);
          if (code.length > 1 && code.startsWith(' ') && code.endsWith(' ') && code.trim()) {
            code = code.slice(1, -1);
          }
          runs.push({ ...baseStyle, text: code, code: true });
          i = close + ticks;
          continue;
        }
      }

      // 图片 ![alt](src)
      if (ch === '!' && text[i + 1] === '[') {
        const link = matchLinkAt(text, i + 1);
        if (link) {
          flush();
          const alt = link.label.replace(/\s+/g, ' ').trim() || '图片';
          /* 修改备注：2026-12-24，Mavis，补充 image 字段供 Markdown 预览渲染，导出仅读取 text/italic */
          runs.push({ ...baseStyle, text: `[图片：${alt}]`, italic: true, image: { src: link.href, alt } });
          i = link.end;
          continue;
        }
      }

      // 链接 [label](href)
      if (ch === '[') {
        const link = matchLinkAt(text, i);
        if (link) {
          flush();
          const children = parseInline(link.label, baseStyle);
          for (const child of children) {
            if (link.href) {
              /* 修改备注：2026-12-24，Mavis，补充 href 字段供 Markdown 预览渲染，导出仍只读取 link 布尔值 */
              child.link = true;
              if (!child.href) child.href = link.href;
            }
            runs.push(child);
          }
          if (/^https?:\/\//i.test(link.href) && link.label.trim() !== link.href.trim()) {
            /* 修改备注：2026-12-24，Mavis，外链后缀 run 标记 linkSuffix 供 Markdown 预览跳过，导出保持不变 */
            runs.push({ ...baseStyle, text: ` (${link.href})`, link: true, href: link.href, linkSuffix: true });
          }
          i = link.end;
          continue;
        }
      }

      // 自动链接 <https://...> 与内联 HTML 标签
      if (ch === '<') {
        const rest = text.slice(i);
        const auto = /^<((?:https?:\/\/|mailto:)[^>\s]+)>/.exec(rest);
        if (auto) {
          flush();
          /* 修改备注：2026-12-24，Mavis，自动链接补充 href 字段供 Markdown 预览渲染 */
          runs.push({ ...baseStyle, text: auto[1], link: true, href: auto[1] });
          i += auto[0].length;
          continue;
        }
        const tag = /^<\/?[A-Za-z][^>]*>/.exec(rest);
        if (tag) {
          i += tag[0].length;
          continue;
        }
      }

      // 删除线 ~~text~~
      if (ch === '~' && text[i + 1] === '~') {
        const close = findClosing(i + 2, '~~');
        if (close > i + 2) {
          flush();
          runs.push(...parseInline(text.slice(i + 2, close), { ...baseStyle, strike: true }));
          i = close + 2;
          continue;
        }
      }

      // 加粗 / 斜体
      if (ch === '*' || ch === '_') {
        const doubleMarker = ch + ch;
        if (text[i + 1] === ch) {
          const close = findClosing(i + 2, doubleMarker);
          if (close > i + 2) {
            flush();
            runs.push(...parseInline(text.slice(i + 2, close), { ...baseStyle, bold: true }));
            i = close + 2;
            continue;
          }
        } else {
          // 避免 snake_case 被误判为斜体
          const prevIsWord = i > 0 && /[A-Za-z0-9]/.test(text[i - 1]);
          if (!(ch === '_' && prevIsWord)) {
            const close = findClosing(i + 1, ch);
            if (close > i + 1) {
              flush();
              runs.push(...parseInline(text.slice(i + 1, close), { ...baseStyle, italic: true }));
              i = close + 1;
              continue;
            }
          }
        }
      }

      buf += ch;
      i += 1;
    }
    flush();
    return runs;
  }

  /**
   * 从 '[' 开始匹配 [label](href)。
   * @param {string} src 源文本
   * @param {number} start '[' 的下标
   * @returns {{label: string, href: string, end: number} | null} 匹配结果
   */
  function matchLinkAt(src, start) {
    let depth = 0;
    let i = start;
    for (; i < src.length; i += 1) {
      const c = src[i];
      if (c === '\\') {
        i += 1;
        continue;
      }
      if (c === '[') depth += 1;
      else if (c === ']') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    if (depth !== 0 || i >= src.length || src[i + 1] !== '(') return null;
    const label = src.slice(start + 1, i);
    let paren = 1;
    let k = i + 2;
    for (; k < src.length; k += 1) {
      const c = src[k];
      if (c === '\\') {
        k += 1;
        continue;
      }
      if (c === '(') paren += 1;
      else if (c === ')') {
        paren -= 1;
        if (paren === 0) break;
      }
    }
    if (paren !== 0 || k >= src.length) return null;
    let target = src.slice(i + 2, k).trim();
    const space = target.search(/\s/);
    if (space > 0) target = target.slice(0, space);
    if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1);
    return { label, href: target, end: k + 1 };
  }

  function splitTableRow(line) {
    let text = line.trim();
    if (text.startsWith('|')) text = text.slice(1);
    if (text.endsWith('|') && !text.endsWith('\\|')) text = text.slice(0, -1);
    const cells = [];
    let cur = '';
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (ch === '\\' && text[i + 1] === '|') {
        cur += '|';
        i += 1;
        continue;
      }
      if (ch === '|') {
        cells.push(cur.trim());
        cur = '';
        continue;
      }
      cur += ch;
    }
    cells.push(cur.trim());
    return cells;
  }

  function isTableSeparator(line) {
    if (!line || !line.includes('-')) return false;
    const cells = splitTableRow(line);
    if (cells.length === 0) return false;
    return cells.every((cell) => /^:?-{3,}:?$/.test(cell.trim()));
  }

  function joinParagraphLines(lines) {
    let out = '';
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      if (!out) {
        out = line;
        continue;
      }
      const last = out[out.length - 1];
      const first = line[0];
      const needSpace = !(isCjkChar(last) || isCjkChar(first)) && !/\s$/.test(out) && !/^\s/.test(line);
      out += (needSpace ? ' ' : '') + line;
    }
    return out;
  }

  /**
   * 解析块级 Markdown。
   * @param {string} source Markdown 文本
   * @returns {Array<object>} 块列表
   */
  function parseBlocks(source) {
    const normalized = String(source || '')
      .replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n');
    const lines = normalized.split('\n');
    const blocks = [];
    let i = 0;

    const startsBlock = (line, index) => {
      if (/^\s{0,3}(`{3,}|~{3,})/.test(line)) return true;
      if (/^ {0,3}#{1,6}\s+/.test(line)) return true;
      if (/^ {0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) return true;
      if (/^ {0,3}>/.test(line)) return true;
      if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) return true;
      if (line.includes('|') && index + 1 < lines.length && isTableSeparator(lines[index + 1])) return true;
      return false;
    };

    while (i < lines.length) {
      const line = lines[i];

      if (/^\s*$/.test(line)) {
        i += 1;
        continue;
      }

      // HTML 注释
      if (/^ {0,3}<!--/.test(line)) {
        while (i < lines.length && !/-->/.test(lines[i])) i += 1;
        i += 1;
        continue;
      }

      // 围栏代码块
      const fence = /^\s{0,3}(`{3,}|~{3,})\s*(.*)$/.exec(line);
      if (fence) {
        const marker = fence[1][0];
        const minLen = fence[1].length;
        const lang = (fence[2] || '').trim().split(/\s+/)[0] || '';
        i += 1;
        const codeLines = [];
        const closeRe = new RegExp(`^\\s{0,3}${escapeRegExp(marker)}{${minLen},}\\s*$`);
        while (i < lines.length) {
          if (closeRe.test(lines[i])) {
            i += 1;
            break;
          }
          codeLines.push(lines[i]);
          i += 1;
        }
        blocks.push({ type: 'code', lang, text: codeLines.join('\n') });
        continue;
      }

      // ATX 标题
      const heading = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
      if (heading) {
        blocks.push({ type: 'heading', level: heading[1].length, runs: parseInline(heading[2].trim()) });
        i += 1;
        continue;
      }

      // 分隔线
      if (/^ {0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
        blocks.push({ type: 'hr' });
        i += 1;
        continue;
      }

      // 表格
      if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
        const header = splitTableRow(line).map((cell) => parseInline(cell));
        const align = splitTableRow(lines[i + 1]).map((cell) => {
          const t = cell.trim();
          if (t.startsWith(':') && t.endsWith(':')) return 'center';
          if (t.endsWith(':')) return 'right';
          return 'left';
        });
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].trim() && lines[i].includes('|') && !/^\s{0,3}(`{3,}|~{3,})/.test(lines[i])) {
          const cells = splitTableRow(lines[i]).map((cell) => parseInline(cell));
          while (cells.length < header.length) cells.push([]);
          if (cells.length > header.length) cells.length = header.length;
          rows.push(cells);
          i += 1;
        }
        blocks.push({ type: 'table', header, align, rows });
        continue;
      }

      // 引用块
      if (/^ {0,3}>/.test(line)) {
        const quoteLines = [];
        while (i < lines.length) {
          if (/^ {0,3}>/.test(lines[i])) {
            quoteLines.push(lines[i].replace(/^ {0,3}>\s?/, ''));
            i += 1;
          } else if (/^\s*$/.test(lines[i]) && i + 1 < lines.length && /^ {0,3}>/.test(lines[i + 1])) {
            quoteLines.push('');
            i += 1;
          } else break;
        }
        blocks.push({ type: 'quote', blocks: parseBlocks(quoteLines.join('\n')) });
        continue;
      }

      // 列表
      const listMatch = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
      if (listMatch) {
        const items = [];
        const baseIndent = listMatch[1].replace(/\t/g, '    ').length;
        let lastItem = null;
        while (i < lines.length) {
          const m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]);
          if (m) {
            const indent = m[1].replace(/\t/g, '    ').length;
            const marker = m[2];
            let content = m[3];
            let checked = null;
            const task = /^\[([ xX])\]\s+(.*)$/.exec(content);
            if (task) {
              checked = task[1].toLowerCase() === 'x';
              content = task[2];
            }
            const depth = indent > baseIndent ? Math.max(1, Math.round((indent - baseIndent) / 2)) : 0;
            lastItem = {
              depth,
              ordered: /^\d/.test(marker),
              number: parseInt(marker, 10) || 1,
              checked,
              lines: [content],
            };
            items.push(lastItem);
            i += 1;
            continue;
          }
          // 列表项的缩进续行
          if (lastItem && lines[i].trim() && /^\s+\S/.test(lines[i]) && !startsBlock(lines[i], i)) {
            lastItem.lines.push(lines[i].trim());
            i += 1;
            continue;
          }
          break;
        }
        for (const item of items) item.runs = parseInline(item.lines.join(' '));
        blocks.push({ type: 'list', items });
        continue;
      }

      // Setext 标题
      if (i + 1 < lines.length && /^ {0,3}(=+|-+)\s*$/.test(lines[i + 1])) {
        const level = lines[i + 1].trim()[0] === '=' ? 1 : 2;
        blocks.push({ type: 'heading', level, runs: parseInline(line.trim()) });
        i += 2;
        continue;
      }

      // 普通段落
      const paraLines = [line];
      i += 1;
      while (i < lines.length && lines[i].trim() && !startsBlock(lines[i], i)) {
        // 下一行是 setext 下划线时结束段落并作为标题
        if (/^ {0,3}(=+|-+)\s*$/.test(lines[i]) && paraLines.length >= 1) break;
        paraLines.push(lines[i]);
        i += 1;
      }
      blocks.push({ type: 'paragraph', runs: parseInline(joinParagraphLines(paraLines)) });
    }
    return blocks;
  }

  function parseMarkdown(source) {
    return parseBlocks(source);
  }

  // ---------- ZIP 打包（store 方式） ----------

  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i += 1) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function concatBytes(parts) {
    let total = 0;
    for (const part of parts) total += part.length;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) {
      out.set(part, offset);
      offset += part.length;
    }
    return out;
  }

  /**
   * 构建无压缩 ZIP 字节。
   * @param {Array<{name: string, data: Uint8Array}>} files 文件列表
   * @returns {Uint8Array} ZIP 字节
   */
  function makeZip(files) {
    const encoder = new TextEncoder();
    const now = new Date();
    const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2);
    const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    const chunks = [];
    const central = [];
    let offset = 0;

    for (const file of files) {
      const nameBytes = encoder.encode(file.name);
      const data = file.data;
      const crc = crc32(data);
      const local = new Uint8Array(30 + nameBytes.length);
      const view = new DataView(local.buffer);
      view.setUint32(0, 0x04034b50, true);
      view.setUint16(4, 20, true);
      view.setUint16(6, 0x0800, true);
      view.setUint16(8, 0, true);
      view.setUint16(10, dosTime, true);
      view.setUint16(12, dosDate, true);
      view.setUint32(14, crc, true);
      view.setUint32(18, data.length, true);
      view.setUint32(22, data.length, true);
      view.setUint16(26, nameBytes.length, true);
      view.setUint16(28, 0, true);
      local.set(nameBytes, 30);
      chunks.push(local, data);
      central.push({ nameBytes, crc, size: data.length, offset });
      offset += local.length + data.length;
    }

    const centralChunks = [];
    let centralSize = 0;
    for (const entry of central) {
      const header = new Uint8Array(46 + entry.nameBytes.length);
      const view = new DataView(header.buffer);
      view.setUint32(0, 0x02014b50, true);
      view.setUint16(4, 20, true);
      view.setUint16(6, 20, true);
      view.setUint16(8, 0x0800, true);
      view.setUint16(10, 0, true);
      view.setUint16(12, dosTime, true);
      view.setUint16(14, dosDate, true);
      view.setUint32(16, entry.crc, true);
      view.setUint32(20, entry.size, true);
      view.setUint32(24, entry.size, true);
      view.setUint16(28, entry.nameBytes.length, true);
      view.setUint16(30, 0, true);
      view.setUint16(32, 0, true);
      view.setUint16(34, 0, true);
      view.setUint16(36, 0, true);
      view.setUint32(38, 0, true);
      view.setUint32(42, entry.offset, true);
      header.set(entry.nameBytes, 46);
      centralChunks.push(header);
      centralSize += header.length;
    }

    const end = new Uint8Array(22);
    const endView = new DataView(end.buffer);
    endView.setUint32(0, 0x06054b50, true);
    endView.setUint16(4, 0, true);
    endView.setUint16(6, 0, true);
    endView.setUint16(8, central.length, true);
    endView.setUint16(10, central.length, true);
    endView.setUint32(12, centralSize, true);
    endView.setUint32(16, offset, true);
    endView.setUint16(20, 0, true);

    return concatBytes([...chunks, ...centralChunks, end]);
  }

  // ---------- DOCX 生成 ----------

  function xmlEscape(text) {
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  const DOCX_HEADING_SIZES = [44, 32, 27, 24, 22, 21];
  const DOCX_BASE_FONT = 'Microsoft YaHei';
  const DOCX_MONO_FONT = 'Consolas';

  function docxRunProps(run, opts) {
    const o = opts || {};
    const props = [];
    const code = !!run.code;
    if (code) {
      props.push(
        `<w:rFonts w:ascii="${DOCX_MONO_FONT}" w:hAnsi="${DOCX_MONO_FONT}" w:eastAsia="${DOCX_BASE_FONT}" w:cs="${DOCX_MONO_FONT}"/>`,
      );
    }
    if (run.bold || o.bold) props.push('<w:b/><w:bCs/>');
    if (run.italic || o.italic) props.push('<w:i/><w:iCs/>');
    if (run.strike) props.push('<w:strike/>');
    let color = null;
    if (run.link) color = '0969DA';
    else if (code) color = '24292F';
    else if (o.color) color = o.color;
    if (color) props.push(`<w:color w:val="${color}"/>`);
    const size = o.size || (code ? 20 : null);
    if (size) props.push(`<w:sz w:val="${size}"/><w:szCs w:val="${size}"/>`);
    if (run.link) props.push('<w:u w:val="single"/>');
    if (code) props.push('<w:shd w:val="clear" w:color="auto" w:fill="F2F3F5"/>');
    return props.length ? `<w:rPr>${props.join('')}</w:rPr>` : '';
  }

  function docxRun(run, opts) {
    const text = String(run.text || '').replace(/\t/g, '    ');
    return `<w:r>${docxRunProps(run, opts)}<w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r>`;
  }

  function docxRuns(runs, opts) {
    return (runs || []).map((run) => docxRun(run, opts)).join('');
  }

  function docxParagraph(runs, pPr, opts) {
    const props = pPr ? `<w:pPr>${pPr}</w:pPr>` : '';
    return `<w:p>${props}${docxRuns(runs, opts)}</w:p>`;
  }

  /**
   * 构造引用块段落的左边框（需位于 spacing 之前）。
   * @param {number} depth 引用嵌套层数
   * @returns {string} WordprocessingML 片段
   */
  function docxQuoteBorder(depth) {
    return depth
      ? '<w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="D0D7DE"/></w:pBdr>'
      : '';
  }

  /**
   * 构造引用块段落的左缩进（需位于 spacing 之后）。
   * @param {number} depth 引用嵌套层数
   * @param {number} [baseIndent] 额外左缩进（twips）
   * @returns {string} WordprocessingML 片段
   */
  function docxQuoteIndent(depth, baseIndent) {
    if (!depth && !baseIndent) return '';
    return `<w:ind w:left="${(baseIndent || 0) + depth * 360}"/>`;
  }

  function docxSpacing(before, after, line, lineRule) {
    return `<w:spacing w:before="${before}" w:after="${after}" w:line="${line}" w:lineRule="${lineRule || 'auto'}"/>`;
  }

  function docxTable(block, opts) {
    const o = opts || {};
    const cols = Math.max(block.header.length, ...block.rows.map((row) => row.length), 1);
    const totalWidth = 9026;
    const weights = [];
    for (let c = 0; c < cols; c += 1) {
      let maxLen = 4;
      const measure = (runs) => {
        let len = 0;
        for (const run of runs || []) for (const ch of String(run.text || '')) len += isCjkChar(ch) ? 2 : 1;
        return len;
      };
      maxLen = Math.max(maxLen, measure(block.header[c]));
      for (const row of block.rows) maxLen = Math.max(maxLen, measure(row[c]));
      weights.push(Math.min(36, Math.max(6, maxLen)));
    }
    const weightSum = weights.reduce((a, b) => a + b, 0);
    const widths = weights.map((w) => Math.max(900, Math.floor((totalWidth * w) / weightSum)));
    const widthSum = widths.reduce((a, b) => a + b, 0);
    if (widthSum > 0) {
      let diff = totalWidth - widthSum;
      widths[widths.length - 1] += diff;
    }

    const cellParaProps =
      docxSpacing(0, 0, 260, 'auto') + `<w:ind w:firstLine="0" w:firstLineChars="0"/>`;
    const border = 'w:val="single" w:sz="4" w:space="0" w:color="D0D7DE"';
    let xml = '<w:tbl><w:tblPr>';
    xml += `<w:tblW w:w="${totalWidth}" w:type="dxa"/>`;
    xml += `<w:tblBorders><w:top ${border}/><w:left ${border}/><w:bottom ${border}/><w:right ${border}/><w:insideH ${border}/><w:insideV ${border}/></w:tblBorders>`;
    xml += '<w:tblLayout w:type="fixed"/>';
    xml += '<w:tblCellMar><w:top w:w="40" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="40" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar>';
    xml += '</w:tblPr><w:tblGrid>';
    for (const width of widths) xml += `<w:gridCol w:w="${width}"/>`;
    xml += '</w:tblGrid>';

    const alignToJc = (align) => (align === 'center' ? 'center' : align === 'right' ? 'right' : 'left');
    const cellXml = (runs, col, isHeader, align) => {
      let cellPr = `<w:tcW w:w="${widths[col]}" w:type="dxa"/>`;
      if (isHeader) cellPr += '<w:shd w:val="clear" w:color="auto" w:fill="F6F8FA"/>';
      const pPr = `${cellParaProps}<w:jc w:val="${alignToJc(align)}"/>`;
      return `<w:tc><w:tcPr>${cellPr}</w:tcPr>${docxParagraph(runs, pPr, { bold: isHeader, size: 20, color: o.color })}</w:tc>`;
    };

    xml += '<w:tr><w:trPr><w:tblHeader/></w:trPr>';
    for (let c = 0; c < cols; c += 1) {
      xml += cellXml(block.header[c] || [], c, true, block.align[c] || 'left');
    }
    xml += '</w:tr>';
    for (const row of block.rows) {
      xml += '<w:tr>';
      for (let c = 0; c < cols; c += 1) {
        xml += cellXml(row[c] || [], c, false, block.align[c] || 'left');
      }
      xml += '</w:tr>';
    }
    xml += '</w:tbl>';
    return xml + docxParagraph([], docxSpacing(0, 120, 240, 'auto'));
  }

  /**
   * 将解析后的块渲染为 WordprocessingML 片段。
   * @param {Array<object>} blocks 块列表
   * @param {object} [opts] 样式选项
   * @returns {string} WordprocessingML
   */
  function blocksToDocx(blocks, opts) {
    const o = opts || {};
    const baseOpts = { color: o.color, size: o.size };
    let xml = '';
    for (const block of blocks) {
      if (block.type === 'heading') {
        const level = Math.min(6, Math.max(1, block.level));
        const size = DOCX_HEADING_SIZES[level - 1];
        const before = level === 1 ? 240 : level === 2 ? 280 : 200;
        const after = level <= 2 ? 140 : 100;
        xml += docxParagraph(
          block.runs,
          `<w:keepNext/>${docxQuoteBorder(o.quoteDepth)}${docxSpacing(before, after, 300, 'auto')}${docxQuoteIndent(o.quoteDepth, 0)}`,
          { bold: true, size, color: '1F2328' },
        );
      } else if (block.type === 'paragraph') {
        xml += docxParagraph(
          block.runs,
          `${docxQuoteBorder(o.quoteDepth)}${docxSpacing(0, 140, 360, 'auto')}${docxQuoteIndent(o.quoteDepth, 0)}`,
          baseOpts,
        );
      } else if (block.type === 'code') {
        const lines = block.text.replace(/\t/g, '    ').split('\n');
        const runsXml = lines
          .map(
            (line) =>
              `<w:r>${docxRunProps({ code: true }, { color: baseOpts.color })}<w:t xml:space="preserve">${xmlEscape(line)}</w:t></w:r>`,
          )
          .join('<w:r><w:br/></w:r>');
        const leftIndent = 200 + (o.quoteDepth || 0) * 360;
        const pPr =
          `<w:pBdr><w:top w:val="single" w:sz="4" w:space="6" w:color="D0D7DE"/><w:left w:val="single" w:sz="4" w:space="6" w:color="D0D7DE"/><w:bottom w:val="single" w:sz="4" w:space="6" w:color="D0D7DE"/><w:right w:val="single" w:sz="4" w:space="6" w:color="D0D7DE"/></w:pBdr>` +
          '<w:shd w:val="clear" w:color="auto" w:fill="F6F8FA"/>' +
          docxSpacing(60, 160, 260, 'auto') +
          `<w:ind w:left="${leftIndent}" w:right="120"/>`;
        xml += `<w:p><w:pPr>${pPr}</w:pPr>${runsXml || ''}</w:p>`;
      } else if (block.type === 'quote') {
        /* 修改备注：2026-12-19 15:05，Mavis，引用块递归渲染并叠加左边框与缩进 */
        xml += blocksToDocx(block.blocks, {
          ...baseOpts,
          color: '57606A',
          quoteDepth: (o.quoteDepth || 0) + 1,
        });
      } else if (block.type === 'list') {
        const quoteDepth = o.quoteDepth || 0;
        for (const item of block.items) {
          const indent = 360 + item.depth * 360 + quoteDepth * 360;
          let prefix;
          if (item.checked !== null) prefix = item.checked ? '☑ ' : '☐ ';
          else if (item.ordered) prefix = `${item.number}. `;
          else prefix = item.depth === 0 ? '• ' : '◦ ';
          const border = quoteDepth
            ? '<w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="D0D7DE"/></w:pBdr>'
            : '';
          const pPr = `${border}${docxSpacing(0, 60, 340, 'auto')}<w:ind w:left="${indent}" w:hanging="240"/>`;
          xml += `<w:p><w:pPr>${pPr}</w:pPr>${docxRun({ text: prefix }, { color: baseOpts.color })}${docxRuns(
            item.runs,
            baseOpts,
          )}</w:p>`;
        }
        xml += docxParagraph([], docxSpacing(0, 80, 240, 'auto'));
      } else if (block.type === 'table') {
        xml += docxTable(block, baseOpts);
      } else if (block.type === 'hr') {
        xml +=
          '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="D0D7DE"/></w:pBdr>' +
          `${docxSpacing(120, 160, 240, 'auto')}</w:pPr></w:p>`;
      }
    }
    return xml;
  }

  /**
   * 生成 .docx 文档字节。
   * @param {string} markdown Markdown 文本
   * @returns {Uint8Array} docx 文件字节
   */
  function buildDocxBytes(markdown) {
    const blocks = parseBlocks(markdown);
    const encoder = new TextEncoder();
    const bodyXml = blocksToDocx(blocks) || docxParagraph([], docxSpacing(0, 0, 240, 'auto'));

    const contentTypes =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
      '</Types>';

    const rootRels =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '</Relationships>';

    const documentRels =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '</Relationships>';

    const styles =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:docDefaults><w:rPrDefault><w:rPr>' +
      `<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="${DOCX_BASE_FONT}" w:cs="Calibri"/>` +
      '<w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US" w:eastAsia="zh-CN"/>' +
      '</w:rPr></w:rPrDefault>' +
      '<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="360" w:lineRule="auto"/></w:pPr></w:pPrDefault>' +
      '</w:docDefaults>' +
      '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>' +
      '</w:styles>';

    const documentXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:body>' +
      bodyXml +
      '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>' +
      '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>' +
      '</w:sectPr></w:body></w:document>';

    return makeZip([
      { name: '[Content_Types].xml', data: encoder.encode(contentTypes) },
      { name: '_rels/.rels', data: encoder.encode(rootRels) },
      { name: 'word/document.xml', data: encoder.encode(documentXml) },
      { name: 'word/styles.xml', data: encoder.encode(styles) },
      { name: 'word/_rels/document.xml.rels', data: encoder.encode(documentRels) },
    ]);
  }

  function createDocxBlob(markdown) {
    const bytes = buildDocxBytes(markdown);
    return new Blob([bytes], {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
  }

  // ---------- PDF 生成（canvas 排版 + JPEG 页面） ----------

  const PDF_PAGE_W_PT = 595.28;
  const PDF_PAGE_H_PT = 841.89;
  const PDF_DPI_SCALE = 2; // 144 DPI
  const PDF_PAGE_W = Math.round(PDF_PAGE_W_PT * PDF_DPI_SCALE);
  const PDF_PAGE_H = Math.round(PDF_PAGE_H_PT * PDF_DPI_SCALE);
  const PDF_MARGIN_X = Math.round(56 * PDF_DPI_SCALE);
  const PDF_MARGIN_TOP = Math.round(56 * PDF_DPI_SCALE);
  const PDF_MARGIN_BOTTOM = Math.round(56 * PDF_DPI_SCALE);
  const PDF_FONT_BODY =
    '"PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", "Hiragino Sans GB", "Helvetica Neue", Arial, sans-serif';
  const PDF_FONT_MONO = 'Menlo, Consolas, "Courier New", monospace';
  const PDF_COLORS = {
    text: '#1f2328',
    muted: '#59636e',
    link: '#0969da',
    codeText: '#24292f',
    codeBg: '#f6f8fa',
    codeBorder: '#d0d7de',
    quoteBar: '#d0d7de',
    tableBorder: '#d0d7de',
    tableHeaderBg: '#f6f8fa',
    hr: '#d0d7de',
  };
  const PDF_BASE_SIZE = 24;
  const PDF_CODE_SIZE = 20;

  function pdfFont(size, opts) {
    const o = opts || {};
    const parts = [];
    if (o.italic) parts.push('italic');
    if (o.bold) parts.push('700');
    parts.push(`${Math.round(size)}px`);
    parts.push(o.code ? PDF_FONT_MONO : PDF_FONT_BODY);
    return parts.join(' ');
  }

  /**
   * 将行内片段按宽度折行为行，每行包含带坐标的绘制片段。
   * @param {CanvasRenderingContext2D} ctx 画布上下文
   * @param {Array<object>} runs 行内片段
   * @param {number} maxWidth 最大宽度
   * @param {object} style 基础样式
   * @returns {Array<object>} 行列表
   */
  function layoutInline(ctx, runs, maxWidth, style) {
    const base = style || {};
    const baseSize = base.fontSize || PDF_BASE_SIZE;
    const tokens = [];

    for (const run of runs || []) {
      const text = String(run.text || '').replace(/\s+\n/g, '\n');
      if (!text) continue;
      const runStyle = {
        bold: !!(run.bold || base.bold),
        italic: !!(run.italic || base.italic),
        strike: !!run.strike,
        code: !!run.code,
        link: !!run.link,
        color: run.link ? PDF_COLORS.link : run.code ? PDF_COLORS.codeText : base.color || PDF_COLORS.text,
        fontSize: run.code ? baseSize * 0.9 : baseSize,
      };
      const font = pdfFont(runStyle.fontSize, runStyle);
      ctx.font = font;
      let i = 0;
      while (i < text.length) {
        const ch = text[i];
        if (ch === '\n') {
          tokens.push({ text: '\n', newline: true, style: runStyle });
          i += 1;
          continue;
        }
        if (/\s/.test(ch)) {
          let j = i;
          while (j < text.length && text[j] !== '\n' && /\s/.test(text[j])) j += 1;
          const piece = text.slice(i, j);
          tokens.push({ text: piece, width: ctx.measureText(piece).width, space: true, style: runStyle });
          i = j;
          continue;
        }
        if (isCjkChar(ch)) {
          tokens.push({ text: ch, width: ctx.measureText(ch).width, style: runStyle });
          i += 1;
          continue;
        }
        let j = i;
        while (j < text.length && text[j] !== '\n' && !/\s/.test(text[j]) && !isCjkChar(text[j])) j += 1;
        const word = text.slice(i, j);
        tokens.push({ text: word, width: ctx.measureText(word).width, style: runStyle });
        i = j;
      }
    }

    const lines = [];
    let current = { segments: [], width: 0 };
    const pushLine = () => {
      lines.push(current);
      current = { segments: [], width: 0 };
    };

    for (const token of tokens) {
      if (token.newline) {
        pushLine();
        continue;
      }
      if (token.space && current.segments.length === 0) continue;
      if (current.width + token.width <= maxWidth || current.segments.length === 0) {
        let tokenText = token.text;
        let tokenWidth = token.width;
        if (tokenWidth > maxWidth && !token.space) {
          // 超长单词/字符串按字符拆分
          ctx.font = pdfFont(token.style.fontSize, token.style);
          let piece = '';
          for (const ch of tokenText) {
            if (piece && ctx.measureText(piece + ch).width > maxWidth) {
              const width = ctx.measureText(piece).width;
              current.segments.push({ text: piece, x: current.width, width, style: token.style });
              current.width += width;
              pushLine();
              piece = ch;
            } else {
              piece += ch;
            }
          }
          if (piece) {
            const width = ctx.measureText(piece).width;
            current.segments.push({ text: piece, x: current.width, width, style: token.style });
            current.width += width;
          }
          continue;
        }
        current.segments.push({ text: tokenText, x: current.width, width: tokenWidth, style: token.style });
        current.width += tokenWidth;
      } else {
        pushLine();
        if (token.space) continue;
        current.segments.push({ text: token.text, x: 0, width: token.width, style: token.style });
        current.width = token.width;
      }
    }
    if (current.segments.length > 0 || lines.length === 0) pushLine();
    return lines;
  }

  function dataUrlToBytes(dataUrl) {
    const comma = dataUrl.indexOf(',');
    const binary = atob(dataUrl.slice(comma + 1));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  function buildPdfFromJpegs(pages) {
    const encoder = new TextEncoder();
    const chunks = [];
    let length = 0;
    const push = (part) => {
      const bytes = typeof part === 'string' ? encoder.encode(part) : part;
      chunks.push(bytes);
      length += bytes.length;
    };
    push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');

    const pageCount = pages.length;
    const kids = pages.map((_, idx) => `${3 + idx * 3} 0 R`).join(' ');
    const objects = [];
    objects[1] = [`<< /Type /Catalog /Pages 2 0 R >>`];
    objects[2] = [`<< /Type /Pages /Kids [${kids}] /Count ${pageCount} >>`];
    pages.forEach((page, idx) => {
      const pageId = 3 + idx * 3;
      const imageId = 4 + idx * 3;
      const contentId = 5 + idx * 3;
      objects[pageId] = [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PDF_PAGE_W_PT} ${PDF_PAGE_H_PT}] /Resources << /XObject << /Im0 ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>`,
      ];
      objects[imageId] = [
        `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.length} >>\nstream\n`,
        page.jpeg,
        '\nendstream',
      ];
      const content = `q\n${PDF_PAGE_W_PT} 0 0 ${PDF_PAGE_H_PT} 0 0 cm\n/Im0 Do\nQ\n`;
      objects[contentId] = [
        `<< /Length ${encoder.encode(content).length} >>\nstream\n`,
        content,
        'endstream',
      ];
    });

    const offsets = [];
    const totalObjects = objects.length - 1;
    for (let id = 1; id <= totalObjects; id += 1) {
      offsets[id] = length;
      push(`${id} 0 obj\n`);
      for (const part of objects[id]) push(part);
      push('\nendobj\n');
    }
    const xrefOffset = length;
    let xref = `xref\n0 ${totalObjects + 1}\n0000000000 65535 f \n`;
    for (let id = 1; id <= totalObjects; id += 1) {
      xref += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
    }
    push(xref);
    push(`trailer\n<< /Size ${totalObjects + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);
    return concatBytes(chunks);
  }

  /**
   * 将 Markdown 通过 canvas 排版并生成 PDF 字节。
   * @param {string} markdown Markdown 文本
   * @returns {Uint8Array} PDF 字节
   */
  function buildPdfBytes(markdown) {
    if (typeof document === 'undefined') throw new Error('pdf_requires_canvas');
    const blocks = parseBlocks(markdown);
    const measureCanvas = document.createElement('canvas');
    measureCanvas.width = 8;
    measureCanvas.height = 8;
    const measureCtx = measureCanvas.getContext('2d');

    let canvas = null;
    let ctx = null;
    let y = 0;
    const pages = [];

    const createPage = () => {
      canvas = document.createElement('canvas');
      canvas.width = PDF_PAGE_W;
      canvas.height = PDF_PAGE_H;
      ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, PDF_PAGE_W, PDF_PAGE_H);
      ctx.textBaseline = 'top';
      y = PDF_MARGIN_TOP;
    };

    const finishPage = () => {
      if (!canvas) return;
      const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
      pages.push({ jpeg: dataUrlToBytes(dataUrl), width: PDF_PAGE_W, height: PDF_PAGE_H });
      canvas = null;
      ctx = null;
    };

    const newPage = () => {
      finishPage();
      createPage();
    };

    const ensureSpace = (height) => {
      if (y + height > PDF_PAGE_H - PDF_MARGIN_BOTTOM) newPage();
    };

    const contentRight = PDF_PAGE_W - PDF_MARGIN_X;

    const drawTextSegment = (segment, x, top, colorOverride) => {
      const style = segment.style;
      ctx.font = pdfFont(style.fontSize, style);
      if (style.code) {
        ctx.fillStyle = PDF_COLORS.codeBg;
        const padX = 3;
        const h = style.fontSize * 1.35;
        ctx.fillRect(x - padX, top + (style.fontSize * 1.65 - h) / 2 - 1, segment.width + padX * 2, h);
      }
      ctx.fillStyle = colorOverride || style.color;
      ctx.fillText(segment.text, x, top);
      if (style.strike) {
        ctx.strokeStyle = ctx.fillStyle;
        ctx.lineWidth = 1.5;
        const mid = top + style.fontSize * 0.55;
        ctx.beginPath();
        ctx.moveTo(x, mid);
        ctx.lineTo(x + segment.width, mid);
        ctx.stroke();
      }
      if (style.link) {
        ctx.strokeStyle = ctx.fillStyle;
        ctx.lineWidth = 1.2;
        const under = top + style.fontSize * 1.02;
        ctx.beginPath();
        ctx.moveTo(x, under);
        ctx.lineTo(x + segment.width, under);
        ctx.stroke();
      }
    };

    /**
     * 绘制已折行文本。
     * @param {Array<object>} lines 折行结果
     * @param {number} left 左边界
     * @param {number} lineHeight 行高
     * @param {object} opts 选项
     */
    const drawLines = (lines, left, lineHeight, opts) => {
      const o = opts || {};
      for (const line of lines) {
        ensureSpace(lineHeight);
        const top = y + (lineHeight - (line.maxFontSize || PDF_BASE_SIZE) * 1.25) / 2;
        if (o.quoteBarX != null) {
          ctx.fillStyle = PDF_COLORS.quoteBar;
          ctx.fillRect(o.quoteBarX, y + 2, 4, lineHeight - 4);
        }
        for (const segment of line.segments) {
          drawTextSegment(segment, left + segment.x + (o.xOffset || 0), top, o.color);
        }
        y += lineHeight;
      }
    };

    const layoutOpts = (runs, maxWidth, baseStyle) => {
      const lines = layoutInline(measureCtx, runs, maxWidth, baseStyle);
      for (const line of lines) {
        let maxFont = baseStyle.fontSize || PDF_BASE_SIZE;
        for (const seg of line.segments) maxFont = Math.max(maxFont, seg.style.fontSize);
        line.maxFontSize = maxFont;
      }
      return lines;
    };

    const renderParagraph = (runs, opts) => {
      const o = opts || {};
      const indent = o.indent || 0;
      const left = PDF_MARGIN_X + indent;
      const maxWidth = contentRight - left;
      const fontSize = o.fontSize || PDF_BASE_SIZE;
      const lineHeight = o.lineHeight || Math.round(fontSize * 1.7);
      if (o.spaceBefore) {
        ensureSpace(o.spaceBefore + lineHeight);
        y += o.spaceBefore;
      }
      const lines = layoutOpts(runs, maxWidth, {
        fontSize,
        bold: o.bold,
        italic: o.italic,
        color: o.color || PDF_COLORS.text,
      });
      drawLines(lines, left, lineHeight, { color: o.color, quoteBarX: o.quoteBarX });
      const after = o.after == null ? 14 : o.after;
      if (after) {
        ensureSpace(after);
        y += after;
      }
    };

    const wrapCodeLines = (text, maxWidth) => {
      ctx.font = pdfFont(PDF_CODE_SIZE, { code: true });
      const visual = [];
      for (const raw of String(text || '').replace(/\t/g, '    ').split('\n')) {
        if (raw.length === 0) {
          visual.push('');
          continue;
        }
        let cur = '';
        for (const ch of raw) {
          if (cur && ctx.measureText(cur + ch).width > maxWidth) {
            visual.push(cur);
            cur = ch;
          } else {
            cur += ch;
          }
        }
        visual.push(cur);
      }
      return visual;
    };

    const renderCode = (block, opts) => {
      const o = opts || {};
      const indent = o.indent || 0;
      const pad = 16;
      const left = PDF_MARGIN_X + indent;
      const maxWidth = contentRight - left - pad * 2;
      const lineHeight = 30;
      const visual = wrapCodeLines(block.text, maxWidth);
      let index = 0;
      const before = o.spaceBefore || 4;
      ensureSpace(before + lineHeight + pad * 2);
      y += before;
      const maxLinesPerPage = Math.floor((PDF_PAGE_H - PDF_MARGIN_BOTTOM - PDF_MARGIN_TOP - pad * 2) / lineHeight);
      while (index < visual.length) {
        const available = PDF_PAGE_H - PDF_MARGIN_BOTTOM - y - pad * 2;
        let fit = Math.floor(available / lineHeight);
        if (fit < 1 || (fit < 3 && visual.length - index > fit)) {
          newPage();
          fit = maxLinesPerPage;
        }
        const take = Math.min(fit, visual.length - index, maxLinesPerPage);
        const slice = visual.slice(index, index + take);
        index += take;
        const height = slice.length * lineHeight + pad * 2;
        if (o.quoteBarX != null) {
          ctx.fillStyle = PDF_COLORS.quoteBar;
          ctx.fillRect(o.quoteBarX, y + 2, 4, height - 4);
        }
        ctx.fillStyle = PDF_COLORS.codeBg;
        ctx.strokeStyle = PDF_COLORS.codeBorder;
        ctx.lineWidth = 1.5;
        const radius = 10;
        const x = left;
        const w = contentRight - left;
        const r = Math.min(radius, height / 2, w / 2);
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.arcTo(x + w, y, x + w, y + height, r);
        ctx.arcTo(x + w, y + height, x, y + height, r);
        ctx.arcTo(x, y + height, x, y, r);
        ctx.arcTo(x, y, x + w, y, r);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = o.color || PDF_COLORS.codeText;
        ctx.font = pdfFont(PDF_CODE_SIZE, { code: true });
        ctx.textBaseline = 'top';
        for (let li = 0; li < slice.length; li += 1) {
          const lineTop = y + pad + li * lineHeight + (lineHeight - PDF_CODE_SIZE * 1.25) / 2;
          ctx.fillText(slice[li], left + pad, lineTop);
        }
        y += height;
        if (index < visual.length) newPage();
      }
      ensureSpace(16);
      y += 16;
    };

    const renderList = (block, opts) => {
      const o = opts || {};
      const baseIndent = o.indent || 0;
      for (const item of block.items) {
        const indent = baseIndent + item.depth * 28;
        const left = PDF_MARGIN_X + indent;
        const marker = item.checked !== null ? (item.checked ? '☑' : '☐') : item.ordered ? `${item.number}.` : '•';
        measureCtx.font = pdfFont(PDF_BASE_SIZE, {});
        const markerWidth = Math.max(measureCtx.measureText(marker).width, measureCtx.measureText('00.').width) + 10;
        const maxWidth = contentRight - left - markerWidth;
        const lineHeight = Math.round(PDF_BASE_SIZE * 1.7);
        const lines = layoutOpts(item.runs, maxWidth, {
          fontSize: PDF_BASE_SIZE,
          color: o.color || PDF_COLORS.text,
        });
        for (let li = 0; li < lines.length; li += 1) {
          const line = lines[li];
          ensureSpace(lineHeight);
          const top = y + (lineHeight - PDF_BASE_SIZE * 1.25) / 2;
          if (o.quoteBarX != null) {
            ctx.fillStyle = PDF_COLORS.quoteBar;
            ctx.fillRect(o.quoteBarX, y + 2, 4, lineHeight - 4);
          }
          if (li === 0) {
            ctx.font = pdfFont(PDF_BASE_SIZE, {});
            ctx.fillStyle = o.color || PDF_COLORS.text;
            ctx.fillText(marker, left, top);
          }
          for (const segment of line.segments) {
            drawTextSegment(segment, left + markerWidth + segment.x, top, o.color);
          }
          y += lineHeight;
        }
        y += 4;
      }
      ensureSpace(12);
      y += 12;
    };

    const renderTable = (block, opts) => {
      const o = opts || {};
      const indent = o.indent || 0;
      const left = PDF_MARGIN_X + indent;
      const maxWidth = contentRight - left;
      const cols = Math.max(block.header.length, ...block.rows.map((row) => row.length), 1);
      const cellPadX = 10;
      const cellPadY = 8;
      const fontSize = 21;
      const lineHeight = 30;

      const plainWidth = (runs) => {
        let width = 0;
        for (const run of runs || []) {
          const style = { bold: !!run.bold, italic: !!run.italic, code: !!run.code };
          measureCtx.font = pdfFont(run.code ? fontSize * 0.9 : fontSize, style);
          width += measureCtx.measureText(String(run.text || '')).width;
        }
        return width;
      };

      const weights = [];
      for (let c = 0; c < cols; c += 1) {
        let w = 70;
        w = Math.max(w, plainWidth(block.header[c]) + cellPadX * 2 + 20);
        for (const row of block.rows) w = Math.max(w, plainWidth(row[c]) + cellPadX * 2 + 20);
        weights.push(Math.min(w, maxWidth / 2));
      }
      const sum = weights.reduce((a, b) => a + b, 0);
      let widths = weights.map((w) => Math.max(70, Math.floor((maxWidth * w) / sum)));
      let widthSum = widths.reduce((a, b) => a + b, 0);
      if (widthSum > maxWidth) {
        const scale = maxWidth / widthSum;
        widths = widths.map((w) => Math.floor(w * scale));
        widthSum = widths.reduce((a, b) => a + b, 0);
      }
      widths[widths.length - 1] += maxWidth - widthSum;

      const layoutRow = (cells, isHeader) => {
        const cellLines = [];
        let maxLines = 1;
        for (let c = 0; c < cols; c += 1) {
          const contentWidth = Math.max(20, widths[c] - cellPadX * 2);
          const lines = layoutOpts(cells[c] || [], contentWidth, {
            fontSize,
            bold: isHeader,
            color: PDF_COLORS.text,
          });
          for (const line of lines) {
            let maxFont = fontSize;
            for (const seg of line.segments) maxFont = Math.max(maxFont, seg.style.fontSize);
            line.maxFontSize = maxFont;
          }
          cellLines.push(lines);
          maxLines = Math.max(maxLines, lines.length);
        }
        return { cellLines, height: maxLines * lineHeight + cellPadY * 2 };
      };

      const drawRow = (cells, isHeader) => {
        const row = layoutRow(cells, isHeader);
        const pageContentHeight = PDF_PAGE_H - PDF_MARGIN_TOP - PDF_MARGIN_BOTTOM;
        if (y + row.height > PDF_PAGE_H - PDF_MARGIN_BOTTOM || row.height > pageContentHeight) {
          newPage();
          if (!isHeader && block.header.length) drawRow(block.header, true);
        }
        if (o.quoteBarX != null) {
          ctx.fillStyle = PDF_COLORS.quoteBar;
          ctx.fillRect(o.quoteBarX, y + 2, 4, row.height - 4);
        }
        if (isHeader) {
          ctx.fillStyle = PDF_COLORS.tableHeaderBg;
          ctx.fillRect(left, y, widths.reduce((a, b) => a + b, 0), row.height);
        }
        ctx.strokeStyle = PDF_COLORS.tableBorder;
        ctx.lineWidth = 1.5;
        let x = left;
        for (let c = 0; c < cols; c += 1) {
          const w = widths[c];
          ctx.strokeRect(x, y, w, row.height);
          const lines = row.cellLines[c];
          for (let li = 0; li < lines.length; li += 1) {
            const line = lines[li];
            const top = y + cellPadY + li * lineHeight + (lineHeight - fontSize * 1.25) / 2;
            for (const segment of line.segments) {
              drawTextSegment(segment, x + cellPadX + segment.x, top, null);
            }
          }
          x += w;
        }
        y += row.height;
      };

      ensureSpace(24);
      drawRow(block.header, true);
      for (const row of block.rows) drawRow(row, false);
      ensureSpace(16);
      y += 16;
    };

    const renderBlocks = (list, opts) => {
      const o = opts || {};
      const indent = o.indent || 0;
      const quoteDepth = o.quoteDepth || 0;
      const quoteBarX = quoteDepth > 0 ? PDF_MARGIN_X + indent - 16 : null;
      const baseColor = o.color || PDF_COLORS.text;
      for (const block of list) {
        if (block.type === 'heading') {
          const sizes = [46, 36, 30, 27, 25, 23];
          const level = Math.min(6, Math.max(1, block.level));
          const fontSize = sizes[level - 1];
          renderParagraph(block.runs, {
            indent,
            fontSize,
            bold: true,
            color: baseColor,
            lineHeight: Math.round(fontSize * 1.35),
            spaceBefore: level === 1 ? 4 : level === 2 ? 28 : 20,
            after: level <= 2 ? 14 : 10,
            quoteBarX,
          });
        } else if (block.type === 'paragraph') {
          renderParagraph(block.runs, { indent, color: baseColor, quoteBarX });
        } else if (block.type === 'code') {
          renderCode(block, { indent, color: o.color, quoteBarX });
        } else if (block.type === 'list') {
          renderList(block, { indent, color: o.color, quoteBarX });
        } else if (block.type === 'table') {
          renderTable(block, { indent, color: o.color, quoteBarX });
        } else if (block.type === 'quote') {
          renderBlocks(block.blocks, {
            indent: indent + 26,
            quoteDepth: quoteDepth + 1,
            color: PDF_COLORS.muted,
          });
        } else if (block.type === 'hr') {
          ensureSpace(28);
          y += 12;
          ctx.strokeStyle = PDF_COLORS.hr;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(PDF_MARGIN_X + indent, y);
          ctx.lineTo(contentRight, y);
          ctx.stroke();
          y += 20;
        }
      }
    };

    createPage();
    if (blocks.length === 0) {
      ctx.font = pdfFont(PDF_BASE_SIZE, {});
      ctx.fillStyle = PDF_COLORS.text;
      ctx.fillText('（空文档）', PDF_MARGIN_X, PDF_MARGIN_TOP);
    } else {
      renderBlocks(blocks, { indent: 0, quoteDepth: 0 });
    }
    finishPage();
    return buildPdfFromJpegs(pages);
  }

  function createPdfBlob(markdown) {
    const bytes = buildPdfBytes(markdown);
    return new Blob([bytes], { type: 'application/pdf' });
  }

  global.IdeTreeExport = {
    parseMarkdown,
    buildDocxBytes,
    createDocxBlob,
    buildPdfBytes,
    createPdfBlob,
  };
})(typeof window !== 'undefined' ? window : globalThis);
