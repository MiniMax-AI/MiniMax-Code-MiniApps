// 加货架（推广货架）的协议口径：三态判定 + 二次确认触发条件 + 请求体。
//
// 为什么这一层要单独存在：这一步写的是「我的推广货架」，不是店铺商品的上下架，
// 平台会先回一个「需要你确认」的响应（授权推广 / 新手期支付上限等），确认之后
// 才真正上架。整个流程里最贵的错误只有一种——**把「不知道成功没有」当成「失败」
// 然后自动再发一次写请求**。所以 pickSuccess 必须按三态读：
//
//   true  平台明说成功        -> 结束，什么都不再做
//   false 平台明说不成功      -> 如果有二次确认触发条件，走 ignore + 重发一次
//   null  字段缺失/形态不认识 -> **只读返回**，把结论交回调用方，绝不补偿写
//
// 同一条纪律也适用于二次确认之后的判定：第二次 save 的 pickSuccess 仍是 null 时，
// 结论是「不知道」，不是「失败」。

/** 加货架接口（选品中心域）。 */
export const SHELF_SAVE_PATH = '/gateway/distribute/match/shelf/item/save';

/** 二次确认：把某类提醒标记为「已确认忽略」。 */
export const SHELF_IGNORE_PATH = '/gateway/distribute/match/shelf/remind/type/ignore';

/** 货架状态的三态结论。 */
export const SHELF_STATE = Object.freeze({
  SUCCESS: 'success',
  FAILURE: 'failure',
  UNKNOWN: 'unknown',
});

/** 平台在「需要确认」时 errorMsg 会回这个词，它不是错误。 */
export const SUCCESS_TEXT = 'SUCCESS';

/** 授权类提示的判据关键词（命中则归类为「需手动授权」而不是普通失败）。 */
const AUTH_HINTS = ['授权', '持续有效'];

/**
 * pickSuccess 三态判定。
 *
 * 形态口径只认平台可能出现过的明确形态，其余一律「不知道」：
 *   bool            -> 原样
 *   int 1 / 0       -> true / false；其它整数 -> null
 *   "true"/"1"/"yes"/"y" -> true；"false"/"0"/"no"/"n" -> false
 *   其它（"SUCCESS" 这类文案、空串、对象、数组）-> null
 *
 * 绝不把「字段缺失」收口成 false：那会让调用方以为平台明确拒绝，进而自动补偿写。
 */
export function pickSuccessState(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (value === 1) return true;
    if (value === 0) return false;
    return null;
  }
  if (typeof value === 'string') {
    const s = value.trim().toLowerCase();
    if (!s) return null;
    if (s === 'true' || s === '1' || s === 'yes' || s === 'y') return true;
    if (s === 'false' || s === '0' || s === 'no' || s === 'n') return false;
    return null;
  }
  return null;
}

/** 从响应里取二次确认的触发条件：checkType（旧协议）与 remindContent（新协议）。 */
export function confirmTrigger(body) {
  const data = body && typeof body === 'object' && body.data && typeof body.data === 'object'
    ? body.data : {};
  const rawType = data.checkType;
  let remindType = null;
  if (rawType !== undefined && rawType !== null && rawType !== '') {
    const n = Number(rawType);
    if (Number.isFinite(n)) remindType = Math.trunc(n);
  }
  const remindContent = typeof data.remindContent === 'string' ? data.remindContent.trim() : '';
  // 两条协议任一满足即需要确认：旧协议看 checkType，新协议看 remindContent 非空。
  // 两个都没有时是普通业务失败，不该触发二次确认（发 ignore 也是一次写）。
  return { needed: remindType !== null || Boolean(remindContent), remindType, remindContent };
}

/** 从响应里取一句可读的失败原因（成功时为空串）。 */
export function shelfDetail(body) {
  if (!body || typeof body !== 'object') return '';
  for (const key of ['errorMsg', 'error_msg', 'pickFailMsg', 'msg']) {
    const v = body[key];
    if (typeof v === 'string' && v.trim() && v.trim() !== SUCCESS_TEXT) return v.trim().slice(0, 160);
  }
  return '';
}

/**
 * 二次确认后的授权归类：平台「需要你到快手侧手动上架一次」这类商品，
 * 与普通业务失败要分开——前者重试一百次也不会成功，会被当成「一直失败」刷屏。
 *
 * 触发条件与平台现场一致：pickSuccess 明确为假 + errorMsg 恰为 SUCCESS +
 * remindContent 含「授权」或「持续有效」。未知（null）不归类。
 */
export function isAuthRequired(body) {
  if (!body || typeof body !== 'object') return false;
  if (pickSuccessState(body.pickSuccess) !== false) return false;
  const err = String(body.errorMsg ?? '').trim();
  if (err !== SUCCESS_TEXT) return false;
  const data = body.data && typeof body.data === 'object' ? body.data : {};
  const remind = String(data.remindContent ?? '').trim();
  return AUTH_HINTS.some((h) => remind.includes(h));
}

