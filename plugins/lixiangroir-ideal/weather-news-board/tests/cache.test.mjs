/**
 * 缓存优先渲染的自测。
 *
 * 客户端把缓存的纯计算部分单独放在 <script id="wnb-cache"> 里，这里直接把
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

const match = html.match(/<script id="wnb-cache">([\s\S]*?)<\/script>/);
assert.ok(match, 'index.html 里缺少 <script id="wnb-cache">');
const cacheSource = match[1];

/* 在当前 realm 里跑这段脚本：返回的对象和测试断言用的是同一套原型，
   deepStrictEqual 才能直接比较。 */
vm.runInThisContext(cacheSource, { filename: 'wnb-cache.js' });
const cache = globalThis.WNB_CACHE;
assert.ok(cache, '缓存脚本没有导出 WNB_CACHE');

const NOW = Date.UTC(2026, 10, 30, 12, 0, 0);
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const iso = (offset) => new Date(NOW - offset).toISOString();

function entry(overrides = {}) {
  return {
    savedAt: NOW - 5 * MINUTE,
    weather: { key: '南京|0', data: { city: '南京', current: { temp: 19 } } },
    news: {
      headlines: { data: { items: [{ title: '一条新闻' }] }, updatedAt: iso(5 * MINUTE) },
    },
    stocks: {
      items: [{ code: 'sh000001', price: 3674.49 }],
      watchlist: ['sh000001'],
      updatedAt: iso(2 * MINUTE),
    },
    ...overrides,
  };
}

test('缓存脚本是纯计算，不碰浏览器 API', () => {
  assert.doesNotMatch(cacheSource, /\bdocument\b/);
  assert.doesNotMatch(cacheSource, /\bwindow\b/);
  assert.doesNotMatch(cacheSource, /\blocation\b/);
});

test('页面主脚本确实用到了这一段缓存代码', () => {
  const main = html.slice(html.indexOf('<script id="wnb-cache">'));
  assert.match(main, /WNB_CACHE\.parseCache/);
  assert.match(main, /WNB_CACHE\.pickWeather/);
  assert.match(main, /WNB_CACHE\.pickNews/);
  assert.match(main, /WNB_CACHE\.pickStocks/);
  assert.match(main, /WNB_CACHE\.mergeEntry/);
});

test('天气缓存跟着城市走', () => {
  assert.equal(cache.weatherKey('南京', 0), '南京|0');
  assert.equal(cache.weatherKey('南京', 2), '南京|2');
  assert.equal(cache.weatherKey('杭州', 0), '杭州|0');
  assert.equal(cache.weatherKey('', 0), '|0');
  assert.equal(cache.weatherKey(null, 0), '|0');
  assert.equal(cache.weatherKey(undefined, undefined), '|0');
});

test('没有缓存或者缓存不是 JSON 时当作没有', () => {
  assert.equal(cache.parseCache(null), null);
  assert.equal(cache.parseCache(undefined), null);
  assert.equal(cache.parseCache(''), null);
  assert.equal(cache.parseCache('不是 JSON'), null);
  assert.equal(cache.parseCache('[1,2,3]'), null);
  assert.equal(cache.parseCache('"字符串"'), null);
  assert.equal(cache.parseCache('null'), null);
});

test('缺少保存时间的缓存不认', () => {
  assert.equal(cache.parseCache(JSON.stringify({ weather: { key: 'a|0', data: {} } })), null);
  assert.equal(cache.parseCache(JSON.stringify({ savedAt: '昨天', weather: { key: 'a|0', data: {} } })), null);
  assert.equal(cache.parseCache(JSON.stringify({ savedAt: NaN })), null);
});

test('完好的缓存能解析出来', () => {
  const parsed = cache.parseCache(JSON.stringify(entry()));
  assert.equal(parsed.savedAt, NOW - 5 * MINUTE);
  assert.equal(parsed.weather.key, '南京|0');
  assert.equal(parsed.weather.data.city, '南京');
  assert.equal(parsed.news.headlines.data.items[0].title, '一条新闻');
  assert.equal(parsed.stocks.items[0].code, 'sh000001');
  assert.deepEqual(parsed.stocks.watchlist, ['sh000001']);
});

test('坏掉的部分被丢掉，其余照常解析', () => {
  const parsed = cache.parseCache(
    JSON.stringify({
      savedAt: NOW,
      weather: { data: { city: '南京' } },
      news: { headlines: { updatedAt: iso(0) }, tech: { data: { items: [] } } },
      stocks: { watchlist: ['sh000001'] },
    }),
  );
  assert.equal(parsed.weather, null);
  assert.equal(parsed.news.headlines, undefined);
  assert.equal(parsed.news.tech.data.items.length, 0);
  assert.equal(parsed.stocks, null);
});

test('什么都没有的缓存不认', () => {
  assert.equal(cache.parseCache(JSON.stringify({ savedAt: NOW })), null);
});

