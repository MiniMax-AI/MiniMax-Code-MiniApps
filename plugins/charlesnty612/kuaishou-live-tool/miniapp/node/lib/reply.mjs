// 跟播纯业务规则（零 IO、零副作用，便于逐条断言）。
//
// 这些判定是「自己回自己」事故的唯一防线，也是关键词回复的命中口径：
//   - 自身消息过滤用 cookie 里的身份字段做强证据，昵称只做兜底；
//   - 关键词匹配是「空格分词 = 或语义、大小写不敏感子串」，只取首个命中；
//   - 手动回复发送前的 @ 前缀必须在 40 字上限内保持完整。
// 规则与发送节流层无关；节流/非幂等保护在 ks-client 与 danmaku 层。
import { COOKIE_ID_KEYS } from './accounts.mjs';

export const MENTION_MAX_LEN = 40;
export const SELF_ID_COOKIE_KEYS = COOKIE_ID_KEYS;

/**
 * 串行可中止队列（纯函数，零 IO）：入队后才执行 fn；signal 中止时本次不执行写、对外拒绝，
 * 队列继续推进不堵通道。fn 收到 isCancelled() 判定是否在排队期间已被中止。
 */
export function createSerialAbortableQueue() {
  let tail = Promise.resolve();
  return function enqueue(fn, signal) {
    let cancelled = false;
    const isCancelled = () => cancelled;
    const run = tail.then(() => fn(isCancelled), () => fn(isCancelled));
    tail = run.then(() => {}, () => {});
    if (!signal || typeof signal.addEventListener !== 'function') return run;
    let fireAborted;
    const aborted = new Promise((_resolve, reject) => { fireAborted = () => reject(Object.assign(new Error('评论发送已中止'), { code: 'ABORTED' })); });
    const onAbort = () => { cancelled = true; fireAborted(); };
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    return Promise.race([run, aborted]);
  };
}

/** 把可能的 id 值统一成 strip 后的非空字符串，避免 "123" 与 123 漏判。 */
export function coerceId(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'boolean') return '';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return '';
    return Number.isInteger(v) ? String(v) : String(v);
  }
  try { return String(v).trim(); } catch { return ''; }
}

/** 从弹幕里取 @用户名：昵称 -> id -> 观众。 */
export function resolveMentionUser(c) {
  if (!c || typeof c !== 'object') return '观众';
  const raw = c.fromUserName || c.fromUserId || '';
  const user = String(raw).trim();
  return user || '观众';
}

/** 拼 '@用户 正文'，先按 40 字上限截正文，保证前缀完整不被切断。 */
export function buildMentionedReply(user, body) {
  const name = (user === null || user === undefined ? '' : String(user)).trim() || '观众';
  const text = body === null || body === undefined ? '' : String(body);
  const prefix = '@' + name + ' ';
  const budget = MENTION_MAX_LEN - prefix.length;
  if (budget <= 0) return prefix.slice(0, MENTION_MAX_LEN);
  return prefix + (text.length > budget ? text.slice(0, budget) : text);
}

/** 超长截断（40 字上限由这里与 buildMentionedReply 共同保证）。 */
export function truncate(s, n) {
  const text = s === null || s === undefined ? '' : String(s);
  return text.length <= n ? text : text.slice(0, n);
}

/**
 * 构建「我是谁」画像：cookie 身份字段（userId/sellerId/merchantSellerId）为强证据，
 * 登记昵称为弱证据。两端都拿不到时画像为空，判定层不屏蔽任何消息（宁可漏拦不误伤）。
 */
export function buildSelfProfile(account, cookies) {
  const out = { userIds: new Set(), nicknames: new Set(), source: 'missing' };
  if (!account || typeof account !== 'object') return out;
  out.source = 'registry';
  const nick = account.nickname;
  if (typeof nick === 'string' && nick.trim()) out.nicknames.add(nick.trim());
  const map = new Map();
  for (const c of Array.isArray(cookies) ? cookies : []) {
    if (!c || typeof c.name !== 'string') continue;
    if (!map.has(c.name)) map.set(c.name, c.value);
  }
  for (const key of SELF_ID_COOKIE_KEYS) {
    if (!map.has(key)) continue;
    const id = coerceId(map.get(key));
    if (id) out.userIds.add(id);
  }
  return out;
}

/**
 * 自身消息判定，附带原因：uid（id 强匹配）/ nickname（昵称兜底）/ null（不屏蔽）。
 * 与 isSelfMessage 共用同一条判定链，只在需要给用户提示时用本函数。
 */
