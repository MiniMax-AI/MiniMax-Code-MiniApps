// 带超时与体积上限的 HTTP 读取工具（仅用于 Node 侧抓取公开数据源）。

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) DailyBriefing/1.0 (+miniapp)';

/**
 * @param {string} url
 * @param {{ timeoutMs?: number, signal?: AbortSignal, maxChars?: number }} [options]
 * @returns {Promise<string>}
 */
export async function fetchText(url, options = {}) {
  const { timeoutMs = 20000, signal, maxChars = 2_000_000 } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    const response = await fetch(url, {
      headers: { 'user-agent': USER_AGENT, accept: '*/*' },
      redirect: 'follow',
      signal: controller.signal
    });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const text = await response.text();
    return text.length > maxChars ? text.slice(0, maxChars) : text;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

/**
 * @param {string} url
 * @param {{ timeoutMs?: number, signal?: AbortSignal }} [options]
 * @returns {Promise<any>}
 */
export async function fetchJson(url, options) {
  const text = await fetchText(url, options);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('响应不是有效 JSON');
  }
}