test('缓存有多旧能算出来，未来的时间按 0 算', () => {
  assert.equal(cache.ageMs(entry(), NOW), 5 * MINUTE);
  assert.equal(cache.ageMs(entry({ savedAt: NOW + MINUTE }), NOW), 0);
  assert.equal(cache.ageMs(null, NOW), null);
  assert.equal(cache.ageMs({ savedAt: 'x' }, NOW), null);
});

test('多久之前说成人话', () => {
  assert.equal(cache.describeAge(0), '刚刚');
  assert.equal(cache.describeAge(59 * 1000), '刚刚');
  assert.equal(cache.describeAge(60 * 1000), '1 分钟前');
  assert.equal(cache.describeAge(59 * MINUTE), '59 分钟前');
  assert.equal(cache.describeAge(HOUR), '1 小时前');
  assert.equal(cache.describeAge(23 * HOUR), '23 小时前');
  assert.equal(cache.describeAge(DAY), '1 天前');
  assert.equal(cache.describeAge(3 * DAY), '3 天前');
});

test('说不清多久之前时给空字符串', () => {
  assert.equal(cache.describeAge(-1), '');
  assert.equal(cache.describeAge(NaN), '');
  assert.equal(cache.describeAge('5'), '');
  assert.equal(cache.describeAge(null), '');
});

test('过期太久的缓存不再使用', () => {
  assert.equal(cache.isUsable(entry(), NOW), true);
  assert.equal(cache.isUsable(entry({ savedAt: NOW - 7 * DAY }), NOW), true);
  assert.equal(cache.isUsable(entry({ savedAt: NOW - 8 * DAY }), NOW), false);
  assert.equal(cache.isUsable(entry({ savedAt: NOW - 8 * DAY }), NOW, 10 * DAY), true);
  assert.equal(cache.isUsable(null, NOW), false);
});

test('取缓存里的天气，城市对不上就不给', () => {
  const parsed = cache.parseCache(JSON.stringify(entry()));
  assert.equal(cache.pickWeather(parsed, '南京|0').city, '南京');
  assert.equal(cache.pickWeather(parsed, '杭州|0'), null);
  assert.equal(cache.pickWeather(null, '南京|0'), null);
});

test('取缓存里的新闻，按栏目分开', () => {
  const parsed = cache.parseCache(JSON.stringify(entry()));
  assert.equal(cache.pickNews(parsed, 'headlines').data.items[0].title, '一条新闻');
  assert.equal(cache.pickNews(parsed, 'tech'), null);
  assert.equal(cache.pickNews(null, 'headlines'), null);
});

test('取缓存里的行情', () => {
  const parsed = cache.parseCache(JSON.stringify(entry()));
  assert.equal(cache.pickStocks(parsed).items[0].code, 'sh000001');
  assert.equal(cache.pickStocks(null), null);
});

test('新取到的数据并进缓存，没取到的保留旧的', () => {
  const base = cache.parseCache(JSON.stringify(entry()));
  const next = cache.mergeEntry(
    base,
    { weather: { key: '南京|0', data: { city: '南京', current: { temp: 21 } } } },
    NOW,
  );
  assert.equal(next.weather.data.current.temp, 21);
  assert.equal(next.savedAt, NOW);
  assert.equal(next.news.headlines.data.items[0].title, '一条新闻');
  assert.equal(next.stocks.items[0].code, 'sh000001');
});

test('合并不会改到原来的缓存', () => {
  const base = cache.parseCache(JSON.stringify(entry()));
  cache.mergeEntry(base, { news: { tech: { data: { items: [] } } } }, NOW);
  assert.equal(base.news.tech, undefined);
  assert.equal(base.weather.data.current.temp, 19);
});

test('没有旧缓存时也能合并出新的', () => {
  const next = cache.mergeEntry(null, { stocks: { items: [], watchlist: [] } }, NOW);
  assert.equal(next.savedAt, NOW);
  assert.deepEqual(next.news, {});
  assert.equal(next.weather, null);
});

test('新闻栏目留太多时丢掉最旧的那个', () => {
  let base = null;
  for (let i = 0; i < 5; i += 1) {
    base = cache.mergeEntry(
      base,
      { news: { ['tab' + i]: { data: { items: [] }, updatedAt: iso((5 - i) * MINUTE) } } },
      NOW,
    );
  }
  assert.equal(Object.keys(base.news).length, 4);
  assert.equal(base.news.tab0, undefined, '最旧的栏目应该被丢掉');
  assert.ok(base.news.tab4, '新的栏目应该留着');
  const next = cache.mergeEntry(
    base,
    { news: { fresh: { data: { items: [] }, updatedAt: iso(0) } } },
    NOW,
  );
  assert.equal(Object.keys(next.news).length, 4);
  assert.ok(next.news.fresh, '最新写入的栏目不该被丢掉');
  assert.equal(next.news.tab1, undefined, '此时最旧的栏目换成 tab1');
});
