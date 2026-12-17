/**
 * 抖音热搜整形的自测。
 *
 * 运行（仓库根目录下）：
 *   node --test "plugins/lixiangroir-ideal/weather-news-board/tests/*.test.mjs"
 *
 * 用 Node 内置的 node:test 与 node:assert，不引入任何依赖。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { DOUYIN_HOT_URL, shapeDouyinHot } from '../miniapp/node/douyin-hot.mjs';

test('热搜条目整成排名、标题、热度和话题链接', () => {
  const result = shapeDouyinHot({
    data: {
      word_list: [
        {
          word: '和平精英刺激杯突围赛次轮第一日',
          hot_value: 12119067,
          sentence_id: '2814103',
          position: 1,
        },
        { word: ' 抖音热点记忆2026 ', hot_value: 10654115, sentence_id: '2813101', position: 2 },
      ],
    },
  });
  assert.equal(result.sourceName, '抖音热搜');
  assert.equal(result.items.length, 2);
  assert.deepEqual(result.items[0], {
    rank: 1,
    title: '和平精英刺激杯突围赛次轮第一日',
    score: 12119067,
    url: 'https://www.douyin.com/hot/2814103',
  });
  assert.equal(result.items[1].title, '抖音热点记忆2026');
  assert.equal(result.items[1].rank, 2);
  assert.equal(result.items[1].url, 'https://www.douyin.com/hot/2813101');
});

test('没有词条就报错，不硬凑一份榜单', () => {
  assert.throws(() => shapeDouyinHot(null), /douyin_empty/);
  assert.throws(() => shapeDouyinHot({ data: { word_list: [] } }), /douyin_empty/);
  assert.throws(() => shapeDouyinHot({ data: { word_list: [{ word: '  ' }] } }), /douyin_empty/);
});

test('话题 id 缺失时退回热搜首页', () => {
  const result = shapeDouyinHot({ data: { word_list: [{ word: '没有话题 id', hot_value: 1 }] } });
  assert.equal(result.items[0].url, 'https://www.douyin.com/hot');
});

test('取数地址是抖音官方的 https 接口', () => {
  assert.ok(DOUYIN_HOT_URL.startsWith('https://www.douyin.com/'));
});
