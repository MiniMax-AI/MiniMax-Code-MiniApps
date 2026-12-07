// 接口调用层：会话构造、错误码分类、重试策略、非幂等写保护、失效通知全部收在这里。
//
// 后续阶段（选品/货架/车/讲解/弹幕）都建在这一层上，所以签名按"任意 path + 方法 +
// 是否幂等"设计，而不是每个接口写一个裸 fetch。本批只实现 S0 需要的只读接口
// （sys/info）。写接口在这层只需加一个方法，不需要重新处理重试与失效判定。
//
// 一条铁律：非幂等写（清单见 ks-errors.NON_IDEMPOTENT_WRITE_PATHS）在超时/5xx 时
// 只能返回「结果未知」，绝不重放。重放等于多发一条评论、多开一次讲、把车写乱。
import { ok, fail, appError, isOk } from './result.mjs';
import {
  ERROR_CODES, NON_IDEMPOTENT_WRITE_PATHS, RATE_LIMIT_STATUS, RETRY_AFTER_CAP_S,
  isSessionInvalid, parseRetryAfter, businessMessage, pickSuccess,
} from './ks-errors.mjs';
import { endpoint } from './ks-session.mjs';
import { SEARCH_PATH, buildSearchPayload } from './catalog.mjs';
import { SHELF_SAVE_PATH, SHELF_IGNORE_PATH, buildShelfSavePayload, buildShelfIgnoreQuery } from './shelf.mjs';
import {
  ONSALE_PATH, WAIT_ON_SALE_PATH, CART_MODIFY_PATH, RECORD_START_PATH, WAIT_ON_SALE_PAYLOAD,
  buildCartModifyPayload, buildRecordStartPayload,
} from './cart.mjs';

export const DEFAULT_TIMEOUT_MS = 20000;
export const DEFAULT_RETRIES = 2;

// 跟播两接口（平台事实，照搬）：拉最新弹幕是只读；发评论是非幂等写（清单里已有）。
export const FETCH_COMMENTS_PATH = '/gateway/pc/live/assistant/comment/list/latest';
export const COMMENT_PUBLISH_PATH = '/rest/pc/live/assistant/comment/publish';

// 不 unref：等待本身就是"被 await 的一步"。unref 后若进程里没有别的句柄，
// 定时器永远不会触发，被 await 的 Promise 会悬空（表现为请求永不返回）。
const sleepDefault = (ms) => new Promise((r) => { setTimeout(r, ms); });

export class KsClient {
  constructor({
    session, accountId = null, notifier = null, fetchImpl = globalThis.fetch,
    timeoutMs = DEFAULT_TIMEOUT_MS, retries = DEFAULT_RETRIES, backoffMs = 500, sleep = sleepDefault,
  } = {}) {
    if (!session || !session.base) throw new Error('KsClient 需要已构造的 session');
    if (typeof fetchImpl !== 'function') throw new Error('KsClient 需要可用的 fetch');
    this.session = session;
    this.accountId = accountId;
    this.notifier = notifier;
    this.fetch = fetchImpl;
    this.timeoutMs = Math.max(1000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS);
    this.retries = Math.max(0, Number(retries) || 0);
    this.backoffMs = Math.max(0, Number(backoffMs) || 0);
    this.sleep = sleep;
  }

