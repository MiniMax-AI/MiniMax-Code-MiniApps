// MiniApp Node 入口：单一 node:http 监听 context.listen，零 node_modules 载荷。
// 红线：只由本进程 node:http 监听分配端口；进程内不另起第二个 HTTP 服务。
import http from 'node:http';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createConfigStore } from './config.mjs';
import { createEventHub } from './events.mjs';
import { createEngineManager } from './sidecar.mjs';
import { createEngineDownloader } from './engine.mjs';
import { createProxy } from './proxy.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
// 插件根 = miniapp/node/ 的上两级；优先用宿主提供的 pluginRoot/dataDir。
const PLUGIN_ROOT = process.env.AMOEBA_PLUGIN_ROOT || join(HERE, '..', '..');
const CLIENT_ROOT = join(HERE, '..', 'client');

function normalizeListen(listen) {
  if (typeof listen === 'number') return { host: '127.0.0.1', port: listen };
  if (typeof listen === 'string') {
    const i = listen.lastIndexOf(':');
    if (i > 0) return { host: listen.slice(0, i), port: Number(listen.slice(i + 1)) };
    return { host: '127.0.0.1', port: Number(listen) };
  }
  if (listen && typeof listen === 'object') {
    return { host: listen.host || '127.0.0.1', port: listen.port };
  }
  return { host: '127.0.0.1', port: 0 };
}

export async function start(context) {
  const dataDir = context.dataDir || join(PLUGIN_ROOT, '.data');
  const logger = context.logger;

  // 自维护脱敏日志环：宿主 logger 只传键名且截断，不作为排障依据。
  function log(level, message) {
    try { logger?.[level]?.(message); } catch { /* ignore */ }
  }

  const configStore = createConfigStore(dataDir);
  const eventHub = createEventHub((u, o) => fetch(u, o), log);
  // BUG-38：engine/proxy 日志统一走 eventHub.log，先脱敏再入环，便于 /_miniapp/diagnostics 排障。
  const sharedLog = (level, message, fields) => eventHub.log(level, message, fields);
  const engine = createEngineManager({ context: { ...context, dataDir }, configStore, log: sharedLog, fetchImpl: (u, o) => fetch(u, o) });
  const engineDownloader = createEngineDownloader({
    dataDir,
    restartEngine: () => engine.restart(),
    log: sharedLog,
  });

  const activeSockets = new Set();
  const registerSocket = (s) => { if (s && !s.destroyed) activeSockets.add(s); };
  const unregisterSocket = (s) => activeSockets.delete(s);

  let closing = false;
  const proxy = createProxy({
    context,
    getConnection: () => engine.getConnection(),
    configStore,
    eventHub,
    log: sharedLog,
    clientRoot: CLIENT_ROOT,
    isClosing: () => closing,
    registerSocket,
    unregisterSocket,
    restartEngine: () => engine.restart(),
    engineDownloader,
    fetchImpl: (u, o) => fetch(u, o),
  });

  const server = http.createServer((req, res) => {
    proxy.handle(req, res).catch((e) => {
      log('error', 'handler threw: ' + (e?.message || e));
      if (!res.headersSent) { res.statusCode = 500; res.setHeader('x-miniapp-proxy', '1'); }
      try { res.end(); } catch { /* ignore */ }
    });
  });
  server.on('upgrade', (req, socket, head) => {
    try { proxy.handleUpgrade(req, socket, head); } catch { try { socket.destroy(); } catch { /* ignore */ } }
  });
  // 长连接登记便于 dispose 立即断开。
  server.on('connection', (s) => { registerSocket(s); s.on('close', () => unregisterSocket(s)); });

  const { host, port } = normalizeListen(context.listen);
  // 先监听并注册完所有路由，再 resolve —— 这是就绪信号。
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host || '127.0.0.1', () => { server.removeListener('error', reject); resolve(); });
  });

  // start 内不做阻塞初始化：拉起子进程与事件轮询在后台状态机进行。
  engine.start();
  eventHub.startPolling(() => {
    const c = engine.getConnection();
    if (!c) return { base: '', headers: {} };
    return {
      base: c.baseUrl,
      headers: c.mode === 'sidecar' ? { 'x-desktop-token': c.token } : (c.remoteHeaders || {}),
    };
  }, 3000);

  let disposed = false;
  async function dispose() {
    if (disposed) return;
    disposed = true;
    closing = true;
    log('info', 'dispose begin');
    proxy.clearOpenedFiles();
    // 1) 先销毁所有长连接/WS/SSE + closeAllConnections，避免大文件连接卡住关机。
    for (const s of activeSockets) { try { s.destroy(); } catch { /* ignore */ } }
    activeSockets.clear();
    try { server.closeAllConnections?.(); } catch { /* ignore */ }
    try { server.closeIdleConnections?.(); } catch { /* ignore */ }
    eventHub.stop();
    // 1b) 中断在途下载；.part 保留，下次可续传。
    engineDownloader.cancel();
    // 2) 子进程回收（先 stdin EOF，再进程树强杀兜底，内部约 1.3s）。
    await engine.dispose();
    // 3) 关闭 HTTP 监听。
    await new Promise((resolve) => {
      const t = setTimeout(resolve, 300);
      try { server.close(() => { clearTimeout(t); resolve(); }); } catch { clearTimeout(t); resolve(); }
    });
    log('info', 'dispose done');
  }

  // 生命周期信号：宿主先中止 signal 再调 dispose；这里也兜底触发一次。
  try {
    context.signal?.addEventListener?.('abort', () => { dispose().catch(() => {}); }, { once: true });
  } catch { /* ignore */ }

  return { dispose };
}
