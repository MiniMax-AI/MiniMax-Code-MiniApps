// 自维护脱敏日志环 + /_miniapp/events SSE 广播 + /v1/activity-events 增量轮询。
// 不依赖 context.logger（宿主桥会截断消息并丢弃 fields 值）。
import { randomUUID } from 'node:crypto';

const RING_SIZE = 200;
// BUG-38：显式匹配 (?:Bearer|Basic)\s+ 前缀，避免把 authorization: Bearer <token>
// 只脱敏到 'authorization: Bearer' 而把真令牌留在日志里。
// 字段值分支把可选 scheme 一并吞入，整段替换。
const SECRET_RE = /(?:authorization|x-desktop-token|x-biliup-auth|cookie|set-cookie|token|appPassword|secret)\s*[:=]?\s*(?:(?:Bearer|Basic)\s+)?[^\s,;]+|(?:Bearer|Basic)\s+[^\s,;]+/gi;

export function redact(text) {
  if (typeof text !== 'string') return String(text);
  return text.replace(SECRET_RE, (m) => {
    // 裸 scheme（Basic/Bearer + 凭据）分支：先判前缀，避免凭据里的 '=' / ':' 被误当分隔符。
    const scheme = m.match(/^(Bearer|Basic)\s+/i);
    if (scheme) return scheme[1] + ' ***';
    const sep = m.match(/[:=]/);
    if (sep) return m.slice(0, m.indexOf(sep[0]) + 1) + '***';
    return m.split(/\s+/)[0] + ' ***';
  });
}

// BUG-38：有界去重集合，避免重复广播历史事件且防止无界增长。
const SEEN_IDS_LIMIT = 500;

export function createEventHub(fetchImpl, logFn) {
  const ring = [];
  const clients = new Set();
  let lastEventId = null;
  let pollTimer = null;
  let targetResolver = null;
  let stopped = false;
  let polling = false; // BUG-38：同步置位，堵住 startPolling 重入窗口
  const seenIds = new Set();

  function log(level, message, fields) {
    const entry = {
      ts: new Date().toISOString(),
      level,
      message: redact(message),
      fields: fields ? redact(JSON.stringify(fields)) : '',
    };
    ring.push(entry);
    if (ring.length > RING_SIZE) ring.shift();
    if (logFn) logFn(level, entry.message);
    return entry;
  }

  function snapshot() {
    return ring.slice();
  }

  function broadcast(event) {
    const payload = 'data: ' + JSON.stringify({ ...event, id: event.id || randomUUID() }) + '\n\n';
    for (const res of clients) {
      try { res.write(payload); } catch { clients.delete(res); }
    }
  }

  function subscribe(req, res) {
    res.statusCode = 200;
    res.setHeader('content-type', 'text/event-stream; charset=utf-8');
    res.setHeader('cache-control', 'no-cache, no-transform');
    res.setHeader('connection', 'keep-alive');
    res.setHeader('x-miniapp-proxy', '1');
    res.flushHeaders?.();
    res.write(': connected\n\n');
    clients.add(res);
    const cleanup = () => clients.delete(res);
    req.on('close', cleanup);
    req.on('error', cleanup);
  }

  async function pollOnce() {
    if (stopped || !targetResolver) return;
    try {
      const { base, headers } = targetResolver();
      if (!base) return;
      // BUG-21：后端 ListQuery 是 deny_unknown_fields，只认 limit；带 ?after= 会直接 400，
      // 之后每次轮询都失败、通知永不触发。增量去重交给下面的 seenIds（有界）。
      const url = new URL('/v1/activity-events', base);
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 5000);
      let data;
      try {
        const r = await fetchImpl(url, { headers, signal: ctl.signal });
        if (r.status === 200) data = await r.json();
      } finally {
        clearTimeout(timer);
      }
      const items = Array.isArray(data) ? data : (data?.events || data?.items || []);
      for (const ev of items) {
        const id = ev?.id ?? ev?.ts ?? Date.now();
        const key = String(id);
        // BUG-38：单 ID 去重 + 有界 seenIds，避免反复广播历史事件与无界增长。
        if (seenIds.has(key)) continue;
        seenIds.add(key);
        if (seenIds.size > SEEN_IDS_LIMIT) {
          const oldest = seenIds.values().next().value;
          if (oldest !== undefined) seenIds.delete(oldest);
        }
        broadcast({ type: 'activity', ...ev, id });
        lastEventId = id;
      }
    } catch (e) {
      log('warn', 'activity-events poll failed: ' + (e?.message || e));
    }
  }

  // BUG-38：setTimeout 尾递归替代 setInterval，保证前一拍完成后才排下一拍，防并发堆积。
  let pollIntervalMs = 3000;
  async function pollLoop() {
    if (stopped) return;
    await pollOnce();
    if (stopped) return;
    pollTimer = setTimeout(pollLoop, pollIntervalMs);
  }

  function startPolling(resolver, intervalMs = 3000) {
    targetResolver = resolver;
    pollIntervalMs = intervalMs;
    if (polling || stopped) return; // 同步标志，避免首次 pollOnce 未完成时的重入
    polling = true;
    stopped = false;
    pollLoop();
  }

  function stop() {
    stopped = true;
    polling = false;
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
    for (const res of clients) { try { res.end(); } catch { /* ignore */ } }
    clients.clear();
  }

  return { log, snapshot, broadcast, subscribe, startPolling, stop, get clients() { return clients.size; } };
}
