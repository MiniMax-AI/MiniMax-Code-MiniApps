/**
 * 挂件用到的纯函数：输入白名单、行情整形、自选清单解析。
 *
 * 这里既不碰网络，也不碰文件系统，所以能单独拿去做单元测试；
 * 服务端与页面共用同一份规则，不会各写一套。
 */

/**
 * 指数名称别名 → 带市场前缀的 6 位代码。
 *
 * 指数代码不能靠数字段推市场：000001 在深市是平安银行，在沪市才是上证指数，
 * 000300、000688 也同理，所以这里把市场前缀写死。
 *
 * @type {Record<string, string>}
 */
export const INDEX_ALIASES = {
  上证指数: 'sh000001',
  上证综指: 'sh000001',
  沪指: 'sh000001',
  深证成指: 'sz399001',
  深成指: 'sz399001',
  创业板指: 'sz399006',
  创业板: 'sz399006',
  沪深300: 'sh000300',
  上证50: 'sh000016',
  中证500: 'sh000905',
  中证1000: 'sh000852',
  科创50: 'sh000688',
  北证50: 'bj899050',
};

/** 挂件预置的自选清单：都是指数，第一次打开就有东西看。 */
export const DEFAULT_WATCHLIST = ['sh000001', 'sh000300', 'sz399006', 'sh000688'];

/** 自选清单最多几个。 */
export const MAX_WATCHLIST = 12;

/** @type {Map<string, string>} */
const ALIAS_LOOKUP = new Map(
  Object.entries(INDEX_ALIASES).map(([name, code]) => [name.toLowerCase(), code]),
);

/**
 * 名称 → 带市场前缀的代码。大小写不敏感，忽略中间空白。
 * @param {string} text
 * @returns {string|null}
 */
export function resolveIndexAlias(text) {
  const value = String(text ?? '').replace(/\s+/g, '').toLowerCase();
  if (!value) return null;
  return ALIAS_LOOKUP.get(value) ?? null;
}

/**
 * 6 位数字 → 市场前缀。
 * 沪市 60/68/90（股票、B 股）与 50/51/56/58（基金），
 * 深市 00/30/20（股票、B 股）与 15/16/18（基金），北交所 43/83/87/88。
 * @param {string} digits
 * @returns {string}
 */
export function marketOf(digits) {
  const head = digits.charAt(0);
  if (head === '6' || head === '9') return 'sh';
  if (head === '0' || head === '2' || head === '3') return 'sz';
  if (head === '4' || head === '8') return 'bj';
  if (head === '1') return 'sz';
  if (head === '5') return 'sh';
  return 'sh';
}

/**
 * 白名单解析：只收 6 位数字、sh/sz/bj 前缀，以及上面那批指数名称。
 * 任何其它输入一律拒绝——这条接口不是通用代理。
 * @param {unknown} raw
 * @returns {string|null} 带市场前缀的 6 位代码
 */
export function resolveInput(raw) {
  const value = String(raw ?? '').trim();
  if (!value || value.length > 32) return null;
  const compact = value.replace(/\s+/g, '');
  const lower = compact.toLowerCase();

  const prefixed = /^(sh|sz|bj)([0-9]{6})$/.exec(lower);
  if (prefixed) return `${prefixed[1]}${prefixed[2]}`;

  const alias = resolveIndexAlias(compact);
  if (alias) return alias;

  if (/^[0-9]{6}$/.test(compact)) return `${marketOf(compact)}${compact}`;
  return null;
}

/**
 * 价格显示：固定两位小数，千位加逗号。
 * @param {unknown} value
 * @returns {string}
 */