/**
 * 第一次 save 的判定：决定「结束 / 需要确认 / 失败 / 不知道」。
 *
 * 返回：
 *   state    success | failure | unknown | confirm
 *   detail   平台给的失败原因（成功为空）
 *   remind   确认弹窗文案
 *   remindType 旧协议的提醒类型（可空）
 *   authRequired 是否属于「需手动授权」
 */
export function classifyFirstSave(body) {
  if (!body || typeof body !== 'object') {
    return {
      state: SHELF_STATE.UNKNOWN, detail: '平台没有返回可判定的内容（没收到上架确认）',
      remind: '', remindType: null, authRequired: false,
    };
  }
  const pick = pickSuccessState(body.pickSuccess);
  if (pick === true) {
    return { state: SHELF_STATE.SUCCESS, detail: '', remind: '', remindType: null, authRequired: false };
  }
  if (pick === null) {
    // 不知道：原样交回，不发 ignore、不再发 save。
    return {
      state: SHELF_STATE.UNKNOWN,
      detail: '平台没有给出可判定的结果（' + String(body.pickSuccess) .slice(0, 40) + '），无法确认是否已上架',
      remind: '', remindType: null, authRequired: false,
    };
  }
  const trigger = confirmTrigger(body);
  if (trigger.needed) {
    return {
      state: 'confirm', detail: shelfDetail(body),
      remind: trigger.remindContent, remindType: trigger.remindType, authRequired: false,
    };
  }
  return {
    state: SHELF_STATE.FAILURE, detail: shelfDetail(body) || '平台未给出失败原因',
    remind: '', remindType: null, authRequired: isAuthRequired(body),
  };
}

/** 二次确认之后的判定：与第一次同口径，但不再触发新的确认。 */
export function classifySecondSave(body) {
  if (!body || typeof body !== 'object') {
    return {
      state: SHELF_STATE.UNKNOWN, detail: '确认后平台没有返回可判定的内容（无法确认是否已上架）',
      remind: '', authRequired: false,
    };
  }
  const pick = pickSuccessState(body.pickSuccess);
  if (pick === true) return { state: SHELF_STATE.SUCCESS, detail: '', remind: '', authRequired: false };
  if (pick === null) {
    return {
      state: SHELF_STATE.UNKNOWN,
      detail: '确认后平台仍没有给出可判定的结果，无法确认是否已上架',
      remind: '', authRequired: false,
    };
  }
  const data = body.data && typeof body.data === 'object' ? body.data : {};
  const remind = typeof data.remindContent === 'string' ? data.remindContent.trim() : '';
  return {
    state: SHELF_STATE.FAILURE,
    detail: shelfDetail(body) || '平台未给出失败原因',
    remind,
    authRequired: isAuthRequired(body),
  };
}

/** 选品中心首页地址：统计信息里的 pageUrl，与平台前端一致（不是本机上任何地址）。 */
export const SHELF_SOURCE_PAGE = 'https://cps.kwaixiaodian.com/pc/promoter/selection-center/home';

/**
 * 组装加货架请求体。
 *
 * 两个商品 ID 语义不同，不能混用：relItemId 是「分销关系商品」，distributeItemId
 * 是「分销商品」，写反了会加到别人的货架关系上。缺失时宁可让调用方拒绝，而不是
 * 用空串顶替（平台会把它当成真实条件）。
 */
export function buildShelfSavePayload({
  relItemId, distributeItemId, commissionId = null, sellerName = '', matchId = '',
} = {}) {
  const rel = String(relItemId ?? '').trim();
  const dist = String(distributeItemId ?? '').trim();
  if (!rel || !dist) return null;
  const commission = Number(commissionId);
  return {
    distributeItemId: dist,
    relItemId: rel,
    activityId: 0,
    secondActivityId: 0,
    saveType: 'add',
    isReplace: 0,
    bizCode: 'pcShelfItemSelection',
    statisticsInfo: {
      pageUrl: SHELF_SOURCE_PAGE,
      refer: '',
      appName: 'PC',
      terminal: 'PC',
      commissionId: Number.isFinite(commission) ? commission : 0,
      commissionType: 1,
      ext: {
        bizCode: 'PC_SELECTION_CENTER',
        scene: 'recoKeywordSearchForPC',
        itemSellerName: String(sellerName ?? ''),
        dailyCommission: '0',
        activityOrderNum: '0',
        isHotSale: '0',
        promoterHeadIconList: '[]',
        matchId: String(matchId ?? ''),
      },
    },
  };
}

/** 二次确认的 ignore 查询参数。 */
export function buildShelfIgnoreQuery({ relItemId, remindType = null } = {}) {
  const q = { itemId: String(relItemId ?? '').trim() };
  if (remindType !== null && remindType !== undefined) q.remindType = String(remindType);
  return q;
}
