// 自动采集（D1–D5）的判定层：节奏参数、筛选组拆分、去重与条件过滤、失败分类、游标状态机。
//
// 这一层刻意是纯计算：不发请求、不碰磁盘、不看真实时钟。理由与轮换那层一样——
// 采集里最容易出错的全部是「判定」而不是「请求」：
//   1) 平台对搜索有频率上限，节奏参数一旦被两处各写一份默认值，就会长期漂移
//      （预估按一条节奏、执行按另一条），最终把账号打进风控；
//   2) 同一个商品被反复入库会让货架/讲解对同一件货重复动作，所以去重必须发生在
//      写入之前，而且「已在库」与「本批重复」要能分开计数；
//   3) 连续失败必须收敛：退避有上限、到上限就停或降频，不能把「重试」当成进度；
//   4) 关窗/断网之后要能从游标接着跑，而不是把整轮重扫一遍。

/** 每页条数：与选品搜索同一口径（平台单页条数）。 */
export const PAGE_SIZE = 20;

/**
 * 平台单筛选组的可见深度上限（经验值 ~500 条）+ 余量。
 * 30 页 = 500/20 + 5 页余量，防服务端少给两页就误判「已搜完」。
 */
export const PAGES_PER_GROUP = 30;

/** 连续多少页没有新品就认为本组已饱和（提前结束本组，不空翻）。 */
export const MAX_CONSECUTIVE_NO_NEW = 3;

/** 连续多少个商品级失败要先退避（不是换词），沿用既有实现的阈值。 */
export const MAX_CONSECUTIVE_ERRORS = 5;

/** 连续多少轮本组无新品就换词（真·旧品饱和）。 */
export const MAX_EMPTY_ROUNDS = 2;

/** 整轮白扫之后换词前的等待（毫秒）。 */
export const EMPTY_BACKOFF_MS = 30000;

/** 整轮白扫的递进重试间隔（毫秒）：30 → 60 → 120 → 240 → 300 封顶。 */
export const RETRY_MIN_MS = 30000;
export const RETRY_MAX_MS = 300000;
export const RETRY_FACTOR = 2;

/**
 * 接口整体零数据的升级倍率：首档 60 秒，逐轮 60 → 180 → 600。
 * 超过最后一档仍无数据就换词（此时继续对着同一个词高频请求只会恶化限流）。
 */
export const ZERO_DATA_MULTIPLIERS = Object.freeze([1, 3, 10]);

/** 每词持续时长的可选范围与默认值（小时）。 */
export const HOURS_DEFAULT = 3;
export const HOURS_MIN = 0.1;
export const HOURS_MAX = 168;

/**
 * 节奏默认值（毫秒）。
 *
 * 这些数字对应「用户手工在软件里能改的那几项」，改这里就等于改默认节奏：
 *   searchInterval  翻页间隔（第 1 页不等，第 2 页起等）
 *   collectInterval 每件商品入库前的采集节拍
 *   groupSwitch     换筛选组之前的等待
 *   keywordSwitch   换关键词之前的等待
 *   zeroData        搜索接口整体返空时的首档退避
 *   error          连续异常时的退避
 *
 * **只在这里写一次默认值**：界面显示、预估耗时、实际等待都读同一份，
 * 否则「预计 25 分钟、实际跑 40 分钟」这种账会一直对不上。
 */
export const RHYTHM_DEFAULTS = Object.freeze({
  searchIntervalMs: 2000,
  collectIntervalMs: 12000,
  groupSwitchMs: 12000,
  keywordSwitchMs: 3000,
  zeroDataBackoffMs: 60000,
  errorBackoffMs: 30000,
});

/** 安全下限（毫秒）：只用于提示「低于此值易触发限流」，不夹逼用户取值。 */
export const RHYTHM_SAFE_MS = Object.freeze({
  searchIntervalMs: 1000,
  collectIntervalMs: 10000,
  groupSwitchMs: 10000,
});

/** 单个节奏参数的输入合法上限（秒）：只防手滑，不是业务上限。 */
export const RHYTHM_CEILING_MS = 86400000;

const clampInt = (v, min, max, fallback) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  const i = Math.trunc(n);
  if (i < min) return min;
  if (i > max) return max;
  return i;
};

