// 选品领域的"平台事实"与纯计算：协议字段、响应形态、销量占位符、本地筛选、粘贴解析。
//
// 全部是纯函数，不发请求、不碰磁盘。这样做的理由很实际：同一个口径（例如
// "月销量 0 不算有销量"、"缺失字段不等于 0"）一旦在编排层、存储层、界面各抄一份，
// 三个月后必然出现"搜索说 0 件、库里却有 300 件"这类无法对账的偏差。
//
// 平台响应有两种形态（实测都存在）：
//   A. {"result": {"data": {"itemList": [...]}}}   结果码是对象，商品数组挂在其下
//   B. {"result": 1, "data": {"itemList": [...]}}  结果码是数字，商品数组挂在顶层 data
// 解析必须两种都吃，并在拿到错误信号时返回空列表——把"接口报错"当成"搜到货"是
// 最难查的一类问题：界面有行、库里没货、日志里全是成功。

/** 选品中心商品列表接口。 */
export const SEARCH_PATH = '/gateway/distribute/match/selection/home/query/item/list';

/** 平台单页条数。翻页结束判定依赖它：不满一页即视为已到底。 */
export const PAGE_SIZE = 20;

/** 单次搜索最多翻几页（与生产基线一致，避免一次点击打穿配额）。 */
export const MAX_PAGES = 5;

/** "全部类目"的 channelId。 */
export const DEFAULT_CHANNEL_ID = 99;

/** 默认月销量门槛：只拦零销量，保证不误伤存量商品。 */
export const MIN_SOLD_DEFAULT = 1;

/** 类目（平台 get/channel/list 的常量表）。 */
export const CATEGORIES = Object.freeze([
  { name: '首页(全部)', channelId: 99 },
  { name: '家居百货', channelId: 9 },
  { name: '零食饮料', channelId: 3 },
  { name: '女装女鞋', channelId: 1 },
  { name: '美妆护肤', channelId: 118 },
  { name: '个护家清', channelId: 6 },
  { name: '营养健康', channelId: 114 },
  { name: '母婴玩具', channelId: 13 },
  { name: '生鲜食品', channelId: 116 },
  { name: '男装男鞋', channelId: 8 },
  { name: '运动户外', channelId: 10 },
  { name: '数码家电', channelId: 4 },
  { name: '珠宝饰品', channelId: 120 },
  { name: '茶叶酒水', channelId: 121 },
  { name: '箱包配饰', channelId: 124 },
  { name: '图书学习', channelId: 125 },
  { name: '花宠园艺', channelId: 126 },
  { name: '童装童鞋', channelId: 127 },
]);

/** 属性筛选项（平台 service/tag/list 的常量表）。 */
export const ITEM_TAGS = Object.freeze([
  { name: '快手优选', code: 'kfx_activity_tag_kfxksyx' },
  { name: '品牌', code: 'distribute_brand_item' },
  { name: '买样后返', code: 'distribute_sample_rule' },
  { name: '包邮', code: 'distribute_free_ship' },
  { name: '退货补运费', code: 'distribute_return_back_freight' },
  { name: '假一赔十', code: 'distribute_fake_one_pay_n' },
  { name: '极速达', code: 'distribute_flash_delivery' },
]);

/**
 * 平台排序档：orderType=0 是综合；其余排序是 orderType=1 + orderVal。
 * 这两段分别对应平台上两个真实字段，不要合并成一个"排序值"。
 */
export const SORTS = Object.freeze([
  { label: '综合排序', orderType: 0, orderVal: 0 },
  { label: '销量', orderType: 1, orderVal: 6 },
  { label: '佣金率', orderType: 1, orderVal: 4 },
  { label: '上架达人数', orderType: 1, orderVal: 7 },
]);

export const DEFAULT_SORT_LABEL = '综合排序';

/** 本地排序档（纯本地计算，不重新请求平台）。 */
export const LOCAL_SORTS = Object.freeze([
  { value: 'platform', label: '默认（平台顺序）' },
  { value: 'price-asc', label: '价格 低→高' },
  { value: 'price-desc', label: '价格 高→低' },
  { value: 'sold-desc', label: '月销 高→低' },
  { value: 'commission-desc', label: '佣金率 高→低' },
]);

const CATEGORY_BY_NAME = new Map(CATEGORIES.map((c) => [c.name, c.channelId]));
const TAG_BY_NAME = new Map(ITEM_TAGS.map((t) => [t.name, t.code]));
const SORT_BY_LABEL = new Map(SORTS.map((s) => [s.label, s]));

