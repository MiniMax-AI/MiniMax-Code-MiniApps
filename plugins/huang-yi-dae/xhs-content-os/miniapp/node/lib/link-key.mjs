// 规范链接键：只去掉可确认无关的跟踪参数，保留影响内容的路径、标识和参数。
// 同一链接的不同写法得到同一个键；无法解析或非 http(s) 时返回空字符串。

const TRACKING_PARAMS = new Set([
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id', 'utm_name',
  'gclid', 'fbclid', 'msclkid', 'dclid', 'mc_cid', 'mc_eid', 'igshid', 'yclid', 'ttclid',
  '_hsenc', '_hsmi', 'spm',
]);

export function canonicalLinkKey(value) {
  let parsed;
  try {
    parsed = new URL(String(value ?? '').trim());
  } catch {
    return '';
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) return '';
  parsed.hash = '';
  if ((parsed.protocol === 'http:' && parsed.port === '80') || (parsed.protocol === 'https:' && parsed.port === '443')) parsed.port = '';
  if (parsed.pathname.length > 1) parsed.pathname = parsed.pathname.replace(/\/+$/, '') || '/';
  for (const key of [...parsed.searchParams.keys()]) {
    if (TRACKING_PARAMS.has(key.toLowerCase())) parsed.searchParams.delete(key);
  }
  // 只按参数名排序，同名参数保持原有相对顺序。
  const entries = [...parsed.searchParams.entries()].sort((left, right) => (left[0] === right[0] ? 0 : left[0] < right[0] ? -1 : 1));
  parsed.search = '';
  for (const [key, entryValue] of entries) parsed.searchParams.append(key, entryValue);
  return parsed.toString();
}