export function formatPrice(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '--';
  const fixed = Math.abs(number).toFixed(2);
  const [integer, fraction] = fixed.split('.');
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${number < 0 ? '-' : ''}${grouped}.${fraction}`;
}

/**
 * 带符号的数字。涨跌方向同时由 direction 表达，
 * 页面上另有三角与这个带符号的数字，颜色不是唯一线索。
 * @param {unknown} value
 * @param {number} [digits]
 * @returns {string}
 */
export function formatSigned(value, digits = 2) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '--';
  const sign = number > 0 ? '+' : number < 0 ? '-' : '';
  return `${sign}${Math.abs(number).toFixed(digits)}`;
}

/**
 * 行情整形：把上游的原始数值变成带方向与显示文本的形状。
 * @param {any} raw
 * @returns {any|null}
 */
export function formatQuote(raw) {
  const price = Number(raw?.price);
  if (!Number.isFinite(price)) return null;
  const change = Number(raw?.change);
  const percent = Number(raw?.changePercent);
  const safeChange = Number.isFinite(change) ? change : 0;
  const safePercent = Number.isFinite(percent) ? percent : 0;
  return {
    code: String(raw?.code ?? ''),
    name: String(raw?.name ?? ''),
    price,
    change: safeChange,
    changePercent: safePercent,
    direction: safeChange > 0 ? 'up' : safeChange < 0 ? 'down' : 'flat',
    priceText: formatPrice(price),
    changeText: formatSigned(safeChange),
    percentText: `${formatSigned(safePercent)}%`,
    updatedAt: raw?.updatedAt ?? null,
  };
}

/**
 * 自选清单文本 → 代码数组。认不出的丢掉，重复的丢掉，最多 MAX_WATCHLIST 个。
 * @param {unknown} text
 * @returns {string[]}
 */
export function parseWatchlist(text) {
  const list = [];
  const seen = new Set();
  String(text ?? '')
    .split(/[\s,，、]+/)
    .forEach((token) => {
      if (!token) return;
      const code = resolveInput(token);
      if (!code || seen.has(code)) return;
      seen.add(code);
      list.push(code);
    });
  return list.slice(0, MAX_WATCHLIST);
}

/**
 * 新闻条目 → 只留下有标题的那些，按原顺序截断。
 * @param {any} items
 * @param {number} [limit]
 * @returns {Array<{title:string, url:string, source:string, publishedAt:string|null}>}
 */
export function pickHeadlines(items, limit = 8) {
  const list = Array.isArray(items) ? items : [];
  const out = [];
  for (const item of list) {
    const title = String(item?.title ?? '').trim();
    if (!title) continue;
    out.push({
      title,
      url: String(item?.url ?? ''),
      source: String(item?.source ?? ''),
      publishedAt: item?.publishedAt ?? null,
    });
    if (out.length >= limit) break;
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * 天气
 * ------------------------------------------------------------------ */

/**
 * WMO 天气代码 → 中文描述与图标。
 *
 * 预报用 Open-Meteo 的 WMO 编码，和页面里那套本地 SVG 图标一一对应：
 * 太阳、云、雾、雨、雪、雷。认不出的代码就显示「未知」，不硬套一个。
 *
 * @type {Record<number, [string, string]>}
 */
export const WMO_CODES = {
  0: ['晴', 'sun'],
  1: ['大致晴朗', 'sun'],
  2: ['局部多云', 'partly'],
  3: ['阴', 'overcast'],
  45: ['雾', 'fog'],
  48: ['雾凇', 'fog'],
  51: ['小毛毛雨', 'drizzle'],
  53: ['毛毛雨', 'drizzle'],
  55: ['大毛毛雨', 'drizzle'],
  56: ['冻毛毛雨', 'rain'],
  57: ['强冻毛毛雨', 'rain'],
  61: ['小雨', 'rain'],
  63: ['中雨', 'rain'],
  65: ['大雨', 'rain'],
  66: ['冻雨', 'rain'],
  67: ['强冻雨', 'rain'],
  71: ['小雪', 'snow'],
  73: ['中雪', 'snow'],
  75: ['大雪', 'snow'],
  77: ['雪粒', 'snow'],
  80: ['小阵雨', 'rain'],
  81: ['阵雨', 'rain'],
  82: ['强阵雨', 'rain'],
  85: ['小阵雪', 'snow'],
  86: ['阵雪', 'snow'],
  95: ['雷阵雨', 'thunder'],
  96: ['雷阵雨伴冰雹', 'thunder'],
  99: ['强雷阵雨伴冰雹', 'thunder'],
};

/**
 * @param {number|string} code
 * @returns {{desc:string, icon:string}}
 */
export function wmoMeta(code) {
  const entry = WMO_CODES[Number(code)];
  return entry ? { desc: entry[0], icon: entry[1] } : { desc: '未知', icon: 'cloud' };
}

/**
 * Open-Meteo 的预报 → 天气卡要的结构。
 * @param {any} json
 * @param {string} place
 * @param {string} region
 * @returns {any}
 */
export function shapeForecast(json, place, region) {
  const current = json?.current;
  const daily = json?.daily;
  if (!current || !daily || !Array.isArray(daily.time) || daily.time.length === 0) {
    throw new Error('weather_shape');
  }
  const meta = wmoMeta(current.weather_code);
  const forecast = daily.time.slice(0, 3).map((_, index) => {
    const dayMeta = wmoMeta(daily.weather_code?.[index]);
    return {
      label: index === 0 ? '今天' : index === 1 ? '明天' : '后天',
      high: Number(daily.temperature_2m_max?.[index] ?? 0),
      low: Number(daily.temperature_2m_min?.[index] ?? 0),
      probability: Number(daily.precipitation_probability_max?.[index] ?? 0),
      desc: dayMeta.desc,
      icon: dayMeta.icon,
    };
  });
  return {
    place: String(place ?? ''),
    region: String(region ?? ''),
    condition: meta.desc,
    icon: meta.icon,
    temperature: Number(current.temperature_2m ?? 0),
    feelsLike: Number(current.apparent_temperature ?? 0),
    humidity: Number(current.relative_humidity_2m ?? 0),
    windKph: Number(current.wind_speed_10m ?? 0),
    forecast,
    updatedAt: new Date().toISOString(),
  };
}