/** 归一化节奏参数：缺省/非法一律回落默认值（不静默改成 0）。 */
export function normalizeRhythm(input = {}) {
  const src = input && typeof input === 'object' ? input : {};
  const out = {};
  for (const [key, def] of Object.entries(RHYTHM_DEFAULTS)) {
    out[key] = clampInt(src[key], 0, RHYTHM_CEILING_MS, def);
  }
  return out;
}

/** 归一化「每词持续 N 小时」：夹到 [0.1, 168]，非法回落默认 3 小时。 */
export function normalizeHours(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return HOURS_DEFAULT;
  return Math.min(HOURS_MAX, Math.max(HOURS_MIN, n));
}

/** 每词持续时长的毫秒表示。 */
export const dwellMsOf = (hours) => Math.round(normalizeHours(hours) * 3600 * 1000);

// ---------------------------------------------------------------------------
// 拆分采集（D3）：同一关键词按类目/价格带/佣金带拆成多组，各组独立吃平台深度
// ---------------------------------------------------------------------------

export const PRESET = Object.freeze({ OFF: 'off', SMART: 'smart', DEEP: 'deep' });

export const PRESET_META = Object.freeze([
  { value: PRESET.OFF, label: '不拆分（1 组/词）', groupsPerKeyword: 1 },
  { value: PRESET.SMART, label: '智能（价 3 档 × 佣金 12 档）', groupsPerKeyword: 36 },
  { value: PRESET.DEEP, label: '深度（类目 17 × 价 3 档）', groupsPerKeyword: 51 },
]);

/** 价格档（元）。null 表示无上限。 */
export const PRICE_BANDS = Object.freeze([[0, 30], [30, 100], [100, null]]);

/**
 * 佣金档（%）。第二个维度用佣金而不是销量：平台的销量区间筛选是 no-op
 * （不同区间返回同一批商品），佣金区间实测生效。
 */
export const COMMISSION_BANDS = Object.freeze([
  [0, 5], [5, 10], [10, 13], [13, 16], [16, 19], [19, 22],
  [22, 25], [25, 30], [30, 35], [35, 40], [40, 45], [45, 50],
]);

const g = (n) => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2))));

/** 价格档的可读标签。 */
export function priceBandLabel(min, max) {
  if (max === null || max === undefined) return min ? '价≥' + g(min) : '不限价';
  if (min === null || min === undefined || min === 0) return '价<' + g(max);
  return '价' + g(min) + '-' + g(max);
}

/** 佣金档的可读标签（必带 %，否则用户会把佣金率当金额读）。 */
export function commissionBandLabel(min, max) {
  if (max === null || max === undefined) return min ? '佣金≥' + g(min) + '%' : '不限佣金';
  if (min === null || min === undefined || min === 0) return '佣金<' + g(max) + '%';
  return '佣金' + g(min) + '-' + g(max) + '%';
}

/** FNV-1a 32 位：给筛选组派生稳定 key（同 spec 同 key，跨进程一致）。 */
export function groupKeyOf(spec) {
  const text = JSON.stringify(spec, Object.keys(spec).sort());
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return 'g_' + h.toString(16).padStart(8, '0');
}

/**
 * 构造单组 spec。字段与搜索请求体同名词（channelId / priceMin …），
 * 未设置的区间一律**不写键**：写 0 会被平台当成「价格 ≥ 0」这类真实条件。
 */
export function buildGroupSpec({
  channelId = 99, orderType = 0, orderVal = 0, tagCodes = [],
  priceMin = null, priceMax = null, commissionMin = null, commissionMax = null,
} = {}) {
  const spec = { channelId: Number(channelId) || 99, orderType: Number(orderType) || 0 };
  if (Number(orderType) === 1 && orderVal) spec.orderVal = Number(orderVal);
  if (Array.isArray(tagCodes) && tagCodes.length) spec.tagCodes = [...tagCodes];
  for (const [key, val] of [
    ['priceMin', priceMin], ['priceMax', priceMax],
    ['commissionMin', commissionMin], ['commissionMax', commissionMax],
  ]) {
    if (val !== null && val !== undefined && val !== '' && Number.isFinite(Number(val))) spec[key] = Number(val);
  }
  return spec;
}

/** 一组 = { key, label, spec }。label 只用于界面/日志，不参与请求。 */
const makeGroup = (spec, label) => ({ key: groupKeyOf(spec), label, spec });

