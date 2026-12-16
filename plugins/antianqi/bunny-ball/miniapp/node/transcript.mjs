// @ts-check

/**
 * 从宿主给的「兼容 transcript」里，把 Agent 真正的回复抠出来。
 *
 * ## 为什么需要它
 *
 * 宿主给 Hook 的 last_assistant_message 在本机实测**大部分为空**（71 次 Stop 里只有 12 次非空），
 * 光靠它拿不到 Bunny 的回复正文。但 Hook 同时给了 transcript_path，那个文件里是有正文的。
 *
 * transcript 的 assistant 条目长这样（content 是块数组）：
 *
 *   - {type:text, text:'{"type":"thinking","thinking":"…"}'}   ← 思考信封（跳过）
 *   - {type:text, text:'这是真正的回复正文。'}                        ← 纯文本块（用户看不到）
 *   - {type:tool_use, name:'send_to_user', input:{content:'用户真正看到的那条'}}
 *
 * ⚠️ 思考块和正文块的 type 都是 text，只能靠内容区分：能被 JSON.parse 出来、
 *   且带 type:thinking 或带 thinking 字段的是信封（跳过），剩下的才是正文。
 *
 * ## 最关键的一层：用户真正看到的那条
 *
 * 本机 Agent 运行时把「用户看到的回复」写进 send_to_user 工具的入参里，而不是写成
 * assistant 的纯文本块。助手另外写的纯文本块**用户看不到**（宿主会提示它
 * 「这段文字用户看不到」）。
 *
 * 实测那一轮：last_assistant_message 是 219 字的纯文本块，而用户看到的是 369 字的
 * send_to_user 正文 —— 小球显示的根本不是用户看到的那条。
 *
 * 所以这里把回复分成两类：
 *   · delivered —— send_to_user 的入参，用户真正看到的
 *   · plain     —— assistant 纯文本块，用户看不到
 *
 * @module miniapp/node/transcript
 */

import { readFile } from 'node:fs/promises';

/** 会被当成「思考信封」跳过的内层 type。 */
const ENVELOPE_TYPES = new Set([
  'thinking',
  'redacted_thinking',
  'reasoning',
  'signature',
]);

/**
 * 宿主把「用户真正看到的回复」写成的工具名。
 *
 * ⚠️ 这一层是整个出向同步的关键：只认 type:text 的旧实现**永远看不到用户实际收到的那条**。
 */
export const DELIVER_TOOL = 'send_to_user';

/**
 * 判断一个 text 块是不是思考信封。
 *
 * @param {string} text
 * @returns {boolean}
 */
export function isThinkingEnvelope(text) {
  const raw = String(text ?? '');
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) return false;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== 'object') return false;
  const innerType = String(parsed.type ?? '');
  if (ENVELOPE_TYPES.has(innerType)) return true;
  // 有些信封没有 type，但有 thinking / thinkingSignature 字段。
  if (typeof parsed.thinking === 'string' || typeof parsed.thinkingSignature === 'string') {
    return true;
  }
  return false;
}

/**
 * 把一段 transcript 文本解析成条目列表。
 *
 * @param {string} jsonl
 * @returns {Array<{type: string, timestamp: string, blocks: any[]}>}
 */
export function parseEntries(jsonl) {
  /** @type {Array<{type: string, timestamp: string, blocks: any[]}>} */
  const entries = [];
  const lines = String(jsonl ?? '').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let entry;
    try {
      entry = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!entry || typeof entry !== 'object') continue;
    const content = entry?.message?.content;
    const blocks = Array.isArray(content) ? content : content ? [content] : [];
    entries.push({
      type: String(entry.type ?? ''),
      timestamp: String(entry.timestamp ?? ''),
      blocks,
    });
  }
  return entries;
}

/**
 * 取条目时刻（毫秒时间戳）；没有可解析的时间戳就返回 null。
 *
 * @param {{timestamp?: string}} entry
 * @returns {number | null}
 */