/** 类目名 -> channelId；认不出来回落到"全部"，不静默改成别的类目。 */
export function channelIdFor(name) {
  if (typeof name === 'number' && Number.isFinite(name)) return Math.trunc(name);
  const key = String(name ?? '').trim();
  if (!key) return DEFAULT_CHANNEL_ID;
  if (CATEGORY_BY_NAME.has(key)) return CATEGORY_BY_NAME.get(key);
  if (/^\d+$/.test(key)) return Number(key);
  return DEFAULT_CHANNEL_ID;
}

/** 属性名数组 -> code 数组（忽略不认识的项，保留顺序）。 */
export function tagCodesFor(names) {
  const out = [];
  for (const n of Array.isArray(names) ? names : []) {
    const code = TAG_BY_NAME.get(String(n ?? '').trim());
    if (code && !out.includes(code)) out.push(code);
  }
  return out;
}

/** 排序标签 -> {orderType, orderVal}；认不出来回落综合排序。 */
export function sortSpecFor(label) {
  const key = String(label ?? '').trim();
  const found = SORT_BY_LABEL.get(key);
  return found ? { orderType: found.orderType, orderVal: found.orderVal } : { orderType: 0, orderVal: 0 };
}

/** 区间入参归一：只接受有限数字，空串/NaN/null 一律按"未设置"处理。 */
export function rangeBound(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'boolean') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return n;
}

/**
 * 构造搜索请求体。
 *
 * 区间字段是**字符串**（抓包实证），且"未设置"必须整个字段不写——写 0 会被平台
 * 当成"价格 ≥ 0"这类真实过滤条件，看起来一样、结果差很多。
 */
export function buildSearchPayload({
  keyword = '', channelId = DEFAULT_CHANNEL_ID, orderType = 0, orderVal = 0,
  tagCodes = [], priceMin = null, priceMax = null, commissionMin = null,
  commissionMax = null, soldMin = null, soldMax = null, pcursor = 0, pageSize = PAGE_SIZE,
} = {}) {
  const payload = {
    orderType: Number(orderType) || 0,
    channelId: Number(channelId) || DEFAULT_CHANNEL_ID,
    keyWord: String(keyword ?? ''),
    requestType: '1_1',
    pcursor: Math.max(0, Math.trunc(Number(pcursor) || 0)),
    pageSize: Math.max(1, Math.trunc(Number(pageSize) || PAGE_SIZE)),
  };
  if (payload.orderType === 1 && orderVal) payload.orderVal = Number(orderVal);
  if (Array.isArray(tagCodes) && tagCodes.length) payload.itemTagCode = [...tagCodes];

  const put = (key, value) => { if (value !== null) payload[key] = String(value); };
  put('priceStart', rangeBound(priceMin));
  put('priceEnd', rangeBound(priceMax));
  put('rateStart', rangeBound(commissionMin));
  put('rateEnd', rangeBound(commissionMax));
  put('soldCountStart', rangeBound(soldMin));
  put('soldCountEnd', rangeBound(soldMax));
  return payload;
}

// ---------------------------------------------------------------------------
// 响应解析
// ---------------------------------------------------------------------------

const ITEM_LIST_KEYS = ['itemList', 'list', 'items'];
const ITEM_SIGNATURE_KEYS = ['relItemId', 'distributeItemId', 'itemTitle'];
const SUCCESS_TEXTS = new Set(['success', 'ok', 'true']);
const MAX_SCAN_DEPTH = 4;

/** 平台文案是否只是"成功"的回显（这种文案不算错误）。 */
function isSuccessText(text) {
  return SUCCESS_TEXTS.has(String(text).trim().toLowerCase());
}

/** 取第一个非空、且不是成功回显的错误文案。 */
function errorText(resp) {
  if (!resp || typeof resp !== 'object') return null;
  for (const key of ['errorMsg', 'error_msg']) {
    const v = resp[key];
    if (typeof v === 'string' && v.trim() && !isSuccessText(v)) return v.trim();
  }
  return null;
}

/** 业务成功判定：认 bool / 数字 1 / "1" / "true"；结构性取值（对象/数组）交给下方判断。 */
function bizSuccess(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value === 1;
  if (typeof value === 'string') {
    const s = value.trim().toLowerCase();
    return s === '1' || s === 'true';
  }
  return false;
}

/**
 * 响应里是否存在明确的错误信号。
 *
 * 必须放在"找商品数组"之前：平台鉴权失败时 result=109，而错误响应有时仍会带一个
 * 形似商品的数组；先取数组就会把报错当成搜到货。
 */
