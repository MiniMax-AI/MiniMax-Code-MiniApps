// 跟播配置持久化：关键词回复库（keyword_replies）与定时场控文案（field_control_msgs）。
//
// 数据按账号分桶落一个文件，写操作走 JsonStore 的原子写 + 串行队列：
//   - 关键词不重复入库（大小写不敏感），重启后仍在；
//   - 场控文案按「非空行去重保序 + 按位置 diff」落盘，禁用行由调用方保留。
// 这些都是纯数据操作，不碰平台、不碰账号身份。
import { JsonStore } from './store.mjs';

const defaults = () => ({ version: 1, accounts: {} });

const bucket = (data, accountId) => {
  const id = String(accountId || '');
  if (!data.accounts[id]) data.accounts[id] = { keywordReplies: [], fieldMsgs: [] };
  const b = data.accounts[id];
  if (!Array.isArray(b.keywordReplies)) b.keywordReplies = [];
  if (!Array.isArray(b.fieldMsgs)) b.fieldMsgs = [];
  return b;
};

/** 编辑框原文 -> 非空行去重保序（保持用户输入顺序）。 */
export function collectNewLines(raw) {
  const out = [];
  const seen = new Set();
  for (const ln of String(raw || '').split(/\r?\n/)) {
    const line = ln.trim();
    if (!line || seen.has(line)) continue;
    seen.add(line);
    out.push(line);
  }
  return out;
}

/**
 * 启用中的旧记录与 newLines 按位置对齐，产出结构化操作集：
 * 公共段 update（content+sort）、旧多 delete、新多 insert；sort 恒等于行索引。
 * 禁用行（enabled!=1）不参与 diff，由调用方原样保留。
 */
export function diffEnabledMsgs(oldRows, newLines) {
  const enabled = (Array.isArray(oldRows) ? oldRows : []).filter((r) => Number(r && r.enabled) === 1);
  const nOld = enabled.length;
  const nNew = newLines.length;
  const common = Math.min(nOld, nNew);
  const updates = [];
  const deletes = [];
  const inserts = [];
  for (let i = 0; i < common; i += 1) {
    updates.push([enabled[i].id, newLines[i], i]);
  }
  for (let i = common; i < nOld; i += 1) deletes.push(enabled[i].id);
  for (let i = common; i < nNew; i += 1) inserts.push([newLines[i], i]);
  return [updates, deletes, inserts];
}

export class ReplyStore {
  #idSeq = 0; // 实例单调序号：同毫秒批量生成也严格递增，重启由 init() 续接最大值。
  constructor({ file, now = () => Date.now() } = {}) {
    if (!file) throw new Error('ReplyStore 需要 file');
    this.store = new JsonStore({ file, defaults });
    this.now = now;
    this.data = defaults();
  }

  async init() {
    const loaded = await this.store.load();
    this.corrupt = Boolean(loaded.corrupt);
    this.corruptReason = loaded.reason || '';
    this.data = loaded.value && typeof loaded.value === 'object' ? loaded.value : defaults();
    if (!this.data.accounts || typeof this.data.accounts !== 'object') this.data.accounts = {};
    // 续接历史最大序号：兼容 k<seq>-<base36> 与旧纯数字/前缀数字格式。
    for (const bucket of Object.values(this.data.accounts)) {
      for (const row of [...(bucket.keywordReplies || []), ...(bucket.fieldMsgs || [])]) {
        const s = String(row.id || '');
        const m = s.match(/^k(\d+)(?:-|$)/);
        const n = m ? Number(m[1]) : Number(s.replace(/^\D*(\d+)$/, '$1'));
        if (Number.isFinite(n) && n > this.#idSeq) this.#idSeq = n;
      }
    }
    return this;
  }

  #nextId() {
    this.#idSeq += 1;
    return 'k' + this.#idSeq + '-' + this.now().toString(36);
  }

  async #save() { await this.store.save(this.data); }

  /** 删除账号：清掉该账号的回复库与场控文案，其它账号分桶原样保留。 */
  async removeAccount(accountId) {
    const id = String(accountId ?? '');
    if (!this.data.accounts[id]) return { removed: 0 };
    delete this.data.accounts[id];
    await this.#save();
    return { removed: 1 };
  }

  /** 关键词回复库 + 场控文案的只读快照（界面唯一来源）。 */
  snapshot(accountId) {
    const b = bucket(this.data, accountId);
    return {
      keywordReplies: b.keywordReplies.map((r) => ({ ...r })),
      fieldMsgs: b.fieldMsgs.map((m) => ({ ...m })),
    };
  }

