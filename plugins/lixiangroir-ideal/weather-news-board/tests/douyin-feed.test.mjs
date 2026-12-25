/**
 * 抖音短视频整形的自测。
 *
 * 运行（仓库根目录下）：
 *   node --test "plugins/lixiangroir-ideal/weather-news-board/tests/*.test.mjs"
 *
 * 用 Node 内置的 node:test 与 node:assert，不引入任何依赖。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DOUYIN_APP_UA,
  DOUYIN_FEED_URL,
  douyinMediaUrl,
  shapeDouyinFeed,
} from '../miniapp/node/douyin-feed.mjs';

const PLAY_URL =
  'https://v95-bj-cold.douyinvod.com/abc123/video/tos/cn/o4gRMEOzrA1A5bJeADBssrgHFQEINEf9pAKrcc/?a=1128&mime_type=video_mp4';
const COVER_URL = 'https://p5-ex-gddgtc-sign.douyinpic.com/tos-cn-i-dy/d12623ef.webp?x-expires=1';

function item(overrides = {}) {
  return {
    aweme_id: '7718293881908956454',
    desc: '  《审判日》 老七的去留  #即梦AI  ',
    create_time: 1796107682,
    author: { nickname: '汪汪喵爸' },
    statistics: { digg_count: 27691 },
    video: {
      duration: 159083,
      cover: { url_list: [COVER_URL] },
      play_addr: { url_list: [PLAY_URL] },
    },
    ...overrides,
  };
}

test('作品整成文案、作者、视频直链、封面、时长和点赞', () => {
  const result = shapeDouyinFeed({ aweme_list: [item()] });
  assert.equal(result.sourceName, '抖音短视频');
  assert.equal(result.items.length, 1);
  const first = result.items[0];
  assert.equal(first.id, '7718293881908956454');
  assert.equal(first.title, '《审判日》 老七的去留 #即梦AI');
  assert.equal(first.author, '汪汪喵爸');
  assert.equal(first.playUrl, PLAY_URL);
  assert.equal(first.cover, COVER_URL);
  assert.equal(first.duration, 159);
  assert.equal(first.likes, 27691);
  assert.equal(first.url, 'https://www.douyin.com/video/7718293881908956454');
});

test('没有可播的视频就报错，不硬凑一份列表', () => {
  assert.throws(() => shapeDouyinFeed(null), /douyin_empty/);
  assert.throws(() => shapeDouyinFeed({ aweme_list: [] }), /douyin_empty/);
  assert.throws(() => shapeDouyinFeed({ aweme_list: [item({ video: {} })] }), /douyin_empty/);
});

test('视频直链只认白名单里的 CDN', () => {
  assert.equal(douyinMediaUrl(PLAY_URL), PLAY_URL);
  assert.equal(douyinMediaUrl(COVER_URL), COVER_URL);
  assert.equal(douyinMediaUrl('https://evil.example.com/x.mp4'), '');
  assert.equal(douyinMediaUrl('https://douyinvod.com.evil.example.com/x.mp4'), '');
  assert.equal(douyinMediaUrl('http://v95-bj-cold.douyinvod.com/x.mp4'), '');
  assert.equal(douyinMediaUrl(''), '');
  assert.equal(douyinMediaUrl(null), '');
});

test('直链不在白名单里的作品被丢掉', () => {
  const bad = item({ video: { duration: 1000, play_addr: { url_list: ['https://evil.example.com/a.mp4'] } } });
  assert.throws(() => shapeDouyinFeed({ aweme_list: [bad] }), /douyin_empty/);
});

test('同一个作品只留一条', () => {
  const result = shapeDouyinFeed({ aweme_list: [item(), item()] });
  assert.equal(result.items.length, 1);
});

test('翻页游标取这一页里最早一条的发布时间', () => {
  const result = shapeDouyinFeed({
    aweme_list: [
      item({ aweme_id: '2', create_time: 1796100000 }),
      item({ aweme_id: '1', create_time: 1796000000 }),
    ],
  });
  assert.equal(result.nextCursor, 1796000000000);
});

test('没有封面就留空，不拿别处的图顶上', () => {
  const result = shapeDouyinFeed({
    aweme_list: [item({ video: { duration: 1000, play_addr: { url_list: [PLAY_URL] } } })],
  });
  assert.equal(result.items[0].cover, '');
  assert.equal(result.items[0].playUrl, PLAY_URL);
});

test('取数走抖音 app 端的接口与 UA', () => {
  assert.ok(DOUYIN_FEED_URL.startsWith('https://aweme.snssdk.com/'));
  assert.ok(DOUYIN_APP_UA.startsWith('com.ss.android.ugc.aweme/'));
});
