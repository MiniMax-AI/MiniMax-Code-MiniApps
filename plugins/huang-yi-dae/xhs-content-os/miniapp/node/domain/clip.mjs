// 网页剪藏：真实请求用户给出的链接，把 HTML 正文转成 Markdown。
// 失败只返回原因，不编造正文。登录页和过短页面不算剪藏成功。

import { fetchGuarded, parseGuardedHttpUrl, readBodyWithLimit } from '../lib/url-guard.mjs';

export const CLIP_TIMEOUT_MS = 10_000;
export const CLIP_MAX_BYTES = 5_000_000;
export const CLIP_MIN_TEXT_CHARS = 200;
export const IMAGE_MAX_BYTES = 10_000_000;
export const MEDIA_MAX_BYTES = 200_000_000;

const BACKTICK = '\u0060';
const FENCE = BACKTICK.repeat(3);

function clipError(code, message) {
  const error = new Error(message);
  error.clipCode = code;
  return error;
}

// 同步字面量校验（协议、凭据、危险主机名、IP 字面量段）：保留给调用方/quick 拒绝。
// 真正发请求前必须再走 assertPublicHttpUrl 做 DNS 解析后校验（fetchClipHtml / fetchBinary 已内建）。
export function assertClippableUrl(value) {
  return parseGuardedHttpUrl(value);
}

