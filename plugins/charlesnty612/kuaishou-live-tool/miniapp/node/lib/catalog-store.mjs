// 本地商品库与固定商品区的持久化。
//
// 三条硬约束，每条都对应一个会真实发生的坏结果：
//   1) 入库幂等：同一 relItemId 只允许一行。重复点击"加入本地库"、批量导入里同一个
//      ID 出现两次、先按链接导入又按关键词入库，都不该多出一行——否则后续上车/讲解
//      会对同一件商品重复动作；
//   2) 固定区上限 150：这是用户定的容量（小黄车 200 位要留出轮换空间）。卡在写入层
//      而不是界面层，任何一条新增路径都绕不过去；
//   3) 写盘原子：整个文件用临时文件 + rename 落盘，进程被关掉不会留下半截 JSON。
//
// 只存归一化后的字段，**不存平台原始响应**：原始响应里可能带平台侧的内部标识，
// 存下来既无用途，又扩大了导出/排查时泄露面。
import path from 'node:path';
import { JsonStore } from './store.mjs';
import { soldGate } from './catalog.mjs';

/** 固定商品区上限。 */
export const FIXED_MAX = 150;

/** 加货架被平台明确拒绝的上限次数（达到后不再自动重试）。 */
export const SHELF_FAIL_LIMIT = 3;

export const ADD_REASONS = Object.freeze({
  OK: 'ok',
  EXISTS: 'exists',
  INVALID: 'invalid',
  ZERO_SALES: 'zero_sales',
  FULL: 'full',
});

const emptyAccount = () => ({ local: [], fixed: [] });

const clone = (v) => JSON.parse(JSON.stringify(v ?? null));

const cleanId = (v) => String(v ?? '').trim();

/**
 * 取字段文本：同时兼容"已归一化的商品"（camelCase）与平台原始商品（平台键名）。
 * 两条入口（搜索结果、按 ID 验证结果）都必须写进同一种记录，不能让其中一条把标题
 * 落成空串。
 */
function fieldText(item, camel, platformKey) {
  const v = item?.[camel] ?? (platformKey ? item?.[platformKey] : undefined);
  return v === undefined || v === null ? '' : String(v);
}

/** 月销量取值：两种键名都认；两个都没有才算"数据缺口"。 */
function soldOf(item) {
  if (!item || typeof item !== 'object') return { present: false, value: '' };
  for (const key of ['soldCount', 'soldCountThirtyDays']) {
    if (!(key in item)) continue;
    const v = item[key];
    if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) continue;
    return { present: true, value: v };
  }
  return { present: false, value: '' };
}

/** 本地商品记录：字段与平台一一对应，另加本机状态位。 */
function toLocalRecord(item, { now, addedFrom, shelved }) {
  const at = now();
  return {
    relItemId: cleanId(item.relItemId),
    distributeItemId: cleanId(fieldText(item, 'distributeItemId')),
    title: fieldText(item, 'title', 'itemTitle'),
    price: fieldText(item, 'price', 'zkFinalPrice') || fieldText(item, 'reservePrice'),
    seller: fieldText(item, 'seller', 'sellerName'),
    commissionRate: fieldText(item, 'commissionRate'),
    profitAmount: fieldText(item, 'profitAmount'),
    soldCount: fieldText(item, 'soldCount', 'soldCountThirtyDays'),
    imgUrl: fieldText(item, 'imgUrl', 'itemImgUrl'),
    addedFrom: String(addedFrom || item.addedFrom || 'manual').slice(0, 32),
    addedAt: at,
    // 本阶段没有上货架流水线，新入库一律"待上货架"，界面据此显示货架状态。
    shelvedAt: shelved ? at : 0,
    cartAddedAt: 0,
    lastExplainedAt: 0,
    shelfFails: 0,
    shelfState: '',
    shelfDetail: '',
    shelfTriedAt: 0,
    authBlocked: 0,
  };
}

export class CatalogStore {
  constructor({ file, now = () => Date.now() } = {}) {
    if (!file) throw new Error('CatalogStore 需要 file');
    this.file = path.resolve(file);
    this.now = now;
    this.store = new JsonStore({ file: this.file, defaults: () => ({ version: 1, accounts: {} }) });
    this.state = { version: 1, accounts: {} };
    this.queue = Promise.resolve();
    this.corrupt = false;
    this.corruptReason = null;
  }