export function hasErrorSignal(resp) {
  if (!resp || typeof resp !== 'object') return false;
  const result = resp.result;
  if (result !== undefined && result !== null && typeof result !== 'object') {
    if (!bizSuccess(result)) return true;
  }
  if (errorText(resp)) return true;
  // 刻意不看 pickSuccess：那个字段表达的是"选品动作成功与否"，列表查询里出现
  // false 并不代表这次搜索失败（平台会在成功响应的回显里保留上一次动作的结果）。
  // 用 result + errorMsg 两个信号判断，才不会把有货的正常响应当成错误清空。
  return false;
}

/** 取承载商品数组的容器（形态 A / B 归一）。 */
function itemContainer(resp) {
  if (!resp || typeof resp !== 'object') return null;
  const result = resp.result;
  if (result && typeof result === 'object' && !Array.isArray(result)) {
    const data = result.data;
    return data && typeof data === 'object' ? data : null;
  }
  const data = resp.data;
  return data && typeof data === 'object' ? data : null;
}

/** 数组是否"像商品列表"：全部是对象，且至少一个带商品特征键。 */
function looksLikeItems(value) {
  if (!Array.isArray(value) || value.length === 0) return false;
  for (const el of value) if (!el || typeof el !== 'object' || Array.isArray(el)) return false;
  return value.some((el) => ITEM_SIGNATURE_KEYS.some((k) => el[k] !== undefined));
}

/** 结构漂移兜底：按深度优先找"像商品列表"的数组。 */
function findItemsDeep(value, depth = 0, seen = new Set()) {
  if (depth > MAX_SCAN_DEPTH || !value || typeof value !== 'object') return null;
  if (seen.has(value)) return null;
  seen.add(value);
  if (looksLikeItems(value)) return value;
  const children = Array.isArray(value) ? value : Object.values(value);
  for (const child of children) {
    const found = findItemsDeep(child, depth + 1, seen);
    if (found) return found;
  }
  return null;
}

/** 布尔/数字/字符串的「真值」归一：字符串 "0"/"false" 必须是假，不能靠 Boolean("0")。 */
export function isTruthyFlag(v) {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) && v > 0;
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (s === '' || s === '0' || s === 'false') return false;
    if (s === 'true') return true;
    const n = Number(s);
    return Number.isFinite(n) && n > 0;
  }
  return false;
}

/** 把平台原始商品归一成内部结构（字段名与平台一一对应，只改大小写风格）。 */
export function normalizeItem(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const pick = (...keys) => {
    for (const k of keys) {
      const v = raw[k];
      if (v !== undefined && v !== null && v !== '') return v;
    }
    return '';
  };
  const relItemId = raw.relItemId;
  return {
    relItemId: relItemId === undefined || relItemId === null ? '' : String(relItemId),
    distributeItemId: pick('distributeItemId') === '' ? '' : String(pick('distributeItemId')),
    title: String(pick('itemTitle') ?? ''),
    seller: String(pick('sellerName') ?? ''),
    price: String(pick('zkFinalPrice', 'reservePrice') ?? ''),
    commissionRate: String(pick('commissionRate') ?? ''),
    bestCommissionId: String(pick('bestCommissionId') ?? ''),
    profitAmount: String(pick('profitAmount') ?? ''),
    soldCount: String(pick('soldCountThirtyDays') ?? ''),
    imgUrl: String(pick('itemImgUrl') ?? ''),
    isAdded: isTruthyFlag(raw.isAdd) || isTruthyFlag(raw.shelfItemStatus),
    raw,
  };
}

/**
 * 从搜索响应里取商品列表。
 * 业务错误/结构异常一律返回空数组（调用方按"没有结果"处理，不伪造数据）。
 */
export function extractItems(resp) {
  if (!resp || typeof resp !== 'object' || Array.isArray(resp)) return [];
  if (hasErrorSignal(resp)) return [];
  const container = itemContainer(resp);
  if (container) {
    for (const key of ITEM_LIST_KEYS) {
      if (Array.isArray(container[key])) return container[key].map(normalizeItem).filter(Boolean);
    }
  }
  const data = resp.data;
  if (Array.isArray(data)) return data.map(normalizeItem).filter(Boolean);
  const found = findItemsDeep(resp);
  if (!found) return [];
  return found.map(normalizeItem).filter(Boolean);
}

/**
 * 响应分类：items / empty / biz_error / no_body / malformed。
 * 界面用它区分"平台真没有货"与"接口异常"，历史上两者都显示成"已到底"。
 */
