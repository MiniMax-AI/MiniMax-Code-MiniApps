// 登录态校验（A3）：一次只读探测 + 超时收口 + 业务判定。
//
// 判定口径（缺一条就会把"失效"显示成"在线"，用户以为能播，实际所有写操作都会失败）：
//   1) 有 pickSuccess 时以它为准（布尔/数字/字符串都吃）；
//   2) 没有 pickSuccess 时回退 result === 1 或 "1"；
//   3) 绝不能用 data === 1 这类恒假分支：data 是对象时永远不等于 1，
//      失效的 cookie 会被判成在线。
//
// 超时用 Promise.race 收口，并**同时**中止底层请求：只 race 不 abort 会让
// 请求在后台继续挂着，几十次校验后连接池被占满。
import { ok, fail, AppError, isOk } from './result.mjs';
import { ERROR_CODES, pickSuccess, hasSessionKeyword } from './ks-errors.mjs';

export const CHECK_TIMEOUT_MS = 30000;
const FAIL_DETAIL_LIMIT = 80;
const TIMEOUT_LIMIT = 60;
const ERROR_LIMIT = 80;

/** 响应 -> {ok, message}。非对象响应按异常处理（与既有实现一致）。 */
export function judgeLoginState(resp) {
  if (!resp || typeof resp !== 'object' || Array.isArray(resp)) {
    throw new TypeError('响应不是对象，无法判定登录态');
  }
  const hasPick = resp.pickSuccess !== undefined && resp.pickSuccess !== null;
  const passed = hasPick ? pickSuccess(resp.pickSuccess) : pickSuccess(resp.result);
  if (passed) return { ok: true, message: '在线' };
  const raw = resp.errorMsg || resp.pickFailMsg || JSON.stringify(resp);
  return { ok: false, message: '失效:' + String(raw ?? '').slice(0, FAIL_DETAIL_LIMIT) };
}

/** 三种来源（响应 / 超时 / 异常）统一映射成 {ok, message}。 */
export function probeResult({ resp, timeoutError, error } = {}) {
  if (timeoutError) {
    const text = String(timeoutError?.message || timeoutError);
    return { ok: false, message: '校验超时: ' + text.slice(0, TIMEOUT_LIMIT) };
  }
  if (error) {
    const text = String(error?.message || error);
    return { ok: false, message: '异常:' + text.slice(0, ERROR_LIMIT) };
  }
  return judgeLoginState(resp);
}

/** 从 sys/info 响应里尽力取昵称；取不到就返回空串，绝不猜。 */
export function extractNickname(body) {
  if (!body || typeof body !== 'object') return '';
  const pools = [body.data, body.result && typeof body.result === 'object' ? body.result : null, body];
  for (const pool of pools) {
    if (!pool || typeof pool !== 'object') continue;
    for (const key of ['sellerName', 'sellerNick', 'nickName', 'nickname', 'userName', 'userNick']) {
      const v = pool[key];
      if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 40);
    }
  }
  return '';
}

export class AccountChecker {
  constructor({ clientFactory, timeoutMs = CHECK_TIMEOUT_MS } = {}) {
    if (typeof clientFactory !== 'function') throw new Error('AccountChecker 需要 clientFactory');
    this.clientFactory = clientFactory;
    this.timeoutMs = Math.max(1000, Number(timeoutMs) || CHECK_TIMEOUT_MS);
  }

  /**
   * 校验一个账号。返回 Result：
   *   成功时 value = { status: 'online'|'offline'|'expired', message, nickname }
   *   本地缺少登录态 => fail(NO_COOKIES)
   */
  async check({ accountId, cookies, signal } = {}) {
    if (!Array.isArray(cookies) || cookies.length === 0) {
      return fail(new AppError('NO_COOKIES', '本机没有该账号的登录态，请重新扫码授权'));
    }
    const controller = new AbortController();
    const onOuterAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', onOuterAbort, { once: true });
    }
    let timer = null;
    const timeoutError = new Error('超过 ' + Math.round(this.timeoutMs / 1000) + ' 秒未返回');
    const limit = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(timeoutError);
      }, this.timeoutMs);
    });

    try {
      const client = this.clientFactory({ accountId, cookies, signal: controller.signal });
      const race = await Promise.race([client.sysInfo({ signal: controller.signal }), limit]);
      if (isOk(race)) {
        // P2-1：HTTP 200 经 judgeLoginState 判定失败=会话失效(expired)；
        // 只有非对象响应这类解析异常(parseError)才算临时错误(offline)。
        let judged;
        let parseError = false;
        try {
          judged = judgeLoginState(race.value);
        } catch (e) {
          parseError = true;
          judged = probeResult({ error: e });
        }
        return ok({
          status: judged.ok ? 'online' : (parseError ? 'offline' : 'expired'),
          message: judged.message,
          nickname: judged.ok ? extractNickname(race.value) : '',
        });
      }
      return ok(this.#mapFailure(race));
    } catch (e) {
      if (e === timeoutError) {
        return ok({ status: 'offline', message: probeResult({ timeoutError: e }).message, nickname: '' });
      }
      if (controller.signal.aborted) {
        return ok({ status: 'offline', message: '校验已中止', nickname: '', aborted: true });
      }
      return ok({ status: 'offline', message: probeResult({ error: e }).message, nickname: '' });
    } finally {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onOuterAbort);
    }
  }

  #mapFailure(result) {
    const code = result.error?.code;
    const message = result.error?.message || '校验失败';
    if (code === ERROR_CODES.SESSION_INVALID) {
      return { status: 'expired', message: '登录失效：' + String(message).slice(0, 120), nickname: '' };
    }
    if (code === ERROR_CODES.TIMEOUT) {
      return { status: 'offline', message: probeResult({ timeoutError: result.error }).message, nickname: '' };
    }
    if (code === ERROR_CODES.NETWORK_ERROR) {
      return { status: 'offline', message: probeResult({ error: result.error }).message, nickname: '' };
    }
    if (code === ERROR_CODES.PLATFORM_ERROR) {
      // P2-1：平台错误里带登录失效文案才算 expired；普通业务失败维持 offline（T4）。
      const status = hasSessionKeyword(message) ? 'expired' : 'offline';
      return { status, message: '失效:' + String(message).slice(0, FAIL_DETAIL_LIMIT), nickname: '' };
    }
    if (code === ERROR_CODES.RATE_LIMITED) {
      return { status: 'offline', message: '平台限流：' + message, nickname: '' };
    }
    return { status: 'offline', message: '异常:' + String(message).slice(0, ERROR_LIMIT), nickname: '' };
  }
}
