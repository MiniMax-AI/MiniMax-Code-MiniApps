// 轻量 Result 实现：所有可预期的失败都作为值返回，不用异常表达业务失败。
// 这样调用方（路由层、任务链）必须显式处理失败分支，不会因漏 catch 变成 500。

export const ok = (value) => ({ ok: true, value });
export const fail = (error) => ({ ok: false, error });
export const isOk = (r) => Boolean(r) && r.ok === true;
export const isFail = (r) => Boolean(r) && r.ok === false;
export const map = (r, fn) => (isOk(r) ? ok(fn(r.value)) : r);

/** 业务错误：带稳定 code（供 HTTP 状态码映射与前端分支）、用户可读消息、以及可选附加数据。 */
export class AppError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.extra = extra;
  }
}

export const appError = (code, message, extra) => fail(new AppError(code, message, extra));

/** 错误码 -> HTTP 状态。未登记的一律 400，避免把服务端错误伪装成成功。 */
export function httpStatusForCode(code) {
  switch (code) {
    case 'ACCOUNT_NOT_FOUND':
    case 'LOG_NOT_FOUND':
      return 404;
    case 'ACCOUNT_BUSY':
    case 'AUTH_RUNNING':
    case 'CONFIRM_REQUIRED':
      return 409;
    case 'SESSION_INVALID':
      return 401;
    case 'BROWSER_NOT_FOUND':
    case 'BROWSER_LAUNCH_FAILED':
    case 'AUTH_TIMEOUT':
      return 503;
    default:
      return 400;
  }
}

export const errText = (e) => (e instanceof Error ? (e.message || e.name) : String(e));
