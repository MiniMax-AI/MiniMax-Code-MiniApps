// 统计计数：本轮上车 / 累计上车 / 讲解次数。
//
// 口径与业务语义绑定，不能混：
//   - 本轮（roundCarted）：本次直播/本次任务链内上车的件数，每轮开始时清零；
//   - 累计（totalCarted）：跨轮累加，永不清零（历史累计允许近似，不做跨表补偿）；
//   - 讲解（explainedByItem）：按商品累计，用于「这件讲了几次」与防重复讲解。
// 全部落本地文件，不做任何上报。
import path from 'node:path';
import { JsonStore } from './store.mjs';

export const emptyStats = () => ({
  accounts: {},
  version: 1,
});

const emptyAccountStats = () => ({
  roundStartedAt: 0,
  roundCarted: 0,
  totalCarted: 0,
  explainedTotal: 0,
  explainedByItem: {},
  updatedAt: 0,
});

export class StatsStore {
  constructor({ file, now = () => Date.now() }) {
    this.now = now;
    this.store = new JsonStore({ file, defaults: emptyStats });
    this.state = emptyStats();
    this.loaded = false;
  }

  async load() {
    const r = await this.store.load();
    const base = emptyStats();
    if (r.value && typeof r.value.accounts === 'object' && r.value.accounts) {
      base.accounts = r.value.accounts;
    }
    this.state = base;
    this.loaded = true;
    return r;
  }

  #account(accountId) {
    const id = String(accountId ?? '');
    if (!this.state.accounts[id]) this.state.accounts[id] = emptyAccountStats();
    const a = this.state.accounts[id];
    if (!a.explainedByItem || typeof a.explainedByItem !== 'object') a.explainedByItem = {};
    return a;
  }

  snapshot(accountId) {
    const a = this.#account(accountId);
    const byItem = Object.entries(a.explainedByItem)
      .map(([id, count]) => ({ id, count: Number(count) || 0 }))
      .sort((x, y) => y.count - x.count);
    return {
      roundStartedAt: Number(a.roundStartedAt) || 0,
      roundCarted: Number(a.roundCarted) || 0,
      totalCarted: Number(a.totalCarted) || 0,
      explainedTotal: Number(a.explainedTotal) || 0,
      explainedItems: byItem.length,
      explainedTop: byItem.slice(0, 20),
      updatedAt: Number(a.updatedAt) || 0,
    };
  }

  async cartAdded(accountId, n = 1) {
    const delta = Math.max(0, Number(n) || 0);
    if (!delta) return this.snapshot(accountId);
    const a = this.#account(accountId);
    a.roundCarted += delta;
    a.totalCarted += delta;
    a.updatedAt = this.now();
    await this.store.save(this.state);
    return this.snapshot(accountId);
  }

  async explained(accountId, itemId) {
    const key = String(itemId ?? '');
    if (!key) throw new Error('explained 需要 itemId');
    const a = this.#account(accountId);
    a.explainedByItem[key] = (Number(a.explainedByItem[key]) || 0) + 1;
    a.explainedTotal += 1;
    a.updatedAt = this.now();
    await this.store.save(this.state);
    return this.snapshot(accountId);
  }

  /** 删除账号：只删该账号的统计桶，不动其它账号。 */
  async remove(accountId) {
    const id = String(accountId ?? '');
    if (!Object.prototype.hasOwnProperty.call(this.state.accounts, id)) return { removed: 0 };
    delete this.state.accounts[id];
    await this.store.save(this.state);
    return { removed: 1 };
  }

  /** 开始新一轮：只清本轮计数，累计与讲解历史保留。 */
  async startRound(accountId) {
    const a = this.#account(accountId);
    a.roundStartedAt = this.now();
    a.roundCarted = 0;
    a.updatedAt = this.now();
    await this.store.save(this.state);
    return this.snapshot(accountId);
  }
}
