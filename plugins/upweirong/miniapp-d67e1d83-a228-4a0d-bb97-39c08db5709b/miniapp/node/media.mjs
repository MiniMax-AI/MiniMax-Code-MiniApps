import { lookup } from 'node:dns/promises';

import { httpError } from './errors.mjs';

export const MAX_IMAGE_BYTES = 40 * 1024 * 1024;

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);
const ALLOWED_PORTS = new Set([80, 443, 8080, 8443]);
const REMOTE_TIMEOUT_MS = 20000;
const MAX_REDIRECTS = 3;
const USER_AGENT = 'Mozilla/5.0 (compatible; PanoramaMiniApp/1.0)';

/**
 * Detect an image format from its magic bytes.
 * @param {Buffer} buffer
 * @returns {string | null}
 */
export function sniffImageMime(buffer) {
  if (!buffer || buffer.length < 12) return null;
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (
    buffer.slice(0, 4).toString('ascii') === 'RIFF' &&
    buffer.slice(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (buffer[0] === 0x42 && buffer[1] === 0x4d) return 'image/bmp';
  return null;
}

/**
 * @param {string} mime
 * @returns {string}
 */
export function extensionForMime(mime) {
  if (mime === 'image/png') return '.png';
  if (mime === 'image/webp') return '.webp';
  if (mime === 'image/bmp') return '.bmp';
  return '.jpg';
}

/**
 * Read the pixel dimensions of a supported image without decoding the pixels.
 * @param {Buffer} buffer
 * @returns {{ width: number, height: number } | null}
 */
export function readImageSize(buffer) {
  const mime = sniffImageMime(buffer);
  if (!mime) return null;
  if (mime === 'image/png') {
    if (buffer.length < 24) return null;
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }
  if (mime === 'image/jpeg') return readJpegSize(buffer);
  if (mime === 'image/webp') return readWebpSize(buffer);
  if (mime === 'image/bmp') {
    if (buffer.length < 26) return null;
    return { width: buffer.readInt32LE(18), height: Math.abs(buffer.readInt32LE(22)) };
  }
  return null;
}

/**
 * @param {Buffer} buffer
 * @returns {{ width: number, height: number } | null}
 */
function readJpegSize(buffer) {
  let offset = 2;
  while (offset < buffer.length - 9) {
    if (buffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = buffer[offset + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    const length = buffer.readUInt16BE(offset + 2);
    const isStartOfFrame =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isStartOfFrame) {
      return { height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) };
    }
    offset += 2 + length;
  }
  return null;
}

/**
 * @param {Buffer} buffer
 * @returns {{ width: number, height: number } | null}
 */
function readWebpSize(buffer) {
  const chunk = buffer.slice(12, 16).toString('ascii');
  if (chunk === 'VP8X' && buffer.length >= 30) {
    return {
      width: 1 + (buffer[24] | (buffer[25] << 8) | (buffer[26] << 16)),
      height: 1 + (buffer[27] | (buffer[28] << 8) | (buffer[29] << 16)),
    };
  }
  if (chunk === 'VP8 ' && buffer.length >= 30) {
    return {
      width: buffer.readUInt16LE(26) & 0x3fff,
      height: buffer.readUInt16LE(28) & 0x3fff,
    };
  }
  if (chunk === 'VP8L' && buffer.length >= 25) {
    const bits = buffer.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  return null;
}

/**
 * Validate a user supplied remote image URL.
 * @param {string} rawUrl
 * @returns {URL}
 */
export function parseRemoteUrl(rawUrl) {
  let url;
  try {
    url = new URL(String(rawUrl).trim());
  } catch {
    throw httpError(400, 'invalid_url', '图片链接格式不正确');
  }
  if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
    throw httpError(400, 'invalid_url', '只支持 http 或 https 图片链接');
  }
  if (url.username || url.password) {
    throw httpError(400, 'invalid_url', '图片链接不能包含账号密码');
  }
  url.port = '';
  return url;
}

/**
 * @param {URL} url
 */
function assertAllowedPort(url) {
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  if (!ALLOWED_PORTS.has(Number(port))) {
    throw httpError(400, 'invalid_url', '图片链接的端口不受支持');
  }
}

/**
 * Reject loopback, private and link-local targets so the import route cannot be
 * used to probe the local network.
 * @param {string} hostname
 */
export async function assertPublicHost(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    throw httpError(403, 'blocked_address', '出于安全考虑，不能从本机或内网地址导入图片');
  }
  const literal = parseIpLiteral(host);
  if (literal) {
    if (isPrivateAddress(literal)) {
      throw httpError(403, 'blocked_address', '出于安全考虑，不能从内网地址导入图片');
    }
    return;
  }
  let addresses;
  try {
    addresses = await lookup(host, { all: true });
  } catch {
    throw httpError(502, 'host_unreachable', '无法解析图片链接中的域名');
  }
  if (!addresses.length) {
    throw httpError(502, 'host_unreachable', '无法解析图片链接中的域名');
  }
  for (const entry of addresses) {
    if (isPrivateAddress(entry.address)) {
      throw httpError(403, 'blocked_address', '出于安全考虑，不能从内网地址导入图片');
    }
  }
}

/**
 * @param {string} host
 * @returns {string | null}
 */
function parseIpLiteral(host) {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return host;
  if (host.includes(':')) return host;
  return null;
}

/**
 * @param {string} ip
 * @returns {boolean}
 */
export function isPrivateAddress(ip) {
  const value = ip.toLowerCase();
  if (value.includes(':')) {
    if (value === '::' || value === '::1') return true;
    if (value.startsWith('::ffff:')) return isPrivateAddress(value.slice(7));
    if (value.startsWith('fc') || value.startsWith('fd')) return true;
    if (value.startsWith('fe8') || value.startsWith('fe9') || value.startsWith('fea') || value.startsWith('feb')) {
      return true;
    }
    return false;
  }
  const parts = value.split('.').map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

/**
 * Download a remote image with redirect validation, size limit and timeout.
 * @param {string} rawUrl
 * @returns {Promise<{ bytes: Buffer, mime: string, finalUrl: string }>}
 */
export async function fetchRemoteImage(rawUrl) {
  let current = parseRemoteUrl(rawUrl);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    await assertPublicHost(current.hostname);
    assertAllowedPort(current);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REMOTE_TIMEOUT_MS);
    let response;
    try {
      response = await fetch(current.href, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: { accept: 'image/*,*/*;q=0.8', 'user-agent': USER_AGENT },
      });
    } catch (error) {
      clearTimeout(timer);
      const aborted = error?.name === 'AbortError';
      throw httpError(
        502,
        aborted ? 'remote_timeout' : 'remote_unreachable',
        aborted ? '图片服务器响应超时' : '无法访问该图片链接',
      );
    }
    try {
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) throw httpError(502, 'remote_fetch_failed', '图片服务器返回了无效的重定向');
        current = parseRemoteUrl(new URL(location, current).href);
        continue;
      }
      if (!response.ok) {
        throw httpError(502, 'remote_fetch_failed', `图片服务器返回状态码 ${response.status}`);
      }
      const contentType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (contentType && !contentType.startsWith('image/')) {
        throw httpError(415, 'remote_not_image', '该链接指向的内容不是图片');
      }
      const bytes = await readLimited(response, MAX_IMAGE_BYTES);
      const mime = sniffImageMime(bytes);
      if (!mime) {
        throw httpError(415, 'remote_not_image', '无法识别该链接的图片格式');
      }
      return { bytes, mime, finalUrl: current.href };
    } finally {
      clearTimeout(timer);
    }
  }
  throw httpError(502, 'too_many_redirects', '图片链接重定向次数过多');
}

/**
 * @param {Response} response
 * @param {number} limit
 * @returns {Promise<Buffer>}
 */
async function readLimited(response, limit) {
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared && declared > limit) {
    throw httpError(413, 'image_too_large', '图片体积超过 40MB 上限');
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > limit) {
        await reader.cancel().catch(() => undefined);
        throw httpError(413, 'image_too_large', '图片体积超过 40MB 上限');
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock?.();
  }
  return Buffer.concat(chunks);
}