/**
 * 按预设生成「一个关键词的筛选组序列」。
 *
 *   off   -> 1 组（全部类目 + 综合排序）
 *   smart -> 价格 3 档 × 佣金 12 档 = 36 组
 *   deep  -> 具体类目（默认 17 个）× 价格 3 档 = 51 组
 *
 * 列表顺序即执行顺序。categories 传入 [{name, channelId}]，只取 channelId !== 99 的。
 */
export function buildGroups({
  preset = PRESET.OFF, categories = [], tagCodes = [], channelId = 99, orderType = 0, orderVal = 0,
} = {}) {
  const key = String(preset || PRESET.OFF);
  if (key === PRESET.SMART) {
    const out = [];
    for (const [pmin, pmax] of PRICE_BANDS) {
      for (const [rmin, rmax] of COMMISSION_BANDS) {
        const spec = buildGroupSpec({
          channelId: 99, orderType, orderVal, tagCodes,
          priceMin: pmin, priceMax: pmax, commissionMin: rmin, commissionMax: rmax,
        });
        out.push(makeGroup(spec, priceBandLabel(pmin, pmax) + '+' + commissionBandLabel(rmin, rmax)));
      }
    }
    return out;
  }
  if (key === PRESET.DEEP) {
    const list = (Array.isArray(categories) ? categories : [])
      .map((c) => ({ name: String(c?.name ?? ''), channelId: Number(c?.channelId) }))
      .filter((c) => Number.isFinite(c.channelId) && c.channelId !== 99);
    const cats = list.length ? list : [{ name: '', channelId: 99 }];
    const out = [];
    for (const cat of cats) {
      for (const [pmin, pmax] of PRICE_BANDS) {
        const spec = buildGroupSpec({
          channelId: cat.channelId, orderType, orderVal, tagCodes, priceMin: pmin, priceMax: pmax,
        });
        out.push(makeGroup(spec, (cat.name ? cat.name + ' ' : '类目 ' + cat.channelId + ' ') + priceBandLabel(pmin, pmax)));
      }
    }
    return out;
  }
  const spec = buildGroupSpec({ channelId, orderType, orderVal, tagCodes });
  return [makeGroup(spec, '全部类目+综合排序')];
}

/**
 * 预估一组要跑多久（毫秒）：满页数 × 翻页间隔 + 组间隔。
 *
 * 口径边界（别当上下界用）：只算翻页节流与组间等待，**不含每件商品的入库等待**；
 * 组内提前撞「连续无新品」会更短，每件入库慢会更长。它是参考值。
 */
export function estimateGroupMs({ rhythm = RHYTHM_DEFAULTS, pagesPerGroup = PAGES_PER_GROUP } = {}) {
  const r = normalizeRhythm(rhythm);
  const pages = Math.max(1, Math.trunc(pagesPerGroup) || PAGES_PER_GROUP);
  return Math.max(0, pages - 1) * r.searchIntervalMs;
}

/** 预估一个词跑完所有组要多久（毫秒）。 */
export function estimateKeywordMs({
  groupCount = 1, rhythm = RHYTHM_DEFAULTS, pagesPerGroup = PAGES_PER_GROUP,
} = {}) {
  const n = Math.max(0, Math.trunc(groupCount) || 0);
  if (!n) return 0;
  const r = normalizeRhythm(rhythm);
  return n * estimateGroupMs({ rhythm: r, pagesPerGroup }) + Math.max(0, n - 1) * r.groupSwitchMs;
}

/**
 * 按「每词持续 N 小时」的预算裁剪组序列。
 *
 * 保留前缀（先跑的组必跑），超出预算的尾部组被截掉并报出丢弃数。已有至少一组时
 * 才会截断到 0 —— 否则用户把预算调得很小时会一组都不跑，看起来像坏了。
 */
export function trimToBudget({
  groups = [], budgetMs = 0, rhythm = RHYTHM_DEFAULTS, pagesPerGroup = PAGES_PER_GROUP,
} = {}) {
  const list = Array.isArray(groups) ? groups : [];
  if (!list.length) return { groups: [], dropped: 0 };
  const budget = Number(budgetMs);
  if (!Number.isFinite(budget) || budget <= 0) return { groups: list.slice(), dropped: 0 };
  const r = normalizeRhythm(rhythm);
  const perGroup = estimateGroupMs({ rhythm: r, pagesPerGroup });
  const kept = [];
  let used = 0;
  for (let i = 0; i < list.length; i += 1) {
    const cost = perGroup + (i > 0 ? r.groupSwitchMs : 0);
    if (used + cost > budget && kept.length) return { groups: kept, dropped: list.length - kept.length };
    kept.push(list[i]);
    used += cost;
  }
  return { groups: kept, dropped: 0 };
}

