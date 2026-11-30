/**
 * 自选股排序校验的自测。
 *
 * 排序接口只接受现有清单的一个排列：不能借它增删条目、不能重复、不能塞进
 * 清单之外的代码。这里把这些边界都钉死，免得以后改接口时不小心放宽了。
 *
 * 运行（仓库根目录下）：
 *   node --test "plugins/lixiangroir-ideal/weather-news-board/tests/*.test.mjs"
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveReorder } from '../miniapp/node/watchlist-order.mjs';

const CURRENT = ['sh601398', 'sh603927', 'sz002293', 'XAU'];

test('原样提交等于没排序，是合法的', () => {
  assert.deepEqual(resolveReorder(CURRENT, CURRENT), CURRENT);
});

test('调换顺序后拿到新的顺序', () => {
  assert.deepEqual(resolveReorder(['sh603927', 'sh601398', 'sz002293', 'XAU'], CURRENT), [
    'sh603927',
    'sh601398',
    'sz002293',
    'XAU',
  ]);
});

test('整体倒序也是合法的排列', () => {
  assert.deepEqual(resolveReorder(['XAU', 'sz002293', 'sh603927', 'sh601398'], CURRENT), [
    'XAU',
    'sz002293',
    'sh603927',
    'sh601398',
  ]);
});

test('顺序变了但内容一样时返回的是新数组', () => {
  const next = resolveReorder(['sh603927', 'sh601398', 'sz002293', 'XAU'], CURRENT);
  assert.notEqual(next, CURRENT);
  assert.deepEqual(CURRENT, ['sh601398', 'sh603927', 'sz002293', 'XAU'], '不能改动传入的原数组');
});

test('少一个条目不合法', () => {
  assert.equal(resolveReorder(['sh603927', 'sh601398', 'sz002293'], CURRENT), null);
});

test('多一个条目不合法', () => {
  assert.equal(resolveReorder(['sh601398', 'sh603927', 'sz002293', 'XAU', 'sh600000'], CURRENT), null);
});

test('同一个条目出现两次不合法', () => {
  assert.equal(resolveReorder(['sh601398', 'sh601398', 'sz002293', 'XAU'], CURRENT), null);
});

test('塞进清单之外的代码不合法', () => {
  assert.equal(resolveReorder(['sh601398', 'sh600000', 'sz002293', 'XAU'], CURRENT), null);
});

test('用清单里的代码替换掉一个条目不合法', () => {
  assert.equal(resolveReorder(['sh601398', 'sh603927', 'sh601398', 'XAU'], CURRENT), null);
});

test('非数组参数不合法', () => {
  assert.equal(resolveReorder('sh601398', CURRENT), null);
  assert.equal(resolveReorder(null, CURRENT), null);
  assert.equal(resolveReorder(undefined, CURRENT), null);
});

test('参数里的空位按空字符串处理，不会被放行', () => {
  assert.equal(resolveReorder(['sh601398', '', 'sz002293', 'XAU'], CURRENT), null);
  assert.equal(resolveReorder(['sh601398', null, 'sz002293', 'XAU'], CURRENT), null);
});

test('空清单可以接受空排列', () => {
  assert.deepEqual(resolveReorder([], []), []);
  assert.equal(resolveReorder(['sh601398'], []), null);
});

test('非字符串的代码会先转成字符串再比对', () => {
  assert.deepEqual(resolveReorder(['sh601398', 'sh603927', 'sz002293', 'XAU'], CURRENT), CURRENT);
});