export function classifyResponse(resp) {
  if (resp === null || resp === undefined) return 'no_body';
  if (typeof resp !== 'object' || Array.isArray(resp)) return 'malformed';
  if (extractItems(resp).length > 0) return 'items';
  if (hasErrorSignal(resp)) return 'biz_error';
  const container = itemContainer(resp);
  if (container) {
    for (const key of ITEM_LIST_KEYS) if (Array.isArray(container[key])) return 'empty';
  }
  if (Array.isArray(resp.data)) return resp.data.length ? 'items' : 'empty';
  return 'malformed';
}

/** 诊断摘要（限长）：出问题时日志里要能看出平台到底返回了什么。 */
export function summarizeResponse(resp, limit = 160) {
  if (resp === null || resp === undefined) return '响应为空';
  if (typeof resp !== 'object' || Array.isArray(resp)) return '响应不是对象：' + String(typeof resp);
  const parts = ['kind=' + classifyResponse(resp)];
  if (resp.result !== undefined) parts.push('result=' + String(resp.result).slice(0, 24));
  const err = errorText(resp);
  if (err) parts.push('errorMsg=' + err);
  const container = itemContainer(resp);
  if (container) parts.push('keys=' + Object.keys(container).slice(0, 8).join(','));
  return parts.join(' ').slice(0, limit);
}

// ---------------------------------------------------------------------------
// 月销量
// ---------------------------------------------------------------------------

/**
 * 月销量解析。实测形态："1500" / "0" / "-"（平台无销量占位）/ "1,500" / "7.0"。
 * 任何解析不出来的形态都收口成 0——宁可少入库，也不把没销量的货塞进库里。
 */
export function parseSoldCount(value) {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'number') return Number.isFinite(value) ? Math.trunc(value) : 0;
  let s = String(value).trim();
  if (!s || s === '-') return 0;
  s = s.replace(/,/g, '');
  // 防御性支持"万"：平台当前不发这种形态，但一旦开始发，没有这段就会被静默当 0 丢掉大销量商品。
  if (s.endsWith('万')) {
    const n = Number(s.slice(0, -1));
    return Number.isFinite(n) ? Math.trunc(n * 10000) : 0;
  }
  const n = Number(s);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

/**
 * 月销量门槛判定：返回 { ok, reason }，reason ∈ ok / missing / below。
 *
 * 缺键放行：字段不存在是"数据缺口"，不是"销量为零"。把缺键当 0 会一次性废掉
 * 整个存量库；平台占位符 "-" 则确定是 0，按门槛拦下。
 */
export function soldGate(item, minSold = MIN_SOLD_DEFAULT) {
  const threshold = Math.max(0, Math.trunc(Number(minSold) || 0));
  if (!item || typeof item !== 'object' || !('soldCount' in item)) {
    return { ok: true, reason: 'missing' };
  }
  const raw = item.soldCount;
  // 字段在但值为空 = 平台没给数据（normalizeItem 把缺字段落成 ''）。
  // 这是数据缺口，不是「销量为 0」——按 0 拦会把整个存量库废掉。
  if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) {
    return { ok: true, reason: 'missing' };
  }
  const sold = parseSoldCount(raw);
  return sold >= threshold ? { ok: true, reason: 'ok' } : { ok: false, reason: 'below' };
}

// ---------------------------------------------------------------------------
// 本地筛选 / 本地排序（C2）
// ---------------------------------------------------------------------------