// ---------------------------------------------------------------------------
// 失败分类（D 组的「失败要有分类」）
// ---------------------------------------------------------------------------

/**
 * 采集失败的分类。界面与日志都按同一份分类说话，不各自解释错误文案。
 *
 *   session     登录态失效 —— 必须停线，不能重试（重试只会继续撞 401）
 *   rate_limit  平台限流 —— 可重试，但要按退避拉长间隔
 *   network     网络/超时 —— 可重试
 *   platform    平台明确报错（业务拒绝）—— 重试通常无用，计一次失败后继续下一组
 *   unknown     无法判定 —— 计失败，但不据此停线（信息不足时不动大杠杆）
 */
export const COLLECTION_FAIL = Object.freeze({
  SESSION: 'session',
  RATE_LIMIT: 'rate_limit',
  NETWORK: 'network',
  PLATFORM: 'platform',
  UNKNOWN: 'unknown',
});

export const COLLECTION_FAIL_TEXT = Object.freeze({
  [COLLECTION_FAIL.SESSION]: '登录态失效',
  [COLLECTION_FAIL.RATE_LIMIT]: '被平台限流',
  [COLLECTION_FAIL.NETWORK]: '网络异常',
  [COLLECTION_FAIL.PLATFORM]: '平台拒绝请求',
  [COLLECTION_FAIL.UNKNOWN]: '未知原因',
});

const NETWORK_CODES = new Set(['NETWORK_ERROR', 'TIMEOUT']);

/**
 * 把一次平台调用失败归类。输入是 Result 的 error（含 code / message / extra.status）。
 * 判据只认错误码与 HTTP 状态，不猜文案（文案随平台改动漂移）。
 */
export function classifyCollectionError(error) {
  const code = String(error?.code || '');
  const status = Number(error?.extra?.status);
  const detail = String(error?.message || code || '未知原因').slice(0, 160);
  if (code === 'SESSION_INVALID') {
    return { kind: COLLECTION_FAIL.SESSION, retryable: false, stop: true, detail };
  }
  if (code === 'RATE_LIMITED' || status === 429) {
    return { kind: COLLECTION_FAIL.RATE_LIMIT, retryable: true, stop: false, detail };
  }
  if (NETWORK_CODES.has(code)) {
    return { kind: COLLECTION_FAIL.NETWORK, retryable: true, stop: false, detail };
  }
  if (code === 'PLATFORM_ERROR' || code === 'HTTP_ERROR') {
    return { kind: COLLECTION_FAIL.PLATFORM, retryable: true, stop: false, detail };
  }
  return { kind: COLLECTION_FAIL.UNKNOWN, retryable: true, stop: false, detail };
}

/** 连续异常的退避：指数增长但**封顶**，不会涨到让人以为卡死。 */
export function errorBackoffMs({
  streak = 0, baseMs = RHYTHM_DEFAULTS.errorBackoffMs, capMs = 300000,
} = {}) {
  const base = Math.max(0, Number(baseMs) || 0);
  const cap = Math.max(base, Number(capMs) || 0);
  const s = Math.max(0, Math.floor(Number(streak) || 0));
  if (s <= 0) return base;
  const grown = base * Math.pow(2, Math.min(s, 8));
  return Math.min(cap, Math.max(base, grown));
}

/**
 * 接口整体零数据的升级退避：按「连续零数据轮次」取档（1× / 3× / 10×）。
 * 超出档位按最后一档，由调用方决定是否换词。
 */
export function zeroDataBackoffMs({
  zeroRounds = 0, baseMs = RHYTHM_DEFAULTS.zeroDataBackoffMs,
} = {}) {
  const base = Math.max(0, Number(baseMs) || 0);
  const n = Math.max(1, Math.floor(Number(zeroRounds) || 1));
  const idx = Math.min(n, ZERO_DATA_MULTIPLIERS.length) - 1;
  return base * ZERO_DATA_MULTIPLIERS[idx];
}

