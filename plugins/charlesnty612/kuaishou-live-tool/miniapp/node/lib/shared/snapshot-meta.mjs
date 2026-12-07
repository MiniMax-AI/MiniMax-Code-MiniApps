// 快照里的参数表 / 常量表：全部无状态，只做「把常量组装成界面要的形状」。
// 值一律从各自的纯模块取，本模块不重复抄写任何常量（协议一改只需改一处）。
// 调用方只负责把实例级的值（超时、保留行数）作为参数传进来。
import { MIN_LOGIN_COOKIE_HITS } from '../auth.mjs';
import { CART_TARGET, CART_BATCH, EXPLAIN_MIN_INTERVAL_MS } from '../cart.mjs';
import { FIXED_MAX } from '../catalog-store.mjs';
import { CATEGORIES, ITEM_TAGS, SORTS, LOCAL_SORTS, MIN_SOLD_DEFAULT } from '../catalog.mjs';
import { FIELD_CONTROL_DEFAULTS } from '../field-control.mjs';
import {
  PRESET_META, PRICE_BANDS, COMMISSION_BANDS, RHYTHM_SAFE_MS, HOURS_MIN, HOURS_MAX,
  PAGE_SIZE, ZERO_DATA_MULTIPLIERS, EMPTY_BACKOFF_MS, priceBandLabel, commissionBandLabel,
} from '../collection.mjs';

/** 跟播参数表（界面照画，不自己抄一份间隔/上限）。 */
export function buildFollowMeta() {
  return {
    commentMinIntervalMs: 3000,
    commentMaxLen: 40,
    seenMax: 2000,
    liveStoppedThreshold: 5,
    fieldControlIntervalMs: FIELD_CONTROL_DEFAULTS.intervalMs,
  };
}

/** 小黄车参数表：批量与讲解节流。 */
export function buildCartMeta() {
  return { target: CART_TARGET, batch: CART_BATCH, explainMinIntervalMs: EXPLAIN_MIN_INTERVAL_MS };
}

/** 选品参数表：类目/属性/排序/月销门槛/固定区上限。 */
export function buildCatalogMeta() {
  return {
    categories: CATEGORIES.map((c) => ({ name: c.name, channelId: c.channelId })),
    tags: ITEM_TAGS.map((t) => ({ name: t.name })),
    sorts: SORTS.map((s) => ({ label: s.label })),
    localSorts: LOCAL_SORTS,
    minSold: MIN_SOLD_DEFAULT,
    fixedMax: FIXED_MAX,
  };
}

/**
 * 采集参数表：档位/价格带/佣金带/节奏/时长/上限全部由服务端下发，
 * 界面不自己抄一份（协议一改就会漏一处）。
 * 节奏、时长与上限是实例值（可由环境覆盖），按参数传入；其余是纯常量。
 */
export function buildCollectionMeta({
  rhythm = {}, hours = 0, maxErrors = 0, maxEmptyRounds = 0, pagesPerGroup = 0,
} = {}) {
  return {
    presets: PRESET_META.map((x) => ({ ...x })),
    priceBands: PRICE_BANDS.map(([min, max]) => ({ min, max, label: priceBandLabel(min, max) })),
    commissionBands: COMMISSION_BANDS.map(([min, max]) => ({ min, max, label: commissionBandLabel(min, max) })),
    rhythm: { ...rhythm },
    rhythmSafe: { ...RHYTHM_SAFE_MS },
    hours: { default: hours, min: HOURS_MIN, max: HOURS_MAX },
    limits: {
      maxErrors,
      maxEmptyRounds,
      pagesPerGroup,
      pageSize: PAGE_SIZE,
      zeroDataMultipliers: [...ZERO_DATA_MULTIPLIERS],
      emptyBackoffMs: EMPTY_BACKOFF_MS,
    },
  };
}

/** 运行期上限：登录态判定、校验超时、日志保留行数（后两者是实例值，按参数传入）。 */
export function buildLimits({ checkTimeoutMs = 0, logRetentionRows = 0 } = {}) {
  return {
    minLoginCookieHits: MIN_LOGIN_COOKIE_HITS,
    checkTimeoutMs,
    logRetentionRows,
  };
}
