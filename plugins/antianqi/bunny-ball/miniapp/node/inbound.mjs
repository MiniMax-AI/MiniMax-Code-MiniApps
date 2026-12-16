// @ts-check

/**
 * 入向兜底：**不靠 Hook**，直接读目标会话的 transcript。
 *
 * ## 为什么需要它
 *
 * 宿主给插件派发的 Hook 事件**会停**。实测 某次实测 之后，
 * 目标会话（Bunny 主会话）再没有收到过任何 Hook 事件 —— 而同一台机器上
 * 别的会话还在正常收到。服务端一直健康、事件文件也一直在被消费，
 * 断的是**宿主那一侧的派发**。
 *
 * 插件改不了宿主，但可以不依赖它：目标会话的 transcript 是宿主**照写不误**的
 * （实测断流期间它一直在长，18:41 还在写）。只要能按「内容 + 真实时间戳」
 * 把里面新增的对话抠出来补进小球，同步就能自愈。
 *
 * ## transcript 在哪儿
 *
 * 宿主按会话 id 的 sha256 前 32 位命名 transcript 文件：
 *
 *   <os.tmpdir()>/minimax-plugin-hooks/transcripts/<sha256(sessionId)[:32]>.compatible.jsonl
 *
 * 举例：sha256('mvs_selftest_fixture_0001') 的前 32 位
 * 正好是 3eab520bb5332b512f3a63f5e04ab263 —— 对得上那份会话的 transcript。
 * （这里用测试用的假会话 id 当例子：**不要**把真会话 id 写进包里。）
 *
 * ## 怎么认「用户真正看到的那条」
 *
 * · Bunny 的回复 —— assistant 条目里 **send_to_user 工具的入参**。
 *   助手另外写的纯文本块**用户看不到**（宿主会明确提醒它），
 *   所以兜底只认 send_to_user，不拿纯文本块凑数。
 * · 用户的话 —— user 条目的文本块里，**最后一个 </system-reminder> 之后**那段。
 *   前面是 PTC 前言和系统提醒，后面才是用户真正敲的字。
 *   只有系统提醒、没有正文的那条 ⇒ 抽出来是空串 ⇒ 跳过。
 *
 * @module miniapp/node/inbound
 */

