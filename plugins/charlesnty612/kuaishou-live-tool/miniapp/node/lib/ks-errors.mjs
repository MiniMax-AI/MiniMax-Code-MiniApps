// 错误分类：一次响应/一次网络失败归类成稳定的码，供 UI 与任务链分支。
//
// 这里最要紧的是「登录失效」的判定口径，它决定会不会在半夜把账号停掉：
//   - 401/403 无条件判失效（平台鉴权失败的标准码）；
//   - 412 **不**无条件判失效 —— 平台常用 412 承载业务失败（直播不存在/商品失效/
//     非法请求），误判会停掉 cookie 仍有效的账号，代价比漏停大得多；
//   - 业务鉴权码 109 单独认定：平台会在 HTTP 200 + errorMsg 为空串时用它表达
//     「未登录」，只靠文案判会漏，表现为静默空转到天亮；
//   - 文案只认整词短语，且比对前删掉空白（平台文案的空格位置不稳定）。

export const SESSION_INVALID_STATUS = Object.freeze([401, 403]);
export const AUTH_FAIL_RESULTS = Object.freeze([109]);
export const RETRY_AFTER_CAP_S = 60;
export const RATE_LIMIT_STATUS = 429;
export const DEFAULT_NOTIFY_DEDUP_MS = 5 * 60 * 1000;

/**
 * 非幂等写请求清单：这些路径一旦超时/5xx，只能判「结果未知」，绝不能自动重放。
 * 重放的后果分别是：多一条公开评论、多一次开讲、车上多一件/少一件商品。
 * 本批（S0）不调用它们，但清单必须在这一层就固定下来，后续阶段的写操作直接引用。
 */
export const NON_IDEMPOTENT_WRITE_PATHS = Object.freeze(new Set([
  '/rest/pc/live/assistant/comment/publish',
  '/rest/pc/live/assistant/shopCar/record/start',
  '/rest/pc/live/assistant/shopCar/item/modify',
]));

export const SESSION_INVALID_KEYWORDS = Object.freeze([
  '登录失效', '登录已失效', '登录态失效', '登录过期', '登录已过期',
  '未登录', '未登陆',
  '会话失效', '会话已失效', '会话过期', '会话已过期',
  '请重新登录', '请再次登录', '重新扫码登录', '扫码登录',
  'cookie已过期', 'cookie过期', 'cookie已失效', 'cookie失效',
  'loginrequired', 'pleaselogin', 'notloggedin', 'loginexpired',
  'sessionexpired', 'sessioninvalid',
]);

export const ERROR_CODES = Object.freeze({
  SESSION_INVALID: 'SESSION_INVALID',
  RATE_LIMITED: 'RATE_LIMITED',
  INDETERMINATE_WRITE: 'INDETERMINATE_WRITE',
  NETWORK_ERROR: 'NETWORK_ERROR',
  PLATFORM_ERROR: 'PLATFORM_ERROR',
  HTTP_ERROR: 'HTTP_ERROR',
  TIMEOUT: 'TIMEOUT',
  // 外部 AbortSignal 取消：与 TIMEOUT / NETWORK_ERROR 分开，调用方才能区分
  // 「我们主动不发了」与「发出去了但没拿到确认」。
  ABORTED: 'ABORTED',
  NO_COOKIES: 'NO_COOKIES',
});

/** 文案判定：大小写不敏感，且**删掉全部空白**后做子串匹配。 */
export function hasSessionKeyword(text) {
  if (typeof text !== 'string' || !text) return false;
  const low = text.split(/\s+/).join('').toLowerCase();
  for (const kw of SESSION_INVALID_KEYWORDS) if (low.includes(kw)) return true;
  return false;
}

const asStatus = (status) => {
  const n = Number(status);
  return Number.isFinite(n) ? n : null;
};

const resultCodes = (body) => {
  const out = [];
  if (!body || typeof body !== 'object') return out;
  for (const key of ['result', 'code']) {
    const v = body[key];
    if (typeof v === 'boolean' || v === undefined || v === null) continue;
    if (typeof v === 'number') out.push(v);
    else if (typeof v === 'string' && /^\d+$/.test(v.trim())) out.push(Number(v.trim()));
  }
  return out;
};

/**
 * 判定一次响应是否「登录失效」。
 * status: HTTP 状态码或 null；body: 解码后的 JSON（dict / 字符串 / null）。
 */
export function isSessionInvalid(status, body) {
  const sc = asStatus(status);
  if (sc !== null && SESSION_INVALID_STATUS.includes(sc)) return true;

  // 业务鉴权码先于文案扫描：该形态 errorMsg 常为空串。
  for (const code of resultCodes(body)) if (AUTH_FAIL_RESULTS.includes(code)) return true;

  if (typeof body === 'string') return hasSessionKeyword(body);
  if (!body || typeof body !== 'object') return false;

  for (const key of ['errorMsg', 'error_msg', 'msg', 'message', 'error']) {
    if (hasSessionKeyword(body[key])) return true;
  }
  const data = body.data;
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    for (const key of ['remindContent', 'errorMsg', 'error_msg', 'msg']) {
      if (hasSessionKeyword(data[key])) return true;
    }
  }
  return false;
}

