// @ts-check

/**
 * 悬浮球的状态轨道（四态）—— 照 mmx-octopus 的 chatter.mjs / lines.mjs 那套拆法：
 * **判据和渲染分开**。这里只有纯函数与常量表，渲染全在客户端。
 *
 * 四态（与 mmx_mood 同一套语义）：
 *   idle       待机 —— 默认态
 *   thinking   思考中 —— 用户刚发了话
 *   working    工作中 —— 正在跑工具
 *   celebrate  这一轮结束 —— 短暂播放后自动回 idle
 *
 * 状态**由宿主会话事件自动驱动**：
 *   hooks → events.jsonl → EventBus → server.mjs → 这里 → state.json → SSE → 客户端
 * Agent 也可以用 MCP 工具 bunny_ball_mood 手动指定（同一套 key）。
 *
 * @module miniapp/node/mood
 */

import { normalizeSkinTheme } from './skin.mjs';

/** 四个状态（顺序 = 枚举顺序，客户端按它取轨道精灵）。 */
export const MOODS = ['idle', 'thinking', 'working', 'celebrate'];

/** 默认态。 */
export const DEFAULT_MOOD = 'idle';

/**
 * ⚠️ **状态不再有中文文案**（用户要求：界面上一个字都没有）。
 * 状态只用两样东西表达：**轨道名 + 色值**。
 *   idle #7d8794 / thinking #e5a83c / working #4aa3ff / celebrate #5fd08a
 * 界面上的球旁小点、圆内色环、标题栏彩点用的都是同一个色值。
 */

/** 状态色 —— 球旁状态点 / 圆内微光 / 展开态标题栏圆点，共用这一套。 */
export const MOOD_COLORS = {
  idle: '#7d8794',
  thinking: '#e5a83c',
  working: '#4aa3ff',
  celebrate: '#5fd08a',
};

/** celebrate 播多久自动回 idle（毫秒）。 */
export const CELEBRATE_MS = 4500;

/**
 * 宿主事件 → 状态。
 * ⚠️ 判据只有这一张表 —— 事件驱动与手动指定共用同一套 key，不会两套口径。
 */
export const EVENT_MOODS = {
  UserPromptSubmit: 'thinking',
  PreToolUse: 'working',
  PostToolUse: 'working',
  Stop: 'celebrate',
  SessionStart: 'idle',
};

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValidMood(value) {
  return MOODS.includes(String(value ?? ''));
}

/**
 * 事件名 → 状态 key（认不出来返回 null）。
 * @param {unknown} eventName
 * @returns {string | null}
 */
export function moodFromEvent(eventName) {
  const key = EVENT_MOODS[String(eventName ?? '')];
  return key ? String(key) : null;
}

/**
 * 轨道名 + 色值 —— 对外唯一的「状态读数」。
 *
 * ⚠️ **刻意没有中文标签**：球旁边的提示是一个字都没有，
 * 工具输出层也就跟着只报轨道名与色值，两边口径一致。
 *
 * @param {unknown} key
 * @returns {{key: string, color: string}}
 */
export function moodRef(key) {
  const k = isValidMood(key) ? String(key) : DEFAULT_MOOD;
  return { key: k, color: String(MOOD_COLORS[k]) };
}

/**
 * @param {unknown} key
 * @returns {string}
 */
export function moodColor(key) {
  const k = isValidMood(key) ? String(key) : DEFAULT_MOOD;
  return String(MOOD_COLORS[k]);
}

/**
 * 该不该自动回 idle 了？（celebrate 播完就回）
 * @param {{key?: string, at?: number}} mood
 * @param {number} now
 * @returns {boolean}
 */
export function moodExpired(mood, now) {
  if (!mood || mood.key !== 'celebrate') return false;
  const at = Number(mood.at) || 0;
  if (!at) return false;
  return now - at >= CELEBRATE_MS;
}

/**
 * 把落盘的 mood 记录整理成合法结构。
 * @param {unknown} raw
 * @returns {{key: string, at: number, source: string}}
 */
export function normalizeMoodRecord(raw) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const key = isValidMood(obj.key) ? String(obj.key) : DEFAULT_MOOD;
  const at = Number(obj.at);
  return {
    key,
    at: Number.isFinite(at) && at > 0 ? Math.floor(at) : 0,
    source: String(obj.source || 'boot'),
  };
}

/**
 * @param {unknown} raw
 * @returns {{count: number, at: number}}
 */
export function normalizeUnread(raw) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const n = Number(obj.count);
  return {
    count: Number.isFinite(n) && n > 0 ? Math.floor(n) : 0,
    at: Number(obj.at) || 0,
  };
}

/**
 * 用户开关：statusGlow = 状态光圈（外圈那一圈光晕），theme = 外观主题（配色，见 skin.mjs）。
 *
 * ⚠️ **未读光晕整项去掉了**（2026-11-23）：旧存档里可能还留着 unreadGlow / unreadBadge，
 *    这里**直接忽略** —— 读取时不认、不用于任何渲染，写回时也不再输出这个字段。
 *    老存档残留这个键**不会报错**。
 *
 * ⚠️ 旧存档里的 statusChip（当年的「小圆点」）还会按老键的值迁移过来，
 *    老用户重启不会把开关状态弄丢。
 *
 * ⚠️ theme 是**纯外观**：认不出来的 id 一律回默认主题（classic = 真源现值），
 *    不会把状态轨道、投递、权限这些东西带偏。
 *
 * @param {unknown} raw
 * @returns {{statusGlow: boolean, theme: string}}
 */
export function normalizePrefs(raw) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const statusGlow = obj.statusGlow !== undefined ? obj.statusGlow : obj.statusChip;
  return {
    statusGlow: statusGlow !== false,
    theme: normalizeSkinTheme(obj.theme),
    // ⚠️ **面板尺寸**（2026-11-28 · 任务 116）：{w,h} 或 null（没拖过 = 默认档）
    panelSize: normalizePanelSize(obj.panelSize),
  };
}

/**
 * 面板尺寸的归一化（2026-11-28 · 任务 116）。
 *
 * ⚠️ **读数无效 ⇒ null**（= 回到默认档），**不许**拿 0 / 负数当尺寸。
 * @param {unknown} raw
 * @returns {{w:number,h:number}|null}
 */
export function normalizePanelSize(raw) {
  const obj = raw && typeof raw === 'object' ? raw : null;
  if (!obj) return null;
  const w = Number(obj.w);
  const h = Number(obj.h);
  if (!Number.isFinite(w) || w <= 0 || !Number.isFinite(h) || h <= 0) return null;
  return { w: Math.round(w), h: Math.round(h) };
}
