import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { markdownToPlainText, renderMarkdown } from '../miniapp/client/markdown.mjs';
import { t } from '../miniapp/client/i18n.mjs';

let JSDOM;
try { ({ JSDOM } = createRequire(import.meta.url)('jsdom')); } catch { /* Supplied through the existing workspace NODE_PATH. */ }
const domTest = JSDOM ? test : test.skip;

test('plain text passes through with its line structure', () => {
  assert.equal(markdownToPlainText('第一行\n第二行'), '第一行\n第二行');
  assert.equal(markdownToPlainText(''), '');
  assert.equal(markdownToPlainText(null), '');
  assert.equal(markdownToPlainText('   \n  '), '');
});

test('inline markup loses its syntax and keeps its words', () => {
  assert.equal(markdownToPlainText('**粗体** 和 *斜体* 和 ~~删除~~ 和 `code`'), '粗体 和 斜体 和 删除 和 code');
  assert.equal(markdownToPlainText('请查看 [报告](https://example.com/report.md) 后继续'), '请查看 报告 后继续');
  // Inline HTML is inert: the tag text passes through, nothing swallows it.
  assert.equal(markdownToPlainText('行内 <br> 标签'), '行内 <br> 标签');
});

test('headings, lists, code and tables flatten to readable previews', () => {
  const md = [
    '## 结论',
    '',
    '- 新增 1,204',
    '- 留存 41%',
    '  1. 次周 38%',
    '  2. 四周 27%',
    '',
    '```js',
    'const total = 1204',
    '```',
    '',
    '| 指标 | 数值 |',
    '| --- | --- |',
    '| 新增 | 1204 |',
  ].join('\n');
  assert.equal(markdownToPlainText(md), [
    '结论',
    '• 新增 1,204',
    '• 留存 41%',
    '  1. 次周 38%',
    '  2. 四周 27%',
    'const total = 1204',
    '指标\t数值',
    '新增\t1204',
  ].join('\n'));
});

test('task lists and quotes keep a visible marker', () => {
  assert.equal(markdownToPlainText('- [ ] 跑测试\n- [x] 写文档'), '[ ] 跑测试\n[x] 写文档');
  assert.equal(markdownToPlainText('> 引用一句'), '引用一句');
  assert.equal(markdownToPlainText('---'), '—');
});

test('only web targets survive as a hover label', (t) => {
  const dom = new JSDOM('<!doctype html><div id="reply"></div>');
  t.after(() => dom.window.close());
  const target = dom.window.document.getElementById('reply');
  renderMarkdown(target, '[网页](https://example.com/a?b=1) [邮件](mailto:a@b.c) [脚本](javascript:alert(1)) [数据](data:text/html,x)');
  const links = [...target.querySelectorAll('.md-link')];
  assert.deepEqual(links.map((node) => node.title), ['https://example.com/a?b=1', 'mailto:a@b.c', '', '']);
  assert.deepEqual(links.map((node) => node.classList.contains('md-link-blocked')), [false, false, true, true]);
  assert.equal(links[2].textContent, '脚本');
});

test('nested list items align under their marker when flattened', () => {
  assert.equal(markdownToPlainText('- 父项\n  - 子项\n    - 孙项'), '• 父项\n  • 子项\n    • 孙项');
  assert.equal(markdownToPlainText('1. 第一步\n   - 细节'), '1. 第一步\n   • 细节');
});

test('images become a label instead of a remote request', () => {
  assert.equal(markdownToPlainText('![架构图](https://example.com/a.png)'), '［图片：架构图］');
  assert.equal(markdownToPlainText('![](https://example.com/a.png)'), '［图片］');
});

test('raw HTML is never interpreted as markup', () => {
  assert.equal(markdownToPlainText('<script>alert(1)</script>'), '<script>alert(1)</script>');
  assert.equal(markdownToPlainText('前 <b>粗</b> 后'), '前 <b>粗</b> 后');
});

