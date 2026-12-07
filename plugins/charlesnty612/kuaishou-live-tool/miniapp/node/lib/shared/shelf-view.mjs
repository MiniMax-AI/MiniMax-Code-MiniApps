// 货架归属视图：纯映射，owner 由调用方按账号取好传入（本模块不看任何状态）。
import { SHELF_OWNER, shelfOwnerText } from '../stock.mjs';

/** 备货 / 自动补上架正在跑时，货架归它；界面上手动上下车要据此禁用。 */
export function buildShelfOwnerView(accountId, shelfOwnerOf) {
  const id = String(accountId ?? '');
  const owner = id ? shelfOwnerOf(id) : SHELF_OWNER.NONE;
  return { accountId: id, owner, text: shelfOwnerText(owner) };
}