/** 429 的 Retry-After：只认秒数形态，按上限封顶；解析不出来按未知处理。 */
export function parseRetryAfter(headers) {
  if (!headers) return null;
  let raw = null;
  try {
    raw = typeof headers.get === 'function' ? headers.get('retry-after') : headers['retry-after'];
  } catch { return null; }
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (!text) return null;
  const val = Number(text);
  if (!Number.isFinite(val) || val < 0) return null;
  return Math.min(val, RETRY_AFTER_CAP_S);
}

/** 从业务体里取一句可读文案（限长，避免把整包响应写进 UI/日志）。 */
export function businessMessage(body, limit = 120) {
  if (body && typeof body === 'object') {
    for (const key of ['errorMsg', 'error_msg', 'msg', 'message', 'pickFailMsg', 'error']) {
      const v = body[key];
      if (typeof v === 'string' && v.trim()) return v.trim().slice(0, limit);
    }
    if (body.data && typeof body.data === 'object') {
      for (const key of ['remindContent', 'errorMsg', 'msg']) {
        const v = body.data[key];
        if (typeof v === 'string' && v.trim()) return v.trim().slice(0, limit);
      }
    }
    if (body.result !== undefined) return '平台返回 result=' + String(body.result).slice(0, 20);
  }
  if (typeof body === 'string' && body.trim()) return body.trim().slice(0, limit);
  return '平台未给出错误说明';
}

/** 业务成功判定：result 为 1 / "1"；有 pickSuccess 时以它为准（布尔/数字/字符串都吃）。 */
export function pickSuccess(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value === 1;
  if (typeof value === 'string') {
    const s = value.trim().toLowerCase();
    return s === '1' || s === 'true';
  }
  return false;
}

/**
 * 账号级「登录失效」通知器：跨业务线共享，同账号在窗口内只回调一次。
 * 失效后各条业务线会在几秒内同时撞到失效响应，没有去重就会出现"停线风暴"：
 * UI 上几十条重复提示、日志被刷满，真正的第一条现场反而被冲掉。
 */
export class SessionInvalidNotifier {
  constructor({ dedupWindowMs = DEFAULT_NOTIFY_DEDUP_MS, now = () => Date.now() } = {}) {
    this.dedupWindowMs = Math.max(0, Number(dedupWindowMs) || 0);
    this.now = now;
    this.lastTs = new Map();
    this.callbacks = [];
  }

  register(fn) {
    if (typeof fn === 'function') this.callbacks.push(fn);
    return () => { this.callbacks = this.callbacks.filter((c) => c !== fn); };
  }

  lastNotifyAt(accountId) {
    return this.lastTs.get(String(accountId)) || 0;
  }

  notify(accountId) {
    const id = String(accountId ?? '');
    if (!id) return false; // 定位不到账号时宁可不触发，也不无差别轰炸所有页
    const t = this.now();
    const last = this.lastTs.get(id) || 0;
    if (t - last < this.dedupWindowMs) return false;
    this.lastTs.set(id, t);
    for (const cb of [...this.callbacks]) {
      try { cb(id); } catch { /* 单个回调失败不能影响其它回调与后续通知 */ }
    }
    return true;
  }

  reset(accountId) {
    if (accountId === undefined) this.lastTs.clear();
    else this.lastTs.delete(String(accountId));
  }
}

/**
 * 节流时钟：同一账号所有发送方共享一个时间戳。
 * 串行化在实例内完成（读 + 等 + 登记在一个队列里），否则并发发送方会各自算出
 * wait≈0，实际间隔变成 0——节流看起来配了，实际没生效。
 */
export class Throttle {
  constructor({ minIntervalMs = 0, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
    this.minIntervalMs = Math.max(0, Number(minIntervalMs) || 0);
    this.now = now;
    this.sleep = sleep;
    this.lastTs = 0;
    this.queue = Promise.resolve();
  }

  waitReady(minIntervalMs = this.minIntervalMs) {
    const interval = Math.max(0, Number(minIntervalMs) || 0);
    const run = async () => {
      if (interval <= 0) return 0;
      // lastTs === 0 表示"从未发送过"：不能拿它当时间戳算间隔，
      // 否则用假时钟/单调时钟时会凭空等一整个间隔（首发送被无谓延迟）。
      const wait = this.lastTs === 0 ? 0 : interval - (this.now() - this.lastTs);
      if (wait > 0) await this.sleep(wait);
      this.lastTs = this.now();
      return Math.max(0, wait);
    };
    const p = this.queue.then(run, run);
    this.queue = p.then(() => {}, () => {});
    return p;
  }

  reset() { this.lastTs = 0; }
}
