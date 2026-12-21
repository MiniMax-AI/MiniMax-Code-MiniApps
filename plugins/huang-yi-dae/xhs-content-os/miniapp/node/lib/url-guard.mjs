// SSRF 防护：所有「按用户给的 URL 去拉远程内容」的路径都先过这一层。
//
// 规则（逐跳执行）：
// 1. 只允许 http/https，且 URL 里不能带用户名/密码；
// 2. 主机名是 localhost / .local / .internal / 云元数据名时直接拒绝；
// 3. 主机名是 IP 字面量时，直接按 IP 段拒绝回环/私网/链路本地/保留段；
// 4. 主机名是域名时，先做 DNS 解析，每一条 A/AAAA 结果都必须是公网 IP，有一条命中内网就拒绝整跳；
// 5. 重定向用 redirect:'manual' 逐跳跟随，每跳都重跑 1-4，跳数上限 5。
//
// 已知残余：校验与实际连接之间存在 DNS rebinding 时间窗（连接时会再次解析），
// 本层不做 IP 绑定连接（HTTPS 证书校验使绑定不可行），这里只保证「解析时点」为公网。

import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export const BLOCKED_HOSTNAMES = new Set([
  'metadata.google.internal',
  'metadata',
]);

function guardError(message) {
  const error = new Error(message);
  // 与剪藏层共用错误码，调用方无需感知是哪一层拒绝。
  error.clipCode = 'clip_fetch_failed';
  return error;
}

export function isBlockedHostname(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (BLOCKED_HOSTNAMES.has(host)) return true;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host.endsWith('.local') || host.endsWith('.internal')) return true;
  return false;
}

function parseIpv4(ip) {
  const parts = String(ip || '').split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map((part) => Number(part));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return nums;
}

function expandIpv6(ip) {
  const text = String(ip || '').trim().toLowerCase().split('%')[0];
  if (!text.includes(':')) return null;
  // ::ffff:127.0.0.1 这类映射写法先展开成两个他克冒号段再处理。
  let address = text;
  const mapped = address.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) {
    const v4 = parseIpv4(mapped[1]);
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    address = '::ffff:' + hi + ':' + lo;
  }
  const halves = address.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':').filter(Boolean) : [];
  const missing = 8 - head.length - tail.length;
  if (missing < 0) return null;
  const groups = [...head, ...Array(missing).fill('0'), ...tail].map((g) => parseInt(g, 16));
  if (groups.length !== 8 || groups.some((n) => !Number.isFinite(n) || n < 0 || n > 0xffff)) return null;
  return groups;
}

export function isBlockedIp(ip) {
  const version = isIP(String(ip || '').trim());
  if (version === 4) {
    const [a, b] = parseIpv4(ip);
    if (a === 0) return true; // 0.0.0.0/8 本机
    if (a === 10) return true; // 10.0.0.0/8 私网
    if (a === 127) return true; // 127.0.0.0/8 回环
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 链路本地（含云元数据 169.254.169.254）
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 私网
    if (a === 192 && b === 168) return true; // 192.168.0.0/16 私网
    if (a === 192 && b === 0) return true; // 192.0.0.0/24 特殊用途
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 运营商 CGNAT
    if (a === 198 && (b === 18 || b === 19)) return true; // 基准测试段
    if (a >= 224) return true; // 组播与保留段
    return false;
  }
  if (version === 6) {
    const groups = expandIpv6(ip);
    if (!groups) return true; // 解析不了的 IPv6 按不安全处理
    const [g0, g1, g2, g3, g4, g5] = groups;
    if (groups.every((g) => g === 0)) return true; // :: 未指定地址
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && groups[6] === 0 && groups[7] === 1) return true; // ::1 回环
    if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10 链路本地
    if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7 唯一本地
    if ((g0 & 0xff00) === 0xff00) return true; // ff00::/8 组播
    if (g0 === 0x2001 && g1 === 0x0db8) return true; // 文档段
    // IPv4 映射地址 ::ffff:a.b.c.d 按内嵌 IPv4 段判断。
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
      const v4 = [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff].join('.');
      return isBlockedIp(v4);
    }
    return false;
  }
  return true;
}

