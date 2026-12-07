import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_WATCHLIST,
  INDEX_ALIASES,
  MAX_WATCHLIST,
  formatPrice,
  formatQuote,
  formatSigned,
  marketOf,
  parseWatchlist,
  pickHeadlines,
  resolveIndexAlias,
  resolveInput,
} from '../miniapp/node/widget-core.mjs';

test('6 位数字按代码段推市场', () => {
  assert.equal(marketOf('600000'), 'sh');
  assert.equal(marketOf('000001'), 'sz');
  assert.equal(marketOf('300750'), 'sz');
  assert.equal(marketOf('430047'), 'bj');
  assert.equal(marketOf('510300'), 'sh');
  assert.equal(marketOf('159915'), 'sz');
});

test('白名单只收 6 位数字、sh/sz/bj 前缀代码和指数名称', () => {
  assert.equal(resolveInput('600519'), 'sh600519');
  assert.equal(resolveInput('sh600519'), 'sh600519');
  assert.equal(resolveInput('SZ000001'), 'sz000001');
  assert.equal(resolveInput('bj430047'), 'bj430047');
  assert.equal(resolveInput('沪深300'), 'sh000300');
  assert.equal(resolveInput(' 创业板指 '), 'sz399006');
});

test('认不出来的输入一律拒绝', () => {
  assert.equal(resolveInput(''), null);
  assert.equal(resolveInput('   '), null);
  assert.equal(resolveInput('平安银行'), null);
  assert.equal(resolveInput('60051'), null);
  assert.equal(resolveInput('6005199'), null);
  assert.equal(resolveInput('http://example.com'), null);
  assert.equal(resolveInput('sh60051x'), null);
  assert.equal(resolveInput('x'.repeat(40)), null);
});

test('指数别名表里的每一条都能解析回自己', () => {
  Object.entries(INDEX_ALIASES).forEach(([name, code]) => {
    assert.equal(resolveInput(name), code);
    assert.equal(resolveIndexAlias(name), code);
  });
});

test('指数名称忽略大小写与中间空白', () => {
  assert.equal(resolveIndexAlias('沪深 300'), 'sh000300');
  assert.equal(resolveIndexAlias('科创50'), 'sh000688');
  assert.equal(resolveIndexAlias('不存在'), null);
});

test('价格固定两位小数并给千位加逗号', () => {
  assert.equal(formatPrice(3664.021), '3,664.02');
  assert.equal(formatPrice(9.1), '9.10');
  assert.equal(formatPrice(-12.345), '-12.35');
  assert.equal(formatPrice('不是数字'), '--');
});

test('带符号的数字按涨跌给正负号', () => {
  assert.equal(formatSigned(1.234), '+1.23');
  assert.equal(formatSigned(-1.236), '-1.24');
  assert.equal(formatSigned(0), '0.00');
});

test('行情带方向，颜色之外还有三角与带符号数字', () => {
  const up = formatQuote({ code: 'sh000001', name: '上证指数', price: 3664.02, change: 12.3, changePercent: 0.34 });
  assert.equal(up.direction, 'up');
  assert.equal(up.priceText, '3,664.02');
  assert.equal(up.changeText, '+12.30');
  assert.equal(up.percentText, '+0.34%');

  const down = formatQuote({ code: 'sh600519', name: '贵州茅台', price: 1500, change: -8.5, changePercent: -0.56 });
  assert.equal(down.direction, 'down');
  assert.equal(down.changeText, '-8.50');
  assert.equal(down.percentText, '-0.56%');

  const flat = formatQuote({ code: 'sh000300', price: 4000, change: 0, changePercent: 0 });
  assert.equal(flat.direction, 'flat');
  assert.equal(flat.changeText, '0.00');
});

test('取不到价格的行情不硬凑一个方向', () => {
  assert.equal(formatQuote({ code: 'sh000001' }), null);
  assert.equal(formatQuote(null), null);
});

test('自选清单丢掉认不出的与重复的', () => {
  assert.deepEqual(parseWatchlist('sh600519 600519 平安银行 沪深300'), [
    'sh600519',
    'sh000300',
  ]);
  assert.deepEqual(parseWatchlist(''), []);
  assert.deepEqual(parseWatchlist(null), []);
});

test('自选清单最多这么多条', () => {
  const many = Array.from({ length: 20 }, (_, index) => String(600000 + index)).join(' ');
  const list = parseWatchlist(many);
  assert.equal(list.length, MAX_WATCHLIST);
});

test('预置清单里的每一条都是合法代码', () => {
  assert.ok(DEFAULT_WATCHLIST.length > 0);
  DEFAULT_WATCHLIST.forEach((code) => {
    assert.equal(resolveInput(code), code);
  });
});

test('新闻条目丢掉没有标题的，并按原顺序截断', () => {
  const items = [
    { title: '第一条', url: 'https://example.com/a', source: '中新网' },
    { title: '   ' },
    { title: '第二条' },
    { title: '第三条' },
  ];
  const picked = pickHeadlines(items, 2);
  assert.equal(picked.length, 2);
  assert.equal(picked[0].title, '第一条');
  assert.equal(picked[1].title, '第二条');
  assert.deepEqual(pickHeadlines(null), []);
});
