/**
 * 布局算法的自测。
 *
 * 客户端把纯计算部分单独放在 <script id="wnb-layout"> 里，这里直接把那一段
 * 原样取出来，在 Node 的 vm 里跑——测的就是页面上真正执行的那份代码，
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

const match = html.match(/<script id="wnb-layout">([\s\S]*?)<\/script>/);
assert.ok(match, 'index.html 里缺少 <script id="wnb-layout">');
const layoutSource = match[1];

/* 在当前 realm 里跑这段脚本：返回的对象和测试断言用的是同一套原型，
   deepStrictEqual 才能直接比较。 */
vm.runInThisContext(layoutSource, { filename: 'wnb-layout.js' });
const layout = globalThis.WNB_LAYOUT;
assert.ok(layout, '布局脚本没有导出 WNB_LAYOUT');
// 与客户端一致的常量
const MIN_CARD_W = 260;
const BOARD_GAP = 16;

test('布局脚本是纯计算，不碰浏览器 API', () => {
  assert.doesNotMatch(layoutSource, /\bdocument\b/);
  assert.doesNotMatch(layoutSource, /\bwindow\b/);
  assert.doesNotMatch(layoutSource, /\blocation\b/);
});

test('页面主脚本确实用到了这一段布局代码', () => {
  const main = html.slice(html.indexOf('<script id="wnb-layout">'));
  assert.match(main, /WNB_LAYOUT\.layoutColumnsFor/);
  assert.match(main, /WNB_LAYOUT\.shrinkRowToFit/);
  assert.match(main, /WNB_LAYOUT\.clampRowWidths/);
});

test('看板宽度决定列数', () => {
  assert.equal(layout.layoutColumnsFor(320), 1);
  assert.equal(layout.layoutColumnsFor(559), 1);
  assert.equal(layout.layoutColumnsFor(560), 2);
  assert.equal(layout.layoutColumnsFor(899), 2);
  assert.equal(layout.layoutColumnsFor(900), 3);
  assert.equal(layout.layoutColumnsFor(1440), 3);
});

test('列数决定每一行放哪些卡片', () => {
  assert.deepEqual(layout.layoutRowsFor(1), [['weather'], ['stocks'], ['news']]);
  assert.deepEqual(layout.layoutRowsFor(2), [['weather', 'stocks'], ['news']]);
  assert.deepEqual(layout.layoutRowsFor(3), [['weather', 'stocks', 'news']]);
});

test('单卡独占一行时宽度上限就是看板宽度', () => {
  assert.equal(layout.maxCardWidthFor(1052, ['weather'], 'weather', MIN_CARD_W, BOARD_GAP), 1052);
  assert.equal(layout.maxCardWidthFor(719, ['news'], 'news', MIN_CARD_W, BOARD_GAP), 719);
});

test('同一行的宽度上限与处理顺序无关', () => {
  const row = ['weather', 'stocks', 'news'];
  const first = layout.maxCardWidthFor(1052, row, 'weather', MIN_CARD_W, BOARD_GAP);
  const last = layout.maxCardWidthFor(1052, row, 'news', MIN_CARD_W, BOARD_GAP);
  assert.equal(first, 500);
  assert.equal(last, 500);
});

test('两栏时按兄弟卡留出的最小宽度算上限', () => {
  assert.equal(
    layout.maxCardWidthFor(719, ['weather', 'stocks'], 'weather', MIN_CARD_W, BOARD_GAP),
    443,
  );
});

test('宽度上限不会低于最小宽度', () => {
  const row = ['weather', 'stocks', 'news'];
  assert.equal(layout.maxCardWidthFor(300, row, 'weather', MIN_CARD_W, BOARD_GAP), MIN_CARD_W);
  assert.equal(layout.maxCardWidthFor(0, row, 'weather', MIN_CARD_W, BOARD_GAP), MIN_CARD_W);
});

test('放得下的时候不收回任何宽度', () => {
  const sizes = { weather: { w: 300 }, stocks: { w: 300 } };
  const measured = { weather: 300, stocks: 300 };
  const result = layout.shrinkRowToFit(sizes, measured, ['weather', 'stocks'], 1052, BOARD_GAP, 260, null);
  assert.equal(result, null);
});