  async load() {
    const loaded = await this.store.load();
    const base = { version: 1, accounts: {} };
    const raw = loaded.value && typeof loaded.value === 'object' ? loaded.value : {};
    const accounts = raw.accounts && typeof raw.accounts === 'object' && !Array.isArray(raw.accounts)
      ? raw.accounts : {};
    for (const [id, bucket] of Object.entries(accounts)) {
      if (!id) continue;
      const b = bucket && typeof bucket === 'object' ? bucket : {};
      base.accounts[id] = {
        local: Array.isArray(b.local) ? b.local.filter((x) => x && typeof x === 'object' && cleanId(x.relItemId)) : [],
        fixed: Array.isArray(b.fixed) ? b.fixed.filter((x) => x && typeof x === 'object' && cleanId(x.relItemId)) : [],
      };
    }
    this.state = base;
    this.corrupt = Boolean(loaded.corrupt);
    this.corruptReason = loaded.reason || null;
    return this;
  }

  #bucket(accountId, create = false) {
    const id = cleanId(accountId);
    if (!id) throw new Error('缺少账号标识');
    if (!this.state.accounts[id] && create) this.state.accounts[id] = emptyAccount();
    return this.state.accounts[id] || null;
  }

  #enqueue(fn) {
    const run = () => fn();
    const next = this.queue.then(run, run);
    this.queue = next.then(() => {}, () => {});
    return next;
  }

  #save() {
    return this.store.save(this.state);
  }

  /** 删除账号：清掉该账号本地库/固定区/搜索态，其它账号分桶原样保留。 */
  removeAccount(accountId) {
    const id = String(accountId ?? '');
    return this.#enqueue(async () => {
      if (!this.state.accounts[id]) return { removed: 0 };
      delete this.state.accounts[id];
      await this.#save();
      return { removed: 1 };
    });
  }

  /** 全部本地商品（入库顺序，最老在前，与列表页展示一致）。 */
  listLocal(accountId) {
    const b = this.#bucket(accountId);
    return clone(b ? b.local : []);
  }

  /** 本地库里的 relItemId 集合（用于标记"已在库"与幂等跳过）。 */
  localIds(accountId) {
    const b = this.#bucket(accountId);
    return new Set((b ? b.local : []).map((x) => cleanId(x.relItemId)));
  }

  /**
   * 入库。返回 { added, reason }：
   *   added=true  reason=ok        本次真的新增了一行
   *   added=false reason=exists    已在库（幂等跳过，不产生重复行）
   *   added=false reason=zero_sales 月销量低于门槛
   *   added=false reason=invalid   没有有效 relItemId
   */
  addLocal(accountId, item, { shelved = false, addedFrom = 'manual' } = {}) {
    return this.#enqueue(async () => {
      const rid = cleanId(item?.relItemId);
      if (!rid) return { added: false, reason: ADD_REASONS.INVALID };
      const sold = soldOf(item);
      const gate = sold.present ? soldGate({ soldCount: sold.value }) : { ok: true, reason: 'missing' };
      if (!gate.ok) return { added: false, reason: ADD_REASONS.ZERO_SALES };
      const b = this.#bucket(accountId, true);
      if (b.local.some((x) => cleanId(x.relItemId) === rid)) {
        return { added: false, reason: ADD_REASONS.EXISTS };
      }
      b.local.push(toLocalRecord({ ...item, relItemId: rid }, { now: this.now, addedFrom, shelved }));
      await this.#save();
      return { added: true, reason: ADD_REASONS.OK };
    });
  }

  /** 批量入库：逐条按 addLocal 的口径处理，任一条已存在只跳过它自己。 */
  addLocalMany(accountId, items, options = {}) {
    return this.#enqueue(async () => {
      const b = this.#bucket(accountId, true);
      const result = { added: [], exists: [], zeroSales: [], invalid: [] };
      let dirty = false;
      for (const item of Array.isArray(items) ? items : []) {
        const rid = cleanId(item?.relItemId);
        if (!rid) { result.invalid.push(item); continue; }
        const sold = soldOf(item);
        const gate = sold.present ? soldGate({ soldCount: sold.value }) : { ok: true, reason: 'missing' };
        if (!gate.ok) { result.zeroSales.push(rid); continue; }
        if (b.local.some((x) => cleanId(x.relItemId) === rid)) { result.exists.push(rid); continue; }
        b.local.push(toLocalRecord({ ...item, relItemId: rid }, {
          now: this.now, addedFrom: options.addedFrom, shelved: options.shelved,
        }));
        result.added.push(rid);
        dirty = true;
      }
      if (dirty) await this.#save();
      return result;
    });
  }

  /** 删除本地商品（不存在的 id 忽略）。 */
  deleteLocal(accountId, ids) {
    return this.#enqueue(async () => {
      const wanted = new Set((Array.isArray(ids) ? ids : [ids]).map(cleanId).filter(Boolean));
      if (!wanted.size) return { removed: 0 };
      const b = this.#bucket(accountId);
      if (!b) return { removed: 0 };
      const before = b.local.length;
      b.local = b.local.filter((x) => !wanted.has(cleanId(x.relItemId)));
      const removed = before - b.local.length;
      if (removed) await this.#save();
      return { removed };
    });
  }

  /** 清空本地库（调用方必须先做二次确认，本层不做交互）。 */
  clearLocal(accountId) {
    return this.#enqueue(async () => {
      const b = this.#bucket(accountId);
      if (!b) return { removed: 0 };
      const removed = b.local.length;
      b.local = [];
      if (removed) await this.#save();
      return { removed };
    });
  }

  /**
   * 标记为"待手动授权"：平台要求用户先在快手侧手动上架一次完成授权时写入。
   * 直接把 shelfFails 顶到上限，等价于"不再自动重试"，与普通失败（逐个累计）可区分。
   */
  markAuthBlocked(accountId, ids) {
    return this.#enqueue(async () => {
      const wanted = new Set((Array.isArray(ids) ? ids : [ids]).map(cleanId).filter(Boolean));
      const b = this.#bucket(accountId);
      if (!b || !wanted.size) return { updated: 0, missing: [...wanted] };
      const missing = [];
      let updated = 0;
      for (const rid of wanted) {
        const row = b.local.find((x) => cleanId(x.relItemId) === rid);
        if (!row) { missing.push(rid); continue; }
        row.authBlocked = 1;
        row.shelfFails = SHELF_FAIL_LIMIT;
        updated += 1;
      }
      if (updated) await this.#save();
      return { updated, missing };
    });
  }

  /**
   * 把"待手动授权"放回待上架队列（authBlocked + shelfFails 双清）。
   *
   * **这不是上架**：只是让它重新成为候选，真正上架要等上架流水线碰到它。
   * 返回 { updated, missing }，调用方据此如实告知用户，不许显示成"已上架"。
   */
  clearAuthBlock(accountId, ids) {
    return this.#enqueue(async () => {
      const wanted = new Set((Array.isArray(ids) ? ids : [ids]).map(cleanId).filter(Boolean));
      const b = this.#bucket(accountId);
      if (!b || !wanted.size) return { updated: 0, missing: [...wanted] };
      const missing = [];
      let updated = 0;
      for (const rid of wanted) {
        const row = b.local.find((x) => cleanId(x.relItemId) === rid);
        if (!row) { missing.push(rid); continue; }
        row.authBlocked = 0;
        row.shelfFails = 0;
        updated += 1;
      }
      if (updated) await this.#save();
      return { updated, missing };
    });
  }

  // ---------------- 固定商品区 ----------------

  listFixed(accountId) {
    const b = this.#bucket(accountId);
    return clone(b ? b.fixed : []);
  }

  fixedIds(accountId) {
    const b = this.#bucket(accountId);
    return new Set((b ? b.fixed : []).map((x) => cleanId(x.relItemId)));
  }

  fixedCount(accountId) {
    const b = this.#bucket(accountId);
    return b ? b.fixed.length : 0;
  }

  /**
   * 加入固定区。返回 { added, reason }：
   *   ok      新增成功
   *   exists  已在固定区（幂等，仍算成功）
   *   full    已达上限 FIXED_MAX，未写入
   *   invalid 没有有效 ID
   */
  addFixed(accountId, { relItemId, title = '', price = '' } = {}) {
    return this.#enqueue(async () => {
      const rid = cleanId(relItemId);
      if (!rid) return { added: false, reason: ADD_REASONS.INVALID };
      const b = this.#bucket(accountId, true);
      if (b.fixed.some((x) => cleanId(x.relItemId) === rid)) {
        return { added: false, reason: ADD_REASONS.EXISTS };
      }
      if (b.fixed.length >= FIXED_MAX) return { added: false, reason: ADD_REASONS.FULL };
      b.fixed.push({
        relItemId: rid, title: String(title ?? ''), price: String(price ?? ''), addedAt: this.now(),
      });
      await this.#save();
      return { added: true, reason: ADD_REASONS.OK };
    });
  }

  deleteFixed(accountId, ids) {
    return this.#enqueue(async () => {
      const wanted = new Set((Array.isArray(ids) ? ids : [ids]).map(cleanId).filter(Boolean));
      if (!wanted.size) return { removed: 0 };
      const b = this.#bucket(accountId);
      if (!b) return { removed: 0 };
      const before = b.fixed.length;
      b.fixed = b.fixed.filter((x) => !wanted.has(cleanId(x.relItemId)));
      const removed = before - b.fixed.length;
      if (removed) await this.#save();
      return { removed };
    });
  }

  /** 给前端的一份视图（含上限与计数，避免界面自己算）。 */
  snapshot(accountId) {
    const local = this.listLocal(accountId);
    const fixed = this.listFixed(accountId);
    return {
      local,
      fixed,
      counts: {
        local: local.length,
        fixed: fixed.length,
        authBlocked: local.filter((x) => Number(x.authBlocked) > 0).length,
        carted: local.filter((x) => Number(x.cartAddedAt) > 0).length,
        shelfUnknown: local.filter((x) => String(x.shelfState || '') === 'unknown').length,
        shelved: local.filter((x) => Number(x.shelvedAt) > 0).length,
      },
      limits: { fixedMax: FIXED_MAX, shelfFailLimit: SHELF_FAIL_LIMIT },
    };
  }

  /**
   * 加货架的结论回写本地库。
   *
   * 三态必须分别落位，不能把 unknown 写成失败：失败会让人再点一次「加货架」，
   * 而那会是一次真实的写入（平台可能已经上架了）。
   *   success -> shelvedAt 置位、shelfState=success、shelfFails 清零
   *   failure -> shelfFails+1、shelfState=failure、authBlocked 按平台归类
   *   unknown -> 只记 shelfState=unknown 与时间，**不动** shelvedAt / shelfFails
   */
  markShelfResult(accountId, relItemId, {
    state, authRequired = false, detail = '', fatal = false,
  } = {}) {
    return this.#enqueue(async () => {
      const rid = cleanId(relItemId);
      const b = this.#bucket(accountId);
      if (!rid || !b) return { updated: false };
      const row = b.local.find((x) => cleanId(x.relItemId) === rid);
      if (!row) return { updated: false };
      const at = this.now();
      row.shelfState = String(state || 'unknown');
      row.shelfDetail = String(detail || '').slice(0, 200);
      row.shelfTriedAt = at;
      if (state === 'success') {
        row.shelvedAt = at;
        row.shelfFails = 0;
        row.authBlocked = 0;
      } else if (state === 'failure') {
        row.shelfFails = (Number(row.shelfFails) || 0) + 1;
        if (authRequired) {
          row.authBlocked = 1;
          row.shelfFails = SHELF_FAIL_LIMIT;
        } else if (fatal) {
          // 不可重试（缺分销商品 ID 这类）：直接把失败次数顶到上限，让它退出自动队列。
          // 不置 authBlocked —— 那个字段的含义是「等你去快手侧手动授权」，不能挪用来
          // 表达「这条货缺字段」，否则界面上的「待手动授权」会混进一批假货。
          row.shelfFails = SHELF_FAIL_LIMIT;
        }
      }
      await this.#save();
      return {
        updated: true, shelfState: row.shelfState, shelvedAt: row.shelvedAt,
        shelfFails: row.shelfFails, authBlocked: row.authBlocked,
      };
    });
  }

  /** 上车成功的回写：记录首次上车时间（单调标记，用于「这件是否已经上过车」）。 */
  markCartAdded(accountId, ids) {
    return this.#enqueue(async () => {
      const wanted = new Set((Array.isArray(ids) ? ids : [ids]).map(cleanId).filter(Boolean));
      const b = this.#bucket(accountId);
      if (!b || !wanted.size) return { updated: 0 };
      let updated = 0;
      for (const row of b.local) {
        const rid = cleanId(row.relItemId);
        if (!wanted.has(rid)) continue;
        if (Number(row.cartAddedAt) > 0) continue;
        row.cartAddedAt = this.now();
        updated += 1;
      }
      if (updated) await this.#save();
      return { updated };
    });
  }

  /** 讲解成功的回写：记录最后一次成功讲解时间（结算默认豁免的窗口终点）。旧记录缺字段按 0 处理。 */
  markExplained(accountId, relItemId) {
    return this.#enqueue(async () => {
      const rid = cleanId(relItemId);
      const b = this.#bucket(accountId);
      if (!b || !rid) return { updated: false };
      const row = b.local.find((x) => cleanId(x.relItemId) === rid);
      if (!row) return { updated: false };
      row.lastExplainedAt = this.now();
      await this.#save();
      return { updated: true };
    });
  }

  /** 平台报「不在架」时淘汰本地候选：清已上架标记并累计失败次数（不动上车时间）。 */
  markNotOnShelf(accountId, ids) {
    return this.#enqueue(async () => {
      const wanted = new Set((Array.isArray(ids) ? ids : [ids]).map(cleanId).filter(Boolean));
      const b = this.#bucket(accountId);
      if (!b || !wanted.size) return { updated: 0 };
      let updated = 0;
      for (const row of b.local) {
        if (!wanted.has(cleanId(row.relItemId))) continue;
        row.shelvedAt = 0;
        row.shelfState = 'failure';
        row.shelfFails = (Number(row.shelfFails) || 0) + 1;
        updated += 1;
      }
      if (updated) await this.#save();
      return { updated };
    });
  }

  /**
   * 成交商品升级到固定区（就地写入）。
   *
   * 返回 { upgraded, capped }：capped=true 表示固定区已满，本轮不再升级
   * （不自动降级已有固定商品，那是用户手动管理的事）。
   */
  upgradeToFixed(accountId, { ids = [], sales = {} } = {}) {
    return this.#enqueue(async () => {
      const b = this.#bucket(accountId);
      if (!b) return { upgraded: 0, capped: false };
      const upgraded = [];
      let capped = false;
      for (const raw of ids) {
        const id = Number(raw);
        if (!Number.isSafeInteger(id)) continue;
        const rid = String(id);
        const sold = sales[id];
        if (!(typeof sold === 'number' && sold > 0)) continue;
        if (b.fixed.some((x) => cleanId(x.relItemId) === rid)) continue;
        if (b.fixed.length >= FIXED_MAX) { capped = true; break; }
        const local = b.local.find((x) => cleanId(x.relItemId) === rid);
        b.fixed.push({
          relItemId: rid,
          title: String(local?.title ?? ''),
          price: String(local?.price ?? ''),
          addedAt: this.now(),
          fromSold: Number(sold),
        });
        upgraded.push(rid);
      }
      if (upgraded.length) await this.#save();
      return { upgraded: upgraded.length, ids: upgraded, capped };
    });
  }

  /** 一条本地商品记录（供编排层拿 title/distributeItemId 等字段时用）。 */
  findLocal(accountId, relItemId) {
    const b = this.#bucket(accountId);
    const rid = cleanId(relItemId);
    if (!b || !rid) return null;
    const row = b.local.find((x) => cleanId(x.relItemId) === rid);
    return row ? clone(row) : null;
  }

}
