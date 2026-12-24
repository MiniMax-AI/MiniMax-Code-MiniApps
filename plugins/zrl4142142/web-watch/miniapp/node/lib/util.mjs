// 通用小工具：ID、时间、节流。

let counter = 0;

export function nextSeq() {
  counter = (counter + 1) % 100000;
  return counter.toString(36).padStart(3, '0');
}

export function nowIso() {
  return new Date().toISOString();
}

export function slug(text, fallback = 'item') {
  const s = String(text ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9一-龥]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return s ? s.slice(0, 60) : fallback;
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function todayKey(date = new Date()) {
  const d = new Date(date);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function dayKeyOf(iso) {
  try {
    return todayKey(new Date(iso));
  } catch {
    return 'unknown';
  }
}

export function hoursAgoIso(hours) {
  return new Date(Date.now() - hours * 3600_000).toISOString();
}

export function safeJsonParse(text, fallback) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

/** 简单节流：同一 key 在窗口内只执行一次。 */
export function throttle(fn, windowMs) {
  const last = new Map();
  return (...args) => {
    const key = args[0] ?? '__';
    const now = Date.now();
    if (now - (last.get(key) ?? 0) < windowMs) return false;
    last.set(key, now);
    fn(...args);
    return true;
  };
}
