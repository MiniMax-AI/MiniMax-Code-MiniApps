/**
 * 抖音热搜整形。
 *
 * 取数用抖音 web 端的热搜接口，给回来的是词条、热度值和话题 id；这里只把它
 * 整成页面要的那几项。纯函数、不碰网络，所以能单独拿去做单元测试。
 */

/** 热搜榜接口：带上 web 端参数，服务端直接给 JSON。 */
export const DOUYIN_HOT_URL =
  'https://www.douyin.com/aweme/v1/web/hot/search/list/?device_platform=webapp&aid=6383&channel=channel_pc_web&detail_list=1';

/** 话题 id 缺失时退回的榜单首页。 */
export const DOUYIN_HOT_PAGE = 'https://www.douyin.com/hot';

/**
 * @param {unknown} text
 * @returns {string}
 */
function tidy(text) {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

/**
 * 上游 JSON → 热搜条目。
 *
 * 链接一律自己拼成抖音的话题页，不透传上游给的地址。
 *
 * @param {any} json
 * @returns {{sourceName: string, items: Array<{rank:number, title:string, score:number, url:string}>}}
 */
export function shapeDouyinHot(json) {
  const list = Array.isArray(json?.data?.word_list) ? json.data.word_list : [];
  const items = list
    .map((item, index) => ({
      rank: Number(item?.position) || index + 1,
      title: tidy(item?.word),
      score: Number(item?.hot_value) || 0,
      url: item?.sentence_id
        ? `https://www.douyin.com/hot/${encodeURIComponent(String(item.sentence_id))}`
        : DOUYIN_HOT_PAGE,
    }))
    .filter((item) => item.title);
  if (items.length === 0) throw new Error('douyin_empty');
  return { sourceName: '抖音热搜', items };
}
