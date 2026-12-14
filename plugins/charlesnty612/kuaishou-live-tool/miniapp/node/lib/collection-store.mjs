// 关键词库（D1）与采集累计计数的持久化。
//
// 为什么单独一个文件而不是塞进 catalog.json：关键词是「采什么」的配置，商品库是
// 「采到了什么」的结果。两者写频率差三个数量级（关键词几乎不改、商品每拍都可能写），
// 混在一个文件里就意味着每采一条商品都要重写整份关键词表——一旦进程在这时被杀，
// 丢的是用户的配置，而不是一条可重采的商品。
//
// 三条硬约束：
//   1) 关键词按账号分桶，同一条关键词在同一账号下只留一份（幂等，重复添加不产生第二行）；
//   2) 累计计数单调递增，只用于「界面上能读到采了多少」，不参与业务判定；
//   3) 写盘原子（临时文件 + fsync + rename），进程被杀不会留下半截 JSON。
import path from 'node:path';
import { JsonStore } from './store.mjs';

/** 单个账号最多登记多少个关键词（防手滑粘贴几百行把启动拖慢）。 */
export const KEYWORDS_MAX = 200;

const cleanKeyword = (v) => String(v ?? '').trim().slice(0, 60);

const emptyStats = () => ({
  fetched: 0, accepted: 0, duplicate: 0, belowMin: 0, invalid: 0, failed: 0, runs: 0,
});

const emptyBucket = () => ({ keywords: [], stats: emptyStats(), lastAt: 0 });

export class CollectionStore {
  constructor({ file, now = () => Date.now() } = {}) {
    if (!file) throw new Error('CollectionStore 需要 file');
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
    const raw = loaded.value && typeof loaded.value === 'object' ? loaded.value : {};
    const accounts = raw.accounts && typeof raw.accounts === 'object' && !Array.isArray(raw.accounts)
      ? raw.accounts : {};
    const base = { version: 1, accounts: {} };
    for (const [id, bucket] of Object.entries(accounts)) {
      if (!id || !bucket || typeof bucket !== 'object') continue;
      const kws = [];
      const seen = new Set();
      for (const k of Array.isArray(bucket.keywords) ? bucket.keywords : []) {
        const text = cleanKeyword(typeof k === 'string' ? k : k?.keyword);
        if (!text || seen.has(text)) continue;
        seen.add(text);
        kws.push(text);
      }
      const stats = emptyStats();
      const s = bucket.stats && typeof bucket.stats === 'object' ? bucket.stats : {};
      for (const key of Object.keys(stats)) stats[key] = Math.max(0, Number(s[key]) || 0);
      base.accounts[id] = { keywords: kws, stats, lastAt: Math.max(0, Number(bucket.lastAt) || 0) };
    }
    this.state = base;
    this.corrupt = Boolean(loaded.corrupt);
    this.corruptReason = loaded.reason || null;
    return this;
  }

  #bucket(accountId, create = false) {
    const id = String(accountId ?? '').trim();
    if (!id) throw new Error('缺少账号标识');
    if (!this.state.accounts[id] && create) this.state.accounts[id] = emptyBucket();
    return this.state.accounts[id] || null;
  }

  #enqueue(fn) {
    const run = () => fn();
    const next = this.queue.then(run, run);
    this.queue = next.then(() => {}, () => {});
    return next;
  }

  #save() { return this.store.save(this.state); }

  /** 删除账号：清掉该账号的关键词与采集计数，其它账号分桶原样保留。 */
  removeAccount(accountId) {
    const id = String(accountId ?? '');
    return this.#enqueue(async () => {
      if (!this.state.accounts[id]) return { removed: 0 };
      delete this.state.accounts[id];
      await this.#save();
      return { removed: 1 };
    });
  }

  /** 某账号的关键词列表（顺序即采集顺序）。 */
  listKeywords(accountId) {
    const b = this.#bucket(accountId);
    return b ? b.keywords.slice() : [];
  }

  /**
   * 添加关键词。返回 { added, reason }：
   *   added=true     真新增
   *   reason=exists  已在列表（幂等）
   *   reason=empty   空串/纯空白
   *   reason=full    已达上限 KEYWORDS_MAX
   */
  addKeyword(accountId, keyword) {
    return this.#enqueue(async () => {
      const text = cleanKeyword(keyword);
      if (!text) return { added: false, reason: 'empty' };
      const b = this.#bucket(accountId, true);
      if (b.keywords.includes(text)) return { added: false, reason: 'exists' };
      if (b.keywords.length >= KEYWORDS_MAX) return { added: false, reason: 'full' };
      b.keywords.push(text);
      await this.#save();
      return { added: true, reason: 'ok' };
    });
  }

  /** 批量添加（粘贴多行）：逐条按 addKeyword 的口径处理。 */
  addKeywords(accountId, list) {
    return this.#enqueue(async () => {
      const b = this.#bucket(accountId, true);
      const out = { added: [], exists: [], empty: 0, full: 0 };
      let dirty = false;
      for (const raw of Array.isArray(list) ? list : []) {
        const text = cleanKeyword(raw);
        if (!text) { out.empty += 1; continue; }
        if (b.keywords.includes(text)) { out.exists.push(text); continue; }
        if (b.keywords.length >= KEYWORDS_MAX) { out.full += 1; continue; }
        b.keywords.push(text);
        out.added.push(text);
        dirty = true;
      }
      if (dirty) await this.#save();
      return out;
    });
  }

  /** 删除关键词（不存在则忽略）。 */
  removeKeyword(accountId, keyword) {
    return this.#enqueue(async () => {
      const text = cleanKeyword(keyword);
      const b = this.#bucket(accountId);
      if (!b || !text) return { removed: 0 };
      const before = b.keywords.length;
      b.keywords = b.keywords.filter((k) => k !== text);
      const removed = before - b.keywords.length;
      if (removed) await this.#save();
      return { removed };
    });
  }

  /**
   * 累加采集计数（单调）。只记录事实，不做任何判定。
   * 任何一项非法都按 0 处理，避免把一次脏数据写进长期累计里。
   */
  bumpStats(accountId, delta = {}) {
    return this.#enqueue(async () => {
      const b = this.#bucket(accountId, true);
      for (const key of ['fetched', 'accepted', 'duplicate', 'belowMin', 'invalid', 'failed']) {
        const n = Number(delta[key]);
        if (Number.isFinite(n) && n > 0) b.stats[key] += Math.trunc(n);
      }
      if (delta.run) b.stats.runs += 1;
      b.lastAt = this.now();
      await this.#save();
      return { ...b.stats };
    });
  }

  stats(accountId) {
    const b = this.#bucket(accountId);
    return b ? { ...b.stats } : emptyStats();
  }

  /** 界面视图：关键词 + 累计计数 + 作用域上限。 */
  snapshot(accountId) {
    return {
      keywords: this.listKeywords(accountId),
      stats: this.stats(accountId),
      lastAt: this.#bucket(accountId)?.lastAt || 0,
      limits: { keywordsMax: KEYWORDS_MAX },
    };
  }
}