test('三张卡各 900px 放在 1052px 的栏里等比收成 340px', () => {
  const sizes = { weather: { w: 900 }, stocks: { w: 900 }, news: { w: 900 } };
  const measured = { weather: 900, stocks: 900, news: 900 };
  const result = layout.shrinkRowToFit(
    sizes,
    measured,
    ['weather', 'stocks', 'news'],
    1052,
    BOARD_GAP,
    260,
    null,
  );
  assert.deepEqual(result, { weather: 340, stocks: 340, news: 340 });
});

test('逐张先按比例收进这一行的额度，而不是各夹到同一个上限', () => {
  const sizes = { weather: { w: 900 }, stocks: { w: 600 }, news: { w: 300 } };
  const result = layout.clampRowWidths(
    sizes,
    ['weather', 'stocks', 'news'],
    1052,
    BOARD_GAP,
    MIN_CARD_W,
  );
  /* 超出最小宽度的那部分按 640 : 340 : 40 的比例分掉，
     分到 1052 - 32 = 1020 的额度里，于是是 411 / 340 / 269。 */
  assert.deepEqual(result, { weather: 411, stocks: 340, news: 269 });
  /* 宽窄关系保持住了：谁宽谁还是宽，不会被抹成同一个宽度 */
  assert.notEqual(result.weather, result.stocks);
  assert.notEqual(result.stocks, result.news);
  /* 加起来正好是这一行的额度，一点不多 */
  assert.equal(result.weather + result.stocks + result.news + BOARD_GAP * 2, 1052);
});

test('放得下的时候不动任何一张卡', () => {
  const sizes = { weather: { w: 300 }, stocks: { w: 300 } };
  assert.equal(
    layout.clampRowWidths(sizes, ['weather', 'stocks'], 1052, BOARD_GAP, MIN_CARD_W),
    null,
  );
});

test('页面上的顺序是「先逐张夹紧，再收整行」', () => {
  /* 页面上 clampCardSizes() 先调 clampRowWidths 把这一行收进额度，
     再由 fitCardWidths() 按渲染出来的宽度收整行。
     这里按同样的顺序走一遍，测的就是页面真正执行的两步。 */
  const row = ['weather', 'stocks', 'news'];
  const sizes = { weather: { w: 900 }, stocks: { w: 600 }, news: { w: 300 } };
  const clamped = layout.clampRowWidths(sizes, row, 1052, BOARD_GAP, MIN_CARD_W);
  const after = { weather: { w: 900 }, stocks: { w: 600 }, news: { w: 300 } };
  Object.keys(clamped).forEach((key) => {
    after[key].w = clamped[key];
  });
  /* 夹紧之后渲染出来的宽度就是存下来的宽度 */
  const measured = {
    weather: after.weather.w,
    stocks: after.stocks.w,
    news: after.news.w,
  };
  const result = layout.shrinkRowToFit(after, measured, row, 1052, BOARD_GAP, 260, null);
  /* 夹紧之后这一行已经正好放下，收整行没有活干了 */
  assert.equal(result, null);
  assert.equal(after.weather.w + after.stocks.w + after.news.w + BOARD_GAP * 2, 1052);
});

test('收行这一步本身按各自宽度分摊，不偏向行里的第一张', () => {
  /* 这是收行单独的行为。页面在调它之前已经按比例收过一遍，
     所以 900/600/300 这种状态在页面上不会走到这一步。 */
  const sizes = { weather: { w: 900 }, stocks: { w: 600 }, news: { w: 300 } };
  const measured = { weather: 900, stocks: 600, news: 300 };
  const result = layout.shrinkRowToFit(
    sizes,
    measured,
    ['weather', 'stocks', 'news'],
    1052,
    BOARD_GAP,
    260,
    null,
  );
  /* news 分到的宽度低于最小宽度，按最小宽度 260 收住，
     多出来的部分由另外两张按比例让出，于是是 456 / 304 / 260。 */
  assert.deepEqual(result, { weather: 456, stocks: 304, news: 260 });
});

