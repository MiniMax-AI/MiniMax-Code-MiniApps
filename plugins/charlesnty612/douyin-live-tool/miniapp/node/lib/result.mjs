// 轻量 Result 实现，替代 @praha/byethrow，零依赖
export const ok = (value) => ({ ok: true, value });
export const fail = (error) => ({ ok: false, error: error instanceof Error ? error : new Error(String(error)) });
export const isOk = (r) => r && r.ok === true;
export const isFail = (r) => r && r.ok === false;
export const map = (r, fn) => isOk(r) ? ok(fn(r.value)) : r;
export const andThen = (r, fn) => isOk(r) ? fn(r.value) : r;
export const unwrap = (r) => { if (isOk(r)) return r.value; throw r.error; };
export const errText = (e) => e instanceof Error ? (e.stack || e.message) : String(e);

// 平台异常类型：页面/元素/文案不符/不可用/超出次数/空列表/取消/发送未确认
export class PlatformError extends Error {
  constructor(name, detail) { super(detail); this.name = name; this.detail = detail; }
}
export const PageNotFound = () => new PlatformError('PageNotFoundError', '页面不存在或已关闭，请先连接中控台');
export const ElementNotFound = (name) => new PlatformError('ElementNotFoundError', `未找到元素：${name}`);
export const ContentMismatch = (cur, target) => new PlatformError('ElementContentMismatchedError', `按钮文案不符：当前「${cur}」，期望「${target}」`);
export const ElementDisabled = (name) => new PlatformError('ElementDisabledError', `元素不可用：${name}`);
export const MaxRetry = (what, n) => new PlatformError('MaxTryCountExceededError', `${what}超过最大尝试次数 ${n}`);
export const EmptyGoods = () => new PlatformError('EmptyGoodsListError', '直播商品列表为空');
export const Abort = () => new PlatformError('AbortError', '操作已取消');
// 发送结果未确认：既不能算「已发送」，也不能重试（重试可能把已发出的再发一遍）
export const SendUnconfirmed = (detail) => new PlatformError('SendUnconfirmedError',
  detail || '发送结果未确认：可能已发出也可能未发出，请到中控台核查这条评论/回复');
export const isSendUnconfirmed = (e) => !!e && (e.name === 'SendUnconfirmedError' || e.code === 'SEND_UNCONFIRMED');
// 空内容绝不能当成一条真实评论发出去
export const EmptyComment = () => new PlatformError('EmptyCommentError', '评论内容为空，已跳过发送');
export const isAbort = (e) => e && (e.name === 'AbortError' || e instanceof PlatformError && e.name === 'AbortError');
