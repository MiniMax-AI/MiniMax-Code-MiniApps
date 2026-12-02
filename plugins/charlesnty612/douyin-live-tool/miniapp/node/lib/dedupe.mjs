// 评论去重门：msg_id（comment_id）优先，没有 id 才退回「昵称+内容」复合键。
//
// 为什么不能只用昵称+内容：同一观众在不同时间说同一句话是两条真实评论（该回），
// 而同一批响应被刷新/重放携带两次则是同一条（不该回）。只有 id 能区分这两种情形。
// 有界 LRU + TTL：长直播不该因为去重表无上限而吃内存。
export const DEDUPE_DEFAULT_MAX = 800;
export const DEDUPE_DEFAULT_TTL_MS = 10 * 60 * 1000;

const idOf = (comment) => {
  if (!comment || typeof comment !== 'object') return '';
  for (const k of ['msg_id', 'msgId', 'comment_id', 'commentId', 'id']) {
    const v = comment[k];
    if (v === undefined || v === null) continue;
    const s = String(v).trim();
    if (s) return s;
  }
  return '';
};

export function commentDedupeKey(comment) {
  const id = idOf(comment);
  if (id) return 'id:' + id;
  const nick = String(comment?.nick_name ?? comment?.nickName ?? '').trim();
  const text = String(comment?.content ?? '').trim();
  return 'text:' + nick + '|' + text;
}

export function createMessageDeduper({ max = DEDUPE_DEFAULT_MAX, ttlMs = DEDUPE_DEFAULT_TTL_MS, now = () => Date.now() } = {}) {
  const seen = new Map(); // key -> at（Map 保持插入顺序，可当 LRU 用）
  const limit = Math.max(1, Math.trunc(max));
  const ttl = Math.max(1, Math.trunc(ttlMs));

  const prune = (t) => {
    for (const [k, at] of seen) if (t - at > ttl) seen.delete(k);
    while (seen.size > limit) {
      const first = seen.keys().next().value;
      if (first === undefined) break;
      seen.delete(first);
    }
  };

  return {
    keyOf: commentDedupeKey,
    /** true = 这条是新的（应处理）；false = 窗口内重复 */
    accept(comment) {
      const key = commentDedupeKey(comment);
      const t = now();
      const at = seen.get(key);
      if (at !== undefined && t - at <= ttl) return false;
      seen.delete(key);
      seen.set(key, t);
      prune(t);
      return true;
    },
    /** 兼容旧 API：isDuplicate === !accept */
    isDuplicate(comment) { return !this.accept(comment); },
    get size() { return seen.size; },
  };
}
