/**
 * 抖音短视频流整形。
 *
 * 取数用抖音 app 端的推荐流接口：它一次给一页作品，带文案、作者、视频直链、
 * 封面、时长和点赞数。这里只把它整成页面要的那几项，并且只放行白名单里的 CDN
 * 地址——视频直链是直接交给浏览器播的，不能照抄上游给的任意地址。
 *
 * 纯函数、不碰网络，所以能单独拿去做单元测试。
 */

/** 推荐流接口。 */
export const DOUYIN_FEED_URL = 'https://aweme.snssdk.com/aweme/v1/feed/';

/**
 * app 端的 UA。这个接口认的是 app 端的参数组合，用普通浏览器的 UA 会被挡回来。
 */
export const DOUYIN_APP_UA =
  'com.ss.android.ugc.aweme/110101 (Linux; U; Android 10; zh_CN; SM-G973F; Build/QP1A; tt-ok/3.12.13.1)';

/** 视频与封面允许的 CDN 域名后缀。 */
export const DOUYIN_MEDIA_HOSTS = [
  '.douyinvod.com',
  '.douyincdn.com',
  '.douyinpic.com',
  '.amemv.com',
  '.bytecdn.com',
  '.byteimg.com',
  '.ixigua.com',
  '.zjcdn.com',
];

/** 作品页地址前缀。 */
export const DOUYIN_VIDEO_PAGE = 'https://www.douyin.com/video/';

/**
 * @param {unknown} text
 * @param {number} max
 * @returns {string}
 */
function tidy(text, max) {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/**
 * 只放行白名单里的 https CDN 地址。
 *
 * @param {unknown} value
 * @returns {string}
 */
export function douyinMediaUrl(value) {
  const text = String(value ?? '').trim();
  if (!/^https:\/\//i.test(text)) return '';
  let host = '';
  try {
    host = new URL(text).hostname.toLowerCase();
  } catch {
    return '';
  }
  const allowed = DOUYIN_MEDIA_HOSTS.some((suffix) => host.endsWith(suffix));
  return allowed ? text : '';
}

/**
 * 取第一个能用的 CDN 地址。
 *
 * @param {unknown} list
 * @returns {string}
 */
function firstMediaUrl(list) {
  if (!Array.isArray(list)) return '';
  for (const entry of list) {
    const url = douyinMediaUrl(entry);
    if (url) return url;
  }
  return '';
}

/**
 * 上游 JSON → 短视频条目。
 *
 * 链接一律自己拼成抖音的作品页，不透传上游给的分享地址；视频与封面只认白名单里的
 * CDN。nextCursor 取这一页里最早一条的发布时间，下一页拿它继续往下翻。
 *
 * @param {any} json
 * @returns {{sourceName: string, items: Array<any>, nextCursor: number}}
 */
export function shapeDouyinFeed(json) {
  const list = Array.isArray(json?.aweme_list) ? json.aweme_list : [];
  const items = [];
  const seen = new Set();
  let oldest = 0;
  for (const item of list) {
    const id = String(item?.aweme_id ?? '');
    if (!id || seen.has(id)) continue;
    const video = item?.video ?? {};
    const playUrl = firstMediaUrl(video?.play_addr?.url_list);
    if (!playUrl) continue;
    const cover = firstMediaUrl(video?.cover?.url_list) || firstMediaUrl(video?.origin_cover?.url_list);
    const createdAt = Number(item?.create_time) || 0;
    if (createdAt && (!oldest || createdAt < oldest)) oldest = createdAt;
    seen.add(id);
    items.push({
      id,
      title: tidy(item?.desc, 90) || '抖音视频',
      description: '',
      author: tidy(item?.author?.nickname, 40),
      cover,
      playUrl,
      duration: Math.max(0, Math.round((Number(video?.duration) || Number(item?.duration) || 0) / 1000)),
      likes: Math.max(0, Number(item?.statistics?.digg_count) || 0),
      url: `${DOUYIN_VIDEO_PAGE}${id}`,
      publishedAt: createdAt ? new Date(createdAt * 1000).toISOString() : null,
    });
  }
  if (items.length === 0) throw new Error('douyin_empty');
  return { sourceName: '抖音短视频', items, nextCursor: oldest ? oldest * 1000 : 0 };
}