export function entryTime(entry) {
  const raw = String(entry?.timestamp ?? '').trim();
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * 从一段 transcript 文本里抽出所有 assistant 的正文块（按出现顺序）。
 *
 * @param {string} jsonl
 * @returns {string[]}
 */
export function extractAssistantTexts(jsonl) {
  /** @type {string[]} */
  const texts = [];
  for (const entry of parseEntries(jsonl)) {
    if (entry.type !== 'assistant') continue;
    for (const block of entry.blocks) {
      if (!block || block.type !== 'text') continue;
      const text = String(block.text ?? '');
      if (!text.trim()) continue;
      if (isThinkingEnvelope(text)) continue;
      texts.push(text);
    }
  }
  return texts;
}

/**
 * 取 transcript 里最后一条 assistant 正文。
 *
 * @param {string} jsonl
 * @returns {string}
 */
export function extractLastReply(jsonl) {
  const texts = extractAssistantTexts(jsonl);
  if (!texts.length) return '';
  return texts[texts.length - 1].trim();
}

/**
 * 读文件并取最后一条 assistant 正文。
 *
 * @param {string} transcriptPath
 * @returns {Promise<string>}
 */
export async function readLastReply(transcriptPath) {
  const path = String(transcriptPath ?? '').trim();
  if (!path) return '';
  try {
    const raw = await readFile(path, 'utf8');
    return extractLastReply(raw);
  } catch {
    return '';
  }
}

/**
 * 取最后一条 assistant 正文，并附带前一条作为上下文（有些回复分成多条消息）。
 *
 * @param {string} jsonl
 * @returns {{last: string, all: string[]}}
 */
export function extractReplyWithContext(jsonl) {
  const all = extractAssistantTexts(jsonl).map((item) => item.trim()).filter(Boolean);
  return { last: all.length ? all[all.length - 1] : '', all };
}

/**
 * 把一批条目里的 assistant 消息分成两类。
 *
 * @param {Array<{type: string, timestamp: string, blocks: any[]}>} entries
 * @returns {{delivered: string[], plain: string[]}}
 */
function collectDeliveriesWithTime(entries) {
  /** @type {Array<{text: string, at: number}>} 用户真正看到的（send_to_user 入参） */
  const delivered = [];
  /** @type {Array<{text: string, at: number}>} assistant 纯文本块（用户看不到） */
  const plain = [];
  for (const entry of entries) {
    if (entry.type !== 'assistant') continue;
    const at = entryTime(entry);
    if (at == null) continue;
    for (const block of entry.blocks) {
      if (!block || typeof block !== 'object') continue;
      if (block.type === 'tool_use') {
        if (String(block.name ?? '') !== DELIVER_TOOL) continue;
        const content = String(block?.input?.content ?? '').trim();
        if (content) delivered.push({ text: content, at });
        continue;
      }
      if (block.type !== 'text') continue;
      const text = String(block.text ?? '');
      if (!text.trim()) continue;
      if (isThinkingEnvelope(text)) continue;
      plain.push({ text: text.trim(), at });
    }
  }
  return { delivered, plain };
}

function collectDeliveries(entries) {
  const withTime = collectDeliveriesWithTime(entries);
  return {
    delivered: withTime.delivered.map((item) => item.text),
    plain: withTime.plain.map((item) => item.text),
  };
}

/**
 * 从一段 transcript 文本里抽出「用户真正看到的回复」与「纯文本块」。
 *
 * @param {string} jsonl
 * @returns {{delivered: string[], plain: string[]}}
 */
export function extractDeliveries(jsonl) {
  return collectDeliveries(parseEntries(jsonl));
}

/**
 * 从一段 transcript 文本里抽出某个时间窗内的回复。
 *
 * ⚠️ 为什么要时间窗：transcript 里**没有 turn id**，整份文件是整个会话的历史。
 *   不切窗就会把整个会话的回复都当成这一轮的。
 *   切窗靠 Hook 事件的时间戳：UserPromptSubmit.at 是这一轮的开始，Stop.at 是结束。
 *
 * @param {string} jsonl
 * @param {{from?: number, to?: number}} [window] 起止时刻（毫秒时间戳）
 * @returns {{delivered: string[], plain: string[]}}
 */
export function extractTurnDeliveries(jsonl, window = {}) {
  const from = Number.isFinite(window.from) ? Number(window.from) : null;
  const to = Number.isFinite(window.to) ? Number(window.to) : null;
  const all = parseEntries(jsonl);
  // ⚠️ **lastAt**：整份 transcript 最新一条的时刻。
  //   调用方用它判断「这一轮的内容还有没有可能没落盘」——
  //   transcript 已经跑到这一轮之后了 ⇒ 再等也不会有这一轮的内容，别空转。
  let lastAt = null;
  for (const entry of all) {
    const at = entryTime(entry);
    if (at != null && (lastAt == null || at > lastAt)) lastAt = at;
  }
  const entries = all.filter((entry) => {
    const at = entryTime(entry);
    if (at == null) return true; // 没有时间戳的条目不排除
    if (from != null && at < from) return false;
    if (to != null && at > to) return false;
    return true;
  });
  return { ...collectDeliveries(entries), lastAt };
}

/**
 * 读一份 transcript，取某个时间窗内的回复。
 *
 * @param {string} transcriptPath
 * @param {{from?: number, to?: number}} [window]
 * @returns {Promise<{delivered: string[], plain: string[]}>}
 */
export async function readTurnDeliveries(transcriptPath, window = {}) {
  const path = String(transcriptPath ?? '').trim();
  if (!path) return { delivered: [], plain: [] };
  try {
    const raw = await readFile(path, 'utf8');
    return extractTurnDeliveries(raw, window);
  } catch {
    return { delivered: [], plain: [] };
  }
}

/**
 * 从一段 transcript 文本里抽出某个时间窗内的回复，**带真实时刻**。
 *
 * ⚠️ **为什么要带时刻**：入向兜底探针（inbound-probe.mjs）靠
 *   「正文 + 真实时刻」判重，才能既不重放也不重刷屏。
 *   老的 extractTurnDeliveries 只给字符串，探针用不了。
 *
 * @param {string} jsonl
 * @param {{from?: number, to?: number}} [window]
 * @returns {{delivered: Array<{text: string, at: number}>, plain: Array<{text: string, at: number}>, lastAt: number | null}}
 */
export function extractTurnItems(jsonl, window = {}) {
  const from = Number.isFinite(window.from) ? Number(window.from) : null;
  const to = Number.isFinite(window.to) ? Number(window.to) : null;
  const all = parseEntries(jsonl);
  let lastAt = null;
  for (const entry of all) {
    const at = entryTime(entry);
    if (at != null && (lastAt == null || at > lastAt)) lastAt = at;
  }
  const entries = all.filter((entry) => {
    const at = entryTime(entry);
    if (at == null) return true;
    if (from != null && at < from) return false;
    if (to != null && at > to) return false;
    return true;
  });
  return { ...collectDeliveriesWithTime(entries), lastAt };
}

/**
 * 读一份 transcript，取某个时间窗内的回复（带真实时刻）。
 *
 * @param {string} transcriptPath
 * @param {{from?: number, to?: number}} [window]
 * @returns {Promise<{delivered: Array<{text: string, at: number}>, plain: Array<{text: string, at: number}>, lastAt: number | null}>}
 */
export async function readTurnItems(transcriptPath, window = {}) {
  const path = String(transcriptPath ?? '').trim();
  const empty = { delivered: [], plain: [], lastAt: null };
  if (!path) return empty;
  try {
    const raw = await readFile(path, 'utf8');
    return extractTurnItems(raw, window);
  } catch {
    return empty;
  }
}