export function isSelfMessageWithReason(comment, profile) {
  if (!comment || typeof comment !== 'object') return { isSelf: false, reason: null };
  const prof = profile && typeof profile === 'object' ? profile : {};
  const userIds = prof.userIds instanceof Set ? prof.userIds : new Set();
  const nicknames = prof.nicknames instanceof Set ? prof.nicknames : new Set();
  if (!userIds.size && !nicknames.size) return { isSelf: false, reason: null };

  const cUid = coerceId(comment.fromUserId);
  if (cUid && userIds.size && userIds.has(cUid)) return { isSelf: true, reason: 'uid' };

  if (nicknames.size) {
    const name = comment.fromUserName;
    if (typeof name === 'string') {
      const n = name.trim();
      if (n && nicknames.has(n)) return { isSelf: true, reason: 'nickname' };
    }
  }
  return { isSelf: false, reason: null };
}

export function isSelfMessage(comment, profile) {
  return isSelfMessageWithReason(comment, profile).isSelf;
}

/**
 * 关键词匹配：每个关键词按空格拆成多个词，任一命中即算命中（或语义），
 * 大小写不敏感子串；只取第一个命中的关键词。回复允许空串，由调用方决定是否发。
 */
export function matchKeyword(content, keywords) {
  if (typeof content !== 'string' || !content) return { kw: null, reply: null };
  const text = content.toLowerCase();
  for (const row of Array.isArray(keywords) ? keywords : []) {
    if (!row || typeof row !== 'object') continue;
    const kw = row.keyword || '';
    const terms = String(kw).split(/\s+/).filter(Boolean).map((t) => t.toLowerCase());
    if (!terms.length) continue;
    if (terms.some((t) => text.includes(t))) {
      // 桌面版字段名是 reply_content；本地库用 replyContent。两者都吃，避免命中后 reply 为空。
      const reply = row.reply_content !== undefined ? row.reply_content : row.replyContent;
      return { kw, reply: reply || '' };
    }
  }
  return { kw: null, reply: null };
}

/**
 * 关键词批量导入解析：每行 '关键字<Tab>回复'，兼容中文逗号/冒号/英文逗号。
 * 输入内重复词保留首次（不重复入库）；关键字或回复为空算格式错误。
 */
export function parseReplyImportLines(text) {
  const pairs = [];
  const badLines = [];
  let dups = 0;
  const seen = new Set();
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    let kw = '';
    let reply = '';
    if (line.includes('\t')) {
      const idx = line.indexOf('\t');
      kw = line.slice(0, idx);
      reply = line.slice(idx + 1);
    } else {
      // 多种分隔符同时出现时取最靠前的那个切分，而不是按数组顺序取首个命中。
      let cut = -1;
      for (const sep of ['，', ',', '：', ':']) {
        const idx = line.indexOf(sep);
        if (idx >= 0 && (cut < 0 || idx < cut)) cut = idx;
      }
      if (cut >= 0) { kw = line.slice(0, cut); reply = line.slice(cut + 1); }
    }
    kw = kw.trim();
    reply = reply.trim();
    if (!kw || !reply) { badLines.push(raw); continue; }
    const key = kw.toLowerCase();
    if (seen.has(key)) { dups += 1; continue; }
    seen.add(key);
    pairs.push([kw, reply]);
  }
  return { pairs, badLines, dups };
}

// 手动回复失败归因：命中顺序自上而下，先匹配先返回。
export const MANUAL_REPLY_FAILURE_PATTERNS = Object.freeze([
  ['login', '登录态失效', '登录态已失效，请重新扫码登录后再试'],
  ['cookie', '登录态失效', '登录态已失效，请重新扫码登录后再试'],
  ['401', '登录态失效', '登录态已失效（HTTP 401），请重新扫码登录后再试'],
  ['403', '登录态失效', '登录态已失效（HTTP 403），请重新扫码登录后再试'],
  ['登录态', '登录态失效', '登录态已失效，请重新扫码登录后再试'],
  ['未登录', '登录态失效', '登录态已失效，请重新扫码登录后再试'],
  ['风控', '被风控', '本次操作被平台风控，稍后再试或降低发言频率'],
  ['risk', '被风控', '本次操作被平台风控，稍后再试或降低发言频率'],
  ['rate', '发言过快', '发言频率过高，稍后再试'],
]);

/** 按失败文案归因：返回 {kind,title,text} 或 null（普通错误只写日志）。 */
export function classifyManualReplyFailure(msg) {
  if (typeof msg !== 'string') return null;
  const low = msg.toLowerCase();
  for (const [needle, title, text] of MANUAL_REPLY_FAILURE_PATTERNS) {
    if (low.includes(needle.toLowerCase())) {
      const kind = title === '登录态失效' ? 'login' : (title === '被风控' ? 'risk' : 'rate');
      return { kind, title, text };
    }
  }
  return null;
}