/** 整轮白扫之后的换词等待：30 → 60 → 120 → 240 → 300 封顶。 */
export function fullRoundRetryMs({ emptyFullRounds = 0 } = {}) {
  const n = Math.max(0, Math.floor(Number(emptyFullRounds) || 0));
  const grown = RETRY_MIN_MS * Math.pow(RETRY_FACTOR, Math.min(n, 8));
  return Math.min(RETRY_MAX_MS, Math.max(RETRY_MIN_MS, grown));
}

// ---------------------------------------------------------------------------
// 去重 / 条件过滤
// ---------------------------------------------------------------------------

/**
 * 把一个搜索页的商品分成「本批可入库」与「跳过」。
 *
 * 去重判据是 relItemId（分销关系商品）：同一件货换个条件再搜出来，relItemId 不变。
 *   existing  已在本地库（幂等跳过，不产生重复行）
 *   repeated  本批已见过（同一次采集里跨页重复）
 *   invalid   没有可用 ID（缺 relItemId，写进库也没法上车/讲解）
 *
 * **销量门槛不在这里判**：它只有一个实现（本地库写入层），这里再判一次就会出现
 * 「界面说入库了、库里没有」的两套口径。
 */
export function partitionPage(items, { existing = new Set(), seen = new Set() } = {}) {
  const accept = [];
  const duplicate = [];
  const repeated = [];
  const invalid = [];
  const existingSet = existing instanceof Set ? existing : new Set(existing || []);
  const seenSet = seen instanceof Set ? seen : new Set(seen || []);
  for (const it of Array.isArray(items) ? items : []) {
    const rid = String(it?.relItemId ?? '').trim();
    if (!rid) { invalid.push(it); continue; }
    if (existingSet.has(rid)) { duplicate.push(rid); continue; }
    if (seenSet.has(rid)) { repeated.push(rid); continue; }
    seenSet.add(rid);
    accept.push(it);
  }
  return { accept, duplicate, repeated, invalid };
}

// ---------------------------------------------------------------------------
// 采集运行态（游标状态机）
// ---------------------------------------------------------------------------

export const COLLECTION_STATUS = Object.freeze({
  IDLE: 'idle',
  RUNNING: 'running',
  PAUSED: 'paused',
  STOPPED: 'stopped',
});

/** 停止/暂停原因：界面据此给不同引导，而不是一律「出错了」。 */
export const COLLECTION_STOP = Object.freeze({
  MANUAL: 'manual',
  SESSION_INVALID: 'session_invalid',
  TOO_MANY_ERRORS: 'too_many_errors',
  NO_KEYWORDS: 'no_keywords',
  ERROR: 'error',
});

export const COLLECTION_STOP_TEXT = Object.freeze({
  [COLLECTION_STOP.MANUAL]: '用户停止',
  [COLLECTION_STOP.SESSION_INVALID]: '登录态已失效，已停线',
  [COLLECTION_STOP.TOO_MANY_ERRORS]: '连续失败达到上限，已暂停',
  [COLLECTION_STOP.NO_KEYWORDS]: '关键词库为空',
  [COLLECTION_STOP.ERROR]: '执行出错',
});

const emptyFailKinds = () => ({
  session: 0, rate_limit: 0, network: 0, platform: 0, unknown: 0,
});

const emptyStats = () => ({
  fetched: 0, accepted: 0, duplicate: 0, belowMin: 0, invalid: 0, failed: 0,
  groups: 0, rounds: 0, zeroData: 0,
  // 失败按原因分桶：界面要能回答「失败了多少、都是什么原因」，
  // 只给一个总数等于让用户去翻日志。
  failKinds: emptyFailKinds(),
});

const copy = (v) => JSON.parse(JSON.stringify(v ?? null));

/**
 * 采集运行态。无 IO：发请求、写库、排定时器都在调用方。
 *
 * 游标形状（落盘的就是这一份，恢复时原样读回）：
 *   { plan: [{keyword, groups:[{key,label,spec}]}], planIdx, groupIdx, round,
 *     targetStartedAt, zeroRounds, emptyRounds, errorStreak, emptyFullRounds, stats }
 */