test('malformed markdown falls back to text instead of throwing', () => {
  const cases = ['**未闭合', '| a |\n| ---', '```\n未闭合的代码块', '[链接](', '> ', '#'];
  for (const md of cases) assert.doesNotThrow(() => markdownToPlainText(md), JSON.stringify(md));
});

test('very long input is truncated with a visible note', () => {
  const flat = markdownToPlainText('字'.repeat(250_000));
  assert.ok(flat.endsWith(t('markdown.truncated')), flat.slice(-40));
  assert.ok(flat.length < 210_000);
});

domTest('a reply renders real DOM nodes and never injects HTML', (t) => {
  const dom = new JSDOM('<!doctype html><div id="reply"></div>');
  t.after(() => dom.window.close());
  const target = dom.window.document.getElementById('reply');
  const md = [
    '# 标题',
    '',
    '**粗** 和 [链接](https://example.com)',
    '',
    '- 一',
    '  - 一.1',
    '',
    '```js',
    'const a = 1',
    '```',
    '',
    '| a | b |',
    '| - | - |',
    '| 1 | 2 |',
    '',
    '<img src=x onerror=alert(1)>',
  ].join('\n');
  assert.equal(renderMarkdown(target, md), true);
  assert.equal(target.querySelector('h1, h2, h3, script, img'), null);
  assert.equal(target.querySelector('.md-heading').textContent, '标题');
  assert.equal(target.querySelector('.md-heading').getAttribute('aria-level'), '3');
  assert.equal(target.querySelector('strong').textContent, '粗');
  assert.equal(target.querySelector('.md-link').textContent, '链接');
  assert.equal(target.querySelector('.md-link').title, 'https://example.com');
  assert.equal(target.querySelectorAll('.md-list').length, 2);
  assert.equal(target.querySelector('.md-pre code').textContent, 'const a = 1');
  assert.equal(target.querySelector('.md-pre').dataset.lang, 'js');
  assert.equal(target.querySelectorAll('.md-table th').length, 2);
  assert.equal(target.querySelectorAll('.md-table tbody td').length, 2);
  assert.equal(target.querySelector('.md-table').getAttribute('tabindex'), '0');
  // Raw HTML survives as inert text; nothing in it becomes an element or a handler.
  assert.equal(target.querySelector('.md-raw').textContent, '<img src=x onerror=alert(1)>');
  assert.equal(target.querySelector('[onerror]'), null);
  assert.equal(target.innerHTML.includes('onerror=alert'), true);
  assert.equal(target.querySelector('.md-raw').children.length, 0);
  // The same text renders once; a new text replaces the old nodes.
  const first = target.firstChild;
  assert.equal(renderMarkdown(target, md), false);
  assert.equal(target.firstChild, first);
  assert.equal(renderMarkdown(target, '只有一句话'), true);
  assert.equal(target.childNodes.length, 1);
  assert.equal(target.textContent, '只有一句话');
});

domTest('a task list keeps its checked state without form controls', (t) => {
  const dom = new JSDOM('<!doctype html><div id="reply"></div>');
  t.after(() => dom.window.close());
  const target = dom.window.document.getElementById('reply');
  renderMarkdown(target, '- [ ] 未完成\n- [x] 已完成');
  assert.equal(target.querySelector('input, checkbox'), null);
  assert.deepEqual([...target.querySelectorAll('.md-task')].map((node) => node.dataset.checked), ['false', 'true']);
});

domTest('table alignment comes from the column spec and a streaming re-render keeps the scroll', (t) => {
  const dom = new JSDOM('<!doctype html><div id="reply"></div>');
  t.after(() => dom.window.close());
  const target = dom.window.document.getElementById('reply');
  renderMarkdown(target, '| 名称 | 数量 | 备注 |\n| :--- | ---: | :---: |\n| 新增 | 1204 | 含游客 |');
  const cells = [...target.querySelectorAll('.md-table tbody td')];
  assert.deepEqual(cells.map((cell) => cell.dataset.align), ['left', 'right', 'center']);
  assert.deepEqual([...target.querySelectorAll('.md-table th')].map((cell) => cell.dataset.align), ['left', 'right', 'center']);
  // A longer reply replaces the nodes; the reader's scroll offset survives.
  target.scrollTop = 90;
  assert.equal(renderMarkdown(target, '| 名称 | 数量 | 备注 |\n| :--- | ---: | :---: |\n| 新增 | 1204 | 含游客 |\n| 留存 | 41% | 次周 |'), true);
  assert.equal(target.scrollTop, 90);
  assert.equal(target.dataset.mdSource.length < 30, true, 'the marker is a short key, not the reply');
});

