// 账号访问纯助手：state 访问器由调用方注入，本模块不持有任何状态。
import { AppError } from '../result.mjs';

/** 账号标识归一化 + 记录校验。find 由调用方注入（只读 state.accounts）。 */
export function requireAccount(accountId, find) {
  const id = String(accountId ?? '');
  if (!id) return { error: new AppError('BAD_REQUEST', '缺少账号标识') };
  const rec = find(id);
  if (!rec) return { error: new AppError('ACCOUNT_NOT_FOUND', '账号不存在：' + id) };
  return { id, rec };
}

/** 登录态归一化：空数组视为没有登录态。 */
export function normalizeCookies(cookies) {
  return Array.isArray(cookies) && cookies.length ? cookies : null;
}