  listKeywordReplies(accountId) {
    return this.snapshot(accountId).keywordReplies;
  }

  listFieldMsgs(accountId) {
    return this.snapshot(accountId).fieldMsgs;
  }

  /** 单条新增：关键词大小写不敏感去重，重复词不改原内容。 */
  async addKeywordReply(accountId, keyword, replyContent) {
    const b = bucket(this.data, accountId);
    const kw = String(keyword || '').trim();
    const reply = String(replyContent || '').trim();
    if (!kw || !reply) return { added: false, exists: false, reason: 'empty' };
    if (b.keywordReplies.some((r) => String(r.keyword).toLowerCase() === kw.toLowerCase())) {
      return { added: false, exists: true, id: null };
    }
    const id = this.#nextId();
    b.keywordReplies.push({
      id, keyword: kw, replyContent: reply, enabled: 1,
      sort: b.keywordReplies.length, createdAt: this.now(),
    });
    await this.#save();
    return { added: true, exists: false, id };
  }

  /** 批量导入：输入内重复由调用方 parseReplyImportLines 去掉；这里只判库内重复。 */
  async importKeywordReplies(accountId, pairs) {
    let added = 0;
    let exists = 0;
    const seen = new Set();
    for (const [kw, reply] of Array.isArray(pairs) ? pairs : []) {
      const key = String(kw || '').trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const out = await this.addKeywordReply(accountId, kw, reply);
      if (out.added) added += 1; else if (out.exists) exists += 1;
    }
    return { added, exists, dups: Math.max(0, (pairs?.length || 0) - seen.size) };
  }

  /** P2-9：更新也要过非空与唯一校验；返回 { ok, reason }，reason 为 not_found / empty / exists。 */
  async updateKeywordReply(accountId, id, patch = {}) {
    const b = bucket(this.data, accountId);
    const row = b.keywordReplies.find((r) => String(r.id) === String(id));
    if (!row) return { ok: false, reason: 'not_found' };
    const kw = patch.keyword === undefined ? String(row.keyword) : String(patch.keyword).trim();
    const reply = patch.replyContent === undefined ? String(row.replyContent) : String(patch.replyContent).trim();
    if (!kw || !reply) return { ok: false, reason: 'empty' };
    // 与 addKeywordReply 同口径：trim + 小写；忽略自身，否则「改回自己」会被误判重复。
    if (b.keywordReplies.some((r) => String(r.id) !== String(id)
      && String(r.keyword).trim().toLowerCase() === kw.toLowerCase())) {
      return { ok: false, reason: 'exists' };
    }
    row.keyword = kw;
    row.replyContent = reply;
    if (patch.enabled !== undefined) row.enabled = Number(patch.enabled) ? 1 : 0;
    await this.#save();
    return { ok: true };
  }

  async toggleKeywordReply(accountId, id, enabled) {
    const out = await this.updateKeywordReply(accountId, id, { enabled: Number(enabled) ? 1 : 0 });
    return out.ok;
  }

  async deleteKeywordReply(accountId, id) {
    const b = bucket(this.data, accountId);
    const before = b.keywordReplies.length;
    b.keywordReplies = b.keywordReplies.filter((r) => String(r.id) !== String(id));
    if (b.keywordReplies.length === before) return false;
    b.keywordReplies.forEach((r, i) => { r.sort = i; });
    await this.#save();
    return true;
  }

  /**
   * 保存场控文案：清空旧启用行 + 按 newLines 重建；禁用行完整保留。
   * 这里用「整体重建」而非按位置 diff 的增量写：结果等价（内容/顺序/sort 一致），
   * 且对「编辑框是唯一真源」的语义更直白——用户看到几行，库里就是几行。
   */
  async saveFieldMsgs(accountId, newLines) {
    const b = bucket(this.data, accountId);
    const lines = collectNewLines(Array.isArray(newLines) ? newLines.join('\n') : newLines);
    const disabled = b.fieldMsgs.filter((m) => Number(m.enabled) !== 1);
    const rebuilt = lines.map((content, i) => ({
      id: this.#nextId(), content, enabled: 1, sort: i, updatedAt: this.now(),
    }));
    b.fieldMsgs = [...rebuilt, ...disabled];
    await this.#save();
    return this.listFieldMsgs(accountId);
  }
}
