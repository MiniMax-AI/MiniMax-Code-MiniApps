/**
 * 新闻筛选的自测。
 *
 * 客户端把筛选的纯计算部分单独放在 <script id="wnb-news-filter"> 里，这里直接把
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

const match = html.match(/<script id="wnb-news-filter">([\s\S]*?)<\/script>/);
assert.ok(match, 'index.html 里缺少 <script id="wnb-news-filter">');
const filterSource = match[1];

/* 在当前 realm 里跑这段脚本：返回的对象和测试断言用的是同一套原型，
   deepStrictEqual 才能直接比较。 */
vm.runInThisContext(filterSource, { filename: 'wnb-news-filter.js' });
const filter = globalThis.WNB_NEWS_FILTER;
assert.ok(filter, '筛选脚本没有导出 WNB_NEWS_FILTER');

const ITEMS = [
  { title: '央行开展逆回购操作', description: '公开市场净投放 2000 亿元', source: '中新网' },
  { title: 'AI 芯片需求持续升温', description: '算力订单排到明年', source: 'IT之家' },
  { title: '某白酒企业发布新品', description: 'AI 助手参与营销', source: '新浪财经' },
  { title: '新能源汽车销量公布', description: '同比增长 20%', source: '第一财经' },
];

test('筛选脚本是纯计算，不碰浏览器 API', () => {
  assert.doesNotMatch(filterSource, /\bdocument\b/);
  assert.doesNotMatch(filterSource, /\bwindow\b/);
  assert.doesNotMatch(filterSource, /\blocation\b/);
});

test('页面主脚本确实用到了这一段筛选代码', () => {
  const main = html.slice(html.indexOf('<script id="wnb-news-filter">'));
  assert.match(main, /WNB_NEWS_FILTER\.parseFilterQuery/);
  assert.match(main, /WNB_NEWS_FILTER\.filterNewsItems/);
});

test('关键词按空白与中英文标点切分', () => {
  assert.deepEqual(filter.parseFilterQuery('ai 芯片'), ['ai', '芯片']);
  assert.deepEqual(filter.parseFilterQuery('ai,芯片'), ['ai', '芯片']);
  assert.deepEqual(filter.parseFilterQuery('ai，芯片'), ['ai', '芯片']);
  assert.deepEqual(filter.parseFilterQuery('ai;芯片'), ['ai', '芯片']);
  assert.deepEqual(filter.parseFilterQuery('ai；芯片'), ['ai', '芯片']);
  assert.deepEqual(filter.parseFilterQuery('ai、芯片'), ['ai', '芯片']);
});

test('多余的空白被丢掉，空输入得到空列表', () => {
  assert.deepEqual(filter.parseFilterQuery(''), []);
  assert.deepEqual(filter.parseFilterQuery('   '), []);
  assert.deepEqual(filter.parseFilterQuery('\t\n'), []);
  assert.deepEqual(filter.parseFilterQuery('  ai   芯片  '), ['ai', '芯片']);
});

test('同一个词只留一次，忽略大小写差别', () => {
  assert.deepEqual(filter.parseFilterQuery('ai AI Ai'), ['ai']);
  assert.deepEqual(filter.parseFilterQuery('芯片 芯片'), ['芯片']);
});

test('非字符串输入不报错', () => {
  assert.deepEqual(filter.parseFilterQuery(null), []);
  assert.deepEqual(filter.parseFilterQuery(undefined), []);
  assert.deepEqual(filter.parseFilterQuery(42), []);
  assert.deepEqual(filter.parseFilterQuery({}), []);
});

test('参与匹配的文本是标题、摘要和来源名', () => {
  const haystack = filter.filterHaystack(ITEMS[1]);
  assert.ok(haystack.includes('ai 芯片需求持续升温'), haystack);
  assert.ok(haystack.includes('算力订单排到明年'), haystack);
  assert.ok(haystack.includes('it之家'), haystack);
});

test('没有摘要的热榜条目只匹配标题', () => {
  const hot = { title: '热榜第一条', url: 'https://example.com/a' };
  const haystack = filter.filterHaystack(hot);
  assert.ok(haystack.includes('热榜第一条'), haystack);
  assert.equal(filter.filterHaystack(hot).includes('undefined'), false);
});

test('缺字段或不是对象时得到空文本', () => {
  assert.equal(filter.filterHaystack(null), '');
  assert.equal(filter.filterHaystack(undefined), '');
  assert.equal(filter.filterHaystack('字符串'), '');
  assert.equal(filter.filterHaystack({}), '');
});

test('没有关键词时全部匹配', () => {
  assert.equal(filter.matchesFilter('任意文本', []), true);
  assert.equal(filter.matchesFilter('任意文本', null), true);
  assert.equal(filter.matchesFilter('任意文本', undefined), true);
});

test('匹配不区分大小写', () => {
  assert.equal(filter.matchesFilter('ai chip', ['AI']), true);
  assert.equal(filter.matchesFilter('AI chip', ['ai']), true);
  assert.equal(filter.matchesFilter('AI chip', ['Ai']), true);
});

test('多个关键词是"或"的关系', () => {
  assert.equal(filter.matchesFilter('ai chip', ['ai', 'gpu']), true);
  assert.equal(filter.matchesFilter('gpu board', ['ai', 'gpu']), true);
  assert.equal(filter.matchesFilter('weather', ['ai', 'gpu']), false);
});

test('过滤后保留原来的顺序', () => {
  const kept = filter.filterNewsItems(ITEMS, ['ai']);
  assert.deepEqual(kept.map((item) => item.title), ['AI 芯片需求持续升温', '某白酒企业发布新品']);
});

test('摘要里命中也算', () => {
  const kept = filter.filterNewsItems(ITEMS, ['同比增长']);
  assert.deepEqual(kept.map((item) => item.title), ['新能源汽车销量公布']);
});

test('来源名命中也算', () => {
  const kept = filter.filterNewsItems(ITEMS, ['IT之家']);
  assert.deepEqual(kept.map((item) => item.title), ['AI 芯片需求持续升温']);
});

test('没有关键词时原样返回全部条目', () => {
  assert.deepEqual(filter.filterNewsItems(ITEMS, []).length, ITEMS.length);
  assert.deepEqual(filter.filterNewsItems(ITEMS, null).length, ITEMS.length);
});

test('一条都没命中时得到空数组', () => {
  assert.deepEqual(filter.filterNewsItems(ITEMS, ['根本不存在的东西']), []);
});

test('传进来的列表不会被改掉', () => {
  const source = ITEMS.slice();
  filter.filterNewsItems(source, ['ai']);
  assert.deepEqual(source, ITEMS);
  assert.notEqual(filter.filterNewsItems(source, []), source);
});

test('列表不是数组时返回空数组', () => {
  assert.deepEqual(filter.filterNewsItems(null, ['ai']), []);
  assert.deepEqual(filter.filterNewsItems(undefined, ['ai']), []);
  assert.deepEqual(filter.filterNewsItems('不是数组', ['ai']), []);
});