domTest('deliver-assets renders clickable session-jump cards without fetching local image URLs', () => {
  const { document } = new JSDOM('<!doctype html><div id="reply"></div>').window;
  const source = '结果如下\n\n<deliver-assets>\n<media type="image" src="out/chart.png" caption="趋势图" />\n<media type="file" src="out/report.md" />\n</deliver-assets>';
  const clicked = [];
  const reply = document.getElementById('reply');
  renderMarkdown(reply, source, { sessionId: 's-1', onOpenSession: () => clicked.push('s-1') });
  assert.equal(reply.querySelectorAll('img').length, 0);
  assert.equal(reply.innerHTML.includes('/api/session-asset'), false);
  const cards = [...reply.querySelectorAll('button.md-delivery-file')];
  assert.equal(cards.length, 2);
  assert.deepEqual(cards.map((card) => [card.querySelector('span').textContent, card.querySelector('small')?.textContent]),
    [['趋势图', 'chart.png'], ['report.md', undefined]]);
  assert.equal(cards[0].type, 'button');
  cards[1].click();
  assert.deepEqual(clicked, ['s-1'], 'the session opens inside the click gesture');
  const inert = document.createElement('div');
  renderMarkdown(inert, source, { sessionId: 's-1' });
  assert.equal(inert.querySelectorAll('button').length, 0);
  assert.equal(inert.querySelectorAll('div.md-delivery-file').length, 2);
  assert.equal(inert.querySelectorAll('img').length, 0);
  assert.equal(markdownToPlainText(source), `结果如下\n${t('markdown.image', { alt: t('markdown.imageAlt', { alt: '趋势图' }) })} · report.md`);
});

