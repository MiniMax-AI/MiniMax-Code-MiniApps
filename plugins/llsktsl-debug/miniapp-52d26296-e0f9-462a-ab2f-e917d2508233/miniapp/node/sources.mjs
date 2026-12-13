// 新闻源与「中国大陆官方媒体」过滤规则。
// 口径：只排除中国大陆官方媒体，其余境外与独立媒体全部保留。

export const NEWS_SOURCES = [
  { id: 'bbc', name: 'BBC 中文', url: 'https://feeds.bbci.co.uk/zhongwen/simp/rss.xml', site: 'https://www.bbc.com/zhongwen/simp' },
  { id: 'dw', name: '德国之声', url: 'https://rss.dw.com/rdf/rss-chi-all', site: 'https://www.dw.com/zh/' },
  { id: 'rfi', name: '法广 RFI', url: 'https://www.rfi.fr/cn/rss', site: 'https://www.rfi.fr/cn/' },
  { id: 'cna', name: '中央社', url: 'https://feeds.feedburner.com/rsscna/intworld', site: 'https://www.cna.com.tw/list/aopl.aspx' },
  { id: 'nyt', name: '纽约时报中文网', url: 'https://cn.nytimes.com/rss.html', site: 'https://cn.nytimes.com' },
  {
    id: 'gnews',
    name: 'Google 新闻聚合',
    url: 'https://news.google.com/rss?hl=zh-CN&gl=CN&ceid=CN:zh-Hans',
    site: 'https://news.google.com/?hl=zh-CN&gl=CN&ceid=CN:zh-Hans',
    aggregate: true
  }
];

// 中央级官方媒体与机构名称。
export const OFFICIAL_NAMES = [
  '新华社', '新华网', '新华每日电讯', '人民日报', '人民日报海外版', '人民网', '央视新闻', '央视网', '央视财经',
  '中国新闻网', '中新网', '中新经纬', '中国新闻周刊', '环球时报', '环球网', '光明日报', '光明网', '经济日报',
  '中国经济网', '科技日报', '中国日报', '中国日报网', '解放军报', '中国军网', '求是', '求是网', '央广网',
  '中国广播网', '国际在线', '中国网', '参考消息', '人民政协报', '中国青年报', '中青在线', '农民日报', '工人日报',
  '法治日报', '检察日报', '证券日报', '上海证券报', '中国证券报', '学习强国', '半月谈', '瞭望', '瞭望东方周刊',
  '中国台湾网', '中国西藏网', '中国新疆网', '中国社会科学网', '党建网', '红旗文稿', '宣讲家网', '理论中国',
  '中国政府网', '共产党员网', '中国气象局', '中国地震台网', '中央纪委国家监委', '最高人民检察院', '最高人民法院',
  '全国人大', '全国政协', '外交部', '商务部', '财政部', '教育部', '公安部', '国防部', '国家发改委', '国家统计局',
  '海关总署', '中国人民银行', '工业和信息化部', '国务院新闻办公室', '国务院国资委', '农业农村部', '交通运输部',
  '国家卫健委', '国家能源局',
  // 省市级党报与机关报
  '北京日报', '解放日报', '文汇报', '新民晚报', '天津日报', '河北日报', '山西日报', '内蒙古日报', '辽宁日报',
  '吉林日报', '黑龙江日报', '新华日报', '浙江日报', '安徽日报', '福建日报', '江西日报', '大众日报', '河南日报',
  '湖北日报', '湖南日报', '南方日报', '羊城晚报', '广西日报', '海南日报', '重庆日报', '四川日报', '贵州日报',
  '云南日报', '西藏日报', '陕西日报', '甘肃日报', '青海日报', '宁夏日报', '新疆日报', '兵团日报', '长江日报',
  '成都日报', '广州日报', '深圳特区报', '杭州日报', '南京日报', '济南日报', '青岛日报', '厦门日报', '福州日报',
  '长沙晚报', '郑州晚报',
  // 英文官方媒体
  'Xinhua', 'People\'s Daily', 'China Daily', 'Global Times', 'CCTV', 'CGTN', 'CNR', 'CRI'
];

// 官方媒体域名（精确匹配或作为子域后缀）。
export const OFFICIAL_DOMAINS = [
  'news.cn', 'xinhuanet.com', 'xinhuanet.cn', 'people.com.cn', 'people.cn', 'cctv.com', 'cctv.cn', 'chinanews.com',
  'chinanews.com.cn', 'globaltimes.cn', 'gmw.cn', 'ce.cn', 'stdaily.com', 'chinadaily.com.cn', 'chinadaily.com',
  'qstheory.cn', '81.cn', 'cnr.cn', 'cri.cn', 'cgtn.com', 'china.com.cn', 'gov.cn', 'cankaoxiaoxi.com',
  'banyuetan.org', '12371.cn', 'xuexi.cn', 'cnjiwang.com', 'scol.com.cn', 'infomorning.com', 'cyol.com',
  'workercn.cn', 'farmer.com.cn', 'legaldaily.com.cn', 'spp.gov.cn', 'court.gov.cn', 'npc.gov.cn', 'cppcc.gov.cn',
  'mfa.gov.cn', 'mofcom.gov.cn', 'mof.gov.cn', 'moe.gov.cn', 'mps.gov.cn', 'mod.gov.cn', 'ndrc.gov.cn',
  'stats.gov.cn', 'customs.gov.cn', 'pbc.gov.cn', 'cma.gov.cn', 'weather.com.cn', 'ecns.cn'
];

// 「XX日报」形式的地方党报（1-3 个汉字 + 日报），如「湖北日报」「内蒙古日报」。
const DAILY_PATTERN = /^[\u4e00-\u9fa5]{1,3}日报$/;

/**
 * 判断一个来源是否属于被排除的中国大陆官方媒体。
 * @param {{ name?: string | null, domain?: string | null }} source
 * @returns {boolean}
 */
export function isOfficialSource(source) {
  const name = (source?.name || '').trim();
  const domain = (source?.domain || '').trim().toLowerCase().replace(/^www\./, '');
  if (name) {
    if (OFFICIAL_NAMES.some((official) => name === official || name.includes(official))) return true;
    if (DAILY_PATTERN.test(name)) return true;
  }
  if (domain) {
    if (domain === 'gov.cn' || domain.endsWith('.gov.cn')) return true;
    if (OFFICIAL_DOMAINS.some((official) => domain === official || domain.endsWith('.' + official))) return true;
  }
  return false;
}