import { createHash } from 'node:crypto';
import { stat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { parseEntries, entryTime, isThinkingEnvelope, DELIVER_TOOL } from './transcript.mjs';

/** 系统提醒的结束标签 —— 用户真正说的话在它**之后**。 */
export const REMINDER_END = '</system-reminder>';

/**
 * 「同一条消息」的判定窗口（毫秒）。
 *
 * ⚠️ **为什么要时间窗**：只比正文的话，用户把同一句话又说一遍就会被吞掉。
 *   只比时间戳的话，宿主重放事件会刷屏。
 *   所以：**正文一样 + 真实时刻挨得够近** ⇒ 同一条。
 */
export const DUP_WINDOW_MS = 180000;

/**
 * 插件自己塞进目标会话的话 —— 不算用户说的话。
 *
 * ⚠️ 与 delivery.mjs 的 RELAY_MARKER / RECLAIM_MARKER 保持一致；
 *   这里复制一份是为了不引入模块依赖（delivery.mjs 会拉进一整条投递链）。
 */
export const INTERNAL_PROMPT_PREFIXES = [
  '[bunny-ball-relay]',
  '[bunny-ball-reclaim]',
  '[bunny-ball-ask]',
  // ⚠️ **答案中继提示**（2026-11-26 加）：它也是插件自己塞进会话的话，
  //   不是用户说的话 ⇒ 不进时间线。
  '[bunny-ball-answer]',
];

/**
 * transcript 文件名的哈希段。
 * @param {string} sessionId
 * @returns {string}
 */
export function transcriptStem(sessionId) {
  return createHash('sha256').update(String(sessionId ?? '')).digest('hex').slice(0, 32);
}

/**
 * transcript 所在目录。
 * @returns {string}
 */
export function transcriptsDir() {
  return join(tmpdir(), 'minimax-plugin-hooks', 'transcripts');
}

/**
 * 按会话 id 推出 transcript 路径（不落盘也能算出来）。
 * @param {string} sessionId
 * @param {{dir?: string}} [options]
 * @returns {string}
 */
export function transcriptPathFor(sessionId, options = {}) {
  const dir = options.dir || transcriptsDir();
  return join(dir, `${transcriptStem(sessionId)}.compatible.jsonl`);
}

/**
 * 文件在不在。
 * @param {string} file
 * @returns {Promise<boolean>}
 */
export async function fileExists(file) {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

/**
 * 真的找到那个会话的 transcript。
 *
 * ⚠️ 优先用推导出来的名字；名字对不上（宿主改了命名规则）就退化成
 *   「扫目录按前缀找」—— 宁可多读一次目录，也不要因为猜错路径而静默收不到。
 *
 * @param {string} sessionId
 * @param {{dir?: string}} [options]
 * @returns {Promise<string>}
 */
export async function findTranscriptPath(sessionId, options = {}) {
  const id = String(sessionId ?? '').trim();
  if (!id) return '';
  const dir = options.dir || transcriptsDir();
  const stem = transcriptStem(id);
  const preferred = join(dir, `${stem}.compatible.jsonl`);
  if (await exists(preferred)) return preferred;
  try {
    const names = await readdir(dir);
    // ⚠️ **只认 .compatible.jsonl**：另一种序列化（.codex.jsonl）结构不一样
    //   （response_item/payload），抽取器读不懂 —— 拿它顶替会变成
    //   「读到了、却一条都没抽出来」，看着像同步正常，其实什么也没同步。
    const hit = names.find(
      (name) => name.startsWith(stem) && name.endsWith('.compatible.jsonl')
    );
    if (hit) return join(dir, hit);
  } catch {
    /* 目录读不到就是没有 */
  }
  return '';
}

/**
 * @param {string} file
 * @returns {Promise<boolean>}
 */
async function exists(file) {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

/**
 * 取「最后一个系统提醒之后」的那段话。
 * @param {string} text
 * @returns {string}
 */
export function afterLastReminder(text) {
  const raw = String(text ?? '');
  const at = raw.lastIndexOf(REMINDER_END);
  const tail = at >= 0 ? raw.slice(at + REMINDER_END.length) : raw;
  return tail.trim();
}

/**
 * 宿主给「从别的会话塞进来的消息」加的包装。
 *
 * ⚠️ 实测：插件用 peer-relay 往主会话投消息时，宿主会把正文包成
 *   <cross-session-message from_session_id="…">正文</cross-session-message>。
 *   不拆开的话，小球里会显示一串内部标记，而不是用户真正发的话。
 */
export const CROSS_SESSION_OPEN = '<cross-session-message';
export const CROSS_SESSION_CLOSE = '</cross-session-message>';

/**
 * 把跨会话包装拆开，只留里面的正文。
 * @param {string} text
 * @returns {string}
 */
export function unwrapCrossSession(text) {
  const raw = String(text ?? '');
  const open = raw.indexOf(CROSS_SESSION_OPEN);
  if (open < 0) return raw.trim();
  const gt = raw.indexOf('>', open);
  if (gt < 0) return raw.trim();
  const close = raw.lastIndexOf(CROSS_SESSION_CLOSE);
  if (close < 0 || close < gt) return raw.trim();
  return raw.slice(gt + 1, close).trim();
}

/**
 * 这段话是插件自己塞进去的吗？
 * @param {string} text
 * @returns {boolean}
 */
export function isInternalPrompt(text) {
  const t = String(text ?? '').trim();
  if (!t) return true;
  for (const prefix of INTERNAL_PROMPT_PREFIXES) {
    if (t.startsWith(prefix)) return true;
  }
  // PTC 前言：只有它没有 </system-reminder> 包裹时才会漏到这儿。
  if (t.startsWith('PTC is enabled for this turn')) return true;
  return false;
}

/**
 * 从一段 transcript 里抽出「入向消息」：用户说的话 + Bunny 真正发出去的话。
 *
 * ⚠️ **只认 send_to_user**：助手写的纯文本块用户看不到，
 *   拿它凑数会让小球里多出一堆用户从没见过的句子。
 *
 * @param {string} jsonl
 * @param {{from?: number, to?: number}} [window] 时刻窗口（毫秒时间戳）
 * @returns {Array<{role: 'user'|'bunny', text: string, at: number, kind: string}>}
 */
export function extractInboundItems(jsonl, window = {}) {
  const from = Number.isFinite(window.from) ? Number(window.from) : null;
  const to = Number.isFinite(window.to) ? Number(window.to) : null;
  /** @type {Array<{role: 'user'|'bunny', text: string, at: number, kind: string}>} */
  const items = [];
  /**
   * 当前「段」= 用户一次开口之后的这一轮。
   *
   * ⚠️ **为什么按段而不是按条目**：
   *   一轮里助手可能先写几句纯文本（中间进度、答复系统提醒的「无」），
   *   最后才用 send_to_user 发出真正的回复。
   *   段里有 send_to_user ⇒ 只认它（那才是用户看到的）；
   *   段里一条都没有 ⇒ 取**段内最后一条纯文本**（不然这一轮就整段丢了）。
   */
  let delivered = [];
  let plain = [];
  const flush = () => {
    if (delivered.length) {
      items.push(...delivered);
    } else if (plain.length) {
      items.push(plain[plain.length - 1]);
    }
    delivered = [];
    plain = [];
  };

  for (const entry of parseEntries(jsonl)) {
    const at = entryTime(entry);
    if (at == null) continue;
    if (from != null && at < from) continue;
    if (to != null && at > to) continue;

    if (entry.type === 'assistant') {
      for (const block of entry.blocks) {
        if (!block || typeof block !== 'object') continue;
        if (block.type === 'tool_use') {
          if (String(block.name ?? '') !== DELIVER_TOOL) continue;
          const text = String(block?.input?.content ?? '').trim();
          if (text) delivered.push({ role: 'bunny', text, at, kind: 'delivered' });
          continue;
        }
        if (block.type !== 'text') continue;
        const text = String(block.text ?? '').trim();
        if (!text) continue;
        if (isThinkingEnvelope(text)) continue;
        plain.push({ role: 'bunny', text, at, kind: 'plain' });
      }
      continue;
    }

    if (entry.type !== 'user') continue;
    /** @type {string} */
    let prompt = '';
    for (const block of entry.blocks) {
      if (!block || typeof block !== 'object') continue;
      if (block.type !== 'text') continue;
      const raw = String(block.text ?? '');
      if (!raw.trim()) continue;
      // 图片占位不是话。
      if (/^\[image omitted:/i.test(raw.trim())) continue;
      prompt = unwrapCrossSession(afterLastReminder(raw));
      if (prompt) break;
    }
    if (!prompt) continue;
    if (isInternalPrompt(prompt)) continue;
    // 用户开口 ⇒ 上一段结束。
    flush();
    items.push({ role: 'user', text: prompt, at, kind: 'prompt' });
  }
  flush();
  items.sort((a, b) => a.at - b.at);
  return items;
}

/**
 * 这条镜像里的记录，是不是就是我们要补的那一条？
 *
 * @param {{role?: string, text?: string, at?: number}} item
 * @param {'user'|'bunny'} role
 * @param {string} text
 * @param {number} at 真实时刻（毫秒）
 * @param {number} [windowMs]
 * @returns {boolean}
 */
export function isSameMessage(item, role, text, at, windowMs = DUP_WINDOW_MS) {
  if (!item || String(item.role ?? '') !== role) return false;
  if (String(item.text ?? '') !== String(text ?? '')) return false;
  const other = Number(item.at ?? 0);
  if (!Number.isFinite(other) || !Number.isFinite(at)) return false;
  return Math.abs(other - at) <= windowMs;
}
