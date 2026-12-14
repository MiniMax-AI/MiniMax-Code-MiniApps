/**
 * 自选股按涨跌幅排序的自测。
 *
 * 客户端把排序的纯计算部分单独放在 <script id="wnb-stock-sort"> 里，这里直接把
 * 那一段原样取出来，在 Node 的 vm 里跑——测的就是页面上真正执行的那份代码，
 * 不复制一份实现，也不会出现两边不同步。
 *
 * 运行（仓库根目录下）：
 *   node --test "plugins/lixiangroir-ideal/weather-news-board/tests/*.test.mjs"
 *
 * 用 Node 内置的 node:test 与 node:assert，不引入任何依赖。
 */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const clientPath = fileURLToPath(new URL('../miniapp/client/index.html', import.meta.url));
const html = await readFile(clientPath, 'utf8');

const match = html.match(/<script id="wnb-stock-sort">([\s\S]*?)<\/script>/);
assert.ok(match, 'index.html 里缺少 <script id="wnb-stock-sort">');
const sortSource = match[1];

vm.runInThisContext(sortSource, { filename: 'wnb-stock-sort.js' });
const sort = globalThis.WNB_STOCK_SORT;
assert.ok(sort, '排序脚本没有导出 WNB_STOCK_SORT');

/** 造几条自选股：代码、涨跌幅。 */
function make(...percents) {
  return percents.map((p, i) => ({ code: 'sh60000' + i, changePercent: p }));
}
function codes(items) {
  return items.map((item) => item.code);
}

test('排序脚本是纯计算，不碰浏览器 API', () => {
  assert.doesNotMatch(sortSource, /\bdocument\b/);
  assert.doesNotMatch(sortSource, /\bwindow\b/);
  assert.doesNotMatch(sortSource, /\blocation\b/);
});

test('页面主脚本确实用到了这一段排序代码', () => {
  const main = html.slice(html.indexOf('<script id="wnb-stock-sort">'));
  assert.match(main, /WNB_STOCK_SORT\.sortStocksByChange/);
});

test('涨幅优先：涨得多的排前面', () => {
  const items = make(1.2, 3.4, -0.5);
  assert.deepEqual(codes(sort.sortStocksByChange(items, 'desc')), ['sh600001', 'sh600000', 'sh600002']);
});

test('跌幅优先：跌得多的排前面', () => {
  const items = make(1.2, 3.4, -0.5);
  assert.deepEqual(codes(sort.sortStocksByChange(items, 'asc')), ['sh600002', 'sh600000', 'sh600001']);
});

test('方向不是 asc 时按涨幅处理', () => {
  const items = make(1.2, 3.4, -0.5);
  assert.deepEqual(codes(sort.sortStocksByChange(items, 'desc')), codes(sort.sortStocksByChange(items, undefined)));
  assert.deepEqual(codes(sort.sortStocksByChange(items, 'whatever')), codes(sort.sortStocksByChange(items, 'desc')));
});

test('涨跌幅相同的时候保持原来的先后', () => {
  const items = make(1, 1, 1);
  assert.deepEqual(codes(sort.sortStocksByChange(items, 'desc')), ['sh600000', 'sh600001', 'sh600002']);
  assert.deepEqual(codes(sort.sortStocksByChange(items, 'asc')), ['sh600000', 'sh600001', 'sh600002']);
});

test('取不到行情的条目排在最后', () => {
  const items = [
    { code: 'sh600000', error: 'quote_unavailable' },
    { code: 'sh600001', changePercent: 2 },
    { code: 'sh600002', error: 'quote_unavailable' },
    { code: 'sh600003', changePercent: -1 },
  ];
  assert.deepEqual(codes(sort.sortStocksByChange(items, 'desc')), ['sh600001', 'sh600003', 'sh600000', 'sh600002']);
  assert.deepEqual(codes(sort.sortStocksByChange(items, 'asc')), ['sh600003', 'sh600001', 'sh600000', 'sh600002']);
});

test('没有行情的条目彼此之间也保持原来的先后', () => {
  const items = [
    { code: 'sh600000', error: 'quote_unavailable' },
    { code: 'sh600001', changePercent: 1 },
    { code: 'sh600002', error: 'quote_unavailable' },
  ];
  assert.deepEqual(codes(sort.sortStocksByChange(items, 'desc')), ['sh600001', 'sh600000', 'sh600002']);
});

test('涨跌幅不是数字时当作没有行情', () => {
  const items = [
    { code: 'sh600000', changePercent: 'abc' },
    { code: 'sh600001', changePercent: 2 },
    { code: 'sh600002', changePercent: null },
  ];
  assert.deepEqual(codes(sort.sortStocksByChange(items, 'desc')), ['sh600001', 'sh600000', 'sh600002']);
});

test('空串和没有这个字段也当作没有行情，而不是 0%', () => {
  const items = [
    { code: 'sh600000', changePercent: '' },
    { code: 'sh600001', changePercent: 2 },
    { code: 'sh600002' },
    { code: 'sh600003', changePercent: -1 },
  ];
  assert.deepEqual(codes(sort.sortStocksByChange(items, 'desc')), ['sh600001', 'sh600003', 'sh600000', 'sh600002']);
});

test('字符串形式的涨跌幅照样能比大小', () => {
  const items = [
    { code: 'sh600000', changePercent: '1.5' },
    { code: 'sh600001', changePercent: '2.5' },
  ];
  assert.deepEqual(codes(sort.sortStocksByChange(items, 'desc')), ['sh600001', 'sh600000']);
});

test('空列表与非法入参不报错', () => {
  assert.deepEqual(sort.sortStocksByChange([], 'desc'), []);
  assert.deepEqual(sort.sortStocksByChange(null, 'desc'), []);
  assert.deepEqual(sort.sortStocksByChange('不是数组', 'desc'), []);
});

test('传进来的列表不会被改掉', () => {
  const items = make(1.2, 3.4);
  sort.sortStocksByChange(items, 'desc');
  assert.deepEqual(codes(items), ['sh600000', 'sh600001']);
  assert.notEqual(sort.sortStocksByChange(items, 'desc'), items);
});

test('取涨跌幅的辅助函数', () => {
  assert.equal(sort.changePercentOf({ changePercent: 1.5 }), 1.5);
  assert.equal(sort.changePercentOf({ changePercent: '2' }), 2);
  assert.equal(sort.changePercentOf({ error: 'quote_unavailable' }), null);
  assert.equal(sort.changePercentOf({ changePercent: 'abc' }), null);
  assert.equal(sort.changePercentOf({ changePercent: null }), null);
  assert.equal(sort.changePercentOf({ changePercent: '' }), null);
  assert.equal(sort.changePercentOf({}), null);
  assert.equal(sort.changePercentOf(null), null);
});