export function parseGuardedHttpUrl(value) {
  let parsed;
  try {
    parsed = new URL(String(value ?? '').trim());
  } catch {
    throw guardError('链接格式不正确。');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw guardError('只支持 http(s) 链接。');
  if (parsed.username || parsed.password) throw guardError('链接里不能带用户名或密码。');
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (isBlockedHostname(hostname)) throw guardError('这个地址不能访问（疑似本机或内网地址）。');
  if (isIP(hostname) && isBlockedIp(hostname)) throw guardError('这个地址不能访问（疑似本机或内网地址）。');
  return parsed;
}

// 校验一跳：先做字面量校验，再对域名解析出的每个 IP 做段校验。
// options.lookup 可注入（测试用），默认 node:dns 的 lookup({ all: true })。
export async function assertPublicHttpUrl(value, options = {}) {
  const parsed = parseGuardedHttpUrl(value);
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (isIP(hostname)) return parsed; // IP 字面量已在 parse 阶段判定
  const lookup = typeof options.lookup === 'function' ? options.lookup : (host) => dnsLookup(host, { all: true, verbatim: true });
  let records;
  try {
    records = await lookup(hostname);
  } catch {
    throw guardError('域名解析失败，无法确认这个地址是否安全，已停止访问。');
  }
  const addresses = (Array.isArray(records) ? records : []).map((r) => (typeof r === 'string' ? r : r && r.address)).filter(Boolean);
  if (!addresses.length) throw guardError('域名解析失败，无法确认这个地址是否安全，已停止访问。');
  // 任一记录落在内网/回环段就整跳拒绝，避免攻击者用多记录里的一条内网地址碰运气。
  if (addresses.some((address) => isBlockedIp(address))) {
    throw guardError('这个地址解析到了本机或内网 IP，已停止访问。');
  }
  return parsed;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

// 逐跳手动重定向拉取：每一跳都先 assertPublicHttpUrl，通过后才发请求。
// 返回 { response, finalUrl, parsed }，response 仍需调用方读 body（用 readBodyWithLimit 限流读取）。
export async function fetchGuarded(url, options = {}) {
  const fetchImpl = typeof options.fetchImpl === 'function' ? options.fetchImpl : fetch;
  const maxRedirects = Number.isInteger(options.maxRedirects) && options.maxRedirects >= 0 ? options.maxRedirects : 5;
  let current = String(url);
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const parsed = await assertPublicHttpUrl(current, options);
    const response = await fetchImpl(parsed.toString(), {
      redirect: 'manual',
      signal: options.signal,
      headers: options.headers || {},
    });
    if (!REDIRECT_STATUSES.has(response.status)) {
      return { response, finalUrl: parsed.toString(), parsed };
    }
    const location = response.headers && typeof response.headers.get === 'function' ? response.headers.get('location') : '';
    if (!location) return { response, finalUrl: parsed.toString(), parsed };
    if (hop === maxRedirects) break;
    current = new URL(location, parsed).toString();
  }
  throw guardError('重定向次数过多，已停止访问。');
}

// 流式读取响应体，超过 maxBytes 立即中断并报错，不再全量读完才判断。
export async function readBodyWithLimit(response, maxBytes, tooLargeMessage = '响应超过大小上限，已中断。') {
  const limit = Number(maxBytes) > 0 ? Number(maxBytes) : 5_000_000;
  const declared = Number(response.headers && typeof response.headers.get === 'function' ? response.headers.get('content-length') : '');
  if (Number.isFinite(declared) && declared > limit) throw guardError(tooLargeMessage);
  const body = response.body;
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > limit) {
        // 超限立即取消读取，避免把内存吃满才发现超限。
        await reader.cancel().catch(() => {});
        throw guardError(tooLargeMessage);
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks);
  }
  // 无流式 body 的替身/旧实现才回落 arrayBuffer，并立刻按声明与实际长度双重判断。
  const buffer = Buffer.from(await response.arrayBuffer().catch(() => new ArrayBuffer(0)));
  if (buffer.byteLength > limit) throw guardError(tooLargeMessage);
  return buffer;
}