function decodeEntities(text) {
  return String(text || '')
    .replace(/&#x([0-9a-fA-F]+);/g, (whole, hex) => safeCodePoint(parseInt(hex, 16), whole))
    .replace(/&#(\d+);/g, (whole, dec) => safeCodePoint(Number(dec), whole))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

function safeCodePoint(value, fallback) {
  try {
    return Number.isFinite(value) ? String.fromCodePoint(value) : fallback;
  } catch {
    return fallback;
  }
}

function innerText(html) {
  return decodeEntities(String(html || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function resolveUrl(value, baseUrl) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    return new URL(raw, baseUrl).toString();
  } catch {
    return raw;
  }
}

function convertTable(tableHtml) {
  const rows = [];
  for (const rowMatch of String(tableHtml).matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [];
    for (const cellMatch of rowMatch[1].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)) {
      cells.push(innerText(cellMatch[1]).replace(/\|/g, '\\|'));
    }
    if (cells.length) rows.push(cells);
  }
  if (!rows.length) return '';
  const width = Math.max(...rows.map((row) => row.length));
  const pad = (row) => row.concat(Array(width - row.length).fill('')).join(' | ');
  const lines = ['| ' + pad(rows[0]) + ' |', '| ' + Array(width).fill('---').join(' | ') + ' |'];
  for (const row of rows.slice(1)) lines.push('| ' + pad(row) + ' |');
  return lines.join('\n');
}

export function htmlToMarkdown(html, baseUrl) {
  const source = String(html || '');
  const titleMatch = source.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? innerText(titleMatch[1]) : '';

  let work = source.replace(/<!--[\s\S]*?-->/g, ' ');
  work = work.replace(/<(script|style|iframe|noscript|svg|template|form)[\s\S]*?<\/\1\s*>/gi, ' ');
  work = work.replace(/<(nav|header|footer|aside)[\s\S]*?<\/\1\s*>/gi, ' ');

  const articleMatch = work.match(/<article[^>]*>([\s\S]*?)<\/article>/i);
  const mainMatch = work.match(/<main[^>]*>([\s\S]*?)<\/main>/i);
  const bodyMatch = work.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  if (articleMatch && innerText(articleMatch[1]).length >= 80) work = articleMatch[1];
  else if (mainMatch && innerText(mainMatch[1]).length >= 80) work = mainMatch[1];
  else if (bodyMatch) work = bodyMatch[1];

  const blocks = [];
  const stash = (text) => {
    const marker = '@@XHSBLOCK' + blocks.length + '@@';
    blocks.push(text);
    return '\n\n' + marker + '\n\n';
  };

  work = work.replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, (whole, inner) => {
    const langMatch = whole.match(/class\s*=\s*["'][^"']*language-([A-Za-z0-9_-]+)/i) || inner.match(/<code[^>]*class\s*=\s*["'][^"']*language-([A-Za-z0-9_-]+)/i);
    const codeText = decodeEntities(inner.replace(/<[^>]+>/g, '')).replace(/\r\n?/g, '\n').replace(/\n+$/, '');
    return stash(FENCE + (langMatch ? langMatch[1] : '') + '\n' + codeText + '\n' + FENCE);
  });
  work = work.replace(/<table[^>]*>[\s\S]*?<\/table>/gi, (whole) => stash(convertTable(whole)));

  work = work.replace(/<img[^>]*>/gi, (tag) => {
    const srcMatch = tag.match(/\ssrc\s*=\s*["']([^"']*)["']/i);
    const altMatch = tag.match(/\salt\s*=\s*["']([^"']*)["']/i);
    const alt = altMatch ? decodeEntities(altMatch[1]).trim() : '';
    const src = srcMatch ? decodeEntities(srcMatch[1]).trim() : '';
    if (!src || src.startsWith('data:')) return alt ? ' ' + alt + ' ' : ' ';
    return '![' + alt.replace(/]/g, '') + '](' + resolveUrl(src, baseUrl) + ')';
  });

  work = work.replace(/<a\s[^>]*href\s*=\s*["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi, (whole, href, inner) => {
    const text = innerText(inner) || decodeEntities(href).trim();
    const target = decodeEntities(href).trim();
    if (/^(https?:|mailto:)/i.test(target)) return '[' + text + '](' + resolveUrl(target, baseUrl) + ')';
    if (target.startsWith('/')) return '[' + text + '](' + resolveUrl(target, baseUrl) + ')';
    return ' ' + text + ' ';
  });

  work = work.replace(/<(strong|b)>([\s\S]*?)<\/\1>/gi, (whole, tag, inner) => '**' + innerText(inner) + '**');
  work = work.replace(/<(em|i)>([\s\S]*?)<\/\1>/gi, (whole, tag, inner) => '*' + innerText(inner) + '*');
  work = work.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (whole, inner) => BACKTICK + inner.replace(/<[^>]+>/g, '').trim() + BACKTICK);
  work = work.replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (whole, level, inner) => '\n\n' + '#'.repeat(Number(level)) + ' ' + innerText(inner) + '\n\n');
  work = work.replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, (whole, inner) => {
    const text = innerText(inner.replace(/<p[^>]*>/gi, '\n'));
    return '\n\n' + text.split('\n').map((line) => '> ' + line.trim()).filter((line) => line !== '>').join('\n') + '\n\n';
  });
  work = work.replace(/<ol[^>]*>([\s\S]*?)<\/ol>/gi, (whole, inner) => {
    const items = [...inner.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)].map((match) => innerText(match[1]));
    return '\n\n' + items.map((item, index) => (index + 1) + '. ' + item).join('\n') + '\n\n';
  });
  work = work.replace(/<li[^>]*>/gi, '\n- ');
  work = work.replace(/<\/li>/gi, ' ');
  work = work.replace(/<hr[^>]*>/gi, '\n\n---\n\n');
  work = work.replace(/<br[^>]*>/gi, '\n');
  work = work.replace(/<\/(p|div|section|article|ul|table|tr)>/gi, '\n\n');
  work = work.replace(/<[^>]+>/g, ' ');
  work = decodeEntities(work);

  let markdown = work
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  blocks.forEach((block, index) => {
    markdown = markdown.split('@@XHSBLOCK' + index + '@@').join(block);
  });
  if (title && !markdown.startsWith('#')) markdown = '# ' + title + '\n\n' + markdown;
  return { title, markdown };
}

