/**
 * 「新内容不自动插进来」的自测。
 *
 * 客户端把「要不要先别动画面」的判断单独放在 <script id="wnb-news-update"> 里，
 * 这里直接把那一段原样取出来，在 Node 的 vm 里跑——测的就是页面上真正执行的那份
 * 代码，不复制一份实现，也不会出现两边不同步。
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

const match = html.match(/<script id="wnb-news-update">([\s\S]*?)<\/script>/);
assert.ok(match, 'index.html 里缺少 <script id="wnb-news-update">');
const updateSource = match[1];

/* 在当前 realm 里跑这段脚本：返回的对象和测试断言用的是同一套原型，
   deepStrictEqual 才能直接比较。 */
vm.runInThisContext(updateSource, { filename: 'wnb-news-update.js' });
const update = globalThis.WNB_NEWS_UPDATE;
assert.ok(update, '更新脚本没有导出 WNB_NEWS_UPDATE');

const ITEMS = [
  { url: 'https://example.com/a', title: '第一条' },
  { url: 'https://example.com/b', title: '第二条' },
  { url: 'https://example.com/c', title: '第三条' },
];

test('更新脚本是纯计算，不碰浏览器 API', () => {
  assert.doesNotMatch(updateSource, /\bdocument\b/);
  assert.doesNotMatch(updateSource, /\bwindow\b/);
  assert.doesNotMatch(updateSource, /\blocation\b/);
});

test('页面主脚本确实用到了这一段更新代码', () => {
  const main = html.slice(html.indexOf('<script id="wnb-news-update">'));
  assert.match(main, /WNB_NEWS_UPDATE\.shouldDefer/);
  assert.match(main, /WNB_NEWS_UPDATE\.countNewItems/);
});

test('一条新闻用链接做标识，没有链接就用标题', () => {
  assert.equal(update.itemKey({ url: 'https://example.com/a', title: '甲' }), 'https://example.com/a');
  assert.equal(update.itemKey({ title: '甲' }), '甲');
  assert.equal(update.itemKey({}), '');
  assert.equal(update.itemKey(null), '');
  assert.equal(update.itemKey('字符串'), '');
});

test('数出新的一份里多出来的条目', () => {
  assert.equal(update.countNewItems(ITEMS, ITEMS), 0);
  assert.equal(
    update.countNewItems(ITEMS, ITEMS.concat([{ url: 'https://example.com/d', title: '第四条' }])),
    1,
  );
  assert.equal(
    update.countNewItems(ITEMS, [{ url: 'https://example.com/d' }, { url: 'https://example.com/e' }]),
    2,
  );
});

test('同一批里重复的条目只算一条', () => {
  assert.equal(
    update.countNewItems(ITEMS, [{ url: 'https://example.com/d' }, { url: 'https://example.com/d' }]),
    1,
  );
});

test('没有标识的条目不参与计数', () => {
  assert.equal(update.countNewItems(ITEMS, [{}, { url: '' }, { title: '' }]), 0);
});

test('当前列表不是数组时当作空列表，新的一份每条都算新的', () => {
  assert.equal(update.countNewItems(null, ITEMS), 3);
  assert.equal(update.countNewItems('不是数组', ITEMS), 3);
});

test('新的一份不是数组时数出 0', () => {
  assert.equal(update.countNewItems(ITEMS, null), 0);
  assert.equal(update.countNewItems(ITEMS, '不是数组'), 0);
});

test('画面上还没有内容时不挂起', () => {
  assert.equal(update.shouldDefer([], ITEMS), false);
  assert.equal(update.shouldDefer(null, ITEMS), false);
});

test('有内容、且新的一份多出条目时挂起', () => {
  assert.equal(update.shouldDefer(ITEMS, ITEMS.concat([{ url: 'https://example.com/d' }])), true);
});

test('内容没变时不挂起，顺序变了也不挂起', () => {
  assert.equal(update.shouldDefer(ITEMS, ITEMS), false);
  assert.equal(update.shouldDefer(ITEMS, ITEMS.slice().reverse()), false);
});