domTest('deliver-assets after a single newline still renders cards; quoted in code it stays literal', () => {
  const { document } = new JSDOM('<!doctype html><div id="reply"></div>').window;
  const block = '<deliver-assets>\n<media type="file" src="out/report.md" />\n</deliver-assets>';
  const reply = document.getElementById('reply');
  renderMarkdown(reply, `正文\n${block}\n结尾`);
  assert.equal(reply.querySelectorAll('.md-delivery-file').length, 1);
  assert.equal(reply.textContent.includes('<deliver-assets>'), false, 'no raw XML tags');
  assert.equal(reply.textContent.includes('正文'), true);
  assert.equal(reply.textContent.includes('结尾'), true);
  assert.equal(markdownToPlainText(`正文\n${block}`), '正文\nreport.md');
  const oneLine = '<deliver-assets><media type="file" src="out/a.md" /></deliver-assets>';
  const single = document.createElement('div');
  renderMarkdown(single, `正文\n${oneLine}`, { sessionId: 's-1', onOpenSession() {} });
  assert.equal(single.querySelectorAll('button.md-delivery-file').length, 1, 'a one-line block after one newline is a card');
  assert.equal(single.textContent.includes('<deliver-assets>'), false);
  const count = (text) => { const target = document.createElement('div'); renderMarkdown(target, text); return target; };
  assert.equal(count(`正文\n${block}`).querySelectorAll('.md-delivery-file').length, 1);
  for (const quoted of [`\`\`\`xml\n${block}\n\`\`\``, '~~~\n正文\n' + block + '\n~~~', `正文 \`${block}\` 结尾`]) {
    const target = count(quoted);
    assert.equal(target.querySelectorAll('.md-delivery-file').length, 0, quoted);
    assert.equal(target.textContent.includes('<deliver-assets>'), true, quoted);
  }
  const indented = count(`正文\n\n    ${block.replaceAll('\n', '\n    ')}`);
  assert.equal(indented.querySelectorAll('.md-delivery-file').length, 0, 'an indented code block stays code');
  assert.match(indented.querySelector('pre code')?.textContent ?? '', /<deliver-assets>/u);
  const quotedFence = count(`> ~~~xml\n> ${oneLine}\n> ~~~`);
  assert.equal(quotedFence.querySelectorAll('.md-delivery-file').length, 0, 'a blockquoted fence stays code');
  assert.match(quotedFence.querySelector('blockquote pre code')?.textContent ?? '', /<deliver-assets>/u);
  const escaped = count(`正文 \\${oneLine}`);
  assert.equal(escaped.querySelectorAll('.md-delivery-file').length, 0, 'an escaped tag stays literal text');
  assert.equal(escaped.textContent.includes('<deliver-assets>'), true);
  const inQuote = count(`> 引用正文\n> <deliver-assets>\n> <media type="file" src="out/q.md" />\n> </deliver-assets>`);
  assert.equal(inQuote.querySelectorAll('blockquote .md-delivery-file').length, 1, 'a real block in a quote renders inside it');
  const inList = count(`- 列表项\n  <deliver-assets>\n  <media type="file" src="out/l.md" />\n  </deliver-assets>`);
  assert.equal(inList.querySelectorAll('li .md-delivery-file').length, 1, 'a real block in a list item renders inside it');
  for (const trailing of [`${block}\n结尾段落`, `前文\n\n${block}\n结尾 **加粗**`, `<deliver-assets>  \n<media type="file" src="out/br.md" />  \n</deliver-assets>\n结尾`]) {
    const target = count(trailing);
    assert.equal(target.querySelectorAll('.md-delivery-file').length, 1, trailing);
    assert.equal(target.textContent.includes('<deliver-assets>'), false, trailing);
    assert.equal(target.textContent.includes('结尾'), true, trailing);
  }
  for (const literal of [
    `<!--\n${block}\n-->`,
    `<!-- ${oneLine} -->`,
    `<pre>\n${block}\n</pre>`,
    `正文 <pre>${oneLine}</pre> 结尾`,
  ]) {
    const target = count(literal);
    assert.equal(target.querySelectorAll('.md-delivery-file').length, 0, literal);
  }
  const followedByFence = count(`${block}\n\`\`\`xml\n<deliver-assets>\n<media type="file" src="out/example.md" />\n</deliver-assets>\n\`\`\``);
  assert.equal(followedByFence.querySelectorAll('.md-delivery-file').length, 1, 'only the leading genuine block becomes a card');
  assert.match(followedByFence.querySelector('pre code')?.textContent ?? '', /example\.md/u);
  const followedByEscaped = count(`${block}\nExample: \\${oneLine}`);
  assert.equal(followedByEscaped.querySelectorAll('.md-delivery-file').length, 1, 'trailing escaped example stays prose');
  assert.equal(followedByEscaped.textContent.includes('Example: <deliver-assets>'), true);
  const sameLineAfter = count(`${block} 同一行说明`);
  assert.equal(sameLineAfter.querySelectorAll('.md-delivery-file').length, 1, 'prose on the same line after closing tag still renders card');
  assert.equal(sameLineAfter.textContent.includes('同一行说明'), true);
  assert.equal(sameLineAfter.textContent.includes('<deliver-assets>'), false);
  const blankLinesInside = count('<deliver-assets>\n\n<media type="file" src="out/report.md" />\n\n</deliver-assets>\n说明');
  assert.equal(blankLinesInside.querySelectorAll('.md-delivery-file').length, 1, 'blank lines inside block still render card');
  assert.equal(blankLinesInside.textContent.includes('说明'), true);
  const inlineBlankInside = count('前文\n<deliver-assets>\n\n<media type="file" src="out/report.md" />\n\n</deliver-assets> 同行结尾');
  assert.equal(inlineBlankInside.querySelectorAll('.md-delivery-file').length, 1, 'single-newline + blank lines inside + same-line tail');
  assert.equal(inlineBlankInside.textContent.includes('前文'), true);
  assert.equal(inlineBlankInside.textContent.includes('同行结尾'), true);
  for (const refDoc of [
    `[x]: https://example.com\n\n${block}\nHere is [a ref][x]`,
    `${block}\nHere is [a ref][x]\n\n[x]: https://example.com`,
  ]) {
    const rendered = count(refDoc);
    assert.equal(rendered.querySelectorAll('.md-delivery-file').length, 1, refDoc);
    assert.equal(rendered.textContent.includes('[a ref][x]'), false, 'reference link keeps document definition context');
    assert.equal(rendered.querySelector('.md-link')?.textContent, 'a ref');
    assert.equal(rendered.querySelector('.md-link')?.title, 'https://example.com');
  }
  const nestedList = count(`- 外层\n  - 内层\n    ${block.replaceAll('\n', '\n    ')}`);
  assert.equal(nestedList.querySelectorAll('li li .md-delivery-file').length, 1, 'nested 4-space list item renders card');
  // Unclosed <deliver-assets> inside code/escape must never swallow a following genuine block.
  for (const unclosedPrefix of ['`<deliver-assets>`', '```\n<deliver-assets>\n```', '\\<deliver-assets>']) {
    const afterUnclosed = count(`${unclosedPrefix}\n\n${block}`);
    assert.equal(afterUnclosed.querySelectorAll('.md-delivery-file').length, 1, unclosedPrefix);
  }
  // HTML comments or <pre> nested inside an enclosing <div> stay literal (0 cards).
  for (const wrappedLiteral of [`<div>\n<!-- ${oneLine} -->\n</div>`, `<div><pre>${oneLine}</pre></div>`]) {
    assert.equal(count(wrappedLiteral).querySelectorAll('.md-delivery-file').length, 0, wrappedLiteral);
  }
  // Direct list-marker `- <deliver-assets>...` and quoted nested list stay inside `<li>` without creating headings.
  const directMarker = count(`- ${block.replaceAll('\n', '\n  ')}`);
  assert.equal(directMarker.querySelectorAll('li .md-delivery-file').length, 1, 'direct list marker keeps card inside li');
  assert.equal(directMarker.querySelectorAll('.md-heading').length, 0);
  const quotedNestedList = count(`> - 外层\n>   - ${oneLine}`);
  assert.equal(quotedNestedList.querySelectorAll('blockquote li li .md-delivery-file').length, 1, 'quoted nested list keeps card inside li');
  assert.equal(quotedNestedList.querySelectorAll('.md-heading').length, 0);
  // 35 inline delivery blocks all render without hitting an arbitrary 32-block cap.
  const thirtyFive = Array.from({ length: 35 }, (_, idx) => `项 ${idx}\n<deliver-assets><media type="file" src="out/${idx}.md" /></deliver-assets>`).join('\n');
  assert.equal(count(thirtyFive).querySelectorAll('.md-delivery-file').length, 35);
  // Reference links inside GFM tables also resolve document definitions.
  const tableRef = count(`[x]: https://example.com\n\n| 列 |\n| --- |\n| [表内链接][x] |\n\n${oneLine}`);
  assert.equal(tableRef.querySelector('td .md-link')?.textContent, '表内链接');
  assert.equal(tableRef.querySelector('td .md-link')?.title, 'https://example.com');
  // Critical #1: fenced code with internal blank lines (and optional preceding ref definition, or unclosed fence) directly after delivery.
  const fenceWithBlank = count(`[x]: https://example.com\n\n${block}\n\`\`\`js\nconst a = 1;\n\nconst b = 2;\n\`\`\``);
  assert.equal(fenceWithBlank.querySelectorAll('.md-delivery-file').length, 1);
  assert.equal(fenceWithBlank.querySelector('pre code')?.textContent.trim(), 'const a = 1;\n\nconst b = 2;');
  const fenceWithBlankDelivery = count(`${block}\n\`\`\`xml\n<deliver-assets>\n\n<media type="file" src="fake.md" />\n</deliver-assets>\n\`\`\``);
  assert.equal(fenceWithBlankDelivery.querySelectorAll('.md-delivery-file').length, 1, 'fenced delivery with internal blank line stays code');
  assert.equal(fenceWithBlankDelivery.querySelector('pre code')?.textContent.trim(), '<deliver-assets>\n\n<media type="file" src="fake.md" />\n</deliver-assets>', 'fenced code literal whitespace is untouched');
  const inlineCodeAfterBlock = count(`${block}\nExample: \`${oneLine}\``);
  assert.equal(inlineCodeAfterBlock.querySelectorAll('.md-delivery-file').length, 1, 'inline code right after block stays code');
  assert.equal(inlineCodeAfterBlock.querySelector('code.md-code-inline')?.textContent, oneLine);
  const quotedNestedContinuation = count(`> - 外层\n>   - 内层\n>     <deliver-assets>\n>     <media type="file" src="out/qn.md" />\n>     </deliver-assets>`);
  assert.equal(quotedNestedContinuation.querySelectorAll('blockquote li li .md-delivery-file').length, 1, 'quoted nested list continuation keeps card inside blockquote li li');
  const unclosedFenceAfter = count(`[x]: https://example.com\n\n${block}\n\`\`\`js\nconst keep = 1;`);
  assert.match(unclosedFenceAfter.querySelector('pre code')?.textContent ?? '', /const keep = 1;/u);
  // Important #2: adjacent deliveries where the second has internal blank lines render both cards.
  const adjacentBlank = count(`${block}\n<deliver-assets>\n\n<media type="file" src="out/second.md" />\n</deliver-assets>`);
  assert.equal(adjacentBlank.querySelectorAll('.md-delivery-file').length, 2, 'both adjacent deliveries render cards');
  // Important #3: reference definition immediately following a delivery without blank line resolves earlier link.
  const defImmediatelyAfter = count(`Here is [a ref][x] and [x][] and [x]\n\n${block}\n[x]: https://example.com`);
  assert.equal(defImmediatelyAfter.querySelectorAll('.md-delivery-file').length, 1);
  assert.deepEqual([...defImmediatelyAfter.querySelectorAll('.md-link')].map((node) => node.title),
    ['https://example.com', 'https://example.com', 'https://example.com']);
  // Delivery with 1 or 3 internal blank lines followed immediately by inline-code example preserves the inline code.
  for (const blanks of ['\n\n', '\n\n\n\n']) {
    const blankThenInlineCode = count(`<deliver-assets>${blanks}<media type="file" src="out/real.md" />\n</deliver-assets>\nExample: \`${oneLine}\``);
    assert.equal(blankThenInlineCode.querySelectorAll('.md-delivery-file').length, 1);
    assert.equal(blankThenInlineCode.querySelector('code.md-code-inline')?.textContent, oneLine);
  }
  // 50 and 100 consecutive multiline deliveries (with and without internal blank lines) all render in DOM and plain text.
  for (const total of [50, 100]) {
    const many = Array.from({ length: total }, (_, idx) => `<deliver-assets>\n\n<media type="file" src="out/m${idx}.md" />\n</deliver-assets>`).join('\n');
    const renderedMany = count(many);
    assert.equal(renderedMany.querySelectorAll('.md-delivery-file').length, total);
    assert.equal(markdownToPlainText(many).split('\n').length, total);
  }
  // Multiline inline code spanning delivery lines, nested literal elements with internal blank lines, and inline `<code>...</code>` before prose.
  const multilineInlineCode = count(`before \`\n${block}\n\` after`);
  assert.equal(multilineInlineCode.querySelectorAll('.md-delivery-file').length, 0);
  assert.match(multilineInlineCode.querySelector('code.md-code-inline')?.textContent ?? '', /<deliver-assets>/u);
  for (const nestedBlankLiteral of [
    `<div><pre>\n<deliver-assets>\n\n<media type="file" src="fake.md" />\n</deliver-assets>\n</pre></div>`,
    `<div><!--\n<deliver-assets>\n\n<media type="file" src="fake.md" />\n</deliver-assets>\n--></div>`,
    `<code>\n<deliver-assets>\n\n<media type="file" src="fake.md" />\n</deliver-assets>\n</code>`,
  ]) {
    const d = count(nestedBlankLiteral);
    assert.equal(d.querySelectorAll('.md-delivery-file').length, 0, nestedBlankLiteral);
    assert.equal(d.textContent.includes('\n\n<media'), true, nestedBlankLiteral);
  }
  const inlineCodeTagWithTrailingMd = count(`<code>${oneLine}</code> trailing **bold**`);
  assert.equal(inlineCodeTagWithTrailingMd.querySelectorAll('.md-delivery-file').length, 0);
  assert.equal(inlineCodeTagWithTrailingMd.querySelector('strong')?.textContent, 'bold');
  // Invalid deliveries (prose mixed with media, empty tags) produce 0 cards and retain literal text.
  for (const invalidDelivery of [
    '<deliver-assets>prose <media type="file" src="a.md" /></deliver-assets>',
    '<deliver-assets>\nprose\n<media type="file" src="a.md" />\n</deliver-assets>',
    '<deliver-assets></deliver-assets>',
  ]) {
    const d = count(invalidDelivery);
    assert.equal(d.querySelectorAll('.md-delivery-file').length, 0, invalidDelivery);
    assert.equal(markdownToPlainText(invalidDelivery).includes('<deliver-assets>'), true, invalidDelivery);
  }
  // Same-line multiple adjacent deliveries, immediate 4-space indented code, immediate `---` rule, and 5-char fences.
  const sameLineTwo = count(`前文 <deliver-assets>\n\n<media type="file" src="1.md" />\n\n</deliver-assets> 中间 \`x\` ${oneLine} 结尾`);
  assert.deepEqual([...sameLineTwo.querySelectorAll('.md-delivery-file')].map((n) => n.textContent), ['1.md', 'a.md']);
  const followedByIndented = count(`${block}\n    const indented = 1;`);
  assert.equal(followedByIndented.querySelectorAll('.md-delivery-file').length, 1);
  assert.equal(followedByIndented.querySelector('pre code')?.textContent.trim(), 'const indented = 1;');
  const followedByRule = count(`${block}\n---`);
  assert.equal(followedByRule.querySelectorAll('hr.md-rule').length, 1);
  assert.equal(followedByRule.querySelectorAll('.md-heading').length, 0);
  for (const wideFence of ['`````', '~~~~~']) {
    const body = '<deliver-assets>\n\n<media type="file" src="fake.md" />\n</deliver-assets>';
    const d = count(`${block}\n${wideFence}xml\n${body}\n${wideFence}`);
    assert.equal(d.querySelectorAll('.md-delivery-file').length, 1, wideFence);
    assert.equal(d.querySelector('pre code')?.textContent.trim(), body, wideFence);
  }
  assert.equal(markdownToPlainText('```js\na\n\n\n\nb\n```'), 'a\n\n\n\nb');
});

