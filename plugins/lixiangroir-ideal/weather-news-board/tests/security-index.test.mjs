/**
 * 名称搜索的自测。
 *
 * 这里只测纯函数（上游响应 → 候选、候选排序、本地缓存匹配、别名兜底），不联网；
 * 发请求与缓存由运行时负责。
 *
 * 运行（仓库根目录下）：
 *   node --test "plugins/lixiangroir-ideal/weather-news-board/tests/*.test.mjs"
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  matchCachedEntries,
  normalizeQuery,
  parseSuggestEntries,
  rankSuggestEntries,
  searchSecurityAliases,
} from '../miniapp/node/security-index.mjs';

/**
 * @param {any[]} rows
 */
function suggest(rows) {
  return { QuotationCodeTable: { Data: rows } };
}

const ROWS = [
  { QuoteID: '90.BK0475', Name: '银行Ⅱ', Classify: 'BK' },
  { QuoteID: '1.600000', Name: '浦发银行', Classify: 'AStock' },
  { QuoteID: '1.600015', Name: '华夏银行', Classify: 'AStock' },
  { QuoteID: '0.000001', Name: '平安银行', Classify: 'AStock' },
  { QuoteID: '1.510300', Name: '沪深300ETF华泰柏瑞', Classify: 'Fund' },
  { QuoteID: '1.000300', Name: '沪深300', Classify: 'Index' },
  { QuoteID: '0.399300', Name: '沪深300', Classify: 'Index' },
  { QuoteID: '0.920870', Name: '恒进感应', Classify: 'NEEQ' },
  { QuoteID: '0.872379', Name: '摘牌小蝉', Classify: 'NEEQ' },
  { QuoteID: '107.KSTR', Name: 'KraneShares China Technology', Classify: 'UsStock' },
  { QuoteID: '116.02832', Name: '博时科创50', Classify: 'HK' },
  { QuoteID: '1.600000', Name: '浦发银行', Classify: 'AStock' },
];

test('只保留个股、ETF 与指数', () => {
  const entries = parseSuggestEntries(suggest(ROWS));
  const names = entries.map((entry) => entry.name);
  assert.equal(names.includes('银行Ⅱ'), false);
  assert.equal(names.includes('KraneShares China Technology'), false);
  assert.equal(names.includes('博时科创50'), false);
  assert.equal(names.includes('摘牌小蝉'), false);
});

test('市场前缀按行情号写对', () => {
  const entries = parseSuggestEntries(suggest(ROWS));
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  assert.equal(byName.get('浦发银行').code, 'sh600000');
  assert.equal(byName.get('平安银行').code, 'sz000001');
  assert.equal(byName.get('沪深300ETF华泰柏瑞').code, 'sh510300');
  assert.equal(byName.get('沪深300').code, 'sh000300');
});

test('北交所只收 920 段', () => {
  const entries = parseSuggestEntries(suggest(ROWS));
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  assert.equal(byName.get('恒进感应').code, 'bj920870');
  assert.equal(byName.has('摘牌小蝉'), false);
});

test('同名同码只留一条', () => {
  const entries = parseSuggestEntries(suggest(ROWS));
  assert.equal(entries.filter((entry) => entry.name === '浦发银行').length, 1);
  assert.equal(entries.filter((entry) => entry.name === '沪深300').length, 1);
});

test('响应结构不对时返回空数组', () => {
  assert.deepEqual(parseSuggestEntries(null), []);
  assert.deepEqual(parseSuggestEntries({}), []);
  assert.deepEqual(parseSuggestEntries(suggest('not-an-array')), []);
});

test('名称完全相同的排最前，前缀次之', () => {
  const entries = parseSuggestEntries(suggest(ROWS));
  const hits = rankSuggestEntries(entries, '沪深300');
  assert.equal(hits[0].name, '沪深300');
  assert.equal(hits[1].name, '沪深300ETF华泰柏瑞');
});

test('包含关系按上游顺序排', () => {
  const entries = parseSuggestEntries(suggest(ROWS));
  const hits = rankSuggestEntries(entries, '银行');
  assert.deepEqual(
    hits.slice(0, 3).map((hit) => hit.name),
    ['浦发银行', '华夏银行', '平安银行'],
  );
});

test('本地缓存里也能按名称模糊命中', () => {
  const cached = [
    { code: 'sh600000', name: '浦发银行', kind: 'stock' },
    { code: 'sz000001', name: '平安银行', kind: 'stock' },
    { code: 'sh601398', name: '工商银行', kind: 'stock' },
  ];
  const hits = matchCachedEntries(cached, '银行');
  assert.equal(hits.length, 3);
  assert.equal(hits[0].name, '浦发银行');
  assert.deepEqual(matchCachedEntries(cached, '不存在的品种'), []);
  assert.deepEqual(matchCachedEntries(cached, ''), []);
});

test('缓存里名称短的排在前面', () => {
  const cached = [
    { code: 'sh600000', name: '浦发银行', kind: 'stock' },
    { code: 'sh600001', name: '中国工商银行', kind: 'stock' },
  ];
  assert.equal(matchCachedEntries(cached, '银行')[0].name, '浦发银行');
});

test('候选条数受 limit 限制', () => {
  const entries = parseSuggestEntries(suggest(ROWS));
  assert.equal(rankSuggestEntries(entries, '银行', 2).length, 2);
});

test('索引不可用时用静态别名兜底', () => {
  assert.equal(searchSecurityAliases('沪深300')[0].code, 'sh000300');
  assert.equal(searchSecurityAliases('沪深')[0].name, '沪深300');
  assert.deepEqual(searchSecurityAliases('不存在的品种'), []);
});

test('查询串忽略空白和大小写', () => {
  assert.equal(normalizeQuery(' 沪深300 '), '沪深300');
  assert.equal(normalizeQuery('ETF 华泰'), 'etf华泰');
});