  #notifyInvalid() {
    if (!this.notifier || !this.accountId) return false;
    try { return this.notifier.notify(this.accountId); } catch { return false; }
  }

  #sleepWithSignal(ms, signal) {
    if (signal?.aborted) return Promise.resolve();
    if (!signal) return this.sleep(ms);
    if (this.sleep === sleepDefault) {
      return new Promise((resolve) => {
        const done = () => { signal.removeEventListener('abort', onAbort); resolve(); };
        const onAbort = () => { clearTimeout(t); done(); };
        const t = setTimeout(done, ms);
        signal.addEventListener('abort', onAbort, { once: true });
      });
    }
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = () => finish();
      signal.addEventListener('abort', onAbort, { once: true });
      Promise.resolve(this.sleep(ms)).then(finish, finish);
    });
  }

  async #once({ method, url, headers, payload, signal }) {
    const controller = new AbortController();
    let timedOut = false;
    // 超时守卫必须真的会触发：它的作用就是给"已发出但没回应"的请求收口。
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, this.timeoutMs);
    const onAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    try {
      const res = await this.fetch(url, {
        method, headers, body: payload, signal: controller.signal, redirect: 'follow',
      });
      const text = await res.text();
      let body = null;
      if (text) {
        try { body = JSON.parse(text); } catch { body = text; }
      }
      try { this.session.jar.absorbSetCookie(res.headers); } catch { /* 会话头解析失败不影响本次响应 */ }
      return { status: res.status, headers: res.headers, body };
    } catch (e) {
      // 外部取消与网络错误必须分开：落进 network 会让非幂等写报「平台可能已执行」，
      // 调用方拿到那个码会去只读回查、甚至再发一次写请求。
      const cancelled = !timedOut && (Boolean(signal?.aborted) || e?.name === 'AbortError');
      const err = new Error(timedOut
        ? '请求超时（' + Math.round(this.timeoutMs / 1000) + ' 秒未响应）'
        : (cancelled ? '请求已取消' : ('网络错误：' + (e?.message || String(e)))));
      err.kind = timedOut ? 'timeout' : (cancelled ? 'aborted' : 'network');
      throw err;
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }

  /**
   * 发一次请求。
   * 返回 Result：成功时 value 是解析后的响应体；失败时 error 带 code/status/message。
   */
  async request({ method = 'POST', path, query, body, idempotent, rawBody = false, signal } = {}) {
    const pathName = String(path || '');
    if (!pathName.startsWith('/')) return appError('BAD_REQUEST', '请求路径必须以 / 开头');
    const isIdempotent = idempotent === undefined
      ? !NON_IDEMPOTENT_WRITE_PATHS.has(pathName)
      : Boolean(idempotent);
    const upper = String(method).toUpperCase();
    const url = endpoint(this.session, pathName, query);
    const headers = { ...this.session.headers };
    const cookie = this.session.jar.headerFor(url);
    if (cookie) headers.cookie = cookie;
    let payload;
    if (upper !== 'GET' && upper !== 'HEAD') {
      headers['content-type'] = 'application/json; charset=utf-8';
      payload = JSON.stringify(body === undefined ? {} : body);
    }

    const maxAttempts = isIdempotent ? this.retries + 1 : 1;
    let attempt = 0;
    let lastFailure = null;
    // 取消可能发生在入口，也可能发生在退避等待期间：每次发请求前都要再判一次。
    // attempt ≥ 2 说明上一次请求已经真实发出（只有幂等请求会重试），此时不能说「没有发送到平台」。
    const cancelled = () => appError(ERROR_CODES.ABORTED, attempt < 2
      ? '请求已取消，本次未发出（没有发送到平台，未重放）'
      : '请求已取消：此前已发出过一次请求，平台可能已收到；本次未重发，也不再退避',
    { path: pathName, aborted: true });
    if (signal?.aborted) return cancelled();

    for (;;) {
      attempt += 1;
      if (signal?.aborted) return cancelled();
      let res;
      try {
        res = await this.#once({ method: upper, url, headers, payload, signal });
      } catch (e) {
        if (e.kind === 'aborted') {
          // 已 abort：幂等写不重试、不进退避；非幂等写也不能报「可能已执行」。
          return appError(ERROR_CODES.ABORTED,
            '请求已取消（已中止，未拿到平台确认），未重试', { path: pathName, aborted: true });
        }
        if (!isIdempotent) {
          // 非幂等写：没有拿到确认 ≠ 平台没执行。只报告"结果未知"，绝不重放。
          return appError(ERROR_CODES.INDETERMINATE_WRITE,
            '写请求结果未知（' + e.message + '），平台可能已执行；请只读回查后再决定是否重试',
            { path: pathName, indeterminate: true });
        }
        lastFailure = e;
        if (attempt < maxAttempts) {
          await this.#sleepWithSignal(this.backoffMs * Math.pow(2, attempt - 1), signal);
          continue;
        }
        const code = e.kind === 'timeout' ? ERROR_CODES.TIMEOUT : ERROR_CODES.NETWORK_ERROR;
        return appError(code, e.message, { path: pathName });
      }

      const { status, headers: resHeaders, body: resBody } = res;

      if (status === RATE_LIMIT_STATUS) {
        const retryAfter = parseRetryAfter(resHeaders);
        const waitMs = (retryAfter !== null ? retryAfter : Math.min(RETRY_AFTER_CAP_S, this.backoffMs / 1000 * Math.pow(2, attempt)));
        if (isIdempotent && attempt < maxAttempts) {
          await this.#sleepWithSignal(Math.max(0, waitMs * 1000), signal);
          continue;
        }
        return appError(ERROR_CODES.RATE_LIMITED,
          '平台限流（429），请降低频率后再试' + (retryAfter !== null ? '；平台要求 ' + retryAfter + ' 秒后重试' : ''),
          { status, retryAfter, path: pathName });
      }

      if (status >= 500) {
        if (!isIdempotent) {
          return appError(ERROR_CODES.INDETERMINATE_WRITE,
            '写请求结果未知（平台返回 ' + status + '），平台可能已执行；请只读回查后再决定是否重试',
            { status, path: pathName, indeterminate: true });
        }
        lastFailure = new Error('平台返回 ' + status);
        if (attempt < maxAttempts) {
          await this.#sleepWithSignal(this.backoffMs * Math.pow(2, attempt - 1), signal);
          continue;
        }
        return appError(ERROR_CODES.HTTP_ERROR, '平台服务异常（HTTP ' + status + '）', { status, path: pathName });
      }

      if (isSessionInvalid(status, resBody)) {
        this.#notifyInvalid();
        return appError(ERROR_CODES.SESSION_INVALID,
          '登录态已失效，请重新扫码授权：' + businessMessage(resBody),
          { status, path: pathName, body: typeof resBody === 'string' ? resBody.slice(0, 200) : undefined });
      }

      if (status >= 400) {
        return appError(ERROR_CODES.HTTP_ERROR,
          '平台拒绝请求（HTTP ' + status + '）：' + businessMessage(resBody),
          { status, path: pathName });
      }

      // rawBody：业务码不在这里判死，原样把响应交回调用方。
      // 用在「平台会先回一个需要确认的响应」这类接口上（加货架），也用在
      // 「21 / 120103005 这类码本身就是业务语义」的接口上（讲解）。在那一层
      // 判错会直接把「不知道成功没有」变成「失败」，进而触发一次多余的写请求。
      if (!rawBody && resBody && typeof resBody === 'object') {
        const hasPick = resBody.pickSuccess !== undefined && resBody.pickSuccess !== null;
        // result 是对象/数组时它是"结构"，不是业务码：平台部分接口把数据直接挂在
        // result 下（形如 {"result":{"data":{"itemList":[...]}}}）。把结构当业务码判
        // 会把正常响应当成失败，界面上表现为"接口报错、其实有货"。
        const resultIsStructure = resBody.result !== null && typeof resBody.result === 'object';
        const success = hasPick
          ? pickSuccess(resBody.pickSuccess)
          : (resultIsStructure || pickSuccess(resBody.result));
        if (!success && (hasPick || resBody.result !== undefined)) {
          return appError(ERROR_CODES.PLATFORM_ERROR, businessMessage(resBody), {
            status, path: pathName, body: resBody,
          });
        }
      }

      return ok(resBody);
    }
    // 所有分支都已返回；保留结构清晰
    return appError(ERROR_CODES.NETWORK_ERROR, lastFailure?.message || '请求失败');
  }

  /**
   * 读卖家/会话信息。用于登录态校验（A3）与昵称回填。
   */
  async sysInfo(options = {}) {
    return this.request({ method: 'POST', path: '/rest/pc/live/assistant/sys/info', body: {}, ...options });
  }

  /**
   * 搜索 CPS 商品池（只读）。
   *
   * 是 POST 但属于读操作：超时/5xx 可以安全重试（重发一次搜索不会改变平台状态），
   * 故显式声明 idempotent，避免被"非幂等写"清单误伤。
   *
   * 区间字段由 buildSearchPayload 统一口径（未设置就不写，写 0 会被平台当成真实条件）。
   */
  async searchItems(options = {}) {
    const { signal, ...rest } = options;
    return this.request({
      method: 'POST', path: SEARCH_PATH, body: buildSearchPayload(rest), idempotent: true, signal,
    });
  }

  /**
   * 读当前小黄车（只读，可重试）。
   *
   * 注意返回语义：HTTP/业务层失败会进 error；**结构不对**（data 不是对象、
   * 没有 commodityCardList）属于「读不到」，由 cart.parseOnsale 判 failed，
   * 绝不能当成空车——那会让上层把已经在车上的商品再补一遍。
   */
  async onsale(options = {}) {
    const { signal } = options;
    return this.request({ method: 'POST', path: ONSALE_PATH, body: { version: 2 }, idempotent: true, rawBody: true, signal });
  }

  /** 等开播 / 读当前直播间 ID（只读，可重试）。 */
  async waitOnSale(options = {}) {
    const { signal } = options;
    return this.request({
      method: 'POST', path: WAIT_ON_SALE_PATH, body: WAIT_ON_SALE_PAYLOAD, idempotent: true, rawBody: true, signal,
    });
  }

  /**
   * 小黄车增删（ADD / REMOVE / MOVE）。
   *
   * **非幂等**：清单里已有这条路径，超时/5xx 只会返回「结果未知」，绝不重放。
   * 重放等于车上多挂一件或少挂一件，本地账与平台账就此分家。
   * 业务失败（result != 1）原样带回，让调用方能读到 error_msg 里的
   * 「已产生变更」/「超过最大可挂车商品数」/「不含架」这些平台语义。
   */
  async cartModify({ liveStreamId, beforeIds, afterIds, opType, signal } = {}) {
    const payload = buildCartModifyPayload({ liveStreamId, beforeIds, afterIds, opType });
    if (!payload) return appError('BAD_REQUEST', '缺少可用的直播间 ID、车上快照或操作类型');
    return this.request({ method: 'POST', path: CART_MODIFY_PATH, body: payload, rawBody: true, signal });
  }

  /**
   * 开始讲解（覆盖语义，没有「结束讲解」）。
   *
   * **非幂等**：清单里已有这条路径。业务码 21（已在讲解中）与 120103005
   * （操作过于频繁）都要由调用方判定，所以走 rawBody。
   */
  async recordStart({ liveStreamId, itemId, setLatest = true, signal } = {}) {
    const payload = buildRecordStartPayload({ liveStreamId, itemId, setLatest });
    if (!payload) return appError('BAD_REQUEST', '缺少可用的直播间 ID 或商品 ID');
    return this.request({ method: 'POST', path: RECORD_START_PATH, body: payload, rawBody: true, signal });
  }

  /**
   * 加货架：写的是「我的推广货架」。
   *
   * 走 rawBody 是因为这个接口的 pickSuccess=false 既可能是「需要你确认」，
   * 也可能是「明确失败」，还可能字段缺失（=不知道）。在请求层判死会让
   * 三者无法区分，而区分不了就会把「不知道」当失败去补偿写。
   * 平台协议里这条写是幂等的（同一商品加到货架不会变成两行），不列入不重试清单。
   */
  async saveShelfItem({ relItemId, distributeItemId, commissionId = null, sellerName = '', matchId = '', signal } = {}) {
    const payload = buildShelfSavePayload({ relItemId, distributeItemId, commissionId, sellerName, matchId });
    if (!payload) return appError('BAD_REQUEST', '缺少可用的商品 ID（relItemId 与 distributeItemId 都必须有）');
    return this.request({ method: 'POST', path: SHELF_SAVE_PATH, body: payload, idempotent: true, rawBody: true, signal });
  }

  /**
   * 二次确认：把某类提醒标记为「已确认忽略」，之后再发一次同样的 save。
   * 失败时调用方按「仍按第一次的结论」处理，不抛、不重放。
   */
  async ignoreShelfRemind({ relItemId, remindType = null, signal } = {}) {
    const query = buildShelfIgnoreQuery({ relItemId, remindType });
    if (!query.itemId) return appError('BAD_REQUEST', '缺少可用的商品 ID');
    return this.request({ method: 'GET', path: SHELF_IGNORE_PATH, query, idempotent: true, rawBody: true, signal });
  }

  /**
   * 拉最新弹幕（只读，可重试）：解析 data.commentList。
   * 结构异常（非 dict / 缺 data / commentList 非数组）返回空列表——
   * 与上层失效检测的分界一致：网络异常抛给重试，结构异常按「拉到 0 条」。
   */
  async fetchLatestComments({ liveStreamId, tab = 1, signal } = {}) {
    if (!String(liveStreamId || '').trim()) return ok([]);
    const r = await this.request({
      method: 'POST', path: FETCH_COMMENTS_PATH,
      body: { liveStreamId: String(liveStreamId), tab: Number(tab) || 1 },
      idempotent: true, rawBody: true, signal,
    });
    if (!isOk(r)) return r;
    const body = r.value;
    const data = body && typeof body === 'object' ? body.data : null;
    const list = data && typeof data === 'object' ? data.commentList : null;
    return ok(Array.isArray(list) ? list : []);
  }

  /**
   * 发评论（非幂等写）：请求层已把这条路径列进 NON_IDEMPOTENT_WRITE_PATHS，
   * 超时/5xx 只会返回 INDETERMINATE_WRITE，绝不重放。rawBody 让业务码
   * （result!=1）原样交给调用方判，避免把「不知道」误判成失败再发一次。
   */
  async commentPublish({ liveStreamId, commentContent, signal } = {}) {
    if (!String(liveStreamId || '').trim() || !String(commentContent || '').trim()) {
      return appError('BAD_REQUEST', '缺少直播间 ID 或评论内容');
    }
    return this.request({
      method: 'POST', path: COMMENT_PUBLISH_PATH,
      body: { liveStreamId: String(liveStreamId), commentContent: String(commentContent) },
      rawBody: true, signal,
    });
  }

}
