import { json } from "./http.mjs";

/**
 * Manage SSE clients with heartbeat keep-alive, backpressure eviction and
 * throttled scan progress broadcasts.
 */
export function createSseHub({
  getScanState,
  getTaskCount,
  maxClients = 32,
  heartbeatMs = 25_000,
  maxBufferBytes = 1024 * 1024,
  drainTimeoutMs = 30_000,
}) {
  const sseClients = new Set();
  let lastScanBroadcast = 0;
  let scanBroadcastTimer = null;

  function removeClient(client, stalled = false) {
    if (!sseClients.has(client)) return;
    sseClients.delete(client);
    clearInterval(client.heartbeat);
    clearTimeout(client.drainTimer);
    if (client.drain) client.res.removeListener?.("drain", client.drain);
    client.pending.length = 0;
    client.queued = 0;
    try {
      // Ending a blocked Node response only queues an EOF behind the data.
      // Abort that transport when possible; old DSH adapters can only end it.
      if (stalled && typeof client.res.destroy === "function") client.res.destroy();
      else client.res.end();
    } catch {
      /* response already closed */
    }
  }

  function writeFrame(client, payload) {
    if (!sseClients.has(client)) return false;
    const { res } = client;
    const buffered = () => (Number(res.writableLength) || 0) + client.queued;
    if (res.writableEnded || res.destroyed) {
      removeClient(client);
      return false;
    }
    try {
      if (buffered() + Buffer.byteLength(payload) <= maxBufferBytes) {
        if (client.drain) {
          client.pending.push(payload);
          client.queued += Buffer.byteLength(payload);
          return true;
        }
        const ready = res.write(payload);
        if (!sseClients.has(client)) return false;
        if (buffered() <= maxBufferBytes) {
          if (ready !== false) return true;
          // Node signals highWaterMark long before the hard cap. A legacy
          // adapter with no drain contract is still evicted on a failed write.
          if (res.writableNeedDrain && typeof res.once === "function") {
            client.drainTimer = setTimeout(() => removeClient(client, true), drainTimeoutMs);
            client.drainTimer.unref?.();
            client.drain = () => {
              clearTimeout(client.drainTimer);
              client.drain = null;
              while (client.pending.length && !client.drain) {
                const next = client.pending.shift();
                client.queued -= Buffer.byteLength(next);
                if (!writeFrame(client, next)) break;
              }
            };
            res.once("drain", client.drain);
            return true;
          }
        }
      }
    } catch { /* a closed/failed transport no longer owns a subscriber */ }
    removeClient(client, true);
    return false;
  }

  const frame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

  function broadcast(event, data) {
    if (sseClients.size === 0) return;
    const payload = frame(event, data);
    for (const client of [...sseClients]) writeFrame(client, payload);
  }

  function emitChanged(reason, tasksChanged = 0) {
    broadcast("changed", { reason, tasksChanged });
  }

  function broadcastScan(force = false) {
    if (sseClients.size === 0) return;
    const now = Date.now();
    const send = () => {
      lastScanBroadcast = Date.now();
      broadcast("scan", getScanState());
    };
    if (force || now - lastScanBroadcast > 450) {
      if (scanBroadcastTimer) {
        clearTimeout(scanBroadcastTimer);
        scanBroadcastTimer = null;
      }
      send();
      return;
    }
    if (!scanBroadcastTimer) {
      scanBroadcastTimer = setTimeout(() => {
        scanBroadcastTimer = null;
        send();
      }, Math.max(50, 450 - (now - lastScanBroadcast)));
    }
  }

  function handleSse(req, res) {
    if (sseClients.size >= maxClients) {
      // Bound host memory: every open tab holds a socket + timer.
      json(res, 429, { ok: false, error: "too-many-clients", message: "too many event streams" });
      return;
    }
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Content-Type-Options": "nosniff",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    if (typeof res.flushHeaders === "function") res.flushHeaders();
    const client = { res, heartbeat: null, drain: null, drainTimer: null, pending: [], queued: 0 };
    client.heartbeat = setInterval(() => writeFrame(client, ": ping\n\n"), heartbeatMs);
    if (typeof client.heartbeat.unref === "function") client.heartbeat.unref();
    sseClients.add(client);
    const cleanup = () => removeClient(client);
    // 'close' is the normal path; 'error' must be handled too, otherwise a
    // socket error surfaces as an unhandled EventEmitter error and can take the
    // host process down.
    req.on("close", cleanup);
    req.on("error", cleanup);
    res.on("close", cleanup);
    res.on("error", cleanup);
    try {
      if (writeFrame(client, frame("scan", getScanState()))) {
        writeFrame(client, frame("changed", { reason: "init", tasksChanged: getTaskCount() }));
      }
    } catch {
      removeClient(client);
    }
  }

  function closeAll() {
    if (scanBroadcastTimer) clearTimeout(scanBroadcastTimer);
    scanBroadcastTimer = null;
    for (const client of [...sseClients]) removeClient(client);
  }

  return { broadcast, emitChanged, broadcastScan, handleSse, closeAll };
}
