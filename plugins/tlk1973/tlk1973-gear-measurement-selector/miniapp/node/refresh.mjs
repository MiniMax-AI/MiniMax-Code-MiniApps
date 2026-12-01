'use strict';

import { REFRESH_SOURCES } from './devices.mjs';

/**
 * Optional online refresh of vendor specification pages.
 *
 * Contract with the user (confirmed before authoring):
 *   The built-in verified library is authoritative. Refresh is a best-effort extra pass that
 *   never replaces built-in values; it returns what the live page says so a human can judge.
 *   If a page cannot be read, the built-in value stands and the failure is reported.
 *
 * Vendor deep links drift (observed 404/403 during authoring), so every device declares a
 * candidate list and refresh reports exactly which candidate succeeded or failed.
 */

const TIMEOUT_MS = 12000;
const MAX_BYTES = 4 * 1024 * 1024;

function stripHtml(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&#(\d+);/g, (_m, d) => String.fromCharCode(Number(d)))
    .replace(/\s+/g, ' ')
    .trim();
}

const SPEC_KEYWORDS = [
  /MPE[^.]{0,80}\d+(?:[.,]\d+)?\s*(?:µm|μm|um)/i,
  /\d+(?:[.,]\d+)?\s*(?:µm|μm|um)\s*\+\s*L\/\d+/i,
  /(?:accuracy|precision|repeatability|uncertainty)[^.]{0,90}\d+(?:[.,]\d+)?\s*(?:µm|μm|um)/i,
  /VDI\s*\/?\s*VDE\s*2612[^.]{0,60}/i,
  /ISO\s*10360[^.]{0,50}/i,
  /ISO\s*1328[^.]{0,40}/i,
  /PTB[^.]{0,60}/i,
  /module\s*(?:range)?[^.]{0,60}\d+(?:[.,]\d+)?\s*mm/i,
  /(?:outer|ring|maximum|max)[^.]{0,40}diameter[^.]{0,40}\d+\s*mm/i,
  /cycle\s*time[^.]{0,50}\d+\s*(?:second|sec|s)\b/i,
  /\d+\s*(?:s|seconds)\s*per\s*(?:part|piece)/i,
  /ISO\s*14253[^.]{0,50}/i,
];

function extractEvidence(text) {
  const hits = [];
  const seen = new Set();
  for (const re of SPEC_KEYWORDS) {
    const m = re.exec(text);
    if (!m) continue;
    const snippet = m[0].trim();
    const key = snippet.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    hits.push(snippet);
    if (hits.length >= 8) break;
  }
  return hits;
}

async function fetchOne(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) MiniApp-GearSelector/1.0',
        accept: 'text/html,application/xhtml+xml',
      },
    });
    if (!res.ok) {
      return { url, ok: false, status: res.status, error: 'HTTP ' + res.status, hits: [] };
    }
    const contentType = res.headers.get('content-type') || '';
    if (!/text\/html|text\/plain/i.test(contentType)) {
      return { url, ok: false, status: res.status, error: '非 HTML 内容（' + contentType.split(';')[0] + '），未解析', hits: [] };
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_BYTES) {
      return { url, ok: false, status: res.status, error: '页面过大，未解析', hits: [] };
    }
    const text = stripHtml(buf.toString('utf8'));
    return { url, ok: true, status: res.status, hits: extractEvidence(text), bytes: buf.length };
  } catch (error) {
    const msg = error && error.name === 'AbortError' ? '请求超时' : (error && error.message) || '网络错误';
    return { url, ok: false, status: 0, error: msg, hits: [] };
  } finally {
    clearTimeout(timer);
  }
}

/** Refresh one device against its declared vendor pages. Never throws. */
export async function refreshDevice(deviceId) {
  const candidates = REFRESH_SOURCES[deviceId] || [];
  if (!candidates.length) {
    return { deviceId, ok: false, reason: '该设备未登记可刷新的厂商页面', attempts: [] };
  }
  const attempts = [];
  for (const url of candidates) {
    const r = await fetchOne(url);
    attempts.push(r);
    if (r.ok) {
      return {
        deviceId,
        ok: true,
        url,
        status: r.status,
        hits: r.hits,
        attempts,
        note: r.hits.length
          ? '已抓取到规格片段，请人工比对；内置核实库的值不会被覆盖'
          : '页面可访问，但未匹配到规格关键词，可能是改版或需人工查看',
      };
    }
  }
  return {
    deviceId,
    ok: false,
    reason: '全部候选页面读取失败，已保留内置核实库的值',
    attempts,
  };
}

export async function refreshMany(deviceIds) {
  const out = [];
  for (const id of deviceIds) {
    out.push(await refreshDevice(id));
  }
  return out;
}
