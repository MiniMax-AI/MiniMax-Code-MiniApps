// 关键词固定话术：评论命中关键词直接发预设文本，命中即短路 AI 生成。
//
// 为什么单独成模块：校验规则（上限、空值、归一化）与匹配规则必须只有一份。
// 服务端（schema 校验 / 持久化回灌 / 运行期匹配）只依赖这里；前端不复制任何一条规则，
// 上限通过 snapshot().keywordLimits 下发给界面，界面只按数值禁用按钮与显示计数。
//
// 与 AI 生成的关系：两套互斥。命中即发、不调用 agent；未命中完全走原有 AI 链路。
// 匹配口径与既有触发词一致（子串包含），另外去首尾空白、大小写不敏感、按配置顺序取首个命中。

// 上限沿用现有配置项惯例：条数与单条长度都要有明确数值并接受校验，不允许静默截断。
export const KEYWORD_REPLY_MAX_ITEMS = 20;
export const KEYWORD_REPLY_KEYWORD_MAX = 20;
// 预设文本最终走与自动发言同一条对外发送通道，长度上限对齐该通道的 50 字约束，
// 避免「存得下、发出去被平台截断」的两套标准。
export const KEYWORD_REPLY_TEXT_MAX = 50;

// 按 Unicode 码点计数：与 tasks.mjs 的长度口径一致，不会把 emoji 代理对算成两个字。
const charLen = (s) => Array.from(String(s ?? '')).length;
const trimmed = (v) => (typeof v === 'string' ? v.trim() : '');

export function keywordReplyLimits() {
  return {
    maxItems: KEYWORD_REPLY_MAX_ITEMS,
    keywordMaxLength: KEYWORD_REPLY_KEYWORD_MAX,
    textMaxLength: KEYWORD_REPLY_TEXT_MAX,
  };
}

// 校验 + 归一化：只接受「数组 + 每项 { keyword, text, enabled? }」。
// 空关键词 / 空文本一律拒绝（不是过滤后放行）——静默丢弃会让用户以为存上了。
// 返回 { ok: true, value } 或 { ok: false, error }；error 文案直接给界面展示，不另写一套。
export function normalizeKeywordReply(raw) {
  if (raw === undefined || raw === null) return { ok: true, value: [] };
  if (!Array.isArray(raw)) return { ok: false, error: '关键词固定话术必须是数组' };
  if (raw.length > KEYWORD_REPLY_MAX_ITEMS) {
    return { ok: false, error: `关键词固定话术最多 ${KEYWORD_REPLY_MAX_ITEMS} 条（当前 ${raw.length} 条）` };
  }
  const value = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, error: `第 ${i + 1} 条关键词固定话术格式无效（应为对象）` };
    }
    const keyword = trimmed(item.keyword);
    const text = trimmed(item.text);
    if (!keyword) return { ok: false, error: `第 ${i + 1} 条关键词为空：空关键词的固定话术会被拒绝` };
    if (!text) return { ok: false, error: `第 ${i + 1} 条预设文本为空：请填写命中后要发送的内容` };
    if (charLen(keyword) > KEYWORD_REPLY_KEYWORD_MAX) {
      return { ok: false, error: `第 ${i + 1} 条关键词超过 ${KEYWORD_REPLY_KEYWORD_MAX} 字` };
    }
    if (charLen(text) > KEYWORD_REPLY_TEXT_MAX) {
      return { ok: false, error: `第 ${i + 1} 条预设文本超过 ${KEYWORD_REPLY_TEXT_MAX} 字` };
    }
    // enabled 缺省视为启用；只有显式 false 才是停用
    value.push({ keyword, text, enabled: item.enabled !== false });
  }
  return { ok: true, value };
}

// 匹配：按配置顺序取首个命中。停用项与空关键词不参与（历史脏数据也不至于误发）。
// 返回命中的条目，未命中返回 null——调用方据此短路 AI 或继续原链路。
export function matchKeywordReply(items, content) {
  const text = trimmed(content);
  if (!text) return null;
  const lower = text.toLowerCase();
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || item.enabled === false) continue;
    const keyword = trimmed(item.keyword);
    if (!keyword) continue;
    if (lower.includes(keyword.toLowerCase())) return item;
  }
  return null;
}