/** 区间比较用的数值：无法确认是数字就返回 null（未知），绝不猜成 0。 */
export function toNumber(value) {
  if (value === null || value === undefined || typeof value === 'boolean') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const s = value.trim().replace(/,/g, '');
    if (!s) return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** 月销量数值：缺失/占位视为未知（null），其余复用 parseSoldCount（支持「1.2万」）。 */
function soldValue(value) {
  if (value === null || value === undefined) return null;
  const s = typeof value === 'string' ? value.trim() : value;
  if (s === '' || s === '-') return null;
  return parseSoldCount(value);
}

/**
 * 本地区间筛选（服务端已支持同类区间，这里作为兼容兜底与"纯本地缩小范围"用）。
 *
 * 语义：某个维度只要设了上下限之一，该字段必须能解析成数字，解析不出来视为
 * 不满足区间；一个维度都没设时不做任何解析——否则平台用 "-" 占位的商品会被
 * 静默丢掉（历史缺陷：用户没设任何筛选，却只搜出来 0 条）。
 */
export function filterItems(items, {
  priceMin = null, priceMax = null, commissionMin = null, commissionMax = null,
  soldMin = null, soldMax = null,
} = {}) {
  const list = Array.isArray(items) ? items : [];
  const priceOn = rangeBound(priceMin) !== null || rangeBound(priceMax) !== null;
  const commOn = rangeBound(commissionMin) !== null || rangeBound(commissionMax) !== null;
  const soldOn = rangeBound(soldMin) !== null || rangeBound(soldMax) !== null;
  const pMin = rangeBound(priceMin); const pMax = rangeBound(priceMax);
  const cMin = rangeBound(commissionMin); const cMax = rangeBound(commissionMax);
  const sMin = rangeBound(soldMin); const sMax = rangeBound(soldMax);

  const out = [];
  for (const it of list) {
    if (!it || typeof it !== 'object' || Array.isArray(it)) {
      throw new TypeError('筛选遇到非对象元素：' + (it === null ? 'null' : typeof it));
    }
    if (priceOn) {
      const v = toNumber(it.price);
      if (v === null) continue;
      if (pMin !== null && v < pMin) continue;
      if (pMax !== null && v > pMax) continue;
    }
    if (commOn) {
      const v = toNumber(it.commissionRate);
      if (v === null) continue;
      if (cMin !== null && v < cMin) continue;
      if (cMax !== null && v > cMax) continue;
    }
    if (soldOn) {
      const v = soldValue(it.soldCount);
      if (v === null) continue;
      if (sMin !== null && v < sMin) continue;
      if (sMax !== null && v > sMax) continue;
    }
    out.push(it);
  }
  return out;
}

/**
 * 本地排序档。数值不可确认的商品排在最后——把"未知"排到最前会让人以为它是最高价。
 * 使用稳定排序（按原顺序打平），保证同样的输入两次结果一致。
 */
export function sortItems(items, sortBy = 'platform') {
  const list = Array.isArray(items) ? items : [];
  const key = String(sortBy || 'platform');
  if (key === 'platform') return [...list];
  const field = key === 'price-asc' || key === 'price-desc' ? 'price'
    : (key === 'sold-desc' ? 'soldCount' : (key === 'commission-desc' ? 'commissionRate' : null));
  if (!field) return [...list];
  const dir = (key === 'price-asc') ? 1 : -1;
  const decorated = list.map((it, idx) => ({ it, idx, n: field === 'soldCount' ? soldValue(it ? it.soldCount : null) : toNumber(it ? it[field] : null) }));
  decorated.sort((a, b) => {
    if (a.n === null && b.n === null) return a.idx - b.idx;
    if (a.n === null) return 1;
    if (b.n === null) return -1;
    if (a.n === b.n) return a.idx - b.idx;
    return dir > 0 ? a.n - b.n : b.n - a.n;
  });
  return decorated.map((d) => d.it);
}

// ---------------------------------------------------------------------------
// 粘贴文本解析（C4 链接/ID 导入、C5 固定区批量导入）
// ---------------------------------------------------------------------------

/**
 * 固定区批量 ID：只认纯数字 token（金额前缀、标题、乱码全部丢掉），去重保序。
 * 固定区是"用户钦定要上的货"，宁可少导入，也不要把脏 token 变成对平台的无效请求。
 */
export function parseFixedIdText(text) {
  const out = [];
  const seen = new Set();
  for (const token of String(text ?? '').split(/[,，；;\s]+/)) {
    const t = token.trim();
    if (!t) continue;
    if (!/^\d+$/.test(t)) continue;
    if (seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

/**
 * 链接/ID 导入：从每个 token 里抽取 6 位以上数字串，因此
 * 带查询串的商品页地址（itemId=12345678901）、纯数字 ID（12345678901）、
 * 以及 "/goods/12345678901" 这类路径片段都能命中。
 * 6 位下限是为了把价格尾数、行号、误粘贴的短数字挡在外面。
 */
export function parseLinkOrIdText(text) {
  const out = [];
  const seen = new Set();
  for (const token of String(text ?? '').split(/[,，；;、|\s]+/)) {
    const t = token.trim();
    if (!t) continue;
    const matches = t.match(/\d{6,}/g) || [];
    for (const m of matches) {
      if (seen.has(m)) continue;
      seen.add(m);
      out.push(m);
    }
  }
  return out;
}

/** P3-4：两次搜索查询条件是否一致（换词/换筛选视为新查询，不得沿用旧游标与旧结果）。 */
export function sameSearchQuery(prev, cur) {
  if (!prev || !cur) return false;
  const norm = (v) => (v && typeof v === "object" ? JSON.stringify(v) : String(v ?? ""));
  const keys = ['keyword', 'channelId', 'orderType', 'orderVal', 'tagCodes', 'ranges'];
  return keys.every((k) => norm(prev[k]) === norm(cur[k]));
}

