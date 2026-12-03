// 任务调度与话术：商品轮播计划 + 话术准备。
// 长驻任务基座（createBreaker / sleep / runWithRetry / STOP_IDLE_TIMEOUT_MS /
// createIntervalTask）已搬迁至 jobs-runtime.mjs；第二步已把调用方迁完，兼容再导出已删除。
import { ok, fail } from './result.mjs';

// 商品轮播计划：把用户配置规范成可执行的队列项
export function buildQueue(config) {
  const ids = Array.isArray(config.goodsItems) && config.goodsItems.length > 0
    ? config.goodsItems.map(g => ({ id: g.id, name: g.name, displayMs: g.displayMs, gapMs: g.gapMs }))
    : (config.goodsSequences || []).map(id => ({ id, name: undefined, displayMs: config.displayMs, gapMs: config.gapMs }));
  return ids.filter(g => Number.isInteger(g.id) && g.id > 0).map(g => ({
    ...g,
    displayMs: Number.isFinite(g.displayMs) && g.displayMs > 0 ? g.displayMs : (Number.isFinite(config.displayMs) && config.displayMs > 0 ? config.displayMs : 3000),
    // 空档允许 0（界面明确写「空档可设 0」）：只有缺失/负数才回落 500
    gapMs: Number.isFinite(g.gapMs) && g.gapMs >= 0 ? g.gapMs : (Number.isFinite(config.gapMs) && config.gapMs >= 0 ? config.gapMs : 500),
  }));
}
export const FALLBACK_GAP_MS = 500;
export function selectNext(mode, queue, index) {
  if (!queue.length) return null;
  let i;
  if (mode === 'single') i = 0;
  else if (mode === 'random') i = Math.floor(Math.random() * queue.length);
  else i = (index + 1) % queue.length;
  return { index: i, item: queue[i] };
}


// 话术准备：变量替换 + 随机空格 + 50 字校验
// 只接受「对象 + 字符串 content」：null / 数字 / 对象都会在发送时变成 "null"、"[object Object]"，
// 必须在入口就过滤掉，而不是让它们跑到执行期再炸。
export function prepareMessages(config) {
  const raw = Array.isArray(config?.messages) ? config.messages : [];
  const messages = raw.filter(m => m && typeof m === 'object' && typeof m.content === 'string' && m.content.trim());
  if (!messages.length) return fail(new Error('必须提供至少一条消息'));
  if (!config.unlimitedLength) {
    const bad = messages.findIndex(m => maxLen(m.content) > 50);
    if (bad >= 0) return fail(new Error(`第 ${bad + 1} 条消息字数超出 50 字`));
  }
  return ok(messages);
}
function maxLen(msg) {
  const s = typeof msg === 'string' ? msg : String(msg ?? '');
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '{') {
      const j = s.indexOf('}', i + 1);
      if (j < 0) { n += s.length - i; break; }
      // 变体里最长的那个才算真实长度（渲染后可能取到它）
      n += Math.max(...s.slice(i + 1, j).split('/').map(v => v.length));
      i = j;
    } else n++;
  }
  return n;
}
export function renderMessage(content, extraSpaces) {
  let out = String(content ?? '').replace(/\{([^{}]+)\}/g, (_, alt) => { const arr = alt.split('/'); return arr[Math.floor(Math.random() * arr.length)]; });
  // Array.from 按 Unicode 码点拆分，split('') 会劈断 Emoji 代理对导致乱码。
  if (extraSpaces) out = Array.from(out).map(c => c + (Math.random() < 0.25 ? ' ' : '')).join('');
  return out;
}
// 发言长度硬上限：渲染后（变体替换 + 随机空格）超过它就跳过，不发出去被平台截断/拒绝
export const RENDERED_MESSAGE_MAX = 55;
export function nextIndex(config, prev) {
  const msgs = Array.isArray(config?.messages) ? config.messages : [];
  if (!msgs.length) return 0;
  if (!config.random) return (prev + 1) % msgs.length;
  if (msgs.length <= 1) return 0;
  // 首次（prev=-1）必须能随机到第 0 条：旧实现返回值恒为 1..n-1
  if (!Number.isInteger(prev) || prev < 0) return Math.floor(Math.random() * msgs.length);
  let i = Math.floor(Math.random() * (msgs.length - 1));
  return i < prev ? i : i + 1;
}
