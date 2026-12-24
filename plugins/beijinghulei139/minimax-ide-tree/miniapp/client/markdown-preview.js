/* MiniMax-ide-tree：Markdown 渲染预览
 * 纯浏览器端实现，不依赖第三方库：
 * - 复用 export.js 暴露的 IdeTreeExport.parseMarkdown 解析结果（AST）
 * - 所有文本通过 DOM API / textContent 创建，避免把 Markdown 原文写入 innerHTML
 * - 纯函数同时通过 module.exports 暴露，便于 Node 单元测试
 */
(function (global) {
  'use strict';

  const SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;
  const TOC_MAX_LEVEL = 4;

  // ---------- 纯函数工具 ----------

  /**
   * 解码 Markdown 中常见的 HTML 实体（用于链接地址等未走 parseInline 的文本）。
   * @param {string} text 原始文本
   * @returns {string} 解码后的文本
   */
  function decodeHtmlEntities(text) {
    return String(text || '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#0*39;|&apos;/gi, "'")
      .replace(/&#x0*27;/gi, "'")
      .replace(/&amp;/gi, '&');
  }

  /**
   * 拆分文件开头的 YAML front matter 与正文。
   * 仅当首个 --- 块内每行都符合 YAML 键值 / 列表 / 注释形态时才识别为 front matter，
   * 避免把普通分隔线误判。
   * @param {string} source Markdown 原文
   * @returns {{ frontMatter: string | null, body: string }} 拆分结果
   */
  function splitFrontMatter(source) {
    const text = String(source || '')
      .replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n');
    const match = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text);
    if (!match) return { frontMatter: null, body: text };
    const block = match[1];
    if (!block.trim()) return { frontMatter: null, body: text };
    const looksLikeYaml = block
      .split('\n')
      .every((line) => !line.trim() || /^\s*(#|[A-Za-z0-9_.-]+\s*:|-\s)/.test(line));
    if (!looksLikeYaml) return { frontMatter: null, body: text };
    return { frontMatter: block, body: text.slice(match[0].length) };
  }

  /**
   * 取 POSIX 路径的目录部分。
   * @param {string} path 项目相对路径
   * @returns {string} 目录路径
   */
  function dirnameOf(path) {
    const value = String(path || '');
    const index = value.lastIndexOf('/');
    return index < 0 ? '' : value.slice(0, index);
  }

  /**
   * 去掉链接/图片地址中的 query 与 hash 并解码（保留空串语义）。
   * @param {string} value 原始地址
   * @returns {string} 纯路径部分
   */
  function stripUrlDecorations(value) {
    let clean = String(value || '').trim();
    let cut = clean.length;
    const hashIndex = clean.indexOf('#');
    const queryIndex = clean.indexOf('?');
    if (hashIndex >= 0) cut = Math.min(cut, hashIndex);
    if (queryIndex >= 0) cut = Math.min(cut, queryIndex);
    clean = clean.slice(0, cut).trim();
    if (!clean) return '';
    try {
      clean = decodeURIComponent(clean);
    } catch (error) {
      /* 保留原值继续解析 */
    }
    return clean.replace(/\\/g, '/');
  }

  /**
   * 把引用解析为项目根内相对路径；越出项目根或为空时返回 null。
   * @param {string} basePath 当前 Markdown 相对路径
   * @param {string} ref 相对或根相对引用
   * @returns {string | null} 项目相对路径
   */
  function resolveRelativePath(basePath, ref) {
    if (ref === null || ref === undefined) return null;
    let clean = stripUrlDecorations(ref);
    if (!clean) return null;
    const rooted = clean.startsWith('/');
    if (rooted) clean = clean.replace(/^\/+/, '');
    const stack = rooted ? [] : dirnameOf(basePath).split('/').filter(Boolean);
    for (const part of clean.split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') {
        if (!stack.length) return null;
        stack.pop();
        continue;
      }
      stack.push(part);
    }
    return stack.length ? stack.join('/') : null;
  }

  /**
   * 分类一个链接地址。
   * @param {string} href 原始 href
   * @param {string} basePath 当前 Markdown 相对路径
   * @returns {{ kind: string, href?: string, path?: string, anchor?: string }} 分类结果
   */
  function classifyLink(href, basePath) {
    const raw = decodeHtmlEntities(String(href || '')).trim();
    if (!raw) return { kind: 'empty' };
    if (raw.startsWith('#')) {
      let anchor = raw.slice(1);
      try {
        anchor = decodeURIComponent(anchor);
      } catch (error) {
        /* 保留原值 */
      }
      return { kind: 'anchor', anchor };
    }
    if (/^mailto:/i.test(raw)) return { kind: 'mailto', href: raw };
    if (/^https?:\/\//i.test(raw) || raw.startsWith('//')) return { kind: 'external', href: raw };
    if (SCHEME_RE.test(raw)) return { kind: 'other', href: raw };
    const path = resolveRelativePath(basePath, raw);
    if (!path) return { kind: 'invalid', href: raw };
    let anchor = '';
    const hashIndex = raw.indexOf('#');
    if (hashIndex >= 0) {
      anchor = raw.slice(hashIndex + 1);
      try {
        anchor = decodeURIComponent(anchor);
      } catch (error) {
        /* 保留原值 */
      }
    }
    return { kind: 'local', path, anchor };
  }

  /**
   * 分类一个图片地址。
   * @param {string} src 原始图片地址
   * @param {string} basePath 当前 Markdown 相对路径
   * @returns {{ kind: string, url?: string, src?: string, href?: string, path?: string }} 分类结果
   */
  function resolveImageSource(src, basePath) {
    const raw = decodeHtmlEntities(String(src || '')).trim();
    if (!raw) return { kind: 'empty' };
    if (/^data:image\//i.test(raw)) return { kind: 'data', src: raw };
    if (/^https?:\/\//i.test(raw) || raw.startsWith('//')) return { kind: 'external', href: raw };
    if (SCHEME_RE.test(raw)) return { kind: 'invalid' };
    const path = resolveRelativePath(basePath, raw);
    if (!path) return { kind: 'invalid' };
    return { kind: 'local', path, url: `/api/image?path=${encodeURIComponent(path)}` };
  }

  /**
   * 把标题文本转为唯一的锚点 id（保留中文、字母与数字）。
   * @param {string} text 标题纯文本
   * @param {Set<string> | null} used 已使用的 id 集合（传入时会自动登记）
   * @returns {string} 锚点 id（不含 md- 前缀）
   */
  function slugifyHeading(text, used) {
    const base =
      String(text || '')
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s_-]+/gu, '')
        .replace(/[\s_]+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '') || 'section';
    let slug = base;
    let n = 2;
    while (used && used.has(slug)) {
      slug = `${base}-${n}`;
      n += 1;
    }
    if (used) used.add(slug);
    return slug;
  }

  /**
   * 合并行内片段为纯文本。
   * @param {Array<object>} runs 行内片段
   * @returns {string} 纯文本
   */
  function plainText(runs) {
    return (Array.isArray(runs) ? runs : [])
      .map((run) => (run && typeof run.text === 'string' ? run.text : ''))
      .join('');
  }

  // ---------- DOM 渲染 ----------

  /**
   * 创建元素并设置类名。
   * @param {Document} doc 文档对象
   * @param {string} tag 标签名
   * @param {string} [className] 类名
   * @returns {HTMLElement} 元素
   */
  function el(doc, tag, className) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    return node;
  }

  /**
   * 用指定标签包裹节点。
   * @param {Document} doc 文档对象
   * @param {string} tag 标签名
   * @param {Node} child 子节点
   * @returns {HTMLElement} 包裹后的元素
   */
  function wrap(doc, tag, child) {
    const node = doc.createElement(tag);
    node.appendChild(child);
    return node;
  }

  /**
   * 复制文本到剪贴板（优先 Clipboard API，失败时回退 execCommand）。
   * @param {string} text 待复制文本
   * @returns {Promise<boolean>} 是否成功
   */
  function copyToClipboard(text) {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      return navigator.clipboard
        .writeText(text)
        .then(() => true)
        .catch(() => fallbackCopy(text));
    }
    return Promise.resolve(fallbackCopy(text));
  }

  /**
   * 使用临时 textarea 回退复制。
   * @param {string} text 待复制文本
   * @returns {boolean} 是否成功
   */
  function fallbackCopy(text) {
    if (typeof document === 'undefined') return false;
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.top = '-1000px';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand('copy');
      area.remove();
      return ok;
    } catch (error) {
      return false;
    }
  }

  /**
   * 在预览文档中查找锚点对应标题并滚动定位。
   * @param {object} ctx 渲染上下文
   * @param {string} anchor 锚点文本
   * @returns {boolean} 是否找到目标
   */
  function scrollToHeading(ctx, anchor) {
    const target = String(anchor || '').trim();
    if (!target) return false;
    const slug = slugifyHeading(target, null);
    let hit = ctx.headings.find((item) => item.id === `md-${slug}` || item.id === `md-${target}`);
    if (!hit) hit = ctx.headings.find((item) => item.text === target);
    if (!hit) return false;
    hit.el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    hit.el.classList.remove('is-target');
    /* 触发重放高亮动画 */
    void hit.el.offsetWidth;
    hit.el.classList.add('is-target');
    if (typeof ctx.onHeadingActive === 'function') ctx.onHeadingActive(hit.id);
    return true;
  }

  /**
   * 构建链接节点。
   * @param {Document} doc 文档对象
   * @param {string} href 原始链接
   * @param {Node} child 链接内容
   * @param {object} ctx 渲染上下文
   * @returns {HTMLElement} 链接或占位元素
   */
  function buildLink(doc, href, child, ctx) {
    const info = classifyLink(href, ctx.basePath);
    if (info.kind === 'anchor') {
      const a = el(doc, 'a', 'md-link');
      a.href = `#md-${slugifyHeading(info.anchor, null)}`;
      a.title = `跳转到「${info.anchor}」`;
      a.addEventListener('click', (event) => {
        event.preventDefault();
        scrollToHeading(ctx, info.anchor);
      });
      a.appendChild(child);
      return a;
    }
    if (info.kind === 'local') {
      const a = el(doc, 'a', 'md-link');
      a.href = '#';
      a.title = `在应用中打开 ${info.path}`;
      a.addEventListener('click', (event) => {
        event.preventDefault();
        if (typeof ctx.onOpenFile === 'function') ctx.onOpenFile(info.path, info.anchor || '');
      });
      a.appendChild(child);
      return a;
    }
    if (info.kind === 'external' || info.kind === 'mailto') {
      const a = el(doc, 'a', 'md-link');
      a.href = info.href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.title = info.href;
      a.appendChild(child);
      return a;
    }
    const span = el(doc, 'span', 'md-link-disabled');
    span.title = `无法在当前项目中打开的链接：${href || '（空）'}`;
    span.appendChild(child);
    return span;
  }

  /**
   * 构建本地/外链图片节点；外链图片不自动加载，保持离线。
   * @param {Document} doc 文档对象
   * @param {object} run 行内片段（含 image）
   * @param {object} ctx 渲染上下文
   * @returns {HTMLElement} 图片或占位元素
   */
  function buildImage(doc, run, ctx) {
    const image = run && run.image ? run.image : {};
    const alt = String(image.alt || '').replace(/\s+/g, ' ').trim();
    const info = resolveImageSource(image.src, ctx.basePath);
    if (info.kind === 'local' || info.kind === 'data') {
      const box = el(doc, 'span', 'md-image');
      const img = doc.createElement('img');
      img.alt = alt || '图片';
      img.loading = 'lazy';
      img.src = info.kind === 'local' ? info.url : info.src;
      if (info.kind === 'local') img.title = info.path;
      img.addEventListener('error', () => {
        const miss = el(doc, 'span', 'md-image-missing');
        miss.textContent = `[图片无法显示：${alt || info.path || '图片'}]`;
        box.replaceChildren(miss);
      });
      box.appendChild(img);
      return box;
    }
    if (info.kind === 'external') {
      const box = el(doc, 'span', 'md-image-external');
      const a = el(doc, 'a', 'md-link');
      a.href = info.href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.title = `外部图片不会自动加载：${info.href}`;
      a.textContent = `[图片：${alt || '外部图片'}]`;
      box.appendChild(a);
      const note = el(doc, 'span', 'md-image-note');
      note.textContent = '（外部图片未加载）';
      box.appendChild(note);
      return box;
    }
    const placeholder = el(doc, 'span', 'md-image-missing');
    placeholder.textContent = `[图片：${alt || '图片'}]`;
    return placeholder;
  }

  /**
   * 渲染行内片段到容器。
   * @param {Document} doc 文档对象
   * @param {Array<object>} runs 行内片段
   * @param {Node} parent 父容器
   * @param {object} ctx 渲染上下文
   */
  function appendRuns(doc, runs, parent, ctx) {
    for (const run of Array.isArray(runs) ? runs : []) {
      if (!run) continue;
      if (run.linkSuffix) continue;
      if (run.image) {
        let node = buildImage(doc, run, ctx);
        if (run.link && run.href) node = buildLink(doc, run.href, node, ctx);
        parent.appendChild(node);
        continue;
      }
      let node;
      if (run.code) {
        node = el(doc, 'code', 'md-inline-code');
        node.textContent = run.text || '';
      } else {
        node = doc.createTextNode(run.text || '');
      }
      if (run.strike) node = wrap(doc, 's', node);
      if (run.italic) node = wrap(doc, 'em', node);
      if (run.bold) node = wrap(doc, 'strong', node);
      if (run.link && run.href) node = buildLink(doc, run.href, node, ctx);
      parent.appendChild(node);
    }
  }

  /**
   * 渲染 front matter 为折叠的元信息块。
   * @param {Document} doc 文档对象
   * @param {string} frontMatter YAML 文本
   * @returns {HTMLElement} 折叠块
   */
  function buildFrontMatter(doc, frontMatter) {
    const details = el(doc, 'details', 'md-front-matter');
    const summary = doc.createElement('summary');
    summary.textContent = 'YAML 元信息（front matter）';
    details.appendChild(summary);
    const pre = doc.createElement('pre');
    pre.textContent = frontMatter;
    details.appendChild(pre);
    return details;
  }

  /**
   * 渲染标题并登记到目录。
   * @param {Document} doc 文档对象
   * @param {object} block 标题块
   * @param {Node} parent 父容器
   * @param {object} ctx 渲染上下文
   */
  function renderHeading(doc, block, parent, ctx) {
    const level = Math.min(6, Math.max(1, block.level || 1));
    const heading = doc.createElement(`h${level}`);
    const text = plainText(block.runs).trim();
    const slug = slugifyHeading(text || 'section', ctx.usedIds);
    heading.id = `md-${slug}`;
    heading.className = 'md-heading';
    appendRuns(doc, block.runs, heading, ctx);
    parent.appendChild(heading);
    ctx.headings.push({ level, text, id: heading.id, el: heading });
  }

  /**
   * 渲染围栏代码块（语言标签 + 复制按钮 + 可选语法高亮）。
   * @param {Document} doc 文档对象
   * @param {object} block 代码块
   * @param {Node} parent 父容器
   * @param {object} ctx 渲染上下文
   */
  function renderCodeBlock(doc, block, parent, ctx) {
    const box = el(doc, 'div', 'md-code-block');
    const head = el(doc, 'div', 'md-code-head');
    const lang = el(doc, 'span', 'md-code-lang');
    lang.textContent = block.lang || 'text';
    const copyBtn = el(doc, 'button', 'btn btn-small md-code-copy');
    copyBtn.type = 'button';
    copyBtn.textContent = '复制';
    copyBtn.title = '复制代码';
    let resetTimer = null;
    copyBtn.addEventListener('click', () => {
      void copyToClipboard(String(block.text || '')).then((ok) => {
        copyBtn.textContent = ok ? '已复制' : '复制失败';
        copyBtn.classList.toggle('is-success', ok);
        if (resetTimer) clearTimeout(resetTimer);
        resetTimer = setTimeout(() => {
          copyBtn.textContent = '复制';
          copyBtn.classList.remove('is-success');
        }, 1500);
      });
    });
    head.appendChild(lang);
    head.appendChild(copyBtn);
    box.appendChild(head);

    const pre = doc.createElement('pre');
    pre.className = 'md-code-pre';
    const code = doc.createElement('code');
    const source = String(block.text || '');
    if (typeof ctx.highlight === 'function' && block.lang) {
      try {
        /* 修改备注：2026-12-24，Mavis，高亮回调返回已转义 HTML（app.js highlightCode），此处才允许写入 innerHTML */
        code.innerHTML = ctx.highlight(source, block.lang);
      } catch (error) {
        code.textContent = source;
      }
    } else {
      code.textContent = source;
    }
    pre.appendChild(code);
    box.appendChild(pre);
    parent.appendChild(box);
  }

  /**
   * 渲染列表（支持嵌套深度与任务列表只读勾选态）。
   * @param {Document} doc 文档对象
   * @param {object} block 列表块
   * @param {Node} parent 父容器
   * @param {object} ctx 渲染上下文
   */
  function renderList(doc, block, parent, ctx) {
    const items = Array.isArray(block.items) ? block.items : [];
    if (!items.length) return;
    const first = items[0];
    const root = doc.createElement(first.ordered ? 'ol' : 'ul');
    root.className = 'md-list';
    if (first.ordered && first.number > 1) root.start = first.number;
    const stack = [{ el: root, lastLi: null }];
    for (const item of items) {
      const wanted = Math.max(0, Math.min(item.depth || 0, 8));
      while (stack.length - 1 > wanted) stack.pop();
      while (stack.length - 1 < wanted) {
        const top = stack[stack.length - 1];
        if (!top.lastLi) break;
        const sub = doc.createElement(item.ordered ? 'ol' : 'ul');
        sub.className = 'md-list';
        if (item.ordered && item.number > 1) sub.start = item.number;
        top.lastLi.appendChild(sub);
        stack.push({ el: sub, lastLi: null });
      }
      const top = stack[stack.length - 1];
      const li = doc.createElement('li');
      if (item.checked !== null && item.checked !== undefined) {
        li.className = 'md-task-item';
        const box = doc.createElement('input');
        box.type = 'checkbox';
        box.disabled = true;
        box.tabIndex = -1;
        box.checked = !!item.checked;
        box.setAttribute('aria-label', item.checked ? '已完成' : '未完成');
        li.appendChild(box);
      }
      appendRuns(doc, item.runs, li, ctx);
      top.el.appendChild(li);
      top.lastLi = li;
    }
    parent.appendChild(root);
  }

  /**
   * 渲染表格（外层横向滚动容器）。
   * @param {Document} doc 文档对象
   * @param {object} block 表格块
   * @param {Node} parent 父容器
   * @param {object} ctx 渲染上下文
   */
  function renderTable(doc, block, parent, ctx) {
    const scroller = el(doc, 'div', 'md-table-scroll');
    const table = doc.createElement('table');
    const align = Array.isArray(block.align) ? block.align : [];
    const thead = doc.createElement('thead');
    const headRow = doc.createElement('tr');
    for (let i = 0; i < (block.header || []).length; i += 1) {
      const th = doc.createElement('th');
      if (align[i] && align[i] !== 'left') th.style.textAlign = align[i];
      appendRuns(doc, block.header[i], th, ctx);
      headRow.appendChild(th);
    }
    thead.appendChild(headRow);
    table.appendChild(thead);
    const tbody = doc.createElement('tbody');
    for (const row of block.rows || []) {
      const tr = doc.createElement('tr');
      for (let i = 0; i < (row || []).length; i += 1) {
        const td = doc.createElement('td');
        if (align[i] && align[i] !== 'left') td.style.textAlign = align[i];
        appendRuns(doc, row[i], td, ctx);
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    scroller.appendChild(table);
    parent.appendChild(scroller);
  }

  /**
   * 渲染块级列表。
   * @param {Document} doc 文档对象
   * @param {Array<object>} blocks 块列表
   * @param {Node} parent 父容器
   * @param {object} ctx 渲染上下文
   */
  function renderBlocks(doc, blocks, parent, ctx) {
    for (const block of Array.isArray(blocks) ? blocks : []) {
      if (!block || !block.type) continue;
      if (block.type === 'heading') {
        renderHeading(doc, block, parent, ctx);
      } else if (block.type === 'paragraph') {
        const p = doc.createElement('p');
        appendRuns(doc, block.runs, p, ctx);
        parent.appendChild(p);
      } else if (block.type === 'code') {
        renderCodeBlock(doc, block, parent, ctx);
      } else if (block.type === 'list') {
        renderList(doc, block, parent, ctx);
      } else if (block.type === 'table') {
        renderTable(doc, block, parent, ctx);
      } else if (block.type === 'quote') {
        const quote = doc.createElement('blockquote');
        renderBlocks(doc, block.blocks || [], quote, ctx);
        parent.appendChild(quote);
      } else if (block.type === 'hr') {
        parent.appendChild(doc.createElement('hr'));
      }
    }
  }

  /**
   * 构建文档目录（h1–h4）。
   * @param {Document} doc 文档对象
   * @param {Array<object>} headings 标题列表
   * @param {object} ctx 渲染上下文
   * @returns {HTMLElement | null} 目录元素或 null
   */
  function buildToc(doc, headings, ctx) {
    const items = headings.filter((item) => item.level <= TOC_MAX_LEVEL);
    if (!items.length) return null;
    const aside = el(doc, 'aside', 'md-preview-toc');
    aside.setAttribute('aria-label', '文档目录');
    const title = el(doc, 'div', 'md-toc-title');
    title.textContent = '目录';
    aside.appendChild(title);
    const list = el(doc, 'div', 'md-toc-list');
    const buttons = new Map();
    const setActive = (id) => {
      for (const [key, btn] of buttons) btn.classList.toggle('is-active', key === id);
    };
    for (const item of items) {
      const btn = el(doc, 'button', 'md-toc-item');
      btn.type = 'button';
      btn.textContent = item.text || '（无标题）';
      btn.title = item.text || '';
      btn.dataset.target = item.id;
      btn.style.paddingLeft = `${8 + (Math.max(1, item.level) - 1) * 12}px`;
      btn.addEventListener('click', () => {
        item.el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        item.el.classList.remove('is-target');
        void item.el.offsetWidth;
        item.el.classList.add('is-target');
        setActive(item.id);
      });
      buttons.set(item.id, btn);
      list.appendChild(btn);
    }
    aside.appendChild(list);
    ctx.onHeadingActive = setActive;
    return aside;
  }

  /**
   * 构建 Markdown 预览正文（文档 + 右侧目录）。
   * @param {object} data 文件响应（需包含 path 与 content）
   * @param {object} [options] 选项
   * @param {Function} [options.highlight] 代码高亮回调 (code, lang) => 已转义 HTML
   * @param {Function} [options.onOpenFile] 打开项目内文件的回调 (path, anchor) => void
   * @param {Function} [options.parseMarkdown] 覆盖默认解析器
   * @returns {{ element: HTMLElement, headings: Array<object>, toc: HTMLElement | null, setTocVisible: Function }} 预览正文
   */
  function buildPreviewBody(data, options) {
    const opts = options || {};
    const doc = global.document;
    const parser =
      typeof opts.parseMarkdown === 'function'
        ? opts.parseMarkdown
        : global.IdeTreeExport && typeof global.IdeTreeExport.parseMarkdown === 'function'
          ? global.IdeTreeExport.parseMarkdown
          : null;
    const source = String(data && data.content !== undefined ? data.content : '');
    const split = splitFrontMatter(source);
    const blocks = parser ? parser(split.body) : [];

    const body = el(doc, 'div', 'md-preview-body');
    const scroll = el(doc, 'div', 'md-preview-doc-scroll');
    const article = el(doc, 'article', 'md-preview-doc');
    scroll.appendChild(article);
    body.appendChild(scroll);

    const ctx = {
      basePath: String((data && data.path) || ''),
      usedIds: new Set(),
      headings: [],
      highlight: typeof opts.highlight === 'function' ? opts.highlight : null,
      onOpenFile: typeof opts.onOpenFile === 'function' ? opts.onOpenFile : null,
      onHeadingActive: null,
    };

    if (split.frontMatter !== null) article.appendChild(buildFrontMatter(doc, split.frontMatter));
    renderBlocks(doc, blocks, article, ctx);
    if (!blocks.length && split.frontMatter === null) {
      const empty = el(doc, 'p', 'md-empty');
      empty.textContent = '（空文档）';
      article.appendChild(empty);
    }

    const toc = buildToc(doc, ctx.headings, ctx);
    if (toc) body.appendChild(toc);
    return {
      element: body,
      headings: ctx.headings,
      toc,
      setTocVisible(visible) {
        if (toc) toc.hidden = !visible;
      },
    };
  }

  const api = {
    splitFrontMatter,
    resolveRelativePath,
    classifyLink,
    resolveImageSource,
    slugifyHeading,
    decodeHtmlEntities,
    buildPreviewBody,
  };

  if (global) global.MinimaxMarkdownPreview = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