export function createCollectionRun({
  now = () => Date.now(), rhythm = RHYTHM_DEFAULTS, hours = HOURS_DEFAULT,
  maxErrors = MAX_CONSECUTIVE_ERRORS, maxEmptyRounds = MAX_EMPTY_ROUNDS,
  pagesPerGroup = PAGES_PER_GROUP,
} = {}) {
  const st = {
    status: COLLECTION_STATUS.IDLE,
    plan: [],
    planIdx: 0,
    groupIdx: 0,
    round: 0,
    targetStartedAt: 0,
    zeroRounds: 0,
    emptyRounds: 0,
    errorStreak: 0,
    emptyFullRounds: 0,
    stats: emptyStats(),
    reason: '',
    stopKind: '',
    startedAt: 0,
    updatedAt: now(),
    ticks: 0,
    lastGroup: null,
    lastError: '',
    waitMs: 0,
  };
  const rhythmNow = normalizeRhythm(rhythm);
  const dwellMs = dwellMsOf(hours);
  const touch = () => { st.updatedAt = now(); };

  const planLen = () => st.plan.length;
  const planOf = (idx) => st.plan[idx] || null;

  const advanceGroup = () => {
    const p = planOf(st.planIdx);
    const count = p && Array.isArray(p.groups) ? p.groups.length : 0;
    st.stats.groups += 1;
    if (!count) return { wrapped: true, groupIdx: 0 };
    if (st.groupIdx + 1 < count) { st.groupIdx += 1; return { wrapped: false, groupIdx: st.groupIdx }; }
    st.groupIdx = 0;
    st.round += 1;
    st.stats.rounds += 1;
    return { wrapped: true, groupIdx: 0 };
  };

  return {
    get status() { return st.status; },
    get keyword() { const p = planOf(st.planIdx); return p ? String(p.keyword || '') : ''; },
    get dwellMs() { return dwellMs; },
    get rhythm() { return { ...rhythmNow }; },

    /** 装载关键词与各自的组序列；索引归零。 */
    loadPlan(plan = []) {
      st.plan = (Array.isArray(plan) ? plan : []).map((p) => ({
        keyword: String(p?.keyword ?? ''),
        groups: (Array.isArray(p?.groups) ? p.groups : []).map((gr) => ({
          key: String(gr?.key || ''), label: String(gr?.label || ''), spec: copy(gr?.spec) || {},
        })),
      })).filter((p) => p.keyword && p.groups.length);
      st.planIdx = 0;
      st.groupIdx = 0;
      st.round = 0;
      st.targetStartedAt = now();
      st.zeroRounds = 0;
      st.emptyRounds = 0;
      st.errorStreak = 0;
      st.emptyFullRounds = 0;
      touch();
      return planLen();
    },

    start() {
      if (!planLen()) return false;
      st.status = COLLECTION_STATUS.RUNNING;
      st.startedAt = st.startedAt || now();
      st.reason = '';
      st.stopKind = '';
      if (!st.targetStartedAt) st.targetStartedAt = now();
      touch();
      return true;
    },

    pause(reason = '已暂停') {
      if (st.status !== COLLECTION_STATUS.RUNNING) return false;
      st.status = COLLECTION_STATUS.PAUSED;
      st.reason = String(reason);
      touch();
      return true;
    },

    resume() {
      if (st.status !== COLLECTION_STATUS.PAUSED) return false;
      st.status = COLLECTION_STATUS.RUNNING;
      st.reason = '';
      touch();
      return true;
    },

    stop(kind = COLLECTION_STOP.MANUAL, reason = '已停止') {
      st.status = COLLECTION_STATUS.STOPPED;
      st.stopKind = String(kind);
      st.reason = String(reason || COLLECTION_STOP_TEXT[kind] || '已停止');
      touch();
      return true;
    },

    /** 当前该跑哪一组（不发请求）。 */
    current() {
      const p = planOf(st.planIdx);
      if (!p) return null;
      const gr = p.groups[st.groupIdx] || null;
      if (!gr) return null;
      return {
        keyword: String(p.keyword), group: copy(gr),
        planIdx: st.planIdx, groupIdx: st.groupIdx,
        planCount: planLen(), groupCount: p.groups.length, round: st.round,
      };
    },

    /** 本词的持续时长是否已到（到点就换词，不管有没有新品）。 */
    due(nowTs = now()) {
      if (!st.targetStartedAt) return false;
      return Number(nowTs) - Number(st.targetStartedAt) >= dwellMs;
    },

    /** 换到下一个关键词（按 plan 顺序循环）；返回是否绕回了一整圈。 */
    advanceKeyword({ at = null } = {}) {
      if (!planLen()) return { wrapped: false, planIdx: 0 };
      const wrapped = st.planIdx + 1 >= planLen();
      st.planIdx = wrapped ? 0 : st.planIdx + 1;
      st.groupIdx = 0;
      st.round = 0;
      st.targetStartedAt = at === null ? now() : at;
      st.zeroRounds = 0;
      st.emptyRounds = 0;
      st.errorStreak = 0;
      touch();
      return { wrapped, planIdx: st.planIdx };
    },

    /**
     * 记一组的结果。
     *
     *   fetched   平台返回的条数
     *   accepted  真的入库的条数
     *   duplicate 已在库（幂等跳过）
     *   repeated  本批重复
     *   belowMin  被月销量门槛拦下
     *   invalid   没有可用 ID
     *   zeroData  本组一条数据都没返回（接口整体零数据）
     *   failed    本组是否算一次失败
     */
    recordGroup({
      keyword = '', groupKey = '', fetched = 0, accepted = 0, duplicate = 0, repeated = 0,
      belowMin = 0, invalid = 0, zeroData = false, failed = false, failKind = '', note = '',
    } = {}) {
      const s = st.stats;
      s.fetched += Math.max(0, Number(fetched) || 0);
      s.accepted += Math.max(0, Number(accepted) || 0);
      s.duplicate += Math.max(0, Number(duplicate) || 0) + Math.max(0, Number(repeated) || 0);
      s.belowMin += Math.max(0, Number(belowMin) || 0);
      s.invalid += Math.max(0, Number(invalid) || 0);
      if (failed) {
        s.failed += 1;
        const k = String(failKind || 'unknown');
        if (s.failKinds[k] === undefined) s.failKinds[k] = 0;
        s.failKinds[k] += 1;
      }
      if (zeroData) s.zeroData += 1;
      st.ticks += 1;
      st.lastGroup = { keyword: String(keyword), groupKey: String(groupKey), accepted: Number(accepted) || 0, at: now(), note: String(note || '') };

      if (zeroData) {
        st.zeroRounds += 1;              // 接口整体零数据：升级退避档位
        st.emptyRounds = 0;              // 与「搜到了但都见过」分开，不叠加
      } else if (!accepted) {
        st.emptyRounds += 1;             // 真·旧品饱和
        st.zeroRounds = 0;
      } else {
        st.emptyRounds = 0;
        st.zeroRounds = 0;
      }
      touch();
      return { zeroRounds: st.zeroRounds, emptyRounds: st.emptyRounds, stats: copy(s) };
    },

    /** 记一次失败（整组级）。kind 取 COLLECTION_FAIL 的枚举，用于分原因计数。 */
    recordError({ detail = '', kind = 'unknown' } = {}) {
      st.errorStreak += 1;
      st.stats.failed += 1;
      const k = String(kind || 'unknown');
      if (st.stats.failKinds[k] === undefined) st.stats.failKinds[k] = 0;
      st.stats.failKinds[k] += 1;
      st.lastError = String(detail || '').slice(0, 160);
      touch();
      return st.errorStreak;
    },

    clearErrors() { st.errorStreak = 0; touch(); return 0; },

    errorsExhausted() {
      return st.errorStreak >= Math.max(1, Math.trunc(Number(maxErrors) || MAX_CONSECUTIVE_ERRORS));
    },

    zeroExhausted() {
      return st.zeroRounds >= ZERO_DATA_MULTIPLIERS.length;
    },

    emptyExhausted() {
      return st.emptyRounds >= Math.max(1, Math.trunc(Number(maxEmptyRounds) || MAX_EMPTY_ROUNDS));
    },

    /** 绕回一整圈后，如果这一圈一条都没入库，累计「整轮白扫」次数。 */
    recordFullRound({ accepted = 0 } = {}) {
      if (Number(accepted) > 0) { st.emptyFullRounds = 0; touch(); return 0; }
      st.emptyFullRounds += 1;
      touch();
      return st.emptyFullRounds;
    },

    /** 下一拍等多久（毫秒）：失败 > 零数据 > 空轮 > 组间隔。 */
    nextWaitMs() {
      let wait = rhythmNow.groupSwitchMs;
      if (st.errorStreak > 0) wait = errorBackoffMs({ streak: st.errorStreak, baseMs: rhythmNow.errorBackoffMs });
      else if (st.zeroRounds > 0) wait = zeroDataBackoffMs({ zeroRounds: st.zeroRounds, baseMs: rhythmNow.zeroDataBackoffMs });
      else if (this.emptyExhausted()) wait = EMPTY_BACKOFF_MS;
      st.waitMs = wait;
      touch();
      return wait;
    },

    /** 组推进（本组正常结束）。 */
    nextGroup() { const out = advanceGroup(); touch(); return out; },

    /** 整份游标（落盘用；每拍整体替换，不做字段级增量）。 */
    cursor() {
      return {
        plan: copy(st.plan),
        planIdx: st.planIdx,
        groupIdx: st.groupIdx,
        round: st.round,
        targetStartedAt: st.targetStartedAt,
        zeroRounds: st.zeroRounds,
        emptyRounds: st.emptyRounds,
        errorStreak: st.errorStreak,
        emptyFullRounds: st.emptyFullRounds,
        stats: copy(st.stats),
        waitMs: st.waitMs,
      };
    },

    /** 从游标恢复：位置夹紧，统计照抄（进度不能因为重启而「归零」）。 */
    restore(cursor = {}) {
      const c = cursor && typeof cursor === 'object' ? cursor : {};
      const plan = Array.isArray(c.plan) ? copy(c.plan) : [];
      if (!plan.length) return null;
      st.plan = plan.map((p) => ({
        keyword: String(p?.keyword ?? ''),
        groups: (Array.isArray(p?.groups) ? p.groups : []).map((gr) => ({
          key: String(gr?.key || ''), label: String(gr?.label || ''), spec: copy(gr?.spec) || {},
        })),
      })).filter((p) => p.keyword && p.groups.length);
      if (!st.plan.length) return null;
      const pi = Number(c.planIdx);
      st.planIdx = Number.isSafeInteger(pi) ? Math.min(Math.max(pi, 0), st.plan.length - 1) : 0;
      const gc = st.plan[st.planIdx].groups.length;
      const gi = Number(c.groupIdx);
      st.groupIdx = Number.isSafeInteger(gi) ? Math.min(Math.max(gi, 0), Math.max(0, gc - 1)) : 0;
      st.round = Math.max(0, Number(c.round) || 0);
      st.targetStartedAt = Math.max(0, Number(c.targetStartedAt) || 0) || now();
      st.zeroRounds = Math.max(0, Number(c.zeroRounds) || 0);
      st.emptyRounds = Math.max(0, Number(c.emptyRounds) || 0);
      st.errorStreak = Math.max(0, Number(c.errorStreak) || 0);
      st.emptyFullRounds = Math.max(0, Number(c.emptyFullRounds) || 0);
      const s = c.stats && typeof c.stats === 'object' ? c.stats : {};
      st.stats = emptyStats();
      for (const k of Object.keys(st.stats)) {
        // failKinds 是嵌套计数（一个对象），不能按标量累加——按标量处理会把它抹成 0，
        // 界面上的「失败原因」就永远是空的。
        if (k === 'failKinds') continue;
        st.stats[k] = Math.max(0, Number(s[k]) || 0);
      }
      const fk = s.failKinds && typeof s.failKinds === 'object' ? s.failKinds : {};
      for (const k of Object.keys(st.stats.failKinds)) {
        st.stats.failKinds[k] = Math.max(0, Number(fk[k]) || 0);
      }
      touch();
      return this.cursor();
    },

    /** 界面视图（唯一来源）。 */
    view() {
      const p = planOf(st.planIdx);
      const group = p ? p.groups[st.groupIdx] : null;
      return {
        status: st.status,
        running: st.status === COLLECTION_STATUS.RUNNING,
        paused: st.status === COLLECTION_STATUS.PAUSED,
        keyword: p ? String(p.keyword) : '',
        groupLabel: group ? String(group.label || '') : '',
        groupIndex: st.groupIdx + 1,
        groupCount: p ? p.groups.length : 0,
        planIndex: st.planIdx + 1,
        planCount: planLen(),
        round: st.round,
        targetStartedAt: st.targetStartedAt,
        dwellMs,
        stats: copy(st.stats),
        zeroRounds: st.zeroRounds,
        emptyRounds: st.emptyRounds,
        errorStreak: st.errorStreak,
        emptyFullRounds: st.emptyFullRounds,
        waitMs: st.waitMs,
        reason: st.reason,
        stopKind: st.stopKind,
        lastGroup: copy(st.lastGroup),
        lastError: st.lastError,
        startedAt: st.startedAt,
        updatedAt: st.updatedAt,
      };
    },
  };
}