test('取整之后不差那一像素', () => {
  /* 各自 Math.round 会在除不尽时多出 1 px，看板右边就被裁掉。
     现在用最大余数法取整，总和正好等于该有的宽度。 */
  const sizes = { weather: { w: 500 }, stocks: { w: 400 }, news: { w: 300 } };
  const measured = { weather: 500, stocks: 400, news: 300 };
  const result = layout.shrinkRowToFit(
    sizes,
    measured,
    ['weather', 'stocks', 'news'],
    1052,
    BOARD_GAP,
    260,
    null,
  );
  const total = result.weather + result.stocks + result.news + BOARD_GAP * 2;
  assert.equal(total, 1052, '这一行应该正好放下，不多出 1 px');
});

test('分摊时哪张都不超过最小宽度，溢出只来自真的放不下', () => {
  const sizes = { weather: { w: 700 }, stocks: { w: 350 }, news: { w: 260 } };
  const measured = { weather: 700, stocks: 350, news: 260 };
  const result = layout.shrinkRowToFit(
    sizes,
    measured,
    ['weather', 'stocks', 'news'],
    1052,
    BOARD_GAP,
    260,
    null,
  );
  assert.equal(result.news ?? 260, 260, 'news 已经到最小宽度，不再让');
  assert.equal(result.stocks, 260, 'stocks 让到最小宽度');
  const total =
    (result.weather ?? 700) + (result.stocks ?? 350) + (result.news ?? 260) + BOARD_GAP * 2;
  assert.equal(total, 1052);
});

test('拖动中的那张卡先不动，让兄弟卡片让出空间', () => {
  const sizes = { weather: { w: 900 }, stocks: { w: 900 }, news: { w: 900 } };
  const measured = { weather: 900, stocks: 900, news: 900 };
  const result = layout.shrinkRowToFit(
    sizes,
    measured,
    ['weather', 'stocks', 'news'],
    1052,
    BOARD_GAP,
    260,
    'weather',
  );
  assert.deepEqual(result, { stocks: 260, news: 260 });
});

test('兄弟卡片都到底了才动正在拖动的那张', () => {
  const sizes = { weather: { w: 900 }, stocks: { w: 260 }, news: { w: 260 } };
  const measured = { weather: 900, stocks: 260, news: 260 };
  const result = layout.shrinkRowToFit(
    sizes,
    measured,
    ['weather', 'stocks', 'news'],
    1052,
    BOARD_GAP,
    260,
    'weather',
  );
  assert.deepEqual(result, { weather: 500 });
});

test('已经到最小宽度的卡片不参与分摊', () => {
  const sizes = { weather: { w: 260 }, stocks: { w: 900 } };
  const measured = { weather: 260, stocks: 900 };
  const result = layout.shrinkRowToFit(
    sizes,
    measured,
    ['weather', 'stocks'],
    719,
    BOARD_GAP,
    260,
    null,
  );
  assert.deepEqual(Object.keys(result), ['stocks']);
});

test('没有手动指定宽度的卡片不参与收回', () => {
  const sizes = { weather: { w: null }, stocks: { w: 900 } };
  const measured = { weather: 900, stocks: 900 };
  const result = layout.shrinkRowToFit(
    sizes,
    measured,
    ['weather', 'stocks'],
    719,
    BOARD_GAP,
    260,
    null,
  );
  assert.deepEqual(Object.keys(result), ['stocks']);
});

test('宽度夹在上下限之间并取整', () => {
  assert.equal(layout.clampWidth(500, 260, 450), 450);
  assert.equal(layout.clampWidth(100, 260, 450), 260);
  assert.equal(layout.clampWidth(300, 260, 450), 300);
  assert.equal(layout.clampWidth(300.4, 260, 450), 300);
  assert.equal(layout.clampWidth(300.6, 260, 450), 301);
  assert.equal(layout.clampWidth('x', 260, 450), null);
  assert.equal(layout.clampWidth(Number.NaN, 260, 450), null);
});