test('subprocess-isolated continuation DOM, plain-text and fuzz corpus passes micromark development assertions within hard timeout', () => {
  const pkgRoot = fileURLToPath(new URL('..', import.meta.url));
  const script = `
    import assert from 'node:assert/strict';
    import { createRequire } from 'node:module';
    import { pathToFileURL } from 'node:url';
    import { unified } from 'unified';
    import remarkParse from 'remark-parse';
    import remarkGfm from 'remark-gfm';
    import remarkDelivery from './tools/remark-delivery.mjs';
    import { markdownToPlainText, renderMarkdown } from './miniapp/client/markdown.mjs';

    let JSDOM = null;
    try { ({ JSDOM } = createRequire(pathToFileURL(process.cwd() + '/package.json'))('jsdom')); } catch { /* Optional outside workspace NODE_PATH. */ }
    const domDoc = JSDOM ? new JSDOM('<!doctype html><div></div>').window.document : null;

    const devParser = unified().use(remarkParse).use(remarkGfm).use(remarkDelivery);
    const one = '<deliver-assets><media type="file" src="report.md" /></deliver-assets>';
    const multi = '<deliver-assets>\\n\\n<media\\n\\n  type="file"\\n  caption="a > b /> c"\\n  src="report.md"\\n/>\\n\\n</deliver-assets>';

    const mustPass = [
      ['First line\\nReport: ' + one, '.md-delivery-file'],
      ['First line\\nReport: ' + one + ' trailing\\nThird line: ' + multi, '.md-delivery-file'],
      ['First line\\n\\tReport: ' + one + ' after', '.md-delivery-file'],
      ['First line\\n    ' + one, '.md-delivery-file'],
      ['[x]: https://example.com\\n    ' + multi + ' [ref][x]', '.md-delivery-file'],
      ['[x]: https://example.com\\nFirst [r1][x]\\nSecond [r2][x]: ' + one + ' [r3][x]', '.md-delivery-file'],
      ['- First line\\n  Report: ' + one, 'li .md-delivery-file'],
      ['- First line\\nReport: ' + one, 'li .md-delivery-file'],
      ['> First line\\n> Report: ' + one, 'blockquote .md-delivery-file'],
      ['> First line\\nReport: ' + one, 'blockquote .md-delivery-file'],
      ['> - \`\`double \` backtick\`\`\\n\\\\\\\\' + one + '\\n<code>' + one + '</code> **after**', 'blockquote li .md-delivery-file'],
    ];
    for (const [md, selector] of mustPass) {
      assert.ok(devParser.parse(md).children.length >= 1, md);
      const plain = markdownToPlainText(md);
      assert.ok(plain.includes('report.md') || plain.includes('a > b /> c'), md);
      if (domDoc) {
        const container = domDoc.createElement('div');
        renderMarkdown(container, md);
        assert.ok(container.querySelectorAll(selector).length >= 1, md);
      }
    }

    let seed = 0x12345678;
    const rand = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 0x100000000; };
    const pick = (arr) => arr[Math.floor(rand() * arr.length)];
    const atoms = [
      'First line', 'Report: ', ' trailing **bold** ', one, multi,
      '<deliver-assets>invalid <media src="d.md"/></deliver-assets>',
      '<deliver-assets></deliver-assets>', '<deliver-assets>', '</deliver-assets>',
      '\`inline ' + one + '\`', '\`unclosed ', '\`\`double \` backtick\`\`',
      '\\\\<deliver-assets>', '\\\\\\\\' + one,
      '<!-- ' + one + ' -->', '<!--\\n\\n' + one + '\\n-->',
      '<pre>' + multi + '</pre>', '<div><pre>\\n' + multi + '\\n</pre></div>',
      '<code>\\n' + multi + '\\n</code>', '<code>' + one + '</code> **after**',
      '<a title="\`">link</a>', '\`\`\`xml\\n' + multi + '\\n\`\`\`',
      '~~~\\nunclosed ' + one, '[ref][x]', '[x]: https://example.com', '---', '===',
    ];
    const seps = ['\\n', '\\r\\n', '\\n\\n', ' ', '\\t', '\\n> ', '\\n- ', '\\n  - ', '\\n    ', '\\n>   - '];
    for (let i = 0; i < 600; i++) {
      const len = 2 + Math.floor(rand() * 10);
      let doc = '';
      for (let k = 0; k < len; k++) doc += (k ? pick(seps) : '') + pick(atoms);
      devParser.parse(doc);
      markdownToPlainText(doc);
    }
  `;
  execFileSync(process.execPath, ['--conditions=development', '--input-type=module', '-e', script], {
    cwd: pkgRoot,
    timeout: 10_000,
    stdio: 'pipe',
  });
});