export function markdownTextLength(markdown) {
  const fenced = new RegExp(FENCE + '[\\s\\S]*?' + FENCE, 'g');
  return String(markdown || '')
    .replace(fenced, (code) => code.split(FENCE).join(''))
    .replace(/[#>*_~[\]()!|-]/g, '')
    .replace(/\s+/g, ' ')
    .trim().length;
}

export async function fetchClipHtml(url, options = {}) {
  const parsed = assertClippableUrl(url);
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : CLIP_TIMEOUT_MS;
  const maxBytes = Number(options.maxBytes) > 0 ? Number(options.maxBytes) : CLIP_MAX_BYTES;
  const fetchImpl = typeof options.fetchImpl === 'function' ? options.fetchImpl : fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  let finalUrl;
  try {
    // 逐跳手动重定向 + 每跳域名/IP 校验；校验层抛的 clip_fetch_failed 原样透传，不吞成「网络失败」。
    const guarded = await fetchGuarded(parsed.toString(), {
      fetchImpl,
      lookup: options.lookup,
      signal: controller.signal,
      headers: { 'user-agent': 'xhs-content-os clip', accept: 'text/html,application/xhtml+xml,text/plain;q=0.8' },
    });
    response = guarded.response;
    finalUrl = guarded.finalUrl;
  } catch (error) {
    if (error && error.clipCode) throw error;
    throw clipError('clip_fetch_failed', '链接读取失败，可能是网络或对方站点不可访问。');
  }
  if (!response.ok) {
    clearTimeout(timer);
    throw clipError('clip_fetch_failed', '对方返回 HTTP ' + response.status + '，没有读到正文。');
  }
  const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase();
  if (contentType && !/text\/html|application\/xhtml\+xml|text\/plain/.test(contentType)) {
    clearTimeout(timer);
    throw clipError('clip_fetch_failed', '这个链接不是网页正文（' + contentType.split(';')[0] + '）。');
  }
  // 流式读取：超过上限立即中断，不再全量 arrayBuffer 读完才判断。
  let buffer;
  try {
    buffer = await readBodyWithLimit(response, maxBytes, '页面超过 5 MB，暂不剪藏。');
  } finally {
    clearTimeout(timer);
  }
  const charsetMatch = contentType.match(/charset=([^;]+)/i);
  let html;
  try {
    html = new TextDecoder(charsetMatch ? charsetMatch[1].trim() : 'utf-8').decode(buffer);
  } catch {
    html = buffer.toString('utf8');
  }
  return { html, finalUrl: finalUrl || parsed.toString() };
}

// 剪藏一次链接。成功返回 { ok: true, title, markdown, finalUrl, media }，失败返回 { ok: false, error, message }。
export async function clipUrl(url, options = {}) {
  try {
    const { html, finalUrl } = await fetchClipHtml(url, options);
    if (/type\s*=\s*["']password["']/i.test(html)) {
      return { ok: false, error: 'clip_login_required', message: '这个页面需要登录，未保存登录页内容。' };
    }
    const { title, markdown } = htmlToMarkdown(html, finalUrl);
    if (markdownTextLength(markdown) < CLIP_MIN_TEXT_CHARS) {
      return { ok: false, error: 'clip_body_too_short', message: '页面没有足够的正文，可能是登录提示或空页面。' };
    }
    return { ok: true, title, markdown, finalUrl, media: extractMedia(html, finalUrl) };
  } catch (error) {
    return {
      ok: false,
      error: error && error.clipCode ? error.clipCode : 'clip_fetch_failed',
      message: error instanceof Error ? error.message : '链接读取失败。',
    };
  }
}

// 从页面里抽取可下载到本地的资源：配图、封面、视频和 PDF 链接。
// 只记录地址，不在这一层下载；是否下载由素材层决定。
export function extractMedia(html, baseUrl) {
  const source = String(html || '');
  const images = [];
  for (const match of source.matchAll(/<img[^>]*>/gi)) {
    const srcMatch = match[0].match(/\ssrc\s*=\s*["']([^"']*)["']/i);
    const altMatch = match[0].match(/\salt\s*=\s*["']([^"']*)["']/i);
    const src = srcMatch ? decodeEntities(srcMatch[1]).trim() : '';
    if (!src || src.startsWith('data:')) continue;
    images.push({ url: resolveUrl(src, baseUrl), alt: altMatch ? decodeEntities(altMatch[1]).trim() : '' });
  }

  let coverUrl = '';
  const posterMatch = source.match(/\sposter\s*=\s*["']([^"']+)["']/i);
  if (posterMatch) coverUrl = resolveUrl(decodeEntities(posterMatch[1]), baseUrl);
  if (!coverUrl) {
    for (const match of source.matchAll(/<meta[^>]*>/gi)) {
      const tag = match[0];
      if (!/(?:og:image|twitter:image)/i.test(tag)) continue;
      const contentMatch = tag.match(/\scontent\s*=\s*["']([^"']+)["']/i);
      if (contentMatch) { coverUrl = resolveUrl(decodeEntities(contentMatch[1]), baseUrl); break; }
    }
  }

  let videoUrl = '';
  const videoOpenTag = source.match(/<video[^>]*>/i);
  const videoSrc = videoOpenTag ? videoOpenTag[0].match(/\ssrc\s*=\s*["']([^"']+)["']/i) : null;
  if (videoSrc) videoUrl = resolveUrl(decodeEntities(videoSrc[1]), baseUrl);
  if (!videoUrl) {
    const videoBlock = source.match(/<video[^>]*>([\s\S]*?)<\/video>/i);
    const sourceTag = videoBlock ? videoBlock[1].match(/<source[^>]*>/i) : null;
    const sourceSrc = sourceTag ? sourceTag[0].match(/\ssrc\s*=\s*["']([^"']+)["']/i) : null;
    if (sourceSrc) videoUrl = resolveUrl(decodeEntities(sourceSrc[1]), baseUrl);
  }

  let pdfUrl = '';
  for (const match of source.matchAll(/<a\s[^>]*href\s*=\s*["']([^"']+)["'][^>]*>/gi)) {
    const href = decodeEntities(match[1]).trim();
    if (/\.pdf(?:[?#]|$)/i.test(href)) { pdfUrl = resolveUrl(href, baseUrl); break; }
  }
  return { images, coverUrl, videoUrl, pdfUrl };
}

const ASSET_EXT_BY_TYPE = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/svg+xml': '.svg',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'application/pdf': '.pdf',
  'audio/mpeg': '.mp3',
};
const ASSET_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.mp4', '.webm', '.mov', '.pdf', '.mp3']);

export function assetExtFor(url, contentType, fallback = '.bin') {
  const type = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (ASSET_EXT_BY_TYPE[type]) return ASSET_EXT_BY_TYPE[type];
  try {
    const ext = new URL(String(url || '')).pathname.match(/\.([A-Za-z0-9]{2,5})$/);
    if (ext) {
      const candidate = '.' + ext[1].toLowerCase();
      if (ASSET_EXTS.has(candidate)) return candidate;
    }
  } catch { /* 地址不可解析时用兜底扩展名 */ }
  return fallback;
}

// 下载一个二进制资源到内存。调用方负责落盘和大小上限。
export async function fetchBinary(url, options = {}) {
  const parsed = assertClippableUrl(url);
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : CLIP_TIMEOUT_MS;
  const maxBytes = Number(options.maxBytes) > 0 ? Number(options.maxBytes) : IMAGE_MAX_BYTES;
  const fetchImpl = typeof options.fetchImpl === 'function' ? options.fetchImpl : fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  let finalUrl;
  try {
    // 与剪藏共用同一守卫：逐跳校验 + DNS 后 IP 段校验，素材下载因此一并收口（SSRF）。
    const guarded = await fetchGuarded(parsed.toString(), {
      fetchImpl,
      lookup: options.lookup,
      signal: controller.signal,
      headers: { 'user-agent': 'xhs-content-os clip', accept: '*/*' },
    });
    response = guarded.response;
    finalUrl = guarded.finalUrl;
  } catch (error) {
    if (error && error.clipCode) throw error;
    throw clipError('clip_fetch_failed', '资源读取失败，可能是网络或对方站点不可访问。');
  }
  if (!response.ok) {
    clearTimeout(timer);
    throw clipError('clip_fetch_failed', '对方返回 HTTP ' + response.status + '，没有读到资源。');
  }
  const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase();
  const allowed = Array.isArray(options.contentTypes) ? options.contentTypes : [];
  if (allowed.length && contentType && !contentType.startsWith('application/octet-stream')
    && !allowed.some((prefix) => contentType.startsWith(prefix))) {
    clearTimeout(timer);
    throw clipError('clip_fetch_failed', '返回的不是预期的文件类型（' + contentType.split(';')[0] + '）。');
  }
  let buffer;
  try {
    buffer = await readBodyWithLimit(response, maxBytes, '资源超过大小上限，已跳过。');
  } finally {
    clearTimeout(timer);
  }
  if (!buffer.length) throw clipError('clip_fetch_failed', '资源内容为空。');
  return { buffer, contentType, finalUrl };
}
